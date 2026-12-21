---
title: "esp32s3_zx3d50ce02s_usrc_4832_factory_app"
---

# esp32s3_zx3d50ce02s_usrc_4832_factory_app

## 簡介

`esp32s3_zx3d50ce02s_usrc_4832_factory_app` 是 **ESP32-S3 ZX3D50CE02S-USRC-4832** 開發板的**出廠／救援韌體**——該開發板採用 480×320 顯示模組，透過 8080/i80 並列匯流排驅動（ST7796 面板），並在 I2C 上連接 FT5x06 電容式觸控控制器。

此應用程式從**出廠分割區**（一個專屬、受保護的 OTA 槽位）執行，提供一個精簡且可自行運作的救援環境。與 Board Support Package 集合中的大多數其他開發板不同，**此開發板沒有實體按鍵、沒有旋轉編碼器，也沒有蜂鳴器**（這些引腳全部為 `GPIO_NUM_NC`）。操作完全透過繪製在畫面下方的三個虛擬螢幕按鈕以觸控方式進行。當引腳為 `GPIO_NUM_NC` 時，所有驅動程式都會靜默地不執行任何動作，因此程式結構與有實體配備的開發板保持完全相同。

### 目的

| 目標 | 機制 |
|------|-----------|
| **啟動時還原 OTA** | 讀取快閃記憶體偏移位置 `0xB000` 的備份，回寫至 `0x10000` 的 `otadata`，然後抹除備份，使其只執行一次 |
| **韌體更新** | 使用 `esp_ota_begin/write/end` 將 SD 卡中的 `esp3dfw.bin` 刷入 `app0` 或 `app1` |
| **資源更新** | 將 SD 卡中的 `ui_resources.bin` 直接刷入 `ui_resources` 資料分割區 |
| **開機分割區選擇** | 呼叫 `esp_ota_set_boot_partition()` 與 `esp_restart()` 來選擇 `app0` 或 `app1` |

### 開發板專屬注意事項

- **進入方式**：僅能透過主韌體發送的軟體 `[ESP444]FACTORY` 指令進入——沒有實體的長按重置按鍵。
- **無自訂開機載入程式**：`ENABLE_CUSTOM_BOOT_LOADER` 已停用。主韌體的 `esp444.cpp` 會自行處理 `otadata` 備份與分割區切換。
- **共用重置線**：`TFT_RST_PIN` 在實體上同時重置 ST7796 面板與 FT5x06 觸控控制器。`touch_init()` **必須**在 `st7796_i80_init()` 之後執行——不可在其之前。
- **i80 非同步傳輸**：與 SPI 或 RGB 並列開發板不同，ST7796 i80 驅動程式使用類似 DMA 的傳輸佇列。一個二元號誌（binary semaphore）負責同步 GFX 圖層與面板的輸出完成 ISR 回呼。

---

## 架構總覽

出廠應用程式是一個**裸機 ESP-IDF 應用程式**——沒有 LVGL，除了 FreeRTOS 基本原語之外也沒有任何作業系統抽象層。一個輕量的自訂圖形函式庫（`gfx`）直接以 ST7796 i80 面板驅動程式為後端，繪製出可透過觸控操作的選單。另有一個 OTA 輔助程式負責管理從 SD 卡刷入韌體與資源。

```mermaid
graph TD
    A[app_main] --> B[restore_otadata_from_backup]
    A --> C[st7796_i80_init\n顯示驅動程式]
    A --> D[gfx_init\n圖形層]
    A --> E[touch_init\nFT5x06 透過 I2C]
    A --> F[buttons_init / encoder_init / buzzer_init\n在此電路板上全部為空操作]
    A --> G[probe_sd_files\n偵測 SD 上的 FW + RES]
    A --> H[draw_menu\n初始繪製]
    A --> I[主事件迴圈]

    I --> J[encoder_read - 空操作]
    I --> K[button_wait_press - 空操作]
    I --> L[touch_read + touch_hint_hit_test]
    I --> M{dispatch_button}

    M --> N[menu_move\n更新選取項目]
    M --> O[execute_selected_action]

    O --> P[action_boot_partition\napp0 或 app1]
    O --> Q[action_sd_update\n燒錄韌體 OTA]
    O --> R[action_sd_update_res\n燒錄資源]

    Q --> S[sdcard_mount]
    Q --> T[esp_ota_begin / write / end]
    R --> S
    R --> U[esp_partition_erase + write]

    P --> V[esp_ota_set_boot_partition + esp_restart]
    Q --> V
    R --> V
```

### 元件互動圖

```mermaid
graph LR
    subgraph 工廠應用程式
        MAIN[main.c\n選單與 OTA 協調]
        GFX[gfx.c\n圖形基元]
        ST7796[st7796_i80.c\n顯示器驅動程式封裝]
        TOUCH[touch.c\nFT5x06 封裝]
        BUTTONS[buttons.c\nGPIO 按鈕 - 無動作]
        ENCODER[encoder.c\nPCNT 編碼器 - 無動作]
        BUZZER[buzzer.c\n位元翻轉蜂鳴器 - 無動作]
        SDCARD[sdcard.c\nSPI SD 卡]
        FLOG[factory_log.h\n除錯記錄閘門]
    end

    subgraph 共用硬體驅動程式
        DRV_ST7796[disp_st7796_i80\nhardware/drivers_video_i80]
        DRV_TOUCH[touch_ft5x06\nhardware/common/drivers]
        DRV_I2C[bus_i2c\nhardware/common/drivers]
    end

    subgraph ESP-IDF APIs
        OTA[esp_ota_ops]
        PART[esp_partition]
        FLASH[esp_flash]
    end

    MAIN --> GFX
    MAIN --> TOUCH
    MAIN --> BUTTONS
    MAIN --> ENCODER
    MAIN --> BUZZER
    MAIN --> SDCARD
    MAIN --> FLOG
    MAIN --> OTA
    MAIN --> PART
    MAIN --> FLASH
    GFX --> ST7796
    ST7796 --> DRV_ST7796
    TOUCH --> DRV_TOUCH
    TOUCH --> DRV_I2C
```

---

## 子模組

### 1. 主應用程式邏輯
**→ [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_main.md`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_main.md)**

統籌整個救援（recovery）作業階段：
- `app_main()` — 初始化流程、分割區偵測、選單建立、事件迴圈
- `restore_otadata_from_backup()` — 開機時從 flash 備份還原 OTA 狀態
- `action_boot_partition()` / `action_sd_update()` / `action_sd_update_res()` — 具進度顯示的選單動作處理常式
- 完整的選單繪製：`draw_menu`、`draw_menu_item`、`draw_header`、`draw_footer_zone`、像素風虛擬按鈕圖示
- 虛擬按鈕列的觸控點擊判定：`touch_hint_hit_test()`
- 由 `ENABLE_SNAPSHOT` 控制的選擇性快照子系統（`snapshot_take`、`snapshot_check`）
- `factory_log.h` — 編譯期的 `FACTORY_LOGD` 開關，以及 SD stack 靜音器（`factory_log_silence_sd_stack`）

### 2. 顯示
**→ [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md)**

所有繪圖基本圖形與 ST7796 i80 硬體介面：
- `gfx.c` — 無 framebuffer 的線緩衝繪圖器：清除、填滿、水平／垂直線、矩形、8×16 點陣文字，以及可選擇將 `.raw` 快照寫入 SD 卡
- `st7796_i80.c` — 封裝共用 `disp_st7796_i80` 元件的薄層；以二元號誌（binary semaphore）同步非同步傳輸；逐列位元組交換（GFX 大端序 → 面板原生順序）寫入靜態的 `scratch[]` 緩衝區

### 3. 輸入
**→ [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_esp32s3_zx3d50ce02s_usrc_4832_factory_app_input.md`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_input.md)**

所有實體與虛擬輸入來源 — 在本電板上皆以優雅的空操作（no-op）處理：
- `buttons.c` — 具 50 ms 去抖動的 GPIO 輪詢；若所有接腳皆為 `GPIO_NUM_NC` 則跳過 `gpio_config()`
- `encoder.c` — 基於 PCNT 的正交解碼器（每段定位 4 個脈衝、±1000 上限、1000 ns 突波濾波）；當編碼器接腳為 `GPIO_NUM_NC` 時跳過 PCNT 初始化
- `touch.c` / `touch.h` — FT5x06 I2C 輪詢封裝；固定使用 `TOUCH_X_MAX`／`TOUCH_Y_MAX`；座標會重新換算為螢幕像素；無獨立重置腳（共用 `TFT_RST_PIN`）
- `buzzer.c` — 使用 `esp_rom_delay_us` 以位元翻轉（bit-bang）產生 2700 Hz／40 ms 的方波；當蜂鳴器接腳為 `GPIO_NUM_NC` 時跳過 `gpio_config()`

### 4. 儲存
**→ [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_esp32s3_zx3d50ce02s_usrc_4832_factory_app_storage.md`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_storage.md)**

供韌體與資源檔使用的 SPI SD 卡存取：
- `sdcard.c` — 透過 `esp_vfs_fat_sdspi_mount()` 將 SD 卡掛載於 `/sdcard`；在多次卸載／掛載週間保留 SPI 匯流排；具冪等性的掛載（若已掛載則回傳 `ESP_OK`）

### 5. 開發工具
**→ [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_esp32s3_zx3d50ce02s_usrc_4832_factory_app_tools.md`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_tools.md)**

用於生產與開發的 Python 工具：
- `flash_all.py` — 全板燒錄（`--recovery` / `--full` / `--fw` 模式）；自動從 CSV 偵測埠號與 factory 偏移位址
- `flash_factory.py` — 單一分割區的 factory 燒錄，並自動偵測 CSV
- `generate_font/generate_font.py` — 點陣字型 C 原始碼產生器（基於 Pillow，TTF → `font8x16.c/.h`）
- `raw2png/snap2png.py` — 將 `.raw` RGB565 快照檔轉為 PNG，供目視檢查

---

## 啟動與 OTA 流程

```mermaid
sequenceDiagram
    participant MF as 主韌體
    participant Flash as 快閃記憶體
    participant FA as 出廠應用程式
    participant SD as SD 卡

    MF->>Flash: 將 otadata 備份寫入 0xB000
    MF->>Flash: esp_ota_set_boot_partition(factory)
    MF->>MF: esp_restart()

    note over FA: ESP32-S3 開機進入出廠分割區
    FA->>Flash: restore_otadata_from_backup()
    note over Flash: 從 0xB000 讀取 2×32 位元組的項目，<br/>寫入 0x10000 的 otadata 磁區，<br/>並抹除 0xB000 的備份
    FA->>FA: st7796_i80_init() - 顯示器 + 共用觸控重設
    FA->>FA: gfx_init() + touch_init()
    FA->>SD: probe_sd_files() - 偵測 esp3dfw.bin + ui_resources.bin
    FA->>FA: draw_menu()

    loop 事件迴圈
        alt 觸控：點擊虛擬的 Up/Down/OK 按鈕
            FA->>FA: draw_button_hint_pressed() + buzzer_beep_short()
            FA->>FA: dispatch_button(vbtn)
        else 旋轉編碼器
            FA->>FA: menu_move()
        end

        alt 已選擇 SD 更新（韌體）
            FA->>SD: sdcard_mount() + fopen(esp3dfw.bin)
            FA->>FA: draw_flashing_screen()
            FA->>Flash: esp_ota_begin/write（1 KB 區塊）/end
            FA->>Flash: esp_ota_set_boot_partition(app0 or app1)
            FA->>SD: rename esp3dfw.bin → esp3dfw.ok
            FA->>FA: esp_restart()
        else 已選擇 SD 更新（資源）
            FA->>SD: sdcard_mount() + fopen(ui_resources.bin)
            FA->>Flash: esp_partition_erase_range + esp_partition_write
            FA->>SD: rename ui_resources.bin → ui_resources.ok
            FA->>FA: esp_restart()
        else 已選擇開機分割區
            FA->>Flash: esp_ota_set_boot_partition(app0 or app1)
            FA->>FA: esp_restart()
        end
    end
```

---

## 螢幕版面配置

出廠應用程式在 480×320 的畫布上使用內建的 8×16 點陣字型，該畫布劃分為數個固定區域：

```
┌──────────────────────────────────────────────────────┐  y=0
│             Recovery v<VERSION>  (CYAN)              │  y=13
│  ──────────────────────────────────────────────────  │  y=40
│  Active: app0 (default)           (YELLOW)           │  y=45
│  SD: FW RES                       (indicators)       │  y=68
│  ──────────────────────────────────────────────────  │  y=88
│                                                      │
│  ┌──────────────────────────────────────────────┐   │  y=94
│  │  Boot app0                   (WHITE)         │   │
│  │► SD -> app0     ◄ selected   (BLUE BOX)      │   │  +34 px each
│  │  SD -> app1                  (GREEN)         │   │
│  │  SD -> resources             (CYAN)          │   │
│  └──────────────────────────────────────────────┘   │
│                                                      │
│  ──────────────────────────────────────────────────  │  STATUS_Y-7
│         Power off to cancel                          │  STATUS_Y
│  ──────────────────────────────────────────────────  │  BTN_HINT_BASE_Y
│      ○↑ (BLUE)    ○↓ (BLUE)    ○✓ (GREEN)           │  y = BTN_HINT_CY
└──────────────────────────────────────────────────────┘  y=320
```

虛擬按鈕的點擊區域是在三個圖示中心之間的中點處劃分（`BTN_HINT_CX1` = center−100、`BTN_HINT_CX2` = center、`BTN_HINT_CX3` = center+100），而不是依螢幕宽度三等分來劃分。

---

## 快閃記憶體配置（此開發板）

```
Offset     Size      Contents
─────────  ────────  ─────────────────────────────────────────────────────
0x00000    48 KB     Bootloader (standard ESP-IDF, no custom hooks)
0x0B000     4 KB     otadata BACKUP  ← written by main fw, restored+erased here
0x0C000     4 KB     Partition table
0x10000     8 KB     otadata (2 × 4 KB sectors, one per OTA slot)
0x20000    ~6.5 MB   app0  (main firmware, primary OTA slot)
  ...
0x7A0000   ~384 KB   factory  (this recovery application)
  ...                ui_resources  (data partition, size board-specific)
```

> **重要**：`OTADATA_BACKUP_OFFSET`（`0xB000`）必須與主韌體中 `esp444.cpp` 的值一致。直接存取分割表（`0x0C000`）以下的 Flash 需要在出廠 `sdkconfig` 中設定 `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`——對於這個具特权的救援工具而言，這是刻意如此的設計。

---

## 建置設定

| CMake 選項 | 預設值 | 效果 |
|---|---|---|
| `ENABLE_FACTORY_DEBUG_LOG` | OFF | 設為 ON 時會將 `FACTORY_LOGD` 對應到 `ESP_LOGI`；設為 OFF 時則套用 `sdkconfig.prod_log`，抑制在 `app_main()` 之前觸發的 ESP-IDF 內部記錄 |
| `ENABLE_SNAPSHOT` | OFF | 設為 ON 時可啟用由 GPIO0 觸發、將原始 RGB565 螢幕擷圖存到 SD 的功能（僅供開發／QA 使用） |
| `ENABLE_CUSTOM_BOOT_LOADER` | OFF | **維持 OFF** — 此開發板上沒有實體開機按鈕 |

---

## 關鍵設計決策

| 決策 | 理由 |
|----------|-----------|
| 不使用 LVGL | 讓出廠測試分割區保持精簡且獨立；避免完整的 LVGL 初始化鏈 |
| 自訂 `gfx` 圖層 | 採行行緩衝區（line-buffer）繪圖方式，每一幀都不進行堆積配置；與 BSP 中所有其他出廠測試應用程式相同的模式 |
| 僅觸控導覽 | `BUTTON_n_PIN`、`ENCODER_A/B_PIN`、`BUZZER_PIN` 全部為 `GPIO_NUM_NC`；由底部列繪製三個虛擬按鈕來取代實體控制元件 |
| 僅以軟體進入出廠模式 | 沒有自訂 bootloader 掛鉤（`ENABLE_CUSTOM_BOOT_LOADER=OFF`）；主韌體的 `esp444.cpp` 負責備份與分割區切換 |
| SPI 總線在卸載後保留 | `sdcard_unmount()` 不會釋放 SPI 總線，以免干擾其他 SPI 週邊裝置；下次掛載時即透明地重複使用 |
| 固定的觸控最大座標 | `TOUCH_X_MAX`／`TOUCH_Y_MAX` 為固定常數而非自動偵測；FT5x06 的自動偵測在姊妹板 `esp32s3_hmi43v3` 上會傳回錯誤值 |
| 以號誌機同步 i80 的非同步作業 | 二值號誌機啟動時即為已給出狀態；第一次刷新立即執行；之後每次刷新都會等待前一次 DMA 回呼完成，才覆寫靜態的 `scratch[]` 緩衝區 |

---

## 相關文件

| 文件 | 關係 |
|----------|-------------|
| [`esp32s3_zx3d50ce02s_usrc_4832_bsp.md`](esp32s3_zx3d50ce02s_usrc_4832_bsp.md) | 此開發板的主韌體 BSP（LVGL、`board_init`、控制事件） |
| [`esp32s3_zx3d50ce02s_usrc_4832_build_scripts.md`](esp32s3_zx3d50ce02s_usrc_4832_build_scripts.md) | 版本（variant）建置自動化腳本 |
| [`display_i80_drivers.md`](display_i80_drivers.md) | 由 `st7796_i80.c` 使用的共用 `disp_st7796_i80` 硬體元件 |
| [`touch_drivers.md`](touch_drivers.md) | 由 `touch.c` 使用的共用 `touch_ft5x06` 硬體元件 |
| [`pibot_pendant_v1_0_factory_app.md`](pibot_pendant_v1_0_factory_app.md) | 本出廠測試應用程式所參考的設計來源（ILI9341 SPI、實體按鈕／編碼器／蜂鳴器） |
| [`esp32s3_hmi43v3_factory_app.md`](esp32s3_hmi43v3_factory_app.md) | 姊妹板：相同的 i80 總線拓撲，但面板不同（RM68120）且為獨立重置（TCA9554 IO 擴展器） |
| [`esp32s3_bzm_tft35_gt911_factory_app.md`](esp32s3_bzm_tft35_gt911_factory_app.md) | 版面相似：ST7796 面板、GT911 觸控 |


## 文件連結（深入探討）

- [esp32s3_zx3d50ce02s_usrc_4832_factory_app_flash_tools](esp32s3_zx3d50ce02s_usrc_4832_factory_app_flash_tools.md)
- [esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery](esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery.md)


## 設計文件（程式碼庫）

- [factory_app_technical_doc.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/factory_app_technical_doc.md)
