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

| 決策 | 理由 |
|---|---|
| 不依賴 LVGL | 即使主韌體或 `ui_resources` 分割區損毀，救援程式仍必須能夠啟動。完全獨立是必要條件。 |
| 共用 SPI 匯流排（螢幕＋觸控） | XPT2046 在此開發板上與 ST7796 連接到同一條硬體 SPI 匯流排，並使用自己專用的 CS 接腳。出廠驅動程式完全對應主韌體的接線方式。 |
| 所有週邊接腳預設為 `GPIO_NUM_NC` | 按鍵、編碼器與蜂鳴器的程式路徑與 pibot_pendant_v1_0 完全相同。透過 `GPIO_IS_VALID_GPIO()` 的防護判斷，可讓這些子系統靜默地不執行任何動作，而無需堆疊 `#ifdef`。 |
| OTA 資料備份磁區位於 `0xB000` | 位於分割區表格（0xC000）之下、4 KB 對齊，且不會與任何分割區重疊。由於 ESP-IDF 預設會拒絕寫入分割區表格以下的區域，因此需要 `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`。 |
| 僅觸控操作 | 虛擬的「上／下／OK」按鍵繪製在螢幕底部；`touch_hint_hit_test()` 會將整個寬度的點擊欄位對應到按鍵 ID，讓使用者在小螢幕上也能輕鬆點擊。 |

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

**OTA 資料還原**（`restore_otadata_from_backup`）：從 `0xB000` 的備份磁區中、偏移量 `+0x40` 處讀取魔術數字 `0xAA55AA55`。若找到，則將兩筆 32 位元組的 `otadata` 項目複製回 `0x10000`（先抹除這些磁區），然後抹除備份磁區。這會在顯示器初始化之前執行——即使還原後顯示器發生故障，快閃記憶體仍會保持在一致的狀態。

#### 選單系統

選單是在啟動時建立的 `menu_item_t` 結構靜態陣列。項目會根據啟動時偵測到的分割區配置與 SD 卡內容，有條件地加入：

| 選單項目 | 條件 | 動作 |
|---|---|---|
| 啟動 app0 | 一律 | `MENU_ACTION_BOOT_APP0` |
| 啟動 app1 | 快閃記憶體中存在 `app1` 分割區 | `MENU_ACTION_BOOT_APP1` |
| SD → app0 | always | `MENU_ACTION_SD_UPDATE_APP0` |
| SD → app1 | 快閃記憶體中存在 `app1` 分割區 | `MENU_ACTION_SD_UPDATE_APP1` |
| SD → 資源 | 一律 | `MENU_ACTION_SD_UPDATE_RES` |

導覽列會呼叫 `menu_move(±1)`，在清單邊界處會循環繞回。選取的項目会以藍色方框（`MENU_HIGHLIGHT`）與亮藍色文字（`MENU_HIGHLIGHT_TXT`）標示。SD 檔案指示（`FW` / `RES`）會顯示在頁首區域。

#### 輸入分派

三種輸入來源皆匯聚到單一的 `dispatch_button()` 呼叫：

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

資源燒錄（`action_sd_update_res`）採用相同的模式，但使用 `esp_partition_erase_range` + `esp_partition_write` 而非 OTA API，並依名稱鎖定 `ui_resources` 資料分割區。兩種操作在完成後都會重新命名 SD 卡上的來源檔案：`.bin` → `.ok`（成功）或 `.bin` → `.bad`（失敗）。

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

**壓力偵測**：使用公式 `z = Z1 + 4095 − Z2`。以 300 的門檻值區分真實觸控與雜訊。

**校準**（`calibrate()`）：將原始 12 位元 ADC 範圍 `[TOUCH_CALIBRATION_X_MIN, TOUCH_CALIBRATION_X_MAX]` 線性對應至螢幕像素 `[0, SCREEN_WIDTH]`。常數與交換／鏡像旗標定義於 `hw_config.h`。

**`read_reg12(cmd)`**：全雙工 24 位元傳輸——指令位元組後接兩個虛擬位元組——時脈讀入 16 位元回應，再以 `>> 3` 取出 12 位元 ADC 值。這與主 BSP 的 `touch_xpt2046_def.h::touch_xpt2046_spi_read_reg12` 所用慣例一致。

> **電阻式與電容式**：`-r` 版本需要校準常數與壓力偵測。電容式 `-c` 版本（[esp32_3248s035c_factory.md](esp32_3248s035c_factory.md)）直接回報像素座標，不需要校準。

---

### `buttons.c` — GPIO 按鍵驅動程式

最多支援三個按鈕（`BTN_1`、`BTN_2`、`BTN_3`），對應至 `hw_config.h` 中的 GPIO 接腳。在 ESP32-3248S035R 上，所有按鈕接腳皆為 `GPIO_NUM_NC`。

| 函式 | 說明 |
|---|---|
| `buttons_init()` | 計算 `pin_mask`；若遮罩為 0 則完全跳過 GPIO 設定 |
| `button_is_pressed(btn)` | 若 GPIO 位準為 LOW（低電位有效）則回傳 `true`；並防範無效接腳 |
| `button_wait_press(timeout_ms)` | 以 20 ms 間隔輪詢；去抖動 50 ms；等待放開；回傳 ID 或 `BTN_NONE`。`timeout_ms=0` 表示無限長。 |
| `pin_bit(gpio_num)` | 若有效則回傳 `1ULL << pin`，否則回傳 `0ULL` — 避免在 `GPIO_NUM_NC` 上進行負向位移而產生未定義行為（UB） |

主迴圈中使用的 100 ms 逾時，可在沒有任何按鈕被按下時，仍保持編碼器與觸控輪詢的即時回應。

---

### `encoder.c` — 旋轉編碼器驅動程式

使用 ESP-IDF 的 **PCNT**（脈衝計數器）週邊進行正交解碼。共設定兩個通道：
- **通道 A**：邊緣取自 `ENCODER_A_PIN`，電平取自 `ENCODER_B_PIN`
- **通道 B**：邊緣取自 `ENCODER_B_PIN`，電平取自 `ENCODER_A_PIN`

正交解碼：當 B 為低電位時，通道 A 在上升邊緣遞增、在下降邊緣遞減；通道 B 則相反。1000 ns 的毛刺濾波器與主韌體的 PCNT 設定一致。

`encoder_read()` 回傳自上次呼叫以來累積的**定位段數**（`raw_count / PULSES_PER_DETENT`，預設為 4），然後清除計數器。在主迴圈中，順時針旋轉對應 `menu_move(-1)`（上），逆時針則對應 `menu_move(+1)`（下）。

在 ESP32-3248S035R 上，兩個編碼器引腳皆為 `GPIO_NUM_NC`：`encoder_init()` 會立即回傳 `ESP_OK`，而 `encoder_read()` 永遠回傳 0。

---

### `buzzer.c` — 位元翻轉（Bit-Bang）蜂鳴器

透過直接翻轉 GPIO 產生短促的方波嗶聲（不使用 PWM/LEDC）。參數：2700 Hz、40 ms 持續時間（約 108 個半週期）。`buzzer_beep_short()` 使用 `esp_rom_delay_us()` — 一個**阻塞式呼叫（約 40 ms）**，僅用於可接受短暫停頓的觸控按壓回饋。

在 ESP32-3248S035R 上，`BUZZER_PIN` 為 `GPIO_NUM_NC` — 兩個函式都由 `GPIO_IS_VALID_GPIO()` 保護，成為無聲的空操作。

---

### `sdcard.c` — SPI SD 卡驅動程式

透過 `sdspi_host` 在 SD 卡上掛載 FAT 檔案系統。SPI 匯流排僅初始化一次（`spi_bus_inited` 旗標），並在掛載／卸載週期之間重複使用。SD SPI 主機（`SD_SPI_HOST`）與顯示器主機（`TFT_HOST`）不同。

| 函式 | 說明 |
|---|---|
| `sdcard_mount()` | 初始化 SPI 匯流排（僅一次）、設定裝置 CS 與頻率，並在 `/sdcard` 呼叫 `esp_vfs_fat_sdspi_mount()` |
| `sdcard_unmount()` | 呼叫 `esp_vfs_fat_sdcard_unmount()`，將 `card = NULL`；SPI 匯流排維持已初始化狀態，以避免干擾 TFT SPI |

掛載成功後，即可在 `/sdcard/` 使用標準的 POSIX 檔案 I/O。所有韌體與資源檔案都是透過此方式存取。

---

### `factory_log.h` — 除錯記錄閘門

編譯時期的日誌開關，透過 `ENABLE_FACTORY_DEBUG_LOG` CMake 選項獨立於 `sdkconfig` 的日誌等級進行控制。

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
