---
title: "ESP32S3-8048S050C 建置指令碼"
---

# ESP32S3-8048S050C 建置指令碼

## 簡介

`esp32s3_8048s050c_build_scripts` 模組提供 **ESP32S3-8048S050C** 開發板的 Python 建置自動化——這是一塊 5 吋 800×480 電容式觸控顯示面板，由 RGB 並行介面（ST7262 控制器）驅動。它是吊掛系列中螢幕最大的開發板之一，並採用 `boards/` 中所有開發板共用的三指令碼模式：

| 檔案 | 用途 |
|---|---|
| `variants.py` | 以具名字典宣告所有可建置的配置 |
| `common.py` | 實作每個變體都會執行的完整建置流程 |
| `build_one.py` | CLI 進入點：選取單一變體並分派給 `common.py` |

本模組在**儲存庫根目錄**（用於正式韌體）以及 `boards/esp32s3_8048s050c/Factory/`（用於出廠救援映像）上運作。它會產出獨立完整的安裝目錄，供燒錄工具鏈使用。

---

## 模組架構

```mermaid
graph TD
    CLI["build_one.py\n（CLI 進入點）"]
    VAR["variants.py\nVARIANTS / FACTORY_VARIANTS\nmake_variant_args()"]
    COM["common.py\nbuild_variant()\ncheck_variant()"]

    CLI -->|"匯入"| VAR
    CLI -->|"匯入"| COM
    COM -->|"讀取設定字典"| VAR

    subgraph "common.py 內部"
        BV["build_variant()"]
        CV["check_variant()"]
        GR["generate_resources()"]
        RCB["run_cmake_build()"]
        CFA["copy_factory_artifacts()"]
        CUI["_copy_ui_resources_bin()"]
        PUK["_package_user_resources_kit()"]
        LFA["_log_firmware_artifacts()"]
        GFM["generate_flash_map()"]
        SSR["_show_size_report()"]
    end

    BV --> GR
    BV --> RCB
    BV --> SSR
    BV --> CFA
    BV --> CUI
    BV --> PUK
    BV --> LFA
    BV --> GFM
    CV --> RCB
```

---

## 目錄結構

```
boards/esp32s3_8048s050c/
├── build_scripts/              ← this module
│   ├── build_one.py
│   ├── common.py
│   └── variants.py
│
├── Factory/                    ← see esp32s3_8048s050c_factory.md
│   ├── build/                  (factory build artefacts, git-ignored)
│   └── installer/
│       └── ESP3D-FACTORY_16MB/ (bootloader, partition table, factory .bin)
│
├── components/bsp/             ← see esp32s3_8048s050c_bsp.md
├── partitions_16mb.csv         (partition table referenced during resource gen)
└── resources/                  (optional board-specific UI overrides)

build/                          ← repo-root build tree (git-ignored)
└── esp32s3_8048s050c_<variant>/

installer/                      ← release artefacts (git-ignored)
└── ESP32S3_8048S050C_16MB_<radio>_<fw>/
    ├── bootloader_16MB.bin     (from factory)
    ├── partitions_16MB.bin     (from factory)
    ├── factory_16MB.bin        (from factory)
    ├── <firmware>.bin          (from main build)
    ├── ui_resources_<v>.bin    (from generate_resources)
    ├── ui_resources_kit/       (standalone user-customisation kit)
    ├── flash_map.json          (from flash_mgr)
    └── installer_history.log
```

---

## 元件參考

### `variants.py` — 建置變體定義

#### `make_variant_args(*on_flags) → list[str]`

The factory function for CMake argument lists. It starts by turning **every** known CMake option `OFF` (via `DEFAULT_OFF_CMAKE_ARGS`, built from `ROOT_CMAKE_OPTIONS`) and then selectively re-enables only the flags passed as arguments.

```python
DEFAULT_OFF_CMAKE_ARGS = []
for option in ROOT_CMAKE_OPTIONS:
    DEFAULT_OFF_CMAKE_ARGS.extend(["-D", f"{option}=OFF"])

def make_variant_args(*on_flags):
    args = DEFAULT_OFF_CMAKE_ARGS.copy()
    for flag in on_flags:
        args.extend(["-D", flag])
    return args
```

這種「白名單」做法可確保不同開發板或配置先前建置所留下的過期快取值，絕不會混入目前的建置中。

#### `ROOT_CMAKE_OPTIONS`

這是 `make_variant_args` 會重設的互斥與累加式 CMake 布林選項的完整清單。它們直接對應到專案最外層 `CMakeLists.txt` 中的 `OPTION()` 宣告。

| 類別 | 選項 |
|---|---|
| **開發板選擇** | `ESP32S3_8048S050C`、`ESP32S3_8048S043C`、`ESP32S3_8048S070C`、`ESP32S3_4827S043C`、`ESP32S3_8048_TOUCH_LCD_7`、`ESP32_PIBOT_CNC_PENDANT_V1`、…（所有開發板） |
| **快閃記憶體** | `MEMORY_4_MB`、`MEMORY_8_MB`、`MEMORY_16_MB` |
| **PSRAM** | `PSRAM_NONE`、`PSRAM_2_MB`、`PSRAM_4_MB`、`PSRAM_8_MB` |
| **韌體目標** | `TARGET_FW_FLUIDNC`、`TARGET_FW_GRBLHAL`、`TARGET_FW_GRBL`、`TARGET_FW_MARLIN`、`TARGET_FW_REPETIER`、`TARGET_FW_SMOOTHIEWARE`、`TARGET_FW_NONE` |
| **傳輸方式** | `SERIAL_SERVICE`、`UART_EXT_SERVICE`、`USB_SERIAL_SERVICE`、`WIFI_SERVICE`、`BT_SERVICE`、`BT_SERIAL_SERVICE`、`BT_BLE_SERVICE`、`SOCKET_CLIENT_SERVICE`、`SOCKET_SERVER_SERVICE` |
| **服務** | `TFT_UI_SERVICE`、`TFT_TOUCH_SERVICE`、`SD_CARD_SERVICE`、`BUZZER_SERVICE`、`LUA_INTERPRETER_SERVICE`、`MDNS_SERVICE`、`SSDP_SERVICE`、`TIME_SERVICE`、`UPDATE_SERVICE`、`NOTIFICATIONS_SERVICE`、`CAMERA_SERVICE` |
| **Web／驗證** | `WEB_SERVICES`、`HTTPS_SERVICE`、`WEBUI_SERVER`、`WEBDAV_SERVICES`、`WS_SERVER_SERVICE`、`WS_CLIENT_SERVICE`、`ESP3D_AUTHENTICATION`、`DISABLE_SERIAL_AUTHENTICATION` |

#### `VARIANTS` — 正式韌體

| 索引鍵 | 開發板 | 記憶體 | 連線方式 | CNC 韌體 | 備註 |
|---|---|---|---|---|---|
| `16mb_wifi_fluidnc` | ESP32S3_8048S050C | 16 MB | WiFi | FluidNC | Socket 用戶端、mDNS、Lua |
| `16mb_serial_fluidnc` | ESP32S3_8048S050C | 16 MB | Serial | FluidNC | 精簡，無網路 |
| `16mb_serial_grbl` | ESP32S3_8048S050C | 16 MB | Serial | GRBL | 精簡，無網路 |
| `16mb_wifi_grblhal` | ESP32S3_8048S050C | 16 MB | WiFi | grblHAL | Socket 用戶端、mDNS、Lua |

所有正式變體共用：
- `cwd` = `REPO_ROOT`（主韌體 CMakeLists.txt）
- `build_dir` = `<repo_root>/build/esp32s3_8048s050c_<variant_key>/`

#### `FACTORY_VARIANTS` — 救援韌體

| 索引鍵 | 記憶體 | `cwd` | 建置目錄 |
|---|---|---|---|
| `factory_16mb` | 16 MB | `boards/esp32s3_8048s050c/Factory/` | `Factory/build/factory_16mb/` |

出廠變體的 CMake 旗標非常精簡——只設定記憶體大小，沒有開發板選擇或服務旗標。其餘一切都由出廠應用程式自己的 `CMakeLists.txt` 處理。請參閱 [esp32s3_8048s050c_factory.md](esp32s3_8048s050c_factory.md)。

---

### `common.py` — 建置流程

#### 開發板常數

```python
SCRIPT_DIR  = <build_scripts/ dir>
BOARD_ROOT  = boards/esp32s3_8048s050c/
REPO_ROOT   = <repository root>
IDF_PATH    = os.environ.get("IDF_PATH", r"C:\Users\luc\esp\v5.4.3\esp-idf")
RESOLUTION  = "res_800_480"          # must match board_config.cmake
EXPECTED_IDF_TARGET = "esp32s3"
```

`RESOLUTION` 固定為 `"res_800_480"`（800 × 480 像素），並會傳遞給 `generate_resources.py`，以便為這個顯示器選取正確的圖示與字型尺寸。如果 `board_config.cmake` 變更了 `RESOLUTION_SCREEN`，就必須一併更新這個常數以保持一致。

#### `build_variant(config) → int`

主要的建置進入點。成功時回傳 `0`，失敗時回傳非零值。

```mermaid
flowchart TD
    A([呼叫 build_variant]) --> B{--clean 旗標？}
    B -->|是| C[clean_build_dir\nbuild_dir + installer_dir]
    C --> Z([回傳 0])
    B -->|否| D[prepare_build_dir\n標記 .idf_target]
    D --> E[generate_resources\nui_resources .bin + offsets 標頭檔]
    E --> F{資源產生成功？}
    F -->|否| FAIL1([回傳非零值])
    F -->|是| G[run_cmake_build\nidf.py build]
    G --> H{編譯成功？}
    H -->|否| FAIL2([回傳非零值])
    H -->|是| I[_show_size_report]
    I --> J{cwd == REPO_ROOT?}
    J -->|無出廠步驟| OK([回傳 0])
    J -->|是| K[copy_factory_artifacts\nbootloader + partitions + factory.bin]
    K --> L{產物成功？}
    L -->|否| FAIL3([回傳 1])
    L -->|是| M[驗證 installer 中的 bootloader]
    M --> N[_copy_ui_resources_bin]
    N --> O[_package_user_resources_kit]
    O --> P[_log_firmware_artifacts]
    P --> Q[generate_flash_map]
    Q --> OK2([回傳 0])
```

#### `check_variant(config) → int`

Runs `idf.py reconfigure` without compiling. Used for validating CMake configuration (flag conflicts, missing dependencies) quickly. The `--check` flag in `build_one.py` dispatches here.

#### `build_config_name(cmake_args) → str`

Derives the installer subdirectory name from CMake flags. Format:

```
ESP32S3_8048S050C_<MEMORY><_radio>_<firmware>
```

Examples:
- `ESP32S3_8048S050C_16MB_wifi_fluidnc`
- `ESP32S3_8048S050C_16MB_serial_grbl`

#### `resource_variant_string(cmake_args) → str | None`

Derives the `--variant` string for `generate_resources.py`. Format:

```
<mem>mb_<transport>_<fw>
```

Examples: `16mb_wifi_fluidnc`, `16mb_serial_grbl`. Returns `None` for unrecognised combinations, which silently skips resource generation and kit packaging.

#### `generate_resources(cmake_args, build_dir) → int`

Calls `tools/build_scripts/generate_resources.py` (see [tools_build_scripts.md](tools_build_scripts.md)) to produce:
- `ui_resources_<variant>.bin` — the partition image
- `esp3d_ui_offsets.h` — symbol offsets header included by the firmware

If a `boards/esp32s3_8048s050c/resources/` directory exists, it is passed as `--board-resources` to inject board-specific icon/font overrides before the shared defaults. See the [ui_resources development guide](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md).

#### `copy_factory_artifacts(cmake_args) → int`

Copies the three factory artefacts from `Factory/installer/ESP3D-FACTORY_16MB/` into the installer output directory:

| File | Description |
|---|---|
| `bootloader_16MB.bin` | Custom bootloader (may include factory hooks) |
| `partitions_16MB.bin` | Partition table binary |
| `factory_16MB.bin` | Factory test + OTA-recovery application |

If the factory artefacts are absent or incomplete (empty directory from a failed prior build), `_build_missing_factory()` is called to trigger a factory build automatically before continuing.

`_factory_artifacts_complete()` guards against the edge case where cmake's `file(MAKE_DIRECTORY)` at configure time creates an empty directory, which would otherwise appear present but yield a broken flash image.

#### `prepare_build_dir(build_dir)` / `_ensure_clean_build_dir(build_dir)`

Writes a `.idf_target` marker file containing `"esp32s3"` into the build directory. On subsequent calls the marker is read back and compared; if the target changed (e.g. the same `build/` path was reused for an ESP32-C3 build), the directory is wiped automatically before proceeding.

#### `_package_user_resources_kit(cmake_args, build_dir, installer_dir) → int`

Invokes `tools/build_scripts/package_user_resources_kit.py` (see [tools_build_scripts.md](tools_build_scripts.md)) to assemble a self-contained `ui_resources_kit/` folder inside the installer directory. End users can use this kit to customise icons and fonts without cloning the repository.

#### `_get_jobs_env_value() → str | None`

Parses an optional `--jobs=N` argument forwarded by `build_mgr.py`. Because `idf.py` has no `-j` CLI flag, the value is injected through the `CMAKE_BUILD_PARALLEL_LEVEL` environment variable, which the underlying `cmake --build` step honours regardless of the CMake generator.

---

### `build_one.py` — CLI 進入點

#### `main()`

```
Usage:  python build_one.py <variant_name> [--clean] [--check]

Options:
  --clean   Wipe build_dir and installer_dir, then exit (no build)
  --check   Run CMake reconfigure only (no compile)

Available variants (FACTORY_VARIANTS + VARIANTS):
  factory_16mb
  16mb_wifi_fluidnc
  16mb_serial_fluidnc
  16mb_serial_grbl
  16mb_wifi_grblhal
```

`build_one.py` merges `FACTORY_VARIANTS` and `VARIANTS` into a single lookup dictionary so both categories are reachable from the same command.

---

## 建置流程 — 資料流

```mermaid
sequenceDiagram
    participant Dev as 開發者
    participant BO as build_one.py
    participant CM as common.py
    participant GR as generate_resources.py
    participant IDF as idf.py (ESP-IDF)
    participant FS as 檔案系統

    Dev->>BO: python build_one.py 16mb_wifi_fluidnc
    BO->>CM: build_variant(config)
    CM->>FS: prepare_build_dir() - 寫入 .idf_target 標記
    CM->>GR: generate_resources(cmake_args, build_dir)
    GR-->>FS: 寫入 ui_resources_16mb_wifi_fluidnc.bin
    GR-->>FS: 寫入 esp3d_ui_offsets.h
    CM->>IDF: idf.py -B build_dir [cmake 旗標] build
    IDF-->>FS: 寫入韌體 .bin、.elf、.map
    CM->>IDF: idf.py size（大小報告）
    CM->>FS: 複製 Factory/installer/ESP3D-FACTORY_16MB/ → installer/
    CM->>FS: 複製 ui_resources_*.bin → installer/
    CM->>CM: _package_user_resources_kit()
    CM-->>FS: 寫入 installer/ui_resources_kit/
    CM->>CM: _log_firmware_artifacts()
    CM-->>FS: 附加 installer_history.log
    CM->>CM: generate_flash_map()
    CM-->>FS: 寫入 installer/flash_map.json
    CM-->>BO: return 0
    BO-->>Dev: exit 0
```

---

## a14 建置變更

- 安裝程式目錄名稱來自 CMake（`cmake/build_config_name.cmake`，其會附加記錄層級 `_LOG_<LEVEL>`）：`installer_config_name(cmake_args, build_dir)` 會讀取 `<build_dir>/build_config_name.txt`，並在執行任何 configure 之前回退使用 `build_config_name()`；`copy_factory_artifacts(cmake_args, build_dir)` 也使用它。
- `build_config_name()`（不含記錄字尾）會以 `--build-name` 傳遞給 `generate_resources.py`，因此資源二元檔能符合有記錄或無記錄的變體（建置尾部，請見 [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)）。
- 新增 `16mb_serial_marlin` 變體（Marlin 基礎準備，`TARGET_FW_MARLIN=ON`）。
- `components/bsp/lv_conf.h` 已針對 LVGL 9.6 重新產生（請見 [Board_Support_Packages.md](Board_Support_Packages.md)）。

---

## 變體設定詳細資料

### WiFi 變體（`16mb_wifi_fluidnc`、`16mb_wifi_grblhal`）

```mermaid
graph LR
    subgraph "已啟用的旗標"
        B[ESP32S3_8048S050C]
        C[MEMORY_16_MB]
        D[TARGET_FW_FLUIDNC\n或 GRBLHAL]
        E[SERIAL_SERVICE]
        F[WIFI_SERVICE]
        G[TFT_UI_SERVICE]
        H[TFT_TOUCH_SERVICE]
        I[MDNS_SERVICE]
        J[SOCKET_CLIENT_SERVICE]
        K[UPDATE_SERVICE]
        L[LUA_INTERPRETER_SERVICE]
    end
```

WiFi variants use `SOCKET_CLIENT_SERVICE` (TCP socket to the CNC controller) rather than `WEBUI_SERVER`. This is the "WiFi CNC" product model described in the project architecture — WiFi is reserved for the CNC transport link. `SSDP_SERVICE` and `WEBUI_SERVER` are **not** enabled (they conflict with `SOCKET_CLIENT_SERVICE` per `cmake/sanity_check.cmake`). See [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md).

### 序列變體（`16mb_serial_fluidnc`、`16mb_serial_grbl`）

Minimal footprint: only `SERIAL_SERVICE`, `TFT_UI_SERVICE`, `TFT_TOUCH_SERVICE`, and `UPDATE_SERVICE` are enabled. No network stack initialises, maximising available DRAM for the UI and GCode host. No Lua engine either.

---

## 環境需求

| Requirement | Notes |
|---|---|
| **Python ≥ 3.8** | `subprocess`, f-strings, `os.path` |
| **ESP-IDF v5.4.3** | Path from `IDF_PATH` env var; fallback default is Windows path |
| **`IDF_TARGET`** | Set to `esp32s3` automatically by the scripts; do not override |
| **`CMAKE_BUILD_PARALLEL_LEVEL`** | Optional; forwarded from `--jobs=N` |

---

## 輸出安裝程式目錄

After a successful build of a production variant, the installer directory contains everything needed to flash a device from scratch:

```
installer/ESP32S3_8048S050C_16MB_wifi_fluidnc/
├── bootloader_16MB.bin          ← factory bootloader (custom hooks)
├── partitions_16MB.bin          ← partition table
├── factory_16MB.bin             ← factory recovery / test app
├── ESP32S3_8048S050C_16MB_wifi_fluidnc.bin   ← main firmware
├── ui_resources_16mb_wifi_fluidnc.bin         ← UI assets partition
├── ui_resources_kit/            ← standalone customisation kit
│   ├── README.md
│   ├── build_ui_resources_from_manifest.py
│   ├── ui_resources_manifest_*.json
│   └── sources/                 (PNG images, font files)
├── flash_map.json               ← address map for flash_mgr
└── installer_history.log        ← timestamped build audit trail
```

### `installer_history.log` format

```
[2026-08-19 14:23:05] factory artifacts from .../Factory/installer/ESP3D-FACTORY_16MB
  FACTORY  bootloader_16MB.bin
  FACTORY  partitions_16MB.bin
  FACTORY  factory_16MB.bin

[2026-08-19 14:25:41] firmware build: 16mb_wifi_fluidnc
  FIRMWARE ESP32S3_8048S050C_16MB_wifi_fluidnc.bin
  FIRMWARE ui_resources_16mb_wifi_fluidnc.bin
```

---

## 與其他開發版建置腳本的關係

All board build script modules follow the identical three-file pattern. The ESP32S3-8048S050C scripts are most similar to those of its sibling RGB-panel boards:

| Module | Display | Resolution | Key difference |
|---|---|---|---|
| [esp32s3_8048s043c_build_scripts.md](esp32s3_8048s043c_build_scripts.md) | 4.3" RGB | 800×480 | Smaller display, otherwise identical pipeline |
| [esp32s3_8048s070c_build_scripts.md](esp32s3_8048s070c_build_scripts.md) | 7" RGB | 800×480 | Larger display, identical pipeline |
| [esp32s3_8048_touch_lcd_7_build_scripts.md](esp32s3_8048_touch_lcd_7_build_scripts.md) | 7" RGB | 800×480 | Alternative 7" panel vendor |
| [pibot_pendant_v1_0_build_scripts.md](pibot_pendant_v1_0_build_scripts.md) | 2.8" SPI | 320×240 | SPI display, ILI9341, additional Factory tools |

All of these modules call the same shared tooling in [tools_build_scripts.md](tools_build_scripts.md) (`generate_resources.py`, `package_user_resources_kit.py`) and the same `flash_mgr.py`.

---

## Usage

### 建置單一變體

```bash
# From the board's build_scripts directory
cd boards/esp32s3_8048s050c/build_scripts

# Production variants
python build_one.py 16mb_wifi_fluidnc
python build_one.py 16mb_serial_fluidnc
python build_one.py 16mb_serial_grbl
python build_one.py 16mb_wifi_grblhal

# Factory recovery image
python build_one.py factory_16mb

# Clean artefacts for a variant (does not rebuild)
python build_one.py 16mb_wifi_fluidnc --clean

# Validate CMake configuration only (no compile)
python build_one.py 16mb_wifi_fluidnc --check

# Force full rebuild from scratch
python build_one.py 16mb_wifi_fluidnc --clean && python build_one.py 16mb_wifi_fluidnc
```

### 建置所有變體（透過建置管理員）

`tools/build_scripts/build_mgr.py` 指令碼（請見 [tools_build_scripts.md](tools_build_scripts.md)）會統籌多塊電路板、多變體的建置，並為每個項目呼叫 `build_one.py`。它會轉接 `--jobs=N` 以進行平行編譯。

### 覆寫 IDF 路徑

```bash
# Linux / macOS
export IDF_PATH=/home/user/esp/v5.4.3/esp-idf
python build_one.py 16mb_wifi_fluidnc

# Windows (PowerShell)
$env:IDF_PATH = "C:\Users\user\esp\v5.4.3\esp-idf"
python build_one.py 16mb_wifi_fluidnc
```

---

## 新增變體

1. 開啟 `variants.py`。
2. 以所需的旗標呼叫 `make_variant_args(...)`，並在 `VARIANTS` 中新增一個項目：

```python
"16mb_bt_ble_grblhal": {
    "name": "16mb_bt_ble_grblhal",
    "cmake": make_variant_args(
        "ESP32S3_8048S050C=ON",
        "MEMORY_16_MB=ON",
        "TARGET_FW_GRBLHAL=ON",
        "SERIAL_SERVICE=ON",
        "BT_SERVICE=ON",
        "BT_BLE_SERVICE=ON",
        "TFT_UI_SERVICE=ON",
        "TFT_TOUCH_SERVICE=ON",
        "UPDATE_SERVICE=ON",
    ),
    "cwd": REPO_ROOT,
    "build_dir": os.path.join(BUILD_BASE, "esp32s3_8048s050c_16mb_bt_ble_grblhal"),
},
```

3. 確認 `common.py` 中的 `resource_variant_string()` 能識別新的變體鍵值 — 如有需要，請在那裡新增傳輸層對應。
4. 在啟用服務組合之前，請先以 `cmake/sanity_check.cmake` 檢查建置限制相容性（例如 BT 與 WiFi 無法共存；`SOCKET_CLIENT_SERVICE` 會排除 `WEBUI_SERVER`）。請見 [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md)。

---

## 相關文件

- **BSP 層**：[esp32s3_8048s050c_bsp.md](esp32s3_8048s050c_bsp.md) — `board_init()`、LVGL flush、觸控驅動程式、vsync、SD 存取防護
- **Factory 應用程式**：[esp32s3_8048s050c_factory.md](esp32s3_8048s050c_factory.md) — bootloader 掛鉤、OTA 復原、SD 更新功能表
- **共用工具**：[tools_build_scripts.md](tools_build_scripts.md) — `generate_resources.py`、`build_mgr.py`、`package_user_resources_kit.py`
- **UI 資源**：[ui_resources_development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) — 分割區格式、特定板子覆寫、SD 卡更新
- **功能矩陣**：[feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) — WiFi/CNC 使用模型、服務排除
- **記憶體限制**：[esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) — 各種傳輸層設定的堆積預算
- **顯示架構**：[display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) — RGB 並列面板、ST7262 特有事項
