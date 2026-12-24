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
- 本地保存不等于引擎生效：加载弹层中的上下文长度与 CPU 线程写入本机设置，受管引擎只在下次启动时消费（非默认值时以 `--context`/`--cpu-threads` 传入），外接引擎不消费；上下文长度还用于前端历史截断。GPU 卸载、批处理、并发、KV、mmap、Reasoning Budget、On-Demand 等高级项只按模型保存在本机加载配置。聊天请求转发采样字段；结构化输出是系统提示加本地校验；投机解码只展示引擎草稿模型。
- 聊天已用真实回环测试替身验证流式发送、停止保留 partial，以及温度参数确实进入上游请求。替身不是大模型推理；真实 GPU/受管引擎加载和显存估计未在本次重做中验收。
- Discover 使用 Hugging Face 公共元数据与 README；文件下载是真实后台队列，支持进度、暂停/续传、取消、失败重试、原子发布及持久化。仅允许白名单 Hugging Face 域名，遵守 Windows/环境代理配置；受门控仓库需登录，不在本次下载器支持范围。
- Settings 中带“待接入”徽标的项目是诚实的偏好占位。“我的模型”完整权重文件名展示（卡片及模型信息 File 字段）与聊天侧栏按创建时间、更新时间或标题双向排序已真实接通并持久化。MCP JSON 可真实编辑保存，但本版本没有启动 MCP 工具运行时，Integrations 的允许列表不等于工具已能执行。
- 更新器工作于独立源码副本，不部署当前安装、不自动重启。LM Link 参考实现已移出产品并归档，前端不再注册该路由或设置页。品牌和图标为 Aila Studio 自有几何标识。
- 原生窗口保留 Windows 11 DWM 圆角。DWM、单实例、关闭清理自有后端已验证；真实托盘点击/双击恢复和托盘退出菜单受桌面授权限制未实测。

详见 [0.3.2 发布说明](docs/RELEASE-NOTES-0.3.2.md)、[安装与使用](docs/INSTALL.md)、[验证记录](docs/VALIDATION.md) 和 [后端 API](server/API.md)。
