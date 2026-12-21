---
title: "esp32s3_8048_touch_lcd_7_factory"
---

# esp32s3_8048_touch_lcd_7_factory

`esp32s3_8048_touch_lcd_7_factory` 模組是 ESP32-S3 8048 Touch LCD 7" 電路的**出廠／救援分割區應用程式**——這是一塊 7 吋 800×480 RGB 並列介面顯示器電路，內建 Goodix GT911 電容式觸控螢幕。它以獨立、獨立的 ESP-IDF C 應用程式形式執行，不依賴 LVGL，佔用 flash 中的 `factory` OTA 槽位，並提供可用觸控操作的救援選單。

救援應用程式只能透過主韌體的**軟體觸發**（`[ESP444]FACTORY` 指令）進入。此電路沒有實體按鈕，因此沒有自訂 bootloader 掛載點。主韌體在切換分割區之前會先備份 `otadata`，而出廠應用程式則在啟動時將其還原。

它有四項核心職責：

1. **還原 OTA 開機狀態** —— 還原主韌體在切換到 factory 分割區之前所寫入的 `otadata` 備份。
2. **開機分割區選擇** —— 讓操作者切換使用中的 OTA 槽位（`app0` / `app1`）並重新啟動。
3. **韌體燒錄** —— 使用 ESP-IDF OTA API，將 `esp3dfw.bin` 從 SD 卡串流燒錄到 `app0` 或 `app1`。
4. **UI 資源燒錄** —— 將 SD 卡中的 `ui_resources.bin` 抹除並寫入 `ui_resources` 資料分割區。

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
   - 4.7 [快照子系統（選用）](#47-快照子系統選用)
5. [圖形層（`gfx.c`）](#5-圖形層gfxc)
6. [週邊驅動程式](#6-週邊驅動程式)
   - 6.1 [觸控 —— GT911（I2C）](#61-觸控--gt911i2c)
   - 6.2 [SD 卡（SPI）](#62-sd-卡spi)
   - 6.3 [按鈕](#63-按鈕)
   - 6.4 [蜂鳴器](#64-蜂鳴器)
   - 6.5 [旋轉編碼器](#65-旋轉編碼器)
   - 6.6 [日誌開關（`factory_log.h`）](#66-日誌開關factory_logh)
7. [CH422G IO 擴展器整合](#7-ch422g-io-擴展器整合)
8. [建置系統（`build_scripts/`）](#8-建置系統build_scripts)
9. [Flash 對映與 OTA 配置](#9-flash-對應表與-ota-配置)
10. [資料流程圖](#10-資料流程圖)
11. [相關模組](#11-相關模組)

---

## 1. 模組在系統中的位置

此模組是 `esp32s3_8048_touch_lcd_7` 電路目標的**子模組**，也是構成完整電路套件的三個子模組之一：

```mermaid
graph TD
    esp32s3_8048_touch_lcd_7["esp32s3_8048_touch_lcd_7<br/>（電路根節點）"]
    esp32s3_8048_touch_lcd_7_factory["esp32s3_8048_touch_lcd_7_factory<br/>（本模組 - Factory/main/）"]
    esp32s3_8048_touch_lcd_7_bsp["esp32s3_8048_touch_lcd_7_bsp<br/>（components/bsp/）"]
    esp32s3_8048_touch_lcd_7_build["esp32s3_8048_touch_lcd_7_build_scripts<br/>（build_scripts/）"]

    esp32s3_8048_touch_lcd_7 --> esp32s3_8048_touch_lcd_7_factory
    esp32s3_8048_touch_lcd_7 --> esp32s3_8048_touch_lcd_7_bsp
    esp32s3_8048_touch_lcd_7 --> esp32s3_8048_touch_lcd_7_build
```

The factory app is **separate from the main firmware**. It resides in the ESP32-S3's `factory` OTA partition and is entered only via the software `[ESP444]FACTORY` trigger issued by the main firmware (see `esp444.cpp`). There is no custom bootloader hook on this board — the board has no physical button to hold during power-on, so `ENABLE_CUSTOM_BOOT_LOADER` is `OFF` in `CMakeLists.txt`.

Contrast with boards that **do** have a custom bootloader hook (e.g. `pibot_pendant_v1_0`, `ESP32_S3_WROOM_CAM`), where the user can hold a physical button at power-on to enter recovery — see [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md).

---

## 2. 硬體脈絡

| Feature | Value |
|---------|-------|
| SoC | ESP32-S3 (dual-core Xtensa LX7, 240 MHz) |
| Display panel | ST7262-compatible, 800×480, 16-bit RGB565 parallel, 7 inch |
| Logical canvas | **800×480 landscape** (native, no rotation in factory app) |
| Touch IC | Goodix GT911 (capacitive, I2C at 0x5D or 0x14) |
| IO Expander | CH422G (I2C, same bus as GT911) — SD card CS and backlight |
| Physical buttons | **None** — `BUTTON_1/2/3_PIN` all `GPIO_NUM_NC` |
| Rotary encoder | **None** — `ENCODER_A/B_PIN` all `GPIO_NUM_NC` |
| Buzzer | **None** — `BUZZER_PIN` is `GPIO_NUM_NC` |
| SD card CS | **Not a raw GPIO** — asserted via CH422G EXIO3 |
| PSRAM | Yes (used only by main firmware LVGL buffers, not factory app) |

The factory app uses the panel in **native 800×480 landscape orientation** — no `swap_xy` / `mirror` flags are set, no physical/logical resolution split is needed. This differs from some sibling boards (e.g. `esp32s3_bzm_tft35_gt911`) that are mounted rotated in the pendant enclosure.

> **Note on GT911 coordinate reporting:** The GT911 on this board self-reports `x_max` / `y_max` values that do **not** match the physical 800×480 panel resolution. Raw coordinates must be rescaled using `touch_gt911_get_x_max()` / `touch_gt911_get_y_max()` — a step that the shared `touch_gt911` driver's internal flags do not handle automatically. See §6.1 for details.

---

## 3. 模組架構

```mermaid
graph TB
    subgraph Factory["Factory 應用程式 - Factory/main/"]
        main["main.c<br/>（app_main、選單、動作）"]
        gfx["gfx.c<br/>（像素繪製、快照）"]
        touch["touch.c<br/>（GT911 輪詢封裝）"]
        sdcard["sdcard.c<br/>（SPI 掛載／卸載）"]
        buttons["buttons.c<br/>（GPIO 去彈跳、NC 時無動作）"]
        buzzer["buzzer.c<br/>（位元翻轉嗶聲、NC 時無動作）"]
        encoder["encoder.c<br/>（PCNT 正交解碼、NC 時無動作）"]
        flog["factory_log.h<br/>（編譯期日誌開關）"]
    end

    subgraph SharedHW["共用硬體驅動程式"]
        gt911["touch_gt911<br/>（hardware/common/drivers/）"]
        bus_i2c["bus_i2c<br/>（hardware/common/drivers/）"]
        ch422g["io_ch422g<br/>（hardware/common/drivers/）"]
        st7262_drv["st7262<br/>（Factory/main/st7262.c）"]
        font["font12x24<br/>（Factory/main/）"]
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
    main --> ch422g

    touch --> gt911
    touch --> bus_i2c
    gfx --> st7262_drv
    gfx --> font
    ch422g --> bus_i2c

    gt911 --> bus_i2c
    sdcard --> fat
    encoder --> pcnt
    st7262_drv --> lcd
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
    C --> D["st7262_init()"]
    D --> E{初始化成功？}
    E -- 否 --> ABORT["abort()（先延遲 200ms 以清空 UART）"]
    E -- 是 --> F["st7262_backlight(true) + gfx_init()"]
    F --> G["buttons_init()（無操作：所有引腳皆 NC）"]
    G --> H["encoder_init()（無操作：所有引腳皆 NC）"]
    H --> I["touch_init() ← 啟動 I2C 匯流排"]
    I --> J["io_ch422g_configure() ← 使用同一條 I2C 匯流排"]
    J --> K["buzzer_init()（無操作：引腳 NC）"]
    K --> L["偵測分割區（has_app1？）"]
    L --> M["建立選單項目"]
    M --> N["probe_sd_files()"]
    N --> O["draw_menu()"]
    O --> P{ENABLE_SNAPSHOT？}
    P -- 是 --> Q["gpio_config GPIO0（BOOT 按鈕）"]
    P -- 否 --> R
    Q --> R["主事件迴圈"]
```

**Critical ordering constraint:** `touch_init()` initialises the shared I2C bus (`bus_i2c_init()`) as a side effect. `io_ch422g_configure()` **must follow** `touch_init()` — it uses the same I2C bus and will fail if called before the bus is up. Similarly, `probe_sd_files()` must follow `io_ch422g_configure()`, which permanently asserts the SD card CS low via CH422G EXIO3.

### 4.2 OTA 備份還原

The main firmware (see `esp444.cpp`) writes a backup of the two OTA data entries to a reserved 4 KB sector **before** switching the boot partition to `factory`. This backup lives at `OTADATA_BACKUP_OFFSET = 0xB000`, safely between the bootloader end and the partition table at `0xC000`. A 32-bit magic word (`0xAA55AA55`) at `+0x40` within the backup sector marks a valid backup.

`restore_otadata_from_backup()` runs at the very start of `app_main()`, before any display or peripheral initialization. The algorithm is:

```mermaid
flowchart TD
    R1["讀取 0xB000 + 0x40 的 magic"] --> R2{magic == 0xAA55AA55?}
    R2 -- 否 --> R_SKIP["傳回 false（無備份）"]
    R2 -- 是 --> R3["讀取 2 × 32 位元組的 OTA 項目<br/>位址 0xB000"]
    R3 --> R4{兩筆項目是否全為 0xFF？}
    R4 -- 是 --> CLEAR["goto clear_backup"]
    R4 -- 否 --> R5["抹除 OTADATA 扇區<br/>（0x10000 + 0x11000，各 4 KB）"]
    R5 --> R6["將非空的項目寫回<br/>OTADATA"]
    R6 --> CLEAR
    CLEAR["抹除備份扇區 0xB000<br/>（避免下次開機重複還原）"]
    CLEAR --> DONE["傳回 true"]
```

> **需要 `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED`：** `esp_flash_erase_region(NULL, 0xB000, …)` 指向第一個 ESP-IDF 分割區以下的位址。ESP-IDF 的預設設定（`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ABORTS`）會拒絕此操作。出廠版本的 `sdkconfig` 必須設定 `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`。這是刻意為之 —— 出廠應用程式是具備直接 flash 存取權限的特權救援工具。

關於此機制的跨電路設計，請參見 [factory_update_actions_otadata.md](factory_update_actions_otadata.md)。

### 4.3 選單系統

選單是一個在啟動時建立的 `menu_item_t` 結構靜態配置陣列：

```c
typedef struct {
    const char *label;
    menu_action_t action;
    uint16_t color;    /* text color when not selected */
} menu_item_t;
```

可用的動作（`menu_action_t`）：

| 動作 | 標籤 | 說明 |
|--------|-------|-------------|
| `MENU_ACTION_BOOT_APP0` | "Boot app0" | 將開機分割區設為 `app0` 並重新啟動 |
| `MENU_ACTION_BOOT_APP1` | "Boot app1" | 將開機分割區設為 `app1` 並重新啟動（僅在 `app1` 存在時） |
| `MENU_ACTION_SD_UPDATE_APP0` | "SD -> app0" | 將 `esp3dfw.bin` 從 SD 卡燒錄到 `app0` |
| `MENU_ACTION_SD_UPDATE_APP1` | "SD -> app1" | 將 `esp3dfw.bin` 從 SD 卡燒錄到 `app1`（僅在 `app1` 存在時） |
| `MENU_ACTION_SD_UPDATE_RES` | "SD -> resources" | 將 `ui_resources.bin` 從 SD 卡燒錄到 `ui_resources` 分割區 |

SD 卡在啟動時會被探測（`probe_sd_files()`），並在任何燒錄操作失敗後重新探測。當在卡上偵測到對應的 `.bin` 檔案時，SD 指示標籤 **FW**（綠色）與 **RES**（青色）會出現在頁首區域。

選單導覽函式：

- `menu_select(index)` —— 移動選取醒目提示、重繪舊項目與新項目，並清除任何作用中的狀態訊息。
- `menu_move(direction)` —— 環繞移動（`+1` / `-1`），並呼叫 `menu_select`。
- `execute_selected_action()` —— 派送目前醒目的動作。
- `show_status(msg, color)` —— 在頁腳區域顯示暫時的狀態訊息。
- `clear_status()` —— 清除狀態並還原為 "Power off to cancel"。

800×480 橫向畫面上的螢幕版面配置：

```
┌──────────────────────────────────────────────────────────────────────┐  y=0
│             "Recovery vX.Y"          (title, centered)               │  y=13
│  ─────────────────────────────────────────────────────────────────── │  y=40
│  Active: app0                                          SD: FW RES    │  y=45/68
│  ─────────────────────────────────────────────────────────────────── │  y=88
│  [ Boot app0                                                        ] │  y=94
│  [ Boot app1                                                        ] │  y=128
│  [ SD -> app0                                                       ] │  y=162
│  [ SD -> app1                                                       ] │  y=196
│  [ SD -> resources                                                  ] │  y=230
│                  ...                                                  │
│  ─────────────────────────────────────────────────────────────────── │  STATUS_Y-7
│                    Power off to cancel                                │  STATUS_Y
│  ══════════════════════════════════════════════════════════════════ │  BTN_HINT_BASE_Y
│            ↑                  ↓                  ✓                   │  BTN_HINT_CY
└──────────────────────────────────────────────────────────────────────┘  y=479
```

版面配置常數（800×480 橫向畫布，font12x24）：

| 常數 | 值 | 用途 |
|----------|-------|------|
| `MENU_START_Y` | 94 | 第一個選單項目的 Y 座標 |
| `MENU_ITEM_H` | 34 | 每一列項目的高度 |
| `MENU_PAD_X` | 20 | 與邊界之間的水平內距 |
| `FONT_WIDTH` | 12 | 字形行寬（font12x24） |
| `FONT_HEIGHT` | 24 | 字形列高（font12x24） |
| `BTN_CIRCLE_R` | 30 | 虛擬按鈕圖示半徑 |
| `BTN_HINT_H` | 69 | 虛擬按鈕列高度（2×30+9） |
| `BTN_HINT_CX1` | `SCREEN_WIDTH/2 − 100` = 300 | ↑ 按鈕中心 X |
| `BTN_HINT_CX2` | `SCREEN_WIDTH/2` = 400 | ↓ 按鈕中心 X |
| `BTN_HINT_CX3` | `SCREEN_WIDTH/2 + 100` = 500 | ✓ 按鈕中心 X |

### 4.4 觸控導覽

所有實體輸入引腳皆為 `GPIO_NUM_NC` —— 導覽完全由觸控驅動。三個**虛擬按鈕區域**以圓形外框圖示的形式繪製在螢幕底部。有效的觸控目標由圖示中心之間的中點來定義：

```
boundary_1_2 = (BTN_HINT_CX1 + BTN_HINT_CX2) / 2 = (300 + 400) / 2 = 350
boundary_2_3 = (BTN_HINT_CX2 + BTN_HINT_CX3) / 2 = (400 + 500) / 2 = 450

x < 350         → BTN_1 (↑ Up)
350 ≤ x < 450   → BTN_2 (↓ Down)
x ≥ 450         → BTN_3 (✓ OK)
y < BTN_HINT_BASE_Y → BTN_NONE (above button bar)
```

採用中點邊界而非將 800 px 螢幕寬度均分成三份，這一點至關重要：圖示集中在螢幕中央 200 px 的帶狀範圍內。若使用均分三等份的欄位（0–267、267–534、534–800），BTN_1（x=300）與 BTN_3（x=500）都會被對應到同一個中間欄。

主迴圈中的觸控輸入使用邊緣偵測（`touch_was_pressed` 旗標），只在按下的前緣觸發一次：

```mermaid
sequenceDiagram
    participant ML as 主迴圈
    participant Touch as touch_read()
    participant HitTest as touch_hint_hit_test()
    participant GFX as gfx / buzzer
    participant Dispatch as dispatch_button()

    ML->>Touch: 輪詢（非阻塞）
    Touch-->>ML: pressed=true, x, y（新的按下邊緣）
    ML->>HitTest: 命中測試 (x, y)
    HitTest-->>ML: vbtn (BTN_1/2/3)
    ML->>GFX: draw_button_hint_pressed(vbtn)  [紫色]
    ML->>GFX: buzzer_beep_short()  [無操作：引腳 NC]
    ML->>ML: vTaskDelay 80 ms
    ML->>GFX: draw_button_hints()  [恢復正常顏色]
    ML->>Dispatch: dispatch_button(vbtn)
```

`dispatch_button()` is the single unified handler for both physical and virtual inputs:

| Button | Action |
|--------|--------|
| `BTN_1` | `menu_move(-1)` — scroll up |
| `BTN_2` | `menu_move(+1)` — scroll down |
| `BTN_3` | `execute_selected_action()` — confirm |

The encoder is also polled each loop iteration: CW rotation → `menu_move(-1)`, CCW → `menu_move(+1)`. On this board the encoder is NC so `encoder_read()` always returns 0.

### 4.5 韌體燒錄動作

`action_sd_update(target_label)` flashes `esp3dfw.bin` from the SD card to the named OTA partition using the standard ESP-IDF OTA API:

```mermaid
flowchart TD
    A["action_sd_update(label)"] --> B["esp_partition_find_first → target_part"]
    B --> C{找到嗎？}
    C -- 否 --> ERR1["show_status：找不到分割區！"]
    C -- 是 --> D["sdcard_mount()"]
    D --> E{成功嗎？}
    E -- 否 --> ERR2["show_status：沒有 SD 卡！"]
    E -- 是 --> F["fopen(FW_FILENAME = /sdcard/esp3dfw.bin)"]
    F --> G{檔案存在嗎？}
    G -- 否 --> ERR3["show_status：SD 卡上沒有 esp3dfw.bin！"]
    G -- 是 --> H["fseek SEEK_END → fw_size，驗證大小"]
    H --> I{0 < size ≤ part.size？}
    I -- 否 --> ERR4["show_status：韌體大小無效！"]
    I -- 是 --> J["draw_flashing_screen()<br/>s_flash_title = '正在刷寫韌體...'"]
    J --> K["esp_ota_begin(update_part, fw_size, &handle)"]
    K --> L{成功嗎？}
    L -- 否 --> ERR5["show_status：OTA 起始失敗！"]
    L -- 是 --> M["讀取＋寫入迴圈（buf[1024] 於堆疊上）<br/>每當 % 變化時呼叫 draw_progress()"]
    M --> N{所有資料塊都成功嗎？}
    N -- 錯誤 --> FAIL["ok=false, break"]
    N -- 完成 --> O["esp_ota_end(handle)"]
    O --> P["esp_ota_set_boot_partition(update_part)"]
    P --> Q["rename esp3dfw.bin → esp3dfw.ok"]
    Q --> R["sdcard_unmount()"]
    R --> S["draw_result(true, '成功！正在重新啟動...')"]
    S --> T["vTaskDelay 2 s → esp_restart()"]
    FAIL --> U["esp_ota_abort(handle)<br/>rename → esp3dfw.bad<br/>sdcard_unmount()<br/>vTaskDelay 3 s<br/>probe_sd_files() + draw_menu()"]
```

### 4.6 資源燒錄動作

`action_sd_update_res()` 會將 SD 卡上的 `ui_resources.bin` 寫入 `ui_resources` 資料分割區。它使用 `esp_partition_erase_range` + `esp_partition_write`（直接的分割區 API）—— 而非 OTA API —— 因為 `ui_resources` 是原始資料分割區，並非 OTA 應用程式槽位。

燒錄前會讀取並記錄由 `generate_resources.py` 所產生的 16 位元組建置標頭（`"ESP3"` + 12 字元的變體字串）。這可及早偵測出變體不匹配的問題（錯誤的韌體類型或傳輸方式）。燒錄仍會繼續進行 —— 預期操作者會事先驗證該二進位檔。

燒錄後，檔案會被重新命名為 `ui_resources.ok`（成功）或 `ui_resources.bad`（失敗），與韌體燒錄的慣例一致。

### 4.7 快照子系統（選用）

若在編譯時定義了 `ENABLE_SNAPSHOT`，則按下 `GPIO0`（ESP32-S3 的 BOOT 按鈕，開發模組上實體Always存在）會觸發將整個螢幕畫面擷取到 SD 卡。

```mermaid
flowchart TD
    A["snapshot_check()"] --> B{GPIO0 為低電位？}
    B -- 否 --> SKIP["立即返回（非阻塞）"]
    B -- 是 --> C["vTaskDelay 50 ms 去抖動"]
    C --> D{仍為低電位？}
    D -- 否 --> SKIP
    D -- 是 --> E["snapshot_take()"]
    E --> F["sdcard_mount()"]
    F --> G["snap_find_next_number()<br/>（在 SD 上掃描 snap000..snap999.raw）"]
    G --> H["gfx_snapshot_begin(snapNNN.raw)"]
    H --> I{s_snap_in_flash?}
    I -- 是 --> J["draw_flashing_screen() + draw_progress(s_flash_last_percent)"]
    I -- 否 --> K["draw_menu() + show_status()（若為使用中）"]
    J --> L["gfx_snapshot_end()"]
    K --> L
    L --> M["s_snapshot_count++"]
    M --> N["等待 GPIO0 放開 + 50 ms 去抖動"]
```

`snapshot_check()` is called:
- Once per main loop iteration (menu state)
- Once at the start of each flash action (before progress loop)
- Once per changed progress percent inside the flash loop (`s_snap_in_flash = true`)
- Once after `draw_result()` (final state)

The raw file format is identical across all boards that support this feature:

```
偏移    大小    內容
0x0000    4       SCREEN_WIDTH  (uint32_t，小端序)
0x0004    4       SCREEN_HEIGHT (uint32_t，小端序)
0x0008    W×H×2  RGB565 像素，row-major，原生位元組序
```

For this board: `8 + 800 × 480 × 2 = 768 008` bytes per snapshot.

> Convert `.raw` files to PNG using `tools/images_converter/raw2png.py`. The companion `snap2png.py` tool used by sibling boards (`esp32s3_8048s070c`, `pibot_pendant_v1_0`) is not currently shipped in this board's `Factory/tools/` directory, but accepts the same file format.

---

## 5. 圖形層（`gfx.c`）

The GFX layer is a lightweight, stateless drawing API that operates on a single `uint16_t line_buf[SCREEN_WIDTH]` static buffer (1600 bytes at 800 px width). All drawing is done line-by-line to minimise stack and heap usage on the memory-constrained ESP32-S3. There is no in-memory framebuffer.

```mermaid
graph LR
    caller["main.c<br/>draw_* 函式"]
    gfx_api["gfx.c API<br/>gfx_clear, gfx_hline, gfx_vline,<br/>gfx_rect, gfx_fill_rect,<br/>gfx_draw_char, gfx_draw_string"]
    gfx_flush_int["gfx_flush()  內部封裝"]
    st7262_flush["st7262_flush()<br/>(RGB 並列 → 面板)"]
    snap_write["snap_write()<br/>(SD 卡像素寫入器)"]

    caller --> gfx_api
    gfx_api --> gfx_flush_int
    gfx_flush_int --> st7262_flush
    gfx_flush_int -.->|"僅 ENABLE_SNAPSHOT<br/>(s_snap_file != NULL)"| snap_write
```

所有像素資料在傳輸前都會經過位元組交換（RGB 並行介面期望的是大端序 RGB565）。`snap_write()` 在寫入 SD 卡的快照檔案時，會將位元組交換回原生 RGB565，並每一列 seeks 至正確的檔案偏移位置。

**GFX API 摘要：**

| 函式 | 說明 |
|----------|-------------|
| `gfx_init()` | 無操作（保留的 hook —— 快照為按需執行） |
| `gfx_clear(color)` | 以單一顏色逐列填滿整個螢幕 |
| `gfx_hline(x, y, w, color)` | 水平線，裁剪至螢幕邊界 |
| `gfx_vline(x, y, h, color)` | 垂直線（每列繪製單一像素） |
| `gfx_rect(x, y, w, h, color)` | 外框矩形（四次 h/vline 呼叫） |
| `gfx_fill_rect(x, y, w, h, color)` | 實心矩形，每列一條線 |
| `gfx_draw_char(x, y, c, fg, bg)` | 取自 `font12x24` 的 12×24 點陣字形 |
| `gfx_draw_string(x, y, str, fg, bg)` | 透過重複呼叫 `gfx_draw_char` 繪製字串；到螢幕邊緣即停止 |
| `gfx_snapshot_begin(filepath)` | 開啟 `.raw` 檔案，寫入 8 位元組標頭，並先以黑色填滿 |
| `gfx_snapshot_end()` | 將快照檔案重新整理並關閉 |
| `gfx_snapshot_is_capturing()` | 擷取進行中時回傳 `true` |

選單系統所繪製的輔助圖示（圓形外框、上／下箭頭、核取記號）全部都由 `gfx_hline` 呼叫所組成，並針對 800×480 畫布上的 30 px 圓形半徑進行縮放。

---

## 6. 週邊驅動程式

### 6.1 觸控 —— GT911（I2C）

`touch.c` 是对共用元件 `hardware/common/drivers/touch_gt911` 的薄封裝 —— 與主韌體 BSP 所使用的驅動程式相同。此處並未重新實作；共用驅動程式會處理 I2C 通訊，並在內部套用來自 `hw_config.h` 的 `swap_xy` / `invert_x` / `invert_y` 旗標。

```c
typedef struct {
    bool    pressed;
    int16_t x;      /* display pixel column, 0..SCREEN_WIDTH-1 */
    int16_t y;      /* display pixel row, 0..SCREEN_HEIGHT-1   */
} touch_point_t;
```

**在此電路板上，座標重新換算是明確且必要的。** GT911 自行回報的 `x_max` / `y_max` 值與實體 800×480 面板解析度不符（在實際硬體上量測約為 468×253）。`touch_read()` 會套用：

```c
pt.x = (int)data.x * SCREEN_WIDTH  / touch_gt911_get_x_max();
pt.y = (int)data.y * SCREEN_HEIGHT / touch_gt911_get_y_max();
```

這會將 GT911 的原始座標對應到完整的 800×480 邏輯畫布。BSP（`board_init.c`）在其 `touch_read_cb` 中套用相同的重新換算。在使用相同 GT911 驅動程式且硬體設定正確的兄弟電路板上（例如 `esp32s3_4827s043c`），則不需要此步驟。

`touch_init()` 會附帶地啟動 I2C 匯流排（以 `TOUCH_I2C_PORT_IDX`、`TOUCH_I2C_SDA_PIN=8`、`TOUCH_I2C_SCL_PIN=9`、`TOUCH_I2C_FREQ_HZ=400000` 呼叫 `bus_i2c_init()`）。CH422G IO 擴展器使用同一條 I2C 匯流排，因此 `io_ch422g_configure()` 必須在 `touch_init()` **之後**呼叫。

### 6.2 SD 卡（SPI）

`sdcard.c` 透過 `esp_vfs_fat_sdspi_mount()`，使用 `SPI2_HOST` 將 SD 卡掛載於 `/sdcard`。

**在此電路板上，SD_CS 並非原始的 GPIO。** `hw_config.h` 定義 `SD_CS = GPIO_NUM_NC` —— SPI 主機不會驅動 CS 引腳。相對地，CH422G IO 擴展器透過 EXIO3 永久將 SD 卡的 CS 設為低電位（由 `app_main` 中的 `io_ch422g_configure()` 初始化一次）。由於此 SPI 匯流排上沒有其他裝置，因此不需要在每筆交易時切換 CS。

`sdcard_unmount()` 之後**永遠不會釋放** SPI 匯流排，以避免干擾同一個 ESP32-S3 子系統上顯示器的並行 RGB 匯流排。`spi_bus_inited` 旗標則用於防範首次初始化。

SD 卡根目錄預期的檔案：

| 檔案名稱 | 用途 | 燒錄後重新命名 |
|----------|------|-------------------|
| `esp3dfw.bin` | 主韌體二進位檔 | → `esp3dfw.ok`（成功）/ `esp3dfw.bad`（失敗） |
| `ui_resources.bin` | UI 資源分割區映像 | → `ui_resources.ok` / `ui_resources.bad` |

### 6.3 按鈕

`buttons.c` 實作了帶 50 ms 去抖動的 GPIO 輪詢。在此電路板上，三個按鈕引腳（`BUTTON_1_PIN`、`BUTTON_2_PIN`、`BUTTON_3_PIN`）皆為 `GPIO_NUM_NC`。`buttons_init()` 透過內部的 `pin_bit()` 輔助函式（對無效引腳會透過 `GPIO_IS_VALID_GPIO()` 回傳 0）計算出為零的 `pin_mask`，並完全跳過 `gpio_config()`。`button_wait_press(timeout_ms)` 在逾時時一律回傳 `BTN_NONE`。

### 6.4 蜂鳴器

`buzzer.c` 以位元翻轉（bit-bang）方式產生 2700 Hz 方波，持續 40 ms，透過 `buzzer_beep_short()` 發出短促的喀聲。在此開發板上 `BUZZER_PIN == GPIO_NUM_NC`；`buzzer_init()` 與 `buzzer_beep_short()` 都会在 `GPIO_IS_VALID_GPIO()` 保護判斷之後立即返回。`main.c` 中的呼叫點（觸控按壓回饋）**沒有**加上條件判斷——無論開發板是否具備此能力，這些呼叫都保持正確。

### 6.5 旋轉編碼器

`encoder.c` 使用 ESP32-S3 的 PCNT 週邊進行正交解碼（每格 4 個脈衝、1000 ns 突波濾波器）。`encoder_init()` 會針對 `ENCODER_A_PIN` 與 `ENCODER_B_PIN` 檢查 `GPIO_IS_VALID_GPIO()`——兩者皆為 `GPIO_NUM_NC`——並立即返回 `ESP_OK`，完全不碰觸 PCNT。當 `s_initialized == false` 時，`encoder_read()` 回傳 `0`。主迴圈每約 100 ms 輪詢一次（由 `button_wait_press(100)` 控制），但在此開發板上收不到任何事件。

### 6.6 日誌開關（`factory_log.h`）

工廠測試程式使用一個編譯時日誌開關，與主 sdkconfig 的日誌等級無關：

```c
#if FACTORY_LOG_LEVEL
#define FACTORY_LOGD(tag, fmt, ...) ESP_LOGI(tag, fmt, ##__VA_ARGS__)
#else
#define FACTORY_LOGD(tag, fmt, ...) do {} while (0)
#endif
```

`FACTORY_LOG_LEVEL` 由 `Factory/CMakeLists.txt` 中的 `ENABLE_FACTORY_DEBUG_LOG` 設定。警告（`ESP_LOGW`）與錯誤（`ESP_LOGE`）一律為啟用狀態。

`factory_log_silence_sd_stack()`——`app_main()` 中的第一個呼叫——會透過 `esp_log_level_set()` 抑制來自 `sdmmc`、`vfs_fat_sdmmc`、`sdspi`、`fatfs` 及相關 ESP-IDF tag 的執行期日誌。開機早期的 IDF 訊息（在 `app_main()` 之前發出）則是另外透過 `cmake/targets.cmake` 在 `ENABLE_FACTORY_DEBUG_LOG` 為 OFF 時套用的 production `sdkconfig` overlay 來屏蔽。

---

## 7. CH422G IO 擴展器整合

CH422G 是一顆 I2C IO 擴展器，在此開發板上負責提供 SD 卡的晶片選取與螢幕背光控制。工廠測試程式在 `app_main()` 中初始化它一次，時間點就在 `touch_init()` 建立好 I2C 匯流排之後：

```c
io_ch422g_config_t ch422g_cfg = {
    .i2c_port      = TOUCH_I2C_PORT_IDX,
    .i2c_clk_speed = TOUCH_I2C_FREQ_HZ,
    .initial_output = CH422G_INITIAL_OUTPUT,  /* = 0x2E & ~(1 << 3) */
};
io_ch422g_configure(&ch422g_cfg);
```

`initial_output` 的值 `0x2E & ~(1 << 3)` 與主韌體 `board_init.c` 所使用的值相同。**這兩個值必須保持完全一致**——若在工廠測試程式中使用不同的值，可能在工廠測試程式重新開機後，讓 CH422G 停留在主韌體未預期的狀態，進而破壞 SD 卡的存取。

`CH422G_INITIAL_OUTPUT` 位元對應（EXIO3 = SD_CS）：

| 位元 | EXIO | 角色 | 值 |
|-----|------|------|-------|
| 3 | EXIO3 | SD 卡 CS（低電位有效） | **0**（有效＝選取 CS） |
| 其他 | — | 原廠預設值／其他週邊 | 來自 `0x2E` |

在工廠測試程式的整個生命週期內，SD 卡 CS 都保持為有效狀態——由於同一條匯流排上沒有其他 SPI 裝置，因此不需要在每次交易時切換。

CH422G 驅動程式 API（`io_ch422g_configure`、`io_ch422g_write_output_pins`）請參見 [io_expanders.md](io_expanders.md)。

---

## 8. 建置系統（`build_scripts/`）

建置腳本負責協調此開發板各種韌體變體的所有 ESP-IDF 建置。它們是包裝 `idf.py` 的 Python 程式，會注入各變體專屬的 CMake 參數。

```mermaid
flowchart TD
    build_one["build_one.py main()"] --> parse["解析 argv<br/>（變體名稱、--clean、--check）"]
    parse --> lookup["在<br/>VARIANTS | FACTORY_VARIANTS 字典中<br/>查詢名稱（variants.py）"]
    lookup --> dispatch{--check 旗標？}
    dispatch -- 是 --> check_variant["check_variant(config)<br/>run_cmake_check()"]
    dispatch -- 否 --> build_variant["build_variant(config)<br/>（common.py）"]

    build_variant --> clean{--clean 旗標？}
    clean -- 是 --> clean_dirs["clean_build_dir() + installer_dir"]
    clean -- 否 --> gen_res["generate_resources()<br/>（ui_resources 分割區二進位檔）"]
    gen_res --> cmake_build["run_cmake_build()  (idf.py build)"]
    cmake_build --> size["_show_size_report()"]
    size --> artifacts["copy_factory_artifacts()<br/>_copy_ui_resources_bin()<br/>_package_user_resources_kit()"]
    artifacts --> flash_map["generate_flash_map()"]
```

`make_variant_args()` in `variants.py` constructs the list of CMake `-D` flags from `DEFAULT_OFF_CMAKE_ARGS` (all features disabled by default) plus any variant-specific feature flags — such as `ENABLE_SNAPSHOT`, `ENABLE_FACTORY_DEBUG_LOG`, or transport selection flags.

Key CMake flags for the factory variant:

| Flag | Value | Effect |
|------|-------|--------|
| `ENABLE_CUSTOM_BOOT_LOADER` | OFF | No bootloader hook — board has no physical button |
| `ENABLE_FACTORY_DEBUG_LOG` | OFF (default) | Enables `FACTORY_LOGD` when ON |
| `ENABLE_SNAPSHOT` | OFF (default) | Enables GPIO0 snapshot trigger when ON |
| `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED` | y (sdkconfig) | Required for OTA backup restore |

---

## 9. Flash 對應表與 OTA 配置

The factory app and the main firmware share a common flash map. Critical addresses:

| Region | Offset | Notes |
|--------|--------|-------|
| Bootloader | `0x0000` | Standard IDF bootloader — no custom hook |
| OTA data backup | `0xB000` | Written by main firmware before switching to factory |
| Partition table | `0xC000` | Standard IDF partition table |
| NVS | `0xD000` | First partition |
| OTA data (`otadata`) | `0x10000` | Two 4 KB sectors (entries at `+0x0000` and `+0x1000`) |
| `factory` partition | per table | This recovery app |
| `app0` partition | per table | Primary main firmware OTA slot |
| `app1` partition | per table | Secondary slot (if present) |
| `ui_resources` | per table | Raw data partition for UI images, fonts, and themes |

The OTA backup sector at `0xB000` satisfies all constraints:
- After bootloader end
- Before the partition table (`0xC000`)
- Does not overlap any partition (NVS starts at `0xD000`)
- 4 KB-aligned

> **Porting note:** If the bootloader size changes (e.g. when enabling a custom bootloader on a derived board), `OTADATA_BACKUP_OFFSET` must be recalculated and the new value applied **identically** in both `Factory/main/main.c` (factory app) and `esp444.cpp` (main firmware).

---

## 10. 資料流程圖

### 整體復原進出流程

```mermaid
flowchart TD
    MFW["主韌體<br/>（從 app0 或 app1 執行）"]
    ESP444["使用者傳送 ESP444 FACTORY 指令"]
    Backup["主韌體：備份 otadata → 0xB000"]
    Switch["esp_ota_set_boot_partition(factory)"]
    Reboot1["esp_restart()"]
    Factory["出廠 App 啟動（此模組）"]
    RestoreOTA["restore_otadata_from_backup()"]
    Menu["顯示救援選單"]

    UserBoot["使用者選擇：啟動 appX"]
    UserFlash["使用者選擇：SD → appX"]
    UserRes["使用者選擇：SD → 資源"]

    SetBoot["esp_ota_set_boot_partition(appX)<br/>esp_restart()"]
    WriteOTA["esp_ota_begin/write/end<br/>+ set_boot_partition(appX)<br/>esp_restart()"]
    WriteRes["esp_partition_erase + write<br/>（ui_resources 分割區）<br/>esp_restart()"]

    MFW --> ESP444 --> Backup --> Switch --> Reboot1 --> Factory
    Factory --> RestoreOTA --> Menu
    Menu --> UserBoot --> SetBoot
    Menu --> UserFlash --> WriteOTA
    Menu --> UserRes --> WriteRes
```

### SD 韌體更新資料流

```mermaid
flowchart LR
    SD["SD 卡<br/>（SPI2_HOST，CS 經 CH422G）"] -->|"以 fread 讀取 1 KB 區塊<br/>buf[1024] 位於堆疊上"| Buf["uint8_t buf[1024]"]
    Buf -->|"esp_ota_write()"| Flash["NOR Flash<br/>app0 / app1 分割區"]
    Flash -->|"esp_ota_end() +<br/>esp_ota_set_boot_partition()"| OTA["otadata 已更新"]
    OTA -->|"esp_restart()"| Boot["下次開機：更新後的韌體"]
```

### I2C 匯流排共用

```mermaid
flowchart LR
    I2C["I2C 匯流排 0<br/>SDA=GPIO8、SCL=GPIO9<br/>400 kHz"]
    GT911["GT911 觸控<br/>0x5D 或 0x14"]
    CH422G_HW["CH422G IO 擴充器<br/>(SD_CS + 背光)"]

    I2C --> GT911
    I2C --> CH422G_HW
```

兩個裝置共用 I2C Bus 0。工廠測試程式只初始化匯流排一次（`touch_init()` → `bus_i2c_init()`），接著依序設定兩個裝置。在工廠測試程式運作期間，這條匯流排都不會被关闭。

---

## 11. 相關模組

| 模組 | 關係 |
|--------|-------------|
| [esp32s3_8048_touch_lcd_7_bsp.md](esp32s3_8048_touch_lcd_7_bsp.md) | 主韌體在此開發板上使用的 BSP——相同的 ST7262、GT911 與 CH422G 硬體；主韌體的 VSYNC 同步與 FS 像素時脈補丁請見 §8–9，工廠測試程式並不需要 |
| [esp32s3_8048_touch_lcd_7.md](esp32s3_8048_touch_lcd_7.md) | 所屬開發板模組總覽 |
| [esp32s3_8048s043c.md](esp32s3_8048s043c.md) | 最接近的姊妹板——相同的 800×480 RGB 面板、相同的 CH422G SD_CS 配置；工廠測試程式的結構幾乎相同 |
| [esp32s3_4827s043c_factory.md](esp32s3_4827s043c_factory.md) | 姊妹工廠測試程式——相同的選單／動作結構；480×272 RGB 面板，無 GT911 縮放、無 CH422G |
| [pibot_pendant_v1_0_factory_app.md](pibot_pendant_v1_0_factory_app.md) | 本模組取材的參考實作；多了 ILI9341 SPI 螢幕與自訂 bootloader hook |
| [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md) | 自訂 bootloader hook（長按按鍵進入工廠模式）——此開發板未使用 |
| [factory_app.md](factory_app.md) | 跨開發板的工廠測試程式總覽與共用模式 |
| [factory_update_actions_otadata.md](factory_update_actions_otadata.md) | OTA 備份／還原機制設計 |
| [factory_update_actions_sd_flash.md](factory_update_actions_sd_flash.md) | 各開發板共用的 SD 燒錄動作設計 |
| [factory_graphics.md](factory_graphics.md) | GFX 函式庫與快照擷取設計 |
| [factory_touch.md](factory_touch.md) | 觸控驅動包裝模式與 GT911 的細節 |
| [factory_logging.md](factory_logging.md) | `factory_log.h` 日誌開關設計 |
| [io_expanders.md](io_expanders.md) | CH422G 與 TCA9554 IO 擴展器驅動程式參考 |
| [touch_controllers.md](touch_controllers.md) | GT911 及其他觸控控制器硬體驅動程式 |
| [display_rgb_drivers.md](display_rgb_drivers.md) | 共用的 RGB 並列螢幕驅動程式架構 |
