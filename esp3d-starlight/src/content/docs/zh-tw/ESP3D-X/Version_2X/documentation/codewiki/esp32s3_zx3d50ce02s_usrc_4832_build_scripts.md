---
title: "ESP32-S3 ZX3D50CE02S USRC 4832 — 建置指令碼"
---

# ESP32-S3 ZX3D50CE02S USRC 4832 — 建置指令碼

## 簡介

`esp32s3_zx3d50ce02s_usrc_4832_build_scripts` 模組提供以 Python 為基礎的建置自動化層，供 **ESP32-S3 ZX3D50CE02S USRC 4832** 開發板使用——該板採用 480×320 顯示面板，透過 Intel 8080（i80）並匯流排搭配 ST7796 控制器驅動。這三個指令碼位於 `boards/esp32s3_zx3d50ce02s_usrc_4832/build_scripts/` 之下，將 ESP-IDF 的 `idf.py` 包裝起來，以自動化完整的韌體變體多步驟流程：CMake 設定、UI 資源分割區產生、出廠產物注入、安裝程式封裝，以及燒錄對照表（flash-map）建立。

這種三檔案的配置與儲存庫中其他所有開發板的建置指令碼一致（例如 `esp32s3_hmi43v3`、`pibot_pendant_v1_0`、`esp32s3_8048s070c`）。共用的全域工具位於 [`tools_build_scripts`](tools_build_scripts.md)。此開發板的附隨執行期模組則記錄於 [`esp32s3_zx3d50ce02s_usrc_4832_bsp`](esp32s3_zx3d50ce02s_usrc_4832_bsp.md) 與 [`esp32s3_zx3d50ce02s_usrc_4832_factory_app`](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md)。

---

## 模組架構

```mermaid
graph TD
    A["build_one.py\n進入點／CLI"]
    B["common.py\n建置流程輔助工具"]
    C["variants.py\n變體目錄"]

    A -->|"匯入 VARIANTS、\nFACTORY_VARIANTS"| C
    A -->|"呼叫 build_variant()、\ncheck_variant()"| B
    C -->|"make_variant_args()\n產生 cmake 旗標清單"| C
    B -->|"從 config 讀取 cmake_args"| C

    B --> D["idf.py\nESP-IDF v5.4.3"]
    B --> E["generate_resources.py\nUI 分割區建置器"]
    B --> F["package_user_resources_kit.py\nUI 套件組裝器"]
    B --> G["flash_mgr.py\nFlash 映射表產生器"]

    style A fill:#4a6da7,color:#fff
    style B fill:#4a6da7,color:#fff
    style C fill:#4a6da7,color:#fff
    style D fill:#5a5a5a,color:#fff
    style E fill:#5a5a5a,color:#fff
    style F fill:#5a5a5a,color:#fff
    style G fill:#5a5a5a,color:#fff
```

### 檔案職責

| 檔案 | 角色 | 關鍵符號 |
|---|---|---|
| `build_one.py` | CLI 進入點——解析變體名稱，並委派給輔助函式 | `main()` |
| `common.py` | 實作完整建置流程的無狀態輔助函式 | `build_variant()`、`check_variant()` |
| `variants.py` | 此開發板所有有效韌體組態的宣告式目錄 | `VARIANTS`、`FACTORY_VARIANTS`、`make_variant_args()` |

---

## 元件參考

### `variants.py` — 變體目錄

#### `make_variant_args(*on_flags)`

為單一變體產生具決定性且可重現的 CMake `-D` 引數清單。此函式從 `DEFAULT_OFF_CMAKE_ARGS` 開始——依據完整的 `ROOT_CMAKE_OPTIONS` 清單，將每個可辨識的 CMake 選項設為 `OFF`——然後針對 `on_flags` 中每個明確要求的項目附加 `-D <flag>`。

這種**先全部設為 OFF、再選擇性設為 ON**的方式，可防止共用同一建置目錄的變體之間殘留的過期快取值互相滲透，並使每個變體的組態完全自我描述。

```python
# Conceptual output of make_variant_args for the wifi/FluidNC variant:
# ["-D", "ESP32_PIBOT_CNC_PENDANT_V1=OFF", "-D", "DLC32_MAX_LCD=OFF", ...,
#  "-D", "ESP32S3_ZX3D50CE02S_USRC_4832=ON", "-D", "MEMORY_8_MB=ON",
#  "-D", "TARGET_FW_FLUIDNC=ON", "-D", "WIFI_SERVICE=ON", ...]
```

`ROOT_CMAKE_OPTIONS` 涵蓋韌體建置系統所知的所有開關：開發板選擇、快閃記憶體大小、PSRAM 大小、韌體目標、傳輸服務以及功能旗標。任何未明確設為 ON 的選項都會被強制設為 OFF。

#### `VARIANTS` — 量產韌體目錄

| 鍵值 | 快閃記憶體 | 傳輸方式 | 韌體 | 值得注意的額外旗標 |
|---|---|---|---|---|
| `8mb_wifi_fluidnc` | 8 MB | WiFi (Socket Client) | FluidNC | `MDNS_SERVICE`、`LUA_INTERPRETER_SERVICE` |
| `8mb_serial_fluidnc` | 8 MB | 序列埠 | FluidNC | _（精簡功能集）_ |
| `8mb_serial_grbl` | 8 MB | 序列埠 | GRBL | _（精簡功能集）_ |
| `8mb_wifi_grblhal` | 8 MB | WiFi (Socket Client) | GrblHAL | `MDNS_SERVICE` |

所有量產變體都會啟用 `SERIAL_SERVICE`、`TFT_UI_SERVICE`、`TFT_TOUCH_SERVICE` 與 `UPDATE_SERVICE`。

> **WiFi 變體**使用 `SOCKET_CLIENT_SERVICE=ON`（透過 TCP socket 連線至 CNC 控制器），不含 WebUI 堆疊——這與將 WiFi 作為 CNC 傳輸層的模型一致。`cmake/sanity_check.cmake` 會強制 `SOCKET_CLIENT_SERVICE` 與 WebUI 服務（`SSDP_SERVICE`、`WEBUI_SERVER`、`WS_SERVER_SERVICE`）之間互斥。

#### `FACTORY_VARIANTS` — 出廠韌體目錄

| 鍵值 | 快閃記憶體 | 工作目錄 |
|---|---|---|
| `factory_8mb` | 8 MB | `boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/` |

出廠變體使用專屬的工作目錄（`Factory/`）與建置基底（`Factory/build/`）。其輸出會收集到 `Factory/installer/ESP3D-FACTORY_8MB/` 之下，並在每次量產建置期間由 `copy_factory_artifacts()` 注入到量產安裝程式目錄中。

---

### `build_one.py` — CLI 進入點

#### `main()`

提供一個精簡的命令列介面，用於觸發單一指定名稱的變體建置。它會將 `FACTORY_VARIANTS` 與 `VARIANTS` 結合成一個查詢用的 dict，解析要求的名稱，然後完全委派給 `common.py` 中的 `build_variant()` 或 `check_variant()`。

**用法：**
```bash
python build_one.py <variant_name> [--clean] [--check]

# Examples
python build_one.py 8mb_wifi_fluidnc
python build_one.py 8mb_serial_grbl --clean
python build_one.py 8mb_wifi_grblhal --check

# List all available variants
python build_one.py
```

**支援的模式：**

| 旗標 | 行為 |
|---|---|
| _(none)_ | 完整流程——設定、產生資源、編譯、打包 |
| `--clean` | 清除建置目錄與安裝程式目錄，然後結束（不重新建置） |
| `--check` | 只執行 CMake `reconfigure`——驗證所有旗標而不進行編譯 |

程序結束代碼即為被委派函式的傳回值（0 = 成功）。

---

### `common.py` — 建置流程輔助函式

#### `check_variant(config)`

執行 `idf.py reconfigure`（只跑 CMake 設定階段），以驗證某個變體的 CMake 旗標是否一致、且所有 ESP-IDF 健全性檢查都能通過——不會產生任何二進位檔。成功時傳回 0。

#### `build_variant(config)`

協調單一變體的完整建置流程。成功時傳回 0，任何失敗時傳回非零值。

```mermaid
flowchart TD
    START([已呼叫 build_variant])
    CLEAN{--clean 旗標？}
    CLEAN_OP["clean_build_dir()\n移除 build_dir + installer_dir"]
    PREP["prepare_build_dir()\n寫入 .idf_target 標記\n若目標錯誤則清空目錄"]
    GENRES["generate_resources()\n產生 ui_resources_*.bin\n+ esp3d_ui_offsets.h"]
    BUILD["run_cmake_build()\nidf.py build\nIDF_TARGET=esp32s3"]
    SIZE["_show_size_report()\nidf.py size"]
    PROD{"是否為正式版本？\n(cwd == REPO_ROOT)"}
    FACTORY_COPY["copy_factory_artifacts()\nBootloader + 分割區\n來自 Factory/installer/"]
    UI_COPY["_copy_ui_resources_bin()\n將 *.bin 複製到 installer/"]
    KIT["_package_user_resources_kit()\n組裝 ui_resources_kit/"]
    LOG["_log_firmware_artifacts()\n附加 installer_history.log"]
    FLASHMAP["generate_flash_map()\nflash_mgr.py --generate"]
    END([傳回 0])
    FAIL([傳回非零值])

    START --> CLEAN
    CLEAN -->|是| CLEAN_OP --> END
    CLEAN -->|否| PREP --> GENRES
    GENRES -->|失敗| FAIL
    GENRES -->|成功| BUILD
    BUILD -->|失敗| FAIL
    BUILD -->|成功| SIZE --> PROD
    PROD -->|工廠版本| END
    PROD -->|量產版本| FACTORY_COPY
    FACTORY_COPY -->|失敗| FAIL
    FACTORY_COPY -->|確定| UI_COPY --> KIT --> LOG --> FLASHMAP --> END

    style FAIL fill:#b03030,color:#fff
    style END fill:#27863a,color:#fff
```

---

#### 管道步驟詳細說明

##### `prepare_build_dir(build_dir)` / `_ensure_clean_build_dir(build_dir)`

會在建置目錄中寫入一個 `.idf_target` 標記檔（`esp32s3`）。每次呼叫時都會將快取的 target 與 `EXPECTED_IDF_TARGET = "esp32s3"` 進行比對；若該目錄先前曾被用於其他 target，則會自動清空後再重新寫入標記檔。這樣可避免在 monorepo 中多個開發板 target 共用同一個 `build/` 路徑時，產生難以察覺的 CMake 快取損壞問題。

##### `generate_resources(cmake_args, build_dir)`

以下列參數呼叫 `tools/build_scripts/generate_resources.py`：
- `--variant` 設定為由 `resource_variant_string()` 推算出的資源變體字串（例如 `8mb_wifi_fluidnc`）
- `--resolution res_480_320` — 固定的開發板常數，對應開發板 CMake 設定中的 `RESOLUTION_SCREEN`
- `--partition-csv partitions_8mb.csv`
- `--out <build_dir>`
- `--board-resources boards/esp32s3_zx3d50ce02s_usrc_4832/resources/`（僅在該目錄存在時才加入）

此步驟會在韌體編譯**之前**執行，讓 C++ 編譯器能找到 `esp3d_ui_offsets.h`。底層顯示硬體請參閱 [display_i80_drivers](display_i80_drivers.md)，SD 卡資源更新流程請參閱 [factory_update_actions_sd_flash](factory_update_actions_sd_flash.md)。

##### `run_cmake_build(cmake_args, cwd, build_dir)`

會呼叫：
```
python idf.py -B <build_dir> <cmake_args> -D PROD_BUILD=ON build
```
會將 `IDF_TARGET=esp32s3` 注入環境中。除非在命令列上傳入 `--dev`,否則會加上 `PROD_BUILD=ON`。當 `build_mgr.py` 轉接 `--jobs=N` 時,平行建置層級會透過 `CMAKE_BUILD_PARALLEL_LEVEL` 控制(idf.py 沒有原生的 `-j` 參數)。

##### `copy_factory_artifacts(cmake_args)`

對於 8 MB 的生產版本,會將出廠建置所產生的二進位檔(開機載入程式、分割表、出廠應用程式)從 `Factory/installer/ESP3D-FACTORY_8MB/` 複製到該版本的 installer 目錄。

**完整性檢查**:空的 installer 目錄(CMake 的 `file(MAKE_DIRECTORY)` 可能在設定階段建立)與不存在的目錄視為相同——只有包含至少一個 `bootloader_*.bin` 的目錄才算完整。若產出檔案缺失或不完整,`_build_missing_factory()` 會在繼續之前,先於同一程序中自動重新建置出廠版本。

> `size_report.txt` 明確排除在複製範圍之外:出廠應用程式的大小報告不得覆寫生產版本自己的報告,該報告由 `build_mgr.py` 另行寫入。

##### `_copy_ui_resources_bin(build_dir, installer_dir)`

將 `generate_resources()` 所產生的每個 `ui_resources_*.bin` 從建置目錄複製到 installer 目錄,使其能與韌體一同提供以供燒錄。

##### `_package_user_resources_kit(cmake_args, build_dir, installer_dir)`

呼叫 `tools/build_scripts/package_user_resources_kit.py`,在 installer 內組出一個獨立的 `ui_resources_kit/` 目錄。這個可自我包含的套件讓終端使用者無需完整儲存庫,即可自訂圖示、字型與主題色彩。

##### `generate_flash_map(config)`

針對 installer 目錄呼叫 `tools/flash_scripts/flash_mgr.py --generate`,並選擇性提供來自板子根目錄的 `flash_params.json`。所产生的燒錄版面 JSON 會由燒錄工具組使用。

---

#### 支援的輔助函式

| 函式 | 用途 |
|---|---|
| `build_config_name(cmake_args)` | 從 CMake 旗標推導出 installer 子目錄名稱(例如 `ESP32S3_ZX3D50CE02S_USRC_4832_8MB_wifi_fluidnc`) |
| `resource_variant_string(cmake_args)` | 推導出 `generate_resources.py` 所需的 `--variant` 字串(例如 `8mb_wifi_fluidnc`) |
| `installer_dir_for(config)` | 傳回某個 config 字典對應的 installer 輸出絕對路徑 |
| `parse_cmake_flags(cmake_args)` | 將 cmake 參數清單中的 `-D KEY=VAL` 配對解析為 `{KEY: VAL}` 字典 |
| `clean_build_dir(build_dir)` | 遞迴刪除建置目錄,並列印已刪除的內容 |
| `ensure_idf_py()` | 若在 `IDF_PATH` 找不到 `idf.py`,則以清楚的訊息中止 |
| `_show_size_report(build_dir, cwd)` | 在建置成功後執行 `idf.py size`,顯示易讀的 ELF 區段大小 |
| `_log_firmware_artifacts(...)` | 將帶有时间戳記的 `FACTORY` / `FIRMWARE` 項目附加到 `installer_history.log` |
| `_build_missing_factory(source_dir)` | 自動重新建置其輸出會供 `source_dir` 使用的出廠版本 |
| `_factory_artifacts_complete(source_dir)` | 只有當 `source_dir` 包含至少一個 `bootloader_*.bin` 時才傳回 `True` |

---

## a14 建置變更

- 安裝程式目錄名稱來自 CMake(`cmake/build_config_name.cmake`,其會附加記錄層級 `_LOG_<LEVEL>`):`installer_config_name(cmake_args, build_dir)` 會讀取 `<build_dir>/build_config_name.txt`,並在執行任何 configure 之前回退至 `build_config_name()`;`copy_factory_artifacts(cmake_args, build_dir)` 也使用它。
- `build_config_name()`(不含記錄後綴)會以 `--build-name` 的形式傳遞給 `generate_resources.py`,因此資源二進位檔可相符有無記錄的變體(建置尾端資訊,請參閱 [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md))。
- 新增 `8mb_serial_marlin` 變體(Marlin 前置作業,`TARGET_FW_MARLIN=ON`)。
- 已為 LVGL 9.6 重新產生 `components/bsp/lv_conf.h`(請參閱 [Board_Support_Packages.md](Board_Support_Packages.md))。

---

## 變體命名慣例

所有識別碼——`VARIANTS` 中的變體鍵、安裝程式子目錄名稱、資源變體字串,以及建置目錄名稱——都遵循相同的結構化模式:

```
8mb_wifi_fluidnc
│   │    └── CNC firmware:  fluidnc | grblhal | grbl
│   └──────── Transport:    wifi | serial | bt_serial | bt_ble | bt
└──────────── Flash size:   8mb
```

`build_config_name()` 與 `resource_variant_string()` 兩者都從相同的 CMake 旗標推導其輸出，自動讓四個識別名稱保持同步。

---

## 資料流程：旗標 → 安裝程式產物

```mermaid
flowchart LR
    subgraph variants.py
        V["VARIANTS / FACTORY_VARIANTS\n(cmake arg lists)"]
    end

    subgraph common.py
        PC["parse_cmake_flags()"]
        RVS["resource_variant_string()\n→ 8mb_wifi_fluidnc"]
        BCN["build_config_name()\n→ ESP32S3_ZX3D50CE02S_..._8MB_wifi_fluidnc"]
        GR["generate_resources.py\n(subprocess)"]
        IDF["idf.py build\n(subprocess)"]
    end

    subgraph "installer/<config_name>/"
        BOOT["bootloader_8MB.bin\n← from Factory"]
        PART["partitions_8MB.bin\n← from Factory"]
        FAC["factory_8MB.bin\n← from Factory"]
        FW["firmware.bin\n← from idf.py"]
        UI["ui_resources_*.bin\n← from generate_resources"]
        KIT["ui_resources_kit/\n← from package_user_kit"]
        MAP["flash_map.json\n← from flash_mgr"]
        LOG["installer_history.log\n← 累計稽核"]
    end

    V --> PC
    PC --> RVS --> GR --> UI
    PC --> BCN
    PC --> IDF --> FW
    GR --> KIT
    BCN -.->|"名稱"| BOOT & PART & FAC & FW & UI & KIT & MAP & LOG
```

---

## 目錄結構

```
boards/esp32s3_zx3d50ce02s_usrc_4832/
├── build_scripts/
│   ├── build_one.py              ← CLI entry point
│   ├── common.py                 ← Build pipeline helpers
│   └── variants.py               ← Variant catalog
├── Factory/
│   ├── build/
│   │   └── factory_8mb/          ← Factory build artifacts (idf.py output)
│   └── installer/
│       └── ESP3D-FACTORY_8MB/    ← bootloader_8MB.bin, partitions_8MB.bin,
│                                    factory_8MB.bin  (consumed by production builds)
└── resources/                    ← (optional) Board-specific UI icon/font overrides

build/                            ← Repo-root build tree (gitignored)
└── esp32s3_zx3d50ce02s_usrc_4832_8mb_wifi_fluidnc/
    ├── .idf_target               ← "esp32s3" target marker
    ├── ui_resources_*.bin
    └── ui_resources_manifest_*.json

installer/                        ← Repo-root installer packages (gitignored)
└── ESP32S3_ZX3D50CE02S_USRC_4832_8MB_wifi_fluidnc/
    ├── bootloader_8MB.bin
    ├── partitions_8MB.bin
    ├── factory_8MB.bin
    ├── firmware.bin
    ├── ui_resources_*.bin
    ├── ui_resources_kit/
    ├── flash_map.json
    └── installer_history.log
```

---

## 使用指南

### 先決條件

- 已安裝 ESP-IDF v5.4.3；`IDF_PATH` 環境變數需指向該目錄（預設為 `C:\Users\luc\esp\v5.4.3\esp-idf`）。
- 系統中可透過 `python` 或 `python3` 呼叫 Python 3.x。
- 在建立任何生產版本之前，必須至少已建立過出廠版本一次，否則 `build_variant()` 會自動觸發出廠版本的建立。

### 建立單一版本

```bash
cd boards/esp32s3_zx3d50ce02s_usrc_4832/build_scripts

# Full build
python build_one.py 8mb_wifi_fluidnc

# Wipe build and installer dirs, then exit (no rebuild)
python build_one.py 8mb_wifi_fluidnc --clean

# CMake configure check only — no binary output
python build_one.py 8mb_wifi_fluidnc --check

# List all available variants
python build_one.py
```

### 透過全域管理員建置所有版本

```bash
# From repo root
python tools/build_scripts/build_mgr.py --board esp32s3_zx3d50ce02s_usrc_4832
```

### 平行編譯

傳遞 `--jobs=N`（由 `build_mgr.py` 轉遞）以控制 `CMAKE_BUILD_PARALLEL_LEVEL`：

```bash
python build_one.py 8mb_wifi_fluidnc --jobs=8
```

### 開發版本建置（略過 PROD_BUILD）

```bash
python build_one.py 8mb_serial_fluidnc --dev
```

---

## 與其他模組的關係

```mermaid
graph TD
    BS["esp32s3_zx3d50ce02s_usrc_4832\nbuild_scripts\n（此模組）"]

    BSP["esp32s3_zx3d50ce02s_usrc_4832_bsp\nboard_init · LVGL · i80 flush · 觸控"]
    FAC["esp32s3_zx3d50ce02s_usrc_4832\nfactory_app\nFactory 韌體"]
    TBS["tools_build_scripts\ngenerate_resources · build_mgr\npackage_user_resources_kit"]
    HIDI80["display_i80_drivers\nST7796 i80 驅動程式\ndisp_st7796_i80"]

    BS -->|觸發下列項目的韌體建置| BSP
    BS -->|觸發下列項目的 Factory 建置| FAC
    BS -->|呼叫下列來源的指令碼| TBS
    BSP -->|使用硬體層| HIDI80

    style BS fill:#4a6da7,color:#fff
    style BSP fill:#2c7a4b,color:#fff
    style FAC fill:#2c7a4b,color:#fff
    style TBS fill:#7a5c2c,color:#fff
    style HIDI80 fill:#7a2c2c,color:#fff
```

- **[`esp32s3_zx3d50ce02s_usrc_4832_bsp`](esp32s3_zx3d50ce02s_usrc_4832_bsp.md)**：由量產變體編譯的開發板支援套件（Board Support Package）。提供 `board_init()`、LVGL 整合、i80 flush 完成回呼（`i80_flush_ready_cb`），以及觸控控制器初始化（`init_touch_controller`）。

- **[`esp32s3_zx3d50ce02s_usrc_4832_factory_app`](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md)**：由 `FACTORY_VARIANTS` 編譯的出廠韌體。其安裝程式輸出（`ESP3D-FACTORY_8MB/`）會在每次量產建置時被 `copy_factory_artifacts()` 取用。

- **[`tools_build_scripts`](tools_build_scripts.md)** *（同層模組）*：內含 `generate_resources.py`、`package_user_resources_kit.py`、`build_mgr.py`，以及 `common.py` 以子程序方式呼叫的燒錄工具。其他開發板的建置腳本（例如 [`esp32s3_hmi43v3_build_scripts`](esp32s3_hmi43v3_build_scripts.md)、[`esp32s3_8048s070c_build_scripts`](esp32s3_8048s070c_build_scripts.md)）也採用相同的模式。

- **[`display_i80_drivers`](display_i80_drivers.md)**：提供 `disp_st7796_i80` 硬體驅動程式——這是本開發板有別於 SPI 匯流排面板（例如 [`esp32_3248s035r`](esp32_3248s035r_build_scripts.md)，其使用 SPI 介面的 ST7796）或 RGB 並列面板（例如 [`esp32s3_8048s043c`](esp32s3_8048s043c_build_scripts.md)，其使用 ST7262）的關鍵差異點。

---

## 關鍵設計決策

### 全部設為 OFF 的旗標基準

`make_variant_args()` 會先將所有已知的 CMake 選項強制設為 `OFF`，再啟用要求的那一部分。因此每個變體字典都是完全自我描述的：新增或移除一個全域選項永遠不會悄悄改變既有變體的行為，而產生的 `cmake_args` 清單就是「哪些內容會被編進二進位檔」的唯一權威來源。

### 自動重建出廠產物

`copy_factory_artifacts()` 在複製之前會先檢查產物的完整性。空的安裝程式目錄（CMake 的 `file(MAKE_DIRECTORY)` 可能在設定階段建立）會被視為不存在——缺少 `bootloader_*.bin` 的目錄即被視為不完整。若出廠建置缺失或只有一部分，系統會在量產建置繼續之前於程序內重建，使全新簽出與清理後的建置完全具備自我修復能力，無需任何手動步驟。

### 透過 `.idf_target` 標記檔案隔離 IDF_TARGET

每個建置目錄中的 `.idf_target` 檔案可防止針對錯誤的 `IDF_TARGET` 執行建置。若快取值與 `esp32s3` 不同，該目錄會被自動清空。這點在同時存放 `esp32`、`esp32s3` 與 `esp32c3` 目標開發板的 monorepo 中格外重要——否則目標不符將會產生無聲錯誤的二進位檔。

### 韌體編譯前先行產生 UI 資源

`generate_resources()` 會在 `run_cmake_build()` 之前執行。這可確保 `esp3d_ui_offsets.h`（內含 UI 資源資料的快閃分割區偏移位址）在 C++ 編譯器處理任何包含它的原始檔之前就已存在，避免乾淨建置時出現找不到標頭檔的錯誤。

### 複製出廠產物時排除 `size_report.txt`

`copy_factory_artifacts()` 從出廠安裝程式目錄複製時，會明確跳過 `size_report.txt`。出廠應用程式的大小報告不得覆寫量產變體自己的報告，該報告是由 `build_mgr.py` 在主建置完成後另行寫入。

### 每個變體使用獨立的建置目錄

每個變體都有自己專屬的建置目錄（例如 `build/esp32s3_zx3d50ce02s_usrc_4832_8mb_wifi_fluidnc/`）。這讓所有變體都能共存並各自獨立重建，不會產生 CMake 快取衝突，代價是相比共用建置目錄需要額外的磁碟空間。
