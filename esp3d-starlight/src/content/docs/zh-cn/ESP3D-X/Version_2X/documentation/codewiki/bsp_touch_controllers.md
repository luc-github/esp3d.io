---
title: "BSP Touch Controllers"
---

# BSP 触摸控制器

## 简介

`bsp_touch_controllers` 模块为所有受支持的开发板变体提供了一套统一的触摸屏输入硬件驱动。它是 BSP
栈中最底层的触摸层，位于原始触摸控制器芯片与
[BSP Board Initialization](bsp_bsp_board_initialization.md) 层之间，后者负责把触摸数据接入 LVGL
输入设备框架。

四个独立的驱动覆盖了受支持开发板上部署的全部触摸控制器：

| 驱动 | 技术 | 总线 | 典型开发板 |
|--------|-----------|-----|----------------|
| `touch_ft5x06` | 电容式 — FocalTech FT5x06 系列 | I2C | `esp32_3248s035c`, `esp32s3_hmi43v3`, `esp32s3_zx3d50ce02s_usrc_4832` |
| `touch_ft6336u` | 电容式 — FocalTech FT6336U | I2C | `esp32s3_4827s043c` |
| `touch_gt911` | 电容式 — Goodix GT911 | I2C | `esp32s3_bzm_tft35_gt911`, `esp32s3_8048*` 系列 |
| `touch_xpt2046` | 电阻式 — XPT2046 | SPI（与显示屏共用） | `esp32_2432s028r`, `esp32_3248s035r`, `pibot_pendant_v1_0` |

这四个驱动都提供**完全一致的公共 API 形式**（`configure` / `read` / `get_x_max` /
`get_y_max` / `deinit`），因此开发板级代码可以在不改动 LVGL 集成层的情况下更换控制器。

---

## 架构

### 模块在 BSP 栈中的位置

`bsp_touch_controllers` 模块只依赖 ESP-IDF 外设驱动（I2C、SPI、GPIO）和 `esp3d_log`。它仅被各开发板
专用的 `board_init.c` 文件使用，这些文件把触摸数据接入 LVGL 的 `lv_indev_t` 指针设备。

```mermaid
graph TD
    subgraph bsp_touch_controllers ["BSP 触摸控制器（本模块）"]
        FT5["touch_ft5x06\nFocalTech FT5x06\nI2C Capacitive"]
        FT6["touch_ft6336u\nFocalTech FT6336U\nI2C Capacitive"]
        GT9["touch_gt911\nGoodix GT911\nI2C Capacitive"]
        XPT["touch_xpt2046\nXPT2046\nSPI Resistive"]
    end

    subgraph idf ["ESP-IDF 外设驱动"]
        I2C["driver/i2c"]
        SPI["driver/spi_master"]
        GPIO["driver/gpio"]
    end

    subgraph bsp_board ["BSP 板级初始化"]
        BSP["board_init.c (per board)\ninit_touch_controller()\ntouch_read_cb()"]
    end

    subgraph lvgl_input ["LVGL 输入设备（核心 1）"]
        INDEV["lv_indev_t\nLV_INDEV_TYPE_POINTER\n10 ms read timer"]
    end

    ACT["activity_manager\nwake-up arbitration"]

    FT5 --> I2C & GPIO
    FT6 --> I2C & GPIO
    GT9 --> I2C & GPIO
    XPT --> SPI & GPIO

    BSP --> FT5 & FT6 & GT9 & XPT
    BSP --> INDEV
    BSP --> ACT
```

### 在 BSP 模块树中的位置

```mermaid
graph LR
    HAL["硬件抽象层"]
    BSP["bsp"]
    BBI["bsp_bsp_board_initialization"]
    BTC["bsp_touch_controllers\n(current module)"]
    BSD_SPI["bsp_display_drivers_spi"]
    BSD_I80["bsp_display_drivers_i80"]
    BSD_RGB["bsp_display_drivers_rgb"]
    BUS["bsp_bus_drivers"]
    IOX["bsp_io_expanders"]
    PHY["bsp_physical_inputs"]

    HAL --> BSP
    BSP --> BBI
    BSP --> BTC
    BSP --> BSD_SPI
    BSP --> BSD_I80
    BSP --> BSD_RGB
    BSP --> BUS
    BSP --> IOX
    BSP --> PHY

    BBI --> BTC
    BBI --> BUS
```

---

## 驱动说明

### touch_ft5x06 — FocalTech FT5x06 系列（I2C 电容式）

**来源：** `hardware/common/drivers/touch_ft5x06/`

FT5x06 驱动面向 FocalTech FT5206/FT5306/FT5406 及兼容 IC。所有寄存器地址均为 8 位。

**主要特性：**
- 初始化时探测一个以 0 结尾的、最多包含两个候选 I2C 地址的列表——开发板出厂时可能使用其中任一地址，取决于上拉电阻。
- 在探测循环中，将厂商推荐的校准阈值（`THGROUP`、`THPEAK`、`THCAL`、`THWATER`、`THTEMP`、`THDIFF`、`PERIODACTIVE`、`PERIODMONITOR`）写入每个候选地址；第一个返回 ACK 的地址被保留。
- 可以从设备本身自动发现屏幕分辨率：当配置中 `x_max`/`y_max` 为 0 时，进入测试模式（`FT5X06_TEST_STATE`）并读取寄存器 `0x0C–0x0F`。
- 中断引脚仅作为**提示**使用——ISR 设置 `volatile bool _touch_active`；真正的依据是 I2C 寄存器。
- 所有 I2C 事务均设置 50 ms 超时，以避免阻塞 LVGL 任务。

**初始化序列：**
1. 将 INT 引脚拉低（输出模式），作为复位前的地址选择。
2. 翻转 RST 引脚：低电平（10 ms）→ 高电平（10 ms）。
3. 将 INT 引脚重新配置为浮空输入，并在下降沿触发 ISR。
4. 遍历 `i2c_addr[]`：写入校准寄存器，读取 Vendor/Firmware ID。第一个成功的地址生效。
5. 若 `x_max`/`y_max` == 0：在测试模式下读取分辨率寄存器，然后恢复工作模式。
6. 若已配置，则对轴范围应用 `swap_xy`。

---

### touch_ft6336u — FocalTech FT6336U（I2C 电容式）

**来源：** `hardware/common/drivers/touch_ft6336u/`

FT6336U 是用于较小面板的单一固定地址电容式控制器。

**主要特性：**
- 单一 I2C 地址（无探测循环）。使用对 Chip ID（`0xA3`）的**真实寄存器读取**作为设备探测，因为零长度 I2C 写入在 ESP-IDF 旧版 I2C 驱动下不可靠，即使设备存在也会返回 `ESP_ERR_TIMEOUT`。
- **中断 + 状态跟踪的混合方式：** FT6336U 在手指抬起时并不总是触发中断。驱动维护一个 `_was_pressed` 标志，并持续轮询寄存器直到观察到 `touch_points == 0`，确保 LVGL 始终收到干净的 `LV_INDEV_STATE_RELEASED` 状态转换。
- 当接有 INT 引脚时支持中断模式（`FT6336U_INTERRUPT_MODE = 1`），当 `int_pin == -1` 时回退到纯轮询模式（`FT6336U_INTERRUPT_MODE = 0`）。
- 探测前必须执行硬件复位序列——设备处于复位状态时不会在 I2C 上响应。

**抬起检测逻辑：**

```
ISR fires  → _touch_active = true
           → read registers → is_pressed = true → _was_pressed = true
Next tick  → _touch_active = false  BUT _was_pressed = true → still read registers
           → touch_points = 0 → is_pressed = false → _was_pressed = false → stop polling
```

---

### touch_gt911 — Goodix GT911（I2C 电容式）

**来源：** `hardware/common/drivers/touch_gt911/`

GT911 是一款 5 点电容触摸控制器，广泛用于较大的 ESP32-S3 屏幕上。
所有寄存器地址均为 16 位。

**主要特性：**
- **通过 INT 引脚进行地址绑定：** GT911 在硬件复位期间采样 INT 引脚电平，
  以选择其 I2C 地址。驱动在 RST 翻转期间将 INT 保持为低电平（默认选择 0x5D），
  随后将 INT 重新配置为中断输入。
- 通过读取 Product ID 寄存器（`0x8140`）探测以 0 结尾的候选地址列表。
- 当配置值为 0 时，从 `GT911_XY_MAX_REG`（`0x8048`）自动发现分辨率。
  该 4 字节寄存器中，X-max（小端序）位于字节 0–1，Y-max 位于字节 2–3。
- 状态寄存器 `0x814E`：位 7 = 缓冲区就绪，位 3:0 = 活跃触摸点数量。
  驱动**必须在每次读取后向 `0x814E` 写入 0** 以确认缓冲区；否则
  中断线将停滞。
- 所有 I2C 事务都使用 16 位地址前缀（两个寄存器地址字节）。

**I2C 地址绑定摘要：**

| RST 期间的 INT 电平 | I2C 地址 |
|----------------------|------------|
| LOW（驱动默认） | 0x5D |
| HIGH | 0x14 |

---

### touch_xpt2046 — XPT2046（SPI 电阻式）

**来源：** `hardware/common/drivers/touch_xpt2046/`

XPT2046 是一款电阻式 ADC 触摸控制器。它与 I2C 电容式驱动有本质区别：
它没有内部事件缓冲区，需要压力校验，并且与显示屏共用 SPI 总线。

**主要特性：**
- **SPI 总线由板级代码拥有。** 驱动在配置时接收一个函数指针
  `touch_xpt2046_read_reg12_fn_t`。开发板的 `touch_xpt2046_def.h`
  提供了一个使用 `spi_device_transmit()` 的静态内联实现。XPT2046 通过
  `spi_bus_add_device()` 作为第二个设备添加到显示屏的 SPI 总线上。
- **无 ISR。** IRQ 引脚在每个读取周期通过 `gpio_get_level()` 同步采样。
- **压力校验：** 读取 `CMD_Z1_READ` 和 `CMD_Z2_READ`；计算
  `z = z1 + 4095 − z2`。如果 `z < touch_threshold`，则拒绝该读数。
- 原始 ADC 值为 12 位（0–4095）。`invert_x`/`invert_y` 以 4095（ADC 量程）
  为基准进行镜像，而不是以 `x_max`（屏幕分辨率）为基准。
- 无坐标自动发现 — `x_max`/`y_max` 必须始终在配置中设置。

**SPI 事务格式（半双工）：**
```
┌──────────────┬─────────────────────────────┐
│  CMD (8-bit) │  RX 16-bit → right-shift 3  │
└──────────────┴─────────────────────────────┘
```

---

## 公共 API

所有四个驱动都提供相同的五函数接口：

```c
/* Initialize the controller.
 * Must be called after the underlying bus (I2C or SPI) is ready.
 * Safe to call only once — subsequent calls return ESP_OK immediately. */
esp_err_t touch_xxx_configure(const touch_xxx_config_t *config);

/* Read current touch state. Non-blocking.
 * Called from touch_read_cb() at ~10 ms intervals on Core 1.
 * Returns { is_pressed=false, x=-1, y=-1 } when idle. */
touch_xxx_data_t touch_xxx_read(void);

/* Return the configured or auto-discovered horizontal resolution. */
uint16_t touch_xxx_get_x_max(void);

/* Return the configured or auto-discovered vertical resolution. */
uint16_t touch_xxx_get_y_max(void);

/* Release GPIO ISR handler and reset internal driver state.
 * Subsequent calls to touch_xxx_read() return not-pressed. */
void touch_xxx_deinit(void);
```

### 返回数据结构（四个驱动完全相同）

```c
typedef struct {
    bool    is_pressed;   /* true while the panel is being touched */
    int16_t x;            /* logical X coordinate; -1 when not pressed */
    int16_t y;            /* logical Y coordinate; -1 when not pressed */
} touch_xxx_data_t;
```

---

## 配置结构

### FT5x06 与 GT911 — I2C，多地址探测

```c
typedef struct {
    uint8_t     i2c_addr[3];   /* 0-terminated list of candidate I2C addresses  */
    i2c_port_t  i2c_port;      /* ESP-IDF I2C port number                        */
    int         i2c_clk_speed; /* I2C bus clock in Hz                            */
    int8_t      rst_pin;       /* RST GPIO; -1 = not wired                       */
    int8_t      int_pin;       /* INT GPIO; -1 = pure polling mode               */
    bool        swap_xy;       /* swap logical X and Y axes                      */
    bool        invert_x;      /* mirror on X axis                               */
    bool        invert_y;      /* mirror on Y axis                               */
    uint16_t    x_max;         /* horizontal resolution; 0 = auto-discover       */
    uint16_t    y_max;         /* vertical resolution;   0 = auto-discover       */
} touch_ft5x06_config_t;
/* touch_gt911_config_t has the same field layout */
```

### FT6336U — I2C，单地址

```c
typedef struct {
    uint8_t     i2c_addr;      /* fixed I2C address (not a probe list)  */
    i2c_port_t  i2c_port;
    int         i2c_clk_speed;
    int8_t      rst_pin;
    int8_t      int_pin;
    bool        swap_xy;
    bool        invert_x;
    bool        invert_y;
    uint16_t    x_max;
    uint16_t    y_max;
} touch_ft6336u_config_t;
```

### XPT2046 — SPI 电阻式

```c
/* Board-supplied SPI read callback: sends one 8-bit command, returns 12-bit result */
typedef uint16_t (*touch_xpt2046_read_reg12_fn_t)(uint8_t reg);

typedef struct {
    int8_t                          irq_pin;          /* IRQ GPIO; -1 = not wired           */
    touch_xpt2046_read_reg12_fn_t   read_reg12_fn;    /* board-supplied SPI read callback    */
    uint16_t                        touch_threshold;  /* minimum pressure z to qualify touch */
    bool                            swap_xy;
    bool                            invert_x;
    bool                            invert_y;
    uint16_t                        x_max;            /* panel resolution (not ADC range)    */
    uint16_t                        y_max;
} touch_xpt2046_config_t;
```

## 开发板与驱动映射

| 开发板 | 触摸驱动 | 总线 | 备注 |
|-------|-------------|-----|-------|
| `esp32_2432s028r` | XPT2046 | 与 ILI9341 共享 SPI | 电阻式 |
| `esp32_3248s035c` | FT5x06 | I2C | 电容式 |
| `esp32_3248s035r` | XPT2046 | 与 ST7796 共享 SPI | 电阻式；开发板带有 `touch_calibrate()` |
| `esp32s3_4827s043c` | FT6336U | I2C | 电容式 |
| `esp32s3_8048_touch_lcd_7` | GT911 | I2C | 电容式；5 点 |
| `esp32s3_8048s043c` | GT911 | I2C | 电容式；5 点 |
| `esp32s3_8048s050c` | GT911 | I2C | 电容式；5 点 |
| `esp32s3_8048s070c` | GT911 | I2C | 电容式；5 点 |
| `esp32s3_bzm_tft35_gt911` | GT911 | I2C | 电容式；开发板名称中包含芯片型号 |
| `esp32s3_hmi43v3` | FT5x06 | I2C | 电容式 |
| `esp32s3_zx3d50ce02s_usrc_4832` | FT5x06 | I2C | 电容式 |
| `pibot_pendant_v1_0` | XPT2046 | 与 ILI9341 共享 SPI | 电阻式；同时带有编码器 / 按键 / 电位器 |
| `dlc32_max_lcd` | *(无)* | — | 仅显示；不存在 `init_touch_controller` |
| `fysetc_wifi_pro` | *(无)* | — | 无显示与触摸 |

---

## 初始化顺序

以下顺序适用于所有以 `ESP3D_TOUCH_FEATURE=1` 编译的开发板。
它在 LVGL 启动之前由 `board_init()` 执行一次。

```mermaid
sequenceDiagram
    participant B as board_init
    participant BUS as 总线驱动
    participant DRV as touch_xxx_configure
    participant LVGL as LVGL

    B->>BUS: bus_i2c_init 或 spi_bus_add_device
    BUS-->>B: ESP_OK

    B->>DRV: 使用配置结构体的 touch_xxx_configure
    DRV->>DRV: 验证配置和引脚
    DRV->>DRV: 配置 RST 和 INT GPIO 引脚
    note over DRV: 仅 I2C 驱动
    DRV->>DRV: 硬件复位：RST 拉低 10ms，然后拉高 10ms
    DRV->>DRV: 安装 ISR 服务并添加 INT 引脚处理程序
    DRV->>BUS: 探测 I2C 地址、写入校准寄存器、读取芯片 ID
    DRV->>DRV: 如果配置值为 0，则自动探测 x_max 和 y_max
    DRV->>DRV: 对已存储的轴限位应用 swap_xy
    DRV-->>B: ESP_OK

    B->>LVGL: lv_indev_create
    B->>LVGL: lv_indev_set_type POINTER
    B->>LVGL: lv_indev_set_read_cb touch_read_cb
    B->>LVGL: lv_timer_set_period 10ms
```

---

## 触摸读取数据流

LVGL 每 10 ms 在 Core 1 上调用 `touch_read_cb()`。该回调轮询驱动，
并将结果转换为 LVGL 输入设备状态，其中包含一个唤醒仲裁步骤：

```mermaid
flowchart TD
    T["LVGL read timer\n10 ms - Core 1"] --> CB["touch_read_cb(indev, data)"]
    CB --> DRV["touch_xxx_read()"]

    DRV --> GATE{INT / IRQ pin\nwired?}
    GATE -- 无引脚 --> RDBUS["读取总线寄存器（始终）"]
    GATE -- "flag clear AND\nnot _was_pressed" --> IDLE["Return not-pressed\nNo bus transaction"]
    GATE -- "flag set OR\n_was_pressed" --> RDBUS

    RDBUS --> PARSE["Parse raw coordinates\nApply swap_xy, invert_x, invert_y"]
    PARSE --> DATA["touch_xxx_data_t\n{ is_pressed, x, y }"]

    DATA -- 未按下 --> REL["data.state = RELEASED\nOn leading-edge release:\nactivity_process_event()"]

    DATA -- is_pressed --> FIRST{"First press?\nlast_pressed was false"}
    FIRST -- 是 --> ACT["activity_process_event()"]
    ACT -- 显示屏处于休眠状态 --> CONSUMED["data.state = RELEASED\ntouch_consumed_for_wakeup = true"]
    ACT -- 显示屏处于唤醒状态 --> LVGLP["data.state = PRESSED\ndata.point = x, y"]

    FIRST -- "否：继续按下" --> CHK{touch_consumed\n_for_wakeup?}
    CHK -- 是 --> SUPPRESS["data.state = RELEASED"]
    CHK -- 否 --> LVGLP
```

---

## 各驱动的中断策略

每个驱动根据硬件保证以不同方式优化总线使用：

```mermaid
graph TD
    subgraph S1["FT5x06 / GT911 - 中断作为严格提示"]
        A1["ISR：_touch_active = true"] --> B1{"_touch_active?"}
        B1 -- 否 --> C1["跳过总线读取（空闲）"]
        B1 -- 是 --> D1["清除标志\n读取寄存器\n权威数据源"]
    end

    subgraph S2["FT6336U - 混合提示 + 释放跟踪"]
        A2["ISR：_touch_active = true"] --> B2{"_touch_active\nOR _was_pressed?"}
        B2 -- 否 --> C2["跳过总线读取"]
        B2 -- 是 --> D2["Clear flag\nRead registers\nUpdate _was_pressed"]
        D2 --> E2{"_was_pressed？"}
        E2 -- 是 --> B2
        E2 -- 否 --> C2
    end

    subgraph S3["XPT2046 - 同步 IRQ + 压力门控"]
        A3["gpio_get_level(irq_pin)"] --> B3{"Level == 0？"}
        B3 -- 否 --> C3["跳过 SPI 读取"]
        B3 -- 是 --> D3["Read Z1, Z2\nz = Z1 + 4095 - Z2"]
        D3 --> E3{"z >= threshold？"}
        E3 -- 否 --> C3
        E3 -- 是 --> F3["读取 X、Y ADC\n12 位，0-4095"]
    end
```

---

## 坐标变换流水线

所有驱动都按相同的固定顺序应用变换，以保证无论物理屏幕方向如何，
逻辑轴语义都保持一致：

```mermaid
flowchart LR
    RAW["原始 x、y\n来自硬件"] --> SWAP{"交换 XY？"}
    SWAP -- 是 --> SWAPD["x, y = y, x"]
    SWAP -- 否 --> INVX
    SWAPD --> INVX{"反转 X？"}
    INVX -- "是（I2C）" --> INVXD_I2C["x = x_max - x"]
    INVX -- "是（SPI）" --> INVXD_SPI["x = 4095 - x"]
    INVX -- 否 --> INVY
    INVXD_I2C --> INVY{"反转 Y？"}
    INVXD_SPI --> INVY
    INVY -- 是 --> INVYD["y = y_max - y\n或对于 XPT2046 为 4095 - y"]
    INVY -- 否 --> LOGICAL
    INVYD --> LOGICAL["逻辑 x, y\n上报给 LVGL"]
```

> **顺序至关重要：** `swap_xy` 必须位于 `invert_x`/`invert_y` 之前，这样反转
> 始终在任何旋转之后作用于逻辑轴，而不是物理轴。

---

## 设计决策与约束

### 较短的 I2C 超时（50 ms）

所有 I2C 驱动对每笔事务都使用 `pdMS_TO_TICKS(50)`。触摸读取回调在
LVGL 任务（Core 1）内运行。一笔挂起的 I2C 事务会阻塞整个 UI 渲染器。
50 ms 的上限确保 LVGL 在总线出错时优雅降级，而不是锁死显示屏。

### 中断作为提示，寄存器作为真相

电容式控制器在每个新触摸事件时都会将 INT 拉低产生脉冲。然而，FT6336U
在手指释放时不能可靠地触发中断。仅将中断用作唤醒提示 ——
以寄存器内容为最终状态 —— 可避免遗漏释放事件。当没有连接 INT 引脚时，
使用纯轮询，对上层 BSP 层没有功能差异。

### XPT2046 的共享 SPI 总线

XPT2046 在任何受支持的开发板上都没有专用 SPI 总线 —— 它始终与显示控制器
共享总线（通过 `spi_bus_add_device()` 添加），并使用自己的 CS 引脚。注入
`read_reg12_fn` 回调使总线管理逻辑保留在板级代码中（SPI 设备句柄所在位置），
并使驱动完全与物理总线无关。

### 唤醒触摸消耗

`touch_read_cb()` 在每次按压的上升沿调用 `activity_process_event()`。当
活动管理器报告显示屏此前处于睡眠状态时，该触摸被标记为
`touch_consumed_for_wakeup = true`，并在整个按压周期内从 LVGL 的事件队列中
抑制。这可以防止用户仅为从屏幕超时状态唤醒屏幕而触摸屏幕时，
触发意外的 UI 操作。

### `ESP3D_TOUCH_FEATURE` 构建保护

`board_init.c` 中所有与触摸相关的代码都包裹在 `#if (ESP3D_TOUCH_FEATURE)` 中。
没有触摸屏的开发板（`dlc32_max_lcd`、`fysetc_wifi_pro`）可以干净地编译，
不会引入任何触摸驱动头文件或 GPIO ISR 注册。

---

## 依赖

| 依赖 | 作用 |
|-----------|------|
| `driver/i2c` (ESP-IDF) | FT5x06、FT6336U、GT911 的 I2C 事务 |
| `driver/spi_master` (ESP-IDF) | XPT2046 的 SPI 总线设备管理（板级） |
| `driver/gpio` (ESP-IDF) | RST、INT、IRQ 引脚配置与 ISR 安装 |
| `freertos/task.h` | I2C 驱动中用于复位时序的 `vTaskDelay()` |
| `esp3d_log` | `esp3d_log()` / `esp3d_log_e()` 诊断宏 |
| [bsp_bus_drivers](bsp_bus_drivers.md) | `bus_i2c_init()` 在配置任何 I2C 触摸驱动之前初始化共享 I2C 总线 |
| [bsp_bsp_board_initialization](bsp_bsp_board_initialization.md) | 通过 `init_touch_controller()` 和 `touch_read_cb()` 使用驱动 |

---

## 相关文档

- [BSP 开发板初始化](bsp_bsp_board_initialization.md) — `board_init()` 如何调用
  `init_touch_controller()` 并将 `touch_read_cb()` 接入 LVGL
- [BSP 总线驱动](bsp_bus_drivers.md) — `bus_i2c_init()` 必须在任何 I2C
  触摸驱动之前调用
- [BSP 显示驱动 SPI](bsp_display_drivers_spi.md) — XPT2046 共享由显示驱动
  初始化的 SPI 总线；`spi_bus_add_device()` 将其作为第二个设备附加
- [BSP 控制事件](bsp_bsp_control_events.md) — 各开发板的控制事件类型，
  与触摸设置一起在 `board_init()` 中注册
- [显示驱动架构](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) — 物理与逻辑
  分辨率、旋转数学以及 SPI/RGB 面板架构
