---
title: "Factory App Core — 工廠選單系統"
---

# Factory App Core — 工廠選單系統

## 簡介

**工廠選單系統**是復原分割區核心的互動式 UI 引擎。它在裸機（bare-metal）顯示器上
繪製可捲動、可用觸控瀏覽的選單（不使用 LVGL，也不使用 RTOS 的 UI 層），可接受實體按鍵、
旋轉編碼器與虛擬觸控按鈕的輸入，並在使用者執行動作時提供視覺回饋。

此模組在工廠應用分割區內執行，可透過自訂 bootloader 鉤子（PiBot 手持控制器）或主韌體的
`[ESP444]FACTORY` 軟體觸發（其他所有板子）進入。它完全獨立自主：不需要 FreeRTOS 任務
同步，也沒有事件迴圈——只有一個以輪詢方式運作的 `while(1)`，在單一執行緒中驅動顯示、
輸入與動作。

---

## 模組在工廠應用中的位置

```mermaid
graph TD
    FAB["工廠應用程式與開機載入程式"]
    FAB --> FA["factory_app"]
    FAB --> FAC["factory_app_core ◀ 這個群組"]
    FAB --> FHW["factory_hardware_drivers"]
    FAB --> FGR["factory_graphics (gfx.c)"]
    FAB --> FSD["factory_sdcard"]

    FAC --> ENTRY["factory_app_core_factory_app_entry\n(app_main)"]
    FAC --> MENU["factory_app_core_factory_menu_system\n★ 這個模組"]
    FAC --> UPD["factory_app_core_factory_update_actions"]
    FAC --> VFB["factory_app_core_factory_visual_feedback"]
    FAC --> SNAP["factory_app_core_factory_snapshot"]
    FAC --> INP["factory_app_core_factory_input_dispatch"]
```

> **另請參見：**
> - [`factory_app_core_factory_app_entry.md`](factory_app_core_factory_app_entry.md) — 選單啟動前的硬體初始化順序
> - [`factory_app_core_factory_update_actions.md`](factory_update_actions_dispatch.md) — 由選單呼叫的 OTA 燒錄與分割區切換邏輯
> - [`factory_app_core_factory_visual_feedback.md`](factory_graphics.md) — 燒錄期間顯示的進度條與結果覆蓋層
> - [`factory_app_core_factory_input_dispatch.md`](factory_menu_system.md) — `dispatch_button()` 與 `touch_hint_hit_test()` 的統一輸入路由
> - [`Factory_Application_&_Bootloader_factory_graphics.md`](factory_graphics.md) — 所有繪圖函式所使用的 `gfx_*` 圖元層

---

## 實作此模組的板子

選單系統的邏輯在**所有板子上都完全相同**；只有版面配置常數會依各面板的解析度
與字型大小而調整。

| 板子 | 邏輯畫布 | 字型（寬×高） | 圓形半徑 R | 觸控行 |
|---|---|---|---|---|
| `pibot_pendant_v1_0` | 240×320 直向 | 8×16 | 20 px | 螢幕 ÷ 3 |
| `esp32s3_bzm_tft35_gt911` | 320×480 直向 | 11×21 | 27 px | 螢幕 ÷ 3 |
| `esp32s3_8048s070c` | 800×480 → 272×480¹ | 12×24 | 30 px | 中點² |
| `esp32s3_hmi43v3` | 800×480 → 272×480¹ | 12×24 | 30 px | 中點² |
| `esp32s3_zx3d50ce02s_usrc_4832` | 480×320 橫向 | 8×16 | 22 px | 中點² |

¹ 實體玻璃為 480×272 橫向；吊掛式外殼將其旋轉 90° 安裝，因此邏輯上的 LVGL/gfx
  畫布為 272×480 直向——與 bzm 板相同的拓撲。

² 在寬幅橫向畫布上，三個按鍵提示圓圈聚集在水平中心附近。若以 `SCREEN_WIDTH / 3`
  劃分，會使 BTN_1 與 BTN_3 落在錯誤的（中間）行。這些板子改用相鄰圓心之間的中點
  作為行邊界。

---

## 架構總覽

```mermaid
graph LR
    subgraph "選單資料模型"
        MIT["menu_item_t\nlabel · action · color"]
        ITEMS["menu_items[MENU_MAX_ITEMS]"]
        IDX["menu_selected\nmenu_count"]
        MIT --> ITEMS
        IDX --> ITEMS
    end

    subgraph "Navigation"
        MV["menu_move(direction)\n±1,循環繞回"]
        MS["menu_select(index)\n清除狀態\n重繪舊＋新"]
        MV --> MS
    end

    subgraph "完整重繪"
        DM["draw_menu()"]
        DH["draw_header()"]
        DMI["draw_menu_item(i)"]
        DSD["draw_sd_indicators()"]
        DFZ["draw_footer_zone()"]
        DBH["draw_button_hints()"]
        DM --> DH
        DM --> DMI
        DM --> DSD
        DM --> DFZ
        DM --> DBH
    end

    subgraph "Status"
        SS["show_status(msg, color)"]
        CS["clear_status()"]
        SS --> DFZ
        CS --> DFZ
    end

    subgraph "按鈕提示"
        DBA["draw_button_hint_at(cx,cy,btn,color)"]
        DBP["draw_button_hint_pressed(btn)"]
        DC["draw_circle()"]
        DUA["draw_up_arrow()"]
        DDA["draw_down_arrow()"]
        DCK["draw_check_mark()"]
        DBH --> DBA
        DBP --> DBA
        DBA --> DC
        DBA --> DUA
        DBA --> DDA
        DBA --> DCK
    end

    subgraph "Input (from factory_input_dispatch)"
        DB["dispatch_button(btn)"]
        DB --> MV
    end

    MS --> DMI
    ITEMS --> DM
    IDX --> MS
```

---

## 畫面結構解析

所有開發板都呈現相同的邏輯畫面結構。以下的像素值以 PiBot 手持控制器（240×320）為參考基準；其他開發板則按比例縮放。

```
┌──────────────────────────────────────┐  y=0
│  ╔══════════════════════════════════╗│  double-border outline
│  ║  Recovery v1.x.y (cyan)         ║│  y≈10–13  draw_header()
│  ╚══════════════════════════════════╝│
│  ─────────────────────────── (gray) │  y≈30–40  separator
│  Active: app0 (yellow)              │  y≈40–53  OTA label
│  SD: FW RES (green/cyan)            │  y≈61–81  SD indicators
│  ─────────────────────────── (gray) │  y≈78–104 separator
│                                     │
│ ┌ menu item 0 (highlight box) ──── ┐│  MENU_START_Y
│ │  Boot app0 ◀ selected (bright)  ││  MENU_ITEM_H per row
│ └────────────────────────────────── ┘│
│   SD -> app0 (green)                │  draw_menu_item()
│   SD -> app1 (green)                │
│   SD -> resources (cyan)            │
│                                     │
│  ─────────────────────────── (gray) │  STATUS_Y - 5
│  Power off to cancel (dark gray)    │  STATUS_Y  draw_footer_zone()
│  ─────────────────────────── (gray) │  BTN_HINT_BASE_Y - 1
│                                     │
│   ╭───╮      ╭───╮      ╭───╮      │  draw_button_hints()
│   │ ↑ │(blu) │ ↓ │(blu) │ ✓ │(grn) │  BTN_HINT_CY
│   ╰───╯      ╰───╯      ╰───╯      │
└──────────────────────────────────────┘  y=SCREEN_HEIGHT
```

---

## 資料結構

### `menu_item_t`

在所有開發板的 `main.c` 中定義完全相同：

```c
typedef struct {
    const char *label;    /* Display string (e.g. "Boot app0", "SD -> app0") */
    menu_action_t action; /* Which action execute_selected_action() will run  */
    uint16_t color;       /* RGB565 text color when the item is NOT selected  */
} menu_item_t;
```

### `menu_action_t`（列舉）

```c
typedef enum {
    MENU_ACTION_BOOT_APP0,        /* esp_ota_set_boot_partition("app0") + restart  */
    MENU_ACTION_BOOT_APP1,        /* same for "app1" (only on 8 MB boards)          */
    MENU_ACTION_SD_UPDATE_APP0,   /* OTA flash esp3dfw.bin → app0                  */
    MENU_ACTION_SD_UPDATE_APP1,   /* OTA flash esp3dfw.bin → app1                  */
    MENU_ACTION_SD_UPDATE_RES,    /* Raw-write ui_resources.bin → ui_resources part */
} menu_action_t;
```

### 全域選單狀態（file-static）

| 變數 | 類型 | 用途 |
|---|---|---|
| `menu_items[]` | `menu_item_t[MENU_MAX_ITEMS]` | 由 `app_main` 在啟動時填入 |
| `menu_count` | `int` | 有效項目數量（依分割區／SD 而定為 2–5） |
| `menu_selected` | `int` | 目前反白項目的索引 |
| `last_status_msg[]` | `char[40]` | 供 `draw_footer_zone` 使用的狀態字串 |
| `last_status_color` | `uint16_t` | 與 `last_status_msg` 配對的 RGB565 顏色 |

---

## 版面常數（因開發板而異）

每塊開發板的 `main.c` 都會定義自己的版面常數區塊。這些是各開發板實作之間
唯一的差異。

| 常數 | 用途 | pibot（240 px） | bzm（320 px） | hmi/070c（272 px） | zx3d（480 px） |
|---|---|---|---|---|---|
| `MENU_START_Y` | 第一個選單項目的 Y 座標 | 83 | 111 | 94 | 94 |
| `MENU_ITEM_H` | 列高（px） | 30 | 40 | 34 | 34 |
| `MENU_PAD_X` | 左右內距 | 15 | 20 | 20 | 20 |
| `FONT_WIDTH` | 每個字元的 px 數 | 8 | 11 | 12 | 8 |
| `FONT_HEIGHT` | 每行的 px 數 | 16 | 21 | 24 | 16 |
| `BTN_CIRCLE_R` | 圓形圖示半徑 | 20 | 27 | 30 | 22 |
| `BTN_HINT_H` | 提示列總高度 | 49 | 63 | 69 | 53 |
| `BTN_HINT_CX1/2/3` | 圖示 X 中心 | 距中心 ±75 | ±100 | ±100 | ±100 |

> `STATUS_Y = SCREEN_HEIGHT - <margin> - BTN_HINT_H`  
> `BTN_HINT_H = 2 * BTN_CIRCLE_R + 9`（分隔線＋內距＋直徑＋內距＋邊框）

### 調色盤（所有開發板皆相同）

| 常數 | RGB565 值 | 用途 |
|---|---|---|
| `MENU_HIGHLIGHT` | `RGB(0, 80, 160)` 深藍 | 已選項目的背景框 |
| `MENU_HIGHLIGHT_TXT` | `RGB(80, 160, 255)` 亮藍 | 已選項目的標籤文字 |
| `BTN_NAV_COLOR` | `RGB(100, 160, 255)` 藍 | 上／下按鈕的提示圓圈 |
| `BTN_OK_COLOR` | `RGB(100, 220, 100)` 綠 | OK／Select 按鈕的提示圓圈 |
| `BTN_PRESSED_COLOR` | `RGB(180, 80, 220)` 紫羅蘭 | 觸控按壓的視覺回饋 |

---

## 函式參考

### 導覽

#### `menu_select(int index)`

將 `menu_selected` 設為 `index`，清除任何待顯示的狀態訊息，並執行
**局部重繪**——只重新繪製先前選取與新選取的列。這樣可避免每次按鍵都進行
全螢幕刷新。

```
menu_select(index)
  ├── clear_status()        if a status message is pending
  ├── draw_menu_item(old)   repaint the deselected row
  └── draw_menu_item(new)   repaint the newly selected row
```

#### `menu_move(int direction)`

將選取位置移動 `+1`（向下）或 `-1`（向上），並在清單邊界處循環繞回。

```c
target = menu_selected + direction;
if (target < 0)             target = menu_count - 1;   /* wrap to bottom */
if (target >= menu_count)   target = 0;                /* wrap to top    */
menu_select(target);
```

---

### 繪圖

#### `draw_menu()`

全螢幕重繪。於啟動時、寫入操作失敗後，以及在快照系統擷取原始螢幕截圖時呼叫。

```
draw_menu()
  ├── draw_header()              clear + title + top separator
  ├── gfx_draw_string(…)        "Active: <ota_label>" in yellow
  ├── draw_sd_indicators()      "SD: FW RES" availability badges
  ├── gfx_hline(…)              section separator
  ├── draw_menu_item(0..N-1)    all visible items
  ├── gfx_hline(…)              footer separator
  ├── draw_footer_zone()        status message or "Power off to cancel"
  └── draw_button_hints()       virtual button icon bar
```

#### `draw_header()`

1. `gfx_clear(COLOR_BLACK)` — 清除整個螢幕
2. 兩次 `gfx_rect()` 呼叫 —— 裝飾用的白色雙層邊框外框
3. `gfx_draw_string()` —— 以青色置中顯示 "Recovery `VERSION_BOOTLOADER`"
4. `gfx_hline()` —— 標題下方的灰色水平分隔線

#### `draw_menu_item(int index)`

重新繪製單一列。被選取的項目會加上雙層邊框的高亮方塊
（`MENU_HIGHLIGHT`）與亮色文字（`MENU_HIGHLIGHT_TXT`）；未被選取的項目
則使用該項目自身的 `.color` 欄位。

```
draw_menu_item(index)
  ├── gfx_fill_rect(…)     clear the row background
  ├── if selected:
  │   ├── gfx_rect(…)      outer highlight border (MENU_HIGHLIGHT)
  │   └── gfx_rect(…)      inner highlight border, 1 px inset
  └── gfx_draw_string(…)   label text (MENU_HIGHLIGHT_TXT or item.color)
```

#### `draw_sd_indicators()`

讀取檔案層級靜態的 `sd_has_fw` 與 `sd_has_res` 旗標（由 `probe_sd_files()` 設定，詳見
[`factory_app_core_factory_update_actions.md`](factory_update_actions_dispatch.md)），
並在標題區內以靠右對齊的方式繪製 "FW"（綠色）及／或 "RES"（青色）標籤。

#### `draw_footer_zone()`

繪製下列其中一項：
- 當已設定狀態時，以 `last_status_color` 繪製目前的 `last_status_msg`；或
- 當沒有作用中的狀態時，繪製預設的灰暗 "Power off to cancel" 提示。

此函式會由 `show_status()` / `clear_status()` 呼叫以進行立即更新，**也會**由 `draw_menu()`
在完整重繪時呼叫，因此狀態列永遠保持一致。

---

### 狀態管理

#### `show_status(const char *msg, uint16_t color)`

將 `msg` 與 `color` 存入檔案靜態緩衝區，然後立即呼叫
`draw_footer_zone()`。供更新動作使用，可在不觸發整個螢幕重繪的情況下
回報進度或錯誤。

#### `clear_status()`

將 `last_status_msg[0]` 歸零，並重新繪製頁尾區域。當錯誤訊息出現後，
只要使用者移動游標，就會由 `menu_select()` 自動呼叫。

---

### 按鈕提示繪製

按鈕提示列是螢幕最下方的長條。它一律會顯示三個圓形圖示：**↑**（BTN_1，藍色）、
**↓**（BTN_2，藍色）、**✓**（BTN_3，綠色）。

#### `draw_button_hints()`

在 `BTN_HINT_BASE_Y` 處繪製分隔線，然後針對三個固定位置
（`BTN_HINT_CX1`、`BTN_HINT_CX2`、`BTN_HINT_CX3`）各自呼叫
`draw_button_hint_at()`。

#### `draw_button_hint_at(int cx, int cy, button_id_t btn, uint16_t color)`

繪製一個完整的圖示：
1. 在半徑 R 與 R-1 處繪製兩個同心圓——雙線輪廓
2. 分派至 `draw_up_arrow`、`draw_down_arrow` 或 `draw_check_mark`

所有圖示圖元都使用 `gfx_hline()` 呼叫，並採用依開發板 `BTN_CIRCLE_R`
縮放的精確像素座標。座標表是針對每種開發板版本手動調整的
（相對於 pibot r=20 參考值有不同的縮放比例）。

#### `draw_button_hint_pressed(button_id_t btn)`

在觸碰按下的瞬間，立即將單一提示重新著色為 `BTN_PRESSED_COLOR`（紫色）。
呼叫端會在短暫延遲後，以 `draw_button_hints()` 還原為一般顏色：

```
touch press detected
  ├── draw_button_hint_pressed(vbtn)   violet flash (instant)
  ├── buzzer_beep_short()              audible click
  ├── vTaskDelay(80 ms)               hold feedback visible
  ├── draw_button_hints()             restore blue/green colors
  └── dispatch_button(vbtn)           execute the action
```

---

### 圖示基元

三個圖示函式都接受 `(cx, cy)` 作為外框圓形的**中心**。

#### `draw_up_arrow(int cx, int cy, uint16_t color)`

以像素繪製的向上箭頭：7 列箭頭（自尖端向外加寬）位於 10 列箭柄之上。
座標以 r=20 的 pibot 參考值為基準，依 ×4/3（bzm）或 ×1.5（hmi / 070c）
進行縮放。

#### `draw_down_arrow(int cx, int cy, uint16_t color)`

向上箭頭的鏡像：10 列箭柄在上，加上 7 列收窄至尖端的箭頭。

#### `draw_check_mark(int cx, int cy, uint16_t color)`

雙臂勾號（✓）：一條較短的左臂往右下延伸至頂點，再加上一條往右上的
較長右臂。以 3–4 px 粗的水平掃描線繪製，並在頂點處加上連接列，
以維持視覺上的連續性。

#### `draw_circle(int cx, int cy, int r, uint16_t color)`

標準的中點圓演算法——利用 8 向八角對稱性繪製單像素掃描線。每個按鈕
提示會呼叫兩次（半徑 R 與 R-1），以產生兩像素寬的輪廓。

---

## 觸控命中測試

`touch_hint_hit_test(int x, int y)`（定義於
[`factory_app_core_factory_input_dispatch.md`](factory_menu_system.md)）
會將原始觸控座標轉譯為 `button_id_t`。對於任何位於 `BTN_HINT_BASE_Y`
之上的觸控，一律回傳 `BTN_NONE`。

依畫布幾何形狀的不同，會採用兩種欄位邊界策略：

### 螢幕三等分策略（直向面板：pibot、bzm）

```c
int col_w = SCREEN_WIDTH / 3;
if (x < col_w)       return BTN_1;
if (x < 2 * col_w)   return BTN_2;
return BTN_3;
```

當圖示在整个螢幕寬度上均勻分佈時,運作正常。

### 中點策略(寬型橫向主機板:hmi、070c、zx3d)

```c
int b12 = (BTN_HINT_CX1 + BTN_HINT_CX2) / 2;
int b23 = (BTN_HINT_CX2 + BTN_HINT_CX3) / 2;
if (x < b12)   return BTN_1;
if (x < b23)   return BTN_2;
return BTN_3;
```

在 480–800 px 寬的畫布上，這三個圖示會聚集在水平中心附近（±100 px）。若依螢幕三等分來切分，BTN_1 與 BTN_3 就會被分配到中間那條狹窄的帶狀區域。

---

## 資料流程：主事件迴圈

```mermaid
sequenceDiagram
    participant Main as app_main 迴圈
    participant ENC as encoder_read()
    participant BTN as button_wait_press()
    participant TCH as touch_read()
    participant MENU as 選單系統
    participant ACT as factory_update_actions

    Main->>ENC: 輪詢（非阻塞）
    alt 順時針旋轉
        ENC-->>Main: +1
        Main->>MENU: menu_move(-1)  [上]
    else 逆時針旋轉
        ENC-->>Main: -1
        Main->>MENU: menu_move(+1)  [下]
    end

    Main->>BTN: button_wait_press(100 ms timeout)
    alt 實體按鈕被按下
        BTN-->>Main: BTN_1 / BTN_2 / BTN_3
        Main->>MENU: dispatch_button(btn)
    end

    Main->>TCH: touch_read()（非阻塞）
    alt 新的觸控按下事件
        TCH-->>Main: touch_point_t {x, y, pressed=true}
        Main->>MENU: touch_hint_hit_test(x, y)
        alt 觸控點位於按鈕列內
            MENU-->>Main: BTN_1 / BTN_2 / BTN_3
            Main->>MENU: draw_button_hint_pressed()
            Main->>Main: vTaskDelay(80 ms)
            Main->>MENU: draw_button_hints()
            Main->>MENU: dispatch_button(vbtn)
        end
    end

    MENU->>ACT: execute_selected_action()
    ACT-->>MENU: show_status() 或 draw_menu()
```

---

## 元件互動圖

```mermaid
graph LR
    subgraph "factory_menu_system"
        MENU["draw_menu()\ndraw_menu_item()\nmenu_move()\nmenu_select()\nshow_status()\nclear_status()"]
        BTNH["draw_button_hints()\ndraw_button_hint_at()\ndraw_button_hint_pressed()"]
        ICONS["draw_up_arrow()\ndraw_down_arrow()\ndraw_check_mark()\ndraw_circle()"]
        BTNH --> ICONS
    end

    subgraph "factory_graphics"
        GFX["gfx_clear()\ngfx_draw_string()\ngfx_fill_rect()\ngfx_rect()\ngfx_hline()"]
    end

    subgraph "factory_input_dispatch"
        DISP["dispatch_button()\ntouch_hint_hit_test()"]
    end

    subgraph "factory_update_actions"
        UPD["execute_selected_action()\naction_boot_partition()\naction_sd_update()\naction_sd_update_res()\nprobe_sd_files()"]
    end

    subgraph "factory_visual_feedback"
        VFB["draw_flashing_screen()\ndraw_progress()\ndraw_result()"]
    end

    subgraph "factory_snapshot"
        SNAP["snapshot_take()\nsnapshot_check()"]
    end

    MENU -- gfx_* 基元圖形 --> GFX
    BTNH -- gfx_hline --> GFX
    ICONS -- gfx_hline --> GFX
    DISP -- "menu_move()\nexecute_selected_action()" --> MENU
    UPD -- "show_status()\ndraw_menu() on failure" --> MENU
    UPD -- "sd_has_fw / sd_has_res 旗標" --> MENU
    SNAP -- "draw_menu() 位於 snapshot_take() 內" --> MENU
    UPD --> VFB
```

---

## 啟動順序：選單建構

`app_main()`（請參見 [`factory_app_core_factory_app_entry.md`](factory_app_core_factory_app_entry.md)）
會先初始化硬體，然後根據可用的分割區動態建立選單：

```mermaid
flowchart TD
    A["restore_otadata_from_backup()"]
    B["hardware init\n(display · buttons · encoder · touch · buzzer)"]
    C{"app1 partition\npresent?"}
    D["menu_items:\n+ Boot app0 (white)"]
    E["+ 開機 app1（白色）"]
    F["+ SD → app1（綠色）"]
    G["+ SD → app0（綠色）"]
    H["+ SD → 資源（青色）\n一律放最後"]
    I["probe_sd_files()\n會設定 sd_has_fw / sd_has_res"]
    J["draw_menu()  ← 初始完整繪製"]
    K["進入主輪詢迴圈"]

    A --> B --> C
    C -- 是 --> D --> E --> G --> F --> H --> I --> J --> K
    C -- 否  --> D --> G --> H --> I --> J --> K
```

選單項目的顏色能一眼看出每個操作的風險等級：

| 顏色 | 意義 |
|---|---|
| **白色** | Boot 分割區——安全，不會寫入 flash |
| **綠色** | 從 SD 刷入韌體——取代 app 分割區 |
| **青色** | 從 SD 刷入資源——取代 `ui_resources` 分割區 |

---

## Snapshot 整合

當編入 `ENABLE_SNAPSHOT` 時，`snapshot_take()`（請參見
[`factory_app_core_factory_snapshot.md`](factory_sdcard.md)）
會透過 `draw_menu()` 或燒錄畫面那對函式觸發全螢幕重繪。
由於所有繪圖都使用相同的 `gfx_*` 基本圖形，snapshot 檔案會完整擷取
畫面上的內容，包括目前的選取反白與狀態訊息。

```mermaid
sequenceDiagram
    participant GPIO as GPIO0（BOOT 按鈕）
    participant SNAP as factory_snapshot
    participant MENU as 選單系統
    participant GFX as factory_graphics
    participant LCD as LCD 面板
    participant FILE as sdcard snap.raw

    GPIO->>SNAP: 邏輯低電位（去抖動 50 ms）
    SNAP->>GFX: gfx_snapshot_begin(filepath)
    Note over GFX: 開啟 FILE 並攔截所有 gfx_* 呼叫
    SNAP->>MENU: draw_menu()
    MENU->>GFX: gfx_clear / gfx_draw_string / gfx_hline
    GFX->>FILE: 寫入原始 RGB565 像素
    GFX->>LCD: 傳送至面板（正常顯示路徑）
    SNAP->>GFX: gfx_snapshot_end()
    Note over GFX: 關閉 FILE 並恢復正常模式
```

每個開發板的 `Factory/tools/raw2png/` 中都有 `snap2png.py` 工具，可將 `.raw`
檔案轉換為可檢視的 PNG。

---

## 錯誤處理與復原

| 情境 | 選單系統回應 |
|---|---|
| 更新動作呼叫 `show_status("…", COLOR_RED)` | 頁尾以紅色重新繪製；游標下次移動時由 `clear_status()` 自動清除 |
| 燒錄動作失敗 | `draw_menu()` 完整重繪 + `show_status("FAILED! …", COLOR_RED)` |
| `app_main` 中顯示器初始化失敗 | `abort()` — 選單永不啟動 |
| 啟動時缺少 SD 卡 | `probe_sd_files()` 使 `sd_has_fw/res = false`；SD 列不顯示任何內容 |
| 啟動後移除 SD 卡 | 更新動作透過 `show_status()` 回報 `"No SD card!"` |
| 找不到目標分割區 | 更新動作透過 `show_status()` 回報 `"Partition not found!"` |

頁尾狀態列是更新動作與選單之間唯一的意見回饋通道。每條失敗路徑最終都會呼叫
`draw_menu()`，以恢復乾淨、可互動的狀態，準備接受使用者的下一個動作。

---

## 關鍵設計決策

1. **不使用 LVGL／不使用 RTOS 任務** — 這支工廠應用程式是特權救援工具，
   必須在主韌體損毀時仍能運作。它直接使用底層的 `gfx_*` 圖層，
   並將所有工作執行在單一共 FreeRTOS 任務中。

2. **導覽時採局部重繪** — `menu_select()` 只重新繪製受影響的兩列。
   完整的 `draw_menu()` 保留給初始化、動作後的復原以及快照擷取使用，
   讓 UI 在緩慢的 SPI 面板上仍能保持反應靈敏。

3. **統一的輸入路徑** — `dispatch_button()` 同時接受實體按鈕 ID
   以及由 `touch_hint_hit_test()` 解析出的虛擬按鈕 ID。無論輸入來源為何
   （實體按鍵、編碼器或觸控），回應都完全相同。

4. **以常數而非 `#ifdef` 實現開發板可移植性** — 整個選單邏輯會依開發板
   各自複製一份，只有版面配置常數區塊不同。這使開發板專屬的版面問題易於
   局部化，並避免在繪製函式內出現複雜的條件編譯。

5. **觸控熱區大於繪製的圓形** — `touch_hint_hit_test()` 涵蓋提示列的完整高度，
   以及每個圖示周圍寬裕的水平帶狀範圍，讓在使用者在小尺寸觸控螢幕上
   不必精準瞄準也能輕鬆點擊。

6. **狀態在局部重繪間保持存活** — `last_status_msg[]` 與
   `last_status_color` 為檔案層靜態變數。`draw_footer_zone()` 一律從它們讀取，
   因此狀態列能在 `draw_menu_item()` 的局部重繪中存活下來，
   並在 `snapshot_take()` 中被正確地重現。
