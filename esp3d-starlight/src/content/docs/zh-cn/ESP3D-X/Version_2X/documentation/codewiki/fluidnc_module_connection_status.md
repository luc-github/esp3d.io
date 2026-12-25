---
title: "FluidNC 模块 — 连接状态组件"
---

# FluidNC 模块 — 连接状态组件

## 简介

`fluidnc_module_connection_status` 模块定义了一个紧凑的、**可点击的 LVGL 界面控件**，用于持续反映手持控制器与 FluidNC CNC 控制器之间的实时连接状态。它会在任意宿主屏幕的角落渲染一个图标（或动画加载指示器），并在用户点击它时导航到 [`connection_status_screen`](connection_status_screen.md)。

**源文件：** `main/display/cnc/fluidnc/components/connection_status.h`

> **同级组件：** 其他受支持的 CNC 固件也有结构完全相同的变体：
> - Grbl — `main/display/cnc/grbl/components/connection_status.h`
> - GrblHAL — `main/display/cnc/grblhal/components/connection_status.h`
>
> 这三者共用相同的公共 API 和行为；只有固件特定的状态解析在各自 `.cpp` 实现中有所不同。

---

## 架构概述

```mermaid
graph TD
    subgraph FluidNC_Module["fluidnc_module（FluidNC 专用界面）"]
        CSC["ConnectionStatusComponent\n（connection_status.h）"]
        CTC["change_tool_screen.cpp"]
        FS["files_screen.cpp"]
        PS["probe_screen.cpp"]
    end

    subgraph CommonScreens["通用界面"]
        CSS["connection_status_screen\n（connection_status_screen.h/.cpp）"]
    end

    subgraph CorePlatform["核心平台"]
        V["ESP3DValues\n（esp3d_values.h）"]
        ST["ESP3DScreenType\n（esp3d_screen_type.h）"]
    end

    subgraph LVGL["LVGL（Core 1 - UI 线程）"]
        LObj["lv_obj_t 对象\n（img、spinner、click_container、\npress_circle）"]
        LTimer["lv_timer_t\n（界面切换定时器）"]
    end

    CSC -->|"订阅传输层与服务器状态"| V
    V -->|"回调：static_on_status_update"| CSC
    CSC -->|点击时生成| LTimer
    LTimer -->|open_status_screen_cb| CSS
    CSC -->|创建／管理| LObj
    CSS -.->|return_screen| ST
    CTC & FS & PS -->|嵌入| CSC
```

该组件是一个**嵌入式子控件** —— 宿主屏幕（change_tool、files、probe）会直接实例化它，并把它们自己的 `lv_obj_t*` 作为父对象传入。它不是一个完整的屏幕；它叠加显示在当前获得焦点的屏幕之上。

---

## 组件类型

### `ConnectionStatusConfig`

一个纯数据配置结构体，在构造时传给该组件（也可在运行时通过 `updateConfig()` 更新）。

```cpp
struct ConnectionStatusConfig {
    lv_align_t align = LV_ALIGN_TOP_RIGHT;          // LVGL alignment anchor
    int32_t    x_offset = 0;                         // Pixel offset from anchor (X)
    int32_t    y_offset = 0;                         // Pixel offset from anchor (Y)
    ESP3DScreenType return_screen = ESP3DScreenType::main; // Where to go after connection_status_screen closes
    void (*prepare_parent_screen_destruction)(void) = nullptr; // Optional teardown hook
};
```

| 字段 | 用途 |
|---|---|
| `align` | LVGL 对齐常量 —— 默认为右上角 |
| `x_offset` / `y_offset` | 相对于锚点微调像素位置 |
| `return_screen` | 用户关闭连接状态屏幕时要恢复的屏幕 |
| `prepare_parent_screen_destruction` | 在导航切换过程中宿主屏幕被销毁之前调用的回调 |

---

### `ConnectionStatusComponent`

控件类。它持有该指示器的 LVGL 对象树，并管理订阅与定时器的完整生命周期。

#### 公共 API

| 方法 | 说明 |
|---|---|
| `ConnectionStatusComponent(parent, host_screen, config, angle)` | 构造函数 —— 创建 LVGL 对象、订阅数值回调、设置初始视觉状态 |
| `~ConnectionStatusComponent()` | 析构函数 —— 取消订阅回调（若尚未取消），删除 LVGL 对象 |
| `updateOrientation(angle)` | 屏幕旋转时重新定位指示器（0°、90°、180°、270°） |
| `updatePosition(align, x, y)` | 将指示器移动到新锚点，而无需重建它 |
| `updateConfig(config)` | 在运行时替换整个配置 |
| `prepareForDestruction()` | 取消对 `ESP3DValues` 的订阅并置一个标志位；可在 LVGL 事件回调中安全调用 |
| `isValid()` | 若构造成功且组件可正常工作则返回 `true` |
| `get_x_position(get_orientation)` | 静态辅助方法 —— 返回当前方向或默认方向对应的正确 X 偏移 |
| `get_y_position(get_orientation)` | 静态辅助方法 —— Y 偏移 |
| `get_alignment(get_orientation)` | 静态辅助方法 —— 当前方向对应的 `lv_align_t` |
| `getHostScreen()` | 静态 —— 返回当前拥有该组件的屏幕类型 |

---

## LVGL 对象层级

```mermaid
graph TD
    parent["parent lv_obj_t\n（宿主屏幕根节点）"]
    cc["click_container_\n（lv_obj_t - 透明，尺寸按触摸目标设定）"]
    img["img_\n（lv_img - 状态图标）"]
    spinner["spinner_\n（lv_spinner - 在 'T' 状态期间显示）"]
    pc["press_circle_\n（lv_obj - 按下视觉反馈）"]

    parent --> cc
    cc --> img
    cc --> spinner
    cc --> pc
```

- **`click_container_`** —— 一个不可见的、触摸尺寸大小的容器，注册了 `LV_EVENT_CLICKED` 回调。将其尺寸设置得比图标更大，可确保在小屏幕上也有舒适的触摸目标。
- **`img_`** —— 从 `ui_resources` 分区渲染状态图标图像。
- **`spinner_`** —— 一个 LVGL 动画加载指示器，仅在状态为 **connecting**（`T`）时显示。
- **`press_circle_`** —— 一个半透明的圆形，在用户点击时短暂闪烁，提供触感反馈。

---

## 连接状态模型

该组件跟踪**两个独立的状态字符** —— 一个对应传输层，一个对应 CNC 服务器 —— 并将它们合并为单一的显示状态。

```mermaid
stateDiagram-v2
    [*] --> Unknown : 初始（两者均为 '?'）

    Unknown --> RadioOff       : transport = '.'
    Unknown --> Connecting     : transport = 'T' 或 server = 'T'
    Unknown --> AuthFailed     : server = 'A'
    Unknown --> Connected      : server = 'C'

    RadioOff --> Connecting    : transport 变为 'T'
    Connecting --> Connected   : server = 'C'
    Connecting --> AuthFailed  : server = 'A'
    Connecting --> Unknown     : transport 或 server 重置为 '?'
    Connected --> Unknown      : server != 'C'
    Connected --> Connecting   : server = 'T'
    AuthFailed --> Connecting  : 正在重试

    Connected : C - 完全控制\nIcon: connected\nSpinner: hidden
    Connecting : T - 正在连接\nIcon: hidden\nSpinner: visible
    AuthFailed : A - 认证失败\nIcon: warning\nSpinner: hidden
    RadioOff : dot - 无线电关闭\nIcon: radio-off\nSpinner: hidden
    Unknown : ? - 未连接\nIcon: disconnected\nSpinner: hidden
```

### 状态字符参考

| 字符 | 含义 | 视觉显示 |
|------|----------|--------|
| `?` | 未连接 / 无信号 | 未连接图标 |
| `.` | 无线电关闭（WiFi/BT 已禁用） | 无线电关闭图标 |
| `T` | 传输层或服务器正在连接 | 动画加载指示器 |
| `A` | 认证失败 | 警告图标 |
| `C` | 已连接 — 完整 CNC 控制 | 已连接图标 |

私有方法 `compute_display_state()` 将 `_transport_status_` 与 `_server_status_` 的组合映射为单个 `uint8_t` 状态码，随后 `update_connection_status()` 用该状态码选择正确的 LVGL 视觉显示。

---

## 数据流 — 状态更新

```mermaid
sequenceDiagram
    participant Transport as 通信传输层<br/>（串口 / BLE / socket / USB）
    participant Values as ESP3DValues
    participant Static as static_on_status_update()
    participant Instance as on_status_update() [实例]
    participant LVGL as LVGL UI 线程（Core 1）

    Transport->>Values: set_value(transport_status_index, "T")
    Values->>Static: 调用已订阅的回调
    Static->>Instance: 委托给当前实例
    Instance->>Instance: 更新 _transport_status_\n或 _server_status_
    Instance->>Instance: compute_display_state()
    Instance->>LVGL: update_connection_status(state)\n显示/隐藏 img_、spinner_、press_circle_
```

**为什么使用静态回调？** `ESP3DValues::subscribe()` 接受的是普通函数指针（`callbackFunctionPtr_t`）。C++ 的非静态成员函数指针与普通函数指针不兼容。静态包装器 `static_on_status_update` 通过 `host_screen_static_` 持有当前实例的引用，在保持实例状态私有的同时，在两者之间架起桥梁。

---

## 点击 → 屏幕切换流程

```mermaid
sequenceDiagram
    actor User
    participant CC as click_container_ (LVGL)
    participant on_click as on_click_event() [static]
    participant Timer as lv_timer（一次性）
    participant OpenCB as open_status_screen_cb() [static]
    participant CSS as connection_status_screen::create()

    User->>CC: 点击
    CC->>on_click: LV_EVENT_CLICKED
    on_click->>on_click: 将配置存入 pending_config_\n调用 prepare_parent_screen_destruction（如已设置）
    on_click->>Timer: lv_timer_create(open_status_screen_cb, 0ms, 1-shot)
    Note over Timer: 推迟到下一个 LVGL tick\n安全：避免在回调中销毁对象
    Timer->>OpenCB: 在下一个 tick 时触发
    OpenCB->>CSS: connection_status_screen::create(config)
    CSS-->>User: 连接状态屏幕已显示
```

> **LVGL 安全规则：** 屏幕对象绝不能*在*事件回调*内部*销毁——这样做有在同一 LVGL 派发周期内出现 use-after-free（释放后使用）的风险。一次性定时器把屏幕切换推迟到下一个 tick，这是整个代码库中既定的安全模式。完整理由见 [`screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md)。

---

## 方向支持

手持控制器可以按四种方向之一安装。该组件通过以下方式支持这一点：

- **`updateOrientation(angle)`** —— 当编码器或设置改变显示角度时，由宿主屏幕调用。
- **静态辅助函数**（`get_x_position`、`get_y_position`、`get_alignment`）—— 允许宿主屏幕在组件构造*之前*查询正确的放置位置，因此初始的 `ConnectionStatusConfig` 就已经是方向正确的。

```mermaid
flowchart LR
    OS["方向设置\n(0° / 90° / 180° / 270°)"]
    GH["get_alignment()\nget_x_position()\nget_y_position()"]
    Config["ConnectionStatusConfig\n.align / .x_offset / .y_offset"]
    CSC["ConnectionStatusComponent\n构造函数或 updatePosition()"]

    OS --> GH --> Config --> CSC
```

---

## 生命周期

```mermaid
flowchart TD
    A([主机界面创建组件]) --> B[构造函数\n创建 LVGL 对象\n订阅 ESP3DValues]
    B --> C{isValid？}
    C -- 否 --> ERR([组件失效\nis_valid_ = false])
    C -- 是 --> D[运行中\n接收状态回调\n处理点击事件]
    D --> E[prepareForDestruction\n取消订阅回调\n设置标志]
    E --> F[析构函数\n删除 LVGL 对象]
    F --> G([已销毁])
```

`prepareForDestruction()` 之所以与析构函数分开，是为了让宿主屏幕能在 C++ 析构函数运行之前，于 LVGL 事件回调中安全地调用它。这种两阶段拆除方式避免了所在屏幕已开始销毁后仍触发过期回调的问题。

---

## 静态成员 —— 设计依据

类中有三个成员是 `static` 的：

| 静态成员 | 作用 |
|---|---|
| `host_screen_static_` | 记录当前拥有该组件的 `ESP3DScreenType`；静态回调借助它把更新路由到正确的实例 |
| `screen_timer_` | 保存待处理的一次性定时器句柄；防止用户快速点击时重复创建 |
| `pending_config_` | 保存点击时捕获的配置，使 `open_status_screen_cb` 在实例可能已被拆除后仍能读取它 |

每个屏幕上同一时间只有**一个** `ConnectionStatusComponent` 处于活动状态，因此这些成员可以安全地声明为静态。

---

## 依赖项

| 依赖项 | 提供的内容 |
|---|---|
| `esp3d_values.h`（[ESP3DValues 模块](values.md)） | 可观察值总线 —— `subscribe()` / `unsubscribe()`，传递传输层与服务器状态更新 |
| `screens/esp3d_screen_type.h` | `ESP3DScreenType` 枚举，标识所有可导航的屏幕 |
| `connection_status_screen.h/.cpp`（[通用屏幕](connection_status_screen.md)） | 点击时打开的全屏覆盖层；接收携带 `return_screen` 的 `ConnectionStatusScreenConfig` |
| LVGL（`lvgl.h`） | 控件工具包 —— `lv_obj_t`、`lv_img`、`lv_spinner`、`lv_timer`、事件系统 |

---

## 集成示例

```cpp
// Inside a FluidNC host screen's create() function:

ConnectionStatusConfig cs_config;
cs_config.align          = ConnectionStatusComponent::get_alignment();
cs_config.x_offset       = ConnectionStatusComponent::get_x_position();
cs_config.y_offset       = ConnectionStatusComponent::get_y_position();
cs_config.return_screen  = ESP3DScreenType::main;
cs_config.prepare_parent_screen_destruction = myScreen::prepareForDestruction;

auto* cs_component = new ConnectionStatusComponent(
    screen_obj,                 // parent lv_obj_t*
    ESP3DScreenType::main,      // host screen identity
    cs_config,
    current_orientation_angle   // int32_t degrees
);

if (!cs_component->isValid()) {
    delete cs_component;
    // handle error
}
```

在屏幕销毁过程中：

```cpp
// Safe to call from inside an LVGL event callback:
cs_component->prepareForDestruction();
// Destructor runs when the object goes out of scope or is deleted.
```

---

## a14 变更

- **构造函数不抛出异常。** 调用方使用 `new (std::nothrow)` 并检查 `isValid()`；异常会到达 `std::terminate`。失败时构造函数会提前返回，并回滚它已经完成的步骤（在 `ui_manager` 中注册组件、订阅数值），只有在构造完全成功后才会设置 `is_valid_`。析构函数随后会对一个只构造了一部分的组件跳过 `prepareForDestruction()`。
- **`updateThemeColor()`** 会重新应用所有依赖主题的颜色：按压圆圈边框（`ESP3D_ACCENT_SELECT_COLOR`）、旋转弧（`ESP3D_ACCENT_ACTIVE_COLOR`）以及状态重新着色，这些颜色根据缓存的传输 / 服务器字符重新计算（`compute_display_state()`）。设置屏幕在实时主题预览时以及应用主题时会调用它。
- 只有当该 radio 是 CNC 链路时，radio 层才会写入 `connection_status` / `server_status`（`ESP3DNetwork::radioIsCncLink()`，见 [network.md](network.md)），因此在使用串口 CNC 链路并通过 WiFi 进行远程访问时，图标只跟随 CNC 传输。

---

## 相关文档

| 文档 | 主题 |
|---|---|
| [`connection_status_screen.md`](connection_status_screen.md) | 该组件在点击时打开的全屏覆盖层 |
| [`screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) | 安全的屏幕切换模式（基于定时器的销毁） |
| [`screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | 整体屏幕 / 组件架构 |
| [`values.md`](values.md) | `ESP3DValues` 可观察系统——状态订阅如何工作 |
| [`connection_management.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | 传输生命周期以及 `?` / `T` / `C` / `A` / `.` 状态模型 |
| [`fluidnc_module_change_tool.md`](fluidnc_module_change_tool.md) | 内嵌该组件的同级 FluidNC 屏幕 |
| [`fluidnc_module_files.md`](fluidnc_module_files.md) | 内嵌该组件的同级 FluidNC 屏幕 |
| [`fluidnc_module_probe.md`](fluidnc_module_probe.md) | 内嵌该组件的同级 FluidNC 屏幕 |
