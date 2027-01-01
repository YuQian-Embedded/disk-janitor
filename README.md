<div align="center">

<img src="assets/banner.svg" alt="disk-janitor — Windows disk cleanup and monitoring" width="100%">

# disk-janitor

**Windows C 盘清理、空间监控与 AI 智能体工具**

[快速开始](#快速开始) · [空间监控](#空间监控) · [AI-编码智能体](#ai-编码智能体) · [下载模块](#按需下载) · [测试](#测试结果)

![Windows](https://img.shields.io/badge/Windows-10%20%7C%2011-1676b8?logo=windows&logoColor=white)
![PowerShell](https://img.shields.io/badge/PowerShell-5.1%2B-5391c4?logo=powershell&logoColor=white)
![Node.js](https://img.shields.io/badge/Node.js-24%2B-43853d?logo=nodedotjs&logoColor=white)
![MCP](https://img.shields.io/badge/AI-MCP-6955b8)

</div>

disk-janitor 帮助你找出 Windows 磁盘空间的主要占用，理解缓存和安装文件的用途，再按确认范围清理。只想监控剩余空间时，可以单独使用 PowerShell 版本，无需安装本地 AI 模型或运行智能体。

| 你需要什么 | 使用方式 | 依赖 |
|---|---|---|
| 查看 C 盘剩余空间 | 单次 PowerShell 检查 | Windows PowerShell |
| 空间不足提醒 | 可选 Windows 计划任务 | Windows PowerShell |
| 扫描大文件与清理 | CLI | Node.js 24+ |
| 让 Codex 等智能体协助清理 | Skill + MCP | Node.js 24+ 和对应客户端 |

## 按需下载

从 [GitHub Releases](https://github.com/YuQian-Embedded/disk-janitor/releases) 获取发布包。

- **disk-janitor-monitor.zip** 只包含监控脚本和使用说明。
- **disk-janitor-full.zip** 包含 CLI、MCP、Skill、监控和测试。

也可以克隆源码。发布包由 `scripts/package-modules.ps1` 构建。

## 快速开始

在源码目录运行

~~~powershell
node src/index.ts status
node src/index.ts scan --drives C --treemap
node src/index.ts clean --drives C
~~~

清理命令默认预览。检查候选项后，使用 `--yes` 执行适用的 L1 清理。回收站清空需要单独确认。移入回收站的逻辑大小与实际可用空间变化可能不同。

## 空间监控

无需 Node.js、MCP 或本地模型。进入解压后的监控目录，或者在源码中进入 `scripts/monitor`。

~~~powershell
./Watch-DiskSpace.ps1
./Watch-DiskSpace.ps1 -Drives 'C,D' -Json
./Watch-DiskSpace.ps1 -MinFreeGiB 20 -MinFreePercent 10 -Record
~~~

默认低于 15 GiB 或 10% 时标记为低空间。单次检查不会修改文件。需要定期提醒时，可以自行安装当前用户的计划任务。

~~~powershell
./Install-DiskMonitor.ps1 -Drives 'C' -IntervalMinutes 30
./Install-DiskMonitor.ps1 -Uninstall
~~~

任务在用户登录期间运行，空间首次进入不足状态时显示 Windows 通知。记录仅包含盘符、容量和时间，保存在本机应用数据目录。卸载任务会保留历史记录。监控不会自动删除文件。

## AI 编码智能体

### 一键安装到 Codex

需要 Git、Node.js 24+ 和可在终端运行的 Codex CLI。

~~~powershell
$dir = Join-Path $HOME 'disk-janitor'; if (-not (Test-Path -LiteralPath $dir)) { git clone https://github.com/YuQian-Embedded/disk-janitor.git $dir; if ($LASTEXITCODE -ne 0) { throw '克隆失败' } }; & (Join-Path $dir 'scripts/install-codex.ps1')
~~~

安装脚本复制用户级 Skill 并注册 MCP，保留已有同名配置。重启 Codex 后可以输入

> 使用 disk-janitor 检查 C 盘大文件。说明用途，询问我以后是否需要，清理确认的项目并报告实际可用空间变化。

其他 MCP 客户端可配置 `node <项目目录>/src/janitor-mcp.ts`。Skill 位于 `.agents/skills/disk-janitor/SKILL.md`。

## 清理范围

- 扫描目录、最大文件、重复文件和磁盘分布。
- 识别浏览器缓存、Unity 安装包、驱动解压文件、诊断转储和虚拟磁盘。
- 检查运行中的 uvx/MCP 环境，使用应用原生清理方式。
- 对 Docker 容器卷、安装包和诊断数据先确认保留需求。
- 保留个人文件、系统组件和运行中的环境。报告清理前后的实际可用空间。

## 测试结果

| 测试 | 本地 Windows 结果 |
|---|---|
| Windows 沙箱 | 12 个阶段通过 |
| MCP、NTFS 硬链接、压缩及迁移回滚 | 通过 |
| 清理用途分类 | 5 项通过 |
| PowerShell 监控阈值 | 5 项通过 |

~~~powershell
npm test
npm run test:advice
./tests/monitor-test.ps1
~~~

沙箱结果覆盖模拟文件和当前 Windows 环境。计划任务需在目标机器上自行安装。扫描账本和历史记录保存在本机，可能包含私人路径，请勿提交 `state/`。

## 项目结构

| 路径 | 内容 |
|---|---|
| `scripts/monitor/` | 独立空间监控及可选计划任务 |
| `src/` | CLI、MCP、扫描与清理 |
| `.agents/skills/disk-janitor/` | 智能体工作流程 |
| `scripts/package-modules.ps1` | 构建独立下载包 |

**English** — disk-janitor is a Windows C drive cleanup toolkit with an optional standalone PowerShell disk space monitor, CLI, Codex Skill and MCP server. Monitoring requires no AI agent or Node.js.
