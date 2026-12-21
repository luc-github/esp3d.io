---
title: "觸控控制器"
---

# 觸控控制器

`touch_controllers` 模組為所有支援的開發板 SKU 所使用的觸控螢幕控制器，提供一套統一的低階硬體驅動程式。每個驅動程式都是自成一體、靜態配置的，並對外提供一致的 C 語言 API，因此開發板層的 BSP 無論底下使用的是哪種晶片，都能以相同的方式呼叫它。

支援四種控制器：

| 驅動程式 | 技術 | 匯流排 | 開發板 |
|---|---|---|---|
| **FT5x06** | 電容式（I²C） | I²C | `esp32s3_hmi43v3`、`esp32s3_zx3d50ce02s_usrc_4832` |
| **FT6336U** | 電容式（I²C） | I²C | `pibot_pendant_v1_0` |
| **GT911** | 電容式（I²C） | I²C | `esp32_3248s035c`、`esp32s3_4827s043c`、`esp32s3_8048s043c`、`esp32s3_8048s050c`、`esp32s3_8048s070c`、`esp32s3_bzm_tft35_gt911`、`esp32s3_8048_touch_lcd_7` |
| **XPT2046** | 電阻式（SPI） | SPI（硬體或軟體） | `esp32_2432s028r`、`esp32_3248s035r` |

---

## 架構

```mermaid
graph TD
    subgraph BSP["Board Support Package（各開發板）"]
        BSP_INIT["init_touch_controller()"]
        BSP_CB["touch_read_cb() - LVGL indev 回呼"]
    end

    subgraph BUS["匯流排驅動程式"]
        I2C["bus_i2c\n（共用 I²C）"]
        SWSPI["bus_sw_spi\n（軟體模擬 SPI）"]
        HWSPI["ESP-IDF SPI\n（硬體 SPI）"]
    end

    subgraph DRIVERS["觸控控制器驅動程式（此模組）"]
        FT5["touch_ft5x06\n電容式 I²C"]
        FT6["touch_ft6336u\n電容式 I²C"]
        GT9["touch_gt911\n電容式 I²C"]
        XPT["touch_xpt2046\n電阻式 SPI"]
    end

    subgraph LVGL["LVGL（核心 1）"]
        INDEV["lv_indev_t\n（指標裝置）"]
    end

    ACT["activity_manager\n（喚醒／螢幕逾時）"]

    BSP_INIT -->|"bus 初始化後再執行 configure()"| I2C
    BSP_INIT -->|"bus 初始化後再執行 configure()"| SWSPI
    BSP_INIT -->|"bus 初始化後再執行 configure()"| HWSPI
    I2C --> FT5
    I2C --> FT6
    I2C --> GT9
    SWSPI --> XPT
    HWSPI -->|"read_reg12_fn 回呼"| XPT

    BSP_CB -->|"呼叫 *_read()"| FT5
    BSP_CB -->|"呼叫 *_read()"| FT6
    BSP_CB -->|"呼叫 *_read()"| GT9
    BSP_CB -->|"呼叫 *_read()"| XPT
    BSP_CB -->|"對應至 lv_indev_data_t"| INDEV
    BSP_CB --> ACT
```

驅動程式位於原始匯流排層與 LVGL 之間。BSP 負責管理匯流排（I²C 或 SPI）與 LVGL 輸入裝置註冊；驅動程式則負責晶片層級通訊協定、GPIO 中斷接線以及座標轉換。

---

## 原始碼結構

```
hardware/common/drivers/
├── touch_ft5x06/
│   ├── touch_ft5x06.c          # Driver implementation
│   ├── touch_ft5x06.h          # Public header
│   └── touch_ft5x06_config.h   # touch_ft5x06_config_t / touch_ft5x06_data_t
├── touch_ft6336u/
│   ├── touch_ft6336u.c
│   ├── touch_ft6336u.h
│   └── touch_ft6336u_config.h
├── touch_gt911/
│   ├── touch_gt911.c
│   ├── touch_gt911.h
│   └── touch_gt911_config.h
└── touch_xpt2046/
    ├── touch_xpt2046.c
    ├── touch_xpt2046.h
    └── touch_xpt2046_config.h

boards/<board>/components/bsp/
├── board_init.c                # init_touch_controller(), touch_read_cb()
└── touch_xpt2046_def.h         # Board-specific SPI read callback (XPT2046 boards only)
```

---

## 統一 API

四個驅動程式都實作了相同概念上的 API。型別名稱雖带有驅動程式前綴，但結構完全相同。

### 設定

```c
// Configure and initialize the controller.
// Must be called once after the underlying bus is up.
// Returns ESP_OK on success, ESP_ERR_* otherwise.
esp_err_t touch_ft5x06_configure (const touch_ft5x06_config_t  *config);
esp_err_t touch_ft6336u_configure(const touch_ft6336u_config_t *config);
esp_err_t touch_gt911_configure  (const touch_gt911_config_t   *config);
esp_err_t touch_xpt2046_configure(const touch_xpt2046_config_t *config);
```

### 讀取（每個 LVGL tick 都會由 `touch_read_cb` 呼叫）

```c
touch_ft5x06_data_t  touch_ft5x06_read (void);
touch_ft6336u_data_t touch_ft6336u_read(void);
touch_gt911_data_t   touch_gt911_read  (void);
touch_xpt2046_data_t touch_xpt2046_read(void);
```

全部傳回相同的邏輯結構：

```c
typedef struct {
    bool    is_pressed; // true when a touch is detected
    int16_t x;          // X coordinate (after transforms), -1 when not pressed
    int16_t y;          // Y coordinate (after transforms), -1 when not pressed
} touch_<driver>_data_t;
```

### 解除初始化

```c
void touch_ft5x06_deinit (void);
void touch_ft6336u_deinit(void);
void touch_gt911_deinit  (void);
void touch_xpt2046_deinit(void);
```

移除 GPIO ISR 處理常式（如適用），並清除已初始化的狀態。匯流排本身不會被拆除——那仍然是 BSP 的責任。

### 存取子

```c
uint16_t touch_<driver>_get_x_max(void);
uint16_t touch_<driver>_get_y_max(void);
```

傳回任何 `swap_xy` 轉換**之後**的實際觸控解析度上限。BSP 將觸控座標縮放為顯示器像素座標時會使用此值。

---

## 設定結構

### 共用欄位（所有 I²C 驅動程式）

| 欄位 | 類型 | 說明 |
|---|---|---|
| `i2c_port` | `i2c_port_t` | ESP-IDF I²C 埠編號 |
| `i2c_clk_speed` | `int` | I²C 時鐘頻率（Hz） |
| `rst_pin` | `int8_t` | 硬體重設用的 GPIO，未接線則為 `-1` |
| `int_pin` | `int8_t` | 中斷用的 GPIO，未接線則為 `-1` |
| `swap_xy` | `bool` | 傳回資料前交換 X ↔ Y |
| `invert_x` | `bool` | 反轉 X 軸（`x_max − x`） |
| `invert_y` | `bool` | 反轉 Y 軸（`y_max − y`） |
| `x_max` | `uint16_t` | 觸控解析度寬度；`0` = 從裝置讀取 |
| `y_max` | `uint16_t` | 觸控解析度高度；`0` = 從裝置讀取 |

### 驅動程式專屬欄位

#### `touch_ft5x06_config_t` 與 `touch_gt911_config_t`

```c
uint8_t i2c_addr[3];  // Candidate I²C addresses, 0-terminated
```

兩款控制器都可以在出廠時以跳線設定為不同的 I²C 位址。驅動程式會依序探測每個候選位址，並使用第一個有回應的位址。

#### `touch_ft6336u_config_t`

```c
uint8_t i2c_addr;     // Single fixed I²C address
```

#### `touch_xpt2046_config_t`

XPT2046 是電阻式且採用 SPI 介面，因此其設定方式差異很大：

```c
typedef struct {
    int8_t irq_pin;                              // IRQ pin, -1 if not wired
    touch_xpt2046_read_reg12_fn_t read_reg12_fn; // Board SPI read callback
    uint16_t touch_threshold;                    // Pressure threshold (Z1+4095-Z2)
    bool swap_xy;
    bool invert_x;
    bool invert_y;
    uint16_t x_max;
    uint16_t y_max;
} touch_xpt2046_config_t;
```

`read_reg12_fn` 回呼函式將驅動程式與 SPI 匯流排的所有權解耦：在多數電路板上，XPT2046 與顯示器共用同一條 SPI 匯流排，因此傳輸必須由電路板層級的程式碼發出。此回呼函式會執行一次 16 位元 SPI 傳輸，並傳回 12 位元 ADC 結果。

---

## 各驅動程式詳細說明

### FT5x06（電容式、I²C、8 位元暫存器位址）

```mermaid
sequenceDiagram
    participant BSP
    participant FT5x06
    participant GPIO
    participant I2C_Bus

    BSP->>FT5x06: touch_ft5x06_configure(&cfg)
    FT5x06->>GPIO: INT 引腳 → OUTPUT,驅動 LOW
    FT5x06->>GPIO: RST 引腳脈衝循環(10 ms)
    FT5x06->>GPIO: INT 引腳 → INPUT,下降緣 ISR
    FT5x06->>I2C_Bus: 探測候選位址(寫入校正暫存器、讀取 ID)
    FT5x06->>I2C_Bus: 在 TEST_STATE 模式下讀取 x/y 最大值(若未存在於設定中)
    FT5x06-->>BSP: ESP_OK

    loop LVGL 滴答計時(Core 1)
        BSP->>FT5x06: touch_ft5x06_read()
        alt _touch_active == false(INT 引腳已接線)
            FT5x06-->>BSP: {is_pressed=false}
        else
            FT5x06->>I2C_Bus: 讀取 TOUCH_POINTS 暫存器(0x02)
            FT5x06->>I2C_Bus: 讀取 TOUCH1_XH..YL(0x03 處的 4 個位元組)
            FT5x06->>FT5x06: 套用 swap_xy / invert_x / invert_y
            FT5x06-->>BSP: {is_pressed, x, y}
        end
    end
```

**中斷策略：** ISR 會將 `_touch_active = true`（IRAM 安全、volatile）。當旗標為未設定且已接上 INT 引腳時，`read()` 會跳過 I²C 傳輸。該旗標在每個讀取週期開始時被清除。

**位址探查：** 最多會依序嘗試三個候选位址。驅動程式在探查期間會寫入 FT5x06 廠商暫存器暫存值；第一個對所有寫入動作都回應 ACK 的位址即被採用。

**範圍自動偵測：** 若設定中的 `x_max` 或 `y_max` 為 `0`，驅動程式會將晶片切換至 `TEST_STATE`（暫存器 `0x00 = 0x40`），從暫存器 `0x0C–0x0F` 讀取硬體範圍，然後回到 `OP_STATE`。

---

### FT6336U（電容式、I²C、8 位元暫存器位址）

```mermaid
sequenceDiagram
    participant BSP
    participant FT6336U
    participant GPIO
    participant I2C_Bus

    BSP->>FT6336U: touch_ft6336u_configure(&cfg)
    FT6336U->>GPIO: RST 引腳脈衝週期（20 ms 低電位、300 ms 穩定）
    FT6336U->>I2C_Bus: Ping（讀取 CHIP_ID 暫存器）
    FT6336U->>I2C_Bus: 寫入 DEVICE_MODE、THRESHHOLD、TOUCHRATE_ACTIVE
    FT6336U->>GPIO: INT 引腳 → INPUT、下降緣 ISR（若有接線）
    FT6336U->>I2C_Bus: 寫入 INTERRUPT_MODE（中斷觸發 vs. 輪詢）
    FT6336U->>I2C_Bus: 讀取 VENDOR_ID、CHIP_ID（僅記錄）
    FT6336U-->>BSP: ESP_OK

    loop LVGL tick（核心 1）
        BSP->>FT6336U: touch_ft6336u_read()
        alt 無中斷且先前未被觸控
            FT6336U-->>BSP: {is_pressed=false}
        else
            FT6336U->>I2C_Bus: 連續讀取 5 個暫存器：TOUCH_POINTS、XH、XL、YH、YL（0x02-0x06）
            FT6336U->>FT6336U: 套用 swap_xy / invert_x / invert_y
            FT6336U->>FT6336U: 更新 _was_pressed 狀態
            FT6336U-->>BSP: {is_pressed, x, y}
        end
    end
```

**混合中斷與輪詢策略：**FT6336U 無法可靠地觸發放開中斷。`_was_pressed` 旗標可確保每個週期都重新讀取暫存器，直到確認 `touch_points == 0` 為止，藉此提供可靠的放開狀態轉換。當沒有連接 INT 引腳時，晶片會設定為輪詢模式（`INTERRUPT_MODE = 0`），且所有讀取皆為無條件執行。

---

### GT911（電容式、I²C、16 位元暫存器位址）

```mermaid
sequenceDiagram
    participant BSP
    participant GT911
    participant GPIO
    participant I2C_Bus

    BSP->>GT911: touch_gt911_configure(&cfg)
    GT911->>GPIO: INT 引腳 → OUTPUT,驅動 LOW(位址跳線)
    GT911->>GPIO: RST 引腳脈衝(10 ms)
    GT911->>GPIO: INT 引腳 → INPUT,下降緣中斷服務程式
    GT911->>I2C_Bus: 探測候選位址(讀取 PRODUCT_ID @ 0x8140)
    GT911->>I2C_Bus: 讀取 XY_MAX @ 0x8048(若 x_max/y_max == 0)
    GT911-->>BSP: ESP_OK

    loop LVGL 滴答(Core 1)
        BSP->>GT911: touch_gt911_read()
        alt _touch_active == false(INT 引腳已接線)
            GT911-->>BSP: {is_pressed=false}
        else
            GT911->>I2C_Bus: 讀取狀態位元組 @ 0x814E
            alt status & 0x80 == 0 或 touch_points == 0
                GT911->>I2C_Bus: 寫入 0 至 0x814E(清除狀態)
                GT911-->>BSP: {is_pressed=false}
            else
                GT911->>I2C_Bus: 讀取 4 個座標位元組 @ 0x8150
                GT911->>I2C_Bus: 寫入 0 至 0x814E（清除狀態）
                GT911->>GT911: 套用 swap_xy / invert_x / invert_y
                GT911-->>BSP: {is_pressed, x, y}
            end
        end
    end
```

**位址接腳設定：**GT911 在重設序列期間會讀取 INT 引腳的位準，以決定使用 I²C 位址 `0x5D` 或 `0x14`。在放開 RST 之前先將 INT 拉低，會將裝置設定為 `0x5D`。重設之後，該引腳會重新設定為浮空中斷輸入。驅動程式接著會探測兩個候選位址，以確認實際被選取的位址。

**狀態暫存器交握：**每次讀取之後，都必須將暫存器 `0x814E` 寫入 `0x00`，以確認資料並重新啟用中斷。略過此步驟會使控制器停留在最後回報的座標上。

---

### XPT2046（電阻式、SPI）

```mermaid
sequenceDiagram
    participant BSP
    participant XPT2046
    participant GPIO_IRQ
    participant SPI_Callback

    BSP->>XPT2046: touch_xpt2046_configure(&cfg)
    XPT2046->>GPIO_IRQ: 將 IRQ 引腳設定為輸入（準位輪詢，不使用 ISR）
    XPT2046-->>BSP: ESP_OK

    loop LVGL tick（核心 1）
        BSP->>XPT2046: touch_xpt2046_read()
        alt IRQ 引腳為 HIGH（未被觸碰）
            XPT2046-->>BSP: {is_pressed=false}
        else
            XPT2046->>SPI_Callback: read_reg12_fn(CMD_Z1_READ)
            XPT2046->>SPI_Callback: read_reg12_fn(CMD_Z2_READ)
            XPT2046->>XPT2046: z = Z1 + 4095 - Z2
            alt z < touch_threshold
                XPT2046-->>BSP: {is_pressed=false}
            else
                XPT2046->>SPI_Callback: read_reg12_fn(CMD_X_READ)
                XPT2046->>SPI_Callback: read_reg12_fn(CMD_Y_READ)
                XPT2046->>XPT2046: 套用 swap_xy / invert_x / invert_y
                XPT2046-->>BSP: {is_pressed=true, x (0-4095), y (0-4095)}
            end
        end
    end
```

**SPI 擁有權：**在所有已知的開發板上，XPT2046 都與顯示器共用 SPI 匯流排。驅動程式無法獨占該匯流排，因為 SPI 主機必須以分時多工方式共用。相對地，開發板會在 `touch_xpt2046_def.h` 中定義 `touch_xpt2046_spi_read_reg12` 行內函式，並在組態中將其作為 `read_reg12_fn` 傳入。

**各開發板之間的兩種 SPI 策略：**
- `esp32_2432s028r`：XPT2046 位於其專屬的位元翻轉（軟體）SPI 匯流排上——回呼函式會委派給 `bus_sw_spi_read_reg16`。
- `esp32_3248s035r`：XPT2046 與顯示器共用一條硬體 SPI 匯流排——回呼函式會直接送出原始的 `spi_device_transmit`。

**原始 ADC 座標：**與 I²C 驅動程式不同，XPT2046 會回傳原始的 12 位元 ADC 數值（0–4095）。BSP 的 `touch_read_cb` 會套用線性校準對應（`TOUCH_CALIBRATION_X_MIN/MAX`），將這些數值轉換為顯示器的像素座標。

---

## 座標轉換管線

所有四個驅動程式內部都會依下列順序，套用相同的選擇性轉換鏈：

```mermaid
flowchart LR
    RAW["原始 (x, y)\n來自硬體"] --> SWAP
    SWAP{"swap_xy?"} -->|是| SWAP_DO["x ↔ y"]
    SWAP -->|否| INV_X
    SWAP_DO --> INV_X
    INV_X{"invert_x?"} -->|是| INV_X_DO["x = x_max − x"]
    INV_X -->|否| INV_Y
    INV_X_DO --> INV_Y
    INV_Y{"invert_y?"} -->|是| INV_Y_DO["y = y_max − y"]
    INV_Y -->|否| DONE["Transformed (x, y)\nreturned to BSP"]
    INV_Y_DO --> DONE
```

這些轉換用於處理面板實際的安裝方向。當觸控控制器的原生解析度與顯示器的像素解析度不同時，BSP 可能會再套用第二層線性縮放步驟（例如 `esp32s3_4827s043c` 會使用 `get_x_max()` / `get_y_max()`，將 GT911 的原生觸控座標換算為顯示器像素座標）。

---

## BSP 整合模式

無論選擇哪一種驅動程式，每個開發板都遵循相同的兩函式模式。

### `init_touch_controller()` — 由 `board_init()` 呼叫一次

```c
static esp_err_t init_touch_controller(void) {
    // 1. Initialize the bus (I²C or SPI) — owned by the BSP
    esp_err_t ret = bus_i2c_init(I2C_PORT, SDA_PIN, SCL_PIN, I2C_FREQ_HZ);
    if (ret != ESP_OK) { return ret; }

    // 2. Call the driver configure with a board-specific default config struct
    ret = touch_gt911_configure(&touch_gt911_default_config);
    if (ret != ESP_OK) { return ret; }

    return ESP_OK;
}
```

> **注意：** `esp32s3_hmi43v3` 是特例——它的 FT5x06 共用一條在 board_init 其他位置初始化的 I²C 匯流排，因此 `init_touch_controller()` 會直接呼叫 `touch_ft5x06_configure()`，而不呼叫 `bus_i2c_init`。

### `touch_read_cb()` — 註冊為 LVGL 指標輸入裝置的回呼函式

```c
static void touch_read_cb(lv_indev_t *indev, lv_indev_data_t *data) {
    static bool last_pressed_state        = false;
    static bool touch_consumed_for_wakeup = false;

    touch_<driver>_data_t touch_data = touch_<driver>_read();

    if (touch_data.is_pressed) {
        if (!last_pressed_state) {
            // Transition: released → pressed
            if (activity_process_event()) {          // Wake-up gate
                data->state   = LV_INDEV_STATE_PRESSED;
                data->point.x = touch_data.x;       // (scaled if needed)
                data->point.y = touch_data.y;
                touch_consumed_for_wakeup = false;
            } else {
                touch_consumed_for_wakeup = true;    // Suppress wake-up press
                data->state = LV_INDEV_STATE_RELEASED;
            }
            last_pressed_state = true;
        } else {
            // Sustain press
            data->state   = touch_consumed_for_wakeup
                                ? LV_INDEV_STATE_RELEASED
                                : LV_INDEV_STATE_PRESSED;
            data->point.x = touch_data.x;
            data->point.y = touch_data.y;
        }
    } else {
        if (last_pressed_state) {
            // Transition: pressed → released
            if (!touch_consumed_for_wakeup) {
                activity_process_event();            // Extend screen-on timer
            }
            last_pressed_state        = false;
            touch_consumed_for_wakeup = false;
        }
        data->state = LV_INDEV_STATE_RELEASED;
    }
}
```

**喚醒耗電：** 螢幕逾時關閉後的第一次觸控按壓會被 `activity_process_event()` 攔截，該函式會喚醒顯示器並回傳 `false`。BSP 會將該次按壓從 LVGL 遮罩掉，因此僅用於喚醒螢幕的輕觸不會同時觸發手指下方的 UI 元素。

此回呼函式在 **LVGL 的任務（Core 1）** 上執行。因此驱动程式的 `read()` 函式一律由 Core 1 呼叫，且不可阻塞超過 I²C 逾時時間（最長 50 ms）。所有 ISR 處理常式都放在 IRAM（`IRAM_ATTR`）中，並且只設定一個 volatile 旗標——它們絕不直接存取 I²C 或 SPI。

---

## 中斷處理摘要

```mermaid
flowchart TB
    subgraph ISR["ISR 內容（IRAM、任一個核心）"]
        FLAG["_touch_active = true\n（volatile bool）"]
    end
    subgraph LVGL_TASK["LVGL 任務 - 核心 1"]
        READ["touch_*_read()"]
        CHECK{"INT 引腳有接嗎？\n＋旗標已設定？\n或 _was_pressed？\n（僅 FT6336U）"}
        I2C_READ["I²C / SPI 匯流排讀取"]
        RETURN_EMPTY["return {is_pressed=false}"]
        RETURN_DATA["return {is_pressed, x, y}"]
    end

    GPIO_INT["GPIO 下降緣（INT/IRQ 引腳）"] --> FLAG
    READ --> CHECK
    CHECK -->|跳過| RETURN_EMPTY
    CHECK -->|讀取| I2C_READ
    I2C_READ --> RETURN_DATA
```

**XPT2046** 沒有 ISR：IRQ 引腳是在 `read()` 內以 `gpio_get_level()` 同步輪詢，因為電阻式控制器不會鎖存狀態暫存器——必須在手指仍按著的時候讀取原始 ADC 值。

---

## 記憶體佔用

所有驅動程式狀態皆為**靜態配置**——此模組中任何地方都沒有使用 `malloc` 或 `new`。每個驅動程式持有：

- 一份其 `config_t` 結構體
- 少數純量狀態變數（`_is_initialized`、`_i2c_addr`、`_x_max`、`_y_max`、`_touch_active`，以及 FT6336U 的 `_was_pressed`）

任何給定的韌體映像中只編入一個驅動程式（每塊開發板的 BSP 都只包含一個觸控驅動程式元件），因此 RAM 消耗量僅為單一驅動程式的量——通常少於 64 位元組的 `.bss`。

---

## 開發板與驅動程式對照表

| 開發板 | 驅動程式 | 匯流排 | I²C 位址 |
|---|---|---|---|
| `esp32_2432s028r` | XPT2046 | 軟體 SPI | — |
| `esp32_3248s035c` | GT911 | I²C | `0x5D`、`0x14`（探測） |
| `esp32_3248s035r` | XPT2046 | 硬體 SPI | — |
| `esp32s3_4827s043c` | GT911 | I²C | `0x5D`、`0x14`（探測） |
| `esp32s3_8048_touch_lcd_7` | GT911 | I²C | `0x5D`、`0x14`（探測） |
| `esp32s3_8048s043c` | GT911 | I²C | `0x5D`、`0x14`（探測） |
| `esp32s3_8048s050c` | GT911 | I²C | `0x5D`、`0x14`（探測） |
| `esp32s3_8048s070c` | GT911 | I²C | `0x5D`、`0x14`（探測） |
| `esp32s3_bzm_tft35_gt911` | GT911 | I²C | `0x5D`、`0x14`（探測） |
| `esp32s3_hmi43v3` | FT5x06 | I²C | `0x38`、`0x3B`（探測） |
| `esp32s3_zx3d50ce02s_usrc_4832` | FT5x06 | I²C | `0x38`、`0x3B`（探測） |
| `pibot_pendant_v1_0` | FT6336U | I²C | `0x38`（固定） |

---

## 相關文件

- **BSP 開發板初始化**（匯流排初始化、LVGL 註冊、顯示更新）：[bsp_board_initialization.md](bsp_board_initialization.md)
- **匯流排驅動程式**（I²C、軟體 SPI）：[bus_drivers.md](bus_drivers.md)
- **顯示驅動程式**（與 XPT2046 共用匯流排的 SPI 面板驅動程式）：[bsp_display_drivers_spi.md](bsp_display_drivers_spi.md)
- **顯示驅動程式架構**（面板類型、RGB/I80、旋轉）：[display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)
- **LVGL UI 系統與畫面架構**：[screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)
- **輸入系統**（活動管理器、畫面逾時、喚醒）：[Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md)
