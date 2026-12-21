---
title: "pibot_pendant_v1_0_build"
---

# pibot_pendant_v1_0_build

**PiBot CNC Pendant v1.0** 開發板的建置系統腳本。本模組是定義此開發板存在哪些韌體組態、如何編譯這些組態，以及如何將所有輸出產物組裝為可供安裝程式使用的目錄的唯一權威位置。它以開發板專屬的邏輯包裝 ESP-IDF 的 `idf.py`：變體旗標解析、UI 資源產生、出廠產物注入、使用者套件（user-kit）打包，以及燒錄對照表（flash-map）產生。

---

## 目錄

1. [模組位置與檔案分佈](#1-模組位置與檔案分佈)
2. [架構總覽](#2-架構總覽)
3. [變體系統](#3-變體系統)
4. [建置流程](#4-建置流程)
5. [出廠產物管理](#5-出廠產物管理)
6. [安裝程式輸出結構](#6-安裝程式輸出結構)
7. [分割區配置參考](#7-分割區配置參考)
8. [開發板設定常數](#8-開發板設定常數)
9. [工具整合](#9-工具整合)
10. [使用方式參考](#10-使用參考)
11. [元件關係](#11-元件關係)

---

## 1. 模組位置與檔案分佈

```
boards/pibot_pendant_v1_0/
├── build_scripts/
│   ├── build_one.py     ← CLI entry point for single-variant builds
│   ├── common.py        ← Build orchestration: pipeline, helpers, naming
│   └── variants.py      ← All variant definitions (flags + paths)
├── board_config.cmake   ← CMake board profile (IDF_TARGET, sdkconfig selection, hw flags)
├── flash_params.json    ← Chip/flash protocol parameters for flash_mgr
├── partitions_4mb.csv   ← Flash partition table for 4 MB builds
├── partitions_8mb.csv   ← Flash partition table for 8 MB builds
├── sdkconfig.<mem>.<radio>  ← Per-radio sdkconfig defaults (applied once at first configure)
├── resources/           ← Board-specific UI resource overrides (boot logo, etc.)
├── Factory/             ← Factory test app (see pibot_pendant_v1_0_factory_app)
└── components/bsp/      ← Board support package (see pibot_pendant_v1_0_bsp)
```

---

## 2. 架構總覽

建置模組是一層純 Python 程式層，位於開發者與 ESP-IDF 之間。它絕不直接編譯程式碼，而是以正確的旗標驅動 `idf.py`、協調建置前與建置後的各項步驟，並確保所有輸出都落到正確的安裝程式目錄中。

```mermaid
graph TD
    Dev["開發者 / build_mgr.py"]

    subgraph pibot_pendant_v1_0_build["pibot_pendant_v1_0_build 模組"]
        BO["build_one.py\nmain()"]
        COM["common.py\nbuild_variant()"]
        VAR["variants.py\nVARIANTS / FACTORY_VARIANTS"]
    end

    subgraph ESP_IDF["ESP-IDF 5.4.3"]
        IDF["idf.py build"]
        IDF_RECONF["idf.py reconfigure"]
        IDF_SIZE["idf.py size"]
    end

    subgraph RepoTools["Repo 工具"]
        GR["generate_resources.py\nUI 資源分割區"]
        PKG["package_user_resources_kit.py\n獨立套件"]
        FM["flash_mgr.py\n燒錄對照表 JSON"]
    end

    subgraph Outputs["installer/<config_name>/"]
        APP[".bin / .elf\n韌體"]
        FACT["bootloader_*.bin\npartitions_*.bin\n出廠產物"]
        UIRES["ui_resources_*.bin"]
        KIT["ui_resources_kit/"]
        MAP["config_name.json\n燒錄對照表"]
        LOG["installer_history.log"]
    end

    Dev -->|"變體名稱\n--clean / --check"| BO
    BO -->|"設定字典"| COM
    VAR -->|"cmake 旗標 + 路徑"| COM
    COM -->|"--variant --resolution\n--partition-csv --board-resources"| GR
    COM -->|idf.py -B build_dir + cmake 旗標| IDF
    COM -->|idf.py -B build_dir| IDF_SIZE
    COM -->|--variant --manifest| PKG
    COM -->|--variant-dir --generate| FM
    IDF --> APP
    GR --> UIRES
    COM -->|複製出廠產物| FACT
    PKG --> KIT
    FM --> MAP
    COM --> LOG
```

---

## 3. 變體系統

### 3.1 變體結構

每個變體都是一個含有四個鍵的 Python 字典：

| 鍵 | 型別 | 說明 |
|-----|------|-------------|
| `name` | `str` | 唯一的變體識別碼（同時也是 CLI 參數） |
| `cmake` | `list[str]` | 傳遞給 `idf.py` 的 `-D flag=value` 參數扁平串列 |
| `cwd` | `str` | `idf.py` 的工作目錄（一般建置使用 `REPO_ROOT`，工廠建置使用 `FACTORY_DIR`） |
| `build_dir` | `str` | 隔絕式建置目錄的絕對路徑 |

### 3.2 旗標組合 — `make_variant_args()`

`variants.py` 定義了 `ROOT_CMAKE_OPTIONS`：專案可識別的所有 CMake 選項的主清單。`DEFAULT_OFF_CMAKE_ARGS` 由這份清單產生，其中每個旗標都設為 `OFF`。`make_variant_args(*on_flags)` 會複製這份基準，並只啟用所列出的旗標：

```python
# Result is a clean, deterministic cmake arg list with no stale options
make_variant_args("ESP32_PIBOT_CNC_PENDANT_V1=ON", "MEMORY_8_MB=ON", "WIFI_SERVICE=ON", ...)
# → [..., "-D", "ESP32_PIBOT_CNC_PENDANT_V1=ON", ..., "-D", "MEMORY_8_MB=ON",
#    ..., "-D", "WIFI_SERVICE=ON", ...]
```

這種「全部拒絕、僅允許選取」的模式，可防止先前建置所留下的殘留旗標洩漏到其他變體的設定中。

### 3.3 完整變體矩陣

```mermaid
graph LR
    subgraph MEM4["4 MB 快閃記憶體"]
        F4W["4mb_wifi_fluidnc\nWiFi + MDNS + SocketClient"]
        F4S["4mb_serial_fluidnc\n僅序列埠"]
        F4BS["4mb_bt_serial_fluidnc\nBluetooth SPP"]
        F4BB["4mb_bt_ble_fluidnc\nBluetooth BLE"]
    end

    subgraph MEM8F["8 MB 快閃記憶體 - FluidNC"]
        F8W["8mb_wifi_fluidnc\nWiFi + MDNS + SocketClient"]
        F8S["8mb_serial_fluidnc\n僅序列埠"]
        F8BS["8mb_bt_serial_fluidnc"]
        F8BB["8mb_bt_ble_fluidnc"]
    end

    subgraph MEM8G["8 MB 快閃記憶體 - grbl"]
        G8S["8mb_serial_grbl"]
        G8BS["8mb_bt_serial_grbl"]
        G8BB["8mb_bt_ble_grbl"]
    end

    subgraph MEM8H["8 MB 快閃記憶體 - grblHAL"]
        H8W["8mb_wifi_grblhal\n+ MDNS + SocketClient"]
        H8S["8mb_serial_grblhal"]
        H8BS["8mb_bt_serial_grblhal"]
        H8BB["8mb_bt_ble_grblhal"]
    end

    subgraph FAC["出廠設定"]
        FAC4["factory_4mb"]
        FAC8["factory_8mb"]
    end
```

#### 各變體類別的功能旗標

| 旗標 | 4MB WiFi | 4MB Serial | 4MB BT-SPP | 4MB BT-BLE | 8MB WiFi | 8MB Serial | 8MB BT |
|------|:---:|:---:|:---:|:---:|:---:|:---:|:---:|
| `SERIAL_SERVICE` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `UART_EXT_SERVICE` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `TFT_UI_SERVICE` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `TFT_TOUCH_SERVICE` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `SD_CARD_SERVICE` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `BUZZER_SERVICE` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `UPDATE_SERVICE` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `FACTORY_SERVICE` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `WIFI_SERVICE` | ✓ | — | — | — | ✓ | — | — |
| `MDNS_SERVICE` | ✓ | — | — | — | ✓¹ | — | — |
| `SOCKET_CLIENT_SERVICE` | ✓ | — | — | — | ✓¹ | — | — |
| `BT_SERVICE` | — | — | ✓ | ✓ | — | — | ✓ |
| `BT_SERIAL_SERVICE` | — | — | ✓ | — | — | — | ✓² |
| `BT_BLE_SERVICE` | — | — | — | ✓ | — | — | ✓² |

> ¹ WiFi 變體使用 `SOCKET_CLIENT_SERVICE`（CNC over TCP）＋`MDNS_SERVICE`。這與 [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) 中所述的「WiFi 作為 CNC 傳輸通道」模型一致。  
> ² `BT_SERIAL_SERVICE` 與 `BT_BLE_SERVICE` 互斥——絕不會同時為 `ON`。

### 3.4 變體命名慣例

安裝程式的輸出目錄名稱由 `build_config_name()` 衍生而来：

```
ESP32_PIBOT_CNC_PENDANT_V1_{MEMORY}{radio}_{firmware}
```

| 元件 | 數值 |
|-----------|--------|
| `{MEMORY}` | `4MB`、`8MB` |
| `{radio}` | `_wifi`、`_serial`、`_bt_serial`、`_bt_ble`、`_bt` |
| `{firmware}` | `fluidnc`、`grblhal`、`grbl` |

範例：

```
ESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc
ESP32_PIBOT_CNC_PENDANT_V1_4MB_bt_serial_fluidnc
ESP32_PIBOT_CNC_PENDANT_V1_8MB_serial_grblhal
```

**資源變體字串**（由 `generate_resources.py` 使用）採用較簡短的形式：

```
{N}mb_{transport}_{firmware}          e.g.  8mb_wifi_fluidnc
```

Factory 變體不會產生資源變體字串——它們不含 `ui_resources` 分割區。

---

## 4. 建置流程

### 4.1 完整時序 — `build_variant(config)`

```mermaid
flowchart TD
    START([已呼叫 build_variant]) --> CLEAN{--clean 旗標？}
    CLEAN -->|是| WIPE["clean_build_dir\n清理 installer_dir\n若為出廠版本則清理上層建置"]
    WIPE --> EXIT0([return 0])

    CLEAN -->|否| PREP["prepare_build_dir\n_ensure_clean_build_dir：若 IDF_TARGET 已變更則清除\nos.makedirs\n寫入 .idf_target 標記檔"]

    PREP --> RESGEN["generate_resources\ngenerate_resources.py\n  --variant Nmb_transport_fw\n  --resolution res_320_240\n  --partition-csv partitions_Nmb.csv\n  --out build_dir\n  --board-resources 若有覆寫檔則使用"]

    RESGEN -->|失敗| FAIL1([return 非零值])
    RESGEN -->|成功| BUILD["run_cmake_build\nidf.py -B build_dir\n  cmake 旗標\n  -D PROD_BUILD=ON\n  IDF_TARGET=esp32\n  CMAKE_BUILD_PARALLEL_LEVEL=N"]

    BUILD -->|失敗| FAIL2([回傳非零值])
    BUILD -->|正常| SIZE["_show_size_report\nidf.py -B build_dir size"]

    SIZE --> FACTCHECK{cwd == REPO_ROOT？\n一般版本？}

    FACTCHECK -->|否－出廠版本| OK([回傳 0])

    FACTCHECK -->|是| COPYF["copy_factory_artifacts\n尋找 ESP3D-FACTORY_4MB 或 _8MB\n若缺少則自動建置出廠版本\n複製 bootloader 與分割區 bin 檔\n將 FACTORY 行附加至 installer_history.log"]

    COPYF -->|失敗| FAIL3([回傳 1])

    COPYF -->|正常| VERIFY["驗證 bootloader_mem.bin 是否存在\n列印其大小"]

    VERIFY --> UIRES["_copy_ui_resources_bin\n複製 ui_resources_*.bin\n將 build_dir 複製到 installer_dir"]

    UIRES --> KIT["_package_user_resources_kit\npackage_user_resources_kit.py\n  --variant --manifest --out\n失敗時不視為致命錯誤"]

    KIT --> LOGF["_log_firmware_artifacts\n將 FIRMWARE 區段附加至 installer_history.log"]

    LOGF --> FMAP["generate_flash_map\nflash_mgr.py\n  --variant-dir installer_dir\n  --generate\n  --flash-params flash_params.json"]

    FMAP --> DONE([return 0])
```

### 4.2 僅檢查路徑 — `check_variant(config)`

供 `build_one.py --check` 與 `build_mgr.py --check_*` 使用。只執行 CMake 的 configure 步驟——不進行編譯——因此能快速驗證旗標合法性與 `sanity_check.cmake` 規則：

```
idf.py -B build_dir [cmake flags] -D PROD_BUILD=ON reconfigure
```

### 4.3 IDF Target 防護機制 — `prepare_build_dir()`

每個建置目錄都會儲存一個 `.idf_target` 標記檔案。每次執行時，`_ensure_clean_build_dir()` 會讀取此檔案，若儲存的值與 `EXPECTED_IDF_TARGET`（`"esp32"`）不同，就會清空該目錄。這可避免同一個 repo 同時建置 `esp32` 與 `esp32s3` 開發板時發生跨 target 汙染。

### 4.4 sdkconfig 選擇（CMake 端）

`board_config.cmake` 會在 CMake 設定階段選擇正確的 sdkconfig 預設值檔案。此選擇**只會執行一次**，也就是在 `build/<variant>/sdkconfig` 尚不存在時，以便保留後續 `menuconfig` 所做的變更：

```mermaid
graph LR
    MEM{記憶體？} -->|4MB| M4["_SDK_MEM = 4mb"]
    MEM -->|8MB| M8["_SDK_MEM = 8mb"]
    M4 --> RADIO
    M8 --> RADIO
    RADIO{無線？} -->|僅 BT_SERIAL| BS["sdkconfig.Nmb.bt_serial"]
    RADIO -->|僅 BT_BLE| BB["sdkconfig.Nmb.bt_ble"]
    RADIO -->|兩個 BT 旗標| BT["sdkconfig.Nmb.bt"]
    RADIO -->|WiFi| WF["sdkconfig.Nmb.wifi"]
    RADIO -->|無| SR["sdkconfig.Nmb.serial"]
```

### 4.5 平行建置

平行編譯是透過 `CMAKE_BUILD_PARALLEL_LEVEL` 環境變數來控制（`idf.py` 沒有 `-j` 命令列選項）。請透過 `build_mgr.py` 傳遞 `--jobs=N`：

```bash
python tools/build_scripts/build_mgr.py --build_board pibot_pendant_v1_0 --jobs=8
```

`common.py` 會從 `sys.argv` 取出 `--jobs=N`，並將該值注入子程序的環境變數中。

---

## 5. 出廠產物管理

一般的韌體版本依賴由出廠建置所產生的出廠端產物（客製 bootloader 二進位檔、分割表二進位檔）。這些產物由 `copy_factory_artifacts()` 負責管理。

```mermaid
sequenceDiagram
    participant BV as build_variant()
    participant CAF as copy_factory_artifacts()
    participant FAD as Factory/installer/ESP3D-FACTORY_4or8MB/
    participant FBV as build_variant(factory_4/8mb)
    participant INST as installer/<config_name>/

    BV->>CAF: cmake_args
    CAF->>FAD: _factory_artifacts_complete()\n目錄存在且 bootloader_*.bin 存在？
    alt 產出檔案存在
        CAF->>INST: 複製 bootloader_*.bin、partitions_*.bin、otadata_*.bin
        CAF->>INST: 將 FACTORY 項目附加至 installer_history.log
    else 目錄缺少或為空
        CAF->>FBV: _build_missing_factory()
        FBV-->>FAD: 產生產出檔案
        CAF->>INST: 複製產出檔案
    end
```

**完整性檢查**：`_factory_artifacts_complete()` 會驗證目錄內至少存在一個 `bootloader_*.bin`。CMake 的 `file(MAKE_DIRECTORY)` 在 factory 建置失敗時可能會留下一個空目錄——因此僅憑目錄存在並不足夠。

factory 安裝程式的 `size_report.txt` **不會**被複製過去，以避免覆寫一般版本自己的大小報告。

> 如需 factory 應用程式本身的詳細說明，請參見 [pibot_pendant_v1_0_factory_app.md](pibot_pendant_v1_0_factory_app.md)。  
> 如需自訂 bootloader 掛鉤（hooks）的說明，請參見 [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md)。

---

## 6. 安裝程式輸出結構

一般版本建置成功後，安裝程式目錄即是可自行完整用於燒錄的：

```
installer/
└── ESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc/
    ├── bootloader_8MB.bin                                ← FACTORY
    ├── partitions_8MB.bin                                ← FACTORY
    ├── otadata_initial_8MB.bin                           ← FACTORY
    ├── ESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc.bin  ← FIRMWARE — main app
    ├── ESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc.elf  ← FIRMWARE — debug symbols
    ├── ui_resources_8mb_wifi_fluidnc.bin                 ← FIRMWARE — UI partition image
    ├── ESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc.json ← flash map (addresses + files)
    ├── installer_history.log                             ← timestamped audit log
    ├── size_report.txt                                   ← ROM/RAM usage summary
    └── ui_resources_kit/
        ├── README.md                                     ← end-user customisation guide
        ├── build_ui_resources_from_manifest.py           ← standalone builder script
        ├── ui_resources_manifest_8mb_wifi_fluidnc.json   ← source file list + offsets
        └── res_320_240/                                  ← default PNG/font sources
```

`installer_history.log` 會在每次建置執行時將每個檔案標記為 `FACTORY` 或 `FIRMWARE`，形成具時間戳記的稽核軌跡，有助於診斷部分建置或不相符的建置問題。

```mermaid
graph LR
    FA["Factory/installer/\nESP3D-FACTORY_8MB/"]
    BD["build/8mb_wifi_fluidnc/\nidf.py 輸出"]
    GR["generate_resources.py\nui_resources 二進位檔"]
    PKG["package_user_resources_kit.py\nui_resources_kit/"]
    FM["flash_mgr.py\n燒錄映射表 JSON"]

    FA -->|"copy_factory_artifacts"| INST
    BD -->|"cmake 建置後處理"| INST
    GR -->|"_copy_ui_resources_bin"| INST
    PKG -->|"_package_user_resources_kit"| INST
    FM -->|"generate_flash_map"| INST

    INST["installer/\nESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc/"]
```

---

## 7. 分割區配置參考

兩種配置都使用自訂開機載入程式，需要 `CONFIG_PARTITION_TABLE_OFFSET=0xC000`（44 KB 開機載入程式，相對於 ESP-IDF 預設的 32 KB）。`ui_resources` 分割區（自訂子類型 `0x42`）是 UI 資源儲存區——請參見 [ui_resources/development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md)。

### 4 MB 配置——單一 OTA 槽

| 分割區 | 類型 | 偏移位址 | 大小 | 備註 |
|-----------|------|--------|------|-------|
| `nvs` | data/nvs | `0xD000` | 12 KB | 以 NVS 儲存的設定（`ESP3DSettings`） |
| `otadata` | data/ota | `0x10000` | 8 KB | OTA 槽選擇器 |
| `app0` | app/ota_0 | `0x20000` | 2,560 KB | 單一 app 槽——OTA 直接原地覆寫 |
| `ui_resources` | data/`0x42` | `0x2A0000` | 256 KB | UI 圖示、字型、主題色彩、語言包、音效 |
| `flashfs` | data/spiffs | `0x2E0000` | 768 KB | LittleFS 使用者檔案儲存區 |
| *（出廠）* | app/factory | `0x3A0000` | 384 KB | 在 CSV 中被註解掉；出廠映像會燒錄於此 |

### 8 MB 配置——雙 OTA（A/B）

| 分割區 | 類型 | 偏移位址 | 大小 | 備註 |
|-----------|------|--------|------|-------|
| `nvs` | data/nvs | `0xD000` | 12 KB | 以 NVS 儲存的設定 |
| `otadata` | data/ota | `0x10000` | 8 KB | OTA 槽選擇器 |
| `app0` | app/ota_0 | `0x20000` | 3,072 KB | OTA 槽 A |
| `app1` | app/ota_1 | `0x320000` | 3,072 KB | OTA 槽 B |
| `ui_resources` | data/`0x42` | `0x620000` | 256 KB | UI 圖示、字型、主題色彩、語言包、音效 |
| `flashfs` | data/spiffs | `0x660000` | 1,152 KB | LittleFS 使用者檔案儲存區 |
| *（出廠）* | app/factory | `0x780000` | 512 KB | 在 CSV 中被註解掉；出廠映像會燒錄於此 |

> **4 MB 與 8 MB 的差異**：4 MB 配置只有一個 app 槽——OTA 會原地覆寫它。8 MB 配置則多了完整的 `app1` 槽，可進行真正原子化的 A/B OTA。兩者都為 `ui_resources` 配置 256 KB（配置於 2026-10-21 重新設計；預期會使用完整的 `ui_resources`，因為字型槽會吸收剩餘空間）。兩份 CSV 中的出廠分割區行都被註解掉：出廠 app 位於快閃記憶體末端、分割表之外。

## a14 建置變更

- 安裝程式目錄名稱來自 CMake（`cmake/build_config_name.cmake`，其會附加記錄層級 `_LOG_<LEVEL>`）：`installer_config_name(cmake_args, build_dir)` 會讀取 `<build_dir>/build_config_name.txt`，並在執行任何 configure 之前回退使用 `build_config_name()`。
- `build_config_name()`（不含記錄層級字尾）會以 `--build-name` 傳遞給 `generate_resources.py`（建置尾綴，請參見 [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)）；`copy_factory_artifacts(cmake_args, build_dir)` 則使用 CMake 的安裝程式名稱。

---

## 8. 開發板設定常數

定義於 `common.py` 與 `board_config.cmake`：

| 常數 | 值 | 設定位置 |
|----------|-------|-----------|
| `EXPECTED_IDF_TARGET` | `esp32` | `common.py` |
| `RESOLUTION` | `res_320_240` | `common.py` → `board_config.cmake` |
| `IDF_PATH` 預設值 | `C:\Users\luc\esp\v5.4.3\esp-idf` | `common.py`（可透過 `IDF_PATH` 環境變數覆寫） |
| `TFT_TARGET` | `ESP32_PIBOT_CNC_PENDANT_V1` | `board_config.cmake` |
| `DEFAULT_ORIENTATION` | `PORTRAIT` | `board_config.cmake` |
| `DYNAMIC_ROTATION_FEATURE` | `OFF` | `board_config.cmake` |
| `FIXED_UI` | `ON` | `board_config.cmake` |
| `HARDWARE_BUTTONS` | `ON` | `board_config.cmake` |
| `HARDWARE_ENCODER` | `ON` | `board_config.cmake` |
| `HARDWARE_SWITCH` | `ON` | `board_config.cmake` |
| `HARDWARE_POTENTIOMETER` | `ON` | `board_config.cmake` |
| `TFT_BRIGHTNESS_CONTROL` | `ON` | `board_config.cmake` |
| `SHOW_MENU_FACTORY` | `OFF` | `board_config.cmake` |
| `ESP3D_HOSTNAME` | `PIBOT-CNC-PENDANT` | `board_config.cmake` |
| `ESP3D_FALLBACK_MODE` | `1`（失敗時維持 WiFi STA） | `board_config.cmake` |
| 快閃晶片 | `esp32`、`dio`、`80 MHz` | `flash_params.json` |

**為什麼 `FIXED_UI=ON`？**  
實體按鈕、編碼器、選擇開關與電位器都固定接在 PCB 外殼上的特定位置。與可自由旋轉 UI 配置的純觸控開發板不同，螢幕上的虛擬控制項必須對應實體控制項的位置，因此執行階段的方位變更已被停用。

**為什麼 `SHOW_MENU_FACTORY=OFF`？**  
出廠模式可透過 `[ESP400]FACTORY` 指令與長按實體開機按鈕進入。其他開發板所依賴的螢幕上設定選單項目在此為多餘，因此予以隱藏。

**為什麼 `ESP3D_FALLBACK_MODE=1`？**  
當 WiFi STA 連線失敗時，開發板會維持在 `wifi_sta` 模式，而不是回退到 AP 模式。這可讓使用者透過連線狀態畫面手動重新連線——對於永遠都在機器自身網路範圍內的吊掛控制器而言相當合適。

---

## 9. 工具整合

### 9.1 `generate_resources.py`

在 `idf.py build` **之前**執行，使 `ui_resources` 分割區二進位檔與 `esp3d_ui_offsets.h` 標頭檔在韌體編譯時即可使用。這可確保編譯後韌體的偏移常數一律與實際燒錄的分割區相符。

```bash
generate_resources.py
  --variant       8mb_wifi_fluidnc
  --resolution    res_320_240
  --partition-csv boards/pibot_pendant_v1_0/partitions_8mb.csv
  --out           build/8mb_wifi_fluidnc/
  [--board-resources  boards/pibot_pendant_v1_0/resources/]  # only when dir exists
```

`--board-resources` 旗標會在共用的 `resources/` 預設值之上，疊加各開發板專用的覆寫內容（PiBot 品牌開機圖示，每個韌體目標各一份）。覆寫機制請參見 [ui_resources/development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md)。

### 9.2 `package_user_resources_kit.py`

組出一個內容完整的獨立套件，讓最終使用者不必複製整個儲存庫，就能自訂圖示、字型或主題色彩，並透過 SD 卡重建 `ui_resources` 分割區。

```bash
package_user_resources_kit.py
  --variant   8mb_wifi_fluidnc
  --manifest  build/8mb_wifi_fluidnc/ui_resources_manifest_8mb_wifi_fluidnc.json
  --out       installer/ESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc/ui_resources_kit/
```

失敗是**非致命**的——建置會記錄 `WARN` 並繼續執行。

### 9.3 `flash_mgr.py`

產生 `<config_name>.json`，描述完整的燒錄對應表（位址＋二進位檔案路徑）。此檔案由 web 安裝程式與 `flash_mgr.py --flash` 使用。

```bash
flash_mgr.py
  --variant-dir  installer/ESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc/
  --generate
  --flash-params boards/pibot_pendant_v1_0/flash_params.json
```

### 9.4 `build_mgr.py`

存放庫層級的建置管理程式（`tools/build_scripts/build_mgr.py`）會透過掃描 `boards/*/build_scripts/variants.py` 自動探索此模組，並將單一變體的建置委派給 `build_one.py`。若要進行多變體或多開發板的批次操作，請使用 `build_mgr.py`；若只需要針對單一變體進行處理，請使用 `build_one.py`。

---

## 10. 使用參考

### 建置單一變體

```bash
# Activate the ESP-IDF environment first
. $IDF_PATH/export.sh           # Linux/macOS
# $IDF_PATH/export.ps1          # Windows PowerShell

cd boards/pibot_pendant_v1_0/build_scripts

# Build one variant
python build_one.py 8mb_wifi_fluidnc

# Build with a fresh build directory
python build_one.py 8mb_wifi_fluidnc --clean

# Validate cmake flags only (no compilation)
python build_one.py 8mb_wifi_fluidnc --check

# List all available variants
python build_one.py
```

### 透過 `build_mgr.py` 建置

```bash
# Build all variants for this board
python tools/build_scripts/build_mgr.py --build_board pibot_pendant_v1_0

# Build a specific variant (board-qualified to avoid ambiguity)
python tools/build_scripts/build_mgr.py --build_variant pibot_pendant_v1_0/8mb_wifi_fluidnc

# Check all pibot variants — cmake configure only, fast
python tools/build_scripts/build_mgr.py --check_board pibot_pendant_v1_0

# Clean all pibot build + installer directories
python tools/build_scripts/build_mgr.py --clean_board pibot_pendant_v1_0

# Parallel build with 8 threads
python tools/build_scripts/build_mgr.py --build_board pibot_pendant_v1_0 --jobs=8
```

### 燒錄

```bash
# Full flash via flash map (factory + firmware + ui_resources)
python tools/flash_scripts/flash_mgr.py \
  --variant-dir installer/ESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc/ \
  --port /dev/ttyUSB0

# Flash factory app only
python boards/pibot_pendant_v1_0/Factory/tools/flash_factory.py

# Flash complete image (factory + firmware) in one step
python boards/pibot_pendant_v1_0/Factory/tools/flash_all.py
```

### 開發版建置（詳細記錄）

加入 `--dev` 可略過 `PROD_BUILD=ON` 這個 cmake 旗標，讓韌體中維持詳細記錄為啟用狀態：

```bash
python build_one.py 8mb_serial_grblhal --dev
```

### 覆寫 IDF 路徑

```bash
export IDF_PATH=/opt/esp-idf-v5.4.3
python build_one.py 8mb_wifi_fluidnc
```

---

## 11. 元件關係

此建置模組位於多個同層模組的交界處。它會取用 factory 子模組所產出的產物（artifacts），並驅動 BSP 與主韌體的編譯。

```mermaid
graph TB
    subgraph BUILD["pibot_pendant_v1_0_build (本模組)"]
        BS["build_scripts\nbuild_one.py · common.py · variants.py"]
    end

    subgraph BOARD["開發板支援"]
        BSP["pibot_pendant_v1_0_bsp\nboard_init.c · control_event.h\ncontrol_types.c · esp3d_snapshot.h\n編碼器 / 按鈕 / 觸控 / 開關 / 電位器 / LVGL 初始化"]
    end

    subgraph FACTORY["Factory 子模組"]
        FACT["pibot_pendant_v1_0_factory_app\nFactory/main\nil i9341 · 觸控 · 按鈕\n蜂鳴器 · SD 卡 · gfx · 編碼器"]
        BOOT["pibot_pendant_v1_0_bootloader\nFactory/custom_bootloader/hooks.c\nOTA 備份 · 蜂鳴器音效\n實體按鈕偵測"]
    end

    subgraph TOOLS["儲存庫層級工具"]
        BMGR["tools/build_scripts/build_mgr.py\n多開發板協調整合"]
        GENR["tools/build_scripts/generate_resources.py\nUI 分割區二進位檔"]
        PKGR["tools/build_scripts/package_user_resources_kit.py\n獨立使用者套件"]
        FMGR["tools/flash_scripts/flash_mgr.py\n燒錄映射 + 燒錄"]
    end

    subgraph MAIN["主韌體"]
        MAINF["main\nentry_point · core_application\nui_core · cnc_shared_screens\nfluidnc_screens · grbl_screens · grblhal_screens"]
    end

    BMGR -->|"--build_board / --build_variant"| BS
    BS -->|"idf.py 編譯"| BSP
    BS -->|"idf.py 編譯"| MAINF
    BS -->|"編譯 factory_4/8mb 版本"| FACT
    BS -->|"編譯 factory_4/8mb 版本"| BOOT
    BS -->|"呼叫前置編譯"| GENR
    BS -->|"呼叫後置編譯"| PKGR
    BS -->|"呼叫後置編譯"| FMGR
    BOOT -.->|"bootloader_*.bin 產物"| BS
    FACT -.->|"factory 應用程式產物"| BS
```

### 交叉參照

| 相關模組 | 文件 | 關係 |
|---------------|---------------|--------------|
| `pibot_pendant_v1_0_bsp` | [pibot_pendant_v1_0_bsp.md](pibot_pendant_v1_0_bsp.md) | BSP 元件（編碼器、按鍵、開關、電位器、LVGL 初始化、觸控），由本建置模組編入韌體 |
| `pibot_pendant_v1_0_factory_app` | [pibot_pendant_v1_0_factory_app.md](pibot_pendant_v1_0_factory_app.md) | 由 `factory_4mb`／`factory_8mb` 變體建置的出廠測試程式；其 bootloader 產物會自動注入一般變體 |
| `pibot_pendant_v1_0_bootloader` | [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md) | 自訂 bootloader 掛鉤：`backup_and_erase_otadata`、蜂鳴器確認音、開機時的實體按鍵偵測 |
| `build_system` | [build_system.md](tools_build_scripts.md) | 所有開發板共用的相同三檔案模式（`build_one.py`、`common.py`、`variants.py`）；pibot 新增了專屬步驟（實體輸入旗標、board-resources 覆寫、出廠版自動重建保護） |
| `factory_tools` | [factory_tools.md](factory_tools.md) | 位於 `Factory/tools/` 的 `flash_all.py` 與 `flash_factory.py`——用於直接燒錄晶片底層程式的燒錄腳本，可繞過 `flash_mgr` |
| UI 資源 | [ui_resources/development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) | `ui_resources` 分割區於建置前產生；開發板專屬覆寫位於 `boards/pibot_pendant_v1_0/resources/`（依韌體目標提供不同的 PiBot 開機圖示） |
| 功能矩陣 | [features/feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) | 說明 WiFi 作為 CNC 傳輸層與 WiFi 作為遙控的差異；pibot 的 WiFi 變體使用 `SOCKET_CLIENT_SERVICE=ON`（CNC 走 TCP） |
| 記憶體限制 | [guides/esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | 無 PSRAM 的 ESP32；這也是 4 MB 僅限 FluidNC 限制的原因 |
