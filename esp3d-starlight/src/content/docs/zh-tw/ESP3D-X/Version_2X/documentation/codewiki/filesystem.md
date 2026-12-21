---
title: "檔案系統模組"
---

# 檔案系統模組

檔案系統模組為 ESP3D 手控制器韌體提供了一套統一、以路徑為基礎的儲存抽象層。它分為三層——全域路徑路由器、各儲存介面的後端驅動程式，以及平台特定的實作——因此每個取用端（HTTP 處理程式、ESP 命令、CNC 介面畫面、更新服務）都能透過單一且一致的類 POSIX API 來運作，無論資料是存放在內部快閃記憶體還是 SD 卡上。

---

## 目錄

1. [架構總覽](#架構總覽)
2. [第 1 層 — 全域路由器（`ESP3DGlobalFileSystem`）](#第-1-層--全域路由器esp3dglobalfilesystem)
3. [第 2 層 — 後端驅動程式](#第-2-層--後端驅動程式)
   - [快閃記憶體驅動程式（`ESP3DFlash`）](#flash-驅動程式esp3dflash)
   - [SD 卡驅動程式（`ESP3DSd`）](#sd-卡驅動程式esp3dsd)
4. [第 3 層 — 平台實作](#tier-3--平台實作)
   - [快閃記憶體：FatFS](#flashfatfs-esp_flash_fatfscpp)
   - [快閃記憶體：LittleFS](#flashlittlefsesp_flash_littlefscpp)
   - [SD：SPI](#sdspiesp_sd_spicpp)
   - [SD：SDIO](#sdsdioesp_sd_sdiocpp)
5. [路徑慣例](#路徑慣例)
6. [功能旗標與建置選擇](#功能旗標與建置選取)
7. [SD 卡設定](#sd-記憶卡設定)
8. [存取控制與並行處理](#存取控制與並行)
9. [共用 SD（選用）](#共用-sd選填)
10. [資料流程圖](#資料流程圖)
11. [全域實體](#全域實例)
12. [API 參考](#api-參考)
13. [取用端](#取用者)
14. [相關文件](#相關文件)

---

## 架構總覽

```mermaid
graph TD
    subgraph Consumers
        HTTP[HTTP 服務\n處理常式]
        CMD[ESP 指令\n720 / 740 / 780]
        UI[CNC 檔案畫面\ngrbl / fluidnc / grblhal]
        UPD[更新服務]
        TRANS[翻譯服務]
    end

    GFS["globalFs\nESP3DGlobalFileSystem\n（路徑路由器）"]

    subgraph Flash_Backend["Flash 後端"]
        FLH["flashFs  •  ESP3DFlash\nmount: /fs\npartition: flashfs"]
        subgraph Flash_Impl["（編譯時選擇）"]
            FATFS[esp_flash_fatFs.cpp\nESP3D_FATFS_FEATURE]
            LFSF[esp_flash_littleFs.cpp\nESP3D_LITTLEFS_FEATURE]
        end
    end

    subgraph SD_Backend["SD 後端  (ESP3D_SD_CARD_FEATURE)"]
        SD["sd  •  ESP3DSd\nmount: /sd"]
        subgraph SD_Impl["（編譯時選擇）"]
            SPI[esp_sd_spi.cpp\nSD_INTERFACE_TYPE == 0]
            SDIO[esp_sd_sdio.cpp\nSD_INTERFACE_TYPE == 1]
        end
    end

    HTTP & CMD & UI & UPD & TRANS --> GFS
    GFS -->|"/fs/..."| FLH
    GFS -->|"/sd/..."| SD
    FLH --> FATFS
    FLH --> LFSF
    SD --> SPI
    SD --> SDIO
```

本模組遵循嚴格的關注點分離原則：

| 層級 | 類別 | 檔案 | 職責 |
|------|------|------|------|
| 1 | `ESP3DGlobalFileSystem` | `esp3d_globalfs.h/.cpp` | 檢查路徑首碼，路由至正確的後端 |
| 2a | `ESP3DFlash` | `esp3d_flash.h` | Flash 生命週期、狀態、POSIX API |
| 2b | `ESP3DSd` | `esp3d_sd.h` | SD 生命週期、狀態、看門狗、POSIX API |
| 3a | *（FatFS 實作）* | `flash/esp_flash_fatFs.cpp` | 透過 `esp_vfs_fat` 進行掛載／卸載／操作 + 磨損均衡 |
| 3a | *（LittleFS 實作）* | `flash/esp_flash_littleFs.cpp` | 透過 `esp_littlefs` 進行掛載／卸載／操作 |
| 3b | *（SPI 實作）* | `sd/esp_sd_spi.cpp` | 透過 `sdspi` + `esp_vfs_fat` 存取 SD |
| 3b | *（SDIO 實作）* | `sd/esp_sd_sdio.cpp` | 透過 `sdmmc` + `esp_vfs_fat` 存取 SD |

---

## 第 1 層 — 全域路由器（`ESP3DGlobalFileSystem`）

**檔案：** `main/modules/filesystem/esp3d_globalfs.h` / `esp3d_globalfs.cpp`  
**全域實體：** `globalFs`

`ESP3DGlobalFileSystem` 是一層輕量的路徑路由層。它對外提供與後端驅動程式相同的類 POSIX API，但會透過檢查路徑首碼，將每一次呼叫解析到正確的後端。

### 路徑解析

```mermaid
flowchart LR
    path([路徑參數]) --> pfx{前綴？}
    pfx -->|"/fs/..."| FLASH["flashFs\n(strip /fs prefix)"]
    pfx -->|"/sd/..."| SDCARD["sd\n(strip /sd prefix)"]
    pfx -->|"/"| ROOT["virtual root\n(in-memory dirent)"]
    pfx -->|其他| ERR["傳回 NULL / false"]
```

`getFSType(const char *path)` 是透過將路徑與 `rootDirsHeaders[]` 進行比對，來實作這個邏輯：

```c
const char *rootDirsHeaders[] = { "/fs/", "/sd/" };   // ESP3D_FLASH_FS_HEADER, ESP3D_SD_FS_HEADER
```

當路由至後端時，前置路徑會被剝離——也就是說，`/fs/config.ini` 在轉發給 `flashFs` 之前會變成 `/config.ini`。

### 虛擬根目錄（`/`）

虛擬根目錄會將所有已掛載的子檔案系統呈現為目錄項目，而不會更動實際的儲存體。路由器只持有單一靜態的 `DIR _rootDir` 與 `dirent _rootEntry` 配對；對於多個同時呼叫根目錄 `opendir` 的情況，它並非並行安全，但這是可以接受的，因為韌體永遠不會同時由一個以上的任務來列出根目錄。

```
/ (virtual root)
├── fs/    →  flashFs  (always present)
└── sd/    →  sd       (only when ESP3D_SD_CARD_FEATURE)
```

DIR 項目在內部是以唯一的標記常數來識別，讓 `closedir` / `readdir` / `rewinddir` 知道要分派給哪個後端：

| 常數 | 值 | 後端 |
|---|---|---|
| `GLOBAL_ROOT_DIR_ID` | 8888 | 虛擬根目錄 |
| `GLOBAL_FLASH_DIR_ID` | 1111 | `flashFs` |
| `GLOBAL_SD_DIR_ID` | 2222 | `sd` |

---

## 第 2 層 — 後端驅動程式

兩種後端驅動程式共用完全相同的公開 API 介面；差異在於其生命週期的運作方式。

### Flash 驅動程式（`ESP3DFlash`）

**檔案：** `main/modules/filesystem/esp3d_flash.h`  
**全域實體：** `flashFs`  
**掛載點：** `/fs`  
**分割區標籤：** `flashfs`

#### 狀態機

```mermaid
stateDiagram-v2
    [*] --> idle: begin() / mount() 成功
    idle --> busy: accessFS()
    busy --> idle: releaseFS()（巢狀 = 0）
    busy --> busy: accessFS() 巢狀
    idle --> unknown: 錯誤
    unknown --> idle: mount() 重試
```

| 狀態 | 含義 |
|---|---|
| `idle` | 已掛載，無作用中的存取者 |
| `busy` | 一個或多個呼叫者位於 `accessFS()` / `releaseFS()` 區塊內 |
| `unknown` | 初始化失敗 |

`_access_nesting` 是一個 `uint16_t` 計數器，可允許同一子系統巢狀呼叫 `accessFS()`。`releaseFS()` 會將其遞減；只有當計數器歸零時，檔案系統才會轉回 `idle`。

#### 主要方法

| 方法 | 說明 |
|---|---|
| `begin()` | 掛載並快取空間資訊；具冪等性 |
| `mount()` | 呼叫編譯時所選定的 VFS 後端 |
| `unmount()` | 先呼叫 `onBeforeUnmount()`，再解除註冊 VFS |
| `format()` | 解除掛載、格式化分割區、重新掛載 |
| `accessFS()` | 遞增 `_access_nesting`；封鎖並行的解除掛載 |
| `releaseFS()` | 遞減 `_access_nesting` |
| `getSpaceInfo()` | 回傳總計／已用／可用位元組數；除非 `refreshStats=true`，否則會快取結果 |

---

### SD 卡驅動程式（`ESP3DSd`）

**檔案：** `main/modules/filesystem/esp3d_sd.h`  
**全域實體：** `sd`  
**掛載點：** `/sd`  
**格式：** FAT（透過 `esp_vfs_fat`）

#### 狀態機

```mermaid
stateDiagram-v2
    [*] --> not_present: begin() - 找不到卡片
    [*] --> idle: begin() + mount() 正常
    not_present --> idle: accessFS() + mount() 成功
    idle --> busy: accessFS()
    busy --> idle: releaseFS()
    idle --> not_present: 卡片已移除 / unmount()
    idle --> unknown: 嚴重錯誤
```

| 狀態 | 含義 |
|---|---|
| `idle` | 已掛載,無作用中的存取者 |
| `not_present` | 卡片不存在或未掛載 |
| `busy` | 作用中的存取者佔用匯流排 |
| `unknown` | 無法復原的錯誤 |

#### 看門狗

`ESP3DSd` 會維護一個取得時間戳記(`_acquireTimestamp`)。任何長時間保持檔案開啟的操作——例如工作暫停期間的 GCode 串流——都會呼叫 `refreshWatchdog()` 來重新計時。若看門狗逾時而未獲得更新,驅動程式可以強制釋放 SD 卡,讓其他子系統能夠存取。此設計在 [GCode 主機串流流程](gcode_host.md) 中有特別考量。

#### 互斥鎖

所有狀態轉換——`accessFS()`、`releaseFS()`、看門狗重設,以及共用 SD 卡的移交——都由 `pthread_mutex_t _state_mutex` 序列化。這使得 `ESP3DSd` 可以安全地從不同核心上運行的不同 FreeRTOS 任務中呼叫。

#### 關鍵方法(共用 API 之外)

| 方法 | 說明 |
|---|---|
| `configure(config)` | 注入主機板專用的 `esp3d_sd_config_t` |
| `begin()` | 初始化 SPI 匯流排或 SDIO 主機;**不會**掛載 |
| `getSPISpeedDivider()` | 傳回目前的 SPI 速度分頻值 |
| `setSPISpeedDivider()` | 在執行階段調整 SPI 時鐘分頻值 |
| `refreshWatchdog()` | 重新計時存取看門狗 |

---

## Tier 3 — 平台實作

Tier 3 檔案針對特定的硬體介面實作 `ESP3DFlash` 或 `ESP3DSd` 的方法。每種儲存介質只有一種實作會被編譯進韌體,並由前置處理器條件編譯控制。

### Flash:FatFS (`esp_flash_fatFs.cpp`)

**條件編譯:** `#if ESP3D_FATFS_FEATURE`

使用 ESP-IDF 的磨損均衡 + FAT 堆疊:

```
esp_vfs_fat_spiflash_mount_rw_wl()  →  wl_handle_t  →  standard VFS calls
```

- 分割區標籤：`flashfs` 分割區上的 `"flashfs"`
- 最大路徑長度：`CONFIG_FATFS_MAX_LFN`
- 空間資訊：透過 `f_getfree("0:", ...)`
- 格式化：`esp_vfs_fat_spiflash_format_rw_wl()`，之後重新掛載

### Flash：LittleFS（`esp_flash_littleFs.cpp`）

**Guard：** `#if ESP3D_LITTLEFS_FEATURE`

使用 ESP-IDF 的 LittleFS 移植版本：

```
esp_vfs_littlefs_register()  →  standard VFS calls
```

- 相同的分割區標籤 `"flashfs"`、相同的掛載點 `/fs`
- `grow_on_mount = true` — 首次開機時會擴展至分割區可用空間
- 最大路徑長度：`CONFIG_LITTLEFS_OBJ_NAME_LEN`
- 空間資訊：透過 `esp_littlefs_info()`

兩種 flash 實作共用一個本地的 `flash_vfs_path()` 輔助函式，用於正規化傳入的路徑，避免呼叫端傳入完整 VFS 路徑（例如 `/fs/config.ini`）而非相對路徑時產生重複前綴的錯誤。

### SD：SPI（`esp_sd_spi.cpp`）

**條件編譯：** `#if SD_INTERFACE_TYPE == 0`

```
spi_bus_initialize()  →  esp_vfs_fat_sdspi_mount()  →  standard VFS calls
```

- SPI 主機由 `_config->spi.host` 選擇（SPI2 / SPI3）
- 速度：`_config->freq / 1000 / speed_divider` kHz — 除頻值於執行期透過 `ESP3DSettings` 從 NVS 載入
- `disk_status_check_enable = true` — 有助於偵測未卸載就抽出的記憶卡
- 每次 `open()` 與 `readdir()` 都會呼叫 `_resetWatchdog()`

### SD：SDIO（`esp_sd_sdio.cpp`）

**守衛：** `#if SD_INTERFACE_TYPE == 1`

```
sdmmc_host (SDMMC_HOST_DEFAULT)  →  esp_vfs_fat_sdmmc_mount()  →  standard VFS calls
```

- 在具有 GPIO matrix 的晶片上（例如 ESP32-S3）：CLK/CMD/D0–D3 可透過 `_config->sdio.*` 自由指派
- 1-bit 或 4-bit 匯流排寬度，透過 `_config->sdio.bit_width` 設定
- 預設啟用 `SDMMC_SLOT_FLAG_INTERNAL_PULLUP`

---

## 路徑慣例

| 路徑 | 解析為 | 備註 |
|---|---|---|
| `/` | 虛擬根目錄 | 列出 `fs/`，並視情況列出 `sd/` |
| `/fs` | `flashFs.mount_point()` | Flash 根目錄 |
| `/fs/config.ini` | Flash 檔案 | 呼叫後端前會先移除前置路徑 |
| `/sd` | `sd.mount_point()` | SD 卡根目錄 |
| `/sd/job.nc` | SD 檔案 | 呼叫後端前會先移除前置路徑 |

**前置路徑移除細節：** `&path[strlen(ESP3D_FLASH_FS_HEADER) - 1]` —— 其中的 `- 1` 會保留前導 `/`，讓後端收到如 `/config.ini` 的絕對 POSIX 路徑，而非單獨的 `config.ini`。

---

## 功能旗標與建置選取

```mermaid
graph LR
    subgraph CMake["CMakeLists.txt / sdkconfig"]
        F1[ESP3D_FATFS_FEATURE]
        F2[ESP3D_LITTLEFS_FEATURE]
        F3[ESP3D_SD_CARD_FEATURE]
        F4[SD_INTERFACE_TYPE]
        F5[ESP3D_SD_SHARED_FEATURE]
    end

    F1 -->|ON| FATFS[FatFS 快閃實作]
    F2 -->|ON| LFS[LittleFS 快閃實作]
    F3 -->|ON| SDENA[SD 後端已編入]
    F4 -->|0| SPI[SPI SD 實作]
    F4 -->|1| SDIO[SDIO SD 實作]
    F5 -->|ON| SHARED[共用匯流排協調]
```

> ⚠️ `ESP3D_FATFS_FEATURE` 與 `ESP3D_LITTLEFS_FEATURE` 互斥——每次建置只能啟用其中一個。建置系統會透過 `cmake/sanity_check.cmake` 強制執行此規則。

---

## SD 記憶卡設定

`esp3d_sd_config_t`（定義於 `esp3d_sd_config.h`）是一個以 union 為基礎的結構，用單一記憶體佈局同時涵蓋兩種介面，在記憶體受限的 ESP32 上可節省 RAM：

```c
typedef struct {
    uint8_t    interface_type;   // 0 = SPI, 1 = SDIO
    gpio_num_t detect_pin;       // GPIO_NUM_NC if unused
    uint8_t    detect_value;     // 0 = active-low, 1 = active-high
    uint32_t   freq;             // Hz  (e.g. 20 000 000 for SPI)
    union {
        struct {
            gpio_num_t mosi, miso, clk, cs;
            uint8_t    host;           // SPI2_HOST / SPI3_HOST
            uint8_t    speed_divider;  // runtime-adjustable via ESP3DSettings
            int        max_transfer_sz;
            uint32_t   allocation_size;
        } spi;
        struct {
            gpio_num_t cmd, clk, d0, d1, d2, d3;
            uint8_t    bit_width;      // 1 or 4
        } sdio;
    };
} esp3d_sd_config_t;
```

每個支援的開發板的 BSP 層（`boards/<board>/components/bsp/board_init.c`）會填入此結構，並在 `board_init()` 期間呼叫 `sd.configure(&config)`。關於各開發板專用的引腳指派，請參閱 [bsp_board_initialization.md](bsp_board_initialization.md)。

---

## 存取控制與並行

這兩種後端分別採用適合其硬體特性的同步策略。

### Flash 存取（巢狀計數器）

```mermaid
sequenceDiagram
    participant A as 任務 A
    participant B as 任務 B（例如 HTTP 上傳）
    participant F as flashFs

    A->>F: accessFS()   → _access_nesting = 1
    B->>F: accessFS()   → _access_nesting = 2
    A->>F: releaseFS()  → _access_nesting = 1
    B->>F: releaseFS()  → _access_nesting = 0（閒置）
```

Flash 使用 `uint16_t _access_nesting` 計數器而非互斥鎖（mutex）。其前提是 flash 的 VFS 操作在 POSIX 層各自具備原子性，而呼叫端會在更高層級進行協調。

### SD 存取（互斥鎖 + 看門狗）

```mermaid
sequenceDiagram
    participant GH as GCode Host 任務
    participant UI as UI 任務
    participant SD as sd（ESP3DSd）

    GH->>SD: accessFS()  [互斥鎖鎖定 → state = busy]
    GH->>SD: open("job.nc")
    loop 工作暫停期間
        GH->>SD: refreshWatchdog()
    end
    GH->>SD: close(fd)
    GH->>SD: releaseFS()  [state = idle，互斥鎖解鎖]
    UI->>SD: accessFS()  [現在成功]
```

`pthread_mutex_t _state_mutex` 可確保所有狀態轉換、看門狗重設以及共用 SD 的交接作業都具原子性,即使是在不同核心上的 FreeRTOS 任務之間也是如此。

---

## 共用 SD(選填)

部分開發板會由 ESP32 與外部 MCU(例如 CNC 控制器板)共用 SD 匯流排。當啟用 `ESP3D_SD_SHARED_FEATURE` 時,`ESP3DSd` 會在標準存取模型之上加入一個三狀態擁有權狀態機:

```mermaid
stateDiagram-v2
    MCU_OWNS --> ACQUIRING: 已要求 accessFS()
    ACQUIRING --> ESP_OWNS: MCU 已確認匯流排已釋放
    ESP_OWNS --> MCU_OWNS: releaseFS() - MCU 已重新掛載
```

| 共用狀態 | 說明 |
|---|---|
| `MCU_OWNS` | 外部 MCU 持有匯流排使用權；ESP32 必須等候 |
| `ACQUIRING` | 交接進行中；等候 MCU 的確認訊號 |
| `ESP_OWNS` | ESP32 擁有 SD 卡的專屬存取權 |

BSP 會透過 `setMCUBusyCallback()`、`setMCUReleaseCallback()` 與 `setMCURemountCallback()` 註冊三個回呼函式，讓驅動程式能在存取匯流排之前輪詢 MCU 並協調交接。

完整的通訊協定規格，請參閱 [esp3d.io/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md) 中所引用的 `shared_sd_mechanism` 文件。

---

## 資料流程圖

### 檔案讀取（例如從 SD 串流輸出 GCode 工作）

```mermaid
sequenceDiagram
    participant GH as GCode 主機
    participant GFS as globalFs
    participant SD as sd (ESP3DSd)
    participant VFS as ESP-IDF VFS / FAT

    GH->>GFS: accessFS("/sd/job.nc")
    GFS->>SD: accessFS(sd, "/sd/job.nc")
    SD-->>GFS: OK（已持有互斥鎖，state = busy）
    GH->>GFS: open("/sd/job.nc", "r")
    GFS->>SD: open("/job.nc", "r")
    SD->>VFS: fopen("/sd/job.nc", "r")
    VFS-->>SD: FILE*
    SD-->>GFS: FILE*
    GFS-->>GH: FILE*
    loop 讀取行
        GH->>SD: refreshWatchdog()
        GH->>VFS: fgets / fread
    end
    GH->>GFS: close(fd, "/sd/job.nc")
    GFS->>SD: close(fd)
    GH->>GFS: releaseFS("/sd/job.nc")
    GFS->>SD: releaseFS()  [state = idle]
```

### Flash 掛載順序

```mermaid
sequenceDiagram
    participant MAIN as app_main / ESP3DX::begin()
    participant FL as flashFs (ESP3DFlash)
    participant IDF as ESP-IDF VFS

    MAIN->>FL: begin()
    FL->>FL: mount()
    alt ESP3D_FATFS_FEATURE
        FL->>IDF: esp_vfs_fat_spiflash_mount_rw_wl()\n"flashfs" 分割區 → /fs
        IDF-->>FL: OK + wl_handle
    else ESP3D_LITTLEFS_FEATURE
        FL->>IDF: esp_vfs_littlefs_register()\n"flashfs" 分割區 → /fs
        IDF-->>FL: OK
    end
    FL->>FL: getSpaceInfo() - 快取初始統計資料
    FL-->>MAIN: true (_mounted = true,_started = true)
```

---

## 全域實例

| 符號 | 類型 | 標頭檔 | 說明 |
|---|---|---|---|
| `flashFs` | `ESP3DFlash` | `esp3d_flash.h` | 內部 flash 檔案系統，一律存在 |
| `sd` | `ESP3DSd` | `esp3d_sd.h` | SD 卡檔案系統，當 `ESP3D_SD_CARD_FEATURE` 時編入 |
| `globalFs` | `ESP3DGlobalFileSystem` | `esp3d_globalfs.h` | 路徑路由 facade——所有呼叫端的首選進入點 |

三者皆為靜態配置的檔案層級物件——執行期間不會進行堆積配置。

---

## API 參考

這三個物件（`globalFs`、`flashFs`、`sd`）都提供相同的核心類 POSIX 介面。呼叫端應一律優先使用 `globalFs`，讓路徑路由保持透明。

### 生命週期

| 方法 | Flash | SD | 備註 |
|---|---|---|---|
| `begin()` | ✅ | ✅ | 初始化並掛載 |
| `mount()` | ✅ | ✅ | （重新）掛載檔案系統 |
| `unmount()` | ✅ | ✅ | 寫回並卸離 VFS |
| `isMounted()` | ✅ | ✅ | 回傳 `_mounted` 旗標 |
| `format()` | ✅ | ❌ | 低階格式化後重新掛載（僅限 flash） |
| `configure(cfg)` | ❌ | ✅ | 僅限 SD——在 `begin()` 之前注入開發板引腳設定 |

### 存取控制

| 方法 | 說明 |
|---|---|
| `accessFS(path)` | 要求獨占或巢狀存取；一律必須與 `releaseFS` 成對使用 |
| `releaseFS(path)` | 釋放要求；當巢狀層數歸零時，狀態轉為 `idle` |
| `getState()` | 回傳 `ESP3DFsState` 或 `ESP3DSdState` |
| `refreshWatchdog()` | 僅限 SD——在長時間的檔案操作期間延長持有時間 |

### 儲存空間資訊

| 方法 | 說明 |
|---|---|
| `getSpaceInfo(total, used, free, refresh)` | 可用／已用／剩餘位元組數；除非 `refresh = true`，否則使用快取 |
| `getFileSystemName()` | 可讀的名稱：`"LittleFS"`、`"FatFS"`、`"SDFat native"` |
| `maxPathLength()` | 此檔案系統的最大檔名／路徑長度 |
| `mount_point()` | 回傳 `"/fs"` 或 `"/sd"` |
| `getFSType(path)` | 回傳 `ESP3DFileSystemType` 列舉值 |

### 檔案與目錄操作

| 方法 | 說明 |
|---|---|
| `open(path, mode)` | 相當於 `fopen` → `FILE*` |
| `close(fd)` / `close(fd, path)` | 相當於 `fclose`（globalFs 需要 `path` 來路由此呼叫） |
| `exists(path)` | `stat` + 檢查 → `bool` |
| `remove(path)` | `unlink` → `bool` |
| `rename(oldpath, newpath)` | 移動／重新命名（僅限同一檔案系統；跨檔案系統的重命名會被拒絕） |
| `mkdir(path)` | 建立目錄 |
| `rmdir(path)` | 移除空目錄 |
| `stat(path, &st)` | POSIX `stat` → `int` |
| `opendir(path)` | `opendir` → `DIR*` |
| `closedir(dir)` | `closedir` → `int` |
| `readdir(dir)` | `readdir` → `dirent*` |
| `rewinddir(dir)` | 將目錄串流重設到開頭 |

---

## 取用者

| 取用者模組 | 存取內容 | 路徑首碼 |
|---|---|---|
| [Network_&_Web_Services.md](Network_and_Web_Services.md) — flash 檔案處理常式 | 透過 HTTP 提供 flash 上檔案的下載／上傳／刪除 | `/fs/` |
| [Network_&_Web_Services.md](Network_and_Web_Services.md) — SD 檔案處理常式 | 提供 SD 上 GCode 與設定的下載／上傳／刪除 | `/sd/` |
| [Network_&_Web_Services.md](Network_and_Web_Services.md) — WebDAV 處理常式 | PROPFIND 目錄清單 | 兩者 |
| [esp3d_commands.md](esp3d_commands.md) — ESP720 | Flash 檔案清單與操作 | `/fs/` |
| [esp3d_commands.md](esp3d_commands.md) — ESP740 | SD 檔案清單與操作 | `/sd/` |
| [esp3d_commands.md](esp3d_commands.md) — ESP780 | 全域檔案系統清單 | `/` |
| [Storage_&_Configuration.md](Storage_and_Configuration.md) — Update Service | 從 SD 讀取韌體映像與 UI 資源 | `/sd/` |
| [translations.md](translations.md) — Translation Service | 載入 `.lng` 語言包資料 | `/fs/` 或 `/sd/` |
| [gcode_host.md](gcode_host.md) — GCode Host | 串流 `.nc` 作業檔案 | `/sd/` |
| [grbl_module.md](grbl_module.md)、[fluidnc_module.md](fluidnc_module.md)、[grblhal_module.md](grblhal_module.md) — File Screens | 瀏覽、啟動、刪除、重新命名作業 | `/sd/` |
| [cnc_shared.md](cnc_shared.md) — Macro Manager | 保存巨集定義 | `/fs/` |
| SD 紀錄後端 | 將紀錄寫入 SD 上的檔案 | `/sd/` |

---

## 相關文件

- [Storage_&_Configuration.md](Storage_and_Configuration.md) — 上層模組：更新服務、設定檔、感測器
- [gcode_host.md](gcode_host.md) — GCode host：如何取得 SD 存取權並串流作業檔案
- [cnc_gcode_host_flow.md](cnc_gcode_host_flow.md) — 串流工作暫停時的看門狗互動
- [bsp_board_initialization.md](bsp_board_initialization.md) — 在 `board_init.c` 中設定之各開發板的 SD 引腳指派
- [Hardware_Peripheral_Drivers.md](Hardware_Peripheral_Drivers.md) — SD 後端所使用的低階 SPI / SDIO 匯流排驅動程式
- [Core_Platform_&_Infrastructure.md](Core_Platform_and_Infrastructure.md) — `ESP3DSettings` NVS（儲存 SPI 速度分頻器）；`ESP3DX::begin()`（會呼叫 `flashFs.begin()`）
- [esp3d_log.md](esp3d_log.md) — 透過此模組寫入的 SD 紀錄後端


## 設計文件（儲存庫）

- [ESP32_Flash_Conflict_Management](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ESP32_Flash_Conflict_Management.md)
