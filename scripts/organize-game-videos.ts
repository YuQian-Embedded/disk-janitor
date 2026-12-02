// disk-janitor — scripts/organize-game-videos.ts
// 安全归类多盘分散的游戏精彩时刻录屏与截图至专用目录 D:\GameVideos
import {
  mkdirSync,
  readdirSync,
  statSync,
  renameSync,
  copyFileSync,
  unlinkSync,
  rmSync,
  writeFileSync,
  existsSync,
  openSync,
  readSync,
  closeSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fmtSize, STATE_DIR } from '../src/util.ts';

const DEST_ROOT = process.env.GAME_VIDEOS_ROOT ?? 'D:\\GameVideos';
const TEMP_BUFFER = path.join(DEST_ROOT, '_NVIDIA_Temp');
const MANIFEST_PATH = path.join(STATE_DIR, `game-videos-manifest-${new Date().toISOString().slice(0, 10)}.json`);

const SOURCES = [
  'D:\\NVIDIAWar Thunder',
  'D:\\NVIDIA\\TempHighlights_Backup_20261127',
  'F:\\youxijiangcaishikeWar Thunder',
  'D:\\Captures',
];

const EXTRA_ROOT_FILES = [
  'D:\\Pyroworks - 2025-07-04 22-45-46.mp4',
  'D:\\Pyroworks - 2025-07-04 22-45-46.srt',
];

const MEDIA_EXT = new Set(['.mp4', '.mkv', '.avi', '.mov', '.webm', '.png', '.jpg', '.jpeg', '.srt']);

interface MoveRecord {
  src: string;
  dst: string;
  game: string;
  bytes: number;
  status: 'moved' | 'skipped-duplicate' | 'error';
  error?: string;
}

function stripZeroWidth(s: string): string {
  return s.replace(/[\u200B-\u200D\uFEFF]/g, '');
}

function detectGame(filename: string, fullPath: string): string {
  const clean = stripZeroWidth(filename) + ' ' + stripZeroWidth(fullPath);
  if (/war\s*thunder/i.test(clean)) return 'War Thunder';
  if (/red\s*dead\s*redemption\s*2/i.test(clean)) return 'Red Dead Redemption 2';
  if (/just\s*cause\s*4/i.test(clean)) return 'Just Cause 4';
  if (/juno/i.test(clean)) return 'Juno New Origins';
  if (/pyroworks/i.test(clean)) return 'Pyroworks';
  if (/call\s*of\s*duty/i.test(clean)) return 'Call of Duty HQ';
  if (/battlefield/i.test(clean)) return 'Battlefield 2042';
  if (/cyberpunk|2077/i.test(clean)) return 'Cyberpunk 2077';
  return 'Other_Captures';
}

function quickHeadHash(filePath: string): string {
  const fd = openSync(filePath, 'r');
  try {
    const buf = Buffer.allocUnsafe(65536);
    const n = readSync(fd, buf, 0, 65536, 0);
    return createHash('sha256').update(buf.subarray(0, n)).digest('hex');
  } finally {
    closeSync(fd);
  }
}

function safeMoveFile(src: string, dstDir: string, cleanName: string, game: string): MoveRecord {
  const st = statSync(src);
  const bytes = st.size;
  mkdirSync(dstDir, { recursive: true });

  let dst = path.join(dstDir, cleanName);
  if (existsSync(dst)) {
    const dstSt = statSync(dst);
    if (dstSt.size === bytes && quickHeadHash(src) === quickHeadHash(dst)) {
      return { src, dst, game, bytes, status: 'skipped-duplicate' };
    }
    const ext = path.extname(cleanName);
    const base = path.basename(cleanName, ext);
    let idx = 1;
    while (existsSync(path.join(dstDir, `${base}_${idx}${ext}`))) idx++;
    dst = path.join(dstDir, `${base}_${idx}${ext}`);
  }

  try {
    const sameDrive = src.slice(0, 2).toUpperCase() === dst.slice(0, 2).toUpperCase();
    if (sameDrive) {
      renameSync(src, dst);
    } else {
      copyFileSync(src, dst);
      const verifySt = statSync(dst);
      if (verifySt.size !== bytes) {
        unlinkSync(dst);
        throw new Error(`跨盘拷贝大小校验不一致: src=${bytes}, dst=${verifySt.size}`);
      }
      unlinkSync(src);
    }
    return { src, dst, game, bytes, status: 'moved' };
  } catch (e: any) {
    return { src, dst, game, bytes, status: 'error', error: String(e?.message || e) };
  }
}

function collectMediaFiles(rootDir: string): string[] {
  const results: string[] = [];
  if (!existsSync(rootDir)) return results;
  const stack = [rootDir];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    let entries;
    try {
      entries = readdirSync(cur, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const full = path.join(cur, e.name);
      if (e.isDirectory()) {
        stack.push(full);
      } else if (e.isFile()) {
        const ext = path.extname(e.name).toLowerCase();
        if (MEDIA_EXT.has(ext)) results.push(full);
      }
    }
  }
  return results;
}

function removeEmptyTree(dirPath: string): void {
  if (!existsSync(dirPath)) return;
  const entries = readdirSync(dirPath, { withFileTypes: true });
  for (const e of entries) {
    if (e.isDirectory()) {
      removeEmptyTree(path.join(dirPath, e.name));
    }
  }
  const left = readdirSync(dirPath);
  if (left.length === 0) {
    rmSync(dirPath, { recursive: true, force: true });
  } else if (left.length === 1 && left[0].toLowerCase() === 'desktop.ini') {
    rmSync(dirPath, { recursive: true, force: true });
  }
}

function main() {
  const dryRun = process.argv.includes('--dry-run');
  mkdirSync(DEST_ROOT, { recursive: true });
  mkdirSync(TEMP_BUFFER, { recursive: true });

  const allFiles: string[] = [];
  for (const s of SOURCES) allFiles.push(...collectMediaFiles(s));
  for (const f of EXTRA_ROOT_FILES) {
    if (existsSync(f)) allFiles.push(f);
  }

  console.log(`发现游戏精彩时刻/录屏/截图文件共: ${allFiles.length} 个`);
  const summaryByGame: Record<string, { count: number; bytes: number }> = {};
  const records: MoveRecord[] = [];

  for (const src of allFiles) {
    const rawName = path.basename(src);
    const cleanName = stripZeroWidth(rawName).trim();
    const game = detectGame(rawName, src);
    const st = statSync(src);
    summaryByGame[game] = summaryByGame[game] || { count: 0, bytes: 0 };
    summaryByGame[game].count++;
    summaryByGame[game].bytes += st.size;

    if (!dryRun) {
      const rec = safeMoveFile(src, path.join(DEST_ROOT, game), cleanName, game);
      records.push(rec);
    }
  }

  console.log('\n=== 按游戏分类统计 ===');
  for (const [game, info] of Object.entries(summaryByGame).sort((a, b) => b[1].bytes - a[1].bytes)) {
    console.log(`  📁 ${game.padEnd(24)} | ${String(info.count).padStart(3)} 项 | ${fmtSize(info.bytes)}`);
  }

  if (dryRun) {
    console.log('\n[dry-run] 预览完毕，未移动文件。');
    return;
  }

  // 清理已腾空的源文件夹
  for (const s of [...SOURCES, 'D:\\NVIDIA\\War Thunder', 'D:\\NVIDIA']) {
    try {
      removeEmptyTree(s);
    } catch {
      /* ignore */
    }
  }

  const moved = records.filter((r) => r.status === 'moved');
  const dupes = records.filter((r) => r.status === 'skipped-duplicate');
  const errs = records.filter((r) => r.status === 'error');

  mkdirSync(path.dirname(MANIFEST_PATH), { recursive: true });
  writeFileSync(MANIFEST_PATH, JSON.stringify(records, null, 2), 'utf8');

  console.log(`\n✅ 归类完成！已移动 ${moved.length} 项 (${fmtSize(moved.reduce((n, r) => n + r.bytes, 0))})`);
  if (dupes.length) console.log(`ℹ️ 跳过完全重复副本: ${dupes.length} 项`);
  if (errs.length) console.log(`⚠️ 异常项: ${errs.length}`, errs);
  console.log(`📋 迁移账本已保存: ${MANIFEST_PATH}`);
}

main();
