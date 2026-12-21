---
title: "IO 扩展器模块"
---

# IO 扩展器模块

## 簡介

`io_expanders` 模块為受支持开發板家族中使用的两款 I²C GPIO 扩展器 IC 提供了轻量、与板子无关的 C 驱动程序：**CH422G** 与 **TCA9554**。這两款芯片解决的是 ESP32 的一个根本性限制——可直接存取的 GPIO 引脚数量往往太少，无法同时连接显示控制器、触摸控制器、SD 卡、蜂鸣器以及其他板载电路。這些板子并不使用通用 GPIO，而是将部分信号（背光使能、触摸复位、SD 卡选择、LCD 复位）经由 I²C 扩展器路由，无论它控制多少路信号，都只需要两条共用的总线线路。

此模块完全位于 `hardware/common/drivers/` 之下，并由所有实例化它的板子共用。它并不知道自己运行在哪一块板子上——所有与板子相关的策略（哪些引脚是输入、初始输出状态应為何、使用哪个 I²C 端口）都是由板子的 BSP 层所提供的配置结构注入的。

---

## 架构与在系统中的位置

IO 扩展器位于 I²C 总线驱动的正上方，且仅由板子的 BSP 初始化代码使用。应用程序层与 LVGL 都无法直接存取它們。

```mermaid
graph TD
    subgraph Application["應用層（核心 1）"]
        LVGL["LVGL / UIManager"]
    end

    subgraph BSP["開發板支援套件（BSP）"]
        board_init["board_init.c\n（與開發板相關）"]
        bsp_accessFs["bsp_accessFs / bsp_releaseFs"]
    end

    subgraph IO_Expanders["IO 擴展器模組\nhardware/common/drivers/"]
        CH422G["io_ch422g\n（僅輸出、雙位址）"]
        TCA9554["io_tca9554\n（雙向、暫存器偏移）"]
    end

    subgraph Bus["匯流排驅動程式"]
        I2C["bus_i2c\n（共用 I²C 匯流排）"]
    end

    subgraph HW["實體硬體"]
        CH422G_HW["CH422G 晶片\nEXIO0-7 推挽輸出"]
        TCA9554_HW["TCA9554 IC\n8 位元雙向埠"]
        SD["SD 卡 CS"]
        BL["背光啟用"]
        TR["觸控重置"]
        LR["LCD 重置"]
    end

    LVGL -->|"lv_display_flush_ready()"| board_init
    board_init -->|"開機時設定一次"| CH422G
    board_init -->|"開機時設定一次"| TCA9554
    bsp_accessFs -->|"可選的 SD CS 切換"| CH422G
    CH422G -->|"i2c_master_write_to_device()"| I2C
    TCA9554 -->|"i2c_master_write_read_device()"| I2C
    I2C --> CH422G_HW
    I2C --> TCA9554_HW
    CH422G_HW --> SD
    CH422G_HW --> BL
    CH422G_HW --> TR
    TCA9554_HW --> BL
    TCA9554_HW --> TR
    TCA9554_HW --> LR
```

### 關鍵設計限制

| 限制 | 影響 |
|---|---|
| I²C 逾時固定為 **50 ms** | 時間足夠短，可避免在 flush 週期期間阻塞 Core 1 上的 LVGL 輪詢 |
| **不進行動態配置** | 兩個驅動程式都僅使用檔案範圍的靜態變數——在已碎片化的堆積上仍然安全 |
| **每種晶片類型為單例** | 每個驅動程式只管理一個裝置執行個體；需要兩顆相同類型擴充器的開發板必須改用其他驅動程式，或擴充其狀態 |
| **所有函式皆為 C** | 標頭檔以 `extern "C"` 包裹，因此以 C++ 撰寫的 BSP 程式碼可以包含它們，而不會有名稱修飾（mangling）問題 |

---

## 元件說明

### CH422G — 僅輸出擴充器

**檔案：** `hardware/common/drivers/io_ch422g/io_ch422g.c` · `io_ch422g.h` · `io_ch422g_config.h`

CH422G 是一顆 8 位元 I²C GPIO 擴充器，其位址模型相當特殊：它並非採用單一 I²C 裝置位址搭配暫存器選擇位元組的方式，而是讓每個功能暫存器都擁有自己**固定的匯流排位址**：

| 暫存器 | I²C 位址 | 用途 |
|---|---|---|
| 系統／模式 | `0x24` | 寫入 `0x01` 以啟用 EXIO0–7 的推挽輸出模式 |
| 輸出資料 | `0x38` | EXIO0–7 的逐位元輸出值 |

這表示該晶片**僅支援輸出**——沒有可讀取的輸入暫存器，且方向無法由應用程式設定。驅動程式反映了這項限制，因此只提供 `io_ch422g_write_output_pins()`。

**開發板用途：** `esp32s3_8048_touch_lcd_7`  
在該開發板上，SD 卡的晶片選擇訊號（`SD_CS`）並未連接到任何 ESP32 GPIO，而是改由 CH422G 的 EXIO3 路由。由於 SPI2_HOST 匯流排上沒有其他裝置，`SD_CS` 只在開機時被拉低一次，之後不需要在每次傳輸時翻轉。

### TCA9554 — 雙向擴充器

**檔案：** `hardware/common/drivers/io_tca9554/io_tca9554.c` · `io_tca9554.h` · `io_tca9554_config.h`

TCA9554 是標準的 8 位元 I²C GPIO 擴充器，採用慣例的暫存器偏移模型：所有暫存器都透過**單一裝置位址**存取，並在每次傳輸前加上暫存器選擇位元組。

| 暫存器 | 偏移量 | 用途 |
|---|---|---|
| 輸入埠 | `0x00` | 讀取所有接腳目前的邏輯狀態（繞過輸出鎖存器） |
| 輸出埠 | `0x01` | 鎖存在已設定為輸出的接腳上輸出的值 |
| 極性反相 | `0x02` | 逐位元：`1` = 反轉回報的輸入狀態 |
| 組態 | `0x03` | 逐位元方向：`1` = 輸入，`0` = 輸出 |

驅動程式支援**位址探查**：開發板最多可提供三個候選位址（`io_tca9554_config_t` 中以零結尾的陣列）。在 `io_tca9554_configure()` 期間，驅動程式會走訪該串列，並停在第一個對組態暫存器寫入回應 ACK 的位址。這可相容於不同版本間硬體位址接腳（`A0`–`A2`）接法可能不同的開發板。

**開發板用途：** `esp32s3_hmi43v3`  
在該開發板上，顯示器背光致能線與觸控重設線都透過 TCA9554 路由，因此必須在顯示器驅動程式與觸控控制器*之前*先初始化這顆擴充器。

---

## 組態結構

### `io_ch422g_config_t`

```c
typedef struct {
    i2c_port_t i2c_port;    // I²C port number (I2C_NUM_0 or I2C_NUM_1)
    int i2c_clk_speed;      // I²C clock speed in Hz (typically 400000)
    uint8_t initial_output; // Per-bit initial state of EXIO0–7
} io_ch422g_config_t;
```

`i2c_clk_speed` 會儲存在組態中，但目前的驅動程式本身並不會呼叫 `i2c_param_config()`——它假設總線已由 `bus_i2c` 驅動程式完成初始化。保留此欄位是為了文件完整性，以及與其他驅動程式組態的一致性。

### `io_tca9554_config_t`

```c
typedef struct {
    uint8_t i2c_addr[3];    // Candidate addresses, 0-terminated (e.g. {0x20, 0x21, 0})
    i2c_port_t i2c_port;    // I²C port number
    int i2c_clk_speed;      // I²C clock speed in Hz
    uint8_t direction_mask; // Per-bit: 1 = input, 0 = output
    uint8_t initial_output; // Initial value written to the output port
} io_tca9554_config_t;
```

`direction_mask` 與 `initial_output` 是純板級原則——驅動程式不會假設任何預設值。`direction_mask` 為 `0xFF` 時所有引腳皆為輸入；`0x00` 時所有引腳皆為輸出。

---

## API 參考

### CH422G API

#### `io_ch422g_configure()`

```c
esp_err_t io_ch422g_configure(const io_ch422g_config_t *config);
```

初始化 CH422G。執行兩次 I²C 寫入：
1. `0x01` → 系統暫存器（`0x24`）——選取推挽輸出模式。
2. `config->initial_output` → 輸出暫存器（`0x38`）——設定接腳的初始狀態。

可安全地多次呼叫；後續的呼叫會立即回傳 `ESP_OK`，而不會重新初始化。

| 參數 | 說明 |
|---|---|
| `config` | 指向已填妥的 `io_ch422g_config_t` 的指標。不可為 `NULL`。 |

**傳回值：**成功時回傳 `ESP_OK`；若 `config` 為 `NULL` 則回傳 `ESP_ERR_INVALID_ARG`；若匯流排交易失敗則回傳 I²C 錯誤碼。

---

#### `io_ch422g_write_output_pins()`

```c
esp_err_t io_ch422g_write_output_pins(uint8_t pin_val);
```

將 `pin_val` 寫入 EXIO0–7 輸出暫存器（I²C 位址 `0x38`）。Bit 0 對應 EXIO0，bit 7 對應 EXIO7。必須只在 `io_ch422g_configure()` 之後呼叫。

**傳回值：** 成功時為 `ESP_OK`；未初始化時為 `ESP_ERR_INVALID_STATE`；其他情況為 I²C 錯誤。

---

#### `io_ch422g_deinit()`

```c
void io_ch422g_deinit(void);
```

清除內部的初始化旗標。不會寫入硬體。在此呼叫之後，所有會檢查初始化狀態的 API 函式都會傳回 `ESP_ERR_INVALID_STATE`，直到再次呼叫 `io_ch422g_configure()` 為止。

---

### TCA9554 API

#### `io_tca9554_configure()`

```c
esp_err_t io_tca9554_configure(const io_tca9554_config_t *config);
```

初始化 TCA9554。依序探測 `config->i2c_addr[]` 中的每個位址；第一個對設定暫存器寫入動作回覆 ACK 的位址，將用於所有後續操作。接著將 `config->initial_output` 寫入輸出埠暫存器。

可安全地多次呼叫；後續的呼叫會立即回傳 `ESP_OK`，不會重新探測。

| 參數 | 說明 |
|---|---|
| `config` | 指向已填妥的 `io_tca9554_config_t` 的指標。不可為 `NULL`。 |

**傳回值：** 成功時為 `ESP_OK`；若 `config` 為 `NULL` 則為 `ESP_ERR_INVALID_ARG`；若沒有任何位址回覆 ACK，則為最後一個 I²C 錯誤碼。

---

#### `io_tca9554_set_configuration()`

```c
esp_err_t io_tca9554_set_configuration(uint8_t val);
```

將 `val` 寫入組態暫存器（`0x03`）。每個位元獨立設定方向：`1` = 輸入、`0` = 輸出。初始方向已由 `io_tca9554_configure()` 透過 `config->direction_mask` 套用；只有在需要在執行階段變更方向時，才應呼叫此函式。

**傳回值：** 成功時為 `ESP_OK`；未初始化時為 `ESP_ERR_INVALID_STATE`；其他情況為 I²C 錯誤。

---

#### `io_tca9554_write_output_pins()`

```c
esp_err_t io_tca9554_write_output_pins(uint8_t pin_val);
```

將 `pin_val` 寫入輸出埠暫存器（`0x01`）。此操作只影響設定為輸出的引腳；設定為輸入的引腳會忽略此值。

**回傳值：** 成功時回傳 `ESP_OK`；未初始化時回傳 `ESP_ERR_INVALID_STATE`；其他情況回傳 I²C 錯誤。

---

#### `io_tca9554_read_output_pins()`

```c
esp_err_t io_tca9554_read_output_pins(uint8_t *pin_val);
```

讀取**輸出鎖存暫存器**（`0x01`）的值 — 即最後寫入的值，而非實際引腳狀態。對於不需要外部影子暫存器的讀-改-寫（read-modify-write）序列非常實用。

**傳回值：** 成功時傳回 `ESP_OK`；若尚未初始化或 `pin_val` 為 `NULL` 則傳回 `ESP_ERR_INVALID_STATE`；其他情況為 I²C 錯誤。

---

#### `io_tca9554_read_input_pins()`

```c
esp_err_t io_tca9554_read_input_pins(uint8_t *pin_val);
```

會讀取**輸入埠暫存器**（`0x00`），該暫存器反映每個引腳的實際邏輯位準，與方向設定無關。在設定為輸出的引腳上，讀取的是輸出驅動的狀態；在設定為輸入的引腳上，讀取的是外部訊號位準。

**回傳值：** 成功時回傳 `ESP_OK`；若尚未初始化或 `pin_val` 為 `NULL`，則回傳 `ESP_ERR_INVALID_STATE`；其他情況回傳 I²C 錯誤。

---

#### `io_tca9554_set_polarity_inversion()`

```c
esp_err_t io_tca9554_set_polarity_inversion(uint8_t val);
```

將 `val` 寫入極性反相暫存器（`0x02`）。逐位元：`1` = 對應的輸入接腳在透過 `io_tca9554_read_input_pins()` 回報時為反相。不影響輸出接腳或輸出暫存器。

**傳回值：** 成功時為 `ESP_OK`；未初始化時為 `ESP_ERR_INVALID_STATE`；其他情況為 I²C 錯誤。

---

#### `io_tca9554_deinit()`

```c
void io_tca9554_deinit(void);
```

清除內部位址與已初始化旗標。不會寫入硬體。此呼叫之後，所有 API 函式都會傳回 `ESP_ERR_INVALID_STATE`，直到再次呼叫 `io_tca9554_configure()` 為止。

---

## 初始化流程

### CH422G 初始化

```mermaid
sequenceDiagram
    participant BSP as board_init.c (BSP)
    participant Driver as io_ch422g.c
    participant I2C as ESP-IDF I²C 驅動程式

    BSP->>Driver: io_ch422g_configure(&cfg)
    Driver->>Driver: 檢查 _is_initialized → false
    Driver->>Driver: 儲存 _i2c_port
    Driver->>I2C: i2c_master_write_to_device(0x24, [0x01], 50 ms)
    note over I2C: 系統暫存器：推挽輸出模式
    I2C-->>Driver: ESP_OK
    Driver->>Driver: _is_initialized = true
    Driver->>Driver: io_ch422g_write_output_pins(cfg.initial_output)
    Driver->>I2C: i2c_master_write_to_device(0x38, [initial_output], 50 ms)
    note over I2C: 輸出暫存器：初始引腳狀態
    I2C-->>Driver: ESP_OK
    Driver-->>BSP: ESP_OK
```

### TCA9554 初始化（含位址探測）

```mermaid
sequenceDiagram
    participant BSP as board_init.c（BSP）
    participant Driver as io_tca9554.c
    participant I2C as ESP-IDF I²C 驅動程式

    BSP->>Driver: io_tca9554_configure(&cfg)
    Driver->>Driver: 檢查 _is_initialized → false
    Driver->>Driver: 使用 memcpy 將設定存入靜態的 _config

    loop 在 addr != 0 期間，逐一嘗試每個位址
        Driver->>I2C: i2c_master_write_to_device(addr, [0x03, direction_mask], 50 ms)
        alt 收到 ACK（找到裝置）
            I2C-->>Driver: ESP_OK
            Driver->>Driver: 儲存 _i2c_addr，停止探測
        else NACK（此位址沒有裝置）
            I2C-->>Driver: I²C 錯誤
            Driver->>Driver: 清除 _i2c_addr，嘗試下一個
        end
    end

    alt 沒有任何位址回應
        Driver-->>BSP: 上次 I²C 錯誤
    else 在 _i2c_addr 找到裝置
        Driver->>I2C: i2c_master_write_to_device(_i2c_addr, [0x01, initial_output], 50 ms)
        note over I2C: 輸出暫存器：初始引腳狀態
        I2C-->>Driver: ESP_OK
        Driver->>Driver: _is_initialized = true
        Driver-->>BSP: ESP_OK
    end
```

---

## I²C 通訊模型

這兩種驅動程式使用了根本不同的 I²C 交易模式，反映了兩者不同的晶片架構：

```mermaid
graph LR
    subgraph CH422G_model["CH422G - 雙重固定位址模型"]
        direction TB
        ch_sys["寫入位址 0x24\n→ 僅 mode_byte"]
        ch_out["寫入位址 0x38\n→ 僅 output_byte"]
    end

    subgraph TCA9554_model["TCA9554 - 暫存器偏移模型"]
        direction TB
        tca_wr["寫入位址 A\n→ reg_byte + data_byte"]
        tca_rd["讀取位址 A\n→ 寫入 reg_byte\n   讀取 data_byte"]
    end
```

| 項目 | CH422G | TCA9554 |
|---|---|---|
| 使用的 I²C 位址 | 兩個（`0x24`、`0x38`） | 一個（由候選清單逐一探测） |
| 暫存器選取 | 編碼於目標位址中 | 每筆交易的第一個位元組 |
| 讀取能力 | 無 | 輸入埠與輸出鎖存器 |
| 方向控制 | 固定為僅輸出 | 透過組態暫存器逐位元設定 |
| I²C 交易類型 | 僅 `write_to_device` | `write_to_device` + `write_read_device` |

---

## 資料流：執行階段的引腳寫入

初始化完成後，來自 BSP 層的引腳寫入會走一條最精簡的同步路徑，不會進行任務切換或佇列處理：

```mermaid
flowchart LR
    BSP["BSP caller\ne.g. bsp_accessFs()"] -->|"io_ch422g_write_output_pins(val)"| CHK{"_is_initialized?"}
    CHK -->|否| ERR["return\nESP_ERR_INVALID_STATE"]
    CHK -->|是| I2C_TX["i2c_master_write_to_device()\n50 ms timeout"]
    I2C_TX --> PHY["Physical I²C bus\n(shared with touch, display)"]
    PHY --> IC["擴充 IC"]
    IC --> PIN["GPIO 引腳狀態改變"]
```

50 ms 的逾時時間是刻意設定得很短。若 I²C 匯流排被鎖定或裝置不存在，此呼叫會回傳錯誤，而不會讓 LVGL 任務停滯。

---

## 開發板 × 延伸器對照表

| 開發板 | 延伸器 | 經延伸器路由的訊號 |
|---|---|---|
| `esp32s3_8048_touch_lcd_7` | CH422G | SD_CS（EXIO3 低電位有效）、觸控重置（EXIO2）、LCD 重置（EXIO1）、EXIO5 保持高位 |
| `esp32s3_hmi43v3` | TCA9554 | 背光致能、觸控重置 |

未列出的開發板會透過 ESP32 的 GPIO 直接管理所有必要訊號，不會連結這些驅動程式。

---

## 使用模式（BSP 觀點）

以下說明在開發板的 `board_init.c` 中整合 IO 延伸器的標準順序：

```c
// 1. Initialize the shared I²C bus first (see bus_drivers module)
ret = bus_i2c_init(&i2c_bus_config);
if (ret != ESP_OK) { return ret; }

// 2. Configure the expander (CH422G example)
io_ch422g_config_t ch422g_cfg = {
    .i2c_port       = I2C_PORT_IDX,
    .i2c_clk_speed  = I2C_FREQ_HZ,
    .initial_output = CH422G_INITIAL_OUTPUT,  // board-specific constant
};
ret = io_ch422g_configure(&ch422g_cfg);
if (ret != ESP_OK) {
    esp3d_log_e("CH422G IO expander initialization failed: %d", ret);
    return ret;
}

// 3. Initialize display and touch drivers that depend on expander pins
ret = init_lvgl();
// ...
```

**排序限制：** IO 擴充器必須在任何依賴其所控制腳位的驅動程式之前完成設定。在 `esp32s3_hmi43v3` 上，TCA9554 必須在顯示器與觸控控制器兩者之前初始化，因為兩者都依賴由擴充器控制的訊號（背光、觸控重置）。

---

## 設計說明

### 為什麼採用靜態單例？

兩個驅動程式都將所有狀態儲存在檔案層級的靜態變數中（`_is_initialized`、`_i2c_port`、`_config`、`_i2c_addr`）。在記憶體受限且堆積容易碎片的 ESP32 上，於驅動程式初始化路徑中避免使用 `malloc()`，可以以犧牲彈性為代價，消除一整類的配置失敗問題。硬體本身即是單例——每塊電路板上最多只有一顆 CH422G 與一顆 TCA9554。關於促使整個程式碼庫採用此模式的通用堆積限制，請參閱 [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)。

### 為什麼不支援中斷？

TCA9554 有一個 `INT` 輸出，在任何輸入腳位狀態改變時會變為低電位；而 CH422G 則完全沒有中斷輸出。目前尚未接上中斷驅動的讀取，原因如下：
- 使用這些擴充器的電路板並未將 `INT` 線連接到 ESP32 的 GPIO。
- 經過擴充器的訊號（背光、重置、SD CS）屬於唯寫，或是輪詢頻率極低，以定期檢查的方式即可應付。

若未來加入中斷驅動的輸入讀取，`io_tca9554_read_input_pins()` 已經存在，可由 GPIO ISR 所觸發的延遲任務中呼叫——但 I²C 交易本身絕對不可在 ISR 內執行。

### I²C 逾時與 LVGL 安全性

50 ms 的逾時（`I2C_TIMEOUT_MS`）可防止在擴充器沒有回應時，讓呼叫端 indefinitely 阻塞。由於 `board_init()` 在 LVGL 任務啟動之前執行，而執行時期的寫入操作（例如 `bsp_accessFs`）可能由任何脈絡觸發，因此有上限的逾時至關重要。50 ms 遠高於 100–400 kHz 下 I²C 交易的最壞情況所需時間，但又足夠短，不會影響 UI 的回應速度——UI 回應速度要求 flush 回呼必須在一個訊框週期內完成（60 Hz 下約為 16 ms）。

---

## 相關模組

| 模組 | 關係 |
|---|---|
| [bsp.md](bsp.md) | BSP 層，在 `board_init()` 期間建立並設定 IO 擴充器 |
| [bus_drivers.md](bus_drivers.md) | 提供兩個擴充器驅動程式所共用的 I²C 匯流排（`bus_i2c`）——必須在任何擴充器呼叫之前完成初始化 |
| [bsp_touch_controllers.md](bsp_touch_controllers.md) | 觸控驅動程式（FT5x06、GT911）共用同一條 I²C 匯流排，且可能依賴由擴充器控制的重置線 |
| [bsp_display_drivers_i80.md](bsp_display_drivers_i80.md) | I80 顯示器驅動程式在面板初始化之前，可能需要由擴充器控制的重置／背光線 |
