# Aila Studio 0.1.0 验证记录

本记录对应 2026-12-26 的 0.1.0 源码与发行构建。二进制的精确字节数与哈希另存于 Release 清单与校验文件。

## 版本一致性

- `VERSION`、`manifest.json`、后端 `/api/version`、前端版本标签、User-Agent、OpenAPI、原生窗口/托盘标题、程序集版本与安装包版本信息统一为 `0.1.0`（Windows 文件版本 `0.1.0.0`）。
- 发行工作流从 `v0.1.0` 标签归档源码，并从同一干净舞台编译安装包与便携包。

## 自动化回归

最终版本改动后执行：

| 套件 | 结果 |
| --- | --- |
| Python `unittest discover -s tests -p "test_*.py"` | 40 / 40 OK |
| Node `test_model_runtime.cjs` | 9 / 9 PASS |
| Node `test_model_progress_ui.cjs` | 7 / 7 PASS |
| Node `test_vision_input.cjs` | 7 / 7 PASS |
| Node `test_model_load_advisory.cjs` | 8 / 8 PASS |
| 合计 | **71 PASS** |

覆盖：实例独立投影/端口/日志与精确路由，Eject 只影响指定实例，native 字段剥离，实测进度与失败/清理阶段，视觉开启/关闭的请求序列化，以及加载内存提醒仅为建议。

## 真实运行证据

以下结果来自真实安装后端、真实 Edge 浏览器与真实 `Qwen4-35B-A3B-BNB-NF4` 推理进程，而非仅 fake-process 单测：

- 初始仅加载实例 1 时，上方 1 行、下方模型库仍 1 行且保留该模型。
- 点击下方同一模型后，上方出现实例 1 与实例 2；加载中与双 ready 时下方固定库条目均未消失。
- 两个真实实例分别达到 ready：`inst_59efee76e67c`（端口 8123）、`inst_b4793e40424e`（端口 8124），均报告 `vision=true`、上下文 128000。
- 浏览器实际请求体分别携带两个 `instance_id`；实例 1 返回 `FIRST`，实例 2 返回 `SECOND`，均 error=false 且由对应真实 worker 完成生成。
- 点击实例 2 的 Eject 后，仅保留实例 1 ready，当前对话回退到可用实例；下方模型库仍保留该模型可再次加载。
- 资源实测：第二份真实权重加载时 Windows 自动扩展分页文件（观察值约 29 GiB → 57 GiB），说明多实例开销显著；扩展由系统自动完成。

真实视觉链路另行验证：关闭 Vision 时发送文本与路径，开启后本地引擎真实识别附件并返回预期内容。

## 已知边界

- 发行包未代码签名；Windows SmartScreen 可能提示未知发布者。
- 不捆绑推理引擎、模型权重、WebView2 Runtime 或 Git。
- 多实例容量取决于物理内存、分页文件与推理引擎自身限制；空余内存提醒不会阻止实际尝试。
- 更新器只操作独立源码副本，不自动替换当前安装。
