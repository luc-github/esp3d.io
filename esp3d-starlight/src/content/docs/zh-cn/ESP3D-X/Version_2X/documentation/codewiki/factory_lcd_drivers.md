---
title: "出厂 LCD 驱动"
---

# 出厂 LCD 驱动

## 概述

`factory_lcd_drivers` 模块提供特定于开发板的显示驱动，仅供 **出厂应用程序（Factory Application）** 使用 —— 也就是在制造阶段刷写的极简 ESP-IDF 应用。每个驱动都是一个精简、自包含的 C 文件，负责初始化面板控制器、驱动背光，并把来自出厂应用 [`factory_graphics`](factory_graphics.md) 光栅化器（`gfx.c`）的矩形像素区域绘制到屏幕上。

这些驱动与主固件栈**有意隔离**：它们不依赖 LVGL，不调用 `esp3d_log`，在原始 SPI 主机就够用的情况下也不引入 `esp_lcd` 厂商驱动层。这使得出厂二进制文件保持小巧，并且可以从全新的、未初始化的闪存完整启动。

在所有受支持的开发板中，共涵盖三类不同的硬件接口：

| 接口 | 控制器 | 开发板 |
|---|---|---|
| SPI | ILI9341 | `pibot_pendant_v1_0` |
| SPI | ST7796 | `esp32_3248s035c` · `esp32_3248s035r` · `esp32s3_bzm_tft35_gt911` |
| Intel 8080 (I80) | RM68120 | `esp32s3_hmi43v3` |
| Intel 8080 (I80) | ST7796 I80 | `esp32s3_zx3d50ce02s_usrc_4832` |
| RGB 并行 | ST7262 | `esp32s3_8048s043c` · `esp32s3_8048s050c` |

> **范围说明：** 模块树中的 `factory_lcd_drivers` 节点只显式列出了 ST7796-SPI 和 ST7262 文件。RM68120、ST7796-I80 和 ILI9341 驱动是 [`factory_hardware_drivers`](factory_app.md) 中的同级模块，但它们承担完全相同的架构角色，因此在此一并说明，以呈现完整的全貌。

---

## 架构

```mermaid
graph TD
    subgraph Factory_App["工厂应用"]
        GFX["gfx.c\n(像素光栅化器)"]
        MAIN["main.c\n(app_main)"]
    end

    subgraph LCD_Drivers["工厂 LCD 驱动"]
        ILI["ili9341.c\nSPI · pibot_pendant_v1_0"]
        ST7796_SPI["st7796.c\nSPI · 3248s035c/r · bzm_tft35"]
        RM["rm68120.c\nI80 · hmi43v3"]
        ST7796_I80["st7796_i80.c\nI80 · zx3d50ce02s"]
        ST7262["st7262.c\nRGB · 8048s043c/050c"]
    end

    subgraph HW_Components["共享硬件组件"]
        DISP_ST7262["disp_st7262\nhardware/drivers_video_rgb"]
        BSP_RM68120["disp_rm68120\nhardware/drivers_video_i80"]
        BSP_ST7796_I80["disp_st7796_i80\nhardware/drivers_video_i80"]
    end

    subgraph ESP_IDF["ESP-IDF"]
        SPI_MASTER["spi_master 驱动"]
        ESP_LCD["esp_lcd_rgb_panel"]
        GPIO["gpio 驱动"]
    end

    GFX -->|"flush(x0,y0,x1,y1,data,len)"| ILI
    GFX -->|"flush(...)"| ST7796_SPI
    GFX -->|"flush(...)"| RM
    GFX -->|"flush(...)"| ST7796_I80
    GFX -->|"flush(...)"| ST7262

    MAIN -->|"*_init() / *_backlight()"| ILI
    MAIN -->|"*_init() / *_backlight()"| ST7796_SPI
    MAIN -->|"*_init() / *_backlight()"| RM
    MAIN -->|"*_init() / *_backlight()"| ST7796_I80
    MAIN -->|"*_init() / *_backlight()"| ST7262

    ILI --> SPI_MASTER
    ST7796_SPI --> SPI_MASTER
    SPI_MASTER --> GPIO

    ST7262 --> DISP_ST7262
    DISP_ST7262 --> ESP_LCD
    ESP_LCD --> GPIO

    RM --> BSP_RM68120
    ST7796_I80 --> BSP_ST7796_I80
```

---

## 驱动系列

### 1 · SPI 系列（ILI9341 / ST7796）

所有通过 SPI 连接的面板都遵循相同的底层模式：一个静态的 `spi_device_handle_t`、一个 DC（数据/命令）GPIO，以及三个基于 `spi_device_polling_transmit` 构建的基本操作。

```mermaid
classDiagram
    class SPIDriver {
        <<SPI panel family>>
        -spi_device_handle_t spi_dev
        -lcd_cmd(uint8_t cmd)
        -lcd_data(const uint8_t* data, int len)
        -lcd_data_byte(uint8_t val)
        +init() esp_err_t
        +backlight(bool on)
        +flush(x0,y0,x1,y1,data*,len)
    }

    class ILI9341Driver {
        board: pibot_pendant_v1_0
        reset: software (cmd 0x01)
        inversion: ON (cmd 0x21)
        gamma: minimal (none)
    }

    class ST7796Driver_3248s035c {
        board: esp32_3248s035c
        reset: HW or SW (RST may be NC)
        pin_bit() guard for NC pin
        gamma: extended cmd set
    }

    class ST7796Driver_3248s035r {
        board: esp32_3248s035r
        reset: hardware only (RST wired)
        gamma: extended cmd set
    }

    class ST7796Driver_bzm {
        board: esp32s3_bzm_tft35_gt911
        reset: hardware only (RST wired)
        gamma: extended cmd set
    }

    SPIDriver <|-- ILI9341Driver
    SPIDriver <|-- ST7796Driver_3248s035c
    SPIDriver <|-- ST7796Driver_3248s035r
    SPIDriver <|-- ST7796Driver_bzm
```

#### 内部基本操作

| 函数 | DC 引脚状态 | 用途 |
|---|---|---|
| `lcd_cmd(cmd)` | LOW (0) | 发送一个字节的命令寄存器地址 |
| `lcd_data(data, len)` | HIGH (1) | 发送多字节数据负载 |
| `lcd_data_byte(val)` | HIGH (1) | 便捷封装 —— 调用 `lcd_data(&val, 1)` |

这三个辅助函数在每个驱动文件内部都是 `static` 的，绝不会暴露到该文件之外。

#### `pin_bit()` 保护 —— 仅 esp32_3248s035c

`esp32_3248s035c` 面板变体没有 RST 线（`TFT_RST = GPIO_NUM_NC`）。直接在移位表达式 `1ULL << PIN` 中使用编译期常量 `GPIO_NUM_NC`（其值为 `-1`）会触发 `-Wshift-count-negative` 警告，即使它位于运行时的 `GPIO_IS_VALID_GPIO()` 保护之内也是如此。`pin_bit()` 辅助函数解决了这个问题：

```c
static uint64_t pin_bit(gpio_num_t pin) {
    return GPIO_IS_VALID_GPIO(pin) ? (1ULL << pin) : 0ULL;
}
```

当 RST 为 `GPIO_NUM_NC` 时，驱动会退回到软件复位命令（`0x01`）并延时 150 ms，而不是翻转引脚电平。`esp32_3248s035r` 和 `esp32s3_bzm_tft35_gt911` 这两个变体已连接 RST，因此不需要这层保护。

#### ILI9341 与 ST7796 初始化差异

| 步骤 | ILI9341 | ST7796 |
|---|---|---|
| 复位 | 软件复位（0x01）+ 150 ms | 硬件 RST 引脚（低电平 10 ms / 高电平 120 ms） |
| 显示反转 | 开启（命令 0x21） | 无需 |
| Gamma 控制 | 无 | 扩展命令 0xF0 + 表 0xE0 / 0xE1 |
| 像素格式 | RGB565（0x55） | RGB565（0x55） |
| MADCTL 旋转 | 4 项查找表 | 相同的 4 项查找表 |

---

### 2 · Intel 8080（I80）系列（RM68120 / ST7796-I80）

开发板 `esp32s3_hmi43v3` 和 `esp32s3_zx3d50ce02s_usrc_4832` 使用 I80 并行总线控制器。这些开发板的工厂驱动**不会**重新实现面板协议，而是委托给 `hardware/drivers_video_i80` 中的共享 BSP 组件（见 [`bsp_display_drivers_i80`](bsp_display_drivers_i80.md)），只贡献一个文件：一个 ISR 安全的刷新完成回调。

```mermaid
sequenceDiagram
    participant GFX as gfx.c
    participant Driver as 工厂 I80 驱动
    participant BSP as disp_rm68120 / disp_st7796_i80
    participant ISR as IRAM_ATTR 回调

    GFX->>Driver: flush(x0, y0, x1, y1, data, len)
    Driver->>BSP: esp_lcd_panel_draw_bitmap()
    Note over BSP: I80 DMA 传输开始
    BSP-->>ISR: 传输完成中断触发
    ISR->>Driver: xSemaphoreGiveFromISR()
    Driver-->>GFX: 信号量已获取，flush 返回
```

两个 I80 回调都遵循相同的 ISR 安全模式：

```c
static void IRAM_ATTR rm68120_flush_ready_cb(void) {
    BaseType_t xHigherPriorityTaskWoken = pdFALSE;
    xSemaphoreGiveFromISR(s_flush_done_sem, &xHigherPriorityTaskWoken);
    portYIELD_FROM_ISR(xHigherPriorityTaskWoken);
}
```

> **`IRAM_ATTR` 是必需的**——这些回调在中断上下文中执行。将它们放在 Flash 中（默认位置），一旦在 ISR 期间发生缓存缺失，就会导致指令缓存故障。

---

### 3 · RGB 并行系列（ST7262）

开发板 `esp32s3_8048s043c` 和 `esp32s3_8048s050c` 使用由 `esp_lcd_rgb_panel` 驱动的 16 位 RGB 并行接口。出厂驱动是对 `hardware/drivers_video_rgb` 中共享 `disp_st7262` 组件的**轻量封装**（参见 [`bsp_display_drivers_rgb`](bsp_display_drivers_rgb.md)）——与主固件为这些开发板使用的组件完全相同。

与 SPI 系列的主要区别：

| 属性 | SPI / I80 | RGB 并行 |
|---|---|---|
| 帧缓冲区 | 无（像素数据按命令流式传输） | 常驻 PSRAM |
| 传输机制 | 每个区域一条命令 + 数据序列 | `esp_lcd_panel_draw_bitmap()` 复制到 PSRAM |
| DC 引脚 | 必需 | 不适用 |
| 屏幕期望的字节序 | 大端（SPI 约定） | 原生小端 |
| 屏幕依赖 | 独立（无共享组件） | 复用 `disp_st7262` 组件 |

#### 字节交换要求

`gfx.c` 始终生成大端 RGB565 像素——这是所有 SPI 屏幕共用的约定。而 ST7262 的 RGB 接线期望原生小端字节序。驱动在 `st7262_flush()` 内部使用**静态临时缓冲区**来纠正这一点：

```c
/* Swap into scratch — NOT in place.
 * gfx_hline()/gfx_fill_rect() fill their line buffer once and call
 * flush() once per row with the SAME buffer pointer. Swapping in place
 * would flip the bytes back and forth on every call, producing
 * alternating wrong-colour rows. */
static uint16_t scratch[SCREEN_WIDTH];
for (size_t i = 0; i < count; i++) {
    uint16_t v = data[i];
    scratch[i] = (uint16_t)((v >> 8) | (v << 8));
}
esp_lcd_panel_draw_bitmap(s_panel, x0, y0, x1 + 1, y1 + 1, scratch);
```

> 传递给 `flush()` 的 `len` 是**像素数量**，而不是字节数量。这一点在所有开发板的 `gfx.c` 实现中都保持一致。

#### 方向

`esp32s3_8048s043c` 和 `esp32s3_8048s050c` 均以原生横向方向安装。`DISP_ST7262_ORIENTATION_LANDSCAPE` 是纯直通设置——不会应用 `swap_xy` 或 `mirror` 变换，物理分辨率与逻辑分辨率完全相同。这与 `esp32s3_4827s043c`（在主固件 BSP 中有文档说明）形成对比，后者旋转了 90°，物理尺寸与逻辑尺寸并不相同。完整的方向与旋转计算请参阅 [`display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)。

---

## 开发板与驱动映射

```mermaid
graph LR
    subgraph SPI_Boards["SPI 接口"]
        B1["pibot_pendant_v1_0\n320x240 ILI9341"]
        B2["esp32_3248s035c\n480x320 ST7796\nRST = 未连接"]
        B3["esp32_3248s035r\n480x320 ST7796\nRST 已接线"]
        B4["esp32s3_bzm_tft35_gt911\n480x320 ST7796\nRST 已接线"]
    end

    subgraph I80_Boards["Intel 8080 接口"]
        B5["esp32s3_hmi43v3\n800x480 RM68120"]
        B6["esp32s3_zx3d50ce02s_usrc_4832\n480x320 ST7796-I80"]
    end

    subgraph RGB_Boards["RGB 并行"]
        B7["esp32s3_8048s043c\n800x480 ST7262"]
        B8["esp32s3_8048s050c\n800x480 ST7262"]
    end

    B1 --> DRV_ILI["ili9341.c"]
    B2 --> DRV_ST7796["st7796.c"]
    B3 --> DRV_ST7796
    B4 --> DRV_ST7796
    B5 --> DRV_RM["rm68120.c"]
    B6 --> DRV_ST7796_I80["st7796_i80.c"]
    B7 --> DRV_ST7262["st7262.c"]
    B8 --> DRV_ST7262
```

---

## 初始化流程

所有 SPI 和 RGB 驱动都遵循相同的生命周期，由 `app_main` 驱动：

```mermaid
flowchart TD
    START([app_main]) --> INIT["driver_init()"]
    INIT --> GPIO_CFG["配置 GPIO\nDC · LED · RST"]
    GPIO_CFG --> BL_OFF["背光关闭\ngpio_set_level(TFT_LED, 0)"]
    BL_OFF --> BUS_FREE["spi_bus_free()\n清除上一次固件 SW_RESET\n遗留的 SPI 状态"]
    BUS_FREE --> BUS_INIT["spi_bus_initialize()"]
    BUS_INIT --> DEV_ADD["spi_bus_add_device()"]
    DEV_ADD --> RESET{"RST 已接线？"}
    RESET -->|是| HW_RST["硬件复位\nRST 拉低 10ms，再拉高 120ms"]
    RESET -->|否| SW_RST["软件复位\nlcd_cmd(0x01) + 150ms"]
    HW_RST --> SLEEP_OUT["lcd_cmd(0x11) Sleep Out\n+ 120ms 延时"]
    SW_RST --> SLEEP_OUT
    SLEEP_OUT --> MADCTL["MADCTL (0x36)\n旋转方向取自 hw_config.h"]
    MADCTL --> COLMOD["COLMOD (0x3A) = 0x55\n16 位 RGB565"]
    COLMOD --> GAMMA["Gamma 表\n仅 ST7796：0xF0 / 0xE0 / 0xE1"]
    GAMMA --> DISP_ON["lcd_cmd(0x29) Display ON\n+ 50ms"]
    DISP_ON --> RETURN["将 esp_err_t 返回给 app_main"]
    RETURN --> BL_ON["driver_backlight(true)\n继续执行 gfx_init()"]

    style BUS_FREE fill:#fff3cd,stroke:#856404
    style RESET fill:#cfe2ff,stroke:#084298
```

> **SPI 总线预先释放：** 在 ESP-IDF 软件复位之后，SPI2 外设可能仍保留着之前的配置。在 `spi_bus_initialize()` 之前调用 `spi_bus_free()`，在本次启动中总线从未被初始化时是一个防御性的空操作，而在总线已被初始化时则是必要的清理。

---

## 刷新流程（像素传输）

### SPI 刷新（ILI9341 / ST7796）

```mermaid
flowchart TD
    GFX["gfx.c 调用 flush(x0, y0, x1, y1, data, len)"]
    GFX --> COL_CMD["lcd_cmd(0x2A)\n列地址设置"]
    COL_CMD --> COL_DATA["lcd_data(col_bytes, 4)"]
    COL_DATA --> ROW_CMD["lcd_cmd(0x2B)\n行地址设置"]
    ROW_CMD --> ROW_DATA["lcd_data(row_bytes, 4)"]
    ROW_DATA --> MEM_CMD["lcd_cmd(0x2C)\n存储器写入"]
    MEM_CMD --> DC_HIGH["gpio_set_level(DC, 1)"]
    DC_HIGH --> LOOP{"剩余字节数 > 0？"}
    LOOP -->|是| CHUNK["spi_device_polling_transmit\n每次最多传输 4096 字节"]
    CHUNK --> LOOP
    LOOP -->|否| DONE([返回])
```

4096 字节的分块上限由 ESP-IDF 的 SPI DMA 尺寸限制决定。一帧完整的 480×320 RGB565 画面为 307 200 字节，至少需要 75 个分块。

### RGB 并口刷新（ST7262）

```mermaid
flowchart TD
    GFX["gfx.c 调用 flush(x0, y0, x1, y1, data, len)"]
    GFX --> GUARD{"s_panel != NULL？"}
    GUARD -->|否| BAIL([提前返回 - 面板未就绪])
    GUARD -->|是| SWAP["将像素字节序转换写入 scratch[SCREEN_WIDTH]\n从大端转换为本机小端"]
    SWAP --> DRAW["esp_lcd_panel_draw_bitmap\n(panel, x0, y0, x1+1, y1+1, scratch)"]
    DRAW --> PSRAM["RGB 面板 DMA 将 scratch\n复制到 PSRAM 帧缓冲区"]
    PSRAM --> DONE([返回])
```

---

## 旋转支持

所有 SPI 和 I80 控制器都通过 MADCTL 寄存器（`0x36`）支持四种显示方向。出厂驱动使用与主固件相同的 MADCTL 位值：

| `SCREEN_ROTATION` | MADCTL 值 | 说明 |
|---|---|---|
| `0` | `0x28` | 横向（默认） |
| `1` | `0x48` | 纵向 |
| `2` | `0xE8` | 横向翻转 |
| `3` | `0x88` | 纵向翻转 |

`SCREEN_ROTATION` 在各开发板的 `hw_config.h` 中定义。查找时应用的 `& 0x03` 掩码可防止任何意外取值造成的越界访问。

---

## 与主固件驱动的关系

出厂驱动有意与主固件的显示栈保持镜像一致——但与其解耦：

```mermaid
graph TD
    subgraph Main_FW["主固件（BSP / LVGL 路径）"]
        DISP_ST7796_MAIN["disp_st7796/st7796.c\nesp_lcd 厂商驱动"]
        DISP_ST7262_MAIN["disp_st7262 组件\nRGB 面板"]
        DISP_ILI_MAIN["disp_ili9341/disp_ili9341_spi.c\nesp_lcd 厂商驱动"]
    end

    subgraph Factory_FW["工厂应用程序"]
        FACTORY_ST7796["工厂 st7796.c\n纯 spi_master，不使用 esp_lcd"]
        FACTORY_ST7262["工厂 st7262.c\n封装层，复用 disp_st7262"]
        FACTORY_ILI["工厂 ili9341.c\n纯 spi_master，不使用 esp_lcd"]
    end

    DISP_ST7796_MAIN -.->|"初始化序列已镜像"| FACTORY_ST7796
    DISP_ILI_MAIN -.->|"初始化序列已镜像"| FACTORY_ILI
    DISP_ST7262_MAIN -->|"原样复用"| FACTORY_ST7262

    style FACTORY_ST7262 fill:#d1e7dd,stroke:#0f5132
    style DISP_ST7262_MAIN fill:#d1e7dd,stroke:#0f5132
```

- **SPI 屏幕（ILI9341、ST7796）：** 工厂应用直接基于原始 `spi_master` 驱动重新实现初始化序列，不引入 `esp_lcd` 厂商抽象层，也不引入 `esp3d_log`。初始化序列以及 MADCTL/gamma 值都与主固件驱动保持一致，使两个应用产生完全相同的显示效果。

- **RGB 并口（ST7262）：** 工厂应用**复用**未经修改的 `hardware/drivers_video_rgb/disp_st7262`。该组件不依赖 LVGL，因此可以直接复用。

- **I80 屏幕（RM68120、ST7796-I80）：** 工厂应用复用 `hardware/drivers_video_i80` 中共享的 I80 组件，仅额外提供 flush-ready 的 ISR 回调。

---

## 与 gfx.c 的集成

工厂驱动完全通过 [`gfx.c`](factory_graphics.md) 所要求的三函数接口来使用：

```c
/* Called once at startup by app_main */
esp_err_t <controller>_init(void);

/* Called after gfx_init() succeeds — turns on the backlight */
void <controller>_backlight(bool on);

/* Called by gfx_flush() — one call per scan line or filled rectangle */
void <controller>_flush(uint16_t x0, uint16_t y0,
                        uint16_t x1, uint16_t y1,
                        const uint16_t *data, size_t len);
```

`gfx.c` 是 `flush()` 的**唯一**调用者。它始终将 `len` 作为像素数量（而非字节数）传入，这一点在所有开发板上都保持一致。`data` 指针可能指向一个会在下次调用时被复用的缓冲区——驱动不得就地修改它。（ST7262 的静态暂存缓冲区正是为此而存在。）

---

## 设计约束

| 约束 | 理由 |
|---|---|
| 不依赖 LVGL | Factory 应用没有 LVGL 协议栈；驱动必须自包含 |
| 不使用 `esp3d_log` | 使 factory 二进制文件独立于主固件的日志子系统 |
| 不做动态内存分配 | 所有驱动状态均为 `static`；驱动层不使用堆 |
| 4096 字节的 SPI 分块 | ESP-IDF SPI DMA 单次传输的大小上限；整屏 blit 必须分块 |
| I80 回调使用 `IRAM_ATTR` | 从 ISR 上下文调用；放在 flash 中会导致指令缓存错误 |
| ST7262 flush 中的静态暂存缓冲区 | 防止字节交换在多次调用之间破坏 `gfx.c` 共享的行缓冲区 |
| init 之前调用 `spi_bus_free()` | 清除 SW_RESET 之后上一版固件遗留的 SPI 外设寄存器状态 |
| 旋转索引使用 `& 0x03` | 防止出现意外的 `SCREEN_ROTATION` 值时越界访问 |

---

## 相关文档

- [`factory_app.md`](factory_app.md) — Factory 应用入口与整体结构
- [`factory_core.md`](factory_core.md) — Factory 应用核心逻辑（菜单、更新操作、视觉反馈）
- [`factory_graphics.md`](factory_graphics.md) — 调用这些驱动的 `gfx.c` 像素光栅化器
- [`factory_touch.md`](factory_touch.md) — 触摸控制器配套驱动
- [`factory_hardware_drivers.md`](factory_app.md) — 完整的 factory 硬件驱动集，包括 ILI9341、RM68120、ST7796-I80、按键、蜂鸣器和编码器
- [`display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) — 主固件显示架构：SPI 与 RGB 并口、物理/逻辑分辨率、方向与旋转计算
- [`bsp_display_drivers_spi.md`](bsp_display_drivers_spi.md) — 主固件 SPI 面板驱动（ILI9341、ST7796）
- [`bsp_display_drivers_rgb.md`](bsp_display_drivers_rgb.md) — 主固件 RGB 并口驱动（ST7262、EK9716、ILI9485）
- [`bsp_display_drivers_i80.md`](bsp_display_drivers_i80.md) — 主固件 I80 面板驱动（RM68120、ST7796-I80）
