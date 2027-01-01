# Agent 工作说明

使用 .agents/skills/disk-janitor/SKILL.md 中的 Windows C 盘清理流程。优先调用 MCP，记录清理前后的实际可用空间。对于安装包、诊断转储和运行环境，先解释影响并询问用户是否继续使用。个人文件和系统组件默认保留。

开发时运行 npm test 和 npm run test:advice。不要提交 state/、本机路径、扫描报告、凭据或个人文件名。安装说明和示例使用可移植路径。
