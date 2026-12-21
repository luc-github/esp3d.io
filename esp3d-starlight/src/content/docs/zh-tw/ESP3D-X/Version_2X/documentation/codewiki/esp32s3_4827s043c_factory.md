---
title: "esp32s3_4827s043c_factory"
---

# esp32s3_4827s043c_factory

`esp32s3_4827s043c_factory` 模組是 ESP32-S3 4827S043C 電板的**出廠／救援分割區應用程式**——一塊採用 ILI9485 RGB 控制器與 GT911 I2C 觸控 IC 的 4.3 吋電容式觸控顯示面板。它提供一個獨立自主、可用觸控操作的韌體救援選單，能夠直接從 microSD 卡重新燒錄主應用程式的 OTA 分割區以及 `ui_resources` 資料分割區。由於此電板版本出貨時沒有實體按鈕、沒有蜂鳴器，也沒有旋轉編碼器（所有引腳皆為 `GPIO_NUM_NC`），因此所有導覽完全由繪製在顯示畫面底部的三個虛擬螢幕按鈕區域來驅動。

---

## 目錄

1. [模組在系統中的位置](#1-模組在系統中的位置)
2. [硬體環境](#2-硬體脈絡)
3. [模組架構](#3-模組架構)
4. [出廠應用程式（`Factory/main/`）](#4-出廠應用程式factorymain)
   - 4.1 [初始化順序](#41-初始化順序)
   - 4.2 [OTA 備份還原](#42-ota-備份還原)
   - 4.3 [選單系統](#43-選單系統)
   - 4.4 [觸控導覽](#44-觸控導覽)
   - 4.5 [韌體燒錄動作](#45-韌體燒錄動作)
   - 4.6 [資源燒錄動作](#46-資源燒錄動作)
   - 4.7 [快照子系統（選配）](#47-快照子系統選用)
5. [圖形層（`gfx.c`）](#5-圖形層gfxc)
6. [週邊驅動程式](#6-週邊驅動程式)
   - 6.1 [觸控 — GT911（I2C）](#61-觸控--gt911i2c)
   - 6.2 [SD 卡（SPI）](#62-sd-卡spi)
   - 6.3 [按鈕](#63-按鈕)
   - 6.4 [蜂鳴器](#64-蜂鳴器)
   - 6.5 [旋轉編碼器](#65-旋轉編碼器)
   - 6.6 [記錄開關（`factory_log.h`）](#66-日誌閘門factory_logh)
7. [電板支援套件（`components/bsp/`）](#7-開發板支援套件componentsbsp)
   - 7.1 [顯示器初始化 — ILI9485 RGB](#71-顯示器初始化--ili9485-rgb)
   - 7.2 [VSYNC 同步刷新](#72-vsync-synchronized-flush)
   - 7.3 [LVGL 初始化](#73-lvgl-初始化)
   - 7.4 [觸控讀取回呼](#74-觸控讀取回呼)
   - 7.5 [自訂控制項事件](#75-自訂控制事件)
8. [建置系統（`build_scripts/`）](#8-建置系統build_scripts)
9. [Flash 對映與 OTA 佈局](#9-燒錄映射與-ota-佈局)
10. [資料流程圖](#10-資料流程圖)
11. [相關模組](#11-相關模組)

---

## 1. 模組在系統中的位置

本模組是 `esp32s3_4827s043c` 電板目標的**子模組**，也是構成完整電板套件的三個子模組之一：

```mermaid
graph TD
    esp32s3_4827s043c["esp32s3_4827s043c<br/>（電板根節點）"]
    esp32s3_4827s043c_factory["esp32s3_4827s043c_factory<br/>（本模組 - Factory/main/）"]
    esp32s3_4827s043c_bsp["esp32s3_4827s043c_bsp<br/>（components/bsp/）"]
    esp32s3_4827s043c_build["esp32s3_4827s043c_build_scripts<br/>（build_scripts/）"]

    esp32s3_4827s043c --> esp32s3_4827s043c_factory
    esp32s3_4827s043c --> esp32s3_4827s043c_bsp
    esp32s3_4827s043c --> esp32s3_4827s043c_build
```

The factory app is **separate from the main firmware**. It resides in the ESP32-S3's `factory` OTA partition and is entered only via the software `[ESP444]FACTORY` trigger issued by the main firmware (see `esp444.cpp`). There is no custom bootloader hook on this board — the board has no physical button to hold during power-on, so `ENABLE_CUSTOM_BOOT_LOADER` is `OFF` in `CMakeLists.txt`. The main firmware itself saves the OTA partition state before switching the boot target.

Contrast with boards that **do** have a custom bootloader hook (e.g. `pibot_pendant_v1_0`, `ESP32_S3_WROOM_CAM`), where the user can hold a physical button at power-on to enter recovery — see [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md).

---

## 2. 硬體脈絡

| Feature | Value |
|---|---|
| SoC | ESP32-S3 (dual-core Xtensa LX7, 240 MHz) |
| Display panel | ILI9485 — 480 × 272 physical (RGB parallel) |
| Logical orientation | 90° rotated → 272 × 480 portrait canvas |
| Touch IC | Goodix GT911 (capacitive, I2C) |
| Physical buttons | **None** — all `GPIO_NUM_NC` |
| Rotary encoder | **None** — all `GPIO_NUM_NC` |
| Buzzer | **None** — `GPIO_NUM_NC` |
| SD card | SPI (dedicated SPI host) |
| PSRAM | Yes — LVGL draw buffers allocated in SPIRAM |

The panel is physically mounted at 90° inside the enclosure. The `gfx` coordinate system treats the screen as **272 px wide × 480 px tall** (portrait). All layout constants in `main.c` are scaled from a 320 × 480 reference (other boards such as `esp32_3248s035r`) by a factor of `272/320 ≈ 0.85`. Border and outline pixel-thickness values (1–2 px insets) are left unscaled.

---

## 3. 模組架構

```mermaid
graph TB
    subgraph Factory["工廠應用 - Factory/main/"]
        main["main.c<br/>（app_main、選單、動作）"]
        gfx["gfx.c<br/>（像素繪製、快照）"]
        touch["touch.c<br/>（GT911 輪詢）"]
        sdcard["sdcard.c<br/>（SPI 掛載／卸載）"]
        buttons["buttons.c<br/>（GPIO 輸入、去彈跳）"]
        buzzer["buzzer.c<br/>（位元翻轉蜂鳴）"]
        encoder["encoder.c<br/>（PCNT 正交編碼）"]
        flog["factory_log.h<br/>（日誌開關）"]
    end

    subgraph BSP["板級支援套件 - components/bsp/"]
        board_init["board_init.c<br/>（board_init、init_lvgl 等）"]
        ctrl_event["control_event.h<br/>（control_event_t）"]
        ctrl_types["control_types.c<br/>（control_events_init）"]
    end

    subgraph HW_Drivers["共用硬體驅動程式 - hardware/common/drivers/"]
        gt911["touch_gt911"]
        bus_i2c["bus_i2c"]
        ili9485["disp_ili9485<br/>（RGB 並行）"]
        backlight["disp_backlight"]
    end

    subgraph ESP_IDF["ESP-IDF API"]
        ota["esp_ota_ops"]
        flash["esp_flash / esp_partition"]
        fat["esp_vfs_fat + sdspi"]
        pcnt["driver/pulse_cnt"]
        lcd["esp_lcd（RGB 面板）"]
    end

    main --> gfx
    main --> touch
    main --> sdcard
    main --> buttons
    main --> buzzer
    main --> encoder
    main --> flog

    touch --> gt911
    touch --> bus_i2c
    gfx --> ili9485

    board_init --> ili9485
    board_init --> backlight
    board_init --> gt911
    board_init --> bus_i2c
    board_init --> ctrl_types
    ctrl_types --> ctrl_event

    ili9485 --> lcd
    gt911 --> bus_i2c
    sdcard --> fat
    encoder --> pcnt
    main --> ota
    main --> flash
```

---

## 4. 出廠應用程式（`Factory/main/`）

### 4.1 初始化順序

`app_main()` 在進入主事件迴圈之前會執行下列啟動順序：

```mermaid
flowchart TD
    A["app_main()"] --> B["factory_log_silence_sd_stack()"]
    B --> C["restore_otadata_from_backup()"]
    C --> D["ili9485_init()"]
    D --> E{初始化成功？}
    E -- 否 --> ABORT["abort()"]
    E -- 是 --> F["ili9485_backlight(true) + gfx_init()"]
    F --> G["buttons_init()"]
    G --> H["encoder_init()"]
    H --> I["touch_init()"]
    I --> J["buzzer_init()"]
    J --> K["偵測分割區<br/>（has_app1？）"]
    K --> L["建立選單項目"]
    L --> M["probe_sd_files()"]
    M --> N["draw_menu()"]
    N --> O{ENABLE_SNAPSHOT？}
    O -- 是 --> P["gpio_config GPIO0<br/>（BOOT 按鈕 = 快照觸發）"]
    O -- 否 --> Q
    P --> Q["主事件迴圈"]
```

On this board, `buttons_init()`, `buzzer_init()`, and `encoder_init()` all detect `GPIO_NUM_NC` pins and return immediately without configuring any GPIO. The display and touch are the only active peripherals.

### 4.2 OTA 備份還原

The main firmware (see `esp444.cpp`) writes a backup of the two OTA data entries to a reserved 4 KB sector **before** switching the boot partition to `factory`. This backup lives at `OTADATA_BACKUP_OFFSET = 0xB000`, safely between the bootloader end and the partition table at `0xC000`. A 32-bit magic word (`0xAA55AA55`) at `+0x40` marks a valid backup.

`restore_otadata_from_backup()` runs at the very start of `app_main()`, before any display or peripheral initialization. The algorithm is:

```mermaid
flowchart TD
    R1["讀取 BACKUP+0x40 的 magic 值"] --> R2{magic == 0xAA55AA55?}
    R2 -- 否 --> R_SKIP["回傳 false"]
    R2 -- 是 --> R3["從 OTADATA_BACKUP_OFFSET<br/>讀取 2 筆 32 位元組的項目"]
    R3 --> R4{兩筆項目都是 0xFF?}
    R4 -- 是 --> CLEAR["抹除備份磁區 → 返回"]
    R4 -- 否 --> R5["抹除 OTADATA 磁區<br/>（0x10000 + 0x11000）"]
    R5 --> R6["將非空項目<br/>寫回 OTADATA"]
    R6 --> CLEAR
    CLEAR["抹除 OTADATA_BACKUP_OFFSET<br/>（避免重複還原）"]
```

> **重要限制：** `esp_flash_erase_region(NULL, 0xB000, …)` 指向第一個 VFS 分割區以下的位址。ESP-IDF 預設的 `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ABORTS` 會拒絕此操作。出廠版的 `sdkconfig` 必須設定 `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`。這是刻意為之——出廠應用程式是具有直接 flash 存取權限的 privilegi 救援工具。

當將此電板移植到新的 flash 佈局時，必須重新計算 `OTADATA_BACKUP_OFFSET`，並使其與主韌體中的 `esp444.cpp` 保持同步。

### 4.3 選單系統

選單是在啟動時建立、以靜態方式配置的 `menu_item_t` 結構陣列：

```c
typedef struct {
    const char *label;
    menu_action_t action;
    uint16_t color;    /* text color when not selected */
} menu_item_t;
```

可用的動作（`menu_action_t`）：

| 動作 | 說明 |
|---|---|
| `MENU_ACTION_BOOT_APP0` | 將啟動分割區設為 `app0` 並重新啟動 |
| `MENU_ACTION_BOOT_APP1` | 將啟動分割區設為 `app1` 並重新啟動（僅在 `app1` 存在時顯示） |
| `MENU_ACTION_SD_UPDATE_APP0` | 從 SD 將 `esp3dfw.bin` 刷入 `app0` |
| `MENU_ACTION_SD_UPDATE_APP1` | 從 SD 將 `esp3dfw.bin` 刷入 `app1`（若 `app1` 存在） |
| `MENU_ACTION_SD_UPDATE_RES` | 從 SD 將 `ui_resources.bin` 刷入 `ui_resources` 分割區 |

SD 卡會在啟動時進行偵測，並在任何燒錄失敗的操作後重新偵測（`probe_sd_files()`）。當卡片上偵測到對應的 `.bin` 檔案時，標題列區域會顯示 SD 指示標籤 `FW`（綠色）與 `RES`（青色）。

選單導覽函式：

- `menu_select(index)` — 移動選取位置，重新繪製舊的與新的高亮項目，並清除任何作用中的狀態訊息。
- `menu_move(direction)` — 環繞式導覽（`+1` / `-1`），會呼叫 `menu_select`。
- `execute_selected_action()` — 派送目前反白的動作。

版面配置常數已依 272 × 480 邏輯畫布進行縮放（相對於 320 × 480 參考電板為 × 0.85）：

| 常數 | 值 | 用途 |
|---|---|---|
| `MENU_START_Y` | 94 | 第一個選單項目的 Y 座標 |
| `MENU_ITEM_H` | 34 | 每個項目的高度 |
| `MENU_PAD_X` | 20 | 水平內距 |
| `STATUS_Y` | `SCREEN_HEIGHT − 28 − BTN_HINT_H` | 狀態文字的 Y 座標 |
| `BTN_HINT_H` | `2×22 + 9 = 53` | 虛擬按鈕列的高度 |

螢幕版面由上至下：

```
┌──────────────────────────────────┐  ← y=0
│  "Recovery vX.Y"  (header)       │
│  ──────────────────────────────  │  ← y=40
│  Active: app0          SD: FW RES│  ← y=45 / y=68
│  ──────────────────────────────  │  ← y=88
│  [ Boot app0              ]      │  ← MENU_START_Y=94
│  [ SD -> app0             ]      │
│  [ SD -> resources        ]      │
│  ──────────────────────────────  │
│  Power off to cancel (status)    │  ← STATUS_Y
│  ══════════════════════════════  │  ← BTN_HINT_BASE_Y
│    ▲        ▼         ✓          │  ← virtual button bar
└──────────────────────────────────┘  ← y=479
```

### 4.4 觸控導覽

由於不存在實體按鈕，螢幕底部會繪製三個**虛擬按鈕區域**。每個區域佔據整個按鈕列的高度與螢幕寬度的三分之一，使實際可點擊目標遠大於繪製出的圓形圖示。

```mermaid
flowchart LR
    subgraph Bar["虛擬按鈕列 - BTN_HINT_BASE_Y 至 SCREEN_HEIGHT"]
        B1["行 0 .. col_w-1<br/>▲ 上（BTN_1）"]
        B2["行 col_w .. 2×col_w-1<br/>▼ 下（BTN_2）"]
        B3["行 2×col_w .. SCREEN_WIDTH<br/>✓ 確認（BTN_3）"]
    end
```

`touch_hint_hit_test(x, y)` 會將觸控座標對應為 `BTN_1 / BTN_2 / BTN_3 / BTN_NONE`。位於 `BTN_HINT_BASE_Y` 上方的觸控一律回傳 `BTN_NONE`。

主迴圈中的觸控輸入使用邊緣偵測（`touch_was_pressed` 旗標），只在按壓的上升緣觸發：

```mermaid
sequenceDiagram
    participant ML as 主迴圈
    participant Touch as touch_read()
    participant HitTest as touch_hint_hit_test()
    participant GFX as gfx / 蜂鳴器
    participant Dispatch as dispatch_button()

    ML->>Touch: 輪詢
    Touch-->>ML: pressed=true, x, y
    ML->>HitTest: 命中測試 (x, y)
    HitTest-->>ML: vbtn (BTN_1/2/3)
    ML->>GFX: draw_button_hint_pressed(vbtn)
    ML->>GFX: buzzer_beep_short() - 在此開發板上為空操作
    ML->>ML: vTaskDelay 80 ms
    ML->>GFX: draw_button_hints() - 還原顏色
    ML->>Dispatch: dispatch_button(vbtn)
```

`dispatch_button()` is the single unified handler for both physical buttons (when present on other boards) and virtual touch buttons:

| Button | Action |
|---|---|
| `BTN_1` | `menu_move(-1)` — scroll up |
| `BTN_2` | `menu_move(+1)` — scroll down |
| `BTN_3` | `execute_selected_action()` — confirm |

### 4.5 韌體燒錄動作

`action_sd_update(target_label)` flashes `esp3dfw.bin` from the SD card to the named OTA partition using the standard ESP-IDF OTA API:

```mermaid
flowchart TD
    A["action_sd_update(label)"] --> B["esp_partition_find_first → target_part"]
    B --> C{找到？}
    C -- 否 --> ERR1["show_status：找不到分割區"]
    C -- 是 --> D["sdcard_mount()"]
    D --> E{OK？}
    E -- 否 --> ERR2["show_status：沒有 SD 卡！"]
    E -- 是 --> F["fopen(FW_FILENAME)"]
    F --> G{檔案存在？}
    G -- 否 --> ERR3["show_status：沒有 esp3dfw.bin"]
    G -- 是 --> H["fseek → 取得檔案大小並驗證"]
    H --> I{大小有效？}
    I -- 否 --> ERR4["show_status：大小無效"]
    I -- 是 --> J["draw_flashing_screen()"]
    J --> K["esp_ota_begin()"]
    K --> L["讀取＋寫入迴圈（每次 1 KB）<br/>百分比變化時呼叫 draw_progress()"]
    L --> M["esp_ota_end()"]
    M --> N["esp_ota_set_boot_partition()"]
    N --> O["將 esp3dfw.bin 重新命名為 esp3dfw.ok"]
    O --> P["sdcard_unmount()"]
    P --> Q["vTaskDelay 2 s → esp_restart()"]
    L -- 讀寫錯誤 --> FAIL["esp_ota_abort()<br/>重新命名為 esp3dfw.bad<br/>probe_sd_files() + draw_menu()"]
```

燒錄成功後，來源檔案會在 SD 卡上被重新命名為 `esp3dfw.ok`；失敗時則變為 `esp3dfw.bad`。這讓操作人員不必取出記憶卡，就能區分燒錄成功與否。

### 4.6 資源燒錄動作

`action_sd_update_res()` 會將 SD 卡上的 `ui_resources.bin` 寫入 `ui_resources` 資料分割區。與韌體燒錄不同，它直接使用 `esp_partition_erase_range` + `esp_partition_write`（不使用 OTA handle），因為 `ui_resources` 是原始資料分割區，而非 OTA 應用程式槽。

二進位檔以 16 位元組的建置標頭（`"ESP3"` + 12 字元的變體字串）開頭，由 `generate_resources.py` 產生。工廠應用程式會讀取並記錄此標頭，以協助診斷變體不符的問題，但不會因不符而阻擋燒錄——操作人員應事先確認二元檔是否正確。

燒錄後，檔案會依與韌體燒錄相同的慣例，重新命名為 `ui_resources.ok` 或 `ui_resources.bad`。

### 4.7 快照子系統（選用）

當編譯時定義了 `ENABLE_SNAPSHOT`，按下 `GPIO0`（ESP32-S3 的 `BOOT` 按鈕，模組上實體必定存在）會觸發將整個畫面擷取到 SD 卡：

```mermaid
flowchart TD
    A["snapshot_check()"] --> B{GPIO0 為低電位？}
    B -- 否 --> SKIP["立即返回"]
    B -- 是 --> C["vTaskDelay 50 ms 去抖動"]
    C --> D{仍為低電位？}
    D -- 否 --> SKIP
    D -- 是 --> E["snapshot_take()"]
    E --> F["sdcard_mount()"]
    F --> G["snap_find_next_number()<br/>（掃描 snap000.raw .. snap999.raw）"]
    G --> H["gfx_snapshot_begin(snapNNN.raw)"]
    H --> I{處在燒錄作業中？}
    I -- 是 --> J["draw_flashing_screen() + draw_progress()"]
    I -- 否 --> K["draw_menu() + show_status()"]
    J --> L["gfx_snapshot_end()"]
    K --> L
    L --> M["等待 GPIO0 放開 + 去抖動"]
```

The raw file format is: `uint32_t width` + `uint32_t height` (little-endian) followed by native RGB565 pixels in row-major order. A companion Python tool `snap2png.py` (found in other boards' `Factory/tools/raw2png/`) converts these files to PNG. This board's factory app does not currently ship that tool, but the file format is identical.

Snapshot checks are placed at strategic points in the flash loop (once per progress percent) and at the result screen, so the full flash operation can be captured visually.

---

## 5. 圖形層（`gfx.c`）

The GFX layer is a lightweight, stateless drawing API that operates on a single `uint16_t line_buf[SCREEN_WIDTH]` static line buffer. All drawing is done line by line to minimise stack and heap usage on the memory-constrained ESP32-S3.

```mermaid
graph LR
    caller["main.c<br/>draw_* 函式"]
    gfx_api["gfx.c API<br/>gfx_clear, gfx_hline, gfx_vline,<br/>gfx_rect, gfx_fill_rect,<br/>gfx_draw_char, gfx_draw_string"]
    gfx_flush_int["gfx_flush() - 內部封裝"]
    ili9485_flush["ili9485_flush()<br/>(SPI → 面板)"]
    snap_write["snap_write()<br/>(SD 卡像素寫入器)"]

    caller --> gfx_api
    gfx_api --> gfx_flush_int
    gfx_flush_int --> ili9485_flush
    gfx_flush_int -.->|"僅限 ENABLE_SNAPSHOT"| snap_write
```

所有像素資料在傳輸前都會經過位元組交換（ILI9485 在 SPI 上期望 big-endian 的 RGB565）。`snap_write()` 在寫入 SD 卡快照檔時會將位元組交換回原生的 RGB565，並為每一列 seeks 至正確的檔案偏移位置。

**GFX API 摘要：**

| 函式 | 說明 |
|---|---|
| `gfx_init()` | 在此開發板上為空操作（保留的 hook） |
| `gfx_clear(color)` | 逐列以單一顏色填滿整個螢幕 |
| `gfx_hline(x, y, w, color)` | 水平線，裁剪至螢幕邊界 |
| `gfx_vline(x, y, h, color)` | 垂直線（每列輸出單一像素） |
| `gfx_rect(x, y, w, h, color)` | 外框矩形（四次呼叫水平／垂直線） |
| `gfx_fill_rect(x, y, w, h, color)` | 實心矩形，逐列繪製 |
| `gfx_draw_char(x, y, c, fg, bg)` | 取自 `font8x16` 的 8 × 16 點字字形 |
| `gfx_draw_string(x, y, str, fg, bg)` | 透過重複呼叫 `gfx_draw_char` 繪製字串 |
| `gfx_snapshot_begin(filepath)` | 開啟 `.raw` 檔案、寫入 8 位元組標頭、預先填黑 |
| `gfx_snapshot_end()` | 輸出緩衝並關閉快照檔 |
| `gfx_snapshot_is_capturing()` | 擷取進行中時回傳 `true` |

---

## 6. 週邊驅動程式

### 6.1 觸控 — GT911（I2C）

`touch.c` 是共用元件 `hardware/common/drivers/touch_gt911` 的薄封裝——與主韌體 BSP 使用的是同一個驅動程式。此處並未重新實作；共用驅動程式負責 I2C 通訊、來自 `hw_config.h` 的座標交換／反轉旗標，以及從 GT911 裝置暫存器自動偵測面板的原生最大座標。

```c
typedef struct {
    bool    pressed;
    int16_t x;      /* display pixel column */
    int16_t y;      /* display pixel row   */
} touch_point_t;
```

`touch_read()` 呼叫 `touch_gt911_read()` 並直接複製結果。不需要額外縮放座標，因為 GT911 驅動程式已在內部套用交換／反轉旗標。

### 6.2 SD 卡（SPI）

`sdcard.c` 透過 `esp_vfs_fat_sdspi_mount()` 將 SD 卡掛載於 `/sdcard`。它在卸載／重新掛載的循環之間維持 SPI 匯流排的初始化狀態，以避免與 TFT 的 SPI 週邊衝突——`sdcard_unmount()` 中刻意不呼叫 `spi_bus_free()`。匯流排只初始化一次（由 `spi_bus_inited` 旗標把關）。

SD 卡根目錄預期的檔案：

| 檔案名稱 | 用途 | 燒錄後重新命名 |
|---|---|---|
| `esp3dfw.bin` | 主韌體二元檔 | → `esp3dfw.ok`（成功）／`esp3dfw.bad`（失敗） |
| `ui_resources.bin` | UI 資源分割區映像檔 | → `ui_resources.ok`／`ui_resources.bad` |

### 6.3 按鈕

`buttons.c` 實作帶 50 ms 去抖動的 GPIO 輪詢。在此開發板上，三個按鈕引腳都是 `GPIO_NUM_NC`，因此 `buttons_init()` 會偵測到全為零的 `pin_mask` 並完全跳過 `gpio_config()`。`button_wait_press(timeout_ms)` 每 20 ms 輪詢一次，逾時時回傳 `BTN_NONE`。這段程式碼在結構上與 `pibot_pendant_v1_0` 完全相同，因此若此開發板變體日後焊接了實體按鈕，也能原封不動地運作。

### 6.4 蜂鳴器

`buzzer.c` 使用位元翻轉（bit-bang）方式產生 2700 Hz 方波，持續 40 ms（`buzzer_beep_short()`）。在此開發板上 `BUZZER_PIN == GPIO_NUM_NC`；`buzzer_init()` 與 `buzzer_beep_short()` 都會在 `GPIO_IS_VALID_GPIO()` 檢查之後立即返回。`main.c` 中的呼叫點並未加上條件判斷——無論開發板是否具備此能力，它們都維持不變。

### 6.5 旋轉編碼器

`encoder.c` 使用 ESP32-S3 的 PCNT 週邊進行正交解碼（每段定位 4 個脈衝、1000 ns 突波濾波）。`encoder_init()` 會檢查 `ENCODER_A_PIN` 與 `ENCODER_B_PIN` 的 `GPIO_IS_VALID_GPIO()`，當兩者皆為 `GPIO_NUM_NC` 時完全跳過 PCNT 設定。`s_initialized` 為 false 時，`encoder_read()` 回傳 `0`。主迴圈每約 100 ms 輪詢一次編碼器（由 `button_wait_press(100)` 控制）。

### 6.6 日誌閘門（`factory_log.h`）

工廠應用程式使用獨立於主 sdkconfig 日誌等級之外的編譯期日誌閘門：

```c
#if FACTORY_LOG_LEVEL
#define FACTORY_LOGD(tag, fmt, ...) ESP_LOGI(tag, fmt, ##__VA_ARGS__)
#else
#define FACTORY_LOGD(tag, fmt, ...) do {} while (0)
#endif
```

`FACTORY_LOG_LEVEL` 由 `Factory/CMakeLists.txt` 中的 `ENABLE_FACTORY_DEBUG_LOG` 選項設定。警告（`ESP_LOGW`）與錯誤（`ESP_LOGE`）不受此閘門影響，一律為啟用狀態。

`factory_log_silence_sd_stack()`——在 `app_main()` 最開始時呼叫——會透過 `esp_log_level_set()` 抑制 `sdmmc`、`vfs_fat_sdmmc`、`sdspi`、`fatfs` 及相關標籤的繁雜執行期日誌。這與套用在開機初期 IDF 訊息上的 sdkconfig 層級抑制不同（那些訊息在 `app_main()` 執行之前就已發出，因此無法在執行期抑制）。

---

## 7. 開發板支援套件（`components/bsp/`）

BSP 由**主韌體**使用，而非工廠應用程式（後者使用 §6 所述自身精簡的週邊驅動程式）。在此記錄是因為它定義了此開發板的標準硬體設定。

### 7.1 顯示器初始化 — ILI9485 RGB

`board_init()` 依下列順序初始化系統：

```mermaid
flowchart TD
    board_init --> A1["activity_manager_init()"]
    A1 --> A2["backlight_configure() + backlight_set(0)"]
    A2 --> A3["disp_ili9485_configure()"]
    A3 --> A4["init_touch_controller()"]
    A4 --> A5["init_lvgl()"]
    A5 --> A6["backlight_set(BACKLIGHT_DEFAULT_LEVEL_PCT)"]
    A6 --> A7["control_events_init()"]
```

The ILI9485 is driven via the ESP-IDF `esp_lcd_rgb_panel` API through the shared `disp_ili9485` driver from `hardware/drivers_video_rgb/`. See [display_rgb_drivers.md](display_rgb_drivers.md) for driver-level details.

### 7.2 VSYNC-Synchronized Flush

The RGB panel shares a single frame buffer between the CPU and the display controller. To eliminate tearing, the LVGL flush callback synchronises with the panel's VSYNC interrupt using a pair of FreeRTOS binary semaphores:

```mermaid
sequenceDiagram
    participant LVGL as LVGL 渲染任務（核心 1）
    participant Flush as lvgl_flush_cb()
    participant ISR as disp_on_vsync_event() [ISR]

    LVGL->>Flush: 觸發 flush 回呼
    Flush->>Flush: 選擇性的快照寫入（ENABLE_SNAPSHOT）
    Flush->>Flush: RGB565 位元組交換（DISPLAY_SWAP_COLOR_FLAG）
    Flush->>ISR: xSemaphoreGive(sem_gui_ready)
    ISR->>Flush: xSemaphoreGive(sem_vsync_end)－於 VSYNC 時觸發
    Flush->>LVGL: esp_lcd_panel_draw_bitmap()
    Flush->>LVGL: lv_display_flush_ready()
```

`sem_gui_ready` 通知 ISR CPU 算繪已完成；`sem_vsync_end` 通知 flush callback VSYNC 已觸發，可以安全地將緩衝區推送到面板。

### 7.3 LVGL 初始化

`init_lvgl()` 會執行以下設定：

1. 呼叫 `lv_init()`
2. 建立 `sem_vsync_end` 與 `sem_gui_ready` 兩個號誌（semaphore）
3. 註冊 `disp_on_vsync_event` 作為 RGB 面板的 VSYNC 回呼
4. 在 `DISPLAY_WIDTH_PX × DISPLAY_HEIGHT_PX` 建立 LVGL 顯示物件
5. 從 **SPIRAM**（`MALLOC_CAP_SPIRAM`）配置一個或兩個繪圖緩衝區
6. 設定 `LV_COLOR_FORMAT_RGB565`、部分渲染模式（partial render mode）與 `lvgl_flush_cb`
7. 啟動 LVGL tick 的 `esp_timer`（週期：`LVGL_TICK_PERIOD_MS`）
8. 建立並註冊 GT911 觸控輸入裝置，輪詢週期為 10 ms

### 7.4 觸控讀取回呼

`touch_read_cb()` 會依據相對於 `touch_gt911_get_x_max()` / `touch_gt911_get_y_max()` 的比例，將 GT911 的原生座標對應為顯示器像素座標，然後將結果以 `LV_INDEV_STATE_PRESSED` 或 `LV_INDEV_STATE_RELEASED` 轉傳給 LVGL。

它也會與**活動管理器**整合：第一次觸控若是用來將顯示器從螢幕逾時休眠中喚醒，該次觸控會被消耗於喚醒事件而不會轉傳給 LVGL，以避免誤觸發 UI。

### 7.5 自訂控制事件

`control_events_init()` 使用 `lv_event_register_id()` 註冊三個主機板專屬的 LVGL 事件代碼：

| 符號 | 角色 |
|---|---|
| `LV_EVENT_SWITCH_PRESSED` | 實體開關按下（此主機板未使用） |
| `LV_EVENT_SWITCH_RELEASED` | 實體開關放開 |
| `LV_EVENT_POTENTIOMETER_CHANGED` | 類比電位器變化（未使用） |

這些事件會透過 LVGL 事件系統，以 `control_event_t` 負載傳遞。在此主機板上，只有觸控事件是作用中的；開關與電位器事件則保留給未來可能實裝這些元件的硬體版本。

```c
typedef struct {
    lv_indev_t      *indev;
    uint32_t         btn_id;
    lv_indev_type_t  type;
    control_family_t family_id;
    int32_t          steps;
    uint32_t         press_duration;  /* milliseconds */
} control_event_t;
```

---

## 8. 建置系統（`build_scripts/`）

建置腳本負責協調此主機板韌體各種變體的所有 ESP-IDF 建置。它們是包裝 `idf.py` 的 Python 程式，會注入各變體專用的 CMake 參數。

```mermaid
flowchart TD
    build_one["build_one.py main()"] --> parse["解析 argv<br/>（variant name、--clean、--check）"]
    parse --> lookup["在<br/>VARIANTS | FACTORY_VARIANTS 字典中查詢名稱"]
    lookup --> dispatch{--check 旗標?}
    dispatch -- 是 --> check_variant["check_variant(config)<br/>run_cmake_check()"]
    dispatch -- 否 --> build_variant["build_variant(config)"]

    build_variant --> clean{--clean 旗標?}
    clean -- 是 --> clean_dirs["clean_build_dir()<br/>清理 installer_dir"]
    clean -- 否 --> gen_res["generate_resources()<br/>（ui_resources 分割區）"]
    gen_res --> cmake_build["run_cmake_build()"]
    cmake_build --> size["_show_size_report()"]
    size --> artifacts["copy_factory_artifacts()<br/>_copy_ui_resources_bin()<br/>_package_user_resources_kit()"]
    artifacts --> flash_map["generate_flash_map()"]
```

`make_variant_args()` in `variants.py` constructs the list of CMake `-D` flags from `DEFAULT_OFF_CMAKE_ARGS` (all features off by default) plus any feature flags explicitly enabled for the variant — for example `ENABLE_SNAPSHOT`, `ENABLE_FACTORY_DEBUG_LOG`, or transport selection flags.

---

## 9. 燒錄映射與 OTA 佈局

The factory app and the main firmware share a common flash map. Critical addresses:

| Region | Offset | Notes |
|---|---|---|
| Bootloader | `0x0000` | Standard IDF bootloader — no custom hook on this board |
| OTA data backup | `0xB000` | Written by main firmware before switching to factory |
| Partition table | `0xC000` | Standard IDF partition table |
| NVS | `0xD000` | First partition, start of VFS-managed area |
| OTA data (`otadata`) | `0x10000` | Two 4 KB sectors (entries at `+0x0000` and `+0x1000`) |
| `factory` partition | per table | This recovery app resides here |
| `app0` partition | per table | Primary main firmware OTA slot |
| `app1` partition | per table | Secondary slot (if present in partition table) |
| `ui_resources` | per table | Raw data partition for UI images, fonts, and themes |

The OTA backup sector at `0xB000` satisfies all constraints:
- After bootloader end
- Before the partition table (`0xC000`)
- Does not overlap any partition (NVS starts at `0xD000`)
- 4 KB-aligned

> **Porting note:** If the bootloader size changes (e.g. when enabling a custom bootloader on a derived board), `OTADATA_BACKUP_OFFSET` must be recalculated and the new value applied identically in both `Factory/main/main.c` (factory app) and `esp444.cpp` (main firmware).

---

## 10. 資料流程圖

### 整體復原進入與離開流程

```mermaid
flowchart TD
    MFW["主韌體<br/>（從 app0 或 app1 執行）"]
    ESP444["使用者傳送 ESP444 FACTORY 指令"]
    Backup["主韌體：備份 otadata → 0xB000"]
    Switch["esp_ota_set_boot_partition(factory)"]
    Reboot1["esp_restart()"]
    Factory["出廠 App 啟動<br/>（此模組）"]
    RestoreOTA["restore_otadata_from_backup()"]
    Menu["顯示救援選單"]

    UserBoot["使用者選擇：Boot appX"]
    UserFlash["使用者選擇：SD → appX"]
    UserRes["使用者選擇：SD → resources"]

    SetBoot["esp_ota_set_boot_partition(appX)"]
    WriteOTA["esp_ota_begin/write/end<br/>+ set_boot_partition(appX)"]
    WriteRes["esp_partition_erase + write<br/>（ui_resources 分割區）"]

    Reboot2["esp_restart() → 主韌體"]

    MFW --> ESP444 --> Backup --> Switch --> Reboot1 --> Factory
    Factory --> RestoreOTA --> Menu
    Menu --> UserBoot --> SetBoot --> Reboot2
    Menu --> UserFlash --> WriteOTA --> Reboot2
    Menu --> UserRes --> WriteRes --> Reboot2
```

### SD 更新資料流（韌體）

```mermaid
flowchart LR
    SD["SD 卡<br/>esp3dfw.bin"] -->|"fread - 1 KB 區塊"| Buf["uint8_t buf[1024]<br/>（堆疊緩衝區）"]
    Buf -->|"esp_ota_write()"| Flash["NOR Flash<br/>app0 / app1 分割區"]
    Flash -->|"esp_ota_end() +<br/>esp_ota_set_boot_partition()"| OTA["otadata 已更新"]
    OTA -->|"esp_restart()"| Boot["下次開機：更新後的韌體"]
```

---

## 11. 相關模組

| 模組 | 關係 |
|---|---|
| [esp32s3_4827s043c_bsp.md](esp32s3_4827s043c_bsp.md) | 此主機板主韌體所使用的 BSP — 定義 ILI9485 / GT911 / LVGL 的整合 |
| [esp32s3_4827s043c_build_scripts.md](esp32s3_4827s043c_build_scripts.md) | 此主機板所有韌體變體的建置系統協調 |
| [pibot_pendant_v1_0_factory_app.md](pibot_pendant_v1_0_factory_app.md) | 相同 factory 模式的參考實作，含實體按鈕、蜂鳴器、編碼器與 ILI9341 SPI 顯示器 |
| [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md) | 自訂 bootloader 掛鉤，提供長按按鈕進入 recovery 的方式 — 此主機板未使用 |
| [display_rgb_drivers.md](display_rgb_drivers.md) | BSP 所使用的共用 `disp_ili9485` RGB 驅動程式 |
| [touch_drivers.md](touch_drivers.md) | factory app（`touch.c`）與 BSP（`board_init.c`）共用的 `touch_gt911` 驅動程式 |
| [esp32s3_8048s043c_factory.md](esp32s3_8048s043c_factory.md) | 規格相近的主機板，採用 800 × 480 RGB 面板（ST7262）— 相同的 factory 模式，不同的顯示器 |
| [esp32s3_8048s070c_factory_app.md](esp32s3_8048s070c_factory_app.md) | 7″ RGB 面板變體 — 相同的 factory 模式 |
