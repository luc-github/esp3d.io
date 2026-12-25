---
title: "ESP3D-X 仓库概述"
---

# ESP3D-X 仓库概述

## 用途

`ESP3D-X` 是一个基于 ESP-IDF 5.x 的固件项目，面向运行在 ESP32/ESP32-S3 硬件上的触摸屏 CNC 手持控制器。它为使用 FluidNC、grbl 或 grblHAL 控制的 CNC 机器提供多传输方式、多固件目标的手持控制器界面。该固件负责实时 GCode 流传输、机器状态显示、点动控制、探测、文件管理和远程访问——所有这些都在主目标开发板上没有外部 PSRAM 的单颗资源受限 MCU 上完成。

---

## 端到端架构

### 顶层模块图

```mermaid
graph TD
    subgraph Host["主机 / 开发者机器"]
        TOOLS["Build & Development Tools\ntools/ · build_scripts/\nui_studio · fw_simulator · comm clients"]
    end

    subgraph ESP32["ESP32 / ESP32-S3 目标"]
        subgraph BSP["Board Support Package\nboards/*/components/bsp/"]
            BOARD["board_init.c\nDisplay · Touch · LVGL tick\nButtons · Encoder · Potentiometer"]
        end

        subgraph HAL["Hardware Peripheral Drivers\nhardware/"]
            DISP["Display drivers\nSPI · I80 · RGB"]
            TOUCH["Touch drivers\nFT5x06 · FT6336U · GT911 · XPT2046"]
            INPUT["Physical inputs\nButtons · Encoder · Switch · Potentiometer"]
            BUZZ["Buzzer\nLEDC PWM"]
        end

        subgraph CORE["Core Platform & Infrastructure\nmain/core/ · components/esp3d_log/"]
            ENTRY["app_main → ESP3DX::begin()"]
            SETTINGS["ESP3DSettings（NVS）"]
            VALUES["ESP3DValues\nObservable pub/sub bus"]
            CMD["ESP3DCommands\n[ESPxxx] handlers"]
            LOG["esp3d_log\nMacros · Backends · Hooks"]
            TRANS["ESP3DTranslationService\nLNG1 binary blobs"]
        end

        subgraph UI["UI Framework & Screens\nmain/display/"]
            UICORE["UIManager · ESP3DXUi\ntft_ui_task (Core 1)"]
            THEME["Theme system\n26 semantic tokens · 4 themes"]
            RES["esp3d_resources\nFlash partition XIP"]
            COMP["Reusable components\nCircularMenu · ListMenu\nPanel · VirtualButtons · Keyboard"]
            SCREENS["Screens\nSplash · Main · Jog · Status\nFiles · Probe · Settings · …"]
            CNC_UI["CNC-specific UI\ncnc/fluidnc · cnc/grbl · cnc/grblhal"]
        end

        subgraph CNC["CNC 固件集成\nmain/modules/gcode_host/ · main/target/"]
            GHOST["ESP3DGCodeHostService\n双队列 · 状态机\n流控闸门"]
            HANDLER["ESP3DGCodeHandlerService\nFluidNC / grbl / grblHAL\n协议解析器"]
            FLOW["gcodeHostFlow*\nOk 应答额度 · 规划器 · RX 窗口"]
        end

        subgraph TRANSPORT["通信传输层\nmain/modules/"]
            SER["串口 UART"]
            BTS["蓝牙 SPP"]
            BLE["蓝牙 BLE GATT"]
            USB["USB 串口 OTG"]
            SOCK["套接字 TCP"]
            WSC["WebSocket 客户端"]
        end

        subgraph NETWORK["网络与 Web 服务\nmain/modules/network/"]
            WIFI["ESP3DWifiClient\nSTA · AP"]
            HTTP["HTTP 服务器\nWebUI · 文件 · WebDAV"]
            WSRV["WebSocket 服务器\nWebUI · 数据流"]
            MDNS["mDNS"]
            SSDP["SSDP / UPnP"]
        end

        subgraph STORAGE["存储与配置\nmain/modules/filesystem/"]
            FLASH["闪存文件系统\n/fs（FAT 或 LittleFS）"]
            SD["SD 卡\n/sd（SPI 或 SDIO）"]
            UPD["更新服务\n启动时 SD 更新"]
            CFG["配置文件\nINI 解析器"]
        end
    end

    TOOLS -->|idf.py build / flash| ESP32
    BOARD --> HAL
    ENTRY --> CORE
    CORE --> VALUES
    VALUES --> UI
    VALUES --> CNC
    UICORE --> COMP
    COMP --> SCREENS
    SCREENS --> CNC_UI
    CNC_UI --> GHOST
    GHOST <--> HANDLER
    HANDLER --> VALUES
    GHOST --> TRANSPORT
    TRANSPORT <-->|UART 字节| CNC_HW["CNC Controller\nFluidNC · grbl · grblHAL"]
    WIFI --> NETWORK
    NETWORK --> VALUES
    CORE --> STORAGE
    UPD --> VALUES
    LOG --> LOGBE["Log Backends\nSD · UART2 · Telnet · WebSocket"]
```

---

### 启动与初始化流程

```mermaid
sequenceDiagram
    participant IDF as ESP-IDF 运行时
    participant Main as app_main（核心 0）
    participant X as ESP3DX::begin()
    participant BSP as board_init()
    participant UI as tft_ui_task（核心 1）
    participant NET as networkTask（核心 0）
    participant STR as streamTask（核心 0）

    IDF->>Main: app_main()
    Main->>X: ESP3DX::begin()
    X->>X: esp3d_log_init()
    X->>X: nvs_flash_init()
    X->>BSP: board_init() - 显示 · 触摸 · LVGL 节拍
    X->>X: ESP3DSettings::validate / 重置 NVS
    X->>X: ESP3DValues::initialize()
    X->>X: ESP3DTranslationService::begin()
    X->>UI: 创建固定到核心 1 的 tft_ui_task
    UI->>UI: UIManager::initialize() - 加载资源 / 主题
    UI->>UI: splash_screen::create()
    X->>X: ESP3DUpdateService::begin() - SD 更新检查
    X->>STR: ESP3DXStream::begin() - GCode 流水线
    X->>NET: ESP3DXNetwork::begin() - WiFi 或 BT
    loop 每个 LVGL tick（核心 1）
        UI->>UI: ESP3DValues::handle() - 排空更新队列
        UI->>UI: lv_timer_handler()
    end
```

---

### 核心数据流

```mermaid
flowchart LR
    subgraph Inputs["用户输入（核心 1）"]
        TOUCH2["触摸 / 按键\n编码器 / 开关"]
    end

    subgraph UILayer["UI 层（核心 1）"]
        SCR["当前屏幕\n（点动 / 状态 / 文件 / …）"]
    end

    subgraph Bus["ESP3DValues\n（可观察总线）"]
        PUB(("publish\nset_value()"))
        SUB(("subscribe\ncallback"))
    end

    subgraph CNCLayer["CNC 集成（核心 0）"]
        GH["GCodeHostService\n调度器 + 流控"]
        PARSE["GCodeHandlerService\n协议解析器"]
    end

    subgraph Wire["传输层"]
        UART["UART / BT / USB\n/ TCP / WS"]
    end

    subgraph HW["CNC 控制器"]
        FW["FluidNC / grbl / grblHAL"]
    end

    TOUCH2 --> SCR
    SCR -->|"send_gcode(jog cmd)"| GH
    GH -->|受流量控制的 TX| UART
    UART <-->|字节| FW
    FW -->|状态报告 / ok| UART
    UART -->|RX 行| PARSE
    PARSE -->|"set_value(positions / status / …)"| PUB
    PUB --> Bus
    Bus --> SUB
    SUB -->|核心 1 上的回调| SCR
    SCR -->|"lv_obj_set_text(…)"| SCR
```

---

### FreeRTOS 任务布局

```mermaid
graph LR
    subgraph Core0["核心 0"]
        NET2["networkTask\nWiFi 生命周期 + 服务启动"]
        STREAM["streamTask\nGCode 主机 + 传输分发"]
        RXSER["esp3d_serial_rx_task\n或 BT / USB / Socket 接收任务"]
    end

    subgraph Core1["核心 1"]
        LVGL2["tft_ui_task\nLVGL 处理程序 · 屏幕更新"]
    end

    subgraph Shared["共享（互斥锁保护）"]
        VAL2["ESP3DValues"]
        SET2["ESP3DSettings（NVS）"]
        GFS2["GlobalFileSystem"]
        LOG2["esp3d_log"]
    end

    NET2 <--> VAL2
    STREAM <--> VAL2
    LVGL2 <--> VAL2
    NET2 <--> SET2
    STREAM <--> GFS2
    LVGL2 <--> SET2
```

---

### CNC GCode 流控状态机

```mermaid
stateDiagram-v2
    direction LR
    [*] --> start
    start --> ready_to_read_cursor
    ready_to_read_cursor --> read_cursor : 没有待处理请求
    read_cursor --> send_gcode_command : 读取行
    read_cursor --> end : EOF
    send_gcode_command --> wait_for_ack : 已达在途请求上限
    send_gcode_command --> ready_to_read_cursor : 额度正常
    wait_for_ack --> ready_to_read_cursor : 已收到 ok
    wait_for_ack --> error : 超时 10 秒
    ready_to_read_cursor --> paused : 已请求暂停
    paused --> ready_to_read_cursor : 恢复
    error --> end
    end --> [*]
```

---

### 传输方式选择（构建时）

```mermaid
graph TD
    BUILD["CMakeLists.txt\n功能标志"]

    BUILD --> SER2["串口 UART\n（默认）"]
    BUILD --> BTS2["BT SPP\nESP3D_BT_SERIAL_FEATURE"]
    BUILD --> BLE2["BT BLE GATT\nESP3D_BT_BLE_FEATURE"]
    BUILD --> USB2["USB Serial OTG\nESP3D_USB_SERIAL_FEATURE"]
    BUILD --> SOC2["Socket Client TCP\nSOCKET_CLIENT_SERVICE"]
    BUILD --> WSC2["WebSocket Client\nESP3D_WS_CLIENT_SERVICE_FEATURE"]

    BTS2 -- "无 PSRAM：互斥" --> WIFI2["WiFi 传输方式\n（SOC / WSC）"]
    BLE2 -- "无 PSRAM：互斥" --> WIFI2
    BTS2 -- "one radio" --- BLE2
    SOC2 -- "same CNC-over-WiFi role" --- WSC2

    SANITY["cmake/sanity_check.cmake\n强制执行所有互斥规则"]
    BUILD --> SANITY
```

---

### WiFi / CNC 产品模型

```mermaid
graph LR
    subgraph SKU_A["SKU A - 串口 CNC + WiFi 遥控"]
        SA_CNC["串口 / USB UART → CNC 控制器"]
        SA_WIFI["WiFi → HTTP WebUI · WS 数据 · mDNS · SSDP"]
    end

    subgraph SKU_B["SKU B - 仅 WiFi CNC"]
        SB_CNC["Socket 客户端 TCP → CNC 控制器"]
        note["WebUI · SSDP · WS 服务器已禁用\n(cmake/sanity_check.cmake)"]
    end

    subgraph SKU_C["SKU C - 蓝牙 CNC"]
        SC_CNC["BT SPP 或 BLE → CNC 控制器"]
        SC_note["WiFi 已禁用（无 PSRAM）\n仅有约 10 KB 堆内存可用"]
    end
```

---

## 核心模块参考

| 模块 | 路径 | 主要文档 |
|---|---|---|
| **开发板支持包** | `boards/*/components/bsp/` | `docs/guides/board_build_guidelines.md` |
| **硬件外设驱动** | `hardware/` | `docs/architecture/display_drivers.md`、`docs/architecture/Input_system.md` |
| **核心平台与基础设施** | `main/core/`、`components/esp3d_log/` | `docs/guides/esp32_memory_constraints.md`、`docs/guides/esp3d_log_guide.md` |
| **UI 框架与屏幕** | `main/display/` | `docs/architecture/screens_architecture.md`、`docs/architecture/screen_transitions_flow.md`、`docs/ui_resources/theme_palette.md`、`docs/ui_resources/ui_style_guide.md` |
| **CNC 固件集成** | `main/modules/gcode_host/`、`main/target/` | `docs/architecture/gcode_host_architecture.md`、`docs/architecture/gcode_host_streaming_flow.md` |
| **通信传输方式** | `main/modules/serial/`、`bt_serial/`、`bt_ble/`、`usb_serial/`、`usb_cdc_device/`、`socket_client/`、`websocket_client/` | `docs/architecture/connection_management.md`、`esp3d.io/esp3d-starlight/docs/specs/websockets_protocol_V1.md` |
| **网络与 Web 服务** | `main/modules/network/`、`wifi/`、`http/`、`websocket_server/`、`mdns/`、`ssdp/` | `docs/features/feature_resource_matrix.md`、`docs/features/mdns.md` |
| **存储与配置** | `main/modules/filesystem/`、`update/`、`config_file/` | `esp3d.io/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md`、`docs/ui_resources/development.md` |
| **构建与开发工具** | `tools/` | `docs/guides/tools.md`、`docs/guides/board_build_guidelines.md` |
| **日志后端** | `main/modules/log/` | `docs/guides/esp3d_log_guide.md` |

### 关键架构文档

| 文档 | 主题 |
|---|---|
| `docs/architecture/connection_management.md` | 传输生命周期、连接状态（`U/T/C/?/A`） |
| `docs/architecture/gcode_host_architecture.md` | 核心与 CNC 领域划分、CMake 连接 |
| `docs/architecture/gcode_host_streaming_flow.md` | 状态机、暂停/恢复/中止、流控门控 |
| `docs/architecture/esp3d_message_priority_system.md` | 普通消息与高优先级消息路由 |
| `docs/architecture/screens_architecture.md` | 屏幕注册、`GenericScreen` 基类 |
| `docs/architecture/screen_transitions_flow.md` | 基于定时器的安全切换惯用法 |
| `docs/architecture/Input_system.md` | 编码器、按键、开关、电位器处理管线 |
| `docs/architecture/display_drivers.md` | SPI/I80/RGB 驱动栈、方向计算 |
| `esp3d.io/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md` | ESP32 与 MCU 之间的 SD 总线仲裁 |
| `docs/features/feature_resource_matrix.md` | 功能兼容性、WiFi/CNC SKU 模型 |
| `docs/guides/esp32_memory_constraints.md` | 堆碎片、最坏情况 RAM 预算 |
| `docs/guides/esp3d_log_guide.md` | 日志宏、后端、运行时钩子 |
| `docs/ui_resources/development.md` | `ui_resources` 分区二进制格式、SD 更新流程 |
| `docs/ui_resources/theme_palette.md` | 26 个语义颜色标记、各主题的 RGBA 值 |
| `docs/ui_resources/ui_style_guide.md` | `ThemeStyles` 架构、`apply*` 函数目录 |
| `docs/guides/ui_resources_guide.md` | 添加图标与字体、SD 卡更新流程 |
| `docs/hardware/pibot-cnc-pendant-hardware-documentation.md` | 手持控制器硬件参考 |

### 构建命令

```bash
# Build for a specific board/variant
idf.py build

# Flash and monitor
idf.py flash monitor

# Multi-board build (via build manager)
python tools/build_scripts/build_mgr.py

# Generate UI resources partition
python tools/build_scripts/generate_resources.py

# Launch UI Studio (theme/image/font editor)
cd tools/ui_studio && python app.py
```

---

## 模块文档

| 模块 | 内容 |
|---|---|
| [Board_Support_Packages](Board_Support_Packages.md) | 支持的 18 款开发板：BSP、出厂应用、引导程序、构建脚本 |
| [Hardware_Peripheral_Drivers](Hardware_Peripheral_Drivers.md) | 显示驱动（SPI/I80/RGB）、触摸、物理输入、总线、蜂鸣器 |
| [Core_Platform_&_Infrastructure](Core_Platform_and_Infrastructure.md) | 入口点、esp3d_core、[ESPxxx] 命令、可观察值、日志、翻译 |
| [UI_Framework_&_Screens](UI_Framework_and_Screens.md) | LVGL 框架、可复用组件、通用与 CNC 屏幕（FluidNC/grbl/grblHAL） |
| [CNC_Firmware_Integration](CNC_Firmware_Integration.md) | G 代码主机、流式传输、FluidNC / grbl / grblHAL 协议解析器 |
| [Communication_Transports](Communication_Transports.md) | UART、蓝牙 SPP/BLE、USB OTG、TCP 套接字、WebSocket 客户端 |
| [Network_&_Web_Services](Network_and_Web_Services.md) | WiFi、HTTP/WebUI 服务器、WebSocket 服务器、mDNS、SSDP、身份验证 |
| [Storage_&_Configuration](Storage_and_Configuration.md) | 文件系统（flash/SD）、更新服务、INI 配置文件 |
| [Build_&_Development_Tools](Build_and_Development_Tools.md) | 构建脚本、固件模拟器、UI Studio、通信客户端 |
| [embedded_webui](embedded_webui.md) | 从 flash 提供服务的极简嵌入式网页（终端、文件、更新） |
| [logging_backends](logging_backends.md) | 日志后端（串口监视器、SD、网络） |

---

## 相关模块

- [logging_backends](logging_backends.md)


## 开发者指南（教程）

用于**扩展**固件的实用指南（提取自 DeepWiki 分析）：

- [guide_development](guide_development.md) — 指南概览
- [guide_build_system](guide_build_system.md) — 构建系统与功能开关
- [guide_adding_screens](guide_adding_screens.md) — 添加屏幕
- [guide_adding_settings](guide_adding_settings.md) — 添加持久化设置
- [guide_adding_realtime_values](guide_adding_realtime_values.md) — 添加实时值
- [guide_extending_gcode](guide_extending_gcode.md) — 扩展 G 代码支持
- [guide_translations](guide_translations.md) — 处理翻译
- [guide_custom_ui_components](guide_custom_ui_components.md) — 创建 UI 组件
- [guide_debugging](guide_debugging.md) — 调试与测试

其他参考资料：

- [settings_reference](settings_reference.md) — 完整设置目录（NVS 键、类型、默认值）
- [glossary](glossary.md) — 项目术语表


## 设计文档（仓库）

- [features.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/features.md)
- [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md)
- [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)
- [user_documentation](https://github.com/luc-github/ESP3D-X/blob/main/docs/user%20documentation/user_doc/user_documentation.md)
