---
title: "grblHAL 模块 — 屏幕路由器"
---

# grblHAL 模块 — 屏幕路由器

**grblHAL 屏幕路由器**是 grblHAL 固件变体中创建所有 UI 屏幕的唯一入口。它实现了*工厂（Factory）*模式：调用方传入一个 `ESP3DScreenType` 枚举值，路由器便委托给对应屏幕命名空间的 `create()` 函数。所有控制可选功能屏幕（蓝牙、Wi-Fi、服务器扫描、亮度、OTA 更新）的条件编译保护都集中在这里——其他代码无需知道实际编译进了哪些屏幕类型。

---

## 目录

1. [模块概述](#1-模块概述)
2. [架构位置](#2-架构位置)
3. [组件参考](#3-组件参考)
4. [屏幕类型目录](#4-屏幕类型目录)
5. [分发流程](#5-分发流程)
6. [受功能开关控制的屏幕](#6-由功能开关控制的屏幕)
7. [与 grbl 屏幕路由器的关系](#7-与-grbl-屏幕路由器的关系)
8. [数据流图](#8-数据流图)
9. [依赖关系](#9-依赖项)
10. [设计规则与约束](#10-设计规则与约束)

---

## 1. 模块概述

| 属性 | 值 |
|---|---|
| **源文件** | `main/display/cnc/grblhal/screens/esp3d_screen_type.cpp` |
| **头文件** | `main/display/cnc/grblhal/screens/esp3d_screen_type.h` |
| **公共 API** | `void createScreen(ESP3DScreenType screen_type)` |
| **CNC 目标** | grblHAL |
| **LVGL 线程** | 核心 1 — 只能从 LVGL 任务中调用 |

路由器运行时的全部行为就是对 `ESP3DScreenType` 枚举的一个 `switch` 语句。每个 `case` 调用相应命名空间的 `create()` 函数后返回。路由器本身不持有任何屏幕状态。

---

## 2. 架构位置

路由器位于 **UI 框架**（UIManager、屏幕生命周期）与 **grblHAL 专用屏幕实现**之间的边界上。

```mermaid
flowchart TD
    A[UIManager\nesp3d_ui.h] -->|"createScreen()"| B[grblHAL 屏幕路由器\nesp3d_screen_type.cpp]

    B --> C[通用屏幕\nscreens/]
    B --> D[CNC 共享屏幕\ncnc/screens/]
    B --> E[grblHAL 专用屏幕\ncnc/grblhal/screens/]

    C --> C1[启动画面 / 主界面 / 设置\n语言 / 波特率\n轮询 / 更新 …]
    D --> D1[status / gc_state / jog / macros\nfirmware_status / settings_list\ninformation]
    E --> E1[change_tool\nprobe\nfiles]

    style B fill:#2d6a9f,color:#fff
```

> **另请参阅**
> - [grblhal_module_connection_status.md](grblhal_module_connection_status.md) — 在此处接入的 `connection_status` 屏幕组件
> - [grblhal_module_change_tool.md](grblhal_module_change_tool.md) — `change_tool` 屏幕
> - [grblhal_module_files.md](grblhal_module_files.md) — `files` 屏幕
> - [grblhal_module_probe.md](grblhal_module_probe.md) — `probe` 屏幕
> - [grbl_module_screen_router.md](grbl_module_screen_router.md) — grbl 对应模块（结构相同）

---

## 3. 组件参考

### `ESP3DScreenType` 枚举（`esp3d_screen_type.h`）

一个以 `uint8_t` 为底层类型的枚举类，用于命名系统中所有可能的屏幕。grblHAL 与 grbl 路由器共用同一个枚举；每个路由器只编译其功能标志处于启用状态的 `case` 分支。

```cpp
enum class ESP3DScreenType : uint8_t {
    none = 0,
    splash, main, settings, information, languages,
#if (ESP3D_BT_SERIAL_FEATURE || ESP3D_BT_BLE_FEATURE)
    scan_bt,
#endif
    baudrate, change_tool, probe, macros, files, jog, status, gc_state,
    output_selection, message_box, polling, screen_timeout,
    input, range_editor, settings_list, firmware_status, connection_status,
#if ESP3D_WIFI_FEATURE
    wifi_scan,
#endif
#if ESP3D_IP_CNC_CLIENT_FEATURE
    server_scan,
#endif
#if ESP3D_UPDATE_FEATURE
    update,
#endif
    empty
};
```

### `ComponentType` 枚举（`esp3d_screen_type.h`）

枚举注册在 `UIManager` 中的可复用子组件。整个屏幕系统都会用到它们，但路由器本身**不会**分发它们。

```cpp
enum class ComponentType : uint8_t {
    none = 0,
    generic_screen, circular_menu_screen, virtual_buttons,
    circular_menu, list_menu, list_menu_screen,
    connection_status, firmware_status, message_box, panel
};
```

### `createScreen(ESP3DScreenType screen_type)`（`esp3d_screen_type.cpp`）

本模块唯一的公开函数。

| 方面 | 详情 |
|---|---|
| **签名** | `void createScreen(ESP3DScreenType screen_type)` |
| **线程** | 必须在 LVGL 任务线程（Core 1）上调用 |
| **副作用** | 调用某个屏幕命名空间的 `create()`，由其分配 LVGL 对象 |
| **错误路径** | 未知枚举值 → `esp3d_log_e()` + 回退到 `mainScreen::create()` |
| **日志** | 进入时：`esp3d_log("Creating screen of type: %s", SCREEN_STR(screen_type))` |

**`connection_status` 特例**——这是唯一向 `create()` 传递配置结构体的 `case`：

```cpp
case ESP3DScreenType::connection_status: {
    connectionStatusScreen::ConnectionStatusScreenConfig cfg;
    cfg.return_screen = ESP3DScreenType::settings;
    connectionStatusScreen::create(cfg);
    break;
}
```

该固件变体的返回目标被硬编码为 `settings`。

### `SCREEN_STR(index)` 宏（`esp3d_screen_type.h`）

编译期辅助宏，用于将 `ESP3DScreenType` 值映射为便于阅读的字符串，供日志记录使用。仅在启用 `ESP3D_LOG` 时定义。

---

## 4. 屏幕类型目录

下表列出 grblHAL 路由器分发的每一个 `case`、其调用的命名空间，以及拥有该屏幕实现的源模块。

| `ESP3DScreenType` | 调用的命名空间 | 所属模块 / 文档 |
|---|---|---|
| `splash` | `splashScreen` | [common_screens](grblhal_module.md) |
| `main` | `mainScreen` | [cnc_shared / navigation_screens](grblhal_module.md) |
| `settings` | `settingsScreen` | [cnc_shared / settings](grblhal_module.md) |
| `settings_list` | `settingsListScreen` | [cnc_shared / settings](grblhal_module.md) |
| `information` | `informationScreen` | [cnc_shared / navigation_screens](grblhal_module.md) |
| `languages` | `languagesScreen` | [common_screens](grblhal_module.md) |
| `baudrate` | `baudrateScreen` | [common_screens](grblhal_module.md) |
| `polling` | `pollingScreen` | [common_screens](grblhal_module.md) |
| `status` | `statusScreen` | [cnc_shared / status_screen](grblhal_module.md) |
| `jog` | `jogScreen` | [cnc_shared / jog_screen](grblhal_module.md) |
| `macros` | `macrosScreen` | [cnc_shared / macro_system](grblhal_module.md) |
| `change_tool` | `changeToolScreen` | [grblhal_module_change_tool.md](grblhal_module_change_tool.md) |
| `probe` | `probeScreen` | [grblhal_module_probe.md](grblhal_module_probe.md) |
| `files` | `filesScreen` | [grblhal_module_files.md](grblhal_module_files.md) |
| `connection_status` | `connectionStatusScreen` | [grblhal_module_connection_status.md](grblhal_module_connection_status.md) |
| `output_selection` *（可选）* | `outputSelectionScreen` | [common_screens](grblhal_module.md) |
| `scan_bt` *（可选）* | `scanBTScreen` | [common_screens](grblhal_module.md) |
| `wifi_scan` *（可选）* | `wifiScanScreen` | [common_screens](grblhal_module.md) |
| `server_scan` *（可选）* | `serverScanScreen` | [common_screens](grblhal_module.md) |
| `screen_timeout` *（可选）* | `screenTimeoutScreen` | [common_screens](grblhal_module.md) |
| `update` *（可选）* | `updateScreen` | [common_screens](grblhal_module.md) |

> **未在此处路由：** `none`、`message_box`、`input`、`firmware_status`、`empty`
> 这些屏幕类型由其所属屏幕（模态覆盖层、内联组件）直接管理，从不通过 `createScreen()` 请求。

---

## 5. 分发流程

```mermaid
flowchart TD
    CALLER["Caller\n(UIManager / screen transition)"]
    ENTRY["createScreen(screen_type)"]
    LOG["esp3d_log(SCREEN_STR)"]
    SWITCH{switch\nscreen_type}

    CALLER -->|ESP3DScreenType| ENTRY
    ENTRY --> LOG --> SWITCH

    SWITCH -->|main| S_MAIN["mainScreen::create()"]
    SWITCH -->|settings| S_SET["settingsScreen::create()"]
    SWITCH -->|settings_list| S_SETL["settingsListScreen::create()"]
    SWITCH -->|information| S_INFO["informationScreen::create()"]
    SWITCH -->|languages| S_LANG["languagesScreen::create()"]
    SWITCH -->|波特率| S_BAUD["baudrateScreen::create()"]
    SWITCH -->|轮询| S_POLL["pollingScreen::create()"]
    SWITCH -->|状态| S_STAT["statusScreen::create()"]
    SWITCH -->|点动| S_JOG["jogScreen::create()"]
    SWITCH -->|宏| S_MAC["macrosScreen::create()"]
    SWITCH -->|change_tool| S_CT["changeToolScreen::create()"]
    SWITCH -->|探测| S_PRB["probeScreen::create()"]
    SWITCH -->|文件| S_FIL["filesScreen::create()"]
    SWITCH -->|启动画面| S_SPL["splashScreen::create()"]
    SWITCH -->|连接状态| S_CONN["connectionStatusScreen::create(cfg)\ncfg.return_screen = settings"]
    SWITCH -->|"可选屏幕\n(BT/WiFi/IP/OTA/亮度)"| S_OPT["optional screen::create()"]
    SWITCH -->|默认| S_DEF["esp3d_log_e + mainScreen::create()"]

    style S_CONN fill:#4a8,color:#fff
    style S_DEF fill:#a44,color:#fff
    style S_OPT fill:#886,color:#fff
```

---

## 6. 由功能开关控制的屏幕

部分屏幕会根据构建时的功能开关进行条件编译。路由器使用相同的开关来决定包含或排除对应的 `case` 分支。

```mermaid
flowchart LR
    subgraph "始终编译"
        A1[主界面 / 设置 / 状态]
        A2[点动 / 探测 / 文件]
        A3[宏 / 换刀]
        A4[启动画面 / 信息 / 语言]
        A5[波特率 / 轮询 / 设置列表]
        A6[连接状态]
    end

    subgraph "ESP3D_BT_SERIAL_FEATURE\nor ESP3D_BT_BLE_FEATURE"
        B1[扫描蓝牙]
    end

    subgraph "BT 或 WiFi 或 UART_EXT"
        B2[输出选择]
    end

    subgraph "ESP3D_WIFI_FEATURE"
        C1[WiFi 扫描]
    end

    subgraph "ESP3D_IP_CNC_CLIENT_FEATURE"
        D1[服务器扫描]
    end

    subgraph "ESP3D_BRIGHTNESS_CONTROL_FEATURE"
        E1[屏幕超时]
    end

    subgraph "ESP3D_UPDATE_FEATURE"
        F1[更新]
    end
```

当以下开关中**任意一个**被设置时，就会包含 `output_selection` 屏幕：
- `ESP3D_BT_SERIAL_FEATURE`
- `ESP3D_BT_BLE_FEATURE`
- `ESP3D_WIFI_FEATURE`
- `ESP3D_UART_EXT_FEATURE`

> **内存说明：** 在启用蓝牙的 ESP32 上，可用堆内存可能降至约 10 KB。通过功能开关禁用未使用的服务，可以同时减小二进制体积和运行时的堆内存占用。参见 [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)。

---

## 7. 与 grbl 屏幕路由器的关系

grblHAL 与 grbl 路由器在结构上完全相同。它们共享：
- 相同的 `ESP3DScreenType` 枚举和 `ComponentType` 枚举（定义在 `esp3d_screen_type.h` 中）
- 相同的已分发屏幕类型列表
- 相同的功能编译守卫

它们仅在各自前向声明并调用的**屏幕实现命名空间**上有所不同：

| 屏幕 | grbl 路由器调用 | grblHAL 路由器调用 |
|---|---|---|
| `change_tool` | `grbl/screens/change_tool_screen.cpp` | `grblhal/screens/change_tool_screen.cpp` |
| `probe` | `grbl/screens/probe_screen.cpp` | `grblhal/screens/probe_screen.cpp` |
| `files` | `grbl/screens/files_screen.cpp` | `grblhal/screens/files_screen.cpp` |

对于两个路由器而言，所有其他屏幕（通用屏幕 + CNC 共享屏幕）都解析到相同的物理 `.cpp` 编译单元。

grbl 版本请参见 [grbl_module_screen_router.md](grbl_module_screen_router.md)。

---

## 8. 数据流图

此图展示了屏幕切换请求的生命周期，从 UI 事件触发到 LVGL 对象创建的全过程。

```mermaid
sequenceDiagram
    participant Screen as 当前屏幕<br/>（例如 mainScreen）
    participant UIManager
    participant Router as createScreen()<br/>grblHAL 路由
    participant Target as 目标屏幕<br/>namespace::create()
    participant LVGL as LVGL<br/>（Core 1）

    Screen->>UIManager: 请求切换（ESP3DScreenType）
    UIManager->>UIManager: 安排基于定时器的切换
    note over UIManager: 安全的定时器模式 —— 切勿<br/>在事件回调中销毁对象
    UIManager->>Router: createScreen(screen_type)
    Router->>Router: 记录日志 + switch(screen_type)
    Router->>Target: create()
    Target->>LVGL: lv_obj_create() + 布局
    Target->>UIManager: registerScreen(type, lv_obj)
    LVGL-->>Target: 对象句柄
    Target-->>Router: （返回）
    Router-->>UIManager: （返回）
```

> **LVGL 线程约束：**`createScreen()` **必须**从 LVGL 任务（Core 1）中调用。屏幕对象绝不能在中断服务程序（ISR）、Core 0 上的 FreeRTOS 任务中或 LVGL 事件回调内部创建或销毁。请使用 `lv_timer_create()` 实现延迟切换。
> 关于切换定时器的模式，请参阅 [`docs/architecture/screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md)。

---

## 9. 依赖项

### 直接包含的头文件

| 头文件 | 用途 |
|---|---|
| `esp3d_screen_type.h` | `ESP3DScreenType` 枚举、`SCREEN_STR` 宏、`createScreen` 声明 |
| `esp3d_log.h` | `esp3d_log()` / `esp3d_log_e()` 日志宏 |
| `screens/connection_status_screen.h` | `ConnectionStatusScreenConfig` 结构体（除模块自身的头文件外，唯一直接包含的头文件） |

### 前置声明的命名空间

该路由器使用 C++ 命名空间前置声明——不额外包含任何头文件——以将耦合降到最低。每个命名空间在链接阶段解析到对应屏幕的 `.cpp` 编译单元。

```mermaid
graph LR
    R[grblHAL 屏幕路由] -- "前向声明" --> NS1[mainScreen]
    R -- "前向声明" --> NS2[settingsScreen\nsettingsListScreen]
    R -- "前向声明" --> NS3[statusScreen]
    R -- "前向声明" --> NS4[jogScreen]
    R -- "前向声明" --> NS5["changeToolScreen\n★ grblHAL 特有"]
    R -- "前向声明" --> NS6["probeScreen\n★ grblHAL 特有"]
    R -- "前向声明" --> NS7["filesScreen\n★ grblHAL 专用"]
    R -- "前向声明" --> NS8[macrosScreen]
    R -- "前向声明" --> NS9["languagesScreen / baudrateScreen\npollingScreen / splashScreen\ninformationScreen / …"]

    style NS5 fill:#2d6a9f,color:#fff
    style NS6 fill:#2d6a9f,color:#fff
    style NS7 fill:#2d6a9f,color:#fff
```

### 运行时依赖（通过 UIManager）

路由器本身不直接与 `UIManager` 交互。它调用的 `create()` 函数内部会调用 `UIManager::registerScreen()`。有关 `UIManager` 的文档，请参见 [ui_core 模块](grblhal_module.md)。

---

## 10. 设计规则与约束

### 向 grblHAL 路由器添加新屏幕

1. **在 `esp3d_screen_type.h` 的 `ESP3DScreenType` 中定义枚举值**。在调试数组 `screen_type_names[]` 中同步该更改（同一文件，位于 `#if ESP3D_LOG` 内）。
2. **在 `esp3d_screen_type.cpp` 中添加前置声明**：
   ```cpp
   namespace myNewScreen {
       void create();
   }
   ```
3. **在 `createScreen()` 中添加一个 `case`**：
   ```cpp
   case ESP3DScreenType::my_new_screen:
       myNewScreen::create();
       break;
   ```
4. **用功能开关包裹**（如果该屏幕是可选的）：
   ```cpp
   #if YOUR_FEATURE_FLAG
   case ESP3DScreenType::my_new_screen:
       myNewScreen::create();
       break;
   #endif
   ```
5. **实现 `myNewScreen::create()`**，遵循 [`docs/architecture/screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) 中记录的过渡定时器与 LVGL 生命周期模式。

### 不变式

| 规则 | 理由 |
|---|---|
| `createScreen()` 只做调用并返回 | 路由器不保存任何状态；所有屏幕状态都保存在该屏幕自己的编译单元中 |
| 每个 `case` 都必须有 `break` | 贯穿（fall-through）会依次调用两个 `create()` 函数，从而产生重复的 LVGL 对象 |
| 未知类型回退到 `main` 并记录错误日志 | 防止在遇到意外的枚举值时出现空白显示 |
| `connection_status` 总是返回到 `settings` | 这是 grblHAL 变体在路由器层面强制执行的策略；grbl 路由器也有同样的硬编码 |
| 所有 `create()` 调用都在 Core 1 上执行 | LVGL 是单线程的；在 Core 0 上访问会导致数据竞争和断言失败 |
| 所有条件判断都使用花括号 `{}` | 日志宏（`esp3d_log`）在生产版本中会展开为空；裸写的 `if (cond) esp3d_log(...)` 会变成 `if (cond) ;` —— 控制流被破坏 |

### LVGL 约束摘要

- 绝不要从 LVGL 事件回调中直接调用 `createScreen()`。
- 始终使用 `lv_timer_create()` + `lv_timer_set_repeat_count(t, 1)` 来安排导航。
- 在事件上下文中删除屏幕时使用 `lv_obj_del_async()`（而不是 `lv_obj_del()`）。
- 在调用 `lv_obj_*` 之前先做变更检测，以避免不必要的重绘。

> 完整的过渡规则：[`docs/architecture/screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md)
> 屏幕架构概述：[`docs/architecture/screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)
> 日志指南：[`docs/guides/esp3d_log_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md)
