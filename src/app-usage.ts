// disk-janitor — app-usage: 基于 Windows 注册表 + UserAssist + AppData 活跃时间的应用卸载决策建议引擎
// 严格保护系统驱动、硬件工具与运行库 (VC++/CUDA/.NET)，绝不擅自静默卸载软件
import { spawnSync, spawn } from 'node:child_process';
import { existsSync, readdirSync, statSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fmtSize, toLong, STATE_DIR } from './util.ts';

export type UninstallTier = 'PROTECTED' | 'RECOMMEND_UNINSTALL' | 'IDLE_REVIEW' | 'ACTIVE_KEEP';

export interface RawInstalledApp {
  name: string;
  publisher: string;
  sizeBytes: number;
  installLocation: string;
  installDate: string;
  uninstallString: string;
  quietUninstallString: string;
  displayIcon?: string;
}

export interface UserAssistEntry {
  decodedName: string;
  runCount: number;
  lastRunMs: number;
}

export interface AppUsageEvaluation {
  name: string;
  publisher: string;
  drive: string;
  sizeBytes: number;
  installLocation: string;
  installDate: string;
  lastUsedIso: string;
  daysSinceLastUsed: number;
  runCount: number;
  evidenceSource: string;
  tier: UninstallTier;
  tierLabel: string;
  suggestion: string;
  uninstallCommand: string;
}

const PROTECTED_APP_PATTERNS = [
  /visual\s*c\+\+/i,
  /redistributable/i,
  /\.net\s*(runtime|desktop|sdk|hosting)/i,
  /nvidia\s*(graphics|driver|physx|hd\s*audio|frameview|cuda|nsight|app)/i,
  /amd\s*(chipset|ryzen|software|driver)/i,
  /intel.*(driver|graphics|management|chipset|wireless)/i,
  /realtek/i,
  /lenovo\s*(vantage|system|service|hotkeys)/i,
  /windows\s*(sdk|driver|subsystem|defender|app\s*runtime)/i,
  /webview2/i,
  /microsoft\s*edge$/i,
  /火绒|huorong/i,
  /vulkan|directx|openal/i,
  /git\s*(version)?/i,
  /python\s*\d/i,
  /node\.js/i,
];

export function isProtectedSystemApp(name: string, publisher: string): boolean {
  const combined = `${name} ${publisher}`;
  return PROTECTED_APP_PATTERNS.some((re) => re.test(combined));
}

function parseInstallDateMs(raw: string): number {
  const m = /^(\d{4})(\d{2})(\d{2})$/.exec(raw.trim());
  if (!m) return 0;
  const ts = Date.parse(`${m[1]}-${m[2]}-${m[3]}T00:00:00Z`);
  return Number.isNaN(ts) ? 0 : ts;
}

function extractMatchTokens(app: RawInstalledApp): string[] {
  const tokens = new Set<string>();
  const cleanName = app.name
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\d+(\.\d+)+/g, ' ')
    .trim();
  for (const part of cleanName.split(/[\s\-_®™:]+/)) {
    if (part.length >= 4 && !/^(edition|free|pro|lite|home|studio|version|setup|microsoft|windows|update)$/i.test(part)) {
      tokens.add(part.toLowerCase());
    }
  }
  if (app.installLocation) {
    const base = path.basename(app.installLocation.replace(/["\\]+$/g, ''));
    if (base.length >= 3) tokens.add(base.toLowerCase());
  }
  if (app.displayIcon) {
    const exe = path.basename(app.displayIcon.split(',')[0].replace(/"/g, ''), '.exe');
    if (exe.length >= 3) tokens.add(exe.toLowerCase());
  }
  return [...tokens];
}

/**
 * 核心评估函数（纯函数，支持真实环境与沙箱测试）
 */
export function evaluateAppUsage(
  apps: RawInstalledApp[],
  userAssist: UserAssistEntry[],
  runningProcs: Set<string>,
  appDataMtimeMap: Map<string, number>,
  nowMs = Date.now()
): AppUsageEvaluation[] {
  const results: AppUsageEvaluation[] = [];

  for (const app of apps) {
    const loc = app.installLocation.replace(/"/g, '').trim();
    const drive = /^[A-Za-z]:/.test(loc) ? loc[0].toUpperCase() : '未知';
    const isProtected = isProtectedSystemApp(app.name, app.publisher);
    const tokens = extractMatchTokens(app);

    let bestTs = 0;
    let totalRuns = 0;
    let source = '无最近启动痕迹';

    // 1. 正在运行的进程检查
    const isRunningNow = tokens.some((t) => runningProcs.has(t));
    if (isRunningNow) {
      bestTs = nowMs;
      source = '当前运行中进程';
    }

    // 2. Windows UserAssist 注册表精确启动记录
    for (const ua of userAssist) {
      const uaLow = ua.decodedName.toLowerCase();
      const hitByLoc = loc.length >= 4 && uaLow.includes(loc.toLowerCase());
      const hitByToken = tokens.some((t) => uaLow.includes(t));
      if (hitByLoc || hitByToken) {
        totalRuns += ua.runCount;
        if (ua.lastRunMs > bestTs) {
          bestTs = ua.lastRunMs;
          source = 'UserAssist 真实启动记录';
        }
      }
    }

    // 3. AppData 目录配置/缓存最后写入时间
    for (const [dirName, mtimeMs] of appDataMtimeMap.entries()) {
      const dirLow = dirName.toLowerCase();
      if (tokens.some((t) => dirLow.includes(t) || t.includes(dirLow))) {
        if (mtimeMs > bestTs) {
          bestTs = mtimeMs;
          source = 'AppData 配置/缓存写入时间';
        }
      }
    }

    // 4. 安装目录本身修改时间 / InstallDate 兜底
    const instMs = parseInstallDateMs(app.installDate);
    if (bestTs === 0 && loc && existsSync(toLong(loc))) {
      try {
        const st = statSync(toLong(loc), { throwIfNoEntry: false });
        if (st && Number(st.mtimeMs) > bestTs) {
          bestTs = Number(st.mtimeMs);
          source = '安装目录修改时间';
        }
      } catch {
        /* ignore */
      }
    }
    if (bestTs === 0 && instMs > 0) {
      bestTs = instMs;
      source = '注册表安装日期（安装后未见启动）';
    }

    const daysSinceLastUsed = bestTs > 0 ? Math.max(0, Math.floor((nowMs - bestTs) / 86_400_000)) : 999;
    const lastUsedIso = bestTs > 0 ? new Date(bestTs).toISOString().slice(0, 10) : '未知';

    let tier: UninstallTier = 'ACTIVE_KEEP';
    let tierLabel = '🟢 近期活跃（保留）';
    let suggestion = '最近活跃使用过，建议保留';

    if (isProtected) {
      tier = 'PROTECTED';
      tierLabel = '🛡️ 核心驱动/运行库（禁止卸载）';
      suggestion = '系统硬件驱动或共享运行库，卸载会导致依赖软件/游戏报错崩溃';
    } else if (daysSinceLastUsed >= 60 && app.sizeBytes >= 200 * 1024 * 1024) {
      tier = 'RECOMMEND_UNINSTALL';
      tierLabel = '🔴 吃灰大户（强烈建议评估卸载）';
      suggestion = `已超 ${daysSinceLastUsed} 天未见启动且占用 ${fmtSize(app.sizeBytes)}${drive === 'C' ? '（位于紧张的 C 盘）' : ''}，若非周期性工具建议卸载释放空间`;
    } else if (daysSinceLastUsed >= 30 && app.sizeBytes >= 50 * 1024 * 1024) {
      tier = 'IDLE_REVIEW';
      tierLabel = '🟡 长期低频闲置（建议核对）';
      suggestion = `近 ${daysSinceLastUsed} 天未记录到桌面启动或缓存活跃，可核对是否仍需留用`;
    } else if (drive === 'C' && app.sizeBytes >= 1024 ** 3) {
      suggestion = `近期活跃使用中；但体积达 ${fmtSize(app.sizeBytes)} 且安装在 C 盘，长期建议重装或迁往 D/F 盘`;
    }

    results.push({
      name: app.name,
      publisher: app.publisher || '未知产商',
      drive,
      sizeBytes: app.sizeBytes,
      installLocation: loc,
      installDate: instMs > 0 ? new Date(instMs).toISOString().slice(0, 10) : app.installDate || '未知',
      lastUsedIso,
      daysSinceLastUsed,
      runCount: totalRuns,
      evidenceSource: source,
      tier,
      tierLabel,
      suggestion,
      uninstallCommand: app.quietUninstallString || app.uninstallString || '',
    });
  }

  // 排序：强烈建议卸载优先，再按体积降序
  const order: Record<UninstallTier, number> = {
    RECOMMEND_UNINSTALL: 0,
    IDLE_REVIEW: 1,
    ACTIVE_KEEP: 2,
    PROTECTED: 3,
  };
  results.sort((a, b) => order[a.tier] - order[b.tier] || b.sizeBytes - a.sizeBytes);
  return results;
}

/**
 * 采集本机真实 Windows 注册表安装列表、UserAssist 运行时间与 AppData 活跃时间戳
 */
export function collectWindowsAppUsage(minMb = 50): AppUsageEvaluation[] {
  const dir = STATE_DIR;
  mkdirSync(dir, { recursive: true });
  const psFile = path.join(dir, `probe-apps-${Date.now()}.ps1`);

  const psScript = `
$ErrorActionPreference = 'SilentlyContinue'
function Rot13($s) {
  -join ($s.ToCharArray() | ForEach-Object {
    $c = [int]$_
    if ($c -ge 65 -and $c -le 90) { [char]((($c - 65 + 13) % 26) + 65) }
    elseif ($c -ge 97 -and $c -le 122) { [char]((($c - 97 + 13) % 26) + 97) }
    else { $_ }
  })
}

$apps = @()
$roots = @(
  'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',
  'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',
  'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'
)
foreach ($r in $roots) {
  Get-ItemProperty $r | Where-Object { $_.DisplayName -and -not $_.SystemComponent -and -not $_.ReleaseType } | ForEach-Object {
    $apps += [PSCustomObject]@{
      name = [string]$_.DisplayName
      publisher = [string]$_.Publisher
      sizeBytes = ([int64]($_.EstimatedSize)) * 1024
      installLocation = [string]$_.InstallLocation
      installDate = [string]$_.InstallDate
      uninstallString = [string]$_.UninstallString
      quietUninstallString = [string]$_.QuietUninstallString
      displayIcon = [string]$_.DisplayIcon
    }
  }
}

$ua = @()
Get-ChildItem 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\UserAssist' | ForEach-Object {
  $k = Get-ItemProperty "$($_.PSPath)\\Count"
  if ($k) {
    $k.PSObject.Properties | Where-Object { $_.Value -is [byte[]] -and $_.Value.Length -ge 72 } | ForEach-Object {
      $ft = [BitConverter]::ToInt64($_.Value, 60)
      $cnt = [BitConverter]::ToUInt32($_.Value, 4)
      $ms = if ($ft -gt 0) { [DateTimeOffset]::FromFileTime($ft).ToUnixTimeMilliseconds() } else { 0 }
      $ua += [PSCustomObject]@{ decodedName = (Rot13 $_.Name); runCount = $cnt; lastRunMs = $ms }
    }
  }
}

$procs = @(Get-Process | ForEach-Object { $_.ProcessName.ToLower() } | Select-Object -Unique)

$appData = @{}
@("$env:LOCALAPPDATA", "$env:APPDATA") | ForEach-Object {
  Get-ChildItem $_ -Directory -Force | ForEach-Object {
    $appData[$_.Name] = ([DateTimeOffset]$_.LastWriteTimeUtc).ToUnixTimeMilliseconds()
  }
}

[PSCustomObject]@{ apps = $apps; userAssist = $ua; procs = $procs; appData = $appData } | ConvertTo-Json -Depth 4 -Compress
`;

  writeFileSync(psFile, psScript, 'utf8');
  try {
    const r = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', psFile], {
      encoding: 'utf8',
      timeout: 30_000,
      maxBuffer: 16 * 1024 * 1024,
    });
    if (!r.stdout) return [];
    const raw = JSON.parse(r.stdout.trim());
    const minBytes = minMb * 1024 * 1024;
    const seen = new Set<string>();
    const rawApps: RawInstalledApp[] = [];

    for (const a of raw.apps ?? []) {
      const key = `${a.name}`.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);

      let sz = Number(a.sizeBytes ?? 0);
      // 若注册表 EstimatedSize 为空且已知本地路径，轻量取顶层可执行或首级体积
      if (sz === 0 && a.displayIcon) {
        const exePath = String(a.displayIcon).split(',')[0].replace(/"/g, '').trim();
        if (exePath && existsSync(exePath)) {
          try {
            const parent = path.dirname(exePath);
            if (!/\\system32|windows$/i.test(parent)) {
              for (const f of readdirSync(parent)) {
                const st = statSync(path.join(parent, f), { throwIfNoEntry: false });
                if (st && st.isFile()) sz += Number(st.size);
              }
            }
          } catch {
            /* ignore */
          }
        }
      }
      if (sz >= minBytes) {
        rawApps.push({ ...a, sizeBytes: sz });
      }
    }

    const uaList: UserAssistEntry[] = (raw.userAssist ?? []) as UserAssistEntry[];
    const procs = new Set<string>(raw.procs ?? []);
    const appDataMap = new Map<string, number>();
    for (const [k, v] of Object.entries(raw.appData ?? {})) {
      appDataMap.set(k, Number(v));
    }

    return evaluateAppUsage(rawApps, uaList, procs, appDataMap);
  } catch {
    return [];
  } finally {
    try {
      rmSync(psFile, { force: true });
    } catch {
      /* ignore */
    }
  }
}

export function formatAppUsageReport(evals: AppUsageEvaluation[], limit = 25): string {
  const recCount = evals.filter((e) => e.tier === 'RECOMMEND_UNINSTALL').length;
  const idleCount = evals.filter((e) => e.tier === 'IDLE_REVIEW').length;
  const activeCount = evals.filter((e) => e.tier === 'ACTIVE_KEEP').length;
  const protCount = evals.filter((e) => e.tier === 'PROTECTED').length;

  const recBytes = evals.filter((e) => e.tier === 'RECOMMEND_UNINSTALL').reduce((n, e) => n + e.sizeBytes, 0);
  const idleBytes = evals.filter((e) => e.tier === 'IDLE_REVIEW').reduce((n, e) => n + e.sizeBytes, 0);

  const lines: string[] = [
    '# 已安装应用活跃度审计与卸载评估报告',
    `> 数据来源: Windows Uninstall 注册表 + \`UserAssist\` 真实启动记录 + 活跃进程 + \`AppData\` 最近写入时间`,
    '',
    '```mermaid',
    'flowchart TD',
    `    Apps["共评估应用 ${evals.length} 款"] --> R["🔴 吃灰大户 (>60天未用): ${recCount} 款 | 潜在可释 ${fmtSize(recBytes)}"]`,
    `    Apps --> I["🟡 长期低频 (>30天未用): ${idleCount} 款 | 占 ${fmtSize(idleBytes)}"]`,
    `    Apps --> A["🟢 近期活跃 (<30天): ${activeCount} 款"]`,
    `    Apps --> P["🛡️ 核心驱动与运行库 (禁止卸载): ${protCount} 项"]`,
    '```',
    '',
    '| 级别 | 应用名称 | 盘符 | 估算占用 | 最后活跃 | 闲置天数 | 启动次数 | 评估依据 | 建议操作 |',
    '|---|---|---:|---:|---|---:|---:|---|---|',
  ];

  for (const e of evals.slice(0, limit)) {
    const icon =
      e.tier === 'RECOMMEND_UNINSTALL'
        ? '🔴 建议卸载'
        : e.tier === 'IDLE_REVIEW'
          ? '🟡 核对留用'
          : e.tier === 'PROTECTED'
            ? '🛡️ 核心保护'
            : '🟢 保留';
    const safeName = e.name.replace(/\|/g, ' ');
    const daysStr = e.daysSinceLastUsed >= 999 ? '未记录' : `${e.daysSinceLastUsed} 天`;
    lines.push(
      `| ${icon} | **${safeName}** | ${e.drive} | ${fmtSize(e.sizeBytes)} | ${e.lastUsedIso} | ${daysStr} | ${e.runCount} | ${e.evidenceSource} | ${e.suggestion} |`
    );
  }
  return lines.join('\n');
}

/**
 * 仅在明确确认 confirmed=true 且非受保护驱动/运行库时，呼起官方卸载程序
 */
export function launchAppUninstaller(
  appNameQuery: string,
  confirmed: boolean
): { ok: boolean; message: string } {
  if (!confirmed) {
    return {
      ok: false,
      message: '拒绝执行: 卸载已安装软件属于重大变更操作，必须显式传入 confirmed=true 且经用户授权。',
    };
  }
  const apps = collectWindowsAppUsage(0);
  const low = appNameQuery.trim().toLowerCase();
  const match = apps.find((a) => a.name.toLowerCase() === low) ?? apps.find((a) => a.name.toLowerCase().includes(low));
  if (!match) {
    return { ok: false, message: `未在系统已安装注册表中找到匹配 [${appNameQuery}] 的应用程序。` };
  }
  if (match.tier === 'PROTECTED') {
    return { ok: false, message: `🛡️ 安全拦截: [${match.name}] 属于核心系统驱动或共享运行库，严禁卸载！` };
  }
  if (!match.uninstallCommand) {
    spawn('control.exe', ['appwiz.cpl'], { detached: true, stdio: 'ignore' }).unref();
    return { ok: true, message: `未检测到 [${match.name}] 的静态命令行卸载入口，已为你打开 Windows【程序和功能】面板。` };
  }

  try {
    spawn('cmd.exe', ['/c', 'start', '""', match.uninstallCommand], {
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
    }).unref();
    return {
      ok: true,
      message: `已安全唤起 [${match.name}] 的官方卸载程序，请在弹出的软件卸载向导中完成最终确认。\n执行命令: \`${match.uninstallCommand}\``,
    };
  } catch (e: any) {
    return { ok: false, message: `唤起卸载程序失败: ${String(e?.message || e)}` };
  }
}
