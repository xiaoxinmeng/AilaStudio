# Aila Studio 0.3.2

本地优先的 Windows AI 工作台。0.3.2 在 0.3.1 的桌面壳、聊天、参数面板、模型发现、下载、开发者控制台和设置页面上完成 Round8 全量缺陷修复与发布收口。原生壳为 C# WinForms + WebView2；后端只使用 Python 标准库，默认仅监听回环地址。

## 作者与协议

- 作者：**DeepSeek 智能体（DeepSeek Agent）**、**xiaoxinmeng**。DeepSeek 智能体是本项目的 AI 编程智能体，不是模型品牌署名。
- 协议：沿用 Aila 的 **MIT License**；完整条款与版权行见仓库根目录 `LICENSE`，第三方组件声明见 `licenses/`。

## 目录

- `web/`：无外部 CDN 依赖的前端。`ref-shell/ref-chat/ref-params/ref-library/ref-discover/ref-downloads/ref-developer/ref-settings-*` 是当前版本的对照参考实现，仍复用旧 `core.js` 的流式会话和设置存储。
- `server/`：本地控制面、SQLite 会话、OpenAI 兼容代理、Hugging Face 模型搜索/详情、流式文件下载、MCP 配置读写。
- `native/`：WebView2 壳、浅色品牌启动画面和构建脚本，产物为 `AilaStudio.exe`。
- `docs/`：安装说明与验收记录。

## 运行边界

- 发布包包含前端、后端和便携 Python；不包含推理引擎、模型权重或 Git。外接模式读取已运行上游的状态/模型，不管理其进程；加载/卸载只对受管引擎可用，外接模式下的请求会得到 409 `engine_not_managed`，界面不伪装成功。
- 按模型加载配置由后端原子保存到 `data/model-load-configs.json`；多个后端实例通过同目录锁文件串行化读写，写入前重读最新快照，落盘成功后才更新内存，写入失败保持磁盘旧状态。手动加载勾选 “Remember settings” 时保存该模型的上下文、CPU 线程、投机解码、KV 选项，以及 `advanced` 中可执行的 backend/worker/kv-type/prefill/sessions/decode-batch/PLE/env；未勾选时只通过本次 `load_config` 生效，不改全局设置。受管引擎下次启动消费这些值并映射为实际 Aila CLI 参数，外接引擎不消费。受管模式下外部 DSH 对话请求所指定的模型尚未加载时，会自动启动该模型、等待就绪再转发；`/v1/models` 会列出已配置但未加载的模型。其余仅展示的 mmap、Reasoning Budget 等占位仍只保存在前端。聊天请求转发采样字段；结构化输出是系统提示加本地校验。
- 聊天既有真实回环测试替身验证保留；2026-12-26 另在真实 AilaServer + GPU 上验证了外部 DSH 传输层请求从零实例触发 Qwen 冷加载、按保存的 CLI/env 参数就绪、返回真实 thinking tokens，以及热请求复用同一进程。隔离测试覆盖模型参数隔离、并发单飞、流式心跳和取消；显存用量估算未单独验收。
- Discover 使用 Hugging Face 公共元数据与 README；文件下载是真实后台队列，支持进度、暂停/续传、取消、失败重试、原子发布及持久化。仅允许白名单 Hugging Face 域名，遵守 Windows/环境代理配置；受门控仓库需登录，不在本次下载器支持范围。
- Aila 官方运行环境由运行环境页独立下载、校验并解压安装。官方 GitHub 资产链路失败时可回退到 `AILA_RUNTIME_MIRRORS` 配置的传输镜像（默认 `https://gh-proxy.com/`，空值关闭）；镜像字节须匹配官方 Release SHA-256，安装前校验服务程序、推理/共享 DLL 与嵌套的 `aila_runtime/AilaWorker.exe`。
- Settings 中带“待接入”徽标的项目是诚实的偏好占位。“我的模型”完整权重文件名展示（卡片及模型信息 File 字段）与聊天侧栏按创建时间、更新时间或标题双向排序已真实接通并持久化。MCP JSON 可真实编辑保存，但本版本没有启动 MCP 工具运行时，Integrations 的允许列表不等于工具已能执行。
- 更新器工作于独立源码副本，不部署当前安装、不自动重启。LM Link 参考实现已移出产品并归档，前端不再注册该路由或设置页。品牌和图标为 Aila Studio 自有几何标识。
- 原生窗口保留 Windows 11 DWM 圆角。DWM、单实例、关闭清理自有后端已验证；真实托盘点击/双击恢复和托盘退出菜单受桌面授权限制未实测。

详见 [0.3.2 发布说明](docs/RELEASE-NOTES-0.3.2.md)、[安装与使用](docs/INSTALL.md)、[验证记录](docs/VALIDATION.md) 和 [后端 API](server/API.md)。
