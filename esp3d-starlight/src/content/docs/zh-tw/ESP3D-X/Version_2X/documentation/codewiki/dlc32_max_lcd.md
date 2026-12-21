---
title: "DLC32 MAX LCD — 板級支援套件（BSP）"
---

# DLC32 MAX LCD — 板級支援套件（BSP）

**DLC32 MAX LCD** BSP 是針對一款緊湊型、基於 ESP32 的 CNC 手控器所設計，它將 8 MB 的 ESP32-WROOM-32U-N8 與 3.5 吋 320 × 480（直向）電容式觸控 SPI 螢幕（ST7796 控制器）結合在一起。板子為 MKS ESP-TFT35 V4.1 搭配 TS35 面板；螢幕設定已於 2026-09-30 在實機上驗證。這是一塊僅具顯示與觸控功能的板子：預設沒有 SD 卡、沒有旋轉編碼器、沒有電位器，也沒有啟用蜂鳴器。所有使用者輸入都由觸控螢幕驅動。

BSP 位於 `boards/dlc32_max_lcd/` 之下，是與 [pibot\_pendant\_v1\_0 BSP](pibot_pendant_v1_0.md) 及 [esp32s3 顯示板](esp32s3_8048s043c.md) 一同說明的板子家族中的一員。它會與共用的[硬體週邊驅動程式](Hardware_Peripheral_Drivers.md)、[核心平台](Core_Platform_and_Infrastructure.md)以及 [UI 框架](UI_Framework_and_Screens.md)整合。

---

## 目錄

1. [架構總覽](#1-架構總覽)
2. [硬體規格](#2-硬體規格)
3. [BSP 元件結構](#3-bsp-元件結構)
4. [板子初始化流程](#4-開發板初始化順序)
5. [顯示子系統](#5-顯示子系統)
6. [觸控子系統](#6-觸控子系統)
7. [控制事件](#7-控制事件)
8. [FreeRTOS 任務配置](#8-freertos-任務配置)
9. [Flash 分割區配置](#9-flash-分割區配置)
10. [建置系統](#10-建置系統)
11. [韌體變體](#11-韌體變體)
12. [sdkconfig 變體](#12-sdkconfig-變體)
13. [與其他板子的主要差異](#13-與其他電路板的主要差異)

---

## 1. 架構總覽

```mermaid
graph TD
    subgraph BSP["BSP - boards/dlc32_max_lcd/"]
        BC[board_config.h\n引腳與時序常數]
        BI[board_init.c\n硬體初始化]
        CT[control_types.h/.c\nLVGL 自訂事件]
        CE[control_event.h\ncontrol_event_t]
        LVGL_CONF[lv_conf.h\nLVGL 編譯設定]
        TASKS[tasks_def.h\n任務大小與優先權]
        DEFS[disp_st7796_spi_def.h\ntouch_ft6336u_def.h\nserial_def.h ...\n驅動程式實例]
    end

    subgraph HW_DRIVERS["硬體週邊驅動程式"]
        ST7796[disp_st7796_spi\nSPI 顯示驅動程式]
        FT6336[touch_ft6336u\nI2C 觸控驅動程式]
        BL[disp_backlight\nGPIO 背光]
        I2C[bus_i2c\n共用 I2C 總線]
    end

    subgraph CORE["核心平台"]
        ACT[activity_manager\n喚醒／閒置管理]
        SNAP[esp3d_snapshot\n螢幕擷取]
        LOG[esp3d_log]
    end

    subgraph UI["UI 框架（Core 1）"]
        LVGL[LVGL]
        UIMan[UIManager / ESP3DXUi]
        SCREENS[畫面]
    end

    BI --> BC
    BI --> ST7796
    BI --> FT6336
    BI --> BL
    BI --> I2C
    BI --> ACT
    BI --> LVGL
    BI --> CT
    FT6336 --> I2C
    LVGL --> UIMan --> SCREENS
    BI --> SNAP
    BI --> LOG
```

The BSP is the only layer that is board-specific. Everything above it (UIManager, screens, GCode host, communication transports) is shared across all boards. `board_init()` is the single entry point called by `ESP3DX::begin()` before the UI task starts.

---

## 2. 硬體規格

| Component | Detail |
|---|---|
| **SoC** | ESP32-WROOM-32U-N8 (Xtensa LX6 dual-core, 240 MHz) |
| **Flash** | 8 MB (no PSRAM) |
| **Display** | 3.5″ 320 × 480 SPI TFT, used in fixed portrait — ST7796 |
| **Touch** | FT6336U capacitive controller, I2C |
| **Backlight** | GPIO 5, active-low (inverted), PWM dimming |
| **CNC serial** | UART2 (hardware) |
| **Physical inputs** | 1 physical button (GPIO 35); 3 virtual buttons via touch UI |
| **SD card** | None (disabled in board config) |
| **Buzzer** | GPIO 22 footprint — disabled by default |
| **Encoder** | Not fitted |
| **Potentiometer** | Not fitted |

### GPIO Pinout

| Function | GPIO | Notes |
|---|---|---|
| LCD MOSI (SDA) | 23 | SPI3_HOST |
| LCD MISO (SDO) | 19 | SPI3_HOST |
| LCD SCLK | 18 | SPI3_HOST |
| LCD CS | 25 | |
| LCD DC/RS | 33 | |
| LCD RST | 27 | |
| Backlight | 5 | Active-low (inverted), LEDC PWM 5 kHz |
| Touch SDA | 0 | I2C0 |
| Touch SCL | 4 | I2C0 |
| Touch INT | 21 | |
| Touch RST | 14 | |
| UART2 RX | 16 | CNC serial in |
| UART2 TX | 17 | CNC serial out |
| Physical button | 35 | Input only, no pull-up |
| Buzzer | 22 | GPIO placeholder, not enabled |

---

## 3. BSP 元件結構

```
boards/dlc32_max_lcd/
├── board_config.cmake          # CMake board selection & capabilities
├── partitions_8mb.csv          # Custom partition table (dual OTA, no factory)
├── flash_params.json           # Flash parameters for esptool
├── README.md                   # Quick-start reference
├── sdkconfig.8mb.wifi          # SDK defaults — WiFi transport
├── sdkconfig.8mb.bt            # SDK defaults — BT Serial + BLE
├── sdkconfig.8mb.bt_serial     # SDK defaults — BT Serial only
├── sdkconfig.8mb.bt_ble        # SDK defaults — BLE only
├── sdkconfig.8mb.serial        # SDK defaults — Serial only
├── build_scripts/
│   ├── build_one.py            # Build a single named variant
│   ├── common.py               # Build helpers (build_variant, check_variant, ...)
│   └── variants.py             # All 12 variant definitions (VARIANTS dict)
└── components/
    └── bsp/
        ├── board_config.h          # All pin/timing constants
        ├── board_init.h/.c         # board_init() and LVGL callbacks
        ├── control_event.h         # control_event_t struct
        ├── control_types.h/.c      # control_family_t + custom LVGL events
        ├── tasks_def.h             # FreeRTOS task sizes and priorities
        ├── lv_conf.h               # Board-level LVGL configuration
        ├── disp_st7796_spi_def.h   # ST7796 driver instance config
        ├── disp_backlight_def.h    # Backlight config instance
        ├── touch_ft6336u_def.h     # FT6336U driver instance config
        ├── serial_def.h            # UART2 config instance
        ├── bt_serial_def.h         # BT Serial config instance
        └── bt_ble_def.h            # BLE config instance
```

The `*_def.h` files hold `const` driver configuration structs instantiated directly from the constants in `board_config.h`. This pattern avoids dynamic configuration and keeps all hardware constants in one place.

---

## 4. 開發板初始化順序

`board_init()` runs once on Core 0 before the LVGL task is created. It initialises hardware in strict dependency order.

```mermaid
sequenceDiagram
    participant App as ESP3DX::begin()
    participant BI  as board_init()
    participant ACT as activity_manager
    participant BL  as disp_backlight
    participant ST  as st7796_spi
    participant FT  as touch_ft6336u (I2C)
    participant LV  as LVGL
    participant CT  as control_events

    App->>BI: board_init()
    BI->>ACT: activity_manager_init()
    Note over ACT: 開始閒置／喚醒追蹤

    alt ESP3D_DISPLAY_FEATURE
        alt ESP3D_BRIGHTNESS_CONTROL_FEATURE
            BI->>BL: backlight_configure() 之後再 backlight_set(0)
            Note over BL: 初始化期間關閉背光
        end

        BI->>ST: st7796_spi_configure()
        Note over ST: SPI3 @ 20 MHz，320x480 直向
        BI->>ST: esp_lcd_panel_mirror(panel, true, false)
        Note over ST: 僅 mirror-X（依開發板而定）

        alt ESP3D_TOUCH_FEATURE
            BI->>FT: bus_i2c_init() 之後再 touch_ft6336u_configure()
            Note over FT: I2C0 @ 400 kHz，位址 0x38
        end

        BI->>LV: lv_init() 之後再 lv_display_create(320,480)
        LV-->>BI: lvgl_display
        BI->>LV: 配置 DMA 繪圖緩衝區（單一，8 行）
        BI->>LV: lv_display_set_flush_cb(lvgl_flush_cb)
        BI->>LV: esp_timer_start_periodic（LVGL tick，20 ms）
        BI->>ST: 註冊 on_color_trans_done 以通知 notify_lvgl_flush_ready
        alt ESP3D_TOUCH_FEATURE
            BI->>LV: lv_indev_create(POINTER) 並使用 touch_read_cb
            Note over LV: 觸控輪詢週期：10 ms
        end
        BI->>CT: control_events_init()
        Note over CT: 註冊自訂的 LVGL 事件代碼
    end

    BI-->>App: ESP_OK
```

### 失敗時的行為

每個步驟都會回傳 `ESP_OK`，或者記錄錯誤並立即返回。若任何一個步驟失敗，應用程式就不會進入 UI 任務；在螢幕開始顯示之前，即可從序列埠日誌中看到失敗訊息。

---

## 5. 顯示子系統

### 驅動程式設定

| 參數 | 值 |
|---|---|
| 控制器 | ST7796（SPI 模式） |
| SPI 主機 | SPI3_HOST |
| 時鐘頻率 | 20 MHz（40 MHz 時背光會亮但整個螢幕全黑，且日誌中沒有任何錯誤；10 MHz 亦可正常運作） |
| 解析度 | 320 × 480 px（直向） |
| 色彩深度 | 16 位元 RGB565 |
| 位元組交換 | 啟用（`DISPLAY_SWAP_COLOR_FLAG = 1`） |
| 方向 | 直向（`DISPLAY_ORIENTATION = 0`），固定：`DYNAMIC_ROTATION_FEATURE` OFF、`DEFAULT_ORIENTATION` `PORTRAIT`、`FIXED_UI` OFF |
| 鏡像 | 僅 Mirror-X，於 `board_init()` 中以 `esp_lcd_panel_mirror(st7796_spi_get_panel_handle(), true, false)` 套用 |
| 色彩反相 | 開啟（`DISPLAY_INVERT_FLAG = 1`） |
| 背光控制 | GPIO 5，低電平有效，PWM（`BACKLIGHT_PWM_ENABLED_FLAG = 1`，5 kHz，8 位元，LEDC timer 0 / channel 0） |

共用的 ST7796 驅動程式其方向列舉只有四種組合，無法只表達 Mirror-X，因此 `DISPLAY_ORIENTATION` 維持為純直向，再由板子自行套用鏡像，做法與 `esp32_3248s035c` 相同。UI 使用 `res_480_320` 資源集，其版面是為直向繪製的（請參見 [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)）。

> **新的 SPI 板出現黑畫面：** 在背光已開啟且沒有任何錯誤的情況下，先嘗試較低的 SPI 時鐘（10 MHz）；在這塊板子上，症狀看起來像是控制器選錯或接線錯誤，實際原因卻是 SPI 頻率。

### LVGL 緩衝區策略

```mermaid
graph LR
    LVGL["LVGL\n（Core 1）"] -->|"局部更新繪製\n（8 行 × 320 px = 5120 B）"| BUF["DMA 緩衝區\n（MALLOC_CAP_DMA）"]
    BUF -->|SPI DMA| ST7796["ST7796\n面板"]
    ST7796 -->|"on_color_trans_done\nISR"| READY["notify_lvgl_flush_ready()\n→ lv_display_flush_ready()"]
    READY --> LVGL
```

The board uses a **single** partial-render buffer (8 scan lines of 320 px, 5 120 bytes). Double buffering is explicitly disabled (`DISPLAY_USE_DOUBLE_BUFFER_FLAG = 0`) to conserve heap on the no-PSRAM ESP32. The `notify_lvgl_flush_ready` callback fires from the SPI DMA completion ISR and releases LVGL to start the next render cycle.

### 快照整合

When `ESP3D_SNAPSHOT_FEATURE` is enabled, `lvgl_flush_cb` intercepts each DMA transfer and streams the raw pixel data to a file before forwarding it to the panel, enabling full-screen captures without a separate frame buffer.

---

## 6. 觸控子系統

### 驅動程式設定

| Parameter | Value |
|---|---|
| Controller | FT6336U |
| Interface | I2C0 |
| I2C address | `0x38` |
| I2C speed | 400 kHz |
| SDA / SCL | GPIO 0 / GPIO 4 |
| INT | GPIO 21 |
| RST | GPIO 14 |
| Swap XY | No |
| Mirror X/Y | No |
| Poll period | 10 ms |

### 喚醒觸控耗電量

The `touch_read_cb` implements a **touch-consumed-for-wakeup** pattern to prevent the first press after screen inactivity from accidentally triggering a UI action:

```mermaid
stateDiagram-v2
    [*] --> IDLE: 螢幕閒置／放開觸控
    IDLE --> FIRST_PRESS: 按下觸控
    FIRST_PRESS --> WAKEUP_CONSUMED: activity_process_event() 傳回 false\n（螢幕原本為休眠）
    FIRST_PRESS --> NORMAL_PRESS: activity_process_event() 傳回 true\n（螢幕已為啟用狀態）
    WAKEUP_CONSUMED --> IDLE: 放開觸控（已忽略）
    NORMAL_PRESS --> IDLE: 放開觸控\n（已通知 activity_process_event）
    NORMAL_PRESS --> NORMAL_PRESS: 長按觸控
    WAKEUP_CONSUMED --> WAKEUP_CONSUMED: 長按觸控（state=RELEASED 已傳送至 LVGL）
```

`activity_process_event()` 由[活動管理員](Core_Platform_and_Infrastructure.md)元件呼叫，該元件負責驅動螢幕逾時以及調暗／喚醒的生命週期。

---

## 7. 控制事件

### `control_event_t`

此電路板上所有硬體輸入事件都透過一個統一的結構傳遞：

```c
typedef struct {
    lv_indev_t      *indev;          // LVGL input device handle
    uint32_t         btn_id;         // Button / control index
    lv_indev_type_t  type;           // LV_INDEV_TYPE_POINTER, etc.
    control_family_t family_id;      // CONTROL_FAMILY_BUTTONS / TOUCH / ...
    int32_t          steps;          // Encoder steps (unused on this board)
    uint32_t         press_duration; // Press duration in milliseconds
} control_event_t;
```

### `control_family_t` 列舉

| 值 | 意義 | 在此電路板上使用 |
|---|---|---|
| `CONTROL_FAMILY_BUTTONS` | 實體按鈕 | ✓（GPIO 35 + 2 個虛擬） |
| `CONTROL_FAMILY_SWITCH` | 4 段開關 | ✗ |
| `CONTROL_FAMILY_TOUCH` | 觸控螢幕 | ✓（主要輸入） |
| `CONTROL_FAMILY_ENCODER` | 旋轉編碼器 | ✗ |
| `CONTROL_FAMILY_POTENTIOMETER` | 類比電位器 | ✗ |

### 自訂 LVGL 事件

`control_events_init()` 會在 `lv_init()` 之後註冊三個自訂事件代碼：

| 事件代碼 | 觸發時機 |
|---|---|
| `LV_EVENT_SWITCH_PRESSED` | 位置開關被按下（未安裝） |
| `LV_EVENT_SWITCH_RELEASED` | 位置開關被放開（未安裝） |
| `LV_EVENT_POTENTIOMETER_CHANGED` | 類比值改變（未安裝） |

這些插槽是為了 BSP 介面相容性而宣告。它們在此電路板上不會觸發任何硬體事件，但必須存在，讓共用的 UI 程式碼不需要 `#ifdef` 保護就能編譯。關於畫面如何取用控制事件，請參閱 [輸入系統架構](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md)。

---

## 8. FreeRTOS 任務配置

```mermaid
graph LR
    subgraph CORE0["核心 0"]
        NET["tftNetwork\n優先權 0 / 4 KB"]
        UART["esp3d_serial_rx_task\n優先權 10 / 4 KB"]
        SOCK["esp3d_socket_*\n優先權 5 / 4-8 KB"]
    end
    subgraph CORE1["核心 1"]
        UI["tftUI (LVGL)\n優先權 15 / 12 KB"]
        STREAM["tftStream\n優先權 0 / 8 KB"]
        GCODE["esp3d_gcode_host_task\n優先權 14 / 4 KB"]
        RENDER["esp3d_rendering_rx_task\n優先權 5 / 4 KB"]
    end
    subgraph TIMERS["esp_timer (任一核心)"]
        TICK["lvgl_tick\n20 ms 週期"]
    end
```

| Task | Core | Priority | Stack |
|---|---|---|---|
| Network (`tftNetwork`) | 0 | 0 | 4 096 B |
| Serial RX | 0 | 10 | 4 096 B |
| Socket client RX | 0 | 5 | 8 192 B |
| Socket server RX | 0 | 5 | 4 096 B |
| LVGL UI (`tftUI`) | 1 | 15 | 12 288 B |
| GCode host | 1 | 14 | 4 096 B |
| Rendering RX | 1 | 5 | 4 096 B |
| Stream (`tftStream`) | 1 | 0 | 8 192 B |

> **Important:** LVGL runs exclusively on Core 1 at the highest priority. All `lv_obj_*` calls must originate from the UI task (or under `lvgl_api_lock`). See the [Screens Architecture](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) documentation for safe patterns.

No PSRAM is fitted; `STREAM_CHUNK_SIZE` falls to 1 024 B (the `< 2 MB` branch in `tasks_def.h`).

---

## 9. Flash 分割區配置

The partition table is custom, with the table itself relocated to `0xC000` (from the standard `0x8000`) to accommodate a larger bootloader area (~44 KB vs. 32 KB standard).

```
位址       名稱          類型   子類型    大小        備註
─────────────────────────────────────────────────────────────
0x01000    [bootloader]  —      —         ~44 KB      標準 ESP32 開機載入程式
0x0C000    [pt table]   —      —         —           分割區表（自訂偏移位址）
0x0D000    nvs           data   nvs       12 KB       NVS 鍵值儲存區
0x10000    otadata       data   ota        8 KB       OTA 選擇中繼資料
0x20000    app0          app    ota_0      3.1 MB     作用中的韌體槽
0x340000   app1          app    ota_1      3.1 MB     OTA 更新槽
0x660000   ui_resources  data   0x42       212 KB     LVGL 圖示／字型／主題資源
0x695000   flashfs       data   spiffs     1.42 MB    LittleFS 使用者檔案系統
```

> **No factory partition** — there is no SD card and therefore no recovery mechanism for a bricked firmware. Dual OTA (`app0` / `app1`) is the only recovery path. Flash the initial firmware with the full esptool command; subsequent updates go through the OTA mechanism.

The `ui_resources` partition is managed by the [UI Resources build pipeline](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md). The `flashfs` partition stores user configuration, macros, and language packs.

---

## 10. 建置系統

```mermaid
flowchart TD
    BOM["build_one.py\nmain()"] -->|"驗證變體名稱\n來自 VARIANTS 字典"| BV["common.py\nbuild_variant()"]
    BV -->|"--clean 旗標"| CLEAN["clean_build_dir()\nclean installer_dir()"]
    BV -->|一般建置| PREP["prepare_build_dir()\n(IDF_TARGET 標記檢查)"]
    PREP --> GEN["generate_resources()\ngenerate_resources.py\n--variant  --resolution res_480_320\n--partition-csv partitions_8mb.csv\n--build-name"]
    GEN -->|"變體二進位檔 + 偏移標頭"| BUILD["run_cmake_build()\nidf.py -B build_dir ...cmake_args... build"]
    BUILD --> SIZE["_show_size_report()\nidf.py size"]
    SIZE --> COPY["_copy_ui_resources_bin()\ninstaller/<variant>/"]
    COPY --> KIT["_package_user_resources_kit()\ninstaller/<variant>/ui_resources_kit/"]
    KIT --> MAP["generate_flash_map()\nflash_mgr.py --generate"]
```

### `common.py` 的主要函式

| 函式 | 用途 |
|---|---|
| `build_variant(config)` | 完整建置流程：clean → resources → cmake → 大小報告 → installer 複製 |
| `check_variant(config)` | 只執行 CMake `reconfigure`——驗證旗標而不編譯 |
| `generate_resources(cmake_args, build_dir)` | 從 cmake 旗標推導出 `--variant` 字串，並呼叫 `generate_resources.py` |
| `resource_variant_string(cmake_args)` | 將 cmake 旗標對應為 `{mem}mb_{transport}_{fw}` 字串（例如 `8mb_wifi_fluidnc`） |
| `build_config_name(cmake_args)` | 推導出設定名稱（不含 log 後綴）；也會以 `--build-name` 傳遞給 `generate_resources.py`，因此資源二進位檔能符合有無 log 的變體 |
| `installer_config_name(cmake_args, build_dir)` | 由 CMake 計算出的 installer 目錄名稱（`cmake/build_config_name.cmake`，會附加 log 等級 `_LOG_<LEVEL>`），自 `<build_dir>/build_config_name.txt` 讀取；在任何 configure 之前會退回使用 `build_config_name()` |
| `prepare_build_dir(build_dir)` | 寫入 `.idf_target` 標記；若目標變更則清空建置目錄 |
| `installer_dir_for(config)` | 當 `cwd == REPO_ROOT` 時回傳 `installer/<installer_config_name>/` 路徑 |

### 呼叫方式

```bash
# From the board build-scripts directory:
cd boards/dlc32_max_lcd/build_scripts

# Build a single variant
python build_one.py 8mb_wifi_fluidnc

# Build and clean first
python build_one.py 8mb_bt_grblhal --clean

# Validate cmake flags only (no compile)
python build_one.py 8mb_serial_grbl --check

# List available variants (no args)
python build_one.py
```

若要一次建置所有變體，請使用儲存庫層級的 `tools/build_scripts/build_mgr.py`，它會走訪各電路板並針對每個變體呼叫 `build_one.py`。

---

## 11. 韌體變體

所有變體都需要 `MEMORY_8_MB=ON`。電路板在 `board_config.cmake` 中強制規定此事——任何其他記憶體設定都會觸發 `FATAL_ERROR`。

WiFi 與 Bluetooth 互斥（無 PSRAM；兩個通訊堆疊無法共存）。`cmake/sanity_check.cmake` 會在設定階段強制規定此事。

```mermaid
graph TD
    ROOT["DLC32_MAX_LCD\nMEMORY_8_MB"] --> FLUIDNC["FluidNC"]
    ROOT --> GRBLHAL["grblHAL"]
    ROOT --> GRBL["grbl"]
    ROOT --> MARLIN["Marlin（前置作業）"]

    FLUIDNC --> FW["8mb_wifi_fluidnc\nWiFi + Socket 用戶端 + MDNS + Lua"]
    FLUIDNC --> FB["8mb_bt_fluidnc\nBT 序列 + BLE"]
    FLUIDNC --> FBS["8mb_bt_serial_fluidnc\n僅 BT 序列"]
    FLUIDNC --> FBLE["8mb_bt_ble_fluidnc\n僅 BLE"]
    FLUIDNC --> FS["8mb_serial_fluidnc\n僅 UART2"]

    GRBLHAL --> GW["8mb_wifi_grblhal\nWiFi + Socket 用戶端 + MDNS"]
    GRBLHAL --> GB["8mb_bt_grblhal\nBT 序列 + BLE"]
    GRBLHAL --> GBS["8mb_bt_serial_grblhal\n僅 BT 序列"]
    GRBLHAL --> GBLE["8mb_bt_ble_grblhal\n僅 BLE"]
    GRBLHAL --> GS["8mb_serial_grblhal\n僅 UART2"]

    GRBL --> GRBLSERIAL["8mb_serial_grbl\n僅 UART2"]
    MARLIN --> MS["8mb_serial_marlin\n僅 UART2"]
```

### 變體功能矩陣

| 變體 | 韌體 | 無線 | UART2 | Socket 用戶端 | MDNS | Lua |
|---|---|---|---|---|---|---|
| `8mb_wifi_fluidnc` | FluidNC | WiFi | ✓ | ✓ | ✓ | ✓ |
| `8mb_bt_fluidnc` | FluidNC | BT+BLE | ✓ | ✗ | ✗ | ✗ |
| `8mb_bt_serial_fluidnc` | FluidNC | BT SPP | ✓ | ✗ | ✗ | ✗ |
| `8mb_bt_ble_fluidnc` | FluidNC | BLE | ✓ | ✗ | ✗ | ✗ |
| `8mb_serial_fluidnc` | FluidNC | 無 | ✓ | ✗ | ✗ | ✗ |
| `8mb_wifi_grblhal` | grblHAL | WiFi | ✓ | ✓ | ✓ | ✗ |
| `8mb_bt_grblhal` | grblHAL | BT+BLE | ✓ | ✗ | ✗ | ✗ |
| `8mb_bt_serial_grblhal` | grblHAL | BT SPP | ✓ | ✗ | ✗ | ✗ |
| `8mb_bt_ble_grblhal` | grblHAL | BLE | ✓ | ✗ | ✗ | ✗ |
| `8mb_serial_grblhal` | grblHAL | 無 | ✓ | ✗ | ✗ | ✗ |
| `8mb_serial_grbl` | grbl | 無 | ✓ | ✗ | ✗ | ✗ |
| `8mb_serial_marlin` | Marlin | 無 | ✓ | ✗ | ✗ | ✗ |

`8mb_serial_marlin`（`TARGET_FW_MARLIN=ON`、`SERIAL_SERVICE`、`TFT_UI_SERVICE`、`TFT_TOUCH_SERVICE`、`UPDATE_SERVICE`）是 a14 中新增的 3D 印表機／Marlin 前置作業的建置目標（請參閱 [UI_Framework_&_Screens.md](UI_Framework_and_Screens.md) 與 [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md)）。

> **沒有出廠變體。** `variants.py` 中的 `FACTORY_VARIANTS = {}`。此電路板沒有 SD 卡，因此未實作出廠程式救援功能。

---

## 12. sdkconfig 變體

五個 sdkconfig defaults 檔案涵蓋五種無線組合。建置系統會在 `board_config.cmake` 中依作用中的 `BT_SERVICE` / `WIFI_SERVICE` 旗標選擇適當的檔案。該檔案只會在**第一次**設定時套用（當建置目錄中尚無 `sdkconfig` 檔案時）；後續的設定會保留任何 `menuconfig` 的變更。

| 檔案 | 套用時機 |
|---|---|
| `sdkconfig.8mb.wifi` | `WIFI_SERVICE=ON` |
| `sdkconfig.8mb.bt` | `BT_SERVICE=ON` 且 `BT_SERIAL_SERVICE` 與 `BT_BLE_SERVICE` 皆為 ON |
| `sdkconfig.8mb.bt_serial` | `BT_SERVICE=ON`、`BT_SERIAL_SERVICE=ON`、`BT_BLE_SERVICE=OFF` |
| `sdkconfig.8mb.bt_ble` | `BT_SERVICE=ON`、`BT_BLE_SERVICE=ON`、`BT_SERIAL_SERVICE=OFF` |
| `sdkconfig.8mb.serial` | WiFi 與 BT 皆未啟用 |

所有 sdkconfig 共用以下主要設定：

| 設定 | 值 |
|---|---|
| `IDF_TARGET` | `esp32` |
| `CONFIG_ESPTOOLPY_FLASHSIZE` | `8MB` |
| `CONFIG_ESPTOOLPY_FLASHFREQ` | `80m` |
| `CONFIG_ESPTOOLPY_FLASHMODE` | `dio` |
| `CONFIG_PARTITION_TABLE_CUSTOM_FILENAME` | `boards/dlc32_max_lcd/partitions_8mb.csv` |
| `CONFIG_PARTITION_TABLE_OFFSET` | `0xC000` |
| `CONFIG_COMPILER_OPTIMIZATION_SIZE` | `y` |

---

## 13. 與其他電路板的主要差異

| 功能 | DLC32 MAX LCD | PiBot Pendant v1.0 | ESP32-3248S035C |
|---|---|---|---|
| SoC | ESP32（Xtensa） | ESP32（Xtensa） | ESP32 |
| 快閃記憶體 | 8 MB（無 PSRAM） | 4 MB 或 8 MB（無 PSRAM） | 4 MB |
| 顯示器 | 320×480 SPI ST7796，直向 | 240×320 SPI ILI9341 | 320×480 SPI ST7796，直向 |
| 觸控 | FT6336U（電容式） | FT6336U（電容式） | GT911（電容式） |
| 實體按鈕 | 1 | 3 | ✗（僅觸控） |
| 編碼器 | ✗ | ✓ | ✗ |
| 電位器 | ✗ | ✓ | ✗ |
| SD 卡 | ✗ | ✓ | ✓ |
| 出廠程式 | ✗ | ✓ | ✓ |
| 蜂鳴器 | ✗（僅有焊盤） | ✓ | ✗ |
| BT + WiFi 共存 | ✗ | ✗（無 PSRAM） | ✗ |
| WiFi 備援模式 | 僅 STA（無 AP） | STA 並可退回 AP | STA 並可退回 AP |
| 主機名稱 | `DLC32-MAX-LCD` | `ESP3D-TFT` | 依電路板而異 |
| LVGL 緩衝區 | 單一／8 行 | 單一／可設定 | 單一／可設定 |

### WiFi 備援行為

此電路板設定 `ESP3D_FALLBACK_MODE="1"`（連線失敗時留在 `wifi_sta`），而非預設的 AP 備援。這意味著 WiFi 連線失敗時，Pendant 會維持在 STA 模式，使用者需透過[連線狀態畫面](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md)手動重新連線。

---

## 相關文件

- [硬體 — PiBot CNC 吊掛式操作盒](https://github.com/luc-github/ESP3D-X/blob/main/docs/hardware/pibot-cnc-pendant-hardware-documentation.md)
- [顯示驅動程式架構](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)
- [畫面架構](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)
- [畫面切換流程](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md)
- [輸入系統](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md)
- [連線管理](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md)
- [UI 資源開發](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md)
- [UI 資源指南](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md)
- [記憶體限制](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)
- [功能資源矩陣](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md)
- [esp3d\_log 指南](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md)
