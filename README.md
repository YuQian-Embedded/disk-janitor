# disk-janitor

面向 Windows 的 **AI 智能体 C 盘清理工具**。配合 Codex、Claude Code 等智能体扫描磁盘、解释大文件用途、确认清理范围，并核对实际释放的空间。

Windows disk cleanup · C drive cleanup · Codex Skill · MCP server · 磁盘空间分析 · Windows 缓存清理

## 一键安装到 Codex

需要 Windows、Git、Node.js 24+ 和已可在终端运行的 Codex CLI。在 PowerShell 执行

~~~powershell
$dir = Join-Path $HOME 'disk-janitor'; if (-not (Test-Path -LiteralPath $dir)) { git clone https://github.com/YuQian-Embedded/disk-janitor.git $dir; if ($LASTEXITCODE -ne 0) { throw '克隆失败' } }; & (Join-Path $dir 'scripts/install-codex.ps1')
~~~

脚本安装用户级 Skill 并注册 MCP。已有同名配置会保留。若要更新 Skill，可在项目目录运行 `./scripts/install-codex.ps1 -ReplaceSkill`。重启 Codex 后输入

> 使用 disk-janitor 检查 C 盘大文件。先说明用途，询问我以后是否需要，再清理确认的项目。报告清理前后的可用空间。

也可以把仓库地址和上述指令发给其他 AI 智能体，请它读取 `.agents/skills/disk-janitor/SKILL.md` 并运行安装脚本。其他客户端可将 MCP 命令配置为 `node <项目目录>/src/janitor-mcp.ts`。

## 能做什么

- 扫描目录和大文件，查看磁盘分布及重复文件。
- 区分浏览器缓存、Unity 下载包、Intel 驱动安装解压文件、Windows 诊断转储和运行环境。
- 对可能影响应用运行或离线修复的项目先询问使用需求。
- 通过官方卸载程序处理应用，单独确认 Docker 容器卷等数据的保留范围。
- 记录清理结果，区分文件逻辑大小和磁盘实际可用空间变化。

## 命令行

~~~powershell
node src/index.ts status
node src/index.ts scan --drives C --treemap
node src/index.ts apps --min-mb 500
node src/index.ts clean --drives C
npm test
npm run test:advice
~~~

清理命令先预览。确认范围后才使用 `--yes`。uv 缓存可能包含正在运行的 MCP 环境，需检查进程并使用 uv 原生命令。驱动存储、Windows Installer、WinSxS 和虚拟磁盘应保留，相关维护通过系统或应用工具进行。

## 测试与隐私

`npm test` 运行现有 Windows 沙箱测试。 `npm run test:advice` 运行清理用途分类测试。测试使用模拟路径。扫描报告、账本和可视化文件保存在本地 `state/`，可能含用户名和文件名，默认不提交。

### 最近一次 Windows 测试结果

| 测试 | 结果 |
|---|---|
| Windows 沙箱测试 | 12 个阶段通过 |
| MCP 标准输入输出与去重流程 | 通过 |
| NTFS 硬链接、压缩、Junction 与回滚 | 通过 |
| 清理用途分类 | 5 项通过 |

以上结果来自本次本地运行。测试覆盖模拟文件和当前 Windows 环境，实际清理仍需核实路径及使用状态。

## 项目入口

- `.agents/skills/disk-janitor/SKILL.md` 提供智能体工作流程
- `src/janitor-mcp.ts` 提供 MCP 服务
- `src/index.ts` 提供命令行入口
- `scripts/install-codex.ps1` 安装 Codex Skill 和 MCP
