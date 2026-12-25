---
title: "ESP32-S3-LCD-1.47B — 开发板支持包"
---

# ESP32-S3-LCD-1.47B — 开发板支持包

**ESP32_S3_LCD_1_47B** BSP 面向 Waveshare ESP32-S3-LCD-1.47B：搭载 ESP32-S3R8（8 MB 八线 PSRAM）和 W25Q128 16 MB 闪存，1.47" 172 × 320 IPS 屏幕由 **ST7789** 控制器通过 SPI 驱动，**无触摸**，TF 卡槽以 SDIO 4 位模式连接，并带有原生 USB-C 连接器（GPIO19/20）。

它是 [ESP32-S3-Touch-LCD-1.47](esp32_s3_touch_lcd_1_47.md) 的无触摸版本，并共享其全部软件布局：小型 UI 层级仪表盘（`UI_TIER=SMALL`、`main/display/small_ui/`）、UART0 上的 CNC 链路、用于远程服务的 WiFi、设备角色的原生 USB（USB CDC 命令客户端，见 [usb_cdc_device](usb_cdc_device.md)）。本页列出其中的差异；共享部分（LVGL 接线、任务、分区、sdkconfig、变体）在同系列开发板的页面上说明。

BSP 位于 `boards/ESP32_S3_LCD_1_47B/`。它使用共享驱动 `disp_st7789`（[display_spi_drivers](display_spi_drivers.md)）。

---

## 1. 硬件规格

| 项目 | 值 |
|---|---|
| SoC | ESP32-S3R8（GPIO35-37 上 8 MB 八线 PSRAM） |
| 闪存 | W25Q128，16 MB（`MEMORY_16_MB` 必需） |
| 显示屏 | 1.47" IPS 172 × 320，ST7789，SPI（纵向），颜色反转开启，可见区域从第 34 列开始。第 0 行位于与 USB-C 连接器相反的一侧 |
| 触摸 | 无 |
| SD 卡 | TF 卡槽，SDIO 4 位（SDMMC 插槽 1），20 MHz（2026-11-04 已在硬件上确认挂载与列目录；更高频率未测试） |
| USB | GPIO19/20 上的原生 USB-C。VBUS 通过二极管 D1 向 VSYS 供电：该开发板无法为 USB 设备供电，因此没有 USB 主机角色 |
| CNC 链路 | UART0，TX GPIO43 / RX GPIO44，115200 bps |
| 按键 | BOOT（GPIO0，仪表盘页面按键）和 RESET |
| 开发板上未使用 | RGB LED（GPIO38） |
| 出厂应用 | 无 |

**引脚来源。** `board_config.h` 依据 Waveshare 原理图（`ESP32-S3-LCD-1.47B_schematic_diagram.pdf`，其中未标明 LCD 控制器型号）和用户提供的开发板引脚图（2026-10-31）编写。两者在 LCD 数据 / 控制线和 SD 卡上一致，但背光是 **GPIO48**，而不是原理图中的 GPIO46（GPIO46 无法点亮背光）。原理图可能是另一个版本，因此其其他部分（GPIO47/48 上的 QMI8658 IMU、电池 ADC）不可信，也未使用。引脚、颜色、反转、34 像素偏移和背光已在 2026-11-04 的点亮测试中于硬件上确认。

### GPIO 引脚分配

| 功能 | GPIO | 说明 |
|---|---|---|
| LCD SCLK | 40 | SPI2_HOST |
| LCD MOSI | 45 | 无 MISO |
| LCD CS | 42 | |
| LCD DC | 41 | |
| LCD RST | 39 | |
| LCD 背光 | 48 | 高电平有效，支持 PWM（按普通 GPIO 驱动） |
| SD CMD / CLK | 15 / 14 | |
| SD D0 / D1 / D2 / D3 | 16 / 18 / 17 / 21 | |
| UART TX / RX | 43 / 44 | UART0 |
| 页面按键 | 0 | BOOT 键，低电平有效 |
| USB D- / D+ | 19 / 20 | 保留，切勿复用 |

---

## 2. BSP 组件结构

与同系列开发板相同的文件（见 [esp32_s3_touch_lcd_1_47 §2](esp32_s3_touch_lcd_1_47.md#2-bsp-component-structure)）。差异：

- `components/bsp/CMakeLists.txt` 需要 `disp_st7789`（无 `touch_axs5106`，无 `esp_driver_i2c`）。
- `board_config.h` 中没有 `TOUCH_*` 常量。
- `board_get_name()` 返回 `"ESP32-S3-LCD-1.47B"`，`board_get_version()` 返回 `"v1.0"`。

---

## 3. 构建配置（`board_config.cmake`）

与同系列开发板相同，除以下各项：

| 设置 | 值 |
|---|---|
| 根选项 | `ESP32_S3_LCD_1_47B` |
| `TFT_TARGET` | `ESP32_S3_LCD_1_47B` |
| `TFT_UI_SERVICE` | `ON`（`UI_TIER=SMALL`），使用 `BOARD_DISPLAY_TEST` 时为 `OFF` |
| `TFT_TOUCH_SERVICE` | 始终为 `OFF`（无触摸） |
| `ESP3D_HOSTNAME` | `"ESP32-S3-LCD-147B"` |

`BOARD_USB_CDC_DEVICE_SUPPORTED=ON`、`USB_SERIAL_SERVICE=OFF`（VBUS 无法供电）、`BUZZER_SERVICE=OFF`、无硬件控制、`ESP3D_FALLBACK_MODE="1"`，sdkconfig 默认值仅在首次配置时应用。

---

## 4. 开发板初始化与 LVGL

`board_init()` 具有相同的三条路径（显示测试 / 小型 UI / 无界面模式），并始终返回 `ESP_OK`。`init_display_and_lvgl()` 与同系列开发板的流程一致，只是没有触摸部分：

1. `st7789_spi_configure()`：`SPI2_HOST`、40 MHz、DMA 自动、背光 GPIO48 高电平有效、`SPI_ST7789_ORIENTATION_PORTRAIT`、`invert_colors = true`（IPS 屏：ST7789 需要开启反转才能得到正确颜色）、`col_offset = 34`、RGB 顺序。
2. `lv_init()`、`lv_display_create(172, 320)`，一次内部 DMA 分配拆分为两个 20 行的局部缓冲区（2 × 6880 字节），在 flush 回调中进行 RGB565 字节交换，`on_color_trans_done` → `lv_display_flush_ready()`，20 ms `esp_timer` 节拍。

未注册任何 LVGL 输入设备：仪表盘仅由 BOOT 键驱动（`UI_PAGE_BUTTON_PIN`，由 `main/display/small_ui/` 读取）。

---

## 5. 显示点亮测试（`BOARD_DISPLAY_TEST`）

与同系列开发板相同的模式，仅显示部分：

1. 全红、绿、蓝、白（各 1 秒）：检查颜色和反转。
2. 黑色、左右白色边缘、顶部 10 行红色带、底部 10 行蓝色带：检查 34 像素偏移和垂直对齐。

随后该任务删除自身（无触摸循环）。自硬件验证（2026-11-04）以来，该测试不再有构建变体。

---

## 6. 任务、分区、sdkconfig、变体

- **任务**（`tasks_def.h`）：与同系列开发板相同的值（`tftUI` 8192 / 优先级 15 / 核心 1，USB CDC 客户端 4096 / 5 / 核心 0，UART RX 4096 / 10 / 核心 0……）。
- **分区**（`partitions_16mb.csv`）：完全相同：`nvs`、`otadata`、`app0` / `app1` 各 5.5 MB、`flashfs` 4.5 MB，factory 行被注释掉，表位于 `0xC000`。
- **`sdkconfig.16mb.psram.wifi`**：除分区文件路径和控制台注释外完全相同（未安装 TinyUSB 时以 USB-Serial-JTAG 作为次要控制台）。
- **`sdkconfig.usb_cdc_device`**：完全相同（次要控制台为 NONE，TinyUSB 2 个 CDC 端口）。
- **变体**（`build_scripts/variants.py`）：`16mb_wifi_fluidnc`，构建目录 `build/s3_lcd_147b_16mb_wifi_fluidnc`，与同系列开发板相同的选项集，并设置 `ESP32_S3_LCD_1_47B=ON`。`common.py` 将构建配置命名为 `ESP32_S3_LCD_1_47B_16MB_<radio>_<firmware>`。`FACTORY_VARIANTS = {}`。

```bash
cd boards/ESP32_S3_LCD_1_47B/build_scripts
python build_one.py 16mb_wifi_fluidnc
```

---

## 相关文档

- [esp32_s3_touch_lcd_1_47](esp32_s3_touch_lcd_1_47.md) — 同系列开发板（共享布局，完整说明）
- [Board_Support_Packages](Board_Support_Packages.md) — 所有开发板
- [display_spi_drivers](display_spi_drivers.md) — ST7789 封装
- [usb_cdc_device](usb_cdc_device.md) — 原生 USB CDC 设备客户端与驱动
- [UI_Framework_&_Screens](UI_Framework_and_Screens.md) — 小型 UI 层级
- [显示驱动架构](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)
- [仪表盘与 UI 层级策略](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/display_dashboard_and_ui_tiers_strategy.md)
