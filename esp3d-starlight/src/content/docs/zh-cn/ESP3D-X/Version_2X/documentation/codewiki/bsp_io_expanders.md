---
title: "BSP IO 扩展器"
---

# BSP IO 扩展器

## 简介

`bsp_io_expanders` 模块提供了轻量、与开发板无关的 I2C IO 扩展器驱动，供硬件抽象层（HAL）使用。目前它覆盖两款芯片——**CH422G** 和 **TCA9554**——两者都能通过 I2C 总线扩展可用的 GPIO 引脚数量。这些驱动在所有受支持的开发板变体之间共享，位于 `hardware/common/drivers/` 目录下。

当 ESP32 或 ESP32-S3 没有足够的原生 GPIO 引脚来驱动显示屏背光信号、复位线、使能引脚或其他板级控制信号时，就会使用 IO 扩展器。[`bsp_bsp_board_initialization`](bsp_bsp_board_initialization.md) 中与具体开发板相关的 BSP 代码会在启动时实例化并配置这些驱动；它们构建在 [`bsp_bus_drivers`](bsp_bus_drivers.md) 提供的 I2C 总线之上。

---

## 架构概述

```mermaid
graph TD
    subgraph HAL["硬件抽象层"]
        subgraph BSP["板级支持包"]
            BOARD_INIT["bsp_board_initialization\n(board_init)"]
        end

        subgraph IO_EXP["bsp_io_expanders（本模块）"]
            CH422G["CH422G 驱动\nio_ch422g.c\nio_ch422g_config.h"]
            TCA9554["TCA9554 驱动\nio_tca9554.c\nio_tca9554_config.h"]
        end

        subgraph BUS["bsp_bus_drivers"]
            I2C["bus_i2c\n(ESP-IDF i2c 驱动)"]
        end
    end

    BOARD_INIT -->|"io_ch422g_configure()"| CH422G
    BOARD_INIT -->|"io_tca9554_configure()"| TCA9554
    CH422G -->|"i2c_master_write_to_device()"| I2C
    TCA9554 -->|"i2c_master_write_to_device()\ni2c_master_write_read_device()"| I2C
    I2C -->|"I2C 总线事务"| HW["物理 IO 扩展芯片"]
```

两个驱动遵循相同的生命周期模式：

1. BSP 在 `board_init` 期间调用一次 `*_configure()`。
2. BSP（或显示/触摸初始化代码）在运行时按需调用写入/读取函数。
3. `*_deinit()` 将驱动标记为未初始化；I2C 总线本身由 [`bsp_bus_drivers`](bsp_bus_drivers.md) 单独管理。

---

## 组件说明

### CH422G 驱动

**文件：**
- `hardware/common/drivers/io_ch422g/io_ch422g.c`
- `hardware/common/drivers/io_ch422g/io_ch422g_config.h`

CH422G 是一款纯**仅输出**型 IO 扩展器（EXIO0–EXIO7，推挽输出），其 I2C 寻址模型较为特殊：它不使用单一器件地址加寄存器选择字节的方式，而是把每个寄存器都映射为一个**独立的、固定的 I2C 总线地址**。这意味着：

| 寄存器 | 固定 I2C 地址 | 用途 |
|---|---|---|
| 系统/模式 | `0x24` | 将 EXIO0-7 设为推挽输出模式（写入 `0x01`） |
| 输出数据 | `0x38` | 驱动 EXIO0-7 输出高/低电平（一个字节，每位对应一个引脚） |

驱动维护一个单例状态（`_is_initialized`、`_i2c_port`），因此可以在 BSP 的任意位置调用，而无需传递句柄。

#### 配置结构 — `io_ch422g_config_t`

| 字段 | 类型 | 说明 |
|---|---|---|
| `i2c_port` | `i2c_port_t` | ESP-IDF I2C 端口（`I2C_NUM_0` 或 `I2C_NUM_1`） |
| `i2c_clk_speed` | `int` | I2C 时钟频率，单位 Hz |
| `initial_output` | `uint8_t` | 初始化时写入 EXIO0-7 的位掩码 |

#### 公共 API

| 函数 | 返回值 | 说明 |
|---|---|---|
| `io_ch422g_configure(const io_ch422g_config_t *config)` | `esp_err_t` | 将芯片置于输出模式并写入初始输出值。在任何写入操作之前必须调用一次。 |
| `io_ch422g_write_output_pins(uint8_t pin_val)` | `esp_err_t` | 同时写入全部 8 个输出位。 |
| `io_ch422g_deinit(void)` | `void` | 复位初始化标志；不触碰 I2C 总线。 |

> **注意：** I2C 地址 `0x24` 和 `0x38` 是驱动内部的硬编码常量——它们由芯片定义，而非由开发板策略决定。只有 `initial_output` 和端口设置来自开发板 BSP。

---

### TCA9554 驱动

**文件：**
- `hardware/common/drivers/io_tca9554/io_tca9554.c`
- `hardware/common/drivers/io_tca9554/io_tca9554_config.h`

TCA9554 是一款功能齐全的 **8 位双向** IO 扩展器，采用常规的 I2C 模型：单一器件地址加寄存器偏移字节。它支持逐引脚方向控制、极性反转，以及读取和写入操作。

#### 寄存器映射

| 寄存器 | 偏移 | 说明 |
|---|---|---|
| 输入端口 | `0x00` | 读取每个引脚上的实际逻辑电平（与方向设置无关） |
| 输出端口 | `0x01` | 为配置为输出的引脚设置输出锁存器 |
| 极性反转 | `0x02` | 反转输入读取时看到的极性（1 = 该位反转） |
| 配置 | `0x03` | 引脚方向：1 = 输入，0 = 输出 |

由于芯片的 I2C 地址由硬件地址引脚（A0、A1、A2）决定，驱动支持**地址自动探测**：开发板 BSP 在 `i2c_addr[]` 中提供最多三个候选地址；驱动在配置时依次探测，并使用第一个成功响应的地址。

#### 配置结构 — `io_tca9554_config_t`

| 字段 | 类型 | 说明 |
|---|---|---|
| `i2c_addr[3]` | `uint8_t[]` | 候选 I2C 地址，以零结尾 |
| `i2c_port` | `i2c_port_t` | ESP-IDF I2C 端口 |
| `i2c_clk_speed` | `int` | I2C 时钟频率，单位 Hz |
| `direction_mask` | `uint8_t` | 逐位方向（1 = 输入，0 = 输出） |
| `initial_output` | `uint8_t` | 配置时写入的初始输出锁存器值 |

#### 公共 API

| 函数 | 返回值 | 说明 |
|---|---|---|
| `io_tca9554_configure(const io_tca9554_config_t *config)` | `esp_err_t` | 探测候选地址，设置方向，写入初始输出。 |
| `io_tca9554_deinit(void)` | `void` | 复位状态标志；不触碰 I2C 总线。 |
| `io_tca9554_set_configuration(uint8_t val)` | `esp_err_t` | 在运行时更新方向寄存器（每位 1=输入，0=输出）。 |
| `io_tca9554_write_output_pins(uint8_t pin_val)` | `esp_err_t` | 通过输出端口寄存器同时写入全部 8 个输出位。 |
| `io_tca9554_read_output_pins(uint8_t *pin_val)` | `esp_err_t` | 回读输出锁存器寄存器（而非引脚的实际电平）。 |
| `io_tca9554_read_input_pins(uint8_t *pin_val)` | `esp_err_t` | 通过输入端口寄存器读取全部 8 个引脚的实际逻辑电平。 |
| `io_tca9554_set_polarity_inversion(uint8_t val)` | `esp_err_t` | 设置极性反转寄存器（每位 1 = 反转）。 |

---

## 驱动对比

| 特性 | CH422G | TCA9554 |
|---|---|---|
| 引脚数量 | 8（EXIO0-7） | 8（P0-P7） |
| 方向 | 仅输出 | 按位可配置 |
| I2C 地址方案 | 每个寄存器对应两个独立的固定总线地址 | 单一器件地址 + 寄存器偏移字节 |
| 地址探测 | 不需要（由芯片固定） | 是 —— 最多扫描 3 个候选地址 |
| 输入读取 | 否 | 是（`io_tca9554_read_input_pins`） |
| 输出锁存器回读 | 否 | 是（`io_tca9554_read_output_pins`） |
| 极性反转 | 否 | 是（`io_tca9554_set_polarity_inversion`） |
| 运行时方向更改 | 否 | 是（`io_tca9554_set_configuration`） |
| I2C 超时保护 | 50 ms | 50 ms |

---

## 数据流

### 初始化时序

```mermaid
sequenceDiagram
    participant BSP as board_init（BSP）
    participant DRV as IO 扩展器驱动
    participant I2C as ESP-IDF I2C
    participant CHIP as 物理芯片

    BSP->>DRV: *_configure(&config)
    DRV->>I2C: 写入模式/方向寄存器
    I2C->>CHIP: I2C 事务
    CHIP-->>I2C: ACK
    I2C-->>DRV: ESP_OK
    DRV->>I2C: 写入初始输出寄存器
    I2C->>CHIP: I2C 事务
    CHIP-->>I2C: ACK
    I2C-->>DRV: ESP_OK
    DRV-->>BSP: ESP_OK（_is_initialized = true）
```

### 运行时写入（两种驱动）

```mermaid
sequenceDiagram
    participant BSP as 调用方（BSP / 显示初始化）
    participant DRV as IO 扩展器驱动
    participant I2C as ESP-IDF I2C
    participant CHIP as 物理芯片

    BSP->>DRV: *_write_output_pins(val)
    DRV->>DRV: 保护：_is_initialized 检查
    DRV->>I2C: i2c_master_write_to_device(port, addr, &val, 1, timeout)
    I2C->>CHIP: I2C 写事务
    CHIP-->>I2C: ACK
    I2C-->>DRV: ESP_OK
    DRV-->>BSP: ESP_OK
```

### 运行时读取（仅 TCA9554）

```mermaid
sequenceDiagram
    participant BSP as 调用方（BSP）
    participant DRV as TCA9554 驱动
    participant I2C as ESP-IDF I2C
    participant CHIP as TCA9554 芯片

    BSP->>DRV: io_tca9554_read_input_pins(&pin_val)
    DRV->>DRV: 保护检查：_is_initialized + pin_val != NULL
    DRV->>I2C: i2c_master_write_read_device(port, addr, &reg, 1, &data, 1, timeout)
    I2C->>CHIP: 写入寄存器地址字节（0x00）
    CHIP-->>I2C: 数据字节（引脚状态）+ ACK
    I2C-->>DRV: data 中 1 个字节
    DRV-->>BSP: ESP_OK + *pin_val 已填充
```

---

## TCA9554 地址发现流程

```mermaid
flowchart TD
    A["调用了 io_tca9554_configure()"] --> B["将配置复制到静态变量 _config"]
    B --> C["i = 0，probe_ret = ESP_FAIL"]
    C --> D{"i2c_addr[i] != 0\n且 i < 3？"}
    D -->|否| E["未找到设备"]
    E --> F["返回 probe_ret\n（ESP_ERR_*）"]
    D -->|是| G["设置 _i2c_addr = i2c_addr[i]"]
    G --> H["使用 direction_mask\n写入 CONFIGURATION_REG"]
    H --> I{"ESP_OK？"}
    I -->|否| J["_i2c_addr = 0, i++"]
    J --> D
    I -->|是| K["设备已在该地址确认"]
    K --> L["写入 OUTPUT_PORT_REG\n值为 initial_output"]
    L --> M["_is_initialized = true"]
    M --> N["返回 ESP_OK"]
```

---

## 实现说明

### 单例模式
两种驱动都使用模块级静态状态（`_is_initialized`、`_i2c_port`/`_config`、`_i2c_addr`）。这意味着每次构建中，每种芯片类型只能有一个活动实例。这是刻意的设计选择，以避免在内存受限的 ESP32 上进行堆分配 —— 参见 `CLAUDE.md` 中的内存约束。

### I2C 超时
两种驱动都硬编码了 50 ms 的 I2C 超时（`I2C_TIMEOUT_MS 50`）。这个值刻意设置得很短，以避免阻塞运行在 Core 1 上的 LVGL 任务。源文件中的注释明确说明：*"keep short to avoid blocking LVGL polling"*。I2C 总线初始化参见 [`bsp_bus_drivers`](bsp_bus_drivers.md)。

### 错误传播
所有公共函数都返回 `esp_err_t`。每个写入/读取函数中都有防止未初始化即使用的检查 —— 如果驱动尚未配置，它们会立即返回 `ESP_ERR_INVALID_STATE`。配置期间的失败会用 `esp3d_log_e()` 记录日志，并向上传播回 `board_init`。

### CH422G 寻址特殊性
CH422G 的 I2C 协议中没有寄存器地址字节。每个寄存器都是总线上一个独立的 I2C 设备地址。向该芯片写入时，只发送**单个数据字节**（前面没有寄存器地址字节）。这与 TCA9554 及大多数其他 I2C 外设使用的常规模式正好相反。

---

## 依赖

```mermaid
graph TD
    IO_EXP["bsp_io_expanders"] --> BUS["bsp_bus_drivers\n(bus_i2c)"]
    IO_EXP --> LOG["esp3d_log\n(日志宏)"]
    IO_EXP --> ESPIDF["ESP-IDF\ndriver/i2c.h"]
    BOARD["bsp_bsp_board_initialization"] --> IO_EXP
```

| 依赖项 | 作用 |
|---|---|
| [`bsp_bus_drivers`](bsp_bus_drivers.md) | 提供所有事务中使用的已初始化 `i2c_port_t`。I2C 总线**必须**在调用任何 `*_configure()` 函数之前完成初始化。 |
| `esp3d_log` | 通过 `esp3d_log()` 和 `esp3d_log_e()` 宏进行诊断日志记录 |
| ESP-IDF `driver/i2c.h` | `i2c_master_write_to_device`、`i2c_master_write_read_device` |

这些驱动**不会**自行初始化 I2C 总线。BSP 负责在调用 `io_ch422g_configure()` 或 `io_tca9554_configure()` 之前先调用 I2C 总线初始化。

---

## 相关模块

| 模块 | 关系 |
|---|---|
| [`bsp_bus_drivers`](bsp_bus_drivers.md) | 提供由 IO 扩展器、触摸控制器和其他外设共用的底层 I2C 总线 |
| [`bsp_bsp_board_initialization`](bsp_bsp_board_initialization.md) | 在启动时调用 `*_configure()`；管理 IO 扩展器实例的生命周期 |
| [`bsp_touch_controllers`](bsp_touch_controllers.md) | 触摸控制器（FT5x06、GT911）与 IO 扩展器共用同一条 I2C 总线 |
| [`bsp`](bsp.md) | HAL 中归组所有硬件驱动的上级 BSP 模块 |
