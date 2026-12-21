---
title: "factory_input_dispatch"
---

# factory_input_dispatch

## 簡介

`factory_input_dispatch` 模組是工廠還原應用的**統一輸入閘道**。它提供一個輕量的抽象層，將所有實體與虛擬輸入事件——硬體按鈕、旋轉編碼器與觸控螢幕點擊——正規化為單一的、以 `button_id_t` 為基礎的動作串流，供選單系統取用。

整個模組僅由兩個函式構成：

| 函式 | 角色 |
|---|---|
| `dispatch_button(button_id_t)` | 將邏輯按鈕 ID 對應至選單操作 |
| `touch_hint_hit_test(int x, int y)` | 將原始觸控座標對應至邏輯按鈕 ID |

此模組是無狀態的；它本身不持有任何資料，並直接實作於各開發板的 `Factory/main/main.c` 中。在工廠應用裡，全部 11 塊支援的開發板都存在此模組。

---

## 在工廠應用中的位置

工廠還原應用是一個獨立的 ESP-IDF 應用程式，位於 `factory` 分割區中。它不依賴 LVGL、FreeRTOS 任務或主韌體堆疊。所有 UI 都是透過 `gfx` 模組，以原始像素操作直接繪製。

```mermaid
graph TD
    subgraph 工廠應用程式
        APP[app_main]
        DISP[factory_input_dispatch<br/>dispatch_button · touch_hint_hit_test]
        MENU[factory_menu_system<br/>menu_move · menu_select]
        ACTIONS[factory_update_actions<br/>execute_selected_action]
        GFX[factory_graphics<br/>gfx_* · draw_*]
        VFB[factory_visual_feedback<br/>draw_button_hint_pressed<br/>draw_button_hints]
    end

    subgraph 硬體驅動程式
        BTN[factory_buttons<br/>button_wait_press]
        ENC[factory_encoder<br/>encoder_read]
        TCH[factory_touch<br/>touch_read]
        BUZ[factory_buzzer<br/>buzzer_beep_short]
    end

    APP -->|編碼器增量| MENU
    APP -->|button_id_t| DISP
    APP -->|觸控座標| DISP
    DISP -->|menu_move| MENU
    DISP -->|execute| ACTIONS
    ACTIONS --> GFX
    MENU --> GFX
    APP --> VFB
    BTN --> APP
    ENC --> APP
    TCH --> APP
    VFB --> BUZ

    style DISP fill:#2a4a7f,color:#fff,stroke:#4a7abf
```

For the broader factory application context — including OTA update actions, SD file probing, and the menu draw pipeline — see [factory_app_entry.md](factory_app_entry.md).

---

## Architecture

### 輸入多工處理

The factory main loop polls three input sources on every iteration. They converge at `dispatch_button()`:

```mermaid
graph LR
    ENC["旋轉編碼器<br/>encoder_read()"]
    BTN["實體按鈕<br/>button_wait_press(100ms)"]
    TCH["觸控螢幕<br/>touch_read()"]

    subgraph factory_input_dispatch
        HIT["touch_hint_hit_test(x,y)"]
        DISP["dispatch_button(btn)"]
    end

    MENU["menu_move(±1)"]
    ACT["execute_selected_action()"]

    ENC -- "順時針 → -1<br/>逆時針 → +1" --> MENU
    BTN -- "button_id_t" --> DISP
    TCH -- "x, y" --> HIT
    HIT -- "button_id_t 或 BTN_NONE" --> DISP
    DISP -- "BTN_1 / BTN_2" --> MENU
    DISP -- "BTN_3" --> ACT
```

> **為什麼編碼器會略過 `dispatch_button()`？**
> 編碼器回傳的是有號數量的增量（正數 = CW、負數 = CCW），其中已經內含方向資訊。若透過 `button_id_t` 進行轉換，就必須經過兩步驟的對應，卻得不到任何好處。`menu_move()` 會被直接呼叫，抵達與 `dispatch_button()` 相同的呼叫點。

---

## 函式

### `dispatch_button`

```c
static void dispatch_button(button_id_t btn);
```

將邏輯按鈕識別碼對應到選單操作。這是實體與虛擬按鈕路徑中，唯一會呼叫到 `menu_move()` 與 `execute_selected_action()` 的位置。

**參數**

| 參數 | 型別 | 說明 |
|---|---|---|
| `btn` | `button_id_t` | 邏輯按鈕識別碼。值為：`BTN_1`、`BTN_2`、`BTN_3`、`BTN_NONE` |

**分派表**

| `btn` 值 | 操作 | 效果 |
|---|---|---|
| `BTN_1` | `menu_move(-1)` | 將選取上移（循環至最後一項） |
| `BTN_2` | `menu_move(+1)` | 將選取下移（循環至第一項） |
| `BTN_3` | `execute_selected_action()` | 確認目前的選取項目 |
| `BTN_NONE` | *（無操作）* | 靜默忽略 |

**實作（所有開發板皆相同）**

```c
static void dispatch_button(button_id_t btn)
{
    switch (btn) {
        case BTN_1:
            menu_move(-1);  /* Up */
            break;
        case BTN_2:
            menu_move(+1);  /* Down */
            break;
        case BTN_3:
            execute_selected_action();
            break;
        default:
            break;
    }
}
```

**呼叫位置**

1. **實體按鈕路徑** — 每次主迴圈迭代呼叫一次,逾時時間為 100 ms:
   ```c
   dispatch_button(button_wait_press(100));
   ```
2. **Touch path** — 在 hit-testing 與視覺／聽覺回饋之後呼叫：
   ```c
   button_id_t vbtn = touch_hint_hit_test(touch.x, touch.y);
   if (vbtn != BTN_NONE) {
       draw_button_hint_pressed(vbtn);
       buzzer_beep_short();
       vTaskDelay(pdMS_TO_TICKS(80));
       draw_button_hints();
       dispatch_button(vbtn);
   }
   ```

---

### `touch_hint_hit_test`

```c
static button_id_t touch_hint_hit_test(int x, int y);
```

將原始觸控螢幕座標對轉換為邏輯上的 `button_id_t`，方式是測試點擊是否落在螢幕底部三個虛擬按鈕區域中的其中一個。

**參數**

| 參數 | 類型 | 說明 |
|---|---|---|
| `x` | `int` | 邏輯畫布像素中的水平觸控座標 |
| `y` | `int` | 邏輯畫布像素中的垂直觸控座標 |

**傳回值**

| 傳回值 | 條件 |
|---|---|
| `BTN_NONE` | `y < BTN_HINT_BASE_Y` — 點擊位於按鈕提示列上方 |
| `BTN_1` | 點擊落在左側按鈕區域 |
| `BTN_2` | 點擊落在中央按鈕區域 |
| `BTN_3` | 點擊落在右側按鈕區域 |

點擊區域刻意涵蓋**提示列的完整高度**，而不僅是繪製出的圓形範圍，以便在小型顯示器上提供可靠的觸控目標。

---

## 點擊測試演算法：兩種變體

`touch_hint_hit_test` 函式有兩種不同的邊界計算策略，於編譯時期依各開發板的螢幕幾何來選擇。兩者共用相同的 `BTN_HINT_BASE_Y` Y 軸閘門。

### 變體 A — 三等分切分（直向／窄螢幕）

用於顯示畫布**寬度 ≤ 320 px** 的開發板（直向排列）。

```c
static button_id_t touch_hint_hit_test(int x, int y)
{
    if (y < BTN_HINT_BASE_Y) {
        return BTN_NONE;
    }

    int col_w = SCREEN_WIDTH / 3;
    if (x < col_w)          { return BTN_1; }
    else if (x < 2 * col_w) { return BTN_2; }
    else                    { return BTN_3; }
}
```

在寬度為 320 px 的畫布上,三個圖示中心點(`BTN_HINT_CX1/2/3`)會落在 x = 60、160、260 px 處。三等份欄位(0–106、107–213、214–320)正好緊密框住每個圖示——這種簡單劃分已足夠精確。

### 變體 B——中心點之間的中點劃分(寬螢幕/橫向螢幕)

用於顯示畫布**寬度 > 400 px** 的主板(橫向玻璃面板或寬向旋轉面板)。

```c
static button_id_t touch_hint_hit_test(int x, int y)
{
    if (y < BTN_HINT_BASE_Y) {
        return BTN_NONE;
    }

    /* Column boundaries are the midpoints between the actual button centres.
     * On wide landscape canvases the icons cluster around screen centre
     * (BTN_HINT_CX1/2/3), so splitting the full screen width into thirds
     * maps BTN_1 and BTN_3 into the wrong (middle) column. */
    int boundary_1_2 = (BTN_HINT_CX1 + BTN_HINT_CX2) / 2;
    int boundary_2_3 = (BTN_HINT_CX2 + BTN_HINT_CX3) / 2;
    if (x < boundary_1_2)       { return BTN_1; }
    else if (x < boundary_2_3)  { return BTN_2; }
    else                        { return BTN_3; }
}
```

在 800 px 寬的畫布上,圖示中心會落在 x = 300、400、500 px——全部位於畫面的中間 25%。若採簡單的平均三等分(邊界在 267 與 533 px),BTN_1 與 BTN_3 就會被擠進中間欄。以中點作為邊界(350 與 450 px)則能讓每個區域都以自己的圖示為中心。

### 為何固定的 ±100 px 偏移量會決定演算法的選擇

所有開發板都以相同的公式定義圖示中心:

```c
#define BTN_HINT_CX1  (SCREEN_WIDTH / 2 - 100)
#define BTN_HINT_CX2  (SCREEN_WIDTH / 2)
#define BTN_HINT_CX3  (SCREEN_WIDTH / 2 + 100)
```

200 px 的總間距是固定的，不會因螢幕寬度而改變。在 272 px 的直向畫布（Variant A 電路板）上，圖示幾乎佔滿整個寬度；但在 800 px 的橫向畫布（Variant B 電路板）上，圖示只佔中央的 25 %，使得 1/3 的分割方式在幾何上是錯誤的。

### 依電路板選擇 Variant

```mermaid
graph TD
    W{螢幕寬度}
    W -->|"≤ 320 px（直向）"| VA["變體 A<br/>SCREEN_WIDTH / 3"]
    W -->|"> 400 px（寬／橫向）"| VB["變體 B<br/>圖示中心之間的中點"]

    VA --> BA[esp32_3248s035c<br/>320 × 480]
    VA --> BB[esp32_3248s035r<br/>320 × 480]
    VA --> BC[esp32s3_4827s043c<br/>272 × 480]

    VB --> BD[esp32s3_8048s043c]
    VB --> BE[esp32s3_8048s050c]
    VB --> BF[esp32s3_8048_touch_lcd_7]
    VB --> BG[esp32s3_8048s070c]
    VB --> BH[esp32s3_bzm_tft35_gt911]
    VB --> BI[esp32s3_hmi43v3]
    VB --> BJ[esp32s3_zx3d50ce02s_usrc_4832]
    VB --> BK[pibot_pendant_v1_0]
```

---

## 按鈕提示列幾何

三個虛擬按鈕區域共用相同的版面配置。這些常數會依開發板進行縮放（圓形半徑與字型大小而異），但所有開發板上的拓撲關係皆完全相同。

```
┌─────────────────────────────────────────────┐  ← y = 0 (screen top)
│                                             │
│               Menu items                   │
│                                             │
├─────────────────────────────────────────────┤  ← STATUS_Y - 7 (separator)
│              Status message                 │
├─────────────────────────────────────────────┤  ← BTN_HINT_BASE_Y (separator)
│                                             │
│   [↑ BTN_1]       [↓ BTN_2]       [✓ BTN_3]│
│                                             │
└─────────────────────────────────────────────┘  ← y = SCREEN_HEIGHT
      CX1               CX2              CX3
 (WIDTH/2 - 100)    (WIDTH/2)     (WIDTH/2 + 100)
```

| 常數 | 公式 | 說明 |
|---|---|---|
| `BTN_HINT_BASE_Y` | `SCREEN_HEIGHT - BTN_HINT_H` | 分隔線的 Y 座標 |
| `BTN_HINT_H` | `2 * BTN_CIRCLE_R + 9` | 提示列的總高度 |
| `BTN_HINT_CY` | `BTN_HINT_BASE_Y + 5 + BTN_CIRCLE_R` | 三個圖示圓形的垂直中心 |
| `BTN_HINT_CX1` | `SCREEN_WIDTH / 2 - 100` | BTN_1（向上箭頭）的中心 X 座標 |
| `BTN_HINT_CX2` | `SCREEN_WIDTH / 2` | BTN_2（向下箭頭）的中心 X 座標 |
| `BTN_HINT_CX3` | `SCREEN_WIDTH / 2 + 100` | BTN_3（核取記號）的中心 X 座標 |

**各開發板專用的圓形半徑（`BTN_CIRCLE_R`）**

| 開發板群組 | `BTN_CIRCLE_R` | `FONT_WIDTH` × `FONT_HEIGHT` |
|---|---|---|
| esp32_3248s035c / esp32_3248s035r | 27 px | 11 × 21 |
| esp32s3_4827s043c | 22 px | 8 × 16 |
| esp32s3_8048* / pibot_pendant_v1_0 | 30 px | 12 × 24 |

---

## 資料流

### 完整的輸入處理流程

```mermaid
sequenceDiagram
    participant HW as 硬體（編碼器／按鈕／觸控）
    participant MAIN as app_main 輪詢週期
    participant HIT as touch_hint_hit_test
    participant DISP as dispatch_button
    participant NAV as menu_move
    participant ACT as execute_selected_action
    participant VFB as 視覺＋聽覺回饋

    Note over MAIN: 每次輪詢迭代

    HW->>MAIN: encoder_read() 回傳帶符號的增量
    alt delta != 0
        MAIN->>NAV: menu_move(±1)－直接，繞過 dispatch_button
    end

    HW->>MAIN: button_wait_press(100ms) 回傳 btn
    MAIN->>DISP: dispatch_button(btn)
    alt BTN_1 或 BTN_2
        DISP->>NAV: menu_move(±1)
    else BTN_3
        DISP->>ACT: execute_selected_action()
    end

    HW->>MAIN: touch_read() 傳回 (x, y, pressed)
    alt pressed and not touch_was_pressed
        MAIN->>HIT: touch_hint_hit_test(x, y)
        HIT-->>MAIN: button_id_t
        alt vbtn != BTN_NONE
            MAIN->>VFB: draw_button_hint_pressed(vbtn)
            MAIN->>VFB: buzzer_beep_short()
            MAIN->>MAIN: vTaskDelay(80ms)
            MAIN->>VFB: draw_button_hints()
            MAIN->>DISP: dispatch_button(vbtn)
        end
    end
    MAIN->>MAIN: touch_was_pressed = touch.pressed
```

### 觸控按壓回饋時序

當觸控事件產生有效的 `button_id_t` 時，主迴圈會在派送之前插入視覺與聽覺回饋。這樣即使後續動作（例如燒錄韌體）需要數秒鐘，使用者仍能看見並聽見確認回饋。

```mermaid
sequenceDiagram
    participant APP as 主迴圈
    participant VFB as 視覺＋蜂鳴器
    participant DISP as dispatch_button

    APP->>VFB: draw_button_hint_pressed(vbtn)
    Note right of VFB: 將圓形重新著色為 BTN_PRESSED_COLOR
    APP->>VFB: buzzer_beep_short()
    Note right of VFB: 短促的可聞聲響
    APP->>APP: vTaskDelay(80ms)
    Note right of APP: 保持顯示按壓顏色
    APP->>VFB: draw_button_hints()
    Note right of VFB: 恢復正常顏色
    APP->>DISP: dispatch_button(vbtn)
    Note right of DISP: 執行動作
```

---

## 主機板能力矩陣

並非所有主機板都焊接了所有的輸入週邊。輸入派工程式碼在各處都完全相同；未焊接的週邊會在 `hw_config.h` 中被指派為 `GPIO_NUM_NC`，並在驅動程式層級變成靜默的空操作（no-op）。

| 主機板 | 實體按鍵 | 編碼器 | 蜂鳴器 | 觸控 | 碰撞測試變體 |
|---|---|---|---|---|---|
| `esp32_3248s035c` | — | — | — | ✓ XPT2046 | A |
| `esp32_3248s035r` | — | — | — | ✓ XPT2046 | A |
| `esp32s3_4827s043c` | — | — | — | ✓ | A |
| `esp32s3_8048s043c` | — | — | — | ✓ | B |
| `esp32s3_8048s050c` | — | — | — | ✓ | B |
| `esp32s3_8048_touch_lcd_7` | — | — | — | ✓ | B |
| `esp32s3_8048s070c` | — | — | — | ✓ | B |
| `esp32s3_bzm_tft35_gt911` | — | — | — | ✓ GT911 | B |
| `esp32s3_hmi43v3` | — | — | — | ✓ | B |
| `esp32s3_zx3d50ce02s_usrc_4832` | — | — | — | ✓ | B |
| `pibot_pendant_v1_0` | ✓ GPIO | ✓ GPIO | ✓ GPIO | ✓ | B |

`pibot_pendant_v1_0` 是唯一出貨時焊接了所有輸入週邊的主機板。在所有其他主機板上，虛擬觸控按鍵是唯一的導覽方式。

---

## 觸控去抖動

主迴圈維護單一 `bool touch_was_pressed` 狀態變數。`dispatch_button()` 只會在觸控訊號的**上升緣**被觸發——也就是從未按下到按下的那個轉折——藉此避免在持續按住或殘留觸控時重複派工。

```c
bool touch_was_pressed = false;

while (1) {
    /* ... encoder and button polling ... */

    touch_point_t touch = touch_read();
    if (touch.pressed && !touch_was_pressed) {
        button_id_t vbtn = touch_hint_hit_test(touch.x, touch.y);
        if (vbtn != BTN_NONE) {
            /* feedback + dispatch */
        }
    }
    touch_was_pressed = touch.pressed;  /* update edge-detect state */
}
```

---

## 與同層模組的整合

`factory_input_dispatch` 是一個純粹的**橋接層**。除了派發表與命中測試幾何計算之外，它不引入任何業務邏輯。所有工作都委派給下列模組。

| 被呼叫的函式 | 模組 | 用途 |
|---|---|---|
| `menu_move(direction)` | [factory_menu_system.md](factory_menu_system.md) | 移動選取游標（前進或後退）並重新繪製 |
| `execute_selected_action()` | [factory_update_actions_dispatch.md](factory_update_actions_dispatch.md) | 執行目前所選選單項目的動作 |
| `draw_button_hint_pressed(btn)` | [factory_visual_feedback.md](factory_visual_feedback.md) | 重新著色某個虛擬按鈕圓形，以表示已按下 |
| `draw_button_hints()` | [factory_visual_feedback.md](factory_visual_feedback.md) | 以正常顏色重新繪製全部三個虛擬按鈕圓形 |
| `buzzer_beep_short()` | [factory_snapshot.md](factory_snapshot.md) | 發出短促的確認音 |
| `button_wait_press(ms)` | [physical_inputs.md](physical_inputs.md) | 短暫阻塞並回傳實體 GPIO 按鈕的 `button_id_t` |
| `encoder_read()` | [physical_inputs.md](physical_inputs.md) | 非阻塞地讀取旋轉編碼器的位置增量 |
| `touch_read()` | [bsp_touch_controllers.md](bsp_touch_controllers.md) | 非阻塞地讀取目前觸控點 |

---

## 設計限制

- **單執行緒**：整個工廠應用在單一 FreeRTOS 任務的 `app_main` 中執行。沒有中斷服務常式（ISR）或背景任務在派發輸入；一切都在主迴圈中以輪詢方式處理。
- **100 ms 按鈕輪詢視窗**：`button_wait_press(100)` 每次迭代最多阻塞 100 ms。這能在不使編碼器與觸控輪詢變得遲鈍的情況下，對實體按鈕進行去抖動。
- **觸控上升緣偵測**：透過 `touch_was_pressed` 邊緣偵測變數，`dispatch_button()` 只在按下的瞬間被呼叫，而不是在持續按住期間。
- **不依賴 LVGL**：工廠應用直接透過 `gfx_*` 基元繪製。沒有 LVGL 事件回呼、任務同步需求或計時器限制。
- **無狀態模組**：`dispatch_button` 與 `touch_hint_hit_test` 都不持有靜態變數。所有選單狀態都由 `factory_menu_system` 擁有。
- **先回饋、後動作**：視覺與聽覺回饋會先送出，並等待 80 ms 延遲過去，才呼叫 `dispatch_button()`。這確保即使後續動作阻塞較長時間，使用者仍已收到確認。
