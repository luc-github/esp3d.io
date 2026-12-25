---
title: "grblHAL 模块 — 连接状态组件"
---

# grblHAL 模块 — 连接状态组件

## 简介

`grblhal_module_connection_status` 模块提供**连接状态指示器组件**，该组件用于所有 grblHAL 固件屏幕。它是一个紧凑、可点击的 LVGL 组件，常驻于主机屏幕的角落，让操作者能实时、一目了然地查看 CNC 链路状态。轻点该图标即可跳转到完整的[连接状态屏幕](connection_status_screen.md)。

该组件在架构上与 [fluidnc](fluidnc_module_connection_status.md) 和 [grbl](grbl_module_connection_status.md) 模块中的对应组件完全相同，只有一处 grblHAL 特有的扩展：`"R"`（只读 / PASSIVE 令牌）连接状态，其他固件目标没有对应的状态。

**源文件**

| 文件 | 作用 |
|------|------|
| `main/display/cnc/grblhal/components/connection_status.h` | 类声明 — `ConnectionStatusComponent`、`ConnectionStatusConfig` |

---

## 架构概述

```mermaid
graph TD
    subgraph "LVGL 核心 1 线程"
        HOST["主机界面\n(状态 / 点动 / 探测 / 换刀)"]
        CSC["ConnectionStatusComponent\n(grblHAL 变体)"]
        LVGL_OBJ["LVGL 对象\nclick_container · press_circle\nimg · spinner"]
    end

    subgraph "值系统"
        VALUES["ESP3DValues\n(可观察存储)"]
        TRANSPORT["connection_status\n(传输字符)"]
        SERVER["server_status\n(服务器字符)"]
    end

    subgraph "Navigation"
        TIMER["lv_timer (延迟执行)\nopen_status_screen_cb"]
        DEST["connectionStatusScreen"]
    end

    HOST -->|"创建 / 拥有"| CSC
    CSC -->|"订阅"| TRANSPORT
    CSC -->|"订阅"| SERVER
    VALUES --> TRANSPORT
    VALUES --> SERVER
    CSC -->|"渲染"| LVGL_OBJ
    LVGL_OBJ -->|"LV_EVENT_CLICKED"| TIMER
    TIMER -->|"createScreen()"| DEST
```

## 连接状态模型

该组件跟踪两个来自 `ESP3DValues` 的独立状态字符，并通过 `compute_display_state()` 将它们合并为单个 `display_state` 字节。

| 来源索引 | 成员字段 | 含义 |
|---|---|---|
| `ESP3DValuesIndex::connection_status` | `_transport_status_` | 物理/无线链路层（UART、BT、WiFi…） |
| `ESP3DValuesIndex::server_status` | `_server_status_` | 应用层 CNC 会话 |

### 状态字符参考

| 字符 | 名称 | 描述 | 仅 grblHAL |
|------|------|-------------|:---:|
| `?` | 未知 / 未连接 | 默认；传输层或会话尚未建立 | |
| `.` | 无线电关闭 | 传输已禁用（WiFi/BT 已关闭） | |
| `T` | 正在连接 | 传输层正在连接或服务器握手进行中 | |
| `A` | 认证失败 | 服务器拒绝认证 | |
| `C` | 已连接（完全） | 会话已建立，拥有完全控制权 | |
| `R` | 已连接（只读） | 已连接但未持有 grblHAL PASSIVE 令牌 —— 仅显示模式 | ✓ |

> **grblHAL PASSIVE 说明：** `"R"` 状态是 grblHAL 独有的。它表示手持控制器已有活动连接，但当前未持有运动控制令牌，因此 CNC 命令会被阻止。图标以独特的视觉状态反映这一点。grbl 和 fluidnc 变体永远不会产生 `"R"`。

---

## 组件结构

### `ConnectionStatusConfig`

普通配置结构体；调用方在构造时传入，之后可通过 `updateConfig()` 更新。

```cpp
struct ConnectionStatusConfig {
    lv_align_t align = LV_ALIGN_TOP_RIGHT;                    // Corner placement
    int32_t x_offset = 0;                                     // Pixel offset X
    int32_t y_offset = 0;                                     // Pixel offset Y
    ESP3DScreenType return_screen = ESP3DScreenType::main;    // Where to go on Back
    void (*prepare_parent_screen_destruction)(void) = nullptr;// Pre-destroy hook
};
```

| 字段 | 用途 |
|-------|---------|
| `align` | LVGL 对齐锚点 —— 默认为右上角 |
| `x_offset` / `y_offset` | 在锚点内进行微调偏移 |
| `return_screen` | `connection_status_screen` 关闭时返回到的屏幕 |
| `prepare_parent_screen_destruction` | 可选回调，在父屏幕被销毁之前调用（例如用于取消订阅同级组件） |

---

### `ConnectionStatusComponent`

主控件类。每个嵌入了连接指示器的主机屏幕对应一个实例。

#### LVGL 对象层级

```mermaid
graph TD
    PARENT["parent（宿主屏幕容器）"]
    CC["click_container_\n（透明，可命中检测）"]
    PC["press_circle_\n（视觉反馈圆环）"]
    IMG["img_\n（状态图标图像）"]
    SP["spinner_\n（动画弧线 - 仅 T 状态）"]

    PARENT --> CC
    CC --> PC
    CC --> IMG
    CC --> SP
```

| 对象 | LVGL 类型 | 作用 |
|--------|-----------|------|
| `click_container_` | `lv_obj_t` | 透明点击区域；接收 `LV_EVENT_CLICKED` |
| `press_circle_` | `lv_obj_t` | 按下时显示的圆形高亮，提供触感反馈 |
| `img_` | `lv_obj_t`（image） | 显示与当前连接状态对应的图标 |
| `spinner_` | `lv_obj_t`（spinner） | 旋转弧线；仅在 `_transport_status_ == 'T'` 时可见 |

#### 公共 API

| 方法 | 说明 |
|--------|-------------|
| `ConnectionStatusComponent(parent, host_screen, config, angle)` | 构造函数 —— 创建 LVGL 对象，订阅数值更新 |
| `~ConnectionStatusComponent()` | 析构函数 —— 取消数值订阅，安全地删除 LVGL 对象 |
| `updateOrientation(angle)` | 为新的显示旋转角度重新定位控件 |
| `updatePosition(align, x, y)` | 将控件移动到新锚点/偏移，无需完全重建 |
| `updateConfig(config)` | 热更新完整配置（在屏幕切换改变返回目标时很有用） |
| `prepareForDestruction()` | 由主机屏幕在销毁自身之前调用；解除回调以防止释放后使用（use-after-free） |
| `isValid() → bool` | 保护检查 —— 若构造失败（分配错误）则返回 `false` |

#### 静态辅助方法（支持方向感知的定位）

这些静态辅助方法让同级组件即使在实例尚不存在时，也能相对于连接状态图标将出现的位置计算自身的位置。

| 方法 | 说明 |
|--------|-------------|
| `get_x_position(get_orientation)` | 返回根据当前显示方向调整后的 X 像素偏移 |
| `get_y_position(get_orientation)` | 返回根据当前显示方向调整后的 Y 像素偏移 |
| `get_alignment(get_orientation)` | 返回根据当前显示方向调整后的 `lv_align_t` 锚点 |
| `getHostScreen() → ESP3DScreenType` | 返回当前主机的屏幕类型 —— 供 `connection_status_screen` 设置其返回目标使用 |

---

## 数据与事件流

```mermaid
sequenceDiagram
    participant Values as ESP3DValues
    participant CSC as ConnectionStatusComponent
    participant LVGL as LVGL（核心 1）
    participant Screen as connectionStatusScreen

    Note over Values,CSC: 正常状态更新流程
    Values->>CSC: static_on_status_update(idx, value, action)
    CSC->>CSC: on_status_update() - 存入 _transport_status_ 或 _server_status_
    CSC->>CSC: compute_display_state() → uint8_t
    CSC->>LVGL: update_connection_status(state)\n• 切换 img_ 图源\n• 显示/隐藏 spinner_\n• 更新 press_circle_

    Note over LVGL,Screen: 用户点击流程
    LVGL->>CSC: on_click_event(LV_EVENT_CLICKED)
    CSC->>CSC: prepareForDestruction()
    CSC->>LVGL: lv_timer_create(open_status_screen_cb, ...)
    Note right of CSC: pending_config_ 保存 cfg\n供定时器回调使用
    LVGL->>Screen: open_status_screen_cb(timer)\n→ connectionStatusScreen::create(cfg)
```

### 回调桥接模式

LVGL 事件回调是普通的 C 函数指针，无法携带 C++ 的 `this` 指针。该组件通过静态成员来解决这一问题：

```
static bool static_on_status_update(idx, value, action)
    └─► delegates to instance → on_status_update(idx, value, action)

static void on_click_event(lv_event_t *e)
    └─► reads host_screen_static_ and pending_config_
        schedules open_status_screen_cb timer

static void open_status_screen_cb(lv_timer_t *timer)
    └─► calls createScreen(ESP3DScreenType::connection_status)
```

按照 [`screens_architecture`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) 中记录的 LVGL 线程规则，定时器延迟导航模式是**强制要求的**：UI 对象绝不能在事件回调中同步销毁。

---

## 生命周期与安全性

```mermaid
stateDiagram-v2
    [*] --> Constructing : new ConnectionStatusComponent(...)
    Constructing --> Valid : LVGL 对象已创建\n值订阅已激活\nis_valid_ = true
    Constructing --> Invalid : 分配失败\nis_valid_ = false

    Valid --> Updating : ESP3DValues 回调触发
    Updating --> Valid : 图标 / 加载指示器已刷新

    Valid --> PendingDestroy : 宿主界面调用 prepareForDestruction()
    PendingDestroy --> PendingDestroy : 传入的回调被静默丢弃\nis_prepared_for_destruction_ = true

    Valid --> Destroyed : ~ConnectionStatusComponent()
    PendingDestroy --> Destroyed : ~ConnectionStatusComponent()
    Invalid --> Destroyed : ~ConnectionStatusComponent()
    Destroyed --> [*]
```

**关键安全不变量：**

1. `is_valid_` 在 `static_on_status_update` 的开头检查——构造失败之后的过期回调会被静默丢弃。
2. 调用 `prepareForDestruction()` 之后，`is_prepared_for_destruction_` 会短路所有传入的回调，防止在销毁过程中访问已过期的 LVGL 对象。
3. 屏幕导航**始终延迟**到 `lv_timer` 中执行——绝不在 LVGL 事件回调中同步触发。
4. `pending_config_`（静态成员）保存定时器回调所需的配置，避免对栈上分配的结构体产生悬空引用。

---

## 依赖

```mermaid
graph LR
    CSC["ConnectionStatusComponent\n(grblHAL)"]

    subgraph "核心平台"
        VALUES["ESP3DValues\nvalues.md"]
    end

    subgraph "用户界面框架"
        LVGL["LVGL 库"]
        UIMGR["UIManager\nui_core.md"]
        SCREEN_TYPE["ESP3DScreenType\ngrblhal_module_screen_router.md"]
    end

    subgraph "导航目标"
        CSS["connectionStatusScreen\nconnection_status_screen.md"]
    end

    subgraph "Host Screens (使用者)"
        STATUS["statusScreen"]
        JOG["jogScreen"]
        PROBE["probeScreen"]
        TOOL["changeToolScreen"]
    end

    CSC -->|"订阅 / 读取"| VALUES
    CSC -->|"lv_obj_* 调用"| LVGL
    CSC -->|"getOrientationAngle()"| UIMGR
    CSC -->|"createScreen()"| SCREEN_TYPE
    SCREEN_TYPE -->|"实例化"| CSS
    STATUS -->|"嵌入"| CSC
    JOG -->|"嵌入"| CSC
    PROBE -->|"嵌入"| CSC
    TOOL -->|"嵌入"| CSC
```

| 依赖项 | 类型 | 说明 |
|------------|------|-------|
| `ESP3DValues` → [`values`](values.md) | 运行时 | 可观察的存储，提供 `connection_status` 和 `server_status` 变化事件 |
| LVGL | 外部库 | 负责所有控件渲染；严格限制在 Core 1 上 |
| `UIManager` | 单例 | 提供当前方向角度，用于定位 |
| `ESP3DScreenType` | 枚举 | 标识宿主屏幕和导航目标 |
| `connectionStatusScreen` → [`connection_status_screen`](connection_status_screen.md) | 导航目标 | 点击后打开的完整详情屏幕 |

---

## 跨固件变体

这三个固件模块都为 `ConnectionStatusComponent` 和 `ConnectionStatusConfig` 暴露了**完全相同的公共 API**。唯一的行为差异在 `compute_display_state()` 中，它把两个原始状态字符映射为一个显示状态字节：

| 变体 | 额外状态 | 头文件路径 |
|---------|-------------|-------------|
| **grblHAL**（本模块） | `"R"` 只读 / PASSIVE 令牌 | `main/display/cnc/grblhal/components/connection_status.h` |
| grbl → [`grbl_module_connection_status`](grbl_module_connection_status.md) | — | `main/display/cnc/grbl/components/connection_status.h` |
| fluidnc → [`fluidnc_module_connection_status`](fluidnc_module_connection_status.md) | — | `main/display/cnc/fluidnc/components/connection_status.h` |

该设计确保所有主机屏幕在各固件目标上都能以完全相同的方式更新——只有 grblHAL 版本会为 PASSIVE（`"R"`）状态呈现不同的视觉效果。

---

## 用法

在 grblHAL 主机屏幕中的典型嵌入方式：

```cpp
#include "cnc/grblhal/components/connection_status.h"

static ConnectionStatusComponent* cs_component = nullptr;

// --- Screen creation ---
static void onScreenAboutToDestroy();

ConnectionStatusConfig cs_config;
cs_config.align               = ConnectionStatusComponent::get_alignment();
cs_config.x_offset            = ConnectionStatusComponent::get_x_position();
cs_config.y_offset            = ConnectionStatusComponent::get_y_position();
cs_config.return_screen       = ESP3DScreenType::main;
cs_config.prepare_parent_screen_destruction = onScreenAboutToDestroy;

cs_component = new (std::nothrow) ConnectionStatusComponent(
    container,
    ESP3DScreenType::status,   // host_screen identity
    cs_config,
    ui_manager.getOrientationAngle()
);

if (!cs_component || !cs_component->isValid()) {
    // Handle allocation failure — do NOT throw in LVGL context
    delete cs_component;
    cs_component = nullptr;
}

// --- Orientation change ---
if (cs_component) {
    cs_component->updateOrientation(new_angle);
}

// --- Pre-destroy hook (called from ConnectionStatusConfig callback) ---
static void onScreenAboutToDestroy() {
    if (cs_component) {
        cs_component->prepareForDestruction();
    }
}

// --- LV_EVENT_DELETE handler ---
static void onScreenDestroy(lv_event_t *e) {
    delete cs_component;
    cs_component = nullptr;
}
```

> **内存说明：** 请使用 `new (std::nothrow)`，并始终检查 `isValid()`。嵌入式堆可能非常小（负载下最大空闲块 < 1 KB）。切勿在 LVGL 事件或屏幕回调中抛出异常——未被捕获的异常会复位开发板。参见 [`esp32_memory_constraints`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)。

---

## a14 变更

- **构造函数不抛出异常。** 调用方使用 `new (std::nothrow)` 并检查 `isValid()`；异常会到达 `std::terminate`。失败时构造函数会提前返回，并回滚它已经完成的步骤（在 `ui_manager` 中注册组件、订阅数值），只有在构造完全成功后才会设置 `is_valid_`。析构函数随后会对部分构造的组件跳过 `prepareForDestruction()`。
- **`updateThemeColor()`** 会重新应用所有依赖主题的颜色：按压圆圈边框（`ESP3D_ACCENT_SELECT_COLOR`）、加载指示弧线（`ESP3D_ACCENT_ACTIVE_COLOR`）以及状态重新着色，这些颜色由缓存的传输 / 服务器字符（`compute_display_state()`）重新计算得出。设置屏幕在实时主题预览时以及应用主题时会调用它。
- 只有当 radio 层是 CNC 链路时，它才会写入 `connection_status` / `server_status`（`ESP3DNetwork::radioIsCncLink()`，见 [network.md](network.md)），因此在使用串口 CNC 链路、WiFi 用于远程访问时，该图标只跟随 CNC 传输状态。

---

## 相关文档

| 文档 | 相关性 |
|----------|-----------|
| [`connection_status_screen`](connection_status_screen.md) | 该组件在点击时导航到的完整详情屏幕 |
| [`grblhal_module_screen_router`](grblhal_module_screen_router.md) | `createScreen()` 分发器；将 `ESP3DScreenType::connection_status` 路由到 `connectionStatusScreen` |
| [`grblhal_module_change_tool`](grblhal_module_change_tool.md) | 嵌入该组件的主机屏幕 |
| [`grblhal_module_probe`](grblhal_module_probe.md) | 嵌入该组件并对 `"C"` 作出反应以释放系统锁定的主机屏幕 |
| [`grbl_module_connection_status`](grbl_module_connection_status.md) | grbl 对应组件（API 相同，无 `"R"` 状态） |
| [`fluidnc_module_connection_status`](fluidnc_module_connection_status.md) | fluidnc 对应组件（API 相同，无 `"R"` 状态） |
| [`values`](values.md) | `ESP3DValues` 可观察存储，为状态更新提供数据 |
| [`connection_management`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | 整体连接生命周期与状态字符语义 |
| [`screens_architecture`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | LVGL 屏幕系统以及必须基于定时器的切换规则 |
| [`esp32_memory_constraints`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | ESP32 的堆碎片与安全分配模式 |
