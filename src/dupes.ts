// disk-janitor — dupes：重复文件检测（严格对齐 WinDirStat「重复文件」页基线）
// 大小分桶 → 前 4KiB → 前 1MiB → 全量 SHA-512 (截 16 字节 = 32 hex 字符)
// 强化: NTFS dev:ino 真硬链接去伪剔除 + 代码项目隔离保护 + 8~32位短哈希前缀精准匹配
import { Worker } from 'node:worker_threads';
import { statSync, readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { walkTree, toLong, STATE_DIR } from './util.ts';

export interface DupeGroup {
  hash: string;
  bytes: number;
  files: string[];
  /** 每个文件对应的 NTFS 物理节点 dev:ino，供判断是否为同盘硬链接 */
  fileIds: string[];
  /** 组内独立物理副本数量 (1 表示全为 NTFS 硬链接，不占多余空间) */
  uniquePhysicalCount: number;
  /** 是否全为已合并硬链接（无需清理也无实际冗余浪费） */
  isHardlinkGroup: boolean;
  /** 推荐保留副本（位置更永久者优先；非副本命名优先；同区取最旧） */
  keep: string;
  /** 真实可回收物理字节 = (uniquePhysicalCount - 1) * bytes */
  waste: number;
  /** 是否命中系统或归档保护区 */
  protectedZone: boolean;
  /** 是否命中代码工程隔离区 (node_modules / .venv 等)，代码隔离区绝对禁止跨工程去重 */
  isCodeIsolation: boolean;
  /** 保护原因说明 */
  guardReason?: string;
}

export interface DupeReportSnapshot {
  at: string;
  roots: string[];
  minMb: number;
  groups: DupeGroup[];
}

export const DEFAULT_DUPES_PATH = path.join(STATE_DIR, 'last-dupes.json');

interface HashJob {
  path: string;
  level: 1 | 2 | 3;
}

class HashPool {
  private workers: Worker[] = [];
  private idle: Worker[] = [];
  private pending = new Map<Worker, (r: string | null) => void>();
  private waiting: Array<{ job: HashJob; resolve: (r: string | null) => void }> = [];

  constructor(size: number, workerPath: string) {
    for (let i = 0; i < size; i++) {
      const w = new Worker(workerPath);
      w.on('message', (r: { ok: boolean; hash?: string }) => {
        const resolve = this.pending.get(w);
        this.pending.delete(w);
        this.idle.push(w);
        resolve?.(r && r.ok ? r.hash! : null);
        this.pump();
      });
      w.on('error', () => {
        const resolve = this.pending.get(w);
        this.pending.delete(w);
        this.idle.push(w);
        resolve?.(null);
        this.pump();
      });
      this.idle.push(w);
      this.workers.push(w);
    }
  }

  submit(job: HashJob): Promise<string | null> {
    return new Promise((resolve) => {
      this.waiting.push({ job, resolve });
      this.pump();
    });
  }

  private pump(): void {
    while (this.idle.length && this.waiting.length) {
      const w = this.idle.pop()!;
      const item = this.waiting.shift()!;
      this.pending.set(w, item.resolve);
      w.postMessage(item.job);
    }
  }

  async destroy(): Promise<void> {
    await Promise.all(this.workers.map((w) => w.terminate()));
  }
}

function makePool(threads: number): HashPool {
  const workerPath = path.join(path.dirname(fileURLToPath(import.meta.url)), 'hash-worker.ts');
  return new HashPool(threads, workerPath);
}

/**
 * 判断路径是否处于代码项目依赖隔离区 (node_modules, .venv, site-packages, target, etc.)
 */
export function isCodeIsolationZone(p: string): boolean {
  return /\\(node_modules|\.venv|site-packages|\.cargo|target|vendor|\.git)(\\|$)/i.test(p);
}

/**
 * 判断路径是否属于系统或个人重要归档禁区
 */
export function isSystemProtectedZone(p: string): boolean {
  if (/\\gamevideos\\/i.test(p) && !/\\_nvidia_temp/i.test(p)) return true;
  return /\\(windows|system32|win_sxs|winsxs|program files( \(x86\))?|desktop)($|\\)/i.test(p);
}

interface CandidateFile {
  path: string;
  bytes: number;
  fileId: string;
}

/** 收集 ≥ minMb 的非空文件（跳过 reparse 目录与 0 字节文件） */
export function collectBigFiles(roots: string[], minMb: number): CandidateFile[] {
  const out: CandidateFile[] = [];
  const minBytes = Math.max(1, Math.floor(minMb * 1024 * 1024));
  for (const root of roots) {
    walkTree(root, {
      onFile: (p) => {
        try {
          const st = statSync(toLong(p), { throwIfNoEntry: false, bigint: true });
          if (st && st.isFile() && Number(st.size) >= minBytes) {
            const fileId = st.ino ? `${st.dev}:${st.ino}` : `0:${p.toLowerCase()}`;
            out.push({ path: p, bytes: Number(st.size), fileId });
          }
        } catch {
          /* skip */
        }
      },
    });
  }
  return out;
}

/** 保留优先级：越永久越高（数据盘 > 用户区 > 桌面 > 下载区 > 临时区） */
export function keepScore(p: string): number {
  const low = p.toLowerCase();
  if (low.includes('\\users\\') && low.includes('\\downloads\\')) return 0;
  if (low.includes('\\temp\\') || low.includes('\\tmp\\')) return 0;
  if (low.includes('\\desktop\\')) return 1;
  if (low.includes('\\users\\')) return 2;
  if (low.startsWith('c:')) return 3;
  return 4;
}

function isCopyLikeFilename(p: string): boolean {
  const base = path.basename(p);
  return /(\s\(\d+\)|_copy|-\s*副本|-\s*copy)(\.[^.]+)?$/i.test(base);
}

function mtimeOf(p: string): number {
  try {
    return statSync(toLong(p), { throwIfNoEntry: false })?.mtimeMs ?? 0;
  } catch {
    return 0;
  }
}

/**
 * 兼容 8~32 位哈希前缀匹配，解决展示短哈希与全长哈希不匹配 Bug
 */
export function matchesHashFilter(groupHash: string, queries?: string[]): boolean {
  if (!queries || queries.length === 0) return true;
  const target = groupHash.toLowerCase();
  return queries.some((q) => {
    const clean = q.trim().toLowerCase();
    return clean.length >= 6 && target.startsWith(clean);
  });
}

export function saveDupesReport(
  roots: string[],
  minMb: number,
  groups: DupeGroup[],
  targetPath = DEFAULT_DUPES_PATH
): string {
  mkdirSync(path.dirname(targetPath), { recursive: true });
  const snap: DupeReportSnapshot = {
    at: new Date().toISOString(),
    roots,
    minMb,
    groups,
  };
  writeFileSync(targetPath, JSON.stringify(snap, null, 2), 'utf8');
  return targetPath;
}

export function loadDupesReport(targetPath = DEFAULT_DUPES_PATH): DupeReportSnapshot | null {
  if (!existsSync(targetPath)) return null;
  try {
    return JSON.parse(readFileSync(targetPath, 'utf8')) as DupeReportSnapshot;
  } catch {
    return null;
  }
}

export async function findDupes(
  roots: string[],
  minMb: number,
  threads = 4,
  onProgress?: (msg: string) => void
): Promise<DupeGroup[]> {
  const pool = makePool(threads);
  try {
    const cands = collectBigFiles(roots, minMb);
    onProgress?.(`候选 ${cands.length} 个非空文件（≥${minMb}MB）`);

    // 1) 大小分桶 + 统计 fileId，同尺寸不足2份的直接出局不读盘
    const fileIdMap = new Map<string, string>();
    const bySize = new Map<number, string[]>();
    for (const c of cands) {
      fileIdMap.set(c.path, c.fileId);
      const arr = bySize.get(c.bytes);
      if (arr) arr.push(c.path);
      else bySize.set(c.bytes, [c.path]);
    }
    let groups = new Map<string, string[]>(); // key: "size|h1|h2...|"
    for (const [size, paths] of bySize) {
      if (paths.length < 2) continue;
      groups.set(`${size}|`, paths);
    }

    // 2) 三级渐进哈希 (L1: 4KB -> L2: 1MB -> L3: 全量 SHA-512 截 16B = 32 hex)
    for (const level of [1, 2, 3] as const) {
      if (groups.size === 0) return [];
      const byKey = new Map<string, string[]>();
      const pathsFlat: Array<{ key: string; p: string }> = [];
      for (const [key, ps] of groups) {
        for (const p of ps) pathsFlat.push({ key, p });
      }

      let done = 0;
      onProgress?.(`L${level} 哈希过滤 ${pathsFlat.length} 个`);
      const CHUNKSIZE = 200;
      for (let i = 0; i < pathsFlat.length; i += CHUNKSIZE) {
        const batch = pathsFlat.slice(i, i + CHUNKSIZE);
        await Promise.all(
          batch.map(({ key, p }) =>
            pool.submit({ path: p, level }).then((hash) => {
              done++;
              if (done % 500 === 0) onProgress?.(`L${level} 进度 ${done}/${pathsFlat.length}`);
              if (hash === null) return;
              const k = `${key}${hash}|`;
              const arr = byKey.get(k);
              if (arr) arr.push(p);
              else byKey.set(k, [p]);
            })
          )
        );
      }

      const next = new Map<string, string[]>();
      for (const [k, ps] of byKey) {
        if (ps.length >= 2) next.set(k, ps);
      }
      groups = next;

      if (level === 3) {
        const out: DupeGroup[] = [];
        for (const [k, ps] of groups) {
          const parts = k.split('|');
          const bytes = Number(parts[0]);
          const hashVal = parts[3] || parts[2] || parts[1];
          const sorted = [...ps].sort((a, b) => {
            const d = keepScore(b) - keepScore(a);
            if (d !== 0) return d;
            const copyDiff = (isCopyLikeFilename(a) ? 1 : 0) - (isCopyLikeFilename(b) ? 1 : 0);
            if (copyDiff !== 0) return copyDiff;
            const mDiff = mtimeOf(a) - mtimeOf(b);
            if (mDiff !== 0) return mDiff;
            return a.length - b.length;
          });

          const fIds = sorted.map((p) => fileIdMap.get(p) ?? `0:${p.toLowerCase()}`);
          const uniqueIds = new Set(fIds);
          const isHardlinkGroup = uniqueIds.size <= 1;
          const realWaste = isHardlinkGroup ? 0 : bytes * (uniqueIds.size - 1);

          const hasCodeIsolation = ps.some((p) => isCodeIsolationZone(p));
          const hasSysProtection = ps.some((p) => isSystemProtectedZone(p));
          const isProtected = hasCodeIsolation || hasSysProtection || isHardlinkGroup;

          let guardReason: string | undefined;
          if (isHardlinkGroup) {
            guardReason = '所有副本共享同一 NTFS FileId（已是系统硬链接），物理仅占 1 份空间，零浪费且不可误删';
          } else if (hasCodeIsolation) {
            guardReason = '命中了代码项目依赖隔离区 (node_modules/.venv)，跨项目去重会直接破坏工程代码运行，坚决保护';
          } else if (hasSysProtection) {
            guardReason = '命中系统核心区、游戏录屏归档库或桌面快捷方式，禁止自动去重';
          }

          out.push({
            hash: hashVal,
            bytes,
            files: sorted,
            fileIds: fIds,
            uniquePhysicalCount: uniqueIds.size,
            isHardlinkGroup,
            keep: sorted[0],
            waste: realWaste,
            protectedZone: isProtected,
            isCodeIsolation: hasCodeIsolation,
            guardReason,
          });
        }
        out.sort((a, b) => b.waste - a.waste || b.bytes - a.bytes);
        onProgress?.(
          `发现重复组 ${out.length} 组（含 ${out.filter((g) => g.isHardlinkGroup).length} 组纯硬链接），可回收 ${out
            .filter((g) => !g.protectedZone)
            .reduce((n, g) => n + g.waste, 0)} 字节`
        );
        return out;
      }
    }
    return [];
  } finally {
    await pool.destroy();
  }
}
