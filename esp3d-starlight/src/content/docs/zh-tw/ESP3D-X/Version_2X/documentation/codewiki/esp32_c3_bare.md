---
title: "ESP32_C3_BARE 開發板模組"
---

# ESP32_C3_BARE 開發板模組

**ESP32_C3_BARE** 開發板支援模組提供建置腳本、BSP 定義與硬體設定，用於打造以 ESP32-C3 為基礎的精簡 WiFi 轉序列橋接器。與本儲存庫中配備顯示器的開發板（請參見 [pibot_pendant_v1_0_bsp.md](pibot_pendant_v1_0_bsp.md) 或 [esp32_3248s035r.md](esp32_3248s035r.md)）不同，此開發板是**無頭（headless）設計**：它沒有 TFT、沒有觸控控制器，也沒有 LVGL 使用者介面。它唯一的目的是透過 UART 將 CNC 控制器（Grbl / grblHAL / FluidNC）橋接到透過 WiFi 連線的遠端 Web UI 用戶端。

---

## 目錄

1. [目的與範圍](#1-目的與範圍)
2. [硬體規格](#2-硬體設定檔)
3. [模組架構](#3-模組架構)
4. [BSP 元件](#4-bsp-元件)
5. [建置系統](#5-建置系統)
6. [建置變體](#6-建置變體)
7. [Flash 佈局](#7-燒錄記憶體配置)
8. [FreeRTOS 任務分佈](#8-freertos-任務分佈)
9. [功能限制](#9-功能限制)
10. [建置工作流程](#10-建置工作流程)
11. [與其他開發板的能力比較](#11-與其他開發板的功能比較)
12. [相關文件](#12-相關文件)

---

## 1. 目的與範圍

ESP32-C3-BARE 充當**無頭 WiFi 橋接器**，位於執行 Web UI 的主機 PC 與透過 UART 序列連線的 CNC 工具機之間。其架構刻意保持最小化：

- **WiFi** → 提供內嵌 Web UI，處理 HTTP + WebSocket、mDNS、SSDP 與 OTA 更新。
- **Serial（UART0）** → 將 GCode 命令轉發給 CNC 控制器，並將回應回傳。

沒有任何形式的本地使用者介面。所有使用者互動都透過瀏覽器遠端進行。

```mermaid
graph LR
    PC["PC / 瀏覽器\n(Web UI)"]
    C3["ESP32-C3-BARE\n(WiFi 橋接器)"]
    CNC["CNC 控制器\n(Grbl / grblHAL / FluidNC)"]

    PC <-->|"HTTP / WebSocket\n(WiFi 802.11)"| C3
    C3 <-->|"UART0（序列埠）\nTX=GPIO21 RX=GPIO20\n115200 鮑率"| CNC
```

---

## 2. 硬體設定檔

| Property | Value |
|---|---|
| SoC | ESP32-C3 (single-core RISC-V, 160 MHz) |
| Flash | 4 MB (DIO, 80 MHz) |
| PSRAM | None |
| Display | None (headless) |
| Touch | None |
| Bluetooth | Not used (WiFi-only variants) |
| USB | USB-JTAG/CDC only (no USB OTG) |
| UART (CNC) | UART0 — TX: GPIO21, RX: GPIO20 |
| UART baud | 115200, 8N1, no flow control |
| SD card | SPI via multiplexer — **pins TBD, implementation deferred** |
| Board hostname | `ESP32-C3-BARE` |
| WiFi fallback | Mode 1 (stay in STA on connection failure) |
| Board name str | `"ESP32-C3-BARE"` |
| Board version | `"v1.0"` |

---

## 3. 模組架構

### 3.1 儲存庫目錄結構

```
boards/ESP32_C3_BARE/
├── board_config.cmake          # IDF_TARGET、sdkconfig 選擇、功能覆寫
├── flash_params.json           # esptool 燒錄參數（晶片、模式、頻率、重置）
├── partitions_4mb.csv          # 4MB flash 的單一 OTA 分割表
├── sdkconfig.4mb.wifi          # 4MB WiFi 建置的預設 sdkconfig
├── build_scripts/
│   ├── build_one.py            # CLI 進入點：建置或檢查單一變體
│   ├── common.py               # 共用建置輔助：build_variant、check_variant
│   └── variants.py             # 變體定義與 make_variant_args()
└── components/
    └── bsp/
        ├── CMakeLists.txt      # BSP IDF 元件註冊
        ├── board_config.h      # 引腳指派與硬體常數
        ├── board_init.h / .c   # board_init()、board_get_name()、board_get_version()
        ├── serial_def.h        # esp3dSerialConfig 的外部的宣告
        ├── sd_def.h            # SD 卡設定（透過多工器走 SPI，引腳為 NC）
        └── tasks_def.h         # FreeRTOS 任務大小、優先權與緩衝區大小
```

### 3.2 元件關係

```mermaid
graph TD
    subgraph Build_Scripts["建置指令碼"]
        B1["build_one.py\nmain()"]
        B2["common.py\nbuild_variant()\ncheck_variant()"]
        B3["variants.py\nmake_variant_args()\nVARIANTS{}"]
        B1 --> B2
        B1 --> B3
        B2 --> B3
    end

    subgraph BSP["BSP 元件（components/bsp/）"]
        H1["board_config.h\n引腳定義、UART 參數"]
        H2["tasks_def.h\n堆疊大小、優先權"]
        H3["board_init.c\nboard_init()"]
        H4["serial_def.h\nesp3dSerialConfig"]
        H5["sd_def.h\nesp3dSdConfig"]
        H3 --> H1
        H4 --> H1
        H4 --> H2
        H5 --> H1
    end

    subgraph Config["開發板設定"]
        C1["board_config.cmake\nIDF_TARGET、sdkconfig、\n強制關閉的功能"]
        C2["sdkconfig.4mb.wifi\nCPU、WiFi、HTTP、RTOS\n預設值"]
        C3["partitions_4mb.csv\nFlash 分割區配置"]
        C4["flash_params.json\nDIO 80MHz esp32c3"]
        C1 --> C2
        C1 --> C3
    end

    Build_Scripts -->|"以 CMake -D 旗標\n呼叫 idf.py"| Config
    Config -->|"載入 BSP 標頭檔路徑"| BSP
    BSP -->|"被使用於"| CORE["核心平台\n（esp3d_core、serial_client、\nnetwork、http_service）"]
```

---

## 4. BSP 元件

此開發板的 BSP 刻意保持精簡——沒有顯示器、沒有觸控控制器、沒有編碼器，也沒有出廠救援應用程式。

### 4.1 `board_init.c`

```c
esp_err_t board_init(void)       // logs board name and returns ESP_OK
const char* board_get_name()     // returns "ESP32-C3-BARE"
const char* board_get_version()  // returns "v1.0"
```

與配備顯示器的開發板（會呼叫 `init_lvgl()`、`init_touch_controller()`、`lvgl_flush_cb()` 等）相比，此 BSP 在啟動時不做任何週邊初始化。韌體所需的所有硬體（UART、WiFi、HTTP 堆疊）都由核心平台中 respective 的模組完成初始化。

### 4.2 `board_config.h` — 引腳指派

| 常數 | 值 | 說明 |
|---|---|---|
| `UART_TX_PIN` | `GPIO_NUM_21` | UART0 TX → CNC RX |
| `UART_RX_PIN` | `GPIO_NUM_20` | UART0 RX ← CNC TX |
| `UART_BAUD_RATE_BPS` | `115200` | 預設 CNC 鮑率 |
| `UART_PORT_IDX` | `UART_NUM_0` | 硬體 UART 埠 |
| `UART_RX_BUFFER_SIZE` | `512` | UART RX 環形緩衝區 |
| `UART_RX_FLUSH_TIMEOUT` | `1500` ms | 閒置清除逾時 |
| `SD_MISO/MOSI/CLK/CS` | `GPIO_NUM_NC` | **未連接——SD 功能延後** |
| `SD_SPI_FREQ_KHZ` | `4000` | 實作 SD 時的 SPI 頻率 |

### 4.3 `tasks_def.h` — FreeRTOS 資源配置

由於 ESP32-C3 是**單核心**，所有任務都使用 Core 0。不像雙核心開發板（Xtensa / ESP32-S3）那样存在 Core 1 / Core 0 的區分。

完整表格請參見 [§8 FreeRTOS 任務分佈](#8-freertos-任務分佈)。

### 4.4 `sd_def.h` — SD 卡（延後）

SD 卡透過多工器使用 SPI。目前四個 SPI 引腳皆為 `GPIO_NUM_NC`。設定結構 `esp3dSdConfig` 已存在且型別正確，但硬體尚未接線。在多工器設計定案並指派引腳之前，請勿啟用 `SD_CARD_SERVICE`。

### 4.5 CMake 相依性

BSP 元件宣告了下列 IDF 元件需求：

```
esp_timer  |  esp3d_log  |  nvs_flash  |  driver  |  esp3d_activity_manager
```

不存在任何 LVGL、顯示器驅動程式或觸控驅動程式的相依性。

---

## 5. 建置系統

### 5.1 腳本職責

| 腳本 | 角色 |
|---|---|
| `build_one.py` | CLI 進入點：解析變體名稱與旗標，並分派給 `build_variant()` 或 `check_variant()` |
| `common.py` | 底層建置引擎：呼叫 `idf.py`、強制 `IDF_TARGET=esp32c3`、管理建置目錄、產生 flash 對應表 |
| `variants.py` | 資料層：定義 `VARIANTS` 字典與 `make_variant_args()` 工廠 |

### 5.2 `make_variant_args()` 模式

`ROOT_CMAKE_OPTIONS` 中列出的所有 CMake 選項會先設為 `OFF`，然後才將各變體專用的旗標切換為 `ON`。這種先建立白名單再啟用的明確模式，可防止過期或繼承而來的 CMake 快取值啟用非預期的功能。

```python
DEFAULT_OFF_CMAKE_ARGS = ["-D", "OPTION_A=OFF", "-D", "OPTION_B=OFF", ...]

def make_variant_args(*on_flags):
    args = DEFAULT_OFF_CMAKE_ARGS.copy()
    for flag in on_flags:          # e.g. "WIFI_SERVICE=ON"
        args.extend(["-D", flag])
    return args
```

### 5.3 建置流程

```mermaid
flowchart TD
    CLI["python build_one.py\n<variant> [--clean] [--check]"]
    PARSE["解析變體名稱\n來自 VARIANTS + FACTORY_VARIANTS"]
    CHECK{"--check 旗標？"}
    CLEAN{"--clean 旗標？"}
    RM["移除 build 目錄\n與 installer 目錄"]
    RECONF["idf.py reconfigure\n（僅 CMake 設定）"]
    BUILD["idf.py build\n（強制 IDF_TARGET=esp32c3）"]
    SIZE["idf.py size\n（列印大小報告）"]
    MAP["generate_flash_map()\n→ installer/<config>/<config>.json"]
    OK["結束碼 0 - 成功"]
    FAIL["結束碼非 0 - 失敗"]

    CLI --> PARSE --> CHECK
    CHECK -->|是| RECONF
    CHECK -->|否| CLEAN
    CLEAN -->|是| RM --> OK
    CLEAN -->|否| BUILD
    RECONF -->|"rc == 0"| OK
    RECONF -->|"rc != 0"| FAIL
    BUILD -->|"rc != 0"| FAIL
    BUILD -->|"rc == 0"| SIZE --> MAP --> OK
```

### 5.4 IDF 目標強制執行

`common.py` writes a `.idf_target` marker file in the build directory. On the next invocation, if the cached target differs from `"esp32c3"`, the entire build directory is **deleted** before reconfiguring. This prevents subtle cross-target CMake cache corruption.

```python
EXPECTED_IDF_TARGET = "esp32c3"

def _ensure_clean_build_dir(build_dir):
    marker = os.path.join(build_dir, ".idf_target")
    if os.path.isdir(build_dir):
        cached = open(marker).read().strip() if os.path.isfile(marker) else None
        if cached != EXPECTED_IDF_TARGET:
            shutil.rmtree(build_dir)   # wipe stale build
```

### 5.5 正式版與開發版建置

| 旗標 | 效果 |
|---|---|
| *（預設）* | 自動注入 `PROD_BUILD=ON` |
| 傳遞給腳本的 `--dev` | 不加入 `PROD_BUILD` — 除錯記錄與斷言作用中 |

### 5.6 平行建置支援

`--jobs=N` 參數會透過 `CMAKE_BUILD_PARALLEL_LEVEL` 轉發（而非透過不受支援的 `idf.py -j`）。在協調多開發板平行建置時，此參數由 `build_mgr.py` 向下傳遞（請參見 [tools_build_scripts.md](tools_build_scripts.md)）。

### 5.7 輸出目錄

```
<repo_root>/
├── build/
│   ├── c3_4mb_wifi_grblhal/     ← idf.py build output
│   ├── c3_4mb_wifi_grbl/
│   └── c3_4mb_wifi_fluidnc/
└── installer/
    └── ESP32_C3_BARE_4MB_wifi_<firmware>/
        └── ESP32_C3_BARE_4MB_wifi_<firmware>.json   ← flash map
```

---

## 6. 建置變體

此開發板**沒有出廠變體**（`FACTORY_VARIANTS = {}`）。沒有自訂 bootloader、沒有出廠救援應用程式，開機時也沒有 OTA 資料備份／還原機制——這些在 `pibot_pendant_v1_0` 等完整手把型開發板上都有完整支援。

### 6.1 變體一覽

| 變體名稱 | CNC 韌體 | WiFi | Serial | mDNS | SSDP | WebUI | Time | Update | 建置目錄 |
|---|---|---|---|---|---|---|---|---|---|
| `4mb_wifi_grblhal` | grblHAL | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | `build/c3_4mb_wifi_grblhal` |
| `4mb_wifi_grbl` | Grbl | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | `build/c3_4mb_wifi_grbl` |
| `4mb_wifi_fluidnc` | FluidNC | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | `build/c3_4mb_wifi_fluidnc` |
| `4mb_wifi_marlin` | Marlin（a14 前置作業） | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | `build/c3_4mb_wifi_marlin` |

四個變體共用完全相同的功能集——唯一的差異是 `TARGET_FW_*` 旗標，它決定編入哪一種 CNC 回應解析器與 GCode 流量控制邏輯。關於解析器層級的差異，請參閱 [cnc_grbl.md](cnc_grbl.md)、[cnc_grblhal.md](cnc_grblhal.md) 與 [cnc_fluidnc.md](cnc_fluidnc.md)。

### 6.2 已啟用的功能集（所有變體）

```mermaid
graph LR
    subgraph ON["永遠開啟"]
        WIFI["WIFI_SERVICE"]
        SER["SERIAL_SERVICE"]
        WEB["WEB_SERVICES\n+ WEBUI_SERVER"]
        MDNS["MDNS_SERVICE"]
        SSDP["SSDP_SERVICE"]
        TIME["TIME_SERVICE"]
        UPD["UPDATE_SERVICE"]
    end

    subgraph OFF["永遠關閉（開發板限制）"]
        HTTPS["HTTPS_SERVICE\n(無 PSRAM)"]
        USB["USB_SERIAL_SERVICE\n(無 OTG)"]
        TFT["TFT_UI_SERVICE\n(無顯示器)"]
        BT["BT_SERVICE"]
        SD["SD_CARD_SERVICE\n(引腳待定)"]
    end
```

**a14：**安裝程式目錄名稱來自 CMake（`installer_config_name(cmake_args, build_dir)` 會讀取 `<build_dir>/build_config_name.txt`，其中帶有 `_LOG_<LEVEL>` 後綴；若無則退回使用 `build_config_name()`）。此開發板沒有螢幕，因此沒有 `ui_resources`，也沒有 `--build-name`。

---

## 7. 燒錄記憶體配置

分割區配置採用**單一 OTA 槽位**，沒有 `ota_1` 分割區，以犧牲重複更新的安全性，換取較大的應用程式區域，以及供 WebUI 資源與使用者檔案使用的大型 SPIFFS 磁區。

```
4MB Flash (0x000000 – 0x3FFFFF)
┌─────────────────────────────────────────────────────────────────┐
│ 0x0000  – 0x8FFF  │  Bootloader + Partition Table  (36 KB)      │
├─────────────────────────────────────────────────────────────────┤
│ 0x9000  – 0xBFFF  │  nvs          (12 KB)                       │
├─────────────────────────────────────────────────────────────────┤
│ 0xC000  – 0xDFFF  │  otadata      ( 8 KB)                       │
├─────────────────────────────────────────────────────────────────┤
│ 0x10000 – 0x1CFFF │  app0 / ota_0  (1.75 MB)  ← firmware image │
├─────────────────────────────────────────────────────────────────┤
│ 0x1D0000– 0x3FFFFF│  flashfs (SPIFFS)  (2.1875 MB) ← WebUI     │
└─────────────────────────────────────────────────────────────────┘
```

> **注意：**沒有 `ota_1` 分割區。OTA 更新會直接覆寫 `ota_0`。若更新程序中斷，裝置可能無法開機，必須透過 USB 重新燒錄才行。

### 燒錄參數（`flash_params.json`）

| 參數 | 值 |
|---|---|
| chip | `esp32c3` |
| flash_mode | `dio` |
| flash_freq | `80m` |
| before | `default_reset` |
| after | `hard_reset` |

---

## 8. FreeRTOS 任務分佈

ESP32-C3 為**單核心**，所有任務都固定在 Core 0 上。沒有 LVGL 任務（Core 1）、沒有 UI 渲染任務，也沒有顯示器更新中斷。其排程模型比雙核心開發板單純。

```mermaid
graph TD
    subgraph Core0["Core 0 - 所有任務"]
        T1["網路任務 (tftNetwork)\n堆疊：4096 B | 優先權：0"]
        T2["串流任務 (tftStream)\n堆疊：8192 B | 優先權：0"]
        T3["UART RX (esp3d_serial_rx_task)\n堆疊：4096 B | 優先權：10"]
        T4["GCode Host (esp3d_gcode_host_task)\n堆疊：4096 B | 優先權：14"]
        T5["Socket RX (esp3d_socket_rx_task)\n堆疊：4096 B | 優先權：5"]
        T6["WS RX / WS Client\n堆疊：4096-8192 B | 優先權：5"]
        T7["渲染 RX\n堆疊：4096 B | 優先權：5"]
        T8["HTTP 常駐程式 (httpd)\n堆疊：6144 B"]
        T9["暫時性任務：wifi_scan, server_scan\n堆疊：4096 B | 優先權：1"]
    end
```

### 任務大小參考

| Task | Stack | Priority | Core |
|---|---|---|---|
| Network (`tftNetwork`) | 4096 B | 0 | 0 |
| Stream (`tftStream`) | 8192 B | 0 | 0 |
| UART RX | 4096 B | 10 | 0 |
| GCode host | 4096 B | 14 | 0 |
| Socket RX | 4096 B | 5 | 0 |
| WS RX | 4096 B | 5 | 0 |
| WS client | 8192 B | 5 | 0 |
| Rendering RX | 4096 B | 5 | 0 |
| HTTP daemon | 6144 B | — | 0 |
| wifi_scan / server_scan | 4096 B | 1 | 0 |

**Chunk size:** `STREAM_CHUNK_SIZE = 1024 B` (no PSRAM; scales up on PSRAM-equipped boards).

**HTTP limits (no PSRAM):**

| Constant | Value |
|---|---|
| `ESP3D_HTTP_MAX_OPEN_SOCKETS` | 4 |
| `ESP3D_HTTP_BACKLOG` | 4 |
| `ESP3D_HTTP_STACK_SIZE` | 6144 B |
| `ESP3D_HTTP_UPLOAD_READ_SIZE` | 256 B |
| `ESP3D_HTTP_UPLOAD_WRITE_SIZE` | 256 B |
| `ESP3D_HTTP_HEADER_MAX_LEN` | 300 B |

---

## 9. 功能限制

The following features are **permanently disabled** by `board_config.cmake` regardless of the CMake flags passed by the caller:

| Feature flag | Reason forced OFF |
|---|---|
| `HTTPS_SERVICE` | TLS buffers (~50 KB/connection) require PSRAM — C3 has none |
| `USB_SERIAL_SERVICE` | ESP32-C3 has USB-JTAG/CDC only; no USB OTG peripheral |
| `TFT_UI_SERVICE` | No display hardware on this board |

The following features are **absent from all variant definitions** (OFF by omission):

| Feature | Note |
|---|---|
| `BT_SERVICE` | Not used; WiFi and BT are mutually exclusive on the C3 under RAM constraints |
| `SD_CARD_SERVICE` | SD hardware not yet wired (see [§4.4](#44-sd_defh--sd-卡延後)) |
| `LUA_INTERPRETER_SERVICE` | Not required for a headless bridge |
| `SOCKET_CLIENT_SERVICE` | Not applicable — WiFi is the *remote* link, not the *CNC* link |
| `WS_CLIENT_SERVICE` | Not required |
| `NOTIFICATIONS_SERVICE` | Not required |
| `CAMERA_SERVICE` | No camera hardware |

For the system-wide constraints table (WiFi vs. BT, SOCKET_CLIENT vs. WEB_SERVICES, etc.), refer to [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md).

---

## 10. 建置工作流程

### 10.1 Prerequisites

- ESP-IDF v5.4.3 installed and sourced (or `IDF_PATH` environment variable set).
- Python 3.x available on the system path.

### 10.2 建置單一變體

```bash
# From the board's build_scripts directory:
python build_one.py 4mb_wifi_grblhal
python build_one.py 4mb_wifi_grbl
python build_one.py 4mb_wifi_fluidnc

# Clean build (remove build dir, then exit — no compilation):
python build_one.py 4mb_wifi_fluidnc --clean

# Config check only (CMake reconfigure, no compilation):
python build_one.py 4mb_wifi_grblhal --check

# Development build (PROD_BUILD=OFF, debug logging active):
python build_one.py 4mb_wifi_grbl --dev

# With parallel jobs (passed as CMAKE_BUILD_PARALLEL_LEVEL):
python build_one.py 4mb_wifi_grblhal --jobs=8
```

### 10.3 透過 Build Manager 建置

```bash
# From repo root — build all variants across all boards:
python tools/build_scripts/build_mgr.py

# Target this board specifically:
python tools/build_scripts/build_mgr.py --board ESP32_C3_BARE
```

如需 `build_mgr.py` 的說明，請參見 [tools_build_scripts.md](tools_build_scripts.md)。

### 10.4 燒錄

```bash
# Using idf.py directly:
idf.py -B build/c3_4mb_wifi_grblhal flash monitor

# Using flash_mgr (after build — uses generated flash map JSON):
python tools/flash_scripts/flash_mgr.py \
    --variant-dir installer/ESP32_C3_BARE_4MB_wifi_grblhal \
    --port /dev/ttyUSB0
```

### 10.5 sdkconfig 管理

檔案 `sdkconfig.4mb.wifi` 包含此開發板的預設 `CONFIG_*` 值。它**只會被套用一次**——也就是在 `build/<variant>/sdkconfig` 檔案尚不存在時。首次建置之後，`menuconfig` 的變更會在 `cmake` 多次執行之間保留下來。

若要重設為開發板預設值：

```bash
rm build/c3_4mb_wifi_<firmware>/sdkconfig
python build_one.py <variant>
```

> **請勿直接編輯** `build/<variant>/sdkconfig` 來做永久變更——請改為編輯 `sdkconfig.4mb.wifi`。

---

## 11. 與其他開發板的功能比較

| 功能 | ESP32_C3_BARE | pibot_pendant_v1_0 | esp32_2432s028r | esp32s3_8048s043c |
|---|---|---|---|---|
| SoC | ESP32-C3（RISC-V） | ESP32-S3 | ESP32（Xtensa） | ESP32-S3 |
| 核心數 | 1 | 2 | 2 | 2 |
| Flash | 4 MB | 16 MB | 4 MB | 8 MB |
| PSRAM | 無 | 8 MB | 無 | 8 MB |
| 顯示器 | 無（headless） | ILI9341 SPI | ILI9341 SPI | RGB 並行 |
| 觸控 | 無 | XPT2046 | XPT2046 | GT911 |
| LVGL / UI | 否 | 是 | 是 | 是 |
| WiFi | 是 | 是 | 是 | 是 |
| 藍牙 | 未使用 | BT SPP / BLE | — | — |
| HTTPS | 否（無 PSRAM） | 是 | 否（無 PSRAM） | 是 |
| USB 序列 | 否（無 OTG） | 否 | 否 | 是 |
| 出廠應用程式 | 否 | 是 | 是 | 是 |
| 自訂 bootloader | 否 | 是 | 否 | 否 |
| 編碼器 | 否 | 是 | 否 | 否 |
| 蜂鳴器 | 否 | 是 | 否 | 是 |

---

## 12. 相關文件

| 文件 | 相關性 |
|---|---|
| [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) | 功能相容性、WiFi/CNC 使用模式、資源「ticket」配額 |
| [features.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/features.md) | 完整的硬體 × SKU 功能矩陣 |
| [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | 堆積記憶體、碎片、WiFi 與 BT 的 RAM 預算 |
| [board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md) | 一般開發板建置慣例 |
| [tools_build_scripts.md](tools_build_scripts.md) | `build_mgr.py`、`generate_resources.py`、`flash_mgr.py` |
| [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | GCode host 服務架構 |
| [gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) | GCode 串流狀態機與流量控制 |
| [cnc_grbl.md](cnc_grbl.md) | Grbl 目標：剖析器、回應處理 |
| [cnc_grblhal.md](cnc_grblhal.md) | grblHAL 目標：剖析器、流量控制 |
| [cnc_fluidnc.md](cnc_fluidnc.md) | FluidNC 目標：剖析器、檔案串流 |
| [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | 傳輸生命週期與狀態模型 |
| [mdns.md](mdns.md) | mDNS 註冊服務參考 |
| [pibot_pendant_v1_0_bsp.md](pibot_pendant_v1_0_bsp.md) | 完整手把式 BSP（對照參考） |
| [tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md) | 開發工具（序列橋接、WebSocket 測試、模擬器） |
