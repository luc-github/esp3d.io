---
title: "pibot_pendant_v1_0_factory_app_main"
---

# pibot_pendant_v1_0_factory_app_main

## 總覽

`pibot_pendant_v1_0_factory_app_main` 模組是 **PiBot Pendant v1.0 原廠救援應用程式的核心邏輯層**。它以獨立的 ESP-IDF 韌體映像形式執行，燒錄至 `factory` OTA 分割區，並提供一個完全獨立、自我完備的救援環境，其運作完全在主手控制器韌體之外。

當使用者在開機時按住 **BTN3**，客製化的開機載入程式會偵測到此次按壓，將 OTA 分割區表（`otadata`）備份到預留的快閃記憶體磁區，抹除使用中的 `otadata`（讓 ESP-IDF ROM 開機載入程式選取原廠分割區），然後執行軟體重置。接著原廠應用程式啟動，從備份還原 `otadata`，在 ILI9341 顯示器上繪製可導覽的功能表，並讓操作者可以啟動特定的 OTA 槽位，或直接從 microSD 卡燒錄新的韌體／UI 資源。

本模組是該救援環境的進入點與協調器。它掌管最上層的控制流程、功能表狀態機、所有繪圖呼叫，以及所有快閃記憶體寫入序列。

> **相關模組：**
> - 顯示器硬體抽象層 → [pibot_pendant_v1_0_factory_app_display.md](pibot_pendant_v1_0_factory_app_display.md)
> - 輸入週邊裝置（按鍵、編碼器、觸控、蜂鳴器）→ [pibot_pendant_v1_0_factory_app_input.md](pibot_pendant_v1_0_factory_app_input.md)
> - SD 卡儲存 → [pibot_pendant_v1_0_factory_app_storage.md](pibot_pendant_v1_0_factory_app_storage.md)
> - 觸發救援的開機載入程式掛鉤 → [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md)
> - 開發板支援套件（主韌體）→ [pibot_pendant_v1_0_bsp.md](pibot_pendant_v1_0_bsp.md)

---

## 架構

### 模組邊界

原廠救援應用程式與主手控制器韌體是**完全獨立的韌體映像**。它位於 `boards/pibot_pendant_v1_0/Factory/` 目錄樹中，並獨立建置。在執行階段，它與主韌體之間沒有任何共用的程式碼路徑。

```mermaid
graph TD
    subgraph Flash 配置
        BL["Bootloader\n0x0000"]
        PT["Partition Table\n0xC000"]
        NVS["NVS\n0xD000"]
        FACTORY["factory partition\n(Factory App)"]
        APP0["app0 / ota_0\n(Main Firmware)"]
        APP1["app1 / ota_1\n(Main Firmware - 8MB only)"]
        OTADATA["otadata\n0x10000"]
        BACKUP["Backup Sector\n0xB000 (pre-partition)"]
        UIRES["ui_resources\n(Custom Data Partition)"]
    end

    BL --> PT --> NVS
    PT --> FACTORY
    PT --> APP0
    PT --> APP1
    PT --> OTADATA
    PT --> UIRES
    BL -.-> BACKUP

    style FACTORY fill:#2a4a7a,color:#fff
    style BACKUP fill:#5a3030,color:#fff
    style OTADATA fill:#3a5a3a,color:#fff
```

### 內部模組結構

```mermaid
graph TD
    MAIN["main.c\n(pibot_pendant_v1_0_factory_app_main)\n- app_main、選單 FSM、OTA 動作"]

    subgraph 顯示層 - pibot_pendant_v1_0_factory_app_display
        GFX["gfx.c\n- 幀緩衝區、繪圖圖元、\n快照擷取"]
        ILI["ili9341.c\n- SPI 面板驅動程式、\nILI9341 初始化序列、flush"]
    end

    subgraph 輸入層 - pibot_pendant_v1_0_factory_app_input
        BTN["buttons.c\n- GPIO 輪詢、去抖動"]
        ENC["encoder.c\n- PCNT 正交解碼"]
        TCH["touch.c\n- FT6336U I2C 輪詢"]
        BUZ["buzzer.c\n- GPIO 音調產生"]
    end

    subgraph 儲存層 - pibot_pendant_v1_0_factory_app_storage
        SDC["sdcard.c\n- SPI+FAT VFS 掛載／卸載"]
    end

    MAIN --> GFX
    GFX --> ILI
    MAIN --> BTN
    MAIN --> ENC
    MAIN --> TCH
    MAIN --> BUZ
    MAIN --> SDC

    style MAIN fill:#2a4a7a,color:#fff
```

---

## 開機與復原交握

出廠復原生命週期在開機程式與出廠應用程式之間分為三個不同的階段。在修改任一端之前，務必先理解此交握流程。

```mermaid
sequenceDiagram
    participant User
    participant Bootloader as 自訂 Bootloader<br/>（hooks.c）
    participant ROM as ROM Bootloader
    participant Factory as 出廠應用程式<br/>（main.c）
    participant Flash as SPI Flash

    User->>Bootloader: 開機時按住 BTN3
    Bootloader->>Bootloader: 偵測 BTN3 按下（5 次取樣去彈跳）
    Bootloader->>Bootloader: beep_short()－確認回應
    Bootloader->>Flash: backup_and_erase_otadata()<br/>• 讀取 otadata 磁區 → 0xB000<br/>• 在 0xB040 寫入魔術值 0xAA55AA55<br/>• 抹除使用中的 otadata（0x10000）
    Bootloader->>Bootloader: beep_confirm()－成功
    Bootloader->>ROM: esp_rom_software_reset_system()
    ROM->>Factory: 開機進入出廠分割區<br/>（otadata 為空 → 選取出廠分割區）
    Factory->>Flash: restore_otadata_from_backup()<br/>• 檢查 0xB040 的魔術值<br/>• 從 0xB000 讀取項目<br/>• 寫回 0x10000<br/>• 抹除備份磁區
    Factory->>User: 顯示救援選單
    Note over Factory,User: 現在在任何時間點斷電<br/>都會回到正確的 OTA 槽位
```

> **安全保證：** `restore_otadata_from_backup()` 會作為 `app_main()` 中的第一個動作執行，早於任何硬體初始化。這確保了即使在進入救援模式後立即斷電，裝置仍會回到先前作用的 OTA 槽位。

---

## 元件參考

### `app_main` — 進入點與主迴圈

**檔案：** `boards/pibot_pendant_v1_0/Factory/main/main.c`

`app_main()` 是由 ESP-IDF 啟動任務呼叫的最頂層進入點。它會執行嚴格排序的初始化序列、建置選單，然後驅動事件迴圈。

#### 初始化順序

```mermaid
flowchart TD
    A["factory_log_silence_sd_stack()"] --> B["restore_otadata_from_backup()"]
    B --> C["ili9341_init() + ili9341_backlight(true)"]
    C --> D["gfx_init()"]
    D --> E["buttons_init()"]
    E --> F["encoder_init()"]
    F --> G["touch_init()"]
    G --> H["buzzer_init()"]
    H --> I["偵測分割區\n（app0 一律偵測，app1 若存在則偵測）"]
    I --> J["探測 SD 卡檔案\nprobe_sd_files()"]
    J --> K["建立 menu_items[]"]
    K --> L["draw_menu()"]
    L --> M["主事件迴圈"]

    style A fill:#3a3a5a,color:#fff
    style B fill:#5a3a3a,color:#fff
    style M fill:#2a4a2a,color:#fff
```

若 `ili9341_init()` 失敗,`app_main()` 會在 200 ms 的 UART 清空延遲之後呼叫 `abort()`——顯示器屬於硬性相依元件,沒有任何備用的繪圖渲染路徑。

#### 主事件迴圈

此迴圈會輪詢所有輸入來源,來源之間沒有任何 RTOS 阻塞(`button_wait_press` 上僅有短暫的 100 ms 逾時):

```mermaid
flowchart LR
    LOOP(["無限迴圈"]) --> SNAP["snapshot_check()\n僅限 ENABLE_SNAPSHOT"]
    SNAP --> ENC["encoder_read()\nenc>0 → menu_move(-1)\nenc<0 → menu_move(+1)"]
    ENC --> BTN["button_wait_press(100ms)\n→ dispatch_button()"]
    BTN --> TCH["touch_read()\n命中測試 → dispatch_button()"]
    TCH --> LOOP
```

觸控事件在呼叫 `dispatch_button()` 之前會先執行一連串的**視覺與聽覺回饋**：
1. `draw_button_hint_pressed(vbtn)` — 將圓形重新繪製為紫色
2. `buzzer_beep_short()` — 短促的一聲提示音
3. 80 ms 延遲
4. `draw_button_hints()` — 恢復為一般顏色
5. `dispatch_button(vbtn)` — 執行對應動作

---

### OTA 資料管理

#### `restore_otadata_from_backup`

讀取寫入至 `0xB000` 的 bootloader 備份，驗證位移 `0x40` 处的魔術數字 `0xAA55AA55`，將兩個 `otadata` 項目寫回 `0x10000` / `0x11000`，然後抹除該備份磁區，如此此後從這個 factory 分割區開機時就不會重複執行還原。

```c
// Flash layout used by this function — must match bootloader hooks.c EXACTLY
#define OTADATA_OFFSET          0x10000   // Live otadata sector 1
#define OTADATA_SECTOR_SIZE     0x1000    // 4 KB per sector
#define OTADATA_ENTRY_SIZE      32        // Bytes per otadata entry
#define OTADATA_BACKUP_OFFSET   0xB000    // Reserved backup sector (pre-partition)
#define BACKUP_MAGIC_OFFSET     0x40      // Magic word offset within backup sector
#define BACKUP_MAGIC            0xAA55AA55
```

> ⚠️ **移植注意事項：** `OTADATA_BACKUP_OFFSET` 必須同時滿足三項限制：
> 1. 位於 bootloader 結束之後（此開發板約為 0x5980）
> 2. 位於分割區表格之前（`CONFIG_PARTITION_TABLE_OFFSET = 0xC000`）
> 3. 4 KB 對齊
>
> 必須在出廠 `sdkconfig` 中設定 `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`，因為 `esp_flash_erase_region()` 鎖定的位址低於第一個分割區。

#### `boot_partition`

使用 `esp_partition_find_first()` 查詢要求的分割區標籤，透過 `esp_ota_set_boot_partition()` 將其設為開機分割區，然後呼叫 `esp_restart()`。若失敗，則以錯誤狀態重新繪製選單。

---

### 選單系統

#### 資料模型

```c
typedef struct {
    const char   *label;      // Display text
    menu_action_t action;     // BOOT_APP0 | BOOT_APP1 | SD_UPDATE_APP0 | SD_UPDATE_APP1 | SD_UPDATE_RES
    uint16_t      color;      // RGB565 text colour when not selected
} menu_item_t;

static menu_item_t menu_items[MENU_MAX_ITEMS];  // Up to 8 entries
static int menu_count    = 0;                   // Populated entries
static int menu_selected = 0;                   // Highlighted index
```

選單項目一律由同一組項目構成;只有偵測到分割區時,才會出現 `app1` 項目:

| 項目標籤 | 動作列舉 | 顯示時機 |
|---|---|---|
| `Boot app0` | `MENU_ACTION_BOOT_APP0` | 一律顯示 |
| `Boot app1` | `MENU_ACTION_BOOT_APP1` | `has_app1 == true` |
| `SD -> app0` | `MENU_ACTION_SD_UPDATE_APP0` | 一律顯示 |
| `SD -> app1` | `MENU_ACTION_SD_UPDATE_APP1` | `has_app1 == true` |
| `SD -> resources` | `MENU_ACTION_SD_UPDATE_RES` | 一律顯示 |

#### 選單導覽函式

| 函式 | 說明 |
|---|---|
| `menu_move(direction)` | 將選取移動 `±1`,在邊界處循環 |
| `menu_select(index)` | 設定 `menu_selected`,清除狀態,只重繪舊項目與新項目 |
| `dispatch_button(btn)` | BTN1 → `menu_move(-1)`、BTN2 → `menu_move(+1)`、BTN3 → `execute_selected_action()` |
| `execute_selected_action()` | 依據 `menu_items[menu_selected].action` 進行分支,並呼叫對應的動作 |

---

### 渲染系統

渲染系統採用**直接掃描線推送**的方式:圖形基元將像素資料計算到小型堆疊緩衝區,並透過 SPI 立即寫入 ILI9341。RAM 中沒有保留的 LVGL 場景圖形樹,也沒有全螢幕幀緩衝區。

#### 螢幕版面配置

```
┌──────────────────────────────────────┐  y=0
│  PiBot Recovery vX.X.X              │  y=10  (title, centered)
│  ─────────────────────────────────  │  y=30  (separator line)
│  Active: app0                        │  y=40  (active OTA slot)
│  SD: FW RES                          │  y=61  (SD file indicators)
│  ─────────────────────────────────  │  y=78  (separator line)
│  [ Boot app0             ]           │  y=83  (menu item 0, MENU_START_Y)
│  > SD -> app0            <           │  y=113 (selected item, highlighted)
│  [ SD -> resources       ]           │  y=143 (menu item 2)
│  ─────────────────────────────────  │  STATUS_Y-5
│  Power off to cancel                 │  STATUS_Y  (footer / status message)
│══════════════════════════════════════│  BTN_HINT_BASE_Y (separator line)
│   ↑          ↓          ✓           │  BTN_HINT_CY  (button circles)
└──────────────────────────────────────┘  y=SCREEN_HEIGHT
```

#### 繪圖函式

| 函式 | 繪製內容 |
|---|---|
| `draw_header()` | 將螢幕清除為黑色、白色邊框、標題字串、第一條分隔線 |
| `draw_menu()` | 全螢幕重繪：頁首 + OTA 資訊 + SD 指示燈 + 所有項目 + 頁尾 + 提示列 |
| `draw_menu_item(index)` | 單一項目：清除該區域、若已選取則繪製高亮框、以正確顏色繪製標籤 |
| `draw_sd_indicators()` | `SD:` 標籤 + 若偵測到 SD 卡上有檔案，則顯示 `FW`（綠色）及／或 `RES`（青色） |
| `draw_footer_zone()` | 狀態訊息或預設的「斷電即可取消」文字，置中顯示 |
| `draw_flashing_screen()` | 頁首 + 「燒錄中…」標題 + 「請勿斷電！」警告 |
| `draw_progress(percent)` | 置中的進度條外框 + 依比例填充 + 百分比文字 |
| `draw_result(success, msg)` | 成功（綠色 `msg`）或失敗（紅色「失敗！請重新斷電。」），顯示於下方區域 |
| `draw_button_hints()` | 分隔線 + 提示列中的三個圓形圖示按鈕 |
| `draw_button_hint_at(cx, cy, btn, color)` | 在指定像素位置繪製一個雙線圓圈 + 置中的圖示 |
| `draw_button_hint_pressed(btn)` | 將其中一個按鈕重新著色為 `BTN_PRESSED_COLOR`（紫色），以提供按壓回饋 |

#### 基本圖形繪製

圖示是直接透過 `gfx_hline()` 呼叫繪製的（不使用字型或點陣圖查詢）。所有圖示函式都以 `(cx, cy)` 作為圖示中心，設計上可容納於半徑 20 的圓形之內：

```mermaid
graph LR
    CIRCLE["draw_circle(cx,cy,r,color)\n中點演算法\n雙筆觸輪廓"]
    UP["draw_up_arrow(cx,cy,color)\n7 行箭頭 + 10 行箭幹"]
    DOWN["draw_down_arrow(cx,cy,color)\n10 行箭幹 + 7 行箭頭"]
    CHECK["draw_check_mark(cx,cy,color)\n×2 縮放、3px 粗、交接行"]
    HINT["draw_button_hint_at()\n圓形 + 圖示組合"]

    CIRCLE --> HINT
    UP --> HINT
    DOWN --> HINT
    CHECK --> HINT
```

#### 狀態 / 頁尾管理

```c
static char     last_status_msg[40] = "";
static uint16_t last_status_color   = 0;
```

- `show_status(msg, color)` — 儲存訊息，只重新繪製頁尾區域
- `clear_status()` — 清除訊息，還原為「Power off to cancel」預設值
- `draw_footer_zone()` — 由 `last_status_msg` 驅動的可重複執行重繪

---

### SD 檔案偵測

`probe_sd_files()` 會掛載 SD 卡，檢查是否存在 `esp3dfw.bin` 與 `ui_resources.bin`，然後卸載。其結果（`sd_has_fw`、`sd_has_res`）為模組層級的布林值，供 `draw_sd_indicators()` 使用。

```
/sdcard/
├── esp3dfw.bin          ← detected → sd_has_fw = true
├── esp3dfw.ok           ← renamed from esp3dfw.bin on successful flash
├── esp3dfw.bad          ← renamed from esp3dfw.bin on failed flash
├── ui_resources.bin     ← detected → sd_has_res = true
├── ui_resources.ok      ← renamed on successful flash
└── ui_resources.bad     ← renamed on failed flash
```

SD 更新選單項目**一律會顯示**,不受檔案偵測影響。偵測只影響 `y=61` 的指示行。操作者可以在進入 recovery 之後再插入 SD 卡,並立即使用這些項目。

---

### 韌體燒錄動作 — `action_sd_update`

使用 ESP-IDF OTA API(`esp_ota_begin` / `esp_ota_write` / `esp_ota_end`),將 `esp3dfw.bin` 從 SD 燒錄到目標 OTA 分割區。

```mermaid
flowchart TD
    A["尋找目標分割區\nesp_partition_find_first()"] --> B["掛載 SD 卡\nsdcard_mount()"]
    B --> C["fopen('/sdcard/esp3dfw.bin')"]
    C --> D["驗證大小\n0 < size <= 分割區大小"]
    D --> E["draw_flashing_screen()"]
    E --> F["esp_ota_begin(update_part, fw_size)"]
    F --> G{{"讀取 1KB 區塊\nfread(buf, 1024)"}}
    G --> H["esp_ota_write(ota_handle, buf, len)"]
    H --> I["draw_progress(percent)"]
    I -->|還有更多資料| G
    I -->|全部寫入完成| J["esp_ota_end(ota_handle)"]
    J --> K["esp_ota_set_boot_partition(update_part)"]
    K --> L["draw_result(true, 'Success! Rebooting...')"]
    L --> M["重新命名 → esp3dfw.ok\nsdcard_unmount()\n延遲 2 秒\nesp_restart()"]

    B -->|失敗| ERR["show_status 錯誤\nreturn"]
    C -->|失敗| ERR
    D -->|失敗| ERR
    F -->|失敗| ERR2["show_status 錯誤\nreturn"]
    H -->|失敗| FAIL_FLAG["ok = false\nbreak"]
    J -->|失敗| FAIL_FLAG
    K -->|失敗| FAIL_FLAG
    FAIL_FLAG --> FAIL["esp_ota_abort()\ndraw_result(false)\n重新命名 → esp3dfw.bad\n3 秒延遲\ndraw_menu()"]
```

1 KB 讀寫區塊是堆疊緩衝區——熱路徑中不需要堆積（heap）配置。

---

### 資源燒錄動作 — `action_sd_update_res`

使用直接分割區 API（`esp_partition_erase_range` + `esp_partition_write`），將 `ui_resources.bin` 從 SD 卡燒錄到 `ui_resources` 自訂資料分割區。由於這不是應用程式分割區，因此不使用 OTA API。

與 `action_sd_update` 的主要差異：
- 在檔案偏移 0 處讀取 16 位元組的建置標頭（`ESP3` magic + 12 字元的變體字串），並在燒錄前將其記錄下來，以便及早偵測到變體不符的問題。
- 寫入前會使用 `esp_partition_erase_range()`（完整分割區抹除）。
- 目標分割區依名稱 `"ui_resources"` 與類型 `ESP_PARTITION_TYPE_DATA` 查詢。

```mermaid
flowchart TD
    A["尋找 'ui_resources' 資料分割區"] --> B["掛載 SD\nfopen('/sdcard/ui_resources.bin')"]
    B --> C["讀取 16 位元標頭\n若存在 'ESP3' 魔術值則記錄版本字串"]
    C --> D["驗證大小\n0 < size <= 分割區大小"]
    D --> E["draw_flashing_screen()"]
    E --> F["esp_partition_erase_range(res_part, 0, res_part->size)"]
    F --> G{{"讀取 1KB 區塊"}}
    G --> H["esp_partition_write(res_part, offset, buf, len)"]
    H --> I["draw_progress(percent)"]
    I -->|還有更多資料| G
    I -->|全部已寫入| J["draw_result(ok, 'Done! Rebooting...')"]
    J -->|成功| K["重新命名 → ui_resources.ok\nesp_restart()"]
    J -->|失敗| L["重新命名 → ui_resources.bad\n延遲 3 秒\ndraw_menu()"]
```

---

### 觸控點擊判定

虛擬按鈕列佔用螢幕底部 `BTN_HINT_H` 個像素。點擊判定區域刻意做得比繪製的圓圈更大：整個螢幕寬度被分成三個等寬的欄位，因此在下緣三分之一區域內的任何點擊都能正確被記錄。

```
Screen width (240 px)
┌──────────┬──────────┬──────────┐
│  x < 80  │ 80–159   │ x ≥ 160  │
│  BTN_1   │  BTN_2   │  BTN_3   │
│   (↑)    │   (↓)    │   (✓)    │
└──────────┴──────────┴──────────┘
  y ≥ BTN_HINT_BASE_Y only
```

`touch_hint_hit_test(x, y)` 在 `y < BTN_HINT_BASE_Y` 時會回傳 `BTN_NONE`（提示列上方的觸控會被此函式忽略，並回到選單流程，以保留日後觸控選取功能的支援）。

---

### 快照系統 — `ENABLE_SNAPSHOT`（選用）

以 `ENABLE_SNAPSHOT` 編譯後，在程式執行的任何時刻按下 **BOOT 按鈕（GPIO0）**，都會將原始截圖儲存到 SD 卡。

```mermaid
flowchart TD
    POLL["snapshot_check()\n由主迴圈與燒錄動作內部呼叫"] --> CHK{"GPIO0 == 0?"}
    CHK -->|否| DONE["return（非阻塞）"]
    CHK -->|是| DEB["50ms 去抖動\n重新檢查 GPIO0"]
    DEB -->|已放開| DONE
    DEB -->|仍為 0| MOUNT["sdcard_mount()\n尋找下一個 snap###.raw\n（首次呼叫時掃描既有檔案）"]
    MOUNT --> BEGIN["gfx_snapshot_begin('/sdcard/snap000.raw')\n• 寫入 8 位元組標頭：寬 + 高\n• 以零預填檔案內容"]
    BEGIN --> REDRAW["全螢幕重繪\ns_snap_in_flash==false → draw_menu()\ns_snap_in_flash==true  → draw_flashing_screen()\n                         + draw_progress(s_flash_last_percent)"]
    REDRAW --> END["gfx_snapshot_end()\nfclose、s_snap_file = NULL"]
    END --> WAIT["等待 GPIO0 釋放 + 50ms 去彈跳"]
    WAIT --> DONE
```

快照管線是透明的：`gfx_flush()` 會透過 `snap_write()` 將每一次 SPI 像素寫入鏡射到已開啟的快照檔案，而 `snap_write()` 會針對每個矩形區域（`x0,y0` → `x1,y1`）尋找正確的檔案偏移量，並寫入原生位序（native-endian）的 RGB565 像素。

**原始檔案格式：**
- 位元組 0–3：螢幕寬度（小端序 `uint32_t`）
- 位元組 4–7：螢幕高度（小端序 `uint32_t`）
- 位元組 8 起：列優先（row-major）的 RGB565 像素（原生位序），共 `width × height × 2` 位元組

使用 `boards/pibot_pendant_v1_0/Factory/tools/raw2png/snap2png.py` 可將 `.raw` 檔案轉換為 PNG 以便檢視。

---

### 記錄 —— `factory_log.h`

`FACTORY_LOGD` 巨集是由 `ENABLE_FACTORY_DEBUG_LOG` CMake 選項控制的編譯期開關：

```c
#if FACTORY_LOG_LEVEL        // 1 when ENABLE_FACTORY_DEBUG_LOG=ON, 0 otherwise
#define FACTORY_LOGD(tag, fmt, ...) ESP_LOGI(tag, fmt, ##__VA_ARGS__)
#else
#define FACTORY_LOGD(tag, fmt, ...) do {} while (0)  // Zero overhead in production
#endif
```

`factory_log_silence_sd_stack()` 會在 `app_main()` 中被呼叫為**第一個陳述式**。它在執行期靜音八個 ESP-IDF 內部驅動程式標籤(`sdmmc`、`vfs_fat_sdmmc`、`sdmmc_periph`、`sdmmc_req`、`sdmmc_common`、`fatfs`、`sdspi`、`sd_diskio`),以避免 SD 堆疊的雜訊輸出污染序列輸出,特別是在 sdkconfig 記錄上限提升到 INFO 的除錯版本中。

`ESP_LOGW` 與 `ESP_LOGE` **永遠不會被屏蔽**——無論 `FACTORY_LOG_LEVEL` 為何,它們一律會輸出。

---

## 資料流程摘要

```mermaid
flowchart LR
    subgraph Inputs
        BTN_HW["實體按鈕\nBTN1 / BTN2 / BTN3\nGPIO、低電位有效"]
        ENC_HW["旋轉編碼器\nPCNT 正交解碼"]
        TCH_HW["電容式觸控\nFT6336U 透過 I2C"]
        SD_HW["SD 卡\nSPI + FAT VFS"]
        SNAP_BTN["GPIO0（BOOT）\n快照觸發"]
    end

    subgraph "Factory App Main (此模組)"
        RESTORE["restore_otadata_from_backup()\napp_main 中的第一個動作"]
        DISPATCH["dispatch_button()\n統一的輸入處理常式"]
        MENU_FSM["選單 FSM\nmenu_move / menu_select\nexecute_selected_action"]
        OTA_FLASH["OTA 燒錄動作\naction_sd_update()\naction_sd_update_res()"]
        RENDER["繪圖渲染\ndraw_menu / draw_flashing_screen\ndraw_progress / draw_result"]
    end

    subgraph Outputs
        DISPLAY["ILI9341 顯示器\n240×320 RGB565 透過 SPI"]
        FLASH_OUT["SPI Flash\nOTA partitions\nui_resources partition\notadata sector"]
        BUZZER_OUT["Buzzer\nFeedback tone on touch"]
        SNAP_FILE["SD: snap###.raw\nScreenshot files"]
    end

    BTN_HW --> DISPATCH
    TCH_HW --> DISPATCH
    ENC_HW --> MENU_FSM
    DISPATCH --> MENU_FSM
    MENU_FSM --> OTA_FLASH
    MENU_FSM --> RENDER
    OTA_FLASH --> RENDER
    SD_HW --> OTA_FLASH
    RESTORE --> FLASH_OUT
    OTA_FLASH --> FLASH_OUT
    RENDER --> DISPLAY
    SNAP_BTN --> SNAP_FILE
    DISPATCH --> BUZZER_OUT
```

---

## 關鍵常數參考

| 常數 | 值 | 用途 |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | 執行中 OTA 資料的 flash 位址（sector 1） |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | Bootloader 備份 sector 位址 |
| `BACKUP_MAGIC` | `0xAA55AA55` | 用於驗證備份是否存在的標記值 |
| `FW_FILENAME` | `/sdcard/esp3dfw.bin` | 韌體更新的來源檔案 |
| `RES_FILENAME` | `/sdcard/ui_resources.bin` | 資源更新的來源檔案 |
| `MENU_START_Y` | `83` | 第一個選單項目的 Y 座標 |
| `MENU_ITEM_H` | `30` | 每個選單項目的高度（像素） |
| `STATUS_Y` | `SCREEN_HEIGHT − 25 − BTN_HINT_H` | 頁尾狀態訊息的 Y 位置 |
| `BTN_CIRCLE_R` | `20` | 按鈕提示圓形的半徑 |
| `BTN_HINT_H` | `49` | 按鈕提示列的總高度（像素） |
| `MENU_MAX_ITEMS` | `8` | 選單項目上限 |
| `BTN_HINT_CX1/CX2/CX3` | `45 / 120 / 195` | BTN1 / BTN2 / BTN3 的圓形 X 中心點 |

---

## 建置與燒錄

出廠應用程式與主韌體分開建置。燒錄相關工具位於 [pibot_pendant_v1_0_factory_app_tools](pibot_pendant_v1_0_factory_app_tools.md)。

```bash
# Build the factory app
idf.py -C boards/pibot_pendant_v1_0/Factory build

# Flash only factory partition + custom bootloader + partition table
python boards/pibot_pendant_v1_0/Factory/tools/flash_factory.py

# Flash everything (factory + main firmware + resources)
python boards/pibot_pendant_v1_0/Factory/tools/flash_all.py
```

**CMake 功能旗標**（於 `Factory/CMakeLists.txt` 中設定）：

| 旗標 | 效果 |
|---|---|
| `ENABLE_FACTORY_DEBUG_LOG` | 啟用 `FACTORY_LOGD` → `ESP_LOGI` 輸出（`FACTORY_LOG_LEVEL=1`） |
| `ENABLE_SNAPSHOT` | 透過 `snapshot_check()` 編入 GPIO0 截圖擷取功能 |

---

## 設計決策與限制

| 決策 | 理由 |
|---|---|
| `restore_otadata_from_backup()` 在任何硬體初始化之前執行 | 即使顯示器初始化失敗，也能確保安全斷電狀態 |
| 快閃讀寫區塊使用 1 KB 堆疊緩衝區 | 不配置 heap 記憶體；在工廠環境下 ESP32 heap 最糟的碎片化情況下仍然安全 |
| 無論檔案探測結果為何，SD 項目一律可見 | 操作者進入救援模式後才插入 SD 卡，也無需重新執行偵測 |
| 觸控命中目標為整個欄位寬度（80 px），而非繪製的圓形（40 px） | 在緊張操作下或手指未按準位置時，更容易精確點擊 |
| `button_wait_press(100ms)` 非阻塞逾時 | 保持編碼器輪詢的反應速度——更長的阻塞會遺失編碼器脈衝 |
| 燒錄後將來源檔案重新命名為 `.ok` / `.bad` | 讓操作者不需電腦即可區分已使用過的更新檔與全新更新檔 |
| 需要 `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` | 工廠應用程式會刻意寫入分割區前的區域；這是一支具特權的救援工具 |
| 執行期透過 `factory_log_silence_sd_stack()` 靜音 SD 訊息 | 除錯版本會將 sdkconfig 的記錄上限提升至 INFO，導致 SD 堆積輸出變得非常冗雜——靜音可讓工廠記錄輸出聚焦於救援邏輯 |
