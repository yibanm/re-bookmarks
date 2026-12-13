# richkobe Bookmarks 本机 MCP 服务

通过本机 MCP 客户端查看 Edge 收藏夹、搜索书签并提交整理提案。所有书签变更都需要用户在 richkobe Bookmarks 审核，删除和修改网址还要再次确认。MCP 客户端无法批准或执行提案。

## 安装和首次连接

需要 Windows、Microsoft Edge、Node.js 20 或更高版本、pnpm 10.25.0 和 .NET 10 SDK。原生宿主运行时需要 .NET 10 Runtime，安装 SDK 时已包含。安装后请保持仓库路径不变。

1. 按仓库根目录的说明构建扩展。在 `edge://extensions` 开启开发人员模式，加载仓库的 `dist` 目录，记下扩展 ID。
2. 在 `mcp-server` 目录中运行以下 PowerShell 命令。示例 ID 对应当前构建的公钥，若与 Edge 显示的 ID 不同，请换成实际值。

```powershell
corepack pnpm@10.25.0 install --ignore-workspace --frozen-lockfile
powershell -NoProfile -ExecutionPolicy Bypass -File .\install-edge-host.ps1 -ExtensionId bkkpcjmbhiobnamokngmiclpmfepmhom
```

3. 在要连接的 Edge 配置文件里打开 richkobe Bookmarks 并启用 MCP。第一个连接成功的配置文件将自动配对。保持该配置文件和扩展运行。
4. 在 Magpie 或其他 MCP 客户端添加 `stdio` 服务。启动命令为 `node`，唯一参数为本仓库 `mcp-server/src/server.mjs` 的绝对路径，无需环境变量。在 PowerShell 中执行 `(Resolve-Path .\src\server.mjs).Path` 即可取得该路径。
5. 刷新客户端工具列表，调用 `remarks_status`。返回 `connected: true` 表示扩展已连通。无需打开 Edge 即可列出工具，实际读写提案时需要扩展在线。

适用于支持 `mcpServers` 的客户端的配置示例，请将路径改成实际值。

```json
{
  "mcpServers": {
    "remarks-bookmarks": {
      "command": "node",
      "args": ["D:/projects/richkobe-bookmarks/mcp-server/src/server.mjs"]
    }
  }
}
```

## 连接与配对

安装脚本将宿主发布到 `native-host/publish`，只写入当前用户的 `HKCU\Software\Microsoft\Edge\NativeMessagingHosts\com.remarks.bookmarks_mcp`。已有注册指向其他清单时，脚本会停止。清单 `host-manifest.json` 仅允许安装时指定的扩展来源。更新前先在 richkobe Bookmarks 关闭 MCP，更新脚本或扩展 ID 后重新运行安装命令。

关闭扩展的 MCP 开关即可断开连接，配对记录会保留。要切换 Edge 配置文件，先在旧配置文件关闭 MCP，移走并备份 `native-host/publish/paired-profile.txt`，再在目标配置文件开启 MCP。每次只能连接一个配置文件。若客户端设置了 `REMARKS_PROFILE_ID`，请同步更新或移除该覆盖值。

| 提示 | 处理办法 |
| --- | --- |
| `NOT_PAIRED` | 检查宿主注册、扩展 ID，并在目标配置文件里启用 MCP。 |
| `EXTENSION_DISCONNECTED` | 启动已配对的 Edge 配置文件，确认 richkobe Bookmarks 和 MCP 开关均已启用。 |
| `PROFILE_MISMATCH` | 检查已配对的配置文件和客户端覆盖值，按需重新配对。 |
| `REQUEST_TIMEOUT` | 先在扩展或 `remarks_list_proposals` 检查待审核提案，避免重复提交。 |

## 可用工具

| 工具 | 参数和用途 |
| --- | --- |
| `remarks_status` | 无参数，返回连接状态、待审核数和协议版本。 |
| `remarks_list_bookmarks` | 可用 `query`、`parentId` 筛选。`kind` 默认为 `bookmark`，传 `folder` 可查询目标文件夹的 ID。支持分页。 |
| `remarks_get_bookmark` | 用 `bookmarkId` 查询单条书签。 |
| `remarks_propose_bookmark_change` | 按下表提交变更，结果为提案回执。 |
| `remarks_list_proposals` | 仅列出 MCP 来源的提案。`status` 默认为 `pending`，传 `all` 可查看历史。支持分页。 |
| `remarks_cancel_proposal` | 用 `proposalId` 撤回待审核的 MCP 提案。 |

分页用 `offset` 和 `limit`。偏移量从 0 开始，最大 1,000,000。每页默认 50 条，可指定 1 至 100 条。

| `action` | 需要的字段 |
| --- | --- |
| `create` | `parentId`、`title`、`url` |
| `create-folder` | `parentId`、`title` |
| `rename` | 只用 `bookmarkId` 指定单条书签，省略 `bookmarkIds`。提供 `title` 或 `url`，也可以同时提供两者。 |
| `move` | `bookmarkId` 或 `bookmarkIds`，以及 `targetParentId` |
| `delete` | `bookmarkId` 或 `bookmarkIds`，以及 `confirmDelete: true`。仍需在扩展内确认删除。 |

批量移动和删除每次最多 20 项。提案回执仅包含 `id`、`action`、`status`、`createdAt`、`updatedAt`、`count` 和可选的 `succeededCount`。

## 数据范围与协议

服务只提供书签和提案操作，不读取浏览历史或 AI 服务商配置。新增书签和修改网址只接受无嵌入凭据的 HTTP(S) 地址，编码前后均不可超过 2048 个字符。提交时保留查询参数和片段供用户审核。读出的 URL 只含源和路径，凭据、查询参数和片段均已移除。无效地址或其他协议的 URL 返回 `null`。书签标题、文件夹路径和 URL 路径仍可能含有个人信息，仅向可信客户端授权。

MCP 客户端通过标准输入输出启动 Node 服务。每次调用通过 Windows 当前用户命名管道 `ReMarks.Bookmarks.MCP.v1` 连接原生宿主，宿主通过 Edge Native Messaging 与扩展通信，无需监听网络端口。配对用于区分 Edge 配置文件，同一 Windows 用户的其他本地进程也可访问该管道。

管道与 Native Messaging 均使用 4 字节小端长度加 UTF-8 JSON，每帧正文最多 1 MiB。消息包含 `type`、`id`、`method` 和对象 `payload`，失败响应以 `error` 对象携带 `code` 和 `message`。扩展先发 `mcp.host.hello`，管道客户端先发 `mcp.pipe.hello`，两者都使用 `protocolVersion: 1` 及 UUID 格式的 `profileId`。业务方法前缀为 `mcp.bookmarks.`，依次为 `status`、`list`、`get`、`propose`、`proposals.list` 和 `proposals.cancel`。连接等待约 1.5 秒，宿主等待扩展响应最多 30 秒，超时后不会自动重发提案。

## 测试

在 `mcp-server` 目录执行 `corepack pnpm@10.25.0 test`。Windows 集成测试通过安装脚本的 `-NoRegister` 选项将宿主构建到 `native-host/bin/staging`，使用独立管道和模拟的 Edge 原生消息验证配对、来源限制、并发请求、断开处理及 SDK 输出。测试不写入真实宿主注册，也不需要读取真实书签。
