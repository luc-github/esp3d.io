---
title: "embedded_webui"
---

# embedded_webui

## 概述

**embedded_webui** 模組（`embedded/`）是最精簡的內建網頁，由 [http_service](http_service.md) 直接從 ESP32 的 flash 提供。當裝置上未安裝完整的 ESP3D-WEBUI 3.0 套件時，它會提供一個免安裝的備援介面——終端機主控台、檔案總管，以及韌體／資源更新。

它是一個純 JavaScript/webpack 專案（不使用任何框架），刻意維持極小的體積：正式版建置會產出**單一 gzipped `index.html`**，必須**保持在 15 KB 以下**、**完全離線**可用，且**不載入任何外部資源**。目前頁面版本：`3.0.0.a6`。

> **上層模組：**[Network_&_Web_Services](Network_and_Web_Services.md)——此頁面由韌體的 HTTP 伺服器從 `main/embedded/index.html.gz` 提供，並使用其 REST/WebSocket 端點。

---

## 架構總覽

```mermaid
flowchart LR
    subgraph Browser["瀏覽器"]
        PAGE["index.html + index.js\n（單一捆綁包）"]
    end

    subgraph Firmware["ESP32 韌體"]
        HTTP["http_service\nHTTP 伺服器"]
        CMD["esp3d_commands\n[ESP800] / /command"]
        FS["filesystem\nFlash 檔案系統 / SD"]
        UPD["update_service\nOTA + ui_resources"]
        WSS["websocket_server\n/ws 端點"]
        AUTH["authentication\n/login"]
    end

    PAGE -->|"GET /command?cmd=[ESP800]"| CMD
    PAGE -->|"GET/POST /files · /sdfiles"| FS
    PAGE -->|"POST /updatefw"| UPD
    PAGE -->|"ws://host/ws（非同步）"| WSS
    PAGE -->|"POST /login"| AUTH
    HTTP -->|"提供 index.html.gz"| PAGE
```

---

## 原始碼結構

| Path | Role |
|------|------|
| `embedded/src/index.html` | HTML shell — panels, login modal, element IDs used by the JS |
| `embedded/src/index.js` | **All runtime behavior** (987 lines, bundled by webpack) |
| `embedded/src/menu.js` | Top-menu external links (firmware repo, WebUI repo, wiki) |
| `embedded/src/style.css` | Styles, extracted and inlined at build time |
| `embedded/config/webpack.prod.js` | Production build → single inlined HTML → `dist/index.html.gz` |
| `embedded/config/webpack.dev.js` | Dev server config (`npm run dev`) |
| `embedded/config/server.js` | Local dev backend (express + express-ws, mocks the firmware API) |
| `embedded/config/buildassets.js` | Post-build: gzips favicon, copies `index.html.gz` into `main/embedded/` |
| `embedded/tools/format_sources.py` | Source formatting helper |

---

## 啟動順序（`[ESP800]` 探索）

1. `window.onload` wires all event listeners, then calls `getFWData()`.
2. `getFWData()` issues `GET /command?cmd=[ESP800]json=YES version=3.0.0.a6 time=<PC time>`.
3. `processFWJson()` validates the `{status, cmd, data}` envelope, then configures the UI from `json.data`:
   - `Authentication == "Enabled"` → show login link
   - `FWVersion` → version label (click opens `/config`)
   - `FlashFileSystem` / `SDConnection` → show file panel (falls back to `/sdfiles` when no flash FS)
   - `WebUpdate` → show firmware update panel; `WebUpdateResources` → show the UI-resources target selector
   - `HostPath`, `Hostname` (→ `document.title`), `RadioMode` (captive-portal detection → "limited environment" warning)
4. WebSocket bootstrap (see below), then `SendFileCommand("list", "all")` populates the file browser.

---

## 功能區域

### 終端機主控台
- Collapsible panel; input `GET /command?cmd=<text>`; response rendered via `processCmdJson` (JSON pretty-printed, raw text otherwise; `ESP3D says: command forwarded` is filtered out).
- Ring buffer of the last **300 lines**, optional auto-scroll.

### 檔案瀏覽器
- Endpoint: `GET <fspath>?action=<list|delete|createdir|deletedir>&filename=...&path=...` where `fspath` is `/files` (flash) or `/sdfiles` (SD fallback).
- Renders status bar (total/used/occupation meter), directories (size `-1`) then files, sorted case-insensitively; navigation via `currentPath`, "Up.." entry, per-item delete with confirm.
- Clicking a file opens it in a new tab. If `index.html(.gz)` is detected at `HostPath`, the **WebUI link** is revealed (gateway to the full ESP3D-WEBUI).
- Multi-file upload: `POST <fspath>` with `FormData` — each file is preceded by a `<path><name>S` field carrying its size so the firmware can verify completeness; progress bar via `upload.progress`.

### 韌體與 UI 資源更新
- `POST /updatefw` (firmware OTA) or `POST /updatefw?partition=ui_resources` (resources partition), with the same size-prefix `FormData` contract.
- Firmware success → countdown (40 s) then page reload; resources success → "Please restart device".

### Authentication
- Modal login: `POST /login` with `USER` / `PASSWORD` / `SUBMIT=yes` form fields; HTTP **401** anywhere triggers `handle401()` (re-shows modal, hides all panels). See [authentication](authentication.md).

### WebSocket channel
- **Asynchronous mode** (default): `ws(s)://<same host>/ws`, sub-protocol `webui-v3` — handled by [websocket_server](websocket_server.md).
- **Synchronous (legacy) mode**: `ws://<WebSocketIP>:<WebSocketPort>` from the `[ESP800]` fields.
- Binary frames are decoded to text and appended to the console; text control messages: `currentID` (session id), `activeID` (kicks the page if another client took over), `ERROR` (aborts an ongoing upload).
- Unclean close / error → `finalizeServerDisconnect()` (hides UI, marks title "(disconnected)"); clean close → reconnect attempt after 3 s.

### Captive-portal detection
`isLimitedEnvironment()` checks the page host against known connectivity-check domains (Android/Apple/Microsoft) when `RadioMode == "AP"` and warns the user to browse the board's real IP instead.

---

## 建置流程

```bash
npm run build   # = npm run pack && npm run convert-assets
```

1. **`pack`**——webpack 正式版建置：Babel（`preset-env` + core-js）、CSS 抽離、`HtmlWebpackPlugin` + 內嵌 script/css 外掛 → 單一 HTML 檔案、最小化，接著 `CompressionPlugin` → `dist/index.html.gz`。
2. **`convert-assets`**——`buildassets.js` 會將 favicon 壓縮為 gzip，並把 `index.html.gz` 複製到 **`main/embedded/index.html.gz`**，供韌體 HTTP 伺服器取用。

開發：`npm run dev` 會執行 webpack-dev-server，以及 express 模擬後端（`config/server.js`）。

---

## 相依性

| 取用項目 | 提供者是 |
|---|---|
| `[ESP800]` JSON 功能、`/command` | [esp3d_commands](esp3d_commands.md)、[gcode_host](gcode_host.md) |
| HTTP 伺服器、靜態檔案服務 | [http_service](http_service.md) |
| `/ws` 非同步 WebSocket | [websocket_server](websocket_server.md) |
| `/login`、401 流程 | [authentication](authentication.md) |
| `/files`、`/sdfiles` 操作 | [filesystem](filesystem.md) |
| `/updatefw` OTA + 資源分割區 | [update_service](update_service.md) |

## 相關設計文件（程式碼庫）

- [Embedded WebUI——功能清單](https://github.com/luc-github/ESP3D-X/blob/main/docs/embedded/embedded_webui_function_inventory.md)
- [Embedded WebUI——建置流程與 JSON/API 契約](https://github.com/luc-github/ESP3D-X/blob/main/docs/embedded/embedded_webui_build_and_json_flow.md)
- [Embedded WebUI——重寫風險與反模式](https://github.com/luc-github/ESP3D-X/blob/main/docs/embedded/embedded_webui_rewrite_risks_and_antipatterns.md)
- [docs/embedded README](https://github.com/luc-github/ESP3D-X/blob/main/docs/embedded/README.md)


## 設計文件（程式碼庫）

- [compression-support](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/compression-support.md)
