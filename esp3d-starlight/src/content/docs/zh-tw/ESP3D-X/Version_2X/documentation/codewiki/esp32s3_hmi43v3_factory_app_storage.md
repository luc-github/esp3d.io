---
title: "esp32s3_hmi43v3_factory_app_storage"
---

# esp32s3_hmi43v3_factory_app_storage

ESP32-S3 HMI43V3 出廠／救援應用程式的 SD 卡儲存驅動程式。此模組提供唯一的外部儲存存取點：它透過 SPI 掛載 SD 卡，將其公開為 POSIX VFS 路徑，並在每次操作後乾淨地卸載。所有商業邏輯（檔案探查、OTA 寫入、分割區燒錄）都位於[出廠應用程式主模組](esp32s3_hmi43v3_factory_app_main.md)；此模組只負責 SPI 匯流排的生命週期與 FAT-VFS 掛載點。

---

## 總覽

儲存模組是一個單一檔案的子系统（`sdcard.c`），它將 ESP-IDF 的 `sdspi_host` + `esp_vfs_fat` 堆疊包裝成兩個簡單的操作：**掛載**與**卸載**。

### 主要特性

| 屬性 | 值 |
|----------|-------|
| 介面 | SPI（`sdspi_host`） |
| 檔案系統 | 透過 `esp_vfs_fat` 的 FAT |
| 掛載點 | 由 `hw_config.h` 中的 `SD_MOUNT_POINT` 定義 |
| 最大開啟檔案數 | 4 |
| 失敗時自動格式化 | **停用** — 出廠應用程式絕不可重新格式化使用者的卡片 |
| 磁碟狀態檢查 | 啟用 |
| 卸載時拆除 SPI 匯流排 | **否** — 匯流排在各次操作之間保持存活（請參閱[設計決策](#設計決策)） |
| RTOS 任務 | 無 — 所有操作都在主出廠任務中同步執行 |

---

## 模組在出廠應用程式中的位置

此儲存子模組是共同構成 [esp32s3_hmi43v3_factory_app](esp32s3_hmi43v3_factory_app.md) 的五個子模組之一：

```mermaid
graph TD
    FACTORY["esp32s3_hmi43v3_factory_app"]

    FACTORY --> MAIN["esp32s3_hmi43v3_factory_app_main\nmain.c - 選單協調、OTA 邏輯"]
    FACTORY --> DISPLAY["esp32s3_hmi43v3_factory_app_display\ngfx.c + rm68120.c - 幀緩衝區與 i80 LCD 驅動程式"]
    FACTORY --> INPUT["esp32s3_hmi43v3_factory_app_input\n觸控／按鍵／編碼器／蜂鳴器（在此開發板上多數為空操作）"]
    FACTORY --> STORAGE["esp32s3_hmi43v3_factory_app_storage\nsdcard.c - SPI SD 卡掛載／卸載"]
    FACTORY --> TOOLS["esp32s3_hmi43v3_factory_app_tools\nflash_all.py / flash_factory.py / 字型與快照工具"]

    MAIN -->|"sdcard_mount()\nsdcard_unmount()"| STORAGE
    MAIN -. "fopen / fread / fwrite\n透過 POSIX VFS" .-> STORAGE

    style STORAGE fill:#d0e8ff,stroke:#2277cc,color:#000
```

> 只有 `main.c` 會呼叫此模組。顯示與輸入子模組沒有儲存體的相依性。

---

## 架構

```mermaid
graph LR
    subgraph "工廠應用程式 (主任務)"
        MAIN["main.c\napp_main / probe_sd_files\naction_sd_update\naction_sd_update_res"]
    end

    subgraph "esp32s3_hmi43v3_factory_app_storage (sdcard.c)"
        SDMOUNT["sdcard_mount()"]
        SDUNMOUNT["sdcard_unmount()"]
        STATE["模組狀態\nsdmmc_card_t *card\nbool spi_bus_inited"]
    end

    subgraph "ESP-IDF 驅動程式"
        SPIDRV["spi_bus_initialize()\nSPI_DMA_CH_AUTO"]
        VFSFAT["esp_vfs_fat_sdspi_mount()\nesp_vfs_fat_sdcard_unmount()"]
        SDSPI["driver/sdspi_host\nsdmmc_cmd"]
        POSIX["POSIX VFS\n(fopen / fread / fclose)"]
    end

    subgraph "硬體"
        SPIBUS["SPI 匯流排\n(SD_SPI_HOST)"]
        SDCARD["MicroSD 記憶卡\nFAT32"]
    end

    MAIN -->|"sdcard_mount()"| SDMOUNT
    MAIN -->|"sdcard_unmount()"| SDUNMOUNT
    MAIN -. "透過 VFS 的 fopen / fread" .-> POSIX
    SDMOUNT --> STATE
    SDUNMOUNT --> STATE
    SDMOUNT --> SPIDRV
    SDMOUNT --> VFSFAT
    SDUNMOUNT --> VFSFAT
    VFSFAT --> SDSPI
    VFSFAT --> POSIX
    SPIDRV --> SPIBUS
    SDSPI --> SPIBUS
    SPIBUS --> SDCARD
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
    factory_app_main --> sdcard_storage : 呼叫掛載 / 解除掛載
    factory_app_main ..> esp_vfs_fat : 使用 VFS（fopen / fread）
```

---

## 硬體組態

所有 GPIO 指派與時序常數皆定義於 `hw_config.h`（開發板專屬標頭檔，不屬於本子模組）。本模組僅參照以下巨集：

| 常數 | 用途 |
|----------|------|
| `SD_MOSI` | SPI 資料輸出至 SD 卡 |
| `SD_MISO` | SPI 資料自 SD 卡輸入 |
| `SD_CLK` | SPI 時脈 |
| `SD_CS` | SD 卡晶片選取（低電位有效） |
| `SD_SPI_HOST` | ESP-IDF SPI 主機識別碼（例如 `SPI2_HOST`） |
| `SD_FREQ_KHZ` | SD 存取的 SPI 時脈最高頻率（kHz） |
| `SD_MOUNT_POINT` | VFS 掛載路徑（例如 `"/sdcard"`） |

SPI 匯流排的設定為 `max_transfer_sz = 4096` 位元組，並使用 `SPI_DMA_CH_AUTO` 自動選擇 DMA 通道。

> **開發板情境：** 在 HMI43V3 上，RM68120 螢幕使用的是 **16 位元 i80 並列匯流排**，而非 SPI。因此 SD 卡是 `SD_SPI_HOST` 週邊上唯一的 SPI 裝置。實體引腳指派請參見 [esp32s3_hmi43v3_bsp](esp32s3_hmi43v3_bsp.md)。

### VFS FAT 掛載參數

| 參數 | 值 | 理由 |
|-----------|-------|-----------|
| `format_if_mount_failed` | `false` | 絕不可無聲地重新格式化技術人員的卡 |
| `max_files` | `4` | 對出廠工作流程已足夠（韌體＋資源＋預留控制代碼） |
| `allocation_unit_size` | `0` | 使用檔案系統預設的叢集大小 |
| `disk_status_check_enable` | `true` | 啟用硬體層級的卡片存在偵測驗證 |

---

## API 參考

### `sdcard_mount`

```c
esp_err_t sdcard_mount(void);
```

將 SD 卡以 FAT VFS 的方式掛載至 `SD_MOUNT_POINT`。

**行為：**

1. **冪等性防護** —— 若 `card != NULL`，函式會立即回傳 `ESP_OK`，不會重新初始化任何東西。
2. 第一次呼叫時會使用 `spi_bus_initialize()` 與 `SPI_DMA_CH_AUTO` 初始化 SPI bus。後續呼叫（卸載之後）會跳過初始化步驟，因為 `spi_bus_inited` 仍為 `true`。
3. 使用電路板的 CS 接腳與 `hw_config.h` 中的頻率來設定 SDSPI 裝置。
4. 呼叫 `esp_vfs_fat_sdspi_mount()`，將該卡註冊到 VFS 的 `SD_MOUNT_POINT`。
5. 當 `FACTORY_LOG_LEVEL` 為非零時，會透過 `sdmmc_card_print_info()` 列印卡的幾何資訊。

**回傳值：**

| 值 | 意義 |
|-------|---------|
| `ESP_OK` | 掛載成功（或原本就已掛載） |
| `ESP_ERR_*`（來自 `spi_bus_initialize`） | SPI bus 初始化失敗 —— 以 `ESP_LOGE` 記錄 |
| `ESP_ERR_*`（來自 `esp_vfs_fat_sdspi_mount`） | FAT 掛載失敗（例如卡片不存在）—— 以 `ESP_LOGW` 記錄 |

**呼叫者責任：** 在 `SD_MOUNT_POINT` 進行任何檔案 I/O 之前，一律必須檢查回傳值。

---

### `sdcard_unmount`

```c
void sdcard_unmount(void);
```

卸載 FAT VFS 並清除內部的卡片控制代碼。

**行為：**

1. 若 `card == NULL`（未掛載），此函式即為空操作（no-op），會靜默返回。
2. 呼叫 `esp_vfs_fat_sdcard_unmount()` 並設定 `card = NULL`。
3. **不會釋放 SPI 總線。** `spi_bus_inited` 會保持為 `true`，因此已初始化的總線可在下一次 `sdcard_mount()` 呼叫時重複使用，省去重新初始化的額外開銷。

---

## 靜態狀態

| 變數 | 型別 | 用途 |
|----------|------|---------|
| `card` | `sdmmc_card_t *` | 由 `esp_vfs_fat_sdspi_mount` 返回的控制代碼；卸載時為 `NULL` |
| `spi_bus_inited` | `bool` | 防止在重複的掛載／卸載循環中對 SPI 總線進行重複初始化 |

這兩個變數皆為檔案靜態（file-static），使該模組成為單例（singleton）——對於這個單一任務的工廠應用而言相當合適。

---

## 狀態模型

```mermaid
stateDiagram-v2
    [*] --> UNINITIALIZED : 開機上電\ncard=NULL，spi_bus_inited=false

    UNINITIALIZED --> BUS_INIT_FAILED : spi_bus_initialize() != ESP_OK
    BUS_INIT_FAILED --> UNINITIALIZED : 呼叫端重試 sdcard_mount()

    UNINITIALIZED --> BUS_READY : spi_bus_initialize() == ESP_OK\nspi_bus_inited = true

    BUS_READY --> MOUNT_FAILED : esp_vfs_fat_sdspi_mount() != ESP_OK
    MOUNT_FAILED --> BUS_READY : 呼叫端重試 sdcard_mount()

    BUS_READY --> MOUNTED : esp_vfs_fat_sdspi_mount() == ESP_OK\ncard != NULL

    MOUNTED --> MOUNTED : 再次呼叫 sdcard_mount()\n（立即回傳 ESP_OK）

    MOUNTED --> BUS_READY : sdcard_unmount()\ncard = NULL\nspi_bus_inited 維持 true

    BUS_READY --> MOUNTED : 重試 sdcard_mount()\n（跳過 spi_bus_initialize）
```

| 狀態 | `card` | `spi_bus_inited` |
|-------|--------|-----------------|
| `UNINITIALIZED` | `NULL` | `false` |
| `BUS_READY` | `NULL` | `true` |
| `MOUNTED` | 有效指標 | `true` |

---

## 資料流程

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
    else 首次掛載或卸載後重新掛載
        alt SPI 匯流排尚未初始化
            STORE->>SPIDRV: spi_bus_initialize(SD_SPI_HOST, bus_cfg, SPI_DMA_CH_AUTO)
            SPIDRV-->>STORE: ESP_OK / 錯誤
            alt 錯誤
                STORE-->>MAIN: 傳回錯誤（ESP_LOGE）
            end
            Note over STORE: spi_bus_inited = true
        end
        STORE->>FATDRV: esp_vfs_fat_sdspi_mount(SD_MOUNT_POINT, host, slot, mount_cfg, &card)
        FATDRV-->>STORE: ESP_OK / 錯誤
        alt 錯誤
            STORE-->>MAIN: 傳回錯誤（ESP_LOGW）
        else 成功
            Note over STORE: card != NULL
            STORE-->>MAIN: ESP_OK
        end
    end
```

### 卸載順序

```mermaid
sequenceDiagram
    participant MAIN as main.c
    participant STORE as sdcard.c
    participant FATDRV as esp_vfs_fat

    MAIN->>STORE: sdcard_unmount()
    alt card == NULL
        Note over STORE: 無操作,靜默返回
    else card 已掛載
        STORE->>FATDRV: esp_vfs_fat_sdcard_unmount(SD_MOUNT_POINT, card)
        FATDRV-->>STORE: (void)
        Note over STORE: card = NULL\nspi_bus_inited 維持為 true
        STORE-->>MAIN: (void)
    end
```

---

## 工廠應用程式中的使用模式

SD 卡永遠不會被永久保持掛載。`main.c` 中的每個使用端都遵循相同的**掛載 → 使用 → 卸載**模式：

```mermaid
flowchart TD
    START([使用者操作或啟動])
    PROBE["probe_sd_files()"]
    FW_UPDATE["action_sd_update()"]
    RES_UPDATE["action_sd_update_res()"]

    MOUNT["sdcard_mount()"]
    CHECK{掛載成功嗎？}
    USE["fopen / fread / fwrite\n（透過 VFS 於 SD_MOUNT_POINT 的 POSIX）"]
    UNMOUNT["sdcard_unmount()"]
    ERR["在顯示器上顯示錯誤狀態\n（紅字）"]

    START --> PROBE & FW_UPDATE & RES_UPDATE
    PROBE & FW_UPDATE & RES_UPDATE --> MOUNT
    MOUNT --> CHECK
    CHECK -- 否 --> ERR
    CHECK -- 是 --> USE
    USE --> UNMOUNT
```

### 呼叫者總覽

| `main.c` 中的呼叫者 | 觸發時機 | SD 卡用途 |
|--------------------|--------------|-----------------|
| `probe_sd_files()` | 開機時,以及某些失敗復原路徑之後 | 偵測 `esp3dfw.bin` / `ui_resources.bin` 是否存在,以啟用或反灰(不可用)對應的選單項目;掃描完成後立即卸載 |
| `action_sd_update()` | 使用者在 "SD → app0" 或 "SD → app1" 上觸控 Confirm (✓) | 以 1 KB 為單位透過 `fread` 讀取 `esp3dfw.bin`,並透過 `esp_ota_write` 寫入 OTA 分割區;完成後重新命名為 `.ok` / `.bad` |
| `action_sd_update_res()` | 使用者在 "SD → resources" 上觸控 Confirm (✓) | 讀取 `ui_resources.bin`,驗證 16 位元組的建置標頭,並透過 `esp_partition_write` 直接寫入 `ui_resources` 資料分割區 |

---

## 燒錄操作流程

下圖說明儲存模組如何參與從使用者於選單中選擇、直到重新開機的完整韌體更新流程：

```mermaid
flowchart TD
    A([使用者選擇 SD 韌體更新]) --> B["sdcard_mount()"]
    B --> C{掛載成功嗎？}
    C -- 否 --> D["顯示 'No SD card!' 狀態\n(sdcard_unmount 為空操作)"]
    C -- 是 --> E["fopen(esp3dfw.bin)"]
    E --> F{找到檔案嗎？}
    F -- 否 --> G["顯示 'No esp3dfw.bin!'\nfclose\nsdcard_unmount()"]
    F -- 是 --> I["驗證檔案大小\n與目標分割區大小相比"]
    I --> J{大小是否有效？}
    J -- 否 --> K["顯示 'Invalid size!'\nfclose\nsdcard_unmount()"]
    J -- 是 --> L["esp_ota_begin()"]
    L --> M["迴圈：fread 1 KB 區塊\n-> esp_ota_write\n-> draw_progress()"]
    M --> N{所有位元組都已寫入？}
    N -- 錯誤 --> O["esp_ota_abort()\nfclose\nsdcard_unmount()"]
    N -- 是 --> P["esp_ota_end()\nesp_ota_set_boot_partition()"]
    P --> Q["fclose\n重新命名為 esp3dfw.ok\nsdcard_unmount()"]
    Q --> R["esp_restart()"]
```

---

## 日誌

| 巨集 | 可見性 | 用途 |
|-------|-----------|---------|
| `FACTORY_LOGD(TAG, ...)` | 僅在 `FACTORY_LOG_LEVEL != 0` 時 | 詳細進度：開始掛載、已掛載的路徑、已掛載的防護檢查、已卸載 |
| `ESP_LOGE(TAG, ...)` | 永遠 | 致命錯誤：SPI 匯流排初始化失敗 |
| `ESP_LOGW(TAG, ...)` | 永遠 | 非致命警告：FAT 掛載失敗（卡片不存在或無法讀取） |
| `sdmmc_card_print_info(stdout, card)` | 僅在 `FACTORY_LOG_LEVEL != 0` 時 | 掛載成功時印出卡片幾何資訊（容量、速度等級、匯流排寬度） |

### SD Stack 靜音

在應用程式啟動時，`factory_log_silence_sd_stack()`（來自 `factory_log.h`）會將所有 ESP-IDF SD 子系統的 log tag 設為 `ESP_LOG_NONE`：

```
sdmmc, vfs_fat_sdmmc, sdmmc_periph, sdmmc_req,
sdmmc_common, fatfs, sdspi, sd_diskio
```

這可避免 ESP-IDF SD 堆疊詳細的初始化輸出干擾工廠應用的主控台。來自 `sdcard.c` 本身的錯誤永遠都會顯示，因為它們直接使用 `ESP_LOGE` / `ESP_LOGW`——這些會繞過套用在 SDK 驅動程式上的標籤篩選器。

---

## 設計決策

### 卸載後仍保留 SPI 匯流排

SPI 匯流排只在第一次呼叫 `sdcard_mount()` 時初始化一次，而且**永遠不會被釋放**，即使在 `sdcard_unmount()` 之後也一樣。原始碼中的行內註解寫著：

> *「保持 SPI 匯流排已初始化——釋放它可能會干擾 TFT 的 SPI。下次掛載時會重複使用該匯流排。」*

**主機板專屬注意事項：** 在 HMI43V3 上，RM68120 顯示器使用的是 **i80 並行匯流排**（而非 SPI），因此沒有 TFT 裝置會與 `SD_SPI_HOST` 競爭。此行內註解是从 BSP 集合中所有主機板共用的工廠應用範本沿用而來（在 `esp32s3_bzm_tft35_gt911` 這類主機板上，ST7796 顯示器確實會共用 SPI 週邊——請參見 [esp32s3_bzm_tft35_gt911_factory_app_storage](esp32s3_bzm_tft35_gt911_factory_app_storage.md)）。在這塊主機板上，保留匯流排仍然是正確的做法，原因如下：

1. 可避免在每次掛載／卸載週期中都執行 `spi_bus_initialize()` 的額外開銷（在單一次工廠作業階段中會被呼叫多次）。
2. 可在所有主機板之間維持一致且可預測的程式碼模式，而無需在這份共用範本檔案中加入主機板專屬的 `#ifdef` 分支。

### 不自動格式化

`format_if_mount_failed = false` 可確保工廠應用永遠不會意外摧毀 SD 卡的內容。這張卡通常是技術人員的卡，可能存放多種主機板版本的韌體二進位檔。

### 依需求掛載／卸載

SD 卡只在每次單一操作的期間掛載，之後立即卸載。這樣可：

- 在需要大量顯示繪製的過程中保持 FAT 層處於非活動狀態（工廠選單的重繪是由 i80 DMA 驅動，與 SD 無關）。
- 避免主機板在操作中途失去電源時，讓卡片處於不一致的狀態。
- 讓 VFS 路徑能乾淨地反映卡片是否存在：收到掛載錯誤的呼叫端知道卡片是缺席的，而不是在讀取中途才發現。

### 冪等的掛載保護

在 `sdcard_mount()` 開頭的 `card != NULL` 檢查，使此函式可安全地多次呼叫，而不會重複初始化 FAT 層。`probe_sd_files()` 會在啟動時以及某些失敗回覆路徑後被呼叫——呼叫端不需要自行追蹤掛載狀態。

---

## 相關模組

| 模組 | 關係 |
|--------|-------------|
| [esp32s3_hmi43v3_factory_app_main](esp32s3_hmi43v3_factory_app_main.md) | 唯一的呼叫者——呼叫 `sdcard_mount()` / `sdcard_unmount()`，並透過 VFS 執行所有 POSIX 檔案 I/O（`probe_sd_files`、`action_sd_update`、`action_sd_update_res`） |
| [esp32s3_hmi43v3_factory_app_display](esp32s3_hmi43v3_factory_app_display.md) | 使用 i80 並行匯流排（而非 SPI）；在執行時期不依賴本模組的 SPI 匯流排 |
| [esp32s3_hmi43v3_factory_app_input](esp32s3_hmi43v3_factory_app_input.md) | 無直接依賴；`main.c` 中的觸控事件會間接觸發 SD 操作 |
| [esp32s3_hmi43v3_factory_app_tools](esp32s3_hmi43v3_factory_app_tools.md) | 主機端的燒錄指令碼，用於最初燒寫存放於 SD 卡上的二進位檔；無執行時期依賴 |
| [esp32s3_hmi43v3_bsp](esp32s3_hmi43v3_bsp.md) | 提供 `hw_config.h`，其中包含此處所使用的 `SD_*` 引腳與頻率巨集 |
| [esp32s3_hmi43v3_factory_app](esp32s3_hmi43v3_factory_app.md) | 上層模組——完整的工廠應用情境，包括分割區配置、開機程式互動、i80 顯示器設計以及 OTA 工作流程 |
| [pibot_pendant_v1_0_factory_app_storage](pibot_pendant_v1_0_factory_app_storage.md) | PiBot 手持器上的類似模組（相同的 SPI-FAT 模式；該主機板有實體蜂鳴器／編碼器／按鍵） |
| [esp32s3_bzm_tft35_gt911_factory_app_storage](esp32s3_bzm_tft35_gt911_factory_app_storage.md) | 最接近的兄弟模組——相同的實作範本；其顯示器共用 SPI 匯流排，這就是保留匯流排的註解會提到 TFT SPI 的原因 |
| [esp32s3_8048s070c_factory_app_storage](esp32s3_8048s070c_factory_app_storage.md) | 7 吋 RGB 顯示器主機板上的類似模組 |
