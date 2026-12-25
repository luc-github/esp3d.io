---
title: "创建自定义 UI 组件"
---

# 创建自定义 UI 组件
相关源文件

- [boards/pibot_pendant_v1_0/components/bsp/board_init.h](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/components/bsp/board_init.h)
- [boards/pibot_pendant_v1_0/components/bsp/control_event.h](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/components/bsp/control_event.h)
- [cmake/dev_tools.cmake](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake)
- [components/esp3d_log/esp3d_log.c](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.c)
- [components/esp3d_log/esp3d_log.h](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.h)
- [components/esp3d_log/library.json](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/library.json)
- [main/display/components/panel_component.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp)
- [main/display/components/panel_component.h](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h)
- [main/display/screens/generic_screen.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp)
- [main/display/screens/generic_screen.h](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h)
- [sdkconfig](https://github.com/luc-github/ESP3D-X/blob/main/sdkconfig)
- [tools/fonts/Conversions.txt](https://github.com/luc-github/ESP3D-X/blob/main/tools/fonts/Conversions.txt)

## 目的与范围

本指南介绍在 PiBot CNC Pendant 固件中创建可复用 UI 组件的模式与最佳实践。组件是自包含的 UI 元素，可以集成到多个屏幕中，从而在整个应用中提供一致的行为和外观。

本文重点介绍组件架构、生命周期管理和集成模式。关于创建完整应用屏幕的信息，请参见 **11.2 Adding New Screens**；关于 UI 框架的基础知识，请参见 **2.4 UI Layer** 和 **7.1 UIManager**

---

## 组件架构概述

固件提供了多种创建 UI 组件的模式，具体取决于组件的复杂程度以及是否需要处理编码器输入。`PanelComponent` 是一种专门的容器，用于承载交互项，同时支持导航模式和编辑模式。

```mermaid
flowchart LR
    subgraph subGraph2 ["组件支持"]
        UIMGR["UIManager（esp3d_ui.h）ui_manager 单例"]
        COMPTYPE["ComponentType 枚举 virtual_buttons circular_menu panel firmware_status"]
    end
    subgraph subGraph1 ["可复用组件"]
        VBUTTONS["VirtualButtonsComponent（virtual_buttons_component.h）三按钮界面"]
        CMENU["CircularMenuComponent（circular_menu_component.h）径向导航菜单"]
        PANEL["PanelComponent（panel_component.h）带编辑模式的条目列表"]
        FWSTATUS["FirmwareStatusComponent（firmware_status.h）状态指示器"]
    end
    subgraph subGraph0 ["基类"]
        ROTARY["RotaryBaseComponent（rotary_base_component.h）抽象编码器处理器"]
        GENERIC["GenericScreen（generic_screen.h）屏幕基类"]
    end
    ROTARY -.-> CMENU
    ROTARY -.-> PANEL
    GENERIC --> VBUTTONS
    GENERIC --> CMENU
    GENERIC --> PANEL
    VBUTTONS --> UIMGR
    CMENU --> UIMGR
    PANEL --> UIMGR
    FWSTATUS --> UIMGR
    UIMGR --> COMPTYPE
    GENERIC --> UIMGR
```

组件架构层级

来源：

- [main/display/components/panel_component.h#56-65](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h#L56-L65)
- [main/display/screens/generic_screen.h#26-54](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h#L26-L54)
- [main/display/components/panel_component.cpp#52-56](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L52-L56)

---

## 组件类型及其作用

| 组件类型 | 基类 | 用途 | 是否需要注册 |
| --- | --- | --- | --- |
| `VirtualButtonsComponent` | 无 | 带硬件/虚拟输入的 3 按钮接口 | 是 |
| `CircularMenuComponent` | `RotaryBaseComponent` | 带编码器的环形导航菜单 | 是 |
| `PanelComponent` | `RotaryBaseComponent` | 带焦点模式和编辑模式的网格/列表项 | 是 |
| `FirmwareStatusComponent` | 无 | 带点击处理程序的状态指示器 | 是 |
| `GenericScreen` | 无 | 提供标准容器和按钮布局的基类 | 是 |

来源：

- [main/display/components/panel_component.cpp#30-62](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L30-L62)
- [main/display/screens/generic_screen.cpp#147-165](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L147-L165)
- [main/display/components/panel_component.h#38-44](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h#L38-L44)

---

## 组件生命周期模式

所有组件都遵循标准化的两阶段销毁生命周期，以确保在异步事件和屏幕切换的情况下仍能安全地清理资源。

```mermaid
stateDiagram-v2
    state "组件处理事件 响应编码器输入 更新显示" as Active----note
    state "阻止新事件 回调的安全标志 防止竞态条件" as CleanupPhase----note
```

组件生命周期状态机

Sources:

- [main/display/components/panel_component.cpp#65-72](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L65-L72)
- [main/display/components/panel_component.cpp#143-150](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L143-L150)
- [main/display/screens/generic_screen.cpp#55-60](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L55-L60)

### 生命周期标志

每个组件都维护若干标志来跟踪其状态：

| 标志 | 用途 | 设置时机 |
| --- | --- | --- |
| `is_valid_` | 组件可正常运行 | 构造函数（setup 之后）[main/display/components/panel_component.cpp#58](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L58-L58) |
| `is_prepared_for_destruction_` | 已启动销毁流程，阻止事件 | `prepareForDestruction()`[main/display/components/panel_component.cpp#67](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L67-L67) |
| `transition_in_progress_` | 静态标志，用于防止并发的屏幕切换 | `GenericScreen` 构造函数 [main/display/screens/generic_screen.cpp#60](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L60-L60) |

Sources:

- [main/display/components/panel_component.h#146-150](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h#L146-L150)
- [main/display/screens/generic_screen.h#35-42](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h#L35-L42)

---

## PanelComponent 模式

`PanelComponent` 是一个功能强大的可复用组件，用于需要项目选择和数值调整的屏幕中。它管理一组 `PanelItem` 对象，每个对象都可以使用旋转编码器进行聚焦或编辑。

### 统一回调系统

`PanelComponent` 使用 `panel_callback_t` 向父屏幕通知状态变化，例如获得焦点或数值更新。

```
// panel_component.h
typedef void (*panel_callback_t)(int32_t item_id,
                                 PanelCallbackType type,
                                 const std::string &value,
                                 int32_t direction);
```

来源：

- [main/display/components/panel_component.h#50-53](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h#L50-L53)
- [main/display/components/panel_component.cpp#30-35](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L30-L35)

### 交互项管理

各项通过一个可能的取值列表添加到面板中。该组件负责这些值的循环切换以及视觉更新。

- `addItem()`：将一个 LVGL 对象添加到受管理的列表中。如果该项可编辑，则设置触摸事件和标志位 [main/display/components/panel_component.cpp#75-118](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L75-L118)
- `setFocusedItem()`：将视觉焦点和编码器目标移动到指定的 ID [main/display/components/panel_component.cpp#218-232](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L218-L232)
- `updateItemText()`：允许父屏幕更新标签文本（对翻译很有用） [main/display/components/panel_component.cpp#234-242](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L234-L242)
- `disableItem()`：在导航时跳过该项，并对 LVGL 对象应用 `LV_STATE_DISABLED` [main/display/components/panel_component.cpp#184-216](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L184-L216)

来源：

- [main/display/components/panel_component.cpp#75-127](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L75-L127)
- [main/display/components/panel_component.h#70-90](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h#L70-L90)

---

## 创建由编码器控制的组件

响应旋转编码器输入的组件应继承自 `RotaryBaseComponent`。

```mermaid
flowchart LR
    subgraph subGraph1 ["具体实现"]
        PANEL["PanelComponent"]
        PROCESS["processEncoderStep() 重写 处理导航与编辑逻辑"]
    end
    subgraph subGraph0 ["RotaryBaseComponent 契约"]
        ABSTRACT["RotaryBaseComponent（rotary_base_component.h）"]
        PURE["纯虚函数：processEncoderStep()"]
    end
    PANEL -.-> ABSTRACT
    PANEL --> PROCESS
```

编码器组件架构

Sources:

- [main/display/components/panel_component.h#56-57](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h#L56-L57)
- [main/display/components/panel_component.h#159](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h#L159-L159)

### 实现 processEncoderStep

实现必须重写 `processEncoderStep`，以定义顺时针/逆时针旋转如何影响组件状态。`PanelComponent` 使用两种模式：`PANEL_NAVIGATION_MODE` 用于切换项目，`PANEL_EDITING_MODE` 用于更改数值 [main/display/components/panel_component.h#34-35](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h#L34-L35)

Sources:

- [main/display/components/panel_component.cpp#244-290](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L244-L290)

---

## 与 GenericScreen 集成

`GenericScreen` 为需要在底部采用标准三按钮布局的屏幕提供了基类，该布局由 `VirtualButtonsComponent` 管理。它还会为主界面内容创建一个标准的 `container_`。

```mermaid
sequenceDiagram
    participant Screen as GenericScreen
    participant VBtn as VirtualButtonsComponent
    participant UIMgr as UIManager
    Screen->>VBtn: "new VirtualButtonsComponent(screen | configs)"
    VBtn->>UIMgr: "registerComponent(host_screen | virtual_buttons | this)"
    VBtn-->>Screen: "返回实例"
    Screen->>UIMgr: "registerComponent(host_screen | generic_screen | this)"
```

GenericScreen 组件集成

Sources:

- [main/display/screens/generic_screen.cpp#147-165](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L147-L165)
- [main/display/screens/generic_screen.cpp#129-141](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L129-L141)

## 最佳实践

### 1. 内存安全（std::nothrow）

构造函数应对动态分配使用 `std::nothrow`，以防止未捕获的异常导致 LVGL 任务崩溃。

- 参考：`GenericScreen` 使用 `std::nothrow` 分配 `virtual_buttons_`[main/display/screens/generic_screen.cpp#147-148](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L147-L148)

### 2. 编码器缓冲区管理

创建使用编码器的新组件时，应清空物理编码器缓冲区，以防止上一个屏幕残留的"幽灵"脉冲。

- 参考：`VirtualButtonsComponent::resetEncoderSteps()` 在 `PanelComponent` 构造函数中被调用 [main/display/components/panel_component.cpp#41-45](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L41-L45)

### 3. 响应式导航

为编码器处理设置合适的去抖和累加限制，以确保界面既响应灵敏又稳定。

- 参考：`PanelComponent` 设置了 50ms 的去抖阈值以及 -10 到 10 的限制 [main/display/components/panel_component.cpp#48-49](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L48-L49)

### 4. 组件注册

务必在构造函数中向 `UIManager` 注册组件，并在 `prepareForDestruction()` 中注销。这样 UI 系统才能正确管理组件的生命周期。

- 参考：[main/display/components/panel_component.cpp#52-56](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L52-L56) 中的 `ui_manager.registerComponent()` 调用

来源：

- [main/display/components/panel_component.cpp#30-62](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L30-L62)
- [main/display/screens/generic_screen.cpp#147-165](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L147-L165)
- [main/display/components/panel_component.h#1-20](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h#L1-L20)
