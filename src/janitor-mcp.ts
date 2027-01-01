// janitor-mcp: WinDirStat 全功能探索版 MCP 服务器 (2.5.0)
// 涵盖: 嵌套大文件/大文件夹树状解剖、15色调色板、Cushion Treemap、正则检索、渐进哈希按值直清/硬链接合并、应用使用时间卸载建议、整理移动、WOF压缩与 L1/L2/L3 清理
import { readFileSync, writeFileSync, mkdirSync, existsSync, statfsSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { collectCandidates } from './rules.ts';
import { findDupes, saveDupesReport, loadDupesReport, type DupeGroup } from './dupes.ts';
import { scanDrive, formatFocusTreeReport, type ScanResult } from './scan.ts';
import {
  cleanL1,
  cleanDupes,
  hardlinkMergeDupes,
  moveAndOrganizeItems,
  compressWithWof,
  emptyRecycleBin,
  saveManifest,
  generateCleanupMermaid,
  type ManifestEntry,
} from './clean.ts';
import {
  formatExtensionMarkdownTable,
  generateExtensionMermaid,
  generateTreemapHtml,
} from './extension-analyzer.ts';
import {
  inferPathPurpose,
  generateImpactMermaid,
  cleanEmptyFoldersRecursively,
  type AIInferenceResult,
} from './ai-analyzer.ts';
import {
  collectWindowsAppUsage,
  formatAppUsageReport,
  launchAppUninstaller,
} from './app-usage.ts';
import { loadAgentConfig, saveAgentConfig, type AgentConfig } from './agent-config.ts';
import { fmtSize, shortPath, bar, searchTree, JANITOR_HOME, STATE_DIR } from './util.ts';

function readDriveFree(drives: string[]): Map<string, number> {
  const result = new Map<string, number>();
  for (const drive of drives) {
    const d = drive.toUpperCase().replace(/:$/, '');
    if (!/^[A-Z]$/.test(d)) continue;
    try {
      const s = statfsSync(d + ':\\', { bigint: true });
      result.set(d, Number(s.bsize * s.bavail));
    } catch { /* unavailable volume */ }
  }
  return result;
}

function formatFreeChange(before: Map<string, number>, after: Map<string, number>): string {
  return [...before].filter(([d]) => after.has(d)).map(([d, n]) => {
    const delta = after.get(d)! - n;
    return `${d}: 可用空间变化 ${delta >= 0 ? '+' : '-'}${fmtSize(Math.abs(delta))}`;
  }).join('；');
}

interface RpcReq {
  jsonrpc: string;
  id?: number | string | null;
  method: string;
  params?: any;
}

function send(msg: unknown): void {
  process.stdout.write(JSON.stringify(msg) + '\n');
}

function driveStatus(): string {
  const cfg = loadAgentConfig();
  const lines: string[] = ['### 磁盘分区容量实时概况'];
  for (const d of ['C', 'D', 'E', 'F']) {
    try {
      const s = statfsSync(d + ':\\', { bigint: true });
      const free = Number(s.bsize * s.bavail);
      const total = Number(s.bsize * s.blocks);
      const usedPct = ((1 - free / total) * 100).toFixed(1);
      const isMonitored = cfg.activeDrives.includes(d) ? ' [智能体监控中]' : '';
      lines.push(`${d}: 剩余 **${fmtSize(free)}** / 共 ${fmtSize(total)} (已用 ${usedPct}%) [${bar(Number(usedPct), 15)}]${isMonitored}`);
    } catch {
      /* skip */
    }
  }

  lines.push('\n### 本地清理智能体配置');
  lines.push(`- 监控活动盘符: \`${cfg.activeDrives.join(', ')}\``);
  lines.push(`- 空间预警阈值: 剩余 < **${cfg.minFreeGbThreshold} GB**`);
  lines.push(`- 启用规则: ${cfg.enabledRules.map((r) => `\`${r}\``).join(', ')}`);
  lines.push(`- 熔断限额: 单次 ≤ **${cfg.batchLimitCount}** 项, ≤ **${fmtSize(cfg.batchLimitBytes)}**`);

  const dupes = loadDupesReport();
  if (dupes) {
    const safe = dupes.groups.filter((g) => !g.protectedZone).reduce((n, g) => n + g.waste, 0);
    lines.push(`\n### 最近查重快照 (${dupes.at.slice(0, 16)})`);
    lines.push(`发现 ${dupes.groups.length} 组重复文件，可安全回收物理空间: **${fmtSize(safe)}**`);
  }
  return lines.join('\n');
}

const TOOLS = [
  {
    name: 'janitor_status',
    description: '获取各磁盘分区实时剩余空间、总容量、使用率、本地清理智能体规则配置及最近查重历史摘要。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'janitor_scan_visual',
    description:
      '【WinDirStat 全盘分析与树状热点聚焦】执行指定磁盘/路径深度扫描：(1) 构建真实多层 DirNode 树并输出大文件夹枝干与内部大文件树状结构报告 + Mermaid 图; (2) 官方 15 色扩展名调色板统计表; (3) Top-N 最大单文件排行（含 NTFS FileId 硬链接校正）; (4) 同步持久化 state/last-scan.json。只读操作，绝不修改文件。',
    inputSchema: {
      type: 'object',
      properties: {
        target: { type: 'string', description: '盘符字母 (如 C, D) 或目标路径。默认 C' },
        top_n: { type: 'number', description: '最大单文件排行数量，默认 20，上限 50' },
        tree_depth: { type: 'number', description: '树状图重点展开深度，默认 4' },
      },
    },
  },
  {
    name: 'janitor_export_treemap',
    description: '对指定磁盘或路径生成可交互的 WinDirStat 曲面矩形树图 HTML 文件 (Squarified Cushion Treemap)，方便在浏览器中直观缩放悬停查看。',
    inputSchema: {
      type: 'object',
      properties: {
        target: { type: 'string', description: '盘符或路径，默认 C' },
      },
    },
  },
  {
    name: 'janitor_search_files',
    description: 'WinDirStat 文件查找器 (FileSearchControl)：按文件名通配符（如 *.mp4, *.gguf）或正则表达式与最小体积筛选全盘大文件/大目录。只读操作。',
    inputSchema: {
      type: 'object',
      properties: {
        roots: { type: 'array', items: { type: 'string' }, description: '搜索根路径数组，如 ["C:\\\\Users", "D:\\\\"]' },
        pattern: { type: 'string', description: '通配符（如 *.dmp）或正则表达式' },
        use_regex: { type: 'boolean', description: '是否启用正则模式，默认 false' },
        only_files: { type: 'boolean', description: '仅搜文件忽略文件夹，默认 false' },
        min_mb: { type: 'number', description: '最小体积过滤 (MB)，默认 10' },
      },
      required: ['roots', 'pattern'],
    },
  },
  {
    name: 'janitor_find_duplicates',
    description:
      'WinDirStat 四级渐进哈希查重（尺寸分桶 -> 4KiB头 -> 1MiB块 -> SHA-512 16字节）+ NTFS dev:ino 硬链接去伪剔除 + 代码工程隔离保护 (node_modules/.venv 绝对豁免)。自动落盘 state/last-dupes.json 并返回可复制的 16 位短哈希前缀清单。只读不删除。',
    inputSchema: {
      type: 'object',
      properties: {
        roots: { type: 'array', items: { type: 'string' }, description: '扫描根路径数组' },
        min_mb: { type: 'number', description: '过滤下限 (MB)，默认 50（沙箱可设为 0.001）' },
      },
      required: ['roots'],
    },
  },
  {
    name: 'janitor_clean_by_hashes',
    description:
      '【按哈希值精准清理/硬链接合并重复文件】传入 8~32 位哈希前缀列表，支持两种模式：(1) recycle：保留最优副本 keep，冗余副本移入系统回收站; (2) hardlink_merge：同盘创建 NTFS 硬链接替换冗余副本，双路径依然可用但物理仅占 1 份空间。严防代码隔离区与系统禁区，输出 Mermaid 清理图。',
    inputSchema: {
      type: 'object',
      properties: {
        hashes: { type: 'array', items: { type: 'string' }, description: '待处理的哈希值或短哈希前缀数组，如 ["334f71d0111a"]（留空则处理所有安全可清组）' },
        mode: { type: 'string', enum: ['recycle', 'hardlink_merge'], description: '处置模式: recycle (入回收站) | hardlink_merge (同盘硬链接合并)。默认 recycle' },
        roots: { type: 'array', items: { type: 'string' }, description: '可选：若未先调用 find_duplicates，可传入根路径实时扫重后立即清理' },
        min_mb: { type: 'number', description: '配合 roots 实时扫描时的大小门槛 (MB)，默认 10' },
        dry_run: { type: 'boolean', description: '是否演练预览，默认 false' },
      },
    },
  },
  {
    name: 'janitor_safe_dedupe',
    description: '基于最近查重快照执行安全去重（兼容 8~32 位哈希前缀匹配并允许清理 Downloads 明确冗余，严格拦截代码工程依赖与桌面图标），移入系统回收站。',
    inputSchema: {
      type: 'object',
      properties: {
        hashes: { type: 'array', items: { type: 'string' }, description: '可选哈希前缀过滤列表' },
        dry_run: { type: 'boolean', description: '是否演练预览，默认 false' },
      },
    },
  },
  {
    name: 'janitor_analyze_unused_apps',
    description:
      '【基于应用使用时间的智能卸载评估】融合 Windows Uninstall 注册表、UserAssist 精确启动时间戳与运行次数、当前活跃进程及 AppData 修改时间，识别长期吃灰大应用（>60天未用）并给出卸载建议与 Mermaid 图。绝对豁免并保护显卡驱动、VC++/.NET/CUDA 运行库与安全软件。',
    inputSchema: {
      type: 'object',
      properties: {
        min_mb: { type: 'number', description: '仅统计占用体积 >= min_mb 的软件，默认 50' },
        limit: { type: 'number', description: '输出报告最大行数，默认 25' },
      },
    },
  },
  {
    name: 'janitor_launch_uninstaller',
    description: '经用户明确确认后，呼起指定非受保护软件的官方 Windows 卸载向导（严禁卸载系统驱动与运行库，必须传 confirmed=true）。',
    inputSchema: {
      type: 'object',
      properties: {
        app_name: { type: 'string', description: '应用名称（或关键字），例如 "Obsidian"' },
        confirmed: { type: 'boolean', description: '用户是否已明确授权卸载该应用' },
      },
      required: ['app_name', 'confirmed'],
    },
  },
  {
    name: 'janitor_move_or_organize',
    description:
      '【文件与大目录安全整理移动（对齐 WinDirStat Move To）】将大文件或文件夹安全移动归档至指定目录：同盘原子迁移、跨盘校验尺寸与 SHA-256 哈希；支持对目录附加 create_junction=true 以在原位置建立 NTFS Junction 软链接保持软件可用。',
    inputSchema: {
      type: 'object',
      properties: {
        sources: { type: 'array', items: { type: 'string' }, description: '待移动的源文件或目录路径列表' },
        destination_dir: { type: 'string', description: '目标归档父目录路径，例如 "D:\\GameVideos"' },
        create_junction: { type: 'boolean', description: '移动目录后是否在原位置保留 NTFS Junction 兼容软链接，默认 false' },
        dry_run: { type: 'boolean', description: '是否演练预览，默认 false' },
      },
      required: ['sources', 'destination_dir'],
    },
  },
  {
    name: 'janitor_compress_ntfs',
    description: '【NTFS WOF 无损透明压缩（对齐 WinDirStat Compress）】调用 Windows 原生 compact 对静态大目录实施 XPRESS8K/LZX 无损压缩，路径和软件引用零改变直接节省 C 盘实体扇区；支持 alg="NONE" 解压还原。',
    inputSchema: {
      type: 'object',
      properties: {
        target_path: { type: 'string', description: '待压缩的目录或文件路径' },
        algorithm: { type: 'string', enum: ['XPRESS4K', 'XPRESS8K', 'XPRESS16K', 'LZX', 'NONE'], description: '压缩算法，默认 XPRESS8K' },
      },
      required: ['target_path'],
    },
  },
  {
    name: 'janitor_analyze_candidates',
    description: '执行全盘分级规则扫描（L1 自动清理 / L2 需确认 / L3 深度研判与外迁建议），返回带 Mermaid 影响图的完整候选清单。',
    inputSchema: {
      type: 'object',
      properties: { drives: { type: 'string', description: '逗号分隔盘符，如 "C" 或 "C,D"，默认 C' } },
    },
  },
  {
    name: 'janitor_clean_l1',
    description: '执行 L1 级安全清理（NVIDIA 着色器、系统/应用 Temp、浏览器缓存、更新残留等），全部安全移入系统回收站并落盘审计账本。',
    inputSchema: {
      type: 'object',
      properties: {
        drives: { type: 'string', description: '盘符列表，如 C。默认 C' },
        rules: { type: 'array', items: { type: 'string' }, description: '可选规则 ID 过滤' },
        dry_run: { type: 'boolean', description: '是否仅预览，默认 false' },
      },
    },
  },
  {
    name: 'janitor_clean_l2_confirmed',
    description: '执行经用户显式确认的 L2 级清理（如清空回收站 recycle-bin、旧版 Edge old-edge、历史 .NET 补丁 dotnet-old-patches）。必须传入 confirmed=true。',
    inputSchema: {
      type: 'object',
      properties: {
        rule_id: { type: 'string', description: 'L2 规则 ID: recycle-bin | old-edge | dotnet-old-patches | package-cache-orphans' },
        drive: { type: 'string', description: '针对 recycle-bin 时可指定盘符如 C（留空则清全局回收站）' },
        confirmed: { type: 'boolean', description: '必须明确为 true' },
      },
      required: ['rule_id', 'confirmed'],
    },
  },
  {
    name: 'janitor_run_elevated',
    description: '唤起 Windows 管理员提权深度清理脚本 elevated-clean.ps1（清理 Windows Update 缓存、Windows Temp、WER、EdgeCore/历史 .NET 补丁），需用户在 UAC 弹窗点击确认。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'janitor_infer_file_purpose',
    description: '全类型多维度 AI 路径与用途推断引擎：分析所属产商、角色、删除影响与可重建性，生成 Mermaid 影响关系图。',
    inputSchema: {
      type: 'object',
      properties: { paths: { type: 'array', items: { type: 'string' }, description: '文件/目录绝对路径清单' } },
      required: ['paths'],
    },
  },
  {
    name: 'janitor_configure_local_agent',
    description: '动态配置本地低风险清理智能体：设置监控盘符、空间预警阈值 (GB)、启用规则与熔断限额。',
    inputSchema: {
      type: 'object',
      properties: {
        active_drives: { type: 'array', items: { type: 'string' } },
        min_free_gb: { type: 'number' },
        enabled_rules: { type: 'array', items: { type: 'string' } },
        batch_limit_count: { type: 'number' },
      },
    },
  },
  {
    name: 'janitor_invoke_local_agent',
    description: '调度本地清理智能体执行日常 L1 清理、空文件夹修剪或全量规则清理。',
    inputSchema: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['l1_clean', 'empty_folders', 'full_smart'] },
        empty_roots: { type: 'array', items: { type: 'string' }, description: '可选：empty_folders 模式下指定待修剪根路径数组' },
        dry_run: { type: 'boolean' },
      },
      required: ['mode'],
    },
  },
  {
    name: 'janitor_clean_empty_folders',
    description: '自底向上递归安全修剪真正空的文件夹树（严格保护 .gitkeep、Junction 软链接及桌面/系统禁区）。',
    inputSchema: {
      type: 'object',
      properties: {
        root: { type: 'string' },
        dry_run: { type: 'boolean' },
      },
      required: ['root'],
    },
  },
  {
    name: 'janitor_ai_verify_actions',
    description: '【大模型防幻觉预检栅栏】执行任何删除前提交文件清单与理由进行真实物理路径、禁区及影响核验，生成风险诊断 Mermaid 图。',
    inputSchema: {
      type: 'object',
      properties: {
        actions: {
          type: 'array',
          items: {
            type: 'object',
            properties: { path: { type: 'string' }, reason: { type: 'string' } },
            required: ['path', 'reason'],
          },
        },
      },
      required: ['actions'],
    },
  },
];

async function callTool(name: string, args: any): Promise<string> {
  mkdirSync(STATE_DIR, { recursive: true });

  if (name === 'janitor_status') return driveStatus();

  if (name === 'janitor_scan_visual') {
    const target = String(args?.target ?? 'C');
    const topN = Math.min(50, Math.max(5, Number(args?.top_n ?? 20)));
    const depth = Math.min(6, Math.max(2, Number(args?.tree_depth ?? 4)));
    const res: ScanResult = scanDrive(target);
    const focus = formatFocusTreeReport(res, { maxDepth: depth });

    // 同步写入 state/last-scan.json 供 local-agent 等模块复用
    try {
      const jsonOut = JSON.stringify([res], (k, v) => (k === 'children' || k === 'root' ? undefined : v), 2);
      writeFileSync(path.join(STATE_DIR, 'last-scan.json'), jsonOut, 'utf8');
    } catch {
      /* ignore */
    }

    const lines: string[] = [
      `# WinDirStat 视觉全景与树状热点分析: \`${res.target}\``,
      `总容量: **${fmtSize(res.totalBytes)}** | 剩余空间: **${fmtSize(res.freeBytes)}** | 耗时: **${res.durationSec.toFixed(1)}s** | 文件数: **${res.fileCount.toLocaleString()}**`,
      `逻辑占用: **${fmtSize(res.logicalBytes)}** | NTFS 硬链接去重校正: **${fmtSize(res.hardLinkDupBytes)}**`,
      '',
      '### 1. 树状结构重点剖析（大文件夹枝干与内部巨型文件）',
      '```text',
      focus.asciiTree,
      '```',
      '',
      focus.mermaidTree,
      '',
      '### 2. 文件扩展名调色板统计 (Top 15)',
      formatExtensionMarkdownTable(res.analyzedExtensions, fmtSize),
      '',
      generateExtensionMermaid(res.analyzedExtensions),
      '',
      `### 3. 单文件最大体积排行 (Top ${topN})`,
      '| 排名 | 逻辑体积 | 物理占用 | 文件路径 |',
      '|---|---|---|---|',
    ];
    res.topFiles.slice(0, topN).forEach((f, idx) => {
      lines.push(`| ${idx + 1} | ${fmtSize(f.bytes)} | ${fmtSize(f.physicalBytes)} | \`${shortPath(f.path)}\` |`);
    });
    return lines.join('\n');
  }

  if (name === 'janitor_export_treemap') {
    const target = String(args?.target ?? 'C');
    const res = scanDrive(target);
    const outPath = path.join(STATE_DIR, `treemap-${res.drive}.html`);
    generateTreemapHtml(res, outPath);
    return `WinDirStat Cushion Treemap 交互式网页视图已生成！\n文件路径: \`${outPath}\`\n（可在浏览器中双击打开，支持 15 色块占比高亮、鼠标悬停显示路径大小、点击钻取缩放）`;
  }

  if (name === 'janitor_search_files') {
    const roots: string[] = args?.roots ?? [];
    const pattern = String(args?.pattern ?? '');
    if (roots.length === 0 || !pattern) return '错误: 必须指定 roots 与 pattern。';
    const hits = searchTree(roots, {
      pattern,
      useRegex: Boolean(args?.use_regex ?? false),
      onlyFiles: Boolean(args?.only_files ?? false),
      minBytes: Number(args?.min_mb ?? 10) * 1024 * 1024,
    });
    if (hits.length === 0) return `未搜索到匹配 \`${pattern}\` 的文件或目录。`;
    const lines = [`# 文件查找结果 (${hits.length} 项匹配 \`${pattern}\`)`, '| 类型 | 体积 | 路径 |', '|---|---:|---|'];
    for (const h of hits) lines.push(`| ${h.isDir ? '📁 目录' : '📄 文件'} | ${fmtSize(h.bytes)} | \`${shortPath(h.path)}\` |`);
    return lines.join('\n');
  }

  if (name === 'janitor_find_duplicates') {
    const roots: string[] = args?.roots ?? [];
    if (roots.length === 0) return '错误: 必须指定 roots。';
    const minMb = Number(args?.min_mb ?? 50);
    const groups = await findDupes(roots, minMb, 4);
    saveDupesReport(roots, minMb, groups);

    const safe = groups.filter((g) => !g.protectedZone && !g.isCodeIsolation);
    const hardlinks = groups.filter((g) => g.isHardlinkGroup);
    const codeProtected = groups.filter((g) => g.isCodeIsolation);
    const safeWaste = safe.reduce((n, g) => n + g.waste, 0);

    const lines: string[] = [
      `# WinDirStat 渐进哈希重复文件检测报告 (≥ ${minMb} MB)`,
      `总组数: **${groups.length}** 组 | 可安全回收真实物理空间: **${fmtSize(safeWaste)}** | 纯硬链接跳过: **${hardlinks.length}** 组 | 代码隔离保护: **${codeProtected.length}** 组`,
      `> 提示: 本结果已同步保存，你可以复制下方 **16 位短哈希** 并调用 \`janitor_clean_by_hashes\` 执行精确回收或同盘硬链接合并！`,
      '',
      '### 🟢 可清理或合并的真实重复组:',
    ];
    if (safe.length === 0) {
      lines.push('- 未发现需清理的冗余物理副本。');
    } else {
      for (const g of safe.slice(0, 20)) {
        lines.push(`- **哈希: \`${g.hash.slice(0, 16)}\` | 单文件: ${fmtSize(g.bytes)} | 可省: ${fmtSize(g.waste)}**`);
        lines.push(`  - 推荐保留 (Keep): \`${shortPath(g.keep)}\``);
        lines.push(`  - 冗余副本: ${g.files.filter((f) => f !== g.keep).map((f) => `\`${shortPath(f)}\``).join(', ')}`);
      }
    }
    if (codeProtected.length > 0) {
      lines.push('', '### 🛡️ 代码工程隔离区（严禁跨项目删重）:');
      for (const g of codeProtected.slice(0, 8)) {
        lines.push(`- [代码隔离] \`${g.hash.slice(0, 12)}\` (${fmtSize(g.bytes)}): ${g.files.map((f) => `\`${shortPath(f)}\``).join(' ; ')}`);
      }
    }
    return lines.join('\n');
  }

  if (name === 'janitor_clean_by_hashes' || name === 'janitor_safe_dedupe') {
    const hashes = Array.isArray(args?.hashes) ? args.hashes.map(String) : undefined;
    const mode = name === 'janitor_clean_by_hashes' ? String(args?.mode ?? 'recycle') : 'recycle';
    const dryRun = Boolean(args?.dry_run ?? false);

    let groups: DupeGroup[];
    if (Array.isArray(args?.roots) && args.roots.length > 0) {
      const minMb = Number(args?.min_mb ?? 10);
      groups = await findDupes(args.roots, minMb, 4);
      saveDupesReport(args.roots, minMb, groups);
    } else {
      const snap = loadDupesReport();
      if (!snap) return '错误: 未找到查重快照，请先调用 janitor_find_duplicates 或直接传入 roots 参数。';
      groups = snap.groups;
    }

    if (mode !== 'recycle' && mode !== 'hardlink_merge' && mode !== 'hardlink') {
      return `错误: 不支持的 mode="${mode}"，仅支持 "recycle" 或 "hardlink_merge"。`;
    }
    const manifest: ManifestEntry[] = [];
    if (mode === 'hardlink_merge' || mode === 'hardlink') {
      const hm = hardlinkMergeDupes(groups, { yes: !dryRun, selectedHashes: hashes, manifest });
      const mf = dryRun ? '(演练)' : saveManifest(manifest);
      return [
        `### 同盘 NTFS 硬链接合并结果 (${dryRun ? '演练' : '已执行'})`,
        `共合并: **${hm.mergedCount}** 份冗余 | 物理节省空间: **${fmtSize(hm.savedBytes)}** | 跨盘不可合并跳过: **${hm.skippedCrossDrive}** 项`,
        `账本: \`${mf}\``,
        '',
        generateCleanupMermaid(hm.savedBytes, manifest),
      ].join('\n');
    }

    const r = cleanDupes(groups, { yes: !dryRun, selectedHashes: hashes, manifest });
    const mf = dryRun ? '(演练)' : saveManifest(manifest);
    return [
      `### 按哈希安全去重报告 (${dryRun ? '演练模式' : '已移入系统回收站'})`,
      `命中哈希组: **${r.matchedGroups}** 组 | 回收字节: **${fmtSize(dryRun ? r.wouldFreeBytes : r.freedBytes)}** | 代码/禁区拦截: **${r.skippedProtected}** 项 | 纯硬链接免删: **${r.skippedHardlinks}** 项`,
      `账本: \`${mf}\``,
      '',
      generateCleanupMermaid(dryRun ? r.wouldFreeBytes : r.freedBytes, manifest),
    ].join('\n');
  }

  if (name === 'janitor_analyze_unused_apps') {
    const minMb = Number(args?.min_mb ?? 50);
    const limit = Number(args?.limit ?? 25);
    const evals = collectWindowsAppUsage(minMb);
    return formatAppUsageReport(evals, limit);
  }

  if (name === 'janitor_launch_uninstaller') {
    const res = launchAppUninstaller(String(args?.app_name ?? ''), Boolean(args?.confirmed ?? false));
    return res.message;
  }

  if (name === 'janitor_move_or_organize') {
    const srcs: string[] = args?.sources ?? [];
    const destDir = String(args?.destination_dir ?? '');
    if (srcs.length === 0 || !destDir) return '错误: 必须提供 sources 与 destination_dir。';
    const dryRun = Boolean(args?.dry_run ?? false);
    const createJunction = Boolean(args?.create_junction ?? false);
    const manifest: ManifestEntry[] = [];
    const r = moveAndOrganizeItems(srcs, destDir, { yes: !dryRun, createJunction, manifest });
    const mf = dryRun ? '(演练)' : saveManifest(manifest);
    return [
      `### 文件/目录整理移动报告 (${dryRun ? '演练模式' : '已执行'})`,
      `处理数量: **${r.movedCount}** 项 | 总体积: **${fmtSize(r.movedBytes)}** | Junction 兼容: ${createJunction ? '已开启' : '未开启'}`,
      `账本: \`${mf}\``,
      '',
      r.details.join('\n'),
      '',
      generateCleanupMermaid(r.movedBytes, manifest),
    ].join('\n');
  }

  if (name === 'janitor_compress_ntfs') {
    const targetPath = String(args?.target_path ?? '');
    const alg = String(args?.algorithm ?? 'XPRESS8K').toUpperCase() as any;
    if (!targetPath) return '错误: 必须指定 target_path。';
    const r = compressWithWof(targetPath, alg);
    return `### NTFS WOF 透明压缩 (${alg})\n状态: ${r.ok ? '✅ 执行成功' : '❌ 失败'}\n\`\`\`\n${r.output}\n\`\`\``;
  }

  if (name === 'janitor_analyze_candidates') {
    const drives = String(args?.drives ?? 'C').split(',').map((d) => d.trim().replace(':', ''));
    const cands = collectCandidates(drives);
    const inferences = cands.map((c) => inferPathPurpose(c.path, c.bytes));
    const lines = [
      `# 分级清理与外迁候选报告 (盘符: ${drives.join(', ')})`,
      generateImpactMermaid(inferences),
      '',
    ];
    for (const lv of [1, 2, 3] as const) {
      const items = cands.filter((c) => c.level === lv);
      const sum = items.reduce((n, x) => n + x.bytes, 0);
      lines.push(`## Level ${lv} (${items.length} 项 | 共 ${fmtSize(sum)})`);
      for (const c of items) lines.push(`- [${c.rule}] **${fmtSize(c.bytes)}** (\`${c.path}\`) — ${c.desc}`);
      lines.push('');
    }
    return lines.join('\n');
  }

  if (name === 'janitor_clean_l1') {
    const drives = String(args?.drives ?? 'C').split(',').map((d) => d.trim().replace(':', ''));
    const dryRun = Boolean(args?.dry_run ?? false);
    const cands = collectCandidates(drives).filter((c) => c.level === 1);
    const rulesFilter = Array.isArray(args?.rules) && args.rules.length > 0 ? args.rules : undefined;
    const manifest: ManifestEntry[] = [];
    const before = dryRun ? new Map<string, number>() : readDriveFree(drives);
    const r = cleanL1(cands, { yes: !dryRun, rulesFilter, manifest });
    const change = dryRun ? "" : formatFreeChange(before, readDriveFree(drives));
    const mf = dryRun ? '(演练)' : saveManifest(manifest);
    return `L1 安全清理${dryRun ? '预览' : '完成'}！\n涉及体积: **${fmtSize(dryRun ? r.wouldFreeBytes : r.freedBytes)}**\n账本: \`${mf}\`\n\n${generateCleanupMermaid(r.freedBytes, manifest)}\n${change}`;
  }

  if (name === 'janitor_clean_l2_confirmed') {
    if (!args?.confirmed) return '拒绝执行: L2 级别清理必须显式确认 (confirmed=true)。';
    const ruleId = String(args?.rule_id ?? '');
    if (ruleId === 'recycle-bin') {
      const ok = emptyRecycleBin(args?.drive ? String(args.drive) : undefined);
      return ok ? '✅ 回收站已安全清空！实际净磁盘空间已释放。' : '❌ 回收站部分条目清空失败或无权限。';
    }
    const cands = collectCandidates(['C', 'D', 'E']).filter((c) => c.level === 2 && c.rule === ruleId);
    if (cands.length === 0) return `未发现匹配的 L2 候选项 [${ruleId}]。`;
    const manifest: ManifestEntry[] = [];
    const r = cleanL1(
      cands.map((c) => ({ ...c, level: 1 as const })),
      { yes: true, manifest }
    );
    const mf = saveManifest(manifest);
    return `✅ L2 已处理 [${ruleId}]！移入回收站的逻辑大小 ${fmtSize(r.freedBytes)}，账本 \`${mf}\`。\n（注：若涉及 Program Files 受系统锁定目录，请调用 \`janitor_run_elevated\` 进行提权清理）`;
  }

  if (name === 'janitor_run_elevated') {
    const script = path.join(JANITOR_HOME, 'scripts', 'elevated-clean.ps1');
    spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-OpenWindowsCleanup'], {
      detached: true,
      stdio: 'ignore',
    }).unref();
    return `已打开 Windows 清理引导 (\`${script}\`)，请在 Windows 清理界面选择要处理的项目。`;
  }

  if (name === 'janitor_infer_file_purpose') {
    const paths: string[] = args?.paths ?? [];
    if (paths.length === 0) return '错误: 必须提供 paths。';
    const results: AIInferenceResult[] = paths.map((p) => inferPathPurpose(p, 0));
    const lines: string[] = ['# 全类型多维度 AI 用途与影响推断报告', generateImpactMermaid(results), ''];
    for (const r of results) {
      lines.push(`#### 📄 \`${shortPath(r.path)}\``);
      lines.push(`- 所属: **${r.vendor}** | 角色: \`${r.fileRole}\` | 分级: **${r.levelLabel}**`);
      lines.push(`- 用途: ${r.purpose}`);
      lines.push(`- 影响: *${r.impactSummary}* (建议动作: \`${r.action.toUpperCase()}\`)`);
    }
    return lines.join('\n');
  }

  if (name === 'janitor_configure_local_agent') {
    const patch: Partial<AgentConfig> = {};
    if (Array.isArray(args?.active_drives)) patch.activeDrives = args.active_drives.map((d: string) => d.toUpperCase().replace(':', ''));
    if (typeof args?.min_free_gb === 'number') patch.minFreeGbThreshold = args.min_free_gb;
    if (Array.isArray(args?.enabled_rules)) patch.enabledRules = args.enabled_rules;
    if (typeof args?.batch_limit_count === 'number') patch.batchLimitCount = args.batch_limit_count;
    const next = saveAgentConfig(patch);
    return `本地智能体已配置:\n- 盘符: ${next.activeDrives.join(', ')}\n- 阈值: < ${next.minFreeGbThreshold} GB\n- 规则: ${next.enabledRules.join(', ')}`;
  }

  if (name === 'janitor_invoke_local_agent') {
    const mode = String(args?.mode ?? 'l1_clean');
    const dryRun = Boolean(args?.dry_run ?? false);
    const cfg = loadAgentConfig();
    if (mode === 'empty_folders') {
      const roots: string[] = Array.isArray(args?.empty_roots) && args.empty_roots.length > 0
        ? args.empty_roots
        : [process.env.TEMP || path.join(os.homedir(), 'AppData', 'Local', 'Temp')];
      let totalRemoved = 0;
      const pathsRemoved: string[] = [];
      for (const root of roots) {
        const r = cleanEmptyFoldersRecursively(root, { force: !dryRun, preserveGitKeep: true });
        totalRemoved += r.removedCount;
        pathsRemoved.push(...r.removedPaths);
      }
      return `空文件夹修剪 (${dryRun ? '演练' : '已执行'})：处理 ${totalRemoved} 个空目录\n${pathsRemoved.slice(0, 12).map((p) => `- \`${shortPath(p)}\``).join('\n')}`;
    }
    const candidates = collectCandidates(cfg.activeDrives).filter((c) => c.level === 1);
    const manifest: ManifestEntry[] = [];
    const r = cleanL1(candidates, { yes: !dryRun, rulesFilter: cfg.enabledRules, manifest });
    const mf = dryRun ? '(演练)' : saveManifest(manifest);
    return `### 本地清理智能体完成 (${dryRun ? '演练' : '已执行'})\n涉及空间: **${fmtSize(dryRun ? r.wouldFreeBytes : r.freedBytes)}**\n账本: \`${mf}\`\n\n${generateCleanupMermaid(r.freedBytes, manifest)}`;
  }

  if (name === 'janitor_clean_empty_folders') {
    const root = String(args?.root ?? '');
    if (!root) return '错误: 必须指定 root。';
    const dryRun = Boolean(args?.dry_run ?? false);
    const r = cleanEmptyFoldersRecursively(root, { force: !dryRun, preserveGitKeep: true });
    return `### 空文件夹修剪 (${dryRun ? '演练' : '已执行'})\n遍历 **${r.visitedCount}** 目录，移除 **${r.removedCount}** 个空文件夹。\n${r.removedPaths.slice(0, 15).map((p) => `- \`${shortPath(p)}\``).join('\n')}`;
  }

  if (name === 'janitor_ai_verify_actions') {
    const actions: Array<{ path: string; reason: string }> = args?.actions ?? [];
    if (actions.length === 0) return '错误: actions 为空。';
    const checks: AIInferenceResult[] = [];
    const lines = ['# 大模型防幻觉物理预检报告', ''];
    let allPass = true;
    for (const a of actions) {
      const info = inferPathPurpose(a.path, 0);
      checks.push(info);
      const isOk = info.suggestedLevel === 1 || info.suggestedLevel === 2;
      if (!isOk) allPass = false;
      lines.push(`- \`${shortPath(a.path)}\` -> ${isOk ? '🟢 允许' : '🛑 **禁止 (Blocked)**'} (${info.vendor}: ${info.impactSummary})`);
    }
    lines.push('', generateImpactMermaid(checks), '', allPass ? '### ✅ 预检通过' : '### ⚠️ 发现受保护或高危项，拒绝批量放行');
    return lines.join('\n');
  }

  return `未知工具: ${name}`;
}

const rl = createInterface({ input: process.stdin, terminal: false });

rl.on('line', async (line) => {
  if (!line.trim()) return;
  try {
    const req: RpcReq = JSON.parse(line);
    if (req.method === 'initialize') {
      send({
        jsonrpc: '2.0',
        id: req.id,
        result: {
          protocolVersion: '2024-11-05',
          serverInfo: { name: 'disk-janitor', version: '2.5.0' },
          capabilities: { tools: {} },
        },
      });
      return;
    }
    if (req.method === 'tools/list') {
      send({ jsonrpc: '2.0', id: req.id, result: { tools: TOOLS } });
      return;
    }
    if (req.method === 'tools/call') {
      const { name, arguments: toolArgs } = req.params ?? {};
      try {
        const text = await callTool(name, toolArgs);
        send({ jsonrpc: '2.0', id: req.id, result: { content: [{ type: 'text', text }] } });
      } catch (err: any) {
        send({ jsonrpc: '2.0', id: req.id, error: { code: -32000, message: String(err?.message || err) } });
      }
      return;
    }
    if (req.method === 'notifications/initialized') return;
    send({ jsonrpc: '2.0', id: req.id, error: { code: -32601, message: `Method not found: ${req.method}` } });
  } catch (err: any) {
    send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error: ' + String(err) } });
  }
});
