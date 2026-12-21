---
title: "ESP32S3-8048S070C 工廠測試 App — 輸入模組"
---

# ESP32S3-8048S070C 工廠測試 App — 輸入模組

`esp32s3_8048s070c_factory_app_input` 模組提供 ESP32-S3 8048S070C 開發板之工廠／還原應用程式所需的全部人機輸入處理。它將四種彼此獨立的輸入通道——實體按鍵、旋轉編碼器、電容式觸控與蜂鳴器回饋——整合為一個以輪詢方式運作、非阻塞的介面，供主還原迴圈取用。

> **開發板背景：** ESP32-S3 8048S070C 是一塊 7 吋 800×480 RGB 面板的開發板，內建 GT911 電容式觸控螢幕。在此特定硬體版本上，`BUTTON_n_PIN`、`ENCODER_A/B_PIN` 與 `BUZZER_PIN` 全部定義為 `GPIO_NUM_NC`——按鍵、編碼器與蜂鳴器**在電路上並未存在**。觸控是唯一有效的輸入。所有驅動程式都包含 `GPIO_NUM_NC` 防護，因此會平順地退化為無操作（no-op）而不會發生錯誤，使程式碼在確實內建這些週邊的其他開發板版本之間仍能保持可攜。

---

## 目錄

1. [模組結構](#1-模組結構)
2. [架構總覽](#2-架構總覽)
3. [元件參考](#3-元件參考)
   - 3.1 [按鍵（`buttons.c`）](#31-按鈕buttonsc)
   - 3.2 [旋轉編碼器（`encoder.c`）](#32-旋轉編碼器encoderc)
   - 3.3 [電容式觸控（`touch.c` / `touch.h`）](#33-電容式觸控touchc--touchh)
   - 3.4 [蜂鳴器（`buzzer.c`）](#34-蜂鳴器buzzerc)
4. [資料流](#4-資料流程)
5. [程序流程](#5-處理流程)
   - 5.1 [按鍵去彈跳與放開流程](#51-按鍵去抖動與放開流程)
   - 5.2 [觸控對應至虛擬按鍵](#52-觸控與虛擬按鈕的對應)
   - 5.3 [編碼器讀取流程](#53-編碼器讀取流程)
6. [跨開發板相容性（GPIO_NUM_NC 防護）](#6-跨開發板相容性gpio_num_nc-防護)
7. [與工廠測試 App 的整合](#7-與-factory-app-的整合)
8. [硬體設定參考](#8-硬體設定參考)

---

## 1. 模組結構

```
boards/esp32s3_8048s070c/Factory/main/
├── buttons.c        # GPIO-based 3-button driver with debounce
├── encoder.c        # Hardware PCNT rotary encoder (quadrature)
├── touch.c          # GT911 I2C capacitive touch (polling, rescaled)
├── touch.h          # touch_point_t type + public API
└── buzzer.c         # Bit-bang square-wave buzzer feedback
```

此模組為 [`esp32s3_8048s070c_factory_app`](esp32s3_8048s070c_factory_app.md) 的子模組。其輸出僅供 [`esp32s3_8048s070c_factory_app_main`](esp32s3_8048s070c_factory_app_main.md) 中所說明的主要還原選單迴圈使用。PiBot 吊掛板上相對應的模組為 [`pibot_pendant_v1_0_factory_app_input`](pibot_pendant_v1_0_factory_app_input.md)——驅動程式碼在架構上完全相同；只有 `hw_config.h` 的引腳指派不同。

---

## 2. 架構總覽

```mermaid
graph TD
    subgraph INPUT["esp32s3_8048s070c_factory_app_input"]
        BTN["buttons.c<br/>GPIO 輪詢 + 去抖動<br/>(BTN_1 / BTN_2 / BTN_3)"]
        ENC["encoder.c<br/>PCNT 正交解碼器<br/>(CW / CCW 點擊)"]
        TCH["touch.c<br/>GT911 I2C 輪詢<br/>+ 座標重新縮放"]
        BUZ["buzzer.c<br/>位元翻轉蜂鳴<br/>2700 Hz / 40 ms"]
    end

    subgraph HW_DRIVERS["硬體週邊驅動程式"]
        GT911["touch_gt911 元件<br/>hardware/common/drivers/touch_gt911"]
        I2C["bus_i2c 元件<br/>hardware/common/drivers/bus_i2c"]
        PCNT["ESP-IDF PCNT 驅動程式<br/>driver/pulse_cnt.h"]
        GPIO["ESP-IDF GPIO 驅動程式<br/>driver/gpio.h"]
    end

    subgraph MAIN["esp32s3_8048s070c_factory_app_main"]
        LOOP["app_main() 迴圈<br/>100 ms 輪詢週期"]
        DISPATCH["dispatch_button()<br/>menu_move() / execute()"]
        HITTEST["touch_hint_hit_test()<br/>區域對應 button_id_t"]
    end

    subgraph DISPLAY["esp32s3_8048s070c_factory_app_display"]
        HINTS["draw_button_hints()<br/>draw_button_hint_pressed()"]
    end

    TCH --> GT911
    TCH --> I2C
    ENC --> PCNT
    BTN --> GPIO
    BUZ --> GPIO

    BTN -->|"button_id_t"| LOOP
    ENC -->|"int 點擊數"| LOOP
    TCH -->|"touch_point_t"| LOOP
    LOOP --> HITTEST
    HITTEST -->|"button_id_t"| DISPATCH
    DISPATCH -->|"視覺回饋"| HINTS
    DISPATCH -->|"聽覺回饋"| BUZ
```

---

## 3. 元件參考

### 3.1 按鈕（`buttons.c`）

輕量型 GPIO 輸入驅動程式，最多可支援三個實體按鈕。所有按鈕皆為低電位有效（active-LOW），並已啟用內部上拉電阻。

#### API

| 功能 | 簽章 | 說明 |
|---|---|---|
| `buttons_init` | `void buttons_init(void)` | 將 GPIO 引腳設定為具上拉電阻的輸入。若所有引腳皆為 `GPIO_NUM_NC`，則不執行任何動作。 |
| `button_is_pressed` | `bool button_is_pressed(button_id_t btn)` | 瞬時、非阻塞的電位檢查。當 GPIO 讀為 LOW 時回傳 `true`。 |
| `button_wait_press` | `button_id_t button_wait_press(uint32_t timeout_ms)` | 阻塞式輪詢：等待含去抖動的「按下＋放開」週期。逾時時回傳 `BTN_NONE`。傳入 `0` 表示無限等待。 |
| `pin_bit` *(內部)* | `static uint64_t pin_bit(gpio_num_t pin)` | 安全的位元遮罩輔助函式——對 `GPIO_NUM_NC` 回傳 `0`，避免在負數引腳編號上產生未定義的移位行為。 |

#### 按鈕 ID

```c
typedef enum { BTN_NONE = -1, BTN_1 = 0, BTN_2 = 1, BTN_3 = 2 } button_id_t;
```

| 按鈕 | 恢復選單動作 |
|---|---|
| `BTN_1` | 向上**移動**（`menu_move(-1)`） |
| `BTN_2` | 向下**移動**（`menu_move(+1)`） |
| `BTN_3` | **執行**所選取的項目 |

#### 時序常數

| 常數 | 數值 | 用途 |
|---|---|---|
| `DEBOUNCE_MS` | 50 ms | 套用兩次：於偵測到按下時，以及在放開之後 |
| `poll_ms` | 20 ms | `button_wait_press` 內的掃描間隔 |

#### GPIO 設定

```c
gpio_config_t io_conf = {
    .pin_bit_mask = /* union of valid pin bits */,
    .mode         = GPIO_MODE_INPUT,
    .pull_up_en   = GPIO_PULLUP_ENABLE,
    .pull_down_en = GPIO_PULLDOWN_DISABLE,
    .intr_type    = GPIO_INTR_DISABLE,   // polling, no ISR
};
```

---

### 3.2 旋轉編碼器（`encoder.c`）

使用 ESP32-S3 的硬體 **PCNT**（Pulse Counter，脈衝計數器）週邊來進行抗雜訊的正交解碼。此處未使用 FreeRTOS 佇列或 ISR 回呼 — 計數器是由主迴圈輪詢讀取。

#### API

| 函式 | 簽名 | 說明 |
|---|---|---|
| `encoder_init` | `esp_err_t encoder_init(void)` | 設定 PCNT 單位、兩個正交通道、突波濾波器與上拉電阻。若引腳為 `GPIO_NUM_NC` 則不執行任何動作。 |
| `encoder_read` | `int encoder_read(void)` | 傳回自上次呼叫以來累積的點擊數。正數＝順時針、負數＝逆時針、0＝無移動。讀取後會清除計數器。 |

#### PCNT 設定

| 參數 | 值 | 備註 |
|---|---|---|
| 上限 | +1000 | 避免在 100 ms 的輪詢間隔之間發生計數回繞 |
| 下限 | −1000 | 對稱設定 |
| 突波濾波器 | 1000 ns | 與主韌體的 `board_init.c` 設定一致 |
| 每段定位的脈衝數 | 4 | 標準正交編碼器（每個實體點擊 4 個邊緣） |

#### 正交通道接線

```
Channel A: edge_gpio = ENCODER_A_PIN,  level_gpio = ENCODER_B_PIN
Channel B: edge_gpio = ENCODER_B_PIN,  level_gpio = ENCODER_A_PIN

Edge actions   (Channel A): DECREASE on rising, INCREASE on falling
Level actions  (Channel A): KEEP on HIGH level, INVERSE on LOW level
Edge actions   (Channel B): INCREASE on rising, DECREASE on falling
Level actions  (Channel B): KEEP on HIGH level, INVERSE on LOW level
```

此設定每個實體段落會產生 4 個 PCNT 脈衝,因此 `clicks = raw_count / 4`。

#### 主迴圈中的使用方式

```c
int enc = encoder_read();
if      (enc > 0) menu_move(-1);  // CW  → up
else if (enc < 0) menu_move(+1);  // CCW → down
```

---

### 3.3 電容式觸控（`touch.c` / `touch.h`）

這是建於共用 `touch_gt911` 硬體元件之上的一層輕量輪詢封裝 —— 主韌體透過 `board_init.c` 在此開發板上所使用的正是同一個驅動程式。此處未實作任何自訂的 GT911 暫存器存取；該元件係原封不動地直接沿用。

#### 公開型別

```c
typedef struct {
    bool    pressed;  // true when screen is touched
    int16_t x;        // pixel X, scaled to [0, SCREEN_WIDTH)
    int16_t y;        // pixel Y, scaled to [0, SCREEN_HEIGHT)
} touch_point_t;
```

當 `pressed == false` 時，`x` 與 `y` 為 `-1`。

#### API

| 功能 | 簽名 | 說明 |
|---|---|---|
| `touch_init` | `void touch_init(void)` | 初始化 I2C 匯流排並設定 GT911 控制器。 |
| `touch_read` | `touch_point_t touch_read(void)` | 非阻塞：讀取 GT911 狀態並回傳重新換算後的座標。若尚未初始化，則回傳 `{false, -1, -1}`。 |

#### 座標重新換算

此面板上的 GT911 所回報的內部原始座標與實體 800×480 解析度**并不**相符（在實際硬體上量測約為 468×253）。驅動程式會讀回晶片的實際最大值並進行換算：

```c
pt.x = (int)data.x * SCREEN_WIDTH  / touch_gt911_get_x_max();
pt.y = (int)data.y * SCREEN_HEIGHT / touch_gt911_get_y_max();
```

這與主韌體的 `board_init.c` 所做的完全相同。

#### GT911 初始化參數

```c
static const touch_gt911_config_t config = {
    .i2c_addr      = TOUCH_I2C_ADDR_LIST,
    .i2c_port      = TOUCH_I2C_PORT_IDX,
    .i2c_clk_speed = TOUCH_I2C_FREQ_HZ,
    .rst_pin       = TOUCH_RST_PIN,
    .int_pin       = TOUCH_IRQ_PIN,
    .swap_xy       = TOUCH_SWAP_XY_FLAG,
    .invert_x      = TOUCH_MIRROR_X_FLAG,
    .invert_y      = TOUCH_MIRROR_Y_FLAG,
    .x_max         = 0,   // auto-detected from GT911 config registers
    .y_max         = 0,   // auto-detected from GT911 config registers
};
```

所有 `TOUCH_*` 巨集皆定義於 `hw_config.h`。共用 GT911 元件介面請見 [`touch_drivers`](touch_drivers.md)。

---

### 3.4 蜂鳴器（`buzzer.c`）

一個極簡的位元翻轉（bit-bang）驅動程式，會產生短促的方波嗶聲，作為觸控按鈕按下的聽覺確認。使用與自訂 bootloader 的 `hooks.c` 相同的技術——不需要 PWM/LEDC 週邊裝置。

#### API

| 函式 | 簽名 | 說明 |
|---|---|---|
| `buzzer_init` | `void buzzer_init(void)` | 將 `BUZZER_PIN` 設定為 GPIO 輸出並驅動為 LOW。若引腳為 `GPIO_NUM_NC` 則不做任何事。 |
| `buzzer_beep_short` | `void buzzer_beep_short(void)` | 透過翻轉 GPIO 發出一次 40 ms、2700 Hz 的嗶聲。會阻塞至整個時長結束。 |
| `pin_bit` *(內部)* | `static uint64_t pin_bit(gpio_num_t pin)` | 與 `buttons.c` 中完全相同的安全位元遮罩輔助函式。 |

#### 時序

| 常數 | 值 | 公式 |
|---|---|---|
| `BEEP_FREQ_HZ` | 2700 Hz | 固定 |
| `BEEP_DURATION_MS` | 40 ms | 固定 |
| `half_period_us` | ~185 µs | `1 000 000 / (2 × 2700)` |
| `cycles` | 108 | `2700 × 40 / 1000` |

> **⚠ 阻塞式呼叫：** `buzzer_beep_short()` 會在緊密迴圈中呼叫 `esp_rom_delay_us()`，並阻塞約 40 ms。它僅在觸控事件處理完畢後，由主任務呼叫。出廠應用中 LVGL 並未啟用，因此不會造成任何 UI 回應性上的顧慮。

---

## 4. 資料流程

```mermaid
flowchart LR
    subgraph HARDWARE["實體硬體"]
        PB["實體按鈕\n（此開發板上為 GPIO_NUM_NC）"]
        RE["旋轉編碼器\n（此開發板上為 GPIO_NUM_NC）"]
        TS["GT911 觸控螢幕\n（此開發板上為啟用）"]
        BZ["蜂鳴器\n（此開發板上為 GPIO_NUM_NC）"]
    end

    subgraph DRIVERS["輸入驅動程式 - 此模組"]
        BTN_DRV["button_wait_press(100)\n回傳 button_id_t"]
        ENC_DRV["encoder_read()\n回傳 int 點擊數"]
        TCH_DRV["touch_read()\n回傳 touch_point_t"]
        BUZ_DRV["buzzer_beep_short()"]
    end

    subgraph MAIN_LOOP["主要恢復迴圈（app_main）"]
        ENC_CHECK{"enc 不為 0？"}
        BTN_CHECK{"btn 不是 BTN_NONE？"}
        TCH_CHECK{"touch.pressed\n且不是 was_pressed？"}
        HITTEST["touch_hint_hit_test(x, y)"]
        DISPATCH["dispatch_button(btn)"]
        MENU["menu_move() 或\nexecute_selected_action()"]
        FEEDBACK["draw_button_hint_pressed()\nbuzzer_beep_short()"]
    end

    PB --> BTN_DRV
    RE --> ENC_DRV
    TS --> TCH_DRV
    BUZ_DRV --> BZ

    BTN_DRV --> BTN_CHECK
    ENC_DRV --> ENC_CHECK
    TCH_DRV --> TCH_CHECK

    ENC_CHECK -->|"是"| MENU
    BTN_CHECK -->|"是"| DISPATCH
    TCH_CHECK -->|"是"| HITTEST
    HITTEST -->|"button_id_t"| FEEDBACK
    FEEDBACK --> BUZ_DRV
    FEEDBACK --> DISPATCH
    DISPATCH --> MENU
```

---

## 5. 處理流程

### 5.1 按鍵去抖動與放開流程

```mermaid
flowchart TD
    A["呼叫 button_wait_press(timeout_ms)"] --> B["每 20 ms 輪詢全部 3 個按鈕"]
    B --> C{"有按鈕為 LOW 嗎？"}
    C -->|否| D{"逾時已到期？"}
    D -->|否| B
    D -->|是| E["return BTN_NONE"]
    C -->|"是 - BTN_n"| F["vTaskDelay 50 ms 去抖動"]
    F --> G{"BTN_n 仍為 LOW？"}
    G -->|"否 - 雜訊突波"| B
    G -->|"是 - 已確認"| H["等待 BTN_n 變為 HIGH（放開）"]
    H --> I["vTaskDelay 50 ms 放開後去抖動"]
    I --> J["return BTN_n"]
```

雙重去抖動（按下＋放開）可確保：
- 按下行程中產生的接觸彈跳雜訊脈衝會被排除。
- 只有在使用者完全放開按鍵後，才會提供傳回的按鈕 ID，避免單次按下時重複觸發。

---

### 5.2 觸控與虛擬按鈕的對應

顯示模組在 800×480 螢幕底部繪製三個虛擬按鈕圖示（`UP`、`DOWN`、`OK`），其固定的水平中心點分別為 `BTN_HINT_CX1`、`BTN_HINT_CX2`、`BTN_HINT_CX3`。命中測試函式使用相鄰圖示之間的中點邊界，而非平均三等分，將原始觸控座標對應到最近的圖示，這是因為這些圖示集中在螢幕中央附近，而非平均分布在整个寬度上。

```mermaid
flowchart TD
    A["touch_read() 回傳 touch_point_t"] --> B{"touch.pressed\nand not touch_was_pressed?"}
    B -->|否| C["更新 touch_was_pressed - 繼續迴圈"]
    B -->|是| D["touch_hint_hit_test(touch.x, touch.y)"]
    D --> E{"y 小於 BTN_HINT_BASE_Y？"}
    E -->|"是 - 位於頁腳上方"| F["return BTN_NONE"]
    E -->|"否 - 位於頁腳區域內"| G{"x 小於 (CX1+CX2)/2？"}
    G -->|是| H["return BTN_1（上）"]
    G -->|否| I{"x 小於 (CX2+CX3)/2？"}
    I -->|是| J["return BTN_2（下）"]
    I -->|否| K["return BTN_3（OK / 執行）"]
    H --> L["draw_button_hint_pressed(vbtn)"]
    J --> L
    K --> L
    L --> M["buzzer_beep_short()"]
    M --> N["vTaskDelay 80 ms - 視覺保持"]
    N --> O["draw_button_hints() - 恢復正常狀態"]
    O --> P["dispatch_button(vbtn)"]
```

边缘觸發偵測（`touch.pressed && !touch_was_pressed`）確保只有最初的觸控影格會觸發動作，避免手指停留在螢幕上時持續重複觸發。

---

### 5.3 編碼器讀取流程

```mermaid
flowchart TD
    A["已呼叫 encoder_read()"] --> B{"s_initialized？"}
    B -->|否| C["return 0"]
    B -->|是| D["pcnt_unit_get_count() 傳回原始計數"]
    D --> E["clicks = raw_count / PULSES_PER_DETENT"]
    E --> F{"clicks 不為 0？"}
    F -->|否| G["return 0"]
    F -->|是| H["pcnt_unit_clear_count()"]
    H --> I["return clicks"]
    I --> J{"主迴圈：clicks > 0？"}
    J -->|"是 - CW"| K["menu_move(-1) - 上"]
    J -->|"否 - CCW（clicks < 0）"| L["menu_move(+1) - 下"]
```

> **殘量遺失：** 清除計數器會捨棄尚未累積成完整段落定位（detent click）的脈波。在 100 ms 的輪詢間隔下，對於一般使用者的操作速度而言，此影響可以忽略。

---

## 6. 跨開發板相容性（GPIO_NUM_NC 防護）

本模組中的每個驅動程式都包含針對 `GPIO_NUM_NC`（−1）的明確防護。這使得同一份原始程式碼可在 BSP 家族中的所有開發板上使用，不論實體上焊接了哪些週邊裝置。

```mermaid
flowchart LR
    subgraph BOARDS["使用相同驅動程式碼的開發板變體"]
        B1["pibot_pendant_v1_0\n按鈕：有  編碼器：有\n蜂鳴器：有  觸控：有"]
        B2["esp32s3_8048s070c\n按鈕：無  編碼器：無\n蜂鳴器：無  觸控：有"]
        B3["未來變體\n（部分焊接）"]
    end

    subgraph GUARD["GPIO_NUM_NC 防護模式"]
        G1["pin_bit(pin)\n無效引腳時回傳 0"]
        G2["buttons_init\npin_mask == 0 → 提前返回"]
        G3["encoder_init\nGPIO_IS_VALID 為 false → 提前返回"]
        G4["buzzer_init\nGPIO_IS_VALID 為 false → 提前返回"]
        G5["buzzer_beep_short\nGPIO_IS_VALID 為 false → 提前返回"]
    end

    B1 -->|"所有引腳皆有效"| G1
    B2 -->|"NC 引腳會傳回 0 或 false"| G1
    B3 --> G1
    G1 --> G2
    G1 --> G3
    G1 --> G4
    G1 --> G5
```

**`pin_bit()` — 共用的安全位元遮罩輔助函式（在 `buttons.c` 與 `buzzer.c` 中重複出現）：**

```c
static uint64_t pin_bit(gpio_num_t pin) {
    return GPIO_IS_VALID_GPIO(pin) ? (1ULL << pin) : 0ULL;
}
```

這樣可避免當 `pin` 為 `GPIO_NUM_NC`（−1）時，因向左位移負數而產生未定義行為。

---

## 7. 與 Factory App 的整合

此模組位於原始硬體與救援選單邏輯之間。它本身並不知道選單狀態——它只回報輸入事件。

```mermaid
graph TB
    subgraph FACTORY_APP["esp32s3_8048s070c_factory_app"]
        subgraph INPUT_MOD["esp32s3_8048s070c_factory_app_input - 此模組"]
            BTN2["buttons.c"]
            ENC2["encoder.c"]
            TCH2["touch.c"]
            BUZ2["buzzer.c"]
        end

        subgraph MAIN_MOD["esp32s3_8048s070c_factory_app_main"]
            AM["app_main()"]
            DM["dispatch_button()"]
            MV["menu_move()"]
            EA["execute_selected_action()"]
        end

        subgraph DISP_MOD["esp32s3_8048s070c_factory_app_display"]
            DBH["draw_button_hints()"]
            DBHP["draw_button_hint_pressed()"]
        end

        subgraph STOR_MOD["esp32s3_8048s070c_factory_app_storage"]
            SD["sdcard_mount / sdcard_unmount"]
        end
    end

    AM -->|"初始化順序"| INPUT_MOD
    BTN2 -->|"button_id_t"| AM
    ENC2 -->|"int clicks"| AM
    TCH2 -->|"touch_point_t"| AM
    AM --> DM
    DM --> MV
    DM --> EA
    EA --> SD
    AM -->|"恢復正常"| DBH
    AM -->|"按壓回饋"| DBHP
    AM -->|"聲音回饋"| BUZ2
```

**`app_main()` 中的初始化順序：**

1. `restore_otadata_from_backup()` —— 分割區管理
2. 顯示器初始化（`ek9716_init`、`gfx_init`）
3. `buttons_init()`
4. `encoder_init()`
5. `touch_init()`
6. `buzzer_init()`
7. 選單建構 + `draw_menu()`
8. 進入主輪詢迴圈

**主迴圈輪詢週期（約 100 ms）：**

| 步驟 | 呼叫 | 是否阻塞？ | 備註 |
|---|---|---|---|
| 1 | `encoder_read()` | 否 | 優先檢查，以維持編碼器的反應速度 |
| 2 | `button_wait_press(100)` | 是，最多 100 ms | 整個期間透過 `vTaskDelay` 讓出 CPU |
| 3 | `touch_read()` | 否 | 透過 `touch_was_pressed` 偵測上升緣 |

---

## 8. 硬體設定參考

所有引腳指派皆定義於 `hw_config.h`（不屬於本模組）。下表列出適用於此開發板的數值：

| 巨集 | 此開發板上的值 | 驅動程式 |
|---|---|---|
| `BUTTON_1_PIN` | `GPIO_NUM_NC` | `buttons.c` |
| `BUTTON_2_PIN` | `GPIO_NUM_NC` | `buttons.c` |
| `BUTTON_3_PIN` | `GPIO_NUM_NC` | `buttons.c` |
| `ENCODER_A_PIN` | `GPIO_NUM_NC` | `encoder.c` |
| `ENCODER_B_PIN` | `GPIO_NUM_NC` | `encoder.c` |
| `BUZZER_PIN` | `GPIO_NUM_NC` | `buzzer.c` |
| `TOUCH_I2C_PORT_IDX` | 由開發板定義 | `touch.c` |
| `TOUCH_I2C_SDA_PIN` | 由開發板定義 | `touch.c` |
| `TOUCH_I2C_SCL_PIN` | 由開發板定義 | `touch.c` |
| `TOUCH_I2C_FREQ_HZ` | 由開發板定義 | `touch.c` |
| `TOUCH_I2C_ADDR_LIST` | 由開發板定義 | `touch.c` |
| `TOUCH_RST_PIN` | 由開發板定義 | `touch.c` |
| `TOUCH_IRQ_PIN` | 由開發板定義 | `touch.c` |
| `SCREEN_WIDTH` | 800 | `touch.c` —— 重新縮放的目標值 |
| `SCREEN_HEIGHT` | 480 | `touch.c` —— 重新縮放的目標值 |

**相關文件：**

- 共用的 GT911 與 I2C 元件介面 → [`touch_drivers`](touch_drivers.md)、[`bus_drivers`](bus_drivers.md)
- 使用本模組輸出的救援選單 → [`esp32s3_8048s070c_factory_app_main`](esp32s3_8048s070c_factory_app_main.md)
- 用於繪製按鈕提示圖層（overlay）的顯示原語 → [`esp32s3_8048s070c_factory_app_display`](esp32s3_8048s070c_factory_app_display.md)
- 上層的工廠應用模組 → [`esp32s3_8048s070c_factory_app`](esp32s3_8048s070c_factory_app.md)
- PiBot 手持板上相對應的輸入模組 → [`pibot_pendant_v1_0_factory_app_input`](pibot_pendant_v1_0_factory_app_input.md)
