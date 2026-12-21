---
title: "esp32s3_8048s070c_factory_app_main"
---

# esp32s3_8048s070c_factory_app_main

## 總覽

`esp32s3_8048s070c_factory_app_main` 模組是 ESP32-S3 8048S070C 主板的**救援應用程式進入點**。它從專屬的 `factory` OTA 分割區執行，並提供一個可透過觸控操作的選單，讓操作人員可以：

- 啟動特定的 OTA 應用程式分割區（`app0` 或 `app1`）
- 從 SD 卡刷入新的主韌體（`esp3dfw.bin`）
- 從 SD 卡刷入新的 UI 資源資料（`ui_resources.bin`）
- （選填，僅供除錯）透過 GPIO0 將原始 RGB565 螢幕快照擷取到 SD 卡

本模組是 [`pibot_pendant_v1_0_factory_app_main`](pibot_pendant_v1_0_factory_app_main.md) 的直接對應版本——兩者共用相同的選單架構、OTA 還原機制與動作集合，但本模組針對的是**僅有觸控的主板**：8048S070C **沒有任何實體按鈕，也沒有自訂 bootloader 掛載點**。所有導覽都透過繪製在顯示器底部的三個虛擬按鈕處理，並由 GT911 電容式觸控螢幕輕觸操作。rotary encoder 與實體按鈕在架構上獲得支援，但在出貨的主板上並未焊接（`GPIO_NUM_NC`）；其程式碼路徑設有防護判斷，在執行期會成為無操作（no-op）。

---

## 主板硬體背景

| 屬性 | 值 |
|---|---|
| MCU | ESP32-S3 |
| 顯示器 | 800 × 480，RGB 並行（EK9716 控制器） |
| 實體玻璃方向 | 橫向 |
| 吊掛外殼安裝方式 | 旋轉 90° |
| 邏輯畫布 | 寬 480 × 高 272（直向） |
| 觸控控制器 | GT911 電容式，I2C |
| 實體按鈕 | 無 — `BUTTON_n_PIN = GPIO_NUM_NC` |
| Encoder | 無 — `ENCODER_A/B_PIN = GPIO_NUM_NC` |
| 蜂鳴器 | 無 — `BUZZER_PIN = GPIO_NUM_NC` |
| SD 卡 | SPI（FATFS，掛載於 `/sdcard`） |
| 快照觸發 | GPIO0（BOOT 按鈕）— 僅在定義了 `ENABLE_SNAPSHOT` 時 |

由於此主板沒有實體 boot 按鈕，因此 factory app **沒有自訂 bootloader**。進入 factory 分割區完全是透過主韌體所發出的 `[ESP444]FACTORY` 軟體命令來達成（請參見 `esp444.cpp`）。

---

## 架構

### 模組結構

```
boards/esp32s3_8048s070c/Factory/main/
├── main.c              ← This module: app entry, menu, OTA actions
├── factory_log.h       ← Compile-time log gate (FACTORY_LOGD macro)
├── gfx.c / gfx.h       ← Pixel drawing layer, snapshot capture
├── buttons.c           ← GPIO button polling (no-op on this board)
├── encoder.c           ← PCNT quadrature decoder (no-op on this board)
├── touch.c / touch.h   ← GT911 I2C capacitive touch driver
├── buzzer.c            ← GPIO square-wave buzzer (no-op on this board)
└── sdcard.c            ← SPI FATFS SD mount / unmount
```

### 在模組樹中的位置

```
esp32s3_8048s070c_factory_app
├── esp32s3_8048s070c_factory_app_main      ← THIS MODULE
├── esp32s3_8048s070c_factory_app_display   (gfx.c)
├── esp32s3_8048s070c_factory_app_input     (buttons, encoder, touch, buzzer)
├── esp32s3_8048s070c_factory_app_storage   (sdcard.c)
└── esp32s3_8048s070c_factory_app_tools     (flash scripts)
```

BSP（`esp32s3_8048s070c_bsp`）**未被**出廠應用程式使用。出廠應用程式透過自身的輕量驅動程式直接控制硬體，而非使用主韌體所採用的 LVGL 整合式 BSP 層。

---

## 元件架構

```mermaid
graph TD
    subgraph Factory["工廠應用程式 - esp32s3_8048s070c"]
        MAIN["main.c\n─────────────\napp_main()\nrestore_otadata_from_backup()\nboot_partition()\n選單狀態機\nOTA 燒錄動作\n快照協調器"]

        GFX["gfx.c\n─────────────\ngfx_init / gfx_clear\ngfx_draw_string / gfx_hline\ngfx_fill_rect / gfx_rect\ngfx_flush\ngfx_snapshot_begin/end"]

        TOUCH["touch.c\n─────────────\ntouch_init() - GT911 I2C\ntouch_read() → touch_point_t"]

        BTN["buttons.c\n─────────────\nbuttons_init()\nbutton_wait_press()\n[無操作：GPIO_NUM_NC]"]

        ENC["encoder.c\n─────────────\nencoder_init()\nencoder_read()\n[無操作：GPIO_NUM_NC]"]

        BUZ["buzzer.c\n─────────────\nbuzzer_init()\nbuzzer_beep_short()\n[無操作：GPIO_NUM_NC]"]

        SD["sdcard.c\n─────────────\nsdcard_mount()\nsdcard_unmount()"]

        LOG["factory_log.h\n─────────────\nFACTORY_LOGD 巨集\nfactory_log_silence_sd_stack()"]
    end

    subgraph HW["硬體 / ESP-IDF"]
        FLASH["esp_ota_ops\nesp_flash\nesp_partition"]
        GT911["GT911 觸控\nI2C"]
        EK9716_HW["EK9716 驅動程式\nRGB 並行"]
        SDSPI["SPI FATFS\n/sdcard"]
        GPIO0["GPIO0\n快照觸發"]
    end

    MAIN --> GFX
    MAIN --> TOUCH
    MAIN --> BTN
    MAIN --> ENC
    MAIN --> BUZ
    MAIN --> SD
    MAIN --> LOG
    MAIN --> FLASH

    GFX --> EK9716_HW
    TOUCH --> GT911
    SD --> SDSPI
```

---

## 關鍵資料結構

### `menu_item_t`

描述救援選單中的單一項目。

```c
typedef struct {
    const char *label;       // Display string
    menu_action_t action;    // Enum identifying the action to execute
    uint16_t color;          // RGB565 foreground color when not selected
} menu_item_t;
```

**選單動作（`menu_action_t`）：**

| 列舉值 | 效果 |
|---|---|
| `MENU_ACTION_BOOT_APP0` | 將啟動分割區設為 `app0` 並重新啟動 |
| `MENU_ACTION_BOOT_APP1` | 將啟動分割區設為 `app1` 並重新啟動 |
| `MENU_ACTION_SD_UPDATE_APP0` | 將 SD 卡中的 `esp3dfw.bin` 燒錄至 `app0` |
| `MENU_ACTION_SD_UPDATE_APP1` | 將 SD 卡中的 `esp3dfw.bin` 燒錄至 `app1` |
| `MENU_ACTION_SD_UPDATE_RES` | 將 SD 卡中的 `ui_resources.bin` 燒錄至 `ui_resources` 分割區 |

### `touch_point_t`

由 `touch_read()` 在使用者將 GT911 的原始座標縮放為邏輯螢幕座標後所傳回。

```c
typedef struct {
    bool    pressed;   // True when a touch contact exists
    int16_t x;         // Scaled X in [0, SCREEN_WIDTH)
    int16_t y;         // Scaled Y in [0, SCREEN_HEIGHT)
} touch_point_t;
```

---

## 燒錄位址對應表（OTA 還原）

主韌體（透過 `esp444.cpp`）會在切換開機分割區至 factory 之前，先將 OTA 資料磁區的備份寫入保留區域。開機時，此模組會讀取該備份並還原原本的 OTA 設定，之後再抹除備份磁區，以免重複執行。

```
Flash address map (relevant region)
────────────────────────────────────────
0x00000  Bootloader
   ...
0x0B000  OTADATA_BACKUP_OFFSET   ← 4 KB backup sector (written by main firmware)
           [entry1 — 32 bytes]
           [entry2 — 32 bytes]
           [zeros until...]
   0x40:  BACKUP_MAGIC (0xAA55AA55)
0x0C000  Partition table
0x0D000  NVS partition
   ...
0x10000  OTADATA_OFFSET          ← Live OTA data (2 × 4 KB sectors)
0x11000
   ...
[app partitions]
```

> **移植注意事項：** `OTADATA_BACKUP_OFFSET`（0xB000）必須位於 bootloader 結束之後、分割區表格（0xC000）之前，且必須為 4 KB 對齊。移植到其他開發板時，請重新計算此值，並在 `factory/main/main.c` 與主韌體的 `esp444.cpp` 中保持一致。

> **建置需求：** 出廠版 `sdkconfig` 中必須設定 `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`，因為備份偏移量低於第一個分割區的邊界。這是刻意設計的——出廠應用程式是具特權的救援工具，會直接管理 flash。

---

## 啟動順序

```mermaid
sequenceDiagram
    participant POR as 開機／重置
    participant BL as 開機載入程式
    participant FM as 主韌體（app0/app1）
    participant FA as 出廠應用程式（app_main）
    participant Flash as SPI Flash

    POR->>BL: 開機
    BL->>BL: 讀取 otadata，選擇作用中的分割區
    BL->>FM: 啟動主韌體

    note over FM: [ESP444]已收到 FACTORY 指令
    FM->>Flash: 將 otadata 備份寫入 0xB000
    FM->>Flash: esp_ota_set_boot_partition("factory")
    FM->>FM: esp_restart()

    BL->>FA: 啟動出廠應用程式

    FA->>Flash: restore_otadata_from_backup()
    note over FA: 讀取 0xB040 的魔術值，<br/>將項目還原至 0x10000，<br/>抹除備份磁區

    FA->>FA: factory_log_silence_sd_stack()
    FA->>FA: ek9716_init() + gfx_init()
    FA->>FA: buttons_init() [無動作]
    FA->>FA: encoder_init() [無動作]
    FA->>FA: touch_init() [GT911 透過 I2C]
    FA->>FA: buzzer_init() [無動作]
    FA->>FA: 偵測 app1 分割區是否存在
    FA->>FA: probe_sd_files()
    FA->>FA: draw_menu()
    FA->>FA: 進入主輸入迴圈
```

---

## 主迴圈 — 輸入派送

三種輸入來源（實體按鍵、編碼器與觸控）都透過單一的 `dispatch_button()` 函式統一處理。由於此電路板上未焊接實體按鍵與編碼器，觸控路徑是**執行時期唯一生效的輸入機制**。

```mermaid
flowchart TD
    LOOP([主迴圈 Tick])

    LOOP --> SNAP{{"ifdef ENABLE_SNAPSHOT\nsnapshot_check()"}}
    SNAP --> ENC_READ["encoder_read()\n回傳 0 - 無編碼器"]
    ENC_READ --> ENC_ACT{enc != 0?}
    ENC_ACT -- "順時針：正向" --> UP["menu_move(-1)\n向上捲動"]
    ENC_ACT -- "逆時針：負向" --> DOWN["menu_move(+1)\n向下捲動"]
    ENC_ACT -- "0" --> BTN_WAIT["button_wait_press(100 ms)\n回傳 BTN_NONE"]
    UP --> BTN_WAIT
    DOWN --> BTN_WAIT
    BTN_WAIT --> DISPATCH1["dispatch_button(BTN_NONE)\n無動作"]
    DISPATCH1 --> TOUCH_READ["touch_read() - GT911 作用中"]
    TOUCH_READ --> TOUCH_PRESS{"已按下且\n先前未\n按下？"}
    TOUCH_PRESS -- 是 --> HIT["touch_hint_hit_test(x, y)"]
    HIT --> VBTN{vbtn != BTN_NONE?}
    VBTN -- 是 --> FEEDBACK["draw_button_hint_pressed(vbtn)\nbuzzer_beep_short() - 無動作\nvTaskDelay(80 ms)\ndraw_button_hints()"]
    FEEDBACK --> DISPATCH2["dispatch_button(vbtn)"]
    DISPATCH2 --> ACTION{按鈕}
    ACTION -- BTN_1 --> MU["menu_move(-1)"]
    ACTION -- BTN_2 --> MD["menu_move(+1)"]
    ACTION -- BTN_3 --> EXE["execute_selected_action()"]
    VBTN -- 否 --> LOOP
    TOUCH_PRESS -- 否 --> LOOP
    MU --> LOOP
    MD --> LOOP
    EXE --> LOOP
```

---

## 螢幕版面配置

邏輯畫布寬 480 px、高 272 px（在外殼內為直向）。所有 Y 座標常數皆相對於寬 320 px 的直向參考板（例如 `esp32_3248s035r`）以 ×0.85 的比例縮放。

```
┌─────────────────────────────────────────────────────────────────────────┐  y=0
│  ╔═══════════════════════════════════════════════════════════════════╗   │
│  ║         Recovery v1.2.3              (title, cyan)               ║   │  y=13
│  ║  ───────────────────────────────────────────────────────────     ║   │  y=40
│  ║  Active: app0                        (yellow)                    ║   │  y=45
│  ║  SD: FW RES             (gray label / green FW / cyan RES)       ║   │  y=68
│  ║  ───────────────────────────────────────────────────────────     ║   │  y=88
│  ║                                                                  ║   │
│  ║  ██████████████████  Boot app0  (selected — blue highlight box)  ║   │  y=94
│  ║                       SD → app0                (green)           ║   │  y=128
│  ║                       SD → resources           (cyan)            ║   │  y=162
│  ║                                                                  ║   │
│  ║  ───────────────────────────────────────────────────────────     ║   │
│  ║       Power off to cancel   (or transient status message)        ║   │  STATUS_Y
│  ║  ───────────────────────────────────────────────────────────     ║   │
│  ║                                                                  ║   │
│  ║    ◎ Up         ◎ Down       ✓ OK                               ║   │  BTN_HINT_CY
│  ╚═══════════════════════════════════════════════════════════════════╝   │  y=271
└─────────────────────────────────────────────────────────────────────────┘
```

### 虛擬按鈕列的幾何配置

螢幕底部繪製了三個圓形觸控目標。命中測試是在**圖示中心之間的中點**處分割螢幕，而非依螢幕寬度三等分，因為在此寬幅畫布上，圖示集中在螢幕中央附近。

| 虛擬按鈕 | 中心 X 常數 | 圖示 | 動作 |
|---|---|---|---|
| BTN_1（上） | `SCREEN_WIDTH/2 − 100` | ↑ 箭頭 | `menu_move(-1)` |
| BTN_2（下） | `SCREEN_WIDTH/2` | ↓ 箭頭 | `menu_move(+1)` |
| BTN_3（確認） | `SCREEN_WIDTH/2 + 100` | ✓ 勾號 | `execute_selected_action()` |

---

## 函式參考

### `app_main()`

ESP-IDF 應用程式進入點。負責協調完整的啟動流程，並無限迴圈執行主要的輸入迴圈。永不返回。

### `restore_otadata_from_backup()`

```c
static bool restore_otadata_from_backup(void);
```

在 `app_main()` 中最先被呼叫，位於任何硬體初始化之前。會讀取 `OTADATA_BACKUP_OFFSET + BACKUP_MAGIC_OFFSET` 處的 4 位元組 magic。若 magic 符合 `0xAA55AA55`：

1. 從備份扇區讀取兩個 32 位元組的 OTA data 項目。
2. 抹除實際的 OTA data 區域（`OTADATA_OFFSET` 處的兩個 4 KB 扇區）。
3. 回寫任何非空白的項目。
4. 抹除備份扇區，使下次重新開機時不會再次執行還原。

若找到備份並已據以處置，則回傳 `true`。

### `boot_partition(const char *label)`

找出指定的應用程式分割區，呼叫 `esp_ota_set_boot_partition()`，再呼叫 `esp_restart()`。若找不到該分割區或 OTA 呼叫失敗，則記錄錯誤並直接回傳，不會重新啟動。

### `probe_sd_files()`

掛載 SD 卡，偵測 `esp3dfw.bin` 與 `ui_resources.bin`，然後卸載。會設定模組層級的旗標 `sd_has_fw` 與 `sd_has_res`，供 `draw_sd_indicators()` 在選單標題列顯示 SD 內容提示。

### `touch_hint_hit_test(int x, int y)`

依觸控座標回傳對應的虛擬 `button_id_t`（`BTN_1` / `BTN_2` / `BTN_3` / `BTN_NONE`）。只有在 `y >= BTN_HINT_BASE_Y` 時才會觸發。行邊界以 `BTN_HINT_CX1`、`BTN_HINT_CX2`、`BTN_HINT_CX3` 之間的中點計算。

### `dispatch_button(button_id_t btn)`

所有輸入來源的統一處理常式。將 `BTN_1` 對應到 `menu_move(-1)`、`BTN_2` 對應到 `menu_move(+1)`、`BTN_3` 對應到 `execute_selected_action()`。忽略 `BTN_NONE`。

### `execute_selected_action()`

讀取 `menu_items[menu_selected].action`，並呼叫對應的動作函式（`action_boot_partition`、`action_sd_update` 或 `action_sd_update_res`）。

---

## SD 卡更新動作

### `action_sd_update(const char *target_label)`

使用 ESP-IDF OTA API（`esp_ota_begin` / `esp_ota_write` / `esp_ota_end`），將 `esp3dfw.bin` 從 SD 卡串流寫入指定的 OTA 應用程式分割區。以 1 KB 為單位讀取與寫入；每當百分比變化時即呼叫 `draw_progress()`。成功時：

- 將開機分割區設為已更新的目標。
- 將 `esp3dfw.bin` 重新命名為 `esp3dfw.ok`。
- 2 秒後重新啟動。

失敗時：
- 將 `esp3dfw.bin` 重新命名為 `esp3dfw.bad`。
- 3 秒後返回救援選單。
- 重新偵測 SD 檔案，以更新標題列的指示圖示。

### `action_sd_update_res()`

使用 `esp_partition_erase_range` + `esp_partition_write`，將 `ui_resources.bin` 從 SD 卡直接串流寫入 `ui_resources` 資料分割區。會讀取並記錄 16 位元組的建置標頭（`"ESP3"` + 12 字元的 variant 字串），以便在燒錄前偵測 variant 不符的情形。成功時：

- 將 `ui_resources.bin` 重新命名為 `ui_resources.ok`。
- 2 秒後重新啟動。

失敗時：
- 將 `ui_resources.bin` 重新命名為 `ui_resources.bad`。
- 返回救援選單。

---

## SD 檔案命名慣例

| 路徑 | 用途 |
|---|---|
| `/sdcard/esp3dfw.bin` | 要燒錄的主韌體映像檔 |
| `/sdcard/esp3dfw.ok` | 燒錄成功後由 `.bin` 重新命名而來 |
| `/sdcard/esp3dfw.bad` | 燒錄失敗後由 `.bin` 重新命名而來 |
| `/sdcard/ui_resources.bin` | UI 資源分割區映像檔 |
| `/sdcard/ui_resources.ok` | 燒錄成功後重新命名 |
| `/sdcard/ui_resources.bad` | 燒錄失敗後重新命名 |
| `/sdcard/snap%03d.raw` | 除錯快照（若有定義 `ENABLE_SNAPSHOT`） |

---

## SD 韌體燒錄 — 時序圖

```mermaid
sequenceDiagram
    participant User as 使用者（觸控）
    participant MAIN as main.c
    participant GFX as gfx.c
    participant SD as sdcard.c
    participant OTA as esp_ota_ops

    User->>MAIN: 在選取「SD to app0」的狀態下按下 OK（BTN_3）
    MAIN->>GFX: draw_flashing_screen()
    MAIN->>SD: sdcard_mount()
    SD-->>MAIN: ESP_OK
    MAIN->>SD: fopen("/sdcard/esp3dfw.bin", "rb")
    SD-->>MAIN: FILE*
    MAIN->>OTA: esp_ota_begin(app0_part, fw_size, &handle)
    OTA-->>MAIN: ESP_OK

    loop 每 1 KB 的區塊
        MAIN->>SD: fread(buf, 1, 1024, file)
        MAIN->>OTA: esp_ota_write(handle, buf, read_len)
        MAIN->>GFX: draw_progress(percent)
    end

    MAIN->>OTA: esp_ota_end(handle)
    MAIN->>OTA: esp_ota_set_boot_partition(app0_part)
    MAIN->>GFX: draw_result(true, "成功！正在重新啟動...")
    MAIN->>SD: 將 esp3dfw.bin 重新命名為 esp3dfw.ok
    MAIN->>SD: sdcard_unmount()
    MAIN->>MAIN: vTaskDelay(2000 ms) + esp_restart()
```

---

## Snapshot 子系統（選用 — `ENABLE_SNAPSHOT`）

以 `ENABLE_SNAPSHOT` 編譯時，按下 GPIO0（ESP32-S3 模組上的 BOOT 按鈕）會觸發將全螢幕畫面擷取到 SD 卡。

```mermaid
flowchart LR
    GPIO0["GPIO0 BOOT 按鈕\n被壓下"] --> SC["snapshot_check()\n50 ms 去抖動"]
    SC --> SN["snap_find_next_number()\n尋找下一個可用的\nsnap###.raw 於 SD 卡"]
    SN --> MT["sdcard_mount()"]
    MT --> BEG["gfx_snapshot_begin(path)\n開啟 .raw 檔案\n寫入標頭：寬＋高以 u32 LE 儲存\n以黑色預填整個畫面"]
    BEG --> RD["全螢幕重繪：\ndraw_menu() 或\ndraw_flashing_screen() + draw_progress()"]
    RD --> SW["重繪時每個 gfx 圖形基元\n都會呼叫 snap_write()－像素\n寫入 .raw 中正確的列 x 行偏移位置"]
    SW --> END["gfx_snapshot_end()\n關閉檔案、計數器加一"]
    END --> WAIT["等待 GPIO0 放開\n＋50 ms 去抖動"]
```

**Raw 檔案格式：** `[width: u32 LE][height: u32 LE][RGB565 pixels, row-major, native byte order]`

使用 `boards/esp32s3_8048s070c/Factory/tools/raw2png/snap2png.py` 將 `.raw` 檔案轉換為 PNG。

狀態變數 `s_snap_in_flash` 與 `s_flash_last_percent` 可確保快照即使在更新過程中被觸發，也能重新繪製正確的畫面（燒錄進行中或閒置選單）。

---

## 日誌系統

### `FACTORY_LOGD` 巨集（`factory_log.h`）

一個獨立於主要 `sdkconfig` 日誌等級的**編譯期日誌開關**：

```c
#if FACTORY_LOG_LEVEL          // Controlled by ENABLE_FACTORY_DEBUG_LOG in CMakeLists.txt
#define FACTORY_LOGD(tag, fmt, ...) ESP_LOGI(tag, fmt, ##__VA_ARGS__)
#else
#define FACTORY_LOGD(tag, fmt, ...) do {} while (0)
#endif
```

`ESP_LOGW` 與 `ESP_LOGE` 一律為啟用狀態,不受 `FACTORY_LOG_LEVEL` 影響。

### `factory_log_silence_sd_stack()`

在 `app_main()` 中作為第一條陳述式被呼叫。它在執行階段抑制 ESP-IDF SD/FATFS 內部日誌標籤的詳細輸出,避免 SD 堆疊的訊息雜音在除錯版本中掩蓋工廠應用程式邏輯:

```
sdmmc  vfs_fat_sdmmc  sdmmc_periph  sdmmc_req
sdmmc_common  fatfs  sdspi  sd_diskio
```

---

## 與同系列開發板模組的比較

此模組與同系列開發板上的工廠 app 主程式模組在架構上完全相同。與參考實作相比的主要差異如下：

| 功能 | pibot_pendant_v1_0 | esp32s3_8048s070c |
|---|---|---|
| 顯示驅動程式 | ILI9341（SPI） | EK9716（RGB 並行） |
| 觸控控制器 | 電阻式／無 | GT911 電容式（I2C） |
| 實體按鈕 | 有（GPIO） | 無 — `GPIO_NUM_NC` |
| 編碼器 | 有（PCNT） | 無 — `GPIO_NUM_NC` |
| 蜂鳴器 | 有（GPIO） | 無 — `GPIO_NUM_NC` |
| 自訂 bootloader | 有（長按實體按鈕） | 無 — 僅軟體觸發 |
| 虛擬按鈕列 | 有（觸控備援） | 有（主要且唯一的輸入） |
| 螢幕邏輯解析度 | 320 × 480 直向 | 480 × 272 直向（已旋轉） |
| 版面 Y 縮放 | 1.0×（參考值） | 約為參考值的 0.85× |

規格相近的開發板（RGB 面板、僅觸控、無 bootloader 掛載點）包括 `esp32s3_8048s043c`、`esp32s3_8048s050c` 與 `esp32s3_8048_touch_lcd_7`。它們的工廠 app 主程式模組遵循相同的模式。

---

## 建置設定

### 功能旗標（CMakeLists.txt）

| 旗標 | 效果 |
|---|---|
| `ENABLE_FACTORY_DEBUG_LOG` | 設定 `FACTORY_LOG_LEVEL=1`；啟用 `FACTORY_LOGD` 輸出 |
| `ENABLE_SNAPSHOT` | 啟用 GPIO0 snapshot 擷取；在主迴圈與 flash 動作的各處加入 `snapshot_check()` 呼叫 |
| `ENABLE_CUSTOM_BOOT_LOADER` | 此開發板**未設定** — 工廠模式僅由軟體觸發進入 |
| `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` | 工廠 sdkconfig 中**必須設定**，以允許直接寫入 flash 至 OTA 備份還原所使用的分割區前區域 |

### 關鍵編譯期常數（`main.c`）

| 常數 | 值 | 說明 |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | 執行中 OTA 資料的 flash 位址 |
| `OTADATA_SECTOR_SIZE` | `0x1000` | 每磁區 4 KB |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | 由主韌體寫入的備份磁區位址 |
| `BACKUP_MAGIC_OFFSET` | `0x40` | 備份磁區內魔術字組的偏移 |
| `BACKUP_MAGIC` | `0xAA55AA55` | 確認存在有效備份的標記值 |
| `MENU_START_Y` | `94` | 第一個選單項目的 Y 像素位置 |
| `MENU_ITEM_H` | `34` | 每個選單項目的高度（像素） |
| `BTN_CIRCLE_R` | `30` | 虛擬按鈕圓形的半徑 |
| `BTN_HINT_CX1/2/3` | `SW/2−100`、`SW/2`、`SW/2+100` | 三個虛擬按鈕的 X 中心 |

---

## 相關文件

- [`esp32s3_8048s070c_factory_app_display`](esp32s3_8048s070c_factory_app_display.md) — GFX 繪圖層與 snapshot 檔案寫入器（`gfx.c`）
- [`esp32s3_8048s070c_factory_app_input`](esp32s3_8048s070c_factory_app_input.md) — 觸控（GT911）、按鈕、編碼器與蜂鳴器驅動程式
- [`esp32s3_8048s070c_factory_app_storage`](esp32s3_8048s070c_factory_app_storage.md) — SD 卡 SPI FATFS 掛載／卸載（`sdcard.c`）
- [`esp32s3_8048s070c_factory_app_tools`](esp32s3_8048s070c_factory_app_tools.md) — Flash 輔助腳本與 snapshot 轉換器
- [`esp32s3_8048s070c_bsp`](esp32s3_8048s070c_bsp.md) — 開發板支援套件（僅供主韌體使用，不供此工廠 app 使用）
- [`pibot_pendant_v1_0_factory_app_main`](pibot_pendant_v1_0_factory_app_main.md) — 參考實作（實體按鈕、ILI9341 SPI 顯示器）
- `docs/Factory/` — 工廠 app 與 bootloader 設計文件
- `docs/architecture/display_drivers.md` — EK9716 RGB 面板驅動程式、方向與旋轉語意
