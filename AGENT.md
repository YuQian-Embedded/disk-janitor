# disk-janitor Agent 协作与安全操作规范

本项目已注册为 Codex / Claude Code / Antigravity 统一 MCP 服务 `disk-janitor`（`D:\NodeJS\node.exe E:\AgentProjects\disk-janitor\src\janitor-mcp.ts`），完整对标 `E:\AgentProjects\windirstat-source` 算法，并扩展树状热点聚焦、16/32 位哈希直清、NTFS WOF 压缩、Junction 无损外迁先测与卸载时间分析能力。

---

## 核心原则与防误删红线

1. **三层风险隔离 (L1 / L2 / L3)**：
   - **L1（低风险缓存）**：仅包含可自动重建的缓存（Edge/VS Code Cache、Temp、NVIDIA DXCache/GLCache、已卸载游戏着色器 `.ushaderprecache` 等），清理默认先入回收站，受白天时段锁定（`08:00-22:00`）与全屏游戏避让保护。
   - **L2（需确认项）**：回收站（`$Recycle.Bin`）、旧版 `EdgeCore\Optimized`、`ProgramData\Package Cache`、旧 `.NET` 补丁、`MathWorks\ServiceHost` 等；必须人工确认或提权脚本清理。
   - **L3（高风险/重目录外迁候选）**：`uv\tools`、`.cache\lm-studio`、`.cache\codex-runtimes`、`Deepest Inertia Studio`、Docker VHDX 等；**绝对禁止直接删除**，仅支持通过 `scripts/migrate-heavy-dirs.ts`（先复制到目标盘 $\to$ 校验字节数与文件数 $\to$ 建 NTFS Junction $\to$ 烟雾测试，失败自动回滚）经用户确认后执行。
2. **绝不可触碰禁区 (`GUARD`)**：
   - `Desktop`（含桌面 `.lnk` 快捷方式）、`Documents`、`Pictures`、`Videos`、`Music`、`OneDrive`、`D:\GameVideos`、Windows 系统目录、`.git`/`node_modules`/`.venv`（跨项目依赖只隔离报告，绝不跨工程删除）。
   - `Downloads` 目录不再硬性拦截重复副本清理，允许基于明确哈希保留 1 份副本后清理其余重复下载包。
3. **防幻觉护栏**：
   - 任何涉及删改/外迁的 AI 决策，必须先调用 `janitor_ai_verify_actions` 校验物理存在性与危险等级。
   - 去重支持先通过 `janitor_find_duplicates` 持久化快照到 `state/last-dupes.json`，再由 `janitor_clean_by_hashes` 按 16 位/32 位哈希前缀精准清理；NTFS 真硬链接（同 `dev:ino`）自动识别为 0 浪费并禁止重复扣减。
   - 卸载建议必须调用 `janitor_analyze_unused_apps`，显卡驱动、VC++、.NET、CUDA、系统运行库严格豁免，`janitor_launch_uninstaller` 仅在 `confirm_execute=true` 时拉起官方卸载器。

---

## 全部 20 个 MCP 工具清单

| 分类 | 工具名 | 用途 |
|---|---|---|
| 盘符与视觉扫描 | `janitor_status` | 查看盘符空间、本地智能体配置与查重快照摘要 |
| | `janitor_scan_visual` | WinDirStat 15 色扩展名分析、Top 文件与递归 `DirNode` 树状焦点报告 |
| | `janitor_export_treemap` | 生成交互式 Cushion Treemap HTML 可视化报告 |
| | `janitor_search_files` | 实时树状目录通配符 / 正则表达式文件检索 |
| 重复文件与去重 | `janitor_find_duplicates` | 四级渐进哈希查重 + `dev:ino` 真硬链接免疫 + 自动持久化快照 |
| | `janitor_clean_by_hashes` | 按 16/32 位哈希前缀直清副本，支持 `mode="recycle"` 或 `"hardlink"` |
| | `janitor_safe_dedupe` | 按路径列表安全移入回收站（自动受代码隔离与单批熔断限制） |
| 应用与整理 | `janitor_analyze_unused_apps` | 结合注册表、`UserAssist` 运行记录与 `AppData` 活跃时间评估闲置软件 |
| | `janitor_launch_uninstaller` | 经显式确认后拉起官方卸载程序（禁区驱动强制拒绝） |
| | `janitor_move_or_organize` | WinDirStat 整理/归类移动（支持跨盘安全迁移并可选 `create_junction`） |
| | `janitor_compress_ntfs` | NTFS WOF 无损压缩 (`compact.exe /EXE:XPRESS8K` / `LZX`) |
| 三级清理引擎 | `janitor_analyze_candidates` | 扫描 L1 / L2 / L3 全部规则候选并附带体积汇总 |
| | `janitor_clean_l1` | 清理认证 L1 低风险缓存（支持规则过滤与 `dry_run`） |
| | `janitor_clean_l2_confirmed` | 在用户确认下清理指定 L2 项（如清空回收站、清理 `Package Cache` 等） |
| | `janitor_run_elevated` | 生成/触发 `scripts/elevated-clean.ps1` 提权清理报告 |
| 本地智能体协同 | `janitor_infer_file_purpose` | 多维度推断文件/目录用途及删除影响（附带 Mermaid 影响图） |
| | `janitor_configure_local_agent` | 配置本地智能体活跃盘符、阈值与规则启停 |
| | `janitor_invoke_local_agent` | 调度本地智能体执行认证 L1 清理或安全修剪 |
| | `janitor_clean_empty_folders` | 自底向上安全清理空文件夹（保留 `.gitkeep`，跳过 Junction） |
| | `janitor_ai_verify_actions` | 防幻觉预检：验证文件路径存在性、保护策略与物理体积 |
