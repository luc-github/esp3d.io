---
title: "IO 扩展器模块"
---

# IO 扩展器模块

## 简介

`io_expanders` 模块为受支持开发板系列中使用的两款 I²C GPIO 扩展器芯片提供轻量、与开发板无关的 C 驱动：**CH422G** 和 **TCA9554**。这两款芯片解决的是 ESP32 的一个根本性限制——可直接访问的 GPIO 引脚数量往往太少，无法同时连接显示控制器、触摸控制器、SD 卡、蜂鸣器以及开发板上的其他电路。这些开发板不使用通用 GPIO，而是将部分信号（背光使能、触摸复位、SD 卡片选、LCD 复位）通过 I²C 扩展器引出，无论该扩展器控制多少路信号，都只需要两根共享总线线。

该模块完全位于 `hardware/common/drivers/` 之下，由所有实例化它的开发板共享。它并不知道自己运行在哪块开发板上——所有与开发板相关的策略（哪些引脚是输入、初始输出状态应为什么、使用哪个 I²C 端口）都由开发板的 BSP 层通过配置结构体注入。

---

## 架构及其在系统中的位置

IO 扩展器位于 I²C 总线驱动之上，仅由开发板 BSP 的初始化代码调用。应用层和 LVGL 都无法直接访问它们。

```mermaid
graph TD
    subgraph Application["应用层（Core 1）"]
        LVGL["LVGL / UIManager"]
    end

    subgraph BSP["板级支持包（BSP）"]
        board_init["board_init.c\n（与具体板卡相关）"]
        bsp_accessFs["bsp_accessFs / bsp_releaseFs"]
    end

    subgraph IO_Expanders["IO 扩展器模块\nhardware/common/drivers/"]
        CH422G["io_ch422g\n（仅输出、双地址）"]
        TCA9554["io_tca9554\n（双向、寄存器偏移）"]
    end

    subgraph Bus["总线驱动"]
        I2C["bus_i2c\n（共享 I²C 总线）"]
    end

    subgraph HW["物理硬件"]
        CH422G_HW["CH422G 芯片\nEXIO0-7 推挽输出"]
        TCA9554_HW["TCA9554 IC\n8-bit bidirectional port"]
        SD["SD 卡 CS"]
        BL["背光使能"]
        TR["触摸复位"]
        LR["LCD 复位"]
    end

    LVGL -->|"lv_display_flush_ready()"| board_init
    board_init -->|"启动时配置一次"| CH422G
    board_init -->|"启动时配置一次"| TCA9554
    bsp_accessFs -->|"可选的 SD CS 切换"| CH422G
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

### 关键设计约束

| 约束 | 影响 |
|---|---|
| I²C 超时固定为 **50 ms** | 足够短，可避免在刷新周期中阻塞核心 1 上的 LVGL 轮询 |
| **无动态内存分配** | 两个驱动都只使用文件作用域的静态变量 —— 在堆内存碎片化时依然安全 |
| **每种芯片类型一个单例** | 每个驱动只管理一个设备实例；需要两个同类型扩展器的开发板必须使用不同的驱动，或扩展其状态 |
| **所有函数均为 C** | 头文件被包裹在 `extern "C"` 中，因此用 C++ 编写的 BSP 代码可以包含它们而不会出现名称修饰问题 |

---

## 组件说明

### CH422G —— 仅输出扩展器

**文件：** `hardware/common/drivers/io_ch422g/io_ch422g.c` · `io_ch422g.h` · `io_ch422g_config.h`

CH422G 是一款 8 位 I²C GPIO 扩展器，其寻址模型比较特殊：它不是使用单个 I²C 设备地址加寄存器选择字节，而是把每个功能寄存器暴露在各自**固定的总线地址**上：

| 寄存器 | I²C 地址 | 用途 |
|---|---|---|
| 系统 / 模式 | `0x24` | 写入 `0x01` 以在 EXIO0–7 上启用推挽输出模式 |
| 输出数据 | `0x38` | EXIO0–7 的逐位输出值 |

这意味着该芯片**仅支持输出** —— 没有可读的输入寄存器，方向也不能由应用程序配置。驱动通过只提供 `io_ch422g_write_output_pins()` 来体现这一约束。

**开发板用法：** `esp32s3_8048_touch_lcd_7`  
在该开发板上，SD 卡片选（`SD_CS`）没有连接到任何 ESP32 GPIO，而是通过 CH422G 的 EXIO3 引出。由于 SPI2_HOST 总线上没有其他设备，`SD_CS` 在启动时被拉低一次，之后无需在每次传输时翻转。

### TCA9554 —— 双向扩展器

**文件：** `hardware/common/drivers/io_tca9554/io_tca9554.c` · `io_tca9554.h` · `io_tca9554_config.h`

TCA9554 是一款标准的 8 位 I²C GPIO 扩展器，遵循传统的寄存器偏移模型：所有寄存器都通过**单个设备地址**访问，每次传输前附加一个寄存器选择字节。

| 寄存器 | 偏移 | 用途 |
|---|---|---|
| 输入端口 | `0x00` | 读取所有引脚的当前逻辑状态（绕过输出锁存器） |
| 输出端口 | `0x01` | 驱动到已配置为输出的引脚上的锁存值 |
| 极性反转 | `0x02` | 逐位：`1` = 反转所报告的输入状态 |
| 配置 | `0x03` | 逐位方向：`1` = 输入，`0` = 输出 |

驱动支持**地址探测**：开发板最多提供三个候选地址（`io_tca9554_config_t` 中以零结尾的数组）。在 `io_tca9554_configure()` 期间，驱动会遍历该列表，并在第一个对配置寄存器写入返回 ACK 的地址处停止。这样可以适配那些硬件地址引脚（`A0`–`A2`）在不同版本之间接法可能不同的开发板。

**开发板用法：** `esp32s3_hmi43v3`  
在该开发板上，显示屏背光使能和触摸复位线都通过 TCA9554 引出，因此必须在显示驱动和触摸控制器*之前*初始化该扩展器。

---

## 配置结构体

### `io_ch422g_config_t`

```c
typedef struct {
    i2c_port_t i2c_port;    // I²C port number (I2C_NUM_0 or I2C_NUM_1)
    int i2c_clk_speed;      // I²C clock speed in Hz (typically 400000)
    uint8_t initial_output; // Per-bit initial state of EXIO0–7
} io_ch422g_config_t;
```

`i2c_clk_speed` 保存在配置中，但当前驱动本身不会调用 `i2c_param_config()` —— 它假定总线已由 `bus_i2c` 驱动完成初始化。保留该字段是为了文档完整性，并与其他驱动配置保持一致。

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

`direction_mask` 和 `initial_output` 纯粹是开发板策略 —— 驱动不会假定任何默认值。`direction_mask` 为 `0xFF` 时所有引脚均为输入；为 `0x00` 时所有引脚均为输出。

---

## API 参考

### CH422G API

#### `io_ch422g_configure()`

```c
esp_err_t io_ch422g_configure(const io_ch422g_config_t *config);
```

初始化 CH422G。执行两次 I²C 写入：
1. `0x01` → 系统寄存器（`0x24`）—— 选择推挽输出模式。
2. `config->initial_output` → 输出寄存器（`0x38`）—— 设置引脚的初始状态。

可以安全地多次调用；后续调用会立即返回 `ESP_OK`，不会重新初始化。

| 参数 | 说明 |
|---|---|
| `config` | 指向已填充的 `io_ch422g_config_t` 的指针。不得为 `NULL`。 |

**返回值：** 成功时返回 `ESP_OK`；若 `config` 为 `NULL` 则返回 `ESP_ERR_INVALID_ARG`；若总线传输失败则返回 I²C 错误码。

---

#### `io_ch422g_write_output_pins()`

```c
esp_err_t io_ch422g_write_output_pins(uint8_t pin_val);
```

将 `pin_val` 写入 EXIO0–7 输出寄存器（I²C 地址 `0x38`）。位 0 对应 EXIO0，位 7 对应 EXIO7。只能在 `io_ch422g_configure()` 之后调用。

**返回值：** 成功时返回 `ESP_OK`；未初始化时返回 `ESP_ERR_INVALID_STATE`；其他情况返回 I²C 错误。

---

#### `io_ch422g_deinit()`

```c
void io_ch422g_deinit(void);
```

清除内部的已初始化标志。不会写入硬件。此调用之后，所有检查初始化状态的 API 函数都会返回 `ESP_ERR_INVALID_STATE`，直到再次调用 `io_ch422g_configure()`。

---

### TCA9554 API

#### `io_tca9554_configure()`

```c
esp_err_t io_tca9554_configure(const io_tca9554_config_t *config);
```

初始化 TCA9554。按顺序探测 `config->i2c_addr[]` 中的每个地址；第一个对配置寄存器写入返回 ACK 的地址将用于后续所有操作。然后将 `config->initial_output` 写入输出端口寄存器。

可以安全地多次调用；后续调用会立即返回 `ESP_OK`，不会重新探测。

| 参数 | 说明 |
|---|---|
| `config` | 指向已填充的 `io_tca9554_config_t` 的指针。不能为 `NULL`。 |

**返回值：** 成功时返回 `ESP_OK`；若 `config` 为 `NULL` 则返回 `ESP_ERR_INVALID_ARG`；若没有地址返回 ACK，则返回最后一个 I²C 错误码。

---

#### `io_tca9554_set_configuration()`

```c
esp_err_t io_tca9554_set_configuration(uint8_t val);
```

将 `val` 写入配置寄存器（`0x03`）。每一位独立设置方向：`1` = 输入，`0` = 输出。初始方向已由 `io_tca9554_configure()` 通过 `config->direction_mask` 应用；只有在运行时需要改变方向时才调用此函数。

**返回值：** 成功时返回 `ESP_OK`；未初始化时返回 `ESP_ERR_INVALID_STATE`；其他情况返回 I²C 错误。

---

#### `io_tca9554_write_output_pins()`

```c
esp_err_t io_tca9554_write_output_pins(uint8_t pin_val);
```

将 `pin_val` 写入输出端口寄存器（`0x01`）。仅影响配置为输出的引脚；配置为输入的引脚会忽略该值。

**返回值：** 成功时返回 `ESP_OK`；未初始化时返回 `ESP_ERR_INVALID_STATE`；其他情况返回 I²C 错误。

---

#### `io_tca9554_read_output_pins()`

```c
esp_err_t io_tca9554_read_output_pins(uint8_t *pin_val);
```

回读**输出锁存寄存器**（`0x01`）——即最后一次写入的值，而非实际的引脚状态。适用于读-改-写序列，无需外部影子寄存器。

**返回值：** 成功时返回 `ESP_OK`；若未初始化或 `pin_val` 为 `NULL`，返回 `ESP_ERR_INVALID_STATE`；其他情况返回 I²C 错误。

---

#### `io_tca9554_read_input_pins()`

```c
esp_err_t io_tca9554_read_input_pins(uint8_t *pin_val);
```

读取**输入端口寄存器**（`0x00`），它反映每个引脚上的实际逻辑电平，与方向设置无关。对于配置为输出的引脚，回读的是被驱动的状态；对于配置为输入的引脚，读取的是外部信号电平。

**返回值：** 成功时返回 `ESP_OK`；若未初始化或 `pin_val` 为 `NULL`，返回 `ESP_ERR_INVALID_STATE`；其他情况返回 I²C 错误。

---

#### `io_tca9554_set_polarity_inversion()`

```c
esp_err_t io_tca9554_set_polarity_inversion(uint8_t val);
```

将 `val` 写入极性反转寄存器（`0x02`）。按位定义：`1` = 对应的输入引脚经 `io_tca9554_read_input_pins()` 读取时报告为反转状态。不影响输出引脚或输出寄存器。

**返回值：** 成功时返回 `ESP_OK`；未初始化时返回 `ESP_ERR_INVALID_STATE`；其他情况返回 I²C 错误。

---

#### `io_tca9554_deinit()`

```c
void io_tca9554_deinit(void);
```

清除内部地址和初始化标志。不向硬件写入。此调用之后，所有 API 函数都会返回 `ESP_ERR_INVALID_STATE`，直到再次调用 `io_tca9554_configure()`。

---

## 初始化流程

### CH422G 初始化

```mermaid
sequenceDiagram
    participant BSP as board_init.c（BSP）
    participant Driver as io_ch422g.c
    participant I2C as ESP-IDF I²C 驱动

    BSP->>Driver: io_ch422g_configure(&cfg)
    Driver->>Driver: 检查 _is_initialized → false
    Driver->>Driver: 存储 _i2c_port
    Driver->>I2C: i2c_master_write_to_device(0x24, [0x01], 50 ms)
    note over I2C: 系统寄存器：推挽输出模式
    I2C-->>Driver: ESP_OK
    Driver->>Driver: _is_initialized = true
    Driver->>Driver: io_ch422g_write_output_pins(cfg.initial_output)
    Driver->>I2C: i2c_master_write_to_device(0x38, [initial_output], 50 ms)
    note over I2C: 输出寄存器：初始引脚状态
    I2C-->>Driver: ESP_OK
    Driver-->>BSP: ESP_OK
```

### TCA9554 初始化（带地址探测）

```mermaid
sequenceDiagram
    participant BSP as board_init.c（BSP）
    participant Driver as io_tca9554.c
    participant I2C as ESP-IDF I²C 驱动

    BSP->>Driver: io_tca9554_configure(&cfg)
    Driver->>Driver: 检查 _is_initialized → false
    Driver->>Driver: 将配置 memcpy 到静态 _config

    loop 遍历每个候选地址，只要 addr != 0
        Driver->>I2C: i2c_master_write_to_device(addr, [0x03, direction_mask], 50 ms)
        alt 收到 ACK（找到设备）
            I2C-->>Driver: ESP_OK
            Driver->>Driver: 保存 _i2c_addr，停止探测
        else NACK（此地址无设备）
            I2C-->>Driver: I²C 错误
            Driver->>Driver: 清除 _i2c_addr，尝试下一个
        end
    end

    alt 没有地址响应
        Driver-->>BSP: 上一次 I²C 错误
    else 在 _i2c_addr 处找到设备
        Driver->>I2C: i2c_master_write_to_device(_i2c_addr, [0x01, initial_output], 50 ms)
        note over I2C: 输出寄存器：初始引脚状态
        I2C-->>Driver: ESP_OK
        Driver->>Driver: _is_initialized = true
        Driver-->>BSP: ESP_OK
    end
```

---

## I²C 通信模型

两个驱动使用根本不同的 I²C 事务模式，这反映了两者不同的芯片架构：

```mermaid
graph LR
    subgraph CH422G_model["CH422G - 双固定地址模型"]
        direction TB
        ch_sys["写入地址 0x24\n→ 仅 mode_byte"]
        ch_out["写入地址 0x38\n→ 仅 output_byte"]
    end

    subgraph TCA9554_model["TCA9554 - 寄存器偏移模型"]
        direction TB
        tca_wr["写入地址 A\n→ reg_byte + data_byte"]
        tca_rd["从地址 A 读取\n→ 写入 reg_byte\n   读取 data_byte"]
    end
```

| 方面 | CH422G | TCA9554 |
|---|---|---|
| 使用的 I²C 地址 | 两个（`0x24`、`0x38`） | 一个（从候选列表中探测得到） |
| 寄存器选择 | 编码在目标地址中 | 每次事务的第一个字节 |
| 读取能力 | 无 | 输入端口和输出锁存器 |
| 方向控制 | 固定为仅输出 | 通过配置寄存器按位控制 |
| I²C 事务类型 | 仅 `write_to_device` | `write_to_device` + `write_read_device` |

---

## 数据流：运行时引脚写入

初始化完成后，来自 BSP 层的引脚写入会走一条最简的同步路径，不涉及任务切换或队列：

```mermaid
flowchart LR
    BSP["BSP caller\ne.g. bsp_accessFs()"] -->|"io_ch422g_write_output_pins(val)"| CHK{"_is_initialized?"}
    CHK -->|否| ERR["return\nESP_ERR_INVALID_STATE"]
    CHK -->|是| I2C_TX["i2c_master_write_to_device()\n50 ms timeout"]
    I2C_TX --> PHY["Physical I²C bus\n(shared with touch, display)"]
    PHY --> IC["扩展芯片"]
    IC --> PIN["GPIO 引脚状态改变"]
```

50 ms 超时是有意设置得较短的。如果 I²C 总线被锁定或设备不存在，该调用会返回错误，而不会阻塞 LVGL 任务。

---

## 开发板 × 扩展器矩阵

| 开发板 | 扩展器 | 经扩展器引出的信号 |
|---|---|---|
| `esp32s3_8048_touch_lcd_7` | CH422G | SD_CS（EXIO3 低电平有效）、触摸复位（EXIO2）、LCD 复位（EXIO1）、EXIO5 保持高电平 |
| `esp32s3_hmi43v3` | TCA9554 | 背光使能、触摸复位 |

未列出的开发板通过 ESP32 的直接 GPIO 管理所有所需信号，不会链接这些驱动。

---

## 使用模式（BSP 视角）

以下展示了在开发板的 `board_init.c` 中集成 IO 扩展器的标准步骤：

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

**顺序约束：** IO 扩展器必须在任何依赖其控制引脚的驱动之前完成配置。在 `esp32s3_hmi43v3` 上，TCA9554 必须在显示控制器和触摸控制器之前初始化，因为两者都依赖由扩展器控制的信号（背光、触摸复位）。

---

## 设计说明

### 为什么使用静态单例？

两个驱动都把全部状态保存在文件作用域的静态变量中（`_is_initialized`、`_i2c_port`、`_config`、`_i2c_addr`）。在内存受限且堆已碎片化的 ESP32 上，在驱动初始化路径中避免使用 `malloc()` 可以消除一类分配失败，代价是牺牲一定的灵活性。硬件本身就是单例——每块开发板上最多只有一颗 CH422G 和一颗 TCA9554。关于促使整个代码库采用这种模式的通用堆内存限制，请参见 [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)。

### 为什么不支持中断？

TCA9554 有一个 `INT` 输出，当任一输入引脚变化时会被拉低；而 CH422G 完全没有中断输出。目前尚未接入中断驱动的读取，原因是：
- 使用这些扩展器的开发板没有把 `INT` 线连接到 ESP32 的 GPIO。
- 经过扩展器的信号（背光、复位、SD CS）要么只写，要么轮询频率足够低，周期性检查即可满足需求。

如果将来加入中断驱动的输入读取，`io_tca9554_read_input_pins()` 已经存在，可以由 GPIO 中断服务程序（ISR）触发的延迟任务调用——I²C 事务本身不能在 ISR 内执行。

### I²C 超时与 LVGL 安全性

50 ms 超时（`I2C_TIMEOUT_MS`）可防止扩展器无响应时调用上下文被无限期阻塞。由于 `board_init()` 在 LVGL 任务启动之前运行，而运行期的写入（例如 `bsp_accessFs`）可能从任意上下文触发，因此设置一个有界的超时至关重要。50 ms 远高于 100–400 kHz 下 I²C 事务的最坏耗时，但又足够短，不会影响界面响应性——界面响应性要求刷新回调在一个帧周期内（60 Hz 时约 16 ms）充分完成。

---

## 相关模块

| 模块 | 关系 |
|---|---|
| [bsp.md](bsp.md) | BSP 层，在 `board_init()` 期间实例化并配置 IO 扩展器 |
| [bus_drivers.md](bus_drivers.md) | 提供两个扩展器驱动共同依赖的共享 I²C 总线（`bus_i2c`）——必须在任何扩展器调用之前完成初始化 |
| [bsp_touch_controllers.md](bsp_touch_controllers.md) | 触摸驱动（FT5x06、GT911）共用同一条 I²C 总线，并可能依赖由扩展器控制的复位线 |
| [bsp_display_drivers_i80.md](bsp_display_drivers_i80.md) | I80 显示驱动在面板初始化之前可能需要由扩展器控制的复位/背光信号线 |
