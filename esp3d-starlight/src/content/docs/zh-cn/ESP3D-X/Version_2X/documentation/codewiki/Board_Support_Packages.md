---
title: "板级支持包"
---

# 板级支持包

## 概述

**板级支持包**超级模块把 `boards/` 下的所有内容归为一组——即让同一套固件代码库能运行在 18 种不同硬件目标上的各开发板适配层，从没有屏幕的 WiFi 转串口桥接器、1.47" 状态显示屏，到功能齐全触摸屏手持控制器。

每个开发板目录都遵循通用的三层结构：

- **`components/bsp/`** —— 供主固件使用的硬件抽象层：`board_init.c` / `board_config.h` 实现了一套通用 C 接口（显示面板配置、LVGL 配置、触摸/按键/编码器输入注册、背光与活动状态管理），使应用层无需直接接触硬件。
- **`Factory/`** —— 一个独立的恢复应用，刷写到专用的 `factory` 分区。它可以引导 OTA 分区、从 SD 卡刷写 `esp3dfw.bin` 固件和 `ui_resources.bin`，并恢复 `otadata`，从而让失败的更新总能安全回滚。它刻意保持极简（自包含的 C 驱动，不使用 LVGL，也不使用 esp3d 框架）。
- **`build_scripts/`** —— Python 工具（`build_one.py`、`variants.py`、`common.py`），用于组装各开发板的固件变体（闪存大小、传输方式选项）并生成可刷写的包。

> **相关超级模块：**
> - [Hardware_Peripheral_Drivers](Hardware_Peripheral_Drivers.md) —— 各 BSP 所配置的共享显示/触摸/输入驱动
> - [Build_&_Development_Tools](Build_and_Development_Tools.md) —— 仓库级工具（开发板构建脚本遵循相同的模式）

---

## 架构概述

```mermaid
flowchart TD
    APP["主固件\n(ESP3DX::begin)"]
    BSP["components/bsp\nboard_init() - 通用 C 接口"]
    HAL["硬件外设驱动\n(显示 / 触摸 / 输入 / 总线)"]
    FACT["Factory 恢复应用\n(factory 分区)"]
    BL["自定义 bootloader\n(otadata 备份 → 恢复入口)"]
    BUILD["build_scripts\nPython 变体构建器"]

    APP --> BSP --> HAL
    BL -->|"启动时按住恢复按钮"| FACT
    FACT -->|"从 SD 卡刷写 esp3dfw.bin / ui_resources.bin"| APP
    BUILD -.->|"组装与打包"| APP
    BUILD -.-> FACT
```

### 支持的开发板

**完整手持控制器（显示 + 触摸 + 物理按键）**

| 开发板 | 显示屏 | 总线 | 触摸 | 额外输入 |
|---|---|---|---|---|
| [pibot_pendant_v1_0](pibot_pendant_v1_0_bsp.md) (ESP32) | ILI9341 320×240 | SPI | FT6336U | 3 个按键、旋转编码器、4 档开关、电位器、蜂鸣器 |

**显示 + 触摸板（仅触摸输入）**

| 开发板 | 显示屏 | 总线 | 触摸 |
|---|---|---|---|
| [dlc32_max_lcd](dlc32_max_lcd.md) (ESP32) | ST7796 3.5″ 480×320 | SPI | 电容式 |
| [esp32_2432s028r](esp32_2432s028r.md) "CYD" (ESP32) | ILI9341 2.8″ | SPI | XPT2046 电阻式 |
| [esp32_3248s035c](esp32_3248s035c.md) (ESP32) | 3.5″ IPS | SPI | GT911 电容式 |
| [esp32_3248s035r](esp32_3248s035r.md) (ESP32) | 3.5″ | SPI | XPT2046 电阻式 |
| [esp32s3_4827s043c](esp32s3_4827s043c.md) | ILI9485 4.3″ 480×272 | RGB 并行 | GT911 |
| [esp32s3_8048s043c](esp32s3_8048s043c.md) | ST7262 4.3″ 800×480 | RGB 并行 | GT911 |
| [esp32s3_8048s050c](esp32s3_8048s050c.md) | ST7262 5″ 800×480 | RGB 并行 | GT911 |
| [esp32s3_8048s070c](esp32s3_8048s070c_bsp.md) | EK9716 7″ 800×480 | RGB 并行 | GT911 |
| [esp32s3_8048_touch_lcd_7](esp32s3_8048_touch_lcd_7.md) | ST7262 7″ 800×480 | RGB 并行 | 电容式（SD CS 经 CH422G 扩展器） |
| [esp32s3_bzm_tft35_gt911](esp32s3_bzm_tft35_gt911_bsp.md) | ST7796 3.5″ 480×320 | SPI | GT911 |
| [esp32s3_hmi43v3](esp32s3_hmi43v3_bsp.md) | RM68120 4.3″ 800×480 | I80 | FT5x06（+ TCA9554 IO 扩展器） |
| [esp32s3_zx3d50ce02s_usrc_4832](esp32s3_zx3d50ce02s_usrc_4832_bsp.md) | ST7796 3.5″ 480×320 | I80 | FT5x06 |

**小型状态显示屏（Small UI 层级，ESP32-S3，16 MB 闪存 + PSRAM）**

| 开发板 | 显示屏 | 触摸 | UI |
|---|---|---|---|
| [ESP32_S3_TOUCH_LCD_1_47](esp32_s3_touch_lcd_1_47.md) (Waveshare ESP32-S3-Touch-LCD-1.47) | JD9853 1.47" 172×320, SPI | AXS5106L | 基础只读仪表盘（`UI_TIER=SMALL`，参见 [UI_Framework_&_Screens](UI_Framework_and_Screens.md)） |
| [ESP32_S3_LCD_1_47B](esp32_s3_lcd_1_47b.md) (Waveshare ESP32-S3-LCD-1.47B) | ST7789 1.47" 172×320, SPI | 无（BOOT 键 = 翻页按钮） | 同样的基础仪表盘 |

两款开发板均为：SD 卡通过 SDIO 4 位连接，原生 USB 搭配 USB CDC 设备客户端（[usb_cdc_device](usb_cdc_device.md)、`sdkconfig.usb_cdc_device`），一个构建变体（`16mb_wifi_fluidnc`），没有 factory 应用。`BOARD_DISPLAY_TEST` 选项会在 `board_init()` 中运行 LCD（以及触摸）的硬件点亮测试，而不是启动 UI。

**无屏桥接器（无显示屏、无 LVGL）**

| 开发板 | 角色 |
|---|---|
| [esp32_c3_bare](esp32_c3_bare.md) (ESP32-C3) | 在 CNC 控制器（UART）与远程 Web 界面之间的极简 WiFi 转串口桥接器 |
| [esp32_s3_wroom_cam](esp32_s3_wroom_cam.md) (ESP32-S3, 16 MB flash / 8 MB PSRAM) | WiFi CNC 桥接器，可选摄像头推流、USB OTG |
| [fysetc_wifi_pro](fysetc_wifi_pro_bsp.md) | WiFi 桥接模块；其 BSP 是满足通用接口的极简占位实现 |

---

## Factory / 恢复模式

所有带显示屏的开发板都带有恢复方案，分为复杂度递增的两种变体：

1. **简单 factory 应用**（大多数开发板）：一个自包含的菜单，由触摸（或按键）驱动，可从 SD 卡刷写固件和 UI 资源，并管理 OTA 分区选择——例如参见 [esp32s3_8048s050c_factory](esp32s3_8048s050c_factory.md)。
2. **自定义 bootloader + factory 应用**（[pibot_pendant_v1_0_bootloader](pibot_pendant_v1_0_bootloader.md) + [pibot_pendant_v1_0_factory_app](pibot_pendant_v1_0_factory_app.md)）：启动时按住某个按键，会让 bootloader 把 `otadata` 备份到一个原始闪存扇区、将其擦除，然后跳转到 factory 分区；factory 应用在退出时恢复 `otadata`，因此恢复过程中断电也绝不会让设备变砖。

RGB 并行接口的开发板还需要 `bsp_accessFs` / `bsp_releaseFs` 保护函数，来仲裁共享总线上 SD 卡与显示屏的访问；SPI 显示屏的开发板（例如 pibot）则不需要。

两款 1.47" 开发板没有 factory 应用（它们的 `variants.py` 中 `FACTORY_VARIANTS = {}`）。

自 a14 起，PiBot 的 8 MB 布局为：两个 3 MB 的 OTA 槽（`app0` 0x20000、`app1` 0x320000）、位于 0x620000 的 256 KB `ui_resources`、位于 0x660000 的 `flashfs`；factory 镜像刷写在 0x780000（参见 [pibot_pendant_v1_0_factory_app](pibot_pendant_v1_0_factory_app.md)）。

---

## 构建系统

每个开发板都带有 `build_scripts/` 包（`build_one.py`、`common.py`、`variants.py`），它按该开发板的变体矩阵驱动 `idf.py`——闪存大小（4/8/16 MB）、传输方式（串口、蓝牙串口、BLE）以及目标固件（FluidNC / grblHAL / grbl）——然后组装成可刷写的包。共享逻辑（清理构建目录、大小报告、闪存映射、安装包目录）放在各开发板的 `common.py` 中，与 [tools_build_scripts](tools_build_scripts.md) 中记录的仓库级工具保持一致。

---

## 跨开发板的配置变更（a14）

- **LVGL 9.6**：其 Kconfig 把 `LV_CONF_SKIP` 默认设为 `y`，这会忽略各开发板调优过的 `components/bsp/lv_conf.h`（`LV_MEM_SIZE`、按开发板 DRAM 预算裁剪的功能集），并回退到 LVGL 大得多的默认值。因此每个带显示屏的开发板的主 `sdkconfig.*` 都设置了 `CONFIG_LV_CONF_SKIP=n`（无屏开发板没有 LVGL）。
- **系统事件任务栈**在 WiFi 的 `sdkconfig` 文件中从 2048 字节提升到 3072 字节（PiBot、dlc32_max_lcd）。
- **Factory 的 `postbuild.cmake`**：`app` 现在依赖 `bootloader` 子构建，因为构建后步骤会复制 `bootloader.bin`，而全新构建可能先执行复制从而失败。

---

## 模块地图

- **小型状态显示屏：** [esp32_s3_touch_lcd_1_47](esp32_s3_touch_lcd_1_47.md) · [esp32_s3_lcd_1_47b](esp32_s3_lcd_1_47b.md)
- **无屏桥接器：** [esp32_c3_bare](esp32_c3_bare.md) · [esp32_s3_wroom_cam](esp32_s3_wroom_cam.md) · [fysetc_wifi_pro_bsp](fysetc_wifi_pro_bsp.md) · [fysetc_wifi_pro_build_scripts](fysetc_wifi_pro_build_scripts.md)
- **ESP32 显示板：** [dlc32_max_lcd](dlc32_max_lcd.md) · [esp32_2432s028r](esp32_2432s028r.md) · [esp32_3248s035c](esp32_3248s035c.md) · [esp32_3248s035r](esp32_3248s035r.md)
- **ESP32-S3 显示板：** [esp32s3_4827s043c](esp32s3_4827s043c.md) · [esp32s3_8048s043c](esp32s3_8048s043c.md) · [esp32s3_8048s050c](esp32s3_8048s050c.md) · [esp32s3_8048_touch_lcd_7](esp32s3_8048_touch_lcd_7.md) · [esp32s3_8048s070c_bsp](esp32s3_8048s070c_bsp.md) · [esp32s3_bzm_tft35_gt911_bsp](esp32s3_bzm_tft35_gt911_bsp.md) · [esp32s3_hmi43v3_bsp](esp32s3_hmi43v3_bsp.md) · [esp32s3_zx3d50ce02s_usrc_4832_bsp](esp32s3_zx3d50ce02s_usrc_4832_bsp.md)
- **PiBot Pendant v1.0：** [pibot_pendant_v1_0_bsp](pibot_pendant_v1_0_bsp.md) · [pibot_pendant_v1_0_bootloader](pibot_pendant_v1_0_bootloader.md) · [pibot_pendant_v1_0_factory_app](pibot_pendant_v1_0_factory_app.md) · [pibot_pendant_v1_0_build_scripts](pibot_pendant_v1_0_build_scripts.md)
- **Factory 应用（按开发板）：** [esp32_3248s035c_factory](esp32_3248s035c_factory.md) · [esp32_3248s035r_factory](esp32_3248s035r_factory.md) · [esp32s3_4827s043c_factory](esp32s3_4827s043c_factory.md) · [esp32s3_8048s043c_factory](esp32s3_8048s043c_factory.md) · [esp32s3_8048s050c_factory](esp32s3_8048s050c_factory.md) · [esp32s3_8048_touch_lcd_7_factory](esp32s3_8048_touch_lcd_7_factory.md) · [esp32s3_8048s070c_factory_app](esp32s3_8048s070c_factory_app.md) · [esp32s3_bzm_tft35_gt911_factory_app](esp32s3_bzm_tft35_gt911_factory_app.md) · [esp32s3_hmi43v3_factory_app](esp32s3_hmi43v3_factory_app.md) · [esp32s3_zx3d50ce02s_usrc_4832_factory_app](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md)


## 设计文档（仓库）

- [board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md)
- [pibot-cnc-pendant-hardware-documentation.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/hardware/pibot-cnc-pendant-hardware-documentation.md)
