---
title: "esp32_3248s035c_build_scripts"
---

# esp32\_3248s035c\_build\_scripts

ESP32-3248S035C 開發板的建置自動化腳本（ESP32、4 MB flash、480 × 320 ST7796 SPI 螢幕，支援電容式 GT911 觸控）。這三個 Python 腳本定義了此開發板所有具名的韌體*變體*，並統籌完整的建置流程：UI 資源產生、ESP-IDF 編譯、factory 產物注入、安裝程式組裝，以及 flash map 產生。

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
9. [跨模組相依性](#9-跨模組相依性)

---

## 1. 模組位置

本模組是三個平行子模組之一，它們共同構成完整的 `esp32_3248s035c` 開發板套件。另外兩個子模組另有文件說明：

- **[esp32\_3248s035c\_factory](esp32_3248s035c_factory.md)** — Factory 應用程式的原始碼，本模組會將其建置輸出複製到每個一般變體的安裝程式目錄中。
- **[esp32\_3248s035c\_bsp](esp32_3248s035c_bsp.md)** — 編譯進每個韌體變體的開發板支援套件（Board Support Package）。

建置腳本也會呼叫 **[tools\_build\_scripts](tools_build_scripts.md)** 中的工具，用於 UI 資源產生與安裝程式套件（installer kit）的打包。

```mermaid
graph TD
    BSP["esp32_3248s035c_bsp<br/>(board_init、LVGL、觸控)"]
    FACTORY["esp32_3248s035c_factory<br/>(factory 應用程式、開機載入程式)"]
    BUILD["esp32_3248s035c_build_scripts<br/>build_one.py · common.py · variants.py"]
    TOOLS["tools_build_scripts<br/>generate_resources.py<br/>package_user_resources_kit.py"]
    IDF["ESP-IDF v5.4.3<br/>(idf.py)"]
    INSTALLER["installer/<br/>ESP32_3248S035C_4MB_…/"]

    BUILD -->|"cmake -D 旗標"| IDF
    BUILD -->|"呼叫"| TOOLS
    FACTORY -->|"開機載入程式 + 分割區<br/>+ factory.bin"| INSTALLER
    BSP -->|"編譯進韌體"| IDF
    IDF -->|"firmware.bin + OTA 資料"| INSTALLER
    TOOLS -->|"ui_resources_*.bin"| INSTALLER
    BUILD -->|"flash_mgr.py --generate"| INSTALLER
```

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

| 鍵 | 類型 | 說明 |
|-----|------|-------------|
| `name` | `str` | 人類可讀的識別碼，同時用作建置目錄的後綴 |
| `cmake` | `list[str]` | 依序原樣傳遞給 `idf.py` 的 `-D KEY=VALUE` 參數清單 |
| `cwd` | `str` | `idf.py` 的工作目錄（一般變體使用 `REPO_ROOT`，factory 變體使用 `FACTORY_DIR`） |
| `build_dir` | `str` | 建置產物目錄的絕對路徑 |

### 3.2 變體註冊表（`VARIANTS` + `FACTORY_VARIANTS`）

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
| `4mb_serial_marlin` | 4 MB | Serial | Marlin (a14 groundwork) | — | — | — |
| `factory_4mb` *(special)* | 4 MB | — | Factory App | — | — | — |

> **Note:** `SOCKET_CLIENT_SERVICE=ON` is used for WiFi CNC control (TCP socket to the machine). `WEBUI_SERVER` and `WS_SERVER_SERVICE` are intentionally OFF — the WiFi radio is dedicated to the CNC link. See the [feature resource matrix](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) for the rationale.

### 3.3 `make_variant_args()` — 旗標產生

`make_variant_args()` starts by setting **every** known cmake option to `OFF` (`DEFAULT_OFF_CMAKE_ARGS`), then selectively overrides specific flags to `ON`. This prevents stale cmake cache values from a previous build with a different profile from leaking into the current one.

```python
# Example output fragment:
make_variant_args("ESP32_3248S035C=ON", "MEMORY_4_MB=ON", "WIFI_SERVICE=ON")
# → [ '-D', 'ESP32_PIBOT_CNC_PENDANT_V1=OFF', …, '-D', 'ESP32_3248S035C=OFF', …,
#      '-D', 'ESP32_3248S035C=ON', '-D', 'MEMORY_4_MB=ON', '-D', 'WIFI_SERVICE=ON' ]
```

```mermaid
flowchart LR
    ALL["ROOT_CMAKE_OPTIONS 清單<br/>（所有開發板／記憶體／傳輸／<br/>韌體／功能旗標）"]
    DEFAULT["DEFAULT_OFF_CMAKE_ARGS<br/>[ '-D', 'FLAG=OFF', … ]"]
    CALL["make_variant_args('ESP32_3248S035C=ON', 'MEMORY_4_MB=ON', …)"]
    RESULT["cmake 參數清單<br/>[ '-D', 'FLAG=OFF', …, '-D', 'ESP32_3248S035C=ON', … ]"]

    ALL --> DEFAULT
    DEFAULT --> CALL
    CALL --> RESULT
```

The final list is appended to the `idf.py` command line so later `-D` entries override earlier ones for the flags being enabled.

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
    WIPE["clean_build_dir(build_dir)\n清理 installer_dir"]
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
    COPY_FACTORY["copy_factory_artifacts(cmake_args)\n• 來源：Factory/installer/ESP3D-FACTORY_4MB/\n• 若缺少產物則自動建置 factory\n• 複製 bootloader_4MB.bin、partitions_4mb.bin、factory_4MB.bin\n• 記錄至 installer_history.log"]
    FACTORY_FAIL{"rc != 0？"}
    FAIL_FACTORY(["失敗：factory 產物"])
    COPY_UI["_copy_ui_resources_bin(build_dir, installer_dir)\n• 將 ui_resources_*.bin 複製到 installer/<config>/"]
    PKG_KIT["_package_user_resources_kit(cmake_args, build_dir, installer_dir)\n• 呼叫 package_user_resources_kit.py\n• 輸出：installer/<config>/ui_resources_kit/"]
    LOG["_log_firmware_artifacts(name, build_dir, installer_dir, cmake_args)\n• 將 FIRMWARE 區段附加至 installer_history.log"]
    FLASHMAP["generate_flash_map(config)\n• 呼叫 flash_mgr.py --variant-dir … --generate\n• 輸出：installer/<config>/<config>.json"]
    OK(["return 0 - OK"])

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

### 4.2 `check_variant()` — 僅進行組態驗證

這是一條輕量路徑，會執行 `idf.py reconfigure`（只跑 cmake 組態，不編譯），以驗證 cmake 旗標而不產生任何二進位檔。

```mermaid
flowchart TD
    START(["check_variant(config)"])
    PREPARE["prepare_build_dir(build_dir)"]
    CMAKE["run_cmake_check(cmake_args, cwd, build_dir)\n• idf.py -B build_dir flags reconfigure"]
    FAIL{"rc != 0?"}
    FAIL_OUT(["FAILED：列印錯誤並回傳 rc"])
    OK(["OK：回傳 0"])

    START --> PREPARE --> CMAKE --> FAIL
    FAIL -- 是 --> FAIL_OUT
    FAIL -- 否 --> OK
```

### 4.3 工廠產物自動初始化

Regular variants depend on bootloader and partition-table binaries compiled by the factory variant. `copy_factory_artifacts()` implements a self-healing dependency:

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

### 4.4 IDF_TARGET 防護

為避免來自其他晶片目標（例如 ESP32-S3 建置）的過期建置目錄造成無聲的錯誤編譯，`prepare_build_dir()` 會寫入 `.idf_target` 標記檔，並在快取的目標與 `"esp32"` 不符時清空該目錄。

```mermaid
flowchart LR
    DIR_EXISTS{"build_dir 存在？"}
    READ_MARKER["讀取 .idf_target"]
    MATCH{"快取 == 'esp32'？"}
    WIPE["shutil.rmtree(build_dir)\n（不符：清空）"]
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
│   └── esp32_3248s035c_<variant>/          ← idf.py build artifacts (.elf, .bin, .map, …)
│       ├── .idf_target                     ← IDF_TARGET guard marker ("esp32")
│       ├── ui_resources_<variant>.bin      ← generated by generate_resources.py
│       ├── ui_resources_manifest_<v>.json  ← manifest used by kit packager
│       └── esp3d_ui_offsets.h              ← generated offsets header
│
├── installer/
│   └── ESP32_3248S035C_4MB_<radio>_<fw>/  ← assembled installer directory
│       ├── bootloader_4MB.bin             ← from Factory (factory_4mb variant)
│       ├── partitions_4mb.bin             ← from Factory
│       ├── factory_4MB.bin                ← from Factory
│       ├── firmware.bin                   ← main pendant firmware
│       ├── ota_data_initial.bin           ← OTA partition initial state
│       ├── ui_resources_<variant>.bin     ← UI resources partition
│       ├── ui_resources_kit/              ← standalone customization kit
│       │   └── …                          ← see tools_build_scripts
│       ├── ESP32_3248S035C_4MB_….json     ← flash map (flash_mgr output)
│       └── installer_history.log          ← append-only audit log
│
└── boards/esp32_3248s035c/
    ├── build_scripts/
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
ESP32_3248S035C_<memory>_<radio>_<firmware>

Examples:
  ESP32_3248S035C_4MB_wifi_fluidnc
  ESP32_3248S035C_4MB_serial_grbl
  ESP32_3248S035C_4MB_wifi_grblhal
```

對於出廠變體（`cwd == FACTORY_DIR`），則改用固定名稱 `ESP3D-FACTORY_4MB`。

---

## 6. 元件參考

### 6.1 `variants.py`

#### `make_variant_args(*on_flags) → list[str]`

為某個變體產生 cmake 參數清單。從 `DEFAULT_OFF_CMAKE_ARGS`（`ROOT_CMAKE_OPTIONS` 中所有旗標皆設為 `OFF`）開始，再將 `on_flags` 中的每一項以 `-D <flag>` 的形式附加上去，將其覆寫為 `ON`。

#### `ROOT_CMAKE_OPTIONS`

整個專案中所有可切換 cmake 選項的總清單，依類別分組：

| 類別 | 範例 |
|----------|---------|
| 開發板選擇 | `ESP32_3248S035C`、`ESP32_3248S035R`、`ESP32S3_4827S043C`、… |
| 記憶體 | `MEMORY_4_MB`、`MEMORY_8_MB`、`MEMORY_16_MB` |
| PSRAM | `PSRAM_NONE`、`PSRAM_2_MB`、`PSRAM_4_MB`、`PSRAM_8_MB` |
| 韌體目標 | `TARGET_FW_FLUIDNC`、`TARGET_FW_GRBLHAL`、`TARGET_FW_GRBL`、… |
| 傳輸方式 | `SERIAL_SERVICE`、`WIFI_SERVICE`、`BT_SERVICE`、`BT_SERIAL_SERVICE`、… |
| 功能 | `TFT_UI_SERVICE`、`SD_CARD_SERVICE`、`MDNS_SERVICE`、`SOCKET_CLIENT_SERVICE`、… |

#### `VARIANTS`

| 鍵 | `cwd` | `build_dir` |
|-----|-------|-------------|
| `4mb_wifi_fluidnc` | `REPO_ROOT` | `build/esp32_3248s035c_4mb_wifi_fluidnc` |
| `4mb_serial_fluidnc` | `REPO_ROOT` | `build/esp32_3248s035c_4mb_serial_fluidnc` |
| `4mb_serial_grbl` | `REPO_ROOT` | `build/esp32_3248s035c_4mb_serial_grbl` |
| `4mb_wifi_grblhal` | `REPO_ROOT` | `build/esp32_3248s035c_4mb_wifi_grblhal` |
| `4mb_serial_marlin` | `REPO_ROOT` | `build/esp32_3248s035c_4mb_serial_marlin` |

#### `FACTORY_VARIANTS`

| 鍵 | `cwd` | `build_dir` |
|-----|-------|-------------|
| `factory_4mb` | `boards/esp32_3248s035c/Factory` | `Factory/build/factory_4mb` |

---

### 6.2 `common.py`

#### 常數

| 名稱 | 值 / 來源 |
|------|---------------|
| `BOARD_ROOT` | `boards/esp32_3248s035c/` |
| `REPO_ROOT` | `build_scripts/` 的上兩層 |
| `IDF_PATH` | `$IDF_PATH` 環境變數，預設為 `C:\Users\luc\esp\v5.4.3\esp-idf` |
| `IDF_PY` | `$IDF_PATH/tools/idf.py` |
| `RESOLUTION` | `"res_480_320"`（此開發板寫死） |
| `EXPECTED_IDF_TARGET` | `"esp32"` |
| `GENERATE_RESOURCES` | `tools/build_scripts/generate_resources.py` |
| `PACKAGE_USER_KIT` | `tools/build_scripts/package_user_resources_kit.py` |

#### 公開函式

| 函式 | 簽章 | 用途 |
|----------|-----------|---------|
| `build_variant` | `(config: dict) → int` | 執行單一變體的完整建置流程 |
| `check_variant` | `(config: dict) → int` | 只執行 cmake reconfigure（不進行編譯） |
| `installer_dir_for` | `(config: dict) → str \| None` | 計算安裝程式輸出目錄路徑 |
| `generate_flash_map` | `(config: dict)` | 在建置成功後呼叫 `flash_mgr.py --generate` |

#### 內部函式

| 函式 | 用途 |
|----------|---------|
| `parse_cmake_flags(cmake_args)` | 將 cmake 參數清單中的 `-D KEY=VALUE` 配對解析為 `dict` |
| `build_config_name(cmake_args)` | 推導出可讀的設定名稱（用作安裝程式目錄名稱） |
| `resource_variant_string(cmake_args)` | 推導出 `generate_resources.py` 的 `--variant` 字串（例如 `"4mb_wifi_fluidnc"`）；出廠變體回傳 `None` |
| `generate_resources(cmake_args, build_dir)` | 呼叫 `generate_resources.py`；若無資源變體則靜默跳過 |
| `copy_factory_artifacts(cmake_args)` | 將出廠二進位檔複製到安裝程式目錄；若缺少則自動建置出廠版本 |
| `_factory_artifacts_complete(source_dir)` | 只有當 `source_dir` 至少包含一個 `bootloader_*.bin` 時才回傳 `True` |
| `_build_missing_factory(source_dir)` | 透過比較安裝程式目錄，找出並建置相符的出廠變體 |
| `prepare_build_dir(build_dir)` | 建立建置目錄並寫入 `.idf_target`；若目標不符則先清空 |
| `_ensure_clean_build_dir(build_dir)` | 若 `.idf_target` 標記與 `EXPECTED_IDF_TARGET` 不符，則清空建置目錄 |
| `run_cmake_build(cmake_args, cwd, build_dir)` | 執行 `idf.py … build`，並在環境中強制設定 `IDF_TARGET=esp32` |
| `run_cmake_check(cmake_args, cwd, build_dir)` | 執行 `idf.py … reconfigure` |
| `clean_build_dir(build_dir)` | 先檢查是否存在，再執行 `shutil.rmtree` |
| `_show_size_report(build_dir, cwd)` | 執行 `idf.py size`（僅供參考，非致命） |
| `_copy_ui_resources_bin(build_dir, installer_dir)` | 將 `ui_resources_*.bin` 從建置目錄複製到安裝程式目錄 |
| `_package_user_resources_kit(cmake_args, build_dir, installer_dir)` | 呼叫 `package_user_resources_kit.py`；失敗不致命（WARN） |
| `_log_firmware_artifacts(variant_name, build_dir, installer_dir, cmake_args)` | 將 `FIRMWARE` 區段附加到 `installer_history.log` |
| `ensure_idf_py()` | 若 `IDF_PY` 路徑不存在，則以清楚的錯誤訊息中止 |
| `_get_jobs_env_value()` | 從 `sys.argv` 擷取 `--jobs=N`，作為 `CMAKE_BUILD_PARALLEL_LEVEL` 使用 |

---

### 6.3 `build_one.py`

#### `main()`

```
Usage:  python build_one.py <variant_name> [--clean] [--check]

Flags:
  --clean   Wipe build_dir and installer_dir, then exit (no compilation)
  --check   Run cmake reconfigure only (no compilation)
  (none)    Full build pipeline

Exit codes:
  0   Success (or --clean completed)
  1   Unknown variant or missing argument
  N   Propagated subprocess exit code from idf.py / cmake
```

合併後的登錄表（`{**FACTORY_VARIANTS, **VARIANTS}`）表示 `factory_4mb` 與所有一般變體都可從同一個 CLI 存取，無需區分這兩個 dict。

---

## 7. 環境與先決條件

| 需求 | 詳細說明 |
|------------|---------|
| ESP-IDF | v5.4.3，已在目前 shell 中啟用（`idf.py` 在 PATH 上，或已設定 `IDF_PATH`） |
| Python | 3.x（腳本會透過 `sys.executable` 再次呼叫自身） |
| `IDF_PATH` | 必須指向 ESP-IDF 根目錄；備用預設值為 `C:\Users\luc\esp\v5.4.3\esp-idf` |
| 開發板 IDF 目標 | `esp32`（透過 `IDF_TARGET` 環境變數與 `.idf_target` 標記強制執行） |
| `tools/build_scripts/generate_resources.py` | UI 資源分割區產生所需 |
| `tools/build_scripts/package_user_resources_kit.py` | 套裝打包所需（失敗不致命） |
| `tools/flash_scripts/flash_mgr.py` | 燒錄映射表 JSON 產生所需（於建置後呼叫） |

> **平行建置：** 透過 `build_mgr.py` 傳入 `--jobs=N`。該值會以 `CMAKE_BUILD_PARALLEL_LEVEL` 的形式轉傳到環境中；`idf.py` 本身不接受 `-j`。

> **正式版與開發版建置：** 預設情況下（未指定 `--dev` 時）會自動注入 cmake 旗標 `-D PROD_BUILD=ON`。在命令列上傳入 `--dev` 即可抑制此行為。

---

## 8. 使用方式

### 建置單一變體

```bash
# From the repo root, with ESP-IDF activated:
python boards/esp32_3248s035c/build_scripts/build_one.py 4mb_wifi_fluidnc
python boards/esp32_3248s035c/build_scripts/build_one.py 4mb_serial_grbl
python boards/esp32_3248s035c/build_scripts/build_one.py factory_4mb
```

### 清理某個變體的建置與安裝程式目錄

```bash
python boards/esp32_3248s035c/build_scripts/build_one.py 4mb_wifi_fluidnc --clean
```

### 只驗證 cmake 設定而不編譯

```bash
python boards/esp32_3248s035c/build_scripts/build_one.py 4mb_serial_grbl --check
```

### 列出所有可用變體

```bash
python boards/esp32_3248s035c/build_scripts/build_one.py
# Prints: Available variants: factory_4mb, 4mb_wifi_fluidnc, …
```

### 透過 build\_mgr 建置所有變體

最上層的 `tools/build_scripts/build_mgr.py` 會統籌多開發板、多變體的建置，並轉傳 `--jobs=N` 以實現平行處理。詳細說明請見 [tools\_build\_scripts](tools_build_scripts.md)。

---

## 9. 跨模組相依性

```mermaid
graph TD
    BS["esp32_3248s035c_build_scripts<br/>(build_one.py · common.py · variants.py)"]

    subgraph 外部工具
        GENRES["tools/build_scripts/generate_resources.py<br/>UI 資源分割區二進位檔"]
        PKGKIT["tools/build_scripts/package_user_resources_kit.py<br/>獨立的 ui_resources_kit/"]
        FLASHMGR["tools/flash_scripts/flash_mgr.py<br/>燒錄映射表 JSON"]
        IDFY["idf.py (ESP-IDF v5.4.3)<br/>cmake + ninja 建置"]
    end

    subgraph 兄弟模組
        BSP["esp32_3248s035c_bsp<br/>編譯進韌體"]
        FACTORYMOD["esp32_3248s035c_factory<br/>（出廠產物的來源）"]
    end

    subgraph 安裝程式輸出
        INSTALLER["installer/<br/>ESP32_3248S035C_4MB_…/"]
    end

    BS -->|"子程序"| GENRES
    BS -->|"子程序"| PKGKIT
    BS -->|"子程序"| FLASHMGR
    BS -->|"子程序"| IDFY
    IDFY -->|"firmware.bin"| INSTALLER
    GENRES -->|"ui_resources_*.bin"| INSTALLER
    PKGKIT -->|"ui_resources_kit/"| INSTALLER
    FLASHMGR -->|"*.json 燒錄映射表"| INSTALLER
    FACTORYMOD -->|"shutil.copy2<br/>bootloader · partitions · factory.bin"| INSTALLER
    BSP -.->|"cmake 元件"| IDFY

    classDef ext fill:#e8f4f8,stroke:#2980b9
    classDef sib fill:#fef9e7,stroke:#f39c12
    classDef art fill:#eafaf1,stroke:#27ae60
    class GENRES,PKGKIT,FLASHMGR,IDFY ext
    class BSP,FACTORYMOD sib
    class INSTALLER art
```

### 相依性摘要

| 相依項目 | 方向 | 性質 |
|-----------|-----------|--------|
| [esp32\_3248s035c\_factory](esp32_3248s035c_factory.md) | 取用建置輸出 | 以 `shutil.copy2` 從 `Factory/installer/ESP3D-FACTORY_4MB/` 複製 `bootloader_4MB.bin`、`partitions_4mb.bin`、`factory_4MB.bin` |
| [esp32\_3248s035c\_bsp](esp32_3248s035c_bsp.md) | 編譯進韌體 | ESP-IDF cmake 元件——無直接的 Python 相依 |
| [tools\_build\_scripts](tools_build_scripts.md) — `generate_resources.py` | 子程序呼叫 | 產生顯示分割區所需的 `ui_resources_*.bin` 與 `esp3d_ui_offsets.h` |
| [tools\_build\_scripts](tools_build_scripts.md) — `package_user_resources_kit.py` | 子程序呼叫（非致命） | 組裝獨立的使用者自訂套裝 |
| `tools/flash_scripts/flash_mgr.py` | 子程序呼叫 | 產生每個變體的燒錄映射表 JSON，供網頁安裝程式使用 |
| [pibot\_pendant\_v1\_0\_build\_scripts](pibot_pendant_v1_0_build_scripts.md) | 結構上的同儕 | 相同的三檔案模式；可作為不同開發板上的對照參考 |
