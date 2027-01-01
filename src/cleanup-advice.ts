import path from 'node:path';

export interface CleanupAdvice {
  vendor: string;
  role: 'RUNTIME_DEPENDENCY' | 'CRASH_DUMP' | 'PACKAGE_ARCHIVE' | 'VIRTUAL_DISK';
  level: 2 | 3;
  purpose: string;
  reason: string;
  impact: string;
  rebuild: boolean;
}

/** Conservative classification only. A match never authorizes deletion. */
export function classifyCleanupPath(input: string): CleanupAdvice | null {
  const p = path.win32.normalize(input.replaceAll('/', '\\')).toLowerCase().replace(/\\+$/, '');
  const parts = p.split('\\');
  if (parts.includes('uv') && parts.includes('cache')) return {
    vendor: 'uv', role: 'RUNTIME_DEPENDENCY', level: 3,
    purpose: 'uv 缓存及可能由 uvx 使用的运行环境',
    reason: '缓存可能包含正在运行的 MCP 服务。先检查进程和启动配置。',
    impact: '清理可能中断服务，下次启动可能重新下载依赖。使用 uv 自带清理命令。',
    rebuild: true,
  };
  if (/^[a-z]:\\windows\\livekernelreports\\/.test(p) && p.endsWith('.dmp')) return {
    vendor: 'Windows', role: 'CRASH_DUMP', level: 2,
    purpose: 'Windows 实时内核诊断转储',
    reason: '可能用于排查驱动问题，需确认是否保留诊断证据。',
    impact: '清理后无法再分析这份转储。优先使用 Windows 存储清理。',
    rebuild: false,
  };
  if (/^[a-z]:\\program files(?: \(x86\))?\\intel\\gfxdriversetup-[^\\]+(?:\\|$)/.test(p)) return {
    vendor: 'Intel', role: 'PACKAGE_ARCHIVE', level: 2,
    purpose: 'Intel 图形驱动安装解压文件',
    reason: '需核实安装已结束，并确认是否需要离线修复或回滚。',
    impact: '清理安装包可能需要重新下载驱动。不得删除 DriverStore 中的驱动。',
    rebuild: true,
  };
  if (/\\unityhub\\downloads\\unity(?:setup[^\\]*\.exe|documentation\.zip)$/.test(p)) return {
    vendor: 'Unity', role: 'PACKAGE_ARCHIVE', level: 2,
    purpose: 'Unity Hub 下载的安装包或离线文档',
    reason: '确认以后是否需要离线安装。',
    impact: '删除下载包后可能需要重新下载，已安装的编辑器通常不受影响。',
    rebuild: true,
  };
  if (p.includes('\\docker\\wsl') || p.endsWith('.vhdx')) return {
    vendor: 'Virtual disk', role: 'VIRTUAL_DISK', level: 3,
    purpose: '虚拟磁盘或容器数据',
    reason: '可能包含持久化卷和用户数据。',
    impact: '删除可能永久丢失容器、镜像或卷。先确认备份和卸载范围。',
    rebuild: false,
  };
  return null;
}
