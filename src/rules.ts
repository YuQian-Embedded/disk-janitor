// disk-janitor — rules：三级清理规则（自 windirstat-source Smart Cleanup / smart-scan.py 移植并强化）
// L1=可自动清理（进回收站）  L2=需人工确认（旧版本/安装包）  L3=深度解释与决策（大件/系统核心/重型外迁候选）
import { readdirSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { measureSubtree, toLong } from './util.ts';

export interface Rule {
  id: string;
  level: 1 | 2 | 3;
  desc: string;
  /** {D}=盘符占位，*=用户名通配 */
  roots?: string[];
  /** 仅当 roots 内匹配特定扩展名时作为过滤清理，防止清掉同目录其余数据 */
  exts?: string[];
  /** 任意位置匹配的目录名 */
  anywhereDirs?: string[];
  /** 任意位置匹配的目录名后缀 */
  anywhereGlobDirs?: string[];
  keepNewest?: boolean;
  /** 删除方式：purgeContents=清空目录内容保留根目录（默认）；purgeTree=整目录删除；purgeMatchedExts=只清空指定扩展名文件 */
  mode?: 'purgeContents' | 'purgeTree' | 'purgeMatchedExts';
}

export const RULES: Rule[] = [
  // ── L1 级：安全可自动清理（默认发往系统回收站，完全可逆） ─────────────────────────
  { id: 'user-temp', level: 1, desc: '用户临时文件/安装残留', roots: ['{D}:\\Users\\*\\AppData\\Local\\Temp'] },
  { id: 'windows-temp', level: 1, desc: 'Windows 系统临时文件', roots: ['{D}:\\Windows\\Temp'] },
  { id: 'windows-update', level: 1, desc: 'Windows 更新下载缓存', roots: ['{D}:\\Windows\\SoftwareDistribution\\Download'] },
  { id: 'crash-dumps', level: 1, desc: '崩溃转储与系统转储文件', anywhereDirs: ['CrashDumps'], exts: ['.dmp'] },
  { id: 'windows-diag', level: 1, desc: '系统诊断与事件跟踪 ETL 日志', anywhereDirs: ['DiagOutputDir'], exts: ['.etl'] },
  {
    id: 'nvidia-cache',
    level: 1,
    desc: 'NVIDIA 驱动更新与着色器缓存',
    roots: [
      '{D}:\\ProgramData\\NVIDIA Corporation\\NVIDIA app\\UpdateFramework\\ota-artifacts',
      '{D}:\\ProgramData\\NVIDIA Corporation\\NV_Cache',
    ],
  },
  {
    id: 'nvidia-dxcache',
    level: 1,
    desc: 'NVIDIA DirectX / OpenGL / Optix 着色器缓存',
    roots: [
      '{D}:\\Users\\*\\AppData\\Local\\NVIDIA\\DXCache',
      '{D}:\\Users\\*\\AppData\\Local\\NVIDIA\\GLCache',
      '{D}:\\Users\\*\\AppData\\Local\\NVIDIA\\OptixCache',
    ],
  },
  {
    id: 'game-shader-cache',
    level: 1,
    desc: '3D 游戏预编译着色器缓存 (*.ushaderprecache，下次启动游戏自动无损重建)',
    roots: ['{D}:\\ProgramData\\Hogwarts Legacy'],
    exts: ['.ushaderprecache'],
    mode: 'purgeMatchedExts',
  },
  {
    id: 'updater-residue',
    level: 1,
    desc: '应用自动更新残留安装包',
    roots: ['{D}:\\Users\\*\\AppData\\Local\\*-updater*', '{D}:\\Users\\*\\AppData\\Local\\*Updater*'],
    anywhereGlobDirs: ['-updater'],
  },
  { id: 'quark-updates', level: 1, desc: '夸克浏览器自动更新安装包残留', roots: ['{D}:\\Users\\*\\AppData\\Local\\Quark\\User Data\\updates'] },
  { id: 'vscode-vsix-cache', level: 1, desc: 'VS Code 插件离线包备份 (CachedExtensionVSIXs)', roots: ['{D}:\\Users\\*\\AppData\\Roaming\\Code\\CachedExtensionVSIXs'] },
  { id: 'codex-tmp', level: 1, desc: 'Codex 会话历史与临时运行时缓存', roots: ['{D}:\\Users\\*\\.codex\\.tmp'] },
  { id: 'uv-cache', level: 3, desc: 'uv 缓存可能包含正在运行的 uvx/MCP 环境，先检查占用并使用 uv cache clean', roots: ['{D}:\\Users\\*\\AppData\\Local\\uv\\cache', '{D}:\\Users\\*\\AppData\\Roaming\\uv\\cache'] },
  {
    id: 'quark-cache',
    level: 1,
    desc: '夸克网盘/浏览器本地渲染缓存',
    roots: ['{D}:\\Users\\*\\AppData\\Local\\Quark\\User Data\\PdfBlockCache', '{D}:\\Users\\*\\AppData\\Local\\Quark\\User Data\\Default\\Cache'],
  },
  {
    id: 'browser-cache',
    level: 1,
    desc: '主流浏览器与 IDE 编辑器缓存（含 Code Cache / GPUCache）',
    roots: [
      '{D}:\\Users\\*\\AppData\\Local\\Microsoft\\Edge\\User Data\\*\\Cache',
      '{D}:\\Users\\*\\AppData\\Local\\Microsoft\\Edge\\User Data\\*\\Code Cache',
      '{D}:\\Users\\*\\AppData\\Local\\Microsoft\\Edge\\User Data\\*\\GPUCache',
      '{D}:\\Users\\*\\AppData\\Roaming\\Code\\Cache',
      '{D}:\\Users\\*\\AppData\\Roaming\\Code\\CachedData',
      '{D}:\\Users\\*\\AppData\\Local\\Google\\Chrome\\User Data\\*\\Cache',
      '{D}:\\Users\\*\\AppData\\Local\\Google\\Chrome\\User Data\\*\\Code Cache',
    ],
  },
  {
    id: 'dev-cache',
    level: 1,
    desc: '多语言开发包管理器构建缓存（pip/npm/gradle/pnpm/cargo）',
    roots: [
      '{D}:\\Users\\*\\AppData\\Local\\pip\\cache',
      '{D}:\\Users\\*\\AppData\\Local\\npm-cache',
      '{D}:\\Users\\*\\AppData\\Local\\pnpm\\store',
      '{D}:\\Users\\*\\.gradle\\caches',
      '{D}:\\Users\\*\\.cargo\\registry\\cache',
    ],
  },
  {
    id: 'wechat-temp',
    level: 1,
    desc: '微信文件传输临时中转缓存（不包含聊天记录与媒体主体）',
    roots: [
      '{D}:\\Users\\*\\Documents\\WeChat Files\\*\\FileStorage\\Temp',
      '{D}:\\xwechat_files\\*\\Temp',
    ],
  },
  {
    id: 'tencent-cache',
    level: 1,
    desc: '腾讯系网络传输与上报临时缓存（tquic/beacon）',
    roots: ['{D}:\\Users\\*\\AppData\\Roaming\\Tencent\\*\\tquic', '{D}:\\Users\\*\\AppData\\Local\\Tencent\\*\\tquic'],
  },
  {
    id: 'wer-reports',
    level: 1,
    desc: 'Windows 错误报告队列',
    roots: ['{D}:\\ProgramData\\Microsoft\\Windows\\WER\\ReportQueue', '{D}:\\ProgramData\\Microsoft\\Windows\\WER\\ReportArchive'],
  },

  // ── L2 级：需人工确认（旧版本组件残留、安装包仓库、回收站） ─────────────────────
  { id: 'intel-driver-setup', level: 2, desc: 'Intel 图形驱动安装解压目录，核实安装活动和离线修复需求后确认', roots: ['{D}:\\Program Files\\Intel\\GfxDriverSetup-*'], mode: 'purgeTree' },
  { id: 'recycle-bin', level: 2, desc: '回收站（建议人工确认无误后清空）', roots: ['{D}:\\$Recycle.Bin'] },
  {
    id: 'mathworks-old-servicehost',
    level: 2,
    desc: 'MATLAB ServiceHost 历史旧版本 (仅保留最新版)',
    roots: ['{D}:\\Users\\*\\AppData\\Local\\MathWorks\\ServiceHost'],
    keepNewest: true,
    mode: 'purgeTree',
  },
  {
    id: 'old-edge',
    level: 2,
    desc: '旧版 Edge / WebView 组件（只保留最新版）',
    roots: ['{D}:\\Program Files (x86)\\Microsoft\\EdgeCore', '{D}:\\Program Files (x86)\\Microsoft\\EdgeWebView\\Application'],
    keepNewest: true,
    mode: 'purgeTree',
  },
  {
    id: 'dotnet-old-patches',
    level: 2,
    desc: '.NET 共享运行时历史补丁（仅保留各主版本最新补丁）',
    roots: [
      '{D}:\\Program Files\\dotnet\\shared\\Microsoft.NETCore.App',
      '{D}:\\Program Files\\dotnet\\shared\\Microsoft.WindowsDesktop.App',
      '{D}:\\Program Files\\dotnet\\shared\\Microsoft.AspNetCore.App',
      '{D}:\\Program Files (x86)\\dotnet\\shared\\Microsoft.NETCore.App',
      '{D}:\\Program Files (x86)\\dotnet\\shared\\Microsoft.WindowsDesktop.App',
      '{D}:\\Program Files (x86)\\dotnet\\shared\\Microsoft.AspNetCore.App',
    ],
    keepNewest: true,
    mode: 'purgeTree',
  },
  { id: 'package-cache-orphans', level: 2, desc: 'Windows 安装包缓存残留（更新后失效的孤儿安装器）', roots: ['{D}:\\ProgramData\\Package Cache'] },

  // ── L3 级：深度解释与长效外迁决策（大件/系统核心/重型工程数据库，绝不自动删除） ────
  { id: 'hiberfil-pagefile', level: 3, desc: '系统休眠与虚拟内存交换文件（hiberfil/pagefile/swapfile）', roots: ['{D}:\\hiberfil.sys', '{D}:\\pagefile.sys', '{D}:\\swapfile.sys'] },
  {
    id: 'model-caches',
    level: 3,
    desc: '本地 AI 模型与大语言模型权重缓存（LM Studio/HuggingFace/ModelScope）',
    roots: ['F:\\Ai\\models', '{D}:\\Users\\*\\.lm-studio', '{D}:\\Users\\*\\.cache\\lm-studio', '{D}:\\Users\\*\\.cache\\huggingface', '{D}:\\Users\\*\\.cache\\modelscope'],
  },
  {
    id: 'heavy-dev-junction-candidates',
    level: 3,
    desc: 'C 盘重型开发工具与 Mod 缓存（建议先沙箱测通再 Junction 外迁至 D 盘）',
    roots: [
      '{D}:\\Users\\*\\AppData\\Roaming\\uv\\tools',
      '{D}:\\Users\\*\\.cache\\codex-runtimes',
      '{D}:\\Users\\*\\AppData\\LocalLow\\Deepest Inertia Studio',
      '{D}:\\Users\\*\\AppData\\LocalLow\\Jundroo',
      '{D}:\\Users\\*\\CrossDevice',
    ],
  },
  {
    id: 'docker-vhdx',
    level: 3,
    desc: 'Docker / WSL2 虚拟机磁盘映像（ext4.vhdx，需压缩而非物理删除）',
    roots: ['{D}:\\Users\\*\\AppData\\Local\\Docker\\wsl', '{D}:\\Users\\*\\AppData\\Local\\Packages\\*\\LocalState\\ext4.vhdx'],
  },
  { id: 'fpga-quartus-temp', level: 3, desc: 'FPGA Quartus 综合网表中间数据库（工程综合完成后可重新生成）', anywhereDirs: ['incremental_db', 'simulation'] },
];

export interface Candidate {
  rule: string;
  level: 1 | 2 | 3;
  desc: string;
  path: string;
  bytes: number;
  files: number;
  mode: 'purgeContents' | 'purgeTree' | 'purgeMatchedExts';
  exts?: string[];
  keepNewest?: boolean;
}

function parseVersionParts(s: string): number[] {
  const nums = s.match(/\d+/g);
  return nums ? nums.map(Number) : [0];
}

function compareVersions(a: string, b: string): number {
  const pa = parseVersionParts(a);
  const pb = parseVersionParts(b);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const na = pa[i] ?? 0;
    const nb = pb[i] ?? 0;
    if (na !== nb) return na - nb;
  }
  return 0;
}

export function expandRoots(rule: Rule, drives: string[]): string[] {
  const out = new Set<string>();
  const cleanDrives = drives.map((d) => d.trim().toUpperCase().replace(':', ''));
  for (const tpl of rule.roots ?? []) {
    // 若模板不含 {D}: 占位符而是写死盘符（如 F:\Ai\models），仅在 drives 包含该盘符时才展开
    const fixedMatch = /^([A-Za-z]):/i.exec(tpl);
    if (fixedMatch && !tpl.includes('{D}:')) {
      const fixedDrive = fixedMatch[1].toUpperCase();
      if (!cleanDrives.includes(fixedDrive)) continue;
      if (existsSync(tpl)) out.add(normalizeRoot(tpl));
      continue;
    }

    for (const d of cleanDrives) {
      const pat = tpl.replace('{D}:', d + ':');
      if (!pat.includes('*')) {
        if (existsSync(pat)) out.add(normalizeRoot(pat));
        continue;
      }
      const segs = pat.split('\\').filter((s) => s.length > 0);
      let current: string[] = /^[A-Za-z]:$/.test(segs[0]) ? [segs[0] + '\\'] : [''];
      const idx = /^[A-Za-z]:$/.test(segs[0]) ? 1 : 0;
      for (let i = idx; i < segs.length; i++) {
        const seg = segs[i];
        const next: string[] = [];
        for (const base of current) {
          const joined = base.endsWith('\\') ? base + seg : base + '\\' + seg;
          if (!seg.includes('*')) {
            if (existsSync(joined + '\\')) next.push(joined + '\\');
            else if (existsSync(joined)) next.push(joined);
          } else {
            try {
              for (const e of readdirSync(base, { withFileTypes: true })) {
                if (e.isDirectory() && (seg === '*' || matchStar(seg, e.name))) {
                  next.push((base.endsWith('\\') ? base : base + '\\') + e.name + '\\');
                }
              }
            } catch {
              /* 无权限跳过 */
            }
          }
        }
        current = next;
        if (current.length === 0) break;
      }
      for (const c of current) out.add(normalizeRoot(c));
    }
  }
  return [...out];
}

function matchStar(pattern: string, name: string): boolean {
  const re = new RegExp('^' + pattern.split('*').map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$', 'i');
  return re.test(name);
}

export function normalizeRoot(p: string): string {
  return p.length > 3 ? p.replace(/\\+$/, '') : p;
}

function measureMatchedExts(dir: string, exts: string[]): { bytes: number; files: number } {
  let bytes = 0;
  let files = 0;
  const lowerExts = exts.map((x) => x.toLowerCase());
  try {
    for (const e of readdirSync(toLong(dir), { withFileTypes: true })) {
      if (!e.isFile()) continue;
      if (lowerExts.some((ext) => e.name.toLowerCase().endsWith(ext))) {
        const st = statSync(toLong(path.join(dir, e.name)), { throwIfNoEntry: false });
        if (st && st.isFile()) {
          bytes += Number(st.size);
          files++;
        }
      }
    }
  } catch {
    /* ignore */
  }
  return { bytes, files };
}

export function collectCandidates(drives: string[], anywhereHits?: Map<string, string[]>): Candidate[] {
  const out: Candidate[] = [];
  for (const rule of RULES) {
    const paths = new Set<string>();
    for (const p of expandRoots(rule, drives)) paths.add(normalizeRoot(p));
    for (const p of anywhereHits?.get(rule.id) ?? []) paths.add(p);
    for (const p of paths) {
      if (!existsSync(p)) continue;

      if (rule.mode === 'purgeMatchedExts' && rule.exts?.length) {
        const m = measureMatchedExts(p, rule.exts);
        if (m.bytes > 0) {
          out.push({
            rule: rule.id,
            level: rule.level,
            desc: rule.desc,
            path: p,
            bytes: m.bytes,
            files: m.files,
            mode: 'purgeMatchedExts',
            exts: rule.exts,
          });
        }
        continue;
      }

      if (rule.keepNewest) {
        try {
          const subs = readdirSync(p, { withFileTypes: true })
            .filter((e) => e.isDirectory())
            .map((e) => e.name);
          if (subs.length > 1) {
            if (rule.id === 'dotnet-old-patches') {
              const groups = new Map<string, string[]>();
              for (const sub of subs) {
                const parts = parseVersionParts(sub);
                const majorMinor = parts.length >= 2 ? `${parts[0]}.${parts[1]}` : 'other';
                const arr = groups.get(majorMinor) ?? [];
                arr.push(sub);
                groups.set(majorMinor, arr);
              }
              for (const [_, vers] of groups) {
                if (vers.length <= 1) continue;
                vers.sort(compareVersions);
                const oldOnes = vers.slice(0, -1);
                for (const oldVer of oldOnes) {
                  const targetDir = path.join(p, oldVer);
                  const m = measureSubtree(targetDir);
                  out.push({
                    rule: rule.id,
                    level: rule.level,
                    desc: `${rule.desc} [历史旧补丁 ${oldVer}]`,
                    path: targetDir,
                    bytes: m.bytes,
                    files: m.files,
                    mode: 'purgeTree',
                    keepNewest: true,
                  });
                }
              }
            } else {
              subs.sort(compareVersions);
              const oldSubs = subs.slice(0, -1);
              for (const oldSub of oldSubs) {
                const targetDir = path.join(p, oldSub);
                const m = measureSubtree(targetDir);
                out.push({
                  rule: rule.id,
                  level: rule.level,
                  desc: `${rule.desc} [旧版本 ${oldSub}]`,
                  path: targetDir,
                  bytes: m.bytes,
                  files: m.files,
                  mode: 'purgeTree',
                  keepNewest: true,
                });
              }
            }
            continue;
          }
        } catch {
          /* 忽略无法读取 */
        }
      }
      const m = measureSubtree(p);
      if (m.bytes <= 0 && rule.mode !== 'purgeTree') continue;
      out.push({
        rule: rule.id,
        level: rule.level,
        desc: rule.desc,
        path: p,
        bytes: m.bytes,
        files: m.files,
        mode: rule.mode ?? 'purgeContents',
        keepNewest: rule.keepNewest,
      });
    }
  }
  return out.sort((a, b) => b.bytes - a.bytes);
}
