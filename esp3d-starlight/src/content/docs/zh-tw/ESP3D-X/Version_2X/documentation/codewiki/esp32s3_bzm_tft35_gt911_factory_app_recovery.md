---
title: "esp32s3_bzm_tft35_gt911_factory_app_recovery"
---

# esp32s3_bzm_tft35_gt911_factory_app_recovery

**ESP32-S3 BZM TFT35 GT911** 開發板的還原分割區應用程式——搭載 GT911 電容式觸控螢幕的 320×480 直向面板。此模組包含核心還原邏輯（`main.c`）與編譯期除錯記錄閘門（`factory_log.h`）。它是 [`esp32s3_bzm_tft35_gt911_factory_app`](esp32s3_bzm_tft35_gt911_factory_app.md) 四個子模組之一。

還原應用程式提供可用觸控導覽的功能表，讓操作者可以：
- 直接啟動至 **app0** 或 **app1**
- 從 SD 卡將新的韌體映像檔（`esp3dfw.bin`）燒錄至 **app0** 或 **app1**
- 從 SD 卡將新的 UI 資源（`ui_resources.bin`）燒錄至 **ui_resources** 分割區

由於此開發板沒有實體按鈕或編碼器，導覽完全透過螢幕底部列中算繪的三個大型**虛擬觸控區域**（↑ / ↓ / ✓）來完成。

---

## 目錄

1. [模組架構](#1-模組架構)
2. [硬體環境](#2-硬體環境)
3. [進入點與啟動順序](#3-進入點與啟動流程)
4. [OTA 備份與還原機制](#4-ota-備份與還原機制)
5. [功能表系統](#5-選單系統)
6. [UI 版面配置與算繪](#6-ui-版面配置與繪製)
7. [輸入處理](#7-輸入處理)
8. [SD 卡更新流程](#8-sd-卡更新流程)
9. [快照功能（除錯）](#9-快照功能除錯)
10. [記錄系統](#10-日誌系統)
11. [關鍵常數與設定](#11-關鍵常數與設定)
12. [元件相依性對應圖](#12-元件相依性圖)

---

## 1. 模組架構

此還原模組是應用層的協調器。它依賴三個同階的兄弟模組，以及共用的 ESP-IDF API：

```mermaid
graph TD
    subgraph esp32s3_bzm_tft35_gt911_factory_app["esp32s3_bzm_tft35_gt911_factory_app（父層）"]
        RECOVERY["esp32s3_bzm_tft35_gt911_factory_app_recovery\n(main.c + factory_log.h)\n← 此模組"]
        DISPLAY["esp32s3_bzm_tft35_gt911_factory_app_display\n(st7796.c + gfx.c)"]
        INPUT["esp32s3_bzm_tft35_gt911_factory_app_input\n(buttons.c + encoder.c\n + touch.c / touch.h)"]
        TOOLS["esp32s3_bzm_tft35_gt911_factory_app_flash_tools\n(flash_all.py + flash_factory.py)"]
    end

    RECOVERY -->|"st7796_init/backlight/flush\ngfx_init/draw_*/gfx_snapshot_*"| DISPLAY
    RECOVERY -->|"buttons_init / button_wait_press\nencoder_init / encoder_read\ntouch_init / touch_read"| INPUT
    RECOVERY -->|"sdcard_mount / sdcard_unmount\nesp_ota_* / esp_flash_*\nesp_partition_*"| ESPIDF["ESP-IDF OTA 與 Flash API"]
    TOOLS -->|"透過 USB/UART\n燒錄出廠映像檔"| RECOVERY
```

### 子模組職責

| 模組 | 檔案 | 職責 |
|---|---|---|
| **recovery**（本模組） | `main.c`、`factory_log.h` | App 進入點、選單邏輯、OTA 備份／還原、SD 燒錄、觸控虛擬按鈕 |
| **display** | `st7796.c`、`gfx.c` | ST7796 SPI 初始化、像素繪製、畫面快照擷取 |
| **input** | `buttons.c`、`encoder.c`、`touch.c`、`touch.h` | 實體按鈕（無實際作用）、正交编码器（無實際作用）、GT911 電容式觸控 |
| **flash_tools** | `flash_all.py`、`flash_factory.py` | 透過 USB 燒錄 factory 分割區的 PC 端腳本 |

> 相關模組的詳細說明請參見 [esp32s3_bzm_tft35_gt911_factory_app_display.md](esp32s3_bzm_tft35_gt911_factory_app_display.md) 與 [esp32s3_bzm_tft35_gt911_factory_app_input.md](esp32s3_bzm_tft35_gt911_factory_app_input.md)。

---

## 2. 硬體環境

| 特性 | 詳細內容 |
|---|---|
| SoC | ESP32-S3 |
| 顯示器 | 3.5″ TFT、320×480 px、直向 |
| 顯示控制器 | ST7796，透過 SPI |
| 觸控控制器 | GT911 電容式多點觸控（I2C） |
| 實體按鈕 | **無** —— 全部為 `BUTTON_n_PIN = GPIO_NUM_NC` |
| 旋轉編碼器 | **無** —— `ENCODER_A/B_PIN = GPIO_NUM_NC` |
| 蜂鳴器 | 初始化中有；引腳可能為 NC |
| SD 卡 | 透過 `sdcard.c` 連接的 SPI microSD |
| 螢幕座標 | 原點在左上角；透過 `SCREEN_ROTATION` MADCTL 位元組設定旋轉 |

**關鍵影響：** 這塊板子的所有使用者互動路徑都走 GT911 觸控層。`buttons_init()` 與 `encoder_init()` 仍會被呼叫，只是為了跨板程式碼的相容性，但當引腳為 `GPIO_NUM_NC` 時兩者都會靜默跳過 GPIO 設定。

**版面縮放：** factory app 的版面相對於 240×320 參考板（pibot_pendant_v1_0 / esp32_2432s028r）放大 **×4/3**。例如：
- 字型大小：8×16 → 11×21 px
- 按鈕圓形半徑：20 → 27 px
- 選單項目高度：30 → 40 px

---

## 3. 進入點與啟動流程

recovery app 存放在 **factory** OTA 分割區中，由主韌體透過 `[ESP444]FACTORY` 指令（`esp444.cpp`）啟動。與其他板子不同，這塊板子**沒有自訂 bootloader 掛載點**（開機時沒有可長按的實體按鈕）。其 `CMakeLists.txt` 中未設定 `ENABLE_CUSTOM_BOOT_LOADER` 旗標。

```mermaid
sequenceDiagram
    participant MainFW as 主韌體
    participant ESP444 as esp444.cpp
    participant Boot as ESP-IDF 開機載入程式
    participant Recovery as app_main()

    MainFW->>ESP444: [ESP444]FACTORY 指令
    ESP444->>ESP444: 將 otadata 備份寫入 0xB000
    ESP444->>Boot: esp_ota_set_boot_partition("factory")
    ESP444->>Boot: esp_restart()
    Boot->>Recovery: 開機至 factory 分割區
    Recovery->>Recovery: factory_log_silence_sd_stack()
    Recovery->>Recovery: restore_otadata_from_backup()
    Recovery->>Recovery: st7796_init() + st7796_backlight(true)
    Recovery->>Recovery: gfx_init()
    Recovery->>Recovery: buttons_init() [此開發板上無作用]
    Recovery->>Recovery: encoder_init() [此開發板上無作用]
    Recovery->>Recovery: touch_init() [GT911 透過 I2C]
    Recovery->>Recovery: buzzer_init()
    Recovery->>Recovery: 偵測 app0 / app1 分割區
    Recovery->>Recovery: probe_sd_files()
    Recovery->>Recovery: draw_menu()
    Recovery->>Recovery: 進入主事件迴圈
```

### `app_main()` 逐步流程

1. **讓 SD log 安靜** — 在任何 SD 掛載操作之前先呼叫 `factory_log_silence_sd_stack()`。
2. **還原 otadata** — 呼叫 `restore_otadata_from_backup()` 來恢復原始的開機分割區後設資料。這可確保從救援程式內部斷電重啟後，會回到正確的 OTA 槽位，而不是 factory 分割區。
3. **顯示初始化** — `st7796_init()` 設定 SPI bus、將 MADCTL／pixel-format／gamma 初始化序列送至 ST7796 控制器，接著由 `st7796_backlight(true)` 開啟背光。失敗時中止（在 `abort()` 之前延遲 200 ms 以清空 UART）。
4. **GFX 初始化** — `gfx_init()`（輕量；snapshot 檔案狀態為隨需載入）。
5. **週邊初始化** — 按鈕、編碼器、觸控、蜂鳴器 — 若引腳為 `GPIO_NUM_NC`，全部皆為安全的 no-op。
6. **分割區探索** — `esp_partition_find_first()` 檢查是否存在 `app1`；設定 `has_app1`。
7. **選單建立** — 建構 `menu_items[]` 陣列：一律包含 `Boot app0`、`SD→app0`、`SD→resources`；若存在 `app1` 則再加入其對應項目。
8. **SD 探查** — `probe_sd_files()` 掛載／卸載 SD 以檢查 `esp3dfw.bin` 與 `ui_resources.bin`。
9. **繪製選單** — `draw_menu()` 繪製整個畫面。
10. **主迴圈** — 輪詢編碼器、按鈕（透過 `button_wait_press(100 ms)`）與觸控；並派發至 `dispatch_button()`。

---

## 4. OTA 備份與還原機制

### 背景

當主韌體執行 `[ESP444]FACTORY` 時，它會：
1. 將兩個作用中的 OTA data 項目（各 32 bytes）寫入**位於 flash 偏移 `0xB000` 的備份磁區**。
2. 在 `backup_offset + 0x40` 寫入 magic word `0xAA55AA55`。
3. 呼叫 `esp_ota_set_boot_partition("factory")` 並重新啟動。

救援程式會在**啟動時**、在任何使用者互動之前還原此備份，因此：
- 在救援過程中或之後**斷電重啟**，都會重新開回原本的 OTA 分割區。
- 從救援選單明確開機 app0/app1，則會在重新啟動前再次呼叫 `esp_ota_set_boot_partition()` — 這是一項獨立且刻意執行的操作。

### Flash 版面配置限制

```
0x0000  Bootloader
  ...
0xB000  ← OTADATA_BACKUP_OFFSET (must sit in this gap, 4 KB-aligned)
  ...
0xC000  Partition table (CONFIG_PARTITION_TABLE_OFFSET)
0xD000  NVS partition (first app partition)
  ...
0x10000 OTA data (OTADATA_OFFSET) — two consecutive 4 KB sectors
```

> **警告:** `esp_flash_erase_region(NULL, OTADATA_BACKUP_OFFSET, ...)` 指向的位址低於第一個分割區。ESP-IDF 預設會中止此操作(`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ABORTS`)。出廠版本的 `sdkconfig` **必須**設定 `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`。這是刻意為之——出廠應用程式是直接管理 flash 的特權救援工具。

> **移植注意事項:** 調整為其他開發板時,請依其分割區配置重新計算 `OTADATA_BACKUP_OFFSET`,並以相同的值同時更新本檔案與主韌體的 `esp444.cpp`。

### `restore_otadata_from_backup()` 流程

```mermaid
flowchart TD
    A([開始 restore_otadata_from_backup]) --> B{讀取魔術字\n位置 0xB000 + 0x40}
    B -- "≠ 0xAA55AA55\n或讀取錯誤" --> C[傳回 false\n沒有備份]
    B -- "== 0xAA55AA55" --> D[從 0xB000 讀取 2 × 32 位元組\n的 OTA 項目]
    D --> E{兩個項目\n是否全為 0xFF？}
    E -- 是 --> F[跳過還原\n跳至 clear_backup]
    E -- 否 --> G[抹除兩個 otadata 磁區\n0x10000 與 0x11000]
    G --> H[寫回非空白的項目]
    H --> F
    F --> I[清除備份扇區 0xB000]
    I --> J([返回 true])
```

---

## 5. 選單系統

### 資料結構

```c
typedef struct {
    const char *label;      // Display string
    menu_action_t action;   // One of MENU_ACTION_*
    uint16_t color;         // Foreground text color when not selected
} menu_item_t;
```

`menu_action_t` 的值：

| 常數 | 觸發的動作 |
|---|---|
| `MENU_ACTION_BOOT_APP0` | `action_boot_partition("app0")` |
| `MENU_ACTION_BOOT_APP1` | `action_boot_partition("app1")` |
| `MENU_ACTION_SD_UPDATE_APP0` | `action_sd_update("app0")` |
| `MENU_ACTION_SD_UPDATE_APP1` | `action_sd_update("app1")` |
| `MENU_ACTION_SD_UPDATE_RES` | `action_sd_update_res()` |

### 狀態與導覽

```mermaid
stateDiagram-v2
    [*] --> MenuIdle : draw_menu()

    MenuIdle --> MenuIdle : BTN_1／編碼器 CW\nmenu_move(-1)
    MenuIdle --> MenuIdle : BTN_2／編碼器 CCW\nmenu_move(+1)
    MenuIdle --> ActionRunning : BTN_3／觸控 OK\nexecute_selected_action()

    ActionRunning --> BootAction : BOOT_APP0／BOOT_APP1
    ActionRunning --> SDUpdate : SD_UPDATE_APP0／SD_UPDATE_APP1
    ActionRunning --> ResUpdate : SD_UPDATE_RES

    BootAction --> [*] : esp_restart()
    BootAction --> MenuIdle : 找不到分割區\ndraw_menu() + show_status()

    SDUpdate --> [*] : 燒錄成功 → esp_restart()
    SDUpdate --> MenuIdle : 燒錄失敗 → draw_menu()

    ResUpdate --> [*] : 燒錄成功 → esp_restart()
    ResUpdate --> MenuIdle : 燒錄失敗 → draw_menu()
```

### 導覽函式

| 函式 | 行為 |
|---|---|
| `menu_move(direction)` | 以循環方式調整 `menu_selected`；清除任何狀態訊息；重繪舊項目與新項目 |
| `menu_select(index)` | 設定 `menu_selected`；若有設定狀態則清除；僅重繪舊項目與新項目（部分更新） |
| `execute_selected_action()` | 透過對 `menu_items[menu_selected].action` 的 `switch` 派送到對應的動作函式 |
| `dispatch_button(btn)` | 將 BTN_1→上、BTN_2→下、BTN_3→執行進行對應；實體與觸控事件的統一進入點 |

---

## 6. UI 版面配置與繪製

### 螢幕區域分佈圖（320×480）

```
┌────────────────────────────────┐  y=0
│        Double border (2 px)    │
│   "Recovery <version>"         │  y=13
│────────────────────────────────│  y=40  (separator)
│   "Active: <ota_label>"        │  y=53
│   "SD: FW RES"  (indicators)   │  y=81
│────────────────────────────────│  y=104 (separator)
│                                │
│   Menu item 0  (highlighted)   │  y=111
│   Menu item 1                  │  y=151
│   Menu item 2                  │  y=191
│   Menu item 3                  │  y=231
│   Menu item 4                  │  y=271
│                                │
│────────────────────────────────│  STATUS_Y - 7
│   Status / "Power off..."      │  STATUS_Y
│────────────────────────────────│  BTN_HINT_BASE_Y
│  [↑ BTN_1]  [↓ BTN_2]  [✓ BTN_3]│  circle cy = BTN_HINT_CY
└────────────────────────────────┘  y=480
```

`STATUS_Y = SCREEN_HEIGHT - 33 - BTN_HINT_H`

`BTN_HINT_H = 2×27 + 9 = 63 px`

### 繪製函式

| 函式 | 繪製內容 |
|---|---|
| `draw_header()` | 清除螢幕、雙層邊框、標題字串、y=40 處的分隔線 |
| `draw_menu()` | 整個螢幕：頁首 + 作用中的 OTA 標籤 + SD 指示器 + 所有選單項目 + 頁尾 + 按鈕提示 |
| `draw_menu_item(index)` | 單一項目：填滿背景、選擇性的高亮框、標籤文字 |
| `draw_sd_indicators()` | "SD: FW RES"，各 token 使用不同顏色（FW=綠色、RES=青色） |
| `draw_footer_zone()` | 作用中的狀態訊息，或在未設定狀態時顯示灰色的 "Power off to cancel" |
| `draw_button_hints()` | 灰色分隔線 + 三個帶圖示的圓形虛擬按鈕 |
| `draw_button_hint_at(cx, cy, btn, color)` | 雙重外框圓形 + 方向箭頭或核取圖示 |
| `draw_button_hint_pressed(btn)` | 以紫色重新繪製該按鈕提示，作為短暫的按壓回饋 |
| `draw_flashing_screen()` | 頁首 + "Flashing…" 標題 + "Do NOT power off!" 警告 |
| `draw_progress(percent)` | 帶外框的進度條，內部以綠色填滿 + 百分比文字 |
| `draw_result(success, msg)` | "Success! Rebooting…"（綠色）或 "FAILED! Power cycle."（紅色） |
| `show_status(msg, color)` | 更新 `last_status_msg` / `last_status_color` 並重新繪製頁尾 |
| `clear_status()` | 清除 `last_status_msg` 並重新繪製頁尾 |

### 圖示繪製

圖示是以原始的 `gfx_hline()` 呼叫繪製——不使用任何字型或圖片資源，使這個出廠應用程式完全獨立，不依賴 `ui_resources` 分割區：

| 按鈕 | 圖示 | 構成方式 |
|---|---|---|
| BTN_1 (↑) | 向上箭頭 | 7 列逐漸變寬的三角形箭頭部 + 10 列、7 px 寬的柄部 |
| BTN_2 (↓) | 向下箭頭 | 10 列柄部 + 7 列逐漸收窄的三角形箭頭部 |
| BTN_3 (✓) | 核取符號 | 至頂點的短左臂 + 長右臂，粗 4 px |

圓形外框透過 `draw_circle()` 使用整數中點（Bresenham）演算法。每個按鈕會繪製雙重外框（半徑 `r` 與 `r-1`），以增加視覺份量。

### 顏色

| 符號 | RGB565 值 | 用途 |
|---|---|---|
| `MENU_HIGHLIGHT` | `RGB(0, 80, 160)` | 選取項目的背景框 |
| `MENU_HIGHLIGHT_TXT` | `RGB(80, 160, 255)` | 選取項目的文字 |
| `BTN_NAV_COLOR` | `RGB(100, 160, 255)` | 上／下按鈕的圓形外框 |
| `BTN_OK_COLOR` | `RGB(100, 220, 100)` | 確認按鈕的圓形外框 |
| `BTN_PRESSED_COLOR` | `RGB(180, 80, 220)` | 短暫的按壓回饋（紫色） |

---

## 7. 輸入處理

### 輸入來源匯流

三種輸入來源皆匯流至 `dispatch_button()`：

```mermaid
graph LR
    ENC["Rotary Encoder\nencoder_read()\n[returns 0 on this board]"]
    BTN["Physical Buttons\nbutton_wait_press(100ms)\n[returns BTN_NONE]"]
    TCH["GT911 Touch\ntouch_read()"]

    ENC -- "CW → BTN_1\nCCW → BTN_2" --> DISP["dispatch_button(btn)"]
    BTN -- "BTN_1/2/3\n(或逾時後傳回 BTN_NONE)" --> DISP
    TCH -- "touch_hint_hit_test(x,y)\n→ BTN_1 / BTN_2 / BTN_3" --> VISUAL["Visual + buzzer feedback\n(80 ms)"]
    VISUAL --> DISP

    DISP -- "BTN_1" --> UP["menu_move(-1) ↑"]
    DISP -- "BTN_2" --> DOWN["menu_move(+1) ↓"]
    DISP -- "BTN_3" --> EXEC["execute_selected_action()"]
```

### 觸控區域配置

`touch_hint_hit_test(x, y)` 會將整幅寬度的提示列對應為三個等寬的點擊區域。點擊範圍刻意設計得比繪製出的圓圈更寬，以便在小尺寸面板上更容易觸控：

```
┌──────────────┬──────────────┬──────────────┐
│   x < 107    │  107 ≤ x < 213│   x ≥ 213   │
│    BTN_1     │    BTN_2     │    BTN_3     │
│      ↑       │      ↓       │      ✓       │
└──────────────┴──────────────┴──────────────┘
    y ≥ BTN_HINT_BASE_Y  (entire hint-bar height)
```

任何 `y < BTN_HINT_BASE_Y` 的觸控都會回傳 `BTN_NONE`。

### 前緣偵測

透過在迴圈迭代之間追蹤 `touch_was_pressed`，可避免觸控長按重複觸發。只有**從未按下到按下的狀態轉換**才會派送動作，防止手指停留在螢幕上時重複觸發。

### 此開發板上的實體按鍵與編碼器行為

`buttons_init()` 會偵測到所有 `BUTTON_n_PIN = GPIO_NUM_NC`（引腳遮罩 == 0），並完全跳過 GPIO 設定。因此 `button_wait_press(100 ms)` 在逾時後一律回傳 `BTN_NONE`，僅作為 100 ms 的輪詢延遲，讓編碼器檢查保持反應靈敏。

`encoder_init()` 同樣會偵測到無效引腳（`!GPIO_IS_VALID_GPIO`），並讓 `s_initialized = false` 保持不變；`encoder_read()` 則無條件回傳 0。在此開發板上，迴圈中的編碼器分支沒有任何硬體額外負擔。

---

## 8. SD 卡更新流程

### 檔案慣例

| SD 路徑 | 用途 | 燒錄後重新命名 |
|---|---|---|
| `/sdcard/esp3dfw.bin` | 要燒錄的韌體映像檔 | → `esp3dfw.ok`（成功）或 `esp3dfw.bad`（失敗） |
| `/sdcard/esp3dfw.ok` | 上次韌體燒錄成功的標記 | — |
| `/sdcard/ui_resources.bin` | 要燒錄的 UI 資源映像檔 | → `ui_resources.ok` 或 `ui_resources.bad` |

### `action_sd_update(target_label)` — 韌體燒錄

使用 ESP-IDF 的 OTA API（`esp_ota_begin` / `esp_ota_write` / `esp_ota_end`）。任何步驟失敗時會呼叫 `esp_ota_abort`。

```mermaid
flowchart TD
    A([action_sd_update]) --> B{Find APP partition\nby label}
    B -- 找不到 --> ERR1[show_status: 找不到分割區]
    B -- 已找到 --> C{sdcard_mount}
    C -- 失敗 --> ERR2[show_status: 沒有 SD 卡！]
    C -- 成功 --> D{fopen esp3dfw.bin}
    D -- 失敗 --> ERR3[show_status: 沒有 esp3dfw.bin！]
    D -- 正常 --> E[Get file size\nvalidate ≤ partition size]
    E -- 無效 --> ERR4[show_status: 韌體大小無效！]
    E -- 有效 --> F[draw_flashing_screen]
    F --> G[esp_ota_begin]
    G -- 失敗 --> ERR5[show_status: OTA 開始失敗！]
    G -- 正常 --> H[Read + write loop\n1 KB chunks\ndraw_progress per %]
    H --> I{全部寫入正常？}
    I -- 否 --> J[esp_ota_abort\ndraw_result false]
    I -- 是 --> K[esp_ota_end]
    K -- 失敗 --> J
    K -- 成功 --> L[esp_ota_set_boot_partition]
    L -- 失敗 --> J
    L -- 成功 --> M[draw_result true\nrename .bin → .ok\nsdcard_unmount]
    M --> N([esp_restart])
    J --> O[rename .bin → .bad\nsdcard_unmount\ndelay 3 s\nprobe_sd_files\ndraw_menu]
```

### `action_sd_update_res()` — 資源 Flash

直接使用 `esp_partition_erase_range()` + `esp_partition_write()`，而非 OTA API，因為 `ui_resources` 分割區是**資料**分割區，而非應用程式分割區。相同的檔案大小驗證、1 KB 區塊迴圈、進度列，以及成功／失敗時重新命名的模式都套用於此。

**建置變體檢查：** 在燒錄之前會先讀取 `ui_resources.bin` 的前 16 個位元組。如果前 4 個位元組為 `"ESP3"`，則第 4–15 個位元組包含建置變體字串（由 `generate_resources.py` 寫入）。此資訊會透過 `FACTORY_LOGD` 記錄，以便能及早偵測到不相符的資源封存檔——錯誤的變體可以無錯誤地燒錄完成，但在主韌體中可能顯示異常。

### 進度回報

`draw_progress(percent)` 只有在整數百分比改變時（`percent != last_percent`）才會被呼叫，以將寫入迴圈期間的 SPI bus 流量降至最低。此函數一律會重新繪製進度列外框，以支援由選用快照功能所觸發的全螢幕重繪。

---

## 9. 快照功能（除錯）

於編譯時期由 `Factory/CMakeLists.txt` 中的 `ENABLE_SNAPSHOT` 控制。啟用時，GPIO0（ESP32-S3 模組上的 BOOT 按鈕）會作為快照觸發訊號。

### 機制

```mermaid
sequenceDiagram
    participant GPIO as GPIO0（BOOT 按鈕）
    participant SC as snapshot_check()
    participant ST as snapshot_take()
    participant GFX as gfx.c
    participant SD as SD 卡

    GPIO->>SC: 電平 = 0（已按下）
    SC->>SC: 50 ms 去抖動＋重新檢查
    SC->>ST: snapshot_take()
    ST->>SD: sdcard_mount()
    ST->>ST: snap_find_next_number() → N
    ST->>GFX: gfx_snapshot_begin("/sdcard/snapNNN.raw")
    GFX->>SD: 寫入 8 位元組標頭（寬度、高度）
    GFX->>SD: 預先填入零值（完整畫面）
    ST->>GFX: 完整重繪（draw_menu 或 draw_flashing_screen＋draw_progress）
    Note over GFX,SD: 每次呼叫 gfx_hline/fill_rect/draw_string\n都會將像素同時寫入顯示器與已開啟的檔案
    ST->>GFX: gfx_snapshot_end()
    GFX->>SD: fclose()
    SC->>SC: 等待 GPIO0 放開＋50 ms 去抖動
```

### 檔案格式

原始二進位、未壓縮：

| 偏移 | 大小 | 內容 |
|---|---|---|
| 0 | 4 bytes | 螢幕寬度（little-endian uint32） |
| 4 | 4 bytes | 螢幕高度（little-endian uint32） |
| 8 | `width × height × 2` bytes | RGB565 像素，依列優先（row-major）順序排列 |

檔案名稱為 `snap000.raw`、`snap001.raw`、…… `snap_find_next_number()` 會在第一張快照處掃描第一個缺少的索引，以避免覆寫先前擷取的畫面。

### 情境感知重繪

| `s_snap_in_flash` 狀態 | 會重繪的內容 |
|---|---|
| `false`（選單可見） | `draw_menu()` + 目前的狀態訊息（若有） |
| `true`（正在執行 SD 燒錄） | `draw_flashing_screen()` + `draw_progress(s_flash_last_percent)` |

當 GPIO0 為高位準時，`snapshot_check()` 不會阻塞，因此可以在主迴圈以及燒錄寫入迴圈中自由呼叫，在按鈕未被壓下時不會影響輸送量。

---

## 10. 日誌系統

### `factory_log.h` — 編譯時間閘門

兩層式日誌閘門，與 sdkconfig 的日誌等級彼此獨立：

| `FACTORY_LOG_LEVEL` | `FACTORY_LOGD(tag, ...)` 展開為 |
|---|---|
| `0`（正式版，預設） | `do {} while (0)` — 零執行期開銷 |
| `≠ 0`（除錯） | `ESP_LOGI(tag, ...)` |

當 `Factory/CMakeLists.txt` 中的 `ENABLE_FACTORY_DEBUG_LOG` 選項為 `ON` 時，會透過 `-DFACTORY_LOG_LEVEL=1` 注入 `FACTORY_LOG_LEVEL`。

`main.c` 中所有的 `ESP_LOGW` / `ESP_LOGE` 呼叫**一律**啟用且永不受閘門控制，確保非預期的錯誤在任何建置模式下都能被看見。

### `factory_log_silence_sd_stack()`

在 `app_main()` 中最先被呼叫，早於任何 SD 操作。它會在執行期透過 `esp_log_level_set(..., ESP_LOG_NONE)` 靜音下列 ESP-IDF 日誌標籤：

`sdmmc`、`vfs_fat_sdmmc`、`sdmmc_periph`、`sdmmc_req`、`sdmmc_common`、`fatfs`、`sdspi`、`sd_diskio`

**為什麼除錯建置需要這個：** 設定 `FACTORY_LOG_LEVEL=1` 會將所有標籤的 sdkconfig 編譯時間日誌上限提升到 `INFO`。若沒有這個執行期抑制措施，每次 SD 掛載／卸載都會以內部 SD 堆疊訊息灌滿 UART，掩蓋掉救援程式本身的邏輯。

**互補機制：** 在 `app_main()` *之前*發出的 ESP-IDF 內部日誌（SPI flash 掃描、分割表、啟動橫幅）無法在執行期靜音。這些在正式版建置中由 `sdkconfig.prod_log` 另行處理，並透過 `cmake/targets.cmake` 套用。

---

## 11. 關鍵常數與設定

### Flash 佈局常數

| 常數 | 值 | 說明 |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | 兩個 4 KB OTA 資料磁區的起始位址 |
| `OTADATA_SECTOR_SIZE` | `0x1000` | 單一 OTA 資料磁區的大小（4 KB） |
| `OTADATA_ENTRY_SIZE` | `32` | 單一 OTA 資料項目的位元組大小 |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | 作為備份使用的磁區（必須與 `esp444.cpp` 一致） |
| `BACKUP_MAGIC_OFFSET` | `0x40` | 備份磁區內 magic word 的位元組偏移 |
| `BACKUP_MAGIC` | `0xAA55AA55` | 用於確認存在有效備份的哨兵值 |

> **重要：** `OTADATA_BACKUP_OFFSET` 必須與主韌體的 `esp444.cpp` 保持**同步**。兩個檔案必須使用完全相同的值。

### UI 佈局常數

| 常數 | 值 | 說明 |
|---|---|---|
| `MENU_START_Y` | `111` | 第一個選單項目上緣的 Y 座標 |
| `MENU_ITEM_H` | `40` | 每個選單項目槽的高度（像素） |
| `MENU_PAD_X` | `20` | 選單項目的左右內距 |
| `FONT_WIDTH` | `11` | 每個字元行的像素數（8×16 字型放大 ×4/3） |
| `FONT_HEIGHT` | `21` | 每個字元列的像素數 |
| `BTN_CIRCLE_R` | `27` | 虛擬按鈕圓形半徑（像素） |
| `BTN_HINT_H` | `63` | 虛擬按鈕列的總高度（2×27+9） |
| `BTN_HINT_BASE_Y` | `SCREEN_HEIGHT - 63` | 虛擬按鈕列的頂部 Y |
| `BTN_HINT_CX1` | `SCREEN_WIDTH/2 - 100` | BTN_1 圓形的 X 中心 |
| `BTN_HINT_CX2` | `SCREEN_WIDTH/2` | BTN_2 圓形的 X 中心 |
| `BTN_HINT_CX3` | `SCREEN_WIDTH/2 + 100` | BTN_3 圓形的 X 中心 |
| `STATUS_Y` | `SCREEN_HEIGHT - 33 - BTN_HINT_H` | 狀態／頁尾文字的 Y 座標 |

### SD 檔案路徑常數

| 常數 | 值 |
|---|---|
| `FW_FILENAME` | `/sdcard/esp3dfw.bin` |
| `FW_OK_FILENAME` | `/sdcard/esp3dfw.ok` |
| `FW_BAD_FILENAME` | `/sdcard/esp3dfw.bad` |
| `RES_FILENAME` | `/sdcard/ui_resources.bin` |
| `RES_OK_FILENAME` | `/sdcard/ui_resources.ok` |
| `RES_BAD_FILENAME` | `/sdcard/ui_resources.bad` |

---

## 12. 元件相依性圖

```mermaid
graph TD
    subgraph recovery_module["esp32s3_bzm_tft35_gt911_factory_app_recovery"]
        MAIN["main.c\napp_main\nrestore_otadata_from_backup\naction_boot_partition\naction_sd_update\naction_sd_update_res\nmenu_move / menu_select\ndraw_menu / draw_*\ndispatch_button\ntouch_hint_hit_test\nprobe_sd_files\nsnapshot_* / snap_find_next_number"]
        LOG["factory_log.h\nFACTORY_LOGD 巨集\nfactory_log_silence_sd_stack()"]
        MAIN --> LOG
    end

    subgraph display_module["esp32s3_bzm_tft35_gt911_factory_app_display"]
        ST7796["st7796.c\nst7796_init\nst7796_backlight\nst7796_flush\nlcd_cmd / lcd_data / lcd_data_byte"]
        GFX["gfx.c\ngfx_init / gfx_clear\ngfx_draw_string / gfx_fill_rect\ngfx_hline / gfx_rect / gfx_flush\ngfx_snapshot_begin / end / is_capturing"]
    end

    subgraph input_module["esp32s3_bzm_tft35_gt911_factory_app_input"]
        BUTTONS["buttons.c\nbuttons_init\nbutton_wait_press\nbutton_is_pressed"]
        ENCODER["encoder.c\nencoder_init\nencoder_read"]
        TOUCH["touch.c + touch.h\ntouch_init\ntouch_read\ntouch_point_t"]
    end

    subgraph espidf["ESP-IDF API"]
        OTA["esp_ota_ops.h\nesp_ota_begin / write / end\nesp_ota_abort\nesp_ota_set_boot_partition\nesp_ota_get_boot_partition"]
        FLASH["esp_flash.h\nesp_flash_read / write\nesp_flash_erase_region"]
        PART["esp_partition.h\nesp_partition_find_first\nesp_partition_erase_range\nesp_partition_write"]
        SD["sdcard.c\nsdcard_mount\nsdcard_unmount"]
        BUZZER["buzzer.c\nbuzzer_init\nbuzzer_beep_short"]
    end

    MAIN -->|"draw_* 呼叫"| GFX
    MAIN -->|"硬體初始化＋背光"| ST7796
    GFX -->|"像素資料透過 SPI 傳輸"| ST7796
    MAIN --> BUTTONS
    MAIN --> ENCODER
    MAIN --> TOUCH
    MAIN --> OTA
    MAIN --> FLASH
    MAIN --> PART
    MAIN --> SD
    MAIN --> BUZZER
```

### 資料流程：觸控事件 → 復原動作

```mermaid
sequenceDiagram
    participant HW as GT911 硬體
    participant T as touch.c
    participant M as main.c（迴圈）
    participant D as dispatch_button()
    participant A as 動作（開機／燒錄）
    participant G as gfx.c／st7796.c

    HW->>T: I2C 觸控資料就緒
    T-->>M: touch_read() → {pressed=true, x, y}
    M->>M: 前緣檢查（touch_was_pressed == false）
    M->>M: touch_hint_hit_test(x, y) → BTN_3
    M->>G: draw_button_hint_pressed(BTN_3)［紫色］
    M->>M: buzzer_beep_short() + vTaskDelay(80 ms)
    M->>G: draw_button_hints()［還原顏色］
    M->>D: dispatch_button(BTN_3)
    D->>A: execute_selected_action()
    A->>G: draw_flashing_screen()
    A->>G: draw_progress(%)［每寫入 1 KB］
    A-->>M: 成功時執行 esp_restart()\n或失敗時執行 draw_menu()
```

---

## 相關文件

| 文件 | 說明 |
|---|---|
| [esp32s3_bzm_tft35_gt911_factory_app.md](esp32s3_bzm_tft35_gt911_factory_app.md) | 上層模組 — 出廠應用程式完整總覽 |
| [esp32s3_bzm_tft35_gt911_factory_app_display.md](esp32s3_bzm_tft35_gt911_factory_app_display.md) | ST7796 驅動程式 + GFX 繪圖層 |
| [esp32s3_bzm_tft35_gt911_factory_app_input.md](esp32s3_bzm_tft35_gt911_factory_app_input.md) | GT911 觸控、按鍵、編碼器驅動程式 |
| [esp32s3_bzm_tft35_gt911_factory_app_flash_tools.md](esp32s3_bzm_tft35_gt911_factory_app_flash_tools.md) | PC 端燒錄指令碼 |
| [esp32s3_bzm_tft35_gt911_bsp.md](esp32s3_bzm_tft35_gt911_bsp.md) | 板級支援套件（主韌體環境） |
| [factory_bootloader.md](factory_bootloader.md) | 自訂 bootloader 鉤子（其他開發板 — 不適用於此處） |
