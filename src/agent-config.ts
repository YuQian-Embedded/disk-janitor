// disk-janitor — agent-config: 本地低风险清理智能体动态配置体系
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { STATE_DIR } from './util.ts';

export interface AgentConfig {
  /** 监控与活动盘符清单，如 ["C", "D"] */
  activeDrives: string[];
  /** 剩余空间预警红线 (GB)，低于此阈值建议执行低风险清理 */
  minFreeGbThreshold: number;
  /** 启用的日常低风险与已知风险规则清单 */
  enabledRules: string[];
  /** 单批次清理文件上限 (防幻觉熔断) */
  batchLimitCount: number;
  /** 单批次清理体积上限 (字节，默认 2GB) */
  batchLimitBytes: number;
  /** 默认是否演练模式 (dry-run) */
  dryRunByDefault: boolean;
  /** 上次配置更新时间 */
  updatedAt: string;
}

export const DEFAULT_AGENT_CONFIG: AgentConfig = {
  activeDrives: ['C', 'D'],
  minFreeGbThreshold: 15,
  enabledRules: [
    'shader-cache',
    'vscode-cache',
    'crash-dumps',
    'temp-downloads',
    'package-cache',
    'empty-folders',
  ],
  batchLimitCount: 20,
  batchLimitBytes: 2 * 1024 * 1024 * 1024, // 2GB
  dryRunByDefault: false,
  updatedAt: new Date().toISOString(),
};

const CONFIG_PATH = path.join(STATE_DIR, 'agent-config.json');

export function loadAgentConfig(): AgentConfig {
  if (existsSync(CONFIG_PATH)) {
    try {
      const raw = readFileSync(CONFIG_PATH, 'utf8');
      const parsed = JSON.parse(raw);
      return { ...DEFAULT_AGENT_CONFIG, ...parsed };
    } catch {
      // 容错读取失败回退
    }
  }
  return { ...DEFAULT_AGENT_CONFIG };
}

export function saveAgentConfig(patch: Partial<AgentConfig>): AgentConfig {
  const current = loadAgentConfig();
  const next: AgentConfig = {
    ...current,
    ...patch,
    updatedAt: new Date().toISOString(),
  };
  const dir = path.dirname(CONFIG_PATH);
  mkdirSync(dir, { recursive: true });
  writeFileSync(CONFIG_PATH, JSON.stringify(next, null, 2), 'utf8');
  return next;
}

export function resetAgentConfig(): AgentConfig {
  return saveAgentConfig(DEFAULT_AGENT_CONFIG);
}
