---
title: "ESP32S3-BZM-TFT35-GT911 出廠還原程式"
---

# ESP32S3-BZM-TFT35-GT911 出廠還原程式

## 總覽

`esp32s3_bzm_tft35_gt911_factory_app` 是 ESP32-S3 BZM TFT35 GT911 電路的**還原（出廠）分割區應用程式**— 該電路採用 3.5 吋、320×480 的 SPI 顯示面板，並搭配 GT911 電容式觸控控制器。

出廠程式佔用專屬的 `factory` 快閃分割區，並以**獨立自主的還原環境**執行，與主手控器韌體相互獨立。其職責如下：

- **韌體還原**：從 SD 卡將新的主韌體二進位檔（`esp3dfw.bin`）燒錄到 `app0` 或 `app1`。
- **資源還原**：從 SD 卡將新的 UI 資源二進位檔（`ui_resources.bin`）燒錄到 `ui_resources` 分割區。
- **分割區開機切換**：手動將開機導向 `app0` 或 `app1`。
- **OTA 狀態保留**：在切換到 factory 之前，先從主韌體所寫入的備份還原 ESP32 的 OTA 開機指標（`otadata`），如此在還原過程中斷電也能回到正確的分割區。

### 電路專屬特性

| 項目 | 詳細內容 |
|---|---|
| 顯示器 | 3.5 吋 320×480 SPI（ST7796 控制器），直向 |
| 觸控 | GT911 電容式，I2C — **唯一的輸入裝置** |
| 實體按鍵 | 無 — 全部為 `GPIO_NUM_NC` |
| 旋轉編碼器 | 未焊接 — `GPIO_NUM_NC` |
| 蜂鳴器 | 未焊接 — `GPIO_NUM_NC` |
| SD 卡 | SPI 介面（與顯示器使用不同的匯流排） |
| 字型 | 11×21 點陣字型（已縮放以符合 320×480） |
| 自訂 bootloader | **未使用** — 由軟體觸發還原（`[ESP444]FACTORY`） |

由於沒有焊接實體按鍵、編碼器或蜂鳴器，使用者互動**僅能透過觸控**完成，使用繪製在畫面下方的三個虛擬按鈕。所有硬體抽象層的防護（`GPIO_IS_VALID_GPIO`）都能確保即使這些選用的 GPIO 不存在，程式仍能正確編譯並執行。

---

## 架構總覽

```mermaid
graph TD
    subgraph Flash["Flash 分割區"]
        FACTORY["factory（本程式）"]
        APP0["app0（主韌體）"]
        APP1["app1（主韌體）"]
        UIRES["ui_resources"]
        OTADATA["otadata"]
        BACKUP["備份磁區 0xB000"]
    end

    subgraph FactoryApp["esp32s3_bzm_tft35_gt911_factory_app"]
        MAIN["app_main\n(main.c)"]
        RESTORE["restore_otadata_from_backup"]
        MENU["救援選單\n(draw_menu / menu_move / dispatch_button)"]
        FLASH_FW["action_sd_update\n(OTA 燒錄韌體)"]
        FLASH_RES["action_sd_update_res\n(原始寫入資源)"]
        BOOT["action_boot_partition\n(esp_ota_set_boot_partition)"]

        subgraph Display["顯示子系統"]
            GFX["gfx.c - GFX 圖層"]
            ST7796["st7796.c - SPI 驅動程式"]
            SNAP["快照引擎"]
        end

        subgraph InputSS["輸入子系統"]
            TOUCH["touch.c（GT911 I2C）"]
            BTN["buttons.c（全部 NC）"]
            ENC["encoder.c（NC）"]
            BUZ["buzzer.c（NC）"]
        end

        SD["sdcard.c（SPI）"]
    end

    MAIN --> RESTORE
    RESTORE --> BACKUP
    RESTORE --> OTADATA
    MAIN --> Display
    MAIN --> InputSS
    MAIN --> SD
    MAIN --> MENU
    MENU --> FLASH_FW
    MENU --> FLASH_RES
    MENU --> BOOT
    FLASH_FW --> SD
    FLASH_FW --> APP0
    FLASH_RES --> SD
    FLASH_RES --> UIRES
    BOOT --> APP0
    BOOT --> APP1
    GFX --> ST7796
    GFX --> SNAP
```

### 啟動順序

```mermaid
sequenceDiagram
    participant BL as Bootloader
    participant FA as factory app_main
    participant OTAB as otadata 備份磁區
    participant DISP as ST7796 顯示器
    participant IN as 觸控（GT911）
    participant SD as SD 卡

    BL->>FA: 啟動 factory 分割區
    FA->>OTAB: restore_otadata_from_backup()
    Note over FA,OTAB: 還原主韌體 OTA 指標，使<br/>斷電後可回到正確的分割區

    FA->>DISP: st7796_init() + 背光開啟
    FA->>FA: gfx_init() / buttons_init() / encoder_init()
    FA->>IN: touch_init() - 透過 I2C 的 GT911
    FA->>SD: probe_sd_files() - 偵測 esp3dfw.bin / ui_resources.bin
    FA->>FA: 建立選單項目（app0 / app1 / SD→app0 / SD→res）
    FA->>DISP: draw_menu()

    loop 主事件迴圈
        FA->>IN: touch_read()
        FA->>FA: touch_hint_hit_test() → BTN_1/2/3
        FA->>FA: encoder_read() - 在此開發板上為空操作
        FA->>FA: button_wait_press() - 在此開發板上為空操作
        FA->>FA: dispatch_button() → execute_selected_action()
    end
```

---

## 檔案結構

```
boards/esp32s3_bzm_tft35_gt911/Factory/
├── main/
│   ├── main.c            ← Recovery menu, OTA flash, boot switching, snapshot
│   ├── factory_log.h     ← Compile-time log gate (FACTORY_LOGD macro)
│   ├── gfx.c / gfx.h     ← Software graphics layer + snapshot capture
│   ├── st7796.c / st7796.h ← Standalone SPI ST7796 display driver
│   ├── buttons.c / .h    ← GPIO button driver (all NC on this board)
│   ├── encoder.c / .h    ← PCNT rotary encoder driver (NC on this board)
│   ├── touch.c / touch.h ← GT911 capacitive touch — primary input
│   ├── buzzer.c / .h     ← Bit-bang buzzer (NC on this board)
│   └── sdcard.c / .h     ← SPI SD card mount / unmount
└── tools/
    ├── flash_all.py           ← Full-board flash helper (esptool wrapper)
    ├── flash_factory.py       ← Factory-partition-only flash helper
    ├── generate_font/
    │   └── generate_font.py   ← Bitmap font C-source generator (Pillow)
    └── raw2png/
        └── snap2png.py        ← Raw RGB565 snapshot → PNG converter
```

---

## 子模組說明

### 主應用程式邏輯
*→ [esp32s3_bzm_tft35_gt911_factory_app_main.md](esp32s3_bzm_tft35_gt911_factory_app_main.md)*

factory app 的核心。包含：

- **`app_main`** — 進入點：還原 OTA 狀態、初始化所有週邊裝置、建立選單，並執行主事件迴圈。
- **OTA 狀態管理** — `restore_otadata_from_backup()` 從保留的 flash 磁區讀取 otadata 備份（由主韌體的 `esp444.cpp` 在切換至 factory 之前寫入）並將其寫回。這可確保即使使用者在復原過程中斷電，仍會還原正確的 app 分割區。
- **復原選單** — 使用 `menu_item_t` 串列並具高亮框選取，提供 `menu_move()`、`menu_select()`，由 `draw_menu()` 及其一系列 `draw_*` 輔助函式（頁首、頁尾、SD 指示、按鈕提示、進度條、結果）繪製。
- **虛擬按鈕列** — 由於沒有實體按鈕，畫面底部會繪製三個觸控目標（▲ ▼ ✓）。`touch_hint_hit_test()` 將點擊座標對應為 `BTN_1`/`BTN_2`/`BTN_3`。`dispatch_button()` 再將其轉為選單導覽或動作執行。
- **SD 韌體燒錄**（`action_sd_update`）— 基於 OTA API 的分塊寫入，含進度條，完成後自動重新命名為 `.ok` / `.bad`。
- **SD 資源燒錄**（`action_sd_update_res`）— 以原始 `esp_partition_write` 寫入 `ui_resources` 分割區，含進度追蹤與 build header 變體記錄。
- **快照子系統**（依 `ENABLE_SNAPSHOT` 條件編譯）— GPIO0 / BOOT 按鈕會觸發全畫面擷取並存入 SD 上的 `.raw` 檔案；`snapshot_check()` 會在整個事件迴圈以及燒錄作業期間被呼叫。
- **`factory_log.h`** — 提供 `FACTORY_LOGD`（當 `ENABLE_FACTORY_DEBUG_LOG` 關閉時於編譯期靜音）與 `factory_log_silence_sd_stack()`（在執行期靜音 SD/FAT 驅動程式的 tag，避免 debug 版本出現過多日誌雜訊）。

---

### 顯示子系統
*→ [esp32s3_bzm_tft35_gt911_factory_app_display.md](esp32s3_bzm_tft35_gt911_factory_app_display.md)*

兩層式顯示堆疊，位於 factory app 的圖形呼叫之下，不依賴 LVGL 或 BSP：

**`st7796.c`** — 針對 ST7796 控制器的獨立 SPI 顯示驅動程式，直接基於 ESP-IDF 的 `spi_master` 驅動程式重新實作（與 `pibot_pendant_v1_0` 中的 `ili9341.c` 相同做法）。負責硬體重置、初始化命令序列（sleep-out、MADCTL 旋轉、像素格式、gamma 表）以及分塊像素傳輸。

**`gfx.c`** — 建基於 `st7796_flush` 之上的輕量、無框架緩衝區（frame-buffer）2D 圖形函式庫：

| 函式 | 用途 |
|---|---|
| `gfx_init()` | 佔位初始化函式 |
| `gfx_clear(color)` | 使用靜態行緩衝區逐列填滿整個畫面 |
| `gfx_draw_char(x,y,c,fg,bg)` | 從內嵌的 `font11x21` 點陣圖繪製一個字元 |
| `gfx_draw_string(x,y,str,fg,bg)` | 透過 `gfx_draw_char` 繪製以 null 結尾的字串 |
| `gfx_hline / gfx_vline` | 水平線／垂直線 |
| `gfx_rect / gfx_fill_rect` | 外框矩形／實心矩形 |
| `gfx_flush(x0,y0,x1,y1,data,n)` | 內部使用 — 將像素送至 `st7796_flush`，並選擇性地寫入快照檔案 |

**快照引擎**（依 `ENABLE_SNAPSHOT` 條件編譯）：當呼叫 `gfx_snapshot_begin(filepath)` 後，之後每次的 `gfx_flush` 都會同時將其像素寫入已開啟的 `.raw` 檔案中對應的位元組偏移位置。全畫面重繪會完整填滿該檔案；`gfx_snapshot_end()` 則將其關閉。格式：8 位元組標頭（寬度＋高度，以 `uint32_t LE` 表示）後接原始 RGB565 像素，採用本機位元組序（已從 SPI 的 big-endian 還原位元組交換）。

---

### 輸入子系統
*→ [esp32s3_bzm_tft35_gt911_factory_app_input.md](esp32s3_bzm_tft35_gt911_factory_app_input.md)*

四個硬體輸入驅動程式，皆含有 `GPIO_IS_VALID_GPIO` 檢查，因此當引腳為 `GPIO_NUM_NC` 時會成為無操作（no-op）：

| 驅動程式 | 晶片／方式 | 在此開發板上的狀態 |
|---|---|---|
| `buttons.c` | GPIO 低電位有效，50 ms 去抖動 | 全部 NC — 無操作 |
| `encoder.c` | ESP-IDF PCNT、正交編碼、每段定位 4 個脈衝 | NC — 無操作 |
| `touch.c` | 透過共用 `touch_gt911` 元件的 GT911 I2C | **啟用 — 主要輸入** |
| `buzzer.c` | 2700 Hz 位元翻轉（bit-bang）方波，40 ms | NC — 無操作 |

與 8048s070c 開發板的觸控驅動程式不同，本開發板的 `touch_read()` **不會**重新縮放座標 — GT911 會自動偵測其原生面板解析度，並直接回報已校正的像素座標（透過 `touch_gt911_config_t` 中的 `x_max = 0` / `y_max = 0` 設定）。方向變換（swap_xy、invert_x/y）則透過傳入驅動程式的 `hw_config.h` 旗標設定。

---

### 儲存子系統
*→ [esp32s3_bzm_tft35_gt911_factory_app_storage.md](esp32s3_bzm_tft35_gt911_factory_app_storage.md)*

極簡的 SPI SD 卡驅動程式，使用 `esp_vfs_fat_sdspi_mount` 存取 FAT 檔案系統。提供 `sdcard_mount()` 與 `sdcard_unmount()`。SPI bus 只在第一次掛載時初始化一次，並在後續的掛載／卸載循環中重複使用，避免與 TFT 顯示器（使用獨立 SPI host）互相干擾。掛載點：`/sdcard`。

---

### 開發者工具
*→ [esp32s3_bzm_tft35_gt911_factory_app_tools.md](esp32s3_bzm_tft35_gt911_factory_app_tools.md)*

四個用於部署與開發的 Python 工具腳本：

| 腳本 | 用途 |
|---|---|
| `flash_all.py` | `esptool` 包裝程式 — 燒錄 bootloader + 分割區 + factory ± 韌體；模式：`--recovery`、`--full`、`--fw` |
| `flash_factory.py` | 只燒錄 factory 分割區；自動從分割區表 CSV 偵測偏移量 |
| `generate_font/generate_font.py` | 將 TTF 字型轉譯為點陣圖 `font_WxH.c/.h` 檔案對，供內嵌至 factory app（使用 Pillow） |
| `raw2png/snap2png.py` | 將 `.raw` RGB565 快照檔案轉換為 PNG 圖片（使用 Pillow） |

---

## 關鍵資料流程

### SD 韌體燒錄

```mermaid
flowchart TD
    A([使用者在 SD 上點擊勾選圖示切換到 app0]) --> B[sdcard_mount]
    B --> C{esp3dfw.bin 存在嗎？}
    C -- 否 --> D[show_status：SD 上沒有 esp3dfw.bin]
    C -- 是 --> E[在目標分割區執行 esp_ota_begin]
    E --> F[draw_flashing_screen]
    F --> G[以 fread 分塊讀取並進入 esp_ota_write 迴圈\n同時更新 draw_progress]
    G --> H{寫入成功嗎？}
    H -- 否 --> I[esp_ota_abort\n將 .bin 重新命名為 .bad\ndraw_result FAILED\nvTaskDelay 3 秒後回到 draw_menu]
    H -- 是 --> J[esp_ota_end\nesp_ota_set_boot_partition]
    J --> K[rename .bin 為 .ok\nsdcard_unmount]
    K --> L[draw_result 成功\nvTaskDelay 2s\nesp_restart]
```

### OTA 備份還原

```mermaid
flowchart TD
    A([app_main 開始]) --> B[esp_flash_read 於 OTADATA_BACKUP_OFFSET + 0x40]
    B --> C{magic == 0xAA55AA55？}
    C -- 否 --> D[跳過還原 - 無備份]
    C -- 是 --> E[從備份扇區讀取兩個 32 位元組的 OTA 項目]
    E --> F{兩個項目是否皆為 0xFF？}
    F -- 是 --> G[跳過寫入 - 前往清除備份]
    F -- 否 --> H[esp_flash_erase_region：兩個 otadata 扇區]
    H --> I[esp_flash_write 將有效項目寫回 otadata]
    I --> G
    G --> J[esp_flash_erase_region 備份磁區\n防止下次開機時重複還原]
```

---

## 主要常數與位址

| 常數 | 值 | 用途 |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | ESP32 OTA 資料分割區起始位置 |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | 保留的備份磁區（位於分割區表之下） |
| `BACKUP_MAGIC` | `0xAA55AA55` | 用於偵測有效備份的哨兵值 |
| `FW_FILENAME` | `/sdcard/esp3dfw.bin` | SD 卡上的韌體二進位檔來源 |
| `RES_FILENAME` | `/sdcard/ui_resources.bin` | SD 卡上的資源二進位檔來源 |
| `MENU_HIGHLIGHT` | `RGB(0, 80, 160)` | 選取框背景顏色 |
| `BTN_HINT_CX1/2/3` | `W/2−100`, `W/2`, `W/2+100` | 虛擬按鍵的 X 中心位置 |
| `BTN_CIRCLE_R` | `27` | 虛擬按鍵圓形半徑（px） |
| `FONT_WIDTH / FONT_HEIGHT` | `11 / 21` | 內嵌點陣字型儲存格大小 |
| `PULSES_PER_DETENT` | `4` | 每個定位段對應的編碼器正交脈波緣數 |
| `BEEP_FREQ_HZ` | `2700` | 蜂鳴器方波頻率 |
| `BEEP_DURATION_MS` | `40` | 蜂鳴器響鈴持續時間 |

> **⚠ 設定需求**：出廠 `sdkconfig` 必須設定 `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`，因為 `esp_flash_erase_region` 所指向的位址低於第一個已宣告的分割區（`0xB000` 處的 otadata 備份磁區）。這是刻意的設计——出廠程式是一套具特權的救援工具。

> **⚠ 移植注意事項**：`OTADATA_BACKUP_OFFSET`（0xB000）以及確切的 OTA 項目偏移量，必須與主韌體中的 `esp444.cpp` **完全一致**。當移植到開機載入程式大小或分割區表偏移量不同的開發板時，必須重新計算並同時更新這兩個檔案。

---

## 與其他模組的關係

- **[esp32s3_bzm_tft35_gt911_bsp](esp32s3_bzm_tft35_gt911_bsp.md)** — BSP 僅供**主韌體**使用。出廠程式透過自身獨立的 `st7796.c` 驅動程式直接控制顯示器，不使用 LVGL，也不使用 BSP 抽象層，但共用 `touch_gt911` 與 `bus_i2c` 硬體驅動程式元件。
- **[Hardware_Peripheral_Drivers / touch_drivers](touch_drivers.md)** — 出廠程式重複使用硬體驅動程式函式庫中共用的 `touch_gt911` 與 `bus_i2c` 驅動程式，避免重新實作 GT911 的 I2C 通訊協定。顯示器則不同，是以獨立方式重新實作。
- **[esp32s3_bzm_tft35_gt911_build_scripts](esp32s3_bzm_tft35_gt911_build_scripts.md)** — 板級的 `build_scripts/`（`build_one.py`、`common.py`、`variants.py`）負責協調各韌體變體之出廠二進位檔的編譯。
- **同系列的出廠程式** — 架構上與 [`pibot_pendant_v1_0_factory_app`](pibot_pendant_v1_0_factory_app.md) 及 [`esp32s3_8048s070c_factory_app`](esp32s3_8048s070c_factory_app.md) 完全相同。與 pibot_pendant_v1_0 的主要差異：ST7796 SPI 顯示器（相對於 ILI9341 SPI）、GT911 I2C 電容式觸控（相對於 XPT2046 SPI 電阻式觸控）、無實體按鍵、無自訂開機載入程式、更大的 320×480 面板搭配 11×21 字型。與 8048s070c 的主要差異：SPI 顯示器（相對於 RGB 並列的 EK9716）、320×480 直向（相對於 800×480）、GT911 不需要座標縮放。


## 文件（深入探討）

- [esp32s3_bzm_tft35_gt911_factory_app_flash_tools](esp32s3_bzm_tft35_gt911_factory_app_flash_tools.md)
- [esp32s3_bzm_tft35_gt911_factory_app_recovery](esp32s3_bzm_tft35_gt911_factory_app_recovery.md)


## 設計文件（儲存庫）

- [factory_app_technical_doc.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/factory_app_technical_doc.md)
