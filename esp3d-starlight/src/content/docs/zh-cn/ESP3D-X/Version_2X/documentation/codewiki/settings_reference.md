---
title: "设置参考"
---

# 设置参考
相关源文件

- [main/core/commands/esp132.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp132.cpp)
- [main/core/commands/esp133.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp133.cpp)
- [main/core/includes/esp3d_settings_defs.inc](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc)
- [main/target/cnc/fluidnc/esp3d_target_settings_defs.inc](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc)
- [main/target/cnc/grblhal/esp3d_data_type.h](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_data_type.h)
- [main/target/cnc/grblhal/esp3d_target.h](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_target.h)
- [main/target/cnc/grblhal/esp3d_target_settings_defs.inc](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_target_settings_defs.inc)

本页提供 PiBot CNC Pendant 固件中所有可配置设置的完整参考。每个设置都由一个 `ESP3DSettingIndex` 枚举值标识，以唯一的键（最多 15 个字符）存储在 NVS 闪存中，并带有相关元数据，包括类型、大小、默认值以及可选的 INI 文件映射。

有关设置架构以及用于生成这些数据的 X-macro 模式的信息，请参见 **4.1 设置架构** 有关验证方法和默认值处理，请参见 **4.2 验证系统** 有关通过 ESP400 命令导出设置，请参见 **4.4 ESP400 命令**

---

## 设置定义结构

所有设置均使用 X-macro 模式在以下文件中定义：

- [main/core/includes/esp3d_settings_defs.inc#47-240](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc#L47-L240) - 核心系统、网络和 UI 设置。
- [main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#25-275](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#L25-L275) - FluidNC 目标平台专用设置。
- [main/target/cnc/grblhal/esp3d_target_settings_defs.inc#25-250](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_target_settings_defs.inc#L25-L250) - grblHAL 目标平台专用设置。

每个设置定义会展开为多个代码产物：

### 定义到代码的映射

下图将自然语言形式的设置定义与其对应的代码实体联系起来。

```mermaid
flowchart TD
    subgraph subGraph3 ["运行时对象"]
        DESC["ESP3DSettingDescription 结构体 {index, nvs_key, type, size}"]
        CLASS["ESP3DSettings 类 esp3dXsettings 实例"]
    end
    subgraph subGraph2 ["生成的产物"]
        ENUM["ESP3DSettingIndex 枚举 esp3d_baud_rate esp3d_x_jog_steps"]
        DATA["ESP3DSettingsData#91;#93; ESP3DSettingDescription 数组"]
    end
    subgraph subGraph1 ["X-Macro 展开（代码实体空间）"]
        XMACRO["ESP3D_SET_DEF 宏 (enum_name, nvs_key, type, size, default, ini_info)"]
    end
    subgraph subGraph0 ["定义文件（自然语言空间）"]
        CORE_DEF["esp3d_settings_defs.inc '串口波特率'"]
        TARGET_DEF["esp3d_target_settings_defs.inc 'X 轴点动步数'"]
    end
    CORE_DEF --> XMACRO
    TARGET_DEF --> XMACRO
    XMACRO --> ENUM
    XMACRO --> DATA
    DATA --> DESC
    DESC --> CLASS
```

来源：[main/core/includes/esp3d_settings_defs.inc#1-26](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc#L1-L26)[main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#1-18](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#L1-L18)[main/target/cnc/grblhal/esp3d_target_settings_defs.inc#1-18](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_target_settings_defs.inc#L1-L18)

---

## 设置类型

设置通过 `ESP3DSettingType` 枚举实现强类型定义：

| 类型 | C 类型 | 存储 | 描述 |
| --- | --- | --- | --- |
| `byte_t` | `uint8_t` | 1 字节 | 布尔标志、枚举值 0-255 |
| `integer_t` | `uint32_t` | 4 字节 | 端口号、超时、波特率 |
| `string_t` | `const char*` | 可变长度 | 主机名、SSID、密码、脚本 |
| `ip_t` | `uint32_t` | 4 字节 | IPv4 地址（以打包整数形式存储） |
| `float_t` | `const char*` | 最多 15 个字符 | 以字符串形式存储的浮点值 |

Sources:[main/core/includes/esp3d_settings_defs.inc#49-149](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc#L49-L149)

---

## NVS 存储详情

设置项存储在 NVS 闪存中，并遵循特定的前缀规则，以确保在 15 个字符的键长度限制内保持唯一性。

| 前缀 | 类别 | 示例键 |
| --- | --- | --- |
| `sys_` | 系统 / 版本 | `sys_baud` |
| `net_` | 网络 / 主机名 | `net_hostname` |
| `sta_` | WiFi Station | `sta_ssid` |
| `ap_` | WiFi 接入点 | `ap_ssid` |
| `ui_` | 用户界面 | `ui_lang` |
| `scr_` | 屏幕 / 显示 | `scr_bright` |
| `tgt_` | 目标专用 | `tgt_mpg` |
| `jog_` | 点动配置 | `jog_x_steps` |

来源：[main/core/includes/esp3d_settings_defs.inc#12-15](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc#L12-L15)[main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#12-15](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#L12-L15)

---

## 核心设置参考

### 系统设置

控制核心系统行为和串口通信的设置。

| 设置 | NVS 键 | 类型 | 大小 | 默认值 | INI 节/键 | 描述 |
| --- | --- | --- | --- | --- | --- | --- |
| `esp3d_version` | `sys_version` | string_t | 25 | `"Invalid data"` | NO_INI | 内部版本跟踪 |
| `esp3d_baud_rate` | `sys_baud` | integer_t | 4 | `UART_BAUD_RATE_STR` | system/Baud_rate | UART 串口波特率 |
| `esp3d_spi_divider` | `sys_spi_div` | byte_t | 1 | `1` | NO_INI | 用于 SD 卡的 SPI 分频器 |
| `esp3d_radio_boot_mode` | `net_radio_boot` | byte_t | 1 | `1` | services/Radio_enabled | 启动时启用无线电（0=关闭，1=开启） |

Sources:[main/core/includes/esp3d_settings_defs.inc#47-76](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc#L47-L76)

---

### 网络与 WiFi 设置

连接性和无线服务的配置。

| 设置 | NVS 键 | 类型 | 大小 | 默认值 | 描述 |
| --- | --- | --- | --- | --- | --- |
| `esp3d_radio_mode` | `net_radio_mode` | byte_t | 1 | `3` (WiFi) / `4` (BT) | 0=OFF, 1=STA, 2=AP, 3=Setup, 4=BT, 5=BLE |
| `esp3d_fallback_mode` | `sta_fallback` | byte_t | 1 | `3` | STA 连接失败时的回退模式 |
| `esp3d_hostname` | `net_hostname` | string_t | 32 | `ESP3D_HOSTNAME` | 设备网络名称 |
| `esp3d_sta_ssid` | `sta_ssid` | string_t | 32 | `""` | WiFi Station SSID |
| `esp3d_sta_ip_mode` | `sta_ip_mode` | byte_t | 1 | `0` | 0=DHCP, 1=Static |
| `esp3d_ap_ssid` | `ap_ssid` | string_t | 32 | `"esp3dx"` | WiFi 接入点 SSID |
| `esp3d_http_port` | `http_port` | integer_t | 4 | `80` | Web 服务器端口 |

Sources:[main/core/includes/esp3d_settings_defs.inc#79-240](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc#L79-L240)

---

### 界面与显示设置

基于 LVGL 的触摸屏接口与电源管理的相关设置。

| 设置 | NVS 键 | 类型 | 大小 | 默认值 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `esp3d_ui_language` | `ui_lang` | string_t | 16 | `"en"` | 界面语言代码 |
| `esp3d_ui_theme` | `ui_theme` | byte_t | 1 | `0` | UI Theme (0=Light, 1=Dark) |
| `esp3d_screen_brightness` | `scr_bright` | byte_t | 1 | `255` | 背光亮度（0-255） |
| `esp3d_screen_dim_brightness` | `scr_dim_bright` | byte_t | 1 | `50` | 调暗后的背光亮度 |
| `esp3d_screen_timeout` | `scr_timeout` | integer_t | 4 | `60` | 调暗前的秒数 |
| `esp3d_screen_off_timeout` | `scr_off_timeout` | integer_t | 4 | `300` | 进入休眠前的秒数 |

Sources:[main/core/includes/esp3d_settings_defs.inc#630-675](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc#L630-L675)

---

## 目标平台专用设置（FluidNC / grblHAL）

这些设置在目标平台专用的 `.inc` 文件中定义，用于管理 CNC 手持控制器的行为。

### 点动配置（步数与进给速度）

点动值以分号分隔的字符串形式存储，以便动态填充界面选择菜单。

| 设置 | NVS 键 | 类型 | 大小 | 默认值 | 轴 |
| --- | --- | --- | --- | --- | --- |
| `esp3d_x_jog_steps` | `jog_x_steps` | string_t | 128 | `"0.01;0.1;1;10;50;100"` | X |
| `esp3d_z_jog_steps` | `jog_z_steps` | string_t | 128 | `"0.01;0.1;1;10;50"` | Z |
| `esp3d_x_jog_feedrates` | `jog_x_feed` | string_t | 128 | `"100;500;1000;2000;5000"` | X |
| `esp3d_a_jog_feedrates` | `jog_a_feed` | string_t | 128 | `"60;180;360;720;1440"` | A |

来源：[main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#75-172](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#L75-L172)[main/target/cnc/grblhal/esp3d_target_settings_defs.inc#90-187](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_target_settings_defs.inc#L90-L187)

### 界面功能标志与硬件调整

| 设置 | NVS 键 | 类型 | 大小 | 默认值 | 描述 |
| --- | --- | --- | --- | --- | --- |
| `esp3d_probe_enabled` | `tgt_probe` | byte_t | 1 | `1` | 在 Web 界面中显示探针屏幕 |
| `esp3d_macros_enabled` | `tgt_macros` | byte_t | 1 | `1` | 在 Web 界面中显示宏屏幕 |
| `esp3d_change_tool_enabled` | `tgt_tool_chg` | byte_t | 1 | `1` | 在 Web 界面中显示换刀屏幕 |
| `esp3d_mpg_enabled` | `tgt_mpg` | byte_t | 1 | `0` | grblHAL MPG 令牌模式（仅 grblHAL） |
| `esp3d_swap_rx_tx` | `tgt_swap_rxtx` | byte_t | 1 | `0` | 交换 UART RX/TX 引脚 |
| `esp3d_bypass_safety_focus` | `tgt_byp_safe` | byte_t | 1 | `0` | 绕过安全焦点检查 |
| `esp3d_jog_show_all_axes` | `tgt_all_axes` | byte_t | 1 | `0` | 设置列表：显示 6 个轴的点动设置（1）或仅显示检测到的轴的点动设置（0） |
| `esp3d_jog_position_unit` | `tgt_jog_pos_u` | byte_t | 1 | `0` | 点动和探针使用报告单位，并在每条 `$J` / 探针行中附带单位字（1），或使用模态 G20/G21（0）。标签为 *Commands in position unit*。INI `[pendant] Jog_in_position_unit` |

来源：[main/target/cnc/grblhal/esp3d_target_settings_defs.inc#25-83](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_target_settings_defs.inc#L25-L83)[main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#25-68](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#L25-L68)

---

## 设置数据流与访问

下图展示了数据从 NVS 存储经由 `ESP3DSettings` 流向特定命令处理器（如 `ESP132`（套接字地址）和 `ESP133`（套接字端口））的过程。

### 命令访问流程

```mermaid
flowchart LR
    subgraph subGraph2 ["命令（代码实体）"]
        ESP132["ESP3DCommands::ESP132（套接字客户端地址）"]
        ESP133["ESP3DCommands::ESP133（套接字客户端端口）"]
    end
    subgraph Management
        CLASS["ESP3DSettings esp3dXsettings"]
        READ_INT["readUint32()"]
        READ_STR["readString()"]
    end
    subgraph Storage
        NVS["NVS 闪存 'ESP3D_X'"]
    end
    NVS --> READ_INT
    NVS --> READ_STR
    READ_INT --> CLASS
    READ_STR --> CLASS
    CLASS --> ESP132
    CLASS --> ESP133
```

来源：[main/core/commands/esp132.cpp#29-86](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp132.cpp#L29-L86)[main/core/commands/esp133.cpp#29-83](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp133.cpp#L29-L83)

## 运行时状态持久化

有些设置并非用于 INI 配置，而是持久化到 NVS，以便在重启后保持界面状态。这些设置使用 `NO_INI` 宏。

- 点动索引：`esp3d_x_jog_step_idx`、`esp3d_x_jog_feedrate_idx` 等。[main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#179-275](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#L179-L275)
- 目标平台专有项：`esp3d_swap_rx_tx` 用于硬件 UART 配置。[main/target/cnc/grblhal/esp3d_target_settings_defs.inc#25-30](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_target_settings_defs.inc#L25-L30)

来源：[main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#179-275](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#L179-L275)[main/target/cnc/grblhal/esp3d_target_settings_defs.inc#194-250](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_target_settings_defs.inc#L194-L250)
