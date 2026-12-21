---
title: "esp32_3248s035r_factory"
---

# esp32_3248s035r_factory

## 總覽

`esp32_3248s035r_factory` 模組是 ESP32-3248S035R 開發板的**出廠／救援分割區應用程式**——一塊 3.5 吋 320×480 顯示器開發板，配備**電阻式 XPT2046 觸控螢幕**（`-r` 後綴用於與電容式 `-c` 版本區隔）。它以獨立自主的 ESP-IDF C 應用程式執行，不依賴 LVGL，佔用 flash 中的 `factory` OTA 槽位，並提供可觸控操作的救援選單。

救援應用程式只能透過主韌體的**軟體觸發**（`[ESP444]FACTORY` 指令）進入。與 [pibot_pendant_v1_0](pibot_pendant_v1_0_factory_app.md) 開發板不同，ESP32-3248S035R **開機時沒有按住任何實體按鍵**，因此沒有自訂 bootloader 掛載點。主韌體在切換分割區前會先備份 `otadata`，而 factory 應用程式會在啟動時將其還原。

其四項核心職責為：

1. **於啟動時還原 OTA 指標**，讓從救援模式重新斷電開機時一律回到正確的應用程式分割區。
2. **從 SD 卡刷入韌體**（`esp3dfw.bin`）至 `app0` 或 `app1`。
3. **從 SD 卡刷入 UI 資源**（`ui_resources.bin`）至 `ui_resources` 分割區。
4. **開機分割區選擇**——手動在 `app0` 與 `app1` 之間切換。

---

## 架構

```mermaid
graph TD
    subgraph "ESP32 Flash 配置"
        BL["Bootloader\n0x1000"]
        PT["分割區表\n0xC000"]
        BACKUP["OTA 備份扇區\n0xB000"]
        OTA["otadata\n0x10000"]
        FACTORY["factory 分割區\n(此應用程式)"]
        APP0["app0"]
        APP1["app1 (可選)"]
        UIRES["ui_resources"]
    end

    subgraph "esp32_3248s035r_factory 應用程式"
        MAIN["main.c\napp_main()"]
        GFX["gfx.c\n精簡圖形"]
        ST7796["st7796.c\nSPI TFT 驅動程式"]
        TOUCH["touch.c\nXPT2046 驅動程式"]
        BTN["buttons.c\nGPIO 按鍵"]
        ENC["encoder.c\nPCNT 編碼器"]
        BUZ["buzzer.c\n位元翻轉蜂鳴器"]
        SD["sdcard.c\nSPI SD 掛載"]
        LOG["factory_log.h\n除錯輸出控制"]
    end

    MAIN --> GFX
    MAIN --> TOUCH
    MAIN --> BTN
    MAIN --> ENC
    MAIN --> BUZ
    MAIN --> SD
    MAIN --> LOG
    GFX --> ST7796

    MAIN -->|"還原 otadata"| BACKUP
    MAIN -->|"寫入韌體"| APP0
    MAIN -->|"寫入韌體"| APP1
    MAIN -->|"寫入資源"| UIRES
    MAIN -->|"設定開機分割區"| OTA
```

### 關鍵架構決策

| Decision | Rationale |
|---|---|
| No LVGL dependency | Recovery must boot even if the main firmware or `ui_resources` partition is corrupt. Full independence is mandatory. |
| Shared SPI bus (display + touch) | XPT2046 is wired to the same hardware SPI bus as the ST7796 on this board, using its own CS pin. The factory driver mirrors the main firmware's wiring exactly. |
| All peripheral pins default to `GPIO_NUM_NC` | Code paths for buttons, encoder, and buzzer are identical to pibot_pendant_v1_0. Guards on `GPIO_IS_VALID_GPIO()` make those subsystems silent no-ops without `#ifdef` clutter. |
| OTA data backup sector at `0xB000` | Below the partition table (0xC000), 4 KB-aligned, no partition overlap. Requires `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` because ESP-IDF rejects sub-partition-table writes by default. |
| Touch-only navigation | Virtual Up/Down/OK buttons are drawn at the bottom of the screen; `touch_hint_hit_test()` maps full-width tap columns to button IDs, making them easy to tap on the small display. |

---

## 元件相依圖

```mermaid
graph LR
    subgraph "應用層"
        MAIN["main.c"]
    end

    subgraph "UI 層"
        GFX["gfx.c\n繪圖基本圖形\n快照"]
        ST7796["st7796.c\nST7796 SPI 驅動程式\n背光控制"]
        FONT["font11x21\n（內建點陣圖）"]
    end

    subgraph "輸入層"
        TOUCH["touch.c\nXPT2046 輪詢\n（共用 SPI）"]
        BTN["buttons.c\nGPIO + 去抖動\n（此電路板上未連接）"]
        ENC["encoder.c\nPCNT 正交解碼\n（此電路板上未連接）"]
    end

    subgraph "週邊層"
        BUZ["buzzer.c\n位元翻轉方波\n（此電路板上未連接）"]
        SD["sdcard.c\nVFS FAT / SPI"]
    end

    subgraph "支援"
        LOG["factory_log.h\n編譯期記錄開關"]
        HW["hw_config.h\n引腳與校正常數"]
    end

    subgraph "ESP-IDF 服務"
        OTA_API["esp_ota_ops\nesp_partition\nesp_flash"]
        SPI["spi_master 驅動程式"]
        GPIO["gpio 驅動程式"]
        PCNT["pulse_cnt 驅動程式"]
        VFS["esp_vfs_fat / sdmmc"]
    end

    MAIN --> GFX
    MAIN --> TOUCH
    MAIN --> BTN
    MAIN --> ENC
    MAIN --> BUZ
    MAIN --> SD
    MAIN --> LOG
    MAIN --> OTA_API

    GFX --> ST7796
    GFX --> FONT

    ST7796 --> SPI
    ST7796 --> GPIO
    ST7796 --> HW

    TOUCH --> SPI
    TOUCH --> HW

    BTN --> GPIO
    BTN --> HW

    ENC --> PCNT
    ENC --> GPIO
    ENC --> HW

    BUZ --> GPIO
    BUZ --> HW

    SD --> VFS
    SD --> SPI
    SD --> HW
```

---

## 檔案結構

```
boards/esp32_3248s035r/Factory/main/
├── main.c            ← Recovery menu, OTA logic, input dispatch
├── st7796.c          ← ST7796 SPI display driver (standalone, no esp_lcd)
├── gfx.c             ← Minimal graphics: fill, lines, text, snapshot
├── touch.c           ← XPT2046 resistive touch (shared SPI bus)
├── touch.h           ← touch_point_t struct, API declarations
├── buttons.c         ← GPIO button driver with debounce
├── encoder.c         ← PCNT-based rotary encoder
├── buzzer.c          ← Bit-bang buzzer (short feedback beep)
├── sdcard.c          ← SPI SD card VFS FAT mount/unmount
└── factory_log.h     ← Compile-time debug log gate (FACTORY_LOGD)
```

---

## 模組元件

### `main.c` — 救援應用程式

最上層的應用程式。負責協調開機流程、建立選單、驅動主輸入迴圈，並實作所有 flash 操作。

#### 開機流程

```mermaid
flowchart TD
    START(["app_main()"])
    SIL["factory_log_silence_sd_stack()\n執行期靜音 SD/FAT log 標籤"]
    RESTORE["restore_otadata_from_backup()\n檢查 0xB000+0x40 的 magic 值"]
    DISP["st7796_init()\nst7796_backlight(true)"]
    INPUTS["buttons_init()\nencoder_init()\ntouch_init()\nbuzzer_init()"]
    PROBE_PART["探測分割區表\n(has_app1 旗標)"]
    PROBE_SD["probe_sd_files()\n掛載 SD，檢查 esp3dfw.bin\n與 ui_resources.bin"]
    BUILD_MENU["建立 menu_items[]\n繪製初始選單"]
    SNAP_GPIO["僅 ENABLE_SNAPSHOT：\n將 GPIO0 設定為快照觸發腳"]
    LOOP(["主輸入迴圈"])

    START --> SIL --> RESTORE --> DISP --> INPUTS --> PROBE_PART --> PROBE_SD --> BUILD_MENU --> SNAP_GPIO --> LOOP
```

**OTA data restore** (`restore_otadata_from_backup`): Reads the magic word `0xAA55AA55` from offset `+0x40` inside the backup sector at `0xB000`. If found, copies the two 32-byte `otadata` entries back to `0x10000` (erasing those sectors first), then erases the backup sector. This runs before display initialization — even a display failure after restore leaves the flash in a consistent state.

#### 選單系統

The menu is a static array of `menu_item_t` structs built at boot. Items are conditionally added based on the partition map and SD card contents detected at startup:

| Menu Item | Condition | Action |
|---|---|---|
| Boot app0 | always | `MENU_ACTION_BOOT_APP0` |
| Boot app1 | `app1` partition present in flash | `MENU_ACTION_BOOT_APP1` |
| SD → app0 | always | `MENU_ACTION_SD_UPDATE_APP0` |
| SD → app1 | `app1` partition present in flash | `MENU_ACTION_SD_UPDATE_APP1` |
| SD → resources | always | `MENU_ACTION_SD_UPDATE_RES` |

Navigation calls `menu_move(±1)`, which wraps around at list boundaries. The selected item is highlighted with a blue box (`MENU_HIGHLIGHT`) and bright blue text (`MENU_HIGHLIGHT_TXT`). SD file indicators (`FW` / `RES`) appear in the header zone.

#### 輸入分派

All three input sources converge on a single `dispatch_button()` call:

```mermaid
flowchart LR
    BUTTONS["button_wait_press(100ms)\n（無操作：引腳為 NC）"] --> DISPATCH
    ENCODER["encoder_read()\n（無操作：引腳為 NC）"] -->|"enc>0 → BTN_1\nenc<0 → BTN_2"| DISPATCH
    TOUCH["touch_read()\n+ touch_hint_hit_test()"] --> DISPATCH

    DISPATCH["dispatch_button(btn_id)"]
    DISPATCH -->|"BTN_1"| UP["menu_move(-1)\n上"]
    DISPATCH -->|"BTN_2"| DOWN["menu_move(+1)\n下"]
    DISPATCH -->|"BTN_3"| EXEC["execute_selected_action()"]
```

**觸控回饋**：點按時，`draw_button_hint_pressed(vbtn)` 會將圓形變為紫色，`buzzer_beep_short()` 提供聲音回饋（此處為空操作），80 ms 的延遲提供視覺停留時間，接著 `draw_button_hints()` 以正常顏色重繪該列，之後 `dispatch_button()` 才執行動作。

#### 韌體燒錄狀態機

```mermaid
stateDiagram-v2
    [*] --> Mount: action_sd_update(label)
    Mount --> OpenFile: sdcard_mount() 成功
    Mount --> ErrorSD: 掛載失敗
    OpenFile --> ValidateSize: fopen /sdcard/esp3dfw.bin
    OpenFile --> ErrorNoFile: 找不到檔案
    ValidateSize --> DrawFlashing: 0 < size ≤ partition.size
    ValidateSize --> ErrorSize: 大小無效
    DrawFlashing --> OtaBegin: draw_flashing_screen()
    OtaBegin --> WriteLoop: esp_ota_begin()
    OtaBegin --> ErrorOta: begin 失敗
    WriteLoop --> WriteLoop: fread(1024B) → esp_ota_write\ndraw_progress(%)
    WriteLoop --> OtaEnd: written == fw_size
    WriteLoop --> ErrorWrite: I/O 錯誤
    OtaEnd --> SetBoot: esp_ota_end()
    SetBoot --> Rename: set_boot_partition()\nrename → esp3dfw.ok
    Rename --> Reboot: vTaskDelay(2s)\nesp_restart()
    ErrorSD --> [*]: show_status 紅色
    ErrorNoFile --> [*]: show_status 紅色
    ErrorSize --> [*]: show_status 紅色
    ErrorOta --> [*]: show_status 紅色
    ErrorWrite --> AbortOta: esp_ota_abort()\nrename → esp3dfw.bad
    AbortOta --> [*]: draw_menu()
```

Resource flashing (`action_sd_update_res`) follows the same pattern using `esp_partition_erase_range` + `esp_partition_write` instead of the OTA API, targeting the `ui_resources` data partition by name. Both operations rename the source file on the SD card on completion: `.bin` → `.ok` (success) or `.bin` → `.bad` (failure).

#### 螢幕版面配置（320×480 直向）

```
┌──────────────────────────────────────┐  y=0
│  ╔══════════════════════════════╗    │
│  ║    Recovery vX.Y.Z          ║    │  title at y=13
│  ╚══════════════════════════════╝    │
│  ─────────────────────────────────  │  y=40
│  Active: app0                        │  y=53
│  SD: FW  RES                         │  y=81
│  ─────────────────────────────────  │  y=104
│                                      │
│  ┌──────────────────────────────┐   │  MENU_START_Y=111
│  │ ▶  Boot app0                 │   │  item height=40px
│  └──────────────────────────────┘   │
│     SD -> app0                       │
│     SD -> resources                  │
│  ─────────────────────────────────  │  STATUS_Y-7
│        Power off to cancel           │  STATUS_Y (or status msg)
│  ─────────────────────────────────  │  BTN_HINT_BASE_Y
│   ⬆ (Up)    ⬇ (Down)    ✓ (OK)    │  virtual touch buttons
└──────────────────────────────────────┘  y=480
```

字型：11×21 px 內嵌點陣圖（`font11x21`）。虛擬按鈕圓形的半徑為 27 px，但觸控區域**以三等分欄位橫跨整個寬度**（每欄約 107 px），方便觸控瞄準。

#### 快照功能（`ENABLE_SNAPSHOT`）

以 `ENABLE_SNAPSHOT` 編譯時，按下 BOOT 按鍵（GPIO0）會觸發將畫面原始資料擷取到 SD 卡。`gfx_snapshot_begin(filepath)` 會開啟檔案並寫入 8 位元組的標頭（寬度＋高度，以 LE uint32 儲存），檔案內容預先填為黑色。之後所有 `gfx_flush()` 呼叫除了輸出到顯示器外，也會將像素資料（位元組交換回原生 RGB565）寫入檔案。`gfx_snapshot_end()` 會關閉檔案。檔案名稱為 `snap000.raw`、`snap001.raw` 等，可用 `tools/images_converter/raw2png.py` 轉換為 PNG。

---

### `st7796.c` — ST7796 SPI 顯示器驅動程式

針對 ST7796 TFT 控制器的獨立、精簡 SPI 主端驅動程式。它**不**使用 `esp_lcd`，也不使用任何 ESP3D 的日誌功能——刻意保持自主獨立，讓 factory 應用程式不依賴主韌體的元件。

| 功能 | 說明 |
|---|---|
| `st7796_init()` | 釋放並重新初始化 SPI 匯流排（TFT_HOST）、掛載裝置、透過 RST 引腳進行硬體重置、傳送初始化序列：sleep-out、MADCTL、像素格式 0x55、gamma 微調 |
| `st7796_backlight(bool on)` | 將 `TFT_LED` GPIO 驅動為高位準（開）或低位準（關） |
| `st7796_flush(x0,y0,x1,y1,data,len)` | 設定欄位址（0x2A）＋列位址（0x2B）視窗，以 4096 位元組的 DMA 區塊傳送 0x2C 像素資料 |
| `lcd_cmd(uint8_t cmd)` | 將 DC 拉低，透過 SPI 輪詢傳送 1 位元組的命令 |
| `lcd_data(uint8_t *data, int len)` | 將 DC 拉高，透過 SPI 輪詢傳送 N 位元組 |
| `lcd_data_byte(uint8_t val)` | `lcd_data` 的單一位元組便捷封裝 |

**MADCTL 方向對應**：此開發板需要 MADCTL `0x88`（直向，僅 Y 軸鏡像）。初始化序列會從 4 個項目的 `rotation_map[]` 中選取，其索引來自 `hw_config.h` 的 `SCREEN_ROTATION`。這與主 BSP 的修正一致：在 `st7796_spi_configure()` 之後套用 `esp_lcd_panel_mirror(handle, false, true)`。

**重新進入時的 SPI 匯流排清理**：在 `spi_bus_initialize()` 之前會先呼叫 `spi_bus_free(TFT_HOST)`，以捨棄上一個韌體映像所留下的狀態。若該匯流排從未初始化過，這樣做也是安全的。

> **另請參見：**[`display_spi_drivers.md`](display_spi_drivers.md)，其內容為韌體所共用的 `disp_st7796` 供應商驅動程式。還原出廠程式的初始化序列取自該原始碼，但重新實作且不使用 `esp_lcd` 面板抽象層。

---

### `gfx.c` —— 極簡圖形函式庫

一個以列為導向、不使用 framebuffer 的圖形函式庫。所有繪圖都逐列將像素資料直接送至 `st7796_flush()`，僅使用單一靜態的 `line_buf[SCREEN_WIDTH]` —— 不做堆積配置。

#### 繪圖 API

| 功能 | 說明 |
|---|---|
| `gfx_init()` | 無動作（不使用 framebuffer 的設計；快照為隨需產生） |
| `gfx_clear(color)` | 逐列以單一顏色填滿整個 320×480 螢幕 |
| `gfx_fill_rect(x,y,w,h,color)` | 填滿矩形，並依螢幕邊界裁剪 |
| `gfx_rect(x,y,w,h,color)` | 透過 4 次 `hline`/`vline` 呼叫繪製外框矩形 |
| `gfx_hline(x,y,w,color)` | 使用 `line_buf` 繪製水平線 |
| `gfx_vline(x,y,h,color)` | 垂直線，每個像素一次 `flush` 呼叫 |
| `gfx_draw_char(x,y,c,fg,bg)` | 從內嵌點陣字型繪製一個 11×21 字元 |
| `gfx_draw_string(x,y,str,fg,bg)` | 繪製以 null 結尾的字串，到螢幕邊緣即停止 |
| `gfx_snapshot_begin(path)` | 開啟 SD 檔案、寫入 8 位元組標頭、預先填滿黑色 |
| `gfx_snapshot_end()` | 關閉快照檔案 |
| `gfx_snapshot_is_capturing()` | 當快照檔案開啟時回傳 `true` |

**顏色編碼**：顏色以原生 RGB565 主機位元組序（host-endian）傳遞。函式庫在送至 SPI 之前會在內部進行位元組交換（`swapped = (c >> 8) | (c << 8)`）。`GFX_RGB565(r,g,b)` 巨集會打包 5/6/5 位元。

**快照像素寫入路徑**（`snap_write`）：接收已位元組交換的像素資料（即送至 SPI 的形式），將每個像素反交換回原生 RGB565，然後 `fseek` 到正確的檔案位置（`8 + row × SCREEN_WIDTH × 2 + col × 2`）並寫入。這使得在驅動顯示器的同時也能進行擷取。

---

### `touch.c` / `touch.h` —— XPT2046 電阻式觸控驅動程式

與 [`esp32_2432s028r`](esp32_2432s028r.md) 為 XPT2046 使用專用的軟體模擬（bit-banged）SPI 匯流排不同，ESP32-3248S035R 將 XPT2046 連到與 ST7796 **相同的硬體 SPI 匯流排**，並擁有自己的 CS 引腳（`TOUCH_SPI_CS_PIN`）。觸控裝置會在 `st7796_init()` 初始化匯流排之後，透過 `spi_bus_add_device()` 作為第二個 SPI _slave 加入。

#### 資料型別

```c
typedef struct {
    bool    pressed;   // true if touch detected above pressure threshold
    int16_t x;         // calibrated screen X coordinate [0, SCREEN_WIDTH)
    int16_t y;         // calibrated screen Y coordinate [0, SCREEN_HEIGHT)
} touch_point_t;
```

#### 觸控讀取資料流程

```mermaid
sequenceDiagram
    participant Main as main.c 迴圈
    participant Touch as touch.c
    participant SPI as SPI 主端（TFT_HOST）
    participant XPT as XPT2046 晶片

    Main->>Touch: touch_read()
    Touch->>SPI: read_reg12(0xB0) Z1
    SPI->>XPT: [0xB0, 0x00, 0x00]（TOUCH_CS 致能）
    XPT-->>SPI: rx[1:2] → z1 = (rx[1]<<8 | rx[2]) >> 3
    Touch->>SPI: read_reg12(0xC0) Z2
    XPT-->>SPI: z2
    Touch->>Touch: z = z1 + 4095 - z2\nz < 300 → 未按下，return
    Touch->>SPI: read_reg12(0xD0) X
    XPT-->>SPI: raw_x（12 位元 ADC）
    Touch->>SPI: read_reg12(0x90) Y
    XPT-->>SPI: raw_y（12 位元 ADC）
    Touch->>Touch: 套用 SWAP_XY / MIRROR 旗標\ncalibrate() → 像素座標
    Touch-->>Main: touch_point_t {pressed=true, x, y}
```

**Pressure detection**: Uses the formula `z = Z1 + 4095 − Z2`. A threshold of 300 discriminates real touches from noise.

**Calibration** (`calibrate()`): Linear mapping from the raw 12-bit ADC range `[TOUCH_CALIBRATION_X_MIN, TOUCH_CALIBRATION_X_MAX]` to screen pixels `[0, SCREEN_WIDTH]`. Constants and swap/mirror flags are defined in `hw_config.h`.

**`read_reg12(cmd)`**: A full-duplex 24-bit transaction — command byte followed by two dummy bytes — clocks in the 16-bit response, then `>> 3` extracts the 12-bit ADC value. This matches the convention used by the main BSP's `touch_xpt2046_def.h::touch_xpt2046_spi_read_reg12`.

> **Resistive vs capacitive**: The `-r` variant requires calibration constants and pressure detection. The capacitive `-c` variant ([esp32_3248s035c_factory.md](esp32_3248s035c_factory.md)) reports pixel coordinates directly and needs no calibration.

---

### `buttons.c` — GPIO 按鍵驅動程式

Supports up to three buttons (`BTN_1`, `BTN_2`, `BTN_3`) mapped to GPIO pins from `hw_config.h`. On the ESP32-3248S035R, all button pins are `GPIO_NUM_NC`.

| Function | Description |
|---|---|
| `buttons_init()` | Compute `pin_mask`; skip GPIO config entirely if mask is 0 |
| `button_is_pressed(btn)` | Returns `true` if GPIO level is LOW (active-low); guards invalid pins |
| `button_wait_press(timeout_ms)` | Poll at 20 ms intervals; debounce 50 ms; wait for release; return ID or `BTN_NONE`. `timeout_ms=0` means infinite. |
| `pin_bit(gpio_num)` | Returns `1ULL << pin` if valid, else `0ULL` — avoids UB from negative shift on `GPIO_NUM_NC` |

The 100 ms timeout used in the main loop keeps the encoder and touch polling responsive even when no button is pressed.

---

### `encoder.c` — 旋轉編碼器驅動程式

Uses ESP-IDF's **PCNT** (pulse counter) peripheral for quadrature decoding. Two channels are configured:
- **Channel A**: edges on `ENCODER_A_PIN`, level from `ENCODER_B_PIN`
- **Channel B**: edges on `ENCODER_B_PIN`, level from `ENCODER_A_PIN`

Quadrature decode: channel A increases on rising edge when B is low, decreases on falling; channel B inverts that. A 1000 ns glitch filter matches the main firmware's PCNT configuration.

`encoder_read()` returns accumulated **detent clicks** (`raw_count / PULSES_PER_DETENT`, default 4) since the last call, then clears the counter. In the main loop, clockwise rotation maps to `menu_move(-1)` (up) and counter-clockwise to `menu_move(+1)` (down).

On the ESP32-3248S035R, both encoder pins are `GPIO_NUM_NC`: `encoder_init()` returns `ESP_OK` immediately and `encoder_read()` always returns 0.

---

### `buzzer.c` — Bit-Bang Buzzer

Generates a short square-wave beep via direct GPIO toggling (no PWM/LEDC). Parameters: 2700 Hz, 40 ms duration (~108 half-period cycles). `buzzer_beep_short()` uses `esp_rom_delay_us()` — a **blocking call (~40 ms)**, used only for touch-press feedback where a brief stall is acceptable.

On the ESP32-3248S035R, `BUZZER_PIN` is `GPIO_NUM_NC` — both functions are guarded by `GPIO_IS_VALID_GPIO()` and become silent no-ops.

---

### `sdcard.c` — SPI SD 卡驅動程式

Mounts a FAT filesystem on the SD card via `sdspi_host`. The SPI bus is initialized once (`spi_bus_inited` flag) and reused across mount/unmount cycles. The SD SPI host (`SD_SPI_HOST`) is distinct from the display host (`TFT_HOST`).

| Function | Description |
|---|---|
| `sdcard_mount()` | Initialize SPI bus (once), configure device CS + frequency, call `esp_vfs_fat_sdspi_mount()` at `/sdcard` |
| `sdcard_unmount()` | Call `esp_vfs_fat_sdcard_unmount()`, set `card = NULL`; SPI bus stays initialized to avoid interfering with TFT SPI |

After a successful mount, standard POSIX file I/O works at `/sdcard/`. This is how all firmware and resource files are accessed.

---

### `factory_log.h` — 除錯記錄閘門

A compile-time log gate, controlled independently of `sdkconfig` log levels via the `ENABLE_FACTORY_DEBUG_LOG` CMake option.

```c
// Enabled only when ENABLE_FACTORY_DEBUG_LOG=ON
#if FACTORY_LOG_LEVEL
    #define FACTORY_LOGD(tag, fmt, ...) ESP_LOGI(tag, fmt, ##__VA_ARGS__)
#else
    #define FACTORY_LOGD(tag, fmt, ...) do {} while (0)
#endif
```

`factory_log_silence_sd_stack()` 會在執行期透過 `esp_log_level_set(..., ESP_LOG_NONE)` 靜音 8 個 SD/FAT/SDMMC 記錄標籤。在除錯建置中（`FACTORY_LOG_LEVEL=1` 會提高 sdkconfig 的記錄上限）這是必要的，以避免 SD 堆疊內部的詳細輸出淹沒還原出廠程式本身的記錄。此函式是 `app_main()` 中第一個被呼叫的操作。

---

## OTA 資料備份／還原機制

這是救援系統最關鍵的不變量。主韌體與還原出廠程式之間的互動必須完全對稱。

```mermaid
sequenceDiagram
    participant Main as 主韌體\n(esp444.cpp)
    participant Flash as SPI Flash
    participant Factory as 還原出廠程式\n(restore_otadata_from_backup)

    Note over Main: 使用者觸發 [ESP444]FACTORY
    Main->>Flash: 讀取目前的 otadata 項目（0x10000、64B）
    Main->>Flash: 將 entry1 寫入備份扇區（0xB000、32B）
    Main->>Flash: 將 entry2 寫入備份扇區（0xB000+32、32B）
    Main->>Flash: 在（0xB000+0x40）寫入魔術值 0xAA55AA55
    Main->>Flash: esp_ota_set_boot_partition("factory")
    Main->>Main: esp_restart()

    Note over Factory: app_main() —— 第一個操作
    Factory->>Flash: 讀取（0xB000+0x40）的魔術值
    Flash-->>Factory: 0xAA55AA55 → 備份存在
    Factory->>Flash: 讀取 entry1（0xB000、32B）
    Factory->>Flash: 讀取 entry2（0xB000+32、32B）
    Factory->>Flash: 抹除 otadata 扇區 0（0x10000、4KB）
    Factory->>Flash: 抹除 otadata 扇區 1（0x11000、4KB）
    Factory->>Flash: 寫入 entry1 → 0x10000
    Factory->>Flash: 寫入 entry2 → 0x11000
    Factory->>Flash: 抹除備份扇區（0xB000、4KB）
    Note over Factory: otadata 已完整還原 —— 斷電安全
```

**`OTADATA_BACKUP_OFFSET` 限制檢查清單（`0xB000`）**：
- 位於 bootloader 之後 ✓
- 位於分割區表之前（`CONFIG_PARTITION_TABLE_OFFSET = 0xC000`）✓
- 不與分割區重疊（第一個分割區 = 0xD000 的 NVS）✓
- 4 KB 對齊 ✓

**必須**在還原出廠程式的 `sdkconfig` 中設定 **`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`**。`esp_flash_erase_region(NULL, 0xB000, ...)` 指向第一個分割區之下的位址 —— ESP-IDF 預設會中止此操作。

> **移植注意事項：**將此還原出廠程式移植到新開發板時，必須針對該開發板的快閃記憶體佈局重新計算 `OTADATA_BACKUP_OFFSET`，且**相同的數值**必須同時出現在本檔案與主韌體的 `esp444.cpp` 中。

---

## 與電容式版本（`esp32_3248s035c`）的差異

| 面向 | `esp32_3248s035r`（此模組） | `esp32_3248s035c` |
|---|---|---|
| 觸控控制器 | XPT2046（電阻式，SPI） | 電容式（I²C 或專用 SPI） |
| 觸控 SPI 匯流排 | 與顯示器**共用**（TFT_HOST，第二個 CS 引腳） | 獨立介面 |
| 觸控校正 | `calibrate()` 依 `hw_config.h` 的 ADC 常數進行線性換算 | 不需要 |
| 壓力偵測 | `z = Z1 + 4095 − Z2`，閾值 300 | 不適用 |
| `touch_init()` | 在 TFT_HOST 上呼叫 `spi_bus_add_device()` | 不同的初始化方式 |
| 顯示器驅動程式（`st7796.c`） | MADCTL `0x88`，透過 `rotation_map[]` 實作 Y 軸鏡像 | 相同的方向邏輯 |
| 自訂 bootloader | 無 | 無 |
| `main.c`、`gfx.c`、`buttons.c`、`encoder.c`、`buzzer.c`、`sdcard.c` | 與 `esp32_3248s035c` 相同 | 與 `esp32_3248s035r` 相同 |

> **另請參見：**[`esp32_3248s035c_factory.md`](esp32_3248s035c_factory.md)

---

## 建置系統整合

> **另請參見：**[`esp32_3248s035r_build_scripts.md`](esp32_3248s035r_build_scripts.md)，內含完整的變體建置系統。

Factory 應用程式位於 `boards/esp32_3248s035r/Factory/`，是一個獨立的 ESP-IDF 專案，透過 `build_scripts/build_one.py` 建置。主要的 CMake 選項如下：

| CMake 選項 | 預設值 | 效果 |
|---|---|---|
| `ENABLE_FACTORY_DEBUG_LOG` | OFF | ON：設定 `FACTORY_LOG_LEVEL=1`，啟用 `FACTORY_LOGD`，並提高 sdkconfig 的記錄等級上限 |
| `ENABLE_SNAPSHOT` | OFF | ON：啟用 GPIO0 snapshot 觸發與所有 `gfx_snapshot_*` 函式；需要 SD 卡 |
| `ENABLE_CUSTOM_BOOT_LOADER` | OFF | 必須保持 OFF——此開發板沒有可在開機時按住的實體按鈕 |

`common.py` 中的 `build_variant()` 會執行 CMake、產生 UI 資源、將 factory 產物複製到安裝程式目錄、打包 `ui_resources_kit`，並記錄二進位檔案大小。

---

## 與其他模組的關係

```mermaid
graph TD
    FACTORY["esp32_3248s035r_factory\n（本模組）"]

    BSP["esp32_3248s035r_bsp\n主韌體 BSP：\nboard_init、LVGL、control events"]
    BUILD["esp32_3248s035r_build_scripts\n變體建置器"]
    SIBLING_C["esp32_3248s035c_factory\n電容式觸控變體\n（相同的選單／gfx 邏輯）"]
    PIBOT["pibot_pendant_v1_0_factory_app\n參考實作\n（實體按鈕／編碼器／蜂鳴器）"]
    DISP_DRV["display_spi_drivers\n共用的 disp_st7796 供應商驅動程式\n（僅限主韌體）"]
    TOUCH_DRV["touch_drivers\ntouch_xpt2046 供應商驅動程式\n（僅限主韌體）"]
    DOCS_FACTORY["docs/Factory/\nFactory 應用程式與 bootloader 文件"]

    FACTORY -->|"鏡射引腳／校準設定"| BSP
    FACTORY -->|"由其建置"| BUILD
    FACTORY -->|"選單／gfx 相同，\n觸控驅動程式不同"| SIBLING_C
    FACTORY -->|"衍生自\n（新增僅觸控的導覽）"| PIBOT
    FACTORY -.->|"獨立重新實作"| DISP_DRV
    FACTORY -.->|"獨立重新實作"| TOUCH_DRV
    FACTORY -->|"參考"| DOCS_FACTORY
```

- **[`esp32_3248s035r_bsp.md`](esp32_3248s035r_bsp.md)**：相同硬體的主韌體 BSP——包含 LVGL、`board_init()`、`touch_calibrate()` 與 `control_events_init()`。Factory 應用程式刻意避免此相依性。
- **[`esp32_3248s035c_factory.md`](esp32_3248s035c_factory.md)**：電容式觸控姊妹開發板的 factory 應用程式。只有 `touch.c`（以及一些方向細節）不同。
- **[`pibot_pendant_v1_0_factory_app.md`](pibot_pendant_v1_0_factory_app.md)**：建立共用救援模式的參考實作。該開發板上有實體按鈕、編碼器與蜂鳴器；3248S035R 版本透過 `GPIO_IS_VALID_GPIO()` 的保護判斷，將這些程式碼路徑保留為無動作的空操作。
- **[`display_spi_drivers.md`](display_spi_drivers.md)**：主韌體所使用的共用 `disp_st7796` ESP-LCD 供應商驅動程式。Factory 的 `st7796.c` 在不使用该框架的情況下重新實作了相同的初始化序列。
- **[`touch_drivers.md`](touch_drivers.md)**：主 BSP 所使用的 `touch_xpt2046` 供應商驅動程式。Factory 的 `touch.c` 是使用一般 `spi_master` 的較簡單重新實作。
