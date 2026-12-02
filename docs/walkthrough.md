# `disk-janitor` 功能升级与 12 阶段沙箱验证记录

## 一、 核心重构与算法对标要点

- **路径与容量兼容**：引入 `normWinPath`、`JANITOR_HOME` 与 `STATE_DIR` 统一定位，解决 `\\?\C:\` 调用 `statfsSync` 返回 `0 B` 以及正斜杠根路径 `D:/` 触发 `EISDIR: lstat 'D:'` 的异常。
- **树状热点与 Cushion Treemap**：补全递归 `DirNode` 目录树与 ASCII + Mermaid 树状热点报告（`formatFocusTreeReport`），实现可交互 Cushion Treemap HTML 导出（`generateTreemapHtml`），并修复空扩展名列表时的 Mermaid `xychart-beta` 语法边界问题。
- **硬链接防误报与短哈希直清**：以 `dev:ino` 联合主键区分真实硬链接共享与冗余副本；支持 8~32 位哈希前缀直清（回收站 / 同盘硬链接合并双模式）并持久化快照至 `state/last-dupes.json`。
- **三层安全隔离与防幻觉门禁**：放行 `Downloads` 经哈希校验的副本清理，严格保护 `Desktop`（`.lnk`）、`Documents`、`GameVideos`、Windows 系统路径及跨代码项目 `node_modules`/`.venv` 依赖隔离区。
- **应用闲置与 Junction 外迁先测**：实机验证 `Uninstall` + `UserAssist` ROT13 无管理员可读性；通过 `migrateWithJunction`（复制 $\to$ 校验 $\to$ `mklink /J` $\to$ 烟雾测试 $\to$ 失败回滚）保障重目录安全迁移。

## 二、 12 阶段端到端沙箱验证矩阵

运行 `npm test`（`node --experimental-strip-types tests/sandbox-test.ts`）完整验证以下场景：
1. 卷容量读取与多级 `DirNode` 树状结构汇总；
2. 全类型文件多维度 AI 推断及桌面/文档/`Downloads` 安全策略边界；
3. 四级渐进查重 + 16 位短哈希直清 + 跨工程 `node_modules` 零破坏（实跑沙箱 Node 工程单元测试通过）；
4. 自底向上空文件夹修剪（`.gitkeep` 保留、Junction 防追入）与防幻觉预检拦截；
5. Cushion Treemap HTML 生成与目录聚焦断言；
6. NTFS 真硬链接防误报（`waste === 0`）与同盘原子硬链接合并；
7. MCP stdio JSON-RPC 20 工具全链路闭环测试；
8. NTFS WOF `XPRESS8K` 无损压缩与整理移动；
9. 真实 Windows NTFS Junction 外迁 + 软件烟雾测试 + 失败自动回滚验证；
10. 应用使用时间评估与核心驱动/运行库 `PROTECTED` 强制豁免测试。
