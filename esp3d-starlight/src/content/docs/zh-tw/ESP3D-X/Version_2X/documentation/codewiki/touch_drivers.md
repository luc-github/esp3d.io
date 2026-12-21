---
title: "觸控控制器"
---

# 觸控控制器

`touch_controllers` 模組為所有支援的開發板 SKU 所使用的觸控螢幕控制器，提供一套統一的低階硬體驅動程式。每個驅動程式都是自成一體、靜態配置的，並對外提供一致的 C 語言 API，因此開發板層的 BSP 無論使用哪種晶片，都能以相同的方式呼叫它。

共支援五種控制器：

| 驅動程式 | 技術 | 匯流排 | 開發板 |
|---|---|---|---|
| **AXS5106L**（a14） | 電容式（I²C） | I²C，新的 `driver/i2c_master.h` API | [`ESP32_S3_TOUCH_LCD_1_47`](esp32_s3_touch_lcd_1_47.md) |
| **FT5x06** | 電容式（I²C） | I²C | `esp32s3_hmi43v3`、`esp32s3_zx3d50ce02s_usrc_4832` |
| **FT6336U** | 電容式（I²C） | I²C | `pibot_pendant_v1_0` |
| **GT911** | 電容式（I²C） | I²C | `esp32_3248s035c`、`esp32s3_4827s043c`、`esp32s3_8048s043c`、`esp32s3_8048s050c`、`esp32s3_8048s070c`、`esp32s3_bzm_tft35_gt911`、`esp32s3_8048_touch_lcd_7` |
| **XPT2046** | 電阻式（SPI） | SPI（硬體或軟體） | `esp32_2432s028r`、`esp32_3248s035r` |

---

## 架構

```mermaid
graph TD
    subgraph BSP["開發板支援套件（各開發板）"]
        BSP_INIT["init_touch_controller()"]
        BSP_CB["touch_read_cb() - LVGL indev 回呼函式"]
    end

    subgraph BUS["匯流排驅動程式"]
        I2C["bus_i2c\n（共用 I²C）"]
        SWSPI["bus_sw_spi\n（位元翻轉 SPI）"]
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

驅動程式位於原始匯流排層與 LVGL 之間。BSP 負責管理匯流排（I²C 或 SPI）以及 LVGL 輸入裝置的註冊；驅動程式則負責晶片層級的通訊協定、GPIO 中斷接線與座標轉換。

---

## 原始碼結構

```
hardware/common/drivers/
├── touch_axs5106/               # a14, new I2C master API (see "AXS5106L" below)
│   ├── touch_axs5106.c
│   ├── touch_axs5106.h
│   └── touch_axs5106_config.h  # touch_axs5106_config_t / touch_axs5106_data_t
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

所有驅動程式都實作相同的概念性 API。型別名稱雖然帶有驅動程式前綴，但結構完全相同（AXS5106L：其設定內容持有的是由 BSP 建立的 `i2c_master_bus_handle_t`，而不是埠號，請見下文）。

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

### 讀取（每次 LVGL tick 時由 `touch_read_cb` 呼叫）

```c
touch_ft5x06_data_t  touch_ft5x06_read (void);
touch_ft6336u_data_t touch_ft6336u_read(void);
touch_gt911_data_t   touch_gt911_read  (void);
touch_xpt2046_data_t touch_xpt2046_read(void);
```

全部回傳相同的邏輯結構：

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

移除 GPIO ISR 處理常式（如有），並清除已初始化的狀態。匯流排本身不會被拆除——那仍然是 BSP 的責任。

### 存取子

```c
uint16_t touch_<driver>_get_x_max(void);
uint16_t touch_<driver>_get_y_max(void);
```

回傳經過任何 `swap_xy` 轉換**之後**的實際觸控解析度上限。BSP 在將觸控座標縮放為顯示器像素座標時會使用它。

---

## 設定結構

### 共用欄位（所有 I²C 驅動程式）

| 欄位 | 型別 | 說明 |
|---|---|---|
| `i2c_port` | `i2c_port_t` | ESP-IDF 的 I²C 連接埠編號 |
| `i2c_clk_speed` | `int` | I²C 時鐘頻率（Hz） |
| `rst_pin` | `int8_t` | 硬體重設用的 GPIO，未接線則為 `-1` |
| `int_pin` | `int8_t` | 中斷用的 GPIO，未接線則為 `-1` |
| `swap_xy` | `bool` | 在回傳資料前交換 X ↔ Y |
| `invert_x` | `bool` | 反轉 X 軸（`x_max − x`） |
| `invert_y` | `bool` | 反轉 Y 軸（`y_max − y`） |
| `x_max` | `uint16_t` | 觸控解析度寬度；`0` = 從裝置讀取 |
| `y_max` | `uint16_t` | 觸控解析度高度；`0` = 從裝置讀取 |

### 驅動程式專屬欄位

#### `touch_ft5x06_config_t` 與 `touch_gt911_config_t`

```c
uint8_t i2c_addr[3];  // Candidate I²C addresses, 0-terminated
```

兩種控制器都可以在出廠時以跳線設定為不同的 I²C 位址。驅動程式會依序探測每個候選位址，並使用第一個有回應的位址。

#### `touch_ft6336u_config_t`

```c
uint8_t i2c_addr;     // Single fixed I²C address
```

#### `touch_xpt2046_config_t`
XPT2046 為電阻式且採用 SPI 介面，因此其組態差異相當大：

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

`read_reg12_fn` 回呼函式將驅動程式與 SPI 匯流排的所有權解耦：在多數電路板上，XPT2046 與顯示器共用同一條 SPI 匯流排，因此交易必須由板級程式碼發出。此回呼函式會執行一次 16 位元 SPI 傳輸，並傳回 12 位元 ADC 結果。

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
    FT5x06->>GPIO: INT 引腳 → OUTPUT,驅動為 LOW
    FT5x06->>GPIO: RST 引腳重設脈衝(10 ms)
    FT5x06->>GPIO: INT 引腳 → INPUT,下降緣中斷服務常式
    FT5x06->>I2C_Bus: 探測候選位址(寫入校準暫存器、讀取 ID)
    FT5x06->>I2C_Bus: 在 TEST_STATE 模式下讀取 x/y 最大值(若設定中沒有)
    FT5x06-->>BSP: ESP_OK

    loop LVGL 滴答計時(核心 1)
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

**中斷策略：** ISR 會將 `_touch_active` 設為 `true`（IRAM 安全、volatile）。當該旗標為未設定且有連接 INT 引腳時，`read()` 會跳過 I²C 傳輸。此旗標在每個讀取週期開始時被清除。

**位址探測：** 依序嘗試最多三個候選位址。驅動程式在探測期間會寫入 FT5x06 的供應商閾值暫存器；第一個對所有寫入動作都回應 ACK 的位址即會被採用。

**範圍自動偵測：** 若設定中的 `x_max` 或 `y_max` 為 `0`，驅動程式會將晶片切換至 `TEST_STATE`（暫存器 `0x00 = 0x40`），從暫存器 `0x0C–0x0F` 讀取硬體範圍，之後再回到 `OP_STATE`。

---

### FT6336U（電容式、I²C、8 位元暫存器位址）

```mermaid
sequenceDiagram
    participant BSP
    participant FT6336U
    participant GPIO
    participant I2C_Bus

    BSP->>FT6336U: touch_ft6336u_configure(&cfg)
    FT6336U->>GPIO: RST 引腳週期（20 ms 低電位、300 ms 穩定）
    FT6336U->>I2C_Bus: Ping（讀取 CHIP_ID 暫存器）
    FT6336U->>I2C_Bus: 寫入 DEVICE_MODE、THRESHHOLD、TOUCHRATE_ACTIVE
    FT6336U->>GPIO: INT 引腳 → INPUT、下降緣 ISR（若有接線）
    FT6336U->>I2C_Bus: 寫入 INTERRUPT_MODE（中斷觸發 vs. 輪詢）
    FT6336U->>I2C_Bus: 讀取 VENDOR_ID、CHIP_ID（僅供記錄）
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

**中斷＋輪詢混合策略：**FT6336U 無法可靠地觸發放開中斷。`_was_pressed` 旗標可確保每個週期都重新讀取暫存器，直到確認 `touch_points == 0` 為止，從而提供可靠的放開狀態轉換。當沒有連接 INT 引腳時，晶片會設定為輪詢模式（`INTERRUPT_MODE = 0`），且所有讀取皆為無條件執行。

---

### GT911（電容式、I²C、16 位元暫存器位址）

```mermaid
sequenceDiagram
    participant BSP
    participant GT911
    participant GPIO
    participant I2C_Bus

    BSP->>GT911: touch_gt911_configure(&cfg)
    GT911->>GPIO: INT 引腳 → OUTPUT，驅動 LOW（位址跳線）
    GT911->>GPIO: RST 引腳脈衝週期（10 ms）
    GT911->>GPIO: INT 引腳 → INPUT，下降緣中斷服務常式（ISR）
    GT911->>I2C_Bus: 探測候選位址（讀取 PRODUCT_ID @ 0x8140）
    GT911->>I2C_Bus: 讀取 XY_MAX @ 0x8048（若 x_max/y_max == 0）
    GT911-->>BSP: ESP_OK

    loop LVGL 滴答（Core 1）
        BSP->>GT911: touch_gt911_read()
        alt _touch_active == false（INT 引腳已接線）
            GT911-->>BSP: {is_pressed=false}
        else
            GT911->>I2C_Bus: 讀取狀態位元組 @ 0x814E
            alt status & 0x80 == 0 或 touch_points == 0
                GT911->>I2C_Bus: 寫入 0 至 0x814E（清除狀態）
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

**位址跳線設定：**GT911 會在重置序列期間讀取 INT 引腳的位準，以決定使用 I²C 位址 `0x5D` 或 `0x14`。在放開 RST 之前先將 INT 拉低，可將裝置設定為 `0x5D`。重置後，該引腳會重新設定為浮空的中斷輸入。驅動程式接著會探測兩個候選位址，以確認實際選取的位址。

**狀態暫存器交握：**每次讀取之後，必須將暫存器 `0x814E` 寫入 `0x00`，以確認資料並重新觸發中斷。若略過此步驟，控制器會卡在最後回報的座標上。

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

**SPI 匯流排歸屬：** 在所有已知的主板上，XPT2046 都與顯示器共用同一條 SPI 匯流排。驅動程式無法獨占該匯流排，因為 SPI 主機必須以分時多工的方式共用。因此，改由主板在 `touch_xpt2046_def.h` 中定義一個 `touch_xpt2046_spi_read_reg12` 內聯函式，並在設定中以 `read_reg12_fn` 傳入。

**各主板之間的兩種 SPI 策略：**
- `esp32_2432s028r`：XPT2046 位於自己專屬的軟體模擬（bit-banged）SPI 匯流排上——回呼函式會委派給 `bus_sw_spi_read_reg16`。
- `esp32_3248s035r`：XPT2046 與顯示器共用一條硬體 SPI 匯流排——回呼函式直接呼叫原始的 `spi_device_transmit`。

**原始 ADC 座標：** 與 I²C 驅動程式不同，XPT2046 回傳的是原始 12 位元 ADC 數值（0–4095）。BSP 的 `touch_read_cb` 會套用線性校正對應（`TOUCH_CALIBRATION_X_MIN/MAX`），將這些數值轉換為顯示器的像素座標。

---

### AXS5106L（電容式、I²C、新 I²C master API）— a14

由 [ESP32-S3-Touch-LCD-1.47](esp32_s3_touch_lcd_1_47.md) 使用。暫存器的使用方式取自 Waveshare 1.47" 的示範程式（`esp_lcd_touch_axs5106`）：沒有初始化序列，也不需要上傳韌體，只有一個重設脈衝，之後就是區塊讀取。

**與其他 I²C 驅動程式的差異：**

- 它使用的是**新的** `driver/i2c_master.h` API（元件需要 `esp_driver_i2c`），而非透過 `bus_i2c` 的舊版 API。BSP 使用 `i2c_new_master_bus()` 建立匯流排，並將控制代碼放入 `touch_axs5106_config_t.i2c_bus`；驅動程式只負責加入自己的裝置（`i2c_master_bus_add_device()`、7 位元位址、`i2c_clk_speed`）。舊版與新版 API 無法在同一個韌體中連結（IDF 会在開機時中止），請參見 [i2c_new_api_migration.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/roadmap/i2c_new_api_migration.md)。
- **沒有重複起始（repeated start）**：讀取暫存器是先寫入暫存器位址、送出 STOP，再進行一次獨立的讀取（`i2c_master_transmit()` + `i2c_master_receive()`）。與 Waveshare 參考設計一樣，`i2c_master_transmit_receive()` 在硬體上無法正常運作。
- **沒有中斷**：不使用 INT 引腳；每次 `touch_axs5106_read()` 都會直接讀取控制器（I²C 逾時設為 50 ms，以縮短 LVGL 的輪詢時間）。

`touch_axs5106_configure()`：

1. 已完成初始化 → `ESP_OK`。`config == NULL` 或沒有 `i2c_bus` → `ESP_ERR_INVALID_ARG`。
2. 在**任何 I²C 存取之前**先重設（裝置只有在脫離重設狀態後才會回應）：RST 拉低 10 ms、拉高，再等 50 ms（參考設計只等 10 ms；50 ms 是偵測前的安全餘裕）。
3. 在設定的位址上執行 `i2c_master_probe()`（預設為 `TOUCH_AXS5106_I2C_ADDR_DEFAULT` = `0x63`），逾時 100 ms。
4. 將裝置加入匯流排。

`touch_axs5106_read()` 從暫存器 `0x01` 讀取 14 位元組（長度沿用參考設計，2 個觸控點；只使用第 1 點）：

| 位元組 | 內容 |
|---|---|
| `buf[1]` 低半位元組 | 觸控點數量（1–2 = 已按下） |
| `buf[2]` 低半位元組、`buf[3]` | 第 1 點 X（12 位元） |
| `buf[4]` 低半位元組、`buf[5]` | 第 1 點 Y（12 位元） |

接著是通用的轉換鏈（交換軸向、`x = x_max - x`、`y = y_max - y`）。讀取錯誤時回傳 `{is_pressed = false, x = -1, y = -1}`。`touch_axs5106_deinit()` 會將裝置從匯流排上移除（匯流排屬於 BSP）。

---

## 座標轉換管線

所有驅動程式內部都會套用相同的選擇性轉換鏈，順序如下：

```mermaid
flowchart LR
    RAW["Raw (x, y)\nfrom hardware"] --> SWAP
    SWAP{"交換 XY？"} -->|是| SWAP_DO["x ↔ y"]
    SWAP -->|否| INV_X
    SWAP_DO --> INV_X
    INV_X{"反轉 X？"} -->|是| INV_X_DO["x = x_max − x"]
    INV_X -->|否| INV_Y
    INV_X_DO --> INV_Y
    INV_Y{"反轉 Y？"} -->|是| INV_Y_DO["y = y_max − y"]
    INV_Y -->|否| DONE["Transformed (x, y)\nreturned to BSP"]
    INV_Y_DO --> DONE
```

這些轉換用於處理實體面板的安裝方向。當觸控控制器的原生解析度與顯示器的像素解析度不同時，BSP 隨後可能會再套用一層線性縮放步驟（例如 `esp32s3_4827s043c` 會使用 `get_x_max()` / `get_y_max()`，將 GT911 的原生觸控座標縮放為顯示器像素座標）。

---

## BSP 整合模式

無論選擇哪一種驅動程式，每塊電路板都遵循相同的兩函式模式。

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

> **注意：** `esp32s3_hmi43v3` 是一個例外——它的 FT5x06 所共用的 I²C 總線是在 board_init 的其他地方完成初始化的，因此 `init_touch_controller()` 會直接呼叫 `touch_ft5x06_configure()`，而不呼叫 `bus_i2c_init`。

### `touch_read_cb()` — 註冊為 LVGL 指針輸入裝置的回呼函式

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

**喚醒功耗：** 螢幕逾時關閉後的第一次觸控按下會被 `activity_process_event()` 攔截，該函式會喚醒顯示器並回傳 `false`。BSP 會將該次按下事件從 LVGL 遮罩掉，因此僅用於喚醒螢幕的點擊不會同時觸發手指下方的 UI 元素。

此回呼函式在 **LVGL 的任務（Core 1）** 上執行。因此驅動程式的 `read()` 函式一律由 Core 1 呼叫，且不可阻塞超過 I²C 逾時時間（最多 50 ms）。所有 ISR 處理常式都放在 IRAM（`IRAM_ATTR`）中，並且只設定一個 volatile 旗標——它們絕不直接存取 I²C 或 SPI。

---

## 中斷處理總覽

```mermaid
flowchart TB
    subgraph ISR["ISR 環境（IRAM，任核心）"]
        FLAG["_touch_active = true\n（volatile bool）"]
    end
    subgraph LVGL_TASK["LVGL 任務 - 核心 1"]
        READ["touch_*_read()"]
        CHECK{"INT 引腳有接線嗎？\n＋旗標已設定？\n或 _was_pressed？\n（僅 FT6336U）"}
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

**XPT2046** 沒有 ISR：IRQ 引腳是在 `read()` 內以 `gpio_get_level()` 同步輪詢的，因為電阻式控制器不會鎖存狀態暫存器——必須在手指仍按著的時候讀取原始 ADC 值。

**AXS5106L** 同樣沒有 ISR：其 INT 引腳在驅動程式中並未接線，每次 `read()` 都會執行一次 I²C 區塊讀取。

---

## 記憶體佔用

所有驅動程式狀態都是**靜態配置**的——此模組中任何地方都沒有使用 `malloc` 或 `new`。每個驅動程式持有：

- 一份其 `config_t` 結構體
- 少數純量狀態變數（`_is_initialized`、`_i2c_addr`、`_x_max`、`_y_max`、`_touch_active`，以及 FT6336U 的 `_was_pressed`）

任何給定的韌體映像中只會編入一個驅動程式（每塊開發板的 BSP 都只包含一個觸控驅動程式元件），因此 RAM 消耗量僅為單一驅動程式的量——通常少於 64 位元組的 `.bss`。

---

## 開發板與驅動程式對照表

| 開發板 | 驅動程式 | 匯流排 | I²C 位址 |
|---|---|---|---|
| `ESP32_S3_TOUCH_LCD_1_47` | AXS5106L | I²C（新的 master API） | `0x63`（固定、探測） |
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

- **BSP 開發板初始化**（匯流排初始化、LVGL 註冊、顯示器重新整理）：[bsp_board_initialization.md](bsp_board_initialization.md)
- **匯流排驅動程式**（I²C、軟體 SPI）：[bus_drivers.md](bus_drivers.md)
- **顯示器驅動程式**（與 XPT2046 共用匯流排的 SPI 面板驅動程式）：[bsp_display_drivers_spi.md](bsp_display_drivers_spi.md)
- **顯示器驅動程式架構**（面板類型、RGB/I80、旋轉）：[display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)
- **LVGL UI 系統與畫面架構**：[screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)
- **輸入系統**（活動管理員、畫面逾時、喚醒）：[Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md)
