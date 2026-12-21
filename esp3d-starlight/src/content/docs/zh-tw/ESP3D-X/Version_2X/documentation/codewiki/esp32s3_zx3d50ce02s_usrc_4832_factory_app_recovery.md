---
title: "ESP32S3-ZX3D50CE02S-USRC-4832 出廠還原模組"
---

# ESP32S3-ZX3D50CE02S-USRC-4832 出廠還原模組

## 總覽

`esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery` 模組是內建於 ESP32S3-ZX3D50CE02S-USRC-4832 開發板出廠分割區中的**還原應用程式邏輯**。它提供一個精簡、可用觸控操作的選單，能獨立於主韌體之外執行，讓裝置在現場也能透過基於 SD 卡的韌體與資源更新進行還原，並可手動選擇開機分割區。

本模組是上層[esp32s3_zx3d50ce02s_usrc_4832_factory_app](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md)的還原子模組，由兩個檔案實作：

| 檔案 | 用途 |
|---|---|
| `boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/main/main.c` | 還原應用程式：選單、OTA 還原、SD 燒錄、UI 繪製 |
| `boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/main/factory_log.h` | 編譯時期除錯記錄開關與 SD stack 靜音器 |

---

## 開發板專屬限制

此開發板**沒有實體按鈕、沒有編碼器，也沒有蜂鳴器**——所有對應的 GPIO 引腳皆為 `GPIO_NUM_NC`。導覽完全**依靠觸控**，使用繪製在顯示畫面底部的三個虛擬螢幕按鈕。

| 硬體 | 是否存在 | 詳情 |
|---|---|---|
| 顯示器 | ✅ | ST7796、480×320、Intel 8080（I80）並列匯流排 |
| 觸控 | ✅ | FT5x06、I2C |
| 實體按鈕 | ❌ | 全部為 `GPIO_NUM_NC` |
| 旋轉編碼器 | ❌ | 全部為 `GPIO_NUM_NC` |
| 蜂鳴器 | ❌ | `GPIO_NUM_NC` |
| SD 卡 | ✅ | SPI 匯流排、FAT 檔案系統、掛載於 `/sdcard` |
| 快照（GPIO0） | 選配 | `ENABLE_SNAPSHOT` 編譯旗標 |

> **共用重置線**：`TFT_RST_PIN` 會同時重置 ST7796 顯示面板與 FT5x06 觸控控制器。`st7796_i80_init()` 必須一律**先於** `touch_init()` 執行。驅動程式詳情請參閱[顯示器子模組](esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md)。

按鈕／編碼器／蜂鳴器的驅動程式碼**與其他開發板完全相同**（例如 `pibot_pendant_v1_0`），當 GPIO 為 `GPIO_NUM_NC` 時只是空操作，因此同一份韌體原始碼可乾淨地建置所有變體版本。

---

## 模組架構

```mermaid
graph TD
    subgraph Recovery["復原模組（main.c + factory_log.h）"]
        APP["app_main()"]
        OTA["restore_otadata_from_backup()"]
        MENU["Menu System\ndraw_menu / draw_menu_item\nmenu_move / menu_select"]
        DISPATCH["dispatch_button()"]
        ACTIONS["Actions\naction_boot_partition()\naction_sd_update()\naction_sd_update_res()"]
        TOUCH_HIT["touch_hint_hit_test()"]
        STATUS["show_status() / clear_status()"]
        PROGRESS["draw_progress() / draw_result()"]
        SNAP["Snapshot System\nsnapshot_take() / snapshot_check()\nsnap_find_next_number()"]
        LOG["factory_log_silence_sd_stack()"]
    end

    subgraph Display["顯示子模組"]
        GFX["gfx.c\ngfx_clear / fill_rect / draw_string\ngfx_hline / vline / rect\ngfx_snapshot_begin / end"]
        ST7796["st7796_i80.c\nst7796_i80_init()\nst7796_i80_flush()"]
    end

    subgraph Input["輸入子模組"]
        BTN["buttons.c\nbuttons_init()\nbutton_wait_press()"]
        ENC["encoder.c\nencoder_init()\nencoder_read()"]
        TCH["touch.c\ntouch_init()\ntouch_read()"]
        BUZ["buzzer.c\nbuzzer_init()\nbuzzer_beep_short()"]
    end

    subgraph Storage["儲存"]
        SD["sdcard.c\nsdcard_mount()\nsdcard_unmount()"]
        FLASH["ESP-IDF 快閃記憶體\nesp_ota_begin/write/end\nesp_partition_write\nesp_flash_read/write"]
    end

    APP --> LOG
    APP --> OTA
    APP --> ST7796
    APP --> GFX
    APP --> BTN
    APP --> ENC
    APP --> TCH
    APP --> BUZ
    APP --> MENU
    APP --> DISPATCH

    MENU --> GFX
    MENU --> STATUS
    MENU --> PROGRESS

    DISPATCH --> MENU
    DISPATCH --> ACTIONS

    TOUCH_HIT --> DISPATCH

    ACTIONS --> SD
    ACTIONS --> FLASH
    ACTIONS --> GFX

    OTA --> FLASH
    SNAP --> SD
    SNAP --> GFX
```

---

## 啟動順序

`app_main()` 會執行一套嚴格的初始化順序。由于顯示器與觸控共用同一條重置線，其順序至關重要。

```mermaid
sequenceDiagram
    participant OS as FreeRTOS / ESP-IDF
    participant APP as app_main()
    participant LOG as factory_log.h
    participant OTA as OTA 還原
    participant DISP as ST7796 I80
    participant GFX as gfx.c
    participant IN as 按鈕 / 編碼器 / 觸控 / 蜂鳴器
    participant SD as sdcard.c

    OS->>APP: app_main() 被呼叫
    APP->>LOG: factory_log_silence_sd_stack()
    Note over LOG: 在執行階段屏蔽 sdmmc / vfs_fat / sdspi 標籤
    APP->>OTA: restore_otadata_from_backup()
    Note over OTA: 讀取 0xB040 的 magic<br/>還原 0x10000 的 otadata<br/>清除備份磁區
    APP->>DISP: st7796_i80_init()
    Note over DISP: 重設顯示器與觸控控制器<br/>（共用 TFT_RST_PIN）
    APP->>APP: gpio_config(TFT_LED) + gpio_set_level HIGH
    APP->>GFX: gfx_init()
    APP->>IN: buttons_init() - 無操作（GPIO_NUM_NC）
    APP->>IN: encoder_init() - 無操作（GPIO_NUM_NC）
    APP->>IN: touch_init()
    Note over IN: FT5x06 透過 I2C<br/>必須在 st7796_i80_init() 之後執行
    APP->>IN: buzzer_init() - 無操作（GPIO_NUM_NC）
    APP->>APP: 偵測分割區（app1 是否存在？）
    APP->>APP: 建立 menu_items[]
    APP->>SD: probe_sd_files()
    Note over SD: 檢查 /sdcard/esp3dfw.bin<br/>與 /sdcard/ui_resources.bin
    APP->>GFX: draw_menu()
    APP->>APP: 進入主事件迴圈
```

---

## OTA 資料備份與還原

這是啟動時執行的第一項關鍵操作。主韌體（`esp444.cpp`）會在切換至 factory 分割區之前，先將 OTA 分割區表項目備份到預留的 flash 區域。還原 App 會在啟動時回覆這份備份，讓從 recovery 狀態重新斷電啟動時，一律能將裝置帶回正確的韌體槽位。

```mermaid
flowchart TD
    START([app_main 開始執行])
    READ_MAGIC["在 0xB000 + 0x40\nOTADATA_BACKUP_OFFSET + BACKUP_MAGIC_OFFSET 讀取 4 個位元組"]
    CHECK_MAGIC{magic == 0xAA55AA55？}
    NO_BACKUP["記錄：找不到備份\n回傳 false"]
    READ_ENTRIES["從 0xB000 讀取 entry1[32]\n從 0xB020 讀取 entry2[32]"]
    CHECK_EMPTY{兩個項目\n都填滿 0xFF？}
    SKIP["跳過還原 → 前往 clear_backup"]
    ERASE_OTA["抹除 0x10000 的 otadata 磁區 1\n抹除 0x11000 的 otadata 磁區 2"]
    WRITE_OTA["將 entry1 寫入 0x10000\n將 entry2 寫入 0x11000\n（若非空）"]
    CLEAR_BACKUP["抹除 0xB000 的備份磁區"]
    DONE([繼續啟動])

    START --> READ_MAGIC --> CHECK_MAGIC
    CHECK_MAGIC -- 否 --> NO_BACKUP --> DONE
    CHECK_MAGIC -- 是 --> READ_ENTRIES --> CHECK_EMPTY
    CHECK_EMPTY -- 是 --> SKIP --> CLEAR_BACKUP
    CHECK_EMPTY -- 否 --> ERASE_OTA --> WRITE_OTA --> CLEAR_BACKUP
    CLEAR_BACKUP --> DONE
```

**Flash 佈局常數** — 必須與主韌體中的 `esp444.cpp` 完全一致：

| 常數 | 值 | 說明 |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | 執行中 OTA 資料區起始位置 |
| `OTADATA_SECTOR_SIZE` | `0x1000` | 每個 OTA 項目磁區為 4 KB |
| `OTADATA_ENTRY_SIZE` | `32` | 每個 OTA 項目的位元組數 |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | 備份區（分割區前的空間，位於 `0xC000` 之下） |
| `BACKUP_MAGIC_OFFSET` | `0x40` | 備份磁區內 magic word 的位元組偏移 |
| `BACKUP_MAGIC` | `0xAA55AA55` | 存在性哨兵值 |

> ⚠️ **factory sdkconfig 中必須設定 `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`**。抹除 `0xB000`（位於 `0xD000` 的第一個分割區之下）預設會被中止。factory app 是直接管理 flash 的 privilegi 救援工具，因此此處採主动啟用（opt-in）的設計是刻意的。

---

## 救援選單系統

選單是一個簡單的索引式清單，含選取反白效果，直接透過 GFX 圖層繪製 — 不使用 LVGL，除了 `vTaskDelay` 之外也不依賴 FreeRTOS 排程器。所有選單狀態都儲存在模組層級的全域變數中。

### 選單資料模型

```c
typedef struct {
    const char   *label;    // Display text
    menu_action_t action;   // Action identifier (enum)
    uint16_t      color;    // Text color when not selected
} menu_item_t;

static menu_item_t menu_items[MENU_MAX_ITEMS];  // Max 8 items
static int menu_count    = 0;
static int menu_selected = 0;
```

### 動態建立的選單項目

| 選單項目標籤 | 條件 | 動作列舉 |
|---|---|---|
| `Boot app0` | 一律 | `MENU_ACTION_BOOT_APP0` |
| `Boot app1` | 僅在找到 `app1` 分割區時 | `MENU_ACTION_BOOT_APP1` |
| `SD -> app0` | 一律 | `MENU_ACTION_SD_UPDATE_APP0` |
| `SD -> app1` | 僅在找到 `app1` 分割區時 | `MENU_ACTION_SD_UPDATE_APP1` |
| `SD -> resources` | 一律 | `MENU_ACTION_SD_UPDATE_RES` |

> 此開發板僅內建 `app0`。只有分割區表包含 `app1` 時，才會出現 `app1` 相關項目。

### 螢幕版面配置

```
┌──────────────────────────────────────────────────────────────┐  y=0
│              Recovery vX.Y.Z                                  │
│                                                               │  y=40
├───────────────────────────────────────────────────────────────┤
│              Active: app0                                     │  y=45
│ SD: FW RES                                                    │  y=68
├───────────────────────────────────────────────────────────────┤  y=88
│ ▌ Boot app0           (selected - highlight box)             │  y=94
│   Boot app1                                                   │  y=128
│   SD -> app0                                                  │  y=162
│   SD -> app1                                                  │  y=196
│   SD -> resources                                             │  y=230
├───────────────────────────────────────────────────────────────┤  STATUS_Y-7
│              Power off to cancel                              │  STATUS_Y
├───────────────────────────────────────────────────────────────┤  BTN_HINT_BASE_Y
│           (▲)          (▼)          (✓)                      │
└──────────────────────────────────────────────────────────────┘  y=320
```

**版面配置常數**（480×320 畫布、8×16 字型）：

| 常數 | 值 | 說明 |
|---|---|---|
| `SCREEN_WIDTH` | 480 | 來自 `hw_config.h` |
| `SCREEN_HEIGHT` | 320 | 來自 `hw_config.h` |
| `MENU_START_Y` | 94 | 第一個選單項目的 Y 座標 |
| `MENU_ITEM_H` | 34 | 每個選單項目列的像素數 |
| `MENU_PAD_X` | 20 | 左右邊距 |
| `FONT_WIDTH` | 8 | 字形寬度（像素） |
| `FONT_HEIGHT` | 16 | 字形高度（像素） |
| `BTN_CIRCLE_R` | 22 | 虛擬按鈕圓形半徑 |
| `BTN_HINT_H` | `2*R+9` | 按鈕提示列的總高度 |
| `STATUS_Y` | `SCREEN_HEIGHT - 28 - BTN_HINT_H` | 頁尾／狀態文字的 Y 座標 |
| `MENU_HIGHLIGHT` | `RGB565(0,80,160)` | 深藍色選取框填滿色 |
| `MENU_HIGHLIGHT_TXT` | `RGB565(80,160,255)` | 亮藍色的已選取標籤 |

---

## 輸入處理與事件迴圈

主迴圈會同時輪詢三種輸入來源：編碼器、實體按鈕與觸控螢幕。這三者最後都匯聚到 `dispatch_button()`，並帶入一個 `button_id_t`，因此無論輸入來源為何，動作邏輯都能保持一致。

```mermaid
flowchart TD
    LOOP([主迴圈迭代])
    SNAP_CHK["snapshot_check()\n#ifdef ENABLE_SNAPSHOT"]
    ENC["encoder_read()"]
    ENC_UP{enc > 0?}
    ENC_DN{enc < 0?}
    BTN["button_wait_press(100ms)"]
    TCH["touch_read()"]
    TCH_PRESS{pressed &&\n前次未按下？}
    HIT["touch_hint_hit_test(x, y)"]
    HIT_VALID{vbtn != BTN_NONE?}
    FEEDBACK["draw_button_hint_pressed(vbtn)\nbuzzer_beep_short() - 無動作\nvTaskDelay(80ms)\ndraw_button_hints()"]
    DISPATCH["dispatch_button(btn / vbtn)"]
    MENU_UP["menu_move(-1) → 上"]
    MENU_DN["menu_move(+1) → 下"]
    EXEC["execute_selected_action()"]

    LOOP --> SNAP_CHK --> ENC
    ENC --> ENC_UP
    ENC_UP -- 是 --> MENU_UP --> BTN
    ENC_UP -- 否 --> ENC_DN
    ENC_DN -- 是 --> MENU_DN --> BTN
    ENC_DN -- 否 --> BTN
    BTN -->|BTN_1| DISPATCH
    BTN -->|BTN_2| DISPATCH
    BTN -->|BTN_3| DISPATCH
    BTN -->|BTN_NONE| TCH
    TCH --> TCH_PRESS
    TCH_PRESS -- 否 --> LOOP
    TCH_PRESS -- 是 --> HIT --> HIT_VALID
    HIT_VALID -- 否 --> LOOP
    HIT_VALID -- 是 --> FEEDBACK --> DISPATCH
    DISPATCH -->|BTN_1| MENU_UP
    DISPATCH -->|BTN_2| MENU_DN
    DISPATCH -->|BTN_3| EXEC
    EXEC --> LOOP
    MENU_UP --> LOOP
    MENU_DN --> LOOP
```

### 虛擬按鈕觸控命中測試

三個虛擬按鈕（上／下／確認）在螢幕上水平置中。命中測試使用**圖示中心之間的中點**來分割螢幕，而非將螢幕寬度三等分，以正確處理圖示間距不均的問題。

```
Screen width: 480 px

  BTN_HINT_CX1 = 240 - 100 = 140   (▲ up)
  BTN_HINT_CX2 = 240             = 240   (▼ down)
  BTN_HINT_CX3 = 240 + 100 = 340   (✓ ok)

  boundary_1_2 = (140 + 240) / 2 = 190
  boundary_2_3 = (240 + 340) / 2 = 290

  Touch zones (y >= BTN_HINT_BASE_Y only):
    x < 190         -> BTN_1 (up)
    190 <= x < 290  -> BTN_2 (down)
    x >= 290        -> BTN_3 (ok)
```

---

## SD 卡韌體燒錄流程

`action_sd_update(target_label)` 會使用 ESP-IDF OTA API,將 `/sdcard/esp3dfw.bin` 燒錄至指定的 OTA 應用程式分割區。

```mermaid
sequenceDiagram
    participant U as 使用者（BTN_3）
    participant M as main.c
    participant SD as sdcard.c
    participant OTA as ESP-IDF OTA API
    participant FLASH as SPI Flash

    U->>M: execute_selected_action() -> action_sd_update("app0")
    M->>M: esp_partition_find_first(TYPE_APP, ANY, "app0")
    M->>SD: sdcard_mount()
    M->>M: fopen("/sdcard/esp3dfw.bin", "rb")
    M->>M: 驗證大小：> 0 且 <= 分割區大小
    M->>M: draw_flashing_screen()
    M->>OTA: esp_ota_begin(update_part, fw_size, &handle)
    loop 1 KB 區塊
        M->>M: fread(buf, 1, 1024, file)
        M->>OTA: esp_ota_write(handle, buf, read_len)
        M->>M: draw_progress(percent)
    end
    M->>OTA: esp_ota_end(handle)
    M->>OTA: esp_ota_set_boot_partition(update_part)
    M->>M: 將 esp3dfw.bin 重新命名為 esp3dfw.ok（失敗時為 .bad）
    M->>SD: sdcard_unmount()
    alt 成功
        M->>M: draw_result(true, "Success! Rebooting...")
        M->>FLASH: esp_restart()
    else 失敗
        M->>M: draw_result(false, "FAILED! Power cycle.")
        M->>M: probe_sd_files() + draw_menu()
    end
```

**SD 檔案命名慣例：**

| 檔案 | 角色 |
|---|---|
| `/sdcard/esp3dfw.bin` | 輸入 — 要燒錄的韌體二進位檔 |
| `/sdcard/esp3dfw.ok` | 輸出 — 成功時由 `.bin` 重新命名而來 |
| `/sdcard/esp3dfw.bad` | 輸出 — 失敗時由 `.bin` 重新命名而來 |
| `/sdcard/ui_resources.bin` | 輸入 — 要燒錄的 UI 資源二進位檔 |
| `/sdcard/ui_resources.ok` | 輸出 — 成功時由 `.bin` 重新命名而來 |
| `/sdcard/ui_resources.bad` | 輸出 — 失敗時由 `.bin` 重新命名而來 |

---

## SD 卡資源燒錄流程

`action_sd_update_res()` 會使用直接的分割區抹除＋寫入方式（而非 OTA API，因為這是資料分割區），將 `/sdcard/ui_resources.bin` 燒錄到 `ui_resources` 資料分割區。

```mermaid
sequenceDiagram
    participant M as main.c
    participant SD as sdcard.c
    participant PART as ESP-IDF Partition API

    M->>PART: esp_partition_find_first(TYPE_DATA, ANY, "ui_resources")
    M->>SD: sdcard_mount()
    M->>M: fopen("/sdcard/ui_resources.bin", "rb")
    M->>M: 讀取 16 位元組的建置標頭
    Note over M: 位元組 0-3：'ESP3' 魔術數字<br/>位元組 4-15：12 字元的變體字串<br/>記錄變體，若無標頭則發出警告
    M->>M: 驗證檔案大小：> 0 且 <= 分割區大小
    M->>M: draw_flashing_screen()
    M->>PART: esp_partition_erase_range(res_part, 0, res_part->size)
    loop 1 KB 區塊
        M->>M: fread(buf, 1, 1024, file)
        M->>PART: esp_partition_write(res_part, offset, buf, read_len)
        M->>M: draw_progress(percent)
    end
    M->>M: 將 ui_resources.bin 重新命名為 .ok 或 .bad
    M->>SD: sdcard_unmount()
    alt 成功
        M->>M: draw_result(true, "Done! Rebooting...")
        M->>M: esp_restart()
    else 失敗
        M->>M: draw_result(false, "FAILED! Power cycle.")
        M->>M: probe_sd_files() + draw_menu()
    end
```

> **建置首碼**：由 `generate_resources.py` 產生的 `ui_resources.bin` 檔案帶有 16 位元組的首碼：位元組 0–3 為 `"ESP3"`，位元組 4–15 為以 NUL 補齊的 12 字元變體字串，用以識別韌體類型與傳輸方式。這使得錯誤變體的二進位檔能在早期就被偵測出來。沒有首碼的舊版二進位檔仍會被接受，但會記錄一則警告。

---

## 開機分割區選取流程

`action_boot_partition(label)` 會使用 `esp_ota_set_boot_partition()` 來重新導向下一次開機，然後立即重新啟動。

```mermaid
flowchart LR
    A["使用者選取\nBoot app0 或 Boot app1"] --> B["show_status('Booting appX...')"]
    B --> C["vTaskDelay(500 ms)"]
    C --> D["esp_partition_find_first(label)"]
    D -- 找到 --> E["esp_ota_set_boot_partition()"]
    E -- OK --> F["esp_restart()"]
    D -- 未找到 --> G["show_status('appX not found!', RED)"]
    E -- 失敗 --> G
    G --> H[返回選單]
```

---

## SD 探測與狀態指示

在算繪初始功能表之前，`probe_sd_files()` 會掛載 SD 卡，檢查韌體與資源二進位檔是否皆存在，然後卸載。兩個全域旗標會儲存檢查結果：

```c
static bool sd_has_fw  = false;   // /sdcard/esp3dfw.bin exists
static bool sd_has_res = false;   // /sdcard/ui_resources.bin exists
```

`draw_sd_indicators()` 在 y=68 處繪製一行狀態——有韌體時以綠色顯示 `FW`，有資源時以青色顯示 `RES`——讓使用者在選擇更新動作之前就能立即獲得視覺上的確認。

---

## 快照系統（選選）

以 `ENABLE_SNAPSHOT` 編譯時，按下實體 BOOT 按鈕（GPIO0）會將原始截圖儲存到 SD 卡。這是開發與診斷的輔助功能——在選單顯示畫面與燒錄進度畫面期間皆可使用。

```mermaid
flowchart TD
    CHK["snapshot_check()\n每次迴圈迭代時呼叫"]
    GPIO{GPIO0 為低電位？}
    DEB1["vTaskDelay(50 ms) 去抖動"]
    STILL{仍為低電位？}
    TAKE["snapshot_take()"]
    WAIT["等待 GPIO0 釋放\n+ 50 ms 去抖動"]
    SKIP([返回])

    CHK --> GPIO
    GPIO -- 否 --> SKIP
    GPIO -- 是 --> DEB1 --> STILL
    STILL -- 否 --> SKIP
    STILL -- 是 --> TAKE --> WAIT --> SKIP

    subgraph TAKE_DETAIL["snapshot_take() 內部"]
        SD_MOUNT["sdcard_mount()"]
        FIND_N["snap_find_next_number()\n掃描 snap000.raw 至 snap999.raw"]
        GFX_BEGIN["gfx_snapshot_begin('/sdcard/snapNNN.raw')\n寫入標頭：寬度(u32-LE) + 高度(u32-LE)\n將剩餘位元組預先填為零"]
        REDRAW["全螢幕重繪\ndraw_menu() 或 draw_flashing_screen()\n若正在燒錄中則 draw_progress()\n所有 gfx_* 呼叫也會透過 snap_write() 寫入"]
        GFX_END["gfx_snapshot_end() - 關閉檔案"]
    end

    TAKE --> SD_MOUNT --> FIND_N --> GFX_BEGIN --> REDRAW --> GFX_END
```

**原始檔案格式**：4 位元組 LE 寬度 + 4 位元組 LE 高度 + `width × height × 2` 位元組的 RGB565 像素資料，以列優先（row-major）順序排列（未壓縮；480×320 = 每個檔案 300 KB）。

---

## 除錯記錄系統

`factory_log.h` 提供兩層記錄系統，並具有獨立的可編譯時期與執行時期控制。

```mermaid
flowchart LR
    COMPILE{"ENABLE_FACTORY_DEBUG_LOG\n在 CMakeLists.txt 中設定"}
    LEVEL1["FACTORY_LOG_LEVEL = 1\nFACTORY_LOGD 對應至 ESP_LOGI\nsdkconfig 上限提升至 INFO"]
    LEVEL0["FACTORY_LOG_LEVEL = 0\nFACTORY_LOGD 為空操作\nsdkconfig.prod_log 加以抑制\nIDF 啟動橫幅"]
    RUNTIME["factory_log_silence_sd_stack() 於執行階段\nesp_log_level_set 設為 NONE,套用對象:\nsdmmc / vfs_fat_sdmmc / sdmmc_periph\nsdmmc_req / sdmmc_common / fatfs\nsdspi / sd_diskio"]

    COMPILE -- 開啟 --> LEVEL1 --> RUNTIME
    COMPILE -- 關閉 --> LEVEL0 --> RUNTIME
```

> `ESP_LOGW` 與 `ESP_LOGE` **一律為作用中**，不受 `FACTORY_LOG_LEVEL` 影響。只有例行的資訊／進度記錄（`FACTORY_LOGD`）會受到閘控。SD stack 靜音器一律會被呼叫，因為除錯建置會全域提高 sdkconfig 上限——使 IDF 內部的 SD 嘮叨訊息再次可見——而工廠應用程式只關心自己的邏輯。

---

## 元件之間的關係

```mermaid
graph LR
    THIS["esp32s3_zx3d50ce02s_usrc_4832\n_factory_app_recovery\nmain.c + factory_log.h"]

    DISPLAY["顯示子模組\nesp32s3_zx3d50ce02s_usrc_4832\n_factory_app_display\nst7796_i80.c + gfx.c"]

    INPUT["輸入子模組\nesp32s3_zx3d50ce02s_usrc_4832\n_factory_app_input\nbuttons.c + encoder.c\ntouch.c + buzzer.c"]

    FLASH_TOOLS["燒錄工具子模組\nesp32s3_zx3d50ce02s_usrc_4832\n_factory_app_flash_tools\nflash_all.py + flash_factory.py"]

    PARENT["上層模組\nesp32s3_zx3d50ce02s_usrc_4832\n_factory_app\nsdcard.c + 所有子模組"]

    ESPIDF["ESP-IDF API\nesp_ota_ops\nesp_partition\nesp_flash\nesp_vfs_fat / sdmmc"]

    THIS -->|"透過…渲染"| DISPLAY
    THIS -->|"透過…讀取輸入"| INPUT
    THIS -->|"讀取／寫入 SD"| ESPIDF
    THIS -->|"管理分割區"| ESPIDF
    THIS -.->|"由…部署"| FLASH_TOOLS
    THIS -->|"屬於…的一部分"| PARENT
```

另請參見：
- [Display 子模組](esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md) — ST7796 I80 驅動程式與 GFX 繪圖基元
- [Input 子模組](esp32s3_zx3d50ce02s_usrc_4832_factory_app_input.md) — 按鈕、編碼器、觸控與蜂鳴器驅動程式
- [Flash Tools](esp32s3_zx3d50ce02s_usrc_4832_factory_app_flash_tools.md) — 將出廠分割區燒錄至裝置的 Python 指令碼

---

## 關鍵函式參考

| 函式 | 檔案 | 說明 |
|---|---|---|
| `app_main()` | `main.c` | Recovery 進入點；完整硬體初始化 + 事件迴圈 |
| `restore_otadata_from_backup()` | `main.c` | 從 flash 備份還原 OTA 表；為 `app_main` 中的第一次呼叫 |
| `boot_partition(label)` | `main.c` | 依標籤設定 OTA 開機目標並觸發 `esp_restart()` |
| `action_boot_partition(label)` | `main.c` | UI 包裝：顯示狀態訊息、呼叫 `boot_partition()` |
| `action_sd_update(label)` | `main.c` | 應用分割區的完整 SD → OTA 燒錄流程 |
| `action_sd_update_res()` | `main.c` | `ui_resources` 資料分割區的完整 SD → 直接寫入燒錄流程 |
| `probe_sd_files()` | `main.c` | 掛載 SD、檢查 `esp3dfw.bin` / `ui_resources.bin`，然後卸載 |
| `draw_menu()` | `main.c` | 全螢幕重繪：頁首 + 分割區資訊 + 項目 + 頁尾 + 按鈕列 |
| `draw_menu_item(index)` | `main.c` | 繪製單一選單列，可含選取反白框 |
| `draw_header()` | `main.c` | 清除螢幕、繪製雙線邊框、標題字串與分隔線 |
| `draw_footer_zone()` | `main.c` | 顯示狀態訊息或預設的 "Power off to cancel" 文字 |
| `draw_sd_indicators()` | `main.c` | 依 SD 探測狀態繪製 `FW`（綠）/ `RES`（青）標籤 |
| `draw_button_hints()` | `main.c` | 繪製 3 個含圖示的虛擬按鈕圓圈與分隔線 |
| `draw_button_hint_at(cx,cy,btn,color)` | `main.c` | 在指定中心座標繪製一個按鈕圓圈 + 圖示 |
| `draw_button_hint_pressed(btn)` | `main.c` | 短暫變色單一虛擬按鈕，提供按壓回饋 |
| `draw_progress(percent)` | `main.c` | 於燒錄作業期間更新進度條 |
| `draw_result(ok, msg)` | `main.c` | 於燒錄作業後顯示成功或失敗結果 |
| `draw_flashing_screen()` | `main.c` | 顯示 "Flashing... Do NOT power off!" 全螢幕警告 |
| `menu_move(direction)` | `main.c` | 以 ±1 移動選取並環繞；清除狀態 |
| `menu_select(index)` | `main.c` | 設定選取索引、清除狀態、重繪受影響的列 |
| `dispatch_button(btn)` | `main.c` | 將 BTN_1→上、BTN_2→下、BTN_3→執行；單一派發點 |
| `execute_selected_action()` | `main.c` | 呼叫目前反白選單項目的動作 |
| `touch_hint_hit_test(x, y)` | `main.c` | 將觸控座標對應為虛擬 BTN_1/2/3 或 BTN_NONE |
| `show_status(msg, color)` | `main.c` | 儲存狀態訊息並繪製於頁尾區域 |
| `clear_status()` | `main.c` | 清除狀態訊息；頁尾回復為 "Power off to cancel" |
| `snapshot_take()` | `main.c` | 將原始 RGB565 截圖儲存至 SD（`#ifdef ENABLE_SNAPSHOT`） |
| `snapshot_check()` | `main.c` | 非阻塞式 GPIO0 輪詢；按下時觸發 `snapshot_take()` |
| `snap_find_next_number()` | `main.c` | 掃描 SD 以尋找下一個可用的 `snapNNN.raw` 檔案名稱 |
| `factory_log_silence_sd_stack()` | `factory_log.h` | 於執行期透過 `esp_log_level_set` 靜音 ESP-IDF 的 SD/FAT log 標籤 |

---

## 進入點觸發方式

與帶有實體 boot-hold 按鈕的開發板（例如 `pibot_pendant_v1_0` 及其自訂 bootloader 鉤子）不同，此開發板**沒有自訂 bootloader**。進入 recovery 分割區完全是由**主韌體的 `[ESP444]FACTORY` 指令**（`esp444.cpp`）所觸發，該指令會：

1. 將目前的 OTA 分割區表格項目備份到 flash 的 `0xB000` 位置
2. 呼叫 `esp_ota_set_boot_partition()`，指向 factory 分割區
3. 重新啟動裝置

下次開機時，ESP-IDF bootloader 會載入 factory app，而 `app_main()` 會在繪製 recovery 選單之前先還原 OTA 表格的備份。因此，從 recovery 模式斷電重啟後，裝置便會回到原本的韌體槽位，無需使用者進行任何其他操作。
