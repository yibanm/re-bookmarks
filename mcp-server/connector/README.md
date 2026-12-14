# richkobe Bookmarks 局域网连接器

供另一台电脑上支持 stdio 的 AI 助手使用。主机需保持 Edge 运行并开启局域网共享。每台电脑请单独添加授权。

1. 把连接器压缩包解压到固定位置。若包内没有 `node.exe`，请安装 Node.js 20 或更新版本。
2. 在主机的「MCP 连接 → 局域网连接」添加新设备。将含授权的连接器 JSON 文件安全地传到这台电脑，拖到 `setup.cmd` 上。也可以在本机复制整段连接器 JSON 后双击 `setup.cmd`。只有这次导入操作会读取剪贴板。
3. 核对屏幕显示的主机地址和证书指纹。与主机一致后，按 J 复制通用 JSON，或按 T 复制 Codex TOML。将配置合并到助手已有的 MCP 设置。配置里只包含本机启动路径。
4. 重启助手并调用 `remarks_status`。若显示已连接，即可查询书签和提交提案。所有提案都由主机用户审核。

命令行用户也可以运行 `node connector.mjs --setup 文件路径.json`，再复制显示的配置。导入时只验证地址、证书格式与指纹，实际连接由助手发起。证书限连接器使用，主机地址或证书变更后请重新导入授权。

连接器将授权保存在当前用户的 `%LOCALAPPDATA%\richkobe Bookmarks\Connector\device.json`，非 Windows 系统默认保存在 `~/.config/richkobe Bookmarks/Connector/device.json`。请妥善保管该文件，导入后清理传输副本和剪贴板。再次导入会替换原授权。停止使用时在主机撤销此设备，并移除助手中的服务及本机授权文件。
