# MCP Client

**桌面版：MCP Client**（macOS Apple Silicon / Windows x64）。解压即可使用，也可以继续使用原 CLI。 [下载发布版](https://github.com/sleepingzhao/mcp-client/releases/latest)

在本机连接、检查和调用 MCP 服务。CLI 适合自己的 AI 编程助手或脚本，Web 界面适合多连接调试、查看后台任务和对比结果。支持 stdio、Streamable HTTP 和 SSE，客户端可独立使用。

[下载桌面版](https://github.com/sleepingzhao/mcp-client/releases/latest) · [桌面试打包与正式发布](RELEASING.md)

## 快速开始

需要 Python 3.10+。在已激活的虚拟环境中，进入本仓库运行以下命令。示例使用仓库自带的模拟服务，无需其他项目或真实凭据。

```bash
python -m pip install .
mcp-client-cli --list --json --command python -- tests/fixture.py demo
mcp-client-cli --call echo --args-json '{"n":1}' --json --command python -- tests/fixture.py demo
mcp-client-web
```

示例返回 `demo`。浏览器打开 http://127.0.0.1:5000 ，左侧「CLI 接入」有三条可复制的命令。安装版独立 Web 数据位于用户目录的 `.mcp-client/`。若直接运行源码，执行 `python -m pip install -r requirements.txt`，用 `python cli.py` 和 `python web_server.py` 代替两个命令。

## 给 AI 助手或脚本使用

一次性调用指定 `--json`，从标准输出读取单个 JSON 对象。所有客户端选项都放在分隔符 `--` 之前，后面仅放服务进程的参数。

| 操作 | 输出 |
| --- | --- |
| `--list --json` | `ok` 和 `tools`，每项含名称、描述和 `input_schema` |
| `--call NAME --json` | `ok` 和 `result`，包括 `isError`、`content`、`structuredContent` |
| `--args-json -` 或 `--args-file PATH` | 从标准输入或 UTF-8 文件读取一个 JSON 对象 |
| `--timeout 120` | 单次操作含连接的等待上限，默认 60 秒，可选 1–3600 秒 |

退出码 `0` 表示成功，`1` 表示连接、超时或工具失败，`2` 表示参数或输入错误。工具报错时检查 `result.isError` 和 `result.content`，其他错误检查 `error`。JSON 模式下的调用参数需要严格的 JSON 对象。超时后先确认业务端状态，避免重复提交。后台任务和连接历史由 Web 进程维护，CLI 一次性调用完成后关闭连接。

### 调用 Generator 生成的服务

可选安装 [MCP Server Generator](https://github.com/sleepingzhao/mcp-server-generator)。两个仓库放在同一父目录，在父目录执行以下命令。

```bash
python -m pip install ./mcp-server-generator ./mcp-client
mcp-generate --example | mcp-generate - -o demo --json
mcp-client-cli --call greet --args-json '{"name":"Lin"}' --json --command python -- demo/server.py
```

将 `demo/server.py` 替换为自己的 stdio 服务脚本即可。先审查服务代码并安装对应依赖，只启动可信命令。若服务使用独立虚拟环境，将 `--command python` 换成该环境的 Python 绝对路径。业务参数和结果可能敏感，优先使用标准输入，避免把凭据放入命令历史。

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

- 基于官方 MCP Python SDK，连接时自动协商协议版本。
- Web 后端用独立的事件循环管理多个并发 MCP 会话。

## 多服务调试

使用官方 MCP Python SDK 2.3 至 2.x。SDK 依赖版本和 MCP 握手协商的协议版本是两个概念。可连接运行在独立环境中的旧服务。

1. 在 Web 页填写不同连接名称，分别连接各服务。点击已有连接切换，同名连接会重启。可勾选掉线重连一次，页面每 15 秒检查当前连接。
2. 点击工具填写表单。勾选可选参数才会发送。复杂联合类型或需要显式 null 时请直接使用 JSON。取消会停止客户端等待，不能保证远端副作用停止。
3. 「调用历史」可载入参数、重放、选择比较基准、保存响应作为用例。运行当前服务用例会真实调用服务并逐项比较响应。历史上限 60 条，普通历史只保存在当前页面内存中，主动保存的用例可跨会话复用。
4. 「服务能力」可查协议版本、读取 Resources 和执行 Prompts。「协议日志」可刷新查看最近 150 条握手、消息、进度和 stderr。单条截取 8192 字符。脱敏按常见字段和已知凭据匹配，无法保证覆盖业务文本，不要直接分享原始日志。

接口可附加 ?server=连接名，默认 default。GET /api/servers 查看连接，POST /api/disconnect 断开。GET /api/trace 读取日志。POST /api/resources、/api/read、/api/prompts、/api/prompt 可操作资源与提示。POST /api/call 传 id 后可向 /api/cancel 发送相同 id 取消等待。连接超时 20 秒，前台调用超时 60 秒。最多同时维护 16 个连接。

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
- 独立使用仍可直接运行 `python web_server.py` 或 `python cli.py --help`。源码模式沿用原有的配置路径，运行依赖见 requirements.txt。
- 也可以在本仓库运行 `python -m pip install .`，之后使用 `mcp-client-web` 或 `mcp-client-cli`。安装包的独立 Web 入口将本地数据放在用户目录的 `.mcp-client/` 下。若要在另一台机器使用，可用 `python -m pip wheel --no-deps . -w dist` 构建 wheel，将它安装到目标 Python 环境。所需依赖仍须安装。

保存的配置和用例未加密。只运行可信的命令，只在本机开放 Web 界面。生成器侧栏的「版本演示」提供各版操作回放。

## 5.2 · 界面交互

- 未连接时刷新页面直接显示欢迎页。刷新协议日志时保留上次内容，返回后原位更新。
- 点击对话框外的灰色区域可收起快速查找、历史记录和日志。填写连接信息、编辑用例或运行集合时，点击外部会保留当前窗口。
- HTTP 请求头中的临时变量默认隐藏。点输入框右侧的眼睛可单独核对一个值，再点一次隐藏。窗口失焦、页面隐藏时会自动遮住。更换地址或关闭连接设置会清空临时值。保存的配置只记录占位符。
- 支持自定义下拉菜单的浏览器会显示与页面主题一致的选项列表。旧浏览器可继续使用系统选择器。

## 5.3 · 表格和 CSV

在独立 Client 和生成器的调试窗口中，数据库查询结果会自动显示为表格。普通工具返回对象数组或把数组放在 `rows`、`items`、`data`、`data.rows`、`data.items` 中时，也可以手动选择「表格」。不需要安装数据库驱动。

- 每页显示 25 行。搜索框匹配列名或单元格的值，切换视图和翻页都复用当前响应。
- 点击「导出 CSV」会下载全部匹配行，包含其他页。文件使用带 BOM 的 UTF-8，可能被表格程序识别为公式的文本会加单引号前缀。
- 提示「已达返回上限」时，仅可导出服务已返回的数据。服务端脱敏的字段在原始响应和 CSV 中也保持脱敏。导出前请检查其他敏感字段。
- 超过 2 万行、150 列或 50 万个单元格时不生成表格。可查看原始响应，或缩小查询范围后重试。

运行 `python -m unittest discover -s tests` 时，若已安装 Node.js，会同时检查表格适配和 CSV 转义。Web 页面运行无需 Node.js。

## 5.4 · 聚合服务调试

连接 Generator 5.4 或更新版本生成的 MCP 服务后，Client 将按上游服务别名分组显示工具。详情页展示上游别名和原始工具名。按 Ctrl / ⌘ + K 可搜索原名、别名或对外工具名。没有来源信息的普通服务保持原有列表。来源信息由服务在工具 `_meta` 中声明，仅供识别。

Client 会读取分页工具目录，并在重复游标时提示异常。上游连接异常时可在生成器调试窗口点「返回配置」，检查相应服务。调用超时后，请核实上游是否已执行再重试。独立 Client 无需安装生成器。

## 6.1 · 后台调用

选择「后台执行」即可继续调试其他工具。普通服务也能使用。Generator 标记的异步 HTTP 工具默认突出显示后台按钮。所有任务均由本地 Web 进程管理，沿用 MCP 工具调用和进度通知，无需服务端实现专用的任务协议。

- 侧栏「后台任务」按当前连接显示排队、运行、完成、失败、超时和取消状态。服务上报进度和总量时显示百分比。点「查看结果」在新标签中打开，可复用表格、原始响应、CSV 和保存用例功能。
- 刷新页面可恢复仍在线的连接和任务。关闭工具标签不会取消后台调用。断开、重连、服务进程退出或重启临时调试会清空该连接的记录。后台结果仅保存在内存中，查看原始结果时请注意敏感信息。
- 单个连接最多 3 项并发、12 项未完成任务。普通后台调用默认等待 900 秒，标记为异步的工具最多等待 3600 秒。排队时间不计入调用超时，服务端或传输层可能更早超时。已结束记录最多保留 15 分钟，每个连接最多 30 条任务记录，缓存预算 16 MiB，单次参数上限 1 MiB，含原始内容的结果上限 8 MiB。
- 排队时取消不会向服务端发送请求。运行中取消会停止等待并由 SDK 尝试通知服务端，请确认实际业务状态。清除已结束记录不会中断活动任务。

本地接口均使用 POST，可附加 `?server=连接名`。建议带上 `/api/tools` 返回的 `scope`，防止连接切换后误操作。

| 接口 | 请求 JSON 示例 | 用途 |
| --- | --- | --- |
| `/api/job-start` | `{"name":"sales_report","arguments":{"city":"杭州"},"timeout":900}` | 返回 job.id，超时范围 1–3600 秒 |
| `/api/jobs` | `{}` | 读取进度和耗时，不含输入和结果正文 |
| `/api/job-result` | `{"id":"任务编号"}` | 读取已结束的任务及结果，输入参数会按敏感字段脱敏 |
| `/api/job-cancel` | `{"id":"任务编号"}` | 请求取消，随后可再次查状态 |
| `/api/job-clear` | `{}` | 清除当前连接的已结束记录 |
