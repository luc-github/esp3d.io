---
title: "esp32s3_8048s043c — 出廠／救援應用程式"
---

# esp32s3_8048s043c — 出廠／救援應用程式

## 簡介

`esp32s3_8048s043c_factory` 模組是 **ESP32-S3 8048S043C** 電路的獨立救援韌體：這是一塊 800 × 480 電容式觸控 LCD 電路，由 ST7262 RGB 並列面板與 GT911 I2C 觸控控制器驅動。

有別於某些電路需在開機時按住實體按鈕才進入救援模式（例如 `pibot_pendant_v1_0`），**此電路沒有焊接任何實體按鈕、編碼器或蜂鳴器**——這三種週邊都接到 `GPIO_NUM_NC`。進入救援模式只能透過主韌體發出的軟體指令 `[ESP444]FACTORY`，該指令會先備份 OTA-data 分割區，再將開機分割區切換為 `factory`。之後出廠應用程式在啟動時會還原該備份，使下一次重新開機能回到正確的應用程式分割區。

出廠應用程式完全是自我contained 的：它實作了自身輕量的繪圖堆疊（不使用 LVGL）、自身的觸控驅動程式，以及自身的顯示驅動程式——全部都不依賴主韌體的基礎設施。

> **與類似出廠應用程式相比，此電路的關鍵差異：** ST7262 是需要 PSRAM 幀緩衝區的 RGB 並列面板。到目前為止已移植的其他電路都使用 SPI 面板（ST7796、ILI9341、ILI9485）。這意味著 `st7262_flush()` 在呼叫 `esp_lcd_panel_draw_bitmap()` 之前必須先反轉位元組順序，而 SPI 面板則直接在線纜上使用大端序資料。

---

## 模組位置

```
boards/esp32s3_8048s043c/Factory/
├── main/
│   ├── main.c            # App entry point, recovery menu, OTA actions
│   ├── gfx.c             # Graphics primitives + optional snapshot capture
│   ├── st7262.c          # ST7262 RGB-parallel display driver wrapper
│   ├── touch.c           # GT911 I2C touch controller wrapper
│   ├── touch.h           # touch_point_t type + API declaration
│   ├── sdcard.c          # SD card mount / unmount (SPI, FAT-VFS)
│   ├── buttons.c         # Button driver (no-op on this board)
│   ├── buzzer.c          # Buzzer driver (no-op on this board)
│   ├── encoder.c         # Rotary encoder driver (no-op on this board)
│   └── factory_log.h     # Compile-time debug logging gate
├── CMakeLists.txt
└── sdkconfig             # Base sdkconfig (+ sdkconfig.prod_log overlay)
```

> **沒有自訂 bootloader 目錄：** 此電路在開機時沒有實體按鈕可供偵測，因此未設定 `ENABLE_CUSTOM_BOOT_LOADER`，也没有 `custom_bootloader/` 或 `bootloader_components/` 資料夾。OTA-data 的備份／還原契約完全在軟體中達成。

---

## 架構總覽

```mermaid
block-beta
  columns 3

  block:hardware["硬體"]:1
    ST7262["ST7262\nRGB 並列面板\n800×480 原生橫向"]
    GT911["GT911\nI2C 電容式觸控"]
    SDCARD["SD 卡\nSPI / FAT-VFS"]
    NOPHY["按鈕 / 編碼器 / 蜂鳴器\n(GPIO_NUM_NC - 未焊接)"]
  end

  block:drivers["驅動程式封裝層"]:1
    st7262c["st7262.c\nRGB 面板初始化 + 輸出\n(PSRAM 幀緩衝區)"]
    touchc["touch.c\nGT911 設定 + 讀取\n+ 座標重新換算"]
    sdcardc["sdcard.c\nSPI 匯流排 + FAT 掛載"]
    buttonsc["buttons.c\n(防範 GPIO_NUM_NC)"]
    buzzerc["buzzer.c\n(防範 GPIO_NUM_NC)"]
    encoderc["encoder.c\n(防範 GPIO_NUM_NC)"]
  end

  block:app["應用程式"]:1
    gfxc["gfx.c\n像素繪製\n+ 快照存至 SD"]
    mainc["main.c\n救援選單\nOTA + SD 燒錄\n觸控導覽"]
    factorylog["factory_log.h\n條件式記錄閘門"]
  end

  ST7262 --> st7262c
  GT911 --> touchc
  SDCARD --> sdcardc
  NOPHY --> buttonsc
  NOPHY --> buzzerc
  NOPHY --> encoderc

  st7262c --> gfxc
  touchc --> mainc
  sdcardc --> mainc
  buttonsc --> mainc
  buzzerc --> mainc
  encoderc --> mainc
  gfxc --> mainc
  factorylog --> mainc
```

---

## 啟動與初始化流程

```mermaid
flowchart TD
    A([開機\n透過 ESP444 軟體觸發]) --> B[app_main]
    B --> C[factory_log_silence_sd_stack\n靜音 SD/FAT ESP-IDF 標籤]
    C --> D[restore_otadata_from_backup\n檢查 0xB000 是否有魔術值 0xAA55AA55]

    D --> E{找到備份？}
    E -- 否 --> F[跳過還原]
    E -- 是 --> G[從 @ 0xB000 的備份\n讀取兩筆 OTA 項目]
    G --> H{兩筆項目\n是否全為 0xFF？}
    H -- 是 --> I[跳過寫入]
    H -- 否 --> J[抹除 otadata\n@ 0x10000 + 0x11000]
    J --> K[將項目寫回\notadata 磁區]
    K --> I
    I --> L[抹除備份磁區\n@ 0xB000]

    F --> M
    L --> M[st7262_init\nGPIO 背光 + RGB 面板 + PSRAM 幀緩衝]
    M --> N{初始化成功？}
    N -- 否 --> O[等待 200 ms UART 輸出後中止]
    N -- 是 --> P[st7262_backlight ON\ngfx_init]
    P --> Q[buttons_init\nencoder_init\ntouch_init\nbuzzer_init]
    Q --> R[偵測 app1 分割區]
    R --> S[建立 menu_items 陣列]
    S --> T[probe_sd_files\n偵測 esp3dfw.bin + ui_resources.bin]
    T --> U[draw_menu]
    U --> V([主事件迴圈])
```

---

## 主事件迴圈 — 輸入分派

所有輸入來源都透過 `dispatch_button(button_id_t)` 統一處理，因此實體按鈕、編碼器轉動與虛擬觸控按鈕都會產生相同的結果。在此電路上，實體按鈕與編碼器一律回傳 `BTN_NONE` / 0。

```mermaid
flowchart LR
    LOOP([迴圈 週期]) --> SNAP

    subgraph opt ["ENABLE_SNAPSHOT（選填）"]
        SNAP[snapshot_check\nGPIO0 去彈跳]
    end

    SNAP --> ENC[encoder_read\nPCNT 脈衝 ÷ 4]
    ENC --> |順時針 → menu_move −1\n逆時針 → menu_move +1| LOOP2[ ]
    ENC --> BTN[button_wait_press\n100 ms 逾時]
    BTN --> |BTN_1/2/3| DISPATCH
    BTN --> TCH[touch_read\nGT911 輪詢]
    TCH --> |未按下| LOOP
    TCH --> HIT[touch_hint_hit_test\nx/y → 虛擬 BTN_1/2/3]
    HIT --> |BTN_NONE| LOOP
    HIT --> |vbtn| FB[draw_button_hint_pressed\nbuzzer_beep_short\n80 ms 延遲\ndraw_button_hints]
    FB --> DISPATCH[dispatch_button]
    DISPATCH --> |BTN_1| UP[menu_move −1\n← 上]
    DISPATCH --> |BTN_2| DN[menu_move +1\n← 下]
    DISPATCH --> |BTN_3| EX[execute_selected_action]
    UP --> LOOP
    DN --> LOOP
    EX --> LOOP
```

---

## 選單系統

### 選單項目類型

```c
typedef struct {
    const char *label;      // Text shown in the menu list
    menu_action_t action;   // Action executed on BTN_3 / touch OK
    uint16_t color;         // Foreground color when not selected
} menu_item_t;
```

### 可用的選單動作

| 動作 | 顯示時機 | 說明 |
|---|---|---|
| `MENU_ACTION_BOOT_APP0` | 一律顯示 | `esp_ota_set_boot_partition("app0")` → `esp_restart()` |
| `MENU_ACTION_BOOT_APP1` | 存在 `app1` 分割區時 | `esp_ota_set_boot_partition("app1")` → `esp_restart()` |
| `MENU_ACTION_SD_UPDATE_APP0` | 一律顯示 | 透過 OTA API 將 `/sdcard/esp3dfw.bin` 燒錄至 `app0` |
| `MENU_ACTION_SD_UPDATE_APP1` | 存在 `app1` 時 | 透過 OTA API 將 `/sdcard/esp3dfw.bin` 燒錄至 `app1` |
| `MENU_ACTION_SD_UPDATE_RES` | 一律顯示 | 將 `/sdcard/ui_resources.bin` 燒錄至 `ui_resources` 分割區 |

> 此電路僅出貨 `app0`；`app1` 分支雖然已編入，但若分割區不存在，執行時會隱藏對應的選單項目。

---

## OTA 資料的備份與還原

此電路不使用自訂 bootloader。主韌體的 `esp444.cpp` 會在切換到 factory 分割區之前寫入 otadata 備份；`restore_otadata_from_backup()` 則是 `app_main()` 中最先執行的操作。

一般性的備份／還原設計請參見 [factory_update_actions_otadata.md](factory_update_actions_otadata.md)。此電路專屬的常數如下：

| 常數 | 值 | 限制 |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | ESP32-S3 標準的 otadata 位置 |
| `OTADATA_SECTOR_SIZE` | `0x1000`（4 KB） | 兩個磁區（每個 OTA slot 一個） |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | 位於 bootloader 之後、分割區表（`0xC000`）之前 |
| `BACKUP_MAGIC_OFFSET` | `0x40` | 備份磁區內的偏移量 |
| `BACKUP_MAGIC` | `0xAA55AA55` | 與 `esp444.cpp` 完全一致的哨兵值 |

> ⚠️ **必須設定 `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED`。** 出廠應用程式會寫入 `0xB000`，此位置低於第一個分割區。ESP-IDF 預設的 `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ABORTS` 會中止此類寫入。出廠版的 sdkconfig 必須啟用 `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`。這是刻意為之——出廠應用程式是具特权的救援工具。

```mermaid
sequenceDiagram
    participant MF as 主韌體\nesp444.cpp
    participant Flash as SPI Flash
    participant FA as 出廠應用程式\nmain.c

    MF->>Flash: 在 0x10000 讀取 otadata 項目
    MF->>Flash: 將項目寫入 0xB000 的備份
    MF->>Flash: 在 0xB040 寫入 magic 0xAA55AA55
    MF->>Flash: esp_ota_set_boot_partition(factory)
    MF->>MF: esp_restart()

    Note over FA: 出廠應用程式啟動（app_main）

    FA->>Flash: 在 0xB040 讀取 magic
    alt Magic 有效（0xAA55AA55）
        FA->>Flash: 從 0xB000 讀取 entry1、entry2
        FA->>Flash: 抹除 0x10000 與 0x11000 的 otadata
        FA->>Flash: 將項目寫回 otadata 磁區
        FA->>Flash: 抹除 0xB000 的備份磁區
    else 沒有有效的備份
        FA->>FA: 跳過還原 - 正常繼續
    end
    FA->>FA: 繼續進行顯示初始化與選單
```

---

## SD 韌體更新流程

See also [factory_update_actions_sd_flash.md](factory_update_actions_sd_flash.md) for the cross-board description of this pattern.

```mermaid
flowchart TD
    START([action_sd_update\ntarget_label]) --> FIND[esp_partition_find_first\n依標籤尋找 APP]
    FIND --> |找不到| E1[show_status: 找不到分割區]
    FIND --> MOUNT[sdcard_mount]
    MOUNT --> |失敗| E2[show_status: 沒有 SD 卡]
    MOUNT --> OPEN[fopen /sdcard/esp3dfw.bin]
    OPEN --> |失敗| E3[show_status: SD 卡上沒有 esp3dfw.bin]
    OPEN --> SIZE[fseek SEEK_END\n檢查大小 ≤ 分割區大小]
    SIZE --> |無效| E4[show_status: 韌體大小無效]
    SIZE --> FLASH[draw_flashing_screen\nesp_ota_begin]
    FLASH --> LOOP["迴圈：fread 1 KB\nesp_ota_write\ndraw_progress(%)"]
    LOOP --> |讀取／寫入錯誤| FAIL
    LOOP --> |所有位元組皆已寫入| OTAEND[esp_ota_end\nesp_ota_set_boot_partition]
    OTAEND --> |失敗| FAIL
    OTAEND --> OK[draw_result: 成功\n重新命名 → esp3dfw.ok\nsdcard_unmount\n2 秒\nesp_restart]
    FAIL[draw_result: 失敗\n重新命名 → esp3dfw.bad\nsdcard_unmount\n3 秒\ndraw_menu]
```

---

## SD 資源更新流程

```mermaid
flowchart TD
    START([action_sd_update_res]) --> FIND[esp_partition_find_first\nDATA: ui_resources]
    FIND --> |找不到| E1[show_status: 沒有 ui_resources 分割區]
    FIND --> MOUNT[sdcard_mount]
    MOUNT --> |失敗| E2[show_status: 沒有 SD 卡]
    MOUNT --> OPEN[fopen /sdcard/ui_resources.bin]
    OPEN --> |失敗| E3[show_status: 沒有 ui_resources.bin]
    OPEN --> HDR["讀取 16 位元組的建置標頭\n若 magic == 'ESP3' 則記錄 variant 字串"]
    HDR --> SIZE[檢查檔案大小 ≤ 分割區大小]
    SIZE --> |無效| E4[show_status: 資源大小無效]
    SIZE --> ERASE[esp_partition_erase_range\n整個 ui_resources 分割區]
    ERASE --> |失敗| FAIL
    ERASE --> LOOP["迴圈：fread 1 KB\nesp_partition_write\ndraw_progress(%)"]
    LOOP --> |錯誤| FAIL
    LOOP --> |完成| OK[draw_result: 完成\n重新命名 → ui_resources.ok\nsdcard_unmount\n2 秒\nesp_restart]
    FAIL[draw_result: 失敗\n重新命名 → ui_resources.bad\nsdcard_unmount\n3 秒\ndraw_menu]
```

---

## 顯示驅動程式 — `st7262.c`

這是對共用的 `hardware/drivers_video_rgb/disp_st7262` 元件所做的薄封裝。共用驅動程式的參考說明請見 [display_drivers_rgb.md](display_drivers_rgb.md)。

### 此電路與 SPI 面板電路的差異

| 面向 | SPI 電路（ST7796 / ILI9341 / ILI9485） | 此電路 — ST7262 RGB |
|---|---|---|
| 幀緩衝區 | 無（像素透過 SPI DMA 串流輸出） | 必須使用 PSRAM（`fb_in_psram=true`） |
| 繪製 API | `lcd_panel_draw_bitmap` → SPI 交易 | `esp_lcd_panel_draw_bitmap` → 複製到 PSRAM |
| 位元組順序 | 線纜上為大端序（SPI 慣例） | PSRAM 中為原生端序 |
| 背光 | 多為 PWM / LEDC | 簡單的 GPIO 開關（`TFT_LED`） |
| 方向 | 多為旋轉 90°（直向機殼） | 原生橫向 — `DISP_ST7262_ORIENTATION_LANDSCAPE`（純直通，不使用 `swap_xy/mirror`） |

### `st7262_flush()` 中的位元組交換（Byte-Swap）

`gfx.c` 以**大端序 RGB565**（所有開發板共用的慣例）寫入像素。`st7262_flush()` 必須將其反轉為原生位元組序，才能寫入 PSRAM 中的 framebuffer：

```c
for (size_t i = 0; i < count; i++) {
    uint16_t v = data[i];
    scratch[i] = (uint16_t)((v >> 8) | (v << 8));  // big-endian → native
}
esp_lcd_panel_draw_bitmap(s_panel, x0, y0, x1 + 1, y1 + 1, scratch);
```

此處使用區域性的 `scratch[SCREEN_WIDTH]` 緩衝區，而非原地交換，原因是 `gfx_hline()` / `gfx_fill_rect()` / `gfx_clear()` 只会**一次**填滿 `line_buf`，然後以**同一個指標**逐列呼叫 `gfx_flush()`——若採原地交換，會導致每隔一次呼叫就出現顏色錯誤的交錯列。

---

## 圖形層 — `gfx.c`

一個極簡、不依賴 LVGL 的像素繪圖器。跨開發板的設計說明請參見 [factory_graphics.md](factory_graphics.md)。

### 繪圖管線

```mermaid
flowchart LR
    APP["應用程式\ngfx_clear / gfx_fill_rect\ngfx_draw_string / gfx_rect\ngfx_hline / gfx_vline"] --> PREP["gfx.c\n顏色位元組交換 → 大端序\n填入靜態的 line_buf[SCREEN_WIDTH]"]
    PREP --> FLUSH["gfx_flush(x0,y0,x1,y1,data,count)"]
    FLUSH --> ST7262["st7262_flush()\n反轉位元組 → 原生端序\n寫入 scratch[SCREEN_WIDTH]\nesp_lcd_panel_draw_bitmap"]
    FLUSH --> |ENABLE_SNAPSHOT| SNAP["snap_write()\nfseek 至像素偏移位置\nfwrite 原生 RGB565"]
    ST7262 --> PANEL["ST7262 面板\nPSRAM 圖框緩衝區\n→ 顯示器"]
    SNAP --> FILE["/sdcard/snap###.raw"]
```

### 快照檔案格式（`ENABLE_SNAPSHOT`）

| Offset | Size | Content |
|---|---|---|
| 0 | 4 B | Width in pixels (little-endian `uint32`) |
| 4 | 4 B | Height in pixels (little-endian `uint32`) |
| 8 | W × H × 2 B | Raw RGB565 pixels, native endian, row-major |

Convert to PNG with `tools/images_converter/raw2png.py`. See [factory_snapshot.md](factory_snapshot.md) for the complete snapshot design.

---

## 觸控驅動程式 — `touch.c`

Wrapper over the shared `hardware/common/drivers/touch_gt911` component. See [factory_touch.md](factory_touch.md) for the cross-board touch driver pattern and [touch_controllers.md](touch_controllers.md) for the shared GT911 hardware driver.

### GT911 座標重新縮放

The GT911's internal `x_max` / `y_max` registers do **not** match the physical 800 × 480 panel resolution on this board (measured at approximately 468 × 253 on real hardware). Raw coordinates must be rescaled:

```c
pt.x = (int)data.x * SCREEN_WIDTH  / touch_gt911_get_x_max();
pt.y = (int)data.y * SCREEN_HEIGHT / touch_gt911_get_y_max();
```

這與主韌體中 `board_init.c` 處理相同控制器的方式完全一致（請參見 [esp32s3_8048s043c.md](esp32s3_8048s043c.md)）。

### 虛擬按鈕點擊判定

底列區域會繪製三個虛擬按鈕圖示（向上箭頭／向下箭頭／核取記號）。`touch_hint_hit_test()` 使用實際圖示中心之間的行中線，將原始觸控座標對應到 `button_id_t`——**不是**簡單地以螢幕寬度 ÷ 3 來切分，因為在寬達 800 px 的畫布上，這樣會錯誤對應到集中排列的圖示：

```
SCREEN_WIDTH = 800 px

BTN_HINT_CX1 = 400 − 100 = 300   (BTN_1 — Up)
BTN_HINT_CX2 = 400               (BTN_2 — Down)
BTN_HINT_CX3 = 400 + 100 = 500   (BTN_3 — OK)

boundary_1_2 = (300 + 400) / 2 = 350
boundary_2_3 = (400 + 500) / 2 = 450

x < 350  →  BTN_1 (Up)
x < 450  →  BTN_2 (Down)
x ≥ 450  →  BTN_3 (OK)
```

---

## 螢幕版面配置

```
y=  0  ┌────────────────────────────────────────────────────────────────────────────┐
       │ ╔══════════════════════════════════════════════════════════════════════════╗ │
       │ ║                Recovery <version>               ← title, cyan           ║ │
       │ ╚══════════════════════════════════════════════════════════════════════════╝ │
y= 40  │────────────────────────────────────────────────────────────────────────────│ hline
y= 45  │             Active: <partition label>             ← yellow                  │
y= 68  │ SD:   FW (green)   RES (cyan)                   ← right-aligned SD status  │
y= 88  │────────────────────────────────────────────────────────────────────────────│ hline
y= 94  │ ┌──────────────────────────────────────────────────────────────────────┐    │ ← MENU_START_Y
       │ │ ▶ Boot app0          ← highlight box (dark blue) + bright-blue text  │    │   item 0, h=34
       │ └──────────────────────────────────────────────────────────────────────┘    │
       │   SD -> app0           ← green                                              │   item 1
       │   SD -> app1           ← green  (if app1 exists)                           │   item 2
       │   SD -> resources      ← cyan                                               │   item 3
       │                                                                              │
       │────────────────────────────────────────────────────────────────────────────│ STATUS_Y−7 hline
STATUS_Y  │   Power off to cancel   OR   <status message>  ← footer zone            │
BTN_BASE  │━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ │ separator
       │       ⬆ blue (CX1=300)      ⬇ blue (CX2=400)      ✓ green (CX3=500)       │ virtual btns
y=480  └────────────────────────────────────────────────────────────────────────────┘
```

### 版面常數

| 常數 | 值 | 推導方式 |
|------|---|---|
| `MENU_START_Y` | `94` | 以 320×480 直向參考開發板為基準，按比例 ×0.85 縮放 |
| `MENU_ITEM_H` | `34` | 項目列高度（含 2 px 間距） |
| `MENU_PAD_X` | `20` | 水平邊距 |
| `FONT_WIDTH` | `12` | 等寬字型行寬（`font12x24`） |
| `FONT_HEIGHT` | `24` | 等寬字型列高 |
| `BTN_CIRCLE_R` | `30` | 虛擬按鈕圓形半徑 |
| `BTN_HINT_CX1/2/3` | `300 / 400 / 500` | 圖示中心（集中於 `SCREEN_WIDTH/2 = 400` 附近） |

---

## SD 卡驅動程式 — `sdcard.c`

SD 卡使用 SPI（非 SDIO），搭配 ESP-IDF 的 FAT-VFS 層，掛載於 `/sdcard`。跨開發板的共用模式請參見 [factory_sdcard.md](factory_sdcard.md)。

### SD 檔案生命週期

| 檔案 | 燒錄成功後的狀態 | 燒錄失敗後的狀態 |
|---|---|---|
| `/sdcard/esp3dfw.bin` | 重新命名為 `esp3dfw.ok` | 重新命名為 `esp3dfw.bad` |
| `/sdcard/ui_resources.bin` | 重新命名為 `ui_resources.ok` | 重新命名為 `ui_resources.bad` |
| `/sdcard/snap###.raw` | 由快照功能建立 | — |

> SPI 匯流排只初始化一次，且在掛載／卸除週期之間永不釋放，以避免干擾其他 SPI 週邊裝置（此模式為所有 factory SD 驅動程式共用）。

---

## 實體週邊驅動程式

三個週邊驅動程式都採用相同的防護模式——它們會檢查 `GPIO_NUM_NC`，並在此開發板上成為空操作（no-op）。程式碼與其他開發板完全相同，因此若這些零件日後被焊上，無需修改即可運作。

跨開發板的驅動程式設計請參見 [factory_buttons.md](factory_buttons.md)、[factory_encoder.md](factory_encoder.md) 與 [factory_buzzer.md](factory_buzzer.md)。

| 驅動程式 | 接腳 | 在此開發板上的行為 |
|---|---|---|
| `buttons.c` — `buttons_init()` | `BUTTON_1/2/3_PIN = GPIO_NUM_NC` | `pin_mask == 0` → 提前返回；`button_wait_press()` 逾後永遠返回 `BTN_NONE` |
| `encoder.c` — `encoder_init()` | `ENCODER_A/B_PIN = GPIO_NUM_NC` | `!GPIO_IS_VALID_GPIO()` → 跳過 PCNT；`encoder_read()` 永遠返回 `0` |
| `buzzer.c` — `buzzer_beep_short()` | `BUZZER_PIN = GPIO_NUM_NC` | `!GPIO_IS_VALID_GPIO()` → 提前返回 |

---

## 快照功能（`ENABLE_SNAPSHOT`）

一個選擇性的螢幕擷取機制，由按下 BOOT 按鈕（`GPIO_NUM_0`）觸發。完整設計請參見 [factory_snapshot.md](factory_snapshot.md)。

```mermaid
flowchart TD
    CHK[snapshot_check] --> G0{GPIO0 == 0?}
    G0 -- 否 --> RET([返回])
    G0 -- 是 --> DEB1[50 ms 去抖動]
    DEB1 --> G0B{仍然按著？}
    G0B -- 否 --> RET
    G0B -- 是 --> MT[sdcard_mount]
    MT --> NUM[snap_find_next_number\nSD 上第一個不存在的 snap###.raw]
    NUM --> BEGIN[gfx_snapshot_begin\n建立檔案、寫入標頭、\n預先填入零]
    BEGIN --> RDR{s_snap_in_flash?}
    RDR -- 是 --> FP[draw_flashing_screen\ndraw_progress 顯示最後 %]
    RDR -- 否 --> MP[draw_menu\n若有待處理項目則 show_status]
    FP --> END[gfx_snapshot_end\nclose file]
    MP --> END
    END --> WAIT[等待 GPIO0 放開 + 50 ms]
    WAIT --> RET
```

`snapshot_check()` is called:
- On each main loop tick
- At the start of `action_sd_update()` (before OTA begin)
- On each progress update during firmware / resources flashing
- After `draw_result()` completes

---

## Logging — `factory_log.h`

See [factory_logging.md](factory_logging.md) for the cross-board logging design. This board follows the standard pattern.

| Macro | Active when | Maps to |
|---|---|---|
| `ESP_LOGE` / `ESP_LOGW` | Always | ESP-IDF error / warning |
| `FACTORY_LOGD(tag, fmt, ...)` | `FACTORY_LOG_LEVEL != 0` | `ESP_LOGI` |
| `FACTORY_LOGD(tag, fmt, ...)` | `FACTORY_LOG_LEVEL == 0` | No-op |

`factory_log_silence_sd_stack()` mutes the following ESP-IDF tags at runtime: `sdmmc`, `vfs_fat_sdmmc`, `sdmmc_periph`, `sdmmc_req`, `sdmmc_common`, `fatfs`, `sdspi`, `sd_diskio`.

---

## 建置設定

| CMake option | Effect |
|---|---|
| `ENABLE_FACTORY_DEBUG_LOG` | `FACTORY_LOG_LEVEL=1` → `FACTORY_LOGD` active; sdkconfig log ceiling raised to INFO |
| `ENABLE_SNAPSHOT` | Compiles GPIO0 snapshot trigger and `gfx_snapshot_begin/end/snap_write` |
| `ENABLE_CUSTOM_BOOT_LOADER` | **Not set** on this board — no bootloader hooks |

When `ENABLE_FACTORY_DEBUG_LOG` is OFF, `sdkconfig.prod_log` is applied on top of the base `sdkconfig`, silencing ESP-IDF startup logs emitted before `app_main()`.

---

## 元件互動順序

```mermaid
sequenceDiagram
    participant ML as 主迴圈
    participant ENC as encoder.c
    participant BTN as buttons.c
    participant TCH as touch.c / GT911
    participant GFX as gfx.c
    participant DSP as st7262.c
    participant SD as sdcard.c
    participant OTA as ESP-IDF OTA

    ML->>ENC: encoder_read() → 0（無編碼器）
    ML->>BTN: button_wait_press(100 ms) → BTN_NONE
    ML->>TCH: touch_read()
    TCH-->>ML: {pressed=true, x=410, y=440}
    ML->>ML: touch_hint_hit_test(410, 440) → BTN_3
    ML->>GFX: draw_button_hint_pressed(BTN_3)
    GFX->>DSP: st7262_flush(pixels)
    ML->>ML: execute_selected_action → action_sd_update("app0")
    ML->>SD: sdcard_mount()
    SD-->>ML: ESP_OK
    ML->>GFX: draw_flashing_screen()
    loop 每 1 KB 資料區塊
        ML->>SD: fread(buf, 1, 1024, fw_file)
        ML->>OTA: esp_ota_write(handle, buf, len)
        ML->>GFX: draw_progress(percent)
        GFX->>DSP: st7262_flush(進度條像素)
    end
    ML->>OTA: esp_ota_end()
    ML->>OTA: esp_ota_set_boot_partition("app0")
    ML->>GFX: draw_result(true, "成功！正在重新啟動...")
    ML->>SD: sdcard_unmount()
    ML->>ML: vTaskDelay(2000 ms) → esp_restart()
```

---

## 開發板硬體參考

| 屬性 | 值 |
|---|---|
| MCU | ESP32-S3 |
| 顯示控制器 | ST7262 RGB 並行 |
| 面板解析度 | 800 × 480（實體橫向，無旋轉） |
| 資料匯流排 | 16 位元 RGB 並行 |
| Framebuffer | PSRAM，1 個畫面（`fb_in_psram=true`） |
| 方向設定 | `DISP_ST7262_ORIENTATION_LANDSCAPE`（直接傳遞） |
| 觸控控制器 | GT911 |
| 觸控匯流排 | I2C |
| 觸控座標縮放 | 需要（GT911 回報約 468 × 253，而非 800 × 480） |
| 實體按鈕 | 無 — `GPIO_NUM_NC` |
| 旋轉編碼器 | 無 — `GPIO_NUM_NC` |
| 蜂鳴器 | 無 — `GPIO_NUM_NC` |
| SD 卡介面 | SPI |
| 救援模式進入方式 | 僅軟體（主韌體中的 ESP444） |
| 自訂 bootloader | 未使用 |
| 快照觸發 | 啟用 `ENABLE_SNAPSHOT` 時為 GPIO0（BOOT 按鈕） |

---

## 相關文件

| 文件 | 關係 |
|---|---|
| [esp32s3_8048s043c.md](esp32s3_8048s043c.md) | 開發板總覽；此開發板的主韌體 BSP |
| [Factory_Application_&_Bootloader.md](factory_app.md) | 所有開發板共用的上層 factory 應用總覽 |
| [factory_app_core.md](factory_app.md) | factory 應用核心設計（選單、OTA、共用模式） |
| [factory_graphics.md](factory_graphics.md) | 跨開發板的 `gfx.c` 圖形層設計 |
| [factory_touch.md](factory_touch.md) | 跨開發板的觸控驅動程式模式 |
| [factory_sdcard.md](factory_sdcard.md) | 跨開發板的 SD 卡驅動程式模式 |
| [factory_buttons.md](factory_buttons.md) | 跨開發板的按鈕驅動程式模式 |
| [factory_encoder.md](factory_encoder.md) | 跨開發板的編碼器驅動程式模式 |
| [factory_buzzer.md](factory_buzzer.md) | 跨開發板的蜂鳴器驅動程式模式 |
| [factory_snapshot.md](factory_snapshot.md) | 快照功能設計 |
| [factory_logging.md](factory_logging.md) | `factory_log.h` 條件式記錄 |
| [factory_update_actions_otadata.md](factory_update_actions_otadata.md) | OTA 資料備份／還原設計 |
| [factory_update_actions_sd_flash.md](factory_update_actions_sd_flash.md) | SD 韌體燒錄流程設計 |
| [display_drivers_rgb.md](display_drivers_rgb.md) | 共用的 `disp_st7262` 硬體驅動程式 |
| [touch_controllers.md](touch_controllers.md) | 共用的 `touch_gt911` 硬體驅動程式 |
| [bus_drivers.md](bus_drivers.md) | `touch.c` 中使用的共用 `bus_i2c` |
| [esp32s3_4827s043c_factory.md](esp32s3_4827s043c_factory.md) | 類似的 ESP32-S3 factory 應用（RGB 面板、GT911） |
| [esp32s3_8048_touch_lcd_7_factory.md](esp32s3_8048_touch_lcd_7_factory.md) | 類似的 ESP32-S3 factory 應用（RGB 面板、GT911、7 吋） |
