---
title: "BSP 匯流排驅動程式"
---

# BSP 匯流排驅動程式

## 總覽

`bsp_bus_drivers` 模組為硬體抽象層（HAL）提供**底層通訊匯流排的抽象化**。它只包含兩個驅動程式：

| 驅動程式 | 通訊協定 | 用途 |
|--------|----------|---------|
| `bus_i2c` | I²C（硬體） | 共用 I²C 主端匯流排——同時服務多個週邊裝置（觸控控制器、IO 擴充器） |
| `bus_sw_spi` | SPI（軟體模擬） | 軟體 SPI 匯流排——供無法與顯示器共用硬體 SPI 匯流排的觸控控制器使用 |

這些驅動程式屬於**基礎設施元件**，而非終端使用者 API。它們位於觸控控制器與 IO 擴充器之下、ESP-IDF 週邊驅動程式之上。沒有任何應用程式程式碼會直接呼叫它們——它們一律是在 [bsp_board_initialization](bsp_board_initialization.md) 期間，由 [bsp_touch_controllers](bsp_touch_controllers.md) 與 [bsp_io_expanders](bsp_io_expanders.md) 呼叫。

---

## 架構

### 在硬體抽象層中的位置

```mermaid
graph TD
    BSP["BSP - board_init.c\n(bsp_board_initialization)"]

    subgraph BUS["bsp_bus_drivers - 目前模組"]
        I2C["bus_i2c\n硬體 I²C 主端"]
        SWSPI["bus_sw_spi\n軟體模擬 SPI"]
    end

    subgraph TOUCH["bsp_touch_controllers"]
        FT5["FT5x06 (I²C)"]
        FT6["FT6336U (I²C)"]
        GT9["GT911 (I²C)"]
        XPT["XPT2046 (SPI)"]
    end

    subgraph IOEXP["bsp_io_expanders"]
        TCA["TCA9554 (I²C)"]
        CH4["CH422G (I²C)"]
    end

    ESPIDF["ESP-IDF\ni2c_driver_install / GPIO"]

    BSP -->|"呼叫 bus_i2c_init()"| I2C
    BSP -->|"呼叫 bus_sw_spi_init()"| SWSPI

    I2C --> FT5
    I2C --> FT6
    I2C --> GT9
    I2C --> TCA
    I2C --> CH4

    SWSPI --> XPT

    I2C --> ESPIDF
    SWSPI --> ESPIDF

    style BUS fill:#e8f5e9,stroke:#388e3c
```

### 依開發板選擇匯流排

Each board's `board_init.c` selects its bus based on which peripherals are fitted:

```mermaid
flowchart LR
    subgraph I2C_Boards["I²C 匯流排開發板"]
        B1["esp32s3_4827s043c\nGT911"]
        B2["esp32s3_8048_touch_lcd_7\nCH422G + GT911"]
        B3["esp32s3_8048s043c/050c/070c\nGT911"]
        B4["esp32s3_bzm_tft35_gt911\nGT911"]
        B5["esp32s3_hmi43v3\nFT5x06 + TCA9554"]
        B6["esp32s3_zx3d50ce02s_usrc_4832\nFT5x06"]
        B7["pibot_pendant_v1_0\nFT6336U"]
    end

    subgraph SWSPI_Boards["軟體 SPI 開發板"]
        C1["esp32_2432s028r\nXPT2046"]
    end

    subgraph HWSPI_Boards["硬體 SPI 開發板\n（無 bus_sw_spi）"]
        D1["esp32_3248s035r\nXPT2046 接於顯示器 SPI"]
    end

    I2C_Boards --> BUS_I2C["bus_i2c"]
    SWSPI_Boards --> BUS_SWSPI["bus_sw_spi"]
    HWSPI_Boards --> ESP_SPI["ESP-IDF spi_bus_add_device\n（直接呼叫，無匯流排封裝層）"]
```

> **關於 `esp32_3248s035r` 的說明**：在此開發板上，XPT2046 觸控控制器是直接使用 `spi_bus_add_device()` 連接到顯示器的硬體 SPI 匯流排。它**不會**使用 `bus_sw_spi`。只有當觸控控制器運作在一條完全獨立、專屬的 SPI 匯流排上時（例如 `esp32_2432s028r`），才需要 `bus_sw_spi` 驅動程式。

---

## 元件

### 1. I²C 匯流排驅動程式（`bus_i2c`）

**檔案**：`hardware/common/drivers/bus_i2c/bus_i2c.c` / `bus_i2c.h`

#### 用途

提供**具冪等性的 I²C 主端匯流排**包裝層。它解決的關鍵問題是：在觸控控制器與 IO 擴充器共用同一條實體 I²C 匯流排的開發板上，兩個驅動程式都會各自獨立地呼叫 `bus_i2c_init()`。若沒有這層包裝，第二次呼叫 `i2c_driver_install()` 就會失敗——ESP-IDF 在重新安裝時並不會可靠地回傳 `ESP_ERR_INVALID_STATE`（在 `esp32s3_hmi43v3` 上觀察到回傳 `ESP_FAIL`）。這層包裝會用一個靜態陣列追蹤已安裝的連接埠，使初始化可以安全地多次呼叫。

#### API

| 函式 | 簽名 | 說明 |
|----------|-----------|-------------|
| `bus_i2c_init` | `esp_err_t bus_i2c_init(i2c_port_t port, gpio_num_t sda, gpio_num_t scl, int clk_speed)` | 在 `port` 上安裝 I²C 主端驅動程式。具冪等性——若已安裝則立即回傳 `ESP_OK`。會啟用 SDA 與 SCL 的上拉電阻。 |
| `bus_i2c_deinit` | `esp_err_t bus_i2c_deinit(i2c_port_t port)` | 刪除 `port` 的 I²C 驅動程式並清除其追蹤旗標。 |

#### 內部追蹤

```c
/* Per-port installation state */
static bool s_installed[I2C_NUM_MAX] = {false};
```

此靜態陣列會存在於韌體的整個生命週期。連接埠在 `i2c_driver_install()` 成功後被標記為已安裝，且只有 `bus_i2c_deinit()` 會清除它。

#### 設定

驅動程式一律將 I²C 設定為主端，並啟用硬體上拉電阻：

```c
i2c_config_t conf = {
    .mode             = I2C_MODE_MASTER,
    .sda_io_num       = sda_pin,
    .scl_io_num       = scl_pin,
    .sda_pullup_en    = GPIO_PULLUP_ENABLE,   // always ON
    .scl_pullup_en    = GPIO_PULLUP_ENABLE,   // always ON
    .master.clk_speed = clk_speed,
};
```

---

### 2. 軟體 SPI 匯流排驅動程式（`bus_sw_spi`）

**檔案**：`hardware/common/drivers/bus_sw_spi/bus_sw_spi.c` / `bus_sw_spi.h`

#### 用途

實作**軟體模擬（bit-bang）SPI 匯流排**，供 XPT2046 觸控控制器在無法與顯示器的硬體 SPI 匯流排共用時使用。在 `esp32_2432s028r` 這類開發板上必須如此，因為其顯示器與觸控位於不同的 SPI 匯流排上，時序或 CS 處理方式互不相容。

#### 設定結構

```c
typedef struct {
    int8_t cs_pin;    // Chip Select GPIO
    int8_t clk_pin;   // Clock GPIO
    int8_t mosi_pin;  // MOSI GPIO
    int8_t miso_pin;  // MISO GPIO
} bus_sw_spi_config_t;
```

#### API

| 函式 | 簽名 | 說明 |
|----------|-----------|-------------|
| `bus_sw_spi_init` | `esp_err_t bus_sw_spi_init(const bus_sw_spi_config_t *config)` | 設定四個 GPIO 引腳以進行軟體模擬 SPI 操作。 |
| `bus_sw_spi_read_reg16` | `uint16_t bus_sw_spi_read_reg16(uint8_t reg)` | 傳送一個命令／暫存器位元組，並時脈讀入 16 位元回應。由 `touch_xpt2046_spi_read_reg12` 用於讀取原始 12 位元 ADC 值。 |

#### XPT2046 整合

開發板等級的 `touch_xpt2046_def.h` 提供一層薄的轉接層，將 `bus_sw_spi_read_reg16()` 對應到 XPT2046 驅動程式的回呼介面：

```c
static inline uint16_t touch_xpt2046_spi_read_reg12(uint8_t reg) {
    return bus_sw_spi_read_reg16(reg) >> 3;  // 16-bit raw → 12-bit ADC value
}
```

此回呼在開發板初始化時被接到 `touch_xpt2046_config_t.read_reg12_fn`，讓 XPT2046 驅動程式本身與匯流排無關——它只看到回呼，而看不到匯流排類型。

---

## 資料流與初始化序列

### I²C 匯流排初始化（共用匯流排模式）

```mermaid
sequenceDiagram
    participant BI as board_init.c
    participant BUS as bus_i2c
    participant IO as io_ch422g / io_tca9554
    participant TC as touch_gt911 / touch_ft5x06

    BI->>BUS: bus_i2c_init(port, sda, scl, freq)
    BUS->>BUS: 檢查 s_installed[port]
    alt 連接埠尚未安裝
        BUS->>BUS: i2c_param_config()
        BUS->>BUS: i2c_driver_install()
        BUS->>BUS: s_installed[port] = true
    else 連接埠已安裝
        BUS-->>BI: ESP_OK（無操作）
    end
    BUS-->>BI: ESP_OK

    opt 存在 IO 擴充器（例如 esp32s3_8048_touch_lcd_7）
        BI->>IO: io_ch422g_configure(&cfg)
        IO->>BUS: bus_i2c_init(port, ...) ← 具冪等性，立即返回
        IO->>BUS: i2c_master_write_read_device(...)
    end

    BI->>TC: touch_gt911_configure(&cfg)
    TC->>BUS: bus_i2c_init(port, ...) ← 具冪等性，立即返回
    TC->>BUS: i2c_master_write_read_device(...)
```

### 軟體 SPI 初始化（僅觸控匯流排）

```mermaid
sequenceDiagram
    participant BI as board_init.c (esp32_2432s028r)
    participant BSS as bus_sw_spi
    participant XPT as touch_xpt2046

    BI->>BSS: bus_sw_spi_init(&sw_spi_cfg)
    BSS->>BSS: gpio_set_direction(cs, clk, mosi, miso)
    BSS-->>BI: ESP_OK

    BI->>XPT: touch_xpt2046_configure(&cfg)
    Note over XPT: cfg.read_reg12_fn = touch_xpt2046_spi_read_reg12

    loop LVGL 觸控輪詢（每 10 ms）
        XPT->>BSS: bus_sw_spi_read_reg16(reg)
        BSS->>BSS: 位元模擬 CS/CLK/MOSI/MISO
        BSS-->>XPT: uint16_t raw_value
        XPT->>XPT: raw_value >> 3 → 12 位元 ADC
    end
```

---

## 共用匯流排模式：I²C

本模組最重要的設計模式是**共用 I²C 匯流排**。在許多開發板上，單一 I²C 匯流排連接兩個獨立的週邊裝置——通常是一個觸控控制器和一個 IO 擴充器。每個驅動程式都會在各自的初始化過程中獨立呼叫 `bus_i2c_init()`。

```mermaid
graph LR
    subgraph SharedI2C["實體 I²C 匯流排（共用）"]
        GT["GT911 觸控\n（位址 0x5D 或 0x14）"]
        CH["CH422G IO 擴充器\n（位址 0x24）"]
    end

    BUS["bus_i2c\ns_installed 追蹤"] --> GT
    BUS --> CH

    BI1["board_init:\ninit_touch_controller()"] -->|"第 1 次呼叫：安裝驅動程式"| BUS
    BI1 -->|"io_ch422g_configure()"| CH
    BI1 -->|"touch_gt911_configure()"| GT
```

**Why the wrapper is needed**: On `esp32s3_hmi43v3`, the TCA9554 expander init and the FT5x06 touch driver both attempt `i2c_driver_install()` on the same port. Without idempotency, the second call returns `ESP_FAIL` (not `ESP_ERR_INVALID_STATE` as ESP-IDF documentation implies), causing a spurious initialization failure. The static `s_installed[]` guard prevents this entirely.

---

## 開發板 × 匯流排驅動程式矩陣

| Board | I²C Bus | SW SPI Bus | Touch Controller | IO Expander |
|-------|:-------:|:----------:|-----------------|-------------|
| `esp32_2432s028r` | ✗ | ✓ | XPT2046 | — |
| `esp32_3248s035r` | ✗ | ✗ | XPT2046 (HW SPI, direct) | — |
| `esp32s3_4827s043c` | ✓ | ✗ | GT911 | — |
| `esp32s3_8048_touch_lcd_7` | ✓ | ✗ | GT911 | CH422G |
| `esp32s3_8048s043c` | ✓ | ✗ | GT911 | — |
| `esp32s3_8048s050c` | ✓ | ✗ | GT911 | — |
| `esp32s3_8048s070c` | ✓ | ✗ | GT911 | — |
| `esp32s3_bzm_tft35_gt911` | ✓ | ✗ | GT911 | — |
| `esp32s3_hmi43v3` | ✓ | ✗ | FT5x06 | TCA9554 |
| `esp32s3_zx3d50ce02s_usrc_4832` | ✓ | ✗ | FT5x06 | — |
| `pibot_pendant_v1_0` | ✓ | ✗ | FT6336U | — |
| `dlc32_max_lcd` | — | — | (board-specific) | — |
| `fysetc_wifi_pro` | — | — | none | — |

---

## Dependencies

### 上游（本模組所依賴者）

| Dependency | Role |
|------------|------|
| **ESP-IDF I²C driver** | `i2c_param_config`, `i2c_driver_install`, `i2c_driver_delete`, `i2c_master_write_read_device` |
| **ESP-IDF GPIO driver** | GPIO configuration and direction setting for software SPI pins |

### 下游（依賴本模組的模組）

| Module | Documentation | Uses |
|--------|--------------|-------|
| Touch Controllers | [bsp_touch_controllers.md](bsp_touch_controllers.md) | `bus_i2c_init` (FT5x06, FT6336U, GT911) · `bus_sw_spi_init` / `bus_sw_spi_read_reg16` (XPT2046) |
| IO Expanders | [bsp_io_expanders.md](bsp_io_expanders.md) | `bus_i2c_init` (TCA9554, CH422G) |
| Board Initialization | [bsp_board_initialization.md](bsp_board_initialization.md) | Calls `bus_i2c_init` / `bus_sw_spi_init` at startup |

```mermaid
graph TD
    BUS_DRV["bsp_bus_drivers\n（目前模組）"]

    TOUCH["bsp_touch_controllers\nFT5x06 · FT6336U · GT911 · XPT2046"]
    IO_EXP["bsp_io_expanders\nTCA9554 · CH422G"]
    BOARD["bsp_board_initialization\nboard_init.c"]

    BUS_DRV -->|"I²C 傳輸"| TOUCH
    BUS_DRV -->|"I²C 傳輸"| IO_EXP
    BOARD -->|"bus_i2c_init / bus_sw_spi_init"| BUS_DRV

    TOUCH -->|"touch_read_cb → LVGL indev"| LVGL["UI 框架\n（LVGL）"]
    IO_EXP -->|"擴充器 GPIO"| PANEL["顯示面板初始化\nSD 卡多工器"]
```

---

## 設計限制

### 記憶體

兩個驅動程式都只使用**靜態儲存**（I²C 使用 `s_installed[]`；軟體 SPI 使用 GPIO 狀態）。執行期間**沒有堆積配置**。這是刻意的設计，因為在記憶體受限的 ESP32 上，於初始化路徑中進行動態配置有造成碎片化的風險。關於一般的堆積預算，請參閱 [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)。

### 即時安全性

- `bus_i2c_init` / `bus_i2c_deinit` **不是 ISR 安全的**。它們只能在工作（task）內容中呼叫——一律在 LVGL 工作啟動前由 `board_init()` 呼叫。
- `bus_sw_spi_read_reg16()` 由 LVGL 觸控讀取回呼（`touch_read_cb`）呼叫，該回呼在 LVGL 工作（Core 1）上每 10 ms 執行一次。軟體模擬迴路必須在 LVGL tick 週期的安全餘限內完成。**請勿在高頻率的 ISR 中呼叫此函式。**
- 觸控控制器與 IO 擴充器在 LVGL 輪詢期間發出的 I²C 讀取會使用 `i2c_master_write_read_device()`，它會阻塞整個 I²C 交易所需的時間。請將 I²C 時脈速度維持在已驗證的範圍內（通常為 400 kHz），以免拖住 LVGL 工作。關於 LVGL 工作的時序限制，請參閱 [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)。

### 共用匯流排的順序

當觸控控制器與 IO 擴展器共用同一個 I²C 埠時,開發板的 BSP **必須先初始化匯流排一次**,再設定任一週邊裝置。建議的模式(取自 `esp32s3_8048_touch_lcd_7`):

```c
// 1. Initialize shared bus once
bus_i2c_init(I2C_PORT_IDX, I2C_SDA_PIN, I2C_SCL_PIN, I2C_FREQ_HZ);

// 2. Configure IO expander (calls bus_i2c_init internally — no-op)
io_ch422g_configure(&ch422g_cfg);

// 3. Configure touch controller (calls bus_i2c_init internally — no-op)
touch_gt911_configure(&touch_gt911_default_config);
```

`bus_i2c_init()` 的冪等性讓步驟順序很有彈性——任何週邊驅動程式都可以安全地呼叫它,即使匯流排已經啟動也無妨。

### 軟體 SPI 的限制

位元翻轉(bit-banged)的 SPI 實作是**單一的**:它將引腳狀態儲存在模組層級的靜態變數中。在同一次韌體建置中,同一時間只能有一個軟體 SPI 匯流排處於作用中。這樣就足夠了,因為每次只會編譯一種開發板變體,而且每塊開發板上最多只會出現一個 XPT2046 觸控控制器。
