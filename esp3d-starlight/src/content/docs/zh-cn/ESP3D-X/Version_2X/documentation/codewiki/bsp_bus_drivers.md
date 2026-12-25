---
title: "BSP 总线驱动"
---

# BSP 总线驱动

## 概述

`bsp_bus_drivers` 模块为硬件抽象层（HAL）提供**底层通信总线抽象**。它恰好包含两个驱动：

| 驱动 | 协议 | 用途 |
|--------|----------|---------|
| `bus_i2c` | I²C（硬件） | 共享 I²C 主机总线——同时服务多个外设（触摸控制器、IO 扩展器） |
| `bus_sw_spi` | SPI（位模拟） | 软件 SPI 总线——用于无法共享显示屏硬件 SPI 总线的触摸控制器 |

这些驱动是**基础设施组件**，不是面向最终用户的 API。它们位于触摸控制器和 IO 扩展器之下、ESP-IDF 外设驱动之上。没有应用代码直接调用它们——它们始终由 [bsp_touch_controllers](bsp_touch_controllers.md) 和 [bsp_io_expanders](bsp_io_expanders.md) 在 [bsp_board_initialization](bsp_board_initialization.md) 过程中调用。

---

## 架构

### 在硬件抽象层中的位置

```mermaid
graph TD
    BSP["BSP - board_init.c\n(bsp_board_initialization)"]

    subgraph BUS["bsp_bus_drivers - 当前模块"]
        I2C["bus_i2c\nHardware I²C Master"]
        SWSPI["bus_sw_spi\nBit-banged SPI"]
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

    BSP -->|"调用 bus_i2c_init()"| I2C
    BSP -->|"调用 bus_sw_spi_init()"| SWSPI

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

### 按开发板选择总线

每块开发板的 `board_init.c` 会根据已装配的外设来选择其总线：

```mermaid
flowchart LR
    subgraph I2C_Boards["I²C 总线板"]
        B1["esp32s3_4827s043c\nGT911"]
        B2["esp32s3_8048_touch_lcd_7\nCH422G + GT911"]
        B3["esp32s3_8048s043c/050c/070c\nGT911"]
        B4["esp32s3_bzm_tft35_gt911\nGT911"]
        B5["esp32s3_hmi43v3\nFT5x06 + TCA9554"]
        B6["esp32s3_zx3d50ce02s_usrc_4832\nFT5x06"]
        B7["pibot_pendant_v1_0\nFT6336U"]
    end

    subgraph SWSPI_Boards["软件 SPI 板"]
        C1["esp32_2432s028r\nXPT2046"]
    end

    subgraph HWSPI_Boards["硬件 SPI 板\n（无 bus_sw_spi）"]
        D1["esp32_3248s035r\nXPT2046 使用显示屏 SPI"]
    end

    I2C_Boards --> BUS_I2C["bus_i2c"]
    SWSPI_Boards --> BUS_SWSPI["bus_sw_spi"]
    HWSPI_Boards --> ESP_SPI["ESP-IDF spi_bus_add_device\n（直接调用 - 无总线封装）"]
```

> **关于 `esp32_3248s035r` 的说明**：在该开发板上，XPT2046 触摸控制器通过 `spi_bus_add_device()` 直接连接到显示屏的硬件 SPI 总线。它**不**使用 `bus_sw_spi`。只有当触摸控制器运行在完全独立的专用 SPI 总线上时（如 `esp32_2432s028r`），才需要 `bus_sw_spi` 驱动。

---

## 组件

### 1. I²C 总线驱动（`bus_i2c`）

**文件**：`hardware/common/drivers/bus_i2c/bus_i2c.c` / `bus_i2c.h`

#### 用途

提供**幂等的 I²C 主机总线**封装。它解决的关键问题是：在触摸控制器与 IO 扩展器共用同一物理 I²C 总线的开发板上，两个驱动会各自独立调用 `bus_i2c_init()`。如果没有这个封装，第二次调用 `i2c_driver_install()` 将会失败——ESP-IDF 在重复安装时不会可靠地返回 `ESP_ERR_INVALID_STATE`（在 `esp32s3_hmi43v3` 上观察到返回 `ESP_FAIL`）。该封装在一个静态数组中跟踪已安装的端口，使 init 可以安全地多次调用。

#### API

| 函数 | 签名 | 描述 |
|----------|-----------|-------------|
| `bus_i2c_init` | `esp_err_t bus_i2c_init(i2c_port_t port, gpio_num_t sda, gpio_num_t scl, int clk_speed)` | 在 `port` 上安装 I²C 主机驱动。幂等——若已安装则立即返回 `ESP_OK`。启用 SDA 和 SCL 上的上拉电阻。 |
| `bus_i2c_deinit` | `esp_err_t bus_i2c_deinit(i2c_port_t port)` | 删除 `port` 的 I²C 驱动并清除其跟踪标志。 |

#### 内部跟踪

```c
/* Per-port installation state */
static bool s_installed[I2C_NUM_MAX] = {false};
```

该静态数组在固件的整个生命周期内持续存在。在 `i2c_driver_install()` 成功后，端口会被标记为已安装，且只有 `bus_i2c_deinit()` 才会将其清除。

#### 配置

该驱动始终将 I²C 配置为主机，并启用硬件上拉电阻：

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

### 2. 软件 SPI 总线驱动（`bus_sw_spi`）

**文件**：`hardware/common/drivers/bus_sw_spi/bus_sw_spi.c` / `bus_sw_spi.h`

#### 用途

为 XPT2046 触摸控制器实现一个**位操作（软件）SPI 总线**，用于它无法与显示屏共用硬件 SPI 总线的情况。这在诸如 `esp32_2432s028r` 之类的开发板上是必需的，这些开发板的显示屏和触摸分别位于不同的 SPI 总线上，其时序或 CS 处理方式互不兼容。

#### 配置结构

```c
typedef struct {
    int8_t cs_pin;    // Chip Select GPIO
    int8_t clk_pin;   // Clock GPIO
    int8_t mosi_pin;  // MOSI GPIO
    int8_t miso_pin;  // MISO GPIO
} bus_sw_spi_config_t;
```

#### API

| 函数 | 签名 | 描述 |
|----------|-----------|-------------|
| `bus_sw_spi_init` | `esp_err_t bus_sw_spi_init(const bus_sw_spi_config_t *config)` | 配置四个 GPIO 引脚，用于位操作（bit-banged）方式的 SPI。 |
| `bus_sw_spi_read_reg16` | `uint16_t bus_sw_spi_read_reg16(uint8_t reg)` | 发送一个命令/寄存器字节，并移入一个 16 位响应。由 `touch_xpt2046_spi_read_reg12` 用于读取原始的 12 位 ADC 值。 |

#### XPT2046 集成

板级的 `touch_xpt2046_def.h` 提供了一个轻量适配器，将 `bus_sw_spi_read_reg16()` 映射到 XPT2046 驱动的回调接口：

```c
static inline uint16_t touch_xpt2046_spi_read_reg12(uint8_t reg) {
    return bus_sw_spi_read_reg16(reg) >> 3;  // 16-bit raw → 12-bit ADC value
}
```

该回调在开发板初始化时被接入 `touch_xpt2046_config_t.read_reg12_fn`，使 XPT2046 驱动本身与总线无关 —— 它只看到回调，而看不到总线类型。

---

## 数据流与初始化时序

### I²C 总线初始化（共享总线模式）

```mermaid
sequenceDiagram
    participant BI as board_init.c
    participant BUS as bus_i2c
    participant IO as io_ch422g / io_tca9554
    participant TC as touch_gt911 / touch_ft5x06

    BI->>BUS: bus_i2c_init(port, sda, scl, freq)
    BUS->>BUS: 检查 s_installed[port]
    alt 端口尚未安装
        BUS->>BUS: i2c_param_config()
        BUS->>BUS: i2c_driver_install()
        BUS->>BUS: s_installed[port] = true
    else 端口已安装
        BUS-->>BI: ESP_OK（无操作）
    end
    BUS-->>BI: ESP_OK

    opt 存在 IO 扩展器（例如 esp32s3_8048_touch_lcd_7）
        BI->>IO: io_ch422g_configure(&cfg)
        IO->>BUS: bus_i2c_init(port, ...) ← 幂等，立即返回
        IO->>BUS: i2c_master_write_read_device(...)
    end

    BI->>TC: touch_gt911_configure(&cfg)
    TC->>BUS: bus_i2c_init(port, ...) ← 幂等，立即返回
    TC->>BUS: i2c_master_write_read_device(...)
```

### 软件 SPI 初始化（仅触摸总线）

```mermaid
sequenceDiagram
    participant BI as board_init.c（esp32_2432s028r）
    participant BSS as bus_sw_spi
    participant XPT as touch_xpt2046

    BI->>BSS: bus_sw_spi_init(&sw_spi_cfg)
    BSS->>BSS: gpio_set_direction(cs, clk, mosi, miso)
    BSS-->>BI: ESP_OK

    BI->>XPT: touch_xpt2046_configure(&cfg)
    Note over XPT: cfg.read_reg12_fn = touch_xpt2046_spi_read_reg12

    loop LVGL 触摸轮询（每 10 ms）
        XPT->>BSS: bus_sw_spi_read_reg16(reg)
        BSS->>BSS: 位模拟 CS/CLK/MOSI/MISO
        BSS-->>XPT: uint16_t raw_value
        XPT->>XPT: raw_value >> 3 → 12 位 ADC
    end
```

---

## 共享总线模式：I²C

本模块中最重要的设计模式是**共享 I²C 总线**。在许多开发板上，一条 I²C 总线连接两个独立的外设 —— 通常是一个触摸控制器和一个 IO 扩展器。每个驱动在自己的初始化过程中独立调用 `bus_i2c_init()`。

```mermaid
graph LR
    subgraph SharedI2C["物理 I²C 总线（共享）"]
        GT["GT911 触摸\n（地址 0x5D 或 0x14）"]
        CH["CH422G IO 扩展器\n（地址 0x24）"]
    end

    BUS["bus_i2c\ns_installed 跟踪"] --> GT
    BUS --> CH

    BI1["board_init：\ninit_touch_controller()"] -->|"首次调用：安装驱动"| BUS
    BI1 -->|"io_ch422g_configure()"| CH
    BI1 -->|"touch_gt911_configure()"| GT
```

**为什么需要这个封装**：在 `esp32s3_hmi43v3` 上，TCA9554 扩展器初始化和 FT5x06 触摸驱动都会在同一个端口上调用 `i2c_driver_install()`。如果不具备幂等性，第二次调用会返回 `ESP_FAIL`（而不是 ESP-IDF 文档所暗示的 `ESP_ERR_INVALID_STATE`），从而造成虚假的初始化失败。静态的 `s_installed[]` 保护彻底避免了这个问题。

---

## 开发板 × 总线驱动矩阵

| 开发板 | I²C 总线 | SW SPI 总线 | 触摸控制器 | IO 扩展器 |
|-------|:-------:|:----------:|-----------------|-------------|
| `esp32_2432s028r` | ✗ | ✓ | XPT2046 | — |
| `esp32_3248s035r` | ✗ | ✗ | XPT2046（硬件 SPI，直连） | — |
| `esp32s3_4827s043c` | ✓ | ✗ | GT911 | — |
| `esp32s3_8048_touch_lcd_7` | ✓ | ✗ | GT911 | CH422G |
| `esp32s3_8048s043c` | ✓ | ✗ | GT911 | — |
| `esp32s3_8048s050c` | ✓ | ✗ | GT911 | — |
| `esp32s3_8048s070c` | ✓ | ✗ | GT911 | — |
| `esp32s3_bzm_tft35_gt911` | ✓ | ✗ | GT911 | — |
| `esp32s3_hmi43v3` | ✓ | ✗ | FT5x06 | TCA9554 |
| `esp32s3_zx3d50ce02s_usrc_4832` | ✓ | ✗ | FT5x06 | — |
| `pibot_pendant_v1_0` | ✓ | ✗ | FT6336U | — |
| `dlc32_max_lcd` | — | — | （开发板特定） | — |
| `fysetc_wifi_pro` | — | — | 无 | — |

---

## 依赖关系

### 上游（本模块依赖的内容）

| 依赖项 | 作用 |
|------------|------|
| **ESP-IDF I²C 驱动** | `i2c_param_config`、`i2c_driver_install`、`i2c_driver_delete`、`i2c_master_write_read_device` |
| **ESP-IDF GPIO 驱动** | 为软件 SPI 引脚配置 GPIO 并设置方向 |

### 下游（依赖本模块的模块）

| 模块 | 文档 | 用途 |
|--------|--------------|-------|
| 触摸控制器 | [bsp_touch_controllers.md](bsp_touch_controllers.md) | `bus_i2c_init`（FT5x06、FT6336U、GT911）· `bus_sw_spi_init` / `bus_sw_spi_read_reg16`（XPT2046） |
| IO 扩展器 | [bsp_io_expanders.md](bsp_io_expanders.md) | `bus_i2c_init`（TCA9554、CH422G） |
| 开发板初始化 | [bsp_board_initialization.md](bsp_board_initialization.md) | 在启动时调用 `bus_i2c_init` / `bus_sw_spi_init` |

```mermaid
graph TD
    BUS_DRV["bsp_bus_drivers\n（当前模块）"]

    TOUCH["bsp_touch_controllers\nFT5x06 · FT6336U · GT911 · XPT2046"]
    IO_EXP["bsp_io_expanders\nTCA9554 · CH422G"]
    BOARD["bsp_board_initialization\nboard_init.c"]

    BUS_DRV -->|"I²C 传输"| TOUCH
    BUS_DRV -->|"I²C 传输"| IO_EXP
    BOARD -->|"bus_i2c_init / bus_sw_spi_init"| BUS_DRV

    TOUCH -->|"touch_read_cb → LVGL indev"| LVGL["UI 框架\n（LVGL）"]
    IO_EXP -->|"扩展器 GPIO"| PANEL["显示屏面板初始化\nSD 卡多路切换器"]
```

---

## 设计约束

### 内存

两个驱动都只使用**静态存储**（I²C 使用 `s_installed[]`；软件 SPI 使用 GPIO 状态）。运行时**没有堆分配**。这是有意为之：在内存受限的 ESP32 上，初始化路径中的动态分配有造成碎片的风险。关于一般的堆内存预算，请参见 [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)。

### 实时安全性

- `bus_i2c_init` / `bus_i2c_deinit` **不是 ISR 安全的**。它们只能从任务上下文中调用——始终在 LVGL 任务启动之前从 `board_init()` 中调用。
- `bus_sw_spi_read_reg16()` 由 LVGL 触摸读取回调（`touch_read_cb`）调用，该回调在 LVGL 任务（Core 1）上每 10 ms 运行一次。位操作循环必须在 LVGL tick 周期的安全余量内完成。**不要从高频 ISR 中调用它。**
- 触摸控制器和 IO 扩展器在 LVGL 轮询期间发起的 I²C 读取使用 `i2c_master_write_read_device()`，它会阻塞整个 I²C 事务的时长。请将 I²C 时钟速度保持在经过验证的范围内（通常为 400 kHz），以避免阻塞 LVGL 任务。关于 LVGL 任务的时序约束，请参见 [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)。

### 共享总线顺序

当触摸控制器和 IO 扩展器共用同一个 I²C 端口时，开发板 BSP **必须先将总线初始化一次**，然后再配置任一外设。推荐的模式（来自 `esp32s3_8048_touch_lcd_7`）：

```c
// 1. Initialize shared bus once
bus_i2c_init(I2C_PORT_IDX, I2C_SDA_PIN, I2C_SCL_PIN, I2C_FREQ_HZ);

// 2. Configure IO expander (calls bus_i2c_init internally — no-op)
io_ch422g_configure(&ch422g_cfg);

// 3. Configure touch controller (calls bus_i2c_init internally — no-op)
touch_gt911_configure(&touch_gt911_default_config);
```

`bus_i2c_init()` 的幂等性使步骤顺序具有灵活性——即使总线已经启动，任何外设驱动都可以安全地调用它。

### 软件 SPI 的限制

位操作（bit-banged）SPI 实现是**单实例的**：它把引脚状态保存在模块级静态变量中。因此，在同一次固件构建中，同一时间只能有一个软件 SPI 总线处于活动状态。这已经足够，因为每次只编译一个开发板变体，且每块开发板上最多只有一个 XPT2046 触摸控制器。
