// disk-janitor — scan：全盘/指定目录树统计（严格对齐 WinDirStat「所有文件」「最大文件」「扩展名」页基线）
// 逻辑大小照常累计；硬链接物理大小按 dev:FileId 只计一次；junction/symlink 不跟随；构造真实多层 DirNode 树
import { statSync, statfsSync } from 'node:fs';
import path from 'node:path';
import { walkTree, toLong, fmtSize, shortPath, bar } from './util.ts';
import { analyzeExtensions, type ExtensionInfo } from './extension-analyzer.ts';

export interface TopFile {
  path: string;
  bytes: number;
  physicalBytes: number;
  mtime: number;
}

export interface DirNode {
  name: string;
  path: string;
  bytes: number;
  physicalBytes: number;
  files: number;
  folders: number;
  /** 本目录直接下属的最大文件（用于树状焦点剖析大文件） */
  largestDirectFiles: TopFile[];
  children: Map<string, DirNode>;
}

export interface ScanResult {
  target: string;
  drive: string;
  scannedAt: string;
  durationSec: number;
  freeBytes: number;
  totalBytes: number;
  fileCount: number;
  logicalBytes: number;
  /** 硬链接重复计的物理字节（物理占用 = logicalBytes - hardLinkDupBytes） */
  hardLinkDupBytes: number;
  root: DirNode;
  topFiles: TopFile[];
  topExt: Array<{ ext: string; bytes: number; count: number }>;
  analyzedExtensions: ExtensionInfo[];
  /** 二级目录桶（根\一级\二级），报告用 */
  buckets: Array<{ path: string; bytes: number }>;
  reparseSkipped: number;
}

const TOP_N = 50;

function normalizeDirKey(p: string): string {
  const clean = shortPath(p);
  if (clean.length <= 3 && /^[A-Za-z]:\\?$/.test(clean)) return clean.slice(0, 2).toUpperCase() + '\\';
  return clean.replace(/\\+$/, '').toLowerCase();
}

function makeNode(dirPath: string): DirNode {
  const clean = dirPath.length <= 3 ? dirPath.toUpperCase() : dirPath.replace(/\\+$/, '');
  return {
    name: clean.length <= 3 ? clean : path.basename(clean),
    path: clean,
    bytes: 0,
    physicalBytes: 0,
    files: 0,
    folders: 0,
    largestDirectFiles: [],
    children: new Map(),
  };
}

/** 后序遍历递归将子目录体积、文件数、文件夹数逐层汇总至父级节点，并按大小降序排序 children */
function rollupDirTree(node: DirNode): void {
  for (const child of node.children.values()) {
    rollupDirTree(child);
    node.bytes += child.bytes;
    node.physicalBytes += child.physicalBytes;
    node.files += child.files;
    node.folders += 1 + child.folders;
  }
  if (node.children.size > 1) {
    const sorted = [...node.children.entries()].sort((a, b) => b[1].bytes - a[1].bytes);
    node.children = new Map(sorted);
  }
}

/**
 * 扫描指定盘符或任意目录
 */
export function scanDrive(
  targetDriveOrPath: string,
  opts?: { onDir?: (p: string) => void; onFile?: (p: string, bytes: number) => void }
): ScanResult {
  const t0 = Date.now();
  let rootPath = targetDriveOrPath.trim();
  let driveLetter = 'C';

  if (/^[A-Za-z]$/.test(rootPath)) {
    driveLetter = rootPath.toUpperCase();
    rootPath = driveLetter + ':\\';
  } else if (/^[A-Za-z]:\\?$/.test(rootPath)) {
    driveLetter = rootPath[0].toUpperCase();
    rootPath = driveLetter + ':\\';
  } else {
    driveLetter = rootPath.slice(0, 1).toUpperCase();
    rootPath = rootPath.replace(/\\+$/, '') + '\\';
  }

  const cleanRootDisplay = rootPath.length > 3 ? rootPath.replace(/\\+$/, '') : rootPath;
  const root = makeNode(cleanRootDisplay);
  const dirMap = new Map<string, DirNode>();
  dirMap.set(normalizeDirKey(cleanRootDisplay), root);

  const ensureDirNode = (dirPath: string): DirNode => {
    const key = normalizeDirKey(dirPath);
    const existing = dirMap.get(key);
    if (existing) return existing;
    const node = makeNode(dirPath);
    dirMap.set(key, node);
    const parentPath = path.dirname(dirPath);
    if (parentPath && parentPath !== dirPath) {
      const parentKey = normalizeDirKey(parentPath);
      if (parentKey.length >= normalizeDirKey(cleanRootDisplay).length) {
        const parentNode = ensureDirNode(parentPath);
        parentNode.children.set(node.name, node);
      }
    }
    return node;
  };

  const topFiles: TopFile[] = [];
  const extMap = new Map<string, { bytes: number; count: number }>();
  const bucketMap = new Map<string, number>();
  const inoSeen = new Set<string>();
  let fileCount = 0;
  let logicalBytes = 0;
  let hardLinkDupBytes = 0;
  let reparseSkipped = 0;

  walkTree(rootPath, {
    onReparse: () => {
      reparseSkipped++;
    },
    onDir: (p) => {
      ensureDirNode(p);
      opts?.onDir?.(p);
    },
    onFile: (p) => {
      let st;
      try {
        st = statSync(toLong(p), { throwIfNoEntry: false, bigint: true });
      } catch {
        return;
      }
      if (!st || !st.isFile()) return;
      const bytes = Number(st.size);
      fileCount++;
      logicalBytes += bytes;

      // NTFS 硬链接物理校正：联合主键 dev:ino 仅计一次物理体积
      const ino = st.ino ? `${st.dev}:${st.ino}` : '0';
      let isHardlinkDup = false;
      if (ino !== '0') {
        if (inoSeen.has(ino)) {
          hardLinkDupBytes += bytes;
          isHardlinkDup = true;
        } else {
          inoSeen.add(ino);
        }
      }
      const physBytes = isHardlinkDup ? 0 : bytes;

      // 挂入直接所属 DirNode
      const dirNode = ensureDirNode(path.dirname(p));
      dirNode.bytes += bytes;
      dirNode.physicalBytes += physBytes;
      dirNode.files += 1;
      if (bytes > 0 && (dirNode.largestDirectFiles.length < 3 || bytes > dirNode.largestDirectFiles[dirNode.largestDirectFiles.length - 1].bytes)) {
        dirNode.largestDirectFiles.push({ path: p, bytes, physicalBytes: physBytes, mtime: Number(st.mtimeMs) });
        dirNode.largestDirectFiles.sort((a, b) => b.bytes - a.bytes);
        if (dirNode.largestDirectFiles.length > 3) dirNode.largestDirectFiles.length = 3;
      }

      // Top N（水位线堆优化）
      if (topFiles.length < TOP_N || bytes > topFiles[topFiles.length - 1].bytes) {
        topFiles.push({ path: p, bytes, physicalBytes: physBytes, mtime: Number(st.mtimeMs) });
        topFiles.sort((a, b) => b.bytes - a.bytes);
        if (topFiles.length > TOP_N) topFiles.length = TOP_N;
      }

      // 扩展名统计
      const dot = p.lastIndexOf('.');
      const ext = dot > p.lastIndexOf('\\') ? p.slice(dot).toLowerCase() : '(无扩展名)';
      const ex = extMap.get(ext) ?? { bytes: 0, count: 0 };
      ex.bytes += bytes;
      ex.count++;
      extMap.set(ext, ex);

      // 大小写无关的二级目录桶截取
      const pLower = p.toLowerCase();
      const rootLower = rootPath.toLowerCase();
      const rel = pLower.startsWith(rootLower) ? p.slice(rootPath.length) : p;
      const parts = rel.split('\\');
      const bucket = parts.length > 1 ? rootPath + parts[0] + '\\' + parts[1] : rootPath + parts[0];
      bucketMap.set(bucket, (bucketMap.get(bucket) ?? 0) + bytes);
      opts?.onFile?.(p, bytes);
    },
  });

  // 后序汇总整棵 DirNode 目录树
  rollupDirTree(root);

  // 修复: statfsSync 在 Windows 卷根不能带 \\?\ 前缀，否则报 0 B
  let freeBytes = 0;
  let totalBytes = 0;
  try {
    const sfs = statfsSync(driveLetter + ':\\', { bigint: true });
    freeBytes = Number(sfs.bsize * sfs.bavail);
    totalBytes = Number(sfs.bsize * sfs.blocks);
  } catch {
    /* 卷信息读不到置 0 */
  }

  const topExt = [...extMap.entries()].map(([ext, v]) => ({ ext, ...v })).sort((a, b) => b.bytes - a.bytes);
  const analyzedExtensions = analyzeExtensions(extMap, logicalBytes, 15);

  return {
    target: rootPath,
    drive: driveLetter,
    scannedAt: new Date().toISOString(),
    durationSec: (Date.now() - t0) / 1000,
    freeBytes,
    totalBytes,
    fileCount,
    logicalBytes,
    hardLinkDupBytes,
    root,
    topFiles,
    topExt,
    analyzedExtensions,
    buckets: [...bucketMap.entries()].map(([p, bytes]) => ({ path: p, bytes })).sort((a, b) => b.bytes - a.bytes),
    reparseSkipped,
  };
}

/**
 * 基于真实 DirNode 生成树状热点聚焦分析报告（大文件夹枝干 + 内部大文件协同展示）
 */
export function formatFocusTreeReport(
  res: ScanResult,
  opts?: { maxDepth?: number; minBranchBytes?: number; maxBranchesPerLevel?: number }
): { asciiTree: string; mermaidTree: string } {
  const maxDepth = opts?.maxDepth ?? 4;
  const minBranchBytes = opts?.minBranchBytes ?? Math.max(1024, Math.floor(res.logicalBytes * 0.01)); // 默认聚焦占比 >= 1% 的大目录枝干
  const maxBranches = opts?.maxBranchesPerLevel ?? 6;
  const totalLog = Math.max(1, res.logicalBytes);

  const asciiLines: string[] = [
    `📁 ${res.root.path}  [逻辑 ${fmtSize(res.logicalBytes)} | 物理 ${fmtSize(res.root.physicalBytes)} | ${res.fileCount.toLocaleString()} 文件]`,
  ];
  const mermaidLines: string[] = ['```mermaid', 'flowchart LR'];
  let nid = 0;
  const rootId = 'N0';
  mermaidLines.push(`    ${rootId}["📁 ${res.root.name.replace(/\\/g, '') || res.drive + ':'}\\n${fmtSize(res.logicalBytes)}"]`);

  function walkAscii(node: DirNode, prefix: string, depth: number, parentMId: string) {
    if (depth >= maxDepth) return;
    const bigDirs = [...node.children.values()].filter((c) => c.bytes >= minBranchBytes).slice(0, maxBranches);
    const bigFiles = node.largestDirectFiles.filter((f) => f.bytes >= minBranchBytes * 0.5).slice(0, 2);

    const totalItems = bigDirs.length + bigFiles.length;
    let idx = 0;

    for (const dir of bigDirs) {
      idx++;
      const isLast = idx === totalItems;
      const conn = isLast ? '└── ' : '├── ';
      const nextPrefix = prefix + (isLast ? '    ' : '│   ');
      const pct = ((dir.bytes / totalLog) * 100).toFixed(1);
      asciiLines.push(
        `${prefix}${conn}📁 ${dir.name}  (${fmtSize(dir.bytes)} | ${pct}% | ${bar((dir.bytes / totalLog) * 100, 8)})`
      );
      const myId = `N${++nid}`;
      mermaidLines.push(`    ${parentMId} --> ${myId}["📁 ${dir.name.replace(/"/g, "'")}\\n${fmtSize(dir.bytes)} (${pct}%)"]`);
      walkAscii(dir, nextPrefix, depth + 1, myId);
    }

    for (const f of bigFiles) {
      idx++;
      const isLast = idx === totalItems;
      const conn = isLast ? '└── ' : '├── ';
      const pct = ((f.bytes / totalLog) * 100).toFixed(1);
      const fname = path.basename(f.path);
      asciiLines.push(`${prefix}${conn}📄 ${fname}  [${fmtSize(f.bytes)} | ${pct}%]`);
      const fid = `N${++nid}`;
      mermaidLines.push(`    ${parentMId} --> ${fid}("📄 ${fname.replace(/"/g, "'")}\\n${fmtSize(f.bytes)}")`);
    }
  }

  walkAscii(res.root, '', 0, rootId);
  mermaidLines.push('```');
  return { asciiTree: asciiLines.join('\n'), mermaidTree: mermaidLines.join('\n') };
}
