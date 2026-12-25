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

| 路徑 | 角色 |
|------|------|
| `embedded/src/index.html` | HTML 外殼 — 面板、登入彈窗、供 JS 使用的元素 ID |
| `embedded/src/index.js` | **所有執行期行為**（987 行，由 webpack 打包） |
| `embedded/src/menu.js` | 選單列外部連結（韌體儲存庫、WebUI 儲存庫、wiki） |
| `embedded/src/style.css` | 樣式，於建置時抽出並內嵌 |
| `embedded/config/webpack.prod.js` | 正式版建置 → 單一內嵌 HTML → `dist/index.html.gz` |
| `embedded/config/webpack.dev.js` | 開發伺服器設定（`npm run dev`） |
| `embedded/config/server.js` | 本機開發後端（express + express-ws，模擬韌體 API） |
| `embedded/config/buildassets.js` | 建置後：將 favicon 壓縮為 gzip，並把 `index.html.gz` 複製到 `main/embedded/` |
| `embedded/tools/format_sources.py` | 原始碼格式化輔助工具 |

---

## 啟動順序（`[ESP800]` 探索）

1. `window.onload` 會接上所有事件監聽器，然後呼叫 `getFWData()`。
2. `getFWData()` issues `GET /command?cmd=[ESP800]json=YES version=3.0.0.a6 time=<PC time>`.
3. `processFWJson()` 會驗證 `{status, cmd, data}` 封套格式，然後依 `json.data` 設定網頁介面：
   - `Authentication == "Enabled"` → 顯示登入連結
   - `FWVersion` → 版本標籤（點擊會開啟 `/config`）
   - `FlashFileSystem` / `SDConnection` → 顯示檔案面板（若無燒錄檔案系統則退回 `/sdfiles`）
   - `WebUpdate` → 顯示韌體更新面板；`WebUpdateResources` → 顯示 UI 資源目標選取器
   - `HostPath`、`Hostname`（→ `document.title`）、`RadioMode`（強制入口偵測 → 「環境受限」警告）
4. WebSocket 初始化（如下所述），接著由 `SendFileCommand("list", "all")` 填入檔案瀏覽器。

---

## 功能區域

### 終端機主控台
- 可收合的面板；輸入 `GET /command?cmd=<text>`；回應透過 `processCmdJson` 轉譯（JSON 會格式化顯示，其餘為原始文字；`ESP3D says: command forwarded` 會被過濾掉）。
- 最近 **300 行**的環形緩衝區，可選自動捲動。

### 檔案瀏覽器
- 端點：`GET <fspath>?action=<list|delete|createdir|deletedir>&filename=...&path=...`，其中 `fspath` 為 `/files`（燒錄）或 `/sdfiles`（SD 備援）。
- 轉譯狀態列（總量／已用／佔用率）、目錄（大小 `-1`）再接檔案，以不區分大小寫的方式排序；透過 `currentPath` 導覽、"Up.." 項目，以及需確認的單項刪除。
- 點擊檔案會在新分頁中開啟。若在 `HostPath` 偵測到 `index.html(.gz)`，則會顯示 **WebUI 連結**（通往完整 ESP3D-WEBUI 的入口）。
- 多檔案上傳：以 `FormData` 送出 `POST <fspath>` — 每個檔案前面都有一個 `<path><name>S` 欄位帶有其大小，讓韌體能檢查完整性；進度條透過 `upload.progress` 顯示。

### 韌體與 UI 資源更新
- `POST /updatefw`（韌體 OTA）或 `POST /updatefw?partition=ui_resources`（資源分割區），使用相同的大小前置 `FormData` 契約。
- 韌體成功 → 倒數（40 秒）後重新載入頁面；資源成功 → "Please restart device"。

### Authentication
- 模態登入：`POST /login`，表單欄位為 `USER` / `PASSWORD` / `SUBMIT=yes`；任何位置出現 HTTP **401** 都會觸發 `handle401()`（重新顯示模態視窗、隱藏所有面板）。請參閱[身分驗證](authentication.md)。

### WebSocket channel
- **非同步模式**（預設）：`ws(s)://<same host>/ws`，子通訊協定 `webui-v3` — 由 [websocket_server](websocket_server.md) 處理。
- **同步（舊版）模式**：`ws://<WebSocketIP>:<WebSocketPort>`，取自 `[ESP800]` 欄位。
- 二元訊框會解碼為文字並附加至主控台；文字控制訊息：`currentID`（工作階段 ID）、`activeID`（若其他使用者端接管則將頁面踢出）、`ERROR`（中止進行中的上傳）。
- 未乾淨關閉／錯誤 → `finalizeServerDisconnect()`（隱藏 UI，將標題標記為 "(disconnected)"）；乾淨關閉 → 3 秒後嘗試重新連線。

### 強制入口網站偵測
`isLimitedEnvironment()` 會在 `RadioMode == "AP"` 時，將頁面主機與已知的連線檢查網域（Android/Apple/Microsoft）進行比對，並提醒使用者改用開發板的實際 IP 來瀏覽。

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
