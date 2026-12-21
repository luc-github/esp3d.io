---
title: "pibot_pendant_v1_0_factory_app_input"
---

# pibot\_pendant\_v1\_0\_factory\_app\_input

PiBot Pendant v1.0 出廠／救援應用程式的輸入子系統。它為所有實體輸入週邊裝置提供
以輪詢為基礎的驅動程式——三個按鍵、一個正交旋轉編碼器、一個電容式觸控螢幕，以及
一個用於觸覺回饋的蜂鳴器——直接建置於 ESP-IDF 基礎元件之上，不使用任何 RTOS 佇列、
ISR，也不使用正式產品 BSP 所用的抽象層。

---

## 目錄

1. [目的與範圍](#1-目的與範圍)
2. [在出廠應用程式中的脈絡](#2-在出廠應用程式中的脈絡)
3. [模組架構](#3-模組架構)
4. [元件參考](#4-元件參考)
   - 4.1 [按鍵](#41-按鈕)
   - 4.2 [旋轉編碼器](#42-旋轉編碼器)
   - 4.3 [觸控控制器](#43-觸控控制器)
   - 4.4 [蜂鳴器](#44-蜂鳴器)
5. [資料型別](#5-資料型別)
6. [輸入事件流程](#6-輸入事件流程)
7. [硬體對應](#7-硬體對應)
8. [設計決策](#8-設計決策)
9. [相關模組](#9-相關模組)

---

## 1. 目的與範圍

出廠／救援應用程式獨立於主手控制器韌體之外執行。
它的目的是硬體驗證、OTA 分割區管理，以及透過 SD 卡進行
韌體更新。由於必須在主韌體缺席或已損毀的情況下仍能運作，
它不能依賴主韌體的高階 BSP 或驅動程式堆疊。

此輸入模組提供在出廠工作階段中驅動手控制器實體控制項所需的
絕對最小功能：

| 週邊裝置 | 檔案 | 目的 |
|---|---|---|
| 按鍵（×3） | `buttons.c` | 選單導覽、動作確認 |
| 旋轉編碼器 | `encoder.c` | 清單捲動、數值調整 |
| FT6336U 觸控面板 | `touch.c / touch.h` | 以觸控方式操作選單 |
| 被動式蜂鳴器 | `buzzer.c` | 針對使用者操作的聲音回饋 |

這四個驅動程式皆**僅採用輪詢**。不使用中斷服務常式、不使用 FreeRTOS
事件群組，也不使用環形緩衝區。主應用程式迴圈位於
[`pibot_pendant_v1_0_factory_app_main`](pibot_pendant_v1_0_factory_app_main.md)，
它會直接呼叫每個驅動程式。

---

## 2. 在出廠應用程式中的脈絡

```mermaid
graph TD
    subgraph pibot_pendant_v1_0_factory_app["pibot_pendant_v1_0_factory_app"]
        MAIN["main.c\n(app_main / 選單迴圈)"]
        INPUT["**輸入模組** ← 你在此\n按鈕 · 編碼器 · 觸控 · 蜂鳴器"]
        DISPLAY["顯示模組\ngfx · ili9341"]
        STORAGE["儲存模組\nsdcard"]
        TOOLS["工具\nflash_all · flash_factory\ngenerate_font · snap2png"]
    end

    MAIN -->|呼叫| INPUT
    MAIN -->|呼叫| DISPLAY
    MAIN -->|呼叫| STORAGE

    subgraph Hardware
        BTN["按鈕\n(GPIO,低電位有效)"]
        ENC["編碼器\n(PCNT 正交解碼)"]
        TCH["觸控\n(FT6336U / I2C)"]
        BZR["蜂鳴器\n(GPIO 軟體模擬時序)"]
        LCD["ILI9341 LCD\n(SPI)"]
        SD["SD 卡\n(SPI)"]
    end

    INPUT -->|GPIO 輪詢| BTN
    INPUT -->|PCNT 讀取| ENC
    INPUT -->|I2C 讀取| TCH
    INPUT -->|GPIO 準位翻轉| BZR
    DISPLAY --> LCD
    STORAGE --> SD

    subgraph BOOTLOADER["自訂開機載入程式\n(pibot_pendant_v1_0_bootloader)"]
        BL_HOOKS["hooks.c\nbeep_short / beep_confirm\nbackup_and_erase_otadata"]
    end

    BL_HOOKS -.->|相同的軟體模擬時序技巧| BZR
```

出廠應用程式本身位於 `boards/pibot_pendant_v1_0/Factory/`，並且是與主 pendant 韌體完全獨立的 ESP-IDF 專案。它與 bootloader hook 共用**硬體接腳定義**（`hw_config.h`），但對主韌體原始碼樹沒有任何編譯時期的相依性。

---

## 3. 模組架構

### 3.1 靜態結構

```mermaid
classDiagram
    class buttons {
        -gpio_num_t btn_pins[3]
        +buttons_init() void
        +button_is_pressed(button_id_t) bool
        +button_wait_press(timeout_ms) button_id_t
    }

    class encoder {
        -pcnt_unit_handle_t s_pcnt_unit
        -bool s_initialized
        +encoder_init() esp_err_t
        +encoder_read() int
    }

    class touch {
        -bool s_initialized
        -touch_write_byte(reg, data) esp_err_t
        -touch_read_registers(reg, data, len) esp_err_t
        +touch_init() void
        +touch_read() touch_point_t
    }

    class touch_point_t {
        +bool pressed
        +int16_t x
        +int16_t y
    }

    class buzzer {
        +buzzer_init() void
        +buzzer_beep_short() void
    }

    touch --> touch_point_t : 傳回
    buttons --> button_id_t : 使用列舉
```

### 3.2 週邊裝置相依性地圖

```mermaid
graph LR
    subgraph "ESP-IDF 週邊設備"
        GPIO["driver/gpio"]
        PCNT["driver/pulse_cnt"]
        I2C["driver/i2c"]
        ROM["esp_rom_sys"]
    end

    subgraph "FreeRTOS"
        TASK["freertos/task\n(vTaskDelay)"]
    end

    subgraph "開發板設定"
        HW["hw_config.h\n(接腳配置)"]
        LOG["factory_log.h\n(FACTORY_LOGD 巨集)"]
    end

    buttons --> GPIO
    buttons --> TASK
    buttons --> HW

    encoder --> PCNT
    encoder --> GPIO
    encoder --> HW
    encoder --> LOG

    touch --> I2C
    touch --> TASK
    touch --> HW
    touch --> LOG

    buzzer --> GPIO
    buzzer --> ROM
    buzzer --> HW
```

---

## 4. 元件參考

### 4.1 按鈕

**檔案:** `boards/pibot_pendant_v1_0/Factory/main/buttons.c`

#### 總覽

管理三個輕觸式按鈕(BTN_1、BTN_2、BTN_3)。按鈕採**低電位觸發(active-low)**
接法:按下時 GPIO 讀到 `0`,放開時讀到 `1`。已啟用內部
上拉電阻;不需要外部電阻。

#### 初始化

```c
void buttons_init(void);
```

設定 `BUTTON_1_PIN`、`BUTTON_2_PIN` 與 `BUTTON_3_PIN`（來自 `hw_config.h`）
為輸入模式，並啟用內部 pulls-up（上拉電阻），不使用中斷。

**套用的 GPIO 設定：**

| 欄位 | 數值 |
|---|---|
| mode | `GPIO_MODE_INPUT` |
| pull_up_en | `GPIO_PULLUP_ENABLE` |
| pull_down_en | `GPIO_PULLDOWN_DISABLE` |
| intr_type | `GPIO_INTR_DISABLE` |

#### API

```c
bool button_is_pressed(button_id_t btn);
```

若 `btn` 對應的 GPIO 讀值為 `0`（低電位致動），則傳回 `true`。若 `btn` 超出有效範圍（`BTN_1`–`BTN_3`），則立即傳回 `false`。

---

```c
button_id_t button_wait_press(uint32_t timeout_ms);
```

阻塞式呼叫。以 20 ms 間隔輪詢全部三個按鈕，並在偵測到時套用 50 ms 的去彈跳（debounce）。會等待按鈕**放開**後才回傳，
然後在放開之後再額外加一次 50 ms 的去彈跳。

| `timeout_ms` | 行為 |
|---|---|
| `0` | 無限等待 |
| `> 0` | 若在此期間沒有發生按壓，則於該毫秒數後回傳 `BTN_NONE` |

#### 按鈕時序圖

```mermaid
sequenceDiagram
    participant Caller
    participant Poller as 輪詢任務
    participant GPIO as GPIO 引腳

    Caller->>Poller: button_wait_press(timeout_ms)
    loop 每 20 ms 輪詢一次
        Poller->>GPIO: gpio_get_level()
        GPIO-->>Poller: HIGH（未按下）
    end
    Poller->>GPIO: gpio_get_level()
    GPIO-->>Poller: LOW（偵測到按下）
    Poller->>Poller: vTaskDelay 50 ms 去抖動
    Poller->>GPIO: gpio_get_level()
    GPIO-->>Poller: LOW（已確認）
    loop 等待放開，每 20 ms 輪詢一次
        Poller->>GPIO: gpio_get_level()
        GPIO-->>Poller: LOW（仍按住）
    end
    Poller->>GPIO: gpio_get_level()
    GPIO-->>Poller: HIGH（已放開）
    Poller->>Poller: vTaskDelay 50 ms 放開後去抖動
    Poller-->>Caller: button_id_t BTN_1 / BTN_2 / BTN_3
```

---

### 4.2 旋轉編碼器

**檔案：** `boards/pibot_pendant_v1_0/Factory/main/encoder.c`

#### 總覽

使用 ESP32 的 **PCNT**（脈衝計數器）週邊，實作 Pendant 旋轉編碼器的正交解碼。
此為完全輪詢（polled）的方式：硬體自主累積計數，應用程式則依需求讀取已累積的點擊數。

#### 設定常數

| 常數 | 值 | 備註 |
|---|---|---|
| `PULSES_PER_DETENT` | `4` | 若旋轉感覺過於靈敏或過於遲鈍，可調整此值 |
| 上限 | `1000` | PCNT 飽和上限 |
| 下限 | `-1000` | PCNT 飽和上限 |
| 雜訊濾波 | `1000 ns` | 與正式版 BSP 中主韌體的設定一致 |

#### 初始化

```c
esp_err_t encoder_init(void);
```

設定具兩個通道嘅 PCNT 單位，以進行完整嘅正交解碼：

- **通道 A** — 偵測 `ENCODER_A_PIN` 上嘅邊緣，並使用 `ENCODER_B_PIN` 作為電位
- **通道 B** — 偵測 `ENCODER_B_PIN` 上嘅邊緣，並使用 `ENCODER_A_PIN` 作為電位

兩個通道皆設定為標準正交動作（其中一個邊緣方向遞增、另一個方向遞減，并由相反引腳電位決定反相）。已啟用 GPIO 內部上拉電阻；電路板上沒有外部上拉電阻。

成功時回傳 `ESP_OK`；若任何 PCNT API 呼叫失敗，則在內部呼叫 `ESP_ERROR_CHECK`。

#### 讀取點擊數

```c
int encoder_read(void);
```

讀取 PCNT 計數值，除以 `PULSES_PER_DETENT` 以產生整數的**段落卡點數（detent clicks）**，然後清除計數器並回報卡點數。若尚未初始化，或自上次呼叫以來沒有任何移動，則回報 `0`。

> **注意：**每次讀取時，不足一個完整卡點的剩餘脈波都會被捨棄。
> 這可避免在典型的 100 ms 輪詢速率下產生漂移累積。考量到編碼器實體上的卡點解析度，
> 此取捨的影響微乎其微。

#### 正交解碼示意圖

```mermaid
stateDiagram-v2
    direction LR
    [*] --> Idle

    Idle --> CW_Step : A 出現上升緣，B 為 HIGH
    CW_Step --> Idle : PCNT 計數遞增

    Idle --> CCW_Step : A 出現上升緣，B 為 LOW
    CCW_Step --> Idle : PCNT 計數遞減

    note right of CW_Step
        完整定位段 = 4 個 PCNT 邊緣
        encoder_read() 回傳
        累計計數除以 4
        然後清除計數器
    end note
```

---

### 4.3 觸控控制器

**檔案：** `boards/pibot_pendant_v1_0/Factory/main/touch.c`、  
`boards/pibot_pendant_v1_0/Factory/main/touch.h`

#### 總覽

透過 I2C 提供一個極簡的輪詢介面，供 **FT6336U** 電容式觸控控制器使用。  
中斷模式已被刻意停用，讓出廠應用程式保持獨立自主且不使用中斷。  
座標以螢幕像素空間回傳，此開發板不需要任何交換（swap）或反轉（invert）轉換。

#### 初始化

```c
void touch_init(void);
```

使用 `TOUCH_I2C_PORT_IDX`、`TOUCH_SDA_PIN` 與 `TOUCH_SCL_PIN` 在 `TOUCH_I2C_FREQ_HZ` 下設定 I2C 主機总线（全部來自 `hw_config.h`）。SDA 與 SCL 兩條線皆已啟用內部上拉電阻。

匯流排安裝完成後，會設定四個 FT6336U 暫存器：

| 暫存器 | 位址 | 寫入值 | 效果 |
|---|---|---|---|
| `FT6336U_DEVICE_MODE` | `0x00` | `0x00` | 正常操作模式 |
| `FT6336U_THRESHHOLD` | `0x80` | `40` | 觸控偵測閾值 |
| `FT6336U_TOUCHRATE_ACTIVE` | `0x88` | `0x0E` | 主動回報速率 |
| `FT6336U_INTERRUPT_MODE` | `0xA4` | `0` | **輪詢模式**（中斷已停用） |

#### 讀取觸控狀態

```c
touch_point_t touch_read(void);
```

從暫存器 `0x02` 開始讀取 5 個位元組（觸控數量 + 第一個觸控點座標）。在下列情況下會傳回 `pressed = false` 且 `x = y = -1` 的 `touch_point_t`：

- 驅動程式尚未初始化
- I2C 交易失敗（50 ms 逾時）
- 未偵測到觸控（`touch_points == 0`）
- 觸控數量 ≥ 6（表示讀取錯誤或雜訊資料）

在觸控有效時，座標會以以下方式取出：

```
x = ((buf[1] & 0x0F) << 8) | buf[2]   // high nibble of byte 1 + full byte 2
y = ((buf[3] & 0x0F) << 8) | buf[4]   // high nibble of byte 3 + full byte 4
```

#### I2C 通訊時序

```mermaid
sequenceDiagram
    participant APP as touch_read()
    participant I2C as I2C 主機
    participant FT as FT6336U

    APP->>I2C: 從暫存器 0x02 開始的寫入＋讀取
    I2C->>FT: START＋裝置位址（W）＋0x02
    FT-->>I2C: ACK
    I2C->>FT: 重複 START＋裝置位址（R）
    FT-->>I2C: buf[0] touch_count
    FT-->>I2C: buf[1] xH＋event_flag
    FT-->>I2C: buf[2] xL
    FT-->>I2C: buf[3] yH＋touch_id
    FT-->>I2C: buf[4] yL
    I2C-->>APP: 5 位元組（50ms 逾時）
    APP->>APP: 若 touch_count 在 [1..5] 內則解碼 x、y
    APP-->>APP: 傳回 touch_point_t
```

---

### 4.4 蜂鳴器

**檔案：** `boards/pibot_pendant_v1_0/Factory/main/buzzer.c`

#### 概述

以 **GPIO 位元翻轉（bit-banging）** 驅動被動式壓電蜂鳴器。此實作未使用任何 PWM（LEDC）週邊，因此維持精簡，並可相容於任何可用的 GPIO。自訂 bootloader 的 hook 也採用相同技巧（[`pibot_pendant_v0_1_bootloader`](pibot_pendant_v1_0_bootloader.md)：`beep_short` / `beep_confirm`）。

#### 設定

| 常數 | 數值 | 說明 |
|---|---|---|
| `BEEP_FREQ_HZ` | `2700 Hz` | 小型壓電片可清楚聽見的中頻頻率 |
| `BEEP_DURATION_MS` | `40 ms` | 時間夠短，不會造成干擾 |
| 半週期 | `~185 µs` | `1 000 000 / (2 × 2700)` |
| 總週期數 | `108` | `2700 Hz × 0.040 s` |

#### 初始化

```c
void buzzer_init(void);
```

將 `BUZZER_PIN`（來自 `hw_config.h`）設定為推挽式 GPIO 輸出，並將其拉至低電位（靜音狀態）。

#### Beep

```c
void buzzer_beep_short(void);
```

透過翻轉 GPIO 引腳並在每次翻轉之間呼叫 `esp_rom_delay_us()`，產生 2700 Hz 的 40 ms 方波。這是一個**阻塞式的忙碌迴圈（busy-wait）**呼叫。

在出廠應用中這樣做是可以接受的，原因如下：
1. 該應用為單執行緒——在提供回饋期間，不會有並行的 LVGL 或關鍵的 FreeRTOS 任務在執行。
2. 按鍵／編碼器回饋上 40 ms 的延遲，操作者無法察覺。

#### 蜂鳴器訊號時序圖

```mermaid
sequenceDiagram
    participant Caller
    participant GPIO as BUZZER_PIN

    Caller->>GPIO: buzzer_beep_short()
    loop 108 個週期（共 40ms）
        GPIO->>GPIO: gpio_set_level HIGH
        Note over GPIO: esp_rom_delay_us(185µs)
        GPIO->>GPIO: gpio_set_level LOW
        Note over GPIO: esp_rom_delay_us(185µs)
    end
    GPIO-->>Caller: 傳回（引腳維持 LOW／靜音）
```

---

## 5. 資料型別

### `touch_point_t`

定義於 `touch.h`：

```c
typedef struct {
    bool    pressed;   // true if a touch is currently detected
    int16_t x;         // x-coordinate in screen pixels (-1 if not pressed)
    int16_t y;         // y-coordinate in screen pixels (-1 if not pressed)
} touch_point_t;
```

### `button_id_t`（列舉，定義於 `buttons.h`）

| 值 | 含義 |
|---|---|
| `BTN_NONE` | 未按下任何按鈕／逾時已過 |
| `BTN_1` | 第一個實體按鈕 |
| `BTN_2` | 第二個實體按鈕 |
| `BTN_3` | 第三個實體按鈕 |

---

## 6. 輸入事件流程

`main.c` 中的主迴圈（`app_main`）每次迭代都會輪詢輸入模組。
下圖說明這四個子系統如何匯入出廠應用程式的選單與動作分派：

```mermaid
flowchart TD
    START([app_main 迴圈迭代])

    START --> RD_ENC[encoder_read\n傳回點擊次數]
    START --> RD_TCH[touch_read\n傳回 touch_point_t]
    START --> BTN_CHK[button_is_pressed / button_wait_press]

    RD_ENC -->|clicks != 0| MENU_MOVE[menu_move\n捲動選項上／下移動]
    RD_TCH -->|pressed = true| HIT_TEST[touch_hint_hit_test\n將螢幕座標對應至按鈕區域]
    BTN_CHK -->|BTN_1/2/3| DISPATCH[dispatch_button\n將按鈕 ID 對應至動作]

    HIT_TEST -->|虛擬按鈕 ID| DISPATCH
    MENU_MOVE --> DRAW[draw_menu\n重新整理顯示畫面]
    DISPATCH --> EXECUTE[execute_selected_action\nSD 更新 / OTA 開機 / 等]

    EXECUTE --> BUZZ[buzzer_beep_short\n聲音確認]
    EXECUTE --> DRAW

    DRAW --> START
```

---

## 7. 硬體對應

所有引腳指派都集中在 `hw_config.h`。下表列出本模組所引用的邏輯名稱：

| 驅動程式 | `hw_config.h` 符號 | 週邊設備 |
|---|---|---|
| `buttons.c` | `BUTTON_1_PIN` | GPIO 輸入、內部上拉 |
| `buttons.c` | `BUTTON_2_PIN` | GPIO 輸入、內部上拉 |
| `buttons.c` | `BUTTON_3_PIN` | GPIO 輸入、內部上拉 |
| `encoder.c` | `ENCODER_A_PIN` | PCNT 緣觸發輸入 + GPIO 上拉 |
| `encoder.c` | `ENCODER_B_PIN` | PCNT 位準輸入 + GPIO 上拉 |
| `touch.c` | `TOUCH_SDA_PIN` | I2C SDA、內部上拉 |
| `touch.c` | `TOUCH_SCL_PIN` | I2C SCL、內部上拉 |
| `touch.c` | `TOUCH_I2C_PORT_IDX` | I2C 匯流排編號（0 或 1） |
| `touch.c` | `TOUCH_I2C_ADDR_HEX` | FT6336U 7 位元 I2C 位址 |
| `touch.c` | `TOUCH_I2C_FREQ_HZ` | I2C 時鐘速度 |
| `buzzer.c` | `BUZZER_PIN` | GPIO 推挽輸出 |

> 若要查詢權威的引腳數值與電路板原理圖，請參見
> [`docs/hardware/pibot-cnc-pendant-hardware-documentation.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/hardware/pibot-cnc-pendant-hardware-documentation.md)。

---

## 8. 設計決策

### 輪詢 vs. 中斷

所有輸入都是刻意採用輪詢方式。出廠程式執行一個簡單的協同式迴圈；不需要用到量產 BSP
（[`pibot_pendant_v1_0_bsp`](pibot_pendant_v1_0_bsp.md)）所使用的中斷驅動、事件佇列架構。輪詢可排除 ISR
的複雜性，並降低可能使復原環境不穩定的堆疊或優先權問題的風險。

### 不使用 LVGL、不使用高階驅動程式

量產 BSP 透過 `button_read_cb`、`encoder_read_cb`、`potentiometer_read_cb`、
`switch_read_cb` 與 `touch_read_cb` 回呼函式，將按鈕、編碼器與觸控接線到 LVGL 的 `indev`
系統。出廠程式完全繞過這些機制，直接驅動原始週邊設備，徹底移除對 LVGL 的相依性。

### 編碼器使用 PCNT — 而非純軟體

雖然本模組的主題是輪詢，但**編碼器仍使用 PCNT 週邊**，因為在 20–100 ms 的輪詢間隔下，以軟體方式進行正交計數會遺失快速旋轉。PCNT 在硬體中持續計數，應用程式只需要在需要時讀取計數值 —— 對輪詢架構而言這是兩者優點的结合。毛刺濾波器（1 µs）刻意與量產 BSP 的設定保持一致。

### 位元翻轉（Bit-Bang）蜂鳴器

使用 `esp_rom_delay_us` 的忙碌迴圈而非 LEDC/PWM，可避免佔用一個 PWM 計時器通道，並讓蜂鳴器在出廠階段完全不受任何計時器資源可用性影響。40 ms 的阻塞式持續時間是可以接受的，因為並不存在並行的 UI 任務。  
另請參見
[`pibot_pendant_v1_0_bootloader`](pibot_pendant_v1_0_bootloader.md) 中相同的手法（`hooks.c` 中的 `beep_short`
/ `beep_confirm` / `buzzer_tone`）。

### 觸控座標直接對應

此電路板上的 FT6336U 在實體方向上的配置，使得原始 I2C 座標可直接對應到螢幕像素座標，無需交換或反轉。`touch.c` 中已明確註明此事，以避免未來的維護者加入不必要的轉換。此電路板專用的量產 `touch_ft6336u_def.h` 基於相同理由使用相同的預設值。

### 最小去彈跳

`button_wait_press` 中 50 ms 的雙取樣去彈跳（按下確認 + 放開後穩定）已針對手把的機械式按鈕驗證通過。編碼器不需要軟體去彈跳，因為 PCNT 的 1 µs 毛刺濾波器已在硬體層級處理電氣雜訊。

---

## 9. 相關模組

| 模組 | 關係 |
|---|---|
| [`pibot_pendant_v1_0_factory_app_main`](pibot_pendant_v1_0_factory_app_main.md) | **消費者** —— 在 `app_main` 事件迴圈中呼叫全部四個驅動程式；透過 `dispatch_button`、`touch_hint_hit_test` 與 `encoder_read` 派送事件 |
| [`pibot_pendant_v1_0_factory_app_display`](pibot_pendant_v1_0_factory_app_display.md) | **同層模組** —— 在處理完輸入事件後更新顯示（`draw_menu`、`show_status`） |
| [`pibot_pendant_v1_0_factory_app_storage`](pibot_pendant_v1_0_factory_app_storage.md) | **同層模組** —— SD 卡的掛載／卸載動作由按鈕與觸控事件觸發 |
| [`pibot_pendant_v1_0_bootloader`](pibot_pendant_v1_0_bootloader.md) | **平行實作** —— bootloader 的 `hooks.c` 使用相同的位元翻轉蜂鳴器手法，並讀取相同的按鈕 GPIO，以決定是否在開機時抹除 OTA 資料 |
| [`pibot_pendant_v1_0_bsp`](pibot_pendant_v1_0_bsp.md) | **量產對應版本** —— 透過 `button_read_cb`、`encoder_read_cb`、`touch_read_cb`、`potentiometer_read_cb` 與 `switch_read_cb` 將相同的硬體週邊接線到 LVGL `indev` |
| [`physical_inputs`](physical_inputs.md) | **底層硬體抽象層** —— 量產 BSP 所使用的 `phy_encoder`、`phy_buttons`、`phy_switch` 與 `phy_potentiometer` 設定（出廠程式未使用） |
| [`buzzer`](buzzer.md) | **量產蜂鳴器堆疊** —— 主韌體所使用的 `hardware/common/drivers/buzzer/` + `esp3d_sound.h`（聲音模組）；出廠程式使用自己更簡單、独立的實作 |
