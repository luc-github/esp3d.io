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

兩個驅動程式都遵循相同的生命週期模式：

1. BSP 會在 `board_init` 期間呼叫一次 `*_configure()`。
2. BSP（或顯示／觸控初始化程式碼）會在執行階段依需要呼叫寫入／讀取函式。
3. `*_deinit()` 會將驅動程式標記為未初始化；I2C 匯流排本身則由 [`bsp_bus_drivers`](bsp_bus_drivers.md) 另行管理。

---

## 元件說明

### CH422G Driver

**Files:**
- `hardware/common/drivers/io_ch422g/io_ch422g.c`
- `hardware/common/drivers/io_ch422g/io_ch422g_config.h`

CH422G 是純**僅輸出**的 IO 擴充器（EXIO0–EXIO7、推挽輸出），其 I2C 定址模型相當非傳統：它不是使用單一裝置位址搭配暫存器選擇位元組，而是將每個暫存器對應到**各自獨立且固定的 I2C 匯流排位址**。這表示：

| 暫存器 | 固定 I2C 位址 | 用途 |
|---|---|---|
| 系統／模式 | `0x24` | 將 EXIO0-7 設為推挽輸出模式（寫入 `0x01`） |
| 輸出資料 | `0x38` | 驅動 EXIO0-7 為高／低電位（一個位元組，每個引腳一個位元） |

驅動程式會維護單例狀態（`_is_initialized`、`_i2c_port`），因此可從 BSP 中的任何位置呼叫，而無需傳遞控制代碼。

#### 設定結構 — `io_ch422g_config_t`

| 欄位 | 類型 | 說明 |
|---|---|---|
| `i2c_port` | `i2c_port_t` | ESP-IDF I2C 連接埠（`I2C_NUM_0` 或 `I2C_NUM_1`） |
| `i2c_clk_speed` | `int` | I2C 時鐘頻率（Hz） |
| `initial_output` | `uint8_t` | 初始化時寫入 EXIO0-7 的位元遮罩 |

#### Public API

| 函式 | 傳回值 | 說明 |
|---|---|---|
| `io_ch422g_configure(const io_ch422g_config_t *config)` | `esp_err_t` | 將晶片設為輸出模式並寫入初始輸出值。在任何寫入之前必須呼叫一次。 |
| `io_ch422g_write_output_pins(uint8_t pin_val)` | `esp_err_t` | 同時寫入全部 8 個輸出位元。 |
| `io_ch422g_deinit(void)` | `void` | 重設已初始化旗標；不會動到 I2C 匯流排。 |

> **注意：** I2C 位址 `0x24` 與 `0x38` 是驅動程式內硬編碼的常數——它們由晶片定義，而非由開發板決定。只有 `initial_output` 與埠設定來自開發板 BSP。

---

### TCA9554 Driver

**Files:**
- `hardware/common/drivers/io_tca9554/io_tca9554.c`
- `hardware/common/drivers/io_tca9554/io_tca9554_config.h`

TCA9554 是一顆功能完整的**8 位元雙向** IO 擴充器，採用標準的 I2C 模型：單一裝置位址加上暫存器偏移位元組。它支援逐引腳方向控制、極性反相，以及讀取與寫入操作。

#### 暫存器對應

| 暫存器 | 偏移量 | 說明 |
|---|---|---|
| 輸入埠 | `0x00` | 讀取每個引腳的實際邏輯位準（與方向無關） |
| 輸出埠 | `0x01` | 設定已設為輸出之引腳的輸出鎖存器 |
| 極性反相 | `0x02` | 反相輸入讀取時所看到的極性（1 = 該位元反相） |
| 組態 | `0x03` | 引腳方向：1 = 輸入，0 = 輸出 |

由於晶片的 I2C 位址是由硬體位址引腳（A0、A1、A2）所設定，驅動程式支援**位址自動探索**：開發板 BSP 會在 `i2c_addr[]` 中提供最多三個候選位址；驅動程式會在設定時逐一探測，並使用第一個成功回應的位址。

#### 設定結構 — `io_tca9554_config_t`

| 欄位 | 類型 | 說明 |
|---|---|---|
| `i2c_addr[3]` | `uint8_t[]` | 候選 I2C 位址，以零結尾 |
| `i2c_port` | `i2c_port_t` | ESP-IDF I2C port |
| `i2c_clk_speed` | `int` | I2C 時脈頻率（Hz） |
| `direction_mask` | `uint8_t` | 逐位元方向（1 = 輸入，0 = 輸出） |
| `initial_output` | `uint8_t` | 設定時寫入的初始輸出鎖存值 |

#### Public API

| 函式 | 傳回值 | 說明 |
|---|---|---|
| `io_tca9554_configure(const io_tca9554_config_t *config)` | `esp_err_t` | 探測候選位址、設定方向，並寫入初始輸出。 |
| `io_tca9554_deinit(void)` | `void` | 重設狀態旗標；不會觸碰 I2C 匯流排。 |
| `io_tca9554_set_configuration(uint8_t val)` | `esp_err_t` | 在執行階段更新方向暫存器（每位元 1 = 輸入，0 = 輸出）。 |
| `io_tca9554_write_output_pins(uint8_t pin_val)` | `esp_err_t` | 透過 Output Port 暫存器同時寫入全部 8 個輸出位元。 |
| `io_tca9554_read_output_pins(uint8_t *pin_val)` | `esp_err_t` | 讀回輸出鎖存暫存器（而非實際的引腳電位）。 |
| `io_tca9554_read_input_pins(uint8_t *pin_val)` | `esp_err_t` | 透過輸入埠暫存器讀取所有 8 個腳位的實際邏輯位準。 |
| `io_tca9554_set_polarity_inversion(uint8_t val)` | `esp_err_t` | 設定極性反相暫存器（1 = 逐位元反相）。 |

---

## 驅動程式比較

| Feature | CH422G | TCA9554 |
|---|---|---|
| 腳位數 | 8 (EXIO0-7) | 8 (P0-P7) |
| 方向 | 僅輸出 | 可逐位元設定 |
| I2C 位址配置 | 每個暫存器有兩個獨立的固定匯流排位址 | 單一裝置位址＋暫存器偏移位元組 |
| 位址探測 | 不需要（由晶片固定） | 是 — 最多掃描 3 個候選位址 |
| 輸入讀取 | 否 | 是（`io_tca9554_read_input_pins`） |
| 輸出鎖存回讀 | 否 | 是（`io_tca9554_read_output_pins`） |
| 極性反相 | 否 | 是（`io_tca9554_set_polarity_inversion`） |
| 執行期方向變更 | 否 | 是（`io_tca9554_set_configuration`） |
| I2C 逾時防護 | 50 ms | 50 ms |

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
兩個驅動程式都使用模組層級的靜態狀態（`_is_initialized`、`_i2c_port`/`_config`、`_i2c_addr`）。這表示每次建置時，每種晶片類型只能有一個作用中的實體。這是刻意設計的選擇，目的是避免在記憶體受限的 ESP32 上進行堆積配置 — 請參閱 `CLAUDE.md` 的記憶體限制說明。

### I2C Timeout
兩個驅動程式都將 I2C 逾時時間硬編碼為 50 ms（`I2C_TIMEOUT_MS 50`）。這是刻意設定得很短，以避免阻塞在 Core 1 上運行的 LVGL 任務。原始碼中的註解明確指出：*"keep short to avoid blocking LVGL polling"*。I2C 總線初始化請參見 [`bsp_bus_drivers`](bsp_bus_drivers.md)。

### 錯誤傳遞
所有公開函式都會回傳 `esp_err_t`。每個寫入／讀取函式都含有防止在初始化前就使用的檢查——若驅動程式尚未完成設定，會立即回傳 `ESP_ERR_INVALID_STATE`。設定過程中的失敗會以 `esp3d_log_e()` 記錄，並向上回傳至 `board_init`。

### CH422G 定址特殊性
CH422G 的 I2C 通訊協定中沒有暫存器位址位元組。每個暫存器都是匯流上一個獨立的 I2C 裝置位址。寫入晶片時，只會傳送**單一資料位元組**（前面沒有暫存器位址位元組）。這與 TCA9554 及大多數其他 I2C 週邊裝置所使用的慣例模式恰好相反。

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
