// disk-janitor — clean：安全清理、整理移动、硬链接合并与 WOF 无损压缩执行引擎
import {
  readdirSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  rmSync,
  statSync,
  existsSync,
  renameSync,
  linkSync,
  copyFileSync,
  unlinkSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { toLong, shortPath, measureSubtree, fmtSize, STATE_DIR } from './util.ts';
import type { Candidate } from './rules.ts';
import { matchesHashFilter, type DupeGroup } from './dupes.ts';
import { loadAgentConfig } from './agent-config.ts';

export interface ManifestEntry {
  at: string;
  action: 'recycle' | 'purge-contents' | 'archive' | 'delete' | 'move' | 'hardlink-merge' | 'compress';
  target: string;
  destination?: string;
  bytes: number;
  ok: boolean;
  error?: string;
}

/** 绝对禁区（允许 Downloads 经哈希核验后的显式重复清理，坚决护栏其余个人文档与系统代码区） */
const GUARD = [
  /^C:\\Windows$/i,
  /\\Windows\\(System32|SysWOW64|WinSxS|assembly|Fonts)(\\|$)/i,
  /\\Program Files( \(x86\))?\\/i,
  /^C:\\Users$/i,
  /^C:\\Users\\[^\\]+$/i,
  /^C:\\Users\\[^\\]+\\(Desktop|Documents|Pictures|Videos|Music|Favorites|Contacts|Links|Saved Games|Searches|OneDrive)(\\|$)/i,
  /\\(node_modules|\.venv|site-packages|\.cargo|target|vendor|\.git|\.svn)(\\|$)/i,
  /\\Desktop\\.*(\.lnk|\.url)$/i,
  /\\Desktop$/i,
];

export function isGuarded(p: string, allowedRuleRoots: string[] = []): boolean {
  const norm = shortPath(p).replace(/\\+$/, '');
  if (/\\gamevideos\\/i.test(norm) && !/\\_nvidia_temp/i.test(norm)) return true;
  if (allowedRuleRoots.some((r) => {
    const root = shortPath(r).replace(/\\+$/, '').toLowerCase();
    const target = norm.toLowerCase();
    return target === root || target.startsWith(root + '\\');
  })) return false;
  return GUARD.some((re) => re.test(norm));
}

/** 校验待清理路径安全性（防幻觉预检） */
export function validatePathForCleaning(
  p: string,
  allowedRuleRoots: string[] = []
): { valid: boolean; reason?: string } {
  const norm = shortPath(p);
  if (!existsSync(toLong(norm))) {
    return { valid: false, reason: `目标路径 [${norm}] 在磁盘上不存在（可能为模型幻觉生成）` };
  }
  if (isGuarded(norm, allowedRuleRoots)) {
    return { valid: false, reason: `目标路径 [${norm}] 处于系统、代码、桌面或个人文档绝对禁区` };
  }
  return { valid: true };
}

/** 回收站一批路径（PowerShell Microsoft.VisualBasic 批量安全暂存） */
export function recycleBatch(
  paths: Array<{ path: string; bytes: number }>,
  manifest: ManifestEntry[],
  bypassBatchLimits = false,
  allowedRuleRoots: string[] = []
): number {
  if (paths.length === 0) return 0;
  const cfg = loadAgentConfig();

  if (!bypassBatchLimits) {
    if (paths.length > cfg.batchLimitCount) {
      throw new Error(`安全熔断拦截: 单批次清理文件数 (${paths.length}) 超过安全阈值 (${cfg.batchLimitCount})`);
    }
    const sumBytes = paths.reduce((n, p) => n + p.bytes, 0);
    if (sumBytes > cfg.batchLimitBytes) {
      throw new Error(`安全熔断拦截: 单批次清理体积 (${fmtSize(sumBytes)}) 超过安全阈值 (${fmtSize(cfg.batchLimitBytes)})`);
    }
  }

  const safePaths: Array<{ path: string; bytes: number }> = [];
  for (const item of paths) {
    const val = validatePathForCleaning(item.path, allowedRuleRoots);
    if (!val.valid) {
      manifest.push({
        at: new Date().toISOString(),
        action: 'recycle',
        target: shortPath(item.path),
        bytes: item.bytes,
        ok: false,
        error: val.reason,
      });
      continue;
    }
    safePaths.push(item);
  }

  if (safePaths.length === 0) return 0;

  const dir = STATE_DIR;
  mkdirSync(dir, { recursive: true });
  const listFile = path.join(dir, `recycle-${Date.now()}.txt`);
  writeFileSync(listFile, safePaths.map((p) => shortPath(p.path)).join('\r\n'), 'utf8');

  const ps = `
Add-Type -AssemblyName Microsoft.VisualBasic
$tab = [char]9
$files = Get-Content -LiteralPath '${listFile.replace(/'/g, "''")}' -Encoding UTF8
foreach ($f in $files) {
  if ([string]::IsNullOrWhiteSpace($f)) { continue }
  try {
    $attr = [System.IO.File]::GetAttributes($f)
    if ($attr -band [System.IO.FileAttributes]::Directory) {
      [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($f, 'OnlyErrorDialogs', 'SendToRecycleBin')
    } else {
      [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($f, 'OnlyErrorDialogs', 'SendToRecycleBin')
    }
    Write-Output ("OK" + $tab + $f)
  } catch {
    Write-Output ("FAIL" + $tab + $f + $tab + $_.Exception.Message)
  }
}
`;
  const psFile = listFile.replace('.txt', '.ps1');
  writeFileSync(psFile, ps, 'utf8');
  const r = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', psFile], {
    encoding: 'utf8',
    timeout: 600_000,
  });

  let freed = 0;
  const out = (r.stdout ?? '').split(/\r?\n/);
  const successSet = new Set<string>();
  const failSet = new Set<string>();
  for (const line of out) {
    if (line.startsWith('OK\t')) successSet.add(line.split('\t')[1]?.toLowerCase());
    if (line.startsWith('FAIL\t')) failSet.add(line.split('\t')[1]?.toLowerCase());
  }

  for (const p of safePaths) {
    const sp = shortPath(p.path);
    const ok = successSet.has(sp.toLowerCase()) && !failSet.has(sp.toLowerCase());
    manifest.push({
      at: new Date().toISOString(),
      action: 'recycle',
      target: sp,
      bytes: p.bytes,
      ok,
      error: ok ? undefined : '回收站操作失败或文件被进程占用锁定',
    });
    if (ok) freed += p.bytes;
  }

  try {
    rmSync(listFile, { force: true });
    rmSync(psFile, { force: true });
  } catch {
    /* ignore */
  }
  return freed;
}

/** 动态解析当前 Windows 用户 SID，安全清空回收站 */
export function getCurrentUserSid(): string | null {
  const r = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-Command', '[System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value'],
    { encoding: 'utf8', timeout: 10_000 }
  );
  const sid = (r.stdout ?? '').trim();
  return /^S-1-5-/.test(sid) ? sid : null;
}

export function emptyRecycleBin(drive?: string): boolean {
  const sid = getCurrentUserSid();
  if (!sid) {
    // 兜底调 PowerShell Clear-RecycleBin
    const args = ['-NoProfile', '-Command', drive ? `Clear-RecycleBin -DriveLetter ${drive} -Force` : 'Clear-RecycleBin -Force'];
    const res = spawnSync('powershell.exe', args, { encoding: 'utf8', timeout: 60_000 });
    return res.status === 0;
  }
  const drives = drive ? [drive.toUpperCase().replace(':', '')] : ['C', 'D', 'E', 'F'];
  let allOk = true;
  for (const d of drives) {
    const mine = `${d}:\\$Recycle.Bin\\${sid}`;
    try {
      if (existsSync(mine)) {
        for (const sub of readdirSync(mine)) {
          rmSync(path.join(mine, sub), { recursive: true, force: true });
        }
      }
    } catch {
      allOk = false;
    }
  }
  return allOk;
}

/** L1 规则清理：支持 purgeContents / purgeTree / purgeMatchedExts */
export function cleanL1(
  candidates: Candidate[],
  opts: {
    yes: boolean;
    rulesFilter?: string[];
    manifest: ManifestEntry[];
    onProgress?: (msg: string) => void;
  }
): { freedBytes: number; wouldFreeBytes: number } {
  let freedBytes = 0;
  let wouldFreeBytes = 0;
  const cfg = loadAgentConfig();
  const chunkSize = cfg.batchLimitCount || 20;

  for (const c of candidates) {
    if (c.level !== 1) continue;
    if (opts.rulesFilter && !opts.rulesFilter.includes(c.rule)) continue;

    if (c.mode === 'purgeTree') {
      if (!opts.yes) {
        opts.onProgress?.(`[dry-run] 将删除目录: ${shortPath(c.path)} (${c.bytes})`);
        wouldFreeBytes += c.bytes;
        continue;
      }
      freedBytes += recycleBatch([{ path: c.path, bytes: c.bytes }], opts.manifest, false, [c.path]);
      continue;
    }

    let children: Array<{ path: string; bytes: number }> = [];
    try {
      const entries = readdirSync(toLong(c.path), { withFileTypes: true });
      for (const e of entries) {
        if (c.mode === 'purgeMatchedExts' && c.exts?.length) {
          if (!e.isFile()) continue;
          const lowExts = c.exts.map((x) => x.toLowerCase());
          if (!lowExts.some((ext) => e.name.toLowerCase().endsWith(ext))) continue;
        }
        const full = c.path + '\\' + e.name;
        let bytes = 0;
        try {
          const st = statSync(toLong(full), { throwIfNoEntry: false });
          if (st) bytes = st.isDirectory() ? measureSubtree(full).bytes : Number(st.size);
        } catch {
          /* ignore */
        }
        children.push({ path: full, bytes });
      }
    } catch {
      /* 目录打开失败跳过 */
    }
    if (children.length === 0) continue;
    const total = children.reduce((n, x) => n + x.bytes, 0);
    if (!opts.yes) {
      opts.onProgress?.(`[dry-run] 将清空 ${children.length} 项: ${shortPath(c.path)} (${total} bytes)`);
      wouldFreeBytes += total;
      continue;
    }
    opts.onProgress?.(`清空 ${children.length} 项: ${shortPath(c.path)}`);
    for (let i = 0; i < children.length; i += chunkSize) {
      const slice = children.slice(i, i + chunkSize);
      freedBytes += recycleBatch(slice, opts.manifest, true, [c.path]);
    }
  }
  return { freedBytes, wouldFreeBytes };
}

/** 重复文件安全去重（支持 8~32 位哈希前缀匹配，跳过硬链接组与代码/系统禁区） */
export function cleanDupes(
  groups: DupeGroup[],
  opts: {
    yes: boolean;
    manifest: ManifestEntry[];
    selectedHashes?: string[];
    onProgress?: (msg: string) => void;
  }
): { freedBytes: number; wouldFreeBytes: number; skippedProtected: number; skippedHardlinks: number; matchedGroups: number } {
  let freedBytes = 0;
  let wouldFreeBytes = 0;
  let skippedProtected = 0;
  let skippedHardlinks = 0;
  let matchedGroups = 0;
  const cfg = loadAgentConfig();
  const chunkSize = cfg.batchLimitCount || 20;

  for (const g of groups) {
    if (!matchesHashFilter(g.hash, opts.selectedHashes)) continue;
    matchedGroups++;

    if (g.isHardlinkGroup) {
      skippedHardlinks += Math.max(0, g.files.length - 1);
      opts.onProgress?.(`🔗 跳过纯硬链接组 [${g.hash.slice(0, 12)}]: 已共享同一 NTFS 物理块，零浪费`);
      continue;
    }
    if (g.protectedZone || g.isCodeIsolation) {
      skippedProtected += Math.max(0, g.files.length - 1);
      opts.onProgress?.(`🛡️ 拦截跳过保护组 [${g.hash.slice(0, 12)}]: ${g.guardReason || '受保护区域'}`);
      continue;
    }

    const keepId = g.fileIds?.[0];
    const seenIds = new Set<string>(keepId ? [keepId] : []);
    const toDelete: Array<{ path: string; bytes: number }> = [];

    for (let i = 0; i < g.files.length; i++) {
      const f = g.files[i];
      if (f === g.keep) continue;
      const fid = g.fileIds?.[i];
      // 如果此副本身已是 keep 的硬链接，只回收非硬链接副本，避免影响物理空间统计
      if (fid && seenIds.has(fid)) continue;
      if (fid) seenIds.add(fid);
      toDelete.push({ path: f, bytes: g.bytes });
    }

    if (toDelete.length === 0) continue;

    if (!opts.yes) {
      opts.onProgress?.(
        `[dry-run] 哈希 ${g.hash.slice(0, 16)} | 保留 ${shortPath(g.keep)}，将回收 ${toDelete.length} 份副本 (${fmtSize(
          g.bytes * toDelete.length
        )})`
      );
      wouldFreeBytes += g.bytes * toDelete.length;
      continue;
    }

    opts.onProgress?.(`安全回收哈希 ${g.hash.slice(0, 16)} 的 ${toDelete.length} 份冗余副本（保留: ${shortPath(g.keep)}）`);
    for (let i = 0; i < toDelete.length; i += chunkSize) {
      const slice = toDelete.slice(i, i + chunkSize);
      freedBytes += recycleBatch(slice, opts.manifest, true);
    }
  }
  return { freedBytes, wouldFreeBytes, skippedProtected, skippedHardlinks, matchedGroups };
}

/**
 * 同盘 NTFS 硬链接合并重复文件（对齐 WinDirStat OnCreateHardlink：双路径照常可用，物理空间降为 1 份！）
 */
export function hardlinkMergeDupes(
  groups: DupeGroup[],
  opts: { yes: boolean; manifest: ManifestEntry[]; selectedHashes?: string[]; onProgress?: (msg: string) => void }
): { savedBytes: number; mergedCount: number; skippedCrossDrive: number } {
  let savedBytes = 0;
  let mergedCount = 0;
  let skippedCrossDrive = 0;

  for (const g of groups) {
    if (!matchesHashFilter(g.hash, opts.selectedHashes)) continue;
    if (g.isHardlinkGroup || g.isCodeIsolation || g.protectedZone) continue;

    const keepDrive = g.keep.slice(0, 2).toUpperCase();
    for (let i = 0; i < g.files.length; i++) {
      const target = g.files[i];
      if (target === g.keep) continue;
      if (target.slice(0, 2).toUpperCase() !== keepDrive) {
        skippedCrossDrive++;
        continue;
      }
      if (g.fileIds?.[i] && g.fileIds[i] === g.fileIds?.[0]) continue;
      if (isGuarded(target)) continue;

      if (!opts.yes) {
        opts.onProgress?.(`[dry-run] 将建立硬链接合并: ${shortPath(target)} -> ${shortPath(g.keep)} (省 ${fmtSize(g.bytes)})`);
        savedBytes += g.bytes;
        mergedCount++;
        continue;
      }

      const bak = `${target}.wds_hl_bak_${Date.now()}`;
      try {
        renameSync(toLong(target), toLong(bak));
        try {
          linkSync(toLong(g.keep), toLong(target));
          unlinkSync(toLong(bak));
          opts.manifest.push({
            at: new Date().toISOString(),
            action: 'hardlink-merge',
            target: shortPath(target),
            destination: shortPath(g.keep),
            bytes: g.bytes,
            ok: true,
          });
          savedBytes += g.bytes;
          mergedCount++;
        } catch (linkErr: any) {
          renameSync(toLong(bak), toLong(target)); // 秒级原位回滚
          opts.manifest.push({
            at: new Date().toISOString(),
            action: 'hardlink-merge',
            target: shortPath(target),
            bytes: g.bytes,
            ok: false,
            error: String(linkErr?.message || linkErr),
          });
        }
      } catch (e: any) {
        opts.manifest.push({
          at: new Date().toISOString(),
          action: 'hardlink-merge',
          target: shortPath(target),
          bytes: g.bytes,
          ok: false,
          error: String(e?.message || e),
        });
      }
    }
  }
  return { savedBytes, mergedCount, skippedCrossDrive };
}

function fileSha256(p: string): string {
  const h = createHash('sha256');
  h.update(readFileSync(toLong(p)));
  return h.digest('hex');
}

/**
 * 整理移动文件或大目录（对齐 WinDirStat OnCleanupMoveTo，叠加跨盘校验与可选 Junction）
 */
export function moveAndOrganizeItems(
  sources: string[],
  destDir: string,
  opts: { yes: boolean; createJunction?: boolean; manifest: ManifestEntry[] }
): { movedCount: number; movedBytes: number; details: string[] } {
  const normDest = shortPath(destDir).replace(/\\+$/, '');
  const details: string[] = [];
  let movedCount = 0;
  let movedBytes = 0;

  if (opts.yes) mkdirSync(toLong(normDest), { recursive: true });

  for (const rawSrc of sources) {
    const src = shortPath(rawSrc).replace(/\\+$/, '');
    if (!existsSync(toLong(src))) {
      details.push(`⚠️ 不存在跳过: ${src}`);
      continue;
    }
    if (isGuarded(src)) {
      details.push(`🛑 绝对禁区拒绝移动: ${src}`);
      opts.manifest.push({ at: new Date().toISOString(), action: 'move', target: src, bytes: 0, ok: false, error: '禁区拦截' });
      continue;
    }

    const st = statSync(toLong(src), { throwIfNoEntry: false });
    if (!st) continue;
    const isDir = st.isDirectory();
    const bytes = isDir ? measureSubtree(src).bytes : Number(st.size);

    let dst = path.join(normDest, path.basename(src));
    if (existsSync(toLong(dst))) {
      const ext = isDir ? '' : path.extname(dst);
      const base = isDir ? path.basename(dst) : path.basename(dst, ext);
      let idx = 1;
      while (existsSync(toLong(path.join(normDest, `${base}_${idx}${ext}`)))) idx++;
      dst = path.join(normDest, `${base}_${idx}${ext}`);
    }

    if (!opts.yes) {
      details.push(`[dry-run] 将移动${isDir ? '目录' : '文件'}: ${src} -> ${dst} (${fmtSize(bytes)})`);
      movedCount++;
      movedBytes += bytes;
      continue;
    }

    try {
      const sameDrive = src.slice(0, 2).toUpperCase() === dst.slice(0, 2).toUpperCase();
      if (sameDrive && !opts.createJunction) {
        renameSync(toLong(src), toLong(dst));
      } else if (isDir) {
        const rc = spawnSync('robocopy', [src, dst, '/E', '/COPY:DAT', '/R:1', '/W:1', '/MT:4'], { encoding: 'utf8', timeout: 600_000 });
        if ((rc.status ?? 99) >= 8) {
          throw new Error(`robocopy 失败 (exit=${rc.status})`);
        }
        const mDst = measureSubtree(dst);
        if (mDst.bytes !== bytes) {
          throw new Error(`目录迁移后大小校验不一致: 源 ${bytes}, 目标 ${mDst.bytes}`);
        }
        const bak = `${src}.bak_move_${Date.now()}`;
        renameSync(toLong(src), toLong(bak));
        if (opts.createJunction) {
          const mk = spawnSync('cmd.exe', ['/c', 'mklink', '/J', src, dst], { encoding: 'utf8' });
          if (mk.status !== 0) {
            renameSync(toLong(bak), toLong(src));
            throw new Error(`建立 Junction 失败，已回滚原目录: ${mk.stderr}`);
          }
        }
        rmSync(toLong(bak), { recursive: true, force: true });
      } else {
        copyFileSync(toLong(src), toLong(dst));
        const stDst = statSync(toLong(dst));
        if (stDst.size !== bytes || (bytes <= 64 * 1024 * 1024 && fileSha256(src) !== fileSha256(dst))) {
          unlinkSync(toLong(dst));
          throw new Error(`跨盘文件校验不一致，已取消删除源文件`);
        }
        unlinkSync(toLong(src));
      }

      opts.manifest.push({ at: new Date().toISOString(), action: 'move', target: src, destination: dst, bytes, ok: true });
      details.push(`✅ 已移动: ${src} -> ${dst} (${fmtSize(bytes)})`);
      movedCount++;
      movedBytes += bytes;
    } catch (e: any) {
      opts.manifest.push({ at: new Date().toISOString(), action: 'move', target: src, destination: dst, bytes, ok: false, error: String(e?.message || e) });
      details.push(`❌ 移动失败 (${src}): ${String(e?.message || e)}`);
    }
  }
  return { movedCount, movedBytes, details };
}

/**
 * 对齐 WinDirStat OnCleanupCompress (NTFS WOF 透明无损压缩，不动路径直接省空间)
 */
export function compressWithWof(
  targetPath: string,
  alg: 'XPRESS4K' | 'XPRESS8K' | 'XPRESS16K' | 'LZX' | 'NONE' = 'XPRESS8K'
): { ok: boolean; output: string } {
  const norm = shortPath(targetPath);
  if (!existsSync(toLong(norm))) {
    return { ok: false, output: `路径不存在: ${norm}` };
  }
  const st = statSync(toLong(norm));
  const args = alg === 'NONE'
    ? ['/U', ...(st.isDirectory() ? [`/S:${norm}`] : [norm]), '/Q']
    : ['/C', ...(st.isDirectory() ? [`/S:${norm}`] : [norm]), `/EXE:${alg}`, '/I', '/Q'];

  const r = spawnSync('compact.exe', args, { encoding: 'utf8', timeout: 600_000 });
  const text = `${r.stdout ?? ''}\n${r.stderr ?? ''}`.trim();
  return { ok: r.status === 0, output: text };
}

export function saveManifest(manifest: ManifestEntry[]): string {
  const dir = STATE_DIR;
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `manifest-${new Date().toISOString().slice(0, 10)}.json`);
  let arr: ManifestEntry[] = [];
  try {
    arr = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    /* 新文件 */
  }
  arr.push(...manifest);
  writeFileSync(file, JSON.stringify(arr, null, 2), 'utf8');
  return file;
}

export function generateCleanupMermaid(freedBytes: number, manifest: ManifestEntry[]): string {
  const successItems = manifest.filter((m) => m.ok);
  const failItems = manifest.filter((m) => !m.ok);

  const lines: string[] = [
    '```mermaid',
    'flowchart TD',
    `    Result["本次清理/整理操作总结: 涉及 ${fmtSize(freedBytes)}"] --> Ok["🟢 成功执行 (${successItems.length} 项)"]`,
  ];
  if (failItems.length > 0) {
    lines.push(`    Result --> Block["🛡️ 安全拦截或占用跳过 (${failItems.length} 项)"]`);
  }
  lines.push('```');
  return lines.join('\n');
}
