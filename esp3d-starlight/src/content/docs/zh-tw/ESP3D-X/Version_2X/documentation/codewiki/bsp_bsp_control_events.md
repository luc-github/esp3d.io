---
title: "BSP 控制事件"
---

# BSP 控制事件

## 總覽

**BSP 控制事件**模組定義了統一的事件類型系統，供所有板級硬體輸入驅動程式與 LVGL UI 層溝通之用。它提供了一共享的詞彙 —— 類型、事件結構與自訂事件 ID —— 將實體硬體控制件（按鈕、編碼器、開關、電位器、觸控）連結到 LVGL 的畫面事件處理常式。每個支援實體輸入的板子，都會在其 BSP 元件內含一份專屬的該模組副本。

`pibot_pendant_v1_0` 板子另外還放置了 `esp3d_snapshot.h`，這支附屬標頭檔會在畫面快照期間追蹤顯示画面的訊框擷取狀態。

---

## 模組架構

```mermaid
graph TD
    subgraph BSP["BSP 層（每塊板子各一份）"]
        CT["control_types.h<br/><i>control_family_t 列舉</i><br/><i>自訂事件宣告</i>"]
        CTIMPL["control_types.c<br/><i>control_events_init()</i>"]
        CE["control_event.h<br/><i>control_event_t 結構體</i>"]
        SNAP["esp3d_snapshot.h<br/><i>snapshot_state_t</i><br/>（僅 pibot_pendant_v1_0）"]
    end

    subgraph PHYS["實體輸入驅動程式"]
        BTN["phy_buttons"]
        ENC["phy_encoder"]
        SW["phy_switch"]
        POT["phy_potentiometer"]
        TCH["touch_*"]
    end

    subgraph BINIT["板子初始化（board_init.c）"]
        BCB["button_read_cb()"]
        ECB["encoder_read_cb()"]
        SCB["switch_read_cb()"]
        PCB["potentiometer_read_cb()"]
        TKCB["touch_read_cb()"]
        FLUSH["lvgl_flush_cb()"]
    end

    subgraph LVGL["LVGL 事件系統"]
        REG["lv_event_register_id()"]
        SEND["lv_obj_send_event()"]
        SCR["作用中的畫面物件"]
    end

    CT --> CE
    CT --> CTIMPL
    CTIMPL -->|"於執行階段註冊"| REG
    REG -->|"指派 ID 給"| LV_EVT["LV_EVENT_SWITCH_PRESSED<br/>LV_EVENT_SWITCH_RELEASED<br/>LV_EVENT_POTENTIOMETER_CHANGED"]

    PHYS --> BINIT
    CE --> BCB
    CE --> ECB
    CE --> SCB
    CE --> PCB

    BCB -->|"LV_EVENT_PRESSED/RELEASED + control_event_t"| SEND
    ECB -->|"LV_EVENT_KEY + control_event_t"| SEND
    SCB -->|"LV_EVENT_SWITCH_PRESSED/RELEASED + control_event_t"| SEND
    PCB -->|"LV_EVENT_POTENTIOMETER_CHANGED + control_event_t"| SEND
    TKCB -->|"LV_INDEV_STATE_PRESSED/RELEASED"| LVGL

    SEND --> SCR

    SNAP -->|"由…取用"| FLUSH

    style SNAP fill:#ffe0b2,stroke:#e65100
    style LV_EVT fill:#e8f5e9,stroke:#2e7d32
```

---

## Files

| File | Board Scope | Purpose |
|---|---|---|
| `boards/*/components/bsp/control_types.h` | All boards with inputs | `control_family_t` enum + custom event extern declarations |
| `boards/*/components/bsp/control_types.c` | All boards with inputs | `control_events_init()` implementation |
| `boards/*/components/bsp/control_event.h` | All boards with inputs | `control_event_t` structure definition |
| `boards/pibot_pendant_v1_0/components/bsp/esp3d_snapshot.h` | PiBot Pendant V1.0 only | `snapshot_state_t` for display frame capture |

The module is replicated per board (not shared across boards). All boards carry identical content; board identity is embedded only in the file header comment.

---

## 開發板涵蓋範圍

| Board | control_event.h | control_types.c | esp3d_snapshot.h |
|---|:---:|:---:|:---:|
| `pibot_pendant_v1_0` | ✓ | ✓ | ✓ |
| `esp32s3_8048s070c` | ✓ | ✓ | — |
| `esp32s3_hmi43v3` | ✓ | ✓ | — |
| `esp32s3_zx3d50ce02s_usrc_4832` | ✓ | ✓ | — |
| `esp32s3_bzm_tft35_gt911` | ✓ | ✓ | — |
| `esp32s3_4827s043c` | ✓ | ✓ | — |
| `esp32s3_8048s043c` | ✓ | ✓ | — |
| `esp32s3_8048s050c` | ✓ | ✓ | — |
| `esp32s3_8048_touch_lcd_7` | ✓ | ✓ | — |
| `esp32_2432s028r` | ✓ | ✓ | — |
| `esp32_3248s035c` | ✓ | ✓ | — |
| `esp32_3248s035r` | ✓ | ✓ | — |
| `dlc32_max_lcd` | ✓ | — | — |
| `fysetc_wifi_pro` | — | — | — |

---

## 型別參考

### `control_family_t` — 輸入裝置家族分類器

Defined in `control_types.h`. Identifies the hardware family that originated a control event.

```c
typedef enum {
    CONTROL_FAMILY_BUTTONS      = 0, // Physical push buttons
    CONTROL_FAMILY_SWITCH,           // Multi-position rotary/toggle switch
    CONTROL_FAMILY_TOUCH,            // Touchscreen (reserved, future use)
    CONTROL_FAMILY_ENCODER,          // Incremental rotary encoder
    CONTROL_FAMILY_POTENTIOMETER     // Analog potentiometer
} control_family_t;
```

| 數值 | 編號 | 說明 |
|---|---|---|
| `CONTROL_FAMILY_BUTTONS` | 0 | 實體按壓按鈕（PiBot Pendant 最多 3 個） |
| `CONTROL_FAMILY_SWITCH` | 1 | 4 位置旋轉／撥動開關 |
| `CONTROL_FAMILY_TOUCH` | 2 | 觸控螢幕（保留供未來擴充） |
| `CONTROL_FAMILY_ENCODER` | 3 | 具方向與步數的增量式旋轉編碼器 |
| `CONTROL_FAMILY_POTENTIOMETER` | 4 | 映射至 0–100 範圍的類比電位器 |

---

### `control_event_t` —— 統一的控制事件負載

定義於 `control_event.h`。它以 `user_data` 指標的形式，隨每個源自控制件的 LVGL 事件一併傳遞。畫面在其事件回呼中收到此結構體，即可判斷是哪個控制件被觸發、屬於何種類型、以及數值為何。

```c
typedef struct {
    lv_indev_t       *indev;          // LVGL input device handle
    uint32_t          btn_id;         // Index of the button/position within its family
    lv_indev_type_t   type;           // LVGL indev type (BUTTON, ENCODER, POINTER…)
    control_family_t  family_id;      // Hardware family (see control_family_t)
    int32_t           steps;          // Encoder: ±1 per click; 0 for non-encoder inputs
    uint32_t          press_duration; // Duration of press in milliseconds (0 if not applicable)
} control_event_t;
```

| 欄位 | 類型 | 說明 |
|---|---|---|
| `indev` | `lv_indev_t *` | 產生此事件的 LVGL 輸入裝置控代（handle）。於讀取回呼時設定。 |
| `btn_id` | `uint32_t` | 以 0 起算的索引，標示該家族中哪個按鈕／位置被觸發。 |
| `type` | `lv_indev_type_t` | LVGL 原生的 indev 類型（`LV_INDEV_TYPE_BUTTON`、`LV_INDEV_TYPE_ENCODER`、`LV_INDEV_TYPE_POINTER`）。 |
| `family_id` | `control_family_t` | 語意上的家族；讓畫面能依硬體類型分支，而不必只檢視 `type`。 |
| `steps` | `int32_t` | 編碼器步進的方向與幅度（正規化為每個事件 ±1）。其他所有輸入家族皆為 `0`。 |
| `press_duration` | `uint32_t` | 按鈕在放開前被按住的時長（ms）。僅在 `RELEASED` 事件時計算；`PRESSED` 時為 `0`。 |

---

### 自訂的 LVGL 事件碼

在 `control_types.h` 中以 `extern` 宣告，並在 `control_types.c` 中定義與註冊。這些事件碼擴充了 LVGL 內建的事件集合，使開關與電位器事件不會與 LVGL 原生的元件事件處理相互衝突。

| 全域變數 | 類型 | 意義 |
|---|---|---|
| `LV_EVENT_SWITCH_PRESSED` | `lv_event_code_t` | 4 位置開關移動到新的位置 |
| `LV_EVENT_SWITCH_RELEASED` | `lv_event_code_t` | 4 位置開關從其位置釋放 |
| `LV_EVENT_POTENTIOMETER_CHANGED` | `lv_event_code_t` | 電位器數值變化超過所設定的門檻 |

這三者在建檔作用域（file scope）皆初始化為 `LV_EVENT_ALL`（無效的哨兵值），只有在呼叫 `control_events_init()` 之後，才會取得有效的執行階段 ID。

---

### `control_events_init()` —— 自訂事件註冊

```c
void control_events_init(void);
```

向 LVGL 的事件 ID 配置器註冊這三個自訂事件碼。**必須在 `lv_init()` 之後、任何輸入回呼觸發之前呼叫。** 實務上，`board_init()` 會在 LVGL 初始化完成之後、輸入裝置註冊之前，於 LVGL 的設定階段呼叫此函式。

```c
void control_events_init(void)
{
    LV_EVENT_SWITCH_PRESSED        = (lv_event_code_t)lv_event_register_id();
    LV_EVENT_SWITCH_RELEASED       = (lv_event_code_t)lv_event_register_id();
    LV_EVENT_POTENTIOMETER_CHANGED = (lv_event_code_t)lv_event_register_id();
}
```

---

### `snapshot_state_t` —— 顯示畫面訊框擷取狀態（PiBot Pendant V1.0）

定義於 `esp3d_snapshot.h`，並由 `#if ESP3D_SNAPSHOT_FEATURE` 進行條件編譯。全域實體 `g_snapshot` 在 `lvgl_flush_cb()` 內被存取，以便在 LVGL 算繪週期中攔截像素資料並寫入檔案。

```c
typedef struct {
    FILE                *file;              // Open output file
    volatile bool        error;             // Write error flag
    uint32_t             expected_pixels;   // Total pixels expected for one frame
    volatile uint32_t    captured_pixels;   // Pixels written so far (updated atomically)
    SemaphoreHandle_t    mutex;             // FreeRTOS mutex for concurrent access
    volatile bool        initialized;       // System initialised flag
    volatile bool        ongoing;           // Snapshot capture in progress
} snapshot_state_t;

extern snapshot_state_t g_snapshot;
```

| 欄位 | 存取方式 | 用途 |
|---|---|---|
| `file` | 由 `mutex` 保護 | 原始像素資料的寫入目的地 |
| `error` | `volatile` | 在 `fwrite` 失敗時設定；停止後續寫入 |
| `expected_pixels` | 擷取期間為唯讀 | 訊框完成的門檻 |
| `captured_pixels` | `volatile`，於 flush 回呼中更新 | 進度計數器；當 ≥ `expected_pixels` 時結束擷取 |
| `mutex` | `xSemaphoreTake(mutex, 0)`（非阻塞） | 防止 flush 回呼（Core 1 的 LVGL 任務）與快照控制器之間的競態 |
| `initialized` | 僅設定一次 | 防止在首次讀取之前就被使用 |
| `ongoing` | `volatile` | 啟用擷取的單一旗標；完成或發生錯誤時清除 |

> ⚠️ 在 `lvgl_flush_cb()` 內，此互斥鎖是以**零逾時**（`xSemaphoreTake(mutex, 0)`）取得的，以避免阻塞 LVGL 算繪管線。若 flush 時該互斥鎖正被快照控制器持有，該次 flush 週期仍會正常完成，只是不寫入該區域的快照資料。

---

## 資料流

### 控制事件生命週期

```mermaid
sequenceDiagram
    participant HW as 硬體驅動程式<br/>（phy_buttons / phy_switch / phy_encoder / phy_potentiometer）
    participant CB as LVGL 讀取回呼<br/>（button_read_cb / switch_read_cb / …）
    participant LVGL as LVGL 任務（Core 1）
    participant SCR as 作用中的畫面

    LVGL->>CB: 輪詢 indev（每個 LVGL tick）
    CB->>HW: 讀取硬體狀態
    HW-->>CB: 狀態 / 數值
    alt 狀態已變更
        CB->>CB: 填入 control_event_t
        CB->>LVGL: lv_obj_send_event(screen, event_code, &evt)
        LVGL->>SCR: 派送事件並附上 control_event_t 負載
        SCR->>SCR: 處理（依 family_id / btn_id / steps 分支）
    else 沒有變更
        CB-->>LVGL: data->state = RELEASED（無動作）
    end
```

### 各輸入家族的事件代碼對應

| Hardware | Read Callback | LVGL Event Code | `family_id` | Key Fields Used |
|---|---|---|---|---|
| Push buttons | `button_read_cb` | `LV_EVENT_PRESSED` / `LV_EVENT_RELEASED` | `CONTROL_FAMILY_BUTTONS` | `btn_id` (0–2), `press_duration` |
| Rotary encoder | `encoder_read_cb` | `LV_EVENT_KEY` | `CONTROL_FAMILY_ENCODER` | `steps` (±1 per event) |
| 4-pos switch | `switch_read_cb` | `LV_EVENT_SWITCH_PRESSED` / `LV_EVENT_SWITCH_RELEASED` | `CONTROL_FAMILY_SWITCH` | `btn_id` (0–3) |
| Potentiometer | `potentiometer_read_cb` | `LV_EVENT_POTENTIOMETER_CHANGED` | `CONTROL_FAMILY_POTENTIOMETER` | `steps` (mapped 0–100 value) |
| Touch | `touch_read_cb` | LVGL native pointer events | — | LVGL coordinates only; no `control_event_t` |

---

### 快照畫面擷取流程（PiBot Pendant V1.0）

```mermaid
sequenceDiagram
    participant CTRL as 快照控制器
    participant FLUSH as lvgl_flush_cb()<br/>（核心 1）
    participant FILE as SD 檔案

    CTRL->>CTRL: 設定 g_snapshot.ongoing = true
    CTRL->>CTRL: 開啟 FILE，設定 expected_pixels

    loop 每次 LVGL 渲染輸出
        FLUSH->>FLUSH: 檢查 g_snapshot.ongoing
        FLUSH->>FLUSH: xSemaphoreTake(mutex, 0)
        alt 成功取得互斥鎖
            FLUSH->>FILE: fwrite(px_map, 逐塊寫入，最多 120 B)
            FLUSH->>FLUSH: captured_pixels += area_pixels
            alt captured_pixels >= expected_pixels
                FLUSH->>FLUSH: ongoing = false（擷取完成）
            end
            FLUSH->>FLUSH: xSemaphoreGive(mutex)
        else 互斥鎖忙碌
            FLUSH->>FLUSH: 跳過寫入，繼續渲染
        end
        FLUSH->>FLUSH: 正常將點陣圖推送至 LCD 面板
    end
```

---

## 初始化時序

```mermaid
flowchart TD
    A["呼叫 board_init()"] --> B["lv_init()"]
    B --> C["control_events_init()"]
    C --> D["指派 LV_EVENT_SWITCH_PRESSED\n指派 LV_EVENT_SWITCH_RELEASED\n指派 LV_EVENT_POTENTIOMETER_CHANGED"]
    D --> E["init_lvgl()\n註冊顯示器＋輸入裝置"]
    E --> F["LVGL 任務啟動（Core 1）"]
    F --> G["每個 tick 輪詢輸入回呼"]
    G --> H["填入 control_event_t 並派發\n至作用中的畫面"]

    style C fill:#e3f2fd,stroke:#1565c0
    style D fill:#e8f5e9,stroke:#2e7d32
```

> ⚠️ **Critical constraint:** `control_events_init()` must be called **after** `lv_init()` and **before** any input device is registered. Calling it before `lv_init()` will cause `lv_event_register_id()` to return invalid codes; calling it after indev registration risks events firing before the codes are valid.

---

## 螢幕端事件處理模式

Screens receive `control_event_t *` via the LVGL event system. The canonical pattern for an event handler on the active screen:

```c
// Example: handling inputs on the active screen
static void my_screen_event_cb(lv_event_t *e)
{
    lv_event_code_t code = lv_event_get_code(e);
    control_event_t *ctrl = (control_event_t *)lv_event_get_param(e);

    if (code == LV_EVENT_PRESSED && ctrl != NULL) {
        if (ctrl->family_id == CONTROL_FAMILY_BUTTONS) {
            switch (ctrl->btn_id) {
                case 0: /* Button 0 pressed */ break;
                case 1: /* Button 1 pressed */ break;
                case 2: /* Button 2 pressed */ break;
            }
        }
    }

    if (code == LV_EVENT_RELEASED && ctrl != NULL) {
        if (ctrl->family_id == CONTROL_FAMILY_BUTTONS) {
            // ctrl->press_duration holds hold time in ms
        }
    }

    if (code == LV_EVENT_SWITCH_PRESSED && ctrl != NULL) {
        // ctrl->btn_id is the switch position (0–3)
    }

    if (code == LV_EVENT_KEY && ctrl != NULL) {
        if (ctrl->family_id == CONTROL_FAMILY_ENCODER) {
            // ctrl->steps is +1 (CW) or -1 (CCW)
        }
    }
}
```

若要查看處理這些事件模式的 CNC 專用畫面範例，請參閱 [CNC Common Screens](cnc_shared.md) 文件中的畫面實作。

---

## 相依性

```mermaid
graph LR
    CE["control_event.h"] -->|包含| CT["control_types.h"]
    CT -->|包含| LV["lvgl.h"]
    CTIMPL["control_types.c"] -->|包含| CT
    SNAP["esp3d_snapshot.h"] -->|包含| LV
    SNAP -->|包含| FREERTOS["freertos/semphr.h\nfreertos/task.h"]

    BI["board_init.c"] -->|包含| CE
    BI -->|包含| CT
    BI -->|包含| SNAP
    BI -->|使用| PHYS["bsp_physical_inputs\n(phy_buttons / phy_encoder\n/ phy_switch / phy_potentiometer)"]
```

| 相依項目 | 類型 | 說明 |
|---|---|---|
| `lvgl.h` | 外部函式庫 | 提供 `lv_indev_t`、`lv_indev_type_t`、`lv_event_code_t`、`lv_event_register_id()` |
| FreeRTOS（`semphr.h`、`task.h`） | ESP-IDF 元件 | 僅 `snapshot_state_t` 需要；由 `ESP3D_SNAPSHOT_FEATURE` 條件式編譯保護 |
| [bsp_physical_inputs](bsp_physical_inputs.md) | 同層 BSP 模組 | `board_init.c` 中讀取回呼所使用的實體驅動程式 |
| [bsp_bsp_board_initialization](bsp_bsp_board_initialization.md) | 同層 BSP 模組 | `board_init()` 擁有會產生 `control_event_t` 的讀取回呼，並呼叫 `control_events_init()` |

---

## 設計備註

### 為何採用各主機板各自的副本，而非共用標頭檔？

每塊主機板都建置為獨立的 ESP-IDF 元件，各自擁有自己的 CMake 範圍。若採用共用元件，就需要明確的跨元件 include，並且會將各主機板的 BSP 彼此耦合。各主機板各自保留副本的策略，讓每塊主機板都能自成一體，也讓未来的主機板可以獨立擴充或偏離 `control_family_t`，而不影響其他主機板。

### 為何為開關與電位器使用自訂事件代碼？

LVGL 原生的按鈕事件代碼（`LV_EVENT_PRESSED`、`LV_EVENT_RELEASED`）適合用於按鍵，因為 LVGL 的元件系統不會在畫面層級攔截它們。然而，開關位置變化與電位器數值變化在 LVGL 中並沒有對應的原生事件，因此需要不同的代碼，讓畫面處理常式能明確地分流。使用 `lv_event_register_id()` 可確保所配置的代碼永遠不會與目前或未來 LVGL 內建代碼衝突。

### 按鍵與開關的事件代碼選擇

按鍵沿用 `LV_EVENT_PRESSED`/`LV_EVENT_RELEASED`（LVGL 標準代碼），而非自訂代碼。這是刻意的設计：按鍵自然對應 LVGL 的按下／放開模型，而畫面物件上監聽這些事件的既有 LVGL 元件也能正確反應。`control_event_t` 的負載（`family_id = CONTROL_FAMILY_BUTTONS`、`btn_id`）提供了足夠的上下文，讓畫面能將按鍵事件與其他按下／放開來源區分開來。

### 快照擷取設計（PiBot Pendant V1.0）

快照是在 LVGL 的 flush 週期期間擷取原始像素資料，而非在其之後，藉此避免第二次算繪。`lvgl_flush_cb` 中的非阻塞 mutex（`timeout = 0`）至關重要：它確保顯示管線絕不會因為等待快照控制器而停滯。擷取期間錯過某個 flush 週期是可以接受的——那些被錯過的 flush 的像素資料， simply 就不會為该算繪區域擷取——而完成檢查（`captured_pixels >= expected_pixels`）能正確處理部分 flush 的畫面格。
