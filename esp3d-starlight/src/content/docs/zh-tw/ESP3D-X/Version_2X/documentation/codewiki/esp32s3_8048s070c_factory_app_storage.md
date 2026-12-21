---
title: "esp32s3_8048s070c_factory_app_storage"
---

# esp32s3_8048s070c_factory_app_storage

## 簡介

`esp32s3_8048s070c_factory_app_storage` 模組是 **ESP32-S3 8048S070C** 開發板(800×480、7.0 吋電容式觸控面板)上 Factory 還原應用的 SD 卡儲存層。它將 ESP-IDF 的 VFS FAT(建基於 SDSPI 之上)封裝成僅含兩個函式的精簡 API —— `sdcard_mount` / `sdcard_unmount` —— 供量產應用的主邏輯在需要從 SD 卡讀取韌體二進位檔或 UI 資源映像檔時呼叫。

本模組刻意將職責範圍維持在最小。它只負責 SPI 匯流排設定、卡控代(handle)生命週期以及 VFS 註冊。檔案 I/O、OTA 燒錄與進度回報一律由上層模組 [`esp32s3_8048s070c_factory_app_main`](esp32s3_8048s070c_factory_app_main.md) 處理。

---

## 模組在量產應用中的位置

量產應用在父模組 `esp32s3_8048s070c_factory_app` 之下劃分為五個同階子模組。儲存模組是唯一負責持久性大量儲存(persistent mass storage)的模組:

```mermaid
graph TD
    FAP["esp32s3_8048s070c_factory_app"]

    FAP --> MAIN["esp32s3_8048s070c_factory_app_main<br/>（main.c - 流程調度、OTA、選單）"]
    FAP --> DISP["esp32s3_8048s070c_factory_app_display<br/>（gfx.c - 幀緩衝區、繪圖基元）"]
    FAP --> INPUT["esp32s3_8048s070c_factory_app_input<br/>（按鈕、編碼器、觸控、蜂鳴器）"]
    FAP --> STORE["esp32s3_8048s070c_factory_app_storage<br/>（sdcard.c - SPI SD 掛載／卸載） ◀ 目前模組"]
    FAP --> TOOLS["esp32s3_8048s070c_factory_app_tools<br/>（flash_all.py、flash_factory.py、……）"]

    style STORE fill:#2d5a27,color:#fff,stroke:#5a9e50
```

**main** 韌體所使用的 BSP 層（LVGL 任務、觸控、顯示更新）位於同層模組 [`esp32s3_8048s070c_bsp`](esp32s3_8048s070c_bsp.md)；該段程式碼在出廠應用執行期間**不會**作用。

---

## 原始檔案

| 檔案 | 角色 |
|---|---|
| `boards/esp32s3_8048s070c/Factory/main/sdcard.c` | 實作 — SPI bus 初始化、VFS FAT 掛載、卡控制代碼生命週期 |
| `boards/esp32s3_8048s070c/Factory/main/sdcard.h` | 公開標頭檔 — 宣告 `sdcard_mount()` 與 `sdcard_unmount()` |
| `boards/esp32s3_8048s070c/Factory/main/hw_config.h` | 供 `sdcard.c` 使用的引腳與 bus 常數 |
| `boards/esp32s3_8048s070c/Factory/main/factory_log.h` | `FACTORY_LOGD` 巨集 + `factory_log_silence_sd_stack()` |

---

## 硬體設定

所有與 SD 相關的常數都定義在 `hw_config.h` 中，並在編譯時期由 `sdcard.c` 使用。執行時期不會進行引腳選擇。

### SPI 引腳指派

| 訊號 | GPIO | 方向 |
|---|---|---|
| `SD_MOSI` | GPIO 11 | 主機 → 卡 |
| `SD_MISO` | GPIO 13 | 卡 → 主機 |
| `SD_CLK`  | GPIO 12 | 時鐘 |
| `SD_CS`   | GPIO 10 | 晶片選取（低電位有效） |

### Bus 與掛載常數

| 常數 | 值 | 說明 |
|---|---|---|
| `SD_SPI_HOST` | `SPI2_HOST` | ESP-IDF SPI 週邊識別碼 |
| `SD_FREQ_KHZ` | `20000`（20 MHz） | SD 傳輸的最大 SPI 時鐘 |
| `SD_MOUNT_POINT` | `"/sdcard"` | 供 POSIX 檔案存取的 VFS 掛載路徑 |

> **SPI bus 共用注意事項：**在出廠應用中，SPI bus（`SPI2_HOST`）完全專屬提供給 SD 卡使用。7 吋面板使用的是 **16 位元並行 RGB 介面**（EK9716 驅動），而非 SPI——因此在此開發板上，顯示器與 SD 卡之間不會發生 bus 衝突。關於 EK9716 並行 bus 的設定，請參見 [`esp32s3_8048s070c_factory_app_display`](esp32s3_8048s070c_factory_app_display.md)。

---

## 架構：分層與相依性

```mermaid
graph TD
    MAIN["量產 App 主程式\n(main.c)"]

    subgraph StorageModule["esp32s3_8048s070c_factory_app_storage"]
        SDAPI["sdcard_mount() / sdcard_unmount()"]
        STATE["靜態狀態\ncard: sdmmc_card_t*\nspi_bus_inited: bool"]
    end

    subgraph ESPIDF["ESP-IDF 驅動程式"]
        SDSPI["driver/sdspi_host\n(SPI↔SD 通訊協定)"]
        SPIDRV["driver/spi_common\n(SPI2_HOST 匯流排)"]
        VFS["esp_vfs_fat\n(SD 上的 FAT → POSIX VFS)"]
        SDMMC["sdmmc_cmd\n(卡片資訊 / sdmmc_card_t)"]
    end

    HW["SD 卡硬體\nGPIO 10/11/12/13"]
    HWCFG["hw_config.h\n引腳＋頻率常數"]

    MAIN -->|"sdcard_mount()\nsdcard_unmount()"| SDAPI
    SDAPI --> STATE
    SDAPI --> SDSPI
    SDAPI --> SPIDRV
    SDAPI --> VFS
    SDAPI --> SDMMC
    SPIDRV --> HW
    HWCFG -.->|"編譯時期常數"| SDAPI
```

---

## API 參考

### `sdcard_mount()`

```c
esp_err_t sdcard_mount(void);
```

透過程式設計介面（SPI）將 SD 卡掛載至 VFS 路徑 `/sdcard`。

**行為：**
- 若卡片已經掛載（`card != NULL`），則立即回傳 `ESP_OK`——具冪等性，可安全地多次呼叫。
- 若本次工作階段的 SPI 匯流排（`SPI2_HOST`）尚未初始化，則使用 `hw_config.h` 中的引腳常數呼叫 `spi_bus_initialize()`，並設定內部的 `spi_bus_inited` 旗標。
- 使用 `SD_CS` 與 `SD_SPI_HOST` 設定 SDSPI 裝置插槽。
- 使用 `SD_FREQ_KHZ`（最高 20 MHz）設定主機。
- 透過 `esp_vfs_fat_sdspi_mount()` 進行掛載，其參數為：
  - `format_if_mount_failed = false`——出廠應用程式永不格式化 SD 卡。
  - `max_files = 4`——保守的上限；在燒錄作業期間，同一時間只會開啟一個檔案。
  - `disk_status_check_enable = true`——啟用卡片插入偵測。
- 成功時，會記錄卡片資訊（僅在設定 `FACTORY_LOG_LEVEL` 時）。

**回傳值：** 成功時回傳 `ESP_OK`，否則回傳失敗的 ESP-IDF 呼叫所傳回的 `esp_err_t` 錯誤碼。

---

### `sdcard_unmount()`

```c
void sdcard_unmount(void);
```

將 SD 卡從 VFS 卸載。

**行為：**
- 呼叫 `esp_vfs_fat_sdcard_unmount(SD_MOUNT_POINT, card)`，並將 `card` 控制代碼設為 `NULL`。
- **不会反初始化 SPI 匯流排。** 匯流排控制代碼刻意在掛載／卸載週期之間保持存活，以避免干擾其他 SPI 週邊裝置。請參見下方的 [Design Decisions](#設計決策)。

---

## 內部狀態

此模組使用兩個檔案層級（static）變數：

| 變數 | 型別 | 初始值 | 說明 |
|---|---|---|---|
| `card` | `sdmmc_card_t *` | `NULL` | 已掛載 SD 卡的控制代碼。`NULL` 表示未掛載。 |
| `spi_bus_inited` | `bool` | `false` | 追蹤 `spi_bus_initialize()` 是否已被呼叫。可防止後續掛載呼叫時重覆初始化。 |

---

## 資料流：掛載與檔案操作時序

下圖顯示從 factory-app 選單動作，經由此模組到 SD 卡硬體，再回到 OTA 寫入路徑的完整流程：

```mermaid
sequenceDiagram
    participant MAIN as main.c<br/>（工廠應用程式主程式）
    participant SD as sdcard.c<br/>（此模組）
    participant SPIDRV as SPI 驅動程式<br/>（SPI2_HOST）
    participant VFS as ESP-IDF VFS FAT
    participant CARD as SD 卡硬體

    Note over MAIN: 使用者選擇 'SD → app0'

    MAIN->>SD: sdcard_mount()
    alt 卡片已掛載
        SD-->>MAIN: ESP_OK（立即返回）
    else 首次掛載
        SD->>SPIDRV: spi_bus_initialize(SPI2_HOST, bus_cfg)
        SPIDRV-->>SD: ESP_OK
        SD->>VFS: esp_vfs_fat_sdspi_mount("/sdcard", ...)
        VFS->>CARD: SPI 初始化 + CMD0/CMD8/ACMD41 序列
        CARD-->>VFS: 卡片就緒
        VFS-->>SD: ESP_OK + sdmmc_card_t*
        SD-->>MAIN: ESP_OK
    end

    MAIN->>VFS: fopen("/sdcard/esp3dfw.bin", "rb")
    VFS-->>MAIN: FILE*

    loop 以 1 KB 區塊讀取
        MAIN->>VFS: fread(buf, 1, 1024, fw_file)
        VFS->>CARD: SPI 讀取
        CARD-->>VFS: 資料
        VFS-->>MAIN: 已讀取位元組數
        MAIN->>MAIN: esp_ota_write(ota_handle, buf, len)
        MAIN->>MAIN: draw_progress(percent)
    end

    MAIN->>VFS: fclose(fw_file)
    MAIN->>SD: sdcard_unmount()
    SD->>VFS: esp_vfs_fat_sdcard_unmount("/sdcard", card)
    VFS-->>SD: 完成
    SD->>SD: card = NULL
    Note over SD: SPI 匯流排保持作用中（spi_bus_inited=true）
    SD-->>MAIN: (void)
```

---

## 狀態機

```mermaid
stateDiagram-v2
    [*] --> Uninitialized : 上電／重設

    Uninitialized --> BusReady : spi_bus_initialize() 成功\n(spi_bus_inited = true)
    Uninitialized --> Uninitialized : spi_bus_initialize() 失敗\n(將錯誤回傳給呼叫者)

    BusReady --> Mounted : esp_vfs_fat_sdspi_mount() 成功\n(card != NULL)
    BusReady --> BusReady : 掛載失敗\n(card 維持 NULL，回傳錯誤)

    Mounted --> Mounted : 再次呼叫 sdcard_mount()\n(具冪等性，回傳 ESP_OK)
    Mounted --> BusReady : sdcard_unmount()\n(card = NULL，匯流排仍保持運作)

    note right of BusReady
        SPI 匯流排已初始化，
        但尚未向 VFS 註冊任何卡片。
        重新掛載會略過匯流排初始化。
    end note

    note right of Mounted
        /sdcard 可透過標準
        POSIX 呼叫存取
        (fopen、fread、rename、remove)。
    end note
```

---

## 整合：工廠應用程式主程式如何使用此模組

工廠應用程式主程式（`main.c`）會在三種不同的情境中呼叫此模組：

### 1. 啟動時探測（`probe_sd_files`）

開機時呼叫一次，用以偵測 SD 卡上存在哪些更新檔案。其結果會決定選單項目的顏色標記（綠色＝有韌體可用、青色＝有資源可用）：

```
app_main()
  └─ probe_sd_files()
       ├─ sdcard_mount()          ← storage module
       ├─ fopen(FW_FILENAME)      → sd_has_fw  = true/false
       ├─ fopen(RES_FILENAME)     → sd_has_res = true/false
       └─ sdcard_unmount()        ← storage module
```

### 2. 燒錄韌體（`action_sd_update`）

掛載記憶卡、開啟 `esp3dfw.bin`，以 1 KB 為單位透過 `esp_ota_write` 串流寫入，然後卸載。成功時來源檔案會被重新命名為 `esp3dfw.ok`；失敗時則重新命名為 `esp3dfw.bad`：

```
action_sd_update(target_label)
  ├─ sdcard_mount()               ← storage module
  ├─ fopen("/sdcard/esp3dfw.bin")
  ├─ [OTA write loop with progress]
  ├─ fclose()
  ├─ rename(FW_FILENAME → FW_OK_FILENAME or FW_BAD_FILENAME)
  └─ sdcard_unmount()             ← storage module
```

### 3. UI 資源燒錄（`action_sd_update_res`）

掛載卡片、驗證 `ui_resources.bin` 的建置標頭（4 位元組的 `"ESP3"` magic + 12 字元的 variant 標籤）、抹除 `ui_resources` flash 分割區，然後直接寫入映像檔。檔案在完成後會被重新命名為 `ui_resources.ok` 或 `ui_resources.bad`：

```
action_sd_update_res()
  ├─ sdcard_mount()               ← storage module
  ├─ fopen("/sdcard/ui_resources.bin")
  ├─ fread(16-byte header) → variant validation
  ├─ esp_partition_erase_range(ui_resources)
  ├─ [partition write loop with progress]
  ├─ fclose()
  ├─ rename(RES_FILENAME → RES_OK_FILENAME or RES_BAD_FILENAME)
  └─ sdcard_unmount()             ← storage module
```

### SD 檔案命名慣例

| SD 卡上的檔案名稱 | 用途 |
|---|---|
| `esp3dfw.bin` | 要燒錄的韌體映像檔（輸入） |
| `esp3dfw.ok` | 韌體燒錄成功後重新命名的檔案 |
| `esp3dfw.bad` | 韌體燒錄失敗後重新命名的檔案 |
| `ui_resources.bin` | 要燒錄的 UI 資源映像檔（輸入） |
| `ui_resources.ok` | 資源燒錄成功後重新命名的檔案 |
| `ui_resources.bad` | 資源燒錄失敗後重新命名的檔案 |

---

## 日誌記錄

本模組使用兩種日誌記錄機制：

| 巨集／函式 | 來源 | 啟用時機 |
|---|---|---|
| `FACTORY_LOGD(TAG, ...)` | `factory_log.h` | `FACTORY_LOG_LEVEL > 0`（編譯期） |
| `ESP_LOGE(TAG, ...)` | ESP-IDF 的 `esp_log.h` | 永遠啟用（錯誤訊息絕不會被抑制） |
| `sdmmc_card_print_info(stdout, card)` | `sdmmc_cmd.h` | `FACTORY_LOG_LEVEL > 0` |

在 `app_main()` 啟動時，`factory_log_silence_sd_stack()` 會將所有與 SD 相關的 ESP-IDF 日誌標籤（`sdmmc`、`vfs_fat_sdmmc`、`sdmmc_periph`、`sdmmc_req`、`sdmmc_common`、`fatfs`、`sdspi`、`sd_diskio`）設為 `ESP_LOG_NONE`。這樣可避免 ESP-IDF 的 SD 堆疊在一般救援選單運作期間洗版 UART 主控台。本模組的錯誤仍然會顯示出來，因為 `ESP_LOGE` 在 `ERROR` 嚴重程度層級會繞過依標籤的抑制機制。

---

## 設計決策

### SPI 總線永不反初始化

`sdcard_unmount()` 刻意省略了 `spi_bus_free()` 呼叫。原始碼中的註解寫著：
> *「保持 SPI 總線已初始化——釋放它可能會干擾 TFT 的 SPI。下次掛載時會再次使用該總線。」*

在此特定板子上，TFT 使用的是 16 位元並行 RGB 匯流排（非 SPI），因此衝突風險低於使用 SPI 面板的板子。不過，刻意不釋放該匯流排的決定仍然維持，原因有二：
1. **一致性** — BSP 家族中所有板子都保持一致：相同的 `sdcard.c` 模式出現在 `pibot_pendant_v1_0`、`esp32s3_8048s043c`、`esp32s3_8048s050c` 等板子上。
2. **安全性** — 未來的板子變體或新增的 SPI 週邊，不會因為拆除匯流排而發生意外的干擾。

實務上的好處是，重複的 `mount → unmount → mount` 循環（例如開機時偵測、之後再進行燒錄）可避免重新呼叫 `spi_bus_initialize()` 所帶來的額外開銷。

### `format_if_mount_failed = false`

出廠應用程式絕不可在操作者的 SD 卡上進行無聲的格式化。若掛載失敗（卡片未插入、格式錯誤、檔案系統損毀），會將錯誤回傳給呼叫端並顯示在畫面上。操作者應自行在外部準備好 SD 卡。

### `max_files = 4`

保守的上限。在出廠作業期間，任何時間只會開啟一個檔案。保留的餘裕可防範 ESP-IDF 內部非預期的檔案描述符配置。

### 冪等式掛載

`sdcard_mount()` 在執行任何動作前會先檢查 `card != NULL`。這讓呼叫端可以無條件地呼叫掛載而不需自行記錄狀態，也使此 API 在未來任何可能從多條程式碼路徑呼叫掛載的重構下仍然安全。

---

## 跨板子對應項目

此 BSP 家族中的其他板子使用**完全相同**的儲存模組模式。`pibot_pendant_v1_0` 中的同級模組記錄於 [`pibot_pendant_v1_0_factory_app_storage`](pibot_pendant_v1_0_factory_app_storage.md)。各板子之間唯一的差異是各板 `hw_config.h` 中的引腳常數與 SPI 主機識別碼 — `sdcard.c` 的邏輯本身在所有板子上功能完全相同。

---

## 相關文件

| 文件 | 相關性 |
|---|---|
| [`esp32s3_8048s070c_factory_app_main`](esp32s3_8048s070c_factory_app_main.md) | 主要協調器 — 呼叫 `sdcard_mount`／`sdcard_unmount`，並持有 OTA 與分割區寫入邏輯 |
| [`esp32s3_8048s070c_factory_app_display`](esp32s3_8048s070c_factory_app_display.md) | GFX 層 — 在 SD 更新作業期間繪製燒錄進度條 |
| [`esp32s3_8048s070c_factory_app_input`](esp32s3_8048s070c_factory_app_input.md) | 輸入層 — 提供觸發 SD 動作的按鈕／編碼器／觸控事件 |
| [`esp32s3_8048s070c_factory_app_tools`](esp32s3_8048s070c_factory_app_tools.md) | 用於出廠初始燒錄的 PC 端燒錄腳本 |
| [`esp32s3_8048s070c_bsp`](esp32s3_8048s070c_bsp.md) | BSP 層 — 僅由主韌體使用，在出廠應用期間不會啟用 |
| [`pibot_pendant_v1_0_factory_app_storage`](pibot_pendant_v1_0_factory_app_storage.md) | PiBot Pendant 板上的對應項目（相同模式、不同引腳） |
| `docs/Factory/` | 出廠應用與 bootloader 架構總覽 |
| `docs/ui_resources/development.md` | 在 `action_sd_update_res` 期間驗證的 `ui_resources` 分割區二進位格式 |
