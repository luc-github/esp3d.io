---
title: "cnc_shared"
---

# cnc_shared

## 概述

**cnc_shared** 模块（`main/display/cnc/`）是手持控制器固件中共用的 CNC 用户界面层。它实现了**三种受支持的 CNC 固件目标**（FluidNC、grblHAL 和 grbl）**通用**的每一个屏幕和组件，从而使各固件专用模块（[fluidnc_module](fluidnc_module.md)、[grbl_module](grbl_module.md)、[grblhal_module](grblhal_module.md)）只需提供其协议特有的行为（状态解析、命令方言、文件/探测流程）。

它包含：

- **应用屏幕**（`screens/`）——面向操作者的 UI：点动、实时状态、宏、设置、信息和固件状态
- **固件状态组件**（`components/firmware_status.*`）——由实时值系统提供数据的共用连接/状态指示器
- **共用定义**——`esp3d_firmware_states.h`（映射到颜色/标签的规范机器状态枚举）和 `esp3d_system_translations_defs.inc`（屏幕翻译）
- **各分辨率资源**（`res_320_240/`、`res_480_272/`、`res_480_320/`、`res_800_480/`）——每种受支持屏幕尺寸的字体、图片和布局常量

> **上级模块：** [UI_Framework_&_Screens](UI_Framework_and_Screens.md) —— cnc_shared 构建在通用屏幕框架（[ui_core](ui_core.md)、[ui_components](ui_components.md)）及其提供的可复用组件（虚拟按钮、圆形菜单、列表菜单、消息框）之上。

---

## 架构概述

```mermaid
flowchart TD
    MAIN["main_screen\n导航中枢（圆形菜单）"]
    JOG["jog_screen\n多轴点动"]
    STATUS["status_screen\n实时机器状态"]
    MACROS["macros_screen + macro_manager\n用户 G-code 宏"]
    SETTINGS["settings_screen + settings_list_screen\n固件设置"]
    INFO["information_screen\n系统信息"]
    FWSTAT["firmware_status 组件\n连接与状态指示"]

    MAIN --> JOG
    MAIN --> STATUS
    MAIN --> MACROS
    MAIN --> SETTINGS
    MAIN --> INFO
    FWSTAT -.->|"状态 / 连接反馈"| STATUS
    FWSTAT -.-> MAIN

    subgraph FW["固件专用模块"]
        FLUIDNC["fluidnc_module"]
        GRBL["grbl_module"]
        GRBLHAL["grblhal_module"]
    end

    JOG & STATUS & MACROS & SETTINGS -->|"命令 / 查询"| FW
    FW -->|"解析后的状态报告"| FWSTAT
```

---

## 子模块

### [firmware_status](firmware_status.md) —— 固件状态组件

共用组件（`components/firmware_status.*`），用于跟踪所连接 CNC 固件的状态——连接生命周期、机器状态枚举（`esp3d_firmware_states.h`）以及在多个屏幕间复用的可视化状态指示器。它对各固件目标上报的内容进行归一化，因此无论机器运行的是 FluidNC、grblHAL 还是 grbl，UI 的响应都完全一致。

### [status_screen](status_screen.md) —— 实时状态屏幕

操作者查看机器实时状态的视图：轴位置（工件/机器坐标）、进给与主轴倍率、当前状态以及正在运行的任务进度。它订阅实时值系统，因此当状态报告从固件持续流入时会不断更新——UI 本身不需要轮询循环。

### [jog_screen](jog_screen.md) —— 点动屏幕

多轴点动界面：轴选择、点动距离步长、连续与增量移动，以及速率控制。设计上既支持通过触摸（虚拟按钮）驱动，也支持在带有物理旋转编码器/按键的开发板上通过它们驱动，并在仅有触摸的开发板上提供屏幕输入模拟。

### [macro_system](macro_system.md) —— 宏系统

用户自定义的 G-code 宏：`macro_manager.*` 负责具名宏序列的存储与执行，`macros_screen.*` 提供用于浏览、启动和管理它们的列表菜单 UI。宏通过手动输入所走的同一命令管线发送到固件。

### [settings](settings.md) —— 设置屏幕

固件设置管理：`settings_screen.*` 用于单个设置的编辑（带校验），`settings_list_screen.*` 用于浏览固件公开的完整设置表（例如在 ESP3D 风格的目标上通过 `ESP400` 命令）。数值在进入屏幕时读取，并通过当前活动的传输层写回。

### [navigation_screens](navigation_screens.md) —— 导航与信息屏幕

导航主干：`main_screen.*`——启动后显示的中央枢纽，所有功能屏幕都由它到达（圆形菜单）——以及 `information_screen.*`，用于报告系统与固件信息（版本、IP 地址、构建选项）。

---

## 与固件专用模块的关系

cnc_shared 有意**不包含任何协议逻辑**。命令格式化、状态报告解析、文件传输、探测和换刀流程都位于各目标专用模块中：

- [fluidnc_module](fluidnc_module.md) —— FluidNC 目标（`main/display/cnc/fluidnc/`）
- [grbl_module](grbl_module.md) —— grbl 目标（`main/display/cnc/grbl/`）
- [grblhal_module](grblhal_module.md) —— grblHAL 目标（`main/display/cnc/grblhal/`）

共用屏幕通过通用的 G-code 处理程序和客户端传输层发出命令并消费状态（参见 [gcode_host](gcode_host.md) 和 [Communication_Transports](Communication_Transports.md)），这正是让一份屏幕实现能够服务于全部三种固件方言的原因。


## 设计文档（代码仓库）

- [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)
- [fluidnc](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/)
- [grblhal](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/)
