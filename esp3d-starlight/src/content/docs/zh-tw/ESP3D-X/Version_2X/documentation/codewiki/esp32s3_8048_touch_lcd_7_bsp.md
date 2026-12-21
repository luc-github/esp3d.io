---
title: "ESP32S3 8048 Touch LCD 7 — 開發板支援套件（BSP）"
---

# ESP32S3 8048 Touch LCD 7 — 開發板支援套件（BSP）

`esp32s3_8048_touch_lcd_7_bsp` 模組是 **ESP32-S3 8048 Touch LCD 7"** 開發板的硬體抽象層 —— 這是一块 7 吋 800 × 480 電容式觸控顯示板，由相容 ST7262 的控制器透過 16 位元 RGB 並列介面驅動。它會初始化手持控制器韌體所需的所有硬體週邊、將 LVGL 接上 RGB 面板與 GT911 觸控控制器、管理提供 SD 卡晶片選擇訊號的 CH422G I²C IO 擴展器、實作用於安全檔案系統存取的像素時脈降速補丁，並註冊供 UI 層使用的板級自訂 LVGL 控制事件。

此開發板與 4.3 吋及 5 吋的兄弟板不同之處，在於它採用 **7 吋顯示面板**、**用於 SD 卡 CS 路由的 CH422G IO 擴展器**（沒有可用的直接 GPIO），以及同時承載觸控與擴展器流量的 I²C 共用匯流排。上層開發板模組的文件請見 [esp32s3_8048_touch_lcd_7](esp32s3_8048_touch_lcd_7.md)。

---

## 目錄

1. [模組總覽](#1-模組總覽)
2. [硬體規格](#2-硬體規格)
3. [架構](#3-架構)
4. [元件解析](#4-元件解析)
   - [board_init.c](#41-board_initc)
   - [control_event.h](#42-control_eventh)
   - [control_types.c](#43-control_typesc)
   - [設定標頭檔](#44-設定標頭檔)
5. [初始化流程](#5-初始化流程)
6. [顯示子系統](#6-顯示子系統)
   - [RGB 並列管線](#61-rgb-平行管線)
   - [VSYNC 同步](#62-vsync-同步)
   - [LVGL 繪製緩衝區](#63-lvgl-繪圖緩衝區)
   - [快照支援](#64-快照支援)
7. [觸控子系統](#7-觸控子系統)
   - [GT911 設定](#71-gt911-設定)
   - [觸控回呼與活動管理器](#72-觸控回呼與-activity-manager)
8. [SD 卡與 IO 擴展器整合](#8-sd-卡與-io-expander-整合)
9. [檔案系統存取的像素時脈補丁](#9-檔案系統存取的像素時脈補丁)
10. [自訂控制事件](#10-自訂控制事件)
11. [公開 API](#11-公開-api)
12. [編譯期功能旗標](#12-編譯期功能旗標)
13. [兄弟模組與參考資料](#13-同層模組與參考資料)

---

## 1. 模組總覽

| 項目 | 數值 |
|------|-------|
| **開發板名稱** | `ESP32S3-8048-TOUCH-LCD-7` |
| **MCU** | ESP32-S3 |
| **顯示器** | ST7262、16 位元 RGB565 並列、800 × 480 px、7 吋 |
| **觸控** | Goodix GT911、電容式、I²C |
| **IO 擴展器** | CH422G（I²C，與觸控共用匯流排）— SD 卡 CS |
| **儲存** | 透過 SPI2_HOST 的 SD 卡，CS 經由 CH422G EXIO3 致能 |
| **實體控制** | 無（編碼器、按鈕、開關、電位器皆為 NC） |
| **來源目錄** | `boards/esp32s3_8048_touch_lcd_7/components/bsp/` |
| **主要來源檔案** | `board_init.c`、`control_types.c` |
| **主要標頭檔案** | `board_init.h`、`board_config.h`、`control_event.h`、`control_types.h`、`tasks_def.h`、`disp_st7262_def.h`、`touch_gt911_def.h`、`disp_backlight_def.h` |

BSP 是韌體中**唯一**存放此開發板硬體 I/O 細節的地方。韌體其餘部分（UI、GCode 主機、通訊傳輸層）都與硬體無關，僅透過 `board_init.h` 所公開的 API 以及本模組回傳的 LVGL 控制代碼來操作開發板。

---

## 2. 硬體規格

### 顯示器

| 參數 | 數值 |
|-----------|-------|
| 控制器 | ST7262（RGB 並列） |
| 介面 | 16 位元 RGB565 並列（非 SPI） |
| 實體尺寸 | 7 吋 |
| 解析度 | 800 × 480 px |
| 像素時脈（正常） | `DISPLAY_PCLK_FREQ_HZ`（定義於 `board_config.h`） |
| 像素時脈（檔案系統存取） | `DISPLAY_PATCH_FS_FREQ_HZ`（為 SD/flash 安全而降低） |
| 色彩格式 | RGB565 |
| 位元組交換 | 由 `DISPLAY_SWAP_COLOR_FLAG` 控制 |
| 幀緩衝區位置 | PSRAM（`fb_in_psram = true`） |
| LVGL 繪製緩衝區 | 單緩衝或雙緩衝，配置於 SPIRAM（`MALLOC_CAP_SPIRAM`） |
| LVGL 渲染模式 | `LV_DISPLAY_RENDER_MODE_PARTIAL` |

### 背光

| 參數 | 數值 |
|-----------|-------|
| 控制方式 | PWM（LEDC） |
| 預設亮度 | `BACKLIGHT_DEFAULT_LEVEL_PCT`（定義於 `board_config.h`） |

### 觸控控制器

| 參數 | 數值 |
|-----------|-------|
| 控制器 | GT911（電容式） |
| 介面 | I²C |
| 共用匯流排 | 是 — 與 CH422G 擴展器使用同一條 I²C 匯流排 |
| 讀取間隔 | 10 ms（LVGL indev 計時器週期） |
| 座標對應 | `raw_x × DISPLAY_WIDTH_PX / gt911_get_x_max()` |

### IO 擴展器（CH422G）

| 參數 | 數值 |
|-----------|-------|
| 介面 | I²C（與 GT911 共用） |
| 用途 | 路由 SD 卡 CS（EXIO3）— 沒有可用的直接 GPIO |
| 初始輸出 | `0x2E & ~(1<<3)` = `0x26` — EXIO3 為低電位，CS 致能 |
| 是否需要翻轉 CS | 否 — SPI2_HOST 只服務 SD 卡 |

### SD 卡

| 參數 | 數值 |
|-----------|-------|
| SPI 主機 | SPI2_HOST |
| CS 訊號 | CH422G EXIO3（低電壓有效，初始化時致能一次） |
| CLK / MOSI / MISO | 直接 GPIO（定義於 `board_config.h`） |

### 實體控制

所有實體控制 GPIO 皆設為 `GPIO_NUM_NC`。此開發板上沒有實體按鈕、編碼器、開關、蜂鳴器或電位器。控制事件框架仍然保留，讓上層 UI（所有開發板共用）無需修改即可編譯與運作。

---

## 3. 架構

### 高階模組關係

```mermaid
graph TD
    subgraph BSP["esp32s3_8048_touch_lcd_7_bsp"]
        BI[board_init.c]
        CT[control_types.c]
        CE[control_event.h]
    end

    subgraph HW_Drivers["硬體週邊驅動程式"]
        D_ST["disp_st7262\n(RGB 面板驅動)"]
        D_BL["disp_backlight\n(PWM 背光)"]
        T_GT["touch_gt911\n(I2C 觸控)"]
        B_I2C["bus_i2c\n(共用 I2C 匯流排)"]
        IO_CH["io_ch422g\n(I2C IO 擴展器)"]
    end

    subgraph Platform["ESP-IDF / FreeRTOS"]
        LCD["esp_lcd_rgb_panel"]
        TIMER["esp_timer"]
        LEDC["LEDC / PWM"]
        I2C["I2C 驅動程式"]
        SPIRAM["heap_caps (SPIRAM)"]
    end

    subgraph Framework["核心平台"]
        AM["activity_manager"]
        LOG["esp3d_log"]
        SNAP["esp3d_snapshot（選用）"]
    end

    subgraph UI["UI 框架"]
        LVGL["LVGL"]
        UIManager["UIManager / tft_ui_task"]
    end

    BI -->|設定| D_ST
    BI -->|設定| D_BL
    BI -->|使用| B_I2C
    BI -->|設定| IO_CH
    BI -->|設定| T_GT
    BI -->|註冊 VSYNC 回呼| LCD
    BI -->|建立 tick 計時器| TIMER
    BI -->|從其配置緩衝區| SPIRAM
    BI -->|呼叫| AM
    BI -->|透過其記錄| LOG
    BI -->|在 flush 中的快照鉤子| SNAP

    D_ST --> LCD
    D_BL --> LEDC
    T_GT --> I2C
    IO_CH --> I2C
    B_I2C --> I2C

    BI -->|建立 lv_display_t| LVGL
    BI -->|建立 lv_indev_t| LVGL
    CT -->|註冊自訂事件| LVGL
    UIManager -->|取得鎖並呼叫 lv_timer_handler| LVGL
    UIManager -->|呼叫 board_init| BI
```

### 內部 BSP 資料流程

```mermaid
graph LR
    subgraph ISR["ISR 環境（VSYNC）"]
        VSYNC_ISR[disp_on_vsync_event]
    end
    subgraph LVGL_Task["LVGL 任務 - 核心 1"]
        FLUSH[lvgl_flush_cb]
        TICK[increase_lvgl_tick]
        TOUCH[touch_read_cb]
    end
    subgraph Semaphores
        SEM_GUI[sem_gui_ready]
        SEM_VSYNC[sem_vsync_end]
    end

    VSYNC_ISR -- "取得 sem_gui_ready\n釋放 sem_vsync_end" --> SEM_VSYNC
    FLUSH -- "釋放 sem_gui_ready" --> SEM_GUI
    FLUSH -- "等待 sem_vsync_end" --> SEM_VSYNC
    FLUSH -- "esp_lcd_panel_draw_bitmap" --> PANEL[RGB 面板 DMA]
    TICK -- "每 LVGL_TICK_PERIOD_MS 呼叫 lv_tick_inc" --> LVGL_CORE[LVGL 核心計時器]
    TOUCH -- "touch_gt911_read" --> GT911[GT911 驅動程式]
    TOUCH -- "activity_process_event" --> AM_TOUCH[activity_manager]
```

---

## 4. 元件解析

### 4.1 `board_init.c`

核心的初始化來源檔案。包含所有內部狀態變數，以及在此開發板上驅動 LVGL 所需的所有回呼函式。

#### 模組層級狀態

| 變數 | 型別 | 用途 |
|----------|------|---------|
| `lvgl_api_lock` | `_lock_t` | 保護 LVGL API 呼叫免於併發存取的互斥鎖 |
| `lvgl_display` | `lv_display_t *` | LVGL 顯示器控制代碼 |
| `lvgl_buf1` | `lv_color16_t *` | 主要 LVGL 繪製緩衝區（SPIRAM） |
| `lvgl_buf2` | `lv_color16_t *` | 次要繪製緩衝區（SPIRAM，僅雙緩衝模式） |
| `lvgl_tick_timer` | `esp_timer_handle_t` | 驅動 `lv_tick_inc()` 的週期性計時器 |
| `touch_indev` | `lv_indev_t *` | GT911 的 LVGL 輸入裝置控制代碼 |
| `disp_panel` | `esp_lcd_panel_handle_t` | ESP-LCD RGB 面板控制代碼 |
| `sem_vsync_end` | `SemaphoreHandle_t` | 二元號誌：VSYNC ISR 釋放 flush 管線 |
| `sem_gui_ready` | `SemaphoreHandle_t` | 二元號誌：flush 向 VSYNC ISR 發出就緒訊號 |

#### 函式

| 函式 | 範圍 | 說明 |
|----------|-------|-------------|
| `board_init()` | 公開 | 最頂層進入點：初始化活動管理器、背光、ST7262、I²C 匯流排、CH422G、GT911、LVGL 與控制事件 |
| `init_lvgl()` | 靜態 | 建立 LVGL 顯示器、配置 SPIRAM 繪製緩衝區、註冊 flush 回呼、啟動 tick 計時器、建立觸控 `indev` |
| `init_touch_controller()` | 靜態 | 初始化共用 I²C 匯流排，選擇性設定 CH422G（SD CS），然後設定 GT911 |
| `lvgl_flush_cb()` | 靜態 | LVGL flush 回呼：選擇性寫入快照 → 色彩交換 → VSYNC 同步 → `draw_bitmap` → `flush_ready` |
| `disp_on_vsync_event()` | 靜態（ISR） | RGB 面板 VSYNC ISR — 透過號誌對與 `lvgl_flush_cb` 同步 |
| `touch_read_cb()` | 靜態 | LVGL `indev` 讀取回呼 — 讀取 GT911、對應座標、處理喚醒觸控抑制 |
| `increase_lvgl_tick()` | 靜態 | `esp_timer` 回呼 — 呼叫 `lv_tick_inc(LVGL_TICK_PERIOD_MS)` |
| `bsp_accessFs()` | 公開（有條件） | 在 flash/SD I/O 前將像素時脈降至 `DISPLAY_PATCH_FS_FREQ_HZ` |
| `bsp_releaseFs()` | 公開（有條件） | 在 flash/SD I/O 後將像素時脈還原為 `DISPLAY_PCLK_FREQ_HZ` |
| `get_lvgl_display()` | 公開 | 回傳 `lvgl_display` 控制代碼供 `ESP3DXUi` 使用 |
| `get_lvgl_lock()` | 公開 | 回傳 `&lvgl_api_lock` 以執行執行緒安全的 LVGL 存取 |
| `get_touch_indev()` | 公開 | 回傳 `touch_indev` 控制代碼 |
| `board_get_name()` | 公開 | 回傳開發板名稱字串（`BOARD_NAME_STR`） |
| `board_get_version()` | 公開 | 回傳開發板版本字串（`BOARD_VERSION_STR`） |

### 4.2 `control_event.h`

定義 `control_event_t` 結構 — 所有硬體輸入事件透過 LVGL 事件系統派送時所用的共同負載。

```c
typedef struct {
    lv_indev_t        *indev;           // LVGL input device that generated the event
    uint32_t           btn_id;          // Button / control index
    lv_indev_type_t    type;            // LVGL indev type (pointer, button, encoder…)
    control_family_t   family_id;       // Which hardware family generated the event
    int32_t            steps;           // Encoder step count (signed)
    uint32_t           press_duration;  // How long the control was held (ms)
} control_event_t;
```

由於此開發板上所有實體控制 GPIO 皆為 `GPIO_NUM_NC`，`CONTROL_FAMILY_BUTTONS`、`CONTROL_FAMILY_SWITCH`、`CONTROL_FAMILY_ENCODER` 與 `CONTROL_FAMILY_POTENTIOMETER` 的 `control_event_t` 事件，僅由上層 UI 中模擬的虛擬控制項所產生。

### 4.3 `control_types.c`

宣告並註冊三個內建事件組之外的自訂 LVGL 事件代碼。這些事件在 `control_events_init()` 中由 `lv_event_register_id()` 指派實際 ID，而 `board_init()` 在其流程最後、`lv_init()` 執行完畢之後才呼叫 `control_events_init()`。

| 事件 | 用途 |
|-------|---------|
| `LV_EVENT_SWITCH_PRESSED` | 實體 4 段開關被移到新位置 |
| `LV_EVENT_SWITCH_RELEASED` | 實體 4 段開關被放開 |
| `LV_EVENT_POTENTIOMETER_CHANGED` | 類比電位器數值改變 |

三者皆初始化為哨兵值 `LV_EVENT_ALL`，只有在 `control_events_init()` 執行之後才會取得有效的 ID。在 `board_init()` 完成之前，不可呼叫傳送或接收這些事件的程式碼。

### 4.4 設定標頭檔

所有硬體常數都獨立放在專屬的 `*_def.h` 標頭檔中，讓 `board_init.c` 不含任何魔術數字。

| 標頭檔 | 內容 |
|--------|---------|
| `board_config.h` | 所有 GPIO 配置、像素時脈頻率、顯示器解析度、I²C 引腳與頻率、SD 引腳——本主機板唯一的權威接腳對應表 |
| `tasks_def.h` | FreeRTOS 任務堆疊大小、核心親和性、優先權、`LVGL_TICK_PERIOD_MS` |
| `disp_st7262_def.h` | 由 `board_config.h` 接線而成的完整 `disp_st7262_config_t`，含 RGB 時序參數 |
| `touch_gt911_def.h` | 由 `board_config.h` 接線而成的完整 `touch_gt911_config_t`，含軸向交換／鏡像旗標 |
| `disp_backlight_def.h` | 由 `board_config.h` 接線而成的 `backlight_config_t`，含 PWM 計時器／通道／頻率／解析度 |

---

## 5. 初始化流程

```mermaid
sequenceDiagram
    participant App as app_main / ESP3DX::begin()
    participant BSP as board_init()
    participant AM  as activity_manager
    participant BL  as backlight
    participant DSP as disp_st7262_configure()
    participant TC  as init_touch_controller()
    participant I2C as bus_i2c_init()
    participant CH4 as io_ch422g_configure()
    participant GT9 as touch_gt911_configure()
    participant LVG as init_lvgl()
    participant CTRL as control_events_init()

    App->>BSP: board_init()
    BSP->>AM: activity_manager_init()
    AM-->>BSP: ESP_OK

    BSP->>BL: backlight_configure(&backlight_cfg)
    BL-->>BSP: ESP_OK
    BSP->>BL: backlight_set(0)   ← 初始化期間關閉螢幕

    BSP->>DSP: disp_st7262_configure(&config, &disp_panel)
    DSP-->>BSP: disp_panel 控制代碼

    BSP->>TC: init_touch_controller()
    TC->>I2C: bus_i2c_init(I2C_PORT_IDX, SDA, SCL, freq)
    I2C-->>TC: ESP_OK
    TC->>CH4: io_ch422g_configure() ← EXIO3 LOW：SD CS 致能
    CH4-->>TC: ESP_OK
    TC->>GT9: touch_gt911_configure(&config)
    GT9-->>TC: ESP_OK
    TC-->>BSP: ESP_OK

    BSP->>LVG: init_lvgl()
    LVG->>LVG: lv_init()
    LVG->>LVG: xSemaphoreCreateBinary × 2
    LVG->>LVG: 註冊 disp_on_vsync_event 回呼
    LVG->>LVG: lv_display_create(800, 480)
    LVG->>LVG: heap_caps_malloc(SPIRAM) - buf1 [+ buf2]
    LVG->>LVG: lv_display_set_buffers / flush_cb / color_format
    LVG->>LVG: esp_timer_start_periodic (lvgl_tick)
    LVG->>LVG: lv_indev_create(POINTER) → touch_read_cb，週期 10 ms
    LVG-->>BSP: ESP_OK

    BSP->>BL: backlight_set(DEFAULT_LEVEL_PCT) ← 開啟螢幕
    BSP->>CTRL: control_events_init()
    CTRL-->>BSP: 事件 ID 已註冊
    BSP-->>App: ESP_OK
```

---

## 6. 顯示子系統

### 6.1 RGB 平行管線

The ST7262 panel is driven over the ESP32-S3 RGB parallel interface. Unlike SPI panels where pixel transmission is fully software-controlled, the RGB DMA engine scans out pixel data continuously from a framebuffer. The BSP pipeline from LVGL to the panel is:

```mermaid
flowchart TD
    A["LVGL 繪製部分區域\n（核心 1 - LVGL 任務）"]
    B["呼叫 lvgl_flush_cb()\n帶入區域矩形 + px_map"]
    C{"ESP3D_SNAPSHOT_FEATURE?"}
    D["將像素寫入快照檔案\n（透過 fwrite 以 120 位元組為區塊）"]
    E{"DISPLAY_SWAP_COLOR_FLAG?"}
    F["lv_draw_sw_rgb565_swap()\n就地交換 R/B 位元組順序"]
    G["xSemaphoreGive(sem_gui_ready)\n向 VSYNC 中斷服務常式發出就緒訊號"]
    H["xSemaphoreTake(sem_vsync_end, MAX)\n阻塞直到 VSYNC 觸發"]
    I["esp_lcd_panel_draw_bitmap()\n將緩衝區推送至面板 DMA"]
    J["lv_display_flush_ready()\n通知 LVGL —— 繪製下一個區域"]
    K["disp_on_vsync_event() [ISR]\nxSemaphoreTake(sem_gui_ready)\nxSemaphoreGive(sem_vsync_end)"]

    A --> B --> C
    C -- 是 --> D --> E
    C -- 否  --> E
    E -- 是 --> F --> G
    E -- 否  --> G
    G --> H
    K -.->|在安全的 VSYNC 邊界處解除阻塞| H
    H --> I --> J
```

### 6.2 VSYNC 同步

ESP32-S3 上的 RGB 面板會從單一共用畫面緩衝區串流像素資料。若 LVGL 在掃描線輸出過程中寫入新的像素，就會出現撕裂現象。BSP 使用一對二元號誌（semaphore）來避免這個問題：

| 號誌 | 方向 | 角色 |
|-----------|-----------|------|
| `sem_gui_ready` | flush → ISR | 表示 LVGL 緩衝區已含可供 DMA 傳輸的新資料 |
| `sem_vsync_end` | ISR → flush | 表示 VSYNC 消隱（blanking）視窗已開啟——可安全傳輸 |

`lvgl_flush_cb` 會給出 `sem_gui_ready`，然後阻塞在 `sem_vsync_end` 上。VSYNC ISR（`disp_on_vsync_event`）取走 `sem_gui_ready` 並給出 `sem_vsync_end`，恰好在消隱視窗釋放 flush。這確保每次 DMA 傳輸都從掃描線邊界開始。

> **ISR 限制：** `disp_on_vsync_event` 在中斷環境中執行。它使用 `xSemaphoreTakeFromISR` / `xSemaphoreGiveFromISR`，並回傳 `high_task_awoken` 旗標，讓 FreeRTOS 在有較高優先權任務被解除阻塞時重新排程。

### 6.3 LVGL 繪圖緩衝區

兩個繪圖緩衝區都配置於 SPIRAM（`MALLOC_CAP_SPIRAM`），以保留寶貴的內部 DRAM 給 FreeRTOS 堆疊與 LVGL 物件堆積使用。

| 建置旗標 | 緩衝區數量 | 行為 |
|------------|-------------|-----------|
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG = 0` | 1 × `DISP_BUF_SIZE_BYTES` | 單緩衝——較簡單，PSRAM 用量較低 |
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG = 1` | 2 × `DISP_BUF_SIZE_BYTES` | 雙緩衝——DMA 作用時 LVGL 可算繪下一個區域 |

兩個緩衝區都使用 `LV_DISPLAY_RENDER_MODE_PARTIAL`。LVGL 會將顯示器切成水平條帶，每條帶呼叫一次 `lvgl_flush_cb`。

### 6.4 快照支援

啟用 `ESP3D_SNAPSHOT_FEATURE` 時，`lvgl_flush_cb` 會針對每個算繪完成的條帶，將像素資料寫入已開啟的檔案（`g_snapshot.file`），逐步組出全畫面的原始 RGB565 影像。此影像以 120 位元組為區塊寫入，以符合 ESP32-S3 的 DMA 與堆疊限制。當 `captured_pixels >= expected_pixels` 時，即標記快照完成。

---

## 7. 觸控子系統

### 7.1 GT911 設定

GT911 透過 `touch_gt911_configure()` 初始化，使用 `touch_gt911_def.h` 中針對本主機板的設定。GT911 的原生座標範圍可能與 800 × 480 面板不同；`touch_read_cb` 會在讀取時進行正規化：

```c
x_px = raw_x × DISPLAY_WIDTH_PX  / touch_gt911_get_x_max();
y_px = raw_y × DISPLAY_HEIGHT_PX / touch_gt911_get_y_max();
```

LVGL indev 讀取計時器的週期設為 **10 ms**，以提供靈敏的觸控追蹤。

### 7.2 觸控回呼與 Activity Manager

```mermaid
flowchart TD
    T1["LVGL indev 計時器觸發（10 ms）"]
    T2["呼叫 touch_read_cb()"]
    T3["touch_gt911_read() → touch_data"]
    T4{"已按下？"}
    T5{"首次按下（last_pressed_state == false）？"}
    T6["activity_process_event()"]
    T7{"螢幕原本為閒置？\n（若為喚醒則回傳 false）"}
    T8["標記 touch_consumed_for_wakeup = true\n向 LVGL 回報 RELEASED\n（喚醒用的觸控會被抑制）"]
    T9["儲存對應後的 x/y\n向 LVGL 回報 PRESSED"]
    T10{"touch_consumed_for_wakeup？"}
    T11["回報 RELEASED（喚醒週期\n期間忽略拖曳）"]
    T12["更新 x/y，回報 PRESSED\n（持續拖曳）"]
    T13["放開：activity_process_event()\n向 LVGL 回報 RELEASED"]
    T14["放開：喚醒週期結束\n重設 touch_consumed_for_wakeup"]

    T1 --> T2 --> T3 --> T4
    T4 -- 否 --> T13 & T14
    T4 -- 是 --> T5
    T5 -- 是（新按下） --> T6
    T5 -- 否（持續按住） --> T10
    T6 --> T7
    T7 -- 是（正在喚醒螢幕） --> T8
    T7 -- 否（螢幕已作用中） --> T9
    T10 -- 是 --> T11
    T10 -- 否 --> T12
```

**Wake-up isolation:** The first touch after an idle period wakes the screen but is not passed to LVGL widgets. The `touch_consumed_for_wakeup` flag prevents the gesture that woke the screen from accidentally triggering a button or menu item. Subsequent touch events within the same press-release cycle are also suppressed until the finger is lifted.

---

## 8. SD 卡與 IO Expander 整合

The SD card's chip-select (`SD_CS`) has no direct ESP32-S3 GPIO on this board; it is wired to **EXIO3** on the CH422G I²C IO expander. The expander is initialized inside `init_touch_controller()` when `ESP3D_SD_CARD_FEATURE` is enabled, sharing the I²C bus that was just opened for the GT911.

```mermaid
sequenceDiagram
    participant TC  as init_touch_controller()
    participant I2C as bus_i2c
    participant CH4 as io_ch422g
    participant GT9 as touch_gt911
    participant SD  as SD 卡（SPI）

    TC->>I2C: bus_i2c_init(port, SDA, SCL, freq)
    I2C-->>TC: ESP_OK ← 共用匯流排已就緒

    TC->>CH4: io_ch422g_configure(CH422G_INITIAL_OUTPUT = 0x26)
    Note over CH4: EXIO3 = LOW → SD CS 致能（已選取卡片）
    CH4-->>TC: ESP_OK

    TC->>GT9: touch_gt911_configure()
    GT9-->>TC: ESP_OK

    Note over SD: SD 卡透過 EXIO3 永久保持被選取
    Note over SD: SPI2_HOST 沒有其他裝置，CS 永遠不需要切換
```

### CH422G 輸出對應

```
CH422G_INITIAL_OUTPUT = 0x2E & ~(1<<3)  →  0x26

Bit 1 (EXIO1) = 1  → Touch/LCD reset — HIGH  (no active reset pulse)
Bit 2 (EXIO2) = 1  → Touch/LCD reset — HIGH  (no active reset pulse)
Bit 3 (EXIO3) = 0  → SD CS           — LOW   (card permanently selected)
Bit 5 (EXIO5) = 1  → Reserved        — HIGH
```

> **重要：** 此常數必須在 `board_init.c` 與出廠應用的 `main.c` 之間保持一致。任何差異都會導致 SD 卡未被選取，SD 挂载將失敗。

---

## 9. 檔案系統存取的像素時脈補丁

在採用 RGB 並列顯示器的開發板上，SD／flash 的 SPI DMA 與 RGB 像素時脈訊號同時作用時，可能產生電氣干擾，導致 RGB 畫面緩衝區資料損壞或出現 SPI 錯誤。BSP 實作了由 `ESP3D_PATCH_FS_ACCESS_RELEASE` 控制開關的像素時脈節流機制。

```mermaid
sequenceDiagram
    participant FS  as 檔案系統層\n(ESP3DFlash::accessFS / ESP3DSd::accessFS)
    participant BSP as BSP
    participant RGB as esp_lcd_rgb_panel

    FS->>BSP: bsp_accessFs()
    BSP->>RGB: esp_lcd_rgb_panel_set_pclk(DISPLAY_PATCH_FS_FREQ_HZ)
    BSP->>BSP: vTaskDelay(DISPLAY_PATCH_FS_DELAY_MS)  ← 面板以較低時脈重新同步
    BSP-->>FS: ESP_OK

    FS->>FS: SD / flash 讀取或寫入

    FS->>BSP: bsp_releaseFs()
    BSP->>RGB: esp_lcd_rgb_panel_set_pclk(DISPLAY_PCLK_FREQ_HZ)
    BSP->>BSP: vTaskDelay(DISPLAY_PATCH_FS_DELAY_MS)  ← 面板以正常時脈重新同步
    BSP-->>FS: ESP_OK
```

這兩個函式都會防範 `NULL` 的面板控制代碼——若顯示器尚未初始化，會立即回傳 `ESP_OK`，因此檔案系統層可以無條件呼叫它們。

> 關於底層 RGB 驅動程式架構與 FS 時脈補丁設計理由的完整說明，請見 [`docs/architecture/display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)。

---

## 10. 自訂控制事件

`control_types.c` 註冊了三種主機板層級的自訂 LVGL 事件代碼。這讓上層應用可以透過標準的 LVGL `lv_event_send()` / `lv_obj_add_event_cb()` API 派送硬體輸入事件，即使是 LVGL 沒有內建對應類別的輸入也一樣。

| 全域變數 | 用途 |
|----------------|---------|
| `LV_EVENT_SWITCH_PRESSED` | 當 4 段開關切換到新位置時派送 |
| `LV_EVENT_SWITCH_RELEASED` | 當開關放開時派送 |
| `LV_EVENT_POTENTIOMETER_CHANGED` | 當類比電位器數值改變時派送 |

這三者在建檔作用域中皆初始化為 `LV_EVENT_ALL`（無效哨兵值），並在呼叫 `control_events_init()` 時透過 `lv_event_register_id()` 取得有效 ID。此函式在 `board_init()` 的尾端呼叫，位於 `init_lvgl()` 內部執行完 `lv_init()` 之後。

由於本開發板上沒有實體開關、編碼器或電位器，這些事件是為了與共用的上層程式碼保持 API 相容而定義，不會由任何硬體中斷產生。

---

## 11. 公開 API

以下所有符號皆宣告於 `board_init.h` 中。

### `board_init()`

```c
esp_err_t board_init(void);
```

最上層的開發板初始化。依依賴順序協調完整的硬體啟動流程。必須在使用任何 LVGL 或硬體 API 之前呼叫一次。

成功時回傳 `ESP_OK`，否則回傳第一個失敗子系統的錯誤碼。

---

### `bsp_accessFs()`

```c
esp_err_t bsp_accessFs(void);
```

在檔案系統操作之前，將 RGB 像素時脈節流至 `DISPLAY_PATCH_FS_FREQ_HZ`，並等待 `DISPLAY_PATCH_FS_DELAY_MS`。由 `ESP3DFlash::accessFS()` 與 `ESP3DSd::accessFS()` 呼叫。

只有在啟用 `ESP3D_PATCH_FS_ACCESS_RELEASE` 時才會編譯。若 `disp_panel` 為 `NULL`，則立即回傳 `ESP_OK`。

---

### `bsp_releaseFs()`

```c
esp_err_t bsp_releaseFs(void);
```

在檔案系統操作完成後，將 RGB 像素時脈還原為 `DISPLAY_PCLK_FREQ_HZ`。必須與每一次 `bsp_accessFs()` 呼叫成對使用。

只有在啟用 `ESP3D_PATCH_FS_ACCESS_RELEASE` 時才會編譯。

---

### `get_lvgl_display()`

```c
lv_display_t *get_lvgl_display(void);
```

回傳在 `board_init()` 期間建立的 LVGL 顯示器控制代碼。由 [UI 框架](UI_Framework_and_Screens.md) 中的 `tft_ui_task` 使用。當 `ESP3D_DISPLAY_FEATURE` 停用時回傳 `NULL`。

---

### `get_lvgl_lock()`

```c
_lock_t *get_lvgl_lock(void);
```

回傳指向 LVGL API 互斥鎖（mutex）的指標。UI 任務在所有 `lv_*` API 呼叫前後取得此鎖，以防止其他任務的併發存取。當 `ESP3D_DISPLAY_FEATURE` 停用時回傳 `NULL`。

---

### `get_touch_indev()`

```c
lv_indev_t *get_touch_indev(void);
```

回傳 LVGL 觸控輸入裝置的控制代碼。只有在啟用 `ESP3D_TOUCH_FEATURE` 時才會編譯。

---

### `board_get_name()` / `board_get_version()`

```c
const char *board_get_name(void);
const char *board_get_version(void);
```

回傳定義於 `board_config.h` 中的開發板識別字串。用於記錄輸出與系統資訊畫面。

---

### `control_events_init()`

```c
void control_events_init(void);
```

註冊三個自訂的 LVGL 事件 ID。由 `board_init()` 自動呼叫——請勿直接呼叫。

---

## 12. 編譯期功能旗標

| 旗標 | 啟用時的效果 |
|------|---------------------|
| `ESP3D_DISPLAY_FEATURE` | 啟用完整的顯示器 + LVGL 管線 |
| `ESP3D_TOUCH_FEATURE` | 啟用 GT911 初始化、`lv_indev` 註冊以及 `touch_read_cb` |
| `ESP3D_BRIGHTNESS_CONTROL_FEATURE` | 透過 `disp_backlight` 啟用 PWM 背光控制 |
| `ESP3D_SD_CARD_FEATURE` | 啟用 CH422G 初始化與 SD CS 致能（EXIO3 為 LOW） |
| `ESP3D_PATCH_FS_ACCESS_RELEASE` | 在檔案系統 I/O 期間啟用像素時脈節流 |
| `ESP3D_SNAPSHOT_FEATURE` | 啟用將像素於 flush 期間擷取到 SD 檔案的功能 |
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG` | 為 LVGL 配置第二個 SPIRAM 繪圖緩衝區 |
| `DISPLAY_SWAP_COLOR_FLAG` | 在 `lvgl_flush_cb` 中增加一次 RGB565 位元組交換處理 |

---

## 13. 同層模組與參考資料

### 本開發板的其他 BSP 子模組

| 子模組 | 文件 | 用途 |
|------------|--------------|---------|
| Factory App | [esp32s3_8048_touch_lcd_7_factory](esp32s3_8048_touch_lcd_7_factory.md) | 還原分割區：OTA 燒錄、UI 資源更新、可觸控導覽的功能表 |
| 建置腳本 | [esp32s3_8048_touch_lcd_7_build_scripts](esp32s3_8048_touch_lcd_7_build_scripts.md) | 變體矩陣、建置自動化、資源產生 |

### 相關的 BSP 模組（相同的 RGB 管線）

| 開發板 | 顯示器 | 面板 | CH422G | FS 補丁 | 文件 |
|-------|---------|-------|--------|----------|-----|
| **esp32s3_8048_touch_lcd_7** | 7" 800×480 | ST7262 | **是** | 是 | *（本文件）* |
| esp32s3_8048s043c | 4.3" 800×480 | ST7262 | 是 | 是 | [esp32s3_8048s043c](esp32s3_8048s043c.md) |
| esp32s3_8048s050c | 5" 800×480 | ST7262 | 是 | 是 | [esp32s3_8048s050c](esp32s3_8048s050c.md) |
| esp32s3_8048s070c | 7" 800×480 | ST7262 | 是 | 是 | [esp32s3_8048s070c](esp32s3_8048s070c.md) |
| esp32s3_4827s043c | 4.3" 480×272 | ILI9485 | 否 | 是 | [esp32s3_4827s043c_bsp](esp32s3_4827s043c_bsp.md) |

> **與 `esp32s3_8048s043c/050c/070c` 的主要差異：** 那些開發板將 SD CS 接到直接的 GPIO。本開發板則透過 CH422G 的 EXIO3 連接，因此必須在任何 SD 存取之前先初始化 I²C 擴充器，並在整個應用程式的生命週期內保持 CS 為致能狀態。

### 上游呼叫者

| 呼叫者 | 使用本 BSP 的項目 |
|----------|-------------------|
| [UI 框架](UI_Framework_and_Screens.md) — `esp3d_x_ui.cpp` | `get_lvgl_display()`、`get_lvgl_lock()`、`get_touch_indev()` |
| [儲存層](Storage_and_Configuration.md) — `ESP3DFlash`、`ESP3DSd` | `bsp_accessFs()`、`bsp_releaseFs()` |
| [核心平台](Core_Platform_and_Infrastructure.md) — `main.cpp` | `board_init()`、`board_get_name()`、`board_get_version()` |

### 交叉參照

- **本 BSP 所使用的硬體驅動程式**：[Hardware_Peripheral_Drivers](Hardware_Peripheral_Drivers.md)
- **顯示器驅動程式架構**（RGB 並行、方向、FS 補丁的理由）：[`docs/architecture/display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)
- **LVGL 限制與 UI 任務模型**：[`docs/architecture/screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)
- **記憶體限制**（SPIRAM 使用量、DRAM 預算）：[`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)

---

## a14：LVGL 9.6 適用的 `lv_conf.h`

`components/bsp/lv_conf.h` 已從 LVGL 9.6.0 範本（`Configuration file for v9.6.0`）重新產生，且 sdkconfig 檔案設定 `CONFIG_LV_CONF_SKIP=n`，因此這個檔案實際上會被使用（請參見 [Board_Support_Packages.md](Board_Support_Packages.md)）。專案的數值予以保留（`LV_MEM_SIZE` 48 KB、monitor 位置），`LV_USE_COLOR_FILTER` 為 0（未使用色彩濾鏡：壓下狀態的回饋是較暗的區域性樣式，請參見 [ui_components.md](ui_components.md)）。`LV_COLOR_DEPTH` 已不再於檔案中設定：LVGL 會採用 `CONFIG_LV_COLOR_DEPTH`，預設為 16。
