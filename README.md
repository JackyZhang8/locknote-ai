# Locknote AI

![Locknote AI 界面：笔记本、标签、笔记列表与 Markdown 预览](screenshoot/screen-ui.png)

**本地优先的 Markdown 笔记应用，让你和 AI 在同一个知识库中协作。**

简体中文 · [English](README.en.md) · [下载 / Releases](https://github.com/JackyZhang8/locknote-ai/releases) · [更新日志](CHANGELOG.md) · [MIT 许可证](LICENSE)

Locknote AI 将桌面工作区、浏览器界面和 MCP 服务集成到一个应用。你可以编辑笔记，也可以让 AI 读取、整理和更新文档。数据保存在本机 SQLite 中，无需云端账号。

> 笔记以明文存储，不提供数据库加密。产品名和主程序名统一为 Locknote AI / locknote-ai；Go 模块、默认数据目录和 LOCKNOTE_MCP_* 环境变量保留原命名。

## v0.1.3 更新亮点

新增本地草稿对比与恢复、自动备份和恢复到新目录的命令。遇到并发编辑冲突时，自动保存会暂停并保留草稿。本版还优化了大库搜索与批量导入导出，修复了 macOS 缺少图形会话时的启动崩溃。详见 [更新日志与升级提示](CHANGELOG.md)。

## 项目来源与加密版本

Locknote AI 基于 [Locknote 加密版本](https://github.com/JackyZhang8/locknote) 开发。原版 Locknote 是面向注重隐私与数据保护场景的加密笔记应用，适合希望加密保存个人笔记的用户。

本版本侧重与 AI 协作，集成 MCP 服务，方便 AI 读取、整理和更新本地笔记，数据以明文 SQLite 存储。如果你更看重笔记的加密保护，可了解 [Locknote 加密版本](https://github.com/JackyZhang8/locknote)。

## 功能

- **Markdown 工作区**：编辑与阅读模式、笔记本、多标签、全文搜索、置顶和批量操作。
- **图形预览**：SVG、Mermaid、flowchart，支持源码／预览切换；Mermaid 本地打包，离线可用。
- **AI 协作**：内置 MCP HTTP／stdio、14 个工具、资源和提示模板，活动列表仅显示 MCP 工具操作。
- **历史恢复**：每篇最多保留最近 20 个历史版本，标题和正文合计预算 32 MiB；即使最新快照超出预算也保留该快照。修改标题或正文时按篇清理，不影响当前正文。支持并排对比、增删配色、同步滚动与差异定位，恢复前确认并校验版本。空白占位笔记不生成历史，30 秒内连续界面编辑合并恢复点。
- **导入导出**：Markdown 和 ZIP，支持拖拽导入；重复笔记可跳过、覆盖或保留两份。
- **回收站**：删除确认、短时撤销、逐篇事务清空、进度与取消。永久删除不可撤销。
- **桌面体验**：窗口状态记忆、可调分栏、顶部栏双击最大化／还原、关闭前保存检查。
- **个性化**：五种配色、中英文、默认编辑模式与字号。

## 快速开始

从 [Releases](https://github.com/JackyZhang8/locknote-ai/releases) 获取对应平台的安装包；如需从源码运行，请按以下步骤准备环境。

源码构建需要 Go 1.24+、Node.js 20+、Wails v2.12.0 以及[平台对应的桌面编译环境](https://wails.io/docs/gettingstarted/installation)。`dev.sh` 面向 macOS。

~~~bash
go install github.com/wailsapp/wails/v2/cmd/wails@v2.12.0
./dev.sh
~~~

| 项目 | 默认值 |
| --- | --- |
| 浏览器界面 | http://127.0.0.1:7420 |
| MCP 端点 | http://127.0.0.1:7420/mcp |
| 数据库 | ~/.locknote-mcp/locknote.db |
| 全局令牌文件 | ~/.locknote-mcp/token |

端口占用时桌面仍可使用，但 AI 端点不会启动。更换端口：

~~~bash
LOCKNOTE_MCP_ADDR=127.0.0.1:7421 ./dev.sh
~~~

### 发布安装包

GitHub Release 文件统一以 `locknote-ai-<版本号>-<平台>` 命名：

| 平台 | 文件后缀 |
| --- | --- |
| macOS Apple Silicon | `macos-arm64.dmg`、`macos-arm64.app.tar.gz` |
| macOS Intel | `macos-x86_64.dmg`、`macos-x86_64.app.tar.gz` |
| Windows x64 | `windows-x64.exe`（安装程序）、`windows-x64.msi` |
| Linux x64 | `linux.deb`、`linux.AppImage` |

发布页同时提供 `SHA256SUMS` 校验文件。macOS 将应用拖入 Applications 即可安装。Windows 的 `.exe` 和 `.msi` 均需要预先安装 Microsoft Edge WebView2 Evergreen Runtime；缺失时安装器会提示并退出，离线环境请先安装微软提供的 Evergreen Standalone Installer x64。安装后主程序统一为 `locknote-ai.exe`。Linux 面向 Ubuntu 22.04，AppImage 也需要系统提供 GTK 3 和 WebKitGTK 4.0（`libgtk-3-0`、`libwebkit2gtk-4.0-37`），不是完全独立的运行环境；必要时可通过 `--appimage-extract-and-run` 绕过 FUSE。

### 构建与命令行

以下命令在仓库根目录执行；Go 模块与 Wails 项目位于 `src/`。

~~~bash
npm --prefix src/frontend ci              # 安装锁定的前端依赖
npm --prefix src/frontend run build       # 生成 Go 嵌入的 src/frontend/dist/
(cd src && wails build -skipbindings)     # 桌面产物位于 src/build/bin/
go -C src build -o /tmp/locknote-ai .     # 构建可执行文件
/tmp/locknote-ai serve            # HTTP／MCP 服务，不打开窗口
/tmp/locknote-ai stdio            # MCP stdio 模式
/tmp/locknote-ai token -new 默认  # 更换全局令牌
~~~

Wails 输出名称为 `locknote-ai`。服务用 -addr 指定监听地址，各模式用 -data 指定数据目录。环境变量为 LOCKNOTE_MCP_ADDR 和 LOCKNOTE_MCP_HOME。

## 接入 AI

点击右上角 **接入 AI**，复制当前端点、全局令牌和客户端配置。面板提供 Claude Code、Claude Desktop、Codex 和通用配置示例。

- **HTTP**：保持桌面应用或 serve 进程运行，客户端连接 /mcp。
- **stdio**：客户端启动可执行文件并传入 stdio；指定相同数据目录即可共享笔记。
- **令牌**：前缀为 locknote_，数据库只存哈希，令牌文件权限为 0600。更换后旧令牌立即失效，需要更新 HTTP 客户端配置。

连接后可这样提出任务：

> 将项目架构整理成 Markdown，保存到 Locknote AI 的“工作项目”笔记本，添加“架构”和“项目文档”标签。以后更新时使用相同的 external_id。

### MCP 能力

| 类别 | 工具 |
| --- | --- |
| 写入与编辑 | save_note、save_notes、update_note、append_to_note、move_note |
| 查询 | get_note、list_notes、search_notes、workspace_overview |
| 组织 | list_notebooks、create_notebook、list_tags |
| 删除与恢复 | delete_note、restore_note |

save_note 支持稳定的 external_id；if_exists 可选 append（默认）、replace、skip。资源包括 locknote://notes/{id} 以及笔记本、标签和最近笔记索引。提示模板为 save_project_docs、summarize_notebook、daily_digest。

### 写入与重试

- REST 更新笔记使用 `expectedVersion`；MCP `update_note` 使用 `expected_version`。版本过期时分别返回 HTTP 409 和工具错误 `VERSION_CONFLICT`，均不覆盖现有内容。`list_notes` 与 `search_notes` 指定不存在的笔记本时返回错误，不自动扩大到全库。
- HTTP MCP 最多保留 512 个会话，空闲 6 小时后过期，满额时淘汰最久未使用的会话。已失效的会话返回 HTTP 404，客户端需不带旧会话 ID 重新初始化。客户端名和版本分别最多 256、128 字节。
- `save_note`、`save_notes`、`update_note`、`append_to_note`、`move_note`、`delete_note`、`restore_note` 支持可选 `request_id`（非空，最多 128 字节）。同一客户端名在 24 小时内重试时须复用原键及参数。成功结果保存在本地明文数据库中，可能包含笔记内容；过期回执在打开数据库或提交新的带键写入时清理。
- `save_notes` 每批最多 100 篇，带键时整批提交或回滚；带键或累计返回正文超过 16 MiB 时只返回摘要。REST 批量操作每次最多 1000 篇。
- REST JSON、MCP HTTP 请求及 stdio 单行上限为 16 MiB。单篇新写入的正文最多 10 MiB，标签去重后最多 100 个；单个导入文件含元数据最多 11 MiB，超过 1 MiB 的正文使用纯文本预览。
- 编辑器遇到临时网络或服务错误时最多自动重试 5 次；版本冲突时暂停自动重试。多个实例可共享笔记库，维护前须关闭其他实例。HTTP 服务退出时先取消流式请求，再等待在途处理完成。

## 导入、导出与备份

导出保留正文，在**文件末尾的专用 HTML 注释标记**中记录标题、笔记本和标签。导入时还原这些信息，标记不会进入正文。无标记文件按普通 Markdown 处理，不解析 front matter。

在 **设置 → 数据与备份** 中导入 Markdown／ZIP，或直接拖入窗口。ZIP 无需解压。重复笔记按标题和笔记本识别，默认跳过，可选择覆盖或保留两份；覆盖模式下正文相同则跳过。

桌面导入使用 `POST /api/import?atomic=1`，整批笔记同一事务提交，写入失败时整批回滚。空白文件与按策略跳过的重复项不算失败。省略 `atomic=1` 的 API 调用仍按篇提交。

同一 HTTP 服务一次只处理一个整库导入、整库导出、手动备份或清空回收站请求。重叠请求返回 HTTP 429，可按 `Retry-After` 提示重试。普通笔记操作不受该并发限制。

整库导出使用独立只读快照，分批读取并通过有界队列直接压缩到 ZIP，不生成中间 MD 文件，也不把全部正文读入内存。导出期间可继续编辑；取消会停止后续读取。浏览器保存下载时仍会缓存压缩后的 ZIP。

Markdown 备份不包含空笔记本、未使用标签、历史版本、偏好设置或令牌。数据库备份可保留数据库内的数据，但不包含插件文件、插件配置或 AI 聊天记录；这些文件需另行备份数据目录中的 `plugins/`。待应用的插件建议稿保存在本机 WebView 存储中，也不属于数据库备份。

### 完整数据库备份

启动时若发现主库缺失或为空但仍有 SQLite 日志，或当前版本的核心表缺失，会停止初始化。请保留整个数据目录（包括 `-wal`、`-shm`、`-journal`），不要手工删除日志。自动备份会校验已有的当日、当周快照；同一进程内文件标识、大小和修改时间均未变化时复用校验结果。校验失败保留原件并记录错误，不阻止另一周期的备份。

桌面、serve 和 stdio 启动后及每小时检查当日和当周是否已有快照。默认保存在数据目录的 `backups/locknote.db/`，保留 7 份日备份和 4 份周备份。可用 `LOCKNOTE_BACKUP_DIR` 指定其他磁盘上的目录，按库路径隔离。设置中的「备份数据库」会另外写入 `manual/`，不自动清理。备份包含明文笔记，请保护目录权限。备份失败会记入日志，不会清理上一份快照。

升级旧版数据库之前，程序会在 `migration/` 创建快照并保留最近 3 份；备份失败则停止升级。不会打开高于本程序支持版本的库。验证和恢复旧版快照时只升级临时副本。

退出应用后，使用可信备份，恢复至一个**尚不存在**的目录（父目录需已存在）：

~~~bash
locknote-ai verify-backup -from /path/to/backup.db
locknote-ai restore-db -from /path/to/backup.db -to /path/to/recovered
locknote-ai -data /path/to/recovered
~~~

恢复会校验数据表、SQLite 完整性、外键和全文索引。原库不被替换；检查恢复内容后再决定是否切换数据目录。恢复目录不包含原令牌文件，启动后请重新配置客户端。备份不包含 WebView 或浏览器中的明文编辑草稿；它们按数据库路径和窗口会话隔离。重新打开相同环境和笔记库，可在启动提示或设置中的「恢复草稿」对比、恢复或另存。清除站点数据、存储配额不足或更换浏览器都可能使草稿不可用。

编辑器保存成功后，每次最多清理 32 份其他会话中已满 30 天的重复草稿。仅清理同库同笔记、基准版本较旧、标题和正文与保存结果完全相同的非插件草稿。不会仅因过期或存储空间不足删除不同的内容。

主库写入连接在 WAL 达到 1,000 页时尝试自动检查点，日志可重用时将保留大小限制为 16 MiB。这不是写入硬上限：长时间读取或导出期间，WAL 仍可能暂时增长。请勿手动删除日志。

运行中的 SQLite 可能有 WAL 文件，单独复制数据库文件不保证完整。使用 SQLite 在线备份，在终端打开：

~~~bash
sqlite3 ~/.locknote-mcp/locknote.db
~~~

再执行以下命令，将路径替换为实际备份位置：

~~~text
.backup /absolute/path/to/locknote-ai.db
.quit
~~~

恢复前退出应用，并保留当前数据库备份。数据库与导出文件都可能包含敏感信息。

## 操作提示

- ⌘/Ctrl + K 搜索，⌘/Ctrl + S 保存，⌘/Ctrl + N 新建。
- 搜索中用 ↑ / ↓ 选择、Enter 打开、Esc 清空并退出。
- 标题下 **＋ 标签** 可选择或创建标签，× 移除关联。
- 自动清理仅针对本次会话新建、从未编辑且无标签、无置顶的默认空白草稿。

## 插件

插件配置必须是普通文件，内容为不超过 256 KiB 的 JSON 对象。发现异常时拒绝读取或覆盖该配置；请退出应用、备份原件后修复对应的 `plugins/_data/<插件 ID>.json`。

桌面应用在 **设置 → 插件** 中支持 ZIP 拖入安装、启用、禁用、配置、日志与卸载。插件可扩展左右侧栏、主工作区标签页、底部面板、命令、菜单和编辑器操作。仅安装可信插件：同页面代码可以读取笔记和访问网络，能力声明不构成安全沙箱。浏览器默认不加载插件。

「插件市场」读取官方静态目录，支持搜索、分页和兼容版本筛选，可直接下载并确认安装或升级。下载支持取消；安装前校验包大小、SHA-256 和插件清单。离线时可浏览上次缓存的目录，插件不会自动升级或启用。

同 ID 插件安装时区分升级、替换和降级，并在确认后处理；重启恢复已启用插件的入口。插件支持跟随应用切换中英文。

| 示例 | 用途 |
| --- | --- |
| [AI 助手](examples/plugins/ai-assistant/README.md) | 右侧聊天、Provider 配置、笔记检索与改动审阅 |
| [大纲侧栏](examples/plugins/outline/README.md) | 标题导航、层级筛选与行定位 |
| [笔记检查](examples/plugins/note-checker/README.md) | 后台检查、底部面板及版本安全的格式整理 |

可在插件市场安装官方示例，也可自行打包后拖入安装，命令见各示例文档。插件开发、打包与安全启动见 [插件开发指南](docs/plugin-development.md)，接口类型见 [TypeScript SDK](sdk/plugin-api/README.md)。

### AI 助手

安装并启用后，在右侧面板配置 OpenAI 兼容 Provider、API Key 和模型，默认模型为 `deepseek-flash`；可测试连接并获取模型列表。助手以当前笔记为上下文，按需搜索和分块读取其他笔记，支持多轮对话。聊天按会话保存为本地 JSONL，重启恢复最近会话并可继续对话。

笔记改动先进入宿主差异视图，可编辑、应用或丢弃，也可保留建议稿稍后处理；只有应用成功后才写入笔记。应用与撤回均检查版本，避免覆盖后续编辑。建议稿不是已保存笔记。

调用模型时，相关笔记及聊天内容会发送到你配置的 Provider；API Key 与聊天记录在本机明文保存，请按需备份并保护这些文件。历史版本对比的操作说明见 [历史版本对比](docs/history-comparison.md)。

## 开发

列表与搜索的摘要在新建、更新笔记时随事务写入。旧库不在启动时批量回填，缺失摘要时仍从正文生成；直接用 SQL 更新正文会使旧摘要失效。运行 `go -C src test ./internal/store -run '^$' -bench '^BenchmarkNoteSummaryPage$' -benchmem` 可用相同的 40 篇合成笔记对比缓存命中与回退路径的耗时、分配字节和分配次数。该基准不访问用户笔记库。

~~~bash
./dev.sh
npm --prefix src/frontend run build
npm --prefix src/frontend test
go -C src test ./...
go -C src vet ./...
(cd src && wails build -skipbindings)
~~~

前端采用 React 18、TypeScript 5、Vite 5 和 Tailwind CSS 3，后端使用 Go、Wails 和 SQLite。开发时 Vite 提供热更新；正式构建将 src/frontend/dist/ 通过 go:embed 嵌入 Go 可执行文件，因此首次运行 Go 测试或构建前需先构建前端。浏览器使用 SSE，桌面使用 Wails 事件接收变更。

| 路径 | 职责 |
| --- | --- |
| src/main.go / src/gui.go | CLI、窗口和服务启动 |
| src/internal/store/ | SQLite、笔记、分类、标签、历史和索引 |
| src/internal/api/ | REST、导入导出和事件 |
| src/internal/mcp/ | MCP 工具、资源、提示和传输 |
| src/internal/plugins/ | 插件安装、状态、Provider 请求及会话存储 |
| src/frontend/src/plugins/ | 插件运行时、视图与改动审阅 |
| src/frontend/src/workspace/ | 工作区状态、列表请求生命周期、导入导出与回收站操作 |
| sdk/plugin-api/ | TypeScript SDK 类型与接口说明 |
| examples/plugins/ | 三个可打包的开发示例 |
| src/tools/plugin-pack/ | 插件 ZIP 打包工具 |
| src/internal/textutil/ | Markdown 文本辅助处理 |
| src/frontend/src/ | React 页面、样式、业务控制器及图形预览 |
| src/frontend/public/ | 图标与离线 Mermaid 依赖 |
| src/frontend/dist/ | Vite 构建产物，由 Go 嵌入 |
| tests/ | 前端回归测试 |
| src/build/ | 桌面资源与构建产物 |

贡献前请阅读 [AGENTS.md](AGENTS.md)。Mermaid 及依赖许可见 [LICENSES.txt](src/frontend/public/vendor/mermaid/LICENSES.txt)。

## 安全边界

默认监听回环地址。MCP HTTP 校验 Bearer 令牌；监听非回环地址时 REST API 也要求令牌。请勿将明文 HTTP 服务直接暴露到公网，勿将数据库、令牌或私人笔记提交到仓库。

## 版本维护

版本号统一在 `src/VERSION` 中维护。只修改该文件；前端构建会自动同步 `src/wails.json` 中的打包版本，界面、CLI 和 MCP 使用同一版本。手动运行 `wails build` 前先执行 `npm --prefix src/frontend run build`，发布标签必须与 `src/VERSION` 一致。

## 稳定性验收

- `check-db` 和 `repair-indexes` 支持 `-timeout 45m`，默认 30 分钟。先关闭所有实例。中断修复会回滚未提交事务，保留已经完成的备份。
- 无法流式写盘时，ZIP 下载限制为 128 MiB。没有流接口且响应长度未知时，只能在浏览器生成 Blob 后检查。超大库请优先使用数据库备份。草稿存储失败时请用「导出当前草稿」保存最新编辑。
- `go -C src test ./internal/store ./internal/api -run '^$' -bench 'Benchmark(DeepPage|AtomicZIPImport|ExportPipeline)$' -benchtime=1x -count=1` 使用临时库；堆采样不包括原生内存和 WebView。
- macOS 原生窗口需要当前进程能访问 Quartz 图形会话。若启动时提示会话不可用，请登录桌面后从访达打开应用；SSH 或后台任务可显式运行 `locknote-ai serve`。预检失败会在创建数据目录和启动服务前退出。
- macOS 登录桌面运行 `node tests/desktop-soak.cjs /path/to/locknote-ai 3600`。使用独立临时库，等待真实首屏标记，每 5 秒写入和搜索合成笔记，采样主进程 RSS，最后终止测试进程并检查数据库。该测试不涵盖 WebView 子进程、未保存的输入或系统休眠。

## 许可证

本项目采用 [MIT License](LICENSE)，允许使用、修改和分发，包括商业用途；分发时须保留版权和许可声明。软件按原样提供，不附带担保。

第三方依赖遵循各自的许可证。随应用分发的 Mermaid 及其依赖声明见 [LICENSES.txt](src/frontend/public/vendor/mermaid/LICENSES.txt)。
