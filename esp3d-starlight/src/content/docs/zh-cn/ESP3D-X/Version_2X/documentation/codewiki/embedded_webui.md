---
title: "embedded_webui"
---

# embedded_webui

## 概述

**embedded_webui** 模块（`embedded/`）是最小的内置网页，由 [http_service](http_service.md) 直接从 ESP32 闪存提供。当设备上未安装完整的 ESP3D-WEBUI 3.0 包时，它提供一个零安装的备用界面——终端控制台、文件浏览器以及固件/资源更新。

它是一个纯 JavaScript/webpack 项目（不使用框架），刻意保持极小：生产构建生成**单个 gzip 压缩的 `index.html`**，必须**小于 15 KB**，可**完全离线**运行，且**不加载任何外部资源**。当前页面版本：`3.0.0.a6`。

> **父模块：** [Network_&_Web_Services](Network_and_Web_Services.md) —— 该页面由固件 HTTP 服务器从 `main/embedded/index.html.gz` 提供，并调用其 REST/WebSocket 端点。

---

## 架构概述

```mermaid
flowchart LR
    subgraph Browser["浏览器"]
        PAGE["index.html + index.js\n（单体打包）"]
    end

    subgraph Firmware["ESP32 固件"]
        HTTP["http_service\nHTTP 服务器"]
        CMD["esp3d_commands\n[ESP800] / /command"]
        FS["filesystem\n闪存文件系统 / SD"]
        UPD["update_service\nOTA + ui_resources"]
        WSS["websocket_server\n/ws 端点"]
        AUTH["authentication\n/login"]
    end

    PAGE -->|"GET /command?cmd=[ESP800]"| CMD
    PAGE -->|"GET/POST /files · /sdfiles"| FS
    PAGE -->|"POST /updatefw"| UPD
    PAGE -->|"ws://host/ws（异步）"| WSS
    PAGE -->|"POST /login"| AUTH
    HTTP -->|"提供 index.html.gz"| PAGE
```

---

## 源码结构

| 路径 | 作用 |
|------|------|
| `embedded/src/index.html` | HTML 外壳 —— 面板、登录模态框、JS 使用的元素 ID |
| `embedded/src/index.js` | **所有运行时行为**（987 行，由 webpack 打包） |
| `embedded/src/menu.js` | 顶部菜单的外部链接（固件仓库、WebUI 仓库、wiki） |
| `embedded/src/style.css` | 样式，在构建时提取并内联 |
| `embedded/config/webpack.prod.js` | 生产构建 → 单个内联 HTML → `dist/index.html.gz` |
| `embedded/config/webpack.dev.js` | 开发服务器配置（`npm run dev`） |
| `embedded/config/server.js` | 本地开发后端（express + express-ws，模拟固件 API） |
| `embedded/config/buildassets.js` | 构建后处理：压缩 favicon，将 `index.html.gz` 复制到 `main/embedded/` |
| `embedded/tools/format_sources.py` | 源码格式化辅助工具 |

---

## 启动流程（`[ESP800]` 发现）

1. `window.onload` 绑定所有事件监听器，然后调用 `getFWData()`。
2. `getFWData()` issues `GET /command?cmd=[ESP800]json=YES version=3.0.0.a6 time=<PC time>`.
3. `processFWJson()` 校验 `{status, cmd, data}` 信封，然后根据 `json.data` 配置界面：
   - `Authentication == "Enabled"` → 显示登录链接
   - `FWVersion` → 版本标签（点击打开 `/config`）
   - `FlashFileSystem` / `SDConnection` → 显示文件面板（无闪存文件系统时回退到 `/sdfiles`）
   - `WebUpdate` → 显示固件更新面板；`WebUpdateResources` → 显示 UI 资源目标选择器
   - `HostPath`、`Hostname`（→ `document.title`）、`RadioMode`（强制门户检测 → “受限环境”警告）
4. WebSocket 引导（见下文），随后 `SendFileCommand("list", "all")` 填充文件浏览器。

---

## 功能区域

### 终端控制台
- 可折叠面板；输入 `GET /command?cmd=<text>`；响应通过 `processCmdJson` 渲染（JSON 美化输出，其他情况为原始文本；`ESP3D says: command forwarded` 会被过滤掉）。
- 最近 **300 行**的环形缓冲区，可选自动滚动。

### 文件浏览器
- 端点：`GET <fspath>?action=<list|delete|createdir|deletedir>&filename=...&path=...`，其中 `fspath` 为 `/files`（闪存）或 `/sdfiles`（SD 回退）。
- 渲染状态栏（总量/已用/占用率仪表）、目录（大小为 `-1`）然后文件，按不区分大小写排序；通过 `currentPath` 导航、“Up..” 条目、逐项删除并确认。
- 点击文件会在新标签页中打开。如果在 `HostPath` 检测到 `index.html(.gz)`，则显示 **WebUI 链接**（通往完整 ESP3D-WEBUI 的入口）。
- 多文件上传：使用 `FormData` 的 `POST <fspath>` —— 每个文件前都有一个 `<path><name>S` 字段携带其大小，以便固件校验完整性；进度条通过 `upload.progress` 显示。

### 固件与 UI 资源更新
- `POST /updatefw`（固件 OTA）或 `POST /updatefw?partition=ui_resources`（资源分区），使用相同的带大小前缀的 `FormData` 约定。
- 固件成功 → 倒计时（40 秒）后重新加载页面；资源成功 → "请重启设备"。

### Authentication
- 模态登录：`POST /login`，表单字段为 `USER` / `PASSWORD` / `SUBMIT=yes`；任何位置返回 HTTP **401** 都会触发 `handle401()`（重新显示模态框，隐藏所有面板）。参见[身份验证](authentication.md)。

### WebSocket channel
- **异步模式**（默认）：`ws(s)://<same host>/ws`，子协议 `webui-v3` —— 由 [websocket_server](websocket_server.md) 处理。
- **同步（旧版）模式**：使用 `[ESP800]` 字段中的 `ws://<WebSocketIP>:<WebSocketPort>`。
- 二进制帧会被解码为文本并追加到控制台；文本控制消息：`currentID`（会话 id）、`activeID`（当其他客户端接管时踢出当前页面）、`ERROR`（中止正在进行的上传）。
- 非正常关闭 / 错误 → `finalizeServerDisconnect()`（隐藏界面，将标题标记为"(已断开)"）；正常关闭 → 3 秒后尝试重连。

### 强制门户检测
当 `RadioMode == "AP"` 时，`isLimitedEnvironment()` 会将页面主机名与已知的连通性检查域名（Android/Apple/Microsoft）进行比对，并提醒用户改为访问开发板的真实 IP。

---

## 构建流水线

```bash
npm run build   # = npm run pack && npm run convert-assets
```

1. **`pack`** —— webpack 生产构建：Babel（`preset-env` + core-js）、CSS 提取、`HtmlWebpackPlugin` + 内联 script/css 插件 → 单个 HTML 文件并压缩，然后由 `CompressionPlugin` → `dist/index.html.gz`。
2. **`convert-assets`** —— `buildassets.js` 对 favicon 进行 gzip 压缩，并将 `index.html.gz` 复制到 **`main/embedded/index.html.gz`**，供固件 HTTP 服务器读取。

开发：`npm run dev` 会运行 webpack-dev-server 以及 express 模拟后端（`config/server.js`）。

---

## 依赖

| 使用 | 提供方 |
|---|---|
| `[ESP800]` JSON 功能声明、`/command` | [esp3d_commands](esp3d_commands.md)、[gcode_host](gcode_host.md) |
| HTTP 服务器、静态文件服务 | [http_service](http_service.md) |
| `/ws` 异步 WebSocket | [websocket_server](websocket_server.md) |
| `/login`、401 流程 | [authentication](authentication.md) |
| `/files`、`/sdfiles` 操作 | [filesystem](filesystem.md) |
| `/updatefw` OTA + 资源分区 | [update_service](update_service.md) |

## 相关设计文档（仓库）

- [嵌入式 WebUI —— 功能清单](https://github.com/luc-github/ESP3D-X/blob/main/docs/embedded/embedded_webui_function_inventory.md)
- [嵌入式 WebUI —— 构建流程与 JSON/API 契约](https://github.com/luc-github/ESP3D-X/blob/main/docs/embedded/embedded_webui_build_and_json_flow.md)
- [嵌入式 WebUI —— 重写风险与反模式](https://github.com/luc-github/ESP3D-X/blob/main/docs/embedded/embedded_webui_rewrite_risks_and_antipatterns.md)
- [docs/embedded README](https://github.com/luc-github/ESP3D-X/blob/main/docs/embedded/README.md)


## 设计文档（仓库）

- [compression-support](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/compression-support.md)
