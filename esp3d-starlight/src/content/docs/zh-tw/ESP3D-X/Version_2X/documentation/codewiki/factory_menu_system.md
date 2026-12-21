---
title: "工廠選單系統"
---

# 工廠選單系統

`factory_menu_system` 模組實作了互動式救援選單，由工廠應用程式在開發板進入救援模式時顯示。它是一個**輕量、不使用 LVGL 的 UI**，直接建置在 `gfx` 基本繪圖層之上——刻意保持精簡，以便能在工廠分割區受限的記憶體環境中執行；該環境沒有 LVGL、沒有主韌體所帶來的 FreeRTOS 排程器額外負荷，而且即使主韌體已損毀，也必須能可靠地啟動。

此模組負責繪製可捲動的救援動作清單、接收來自實體按鍵、旋轉編碼器或觸控螢幕的導覽輸入，並將確認後的選取結果導向更新動作層。

> **背景**：此模組位於 [工廠應用程式與開機載入程式](factory_app_entry.md) 的 `factory_core` / `factory_app_core` 子樹之中。輸入事件在 [factory_input_dispatch](factory_input_dispatch.md) 中統一處理，燒錄過程中的視覺進度回饋由 [factory_visual_feedback](factory_visual_feedback.md) 負責，而選單選取所觸發的動作則實作於 [factory_update_actions](factory_update_actions.md)。

---

## 架構總覽

```mermaid
graph TD
    APP["app_main()\nfactory_app_entry"] -->|初始化硬體後再呼叫| MENU_INIT["建立 menu_items[]\nprobe_sd_files()"]
    MENU_INIT --> DRAW["draw_menu()"]
    DRAW --> HEADER["draw_header()"]
    DRAW --> ITEMS["draw_menu_item() × N"]
    DRAW --> FOOTER["draw_footer_zone()"]
    DRAW --> HINTS["draw_button_hints()"]

    LOOP["主事件迴圈"] -->|編碼器增量| MOVE["menu_move(±1)"]
    LOOP -->|按鈕按下| DISPATCH["dispatch_button()\n[factory_input_dispatch]"]
    LOOP -->|觸控點擊| HIT["touch_hint_hit_test()"] --> DISPATCH

    DISPATCH -->|BTN_1| MOVE
    DISPATCH -->|BTN_2| MOVE2["menu_move(+1)"]
    DISPATCH -->|BTN_3| EXEC["execute_selected_action()\n[factory_update_actions]"]

    MOVE --> SELECT["menu_select(index)"]
    SELECT -->|重新繪製舊的 + 新的項目| ITEMS

    style APP fill:#2d4a6b,color:#fff
    style LOOP fill:#2d4a6b,color:#fff
    style EXEC fill:#5a3a6b,color:#fff
```

---

## 元件參考

### 資料結構 — `menu_item_t`

```c
typedef struct {
    const char    *label;   /* Display text (e.g. "Boot app0", "SD -> app0") */
    menu_action_t  action;  /* Enum: which operation to perform on confirm    */
    uint16_t       color;   /* RGB565 foreground color when NOT selected      */
} menu_item_t;
```

五種可能的 `menu_action_t` 值，以及它們在執行階段會產生哪些項目：

| `menu_action_t`              | 標籤（範例）          | 預設顏色      | 條件             |
|------------------------------|-----------------------|---------------|--------------------|
| `MENU_ACTION_BOOT_APP0`      | `"Boot app0"`         | WHITE         | 一律              |
| `MENU_ACTION_BOOT_APP1`      | `"Boot app1"`         | WHITE         | `has_app1 == true` |
| `MENU_ACTION_SD_UPDATE_APP0` | `"SD -> app0"`        | GREEN         | 一律              |
| `MENU_ACTION_SD_UPDATE_APP1` | `"SD -> app1"`        | GREEN         | `has_app1 == true` |
| `MENU_ACTION_SD_UPDATE_RES`  | `"SD -> resources"`   | CYAN          | 一律              |

最多 8 個項目（`MENU_MAX_ITEMS`）。項目會在啟動時於 `app_main` 中依分割區偵測結果建立一次，並在整个工作階段期間維持不變。

---

### 選單狀態

```c
static menu_item_t menu_items[MENU_MAX_ITEMS]; /* item array           */
static int menu_count    = 0;                  /* populated item count  */
static int menu_selected = 0;                  /* 0-based cursor index  */
```

三者皆為模組層級的靜態變數——不會進行堆積（heap）配置。這是刻意設計的：factory 應用程式是針對最壞情況下的碎片化堆積所設計（請參見 [esp32_memory_constraints](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)）。

---

### 導覽函式

#### `menu_move(int direction)`

將游標移動 `direction` 步（通常為 ±1），並具備**環繞（wrap-around）**行為：

```
new_index = (menu_selected + direction + menu_count) % menu_count
```

接著委派給 `menu_select()`。

**呼叫來源**：編碼器增量事件（`enc > 0` → `menu_move(-1)` 代表 CW=向上，`enc < 0` → `menu_move(+1)` 代表 CCW=向下）以及 `dispatch_button(BTN_1 / BTN_2)`。

#### `menu_select(int index)`

設定 `menu_selected = index`，接著：

1. 若目前顯示狀態訊息，則呼叫 `clear_status()`（避免導覽後殘留的舊訊息造成使用者困惑）。
2. 重新繪製**舊**的項目（移除高亮）。
3. 重新繪製**新**的項目（加上高亮）。

這種局部重繪的策略可避免每次按鍵都進行全螢幕重繪，這點很重要，因為 `gfx_flush()` 是同步的 SPI / I80 / RGB 傳輸。

---

### 繪製函式

```mermaid
graph LR
    DM["draw_menu()"] --> DH["draw_header()\n- 標題、版本、邊框"]
    DM --> DI["使用中分割區標籤\ndraw_sd_indicators()"]
    DM --> DItemLoop["draw_menu_item(i)\nfor i in 0..menu_count"]
    DM --> DFZ["draw_footer_zone()\n- 狀態或預設文字"]
    DM --> DBH["draw_button_hints()\n- 分隔線 + 3 個圖示"]

    DBH --> DBA1["draw_button_hint_at(CX1, BTN_1)\n↑ 箭頭、藍色"]
    DBH --> DBA2["draw_button_hint_at(CX2, BTN_2)\n↓ 箭頭、藍色"]
    DBH --> DBA3["draw_button_hint_at(CX3, BTN_3)\n✓ 勾號、綠色"]

    DBA1 --> DC["draw_circle(cx, cy, r)\n- 中點演算法"]
    DBA1 --> DAU["draw_up_arrow(cx, cy)"]
    DBA2 --> DC
    DBA2 --> DAD["draw_down_arrow(cx, cy)"]
    DBA3 --> DC
    DBA3 --> DCK["draw_check_mark(cx, cy)"]
```

#### `draw_header()`

將螢幕清除為黑色，在整個畫布四周繪製雙像素的白色邊框，然後以青色置中顯示標題 `"Recovery <VERSION>"`，接著繪製一條灰色的水平分隔線。

#### `draw_menu_item(int index)`

在 `y = MENU_START_Y + index * MENU_ITEM_H` 的位置繪製單一清單列。對於已選取的項目，會先繪製**雙邊框醒目提示方塊**（`MENU_HIGHLIGHT` = 深藍色），再以 `MENU_HIGHLIGHT_TXT`（亮藍色）繪製標籤文字。未選取的項目則使用 `menu_items[index].color`。

#### `draw_footer_zone()`

在按鈕提示列上方繪製狀態／頁腳帶狀區域。若已設定則顯示 `last_status_msg`（以 `last_status_color` 顯示），否則顯示暗灰色的預設文字 `"Power off to cancel"`。

#### `show_status(const char *msg, uint16_t color)` / `clear_status()`

更新 `last_status_msg` 與 `last_status_color`，然後直接呼叫 `draw_footer_zone()`。`clear_status()` 會將訊息緩衝區歸零，並以預設文字重新繪製頁腳。

---

### 按鈕提示列

顯示器底部的長條區域會顯示三個可觸控的圓形圖示，作為沒有實體按鍵之開發板的虛擬按鈕。

```
┌──────────────────────────────────────────────────┐
│  ── gray separator line ──────────────────────── │
│                                                  │
│      ○         ○         ○                       │
│      ↑         ↓         ✓                       │
│   (blue)    (blue)    (green)                    │
│   BTN_1    BTN_2     BTN_3                       │
└──────────────────────────────────────────────────┘
```

**幾何常數**（與板子相關，請參閱[各板子版面調整](#各開發板的版面配置調整)）：

| 常數             | 用途                                             |
|--------------------|--------------------------------------------------|
| `BTN_CIRCLE_R`     | 圓形半徑（px）                                   |
| `BTN_HINT_H`       | 提示列總高度（2·R + 9 px 內距）                  |
| `BTN_HINT_BASE_Y`  | 提示列起始的 Y 座標                              |
| `BTN_HINT_CY`      | 三個圓形的共同 Y 中心                            |
| `BTN_HINT_CX1/2/3` | 三個圓形的 X 中心                                |

#### `draw_button_hint_at(cx, cy, btn, color)`

使用 Bresenham 中點演算法繪製兩個同心圓外框（半徑分別為 `R` 與 `R-1`，形成 2 px 厚的圓環），再依情況疊上對應的圖示 —— `draw_up_arrow()`、`draw_down_arrow()` 或 `draw_check_mark()` —— 並透過水平掃描線呼叫繪入 `gfx` 圖層。

#### `draw_button_hint_pressed(btn)`

以 `BTN_PRESSED_COLOR`（紫色）重新繪製單一按鈕圖示，提供即時的視覺按壓回饋。呼叫端會在稍後呼叫 `draw_button_hints()` 來恢復正常顏色。

---

### 觸控點擊判定 —— `touch_hint_hit_test(x, y)`

若 `y < BTN_HINT_BASE_Y` 則回傳 `BTN_NONE`（點擊位置位於選單區域，而非按鈕列）。

對於落在按鈕列內的點擊，此函式會判斷三個虛擬按鈕中的哪一個被點到。**依螢幕的長寬比例形式，會採用兩種策略**：

**直向螢幕**（較窄的畫布，例如 240×320、320×480）：

三個圖示 evenly 平均分布於整個寬度上，因此螢幕被切成三等份：

```
x < SCREEN_WIDTH / 3             → BTN_1
SCREEN_WIDTH/3 ≤ x < 2W/3       → BTN_2
x ≥ 2W/3                          → BTN_3
```

**寬屏／橫向旋轉的螢幕**（例如 800×480 的玻璃面板旋轉為 480×800 的邏輯畫布）：

圖示會聚集在水平中心附近（`BTN_HINT_CX1/2/3` 全都位於 `SCREEN_WIDTH/2` 附近），因此若按三等分來切分，外側的按鈕就會被對應到中欄。相對地，欄位邊界改用相鄰圖示中心之間的中點：

```
boundary_1_2 = (BTN_HINT_CX1 + BTN_HINT_CX2) / 2
boundary_2_3 = (BTN_HINT_CX2 + BTN_HINT_CX3) / 2

x < boundary_1_2                  → BTN_1
boundary_1_2 ≤ x < boundary_2_3  → BTN_2
x ≥ boundary_2_3                  → BTN_3
```

這可提供寬裕且不會重疊的點擊目標，即使在寬畫布上也不會誤對應圖示。

---

## 資料與控制流程

```mermaid
sequenceDiagram
    participant EL as 主迴圈
    participant Enc as 編碼器
    participant Btn as 按鈕
    participant Tch as 觸控
    participant Menu as 選單系統
    participant GFX as GFX 圖層

    EL->>Enc: encoder_read()
    Enc-->>EL: delta
    alt delta != 0
        EL->>Menu: menu_move(dir)
        Menu->>Menu: menu_select(new_idx)
        Menu->>GFX: draw_menu_item(old)
        Menu->>GFX: draw_menu_item(new)
    end

    EL->>Btn: button_wait_press(100 ms)
    Btn-->>EL: button_id_t
    EL->>Menu: dispatch_button(btn)
    alt BTN_1 或 BTN_2
        Menu->>Menu: menu_move(dir)
    else BTN_3
        Menu->>Menu: execute_selected_action()
    end

    EL->>Tch: touch_read()
    Tch-->>EL: touch_point_t
    alt touch.pressed and not was_pressed
        EL->>Menu: touch_hint_hit_test(x, y)
        Menu-->>EL: 虛擬 button_id_t
        EL->>GFX: draw_button_hint_pressed(vbtn)
        EL->>EL: buzzer_beep_short() 然後延遲 80 ms
        EL->>GFX: draw_button_hints()
        EL->>Menu: dispatch_button(vbtn)
    end
```

---

## 各開發板的版面配置調整

所有版面配置常數都是各開發板 `Factory/main/main.c` 中區域性的 `#define` 字面值，其大小是針對特定顯示器的邏輯畫布所設定。下表列出各開發板群組的參考縮放值：

| 開發板                                                                                                            | 邏輯畫布 | `FONT_W×H` | `MENU_ITEM_H` | `BTN_CIRCLE_R` | 命中測試策略 |
|------------------------------------------------------------------------------------------------------------------|----------------|------------|---------------|----------------|-------------------|
| `esp32_2432s028r`                                                                                                | 240×320        | 8×16       | 30            | 20             | 三分法            |
| `esp32_3248s035c`, `esp32_3248s035r`, `bzm_tft35_gt911`                                                         | 320×480        | 11×21      | 40            | 27             | 三分法            |
| `esp32s3_4827s043c`                                                                                              | 272×480 ¹      | 8×16       | 34            | 22             | 三分法            |
| `esp32s3_8048s043c`, `esp32s3_8048s050c`, `esp32s3_8048s070c`, `esp32s3_8048_touch_lcd_7`, `hmi43v3`, `zx3d50ce02s_usrc_4832`, `pibot_pendant_v1_0` | 480×800 ²      | 12×24      | 34            | 30             | 中點              |

> ¹ 實體玻璃為 480×272 橫向；外殼安裝時將其旋轉 90°，因此邏輯畫布為 272×480 直向。  
> ² 確切寬度依面板而異（480 或 800），但字型與圓形尺寸在此群組中共用。

`MENU_START_Y`（第一項的頂部）、`STATUS_Y`（頁腳帶狀區的頂部）與分隔線的 Y 座標，皆遵循相同的縮放原則，因此無論顯示器尺寸為何，所有區域都能維持相同的比例。

關於顯示器驅動程式的詳細資訊與方向／旋轉語意，請參見 [display_drivers](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)。

---

## 螢幕版面配置（示意圖）

```
┌──────────────────────────────────────┐  ← double-pixel white border
│  Recovery v1.x.x                     │  ← draw_header() — title in CYAN
│ ────────────────────────────────── │  ← gray separator
│  Active: app0                        │  ← active OTA label in YELLOW
│  SD: FW RES                          │  ← draw_sd_indicators() in GREEN/CYAN
│ ────────────────────────────────── │  ← gray separator
│  ▌Boot app0                ▌         │  ← selected — highlight box + bright text
│   Boot app1                          │  ← unselected — COLOR_WHITE
│   SD -> app0                         │  ← COLOR_GREEN
│   SD -> app1                         │  ← COLOR_GREEN (if has_app1)
│   SD -> resources                    │  ← COLOR_CYAN
│                                      │
│ ────────────────────────────────── │  ← gray separator
│  Power off to cancel                 │  ← draw_footer_zone() — dim gray default
│ ────────────────────────────────── │  ← BTN_HINT_BASE_Y separator
│      ○         ○         ○           │
│      ↑         ↓         ✓           │
└──────────────────────────────────────┘
```

---

## 色彩配置

| Token                | 大約 RGB                    | 用途                                 |
|----------------------|-----------------------------|--------------------------------------|
| `MENU_HIGHLIGHT`     | `GFX_RGB565(0,80,160)`      | 選取項目的背景框                     |
| `MENU_HIGHLIGHT_TXT` | `GFX_RGB565(80,160,255)`    | 選取項目的文字                       |
| `BTN_NAV_COLOR`      | `GFX_RGB565(100,160,255)`   | 上／下按鈕圓圈（藍色）               |
| `BTN_OK_COLOR`       | `GFX_RGB565(100,220,100)`   | OK 按鈕圓圈（綠色）                  |
| `BTN_PRESSED_COLOR`  | `GFX_RGB565(180,80,220)`    | 任何按鈕按壓時（紫羅蘭色）           |
| `COLOR_CYAN`         | 系統                        | 標題、「SD:」有資源標記              |
| `COLOR_GREEN`        | 系統                        | SD 韌體更新項目、成功                |
| `COLOR_RED`          | 系統                        | 錯誤狀態訊息                         |
| `COLOR_YELLOW`       | 系統                        | 使用中分割區資訊標籤                 |
| `COLOR_DARKGRAY`     | 系統                        | SD 前綴標籤、預設頁尾文字            |

---

## 相依性

```mermaid
graph LR
    FMS["工廠選單系統"] --> GFX["factory_graphics\n(gfx.c)"]
    FMS --> FID["factory_input_dispatch\n(dispatch_button,\ntouch_hint_hit_test)"]
    FMS --> FVF["factory_visual_feedback\n(draw_flashing_screen,\ndraw_progress, draw_result)"]
    FMS --> FUA["factory_update_actions\n(execute_selected_action)"]
    FMS --> FSD["factory_sdcard\n(probe_sd_files)"]

    FAE["factory_app_entry\n(app_main)"] --> FMS

    GFX --> LCD["factory_lcd_drivers\n(開發板 LCD 初始化)"]
    FID --> FBTN["工廠按鈕"]
    FID --> FTCH["工廠觸控"]
    FID --> FENC["工廠旋轉編碼器"]
    FID --> FBUZ["工廠蜂鳴器"]
```

| Dependency                                          | 使用其中的內容                                                           |
|-----------------------------------------------------|--------------------------------------------------------------------------------|
| [factory_graphics](factory_graphics.md)             | 所有像素輸出：`gfx_clear`、`gfx_rect`、`gfx_fill_rect`、`gfx_hline`、`gfx_draw_string` |
| [factory_input_dispatch](factory_input_dispatch.md) | `dispatch_button()`，將實體按鍵／編碼器／觸控統一路由       |
| [factory_visual_feedback](factory_visual_feedback.md)| OTA 燒錄過程中的 `draw_flashing_screen()`、`draw_progress()`、`draw_result()` |
| [factory_update_actions](factory_update_actions.md) | `execute_selected_action()`、`probe_sd_files()`、`boot_partition()`            |
| [factory_sdcard](factory_sdcard.md)                 | 由 `probe_sd_files()` 呼叫的 `sdcard_mount()` / `sdcard_unmount()`             |
| [factory_buttons](factory_buttons.md)               | `button_wait_press()` — 實體按鍵輪詢                                |
| [factory_touch](factory_touch.md)                   | `touch_read()` — 原始觸控點輪詢                                       |
| [factory_encoder](factory_encoder.md)               | `encoder_read()` — 旋轉編碼器增量                                        |
| [factory_buzzer](factory_buzzer.md)                 | `buzzer_beep_short()` — 虛擬按鍵點擊時的觸覺回饋                 |

---

## 與工廠應用的整合

工廠選單系統是在 [factory_app_entry](factory_app_entry.md) 的 `app_main()` 中直接初始化並驅動的：

```mermaid
flowchart TD
    START["app_main()"] --> RESTORE["restore_otadata_from_backup()"]
    RESTORE --> DISP["顯示器初始化 + gfx_init()"]
    DISP --> PERIPH["buttons_init()\nencoder_init()\ntouch_init()\nbuzzer_init()"]
    PERIPH --> DETECT["偵測 has_app1\n（分割區掃描）"]
    DETECT --> BUILD["建立 menu_items[]\n（3-5 個項目）"]
    BUILD --> PROBE["probe_sd_files()\nsd_has_fw / sd_has_res"]
    PROBE --> DRAW["draw_menu()  ← 選單系統"]
    DRAW --> LOOP["事件迴圈\n（編碼器 + 按鈕 + 觸控）"]
    LOOP -->|導覽| MENU["menu_move() / menu_select()\n← 選單系統"]
    LOOP -->|確認| ACTION["execute_selected_action()"]
    ACTION -->|開機動作| REBOOT["esp_restart()"]
    ACTION -->|燒錄動作| FLASH["OTA 燒錄順序\n+ 視覺回饋"]
    FLASH --> REBOOT
```

`probe_sd_files()` 會在啟動時呼叫一次，用以填入 `sd_has_fw` / `sd_has_res`，之後再由 `draw_sd_indicators()` 顯示出來。燒錄失敗後會再次呼叫它，讓 SD 指示圖示在選單重新繪製前先更新。

---

## 各開發板專屬注意事項

### `esp32_2432s028r`

最簡單的變體。沒有實體按鍵，也沒有旋轉編碼器（全部為 `GPIO_NUM_NC`）。所有導覽都只能透過觸控完成。觸控命中測試在 240×320 的畫布上使用直向三等分策略。

### `esp32_3248s035r`

版面配置與 `esp32_3248s035c` 完全相同（同樣是 ST7796 SPI 面板、320×480）。額外增加了 `touch_calibrate()`，在進入事件迴圈之前先校準電阻式 XPT2046 觸控控制器。

### `esp32s3_8048_touch_lcd_7`

7 吋大型橫向顯示器，但以直向方式安裝。獨特地會在啟動時初始化 **CH422G IO 擴充器**，以便在存取 SD 卡之前先拉起 `SD_CS` 引腳。使用以中點為基礎的觸控命中測試。

---

## 移植注意事項

在新增開發板變體時：

1. **複製**最接近的現有開發板的 `Factory/main/main.c` 作為起點。
2. **重新計算版面配置常數**（`MENU_START_Y`、`MENU_ITEM_H`、`FONT_WIDTH`、`FONT_HEIGHT`、`BTN_CIRCLE_R`、`BTN_HINT_H`、`STATUS_Y`），依据目標邏輯畫布尺寸調整。直向開發板共用 240×320 或 320×480 的參考值；寬型橫向旋轉的開發板則共用 `r=30` 那組。
3. **確認命中測試策略**：若 `BTN_HINT_CX1` 不在 `SCREEN_WIDTH/3` 附近，請使用中點演算法——也就是圖示集中在中央附近的寬畫布。
4. **重新計算 `OTADATA_BACKUP_OFFSET`**：若分割表版面配置不同時需要調整。此數值必須與主韌體中的 `esp444.cpp` 完全一致（請參閱每個開發板 `main.c` 中的註解）。
5. **在 factory 的 `sdkconfig` 中設定 `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`**。這是直接對第一個分割表以下的原始 flash 進行寫入時所必需的。

關於顯示器驅動程式設定與方向對應，請參閱 [display_drivers](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)。  
關於完整的 factory 應用程式進位與開機順序，請參閱 [factory_app_entry](factory_app_entry.md)。
