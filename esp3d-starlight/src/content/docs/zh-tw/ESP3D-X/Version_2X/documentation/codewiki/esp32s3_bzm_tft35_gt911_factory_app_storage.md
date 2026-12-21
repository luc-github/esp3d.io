---
title: "esp32s3_bzm_tft35_gt911_factory_app_storage"
---

# esp32s3_bzm_tft35_gt911_factory_app_storage

ESP32-S3 BZM TFT3.5" GT911 出廠／救援應用的 SD 卡儲存驅動程式。本模組提供出廠應用唯一的對外儲存存取點，負責透過 SPI 掛載 SD 卡、從其中讀取韌體與 UI 資源二進位檔案，並在各次操作後乾淨地卸載。

---

## 總覽

儲存模組是一個單一檔案的子系统（`sdcard.c`），將 ESP-IDF 的 `sdspi_host` + `esp_vfs_fat` 堆疊包裝成兩個簡單的操作：**掛載**與**卸載**。它刻意保持精簡——所有商業邏輯（檔案探測、OTA 寫入、分割區燒錄）都位於出廠應用的主模組中。本模組只負責 SPI 匯流排的生命週期以及 FAT-VFS 掛載點。

### 主要特性

| 屬性 | 數值 |
|---|---|
| 介面 | SPI（`sdspi_host`） |
| 檔案系統 | 透過 `esp_vfs_fat` 的 FAT |
| 掛載點 | 由 `hw_config.h` 中的 `SD_MOUNT_POINT` 定義 |
| 最大開啟檔案數 | 4 |
| 失敗時自動格式化 | 停用 |
| 磁碟狀態檢查 | 啟用 |
| 卸載時拆除 SPI 匯流排 | **否**——保留匯流排以避免干擾 TFT 顯示器 |

---

## 架構

儲存模組位於出廠應用層之內，處於主協調邏輯下一層、ESP-IDF SPI／FAT 驅動程式上一層。

```mermaid
graph TD
    subgraph Factory_Application ["出廠應用 - esp32s3_bzm_tft35_gt911_factory_app"]
        MAIN["main.c\n（應用程式編排）"]
        STORAGE["sdcard.c\n← 此模組 →\nsdcard_mount()\nsdcard_unmount()"]
        DISPLAY["gfx.c + st7796.c\n（顯示）"]
        INPUT["buttons.c + encoder.c\ntouch.c + buzzer.c\n（輸入）"]
    end

    subgraph ESP_IDF_Drivers ["ESP-IDF 驅動程式"]
        SPI_DRV["spi_master / sdspi_host"]
        FAT_DRV["esp_vfs_fat\nsdmmc_cmd"]
        VFS["POSIX VFS\n（fopen / fread / fclose）"]
    end

    SD_HW["SD 卡\n（SPI）"]

    MAIN -->|"sdcard_mount()\nsdcard_unmount()"| STORAGE
    STORAGE --> SPI_DRV
    STORAGE --> FAT_DRV
    FAT_DRV --> VFS
    SPI_DRV --> SD_HW
    MAIN -->|"fopen / fread / fwrite\n透過 VFS"| VFS
```

### 模組在板子階層中的位置

```mermaid
graph LR
    BSP["esp32s3_bzm_tft35_gt911_bsp\n(board_init、LVGL、觸控)"]
    FACTORY["esp32s3_bzm_tft35_gt911\n_factory_app"]
    MAIN_MOD["_factory_app_main"]
    DISPLAY_MOD["_factory_app_display"]
    INPUT_MOD["_factory_app_input"]
    STORAGE_MOD["_factory_app_storage ◄"]
    TOOLS_MOD["_factory_app_tools"]

    FACTORY --> MAIN_MOD
    FACTORY --> DISPLAY_MOD
    FACTORY --> INPUT_MOD
    FACTORY --> STORAGE_MOD
    FACTORY --> TOOLS_MOD
    BSP -.->|"一般執行 BSP\n(獨立二進位檔)"| FACTORY
```

---

## 元件關係

```mermaid
classDiagram
    class sdcard_storage {
        -sdmmc_card_t* card
        -bool spi_bus_inited
        +sdcard_mount() esp_err_t
        +sdcard_unmount() void
    }

    class hw_config {
        <<header>>
        +SD_MOSI : gpio_num_t
        +SD_MISO : gpio_num_t
        +SD_CLK  : gpio_num_t
        +SD_CS   : gpio_num_t
        +SD_SPI_HOST : spi_host_device_t
        +SD_FREQ_KHZ : int
        +SD_MOUNT_POINT : const char*
    }

    class factory_app_main {
        +probe_sd_files()
        +action_sd_update()
        +action_sd_update_res()
    }

    class esp_vfs_fat {
        <<ESP-IDF>>
        +esp_vfs_fat_sdspi_mount()
        +esp_vfs_fat_sdcard_unmount()
    }

    class sdspi_host {
        <<ESP-IDF>>
        +spi_bus_initialize()
        +SDSPI_HOST_DEFAULT()
        +SDSPI_DEVICE_CONFIG_DEFAULT()
    }

    sdcard_storage ..> hw_config : 讀取引腳設定
    sdcard_storage --> esp_vfs_fat : 掛載 FAT 檔案系統
    sdcard_storage --> sdspi_host : 初始化 SPI 匯流排
    factory_app_main --> sdcard_storage : 呼叫掛載／解除掛載
    factory_app_main ..> esp_vfs_fat : 使用 VFS (fopen/fread)
```

---

## API 參考

### `sdcard_mount`

```c
esp_err_t sdcard_mount(void);
```

使用 SPI 將 SD 卡掛載至 `SD_MOUNT_POINT`。

**行為：**

1. 若已掛載則立即回傳 `ESP_OK`——透過 `card != NULL` 進行冪等性防護。
2. 初始化 SPI 匯流排（`spi_bus_initialize`）一次——由 `spi_bus_inited` 把關；後續呼叫會跳過此步驟。
3. 使用 `SD_CS` 與 `SD_SPI_HOST` 設定 SDSPI 裝置。
4. 透過 `esp_vfs_fat_sdspi_mount` 掛載，採用以下原則：
   - `format_if_mount_failed = false`——絕不對卡片進行破壞性的格式化
   - `max_files = 4`
   - `disk_status_check_enable = true`
5. 當 `FACTORY_LOG_LEVEL` 為非零值時，將卡片資訊列印至 `stdout`。

**傳回值：** 成功時為 `ESP_OK`，否則為 SPI 匯流排初始化或 FAT 掛載所傳回的第一個 `esp_err_t` 錯誤。

**錯誤處理：** 錯誤會以 `ESP_LOGE` 記錄（一律可見）。呼叫端會檢查傳回值，並透過顯示模組向使用者顯示狀態訊息。

---

### `sdcard_unmount`

```c
void sdcard_unmount(void);
```

卸載 SD 卡並釋放 FAT 層，但**刻意保留 SPI 匯流排**。

**行為：**

1. 若 `card == NULL` 則不做任何動作。
2. 呼叫 `esp_vfs_fat_sdcard_unmount(SD_MOUNT_POINT, card)`，並將 `card` 重設為 `NULL`。
3. **不會**呼叫 `spi_bus_free`——這是刻意設計，避免與共用或依賴相同 SPI 週邊狀態的 ST7796 TFT 顯示驅動程式產生衝突。該匯流排保持可用，供下一次 `sdcard_mount` 呼叫重新使用。

---

## 靜態狀態

| 變數 | 型別 | 用途 |
|---|---|---|
| `card` | `sdmmc_card_t *` | 由 `esp_vfs_fat_sdspi_mount` 傳回的控制代碼；卸載時為 `NULL` |
| `spi_bus_inited` | `bool` | 防止在重複的掛載／卸載週期中對 SPI 匯流排進行多次初始化 |

兩個變數皆為檔案靜態（file-static），使整個模組成為單例（singleton）——對這個單一任務的工廠應用程式而言相當合適。

---

## 資料流

### 掛載順序

```mermaid
sequenceDiagram
    participant MAIN as main.c
    participant STORE as sdcard.c
    participant SPIDRV as spi_master
    participant FATDRV as esp_vfs_fat

    MAIN->>STORE: sdcard_mount()
    alt 已掛載（card != NULL）
        STORE-->>MAIN: ESP_OK（無操作）
    else 首次掛載／解除掛載後重新掛載
        alt SPI 匯流排尚未初始化
            STORE->>SPIDRV: spi_bus_initialize(SD_SPI_HOST, bus_cfg, SPI_DMA_CH_AUTO)
            SPIDRV-->>STORE: ESP_OK／錯誤
        end
        STORE->>FATDRV: esp_vfs_fat_sdspi_mount(SD_MOUNT_POINT, host, slot, mount_cfg, &card)
        FATDRV-->>STORE: ESP_OK／錯誤
        STORE-->>MAIN: ESP_OK／錯誤
    end
```

### 卸載序列

```mermaid
sequenceDiagram
    participant MAIN as main.c
    participant STORE as sdcard.c
    participant FATDRV as esp_vfs_fat

    MAIN->>STORE: sdcard_unmount()
    alt card != NULL
        STORE->>FATDRV: esp_vfs_fat_sdcard_unmount(SD_MOUNT_POINT, card)
        FATDRV-->>STORE: (void)
        STORE->>STORE: card = NULL
        Note over STORE: spi_bus_inited 維持為 true\nSPI 匯流排保持作用中
    end
    STORE-->>MAIN: (void)
```

---

## 工廠應用程式中的使用模式

SD 卡絕不會被永久保持掛載。`main.c` 中的每個使用端都遵循相同的**掛載 → 使用 → 卸載**模式：

```mermaid
flowchart TD
    START([使用者操作／啟動])
    PROBE["probe_sd_files()"]
    FW_UPDATE["action_sd_update()"]
    RES_UPDATE["action_sd_update_res()"]

    MOUNT["sdcard_mount()"]
    CHECK{掛載成功嗎？}
    USE["fopen / fread / fwrite\n（POSIX 透過 VFS）"]
    UNMOUNT["sdcard_unmount()"]
    ERR["在顯示器上顯示錯誤\n顏色為紅色"]

    START --> PROBE & FW_UPDATE & RES_UPDATE
    PROBE & FW_UPDATE & RES_UPDATE --> MOUNT
    MOUNT --> CHECK
    CHECK -- 否 --> ERR
    CHECK -- 是 --> USE
    USE --> UNMOUNT
```

### 呼叫端摘要

| `main.c` 中的呼叫端 | 何時被呼叫 | 用途 |
|---|---|---|
| `probe_sd_files()` | 開機時，以及任何燒錄操作失敗之後 | 偵測 `esp3dfw.bin` / `ui_resources.bin` 是否存在，以啟用或將選單項目顯示為灰色 |
| `action_sd_update()` | 使用者選擇「SD → app0」或「SD → app1」時 | 讀取 `esp3dfw.bin`，並透過 `esp_ota_write` 以 1 KB 為單位寫入目標 OTA 分割區；成功或失敗後皆會呼叫 `sdcard_unmount` |
| `action_sd_update_res()` | 使用者選擇「SD → resources」時 | 讀取 `ui_resources.bin`，並透過 `esp_partition_write` 直接寫入 `ui_resources` 資料分割區；燒錄前會先驗證 16 位元組的建置標頭 |

---

## 燒錄操作流程

下圖說明儲存體模組如何參與完整的韌體更新流程：

```mermaid
flowchart TD
    A([使用者選擇 SD 更新]) --> B["sdcard_mount()"]
    B --> C{掛載成功嗎？}
    C -- 否 --> D["顯示 'No SD card!' 狀態"]
    C -- 是 --> E["fopen(esp3dfw.bin)"]
    E --> F{找到檔案嗎？}
    F -- 否 --> G["顯示 'No esp3dfw.bin!' 狀態"]
    G --> H["sdcard_unmount()"]
    F -- 是 --> I["驗證檔案大小\n與分割區大小"]
    I --> J{大小有效嗎？}
    J -- 否 --> K["顯示 'Invalid size!' 狀態\nsdcard_unmount()"]
    J -- 是 --> L["esp_ota_begin()"]
    L --> M["迴圈：fread 1 KB 區塊\n→ esp_ota_write\n→ draw_progress()"]
    M --> N{所有位元組都已寫入？}
    N -- 錯誤 --> O["esp_ota_abort()\nfclose\nsdcard_unmount()"]
    N -- 是 --> P["esp_ota_end()\nesp_ota_set_boot_partition()"]
    P --> Q["fclose\n重新命名為 esp3dfw.ok\nsdcard_unmount()"]
    Q --> R["esp_restart()"]
```

---

## 記錄

此模組的記錄遵循 factory-app 的慣例：

| 巨集 | 能見度 | 用途 |
|---|---|---|
| `FACTORY_LOGD(TAG, ...)` | 僅在 `FACTORY_LOG_LEVEL != 0` 時 | 詳細進度：開始掛載、已掛載的路徑、已卸載 |
| `ESP_LOGE(TAG, ...)` | 一律輸出 | 致命錯誤：SPI 匯流排初始化失敗、掛載失敗 |
| `ESP_LOGW(TAG, ...)` | 一律輸出 | 非致命警告：掛載失敗（卡片未插入） |

### SD stack 靜音

在應用程式啟動時，`factory_log_silence_sd_stack()`（來自 `factory_log.h`）會將所有 ESP-IDF SD 子系統的記錄標籤設為 `ESP_LOG_NONE`：

```
sdmmc, vfs_fat_sdmmc, sdmmc_periph, sdmmc_req,
sdmmc_common, fatfs, sdspi, sd_diskio
```

這可避免 ESP-IDF SD 堆疊中詳細的初始化輸出干擾 factory app 的主控台。`sdcard.c` 本身所產生的錯誤仍會輸出，因為它們直接使用 `ESP_LOGE` / `ESP_LOGW`——這些不會被套用至 SDK 驅動的個別標籤過濾器所抑制。

---

## 設計決策

### 解除掛載後保留 SPI 總線

為 SD 卡初始化的 SPI 總線永遠不會被釋放，即使在 `sdcard_unmount` 之後也一樣。這一點在原始碼中有直接記載：

> *「保留已初始化的 SPI 總線——釋放它可能干擾 TFT SPI。該總線將在下次掛載時重複使用。」*

同一個 factory app 中的 ST7796 顯示驅動程式（`st7796.c`）也使用 SPI。在兩次 SD 存取之間呼叫 `spi_bus_free` 有可能干擾顯示周邊裝置。在這種資源受限、單一任務的 factory 情境中（沒有外部資源仲裁層），保留總線是正確的取捨。

### 不自動格式化

`format_if_mount_failed = false` 可確保 factory app 絕不會意外摧毀 SD 卡內的內容。這一點非常關鍵：SD 卡通常是技術人員的卡，裡面可能存放了適用於不同開發板的多个韌體二進位檔。

### 按需掛載／解除掛載

SD 卡只在每次操作期間掛載，操作完成後立即解除掛載。這使得在需要大量顯示繪製的過程中，FAT 層保持未啟用狀態，並可避免開發板在操作中途斷電時，讓 SD 卡處於不一致的狀態。

### 冪等的掛載保護

`sdcard_mount` 開頭的 `card != NULL` 檢查，讓這個函式可以安全地多次呼叫，而不會重複初始化 FAT 層。這點很重要，因為 `probe_sd_files` 在啟動時以及某些錯誤恢復路徑之後都會被呼叫——呼叫者不需要自行追蹤掛載狀態。

---

## 硬體設定

所有引腳指派與總線參數都集中在 `hw_config.h` 中。儲存模組會讀取以下常數：

| 常數 | 角色 |
|---|---|
| `SD_MOSI` | 輸出至 SD 卡的 SPI 資料 |
| `SD_MISO` | 來自 SD 卡的 SPI 資料輸入 |
| `SD_CLK` | SPI 時脈 |
| `SD_CS` | SD 卡晶片選取（低電位有效） |
| `SD_SPI_HOST` | ESP-IDF SPI 主機識別碼（例如 `SPI2_HOST`） |
| `SD_FREQ_KHZ` | SD 存取的 SPI 時脈最高頻率 |
| `SD_MOUNT_POINT` | VFS 掛載路徑（例如 `"/sdcard"`） |

SPI 匯流排的設定為 `max_transfer_sz = 4096` 位元組,並使用 `SPI_DMA_CH_AUTO` 自動選擇 DMA 通道。

---

## 相關模組

| 模組 | 關係 |
|---|---|
| [esp32s3_bzm_tft35_gt911_factory_app_main](esp32s3_bzm_tft35_gt911_factory_app_main.md) | 直接取用者——呼叫 `sdcard_mount` / `sdcard_unmount`,並透過 VFS 執行所有 POSIX 檔案 I/O |
| [esp32s3_bzm_tft35_gt911_factory_app_display](esp32s3_bzm_tft35_gt911_factory_app_display.md) | 共用 SPI 週邊(ST7796);刻意保留 SPI 匯流排的設計正是因為這項共同相依性 |
| [esp32s3_bzm_tft35_gt911_factory_app_input](esp32s3_bzm_tft35_gt911_factory_app_input.md) | 無直接相依;輸入事件透過 `main.c` 間接触發 SD 操作 |
| [esp32s3_bzm_tft35_gt911_factory_app_tools](esp32s3_bzm_tft35_gt911_factory_app_tools.md) | 主機端的燒錄指令碼,用於最初燒錄基於 SD 的二進位檔案;執行時期不依賴此模組 |
| [esp32s3_bzm_tft35_gt911_bsp](esp32s3_bzm_tft35_gt911_bsp.md) | 正常執行韌體的開發板支援套件;在 factory app 執行期間不會作用 |

對於採用相同 factory app 模式的開發板上的類似儲存模組,請參見:
- [pibot_pendant_v1_0_factory_app_storage](pibot_pendant_v1_0_factory_app_storage.md)
- [esp32s3_8048s070c_factory_app_storage](esp32s3_8048s070c_factory_app_storage.md)

如需更完整的 factory app 背景(分割區配置、開機程式互動、OTA 工作流程),請參見 [`factory_app_technical_doc.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/factory_app_technical_doc.md)。
