// disk-janitor — extension-analyzer: 移植 WinDirStat C++ 核心扩展名、调色板与 Cushion Treemap 渲染引擎
// 算法来源: windirstat/Controls/TreeMap.h, windirstat/Controls/TreeMap.cpp, windirstat/DirStatDoc.cpp
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { STATE_DIR } from './util.ts';
import type { DirNode, ScanResult } from './scan.ts';

export interface ExtensionInfo {
  ext: string;
  bytes: number;
  count: number;
  percent: number;
  colorHex: string;
  colorRgb: [number, number, number];
  colorEmoji: string;
  description: string;
}

/**
 * WinDirStat 官方 Cushion 调色板 (DefaultCushionColors, TreeMap.h:236-251)
 */
export const WINDIRSTAT_PALETTE: Array<{ name: string; rgb: [number, number, number]; hex: string; emoji: string }> = [
  { name: 'Blue', rgb: [0, 0, 255], hex: '#0000FF', emoji: '🟦' },
  { name: 'Red', rgb: [255, 0, 0], hex: '#FF0000', emoji: '🟥' },
  { name: 'Green', rgb: [0, 255, 0], hex: '#00FF00', emoji: '🟩' },
  { name: 'Yellow', rgb: [255, 255, 0], hex: '#FFFF00', emoji: '🟨' },
  { name: 'Cyan', rgb: [0, 255, 255], hex: '#00FFFF', emoji: '🟦' },
  { name: 'Magenta', rgb: [255, 0, 255], hex: '#FF00FF', emoji: '🟪' },
  { name: 'Orange', rgb: [255, 170, 0], hex: '#FFAA00', emoji: '🟧' },
  { name: 'Dodger Blue', rgb: [0, 85, 255], hex: '#0055FF', emoji: '🟦' },
  { name: 'Hot Pink', rgb: [255, 0, 85], hex: '#FF0055', emoji: '🟪' },
  { name: 'Lime Green', rgb: [85, 255, 0], hex: '#55FF00', emoji: '🟩' },
  { name: 'Violet', rgb: [170, 0, 255], hex: '#AA00FF', emoji: '🟪' },
  { name: 'Spring Green', rgb: [0, 255, 85], hex: '#00FF55', emoji: '🟩' },
  { name: 'Deep Pink', rgb: [255, 0, 170], hex: '#FF00AA', emoji: '🟪' },
  { name: 'Sky Blue', rgb: [0, 170, 255], hex: '#00AAFF', emoji: '🟦' },
  { name: 'Orange Red', rgb: [255, 85, 0], hex: '#FF5500', emoji: '🟧' },
];

export const FALLBACK_COLOR = {
  name: 'Fallback Gray',
  rgb: [128, 128, 128] as [number, number, number],
  hex: '#808080',
  emoji: '⬜',
};

export const EXTENSION_DESCRIPTIONS: Record<string, string> = {
  '.dll': '应用程序扩展 (Dynamic Link Library)',
  '.exe': '可执行应用程序 (Application)',
  '.dmp': '系统/应用程序崩溃转储 (Crash Dump)',
  '.dat': 'DAT 数据文件 (Data File)',
  '.bin': 'BIN 二进制/压缩文件',
  '.lib': 'LIB 静态库文件 (Object Library)',
  '.png': '便携式网络图形 (PNG 图像)',
  '.jpg': 'JPEG 图像文件',
  '.jpeg': 'JPEG 图像文件',
  '.log': '纯文本日志文件 (Text Log)',
  '.pak': 'PAK 游戏/引擎资源压缩包',
  '.iso': '光盘映像文件 (Disk Image)',
  '.zip': 'ZIP 压缩档案',
  '.7z': '7-Zip 高压缩档案',
  '.tar': 'TAR 打包档案',
  '.gz': 'GZip 压缩档案',
  '.rar': 'WinRAR 压缩包',
  '.pdf': 'PDF 电子文档',
  '.ttf': 'TrueType 字体文件',
  '.sys': 'Windows 系统内核驱动文件',
  '.ushaderprecache': '虚幻引擎着色器预编译缓存',
  '.so': 'Linux 共享动态链接库 (Shared Object)',
  '.onnx': '开放神经网络交换模型 (ONNX Graph)',
  '.pyd': 'Python C 扩展动态链接库',
  '.data': '通用二进制数据文件',
  '.py': 'Python 源码脚本',
  '.js': 'JavaScript 脚本',
  '.ts': 'TypeScript 源码脚本',
  '.json': 'JSON 结构化配置文件',
  '.yaml': 'YAML 配置文件',
  '.yml': 'YAML 配置文件',
  '.lock': '包管理器依赖锁定文件',
  '.gguf': '本地 AI 大模型量化权重 (GGUF)',
  '.safetensors': 'HuggingFace AI 安全张量权重',
  '.pt': 'PyTorch 训练模型权重',
  '.pth': 'PyTorch 训练模型权重',
  '.vhdx': 'Hyper-V / WSL2 虚拟硬盘映像',
  '.vdi': 'VirtualBox 虚拟磁盘映像',
  '.vmdk': 'VMware 虚拟磁盘映像',
  '.etl': 'Windows 事件跟踪日志 (Event Trace Log)',
  '.evtx': 'Windows 事件日志 (Event Log)',
  '.wer': 'Windows 错误报告文件',
  '.msi': 'Windows Installer 安装程序包',
  '.cab': 'Windows 压缩系统柜文件',
  '.lnk': 'Windows 快捷方式 (Shortcut)',
  '.url': '互联网快捷方式 (Internet Shortcut)',
  '.mp4': 'MP4 视频媒体文件',
  '.lz4': 'LZ4 高速压缩数据流',
  '.db': '本地数据库文件 (SQLite/DB)',
  '(无扩展名)': '无扩展名系统或数据文件',
};

export function getExtensionDescription(ext: string): string {
  const normalized = ext.toLowerCase();
  return EXTENSION_DESCRIPTIONS[normalized] || `${normalized.toUpperCase().replace('.', '')} 文件`;
}

export function analyzeExtensions(
  extMap: Map<string, { bytes: number; count: number }>,
  totalBytes: number,
  topN = 15
): ExtensionInfo[] {
  const sorted = Array.from(extMap.entries())
    .map(([ext, info]) => ({
      ext,
      bytes: info.bytes,
      count: info.count,
      percent: totalBytes > 0 ? (info.bytes / totalBytes) * 100 : 0,
    }))
    .sort((a, b) => b.bytes - a.bytes);

  return sorted.slice(0, topN).map((item, index) => {
    const palette = index < WINDIRSTAT_PALETTE.length ? WINDIRSTAT_PALETTE[index] : FALLBACK_COLOR;
    return {
      ext: item.ext,
      bytes: item.bytes,
      count: item.count,
      percent: item.percent,
      colorHex: palette.hex,
      colorRgb: palette.rgb,
      colorEmoji: palette.emoji,
      description: getExtensionDescription(item.ext),
    };
  });
}

export function generateExtensionMermaid(extensions: ExtensionInfo[]): string {
  const slice = extensions.slice(0, 10).filter((e) => e.bytes > 0);
  if (slice.length === 0) {
    return '> 提示: 当前扫描范围内无可统计的非零字节扩展名。';
  }
  const lines: string[] = [
    '```mermaid',
    'xychart-beta',
    '    title "WinDirStat 扩展名体积分布排行 (Top Extensions)"',
    `    x-axis [${slice.map((e) => `"${e.ext.replace(/"/g, '')}"`).join(', ')}]`,
    '    y-axis "占用体积 (MB)"',
    `    bar [${slice.map((e) => Math.max(1, Math.round(e.bytes / (1024 * 1024)))).join(', ')}]`,
    '```',
  ];
  return lines.join('\n');
}

export function formatExtensionMarkdownTable(extensions: ExtensionInfo[], fmtSize: (b: number) => string): string {
  const lines: string[] = [
    '| 扩展名 | 标识色 | 描述 | 体积 | % 占比 | 文件数 |',
    '|---|:---:|---|---|---|---|',
  ];
  for (const e of extensions) {
    lines.push(
      `| \`${e.ext}\` | ${e.colorEmoji} \`${e.colorHex}\` | ${e.description} | ${fmtSize(e.bytes)} | ${e.percent.toFixed(1)}% | ${e.count.toLocaleString()} |`
    );
  }
  return lines.join('\n');
}

interface CompactTreeNode {
  n: string;
  p: string;
  b: number;
  c?: CompactTreeNode[];
  ext?: string;
}

function serializeTreeForTreemap(node: DirNode, totalBytes: number, depth = 0, maxDepth = 5): CompactTreeNode {
  const minChildBytes = Math.max(1024, Math.floor(totalBytes * 0.001)); // 仅保留 >= 0.1% 枝干，保持 HTML 极速流畅
  const children: CompactTreeNode[] = [];
  if (depth < maxDepth && node.children.size > 0) {
    const sorted = [...node.children.values()].sort((a, b) => b.bytes - a.bytes);
    let otherBytes = 0;
    for (const ch of sorted) {
      if (ch.bytes >= minChildBytes && children.length < 40) {
        children.push(serializeTreeForTreemap(ch, totalBytes, depth + 1, maxDepth));
      } else {
        otherBytes += ch.bytes;
      }
    }
    if (otherBytes > 0) {
      children.push({ n: '<零碎文件汇总>', p: node.path + '\\...', b: otherBytes, ext: '.other' });
    }
  }
  return {
    n: node.name,
    p: node.path,
    b: node.bytes,
    c: children.length > 0 ? children : undefined,
    ext: path.extname(node.name).toLowerCase() || undefined,
  };
}

/**
 * 对齐 WinDirStat TreeMap.cpp 生成独立可交互 Cushion Treemap HTML 视图
 */
export function generateTreemapHtml(res: ScanResult, outFile?: string): string {
  const targetFile =
    outFile ?? path.join(STATE_DIR, `treemap-${res.drive}-${Date.now()}.html`);
  mkdirSync(path.dirname(targetFile), { recursive: true });

  const treeData = serializeTreeForTreemap(res.root, Math.max(1, res.logicalBytes), 0, 5);
  const extColors: Record<string, [number, number, number]> = {};
  for (const e of res.analyzedExtensions) {
    extColors[e.ext.toLowerCase()] = e.colorRgb;
  }

  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>WinDirStat Cushion Treemap - ${res.target}</title>
<style>
  body { margin: 0; background: #14161a; color: #e6e8ec; font-family: "Segoe UI", system-ui, sans-serif; display: flex; flex-direction: column; height: 100vh; }
  header { padding: 10px 16px; background: #1e2127; border-bottom: 1px solid #30363d; display: flex; justify-content: space-between; align-items: center; gap: 12px; }
  #breadcrumb { font-size: 13px; color: #8b949e; }
  #breadcrumb span { cursor: pointer; color: #58a6ff; }
  #main { flex: 1; display: flex; min-height: 0; }
  #canvasWrap { flex: 1; position: relative; min-width: 0; }
  canvas { width: 100%; height: 100%; display: block; cursor: pointer; }
  aside { width: 320px; background: #181b20; border-left: 1px solid #30363d; overflow-y: auto; padding: 12px; font-size: 12px; }
  .ext-row { display: flex; align-items: center; justify-content: space-between; padding: 4px 0; border-bottom: 1px solid #262a32; }
  .swatch { width: 12px; height: 12px; border-radius: 2px; display: inline-block; margin-right: 6px; }
  #tooltip { position: fixed; pointer-events: none; background: rgba(20,22,26,0.94); border: 1px solid #58a6ff; padding: 6px 10px; border-radius: 4px; font-size: 12px; display: none; z-index: 99; max-width: 480px; word-break: break-all; }
</style>
</head>
<body>
<header>
  <div><strong>WinDirStat Cushion Treemap</strong> — <code>${res.target.replace(/\\/g, '\\\\')}</code> | 逻辑 ${(res.logicalBytes / 1073741824).toFixed(2)} GB | 硬链接校正 ${(res.hardLinkDupBytes / 1073741824).toFixed(2)} GB</div>
  <div id="breadcrumb"></div>
</header>
<div id="main">
  <div id="canvasWrap"><canvas id="tm"></canvas></div>
  <aside>
    <div style="font-weight:bold;margin-bottom:8px;">扩展名调色板 (Top 15)</div>
    ${res.analyzedExtensions
      .map(
        (e) =>
          `<div class="ext-row"><span><span class="swatch" style="background:${e.colorHex}"></span><code>${e.ext}</code></span><span>${(
            e.bytes / 1048576
          ).toFixed(1)} MB (${e.percent.toFixed(1)}%)</span></div>`
      )
      .join('')}
  </aside>
</div>
<div id="tooltip"></div>
<script>
const ROOT = ${JSON.stringify(treeData)};
const PALETTE = ${JSON.stringify(WINDIRSTAT_PALETTE.map((p) => p.rgb))};
const EXT_MAP = ${JSON.stringify(extColors)};
let currentRoot = ROOT;
const stack = [ROOT];
let rects = [];

function hashColor(name) {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) | 0;
  return PALETTE[Math.abs(h) % PALETTE.length];
}
function getColor(node) {
  if (node.ext && EXT_MAP[node.ext]) return EXT_MAP[node.ext];
  const m = /\\.[a-z0-9]+$/i.exec(node.n);
  if (m && EXT_MAP[m[0].toLowerCase()]) return EXT_MAP[m[0].toLowerCase()];
  return hashColor(node.n);
}
function fmt(b) {
  if (b >= 1073741824) return (b / 1073741824).toFixed(2) + ' GB';
  if (b >= 1048576) return (b / 1048576).toFixed(1) + ' MB';
  return (b / 1024).toFixed(1) + ' KB';
}

function squarify(children, x, y, w, h, total, depth, out) {
  if (!children || children.length === 0 || w < 2 || h < 2 || total <= 0) return;
  let offset = 0;
  const horiz = w >= h;
  for (const ch of children) {
    if (ch.b <= 0) continue;
    const frac = ch.b / total;
    const rw = horiz ? w * frac : w;
    const rh = horiz ? h : h * frac;
    const rx = horiz ? x + offset : x;
    const ry = horiz ? y : y + offset;
    offset += horiz ? rw : rh;
    if (ch.c && ch.c.length > 0 && rw > 6 && rh > 6 && depth < 4) {
      squarify(ch.c, rx + 1, ry + 1, rw - 2, rh - 2, ch.b, depth + 1, out);
    } else {
      out.push({ x: rx, y: ry, w: rw, h: rh, node: ch });
    }
  }
}

function render() {
  const canvas = document.getElementById('tm');
  const wrap = document.getElementById('canvasWrap');
  canvas.width = wrap.clientWidth;
  canvas.height = wrap.clientHeight;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  rects = [];
  squarify(currentRoot.c || [currentRoot], 0, 0, canvas.width, canvas.height, currentRoot.b, 0, rects);
  for (const r of rects) {
    const [cr, cg, cb] = getColor(r.node);
    const g = ctx.createRadialGradient(
      r.x + r.w * 0.3, r.y + r.h * 0.3, Math.max(1, Math.min(r.w, r.h) * 0.05),
      r.x + r.w * 0.5, r.y + r.h * 0.5, Math.max(2, Math.max(r.w, r.h) * 0.75)
    );
    g.addColorStop(0, 'rgb(' + Math.min(255, cr + 70) + ',' + Math.min(255, cg + 70) + ',' + Math.min(255, cb + 70) + ')');
    g.addColorStop(1, 'rgb(' + Math.floor(cr * 0.42) + ',' + Math.floor(cg * 0.42) + ',' + Math.floor(cb * 0.42) + ')');
    ctx.fillStyle = g;
    ctx.fillRect(r.x, r.y, r.w, r.h);
    ctx.strokeStyle = '#111';
    ctx.lineWidth = 0.6;
    ctx.strokeRect(r.x, r.y, r.w, r.h);
  }
  const bc = document.getElementById('breadcrumb');
  bc.innerHTML = stack.map((s, i) => '<span onclick="zoomTo(' + i + ')">' + s.n + ' (' + fmt(s.b) + ')</span>').join(' / ');
}

function zoomTo(idx) {
  stack.splice(idx + 1);
  currentRoot = stack[stack.length - 1];
  render();
}

const cv = document.getElementById('tm');
const tip = document.getElementById('tooltip');
cv.addEventListener('mousemove', (e) => {
  const rect = cv.getBoundingClientRect();
  const mx = e.clientX - rect.left, my = e.clientY - rect.top;
  const hit = rects.find((r) => mx >= r.x && mx <= r.x + r.w && my >= r.y && my <= r.y + r.h);
  if (!hit) { tip.style.display = 'none'; return; }
  tip.style.display = 'block';
  tip.style.left = (e.clientX + 12) + 'px';
  tip.style.top = (e.clientY + 12) + 'px';
  tip.innerHTML = '<strong>' + hit.node.p + '</strong><br/>占用: ' + fmt(hit.node.b);
});
cv.addEventListener('click', (e) => {
  const rect = cv.getBoundingClientRect();
  const mx = e.clientX - rect.left, my = e.clientY - rect.top;
  const hit = rects.find((r) => mx >= r.x && mx <= r.x + r.w && my >= r.y && my <= r.y + r.h);
  if (hit && hit.node.c && hit.node.c.length > 0) {
    stack.push(hit.node);
    currentRoot = hit.node;
    render();
  }
});
window.addEventListener('resize', render);
render();
</script>
</body>
</html>`;

  writeFileSync(targetFile, html, 'utf8');
  return targetFile;
}
