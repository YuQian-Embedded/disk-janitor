// disk-janitor — scripts/real-disk-eval.ts
// 真实 C: 与 D: 盘只读分析与大模型研判报告生成器（只读安全，绝不修改真实磁盘）
import os from 'node:os';
import path from 'node:path';
import { scanDrive } from '../src/scan.ts';
import { findDupes } from '../src/dupes.ts';
import { inferPathPurpose, generateImpactMermaid } from '../src/ai-analyzer.ts';
import { formatExtensionMarkdownTable, generateExtensionMermaid } from '../src/extension-analyzer.ts';
import { loadAgentConfig } from '../src/agent-config.ts';
import { fmtSize, shortPath } from '../src/util.ts';

async function evaluateRealDisks() {
  console.log(`\n======================================================`);
  console.log(`🔍 正在对真实 C 盘与 D 盘执行 WinDirStat 视觉深度扫描与只读研判...`);
  console.log(`======================================================\n`);

  const cfg = loadAgentConfig();
  console.log(`本地智能体当前监控盘符: ${cfg.activeDrives.join(', ')}`);
  console.log(`空间预警红线: < ${cfg.minFreeGbThreshold} GB\n`);

  // 1. 扫描真实 C 盘 (仅扫描前 10000 个文件快速抽样或全盘)
  console.log(`⏳ 正在扫描 C 盘目录树与扩展名统计 (NTFS 硬链接去重校正)...`);
  const cScan = scanDrive('C');
  console.log(`✅ C 盘扫描完成！耗时: ${cScan.durationSec.toFixed(1)}s, 文件总数: ${cScan.fileCount.toLocaleString()}`);
  console.log(`   总容量: ${fmtSize(cScan.totalBytes)} | 剩余: ${fmtSize(cScan.freeBytes)} | 逻辑大小: ${fmtSize(cScan.logicalBytes)} | 硬链接校正: ${fmtSize(cScan.hardLinkDupBytes)}\n`);

  console.log(`### C 盘文件扩展名调色板排行榜 (Top 10):`);
  console.log(formatExtensionMarkdownTable(cScan.analyzedExtensions.slice(0, 10), fmtSize));
  console.log(`\n` + generateExtensionMermaid(cScan.analyzedExtensions.slice(0, 10)) + `\n`);

  console.log(`### C 盘单文件最大体积 Top 10:`);
  cScan.topFiles.slice(0, 10).forEach((f, idx) => {
    console.log(`  ${idx + 1}. [${fmtSize(f.bytes)}] ${shortPath(f.path)}`);
  });

  // 对 C 盘 Top 5 最大文件进行 AI 多维度用途推断
  console.log(`\n⏳ 对 C 盘 Top 5 最大文件进行 AI 用途与删除影响研判:`);
  const cInferences = cScan.topFiles.slice(0, 5).map((f) => inferPathPurpose(f.path, f.bytes));
  for (const info of cInferences) {
    console.log(`- 路径: ${shortPath(info.path)} (${fmtSize(info.bytes)})`);
    console.log(`  所属软件: ${info.vendor} | 角色: ${info.fileRole} | 评级: ${info.levelLabel}`);
    console.log(`  用途: ${info.purpose}`);
    console.log(`  影响: ${info.impactSummary}`);
  }

  // 2. 查重测试 (以用户下载目录为例，安全只读查重)
  console.log(`\n⏳ 正在对用户下载区执行渐进哈希查重 (≥ 50MB)...`);
  const dupes = await findDupes([path.join(os.homedir(), 'Downloads')], 50, 4);
  const safeDupes = dupes.filter((g) => !g.protectedZone && !g.isCodeIsolation);
  const safeWaste = safeDupes.reduce((acc, g) => acc + g.waste, 0);

  console.log(`✅ 查重分析完成！发现 ${dupes.length} 组重复文件，可安全回收空间: ${fmtSize(safeWaste)}`);
  for (const g of safeDupes.slice(0, 5)) {
    console.log(`  - 哈希: ${g.hash.slice(0, 16)} | 单文件: ${fmtSize(g.bytes)} | 浪费: ${fmtSize(g.waste)}`);
    console.log(`    推荐保留: ${shortPath(g.keep)}`);
    console.log(`    可回收项: ${g.files.filter((f) => f !== g.keep).map((f) => shortPath(f)).join(', ')}`);
  }

  console.log(`\n` + generateImpactMermaid(cInferences) + `\n`);
  console.log(`======================================================`);
  console.log(`🎉 真实磁盘安全只读研判完成！报告生成完毕。`);
  console.log(`======================================================\n`);
}

evaluateRealDisks().catch(console.error);
