---
title: "esp32s3_8048_touch_lcd_7_build_scripts"
---

# esp32s3_8048_touch_lcd_7_build_scripts

ESP32-S3 8048 Touch LCD 7 開發板的建置自動化腳本。此模組是產生該開發板可燒錄韌體產物的唯一進入點：它會設定 CMake 功能旗標、產生 UI 資源分割區、呼叫 ESP-IDF、複製出廠 bootloader 產物，並組裝最終的安裝目錄——全部只需一個 Python 指令。

---

## 模組總覽

```
boards/esp32s3_8048_touch_lcd_7/build_scripts/
├── variants.py     # Variant definitions: cmake flags, build/output paths
├── common.py       # Build orchestration, helper functions
└── build_one.py    # CLI entry point — build or check a single variant by name
```

此模組是儲存庫中眾多相同模式的開發板建置腳本模組之一。其同級模組（`esp32s3_8048s043c_build_scripts`、`esp32s3_8048s050c_build_scripts` 等）遵循完全相同的三檔案結構。最上層的 [`tools_build_scripts`](Build_and_Development_Tools.md) 模組（`tools/build_scripts/build_mgr.py`）在建置整個韌體矩陣時，會統一調度所有開發板。

---

## 架構

### 元件圖

```mermaid
graph TD
    subgraph esp32s3_8048_touch_lcd_7_build_scripts
        V[variants.py\nmake_variant_args\nVARIANTS / FACTORY_VARIANTS]
        C[common.py\nbuild_variant\ncheck_variant\n+ 輔助函式]
        BO[build_one.py\nmain]
    end

    BO -->|匯入| V
    BO -->|匯入| C
    C  -->|匯入| V

    subgraph External_Tools
        BMgr[tools/build_scripts/build_mgr.py]
        GR[tools/build_scripts/generate_resources.py]
        PK[tools/build_scripts/package_user_resources_kit.py]
        FM[tools/flash_scripts/flash_mgr.py]
        IDF[idf.py - ESP-IDF v5.x]
    end

    BMgr -->|子程序：build_one.py| BO
    C    -->|子程序| GR
    C    -->|子程序| PK
    C    -->|子程序| FM
    C    -->|子程序| IDF

    subgraph Inputs
        BCMAKE[board_config.cmake\npartitions_8mb.csv]
        FINSTALLER[Factory/installer/\nESP3D-FACTORY_8MB/]
        BRESOURCES[boards/esp32s3_8048_touch_lcd_7/\nresources/ - 可選]
    end

    V -->|路徑| BCMAKE
    C -->|讀取| FINSTALLER
    C -->|讀取| BRESOURCES

    subgraph Outputs
        BUILDDIR[build/esp32s3_8048_touch_lcd_7_variant/\nfirmware.bin + .elf]
        INSTALLER[installer/CONFIG_NAME/\n  bootloader_8MB.bin\n  partitions_8MB.bin\n  firmware.bin\n  ui_resources_8MB_x.bin\n  flash_map.json\n  installer_history.log\n  ui_resources_kit/]
    end

    C --> BUILDDIR
    C --> INSTALLER
```

### 建置流程（`build_variant`）

```mermaid
flowchart TD
    START([呼叫 build_variant]) --> CLEAN{--clean 旗標？}
    CLEAN -->|是| WIPE[rm build_dir\nrm installer_dir]
    WIPE --> EXIT0([回傳 0])

    CLEAN -->|否| PREP[prepare_build_dir\n建立 + 寫入 .idf_target 標記]
    PREP --> GENRES[generate_resources\nui_resources_8MB_x.bin\nesp3d_ui_offsets.h\nesp3d_theme_palettes.h]
    GENRES -->|失敗| FAILRES([失敗])
    GENRES -->|成功| BUILD[run_cmake_build\nidf.py -B build_dir build]
    BUILD -->|失敗| FAILBUILD([失敗])
    BUILD -->|成功| SIZE[_show_size_report\nidf.py size]

    SIZE --> FACTCHECK{cwd == REPO_ROOT？\n韌體變體？}
    FACTCHECK -->|否 - 出廠建置| DONE([成功])

    FACTCHECK -->|是 - 韌體建置| COPYF[copy_factory_artifacts\n開機載入程式 + 分割區\n來自 Factory/installer/]
    COPYF -->|缺少 - 自動重建| AUTOBUILD[_build_missing_factory\n先建置 factory_8mb]
    AUTOBUILD --> COPYF
    COPYF -->|失敗| FAILFACT([失敗])
    COPYF -->|成功| COPYUI[_copy_ui_resources_bin\nui_resources_8MB_x.bin 至 installer/]
    COPYUI --> KITPKG[_package_user_resources_kit\n組裝獨立的 SD 更新套件]
    KITPKG --> LOG[_log_firmware_artifacts\ninstaller_history.log]
    LOG --> FMAP[generate_flash_map\nflash_map.json 透過 flash_mgr.py]
    FMAP --> DONE2([成功])
```

---

## 檔案

### `variants.py` — 變體定義

宣告此開發板所有可組建的設定。會匯出兩個字典：

- **`VARIANTS`** — 一般韌體變體（燒錄至主應用程式分割區）
- **`FACTORY_VARIANTS`** — 出廠測試韌體變體（`Factory/` 下獨立的 ESP-IDF 專案）

#### `make_variant_args(*on_flags)`

建構 CMake 引數串列的核心輔助函式。它會先將**所有**已知的 CMake 選項設為 `OFF`（使用 `ROOT_CMAKE_OPTIONS`），然後只啟用作為引數傳入的旗標。這種「全部拒絕、允許清單」的模式，可確保先前建置殘留的 CMake 快取值不會汙染新的設定。

```python
# Internally builds DEFAULT_OFF_CMAKE_ARGS = ["-D", "OPT1=OFF", "-D", "OPT2=OFF", ...]
# Then for each on_flag: extends with ["-D", "FLAG=ON"]
def make_variant_args(*on_flags):
    args = DEFAULT_OFF_CMAKE_ARGS.copy()
    for flag in on_flags:
        args.extend(["-D", flag])
    return args
```

#### 路徑常數

| 常數 | 解析後的路徑值 |
|---|---|
| `SCRIPT_DIR` | `boards/esp32s3_8048_touch_lcd_7/build_scripts/` |
| `BOARD_ROOT` | `boards/esp32s3_8048_touch_lcd_7/` |
| `REPO_ROOT` | 儲存庫根目錄 |
| `FACTORY_DIR` | `boards/esp32s3_8048_touch_lcd_7/Factory/` |
| `BUILD_BASE` | `<REPO_ROOT>/build/` |
| `FACTORY_BUILD_BASE` | `<FACTORY_DIR>/build/` |

#### 已定義的變體

##### 韌體變體（`VARIANTS`）

| 索引鍵 | 快閃記憶體 | CNC 傳輸 | 韌體目標 | 額外功能 |
|---|---|---|---|---|
| `8mb_wifi_fluidnc` | 8 MB | WiFi（socket client TCP） | FluidNC | MDNS、Lua 直譯器 |
| `8mb_serial_fluidnc` | 8 MB | UART 序列 | FluidNC | — |
| `8mb_serial_grbl` | 8 MB | UART 序列 | GRBL | — |
| `8mb_wifi_grblhal` | 8 MB | WiFi（socket client TCP） | grblHAL | MDNS |

所有韌體變體都包含：`SERIAL_SERVICE`、`TFT_UI_SERVICE`、`TFT_TOUCH_SERVICE`、`UPDATE_SERVICE`。

> **WiFi + socket-client 限制：** 當 `SOCKET_CLIENT_SERVICE=ON` 時，`cmake/sanity_check.cmake` 禁止同時啟用 `WEBUI_SERVER`、`SSDP_SERVICE`、`WS_SERVER_SERVICE` 與 `WS_CLIENT_SERVICE`。完整的相容性矩陣請見 [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md)。

##### 出廠變體（`FACTORY_VARIANTS`）

| 索引鍵 | 快閃記憶體 | 用途 |
|---|---|---|
| `factory_8mb` | 8 MB | 出廠測試 + OTA 還原韌體 |

出廠變體使用 `FACTORY_DIR` 作為其工作目錄（獨立的 ESP-IDF 專案）。其輸出會產於 `Factory/installer/ESP3D-FACTORY_8MB/`，並在建置 `build_variant` 期間自動複製到每個一般韌體的安裝目錄。關於出廠應用程式本身的細節，請見 [`esp32s3_8048_touch_lcd_7_factory`](esp32s3_8048_touch_lcd_7_factory.md)。

#### CMake 選項類別（`ROOT_CMAKE_OPTIONS`）

此處列出的所有選項，除非在變體定義中明確啟用，否則一律強制設為 `OFF`：

| 類別 | 選項 |
|---|---|
| 開發板選擇 | `ESP32S3_8048_TOUCH_LCD_7`、`ESP32_PIBOT_CNC_PENDANT_V1`，以及所有其他 14 個開發板目標 |
| 快閃記憶體 | `MEMORY_4_MB`、`MEMORY_8_MB`、`MEMORY_16_MB` |
| PSRAM | `PSRAM_NONE`、`PSRAM_2_MB`、`PSRAM_4_MB`、`PSRAM_8_MB` |
| 韌體目標 | `TARGET_FW_FLUIDNC`、`TARGET_FW_GRBLHAL`、`TARGET_FW_GRBL`、`TARGET_FW_SMOOTHIEWARE`、`TARGET_FW_REPETIER`、`TARGET_FW_MARLIN`、`TARGET_FW_NONE` |
| 傳輸方式 | `SERIAL_SERVICE`、`UART_EXT_SERVICE`、`USB_SERIAL_SERVICE`、`WIFI_SERVICE`、`BT_SERVICE`、`BT_SERIAL_SERVICE`、`BT_BLE_SERVICE` |
| UI／硬體 | `TFT_UI_SERVICE`、`TFT_TOUCH_SERVICE`、`SD_CARD_SERVICE`、`BUZZER_SERVICE`、`CAMERA_SERVICE` |
| 網路服務 | `MDNS_SERVICE`、`SSDP_SERVICE`、`WEBUI_SERVER`、`WEB_SERVICES`、`HTTPS_SERVICE`、`WEBDAV_SERVICES`、`WS_SERVER_SERVICE`、`WS_CLIENT_SERVICE`、`SOCKET_SERVER_SERVICE`、`SOCKET_CLIENT_SERVICE` |
| 其他 | `ESP3D_AUTHENTICATION`、`DISABLE_SERIAL_AUTHENTICATION`、`LUA_INTERPRETER_SERVICE`、`TIME_SERVICE`、`NOTIFICATIONS_SERVICE`、`UPDATE_SERVICE`、`USE_FAT_INSTEAD_OF_LITTLEFS` |

---

### `common.py` — 建置調度

包含所有可重複使用的建置邏輯。兩個主要的公開函式為 `build_variant` 與 `check_variant`；其餘皆為內部輔助函式。

#### `build_variant(config)`

針對單一變體設定字典的完整建置流程。

**設定字典結構：**

| 索引鍵 | 型別 | 說明 |
|---|---|---|
| `name` | `str` | 供日誌輸出使用、可讀的變體名稱 |
| `cmake` | `list[str]` | 由 `make_variant_args()` 產生的 CMake 引數 |
| `cwd` | `str` | `idf.py` 的工作目錄：韌體使用 `REPO_ROOT`，出廠版使用 `FACTORY_DIR` |
| `build_dir` | `str` | 編譯產物的專用輸出目錄 |

**依序執行的步驟：**

1. **`--clean` 模式** — 清除 `build_dir`、上層殘留的 cmake 產物（`CMakeCache.txt`）以及 `installer_dir`。隨即以結束代碼 0 返回。

2. **`prepare_build_dir`** — 建立 `build_dir` 並寫入 `.idf_target` 標記檔（`esp32s3`）。若該目錄先前存放的是不同 IDF 目標的建置，則會先清空整個目錄，以避免跨目標汙染。

3. **`generate_resources`** — 呼叫 `tools/build_scripts/generate_resources.py`，產生 `ui_resources_*.bin` 分割區二進位檔、`esp3d_ui_offsets.h`、`esp3d_theme_palettes.h` 與 `esp3d_lang_packs.h`。變體字串（例如 `8mb_wifi_fluidnc`）與分割區 CSV（`partitions_8mb.csv`）會自動由 cmake 旗標推導而得。若 `boards/esp32s3_8048_touch_lcd_7/resources/` 目錄存在，則會傳入該開發板專用的 UI 覆寫資源。

4. **`run_cmake_build`** — 以 `IDF_TARGET=esp32s3` 執行 `idf.py -B <build_dir> <cmake_args> [-D PROD_BUILD=ON] build`。在正式模式（未加 `--dev` 旗標）下，會透過 `PROD_BUILD=ON` 停用所有開發工具。選擇性地會依 `build_mgr.py` 轉傳的 `--jobs=N` 引數設定 `CMAKE_BUILD_PARALLEL_LEVEL`。

5. **`_show_size_report`** — 編譯成功後執行 `idf.py size`，輸出易讀的記憶體使用明細。

6. **出廠產物**（僅限 `cwd == REPO_ROOT` 的韌體變體）：
   - `copy_factory_artifacts` 會將 `bootloader_8MB.bin`、分割區表與出廠版應用程式二進位檔，從 `Factory/installer/ESP3D-FACTORY_8MB/` 複製到安裝目錄。
   - `_factory_artifacts_complete` 會驗證來源目錄**存在**且**含有** `bootloader_*.bin` 檔案——空目錄（由 `file(MAKE_DIRECTORY)` 在 cmake 設定階段建立）會被視為不完整。
   - 若產物缺失，`_build_missing_factory` 會先自動建置 `factory_8mb` 變體，再重試複製。

7. **`_copy_ui_resources_bin`** — 將步驟 3 產生的 `ui_resources_*.bin` 從 `build_dir` 複製到安裝目錄。

8. **`_package_user_resources_kit`** — 呼叫 `tools/build_scripts/package_user_resources_kit.py`，在 `installer/<config>/ui_resources_kit/` 下組裝一個獨立套件。此自助式套件讓終端使用者無需完整複製儲存庫，即可透過 SD 卡自訂圖片、字型與主題顏色。請見 [`docs/ui_resources/development.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md)。

9. **`_log_firmware_artifacts`** — 將帶時間戳記的紀錄附加到 `installer_history.log`，並為每個檔案標記為 `FACTORY`（來自出廠版建置）或 `FIRMWARE`（來自本次建置）。

10. **`generate_flash_map`** — 呼叫 `tools/flash_scripts/flash_mgr.py --generate`，由 `flash_params.json` 產生 `flash_map.json`，為燒錄工具提供安裝目錄的完整位址對照表。

#### `check_variant(config)`

在不編譯的情況下驗證設定。僅執行 `idf.py reconfigure`（cmake 設定階段 + `cmake/sanity_check.cmake`）。供 `build_mgr.py --check_*` 指令使用，可在不等待編譯的情況下快速驗證整個變體矩陣。

#### 主要的內部輔助函式

| 函式 | 用途 |
|---|---|
| `parse_cmake_flags(cmake_args)` | 將 `["-D", "KEY=VAL", ...]` 解析為 `{KEY: VAL}` 字典，供程式化檢查 |
| `build_config_name(cmake_args)` | 由旗標推導安裝子目錄名稱，例如 `ESP32S3_8048_TOUCH_LCD_7_8MB_wifi_fluidnc` |
| `resource_variant_string(cmake_args)` | 推導 `generate_resources.py --variant` 字串，例如 `8mb_wifi_fluidnc`；無法辨識的組合則回傳 `None` |
| `installer_dir_for(config)` | 回傳 `installer/<subdir>` 的絕對路徑（出廠變體與韌體變體的計算方式不同） |
| `_factory_artifacts_complete(source_dir)` | 僅當 `source_dir` 存在且含有 `bootloader_*.bin` 檔案時回傳 `True` |
| `_build_missing_factory(source_dir)` | 依安裝路徑比對出 `source_dir` 對應的出廠變體，並對其呼叫 `build_variant` |
| `prepare_build_dir(build_dir)` | 建立目錄並寫入 `.idf_target` 標記；目標不符時清空目錄 |
| `run_cmake_build(cmake_args, cwd, build_dir)` | 以 `IDF_TARGET=esp32s3` 執行 `idf.py build`，並可選擇設定 `CMAKE_BUILD_PARALLEL_LEVEL` |
| `run_cmake_check(cmake_args, cwd, build_dir)` | 以 `IDF_TARGET=esp32s3` 執行 `idf.py reconfigure` |
| `generate_resources(cmake_args, build_dir)` | 建構並執行 `generate_resources.py` 子程序 |
| `_package_user_resources_kit(...)` | 建構並執行 `package_user_resources_kit.py` 子程序 |
| `generate_flash_map(config)` | 建構並執行 `flash_mgr.py --generate` 子程序 |
| `clean_build_dir(build_dir)` | 使用 `shutil.rmtree` 並輸出日誌訊息 |
| `_show_size_report(build_dir, cwd)` | 執行 `idf.py size` |
| `_log_firmware_artifacts(...)` | 將標記為 `FACTORY`／`FIRMWARE` 的檔案清單附加至 `installer_history.log` |
| `_copy_ui_resources_bin(...)` | 將 `ui_resources_*.bin` 從建置目錄複製到安裝目錄 |
| `_get_jobs_env_value()` | 從 `sys.argv` 解析 `--jobs=N`，作為 `CMAKE_BUILD_PARALLEL_LEVEL` |

**開發板專屬常數：**

```python
RESOLUTION = "res_800_480"       # Must match RESOLUTION_SCREEN in board_config.cmake
EXPECTED_IDF_TARGET = "esp32s3"  # Used for .idf_target marker and IDF_TARGET env var
```

---

### `build_one.py` — CLI 進入點

供開發者直接使用的精簡 CLI 包裝程式，從 `variants.py` 與 `common.py` 匯入。

#### `main()`

```
Usage: python build_one.py <variant_name> [--clean] [--check] [--dev] [--jobs=N]

Arguments:
  variant_name    Key from VARIANTS or FACTORY_VARIANTS in variants.py
  --clean         Wipe build + installer directories, do not rebuild
  --check         Run cmake reconfigure only, no compilation
  --dev           Keep dev tools enabled (no PROD_BUILD=ON)
  --jobs=N        Parallel compile jobs forwarded to cmake/ninja

No positional argument: prints all available variant names and exits.
```

`build_one.py` 會將 `FACTORY_VARIANTS` 與 `VARIANTS` 結合成同一個命名空間，因此任何變體鍵值都能依名稱存取，不受類型影響。

---

## a14 建置變更

- 安裝程式目錄名稱來自 CMake（`cmake/build_config_name.cmake`，會附加日誌等級 `_LOG_<LEVEL>`）：`installer_config_name(cmake_args, build_dir)` 會讀取 `<build_dir>/build_config_name.txt`，並在進行任何 configure 之前退回使用 `build_config_name()`；`copy_factory_artifacts(cmake_args, build_dir)` 也使用它。
- `build_config_name()`（不含日誌後綴）會以 `--build-name` 傳遞給 `generate_resources.py`，因此資源二進位檔可對應有日誌或無日誌的變體（建置尾註，請見 [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)）。
- 新增 `8mb_serial_marlin` 變體（Marlin 前置準備，`TARGET_FW_MARLIN=ON`）。
- `components/bsp/lv_conf.h` 已為 LVGL 9.6 重新產生（請見 [Board_Support_Packages.md](Board_Support_Packages.md)）。

---

## 資料流

### 變體設定解析

```mermaid
flowchart LR
    A["cmake 旗標清單\nmake_variant_args(\n  ESP32S3_8048_TOUCH_LCD_7=ON\n  MEMORY_8_MB=ON\n  TARGET_FW_FLUIDNC=ON\n  WIFI_SERVICE=ON\n  SOCKET_CLIENT_SERVICE=ON\n  ...)"] --> B[parse_cmake_flags\ndict：KEY 對應值]
    B --> C1[build_config_name\n安裝程式目錄名稱]
    B --> C2[resource_variant_string\n8mb_wifi_fluidnc]
    B --> C3[copy_factory_artifacts\nESP3D-FACTORY_8MB]
    C1 --> D[installer/\nESP32S3_8048_TOUCH_LCD_7_8MB_wifi_fluidnc/]
    C2 --> E[generate_resources.py\n--variant 8mb_wifi_fluidnc\n--resolution res_800_480\n--partition-csv partitions_8mb.csv]
    C3 --> F[Factory/installer/\nESP3D-FACTORY_8MB/]
```

### 安裝程式目錄內容

After a successful firmware build the installer directory contains:

```
installer/ESP32S3_8048_TOUCH_LCD_7_8MB_wifi_fluidnc/
├── bootloader_8MB.bin                   ← FACTORY：自訂 bootloader 二進位檔
├── partitions_8MB.bin                   ← FACTORY：分割區表
├── factory_8MB.bin                      ← FACTORY：工廠測試／還原韌體
├── firmware.bin                         ← FIRMWARE：主應用程式映像檔
├── ui_resources_8MB_wifi_fluidnc.bin    ← FIRMWARE：UI 分割區（圖片＋字型＋調色盤＋語言）
├── flash_map.json                       ← FIRMWARE：供 flash_mgr.py 使用的 flash 位址對應表
├── installer_history.log                ← 稽核紀錄，每個檔案都標註 FACTORY/FIRMWARE
└── ui_resources_kit/                    ← FIRMWARE：獨立的 SD 卡自訂工具包
    ├── ui_resources_manifest_8MB_wifi_fluidnc.json
    ├── build_ui_resources_from_manifest.py
    ├── defaults/                        ← 預設 PNG、字型 .c、主題 .ini 來源檔案
    └── README.md
```

### 出廠產物相依性

```mermaid
sequenceDiagram
    participant BV as build_variant (韌體)
    participant CA as copy_factory_artifacts
    participant FA as _factory_artifacts_complete
    participant FB as _build_missing_factory
    participant FAC as build_variant (factory_8mb)
    participant FDIR as Factory/installer/ESP3D-FACTORY_8MB/

    BV->>CA: copy_factory_artifacts(cmake_args)
    CA->>FA: _factory_artifacts_complete(source_dir)?
    alt 存在 bootloader_*.bin
        FA-->>CA: True
        CA->>BV: 複製檔案到 installer/
    else 目錄不存在或為空
        FA-->>CA: False
        CA->>FB: _build_missing_factory(source_dir)
        FB->>FAC: build_variant(factory_8mb 設定)
        FAC->>FDIR: 產生 bootloader_8MB.bin 等檔案
        FB-->>CA: 回傳碼 0
        CA->>FA: _factory_artifacts_complete(source_dir)?
        FA-->>CA: True
        CA->>BV: 複製檔案到 installer/
    end
```

---

## 使用方式

### 建置單一變體（直接建置）

```bash
cd boards/esp32s3_8048_touch_lcd_7/build_scripts

# Build the WiFi + FluidNC variant
python build_one.py 8mb_wifi_fluidnc

# Build with parallel compilation jobs
python build_one.py 8mb_serial_grbl --jobs=8

# Build in dev mode (logging and snapshot enabled)
python build_one.py 8mb_wifi_grblhal --dev

# Validate cmake configuration only — fast, no compilation
python build_one.py 8mb_wifi_fluidnc --check

# Wipe build and installer directories
python build_one.py 8mb_wifi_fluidnc --clean

# Build the factory variant
python build_one.py factory_8mb

# List all available variant names
python build_one.py
```

### 透過 `build_mgr.py` 建置（建議用於 CI／完整矩陣）

```bash
cd <repo_root>

# Build all variants for this board
python tools/build_scripts/build_mgr.py --build_board esp32s3_8048_touch_lcd_7

# Build a single variant by board/name
python tools/build_scripts/build_mgr.py --build_variant esp32s3_8048_touch_lcd_7/8mb_wifi_fluidnc

# Check all board variants without compiling
python tools/build_scripts/build_mgr.py --check_board esp32s3_8048_touch_lcd_7

# Clean all build + installer directories for this board
python tools/build_scripts/build_mgr.py --clean_board esp32s3_8048_touch_lcd_7

# List all available boards and variants
python tools/build_scripts/build_mgr.py --list
```

### 先決條件

| 需求 | 詳細說明 |
|---|---|
| Python 3.9+ | 所有腳本都需要 |
| ESP-IDF v5.4.3 | 必須安裝；`IDF_PATH` 環境變數必須指向它 |
| `idf.py` 可存取 | 若在 `$IDF_PATH/tools/idf.py` 找不到 `idf.py`，`ensure_idf_py()` 會提早結束並顯示清楚的錯誤 |

---

## 新增或修改變體

若要新增韌體變體：

1. **開啟 `variants.py`**，並在 `VARIANTS` 字典中新增一筆項目：

```python
"8mb_serial_grblhal": {
    "name": "8mb_serial_grblhal",
    "cmake": make_variant_args(
        "ESP32S3_8048_TOUCH_LCD_7=ON",
        "MEMORY_8_MB=ON",
        "TARGET_FW_GRBLHAL=ON",
        "SERIAL_SERVICE=ON",
        "TFT_UI_SERVICE=ON",
        "TFT_TOUCH_SERVICE=ON",
        "UPDATE_SERVICE=ON",
    ),
    "cwd": REPO_ROOT,
    "build_dir": os.path.join(BUILD_BASE, "esp32s3_8048_touch_lcd_7_8mb_serial_grblhal"),
},
```

2. **檢查合理性規則** — 確認旗標組合沒有違反 `cmake/sanity_check.cmake`（例如 `SOCKET_CLIENT_SERVICE` 與 `WEBUI_SERVER` 不能並存）。

3. **建置前先驗證**，以便快速發現 cmake 錯誤：

```bash
python build_one.py 8mb_serial_grblhal --check
```

> **注意：** `build_config_name()` 與 `resource_variant_string()` 會自動從 cmake 旗標推導名稱。除非引入現有解析邏輯無法處理的全新記憶體大小或傳輸類別，否則不需要修改 `common.py`。

---

## 與其他模組的關係

| 模組 | 關係 |
|---|---|
| [`esp32s3_8048_touch_lcd_7_bsp`](esp32s3_8048_touch_lcd_7_bsp.md) | 由這些腳本編譯的 BSP 元件；提供 `board_init`、`init_lvgl`、`lvgl_flush_cb`、`disp_on_vsync_event`，以及 `bsp_accessFs`/`bsp_releaseFs` |
| [`esp32s3_8048_touch_lcd_7_factory`](esp32s3_8048_touch_lcd_7_factory.md) | 由 `factory_8mb` 變體建置的工廠韌體；其 bootloader 與分割區產物會自動複製到每個一般韌體安裝程式目錄中 |
| [建置、資源與開發工具鏈](Build_and_Development_Tools.md) | `build_mgr.py` 會統籌此開發板與所有其他開發板；`generate_resources.py` 與 `package_user_resources_kit.py` 會在 `build_variant` 期間以子程序方式呼叫 |
| [`esp32s3_8048s043c`](esp32s3_8048s043c.md) | 兄弟開發板，具有相同的三檔案腳本結構；相同的 RGB 並列顯示架構與 `bsp_accessFs`/`bsp_releaseFs` 模式 |
| [`esp32s3_8048s050c`](esp32s3_8048s050c.md) | 兄弟開發板；相同的建置模式，5 吋螢幕 |
| [`esp32s3_8048s070c`](esp32s3_8048s070c.md) | 兄弟開發板；相同的建置模式，7 吋螢幕 |
