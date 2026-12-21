---
title: "esp32_3248s035r_build_scripts"
---

# esp32\_3248s035r\_build\_scripts

ESP32-3248S035R 開發板（ESP32、4 MB 快閃記憶體、480 × 320 ST7796 SPI 螢幕，支援**電阻式 XPT2046 觸控**）的建置自動化腳本。這三個 Python 腳本定義了此開發板所有具名的韌體*變體*，並統籌完整的建置流程：UI 資源產生、ESP-IDF 編譯、出廠產物注入、安裝程式組裝，以及燒錄對照表（flash-map）產生。

`esp32_3248s035r` 開發板是 `esp32_3248s035c` 的電阻式觸控兄弟板。兩塊板子共用相同的 ST7796 螢幕與完全相同的三檔案建置腳本模式，但觸控子系统不同（電阻式 XPT2046 對上電容式 GT911），且 `touch_calibrate()` 步驟為此變體所独有。

---

## 目錄

1. [模組位置](#1-模組位置)
2. [檔案總覽](#2-檔案總覽)
3. [變體系統](#3-變體系統)
4. [建置流程](#4-建置流程)
5. [目錄與路徑慣例](#5-目錄與路徑慣例)
6. [元件參考](#6-元件參考)
   - 6.1 [variants.py](#61-variantspy)
   - 6.2 [common.py](#62-commonpy)
   - 6.3 [build\_one.py](#63-build_onepy)
7. [環境與先決條件](#7-環境與先決條件)
8. [使用方式](#8-使用方式)
9. [新增變體](#9-新增變體)
10. [模組間相依性](#10-跨模組相依性)

---

## 1. 模組位置

本模組是三個兄弟子模組之一，它們共同構成完整的 `esp32_3248s035r` 開發板套件。另外兩個兄弟模組另有文件說明：

- **[esp32\_3248s035r\_factory](esp32_3248s035r_factory.md)** —— Factory 應用程式的原始碼，其建置輸出（bootloader、分割表、出廠二進位檔）會由本模組複製到每個一般變體的安裝程式目錄。
- **[esp32\_3248s035r\_bsp](esp32_3248s035r_bsp.md)** —— 開發板支援套件（板級初始化、LVGL 接線、XPT2046 校正、控制事件），會編譯進每個韌體變體。

建置腳本也會呼叫 **[建置、資源與開發工具鏈](Build_and_Development_Tools.md)** 中的工具，用於 UI 資源產生與安裝程式套件打包。

```mermaid
graph TD
    BSP["esp32_3248s035r_bsp<br/>(board_init, LVGL, XPT2046 觸控校正)"]
    FACTORY["esp32_3248s035r_factory<br/>(factory 應用程式, bootloader)"]
    BUILD["esp32_3248s035r_build_scripts<br/>build_one.py · common.py · variants.py"]
    TOOLS["tools_build_scripts<br/>generate_resources.py<br/>package_user_resources_kit.py"]
    IDF["ESP-IDF v5.4.3<br/>(idf.py)"]
    INSTALLER["installer/<br/>ESP32_3248S035R_4MB_…/"]

    BUILD -->|"cmake -D 旗標"| IDF
    BUILD -->|"呼叫"| TOOLS
    FACTORY -->|"bootloader + 分割表<br/>+ factory.bin"| INSTALLER
    BSP -->|"編譯進韌體"| IDF
    IDF -->|"firmware.bin + ota 資料"| INSTALLER
    TOOLS -->|"ui_resources_*.bin"| INSTALLER
    BUILD -->|"flash_mgr.py --generate"| INSTALLER
```

The sister board `esp32_3248s035c` uses an identical three-file structure; see **[esp32\_3248s035c\_build\_scripts](esp32_3248s035c_build_scripts.md)** for comparison.

---

## 2. 檔案總覽

| File | Role |
|------|------|
| `variants.py` | Declares every named build variant as a Python dict with cmake flags, working directory, and build directory. Single source of truth for *what* can be built. |
| `common.py` | Implements the full build pipeline — cleaning, cmake invocation, resource generation, factory artifact injection, installer assembly, and flash-map generation. |
| `build_one.py` | Thin CLI entry-point. Parses the variant name from `sys.argv`, then delegates to `check_variant()` or `build_variant()` in `common.py`. |

```mermaid
graph LR
    CLI["build_one.py<br/>（CLI 進入點）"]
    COMMON["common.py<br/>（流程邏輯）"]
    VARIANTS["variants.py<br/>（變體註冊表）"]

    CLI -->|"匯入 VARIANTS、FACTORY_VARIANTS"| VARIANTS
    CLI -->|"呼叫 build_variant() / check_variant()"| COMMON
    COMMON -->|"讀取 cmake / cwd / build_dir"| VARIANTS
```

---

## 3. 變體系統

### 3.1 設計原則

每個變體都是一個普通的 Python `dict`，包含四個鍵：

| 鍵 | 型別 | 說明 |
|-----|------|-------------|
| `name` | `str` | 可讀的識別名稱，同時用作建置目錄的後綴 |
| `cmake` | `list[str]` | 依序排列的 `-D KEY=VALUE` 參數清單，原封不動地傳給 `idf.py` |
| `cwd` | `str` | `idf.py` 的工作目錄（一般變體為 `REPO_ROOT`，出廠變體為 `FACTORY_DIR`） |
| `build_dir` | `str` | 建置產物目錄的絕對路徑 |

### 3.2 變體登錄表（`VARIANTS` + `FACTORY_VARIANTS`）

```mermaid
graph TD
    subgraph FACTORY_VARIANTS
        FV1["factory_4mb<br/>cwd: Factory/<br/>MEMORY_4_MB=ON"]
    end
    subgraph VARIANTS ["VARIANTS（一般韌體）"]
        V1["4mb_wifi_fluidnc<br/>WIFI · SOCKET_CLIENT · FluidNC"]
        V2["4mb_serial_fluidnc<br/>SERIAL · FluidNC"]
        V3["4mb_serial_grbl<br/>SERIAL · GRBL"]
        V4["4mb_wifi_grblhal<br/>WIFI · SOCKET_CLIENT · grblHAL"]
    end
    FV1 -->|"所需產物"| V1
    FV1 -->|"所需產物"| V2
    FV1 -->|"所需產物"| V3
    FV1 -->|"所需產物"| V4
```

#### 功能矩陣

| Variant | Memory | Transport | Firmware | MDNS | Socket Client | WebUI |
|---------|--------|-----------|----------|------|---------------|-------|
| `4mb_wifi_fluidnc` | 4 MB | WiFi + Serial | FluidNC | ✓ | ✓ | — |
| `4mb_serial_fluidnc` | 4 MB | Serial | FluidNC | — | — | — |
| `4mb_serial_grbl` | 4 MB | Serial | GRBL | — | — | — |
| `4mb_wifi_grblhal` | 4 MB | WiFi + Serial | grblHAL | ✓ | ✓ | — |
| `4mb_serial_marlin` | 4 MB | Serial | Marlin (a14 groundwork, SD + Factory) | — | — | — |
| `factory_4mb` *(special)* | 4 MB | — | Factory App | — | — | — |

> **Note:** `SOCKET_CLIENT_SERVICE=ON` dedicates the WiFi radio to the CNC TCP link. `WEBUI_SERVER` and `WS_SERVER_SERVICE` are intentionally OFF — `cmake/sanity_check.cmake` enforces this when `SOCKET_CLIENT_SERVICE` is ON.

> **Note on Bluetooth:** No BT variants are currently defined for this board. `ROOT_CMAKE_OPTIONS` includes `BT_SERVICE`, `BT_SERIAL_SERVICE`, and `BT_BLE_SERVICE` for cross-board flag consistency, but enabling BT and WiFi simultaneously is forbidden (no PSRAM on this board; `sanity_check.cmake` enforces mutual exclusion).

### 3.3 `make_variant_args()` — 旗標產生

`make_variant_args()` starts by setting **every** known cmake option to `OFF` (`DEFAULT_OFF_CMAKE_ARGS`), then selectively overrides specific flags to `ON`. This prevents stale cmake cache values from a previous build profile from leaking into the current one.

```python
# Example output fragment:
make_variant_args("ESP32_3248S035R=ON", "MEMORY_4_MB=ON", "WIFI_SERVICE=ON")
# → [ '-D', 'ESP32_PIBOT_CNC_PENDANT_V1=OFF', …, '-D', 'ESP32_3248S035R=OFF', …,
#      '-D', 'ESP32_3248S035R=ON', '-D', 'MEMORY_4_MB=ON', '-D', 'WIFI_SERVICE=ON' ]
```

```mermaid
flowchart LR
    ALL["ROOT_CMAKE_OPTIONS 清單<br/>（所有開發板 / 記憶體 / 傳輸 /<br/>韌體 / 功能旗標）"]
    DEFAULT["DEFAULT_OFF_CMAKE_ARGS<br/>[ '-D', 'FLAG=OFF', … ]"]
    CALL["make_variant_args('ESP32_3248S035R=ON', 'MEMORY_4_MB=ON', …)"]
    RESULT["cmake 參數清單<br/>[ '-D', 'FLAG=OFF', …, '-D', 'ESP32_3248S035R=ON', … ]"]

    ALL --> DEFAULT
    DEFAULT --> CALL
    CALL --> RESULT
```

The final list is appended to the `idf.py` command line so later `-D` entries override earlier ones for the flags being enabled.

`ROOT_CMAKE_OPTIONS` covers six categories:

| Category | Examples |
|----------|---------|
| Board selection | `ESP32_3248S035R`, `ESP32_3248S035C`, `ESP32S3_4827S043C`, … |
| Memory | `MEMORY_4_MB`, `MEMORY_8_MB`, `MEMORY_16_MB` |
| PSRAM | `PSRAM_NONE`, `PSRAM_2_MB`, `PSRAM_4_MB`, `PSRAM_8_MB` |
| Firmware target | `TARGET_FW_FLUIDNC`, `TARGET_FW_GRBLHAL`, `TARGET_FW_GRBL`, … |
| Transports | `SERIAL_SERVICE`, `WIFI_SERVICE`, `BT_SERVICE`, `BT_SERIAL_SERVICE`, … |
| Features | `TFT_UI_SERVICE`, `SD_CARD_SERVICE`, `MDNS_SERVICE`, `SOCKET_CLIENT_SERVICE`, … |

---

## 4. 建置流程

**a14 build changes:**

- The installer directory name comes from CMake (`cmake/build_config_name.cmake`, which appends the log level `_LOG_<LEVEL>`): `installer_config_name(cmake_args, build_dir)` reads `<build_dir>/build_config_name.txt` and falls back to `build_config_name()` before any configure. `copy_factory_artifacts(cmake_args, build_dir)` uses it too.
- `build_config_name()` (no log suffix) is passed to `generate_resources.py` as `--build-name`, so a resources binary fits the variant with or without logs (build trailer, see [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)).
- New `4mb_serial_marlin` variant (Marlin groundwork, `TARGET_FW_MARLIN=ON`).


### 4.1 `build_variant()` — 完整建置

```mermaid
flowchart TD
    START(["build_variant(config)"])
    CLEAN{"--clean 旗標？"}
    WIPE["clean_build_dir(build_dir)\n清除 installer_dir"]
    RETURN_CLEAN(["return 0"])
    PREPARE["prepare_build_dir(build_dir)\n• _ensure_clean_build_dir → 若 IDF_TARGET 不符則清除\n• 寫入 .idf_target 標記 = 'esp32'"]
    GEN_RES["generate_resources(cmake_args, build_dir)\n• 推導 variant 字串（例如 '4mb_wifi_fluidnc'）\n• 呼叫 generate_resources.py --variant … --resolution res_480_320\n• 輸出：ui_resources_*.bin + esp3d_ui_offsets.h"]
    GEN_FAIL{"rc != 0？"}
    FAIL_RES(["失敗：ui_resources 產生"])
    CMAKE["run_cmake_build(cmake_args, cwd, build_dir)\n• idf.py -B build_dir flags -D PROD_BUILD=ON build\n• 環境中強制設定 IDF_TARGET=esp32\n• CMAKE_BUILD_PARALLEL_LEVEL 來自 --jobs=N"]
    CMAKE_FAIL{"rc != 0？"}
    FAIL_BUILD(["失敗：cmake 建置"])
    SIZE["_show_size_report(build_dir, cwd)\n• idf.py size"]
    FACTORY_CHECK{"cwd == REPO_ROOT？\n（一般 variant）"}
    COPY_FACTORY["copy_factory_artifacts(cmake_args)\n• 來源：Factory/installer/ESP3D-FACTORY_4MB/\n• 若產物缺失則自動建置 factory\n• 複製 bootloader_4MB.bin、partitions_4mb.bin、factory_4MB.bin\n• 記錄至 installer_history.log"]
    FACTORY_FAIL{"rc != 0？"}
    FAIL_FACTORY(["失敗：factory 產物"])
    COPY_UI["_copy_ui_resources_bin(build_dir, installer_dir)\n• 將 ui_resources_*.bin 複製到 installer/<config>/"]
    PKG_KIT["_package_user_resources_kit(cmake_args, build_dir, installer_dir)\n• 呼叫 package_user_resources_kit.py\n• 輸出：installer/<config>/ui_resources_kit/"]
    LOG["_log_firmware_artifacts(name, build_dir, installer_dir, cmake_args)\n• 將 FIRMWARE 區段附加至 installer_history.log"]
    FLASHMAP["generate_flash_map(config)\n• 呼叫 flash_mgr.py --variant-dir … --generate\n• 輸出：installer/<config>/<config>.json"]
    OK(["return 0 - 成功"])

    START --> CLEAN
    CLEAN -- 是 --> WIPE --> RETURN_CLEAN
    CLEAN -- 否 --> PREPARE --> GEN_RES
    GEN_RES --> GEN_FAIL
    GEN_FAIL -- 是 --> FAIL_RES
    GEN_FAIL -- 否 --> CMAKE
    CMAKE --> CMAKE_FAIL
    CMAKE_FAIL -- 是 --> FAIL_BUILD
    CMAKE_FAIL -- 否 --> SIZE --> FACTORY_CHECK
    FACTORY_CHECK -- 是 --> COPY_FACTORY --> FACTORY_FAIL
    FACTORY_FAIL -- 是 --> FAIL_FACTORY
    FACTORY_FAIL -- 否 --> COPY_UI --> PKG_KIT --> LOG --> FLASHMAP --> OK
    FACTORY_CHECK -- 否 --> OK
```

### 4.2 `check_variant()` —— 僅做設定驗證

這是一條輕量路徑，會執行 `idf.py reconfigure`（只跑 cmake 設定階段，不進行編譯），在不產生任何二進位檔的情況下驗證 cmake 旗標。適合在完整建置之前快速察覺設定錯誤。

```mermaid
flowchart TD
    START(["check_variant(config)"])
    PREPARE["prepare_build_dir(build_dir)"]
    CMAKE["run_cmake_check(cmake_args, cwd, build_dir)\n• idf.py -B build_dir flags reconfigure"]
    FAIL{"rc != 0?"}
    FAIL_OUT(["FAILED: 顯示錯誤, 回傳 rc"])
    OK(["OK: 回傳 0"])

    START --> PREPARE --> CMAKE --> FAIL
    FAIL -- 是 --> FAIL_OUT
    FAIL -- 否 --> OK
```

### 4.3 出廠產物自動引導

一般變體依賴出廠變體所編譯的 bootloader 與分割表二進位檔。`copy_factory_artifacts()` 實作了具自我修復能力的相依機制：若 `Factory/installer/ESP3D-FACTORY_4MB/` 不存在或不完整（缺少 `bootloader_*.bin`），它會在繼續之前自動觸發 `build_variant(factory_4mb)`。

```mermaid
flowchart TD
    CHECK["_factory_artifacts_complete(Factory/installer/ESP3D-FACTORY_4MB/)"]
    PRESENT{"bootloader_*.bin\n找到了嗎？"}
    BUILD_FACTORY["_build_missing_factory(source_dir)\n→ build_variant(factory_4mb config)"]
    VERIFY{"產物\n現在完整了嗎？"}
    ERROR(["錯誤：無法產生 factory 產物"])
    COPY["複製除 size_report.txt 外的所有檔案\n→ installer/<config_name>/\n附加至 installer_history.log"]
    DONE(["return 0"])

    CHECK --> PRESENT
    PRESENT -- 是 --> COPY --> DONE
    PRESENT -- 否 --> BUILD_FACTORY --> VERIFY
    VERIFY -- 是 --> COPY
    VERIFY -- 否 --> ERROR
```

> **Why `size_report.txt` is excluded:** The factory build writes its own `size_report.txt`. Copying it would clobber the regular variant's own size report, which `build_mgr.py` writes separately.

### 4.4 IDF\_TARGET Guard

`prepare_build_dir()` writes a `.idf_target` marker file and wipes the build directory if the cached target does not match `"esp32"`. This prevents a stale ESP32-S3 build directory from causing silent mis-compilation.

```mermaid
flowchart LR
    DIR_EXISTS{"build_dir 存在？"}
    READ_MARKER["讀取 .idf_target"]
    MATCH{"cached == 'esp32'？"}
    WIPE["shutil.rmtree(build_dir)\n（不符：清除）"]
    MKDIR["os.makedirs(build_dir)"]
    WRITE["寫入 .idf_target = 'esp32'"]

    DIR_EXISTS -- 是 --> READ_MARKER --> MATCH
    MATCH -- 否 --> WIPE --> MKDIR --> WRITE
    MATCH -- 是 --> WRITE
    DIR_EXISTS -- 否 --> MKDIR --> WRITE
```

---

## 5. 目錄與路徑慣例

```
<REPO_ROOT>/
├── build/
│   └── esp32_3248s035r_<variant>/          ← idf.py build artifacts (.elf, .bin, .map, …)
│       ├── .idf_target                     ← IDF_TARGET guard marker ("esp32")
│       ├── ui_resources_<variant>.bin      ← generated by generate_resources.py
│       ├── ui_resources_manifest_<v>.json  ← manifest consumed by kit packager
│       └── esp3d_ui_offsets.h              ← generated offsets header
│
├── installer/
│   └── ESP32_3248S035R_4MB_<radio>_<fw>/  ← assembled installer directory
│       ├── bootloader_4MB.bin             ← from Factory build
│       ├── partitions_4mb.bin             ← from Factory build
│       ├── factory_4MB.bin                ← from Factory build
│       ├── firmware.bin                   ← main pendant firmware
│       ├── ota_data_initial.bin           ← OTA partition initial state
│       ├── ui_resources_<variant>.bin     ← UI resources partition
│       ├── ui_resources_kit/              ← standalone user customization kit
│       ├── ESP32_3248S035R_4MB_….json     ← flash map (flash_mgr output)
│       └── installer_history.log          ← append-only audit log
│
└── boards/esp32_3248s035r/
    ├── build_scripts/                     ← this module
    │   ├── build_one.py
    │   ├── common.py
    │   └── variants.py
    ├── Factory/
    │   ├── build/factory_4mb/             ← factory app build artifacts
    │   └── installer/
    │       └── ESP3D-FACTORY_4MB/         ← factory installer output (source for copy)
    ├── resources/                         ← (optional) board-specific UI overrides
    ├── partitions_4mb.csv
    └── flash_params.json                  ← (optional) board flash parameters for flash_mgr
```

### 安裝程式目錄命名

`build_config_name()` 會從 cmake 旗標推導出安裝程式子目錄名稱：

```
ESP32_3248S035R_<memory>_<radio>_<firmware>

Examples:
  ESP32_3248S035R_4MB_wifi_fluidnc
  ESP32_3248S035R_4MB_serial_grbl
  ESP32_3248S035R_4MB_wifi_grblhal
```

Radio 權杖（token）：`wifi`、`serial`、`bt`、`bt_serial`、`bt_ble`。

對於 factory 變體（`cwd == FACTORY_DIR`），則改用固定名稱 `ESP3D-FACTORY_4MB`。

### 資源變體字串

`resource_variant_string()` 會推導出給 `generate_resources.py` 使用的 `--variant` 參數：

```
<N>mb_<transport>_<firmware>

Examples:
  4mb_wifi_fluidnc
  4mb_serial_grbl
  4mb_wifi_grblhal
```

對於 factory 變體回傳 `None`（不會為其產生 UI 資源分割區）。

---

## 6. 元件參考

### 6.1 `variants.py`

#### `make_variant_args(*on_flags) → list[str]`

為某個變體產生 cmake 參數清單。從 `DEFAULT_OFF_CMAKE_ARGS`（`ROOT_CMAKE_OPTIONS` 中所有旗標都設為 `OFF`）開始，並將 `on_flags` 中的每個項目以 `-D <flag>` 的形式附加，以將其覆寫為 `ON`。

#### `VARIANTS`

| 鍵 | `cwd` | `build_dir` |
|-----|-------|-------------|
| `4mb_wifi_fluidnc` | `REPO_ROOT` | `build/esp32_3248s035r_4mb_wifi_fluidnc` |
| `4mb_serial_fluidnc` | `REPO_ROOT` | `build/esp32_3248s035r_4mb_serial_fluidnc` |
| `4mb_serial_grbl` | `REPO_ROOT` | `build/esp32_3248s035r_4mb_serial_grbl` |
| `4mb_wifi_grblhal` | `REPO_ROOT` | `build/esp32_3248s035r_4mb_wifi_grblhal` |
| `4mb_serial_marlin` | `REPO_ROOT` | `build/esp32_3248s035r_4mb_serial_marlin` |

所有一般變體共用：`ESP32_3248S035R=ON`、`MEMORY_4_MB=ON`、`TFT_UI_SERVICE=ON`、`TFT_TOUCH_SERVICE=ON`、`SD_CARD_SERVICE=ON`、`UPDATE_SERVICE=ON`、`FACTORY_SERVICE=ON`。

#### `FACTORY_VARIANTS`

| 鍵 | `cwd` | `build_dir` |
|-----|-------|-------------|
| `factory_4mb` | `boards/esp32_3248s035r/Factory` | `Factory/build/factory_4mb` |

factory 變體只設定 `MEMORY_4_MB=ON` 與 `MEMORY_8_MB=OFF`；所有功能旗標都由 Factory 的 CMakeLists 控制。

#### 路徑常數

| 常數 | 值 |
|----------|-------|
| `BOARD_ROOT` | `boards/esp32_3248s035r/` |
| `REPO_ROOT` | 儲存庫根目錄（`build_scripts/` 上兩層） |
| `BUILD_BASE` | `<REPO_ROOT>/build/` |
| `FACTORY_BUILD_BASE` | `<BOARD_ROOT>/Factory/build/` |

---

### 6.2 `common.py`

#### 常數

| 名稱 | 值／來源 |
|------|---------------|
| `BOARD_ROOT` | `boards/esp32_3248s035r/` |
| `REPO_ROOT` | `build_scripts/` 上兩層 |
| `IDF_PATH` | `$IDF_PATH` 環境變數；預設值 `C:\Users\luc\esp\v5.4.3\esp-idf` |
| `IDF_PY` | `$IDF_PATH/tools/idf.py` |
| `RESOLUTION` | `"res_480_320"`（針對此開發板的 480 × 320 面板硬編碼） |
| `EXPECTED_IDF_TARGET` | `"esp32"` |
| `GENERATE_RESOURCES` | `tools/build_scripts/generate_resources.py` |
| `PACKAGE_USER_KIT` | `tools/build_scripts/package_user_resources_kit.py` |

#### 公開函式

| 函式 | 簽名 | 用途 |
|----------|-----------|---------| 
| `build_variant` | `(config: dict) → int` | 執行單一變體的完整建置流程 |
| `check_variant` | `(config: dict) → int` | 只執行 cmake reconfigure（不進行編譯） |
| `installer_dir_for` | `(config: dict) → str \| None` | 計算安裝程式輸出目錄路徑 |
| `generate_flash_map` | `(config: dict)` | 在建置成功後呼叫 `flash_mgr.py --generate` |

#### 內部函式

| 函式 | 用途 |
|----------|---------|
| `parse_cmake_flags(cmake_args)` | 從 cmake 參數清單中解析 `-D KEY=VALUE` 配對成 `dict` |
| `build_config_name(cmake_args)` | 從 cmake 旗標推導出安裝程式子目錄名稱 |
| `resource_variant_string(cmake_args)` | 推導出 `generate_resources.py --variant` 字串；factory 為 `None` |
| `generate_resources(cmake_args, build_dir)` | 呼叫 `generate_resources.py` 產生 UI 資源分割區二進位檔 |
| `copy_factory_artifacts(cmake_args)` | 從 factory 安裝程式複製 bootloader／分割區二進位檔；若不存在則自動觸發 factory 建置 |
| `_factory_artifacts_complete(source_dir)` | 只有當 `source_dir` 內含 `bootloader_*.bin` 檔案時才回傳 `True` |
| `_build_missing_factory(source_dir)` | 尋找並建置輸出為 `source_dir` 的 factory 變體 |
| `prepare_build_dir(build_dir)` | 確保建置目錄存在；寫入 `.idf_target` 標記；若 target 不符則清除 |
| `_ensure_clean_build_dir(build_dir)` | 讀取 `.idf_target` 標記；若其不符合 `"esp32"` 則呼叫 `shutil.rmtree` |
| `run_cmake_build(cmake_args, cwd, build_dir)` | 在環境中強制設定 `IDF_TARGET=esp32` 並呼叫 `idf.py … build` |
| `run_cmake_check(cmake_args, cwd, build_dir)` | 在環境中強制設定 `IDF_TARGET=esp32` 並呼叫 `idf.py … reconfigure` |
| `_show_size_report(build_dir, cwd)` | 在建置成功後列印 `idf.py size` 的輸出 |
| `_copy_ui_resources_bin(build_dir, installer_dir)` | 將 `ui_resources_*.bin` 從建置目錄複製到安裝程式目錄 |
| `_package_user_resources_kit(cmake_args, build_dir, installer_dir)` | 呼叫 `package_user_resources_kit.py` 組裝獨立的最終使用者套件 |
| `_log_firmware_artifacts(variant_name, build_dir, installer_dir, cmake_args)` | 將帶時間戳記的 `FACTORY`／`FIRMWARE` 項目附加到 `installer_history.log` |
| `clean_build_dir(build_dir)` | 透過 `shutil.rmtree` 移除建置目錄 |
| `ensure_idf_py()` | 驗證 `IDF_PY` 是否存在；若不存在則以清楚訊息中止 |
| `_get_jobs_env_value()` | 從 `sys.argv` 解析 `--jobs=N`；透過 `CMAKE_BUILD_PARALLEL_LEVEL` 傳遞 |

#### 平行處理說明 — `_get_jobs_env_value()`

`idf.py` 沒有 `-j` / `--jobs` 命令列選項。工作數量是透過 `CMAKE_BUILD_PARALLEL_LEVEL` 環境變數來設定，無論使用哪種建置產生器（Ninja 或 Make），底層的 `cmake --build` 步驟都會遵守此變數。

---

### 6.3 `build_one.py`

#### `main()`

`build_one.py` 中唯一的函式。它會合併 `FACTORY_VARIANTS` 與 `VARIANTS`，查詢要求的名稱，並分派給 `check_variant()` 或 `build_variant()`。

```mermaid
flowchart TD
    ARGV["sys.argv[1:]"]
    NAMES["篩選非旗標參數 → names"]
    EMPTY{"names 是空的嗎？"}
    LISTALL["列印使用說明 + 所有變體名稱\nsys.exit(1)"]
    LOOKUP{"名稱存在於\nall_variants 中？"}
    ERROR["列印錯誤 + 可用名稱\nsys.exit(1)"]
    CHECKFLAG{"參數中有\n--check？"}
    CV["check_variant(all_variants[name])\nsys.exit(rc)"]
    BV["build_variant(all_variants[name])\nsys.exit(rc)"]

    ARGV --> NAMES --> EMPTY
    EMPTY -- 是 --> LISTALL
    EMPTY -- 否 --> LOOKUP
    LOOKUP -- 否 --> ERROR
    LOOKUP -- 是 --> CHECKFLAG
    CHECKFLAG -- 是 --> CV
    CHECKFLAG -- 否 --> BV
```

`--clean` is not parsed in `build_one.py` — it is read directly from `sys.argv` inside `build_variant()` in `common.py`.

---

## 7. 環境與先決條件

| Requirement | Details |
|-------------|---------|
| Python | 3.x (invoked as `sys.executable`) |
| ESP-IDF | v5.4.3, activated in shell (`IDF_PATH` must be set, or the default Windows path must exist) |
| CMake | Bundled with ESP-IDF |
| Ninja / Make | Bundled with ESP-IDF |
| `--jobs=N` | Optional; forwarded via `CMAKE_BUILD_PARALLEL_LEVEL` to the underlying cmake build |

Set `IDF_PATH` to override the default installation path:

```bash
export IDF_PATH=/path/to/esp-idf
python build_one.py 4mb_wifi_fluidnc
```

---

## 8. 使用方式

```bash
# Navigate to the board's build_scripts directory
cd boards/esp32_3248s035r/build_scripts

# List all available variants
python build_one.py

# Build a specific variant
python build_one.py 4mb_wifi_fluidnc
python build_one.py 4mb_serial_grbl
python build_one.py 4mb_serial_fluidnc
python build_one.py 4mb_wifi_grblhal

# Build the factory variant
python build_one.py factory_4mb

# Validate cmake configuration only (no compilation)
python build_one.py 4mb_wifi_grblhal --check

# Clean build artifacts and installer output, then exit (no rebuild)
python build_one.py 4mb_wifi_fluidnc --clean

# Build with parallel jobs (forwarded to cmake via CMAKE_BUILD_PARALLEL_LEVEL)
python build_one.py 4mb_serial_fluidnc --jobs=8

# Development build (skips -D PROD_BUILD=ON)
python build_one.py 4mb_wifi_fluidnc --dev
```

結束代碼：`0` = 成功，非零 = 失敗（直接由 `build_variant` / `check_variant` 傳遞）。

---

## 9. 新增變體

1. 開啟 `boards/esp32_3248s035r/build_scripts/variants.py`。
2. 以所需的旗標呼叫 `make_variant_args()`，並將該項目加入 `VARIANTS`：

    ```python
    "4mb_bt_ble_grblhal": {
        "name": "4mb_bt_ble_grblhal",
        "cmake": make_variant_args(
            "ESP32_3248S035R=ON",
            "MEMORY_4_MB=ON",
            "TARGET_FW_GRBLHAL=ON",
            "SERIAL_SERVICE=ON",
            "BT_SERVICE=ON",
            "BT_BLE_SERVICE=ON",
            "TFT_UI_SERVICE=ON",
            "TFT_TOUCH_SERVICE=ON",
            "SD_CARD_SERVICE=ON",
            "UPDATE_SERVICE=ON",
            "FACTORY_SERVICE=ON",
        ),
        "cwd": REPO_ROOT,
        "build_dir": os.path.join(BUILD_BASE, "esp32_3248s035r_4mb_bt_ble_grblhal"),
    },
    ```

3. 驗證 cmake 設定：`python build_one.py 4mb_bt_ble_grblhal --check`
4. 建置：`python build_one.py 4mb_bt_ble_grblhal`

> ⚠️ **Bluetooth 與 WiFi 互斥：** 此開發板沒有 PSRAM。`cmake/sanity_check.cmake` 會拒絕 `BT_SERVICE` 與 `WIFI_SERVICE` 的組合。

---

## 10. 跨模組相依性

```mermaid
graph TD
    THIS["esp32_3248s035r_build_scripts"]

    FACTORY["esp32_3248s035r_factory<br/>出廠應用程式 - bootloader_4MB.bin,<br/>partitions_4mb.bin, factory_4MB.bin"]

    BSP["esp32_3248s035r_bsp<br/>board_init、LVGL、XPT2046 校正、<br/>control_events - 編入韌體"]

    TOOLS["tools_build_scripts<br/>generate_resources.py<br/>package_user_resources_kit.py<br/>build_mgr.py（呼叫 build_one.py）"]

    IDF["ESP-IDF v5.4.3<br/>idf.py"]

    FLASH["tools/flash_scripts/flash_mgr.py<br/>產生燒錄對映"]

    SANITY["cmake/sanity_check.cmake<br/>強制執行 BT/WiFi 互斥、<br/>SOCKET_CLIENT 與 WebUI 互斥"]

    THIS -->|"copy_factory_artifacts()\n若產物缺失則自動觸發"| FACTORY
    THIS -->|"idf.py 將 BSP 編譯為元件"| BSP
    THIS -->|"subprocess: generate_resources.py\nsubprocess: package_user_resources_kit.py"| TOOLS
    THIS -->|"subprocess: idf.py build / reconfigure"| IDF
    THIS -->|"subprocess: flash_mgr.py --generate"| FLASH
    IDF -->|"於設定階段評估"| SANITY
```

| 相依性 | 方向 | 性質 |
|------------|-----------|--------|
| `esp32_3248s035r_factory` | 建置時期 | `copy_factory_artifacts()` 會複製其輸出；若不存在則自動建置 |
| `esp32_3248s035r_bsp` | 建置時期 | 由 `idf.py` 以主韌體的 ESP-IDF 元件形式編譯 |
| `tools_build_scripts`（generate_resources） | 執行時期子程序 | 在 `idf.py` 執行前產生 `ui_resources_*.bin` 與 `esp3d_ui_offsets.h` |
| `tools_build_scripts`（package_user_resources_kit） | 執行時期子程序 | 組裝供終端使用者使用的獨立 UI 自訂套件 |
| `tools_build_scripts`（build_mgr） | 呼叫端 | 以子程序方式呼叫 `build_one.py`，進行多開發板的批次建置 |
| `tools/flash_scripts/flash_mgr.py` | 執行時期子程序 | 為網頁安裝程式產生該變體的燒錄對映 JSON |
| `cmake/sanity_check.cmake` | 建置時期 | 強制執行傳輸方式互斥（BT 與 WiFi、SOCKET_CLIENT 與 WebUI/WS） |
