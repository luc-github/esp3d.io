---
title: "BSP 開發板初始化"
---

# BSP 開發板初始化

## 概述

**BSP Board Initialization** 模組是 ESP3D pendant 韌體中所有支援開發板的硬體抽象進入點。每塊開發板都自帶 `board_init.c`，實作共用的 C 介面（`board_init.h`），應用程式在啟動時透過 `ESP3DX::begin()` 呼叫一次。

此模組負責：
- 開啟顯示面板電源並進行設定（SPI / I80 / RGB 並行）
- 建立 LVGL 繪圖緩衝區、flush 管線與 tick 計時器
- 向 LVGL 註冊觸控、按鈕、編碼器、開關與電位器等輸入裝置
- 初始化活動管理器（螢幕喚醒／休眠仲裁）
- 委派給 `control_events_init()`，以註冊開發板專用的 LVGL 自訂事件

沒有顯示器的開發板（例如 `fysetc_wifi_pro`）會實作一個仍符合該介面的最小 stub。

---

## 支援的開發板

| 開發板 ID | 顯示器 | 匯流排 | 觸控 IC | 其他輸入 |
|---|---|---|---|---|
| `esp32s3_8048s070c` | EK9716 800×480 | RGB 並行 | GT911 | — |
| `esp32s3_bzm_tft35_gt911` | ST7796 480×320 | SPI | GT911 | — |
| `esp32s3_hmi43v3` | RM68120 800×480 | I80 | FT5x06 | TCA9554 I/O 擴展器 |
| `esp32s3_zx3d50ce02s_usrc_4832` | ST7796 480×320 | I80 | FT5x06 | — |
| `fysetc_wifi_pro` | *(無)* | — | — | — |
| `pibot_pendant_v1_0` | ILI9341 320×240 | SPI | FT6336U | 按鈕、編碼器、4 段開關、電位器、蜂鳴器 |

---

## 架構總覽

```mermaid
graph TD
    APP["app_main / ESP3DX::begin()"]
    BI["board_init()"]
    AM["activity_manager_init()"]
    BL["backlight_configure() + set(0)"]
    DISP["顯示面板設定\n(SPI / I80 / RGB)"]
    TC["init_touch_controller()"]
    LVGL["init_lvgl()"]
    CE["control_events_init()"]
    BL_ON["backlight_set(DEFAULT_LEVEL)"]

    APP --> BI
    BI --> AM
    BI --> BL
    BI --> DISP
    BI --> TC
    BI --> LVGL
    LVGL --> CE
    BI --> BL_ON

    subgraph "init_lvgl()"
        LVI["lv_init()"]
        LVD["lv_display_create()"]
        LVB["配置繪圖緩衝區\nDMA / SPIRAM"]
        LVF["lv_display_set_flush_cb()"]
        LVT["esp_timer_create(increase_lvgl_tick)"]
        LVR["lv_indev_create() × N"]

        LVI --> LVD --> LVB --> LVF --> LVT --> LVR
    end
```

---

## 初始化順序

```mermaid
sequenceDiagram
    participant App as 應用程式
    participant BI as board_init()
    participant AM as ActivityManager
    participant Panel as 顯示面板
    participant Touch as 觸控 IC
    participant LVGL as LVGL

    App->>BI: board_init()
    BI->>AM: activity_manager_init()
    AM-->>BI: ESP_OK
    BI->>Panel: 設定（SPI/I80/RGB）
    Panel-->>BI: ESP_OK + 面板控制代碼
    BI->>Touch: init_touch_controller()
    Touch-->>BI: ESP_OK
    BI->>LVGL: init_lvgl()
    LVGL->>LVGL: lv_init()
    LVGL->>LVGL: lv_display_create()
    LVGL->>LVGL: heap_caps_malloc(繪圖緩衝區)
    LVGL->>LVGL: 註冊 flush_cb / tick 計時器
    LVGL->>LVGL: lv_indev_create()（每個裝置）
    LVGL-->>BI: ESP_OK
    BI->>Panel: backlight_set(DEFAULT)
    BI-->>App: ESP_OK
```

---

## 顯示器 Flush 管線變體

每塊開發板的 `lvgl_flush_cb()` 會依據顯示器匯流排類型，採用三種同步策略之一，將算好的像素區域推送到面板：

```mermaid
graph LR
    LVGL["LVGL 繪圖引擎"]

    subgraph "SPI (ILI9341 / ST7796)"
        SPI_CB["lvgl_flush_cb()"]
        SPI_DMA["esp_lcd_panel_draw_bitmap()"]
        SPI_DONE["notify_lvgl_flush_ready()\n(on_color_trans_done ISR)"]
        SPI_CB --> SPI_DMA --> SPI_DONE
    end

    subgraph "I80 (RM68120 / ST7796-I80)"
        I80_CB["lvgl_flush_cb()"]
        I80_DMA["esp_lcd_panel_draw_bitmap()"]
        I80_ISR["i80_flush_ready_cb()\n(I80 匯流排完成 ISR)"]
        I80_CB --> I80_DMA --> I80_ISR
    end

    subgraph "RGB 並行 (EK9716)"
        RGB_CB["lvgl_flush_cb()"]
        RGB_SEM1["xSemaphoreGive(sem_gui_ready)"]
        RGB_SEM2["xSemaphoreTake(sem_vsync_end)"]
        RGB_DMA["esp_lcd_panel_draw_bitmap()"]
        RGB_VSYNC["disp_on_vsync_event()\n(VSYNC ISR)"]
        RGB_CB --> RGB_SEM1
        RGB_VSYNC --> RGB_SEM2
        RGB_SEM1 --> RGB_SEM2 --> RGB_DMA
    end

    LVGL --> SPI_CB
    LVGL --> I80_CB
    LVGL --> RGB_CB
```

---

## 元件互動圖

```mermaid
graph TD
    BSP["bsp_board_initialization\n(board_init.c)"]

    BSP -->|"設定"| DISP_DRV["顯示驅動程式\n(SPI / I80 / RGB)"]
    BSP -->|"設定"| TOUCH_DRV["觸控控制器\n(GT911 / FT5x06 / FT6336U)"]
    BSP -->|"設定"| PHY_IN["實體輸入\n(按鈕 / 編碼器 / 開關 / 電位器)"]
    BSP -->|"提供給"| LVGL_INT["LVGL 整合\n(顯示器 + 輸入裝置註冊)"]
    BSP -->|"初始化"| ACT_MGR["活動管理員\n(喚醒/休眠仲裁)"]
    BSP -->|"委派"| CE["控制事件\n(開發板專屬的 LVGL 事件)"]
    BSP -->|"使用"| BUS_DRV["匯流排驅動程式\n(I2C / SPI)"]
    BSP -->|"使用"| IO_EXP["IO 擴充器\n(hmi43v3 上的 TCA9554)"]
    BSP -->|"使用 (PiBot)"| BUZZ["蜂鳴器"]

    LVGL_INT -->|"執行於"| LVGL_CORE["LVGL (核心 1)"]
    DISP_DRV -->|"面板控制代碼 →"| LVGL_INT
    TOUCH_DRV -->|"觸控資料 →"| LVGL_INT
    PHY_IN -->|"輸入事件 →"| LVGL_INT
```

---

## 子模組文件

`bsp_board_initialization` 模組的內容進一步分述於四個子模組檔案。每個檔案皆獨立完整，各自聚焦在一個跨開發板變體共用（或專門化）的功能領域。

| 子模組檔案 | 範圍 | 涵蓋的開發板 |
|---|---|---|
| [bsp_board_initialization_lvgl.md](bsp_board_initialization_lvgl.md) | `init_lvgl()`、`increase_lvgl_tick()`、繪圖緩衝區配置（DMA 與 SPIRAM）、LVGL display／indev 註冊、存取子函式（`get_lvgl_display`、`get_lvgl_lock`、`get_touch_indev`） | 所有帶顯示器的開發板 |
| [bsp_board_initialization_display.md](bsp_board_initialization_display.md) | 依匯流排類型而異的 `lvgl_flush_cb()`、`notify_lvgl_flush_ready`（SPI）、`i80_flush_ready_cb`（I80）、`disp_on_vsync_event` 加上雙號誌同步（RGB）、`bsp_accessFs` / `bsp_releaseFs` 像素時脈修補 | 所有帶顯示器的開發板 |
| [bsp_board_initialization_touch.md](bsp_board_initialization_touch.md) | `init_touch_controller()`、`touch_read_cb()` 喚醒狀態機（狀態轉換偵測、供喚醒使用的 consumed 旗標）、GT911 原生座標對應至面板座標 | 所有帶觸控的開發板 |
| [bsp_board_initialization_inputs.md](bsp_board_initialization_inputs.md) | `button_read_cb()`（3 顆按鈕、逐顆按鈕喚醒、`LV_EVENT_PRESSED/RELEASED`）、`encoder_read_cb()`（自適應速度、±1 步階正規化）、`switch_read_cb()`（4 段位置、無效狀態防護）、`potentiometer_read_cb()`（ADC→0–100 對應、自適應閾值、閒置逾時） | 僅 `pibot_pendant_v1_0` |

---

## 無顯示器開發板 — fysetc_wifi_pro

`fysetc_wifi_pro` 開發板沒有顯示器、沒有觸控面板，也沒有硬體控制元件。其 `board_init()` 只是一個最小 stub：

```c
esp_err_t board_init(void)
{
    esp3d_log("Initializing %s %s", BOARD_NAME_STR, BOARD_VERSION_STR);
    esp3d_log("Headless WiFi+SD board — no display, no touch, no hardware controls");
    return ESP_OK;
}
```

此開發板純粹作為網路與 SD 閘道；所有 UI 都透過 [網路、Web 服務與探索](Network_and_Web_Services.md) 層所提供的 WebUI 來執行。

---

## 與其他模組的關係

| 相關模組 | 關係 |
|---|---|
| [BSP 控制事件](bsp_control_events.md) | `control_events_init()` 在 `board_init()` 的最後被呼叫，以註冊開發板專用的 LVGL 自訂事件與輸入裝置群組綁定 |
| [顯示器驅動程式 — SPI](display_drivers_spi.md) | `board_init` 會呼叫 `ili9341_spi_configure()` / `st7796_spi_configure()`，取得 `init_lvgl()` 中使用的面板與 IO 控制代碼 |
| [顯示器驅動程式 — I80](display_drivers_i80.md) | `board_init` 會呼叫 `disp_rm68120_configure()` / `disp_st7796_i80_configure()`，並傳入 `i80_flush_ready_cb` 中斷 |
| [顯示器驅動程式 — RGB](display_drivers_rgb.md) | `board_init` 會呼叫 `disp_ek9716_configure()`，並透過 `esp_lcd_rgb_panel_register_event_callbacks()` 註冊 `disp_on_vsync_event` |
| [觸控控制器](touch_controllers.md) | `init_touch_controller()` 委派給 `touch_gt911_configure()`、`touch_ft5x06_configure()` 或 `touch_ft6336u_configure()` |
| [I/O 擴展器](io_expanders.md) | `esp32s3_hmi43v3` 在顯示器或觸控初始化之前會先呼叫 `io_tca9554_configure()`，以控管共用的 I2C 匯流排 |
| [匯流排驅動程式](bus_drivers.md) | 所有觸控驅動程式共用由 `init_touch_controller()` 內的 `bus_i2c_init()` 所初始化的 I2C 匯流排 |
| [實體輸入](physical_inputs.md) | PiBot pendant 在 `board_init()` 內設定 `phy_buttons`、`phy_encoder`、`phy_switch`、`phy_potentiometer` |
| [蜂鳴器](buzzer.md) | PiBot pendant 在 `board_init()` 內呼叫 `buzzer_configure()` |
| [UI 框架 — display_core](ui_core.md) | LVGL 任務（`tft_ui_task`）會取得 `get_lvgl_display()` / `get_lvgl_lock()` 所回傳的顯示器控制代碼與鎖 |
| [核心平台 — activity_manager](esp3d_activity_manager.md) | `activity_manager_init()` 是每個 `board_init()` 中的第一個呼叫；`activity_process_event()` 則用於每個輸入讀取回呼中 |

---

## 重要的編譯期功能旗標

| 旗標 | 效果 |
|---|---|
| `ESP3D_DISPLAY_FEATURE` | 保護所有顯示器與 LVGL 初始化；若無此旗標，`board_init()` 只會呼叫 `activity_manager_init()` |
| `ESP3D_TOUCH_FEATURE` | 啟用 `init_touch_controller()`，並在 LVGL 中註冊 `touch_indev` |
| `ESP3D_BRIGHTNESS_CONTROL_FEATURE` | 啟用 `backlight_configure()`，以及在顯示器初始化前後包夾的設為 0／設為預設值 |
| `ESP3D_SNAPSHOT_FEATURE` | 啟用 `lvgl_flush_cb` 內的像素擷取存檔功能（截圖存到 SD） |
| `ESP3D_PATCH_FS_ACCESS_RELEASE` | 啟用 `bsp_accessFs()` / `bsp_releaseFs()`，在 SD 存取期間節流 RGB 像素時脈 |
| `ESP3D_HARDWARE_BUTTONS_FEATURE` | 啟用 `button_read_cb()` 與 `button_indev`（僅 PiBot） |
| `ESP3D_HARDWARE_ENCODER_FEATURE` | 啟用 `encoder_read_cb()` 與 `encoder_indev`（僅 PiBot） |
| `ESP3D_HARDWARE_SWITCH_FEATURE` | 啟用 `switch_read_cb()` 與 `switch_indev`（僅 PiBot） |
| `ESP3D_HARDWARE_POTENTIOMETER_FEATURE` | 啟用 `potentiometer_read_cb()` 與 `potentiometer_indev`（僅 PiBot） |
| `ESP3D_BUZZER_FEATURE` | 啟用 `buzzer_configure()`（僅 PiBot） |
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG` | 配置第二個繪圖緩衝區，減少 SPI／I80 開發板的畫面撕裂 |
