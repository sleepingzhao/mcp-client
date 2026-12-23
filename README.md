# MCP 客户端 (Python)

连接 MCP Server、解析并执行其 Tools 的工具集，提供 **CLI** 和 **Web 页面** 两种使用方式。

支持两种传输：
- **stdio**：本地启动 MCP 服务进程（`npx` / `uvx` / `python` 等）
- **HTTP/SSE**：连接远程端点（`streamable_http` 或 `sse`）

## 安装

```bash
pip install -r requirements.txt
```

## 文件说明

| 文件 | 作用 |
| --- | --- |
| `mcp_client.py` | 核心库：连接、`list_tools`、`call_tool`、参数解析 |
| `cli.py` | 命令行工具（交互式 + 一次性调用） |
| `web_server.py` | Flask Web 后端 + REST API |
| `static/index.html` | 前端页面（原生 HTML/JS，无构建） |
| `requirements.txt` | 依赖清单 |

## Web 用法

```bash
# 启动(括号里可选，启动时指定连接)
python web_server.py
# 或在启动时连接服务
python web_server.py --command npx -- -y @modelcontextprotocol/server-filesystem .
```

浏览器打开 `http://127.0.0.1:5000`：

1. 点击「新建连接」选择连接方式并填写配置，或打开已保存的配置
2. 自动加载 Tools，点击某个 Tool 查看详情
3. 通过表单或 JSON 填写参数，点击「执行」查看结果

## CLI 用法

```bash
# 交互式（stdio）
python cli.py --command npx -- -y @modelcontextprotocol/server-filesystem .

# 交互式（远程 HTTP）
python cli.py --url http://localhost:8080/mcp --transport streamable_http

# 一次性调用：列出 tools (--list 是本脚本参数, 要写在 -- 之前)
python cli.py --list --command npx -- -y @modelcontextprotocol/server-filesystem .

# 一次性调用：执行某个 tool
python cli.py --call read_file --args-json '{"path": "README.md"}' \
    --command npx -- -y @modelcontextprotocol/server-filesystem .
```

> 注意：`--` 之后是 MCP server 的启动参数，`--` 之前是本脚本的参数（`--list` / `--call` / `--args-json` 都要写在 `--` 之前）。

交互式命令：`tools`/`list`（列出）、`desc <name>`（看说明）、`call <name> [json]`（执行）、`quit`（退出）。

## REST API

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/status` | 连接状态 |
| POST | `/api/connect` | 建立连接 `{"command", "args", "env"}` 或 `{"url", "transport"}` |
| POST | `/api/tools` | 列出 tools |
| POST | `/api/call` | 执行 `{"name", "arguments"}` |

## 说明

- 基于官方 `mcp` Python SDK（新版 JSON-RPC 协议，2025-06-18 之后）。
- Web 后端用独立 `asyncio` 事件循环管理多个并发的 MCP 会话（`run_async`）。

## 多服务调试

使用官方 MCP Python SDK 2.3 至 2.x。SDK 依赖版本和 MCP 握手协商的协议版本是两个概念。可连接运行在独立环境中的旧服务。

1. 在 Web 页填写不同连接名称，分别连接各服务。点击已有连接切换，同名连接会重启。可勾选掉线重连一次，页面每 15 秒检查当前连接。
2. 点击工具填写表单。勾选可选参数才会发送。复杂联合类型或需要显式 null 时请直接使用 JSON。取消会停止客户端等待，不能保证远端副作用停止。
3. 「调用历史」可载入参数、重放、选择比较基准、保存响应作为用例。运行当前服务用例会真实调用服务并逐项比较响应。历史上限 60 条，普通历史只保存在当前页面内存中，主动保存的用例可跨会话复用。
4. 「服务能力」可查协议版本、读取 Resources 和执行 Prompts。「协议日志」可刷新查看最近 150 条握手、消息、进度和 stderr。单条截取 8192 字符。脱敏按常见字段和已知凭据匹配，无法保证覆盖业务文本，不要直接分享原始日志。

接口可附加 ?server=连接名，默认 default。GET /api/servers 查看连接，POST /api/disconnect 断开。GET /api/trace 读取日志。POST /api/resources、/api/read、/api/prompts、/api/prompt 可操作资源与提示。POST /api/call 传 id 后可向 /api/cancel 发送相同 id 取消等待。连接超时 20 秒，调用超时 60 秒。最多同时维护 16 个连接。

本工具面向可信的单人开发环境。连接可执行本机命令，配置可能含明文凭据并存储于服务端 saved_config.json。仅监听回环地址，不要对公网开放。运行 `python -m unittest discover -s tests -v` 可使用内置 stdio 测试服务验证连接。

## 第 02 版 · 个人回归用例

执行后点击「保存为用例」，检查参数和预期结果，填写集合与用例名。只有确认保存或主动导入的用例会写进工具所在机器上的 test-cases.sqlite3，普通历史刷新即清空。数据库未加密。常见凭据会被脱敏，含脱敏参数的请求不能直接保存。保存或导出前请检查业务数据。

用例按连接名与命令、参数、URL 和传输方式隔离，不根据请求头或环境变量区分身份。连接不同环境时请使用不同连接名称。用例库可载入、删除、按集合导出和批量运行。导入仅保存，重名会回滚整批。运行集合会真实调用当前服务，请先检查目标，尤其是有写操作的工具。关闭用例库可阻止后续调用，已经发出的请求可能继续执行。

预期结果比较忽略 JSON 对象键顺序，保留数组顺序。单段纯文本的 JSON 响应展开显示。每条最多显示 50 个字段差异。建议保持每个集合不超过 100 条，单条最大 256 KiB。与同级生成器联动时，可从生成器侧栏「版本演示」查看完整操作。


## 第 03 版 · 调试工作区

连接后自动选中第一个工具。点击右上角「连接设置」编辑当前连接，点侧栏连接区的「＋」添加另一台服务。调用历史、用例库、协议日志和服务能力都在侧栏。小屏幕可点左上角图标展开侧栏。嵌入生成器调试时请一同更新两个项目，保持静态资源版本一致。

## 第 04 版 · 多标签调试

- 点击侧栏工具打开标签，点标签栏「＋」可为同一工具另开一份空白输入。切换时保留表单、未完成的 JSON 和结果。载入历史或用例会打开新标签。标签仅保存在当前页面的内存中，断开连接或刷新页面会丢失输入。切换服务后，每个连接使用独立的标签。
- 按 Ctrl + K 或 ⌘ + K 查找当前服务的工具、连接和调试操作。用方向键选择，回车打开，Esc 退出。
- 成功后默认显示树形结果。优先显示 structuredContent，否则解析单段 JSON 文本。搜索字段或值可保留匹配节点的祖先。点击字段名复制相对于当前树根的 JSONPath。例如 `$.items[1].sku` 代表第二项的 sku。复制结果按钮复制当前视图的完整数据，不受搜索过滤影响。
- 「原始」展示 SDK 返回的 CallToolResult，完整 JSON-RPC 消息可在协议日志中核对。原始返回可能包含业务敏感值，请检查后再分享。较大结果（格式化后超过 50 万字符、1800 个节点或 64 层）自动使用原始视图。
- 诊断区区分本地参数、连接、MCP 调用及配套生成器报告的上游问题。第三方服务未报告具体原因时，请展开「查看请求与错误」核对详情。取消和超时后，服务端可能仍在执行。

## 第 05 版 · 处理响应和临时凭据

- 在树形视图点击字段名复制路径。点「只看此处」可以单独查看这个对象或数组，点「复制值」可复制字段内容。回到「完整结果」即可还原。切换视图不会重复发请求，也不会改动用例的预期结果。
- 使用同级第 05 版生成器调试 HTTP 工具时，在原始业务结果的树中选择字段，再点「用于响应」。检查生成器里的路径和保留字段，点「应用并调试」后手动执行。
- Web 客户端的 HTTP / SSE 请求头可写成 `Authorization: Bearer ${ENV:TOKEN}`。在自动出现的「临时变量」输入框填写值。连接时只替换显式填写的值，不读取宿主机环境。保存的配置保留占位符，重新连接时需要再次提供临时值。直接写到请求头里的明文仍会随配置保存。
- 「原始」和工具响应可能包含上游主动返回的业务数据。分享前请检查。独立 CLI 和 Web 客户端仍可单独运行，依赖没有增加。

## 5.1 · 在生成器里使用完整 Client

将两个同版仓库放在同一父目录下，进入 `mcp-server-generator`，用生成器的 Python 环境运行 `python app.py`。在侧栏打开「MCP Client」。两边复用这份客户端代码，只启动一个 Web 进程。按 Esc 或点左上角「生成器」可以返回编辑，当前页面内的标签、输入和结果会保留。需要释放连接时请先点「断开」。

- 集成模式在 `/client/` 下提供页面和 API。打开时只恢复已在线的连接，已保存的命令需要手动选择。连接配置与用例存放在生成器的 `instance/client/` 下，与临时调试分开。
- 独立使用仍可直接运行 `python web_server.py` 或 `python cli.py --help`。源码模式沿用原有的配置路径，运行依赖仍为 Flask 和 MCP SDK。
- 也可以在本仓库运行 `python -m pip install .`，之后使用 `mcp-client-web` 或 `mcp-client-cli`。安装包的独立 Web 入口将本地数据放在用户目录的 `.mcp-client/` 下。若要在另一台机器使用，可用 `python -m pip wheel --no-deps . -w dist` 构建 wheel，将它安装到目标 Python 环境。所需依赖仍须安装。

保存的配置和用例未加密。只运行可信的命令，只在本机开放 Web 界面。生成器侧栏的「版本演示」提供各版操作回放。

## 5.2 · 界面交互

- 未连接时刷新页面直接显示欢迎页。刷新协议日志时保留上次内容，返回后原位更新。
- 点击对话框外的灰色区域可收起快速查找、历史记录和日志。填写连接信息、编辑用例或运行集合时，点击外部会保留当前窗口。
- HTTP 请求头中的临时变量默认隐藏。点输入框右侧的眼睛可单独核对一个值，再点一次隐藏。窗口失焦、页面隐藏时会自动遮住。更换地址或关闭连接设置会清空临时值。保存的配置只记录占位符。
- 支持自定义下拉菜单的浏览器会显示与页面主题一致的选项列表。旧浏览器可继续使用系统选择器。
