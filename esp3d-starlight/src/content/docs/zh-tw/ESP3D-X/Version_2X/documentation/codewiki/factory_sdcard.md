---
title: "Factory SD 卡模組（`factory_sdcard`）"
---

# Factory SD 卡模組（`factory_sdcard`）

`factory_sdcard` 模組為 Factory Application 提供 SD 卡的掛載與卸載操作。它是 factory 模式韌體更新期間唯一的儲存裝置存取層——factory app 會掛載記憶卡、從其中讀取二進位檔案（韌體、UI 資源）、將它們燒錄到對應的分割區，完成後再予以卸載。

每塊支援的開發板都提供自己的 `sdcard.c`，但所有實作在**功能上完全相同**：透過 ESP-IDF 的 `esp_vfs_fat` 進行 SPI 存取，並透過 `hw_config.h` 注入各開發板專用的引腳編號。

---

## 目錄

1. [架構總覽](#架構總覽)
2. [模組在 Factory App 中的位置](#模組在工廠應用程式中的位置)
3. [支援的開發板](#支援的開發板)
4. [公開 API](#公開-api)
5. [內部狀態](#內部狀態)
6. [掛載流程](#掛載流程)
7. [SPI _bus 共用設計](#spi-匯流排共用設計)
8. [設定參考（`hw_config.h`）](#組態參考hw_configh)
9. [記錄](#記錄)
10. [相依性](#相依性)
11. [相關模組](#相關模組)

---

## 架構總覽

```mermaid
graph TD
    subgraph "工廠應用程式"
        FM[factory_core / main.c<br/>app_main]
        FUA[factory_update_actions<br/>action_sd_update<br/>action_sd_update_res<br/>probe_sd_files]
        FSD[factory_sdcard<br/>sdcard_mount / sdcard_unmount]
        FGX[factory_graphics<br/>gfx_*]
    end

    subgraph "ESP-IDF 堆疊"
        SDSPI[driver/sdspi_host<br/>SDSPI_HOST_DEFAULT]
        SPIBUS[driver/spi_common<br/>spi_bus_initialize]
        VFSFAT[esp_vfs_fat<br/>esp_vfs_fat_sdspi_mount<br/>esp_vfs_fat_sdcard_unmount]
        SDMMC[sdmmc_cmd<br/>sdmmc_card_t]
    end

    subgraph "Hardware"
        SPI_HW[SPI 匯流排<br/>MOSI / MISO / CLK]
        CS[CS 接腳]
        SD_CARD[SD 卡<br/>FAT 檔案系統]
    end

    FM --> FUA
    FUA -->|sdcard_mount / sdcard_unmount| FSD
    FUA -->|draw_progress / draw_result| FGX
    FSD --> VFSFAT
    FSD --> SDSPI
    FSD --> SPIBUS
    FSD --> SDMMC
    VFSFAT --> SPI_HW
    SDSPI --> CS
    SPI_HW --> SD_CARD
```

---

## 模組在工廠應用程式中的位置

工廠應用程式以獨立的 ESP-IDF 應用程式執行（與主吊掛韌體分開）。`factory_sdcard` 位於儲存呼叫堆疊的最底層——它並不知道會讀取哪些檔案；這項責任屬於 [`factory_update_actions`](factory_app.md)。

```mermaid
graph LR
    A[app_main] --> B[factory_menu_system]
    B --> C[factory_input_dispatch]
    C --> D[factory_update_actions]
    D -->|"sdcard_mount()"| E[factory_sdcard]
    D -->|"action_sd_update / probe_sd_files"| F[透過 esp_ota_* 燒錄分割區]
    D -->|"sdcard_unmount()"| E
    E -->|"SD_MOUNT_POINT 例如 /sdcard"| F
```

`factory_sdcard` 會被 `factory_update_actions` 在三種操作中呼叫：

| 呼叫函式 | `factory_sdcard` 呼叫 |
|---|---|
| `probe_sd_files` | `sdcard_mount()` → 掃描檔案 → `sdcard_unmount()` |
| `action_sd_update` | `sdcard_mount()` → 串流韌體二進位檔 → `sdcard_unmount()` |
| `action_sd_update_res` | `sdcard_mount()` → 串流資源二進位檔 → `sdcard_unmount()` |

---

## 支援的開發板

以下列出的所有開發板都使用完全相同的 `sdcard_mount` / `sdcard_unmount` 實作。引腳配置則各有不同，且完全透過各開發板的 `hw_config.h` 來控制。

| 開發板 | 檔案路徑 |
|---|---|
| `esp32_2432s028r` | `boards/esp32_2432s028r/Factory/main/sdcard.c` |
| `esp32_3248s035c` | `boards/esp32_3248s035c/Factory/main/sdcard.c` |
| `esp32_3248s035r` | `boards/esp32_3248s035r/Factory/main/sdcard.c` |
| `esp32s3_4827s043c` | `boards/esp32s3_4827s043c/Factory/main/sdcard.c` |
| `esp32s3_8048_touch_lcd_7` | `boards/esp32s3_8048_touch_lcd_7/Factory/main/sdcard.c` |
| `esp32s3_8048s043c` | `boards/esp32s3_8048s043c/Factory/main/sdcard.c` |
| `esp32s3_8048s050c` | `boards/esp32s3_8048s050c/Factory/main/sdcard.c` |
| `esp32s3_8048s070c` | `boards/esp32s3_8048s070c/Factory/main/sdcard.c` |
| `esp32s3_bzm_tft35_gt911` | `boards/esp32s3_bzm_tft35_gt911/Factory/main/sdcard.c` |
| `esp32s3_hmi43v3` | `boards/esp32s3_hmi43v3/Factory/main/sdcard.c` |
| `esp32s3_zx3d50ce02s_usrc_4832` | `boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/main/sdcard.c` |
| `pibot_pendant_v1_0` | `boards/pibot_pendant_v1_0/Factory/main/sdcard.c` |

---

## 公開 API

### `sdcard_mount()`

```c
esp_err_t sdcard_mount(void);
```

將 SD 卡掛載到 `SD_MOUNT_POINT` 的 FAT VFS 上。

**行為：**
- **具冪等性**：若卡片已經掛載（`card != NULL`），會立即回傳 `ESP_OK`。
- 僅在第一次呼叫時初始化 SPI 匯流排（由 `spi_bus_inited` 把關）。
- 使用 `esp_vfs_fat_sdspi_mount()` 進行掛載，並設定 `format_if_mount_failed = false`——出廠測試程式**絕不會**重新格式化卡片。
- 啟用磁碟狀態檢查（`disk_status_check_enable = true`）。
- 允許最多 4 個檔案同時開啟。
- 當 `FACTORY_LOG_LEVEL` 為非零時，會將卡片資訊列印到 stdout。

**回傳值：**

| 數值 | 意義 |
|---|---|
| `ESP_OK` | 卡片成功掛載（或原本就已掛載） |
| `ESP_ERR_*`（來自 `spi_bus_initialize`） | SPI 匯流排初始化失敗 |
| `ESP_ERR_*`（來自 `esp_vfs_fat_sdspi_mount`） | 掛載失敗（卡片未插入、格式錯誤等） |

呼叫端可以安全地多次呼叫 `sdcard_mount()`——重複呼叫不會產生任何作用。

---

### `sdcard_unmount()`

```c
void sdcard_unmount(void);
```

將 SD 卡從 VFS 卸載。SPI 週邊在卸載後會**刻意保持已初始化**的狀態（請參閱 [SPI Bus Sharing Design](#spi-匯流排共用設計)）。

**行為：**
- 若 `card == NULL`（目前未掛載）則不做任何事。
- 呼叫 `esp_vfs_fat_sdcard_unmount(SD_MOUNT_POINT, card)`。
- 將 `card` 重設為 `NULL`。
- **不會**呼叫 `spi_bus_free()`。

---

## 內部狀態

此模組使用兩個檔案層級的靜態變數，使其實作不可重入（這是可接受的——出廠應用程式為單工處理）：

```c
static sdmmc_card_t *card = NULL;    // NULL = not mounted
static bool spi_bus_inited = false;  // true once spi_bus_initialize() succeeds
```

```mermaid
stateDiagram-v2
    [*] --> Unmounted : 通電

    Unmounted --> BusInit : sdcard_mount()\n[spi_bus_inited == false]
    BusInit --> Mounted : esp_vfs_fat_sdspi_mount() 成功
    BusInit --> Unmounted : spi_bus_initialize() 失敗

    Unmounted --> Mounted : sdcard_mount()\n[spi_bus_inited == true]
    Mounted --> Mounted : sdcard_mount()\n[card != NULL - 無動作]
    Mounted --> Unmounted : sdcard_unmount()
    Unmounted --> Unmounted : sdcard_unmount()\n[card == NULL - 無動作]

    note right of Mounted
        spi_bus_inited 維持為 true
        即使在卸載之後
    end note
```

---

## 掛載流程

```mermaid
flowchart TD
    A([已呼叫 sdcard_mount]) --> B{card != NULL?}
    B -- 是 --> C([return ESP_OK\n已掛載])
    B -- 否 --> D{spi_bus_inited?}

    D -- 否 --> E["spi_bus_initialize(SD_SPI_HOST, bus_cfg, SPI_DMA_CH_AUTO)"]
    E --> F{ret == ESP_OK?}
    F -- 否 --> G([return ret\nSPI 初始化失敗])
    F -- 是 --> H[spi_bus_inited = true]

    D -- 是 --> I
    H --> I["esp_vfs_fat_sdspi_mount(SD_MOUNT_POINT, &host, &slot_config, &mount_config, &card)"]

    I --> J{ret == ESP_OK?}
    J -- 否 --> K([return ret\n掛載失敗])
    J -- 是 --> L{FACTORY_LOG_LEVEL != 0?}
    L -- 是 --> M[sdmmc_card_print_info stdout]
    L -- 否 --> N
    M --> N([return ESP_OK])
```

---

## SPI 匯流排共用設計

許多電路板讓 TFT 顯示器驅動程式與 SD 卡共用同一條 SPI 匯流排。出廠應用程式會先初始化顯示器，之後才存取 SD 卡。

**關鍵限制**：在卸載 SD 卡之後呼叫 `spi_bus_free()` 會破壞共用的 SPI 匯流排，導致顯示器驅動程式在後續任何重新繪製（進度條、結果畫面等）時發生異常。

**解決方案**：`sdcard_unmount()` 絕不會呼叫 `spi_bus_free()`。`spi_bus_inited` 旗標確保每次開機週期只初始化匯流排一次。該匯流排會在出廠應用程式的整個生命週期內保持啟用。

```mermaid
sequenceDiagram
    participant App as 工廠應用程式（main）
    participant LCD as LCD 驅動程式（SPI）
    participant SDCard as factory_sdcard
    participant SPI as SPI 匯流排硬體

    App->>LCD: lcd_init() - 取得 SPI 匯流排
    App->>SDCard: sdcard_mount()
    SDCard->>SPI: spi_bus_initialize() [僅第一次呼叫]
    SDCard-->>App: ESP_OK

    App->>SDCard: [透過 FAT VFS 讀取韌體檔案]
    App->>SDCard: sdcard_unmount()
    Note over SDCard,SPI: spi_bus_free() 刻意未呼叫
    SDCard-->>App: 完成

    App->>LCD: draw_progress(), draw_result()
    Note over LCD,SPI: LCD 仍可正常運作 - 匯流排維持完整
```

> **注意**：此設計僅適用於出廠應用程式（factory app）的情境。主吊掛（pendant）韌體是透過另一種仲裁機制來管理 SD 卡共用 — 請參見 [`shared_sd_mechanism_V2.md`](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md)。

---

## 組態參考（`hw_config.h`）

每塊電路板都提供一個 `hw_config.h`，用以定義 `sdcard.c` 所使用的常數。以下所有符號都必須存在：

| 符號 | 型別 | 說明 |
|---|---|---|
| `SD_MOSI` | `int` / `gpio_num_t` | SPI MOSI GPIO 編號 |
| `SD_MISO` | `int` / `gpio_num_t` | SPI MISO GPIO 編號 |
| `SD_CLK` | `int` / `gpio_num_t` | SPI 時脈 GPIO 編號 |
| `SD_CS` | `int` / `gpio_num_t` | SD 卡晶片選取（chip-select）GPIO 編號 |
| `SD_SPI_HOST` | `spi_host_device_t` | SPI 週邊（例如 `SPI2_HOST`、`SPI3_HOST`） |
| `SD_FREQ_KHZ` | `int` | SPI 時脈最高頻率，單位 kHz（例如 `4000`） |
| `SD_MOUNT_POINT` | `const char *` | VFS 掛載路徑字串（例如 `"/sdcard"`） |

這些是**僅有**的電路板專屬差異 — `sdcard.c` 的內容完全與電路板無關。

---

## 記錄

| 巨集／呼叫 | 何時作用 | 用途 |
|---|---|---|
| `FACTORY_LOGD(TAG, ...)` | `FACTORY_LOG_LEVEL != 0` | 偵錯訊息：掛載嘗試、掛載成功、卸載確認。在正式版本建置中會由 `factory_log_silence_sd_stack` 關閉。 |
| `ESP_LOGE(TAG, ...)` | 永遠 | 嚴重錯誤：SPI 匯流排初始化失敗 — 無論 `FACTORY_LOG_LEVEL` 為何一律顯示。 |
| `ESP_LOGW(TAG, ...)` | 永遠 | 警告：掛載失敗（卡片未插入、檔案系統錯誤等）。 |
| `sdmmc_card_print_info(stdout, card)` | `#if FACTORY_LOG_LEVEL` | 掛載成功時印出卡片容量、速度等級與 CID。 |

關於 `FACTORY_LOGD` 與 `factory_log_silence_sd_stack` 如何定義，以及它們如何在一般出廠運作期間抑制 ESP-IDF SD 堆疊的詳細輸出，請參見 [`factory_logging`](factory_app.md)。

---

## 相依性

```mermaid
graph LR
    subgraph "factory_sdcard"
        SC["sdcard.c<br/>sdcard_mount()<br/>sdcard_unmount()"]
    end

    subgraph "ESP-IDF"
        VF["esp_vfs_fat<br/>esp_vfs_fat_sdspi_mount<br/>esp_vfs_fat_sdcard_unmount"]
        SH["driver/sdspi_host<br/>sdspi_device_config_t<br/>SDSPI_HOST_DEFAULT"]
        SB["driver/spi_common<br/>spi_bus_initialize<br/>spi_bus_config_t"]
        SM["sdmmc_cmd<br/>sdmmc_card_t<br/>sdmmc_card_print_info"]
        EL["esp_log<br/>ESP_LOGE / ESP_LOGW"]
    end

    subgraph "板級層"
        HW["hw_config.h<br/>SD_MOSI, SD_MISO, SD_CLK<br/>SD_CS, SD_SPI_HOST<br/>SD_FREQ_KHZ, SD_MOUNT_POINT"]
    end

    subgraph "出廠程式"
        FL["factory_log.h<br/>FACTORY_LOGD<br/>FACTORY_LOG_LEVEL"]
    end

    SC --> VF
    SC --> SH
    SC --> SB
    SC --> SM
    SC --> EL
    SC --> HW
    SC --> FL
```

**使用的 ESP-IDF API：**

| API | 標頭檔 | 用途 |
|---|---|---|
| `spi_bus_initialize()` | `driver/spi_common.h` | 初始化 SPI 匯流排週邊裝置（每次電源循環一次） |
| `SDSPI_DEVICE_CONFIG_DEFAULT()` | `driver/sdspi_host.h` | 將 SD SPI 插槽設定初始化為安全預設值 |
| `SDSPI_HOST_DEFAULT()` | `driver/sdspi_host.h` | 將 SDSPI 主機設定初始化為安全預設值 |
| `esp_vfs_fat_sdspi_mount()` | `esp_vfs_fat.h` | 透過 SPI 將 FAT 檔案系統掛載至 VFS |
| `esp_vfs_fat_sdcard_unmount()` | `esp_vfs_fat.h` | 將 FAT 檔案系統自 VFS 安全地卸載 |
| `sdmmc_card_print_info()` | `sdmmc_cmd.h` | 將卡片資訊列印至 stdout（僅供除錯版本使用） |

---

## 相關模組

| 模組 | 關係 |
|---|---|
| [`factory_update_actions`](factory_app.md) | **主要呼叫者** — 以 `sdcard_mount()` / `sdcard_unmount()` 包覆每一項基於 SD 的燒錄操作 |
| [`factory_logging`](factory_app.md) | 提供 `FACTORY_LOGD` 巨集以及 `sdcard.c` 內部使用的 `factory_log_silence_sd_stack` |
| [`factory_lcd_drivers`](factory_app.md) | 在多塊電路板上共用 SPI 匯流排 — 這是卸載時永不呼叫 `spi_bus_free()` 的原因 |
| [`factory_core`](factory_app.md) | 上層 factory 應用程式進入點；驅動整體的 掛載 → 燒錄 → 卸載 生命週期 |
| [`bsp_bus_drivers`](Hardware_Peripheral_Drivers.md) | 主韌體的 SPI/I2C 匯流排抽象層 — factory 應用程式**未使用**；factory 直接管理 SPI |
| [`filesystem`（主韌體）](Core_Platform_and_Infrastructure.md) | 主韌體的 SD 抽象層（`esp3d_sd.h`、`esp_sd_spi.cpp`）— 不同的程式碼路徑與生命週期；共存細節請見 [`shared_sd_mechanism_V2.md`](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md) |
