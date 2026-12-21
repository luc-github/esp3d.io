---
title: "esp32s3_bzm_tft35_gt911_bsp"
---

# esp32s3_bzm_tft35_gt911_bsp

**ESP32-S3 BZM TFT 3.5″** 電路的支援套件（Board Support Package，BSP），將 ST7796 驅動的 SPI 顯示器與 GT911 電容式觸控控制器結合。此 BSP 負責把底層硬體驅動橋接到 LVGL 與 ESP3D 應用層，並附帶一個獨立的出廠測試應用程式，以及一套以 Python 為基礎的建置變數系統。

---

## 目錄

1. [硬體概觀](#1-硬體概觀)
2. [模組結構](#2-模組結構)
3. [架構](#3-架構)
4. [BSP 元件參考](#4-bsp-元件參考)
   - 4.1 [board_init()](#41-board_init)
   - 4.2 [顯示子系統](#42-顯示子系統)
   - 4.3 [觸控子系統](#43-觸控子系統)
   - 4.4 [控制事件系統](#44-控制事件系統)
5. [初始化時序](#5-初始化順序)
6. [資料流](#6-資料流)
7. [出廠測試應用程式](#7-工廠應用)
8. [建置系統](#8-建置系統)
9. [組態參考](#9-設定參考)
10. [與應用層的整合](#10-與應用層的整合)
11. [相關模組](#11-相關模組)

---

## 1. 硬體概觀

| 屬性 | 數值 |
|---|---|
| MCU | ESP32-S3（WROOM 模組） |
| 顯示控制器 | ST7796 |
| 顯示介面 | SPI（硬體 SPI，含 DMA） |
| 顯示色彩格式 | RGB565（16 位元） |
| 觸控控制器 | GT911 |
| 觸控介面 | I2C |
| SD 卡介面 | SPI |
| 背光控制 | GPIO（可選，透過 LEDC 產生 PWM） |
| 編碼器 | 正交編碼器，透過 ESP32-S3 PCNT（可選） |
| 按鍵 | 最多 3 個，低電位有效 |
| 蜂鳴器 | GPIO 驅動的無源蜂鳴器 |

此電路板配備 3.5″ TFT 與電容式多點觸控。與同系列採電阻式觸控的電路板不同（請參見 [esp32_3248s035r](esp32_3248s035r_bsp.md)），GT911 不需要校準——座標可直接透過 I2C 從控制器讀取。

---

## 2. 模組結構

```
boards/esp32s3_bzm_tft35_gt911/
├── components/
│   └── bsp/                          ← BSP component (runtime firmware)
│       ├── board_init.c              ← Master HW + LVGL initialization
│       ├── board_init.h
│       ├── board_config.h            ← Pin assignments & display constants
│       ├── control_event.h           ← control_event_t definition
│       ├── control_types.c           ← Custom LVGL event registration
│       ├── control_types.h
│       ├── tasks_def.h               ← FreeRTOS task priorities/stack sizes
│       ├── disp_st7796_spi_def.h     ← ST7796 SPI config instance
│       ├── touch_gt911_def.h         ← GT911 I2C config instance
│       └── disp_backlight_def.h      ← Backlight config instance
├── Factory/
│   ├── bootloader_components/
│   │   └── custom_bootloader/
│   │       └── hooks.c               ← Factory bootloader hooks
│   ├── custom_bootloader/
│   │   └── hooks.c                   ← OTA-backup bootloader hooks
│   ├── main/
│   │   ├── main.c                    ← Factory app entry point
│   │   ├── st7796.c / .h             ← Bare-metal ST7796 driver
│   │   ├── touch.c / touch.h         ← GT911 wrapper (factory context)
│   │   ├── gfx.c / .h               ← Software framebuffer & primitives
│   │   ├── buttons.c / .h            ← GPIO button driver
│   │   ├── buzzer.c / .h             ← Passive buzzer driver
│   │   ├── encoder.c / .h            ← Quadrature encoder (PCNT)
│   │   ├── sdcard.c / .h             ← SPI SD card (FAT)
│   │   └── factory_log.h             ← Factory logging control
│   └── tools/
│       ├── flash_all.py              ← Flash complete image set
│       └── flash_factory.py          ← Flash factory app only
└── build_scripts/
    ├── build_one.py                  ← Single-variant build entry
    ├── common.py                     ← Shared build helpers
    └── variants.py                   ← Firmware variant definitions
```

---

## 3. 架構

### 3.1 元件相依關係圖

```mermaid
graph TD
    subgraph Application["應用層"]
        APP["ESP3DX / UIManager<br/>（主韌體）"]
    end

    subgraph BSP["BSP 元件<br/>boards/esp32s3_bzm_tft35_gt911/components/bsp"]
        BI["board_init.c<br/>board_init()"]
        CE["control_event.h<br/>control_event_t"]
        CT["control_types.c<br/>control_events_init()"]
    end

    subgraph HW_Drivers["硬體驅動程式<br/>hardware/common/drivers"]
        ST7796["disp_st7796_spi<br/>ST7796 SPI 面板"]
        GT911["touch_gt911<br/>GT911 I2C 觸控"]
        BL["disp_backlight<br/>背光控制"]
        I2C["bus_i2c<br/>共用 I2C 匯流排"]
    end

    subgraph LVGL_Stack["LVGL 堆疊"]
        LVGL["LVGL 核心<br/>lv_init / lv_display"]
        INDEV["lv_indev<br/>觸控輸入裝置"]
    end

    subgraph System["ESP3D 服務"]
        ACT["activity_manager<br/>喚醒偵測"]
        SNAP["esp3d_snapshot<br/>螢幕擷取"]
    end

    APP -->|board_init| BI
    APP -->|get_lvgl_display| BI
    APP -->|get_lvgl_lock| BI
    BI -->|st7796_spi_configure| ST7796
    BI -->|bus_i2c_init| I2C
    BI -->|touch_gt911_configure| GT911
    BI -->|backlight_configure| BL
    I2C --> GT911
    BI -->|lv_init, lv_display_create| LVGL
    BI -->|lv_indev_create| INDEV
    INDEV -->|touch_read_cb| GT911
    LVGL -->|lvgl_flush_cb| ST7796
    ST7796 -->|notify_lvgl_flush_ready| LVGL
    BI --> ACT
    BI --> SNAP
    BI -->|control_events_init| CT
    CT --> CE
```

### 3.2 執行期任務模型

```mermaid
graph LR
    subgraph Core0["核心 0 - 網路與 CNC"]
        NET["網路／序列埠任務"]
        GH["GCode 主機任務"]
    end

    subgraph Core1["核心 1 - 使用者介面（LVGL）"]
        UI["tft_ui_task<br/>lv_task_handler()"]
        TICK["esp_timer<br/>increase_lvgl_tick()"]
    end

    TICK -- "lv_tick_inc() 每 LVGL_TICK_PERIOD_MS" --> UI
    UI -- "lvgl_flush_cb" --> DISP["ST7796 顯示器<br/>（SPI + DMA）"]
    DISP -- "notify_lvgl_flush_ready<br/>(ISR 回呼)" --> UI
    UI -- "touch_read_cb<br/>(10 ms 輪詢)" --> TOUCH["GT911 觸控<br/>（I2C）"]
```

LVGL **必須**完全在 Core 1 上執行。任何呼叫 LVGL API 的 Core 0 程式碼都必須持有 `_lock_t lvgl_api_lock` 互斥鎖（由 `get_lvgl_lock()` 回傳）。

---

## 4. BSP 元件參考

### 4.1 `board_init()`

**檔案：** `boards/esp32s3_bzm_tft35_gt911/components/bsp/board_init.c`

最上層的硬體初始化。在 UI 任務啟動之前，由 `ESP3DX::begin()` 呼叫一次。

```c
esp_err_t board_init(void);
```

**操作順序：**

1. `activity_manager_init()` — 初始化閒置／喚醒追蹤器
2. *（若為 `ESP3D_BRIGHTNESS_CONTROL_FEATURE`）* `backlight_configure()` + `backlight_set(0)` — 初始化期間關閉背光
3. `st7796_spi_configure()` — 設定 SPI 匯流排與 ST7796 面板
4. `init_touch_controller()` — 設定 I2C 匯流排與 GT911
5. `init_lvgl()` — 建立 LVGL 顯示器、配置繪圖緩衝區、啟動 tick 計時器、註冊 flush 與 indev 回呼
6. `control_events_init()` — 註冊自訂的 LVGL 事件 ID

成功時回傳 `ESP_OK`；第一個失敗的步驟會立即回傳其 `esp_err_t`。

**存取子函式**（由 `ESP3DXUi` 使用）：

| 函式 | 回傳值 |
|---|---|
| `get_lvgl_display()` | `lv_display_t*` — 目前作用中的 LVGL 顯示器控制代碼 |
| `get_lvgl_lock()` | `_lock_t*` — 供其他核心存取 LVGL API 的互斥鎖 |
| `get_touch_indev()` | `lv_indev_t*` — LVGL 觸控輸入裝置 |

---

### 4.2 顯示子系統

#### 驅動程式：ST7796 透過 SPI

ST7796 面板由共用的 `disp_st7796_spi` 驅動程式初始化（請參閱 [display_drivers_spi](display_drivers_spi.md)）。其組態由 `disp_st7796_spi_def.h` 提供（`spi_st7796_config_t` 的開發板專用引腳／時序實體）。

| 參數 | 說明 |
|---|---|
| `spi_bus.host` | SPI 主機索引（`SPI2_HOST` 或 `SPI3_HOST`） |
| `spi_bus.mosi/miso/sclk/cs/dc/rst` | GPIO 引腳指派 |
| `spi_bus.clock_speed_hz` | SPI 時鐘（通常為 40–80 MHz） |
| `display.width / height` | 面板解析度 |
| `display.orientation` | 對應至 MADCTL 暫存器的旋轉方向 |
| `interface.swap_color_bytes` | 用於 DMA 對齊的 RGB565 位元組交換 |

#### LVGL 繪圖緩衝區

緩衝區配置自**可進行 DMA 的 DRAM**（`MALLOC_CAP_DMA`）：

```
draw_buf_size = DISPLAY_WIDTH_PX × DISPLAY_BUFFER_LINES_NB × sizeof(lv_color16_t)
```

雙緩衝（Double-buffering）由 `DISPLAY_USE_DOUBLE_BUFFER_FLAG` 控制。啟用時，系統會在 `lvgl_buf1` 之外另外配置 `lvgl_buf2`，讓 DMA 傳輸可與下一次繪圖更新重疊進行。

#### `lvgl_flush_cb()`

當 LVGL 需要將髒區推送至顯示器時，會呼叫此回呼：

```c
static void lvgl_flush_cb(lv_display_t *disp, const lv_area_t *area, uint8_t *px_map);
```

1. *(若 `ESP3D_SNAPSHOT_FEATURE`)* 會以 120 位元組為單位，將像素資料擷取到 `g_snapshot` 中已開啟的 `FILE*`
2. *(若 `DISPLAY_SWAP_COLOR_FLAG`)* 會透過 `lv_draw_sw_rgb565_swap()` 就地對 RGB565 緩衝區進行位元組交換
3. 會呼叫 `esp_lcd_panel_draw_bitmap()`，透過 SPI/DMA 推送該矩形區域

#### `notify_lvgl_flush_ready()`

註冊為 `esp_lcd_panel_io_callbacks_t.on_color_trans_done`。當 SPI DMA 傳輸完成時觸發，並呼叫 `lv_display_flush_ready()` 以解除 LVGL 的阻塞。

```c
static bool notify_lvgl_flush_ready(esp_lcd_panel_io_handle_t panel_io,
                                    esp_lcd_panel_io_event_data_t *edata,
                                    void *user_ctx);
```

#### `increase_lvgl_tick()`

週期性的 `esp_timer` 回呼函式，用於推進 LVGL 的時間基準：

```c
static void increase_lvgl_tick(void *arg);  // calls lv_tick_inc(LVGL_TICK_PERIOD_MS)
```

週期：`LVGL_TICK_PERIOD_MS` 毫秒（定義於 `tasks_def.h`）。

---

### 4.3 觸控子系統

由 `ESP3D_TOUCH_FEATURE` 控管。停用時，所有觸控相關符號都會被省略。

#### 驅動程式：GT911 透過 I2C

GT911 是電容式多點觸控控制器。LVGL 只使用第一個觸控點。組態由 `touch_gt911_def.h` 提供（`touch_gt911_config_t` 的開發板專屬實體）。

| 欄位 | 說明 |
|---|---|
| `i2c_addr[3]` | 候選 I2C 位址（0x5D / 0x14），以 0 結尾 |
| `i2c_port` | I2C 埠索引 |
| `i2c_clk_speed` | I2C 頻率（通常為 400 kHz） |
| `rst_pin / int_pin` | 重設與中斷的 GPIO 引腳 |
| `swap_xy / invert_x / invert_y` | 座標方向修正 |
| `x_max / y_max` | 0 = 自動從裝置暫存器偵測 |

#### `init_touch_controller()`

```c
static esp_err_t init_touch_controller(void);
```

1. `bus_i2c_init()` — 初始化共用的 I2C 匯流排
2. `touch_gt911_configure()` — 程式設定 GT911 並驗證 I2C 通訊

#### `touch_read_cb()`

註冊為 LVGL 輸入裝置的讀取回呼函式。每 **10 ms** 呼叫一次（透過 `lv_timer_set_period` 設定）。

```c
static void touch_read_cb(lv_indev_t *indev, lv_indev_data_t *data);
```

**喚醒邏輯：**螢幕閒置後的第一個觸控事件會被轉送到 `activity_process_event()`。如果活動管理員回報要進行喚醒轉換，該觸控就會被*消耗*——它會重設閒置計時器，但**不會**將按下事件派發給 LVGL。這樣可避免螢幕喚醒後，誤觸的點擊觸發 UI 動作。

```mermaid
flowchart TD
    A["呼叫 touch_read_cb"] --> B{"touch_data.is_pressed?"}
    B -- 否 --> C{"先前是否為已壓下?"}
    C -- 是 --> D{"是否已消耗於\n喚醒?"}
    D -- 是 --> E["清除喚醒旗標\n記錄：忽略釋放"]
    D -- 否 --> F["activity_process_event()\n記錄：已釋放"]
    E --> G["data->state = RELEASED"]
    F --> G
    C -- 否 --> G
    B -- 是 --> H{"首次壓下\n（先前未壓下）?"}
    H -- 是 --> I["activity_process_event()"]
    I --> J{"是否回傳 true\n（已為活動狀態）?"}
    J -- 是 --> K["data->state = PRESSED\n轉發座標"]
    J -- 否 --> L["consumed_for_wakeup = true\ndata->state = RELEASED\n記錄：已消耗"]
    H -- 否 --> M{"consumed_for_wakeup?"}
    M -- 否 --> K
    M -- 是 --> G
```

---

### 4.4 控制事件系統

**檔案：**
- `control_event.h` — `control_event_t` 結構
- `control_types.c` — `control_events_init()` 與自訂事件 ID

#### `control_event_t`

統一的結構,會隨任何自訂的 LVGL 控制事件一併傳遞:

```c
typedef struct {
    lv_indev_t      *indev;          // Source input device
    uint32_t         btn_id;         // Button / switch ID
    lv_indev_type_t  type;           // POINTER, ENCODER, BUTTON, …
    control_family_t family_id;      // SWITCH, ENCODER, POTENTIOMETER, …
    int32_t          steps;          // Encoder step delta
    uint32_t         press_duration; // Duration in ms (buttons)
} control_event_t;
```

#### 自訂 LVGL 事件

在 `lv_init()` 之後會註冊三個自訂的 LVGL 事件代碼：

| 全域變數 | 意義 |
|---|---|
| `LV_EVENT_SWITCH_PRESSED` | 實體開關被按下 |
| `LV_EVENT_SWITCH_RELEASED` | 實體開關被放開 |
| `LV_EVENT_POTENTIOMETER_CHANGED` | 類比電位器數值改變 |

這些 ID 由 `lv_event_register_id()` 動態指派，並存放在模組層級的 `lv_event_code_t` 全域變數中。此開發板在主 BSP 中並未使用編碼器或電位器的處理路徑（這些是保留給未來擴充用的），但事件已事先註冊，讓應用層可以在所有支援的開發板上以一致的方式訂閱它們。

> **注意**：`control_events_init()` **必須**在 `lv_init()` 之後呼叫。`board_init()` 保證了此順序。

---

## 5. 初始化順序

```mermaid
sequenceDiagram
    participant APP as ESP3DX::begin()
    participant BI as board_init()
    participant ACT as activity_manager
    participant BL as backlight
    participant SPI as ST7796 SPI 驅動程式
    participant I2C as bus_i2c
    participant GT911 as touch_gt911
    participant LVGL as LVGL
    participant TIMER as esp_timer

    APP->>BI: board_init()
    BI->>ACT: activity_manager_init()
    ACT-->>BI: ESP_OK

    BI->>BL: backlight_configure() + backlight_set(0)
    BL-->>BI: ESP_OK

    BI->>SPI: st7796_spi_configure(st7796_default_config)
    SPI-->>BI: ESP_OK + panel_handle + io_handle

    BI->>I2C: bus_i2c_init(port, sda, scl, freq)
    I2C-->>BI: ESP_OK

    BI->>GT911: touch_gt911_configure(config)
    GT911-->>BI: ESP_OK

    BI->>LVGL: lv_init()
    BI->>LVGL: lv_display_create(WIDTH, HEIGHT)
    LVGL-->>BI: lvgl_display

    BI->>BI: heap_caps_malloc(buf1, MALLOC_CAP_DMA)
    BI->>BI: heap_caps_malloc(buf2, MALLOC_CAP_DMA) [若為雙緩衝區]

    BI->>LVGL: lv_display_set_buffers(buf1, buf2, size, PARTIAL)
    BI->>LVGL: lv_display_set_flush_cb(lvgl_flush_cb)
    BI->>LVGL: lv_display_set_color_format(RGB565)

    BI->>TIMER: esp_timer_create(increase_lvgl_tick)
    TIMER-->>BI: lvgl_tick_timer
    BI->>TIMER: esp_timer_start_periodic(LVGL_TICK_PERIOD_MS * 1000)

    BI->>SPI: esp_lcd_panel_io_register_event_callbacks(notify_lvgl_flush_ready)
    SPI-->>BI: ESP_OK

    BI->>LVGL: lv_indev_create() + set_type(POINTER) + set_read_cb(touch_read_cb)
    BI->>LVGL: lv_timer_set_period(indev_timer, 10ms)

    BI->>BI: control_events_init()
    BI-->>APP: ESP_OK
```

---

## 6. 資料流

### 6.1 渲染路徑（LVGL → 顯示器）

```mermaid
flowchart LR
    subgraph Core1["核心 1"]
        LV["LVGL\nlv_task_handler()"] -- "髒區域" --> FC["lvgl_flush_cb()"]
        FC -- "可選\nRGB565 位元組交換" --> FC
        FC -- "可選\n快照寫入\n(120 位元組區塊)" --> FILE["flash/SD 上的 FILE*"]
        FC -- "esp_lcd_panel_draw_bitmap()" --> DMA["SPI DMA 傳輸"]
    end
    DMA -- "on_color_trans_done 中斷" --> READY["notify_lvgl_flush_ready()\nlv_display_flush_ready()"]
    READY --> LV
    DMA --> PANEL["ST7796 面板\n3.5 吋 TFT"]
```

### 6.2 觸控輸入路徑（硬體 → LVGL）

```mermaid
flowchart LR
    FINGER["手指觸碰玻璃"] --> GT911["GT911（I2C）\ntouch_gt911_read()"]
    GT911 --> CB["touch_read_cb()\n每 10 ms"]
    CB -- "活動檢查" --> ACT["activity_manager\nactivity_process_event()"]
    ACT -- "喚醒：消耗" --> DROP["抑制按壓事件"]
    ACT -- "已為活動狀態：放行" --> INDEV["lv_indev_data_t\nstate=PRESSED, x, y"]
    INDEV --> LVGL["LVGL 手勢\n與路由"]
```

---

## 7. 工廠應用

**位置：** `boards/esp32s3_bzm_tft35_gt911/Factory/`

工廠應用是一個**獨立的 ESP-IDF 專案**，與主韌體分開編譯。它直接在硬體上執行而不使用 LVGL，以裸機 SPI 寫入驅動顯示器，並使用軟體 Framebuffer（`gfx.c`）。

### 7.1 目的

- PCB 組裝後的硬體驗收測試
- 以 SD 卡為基礎的韌體更新流程
- OTA 分割區管理（備份／還原 `otadata`）
- 擷取螢幕快照以供視覺驗證

### 7.2 主要模組

| 模組 | 檔案 | 說明 |
|---|---|---|
| 顯示器 | `st7796.c` | 裸機 SPI 初始化＋刷新（不使用 LVGL） |
| 觸控 | `touch.c` / `touch.h` | 回傳 `touch_point_t` 的 GT911 封裝 |
| 繪圖 | `gfx.c` | 軟體 Framebuffer、繪圖基元、快照 |
| 按鍵 | `buttons.c` | GPIO 低電平有效，`button_is_pressed()` / `button_wait_press()` |
| 編碼器 | `encoder.c` | PCNT 正交解碼器、GPIO_NUM_NC 保護 |
| 蜂鳴器 | `buzzer.c` | GPIO 無源蜂鳴器，`buzzer_beep_short()` |
| SD 卡 | `sdcard.c` | SPI FAT 掛載／卸載 |
| 主程式 | `main.c` | 選單系統、OTA、SD 更新、快照 |

### 7.3 工廠應用的顯示器初始化

`st7796_init()` 會執行完整的硬體時序：

1. 設定 DC / RST / 背光的 GPIO 輸出
2. 初始化 SPI2 匯流排，並以 `TFT_SPI_FREQ_HZ` 掛接裝置
3. 透過 RST 腳位進行硬體重設（低電平 10 ms → 恢復 120 ms）
4. SLPOUT (0x11) ＋ 120 ms
5. MADCTL (0x36) — 方向取自 `rotation_map[]`
6. COLMOD (0x3A) — 像素格式 0x55（RGB565）
7. 正／負伽瑪曲線（0xE0 / 0xE1）
8. DISPON (0x29)

`st7796_flush()` 透過輪詢式 SPI，以 **4 096 位元組為區塊**傳輸像素資料，以遵守 DMA 的大小限制。

### 7.4 工廠應用的 Bootloader Hook

共有兩層 bootloader 覆寫機制：

| 路徑 | Hook | 目的 |
|---|---|---|
| `Factory/bootloader_components/custom_bootloader/hooks.c` | `bootloader_before_init` / `bootloader_after_init` | 輕量級 hook 框架 |
| `Factory/custom_bootloader/hooks.c` | `backup_and_erase_otadata` ＋ `is_button_pressed` | 偵測開機時長按按鍵；備份 `otadata` 並將其抹除，以強制下次重設時進入工廠應用 |

### 7.5 燒錄工具

| 指令碼 | 說明 |
|---|---|
| `tools/flash_all.py` | 燒錄 bootloader ＋ 分割表 ＋ 工廠應用 ＋ 完整韌體 |
| `tools/flash_factory.py` | 僅燒錄工廠應用分割區 |

---

## 8. 建置系統

**位置：** `boards/esp32s3_bzm_tft35_gt911/build_scripts/`

建置系統遵循與專案中所有其他開發板相同的模式。

### 8.1 進入點

| 指令碼 | CLI 用法 | 說明 |
|---|---|---|
| `build_one.py` | `python build_one.py [--clean]` | 建置單一變體 |
| `build_one.py` | `python build_one.py --check` | CMake 預演（不編譯） |

### 8.2 變體建置流程

```mermaid
flowchart TD
    V["variants.py\nmake_variant_args()"] --> CFG["建立設定字典\n{name, cwd, build_dir, cmake}"]
    CFG --> BV["common.py\nbuild_variant()"]
    BV --> CLEAN{"--clean 旗標？"}
    CLEAN -- 是 --> RM["clean_build_dir()\n清理安裝程式目錄"]
    CLEAN -- 否 --> RES["generate_resources()\nui_resources 分割區"]
    RES --> CMAKE["run_cmake_build()"]
    CMAKE --> SIZE["_show_size_report()"]
    SIZE --> ART["copy_factory_artifacts()"]
    ART --> PKG["_package_user_resources_kit()"]
    PKG --> MAP["generate_flash_map()"]
```

`make_variant_args()` 從 `DEFAULT_OFF_CMAKE_ARGS`（所有選用功能皆為 OFF）出發，並有選擇性地啟用旗標：

```python
def make_variant_args(*on_flags):
    args = DEFAULT_OFF_CMAKE_ARGS.copy()
    for flag in on_flags:
        args.extend(["-D", flag])
    return args
```

`check_variant()` 函式會執行一次 CMake 設定檢查（`run_cmake_check`）而不進行編譯——在 CI 中用於驗證 sdkconfig 與 CMake 邏輯，而不需要完整建置。

---

## 9. 設定參考

### 9.1 顯示器常數（`board_config.h`）

| 巨集 | 說明 |
|---|---|
| `BOARD_NAME_STR` | 可讀的開發板名稱 |
| `BOARD_VERSION_STR` | 開發板版本字串 |
| `DISPLAY_WIDTH_PX` | 水平解析度 |
| `DISPLAY_HEIGHT_PX` | 垂直解析度 |
| `DISPLAY_BUFFER_LINES_NB` | 每個 LVGL 繪圖緩衝區的掃描線數量 |
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG` | `1` = 配置兩個緩衝區以進行 DMA 重疊 |
| `DISPLAY_SWAP_COLOR_FLAG` | `1` = 在 SPI 傳輸前對 RGB565 進行位元組交換 |
| `LVGL_TICK_PERIOD_MS` | LVGL tick 間隔（毫秒） |

### 9.2 觸控常數

| 巨集 | 說明 |
|---|---|
| `TOUCH_I2C_PORT_IDX` | I2C 週邊索引 |
| `TOUCH_I2C_SDA_PIN` | SDA GPIO |
| `TOUCH_I2C_SCL_PIN` | SCL GPIO |
| `TOUCH_I2C_FREQ_HZ` | I2C 時鐘（例如 400000） |
| `TOUCH_RST_PIN` | GT911 重設 GPIO |
| `TOUCH_IRQ_PIN` | GT911 中斷 GPIO |
| `TOUCH_SWAP_XY_FLAG` | 在 GT911 設定中鏡像 X/Y 軸 |
| `TOUCH_MIRROR_X_FLAG` | 反轉 X 座標 |
| `TOUCH_MIRROR_Y_FLAG` | 反轉 Y 座標 |

### 9.3 功能開關

| 功能定義 | 啟用後的效果 |
|---|---|
| `ESP3D_DISPLAY_FEATURE` | 編譯顯示器與 LVGL 初始化路徑 |
| `ESP3D_TOUCH_FEATURE` | 編譯 GT911 初始化與 `touch_read_cb` |
| `ESP3D_BRIGHTNESS_CONTROL_FEATURE` | 編譯背光設定呼叫 |
| `ESP3D_SNAPSHOT_FEATURE` | 編譯 `lvgl_flush_cb` 中的像素擷取區塊 |

### 9.4 GT911 驅動程式（`touch_gt911_config_t`）

完整的欄位說明請參見 [touch_drivers](touch_drivers.md)。

BSP 在 `touch_gt911_def.h` 中提供了一個專屬開發板的預設設定實體，名稱為 `touch_gt911_default_config`。

### 9.5 ST7796 SPI 驅動程式（`spi_st7796_config_t`）

完整的欄位說明請參見 [display_drivers_spi](display_drivers_spi.md)。

BSP 在 `disp_st7796_spi_def.h` 中提供了一個專屬開發板的預設設定實體，名稱為 `st7796_default_config`。

### 9.6 背光驅動程式（`backlight_config_t`）

完整的欄位說明請參見 [display_drivers_spi](display_drivers_spi.md)。

BSP 在 `disp_backlight_def.h` 中提供了一個專屬開發板的預設設定實體，名稱為 `backlight_cfg`。

---

## 10. 與應用層的整合

```mermaid
flowchart TD
    MAIN["main.cpp\napp_main()"] --> ESP3DX["ESP3DX::begin()"]
    ESP3DX --> BI["board_init()"]
    BI --> DONE["硬體就緒"]
    DONE --> UI_TASK["esp3d_x_ui.cpp\ntft_ui_task() 於 Core 1 執行"]
    UI_TASK --> ACQ["_lock_acquire(get_lvgl_lock())"]
    ACQ --> LVH["lv_task_handler()"]
    LVH --> REL["_lock_release()"]
    REL --> ACQ
    UI_TASK --> DISPLAY["get_lvgl_display()\n主題初始化、螢幕建立"]
```

UI 任務在每次呼叫 `lv_task_handler()` 的前後都會取得 `get_lvgl_lock()`。Core 0 上任何必須呼叫 LVGL API 的程式碼（例如數值觀察器）也必須取得相同的鎖。這把單一的互斥鎖守護整個 LVGL 呼叫圖。

請參見：
- `lvgl_system` — `esp3d_lvgl.cpp`、`lv_timer_pause_all` / `lv_timer_resume_all`
- [ui_core](ui_core.md) — `UIManager`、畫面管理、主題系統
- [activity_manager](esp3d_activity_manager.md) — 無活動逾時、喚醒原則

---

## 11. 相關模組

| 模組 | 文件 | 關係 |
|---|---|---|
| ST7796 / ILI9341 SPI 驅動程式 | [display_drivers_spi](display_drivers_spi.md) | 此 BSP 所使用的硬體顯示驅動程式 |
| GT911 / FT5x06 / XPT2046 觸控驅動程式 | [touch_drivers](touch_drivers.md) | 此 BSP 所使用的硬體觸控驅動程式 |
| 背光驅動程式 | [display_drivers_spi](display_drivers_spi.md) | PWM/GPIO 背光控制 |
| I2C 匯流排驅動程式 | [communication_bus_drivers](bus_drivers.md) | 供 GT911 使用的共用 I2C 匯流排 |
| 活動管理器 | [activity_manager](esp3d_activity_manager.md) | 喚醒／無活動偵測 |
| LVGL 核心 | `lvgl_system` | 此 BSP 所整合的圖形引擎 |
| LVGL 顯示器 | `lvgl_display` | `lv_display_t` 生命週期 |
| LVGL 輸入裝置 | [input_device](physical_input.md) | `lv_indev_t` 與讀取回呼 |
| LVGL 事件系統 | `lvgl_event_system` | `control_events_init()` 所使用的 `lv_event_register_id()` |
| UI 核心 / UIManager | [ui_core](ui_core.md) | 取用 `get_lvgl_display()` 與 `get_lvgl_lock()` |
| Pibot Pendant v1.0 BSP | [pibot_pendant_v1_0_bsp](pibot_pendant_v1_0_bsp.md) | 含編碼器＋按鍵的參考 SPI 顯示器 BSP |
| ESP32 3248S035R BSP | [esp32_3248s035r_bsp](esp32_3248s035r_bsp.md) | 類似的 SPI + ST7796 電路板，具電阻式觸控（XPT2046） |
| ESP32S3 4827S043C BSP | [esp32s3_4827s043c_bsp](esp32s3_4827s043c_bsp.md) | 類似的 ESP32-S3 電路板，具 RGB 並列顯示器與 FT5x06 觸控 |
| 出廠文件 | [docs/Factory](docs/Factory/) | 出廠應用程式架構與 OTA 開機載入程式 |
| 顯示驅動程式架構 | [docs/architecture/display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | SPI 與 RGB 面板驅動程式模式的比較 |

---

## a14：LVGL 9.6 適用的 `lv_conf.h`

`components/bsp/lv_conf.h` 已根據 LVGL 9.6.0 範本（`Configuration file for v9.6.0`）重新產生，且 sdkconfig 檔案設定為 `CONFIG_LV_CONF_SKIP=n`，因此這個檔案實際上會被使用（請參見 [Board_Support_Packages.md](Board_Support_Packages.md)）。專案原有的數值予以保留（`LV_MEM_SIZE` 48 KB、螢幕位置），`LV_USE_COLOR_FILTER` 為 0（未使用色彩濾鏡：壓按回饋改用較深的區域性樣式，請參見 [ui_components.md](ui_components.md)）。`LV_COLOR_DEPTH` 已不再於檔案中設定：LVGL 會採用 `CONFIG_LV_COLOR_DEPTH`，預設為 16。
