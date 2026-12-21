---
title: "ESP32S3_8048S043C 建置腳本"
---

# ESP32S3_8048S043C 建置腳本

`esp32s3_8048s043c_build_scripts` 模組是 **ESP32S3-8048S043C** 硬體目標專屬的建置自動化層——該目標為搭載 800×480 RGB 並列介面螢幕與 16 MB 快閃記憶體的 ESP32-S3 開發板。其三個 Python 腳本封裝了 ESP-IDF 的 `idf.py`,以產出完全自我一致的韌體安裝包:UI 資源分割區、韌體二進位檔、出廠 bootloader 與分割表、flash map JSON,以及獨立的使用者自訂套件,全部在同一条可重現的管線中完成。

---

## 目錄

1. [模組總覽](#1-模組總覽)
2. [架構](#2-架構)
3. [檔案結構](#3-檔案結構)
4. [核心概念](#4-核心概念)
5. [元件參考](#5-元件參考)
   - [variants.py](#51-variantspy)
   - [build\_one.py](#52-build_onepy)
   - [common.py](#53-commonpy)
6. [變體型錄](#6-變體型錄)
7. [建置流程](#7-建置流程)
8. [資料流:成品組裝](#8-資料流程產物組裝)
9. [模組間相依性](#9-模組間相依性)
10. [使用方式](#10-usage)
11. [開發板常數與環境](#11-開發板常數與環境)

---

## 1. 模組總覽

| 屬性 | 值 |
|---|---|
| **位置** | `boards/esp32s3_8048s043c/build_scripts/` |
| **語言** | Python 3 |
| **ESP-IDF 版本** | 5.4.3 |
| **IDF 目標** | `esp32s3` |
| **開發板解析度** | 800 × 480(`res_800_480`) |
| **支援的快閃記憶體容量** | 僅 16 MB |
| **同層模組** | 請參閱 [esp32s3_8048s043c_bsp.md](esp32s3_8048s043c_bsp.md)、[esp32s3_8048s043c_factory.md](esp32s3_8048s043c_factory.md) |

本模組遵循 `boards/` 下所有其他開發板皆採用的相同三檔案模式:

| 檔案 | 角色 |
|---|---|
| `variants.py` | 以純 Python dict 宣告每個可建置的變體 |
| `build_one.py` | CLI 進入點——指定一個變體名稱並派發給 `common.py` |
| `common.py` | 建置引擎——統籌 ESP-IDF、資源產生與成品封裝 |

關於共用的、與開發板無關的建置工具(資源產生器、套件封裝器、大小報表器、建置管理員),請參閱 [Build,_Resource_&_Development_Toolchain.md](Build_and_Development_Tools.md)。

---

## 2. 架構

### 2.1 高層元件關係

```mermaid
graph TD
    subgraph "esp32s3_8048s043c_build_scripts"
        BO["build_one.py\n(CLI 進入點)"]
        CM["common.py\n(建置引擎)"]
        VA["variants.py\n(變體登錄表)"]
    end

    subgraph "共用工具 (tools/build_scripts/)"
        GR["generate_resources.py"]
        PK["package_user_resources_kit.py"]
        FM["flash_mgr.py"]
    end

    subgraph "ESP-IDF"
        IDF["idf.py"]
    end

    subgraph "同層開發板模組"
        FAC["esp32s3_8048s043c_factory\n(出廠變體建置)"]
    end

    subgraph "輸出 (installer/)"
        INS["installer/ESP32S3_8048S043C_16MB_*/\n  firmware.bin\n  bootloader_16MB.bin\n  partitions_16MB.bin\n  ui_resources_*.bin\n  flash_map.json\n  ui_resources_kit/\n  installer_history.log"]
    end

    BO -->|"查詢變體 dict"| VA
    BO -->|"build_variant / check_variant"| CM
    CM -->|"idf.py build / reconfigure"| IDF
    CM -->|"generate_resources.py --variant"| GR
    CM -->|"package_user_resources_kit.py"| PK
    CM -->|"flash_mgr.py --generate"| FM
    CM -->|"缺少成品時自動建置"| FAC
    IDF -->|"韌體二進位檔"| INS
    GR -->|"ui_resources_*.bin"| INS
    FAC -->|"bootloader + 分割表"| INS
    FM -->|"*.json 映射表"| INS
    PK -->|"ui_resources_kit/"| INS
```

### 2.2 Script-Level Dependencies

```mermaid
graph LR
    BO["build_one.py"] -->|"from common import build_variant, check_variant"| CM["common.py"]
    BO -->|"from variants import VARIANTS, FACTORY_VARIANTS"| VA["variants.py"]
    CM -->|"from variants import FACTORY_VARIANTS\n（自動重建出廠路徑）"| VA
```

---

## 3. 檔案結構

```
boards/esp32s3_8048s043c/
└── build_scripts/
    ├── build_one.py   # CLI: build or validate one named variant
    ├── common.py      # Build engine: ESP-IDF wrapper + artefact pipeline
    └── variants.py    # Variant registry: cmake flag sets + build directories
```

`common.py` 與 `variants.py` 中的所有路徑皆以下列位置為基準:

| 錨點 | 值 | 衍生自 |
|---|---|---|
| `SCRIPT_DIR` | `boards/esp32s3_8048s043c/build_scripts` | `__file__` |
| `BOARD_ROOT` | `boards/esp32s3_8048s043c` | `SCRIPT_DIR/..` |
| `REPO_ROOT` | 儲存庫根目錄 | `SCRIPT_DIR/../../..` |
| `IDF_PATH` | ESP-IDF 安裝位置 | `$IDF_PATH` 環境變數(預設:`C:\Users\luc\esp\v5.4.3\esp-idf`) |

---

## 4. 核心概念

### 4.1 變體字典

每個可建置的設定都以含有四個鍵的純 Python dict 表示:

```python
{
    "name":      str,        # Human-readable identifier used in logging and directory names
    "cmake":     list[str],  # Flat list of -D KEY=VALUE arguments forwarded to idf.py
    "cwd":       str,        # Working directory for idf.py (REPO_ROOT or FACTORY_DIR)
    "build_dir": str,        # Absolute path to the per-variant build output directory
}
```

存在兩個登錄表:
- **`VARIANTS`** — 一般韌體變體;`cwd` 為 `REPO_ROOT`。
- **`FACTORY_VARIANTS`** — 出廠應用變體;`cwd` 為 `boards/esp32s3_8048s043c/Factory/`。

`build_one.py` 以 `{**FACTORY_VARIANTS, **VARIANTS}` 將兩者合併,因此單一次 CLI 呼叫即可存取所有名稱。

### 4.2 決定性預設值(全部關閉的基準)

`variants.py` 定義了 `ROOT_CMAKE_OPTIONS`——整個專案中所有可切換 CMake 選項的完整清單(開發板選擇、記憶體容量、PSRAM、韌體目標、傳輸方式、功能)。`make_variant_args()` 會預先產生 `DEFAULT_OFF_CMAKE_ARGS`,將每個選項設為 `OFF`,再只針對所要求變體所屬的旗標進行覆寫:

```python
def make_variant_args(*on_flags):
    args = DEFAULT_OFF_CMAKE_ARGS.copy()   # Every option = OFF
    for flag in on_flags:
        args.extend(["-D", flag])          # Override specific options to ON
    return args
```

這可確保先前建置其他變體時殘留的 CMake 快取值不會洩漏到目前的建置中。

### 4.3 IDF_TARGET 防護

`common.py` 中的 `prepare_build_dir()` 會在建置目錄內寫入一個 `.idf_target` 標記檔。在任何建置之前,`_ensure_clean_build_dir()` 會讀取該標記,若整個建置目錄是為不同的目標晶片所產生,就會將其清空。當同一台主機最近曾為不同的 ESP32 變體建置過時,這可防止無聲的 MCU 交叉污染。

### 4.4 出廠成品自動重建

一般韌體變體相依於由 `factory_16mb` 變體所產出的出廠成品(自訂 bootloader 二進位檔、分割表)。`copy_factory_artifacts()` 會檢查 `boards/esp32s3_8048s043c/Factory/installer/ESP3D-FACTORY_16MB/` 是否含有 `bootloader_*.bin` 檔案。若沒有——或因為 `cmake/targets.cmake` 重建了該目錄卻未完成建置而導致目錄是空的——它會在繼續一般建置之前,自動執行 `build_variant(factory_16mb_config)`。

### 4.5 資源變體字串

`resource_variant_string(cmake_args)` 會將 CMake 旗標解碼回 `generate_resources.py` 所使用的字串格式(例如 `16mb_wifi_grblhal`)。對於出廠變體(沒有 UI 資源分割區)它會回傳 `None`,使 `generate_resources()` 靜默跳過該變體的資源產生。

---

## 5. 元件參考

### 5.1 `variants.py`

#### `make_variant_args(*on_flags) → list[str]`

建立某個變體的完整 cmake 引數清單。

| 面向 | 細節 |
|---|---|
| **輸入** | 一或多個 `"KEY=VALUE"` 字串(要啟用的旗標) |
| **輸出** | 扁平的 `list[str]`,由 `-D KEY=VALUE` 配對組成:先全部設為 OFF,再附加要求的覆寫項 |
| **副作用** | 無——純函式 |

```python
make_variant_args("ESP32S3_8048S043C=ON", "MEMORY_16_MB=ON", "WIFI_SERVICE=ON")
# → ["-D", "ESP32_PIBOT_CNC_PENDANT_V1=OFF", ..., "-D", "ESP32S3_8048S043C=ON",
#    "-D", "MEMORY_16_MB=ON", "-D", "WIFI_SERVICE=ON"]
```

#### `ROOT_CMAKE_OPTIONS`

所有全專案 CMake 選項的主清單。依類別分組:

| 類別 | 選項 |
|---|---|
| 開發板選擇 | `ESP32S3_8048S043C`、`ESP32S3_4827S043C`、`ESP32S3_8048S050C`,…(共 15 塊板) |
| 記憶體容量 | `MEMORY_4_MB`、`MEMORY_8_MB`、`MEMORY_16_MB` |
| PSRAM | `PSRAM_NONE`、`PSRAM_2_MB`、`PSRAM_4_MB`、`PSRAM_8_MB` |
| 韌體目標 | `TARGET_FW_FLUIDNC`、`TARGET_FW_GRBLHAL`、`TARGET_FW_GRBL`、`TARGET_FW_MARLIN`、`TARGET_FW_SMOOTHIEWARE`、`TARGET_FW_REPETIER`、`TARGET_FW_NONE` |
| 傳輸方式 | `SERIAL_SERVICE`、`UART_EXT_SERVICE`、`USB_SERIAL_SERVICE`、`WIFI_SERVICE`、`BT_SERVICE`、`BT_SERIAL_SERVICE`、`BT_BLE_SERVICE` |
| 功能 | `TFT_UI_SERVICE`、`SD_CARD_SERVICE`、`BUZZER_SERVICE`、`LUA_INTERPRETER_SERVICE`、`MDNS_SERVICE`、`SSDP_SERVICE`、`WEBUI_SERVER`、`SOCKET_CLIENT_SERVICE`、`UPDATE_SERVICE`,… |

#### `VARIANTS` 與 `FACTORY_VARIANTS`

完整表格請參閱[第 6 節](#6-變體型錄)。

---

### 5.2 `build_one.py`

#### `main()`

CLI 進入點。接受一個位置參數的變體名稱,以及選擇性的模式旗標。

```
python build_one.py <variant_name> [--clean] [--check] [--dev] [--jobs=N]
```

| 旗標 | 行為 |
|---|---|
| *(無)* | 透過 `build_variant()` 完整建置指定的變體 |
| `--clean` | 清理建置與 installer 目錄,然後結束 |
| `--check` | 透過 `check_variant()` 驗證 cmake 設定,不進行編譯 |
| `--dev` | 抑制 `PROD_BUILD=ON`(開發版建置) |
| `--jobs=N` | 設定 `CMAKE_BUILD_PARALLEL_LEVEL=N` 以進行平行 ninja 編譯 |

**錯誤處理**:
- 未提供變體名稱 → 印出使用方式與可用名稱,並以代碼 1 結束。
- 名稱未知 → 印出錯誤與有效名稱清單,並以代碼 1 結束。
- 建置/檢查失敗 → 轉傳來自 `common.py` 的非零結束代碼。

---

### 5.3 `common.py`

#### `build_variant(config) → int`

主要建置統籌器。成功時回傳 0,任何失敗時回傳非零值。

**管線**(依序):

```
1. If --clean: wipe build dir + installer dir → return 0
2. prepare_build_dir()           — IDF_TARGET guard, create dir, write marker
3. generate_resources()          — produce ui_resources_*.bin + esp3d_ui_offsets.h
4. run_cmake_build()             — idf.py build
5. _show_size_report()           — idf.py size (informational, non-gating)
6. copy_factory_artifacts()      — auto-build factory_16mb if missing, copy to installer/
7. _copy_ui_resources_bin()      — copy ui_resources_*.bin to installer/
8. _package_user_resources_kit() — assemble standalone end-user kit
9. _log_firmware_artifacts()     — append timestamped record to installer_history.log
10. generate_flash_map()         — run flash_mgr.py --generate → *.json flash map
```

若 `cwd != REPO_ROOT`(即出廠變體本身),則會跳過步驟 6–10,因為出廠建置會自行獨立產出其 installer 目錄。

---

#### `check_variant(config) → int`

演練(dry-run)驗證。執行 `idf.py reconfigure`(僅 CMake 設定階段),以便在不編譯任何內容的情況下偵測 cmake 錯誤。適用於 CI 的前置檢查,或快速驗證新的變體定義。

---

#### `prepare_build_dir(build_dir)`

確保 `build_dir` 存在且屬於預期的 IDF 目標(`esp32s3`)。它會委派給 `_ensure_clean_build_dir()`,該函式讀取 `.idf_target`,若儲存的目標與 `EXPECTED_IDF_TARGET` 不符就清空該目錄。必須在 `generate_resources()` 將任何檔案寫入 `build_dir` **之前**呼叫,如此 cmake 啟動時標記檔才會存在。

---

#### `generate_resources(cmake_args, build_dir) → int`

透過 `resource_variant_string()` 將 `cmake_args` 解碼為資源變體字串,然後呼叫:

```bash
python tools/build_scripts/generate_resources.py \
    --variant <variant>          \
    --resolution res_800_480     \
    --partition-csv boards/esp32s3_8048s043c/partitions_16mb.csv \
    --out <build_dir>            \
    [--board-resources boards/esp32s3_8048s043c/resources/]
```

`--board-resources` 參數僅在 `boards/esp32s3_8048s043c/resources/` 存在時才會附加，可在共用資源預設值之上，選擇性地套用各開發板的圖示／字型／主題覆寫。對於沒有可辨識資源變體的變體（例如 Factory），會回傳 0（靜略過）。

---

#### `copy_factory_artifacts(cmake_args) → int`

1. 檢查 `boards/esp32s3_8048s043c/Factory/installer/ESP3D-FACTORY_16MB/` 是否有 `bootloader_*.bin`（`_factory_artifacts_complete()`）。
2. 若不存在或目錄為空：呼叫 `_build_missing_factory()`，它會從 `FACTORY_VARIANTS` 找出相符的 factory 設定，並對其執行完整的 `build_variant()`。
3. 將所有產物（`size_report.txt` 除外）複製到 `installer/<config_name>/`。
4. 將 `FACTORY` 記錄區段附加至 `installer_history.log`。

---

#### `build_config_name(cmake_args) → str`

從 cmake 旗標推導出 installer 子目錄名稱。格式：
```
ESP32S3_8048S043C_<memory>_<radio>_<firmware>
```

範例：
- `ESP32S3_8048S043C_16MB_wifi_fluidnc`
- `ESP32S3_8048S043C_16MB_serial_grbl`
- `ESP32S3_8048S043C_16MB_bt_serial_grblhal`

---

#### `resource_variant_string(cmake_args) → str | None`

將 cmake 旗標對應至 `generate_resources.py` 的變體字串。格式：`<mem>mb_<transport>_<firmware>`。

| 設為 ON 的 cmake 旗標 | 資源變體字串 |
|---|---|
| `MEMORY_16_MB`、`WIFI_SERVICE`、`TARGET_FW_FLUIDNC` | `16mb_wifi_fluidnc` |
| `MEMORY_16_MB`、`TARGET_FW_GRBL`（未明確指定無線通訊） | `16mb_serial_grbl` |
| `MEMORY_16_MB`、`BT_SERIAL_SERVICE`、`TARGET_FW_GRBLHAL` | `16mb_bt_serial_grblhal` |
| `MEMORY_16_MB`、`BT_BLE_SERVICE`、`TARGET_FW_FLUIDNC` | `16mb_bt_ble_fluidnc` |
| 工廠變體（無可辨識的 mem/fw 組合） | `None` — 跳過資源產生 |

---

#### `run_cmake_build(cmake_args, cwd, build_dir) → int`

組裝並執行：
```bash
python $IDF_PATH/tools/idf.py -B <build_dir> <cmake_args> [-D PROD_BUILD=ON] build
```

套用至子程序的環境變數覆寫：
- `IDF_TARGET=esp32s3` — 無論任何 VS Code / shell 設定，皆強制使用正確的 target。
- `CMAKE_BUILD_PARALLEL_LEVEL=N` — 當 `sys.argv` 中有 `--jobs=N` 時設定（由 `build_mgr.py` 傳遞）。

除非 `sys.argv` 中有 `--dev`，否則會附加 `PROD_BUILD=ON`。

---

#### `generate_flash_map(config)`

呼叫 `tools/flash_scripts/flash_mgr.py --variant-dir <installer_dir> --generate`（可選擇加上 `--flash-params boards/esp32s3_8048s043c/flash_params.json`）。產生該變體的 JSON flash map，供 web installer 與 `flash_mgr` 使用。

---

#### `_package_user_resources_kit(cmake_args, build_dir, installer_dir) → int`

尋找由 `generate_resources.py` 寫入的 `ui_resources_manifest_*.json`，並呼叫：
```bash
python tools/build_scripts/package_user_resources_kit.py \
    --variant <variant>         \
    --manifest <manifest_path>  \
    --out installer/<config>/ui_resources_kit/
```

產生一個獨立目錄（不需要 clone repo），終端使用者可透過 SD 卡自訂圖示、字型與主題顏色。參見 [Build,_Resource_&_Development_Toolchain.md](Build_and_Development_Tools.md)。

---

#### 輔助函式

| 函式 | 用途 |
|---|---|
| `ensure_idf_py()` | 驗證 `idf.py` 存在於 `IDF_PATH`；若不存在則以錯誤結束 |
| `clean_build_dir(build_dir)` | 對 `build_dir` 執行 `shutil.rmtree` |
| `parse_cmake_flags(cmake_args)` | 將扁平的 `-D KEY=VALUE` 清單解析為 `{KEY: VALUE}` 字典 |
| `run_cmake_check(cmake_args, cwd, build_dir)` | 為 `check_variant()` 執行 `idf.py reconfigure` |
| `_show_size_report(build_dir, cwd)` | 執行 `idf.py size` — 僅供參考，不作為門檻 |
| `installer_dir_for(config)` | 傳回設定字典對應的 installer 輸出目錄路徑 |
| `_factory_artifacts_complete(source_dir)` | 僅當目錄存在**且**包含 `bootloader_*.bin` 時傳回 `True` |
| `_build_missing_factory(source_dir)` | 解析並建置 installer 目錄與 `source_dir` 相符的 factory 變體 |
| `_copy_ui_resources_bin(build_dir, installer_dir)` | 將 `ui_resources_*.bin` 從建置目錄複製到 installer 目錄 |
| `_log_firmware_artifacts(...)` | 將帶時間戳記的 `FIRMWARE` 區段附加至 `installer_history.log` |
| `_get_jobs_env_value()` | 從 `sys.argv` 解析 `--jobs=N`，作為 `CMAKE_BUILD_PARALLEL_LEVEL` |

---

## 6. 變體型錄

### 一般韌體變體（`VARIANTS`）

| 名稱 | 記憶體 | 無線通訊 | CNC 韌體 | 額外服務 | 建置目錄 |
|---|---|---|---|---|---|
| `16mb_wifi_fluidnc` | 16 MB | WiFi | FluidNC | Serial、mDNS、Socket Client、Lua、Update | `build/esp32s3_8048s043c_16mb_wifi_fluidnc/` |
| `16mb_serial_fluidnc` | 16 MB | Serial | FluidNC | Update | `build/esp32s3_8048s043c_16mb_serial_fluidnc/` |
| `16mb_serial_grbl` | 16 MB | Serial | GRBL | Update | `build/esp32s3_8048s043c_16mb_serial_grbl/` |
| `16mb_wifi_grblhal` | 16 MB | WiFi | grblHAL | Serial、mDNS、Socket Client、Lua、Update | `build/esp32s3_8048s043c_16mb_wifi_grblhal/` |

所有一般變體皆啟用 `TFT_UI_SERVICE=ON` 與 `TFT_TOUCH_SERVICE=ON`。

### 工廠變體（`FACTORY_VARIANTS`）

| 名稱 | 記憶體 | CWD | 建置目錄 |
|---|---|---|---|
| `factory_16mb` | 16 MB | `boards/esp32s3_8048s043c/Factory/` | `boards/esp32s3_8048s043c/Factory/build/factory_16mb/` |

工廠變體會產出所有一般變體所依賴的自訂 bootloader 與分割區表產物。它從 `Factory/` 子目錄執行，並在 `Factory/installer/ESP3D-FACTORY_16MB/` 下產生自己的 installer 輸出。工廠應用程式的詳細說明請參見 [esp32s3_8048s043c_factory.md](esp32s3_8048s043c_factory.md)。

---

## a14 建置變更

- installer 目錄名稱來自 CMake（`cmake/build_config_name.cmake`，其會附加記錄等級 `_LOG_<LEVEL>`）：`installer_config_name(cmake_args, build_dir)` 會讀取 `<build_dir>/build_config_name.txt`，並在進行任何 configure 之前回退至 `build_config_name()`；`copy_factory_artifacts(cmake_args, build_dir)` 也使用它。
- `build_config_name()`（不含記錄後綴）會以 `--build-name` 傳遞給 `generate_resources.py`，因此資源二進位檔可適用於有無記錄的變體（建置尾註，參見 [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)）。
- 新增 `16mb_serial_marlin` 變體（Marlin 前置準備，`TARGET_FW_MARLIN=ON`）。
- `components/bsp/lv_conf.h` 已為 LVGL 9.6 重新產生（參見 [Board_Support_Packages.md](Board_Support_Packages.md)）。

---

## 7. 建置流程

```mermaid
flowchart TD
    CLI(["python build_one.py variant_name [flags]"])
    CLI --> LOOKUP["查詢變體字典\n來自 VARIANTS + FACTORY_VARIANTS"]
    LOOKUP --> MODE{旗標？}

    MODE -- "--check" --> CHECK["check_variant()\nidf.py reconfigure\n僅驗證 cmake"]
    CHECK --> CHKRES{結果}
    CHKRES -- 0 --> CHKOK(["OK"])
    CHKRES -- "非 0" --> CHKFAIL(["FAILED"])

    MODE -- "--clean" --> CLEAN["清理 build_dir\n清理 installer_dir\n若為 factory cwd：一併清理上層建置目錄"]
    CLEAN --> CLEANOK(["完成 - 未建置任何產物"])

    MODE -- "build" --> PREP["prepare_build_dir()\nIDF_TARGET 防護\n建立目錄 + 寫入 .idf_target 標記"]
    PREP --> GENRES["generate_resources()\n解碼 resource_variant_string()\n執行 generate_resources.py\n--variant --resolution --partition-csv --out"]
    GENRES --> RESOK{rc == 0？}
    RESOK -- 否 --> FAILRES(["FAILED\nUI 資源產生"])
    RESOK -- 是 --> BUILD["run_cmake_build()\nidf.py -B build_dir ... build\n環境變數：IDF_TARGET=esp32s3、PROD_BUILD=ON"]
    BUILD --> BUILDOK{rc == 0？}
    BUILDOK -- 否 --> FAILBUILD(["FAILED\ncmake/ninja 建置"])
    BUILDOK -- 是 --> SIZE["_show_size_report()\nidf.py size（僅供參考）"]

    SIZE --> FACTCHECK{cwd == REPO_ROOT？}
    FACTCHECK -- "工廠變體\ncwd = Factory/" --> DONE

    FACTCHECK -- "一般變體" --> COPYFACT["copy_factory_artifacts()\n檢查 Factory/installer/ESP3D-FACTORY_16MB/\n_factory_artifacts_complete()"]
    COPYFACT --> FACTPRES{bootloader_*.bin\n存在？}
    FACTPRES -- 否 --> AUTOBUILD["_build_missing_factory()\n查詢 factory 設定\n執行 build_variant(factory_16mb)"]
    AUTOBUILD --> COPYFACT2["複製 bootloader、partitions、ota_data\n至 installer/config_name/ 目錄"]
    FACTPRES -- 是 --> COPYFACT2
    COPYFACT2 --> VERIFYBL["驗證 installer/ 中的 bootloader\n在主控台顯示檔案大小"]
    VERIFYBL --> COPYUI["_copy_ui_resources_bin()\n複製 ui_resources_*.bin\n從 build_dir 到 installer/"]
    COPYUI --> KITPACK["_package_user_resources_kit()\n尋找 ui_resources_manifest_*.json\n執行 package_user_resources_kit.py\n--out installer/config/ui_resources_kit/"]
    KITPACK --> LOGARTS["_log_firmware_artifacts()\n將 FIRMWARE 區段附加\n至 installer_history.log"]
    LOGARTS --> FLASHMAP["generate_flash_map()\nflash_mgr.py --generate\n產生 *.json flash map"]
    FLASHMAP --> DONE(["OK"])
```

---

## 8. 資料流程：產物組裝

```mermaid
flowchart LR
    subgraph "cmake 旗標來源"
        FLAGS["VARIANTS / FACTORY_VARIANTS\nvariants.py 中的字典"]
    end

    subgraph "generate_resources.py"
        RESGEN["ui_resources_*.bin\nesp3d_ui_offsets.h\nui_resources_manifest_*.json"]
    end

    subgraph "idf.py build"
        IDFBUILD["firmware.bin\nfirmware.elf\n*.map"]
    end

    subgraph "Factory 建置（factory_16mb）"
        FACTBUILD["bootloader_16MB.bin\npartitions_16MB.bin\nota_data_initial.bin"]
    end

    subgraph "package_user_resources_kit.py"
        KITBUILD["ui_resources_kit/\n  build_ui_resources_from_manifest.py\n  resources_config.py\n  *.png  *.ttf  *.fnt"]
    end

    subgraph "flash_mgr.py --generate"
        FLASHMAP["ESP32S3_8048S043C_16MB_*.json\nflash 位址對應表"]
    end

    subgraph "installer/ESP32S3_8048S043C_16MB_radio_fw/"
        INSTALLER["bootloader_16MB.bin\npartitions_16MB.bin\nota_data_initial.bin\nfirmware.bin\nui_resources_*.bin\n*.json flash 位址對應表\nui_resources_kit/\ninstaller_history.log"]
    end

    FLAGS -->|"cmake 參數"| RESGEN
    FLAGS -->|"cmake 參數"| IDFBUILD
    FLAGS -->|"make_variant_args"| FACTBUILD
    RESGEN --> INSTALLER
    IDFBUILD --> INSTALLER
    FACTBUILD --> INSTALLER
    KITBUILD --> INSTALLER
    FLASHMAP --> INSTALLER
    RESGEN -->|"manifest JSON"| KITBUILD
    INSTALLER -->|"variant 目錄路徑"| FLASHMAP
```

---

## 9. 模組間相依性

```mermaid
graph TD
    subgraph "esp32s3_8048s043c_build_scripts（本模組）"
        BO["build_one.py"]
        CM["common.py"]
        VA["variants.py"]
    end

    subgraph "同開發板的模組"
        FAC["esp32s3_8048s043c_factory\nFactory 應用程式 + 自訂 bootloader"]
        BSP["esp32s3_8048s043c_bsp\n開發板支援套件"]
    end

    subgraph "共用建置工具"
        GENRES["generate_resources.py\n(tools/build_scripts)"]
        KITPKG["package_user_resources_kit.py\n(tools/build_scripts)"]
        BLDMGR["build_mgr.py\n(tools/build_scripts)"]
    end

    subgraph "執行期工具"
        ESPIDF["idf.py  (ESP-IDF v5.4.3)"]
        FLASHMGR["flash_mgr.py\n(tools/flash_scripts)"]
    end

    BO --> CM
    BO --> VA
    CM --> VA
    CM --> GENRES
    CM --> KITPKG
    CM --> FLASHMGR
    CM --> ESPIDF
    CM -->|"缺少產物時自動觸發"| FAC
    BLDMGR -->|"子程序：python build_one.py"| BO
    FAC -->|"bootloader + partition table 二進位檔"| CM
    BSP -->|"由 idf.py 編入韌體"| ESPIDF
```

**Relationship with `build_mgr.py`**: The higher-level [Build,_Resource_&_Development_Toolchain.md](Build_and_Development_Tools.md) `build_mgr.py` script coordinates multi-board, multi-variant batch builds by calling each board's `build_one.py` as a subprocess, passing `--jobs=N` for parallel compilation. This module is designed to be invoked either directly by a developer or as a subprocess of `build_mgr.py`.

---

## 10. Usage

### 建置單一變體

```bash
cd boards/esp32s3_8048s043c/build_scripts

python build_one.py 16mb_wifi_fluidnc
python build_one.py 16mb_serial_grbl
python build_one.py factory_16mb
```

### 列出所有可用變體

```bash
python build_one.py
```

```
Usage: build_one.py <variant_name> [--clean] [--check]
Available variants:
  factory_16mb
  16mb_wifi_fluidnc
  16mb_serial_fluidnc
  16mb_serial_grbl
  16mb_wifi_grblhal
```

### 重新建置前先清理

```bash
python build_one.py 16mb_wifi_fluidnc --clean   # wipe artifacts only
python build_one.py 16mb_wifi_fluidnc            # then build fresh
```

### 只驗證 cmake 設定而不編譯

```bash
python build_one.py 16mb_wifi_grblhal --check
```

### 開發者建置（略過 `PROD_BUILD=ON`）

```bash
python build_one.py 16mb_serial_fluidnc --dev
```

### 平行編譯

```bash
python build_one.py 16mb_wifi_fluidnc --jobs=8
```

### 必要環境

```bash
# ESP-IDF must be activated before running any build
. $IDF_PATH/export.sh          # Linux / macOS
%IDF_PATH%\export.bat          # Windows

# IDF_PATH must point to ESP-IDF v5.4.3
export IDF_PATH=/path/to/esp-idf
```

若未設定 `IDF_PATH`，`common.py` 會退回使用 `C:\Users\luc\esp\v5.4.3\esp-idf`，並在其找不到 `idf.py` 時以清楚的錯誤訊息結束。

---

## 11. 開發板常數與環境

| 常數 | 值 | 用途 |
|---|---|---|
| `RESOLUTION` | `res_800_480` | 傳遞給 `generate_resources.py`——選取 800×480 面板的圖片／字型縮放 |
| `EXPECTED_IDF_TARGET` | `esp32s3` | 寫入 `.idf_target` 標記檔；不符時會觸發建置目錄的完整清理 |
| `_TARGET_MARKER` | `.idf_target` | 每個建置目錄專用的 IDF target 防護檔案名稱 |
| `PROD_BUILD=ON` | CMake define | 除非有 `--dev` 旗標否則一律套用；啟用 `cmake/` 中的正式版最佳化 |
| 出廠安裝端子目錄 | `ESP3D-FACTORY_16MB` | 硬式編碼的名稱，對應 `cmake/targets.cmake` 中出廠建置的輸出路徑 |

### 建置目錄結構

```
<REPO_ROOT>/
├── build/
│   ├── esp32s3_8048s043c_16mb_wifi_fluidnc/       ← idf.py -B target
│   │   ├── .idf_target                             ← "esp32s3"
│   │   ├── esp3d_ui_offsets.h                      ← generate_resources output
│   │   ├── ui_resources_16mb_wifi_fluidnc.bin
│   │   ├── ui_resources_manifest_16mb_wifi_fluidnc.json
│   │   └── ... (cmake / ninja artifacts)
│   └── esp32s3_8048s043c_16mb_serial_grbl/
│       └── ...
│
├── installer/
│   └── ESP32S3_8048S043C_16MB_wifi_fluidnc/
│       ├── firmware.bin                             ← from idf.py build
│       ├── bootloader_16MB.bin                      ← from factory_16mb build
│       ├── partitions_16MB.bin                      ← from factory_16mb build
│       ├── ota_data_initial.bin                     ← from factory_16mb build
│       ├── ui_resources_16mb_wifi_fluidnc.bin       ← from generate_resources
│       ├── ESP32S3_8048S043C_16MB_wifi_fluidnc.json ← from flash_mgr
│       ├── ui_resources_kit/                        ← from package_user_resources_kit
│       └── installer_history.log
│
└── boards/esp32s3_8048s043c/
    └── Factory/
        └── installer/
            └── ESP3D-FACTORY_16MB/                  ← factory build output (source)
                ├── bootloader_16MB.bin
                ├── partitions_16MB.bin
                └── ota_data_initial.bin
```

---

## 參見

- **[esp32s3_8048s043c_bsp.md](esp32s3_8048s043c_bsp.md)** — 開發板支援套件：ST7262 RGB 顯示驅動、GT911 觸控、LVGL 初始化、基於 vsync 的 flush callback、`bsp_accessFs`/`bsp_releaseFs` SD 仲裁
- **[esp32s3_8048s043c_factory.md](esp32s3_8048s043c_factory.md)** — 出廠應用程式：觸控校正 UI、SD 更新流程、OTA 分割區管理、自訂 bootloader hook
- **[Build,_Resource_&_Development_Toolchain.md](Build_and_Development_Tools.md)** — 共用建置工具：`build_mgr.py`（批次建置）、`generate_resources.py`（UI 資源分割區）、`package_user_resources_kit.py`、大小回報腳本
- **[esp32s3_4827s043c_build_scripts.md](esp32s3_4827s043c_build_scripts.md)** — 同系列開發板的建置腳本（相同的三檔案模式，但顯示解析度與變體不同）
- **[esp32s3_8048_touch_lcd_7_build_scripts.md](esp32s3_8048_touch_lcd_7_build_scripts.md)** — 同為 800×480、RGB 面板類型相同但 BSP 不同的同系列開發板
- **[docs/guides/board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md)** — 專案層級的建置指南：IDF 設定、功能旗標、分割區策略
- **[docs/ui_resources/development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md)** — UI 資源分割區格式、`generate_resources.py` API、SD 卡更新工作流程
