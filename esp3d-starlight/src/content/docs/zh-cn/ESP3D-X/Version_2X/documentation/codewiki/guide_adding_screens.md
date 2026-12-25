---
title: "添加新屏幕"
---

# 添加新屏幕
相关源文件

- [main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp)
- [main/display/cnc/fluidnc/screens/esp3d_screen_type.h](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.h)
- [main/display/cnc/fluidnc/screens/files_screen.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp)
- [main/display/cnc/grblhal/screens/esp3d_screen_type.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/grblhal/screens/esp3d_screen_type.cpp)
- [main/display/esp3d_screen_transition.h](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_screen_transition.h)
- [main/display/esp3d_translations_init.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp)
- [main/display/esp3d_translations_list.h](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_list.h)
- [main/display/screens/generic_screen.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp)
- [main/display/screens/generic_screen.h](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h)
- [tools/language_packs/template.lng](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng)
- [tools/language_packs/ui_fr-fr.lng](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/ui_fr-fr.lng)

本指南提供了为 PiBot CNC Pendant 固件添加新应用屏幕的分步流程。它涵盖了创建可与现有 UI 框架集成的可用屏幕所需的技术要求、代码结构和集成点。

关于屏幕生命周期管理和基类的信息，请参见 **7.2. Screen Lifecycle Management** 关于可集成到屏幕中的可复用组件的详细信息，请参见 **8. Reusable UI Components**

---

## 概述

屏幕系统构建在分层架构之上，每个屏幕：

1. 由一个 `ESP3DScreenType` 枚举值标识 [main/display/cnc/fluidnc/screens/esp3d_screen_type.h#26-61](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.h#L26-L61)
2. 在专用命名空间中实现 `create()` 函数 [main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#25-115](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#L25-L115)
3. 通过集中式的 `createScreen()` 分发器进行路由 [main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#122-232](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#L122-L232)
4. 继承 `GenericScreen` 以获得方向、样式等通用功能 [main/display/screens/generic_screen.h#26-54](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h#L26-L54)
5. 向 `UIManager` 注册自身以进行生命周期管理 [main/display/screens/generic_screen.cpp#160-165](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L160-L165)

屏幕注册层架构

```mermaid
flowchart TD
    subgraph subGraph3 ["UIManager 集成"]
        REGISTER["ui_manager.registerComponent()"]
        SCREEN_REG["UIManager 组件注册表"]
        CLEANUP["LV_EVENT_DELETE 回调"]
    end
    subgraph subGraph2 ["屏幕实现"]
        NAMESPACE["yourScreen 命名空间"]
        CREATE_FUNC["yourScreen::create() 函数"]
        GENERIC["GenericScreen 实例"]
        CONTAINER["lv_obj_t* container"]
        UI_ELEMENTS["UI 元素（标签、按钮等）"]
    end
    subgraph subGraph1 ["屏幕分发器"]
        CREATE["createScreen()（esp3d_screen_type.cpp:122-232）"]
        SWITCH["switch(screen_type) 的 case 语句"]
    end
    subgraph subGraph0 ["屏幕注册层"]
        ENUM["ESP3DScreenType 枚举（esp3d_screen_type.h:26-61）"]
        NAMES["screen_type_names 数组（esp3d_screen_type.h:81-103）"]
    end
    ENUM --> CREATE
    CREATE --> SWITCH
    SWITCH --> CREATE_FUNC
    CREATE_FUNC --> GENERIC
    GENERIC --> CONTAINER
    CONTAINER --> UI_ELEMENTS
    CREATE_FUNC --> REGISTER
    REGISTER --> SCREEN_REG
    CREATE_FUNC --> CLEANUP
```

Sources:[main/display/cnc/fluidnc/screens/esp3d_screen_type.h#26-103](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.h#L26-L103)[main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#122-232](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#L122-L232)[main/display/screens/generic_screen.h#26-54](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h#L26-L54)

---

## 屏幕创建时序

下图展示了从屏幕创建请求到活动屏幕的完整流程，其中使用了代码库中实际的函数名和变量名：

屏幕初始化时序

```mermaid
sequenceDiagram
    participant Caller
    participant createScreen as createScreen(type)
    participant Namespace as yourScreen::create()
    participant GenericScreen as GenericScreen::GenericScreen()
    participant UIManager as ui_manager
    participant LVGL as LVGL 库
    Caller->>createScreen: createScreen(ESP3DScreenType::your_screen)
    createScreen->>Namespace: case 会路由到 yourScreen::create()
    Note over Namespace: 定义 button_configs[]
    Namespace->>GenericScreen: new GenericScreen(parent | screen_type | configs | user_data)
    GenericScreen->>GenericScreen: 检查 transition_in_progress_
    GenericScreen->>UIManager: applyScreenBackgroundStyle(screen_)
    GenericScreen->>LVGL: lv_obj_create(parent)
    GenericScreen->>LVGL: lv_screen_load(screen_)
    GenericScreen->>GenericScreen: 创建 VirtualButtonsComponent
    GenericScreen->>UIManager: registerComponent(host_screen | type | this)
    GenericScreen-->>Namespace: 返回实例指针
    Namespace->>GenericScreen: getContainer()
    GenericScreen-->>Namespace: 返回 container_
    Note over Namespace: 在容器上创建 UI 元素
    Namespace->>LVGL: lv_label_create(container)
    Note over Namespace: 订阅数值更新
    Namespace->>Namespace: esp3dTftValues.subscribe(index | callback)
    Namespace->>LVGL: lv_obj_add_event_cb(screen | onScreenDestroy | LV_EVENT_DELETE)
```

Sources:[main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#122-232](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#L122-L232)[main/display/screens/generic_screen.cpp#35-177](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L35-L177)[main/display/screens/generic_screen.h#52-54](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h#L52-L54)

---

## 分步实现指南

### 1. 将屏幕类型添加到枚举中

将你的屏幕类型添加到 [main/display/cnc/fluidnc/screens/esp3d_screen_type.h#26-61](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.h#L26-L61) 中的 `ESP3DScreenType` 枚举里。如果启用了 `ESP3D_LOG`，还需将字符串名称添加到 [main/display/cnc/fluidnc/screens/esp3d_screen_type.h#81-103](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.h#L81-L103) 中的 `screen_type_names` 数组里。

### 2. 添加前置声明和分发器分支

在 [main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#25-115](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#L25-L115) 中，为你的屏幕在其命名空间内添加 `create()` 函数的前置声明。然后，在 `createScreen()` 函数 [main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#125-231](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#L125-L231) 中添加一个 case 分支。

### 3. 实现 create() 函数

`create()` 函数是屏幕实例化的入口点，通常遵循以下模式：

1. 检查已有实例：使用静态实例指针（例如 `files_screen_obj_instance`）防止重复创建 [main/display/cnc/fluidnc/screens/files_screen.cpp#105](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L105-L105)
2. 定义按钮配置：使用 `virtual_button_conf_t` 结构定义底部的虚拟按钮。
3. 实例化 GenericScreen：这一步负责 LVGL 屏幕的基础创建、背景样式以及组件注册 [main/display/screens/generic_screen.cpp#35-177](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L35-L177)
4. 获取容器：通过 `getContainer()`[main/display/screens/generic_screen.h#63](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h#L63-L63) 访问可旋转容器，以放置你的界面元素。
5. 创建界面元素：在容器上使用标准 LVGL 函数（`lv_label_create` 等）。
6. 订阅数值：如果屏幕需要实时数据（如位置），使用 `onFileEntryUpdate` 风格的回调订阅 `esp3dTftValues` [main/display/cnc/fluidnc/screens/files_screen.cpp#149-150](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L149-L150)
7. 设置清理：为屏幕对象添加 `LV_EVENT_DELETE` 回调以处理销毁。如果使用标准过渡模式，可使用 `ESP3D_TRANSITION_START` 或 `ESP3D_CLEANUP_TIMER_BODY` 宏 [main/display/esp3d_screen_transition.h#73-130](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_screen_transition.h#L73-L130)

Sources:[main/display/screens/generic_screen.cpp#35-177](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L35-L177)[main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#122-232](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#L122-L232)[main/display/esp3d_screen_transition.h#73-130](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_screen_transition.h#L73-L130)[main/display/cnc/fluidnc/screens/files_screen.cpp#105](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L105-L105)

---

## 组件集成

屏幕通常会使用专门的组件。`GenericScreen` 构造函数会自动将自身注册为 `ComponentType::generic_screen`[main/display/screens/generic_screen.cpp#160-165](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L160-L165)

| 组件 | 类 / 类型 | 用途 |
| --- | --- | --- |
| 虚拟按钮 | `VirtualButtonsComponent` | 管理底部的 3 个导航/操作按钮 [main/display/screens/generic_screen.h#31](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h#L31-L31) |
| 列表菜单 | `ListMenuScreen` | 可滚动列表（如文件浏览）的基类 [main/display/cnc/fluidnc/screens/files_screen.cpp#42](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L42-L42) |
| 状态指示器 | `ConnectionStatusComponent` | 显示网络/通信状态 [main/display/cnc/fluidnc/screens/esp3d_screen_type.h#72](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.h#L72-L72) |

### 配置虚拟按钮

按钮在 `GenericScreen` 初始化期间进行配置 [main/display/screens/generic_screen.cpp#147-157](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L147-L157)

- `configs`：`virtual_button_conf_t` 数组。
- `hardware_btn_id`：映射到物理按键（0、1、2）。
- `updateButtonsStyles()`：在主题变更时更新按钮外观 [main/display/screens/generic_screen.h#67-73](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h#L67-L73)

Sources:[main/display/screens/generic_screen.cpp#147-157](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L147-L157)[main/display/screens/generic_screen.h#31-73](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h#L31-L73)

---

## 生命周期与清理

每个屏幕都必须实现清理机制，通常由 `LV_EVENT_DELETE` 触发。

屏幕清理流程

```mermaid
flowchart TD
    EVENT["触发了 LV_EVENT_DELETE"]
    UNSUB["取消订阅 esp3dTftValues"]
    UNREG["ui_manager.unregisterComponent()"]
    PREP["screen_instance->prepareForDestruction()"]
    DEL["删除 screen_instance"]
    RESET["将静态指针设为 nullptr"]
    EVENT --> UNSUB
    UNSUB --> PREP
    PREP --> UNREG
    UNREG --> DEL
    DEL --> RESET
```

`GenericScreen` 中的 `prepareForDestruction()` 方法负责将组件从 `UIManager` 中注销并清理虚拟按钮 [main/display/screens/generic_screen.cpp#252-272](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L252-L272) 某些特定屏幕（如 `files_screen`）会扩展这一行为，以停止定时器（例如 `watchdog_timer`）并清空缓冲区 [main/display/cnc/fluidnc/screens/files_screen.cpp#139-142](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L139-L142)

来源：[main/display/screens/generic_screen.cpp#252-272](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L252-L272)[main/display/screens/generic_screen.h#58](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h#L58-L58)[main/display/cnc/fluidnc/screens/files_screen.cpp#139-142](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L139-L142)

---

## 翻译集成

文本绝不应硬编码。应使用 `ESP3DTranslationService` 和 `ESP3DLabel` 枚举。

1. 定义标签：在 `.inc` 定义文件（例如 `esp3d_translations_defs.inc`）中添加标签定义。
2. 生成枚举：`ESP3D_TR_DEF` 宏会在 `ESP3DLabel` 中生成对应的枚举值 [main/display/esp3d_translations_list.h#37-47](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_list.h#L37-L47)
3. 实现回退：确保该字符串已添加到英文回退表 `kEnglishTexts` 中 [main/display/esp3d_translations_init.cpp#33-37](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp#L33-L37)
4. 获取文本：在你的屏幕中，使用 `esp3d_translations_english(ESP3DLabel::label_name)` 获取文本 [main/display/esp3d_translations_init.cpp#45-51](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp#L45-L51)

来源：[main/display/esp3d_translations_init.cpp#33-51](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp#L33-L51)[main/display/esp3d_translations_list.h#32-47](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_list.h#L32-L47)[tools/language_packs/template.lng#11-47](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng#L11-L47)
