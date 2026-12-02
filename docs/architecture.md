# disk-janitor 架构设计与升级规划

本项目借鉴并完整复刻了 [windirstat/windirstat](https://github.com/windirstat/windirstat) 的核心磁盘扫描与可视化算法，并在此基础上针对 AI Agent 防幻觉治理、多源软件闲置评估、哈希精准去重与 NTFS Junction 无损迁移进行工程化增强。

---

## 一、 核心架构组件

1. **WinDirStat 算法对标与视觉分析层**（`src/scan.ts`, `src/extension-analyzer.ts`, `src/util.ts`）：
   - 统一封装 `normWinPath` / `toLong` 处理 Windows 长路径、正斜杠与卷根目录；
   - 修复 Windows `statfsSync` 带 `\\?\` 返回 `0 B` 的问题，直接读取 `<Drive>:\` 获取卷可用容量；
   - 构建真实递归 `DirNode` 多层目录树与后序体积汇总（含 `largestDirectFiles`），输出 ASCII 缩进树状图与 Mermaid 枝干热点图；
   - 基于 WinDirStat 官方 `DefaultCushionColors` 15 色调色板渲染独立交互式 Cushion Treemap HTML；
   - 支持基于 `dev:ino`（FileId）联合主键的 NTFS 硬链接物理空间去伪校正；
   - 提供通配符 / 正则表达式树状检索（`searchTree`）。

2. **四级渐进哈希查重与去重引擎**（`src/dupes.ts`, `src/clean.ts`）：
   - 采用四阶段渐进过滤：`文件大小分桶` $\to$ `4 KiB 头部哈希` $\to$ `1 MiB 哈希` $\to$ `SHA-512`（截 16 字节 32 hex 字符，Worker 线程池并发）；
   - 自动识别同盘共享同一 `dev:ino` 的纯 NTFS 硬链接组（计 `waste = 0`，避免误报）；
   - 支持查重快照持久化（`state/last-dupes.json`）与 **8~32 位哈希前缀直接清理**（`clean-hash` / `janitor_clean_by_hashes`），同时提供 **同盘原子硬链接合并**（`hardlinkMergeDupes`：临时备份 $\to$ `linkSync` $\to$ 校验后移除冗余副本）；
   - `Downloads` 允许按严格哈希保留主本后去重，同时对系统目录、桌面 `.lnk`、`Documents`、跨代码工程依赖（`node_modules` / `.venv`）实行强制隔离防护（`GUARD`）。

3. **基于多源遥测的应用闲置卸载评估**（`src/app-usage.ts`）：
   - 聚合 Windows `Uninstall` 注册表、`HKCU\...\Explorer\UserAssist`（ROT13 解码运行记录与 `FILETIME`）、活跃进程列表与 `AppData` 最近写入时间；
   - 将应用划分为 `PROTECTED`（显卡/芯片组驱动、VC++、.NET、CUDA 等核心运行库强制豁免）、`RECOMMEND_UNINSTALL`（>60 天未用大应用）、`IDLE_REVIEW`（30~60 天低频）与 `ACTIVE_KEEP`；
   - 严禁静默删目录，仅支持经用户显式确认后拉起官方卸载器（`janitor_launch_uninstaller`）。

4. **整理移动、WOF 压缩与 Junction 安全外迁框架**（`src/clean.ts`, `scripts/migrate-heavy-dirs.ts`）：
   - 实现 `moveAndOrganizeItems`（同盘原子移动 / 跨盘复制 + 哈希核验）与 `compressWithWof`（Windows `compact.exe` `XPRESS8K` / `LZX` 无损透明压缩）；
   - 提供先沙箱测试、再实机迁移的 NTFS Junction 事务流：`robocopy` 全量校验复制 $\to$ 字节与文件数核对 $\to$ 原目录重命名备份 $\to$ 创建 `mklink /J` Junction $\to$ 软件烟雾测试（任意步失败立即自动回滚）。

5. **20 工具 MCP 服务与自动化调度防护**（`src/janitor-mcp.ts`, `scripts/janitor-clean.py`, `scripts/janitor-dupes.py`）：
   - 原生 stdio JSON-RPC 2.0 服务提供 20 个 MCP 工具（扫描、Treemap 导出、搜索、查重、哈希直清、硬链接合并、应用分析、官方卸载、整理移动、WOF 压缩、三级规则清理、本地智能体配置与防幻觉预检 `janitor_ai_verify_actions`）；
   - 自动化定时脚本内置 `08:00-22:00` 白天禁用锁，并通过 Win32 `SHQueryUserNotificationState` 在全屏游戏运行期间自动跳过，避免抢占 I/O。
