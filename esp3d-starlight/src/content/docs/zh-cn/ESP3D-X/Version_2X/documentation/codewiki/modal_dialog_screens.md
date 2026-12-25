---
title: "模态对话框屏幕"
---

# 模态对话框屏幕

## 概述

`modal_dialog_screens` 模块为 Pibot CNC Pendant 固件 UI 提供了两种全屏模态对话框实现：用于基于键盘的
文本与数字交互式录入的**输入屏幕**，以及用于信息提示、确认和错误对话框的**消息框屏幕**。两种屏幕都遵循
由 `GenericScreen` 和 `UIManager` 确立的相同架构模式，并设计为可在 Core 1 上 LVGL 的单线程渲染循环中
安全共存。

这两个组件在整个应用中都被使用 —— 从 CNC 专用屏幕（点动、宏、设置）到系统级流程（Wi-Fi 密码、BT PIN、
固件更新确认）。它们从不被应用代码直接实例化；相反，专用的便捷函数和一个结构化的数据对象
（`InputScreenData` / `MessageBoxScreenData`）作为公共 API。

---

## 架构

```mermaid
graph TD
    subgraph modal_dialog_screens["modal_dialog_screens 模块"]
        IS["inputScreen 命名空间\n(input_screen.h/cpp)"]
        MB["messageBoxScreen 命名空间\n(message_box_screen.h/cpp)"]
    end

    GS["GenericScreen\n(generic_screen.h)"]
    UIM["UIManager\n(esp3d_ui.h)"]
    VBC["VirtualButtonsComponent\n(virtual_buttons_component.h)"]
    CKC["customKeyboard\n(custom_keyboard_component.h)"]
    LVGL["LVGL (lv_*)"]

    IS --> GS
    MB --> GS
    GS --> VBC
    GS --> LVGL
    IS --> CKC
    IS --> UIM
    MB --> UIM
    VBC --> LVGL
    CKC --> LVGL
```

两个命名空间（`inputScreen`、`messageBoxScreen`）都构建在 `GenericScreen` 之上，后者提供基础的 LVGL 屏幕对象、内容容器，以及位于底部的 `VirtualButtonsComponent` 行。`inputScreen` 还会在容器内额外实例化一个 `customKeyboard` 组件。`UIManager` 用于屏幕注册、注销、主题感知样式以及方向管理。

---

## 组件关系

```mermaid
classDiagram
    class GenericScreen {
        +lv_obj_t* screen_
        +lv_obj_t* container_
        +VirtualButtonsComponent* virtual_buttons_
        +prepareForDestruction()
        +rotateContainer(angle)
        +isValid() bool
        +getScreen() lv_obj_t*
        +getContainer() lv_obj_t*
    }

    class VirtualButtonsComponent {
        +update_button(idx, img, enabled)
        +show_button(idx, show)
        +simulate_click(idx)
        +prepareForDestruction()
        +isValid() bool
    }

    class KeyboardConfig {
        +lv_obj_t* parent
        +lv_obj_t* textarea
        +KeyboardType initial_type
        +on_ok_cb_t on_ok
        +on_cancel_cb_t on_cancel
        +bool allow_leading_zeros
    }

    class InputScreenData {
        +const char* title
        +const char* default_value
        +const char* unit
        +KeyboardType keyboard_type
        +float min_value
        +float max_value
        +uint8_t decimal_places
        +uint8_t max_length
        +bool allow_leading_zeros
        +bool allow_empty
        +on_ok_callback()
        +on_cancel_callback()
        +prepare_current_screen_destruction()
        +ESP3DScreenType return_screen
    }

    class MessageBoxScreenData {
        +MessageBoxType type
        +const char* title
        +const char* content
        +ESP3DScreenType return_screen
        +on_ok_callback()
        +on_yes_callback()
        +on_no_callback()
        +on_action_callback()
        +on_middle_callback()
        +on_screen_created_callback()
        +prepare_current_screen_destruction()
        +action_button_icon
        +middle_button_icon
    }

    GenericScreen *-- VirtualButtonsComponent
    InputScreenData ..> GenericScreen : 创建
    InputScreenData ..> KeyboardConfig : 使用
    MessageBoxScreenData ..> GenericScreen : 创建
```

---

## 输入屏幕（`inputScreen`）

### 用途

`inputScreen` 呈现一个全屏输入对话框，包含标题、单行文本域和虚拟键盘。它支持数字、字母数字以及分号分隔的列表输入，并可配置取值范围与小数位数校验。它是所有屏幕中从用户处采集文本或数值的唯一机制。

### 键盘类型

| `KeyboardType` 枚举 | 说明 | 按键集合 |
|---|---|---|
| `Numeric` | 标准数字输入 | `0–9`、`.`（可选）、`-`（可选）、退格 |
| `Alphanumeric` | 完整字母 + 符号键盘 | A–Z、0–9、符号、页面 |
| `NumericListFloat` | 分号分隔的浮点数列表 | `0–9`、`.`、`;`、退格 |
| `NumericListInt` | 分号分隔的整数列表 | `0–9`、`;`、退格 |

对于 `Numeric` 键盘，布局会在运行时进一步收窄：

- 若 `decimal_places == 0` → 隐藏小数点按键 → 仅可输入整数。
- 若 `min_value >= 0` → 隐藏减号按键 → 仅可输入正数。
- 若 `allow_leading_zeros == true` → PIN 模式；保留前导零，并绕过 `LV_EVENT_VALUE_CHANGED` 归一化处理程序。

### 公共 API

```cpp
namespace inputScreen {

// Full configuration-driven entry point
void create(const InputScreenData& data);

// Convenience wrappers
void show_numeric_input(ESP3DScreenType return_to,
                        const char* title,
                        const char* default_value,
                        const char* unit,
                        void (*on_ok)(const char*, void*),
                        float min_value = 0.0f,
                        float max_value = FLT_MAX,
                        uint8_t decimal_places = 0,
                        void* user_data = nullptr,
                        void (*prepare_cleanup)(void) = nullptr);

void show_text_input(ESP3DScreenType return_to,
                     const char* title,
                     const char* default_value,
                     void (*on_ok)(const char*, void*),
                     uint8_t max_length = 32,
                     void* user_data = nullptr,
                     bool allow_empty = false,
                     void (*prepare_cleanup)(void) = nullptr);

void show_pin_input(ESP3DScreenType return_to,
                    const char* title,
                    const char* default_value,
                    void (*on_ok)(const char*, void*),
                    uint8_t pin_length = 4,
                    void* user_data = nullptr,
                    bool allow_empty = false,
                    void (*prepare_cleanup)(void) = nullptr);

} // namespace inputScreen
```

**`InputScreenData` 默认值** — `min_value = 0.0f`、`max_value = FLT_MAX`、`decimal_places = 0`、
`max_length = 32`、`allow_leading_zeros = false`、`allow_empty = false`、`unit_sections = false`。

### 单位分区（a14）

对于列表键盘（`NumericListFloat`、`NumericListInt`），一个存储值可以按单位保存多个列表，`"mm;…;in;…"`（[jog_unit_lists.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/jog_unit_lists.md)，解析逻辑位于 `esp3d_unit_sections.h`）：

| 字段 | 作用 |
|---|---|
| `unit_sections` | 启用该模式；`default_value` 可保存 `mm;…;in;…`；此时 `unit` 被忽略 |
| `unit_inch` | 首先显示的分区（`true` = in） |
| `unit_mm` / `unit_in` | 编辑各分区时标题中显示的单位（默认 `mm` / `in`） |

- 创建时 `parseUnitSections()` 会拆分该值；没有标记的旧版列表同时适用于两种单位，并在首先显示的分区中编辑。
- 键盘会获得 mm/in 切换键（`customKeyboard::enable_unit_toggle()`，见 [ui_components.md](ui_components.md)）。`on_unit_toggle()` 将正在编辑的文本保留在其所属分区中，显示另一个分区并更新标题 `"<title> (<unit>)"`（`apply_title_text()`）。
- 点击 OK 时，`finalize_unit_sections()` 将每个非空分区校验为数值列表，用 `composeUnitSections()` 重新组合列表，然后检查是否为空以及 `max_length`；`on_ok` 收到完整的 `mm;…;in;…` 字符串。字符串操作由 `try` / `catch` 保护。

### 验证逻辑

```mermaid
flowchart TD
    A([OK 按钮已释放]) --> US{unit_sections?}
    US -- 是 --> USF[finalize_unit_sections\n验证每个部分，重新组合]
    USF -- 有效 --> OK
    USF -- 无效 --> ERR
    US -- 否 --> B{数值类型？}
    B -- 是 --> C[finalize_numeric_input\n规范化边界情况]
    B -- 否 --> D
    C --> D[从 textarea 更新 update_input_buffer]
    D --> E{PIN 模式？\nallow_leading_zeros}
    E -- 是 --> F{length == 0？}
    F -- allow_empty=true --> OK([调用 on_ok 回调])
    F -- 否 --> G{length > max_length？}
    G -- 否 --> OK
    G -- 是 --> ERR([错误提示音\n不转移])
    E -- 否 --> H{length == 0？}
    H -- allow_empty=true --> OK
    H -- 否 --> I{KeyboardType?}
    I -- NumericListFloat --> J[校验分号分隔列表\n浮点值 > 0]
    I -- NumericListInt --> K[校验分号分隔列表\n整数值 > 0]
    I -- Numeric --> L[strtof 解析\n范围检查\n小数位数检查]
    I -- Alphanumeric --> M[仅长度检查]
    J & K & L & M --> N{custom_validator?}
    N -- 是 --> O[调用 custom_validator\n可写副本]
    O -- false --> ERR
    O -- true --> OK
    N -- 否 --> OK
```

### 布局结构

```
┌─────────────────────────────────┐
│         Title (+ unit)          │  medium font, top-center
│  ┌───────────────────────────┐  │
│  │ Textarea (default_value)  │  │  big font for numeric, medium for text/list
│  └───────────────────────────┘  │
│  ┌───────────────────────────┐  │
│  │                           │  │
│  │   Custom Keyboard         │  │  customKeyboard component
│  │   (type-dependent layout) │  │
│  │                           │  │
│  └───────────────────────────┘  │
│   [OK]         [ ]      [Back]  │  VirtualButtonsComponent
└─────────────────────────────────┘
```

---

## 消息框屏幕（`messageBoxScreen`）

### 用途

`messageBoxScreen` 呈现一个全屏覆盖层，带有按类型区分的标题栏、文本内容区域以及最多三个操作按钮。
支持四种对话框类型，每种类型都有各自的颜色编码和按钮布局。

### 对话框类型

| `MessageBoxType` | 标题栏颜色 | 按钮布局 | 典型用途 |
|---|---|---|---|
| `Information` | `accent_active`（蓝色） | 居中：OK | 通知、状态消息 |
| `Confirmation` | `accent_select`（加深） | 左：Yes，右：No | 破坏性操作的防护 |
| `Error` | `accent_alert`（红色）+ 发光轮廓 | 居中：OK | 失败情况 |
| `InformationWithAction` | `accent_active` + 发光轮廓 | 左：Action，中：Middle（可选），右：OK | 换刀、文件操作 |

当 `return_screen == ESP3DScreenType::none` 时，按钮会被完全隐藏——这使得可以显示不可关闭的
进度/状态消息框。

### 公共 API

```cpp
namespace messageBoxScreen {

// Full configuration-driven entry point
void create(const MessageBoxScreenData& data);

// Convenience wrappers
void show_information(ESP3DScreenType return_to, const char* title, const char* content,
                      void (*callback)(void*) = nullptr, void* user_data = nullptr,
                      void (*prepare_cleanup)(void) = nullptr);

void show_confirmation(ESP3DScreenType return_to, const char* title, const char* content,
                       void (*on_yes)(void*), void (*on_no)(void*) = nullptr,
                       void* user_data = nullptr,
                       void (*prepare_cleanup)(void) = nullptr);

void show_error(ESP3DScreenType return_to, const char* title, const char* content,
                void (*callback)(void*) = nullptr, void* user_data = nullptr,
                void (*prepare_cleanup)(void) = nullptr);

} // namespace messageBoxScreen
```

### 布局结构

```
┌──────────────────────────────────┐
│  ╔═══════════ Title ════════════╗ │  accent-coloured title bar (type-dependent)
│  ╚═════════════════════════════╝ │
│                                  │
│                                  │
│          Content text            │  wrapping label, centred, medium font
│                                  │
│                                  │
│  [Action]   [Middle]    [OK]     │  VirtualButtonsComponent (layout varies by type)
└──────────────────────────────────┘
```

## 共享的生命周期模式

两个屏幕都实现了完全相同的基于定时器的生命周期，以确保 LVGL 对象的安全管理。
LVGL 的单线程约束意味着不能从事件回调内部销毁任何 LVGL 对象；所有状态切换都必须通过定时器延迟执行。

`inputScreen::create()` 和 `messageBoxScreen::create()` 都会调用 `ui_manager.beginScreenTransition()`（a14）：调用方屏幕通过延迟定时器被替换，而全局信号则告知屏幕流程之外的代码（关键告警）等待。消息框通过 `registerScreen(message_box, screen, prepareForDestruction)` 进行注册。关键告警本身会在任意屏幕之上打开一个消息框，并使用当前活动屏幕所注册的析构函数（[firmware_status.md](firmware_status.md#critical-alert-criticalalert)）。

### 创建定时器链（含调用方清理）

当模态对话框从某个必须先销毁自身的已有屏幕打开时，会运行一条两级定时器链：

```mermaid
sequenceDiagram
    participant Caller as 调用方界面
    participant IS as inputScreen / messageBoxScreen
    participant LVGL as LVGL 定时器队列

    Caller->>IS: create(data) 并设置 prepare_current_screen_destruction
    IS->>LVGL: lv_timer_create(caller_cleanup_timer_cb, 0ms)
    Note over LVGL: 先退出 LVGL 回调上下文
    LVGL->>IS: caller_cleanup_timer_cb 触发
    IS->>Caller: prepare_current_screen_destruction()
    IS->>LVGL: lv_timer_create(creation_timer_cb, DELAY_MS)
    LVGL->>IS: creation_timer_cb 触发
    IS->>IS: create_now()——构建 LVGL 对象，并向 UIManager 注册
```

当不需要调用方清理时，`create_now()` 会被直接调用，不使用任何定时器。

共享字符串（`shared_title`、`shared_placeholder`、`shared_unit`）会在定时器触发之前完成填充，
从而保证从栈上分配的调用方上下文传入的 `const char*` 指针在整个延迟期间始终有效。

### 关闭定时器链

当用户按下 OK、Yes、No、Action 或 Cancel 时，将执行以下序列：

```mermaid
sequenceDiagram
    participant BTN as 按钮释放回调
    participant IS as inputScreen / messageBoxScreen
    participant LVGL as LVGL 定时器队列
    participant NS as 下一个屏幕

    BTN->>IS: on_ok_release / on_yes_release / on_action_release 等
    IS->>IS: 调用用户回调（on_ok_callback、on_yes_callback……）
    IS->>LVGL: cleanup_timer_cb（0ms）- 保护条件：is_prepared_for_destruction_
    LVGL->>IS: cleanup_timer_cb 触发
    IS->>IS: prepareForDestruction() - 销毁键盘，清空缓冲区
    IS->>LVGL: lv_timer_create(transition_timer_cb, DELAY_MS)
    LVGL->>IS: transition_timer_cb 触发
    IS->>NS: createScreen(return_screen)
    Note over NS: 加载新屏幕，LVGL 删除旧屏幕
    LVGL->>IS: LV_EVENT_DELETE → onScreenDestroy
    IS->>IS: unregisterScreen，删除 GenericScreen 实例
```

**保护标志**用于防止重复执行：`is_prepared_for_destruction_` 阻止任何第二次按钮按下，
而 `cleanup_executed_` 通过 `ESP3D_PREPARE_DESTRUCTION_GUARD` 宏防止 `prepareForDestruction()` 运行两次。

### 状态变量（每个命名空间，静态）

| 变量 | 用途 |
|---|---|
| `transition_timer` | 延迟的屏幕切换定时器 |
| `cleanup_timer` | 在切换之前触发 `prepareForDestruction` |
| `caller_cleanup_timer` | 延迟的调用方屏幕销毁（0 ms） |
| `creation_timer` | 调用方清理之后延迟的 `create_now()` |
| `is_prepared_for_destruction_` | 防止重复清理／迟到的按钮按下 |
| `cleanup_executed_` | 保证 `prepareForDestruction` 的幂等性 |
| `next_screen_target` | 在定时器延迟期间保存目标屏幕类型 |
| `shared_title`、`shared_placeholder`、`shared_unit` | 让字符串数据在定时器间隔期间保持有效 |

---

## 数据流

```mermaid
flowchart LR
    subgraph Caller["调用方界面（例如 settings_list_screen）"]
        C1["构建 InputScreenData /\nMessageBoxScreenData"]
        C2["设置 prepare_current_screen_destruction"]
    end

    subgraph Modal["模态对话框界面"]
        M1["create()"]
        M2["将数据存入 current_data\n将字符串复制到 shared_*"]
        M3["定时器链 → create_now()"]
        M4["构建 LVGL 布局\n向 UIManager 注册"]
        M5["用户输入 / 按下按钮"]
        M6["校验 / 调用回调"]
        M7["定时器链 → createScreen(return_screen)"]
    end

    subgraph Target["返回界面"]
        T1["调用 createScreen()\n加载 LVGL 界面"]
    end

    C1 --> M1
    C2 --> M1
    M1 --> M2 --> M3 --> M4 --> M5 --> M6 --> M7 --> T1
```

---

## LVGL 安全约束

以下规则在两个屏幕中都被强制执行，与项目的
[LVGL 约束](https://github.com/luc-github/ESP3D-X/blob/main/CLAUDE.md)保持一致：

| 规则 | 实现方式 |
|---|---|
| 切勿在事件回调中销毁 LVGL 对象 | 所有销毁操作都通过 `lv_timer_create` 延迟执行 |
| 更新 UI 前先做变更检测 | 所有按钮处理函数都以 `is_prepared_for_destruction_` 作为门控 |
| LVGL 任务中不得阻塞 | 所有定时器均为 0 ms 或 `ESP3D_TRANSITION_SCREEN_DELAY_MS`——没有阻塞等待 |
| 热路径中不做动态分配 | 输入缓冲区使用 `std::string`；键盘每个屏幕只创建一次 |
| 对 `std::string` 分配加以保护 | 在 `validate_input()` 自定义校验器路径中捕获 `std::bad_alloc` |
| 共享字符串存储 | `shared_title`、`shared_placeholder`、`shared_unit` 在定时器间隔期间依然有效，不会产生悬空指针 |
| 使用前先调用 `lv_obj_is_valid()` | 在每次 LVGL 调用之前对 `textarea`、`keyboard`、`container` 进行检查 |

---

## 集成点

### 调用方（使用者）

这两个屏幕由范围广泛的各种应用屏幕调用。关于使用场景，请参阅以下模块
文档：

- **[screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)** —— 整体屏幕层级结构，以及模态
  对话框如何融入导航流程。
- **[screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md)** —— 转场定时器模式与
  `createScreen()` 分发。
- **[Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md)** —— 物理编码器和按键事件如何被路由到
  关闭这些屏幕的虚拟按钮。

主要调用方包括：

| 屏幕 | 使用 `inputScreen` | 使用 `messageBoxScreen` |
|---|---|---|
| `settings_list_screen` | Wi-Fi SSID/密码、BT PIN、服务器地址/端口、点动进给速度、步距 | 重置确认、忘记 Wi-Fi/BT |
| `macros_screen` | 宏描述编辑 | 确认运行 / 全部清除 / 删除 |
| `jog_screen` | 自定义步距值编辑 | — |
| `status_screen` | 进给/主轴倍率值 | — |
| `files_screen`（所有固件变体） | 文件重命名 | 确认删除、确认启动作业 |
| `scan_bt_screen` | BT PIN 输入 | — |
| `wifi_scan_screen` | Wi-Fi 密码输入 | — |
| `change_tool_screen`（所有固件变体） | 刀具偏移探测值 | 忽略 / 探测选择 |

### 依赖项

| 依赖项 | 作用 |
|---|---|
| `GenericScreen`（[screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)） | 基础屏幕、容器、`VirtualButtonsComponent` 工厂 |
| `UIManager`（[ui_style_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md)） | 样式应用、屏幕注册、方向角度 |
| `customKeyboard` | 按键输入、确定/取消事件、PIN 模式 |
| `ESP3DScreenType` | 用于向 `UIManager` 标识已注册屏幕的枚举 |
| `esp3d_log` / `esp3d_log_e` | 诊断输出（详细 / 错误级别） |
| LVGL `lv_timer_*` | 延迟执行，确保安全对象生命周期 |

---

## 用法示例

### 数值输入——仅整数、仅正值

```cpp
inputScreen::show_numeric_input(
    ESP3DScreenType::settings_list,   // return screen
    "Jog feedrate",                   // title
    current_feedrate.c_str(),         // default value
    "mm/min",                         // unit
    [](const char* value, void* ud) { // OK callback
        saveFeedrate(value);
    },
    1.0f,      // min_value
    10000.0f,  // max_value
    0,         // decimal_places → integer mode
    nullptr,   // user_data
    prepareForDestruction  // caller cleanup
);
```

### 数字输入 — 带小数的浮点数

```cpp
inputScreen::show_numeric_input(
    ESP3DScreenType::jog,
    "Step size",
    "0.1",
    "mm",
    onStepSaved,
    0.001f, 100.0f,
    3,       // 3 decimal places
    user_data,
    prepareForDestruction
);
```

### PIN 输入 — 可为空（清除 PIN）

```cpp
inputScreen::show_pin_input(
    ESP3DScreenType::settings_list,
    translationService.translate(ESP3DLabel::bt_pin),
    current_pin.c_str(),
    onPinSaved,
    4,      // pin_length
    nullptr,
    true,   // allow_empty → clearing the PIN means no authentication
    prepareForDestruction
);
```

### 确认对话框

```cpp
messageBoxScreen::show_confirmation(
    ESP3DScreenType::macros,
    translationService.translate(ESP3DLabel::clear_all),
    translationService.translate(ESP3DLabel::clear_all_confirm),
    onConfirmClearAll,   // on_yes
    nullptr,             // on_no (just returns)
    nullptr,
    prepareForDestruction
);
```

### 错误对话框 — 仅需确认

```cpp
messageBoxScreen::show_error(
    ESP3DScreenType::main,
    "Connection failed",
    error_message.c_str()
    // no callback, no prepare_cleanup needed
);
```

### 带操作的提示信息 — 换刀

```cpp
MessageBoxScreenData data(
    "Tool Change",                    // title
    message.c_str(),                  // content
    ESP3DScreenType::none,            // return_screen=none → no auto-dismiss
    onProbeButtonClick,               // action button (left)
    nullptr,                          // middle button (unused)
    onIgnoreButtonClick,              // OK button (right)
    user_data,
    prepareForDestruction,
    &probe_b,                         // action button icon
    nullptr,                          // middle button icon
    onScreenCreatedCallback,          // called after LVGL layout is built
    user_data
);
messageBoxScreen::create(data);
```

---

## 相关文档

- [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) — 完整的 UI 屏幕层级结构，`GenericScreen`、
  `UIManager`、`VirtualButtonsComponent`。
- [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) — 基于定时器的转场模式
  （`ESP3D_TRANSITION_START`、`ESP3D_CLEANUP_TIMER_BODY` 宏）。
- [Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) — 硬件按钮 / 编码器 / 触摸如何路由到虚拟
  按钮。
- [ui_style_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) — `ThemeStyles`、`applyLabelStyle`、
  `applyTextareaInputStyle`、颜色标记（colour token）。
- [theme_palette.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) — 消息框标题栏中使用的 `accent_active`、`accent_alert`、
  `accent_select`、`accent_action` 标记值。
- [features_ui.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/features_ui.md) — 哪些 SKU 提供哪些输入/对话框流程。
