# disk-janitor — WinDirStat 核心算法全功能替代与智能清理 MCP 系统

基于 `E:\AgentProjects\windirstat-source` C++ 核心源码架构 1:1 复刻并超越扩展：完整覆盖递归目录树状视图 (`DirNode`)、15 色 `DefaultCushionColors` 视觉分布与交互式 **Cushion Treemap HTML**、最大文件 Top-N、四级渐进哈希查重（含 NTFS `dev:ino` 硬链接防误报 + 16/32 位哈希直清）、同盘硬链接合并、WOF NTFS 无损压缩、WinDirStat 整理归类移动、NTFS Junction 无损外迁先测框架、以及基于 Windows `UserAssist` + 注册表的应用闲置卸载评估。

纯原生 TypeScript（Node ≥24 原生直接运行，零额外 npm 运行时依赖）。

---

## 🌟 核心能力升级 (v2.5)

1. **WinDirStat 视觉、树状焦点与 Cushion Treemap**：
   - 修复原生 `\\?\` 卷容量读取为 `0 B` 的问题，精确统计物理大小、硬链接校正空间与可用容量；
   - 新增多层 `DirNode` 树状热点聚焦报告 (`state/last-scan.md`) 与可悬浮交互式 **Cushion Treemap (`treemap-C.html`)**；
   - 新增通配符 / 正则表达式树状搜索 (`search`)。
2. **四级渐进哈希查重与“按哈希直接清理”**：
   - 尺寸分桶 $\to$ 4KiB 头部 $\to$ 1MiB 块 $\to$ SHA-512 截断 16 字节（32 位 hex，支持 8~32 位前缀）；
   - `dev:ino` 硬链接真伪识别（同一物理 inode 计为 0 浪费），支持 **`hardlink` 同盘原子硬链接合并**与 **`clean-hash` 短哈希直清**；
   - `Downloads` 重复安装包已解除死锁，代码项目 `node_modules`/`.venv` 依赖仍严格隔离。
3. **重目录“先测后迁、失败回滚”外迁框架 (`scripts/migrate-heavy-dirs.ts`)**：
   - 执行链：目标盘空间预检 $\to$ `robocopy` 全量校验拷贝 $\to$ 字节与文件数比对 $\to$ 原目录重命名备份 $\to$ `mklink /J` NTFS Junction 挂载 $\to$ 运行应用程序烟雾测试；任意环节失败立即秒级回滚。
4. **应用使用时间分析与安全卸载建议 (`src/app-usage.ts`)**：
   - 聚合 Windows `Uninstall` 注册表、`UserAssist` ROT13 运行轨迹与 `AppData` 修改时间；
   - 硬件驱动 / VC++ / .NET / CUDA 运行库严格标记为 `PROTECTED` 禁止推荐卸载。
5. **夜间自动清理 & 全屏游戏避让**：
   - `scripts/janitor-clean.py` 与 `scripts/janitor-dupes.py` 强制 `08:00-22:00` 禁止自动执行，并通过 Win32 `SHQueryUserNotificationState` 在游戏全屏模式时自动跳过。

---

## 🛠️ CLI 命令速览

```powershell
# 查看各盘剩余空间
node src/index.ts status

# WinDirStat 扫描 + 树状热点报告 + 生成 Cushion Treemap HTML
node src/index.ts scan --drives C --treemap

# 跨盘重复文件扫描并持久化快照 (支持 --min-mb)
node src/index.ts dupes --roots "%USERPROFILE%\Downloads,D:\,E:\,F:\" --min-mb 20

# 按哈希前缀直接清理重复副本（或 --hardlink 执行同盘硬链接合并）
node src/index.ts clean-hash --hashes <16位或32位前缀> --yes

# 应用闲置分析与安全卸载建议
node src/index.ts apps --min-mb 50

# 文件检索 / 整理移动 / WOF 无损压缩
node src/index.ts search --drives C --pattern "*.log" --min-mb 20
node src/index.ts move --sources <路径1,路径2> --dest <目标目录> --yes
node src/index.ts compress --target <目录或文件> --alg XPRESS8K

# L1 安全缓存清理 / 仅清游戏着色器缓存 / 清空 C 盘回收站
node src/index.ts clean --drives C --yes
node src/index.ts clean --drives C --rules game-shader-cache --yes
node src/index.ts clean --recycle-bin --drives C --yes
```

---

## 🔌 MCP Server (20 工具)

可在 `~/.claude.json`（Claude Code / Antigravity）与 `~/.codex/config.toml`（Codex）中注册 `disk-janitor`（`node <repo>/src/janitor-mcp.ts`）：
- **扫描与视图**：`janitor_status`、`janitor_scan_visual`、`janitor_export_treemap`、`janitor_search_files`
- **去重与硬链接**：`janitor_find_duplicates`、`janitor_clean_by_hashes`、`janitor_safe_dedupe`
- **应用分析与空间治理**：`janitor_analyze_unused_apps`、`janitor_launch_uninstaller`、`janitor_move_or_organize`、`janitor_compress_ntfs`
- **规则清理与提权**：`janitor_analyze_candidates`、`janitor_clean_l1`、`janitor_clean_l2_confirmed`、`janitor_run_elevated`
- **智能体协同与防护**：`janitor_infer_file_purpose`、`janitor_configure_local_agent`、`janitor_invoke_local_agent`、`janitor_clean_empty_folders`、`janitor_ai_verify_actions`

---

## 🧪 12 阶段沙箱自动化测试

```powershell
npm test
```

12 阶段全量验证：卷容量与嵌套 `DirNode` 树状结构、Cushion Treemap HTML、全类型 AI 推断与 `GUARD` 边界、16 位短哈希直清、代码项目依赖跨工程零误删、`.gitkeep` 与防幻觉拦截、NTFS 真硬链接免疫 + 同盘硬链接合并、MCP stdio JSON-RPC 20 工具全链路闭环、WOF 无损压缩与整理移动、真实 NTFS Junction 外迁 + 烟雾测试 + 失败自动回滚、以及应用闲置卸载安全豁免测试。
