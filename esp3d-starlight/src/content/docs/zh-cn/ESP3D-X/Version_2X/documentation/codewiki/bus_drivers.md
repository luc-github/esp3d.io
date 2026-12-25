---
title: "总线驱动"
---

# 总线驱动

## 简介

**bus_drivers** 模块为硬件抽象层（HAL）提供共享、可复用的通信总线抽象。它实现了两种互补的总线类型，构成所有板载外设驱动的物理通信主干：

- **`bus_i2c`** — ESP-IDF 硬件 I2C 主机驱动，支持安全的多客户端初始化（防止多个外设共用同一 I2C 端口时发生重复安装）。
- **`bus_sw_spi`** — 位模拟（软件）SPI 总线，用于无法与显示屏共用硬件 SPI 外设的触摸控制器。

该模块位于 HAL 栈的最底层。更高层的外设驱动——触摸控制器、I/O 扩展器——调用本模块，而不是直接调用 ESP-IDF 的总线 API。这样即使多个驱动接在同一条物理总线上，也能保证只有一条安全的初始化路径。

---

## 架构

```mermaid
graph TD
    subgraph HAL["硬件抽象层"]
        subgraph bus_drivers["bus_drivers（本模块）"]
            I2C["bus_i2c\nhardware/common/drivers/bus_i2c/"]
            SWSPI["bus_sw_spi\nhardware/common/drivers/bus_sw_spi/"]
        end

        subgraph touch["触摸控制器"]
            FT5["touch_ft5x06（I2C）"]
            FT6["touch_ft6336u（I2C）"]
            GT9["touch_gt911（I2C）"]
            XPT["touch_xpt2046（SW SPI）"]
        end

        subgraph ioexp["I/O 扩展器"]
            TCA["io_tca9554（I2C）"]
            CH4["io_ch422g（I2C）"]
        end
    end

    subgraph ESP_IDF["ESP-IDF 驱动"]
        HW_I2C["i2c_driver_install()\ni2c_param_config()\ni2c_driver_delete()"]
        HW_GPIO["GPIO 位操作\n（cs/clk/mosi/miso）"]
    end

    subgraph BSP["板级支持包"]
        BOARD["board_init.c\n（每块板的 BSP）"]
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

## 组件

### `bus_i2c` — 硬件 I2C 总线驱动

**源文件：** `hardware/common/drivers/bus_i2c/bus_i2c.c`  
**头文件：** `hardware/common/drivers/bus_i2c/bus_i2c.h`

该模块对 ESP-IDF 的 I2C 主机驱动进行了封装，提供**安全的多客户端初始化保护**。在某些开发板上，这一保护机制尤为关键：两个互不相关的外设驱动（例如 TCA9554 I/O 扩展器和 GT911 触摸控制器）都指向同一个 I2C 端口。若没有该保护，第二次调用 `i2c_driver_install()` 可能返回 `ESP_FAIL`，而不是预期的 `ESP_ERR_INVALID_STATE`，从而导致开发板初始化流程崩溃。

#### 设计 — 共享端口去重

```c
// Module-level tracking array — one entry per I2C port
static bool s_installed[I2C_NUM_MAX] = {false};
```

静态数组 `s_installed[]` 用于跟踪哪些 I2C 端口已经完成初始化。之后对已安装的端口再次调用 `bus_i2c_init()` 时，函数会立即返回 `ESP_OK`，不会触及驱动。第一个需要这样处理的开发板是 `esp32s3_hmi43v3`，其中 TCA9554 扩展器和 GT911 触摸控制器共用 I2C 端口 0。

#### API

| 函数 | 签名 | 说明 |
|---|---|---|
| `bus_i2c_init` | `esp_err_t bus_i2c_init(i2c_port_t port, gpio_num_t sda_pin, gpio_num_t scl_pin, int clk_speed)` | 在 `port` 上安装 I2C 主机驱动。幂等：若已安装则立即返回 `ESP_OK`。启用内部 SDA/SCL 上拉电阻。 |
| `bus_i2c_deinit` | `esp_err_t bus_i2c_deinit(i2c_port_t port)` | 卸载 I2C 驱动并清除跟踪标志，使 `bus_i2c_init()` 在需要时可以重新安装。 |

#### 初始化流程

```mermaid
flowchart TD
    A["外设驱动调用\nbus_i2c_init(port, sda, scl, speed)"] --> B{s_installed\nport 已设置？}
    B -- 是 --> C["立即返回 ESP_OK\n（空操作——驱动已在运行）"]
    B -- 否 --> D["i2c_param_config()\n设置模式、引脚、上拉、速度"]
    D --> E["i2c_driver_install()\n安装主设备驱动"]
    E --> F{ret == ESP_OK 或\nESP_ERR_INVALID_STATE？}
    F -- "否（真实错误）" --> G["向调用者\n返回错误码"]
    F -- 是 --> H["s_installed[port] = true"]
    H --> I["返回 ESP_OK"]

    style C fill:#1a3a1a,color:#fff
    style G fill:#3a1a1a,color:#fff
    style I fill:#1a3a1a,color:#fff
```

---

### `bus_sw_spi` — 软件（位操作）SPI 总线驱动

**来源：** `hardware/common/drivers/bus_sw_spi/bus_sw_spi.h`

提供基于普通 GPIO 引脚的软件 SPI 实现。仅用于**电阻式触摸控制器**（XPT2046），适用于触摸 IC 无法与显示屏硬件 SPI 总线共用的开发板（例如 `esp32_2432s028r`、`esp32_3248s035r`）。

#### 配置结构

```c
typedef struct {
    int8_t cs_pin;    // Chip-select (active-low)
    int8_t clk_pin;   // SPI clock (SCK)
    int8_t mosi_pin;  // Master-out, slave-in (MOSI)
    int8_t miso_pin;  // Master-in, slave-out (MISO)
} bus_sw_spi_config_t;
```

#### API

| 函数 | 签名 | 说明 |
|---|---|---|
| `bus_sw_spi_init` | `esp_err_t bus_sw_spi_init(const bus_sw_spi_config_t *config)` | 为位操作 SPI 配置 GPIO 引脚。在任何读取操作之前必须调用一次。 |
| `bus_sw_spi_read_reg16` | `uint16_t bus_sw_spi_read_reg16(uint8_t reg)` | 置 CS 有效，移出寄存器/命令字节，移入 16 位响应，然后取消 CS 有效。返回读取到的 16 位值。 |

#### SPI 事务时序

```mermaid
sequenceDiagram
    participant Driver as 触摸驱动<br/>（xpt2046）
    participant SWSPI as bus_sw_spi
    participant GPIO as ESP32 GPIO 引脚

    Driver->>SWSPI: bus_sw_spi_read_reg16(0x90)
    SWSPI->>GPIO: CS → LOW
    loop 8 个时钟周期（命令字节）
        SWSPI->>GPIO: CLK 翻转 + MOSI 位
    end
    loop 16 个时钟周期（响应字）
        SWSPI->>GPIO: CLK 翻转
        GPIO-->>SWSPI: MISO 采样
    end
    SWSPI->>GPIO: CS → HIGH
    SWSPI-->>Driver: uint16_t result
```

---

## 与 BSP 的集成

bus_drivers 模块对开发板初始化代码是透明的。每个 BSP 的 `board_init.c` 直接初始化外设驱动（触摸控制器、I/O 扩展器），这些驱动在内部调用 `bus_i2c` 或 `bus_sw_spi`。

```mermaid
graph LR
    subgraph Board["board_init.c（每块板卡）"]
        BI["board_init()"]
        IT["init_touch_controller()"]
    end

    subgraph Peripherals["外设驱动"]
        GT["touch_gt911_init()"]
        TCA["io_tca9554_init()"]
        XPT["touch_xpt2046_init()"]
    end

    subgraph Buses["总线驱动"]
        I2C["bus_i2c_init()"]
        SWS["bus_sw_spi_init()"]
    end

    BI --> IT
    BI --> TCA
    IT --> GT
    IT --> XPT

    GT  -->|"I2C 端口 0"| I2C
    TCA -->|"I2C 端口 0"| I2C
    XPT -->|"GPIO 引脚"| SWS

    style Buses fill:#2a4a6b,color:#fff,stroke:#4a8abf
```

> **注意：** 在 `esp32s3_hmi43v3` 等开发板上，来自 `touch_gt911_init()` 和来自 `io_tca9554_init()` 的 `bus_i2c_init()` 调用都指向端口 0。去重保护机制确保只有第一次调用会安装驱动；第二次调用为空操作。

---

## 按外设选择总线

| 外设 | 驱动 | 总线 | 开发板 |
|---|---|---|---|
| FocalTech FT5x06 | `touch_ft5x06` | `bus_i2c` | `esp32s3_4827s043c`、`esp32s3_8048_touch_lcd_7` |
| FocalTech FT6336U | `touch_ft6336u` | `bus_i2c` | `esp32s3_8048s043c`、`esp32s3_8048s050c`、`esp32s3_8048s070c` |
| Goodix GT911 | `touch_gt911` | `bus_i2c` | `esp32s3_bzm_tft35_gt911`、`esp32s3_hmi43v3` |
| XPT2046 | `touch_xpt2046` | `bus_sw_spi` | `esp32_2432s028r`、`esp32_3248s035r` |
| TI TCA9554 | `io_tca9554` | `bus_i2c` | `esp32s3_hmi43v3`、`esp32s3_zx3d50ce02s_usrc_4832` |
| CH422G | `io_ch422g` | `bus_i2c` | `esp32s3_8048_touch_lcd_7` 以及相关 80xx 系列 |

---

## ESP32 内存与运行时约束

- **仅使用静态状态：** `s_installed[]` 数组是编译期确定大小的静态数组（`I2C_NUM_MAX` 个条目，ESP32 上通常为 2，ESP32-S3 上为 1）。本模块中不会发生堆分配。
- **无 FreeRTOS 任务：** 两个驱动都是纯同步的。`bus_sw_spi_read_reg16()` 是阻塞式的 GPIO 位操作（bit-bang）例程；不得在 ISR 中调用，也不得在 LVGL 任务刷新帧期间调用。
- **Core 0 / Core 1 分离：** 总线初始化在 BSP 初始化上下文（Core 0）中进行。初始化完成后，触摸读取回调（`touch_read_cb`）由 LVGL 在 Core 1 上调用。`bus_sw_spi_read_reg16()` 函数在多次调用之间不保存状态，只要同一时间只有一个调用者处于活动状态（由 LVGL 的轮询模型保证），这种访问模式就是安全的。
- **避免 SPI 冲突：** 在配备电阻式触摸屏（XPT2046）的开发板上，显示屏使用硬件 SPI 外设，而 `bus_sw_spi` 在专用 GPIO 引脚上独立运行，因此完全不需要总线仲裁或加锁。

---

## 依赖与相关模块

| 模块 | 关系 | 文档 |
|---|---|---|
| `touch_controllers` | `bus_i2c`（FT5x06、FT6336U、GT911）与 `bus_sw_spi`（XPT2046）的主要使用者 | [touch_controllers.md](touch_controllers.md) |
| `io_expanders` | `bus_i2c`（TCA9554、CH422G）的使用者 | [io_expanders.md](io_expanders.md) |
| `bsp` / `board_init` | 编排外设初始化；bus_drivers 以传递方式被调用 | [bsp_board_initialization.md](bsp_board_initialization.md) |

---

## 文件结构

```
hardware/common/drivers/
├── bus_i2c/
│   ├── bus_i2c.h          # Public API: bus_i2c_init(), bus_i2c_deinit()
│   └── bus_i2c.c          # Implementation with s_installed[] dedup guard
└── bus_sw_spi/
    ├── bus_sw_spi.h        # Public API + bus_sw_spi_config_t struct
    └── bus_sw_spi.c        # Bit-bang GPIO implementation
```
