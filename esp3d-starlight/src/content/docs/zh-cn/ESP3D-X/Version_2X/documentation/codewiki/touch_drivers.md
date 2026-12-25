---
title: "触摸控制器"
---

# 触摸控制器

`touch_controllers` 模块为所有受支持开发板 SKU 所使用的触摸屏控制器提供了一套统一的底层硬件驱动。每个驱动都是自包含的、静态分配的，并对外提供一致的 C API，因此无论底层芯片是什么，板级 BSP 都可以用相同的方式调用它。

共支持五种控制器：

| 驱动 | 技术 | 总线 | 开发板 |
|---|---|---|---|
| **AXS5106L**（a14） | 电容式（I²C） | I²C，新的 `driver/i2c_master.h` API | [`ESP32_S3_TOUCH_LCD_1_47`](esp32_s3_touch_lcd_1_47.md) |
| **FT5x06** | 电容式（I²C） | I²C | `esp32s3_hmi43v3`、`esp32s3_zx3d50ce02s_usrc_4832` |
| **FT6336U** | 电容式（I²C） | I²C | `pibot_pendant_v1_0` |
| **GT911** | 电容式（I²C） | I²C | `esp32_3248s035c`、`esp32s3_4827s043c`、`esp32s3_8048s043c`、`esp32s3_8048s050c`、`esp32s3_8048s070c`、`esp32s3_bzm_tft35_gt911`、`esp32s3_8048_touch_lcd_7` |
| **XPT2046** | 电阻式（SPI） | SPI（硬件或软件） | `esp32_2432s028r`、`esp32_3248s035r` |

---

## 架构

```mermaid
graph TD
    subgraph BSP["板级支持包（按板划分）"]
        BSP_INIT["init_touch_controller()"]
        BSP_CB["touch_read_cb() - LVGL 输入设备回调"]
    end

    subgraph BUS["总线驱动"]
        I2C["bus_i2c\n（共享 I²C）"]
        SWSPI["bus_sw_spi\n（软件模拟 SPI）"]
        HWSPI["ESP-IDF SPI\n（硬件 SPI）"]
    end

    subgraph DRIVERS["触摸控制器驱动（本模块）"]
        FT5["touch_ft5x06\n电容式 I²C"]
        FT6["touch_ft6336u\n电容式 I²C"]
        GT9["touch_gt911\n电容式 I²C"]
        XPT["touch_xpt2046\n电阻式 SPI"]
    end

    subgraph LVGL["LVGL（Core 1）"]
        INDEV["lv_indev_t\n（指针设备）"]
    end

    ACT["activity_manager\n（唤醒／屏幕超时）"]

    BSP_INIT -->|"总线初始化后调用 configure()"| I2C
    BSP_INIT -->|"总线初始化后调用 configure()"| SWSPI
    BSP_INIT -->|"总线初始化后调用 configure()"| HWSPI
    I2C --> FT5
    I2C --> FT6
    I2C --> GT9
    SWSPI --> XPT
    HWSPI -->|"read_reg12_fn 回调"| XPT

    BSP_CB -->|"调用 *_read()"| FT5
    BSP_CB -->|"调用 *_read()"| FT6
    BSP_CB -->|"调用 *_read()"| GT9
    BSP_CB -->|"调用 *_read()"| XPT
    BSP_CB -->|"映射为 lv_indev_data_t"| INDEV
    BSP_CB --> ACT
```

驱动位于原始总线层与 LVGL 之间。BSP 负责总线（I²C 或 SPI）以及 LVGL 输入设备注册；驱动负责芯片级协议、GPIO 中断接线和坐标变换。

---

## 源码布局

```
hardware/common/drivers/
├── touch_axs5106/               # a14, new I2C master API (see "AXS5106L" below)
│   ├── touch_axs5106.c
│   ├── touch_axs5106.h
│   └── touch_axs5106_config.h  # touch_axs5106_config_t / touch_axs5106_data_t
├── touch_ft5x06/
│   ├── touch_ft5x06.c          # Driver implementation
│   ├── touch_ft5x06.h          # Public header
│   └── touch_ft5x06_config.h   # touch_ft5x06_config_t / touch_ft5x06_data_t
├── touch_ft6336u/
│   ├── touch_ft6336u.c
│   ├── touch_ft6336u.h
│   └── touch_ft6336u_config.h
├── touch_gt911/
│   ├── touch_gt911.c
│   ├── touch_gt911.h
│   └── touch_gt911_config.h
└── touch_xpt2046/
    ├── touch_xpt2046.c
    ├── touch_xpt2046.h
    └── touch_xpt2046_config.h

boards/<board>/components/bsp/
├── board_init.c                # init_touch_controller(), touch_read_cb()
└── touch_xpt2046_def.h         # Board-specific SPI read callback (XPT2046 boards only)
```

---

## 统一 API

所有驱动都实现相同的概念性 API。类型带有驱动前缀，但结构完全相同（AXS5106L：配置中携带的是由 BSP 创建的 `i2c_master_bus_handle_t`，而不是端口号，见下文）。

### 配置

```c
// Configure and initialize the controller.
// Must be called once after the underlying bus is up.
// Returns ESP_OK on success, ESP_ERR_* otherwise.
esp_err_t touch_ft5x06_configure (const touch_ft5x06_config_t  *config);
esp_err_t touch_ft6336u_configure(const touch_ft6336u_config_t *config);
esp_err_t touch_gt911_configure  (const touch_gt911_config_t   *config);
esp_err_t touch_xpt2046_configure(const touch_xpt2046_config_t *config);
```

### 读取（每次 LVGL tick 时由 `touch_read_cb` 调用）

```c
touch_ft5x06_data_t  touch_ft5x06_read (void);
touch_ft6336u_data_t touch_ft6336u_read(void);
touch_gt911_data_t   touch_gt911_read  (void);
touch_xpt2046_data_t touch_xpt2046_read(void);
```

它们都返回相同的逻辑结构：

```c
typedef struct {
    bool    is_pressed; // true when a touch is detected
    int16_t x;          // X coordinate (after transforms), -1 when not pressed
    int16_t y;          // Y coordinate (after transforms), -1 when not pressed
} touch_<driver>_data_t;
```

### 反初始化

```c
void touch_ft5x06_deinit (void);
void touch_ft6336u_deinit(void);
void touch_gt911_deinit  (void);
void touch_xpt2046_deinit(void);
```

移除 GPIO ISR 处理函数（如适用）并清除已初始化状态。总线本身不会被拆除——这仍然是 BSP 的职责。

### 访问器

```c
uint16_t touch_<driver>_get_x_max(void);
uint16_t touch_<driver>_get_y_max(void);
```

返回经过任何 `swap_xy` 变换**之后**的有效触摸分辨率范围。BSP 在将触摸坐标缩放为显示像素坐标时会使用它。

---

## 配置结构体

### 通用字段（所有 I²C 驱动）

| 字段 | 类型 | 描述 |
|---|---|---|
| `i2c_port` | `i2c_port_t` | ESP-IDF I²C 端口号 |
| `i2c_clk_speed` | `int` | I²C 时钟频率，单位为 Hz |
| `rst_pin` | `int8_t` | 用于硬件复位的 GPIO，未接线时为 `-1` |
| `int_pin` | `int8_t` | 用于中断的 GPIO，未接线时为 `-1` |
| `swap_xy` | `bool` | 返回数据前交换 X ↔ Y |
| `invert_x` | `bool` | 反转 X 轴（`x_max − x`） |
| `invert_y` | `bool` | 反转 Y 轴（`y_max − y`） |
| `x_max` | `uint16_t` | 触摸分辨率宽度；`0` = 从设备读取 |
| `y_max` | `uint16_t` | 触摸分辨率高度；`0` = 从设备读取 |

### 驱动专有字段

#### `touch_ft5x06_config_t` 与 `touch_gt911_config_t`

```c
uint8_t i2c_addr[3];  // Candidate I²C addresses, 0-terminated
```

两款控制器都可以通过出厂跳线设置为不同的 I²C 地址。驱动会按顺序探测每个候选地址，并使用第一个有响应的地址。

#### `touch_ft6336u_config_t`

```c
uint8_t i2c_addr;     // Single fixed I²C address
```

#### `touch_xpt2046_config_t`
XPT2046 采用电阻式触摸和 SPI 接口，因此其配置有很大差异：

```c
typedef struct {
    int8_t irq_pin;                              // IRQ pin, -1 if not wired
    touch_xpt2046_read_reg12_fn_t read_reg12_fn; // Board SPI read callback
    uint16_t touch_threshold;                    // Pressure threshold (Z1+4095-Z2)
    bool swap_xy;
    bool invert_x;
    bool invert_y;
    uint16_t x_max;
    uint16_t y_max;
} touch_xpt2046_config_t;
```

`read_reg12_fn` 回调将驱动与 SPI 总线的所有权解耦：在大多数开发板上，XPT2046 与显示屏共用 SPI 总线，因此该传输必须由板级代码发起。此回调执行一次 16 位 SPI 传输，并返回 12 位 ADC 结果。

---

## 各驱动详情

### FT5x06（电容式、I²C、8 位寄存器地址）

```mermaid
sequenceDiagram
    participant BSP
    participant FT5x06
    participant GPIO
    participant I2C_Bus

    BSP->>FT5x06: touch_ft5x06_configure(&cfg)
    FT5x06->>GPIO: INT 引脚 → OUTPUT，驱动为 LOW
    FT5x06->>GPIO: RST 引脚复位脉冲（10 ms）
    FT5x06->>GPIO: INT 引脚 → INPUT，下降沿中断服务程序
    FT5x06->>I2C_Bus: 探测候选地址（写入校准寄存器，读取 ID）
    FT5x06->>I2C_Bus: 在 TEST_STATE 模式下读取 x/y 最大值（如果配置中没有）
    FT5x06-->>BSP: ESP_OK

    loop LVGL tick（核心 1）
        BSP->>FT5x06: touch_ft5x06_read()
        alt _touch_active == false（INT 引脚已接线）
            FT5x06-->>BSP: {is_pressed=false}
        else
            FT5x06->>I2C_Bus: 读取 TOUCH_POINTS 寄存器（0x02）
            FT5x06->>I2C_Bus: 读取 TOUCH1_XH..YL（0x03 处的 4 个字节）
            FT5x06->>FT5x06: 应用 swap_xy / invert_x / invert_y
            FT5x06-->>BSP: {is_pressed, x, y}
        end
    end
```

**中断策略：** ISR 将 `_touch_active = true`（IRAM 安全，volatile）。当该标志为清除状态且已连接 INT 引脚时，`read()` 会跳过 I²C 事务。该标志在每个读取周期开始时被清除。

**地址探测：** 最多按顺序尝试三个候选地址。驱动在探测期间会向 FT5x06 厂商阈值寄存器写入数据；第一个对所有写入都返回应答的地址即被采用。

**限值自动检测：** 如果配置中 `x_max` 或 `y_max` 为 `0`，驱动会将芯片切换到 `TEST_STATE`（寄存器 `0x00 = 0x40`），从寄存器 `0x0C–0x0F` 读取硬件限值，然后返回 `OP_STATE`。

---

### FT6336U（电容式，I²C，8 位寄存器地址）

```mermaid
sequenceDiagram
    participant BSP
    participant FT6336U
    participant GPIO
    participant I2C_Bus

    BSP->>FT6336U: touch_ft6336u_configure(&cfg)
    FT6336U->>GPIO: RST 引脚复位时序（低电平 20 ms，稳定 300 ms）
    FT6336U->>I2C_Bus: Ping（读取 CHIP_ID 寄存器）
    FT6336U->>I2C_Bus: 写入 DEVICE_MODE、THRESHHOLD、TOUCHRATE_ACTIVE
    FT6336U->>GPIO: INT 引脚 → INPUT，下降沿 ISR（若已接线）
    FT6336U->>I2C_Bus: 写入 INTERRUPT_MODE（触发方式还是轮询）
    FT6336U->>I2C_Bus: 读取 VENDOR_ID、CHIP_ID（仅记录日志）
    FT6336U-->>BSP: ESP_OK

    loop LVGL tick（核心 1）
        BSP->>FT6336U: touch_ft6336u_read()
        alt 无中断且此前未处于按下状态
            FT6336U-->>BSP: {is_pressed=false}
        else
            FT6336U->>I2C_Bus: 突发读取 5 个寄存器：TOUCH_POINTS、XH、XL、YH、YL（0x02-0x06）
            FT6336U->>FT6336U: 应用 swap_xy / invert_x / invert_y
            FT6336U->>FT6336U: 更新 _was_pressed 状态
            FT6336U-->>BSP: {is_pressed, x, y}
        end
    end
```

**中断 + 轮询混合策略：** FT6336U 无法可靠地触发释放中断。`_was_pressed` 标志确保每个周期都重新读取寄存器，直到确认 `touch_points == 0`，从而提供可靠的释放转换。当没有连接 INT 引脚时，芯片被配置为轮询模式（`INTERRUPT_MODE = 0`），所有读取都是无条件执行的。

---

### GT911（电容式、I²C、16 位寄存器地址）

```mermaid
sequenceDiagram
    participant BSP
    participant GT911
    participant GPIO
    participant I2C_Bus

    BSP->>GT911: touch_gt911_configure(&cfg)
    GT911->>GPIO: INT 引脚 → OUTPUT，驱动为 LOW（地址配置跳线）
    GT911->>GPIO: RST 引脚脉冲循环（10 ms）
    GT911->>GPIO: INT 引脚 → INPUT，下降沿中断服务程序
    GT911->>I2C_Bus: 探测候选地址（读取 PRODUCT_ID @ 0x8140）
    GT911->>I2C_Bus: 读取 XY_MAX @ 0x8048（如果 x_max/y_max == 0）
    GT911-->>BSP: ESP_OK

    loop LVGL 时基（核心 1）
        BSP->>GT911: touch_gt911_read()
        alt _touch_active == false（INT 引脚已接线）
            GT911-->>BSP: {is_pressed=false}
        else
            GT911->>I2C_Bus: 读取状态字节 @ 0x814E
            alt status & 0x80 == 0 或 touch_points == 0
                GT911->>I2C_Bus: 向 0x814E 写入 0（清除状态）
                GT911-->>BSP: {is_pressed=false}
            else
                GT911->>I2C_Bus: 读取 4 个坐标字节 @ 0x8150
                GT911->>I2C_Bus: 向 0x814E 写入 0（清除状态）
                GT911->>GT911: 应用 swap_xy / invert_x / invert_y
                GT911-->>BSP: {is_pressed, x, y}
            end
        end
    end
```

**地址绑定：** GT911 在复位序列期间读取 INT 引脚的电平，以在 I²C 地址 `0x5D` 和 `0x14` 之间做出选择。在释放 RST 之前将 INT 拉低，可将器件绑定到 `0x5D`。复位后，该引脚被重新配置为浮空中断输入。随后驱动会探测两个候选地址，以确认实际选中的地址。

**状态寄存器握手：** 每次读取之后，都必须向寄存器 `0x814E` 写入 `0x00`，以确认数据并重新使能中断。跳过此步骤会导致控制器停在上次报告的坐标上。

---

### XPT2046（电阻式，SPI）

```mermaid
sequenceDiagram
    participant BSP
    participant XPT2046
    participant GPIO_IRQ
    participant SPI_Callback

    BSP->>XPT2046: touch_xpt2046_configure(&cfg)
    XPT2046->>GPIO_IRQ: 将 IRQ 引脚配置为输入（电平轮询，不使用 ISR）
    XPT2046-->>BSP: ESP_OK

    loop LVGL tick（核心 1）
        BSP->>XPT2046: touch_xpt2046_read()
        alt IRQ 引脚为高电平（未触碰）
            XPT2046-->>BSP: {is_pressed=false}
        else
            XPT2046->>SPI_Callback: read_reg12_fn(CMD_Z1_READ)
            XPT2046->>SPI_Callback: read_reg12_fn(CMD_Z2_READ)
            XPT2046->>XPT2046: z = Z1 + 4095 - Z2
            alt z < touch_threshold
                XPT2046-->>BSP: {is_pressed=false}
            else
                XPT2046->>SPI_Callback: read_reg12_fn(CMD_X_READ)
                XPT2046->>SPI_Callback: read_reg12_fn(CMD_Y_READ)
                XPT2046->>XPT2046: 应用 swap_xy / invert_x / invert_y
                XPT2046-->>BSP: {is_pressed=true, x (0-4095), y (0-4095)}
            end
        end
    end
```

**SPI 所有权：** 在所有已知开发板上，XPT2046 都与显示屏共用 SPI 总线。驱动无法独占该总线，因为 SPI 主机必须分时复用。取而代之的是，开发板在 `touch_xpt2046_def.h` 中定义了一个 `touch_xpt2046_spi_read_reg12` 内联函数，并在配置中把它作为 `read_reg12_fn` 传入。

**各开发板上的两种 SPI 策略：**
- `esp32_2432s028r`：XPT2046 位于自己独立的位操作（软件）SPI 总线上——回调委托给 `bus_sw_spi_read_reg16`。
- `esp32_3248s035r`：XPT2046 与显示屏共用一条硬件 SPI 总线——回调直接发起一次原始的 `spi_device_transmit`。

**原始 ADC 坐标：** 与 I²C 驱动不同，XPT2046 返回原始的 12 位 ADC 值（0–4095）。BSP 的 `touch_read_cb` 会应用线性校准映射（`TOUCH_CALIBRATION_X_MIN/MAX`），把这些值转换为显示像素坐标。

---

### AXS5106L（电容式，I²C，新版 I²C 主机 API）— a14

由 [ESP32-S3-Touch-LCD-1.47](esp32_s3_touch_lcd_1_47.md) 使用。寄存器用法来自 Waveshare 1.47" 示例（`esp_lcd_touch_axs5106`）：没有初始化序列，也没有固件上传，只有一个复位脉冲，然后是块读取。

**与其他 I²C 驱动的不同之处：**

- 它使用**新版** `driver/i2c_master.h` API（组件需要 `esp_driver_i2c`），而不是通过 `bus_i2c` 的旧版 API。BSP 用 `i2c_new_master_bus()` 创建总线，并把句柄放入 `touch_axs5106_config_t.i2c_bus`；驱动只负责添加自己的设备（`i2c_master_bus_add_device()`，7 位地址，`i2c_clk_speed`）。旧版与新版 API 不能链接进同一个固件（IDF 会在启动时中止），参见 [i2c_new_api_migration.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/roadmap/i2c_new_api_migration.md)。
- **没有重复起始信号**：读取寄存器是先写入寄存器地址、发出一个 STOP，然后再单独读取（`i2c_master_transmit()` + `i2c_master_receive()`）。与 Waveshare 参考实现一样，`i2c_master_transmit_receive()` 在硬件上无法工作。
- **没有中断**：不使用 INT 引脚；每次 `touch_axs5106_read()` 都会读取控制器（I²C 超时设为 50 ms，以缩短 LVGL 的轮询时间）。

`touch_axs5106_configure()`：

1. 已初始化 → `ESP_OK`。`config == NULL` 或没有 `i2c_bus` → `ESP_ERR_INVALID_ARG`。
2. 在**任何 I²C 访问之前**复位（设备只有在退出复位后才会响应）：RST 低电平 10 ms，拉高，然后 50 ms（参考实现等待 10 ms；50 ms 是探测前留出的余量）。
3. 在配置的地址上执行 `i2c_master_probe()`（默认 `TOUCH_AXS5106_I2C_ADDR_DEFAULT` = `0x63`），100 ms。
4. 把设备添加到总线上。

`touch_axs5106_read()` 从寄存器 `0x01` 读取 14 字节（长度沿用参考实现，2 个点；只使用第 1 个点）：

| 字节 | 内容 |
|---|---|
| `buf[1]` 低半字节 | 触摸点数量（1–2 = 按下） |
| `buf[2]` 低半字节、`buf[3]` | 第 1 个点 X（12 位） |
| `buf[4]` 低半字节、`buf[5]` | 第 1 个点 Y（12 位） |

然后是通用的转换链（交换、`x = x_max - x`、`y = y_max - y`）。读取错误时返回 `{is_pressed = false, x = -1, y = -1}`。`touch_axs5106_deinit()` 把设备从总线上移除（总线归 BSP 所有）。

---

## 坐标转换流水线

所有驱动内部都按以下顺序应用相同的可选转换链：

```mermaid
flowchart LR
    RAW["Raw (x, y)\nfrom hardware"] --> SWAP
    SWAP{"swap_xy?"} -->|是| SWAP_DO["x ↔ y"]
    SWAP -->|否| INV_X
    SWAP_DO --> INV_X
    INV_X{"invert_x?"} -->|是| INV_X_DO["x = x_max − x"]
    INV_X -->|否| INV_Y
    INV_X_DO --> INV_Y
    INV_Y{"invert_y?"} -->|是| INV_Y_DO["y = y_max − y"]
    INV_Y -->|否| DONE["变换后的 (x, y)\n返回给 BSP"]
    INV_Y_DO --> DONE
```

这些变换用于处理面板的物理安装方向。当触摸控制器的原生分辨率与显示屏的像素分辨率不一致时，BSP 可能还会再执行一次线性缩放（例如 `esp32s3_4827s043c` 使用 `get_x_max()` / `get_y_max()` 将 GT911 的原生触摸坐标换算为显示屏像素坐标）。

---

## BSP 集成模式

无论选择哪个驱动，每块开发板都遵循相同的两函数模式。

### `init_touch_controller()` —— 由 `board_init()` 调用一次

```c
static esp_err_t init_touch_controller(void) {
    // 1. Initialize the bus (I²C or SPI) — owned by the BSP
    esp_err_t ret = bus_i2c_init(I2C_PORT, SDA_PIN, SCL_PIN, I2C_FREQ_HZ);
    if (ret != ESP_OK) { return ret; }

    // 2. Call the driver configure with a board-specific default config struct
    ret = touch_gt911_configure(&touch_gt911_default_config);
    if (ret != ESP_OK) { return ret; }

    return ESP_OK;
}
```

> **注意：** `esp32s3_hmi43v3` 是一个例外——它的 FT5x06 与 board_init 中其他位置初始化的 I²C 总线共用，因此 `init_touch_controller()` 直接调用 `touch_ft5x06_configure()`，而不调用 `bus_i2c_init`。

### `touch_read_cb()` —— 注册为 LVGL 指针输入设备回调

```c
static void touch_read_cb(lv_indev_t *indev, lv_indev_data_t *data) {
    static bool last_pressed_state        = false;
    static bool touch_consumed_for_wakeup = false;

    touch_<driver>_data_t touch_data = touch_<driver>_read();

    if (touch_data.is_pressed) {
        if (!last_pressed_state) {
            // Transition: released → pressed
            if (activity_process_event()) {          // Wake-up gate
                data->state   = LV_INDEV_STATE_PRESSED;
                data->point.x = touch_data.x;       // (scaled if needed)
                data->point.y = touch_data.y;
                touch_consumed_for_wakeup = false;
            } else {
                touch_consumed_for_wakeup = true;    // Suppress wake-up press
                data->state = LV_INDEV_STATE_RELEASED;
            }
            last_pressed_state = true;
        } else {
            // Sustain press
            data->state   = touch_consumed_for_wakeup
                                ? LV_INDEV_STATE_RELEASED
                                : LV_INDEV_STATE_PRESSED;
            data->point.x = touch_data.x;
            data->point.y = touch_data.y;
        }
    } else {
        if (last_pressed_state) {
            // Transition: pressed → released
            if (!touch_consumed_for_wakeup) {
                activity_process_event();            // Extend screen-on timer
            }
            last_pressed_state        = false;
            touch_consumed_for_wakeup = false;
        }
        data->state = LV_INDEV_STATE_RELEASED;
    }
}
```

**唤醒功耗：** 屏幕超时后的第一次触摸按下会被 `activity_process_event()` 拦截，它会唤醒显示屏并返回 `false`。BSP 会将该次按下从 LVGL 中屏蔽，因此仅用于唤醒屏幕的点击不会同时触发手指下方隐藏的 UI 元素。

此回调运行在 **LVGL 的任务（Core 1）** 中。因此，驱动的 `read()` 函数始终从 Core 1 调用，且阻塞时间不得超过 I²C 超时时间（最多 50 ms）。所有 ISR 处理程序都放在 IRAM 中（`IRAM_ATTR`），并且只设置一个 volatile 标志——它们绝不直接操作 I²C 或 SPI。

---

## 中断处理汇总

```mermaid
flowchart TB
    subgraph ISR["ISR 上下文（IRAM，任意核心）"]
        FLAG["_touch_active = true\n（volatile bool）"]
    end
    subgraph LVGL_TASK["LVGL 任务 - 核心 1"]
        READ["touch_*_read()"]
        CHECK{"INT 引脚已接线？\n+ 标志已设置？\n或 _was_pressed？\n（仅 FT6336U）"}
        I2C_READ["I²C / SPI 总线读取"]
        RETURN_EMPTY["return {is_pressed=false}"]
        RETURN_DATA["return {is_pressed, x, y}"]
    end

    GPIO_INT["GPIO 下降沿（INT/IRQ 引脚）"] --> FLAG
    READ --> CHECK
    CHECK -->|"跳过"| RETURN_EMPTY
    CHECK -->|"读取"| I2C_READ
    I2C_READ --> RETURN_DATA
```

**XPT2046** 没有 ISR：IRQ 引脚在 `read()` 内部通过 `gpio_get_level()` 同步轮询，因为电阻式控制器不会锁存状态寄存器——必须在手指仍然按住时读取原始 ADC 值。

**AXS5106L** 同样没有 ISR：其 INT 引脚在驱动中未接线，每次 `read()` 都执行一次 I²C 块读取。

---

## 内存占用

所有驱动状态都是**静态分配**的——本模块中任何地方都没有使用 `malloc` 或 `new`。每个驱动持有：

- 一份它的 `config_t` 结构体副本
- 少量标量状态变量（`_is_initialized`、`_i2c_addr`、`_x_max`、`_y_max`、`_touch_active`，以及 FT6336U 的 `_was_pressed`）

任何一个固件镜像中都只编译进一个驱动（每个开发板的 BSP 只包含一个触摸驱动组件），因此 RAM 消耗相当于单个驱动——通常 `.bss` 少于 64 字节。

---

## 开发板与驱动对应矩阵

| 开发板 | 驱动 | 总线 | I²C 地址 |
|---|---|---|---|
| `ESP32_S3_TOUCH_LCD_1_47` | AXS5106L | I²C（新的 master API） | `0x63`（固定，探测） |
| `esp32_2432s028r` | XPT2046 | 软件 SPI | — |
| `esp32_3248s035c` | GT911 | I²C | `0x5D`、`0x14`（探测） |
| `esp32_3248s035r` | XPT2046 | 硬件 SPI | — |
| `esp32s3_4827s043c` | GT911 | I²C | `0x5D`、`0x14`（探测） |
| `esp32s3_8048_touch_lcd_7` | GT911 | I²C | `0x5D`、`0x14`（探测） |
| `esp32s3_8048s043c` | GT911 | I²C | `0x5D`、`0x14`（探测） |
| `esp32s3_8048s050c` | GT911 | I²C | `0x5D`、`0x14`（探测） |
| `esp32s3_8048s070c` | GT911 | I²C | `0x5D`、`0x14`（探测） |
| `esp32s3_bzm_tft35_gt911` | GT911 | I²C | `0x5D`、`0x14`（探测） |
| `esp32s3_hmi43v3` | FT5x06 | I²C | `0x38`、`0x3B`（探测） |
| `esp32s3_zx3d50ce02s_usrc_4832` | FT5x06 | I²C | `0x38`、`0x3B`（探测） |
| `pibot_pendant_v1_0` | FT6336U | I²C | `0x38`（固定） |

---

## 相关文档

- **BSP 开发板初始化**（总线初始化、LVGL 注册、显示刷新）：[bsp_board_initialization.md](bsp_board_initialization.md)
- **总线驱动**（I²C、软件 SPI）：[bus_drivers.md](bus_drivers.md)
- **显示驱动**（与 XPT2046 共用总线的 SPI 面板驱动）：[bsp_display_drivers_spi.md](bsp_display_drivers_spi.md)
- **显示驱动架构**（面板类型、RGB/I80、旋转）：[display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)
- **LVGL UI 系统与屏幕架构**：[screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)
- **输入系统**（活动管理器、屏幕超时、唤醒）：[Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md)
