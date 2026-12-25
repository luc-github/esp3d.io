---
title: "esp32s3_8048_touch_lcd_7"
---

# esp32s3_8848_touch_lcd_7

## 簡介

`esp32s3_8048_touch_lcd_7` 模組是採用 ESP32-S3 的 7 吋 800×480 電容式觸控 LCD 電路板的基板支援套件（Board Support Package，BSP）。它提供在此特定硬體版本上執行 ESP3D-TFT 手持終端韌體所需的所有硬體層級初始化與還原工具。

與使用 SPI 顯示器的電路板不同，此電路板是透過**並列 RGB 介面**（相容 ST7262）來驅動面板，因此需要專屬的 VSYNC 同步路徑來防止畫面撕裂。此電路板也將 SD 卡的晶片選取（chip-select）訊號導向**CH422G I2C IO 擴展器**，而非直接接至 GPIO，並且**沒有實體按鈕、旋轉編碼器或蜂鳴器**——出廠還原應用程式中的使用者互動完全透過電容式觸控處理。

此模組由三個子模組組成：

| 子模組 | 路徑 | 用途 |
|---|---|---|
| [BSP 元件](esp32s3_8048_touch_lcd_7_bsp.md) | `components/bsp/` | 硬體初始化：RGB 顯示器、GT911 觸控、LVGL 整合、FS 存取的像素時脈補丁 |
| [Factory 應用程式](esp32s3_8048_touch_lcd_7_factory.md) | `Factory/main/` | 還原分割區：OTA 燒錄、UI 資源更新、可用觸控操作的選單 |
| [建置腳本](esp32s3_8048_touch_lcd_7_build_scripts.md) | `build_scripts/` | 版本矩陣、建置自動化、資源產生、安裝程式打包 |

---

## 硬體總覽

| 屬性 | 值 |
|---|---|
| SoC | ESP32-S3 |
| Flash | 8 MB |
| PSRAM | 有（SPIRAM，用於 LVGL 繪圖緩衝區） |
| 顯示器 | 7 吋、800×480、RGB 並列（ST7262） |
| 觸控 | GT911 電容式、I2C |
| IO 擴展器 | CH422G（I2C）— SD 卡 CS + LCD／觸控重置線 |
| SD 卡 | SPI（晶片選取透過 CH422G EXIO3） |
| 實體按鈕 | 無（所有 BTN／ENCODER／BUZZER 接腳皆為 GPIO_NUM_NC） |
| 還原觸發方式 | 僅軟體——由主韌體發出的 `[ESP444]FACTORY` 指令 |

---

## 架構總覽

```mermaid
graph TD
    subgraph esp32s3_8048_touch_lcd_7
        BSP["BSP 元件\n(board_init.c)"]
        FACTORY["Factory 應用程式\n(main.c)"]
        BUILD["建置腳本\n(variants.py / common.py)"]
    end

    subgraph Hardware
        LCD["7 吋 RGB LCD\n800x480 ST7262"]
        TOUCH["GT911\nI2C 觸控"]
        EXPANDER["CH422G\nI2C IO 擴展器"]
        SD["SD 卡\n(SPI 透過 CH422G CS)"]
    end

    subgraph Firmware_Stack
        LVGL["LVGL v8/v9\n(核心 1)"]
        ESP_IDF["ESP-IDF 5.x"]
        MAIN_FW["主韌體\n(ESP3D-TFT)"]
    end

    BSP -->|"disp_st7262_configure()"| LCD
    BSP -->|"touch_gt911_configure()"| TOUCH
    BSP -->|"io_ch422g_configure()"| EXPANDER
    EXPANDER -->|"EXIO3 CS 設為致能"| SD
    BSP -->|"lv_display_create()"| LVGL
    LVGL -->|"VSYNC 同步的 flush"| LCD
    MAIN_FW -->|"board_init()"| BSP

    FACTORY -->|"st7262_init()"| LCD
    FACTORY -->|"touch_gt911_configure()"| TOUCH
    FACTORY -->|"io_ch422g_configure()"| EXPANDER
    FACTORY -->|"sdspi_mount()"| SD

    BUILD -->|"idf.py build"| ESP_IDF
    BUILD -->|"generate_resources.py"| MAIN_FW
```

---

## 子模組說明

### BSP Component — [`esp32s3_8048_touch_lcd_7_bsp.md`](esp32s3_8048_touch_lcd_7_bsp.md)

BSP 是主韌體所使用的硬體抽象層。其進入點為 `board_init()`，負責協調以下事項：

1. **顯示器初始化**透過 `disp_st7262_configure()` 完成——設定並行 RGB 面板並回傳 `esp_lcd_panel_handle_t`。
2. **VSYNC 同步**——在 RGB 面板驅動程式上註冊 `disp_on_vsync_event()`；`lvgl_flush_cb` 使用一對二值號誌（`sem_gui_ready` / `sem_vsync_end`），確保每個 LVGL 畫面都在安全的消隱視窗內傳輸。
3. **觸控控制器**——`init_touch_controller()` 初始化共用的 I2C 匯流排、設定 CH422G IO 擴充器（致能 SD_CS），然後設定 GT911。`touch_read_cb` 使用 `touch_gt911_get_x_max()`/`get_y_max()` 將 GT911 的原始座標對應到 LVGL 顯示座標，因為 GT911 回報的解析度與面板實際的 800×480 不同。
4. **LVGL 初始化**——`init_lvgl()` 從 SPIRAM 配置繪圖緩衝區、註冊繪圖輸出回呼，並啟動 tick 計時器。
5. **FS 存取的像素時脈補丁**——`bsp_accessFs()` / `bsp_releaseFs()` 在 SD／flash 存取期間限制 RGB 像素時脈，避免記憶體匯流排競爭而破壞 RGB 圖框緩衝區。
6. **控制事件**——透過 `control_events_init()` 註冊自訂的 LVGL 事件 ID。

與 SPI 顯示器開發板的主要差異：RGB 驅動程式維持連續的 DMA 掃描輸出，因此繪圖輸出回呼無法在任意時間寫入像素——它必須等待 VSYNC。

---

### 出廠應用程式 — [`esp32s3_8048_touch_lcd_7_factory.md`](esp32s3_8048_touch_lcd_7_factory.md)

工廠／還原分割區在主韌體發出 `[ESP444]FACTORY` 命令時執行。由於此開發板沒有硬體開機按鈕，**因此沒有自訂的 bootloader 掛載點**——主韌體在切換開機分割區至工廠應用之前，會先將 `otadata` 備份到預留的快閃磁區（位於 `0xB000`）；工廠應用則在啟動時透過 `restore_otadata_from_backup()` 將其還原。

工廠應用實作了一套**可用觸控操作的選單**，使用裸機圖形層（`gfx.c` 搭配 `st7262.c`）繪製螢幕上的虛擬按鈕（上 ↑ / 下 ↓ / 確定 ✓）。導航也可透過旋轉編碼器與實體按鈕運作，但在這塊開發板上它們連到 `GPIO_NUM_NC`——程式碼仍可移植到有焊接這些零件的硬體變體。

Recovery actions:
- **開機 app0 / app1**——設定 OTA 開機分割區並重新啟動。
- **SD → app0 / app1** — 使用 `esp_ota_begin/write/end` 將 `esp3dfw.bin` 從 SD 卡串流燒錄至快閃記憶體。
- **SD → resources** — 抹除並將 `ui_resources.bin` 寫入 `ui_resources` 分割區。

可選的**快照功能**（`ENABLE_SNAPSHOT`）會將原始 RGB565 緩衝區資料擷取到 SD 卡，以便進行視覺化除錯。

---

### 建置指令碼 — [`esp32s3_8048_touch_lcd_7_build_scripts.md`](esp32s3_8048_touch_lcd_7_build_scripts.md)

建置腳本定義了此開發板的完整變體矩陣，並協調整個建置流程：

- **`variants.py`** — 定義 `VARIANTS`（一般韌體）與 `FACTORY_VARIANTS`（救援分割區），兩者各自指定 CMake 旗標、工作目錄與建置輸出路徑。此開發板僅支援 8 MB 快閃記憶體；傳輸方式包含 WiFi + socket-client 與序列（無藍牙——此變體沒有 PSRAM 安全的藍牙）。
- **`common.py`** — 實作 `build_variant()`，其功能為：產生 UI 資源（`generate_resources.py`）、執行 `idf.py build`、複製出廠產物（開機載入程式、分割區表）、將 `ui_resources_*.bin` 複製到安裝程式目錄、打包提供給使用者的 `ui_resources_kit`，並產生燒錄映射圖。
- **`build_one.py`** — 用於建置單一具名變體的 CLI 進入點。

`bsp_accessFs` / `bsp_releaseFs` 的像素時鐘修補程式，以及缺少自訂開機載入程式掛鉤，都反映在 CMake 旗標上：此開發板的 `ENABLE_CUSTOM_BOOT_LOADER` 為 **OFF**。

---

## 元件互動圖

```mermaid
sequenceDiagram
    participant MainFW as 主韌體
    participant BSP as board_init.c
    participant ST7262 as RGB 顯示器
    participant I2C as I2C 匯流排
    participant GT911 as GT911 觸控
    participant CH422G as CH422G 擴充器
    participant LVGL as LVGL 引擎
    participant SD as SD 卡

    MainFW->>BSP: board_init()
    BSP->>ST7262: disp_st7262_configure()
    BSP->>I2C: bus_i2c_init()
    BSP->>CH422G: io_ch422g_configure() [拉低 SD_CS]
    CH422G-->>SD: CS 為低電位 - 選取 SD 卡
    BSP->>GT911: touch_gt911_configure()
    BSP->>LVGL: lv_init() + lv_display_create()
    BSP->>ST7262: 註冊 VSYNC 回呼

    loop 每個 LVGL 幀
        LVGL->>BSP: lvgl_flush_cb(area, px_map)
        BSP->>BSP: xSemaphoreGive(sem_gui_ready)
        ST7262->>BSP: disp_on_vsync_event() [ISR]
        BSP->>BSP: xSemaphoreGive(sem_vsync_end)
        BSP->>ST7262: esp_lcd_panel_draw_bitmap()
        BSP->>LVGL: lv_display_flush_ready()
    end

    loop 每 10 ms
        LVGL->>BSP: touch_read_cb()
        BSP->>GT911: touch_gt911_read()
        GT911-->>BSP: 原始值 (x, y)
        BSP->>BSP: 換算為顯示器座標
        BSP-->>LVGL: LV_INDEV_STATE_PRESSED / RELEASED
    end

    MainFW->>BSP: bsp_accessFs() [檔案系統 I/O]
    BSP->>ST7262: set_pclk(LOW) + 延遲
    MainFW->>SD: 讀取/寫入
    MainFW->>BSP: bsp_releaseFs()
    BSP->>ST7262: set_pclk(NORMAL)
```

---

## 關鍵設計決策

### RGB 並列介面 + VSYNC 同步

ST7262 面板使用由 ESP32-S3 的 LCD 週邊以連續 DMA 模式驅動的並列 RGB 介面。與傳輸完全由軟體控制的 SPI 面板不同，RGB DMA 是獨立運作的。若相對於掃描輸出（scan-out）在錯誤的時間寫入像素，就會造成可見的畫面撕裂。BSP 使用一對二元號誌（binary semaphore）：`lvgl_flush_cb` 在面板驅動程式可鎖存寫入視窗之前發出 `sem_gui_ready` 訊號，而 `disp_on_vsync_event`（ISR）則在安全視窗開啟時發出 `sem_vsync_end` 訊號，以釋放該次 flush。

### 用於 SD_CS 的 CH422G IO 擴展器

在此電路板上，SD 卡的晶片選取並非可用的自由 GPIO——它是透過板上 CH422G I2C 擴展器的 `EXIO3` 所導引。BSP 與出廠應用程式在任何 SD 存取之前，都必須初始化該擴展器並將 `EXIO3` 設為低位準。常數 `CH422G_INITIAL_OUTPUT = 0x2E & ~(1<<3)` 是已驗證可運作的原廠狀態，其中 EXIO3 被強制為低。此數值在 `board_init.c` 與出廠應用程式的 `main.c` 之間**必須完全相同**。

### FS 存取的像素時脈補丁

當 SD／flash DMA 與 RGB DMA 同時進行時，會競爭 ESP32-S3 的記憶體匯流排。為防止 RGB 幀緩衝區（framebuffer）損毀，`bsp_accessFs()` 会在任何檔案系統呼叫之前將像素時脈降至安全的較低頻率，之後再由 `bsp_releaseFs()` 還原。延遲時間（`DISPLAY_PATCH_FS_DELAY_MS`）讓面板在新的時脈下重新同步。使用 SPI 顯示器的電路板沒有此機制。

### 僅限觸控的出廠選單導覽

所有實體輸入接腳（按鈕、編碼器、蜂鳴器）皆為 `GPIO_NUM_NC`。出廠應用程式的輸入驅動程式（`buttons.c`、`encoder.c`、`buzzer.c`）會以 `GPIO_IS_VALID_GPIO()` 檢查來保護每一次 GPIO 操作，並在接腳無效時靜默地不執行任何動作。出廠選單完全透過點擊螢幕上的虛擬按鈕圖示來導覽——其觸控目標使用圖示中心之間的中點邊界，而非將螢幕寬度均分為三等份，因此橫向排列且聚集的圖示能正確對應。

### 沒有自訂開機載入程式勾點

具有實體按鈕的電路板（例如 `pibot_pendant_v1_0`）會在開機時於自訂開機載入程式勾點中偵測按鈕是否被按住，以進入還原模式。此電路板沒有按鈕，因此還原僅由主韌體的 `[ESP444]FACTORY` 指令觸發。主韌體在重新開機進入出廠模式之前，會將 `otadata` 備份寫入磁區 `0xB000`；出廠應用程式在啟動時會將其還原，如此從還原選單關機後會回到正確的 OTA 槽位。

---

## 與其他電路板模組的關係

此電路板與儲存庫中其他採用 ESP32-S3 RGB 並列介面的電路板共用其 BSP 架構：

| 電路板 | 顯示器介面 | bsp_accessFs | CH422G | 自訂開機載入程式 |
|---|---|---|---|---|
| `esp32s3_8048_touch_lcd_7` | RGB 並列 | ✅ | ✅ | ❌ |
| `esp32s3_8048s043c` | RGB 並列 | ✅ | ✅ | ❌ |
| `esp32s3_8048s050c` | RGB 並列 | ✅ | ✅ | ❌ |
| `esp32s3_8048s070c` | RGB 並列 | ✅ | ✅ | ❌ |
| `pibot_pendant_v1_0` | SPI（ILI9341） | ❌ | ❌ | ✅ |

硬體驅動程式層（`disp_st7262`、`touch_gt911`、`io_ch422g`、`bus_i2c`）透過 `hardware/common/drivers/` 與 `hardware/drivers_video_rgb/` 在各電路板之間共用——請參閱 [Hardware_Peripheral_Drivers](Hardware_Peripheral_Drivers.md) 模組文件。

主韌體的建置系統、核心平台與 UI 框架分別記錄於 [Core_Platform_&_Infrastructure](Core_Platform_and_Infrastructure.md)、[UI_Framework_&_Screens](UI_Framework_and_Screens.md) 與 [Build_&_Development_Tools](Build_and_Development_Tools.md)。
