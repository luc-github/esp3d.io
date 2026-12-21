---
title: "esp32s3_hmi43v3_factory_app_input"
---

# esp32s3_hmi43v3_factory_app_input

## 簡介

`esp32s3_hmi43v3_factory_app_input` 模組為 **ESP32-S3 HMI 4.3" V3** 出廠應用程式提供完整的人機輸入層。它將四個獨立的硬體輸入驅動程式——實體按鍵、正交旋轉編碼器、電容式觸控螢幕，以及回饋蜂鳴器——整合成一個具凝聚性的輪詢式子系統，供出廠應用程式的主迴圈取用。

本模組是 [`esp32s3_hmi43v3_factory_app`](esp32s3_hmi43v3_factory_app.md) 的子模組，該模組是與主要手持控制器韌體一同燒錄的獨立診斷與佈建韌體。其架構與同級板卡（例如 [`esp32s3_8048s070c_factory_app_input`](esp32s3_8048s070c_factory_app_input.md)、[`pibot_pendant_v1_0_factory_app_input`](pibot_pendant_v1_0_factory_app_input.md)）中的 `_factory_app_input` 模組完全相同——每塊板卡都保有各自的副本，並連接至該板卡專屬的 `hw_config.h` 常數。

---

## 模組在出廠應用程式中的位置

```mermaid
graph TD
    FA["esp32s3_hmi43v3_factory_app"]
    MAIN["esp32s3_hmi43v3_factory_app_main\n(main.c － 選單、OTA、SD、快照)"]
    DISP["esp32s3_hmi43v3_factory_app_display\n(gfx.c, rm68120.c)"]
    INPUT["esp32s3_hmi43v3_factory_app_input\n▶ buttons.c  encoder.c  touch.c  buzzer.c ◀"]
    STORE["esp32s3_hmi43v3_factory_app_storage\n(sdcard.c)"]
    TOOLS["esp32s3_hmi43v3_factory_app_tools\n(flash_all.py, generate_font.py …)"]

    FA --> MAIN
    FA --> DISP
    FA --> INPUT
    FA --> STORE
    FA --> TOOLS

    MAIN -->|"讀取按鈕 / 編碼器 / 觸控\n觸發 buzzer_beep_short()"| INPUT

    style INPUT fill:#d0e8ff,stroke:#3070b0,stroke-width:2px
```

輸入模組**對其他 factory-app 子模組沒有任何內部相依性**。它由 [`esp32s3_hmi43v3_factory_app_main`](esp32s3_hmi43v3_factory_app_main.md) 子模組中的 `main.c` 單向取用。

---

## 來源檔案

| 檔案 | 角色 |
|---|---|
| `boards/esp32s3_hmi43v3/Factory/main/buttons.c` | 實體按鈕驅動程式（最多 3 個按鈕、GPIO、去抖動） |
| `boards/esp32s3_hmi43v3/Factory/main/encoder.c` | 正交旋轉編碼器驅動程式（ESP-IDF PCNT） |
| `boards/esp32s3_hmi43v3/Factory/main/touch.c` | 電容式觸控驅動程式（FT5x06、I2C、座標縮放） |
| `boards/esp32s3_hmi43v3/Factory/main/touch.h` | 公開 API 與 `touch_point_t` 型別 |
| `boards/esp32s3_hmi43v3/Factory/main/buzzer.c` | 軟體模擬方波蜂鳴器（僅提供觸覺回饋） |

---

## 架構

### 元件架構

```mermaid
graph TB
    subgraph INPUT_MODULE["esp32s3_hmi43v3_factory_app_input"]
        BUTTONS["buttons.c\nGPIO 輪詢 + 去抖動\nBTN_1 / BTN_2 / BTN_3"]
        ENCODER["encoder.c\nPCNT 正交解碼器\n自上次讀取以來的點擊數"]
        TOUCH["touch.c / touch.h\n透過 I2C 的 FT5x06\n螢幕像素座標"]
        BUZZER["buzzer.c\n位元翻轉方波\n2700 Hz / 40 ms 嗶聲"]
    end

    subgraph ESPIDF["ESP-IDF 驅動程式"]
        GPIO["driver/gpio"]
        PCNT["driver/pulse_cnt"]
        I2C["bus_i2c 共用元件"]
    end

    subgraph SHARED_HW["共用硬體驅動程式"]
        FT5["touch_ft5x06\nhardware/common/drivers"]
    end

    subgraph CONFIG["開發板設定"]
        HWCFG["hw_config.h\nBUTTON_n_PIN、ENCODER_A/B_PIN\nBUZZER_PIN、TOUCH_* 等常數"]
    end

    BUTTONS -->|"gpio_config / gpio_get_level"| GPIO
    ENCODER -->|"pcnt_new_unit / pcnt_unit_get_count"| PCNT
    BUZZER  -->|"gpio_set_level / esp_rom_delay_us"| GPIO
    TOUCH   -->|"bus_i2c_init"| I2C
    TOUCH   -->|"touch_ft5x06_configure / read"| FT5

    HWCFG --> BUTTONS
    HWCFG --> ENCODER
    HWCFG --> TOUCH
    HWCFG --> BUZZER
```

### 硬體與驅動程式對應

```mermaid
graph LR
    HW1["實體按鈕 1 至 3\n（低電位有效 GPIO）"]
    HW2["旋轉編碼器\n（正交 A+B）"]
    HW3["FT5x06 觸控 IC\n（I2C）"]
    HW4["壓電蜂鳴器\n（GPIO）"]

    DRV1["buttons.c"]
    DRV2["encoder.c"]
    DRV3["touch.c"]
    DRV4["buzzer.c"]

    HW1 -->|"BUTTON_n_PIN"| DRV1
    HW2 -->|"ENCODER_A/B_PIN"| DRV2
    HW3 -->|"TOUCH_I2C_* / TOUCH_RST_PIN"| DRV3
    HW4 -->|"BUZZER_PIN"| DRV4

    DRV1 --> MAIN["main.c\n（出廠應用程式迴圈）"]
    DRV2 --> MAIN
    DRV3 --> MAIN
    DRV4 --> MAIN
```

---

## 元件詳細資訊

### buttons.c — 實體按鍵驅動程式

提供最多三個實體按鍵（BTN_1、BTN_2、BTN_3）的去抖動輪詢。所有按鍵皆設定為**低電位有效（active-LOW）**的 GPIO 輸入，並啟用內部上拉電阻。

#### 主要設計決策

| 決策 | 細節 |
|---|---|
| **採用輪詢，而非中斷驅動** | 可簡化出廠應用程式：不需要佇列，也不需要中斷服務程式 |
| **透過 `pin_bit()` 進行 `GPIO_NUM_NC` 防護** | 沒有某個按鍵的開發板會將其引腳定義為 `GPIO_NUM_NC`；計算出的位元遮罩會變成零，並完全跳過 `gpio_config()` |
| **50 ms 去抖動** | 再次檢查 50 ms 後才確認按下；放開時也會等待 50 ms 才返回 |
| **`button_wait_press()` 會阻塞** | 這是刻意設計——出廠選單是依序執行，而非並行 |

#### 函式

| 函式 | 簽名 | 說明 |
|---|---|---|
| `buttons_init` | `void buttons_init(void)` | 將所有有效按鍵引腳的 GPIO 設定為具上拉電阻的輸入。若所有引腳皆為 `GPIO_NUM_NC`，則不執行任何動作。 |
| `button_is_pressed` | `bool button_is_pressed(button_id_t btn)` | 若該按鍵的 GPIO 讀為 LOW 則回傳 `true`。會防範無效的 `btn` ID 與 `GPIO_NUM_NC` 引腳。 |
| `button_wait_press` | `button_id_t button_wait_press(uint32_t timeout_ms)` | 阻塞直到有按鍵被按下並放開，或逾時時間結束。傳入 `0` 表示無限等待。逾時時回傳 `BTN_NONE`。 |
| `pin_bit` *(static)* | `uint64_t pin_bit(gpio_num_t pin)` | 對有效的 GPIO 編號回傳 `(1ULL << pin)`，對 `GPIO_NUM_NC` 則回傳 `0ULL`，以避免編譯時出現負向位移警告。 |

#### 按鍵等待按下流程

```mermaid
flowchart TD
    A([呼叫 button_wait_press]) --> B{timeout_ms == 0\n或 elapsed < timeout？}
    B -- 否 --> Z([return BTN_NONE])
    B -- 是 --> C{有按鈕為 LOW 嗎？}
    C -- 否 --> D[等待 20 ms\nelapsed += 20]
    D --> B
    C -- 是 --> E[等待 50 ms 去抖動]
    E --> F{仍為 LOW 嗎？}
    F -- 否 --> D
    F -- 是 --> G[等待按鈕放開\n每 20 ms 輪詢一次]
    G --> H[等待 50 ms 放開去彈跳]
    H --> I([return button_id_t])
```

---

### encoder.c — 旋轉編碼器驅動程式

使用 ESP32-S3 的 PCNT（脈衝計數器）週邊實作**硬體正交解碼器**。計數器會累積原始緣計數；`encoder_read()` 將其轉換為**有符號的定位段（detent）click 數**並清除計數器。

#### 主要設計決策

| 決策 | 細節 |
|---|---|
| **使用 PCNT，而非 GPIO 中斷** | 以硬體計算正交緣；旋轉期間的 CPU 負載為零 |
| **每個定位段 4 個脈衝** | 100 定位段編碼器的典型值；若步進手感不對，請調整 `PULSES_PER_DETENT` |
| **±1000 計數上限** | 防止計數器在兩次輪詢間隔之間回繞 |
| **1000 ns 突波過濾** | 與主韌體的 BSP 設定相符；可抑制接觸彈跳 |
| **內部上拉電阻** | 此電路板上不需要外部上拉電阻 |
| **輪詢式，無回呼** | 由主迴圈呼叫 `encoder_read()`；不足一個定位段的剩餘脈衝會被捨棄 |
| **`GPIO_NUM_NC` 防護** | 若任一編碼器引腳無效，`s_initialized` 會保持 `false`，且 `encoder_read()` 一律回傳 0 |

#### 函式

| 函式 | 簽名 | 說明 |
|---|---|---|
| `encoder_init` | `esp_err_t encoder_init(void)` | 建立含有兩個正交通道（A 緣觸發於 B、B 緣觸發於 A）的 PCNT 單位。若編碼器引腳為 `GPIO_NUM_NC`，則不設定 PCNT 並直接回傳 `ESP_OK`。 |
| `encoder_read` | `int encoder_read(void)` | 回傳自上次呼叫以來的有符號 click 數（正數＝順時針，負數＝逆時針）。每次讀到非零值時即清除計數器。若尚未初始化則回傳 0。 |

#### PCNT 正交解碼對照表

```mermaid
graph LR
    subgraph "通道 A (邊緣=A, 位準=B)"
        A_UP["A 的上升邊緣"] -->|"B=LOW: 增加\nB=HIGH: 減少"| CA["PCNT 計數"]
        A_DN["A 的下降邊緣"] -->|"B=LOW: 減少\nB=HIGH: 增加"| CA
    end
    subgraph "通道 B (邊緣=B, 位準=A)"
        B_UP["B 的上升邊緣"] -->|"A=LOW: 增加\nA=HIGH: 減少"| CB["PCNT 計數"]
        B_DN["B 的下降邊緣"] -->|"A=LOW: 減少\nA=HIGH: 增加"| CB
    end
    CA & CB --> TOT["累計計數\n（讀取後清除）"]
    TOT -->|"除以 PULSES_PER_DETENT（4）"| CLICKS["帶符號的 click 數"]
```

---

### touch.c /touch.h — 電容式觸控驅動程式

在共用的 [`touch_ft5x06`](touch_drivers.md) 硬體驅動程式元件之上的一層薄封裝。它負責 I2C 匯流排的初始化（具冪等性——即使 `main.c` 已為 TCA9554 I/O 擴充器啟動了匯流排，也依然安全）、以開發板專屬的幾何參數設定 FT5x06 觸控控制器，並將原始觸控座標重新換算為螢幕像素空間。

#### 關鍵設計決策

| 決策 | 細節 |
|---|---|
| **固定的 `x_max` / `y_max`** | FT5x06 的自動偵測在此開發板上會傳回錯誤值；因此改用 `hw_config.h` 中的 `TOUCH_X_MAX` / `TOUCH_Y_MAX` |
| **座標重新換算** | `raw_x * SCREEN_WIDTH / x_max` — 與其他所有開發板的觸控封裝使用相同公式 |
| **冪等的 `bus_i2c_init`** | 若 I2C 連接埠已安裝，則傳回 `ESP_OK`；不會因重複初始化而當機 |
| **僅採用輪詢** | 不處理中斷接腳；`touch_read()` 由主迴圈呼叫 |
| **`[[maybe_unused]]` TAG** | 在 `FACTORY_LOGD` 編譯後不留任何程式碼的 release 版本中，記錄標籤會被抑制 |

#### 資料型別

```c
typedef struct {
    bool    pressed;   // true if the screen is currently being touched
    int16_t x;         // screen X coordinate in pixels, -1 if not pressed
    int16_t y;         // screen Y coordinate in pixels, -1 if not pressed
} touch_point_t;
```

#### 功能

| 功能 | 簽名 | 說明 |
|---|---|---|
| `touch_init` | `void touch_init(void)` | 初始化 I2C 匯流排（具冪等性），並使用開發板專用的幾何參數設定 FT5x06。成功時會設定內部的 `s_initialized` 旗標。 |
| `touch_read` | `touch_point_t touch_read(void)` | 輪詢 FT5x06，並傳回換算為螢幕像素的座標。未觸碰或未初始化時，傳回 `{false, -1, -1}`。 |

#### 觸控座標處理流程

```mermaid
flowchart LR
    HW["FT5x06 IC\n原始 X 與 Y\n（0 至 TOUCH_X/Y_MAX）"] -->|"I2C 輪詢"| DRV["touch_ft5x06_read()"]
    DRV -->|"data.x / data.y"| SCALE["重新縮放\nx = raw_x x SCREEN_WIDTH / x_max\ny = raw_y x SCREEN_HEIGHT / y_max"]
    SCALE --> PT["touch_point_t\n{ pressed, x, y }"]
    PT --> MAIN["main.c\ntouch_hint_hit_test()"]
```

---

### buzzer.c — 提示蜂鳴器驅動程式

一個極簡的**位元翻轉（bit-bang）方波**產生器，用於發出短暫的觸覺回饋嗶聲。未使用任何 PWM 硬體或 LEDC 計時器——GPIO 是在緊密迴圈中以 `esp_rom_delay_us()` 進行翻轉。

#### 主要設計決策

| 決策 | 細節 |
|---|---|
| **採用位元翻轉，而非 LEDC** | 出廠應用程式對效能不敏感；可避免與主韌體發生 LEDC 計時器衝突 |
| **2700 Hz / 40 ms** | 聲音可聽、短暫且容易辨識——與 `hooks.c` 中 bootload 程式的 `beep_short()` 使用相同的頻率與持續時間 |
| **`GPIO_NUM_NC` 保護** | 沒有蜂鳴器的開發板會將 `BUZZER_PIN` 定義為 `GPIO_NUM_NC`；初始化與嗶聲函數都會立即返回 |
| **`pin_bit()` 輔助函式** | 與 `buttons.c` 相同的模式——可避免無效引腳值在編譯時產生負向位移警告 |

#### 函式

| 函式 | 簽名 | 說明 |
|---|---|---|
| `buzzer_init` | `void buzzer_init(void)` | 將 `BUZZER_PIN` 設定為 GPIO 輸出，初始狀態為 LOW。若引腳為 `GPIO_NUM_NC` 則不做任何事。 |
| `buzzer_beep_short` | `void buzzer_beep_short(void)` | 發出 2700 Hz 方波持續 40 ms（108 個週期）。會阻塞呼叫端約 40 ms。若引腳為 `GPIO_NUM_NC` 則不做任何事。 |
| `pin_bit` *(static)* | `uint64_t pin_bit(gpio_num_t pin)` | 安全的 GPIO 位元遮罩輔助函式——與 `buttons.c` 中的完全相同。 |

#### 嗶聲時序拆解

```
BEEP_FREQ_HZ    = 2700
BEEP_DURATION   = 40 ms
cycles          = 2700 x 40 / 1000  = 108 square-wave cycles
half_period_us  = 1 000 000 / (2 x 2700)  = 185 us (approx)

Per cycle:   GPIO HIGH  ->  delay 185 us  ->  GPIO LOW  ->  delay 185 us
Total time:  108 x 370 us  =  40 ms  (blocks the calling task)
```

---

## 相依性圖

```mermaid
graph TD
    subgraph input ["esp32s3_hmi43v3_factory_app_input"]
        B[buttons.c]
        E[encoder.c]
        T[touch.c]
        BZ[buzzer.c]
    end

    subgraph board ["開發板專屬"]
        HW["hw_config.h\n引腳分配與顯示幾何"]
        FLH["factory_log.h\nFACTORY_LOGD 巨集"]
    end

    subgraph idf ["ESP-IDF"]
        GPIO["driver/gpio.h"]
        PCNT["driver/pulse_cnt.h"]
        ROM["esp_rom_sys.h\nesp_rom_delay_us"]
        RTOS["freertos/task.h\nvTaskDelay"]
    end

    subgraph shared ["共用元件"]
        FT5["touch_ft5x06\nhardware/common/drivers/touch_ft5x06"]
        I2C["bus_i2c\nhardware/common/drivers/bus_i2c"]
    end

    B -->|"gpio_config / gpio_get_level"| GPIO
    B -->|"vTaskDelay（去彈跳）"| RTOS
    B -->|"BUTTON_n_PIN"| HW

    E -->|"pcnt_new_unit / pcnt_unit_get_count"| PCNT
    E -->|"ENCODER_A/B_PIN"| HW
    E -->|"FACTORY_LOGD"| FLH

    T -->|"bus_i2c_init"| I2C
    T -->|"touch_ft5x06_configure / read"| FT5
    T -->|"TOUCH_* 常數"| HW
    T -->|"FACTORY_LOGD"| FLH

    BZ -->|"gpio_config / gpio_set_level"| GPIO
    BZ -->|"esp_rom_delay_us"| ROM
    BZ -->|"BUZZER_PIN"| HW
```

---

## 初始化時序

四個驅動程式都會在選單迴圈開始之前,於 [`esp32s3_hmi43v3_factory_app_main`](esp32s3_hmi43v3_factory_app_main.md) 的 `app_main()` 中初始化一次:

```mermaid
sequenceDiagram
    participant MAIN as main.c (app_main)
    participant BZ as buzzer.c
    participant B as buttons.c
    participant E as encoder.c
    participant T as touch.c
    participant ESP as ESP-IDF / 硬體

    MAIN->>BZ: buzzer_init()
    BZ->>ESP: gpio_config(BUZZER_PIN, OUTPUT)

    MAIN->>B: buttons_init()
    B->>B: pin_bit() x3 -> pin_mask
    alt pin_mask != 0
        B->>ESP: gpio_config(pin_mask, INPUT, PULLUP)
    end

    MAIN->>E: encoder_init()
    alt ENCODER_A/B_PIN 有效
        E->>ESP: pcnt_new_unit() + 通道 A+B
        E->>ESP: pcnt_unit_enable / clear / start
    end

    MAIN->>T: touch_init()
    T->>ESP: bus_i2c_init(TOUCH_I2C_PORT_IDX, ...)
    T->>ESP: touch_ft5x06_configure(&config)

    MAIN->>BZ: buzzer_beep_short()
    Note over MAIN,BZ: 啟動確認嗶聲
```

---

## 執行期輪詢迴圈

在 factory app 的選單迴圈中，`main.c` 會輪詢所有輸入驅動程式並派送對應的動作：

```mermaid
sequenceDiagram
    participant MAIN as main.c（選單迴圈）
    participant B as buttons.c
    participant E as encoder.c
    participant T as touch.c
    participant BZ as buzzer.c

    loop 每約 20 ms（由 button_wait_press 的輪詢間隔驅動）
        MAIN->>B: button_wait_press(timeout_ms)
        alt 按鈕已按下並完成去抖動
            B-->>MAIN: button_id_t（BTN_1/2/3）
            MAIN->>BZ: buzzer_beep_short()
            MAIN->>MAIN: dispatch_button(btn)
        else 逾時
            B-->>MAIN: BTN_NONE
        end

        MAIN->>E: encoder_read()
        E-->>MAIN: int clicks（正值為順時針 CW／負值為逆時針 CCW／0）
        alt clicks != 0
            MAIN->>MAIN: menu_move(clicks)
        end

        MAIN->>T: touch_read()
        T-->>MAIN: touch_point_t
        alt 已按下
            MAIN->>MAIN: touch_hint_hit_test(pt)
            MAIN->>BZ: buzzer_beep_short()
        end
    end
```

---

## `GPIO_NUM_NC` 防護模式

四個驅動程式共用一套**防禦性初始化模式**，使模組在缺少某些週邊的開發板上也能安全運作。這是整個 factory app 程式碼庫中跨開發板的共同慣例：

```mermaid
flowchart LR
    subgraph "建置時期（hw_config.h）"
        HW["接腳定義為 GPIO_NUM_NC\n當週邊不存在時"]
    end
    subgraph 執行期 - 驅動程式初始化
        CHECK{"GPIO_IS_VALID_GPIO?\nor pin_mask == 0?"}
        SKIP["立即返回\n不呼叫 ESP-IDF"]
        INIT["正常設定 GPIO / PCNT / I2C"]
    end
    HW --> CHECK
    CHECK -- 無效 --> SKIP
    CHECK -- 有效 --> INIT
```

這確保了相同的出廠韌體二進位檔可以透過僅修改 `hw_config.h` 來為任何開發板變體編譯，而無需在驅動程式程式碼中散佈 `#ifdef` 防護宣告。

---

## 設定常數（hw_config.h）

`hw_config.h` 中的下列常數控制了此模組的所有執行期行為。它們**並非定義在輸入模組本身**：

| 常數 | 使用方 | 用途 |
|---|---|---|
| `BUTTON_1_PIN`、`BUTTON_2_PIN`、`BUTTON_3_PIN` | buttons.c | 實體按鍵的 GPIO 編號 |
| `ENCODER_A_PIN`、`ENCODER_B_PIN` | encoder.c | 正交編碼器通道的 GPIO 編號 |
| `BUZZER_PIN` | buzzer.c | 蜂鳴器輸出的 GPIO 編號 |
| `TOUCH_I2C_ADDR_LIST` | touch.c | FT5x06 的 I2C 裝置位址 |
| `TOUCH_I2C_PORT_IDX` | touch.c | ESP-IDF 的 I2C 埠編號 |
| `TOUCH_I2C_SDA_PIN`、`TOUCH_I2C_SCL_PIN` | touch.c | I2C 匯流排的 GPIO 引腳 |
| `TOUCH_I2C_FREQ_HZ` | touch.c | I2C 時脈頻率 |
| `TOUCH_RST_PIN`、`TOUCH_IRQ_PIN` | touch.c | FT5x06 的重置與中斷引腳 |
| `TOUCH_SWAP_XY_FLAG`、`TOUCH_MIRROR_X_FLAG`、`TOUCH_MIRROR_Y_FLAG` | touch.c | 方向修正旗標 |
| `TOUCH_X_MAX`、`TOUCH_Y_MAX` | touch.c | 固定的觸控解析度（覆寫 FT5x06 的自動偵測） |
| `SCREEN_WIDTH`、`SCREEN_HEIGHT` | touch.c | 用於座標重新縮放的顯示器解析度 |

---

## 與其他開發板輸入模組的關係

BSP 中每個帶有出廠應用的開發板都有其專屬的 `_factory_app_input` 模組。它們共用相同的 API 介面（`buttons_init`、`button_is_pressed`、`button_wait_press`、`encoder_init`、`encoder_read`、`touch_init`、`touch_read`、`buzzer_init`、`buzzer_beep_short`），差異僅在於所選用的觸控 IC 與 `hw_config.h` 中的引腳指派。

| 開發板輸入模組 | 觸控 IC | 顯示器介面 | 備註 |
|---|---|---|---|
| [`pibot_pendant_v1_0_factory_app_input`](pibot_pendant_v1_0_factory_app_input.md) | 電阻式（客製） | SPI（ILI9341） | 不同的觸控封裝層 |
| [`esp32s3_8048s070c_factory_app_input`](esp32s3_8048s070c_factory_app_input.md) | GT911（I2C） | RGB 並行 | 7 吋面板 |
| [`esp32s3_bzm_tft35_gt911_factory_app_input`](esp32s3_bzm_tft35_gt911_factory_app_input.md) | GT911（I2C） | SPI（ST7796） | 3.5 吋面板 |
| **esp32s3_hmi43v3_factory_app_input** *（此模組）* | **FT5x06（I2C）** | **I80（RM68120）** | **固定的 x/y 最大值；共用 I2C 匯流排** |

關於共用硬體驅動程式的詳細資訊，請參閱硬體週邊驅動程式文件中的 [`touch_drivers`](touch_drivers.md)、[`physical_input`](physical_input.md) 與 [`buzzer`](buzzer.md)。
