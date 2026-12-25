---
title: "esp32s3_8048s070c 建置腳本"
---

# esp32s3_8048s070c 建置腳本

**ESP32S3-8048S070C** 開發板的建置自動化 —— 這是一塊採用 ESP32-S3 模組、配備 800 × 480 RGB 並行介面螢幕與電容式觸控的開發板。`boards/esp32s3_8048s070c/build_scripts/` 中的三個腳本構成一套獨立自主的迷你建置系統，負責協調 ESP-IDF 編譯、UI 資源分割區產生、出廠產物暫存，以及此開發板所有韌體變體的安裝程式封裝。

---

## 模組結構

```
boards/esp32s3_8048s070c/
├── build_scripts/
│   ├── build_one.py    ← CLI entry point: build or check a single named variant
│   ├── common.py       ← Build orchestration helpers (variant-agnostic logic)
│   └── variants.py     ← Variant registry: CMake flag sets + directory layout
├── board_config.cmake  ← Board-level CMake config (RESOLUTION_SCREEN, …)
├── partitions_16mb.csv ← Flash partition table (used by generate_resources.py)
├── flash_params.json   ← Flash parameters for flash_mgr.py
├── components/bsp/     ← Board Support Package (see esp32s3_8048s070c_bsp.md)
└── Factory/            ← Factory application project (see esp32s3_8048s070c_factory_app.md)
```

---

## 架構

```mermaid
graph TD
    subgraph "esp32s3_8048s070c_build_scripts"
        B1["build_one.py<br/><i>CLI 進入點</i>"]
        CM["common.py<br/><i>build_variant / check_variant</i>"]
        VR["variants.py<br/><i>VARIANTS + FACTORY_VARIANTS</i>"]
    end

    subgraph "共用工具（tools/build_scripts/）"
        GR["generate_resources.py<br/><i>UI 分割區二進位檔 + 標頭檔</i>"]
        PK["package_user_resources_kit.py<br/><i>獨立的 SD 卡更新套件</i>"]
        FM["flash_mgr.py<br/><i>Flash 對應表 JSON</i>"]
        BM["build_mgr.py<br/><i>多開發板批次執行器</i>"]
    end

    subgraph "ESP-IDF"
        IDF["idf.py build / reconfigure"]
    end

    subgraph "輸出（installer/<variant>/）"
        OUT1["*.bin 韌體產物"]
        OUT2["bootloader_16MB.bin<br/>partitions_16MB.bin<br/>（來自 Factory 建置）"]
        OUT3["ui_resources_16MB_*.bin"]
        OUT4["ui_resources_kit/"]
        OUT5["flash_map.json"]
        OUT6["installer_history.log"]
    end

    B1 -->|匯入| VR
    B1 -->|呼叫| CM
    BM -->|委派給| B1
    CM -->|讀取| VR
    CM -->|叫用| GR
    CM -->|叫用| IDF
    CM -->|複製| OUT2
    CM -->|叫用| PK
    CM -->|叫用| FM
    GR --> OUT3
    PK --> OUT4
    FM --> OUT5
    IDF --> OUT1
    CM --> OUT6
```

---

## 元件職責

### `build_one.py` — CLI 進入點

單一變體進入點，開發者可直接使用，[`build_mgr.py`](tools_build_scripts.md) 在針對此特定開發板時也會使用。

```
python build_one.py <variant_name> [--clean] [--check]
```

| 旗標 | 行為 |
|---|---|
| *(無)* | 完整建置指定的變體 |
| `--clean` | 清除建置目錄與安裝程式目錄；**不**重新建置 |
| `--check` | 僅執行 CMake `reconfigure` — 不進行編譯 |

此指令碼會將 `variants.py` 中的 `FACTORY_VARIANTS` 與 `VARIANTS` 合併為單一查詢表格，讓工廠變體與韌體變體共用相同的 CLI 介面。

**結束代碼：** `0` = 成功，`1` = 錯誤 — 適用於 CI 流程與 `build_mgr.py` 的錯誤彙整。

---

### `variants.py` — 變體註冊表

定義此開發板的所有建置設定。會匯出兩個字典：

| 字典 | 用途 |
|---|---|
| `VARIANTS` | 可發布的韌體映像檔 |
| `FACTORY_VARIANTS` | 復原／出廠重設映像檔（不同的 `cwd`） |

#### `make_variant_args(*on_flags)` — 旗標規範

建置系統所知的所有 CMake 選項都列在 `ROOT_CMAKE_OPTIONS` 中，並會先**強制設為 `OFF`**。只有明確傳遞給 `make_variant_args` 的旗標才會被設為 `ON`。這樣可避免先前 CMakeCache 的殘留數值洩漏到其他變體的建置目錄。

```python
DEFAULT_OFF_CMAKE_ARGS = ["-D", "OPTION_A=OFF", "-D", "OPTION_B=OFF", ...]

def make_variant_args(*on_flags):
    args = DEFAULT_OFF_CMAKE_ARGS.copy()
    for flag in on_flags:
        args.extend(["-D", flag])   # e.g. "WIFI_SERVICE=ON"
    return args
```

#### 已定義的變體

| 變體鍵值 | 記憶體 | 傳輸方式 | 韌體 | 額外服務 |
|---|---|---|---|---|
| `16mb_wifi_fluidnc` | 16 MB | WiFi + 序列埠 | FluidNC | mDNS, Socket Client, Update, Lua |
| `16mb_serial_fluidnc` | 16 MB | 僅序列埠 | FluidNC | Update |
| `16mb_serial_grbl` | 16 MB | 僅序列埠 | GRBL | Update |
| `16mb_wifi_grblhal` | 16 MB | WiFi + 序列埠 | GrblHAL | mDNS, Socket Client, Update, Lua |
| `factory_16mb` *（出廠）* | 16 MB | — | Factory 應用程式 | — |

> **WiFi + Socket Client 限制：** 對這個開發板而言，`SOCKET_CLIENT_SERVICE=ON` 才是正確的 WiFi CNC 傳輸方式。  
> 當 `SOCKET_CLIENT_SERVICE` 為 ON 時，建置系統（`cmake/sanity_check.cmake`）會禁止 `WEBUI_SERVER`、`SSDP_SERVICE`、`WS_SERVER_SERVICE` 與 `WS_CLIENT_SERVICE`。  
> 詳細資訊請見 [`connection_management.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) 與功能資源矩陣。

#### 目錄結構

```
build/
└── esp32s3_8048s070c_<variant>/          ← build_dir (idf.py -B target)

installer/
└── ESP32S3_8048S070C_16MB_<radio>_<fw>/  ← firmware installer dir
    └── (under Factory/ for factory variants)
        ESP3D-FACTORY_16MB/
```

輔助函式 `build_config_name(cmake_args)` 會依據 CMake 旗標，以確定性的方式推導出 installer 目錄名稱，確保每次建置都保持一致。

---

### `common.py` — 建置協調器

所有非變體專屬的建置邏輯都放在這裡。`build_one.py` 會呼叫的兩個公開函式為：

#### `build_variant(config)` — 完整建置流程

```mermaid
flowchart TD
    A([呼叫 build_variant]) --> B{--clean 旗標？}
    B -- 是 --> C[clean_build_dir<br/>build_dir + installer_dir]
    C --> Z([return 0])
    B -- 否 --> D[prepare_build_dir<br/>建立 + 標記為 esp32s3]
    D --> E[generate_resources<br/>ui_resources 二進位檔 + 標頭檔]
    E --> F{資源是否正常？}
    F -- 否 --> FAIL1([FAILED: ui_resources])
    F -- 是 --> G["idf.py build<br/>-B build_dir -D 旗標"]
    G --> H{建置是否成功？}
    H -- 否 --> FAIL2([FAILED: cmake/ninja])
    H -- 是 --> I[idf.py size 報告]
    I --> J{cwd == REPO_ROOT？<br/>即韌體變體}
    J -- 否 --> OK([OK: factory build done])
    J -- 是 --> K[copy_factory_artifacts<br/>從 Factory/installer/ 複製 bootloader + partitions]
    K --> L{產物是否完整？}
    L -- 否 --> FAIL3([FAILED: factory artifacts])
    L -- 是 --> M[_copy_ui_resources_bin<br/>將 ui_resources_*.bin 複製到 installer/]
    M --> N[_package_user_resources_kit<br/>將 manifest 輸出到 installer/ui_resources_kit/]
    N --> O[_log_firmware_artifacts<br/>installer_history.log]
    O --> P[generate_flash_map<br/>flash_map.json]
    P --> OK2([OK: firmware build done])
```

#### `check_variant(config)` — 僅供 CMake 驗證

執行 `idf.py reconfigure`（CMake 設定步驟，不會進行編譯）。供 `build_mgr.py --check_*` 指令與 `build_one.py --check` 使用，可在 CI 中於不進行完整編譯的情況下偵測 CMake 錯誤。

---

## 主要輔助函式

| 函式 | 檔案 | 用途 |
|---|---|---|
| `make_variant_args(*on_flags)` | variants.py | 以安全的全 OFF 基準建立 CMake 旗標清單 |
| `build_config_name(cmake_args)` | common.py | 依旗標推導出具決定性的安裝程式目錄名稱 |
| `resource_variant_string(cmake_args)` | common.py | 將 CMake 旗標對應為 `generate_resources.py --variant` 字串（例如 `16mb_wifi_fluidnc`） |
| `installer_dir_for(config)` | common.py | 計算任何變體的安裝程式輸出路徑 |
| `generate_resources(cmake_args, build_dir)` | common.py | 叫用 `generate_resources.py` 產出 UI 分割區二進位檔 |
| `copy_factory_artifacts(cmake_args)` | common.py | 將 bootloader／分割區從 `Factory/installer/` 暫存到韌體安裝程式目錄；若產物缺失或不完整，則自動重新建置 factory 變體 |
| `prepare_build_dir(build_dir)` | common.py | 建立建置目錄並寫入 `.idf_target` 標記；若標記顯示不同目標則清空該目錄（避免跨目標的 CMakeCache 損毀） |
| `run_cmake_build(cmake_args, cwd, build_dir)` | common.py | 執行 `idf.py build`；透過 `CMAKE_BUILD_PARALLEL_LEVEL` 套用 `--jobs=N` |
| `run_cmake_check(cmake_args, cwd, build_dir)` | common.py | 僅執行 `idf.py reconfigure`（不進行建置） |
| `_package_user_resources_kit(...)` | common.py | 在 `installer/<variant>/ui_resources_kit/` 下組裝供 SD 卡使用的獨立完整 UI 資源包 |
| `generate_flash_map(config)` | common.py | 呼叫 `flash_mgr.py --generate` 以寫入 `flash_map.json` |
| `_log_firmware_artifacts(...)` | common.py | 將含時間戳記的記錄附加至 `installer_history.log` |
| `_factory_artifacts_complete(source_dir)` | common.py | 檢查 `Factory/installer/` 是否至少包含一個 `bootloader_*.bin`（空目錄＝不完整） |

---

## 建置流程 — 資料流

```mermaid
flowchart LR
    subgraph 輸入
        CSV["partitions_16mb.csv"]
        RES["resources/res_800_480/"]
        SRC["main/ + components/"]
        FC["Factory/installer/\nESP3D-FACTORY_16MB/"]
    end

    subgraph "common.py 流程"
        GR2["generate_resources.py"]
        IDF2["idf.py build"]
        CP["複製產物"]
        PKT["打包套件"]
        FLM["flash_mgr.py"]
    end

    subgraph "installer/<variant>/"
        BL["bootloader_16MB.bin"]
        PT["partitions_16MB.bin"]
        FW["firmware.bin"]
        UI["ui_resources_16MB_*.bin"]
        KIT["ui_resources_kit/"]
        FM2["flash_map.json"]
        LOG["installer_history.log"]
        HDR["esp3d_ui_offsets.h\nesp3d_theme_palettes.h"]
    end

    CSV --> GR2
    RES --> GR2
    GR2 --> UI
    GR2 --> HDR
    HDR --> IDF2
    SRC --> IDF2
    IDF2 --> FW
    FC --> CP
    CP --> BL
    CP --> PT
    UI --> PKT
    PKT --> KIT
    FW --> FLM
    FLM --> FM2
    CP --> LOG
    IDF2 --> LOG
```

---

## a14 建置變更

- installer 目錄名稱來自 CMake（`cmake/build_config_name.cmake`，會附加日誌等級 `_LOG_<LEVEL>`）：`installer_config_name(cmake_args, build_dir)` 會讀取 `<build_dir>/build_config_name.txt`，並在進行任何 configure 之前退回使用 `build_config_name()`；`copy_factory_artifacts(cmake_args, build_dir)` 也使用它。
- `build_config_name()`（不含日誌後綴）會以 `--build-name` 傳遞給 `generate_resources.py`，因此無論該變體是否有日誌，資源二進位檔都能相符（建置尾部資訊，請見 [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)）。
- 新增 `16mb_serial_marlin` 變體（Marlin 前置準備，`TARGET_FW_MARLIN=ON`）。
- `components/bsp/lv_conf.h` 已針對 LVGL 9.6 重新產生（請見 [Board_Support_Packages.md](Board_Support_Packages.md)）。

---

## CMake 旗標分類

`ROOT_CMAKE_OPTIONS` 會在每個變體套用自身的選取項目之前，重設所有已知的旗標。旗標依關注層面分組：

```mermaid
mindmap
  root((CMake 旗標))
    開發板選取
      ESP32S3_8048S070C
      ESP32S3_8048S043C
      ESP32S3_8048S050C
      "... 所有列出的開發板"
    記憶體
      MEMORY_4_MB
      MEMORY_8_MB
      MEMORY_16_MB
    PSRAM
      PSRAM_NONE
      PSRAM_2_MB
      PSRAM_4_MB
      PSRAM_8_MB
    韌體目標
      TARGET_FW_FLUIDNC
      TARGET_FW_GRBLHAL
      TARGET_FW_GRBL
      TARGET_FW_SMOOTHIEWARE
      TARGET_FW_NONE
    傳輸方式
      SERIAL_SERVICE
      WIFI_SERVICE
      BT_SERVICE
      BT_SERIAL_SERVICE
      BT_BLE_SERVICE
      USB_SERIAL_SERVICE
    UI / 週邊
      TFT_UI_SERVICE
      TFT_TOUCH_SERVICE
      SD_CARD_SERVICE
      BUZZER_SERVICE
    網路服務
      MDNS_SERVICE
      SSDP_SERVICE
      WEBUI_SERVER
      WS_SERVER_SERVICE
      WS_CLIENT_SERVICE
      SOCKET_CLIENT_SERVICE
      SOCKET_SERVER_SERVICE
    選用功能
      LUA_INTERPRETER_SERVICE
      ESP3D_AUTHENTICATION
      TIME_SERVICE
      UPDATE_SERVICE
      NOTIFICATIONS_SERVICE
```

---

## 工廠變體之間的關係

工廠變體（`factory_16mb`）使用**獨立的 `CMakeLists.txt`**，其根目錄位於 `boards/esp32s3_8048s070c/Factory/`，而非儲存庫根目錄。它的建置會產出復原應用程式（請參閱 [esp32s3_8048s070c_factory_app.md](esp32s3_8048s070c_factory_app.md)），並將其二進位檔暫存於 `Factory/installer/ESP3D-FACTORY_16MB/` 之下。

韌體變體依賴這些工廠產物：

```mermaid
sequenceDiagram
    participant Dev as 開發者
    participant B1 as build_one.py
    participant CM as common.py
    participant FA as Factory 建置
    participant INS as installer/<variant>/

    Dev->>B1: python build_one.py 16mb_wifi_fluidnc
    B1->>CM: build_variant(config)
    CM->>CM: generate_resources()
    CM->>CM: idf.py build（韌體）
    CM->>CM: copy_factory_artifacts()
    CM->>CM: 檢查 Factory/installer/ESP3D-FACTORY_16MB/
    alt 產物缺少或不完整
        CM->>FA: build_variant(factory_16mb)
        FA-->>CM: Factory/installer/ 已填入內容
    end
    CM->>INS: 複製 bootloader_16MB.bin
    CM->>INS: 複製 partitions_16MB.bin
    CM->>INS: 複製 ota_data_initial.bin
    CM->>INS: 複製 ui_resources_16MB_*.bin
    CM->>INS: 寫入 installer_history.log
    CM->>CM: generate_flash_map()
    CM-->>Dev: OK
```

> **完整性檢查：** `_factory_artifacts_complete` 會驗證出廠安裝程式目錄至少包含一個 `bootloader_*.bin` 檔案。若目錄存在但為空（在設定階段由 CMake 的 `file(MAKE_DIRECTORY)` 建立，但從未成功建置），則與目錄缺失視為相同，並會觸發自動的出廠重建。

> **`--clean` 的清除深度：** 當 `--clean` 套用在出廠變體上時，`build_variant` 也會一併清除 `build_dir` 的*上層目錄*中任何舊版的 `CMakeCache.txt`（例如 `Factory/build/`），以涵蓋那些未使用 `-B <subdir>` 旗標執行 `idf.py`、而將產物留在錯誤位置的舊建置。

---

## IDF 目標隔離

`prepare_build_dir` 會在每個建置目錄內寫入 `.idf_target` 標記檔案，記錄該目錄是針對 `esp32s3` 所設定。若後續建置偵測到不符——例如該目錄先前曾用於不同的晶片——就會先將目錄完全清空再繼續，以防止 CMakeCache 交互污染。

```
build/esp32s3_8048s070c_16mb_wifi_fluidnc/
└── .idf_target   ← 內容："esp32s3"
```

---

## 開發板專屬內容

| 屬性 | 值 |
|---|---|
| MCU | ESP32-S3 |
| 螢幕 | 800 × 480，RGB 並行 |
| 觸控 | 電容式（開發板名稱中的 `c` 後綴） |
| 快閃記憶體 | 16 MB（所有變體） |
| IDF 目標 | `esp32s3`（透過 `.idf_target` 標記強制執行） |
| 分割區表 | `boards/esp32s3_8048s070c/partitions_16mb.csv` |
| 網頁介面解析度字串 | `res_800_480`（必須與 `board_config.cmake` 中的 `RESOLUTION_SCREEN` 相符） |
| sdkconfig 覆疊 | `sdkconfig.16mb.wifi`、`sdkconfig.16mb.serial` |
| BSP component | `boards/esp32s3_8048s070c/components/bsp/` |

`RESOLUTION` 常數（`res_800_480`）由 `generate_resources.py` 使用，以便從共用的 `resources/` 目錄樹中選取正確的圖片與字型資源。

---

## 與 `build_mgr.py` 的整合

[`build_mgr.py`](tools_build_scripts.md) 會掃描整個儲存庫中所有的 `boards/*/build_scripts/variants.py` 檔案，藉此探索此開發板的各種變體。它會透過子程序將單一變體的執行委派給 `build_one.py`，並轉入 `--clean`、`--check`、`--dev` 與 `--jobs=N` 等旗標。

```bash
# Build all variants for this board
python tools/build_scripts/build_mgr.py --build_board esp32s3_8048s070c

# Build a single named variant
python tools/build_scripts/build_mgr.py --build_variant 16mb_wifi_fluidnc

# Validate CMake configuration without compiling
python tools/build_scripts/build_mgr.py --check_board esp32s3_8048s070c

# Clean all build and installer artifacts for this board
python tools/build_scripts/build_mgr.py --clean_board esp32s3_8048s070c
```

或者，也可以直接呼叫 `build_one.py`，以更快完成單一變體的工作流程：

```bash
cd boards/esp32s3_8048s070c/build_scripts
python build_one.py 16mb_wifi_fluidnc
python build_one.py 16mb_wifi_fluidnc --clean
python build_one.py factory_16mb
```

---

## UI 資源整合

每個韌體變體都需要一份相對應的 `ui_resources` 快閃分割區二進位檔。`common.py` 會在編譯韌體*之前*，以呼叫 `generate_resources.py` 的方式自動產生它，並帶入由 CMake 旗標推導出的變體專屬參數：

```
resource_variant_string(cmake_args)  →  "16mb_wifi_fluidnc"
                                              ↓
generate_resources.py
    --variant      16mb_wifi_fluidnc
    --resolution   res_800_480
    --partition-csv boards/esp32s3_8048s070c/partitions_16mb.csv
    --out          build/esp32s3_8048s070c_16mb_wifi_fluidnc/
```

**注入建置流程的輸出：**

| 檔案 | 目的地 | 用途 |
|---|---|---|
| `ui_resources_16MB_wifi_fluidnc.bin` | `installer/<variant>/` | 與韌體一同燒錄的分割區二進位檔 |
| `esp3d_ui_offsets.h` | `main/display/` | 編入韌體的圖片／字型 ID |
| `esp3d_theme_palettes.h` | `main/display/` | 編入韌體的主題色彩備援值 |
| `esp3d_lang_packs.h` | `main/display/` | 編入韌體的語言槽 ID |
| `ui_resources_manifest_*.json` | `build/<variant>/` | `package_user_resources_kit.py` 的輸入 |

關於 UI 分割區二進位檔格式，請參閱 [development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md)。  
關於透過 SD 卡套件自訂圖示與字型，請參閱 [ui_resources_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md)。

---

## 平行的同類開發板

本模組遵循與其他 ESP32-S3 開發板完全相同的三檔案模式。各開發板之間的差異存在於 BSP，而非建置腳本：

| 開發板建置腳本模組 | 解析度 | 顯示介面 |
|---|---|---|
| [`esp32s3_8048s043c_build_scripts`](esp32s3_8048s043c_build_scripts.md) | 800 × 480 | RGB 並行（ST7262） |
| [`esp32s3_8048s050c_build_scripts`](esp32s3_8048s050c_build_scripts.md) | 800 × 480 | RGB 並行（ST7262） |
| **`esp32s3_8048s070c_build_scripts`**（本文件） | **800 × 480** | **RGB 並行** |
| [`esp32s3_8048_touch_lcd_7_build_scripts`](esp32s3_8048_touch_lcd_7_build_scripts.md) | 800 × 480 | RGB 並行 |
| [`esp32s3_4827s043c_build_scripts`](esp32s3_4827s043c_build_scripts.md) | 480 × 272 | RGB 並行 |

---

## 相關文件

| 文件 | 主題 |
|---|---|
| [esp32s3_8048s070c_bsp.md](esp32s3_8048s070c_bsp.md) | 此開發板的 BSP：顯示器初始化、觸控、LVGL 整合 |
| [esp32s3_8048s070c_factory_app.md](esp32s3_8048s070c_factory_app.md) | 由 `factory_16mb` 建置的工廠復原應用程式 |
| [tools_build_scripts.md](tools_build_scripts.md) | `build_mgr.py`、`generate_resources.py`、`package_user_resources_kit.py` |
| [development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) | `ui_resources` 分割區格式、二進位檔佈局、SD 卡更新機制 |
| [ui_resources_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md) | 如何新增／取代圖示與字型；SD 卡套件工作流程 |
| [board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md) | 跨開發板的建置慣例，以及新開發板的導入 |
| [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | RGB 並行驅動程式架構、旋轉／方向運算 |
| [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) | 功能相容性；WiFi + Socket Client 傳輸原則 |
| [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | 序列埠 + WiFi 配置的記憶體碎片處理指引 |
