---
title: "BSP IO 擴充器"
---

# BSP IO 擴充器

## 簡介

`bsp_io_expanders` 模組提供輕量、與開發板無關的 I2C IO 擴充器驅動程式，供硬體抽象層（HAL）使用。目前涵蓋兩款晶片——**CH422G** 與 **TCA9554**——兩者都能透過 I2C 匯流排擴充可用的 GPIO 線路數量。這些驅動程式在所有支援的開發板變體之間共用，並位於 `hardware/common/drivers/` 之下。

當 ESP32 或 ESP32-S3 沒有足夠的原生 GPIO 引腳可用來驅動螢幕背光訊號、重置線、致動引腳或其他板級控制訊號時，就會使用 IO 擴充器。[`bsp_bsp_board_initialization`](bsp_bsp_board_initialization.md) 中的開發板專屬 BSP 程式碼會在開機時實例化並設定這些驅動程式；它們位於 [`bsp_bus_drivers`](bsp_bus_drivers.md) 所提供的 I2C 匯流排之上。

---

## 架構總覽

```mermaid
graph TD
    subgraph HAL["硬體抽象層"]
        subgraph BSP["開發板支援套件"]
            BOARD_INIT["bsp_board_initialization\n(board_init)"]
        end

        subgraph IO_EXP["bsp_io_expanders（本模組）"]
            CH422G["CH422G 驅動程式\nio_ch422g.c\nio_ch422g_config.h"]
            TCA9554["TCA9554 驅動程式\nio_tca9554.c\nio_tca9554_config.h"]
        end

        subgraph BUS["bsp_bus_drivers"]
            I2C["bus_i2c\n(ESP-IDF i2c 驅動程式)"]
        end
    end

    BOARD_INIT -->|"io_ch422g_configure()"| CH422G
    BOARD_INIT -->|"io_tca9554_configure()"| TCA9554
    CH422G -->|"i2c_master_write_to_device()"| I2C
    TCA9554 -->|"i2c_master_write_to_device()\ni2c_master_write_read_device()"| I2C
    I2C -->|"I2C 匯流排交易"| HW["實體 IO 擴充器晶片"]
```

Both drivers follow the same lifecycle pattern:

1. The BSP calls `*_configure()` once during `board_init`.
2. The BSP (or display/touch initialization code) calls write/read functions as needed at runtime.
3. `*_deinit()` marks the driver as uninitialised; the I2C bus itself is managed separately by [`bsp_bus_drivers`](bsp_bus_drivers.md).

---

## 元件說明

### CH422G Driver

**Files:**
- `hardware/common/drivers/io_ch422g/io_ch422g.c`
- `hardware/common/drivers/io_ch422g/io_ch422g_config.h`

The CH422G is a pure **output-only** IO expander (EXIO0–EXIO7, push-pull) with an unconventional I2C addressing model: instead of a single device address combined with a register-select byte, the chip exposes each register as a **distinct, fixed I2C bus address**. This means:

| Register | Fixed I2C Address | Purpose |
|---|---|---|
| System/Mode | `0x24` | Set EXIO0-7 to push-pull output mode (write `0x01`) |
| Output data | `0x38` | Drive EXIO0-7 high/low (one byte, one bit per pin) |

The driver maintains a singleton state (`_is_initialized`, `_i2c_port`) so it can be called from anywhere in the BSP without passing a handle.

#### 設定結構 — `io_ch422g_config_t`

| Field | Type | Description |
|---|---|---|
| `i2c_port` | `i2c_port_t` | ESP-IDF I2C port (`I2C_NUM_0` or `I2C_NUM_1`) |
| `i2c_clk_speed` | `int` | I2C clock frequency in Hz |
| `initial_output` | `uint8_t` | Bit-mask written to EXIO0-7 at init time |

#### Public API

| Function | Returns | Description |
|---|---|---|
| `io_ch422g_configure(const io_ch422g_config_t *config)` | `esp_err_t` | Puts chip in output mode and writes the initial output value. Must be called once before any write. |
| `io_ch422g_write_output_pins(uint8_t pin_val)` | `esp_err_t` | Writes all 8 output bits simultaneously. |
| `io_ch422g_deinit(void)` | `void` | Resets the initialized flag; does not touch the I2C bus. |

> **Note:** The I2C addresses `0x24` and `0x38` are hardcoded constants inside the driver — they are chip-defined, not board policy. Only `initial_output` and port settings come from the board BSP.

---

### TCA9554 Driver

**Files:**
- `hardware/common/drivers/io_tca9554/io_tca9554.c`
- `hardware/common/drivers/io_tca9554/io_tca9554_config.h`

The TCA9554 is a full-featured **8-bit bidirectional** IO expander using a conventional I2C model: a single device address with a register-offset byte. It supports per-pin direction control, polarity inversion, and both read and write operations.

#### 暫存器對應

| Register | Offset | Description |
|---|---|---|
| Input Port | `0x00` | Reads the actual logic level on each pin (regardless of direction) |
| Output Port | `0x01` | Sets the output latch for output-configured pins |
| Polarity Inversion | `0x02` | Inverts the polarity seen on input reads (1 = inverted per bit) |
| Configuration | `0x03` | Pin direction: 1 = input, 0 = output |

Because the chip's I2C address is set by hardware address pins (A0, A1, A2), the driver supports **address auto-discovery**: the board BSP supplies up to three candidate addresses in `i2c_addr[]`; the driver probes each one at configure time and uses the first that responds successfully.

#### 設定結構 — `io_tca9554_config_t`

| Field | Type | Description |
|---|---|---|
| `i2c_addr[3]` | `uint8_t[]` | Candidate I2C addresses, zero-terminated |
| `i2c_port` | `i2c_port_t` | ESP-IDF I2C port |
| `i2c_clk_speed` | `int` | I2C clock frequency in Hz |
| `direction_mask` | `uint8_t` | Per-bit direction (1 = input, 0 = output) |
| `initial_output` | `uint8_t` | Initial output latch value written at configure time |

#### Public API

| Function | Returns | Description |
|---|---|---|
| `io_tca9554_configure(const io_tca9554_config_t *config)` | `esp_err_t` | Probes candidate addresses, sets direction, writes initial output. |
| `io_tca9554_deinit(void)` | `void` | Resets state flags; does not touch the I2C bus. |
| `io_tca9554_set_configuration(uint8_t val)` | `esp_err_t` | Updates the direction register at runtime (1=input, 0=output per bit). |
| `io_tca9554_write_output_pins(uint8_t pin_val)` | `esp_err_t` | Writes all 8 output bits simultaneously via the Output Port register. |
| `io_tca9554_read_output_pins(uint8_t *pin_val)` | `esp_err_t` | Reads back the output latch register (not the live pin level). |
| `io_tca9554_read_input_pins(uint8_t *pin_val)` | `esp_err_t` | Reads the actual logic level on all 8 pins via the Input Port register. |
| `io_tca9554_set_polarity_inversion(uint8_t val)` | `esp_err_t` | Sets the polarity inversion register (1 = invert per bit). |

---

## 驅動程式比較

| Feature | CH422G | TCA9554 |
|---|---|---|
| Pin count | 8 (EXIO0-7) | 8 (P0-P7) |
| Direction | Output-only | Per-bit configurable |
| I2C address scheme | Two separate fixed bus addresses per register | Single device address + register offset byte |
| Address probing | Not needed (fixed by chip) | Yes — up to 3 candidate addresses scanned |
| Input read | No | Yes (`io_tca9554_read_input_pins`) |
| Output latch read-back | No | Yes (`io_tca9554_read_output_pins`) |
| Polarity inversion | No | Yes (`io_tca9554_set_polarity_inversion`) |
| Runtime direction change | No | Yes (`io_tca9554_set_configuration`) |
| I2C timeout guard | 50 ms | 50 ms |

---

## 資料流

### 初始化順序

```mermaid
sequenceDiagram
    participant BSP as board_init (BSP)
    participant DRV as IO 擴展器驅動程式
    participant I2C as ESP-IDF I2C
    participant CHIP as 實體晶片

    BSP->>DRV: *_configure(&config)
    DRV->>I2C: 寫入模式／方向暫存器
    I2C->>CHIP: I2C 傳輸
    CHIP-->>I2C: ACK
    I2C-->>DRV: ESP_OK
    DRV->>I2C: 寫入初始輸出暫存器
    I2C->>CHIP: I2C 傳輸
    CHIP-->>I2C: ACK
    I2C-->>DRV: ESP_OK
    DRV-->>BSP: ESP_OK (_is_initialized = true)
```

### 執行期寫入（兩種驅動程式）

```mermaid
sequenceDiagram
    participant BSP as 呼叫端（BSP / 顯示器初始化）
    participant DRV as IO 擴充器驅動程式
    participant I2C as ESP-IDF I2C
    participant CHIP as 實體晶片

    BSP->>DRV: *_write_output_pins(val)
    DRV->>DRV: 防護檢查：確認 _is_initialized
    DRV->>I2C: i2c_master_write_to_device(port, addr, &val, 1, timeout)
    I2C->>CHIP: I2C 寫入交易
    CHIP-->>I2C: ACK
    I2C-->>DRV: ESP_OK
    DRV-->>BSP: ESP_OK
```

### 執行期讀取（僅限 TCA9554）

```mermaid
sequenceDiagram
    participant BSP as 呼叫端（BSP）
    participant DRV as TCA9554 驅動程式
    participant I2C as ESP-IDF I2C
    participant CHIP as TCA9554 晶片

    BSP->>DRV: io_tca9554_read_input_pins(&pin_val)
    DRV->>DRV: 前置檢查：_is_initialized + pin_val != NULL
    DRV->>I2C: i2c_master_write_read_device(port, addr, &reg, 1, &data, 1, timeout)
    I2C->>CHIP: 寫入暫存器位址位元組（0x00）
    CHIP-->>I2C: 資料位元組（接腳狀態）+ ACK
    I2C-->>DRV: data 中有 1 個位元組
    DRV-->>BSP: ESP_OK + *pin_val 已填入
```

---

## TCA9554 位址探索流程

```mermaid
flowchart TD
    A["已呼叫 io_tca9554_configure()"] --> B["將設定複製到靜態的 _config"]
    B --> C["i = 0, probe_ret = ESP_FAIL"]
    C --> D{"i2c_addr[i] != 0\n且 i < 3？"}
    D -->|否| E["找不到裝置"]
    E --> F["回傳 probe_ret\n(ESP_ERR_*)"]
    D -->|是| G["設定 _i2c_addr = i2c_addr[i]"]
    G --> H["寫入 CONFIGURATION_REG\n並帶入 direction_mask"]
    H --> I{"ESP_OK？"}
    I -->|否| J["_i2c_addr = 0, i++"]
    J --> D
    I -->|是| K["已確認該位址上的裝置"]
    K --> L["寫入 OUTPUT_PORT_REG\n並帶入 initial_output"]
    L --> M["_is_initialized = true"]
    M --> N["回傳 ESP_OK"]
```

---

## 實作注意事項

### 單例模式
Both drivers use module-level static state (`_is_initialized`, `_i2c_port`/`_config`, `_i2c_addr`). This means only one instance of each chip type can be active per build. This is a deliberate design choice to avoid heap allocation on the memory-constrained ESP32 — see `CLAUDE.md` memory constraints.

### I2C Timeout
Both drivers hardcode a 50 ms I2C timeout (`I2C_TIMEOUT_MS 50`). This is intentionally short to avoid blocking the LVGL task running on Core 1. The comment in the source files explicitly states: *"keep short to avoid blocking LVGL polling"*. See [`bsp_bus_drivers`](bsp_bus_drivers.md) for I2C bus initialization.

### 錯誤傳遞
All public functions return `esp_err_t`. Guard-against-use-before-init checks are present in every write/read function — they return `ESP_ERR_INVALID_STATE` immediately if the driver has not been configured. Failures during configure are logged with `esp3d_log_e()` and propagated back to `board_init`.

### CH422G 定址特殊性
The CH422G has no register-address byte in its I2C protocol. Each register is a separate I2C device address on the bus. When writing to the chip, only a **single data byte** is sent (no preceding register-address byte). This is the opposite of the conventional pattern used by TCA9554 and most other I2C peripherals.

---

## Dependencies

```mermaid
graph TD
    IO_EXP["bsp_io_expanders"] --> BUS["bsp_bus_drivers\n(bus_i2c)"]
    IO_EXP --> LOG["esp3d_log\n(記錄巨集)"]
    IO_EXP --> ESPIDF["ESP-IDF\ndriver/i2c.h"]
    BOARD["bsp_bsp_board_initialization"] --> IO_EXP
```

| 相依項目 | 角色 |
|---|---|
| [`bsp_bus_drivers`](bsp_bus_drivers.md) | 提供所有交易中使用、已完成初始化的 `i2c_port_t`。在呼叫任何 `*_configure()` 函式之前，**必須**先初始化 I2C 匯流排。 |
| `esp3d_log` | 透過 `esp3d_log()` 與 `esp3d_log_e()` 巨集進行診斷記錄 |
| ESP-IDF `driver/i2c.h` | `i2c_master_write_to_device`、`i2c_master_write_read_device` |

這些驅動程式**不會**自行初始化 I2C 匯流排。BSP 必須負責在呼叫 `io_ch422g_configure()` 或 `io_tca9554_configure()` 之前，先呼叫 I2C 匯流排的初始化。

---

## 相關模組

| 模組 | 關係 |
|---|---|
| [`bsp_bus_drivers`](bsp_bus_drivers.md) | 提供 IO 擴充器、觸控控制器與其他週邊裝置共用的底層 I2C 匯流排 |
| [`bsp_bsp_board_initialization`](bsp_bsp_board_initialization.md) | 在開機時呼叫 `*_configure()`；管理 IO 擴充器實體的生命週期 |
| [`bsp_touch_controllers`](bsp_touch_controllers.md) | 觸控控制器（FT5x06、GT911）與 IO 擴充器共用同一條 I2C 匯流排 |
| [`bsp`](bsp.md) | 上層 BSP 模組，彙整 HAL 中所有的硬體驅動程式 |
