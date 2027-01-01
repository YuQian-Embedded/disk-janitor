import { classifyCleanupPath } from './cleanup-advice.ts';
// disk-janitor — ai-analyzer: 全类型多维度 AI 路径与用途推断引擎 + Mermaid 影响图生成
import { readdirSync, statSync, lstatSync, existsSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fmtSize, shortPath, toLong } from './util.ts';
import { isGuarded } from './clean.ts';

export type FileRole =
  | 'RUNTIME_DEPENDENCY'
  | 'BUILD_ARTIFACT'
  | 'CACHE_REBUILDABLE'
  | 'CRASH_DUMP'
  | 'TRANSIENT_TEMP'
  | 'USER_DOCUMENT'
  | 'MODEL_WEIGHT'
  | 'VIRTUAL_DISK'
  | 'SYSTEM_CORE'
  | 'DESKTOP_SHORTCUT'
  | 'GAME_ASSET'
  | 'PACKAGE_ARCHIVE';

export interface AIInferenceResult {
  path: string;
  bytes: number;
  extension: string;
  vendor: string;
  fileRole: FileRole;
  purpose: string;
  suggestedLevel: 1 | 2 | 3 | 0; // 1=Auto-clean, 2=Confirm, 3=Report-only, 0=Guarded
  levelLabel: string;
  reason: string;
  action: 'delete' | 'confirm' | 'keep';
  impactSummary: string;
  canRebuild: boolean;
}

export interface EmptyFolderResult {
  removedCount: number;
  visitedCount: number;
  removedPaths: string[];
}

/**
 * 核心推断算法: 综合文件路径、扩展名、命名模式及父级目录，推断所属软件、角色与删除影响
 */
export function inferPathPurpose(targetPath: string, bytes = 0): AIInferenceResult {
  const norm = targetPath.replace(/\\+$/, '');
  const base = path.basename(norm).toLowerCase();
  const lower = norm.toLowerCase();
  const dot = base.lastIndexOf('.');
  const ext = dot >= 0 ? base.slice(dot) : '';

  const advice = classifyCleanupPath(norm);
  if (advice) {
    return {
      path: norm, bytes, extension: ext, vendor: advice.vendor,
      fileRole: advice.role, purpose: advice.purpose,
      suggestedLevel: advice.level, levelLabel: advice.level === 2 ? '需确认' : '保留并检查',
      reason: advice.reason, action: advice.level === 2 ? 'confirm' : 'keep',
      impactSummary: advice.impact, canRebuild: advice.rebuild,
    };
  }

  // 1. 桌面快捷方式与核心个人文件保护
  if (ext === '.lnk' || ext === '.url' || lower.includes('\\desktop') || lower.includes('\\personal知识库')) {
    if (ext === '.lnk' || ext === '.url') {
      return {
        path: norm,
        bytes,
        extension: ext,
        vendor: 'Windows Desktop / Application Shortcut',
        fileRole: 'DESKTOP_SHORTCUT',
        purpose: '桌面或系统应用程序启动快捷方式',
        suggestedLevel: 0,
        levelLabel: '🛡️ 快捷方式禁区 (Guarded)',
        reason: '用户日常启动入口，删除会导致桌面图标变白、快捷方式损坏',
        action: 'keep',
        impactSummary: '删除会导致应用程序桌面入口失效，图标变白',
        canRebuild: true,
      };
    }
    return {
      path: norm,
      bytes,
      extension: ext,
      vendor: 'User Personal Space',
      fileRole: 'USER_DOCUMENT',
      purpose: '用户桌面或核心个人知识库文档',
      suggestedLevel: 0,
      levelLabel: '🛡️ 核心个人文件 (Guarded)',
      reason: '用户关键私人资产，系统最高级别保护',
      action: 'keep',
      impactSummary: '不可逆的用户个人文档或数据损失',
      canRebuild: false,
    };
  }

  // 用户游戏精彩时刻录屏专用归档库保护 (不含临时缓存目录 _NVIDIA_Temp)
  if (lower.includes('\\gamevideos\\') && !lower.includes('\\_nvidia_temp')) {
    return {
      path: norm,
      bytes,
      extension: ext,
      vendor: 'User Game Highlights Archive',
      fileRole: 'USER_DOCUMENT',
      purpose: '用户游戏精彩时刻录屏与截图专用收藏库',
      suggestedLevel: 0,
      levelLabel: '🛡️ 个人游戏录屏库 (Protected)',
      reason: '用户专设的游戏录屏归档目录，禁止清理智能体自动删除',
      action: 'keep',
      impactSummary: '会导致珍贵的游戏精彩回放录屏永久丢失',
      canRebuild: false,
    };
  }

  // C 盘重型开发工具与游戏 Mod 缓存（可先测试后 Junction 外迁至 D/F 盘）
  if (
    lower.includes('\\uv\\tools') ||
    lower.includes('\\.cache\\codex-runtimes') ||
    lower.includes('\\deepest inertia studio\\') ||
    lower.includes('\\jundroo\\') ||
    lower.includes('\\crossdevice\\')
  ) {
    return {
      path: norm,
      bytes,
      extension: ext,
      vendor: lower.includes('uv\\tools')
        ? 'Python UV / MinerU Environment'
        : lower.includes('codex-runtimes')
          ? 'OpenAI Codex Sandboxes'
          : lower.includes('crossdevice')
            ? 'Microsoft Phone Link'
            : 'Unity Game Mod Cache (Pyroworks / Jundroo)',
      fileRole: 'CACHE_REBUILDABLE',
      purpose: '体积巨大的软件工具链、沙箱或游戏 Mod 本地数据目录',
      suggestedLevel: 3,
      levelLabel: 'L3 (建议测试后 Junction 外迁)',
      reason: '长期寄生在 150GB C 盘的用户/工具数据，直接删除会影响软件或丢存档；建议在沙箱验证后安全迁往 D 盘并建 NTFS Junction',
      action: 'keep',
      impactSummary: '直接物理删除会损坏 MinerU / Mod 加载；通过 NTFS Junction 外迁可 100% 保持原软件运行且释放 C 盘空间',
      canRebuild: true,
    };
  }

  // 2. 代码开发工程与运行时依赖隔离保护 (Code Project Isolation)
  if (
    lower.includes('\\node_modules\\') ||
    lower.includes('\\.venv\\') ||
    lower.includes('\\site-packages\\') ||
    lower.includes('\\target\\') ||
    lower.includes('\\vendor\\')
  ) {
    const isNode = lower.includes('\\node_modules\\');
    const isPy = lower.includes('\\.venv\\') || lower.includes('\\site-packages\\');
    return {
      path: norm,
      bytes,
      extension: ext,
      vendor: isNode ? 'Node.js / npm Ecosystem' : isPy ? 'Python VirtualEnv / PyPI' : 'Developer Project Runtime',
      fileRole: 'RUNTIME_DEPENDENCY',
      purpose: '项目工程独立运行时依赖库 (Code Isolation Boundary)',
      suggestedLevel: 0,
      levelLabel: '🛡️ 代码隔离区 (Project Protected)',
      reason: '此文件属于独立代码工程的本地运行时依赖。即使哈希与其他工程完全相同，跨项目删除也会破坏项目运行！',
      action: 'keep',
      impactSummary: '直接导致该项目工程编译或运行时报 ModuleNotFoundError / 缺少依赖崩溃',
      canRebuild: true,
    };
  }

  // 3. 绝对禁区拦截 (Guarded Forbidden Zones)
  if (isGuarded(norm)) {
    return {
      path: norm,
      bytes,
      extension: ext,
      vendor: 'Microsoft Windows OS',
      fileRole: 'SYSTEM_CORE',
      purpose: 'Windows 操作系统底层关键文件或版本控制核心',
      suggestedLevel: 0,
      levelLabel: '🛡️ 绝对受保护 (Guarded)',
      reason: '命中了操作系统驱动 (System32/WinSxS) 或版本控制核心禁区，严禁删除',
      action: 'keep',
      impactSummary: '极度危险：删除会导致操作系统蓝屏、无法启动或代码版本库损毁',
      canRebuild: false,
    };
  }

  // 3. Level 1: 安全可自动清理 (CLEANUP_AUTO_DELETE = 1)
  // NVIDIA / GPU 着色器缓存
  if (lower.includes('\\nvidia\\dxcache') || lower.includes('\\nv_cache') || lower.includes('\\glcache') || ext === '.ushaderprecache') {
    return {
      path: norm,
      bytes,
      extension: ext,
      vendor: 'NVIDIA / 显卡驱动与游戏引擎',
      fileRole: 'CACHE_REBUILDABLE',
      purpose: 'DirectX / OpenGL / 虚幻引擎预编译着色器缓存 (Shader Cache)',
      suggestedLevel: 1,
      levelLabel: 'L1 (安全自动清理)',
      reason: '运行 3D 程序或游戏时生成的二进制着色器缓存，清空后驱动与引擎在需要时自动无损重新生成',
      action: 'delete',
      impactSummary: '零风险：下次启动相关游戏或图形软件时会自动无损重新生成',
      canRebuild: true,
    };
  }

  // VS Code 插件离线包缓存
  if (lower.includes('\\code\\cachedextensionvsixs') || (ext === '.vsix' && lower.includes('\\temp'))) {
    return {
      path: norm,
      bytes,
      extension: ext,
      vendor: 'Microsoft Visual Studio Code',
      fileRole: 'PACKAGE_ARCHIVE',
      purpose: 'VS Code 插件离线安装包备份 (CachedExtensionVSIXs)',
      suggestedLevel: 1,
      levelLabel: 'L1 (安全自动清理)',
      reason: '扩展已完全解压并安装就绪，此处的 .vsix 安装包为纯下载留存副本，清空无任何影响',
      action: 'delete',
      impactSummary: '零风险：已安装的 VS Code 插件完全不受影响',
      canRebuild: true,
    };
  }

  // 崩溃转储与诊断跟踪日志
  if (
    lower.includes('\\crashdumps') ||
    ext === '.dmp' ||
    ext === '.wer' ||
    ext === '.etl' ||
    (ext === '.log' && (lower.includes('\\temp\\') || lower.includes('\\diag')))
  ) {
    return {
      path: norm,
      bytes,
      extension: ext,
      vendor: 'Windows Diagnostics / Application Crash Handler',
      fileRole: 'CRASH_DUMP',
      purpose: '程序崩溃内存转储 (Dump) / 诊断跟踪日志 (ETL/WER)',
      suggestedLevel: 1,
      levelLabel: 'L1 (安全自动清理)',
      reason: '程序历史崩溃时生成的离线排错转储，日常正常使用完全无用且常占用数 GB',
      action: 'delete',
      impactSummary: '零风险：仅清除离线调试日志，对系统与软件正常运行毫无影响',
      canRebuild: false,
    };
  }

  // AI 大模型权重文件
  if (
    ext === '.gguf' ||
    ext === '.safetensors' ||
    ext === '.onnx' ||
    ext === '.pt' ||
    ext === '.pth' ||
    lower.includes('\\models\\') ||
    lower.includes('\\lm-studio\\')
  ) {
    return {
      path: norm,
      bytes,
      extension: ext,
      vendor: 'AI / Machine Learning (LM Studio / Ollama / PyTorch)',
      fileRole: 'MODEL_WEIGHT',
      purpose: '本地 AI 大模型离线神经网络权重与图计算文件',
      suggestedLevel: 3,
      levelLabel: 'L3 (仅报告/建议外移)',
      reason: '本地模型核心资产，体积通常巨大（数 GB ~ 数十 GB），不可盲目删除！建议搬移至其他盘符',
      action: 'keep',
      impactSummary: '删除后若需再次使用，需消耗漫长时间与网络流量重新下载数十 GB',
      canRebuild: true,
    };
  }

  // 临时文件与安装解压暂存
  if (
    lower.includes('\\appdata\\local\\temp') ||
    lower.includes('\\windows\\temp') ||
    lower.includes('\\softwaredistribution\\download') ||
    lower.includes('\\temp-downloads')
  ) {
    return {
      path: norm,
      bytes,
      extension: ext,
      vendor: 'Windows / App Installers',
      fileRole: 'TRANSIENT_TEMP',
      purpose: '系统/应用安装与运行时临时解压暂存文件 (Temp)',
      suggestedLevel: 1,
      levelLabel: 'L1 (安全自动清理)',
      reason: '生命周期已结束的临时中间过渡文件或 Windows Update 历史更新下载缓存，安全可清',
      action: 'delete',
      impactSummary: '零风险：释放被锁死或遗忘的临时解压文件',
      canRebuild: true,
    };
  }

  // 包管理器全局下载缓存 (uv, pip, npm, gradle)
  if (
    lower.includes('\\uv\\cache') ||
    lower.includes('\\pip\\cache') ||
    lower.includes('\\npm-cache') ||
    lower.includes('\\.gradle\\caches')
  ) {
    return {
      path: norm,
      bytes,
      extension: ext,
      vendor: 'Language Package Managers (uv/pip/npm/gradle)',
      fileRole: 'CACHE_REBUILDABLE',
      purpose: '开发语言包管理器预编译轮子与全局下载缓存',
      suggestedLevel: 1,
      levelLabel: 'L1 (安全自动清理)',
      reason: '仅用于避免重复联网下载的本地缓存，清空后可释放巨量空间，需要时会自动按需下载',
      action: 'delete',
      impactSummary: '零风险：后续安装同版本依赖时仅需重新从远程镜像拉取',
      canRebuild: true,
    };
  }

  // 4. Level 2: 需人工确认 (CLEANUP_CONFIRM = 2)
  // 回收站
  if (lower.includes('\\$recycle.bin')) {
    return {
      path: norm,
      bytes,
      extension: ext,
      vendor: 'Windows Recycle Bin',
      fileRole: 'TRANSIENT_TEMP',
      purpose: 'Windows 用户回收站已删除文件暂存区',
      suggestedLevel: 2,
      levelLabel: 'L2 (建议确认清空)',
      reason: '已被用户主动删除的文件，清空后将无法直接从回收站恢复',
      action: 'confirm',
      impactSummary: '清空后文件将无法直接从回收站撤回（需借助专业恢复工具）',
      canRebuild: false,
    };
  }

  // 历史多版本组件遗留 (如 MATLAB ServiceHost 旧版、旧 Edge 目录)
  if (/\\servicehost\\v202[0-5]\./i.test(norm) || /\\edgecore\\[0-9]/i.test(norm) || /\\dotnet\\shared\\.*\\(8\.|9\.)/i.test(norm)) {
    return {
      path: norm,
      bytes,
      extension: ext,
      vendor: 'Microsoft / MathWorks Shared Components',
      fileRole: 'BUILD_ARTIFACT',
      purpose: '历史多版本组件中弃用的旧版本补丁或运行时目录',
      suggestedLevel: 2,
      levelLabel: 'L2 (建议确认清理旧版)',
      reason: '宿主程序已有更新版本正常运行，保留该历史版本仅占用数百兆到数G空间',
      action: 'confirm',
      impactSummary: '确认无旧版依赖后可安全清除，腾出宝贵 C 盘空间',
      canRebuild: true,
    };
  }

  // 5. Level 3: 仅报告 / 深度决策 (CLEANUP_REPORT_ONLY = 3)
  // 虚拟化与系统镜像 (WSL2 / Docker / ISO)
  if (ext === '.vhdx' || ext === '.vdi' || ext === '.vmdk' || ext === '.iso' || lower.includes('\\docker\\wsl')) {
    return {
      path: norm,
      bytes,
      extension: ext,
      vendor: 'Virtualization (WSL2 / Docker / Hyper-V)',
      fileRole: 'VIRTUAL_DISK',
      purpose: 'Linux 子系统 / Docker 虚拟磁盘映像或系统安装镜像',
      suggestedLevel: 3,
      levelLabel: 'L3 (仅报告/容器核心资产)',
      reason: 'Linux 子系统的全部用户数据与容器。严禁直接物理删除！如需收缩应通过 wsl --compact 进行压缩',
      action: 'keep',
      impactSummary: '致命灾难：直接物理删除会导致整个 Linux 发行版与 Docker 容器彻底丢失',
      canRebuild: false,
    };
  }

  // 游戏核心资产 (Steam / 大型游戏)
  if (ext === '.pak' || lower.includes('steamlibrary') || lower.includes('hogwarts legacy') || lower.includes('modbundlecache')) {
    return {
      path: norm,
      bytes,
      extension: ext,
      vendor: '3D Game Engines (Unreal / Steam)',
      fileRole: 'GAME_ASSET',
      purpose: '大型 3D 游戏资源包或模组资源缓存',
      suggestedLevel: 3,
      levelLabel: 'L3 (游戏资产/不可删除)',
      reason: '游戏运行必须的数据包，删除会导致游戏报错并要求重新下载完整数据',
      action: 'keep',
      impactSummary: '导致游戏损坏或必须重新耗时下载校验数十 GB 资源',
      canRebuild: true,
    };
  }

  // 用户日常文档与媒体 (PDF / Office / 音视频 / 照片)
  if (['.pdf', '.docx', '.xlsx', '.pptx', '.mp4', '.mkv', '.mp3', '.png', '.jpg', '.zip', '.7z'].includes(ext)) {
    return {
      path: norm,
      bytes,
      extension: ext,
      vendor: 'User Personal Documents & Media',
      fileRole: 'USER_DOCUMENT',
      purpose: '用户个人办公文档、媒体文件或压缩档案',
      suggestedLevel: 3,
      levelLabel: 'L3 (用户私人文档)',
      reason: '属于用户个人私人创作或下载资产，智能体严禁擅自清理，必须完全由用户自主处置',
      action: 'keep',
      impactSummary: '可能导致用户珍贵照片、办公文档或个人资料永久丢失',
      canRebuild: false,
    };
  }

  // 6. 默认未知路径
  return {
    path: norm,
    bytes,
    extension: ext,
    vendor: 'Generic Application / System Path',
    fileRole: 'SYSTEM_CORE',
    purpose: '未分类应用程序工作目录或未标记文件',
    suggestedLevel: 3,
    levelLabel: 'L3 (未归类路径)',
    reason: '未命中已知且验证过的清理白名单，遵循 WinDirStat 稳健防御原则，仅报告不处置',
    action: 'keep',
    impactSummary: '未知影响：为确保系统与软件安全，坚决不进行盲目操作',
    canRebuild: false,
  };
}

/**
 * 生成大模型友好的 Mermaid 影响与风险研判图表
 */
export function generateImpactMermaid(candidates: AIInferenceResult[]): string {
  const l1Items = candidates.filter((c) => c.suggestedLevel === 1);
  const l2Items = candidates.filter((c) => c.suggestedLevel === 2);
  const l3Items = candidates.filter((c) => c.suggestedLevel === 3);
  const guardedItems = candidates.filter((c) => c.suggestedLevel === 0);

  const lines: string[] = [
    '```mermaid',
    'flowchart TD',
    '    Root["磁盘分析候选清单评估"] --> L1["🟢 L1 安全清理 (可自动入回收站)"]',
    '    Root --> L2["🟡 L2 需人工确认 (旧补丁/回收站清空)"]',
    '    Root --> L3["🔴 L3 仅深度报告 (AI权重/虚拟磁盘/个人文档)"]',
    '    Root --> Guard["🛡️ 代码隔离与禁区 (依赖隔离/桌面图标)"]',
  ];

  if (l1Items.length > 0) {
    const sumBytes = l1Items.reduce((acc, c) => acc + c.bytes, 0);
    lines.push(`    L1 --> L1Detail["${l1Items.length} 项 | 共 ${fmtSize(sumBytes)}\n(着色器/临时文件/崩溃日志)"]`);
  }
  if (l2Items.length > 0) {
    const sumBytes = l2Items.reduce((acc, c) => acc + c.bytes, 0);
    lines.push(`    L2 --> L2Detail["${l2Items.length} 项 | 共 ${fmtSize(sumBytes)}\n(旧版本残留/需用户授权)"]`);
  }
  if (l3Items.length > 0) {
    const sumBytes = l3Items.reduce((acc, c) => acc + c.bytes, 0);
    lines.push(`    L3 --> L3Detail["${l3Items.length} 项 | 共 ${fmtSize(sumBytes)}\n(严禁自动删除/建议外移)"]`);
  }
  if (guardedItems.length > 0) {
    lines.push(`    Guard --> GuardDetail["${guardedItems.length} 项\n(跨项目相同依赖严格豁免，零破坏代码)"]`);
  }

  lines.push('```');
  return lines.join('\n');
}

/**
 * 递归安全清理真正空的文件夹（保留 .gitkeep、项目根目录与桌面快捷方式保护）
 */
export function cleanEmptyFoldersRecursively(
  rootPath: string,
  opts: { force: boolean; preserveGitKeep?: boolean; onProgress?: (msg: string) => void }
): EmptyFolderResult {
  const result: EmptyFolderResult = { removedCount: 0, visitedCount: 0, removedPaths: [] };
  const root = rootPath.replace(/\\+$/, '');
  if (!existsSync(root)) return result;

  // 安全检查：严禁在盘符根目录、Windows、Desktop 直接整盘盲清
  if (/^[A-Za-z]:\\?$/.test(root) || /\\windows($|\\)/i.test(root) || /\\desktop($|\\)/i.test(root)) {
    opts.onProgress?.(`🛑 路径 [${root}] 属于系统保护区，跳过深度空目录收割`);
    return result;
  }

  function postOrderClean(currentDir: string): boolean {
    result.visitedCount++;
    if (isReparsePathSafe(currentDir)) return false;
    let entries;
    try {
      entries = readdirSync(toLong(currentDir), { withFileTypes: true });
    } catch {
      return false; // 无权限跳过
    }

    // 内部保护检查（不触碰 .git, Microsoft 核心区, GameVideos）
    if (/\\(\.git|microsoft|gamevideos)($|\\)/i.test(currentDir)) {
      return false;
    }

    // 检查是否包含 .gitkeep 占位符
    if (opts.preserveGitKeep !== false) {
      if (entries.some((e) => e.name.toLowerCase() === '.gitkeep' || e.name.toLowerCase() === '.gitkeep_protect')) {
        return false;
      }
    }

    let remainingCount = entries.length;

    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue; // 绝对不穿透符号链接/Junction
      if (entry.isDirectory()) {
        const full = path.join(currentDir, entry.name);
        try {
          const childIsEmpty = postOrderClean(full);
          if (childIsEmpty) remainingCount--;
        } catch {}
      }
    }

    // 若当前目录的所有子项均为空并被清除，且其自身不再包含任何内容
    if (remainingCount === 0 && currentDir.toLowerCase() !== root.toLowerCase()) {
      if (opts.force) {
        try {
          rmSync(toLong(currentDir), { recursive: true, force: true });
          result.removedCount++;
          result.removedPaths.push(currentDir);
          opts.onProgress?.(`🗑️ 已移除空文件夹: ${shortPath(currentDir)}`);
          return true;
        } catch {
          return false;
        }
      } else {
        result.removedCount++;
        result.removedPaths.push(currentDir);
        opts.onProgress?.(`🔍 [预览] 发现空文件夹: ${shortPath(currentDir)}`);
        return true;
      }
    }
    return false;
  }

  function isReparsePathSafe(p: string): boolean {
    try {
      const st = lstatSync(toLong(p), { throwIfNoEntry: false });
      return st ? st.isSymbolicLink() : true;
    } catch {
      return false;
    }
  }

  postOrderClean(root);
  return result;
}
