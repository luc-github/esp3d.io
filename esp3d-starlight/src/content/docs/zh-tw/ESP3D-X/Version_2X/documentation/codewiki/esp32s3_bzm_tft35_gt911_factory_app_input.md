---
title: "esp32s3_bzm_tft35_gt911_factory_app_input"
---

# esp32s3_bzm_tft35_gt911_factory_app_input

## 簡介

`esp32s3_bzm_tft35_gt911_factory_app_input` 模組是 ESP32-S3 BZM TFT3.5 GT911 出廠／還原應用程式的**輸入子系統**。它提供工廠應用程式還原選單所使用的全部使用者互動機制，而該選單是在沒有 LVGL 或任何 GUI 框架的情況下執行的。

本模組將四種不同的輸入來源——實體按鍵、旋轉編碼器、電容式觸控螢幕（GT911、I2C），以及用於聲音回饋的蜂鳴器——統整在單一的 `button_id_t` 抽象之後。所有驅動程式共用一種 **GPIO_NUM_NC 防護模式**：當某個開發板變體缺少某個週邊（引腳定義為 `GPIO_NUM_NC`）時，對應的驅動程式便會靜默地成為不做任何事情的空操作，讓同一份原始碼樹可以同時套用到有或沒有實體控制元件的開發板上。

在工廠應用程式中，本模組與顯示子模組及儲存子模組為兄弟模組。關於工廠應用程式整體及其開機載入程式的相關脈絡，請參見 [esp32s3_bzm_tft35_gt911_factory_app.md](esp32s3_bzm_tft35_gt911_factory_app.md)。關於主韌體（非工廠應用程式）所使用的 BSP 與 LVGL 輸入層，請參見 [esp32s3_bzm_tft35_gt911_bsp.md](esp32s3_bzm_tft35_gt911_bsp.md)。關於本模組所封裝的共用硬體週邊驅動程式，請參見 [Hardware_Peripheral_Drivers.md](Hardware_Peripheral_Drivers.md)。

---

## 模組架構

```mermaid
graph TD
    subgraph esp32s3_bzm_tft35_gt911_factory_app_input["esp32s3_bzm_tft35_gt911_factory_app_input"]
        BUTTONS["buttons.c\n實體按鈕驅動程式"]
        ENCODER["encoder.c\n旋轉編碼器驅動程式"]
        TOUCH["touch.c / touch.h\nGT911 觸控驅動程式"]
        BUZZER["buzzer.c\n蜂鳴器回饋驅動程式"]
    end

    MAIN["main.c\n（工廠應用程式主迴圈）"]

    BUTTONS --> |"button_id_t"| MAIN
    ENCODER --> |"int (clicks)"| MAIN
    TOUCH   --> |"touch_point_t"| MAIN
    MAIN    --> |"buzzer_beep_short()"| BUZZER

    subgraph SharedHW["共用硬體驅動程式"]
        GT911["touch_gt911\n(hardware/common/drivers)"]
        I2C["bus_i2c\n(hardware/common/drivers)"]
        PCNT["ESP-IDF PCNT\n(pulse_cnt 驅動程式)"]
        GPIO["ESP-IDF GPIO\n(gpio 驅動程式)"]
    end

    TOUCH   --> I2C
    TOUCH   --> GT911
    ENCODER --> PCNT
    BUTTONS --> GPIO
    BUZZER  --> GPIO
```

---

## 元件解析

### 1. 按鍵驅動程式（`buttons.c`）

管理三個實體按鍵（BTN_1、BTN_2、BTN_3），皆設定為低電位有效（active-LOW）的 GPIO 輸入，並啟用內部 pulls-up 電阻。同時提供非阻塞式輪詢（poll）與可設定逾時時間的阻塞式等待按壓功能。

**主要設計選擇：**
- 去彈跳（debounce）時間為 50 ms，在偵測到初始邊緣後透過 `vTaskDelay` 套用。
- `button_wait_press()` 以 20 ms 間隔輪詢，並在回傳前等待按鍵放開，以避免產生誤觸的重複事件。
- `pin_bit()` 是一個輔助函式，於執行階段呼叫 `GPIO_IS_VALID_GPIO()` 來安全地組出引腳位元遮罩 —— 這是必要的，因為 `GPIO_NUM_NC` 為負值，若以字面值直接使用會造成編譯時期的位移錯誤。

| 符號 | 用途 |
|---|---|
| `buttons_init()` | 將 GPIO 引腳設定為 INPUT 並啟用 pull-up；若所有引腳皆為 `GPIO_NUM_NC` 則不做任何事 |
| `button_is_pressed(btn)` | 若指定按鍵的 GPIO 讀為 LOW（低電位有效）則回傳 `true` |
| `button_wait_press(timeout_ms)` | 阻塞式輪詢；回傳 `button_id_t`，逾時則回傳 `BTN_NONE` |
| `pin_bit(pin)` | 內部輔助函式；回傳 `1ULL << pin`，引腳無效時回傳 `0` |

```c
// Active-LOW detection: pressed = level 0
return gpio_get_level(btn_pins[btn]) == 0;
```

---

### 2. 旋轉編碼器驅動程式（`encoder.c`）

使用 ESP32-S3 的硬體 **PCNT（脈衝計數器）** 週邊實作正交解碼。兩個通道（A 與 B）設定為計算兩個相位上的上升緣與下降緣，因此不需軟體中斷即可精確判斷方向。

**主要設計選擇：**
- PCNT 計數器的上下限設為 ±1000，以避免在單次輪詢週期內發生計數回繞。
- 套用 1000 ns 的突波濾波器（與主韌體的 BSP 設定相同）。
- `encoder_read()` 使用 `PULSES_PER_DETENT = 4` 將 PCNT 的原始計數轉換為「定位 CLICK 數」，讀取後清除計數器，並回傳有號整數（正數＝順時針 CW，負數＝逆時針 CCW）。
- 此驅動程式完全採用輪詢方式——不使用 FreeRTOS 佇列或 ISR 回呼。

| 符號 | 用途 |
|---|---|
| `encoder_init()` | 建立 PCNT 單位與兩個通道；若編碼器引腳為 `GPIO_NUM_NC` 則不執行任何動作 |
| `encoder_read()` | 回傳自上次呼叫以來累積的有號 CLICK 計數；若尚未初始化則一律回傳 `0` |

```c
// Quadrature: edge on A, level on B (and vice versa for channel B)
pcnt_channel_set_edge_action(chan_a,
    PCNT_CHANNEL_EDGE_ACTION_DECREASE, PCNT_CHANNEL_EDGE_ACTION_INCREASE);
pcnt_channel_set_level_action(chan_a,
    PCNT_CHANNEL_LEVEL_ACTION_KEEP, PCNT_CHANNEL_LEVEL_ACTION_INVERSE);
```

---

### 3. 觸控驅動程式（`touch.c` / `touch.h`）

這是封裝在共用 `touch_gt911` 硬體驅動程式（來自 `hardware/common/drivers/touch_gt911`）之上的一層輕量輪詢封裝。GT911 是透過 I2C 連接的電容式觸控控制器；它會使用自身組態中儲存的交換／反轉旗標，在內部將座標校正為面板的原生解析度，因此在此出廠應用封裝中不需要額外進行縮放。

**主要設計選擇：**
- 完全沿用與主韌體 BSP 相同的 `touch_gt911` 元件，減少維護負擔。
- 由共用的 `bus_i2c` 驅動程式處理 I2C 匯流排初始化。
- 座標轉換旗標（`swap_xy`、`invert_x`、`invert_y`）取自 `hw_config.h` 的巨集，使此檔案與開發板無關。
- 未初始化或未觸碰時，回傳 `pressed=false, x=-1, y=-1`。

| 符號 | 用途 |
|---|---|
| `touch_point_t` | 結構體：`bool pressed`、`int16_t x`、`int16_t y` |
| `touch_init()` | 初始化 I2C 匯流排與 GT911；失敗時靜默降級 |
| `touch_read()` | 輪詢 GT911 並回傳一個 `touch_point_t`；非阻塞 |

```c
typedef struct {
    bool    pressed;
    int16_t x;
    int16_t y;
} touch_point_t;
```

---

### 4. 蜂鳴器驅動程式（`buzzer.c`）

透過在蜂鳴器 GPIO 上以位元翻轉（bit-banging）方式輸出方波，提供簡短的聽覺回饋。此處未使用 LEDC 或 PWM 週邊裝置——驅動程式只是使用 `esp_rom_delay_us()` 在緊湊迴圈中反覆翻轉 GPIO。

**關鍵設計選擇：**
- 頻率：2700 Hz，持續時間：40 ms（108 個週期）。
- 自訂開機載入程式的 `hooks.c` 也採用相同的位元翻轉技術，以維持一致性。
- `buzzer_beep_short()` 在約 40 ms 期間內為阻塞式呼叫；由於工廠應用程式只在明確的使用者輸入時才觸發它，因此在主迴圈中這樣做是可以接受的。
- `pin_bit()` 為區域定義（與 `buttons.c` 相同的模式），用於引腳遮罩驗證的防護檢查。

| 符號 | 用途 |
|---|---|
| `buzzer_init()` | 將蜂鳴器 GPIO 設定為 OUTPUT 並輸出 LOW；若 `BUZZER_PIN = GPIO_NUM_NC` 則不執行任何動作 |
| `buzzer_beep_short()` | 輸出 40 ms / 2700 Hz 方波；若引腳無效則不執行任何動作 |
| `pin_bit(pin)` | 用於安全建構 GPIO 遮罩的內部輔助函式 |

---

## 資料流程

```mermaid
flowchart LR
    subgraph Hardware
        HW_BTN["實體按鈕\n(GPIO, 低電位有效)"]
        HW_ENC["旋轉編碼器\n(PCNT, 正交)"]
        HW_TCH["GT911 觸控 IC\n(I2C)"]
        HW_BUZ["蜂鳴器\n(GPIO, 位元翻轉)"]
    end

    subgraph Input_Module["Factory App 輸入模組"]
        BUTTONS["buttons.c"]
        ENCODER["encoder.c"]
        TOUCH["touch.c"]
        BUZZER["buzzer.c"]
    end

    subgraph Main_Loop["main.c - 救援選單迴圈"]
        DISPATCH["dispatch_button()\nbtn_id → 選單動作"]
        HIT_TEST["touch_hint_hit_test()\n(x,y) → btn_id"]
        MENU_MOVE["menu_move()\n捲動選單"]
    end

    HW_BTN --> |"gpio_get_level()"| BUTTONS
    HW_ENC --> |"pcnt_unit_get_count()"| ENCODER
    HW_TCH --> |"touch_gt911_read()"| TOUCH
    BUTTONS --> |"button_id_t"| DISPATCH
    ENCODER --> |"±點擊次數"| MENU_MOVE
    TOUCH   --> |"touch_point_t"| HIT_TEST
    HIT_TEST --> |"button_id_t"| DISPATCH
    DISPATCH --> |"選單動作"| MENU_MOVE
    DISPATCH --> |"execute_selected_action()"| MENU_MOVE
    DISPATCH -.-> |"buzzer_beep_short()"| BUZZER
    BUZZER  --> |"GPIO 切換"| HW_BUZ
```

---

## 統一的 `button_id_t` 抽象層

三種實體輸入機制（按鍵、編碼器、觸控）在送到 `dispatch_button()` 之前，都會先正規化為同一個 `button_id_t` 列舉：

```mermaid
graph LR
    subgraph Sources
        B1["BTN_1 接腳\n(實體)"]
        B2["BTN_2 接腳\n(實體)"]
        B3["BTN_3 接腳\n(實體)"]
        ENC_CW["編碼器 CW"]
        ENC_CCW["編碼器 CCW"]
        TCH_LEFT["觸控：左側區域"]
        TCH_MID["觸控：中間區域"]
        TCH_RIGHT["觸控：右側區域"]
    end

    subgraph Abstraction["button_id_t"]
        ID1["BTN_1 → 功能表向上"]
        ID2["BTN_2 → 功能表向下"]
        ID3["BTN_3 → 確認／選取"]
        NONE["BTN_NONE → 無操作"]
    end

    B1        --> ID1
    ENC_CW    --> ID1
    TCH_LEFT  --> ID1
    B2        --> ID2
    ENC_CCW   --> ID2
    TCH_MID   --> ID2
    B3        --> ID3
    TCH_RIGHT --> ID3
```

`touch_hint_hit_test()` 函式會將畫面底部區域分成三個等寬的直欄，每欄對應一個虛擬按鈕：

```c
// Columns: screen width / 3 each
if      (x < col_w)     // → BTN_1 (Up)
else if (x < 2 * col_w) // → BTN_2 (Down)
else                    // → BTN_3 (Select/OK)
```

---

## 初始化順序

```mermaid
sequenceDiagram
    participant AppMain as app_main()
    participant BTN as buttons.c
    participant ENC as encoder.c
    participant TCH as touch.c
    participant BUZ as buzzer.c
    participant I2C as bus_i2c
    participant GT911 as touch_gt911 驅動程式
    participant PCNT as ESP-IDF PCNT
    participant GPIO as ESP-IDF GPIO

    AppMain->>BTN: buttons_init()
    BTN->>GPIO: gpio_config(btn_mask, INPUT, PULLUP)
    Note over BTN: 若所有引腳皆為 GPIO_NUM_NC 則完全跳過

    AppMain->>ENC: encoder_init()
    ENC->>PCNT: pcnt_new_unit(±1000 limits)
    ENC->>PCNT: pcnt_unit_set_glitch_filter(1000 ns)
    ENC->>PCNT: pcnt_new_channel(chan_a: edge=A, level=B)
    ENC->>PCNT: pcnt_new_channel(chan_b: edge=B, level=A)
    ENC->>PCNT: set_edge_action / set_level_action（正交解碼）
    ENC->>GPIO: gpio_set_pull_mode(A, B → PULLUP_ONLY)
    ENC->>PCNT: pcnt_unit_enable / clear / start
    Note over ENC: 若引腳為 GPIO_NUM_NC 則完全跳過

    AppMain->>TCH: touch_init()
    TCH->>I2C: bus_i2c_init(port, SDA, SCL, freq)
    TCH->>GT911: touch_gt911_configure(config)
    Note over TCH: 若 I2C 或 GT911 失敗則靜默返回

    AppMain->>BUZ: buzzer_init()
    BUZ->>GPIO: gpio_config(BUZZER_PIN, OUTPUT)
    BUZ->>GPIO: gpio_set_level(BUZZER_PIN, 0)
    Note over BUZ: 若 BUZZER_PIN 為 GPIO_NUM_NC 則完全跳過
```

---

## 主迴圈輪詢流程

```mermaid
flowchart TD
    START([主迴圈迭代])
    SNAP{快照\n已啟用？}
    SNAP_CHK["snapshot_check()"]
    ENC_READ["encoder_read()"]
    ENC_ACT{clicks != 0？}
    MENU_UP["menu_move(-1) - 上"]
    MENU_DOWN["menu_move(+1) - 下"]
    BTN_WAIT["button_wait_press(100 ms)"]
    DISPATCH["dispatch_button(btn_id)"]
    TCH_READ["touch_read()"]
    TCH_NEW{pressed AND\n非 prev？}
    HIT_TEST["touch_hint_hit_test(x, y)"]
    VBTN{vbtn !=\nBTN_NONE？}
    FEEDBACK["draw_button_hint_pressed(vbtn)\nbuzzer_beep_short()\nvTaskDelay(80 ms)\ndraw_button_hints()"]
    DISPATCH2["dispatch_button(vbtn)"]
    UPDATE_PREV["touch_was_pressed = touch.pressed"]

    START --> SNAP
    SNAP -- 是 --> SNAP_CHK --> ENC_READ
    SNAP -- 否  --> ENC_READ
    ENC_READ --> ENC_ACT
    ENC_ACT -- CW／正向 --> MENU_UP --> BTN_WAIT
    ENC_ACT -- CCW／負向 --> MENU_DOWN --> BTN_WAIT
    ENC_ACT -- 零 --> BTN_WAIT
    BTN_WAIT --> DISPATCH --> TCH_READ
    TCH_READ --> TCH_NEW
    TCH_NEW -- 是 --> HIT_TEST --> VBTN
    VBTN -- 是 --> FEEDBACK --> DISPATCH2 --> UPDATE_PREV
    VBTN -- 否  --> UPDATE_PREV
    TCH_NEW -- 否 --> UPDATE_PREV
    UPDATE_PREV --> START
```

---

## GPIO 防護模式

四個驅動程式共用相同的安全寫法，以處理週邊元件未焊接的電路板。當引腳在 `hw_config.h` 中定義為 `GPIO_NUM_NC`（−1）時，此防護機制可避免將無效的 GPIO 遮罩傳遞給 ESP-IDF 驅動程式。

```c
// Safe pin-to-bitmask conversion (avoids negative shift count at compile time)
static uint64_t pin_bit(gpio_num_t pin) {
    return GPIO_IS_VALID_GPIO(pin) ? (1ULL << pin) : 0ULL;
}

// Usage in buttons_init():
uint64_t pin_mask = pin_bit(BUTTON_1_PIN) | pin_bit(BUTTON_2_PIN) | pin_bit(BUTTON_3_PIN);
if (pin_mask == 0) { return; }  // no buttons on this board — skip entirely
```

此模式可確保 factory app 的 `app_main()` 能夠無條件地呼叫全部四個 `*_init()` 函式，同時當硬體不存在時，每個驅動程式會自行進入靜止狀態。

---

## 相依性

```mermaid
graph TD
    subgraph ThisModule["esp32s3_bzm_tft35_gt911_factory_app_input"]
        BUTTONS["buttons.c"]
        ENCODER["encoder.c"]
        TOUCH["touch.c / touch.h"]
        BUZZER["buzzer.c"]
    end

    subgraph BoardConfig["電路板設定"]
        HWCFG["hw_config.h\n引腳分配、I2C 參數、\n觸控方向旗標"]
    end

    subgraph SharedDrivers["hardware/common/drivers"]
        GT911_DRV["touch_gt911\nGT911 I2C 驅動程式"]
        I2C_DRV["bus_i2c\nI2C 匯流排抽象層"]
    end

    subgraph ESPIDF["ESP-IDF"]
        PCNT_DRV["pulse_cnt\nPCNT 硬體計數器"]
        GPIO_DRV["driver/gpio\nGPIO 驅動程式"]
        ROM["esp_rom_sys\nesp_rom_delay_us"]
        RTOS["FreeRTOS\nvTaskDelay"]
    end

    subgraph SiblingModules["同層級 Factory App 模組"]
        MAIN_MOD["esp32s3_bzm_tft35_gt911\n_factory_app_main"]
        DISP_MOD["esp32s3_bzm_tft35_gt911\n_factory_app_display"]
        STOR_MOD["esp32s3_bzm_tft35_gt911\n_factory_app_storage"]
    end

    HWCFG --> BUTTONS
    HWCFG --> ENCODER
    HWCFG --> TOUCH
    HWCFG --> BUZZER

    BUTTONS --> GPIO_DRV
    BUTTONS --> RTOS
    ENCODER --> PCNT_DRV
    ENCODER --> GPIO_DRV
    TOUCH   --> GT911_DRV
    TOUCH   --> I2C_DRV
    BUZZER  --> GPIO_DRV
    BUZZER  --> ROM

    MAIN_MOD --> BUTTONS
    MAIN_MOD --> ENCODER
    MAIN_MOD --> TOUCH
    MAIN_MOD --> BUZZER
    MAIN_MOD --> DISP_MOD
    MAIN_MOD --> STOR_MOD
```

---

## 元件 API 參考

### buttons.c

| 函式 | 簽名 | 說明 |
|---|---|---|
| `buttons_init` | `void buttons_init(void)` | 將按鍵 GPIO 設定為 INPUT 並启用內部上拉。若所有引腳皆為 `GPIO_NUM_NC`，則不做任何動作。 |
| `button_is_pressed` | `bool button_is_pressed(button_id_t btn)` | 若該按鍵的 GPIO 讀為 LOW（低電位有效邏輯），則回傳 `true`。 |
| `button_wait_press` | `button_id_t button_wait_press(uint32_t timeout_ms)` | 以去抖動方式輪詢按鍵。回傳被壓下的 `button_id_t`，逾時則回傳 `BTN_NONE`。傳入 `0` 表示無限等待。 |

**常數：**
- `DEBOUNCE_MS = 50` — 按壓後的去抖動視窗（毫秒）
- `BTN_1`、`BTN_2`、`BTN_3` — 有效的按鍵 ID（對應 `hw_config.h` 中的 `BUTTON_1_PIN`、`BUTTON_2_PIN`、`BUTTON_3_PIN`）
- `BTN_NONE` — 逾時或未按壓時回傳的哨兵值

---

### encoder.c

| 函式 | 簽名 | 說明 |
|---|---|---|
| `encoder_init` | `esp_err_t encoder_init(void)` | 建立用於正交解碼的 PCNT 單元與通道。若引腳為 `GPIO_NUM_NC`，則不做任何動作（回傳 `ESP_OK`）。 |
| `encoder_read` | `int encoder_read(void)` | 回傳自上次呼叫以來的有號刻度計數（正數＝順時針，負數＝逆時針）。讀取後會清除 PCNT 計數器。若尚未初始化則回傳 `0`。 |

**常數：**
- `PULSES_PER_DETENT = 4` — 每個機械定位刻度对应的正交脈波數

---

### touch.c / touch.h

| 符號 | 型別 | 說明 |
|---|---|---|
| `touch_point_t` | `struct` | `bool pressed`、`int16_t x`、`int16_t y` — 目前觸控狀態 |
| `touch_init` | `void touch_init(void)` | 初始化 I2C 匯流排與 GT911 控制器。任何失敗都會靜默返回（優雅降級）。 |
| `touch_read` | `touch_point_t touch_read(void)` | 回傳目前的觸控狀態。非阻塞。若尚未初始化或未觸碰，則回傳 `{false, -1, -1}`。 |

---

### buzzer.c

| 函式 | 簽名 | 說明 |
|---|---|---|
| `buzzer_init` | `void buzzer_init(void)` | 將蜂鳴器 GPIO 設定為 OUTPUT，並輸出 LOW。若 `BUZZER_PIN = GPIO_NUM_NC`，則不做任何動作。 |
| `buzzer_beep_short` | `void buzzer_beep_short(void)` | 阻塞式：以位元翻轉方式發出 40 ms、2700 Hz 的方波。若引腳無效，則不做任何動作。 |

**常數：**
- `BEEP_FREQ_HZ = 2700` — 蜂鳴器方波頻率
- `BEEP_DURATION_MS = 40` — 鳴響時間（毫秒）

---

## 與其他開發板變體的關係

此模組的結構在 BSP 儲存庫中的所有出廠應用開發板之間是一致的（僅有週邊上的細微差異）：

| 開發板 | 觸控控制器 | 編碼器 | 按鍵 | 蜂鳴器 |
|---|---|---|---|---|
| **esp32s3_bzm_tft35_gt911** | GT911（I2C、電容式） | PCNT 正交解碼 | 3× GPIO + `pin_bit` 保護 | Bit-bang GPIO |
| pibot_pendant_v1_0 | 電阻式（客製） | PCNT 正交解碼 | 3× GPIO（無 `pin_bit` 保護） | Bit-bang GPIO |
| esp32s3_8048s070c | GT911（I2C、電容式） | PCNT 正交解碼 | 3× GPIO + `pin_bit` 保護 | Bit-bang GPIO |
| esp32_3248s035r | XPT2046（SPI、電阻式） | PCNT 正交解碼 | 3× GPIO + `pin_bit` 保護 | Bit-bang GPIO |
| esp32_3248s035c | FT5x06（I2C、電容式） | PCNT 正交解碼 | 3× GPIO + `pin_bit` 保護 | Bit-bang GPIO |

`bzm_tft35_gt911` 開發板的關鍵差異在於由 `touch.c` 封装的 **GT911 電容式觸控控制器**，它會委派給主韌體 BSP 所使用的同一個 `hardware/common/drivers/touch_gt911` 元件。這使得 `touch.c` 成為一個零額外開銷的轉接層——不需要任何座標重映射，因為 GT911 驅動程式已在內部處理所有方向轉換。

關於參考用 pibot 吊掛板上相對應的輸入模組，請參見 [pibot_pendant_v1_0_factory_app_input.md](pibot_pendant_v1_0_factory_app_input.md)。

---

## 相關文件

- [esp32s3_bzm_tft35_gt911_factory_app.md](esp32s3_bzm_tft35_gt911_factory_app.md) — 上層出廠應用（bootloader、main、所有子模組）
- [esp32s3_bzm_tft35_gt911_factory_app_main.md](esp32s3_bzm_tft35_gt911_factory_app_main.md) — 主要救援選單邏輯與動作處理常式
- [esp32s3_bzm_tft35_gt911_factory_app_display.md](esp32s3_bzm_tft35_gt911_factory_app_display.md) — 顯示子系統（ST7796 SPI、gfx 圖形層）
- [esp32s3_bzm_tft35_gt911_factory_app_storage.md](esp32s3_bzm_tft35_gt911_factory_app_storage.md) — SD 卡掛載／卸載子系統
- [esp32s3_bzm_tft35_gt911_bsp.md](esp32s3_bzm_tft35_gt911_bsp.md) — 主韌體的 BSP（LVGL、透過 `touch_read_cb` 的生產用觸控路徑）
- [Hardware_Peripheral_Drivers.md](Hardware_Peripheral_Drivers.md) — 共用硬體驅動程式：`touch_gt911`、`bus_i2c`、`phy_encoder`、`phy_buttons`、`buzzer`
- [pibot_pendant_v1_0_factory_app_input.md](pibot_pendant_v1_0_factory_app_input.md) — pibot 吊掛板參考開發板的對應輸入模組
