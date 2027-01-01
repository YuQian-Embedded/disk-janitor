// disk-janitor CLI — scan | dupes | clean-hash | apps | search | move | compress | clean | smart | apply | status
// 以 WinDirStat 全量源码功能为基线，叠加三层安全围栏、应用使用时间卸载建议、整理移动、WOF压缩与硬链接去重
import { parseArgs } from 'node:util';
import { writeFileSync, mkdirSync, readFileSync, existsSync, statSync, statfsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fmtSize, shortPath, bar, walkTree, searchTree, toLong, STATE_DIR } from './util.ts';
import { scanDrive, formatFocusTreeReport, type ScanResult } from './scan.ts';
import { formatExtensionMarkdownTable, generateExtensionMermaid, generateTreemapHtml } from './extension-analyzer.ts';
import { findDupes, saveDupesReport, loadDupesReport } from './dupes.ts';
import { RULES, collectCandidates } from './rules.ts';
import {
  cleanL1,
  cleanDupes,
  hardlinkMergeDupes,
  moveAndOrganizeItems,
  compressWithWof,
  emptyRecycleBin,
  saveManifest,
  recycleBatch,
  isGuarded,
  generateCleanupMermaid,
  type ManifestEntry,
} from './clean.ts';
import { inferPathPurpose, cleanEmptyFoldersRecursively } from './ai-analyzer.ts';
import { collectWindowsAppUsage, formatAppUsageReport } from './app-usage.ts';

function pushWechat(text: string): void {
  const notifyScript =
    process.env.DISK_JANITOR_WECHAT_SCRIPT ??
    path.join(os.homedir(), '.claude', 'automation', 'wechat', 'wechat-send.js');
  if (!existsSync(notifyScript)) return;
  try {
    const r = spawnSync(process.execPath, [notifyScript, text], {
      encoding: 'utf8',
      timeout: 60_000,
      windowsHide: true,
    });
    console.log(r.status === 0 ? '[推送] 微信已发送' : `[推送] 失败: ${(r.stderr || r.stdout || '').slice(0, 150)}`);
  } catch (e) {
    console.log(`[推送] 异常: ${e}`);
  }
}

function renderMarkdown(rs: ScanResult[]): string {
  const L: string[] = [`# 磁盘扫描与树状聚焦分析报告 (${new Date().toLocaleString('zh-CN')})`, ''];
  for (const r of rs) {
    const usedPct = r.totalBytes > 0 ? (1 - r.freeBytes / r.totalBytes) * 100 : 0;
    const focus = formatFocusTreeReport(r);
    L.push(
      `## ${r.drive}: — ${fmtSize(r.totalBytes - r.freeBytes)} 已用 / ${fmtSize(r.totalBytes)}（${usedPct.toFixed(1)}%，用时 ${r.durationSec.toFixed(1)}s，${r.fileCount.toLocaleString()} 文件）`,
      '',
      '`' + bar(usedPct, 30) + '`',
      '',
      '### 树状图热点剖析（大文件夹与内部大文件）',
      '```text',
      focus.asciiTree,
      '```',
      '',
      focus.mermaidTree,
      '',
      '### 扩展名调色板 Top 15',
      formatExtensionMarkdownTable(r.analyzedExtensions, fmtSize),
      '',
      generateExtensionMermaid(r.analyzedExtensions),
      '',
      '### 单文件最大 Top 50',
      '| 体积 | 物理占用 | 路径 |',
      '|---|---|---|'
    );
    for (const f of r.topFiles) L.push(`| ${fmtSize(f.bytes)} | ${fmtSize(f.physicalBytes)} | \`${shortPath(f.path)}\` |`);
    if (r.hardLinkDupBytes > 0) {
      L.push('', `> 硬链接物理校正: 物理占用比逻辑少 **${fmtSize(r.hardLinkDupBytes)}**（WinDirStat dev:FileId 去重）`);
    }
    L.push('');
  }
  return L.join('\n');
}

function anyWhereCollect(drives: string[]): Map<string, string[]> {
  const hits = new Map<string, string[]>();
  const add = (rule: string, p: string) => {
    const arr = hits.get(rule);
    if (arr) arr.push(p);
    else hits.set(rule, [p]);
  };
  for (const d of drives) {
    const root = d.toUpperCase() + ':\\';
    walkTree(root, {
      maxDepth: 12,
      onDir: (p) => {
        const base = p.slice(p.lastIndexOf('\\') + 1).toLowerCase();
        for (const rule of RULES) {
          if (rule.anywhereDirs?.some((n) => n.toLowerCase() === base)) add(rule.id, p);
          if (rule.anywhereGlobDirs?.some((g) => base.endsWith(g.toLowerCase()))) add(rule.id, p);
        }
      },
    });
  }
  return hits;
}

async function main(): Promise<number> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      drives: { type: 'string', default: 'C' },
      roots: { type: 'string' },
      'min-mb': { type: 'string', default: '10' },
      yes: { type: 'boolean', default: false },
      json: { type: 'string' },
      md: { type: 'string' },
      rules: { type: 'string' },
      decisions: { type: 'string' },
      push: { type: 'boolean', default: false },
      'recycle-bin': { type: 'boolean', default: false },
      threads: { type: 'string', default: '4' },
      'below-gb': { type: 'string' },
      treemap: { type: 'boolean', default: false },
      hashes: { type: 'string' },
      hardlink: { type: 'boolean', default: false },
      pattern: { type: 'string' },
      regex: { type: 'boolean', default: false },
      sources: { type: 'string' },
      dest: { type: 'string' },
      junction: { type: 'boolean', default: false },
      target: { type: 'string' },
      alg: { type: 'string', default: 'XPRESS8K' },
    },
  });

  const cmd = positionals[0] ?? 'status';
  const drives = (values.drives ?? 'C').split(',').map((d) => d.trim().replace(':', ''));
  mkdirSync(STATE_DIR, { recursive: true });
  const manifest: ManifestEntry[] = [];

  if (cmd === 'scan') {
    const results: ScanResult[] = [];
    for (const d of drives) {
      console.log(`== WinDirStat 全盘树状扫描 ${d}: ==`);
      const r = scanDrive(d);
      results.push(r);
      console.log(
        `  ${r.fileCount.toLocaleString()} 文件 / 逻辑 ${fmtSize(r.logicalBytes)} / 硬链接校正 ${fmtSize(r.hardLinkDupBytes)} / 剩余 ${fmtSize(r.freeBytes)} / 用时 ${r.durationSec.toFixed(1)}s`
      );
      if (values.treemap) {
        const htmlPath = generateTreemapHtml(r, path.join(STATE_DIR, `treemap-${r.drive}.html`));
        console.log(`  Treemap HTML -> ${htmlPath}`);
      }
    }
    const json = JSON.stringify(results, (k, v) => (k === 'children' || k === 'root' ? undefined : v), 2);
    const jsonPath = values.json ?? path.join(STATE_DIR, 'last-scan.json');
    writeFileSync(jsonPath, json, 'utf8');
    const mdPath = values.md ?? path.join(STATE_DIR, 'last-scan.md');
    writeFileSync(mdPath, renderMarkdown(results), 'utf8');
    console.log(`JSON -> ${jsonPath}\nMD   -> ${mdPath}`);
    if (values.push && results[0]) {
      const c = results[0];
      const usedPct = c.totalBytes > 0 ? ((1 - c.freeBytes / c.totalBytes) * 100).toFixed(1) : '?';
      pushWechat(`[disk-janitor] ${c.drive}: 已用 ${usedPct}%，剩 ${fmtSize(c.freeBytes)}；Top: ${shortPath(c.buckets[0]?.path ?? '')} ${fmtSize(c.buckets[0]?.bytes ?? 0)}`);
    }
    return 0;
  }

  if (cmd === 'dupes' || cmd === 'clean-hash') {
    const hashQueries = values.hashes
      ? values.hashes
          .split(',')
          .map((x) => x.trim())
          .filter(Boolean)
      : undefined;

    let groups;
    if (cmd === 'clean-hash' && !values.roots) {
      const snap = loadDupesReport();
      if (!snap) {
        console.error('错误: 尚未保存过查重报告 (state/last-dupes.json)，请先运行 dupes 或传入 --roots');
        return 2;
      }
      groups = snap.groups;
    } else {
      const roots = values.roots ? values.roots.split(',') : drives.map((d) => d + ':\\');
      const minMb = Number(values['min-mb']);
      console.log(`== 重复文件检测（≥${minMb}MB，${values.threads} 线程，根: ${roots.join(', ')}）==`);
      groups = await findDupes(roots, minMb, Number(values.threads), (m) => console.log('  ' + m));
      const jsonPath = values.json ?? path.join(STATE_DIR, 'last-dupes.json');
      saveDupesReport(roots, minMb, groups, jsonPath);
      console.log(`JSON -> ${jsonPath}`);
    }

    if (values.hardlink) {
      const hm = hardlinkMergeDupes(groups, {
        yes: values.yes,
        selectedHashes: hashQueries,
        manifest,
        onProgress: (m) => console.log('  ' + m),
      });
      if (values.yes) saveManifest(manifest);
      console.log(`硬链接合并: 省 ${fmtSize(hm.savedBytes)} (${hm.mergedCount} 项)`);
      return 0;
    }

    const r = cleanDupes(groups, {
      yes: values.yes,
      selectedHashes: hashQueries,
      manifest,
      onProgress: (m) => console.log('  ' + m),
    });
    if (values.yes) {
      const mf = saveManifest(manifest);
      console.log(`已回收 ${fmtSize(r.freedBytes)}（匹配 ${r.matchedGroups} 组，受保护跳过 ${r.skippedProtected}，硬链接跳过 ${r.skippedHardlinks}）\nmanifest -> ${mf}`);
      if (values.push) pushWechat(`[disk-janitor] 重复清理完成：回收 ${fmtSize(r.freedBytes)}`);
    } else {
      console.log(`dry-run：将回收 ${fmtSize(r.wouldFreeBytes)}（匹配 ${r.matchedGroups} 组，加 --yes 执行）`);
    }
    return 0;
  }

  if (cmd === 'apps') {
    const minMb = Number(values['min-mb'] ?? '50');
    const evals = collectWindowsAppUsage(minMb);
    console.log(formatAppUsageReport(evals, 30));
    return 0;
  }

  if (cmd === 'search') {
    if (!values.pattern) {
      console.error('需要 --pattern <通配符或正则>');
      return 2;
    }
    const roots = values.roots ? values.roots.split(',') : drives.map((d) => d + ':\\');
    const minBytes = Number(values['min-mb'] ?? '0') * 1024 * 1024;
    const hits = searchTree(roots, { pattern: values.pattern, useRegex: values.regex, minBytes });
    console.log(`检索到 ${hits.length} 项匹配 [${values.pattern}]:`);
    for (const h of hits) {
      console.log(`  ${h.isDir ? '📁' : '📄'} ${fmtSize(h.bytes).padStart(10)} | ${shortPath(h.path)}`);
    }
    return 0;
  }

  if (cmd === 'move') {
    if (!values.sources || !values.dest) {
      console.error('需要 --sources <p1,p2> --dest <目标目录>');
      return 2;
    }
    const srcs = values.sources.split(',').map((s) => s.trim()).filter(Boolean);
    const r = moveAndOrganizeItems(srcs, values.dest, { yes: values.yes, createJunction: values.junction, manifest });
    for (const d of r.details) console.log('  ' + d);
    if (values.yes) console.log(`manifest -> ${saveManifest(manifest)}`);
    return 0;
  }

  if (cmd === 'compress') {
    if (!values.target) {
      console.error('需要 --target <目录或文件路径>');
      return 2;
    }
    const alg = (values.alg?.toUpperCase() ?? 'XPRESS8K') as any;
    const r = compressWithWof(values.target, alg);
    console.log(r.output);
    return r.ok ? 0 : 1;
  }

  if (cmd === 'smart' || cmd === 'ai') {
    console.log(`== 🧠 WinDirStat 智能清理与 AI 路径推断 (盘符: ${drives.join(',')}) ==`);
    const cands = collectCandidates(drives);
    const inferences = cands.map((c) => ({ ...inferPathPurpose(c.path, c.bytes), rule: c.rule, mode: c.mode }));
    const l1 = inferences.filter((x) => x.suggestedLevel === 1);
    const l2 = inferences.filter((x) => x.suggestedLevel === 2);
    const l3 = inferences.filter((x) => x.suggestedLevel === 3);

    console.log(`\n【L1 安全可自动清理】(${l1.length} 项):`);
    for (const item of l1) console.log(`  🗑️ ${fmtSize(item.bytes).padStart(9)} | ${shortPath(item.path)} — ${item.purpose}`);
    if (l2.length > 0) {
      console.log(`\n【L2 需确认项】(${l2.length} 项):`);
      for (const item of l2) console.log(`  ⚠️ ${fmtSize(item.bytes).padStart(9)} | ${shortPath(item.path)} — ${item.purpose}`);
    }
    if (l3.length > 0) {
      console.log(`\n【L3 大件/核心/外迁评估】(${l3.length} 项):`);
      for (const item of l3.slice(0, 8)) console.log(`  ℹ️ ${fmtSize(item.bytes).padStart(9)} | ${shortPath(item.path)} — ${item.impactSummary}`);
    }

    if (!values.yes) {
      console.log(`\n💡 [dry-run] 可安全移入回收站: ${fmtSize(l1.reduce((n, x) => n + x.bytes, 0))}`);
      return 0;
    }
    const candsToClean = cands.filter((c) => l1.some((x) => x.path.toLowerCase() === c.path.toLowerCase()));
    const r = cleanL1(candsToClean, { yes: true, manifest, onProgress: (m) => console.log('  ' + m) });
    const mf = saveManifest(manifest);
    console.log(`✅ 移入回收站的逻辑大小: ${fmtSize(r.freedBytes)}\nmanifest -> ${mf}`);
    if (values.push) pushWechat(`[disk-janitor] 智能清理：移入回收站 ${fmtSize(r.freedBytes)}；C 剩 ${fmtSize(driveFree('C') ?? 0)}`);
    return 0;
  }

  if (cmd === 'clean') {
    const belowGb = values['below-gb'] ? Number(values['below-gb']) : null;
    if (belowGb !== null) {
      const free = driveFree('C');
      if (free !== null && free > belowGb * 1024 ** 3) {
        console.log(`C 盘剩余 ${fmtSize(free)} > ${belowGb} GB，本轮跳过`);
        return 0;
      }
    }
    if (values['recycle-bin']) {
      if (!values.yes) {
        console.log('dry-run：将清空回收站（加 --yes 执行）');
        return 0;
      }
      const ok = emptyRecycleBin(values.drives === 'C' && drives.length === 1 ? 'C' : undefined);
      console.log(ok ? '回收站已清空' : '回收站清空失败');
      return ok ? 0 : 1;
    }
    console.log(`== L1 规则清理（盘: ${drives.join(',')}）==`);
    const cands = collectCandidates(drives);
    const l1 = cands.filter((c) => c.level === 1);
    for (const c of cands) {
      console.log(`  L${c.level} [${c.rule}] ${shortPath(c.path)} — ${fmtSize(c.bytes)}${c.level > 1 ? '（仅报告）' : ''}`);
    }
    const rulesFilter = values.rules ? values.rules.split(',') : undefined;
    const r = cleanL1(l1, { yes: values.yes, rulesFilter, manifest, onProgress: (m) => console.log('  ' + m) });
    const mf = saveManifest(manifest);
    if (values.yes) {
      console.log(`已安全移入回收站 ${fmtSize(r.freedBytes)}\nmanifest -> ${mf}`);
      if (values.push) pushWechat(`[disk-janitor] L1 清理：释放 ${fmtSize(r.freedBytes)}；C 盘剩余 ${fmtSize(driveFree('C') ?? 0)}`);
    } else {
      console.log(`dry-run：将移入回收站 ${fmtSize(r.wouldFreeBytes)}（加 --yes 执行）`);
    }
    return 0;
  }

  if (cmd === 'apply') {
    const file = values.decisions;
    if (!file || !existsSync(file)) {
      console.error('需要 --decisions <决策文件>');
      return 2;
    }
    const data = JSON.parse(readFileSync(file, 'utf8'));
    const ds: Array<{ path: string; action: string }> = data.decisions ?? [];
    const toDelete = ds.filter((x) => x.action === 'delete');
    const toArchive = ds.filter((x) => x.action === 'archive');
    let budget = 2 * 1024 ** 3;
    const delList: Array<{ path: string; bytes: number }> = [];
    for (const d of toDelete) {
      if (delList.length >= 20) continue;
      if (isGuarded(d.path)) continue;
      const bytes = require0(d.path);
      if (bytes > budget) continue;
      budget -= bytes;
      delList.push({ path: d.path, bytes });
    }
    if (!values.yes) {
      console.log(`dry-run：将回收 ${delList.length} 个，归档 ${toArchive.length} 个`);
      return 0;
    }
    const freed = recycleBatch(delList, manifest);
    const mf = saveManifest(manifest);
    console.log(`已回收 ${fmtSize(freed)}；manifest -> ${mf}`);
    return 0;
  }

  if (cmd === 'status') {
    for (const d of ['C', 'D', 'E', 'F']) {
      const free = driveFree(d);
      if (free === null) continue;
      console.log(`${d}: 剩余 ${fmtSize(free)}`);
    }
    return 0;
  }

  console.error(`未知子命令: ${cmd}`);
  return 2;
}

function require0(p: string): number {
  const st = statSync(toLong(p), { throwIfNoEntry: false });
  return !st || st.isDirectory() ? 0 : Number(st.size);
}

function driveFree(d: string): number | null {
  try {
    const s = statfsSync(d + ':\\', { bigint: true });
    return Number(s.bsize * s.bavail);
  } catch {
    return null;
  }
}

process.exit(await main());
