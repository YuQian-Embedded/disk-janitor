# 项目工作方式

disk-janitor 通过 CLI 和 MCP 为 AI 智能体提供 Windows 磁盘扫描、清理建议和经确认的操作。Skill 位于 .agents/skills/disk-janitor/SKILL.md。

扫描和清理代码位于 src/。用途分类在 src/cleanup-advice.ts，规则在 src/rules.ts。运行环境、虚拟磁盘和模型默认保留。确认清理时应核实具体路径、用途及占用进程。

本地报告写入 state/，可能包含个人路径。运行 npm test 和 npm run test:advice 验证变更。
