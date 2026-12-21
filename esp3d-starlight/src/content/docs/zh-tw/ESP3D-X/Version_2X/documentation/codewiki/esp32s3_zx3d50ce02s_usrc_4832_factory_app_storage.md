---
title: "esp32s3_zx3d50ce02s_usrc_4832 — 工廠應用程式:儲存模組"
---

# esp32s3_zx3d50ce02s_usrc_4832 — 工廠應用程式:儲存模組

## 總覽

`esp32s3_zx3d50ce02s_usrc_4832` 工廠應用程式中的 **Storage** 子模組,提供復原韌體存取 SD 卡的能力。它以單一原始檔實作:

```
boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/main/sdcard.c
```

它的兩個公開函式 —— `sdcard_mount` 與 `sdcard_unmount` —— 是出廠應用程式與掛載於 SD 卡上的 FAT 檔案系統之間唯一的閘道。所有讀取或寫入 SD 卡的操作（韌體燒錄、UI 資源燒錄、螢幕快照、檔案探查）都會經過此模組。

> **上層脈絡：** 完整的出廠應用程式請參見 [esp32s3_zx3d50ce02s_usrc_4832_factory_app](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md)，開發板硬體設定請參見 [esp32s3_zx3d50ce02s_usrc_4832_bsp](esp32s3_zx3d50ce02s_usrc_4832_bsp.md)。

---

## 模組在出廠應用程式中的位置

```mermaid
graph TD
    subgraph FactoryApp ["出廠應用 - esp32s3_zx3d50ce02s_usrc_4832"]
        MAIN["main.c\n(app_main)"]
        DISPLAY["顯示\ngfx.c / st7796_i80.c"]
        INPUT["輸入\n按鈕 / 編碼器 / 觸控 / 蜂鳴器"]
        STORAGE["★ 儲存\nsdcard.c"]
        TOOLS["開發工具\nflash_all.py / flash_factory.py"]
    end

    MAIN -->|"sdcard_mount()\nsdcard_unmount()"| STORAGE
    MAIN --> DISPLAY
    MAIN --> INPUT

    STORAGE -->|VFS 路徑 /sdcard/| ESPIDF["ESP-IDF\nesp_vfs_fat\nsdspi_host\nsdmmc_cmd"]
    ESPIDF --> SDCARD[("SD 卡\n(SPI)")]
```

---

## 架構

### 元件關聯性

```mermaid
graph LR
    subgraph sdcard_c ["sdcard.c"]
        MOUNT["sdcard_mount()"]
        UNMOUNT["sdcard_unmount()"]
        STATE_CARD["static sdmmc_card_t *card"]
        STATE_BUS["static bool spi_bus_inited"]
        MOUNT --> STATE_CARD
        MOUNT --> STATE_BUS
        UNMOUNT --> STATE_CARD
    end

    subgraph main_c ["main.c - 呼叫端"]
        PROBE["probe_sd_files()"]
        ACTION_FW["action_sd_update()"]
        ACTION_RES["action_sd_update_res()"]
        SNAP["snapshot_take()"]
    end

    subgraph hw_config_h ["hw_config.h - 開發板接腳常數"]
        PINS["SD_MOSI / SD_MISO\nSD_CLK / SD_CS\nSD_SPI_HOST\nSD_FREQ_KHZ\nSD_MOUNT_POINT"]
    end

    PROBE --> MOUNT
    PROBE --> UNMOUNT
    ACTION_FW --> MOUNT
    ACTION_FW --> UNMOUNT
    ACTION_RES --> MOUNT
    ACTION_RES --> UNMOUNT
    SNAP --> MOUNT

    MOUNT -->|"編譯時期讀取"| PINS
```

### 與 ESP-IDF 的相依性

| ESP-IDF 元件 | 用途 |
|---|---|
| `driver/spi_common.h` | `spi_bus_initialize()` —— 初始化共用的 SPI 匯流排 |
| `driver/sdspi_host.h` | `sdspi_device_config_t`、SD-over-SPI 主機介面卡 |
| `esp_vfs_fat.h` | `esp_vfs_fat_sdspi_mount()` / `esp_vfs_fat_sdcard_unmount()` —— FAT VFS 整合 |
| `sdmmc_cmd.h` | `sdmmc_card_t`、`sdmmc_card_print_info()` |
| `esp_log.h` | `ESP_LOGE` / `ESP_LOGW`,用於一律啟用的錯誤等級日誌記錄 |
| `factory_log.h` | `FACTORY_LOGD` —— 由 `FACTORY_LOG_LEVEL` 控管的除錯日誌 |

---

## 公開 API

### `sdcard_mount()`

```c
esp_err_t sdcard_mount(void);
```

初始化 SPI bus（僅第一次呼叫時），並將 SD 卡以 FAT VFS 的方式掛載到由 `SD_MOUNT_POINT` 所定義的路徑（通常為 `/sdcard`）。

**冪等性：**若內部的 `card` 指標不為 NULL，此函數會立即返回 `ESP_OK`，而不會重新掛載。

**回傳值：**
- `ESP_OK` — SD 卡已掛載；可透過標準 POSIX 呼叫（`fopen`、`fread`、`fwrite`、`fclose`、`rename`、`remove`）存取該 VFS 路徑。
- 任何 `esp_err_t` 錯誤碼 — SPI bus 初始化失敗，或 SD 卡未插入／無法掛載。

**第一次呼叫時的行為：**
1. 使用 `hw_config.h` 中的引腳常數建立 `spi_bus_config_t`，並呼叫 `spi_bus_initialize()`。
2. 以 `SD_CS` 與 `SD_SPI_HOST` 設定 `sdspi_device_config_t`。
3. 設定 `sdmmc_host_t.max_freq_khz = SD_FREQ_KHZ`。
4. 以 `format_if_mount_failed = false` 呼叫 `esp_vfs_fat_sdspi_mount()`。
5. 儲存所產生的 `sdmmc_card_t *` 控制代碼。
6. 當設定 `FACTORY_LOG_LEVEL` 時，會選擇性將 SD 卡資訊輸出至 `stdout`。

**副作用：**
- 將模組層級的 `spi_bus_inited = true` 旗標設為 true。
- 填入靜態的 `card` 指標。

---

### `sdcard_unmount()`

```c
void sdcard_unmount(void);
```

卸载 FAT VFS 並清除 `sdmmc_card_t` 控制代碼。

**注意:**SPI 匯流排本身在卸載／重新掛載的循環中是**刻意保持已初始化狀態**的。SPI 週邊與 TFT 顯示器驅動程式（`st7796_i80`）共用，或就位於其旁邊；對匯流排進行去初始化可能會干擾它。下次呼叫 `sdcard_mount()` 時會透明地重複使用該匯流排。

---

## 狀態機

```mermaid
stateDiagram-v2
    [*] --> Uninitialised : 開機\n(card=NULL, spi_bus_inited=false)

    Uninitialised --> BusReady : sdcard_mount()\nspi_bus_initialize() OK\nspi_bus_inited=true
    BusReady --> Mounted : esp_vfs_fat_sdspi_mount() OK\ncard != NULL
    Mounted --> Mounted : 再次呼叫 sdcard_mount()\n提前返回 ESP_OK,不做任何動作
    Mounted --> BusReady : sdcard_unmount()\ncard=NULL,匯流排保持存活
    BusReady --> Mounted : sdcard_mount()\n跳過 spi_bus_initialize()\ncard != NULL

    Uninitialised --> Uninitialised : sdcard_mount() 失敗\n匯流排初始化錯誤
    BusReady --> BusReady : sdcard_mount() 失敗\n卡片不存在或 FS 錯誤
```

---

## 資料流程

### 透過 SD 卡燒錄韌體／資源

```mermaid
sequenceDiagram
    participant MAIN as main.c
    participant STORAGE as sdcard.c
    participant VFS as ESP-IDF VFS/FAT
    participant SD as SD 卡（SPI）
    participant FLASH as 內部 Flash（OTA / 分割區）

    MAIN->>STORAGE: sdcard_mount()
    STORAGE->>VFS: spi_bus_initialize() [僅第一次呼叫]
    STORAGE->>VFS: esp_vfs_fat_sdspi_mount("/sdcard", ...)
    VFS->>SD: SPI - 卡初始化 + FAT 解析
    VFS-->>STORAGE: ESP_OK
    STORAGE-->>MAIN: ESP_OK

    MAIN->>VFS: fopen("/sdcard/esp3dfw.bin", "rb")
    loop 讀取 1 KB 區塊
        MAIN->>VFS: fread(buf, 1, 1024, fw_file)
        VFS->>SD: SPI 讀取
        SD-->>VFS: 資料
        VFS-->>MAIN: read_len 位元組
        MAIN->>FLASH: esp_ota_write(ota_handle, buf, read_len)
        MAIN->>MAIN: draw_progress(percent)
    end
    MAIN->>VFS: fclose(fw_file)
    MAIN->>VFS: rename("esp3dfw.bin", "esp3dfw.ok")

    MAIN->>STORAGE: sdcard_unmount()
    STORAGE->>VFS: esp_vfs_fat_sdcard_unmount("/sdcard", card)
    Note over STORAGE: SPI 匯流排維持存活（與 TFT 共用）
    STORAGE-->>MAIN: void
    MAIN->>MAIN: esp_restart()
```

### 啟動時的檔案探測

```mermaid
sequenceDiagram
    participant MAIN as main.c（probe_sd_files）
    participant STORAGE as sdcard.c
    participant VFS as VFS/FAT

    MAIN->>STORAGE: sdcard_mount()
    STORAGE-->>MAIN: ESP_OK 或錯誤

    alt 掛載成功
        MAIN->>VFS: fopen("/sdcard/esp3dfw.bin", "rb")
        VFS-->>MAIN: FILE* 或 NULL
        Note over MAIN: sd_has_fw = (f != NULL)

        MAIN->>VFS: fopen("/sdcard/ui_resources.bin", "rb")
        VFS-->>MAIN: FILE* 或 NULL
        Note over MAIN: sd_has_res = (f != NULL)

        MAIN->>STORAGE: sdcard_unmount()
    end

    Note over MAIN: 選單項目依 sd_has_fw / sd_has_res 著色
```

### 螢幕快照儲存至 SD 卡（選用的 `ENABLE_SNAPSHOT`）

```mermaid
sequenceDiagram
    participant MAIN as main.c (snapshot_take)
    participant STORAGE as sdcard.c
    participant GFX as gfx.c
    participant VFS as VFS/FAT

    MAIN->>STORAGE: sdcard_mount()
    STORAGE-->>MAIN: ESP_OK

    MAIN->>GFX: gfx_snapshot_begin("/sdcard/snapNNN.raw")
    GFX->>VFS: fopen(..., "wb")

    MAIN->>GFX: draw_menu() / draw_flashing_screen()
    Note over GFX: 每次gfx_flush()也會將像素寫入已開啟的.raw檔案

    MAIN->>GFX: gfx_snapshot_end()
    GFX->>VFS: fclose(raw_file)

    Note over MAIN: SD在此工作階段中保持掛載，供下一次快照使用
```

---

## 硬體組態

所有引腳指派與總線參數都是開發板專屬的常數，於編譯時期從 `hw_config.h` 解析取得。`sdcard.c` 本身不會出現任何原始的 GPIO 編號。

| 常數 | 用途 |
|---|---|
| `SD_MOSI` | GPIO — 連接至 SD 卡的 SPI MOSI |
| `SD_MISO` | GPIO — 來自 SD 卡的 SPI MISO |
| `SD_CLK` | GPIO — SPI 時脈 |
| `SD_CS` | GPIO — SD 卡晶片選取 |
| `SD_SPI_HOST` | SPI 週邊索引（`SPI2_HOST` 或 `SPI3_HOST`） |
| `SD_FREQ_KHZ` | SPI 時脈的最高頻率（kHz） |
| `SD_MOUNT_POINT` | VFS 掛載路徑字串，通常為 `"/sdcard"` |

> 此開發板是透過 **Intel 8080（i80）** 並列介面驅動 ST7796 顯示面板，而非 SPI。SD 卡是 SPI 總線上唯一的裝置。`spi_bus_inited` 守衛可確保總線只被初始化一次。

---

## 共用 SPI 總線的設計說明

`sdcard_unmount()` 刻意不含任何對 `spi_bus_free()` 的呼叫：

```c
void sdcard_unmount(void)
{
    if (card) {
        esp_vfs_fat_sdcard_unmount(SD_MOUNT_POINT, card);
        card = NULL;
    }
    /* Keep SPI bus initialized - freeing it can interfere with TFT SPI.
     * The bus will be reused on next mount. */
    FACTORY_LOGD(TAG, "SD card unmounted");
}
```

- `spi_bus_free()` 對於可能正被其他驅動程式使用中的外設而言，是具有破壞性的操作。
- 在沒有作用中的卡片控制代碼（card handle）時，讓匯流排保持存活的成本很低。
- 重新掛載時，系統會偵測到 `spi_bus_inited = true`，因而跳過 `spi_bus_initialize()`，以零成本重複使用既有的匯流排註冊。

---

## 掛載設定細節

```c
esp_vfs_fat_sdmmc_mount_config_t mount_config = {
    .format_if_mount_failed   = false,  // Never auto-format: protects the user's firmware binary
    .max_files                = 4,      // Small ceiling: only a few files opened at a time
    .allocation_unit_size     = 0,      // Use FAT default cluster size
    .disk_status_check_enable = true,   // Detect card removal between successive mounts
};
```

`format_if_mount_failed = false` 是一項硬性安全要求：出廠應用程式絕不可格式化存有使用者韌體或 UI 資源圖片的 SD 卡。

---

## 出廠應用程式中的使用模式

所有呼叫端都遵循嚴格的**掛載 → 操作 → 卸載**模式。每個呼叫端都負責在返回主選單之前呼叫 `sdcard_unmount()`。

### 模式 1 — 暫時性探測（啟動時與故障後）

```c
static void probe_sd_files(void)
{
    sd_has_fw  = false;
    sd_has_res = false;
    if (sdcard_mount() != ESP_OK) { return; }
    FILE *f;
    f = fopen(FW_FILENAME,  "rb"); if (f) { sd_has_fw  = true; fclose(f); }
    f = fopen(RES_FILENAME, "rb"); if (f) { sd_has_res = true; fclose(f); }
    sdcard_unmount();
    // result drives menu item highlighting
}
```

### 模式 2 — Flash 操作（使用者主動發起的選單動作）

```c
// action_sd_update() / action_sd_update_res()
if (sdcard_mount() != ESP_OK) {
    show_status("No SD card!", COLOR_RED);
    return;
}
// ... open file, validate size, flash 1 KB chunks, draw progress bar ...
fclose(fw_file);
sdcard_unmount();
if (ok) { esp_restart(); } else { probe_sd_files(); draw_menu(); }
```

### 模式 3 — 螢幕快照（選擇性 `ENABLE_SNAPSHOT`）

```c
// snapshot_take() — triggered by BOOT button (GPIO0)
if (sdcard_mount() != ESP_OK) { return; }
// gfx_snapshot_begin() opens "/sdcard/snapNNN.raw"
// draw_menu() / draw_flashing_screen() writes pixels to both display and file
// gfx_snapshot_end() closes the raw file
// SD intentionally stays mounted for the next snapshot in the same session
```

> **注意：** `snapshot_take()` 是唯一一個在每次操作後**不會**立即解除掛載的呼叫端。卡片會保持掛載狀態，以避免同一個開機階段內連續拍攝快照時，產生 SPI 重新協商所帶來的額外開銷。

---

## SD 卡檔案清單

| 檔案名稱 | 說明 |
|---|---|
| `esp3dfw.bin` | 主要韌體二進位檔，透過 OTA 進行燒錄 |
| `esp3dfw.ok` | 燒錄成功後，由 `esp3dfw.bin` 重新命名而來 |
| `esp3dfw.bad` | 燒錄失敗後，由 `esp3dfw.bin` 重新命名而來 |
| `ui_resources.bin` | UI 資源分割區映像檔（圖示、字型、主題調色盤） |
| `ui_resources.ok` | 燒錄成功後，由 `ui_resources.bin` 重新命名而來 |
| `ui_resources.bad` | 燒錄失敗後，由 `ui_resources.bin` 重新命名而來 |
| `snapNNN.raw` | 原始螢幕擷取檔（480×320、RGB565），依序編號 |

成功時重新命名／失敗時重新命名的策略，讓操作者能在下次檢查記憶卡時，區分成功的更新（`*.ok`）與傳輸損毀的檔案（`*.bad`）。

---

## 錯誤處理

| 錯誤情況 | 偵測點 | 行為 |
|---|---|---|
| SPI 匯流排初始化失敗 | `sdcard_mount()` — `spi_bus_initialize()` 傳回錯誤 | `ESP_LOGE`、傳回錯誤碼；呼叫端在顯示器上顯示紅色狀態 |
| 記憶卡未插入／掛載失敗 | `sdcard_mount()` — `esp_vfs_fat_sdspi_mount()` 傳回錯誤 | `ESP_LOGW`、傳回錯誤碼；呼叫端依傳回值決定是否執行所有檔案 I/O |
| 已掛載（`card != NULL`） | `sdcard_mount()` — 前置檢查 | 靜默傳回 `ESP_OK` — 完全具冪等性 |
| 掛載成功後找不到檔案 | 呼叫端 — `fopen()` 傳回 `NULL` | 執行 `sdcard_unmount()`，然後在顯示器上顯示紅色狀態訊息 |
| 檔案大小無效或超過分割區 | 呼叫端 — 寫入開始前的範圍檢查 | 執行 `sdcard_unmount()`，然後顯示紅色狀態訊息；寫入永不開始 |
| 燒錄過程中發生讀取錯誤 | 呼叫端 — `fread()` 傳回 0 | `ok = false`；中止 OTA；二進位檔重新命名為 `*.bad`；跳過 `esp_restart()` |

---

## 與主機板儲存模組的關係

此儲存庫中的所有主機板都共用相同的兩函式 `sdcard_mount` / `sdcard_unmount` 介面。各主機板之間唯一的差異，是從各自主機板的 `hw_config.h` 解析出的硬體引腳指派。功能相同的儲存模組也存在於：

| 主機板 | 文件 |
|---|---|
| pibot_pendant_v1_0 | [pibot_pendant_v1_0_factory_app_storage](pibot_pendant_v1_0_factory_app_storage.md) |
| esp32s3_8048s070c | [esp32s3_8048s070c_factory_app_storage](esp32s3_8048s070c_factory_app_storage.md) |
| esp32s3_bzm_tft35_gt911 | [esp32s3_bzm_tft35_gt911_factory_app_storage](esp32s3_bzm_tft35_gt911_factory_app_storage.md) |
| esp32s3_hmi43v3 | [esp32s3_hmi43v3_factory_app_storage](esp32s3_hmi43v3_factory_app_storage.md) |

關於正式版韌體的 SD 卡子系統（相對於此出廠時模組），請參閱〔儲存與設定〕（[Storage & Configuration](Storage_and_Configuration.md)）章節以及 `main/modules/filesystem/esp3d_sd.h`。
