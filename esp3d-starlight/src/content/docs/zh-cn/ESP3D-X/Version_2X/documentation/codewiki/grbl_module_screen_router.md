---
title: "grbl_module_screen_router"
---

# grbl_module_screen_router

## 概述

`grbl_module_screen_router` 是 **grbl CNC 固件目标**的集中式屏幕分发层。它只对外提供一个公共函数 —— `createScreen(ESP3DScreenType)` —— 用于把屏幕类型标记转换为具体的 LVGL 屏幕创建调用。grbl 目标中的每一次屏幕切换都会经过这一个入口，从而为系统的其余部分提供稳定、与固件无关的导航 API。

该模块位于：

```
main/display/cnc/grbl/screens/esp3d_screen_type.cpp   (implementation)
main/display/cnc/grbl/screens/esp3d_screen_type.h     (enum + forward declaration)
```

在 `main/display/cnc/grblhal/screens/` 下存在一个结构完全对应的模块（`grblhal_module_screen_router`）。两者共用同一套枚举定义和同一套路由逻辑，区别仅在于各自包含的固件专属屏幕实现不同。

---

## 架构

### 在 UI 层级中的位置

```mermaid
graph TD
    UIManager["UIManager\n(esp3d_ui.h)"]
    Router["createScreen()\ngrbl_module_screen_router"]
    Common["Common Screens\n(common_screens)"]
    CNCShared["CNC Shared Screens\n(cnc_shared)"]
    GrblSpecific["grbl-specific Screens\n(grbl_module_files / change_tool / probe)"]
    ConnStatus["ConnectionStatusComponent\n(grbl_module_connection_status)"]

    UIManager -->|"调用 createScreen(type)"| Router
    Router -->|"委托给 namespace::create()"| Common
    Router -->|"委托给 namespace::create()"| CNCShared
    Router -->|"委托给 namespace::create()"| GrblSpecific
    Router -->|"使用 cfg 实例化"| ConnStatus
```

`UIManager`（见 [ui_core.md](ui_core.md)）管理活动屏幕注册表，并负责 LVGL 对象的生命周期。当需要切换界面时，它会用一个带类型的 token 调用 `createScreen()`；路由器会把该 token 解析为正确的 `namespace::create()` 函数，调用方无需知道涉及哪些实现文件。

---

## 核心类型

### `ESP3DScreenType` 枚举

定义在 `esp3d_screen_type.h` 中。每个可导航的目标界面都有一个枚举项；其中若干项根据硬件/功能标志条件编译：

| 枚举项 | 条件 | 说明 |
|---|---|---|
| `none` | 始终 | 哨兵值 / 无屏幕 |
| `splash` | 始终 | 启动画面 |
| `main` | 始终 | 主 CNC 导航中心 |
| `settings` | 始终 | 设置圆形菜单 |
| `settings_list` | 始终 | 平铺设置列表 |
| `information` | 始终 | 固件 / 设备信息 |
| `languages` | 始终 | 语言选择 |
| `baudrate` | 始终 | 波特率选择器 |
| `polling` | 始终 | 轮询间隔选择器 |
| `status` | 始终 | 实时 CNC 状态（进给、主轴、倍率覆盖） |
| `gc_state` (a14) | 始终 | 状态屏幕的 GC 状态子屏幕：解析器状态、WCS G54–G59、工作单位 G20/G21（`gcStateScreen::create()`） |
| `range_editor` (a14) | 始终 | 通用有界值编辑器；在枚举中，但由调用方直接打开（`rangeEditorScreen::create(data)`），不经过路由器 |
| `jog` | 始终 | 点动 / 轴移动 |
| `files` | 始终 | 文件管理器（grbl 原生扫描） |
| `macros` | 始终 | 宏管理器 |
| `change_tool` | 始终 | 换刀流程 |
| `probe` | 始终 | 探测流程 |
| `firmware_status` | 始终 | 固件消息日志 / 状态 |
| `connection_status` | 始终 | 传输层 + 服务器连接状态 |
| `message_box` | 始终 | 模态消息 / 确认对话框 |
| `input` | 始终 | 通用文本 / 数字 / PIN 输入 |
| `output_selection` | BT 或 WiFi 或 UART 扩展 | 传输输出选择器 |
| `screen_timeout` | `ESP3D_BRIGHTNESS_CONTROL_FEATURE` | 显示超时选择器 |
| `scan_bt` | `ESP3D_BT_SERIAL_FEATURE` 或 `ESP3D_BT_BLE_FEATURE` | 蓝牙设备扫描 |
| `wifi_scan` | `ESP3D_WIFI_FEATURE` | WiFi AP 扫描 |
| `server_scan` | `ESP3D_IP_CNC_CLIENT_FEATURE` | CNC-over-IP 服务器扫描 |
| `update` | `ESP3D_UPDATE_FEATURE` | OTA / SD 更新 |
| `empty` | 始终 | 哨兵值（枚举结束） |

> **注意：** `message_box`、`input` 和 `firmware_status` 出现在枚举中，但不通过 `createScreen()` 分发。它们是模态覆盖层，由需要它们的屏幕直接启动（例如通过 `messageBoxScreen::show_confirmation()` 或 `inputScreen::show_numeric_input()`）。

### `ComponentType` 枚举

同样定义在 `esp3d_screen_type.h` 中。`UIManager` 将其用作组件注册表键的一部分（`screenType_componentType`）：

| 枚举项 | LVGL 组件 |
|---|---|
| `generic_screen` | `GenericScreen` 基类 |
| `circular_menu_screen` | `CircularMenuScreen` |
| `virtual_buttons` | `VirtualButtonsComponent` |
| `circular_menu` | `CircularMenuComponent` |
| `list_menu` | `ListMenuComponent` |
| `list_menu_screen` | `ListMenuScreen` |
| `connection_status` | `ConnectionStatusComponent` |
| `firmware_status` | `FirmwareStatusComponent` |
| `message_box` | 消息框部件 |
| `panel` | `PanelComponent` |

### 调试字符串表

启用 `ESP3D_LOG` 时，该头文件还会定义两个字符串数组和两个辅助宏：

```cpp
#define SCREEN_STR(index)    screen_type_names[static_cast<uint8_t>(index)]
#define COMPONENT_STR(index) component_type_names[static_cast<uint8_t>(index)]
```

这些由 `createScreen()` 使用，在每次切换时输出一条人类可读的日志行：

```
esp3d_log("Creating screen of type: %s", SCREEN_STR(screen_type));
```

---

## 公共 API

### `createScreen(ESP3DScreenType screen_type)`

```cpp
// main/display/cnc/grbl/screens/esp3d_screen_type.h
void createScreen(ESP3DScreenType screen_type);
```

**线程 / LVGL 安全性：** 必须仅从 LVGL 任务（Core 1）调用。所有屏幕切换都使用定时器回调（`lv_timer_*`），把销毁和创建操作推迟到事件处理器之外执行；`createScreen` 本身是该延迟序列的最后一步。

**错误处理：** 未知的 `screen_type` 值会使用 `esp3d_log_e` 记录一条错误，并回退到 `mainScreen::create()`，避免出现空白显示。

---

## 屏幕到命名空间的路由

```mermaid
flowchart TD
    IN["createScreen(ESP3DScreenType)"]

    IN --> SPLASH["splash\n→ splashScreen::create()"]
    IN --> MAIN["main\n→ mainScreen::create()"]
    IN --> STATUS["status\n→ statusScreen::create()"]
    IN --> GCSTATE["gc_state\n→ gcStateScreen::create()"]
    IN --> JOG["jog\n→ jogScreen::create()"]
    IN --> FILES["files\n→ filesScreen::create()"]
    IN --> MACROS["macros\n→ macrosScreen::create()"]
    IN --> PROBE["probe\n→ probeScreen::create()"]
    IN --> CHANGE["change_tool\n→ changeToolScreen::create()"]
    IN --> SETTINGS["settings\n→ settingsScreen::create()"]
    IN --> SLIST["settings_list\n→ settingsListScreen::create()"]
    IN --> INFO["information\n→ informationScreen::create()"]
    IN --> LANG["语言\n→ languagesScreen::create()"]
    IN --> BAUD["波特率\n→ baudrateScreen::create()"]
    IN --> POLL["轮询\n→ pollingScreen::create()"]
    IN --> CONN["连接状态\n→ connectionStatusScreen::create(cfg)\ncfg.return_screen = settings"]

    IN -->|"#if BT_SERIAL or BT_BLE"| BTSC["扫描蓝牙\n→ scanBTScreen::create()"]
    IN -->|"#if WIFI_FEATURE"| WIFI["WiFi 扫描\n→ wifiScanScreen::create()"]
    IN -->|"#if IP_CNC_CLIENT"| SRVSCAN["服务器扫描\n→ serverScanScreen::create()"]
    IN -->|"#if BT or WIFI or UART_EXT"| OUT["输出选择\n→ outputSelectionScreen::create()"]
    IN -->|"#if BRIGHTNESS_CONTROL"| TOUT["screen_timeout\n→ screenTimeoutScreen::create()"]
    IN -->|"#if UPDATE_FEATURE"| UPD["update\n→ updateScreen::create()"]

    IN -->|"默认 / 未知"| FALLBACK["⚠ esp3d_log_e + mainScreen::create()"]
```

---

## 组件依赖

```mermaid
graph LR
    Router["esp3d_screen_type.cpp\ngrbl_module_screen_router"]

    subgraph "CNC 共用屏幕"
        S1["mainScreen"]
        S2["statusScreen"]
        S3["jogScreen"]
        S4["settingsScreen\nsettingsListScreen"]
        S5["firmwareStatusScreen"]
        S6["macrosScreen"]
        S7["informationScreen"]
    end

    subgraph "grbl 专用屏幕"
        G1["filesScreen\ngrbl_module_files"]
        G2["changeToolScreen\ngrbl_module_change_tool"]
        G3["probeScreen\ngrbl_module_probe"]
    end

    subgraph 常用屏幕
        C1["启动屏幕"]
        C2["语言屏幕"]
        C3["波特率屏幕"]
        C4["轮询屏幕"]
        C5["连接状态屏幕"]
        C6["WiFi扫描屏幕"]
        C7["蓝牙扫描屏幕"]
        C8["服务器扫描屏幕"]
        C9["输出选择屏幕"]
        C10["屏幕超时屏幕"]
        C11["updateScreen"]
    end

    subgraph "Infrastructure"
        I1["esp3d_log"]
        I2["UIManager"]
        I3["GenericScreen"]
    end

    Router --> S1 & S2 & S3 & S4 & S5 & S6 & S7
    Router --> G1 & G2 & G3
    Router --> C1 & C2 & C3 & C4 & C5 & C6 & C7 & C8 & C9 & C10 & C11
    Router --> I1
    G1 & G2 & G3 & C5 --> I2
    S1 & S2 & S3 & S4 --> I3
```

---

## 编译期功能门控

当某种屏幕类型所依赖的功能被禁用时，该屏幕类型会被完全排除在二进制文件之外。同样的 `#if` 保护条件同时出现在枚举中（位于头文件）和 `switch` 中（位于实现文件），确保编译器永远不会遇到无法解析的枚举量或缺失的 `namespace::create` 符号。

```mermaid
graph LR
    BT["ESP3D_BT_SERIAL_FEATURE\nor ESP3D_BT_BLE_FEATURE"]
    WIFI["ESP3D_WIFI_FEATURE"]
    IP["ESP3D_IP_CNC_CLIENT_FEATURE"]
    BRT["ESP3D_BRIGHTNESS_CONTROL_FEATURE"]
    UPD["ESP3D_UPDATE_FEATURE"]
    UART["ESP3D_UART_EXT_FEATURE"]

    BT -->|"启用"| SBT["scan_bt"]
    WIFI -->|"启用"| SWIFI["wifi_scan"]
    IP -->|"启用"| SIP["server_scan"]
    BRT -->|"启用"| SBRT["screen_timeout"]
    UPD -->|"启用"| SUPD["更新"]
    BT & WIFI & UART -->|"任意一个启用"| SOUT["output_selection"]
```

功能标志在 `CMakeLists.txt` 中以 `OPTION()` 声明，并由 `cmake/features.cmake` 转换为预处理器宏定义。互斥约束（例如 Bluetooth 和 WiFi 不能同时启用）由 `cmake/sanity_check.cmake` 校验。完整的兼容性矩阵请参阅 [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md)。

---

## 屏幕切换流程

所有导航都遵循 LVGL 单线程模型（Core 1）所要求的基于定时器的延迟模式。`createScreen` 始终是*目标*步骤——它从不直接销毁上一个屏幕。

```mermaid
sequenceDiagram
    participant User as 用户 / 系统事件
    participant CB as 事件回调<br/>（LVGL 任务，核心 1）
    participant TTmr as transition_timer_cb<br/>（lv_timer，下一次 tick）
    participant CTmr as cleanup_timer_cb<br/>（lv_timer，稍后的 tick）
    participant Router as createScreen()
    participant NS as namespace::create()
    participant UI as UIManager

    User->>CB: 触摸 / 编码器 / 数值更新
    CB->>TTmr: lv_timer_create(transition_timer_cb)
    Note over CB: 立即返回 - 不修改任何 LVGL 对象
    TTmr->>Router: createScreen(next_type)
    Router->>NS: namespace::create()
    NS->>UI: registerScreen(type, lv_obj)
    NS->>UI: registerComponent(type, comp_type, ptr)
    UI-->>NS: ok
    NS-->>Router: （新界面已生效）
    Router-->>TTmr: （返回）
    TTmr->>CTmr: 安排 cleanup_timer_cb
    CTmr->>UI: unregisterScreen / unregisterComponent
    UI-->>CTmr: 之前的屏幕对象已被销毁
```

> **LVGL 约束（关键）：** 绝不能在处理切换的事件回调内部创建或销毁 LVGL 对象。双定时器模式（先切换，后清理）确保这两个操作发生在不同的 LVGL tick 上，安全地处于事件栈之外。违反这一点会导致 use-after-free 崩溃。权威参考请参阅 [`docs/architecture/screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md)。

---

## `connection_status` 特殊情况

`connection_status` 分支是唯一一个向 `create()` 传递配置结构体的分支。路由器硬编码了 `cfg.return_screen = ESP3DScreenType::settings`，这意味着连接状态屏幕上的返回按钮始终返回到设置屏幕。需要不同返回目标的调用方必须直接调用 `connectionStatusScreen::create(cfg)`，而不是通过路由器。

```cpp
case ESP3DScreenType::connection_status:
{
    connectionStatusScreen::ConnectionStatusScreenConfig cfg;
    cfg.return_screen = ESP3DScreenType::settings;
    connectionStatusScreen::create(cfg);
    break;
}
```

`ConnectionStatusScreenConfig` 结构体（定义于 `main/display/screens/connection_status_screen.h`）包含 `return_screen` 字段（默认 `ESP3DScreenType::main`），以及自 a14 起新增的 `open_server_scan_when_connected`（默认 `false`，由 WiFi 扫描屏幕设置，参见 [connection_status_screen.md](connection_status_screen.md)）。

---

## grbl 与 grblHAL 路由器对比

两个固件目标都拥有结构完全相同的路由器文件。唯一有意义的差别在于被链接的 `filesScreen` 实现：

| 方面 | grbl | grblHAL |
|---|---|---|
| 文件路径 | `main/display/cnc/grbl/screens/esp3d_screen_type.cpp` | `main/display/cnc/grblhal/screens/esp3d_screen_type.cpp` |
| 枚举 / 头文件 | `main/display/cnc/grbl/screens/esp3d_screen_type.h` | `main/display/cnc/grblhal/screens/esp3d_screen_type.h` |
| `filesScreen` | 通过 `file_scan_task` + `scan_check_timer_cb` 进行原生 SD 扫描 | 通过 `onFileEntryUpdate` + `watchdog_timer_cb` 进行推送式更新 |
| 所有其他屏幕 | 路由与实现完全相同 | 路由与实现完全相同 |

两个 `switch` 主体完全相同。目标选择在构建时通过 `CMakeLists.txt` 完成；每次构建只编译一个固件目标。

---

## 相关文档

| 主题 | 参考 |
|---|---|
| 屏幕架构概述 | [`docs/architecture/screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) |
| 安全的屏幕切换模式 | [`docs/architecture/screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) |
| grbl 文件屏幕 | [grbl_module_files.md](grbl_module_files.md) |
| grbl 探针屏幕 | [grbl_module_probe.md](grbl_module_probe.md) |
| grbl 换刀屏幕 | [grbl_module_change_tool.md](grbl_module_change_tool.md) |
| grbl 连接状态组件 | [grbl_module_connection_status.md](grbl_module_connection_status.md) |
| CNC 共享屏幕（状态、点动、宏……） | [cnc_shared.md](cnc_shared.md) |
| 通用屏幕（启动画面、扫描、设置选择器） | [common_screens.md](common_screens.md) |
| UIManager、主题与样式系统 | [ui_core.md](ui_core.md) |
| 功能开关兼容性矩阵 | [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) |
| 逐屏幕的 UX 流程 | [`docs/ux_flows/`](ux_flows/) |
