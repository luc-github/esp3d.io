---
title: "匯流排驅動程式"
---

# 匯流排驅動程式

## 簡介

**bus_drivers** 模組為硬體抽象層（HAL）提供共用且可重複使用的通訊匯流排抽象層。它實作了兩種互補的匯流排類型，構成所有板上週邊驅動程式的實體通訊骨幹：

- **`bus_i2c`** — ESP-IDF 硬體 I2C 主端驅動程式，具備安全的多客戶端初始化機制（可避免多個週邊共用同一個 I2C 埠時重複安裝）。
- **`bus_sw_spi`** — 位元翻轉（軟體）SPI 匯流排，供無法與顯示器共用硬體 SPI 週邊的觸控控制器使用。

此模組位於 HAL 堆疊的最底層。較高階的週邊驅動程式——觸控控制器、I/O 擴展器——會呼叫此模組，而不是直接呼叫 ESP-IDF 的匯流排 API。如此可確保即使多個驅動程式連接到同一條實體匯流排，也僅存在單一且安全的初始化路徑。

---

## 架構

```mermaid
graph TD
    subgraph HAL["硬體抽象層"]
        subgraph bus_drivers["bus_drivers（本模組）"]
            I2C["bus_i2c\nhardware/common/drivers/bus_i2c/"]
            SWSPI["bus_sw_spi\nhardware/common/drivers/bus_sw_spi/"]
        end

        subgraph touch["觸控控制器"]
            FT5["touch_ft5x06 (I2C)"]
            FT6["touch_ft6336u (I2C)"]
            GT9["touch_gt911 (I2C)"]
            XPT["touch_xpt2046 (SW SPI)"]
        end

        subgraph ioexp["I/O 擴展器"]
            TCA["io_tca9554 (I2C)"]
            CH4["io_ch422g (I2C)"]
        end
    end

    subgraph ESP_IDF["ESP-IDF 驅動程式"]
        HW_I2C["i2c_driver_install()\ni2c_param_config()\ni2c_driver_delete()"]
        HW_GPIO["GPIO 位元翻轉\n(cs/clk/mosi/miso)"]
    end

    subgraph BSP["開發板支援套件"]
        BOARD["board_init.c\n（各開發板 BSP）"]
    end

    FT5 --> I2C
    FT6 --> I2C
    GT9 --> I2C
    TCA --> I2C
    CH4 --> I2C
    XPT --> SWSPI

    I2C --> HW_I2C
    SWSPI --> HW_GPIO

    BOARD --> touch
    BOARD --> ioexp

    style bus_drivers fill:#2a4a6b,color:#fff,stroke:#4a8abf
    style touch fill:#1a3a2a,color:#fff,stroke:#3a7a5a
    style ioexp fill:#3a2a1a,color:#fff,stroke:#7a5a3a
    style ESP_IDF fill:#1a1a3a,color:#fff,stroke:#4a4abf
    style BSP fill:#2a1a3a,color:#fff,stroke:#7a4abf
```

---

## Components

### `bus_i2c` — 硬體 I2C 匯流排驅動程式

**Source:** `hardware/common/drivers/bus_i2c/bus_i2c.c`  
**Header:** `hardware/common/drivers/bus_i2c/bus_i2c.h`

Wraps the ESP-IDF I2C master driver with a **safe multi-client initialization guard**. This guard is critical on boards where two unrelated peripheral drivers (e.g. a TCA9554 I/O expander and a GT911 touch controller) both target the same I2C port. Without the guard, the second call to `i2c_driver_install()` can return `ESP_FAIL` rather than the expected `ESP_ERR_INVALID_STATE`, crashing the board init sequence.

#### 設計 — 共用連接埠去重複化

```c
// Module-level tracking array — one entry per I2C port
static bool s_installed[I2C_NUM_MAX] = {false};
```

靜態陣列 `s_installed[]` 會追蹤哪些 I2C 埠已經完成初始化。之後每當對已安裝的埠再次呼叫 `bus_i2c_init()` 時，函式會立即回傳 `ESP_OK`，而不會更動驅動程式。第一個需要這樣做的主板是 `esp32s3_hmi43v3`，其上 TCA9554 擴展器與 GT911 觸控控制器共用 I2C 埠 0。

#### API

| 函式 | 簽名 | 說明 |
|---|---|---|
| `bus_i2c_init` | `esp_err_t bus_i2c_init(i2c_port_t port, gpio_num_t sda_pin, gpio_num_t scl_pin, int clk_speed)` | 在 `port` 上安裝 I2C 主端驅動程式。具冪等性：若已安裝則立即回傳 `ESP_OK`。會啟用 SDA/SCL 內部上拉電阻。 |
| `bus_i2c_deinit` | `esp_err_t bus_i2c_deinit(i2c_port_t port)` | 解除安裝 I2C 驅動程式並清除追蹤旗標，讓 `bus_i2c_init()` 可在需要時重新安裝。 |

#### 初始化流程

```mermaid
flowchart TD
    A["週邊驅動程式呼叫\nbus_i2c_init(port, sda, scl, speed)"] --> B{s_installed\n已設定該埠？}
    B -- 是 --> C["立即回傳 ESP_OK\n（無操作——驅動程式已在執行）"]
    B -- 否 --> D["i2c_param_config()\n設定模式、引腳、上拉與速度"]
    D --> E["i2c_driver_install()\n安裝主端驅動程式"]
    E --> F{ret == ESP_OK 或\nESP_ERR_INVALID_STATE？}
    F -- "否（真正的錯誤）" --> G["回傳錯誤碼\n給呼叫者"]
    F -- 是 --> H["s_installed[port] = true"]
    H --> I["回傳 ESP_OK"]

    style C fill:#1a3a1a,color:#fff
    style G fill:#3a1a1a,color:#fff
    style I fill:#1a3a1a,color:#fff
```

---

### `bus_sw_spi` — 軟體（位元翻轉）SPI 匯流排驅動程式

**Source:** `hardware/common/drivers/bus_sw_spi/bus_sw_spi.h`

Provides a software SPI implementation over plain GPIO pins. Used exclusively for **resistive touch controllers** (XPT2046) on boards where the touch IC cannot share the display panel's hardware SPI bus (e.g., `esp32_2432s028r`, `esp32_3248s035r`).

#### 設定結構

```c
typedef struct {
    int8_t cs_pin;    // Chip-select (active-low)
    int8_t clk_pin;   // SPI clock (SCK)
    int8_t mosi_pin;  // Master-out, slave-in (MOSI)
    int8_t miso_pin;  // Master-in, slave-out (MISO)
} bus_sw_spi_config_t;
```

#### API

| 函式 | 簽名 | 說明 |
|---|---|---|
| `bus_sw_spi_init` | `esp_err_t bus_sw_spi_init(const bus_sw_spi_config_t *config)` | 設定 GPIO 引腳以進行位元翻轉 SPI。必須在任何讀取之前呼叫一次。 |
| `bus_sw_spi_read_reg16` | `uint16_t bus_sw_spi_read_reg16(uint8_t reg)` | 拉低 CS、時序輸出暫存器／命令位元組、時序讀入 16 位元回應，然後釋放 CS。回傳所讀取的 16 位元值。 |

#### SPI 交易時序

```mermaid
sequenceDiagram
    participant Driver as 觸控驅動程式<br/>(xpt2046)
    participant SWSPI as bus_sw_spi
    participant GPIO as ESP32 GPIO 引腳

    Driver->>SWSPI: bus_sw_spi_read_reg16(0x90)
    SWSPI->>GPIO: CS → LOW
    loop 8 個時鐘週期（命令位元組）
        SWSPI->>GPIO: CLK 翻轉 + MOSI 位元
    end
    loop 16 個時鐘週期（回應字組）
        SWSPI->>GPIO: CLK 翻轉
        GPIO-->>SWSPI: MISO 取樣
    end
    SWSPI->>GPIO: CS → HIGH
    SWSPI-->>Driver: uint16_t result
```

---

## 與 BSP 的整合

The bus_drivers module is transparent to board initialization code. Each BSP's `board_init.c` initializes peripheral drivers directly (touch controllers, I/O expanders), and those drivers call into `bus_i2c` or `bus_sw_spi` internally.

```mermaid
graph LR
    subgraph Board["board_init.c（各開發板）"]
        BI["board_init()"]
        IT["init_touch_controller()"]
    end

    subgraph Peripherals["外圍驅動程式"]
        GT["touch_gt911_init()"]
        TCA["io_tca9554_init()"]
        XPT["touch_xpt2046_init()"]
    end

    subgraph Buses["bus_drivers"]
        I2C["bus_i2c_init()"]
        SWS["bus_sw_spi_init()"]
    end

    BI --> IT
    BI --> TCA
    IT --> GT
    IT --> XPT

    GT  -->|"I2C 埠 0"| I2C
    TCA -->|"I2C 埠 0"| I2C
    XPT -->|"GPIO 引腳"| SWS

    style Buses fill:#2a4a6b,color:#fff,stroke:#4a8abf
```

> **注意：** 在 `esp32s3_hmi43v3` 等開發板上，`touch_gt911_init()` 與 `io_tca9554_init()` 中的 `bus_i2c_init()` 呼叫都指向埠 0。去重保護機制可確保只有第一次呼叫會安裝驅動程式；第二次呼叫則為無操作。

---

## 依週邊選擇匯流排

| 週邊 | 驅動程式 | 匯流排 | 開發板 |
|---|---|---|---|
| FocalTech FT5x06 | `touch_ft5x06` | `bus_i2c` | `esp32s3_4827s043c`、`esp32s3_8048_touch_lcd_7` |
| FocalTech FT6336U | `touch_ft6336u` | `bus_i2c` | `esp32s3_8048s043c`、`esp32s3_8048s050c`、`esp32s3_8048s070c` |
| Goodix GT911 | `touch_gt911` | `bus_i2c` | `esp32s3_bzm_tft35_gt911`、`esp32s3_hmi43v3` |
| XPT2046 | `touch_xpt2046` | `bus_sw_spi` | `esp32_2432s028r`、`esp32_3248s035r` |
| TI TCA9554 | `io_tca9554` | `bus_i2c` | `esp32s3_hmi43v3`、`esp32s3_zx3d50ce02s_usrc_4832` |
| CH422G | `io_ch422g` | `bus_i2c` | `esp32s3_8048_touch_lcd_7` 以及相關的 80xx 系列 |

---

## ESP32 記憶體與執行期限制

- **僅使用靜態狀態：** `s_installed[]` 陣列是編譯期決定大小的靜態陣列（`I2C_NUM_MAX` 個項目，ESP32 通常為 2，ESP32-S3 為 1）。此模組不會進行堆積配置。
- **沒有 FreeRTOS 任務：** 兩個驅動程式都是純同步的。`bus_sw_spi_read_reg16()` 是阻塞式的 GPIO 位元翻轉例程；不可在 ISR 中呼叫，也不可在 LVGL 任務進行訊框輸出（frame flush）時呼叫。
- **核心 0／核心 1 分離：** 匯流排初始化發生在 BSP 初始化內容（核心 0）。初始化之後，觸控讀取回呼（`touch_read_cb`）由 LVGL 在核心 1 上呼叫。`bus_sw_spi_read_reg16()` 在多次呼叫之間不保存狀態，只要同一時間只有一個呼叫者（由 LVGL 輪詢模型保證），此存取模式即屬安全。
- **避免 SPI 衝突：** 在採用電阻式觸控的開發板（XPT2046）上，顯示面板使用硬體 SPI 週邊，而 `bus_sw_spi` 在專用的 GPIO 引腳上獨立運作，因此完全不需要匯流排仲裁或鎖定的機制。

---

## 相依性與相關模組

| 模組 | 關係 | 文件 |
|---|---|---|
| `touch_controllers` | `bus_i2c`（FT5x06、FT6336U、GT911）與 `bus_sw_spi`（XPT2046）的主要使用者 | [touch_controllers.md](touch_controllers.md) |
| `io_expanders` | `bus_i2c`（TCA9554、CH422G）的使用者 | [io_expanders.md](io_expanders.md) |
| `bsp` / `board_init` | 協調週邊初始化；bus_drivers 由其間接呼叫 | [bsp_board_initialization.md](bsp_board_initialization.md) |

---

## 檔案結構

```
hardware/common/drivers/
├── bus_i2c/
│   ├── bus_i2c.h          # Public API: bus_i2c_init(), bus_i2c_deinit()
│   └── bus_i2c.c          # Implementation with s_installed[] dedup guard
└── bus_sw_spi/
    ├── bus_sw_spi.h        # Public API + bus_sw_spi_config_t struct
    └── bus_sw_spi.c        # Bit-bang GPIO implementation
```
