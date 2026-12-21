---
title: "FYSETC WiFi Pro — 建置腳本"
---

# FYSETC WiFi Pro — 建置腳本

## 簡介

`fysetc_wifi_pro_build_scripts` 模組包含針對 **FYSETC WiFi Pro** 開發板、以 Python 為基礎的建置自動化流程。它遵循專案中其他所有開發板所使用的相同三檔案模式（`build_one.py` / `common.py` / `variants.py`），但反映了此開發板的獨特定位：一個**無螢幕（headless）的 WiFi + SD 橋接器**，沒有顯示器、沒有觸控、沒有 Bluetooth，也沒有直接的 CNC 韌體連線。

與 `pibot_pendant_v1_0` 等手持盒（pendant）型開發板或大螢幕的 `esp32s3_8048s070c` 不同，FYSETC WiFi Pro **沒有 Factory 應用程式**，也**沒有 UI 層**。它唯一的韌體變體透過 WiFi 提供內建的 WebUI，讓主機上的瀏覽器能夠透過 pendant 的序列連線存取 CNC 控制器。

---

## 開發板識別

| 屬性 | 值 |
|---|---|
| SoC | ESP32（Xtensa LX6，雙核心） |
| Flash | 4 MB |
| PSRAM | 無 |
| 顯示器／觸控 | 無（headless） |
| IDF target | `esp32` |
| CNC 傳輸 | 序列埠（UART）→ CNC 控制器 |
| WiFi 角色 | Remote（WebUI + WebDAV + mDNS + SSDP） |
| Bluetooth | 未使用（在此開發板上 WiFi 與 BT 互斥） |
| Factory 應用程式 | 無 |

> **架構背景：** 關於 WiFi 角色與 CNC 傳輸模型以及記憶體限制，請參閱 `CLAUDE.md` 與 `docs/guides/esp32_memory_constraints.md` 中的專案層級說明。

---

## 模組結構

```
boards/fysetc_wifi_pro/build_scripts/
├── build_one.py   ← CLI entry point: build or check a single named variant
├── common.py      ← Shared helpers: idf.py orchestration, paths, flash-map generation
└── variants.py    ← Variant matrix: CMake flag sets and build directories
```

```mermaid
graph TD
    CLI["build_one.py\n（CLI 進入點）"]
    CMN["common.py\n（建置協調）"]
    VAR["variants.py\n（變體定義）"]
    IDF["idf.py\n（ESP-IDF 建置工具）"]
    FM["tools/flash_scripts/flash_mgr.py\n（燒錄對照表產生器）"]
    OUT["build/fysetc_4mb_wifi_generic/\n（建置產物）"]
    INST["installer/FYSETC_WIFI_PRO_4MB_wifi_generic/\n（可燒錄二進位檔＋JSON 對照表）"]

    CLI -->|"彙入 VARIANTS、FACTORY_VARIANTS"| VAR
    CLI -->|"呼叫 build_variant／check_variant"| CMN
    CMN -->|"子程序：idf.py build／reconfigure／size"| IDF
    CMN -->|"子程序：--generate"| FM
    IDF --> OUT
    FM --> INST
```

---

## 元件參考

### `build_one.py` — CLI 進入點

**匯出符號：** `main()`

`main()` 是腳本的進入點。它會：

1. 將 `FACTORY_VARIANTS` 與 `VARIANTS` 合併成單一的查詢字典。
2. 將第一個非旗標的位置引數讀取為變體名稱。
3. 若未提供名稱，則以使用說明（列出所有變體名稱）結束。
4. 當傳入 `--check` 時分派給 `check_variant`，否則分派給 `build_variant`。

`--clean` 旗標並不會在此處解析——它會透過 `sys.argv` 直接轉傳給 `build_variant`，再由 `common.py` 直接檢查。

```
python build_one.py <variant_name> [--clean] [--check]
```

| 旗標 | 效果 |
|---|---|
| *(無)* | 完整增量建置 |
| `--clean` | 刪除建置目錄與安裝程式目錄，然後結束 |
| `--check` | 僅重新設定 CMake（驗證設定，不進行編譯） |

---

### `common.py` — 建置協調

**匯出的符號：** `build_variant(config)`、`check_variant(config)`

此檔案包含所有與正在建置的特定變體無關的邏輯。其內部的呼叫圖為：

```mermaid
graph TD
    BV["build_variant(config)"]
    CV["check_variant(config)"]
    RCB["run_cmake_build(cmake_args, cwd, build_dir)"]
    RCC["run_cmake_check(cmake_args, cwd, build_dir)"]
    ECD["_ensure_clean_build_dir(build_dir)"]
    EI["ensure_idf_py()"]
    SR["_show_size_report(build_dir, cwd)"]
    GFM["generate_flash_map(config)"]
    CBD["clean_build_dir(build_dir)"]

    BV -->|"--clean"| CBD
    BV --> RCB
    BV --> SR
    BV --> GFM
    CV --> RCC
    RCB --> EI
    RCB --> ECD
    RCC --> EI
    RCC --> ECD
```

#### `build_variant(config)`

單一變體（variant）的完整建置流程：

1. **清理**（`--clean` 旗標）：刪除建置目錄與安裝程式目錄，然後立即返回。
2. **CMake 建置**（`run_cmake_build`）：呼叫 `idf.py -B <build_dir> <cmake_args> -D PROD_BUILD=ON build`。
3. **大小報告**：執行 `idf.py size` 以列印記憶體使用量摘要。
4. **Flash 對映**：呼叫 `generate_flash_map`，透過 `flash_mgr.py`（重新）寫入 `installer/<config>/<config>.json`。

#### `check_variant(config)`

輕量設定驗證——執行 `idf.py reconfigure`（只跑 CMake，不進行 C 編譯）。適合用於 CI 前置檢查，或在不等待完整建置的情況下，驗證某組 CMake 旗標組合是否一致。

#### IDF 目標防護

每個建置目錄都帶有一個 `.idf_target` 標記檔案。在每次建置或檢查之前，`_ensure_clean_build_dir` 會讀取該標記。若快取的目標與 `EXPECTED_IDF_TARGET`（`"esp32"`）不同，整個建置目錄都會被刪除，以避免跨目標污染。

#### `PROD_BUILD` 旗標

除非 `sys.argv` 中存在 `--dev`，否則 `-D PROD_BUILD=ON` 會自動附加到每一次建置或檢查的呼叫上。這會啟用僅供產品使用的 CMake 路徑（例如：剝除除錯符號、凍結記錄層級）。

#### 平行建置

`common.py` 會辨識由 [`tools_build_scripts`](tools_build_scripts.md)（`build_mgr.py`）轉發過來的 `--jobs=N` 引數。由於 `idf.py` 沒有 `-j` 命令列旗標，平行化是透過子處理序環境中的 `CMAKE_BUILD_PARALLEL_LEVEL` 來套用。

#### `build_config_name(cmake_args)`

從 CMake 旗標推導出標準化的設定字串，其做法與 `cmake/postbuild.cmake` 所產生的 `BUILD_CONFIG_NAME` 變數一致。對這個開發板而言，結果永遠是：

```
FYSETC_WIFI_PRO_4MB_wifi_generic
```

此字串會用作安裝程式的子目錄名稱。

#### `generate_flash_map(config)`

建置成功後，此函式會呼叫 `tools/flash_scripts/flash_mgr.py --variant-dir <installer_dir> --generate`（若 `boards/fysetc_wifi_pro/flash_params.json` 存在，則選擇性地加上 `--flash-params boards/fysetc_wifi_pro/flash_params.json`），以產生供網頁版燒錄工具使用的 JSON 燒錄配置。

---

### `variants.py` — 變體定義

**匯出的符號：** `make_variant_args(*on_flags)`、`VARIANTS`、`FACTORY_VARIANTS`

#### `make_variant_args(*on_flags)`

實作了本專案所有開發板共用的*全部設為 OFF 的基準*模式：

1. `ROOT_CMAKE_OPTIONS` 中所有已知的 CMake 選項都會以 `-D OPTION=OFF` 傳入。
2. 接著 `*on_flags` 中的每個旗標都會以 `-D FLAG` 的形式附加（由呼叫端提供 `=ON` 後綴）。

這樣可確保切換開發板時，CMake 快取中永遠不會殘留先前組態的 `ON` 值，因為每個選項都會被明確地重設。

```mermaid
flowchart LR
    RC["ROOT_CMAKE_OPTIONS\n（完整選項清單）"]
    DEF["DEFAULT_OFF_CMAKE_ARGS\n[-D OPT=OFF, ...]"]
    MVA["make_variant_args(\n  'FYSETC_WIFI_PRO=ON',\n  'MEMORY_4_MB=ON', ...)"]
    OUT["最終 CMake 參數清單\n[-D ALL=OFF ... -D FYSETC_WIFI_PRO=ON ...]"]

    RC --> DEF
    DEF -->|"基礎"| MVA
    MVA --> OUT
```

#### `VARIANTS`

此主機板提供**一種韌體變體**：

| 鍵 | `4mb_wifi_generic` |
|---|---|
| 主機板 | `FYSETC_WIFI_PRO=ON` |
| 記憶體 | `MEMORY_4_MB=ON` |
| CNC 目標 | `TARGET_FW_NONE=ON` |
| CNC 傳輸 | `SERIAL_SERVICE=ON` |
| 網路 | `WIFI_SERVICE=ON` |
| 探索 | `MDNS_SERVICE=ON`、`SSDP_SERVICE=ON` |
| 時間 | `TIME_SERVICE=ON` |
| Web | `WEB_SERVICES=ON`、`WEBUI_SERVER=ON`、`WEBDAV_SERVICES=ON` |
| 儲存 | `SD_CARD_SERVICE=ON`、`SD_SHARED_SERVICE=ON` |
| 維護 | `UPDATE_SERVICE=ON` |
| 建置目錄 | `<REPO_ROOT>/build/fysetc_4mb_wifi_generic/` |
| 工作目錄 | `REPO_ROOT`（主韌體專案） |

**明顯未採用的選項**（全部明確設為 `OFF`）：

| 類別 | 停用的選項 |
|---|---|
| UI | `TFT_UI_SERVICE`、`TFT_TOUCH_SERVICE` |
| 藍牙 | `BT_SERVICE` |
| 延伸序列 | `UART_EXT_SERVICE`、`USB_SERIAL_SERVICE` |
| Socket | `SOCKET_CLIENT_SERVICE`、`SOCKET_SERVER_SERVICE` |
| WebSocket | `WS_SERVER_SERVICE`、`WS_CLIENT_SERVICE` |
| 指令碼 | `LUA_INTERPRETER_SERVICE` |
| 通知 | `NOTIFICATIONS_SERVICE` |
| 驗證 | `ESP3D_AUTHENTICATION` |
| 攝影機 | `CAMERA_SERVICE` |
| HTTPS | `HTTPS_SERVICE` |

#### `FACTORY_VARIANTS`

空字典 `{}`。FYSETC WiFi Pro **沒有出廠應用程式** — 此主機板沒有開機載入程式自訂、沒有救援選單，也沒有量產前的測試韌體。可與 [`pibot_pendant_v1_0_build_scripts`](pibot_pendant_v1_0_build_scripts.md) 或 [`esp32s3_8048s070c_build_scripts`](esp32s3_8048s070c_build_scripts.md) 比較，兩者除了主韌體之外，都另外帶有完整的出廠應用程式。

---

## 完整建置流程

```mermaid
sequenceDiagram
    participant Dev as 開發者
    participant B1 as build_one.py
    participant CM as common.py
    participant VR as variants.py
    participant IDF as idf.py (ESP-IDF)
    participant FM as flash_mgr.py

    Dev->>B1: python build_one.py 4mb_wifi_generic [--clean|--check]
    B1->>VR: 查詢 VARIANTS["4mb_wifi_generic"]
    VR-->>B1: 設定 {name, cmake, cwd, build_dir}

    alt --check
        B1->>CM: check_variant(config)
        CM->>IDF: idf.py reconfigure（僅限 CMake）
        IDF-->>CM: 結束代碼
        CM-->>Dev: OK / FAILED
    else --clean
        B1->>CM: build_variant(config) 並使用 --clean
        CM->>CM: clean_build_dir(build_dir)
        CM-->>Dev: 完成
    else 一般建置
        B1->>CM: build_variant(config)
        CM->>CM: _ensure_clean_build_dir（IDF_TARGET 防護）
        CM->>IDF: idf.py -B build_dir <cmake_args> -D PROD_BUILD=ON build
        IDF-->>CM: 結束代碼
        CM->>IDF: idf.py size（記憶體報告）
        CM->>FM: flash_mgr.py --variant-dir installer/... --generate
        FM-->>CM: 已寫入 JSON 燒錄映射表
        CM-->>Dev: 成功／失敗
    end
```

---

## 路徑與環境

| 符號 | 值 |
|---|---|
| `SCRIPT_DIR` | `boards/fysetc_wifi_pro/build_scripts/` |
| `BOARD_ROOT` | `boards/fysetc_wifi_pro/` |
| `REPO_ROOT` | 專案根目錄（`build_scripts/` 往上兩層） |
| `BUILD_BASE` | `<REPO_ROOT>/build/` |
| 建置目錄 | `<REPO_ROOT>/build/fysetc_4mb_wifi_generic/` |
| 安裝程式目錄 | `<REPO_ROOT>/installer/FYSETC_WIFI_PRO_4MB_wifi_generic/` |
| `IDF_PATH` | `$IDF_PATH` 環境變數（若未設定則退回使用 `C:\Users\luc\esp\v5.4.3\esp-idf`） |
| `IDF_TARGET` | `esp32`（寫死；透過 `.idf_target` 標記強制執行） |

---

## 啟用的功能集

下圖顯示在 `4mb_wifi_generic` 版本中有哪些韌體子系統處於啟用狀態，以及它們與整體架構模組之間的關係：

```mermaid
graph TB
    subgraph "FYSETC WiFi Pro 韌體 (4mb_wifi_generic)"
        SER["序列用戶端\n(SERIAL_SERVICE)"]
        WIFI["WiFi 堆疊\n(WIFI_SERVICE)"]
        SD["SD 卡\n(SD_CARD_SERVICE\nSD_SHARED_SERVICE)"]
        WEB["Web 服務\n(WEB_SERVICES)"]
        WUI["WebUI 伺服器\n(WEBUI_SERVER)"]
        WDA["WebDAV\n(WEBDAV_SERVICES)"]
        MDNS["mDNS\n(MDNS_SERVICE)"]
        SSDP["SSDP\n(SSDP_SERVICE)"]
        TIME["時間服務\n(TIME_SERVICE)"]
        UPD["更新服務\n(UPDATE_SERVICE)"]
        TARGET["TARGET_FW_NONE\n(一般 CNC 主機)"]
    end

    subgraph "已停用 - 無頭板卡"
        direction LR
        D1["TFT_UI / 觸控"]
        D2["BT / BLE"]
        D3["Socket 用戶端/伺服器"]
        D4["WebSocket 伺服器/用戶端"]
        D5["Lua / 攝影機 / HTTPS"]
        D6["通知 / 驗證"]
    end

    SER -->|"UART ↔ CNC 控制器"| TARGET
    WIFI --> WEB
    WEB --> WUI
    WEB --> WDA
    WEB --> MDNS
    WEB --> SSDP
    WIFI --> TIME
    SD --> WDA
    SD --> UPD
```

---

## a14 建置變更

- 安裝程式目錄名稱來自 CMake（`cmake/build_config_name.cmake`，其會附加記錄層級 `_LOG_<LEVEL>`）：`installer_config_name(cmake_args, build_dir)` 會讀取 `<build_dir>/build_config_name.txt`，並在執行任何 configure 之前退回使用 `build_config_name()`。
- 此開發板沒有螢幕：沒有 `ui_resources`、沒有 `--build-name`。

---

## 此模組在整體建置系統中的定位

各開發板的 `build_scripts/` 模組是建置系統階層中的**葉節點**。最上層的統籌腳本為 [`tools_build_scripts`](tools_build_scripts.md)（`build_mgr.py`），它會探索所有開發板的建置腳本，並驅動平行多開發板建置。每個開發板的 `build_one.py` 也可以獨立執行，用於單一變體的開發版建置。

```mermaid
graph TD
    BM["tools/build_scripts/build_mgr.py\n(頂層協調器)"]
    BO["boards/fysetc_wifi_pro/build_scripts/build_one.py\n(此模組)"]
    CM["common.py"]
    VR["variants.py"]
    BSP["fysetc_wifi_pro_bsp\n(board_init.c)"]
    MAIN["主韌體\n(main/main.cpp → ESP3DX::begin())"]

    BM -->|"subprocess / import"| BO
    BO --> CM
    BO --> VR
    CM -->|"idf.py build"| MAIN
    MAIN -->|"#include 開發板 BSP"| BSP
```

### 相關模組

| 模組 | 關係 |
|---|---|
| [`fysetc_wifi_pro_bsp`](fysetc_wifi_pro_bsp.md) | 配套 BSP（`board_init.c`）；由這些腳本觸發，編譯進韌體中 |
| [`tools_build_scripts`](tools_build_scripts.md) | 提供 `build_mgr.py`（多開發板編排）與 `flash_mgr.py`（由 `generate_flash_map` 呼叫） |
| [`Network_&_Web_Services`](Network_and_Web_Services.md) | WiFi、HTTP、WebDAV、mDNS、SSDP 與 Time 模組，構成所編譯韌體的主要部分 |
| [`Communication_Transports`](Communication_Transports.md) | `serial_client` 傳輸層（`SERIAL_SERVICE`），將 WiFi 橋接至 CNC 控制器的 UART |
| [`Core_Platform_&_Infrastructure`](Core_Platform_and_Infrastructure.md) | `ESP3DX`、`ESP3DSettings` 與 `ESP3DValues`——`idf.py build` 所編譯的韌體核心 |

---

## 開發者指南

### 先決條件

- 已安裝 ESP-IDF v5.4.3，並設定 `IDF_PATH` 環境變數。
- Python 3 位於 `PATH` 中。

### 建置此變體

```bash
cd boards/fysetc_wifi_pro/build_scripts

# Full incremental build
python build_one.py 4mb_wifi_generic

# Clean then rebuild
python build_one.py 4mb_wifi_generic --clean
python build_one.py 4mb_wifi_generic

# CMake config validation only (no compilation)
python build_one.py 4mb_wifi_generic --check

# List all available variants
python build_one.py
```

### 燒錄

建置成功後，可供燒錄的二進位檔與 JSON 燒錄對照表會寫入至：

```
installer/FYSETC_WIFI_PRO_4MB_wifi_generic/
```

使用 `tools/flash_scripts/flash_mgr.py` 或網頁版燒錄工具來燒錄裝置。

### 新增變體

1. 開啟 `variants.py`。
2. 呼叫 `make_variant_args(...)` 並帶入所需的 `ON` 旗標，以定義新設定。
3. 在 `VARIANTS` 中新增一筆項目（若屬於出廠模式建置則加入 `FACTORY_VARIANTS`——目前此開發板尚無此類建置）。
4. 在 `BUILD_BASE` 下選擇一個唯一的 `build_dir` 路徑。

```python
VARIANTS = {
    "4mb_wifi_generic": { ... },          # existing
    "4mb_wifi_grbl": {                     # new example
        "name": "4mb_wifi_grbl",
        "cmake": make_variant_args(
            "FYSETC_WIFI_PRO=ON",
            "MEMORY_4_MB=ON",
            "TARGET_FW_GRBL=ON",
            "SERIAL_SERVICE=ON",
            "WIFI_SERVICE=ON",
            "MDNS_SERVICE=ON",
            "WEB_SERVICES=ON",
            "WEBUI_SERVER=ON",
            "SD_CARD_SERVICE=ON",
            "UPDATE_SERVICE=ON",
        ),
        "cwd": REPO_ROOT,
        "build_dir": os.path.join(BUILD_BASE, "fysetc_4mb_wifi_grbl"),
    },
}
```

> **限制提醒：**在此開發板上不可同時啟用 `BT_SERVICE` 與 `WIFI_SERVICE`——ESP32 沒有 PSRAM，無法同時維持兩組無線通訊堆疊。強制互斥的設定請參見 `cmake/sanity_check.cmake`。

### 透過頂層建置管理器執行

```bash
# From the project root — builds all boards in parallel
python tools/build_scripts/build_mgr.py --jobs=4
```

`build_mgr.py` 會在各開發板的 `build_scripts/` 目錄中尋找 `build_one.py`，並將其作為子程序呼叫，因此這個開發板會自動參與建置。
