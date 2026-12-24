# Aila Studio 0.3.2 发布说明

0.3.2 是 Windows x64 本地工作台维护版本，在 0.3.1 的桌面壳与功能布局上完成 Round8 实施：修复后端、共享前端、聊天事务、下载队列、设置及原生壳的审计问题，并把发布物收口为可安装、可携行、可验证的 GitHub Release 资产。

## 发布资产

- `AilaStudio-0.3.2-win-x64-setup.exe`：Inno Setup 安装包，默认安装到当前用户目录，可选安装路径，含卸载器。
- `AilaStudio-0.3.2-win-x64-portable.zip`：解压到新的可写目录后运行 `AilaStudio.exe`。
- `AilaStudio-0.3.2-source.zip` / `.tar.gz`：对应 `v0.3.2` 标签的源码归档。
- `SHA256SUMS-0.3.2.txt` 与 `release-manifest-0.3.2.json`：资产哈希、大小、载荷文件哈希。

精确字节数与 SHA-256 由 GitHub Release 正文和校验文件给出。本版未代码签名。

## 作者与协议

- 作者：DeepSeek 智能体（DeepSeek Agent）与 xiaoxinmeng。
- 协议：沿用 Aila 的 MIT License；第三方组件保留各自声明。

## 主要实施

### 核心会话与数据安全

- SQLite 每次连接启用外键与 busy timeout，删除会话由级联清理消息；会话创建改为原子 upsert，退出路径清理自有子进程。
- 草稿与未发送附件按会话持久隔离；生成期间的新输入不被旧终态清空；消息编辑统一为事务，保留附件并支持取消、失败回滚。
- 部分回复与错误同时保留；上下文超限策略、取消后本地及时 abort、删除与后继 generation 的身份隔离。
- localStorage 写失败、配额超限与发送回滚有持续可见告警；输入防抖落盘，预设导入先校验结构并归一数值。

### 网络、模型与下载

- API 调用具备默认超时、取消组合与清理；引擎/模型清单用递增 token 对账，避免迟到响应回退，并统一管理已加载模型判定。
- 下载完成历史与续传进度正确恢复；校验 ETag/Last-Modified、Range/If-Range、206 区间与总长度；发布/取消临界区一致，保存错误可见。
- 分片 GGUF 正确识别分组；单文件下载协议下禁用整组提交并显示原因，避免仅取首片。
- 更新器处理非对象配置与本地领先/落后/分叉状态；设置页与浮层共用单飞更新服务；关于页区分查询错误与未配置。

### 界面、可访问性与原生壳

- API 超时与坏状态容错、modal 关闭结算/焦点圈/背景 inert、Markdown URL 保持、复制失败真实提示、BootGuard 启动失败兜底。
- 参数归属与范围统一、同步校验、频率控件、库搜索定时器生命周期、模型检查器事实与可访问原生按钮。
- Discover/Downloads 异步竞态、硬件重试、稳定焦点、离线旧快照提示与恢复、真实 ETA；窄屏筛选工具条可见可操作。
- Developer MCP 草稿冲突保护与有序保存、日志暂停/恢复、精准重绘、安全 curl/文档示例、Server toggle 轮询竞态与死样式清理。
- 原生壳 URL 优先级、令牌只注入可信顶层文档且退出 argv/日志、异步启动超时、终态识别、来源校验、Splash 释放；LM Link 保持归档。

## 安装与数据

- 系统：Windows 10/11 x64；需本机已有 Microsoft Edge WebView2 Runtime。发布包携带 WebView2 SDK DLL 与 CPython 3.12.14 便携运行时。
- 安装包默认 `%LOCALAPPDATA%\Programs\Aila Studio`，默认最低权限；桌面快捷方式为可选任务。
- 数据与日志位于程序目录下 `data/`、`logs/`。升级覆盖程序文件时默认保留用户数据；卸载默认保留，只有勾选选项或显式 `/deleteuserdata` 才清理。
- 两个二进制包包含新原生壳、WebView2 DLL、便携 Python、`web/`、`server/`、`docs/`、`licenses/`、`VERSION`、`manifest.json`、`engine.example.json`、`LICENSE`。不包含推理引擎、模型权重、Git、WebView2 Runtime 或 VC++ 运行库。

## 验证与边界

- 源码/静态、隔离功能回归、真实 Edge UI、原生重建、安装包隔离安装与便携包逐文件对照的结果记录在 `docs/RELEASE-VALIDATION-0.3.2.md` 与 GitHub Release 的逐文件清单中。
- 模型保护已真实接入加载入口。GPU/KV 高级启动参数与栅格图片缩放缺少已证外部契约/输入链路，对应控件保持禁用并标注待接入；原始“待接入”扩展偏好仍属于后续路线。
- MCP JSON 可读写，MCP 工具运行时未随本版启用；更新器只拉取独立源码副本，不部署当前安装或自动重启。
- 受管引擎只传递已证 `--context`、`--cpu-threads`，外接引擎由用户管理进程。
- 未签名构建在首次下载或运行时可能触发 Windows 信任提示。

## 从 0.3.1 升级

原有会话、设置、MCP 配置、模型下载队列与日志保存在原数据目录。安装新版本到原目录或解压便携包并迁入原 `data/`、`logs/` 后启动；继续保留真实引擎与模型的独立安装。
