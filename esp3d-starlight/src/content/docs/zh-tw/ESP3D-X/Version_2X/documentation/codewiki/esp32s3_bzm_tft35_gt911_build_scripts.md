---
title: "esp32s3_bzm_tft35_gt911_build_scripts"
---

# esp32s3_bzm_tft35_gt911_build_scripts

## 簡介

`esp32s3_bzm_tft35_gt911_build_scripts` 模組包含針對 **ESP32-S3 BZM TFT35 GT911** 硬體目標的板級專屬 Python 建置自動化程式——這是一塊 ESP32-S3 主機板,配備 480×320 的 ST7796 SPI 顯示器與 GT911 電容式觸控控制器。

這些指令碼位於 `boards/esp32s3_bzm_tft35_gt911/build_scripts/`,是為本主機板編譯、封裝與安裝任何韌體變體的唯一權威進入點。它們統籌完整的流程:UI 資源產生、透過 `idf.py` 進行 ESP-IDF cmake 建置、出廠產物管理、安裝程式封裝,以及燒錄對照表(flash-map)產生。

本模組是 BSP 層中反覆出現的板級專屬建置模式的其中一個實例;其同級模組採用完全相同的三檔案結構。當這些主機板在硬體上有所不同時(顯示器驅動程式、觸控控制器、解析度、記憶體),其差異完全隔離在 `variants.py` 以及主機板的 `CMakeLists.txt` / `sdkconfig` 檔案之中——`common.py` 內的流程邏輯則依慣例共用。

---

## 架構

### 模組結構

```
boards/esp32s3_bzm_tft35_gt911/
└── build_scripts/
    ├── build_one.py      # CLI entry point — builds or checks a single named variant
    ├── common.py         # Build pipeline engine and helper utilities
    └── variants.py       # Variant matrix (cmake flags + paths for every build config)
```

### 元件之間的關係

```mermaid
graph TD
    A[build_one.py\n::main] -->|查詢變體設定| B[variants.py\n::make_variant_args]
    A -->|委派給| C[common.py\n::build_variant]
    A -->|委派給| D[common.py\n::check_variant]

    B --> E[VARIANTS 字典\n8mb_wifi_fluidnc\n8mb_serial_fluidnc\n8mb_serial_grbl\n8mb_wifi_grblhal]
    B --> F[FACTORY_VARIANTS 字典\nfactory_8mb]

    C --> G[generate_resources.py\ntools/build_scripts/]
    C --> H[idf.py build\nESP-IDF v5.4.3]
    C --> I[出廠產物\nbootloader + partitions]
    C --> J[package_user_resources_kit.py\ntools/build_scripts/]
    C --> K[flash_mgr.py\ntools/flash_scripts/]

    D --> H
```

### 在更大系統中的位置

```mermaid
graph LR
    subgraph Board_BSP["boards/esp32s3_bzm_tft35_gt911/"]
        BS[build_scripts/\nbuild_one.py\ncommon.py\nvariants.py]
        BSP[components/bsp/\nboard_init.c]
        FAC[Factory/\nFactory 應用程式 + 開機程式]
    end

    subgraph Tools["tools/build_scripts/"]
        GR[generate_resources.py]
        PK[package_user_resources_kit.py]
        FM[flash_mgr.py]
    end

    subgraph Output["installer/<variant>/"]
        BIN[韌體 .bin]
        BOOT[bootloader_8MB.bin]
        PART[partitions_8MB.bin]
        UI[ui_resources_*.bin]
        KIT[ui_resources_kit/]
        MAP[variant.json]
    end

    BS -->|呼叫| GR
    BS -->|呼叫 idf.py| BSP
    BS -->|複製自| FAC
    BS -->|呼叫| PK
    BS -->|呼叫| FM
    BS -->|產生| Output
```

> 若要了解此建置所套用的執行期 BSP 層，請參閱 [esp32s3_bzm_tft35_gt911_bsp.md](esp32s3_bzm_tft35_gt911_bsp.md)。  
> 若要了解其產物在此處被取用的工廠應用程式，請參閱 [esp32s3_bzm_tft35_gt911_factory_app.md](esp32s3_bzm_tft35_gt911_factory_app.md)。  
> 若要了解這些腳本所呼叫的共用資源產生工具鏈，請參閱 [tools_build_scripts.md](tools_build_scripts.md)。

---

## 元件參考

### `variants.py` — 變體矩陣

#### `make_variant_args(*on_flags)`

這是變體系統的基礎。它會透過以下方式產生完整的 cmake `-D` 參數清單：

1. 從 `DEFAULT_OFF_CMAKE_ARGS` 起頭 —— 每個已知的 cmake 選項（開發板選擇、記憶體、PSRAM、傳輸協定、韌體目標、功能）都明確設為 `OFF`。
2. 再以每個 `on_flags` 參數格式化為 `-D <flag>`（已包含 `=ON`）的方式延伸該清單。

**為什麼要先全部設為 OFF？**  
ESP-IDF 的 cmake 會在多次建置之間快取數值。若未明確將每個選項歸零，前一個變體留下的過期快取可能會在新建置中無聲地啟用某些功能。全部設為 OFF 的基底可防止變體之間的相互污染。

```python
# Example: produce cmake args for the 8mb_wifi_fluidnc variant
make_variant_args(
    "ESP32S3_BZM_TFT35_GT911=ON",
    "MEMORY_8_MB=ON",
    "TARGET_FW_FLUIDNC=ON",
    "SERIAL_SERVICE=ON",
    "WIFI_SERVICE=ON",
    "TFT_UI_SERVICE=ON",
    "TFT_TOUCH_SERVICE=ON",
    "MDNS_SERVICE=ON",
    "SOCKET_CLIENT_SERVICE=ON",
    "UPDATE_SERVICE=ON",
    "LUA_INTERPRETER_SERVICE=ON",
)
# → [..., "-D", "ESP32S3_BZM_TFT35_GT911=OFF", ..., "-D", "ESP32S3_BZM_TFT35_GT911=ON", ...]
```

#### 變體登錄表

所有變體皆以 Python dict 定義於 `VARIANTS` 與 `FACTORY_VARIANTS` 中。每個項目包含：

| 鍵 | 說明 |
|-----|-------------|
| `name` | 標準識別字串 |
| `cmake` | 由 `make_variant_args` 產生的 `-D` 參數清單 |
| `cwd` | `idf.py` 的工作目錄（韌體為 `REPO_ROOT`，出廠設定為 `FACTORY_DIR`） |
| `build_dir` | cmake 建置目錄的絕對路徑 |

**韌體變體（`VARIANTS`）**

| 變體名稱 | 記憶體 | 傳輸方式 | 韌體 | 特色功能 |
|---|---|---|---|---|
| `8mb_wifi_fluidnc` | 8 MB | WiFi（socket 用戶端） | FluidNC | mDNS、LUA、TFT 使用者介面、觸控 |
| `8mb_serial_fluidnc` | 8 MB | UART 序列埠 | FluidNC | TFT 使用者介面、觸控 |
| `8mb_serial_grbl` | 8 MB | UART 序列埠 | GRBL | TFT 使用者介面、觸控 |
| `8mb_wifi_grblhal` | 8 MB | WiFi（socket 用戶端） | grblHAL | mDNS、TFT 使用者介面、觸控 |

**出廠變體（`FACTORY_VARIANTS`）**

| 變體名稱 | 記憶體 | 用途 |
|---|---|---|
| `factory_8mb` | 8 MB | 初始燒錄：自訂 bootloader + 分割區表 + 出廠應用程式 |

> **注意**：出廠變體會設定 `cwd = FACTORY_DIR`（`Factory/` 子目錄），並與主韌體分開建置。它們會產出所有一般變體所依賴的 bootloader 與分割區二進位檔。

#### 主機板專屬常數

| 常數 | 值 | 用途 |
|---|---|---|
| `RESOLUTION` | `"res_480_320"` | 傳遞給 `generate_resources.py`，以便為 480×320 ST7796 顯示器選取正確的圖示／字型尺寸 |
| `EXPECTED_IDF_TARGET` | `"esp32s3"` | 強制寫入建置環境，避免 VSCode 或 shell 設定造成 IDF target 不符 |

---

### `common.py` — 建置流程引擎

#### `build_variant(config)`

主要的建置函式。針對給定的變體設定 dict 執行完整的建置流程。

```mermaid
flowchart TD
    Start([已呼叫 build_variant]) --> Clean{--clean 旗標？}
    Clean -->|是| Wipe[wipe build_dir\nwipe installer_dir\nreturn 0]
    Clean -->|否| Prep[prepare_build_dir\ntag dir with .idf_target]

    Prep --> GenRes[generate_resources\nui_resources partition .bin\nesp3d_ui_offsets.h]
    GenRes --> ResFail{失敗？}
    ResFail -->|是| Fail([失敗])
    ResFail -->|否| CMake[run_cmake_build\nidf.py -B build_dir build]

    CMake --> CMakeFail{失敗？}
    CMakeFail -->|是| Fail
    CMakeFail -->|否| Size[_show_size_report\nidf.py size]

    Size --> IsMain{cwd == REPO_ROOT?\nfirmware variant}
    IsMain -->|否 - 出廠變體| Done([OK])
    IsMain -->|是| CopyFac[copy_factory_artifacts\nbootloader + partitions]
    CopyFac --> FacFail{失敗？}
    FacFail -->|是| Fail
    FacFail -->|否| CopyUI[_copy_ui_resources_bin\nui_resources_*.bin]
    CopyUI --> Kit[_package_user_resources_kit\nui_resources_kit/]
    Kit --> Log[_log_firmware_artifacts\ninstaller_history.log]
    Log --> Map[generate_flash_map\nvariant.json]
    Map --> Done
```

**關鍵行為**：

- `--clean` 會跳過整個建置程序，只移除產物——清理完成後立即回傳 `0`。
- 對於出廠（factory）variant（`cwd != REPO_ROOT`），只會執行到 `_show_size_report` 為止的步驟。產物封裝步驟會被跳過。
- 若 `copy_factory_artifacts` 發現缺少出廠二進位檔，它會在繼續之前**自動觸發一次出廠建置**。這可確保 bootloader 與分割區表一律可用。

#### `check_variant(config)`

一種輕量的檢查模式，會執行 `idf.py reconfigure`（只做 cmake 設定）而不進行編譯。在 `build_one.py` 中搭配 `--check` 旗標使用。適合在不必付出完整建置成本的情況下，驗證 cmake 旗標與 sdkconfig。

#### 資源產生輔助函式

| 函式 | 用途 |
|---|---|
| `resource_variant_string(cmake_args)` | 將 cmake 旗標轉換為 `generate_resources.py` 的 variant 字串（例如 `8mb_wifi_fluidnc`）。對於沒有 UI 資源分割區的出廠 variant 會回傳 `None`。 |
| `generate_resources(cmake_args, build_dir)` | 以正確的 `--variant`、`--resolution`、`--partition-csv` 與 `--out` 參數呼叫 `tools/build_scripts/generate_resources.py`。若 board 根目錄下存在 `resources/` 目錄，則選擇性地傳入 `--board-resources`。 |

#### 建置目錄管理

| 函式 | 用途 |
|---|---|
| `prepare_build_dir(build_dir)` | 確保 `build_dir` 存在，並寫入 `.idf_target` 標記檔。會先呼叫 `_ensure_clean_build_dir`，若快取的 target 與 `esp32s3` 不符就清空該目錄。 |
| `_ensure_clean_build_dir(build_dir)` | 從既有的建置目錄讀取 `.idf_target`。若其值與 `EXPECTED_IDF_TARGET` 不符，就會用 `shutil.rmtree` 移除該目錄，以避免跨 target 的汙損。 |

#### 出廠產物管理

| 函式 | 用途 |
|---|---|
| `copy_factory_artifacts(cmake_args)` | 將 bootloader 與分割區二進位檔從 `Factory/installer/ESP3D-FACTORY_8MB/` 複製到 `installer/<variant>/`。會跳過 `size_report.txt`，以免覆掉韌體 variant 自己的報告。 |
| `_factory_artifacts_complete(source_dir)` | 只有在 `source_dir` 存在且至少包含一個 `bootloader_*.bin` 檔案時才回傳 `True`。空目錄（已執行 cmake 設定但從未建置）與目錄不存在視為相同。 |
| `_build_missing_factory(source_dir)` | 找出安裝程式輸出與 `source_dir` 相符的出廠 variant，並對其呼叫 `build_variant`。用於自動重建出廠版本。 |

#### 安裝程式封裝

| 函式 | 用途 |
|---|---|
| `_copy_ui_resources_bin(build_dir, installer_dir)` | 將建置目錄中任何 `ui_resources_*.bin` 檔案複製到安裝程式目錄。 |
| `_package_user_resources_kit(cmake_args, build_dir, installer_dir)` | 呼叫 `tools/build_scripts/package_user_resources_kit.py` 來組出獨立的 `ui_resources_kit/` 目錄——一個自我包含的套件，終端使用者可用它自訂圖示、字型與主題色彩，而無需完整 checkout 整個 repo。需要由 `generate_resources.py` 所產生的 manifest JSON。 |
| `generate_flash_map(config)` | 呼叫 `tools/flash_scripts/flash_mgr.py --generate` 來產生該 variant 的 flash map JSON，web installer 與燒錄工具會用它來確切知道要在哪個位址燒錄什麼。 |
| `_log_firmware_artifacts(...)` | 將一個含時間戳記的區段附加到 `installer_history.log`，把每個檔案分類為 `FACTORY` 或 `FIRMWARE`，供稽核用途。 |

#### cmake 命名工具

| 函式 | 用途 |
|---|---|
| `build_config_name(cmake_args)` | 從 cmake 旗標推導出可讀的 variant 輸出目錄名稱（例如 `ESP32S3_BZM_TFT35_GT911_8MB_wifi_fluidnc`）。同時用於 `installer/<subdir>` 與記錄條目。 |
| `installer_dir_for(config)` | 傳回任何 variant 設定對應的安裝程式輸出絕對路徑。一般 variant 對應到 `REPO_ROOT/installer/<build_config_name>`。出廠 variant 對應到 `Factory/installer/ESP3D-FACTORY_8MB`。 |
| `parse_cmake_flags(cmake_args)` | 將 cmake 的 `-D` 參數清單解析為 `{name: value}` 字典。會處理 `-D NAME=VALUE`（兩個 token）與 `-DNAME=VALUE`（單一 token）兩種形式。 |

#### 環境與 IDF 管理

| 函式 | 用途 |
|---|---|
| `ensure_idf_py()` | 確認 `idf.py` 存在於 `IDF_PATH/tools/idf.py`。若找不到則印出清楚的錯誤並結束。`IDF_PATH` 自環境變數讀取（預設為 `C:\Users\luc\esp\v5.4.3\esp-idf`）。 |
| `run_cmake_build(cmake_args, cwd, build_dir)` | 組出並執行 `python idf.py -B <build_dir> <cmake_args> [-D PROD_BUILD=ON] build`。在子程序環境中強制設定 `IDF_TARGET=esp32s3`。若有提供 `--jobs=N`，則傳入 `CMAKE_BUILD_PARALLEL_LEVEL`。 |
| `run_cmake_check(cmake_args, cwd, build_dir)` | 與 `run_cmake_build` 相同，但執行的是 `reconfigure` 而非 `build`。 |
| `_get_jobs_env_value()` | 掃描 `sys.argv`，尋找由 `build_mgr.py` 轉傳過來的 `--jobs=N` 參數。該值會透過 `CMAKE_BUILD_PARALLEL_LEVEL` 傳遞，因為 `idf.py` 不接受 `-j` 這個 CLI 旗標。 |

---

### `build_one.py` — CLI 進入點

#### `main()`

針對單一具名變體（variant）的獨立命令列介面。

**用法**：
```bash
python build_one.py <variant_name> [--clean] [--check]
```

**行為**：
1. 解析 `sys.argv`，以取出變體名稱與選項旗標。
2. 將 `FACTORY_VARIANTS` 與 `VARIANTS` 合併為單一的查詢字典。
3. 若未指定名稱，則印出可用變體清單，並以結束代碼 1 離開。
4. 若名稱未知，則印出錯誤訊息，並以結束代碼 1 離開。
5. `--check`：呼叫 `check_variant()`（僅重新設定 cmake）。
6. 預設：呼叫 `build_variant()`（完整建置流程）。

**範例**：
```bash
# Full build
python build_one.py 8mb_wifi_fluidnc

# Build with clean
python build_one.py 8mb_serial_grbl --clean

# CMake check only (no compilation)
python build_one.py 8mb_wifi_grblhal --check

# Build factory app
python build_one.py factory_8mb
```

> `build_one.py` 通常是由 `build_mgr.py` 呼叫（請參見 [tools_build_scripts.md](tools_build_scripts.md)），用以建置完整的變體矩陣，但也可以手動執行，用於單一變體的開發週期。

---

## 資料流程

### 完整韌體建置流程

```mermaid
sequenceDiagram
    participant Dev as 開發者
    participant B1 as build_one.py
    participant CM as common.py
    participant GR as generate_resources.py
    participant IDF as idf.py (ESP-IDF)
    participant FS as 檔案系統

    Dev->>B1: python build_one.py 8mb_wifi_fluidnc
    B1->>CM: build_variant(config)

    CM->>FS: prepare_build_dir()\n寫入 .idf_target 標記

    CM->>GR: generate_resources(cmake_args, build_dir)\n--variant 8mb_wifi_fluidnc\n--resolution res_480_320\n--partition-csv partitions_8mb.csv
    GR-->>FS: ui_resources_8mb_wifi_fluidnc.bin\nesp3d_ui_offsets.h\nui_resources_manifest_*.json

    CM->>IDF: idf.py -B build_dir cmake_args build\n環境:IDF_TARGET=esp32s3
    IDF-->>FS: firmware.bin、firmware.elf、map

    CM->>IDF: idf.py -B build_dir size
    IDF-->>Dev: 大小報告（stdout）

    CM->>FS: copy_factory_artifacts()\n將 Factory/installer/ESP3D-FACTORY_8MB/ 複製到 installer/<variant>/
    CM->>FS: _copy_ui_resources_bin()\n將 build_dir/*.bin 複製到 installer/<variant>/
    CM->>FS: _package_user_resources_kit()\ninstaller/<variant>/ui_resources_kit/
    CM->>FS: _log_firmware_artifacts()\ninstaller/<variant>/installer_history.log
    CM->>FS: generate_flash_map()\ninstaller/<variant>/<variant>.json

    CM-->>B1: return 0
    B1-->>Dev: OK
```

### 工廠自動建置相依性

```mermaid
flowchart TD
    FW[建置韌體變體\ne.g. 8mb_wifi_fluidnc] --> Check{出廠產物\n是否存在於\nFactory/installer/ESP3D-FACTORY_8MB/？}
    Check -->|是 - 找到 bootloader_8MB.bin| Copy[複製到 installer/<variant>/]
    Check -->|否或目錄為空| AutoBuild[_build_missing_factory\n先建置 factory_8mb]
    AutoBuild --> Check2{建置成功？}
    Check2 -->|是| Copy
    Check2 -->|否| Fail[失敗：出廠產物無法使用]
    Copy --> Continue[繼續韌體管線]
```

### 資源變體字串對應

```mermaid
flowchart LR
    CMake["cmake 旗標\nMEMORY_8_MB=ON\nWIFI_SERVICE=ON\nTARGET_FW_FLUIDNC=ON"] --> RVS["resource_variant_string()\n'8mb_wifi_fluidnc'"]
    RVS --> GR["generate_resources.py\n--variant 8mb_wifi_fluidnc\n--resolution res_480_320"]
    GR --> BIN["ui_resources_8mb_wifi_fluidnc.bin"]

    CMake2["cmake 旗標\nMEMORY_8_MB=ON\nWIFI_SERVICE=OFF\nTARGET_FW_GRBL=ON"] --> RVS2["resource_variant_string()\n'8mb_serial_grbl'"]
    RVS2 --> GR2["generate_resources.py\n--variant 8mb_serial_grbl"]
    GR2 --> BIN2["ui_resources_8mb_serial_grbl.bin"]

    CMake3["出廠變體\n無 WIFI/BT/FW 旗標"] --> RVS3["resource_variant_string()\nNone"]
    RVS3 --> Skip["generate_resources() 已跳過\n出廠時無 UI 分割區"]
```

---

## a14 建置變更

- 安裝程式目錄名稱來自 CMake（`cmake/build_config_name.cmake`，其會附加記錄層級 `_LOG_<LEVEL>`）：`installer_config_name(cmake_args, build_dir)` 會讀取 `<build_dir>/build_config_name.txt`，並在執行任何 configure 之前回退使用 `build_config_name()`；`copy_factory_artifacts(cmake_args, build_dir)` 也使用它。
- `build_config_name()`（不含記錄後綴）會以 `--build-name` 傳遞給 `generate_resources.py`，因此資源二進位檔能符合有無記錄的變體（建置尾端資料，參見 [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)）。
- 新增 `8mb_serial_marlin` 變體（Marlin 前置作業，`TARGET_FW_MARLIN=ON`）。
- `components/bsp/lv_conf.h` 已針對 LVGL 9.6 重新產生（參見 [Board_Support_Packages.md](Board_Support_Packages.md)）。

---

## 安裝程式輸出結構

成功建置 `8mb_wifi_fluidnc` 之後，`installer/` 目錄內含：

```
installer/
└── ESP32S3_BZM_TFT35_GT911_8MB_wifi_fluidnc/
    ├── bootloader_8MB.bin                     ← from Factory/installer/ESP3D-FACTORY_8MB/
    ├── partitions_8MB.bin                     ← from Factory/installer/ESP3D-FACTORY_8MB/
    ├── ota_data_initial_8MB.bin               ← from Factory/installer/ESP3D-FACTORY_8MB/
    ├── firmware.bin                           ← main application image
    ├── ui_resources_8mb_wifi_fluidnc.bin      ← UI partition
    ├── ESP32S3_BZM_TFT35_GT911_8MB_wifi_fluidnc.json  ← flash map
    ├── installer_history.log                  ← timestamped audit log
    └── ui_resources_kit/                      ← standalone customization bundle
        ├── build_ui_resources_from_manifest.py
        ├── ui_resources_manifest_*.json
        └── resources/                         ← default PNG/font sources
```

出廠應用程式是獨立建置的，並儲存於：

```
boards/esp32s3_bzm_tft35_gt911/Factory/installer/
└── ESP3D-FACTORY_8MB/
    ├── bootloader_8MB.bin
    ├── partitions_8MB.bin
    ├── ota_data_initial_8MB.bin
    └── factory.bin
```

---

## 變體功能矩陣

| 變體 | Flash | CNC 傳輸 | 韌體 | WiFi | mDNS | LUA | 更新 |
|---|---|---|---|---|---|---|---|
| `8mb_wifi_fluidnc` | 8 MB | Socket 用戶端（TCP） | FluidNC | ✓ | ✓ | ✓ | ✓ |
| `8mb_serial_fluidnc` | 8 MB | UART 序列 | FluidNC | ✗ | ✗ | ✗ | ✓ |
| `8mb_serial_grbl` | 8 MB | UART 序列 | GRBL | ✗ | ✗ | ✗ | ✓ |
| `8mb_wifi_grblhal` | 8 MB | Socket 用戶端（TCP） | grblHAL | ✓ | ✓ | ✗ | ✓ |
| `factory_8mb` | 8 MB | — | — | ✗ | ✗ | ✗ | ✗ |

所有韌體變體都包含：`TFT_UI_SERVICE`、`TFT_TOUCH_SERVICE` 與 `SERIAL_SERVICE`（即使是 WiFi 變體也保留序列埠，供除錯／備援使用）。

> ⚠️ 在此開發板上，WiFi 與 Bluetooth 互斥（沒有 PSRAM）。BZM TFT35 GT911 沒有定義任何 BT 變體——只有 WiFi 或序列。底層限制請參見 [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) 與 `cmake/sanity_check.cmake`。

---

## 開發者指南

### 先決條件

- 已安裝 ESP-IDF v5.4.3，並在環境中設定 `IDF_PATH`（或預設的 Windows 路徑 `C:\Users\luc\esp\v5.4.3\esp-idf` 必須有效）。
- Python 3.x，僅使用標準函式庫（這些腳本沒有第三方相依套件）。
- `boards/esp32s3_bzm_tft35_gt911/` 中存在該開發板專用的 sdkconfig 與 CMakeLists.txt。

### 建置單一變體

```bash
cd boards/esp32s3_bzm_tft35_gt911/build_scripts

# Standard build
python build_one.py 8mb_wifi_fluidnc

# Clean then build
python build_one.py 8mb_wifi_fluidnc --clean

# Validate cmake flags only (no compilation)
python build_one.py 8mb_wifi_fluidnc --check

# Build factory app first (required before any firmware variant)
python build_one.py factory_8mb
```

### 透過 build_mgr 建置

共用的 `tools/build_scripts/build_mgr.py` 可以驅動所有開發板變體。它會針對每個變體呼叫 `build_one.py`，並轉送 `--jobs=N` 以進行平行 cmake：

```bash
python tools/build_scripts/build_mgr.py --board esp32s3_bzm_tft35_gt911 --jobs=8
```

完整 `build_mgr.py` 文件請參閱 [tools_build_scripts.md](tools_build_scripts.md)。

### 新增變體

1. 開啟 `boards/esp32s3_bzm_tft35_gt911/build_scripts/variants.py`。
2. 使用 `make_variant_args()` 在 `VARIANTS` 中新增一筆項目：

```python
VARIANTS["8mb_bt_serial_fluidnc"] = {
    "name": "8mb_bt_serial_fluidnc",
    "cmake": make_variant_args(
        "ESP32S3_BZM_TFT35_GT911=ON",
        "MEMORY_8_MB=ON",
        "TARGET_FW_FLUIDNC=ON",
        "SERIAL_SERVICE=ON",
        "BT_SERVICE=ON",
        "BT_SERIAL_SERVICE=ON",
        "TFT_UI_SERVICE=ON",
        "TFT_TOUCH_SERVICE=ON",
        "UPDATE_SERVICE=ON",
    ),
    "cwd": REPO_ROOT,
    "build_dir": os.path.join(BUILD_BASE, "esp32s3_bzm_tft35_gt911_8mb_bt_serial_fluidnc"),
}
```

3. 確認該變體能解析為可識別的資源字串，請檢查 `resource_variant_string()`——傳輸方式必須是 `wifi`、`bt`、`bt_serial`、`bt_ble` 或 `serial` 其中之一。
4. 確認限制條件：此開發板（無 PSRAM）無法同時使用 BT 與 WiFi。請參見 `cmake/sanity_check.cmake`。

### 平行工作數

以 CLI 參數方式傳入 `--jobs=N`；`common.py` 會攔截它並設定 `CMAKE_BUILD_PARALLEL_LEVEL`：

```bash
python build_one.py 8mb_wifi_fluidnc --jobs=8
```

### 開發版與正式版建置

預設會將 `PROD_BUILD=ON` 傳遞給 cmake（會移除除錯符號等）。若要停用，請傳入 `--dev`：

```bash
python build_one.py 8mb_serial_grbl --dev
```

### 開發板專屬的 UI 覆寫

將自訂圖示 PNG、字型或主題色彩檔案放在 `boards/esp32s3_bzm_tft35_gt911/resources/`。建置腳本會自動偵測此目錄，並將 `--board-resources` 傳遞給 `generate_resources.py`，只針對此開發板覆寫共用的預設值。

完整工作流程請參見 [development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md)（ui_resources）與 [ui_resources_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md)。

---

## 與兄弟開發板的關係

BSP 層中的所有開發板都共用相同的三檔案建置腳本模式。`esp32s3_bzm_tft35_gt911` 的腳本與兄弟開發板在結構上完全相同——開發板專屬的差異如下：

| 面向 | esp32s3_bzm_tft35_gt911 | 範例：esp32s3_8048s070c |
|---|---|---|
| `RESOLUTION` 常數 | `res_480_320` | `res_800_480` |
| 開發板 cmake 旗標 | `ESP32S3_BZM_TFT35_GT911=ON` | `ESP32S3_8048S070C=ON` |
| 顯示驅動程式 | ST7796 SPI | ST7262 RGB 並行 |
| 觸控控制器 | GT911（I2C 電容式） | GT911（I2C 電容式） |
| 已定義的變體 | 4 個韌體 + 1 個出廠 | 不同的變體組合 |

關於兄弟開發板的文件，請參見各自對應的 `*_build_scripts.md` 檔案（例如 [esp32s3_8048s070c_build_scripts.md](esp32s3_8048s070c_build_scripts.md)）。
