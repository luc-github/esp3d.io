---
title: "BSP 開發板初始化模組"
---

# BSP 開發板初始化模組

## 總覽

`bsp_bsp_board_initialization` 模組是 ESP32/ESP32-S3 pendant 韌體中第二類支援開發板的**專屬硬體初始化層**。此模組中的每個開發板變體都提供具體的 `board_init.c` 實作，以正確的順序啟動其特定的顯示控制器、觸控控制器、實體輸入與 LVGL 框架組合。

此模組是範圍較廣的 [`bsp`](bsp.md) 模組的子模組，並作為原始硬體驅動程式與基於 LVGL 的 UI 系統之間最低階的整合點。它負責管理 **LVGL tick 計時器**、**顯示器刷新管線**、**輸入裝置註冊**，以及供 RGB 面板開發板使用的**選擇性檔案系統存取 PCLK 修正**。

---

## 涵蓋的開發板

| 開發板 | SoC | 顯示器 | 匯流排 | 觸控 | 額外輸入 |
|---|---|---|---|---|---|
| `esp32s3_8048s070c` | ESP32-S3 | EK9716 | RGB 並行 | GT911 | — |
| `esp32s3_bzm_tft35_gt911` | ESP32-S3 | ST7796 | SPI | GT911 | — |
| `esp32s3_hmi43v3` | ESP32-S3 | RM68120 | Intel 8080（i80） | FT5x06 | TCA9554 IO 延伸器 |
| `esp32s3_zx3d50ce02s_usrc_4832` | ESP32-S3 | ST7796 | Intel 8080（i80） | FT5x06 | — |
| `fysetc_wifi_pro` | ESP32-S3 | — | — | — | 無頭（Headless）WiFi+SD |
| `pibot_pendant_v1_0` | ESP32 | ILI9341 | SPI | FT6336U | 按鈕、編碼器、四位置開關、電位器、蜂鳴器 |

---

## 架構

### 模組在 BSP 階層中的位置

```mermaid
graph TD
    HAL["硬體抽象層"]
    BSP["bsp（父模組）"]
    THIS["bsp_bsp_board_initialization\n（本模組）"]
    CTRL["bsp_bsp_control_events"]
    DISP_SPI["bsp_display_drivers_spi"]
    DISP_I80["bsp_display_drivers_i80"]
    DISP_RGB["bsp_display_drivers_rgb"]
    TOUCH["bsp_touch_controllers"]
    IO_EXP["bsp_io_expanders"]
    BUS["bsp_bus_drivers"]
    PHY["bsp_physical_inputs"]
    BUZZ["bsp_buzzer"]

    HAL --> BSP
    BSP --> THIS
    BSP --> CTRL
    BSP --> DISP_SPI
    BSP --> DISP_I80
    BSP --> DISP_RGB
    BSP --> TOUCH
    BSP --> IO_EXP
    BSP --> BUS
    BSP --> PHY
    BSP --> BUZZ

    THIS --> CTRL
    THIS --> DISP_SPI
    THIS --> DISP_I80
    THIS --> DISP_RGB
    THIS --> TOUCH
    THIS --> IO_EXP
    THIS --> BUS
    THIS --> PHY
    THIS --> BUZZ
```

### 在韌體中的整合位置

```mermaid
graph LR
    MAIN["main.cpp\napp_main()"]
    CORE["核心平台\nESP3DX::begin()"]
    BOARD["board_init()\n（此模組）"]
    LVGL["LVGL 框架\ntft_ui_task - 核心 1"]
    UI["UI 框架\nUIManager / 畫面"]
    HW["硬體驅動程式\ndisplay / touch / inputs"]

    MAIN --> CORE
    CORE --> BOARD
    BOARD --> HW
    BOARD --> LVGL
    LVGL --> UI

    style BOARD fill:#f0ad4e,color:#000
```

`board_init()` 在系統啟動順序中很早就會被呼叫。它必須在 `tft_ui_task` 開始於 Core 1 上執行 LVGL 之前完成。此後的所有 LVGL 呼叫都必須由 `get_lvgl_lock()` 傳回的 `lvgl_api_lock` 互斥鎖保護。

---

## 各開發板的元件關係

```mermaid
graph TD
    subgraph rgb ["esp32s3_8048s070c - RGB 面板"]
        B1_INIT["board_init()"]
        B1_EK["disp_ek9716_configure()"]
        B1_I2C["bus_i2c_init()"]
        B1_GT["touch_gt911_configure()"]
        B1_LVGL["init_lvgl()"]
        B1_VSYNC["disp_on_vsync_event() - VSYNC ISR"]
        B1_FLUSH["lvgl_flush_cb()"]
        B1_FS["bsp_accessFs() / bsp_releaseFs()"]

        B1_INIT --> B1_EK
        B1_INIT --> B1_I2C --> B1_GT
        B1_INIT --> B1_LVGL --> B1_FLUSH
        B1_VSYNC -.->|VSYNC 號誌| B1_FLUSH
        B1_FS -.->|節流 PCLK| B1_EK
    end

    subgraph spi_bzm ["esp32s3_bzm_tft35_gt911 - SPI 面板"]
        B2_INIT["board_init()"]
        B2_ST["st7796_spi_configure()"]
        B2_GT2["touch_gt911_configure()"]
        B2_LVGL2["init_lvgl()"]
        B2_CB["notify_lvgl_flush_ready() - DMA ISR"]
        B2_FLUSH2["lvgl_flush_cb()"]

        B2_INIT --> B2_ST
        B2_INIT --> B2_GT2
        B2_INIT --> B2_LVGL2 --> B2_FLUSH2
        B2_CB -.->|DMA 完成| B2_LVGL2
    end

    subgraph i80_hmi ["esp32s3_hmi43v3 - i80 面板 + IO 延伸器"]
        B3_INIT["board_init()"]
        B3_I2C["bus_i2c_init()"]
        B3_TCA["io_tca9554_configure()"]
        B3_RM["disp_rm68120_configure()"]
        B3_FT["touch_ft5x06_configure()"]
        B3_LVGL3["init_lvgl()"]
        B3_CB3["i80_flush_ready_cb() - i80 ISR"]
        B3_FLUSH3["lvgl_flush_cb()"]

        B3_INIT --> B3_I2C --> B3_TCA --> B3_RM
        B3_INIT --> B3_FT
        B3_INIT --> B3_LVGL3 --> B3_FLUSH3
        B3_CB3 -.->|傳輸完成| B3_LVGL3
    end

    subgraph pibot ["pibot_pendant_v1_0 - SPI + 完整實體輸入"]
        P_INIT["board_init()"]
        P_ILI["ili9341_spi_configure()"]
        P_FT6["touch_ft6336u_configure()"]
        P_BTN["phy_buttons_configure()"]
        P_ENC["phy_encoder_configure()"]
        P_SW["phy_switch_configure()"]
        P_POT["phy_potentiometer_configure()"]
        P_BUZ["buzzer_configure()"]
        P_LVGL["init_lvgl()"]
        P_DONE["notify_lvgl_flush_ready() - DMA ISR"]

        P_INIT --> P_ILI
        P_INIT --> P_FT6
        P_INIT --> P_BTN
        P_INIT --> P_ENC
        P_INIT --> P_SW
        P_INIT --> P_POT
        P_INIT --> P_BUZ
        P_INIT --> P_LVGL
        P_DONE -.->|DMA 完成| P_LVGL
    end
```

---

## 初始化流程

### `board_init()` — 共同順序

```mermaid
flowchart TD
    START(["呼叫 board_init()"])
    ACT["activity_manager_init()"]
    BL_OFF["backlight_set(0)\n若 ESP3D_BRIGHTNESS_CONTROL_FEATURE"]
    IO_EXP["init_io_expander()\n僅 hmi43v3"]
    DISP["顯示驅動設定\n依板子而定"]
    TOUCH_INIT["init_touch_controller()\n若 ESP3D_TOUCH_FEATURE"]
    PHYS["實體輸入初始化\n僅 pibot：按鈕 / 編碼器 / 開關 / 電位器 / 蜂鳴器"]
    LVGL_INIT["init_lvgl()"]
    BL_ON["backlight_set(DEFAULT_LEVEL)\n若 ESP3D_BRIGHTNESS_CONTROL_FEATURE"]
    CTRL["control_events_init()"]
    DONE(["board_init() → ESP_OK"])

    START --> ACT --> BL_OFF --> IO_EXP --> DISP --> TOUCH_INIT --> PHYS --> LVGL_INIT --> BL_ON --> CTRL --> DONE

    style START fill:#27ae60,color:#fff
    style DONE fill:#27ae60,color:#fff
    style IO_EXP fill:#e8d5a3,color:#000
    style BL_OFF fill:#e8d5a3,color:#000
    style BL_ON fill:#e8d5a3,color:#000
    style PHYS fill:#e8d5a3,color:#000
```

> 背景為淺褐色的步驟取決於編譯期功能旗標（`ESP3D_BRIGHTNESS_CONTROL_FEATURE`、`ESP3D_TOUCH_FEATURE`、`ESP3D_HARDWARE_BUTTONS_FEATURE` 等）。`fysetc_wifi_pro` 會跳過所有顯示與輸入步驟——其 `board_init()` 會記錄無頭狀態並立即返回。

### `init_lvgl()` — 內部順序

```mermaid
flowchart TD
    START2(["呼叫 init_lvgl()"])
    LVINIT["lv_init()"]
    GET_HANDLE["取得面板/IO 控制代碼\n來自顯示器驅動程式（開發板專屬的 getter）"]
    CREATE_DISP["lv_display_create(WIDTH, HEIGHT)"]
    ALLOC["heap_caps_malloc(draw_buf_size)\nRGB 使用 SPIRAM - SPI 與 i80 使用 DMA"]
    SET_BUF["lv_display_set_buffers(buf1, buf2, size)\nLV_DISPLAY_RENDER_MODE_PARTIAL"]
    SET_FMT["lv_display_set_color_format(LV_COLOR_FORMAT_RGB565)"]
    SET_FLUSH["lv_display_set_flush_cb(lvgl_flush_cb)"]
    TICK_TIMER["esp_timer_create() + esp_timer_start_periodic()\n每 LVGL_TICK_PERIOD_MS 呼叫 increase_lvgl_tick"]
    REG_CB["註冊驅動程式完成回呼\nnotify_lvgl_flush_ready / i80_flush_ready_cb /\ndisp_on_vsync_event（開發板專屬）"]
    TOUCH_INDEV["lv_indev_create(LV_INDEV_TYPE_POINTER)\ntouch_read_cb - 若有 ESP3D_TOUCH_FEATURE"]
    EXTRA_INDEV["註冊額外輸入裝置\n按鈕 / 編碼器 / 開關 / 電位器\n僅限 pibot_pendant_v1_0"]
    DONE2(["init_lvgl() → ESP_OK"])

    START2 --> LVINIT --> GET_HANDLE --> CREATE_DISP --> ALLOC --> SET_BUF --> SET_FMT --> SET_FLUSH --> TICK_TIMER --> REG_CB --> TOUCH_INDEV --> EXTRA_INDEV --> DONE2

    style START2 fill:#2980b9,color:#fff
    style DONE2 fill:#2980b9,color:#fff
    style EXTRA_INDEV fill:#e8d5a3,color:#000
```

---

## 依匯流排類型劃分的顯示更新管線

Each bus type uses a different mechanism to signal LVGL that the frame data has been consumed by the hardware.

### SPI — ILI9341（pibot）與 ST7796-SPI（bzm_tft35）

```mermaid
sequenceDiagram
    participant LVGL as LVGL (核心 1)
    participant FLUSH as lvgl_flush_cb()
    participant DRV as SPI DMA
    participant ISR as notify_lvgl_flush_ready() [ISR]

    LVGL->>FLUSH: 繪製完成 → 呼叫 flush_cb
    FLUSH->>FLUSH: 擷取像素快照 [若為 ESP3D_SNAPSHOT_FEATURE]
    FLUSH->>FLUSH: lv_draw_sw_rgb565_swap() [若為 DISPLAY_SWAP_COLOR_FLAG]
    FLUSH->>DRV: esp_lcd_panel_draw_bitmap() - 非同步 DMA
    Note over DRV,ISR: DMA 傳輸在背景執行
    DRV-->>ISR: on_color_trans_done 觸發
    ISR->>LVGL: lv_display_flush_ready()
    LVGL->>LVGL: 排程下一次繪製
```

### Intel 8080 / i80 — RM68120（hmi43v3）與 ST7796-i80（zx3d50）

```mermaid
sequenceDiagram
    participant LVGL as LVGL（Core 1）
    participant FLUSH as lvgl_flush_cb()
    participant DRV as i80 匯流排
    participant ISR as i80_flush_ready_cb() [ISR]

    LVGL->>FLUSH: 渲染完成 → 呼叫 flush_cb
    FLUSH->>FLUSH: 擷取像素快照 [若有 ESP3D_SNAPSHOT_FEATURE]
    FLUSH->>FLUSH: lv_draw_sw_rgb565_swap() [若有 DISPLAY_SWAP_COLOR_FLAG]
    FLUSH->>DRV: esp_lcd_panel_draw_bitmap()
    DRV-->>ISR: 傳輸完成 - 於設定時註冊
    ISR->>LVGL: lv_display_flush_ready()
    LVGL->>LVGL: 排程下一次渲染
```

### RGB 並行 — EK9716（8048s070c）— 以 VSYNC 消除畫面撕裂

```mermaid
sequenceDiagram
    participant LVGL as LVGL（核心 1）
    participant FLUSH as lvgl_flush_cb()
    participant DRV as RGB 面板
    participant VSYNC as disp_on_vsync_event() [VSYNC ISR]

    Note over LVGL,VSYNC: 兩個二元號誌：sem_gui_ready 與 sem_vsync_end

    LVGL->>FLUSH: 繪製完成 → 呼叫 flush_cb
    FLUSH->>FLUSH: 擷取像素快照 [若為 ESP3D_SNAPSHOT_FEATURE]
    FLUSH->>FLUSH: lv_draw_sw_rgb565_swap() [若為 DISPLAY_SWAP_COLOR_FLAG]
    FLUSH->>FLUSH: xSemaphoreGive(sem_gui_ready)
    FLUSH->>FLUSH: xSemaphoreTake(sem_vsync_end, portMAX_DELAY)－阻塞
    Note over DRV,VSYNC: 硬體 VSYNC 中斷觸發
    DRV-->>VSYNC: on_vsync 回呼
    VSYNC->>VSYNC: xSemaphoreTakeFromISR(sem_gui_ready)
    VSYNC->>VSYNC: xSemaphoreGiveFromISR(sem_vsync_end)
    FLUSH->>DRV: esp_lcd_panel_draw_bitmap()
    FLUSH->>LVGL: lv_display_flush_ready()
    LVGL->>LVGL: 排程下一次繪製
```

> **為什麼需要 VSYNC 同步？** RGB 面板會持續從 PSRAM 中共用的訊框緩衝區掃描輸出。若無此同步，寫入新的像素資料會與進行中的掃描輸出產生競態，並造成可見的撕裂現象。兩個號誌確保像素資料只在垂直消隱期間寫入。完整的 RGB 驅動程式模型請見 [`docs/architecture/display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)。

---

## 觸控輸入與喚醒處理

所有具觸控功能的開發板都在 `touch_read_cb()` 中實作相同的**喚醒消費模式**。在閒置逾時後的第一個觸控事件會喚醒顯示器，但不會**轉發給 UI**，以避免誤觸發。

```mermaid
flowchart TD
    READ["讀取觸控驅動程式\nGT911 / FT5x06 / FT6336U"]
    PRESSED{已按下？}

    FIRST{第一次按下？\n非 last_pressed_state}
    WAKE_CHK["activity_process_event()\n傳回 false = 系統處於睡眠"]
    CONSUME["touch_consumed_for_wakeup = true\n回報：STATE_RELEASED"]
    NORM_PRESS["touch_consumed_for_wakeup = false\n回報：在 x,y 處 STATE_PRESSED"]

    STILL_HELD{仍持續按住\n且未被消費？}
    HOLD_PRESS["回報：STATE_PRESSED"]
    HOLD_REL["回報：STATE_RELEASED"]

    WAS_PRESS{先前是否\n已按下？}
    IGNORE_REL["清除已消費旗標\n忽略放開事件（喚醒週期）"]
    NORM_REL["activity_process_event()\n回報：STATE_RELEASED"]
    IDLE["回報：STATE_RELEASED"]

    READ --> PRESSED
    PRESSED -->|是| FIRST
    PRESSED -->|否| WAS_PRESS

    FIRST -->|是 - 狀態轉換| WAKE_CHK
    WAKE_CHK -->|先前為睡眠| CONSUME
    WAKE_CHK -->|先前為活躍| NORM_PRESS

    FIRST -->|否 - 仍按住| STILL_HELD
    STILL_HELD -->|未消費| HOLD_PRESS
    STILL_HELD -->|已消費| HOLD_REL

    WAS_PRESS -->|是 - 放開轉換| IGNORE_REL
    IGNORE_REL -->|已消費| IGNORE_REL
    IGNORE_REL -->|一般情況| NORM_REL
    WAS_PRESS -->|否| IDLE
```

`activity_process_event()` 函式由 `activity_manager` 元件提供。`control_event_t` 結構與事件註冊請參見 [`bsp_bsp_control_events.md`](bsp_bsp_control_events.md)。

---

## 實體輸入回呼（僅限 PiBot Pendant v1.0）

`pibot_pendant_v1_0` 主機板是輸入裝置最豐富的版本。除了觸控之外，它還註冊了五個 LVGL 輸入裝置，全部都會將自訂事件派傳至作用中的 LVGL 畫面。

### 輸入裝置對應

```mermaid
graph LR
    subgraph indevs ["LVGL 輸入裝置 - pibot_pendant_v1_0"]
        TD["touch_indev\nLV_INDEV_TYPE_POINTER\ntimer：10 ms 輪詢"]
        BD["button_indev\nLV_INDEV_TYPE_BUTTON\n3 個實體按鈕"]
        ED["encoder_indev\nLV_INDEV_TYPE_ENCODER\n基於 PCNT"]
        SD["switch_indev\nLV_INDEV_TYPE_BUTTON\n4 段式旋轉開關"]
        PD["potentiometer_indev\nLV_INDEV_TYPE_POINTER\nADC 12 位元"]
    end

    FT6["FT6336U 驅動程式"] --> TD
    PHY_BTN["phy_buttons 驅動程式"] --> BD
    PHY_ENC["phy_encoder / PCNT"] --> ED
    PHY_SW["phy_switch 驅動程式"] --> SD
    PHY_POT["phy_potentiometer / ADC"] --> PD

    TD & BD & ED & SD & PD -->|作用中畫面上的自訂事件| SCR["lv_screen_active()"]
```

Button and switch events carry a `control_event_t` payload with `family_id` (BUTTONS / ENCODER / SWITCH / POTENTIOMETER), `btn_id`, and `steps`. Encoder events are dispatched as `LV_EVENT_KEY` with `LV_KEY_LEFT` / `LV_KEY_RIGHT`. Potentiometer events use `LV_EVENT_POTENTIOMETER_CHANGED` with `steps` = mapped value 0–100.

### 編碼器自適應速度邏輯

The encoder callback implements multi-tier rate limiting to prevent LVGL event flooding while remaining responsive to fast rotation:

```mermaid
flowchart TD
    ENC_READ["phy_encoder_read(&clicks)"]
    NO_CHG{"clicks == 0?"}
    SKIP["data->state = RELEASED - 返回"]
    WAKE2{"activity_process_event() 回傳 false？"}
    CONSUME2["消耗事件以喚醒 - 返回"]
    INTERVAL["time_since_last = now − last_output_time"]
    SPEED{"time_since_last 閾值"}
    S1["≥ SLOW_MS\nmin_interval = 80 ms"]
    S2["≥ NORMAL_MS\nmin_interval = 40 ms"]
    S3["≥ FAST_MS\nmin_interval = 20 ms"]
    S4["非常快\nmin_interval = 10 ms"]
    GATE{"time_since_last ≥ min_interval?"}
    EMIT["每次點擊發送 LV_EVENT_KEY\n每次呼叫最多 5 個事件\nstep = ±1，key = LEFT 或 RIGHT"]

    ENC_READ --> NO_CHG
    NO_CHG -->|是| SKIP
    NO_CHG -->|否| WAKE2
    WAKE2 -->|休眠| CONSUME2
    WAKE2 -->|活躍| INTERVAL --> SPEED
    SPEED --> S1 & S2 & S3 & S4 --> GATE
    GATE -->|太快| SKIP
    GATE -->|就緒| EMIT
```

### 電位計自適應閾值邏輯

電位計回呼使用自適應閾值來區分使用者的實際移動與 ADC 雜訊，特別是在一段時間沒有活動之後：

```mermaid
flowchart TD
    POT_READ["phy_potentiometer_read(&adc)\nmapped = adc × 100 / 4095"]
    DELTA["delta = mapped − last_mapped_value"]
    INACT{距上次實際活動\n超過 INACTIVITY_THRESHOLD?}
    TH_WAKE["threshold = POT_WAKE_THRESHOLD_MAPPED\n高值 - 閒置後過濾雜訊"]
    DIR_CHG2{方向\n是否改變?}
    TH_DIR["threshold = 1\n方向反轉時超靈敏"]
    DESCEND{delta < 0?}
    TH_DESC["threshold = 2\n下降時更靈敏"]
    TH_NORM["threshold = 3\n上升時為一般值"]
    GATE2{"abs(delta) ≥ threshold?"}
    EMIT2["更新 last_activity_time\nactivity_process_event()\n發送 LV_EVENT_POTENTIOMETER_CHANGED\nsteps = mapped_value (0-100)"]
    IDLE2["data->state = RELEASED"]

    POT_READ --> DELTA --> INACT
    INACT -->|是| TH_WAKE
    INACT -->|否| DIR_CHG2
    DIR_CHG2 -->|是| TH_DIR
    DIR_CHG2 -->|否| DESCEND
    DESCEND -->|是| TH_DESC
    DESCEND -->|否| TH_NORM
    TH_WAKE & TH_DIR & TH_DESC & TH_NORM --> GATE2
    GATE2 -->|是| EMIT2
    GATE2 -->|否| IDLE2
```

---

## 檔案系統存取的 PCLK 修補（RGB 開發板）

On boards using an RGB parallel panel (`esp32s3_8048s070c` and similar), the display pixel clock and the SPI/SDIO bus for SD card access compete for the ESP32-S3 PSRAM bus. Concurrent access causes bandwidth contention and potential data corruption.

The `bsp_accessFs()` / `bsp_releaseFs()` pair (compiled in when `ESP3D_PATCH_FS_ACCESS_RELEASE` is defined) temporarily reduces the display pixel clock before any filesystem access and restores it afterward:

```mermaid
sequenceDiagram
    participant APP as ESP3DFlash / ESP3DSd
    participant BSP as board_init.c
    participant PANEL as RGB 面板驅動程式

    APP->>BSP: bsp_accessFs()
    BSP->>PANEL: esp_lcd_rgb_panel_set_pclk(DISPLAY_PATCH_FS_FREQ_HZ)
    BSP->>BSP: vTaskDelay(DISPLAY_PATCH_FS_DELAY_MS)
    Note over APP: SD 或 Flash 讀寫
    APP->>BSP: bsp_releaseFs()
    BSP->>PANEL: esp_lcd_rgb_panel_set_pclk(DISPLAY_PCLK_FREQ_HZ)
    BSP->>BSP: vTaskDelay(DISPLAY_PATCH_FS_DELAY_MS)
```

每次變更 PCLK 後的延遲可讓 RGB 面板穩定下來。這兩個函式都會防範 `disp_panel` 控制代碼為 NULL 的情況，若顯示器尚未初始化則立即回傳 `ESP_OK`。

PSRAM 匯流排爭用的完整分析請參見 [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)（§ 序列 CNC + WiFi 遠端 — 碎片化手冊）。

---

## Snapshot 功能整合

所有具備顯示能力的主機板，在啟用 `ESP3D_SNAPSHOT_FEATURE` 時，都會有條件地在 `lvgl_flush_cb()` 內納入像素擷取邏輯。擷取期間，flush 回呼會：

1. 檢查 `g_snapshot.ongoing`（由 snapshot 觸發器設定）。
2. 以**非阻塞**方式嘗試取得 `g_snapshot.mutex`（`xSemaphoreTake(..., 0)`）。
3. 將像素資料從 `px_map` 以**120 位元組區塊**寫入 `g_snapshot.file` — 此大小經過調整，可配合 ESP32 受限的堆疊與已碎片的堆積。
4. 累加 `g_snapshot.captured_pixels`；當 `captured_pixels >= expected_pixels` 時清除 `g_snapshot.ongoing`。
5. 釋放互斥鎖，然後繼續進行正常的顯示 flush 流程。

這段邏輯**在 Core 1 上的 LVGL flush 回呼內**執行，且不得在互斥鎖上阻塞。若互斥鎖被其他任務持有（例如 snapshot 關閉流程），flush 只會跳過該影格的寫入。`g_snapshot` 結構請參見 [`display_core`](ui_core.md) 模組中的 `esp3d_snapshot.h`。

---

## 公開 API

每塊主機板的 `board_init.c` 都會透過 `board_init.h` 匯出下列符號：

| 函式 | 回傳 | 說明 |
|---|---|---|
| `board_init()` | `esp_err_t` | 完整的硬體 + LVGL 初始化。必須在 `tft_ui_task` 啟動前完成。 |
| `board_get_name()` | `const char *` | 來自 `BOARD_NAME_STR` 的可讀主機板名稱。 |
| `board_get_version()` | `const char *` | 來自 `BOARD_VERSION_STR` 的主機板版本字串。 |
| `get_lvgl_display()` | `lv_display_t *` | LVGL 顯示器控制代碼。顯示功能停用時回傳 `NULL`。 |
| `get_lvgl_lock()` | `_lock_t *` | LVGL API 互斥鎖。任何非 Core 1 的 LVGL API 呼叫端都必須持有它。 |
| `get_touch_indev()` | `lv_indev_t *` | 觸控輸入裝置（`ESP3D_TOUCH_FEATURE`）。 |
| `get_button_indev()` | `lv_indev_t *` | 按鈕輸入裝置 — 僅限 pibot（`ESP3D_HARDWARE_BUTTONS_FEATURE`）。 |
| `get_encoder_indev()` | `lv_indev_t *` | 編碼器輸入裝置 — 僅限 pibot（`ESP3D_HARDWARE_ENCODER_FEATURE`）。 |
| `get_switch_indev()` | `lv_indev_t *` | 4 段式開關裝置 — 僅限 pibot（`ESP3D_HARDWARE_SWITCH_FEATURE`）。 |
| `get_potentiometer_indev()` | `lv_indev_t *` | 電位計裝置 — 僅限 pibot（`ESP3D_HARDWARE_POTENTIOMETER_FEATURE`）。 |
| `bsp_accessFs()` | `esp_err_t` | 在存取檔案系統前降低顯示器 PCLK — RGB 主機板（`ESP3D_PATCH_FS_ACCESS_RELEASE`）。 |
| `bsp_releaseFs()` | `esp_err_t` | 在存取檔案系統後恢復顯示器 PCLK — RGB 主機板（`ESP3D_PATCH_FS_ACCESS_RELEASE`）。 |

---

## 功能旗標參考

| 旗標 | 對 board_init 的影響 |
|---|---|
| `ESP3D_DISPLAY_FEATURE` | 控制整個顯示 + LVGL 初始化路徑。 |
| `ESP3D_BRIGHTNESS_CONTROL_FEATURE` | 啟用背光設定與最初的黑屏／恢復呼叫。 |
| `ESP3D_TOUCH_FEATURE` | 啟用觸控驅動程式初始化與 `touch_indev` 的 LVGL 註冊。 |
| `ESP3D_HARDWARE_BUTTONS_FEATURE` | 啟用 3 按鈕 GPIO 驅動程式與 `button_indev`。 |
| `ESP3D_HARDWARE_ENCODER_FEATURE` | 啟用基於 PCNT 的旋轉編碼器與 `encoder_indev`。 |
| `ESP3D_HARDWARE_SWITCH_FEATURE` | 啟用 4 段式開關驅動程式與 `switch_indev`。 |
| `ESP3D_HARDWARE_POTENTIOMETER_FEATURE` | 啟用 ADC 電位計驅動程式與 `potentiometer_indev`。 |
| `ESP3D_BUZZER_FEATURE` | 啟用蜂鳴器 PWM 驅動程式初始化。 |
| `ESP3D_SNAPSHOT_FEATURE` | 編入 `lvgl_flush_cb()` 內的像素擷取路徑。 |
| `ESP3D_PATCH_FS_ACCESS_RELEASE` | 編入 `bsp_accessFs()` / `bsp_releaseFs()` 的 PCLK 節流。 |
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG` | 在 `lvgl_buf1` 之外配置第二個繪圖緩衝區（`lvgl_buf2`）。 |
| `DISPLAY_SWAP_COLOR_FLAG` | 在 flush 回呼中傳送像素前呼叫 `lv_draw_sw_rgb565_swap()`。 |

---

## 記憶體配置策略

繪圖緩衝區的配置嚴格遵守 ESP32 的記憶體限制。capability 旗標必須符合顯示器 DMA 引擎的要求：

| 匯流排類型 | 主機板 | 配置 Cap | 理由 |
|---|---|---|---|
| RGB 並列 | 8048s070c | `MALLOC_CAP_SPIRAM` | 緩衝區對內部 RAM 而言過大；RGB 引擎直接從 PSRAM 讀取 |
| SPI | bzm_tft35、pibot | `MALLOC_CAP_DMA` | SPI DMA 引擎需要具 DMA 能力的內部 SRAM |
| Intel 8080（i80） | hmi43v3、zx3d50 | `MALLOC_CAP_DMA` | i80 DMA 引擎需要具 DMA 能力的內部 SRAM |

配置失敗時，`board_init()` 會立即回傳 `ESP_ERR_NO_MEM`。沒有任何備援機制 — 顯示緩衝區配置失敗被視為無法復原。若啟用了雙緩衝模式且第二次配置失敗，則在返回前會先釋放第一個緩衝區。

堆積碎片分析與緩衝區大小調整指引請參見 [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)。

---

## LVGL 執行緒限制

> ⚠️ **重要：** LVGL 是單執行緒的，並且只在 `tft_ui_task` 內的 **Core 1** 上執行。請參見 [`docs/architecture/screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)。

下列規則適用於本模組註冊的所有回呼：

- **`touch_read_cb`、`button_read_cb`、`encoder_read_cb`、`switch_read_cb`、`potentiometer_read_cb`** — 由 Core 1 上的 LVGL 任務呼叫。它們不得阻塞。重量級運算或 I2C/SPI 交易必須卸載至其他處執行。
- **`increase_lvgl_tick`** — 由高優先順序的 ESP 計時器任務呼叫。它只呼叫 `lv_tick_inc()`，該函式已文件化為 ISR 安全。
- **`notify_lvgl_flush_ready`**（SPI DMA ISR）、**`i80_flush_ready_cb`**（i80 ISR）、**`disp_on_vsync_event`**（VSYNC ISR）— 在 ISR 內容中呼叫。它們只能呼叫 ISR 安全的函式：`lv_display_flush_ready()` 或 FreeRTOS 的 `FromISR` 版本。切勿在這些回呼中呼叫標準的 LVGL API。
- 任何**非 Core 1** 但需要呼叫 LVGL API 的任務（例如觸發畫面更新），都必須先取得 `get_lvgl_lock()` 回傳的互斥鎖，並在其後立即釋放。

---

## 相關模組與文件

| 參照 | 說明 |
|---|---|
| [`bsp.md`](bsp.md) | 上層 BSP 模組 — 第一階主機板（esp32_2432s028r、esp32_3248s035*、esp32s3_4827s043c、esp32s3_8048s043/050/touch_lcd_7） |
| [`bsp_bsp_control_events.md`](bsp_bsp_control_events.md) | `control_event_t` 定義與 `control_events_init()` — 自訂 LVGL 事件類型 |
| [`bsp_display_drivers_spi.md`](bsp_display_drivers_spi.md) | ILI9341 與 ST7796 SPI 面板驅動程式 |
| [`bsp_display_drivers_i80.md`](bsp_display_drivers_i80.md) | RM68120 與 ST7796-i80 並列匯流排驅動程式 |
| [`bsp_display_drivers_rgb.md`](bsp_display_drivers_rgb.md) | EK9716 RGB 並列面板驅動程式 |
| [`bsp_touch_controllers.md`](bsp_touch_controllers.md) | GT911、FT5x06、FT6336U 觸控驅動程式 |
| [`bsp_physical_inputs.md`](bsp_physical_inputs.md) | phy_buttons、phy_encoder、phy_switch、phy_potentiometer 驅動程式 |
| [`bsp_bus_drivers.md`](bsp_bus_drivers.md) | I2C 與軟體 SPI 匯流排初始化 |
| [`bsp_io_expanders.md`](bsp_io_expanders.md) | TCA9554 與 CH422G IO 擴充器驅動程式 |
| [`bsp_buzzer.md`](bsp_buzzer.md) | 蜂鳴器 PWM 驅動程式 |
| [`display_core.md`](ui_core.md) | `esp3d_snapshot.h`、LVGL UI 任務（`tft_ui_task`）、UIManager |
| [`docs/architecture/display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | SPI 與 RGB 驅動程式架構、旋轉計算、PCLK 語義 |
| [`docs/architecture/screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | LVGL Core 1 執行緒模型、畫面生命週期 |
| [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | 堆積碎片、PSRAM 匯流排爭用、緩衝區大小調整手冊 |
