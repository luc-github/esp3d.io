---
title: "ESP32-S3-WROOM-CAM 開發板支援套件"
---

# ESP32-S3-WROOM-CAM 開發板支援套件

`esp32_s3_wroom_cam` 模組是 **ESP32-S3-WROOM-CAM** 目標的開發板支援套件（BSP）。它是一個**無頭（headless）**（無顯示器、無蜂鳴器）的吊掛節點，以 ESP32-S3 為核心，具備 16 MB flash、8 MB PSRAM、整合攝影機與 USB OTG。與 [pibot_pendant_v1_0](pibot_pendant_v1_0_bsp.md) 等以顯示器為主的兄弟板不同，此開發板僅透過 UART/USB-CDC 輸出所有診斷與狀態資訊，定位為透過 WiFi 連線的 CNC 橋接器，並可選擇性提供攝影機串流。

---

## 目錄

1. [硬體規格](#硬體規格)
2. [模組架構](#模組架構)
3. [子模組](#sub-modules)
   - [自訂 Bootloader](#自訂-bootloader)
   - [出廠救援應用程式](#出廠救援應用程式)
   - [開發板支援套件（BSP）](#開發板支援套件bsp)
   - [建置指令碼與變體](#建置指令碼與變體)
4. [Flash 記憶體佈局](#快閃記憶體配置)
5. [開機與救援流程](#開機與救援流程)
6. [建置變體](#建置變體)
7. [建置說明](#建置說明)
8. [與顯示型開發板的主要差異](#與顯示器開發板的主要差異)
9. [硬體限制](#硬體限制)

---

## 硬體規格

| 屬性 | 值 |
|---|---|
| MCU | ESP32-S3（雙核心 Xtensa LX7） |
| Flash | 16 MB SPI |
| PSRAM | 8 MB（octal SPI） |
| 連線能力 | WiFi 802.11 b/g/n（**不含**藍牙 — S3 上與 PSRAM 衝突） |
| 顯示器 | **無** |
| 觸控 | **無** |
| 蜂鳴器 | **無** |
| 攝影機 | 有（`CAMERA_SERVICE` — OV2640 或相容型號，透過 `esp32_camera`） |
| USB | USB OTG（USB Serial，透過 `USB_SERIAL_SERVICE`） |
| 救援按鈕 | GPIO0 — BOOT 按鈕（低電位有效、內部 pull-up、strapping 腳位） |

> **PSRAM/BT 排除：** 由於 RF 共用，ESP32-S3 無法同時執行 8 MB PSRAM 與藍牙。此開發板在設計上**僅支援 WiFi**；BT 變體在建置系統中被禁止。強制執行規則請見 [`cmake/sanity_check.cmake`](Build_and_Development_Tools.md)。

---

## 模組架構

```mermaid
graph TD
    subgraph ESP32_S3_WROOM_CAM["ESP32-S3-WROOM-CAM 開發板"]
        BTL["自訂 Bootloader\n(hooks.c)"]
        FAC["出廠救援應用程式\n(main.c)"]
        BSP["BSP 元件\n(board_init.c)"]
        FW["主要 OTA 韌體\n(ota_0 / ota_1)"]
    end

    subgraph Build["建置系統"]
        V["variants.py\n(VARIANTS + FACTORY_VARIANTS)"]
        C["common.py\n(build_variant / check_variant)"]
        BO["build_one.py\n(CLI 進入點)"]
        BO --> C
        C --> V
    end

    subgraph Hardware["硬體週邊"]
        CAM["攝影機\n(esp32_camera)"]
        USB["USB-Serial OTG\n(usb_serial)"]
        SD["SD 卡"]
        GPIO0["GPIO0\nBOOT 按鈕"]
    end

    BTL -->|"GPIO0 按住 → 進入救援"| FAC
    BTL -->|"正常開機"| FW
    FAC -->|"找到 esp3dfw.bin"| SD
    FAC -->|"OTA 寫入 + set_boot"| FW
    BSP --> CAM
    BSP --> USB
    FW --> BSP

    Build -->|"idf.py build"| FW
    Build -->|"idf.py build（Factory 目錄）"| FAC
```

---

## Sub-modules

### 自訂 Bootloader

**Paths:**
- `boards/ESP32_S3_WROOM_CAM/Factory/bootloader_components/custom_bootloader/hooks.c` — ESP-IDF bootloader component (used by the factory project build)
- `boards/ESP32_S3_WROOM_CAM/Factory/custom_bootloader/hooks.c` — Source copy with full function set

The custom bootloader implements the **hardware recovery trigger** using ESP-IDF's bootloader hooks API. There is no display or audio feedback; all logging goes to the ROM debug UART.

#### 主要函式

| Function | Visibility | Purpose |
|---|---|---|
| `bootloader_hooks_include()` | Public (linker anchor) | Forces the hook object into the bootloader link |
| `bootloader_before_init()` | Public | Reserved; currently empty |
| `bootloader_after_init()` | Public | GPIO0 sense and recovery dispatch (main logic) |
| `is_button_pressed(pin)` | Static | Debounced GPIO read — samples 5× over 25 ms, returns true if ≥ 3 reads are LOW |
| `backup_and_erase_otadata()` | Static | Copies both otadata sectors to the backup flash sector, then erases otadata |

#### 救援觸發順序

```mermaid
sequenceDiagram
    participant ROM as ROM 開機載入程式
    participant HOOK as hooks.c (bootloader_after_init)
    participant FLASH as SPI Flash

    ROM->>HOOK: bootloader_after_init()
    HOOK->>HOOK: 設定 GPIO0（輸入＋上拉），等待 100 ms
    HOOK->>HOOK: is_button_pressed(0)?

    alt GPIO0 未按下－正常開機
        HOOK-->>ROM: 立即返回
    else GPIO0 已按下－輪詢等待放開
        HOOK->>HOOK: 每 10 ms 輪詢一次，直到放開或 5 秒逾時
        alt 按鈕按住超過 5 秒
            HOOK-->>ROM: 返回（中止復原，正常開機）
        else 按鈕在 5 秒內放開
            HOOK->>FLASH: 讀取 otadata 磁區 1（0x10000，32 B）
            HOOK->>FLASH: 讀取 otadata 磁區 2（0x11000，32 B）
            HOOK->>FLASH: 抹除備份磁區（0xF000）
            HOOK->>FLASH: 在 0xF000 寫入 entry1、在 0xF020 寫入 entry2、在 0xF040 寫入 magic 0xAA55AA55
            HOOK->>FLASH: 抹除 otadata 磁區 1（0x10000）
            HOOK->>FLASH: 抹除 otadata 磁區 2（0x11000）
            HOOK->>ROM: esp_rom_software_reset_system()
            Note over ROM: 第二次開機時 otadata 為空－選擇 factory 分割區
        end
    end
```

#### Flash 常數（bootloader 範圍）

```
BOOT_BUTTON_PIN       = GPIO0
OTADATA_OFFSET        = 0x10000   (size 0x2000 — 2 × 4 KB sectors)
OTADATA_BACKUP_OFFSET = 0xF000    (last sector of the NVS region)
BACKUP_MAGIC          = 0xAA55AA55
RELEASE_TIMEOUT_US    = 5,000,000 (5 s)
POLL_INTERVAL_US      = 10,000    (10 ms)
```

> **為什麼沒有顯示器／蜂鳴器？** ESP32-S3-WROOM-CAM 開發板沒有面板或音效硬體。可與 [pibot_pendant_v1_0_bootloader](pibot_pendant_v1_0_bootloader.md) 比較，該板在相同的救援流程中加入了 `beep_confirm()` / `beep_short()` 呼叫。

---

### 出廠救援應用程式

**路徑：** `boards/ESP32_S3_WROOM_CAM/Factory/main/main.c`

一個佔用 `factory` 分割區的極簡 C 應用程式。只有在 bootloader 選擇 factory 時才會執行（即在救援觸發的 otadata 抹除之後）。輸出**僅限 UART/USB-CDC** — 沒有 LVGL、沒有顯示器驅動程式。

#### 進入點：`app_main()`

```mermaid
flowchart TD
    A([app_main]) --> B[restore_otadata_from_backup]
    B --> C{備份 magic\n0xAA55AA55\n找到？}
    C -- 是 --> D[抹除 otadata 分割區\n在 offset 0 寫入 entry1\n在 offset 0x1000 寫入 entry2\n將 magic 歸零使其失效]
    C -- 否 --> E[跳過還原]
    D --> F
    E --> F[sdcard_mount]
    F --> G{SD 已掛載？}
    G -- 否 --> H[記錄警告]
    H --> R
    G -- 是 --> I{/sdcard/esp3dfw.bin\n存在？}
    I -- 否 --> J[ESP_ERR_NOT_FOUND]
    J --> S[sdcard_unmount]
    S --> R
    I -- 是 --> K[在 next_update_partition 上執行 esp_ota_begin]
    K --> L[以 fread 串流寫入 esp_ota_write\n4 KB 區塊]
    L --> M[esp_ota_end]
    M --> N[esp_ota_set_boot_partition]
    N --> O[重新命名為 /sdcard/esp3dfw.ok]
    O --> P[延遲 3 秒]
    P --> Q([esp_restart - 啟動新韌體])
    N -- 失敗 --> ERR[重新命名為 /sdcard/esp3dfw.bad\n記錄錯誤]
    ERR --> R
    R[延遲 10 秒] --> T([esp_restart - 回到上一個有效的 OTA slot])
```

#### 主要行為

| Behaviour | Detail |
|---|---|
| otadata restore | Called first, before NVS init, to prevent the backup sector being overwritten |
| Firmware filename | `/sdcard/esp3dfw.bin` |
| Success marker | Renamed to `/sdcard/esp3dfw.ok` |
| Failure marker | Renamed to `/sdcard/esp3dfw.bad` (flash error path only) |
| Chunk size | 4 096 bytes (stack-allocated `static uint8_t buf[4096]`) |
| Progress logging | Every 64 KB via `ESP_LOGI` |
| No-update reboot | 10 s delay then `esp_restart()` (returns to last valid OTA slot) |

#### 相依性（Factory App）

```mermaid
graph LR
    MAIN["main.c"] --> SDCARD["sdcard.h / sdcard.c\n(sdcard_mount / sdcard_unmount)"]
    MAIN --> HW["hw_config.h\n(開發板接腳常數)"]
    MAIN --> VER["version.h\n(VERSION_BOOTLOADER 字串)"]
    MAIN --> OTA["esp_ota_ops\n(IDF - OTA 寫入/結束/設定開機)"]
    MAIN --> FLASH["esp_flash\n(IDF - 原始快閃讀寫)"]
    MAIN --> PART["esp_partition\n(IDF - 分割區 尋找/抹除/寫入)"]
```

---

### 開發板支援套件（BSP）

**路徑：** `boards/ESP32_S3_WROOM_CAM/components/bsp/board_init.c`

BSP 刻意保持精簡，因為此開發板沒有顯示器、觸控或編碼器。它對外提供標準的 `board_init.h` API，供韌體的平台層在啟動時呼叫。

#### API 介面

| 符號 | 傳回值 | 說明 |
|---|---|---|
| `board_init()` | `esp_err_t` | 最上層硬體初始化 — 攝影機（選用）、無顯示器 |
| `board_get_name()` | `const char *` | 從 `board_config.h` 傳回 `BOARD_NAME_STR` |
| `board_get_version()` | `const char *` | 從 `board_config.h` 傳回 `BOARD_VERSION_STR` |
| `board_init_usb()` | `esp_err_t` | 啟動 USB serial 任務（`usb_serial_create_task`）— 由 `ESP3D_USB_SERIAL_FEATURE` 把關 |
| `board_deinit_usb()` | `esp_err_t` | 拆除 USB serial 任務 — 由 `ESP3D_USB_SERIAL_FEATURE` 把關 |

#### `board_init()` 邏輯

```mermaid
flowchart LR
    A([board_init]) --> B[esp3d_log 記錄開發板名稱]
    B --> C{ESP3D_CAMERA_FEATURE\n已啟用？}
    C -- 是 --> D[esp32_camera_init\n使用 esp3dCameraConfig]
    D --> E{初始化成功？}
    E -- 否 --> F[esp3d_log_e\n非阻塞，繼續執行]
    E -- 是 --> G
    F --> G
    C -- 否 --> G([return ESP_OK])
```

> **Camera is non-blocking:** A camera init failure does not abort the firmware startup. This allows the firmware to run in degraded mode if the sensor is absent or faulty.

#### 編譯期功能防護

```c
#if ESP3D_USB_SERIAL_FEATURE   // USB serial task management
#if ESP3D_CAMERA_FEATURE       // Camera sensor init
```

這些選項透過 `cmake/features.cmake` 對應到 CMake 的 `OPTION()` 旗標（`USB_SERIAL_SERVICE`、`CAMERA_SERVICE`）。功能管線請見 [Build_Development_Tools](Build_and_Development_Tools.md)。

#### 與顯示型開發板的 BSP 比較

此開發板的 BSP 比具備顯示器的兄弟板簡單許多：

| BSP 函式 | ESP32-S3-WROOM-CAM | pibot_pendant_v1_0 | esp32_3248s035c |
|---|---|---|---|
| `board_init` | 僅攝影機 | 顯示器 + 觸控 + 編碼器 + 蜂鳴器 + 電位計 | 顯示器 + 觸控 |
| `increase_lvgl_tick` | **不存在** | ✓ | ✓ |
| `lvgl_flush_cb` | **不存在** | ✓ | ✓ |
| `touch_read_cb` | **不存在** | ✓ | ✓ |
| `encoder_read_cb` | **不存在** | ✓ | ✗ |
| `board_init_usb` | ✓ | **不存在** | **不存在** |
| 攝影機初始化 | ✓ | **不存在** | **不存在** |

---

### 建置指令碼與變體

**路徑：** `boards/ESP32_S3_WROOM_CAM/build_scripts/`

三個 Python 檔案沿用本儲存庫中所有開發板共用的模式。

#### `build_one.py`

CLI 進入點。接受單一變體名稱，以及選用的旗標。

```
python build_one.py <variant_name> [--clean] [--check]
```

- `--clean` — 移除建置目錄與安裝程式輸出，然後結束
- `--check` — 只執行 `idf.py reconfigure`（僅 CMake），不做完整建置

#### `common.py`

共用的輔助函式。主要職責：

| 函式 | 用途 |
|---|---|
| `build_variant(config)` | 協調 clean → cmake 建置 → 大小報告 → 複製 factory 產物 → 產生 flash map |
| `check_variant(config)` | 只執行 CMake reconfigure（快速的健全性檢查） |
| `copy_factory_artifacts(cmake_args)` | 將 bootloader/partition 二進位檔從 `Factory/installer/ESP3D-FACTORY_16MB/` 複製到該變體的 installer 目錄 |
| `build_config_name(cmake_args)` | 從 CMake 旗標推導出 `ESP32_S3_WROOM_CAM_16MB_<radio>_<firmware>` |
| `generate_flash_map(config)` | 針對 installer 目錄呼叫 `tools/flash_scripts/flash_mgr.py --generate` |
| `_ensure_clean_build_dir(build_dir)` | 若先前是以不同的 `IDF_TARGET` 建置過，則清除建置目錄 |
| `_build_missing_factory(source_dir)` | 當 factory 產物不存在時，自動觸發 factory 建置 |

**IDF_TARGET 強制規定：** 所有建置與檢查指令都會硬性設定 `env["IDF_TARGET"] = "esp32s3"`。即使 shell 環境不同，也能避免選到錯誤的晶片。

**平行建置支援：** `CMAKE_BUILD_PARALLEL_LEVEL` 會由 `build_mgr.py` 傳入的 `--jobs=N` 參數轉傳過來（idf.py 沒有 `-j` 命令列選項）。

#### `variants.py`

定義 `VARIANTS`（主韌體）與 `FACTORY_VARIANTS`（出廠救援）兩個字典，供 `build_one.py` 與上層的 `build_mgr.py` 使用。

```mermaid
graph LR
    subgraph FACTORY_VARIANTS
        FV["factory_16mb\ncwd=Factory/\nbuild_dir=Factory/build/factory_16mb"]
    end
    subgraph VARIANTS
        V1["16mb_wifi_grbl\ncwd=REPO_ROOT\nbuild_dir=build/16mb_wifi_grbl_cam"]
        V2["16mb_wifi_fluidnc\ncwd=REPO_ROOT\nbuild_dir=build/16mb_wifi_fluidnc_cam"]
        V3["16mb_wifi_grblhal\ncwd=REPO_ROOT\nbuild_dir=build/16mb_wifi_grblhal_cam"]
    end
    FV -->|"bootloader 與分割區產物\n複製到 variant installer/"| V1
    FV --> V2
    FV --> V3
```

##### `make_variant_args(*on_flags)`

Generates the CMake argument list for a variant. It starts by turning **all** known board/feature options OFF (to prevent stale CMake cache values leaking across incremental builds), then turns on only the explicitly listed flags:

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

這確保了建置結果具有決定性且可重現，不受本機 CMake 快取狀態的影響。

---

## 快閃記憶體配置

以下配置取自 `Factory/partitions/partitions_16mb.csv`，以及內嵌於 `hooks.c` / `main.c` 中的常數。

```
Address        Size     Label / Purpose
─────────────────────────────────────────────────────────────
0x0000_0000    varies   Bootloader (custom hooks compiled in)
0x000D_000     12 KB    NVS region (0xD000–0xFFFF)
  └─ 0x000F_000  4 KB  ← Bootloader backup sector for otadata
0x0001_0000    8 KB     otadata (2 × 4 KB sectors)
  ├─ 0x0001_0000  4 KB  otadata sector 1
  └─ 0x0001_1000  4 KB  otadata sector 2
  ...
  factory partition      Factory recovery app (this module)
  ota_0 partition        Main firmware slot A
  ota_1 partition        Main firmware slot B (OTA target)
```

### 備份磁區配置（位於 0xF000）

```
Offset   Size     Content
──────────────────────────────────────
0x000    32 B     otadata entry 1 (copy of sector 1)
0x020    32 B     otadata entry 2 (copy of sector 2)
0x040     4 B     Magic: 0xAA55AA55 (valid backup marker)
0x044    rest     0xFF (erased flash)
```

`0xF040` 上的 magic word 是 bootloader 與 factory app 之間的握手訊號：
- **Bootloader** 在完成備份後寫入 magic → 通知 factory app 進行還原
- **Factory app** 讀取 magic、還原各項目，之後寫入 `0x00000000` 使其失效

---

## 開機與救援流程

```mermaid
stateDiagram-v2
    [*] --> PowerOn

    PowerOn --> BootloaderInit : ROM 載入自訂 bootloader

    BootloaderInit --> CheckButton : bootloader_after_init()\nGPIO0 已設定，穩定 100 ms

    CheckButton --> NormalBoot : GPIO0 為 HIGH（未按下）
    CheckButton --> WaitRelease : GPIO0 為 LOW（已按下）

    WaitRelease --> AbortRecovery : 按住超過 5 秒
    WaitRelease --> BackupOtadata : 5 秒內放開

    AbortRecovery --> NormalBoot : 繼續正常開機

    BackupOtadata --> EraseOtadata : 備份已寫入 0xF000
    EraseOtadata --> SoftwareReset : otadata 磁區已抹除

    SoftwareReset --> BootloaderInit : 第二次開機 - otadata 為空

    NormalBoot --> SelectPartition : bootloader 讀取 otadata
    SelectPartition --> FactoryApp : otadata 為空 → 選出 factory
    SelectPartition --> MainFirmware : otadata 有效 → 選出 OTA slot

    FactoryApp --> RestoreOtadata : 讀取 0xF040 的 magic
    RestoreOtadata --> MountSD : otadata 已還原，magic 已失效
    MountSD --> FlashFirmware : 在 SD 上找到 esp3dfw.bin
    MountSD --> Reboot10s : SD 不可用或找不到檔案
    FlashFirmware --> RebootApp : OTA 寫入 + set_boot_partition
    Reboot10s --> MainFirmware : 回到上一個有效的 OTA slot
    RebootApp --> MainFirmware : 開機進入新燒錄的韌體

    MainFirmware --> Running : board_init() → 攝影機 + USB 序列埠
    Running --> [*]
```

---

## 建置變體

All variants share the following base configuration:

| CMake Flag | Value |
|---|---|
| `ESP32_S3_WROOM_CAM` | ON |
| `MEMORY_16_MB` | ON |
| `PSRAM_8_MB` | ON |
| `USB_SERIAL_SERVICE` | ON |
| `WIFI_SERVICE` | ON |
| `ESP3D_AUTHENTICATION` | ON |
| `SD_CARD_SERVICE` | ON |
| `CAMERA_SERVICE` | ON |
| `MDNS_SERVICE` | ON |
| `WEB_SERVICES` | ON |
| `WEBUI_SERVER` | ON |
| `TIME_SERVICE` | ON |
| `UPDATE_SERVICE` | ON |

### 變體矩陣

| Variant Name | `TARGET_FW_*` | Build Dir | Installer Dir |
|---|---|---|---|
| `16mb_wifi_grbl` | `GRBL` | `build/16mb_wifi_grbl_cam` | `installer/ESP32_S3_WROOM_CAM_16MB_wifi_grbl/` |
| `16mb_wifi_fluidnc` | `FLUIDNC` | `build/16mb_wifi_fluidnc_cam` | `installer/ESP32_S3_WROOM_CAM_16MB_wifi_fluidnc/` |
| `16mb_wifi_grblhal` | `GRBLHAL` | `build/16mb_wifi_grblhal_cam` | `installer/ESP32_S3_WROOM_CAM_16MB_wifi_grblhal/` |
| `factory_16mb` | N/A | `Factory/build/factory_16mb` | `Factory/installer/ESP3D-FACTORY_16MB/` |

> **Factory artifacts dependency:** All three main variants require the factory variant to be built first. `common.py::copy_factory_artifacts()` auto-triggers `factory_16mb` if its output directory is absent.

### 功能互動說明

- **Camera + WiFi:** Both run simultaneously. Camera frame buffers are allocated from PSRAM (`MALLOC_CAP_SPIRAM`) to avoid exhausting DRAM.
- **No Bluetooth:** BT is unconditionally excluded by `cmake/sanity_check.cmake`.
- **WebUI available:** `WEBUI_SERVER=ON` enables the embedded web interface over WiFi. SSDP is OFF for this board.
- **CNC link is USB serial:** `USB_SERIAL_SERVICE=ON`. Socket client/server are both OFF. See the WiFi role/CNC transport model in the [architecture overview](Core_Platform_and_Infrastructure.md).

---

## a14 建置變更

- The installer directory name comes from CMake (`cmake/build_config_name.cmake`, which appends the log level `_LOG_<LEVEL>`): `installer_config_name(cmake_args, build_dir)` reads `<build_dir>/build_config_name.txt` and falls back to `build_config_name()` before any configure; `copy_factory_artifacts(cmake_args, build_dir)` uses it too.
- New `16mb_wifi_marlin` variant (Marlin groundwork, `TARGET_FW_MARLIN=ON`, USB serial CNC link, WiFi + WebUI, camera, SD).

---

## 建置說明

### Prerequisites

- ESP-IDF v5.4.3 installed and sourced
- `IDF_PATH` environment variable set (or update in `common.py`)
- Python 3.x

### 建置單一變體

```bash
cd boards/ESP32_S3_WROOM_CAM/build_scripts

# Build FluidNC variant
python build_one.py 16mb_wifi_fluidnc

# Build GRBL variant with a clean first
python build_one.py 16mb_wifi_grbl --clean

# CMake-only sanity check (no compile)
python build_one.py 16mb_wifi_grblhal --check

# Build factory recovery app
python build_one.py factory_16mb
```

### 燒錄

```bash
idf.py -B build/16mb_wifi_fluidnc_cam flash monitor
```

### 透過 SD 卡進行出廠救援

1. 將主韌體二進位檔以 `esp3dfw.bin` 之名複製到 SD 卡根目錄
2. 開機時按住 GPIO0（BOOT 按鈕）
3. 在開發板重置時放開（按下後 5 秒內）
4. factory app 會將 `esp3dfw.bin` 燒錄到 `ota_0` 並重新啟動
5. 成功時，SD 卡上的 `esp3dfw.bin` 會被重新命名為 `esp3dfw.ok`
6. 失敗時，`esp3dfw.bin` 會被重新命名為 `esp3dfw.bad` 以供診斷

---

## 與顯示器開發板的主要差異

此開發板刻意省略了所有帶顯示器開發板都具備的下列子系統：

| 子系統 | 顯示器開發板 | ESP32-S3-WROOM-CAM |
|---|---|---|
| 顯示驅動（SPI/RGB/I80） | 必要 | **無** |
| LVGL 初始化 + tick 計時器 | 必要 | **無** |
| 觸控控制器 | 必要 | **無** |
| bootloader 中的蜂鳴器提示 | pibot_pendant_v1_0 有 | **無** |
| factory app 圖形介面 | 完整選單 + GFX | **僅 UART/USB-CDC** |
| 編碼器／電位器 | pibot_pendant_v1_0 | **無** |
| 攝影機 | 所有顯示器開發板皆無 | **有** |
| USB 序列埠作為主要 CNC 連線 | 少見 | **標準** |
| PSRAM | 其他為 0–4 MB | **8 MB** |

由於沒有 LVGL，[UI Framework & Screens](UI_Framework_and_Screens.md) 子系統完全不會針對此目標編譯。`board_init.c` 不會呼叫 `init_lvgl()`、`increase_lvgl_tick()`，也不會呼叫任何顯示器更新（flush）回呼。

---

## 硬體限制

### 記憶體

| 模式 | 可用 DRAM（約） |
|---|---|
| WiFi 啟用 | 約 75 KB（PSRAM 配置之前） |
| 藍牙 | **不支援** |

攝影機影像緩衝區配置於 PSRAM（`MALLOC_CAP_SPIRAM`）。8 MB 的 PSRAM 空間，讓此開發板在攝影機與網頁工作負載上，比僅有 DRAM 的目標寬裕許多。

### GPIO0 Strapping 注意事項

GPIO0 是 ESP32-S3 的 strapping（綁定）引腳。內部 pull-up 由 bootloader hook（`gpio_ll_pullup_en`）啟用。連接到 GPIO0 的外部電路在開機時不得將其拉為 LOW，除非是要進行出廠救援。

### USB OTG 初始化順序

`board_init_usb()` 與 `board_init()` 是分開呼叫的。平台層必須依序呼叫兩者：

```c
board_init();       // Camera init (non-blocking on failure)
board_init_usb();   // USB serial task start
```

USB OTG 與標準 UART 可以同時輸出 log。

### 建置系統的強制規定

- 每個 `subprocess.run()` 呼叫都將 `IDF_TARGET` 硬性設定為 `esp32s3` — 外部環境變數的覆寫會被忽略。
- `_ensure_clean_build_dir()` 輔助函式會寫入 `.idf_target` 標記檔，並在建置目標不符時清空建置目錄，避免無聲的跨目標污染。

---

## 相關文件

- [pibot_pendant_v1_0_bsp.md](pibot_pendant_v1_0_bsp.md) — 具完整 LVGL 堆疊、含顯示器的參考 BSP
- [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md) — 含蜂鳴器救援提示的 bootloader（比較用）
- [Build_Development_Tools.md](Build_and_Development_Tools.md) — `build_mgr.py`、variant 慣例、`sanity_check.cmake`
- [Communication_Transports.md](Communication_Transports.md) — USB 序列埠、WiFi socket 與 WebSocket 傳輸
- [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md) — GCode 主機、FluidNC / GRBL / grblHAL 目標
- [docs/guides/esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) — 堆積記憶體與碎片化指引
- [docs/features/feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) — 功能相容性矩陣


## 設計文件（儲存庫）

- [攝影機](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/camera.md)
