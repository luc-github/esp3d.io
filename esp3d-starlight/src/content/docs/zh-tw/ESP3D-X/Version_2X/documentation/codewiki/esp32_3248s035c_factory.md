---
title: "esp32_3248s035c — 出廠救援應用程式"
---

# esp32_3248s035c — 出廠救援應用程式

## 簡介

`esp32_3248s035c_factory` 模組是 ESP32-3248S035C 電路板的**獨立救援韌體**，該電路板採用 320×480 電容式觸控 TFT 面板。它完全位於 `boards/esp32_3248s035c/Factory/` 之內，並編譯為獨立的 ESP-IDF 專案，與主手持器（pendant）韌體完全分開。

與具有實體救援按鈕的電路板（例如 `pibot_pendant_v1_0`）不同，ESP32-3248S035C **在 GPIO 層級沒有連接任何實體按鈕**（`BUTTON_n_PIN = GPIO_NUM_NC`）。救援模式只能透過主韌體中的 **`[ESP444]FACTORY` 軟體命令**進入，該命令會備份 OTA 資料並切換開機分割區。出廠應用程式隨後會在啟動時還原該備份，再顯示可用觸控操作的選單。

**主要職責：**
- 在進入救援模式前，還原由主韌體寫入的 OTA 分割區資料
- 在 ST7796 顯示器上呈現可用觸控操作的救援選單
- 從 SD 卡燒錄韌體更新（`esp3dfw.bin` → `app0` / `app1`）
- 從 SD 卡燒錄 UI 資源更新（`ui_resources.bin` → `ui_resources`）
- 依需求重新開機進入所選的 OTA 分割區

---

## 硬體規格

| 項目 | 詳細資料 |
|---|---|
| SoC | ESP32（單核 PCNT、無 PSRAM） |
| 顯示器 | ST7796 SPI TFT — 320 × 480 px、直向 |
| 觸控 | GT911 電容式（I2C）— 座標已由 IC 預先校準 |
| 實體按鈕 | **無** — `BUTTON_1/2/3_PIN = GPIO_NUM_NC` |
| 旋轉編碼器 | **無** — `ENCODER_A/B_PIN = GPIO_NUM_NC` |
| 蜂鳴器 | **無** — `BUZZER_PIN = GPIO_NUM_NC` |
| SD 卡 | SPI（與顯示器 SPI 使用不同的主機控制器） |
| 字型 | 點陣 11 × 21 px（`font11x21`） |
| 自訂 bootloader | **無** — 開機進入點僅透過 `[ESP444]` 以軟體方式達成 |

> **外設樁函式（stub）模式：**按鈕、編碼器與蜂鳴器的驅動程式在 `app_main` 中會依與「具有」這些零件的電路板完全相同的方式初始化並輪詢。每個驅動程式都會針對 `GPIO_NUM_NC` 進行防護，並成為安全的無操作（no-op）。這使得 Factory 原始碼樹在各電路板變體之間保持一致，只需極少的 `#ifdef` 負擔。

---

## 架構總覽

```mermaid
graph TD
    subgraph Factory["工廠測試 App - boards/esp32_3248s035c/Factory/"]
        MAIN["main.c\napp_main · 選單系統\nOTA 操作 · UI 繪製"]
        GFX["gfx.c\n像素繪製\n快照擷取"]
        ST7796["st7796.c\nSPI 顯示器驅動程式"]
        TOUCH["touch.c\nGT911 輪詢封裝"]
        SDCARD["sdcard.c\nSPI SD VFS 掛載"]
        BUTTONS["buttons.c\nGPIO 樁函式（NC）"]
        ENCODER["encoder.c\nPCNT 樁函式（NC）"]
        BUZZER["buzzer.c\nGPIO 樁函式（NC）"]
        FACTLOG["factory_log.h\n除錯記錄開關"]
    end

    subgraph Shared["共用硬體驅動程式"]
        GT911["touch_gt911\nhardware/common/drivers"]
        I2C["bus_i2c\nhardware/common/drivers"]
    end

    subgraph ESP_IDF["ESP-IDF"]
        OTA["esp_ota_ops"]
        FLASH["esp_flash / esp_partition"]
        SPI["SPI 主機驅動程式"]
        VFS["esp_vfs_fat / sdspi"]
        PCNT["pulse_cnt"]
    end

    MAIN --> GFX
    MAIN --> TOUCH
    MAIN --> SDCARD
    MAIN --> BUTTONS
    MAIN --> ENCODER
    MAIN --> BUZZER
    MAIN --> FACTLOG
    MAIN --> OTA
    MAIN --> FLASH

    GFX --> ST7796
    ST7796 --> SPI

    TOUCH --> GT911
    GT911 --> I2C

    SDCARD --> VFS
    ENCODER --> PCNT
```

---

## 元件關聯性

```mermaid
graph LR
    subgraph "繪圖管線"
        MAIN_DRAW["draw_menu()\ndraw_progress()\ndraw_result()"]
        GFX_API["gfx_clear / gfx_fill_rect\ngfx_rect / gfx_hline / gfx_vline\ngfx_draw_string"]
        LINEBUF["靜態 line_buf[320]\n(避免堆積區配置)"]
        GFX_FLUSH["gfx_flush()\n(內部)"]
        ST7796_FLUSH["st7796_flush()\nSPI 分段寫入"]
        SNAP_WRITE["snap_write()\n檔案像素鏡像"]
    end

    MAIN_DRAW --> GFX_API
    GFX_API --> LINEBUF
    GFX_API --> GFX_FLUSH
    GFX_FLUSH --> ST7796_FLUSH
    GFX_FLUSH -.->|"ENABLE_SNAPSHOT"| SNAP_WRITE

    subgraph "輸入管線"
        LOOP["主迴圈"]
        ENC["encoder_read()"]
        BTN["button_wait_press()"]
        TCH["touch_read()"]
        HIT["touch_hint_hit_test()"]
        DISPATCH["dispatch_button()"]
    end

    LOOP --> ENC
    LOOP --> BTN
    LOOP --> TCH
    TCH --> HIT
    HIT --> DISPATCH
    ENC --> DISPATCH
    BTN --> DISPATCH
```

---

## 啟動與初始化順序

`app_main` 函式遵循嚴格的順序。OTA 資料必須在任何顯示器或外設初始化**之前**還原，以確保即使裝置在救援作業期間被斷電重啟，分割區狀態仍然正確。

```mermaid
sequenceDiagram
    participant FW as 主韌體<br/>(esp444.cpp)
    participant BL as 開機載入程式
    participant APP as app_main

    FW->>FW: 備份 otadata → 0xB000
    FW->>BL: esp_ota_set_boot_partition("factory")
    FW->>FW: esp_restart()
    BL->>APP: 開機進入 factory 分割區

    APP->>APP: factory_log_silence_sd_stack()
    APP->>APP: restore_otadata_from_backup()
    note over APP: 在 0xB040 讀取 magic<br/>還原 → 0x10000<br/>抹除備份磁區

    APP->>APP: st7796_init() + 背光開啟
    APP->>APP: gfx_init()
    APP->>APP: buttons_init()
    APP->>APP: encoder_init()
    APP->>APP: touch_init() [GT911 透過 I2C]
    APP->>APP: buzzer_init()

    APP->>APP: 偵測 app0/app1 分割區
    APP->>APP: probe_sd_files()
    note over APP: 掛載 SD、檢查<br/>esp3dfw.bin 與 ui_resources.bin<br/>卸載 SD

    APP->>APP: 建立 menu_items[]
    APP->>APP: draw_menu()
    APP->>APP: 進入主事件迴圈
```

---

## OTA 備份／還原機制

This mechanism ensures the board can return to the correct OTA application even after power loss during recovery. The main firmware writes the backup; the factory app reads and restores it.

```mermaid
flowchart TD
    A["主韌體收到\n[ESP444]FACTORY"] --> B["esp444.cpp：\n讀取 otadata → 0x10000\n寫入備份 → 0xB000\n寫入 magic 0xAA55AA55 @ 0xB040"]
    B --> C["esp_ota_set_boot_partition('factory')\nesp_restart()"]
    C --> D["Factory app_main()：\nrestore_otadata_from_backup()"]
    D --> E{Magic @ 0xB040\n== 0xAA55AA55？}
    E -- 否 --> F["跳過還原\n（沒有備份）"]
    E -- 是 --> G["從 0xB000 讀取項目"]
    G --> H{兩個項目\n都是 0xFF？}
    H -- 是 --> I["跳過寫入\n（備份是空的）"]
    H -- 否 --> J["抹除 0x10000（2 個扇區）\n寫回項目"]
    J --> K["抹除備份扇區 0xB000\n（避免重複還原）"]
    I --> K
    F --> L["繼續初始化"]
    K --> L
```

> **Flash 位址限制（未重新計算前請勿變更）：**
>
> | 符號 | 數值 | 角色 |
> |---|---|---|
> | `OTADATA_BACKUP_OFFSET` | `0xB000` | 備份存放位置 |
> | `OTADATA_OFFSET` | `0x10000` | 實際 OTA 資料位置 |
> | `BACKUP_MAGIC_OFFSET` | `0x40` | 備份磁區內 magic 字的偏移量 |
> | `BACKUP_MAGIC` | `0xAA55AA55` | 用於偵測有效備份的哨兵值 |
>
> 備份磁區位於 bootloader 結束處與分割區表（`0xC000`）之間。出廠版本的 `sdkconfig` 必須設定 `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`，因為抹除第一個分割區以下的區域通常會被 ESP-IDF 封鎖。這些數值必須與主韌體中的 `esp444.cpp` 完全一致。

---

## 選單系統

### 結構

選單是一個簡單的索引式 `menu_item_t` 項目清單，會在啟動時依偵測到的分割區與 SD 內容動態建立。

```c
typedef struct {
    const char *label;     // display text
    menu_action_t action;  // enum: BOOT_APP0 | BOOT_APP1 | SD_UPDATE_APP0 | ...
    uint16_t color;        // RGB565 text color (when not selected)
} menu_item_t;
```

### 執行期建立的項目

| 條件 | 加入的項目 |
|---|---|
| 永遠 | `Boot app0` |
| 存在 `app1` 分割區 | `Boot app1` |
| 永遠 | `SD -> app0` |
| 存在 `app1` 分割區 | `SD -> app1` |
| 永遠 | `SD -> resources` |

### 畫面版面（320 × 480 px）

```
┌──────────────────────────────┐  ← y=0
│  Recovery v1.x.x             │  y=13  (title, cyan)
│──────────────────────────────│  y=40  (separator)
│  Active: app0                │  y=53  (yellow)
│  SD: FW RES                  │  y=81  (SD indicators)
│──────────────────────────────│  y=104 (separator)
│ ▶ Boot app0                  │  y=111 (menu item 0, highlighted)
│   Boot app1                  │  y=151 (menu item 1)
│   SD -> app0                 │  y=191 (menu item 2)
│   SD -> app1                 │  y=231 (menu item 3)
│   SD -> resources            │  y=271 (menu item 4)
│                              │
│──────────────────────────────│  y=377 (separator before status)
│  Power off to cancel         │  y=384 (status / footer zone)
│──────────────────────────────│  y=417 (button bar separator)
│   [↑]      [↓]      [✓]    │  y=449 (circle icon centers)
└──────────────────────────────┘  ← y=480
```

### 觸控操作

由於此電路板沒有實體按鈕，三個虛擬按鈕區域橫跨整個底部列（`y ≥ 417`）。可點擊的欄位比繪製出的圓圈寬得多，以確保觸控目標能被可靠地命中。

```mermaid
flowchart LR
    subgraph "底部列（y ≥ 417）"
        Z1["欄位 0..106\nBTN_1 = 上 ↑"]
        Z2["欄位 107..213\nBTN_2 = 下 ↓"]
        Z3["欄位 214..320\nBTN_3 = 確定 ✓"]
    end

    touch_read --> touch_hint_hit_test
    touch_hint_hit_test --> Z1 & Z2 & Z3
    Z1 & Z2 & Z3 --> dispatch_button
    dispatch_button --> menu_move & execute_selected_action
```

**Touch press feedback sequence:**
1. Redraw pressed circle in `BTN_PRESSED_COLOR` (violet)
2. Call `buzzer_beep_short()` — silent on this board (buzzer NC)
3. 80 ms delay for perceptual confirmation
4. Restore hint bar to normal colors
5. Call `dispatch_button(vbtn)`

---

## SD 卡燒錄操作

Both operations follow the same pattern: mount → verify → flash in 1 KB chunks → rename result file → reboot.

```mermaid
flowchart TD
    subgraph "韌體燒錄 - action_sd_update(label)"
        A1["sdcard_mount()"] --> B1{esp3dfw.bin\n存在？}
        B1 -- 否 --> ERR1["show_status：找不到 esp3dfw.bin"]
        B1 -- 是 --> C1["驗證大小 ≤ 分割區大小"]
        C1 --> D1["draw_flashing_screen()"]
        D1 --> E1["esp_ota_begin()"]
        E1 --> F1["迴圈：fread 1 KB\n→ esp_ota_write()\n→ draw_progress()"]
        F1 --> G1["esp_ota_end()"]
        G1 --> H1["esp_ota_set_boot_partition(label)"]
        H1 --> I1["重新命名 → esp3dfw.ok\nesp_restart()"]
        G1 -- 失敗 --> J1["esp_ota_abort()\n重新命名 → esp3dfw.bad\ndraw_menu()"]
    end

    subgraph "資源燒錄 - action_sd_update_res()"
        A2["sdcard_mount()"] --> B2{ui_resources.bin\n存在？}
        B2 -- 否 --> ERR2["show_status：找不到 ui_resources.bin"]
        B2 -- 是 --> B2H["讀取並記錄 16 位元組\n建置標頭\n('ESP3' + variant 字串)"]
        B2H --> C2["驗證大小 ≤ 分割區大小"]
        C2 --> D2["draw_flashing_screen()"]
        D2 --> E2["esp_partition_erase_range()\n(整個 ui_resources 分割區)"]
        E2 --> F2["迴圈：fread 1 KB\n→ esp_partition_write()\n→ draw_progress()"]
        F2 --> I2["重新命名 → ui_resources.ok\nesp_restart()"]
        F2 -- 失敗 --> J2["重新命名 → ui_resources.bad\ndraw_menu()"]
    end
```

**SD 檔案生命週期：**

| SD 檔案 | 成功時 | 失敗時 |
|---|---|---|
| `esp3dfw.bin` | 重新命名 → `esp3dfw.ok` | 重新命名 → `esp3dfw.bad` |
| `ui_resources.bin` | 重新命名 → `ui_resources.ok` | 重新命名 → `ui_resources.bad` |

這種依結果重新命名的做法，可避免在下次救援作業時意外重複燒錄，同時保留二進位檔案以供事後檢查。

**`ui_resources.bin` 建置標頭：**資源燒錄動作會在燒錄前讀取檔案的前 16 個位元組。若檔案以 `ESP3` 開頭，則接下來的 12 個位元組會被記錄為變體字串（`FACTORY_LOGD`）。這可在不中止燒錄的情況下，及早偵測到錯誤變體的二進位檔案（錯誤的 CNC 韌體類型或輸出版本）——目前這只是記錄用的警告。

---

## 圖形子系統

### 繪製模型

所有繪製都透過單一靜態的 `line_buf[320]` 緩衝區完成——不做動態配置。每個繪製圖元會填滿緩衝區並呼叫 `gfx_flush()`，由它透過 SPI 序列化輸出至 ST7796，並可選擇性地鏡像輸出到快照檔案。

```mermaid
flowchart LR
    Primitive["gfx_hline / gfx_fill_rect\ngfx_draw_char / gfx_rect"] --> LineBuf["line_buf[320]\n大端序 RGB565"]
    LineBuf --> gfx_flush["gfx_flush(x0,y0,x1,y1,data,count)"]
    gfx_flush --> SPI["st7796_flush()\nSPI DMA 分段傳輸"]
    gfx_flush -.->|"s_snap_file != NULL"| snap_write["snap_write()\nfseek + fwrite\n逐像素位元序還原"]
```

**Byte-swap note:** RGB565 pixels are stored big-endian for the SPI wire (`(color >> 8) | (color << 8)`). `snap_write` reverses this swap before writing to the file so the raw capture file contains native little-endian RGB565 pixels.

### 快照系統（`ENABLE_SNAPSHOT`）

The snapshot feature is a debug-only build option. When enabled, pressing **GPIO0** (the physical BOOT button, separate from the on-screen virtual buttons) triggers a full-screen capture to the SD card.

```mermaid
sequenceDiagram
    participant GPIO0 as GPIO0（BOOT 按鈕）
    participant snap as snapshot_check()
    participant gfx as gfx_snapshot_begin/end
    participant draw as 完整重繪
    participant SD as SD 卡檔案

    GPIO0->>snap: 偵測到低電位
    snap->>snap: 50ms 去抖動
    snap->>SD: sdcard_mount()
    snap->>snap: snap_find_next_number()
    snap->>gfx: gfx_snapshot_begin("/sdcard/snap001.raw")
    gfx->>SD: 寫入標頭：[width:u32][height:u32]
    gfx->>SD: 以 0x00 預填 SCREEN_W×SCREEN_H×2 位元組
    snap->>draw: draw_menu() 或 draw_flashing_screen()+draw_progress()
    draw-->>gfx: 所有 gfx_flush() 呼叫也會連帶呼叫 snap_write()
    snap->>gfx: gfx_snapshot_end()
    gfx->>SD: fclose()
    snap->>GPIO0: 等待放開 + 50ms 去抖動
```

**原始檔案格式：**

```
Offset   Size      Content
0        4 bytes   width  (uint32_t, little-endian) = 320
4        4 bytes   height (uint32_t, little-endian) = 480
8        307200 B  Raw RGB565 pixels, native endian, row-major
                   Total: 8 + 320×480×2 = 307,208 bytes
```

> 檔案可使用 `boards/pibot_pendant_v1_0/Factory/tools/raw2png/snap2png.py` 工具（各電路板共用）轉換為 PNG。

在燒錄作業進行期間，`s_snap_in_flash = true` 與 `s_flash_last_percent` 會追蹤目前狀態，讓燒錄途中拍攝的快照能記錄有意義的進度畫面，而非過時的選單畫面。

---

## ST7796 顯示驅動程式

`st7796.c` 中的驅動程式以獨立方式重新實作——不依賴 `esp_lcd` 或 `esp3d_log`——以將 factory 應用程式的佔用空間降到最低。其初始化順序與主韌體所用的共用元件 `hardware/common/drivers/disp_st7796` 一致。主韌體的對應說明請見 [display_spi_drivers](display_spi_drivers.md)。

```mermaid
sequenceDiagram
    participant APP as st7796_init()
    participant SPI as ESP-IDF SPI 主機
    participant LCD as ST7796 面板

    APP->>SPI: spi_bus_free() [清除主韌體留下的先前狀態]
    APP->>SPI: spi_bus_initialize(TFT_HOST)
    APP->>SPI: spi_bus_add_device(freq=TFT_SPI_FREQ_HZ)

    alt TFT_RST 為有效 GPIO
        APP->>LCD: RST 拉低 10ms → 拉高 120ms
    else TFT_RST == GPIO_NUM_NC
        APP->>LCD: CMD 0x01（軟體重設）+ 150ms
    end

    APP->>LCD: CMD 0x11（脫離休眠）+ 120ms
    APP->>LCD: CMD 0x36 MADCTL = 0x48（直向、BGR）
    APP->>LCD: CMD 0x3A 像素格式 = 0x55（RGB565）
    APP->>LCD: CMD 0xF0 / 0xE0 / 0xE1（gamma 微調）
    APP->>LCD: CMD 0x29（開啟顯示）+ 50ms
```

**Pixel write (st7796_flush):**
- Sets column address range (0x2A) and row address range (0x2B)
- Sends memory write command (0x2C)
- Transmits pixel data in ≤4096-byte SPI polling chunks

**Reset handling:** On this board variant `TFT_RST` may be `GPIO_NUM_NC`. The driver detects this at runtime via `GPIO_IS_VALID_GPIO()` and falls back to the ST7796 software reset command (0x01), matching the main firmware's shared driver behavior.

---

## GT911 觸控驅動程式

`touch.c` is a thin polling wrapper over the shared `hardware/common/drivers/touch_gt911` component. Unlike the resistive sibling (`esp32_3248s035r`) which requires runtime calibration via `calibrate()` and raw `read_reg12()` reads, the GT911 reports pre-calibrated, pixel-accurate coordinates directly. See [touch_drivers](touch_drivers.md) for the full driver API.

```mermaid
flowchart LR
    touch_init --> bus_i2c_init
    touch_init --> touch_gt911_configure
    touch_read --> touch_gt911_read
    touch_gt911_read --> pt["touch_point_t\n{pressed, x, y}"]
```

`touch_gt911_config_t` 會將 `hw_config.h` 中的 `TOUCH_SWAP_XY_FLAG`、`TOUCH_MIRROR_X_FLAG` 與 `TOUCH_MIRROR_Y_FLAG` 直接傳遞給共用驅動程式——不需要在 factory 應用程式層級做座標重對應。

---

## 週邊樁函式

ESP32-3248S035C 出貨時沒有實體按鍵、編碼器或蜂鳴器。這三個驅動程式都採用整個程式碼庫一致的 `pin_bit()` 防護模式來防範 `GPIO_NUM_NC`：

```c
static uint64_t pin_bit(gpio_num_t pin) {
    return GPIO_IS_VALID_GPIO(pin) ? (1ULL << pin) : 0ULL;
}
```

當該值用於 `1ULL << pin` 運算式時，這樣可避免編譯期針對 `GPIO_NUM_NC`（= -1）產生負數位移警告。若日後焊上引腳，這些驅動程式仍能完全正常運作。

| 行為 | `buttons_init()` | `encoder_init()` | `buzzer_init()` |
|---|---|---|---|
| 引腳遮罩 = 0 | 提前返回，不執行 `gpio_config` | 提前返回（`!GPIO_IS_VALID_GPIO`） | 提前返回 |
| 讀取呼叫 | `button_wait_press()` → 逾時後回傳 `BTN_NONE` | `encoder_read()` → `0` | `buzzer_beep_short()` → 立即返回 |

---

## Factory 記錄系統

`factory_log.h` 提供獨立於 `sdkconfig` 記錄等級之外的編譯期除錯開關，由 CMake 選項 `ENABLE_FACTORY_DEBUG_LOG` 控制。

| 建置模式 | `FACTORY_LOG_LEVEL` | `FACTORY_LOGD` 行為 |
|---|---|---|
| 正式版（`OFF`） | `0` | 編譯時移除（零額外開銷） |
| 除錯版（`ON`） | `1` | 展開為 `ESP_LOGI` |

`factory_log_silence_sd_stack()` 是 `app_main` 中最先執行的呼叫。它在執行階段靜音 ESP-IDF SD 子系統中話很多的標籤，即使 `FACTORY_LOG_LEVEL=1` 已全域將 sdkconfig 記錄上限提升到 INFO，也能避免它們污染 UART 輸出。

| 被靜音的標籤 | 子系統 |
|---|---|
| `sdmmc`、`sdmmc_periph`、`sdmmc_req`、`sdmmc_common` | SD 主機驅動程式 |
| `sdspi`、`sd_diskio` | SPI SD 介面 |
| `vfs_fat_sdmmc`、`fatfs` | FAT VFS 層 |

---

## 主事件迴圈

```mermaid
flowchart TD
    START["進入主迴圈"]
    SNAP{"ENABLE_SNAPSHOT：\nGPIO0 被壓下？"}
    ENC["encoder_read()\n回傳 ±1 格"]
    BTN["button_wait_press(100ms)\n在此電路板上回傳 BTN_NONE"]
    TCH["touch_read()－非阻塞"]
    HIT["touch_hint_hit_test(x, y)"]
    FEEDBACK["繪製壓下圓圈\nbuzzer_beep_short()\n延遲 80ms\n還原提示"]
    DISPATCH["dispatch_button(btn)"]
    MENU_UP["menu_move(-1)"]
    MENU_DN["menu_move(+1)"]
    ACTION["execute_selected_action()"]

    START --> SNAP
    SNAP -- 是 --> snapshot_take --> ENC
    SNAP -- 否 --> ENC
    ENC -- enc 大於 0 --> MENU_UP --> BTN
    ENC -- enc 小於 0 --> MENU_DN --> BTN
    ENC -- enc 等於 0 --> BTN
    BTN -- BTN_NONE --> TCH
    BTN -- BTN_1 或 BTN_2 或 BTN_3 --> DISPATCH
    TCH -- 已壓下且為新按下 --> HIT
    HIT -- BTN_NONE --> START
    HIT -- BTN_1 或 BTN_2 或 BTN_3 --> FEEDBACK --> DISPATCH
    TCH -- 未壓下或持續按住 --> START
    DISPATCH -- BTN_1 --> MENU_UP --> START
    DISPATCH -- BTN_2 --> MENU_DN --> START
    DISPATCH -- BTN_3 --> ACTION --> START
```

在沒有實體按鍵的電路板上，`button_wait_press` 使用 100 ms 逾時是刻意設計——它提供一個非阻塞的輪詢間隔，讓編碼器保持反應靈敏，同時按鍵驅動程式在每次呼叫時都立即回傳 `BTN_NONE`。

---

## 與兄弟電路板的比較

| 功能 | `esp32_3248s035c`（本板） | `esp32_3248s035r` | `pibot_pendant_v1_0` |
|---|---|---|---|
| 顯示器 | ST7796 SPI 320×480 | ST7796 SPI 320×480 | ILI9341 SPI 240×320 |
| 觸控 | GT911 電容式（免校正） | XPT2046 電阻式 + `calibrate()` | FT5x06 電容式 |
| 實體按鍵 | 無（NC） | 無（NC） | 實體 GPIO |
| 旋轉編碼器 | 無（NC） | 無（NC） | 實體 PCNT |
| 蜂鳴器 | 無（NC） | 無（NC） | 實體 GPIO |
| 自訂開機載入程式 | **否** | **否** | **是** |
| 救援模式進入方式 | `[ESP444]` 僅軟體 | `[ESP444]` 僅軟體 | 開機時長按按鍵或 `[ESP444]` |
| 字型大小 | 11 × 21 px | 11 × 21 px | 8 × 16 px（參考比例） |
| 快照觸發 | GPIO0（BOOT 鍵） | GPIO0（BOOT 鍵） | GPIO0（BOOT 鍵） |

---

## 檔案參考

| 檔案 | 用途 |
|---|---|
| `Factory/main/main.c` | 進入點、選單系統、OTA 動作、所有 UI 繪製 |
| `Factory/main/gfx.c` | 繪製圖元、字型算繪、快照擷取 |
| `Factory/main/st7796.c` | 獨立 ST7796 SPI 驅動程式（初始化、輸出、背光） |
| `Factory/main/touch.c` | GT911 I2C 輪詢封裝 |
| `Factory/main/touch.h` | `touch_point_t` 型別定義 |
| `Factory/main/sdcard.c` | 透過 VFS FAT 進行 SD 卡 SPI 掛載／卸載 |
| `Factory/main/buttons.c` | GPIO 按鍵驅動程式（在此電路板上為空操作樁） |
| `Factory/main/buzzer.c` | 位元翻轉式蜂鳴器驅動程式（在此電路板上為空操作樁） |
| `Factory/main/encoder.c` | PCNT 正交解碼器（在此電路板上為空操作樁） |
| `Factory/main/factory_log.h` | 編譯期除錯開關 + SD 堆疊靜音器 |
| `Factory/main/hw_config.h` | 電路板專用的 GPIO／SPI／I2C 引腳定義 |
| `Factory/main/version.h` | 韌體版本字串 |

---

## 相關文件

- [esp32_3248s035c_bsp](esp32_3248s035c_bsp.md) — 此電路板上主吊掛裝置韌體的 BSP（LVGL、GT911 觸控、控制事件）
- [esp32_3248s035c_build_scripts](esp32_3248s035c_build_scripts.md) — 此電路板的建置變體腳本
- [esp32_3248s035r_factory](esp32_3248s035r_factory.md) — 採用 XPT2046 校正的電阻式觸控兄弟板
- [pibot_pendant_v1_0_factory_app](pibot_pendant_v1_0_factory_app.md) — 含自訂開機載入程式、ILI9341 與實體按鍵的參考實作
- [display_spi_drivers](display_spi_drivers.md) — 主韌體共用的 ST7796 / ILI9341 驅動程式
- [touch_drivers](touch_drivers.md) — 共用的 GT911 / XPT2046 驅動程式元件
- `docs/Factory/` — Factory 應用程式與開機載入程式設計筆記
- `docs/guides/board_build_guidelines.md` — 電路板建置與燒錄程序
- `docs/guides/ui_resources_guide.md` — 如何建置並燒錄 `ui_resources.bin`
