---
title: "esp32s3_8048s050c_factory"
---

# esp32s3_8048s050c_factory

## 簡介

`esp32s3_8048s050c_factory` 模組是 ESP32S3-8048S050C 主機板的**救援／出廠分割區應用程式**。它以獨立的韌體映像檔形式，從專屬的 `factory` 分割區執行，與主要手寫板應用程式完全分離。它的主要目的，是在一個精簡且安全的環境中提供下列功能：

- 還原主韌體在將控制權轉移給 factory 分割區之前所備份的 OTA 開機資料
- 從 SD 卡刷入更新後的韌體（`esp3dfw.bin`）或 UI 資源（`ui_resources.bin`）
- 選擇作用中的開機分割區（`app0` / `app1`）

此主機板在預設組態下**沒有實體按鍵、沒有蜂鳴器，也沒有旋轉編碼器**——這三者都被定義為 `GPIO_NUM_NC`。導覽完全依靠觸控，透過三個螢幕上的虛擬按鈕完成。其程式結構與 [pibot_pendant_v1_0_factory_app.md](pibot_pendant_v1_0_factory_app.md) 中的參考執行個體完全相同，因此若日後此主機板變體裝上了這些實體零件，程式碼無需修改即可運作。

出廠應用程式只能透過主韌體中的軟體觸發指令 `[ESP444]FACTORY` 進入。與 `pibot_pendant_v1_0` 等主機板不同，這裡**沒有自訂的開機載入程式掛載點**，因為開機時沒有可供偵測的實體按鍵。關於一般出廠分割區設計的脈絡，請參見 [`docs/Factory/factory_app_technical_doc.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/factory_app_technical_doc.md)。

---

## 模組總覽

| 屬性 | 值 |
|---|---|
| **主機板** | ESP32S3-8048S050C（5.0 吋 RGB 並列面板，電容式觸控） |
| **MCU** | ESP32-S3 |
| **分割區** | `factory`（專屬的救援映像檔） |
| **顯示驅動程式** | ST7262，16 位元 RGB 並列，PSRAM 畫面緩衝區 |
| **觸控控制器** | GT911，I²C |
| **實體按鍵** | 無（`GPIO_NUM_NC`） |
| **旋轉編碼器** | 無（`GPIO_NUM_NC`） |
| **蜂鳴器** | 無（`GPIO_NUM_NC`） |
| **SD 卡** | SPI 介面 |
| **自訂開機載入程式** | 未使用（此主機板沒有實體的開機按住按鍵） |
| **來源路徑** | `boards/esp32s3_8048s050c/Factory/main/` |

### 檔案分佈

| 檔案 | 用途 |
|---|---|
| `main.c` | 應用程式進入點、OTA 還原、選單系統、所有動作、主迴圈 |
| `gfx.c` | 軟體圖形基元（靜態線段緩衝區＋選擇性的快照路徑） |
| `st7262.c` | 共用 RGB 並列面板驅動程式的薄封裝層 |
| `touch.c` | GT911 電容式觸控驅動程式封裝，含座標重新縮放 |
| `touch.h` | `touch_point_t` 結構與 API |
| `sdcard.c` | 透過 SPI VFS 掛載／卸載 SD 卡 |
| `buttons.c` | GPIO 按鍵驅動程式（所有接腳皆為 `GPIO_NUM_NC` 時安全地不做任何事） |
| `buzzer.c` | 位元翻轉式蜂鳴器驅動程式（`BUZZER_PIN` 為 `GPIO_NUM_NC` 時安全地不做任何事） |
| `encoder.c` | 基於 PCNT 的旋轉編碼器（接腳為 `GPIO_NUM_NC` 時安全地不做任何事） |
| `factory_log.h` | 編譯期日誌開關（`FACTORY_LOGD`）與 SD 堆疊靜音器 |

---

## 架構總覽

```mermaid
graph TD
    subgraph Factory_App["Factory 應用程式  ·  factory 分割區"]
        MAIN["main.c · app_main()"]
        GFX["gfx.c · 圖形基元"]
        MENU["選單系統\ndraw_menu / dispatch_button"]
        OTA["OTA 管理員\nrestore_otadata / action_boot_partition"]
        SD_ACT["SD 動作\naction_sd_update / action_sd_update_res"]
        SNAP["快照系統\nENABLE_SNAPSHOT（選用）"]
    end

    subgraph Board_Drivers["板級驅動程式"]
        ST7262["st7262.c · RGB 並列顯示"]
        TOUCH["touch.c · GT911 I²C 觸控"]
        SDCARD["sdcard.c · SPI SD 卡"]
        BTN["buttons.c ·（此主機板為 GPIO_NUM_NC）"]
        BUZ["buzzer.c ·（此主機板為 GPIO_NUM_NC）"]
        ENC["encoder.c ·（此主機板為 GPIO_NUM_NC）"]
    end

    subgraph Shared_HW["共用硬體元件"]
        DISP_ST7262["hardware/drivers_video_rgb/\ndisp_st7262"]
        TOUCH_GT911["hardware/common/drivers/\ntouch_gt911"]
        BUS_I2C["hardware/common/drivers/\nbus_i2c"]
    end

    subgraph ESP_IDF["ESP-IDF / Flash 層"]
        OTA_OPS["esp_ota_ops\nesp_partition"]
        FLASH["esp_flash\n（直接磁區讀／寫）"]
        VFS_FAT["esp_vfs_fat\nSD VFS 層"]
    end

    MAIN --> GFX
    MAIN --> MENU
    MAIN --> OTA
    MAIN --> SD_ACT
    MAIN --> SNAP
    MAIN --> ST7262
    MAIN --> TOUCH
    MAIN --> SDCARD
    MAIN --> BTN
    MAIN --> BUZ
    MAIN --> ENC

    GFX --> ST7262
    SNAP --> GFX
    SD_ACT --> SDCARD
    OTA --> OTA_OPS
    OTA --> FLASH

    ST7262 --> DISP_ST7262
    TOUCH --> TOUCH_GT911
    TOUCH --> BUS_I2C
    SDCARD --> VFS_FAT
```

---

## 開機順序

啟動順序是刻意安排的：OTA 資料會在顯示器初始化**之前**還原，因此即使顯示器故障，開機鏈仍能保持完整。

```mermaid
sequenceDiagram
    participant ROM as ESP-IDF 開機載入程式
    participant APP as app_main()
    participant OTA as OTA / Flash
    participant DISP as ST7262 顯示器
    participant GFX as gfx.c
    participant HW as 觸控 / 按鈕 / 編碼器 / 蜂鳴器
    participant SD as SD 卡（偵測）
    participant MENU as 選單系統

    ROM->>APP: 將控制權轉移到 factory 分割區
    APP->>APP: factory_log_silence_sd_stack()
    APP->>OTA: restore_otadata_from_backup()
    Note over OTA: 讀取 OTADATA_BACKUP_OFFSET+0x40 的 magic<br/>若有效：將項目複製回 0x10000<br/>無論如何都抹除備份磁區
    OTA-->>APP: true（已還原）/ false（無備份）

    APP->>DISP: st7262_init()
    DISP-->>APP: ESP_OK（失敗時 abort()）
    APP->>DISP: st7262_backlight(true)
    APP->>GFX: gfx_init()

    APP->>HW: buttons_init()［無操作 - GPIO_NUM_NC］
    APP->>HW: encoder_init()［無操作 - GPIO_NUM_NC］
    APP->>HW: touch_init()［GT911 透過 I²C］
    APP->>HW: buzzer_init()［無操作 - GPIO_NUM_NC］

    APP->>APP: 偵測 app1 分割區是否存在
    APP->>SD: probe_sd_files()
    Note over SD: 掛載 → fopen esp3dfw.bin / ui_resources.bin → 卸載
    APP->>MENU: draw_menu()
    APP->>APP: 進入主事件迴圈
```

---

## 元件詳情

### `app_main()` — 進入點與主迴圈

`app_main()` 是唯一的進入點。硬體初始化之後，它會進入一個單純的 `while(1)` 迴圈，輪詢所有三個輸入來源，並呼叫統一的 `dispatch_button(button_id_t)`：

```
[optional] snapshot_check()          — GPIO0 (BOOT button), ENABLE_SNAPSHOT
encoder_read()     → menu_move(±1)
button_wait_press(100 ms timeout)   → dispatch_button()
touch_read()
  → touch_hint_hit_test(x, y)
  → draw_button_hint_pressed(vbtn)  — visual feedback
  → buzzer_beep_short()             — audible feedback (no-op here)
  → 80 ms delay
  → draw_button_hints()             — restore hint bar
  → dispatch_button(vbtn)
```

`dispatch_button()` 將按鈕 ID 對應至選單動作：

| 按鈕 | 動作 |
|---|---|
| `BTN_1` | `menu_move(-1)` — 向上捲動 |
| `BTN_2` | `menu_move(+1)` — 向下捲動 |
| `BTN_3` | `execute_selected_action()` — 確認 |

---

### OTA / 開機管理

#### `restore_otadata_from_backup()`

在繪製任何內容之前，應用程式會檢查由主韌體的 `esp444.cpp` 所寫入的備份。該備份在 `OTADATA_BACKUP_OFFSET + BACKUP_MAGIC_OFFSET` 處使用 4 位元組的 magic 標記（`0xAA55AA55`）。

```mermaid
flowchart TD
    A["在 0xB040 讀取 magic"] --> B{"magic == 0xAA55AA55?"}
    B -- 否 --> Z["回傳 false - 無備份"]
    B -- 是 --> C["從 0xB000 讀取 entry1\n從 0xB020 讀取 entry2"]
    C --> E{"兩個項目是否全為 0xFF?"}
    E -- 是 --> F["跳過寫入 → 前往清除"]
    E -- 否 --> G["抹除 0x10000（4 KB）"]
    G --> H["抹除 0x11000（4 KB）"]
    H --> I{"entry1 不為空?"}
    I -- 是 --> J["將 entry1 寫入 0x10000"]
    I -- 否 --> K
    J --> K{"entry2 不為空?"}
    K -- 是 --> L["將 entry2 寫入 0x11000"]
    K -- 否 --> F
    L --> F["抹除 0xB000 的備份磁區"]
    F --> M["回傳 true - 已還原"]
```

**Flash 偏移表**——必須與主韌體中的 `esp444.cpp` 完全一致：

| 符號 | 偏移 | 限制 |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | 標準 ESP-IDF OTA 資料分割區 |
| `OTADATA_SECTOR_SIZE` | `0x1000` | 每個 OTA 項目槽位為 4 KB |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | 位於開機載入程式結尾之後、分割區表（`0xC000`）之前 |
| `BACKUP_MAGIC_OFFSET` | `0x40` | 儲存在 `OTADATA_BACKUP_OFFSET + 0x40` |
| `BACKUP_MAGIC` | `0xAA55AA55` | 標記值 |

> ⚠️ 出廠 `sdkconfig` 必須設定 **`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`**。`esp_flash_erase_region()` 的目標是位於第一個分割區之前的 `0xB000`。ESP-IDF 預設會中止此類呼叫（`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ABORTS`）。出廠應用程式是刻意賦予特殊權限的救援工具。

#### `boot_partition(label)` 與 `action_boot_partition(label)`

`boot_partition()` 會依序呼叫 `esp_partition_find_first()` → `esp_ota_set_boot_partition()` → `esp_restart()`。`action_boot_partition()` 為其加上狀態顯示，並處理找不到分割區的錯誤情況。

---

### 顯示系統

#### `st7262.c` — RGB 並列顯示驅動程式

`st7262.c` 是共用 `hardware/drivers_video_rgb/disp_st7262` 元件的薄封裝層（請參見 [display_rgb_drivers.md](display_rgb_drivers.md)）。此整合的主要特性如下：

- **16 位元 RGB 並列匯流排**——16 條資料 GPIO 線，以及 HSYNC / VSYNC / DE / PCLK / 背光
- **必須使用 PSRAM 畫面緩衝區**（`fb_in_psram = true`）——RGB 面板控制器會透過 DMA 持續從 PSRAM 擷取像素；`esp_lcd_panel_draw_bitmap()` 則將資料複製到該緩衝區
- **原生橫向方向**——`DISP_ST7262_ORIENTATION_LANDSCAPE` 只是直接傳遞，不進行 `swap_xy` / `mirror`。這與 `esp32s3_4827s043c` 不同，後者的面板實體安裝旋轉了 90°，需要驅動程式修正方向
- **在 `st7262_flush()` 中交換位元組**——`gfx.c` 以 SPI 大端序 RGB565 儲存像素（所有主機板共用的慣例）。RGB 並列匯流排則需要原生 RGB565。`st7262_flush()` 在呼叫 `esp_lcd_panel_draw_bitmap()` 前，會將每個像素交換到本機的 `scratch[SCREEN_WIDTH]` 緩衝區。使用暫存緩衝區而非原地交換，可避免多列填滿操作發生損毀；這類操作會在連續多次 `st7262_flush()` 呼叫之間，由 `gfx_hline()` / `gfx_fill_rect()` 重複使用同一條線緩衝區

```mermaid
sequenceDiagram
    participant GFX as gfx.c（呼叫端）
    participant FLUSH as st7262_flush()
    participant SCRATCH as scratch[SCREEN_WIDTH]
    participant DRAW as esp_lcd_panel_draw_bitmap()
    participant PSRAM as PSRAM 畫面緩衝區

    GFX->>FLUSH: data[] 大端序 RGB565、像素數量
    FLUSH->>SCRATCH: 將每個像素交換為原生 RGB565
    FLUSH->>DRAW: (x0, y0, x1+1, y1+1, scratch)
    DRAW->>PSRAM: 將像素複製到畫面緩衝區域
    Note over PSRAM: RGB 面板 DMA 持續讀取 → 顯示器
```

#### `gfx.c` — 軟體繪圖層

`gfx.c` 在面板驅動程式之上提供所有繪圖基本圖元。所有水平填滿操作都重複使用單一靜態的 `line_buf[SCREEN_WIDTH]`，以避免逐列配置記憶體。

| 函式 | 說明 |
|---|---|
| `gfx_init()` | 無操作（快照完全是隨需執行） |
| `gfx_clear(color)` | 使用行緩衝區水平掃描進行全螢幕填滿 |
| `gfx_draw_char(x,y,c,fg,bg)` | 12×24 點陣字型字元（裁剪至螢幕邊界） |
| `gfx_draw_string(x,y,str,fg,bg)` | 透過重複呼叫 `gfx_draw_char()` 繪製以 Null 結尾的字串 |
| `gfx_hline(x,y,w,color)` | 水平線 — 一次 `gfx_flush()` 呼叫 |
| `gfx_vline(x,y,h,color)` | 垂直線 — 每列一次 `gfx_flush()` |
| `gfx_rect(x,y,w,h,color)` | 透過四次畫線呼叫繪製矩形外框 |
| `gfx_fill_rect(x,y,w,h,color)` | 透過水平線掃描填滿矩形 |
| `gfx_snapshot_begin(path)` | 開啟快照檔案、寫入 8 位元組標頭，並預先填入零 |
| `gfx_snapshot_end()` | 關閉快照檔案 |
| `snap_write(...)` | 將像素資料導向快照檔案中正確的位元組偏移 |

所有繪圖呼叫都會匯流至內部的 `gfx_flush()` 封裝函式，該函式會呼叫 `st7262_flush()`，且在快照啟用時也會呼叫 `snap_write()`。

---

### 輸入系統

三種輸入來源最後都匯聚到同一個 `dispatch_button(button_id_t)` 呼叫：

```mermaid
flowchart LR
    ENC["旋轉編碼器\nencoder_read()"]
    PHY["實體按鈕\nbutton_wait_press(100 ms)"]
    TCH["觸控\ntouch_read()"]
    HIT["touch_hint_hit_test(x, y)"]
    DISP["dispatch_button()"]
    UP["menu_move(-1)"]
    DOWN["menu_move(+1)"]
    EXEC["execute_selected_action()"]

    ENC -->|"點擊數 > 0 → BTN_1"| DISP
    ENC -->|"點擊數 < 0 → BTN_2"| DISP
    PHY --> DISP
    TCH --> HIT
    HIT -->|"BTN_1 / BTN_2 / BTN_3"| DISP
    DISP -->|BTN_1| UP
    DISP -->|BTN_2| DOWN
    DISP -->|BTN_3| EXEC
```

#### `touch.c` — GT911 電容式觸控

此模組封裝共用的 `touch_gt911` 元件（請參見 [touch_drivers.md](touch_drivers.md)）與 `bus_i2c`。GT911 會從內部組態暫存器回報其 `x_max` / `y_max`。在此主機板上，這些數值與實體面板解析度**並不一致**（在實際硬體上測得約 468×253）。原始座標會在 `touch_read()` 中重新縮放：

```c
pt.x = (int)data.x * SCREEN_WIDTH  / touch_gt911_get_x_max();
pt.y = (int)data.y * SCREEN_HEIGHT / touch_gt911_get_y_max();
```

#### `touch_hint_hit_test(x, y)` — 虛擬按鈕觸控區域

三個虛擬按鈕繪製在 `BTN_HINT_CX1`、`BTN_HINT_CX2` 與 `BTN_HINT_CX3`（集中在畫面水平中心附近）。觸控判定區涵蓋整個提示列的高度。欄位邊界使用**相鄰按鈕中心之間的中點**——而不是把畫面寬度三等分——因為在圖示全部集中在中心附近的寬幅橫向畫布上，若採三等分會把錯誤的觸控欄位對應到按鈕：

```c
int boundary_1_2 = (BTN_HINT_CX1 + BTN_HINT_CX2) / 2;
int boundary_2_3 = (BTN_HINT_CX2 + BTN_HINT_CX3) / 2;
```

#### `buttons.c` — 實體按鈕驅動程式

在執行期用 `GPIO_IS_VALID_GPIO()` 計算出合併後的 GPIO 引腳遮罩。若三個按鈕引腳都是 `GPIO_NUM_NC`，遮罩值即為 `0`，`buttons_init()` 會直接返回，不設定任何 GPIO。之後 `button_wait_press()` 在每個輪詢週期都會逾時，只會為主迴圈加上已約定的逾時延遲。

#### `encoder.c` — PCNT 旋轉編碼器

在建立 PCNT 單元之前，會先檢查兩個編碼器引腳是否為 `GPIO_NUM_NC`。若有設定，則使用完整的正交解碼（`PULSES_PER_DETENT = 4`），並在每次讀取後清除硬體計數器。主迴圈中 100 ms 的 `button_wait_press()` 逾時時間，即為有效的編碼器輪詢間隔。

#### `buzzer.c` — 軟體翻轉（Bit-Bang）蜂鳴器

在 `buzzer_init()` 與 `buzzer_beep_short()` 中都會檢查 `GPIO_NUM_NC`。若有設定，則用 `esp_rom_delay_us()` 產生 2700 Hz、持續 40 ms 的方波——不需要 LEDC/PWM 週邊。

---

### SD 卡管理

#### `sdcard.c` — SPI SD 卡

透過 `esp_vfs_fat_sdspi_mount()` 掛載到 `/sdcard`。SPI 匯流排只初始化一次，並在掛載／卸載的週期之間保持作用中——在共用匯流排的開發板上，釋放後再重新初始化可能會干擾顯示器的 SPI 匯流排。卸載時會把 `card` 指標設為 `NULL`，以便換卡後能乾淨地重新掛載。

**出廠應用程式所管理的檔案：**

| 路徑 | 用途 |
|---|---|
| `/sdcard/esp3dfw.bin` | 要燒錄的主韌體映像檔 |
| `/sdcard/esp3dfw.ok` | 韌體燒錄成功後，由 `.bin` 重新命名而來 |
| `/sdcard/esp3dfw.bad` | 韌體燒錄失敗後，由 `.bin` 重新命名而來 |
| `/sdcard/ui_resources.bin` | UI 資源分割區映像檔 |
| `/sdcard/ui_resources.ok` | 資源燒錄成功後，由 `.bin` 重新命名而來 |
| `/sdcard/ui_resources.bad` | 資源燒錄失敗後，由 `.bin` 重新命名而來 |
| `/sdcard/snap###.raw` | 畫面快照（選用，`ENABLE_SNAPSHOT`） |

`probe_sd_files()` 會掛載、檢查這兩個檔案是否存在，然後卸載。由此產生的 `sd_has_fw` 與 `sd_has_res` 旗標，會驅動選單標題列中的 SD 指示行。

---

### 選單系統

選單是 `menu_item_t` 項目的平坦串列，搭配立即模式（immediate-mode）的高亮游標。沒有任何保留的元件狀態。

```mermaid
classDiagram
    class menu_item_t {
        +const char* label
        +menu_action_t action
        +uint16_t color
    }

    class menu_action_t {
        <<enumeration>>
        MENU_ACTION_BOOT_APP0
        MENU_ACTION_BOOT_APP1
        MENU_ACTION_SD_UPDATE_APP0
        MENU_ACTION_SD_UPDATE_APP1
        MENU_ACTION_SD_UPDATE_RES
    }

    menu_item_t --> menu_action_t
```

#### 畫面配置（邏輯畫布，在手寫板外殼中為直向）

```
┌──────────────────────────────────────┐  y=0
│       Recovery vX.Y.Z                │  Title  (CYAN)
│  ────────────────────────────────    │  y=40  separator
│  Active: app0                        │  y=45  active partition (YELLOW)
│  SD: FW  RES                         │  y=68  SD file indicators
│  ────────────────────────────────    │  y=88  separator
│  ┌──────────────────────────────┐    │  y=94  MENU_START_Y
│  │  Boot app0                   │    │        34 px per item
│  ├──────────────────────────────┤    │
│  │  SD -> app0   ◀ HIGHLIGHTED  │    │        selected item
│  ├──────────────────────────────┤    │
│  │  SD -> resources             │    │
│  └──────────────────────────────┘    │
│  ────────────────────────────────    │  STATUS_Y − 7  separator
│      Power off to cancel             │  STATUS_Y  footer / status message
│  ────────────────────────────────    │  BTN_HINT_BASE_Y  separator
│  [↑ circle]  [↓ circle]  [✓ circle] │  Virtual button hints
└──────────────────────────────────────┘  y=SCREEN_HEIGHT
```

選單項目會根據分割區偵測結果動態建立：

| 項目標籤 | 條件 |
|---|---|
| `Boot app0` | 永遠存在 |
| `Boot app1` | 僅在 Flash 中存在 `app1` 分割區時顯示 |
| `SD -> app0` | 永遠存在 |
| `SD -> app1` | 僅在 Flash 中存在 `app1` 分割區時顯示 |
| `SD -> resources` | 永遠存在 |

---

### SD 更新動作

#### `action_sd_update(target_label)` — 韌體燒錄流程

```mermaid
flowchart TD
    A["依標籤尋找分割區"] --> B{"找到分割區？"}
    B -- 否 --> ERR1["show_status: 找不到分割區"]
    B -- 是 --> C["sdcard_mount()"]
    C --> D{"已掛載？"}
    D -- 否 --> ERR2["show_status: 沒有 SD 卡！"]
    D -- 是 --> E["fopen /sdcard/esp3dfw.bin"]
    E --> F{"檔案存在？"}
    F -- 否 --> ERR3["show_status: SD 卡上沒有 esp3dfw.bin！"]
    F -- 是 --> G["fseek → 取得檔案大小"]
    G --> H{"有效大小\n> 0 且 ≤ 分割區大小？"}
    H -- 否 --> ERR4["show_status: 韌體大小無效！"]
    H -- 是 --> I["draw_flashing_screen()"]
    I --> J["esp_ota_begin()"]
    J --> K{"OTA 開始成功？"}
    K -- 否 --> ERR5["show_status: OTA 開始失敗！"]
    K -- 是 --> L["讀取／寫入迴圈：每次 1 KB\ndraw_progress(percent)"]
    L --> M{"所有位元組都已寫入？"}
    M -- 否 --> L
    M -- 是 --> N["esp_ota_end()"]
    N --> O["esp_ota_set_boot_partition()"]
    O --> P{"全部成功？"}
    P -- 否 --> FAIL["rename → .bad\ndraw_result(false)\nprobe_sd_files / draw_menu"]
    P -- 是 --> OK["rename → .ok\ndraw_result(true)\nesp_restart()"]
```

#### `action_sd_update_res()` — 資源燒錄

結構相同，但目標為 `ui_resources` 資料分割區，使用 `esp_partition_erase_range()` + `esp_partition_write()` 而非 OTA API。在抹除之前，它會先讀取並記錄選用的 16 位元組建置標頭（魔術數字 `ESP3` + 由 `generate_resources.py` 寫入的 12 字元變體字串），以便在不造成破壞性副作用的情況下，提早偵測到變體不匹配。

---

### 快照系統（選用 — `ENABLE_SNAPSHOT`）

啟用時，**GPIO0（BOOT 按鈕）**會作為快照觸發源。此引腳在 ESP32-S3 模組上永遠可用，與電路板上週邊零件的焊接配置無關。

**原始檔案格式：**

| 位元組 | 內容 |
|---|---|
| 0–3 | `SCREEN_WIDTH`，以小端序 `uint32_t` 表示 |
| 4–7 | `SCREEN_HEIGHT`，以小端序 `uint32_t` 表示 |
| 8 … 結尾 | 原始 RGB565 像素，原生位元組序，列優先（row-major） |

**擷取機制：**`gfx_snapshot_begin()` 會開啟輸出檔案、寫入 8 位元組標頭，並將像素區域預先填為零。接著呼叫端執行**全螢幕重繪**——每一次 `gfx_flush()` 呼叫都會將像素資料同時送往顯示器與 `snap_write()`。`snap_write()` 會將 `gfx.c` 內部使用的大端序位元組慣例反轉回原生 RGB565，再寫入每一列對應的正確檔案偏移位置。

```mermaid
sequenceDiagram
    participant GPIO0 as GPIO0（BOOT 按鈕）
    participant CHECK as snapshot_check()
    participant SNAP as snapshot_take()
    participant SD as SD 卡
    participant GFX as gfx.c（所有繪圖呼叫）
    participant DISP as 顯示器

    GPIO0->>CHECK: level == 0（已按下）
    CHECK->>CHECK: 50 ms 去抖動
    CHECK->>SNAP: 呼叫 snapshot_take()
    SNAP->>SD: sdcard_mount()
    SNAP->>GFX: gfx_snapshot_begin("/sdcard/snap###.raw")
    Note over GFX: 檔案已開啟、已寫入 8 位元組標頭、已預先填入零值
    SNAP->>GFX: 完整重繪（draw_menu 或 draw_flashing_screen + draw_progress）
    GFX->>DISP: 每個區域呼叫 st7262_flush()
    GFX->>SD: 每個區域呼叫 snap_write()（反轉位元組序、fseek 至該列偏移、fwrite）
    SNAP->>GFX: gfx_snapshot_end()
    Note over SD: 檔案已關閉 - s_snapshot_count++
    CHECK->>CHECK: 等待 GPIO0 放開 + 50 ms 去抖動
```

可使用主機板隨附的 `snap2png.py` 工具將快照轉換為 PNG（例如 `boards/esp32s3_8048s070c/Factory/tools/raw2png/snap2png.py`）。

---

### 日誌系統

`factory_log.h` 提供獨立於 `sdkconfig` 日誌等級的雙層日誌開關：

| 巨集／呼叫 | `FACTORY_LOG_LEVEL == 1` | `FACTORY_LOG_LEVEL == 0` |
|---|---|---|
| `FACTORY_LOGD(tag, fmt, …)` | → `ESP_LOGI()` | → 空的 `do {} while(0)` |
| `ESP_LOGE` / `ESP_LOGW` | 永遠啟用 | 永遠啟用 |
| `factory_log_silence_sd_stack()` | 在執行期將 8 個 SD/FAT 標籤靜音 | 在執行期將 8 個 SD/FAT 標籤靜音 |

`FACTORY_LOG_LEVEL` 由 `Factory/CMakeLists.txt` 中的 `ENABLE_FACTORY_DEBUG_LOG` 於編譯期設定。在 `app_main()` 之前輸出的 ESP-IDF 內部日誌（啟動橫幅、分割區掃描、flash 驅動程式初始化）會透過 `sdkconfig.prod_log` 個別靜音；關閉偵錯日誌時，`cmake/targets.cmake` 會套用此設定——由於這些日誌在 `app_main()` 執行前便已觸發，因此無法在執行期加以控制。

如需主韌體的日誌模式，請參閱 [esp3d_log_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md)。

---

## 資料流程圖

### 韌體燒錄資料路徑

```mermaid
flowchart LR
    subgraph SD_Card["SD 卡  (SPI VFS)"]
        BIN["/sdcard/esp3dfw.bin\n二進位讀取 · 每次 1 KB"]
    end
    subgraph CPU_Buf["CPU  (堆疊緩衝區)"]
        BUF["uint8_t buf[1024]"]
    end
    subgraph Flash["內部 Flash"]
        OTA_PART["app0 / app1\nOTA 分割區"]
    end
    BIN -->|fread| BUF
    BUF -->|esp_ota_write| OTA_PART
    OTA_PART -.->|"esp_ota_set_boot_partition + esp_restart()"| OTA_PART
```

### 顯示器像素資料路徑

```mermaid
flowchart LR
    subgraph GFX_Layer["gfx.c"]
        LB["line_buf[SCREEN_WIDTH]\nstatic · 大端序 RGB565"]
    end
    subgraph ST7262_Layer["st7262.c · st7262_flush()"]
        SCR["scratch[SCREEN_WIDTH]\n位元組交換後的原生 RGB565"]
        DRAW["esp_lcd_panel_draw_bitmap()"]
    end
    subgraph PSRAM_FB["PSRAM"]
        FB["RGB 面板幀緩衝區\n持續 DMA 至 LCD"]
    end
    LB -->|"gfx_flush() 傳遞指標"| SCR
    SCR -->|"(v >> 8) | (v << 8) 逐像素"| SCR
    SCR --> DRAW
    DRAW --> FB
```

### 觸控座標對應

```mermaid
flowchart LR
    subgraph GT911_HW["GT911 硬體"]
        RAW["原始 x / y\n0..x_max / 0..y_max\n(裝置回報約 468 × 253)"]
    end
    subgraph TOUCH_C["touch.c"]
        SCALE["x = raw_x × SCREEN_WIDTH  / x_max\ny = raw_y × SCREEN_HEIGHT / y_max"]
    end
    subgraph MAIN_C["main.c"]
        HIT["touch_hint_hit_test(x, y)\n→ BTN_1 / BTN_2 / BTN_3 / BTN_NONE"]
    end
    RAW --> SCALE
    SCALE --> HIT
```

---

## 建置與設定

### CMake 功能旗標（`Factory/CMakeLists.txt`）

| 旗標 | 效果 |
|---|---|
| `ENABLE_FACTORY_DEBUG_LOG` | `FACTORY_LOG_LEVEL=1`；將 sdkconfig 的記錄上限提升至 `INFO` |
| `ENABLE_SNAPSHOT` | 新增由 GPIO0 觸發、將螢幕畫面儲存至 SD 卡的功能 |
| `ENABLE_CUSTOM_BOOT_LOADER` | 此電路板**未使用** |

### `sdkconfig` 需求

| 鍵 | 必要值 | 原因 |
|---|---|---|
| `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED` | `y` | `esp_flash_erase_region()` 的目標位址位於第一個分割區之前（`0xB000`） |
| `CONFIG_SPIRAM` | `y` | ST7262 RGB 面板必須使用 PSRAM 幀緩衝區（`fb_in_psram = true`） |

---

## 與其他模組的關係

| 模組 | 關係 |
|---|---|
| [esp32s3_8048s050c_bsp.md](esp32s3_8048s050c_bsp.md) | **兄弟模組**——同一電路板上主韌體的 BSP；共用 `hw_config.h`、`disp_st7262` 與 `touch_gt911`，但佔用不同的 flash 分割區 |
| [esp32s3_8048s043c_factory.md](esp32s3_8048s043c_factory.md) | **幾乎相同的兄弟模組**——4.3 吋變體採用相同的出廠測試架構（ST7262 + GT911、原生橫向） |
| [pibot_pendant_v1_0_factory_app.md](pibot_pendant_v1_0_factory_app.md) | **參考實作**——結構完全相同；僅在面板驅動（ILI9341 對 ST7262）、觸控控制器（XPT2046 對 GT911）與週邊零件配置上有所不同 |
| [esp32s3_8048s070c_factory_app.md](esp32s3_8048s070c_factory_app.md) | **兄弟模組**——7 吋變體採用相同的出廠測試模式 |
| [display_rgb_drivers.md](display_rgb_drivers.md) | **相依**——`st7262.c` 封裝了 `disp_st7262` 元件 |
| [touch_drivers.md](touch_drivers.md) | **相依**——`touch.c` 封裝了 `touch_gt911` 與 `bus_i2c` 元件 |
| [esp32s3_8048s050c_build_scripts.md](esp32s3_8048s050c_build_scripts.md) | **兄弟模組**——此電路板韌體變體的 Python 建置腳本 |

---

## 關鍵設計決策

### 沒有自訂開機程式（Bootloader）

帶有實體 BOOT/RESET 按鈕的開發板（例如 `pibot_pendant_v1_0`）會在自訂 bootloader hook 中偵測長按，以自主切換到 factory 分割區。ESP32S3-8048S050C 沒有這種按鈕，因此**只能**透過主韌體的 `[ESP444]FACTORY` 指令進入 factory 分割區，該指令會：

1. 將目前的 OTA 資料備份到 `OTADATA_BACKUP_OFFSET`
2. 呼叫 `esp_ota_set_boot_partition("factory")` + `esp_restart()`

`restore_otadata_from_backup()` 的邏輯在所有開發板上都相同，無論它們如何進入 factory 分割區。

### `gfx.c` 與 `st7262.c` 之間的雙重位元組交換

`gfx.c` 在本專案的所有 factory 應用程式中共用。它會執行一次 SPI 大端序（big-endian）位元組交換，以符合所有 SPI 連接面板（ILI9341、ST7796……）的原生像素預期。ST7262 的 RGB 並匯流排是唯一需要原生小端序（little-endian）RGB565 的面板類型，因此 `st7262.c` 在 `st7262_flush()` 中於本地反轉該交換——讓 `gfx.c` 在所有開發板變體之間保持不變。

### SD 選單項目永遠存在

無論 `probe_sd_files()` 在啟動時是否找到檔案，SD 更新選單項目一律會建立。SD 偵測只是盡力而為的檢查；使用者可能在開機後才插入 SD 卡。當執行動作時檔案不存在，`action_sd_update()` 與 `action_sd_update_res()` 會顯示清楚的錯誤狀態並返回，不會造成任何具破壞性的副作用。
