---
title: "BSP 主機板初始化 — 觸控子系統"
---

# BSP 主機板初始化 — 觸控子系統

`bsp_board_initialization_touch` 模組為每一塊內建電容式觸控螢幕的主機板提供觸控控制器初始化與 LVGL 輸入裝置整合層。它位於板級 BSP 之內，並作為 `board_init()` 的一部分被呼叫，透過共用的狀態機將硬體觸控 IC 接到 LVGL 的指標輸入裝置模型，該狀態機同時負責處理 activity-manager 的喚醒事件。

---

## 目錄

1. [總覽](#總覽)
2. [模組在 BSP 階層中的位置](#模組在-bsp-階層中的位置)
3. [支援的主機板與觸控控制器](#支援的開發板與觸控控制器)
4. [架構](#architecture)
5. [元件說明](#元件說明)
   - [init_touch_controller](#init_touch_controller)
   - [touch_read_cb](#touch_read_cb)
6. [喚醒狀態機](#喚醒狀態機)
7. [資料流](#資料流)
8. [各主機板的差異](#各主機板的差異)
9. [LVGL 整合](#lvgl-整合)
10. [初始化順序](#初始化順序)
11. [相依性](#相依性)
12. [重要限制](#重要限制)

---

## 總覽

本模組支援的每一塊主機板都使用透過 I2C 連接的電容式觸控 IC。本模組負責兩項任務：

- **硬體初始化**（`init_touch_controller`）：啟動 I2C 匯流排並設定觸控 IC 驅動程式，使其開始輸出原始觸控座標。
- **LVGL 橋接**（`touch_read_cb`）：作為 LVGL 輸入裝置的讀取回呼，將原始觸控資料轉為 LVGL 指標事件，同時執行 activity-manager 喚醒協定。

本模組由 `ESP3D_TOUCH_FEATURE` 編譯期旗標保護；在未啟用該旗標的主機板上，這些函式會被完全編譯排除。

---

## 模組在 BSP 階層中的位置

```mermaid
graph TD
    board_init["board_init()"]
    init_touch["init_touch_controller()"]
    init_lvgl["init_lvgl() - [bsp_board_initialization_lvgl]"]
    touch_cb["touch_read_cb() - 註冊為 lv_indev"]
    display_cb["lvgl_flush_cb() - [bsp_board_initialization_display]"]
    activity["activity_manager - [核心平台]"]
    touch_drv["觸控 IC 驅動程式 - [bsp_touch_controllers]"]
    i2c_bus["bus_i2c - [bsp_bus_drivers]"]

    board_init --> init_touch
    board_init --> init_lvgl
    init_touch --> i2c_bus
    init_touch --> touch_drv
    init_lvgl --> touch_cb
    init_lvgl --> display_cb
    touch_cb --> touch_drv
    touch_cb --> activity
```

`bsp_board_initialization_touch` is a child of [`bsp_board_initialization`](bsp_board_initialization.md). Its sibling sub-modules are:

| Sibling module | Responsibility |
|---|---|
| [`bsp_board_initialization_lvgl`](bsp_board_initialization_lvgl.md) | LVGL library init, tick timer, draw buffers |
| [`bsp_board_initialization_display`](bsp_board_initialization_display.md) | `lvgl_flush_cb`, VSYNC/i80 flush-ready callbacks |
| [`bsp_board_initialization_inputs`](bsp_board_initialization_inputs.md) | Buttons, encoder, switch, potentiometer (pibot only) |

---

## 支援的開發板與觸控控制器

| Board | Source file | Touch IC | I2C bus setup | Coordinate scaling |
|---|---|---|---|---|
| `esp32s3_8048s070c` | `boards/esp32s3_8048s070c/components/bsp/board_init.c` | **GT911** | Dedicated port | **Yes** — GT911 native resolution → display pixels |
| `esp32s3_bzm_tft35_gt911` | `boards/esp32s3_bzm_tft35_gt911/components/bsp/board_init.c` | **GT911** | Dedicated port | No |
| `esp32s3_hmi43v3` | `boards/esp32s3_hmi43v3/components/bsp/board_init.c` | **FT5x06** | Shared with TCA9554 IO expander | No |
| `esp32s3_zx3d50ce02s_usrc_4832` | `boards/esp32s3_zx3d50ce02s_usrc_4832/components/bsp/board_init.c` | **FT5x06** | Dedicated port | No |
| `pibot_pendant_v1_0` | `boards/pibot_pendant_v1_0/components/bsp/board_init.c` | **FT6336U** | Dedicated port | No |

Driver details for GT911, FT5x06, and FT6336U are documented in [`bsp_touch_controllers`](bsp_touch_controllers.md).

---

## Architecture

```mermaid
graph LR
    subgraph Hardware
        IC_GT911["GT911\n(I2C)"]
        IC_FT5X06["FT5x06\n(I2C)"]
        IC_FT6336U["FT6336U\n(I2C)"]
    end

    subgraph bsp_touch_controllers
        drv_gt911["touch_gt911_read()\ntouch_gt911_configure()"]
        drv_ft5x06["touch_ft5x06_read()\ntouch_ft5x06_configure()"]
        drv_ft6336u["touch_ft6336u_read()\ntouch_ft6336u_configure()"]
    end

    subgraph bsp_board_initialization_touch
        init_touch["init_touch_controller()"]
        read_cb["touch_read_cb()"]
        state["靜態狀態\nlast_pressed_state\ntouch_consumed_for_wakeup"]
    end

    subgraph activity_manager
        activity["activity_process_event()"]
    end

    subgraph LVGL
        indev["lv_indev_t 指標\nlv_indev_data_t"]
    end

    IC_GT911 -->|I2C| drv_gt911
    IC_FT5X06 -->|I2C| drv_ft5x06
    IC_FT6336U -->|I2C| drv_ft6336u

    drv_gt911 --> init_touch
    drv_ft5x06 --> init_touch
    drv_ft6336u --> init_touch

    drv_gt911 --> read_cb
    drv_ft5x06 --> read_cb
    drv_ft6336u --> read_cb

    read_cb <--> state
    read_cb --> activity
    read_cb --> indev
```

---

## 元件說明

### `init_touch_controller`

```c
static esp_err_t init_touch_controller(void);
```

**用途：** 啟動 I2C 匯流排並設定主機板專屬的觸控 IC。

**行為（hmi43v3 以外的所有主機板）：**

```mermaid
flowchart TD
    A([呼叫 init_touch_controller]) --> B["bus_i2c_init\n(port, SDA, SCL, freq)"]
    B --> C{I2C 正常？}
    C -- 否 --> D[esp3d_log_e\nreturn ESP_FAIL]
    C -- 是 --> E["touch_xxx_configure\n(default_config)"]
    E --> F{設定正常？}
    F -- 否 --> G[esp3d_log_e\nreturn ESP_FAIL]
    F -- 是 --> H([return ESP_OK])
```

**Special case — `esp32s3_hmi43v3`:**

On this board the I2C bus is shared between the TCA9554 IO expander (backlight enable, touch reset) and the FT5x06. The bus is therefore initialized in `init_io_expander()`, which runs before `init_touch_controller()` in `board_init()`. Consequently, `init_touch_controller()` on hmi43v3 **only** calls `touch_ft5x06_configure()` — no `bus_i2c_init()` call is made.

```mermaid
sequenceDiagram
    participant board_init
    participant init_io_expander
    participant bus_i2c
    participant io_tca9554
    participant init_touch_controller
    participant touch_ft5x06

    board_init->>init_io_expander: 呼叫
    init_io_expander->>bus_i2c: bus_i2c_init（共用埠）
    init_io_expander->>io_tca9554: io_tca9554_configure()
    board_init->>init_touch_controller: 呼叫
    Note over init_touch_controller: I2C 已啟動，跳過 bus_i2c_init
    init_touch_controller->>touch_ft5x06: touch_ft5x06_configure()
```

**各主機板的 I2C 設定：**

| 主機板 | 埠常數 | SDA | SCL | 頻率 |
|---|---|---|---|---|
| esp32s3_8048s070c | `I2C_PORT_IDX` | `I2C_SDA_PIN` | `I2C_SCL_PIN` | `I2C_FREQ_HZ` |
| esp32s3_bzm_tft35_gt911 | `TOUCH_I2C_PORT_IDX` | `TOUCH_I2C_SDA_PIN` | `TOUCH_I2C_SCL_PIN` | `TOUCH_I2C_FREQ_HZ` |
| esp32s3_hmi43v3 | `TOUCH_I2C_PORT_IDX` *（透過 io_expander）* | `TOUCH_I2C_SDA_PIN` | `TOUCH_I2C_SCL_PIN` | `TOUCH_I2C_FREQ_HZ` |
| esp32s3_zx3d50ce02s_usrc_4832 | `TOUCH_I2C_PORT_IDX` | `TOUCH_I2C_SDA_PIN` | `TOUCH_I2C_SCL_PIN` | `TOUCH_I2C_FREQ_HZ` |
| pibot_pendant_v1_0 | 來自 `touch_ft6336u_default_config.i2c_port` | `TOUCH_SDA_PIN` | `TOUCH_SCL_PIN` | 來自設定結構體 |

所有引腳與埠常數皆依主機板定義於 `board_config.h`（不屬於本模組）。

---

### `touch_read_cb`

```c
static void touch_read_cb(lv_indev_t *indev, lv_indev_data_t *data);
```

**用途：** 觸控指標的 LVGL 輸入裝置讀取回呼。由 LVGL 的輸入任務每 **10 ms** 呼叫一次（週期透過 `lv_timer_set_period(lv_indev_get_read_timer(touch_indev), 10)` 明確設定）。

**職責：**
1. 從主機板專屬驅動程式讀取原始觸控資料。
2. 必要時套用座標縮放（僅 esp32s3_8048s070c）。
3. 執行 activity-manager 喚醒狀態機。
4. 為 LVGL 填入 `data->state` 與 `data->point`。

**靜態狀態變數（每個回呼實體各一份）：**

| 變數 | 型別 | 用途 |
|---|---|---|
| `last_pressed_state` | `bool` | 記錄上一次輪詢是否回報按下 — 用於偵測邊緣轉換 |
| `touch_consumed_for_wakeup` | `bool` | 當初次按下僅用於喚醒系統時設為 true；會抑制對應的放開事件 |
| `last_x`, `last_y` | `uint16_t` | 儲存縮放後的座標 — 僅 esp32s3_8048s070c 使用，讓持續按壓的回報保持穩定 |

---

## 喚醒狀態機

所有主機板都實作相同的喚醒協定。`activity_process_event()` **僅在按下與放開的轉換時刻**被呼叫，持續按壓期間絕不呼叫。

```mermaid
stateDiagram-v2
    [*] --> Idle : 系統啟動

    Idle --> PressTransition : 觸控按下且先前已放開

    PressTransition --> ActivePress : activity_process_event 回傳 true\ndeliver PRESSED\ntouch_consumed_for_wakeup = false
    PressTransition --> SuppressedPress : activity_process_event 回傳 false\ndeliver RELEASED\ntouch_consumed_for_wakeup = true

    ActivePress --> ActivePress : 仍持續按下\ndeliver PRESSED\n更新 point.x 與 point.y
    SuppressedPress --> SuppressedPress : 仍持續按下\ndeliver RELEASED

    ActivePress --> ReleaseTransition : 觸控放開且先前已按下
    SuppressedPress --> SuppressedRelease : 觸控放開且先前已按下

    ReleaseTransition --> Idle : activity_process_event\ndeliver RELEASED
    SuppressedRelease --> Idle : 清除 touch_consumed_for_wakeup\nLVGL 靜默忽略此次放開
```

**Rule summary:**

| Condition | `data->state` delivered to LVGL | Activity notified |
|---|---|---|
| Transition released→pressed, system active | `LV_INDEV_STATE_PRESSED` | Yes (returns `true`) |
| Transition released→pressed, system sleeping | `LV_INDEV_STATE_RELEASED` | Yes (returns `false`, system wakes) |
| Sustained press, not a wake-up press | `LV_INDEV_STATE_PRESSED` | No |
| Sustained press, was a wake-up press | `LV_INDEV_STATE_RELEASED` | No |
| Transition pressed→released, normal | `LV_INDEV_STATE_RELEASED` | Yes |
| Transition pressed→released, was wake-up | `LV_INDEV_STATE_RELEASED` | No (release silently ignored) |

---

## 資料流

```mermaid
sequenceDiagram
    participant LVGL_Timer as LVGL 計時器 10 ms
    participant touch_read_cb
    participant touch_driver as 觸控 IC 驅動程式
    participant activity as activity_manager
    participant LVGL_Core as LVGL 核心

    LVGL_Timer->>touch_read_cb: 輪詢
    touch_read_cb->>touch_driver: touch_xxx_read()
    touch_driver-->>touch_read_cb: touch_xxx_data_t {is_pressed, x, y}

    alt 觸控按下且狀態由放開轉為按下
        touch_read_cb->>activity: activity_process_event()
        activity-->>touch_read_cb: true 為活躍或 false 為喚醒

        alt 系統為活躍狀態
            touch_read_cb->>LVGL_Core: state=PRESSED, point={x,y}
        else 喚醒
            touch_read_cb->>LVGL_Core: state=RELEASED，按下事件已消耗
        end

    else 觸控仍持續按下
        touch_read_cb->>LVGL_Core: 若非喚醒則 state=PRESSED，否則 RELEASED

    else 觸控放開且狀態由按下轉為放開
        alt 一般放開
            touch_read_cb->>activity: activity_process_event()
            touch_read_cb->>LVGL_Core: state=RELEASED
        else 喚醒時的放開
            touch_read_cb->>LVGL_Core: state=RELEASED 並被靜默忽略
        end
    end
```

---

## 各主機板的差異

### 座標縮放 — `esp32s3_8048s070c`（GT911）

GT911 的內部觸控解析度與面板的像素網格無關。在此主機板上，觸控範圍可能大於顯示範圍，因此必須對原始座標進行對應：

```c
uint16_t x = touch_data.x * DISPLAY_WIDTH_PX  / touch_gt911_get_x_max();
uint16_t y = touch_data.y * DISPLAY_HEIGHT_PX / touch_gt911_get_y_max();
```

`touch_gt911_get_x_max()` 與 `touch_gt911_get_y_max()` 由 GT911 驅動程式提供（見 [`bsp_touch_controllers`](bsp_touch_controllers.md)）。縮放後的結果會快取在 `last_x`/`last_y` 靜態變數中，即使後續的原始讀取傳回略有差異的中間值，持續按壓的回報仍能保持穩定。

### 共用 I2C 匯流排 — `esp32s3_hmi43v3`（FT5x06 + TCA9554）

此電路板透過 TCA9554 IO 擴展器來連接背光致能與觸控重設，而該擴展器與 FT5x06 觸控 IC 共用同一條 I2C 匯流排。必須先建立匯流排，才能設定 IO 擴展器；也必須先設定好 IO 擴展器，才能將觸控 IC 從重設狀態釋放。`board_init()` 嚴格強制執行此順序：

```
activity_manager_init()
→ init_io_expander()        ← bus_i2c_init() + io_tca9554_configure()
→ disp_rm68120_configure()
→ init_touch_controller()   ← touch_ft5x06_configure() only (bus already up)
→ init_lvgl()
```

TCA9554 驅動程式的詳細資訊請見 [`bsp_io_expanders`](bsp_io_expanders.md)。

### 持續按壓時的位置快取 — 僅限 `esp32s3_8048s070c`

由於每次讀取時都會套用座標縮放，因此 8048s070c 版本會將最後一個有效的縮放後位置儲存在 `last_x`/`last_y` 中，並在回報持續按壓時重複使用它。其他四塊電路板則直接傳遞 `touch_data.x`/`touch_data.y`，不做快取，因為它們不需要任何對應處理。

---

## LVGL 整合

觸控註冊發生在 `init_lvgl()` 內部（由 [`bsp_board_initialization_lvgl`](bsp_board_initialization_lvgl.md) 擁有），且在 LVGL 初始化完成後立即執行：

```c
touch_indev = lv_indev_create();
lv_indev_set_type(touch_indev, LV_INDEV_TYPE_POINTER);
lv_indev_set_read_cb(touch_indev, touch_read_cb);
lv_indev_set_display(touch_indev, lvgl_display);
lv_timer_set_period(lv_indev_get_read_timer(touch_indev), 10);  // 10 ms
```

`touch_indev` 控制代碼透過 `get_touch_indev()` 對外提供，供 UI 層使用。

**LVGL 的重要限制：**
- `touch_read_cb` 在 LVGL 任務中的 **Core 1** 上執行 — 不可有阻塞式呼叫、不可配置堆積記憶體、不可建立 FreeRTOS 任務。
- 回呼必須快速返回；LVGL 的輸入計時器會無條件地每 10 ms 呼叫它一次。
- `LV_INDEV_TYPE_POINTER` 表示 LVGL 將其視為絕對指標裝置（觸控螢幕），而非相對編碼器或按鍵裝置。

---

## 初始化順序

```mermaid
flowchart TD
    A([已呼叫 board_init]) --> B[activity_manager_init]
    B --> C{ESP3D_DISPLAY_FEATURE?}
    C -- 否 --> Z([回傳 ESP_OK])
    C -- 是 --> D[backlight_configure\nbacklight_set 0]
    D --> E["設定顯示 IC\n例如 disp_ek9716_configure"]
    E --> F{ESP3D_TOUCH_FEATURE?}
    F -- 否 --> G[init_lvgl]
    F -- 是 --> H[init_touch_controller]
    H --> H1["bus_i2c_init\nhmi43v3 除外 - 已完成"]
    H1 --> H2[touch_xxx_configure]
    H2 --> G
    G --> I1[lv_init]
    I1 --> I2[lv_display_create / 設定緩衝區]
    I2 --> I3[lv_display_set_flush_cb → lvgl_flush_cb]
    I3 --> I4[esp_timer 啟動 → increase_lvgl_tick]
    I4 --> I5{ESP3D_TOUCH_FEATURE?}
    I5 -- 是 --> I6["lv_indev_create POINTER\nlv_indev_set_read_cb → touch_read_cb\ntimer 週期 = 10 ms"]
    I6 --> J[backlight_set DEFAULT_LEVEL]
    I5 -- 否 --> J
    J --> K[control_events_init]
    K --> Z
```

---

## 相依性

### 內部相依性

| 相依項目 | 角色 | 文件 |
|---|---|---|
| `bus_i2c` | I2C 匯流排初始化（`bus_i2c_init`） | [`bsp_bus_drivers`](bsp_bus_drivers.md) |
| 觸控 IC 驅動程式（GT911、FT5x06、FT6336U） | 讀取原始觸控資料、驅動程式設定、最大解析度查詢 | [`bsp_touch_controllers`](bsp_touch_controllers.md) |
| `io_tca9554` | hmi43v3 上的 IO 擴展器；共用的 I2C 匯流排必須先在觸控之前初始化 | [`bsp_io_expanders`](bsp_io_expanders.md) |
| `activity_manager` | 透過 `activity_process_event()` 追蹤喚醒事件 | [`bsp_board_initialization`](bsp_board_initialization.md) |
| `bsp_board_initialization_lvgl` | 擁有 `init_lvgl()`，LVGL indev 在此建立並註冊 | [`bsp_board_initialization_lvgl`](bsp_board_initialization_lvgl.md) |
| `bsp_board_initialization_display` | 擁有顯示器輸出（flush）路徑；觸控與顯示共用 `init_lvgl()` 呼叫 | [`bsp_board_initialization_display`](bsp_board_initialization_display.md) |

### 使用到的外部 ESP-IDF / LVGL API

| API | 用途 |
|---|---|
| `lv_indev_create()` | 建立 LVGL 輸入裝置 |
| `lv_indev_set_type(…, LV_INDEV_TYPE_POINTER)` | 宣告為絕對指標裝置（觸控螢幕） |
| `lv_indev_set_read_cb(…, touch_read_cb)` | 註冊讀取回呼 |
| `lv_indev_set_display()` | 將輸入裝置綁定至顯示器 |
| `lv_timer_set_period(lv_indev_get_read_timer(…), 10)` | 將預設輪詢週期改為 10 ms |
| `touch_gt911_get_x_max()` / `touch_gt911_get_y_max()` | 查詢 GT911 的原生解析度以供座標縮放使用 |

---

## 重要限制

| 限制 | 詳細說明 |
|---|---|
| **單執行緒 LVGL** | `touch_read_cb` 在 LVGL 任務中的 Core 1 上執行。它不可阻塞、不可動態配置記憶體，也不可呼叫在此優先等級下非任務安全的任何 API。 |
| **活動管理器協定** | `activity_process_event()` **僅在按壓／釋放狀態轉換時**呼叫，持續按壓期間絕不呼叫。若每次輪詢都呼叫，會造成錯誤的活動重設與不正確的喚醒偵測。 |
| **喚醒按壓抑制** | 喚醒後的第一次按壓會刻意對 LVGL 隱藏，以避免在喚醒螢幕時因誤觸而觸發 UI 動作。 |
| **座標縮放的可用性（8048s070c）** | `touch_gt911_get_x_max()` 與 `touch_gt911_get_y_max()` 必須在 `init_touch_controller()` 返回後提供有效值。這些值由 GT911 驅動程式在 `touch_gt911_configure()` 期間填入。 |
| **I2C 匯流排順序（hmi43v3）** | 在 hmi43v3 上，`init_io_expander()` **必須**在 `init_touch_controller()` 之前執行。TCA9554 擴展器控制 FT5x06 的重設線；若在擴展器尚未就緒時就呼叫 `touch_ft5x06_configure()`，會使觸控 IC 停留在重設狀態並導致初始化失敗。 |
| **10 ms 輪詢週期** | LVGL 預設的輸入輪詢週期為 `LV_DEF_REFR_PERIOD`（約 30 ms）。本模組將其改為 10 ms，以降低觸控到事件的延遲，並避免在所有支援的電路板上遺失快速的按壓／釋放循環。 |
| **回呼中不可配置堆積記憶體** | 觸控資料結構在 `touch_read_cb` 內部宣告為區域堆疊變數 — 每個輪詢循環都不做動態配置。 |
