import { lstatSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

/** 项目根目录与默认状态目录（优先读取 DISK_JANITOR_HOME，否则自动按包位置解析） */
export const JANITOR_HOME = process.env.DISK_JANITOR_HOME ?? path.resolve(import.meta.dirname, '..');
export const STATE_DIR = path.join(JANITOR_HOME, 'state');

/** 标准化 Windows 路径分隔符（兼容 D:/、D: 等输入） */
export function normWinPath(p: string): string {
  const s = shortPath(p).replace(/\//g, '\\').trim();
  if (/^[A-Za-z]:$/.test(s)) return s.toUpperCase() + '\\';
  if (/^[A-Za-z]:\\$/.test(s)) return s.toUpperCase();
  return s;
}

/** 长路径前缀（WinDirStat 同款 \\?\ 处理） */
export function toLong(p: string): string {
  const s = p.startsWith('\\\\?\\') ? p : normWinPath(p);
  if (s.startsWith('\\\\?\\')) return s;
  if (s.startsWith('\\\\')) return '\\\\?\\UNC' + s.slice(1);
  return '\\\\?\\' + s;
}

export function fmtSize(bytes: number): string {
  const abs = Math.abs(bytes);
  if (abs >= 1024 ** 3) return (bytes / 1024 ** 3).toFixed(2) + ' GB';
  if (abs >= 1024 ** 2) return (bytes / 1024 ** 2).toFixed(1) + ' MB';
  if (abs >= 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return bytes + ' B';
}

/** 缩短路径用于展示（去 \\?\ 前缀） */
export function shortPath(p: string): string {
  return p.startsWith('\\\\?\\') ? p.slice(4).replace(/^UNC/, '') : p;
}

/** 是否 reparse 目录（junction/symlink/挂载点）：原版默认一律不跟随 */
export function isReparsePath(p: string): boolean {
  const clean = normWinPath(p);
  if (/^[A-Za-z]:\\?$/.test(clean)) return false;
  const st = lstatSync(toLong(clean), { throwIfNoEntry: false });
  return st ? st.isSymbolicLink() : true;
}

export interface WalkOptions {
  /** 命中目录回调（reparse 目录不回调） */
  onDir?: (path: string, depth: number) => void;
  /** 命中文件回调 */
  onFile?: (path: string) => void;
  /** 不跟随但上报 reparse 点 */
  onReparse?: (path: string) => void;
  /** 深度限制，默认 64 */
  maxDepth?: number;
}

/** 迭代式目录遍历（单线程，跳过 reparse 点含入口根目录校验，权限错误静默跳过） */
export function walkTree(root: string, opts: WalkOptions): void {
  const normRoot = normWinPath(root);
  if (isReparsePath(normRoot)) {
    opts.onReparse?.(normRoot);
    return;
  }
  const maxDepth = opts.maxDepth ?? 64;
  const stack: Array<{ p: string; d: number }> = [{ p: normRoot, d: 0 }];
  while (stack.length) {
    const { p: cur, d } = stack.pop()!;
    let entries;
    try {
      entries = readdirSync(toLong(cur), { withFileTypes: true });
    } catch {
      continue; // 权限/IO 错误跳过
    }
    for (const e of entries) {
      const full = cur.endsWith('\\') ? cur + e.name : cur + '\\' + e.name;
      if (e.isSymbolicLink()) {
        opts.onReparse?.(full);
        continue;
      }
      if (e.isDirectory()) {
        if (d + 1 <= maxDepth) {
          opts.onDir?.(full, d + 1);
          stack.push({ p: full, d: d + 1 });
        }
      } else if (e.isFile()) {
        opts.onFile?.(full);
      }
    }
  }
}

/** 子树求和（字节 + 文件数） */
export function measureSubtree(root: string): { bytes: number; files: number } {
  let bytes = 0;
  let files = 0;
  walkTree(root, {
    onFile: (p) => {
      try {
        const st = statSync(toLong(p), { throwIfNoEntry: false });
        if (st && st.isFile()) {
          bytes += Number(st.size);
          files++;
        }
      } catch {
        /* skip */
      }
    },
  });
  return { bytes, files };
}

export interface SearchHit {
  path: string;
  isDir: boolean;
  bytes: number;
  mtimeMs: number;
}

function globToRegex(pattern: string): RegExp {
  const esc = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(esc, 'i');
}

/** WinDirStat FileSearchControl 同款按正则/通配符/体积查找大文件与目录 */
export function searchTree(
  roots: string[],
  opts: {
    pattern: string;
    useRegex?: boolean;
    onlyFiles?: boolean;
    minBytes?: number;
    maxResults?: number;
  }
): SearchHit[] {
  let re: RegExp;
  if (opts.useRegex) {
    re = new RegExp(opts.pattern, 'i');
  } else {
    re = globToRegex(opts.pattern);
  }
  const minBytes = opts.minBytes ?? 0;
  const maxResults = opts.maxResults ?? 100;
  const hits: SearchHit[] = [];

  for (const r of roots) {
    walkTree(r, {
      onDir: (p) => {
        if (opts.onlyFiles) return;
        const name = path.basename(p);
        if (re.test(name) || re.test(p)) {
          const m = minBytes > 0 ? measureSubtree(p) : { bytes: 0 };
          if (m.bytes >= minBytes) {
            const st = statSync(toLong(p), { throwIfNoEntry: false });
            hits.push({ path: p, isDir: true, bytes: m.bytes, mtimeMs: st ? Number(st.mtimeMs) : 0 });
          }
        }
      },
      onFile: (p) => {
        const name = path.basename(p);
        if (re.test(name) || re.test(p)) {
          const st = statSync(toLong(p), { throwIfNoEntry: false });
          if (!st || !st.isFile()) return;
          const bytes = Number(st.size);
          if (bytes >= minBytes) {
            hits.push({ path: p, isDir: false, bytes, mtimeMs: Number(st.mtimeMs) });
          }
        }
      },
    });
  }

  hits.sort((a, b) => b.bytes - a.bytes);
  return hits.slice(0, maxResults);
}

/** 文本占比条 */
export function bar(pct: number, width = 20): string {
  const filled = Math.max(0, Math.min(width, Math.round((pct / 100) * width)));
  return '█'.repeat(filled) + '░'.repeat(width - filled);
}
