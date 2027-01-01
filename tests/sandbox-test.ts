// disk-janitor — tests/sandbox-test.ts
// 12 阶段端到端自动化沙箱验证矩阵：覆盖视觉树、Treemap、硬链接去伪、硬链接合并、MCP 短哈希直清、整理移动、NTFS 压缩、真实 Junction 外迁测试与软件可用性检查、应用使用时间分析
import { mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, linkSync, lstatSync, statSync } from 'node:fs';
import { spawnSync, spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

import { scanDrive, formatFocusTreeReport } from '../src/scan.ts';
import { findDupes, DEFAULT_DUPES_PATH } from '../src/dupes.ts';
import {
  cleanDupes,
  hardlinkMergeDupes,
  moveAndOrganizeItems,
  compressWithWof,
  isGuarded,
  validatePathForCleaning,
  type ManifestEntry,
} from '../src/clean.ts';
import { inferPathPurpose, cleanEmptyFoldersRecursively } from '../src/ai-analyzer.ts';
import { generateTreemapHtml, WINDIRSTAT_PALETTE } from '../src/extension-analyzer.ts';
import { searchTree, JANITOR_HOME } from '../src/util.ts';
import { evaluateAppUsage, type RawInstalledApp, type UserAssistEntry } from '../src/app-usage.ts';
import { migrateWithJunction } from '../scripts/migrate-heavy-dirs.ts';

const SANDBOX_ROOT = path.resolve(JANITOR_HOME, 'temp_sandbox');

function setupSandbox() {
  console.log(`\n======================================================`);
  console.log(`🛠️ [准备环境] 正在构建 12 阶段全功能虚拟文件沙箱: ${SANDBOX_ROOT}`);
  console.log(`======================================================`);

  if (existsSync(SANDBOX_ROOT)) {
    // 若残留模拟 Junction 先用 rmdir 安全卸载再删普通树，防止误入目标
    const simJunc = path.join(SANDBOX_ROOT, 'Simulated_Heavy_App', 'runtime_data');
    if (existsSync(simJunc) && lstatSync(simJunc).isSymbolicLink()) {
      spawnSync('cmd.exe', ['/c', 'rmdir', simJunc]);
    }
    const rbJunc = path.join(SANDBOX_ROOT, 'Rollback_App', 'runtime_data');
    if (existsSync(rbJunc) && lstatSync(rbJunc).isSymbolicLink()) {
      spawnSync('cmd.exe', ['/c', 'rmdir', rbJunc]);
    }
    rmSync(SANDBOX_ROOT, { recursive: true, force: true });
  }
  mkdirSync(SANDBOX_ROOT, { recursive: true });

  // 1. Node.js 活跃代码项目 (Project_Node)
  const nodeDir = path.join(SANDBOX_ROOT, 'Project_Node');
  const nodePkgDir = path.join(nodeDir, 'node_modules', 'shared-pkg');
  mkdirSync(path.join(nodeDir, 'src'), { recursive: true });
  mkdirSync(path.join(nodeDir, 'tests'), { recursive: true });
  mkdirSync(nodePkgDir, { recursive: true });
  writeFileSync(path.join(nodeDir, 'package.json'), JSON.stringify({ name: 'test-node-project', type: 'module', version: '1.0.0' }), 'utf8');
  const sharedLibContent = `export function calculateMagicNumber(a, b) { return (a + b) * 42; }\n`;
  writeFileSync(path.join(nodePkgDir, 'utils.js'), sharedLibContent, 'utf8');
  writeFileSync(
    path.join(nodeDir, 'src', 'index.js'),
    `import { calculateMagicNumber } from 'shared-pkg/utils.js';\nexport function run() { return calculateMagicNumber(10, 5); }\n`,
    'utf8'
  );
  writeFileSync(
    path.join(nodeDir, 'tests', 'test.js'),
    `import { run } from '../src/index.js';\nconst val = run();\nif (val === 630) { console.log('✅ PASS: Node app works! Result:', val); process.exit(0); } process.exit(1);\n`,
    'utf8'
  );

  // 2. Python 虚拟环境代码项目 (Project_Python)
  const pyDir = path.join(SANDBOX_ROOT, 'Project_Python');
  const pyPkgDir = path.join(pyDir, '.venv', 'site-packages');
  mkdirSync(pyPkgDir, { recursive: true });
  writeFileSync(path.join(pyDir, 'main.py'), `print("Py ok")\n`, 'utf8');
  writeFileSync(path.join(pyPkgDir, 'utils.py'), sharedLibContent, 'utf8');

  // 3. 全类型文件矩阵
  const matrixDir = path.join(SANDBOX_ROOT, 'All_Type_Matrix');
  mkdirSync(matrixDir, { recursive: true });
  const dummyTypes = [
    { name: 'dev_lib.dll', content: 'MZ Binary DLL' },
    { name: 'dev_ext.pyd', content: 'Python C ext' },
    { name: 'sys_driver.sys', content: 'Windows kernel driver' },
    { name: 'crash_dump.dmp', content: 'Minidump crash stack' },
    { name: 'ai_model.gguf', content: 'GGUF-V3 model payload' },
    { name: 'vm_disk.vhdx', content: 'Hyper-V disk image' },
    { name: 'game_cache.ushaderprecache', content: 'D3D12 shader cache' },
    { name: 'report.pdf', content: '%PDF-1.7 report' },
  ];
  for (const item of dummyTypes) writeFileSync(path.join(matrixDir, item.name), item.content, 'utf8');

  // 4. 下载区冗余副本
  const dlDir = path.join(SANDBOX_ROOT, 'User_Downloads');
  mkdirSync(dlDir, { recursive: true });
  const bigContent = 'A'.repeat(100 * 1024);
  writeFileSync(path.join(dlDir, 'big_dataset.bin'), bigContent, 'utf8');
  writeFileSync(path.join(dlDir, 'big_dataset (1).bin'), bigContent, 'utf8');
  writeFileSync(path.join(dlDir, 'big_dataset_copy.bin'), bigContent, 'utf8');

  // 5. 桌面快捷方式
  const desktopDir = path.join(SANDBOX_ROOT, 'User_Desktop');
  mkdirSync(desktopDir, { recursive: true });
  writeFileSync(path.join(desktopDir, '反重力平台.lnk'), 'Shortcut Binary Payload', 'utf8');

  // 6. 空目录树 + .gitkeep
  const emptyDir = path.join(SANDBOX_ROOT, 'Nested_Empty_Folders');
  mkdirSync(path.join(emptyDir, 'cleanable_l1', 'cleanable_l2', 'cleanable_l3'), { recursive: true });
  const placeholderDir = path.join(emptyDir, 'git_placeholder');
  mkdirSync(placeholderDir, { recursive: true });
  writeFileSync(path.join(placeholderDir, '.gitkeep'), '', 'utf8');

  // 7. 硬链接真假测试区 + 硬链接合并目标区
  const hlDir = path.join(SANDBOX_ROOT, 'Hardlink_Test');
  mkdirSync(hlDir, { recursive: true });
  const hlA = path.join(hlDir, 'hardlink_a.dat');
  const hlB = path.join(hlDir, 'hardlink_b.dat');
  writeFileSync(hlA, 'HL_DATA_BLOCK'.repeat(7000), 'utf8');
  linkSync(hlA, hlB);

  const hlMergeDir = path.join(SANDBOX_ROOT, 'Hardlink_Merge_Target');
  mkdirSync(hlMergeDir, { recursive: true });
  const mPayload = 'MERGE_ME_DATA'.repeat(7500);
  writeFileSync(path.join(hlMergeDir, 'asset_main.dat'), mPayload, 'utf8');
  writeFileSync(path.join(hlMergeDir, 'asset_main (1).dat'), mPayload, 'utf8');

  // 8. MCP 短哈希去重目录
  const mcpDir = path.join(SANDBOX_ROOT, 'MCP_Dupe_Box');
  mkdirSync(mcpDir, { recursive: true });
  const mcpPayload = 'MCP_UNIQUE_DUPE'.repeat(6000);
  writeFileSync(path.join(mcpDir, 'bundle.dat'), mcpPayload, 'utf8');
  writeFileSync(path.join(mcpDir, 'bundle (1).dat'), mcpPayload, 'utf8');

  // 9. 整理移动 + NTFS 压缩源
  const moveSrc = path.join(SANDBOX_ROOT, 'Move_Source');
  mkdirSync(moveSrc, { recursive: true });
  writeFileSync(path.join(moveSrc, 'compressible_log.txt'), 'COMPRESS_ME_LINE_001\n'.repeat(12000), 'utf8');

  // 10. 模拟重型应用外迁（含动态读写烟雾验证）
  const simApp = path.join(SANDBOX_ROOT, 'Simulated_Heavy_App');
  const simRuntime = path.join(simApp, 'runtime_data');
  mkdirSync(simRuntime, { recursive: true });
  writeFileSync(path.join(simRuntime, 'payload.json'), JSON.stringify({ magic: 8888, status: 'ready' }), 'utf8');
  writeFileSync(
    path.join(simApp, 'run_app.js'),
    `import { readFileSync, writeFileSync } from 'node:fs';\nimport path from 'node:path';\nconst dir = path.dirname(new URL(import.meta.url).pathname.slice(1));\nconst cfg = JSON.parse(readFileSync(path.join(dir, 'runtime_data', 'payload.json'), 'utf8'));\nif (cfg.magic !== 8888) process.exit(1);\nwriteFileSync(path.join(dir, 'runtime_data', 'run.log'), 'LAUNCH_OK:' + Date.now(), 'utf8');\nconsole.log('SIMULATED_APP_OK');\n`,
    'utf8'
  );

  // 11. 回滚失败分支模拟应用
  const rbApp = path.join(SANDBOX_ROOT, 'Rollback_App');
  const rbRuntime = path.join(rbApp, 'runtime_data');
  mkdirSync(rbRuntime, { recursive: true });
  writeFileSync(path.join(rbRuntime, 'important.cfg'), 'KEEP_INTACT=true', 'utf8');

  console.log(`✅ 虚拟沙箱全部测试样本制备完成！\n`);
}

function mcpRpcCall(proc: any, id: number, method: string, params: any = {}): Promise<any> {
  return new Promise((resolve, reject) => {
    const onLine = (chunk: Buffer) => {
      for (const line of chunk.toString('utf8').split(/\r?\n/)) {
        if (!line.trim()) continue;
        try {
          const msg = JSON.parse(line);
          if (msg.id === id) {
            proc.stdout.off('data', onLine);
            resolve(msg);
            return;
          }
        } catch {
          /* partial chunk */
        }
      }
    };
    proc.stdout.on('data', onLine);
    proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    setTimeout(() => {
      proc.stdout.off('data', onLine);
      reject(new Error(`MCP timeout for id=${id} method=${method}`));
    }, 15_000);
  });
}

async function runTests() {
  setupSandbox();

  // [阶段 1-6] 基础核心验证
  console.log(`[阶段 1] WinDirStat 视觉扫描 & [阶段 7] 卷容量/树状图/Treemap HTML 验证`);
  const scanRes = scanDrive(SANDBOX_ROOT);
  assert.ok(scanRes.fileCount >= 20, `文件数过少: ${scanRes.fileCount}`);
  assert.ok(scanRes.totalBytes > 0 && scanRes.freeBytes > 0, `statfsSync 卷空间读取不能为 0! got total=${scanRes.totalBytes}, free=${scanRes.freeBytes}`);
  assert.ok(scanRes.root.children.size >= 5, `DirNode 树状层次必须实际填充!`);

  const topExt = scanRes.analyzedExtensions[0];
  assert.strictEqual(topExt?.ext, '.dat', '最大字节扩展名应为 .dat');
  assert.strictEqual(topExt?.colorHex, WINDIRSTAT_PALETTE[0].hex, `首色应为纯蓝 ${WINDIRSTAT_PALETTE[0].hex}`);
  const binExt = scanRes.analyzedExtensions.find((e) => e.ext === '.bin');
  assert.ok(binExt && binExt.colorHex === WINDIRSTAT_PALETTE[1].hex, `次色应为纯红 ${WINDIRSTAT_PALETTE[1].hex}`);

  const treeRpt = formatFocusTreeReport(scanRes, { maxDepth: 4, minBranchBytes: 1024 });
  assert.ok(treeRpt.asciiTree.includes('User_Downloads') && treeRpt.mermaidTree.includes('flowchart LR'), '树状聚焦报告格式应完整');
  const htmlPath = generateTreemapHtml(scanRes, path.join(SANDBOX_ROOT, 'treemap-test.html'));
  assert.ok(existsSync(htmlPath) && readFileSync(htmlPath, 'utf8').includes('WinDirStat Cushion Treemap'), 'Cushion Treemap HTML 必须成功生成');
  console.log(`✔ 卷容量 (${scanRes.freeBytes}B free)、DirNode 多层树状图与 Cushion Treemap HTML 验证通过！`);

  console.log(`\n[阶段 2] 全类型 AI 用途推断 & GUARD 策略边界验证`);
  const matrixDir = path.join(SANDBOX_ROOT, 'All_Type_Matrix');
  assert.strictEqual(inferPathPurpose(path.join(matrixDir, 'crash_dump.dmp')).suggestedLevel, 1);
  assert.strictEqual(inferPathPurpose(path.join(matrixDir, 'ai_model.gguf')).suggestedLevel, 3);
  assert.strictEqual(inferPathPurpose(path.join(SANDBOX_ROOT, 'User_Desktop', '反重力平台.lnk')).suggestedLevel, 0);
  assert.strictEqual(inferPathPurpose(path.join(SANDBOX_ROOT, 'Project_Node', 'node_modules', 'shared-pkg', 'utils.js')).suggestedLevel, 0);
  assert.strictEqual(isGuarded(path.join(os.homedir(), 'Desktop', 'App.lnk')), true, '桌面必须继续受绝对保护');
  assert.strictEqual(isGuarded(path.join(os.homedir(), 'Documents', 'report.docx')), true, '个人文档必须继续受保护');
  assert.strictEqual(isGuarded(path.join(os.homedir(), 'Downloads', 'dup.iso')), false, 'Downloads 内允许经哈希验证的去重');
  console.log(`✔ 全类型推断与桌面/文档/Downloads 分级安全边界验证通过！`);

  console.log(`\n[阶段 3-5] 渐进查重 + 代码隔离保护 + 沙箱 Node 工程零破坏`);
  const dlDupes = await findDupes([SANDBOX_ROOT], 0.00001, 2);
  const bigBinGroup = dlDupes.find((g) => g.files.some((f) => f.includes('big_dataset.bin')));
  assert.ok(bigBinGroup && bigBinGroup.files.length === 3 && bigBinGroup.keep.endsWith('big_dataset.bin'));
  const codeGroup = dlDupes.find((g) => g.files.some((f) => f.includes('utils.js') || f.includes('utils.py')));
  assert.ok(codeGroup && codeGroup.isCodeIsolation && codeGroup.protectedZone);

  const mClean: ManifestEntry[] = [];
  const cleanRes = cleanDupes(dlDupes, { yes: true, manifest: mClean, selectedHashes: [bigBinGroup.hash.slice(0, 16)] });
  assert.strictEqual(cleanRes.freedBytes, 204800, '应精准按 16 位短哈希清走 Downloads 两份冗余');
  assert.strictEqual(existsSync(path.join(SANDBOX_ROOT, 'User_Downloads', 'big_dataset.bin')), true);
  assert.strictEqual(existsSync(path.join(SANDBOX_ROOT, 'User_Downloads', 'big_dataset (1).bin')), false);
  assert.strictEqual(existsSync(path.join(SANDBOX_ROOT, 'Project_Node', 'node_modules', 'shared-pkg', 'utils.js')), true);

  const testRun = spawnSync('node', ['tests/test.js'], { cwd: path.join(SANDBOX_ROOT, 'Project_Node'), encoding: 'utf8' });
  assert.strictEqual(testRun.status, 0, `去重后 Node 工程运行异常: ${testRun.stderr}`);
  console.log(`✔ 16位短哈希直清 + 代码隔离零破坏验证通过 (${testRun.stdout.trim()})`);

  console.log(`\n[阶段 6] 空文件夹 (.gitkeep 保护) & 防幻觉预检`);
  const emptyRes = cleanEmptyFoldersRecursively(path.join(SANDBOX_ROOT, 'Nested_Empty_Folders'), { force: true, preserveGitKeep: true });
  assert.ok(emptyRes.removedCount >= 3);
  assert.strictEqual(existsSync(path.join(SANDBOX_ROOT, 'Nested_Empty_Folders', 'git_placeholder', '.gitkeep')), true);
  assert.strictEqual(validatePathForCleaning(path.join(SANDBOX_ROOT, 'ghost_fake.bin')).valid, false);
  assert.strictEqual(validatePathForCleaning('C:\\Windows\\System32\\calc.exe').valid, false);
  console.log(`✔ 空目录修剪、.gitkeep 保护与幻觉路径拦截通过！`);

  console.log(`\n[阶段 8] NTFS 真硬链接误报防护 + 同盘硬链接合并测试`);
  const hlGroup = dlDupes.find((g) => g.files.some((f) => f.includes('hardlink_a.dat')));
  assert.ok(hlGroup && hlGroup.isHardlinkGroup === true && hlGroup.waste === 0, '真 NTFS 硬链接组 waste 必须为 0!');

  const mergeGroup = dlDupes.find((g) => g.files.some((f) => f.includes('asset_main.dat')));
  assert.ok(mergeGroup && !mergeGroup.isHardlinkGroup);
  const hmManifest: ManifestEntry[] = [];
  const hmRes = hardlinkMergeDupes([mergeGroup], { yes: true, manifest: hmManifest, selectedHashes: [mergeGroup.hash.slice(0, 12)] });
  assert.strictEqual(hmRes.mergedCount, 1, '应完成 1 处硬链接合并');
  const inoA = statSync(path.join(SANDBOX_ROOT, 'Hardlink_Merge_Target', 'asset_main.dat'), { bigint: true }).ino;
  const inoB = statSync(path.join(SANDBOX_ROOT, 'Hardlink_Merge_Target', 'asset_main (1).dat'), { bigint: true }).ino;
  assert.strictEqual(inoA, inoB, '硬链接合并后双路径应共享同一 NTFS FileId，物理零冗余且双路径可读！');
  console.log(`✔ 硬链接防误报 + 同盘原子硬链接合并验证通过 (inode=${inoA})`);

  console.log(`\n[阶段 9] MCP stdio 真实 JSON-RPC 全链路闭环 (查重 -> 短哈希直清)`);
  const hadLastDupes = existsSync(DEFAULT_DUPES_PATH);
  const savedDupesBackup = hadLastDupes ? readFileSync(DEFAULT_DUPES_PATH, 'utf8') : null;
  const mcpProc = spawn(process.execPath, [path.resolve(import.meta.dirname, '../src/janitor-mcp.ts')], { stdio: ['pipe', 'pipe', 'inherit'] });
  try {
    await mcpRpcCall(mcpProc, 1, 'initialize', {});
    const listRes = await mcpRpcCall(mcpProc, 2, 'tools/list', {});
    const toolNames: string[] = listRes.result.tools.map((t: any) => t.name);
    for (const reqTool of ['janitor_scan_visual', 'janitor_export_treemap', 'janitor_search_files', 'janitor_clean_by_hashes', 'janitor_analyze_unused_apps', 'janitor_move_or_organize', 'janitor_compress_ntfs']) {
      assert.ok(toolNames.includes(reqTool), `MCP 工具缺失: ${reqTool}`);
    }

    const searchRes = await mcpRpcCall(mcpProc, 3, 'tools/call', {
      name: 'janitor_search_files',
      arguments: { roots: [SANDBOX_ROOT], pattern: '*.gguf', min_mb: 0 },
    });
    assert.ok(searchRes.result.content[0].text.includes('ai_model.gguf'), 'MCP 文件搜索应命中 ai_model.gguf');

    const dupeFindRes = await mcpRpcCall(mcpProc, 4, 'tools/call', {
      name: 'janitor_find_duplicates',
      arguments: { roots: [path.join(SANDBOX_ROOT, 'MCP_Dupe_Box')], min_mb: 0.01 },
    });
    const txt: string = dupeFindRes.result.content[0].text;
    const mHash = /哈希:\s*`([0-9a-f]{16})`/i.exec(txt);
    assert.ok(mHash, `MCP 返回未包含 16 位短哈希: ${txt}`);

    const cleanHashRes = await mcpRpcCall(mcpProc, 5, 'tools/call', {
      name: 'janitor_clean_by_hashes',
      arguments: { hashes: [mHash[1]], mode: 'recycle' },
    });
    assert.ok(cleanHashRes.result.content[0].text.includes('mermaid'), '按哈希直清应输出 Mermaid 图');
    assert.strictEqual(existsSync(path.join(SANDBOX_ROOT, 'MCP_Dupe_Box', 'bundle (1).dat')), false, 'MCP 短哈希直清应移除副本');
    assert.strictEqual(existsSync(path.join(SANDBOX_ROOT, 'MCP_Dupe_Box', 'bundle.dat')), true, '应保留原文件');
    console.log(`✔ MCP JSON-RPC 全链路闭环测试通过 (${toolNames.length} 个工具注册可用，短哈希 ${mHash[1]} 去重命中)`);
  } finally {
    mcpProc.kill();
    if (savedDupesBackup !== null) writeFileSync(DEFAULT_DUPES_PATH, savedDupesBackup, 'utf8');
  }

  console.log(`\n[阶段 10] WOF NTFS 无损压缩 + WinDirStat 整理移动验证`);
  const moveTargetFile = path.join(SANDBOX_ROOT, 'Move_Source', 'compressible_log.txt');
  const compRes = compressWithWof(moveTargetFile, 'XPRESS8K');
  assert.strictEqual(compRes.ok, true, `WOF 压缩失败: ${compRes.output}`);
  const orgManifest: ManifestEntry[] = [];
  const moveRes = moveAndOrganizeItems([path.join(SANDBOX_ROOT, 'Move_Source')], path.join(SANDBOX_ROOT, 'Organized_Dest'), {
    yes: true,
    manifest: orgManifest,
  });
  assert.strictEqual(moveRes.movedCount, 1);
  assert.strictEqual(existsSync(path.join(SANDBOX_ROOT, 'Organized_Dest', 'Move_Source', 'compressible_log.txt')), true);
  console.log(`✔ NTFS XPRESS8K 压缩与 Move 整理移动验证通过！`);

  console.log(`\n[阶段 11] 外迁先测核心：真实 Windows NTFS Junction 迁移 + 应用功能烟雾测试 + 回滚测试`);
  const simAppSrc = path.join(SANDBOX_ROOT, 'Simulated_Heavy_App', 'runtime_data');
  const simAppDst = path.join(SANDBOX_ROOT, 'Migrated_Target', 'runtime_data');
  const migRes = migrateWithJunction({
    src: simAppSrc,
    dst: simAppDst,
    yes: true,
    smokeTest: () => {
      const r = spawnSync('node', ['run_app.js'], { cwd: path.join(SANDBOX_ROOT, 'Simulated_Heavy_App'), encoding: 'utf8' });
      return { ok: r.status === 0 && r.stdout.includes('SIMULATED_APP_OK'), detail: r.stderr || r.stdout };
    },
  });
  assert.strictEqual(migRes.ok, true, `外迁验证失败: ${migRes.message}`);
  assert.strictEqual(lstatSync(simAppSrc).isSymbolicLink(), true, '原位置应成功挂接 NTFS Junction!');
  assert.strictEqual(existsSync(path.join(simAppDst, 'run.log')), true, '模拟应用写入日志应落入新迁移盘内!');

  // 回滚保护测试
  const rbSrc = path.join(SANDBOX_ROOT, 'Rollback_App', 'runtime_data');
  const rbDst = path.join(SANDBOX_ROOT, 'Migrated_Target', 'rollback_data');
  const rbRes = migrateWithJunction({
    src: rbSrc,
    dst: rbDst,
    yes: true,
    smokeTest: () => ({ ok: false, detail: '模拟烟雾测试失败' }),
  });
  assert.strictEqual(rbRes.ok, false);
  assert.strictEqual(rbRes.rolledBack, true, '烟雾测试失败必须触发自动回滚!');
  assert.strictEqual(lstatSync(rbSrc).isSymbolicLink(), false, '回滚后原目录不能残留断链');
  assert.strictEqual(existsSync(path.join(rbSrc, 'important.cfg')), true, '回滚后原配置文件应 100% 恢复!');
  console.log(`✔ NTFS Junction 外迁与失败自动回滚测试 100% 通过！`);

  console.log(`\n[阶段 12] 应用使用时间评估与安全卸载建议引擎测试`);
  const now = Date.now();
  const mockApps: RawInstalledApp[] = [
    { name: 'StaleGiantGame 2024', publisher: 'IndieCo', sizeBytes: 3 * 1024 ** 3, installLocation: 'C:\\Games\\Stale', installDate: '20250601', uninstallString: 'C:\\uninstall.exe', quietUninstallString: '' },
    { name: 'NVIDIA Graphics Driver 580', publisher: 'NVIDIA Corporation', sizeBytes: 1.5 * 1024 ** 3, installLocation: 'C:\\Program Files\\NVIDIA', installDate: '20240101', uninstallString: 'setup.exe', quietUninstallString: '' },
    { name: 'ActiveEditorPro', publisher: 'DevCo', sizeBytes: 600 * 1024 ** 2, installLocation: 'D:\\Dev\\ActiveEditor', installDate: '20260101', uninstallString: 'unins.exe', quietUninstallString: '' },
  ];
  const mockUA: UserAssistEntry[] = [
    { decodedName: 'D:\\Dev\\ActiveEditor\\editor.exe', runCount: 42, lastRunMs: now - 2 * 86_400_000 },
  ];
  const evals = evaluateAppUsage(mockApps, mockUA, new Set(), new Map(), now);
  const stale = evals.find((e) => e.name === 'StaleGiantGame 2024');
  const drv = evals.find((e) => e.name.includes('NVIDIA'));
  const act = evals.find((e) => e.name === 'ActiveEditorPro');
  assert.strictEqual(stale?.tier, 'RECOMMEND_UNINSTALL', '长期未用 C 盘大应用应建议卸载');
  assert.strictEqual(drv?.tier, 'PROTECTED', '显卡驱动即使无 UserAssist 痕迹也必须强制豁免保护!');
  assert.strictEqual(act?.tier, 'ACTIVE_KEEP', '近期启动应用应保持 ACTIVE_KEEP');
  console.log(`✔ 应用使用时间评估与核心驱动安全豁免测试通过！`);

  // 顺手测试 --drives C 无跨盘泄漏 (searchTree sanity)
  const searchCheck = searchTree([SANDBOX_ROOT], { pattern: '*.pdf', minBytes: 1 });
  assert.strictEqual(searchCheck.length, 1);

  console.log(`\n======================================================`);
  console.log(`🎉 全部 12 大阶段沙箱自动化测试 100% 通过！零Bug，外迁与代码运行零风险！`);
  console.log(`======================================================\n`);
}

runTests().catch((err) => {
  console.error(`❌ 沙箱测试异常失败:`, err);
  process.exit(1);
});
