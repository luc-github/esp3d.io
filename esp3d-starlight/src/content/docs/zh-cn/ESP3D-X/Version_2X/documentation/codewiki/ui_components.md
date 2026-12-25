---
title: "UI 组件模块"
---

# UI 组件模块

## 简介

`ui_components` 模块（`main/display/components/`）提供了可复用、自包含的 LVGL 控件构建模块，支撑着 Pibot CNC Pendant 固件中的每一个屏幕。该模块避免了逐屏重复导航与输入逻辑，而是将六种不同的组件类型统一到一致的生命周期与编码器处理约定之下。

**主要使用者：** [`common_screens`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)、`cnc_shared` 屏幕（点动、状态、宏、设置），以及固件专用屏幕（FluidNC、grbl、grblHAL）。  
**主要依赖：** [`ui_core`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md)（`UIManager`、`ThemeStyles`、主题令牌）、Core Platform（FreeRTOS、LVGL），以及 [`Input_system`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md)（硬件编码器/按键事件）。

> ⚠️ **LVGL 线程约束：** 所有组件方法都必须在 Core 1（LVGL 任务）上调用。唯一的例外是 `RotaryBaseComponent::handleEncoderEvent()`，它使用 FreeRTOS 互斥量安全地在 ISR 中累积编码器步进，然后再将它们分发到 LVGL 任务上。

---

## 架构概述

```mermaid
graph TD
    subgraph ui_components["ui_components（main/display/components/）"]
        RBC["RotaryBaseComponent\n（抽象基类）"]
        CMC["CircularMenuComponent"]
        LMC["ListMenuComponent"]
        PC["PanelComponent"]
        VBC["VirtualButtonsComponent"]
        CKC["customKeyboard\n（命名空间）"]

        RBC -->|继承| CMC
        RBC -->|继承| LMC
        RBC -->|继承| PC
    end

    subgraph ui_core["ui_core"]
        UM["UIManager\n（ui_manager 全局）"]
        TS["ThemeStyles\napplyTextareaCursorStyle()"]
    end

    subgraph input["输入系统（BSP）"]
        ENC["硬件编码器\nLV_EVENT_KEY / CONTROL_FAMILY_ENCODER"]
        BTN["硬件按钮\nLV_EVENT_KEY"]
        SWT["硬件开关\nLV_EVENT_SWITCH_*"]
        POT["电位器\nADC 值"]
    end

    subgraph screens["屏幕图层"]
        CS["通用屏幕"]
        CNC["CNC 专用屏幕"]
    end

    CMC --> UM
    LMC --> UM
    PC  --> UM
    VBC --> UM
    CKC --> TS

    ENC --> RBC
    BTN --> VBC
    SWT --> VBC
    POT --> VBC

    CS  --> CMC
    CS  --> LMC
    CS  --> PC
    CS  --> VBC
    CS  --> CKC
    CNC --> CMC
    CNC --> LMC
    CNC --> PC
    CNC --> VBC
```

---

## 组件层级结构

```mermaid
classDiagram
    class RotaryBaseComponent {
        <<abstract>>
        -lv_obj_t* parent_
        -ESP3DScreenType screen_id_
        -SemaphoreHandle_t mutex_
        -int32_t accumulated_steps_
        -int64_t last_event_time_
        -int64_t debounce_threshold_
        +handleEncoderEvent(lv_event_t*) void
        +setDebounceThreshold(int64_t) void
        +setAccumulationLimits(int32_t, int32_t) void
        #processEncoderStep(int32_t, int32_t, int32_t)* void
        #onEncoderProcessingStart(int32_t, int32_t) void
        #onEncoderProcessingEnd(int32_t, int32_t) void
    }

    class CircularMenuComponent {
        -CircularMenuData data_
        -int32_t orientation_
        -uint8_t encoder_enabled_index_
        -MenuMemory[] menu_memories_$
        +CircularMenuComponent(lv_obj_t*, ESP3DScreenType, circular_menu_conf_t&, int32_t)
        +updateOrientation(int32_t) void
        +updateThemeColor() void
        +simulate_click(int32_t) void
        +releaseSection(int32_t) void
        +get_current_section() int32_t
        +enableEncoderFor(uint8_t) void
        +update_section_icon(int32_t, lv_image_dsc_t*) void
        +updateSectionTranslatableText(int32_t, ESP3DLabel) void
        +updateTranslations() void
        +countEnabledSections() uint32_t
        +getVisualIndex(int32_t) int32_t
        +showMenu() void
        +prepareForDestruction() void
        #processEncoderStep(int32_t, int32_t, int32_t) void
    }

    class ListMenuComponent {
        -lv_obj_t* list_container_
        -lv_obj_t* main_container_
        -const void* item_list_
        -uint32_t item_count_
        -int32_t selected_index_
        -list_node_t* head_
        -list_node_t* tail_
        -uint32_t visible_lines_
        +move_to_index(int32_t) void
        +move_up() void
        +move_down() void
        +get_selected_index() int32_t
        +updateItemList(const void*, uint32_t, uint32_t) bool
        +refresh_visible_items() void
        +refresh_single_item(int32_t) void
        +forceFooterDisplay(bool) void
        +setFooterActionZoneEnabled(bool, uint32_t) void
        +setEncoderInterceptCallback(cb, void*) void
        +prepareForDestruction() void
        #processEncoderStep(int32_t, int32_t, int32_t) void
    }

    class PanelComponent {
        -PanelItem[] items_
        -int32_t focused_item_id_
        -uint8_t encoder_mode_
        -panel_callback_t global_callback_
        +addItem(lv_obj_t*, vector~string~, bool) int32_t
        +removeItem(int32_t) bool
        +disableItem(int32_t, bool) bool
        +setFocusedItem(int32_t) bool
        +getFocusedItem() int32_t
        +getCurrentValue(int32_t) string
        +updateItemText(int32_t, string) bool
        +enableEncoderFor(uint8_t) void
        +activateItem(int32_t) bool
        +prepareForDestruction() void
        #processEncoderStep(int32_t, int32_t, int32_t) void
    }

    class VirtualButtonsComponent {
        -lv_obj_t* buttons_[BUTTONS_NB]
        -lv_obj_t* icons_[BUTTONS_NB]
        -virtual_button_conf_t configs_[BUTTONS_NB]
        -int32_t orientation_
        +update_button(int32_t, lv_image_dsc_t*, bool) void
        +show_button(int32_t, bool) void
        +simulate_click(int32_t) void
        +updateOrientation(int32_t) void
        +updateThemeColor() void
        +attachSwitchEmulation(lv_obj_t*, uint32_t, bool)$ void
        +emitEncoderStep(int32_t)$ void
        +resetEncoderSteps()$ bool
        +getSwitchPosition()$ uint32_t
        +getPotValue()$ uint32_t
        +prepareForDestruction() void
    }

    class customKeyboard {
        <<namespace>>
        +create(KeyboardConfig&) lv_obj_t*
        +set_type(lv_obj_t*, KeyboardType) void
        +set_textarea(lv_obj_t*, lv_obj_t*) void
        +get_type(lv_obj_t*) KeyboardType
        +destroy(lv_obj_t*) void
        +finalize_numeric_input(lv_obj_t*, bool) void
    }

    RotaryBaseComponent <|-- CircularMenuComponent
    RotaryBaseComponent <|-- ListMenuComponent
    RotaryBaseComponent <|-- PanelComponent
```

---

## 组件

### 1. RotaryBaseComponent

**文件：** `main/display/components/rotary_base_component.h`

所有编码器驱动组件所构建的抽象基础。它使用 FreeRTOS 互斥量安全地处理 ISR 到 LVGL 任务的边界，以可配置的消抖方式累积快速的编码器步进，并通过纯虚函数 `processEncoderStep()` 以受控的批次进行分发。

**主要职责：**
- 来自编码器 ISR 事件的线程安全步进累积（`handleEncoderEvent`）
- 消抖过滤（可配置阈值，默认值针对手持控制器硬件调优）
- 批次分发：调用 `onEncoderProcessingStart` → 每步调用 `processEncoderStep` → `onEncoderProcessingEnd`
- 存储 `screen_id_`，以便派生类可以持久化每个屏幕的状态

**派生类的设计约定：**

| 方法 | 必需 | 用途 |
|---|---|---|
| `processEncoderStep(direction, step_number, total_steps)` | **是** | 处理一个编码器步进 |
| `onEncoderProcessingStart(direction, total_steps)` | 否 | 批次前的界面准备（例如抑制动画） |
| `onEncoderProcessingEnd(direction, total_steps)` | 否 | 批次后的收尾（例如持久化状态） |

**编码器事件分发流程：**

```mermaid
sequenceDiagram
    participant ISR as 编码器 ISR（核心 0）
    participant RBC as RotaryBaseComponent
    participant Derived as 派生组件
    participant LVGL as LVGL（核心 1）

    ISR->>RBC: handleEncoderEvent(e)
    RBC->>RBC: 获取互斥锁
    RBC->>RBC: 累加步数（含去抖动）
    RBC->>RBC: 释放互斥锁
    RBC->>RBC: processAccumulatedSteps()
    RBC->>Derived: onEncoderProcessingStart(direction, total)
    loop 遍历每个累加的步数
        RBC->>Derived: processEncoderStep(direction, step_n, total)
        Derived->>LVGL: 更新 UI 对象
    end
    RBC->>Derived: onEncoderProcessingEnd(direction, total)
```

---

### 2. CircularMenuComponent

**文件：** `main/display/components/circular_menu_component.h`

在圆形画布上渲染的径向分区菜单。各分区沿圆环均匀分布；高亮弧段与中心标签指示当前选中项。既支持硬件编码器导航，也支持——在未设置 `ESP3D_HARDWARE_ENCODER_FEATURE` 时——供仅支持触摸的开发板使用的角度拖拽手柄。

**配置宏：**

| 宏 | 描述 |
|---|---|
| `TRANSLATABLE_SECTION(icon, label, press_cb, release_cb, lockable)` | 使用 `ESP3DLabel` 翻译的分区 |
| `RAW_TEXT_SECTION(icon, text, press_cb, release_cb, lockable)` | 使用原始字符串标签的分区 |
| `TRANSLATABLE_CUSTOM_SECTION(...)` | 可翻译分区，带自定义颜色和颜色模式 |
| `RAW_TEXT_CUSTOM_SECTION(...)` | 原始文本分区，带自定义颜色和颜色模式 |

**关键类型：**

```c
// Single section descriptor
typedef struct {
    UIItemType       type;                // Image | Hidden
    const void      *img_path;            // lv_image_dsc_t pointer
    TextType         text_type;           // Translatable | Raw
    ESP3DLabel       translatable_label;
    std::string      raw_text;
    void (*on_press)(int32_t section_id);
    void (*on_release)(int32_t section_id, uint32_t duration_ms);
    bool             isLockable;
    uint32_t         color;               // RGB
    MenuColorType    color_mode;          // Theme | CustomDarker
    bool             enabled;             // v2.1: runtime enable/disable
} circular_menu_section_conf_t;
```

**分区启用/禁用（v2.1）：** `enabled` 字段会在可视化布局中隐藏某个分区，但不会将其从配置数组中移除。使用 `countEnabledSections()` 获取可视化数量，使用 `getVisualIndex(section_id)` 将配置索引映射到其可视化布局位置。

**分区记忆：** 每个 `ESP3DScreenType` 的最后活动分区都保存在静态的 `menu_memories_` 向量中，因此返回某个屏幕时会自动恢复之前的选择。

**颜色模式：**

| `MenuColorType` | 正常状态 | 按下状态 |
|---|---|---|
| `Theme` | `ESP3D_MENU_ICON_COLOR`（主题标记） | 更浅的主题色调 |
| `CustomDarker` | `color` 字段 | `color` 字段的更深色调 |

**分区生命周期：**

```mermaid
stateDiagram-v2
    [*] --> Idle: showMenu()
    Idle --> Pressed: on_press 回调
    Pressed --> Released: on_release 回调
    Released --> Idle
    Idle --> NextSection: 编码器步进 / 拖动
    NextSection --> Idle
    Idle --> Disabled: update_section_type(Hidden)\n或 enabled=false
    Disabled --> Idle: update_section_type(Image)\n或 enabled=true
```

**编码器索引模式：**

| `encoder_enabled_index_` | 行为 |
|---|---|
| `ESP3D_MENU_SELECTION (0)` | 编码器在各分区之间旋转切换选择 |
| 其他索引 | 编码器通过 `on_encoder_event` 回调发送值编辑事件 |

**中心圆盘 = OK（a14）：** 中心圆盘（`data_.center_disk`）可点击。一次点击会按下并释放当前选中的分区，与 OK 按钮完全一致（`onCenterDiskEvent()` → `simulate_click()` / `releaseSection()`）。释放始终作用于被按下的那个分区，即使期间选择已经改变。当没有选中分区或该操作不被允许时，点击会被忽略，并且会移除圆盘的按下状态。只有圆盘可点击，中心环不可点击，因此仅触摸模式下的拖动手柄所在的环带保持空闲。

**按下反馈（a14）：** 当某个分区处于按下状态时（触摸其图标、中心圆盘或 OK 按钮），`setPressedFeedback()` 会将选择扇区（`inner_arc`）和中心圆盘向黑色变暗 30 %（`CIRCULAR_MENU_PRESSED_DARKEN`）。较暗的颜色在按下时根据当前填充色计算得出，并作为 `LV_STATE_PRESSED` 局部样式设置，因此适用于所有主题以及各分区自定义的颜色。无法使用 LVGL 的颜色滤镜：每块开发板的 `lv_conf.h` 中 `LV_USE_COLOR_FILTER` 均为 0（见 [ui_style_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md)）。

**选择区域的几何布局（a14）：** 选中扇区的填充在两侧留出相同的间隙（外边框、中心环），且与环 / 中心圆盘之间的间隙相等，因此三个间隙在构造上完全一致（这取代了原先按分辨率调整 `ESP3D_CIRCULAR_MENU_ARC_WIDTH_TRIM` 的做法）。第二个发光弧（`data_.inner_glow`）绘制在中心环之上，并通过 `syncInnerGlow()` 镜像外圈发光效果（角度、不透明度、颜色），使选中的扇区在两条边缘上都有描边。

**仅触摸的拖拽手柄（无硬件编码器）：** 当未定义 `ESP3D_HARDWARE_ENCODER_FEATURE` 时，会在环的中心附近渲染一个拖拽手柄。在选择模式下，手柄跟随手指的绝对角度，并直接选中该角度所在的扇区弧段（`getSectionAtAngle()`）。在数值编辑子模式下，它回退为通过 `processEncoderStep()` 进行的相对增量步进。

---

### 3. ListMenuComponent

**文件：** `main/display/components/list_menu_component.h`

一个可垂直滚动的列表，由一个极简的链表虚拟渲染器支撑。只有可见的行会被实例化为 LVGL 对象（`list_node_t`）；滚动时通过 `add_node` / `remove_head` / `remove_tail` 复用节点，从而在资源受限的 ESP32 堆内存上保持内存效率。

**虚拟渲染窗口：**

```mermaid
graph LR
    head["head_\n(list_node_t*)"] --> N0["节点 0\ncontainer\nitem_idx = top_index_"]
    N0 --> N1["节点 1\ncontainer\nitem_idx"]
    N1 --> Ndots["… visible_lines_ 节点 …"]
    Ndots --> tail["tail_\n(list_node_t*)"]
```

**布局区域：**

```
┌──────────────────────────────────┐
│  ▲   Title Text                  │  ← title_container_  (optional UP button)
├──────────────────────────────────┤
│  Item 0   (selected highlight)   │
│  Item 1                          │  ← list_container_   (visible_lines_ nodes)
│  Item N                          │
├──────────────────────────────────┤
│  [action zone]        ▼          │  ← footer_container_ (optional)
└──────────────────────────────────┘
```

**显示与点击回调：**

```c
// Renders one item into a list node container
void (*display_cb)(lv_obj_t *node_container,
                   const void *item, void *user_data, void *extra);

// Called when an item is clicked / confirmed
void (*click_cb)(const void *item, void *user_data, void *extra);
```

**编码器拦截：** 可选的 `encoder_intercept_cb_t` 可以在默认的上移/下移逻辑运行之前捕获编码器步进，从而实现重排序模式（在宏屏幕中使用）。

**页脚模式：**

| API | 效果 |
|---|---|
| `forceFooterDisplay(true)` | 即使列表能放在一页内也显示页脚 |
| `update_footer_text(text)` | 在页脚中设置操作符号/标签 |
| `setFooterActionZoneEnabled(true, n)` | 分割页脚：左侧可点击操作区 + 右侧 DOWN 箭头；当 n ≥ 2 时接入开关仿真 |

---

### 4. PanelComponent

**文件：** `main/display/components/panel_component.h`

一个由任意 LVGL 对象（`PanelItem`）组成的面板，编码器可以在其中导航和编辑。与列表不同，各项由父屏幕手动布局；该组件只管理焦点、数值循环以及两种编码器模式。

**编码器模式：**

| 常量 | 值 | 编码器行为 |
|---|---|---|
| `PANEL_NAVIGATION_MODE` | 0 | 在各项之间移动焦点 |
| `PANEL_EDITING_MODE` | 1 | 循环聚焦项的数值列表 |

**统一回调：**

```c
typedef void (*panel_callback_t)(
    int32_t           item_id,
    PanelCallbackType type,    // ON_CHANGE | ON_FOCUS | ON_ACTIVE | ON_STANDBY
    const std::string &value,  // current raw value (populated for ON_CHANGE only)
    int32_t           direction
);
```

**条目状态机：**

```mermaid
stateDiagram-v2
    [*] --> Unfocused: addItem()
    Unfocused --> Focused: navigateToNextItem()\n或 setFocusedItem()
    note right of Focused: 触发 ON_FOCUS 回调
    Focused --> Active: enableEncoderFor(EDITING_MODE)\n或 activateItem()
    note right of Active: 触发 ON_ACTIVE 回调
    Active --> Active: processEncoderStep() 循环切换数值
    note right of Active: 每步触发一次 ON_CHANGE 回调
    Active --> Focused: enableEncoderFor(NAVIGATION_MODE)
    note right of Focused: 触发 ON_STANDBY 回调
    Focused --> Disabled: disableItem(true)
    Disabled --> Unfocused: disableItem(false)
```

**a14 变更：**

- `setFocusedItem(item_id, silent = false)`：`silent = true` 会跳过焦点变更提示音。屏幕在创建时恢复焦点会使用它（在 `addItem()` 自动聚焦第一个条目之后），例如点动屏幕、探针屏幕。
- 上次渲染的焦点和模式（`last_rendered_focus_id_`、`last_rendered_mode_`）是每实例成员。它们以前是函数级 `static` 值，由所有面板共享；由于每个面板的条目 id 都从 0 开始，新面板的首次焦点渲染可能被跳过。
- 重新启用条目时会重新应用其当前样式（默认、聚焦或激活）。禁用时曾强制将标签设为禁用颜色，且在焦点变化之前没有任何机制恢复它。
- 如果焦点丢失（例如所有条目被一次性禁用），导航会回退到第一个启用的条目，因此编码器可以恢复而不是失效。

---

### 5. VirtualButtonsComponent

**文件：** `main/display/components/virtual_buttons_component.h`

渲染 `BUTTONS_NB` 个屏幕按钮（在 `board_config.h` 中按开发板定义），与对应的硬件按钮一一镜像。同时充当低端开发板上缺失的硬件功能的纯触摸仿真的入口。

**配置宏：**

| 宏 | 位置 | 硬件按钮 ID |
|---|---|---|
| `BUTTON_1(icon, press_cb, release_cb, lockable)` | 左（`ESP3D_BOTTOM_BUTTON_POSITION_LEFT`） | 0 |
| `BUTTON_2(icon, press_cb, release_cb, lockable)` | 中（`ESP3D_BOTTOM_BUTTON_POSITION_CENTER`） | 1 |
| `BUTTON_3(icon, press_cb, release_cb, lockable)` | 右（`ESP3D_BOTTOM_BUTTON_POSITION_RIGHT`） | 2 |
| `BUTTON_1_OK(press_cb, release_cb)` | 左 | 0 — 已预连 OK 图标 |
| `BUTTON_x_EMPTY()` | 任意 | -1（无硬件映射） |

**颜色模式：**

| `ButtonColorType` | 说明 |
|---|---|
| `Theme` | 使用 `ESP3D_MENU_ICON_COLOR` 主题标记 |
| `CustomDarker` | 自定义 RGB；按下 = 更暗的色调 |
| `CustomFilled` | 自定义 RGB，带填充背景 |

**纯触摸仿真静态辅助方法：**

| 方法 | 用途 |
|---|---|
| `attachSwitchEmulation(target, cycle_count, affordance)` | 让任意 LVGL 对象通过点击循环切换虚拟开关。当设置了 `ESP3D_HARDWARE_SWITCH_FEATURE` 时为空操作。 |
| `emitEncoderStep(steps)` | 注入合成的编码器步进事件——供纯触摸硬件上的数值编辑屏幕使用 |
| `resetEncoderSteps()` | 重置累计步进计数器 |
| `getSwitchPosition()` | 返回当前开关位置（硬件或仿真） |
| `getPotValue()` | 返回当前电位器 ADC 值（硬件或仿真） |

**硬件按钮事件流程：**

```mermaid
sequenceDiagram
    participant HW as 硬件按钮（BSP）
    participant VBC as VirtualButtonsComponent
    participant Screen as 父屏幕

    HW->>VBC: LV_EVENT_KEY（hardware_button_safe_handler）
    VBC->>VBC: 检查 is_prepared_for_destruction_
    VBC->>VBC: 检查 isActionAllowed(btn_idx)
    VBC->>VBC: applyPressedState(btn_idx)
    VBC->>Screen: configs_[n].on_press(btn_idx, user_data)
    note over VBC: 在释放事件时 ...
    VBC->>VBC: applyNormalState(btn_idx)
    VBC->>Screen: configs_[n].on_release(btn_idx, duration_ms, user_data)
```

---

### 6. customKeyboard（命名空间）

**文件：** `main/display/components/custom_keyboard_component.h/.cpp`

一个无状态的工厂命名空间，用于创建与目标 `lv_textarea` 关联的 LVGL `lv_buttonmatrix` 键盘。键盘数据（类型、回调、textarea 引用）以内部 `KeyboardData` 结构体的形式存储在 buttonmatrix 的 `user_data` 中。

**`KeyboardConfig` — 创建参数：**

```cpp
struct KeyboardConfig {
    lv_obj_t*    parent;               // Parent container for keyboard
    lv_obj_t*    textarea;             // Target textarea to write to
    KeyboardType initial_type;         // Initial keyboard layout
    on_ok_cb_t   on_ok;               // Reserved (OK handled by physical button)
    on_cancel_cb_t on_cancel;         // Reserved (Cancel handled by physical button)
    void*        user_data;
    bool         allow_leading_zeros;  // true = PIN mode (preserve "0042" as-is)
};
```

**键盘类型：**

| `KeyboardType` | 行数 | 说明 |
|---|---|---|
| `NumericIntPos` | 4 | 0–9、退格、光标方向键 |
| `NumericFloatNeg` | 4 | 0–9、`.`、`-`、退格、光标方向键 |
| `NumericListFloat` | 4 | 0–9、`.`、`;` 列表分隔符、退格、光标方向键 |
| `NumericListInt` | 4 | 0–9、`;` 列表分隔符、退格、光标方向键 |

**mm/in 切换键（a14）：** `enable_unit_toggle(keyboard, inch, cb, user_data)` 将列表键盘（仅 `NumericListFloat` 或 `NumericListInt`）切换为在退格键旁带有 `mm` / `in` 键的布局。该键的标签是要切换到的单位（当前编辑的单位显示在标题中）。按下该键会交换标签，然后调用 `cb(inch, user_data)`，由它交换 textarea 的内容；该键绝不会插入文本。该键是系统按钮。在 `lv_buttonmatrix_set_ctrl_map()` 之后需要重新标记系统按钮，因为该调用会重置每个按钮的标志位。`input_screen` 使用它来处理按单位的点动步长 / 进给速度列表（[jog_unit_lists.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/jog_unit_lists.md)）。
| `AlphanumericABC` | 5 | A–Z 大写 + `[abc]` + `[1#]` 切换 |
| `Alphanumericabc` | 5 | a–z 小写 + `[ABC]` + `[1#]` 切换 |
| `AlphanumericNum` | 5 | 0–9 + 符号 + 返回字母切换（记住上次的字母模式） |

**键盘类型状态机：**

```mermaid
stateDiagram-v2
    [*] --> ABC: initial_type=AlphanumericABC
    [*] --> abc: initial_type=Alphanumericabc
    [*] --> Num: initial_type=AlphanumericNum
    [*] --> IntPos: initial_type=NumericIntPos
    [*] --> FloatNeg: initial_type=NumericFloatNeg
    [*] --> ListFloat: initial_type=NumericListFloat
    [*] --> ListInt: initial_type=NumericListInt

    ABC --> abc: "[abc]" 已按下
    abc --> ABC: "[ABC]" 已按下
    ABC --> Num: "[1#]" 已按下\nlast_letter_mode = ABC
    abc --> Num: "[1#]" 已按下\nlast_letter_mode = abc
    Num --> ABC: "[ABC]" 已按下
    Num --> abc: 已按下"[abc]"
```

**按钮视觉类别：**

| 类别 | 背景 | 文字颜色 | 应用时机 |
|---|---|---|---|
| 普通字符 | `ESP3D_SCREEN_BACKGROUND_COLOR`（深色） | `ESP3D_SCREEN_BACKGROUND_TEXT_COLOR`（浅色） | 默认状态 |
| 系统按钮 | `ESP3D_SCREEN_BACKGROUND_TEXT_COLOR`（浅色） | `ESP3D_SCREEN_BACKGROUND_COLOR`（深色） | 退格、方向键、`ABC`、`abc`、`1#`、空格、`;`、`mm`、`in` |
| 按下（任意） | `ESP3D_ACCENT_SELECT_COLOR` | 浅色 | `LV_STATE_PRESSED` |

**数字输入校验（`validate_numeric_input`）—— 每次按键后按顺序应用的规则：**

1. 输入为空 → `"0"`（除非处于 PIN 模式 / `allow_leading_zeros`）
2. 移除重复的小数点（保留第一个）
3. 以 `.` 开头 → 在前面加上 `"0"`（例如 `"."` → `"0."`）
4. 以 `"-."` 开头 → 改为 `"-0."`
5. 去掉前导零，除非其前面有 `.` 或处于 PIN 模式（例如 `"01"` → `"1"`，`"0.5"` 保持不变）
6. 单独的 `"-"` → `"-0"`

**`finalize_numeric_input(textarea, allow_leading_zeros)` —— 在按下 OK 时对边界情况做规范化处理：**

| 输入 | 输出 |
|---|---|
| `""`、`"."`、`"-."` | `"0"` |
| `"-0"`、`"-0."`、`"0."` | `"0"` |
| `"-0.000…"`（全为零，负数） | `"0"` |
| `"123."`（末尾带小数点） | `"123"` |
| PIN 模式下的任意值（`allow_leading_zeros=true`） | 不变 |

---

## 数据流：从编码器事件到界面更新

```mermaid
flowchart TD
    A["BSP 编码器中断服务程序\n(核心 0)"] -->|"LV_EVENT_KEY\n(CONTROL_FAMILY_ENCODER)"| B

    subgraph Core1["LVGL 任务 - 核心 1"]
        B["RotaryBaseComponent\n::handleEncoderEvent()"]
        B -->|"获取互斥锁\n累加步数\n释放互斥锁"| C
        C["processAccumulatedSteps()"]
        C --> D{活动组件\n编码器模式}
        D -->|"CircularMenu\n选择模式"| E["navigateToNextSection()\n高亮弧线 + 中心文字"]
        D -->|"Panel\n编辑模式"| F["editCurrentItem()\n循环取值列表"]
        D -->|"List\n导航"| G["move_up() / move_down()\n滑动虚拟窗口"]
        E --> H["LVGL 渲染失效"]
        F --> H
        G --> H
    end

    H -->|"下一个刷新周期"| I["显示驱动\n(SPI / RGB / I80)"]
```

---

## 生命周期与销毁安全

所有组件都采用两阶段销毁模式，以防止在 LVGL 事件回调中出现释放后使用（use-after-free）的问题：

```mermaid
sequenceDiagram
    participant Screen as 父屏幕
    participant Comp as 组件
    participant LVGL as LVGL

    Screen->>Comp: prepareForDestruction()
    Comp->>Comp: is_prepared_for_destruction_ = true
    note over Comp: 所有事件回调现在都会检查此标志并提前返回
    Screen->>LVGL: cleanup_timer_cb 触发（定时器安全）
    LVGL->>Comp: ~Destructor()
    Comp->>LVGL: lv_obj_del(container)
    Comp->>Comp: 释放已分配的内存\n（段、节点、项等）
```

> ⚠️ **切勿在 LVGL 事件回调中直接销毁组件对象。** 始终使用 `cleanup_timer_cb` —— 参见 [`screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md)，其中给出了所有屏幕采用的标准模式。

`is_valid_` 标志用于防止在构造函数抛出异常时（例如堆内存碎片导致分配失败）对仅部分构造完成的组件进行操作。

---

## 集成模式：一个屏幕上的多个组件

```mermaid
graph TD
    subgraph Screen["示例 CNC 界面 - 核心 1"]
        create["create()"] --> CM["CircularMenuComponent\n主导航环"]
        create --> VB["VirtualButtonsComponent\n3 个物理按键"]
        create --> KB["customKeyboard::create()\n按需显示为输入覆盖层"]

        CM  -->|on_press / on_release 回调| SH["界面处理器\nsimulate_click / releaseSection"]
        VB  -->|on_press / on_release 回调| SH2["界面处理器\n动作分发"]
        KB  -->|LV_EVENT_CLICKED（buttonmatrix）| TA["lv_textarea（已关联）"]

        SH  --> VAL["ESP3DValues 更新\n（可观察系统）"]
        SH2 --> VAL
        VAL --> SUB["订阅者回调\n→ 值变化时刷新 UI"]
    end
```

---

## 交叉参考

| 主题 | 文档 |
|---|---|
| 屏幕创建、注册与导航概述 | [`screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) |
| 基于定时器的安全屏幕切换 | [`screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) |
| 硬件编码器 / 按钮 / 开关 / 电位器 BSP | [`Input_system.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) |
| 主题标记、`ThemeStyles`、`apply*` 样式函数 | [`ui_style_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) |
| 主题颜色标记（`ESP3D_*` 常量、26 个语义标记） | [`theme_palette.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) |
| 组件加载的图片与字体资源 | [`development.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) |
| `UIManager`、`ESP3DXUi`、显示驱动集成 | [`display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) |
