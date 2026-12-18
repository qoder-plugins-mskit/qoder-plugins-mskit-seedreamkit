# 在 Qoder 中测试

本压缩包包含两个已构建的 MCP 服务和 Windows、macOS 和 Linux 的 Sharp 运行依赖（x64 / ARM64，Linux 包含 glibc 和 musl）。

## 打开项目

首次进入工作台时，点击“新建项目”并选择空文件夹，工作台会创建 seedream.project.json 和 .seedream。点击“打开项目”可选择已包含 seedream.project.json 的目录。让 Agent 调用 bitmap_workspace 查询 current，确认 workingDirectory 与所选路径一致。切换目录后重开，核对标签页和图层。

## 安装

1. 将 ZIP 解压到 Qoder 的插件目录，确保 `mskit-seedream-5.10.13/.claude-plugin/plugin.json` 存在。
2. 在 Qoder 中重新加载插件，并确认两个 MCP 服务正常启动。
3. 保留压缩包内的 node-server/node_modules 目录。Sharp 按本机系统和架构自动加载，无需执行 npm install。macOS 和 Windows 可使用“浏览”选择文件夹，取消后保留当前项目。Linux 可直接输入项目的完整路径。

## 导出图片

使用“导出图片”时，默认由位图服务分块接收并保存至系统下载目录。导出窗口显示传输进度，完成后底部状态栏显示实际保存路径。遇到重名时会自动加序号。

## MCP 入口

- 生成服务器：`scripts/mskit-mcp-seedream.js`
- 位图工作台：`scripts/mskit-seedream-bitmap.js`

## 重新打包

开发时请在独立副本安装开发依赖。重新打包需要 Node.js、tar，首次需联网读取锁文件指定的原生依赖。校验 SHA-512 后缓存到 releases/runtime-cache。在仓库根目录执行：

```bash
node scripts/package.mjs
```

产物默认写入 `releases/mskit-seedream-<version>-universal.zip`。包含跨平台运行依赖、Konva、独立预览页、两个 MCP 服务和源码。

## 5.10.13 标签页切换回归

打开三个多图层标签页，快速点击 A → B → C 和 A → B → A。等待至少两轮后台刷新，确认高亮、画布和图层列表均对应最后一次点击的标签页。切换失败时应显示错误，并能再次点击重试。
