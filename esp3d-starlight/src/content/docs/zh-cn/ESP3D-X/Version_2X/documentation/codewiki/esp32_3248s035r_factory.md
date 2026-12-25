---
title: "esp32_3248s035r_factory"
---

# esp32_3248s035r_factory

## 概述

`esp32_3248s035r_factory` 模块是 ESP32-3248S035R 开发板的**工厂/恢复分区应用程序**——这是一块 3.5″ 320×480 显示屏开发板，配备**电阻式 XPT2046 触摸屏**（`-r` 后缀用于将其与电容式 `-c` 版本区分开）。它作为一个独立的 ESP-IDF C 应用程序运行，不依赖 LVGL，占用 flash 中的 `factory` OTA 槽位，并提供可通过触摸操作的恢复菜单。

只能通过主固件的**软件触发**（`[ESP444]FACTORY` 命令）进入该恢复应用程序。与 [pibot_pendant_v1_0](pibot_pendant_v1_0_factory_app.md) 开发板不同，ESP32-3248S035R **在启动时没有按住任何物理按键**，因此没有自定义 bootloader 钩子。主固件在切换分区之前会备份 `otadata`，工厂应用程序在启动时将其恢复。

它有四项核心职责：

1. 启动时**恢复 OTA 指针**，使从恢复模式断电重启后总能回到正确的应用程序分区。
2. 从 SD 卡**刷写固件**（`esp3dfw.bin`）到 `app0` 或 `app1`。
3. 从 SD 卡**刷写 UI 资源**（`ui_resources.bin`）到 `ui_resources` 分区。
4. **启动分区选择**——在 `app0` 与 `app1` 之间手动切换。

---

## 架构

```mermaid
graph TD
    subgraph "ESP32 闪存布局"
        BL["Bootloader\n0x1000"]
        PT["分区表\n0xC000"]
        BACKUP["OTA 备份扇区\n0xB000"]
        OTA["otadata\n0x10000"]
        FACTORY["factory 分区\n（本应用）"]
        APP0["app0"]
        APP1["app1（可选）"]
        UIRES["ui_resources"]
    end

    subgraph "esp32_3248s035r_factory 应用程序"
        MAIN["main.c\napp_main()"]
        GFX["gfx.c\n极简图形库"]
        ST7796["st7796.c\nSPI TFT 驱动"]
        TOUCH["touch.c\nXPT2046 驱动"]
        BTN["buttons.c\nGPIO 按键"]
        ENC["encoder.c\nPCNT 编码器"]
        BUZ["buzzer.c\n软件模拟蜂鸣器"]
        SD["sdcard.c\nSPI SD 卡挂载"]
        LOG["factory_log.h\n调试开关控制"]
    end

    MAIN --> GFX
    MAIN --> TOUCH
    MAIN --> BTN
    MAIN --> ENC
    MAIN --> BUZ
    MAIN --> SD
    MAIN --> LOG
    GFX --> ST7796

    MAIN -->|"恢复 otadata"| BACKUP
    MAIN -->|"写入固件"| APP0
    MAIN -->|"写入固件"| APP1
    MAIN -->|"写入资源"| UIRES
    MAIN -->|"设置启动分区"| OTA
```

### 关键架构决策

| 决策 | 理由 |
|---|---|
| 不依赖 LVGL | 即使主固件或 `ui_resources` 分区损坏，恢复程序也必须能够启动。完全独立是强制要求。 |
| 共享 SPI 总线（显示屏 + 触摸） | 在该开发板上，XPT2046 与 ST7796 接在同一条硬件 SPI 总线上，使用各自的 CS 引脚。工厂驱动完全沿用主固件的接线方式。 |
| 所有外设引脚默认为 `GPIO_NUM_NC` | 按键、编码器和蜂鸣器的代码路径与 pibot_pendant_v1_0 完全相同。借助 `GPIO_IS_VALID_GPIO()` 的保护判断，这些子系统会静默地不执行任何操作，无需堆砌 `#ifdef`。 |
| OTA 数据备份扇区位于 `0xB000` | 位于分区表（0xC000）之下，按 4 KB 对齐，不与任何分区重叠。需要 `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`，因为 ESP-IDF 默认拒绝写入分区表以下的区域。 |
| 仅触摸导航 | 虚拟的上/下/确定按钮绘制在屏幕底部；`touch_hint_hit_test()` 将整宽度的点击列映射为按钮 ID，在小屏幕上更容易点中。 |

---

## 组件依赖关系图

```mermaid
graph LR
    subgraph "应用层"
        MAIN["main.c"]
    end

    subgraph "UI 层"
        GFX["gfx.c\n绘图图元\n快照"]
        ST7796["st7796.c\nST7796 SPI 驱动\n背光控制"]
        FONT["font11x21\n（内嵌位图）"]
    end

    subgraph "输入层"
        TOUCH["touch.c\nXPT2046 轮询\n（共用 SPI）"]
        BTN["buttons.c\nGPIO + 消抖\n（本板未连接）"]
        ENC["encoder.c\nPCNT 正交编码\n（本板未连接）"]
    end

    subgraph "外设层"
        BUZ["buzzer.c\n位操作方波\n（本板未连接）"]
        SD["sdcard.c\nVFS FAT / SPI"]
    end

    subgraph "Support"
        LOG["factory_log.h\n编译期日志开关"]
        HW["hw_config.h\n引脚与校准常量"]
    end

    subgraph "ESP-IDF 服务"
        OTA_API["esp_ota_ops\nesp_partition\nesp_flash"]
        SPI["spi_master 驱动"]
        GPIO["gpio 驱动"]
        PCNT["pulse_cnt 驱动"]
        VFS["esp_vfs_fat / sdmmc"]
    end

    MAIN --> GFX
    MAIN --> TOUCH
    MAIN --> BTN
    MAIN --> ENC
    MAIN --> BUZ
    MAIN --> SD
    MAIN --> LOG
    MAIN --> OTA_API

    GFX --> ST7796
    GFX --> FONT

    ST7796 --> SPI
    ST7796 --> GPIO
    ST7796 --> HW

    TOUCH --> SPI
    TOUCH --> HW

    BTN --> GPIO
    BTN --> HW

    ENC --> PCNT
    ENC --> GPIO
    ENC --> HW

    BUZ --> GPIO
    BUZ --> HW

    SD --> VFS
    SD --> SPI
    SD --> HW
```

---

## 文件结构

```
boards/esp32_3248s035r/Factory/main/
├── main.c            ← Recovery menu, OTA logic, input dispatch
├── st7796.c          ← ST7796 SPI display driver (standalone, no esp_lcd)
├── gfx.c             ← Minimal graphics: fill, lines, text, snapshot
├── touch.c           ← XPT2046 resistive touch (shared SPI bus)
├── touch.h           ← touch_point_t struct, API declarations
├── buttons.c         ← GPIO button driver with debounce
├── encoder.c         ← PCNT-based rotary encoder
├── buzzer.c          ← Bit-bang buzzer (short feedback beep)
├── sdcard.c          ← SPI SD card VFS FAT mount/unmount
└── factory_log.h     ← Compile-time debug log gate (FACTORY_LOGD)
```

---

## 模块组成

### `main.c` — 恢复应用程序

顶层应用程序。负责协调启动流程、构建菜单、驱动主输入循环，并实现所有闪存操作。

#### 启动流程

```mermaid
flowchart TD
    START(["app_main()"])
    SIL["factory_log_silence_sd_stack()\n在运行时静音 SD/FAT 日志标签"]
    RESTORE["restore_otadata_from_backup()\n检查 0xB000+0x40 处的魔数"]
    DISP["st7796_init()\nst7796_backlight(true)"]
    INPUTS["buttons_init()\nencoder_init()\ntouch_init()\nbuzzer_init()"]
    PROBE_PART["探测分区表\n（has_app1 标志）"]
    PROBE_SD["probe_sd_files()\n挂载 SD，检查 esp3dfw.bin\n和 ui_resources.bin"]
    BUILD_MENU["构建 menu_items[]\n绘制初始菜单"]
    SNAP_GPIO["仅 ENABLE_SNAPSHOT：\n将 GPIO0 配置为快照触发"]
    LOOP(["主输入循环"])

    START --> SIL --> RESTORE --> DISP --> INPUTS --> PROBE_PART --> PROBE_SD --> BUILD_MENU --> SNAP_GPIO --> LOOP
```

**OTA 数据恢复**（`restore_otadata_from_backup`）：从 `0xB000` 处备份扇区内的 `+0x40` 偏移读取魔数 `0xAA55AA55`。如果找到，则将两条 32 字节的 `otadata` 条目复制回 `0x10000`（先擦除这些扇区），然后擦除备份扇区。此操作在显示初始化之前运行——即使恢复之后显示失败，闪存仍处于一致状态。

#### 菜单系统

菜单是一个在启动时构建的 `menu_item_t` 结构体静态数组。菜单项根据启动时检测到的分区映射和 SD 卡内容有条件地添加：

| 菜单项 | 条件 | 动作 |
|---|---|---|
| Boot app0 | 总是 | `MENU_ACTION_BOOT_APP0` |
| Boot app1 | flash 中存在 `app1` 分区 | `MENU_ACTION_BOOT_APP1` |
| SD → app0 | 总是 | `MENU_ACTION_SD_UPDATE_APP0` |
| SD → app1 | flash 中存在 `app1` 分区 | `MENU_ACTION_SD_UPDATE_APP1` |
| SD → resources | 总是 | `MENU_ACTION_SD_UPDATE_RES` |

导航调用 `menu_move(±1)`，在列表边界处循环。选中的项以蓝色框（`MENU_HIGHLIGHT`）和亮蓝色文字（`MENU_HIGHLIGHT_TXT`）高亮显示。SD 文件指示符（`FW` / `RES`）显示在头部区域。

#### 输入分发

所有三种输入源都汇聚到单个 `dispatch_button()` 调用：

```mermaid
flowchart LR
    BUTTONS["button_wait_press(100ms)\n（无操作：引脚 NC）"] --> DISPATCH
    ENCODER["encoder_read()\n（无操作：引脚 NC）"] -->|"enc>0 → BTN_1\nenc<0 → BTN_2"| DISPATCH
    TOUCH["touch_read()\n+ touch_hint_hit_test()"] --> DISPATCH

    DISPATCH["dispatch_button(btn_id)"]
    DISPATCH -->|"BTN_1"| UP["menu_move(-1)\n上"]
    DISPATCH -->|"BTN_2"| DOWN["menu_move(+1)\n下"]
    DISPATCH -->|"BTN_3"| EXEC["execute_selected_action()"]
```

**触摸反馈**：点击时，`draw_button_hint_pressed(vbtn)` 将圆形重新着色为紫色，`buzzer_beep_short()` 提供可听反馈（此处为空操作），80 ms 延时提供视觉停留时间，随后 `draw_button_hints()` 以正常颜色重绘该横条，最后由 `dispatch_button()` 执行动作。

#### 固件刷写状态机

```mermaid
stateDiagram-v2
    [*] --> Mount: action_sd_update(label)
    Mount --> OpenFile: sdcard_mount() 成功
    Mount --> ErrorSD: 挂载失败
    OpenFile --> ValidateSize: fopen /sdcard/esp3dfw.bin
    OpenFile --> ErrorNoFile: 未找到文件
    ValidateSize --> DrawFlashing: 0 < size ≤ partition.size
    ValidateSize --> ErrorSize: 大小无效
    DrawFlashing --> OtaBegin: draw_flashing_screen()
    OtaBegin --> WriteLoop: esp_ota_begin()
    OtaBegin --> ErrorOta: begin 失败
    WriteLoop --> WriteLoop: fread(1024B) → esp_ota_write\ndraw_progress(%)
    WriteLoop --> OtaEnd: written == fw_size
    WriteLoop --> ErrorWrite: I/O 错误
    OtaEnd --> SetBoot: esp_ota_end()
    SetBoot --> Rename: set_boot_partition()\nrename → esp3dfw.ok
    Rename --> Reboot: vTaskDelay(2s)\nesp_restart()
    ErrorSD --> [*]: show_status 红色
    ErrorNoFile --> [*]: show_status 红色
    ErrorSize --> [*]: show_status 红色
    ErrorOta --> [*]: show_status 红色
    ErrorWrite --> AbortOta: esp_ota_abort()\n重命名 → esp3dfw.bad
    AbortOta --> [*]: draw_menu()
```

资源刷写（`action_sd_update_res`）遵循相同的模式，只是使用 `esp_partition_erase_range` + `esp_partition_write` 代替 OTA API，并按名称定位 `ui_resources` 数据分区。两种操作在完成时都会重命名 SD 卡上的源文件：`.bin` → `.ok`（成功）或 `.bin` → `.bad`（失败）。

#### 屏幕布局（320×480 竖屏）

```
┌──────────────────────────────────────┐  y=0
│  ╔══════════════════════════════╗    │
│  ║    Recovery vX.Y.Z          ║    │  title at y=13
│  ╚══════════════════════════════╝    │
│  ─────────────────────────────────  │  y=40
│  Active: app0                        │  y=53
│  SD: FW  RES                         │  y=81
│  ─────────────────────────────────  │  y=104
│                                      │
│  ┌──────────────────────────────┐   │  MENU_START_Y=111
│  │ ▶  Boot app0                 │   │  item height=40px
│  └──────────────────────────────┘   │
│     SD -> app0                       │
│     SD -> resources                  │
│  ─────────────────────────────────  │  STATUS_Y-7
│        Power off to cancel           │  STATUS_Y (or status msg)
│  ─────────────────────────────────  │  BTN_HINT_BASE_Y
│   ⬆ (Up)    ⬇ (Down)    ✓ (OK)    │  virtual touch buttons
└──────────────────────────────────────┘  y=480
```

字体：11×21 px 内嵌位图（`font11x21`）。虚拟按钮圆形半径为 27 px，但点击区域**按三等分列覆盖整个宽度**（每列约 107 px），便于触摸定位。

#### 快照功能（`ENABLE_SNAPSHOT`）

以 `ENABLE_SNAPSHOT` 编译时，按下 BOOT 按钮（GPIO0）会触发一次原始屏幕捕获并写入 SD 卡。`gfx_snapshot_begin(filepath)` 打开文件并写入 8 字节文件头（宽度 + 高度，LE uint32），内容预填为黑色。此后所有 `gfx_flush()` 调用在写入显示器的同时，也会把像素数据（字节序换回原生 RGB565）写入该文件。`gfx_snapshot_end()` 关闭文件。文件命名为 `snap000.raw`、`snap001.raw` 等，可用 `tools/images_converter/raw2png.py` 转换为 PNG。

---

### `st7796.c` — ST7796 SPI 显示驱动

一个独立、精简的 ST7796 TFT 控制器 SPI 主机驱动。它**不**使用 `esp_lcd`，也不使用任何 ESP3D 日志功能——刻意保持自包含，使工厂应用不依赖主固件的组件。

| 函数 | 说明 |
|---|---|
| `st7796_init()` | 释放并重新初始化 SPI 总线（TFT_HOST），挂载设备，通过 RST 引脚硬件复位，发送初始化序列：退出睡眠、MADCTL、像素格式 0x55、gamma 调优 |
| `st7796_backlight(bool on)` | 将 `TFT_LED` GPIO 置为高电平（开）或低电平（关） |
| `st7796_flush(x0,y0,x1,y1,data,len)` | 设置列地址（0x2A）+ 行地址（0x2B）窗口，以 4096 字节的 DMA 块发送 0x2C 像素数据 |
| `lcd_cmd(uint8_t cmd)` | 将 DC 拉低，通过 SPI 轮询发送 1 字节命令 |
| `lcd_data(uint8_t *data, int len)` | 将 DC 拉高，通过 SPI 轮询发送 N 字节 |
| `lcd_data_byte(uint8_t val)` | `lcd_data` 的单字节便捷封装 |

**MADCTL 方向映射**：该开发板要求 MADCTL 为 `0x88`（纵向，仅 Y 镜像）。初始化序列从 4 项的 `rotation_map[]` 中选取，索引来自 `hw_config.h` 中的 `SCREEN_ROTATION`。这与主 BSP 的校正一致：在 `st7796_spi_configure()` 之后应用 `esp_lcd_panel_mirror(handle, false, true)`。

**重入时的 SPI 总线清理**：在 `spi_bus_initialize()` 之前会调用 `spi_bus_free(TFT_HOST)`，以丢弃上一个固件镜像遗留的状态。即使该总线从未初始化过，这样做也是安全的。

> **另请参阅：** [`display_spi_drivers.md`](display_spi_drivers.md)，其中为主固件所用的共享 `disp_st7796` 厂商驱动。出厂驱动的初始化序列源自该文件，但重新实现时未使用 `esp_lcd` 面板抽象层。

---

### `gfx.c` — 极简图形库

一个按行操作、无帧缓冲的图形库。所有绘图都逐行将像素数据直接发送给 `st7796_flush()`，仅使用一个静态的 `line_buf[SCREEN_WIDTH]`——不做堆分配。

#### 绘图 API

| 函数 | 说明 |
|---|---|
| `gfx_init()` | 空操作（无帧缓冲设计；快照按需生成） |
| `gfx_clear(color)` | 逐行用单一颜色填充整个 320×480 屏幕 |
| `gfx_fill_rect(x,y,w,h,color)` | 填充矩形，带屏幕边界裁剪 |
| `gfx_rect(x,y,w,h,color)` | 通过 4 次 `hline`/`vline` 调用绘制轮廓矩形 |
| `gfx_hline(x,y,w,color)` | 使用 `line_buf` 绘制水平线 |
| `gfx_vline(x,y,h,color)` | 垂直线，每个像素一次 `flush` 调用 |
| `gfx_draw_char(x,y,c,fg,bg)` | 从内嵌点阵字体渲染一个 11×21 字符 |
| `gfx_draw_string(x,y,str,fg,bg)` | 渲染以 null 结尾的字符串，到达屏幕边缘即停止 |
| `gfx_snapshot_begin(path)` | 打开 SD 文件，写入 8 字节头，并预填充为黑色 |
| `gfx_snapshot_end()` | 关闭快照文件 |
| `gfx_snapshot_is_capturing()` | 当快照文件处于打开状态时返回 `true` |

**颜色编码**：颜色以原生 RGB565 主机字节序传入。该库在发送给 SPI 之前会在内部做字节交换（`swapped = (c >> 8) | (c << 8)`）。`GFX_RGB565(r,g,b)` 宏用于打包 5/6/5 位。

**快照像素写入路径**（`snap_write`）：接收已字节交换的像素数据（即发送给 SPI 的形式），将每个像素再交换回原生 RGB565，然后 `fseek` 到正确的文件位置（`8 + row × SCREEN_WIDTH × 2 + col × 2`）并写入。这使得在驱动显示的同时也能进行捕获。

---

### `touch.c` / `touch.h` — XPT2046 电阻触摸驱动

与 [`esp32_2432s028r`](esp32_2432s028r.md) 为 XPT2046 使用专用软件模拟 SPI 总线不同，ESP32-3248S035R 将 XPT2046 接到与 ST7796 **相同的硬件 SPI 总线**上，只是使用自己的 CS 引脚（`TOUCH_SPI_CS_PIN`）。触摸设备在 `st7796_init()` 初始化总线之后，通过 `spi_bus_add_device()` 作为第二个 SPI 从设备加入。

#### 数据类型

```c
typedef struct {
    bool    pressed;   // true if touch detected above pressure threshold
    int16_t x;         // calibrated screen X coordinate [0, SCREEN_WIDTH)
    int16_t y;         // calibrated screen Y coordinate [0, SCREEN_HEIGHT)
} touch_point_t;
```

#### 触摸读取数据流

```mermaid
sequenceDiagram
    participant Main as main.c 循环
    participant Touch as touch.c
    participant SPI as SPI 主机（TFT_HOST）
    participant XPT as XPT2046 芯片

    Main->>Touch: touch_read()
    Touch->>SPI: read_reg12(0xB0) Z1
    SPI->>XPT: [0xB0, 0x00, 0x00]（TOUCH_CS 已置为有效）
    XPT-->>SPI: rx[1:2] → z1 = (rx[1]<<8 | rx[2]) >> 3
    Touch->>SPI: read_reg12(0xC0) Z2
    XPT-->>SPI: z2
    Touch->>Touch: z = z1 + 4095 - z2\nz < 300 → not pressed, return
    Touch->>SPI: read_reg12(0xD0) X
    XPT-->>SPI: raw_x（12 位 ADC）
    Touch->>SPI: read_reg12(0x90) Y
    XPT-->>SPI: raw_y（12 位 ADC）
    Touch->>Touch: 应用 SWAP_XY / MIRROR 标志\ncalibrate() → 像素坐标
    Touch-->>Main: touch_point_t {pressed=true, x, y}
```

**压力检测**：使用公式 `z = Z1 + 4095 − Z2`。阈值为 300，用于区分真实触摸与噪声。

**校准**（`calibrate()`）：将原始 12 位 ADC 范围 `[TOUCH_CALIBRATION_X_MIN, TOUCH_CALIBRATION_X_MAX]` 线性映射到屏幕像素 `[0, SCREEN_WIDTH]`。常量和交换/镜像标志定义在 `hw_config.h` 中。

**`read_reg12(cmd)`**：一次全双工 24 位传输——命令字节后跟两个虚拟字节——移入 16 位响应，然后由 `>> 3` 提取 12 位 ADC 值。这与主 BSP 的 `touch_xpt2046_def.h::touch_xpt2046_spi_read_reg12` 所采用的约定一致。

> **电阻式与电容式**：`-r` 变体需要校准常量和压力检测。电容式 `-c` 变体（[esp32_3248s035c_factory.md](esp32_3248s035c_factory.md)）直接报告像素坐标，无需校准。

---

### `buttons.c` — GPIO 按键驱动

最多支持三个按键（`BTN_1`、`BTN_2`、`BTN_3`），映射到 `hw_config.h` 中的 GPIO 引脚。在 ESP32-3248S035R 上，所有按键引脚均为 `GPIO_NUM_NC`。

| 函数 | 描述 |
|---|---|
| `buttons_init()` | 计算 `pin_mask`；若掩码为 0 则完全跳过 GPIO 配置 |
| `button_is_pressed(btn)` | GPIO 电平为低（低电平有效）时返回 `true`；对无效引脚进行保护 |
| `button_wait_press(timeout_ms)` | 以 20 ms 间隔轮询；消抖 50 ms；等待释放；返回 ID 或 `BTN_NONE`。`timeout_ms=0` 表示无限等待。 |
| `pin_bit(gpio_num)` | 有效时返回 `1ULL << pin`，否则返回 `0ULL`——避免对 `GPIO_NUM_NC` 进行负数移位而产生未定义行为 |

主循环中使用的 100 ms 超时可在没有按键按下时，仍保持编码器和触摸轮询的响应性。

---

### `encoder.c` — 旋转编码器驱动

使用 ESP-IDF 的 **PCNT**（脉冲计数器）外设进行正交解码。配置了两个通道：
- **通道 A**：边沿来自 `ENCODER_A_PIN`，电平来自 `ENCODER_B_PIN`
- **通道 B**：边沿来自 `ENCODER_B_PIN`，电平来自 `ENCODER_A_PIN`

正交解码：当 B 为低电平时，通道 A 在上升沿递增、在下降沿递减；通道 B 则相反。1000 ns 毛刺滤波器与主固件的 PCNT 配置一致。

`encoder_read()` 返回自上次调用以来累积的**刻度点击数**（`raw_count / PULSES_PER_DETENT`，默认为 4），然后清除计数器。在主循环中，顺时针旋转映射为 `menu_move(-1)`（向上），逆时针旋转映射为 `menu_move(+1)`（向下）。

在 ESP32-3248S035R 上，两个编码器引脚均为 `GPIO_NUM_NC`：`encoder_init()` 立即返回 `ESP_OK`，`encoder_read()` 始终返回 0。

---

### `buzzer.c` — 位操作蜂鸣器

通过直接翻转 GPIO 生成短促的方波提示音（不使用 PWM/LEDC）。参数：2700 Hz，持续 40 ms（约 108 个半周期）。`buzzer_beep_short()` 使用 `esp_rom_delay_us()`——一个**阻塞调用（约 40 ms）**，仅用于触摸按下反馈，此处短暂停顿可以接受。

在 ESP32-3248S035R 上，`BUZZER_PIN` 为 `GPIO_NUM_NC`——两个函数都由 `GPIO_IS_VALID_GPIO()` 保护，成为静默的空操作。

---

### `sdcard.c` — SPI SD 卡驱动

通过 `sdspi_host` 在 SD 卡上挂载 FAT 文件系统。SPI 总线只初始化一次（`spi_bus_inited` 标志），并在挂载/卸载周期之间复用。SD SPI 主机（`SD_SPI_HOST`）与显示主机（`TFT_HOST`）不同。

| 函数 | 描述 |
|---|---|
| `sdcard_mount()` | 初始化 SPI 总线（仅一次），配置设备 CS 和频率，在 `/sdcard` 调用 `esp_vfs_fat_sdspi_mount()` |
| `sdcard_unmount()` | 调用 `esp_vfs_fat_sdcard_unmount()`，将 `card` 置为 `NULL`；SPI 总线保持已初始化状态，以免干扰 TFT SPI |

挂载成功后，标准 POSIX 文件 I/O 即可在 `/sdcard/` 下使用。所有固件和资源文件都是通过这种方式访问的。

---

### `factory_log.h` — 调试日志开关

一个编译期日志开关，通过 `ENABLE_FACTORY_DEBUG_LOG` CMake 选项独立于 `sdkconfig` 日志级别进行控制。

```c
// Enabled only when ENABLE_FACTORY_DEBUG_LOG=ON
#if FACTORY_LOG_LEVEL
    #define FACTORY_LOGD(tag, fmt, ...) ESP_LOGI(tag, fmt, ##__VA_ARGS__)
#else
    #define FACTORY_LOGD(tag, fmt, ...) do {} while (0)
#endif
```

`factory_log_silence_sd_stack()` 在运行时通过 `esp_log_level_set(..., ESP_LOG_NONE)` 静默 8 个 SD/FAT/SDMMC 日志标签。这在调试构建中是必需的（`FACTORY_LOG_LEVEL=1` 会提高 sdkconfig 的日志上限），以防止 SD 协议栈内部的冗余输出掩盖出厂应用自身的日志。它作为 `app_main()` 中的第一个操作被调用。

---

## OTA 数据备份 / 恢复机制

这是恢复系统最关键的不变量。主固件与出厂应用之间的交互必须完全对称。

```mermaid
sequenceDiagram
    participant Main as Main Firmware\n(esp444.cpp)
    participant Flash as SPI 闪存
    participant Factory as Factory App\n(restore_otadata_from_backup)

    Note over Main: 用户触发 [ESP444]FACTORY
    Main->>Flash: 读取当前的 otadata 条目（0x10000，64B）
    Main->>Flash: 将条目1写入备份扇区（0xB000，32B）
    Main->>Flash: 将条目2写入备份扇区（0xB000+32，32B）
    Main->>Flash: 在（0xB000+0x40）写入魔数 0xAA55AA55
    Main->>Flash: esp_ota_set_boot_partition("factory")
    Main->>Main: esp_restart()

    Note over Factory: app_main() - 首个操作
    Factory->>Flash: 读取（0xB000+0x40）处的魔数
    Flash-->>Factory: 0xAA55AA55 → 备份存在
    Factory->>Flash: 读取条目1（0xB000，32B）
    Factory->>Flash: 读取 entry2 (0xB000+32, 32B)
    Factory->>Flash: 擦除 otadata 扇区 0 (0x10000, 4KB)
    Factory->>Flash: 擦除 otadata 扇区 1 (0x11000, 4KB)
    Factory->>Flash: 写入 entry1 → 0x10000
    Factory->>Flash: 写入 entry2 → 0x11000
    Factory->>Flash: 擦除备份扇区 (0xB000, 4KB)
    Note over Factory: otadata 已完全恢复 - 断电安全
```

**`OTADATA_BACKUP_OFFSET` 约束检查清单（`0xB000`）**：
- 位于 bootloader 结束之后 ✓
- 位于分区表之前（`CONFIG_PARTITION_TABLE_OFFSET = 0xC000`）✓
- 不与任何分区重叠（第一个分区 = 位于 0xD000 的 NVS）✓
- 4 KB 对齐 ✓

**`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`** 必须在出厂应用的 `sdkconfig` 中设置。`esp_flash_erase_region(NULL, 0xB000, ...)` 针对的是第一个分区之下的地址——ESP-IDF 默认会中止此操作。

> **移植提示：** 将此出厂应用适配到新开发板时，必须针对该开发板的闪存布局重新计算 `OTADATA_BACKUP_OFFSET`，并且**相同的值**必须同时出现在此文件和主固件的 `esp444.cpp` 中。

---

## 与电容式变体（`esp32_3248s035c`）的差异

| 方面 | `esp32_3248s035r`（本模块） | `esp32_3248s035c` |
|---|---|---|
| 触摸控制器 | XPT2046（电阻式，SPI） | 电容式（I²C 或专用 SPI） |
| 触摸 SPI 总线 | 与显示屏**共享**（TFT_HOST，第 2 个 CS 引脚） | 独立接口 |
| 触摸校准 | `calibrate()` 根据 `hw_config.h` 中的 ADC 常量进行线性重缩放 | 无需校准 |
| 压力检测 | `z = Z1 + 4095 − Z2`，阈值 300 | 不适用 |
| `touch_init()` | 在 TFT_HOST 上调用 `spi_bus_add_device()` | 不同的初始化方式 |
| 显示驱动（`st7796.c`） | MADCTL `0x88`，通过 `rotation_map[]` 实现 Y 镜像 | 相同的方向逻辑 |
| 自定义 bootloader | 无 | 无 |
| `main.c`、`gfx.c`、`buttons.c`、`encoder.c`、`buzzer.c`、`sdcard.c` | 与 `esp32_3248s035c` 相同 | 与 `esp32_3248s035r` 相同 |

> **另请参阅：** [`esp32_3248s035c_factory.md`](esp32_3248s035c_factory.md)

## 构建系统集成

> **另见：** [`esp32_3248s035r_build_scripts.md`](esp32_3248s035r_build_scripts.md)，了解完整的变体构建系统。

工厂应用通过 `build_scripts/build_one.py`，从 `boards/esp32_3248s035r/Factory/` 作为一个独立的 ESP-IDF 项目构建。主要的 CMake 选项：

| CMake 选项 | 默认值 | 作用 |
|---|---|---|
| `ENABLE_FACTORY_DEBUG_LOG` | OFF | 设为 ON 时：设置 `FACTORY_LOG_LEVEL=1`，启用 `FACTORY_LOGD`，提高 sdkconfig 的日志上限 |
| `ENABLE_SNAPSHOT` | OFF | 设为 ON 时：启用 GPIO0 快照触发以及所有 `gfx_snapshot_*` 函数；需要 SD 卡 |
| `ENABLE_CUSTOM_BOOT_LOADER` | OFF | 必须保持 OFF —— 该开发板没有可在启动时按住的物理按键 |

`common.py` 中的 `build_variant()` 会运行 CMake、生成 UI 资源、将工厂构建产物复制到安装程序目录、打包 `ui_resources_kit`，并记录二进制文件的大小。

---

## 与其他模块的关系

```mermaid
graph TD
    FACTORY["esp32_3248s035r_factory\n(this module)"]

    BSP["esp32_3248s035r_bsp\nMain firmware BSP:\nboard_init, LVGL, control events"]
    BUILD["esp32_3248s035r_build_scripts\nVariant builder"]
    SIBLING_C["esp32_3248s035c_factory\nCapacitive touch variant\n(same menu/gfx logic)"]
    PIBOT["pibot_pendant_v1_0_factory_app\nReference implementation\n(physical buttons/encoder/buzzer)"]
    DISP_DRV["display_spi_drivers\nShared disp_st7796 vendor driver\n(main firmware only)"]
    TOUCH_DRV["touch_drivers\ntouch_xpt2046 vendor driver\n(main firmware only)"]
    DOCS_FACTORY["docs/Factory/\nFactory app and bootloader docs"]

    FACTORY -->|"镜像引脚/校准配置"| BSP
    FACTORY -->|"由……构建"| BUILD
    FACTORY -->|"identical menu/gfx,\ndifferent touch driver"| SIBLING_C
    FACTORY -->|"derived from\n(adds touch-only nav)"| PIBOT
    FACTORY -.->|"独立重新实现的"| DISP_DRV
    FACTORY -.->|"独立重新实现的"| TOUCH_DRV
    FACTORY -->|"参考"| DOCS_FACTORY
```

- **[`esp32_3248s035r_bsp.md`](esp32_3248s035r_bsp.md)**：同一硬件的主固件 BSP —— 包含 LVGL、`board_init()`、`touch_calibrate()` 和 `control_events_init()`。工厂应用有意避免这一依赖。
- **[`esp32_3248s035c_factory.md`](esp32_3248s035c_factory.md)**：电容触摸姊妹开发板的工厂应用。仅 `touch.c`（以及少量方向相关细节）有所不同。
- **[`pibot_pendant_v1_0_factory_app.md`](pibot_pendant_v1_0_factory_app.md)**：确立共享恢复模式的参考实现。该开发板上配有实体按键、编码器和蜂鸣器；3248S035R 版本通过 `GPIO_IS_VALID_GPIO()` 保护判断保留了这些代码路径，使其成为静默空操作。
- **[`display_spi_drivers.md`](display_spi_drivers.md)**：主固件使用的共享 `disp_st7796` ESP-LCD 厂商驱动。工厂应用的 `st7796.c` 在不借助该框架的情况下重新实现了相同的初始化序列。
- **[`touch_drivers.md`](touch_drivers.md)**：主 BSP 使用的 `touch_xpt2046` 厂商驱动。工厂应用的 `touch.c` 是使用普通 `spi_master` 的更简洁的重新实现。
