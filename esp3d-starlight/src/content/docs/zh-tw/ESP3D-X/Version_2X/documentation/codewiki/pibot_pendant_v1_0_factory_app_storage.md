---
title: "pibot_pendant_v1_0_factory_app_storage"
---

# pibot\_pendant\_v1\_0\_factory\_app\_storage

PiBot Pendant v1.0 出廠應用的 SD 卡儲存模組。提供兩項功能的介面（`sdcard_mount` / `sdcard_unmount`），
供出廠應用從 SD 卡讀取韌體與資源二進位檔，並透過 ESP-IDF VFS FAT 層將其串流寫入 flash 分割區。

> **跨開發板脈絡：** 每塊支援的開發板都有自己的 `sdcard.c`，並具備相同的
> `sdcard_mount` / `sdcard_unmount` API。所有開發板共用的通用行為與設計理念記錄於
> [factory\_sdcard.md](factory_sdcard.md)。本文涵蓋 PiBot Pendant v1.0 的專屬細節：確切的硬體接線、
> 引腳配置、雙匯流排拓撲，以及此模組在 PiBot 出廠應用子模組樹中的位置。

---

## 目錄

1. [模組目的](#1-模組目的)
2. [在出廠應用中的位置](#2-在出廠應用中的位置)
3. [架構與元件](#3-架構與元件)
4. [公開 API](#4-公開-api)
5. [硬體設定](#5-硬體設定)
6. [SPI 匯流排生命週期](#6-spi-匯流排生命週期)
7. [掛載／卸載狀態機](#7-掛載卸除狀態機)
8. [資料流 — 出廠應用中的 SD 操作](#8-資料流程--factory-app-中的-sd-操作)
9. [記錄控制](#9-記錄控制)
10. [設計決策與限制](#10-設計決策與限制)
11. [檔案清單](#11-檔案清單)

---

## 1. 模組目的

PiBot Pendant v1.0 的出廠應用是一個獨立自足、精簡的 ESP-IDF 應用，存放在專屬的 `factory`
分割區中。它的主要工作是讓現場能夠燒錄主要 Pendant 韌體與 UI 資源二進位檔，而不需要 USB 線或
OTA 伺服器——操作者只需將二進位檔複製到 SD 卡，並從出廠應用選單中選擇對應的更新動作。

這個儲存模組負責整個 SD 卡層：

- 每次開機時初始化 SPI 匯流排一次。
- 依需求掛載與卸載 FAT 檔案系統。
- 提供乾淨的 `mount` / `unmount` 配對介面，讓出廠應用的其餘部分可以透過標準 POSIX 呼叫開啟檔案，
  而無需了解任何 SPI 或 VFS 設定。

此模組刻意將範圍維持在狹窄的層面。它**不會**讀取或寫入檔案——這項責任屬於 `main.c` 中的呼叫端
（`action_sd_update`、`action_sd_update_res`、`probe_sd_files`），它們針對 VFS 掛載點 `/sdcard`
使用標準的 `fopen` / `fread` / `fclose` 呼叫。

---

## 2. 在出廠應用中的位置

出廠應用劃分為五個職責專一的子模組。這個儲存模組是唯一會接觸 SD 卡硬體的地方。

```mermaid
graph TD
    FACTORY["pibot_pendant_v1_0_factory_app"]

    MAIN["pibot_pendant_v1_0_factory_app_main<br/>(main.c - 選單、OTA 燒錄邏輯)"]
    DISPLAY["pibot_pendant_v1_0_factory_app_display<br/>(gfx.c + ili9341.c - 原始幀緩衝區)"]
    INPUT["pibot_pendant_v1_0_factory_app_input<br/>(按鈕、編碼器、觸控、蜂鳴器)"]
    STORAGE["⬛ pibot_pendant_v1_0_factory_app_storage<br/>(sdcard.c - 此模組)"]
    TOOLS["pibot_pendant_v1_0_factory_app_tools<br/>(主機端燒錄 + 字型腳本)"]

    FACTORY --> MAIN
    FACTORY --> DISPLAY
    FACTORY --> INPUT
    FACTORY --> STORAGE
    FACTORY --> TOOLS

    MAIN -->|sdcard_mount / sdcard_unmount| STORAGE
    MAIN -->|gfx_* 繪圖呼叫| DISPLAY
    MAIN -->|按鈕 / 編碼器 / 觸控讀取| INPUT
```

決定要啟動 factory app 或主韌體的 bootloader，其相關說明請見
[pibot\_pendant\_v1\_0\_bootloader.md](pibot_pendant_v1_0_bootloader.md)。

---

## 3. 架構與元件

### 3.1 元件相依性圖

```mermaid
graph LR
    subgraph "工廠應用程式儲存模組"
        sdcard_c["sdcard.c"]
    end

    subgraph "ESP-IDF 框架"
        VFS["esp_vfs_fat<br/>VFS 上的 FAT"]
        SDSPI["sdspi_host<br/>SPI ↔ SDMMC 橋接"]
        SPIDRV["spi_common<br/>SPI 匯流排驅動程式"]
        SDMMC["sdmmc_cmd<br/>卡片資訊輔助"]
    end

    subgraph "開發板支援"
        HWCFG["hw_config.h<br/>引腳＋頻率常數"]
        FACTLOG["factory_log.h<br/>FACTORY_LOGD 巨集<br/>＋靜音輔助"]
    end

    sdcard_c --> VFS
    sdcard_c --> SDSPI
    sdcard_c --> SPIDRV
    sdcard_c --> SDMMC
    sdcard_c --> HWCFG
    sdcard_c --> FACTLOG
```

### 3.2 模組內部符號

| 符號 | 類型 | 可見性 | 用途 |
|---|---|---|---|
| `card` | `static sdmmc_card_t *` | 檔案內部 | 指向已掛載的卡片描述子；未掛載時為 `NULL` |
| `spi_bus_inited` | `static bool` | 檔案內部 | 確保 SPI 匯流排只初始化一次 |
| `sdcard_mount()` | 函式 | **public** | 初始化 SPI 匯流排（僅一次）並掛載 FAT 磁碟區 |
| `sdcard_unmount()` | 函式 | **public** | 卸載 FAT 磁碟區；保持 SPI 匯流排持續運作 |

---

## 4. 公開 API

宣告於 `boards/pibot_pendant_v1_0/Factory/main/sdcard.h`。

### `sdcard_mount`

```c
esp_err_t sdcard_mount(void);
```

**操作順序：**

1. 若 `card != NULL` 則立即回傳 `ESP_OK`——呼叫端可以任意嘗試呼叫，而不必承擔重新挂载的代價。
2. 若 `spi_bus_inited == false`，則使用 `hw_config.h` 中的引腳設定與 `max_transfer_sz = 4096` 呼叫 `spi_bus_initialize(SD_SPI_HOST, …)`。成功時會將 `spi_bus_inited` 設為 `true`。
3. 建立 `sdspi_device_config_t`，其 `gpio_cs = SD_CS`、`host_id = SD_SPI_HOST`。
4. 建立 `sdmmc_host_t`，其 `slot = SD_SPI_HOST`、`max_freq_khz = SD_FREQ_KHZ`。
5. 呼叫 `esp_vfs_fat_sdspi_mount()`，其挂载設定如下：
   - 將 `format_if_mount_failed = false`——出廠工具絕不可無聲地抹除使用者資料
   - 將可開啟檔案數限制為 `max_files = 4`
   - 啟用 `disk_status_check_enable = true`，以便偵測作業之間記憶卡的移除
6. 成功時，將記憶卡指標存入 `card`，並在 `FACTORY_LOG_LEVEL` 非為零時，透過 `sdmmc_card_print_info` 列印記憶卡資訊。

**回傳值：**

| 數值 | 意義 |
|---|---|
| `ESP_OK` | 記憶卡已挂载（或原本就已挂载） |
| 來自 `spi_bus_initialize` 的 `ESP_ERR_*` | SPI bus 初始化失敗 |
| 來自 `esp_vfs_fat_sdspi_mount` 的 `ESP_ERR_*` | 未插入記憶卡、記憶卡不良，或 VFS 錯誤 |

呼叫端在任何非 `ESP_OK` 的回傳值上都會顯示錯誤狀態，且不會繼續進行檔案 I/O。
此模組內部不會重試。

---

### `sdcard_unmount`

```c
void sdcard_unmount(void);
```

若 `card != NULL`,會呼叫 `esp_vfs_fat_sdcard_unmount(SD_MOUNT_POINT, card)` 並設定 `card = NULL`。卸載時**不會**釋放 SPI 匯流排(`SD_SPI_HOST`)。其理由請見[§6](#6-spi-匯流排生命週期)。

---

## 5. 硬體設定

所有常數皆定義於 `boards/pibot_pendant_v1_0/Factory/main/hw_config.h`。

### SD 卡 SPI 匯流排(`SPI3_HOST` / VSPI)

| 常數 | 值 | 用途 |
|---|---|---|
| `SD_SPI_HOST` | `SPI3_HOST` | ESP32 VSPI 週邊 |
| `SD_MOSI` | `GPIO_NUM_23` | SPI MOSI |
| `SD_MISO` | `GPIO_NUM_19` | SPI MISO |
| `SD_CLK` | `GPIO_NUM_18` | SPI 時脈 |
| `SD_CS` | `GPIO_NUM_5` | SD 晶片選取(低電位有效) |
| `SD_FREQ_KHZ` | `20000` | 最高時脈 20 MHz |
| `SD_MOUNT_POINT` | `"/sdcard"` | 所有檔案 I/O 的 VFS 路徑首碼 |

### TFT 顯示器 SPI 匯流排(`SPI2_HOST` / HSPI)—供參考

| 常數 | 值 |
|---|---|
| `TFT_HOST` | `SPI2_HOST` |
| `TFT_MOSI` | `GPIO_NUM_13` |
| `TFT_CLK` | `GPIO_NUM_14` |
| `TFT_MISO` | `GPIO_NUM_12` |
| `TFT_CS` | `GPIO_NUM_15` |

PiBot Pendant v1.0 將 SD 卡與 TFT 連接到**不同的 ESP32 SPI 週邊**(`SPI3_HOST` 與 `SPI2_HOST`),並使用**不同的 GPIO 引腳**——兩者在電氣上是彼此獨立的。這點使 PiBot 有別於兩個裝置共用單一 SPI 主機的開發板。至於卸載之後為何仍讓 `SPI3_HOST` 保持存活,請見[§6](#6-spi-匯流排生命週期)。

---

## 6. SPI 匯流排生命週期

```mermaid
sequenceDiagram
    participant APP as 出廠應用程式（main.c）
    participant STORE as sdcard.c
    participant SPI3 as SPI3_HOST - SD (VSPI)
    participant SPI2 as SPI2_HOST - TFT (HSPI)

    Note over SPI2: 開機時由 ili9341_init() 初始化 - 完全獨立

    APP->>STORE: sdcard_mount()
    STORE->>SPI3: spi_bus_initialize() [僅第一次呼叫]
    Note right of SPI3: spi_bus_inited = true
    STORE->>SPI3: esp_vfs_fat_sdspi_mount()
    SPI3-->>STORE: 卡片控制代碼
    STORE-->>APP: ESP_OK

    APP->>APP: 透過 VFS 進行 fopen / fread / fclose

    APP->>STORE: sdcard_unmount()
    STORE->>SPI3: esp_vfs_fat_sdcard_unmount()
    Note right of SPI3: 已移除 VFS + SDMMC 主機層<br/>SPI3 匯流排驅動程式仍持續運作<br/>spi_bus_inited 仍為 true

    APP->>STORE: sdcard_mount() [第二次呼叫，例如在 probe_sd_files 之後]
    STORE->>SPI3: esp_vfs_fat_sdspi_mount() [跳過 spi_bus_initialize]
    SPI3-->>STORE: 卡片控制代碼
    STORE-->>APP: ESP_OK
```

**SPI 總線為何永不釋放：**

雖然在這塊開發板上 `SPI3_HOST` 與 `SPI2_HOST` 是外圍不同的獨立外設，但在每一次掛載／卸除的循環中都呼叫
`spi_bus_free()` 再呼叫 `spi_bus_initialize()`，會帶來不必要的額外開銷，並可能干擾 ESP-IDF 內部 DMA 通道的記錄管理。讓 `SPI3_HOST`
保持啟用狀態，意味著後續的 `sdcard_mount` 呼叫會跳過總線初始化，直接進入
`esp_vfs_fat_sdspi_mount`，這樣速度更快，也避免了任何 IDF 內部狀態被破壞的風險。`spi_bus_inited` 這個標記確保 `spi_bus_initialize` 在每次開機後
最多隻被呼叫一次，不論發生多少次掛載／卸除循環。

同樣的程式碼模式也會執行在 TFT 與 SD **確實**共用單一 SPI 主機的那些開發板上——在那些板子上，釋放總線會立刻使顯示失效。PiBot 的雙總線配置讓這項限制較不嚴重，但為了可移植性與安全性，仍保留此保守的設計。

---

## 7. 掛載／卸除狀態機

```mermaid
stateDiagram-v2
    [*] --> Uninitialized : 開機\nspi_bus_inited = false\ncard = NULL

    Uninitialized --> BusReady : sdcard_mount()\nspi_bus_initialize() 成功\nspi_bus_inited = true

    Uninitialized --> Uninitialized : sdcard_mount()\nspi_bus_initialize() 失敗\n（狀態不變）

    BusReady --> Mounted : sdcard_mount()\nesp_vfs_fat_sdspi_mount() 成功\ncard != NULL

    BusReady --> BusReady : sdcard_mount()\nmount 失敗（無卡／卡片異常）\ncard 維持 NULL

    Mounted --> Mounted : 再次呼叫 sdcard_mount()\ncard != NULL → 回傳 ESP_OK\n（無動作）

    Mounted --> BusReady : sdcard_unmount()\nesp_vfs_fat_sdcard_unmount()\ncard = NULL\nSPI3 匯流排維持運作

    BusReady --> Mounted : sdcard_mount()\nesp_vfs_fat_sdspi_mount() 成功\n（跳過 spi_bus_initialize）
```

**關鍵不變式：** `spi_bus_inited` 永遠不會被重設為 `false`。SPI 總線一旦建立，就會在 factory-app 工作階段的整個生命週期內維持啟用狀態。

---

## 8. 資料流程 — Factory App 中的 SD 操作

`main.c` 中有三個函式會使用此模組。它們全都遵循相同的「取得 → 使用 → 釋放」模式，並以 `sdcard_mount` 與 `sdcard_unmount` 包住每一次檔案 I/O 工作階段。

```mermaid
sequenceDiagram
    participant MENU as main.c 選單
    participant STORE as sdcard.c
    participant VFS as VFS / FAT (/sdcard)
    participant FLASH as esp_partition / esp_ota

    rect rgb(230, 245, 255)
        Note over MENU,VFS: probe_sd_files() - 於啟動時及更新失敗後呼叫
        MENU->>STORE: sdcard_mount()
        STORE-->>MENU: ESP_OK
        MENU->>VFS: fopen("/sdcard/esp3dfw.bin")
        VFS-->>MENU: FILE* 或 NULL → 設定 sd_has_fw
        MENU->>VFS: fopen("/sdcard/ui_resources.bin")
        VFS-->>MENU: FILE* 或 NULL → 設定 sd_has_res
        MENU->>STORE: sdcard_unmount()
    end

    rect rgb(230, 255, 230)
        Note over MENU,FLASH: action_sd_update() - 「燒錄韌體」選單動作
        MENU->>STORE: sdcard_mount()
        STORE-->>MENU: ESP_OK（匯流排已就緒）
        MENU->>VFS: fopen("/sdcard/esp3dfw.bin", "rb")
        MENU->>FLASH: esp_ota_begin(update_part, fw_size)
        loop 以 1 KiB 區塊讀取直到 EOF
            MENU->>VFS: fread(buf, 1, 1024, file)
            MENU->>FLASH: esp_ota_write(ota_handle, buf, len)
            MENU->>MENU: draw_progress(percent)
        end
        MENU->>VFS: fclose(file)
        MENU->>FLASH: esp_ota_end() → esp_ota_set_boot_partition()
        MENU->>VFS: 重新命名 esp3dfw.bin → esp3dfw.ok  [成功時]
        MENU->>STORE: sdcard_unmount()
        MENU->>MENU: esp_restart()
    end

    rect rgb(255, 245, 220)
        Note over MENU,FLASH: action_sd_update_res() -「燒錄 UI 資源」選單動作
        MENU->>STORE: sdcard_mount()
        STORE-->>MENU: ESP_OK
        MENU->>VFS: fopen("/sdcard/ui_resources.bin", "rb")
        MENU->>FLASH: esp_partition_erase_range(ui_resources, 0, size)
        loop 以 1 KiB 區塊處理直到 EOF
            MENU->>VFS: fread(buf, 1, 1024, file)
            MENU->>FLASH: esp_partition_write(ui_resources, offset, buf, len)
            MENU->>MENU: draw_progress(percent)
        end
        MENU->>VFS: fclose(file)
        MENU->>VFS: 重新命名 ui_resources.bin → ui_resources.ok  [成功時]
        MENU->>STORE: sdcard_unmount()
        MENU->>MENU: esp_restart()
    end
```

### SD 卡片檔案慣例

檔案必須放置於 SD 卡 FAT 檔案系統的根目錄：

| 檔案名稱 | 用途 | 成功時重新命名為 | 失敗時重新命名為 |
|---|---|---|---|
| `esp3dfw.bin` | 主手控器韌體（OTA 二進位檔） | `esp3dfw.ok` | `esp3dfw.bad` |
| `ui_resources.bin` | UI 圖示／字型資源分割區映像檔 | `ui_resources.ok` | `ui_resources.bad` |

每次操作後重新命名來源檔案，可避免下次開機時意外再次燒錄，同時在卡片上留下可供診斷的線索。`.ok` / `.bad` 附檔名讓操作者不需要 UART 監聽器，就能區分先前成功的執行與失敗的執行。

> 關於 `ui_resources.bin` 的二進位格式與產生方式，請參照
> [`ui_resources/development.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) 指南。

---

## 9. 記錄控制

### `FACTORY_LOGD` 巨集

`sdcard.c` 透過 `FACTORY_LOGD(TAG, ...)` 並使用標籤 `"SDCARD"` 輸出追蹤訊息。當 `FACTORY_LOG_LEVEL`
為非零時，此巨集會展開為 `ESP_LOGI`；在正式版本建置中則展開為零額外開銷的空操作（no-op）：

```c
/* factory_log.h */
#if FACTORY_LOG_LEVEL
#define FACTORY_LOGD(tag, fmt, ...) ESP_LOGI(tag, fmt, ##__VA_ARGS__)
#else
#define FACTORY_LOGD(tag, fmt, ...) do {} while (0)   /* compiled out */
#endif
```

`FACTORY_LOG_LEVEL` 是在編譯時期由 `Factory/CMakeLists.txt` 中的 `ENABLE_FACTORY_DEBUG_LOG`
所設定。`sdcard.c` 中的嚴重錯誤（`ESP_LOGE`）與警告（`ESP_LOGW`）**並不會**受此巨集控管——它們在所有建置中
都保持啟用。卡片資訊輸出（`sdmmc_card_print_info`）則另外由 `#if FACTORY_LOG_LEVEL` 保護。

### `factory_log_silence_sd_stack()`

ESP-IDF 的 SD/FAT 驅動程式堆疊在 `INFO` 層級時非常囉嗦。在除錯建置中
（`FACTORY_LOG_LEVEL = 1`），sdkconfig 的記錄上限會為所有標籤提升到 `INFO`，導致 SD 子系統的雜訊
也隨之出現，但這對除錯工廠應用程式本身的邏輯並無幫助。`factory_log_silence_sd_stack()` 會在執行時期套用動態層級覆寫，
以抑制八個特定的內部驅動程式標籤：

| 被抑制的標籤 | 層級 |
|---|---|
| `sdmmc` | SDMMC 通訊協定層 |
| `vfs_fat_sdmmc` | VFS FAT ↔ SDMMC 橋接層 |
| `sdmmc_periph` | SPI 週邊初始化 |
| `sdmmc_req` | SDMMC 請求處理常式 |
| `sdmmc_common` | SDMMC 共用輔助程式 |
| `fatfs` | FatFs 函式庫 |
| `sdspi` | SPI ↔ SDMMC 主機驅動程式 |
| `sd_diskio` | 磁碟 I/O 層 |

此函式會在 `main.c` 中、第一次呼叫 `sdcard_mount()` 之前被呼叫。它對 `sdcard.c`
本身所使用的 `"SDCARD"` 標籤沒有任何影響。

> 在 `app_main()` 之前發出的 IDF 內部記錄（SPI flash 初始化、分割表、啟動
> 橫幅）無法在執行時期加以控管。它們是由 `sdkconfig.prod_log` 另外抑制，
> 該設定會在 `ENABLE_FACTORY_DEBUG_LOG` 為 OFF 時由 `cmake/targets.cmake` 套用。

---

## 10. 設計決策與限制

| 決策 | 理由 |
|---|---|
| `format_if_mount_failed = false` | 工廠工具絕不可無聲地抹除使用者資料。掛載失敗會以可見的顯示錯誤呈現；SD 卡絕不會被重新格式化。 |
| `max_files = 4` | 工廠應用程式同時最多只開啟兩個檔案。較小的上限可縮減 FAT 層的內部檔案描述元表格，在記憶體受限的裝置上節省 RAM。 |
| `disk_status_check_enable = true` | 可偵測在 `probe_sd_files` 呼叫與後續 `action_sd_update` 呼叫之間卡片被拔出，使掛載能正確地失敗，而不是在過期狀態上繼續運作。 |
| `max_transfer_sz = 4096` | 符合 flash 迴圈中的 1 KiB 讀取緩衝區，並讓 DMA 引擎保有餘裕。`SPI_DMA_CH_AUTO` 會自動選擇通道。 |
| `SD_FREQ_KHZ = 20000`（20 MHz） | 保守的時脈，遠在一般 SD 卡的可靠範圍之內。對於一次性的韌體燒錄而言，不需要更高的速度。 |
| SPI 總線永不釋放 | 避免每次掛載／卸載循環都產生 `spi_bus_free` / `spi_bus_initialize` 的額外開銷，並排除任何 IDF 內部 DMA 狀態被干擾的風險。此模式在 TFT 與 SD 共用同一個 SPI 主機的主板上也很安全。請參見 [§6](#6-spi-匯流排生命週期)。 |
| 可重入的掛載保護（`card != NULL`） | 呼叫端可以在不追蹤卡片是否已掛載的情況下呼叫 `sdcard_mount`——當 `probe_sd_files` 與 `action_sd_update*` 連續執行時相當有用。 |
| 一次性的 SPI 初始化保護（`spi_bus_inited`） | `spi_bus_initialize` 不具冪等性：在同一個主機上呼叫兩次會回傳錯誤。此布林旗標確保它在每次開機時只被呼叫一次。 |

---

## 11. 檔案清單

| 檔案 | 角色 |
|---|---|
| `boards/pibot_pendant_v1_0/Factory/main/sdcard.c` | 模組實作——`sdcard_mount` / `sdcard_unmount` |
| `boards/pibot_pendant_v1_0/Factory/main/sdcard.h` | 公開標頭檔——宣告 `sdcard_mount` / `sdcard_unmount` |
| `boards/pibot_pendant_v1_0/Factory/main/hw_config.h` | 板級引腳與頻率常數（`SD_*` 群組、`TFT_*` 群組） |
| `boards/pibot_pendant_v1_0/Factory/main/factory_log.h` | `FACTORY_LOGD` 巨集 + `factory_log_silence_sd_stack()` |

### 相關文件

| 文件 | 關係 |
|---|---|
| [factory\_sdcard.md](factory_sdcard.md) | 相同 `sdcard_mount` / `sdcard_unmount` 模式的跨板參考——涵蓋所有支援的主板、通用設計理由，以及 `hw_config.h` 的符號契約 |
| [pibot\_pendant\_v1\_0\_factory\_app\_main.md](pibot_pendant_v1_0_factory_app_main.md) | `sdcard_mount` / `sdcard_unmount` 的唯一呼叫端；實作 `probe_sd_files`、`action_sd_update`、`action_sd_update_res` |
| [pibot\_pendant\_v1\_0\_factory\_app\_display.md](pibot_pendant_v1_0_factory_app_display.md) | 擁有 `SPI2_HOST` 的 ILI9341 顯示驅動程式；§5 與 §6 所述雙總線拓撲的上下文 |
| [pibot\_pendant\_v1\_0\_bootloader.md](pibot_pendant_v1_0_bootloader.md) | 在按鈕按下時啟動工廠應用程式的自訂開機程式；記錄 otadata 備份／還原順序 |
| [pibot\_pendant\_v1\_0\_factory\_app\_tools.md](pibot_pendant_v1_0_factory_app_tools.md) | 主機端 Python 工具（`flash_all.py`、`flash_factory.py`），用於在沒有 SD 卡的情況下進行初次生產燒錄 |
