---
title: "UI Studio — 開發者自訂工具"
---

# UI Studio — 開發者自訂工具

`tools/ui_studio/` 是一個**本機 Flask 網頁應用程式**，提供開發者與終端使用者一個
瀏覽器介面的 GUI，用來自訂燒錄在 pendant 的 `ui_resources` Flash 分割區中的三種 UI 資源：
**主題色彩**、**圖片**與**字型**。

它完全在開發者的機器上執行——不需要雲端，也不需要連接裝置。編輯完成後，它會產出
[UI resources pipeline](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) 所使用的產物：

| 輸出產物 | 放置位置 |
|---|---|
| `esp3dtheme.ini` | SD 卡根目錄 → 開機時套用；或存入套件中以進行完整重建 |
| `<name>.bin` | SD 卡，用於單一圖片補丁 |
| `<name>.fnt` | SD 卡，用於單一字型補丁 |
| `ui_resources.bin` | 透過 USB 寫入 Flash（完整重建，包含所有自訂內容） |

> **相關文件**
> - [UI Resources 開發參考](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) — 二進位格式、分割區配置、更新機制
> - [Theme Palette 參考](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) — 全部 26 個語意 token、各主題的數值、RGBA 格式
> - [UI 樣式指南](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) — LVGL `ThemeStyles`、`apply*` 函式、各畫面清單
> - [UI Resources 自訂（使用者文件）](https://github.com/luc-github/ESP3D-X/blob/main/docs/user%20documentation/ui_resources_customization.md) — 給終端使用者的 SD 套件指南

---

## 架構總覽

```mermaid
graph TB
    subgraph Browser["瀏覽器（localhost:5000）"]
        direction TB
        TabColors["顏色分頁<br/>（main.js）"]
        TabImages["圖片分頁<br/>（images.js）"]
        TabFonts["字型分頁<br/>（fonts.js）"]
        KitBar["套件列<br/>（kit.js - 共用）"]
    end

    subgraph Server["Flask 伺服器（app.py + kit_api.py）"]
        direction TB
        AppPy["app.py<br/>Colors API + 頁面轉譯"]
        KitApi["kit_api.py Blueprint<br/>/api/kit/*"]
    end

    subgraph Filesystem["開發者機器"]
        RepoResources["repo/resources/<br/>（預覽用 TTF 字型）"]
        ThemeIniFiles["docs/ui_resources/theme-*.ini<br/>（預設調色盤）"]
        StandaloneDir["tools/ui_studio/standalone/<br/>（esp3d_ui_simulator.html）"]
        KitDir["ui_resources_kit/<br/>（使用者提供）"]
        CustomDir["kit/custom/<br/>（暫存的覆寫）"]
        DefaultsDir["kit/defaults/<br/>（原始資源）"]
        ManifestJSON["kit/ui_resources_manifest_*.json"]
        KitScripts["kit/*.py<br/>（隨附指令碼）"]
    end

    subgraph Outputs["產生的產出物"]
        ThemeIni["esp3dtheme.ini"]
        PatchBin["name.bin（影像修補）"]
        PatchFnt["name.fnt（字型修補）"]
        FullBin["ui_resources.bin（完整重建）"]
    end

    TabColors -- "POST /api/colors/import<br/>POST /api/export" --> AppPy
    TabImages -- "GET|POST|DELETE /api/kit/override<br/>POST /api/kit/generate_one" --> KitApi
    TabFonts -- "POST /api/kit/convert_font<br/>POST /api/kit/generate_one" --> KitApi
    KitBar -- "GET /api/kit/resources<br/>POST /api/kit/generate_all" --> KitApi

    AppPy --> ThemeIniFiles
    AppPy --> StandaloneDir
    AppPy --> RepoResources

    KitApi --> KitDir
    KitDir --> ManifestJSON
    KitDir --> DefaultsDir
    KitDir --> KitScripts
    KitDir --> CustomDir

    AppPy -- "export" --> ThemeIni
    KitApi -- "generate_one" --> PatchBin
    KitApi -- "generate_one" --> PatchFnt
    KitApi -- "generate_all<br/>(subprocess)" --> FullBin
    KitApi -- "convert_font<br/>(subprocess)" --> PatchFnt
```

---

## 模組結構

```
tools/ui_studio/
├── app.py                    ← Flask entry point + Colors tab backend
├── kit_api.py                ← Blueprint: Images & Fonts tab backend (/api/kit/*)
├── templates/
│   └── index.html            ← Jinja2 template: three-tab layout
├── static/
│   └── js/
│       ├── main.js           ← Colors tab: token editing, import/export, live preview
│       ├── kit.js            ← Shared: kit path selection, "Generate all" button
│       ├── images.js         ← Images tab: grid rendering, override upload, patch gen
│       └── fonts.js          ← Fonts tab: grid rendering, TTF conversion, patch gen
└── standalone/
    └── esp3d_ui_simulator.html ← Embedded live preview iframe (Colors tab)
```

---

## 元件細節

### `app.py` — 主應用程式 + Colors 後端

Flask 應用程式的根節點。負責：

1. **頁面轉譯**（`GET /`）— 讀取 `docs/ui_resources/theme-1.ini` 作為預設調色盤，
   並將 26 個 token 定義及其預設值傳入 Jinja2 模板。

2. **靜態資源服務**，供即時預覽使用：
   - `GET /preview/<filename>` → `tools/ui_studio/standalone/`（託管 `esp3d_ui_simulator.html`）
   - `GET /resources/<filename>` → `repo/resources/`（模擬器所參照的儲存庫 TTF 資源）

3. **Colors API**：
   - `POST /api/colors/import` — 接受上傳的 `esp3dtheme.ini`，以 `configparser`
     解析，並回傳 token 字典與偵測到的主題編號（JSON 格式）。
   - `POST /api/export` — 接受 JSON 主體 `{ tokens: {...}, theme: 1..4 }`，驗證全部
     26 個 token，將每個值正規化為 `0xRRGGBBAA` 格式，再以檔案附件方式串流回傳
     `esp3dtheme.ini`。

4. **Jinja2 過濾器**：`csshex`（→ `#rrggbb`）與 `alphapct`（→ `0-100`），供模板使用。

#### Token 群組

這 26 個語意化 token 被組織為 8 個具名群組，對應 `esp3dtheme.ini.example`：

```mermaid
graph LR
    subgraph Tokens["26 個語意色彩權杖"]
        G1["背景（4）<br/>bg_main · bg_panel · bg_overlay · bg_disabled"]
        G2["文字（3）<br/>text_primary · text_secondary · text_disabled"]
        G3["圖示（1）<br/>icon_idle"]
        G4["邊框（2）<br/>border_idle · border_focus"]
        G5["強調背景（4）<br/>accent_select · accent_active · accent_alert · accent_action"]
        G6["強調色上的文字（4）<br/>text_on_select · text_on_active · text_on_alert · text_on_action"]
        G7["光暈（4）<br/>glow_select · glow_active · glow_alert · glow_action"]
        G8["狀態指示器（4）<br/>indicator_success · indicator_info · indicator_error · indicator_warning"]
    end
```

参见 [theme_palette.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) 以取得完整的 token 參考（含各主題的數值與設計慣例）。

---

### `kit_api.py` — 圖片與字型套件藍圖（Images & Fonts Kit Blueprint）

註冊於 `/api/kit`。它在使用者**自行提供的 `ui_resources_kit/` 資料夾**上運作（每個韌體
版本隨附的獨立套件——套件打包流程請參見
[development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md)）。

套件資料夾的契約：

| 路徑 | 角色 |
|---|---|
| `ui_resources_manifest_*.json` | 僅有一份 manifest（圖片＋字型清單、尺寸、slot 大小） |
| `defaults/` | 預設 PNG 圖片與 lv_font_conv `.c` 檔案的平面目錄 |
| `custom/` | 由工具建立；暫存的覆寫內容（PNG、`.c`、`.fnt`、`esp3dtheme.ini`） |
| `generate_single_resource.py` | 隨套件附帶的指令碼：單一資源 → patch blob |
| `build_ui_resources_from_manifest.py` | 隨套件附帶的指令碼：完整重建 `ui_resources.bin` |
| `ttf_to_fnt.py` | 隨套件附帶的指令碼：TTF/OTF/WOFF → `.fnt` blob |

> **設計原則**：`kit_api.py` 是一層輕量的編排包裝。它只負責暫存檔案，並
> 將所有轉換與驗證邏輯委派給套件自身隨附的指令碼。
> 它絕不重複實作二進位格式或字型轉譯邏輯——套件指令碼在任何不匹配時都會明確報錯，
> 而錯誤訊息會原封不動地呈現給使用者。

#### 內部輔助函式

| 輔助函式 | 用途 |
|---|---|
| `_resolve_kit(path_str)` | 驗證套件資料夾、找出唯一的 manifest，回傳 `(kit_dir, manifest, manifest_path)` |
| `_entries(manifest, kind)` | 回傳 `manifest["images"]` 或 `manifest["fonts"]` |
| `_font_fit(entry, blob_size)` | 計算 patch 與 slot 大小的回饋：`patchable` 布林值＋位元組大小 |
| `_parse_font_opts(kit_dir, source_file)` | 解析預設 `.c` 檔案中的 `Opts:` 註解，以還原原本的 `size`/`bpp`/來源 |
| `_extra_bundled_fonts(defaults_dir, used)` | 探索 `defaults/` 中尚未被任何字型項目使用的其他字型檔案（例如圖示字型） |
| `_font_override_paths(custom_dir, source_file)` | 回傳 `[stem.fnt, source_file]`——兩者都存在時以 `.fnt` 優先 |
| `_remember_kit_path(kit_dir)` | 將最後使用的套件路徑持久化至 `.work/last_kit_path.txt` |
| `_script_error(result)` | 從子程序輸出中取出 `ERROR` 行，產生易讀的錯誤訊息 |

---

### `static/js/kit.js` — 共用的套件狀態

定義共用的單例 `kitState = { path, manifest }`，以及由 `images.js` 與 `fonts.js`
共同使用的訂閱者清單 `kitListeners`。

```mermaid
sequenceDiagram
    participant User
    participant KitBar as kit.js (initKitBar)
    participant Server as /api/kit/*
    participant ImgTab as images.js
    participant FntTab as fonts.js

    User->>KitBar: 輸入／瀏覽 kit 路徑 → "載入"
    KitBar->>Server: GET /api/kit/resources?path=…
    Server-->>KitBar: { variant, fw, transport, resolution, images[], fonts[] }
    KitBar->>KitBar: 更新 kitState.manifest
    KitBar->>ImgTab: notifyKitChange() → renderImageGrid()
    KitBar->>FntTab: notifyKitChange() → renderFontGrid()

    User->>KitBar: "全部產生"
    KitBar->>Server: POST /api/kit/generate_all { path }
    Server->>Server: 子程序：build_ui_resources_from_manifest.py
    Server-->>KitBar: ui_resources.bin (octet-stream)
    KitBar->>User: 瀏覽器下載
```

**啟動行為**：頁面載入時，`initKitBar()` 會呼叫 `GET /api/kit/last`。若存在已記憶的路徑，就會靜默自動載入（錯誤只記錄、不跳出警告 — 記憶的路徑自上次工作階段後可能已被刪除或移動）。

---

### `static/js/main.js` — 色彩頁籤

管理 26 個 token 的顏色編輯器。每個 token 有三個同步的控制項：

```
[color picker]  ↔  [alpha % input]  ↔  [hex input (0xRRGGBBAA)]
                                              ↑ source of truth on export
```

#### 色彩格式轉換函式

| 函式 | 用途 |
|---|---|
| `iniHexToCssHex(iniHex)` | 提供給 `<input type=color>` 使用的 `0xRRGGBB[AA]` → `#rrggbb` |
| `cssHexToIniHex(cssHex)` | `#rrggbb` → `0xRRGGBB`（僅 RGB 部分） |
| `alphaPercentFromIniHex(iniHex)` | 將 alpha 位元組取出為 0–100% |
| `setHexAlphaPercent(hexInput, percent)` | 覆寫 hex 輸入框中的 alpha 位元組 |
| `buildIniHex(rgb6, alpha)` | 結合 RGB + alpha 位元組 → `0xRRGGBBAA` |
| `parseIniHex(iniHex)` | 解析為 `{ rgb, alpha }` — 可容忍缺少 alpha（視為 FF） |

#### 即時預覽

`<iframe>` 會嵌入來自 `tools/ui_studio/standalone/` 的 `esp3d_ui_simulator.html`。Token 的變更會透過 `postMessage` 推送進 iframe：

```javascript
previewFrame.contentWindow.postMessage({ type: "esp3d-preview-update", tokens }, "*");
```

iframe 的腳本會監聽此訊息，並使用所提供的調色盤重新繪製模擬 pendant UI —
不需要重新載入頁面。

#### Kit 整合（儲存至 Kit）

「Save to kit」按鈕（`save-theme-kit-btn`）會呼叫 `POST /api/kit/theme_ini`，將目前的調色盤
暫存為已載入 kit 資料夾中的 `custom/esp3dtheme.ini`。之後此檔案會被「Generate all」自動
讀取，並打包進 `ui_resources.bin`。

可以累積多個主題：每次 `POST` 都會將新的 `[themeN]` 區段合併到現有檔案中，因此主題 1–4
可以在不同的編輯階段各自客製化。

---

### `static/js/images.js` — Images 分頁

轉譯為卡片格線，`kitState.manifest.images` 中的每個圖片項目會對應到一張卡片。

每張卡片會顯示：
- 從 `GET /api/kit/default_file?kind=image&source_file=…` 載入的縮圖
- 圖片名稱、尺寸與格式
- 檔案上傳輸入框（僅限 `.png`）
- 覆寫狀態（`Default` / `Custom`）
- **「Generate patch (.bin)」** — 會呼叫 `POST /api/kit/generate_one`，並觸發瀏覽器
  下載所產生的 `.bin` 補丁檔案

在上傳時，預覽縮圖會立即使用 `URL.createObjectURL()` 取代，讓使用者在產生修補程式之前就能看到變更。

---

### `static/js/fonts.js` — 字型分頁

以卡片格線方式轉譯，`kitState.manifest.fonts` 中的每個字型項目各有一張卡片。它比圖片更複雜，
因為字型可以有三種來源形式：

1. **lv_font_conv `.c` 取代** — 上傳由 `lv_font_conv` 產生的原始 C 檔案
2. **已序列化的 `.fnt` 資料區塊** — 上傳由 `ttf_to_fnt.py` / `font_c_to_fnt.py` 產生的 `.fnt` 檔案
3. **在瀏覽器中從 TTF/WOFF/OTF 轉換** — 填寫「Convert from TTF/WOFF…」面板並按一下 **Convert & stage**

#### 空間大小意見提示（`fontFitLabel`）

對於透過 SD 卡進行的修補，所產生的 `.fnt` 資料區塊必須能放進**已燒錄**分割區中保留的空間裡。
如果放不下，就無法透過 SD 卡套用修補程式——只能重新建置完整的 `ui_resources.bin`（透過
「Generate all」），因為它會重新計算空間大小。`fontFitLabel()` 函式會以視覺方式呈現這種差別：

```
orbitron_14 — 18.3 KB / 24.0 KB slot (SD patch OK)
orbitron_14 — 26.1 KB exceeds the 24.0 KB slot: use Generate all (full rebuild)
```

#### TTF 轉換面板

面板會以原始參數產生結果預先填入（預設 `.c` 中的 `Opts:` 註解），並提供：

- **Size（px）** — 可自由調整；轉換後工具會回報 blob 大小與 slot 的比較
- **bpp** — 1 / 2 / 4 / 8
- 最多 **2 個來源列**，每一列包含：
  - 「保留隨附的 `<font>`」核取方塊（用於已內含於 `defaults/` 的字型）
  - 用于上傳替代 TTF/OTF/WOFF 的檔案上傳欄位
  - Unicode 範圍欄位（例如 `32-126,176,192-253`）

對於在 `defaults/` 中發現的任何其他字型檔案（例如圖示字型），系統會提供選擇性的第二列，
讓使用者能將符號字形合併至任何字型。

---

## 資料流程圖

### Colors 分頁：編輯 → 匯出 / 套用

```mermaid
flowchart TD
    A([開啟 UI Studio]) --> B[Load theme-1.ini defaults\nfrom docs/ui_resources/]
    B --> C[Render 26 token rows\ncolor picker + alpha + hex]
    C --> D{使用者操作}

    D -- 匯入 .ini --> E[POST /api/colors/import\nparse configparser]
    E --> F[填入所有 token 輸入欄位]
    F --> C

    D -- 編輯 token --> G[Sync color picker + alpha% + hex\npostMessage to preview iframe]
    G --> C

    D -- 匯出 .ini --> H[POST /api/export\nnormalize to 0xRRGGBBAA]
    H --> I([下載 esp3dtheme.ini])

    D -- 儲存至套件 --> J[POST /api/kit/theme_ini\n合併至 custom/esp3dtheme.ini]
    J --> K([調色盤已暫存，供「全部產生」使用])
```

### 圖片分頁：Override → Patch

```mermaid
flowchart TD
    A([選擇套件資料夾]) --> B[GET /api/kit/resources\n解析 manifest JSON]
    B --> C[繪製圖片格線\n載入預設縮圖]
    C --> D{使用者操作}

    D -- 上傳 .png --> E[POST /api/kit/override\n儲存至 kit/custom/source_file.png]
    E --> F[更新縮圖預覽\n狀態：Custom]

    D -- 產生補丁 --> G[POST /api/kit/generate_one\n子程序：generate_single_resource.py image]
    G --> H([下載 name.bin])

    D -- 清除覆寫 --> I[DELETE /api/kit/override\n刪除 kit/custom/source_file.png]
    I --> J[狀態：預設值]
```

### 字型分頁：Convert → Patch

```mermaid
flowchart TD
    A([選取套件資料夾]) --> B[GET /api/kit/resources\n解析字型 Opts：註解]
    B --> C[轉譯字型格線\n預填大小/bpp/範圍]
    C --> D{使用者操作}

    D -- 上傳 .c 或 .fnt --> E[POST /api/kit/override\n若為 .fnt 則檢查插槽是否符合]
    E --> F[狀態：Custom + 插槽符合標籤]

    D -- 從 TTF 轉換 --> G[POST /api/kit/convert_font\n子程序：ttf_to_fnt.py]
    G --> H[已儲存為 custom/stem.fnt]
    H --> I[回覆插槽符合結果 + 記錄尾端]

    D -- 產生修補程式 --> J[POST /api/kit/generate_one\n子程序：generate_single_resource.py font]
    J --> K([下載 name.fnt])

    D -- 清除覆寫 --> L[DELETE /api/kit/override\ndelete .fnt 及／或 .c]
    L --> M[狀態：預設]
```

### 完整重建流程

```mermaid
flowchart TD
    Start([所有自訂內容皆暫存於 kit/custom/]) --> A

    A["POST /api/kit/generate_all"] --> B{custom/ dir\nnon-empty?}

    B -- 是 --> C["subprocess: build_ui_resources_from_manifest.py\n--manifest ...\n--defaults kit/defaults/\n--overrides kit/custom/"]
    B -- 否 --> D["subprocess: build_ui_resources_from_manifest.py\n--manifest ...\n--defaults kit/defaults/"]

    C --> E{Exit code 0\nand output exists?}
    D --> E

    E -- 是 --> F([下載 ui_resources.bin])
    E -- 否 --> G([傳回錯誤：指令碼 stdout/stderr])
```

---

## REST API 參考

### Colors 端點（app.py）

| 方法 | 路徑 | 請求 | 回應 |
|---|---|---|---|
| `GET` | `/` | — | HTML 頁面（index.html，含 token 預設值） |
| `GET` | `/preview/<filename>` | — | 來自 `standalone/` 的靜態檔案 |
| `GET` | `/resources/<filename>` | — | 來自 repo `resources/` 的靜態檔案 |
| `POST` | `/api/colors/import` | multipart `file`（`.ini`） | `{ tokens: {…}, theme: 1..4 }` |
| `POST` | `/api/export` | `{ tokens: {…}, theme: 1..4 }` | `esp3dtheme.ini` 附件 |

### Kit 端點（kit_api.py — 前置路徑 `/api/kit`）

| 方法 | 路徑 | 請求 | 回應 |
|---|---|---|---|
| `GET` | `/last` | — | `{ path: string\|null }` |
| `POST` | `/browse` | — | `{ path: string\|null }`（原生作業系統資料夾選擇器） |
| `GET` | `/resources?path=…` | — | `{ variant, fw, transport, resolution, images[], fonts[] }` |
| `GET` | `/default_file?path=…&kind=…&source_file=…` | — | 原始檔案（PNG 或 `.c` 文字） |
| `POST` | `/override` | multipart `path`、`kind`、`source_file`、`file` | `{ ok, fit? }` |
| `DELETE` | `/override?path=…&source_file=…` | — | `{ ok }` |
| `POST` | `/generate_one` | `{ path, kind, name }` | `.bin` 或 `.fnt` 附件 |
| `POST` | `/convert_font` | multipart `path`、`source_file`、`size`、`bpp`、`file0/1`、`ranges0/1`、`default_font0/1` | `{ ok, stored_as, fit, log[] }` |
| `GET` | `/theme_ini?path=…` | — | `{ sections: ["themeN", …] }` |
| `POST` | `/theme_ini` | `{ path, theme: 1..4, tokens: {…} }` | `{ ok, sections }` |
| `DELETE` | `/theme_ini?path=…` | — | `{ ok }` |
| `POST` | `/generate_all` | `{ path }` | `ui_resources.bin` 附件 |

---

## 顏色值格式

所有顏色值都使用 [theme_palette.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) 中定義的 `0xRRGGBBAA` 格式：

```
0xRRGGBBAA
  ^^^^^^^^
  ||||||||
  ||||++++── Alpha: last byte = LVGL opacity (0x00 = transparent, 0xFF = opaque)
  ++++────── RGB: standard 6-digit hex
```

工具的颜色输入（`<input type=color>`）只提供 RGB 部分。另有独立的 alpha 百分比滑块来控制 `AA` 字节。`hex` 输入接受完整的 `0xRRGGBBAA` 字符串，并且是导出时所用的唯一权威来源。

**转换链**（双向）：

```
<input type=color>  "#3ca0ff"
       ↕  cssHexToIniHex / iniHexToCssHex
hex input           "0x3CA0FFCC"
       ↕  alphaPercentFromIniHex / setHexAlphaPercent
alpha input         "80"  (percent)
```

---

## 字型槽大小與補丁相容性

單一的 SD 補丁是套用至**已燒錄**的 `ui_resources.bin`，其槽大小是固定的。超過為其保留之槽大小的字型 `.fnt` 資料區塊無法以補丁方式套用——但對於完整重建（槽大小會依實際大小重新計算）而言，它仍然是有效的。

```mermaid
graph LR
    A["已產生 .fnt blob"] --> B{blob_size 與 slot_size？}
    B -- 是 --> C["SD 補丁 OK\n將 name.fnt 複製到 SD 卡根目錄"]
    B -- 否 --> D["過大，無法使用 SD 補丁\n使用 Generate all → flash ui_resources.bin"]
    B -- "slot_size = 0" --> E["預先 slot 清單：\n必須完全相符"]
```

`slot_size` 欄位來自 manifest JSON。數值為 `0` 表示該 kit 是在引入 slot 型修補機制之前建置的；在這種情況下，blob 必須與儲存的 `data_size` 完全一致。

---

## 執行 UI Studio

```bash
# From the repo root
cd tools/ui_studio
python app.py
# Serving on http://127.0.0.1:5000
```

**相依套件**：Flask（伺服器）、tkinter（選填 — 供 Images/Fonts kit 列使用的作業系統原生資料夾選擇器）。

若要透過 Fonts 分頁進行字型轉換，也必須在此 Python 環境中安裝 kit 的 `requirements_font_tools.txt` 相依套件（`freetype-py`、`fonttools`）。不需要 Node.js 或 `lv_font_conv`。

---

## 與相關模組的關係

```mermaid
graph TD
    Studio["tools_ui_studio\n（此模組）"]

    BuildScripts["tools_build_scripts\n(generate_resources.py,\nbuild_ui_resources_from_manifest.py,\nresources_config.py)"]

    ResourceGen["tools_resource_generation\n(ttf_to_fnt.py, font_c_to_fnt.py,\nimage_c_to_bin.py)"]

    UiResourcesDocs["docs/ui_resources/\ndevelopment.md - 二進位格式\ntheme_palette.md - token 參考\nui_style_guide.md - LVGL 用法"]

    UICore["UI_Framework_Screens\n(esp3d_resources.cpp - 分割區讀取器\nesp3d_ui.cpp - ThemeStyles/ThemeColors)"]

    Studio -- "以外部程序呼叫 kit 中的複本" --> BuildScripts
    Studio -- "以外部程序呼叫 kit 中的複本" --> ResourceGen
    Studio -- "讀取預設值來源於" --> UiResourcesDocs
    Studio -- "產出成品，供…使用" --> UICore

    BuildScripts -- "將指令碼打包至 kit/" --> Studio
    ResourceGen -- "將指令碼打包至 kit/" --> Studio
```

每個 `ui_resources_kit/` 內附的腳本都是複本（在 kit 建置時，由 [tools_build_scripts](tools_build_scripts.md) 中的 `package_user_resources_kit.py` 打包而來），來源為 repo 的 `tools/build_scripts/` 與 `tools/fonts|images/` 腳本。UI Studio 一律呼叫 **kit 自己的複本**，而非 repo 的原始檔，因此此工具維持獨立自主，在使用者的機器上無須完整 clone repo 即可運作。

---

## 關鍵設計決策

| 決策 | 理由 |
|---|---|
| 在地的 Flask 伺服器（非桌面應用程式） | 可在任何作業系統上運作，不需原生 GUI 框架；瀏覽器提供豐富的 UI，且無額外桌面相依套件 |
| Images/Fonts 以 kit 為中心 | kit 會解析所有變體專屬路徑並包含所有腳本；UI Studio 不需要了解開發板設定或建置系統 |
| `custom/` 位於使用者的 kit 目錄內 | 自訂內容可跨工作階段保存，且在工具之外也能檢視與管理；沒有隱藏的應用程式狀態 |
| 所有轉換都使用子程序 | 避免重複實作二進位格式或字型轉譯邏輯；kit 腳本的錯誤會原封不動地顯示出來 |
| Colors 分頁直接讀取 repo 的 `docs/ui_resources/` | repo 的預設值為標準來源；工具本身不做複寫 |
| 使用 `postMessage` 進行即時預覽 | iframe 載入與設計驗證相同的模擬器 HTML；token 變更會推送更新，不需重新載入頁面 |
| `.fnt` 覆寫優先於 `.c` | 與 `build_ui_resources_from_manifest.py` 一致；已預先序列化的 blob 會跳過重新解析 C 原始碼，符合燒錄流程本身的優先規則 |
| `theme_ini` 會合併各 section | 讓使用者能在不同的編輯工作階段中自訂主題 1–4，並結合成單一的 `custom/esp3dtheme.ini`，供「Generate all」讀取 |
