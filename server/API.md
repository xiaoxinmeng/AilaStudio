# Aila Studio 本地后端 API（0.1.1）

默认端口 `8134`，原生壳会为自有关联后端选择回环端口；上游默认 `http://127.0.0.1:8123`。数据位于 `AILI_SERVER_DATA` 或程序目录 `data/`。写接口校验本机来源并受 WebView 启动关联保护；完整字段约束以 `server/server.py` 为准。

## 身份、设置与生命周期

- `GET /api/health`、`GET /api/version` → 名称 `Aila Studio`、版本 `0.1.1` 与运行信息。
- `GET /api/engine/status`、`GET /api/system`、`GET /api/server/logs?after=N` → 上游/资源/日志；外接进程只读查询，不接管、终止或伪造加载。`POST /api/engine/start|stop|wait` 仅在受管模式可用，否则 409。受管快照带单调 `revision`，实例带 `generation`、`state`、`stop_kind` 与 `progress`（`measured` / `stages` / `unknown`；未知不伪造百分比）。`stop` 先把目标原子标为 `stopping` 并返回 202/新 revision，再在后台确认自有进程树退出及端口关闭；同一代次重复 stop 幂等。`wait` 到观察时限返回 504 但不改写仍在加载的实例。`stopping` 中或仍有资源的失败实例拒绝 start（409 `engine_stopping` / `engine_cleanup_required`）。
- `GET /api/settings`、`PUT /api/settings` → 模型与采样默认值及本机偏好；无效值 400。JIT 空闲策略为 `jit_auto_unload`（布尔，默认 `true`）与 `jit_idle_ttl_seconds`（整数秒，60–86400，默认 `3600`）；TTL 单位是秒，界面以分钟编辑并换算。两项原子落盘，运行时按最新值生效。
- `GET /api/model-load-configs` → 已保存的按模型加载配置；`GET|PUT|DELETE /api/model-load-configs/<model_id>` → 读取（无保存项时标明 `global-fallback`）、合并校验并原子保存、删除。配置键包括 `context_length`、`cpu_threads`、`speculative_mode`、`mtp_max_context`、`dflash2_quant`、`dflash2_gpu_codebooks`、`kv_cache_gpu` 和可选 `advanced`（`backend`、`worker`、`kv_type`、`prefill_chunk_size`、`sessions`、`decode_batch_size`、`ple_host_ram`、`env`）。`POST /api/engine/start` 可附 `load_config` 作为本次启动的覆盖快照，不落盘。多个后端共享同一配置文件时，读写通过数据目录中的 `.lock` 侧车文件串行化；每次写入从磁盘最新快照合并，落盘成功后才更新内存，失败时保留磁盘旧状态。
- **按需加载与空闲卸载**：受管模式下外部 `POST /v1/chat/completions`（或 `/api/chat/completions`）请求的模型尚未加载时，代理先启动该模型，等待原生健康就绪，再转发原始请求。启动读取该模型保存的配置；流式请求立即返回 SSE 响应头并用标准注释心跳维持连接，就绪前不产生模型 token；并发冷请求共用同一实例，不串用其他模型配置。只有此路径新建的实例标记 `load_origin:"jit"`，显式 `/api/engine/start` 标记 `load_origin:"manual"`；JIT 请求复用已就绪的手动实例不会改变其来源。`GET /v1/models` 也列出已保存但尚未加载的本机模型，带 `loaded:false`。
- **JIT 空闲 TTL**：`GET /api/engine/status` 的受管快照含 `jit:{auto_unload,idle_ttl_seconds}`（关闭时秒数为 `null`），每实例含 `load_origin`、`active_requests` 与有效 `idle_ttl_seconds`。请求从准入到最终响应块全程持有租约；并发活跃请求数为零、实例确实 `ready` 后，才从最后活动时刻起计算空闲时间。生成、流式传输、取消或客户端断开均不会让活跃请求被卸载。默认开启，空闲达到 3600 秒后后台清理按正式 stop 流程卸载，`stop_kind:"idle_ttl"`；关闭后保留当前模型，重新开启时按最新 TTL 判断。手动实例及仍为 loading/stopping 的实例不受淘汰；它与 LM Studio 在加载另一 JIT 模型前驱逐旧 JIT 模型的 Auto-Evict 预加载行为不同，本后端允许多个 JIT 实例各自驻留到 TTL。
- “Remember settings”在手动加载面板勾选时保存该模型配置；不勾选则经 `load_config` 一次性覆盖，不改后端全局设置或其他模型回退值。
- `POST /api/server/toggle`，`{enabled:boolean}` → 禁用后 `/v1/` 与对话端点返回 503，重新开启恢复。
- `POST /api/shutdown` → 请求关闭自有后端。

## 对话与 OpenAI 兼容桥

- `POST /api/chat/completions` 或 `/v1/chat/completions`；消息、模型和采样参数校验后转发到配置的上游，`stream:true` 以 SSE 返回。温度、top_p、top_k、惩罚等参数在基准测试中实际出现在上游 JSON 请求中。流式请求可选传 `stream_options:{"include_usage":true}`（仅允许该布尔键），上游支持时最后的用量块会随终态 `usage` 返回并写入会话消息；不支持该扩展的上游按既有可选参数降级流程重试，不伪造用量。
- `GET /v1/models`、`/api/models` → 上游模型清单；原前端会话/历史接口在 `server.py` 提供。
- 流式增量映射为 `data: {choices:[{delta:{content}|{reasoning_content},finish_reason}]}`，最终 `[DONE]`；上游 HTTP 失败或中途断流以错误终态返回，不伪装为完整答案。
- `POST /api/chat/cancel` 或 `{request_id}` → 取消当前生成；前端保留已收到内容并标记 cancelled。

## 模型库、发现与下载

- `GET /api/library` → 扫描配置的模型目录、草稿和下载目录；不把外接上游的模型伪造成本地权重。
- `GET /api/discover/search?...`、`GET /api/discover/model?...` → Hugging Face 公共搜索、文件列表、README 与元数据。只读取公开信息；受门控仓库返回错误/标记。
- `GET /api/downloads`（及 `GET /api/downloads/config`）→ `{ok,tasks,active_count,completed_count,download_dir,...,last_error}`；`POST /api/downloads`，`{repo,file,revision:"main"}` → 入队并返回 201。仅允许 `HF_HOSTS` 白名单主机及通过检查的重定向，目标路径限制在下载目录内。`last_error` 非空时表示持久化失败、状态文件损坏或删除失败等告警，下一次成功保存后清空。
- `POST /api/downloads/<id>/pause|resume|cancel|retry|reveal` → 流式后台任务控制；支持带校验的 Range 续传、`.part` 临时文件、fsync 后在同一状态锁内原子发布、失败信息、重启恢复已暂停/中断任务及历史持久化（恢复后的 completed 任务保留已下载字节数与进度）。续传仅在 `.part` 有 ETag/Last-Modified 校验器时进行：请求带 `If-Range`，并校验 206 的 `Content-Range` 起点、总长及响应校验器；校验器缺失或不一致时丢弃 `.part` 从头下载，避免把旧前缀拼到新内容。
- `DELETE /api/downloads/<id>?file=1` → 移除已结束任务；`file=1` 同时删除该任务的已发布文件。`POST /api/downloads/clear` → 清除已完成历史；`POST /api/downloads/open-dir` → 打开下载目录。
- 下载使用用户 Windows/环境 HTTP 代理；无法连通、登录受门控或远端 4xx 都成为真实失败状态，可重试，不报告假进度。

## 运行环境（Aila 官方推理引擎）

- `GET /api/runtime` → 当前/已安装引擎、官方 Release 目录与后台任务；`POST /api/runtime/check` 刷新目录，`POST /api/runtime/download`，`{version:"0.4.2"}` → 202 后台下载安装，`POST /api/runtime/downloads/<version>/cancel` 取消，`POST /api/runtime/select` 选择已安装引擎，`POST /api/runtime/configure` 配置。引擎运行时生命周期配置返回 409。
- 环境包先连官方 GitHub Release 地址；直连失败时可按顺序尝试 `AILA_RUNTIME_MIRRORS`（分号或逗号分隔的传输前缀，未设置时默认 `https://gh-proxy.com/`；设为空值只走官方源）。镜像只传输同一固定发布包，信任锚始终为官方 Release 资产摘要，每个来源独立计算 SHA-256，摘要不符、非 ZIP、中断或组件不全即拒绝该来源；全部失败返回聚合错误，取消不触发回退。
- 安装校验并发布 `AilaServer.exe`、`AilaShared.dll`、`AilaInference.dll`、`aila_runtime/AilaWorker.exe` 官方组件布局；任务带 `source`、`attempts` 与真实字节进度，安装元数据记录校验摘要与传输来源。

## Developer、MCP 配置与更新

- `GET /api/mcp/config` → 读取 `DATA_DIR/mcp.json`；不存在时 `{ok:true,exists:false,content:""}`。`PUT /api/mcp/config`，`{content:"<UTF-8 JSON 文本>"}` → 校验非空、≤2 MiB、顶层对象、`mcpServers` 为对象且每项 `command` 为非空字符串，临时文件落盘后原子替换。错误为 400 `mcp_config_invalid` 或 500 `mcp_config_write_failed`。
- MCP 路由是配置文件编辑和持久化契约；本版本不加载或执行 MCP 工具。
- `GET/POST /api/update/config`、`POST /api/update/check|apply` → Git 工作副本检查与更新；默认拒绝脏工作区（已跟踪文件有未提交修改）并保留本地改动，不部署、不重启。`/api/update/apply` 可传 `{"force": true}` 跳过脏工作区检查后继续 `git fetch` + `merge --ff-only`：与本地修改不冲突时更新成功并保留修改，冲突仍失败且不改动 HEAD；`check` 对本地领先远端的副本不再报可更新，`apply` 返回 `updated:false` 与本地实际 `current`。成功响应的 `message` 明确说明提交只写入更新目录；刷新界面不会自动部署独立副本，运行安装需另行部署并重启。

`server/openapi.json` 提供版本与核心路由摘要；新增下载与 MCP 路由以本文和实现为准。认证 token 仅用于本机壳与后端启动关联。