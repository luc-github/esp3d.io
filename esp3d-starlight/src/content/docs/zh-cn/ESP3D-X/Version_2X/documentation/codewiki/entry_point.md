---
title: "入口点模块"
---

# 入口点模块

## 概述

**入口点**模块是 ESP-IDF 运行时与整个 ESP3D-X 固件之间的单文件桥梁。它由 `main/main.cpp` 组成，其中仅包含 ESP-IDF 所要求的必需函数 `app_main()`。所有真正的启动逻辑都会立即委托给 `ESP3DX::begin()`，这使该模块成为一个精简但在架构上极为重要的网关。

```cpp
// main/main.cpp  — the complete file
static ESP3DX myTft;
extern "C" void app_main(void) { myTft.begin(); }
```

`ESP3DX` 类（定义于 `main/core/includes/esp3d_x.h`，实现于 `main/core/esp3d_x.cpp`）以严格的、按依赖关系排序的顺序协调各个子系统的启动。对于任何处理启动行为、功能门控或内存预算的人来说，理解这一顺序都至关重要。

---

## 架构

### 在系统中的位置

```mermaid
graph TD
    ESPIDF["ESP-IDF 运行时\n（FreeRTOS 调度器启动）"]
    MAIN["main/main.cpp\napp_main()"]
    ESP3DX["ESP3DX::begin()\nmain/core/esp3d_x.cpp"]

    BOARD["BSP：board_init()\nboards/&lt;target&gt;/components/bsp/"]
    NVS["NVS 闪存\n设置持久化"]
    SETTINGS["ESP3DSettings\n基于 NVS 的配置"]
    FS["闪存文件系统\n闪存 + 可选 SD"]
    VALUES["ESP3DValues\n可观察的系统状态"]
    UI["ESP3DXUi → tft_ui_task\n核心 1 上的 LVGL"]
    STREAM["ESP3DXStream\nGCode 流水线"]
    NETWORK["ESP3DXNetwork → networkTask\n核心 0 上的 WiFi / BT"]

    ESPIDF --> MAIN
    MAIN --> ESP3DX
    ESP3DX --> BOARD
    ESP3DX --> NVS
    NVS --> SETTINGS
    ESP3DX --> FS
    ESP3DX --> VALUES
    ESP3DX --> UI
    ESP3DX --> STREAM
    ESP3DX --> NETWORK
```

`app_main()` 在所有硬件外设就绪后，由 ESP-IDF 调度器在**核心 0** 上调用一次。它是一个 `C` 链接符号（`extern "C"`），因为 ESP-IDF 的启动代码是 C，而固件是 C++。

---

## 组件关系

```mermaid
graph LR
    MAIN["main/main.cpp"]
    X["esp3d_x.h / esp3d_x.cpp\nESP3DX"]
    LOG["esp3d_log\n串口日志后端"]
    BSP["board_init.h\nBSP（板级特定）"]
    NVS_LIB["nvs_flash（ESP-IDF）"]
    SETTINGS["esp3d_settings.h\nESP3DSettings"]
    FS["esp3d_flash.h / esp3d_sd.h\n文件系统"]
    UPDATE["esp3d_update_service.h\nOTA + 资源更新"]
    VALUES["esp3d_values.h\nESP3DValues"]
    TRANS["esp3d_translation_service.h\n翻译"]
    UI["esp3d_x_ui.h\nESP3DXUi"]
    STREAM["esp3d_x_stream.h\nESP3DXStream"]
    NET["esp3d_x_network.h\nESP3DXNetwork"]
    BUZZER["esp3d_sound.h"]
    SENSOR["esp3d_sensor.h"]
    LUA["EspLuaEngine"]
    CAM["camera.h"]

    MAIN -->|"实例化 &\n调用 begin()"| X
    X --> LOG
    X --> BSP
    X --> NVS_LIB
    X --> SETTINGS
    X --> FS
    X --> UPDATE
    X --> VALUES
    X --> TRANS
    X --> UI
    X --> STREAM
    X --> NET
    X -.->|"#if ESP3D_BUZZER_FEATURE"| BUZZER
    X -.->|"#if ESP3D_SENSOR_FEATURE"| SENSOR
    X -.->|"#if ESP3D_LUA_INTERPRETER_FEATURE"| LUA
    X -.->|"#if ESP3D_CAMERA_FEATURE"| CAM
```

虚线表示由 CMake 功能开关控制的**编译期可选**子系统。

---

## 初始化顺序（启动流程）

`ESP3DX::begin()` 在主任务（核心 0）上执行，并遵循严格的顺序。标记为 `[optional]` 的步骤只有在对应的 CMake 功能开关启用时才会被编译进去。

```mermaid
sequenceDiagram
    participant IDF as ESP-IDF 运行时
    participant MAIN as app_main()
    participant X as ESP3DX::begin()
    participant BSP as board_init()
    participant NVS as nvs_flash
    participant SET as ESP3DSettings
    participant FS as Flash / SD 文件系统
    participant UPD as UpdateService
    participant VAL as ESP3DValues
    participant UI as ESP3DXUi
    participant STR as ESP3DXStream
    participant NET as ESP3DXNetwork

    IDF->>MAIN: app_main() [核心 0]
    Note over MAIN: ESP3DX 构造函数 → esp3d_log_init()
    MAIN->>X: myTft.begin()

    X->>NVS: nvs_flash_init() [损坏则擦除]
    X->>BSP: board_init() [LCD、触摸、LVGL tick]
    X->>SET: isValidSettingsNvs() → 读取或 reset()

    Note over X: [可选] 蜂鸣器、Lua、传感器、USB、摄像头

    X->>FS: flashFs.begin()
    X->>FS: sd.begin() [可选：SD_CARD_FEATURE]

    X->>UPD: detect() [可选：UPDATE_FEATURE]
    Note over UPD: 扫描 SD 卡以查找固件/配置/资源，但尚未应用

    X->>VAL: esp3dXValues.initialize()

    X->>UI: esp3dTranslationService.begin() + esp3dXui.begin() [可选：DISPLAY_FEATURE]
    Note over UI: 在核心 1 上生成 tft_ui_task（LVGL 循环）

    alt 待处理更新 [UPDATE_FEATURE]
        X->>UI: waitFirstFrameRendered(3000ms)
        X->>UPD: begin() → 应用更新并重启
        Note over X: 返回 false——系统重启
    else 无更新
        X->>STR: esp3dXstream.begin()[GCode 流水线]
        X->>NET: esp3dXnetwork.begin()[可选：WIFI 或 BT]
        Note over NET: 在核心 0 上创建 networkTask
        X-->>MAIN: return true
    end
```

### 关键观察

| 步骤 | 说明 |
|---|---|
| `esp3d_log_init()` | 在 `ESP3DX` **构造函数**中调用，早于 `begin()`。串口日志后端从第一行代码起就处于活动状态。 |
| `board_init()` | 与 BSP 相关。初始化显示面板、触摸控制器、LVGL tick 定时器以及任何开发板特定的 GPIO。参见[板级支持包文档](Board_Support_Packages.md)。 |
| NVS 校验 | 如果 NVS 损坏或版本不匹配，会调用 `ESP3DSettings::reset()` 恢复出厂默认设置，之后其他代码才会读取设置。 |
| `esp3dXValues.initialize()` | 无论显示功能开关如何，它始终运行。网络与 CNC 代码即使在无头（headless）构建中也可能调用 `set_value` / `get_value`。 |
| `esp3dXui.begin()` | 在生成 `tft_ui_task` 后立即返回。UI 在**核心 1** 上独立运行。调用方任务仅在有更新待处理时才会阻塞。 |
| 更新路径 | 如果检测到更新，`begin()` 会等待更新屏幕变为可见（`waitFirstFrameRendered`），应用更新，然后**返回 `false`**。系统会重启。正常启动路径永远不会执行。 |
| `esp3dXnetwork.begin()` | 生成 `networkTask`，它初始化 TCP/IP 协议栈（`esp_netif_init`），并根据构建配置启动 WiFi 或蓝牙。WiFi 与蓝牙互斥（硬件限制）。 |

---

## 功能开关汇总

入口点的行为会因 `CMakeLists.txt` 中设置的编译期开关而显著变化：

```mermaid
graph TD
    FLAGS["CMake 功能标志"]
    DISPLAY["ESP3D_DISPLAY_FEATURE\n→ UI 任务、翻译、\n  更新屏幕"]
    UPDATE["ESP3D_UPDATE_FEATURE\n→ SD 更新检测与\n  在正常启动前应用更新"]
    WIFI["ESP3D_WIFI_FEATURE\n→ 带 TCP/IP 协议栈的 networkTask"]
    BT["ESP3D_BT_SERIAL_FEATURE /\nESP3D_BT_BLE_FEATURE\n→ 带蓝牙的 networkTask\n（与 WiFi 互斥）"]
    SD["ESP3D_SD_CARD_FEATURE\n→ SD 文件系统初始化、更新检测"]
    USB["ESP3D_USB_SERIAL_FEATURE\n→ USB OTG 主机初始化/反初始化"]
    BUZZER["ESP3D_BUZZER_FEATURE\n→ 声音模块（esp3d_sound）"]
    SENSOR["ESP3D_SENSOR_FEATURE\n→ sensor.begin()"]
    LUA["ESP3D_LUA_INTERPRETER_FEATURE\n→ lua_interpreter.begin()"]
    CAM["ESP3D_CAMERA_FEATURE\n→ camera.begin()"]

    FLAGS --> DISPLAY
    FLAGS --> UPDATE
    FLAGS --> WIFI
    FLAGS --> BT
    FLAGS --> SD
    FLAGS --> USB
    FLAGS --> BUZZER
    FLAGS --> SENSOR
    FLAGS --> LUA
    FLAGS --> CAM
```

参考 `cmake/features.cmake` 了解宏定义，参考 `cmake/sanity_check.cmake` 了解互斥规则（例如 WiFi + BT、socket 客户端 + WebUI）。

**`main/CMakeLists.txt` 源文件（a14）：**

- `TFT_UI_SERVICE` 在 `UI_TIER` = `SMALL` 时仅编译 `display/small_ui`（1.47" 开发板的自包含仪表盘，不包含手持控制器 UI 的任何内容）；其他层级则编译完整的手持控制器 UI。
- `USB_CDC_DEVICE_SERVICE` 添加 `modules/usb_cdc_device`（USB CDC 设备客户端，见 [Communication_Transports.md](Communication_Transports.md)）。
- `ESP3D_LOG_BACKEND` = 5 添加 `modules/log/usb_cdc`（见 [logging_backends.md](logging_backends.md)）。

---

## 启动后的 FreeRTOS 任务拓扑

`begin()` 成功完成后，系统会稳定为以下任务布局：

```mermaid
graph LR
    subgraph "核心 0"
        MAIN_TASK["主任务\n(app_main 返回后，\n任务被删除)"]
        NET_TASK["networkTask\n(ESP3DXNetwork)"]
        STREAM_TASK["streamTask\n(ESP3DXStream)"]
        SERIAL_TASK["esp3d_serial_rx_task\n(可选)"]
        USB_TASK["usb_lib_task\n(可选)"]
        CAM_TASK["摄像头任务\n(可选)"]
    end

    subgraph "核心 1"
        UI_TASK["tft_ui_task\n(LVGL 处理程序)"]
    end

    subgraph "共享状态"
        VALUES_SYS["ESP3DValues\n(互斥锁保护)"]
        SETTINGS_SYS["ESP3DSettings\n(NVS)"]
    end

    NET_TASK <--> VALUES_SYS
    STREAM_TASK <--> VALUES_SYS
    UI_TASK <--> VALUES_SYS
    NET_TASK <--> SETTINGS_SYS
    UI_TASK <--> SETTINGS_SYS
```

> ⚠️ **关键约束**：LVGL 是单线程的，并且只在 `tft_ui_task` 内的 **核心 1** 上运行。所有其他任务绝不能直接调用 LVGL API。共享数据通过 `ESP3DValues`（可观察、互斥保护）进行交换。完整的 LVGL 线程模型请参见 [UI Framework & Screens 文档](UI_Framework_and_Screens.md)。

---

## 更新启动路径详解

当在 SD 卡上检测到固件或资源更新时，启动流程会偏离正常运行流程：

```mermaid
flowchart TD
    A["begin() 开始"] --> B[FS + SD 初始化]
    B --> C{SD 可用？}
    C -- 否 --> D[跳过更新检测]
    C -- 是 --> E["UpdateService::detect()"]
    E --> F{找到更新？}
    F -- 否 --> D
    D --> G["esp3dXValues.initialize()"]
    G --> H["esp3dXui.begin()"]
    H --> I["esp3dXstream.begin()"]
    I --> J["esp3dXnetwork.begin()"]
    J --> K[return true - 正常运行]

    F -- 是 --> L["esp3dXValues.initialize()"]
    L --> M["esp3dXui.begin()\n显示 update_screen"]
    M --> N[waitFirstFrameRendered 3000ms]
    N --> O["UpdateService::begin()\n应用固件 / 资源 / 配置"]
    O --> P{成功？}
    P -- 是 --> Q[waitUpdateCompletionRendered\n+ 固定延时]
    P -- 否 --> Q
    Q --> R[系统重启]
    R --> A
```

---

## 相关模块

| 模块 | 关系 |
|---|---|
| [Core Platform & Infrastructure](Core_Platform_and_Infrastructure.md) | 定义 `ESP3DX`、`ESP3DSettings`、`ESP3DValues`、`ESP3DCommands`，以及启动时初始化的日志系统 |
| [Board Support Packages](Board_Support_Packages.md) | `board_init()` 在 `begin()` 中直接调用 —— 为每个硬件目标提供显示、触摸和 LVGL tick |
| [UI Framework & Screens](UI_Framework_and_Screens.md) | `ESP3DXUi::begin()` 启动 LVGL 任务；入口点通过 `waitFirstFrameRendered` 控制更新流程 |
| [CNC Firmware Integration](CNC_Firmware_Integration.md) | `ESP3DXStream::begin()` 在更新检查之后启动 GCode 流水线任务 |
| [Network & Web Services](Network_and_Web_Services.md) | `ESP3DXNetwork::begin()` 派生网络任务（WiFi 或蓝牙，构建期互斥） |
| [Storage & Configuration](Storage_and_Configuration.md) | 闪存和 SD 文件系统在 `begin()` 中较早初始化，先于任何读取文件的服务 |
| [Hardware Peripheral Drivers](Hardware_Peripheral_Drivers.md) | 供 `board_init()` 使用的底层驱动，用于显示、触摸、编码器和蜂鸣器 |
