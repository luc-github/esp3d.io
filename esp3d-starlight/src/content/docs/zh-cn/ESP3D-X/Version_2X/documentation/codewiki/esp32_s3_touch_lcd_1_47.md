---
title: "ESP32-S3-Touch-LCD-1.47 — 开发板支持包"
---

# ESP32-S3-Touch-LCD-1.47 — 开发板支持包

**ESP32_S3_TOUCH_LCD_1_47** BSP 面向 Waveshare ESP32-S3-Touch-LCD-1.47：搭载 ESP32-S3R8（8 MB 八线 PSRAM）与 16 MB flash，1.47 英寸 172 × 320 IPS 屏幕由 **JD9853** 控制器通过 SPI 驱动，**AXS5106L** 电容触摸控制器通过 I²C 连接，TF 卡槽以 SDIO 4 位模式接线，并带有原生 USB-C 接口（GPIO19/20）。

它是两块**小型状态显示屏**开发板之一（另一块是同系列的 [ESP32-S3-LCD-1.47B](esp32_s3_lcd_1_47b.md)）。它们不运行手持控制器 UI：在 `UI_TIER=SMALL` 下，固件构建 `main/display/small_ui/` 中自包含的只读仪表盘（参见 [UI_Framework_&_Screens](UI_Framework_and_Screens.md)）。CNC 链路使用 UART0；WiFi 承载远程服务（WebUI、mDNS、SSDP）；原生 USB 端口是 USB **设备**（USB CDC 命令客户端，参见 [usb_cdc_device](usb_cdc_device.md)）。

BSP 位于 `boards/ESP32_S3_TOUCH_LCD_1_47/` 目录下。它使用共享驱动 `disp_jd9853`（[display_spi_drivers](display_spi_drivers.md)）和 `touch_axs5106`（[touch_drivers](touch_drivers.md)）。

---

## 目录

1. [硬件规格](#1-硬件规格)
2. [BSP 组件结构](#2-bsp-组件结构)
3. [构建配置（`board_config.cmake`）](#3-构建配置board_configcmake)
4. [开发板初始化](#4-开发板初始化)
5. [显示屏与 LVGL](#5-显示屏与-lvgl)
6. [触摸](#6-触摸)
7. [显示屏点亮测试（`BOARD_DISPLAY_TEST`）](#7-显示屏点亮测试board_display_test)
8. [FreeRTOS 任务布局](#8-freertos-任务布局)
9. [Flash 分区布局](#9-flash-分区布局)
10. [sdkconfig 文件](#10-sdkconfig-文件)
11. [构建脚本与变体](#11-构建脚本与变体)
12. [与 ESP32-S3-LCD-1.47B 的差异](#12-与-esp32-s3-lcd-147b-的差异)

---

## 1. 硬件规格

| 项目 | 值 |
|---|---|
| SoC | ESP32-S3R8（双核，240 MHz，GPIO35-37 上 8 MB 八线 PSRAM） |
| Flash | 16 MB（`MEMORY_16_MB` 为必需项：否则 `board_config.cmake` 会以致命错误停止） |
| 显示屏 | 1.47" IPS 172 × 320，JD9853，SPI（纵向），颜色反转开启，可见区域位于 240 列控制器 RAM 的第 34 列 |
| 触摸 | AXS5106L，I²C 地址 `0x63`，使用新的 `driver/i2c_master.h` API |
| SD 卡 | TF 卡槽，SDIO 4 位（SDMMC 插槽 1），20 MHz，无插卡检测引脚 |
| USB | GPIO19（D-）/ GPIO20（D+）上的原生 USB-C，仅 USB 设备角色（无 USB OTG 主机） |
| CNC 链路 | UART0，TX GPIO43 / RX GPIO44，115200 bps（同时也是主控制台） |
| 按键 | BOOT（GPIO0，启动后用作仪表盘翻页按钮）和 RESET |
| 蜂鸣器、编码器、开关、电位器 | 无 |
| factory 应用 | 无 |

`board_config.h` 中引用的来源：Waveshare 的引脚定义以及 ESP3D 3.x PlatformIO 环境 `waveshare_s3_touch_lcd147`。LCD 引脚、颜色、反转、列偏移、垂直对齐、触摸接线和纵向触摸映射已于 2026-10-31 通过点亮测试在硬件上确认。

### GPIO 引脚定义

| 功能 | GPIO | 说明 |
|---|---|---|
| LCD SCLK | 38 | SPI2_HOST |
| LCD MOSI | 39 | 无 MISO |
| LCD CS | 21 | |
| LCD DC | 45 | |
| LCD RST | 40 | |
| LCD 背光 | 46 | 高电平有效，普通 GPIO（开/关） |
| 触摸 SDA / SCL | 42 / 41 | I²C 端口 0，400 kHz，内部上拉 |
| 触摸 RST / INT | 47 / 48 | INT 未使用（轮询） |
| SD CMD / CLK | 15 / 16 | |
| SD D0 / D1 / D2 / D3 | 17 / 18 / 13 / 14 | |
| UART TX / RX | 43 / 44 | UART0 |
| 翻页按钮 | 0 | BOOT 按键，低电平有效，外部上拉 |
| USB D- / D+ | 19 / 20 | 保留，切勿复用 |

---

## 2. BSP 组件结构

```
boards/ESP32_S3_TOUCH_LCD_1_47/
├── board_config.cmake            # Board selection, forced options, sdkconfig defaults
├── flash_params.json             # esptool parameters (esp32s3, dio, 80m)
├── partitions_16mb.csv           # Dual OTA + flashfs (no factory)
├── sdkconfig.16mb.psram.wifi     # Main sdkconfig defaults
├── sdkconfig.usb_cdc_device      # Added when USB_CDC_DEVICE_SERVICE=ON
├── build_scripts/
│   ├── build_one.py              # CLI: build one variant
│   ├── common.py                 # Build pipeline (same layout as the other boards)
│   └── variants.py               # Variant matrix (one variant)
└── components/bsp/
    ├── CMakeLists.txt            # REQUIRES disp_jd9853, touch_axs5106, lvgl, esp_driver_i2c...
    ├── board_config.h            # Pins, LCD geometry, SD, UART, touch constants
    ├── board_init.c / .h         # board_init(), LVGL setup, bring-up test
    ├── lv_conf.h                 # LVGL 9.6 configuration of the small UI tier
    ├── sd_def.h                  # esp3dSdConfig (SDIO 4-bit)
    ├── serial_def.h              # extern esp3dSerialConfig
    └── tasks_def.h               # Task stacks, priorities, cores, buffer sizes
```

`board_init.h` 提供通用的 BSP 接口：`board_init()`、`board_get_name()`（`"ESP32-S3-Touch-LCD-1.47"`）、`board_get_version()`（`"v1.0"`），以及在小型 UI 构建中由 `main/display/small_ui/` 使用的 `get_lvgl_display()` / `get_lvgl_lock()`。

---

## 3. 构建配置（`board_config.cmake`）

当根选项 `ESP32_S3_TOUCH_LCD_1_47` 为 ON 时生效：

| 设置 | 值 | 原因 |
|---|---|---|
| `IDF_TARGET` | `esp32s3` | |
| `TFT_TARGET` | `ESP32_S3_TOUCH_LCD_1_47` | |
| `BOARD_USB_CDC_DEVICE_SUPPORTED` | `ON` | USB-C 位于原生引脚且这些引脚空闲：由 `cmake/sanity_check.cmake` 检查的选择启用项 |
| `EXTRA_COMPONENT_DIRS` | 当 `USB_CDC_DEVICE_SERVICE=ON` 时 `+ hardware/drivers_usb_device` | TinyUSB 驱动组件 |
| `SDKCONFIG_DEFAULTS` | `sdkconfig.16mb.psram.wifi`（+ `sdkconfig.usb_cdc_device`） | 仅在首次配置时应用（此时还没有 `build/sdkconfig`）：切换 `USB_CDC_DEVICE_SERVICE` 需要一个干净的构建目录 |
| `TFT_UI_SERVICE` / `TFT_TOUCH_SERVICE` | `ON` / `ON`，`UI_TIER=SMALL` | 小型 UI 层级仪表盘 |
| 同上，带 `BOARD_DISPLAY_TEST` | `OFF` / `OFF` | 该测试在不使用 LVGL 的情况下驱动 LCD 和触摸；会添加 `-DBOARD_DISPLAY_TEST=1` |
| `BUZZER_SERVICE` | `OFF` | 无蜂鸣器 |
| `USB_SERIAL_SERVICE` | `OFF` | USB-C 连接到 PC：无 USB 主机 |
| `HARDWARE_BUTTONS/ENCODER/SWITCH/POTENTIOMETER` | `OFF` | 无物理控件（翻页按钮由小型 UI 自行读取） |
| `ESP3D_HOSTNAME` | `"ESP32-S3-TOUCH-LCD-147"` | |
| `ESP3D_FALLBACK_MODE` | `"1"` | 连接失败时保持在 WiFi STA（不回退到 AP） |

---

## 4. 开发板初始化

`board_init()` 在编译时选择三条路径之一，并且始终返回 `ESP_OK`：显示失败绝不能阻止固件的其余部分（WiFi、CNC 链路、USB 需继续工作）。

```mermaid
flowchart TD
    START["board_init()"] --> T{"BOARD_DISPLAY_TEST?"}
    T -->|是| TEST["display_test_start()\nLCD + 触摸测试任务，无 LVGL"]
    T -->|否| S{"ESP3D_UI_SMALL?"}
    S -->|是| UI["init_display_and_lvgl()\nJD9853 + LVGL + AXS5106L"]
    S -->|否| HL["无头模式：仅记录日志"]
    UI -->|"失败"| NOUI["UI 保持关闭\nget_lvgl_display() 返回 NULL"]
    TEST --> OK["返回 ESP_OK"]
    UI --> OK
    NOUI --> OK
    HL --> OK
```

---

## 5. 显示屏与 LVGL

`init_display_and_lvgl()`（仅小型 UI 构建）：

1. `jd9853_spi_configure()`，使用 `SPI2_HOST`、40 MHz（`LCD_SPI_CLOCK_HZ`，保守取值：Waveshare 示例运行在 80 MHz）、DMA 自动、背光 GPIO46 高电平有效、`SPI_JD9853_ORIENTATION_PORTRAIT`、`invert_colors = true`、`col_offset = 34`、RGB 顺序。`max_transfer_sz` = 一个 LVGL 缓冲区。
2. `lv_init()`、`lv_display_create(172, 320)`。
3. **一次** `heap_caps_malloc(MALLOC_CAP_DMA | MALLOC_CAP_INTERNAL)` 分配 `2 × 172 × 20 × 2` 字节（2 × 6880 字节），拆分为两个局部渲染缓冲区（`LCD_BUFFER_LINES_NB = 20`）。失败时会记录总空闲空间和最大空闲块，并删除显示屏。
4. 刷新回调：`lv_draw_sw_rgb565_swap()`（RGB565 在 SPI 上以 MSB 优先发送），然后 `esp_lcd_panel_draw_bitmap()`。SPI 的 `on_color_trans_done` 回调调用 `lv_display_flush_ready()`。
5. `esp_timer` 以 `LVGL_TICK_PERIOD_MS`（20 ms）为周期产生 tick。
6. 触摸（第 6 节）。触摸失败时仍保留显示（“仅显示”模式）。

LVGL 任务本身（`tftUI`，核心 1）以及仪表盘页面属于 `main/display/small_ui/`（`ESP3DSmallUi`）。小型 UI 读取 BOOT 按键（`UI_PAGE_BUTTON_PIN`，GPIO0）来切换页面。

`components/bsp/lv_conf.h` 是小型 UI 层级的配置（内置 Montserrat 字体、较小的 `LV_MEM_SIZE`）；sdkconfig 中的 `CONFIG_LV_CONF_SKIP=n` 使其在 LVGL 9.6 下继续生效。

---

## 6. 触摸

`init_touch()` 自己使用新 API 创建 I²C 总线（`i2c_new_master_bus()`，端口 0，SDA 42，SCL 41，内部上拉，毛刺滤波器 7），并将句柄传给 `touch_axs5106_configure()`：

| 字段 | 值 |
|---|---|
| `i2c_addr` | `TOUCH_AXS5106_I2C_ADDR_DEFAULT`（`0x63`） |
| `i2c_clk_speed` | 400 kHz |
| `rst_pin` | 47 |
| `swap_xy` / `invert_x` / `invert_y` | `false` / `true` / `false`（纵向映射已在硬件上确认：仅 X 镜像） |
| `x_max` / `y_max` | 172 / 320 |

成功后会注册一个 LVGL 指针输入设备（`touch_read_cb()` → `touch_axs5106_read()`，轮询方式，INT 引脚未使用）。当前仪表盘是只读的，没有触摸控件：该指针设备为将来使用做好准备。

由于该开发板使用新的 I²C 主机 API，同一固件中不得链接旧的 `driver/i2c.h` 组件（参见 [i2c_new_api_migration.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/roadmap/i2c_new_api_migration.md)）。

---

## 7. 显示屏点亮测试（`BOARD_DISPLAY_TEST`）

对 LCD 和触摸驱动的硬件测试，由 `board_init()` 在不使用 LVGL 的情况下运行（根选项 `OPTION(BOARD_DISPLAY_TEST)`；自硬件验证以来它不再有构建变体）。缓冲区为静态内部 RAM（`172 × 20` 像素填充缓冲区、4 × 4 点缓冲区）；颜色与 LVGL 路径一样做字节交换。

| 步骤 | 屏幕 | 检查内容 |
|---|---|---|
| 1 | 纯红、绿、蓝、白（各 1 秒） | 颜色、反转 |
| 2 | 黑色、左右白色边缘、顶部 10 行红色带、底部 10 行蓝色带 | 34 px 列偏移、垂直偏移（另一色带出现回绕的一行）。玻璃圆角会遮住角落像素：属正常现象 |
| 3 | 30 × 30 的中心方块，触摸控制器有应答则为绿色，否则为红色 | 触摸接线 |
| 4 | 每次触摸绘制一个 4 × 4 的白色点 | 触摸映射与显示的对应关系 |

测试任务（`disp_test`，3072 字节，优先级 1）在重新填充共享填充缓冲区前等待 50 ms，因为传输是异步排队的（40 MHz 下整屏约需 25 ms）。

---

## 8. FreeRTOS 任务布局

来自 `components/bsp/tasks_def.h`：

| 任务 | 栈（字节） | 优先级 | 核心 |
|---|---|---|---|
| `tftNetwork` | 4096 | 0 | 0 |
| `tftUI`（小型 UI LVGL 任务） | 8192 | 15 | 1 |
| `tftStream` | 8192 | 0 | 1 |
| `esp3d_serial_rx_task`（UART0） | 4096 | 10 | 0 |
| `esp3d_usb_cdc_task`（USB CDC 命令客户端） | 4096 | 5 | 0 |
| `esp3d_gcode_host_task` | 4096 | 14 | 1 |
| `esp3d_rendering_rx_task` | 4096 | 5 | 1 |
| socket / WebSocket 任务（如启用） | 4096 / 8192 | 5 | 0 |
| HTTP 服务器 | 8192 |（ESP-IDF） | |

其他数值：`STREAM_CHUNK_SIZE` 8192（8 MB PSRAM）、`ESP3D_USB_CDC_DEVICE_RX_BUFFER_SIZE` 512、HTTP 上传读写 4096（PSRAM）。TinyUSB 任务运行在核心 0（`CONFIG_TINYUSB_TASK_AFFINITY_CPU0`）。

---

## 9. Flash 分区布局

`partitions_16mb.csv`，分区表位于 `0xC000`（`CONFIG_PARTITION_TABLE_OFFSET=0xC000`，48 KB bootloader 区域）：

| 名称 | 类型 | 偏移 | 大小 |
|---|---|---|---|
| `nvs` | data/nvs | `0xD000` | 12 KB |
| `otadata` | data/ota | `0x10000` | 8 KB |
| `app0` | app/ota_0 | `0x20000` | 5.5 MB |
| `app1` | app/ota_1 | `0x5A0000` | 5.5 MB |
| `flashfs` | data/spiffs | `0xB20000` | 4.5 MB |

`factory` 行（`0xFA0000`，384 KB）被注释掉：该开发板上没有 factory 应用。没有 `ui_resources` 分区：小型 UI 仅使用 LVGL 内置字体和符号。

---

## 10. sdkconfig 文件

**`sdkconfig.16mb.psram.wifi`**（主要默认配置）：

- 闪存 16 MB QIO，240 MHz CPU，`-Os`，C++ 异常。
- PSRAM 8 MB 八线（octal），80 MHz，malloc 从 PSRAM 分配（内部内存小于 4096 字节时使用），WiFi / lwIP 缓冲区位于 PSRAM 中。未设置 `SPIRAM_FETCH_INSTRUCTIONS` / `SPIRAM_RODATA`（16 KB IRAM 安全约束）。
- IRAM 中断服务程序：保留 UART；SPI 主机 / 从机、SPI 总线锁和 GPTimer 的中断服务程序移出 IRAM（LCD 的 SPI 总线在没有它们的情况下也能工作，已通过启动测试验证）。
- `CONFIG_LV_CONF_SKIP=n`（使用开发板的 `lv_conf.h`）。
- HTTPS 服务器与 WebSocket 支持，`HTTPD_MAX_REQ_HDR_LEN` 为 1024。
- 控制台位于 UART0，次级控制台位于 USB-Serial-JTAG（在 TinyUSB 未安装时通过 USB 进行烧录 / 监控）。
- `LWIP_SNTP_MAX_SERVERS=3`、`FATFS_LFN_STACK`、`FREERTOS_TASK_NOTIFICATION_ARRAY_ENTRIES=4`（gcode 主机），日志级别默认为 NONE，但编译时包含 VERBOSE。

**`sdkconfig.usb_cdc_device`**（当 `USB_CDC_DEVICE_SERVICE=ON` 时追加）：

- `CONFIG_ESP_CONSOLE_SECONDARY_NONE=y`：一旦 TinyUSB 接管 USB PHY，USB-Serial-JTAG 的输出将无处可去。控制台永远不会输出到 TinyUSB CDC 端口。
- TinyUSB：`CDC_COUNT=2`（CDC #0 命令，CDC #1 日志），RX / TX 缓冲区 512 字节，字符串 `ESP3D` / `ESP3D-X` / `ESP3D-X CDC`，Espressif VID 与 TinyUSB PID 使用默认值，任务运行在核心 0 上。

安装 TinyUSB 后，esptool 通过 USB 的自动复位将不再可用：烧录需要 BOOT + RESET（参见 [usb_cdc_device](usb_cdc_device.md)）。

---

## 11. 构建脚本与变体

`build_scripts/` 遵循其他开发板的布局（`build_one.py`、`common.py`、`variants.py`，例如参见 [esp32s3_bzm_tft35_gt911_build_scripts](esp32s3_bzm_tft35_gt911_build_scripts.md)）。`common.py` 将构建配置命名为 `ESP32_S3_TOUCH_LCD_1_47_16MB_<radio>_<firmware>`。

| 变体 | 构建目录 | 开启的选项 |
|---|---|---|
| `16mb_wifi_fluidnc` | `build/s3_touch_lcd_147_16mb_wifi_fluidnc` | `ESP32_S3_TOUCH_LCD_1_47`、`MEMORY_16_MB`、`PSRAM_8_MB`、`TARGET_FW_FLUIDNC`、`SERIAL_SERVICE`、`USB_CDC_DEVICE_SERVICE`、`WIFI_SERVICE`、`DISABLE_SERIAL_AUTHENTICATION`、`SD_CARD_SERVICE`、`MDNS_SERVICE`、`SSDP_SERVICE`、`TIME_SERVICE`、`WEB_SERVICES`、`WEBUI_SERVER`、`UPDATE_SERVICE` |

`FACTORY_VARIANTS = {}`：没有出厂构建。

```bash
cd boards/ESP32_S3_TOUCH_LCD_1_47/build_scripts
python build_one.py 16mb_wifi_fluidnc           # build
python build_one.py 16mb_wifi_fluidnc --clean   # clean, then build
python build_one.py 16mb_wifi_fluidnc --check   # CMake flags check only
```

---

## 12. 与 ESP32-S3-LCD-1.47B 的差异

| | ESP32-S3-Touch-LCD-1.47（本开发板） | [ESP32-S3-LCD-1.47B](esp32_s3_lcd_1_47b.md) |
|---|---|---|
| LCD 控制器 | JD9853（`disp_jd9853`，自带面板驱动） | ST7789（`disp_st7789`，ESP-IDF 面板驱动） |
| 触摸 | AXS5106L | 无 |
| LCD 引脚（SCLK/MOSI/CS/DC/RST/BL） | 38 / 39 / 21 / 45 / 40 / 46 | 40 / 45 / 42 / 41 / 39 / 48 |
| SD 引脚（CMD/CLK/D0-D3） | 15 / 16 / 17 / 18 / 13 / 14 | 15 / 14 / 16 / 18 / 17 / 21 |
| 主机名 | `ESP32-S3-TOUCH-LCD-147` | `ESP32-S3-LCD-147B` |

其他所有内容（SoC、闪存、分区、UART、页面按钮、LVGL 接线、任务、变体、USB CDC 设备）都相同。

---

## 相关文档

- [Board_Support_Packages](Board_Support_Packages.md) — 所有开发板
- [display_spi_drivers](display_spi_drivers.md) — JD9853 驱动
- [touch_drivers](touch_drivers.md) — AXS5106L 驱动
- [usb_cdc_device](usb_cdc_device.md) — 原生 USB CDC 设备客户端与驱动
- [UI_Framework_&_Screens](UI_Framework_and_Screens.md) — 小型 UI 层级
- [显示驱动架构](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)
- [显示仪表盘与 UI 层级策略](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/display_dashboard_and_ui_tiers_strategy.md)
- [USB CDC 设备客户端研究](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/usb_device_cdc_client_study.md)
- [I²C 新 API 迁移](https://github.com/luc-github/ESP3D-X/blob/main/docs/roadmap/i2c_new_api_migration.md)
- [内存约束](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)
