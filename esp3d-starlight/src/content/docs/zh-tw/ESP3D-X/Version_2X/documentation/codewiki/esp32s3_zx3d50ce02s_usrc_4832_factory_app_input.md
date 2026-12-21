---
title: "esp32s3_zx3d50ce02s_usrc_4832 工廠版應用程式 — 輸入子系統"
---

# esp32s3\_zx3d50ce02s\_usrc\_4832 工廠版應用程式 — 輸入子系統

`esp32s3_zx3d50ce02s_usrc_4832` 工廠版應用程式的**輸入子系統**，整合了製造測試與現場救援期間所用的一切人機介面裝置驅動程式：三個實體 GPIO 按鈕、一個正交旋轉編碼器、一個 FT5x06 電容式觸控控制器，以及一個以軟體模擬時序（bit-banged）驅動、提供聽覺回饋的蜂鳴器。每個驅動程式都刻意保持精簡——不使用 RTOS 佇列、不使用中斷、不使用動態記憶體配置——因此工廠版應用程式能維持確定性行為，易於稽核。

---

## 目錄

1. [模組脈絡](#1-模組脈絡)
2. [架構總覽](#2-架構總覽)
3. [元件參考](#3-元件參考)
   - 3.1 [按鈕（`buttons.c`）](#31-按鈕buttonsc)
   - 3.2 [旋轉編碼器（`encoder.c`）](#32-旋轉編碼器encoderc)
   - 3.3 [觸控螢幕（`touch.c` / `touch.h`）](#33-觸控螢幕touchc--touchh)
   - 3.4 [蜂鳴器（`buzzer.c`）](#34-蜂鳴器buzzerc)
4. [硬體設定](#4-硬體設定)
5. [資料流程與互動圖](#5-資料流與互動圖)
6. [程序流程](#6-處理流程)
7. [設計限制與不變條件](#7-設計限制與不變式)
8. [跨開發板模式](#8-跨開發板的共同模式)
9. [相關模組](#9-相關模組)

---

## 1. 模組脈絡

本模組是 [`esp32s3_zx3d50ce02s_usrc_4832_factory_app`](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md) 的子模組；該模組為獨立的工廠／救援應用程式，會在主手持器（pendant）韌體之前，燒錄至 ESP32-S3 ZX3D50CE02S-USRC-4832 開發板。

```
esp32s3_zx3d50ce02s_usrc_4832_factory_app
├── esp32s3_zx3d50ce02s_usrc_4832_factory_app_main     ← orchestration
├── esp32s3_zx3d50ce02s_usrc_4832_factory_app_display  ← gfx + ST7796 I80
├── esp32s3_zx3d50ce02s_usrc_4832_factory_app_input    ◄ THIS MODULE
├── esp32s3_zx3d50ce02s_usrc_4832_factory_app_storage  ← SD card
└── esp32s3_zx3d50ce02s_usrc_4832_factory_app_tools    ← flash helpers
```

主應用程式迴圈（請參見 [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_main`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_main.md)）會輪詢每一個輸入來源；本模組提供它所呼叫的四個輪詢 API。

---

## 2. 架構總覽

```mermaid
graph TD
    subgraph Factory_App_Input["工廠應用程式 - 輸入子系統"]
        direction TB
        BTN["buttons.c\nGPIO 輪詢 + 去抖動"]
        ENC["encoder.c\nPCNT 正交解碼"]
        TCH["touch.c\nFT5x06 透過 I2C"]
        BUZ["buzzer.c\n位元翻轉方波"]
    end

    subgraph ESP_IDF["ESP-IDF 驅動程式"]
        GPIO["driver/gpio"]
        PCNT["driver/pulse_cnt"]
        I2C["bus_i2c\n（共用元件）"]
        FT5["touch_ft5x06\n（共用元件）"]
        ROM["esp_rom_sys\n（延遲）"]
    end

    subgraph Hardware["實體硬體"]
        HW_BTN["3x Push Buttons\n(active-LOW)"]
        HW_ENC["Rotary Encoder\n(quadrature A/B)"]
        HW_TCH["FT5x06 Touch IC\n(I2C)"]
        HW_BUZ["Buzzer\n(passive)"]
    end

    subgraph Config["hw_config.h"]
        PINS["Pin assignments\nBUTTON_n_PIN\nENCODER_A/B_PIN\nTOUCH_*\nBUZZER_PIN"]
    end

    MAIN["main.c\n(factory app loop)"]

    Config --> BTN & ENC & TCH & BUZ

    BTN  --> GPIO --> HW_BTN
    ENC  --> PCNT --> HW_ENC
    TCH  --> I2C  --> FT5 --> HW_TCH
    BUZ  --> GPIO & ROM --> HW_BUZ

    MAIN -->|"buttons_init / button_is_pressed\nbutton_wait_press"| BTN
    MAIN -->|encoder_init / encoder_read| ENC
    MAIN -->|touch_init / touch_read| TCH
    MAIN -->|buzzer_init / buzzer_beep_short| BUZ
```

所有驅動程式都共用相同的兩階段生命週期：啟動時執行一次 **init**，之後在主迴圈中持續 **poll**。不使用回呼（callback）、ISR 或佇列。

---

## 3. 元件參考

### 3.1 按鈕（`buttons.c`）

**用途：**提供三個實體按鈕的阻塞式與非阻塞式存取，並內建 50 ms 軟體去抖動（debounce）。

#### 型別

| 識別碼 | 說明 |
|---|---|
| `button_id_t` | 列舉型別：`BTN_1`、`BTN_2`、`BTN_3`、`BTN_NONE`（定義於 `buttons.h`） |

#### 函式

---

##### `pin_bit` *（區域輔助函式）*

```c
static uint64_t pin_bit(gpio_num_t pin)
```

內部輔助函式。當 `pin` 為有效的 GPIO 時回傳 `1ULL << pin`，否則回傳 `0`。這樣可避免在位元遮罩運算式中直接位移 `GPIO_NUM_NC`（負值）時所產生的編譯時期負向位移警告。

---

##### `buttons_init`

```c
void buttons_init(void)
```

將三個按鈕 GPIO 全部設定為輸入模式，並啟用內部上拉電阻。按鈕引腳取自 `hw_config.h`（`BUTTON_1_PIN`、`BUTTON_2_PIN`、`BUTTON_3_PIN`）。

**防護檢查：**若三個引腳最終都解析為 `GPIO_NUM_NC`（此開發板版本沒有實體按鈕），此函式會建立一個全零的遮罩並立即返回，不會更動 GPIO 驅動程式。

**套用的 GPIO 設定：**

| 欄位 | 數值 |
|---|---|
| 模式 | `GPIO_MODE_INPUT` |
| 上拉 | `GPIO_PULLUP_ENABLE` |
| 下拉 | `GPIO_PULLDOWN_DISABLE` |
| 中斷 | `GPIO_INTR_DISABLE` |

---

##### `button_is_pressed`

```c
bool button_is_pressed(button_id_t btn)
```

若指定的按鈕目前處於按住狀態（active-LOW 邏輯——`0` 電平表示已按下），則傳回 `true`。若按鈕 ID 超出範圍或引腳無效（`GPIO_NUM_NC`），則立即傳回 `false`。

---

##### `button_wait_press`

```c
button_id_t button_wait_press(uint32_t timeout_ms)
```

阻塞式輪詢。以 20 ms 的迴圈掃描所有按鈕，直到偵測到按壓或經過 `timeout_ms` 毫秒為止。將 `timeout_ms` 傳入 `0` 則會無限等待。

**去抖動順序：**
1. 偵測下降沿（GPIO 位準 → 0）。
2. 等待 50 ms（`DEBOUNCE_MS`）。
3. 確認仍為按壓狀態。
4. 等待放開（位準 → 1）。
5. 放開後再等待 50 ms 的去抖動時間。
6. 回傳 `button_id_t`。

逾時時回傳 `BTN_NONE`。

---

#### 按鈕狀態機

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Detected : GPIO 位準 = 0
    Detected --> Debounce_Wait : 等待 50 ms
    Debounce_Wait --> Confirmed : 仍被壓下
    Debounce_Wait --> Idle : 已放開（抖動）
    Confirmed --> Wait_Release : 記錄按鈕
    Wait_Release --> Release_Debounce : GPIO 位準 = 1
    Release_Debounce --> Return_ID : 等待 50 ms
    Return_ID --> [*]
    Idle --> Timeout : 已經過時間 >= timeout_ms 且 timeout_ms != 0
    Timeout --> [*] : 傳回 BTN_NONE
```

---

### 3.2 旋轉編碼器（`encoder.c`）

**用途：** 使用 ESP32-S3 的硬體脈衝計數器（PCNT）外設來解碼正交旋轉編碼器。回傳自上次呼叫以來的定位卡榫點擊次數；不使用佇列或中斷。

#### 常數

| 巨集 | 值 | 說明 |
|---|---|---|
| `PULSES_PER_DETENT` | `4` | 每個實體定位卡榫對應的原始 PCNT 邊緣數。若旋轉感覺太靈敏或太遲鈍，可調整此值。 |

#### 函式

---

##### `encoder_init`

```c
esp_err_t encoder_init(void)
```

設定兩個 PCNT 通道以進行完整的正交解碼（`ENCODER_A_PIN`、`ENCODER_B_PIN`，來自 `hw_config.h`）。

**守衛條件：** 若任一引腳為 `GPIO_NUM_NC`，會立即回傳 `ESP_OK`。在這種情況下，`encoder_read()` 會安全地回傳 `0`。

**採用的設定：**

| 設定 | 值 |
|---|---|
| PCNT 上限 | `+1000` |
| PCNT 下限 | `-1000` |
| 雜訊濾波 | `max_glitch_ns = 1000`（與主韌體一致） |
| 上拉電阻 | A 與 B 引腳皆使用內部上拉電阻 |
| 通道 A 邊緣 | ENCODER_A_PIN：上升緣 `DECREASE`，下降緣 `INCREASE` |
| 通道 A 電平 | ENCODER_B_PIN：HIGH → KEEP，LOW → INVERSE |
| 通道 B 邊緣 | ENCODER_B_PIN：上升緣 `INCREASE`，下降緣 `DECREASE` |
| 通道 B 電平 | ENCODER_A_PIN：HIGH → KEEP，LOW → INVERSE |

---

##### `encoder_read`

```c
int encoder_read(void)
```

讀取累積的 PCNT 計數值，將其轉換為定位段點擊數（`count / PULSES_PER_DETENT`），清除計數器，並返回點擊次數。若編碼器尚未初始化，或自上次呼叫以來尚未完成任何一個完整的定位段，則返回 `0`。

**注意：**計數器會在每次讀取後清除。剩餘脈波（不足一個完整定位段）會被捨棄。如此可避免累積誤差漂移，代價是失去次定位段的精度，但對於出廠選單的導覽而言是可以接受的。

返回值：正數＝順時針，負數＝逆時針（符號取決於實體接線；若方向相反，請對調 `PCNT_CHANNEL_EDGE_ACTION_INCREASE` / `DECREASE`）。

---

#### PCNT 通道接線

```mermaid
graph LR
    subgraph Channel_A["通道 A"]
        A_EDGE["邊緣：ENCODER_A_PIN\n上升=DECREASE / 下降=INCREASE"]
        B_LEVEL["電平：ENCODER_B_PIN\nHIGH=KEEP / LOW=INVERSE"]
    end
    subgraph Channel_B["通道 B"]
        B_EDGE["邊緣：ENCODER_B_PIN\n上升=INCREASE / 下降=DECREASE"]
        A_LEVEL["電平：ENCODER_A_PIN\nHIGH=KEEP / LOW=INVERSE"]
    end
    A_EDGE --> PCNT_UNIT["PCNT 計數器\n限制：-1000..+1000\n毛刺濾波：1000 ns"]
    B_LEVEL --> PCNT_UNIT
    B_EDGE --> PCNT_UNIT
    A_LEVEL --> PCNT_UNIT
    PCNT_UNIT --> encoder_read["encoder_read()\ncount / 4 = 點擊數"]
```

---

### 3.3 觸控螢幕（`touch.c` / `touch.h`）

**目的：** 封裝共用的 `touch_ft5x06` 硬體驅動元件的薄層封装。透過 I2C 初始化 FT5x06 電容式觸控 IC，並回傳已換算為螢幕像素的觸控座標。

#### 型別

```c
/* touch.h */
typedef struct {
    bool    pressed;   /* true if a finger is detected */
    int16_t x;         /* screen X pixel [0 .. SCREEN_WIDTH-1], or -1 if not pressed */
    int16_t y;         /* screen Y pixel [0 .. SCREEN_HEIGHT-1], or -1 if not pressed */
} touch_point_t;
```

#### 函式

---

##### `touch_init`

```c
void touch_init(void)
```

初始化 I2C 總線（`bus_i2c_init`），並使用 `hw_config.h` 中的編譯期常數設定 FT5x06 控制器（`touch_ft5x06_configure`）。

**關鍵設計決策（記錄於檔案標頭中）：**

- **固定的 `x_max` / `y_max`：** 自動偵測已被刻意停用。另一塊板子（esp32s3_hmi43v3）上的 FT5x06 曾被發現會回報錯誤的自動偵測值；因此主動改用 `hw_config.h` 中的固定值，以避免再次出現相同的問題。
- **沒有獨立的觸控重置：** `TOUCH_RST_PIN` 為 `GPIO_NUM_NC`。觸控 IC 與顯示器共用實體重置線（`TFT_RST_PIN`）。顯示器驅動程式（`st7796_i80_init()`，在 `main.c` 中於 `touch_init()` 之前呼叫）已經會發出重置脈衝，並順帶使 FT5x06 離開重置狀態。因此 `touch_init()` 必須在顯示器初始化**之後**才呼叫。
- 若初始化發生任何錯誤，`s_initialized` 會保持為 `false`，後續的 `touch_read()` 呼叫會回傳安全的「未按下」值而不會當機。

**套用的 FT5x06 設定欄位：**

| 欄位 | `hw_config.h` 中的來源 |
|---|---|
| `i2c_addr` | `TOUCH_I2C_ADDR_LIST` |
| `i2c_port` | `TOUCH_I2C_PORT_IDX` |
| `i2c_clk_speed` | `TOUCH_I2C_FREQ_HZ` |
| `rst_pin` | `TOUCH_RST_PIN`（`GPIO_NUM_NC`） |
| `int_pin` | `TOUCH_IRQ_PIN` |
| `swap_xy` | `TOUCH_SWAP_XY_FLAG` |
| `invert_x` | `TOUCH_MIRROR_X_FLAG` |
| `invert_y` | `TOUCH_MIRROR_Y_FLAG` |
| `x_max` | `TOUCH_X_MAX`（固定值，非自動偵測） |
| `y_max` | `TOUCH_Y_MAX`（固定值，非自動偵測） |

---

##### `touch_read`

```c
touch_point_t touch_read(void)
```

呼叫 `touch_ft5x06_read()`，並將控制器輸出的原始座標對應為螢幕像素：

```
pt.x = raw_x * SCREEN_WIDTH  / touch_ft5x06_get_x_max()
pt.y = raw_y * SCREEN_HEIGHT / touch_ft5x06_get_y_max()
```

若驅動程式尚未初始化或未偵測到手指，則傳回 `{ .pressed = false, .x = -1, .y = -1 }`。

---

#### 觸控座標處理流程

```mermaid
flowchart LR
    HW["FT5x06 IC\n（原始 I2C 資料）"]
    DRV["touch_ft5x06_read()\n共用硬體驅動程式"]
    SCALE["座標重新縮放\nx = raw_x x SCREEN_WIDTH / x_max\ny = raw_y x SCREEN_HEIGHT / y_max"]
    APP["touch_point_t\n{pressed, x, y}\n以螢幕像素為單位"]

    HW -->|"I2C 輪詢"| DRV --> SCALE --> APP
```

---

### 3.4 蜂鳴器（`buzzer.c`）

**用途：** 透過 GPIO 上的軟體位元翻轉（bit-banging）產生短暫的確認嗶聲（約 2700 Hz、40 ms）。不需要 PWM 或 LEDC 週邊模組。

#### 常數

| 巨集 | 值 | 說明 |
|---|---|---|
| `BEEP_FREQ_HZ` | `2700` | 方波翻轉頻率（Hz） |
| `BEEP_DURATION_MS` | `40` | 蜂鳴總時長（毫秒） |

#### 函式

---

##### `pin_bit` *（區域輔助函式）*

```c
static uint64_t pin_bit(gpio_num_t pin)
```

與 `buttons.c` 中相同的防呆輔助函式。會回傳有效的 GPIO 位元遮罩，或針對 `GPIO_NUM_NC` 回傳 `0`。可避免在組建 `gpio_config.pin_bit_mask` 時產生編譯時期的負向位移警告。

---

##### `buzzer_init`

```c
void buzzer_init(void)
```

將 `BUZZER_PIN` 設定為推挽輸出並輸出 LOW。若 `BUZZER_PIN` 為 `GPIO_NUM_NC`（此開發板版本沒有蜂鳴器），則立即返回。

---

##### `buzzer_beep_short`

```c
void buzzer_beep_short(void)
```

透過程式碼在目標頻率翻轉 GPIO 並使用忙碌迴圈延遲（`esp_rom_delay_us`），產生一聲短促的嗶聲。

**時序計算：**

```
half_period_us = 1 000 000 / (2 x 2700) = ~185 us
cycles         = (2700 x 40) / 1000     = 108 full square-wave cycles
```

此函式會將呼叫它的任務阻塞約 40 ms。在 factory 情境中這是刻意設計的——主迴圈並非時間關鍵，且聲音回饋必須與使用者的操作同步（按鈕確認、選單選擇）。此函式**不可**在 ISR 環境中呼叫。

---

## 4. 硬體設定

此電路板的所有引腳配置與調校常數都集中在 `hw_config.h`（與板子相關）中。下表彙整了本模組所使用的邏輯常數。

| 常數 | 驅動程式 | 說明 |
|---|---|---|
| `BUTTON_1_PIN` | buttons.c | 實體按鈕 1 的 GPIO |
| `BUTTON_2_PIN` | buttons.c | 實體按鈕 2 的 GPIO |
| `BUTTON_3_PIN` | buttons.c | 實體按鈕 3 的 GPIO |
| `ENCODER_A_PIN` | encoder.c | PCNT 正交解碼通道 A 的 GPIO |
| `ENCODER_B_PIN` | encoder.c | PCNT 正交解碼通道 B 的 GPIO |
| `TOUCH_I2C_PORT_IDX` | touch.c | I2C 週邊埠編號 |
| `TOUCH_I2C_SDA_PIN` | touch.c | I2C SDA 的 GPIO |
| `TOUCH_I2C_SCL_PIN` | touch.c | I2C SCL 的 GPIO |
| `TOUCH_I2C_FREQ_HZ` | touch.c | I2C 時鐘速度 |
| `TOUCH_I2C_ADDR_LIST` | touch.c | FT5x06 的 I2C 位址 |
| `TOUCH_IRQ_PIN` | touch.c | 觸控中斷 GPIO（選填，未使用輪詢） |
| `TOUCH_RST_PIN` | touch.c | `GPIO_NUM_NC` — 與 `TFT_RST_PIN` 共用 |
| `TOUCH_SWAP_XY_FLAG` | touch.c | 軸向交換旗標 |
| `TOUCH_MIRROR_X_FLAG` | touch.c | X 軸鏡像旗標 |
| `TOUCH_MIRROR_Y_FLAG` | touch.c | Y 軸鏡像旗標 |
| `TOUCH_X_MAX` | touch.c | 固定的 X 軸原始全量程（非自動偵測） |
| `TOUCH_Y_MAX` | touch.c | 固定的 Y 軸原始全量程（非自動偵測） |
| `SCREEN_WIDTH` | touch.c | 目標顯示器的像素寬度 |
| `SCREEN_HEIGHT` | touch.c | 目標顯示器的像素高度 |
| `BUZZER_PIN` | buzzer.c | 驅動無源蜂鳴器的 GPIO |

任何定義為 `GPIO_NUM_NC` 的引腳都會讓對應的驅動程式靜默地跳過初始化。這使得同一份原始碼檔案能夠在可能省略某些週邊設備的各種板子變體上編譯並正常運作。

---

## 5. 資料流與互動圖

### 5.1 模組相依圖

```mermaid
graph TD
    subgraph This_Module["輸入子系統（本模組）"]
        BTN["buttons.c"]
        ENC["encoder.c"]
        TCH["touch.c / touch.h"]
        BUZ["buzzer.c"]
    end

    subgraph Shared_HW["共用硬體驅動程式"]
        FT5X06["touch_ft5x06\nhardware/common/drivers/touch_ft5x06/"]
        BUS_I2C["bus_i2c\nhardware/common/drivers/bus_i2c/"]
    end

    subgraph ESPIDF["ESP-IDF"]
        GPIO_DRV["driver/gpio"]
        PCNT_DRV["driver/pulse_cnt"]
        ROM_DRV["esp_rom_sys"]
    end

    HW_CONFIG["hw_config.h\n（開發板引腳定義表）"]
    MAIN_APP["工廠應用程式主程式\n(factory_app_main)"]

    HW_CONFIG --> BTN & ENC & TCH & BUZ

    BTN --> GPIO_DRV
    ENC --> PCNT_DRV
    TCH --> BUS_I2C --> FT5X06
    BUZ --> GPIO_DRV
    BUZ --> ROM_DRV

    MAIN_APP --> BTN & ENC & TCH & BUZ
```

### 5.2 初始化時序

顯示器驅動程式必須在 `touch_init()` 之前執行，因為 FT5x06 與 TFT 共用重設線。

```mermaid
sequenceDiagram
    participant main  as main.c (app_main)
    participant disp  as gfx / 顯示驅動程式
    participant btn   as buttons.c
    participant enc   as encoder.c
    participant tch   as touch.c
    participant buz   as buzzer.c
    participant idf   as ESP-IDF 驅動程式

    Note over main: 開發板開機 / app_main()

    main ->> disp: st7796_i80_init()
    Note over disp: 螢幕重設脈衝也會讓 FT5x06 脫離重設狀態

    main ->> btn: buttons_init()
    btn  ->> idf: gpio_config(BTN_1..3, INPUT + PULLUP)

    main ->> enc: encoder_init()
    enc  ->> idf: pcnt_new_unit() + 2x pcnt_new_channel()
    enc  ->> idf: pcnt_unit_start()

    main ->> tch: touch_init()
    tch  ->> idf: bus_i2c_init(port, SDA, SCL)
    tch  ->> idf: touch_ft5x06_configure(config)

    main ->> buz: buzzer_init()
    buz  ->> idf: gpio_config(BUZZER_PIN, OUTPUT)

    Note over main: 所有輸入皆已就緒，進入工廠選單迴圈
```

### 5.3 執行期輪詢週期

```mermaid
sequenceDiagram
    participant poll as 主迴圈（約 20 ms）
    participant btn  as button_is_pressed()
    participant enc  as encoder_read()
    participant tch  as touch_read()
    participant buz  as buzzer_beep_short()

    loop 每約 20 ms
        poll  ->> btn: 掃描 BTN_1、BTN_2、BTN_3
        btn  -->> poll: 已按下／未按下

        poll  ->> enc: 取得自上次輪詢以來的點擊數
        enc  -->> poll: int（正數=CW、負數=CCW、0=無變化）

        poll  ->> tch: 讀取觸控狀態
        tch  -->> poll: touch_point_t {pressed, x, y}

        alt 使用者動作已確認（例如選單選擇）
            poll ->> buz: buzzer_beep_short()
            Note over buz: 阻塞約 40 ms（bit-bang 忙碌等待）
        end
    end
```

---

## 6. 處理流程

### 6.1 按鈕偵測與去抖動（`button_wait_press`）

```mermaid
flowchart TD
    START([進入 button_wait_press]) --> POLL_LOOP

    POLL_LOOP["每 20 ms 掃描 BTN_1 至 BTN_3\n"]
    POLL_LOOP --> TIMEOUT_CHK{"elapsed >= timeout_ms\n且 timeout_ms != 0？"}
    TIMEOUT_CHK -->|是| RETURN_NONE([傳回 BTN_NONE])
    TIMEOUT_CHK -->|否| LEVEL_CHK{"GPIO 位準 = 0\n（按鈕已按下）？"}
    LEVEL_CHK -->|否| DELAY["vTaskDelay(20 ms)\nelapsed += 20"]
    DELAY --> POLL_LOOP

    LEVEL_CHK -->|是| DEBOUNCE1["vTaskDelay(50 ms)"]
    DEBOUNCE1 --> CONFIRM{"仍持續按壓？"}
    CONFIRM -->|否 - 雜訊突波| POLL_LOOP
    CONFIRM -->|是| WAIT_REL["輪詢直到 GPIO = 1\n（按鈕已放開）"]
    WAIT_REL --> DEBOUNCE2["vTaskDelay(50 ms)"]
    DEBOUNCE2 --> RETURN_ID([回傳 button_id_t])
```

### 6.2 編碼器讀取與點擊轉換

```mermaid
flowchart TD
    START([已呼叫 encoder_read]) --> INIT_CHK{"s_initialized?"}
    INIT_CHK -->|否| RET0([傳回 0])
    INIT_CHK -->|是| GET_COUNT["pcnt_unit_get_count()\ncount = 原始 PCNT 值"]
    GET_COUNT --> DIVIDE["clicks = count / PULSES_PER_DETENT\n（整數除法，捨棄餘數）"]
    DIVIDE --> ANY{"clicks != 0?"}
    ANY -->|否| RET0B([傳回 0])
    ANY -->|是| CLEAR["pcnt_unit_clear_count()\n（避免累積漂移）"]
    CLEAR --> RETCLICKS([返回點擊])
```

### 6.3 觸控讀取與座標縮放

```mermaid
flowchart TD
    START([呼叫 touch_read]) --> INIT_CHK{"s_initialized？"}
    INIT_CHK -->|否| SAFE([返回 pressed=false, x=-1, y=-1])
    INIT_CHK -->|是| READ["touch_ft5x06_read()\n原始 x、y、is_pressed"]
    READ --> PRESSED{"is_pressed？"}
    PRESSED -->|否| SAFE2([返回 pressed=false, x=-1, y=-1])
    PRESSED -->|是| SCALE["x = raw_x x SCREEN_WIDTH / x_max\ny = raw_y x SCREEN_HEIGHT / y_max"]
    SCALE --> RETPT([返回 touch_point_t])
```

---

## 7. 設計限制與不變式

| 限制 | 詳細說明 |
|---|---|
| **不使用動態記憶體配置** | 所有狀態都保存在 `static` 變數（`s_pcnt_unit`、`s_initialized`）中。此模組任何地方都不使用 `malloc`。 |
| **不使用中斷服務程式或佇列** | 按鍵與觸控完全由呼叫端輪詢。編碼器使用硬體 PCNT 計數（由硬體累加計數值）；結果是被輪詢讀取，而非透過回呼函式推送。 |
| **阻塞式嗶聲** | `buzzer_beep_short()` 使用 `esp_rom_delay_us` 進行忙碌等待，會阻塞呼叫端約 40 ms。**絕對不可**在中斷服務程式內容中呼叫。在迴圈沒有時間關鍵性的出廠選單內容中則可以接受。 |
| **每個驅動程式中的 GPIO_NUM_NC 防護** | 每個初始化函式都會在執行階段檢查引腳是否有效。無效的引腳會產生為零的位元遮罩或提前 `return`。對於省略任何週邊設備的開發板變體，建置仍然有效。 |
| **觸控重設與顯示器共用** | `TOUCH_RST_PIN = GPIO_NUM_NC`。FT5x06 必須在顯示器驅動程式發出重設脈衝**之後**才初始化。違反此順序會使觸控 IC 停留在重設狀態，`touch_ft5x06_configure` 將會失敗。 |
| **固定的觸控比例** | `x_max`/`y_max` 的自動偵測已停用。若 IC 回報的範圍與 `hw_config.h` 所指定者不同，座標對應就會錯誤。若 IC 變更，請手動更新 `hw_config.h`。 |
| **每次輪詢都清除 PCNT 計數器** | 每次呼叫 `encoder_read()` 時，定位段之間的次要脈衝都會被捨棄。在輪詢間隔小於或等於 100 ms、且每個定位段有 4 個脈衝的情況下，使用者無法察覺。 |
| **所有條件式都加上大括號** | 依專案規則：`FACTORY_LOGD` 巨集可能編譯為空述句；每個 `if`/`else`/`for`/`while` 都使用 `{}`，以便在巨集主體消失時仍能保持正確。 |

---

## 8. 跨開發板的共同模式

此輸入子系統是某個模式在每個具有出廠應用的開發板上重複出現的實例。同系列的實作遵循相同的公開 API 與檔案結構，僅硬體細節不同：

| 開發板 | 觸控 IC | 顯示器匯流排 | 與本開發板相比的顯著差異 |
|---|---|---|---|
| `esp32s3_zx3d50ce02s_usrc_4832`（本板） | FT5x06（I2C） | Intel 8080（ST7796） | RST 與 TFT 共用；固定的 x/y 最大值 |
| [`esp32s3_hmi43v3`](esp32s3_hmi43v3_factory_app_input.md) | FT5x06（I2C） | Intel 8080（RM68120） | 獨立的 RST 引腳 |
| [`esp32s3_bzm_tft35_gt911`](esp32s3_bzm_tft35_gt911_factory_app_input.md) | GT911（I2C） | SPI（ST7796） | 不同的觸控驅動程式 |
| [`esp32s3_8048s070c`](esp32s3_8048s070c_factory_app_input.md) | 無 | RGB 並行 | 出廠應用中沒有觸控 |
| [`pibot_pendant_v1_0`](pibot_pendant_v1_0_factory_app_input.md) | XPT2046（SPI） | SPI（ILI9341） | 電阻式觸控，含校正 |

公開 API（`buttons_init`、`button_is_pressed`、`button_wait_press`、`encoder_init`、`encoder_read`、`touch_init`、`touch_read`、`touch_point_t`、`buzzer_init`、`buzzer_beep_short`）在所有開發板上都完全相同，使 `main.c` 能在每個目標上無需修改即可編譯。

---

## 9. 相關模組

| 模組 | 關係 |
|---|---|
| [`esp32s3_zx3d50ce02s_usrc_4832_factory_app`](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md) | 上層：本開發板的完整出廠應用 |
| [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_main`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_main.md) | 直接呼叫端：從出廠選單迴圈輪詢全部四個輸入 API |
| [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_esp32s3_zx3d50ce02s_usrc_4832_factory_app_display`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md) | 同系列的顯示器模組：必須先初始化 —— 其重設脈衝會喚醒 FT5x06 觸控 IC |
| [`touch_drivers`](touch_drivers.md) | 共用的 `touch_ft5x06` 驅動程式元件，由 `touch.c` 使用 |
| [`bus_drivers`](bus_drivers.md) | 共用的 `bus_i2c` 元件，用於初始化 FT5x06 的 I2C 匯流排 |
| [`physical_input`](physical_input.md) | 共用的 `phy_encoder` 與 `phy_buttons` 驅動程式元件，由主韌體 BSP 層使用 |
| [`esp32s3_zx3d50ce02s_usrc_4832_bsp`](esp32s3_zx3d50ce02s_usrc_4832_bsp.md) | 本開發板上主韌體的 BSP；使用相同的 `touch_ft5x06` 驅動程式與 PCNT 編碼器模式 |
| [`buzzer`](buzzer.md) | 主韌體的音效模組（`esp3d_sound.h`）；出廠應用改用這個更簡單的獨立 bit-bang 實作 |
