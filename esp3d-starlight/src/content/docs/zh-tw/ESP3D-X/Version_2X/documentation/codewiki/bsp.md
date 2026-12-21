---
title: "BSP — 開發板支援套件"
---

# BSP — 開發板支援套件

## 總覽

BSP（Board Support Package，開發板支援套件）是 Pibot CNC 手動控制器韌體的**硬體抽象層**。它在應用層（LVGL UI、CNC 畫面）與各支援開發板變體的實體硬體之間建立橋樑。每個開發板目標都有自己的 BSP 元件，實作單一且一致的初始化契約（`board_init()`），讓韌體其餘部分與開發板無關。

BSP 負責：
- 顯示控制器初始化與 LVGL 整合（flush 回呼、tick 計時器、色彩交換）
- 觸控螢幕控制器初始化與 LVGL 輸入裝置接線
- 實體控制：旋轉編碼器、按鍵、4 段開關、電位器
- 背光（PWM）控制
- 蜂鳴器驅動程式與音調序列器
- IO 擴展晶片（I²C 連接的 GPIO 擴展器）
- 多個週邊共用的通訊匯流排（I²C、軟體 SPI）
- USB OTG 序列主機端堆疊（虛擬 COM 埠轉接器）
- 類比感測器讀取（ADC）
- 硬體控制使用的自訂 LVGL 事件 ID
- 畫面快照擷取（於 LVGL flush 期間將像素傾印至檔案）
- 活動管理器整合（首次觸控／輸入時喚醒顯示器）

---

## 支援的開發板

| 開發板 | MCU | 顯示器 | 介面 | 觸控 IC | 其他輸入 |
|---|---|---|---|---|---|
| `dlc32_max_lcd` | ESP32 | ST7796 | SPI | FT6336U (I²C) | — |
| `esp32_2432s028r` | ESP32 | ILI9341 | SPI | XPT2046 (SW SPI) | — |
| `esp32_3248s035c` | ESP32 | ST7796 | SPI | GT911 (I²C) | — |
| `esp32_3248s035r` | ESP32 | ST7796 | SPI | XPT2046 (shared SPI) | — |
| `esp32s3_4827s043c` | ESP32-S3 | ILI9485 | RGB | GT911 (I²C) | — |
| `esp32s3_8048_touch_lcd_7` | ESP32-S3 | ST7262 | RGB | GT911 (I²C) | CH422G 擴展器（SD-CS） |
| `esp32s3_8048s043c` | ESP32-S3 | ST7262 | RGB | GT911 (I²C) | — |
| `esp32s3_8048s050c` | ESP32-S3 | ST7262 | RGB | GT911 (I²C) | — |
| `esp32s3_8048s070c` | ESP32-S3 | ST7262 | RGB | GT911 (I²C) | — |
| `esp32s3_bzm_tft35_gt911` | ESP32-S3 | ST7796 | SPI | GT911 (I²C) | — |
| `esp32s3_hmi43v3` | ESP32-S3 | RM68120 | Intel 8080 | GT911 (I²C) | — |
| `esp32s3_zx3d50ce02s_usrc_4832` | ESP32-S3 | ST7796 | Intel 8080 | FT5x06 (I²C) | — |
| `fysetc_wifi_pro` | ESP32-S3 | — | — | — | 無頭模式（僅 WiFi+SD） |
| `pibot_pendant_v1_0` | ESP32-S3 | ILI9341 | SPI | XPT2046 (SW SPI) | 編碼器、按鍵、開關、電位器、蜂鳴器 |

---

## 架構總覽

```mermaid
graph TD
    APP["應用層\n（LVGL UI / CNC 畫面）"]

    subgraph BSP["BSP - 開發板支援套件"]
        BI["board_init()"]
        LVGL_INT["LVGL 整合\n（flush_cb / tick / indev）"]
        CE["控制事件\n（自訂 LVGL 事件 ID）"]
        AM["活動管理器\n（顯示器喚醒）"]

        subgraph DISP["顯示驅動程式"]
            SPI_D["SPI: ILI9341 / ST7796"]
            I80_D["I80: RM68120 / ST7796-i80"]
            RGB_D["RGB: ILI9485 / ST7262 / EK9716"]
        end

        subgraph TOUCH["觸控控制器"]
            T1["GT911 (I²C)"]
            T2["FT5x06 / FT6336U (I²C)"]
            T3["XPT2046 (SPI)"]
        end

        subgraph PHY["實體輸入（pibot）"]
            ENC["旋轉編碼器（PCNT）"]
            BTN["按鍵（GPIO）"]
            SW["4 段開關"]
            POT["電位器（ADC）"]
        end

        subgraph BUS["匯流排"]
            I2C["I²C 匯流排"]
            SWSPI["軟體 SPI 匯流排"]
        end

        subgraph IO["IO 擴展器"]
            CH422G_C["CH422G (I²C)"]
            TCA9554_C["TCA9554 (I²C)"]
        end

        BUZZER["蜂鳴器 / 音調序列器"]
        USB_S["USB 序列主機端\n（CH9102 / PL2303 / STM32）"]
        SENSOR["類比感測器（ADC）"]
        SNAP["快照（像素傾印）"]
        BL["背光（PWM）"]
    end

    APP -- "get_lvgl_display()\nget_lvgl_lock()\nget_touch_indev()" --> BSP
    BI --> BL
    BI --> DISP
    BI --> TOUCH
    BI --> PHY
    BI --> LVGL_INT
    BI --> CE
    BI --> AM
    TOUCH --> BUS
    IO --> BUS
    LVGL_INT --> SNAP
```

---

## 初始化順序

Every `board_init()` follows this ordered sequence, with optional steps guarded by CMake feature flags:

```mermaid
sequenceDiagram
    participant APP as 應用程式
    participant BI as board_init()
    participant BL as 背光
    participant DISP as 顯示器驅動程式
    participant TOUCH as 觸控控制器
    participant PHY as 實體輸入
    participant LVGL as LVGL

    APP->>BI: board_init()
    BI->>BI: activity_manager_init()
    BI->>BL: backlight_configure() → set(0%)
    BI->>DISP: [spi/i80/rgb]_configure()
    BI->>TOUCH: bus_i2c_init() / bus_sw_spi_init()
    BI->>TOUCH: touch_xxx_configure()
    BI->>PHY: phy_encoder / phy_buttons / phy_switch / phy_potentiometer
    note over PHY: 僅限 pibot_pendant_v1_0
    BI->>LVGL: lv_init() + lv_display_create()
    BI->>LVGL: 註冊 flush_cb / 滴答計時器 / indev
    BI->>LVGL: control_events_init()
    BI->>BL: backlight_set(預設 %)
    BI-->>APP: ESP_OK
```

---

## 顯示介面架構

目前使用三種不同的顯示器匯流排類型，各自有不同的 LVGL flush 策略：

### SPI 顯示器（ESP32 開發板）

開發板：`dlc32_max_lcd`、`esp32_2432s028r`、`esp32_3248s035c`、`esp32_3248s035r`、`esp32s3_bzm_tft35_gt911`、`pibot_pendant_v1_0`

SPI 傳輸**透過 DMA 非同步進行**。`notify_lvgl_flush_ready` 註冊為面板 IO 的 `on_color_trans_done` 回呼，並在 SPI 中斷中觸發，以通知 LVGL 幀緩衝區已可使用。

```mermaid
sequenceDiagram
    participant LVGL
    participant flush_cb
    participant LCD_PANEL as esp_lcd 面板（SPI）

    LVGL->>flush_cb: lvgl_flush_cb(area, px_map)
    flush_cb-->>flush_cb: 選擇性快照擷取
    flush_cb-->>flush_cb: 選擇性 RGB565 位元組交換
    flush_cb->>LCD_PANEL: esp_lcd_panel_draw_bitmap()
    Note over LCD_PANEL: DMA 傳輸（非同步）
    LCD_PANEL-->>flush_cb: on_color_trans_done 中斷服務程式
    flush_cb->>LVGL: lv_display_flush_ready()
```

### Intel 8080（I80）顯示器（ESP32-S3）

Boards: `esp32s3_hmi43v3` (RM68120), `esp32s3_zx3d50ce02s_usrc_4832` (ST7796-i80)

Uses the ESP-IDF I80 parallel-bus driver. A dedicated `i80_flush_ready_cb` is registered instead of the SPI transfer-done callback. The flush completes synchronously before LVGL is notified. See [display_drivers_i80.md](display_drivers_i80.md) for the panel-specific API.

### RGB 並口顯示器（ESP32-S3）

Boards: `esp32s3_4827s043c`, `esp32s3_8048_touch_lcd_7`, `esp32s3_8048s043c`, `esp32s3_8048s050c`, `esp32s3_8048s070c`

RGB panels stream continuously from a shared frame buffer. Tearing is prevented by synchronising the LVGL flush with the panel's VSYNC signal using two binary semaphores:

```mermaid
sequenceDiagram
    participant LVGL
    participant flush_cb as lvgl_flush_cb
    participant VSYNC_ISR as disp_on_vsync_event (ISR)
    participant RGB as RGB 面板 DMA

    LVGL->>flush_cb: 繪製完成 → 呼叫 flush_cb
    flush_cb-->>flush_cb: 快照 / 位元組交換
    flush_cb->>flush_cb: xSemaphoreGive(sem_gui_ready)
    VSYNC_ISR->>VSYNC_ISR: 面板 VSYNC 脈衝觸發
    VSYNC_ISR->>VSYNC_ISR: xSemaphoreTake(sem_gui_ready)
    VSYNC_ISR->>flush_cb: xSemaphoreGive(sem_vsync_end)
    flush_cb->>flush_cb: xSemaphoreTake(sem_vsync_end) 解除阻塞
    flush_cb->>RGB: esp_lcd_panel_draw_bitmap()
    flush_cb->>LVGL: lv_display_flush_ready()
```

> **RGB + SD 卡衝突（`ESP3D_PATCH_FS_ACCESS_RELEASE`）：** 在 SPI 資料引腳與 RGB 像素時脈路徑重疊的開發板上，當 RGB 面板以全速運作時存取 SD 卡，會造成畫面異常或資料損毀。BSP 提供 `bsp_accessFs()` 與 `bsp_releaseFs()`，可在 SD 操作期間暫時降低像素時脈頻率（`DISPLAY_PATCH_FS_FREQ_HZ`）。請參閱 [display_drivers_rgb.md](display_drivers_rgb.md)。

---

## 觸控喚醒模式

所有觸控 `touch_read_cb` 實作都共用相同的活動管理器喚醒協定：**顯示器閒置後的第一次按壓事件會被靜默吞掉**——它會喚醒螢幕，但不會轉發給 LVGL，以避免喚醒時誤觸發 UI 動作。

```mermaid
stateDiagram-v2
    [*] --> Released
    Released --> FirstPress: touch_data.is_pressed\n（螢幕處於閒置）
    FirstPress --> WakeUpConsumed: activity_process_event() == false\n（原本為休眠）
    FirstPress --> NormalPress: activity_process_event() == true\n（已為作用中）
    WakeUpConsumed --> Released: 手指放開\n（事件不轉發給 LVGL）
    NormalPress --> Released: 手指放開\n（事件轉發給 LVGL）
    Released --> NormalPress: touch_data.is_pressed\n（螢幕已為作用中）
```

---

## 螢幕快照功能

When `ESP3D_SNAPSHOT_FEATURE` is enabled, `lvgl_flush_cb` intercepts the pixel buffer on each flush and writes it to a file in 120-byte chunks. The `snapshot_state_t` structure coordinates access between the LVGL task (writing) and any task that initiates a snapshot:

```c
typedef struct {
    FILE*             file;              // Open output file
    volatile bool     error;            // Write error flag
    uint32_t          expected_pixels;  // Full-frame pixel count
    volatile uint32_t captured_pixels;  // Pixels flushed so far
    SemaphoreHandle_t mutex;            // Guards concurrent flush access
    volatile bool     initialized;      // Snapshot system ready
    volatile bool     ongoing;          // Capture in progress
} snapshot_state_t;
```

當 `captured_pixels >= expected_pixels` 時，即視為快照已完成。

---

## 子模組文件

| 子模組 | 說明 | 檔案 |
|---|---|---|
| **開發板初始化** | 各開發板的 `board_init()`、LVGL 緩衝區配置、flush 策略 | [bsp_bsp_board_initialization.md](bsp_bsp_board_initialization.md) |
| **控制事件** | 開關與電位器的自訂 LVGL 事件碼註冊 | [bsp_bsp_control_events.md](bsp_bsp_control_events.md) |
| **SPI 顯示驅動程式** | ILI9341 與 ST7796 SPI 面板驅動程式 + PWM 背光控制器 | [bsp_display_drivers_spi.md](bsp_display_drivers_spi.md) |
| **Intel 8080 顯示驅動程式** | RM68120 與 ST7796-i80 並列匯流排面板驅動程式 | [bsp_display_drivers_i80.md](bsp_display_drivers_i80.md) |
| **RGB 顯示驅動程式** | ILI9485、ST7262、EK9716 RGB 並列面板設定 | [bsp_display_drivers_rgb.md](bsp_display_drivers_rgb.md) |
| **觸控控制器** | GT911、FT5x06、FT6336U、XPT2046 觸控 IC 驅動程式 | [bsp_touch_controllers.md](bsp_touch_controllers.md) |
| **IO 擴展器** | CH422G 與 TCA9554 I²C GPIO 擴展器 | [bsp_io_expanders.md](bsp_io_expanders.md) |
| **匯流排驅動程式** | 共用 I²C 匯流排與軟體（位元敲擊）SPI 匯流排驅動程式 | [bsp_bus_drivers.md](bsp_bus_drivers.md) |
| **實體輸入** | 旋轉編碼器（PCNT）、按鍵、4 段開關、電位器 | [bsp_physical_inputs.md](bsp_physical_inputs.md) |
| **USB 序列主機端** | USB OTG 主機端堆疊與 CH9102 / PL2303 / STM32 VCP 實作 | [bsp_usb_serial.md](bsp_usb_serial.md) |
| **蜂鳴器** | PWM 蜂鳴器驅動程式與 FreeRTOS 音調序列器任務 | [bsp_buzzer.md](bsp_buzzer.md) |
| **類比感測器** | 基於 ADC 的類比感測器驅動程式 | [bsp_sensor_analog.md](bsp_sensor_analog.md) |

---

## 與其他模組的關係

- **[UI 框架](ui_core.md)**（`ESP3DXUi` / `tft_ui_task`）：在 `board_init()` 完成後呼叫 `get_lvgl_display()`、`get_lvgl_lock()` 與 `get_touch_indev()`，在 Core 1 上驅動 LVGL 事件迴圈。
- **[核心平台](esp3d_core.md)**（`esp3d_lvgl.cpp`）：使用 `lv_timer_pause_all()` / `lv_timer_resume_all()`，並整合快照 deinit 鉤子。
- **[檔案系統](filesystem.md)**（`ESP3DFlash`、`ESP3DSd`）：在存在像素時脈／SPI 匯流排競爭的開發板上（RGB 顯示器 + SD 卡）呼叫 `bsp_accessFs()` / `bsp_releaseFs()`。
- **[聲音模組](buzzer.md)**（`main/modules/buzzer/esp3d_sound.h`）：應用層的 `ESP3DSound`（`esp3d_sound`）透過其音調後端，驅動 `hardware/common/drivers/buzzer/` 中的 BSP 蜂鳴器驅動程式。
- **[活動管理器](esp3d_core.md)**：由 `board_init()` 初始化，並在每次觸控或實體輸入事件時查詢，以管理螢幕的閒置／喚醒狀態。
