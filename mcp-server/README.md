# richkobe Bookmarks 本机 MCP 服务

通过 Windows Edge 的 MCP 页面连接本机助手，或授权同一 IPv4 私有子网内的其他电脑直连。助手只能读取书签或提交待审提案，不能批准、撤回或执行其他来源的提案。删除和修改网址仍需 Edge 用户二次确认。

## 安装和首次连接

正式使用不需要 Node.js 或 .NET 运行时。Windows x64 安装器已内置运行所需文件。若需自行从源码部署，再使用开发者命令。

1. 将 Edge/Chrome 扩展 ZIP 解压到固定目录。在 `edge://extensions` 开启「开发人员模式」，选择「加载解压缩的扩展」并选中解压目录。
2. 双击 `richkobe-Bookmarks-MCP-Setup.exe` 安装本机宿主。安装仅作用于当前 Windows 用户，不要求管理员权限。保留扩展原生 ID 以便宿主只信任此扩展。
3. 打开扩展的「MCP 连接 → 本机连接」，点击「连接浏览器」，按 Edge 提示允许与本机应用通信。状态变为「已连接」后，可直接在 MCP 页面点击「测试连接」。
4. 选择「通用 JSON」或「Codex TOML」，点击「复制完整配置」并添加到 MCP 客户端，重新加载服务后调用 `remarks_status`。只需连接 Magpie 中已配置的助手，无需再次添加。JSON 区还提供复制命令/参数；写入剪贴板被拒绝时会自动选中配置供 `Ctrl+C`。
5. MCP 配置路径变化后，请回到 MCP 页面重新复制配置。可更新扩展和宿主，但请勿删除已存放的旧配对文件或用户数据。

源码开发与自建部署需要 Node.js 20 或更高版本、pnpm 10.25.0 和 .NET 10 SDK。安装成 Windows x64 应用程序还需要 Inno Setup 6；一般使用者直接运行发布的 MCP 安装器即可，无需准备这些开发工具。

在仓库根目录构建扩展，在 `edge://extensions` 开启开发人员模式并加载 `dist`：

```powershell
npm run build:all
```

再从 `mcp-server` 目录运行：

```powershell
corepack pnpm@10.25.0 install --ignore-workspace --frozen-lockfile
powershell -NoProfile -ExecutionPolicy Bypass -File .\install-edge-host.ps1 -ExtensionId bkkpcjmbhiobnamokngmiclpmfepmhom
```

在要配对的 Edge 配置文件里打开扩展的 MCP 页面并连接浏览器。第一个成功连接的配置文件自动配对。使用 Magpie 已配置的 `stdio` 服务即可；其他客户端可在页面复制 JSON 或 Codex TOML 配置，重新加载服务后调用 `remarks_status`。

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

构建 Windows 安装器和独立连接器时，可在仓库根目录调用打包脚本。Node 目录中需要包含官方 `node.exe` 和 `LICENSE`，`BuildNumber` 是本次安装器构建号。

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\mcp-server\packaging\build.ps1 `
  -OutputDirectory "D:\releases\richkobe-Bookmarks" `
  -NodeDirectory "D:\tools\node-v24" `
  -BuildNumber 2
```

在 MCP 连接页断开本机连接会关闭 Edge 通道并撤销可选权限，配对记录保留。客户端命令可由宿主自动检测，也可导入用户选择的 `local-config.json`。本机路径涉及当前安装位置，直接从页面复制配置最可靠。

## 局域网连接

局域网共享默认关闭，不会因安装、登录或重启自动启动。请确保主机与客户端电脑位于同一受信任的 IPv4 私有子网，且 Edge 及配对配置文件保持运行。

1. 主机打开「MCP 连接 → 局域网连接」，选择当前私有 IPv4 地址和端口，再明确点击「开启共享」。仅服务绑定的同一子网可以访问。
2. 点击「添加设备」并填写唯一设备名。授权令牌只提供一次，主机只保存令牌摘要；遗失或暴露时，应立即在「已授权设备」撤销。
3. 每台设备的授权均绑定独立令牌和按 IPv4 地址签发的 365 天自签名 TLS 证书。可选「HTTPS 直连」并导出证书，在另一台电脑的 MCP 客户端信任该证书，核对 SHA-256 指纹后粘贴完整 JSON/TOML；或选「配套连接器」，下载授权配置并安全传送到目标电脑。
4. 解压连接器 ZIP 到固定目录，把授权 JSON 拖到 `setup.cmd`，或者复制 JSON 后由用户双击脚本。脚本仅在本次主动导入时读取剪贴板，校验地址与证书指纹，并在目标电脑当前用户目录保存授权，再复制生成的 JSON 或 Codex TOML。授权 JSON 及含令牌的连接配置务必保密，导入后移除传输副本。停止共享、Edge 退出或主机睡眠都会切断访问。

连接器无需目标电脑另装 Node.js。它通过 stdio 转发 MCP 请求。远端仅提供 `remarks_status`、`remarks_list_bookmarks`、`remarks_get_bookmark` 和 `remarks_propose_bookmark_change` 四项工具，不提供本机提案列表、撤回或审批。直连客户端必须支持为该服务信任指定的 TLS 证书；IP 地址更换或证书到期后需重新授权并导入。仅在可信私有网络使用，不要在公共 Wi-Fi 或不受信任的子网启用。

局域网回归使用独立 Edge、虚构书签、loopback 地址和测试自签名证书验证授权、工具调用和撤销；未在不同物理设备之间验证真实网络、防火墙和 AI 客户端 TLS 配置。首次配对的 Edge 系统权限提示和另一台设备的证书信任均需使用者亲自完成。

## 连接与配对

源码安装脚本将宿主发布到 `native-host/publish`。正式安装器部署到当前用户的 Programs 目录，并只写当前用户的 `HKCU\Software\Microsoft\Edge\NativeMessagingHosts\com.remarks.bookmarks_mcp`。清单 `host-manifest.json` 仅允许 richkobe Bookmarks 扩展来源。安装器保留可恢复的先前注册。浏览器扩展 ID 不匹配、注册被其他程序替换或 Edge 权限被撤销时，本机连接无法建立。

每次只能连接一个 Edge 配置文件。目标 Edge 配置文件会在首次授权后配对，并应保持运行。切换配置文件前先在旧配置文件断开 MCP；更换配对或覆盖值时，请先妥善备份配对记录并与对应的 MCP 客户端设置一并核对，避免丢失现有设备授权。

| 提示 | 处理办法 |
| --- | --- |
| `NOT_PAIRED` | 检查宿主注册、扩展 ID，并在目标配置文件里启用 MCP。 |
| `EXTENSION_DISCONNECTED` | 启动已配对的 Edge 配置文件，打开 richkobe Bookmarks 的 MCP 连接页并确认已连接。 |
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

本机 MCP 客户端通过标准输入输出启动 Node 服务；每次调用经 Windows 当前用户命名管道 `ReMarks.Bookmarks.MCP.v1` 连接原生宿主，宿主通过 Edge Native Messaging 与扩展通信。本机通道不监听网络端口。局域网服务是独立进程，仅在扩展页面经用户显式开启后按所选私有 IPv4 地址绑定 HTTPS；配对用于区分 Edge 配置文件，同一 Windows 用户的其他本地进程也可访问命名管道。

管道与 Native Messaging 均使用 4 字节小端长度加 UTF-8 JSON，每帧正文最多 1 MiB。消息包含 `type`、`id`、`method` 和对象 `payload`，失败响应以 `error` 对象携带 `code` 和 `message`。扩展先发 `mcp.host.hello`，管道客户端先发 `mcp.pipe.hello`，两者都使用 `protocolVersion: 1` 及 UUID 格式的 `profileId`。业务方法前缀为 `mcp.bookmarks.`，依次为 `status`、`list`、`get`、`propose`、`proposals.list` 和 `proposals.cancel`。连接等待约 1.5 秒，宿主等待扩展响应最多 30 秒，超时后不会自动重发提案。

## 测试

在 `mcp-server` 目录执行 `corepack pnpm@10.25.0 test`。Windows 集成测试通过安装脚本的 `-NoRegister` 选项将宿主构建到 `native-host/bin/staging`，使用独立管道和模拟的 Edge 原生消息验证配对、来源限制、并发请求、断开处理及 SDK 输出。测试不写入真实宿主注册，也不需要读取真实书签。
