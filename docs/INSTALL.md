# Aila Studio 0.3.2 安装与使用

## 安装包与便携包

- 安装包：`AilaStudio-0.3.2-win-x64-setup.exe`，Windows x64（未代码签名）。安装向导可自选目录，默认无需管理员权限。
- 便携包：`AilaStudio-0.3.2-win-x64-portable.zip`，解压到新的可写目录，运行 `AilaStudio.exe`。
- 两个包包含新原生壳、WebView2 DLL、便携 Python、`web/`、`server/`、`docs/`、`licenses/`、`VERSION`、`manifest.json` 与 `engine.example.json`。不包含推理引擎、模型权重、Git、WebView2 Runtime 或 VC++ 运行库。

## 启动、引擎与数据

1. 运行 `AilaStudio.exe`。壳在回环端口启动自有后端并等待其就绪，再在 WebView2 中显示界面；启动时显示浅色品牌画面。单实例；重复启动不会创建第二份壳。
2. `engine.example.json` 是外接模式示例。复制为 `engine.json` 设置 `managed:false` 与实际上游地址，或通过环境设置 `AILI_ENGINE_URL` / `AILI_ENGINE_PORT`。外接进程由用户自己的引擎管理；界面显示上游真实模型与就绪状态。加载/卸载只对受管引擎可用，外接模式下的请求由后端返回 409，不伪装成功。
3. 受管模式可选：`managed:true`，配置 `managed_engine_exe`、`model_dir`、`dflash_model_dir`，前提是本机另行安装兼容 Aila 上游。默认聊天参数里的 CPU 线程/上下文只写入本机设置供受管启动使用；本版本的重做没有对真实 GPU 引擎热加载验收。
4. 数据在 `AILI_SERVER_DATA` 或在交付副本的 `data/`、`logs/`。备份包含 SQLite、settings、update.json 和下载目录；不要把只读介质当数据目录。
5. 正常关闭主窗口到托盘；从托盘退出时清理本进程启动的后端/子进程。直接结束任务管理器或只关闭窗口不等同于托盘退出。

## 界面与能力

- **Shell / Chat**：钴蓝标题栏、4 个紧凑页签与原创几何 A 标；聊天保留 238px 列表、纯白空态无 hero/卡通角色、960px 居中 composer；真实流式、停止保留 partial、历史、模型选择、两行 Split Left/Right 菜单、紧凑 Integrations 入口与 Attach 自定义提示；Ctrl+R 重新生成仅在设置开启时可用。有内容的回答显示真实模型标签、可展开的思考计时、由实际 usage/耗时派生的吞吐与用量、终态原因和分支/复制/编辑/删除四枚操作。
- **Model Parameters**：右侧 280px 独立滚动面板，预设菜单、系统提示、Reasoning、温度/采样/结构化输出/投机解码等；Save 写本地预设并同步本地服务设置。发送时只转发采样字段（temperature、top_p、top_k、max_tokens、presence_penalty、frequency_penalty、repetition_penalty、min_p、stop、enable_thinking、max_thinking_tokens、reasoning_effort）；结构化输出以系统提示约束并在本地校验，投机解码只展示引擎草稿模型；上下文/CPU 只在本机保存，受管引擎下次启动时消费。不支持的后端能力显示不可用或未配置，不显示假值。
- **Server / Library**：服务页有 Developer 导航、方法徽章、真实运行状态、地址复制、模型/日志与 MCP JSON 编辑器；模型库只有 My Models 单栏，扫描本地实际权重并显示真实计数和路径。
- **Discover / Downloads**：三列模型搜索，读取真实公共元数据、筛选/排序、GGUF 量化选项与安全排版后的 README。下载弹层显示真实后台任务；支持暂停/续传/取消/重试/历史。真实下载遵守系统代理，网络/授权错误原样可见。
- **Settings**：打开是轻遮罩白卡片，含 General、Appearance、Developer、Chat、Model Defaults、Integrations、Runtime、Hardware、About。主题/视图/若干开关、模型库完整文件名显示、聊天侧栏排序均有真实行为并持久化；标“待接入”的 TTL、日志级别、扩展频道、AI 自动命名、图片输入消费者等仅保存偏好，不是已接通后端。
- **MCP / Integrations**：`mcp.json` 可以真实读取、校验、保存到数据目录并在重开后读回；MCP 运行时不随本版本启用，允许列表是共享的本地偏好，不代表工具可以执行。
- **更新**：在系统已安装 Git 的前提下，配置 GitHub 仓库/分支/独立源码副本后检查与拉取；不会将“待配置”伪装成更新通知，也不自动部署当前安装。

## 验证口径

最终对照截图、真实聊天/停止/温度参数上游 payload、设置持久化、MCP 磁盘读写、真实公网 Hugging Face 搜索与小文件下载、下载后端 fixture（续传、暂停、取消、原子发布、重启持久化）及原生圆角/清理证据见 `docs/VALIDATION.md`。上游聊天与原生视觉仍未做的部分在文中明确列出。

模型选择器按真实加载状态显示模型列表与加载进度动效（就绪状态不显示 `Currently Loaded` 分组）；高级加载表单按参考提供可编辑控件并按模型保存到本机加载配置。受管引擎下次启动时只消费上下文长度与 CPU 线程（非默认值时以 `--context`/`--cpu-threads` 传入）；外接引擎不消费这两项，其余字段不宣称运行时生效。
