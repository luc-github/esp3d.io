---
title: "屏幕基础架构"
---

# 屏幕基础架构

## 简介

`screen_base_infrastructure` 模块定义了三个基础类，ESP3D-TFT UI 系统中的每个 LVGL
屏幕都构建在这些类之上：

| 类 | 头文件 | 作用 |
|---|---|---|
| `GenericScreen` | `main/display/screens/generic_screen.h` | 根基类 —— LVGL 屏幕 + 可旋转容器 + 虚拟按键条 |
| `CircularMenuScreen` | `main/display/screens/circular_menu_screen.h` | 在 `GenericScreen` 基础上扩展出径向分区选择器组件 |
| `ListMenuScreen` | `main/display/screens/list_menu_screen.h` | 在 `GenericScreen` 基础上扩展出可滚动列表导航组件 |

项目中所有具体屏幕都继承自这三个类之一。该基础架构负责处理 LVGL 对象所有权、方向旋转、主题与语言回调、
虚拟按键管理、安全的两阶段销毁以及转场保护 —— 因此各个屏幕只需实现自身的内容逻辑。

---

## 架构概述

### 类层次结构

```mermaid
classDiagram
    class GenericScreen {
        -lv_obj_t* screen_
        -lv_obj_t* container_
        -VirtualButtonsComponent* virtual_buttons_
        -bool is_valid_
        -bool is_prepared_for_destruction_
        -int32_t orientation_
        -ComponentType component_type_
        +static bool transition_in_progress_
        +static ESP3DScreenType host_screen_static_
        +prepareForDestruction()
        +rotateContainer(angle)
        +isValid() bool
        +getScreen() lv_obj_t*
        +getContainer() lv_obj_t*
        +getVirtualButtons() VirtualButtonsComponent*
        +updateButtonsStyles()
        +getHostScreen()$ ESP3DScreenType
    }

    class CircularMenuScreen {
        -CircularMenuComponent* circular_menu_
        -bool is_prepared_for_destruction_screen_
        +getCircularMenu() CircularMenuComponent*
        +showMenu()
        +prepareForDestruction()
    }

    class ListMenuScreen {
        -ListMenuComponent* list_menu_
        -bool is_prepared_for_destruction_screen_
        +getListMenu() ListMenuComponent*
        +prepareForDestruction()
    }

    class VirtualButtonsComponent {
        +update_button(idx, img, enabled)
        +show_button(idx, show)
        +simulate_click(idx)
        +updateOrientation(angle)
        +updateButtonsStyles(force)
        +prepareForDestruction()
        +isValid() bool
    }

    class CircularMenuComponent {
        +showMenu()
        +simulate_click(section_id)
        +releaseSection(section_id)
        +navigateToNextSection(direction)
        +update_section_icon(id, img)
        +update_section_color_and_mode(id, color, mode)
        +enableEncoderFor(index)
        +prepareForDestruction()
        +isValid() bool
    }

    class ListMenuComponent {
        +move_to_index(idx)
        +move_up()
        +move_down()
        +updateItemList(items, count, size)
        +refresh_visible_items()
        +setFooterActionZoneEnabled(enabled, count)
        +setEncoderInterceptCallback(cb, data)
        +prepareForDestruction()
        +isValid() bool
    }

    class RotaryBaseComponent {
        <<abstract>>
        +processEncoderStep(direction, step, total)*
    }

    GenericScreen <|-- CircularMenuScreen
    GenericScreen <|-- ListMenuScreen
    GenericScreen *-- VirtualButtonsComponent
    CircularMenuScreen *-- CircularMenuComponent
    ListMenuScreen *-- ListMenuComponent
    RotaryBaseComponent <|-- CircularMenuComponent
    RotaryBaseComponent <|-- ListMenuComponent
```

### 模块在 UI 框架中的位置

本模块位于 `UI_Framework_&_Screens` 的结构底层。所有其他屏幕模块都向上依赖它；本模块中
没有任何内容依赖具体的屏幕。

```mermaid
graph TD
    UI[UI 框架与界面]
    UC[ui_core\nUIManager · resources · snapshot]
    COMP[ui_components\nVirtualButtonsComponent\nCircularMenuComponent · ListMenuComponent]
    CS[common_screens]
    SBI["screen_base_infrastructure ← 本模块"]
    MODAL[modal_dialog_screens]
    NET[network_scan_screens]
    SET[settings_selection_screens]
    CONN[connection_status_screen]
    SYS[system_lifecycle_screens]
    CNC[cnc_shared]
    FW[固件模块\nfluidnc · grbl · grblhal]

    UI --> UC
    UI --> COMP
    UI --> CS
    CS --> SBI
    CS --> MODAL
    CS --> NET
    CS --> SET
    CS --> CONN
    CS --> SYS
    UI --> CNC
    CNC --> FW

    SBI -.->|底座用于| MODAL
    SBI -.->|底座用于| NET
    SBI -.->|底座用于| SET
    SBI -.->|底座用于| CONN
    SBI -.->|底座用于| SYS
    SBI -.->|底座用于| CNC
    SBI -.->|底座用于| FW

    style SBI fill:#d4edda,stroke:#155724
```

### 组件归属关系图

```mermaid
graph LR
    GS[GenericScreen] -->|创建并拥有| SCR[lv_obj_t screen_]
    GS -->|创建并拥有| CNT[lv_obj_t container_]
    GS -->|创建并拥有| VBC[VirtualButtonsComponent]

    CMS[CircularMenuScreen] -->|继承| GS
    CMS -->|创建并拥有| CMC[CircularMenuComponent]

    LMS[ListMenuScreen] -->|继承| GS
    LMS -->|创建并拥有| LMC[ListMenuComponent]

    CMC -->|实现| RBC[RotaryBaseComponent]
    LMC -->|实现| RBC
```

---

## GenericScreen

**文件：** `main/display/screens/generic_screen.h`

### 用途

`GenericScreen` 拥有每个屏幕都需要的三个基本 LVGL 对象：

- **`screen_`** —— 根 LVGL 屏幕对象，在构造函数中由 `lv_screen_load` 加载（无动画），
  随后同步删除上一个屏幕。
- **`container_`** —— 一个全屏子容器，承载屏幕的实际内容，并在方向变化时被旋转。
- **`virtual_buttons_`** —— 一个 `VirtualButtonsComponent`，用于渲染硬件按钮行（或在仅支持触摸的
  构建版本中模拟硬件控制），并将 `on_press`/`on_release` 回调分派给所属屏幕。

在构造时，该类还会向 `UIManager` 注册该屏幕，并通过管理器的回调基础设施订阅
方向、主题和语言变化的通知。

### 构造函数

```cpp
GenericScreen(
    lv_obj_t*                  parent,           // nullptr for a root screen
    ESP3DScreenType            host_screen,       // enum ID for this screen
    const virtual_button_conf_t configs[],        // BUTTONS_NB button descriptors
    void*                      user_data,         // forwarded to button callbacks
    int32_t                    angle = 0,         // initial rotation (tenths of degrees)
    ComponentType              component_type = ComponentType::generic_screen
);
```

- 对于顶层屏幕，`parent` 为 `nullptr`；非空值会将该屏幕作为子控件嵌入（少见）。
- `host_screen` 是 `ESP3DScreenType` 枚举值，用于向 `UIManager::registerScreen` / `UIManager::getScreen` 标识该屏幕。
- `configs` 必须是恰好包含 `BUTTONS_NB` 个 `virtual_button_conf_t` 描述符的数组。每个描述符携带图标图像、启用/禁用状态、锁定灵敏度标志，以及 `on_press`/`on_release` 回调指针。
- `angle` 以十分度为单位（0、900、1800、2700），与 `UIManager::getOrientationAngle` 一致。

构造完成后，在使用对象之前先检查 `isValid()` —— LVGL 内存分配失败会使对象处于无效状态。

### 公共接口

| 方法 | 描述 |
|---|---|
| `isValid() const` | 当所有 LVGL 对象都成功分配时返回 `true`。 |
| `getScreen() const` | 返回底层的 `lv_obj_t*` 屏幕对象。 |
| `getContainer() const` | 返回可旋转的内容容器。 |
| `getVirtualButtons() const` | 返回其拥有的 `VirtualButtonsComponent`。 |
| `prepareForDestruction()` | 开始两阶段销毁流程（见下文）。 |
| `showContainerFrame(bool)` | 切换容器周围的调试边框（诊断辅助）。 |
| `rotateContainer(int32_t angle)` | 对 `container_` 应用新的旋转角度并更新虚拟按钮。 |
| `updateButtonsStyles()` | 将当前主题颜色传播到所有虚拟按钮。 |
| `getHostScreen()`（静态） | 返回当前已加载屏幕的 `ESP3DScreenType`。 |

`transition_in_progress_` 静态标志声明为 `protected`，由具体屏幕和两个子类共同访问。它在 `GenericScreen` 构造函数开始时设置，在其结束时清除（屏幕加载 + 旧屏幕删除）。

### 生命周期与转换安全

**绝不能从 LVGL 事件回调内部同步销毁屏幕**。整个项目中使用的安全模式是：

1. 在回调内部，标记虚拟按钮并创建一个一次性 `lv_timer`（`cleanup_timer_cb`，0 ms）以离开回调上下文（`ESP3D_TRANSITION_START`）。
2. 在 `cleanup_timer_cb` 内部，调用 `prepareForDestruction()`（设置屏幕和 `VirtualButtonsComponent` 上的保护标志、取消订阅、删除定时器、重置指针），然后创建第二个一次性定时器（`transition_timer_cb`，50 ms，非阻塞）。
3. `transition_timer_cb` 调用 `createScreen(target)`。新屏幕的 `GenericScreen` 构造函数使用 `lv_screen_load`（无动画）加载它，然后**同步**删除旧屏幕（`lv_obj_del`），这会运行旧屏幕的 `onScreenDestroy()`。

这种双定时器模式确保：
- 不会有 LVGL 回调在正在被删除的对象上执行。
- 不会有对象在渲染周期中途被销毁。
- 构造函数运行期间会设置 `transition_in_progress_`，以抑制可重入转换。

细节以及构造函数中原先 50 ms `vTaskDelay` 的状态：
[screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) § *Old screen deletion*。

`GenericScreen::prepareForDestruction()` 调用 `virtual_buttons_->prepareForDestruction()` 并设置 `is_prepared_for_destruction_ = true`。重写 `prepareForDestruction()` 的子类必须在基类调用之前先调用 `GenericScreen::prepareForDestruction()`（或至少处理它们自己的子组件）。

### 方向支持

`rotateContainer(int32_t angle)` 是方向变更的唯一入口。它会：
1. 在 `container_` 上应用 `lv_obj_set_style_transform_rotation`。
2. 调用 `virtual_buttons_->updateOrientation(angle)`，使按钮的命中测试区域也随之旋转。

`UIManager` 会发出方向变更通知；具体屏幕注册的回调会调用 `rotateContainer`。

---

## CircularMenuScreen

**文件：** `main/display/screens/circular_menu_screen.h`

### 用途

`CircularMenuScreen` 在 `GenericScreen` 之上增加了一个 `CircularMenuComponent`。它是任何以径向菜单呈现的屏幕的基础 —— 各分区围绕中心圆盘排列 —— 用户通过旋转物理编码器或拖动触摸手柄（在仅触摸的构建版本上）进行导航。

使用者：`main_screen`、`settings_screen`（CNC 变体）。

### 构造函数

```cpp
CircularMenuScreen(
    lv_obj_t*                    parent,
    ESP3DScreenType              host_screen,
    const circular_menu_conf_t&  menu_config,      // sections, callbacks, geometry
    const virtual_button_conf_t  button_configs[],
    void*                        user_data,
    int32_t                      angle = 0
);
```

`menu_config`（类型为 `circular_menu_conf_t`）包含：
- 一个 `SectionData` 描述符数组 —— 每个扇区对应一个 —— 每个描述符说明其图标图像、可翻译的标签、启用/禁用状态、锁定灵敏度，以及 `on_press`/`on_release` 回调。
- 几何参数提示（外半径、内半径），用于排布图标和圆弧。

### 公共接口

| 方法 | 描述 |
|---|---|
| `getCircularMenu() const` | 返回其持有的 `CircularMenuComponent`。 |
| `showMenu()` | 委托给 `CircularMenuComponent::showMenu()` —— 使菜单可见。 |
| `prepareForDestruction()` 覆写 | 先调用 `circular_menu_->prepareForDestruction()`，再调用基类实现。 |

具体屏幕通过 `getCircularMenu()` 来：
- 更新扇区图标（`update_section_icon`）。
- 更新扇区颜色和颜色模式（`update_section_color_and_mode`）。
- 模拟程序化的扇区选择（`simulate_click` / `releaseSection`）。
- 将编码器焦点启用至特定的子模式索引（`enableEncoderFor`）。

### 编码器与触摸交互

`CircularMenuComponent` 继承自 `RotaryBaseComponent`。每次编码器事件到来时，基类会带消抖地累加步数，然后驱动 `CircularMenuComponent` 中的 `processEncoderStep`，后者调用 `navigateToNextSection` 让高亮弧顺时针或逆时针移动。

在仅有触摸的构建版本中（`!ESP3D_HARDWARE_ENCODER_FEATURE`），该组件会在中心圆盘上创建一个拖拽手柄对象。拖动它会计算出一个绝对极角，并通过 `getSectionAtAngle` 映射到最近的扇形分区，从而直接选中该分区 —— 这条路径上没有步数累加。释放时手柄会通过 `updateHandlePosition` 吸附回被选中的分区。

每种 `ESP3DScreenType` 的最后选中分区会保存在静态向量 `menu_memories_` 中，从而在屏幕切换之间得以保留（以 `screen_id` 为键的简单线性查找）。构造时 `determineInitialSection()` 会恢复已保存的选择。

---

## ListMenuScreen

**文件：** `main/display/screens/list_menu_screen.h`

### 用途

`ListMenuScreen` 在 `GenericScreen` 之上增加了一个 `ListMenuComponent`。它是所有显示可滚动、可选择列表的屏幕的基础 —— 例如设置项、语言代码、波特率、文件名等。

使用它的屏幕有：`baudrate_screen`、`polling_screen`、`screen_timeout_screen`、
`output_selection_screen`、`languages_screen`、`files_screen`（grbl / grblhal / fluidnc
变体）、`macros_screen`、`settings_list_screen`、`wifi_scan_screen`、`scan_bt_screen`、
`server_scan_screen`。

### 构造函数

```cpp
ListMenuScreen(
    lv_obj_t*               parent,
    ESP3DScreenType         host_screen,
    const char*             title_text,            // header label
    const void*             items,                 // opaque pointer to item array
    uint32_t                item_count,
    uint32_t                item_size,             // sizeof(item type)
    void (*display_cb)(lv_obj_t*, const void*, void*, void*),  // render one row
    void (*click_cb)(const void*, void*, void*),               // handle row tap
    const virtual_button_conf_t button_configs[],
    int32_t                 initial_selection = -1,
    void*                   user_data = nullptr,
    int32_t                 angle = 0
);
```

该列表存储一个指向调用方条目数组的**类型擦除**指针，并通过 `item_size` 运算重新进行类型转换。这使得该组件无需模板即可处理任意普通旧数据（plain-old-data）类型的条目。该组件不负责 `items` 的生命周期；拥有它的屏幕必须保持该数组存活。

`display_cb` 接收 `(lv_obj_t* node_container, const void* item, void* list_ptr, void* user_data)`。
各实现会调用 `UIManager` 风格的辅助函数（`applyListNodeStyle`、`applyLabelStyle` 等）来渲染行内容。

`click_cb` 接收 `(const void* item, void* list_ptr, void* user_data)`，由 `ListMenuComponent` 在行被点击或通过编码器按下确认时调用。

### 公共接口

| 方法 | 说明 |
|---|---|
| `getListMenu() const` | 返回其拥有的 `ListMenuComponent`。 |
| `prepareForDestruction()` 覆写 | 先调用 `list_menu_->prepareForDestruction()`，再调用基类实现。 |

具体屏幕通过访问 `getListMenu()` 来：
- 以程序方式导航：`move_to_index`、`move_up`、`move_down`。
- 在异步数据更新后刷新内容：`updateItemList`、`refresh_visible_items`。
- 为行添加标注：`tagListNodeStatusColor`、`tagListNodeNonSelectable`（通过 `UIManager`）。
- 配置可选的底部操作区：`setFooterActionZoneEnabled`（由 `macros_screen` 和 `files_screen` 使用，
  以提供触摸模拟开关）。
- 拦截编码器移动以用于非导航目的：`setEncoderInterceptCallback`（由 `macros_screen` 使用，
  以支持拖拽重排模式）。
- 更新底部文本（当前模式符号）：`update_footer_text`。

### 编码器与触摸交互

`ListMenuComponent` 扩展自 `RotaryBaseComponent`。`processEncoderStep` 将选中项向上移动一项（逆时针步进）或向下移动一项（顺时针步进）。当选中项到达任一边界且 `needs_scrolling()` 为真时，可见窗口会滑动，以保持选中项在屏幕上。

底部集成的 DOWN 按钮提供等同于一次编码器向下步进的触摸导航。当以 `switch_cycle_count >= 2` 调用 `setFooterActionZoneEnabled` 时，左侧底部区域会通过 `VirtualButtonsComponent::attachSwitchEmulation` 被接为一个触摸开关模拟器，从而产生与物理开关相同的 `LV_EVENT_SWITCH_RELEASED` 事件，且无需更改使用该组件的屏幕的事件处理器。

可选的编码器拦截回调（`setEncoderInterceptCallback`）允许屏幕在默认导航之前消费编码器事件——例如在重排模式中向上或向下移动条目——并返回 `true` 以抑制正常的滚动。

---

## 数据流

### 屏幕创建流程

```mermaid
flowchart TD
    A["调用具体屏幕的 create()\n例如 baudrate_screen::create"] --> B{使用哪种布局？}
    B -->|列表| C["new ListMenuScreen(parent, host, title, items, cb…)"]
    B -->|环形| D["new CircularMenuScreen(parent, host, menu_config…)"]
    B -->|自定义| E["new GenericScreen(parent, host, button_configs…)"]

    C --> F["GenericScreen 构造函数\n创建 screen_ + container_\n创建 VirtualButtonsComponent\n向 UIManager 注册"]
    D --> F
    E --> F

    C --> G["ListMenuComponent 构造函数\n构建标题栏 · 虚拟节点列表 · 页脚"]
    D --> H["CircularMenuComponent 构造函数\n构建圆弧 · 图标 · 中心标签 · 分区"]

    F --> I{"isValid()？"}
    G --> I
    H --> I
    I -->|false| J["esp3d_log_e - 中止"]
    I -->|true| K["应用样式 · 注册数值订阅\n加载初始数据"]
    F --> L["lv_screen_load（无动画）\n然后 lv_obj_del（旧屏幕）- 同步"]
```

### 输入路由

```mermaid
flowchart LR
    subgraph 硬件
        HW_BTN[GPIO 按钮]
        HW_ENC[旋转编码器]
        HW_SW[开关 / 电位器]
    end
    subgraph LVGL 触摸
        TOUCH[触摸面板事件]
    end

    HW_BTN --> VBC[VirtualButtonsComponent\non_button_event]
    TOUCH --> VBC
    HW_ENC --> RBC[RotaryBaseComponent\nprocessEncoderStep]
    HW_SW --> VBC

    VBC -->|on_press / on_release| SCR_CB["屏幕回调\n例如 onBackButtonRelease\nonOKButtonPress"]

    RBC -->|CircularMenuScreen| CMC_NAV["CircularMenuComponent\nnavigateToNextSection"]
    RBC -->|ListMenuScreen| LMC_NAV["ListMenuComponent\nmove_up / move_down"]

    CMC_NAV --> ARC["更新圆弧高亮\n+ 中心标签"]
    LMC_NAV --> RENDER["刷新可见\n节点行"]
```

### 安全的两阶段销毁

```mermaid
sequenceDiagram
    participant CB as 事件回调
    participant Screen as AnyScreen
    participant VBC as VirtualButtonsComponent
    participant CMC_LMC as CircularMenu / ListMenu 组件
    participant Timer1 as cleanup_timer_cb
    participant Timer2 as transition_timer_cb
    participant LVGL

    CB->>Timer1: lv_timer_create(cleanup_timer_cb, 0 ms)

    Timer1->>Screen: prepareForDestruction()
    Screen->>CMC_LMC: prepareForDestruction()
    CMC_LMC-->>Screen: （编码器 + 触摸事件现已屏蔽）
    Screen->>VBC: prepareForDestruction()
    VBC-->>Screen: （按键事件现已屏蔽）
    Screen-->>Screen: is_prepared_for_destruction_ = true
    Timer1->>Timer2: lv_timer_create(transition_timer_cb, 50 ms)

    Timer2->>LVGL: createScreen(target) → new GenericScreen
    Note over LVGL: 构造函数：lv_screen_load(new)（无动画），<br/>然后同步执行 lv_obj_del(old screen)
    LVGL->>Screen: LV_EVENT_DELETE → onScreenDestroy() → delete instance
```

> **关键规则：** 切勿在 LVGL 事件回调内部对屏幕调用 `lv_obj_del()`。
> 始终通过定时器延迟执行。参见 [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md)。

### CircularMenuScreen 销毁细节

```mermaid
sequenceDiagram
    participant CMS as CircularMenuScreen
    participant GS as GenericScreen（基类）
    participant CMC as CircularMenuComponent
    participant VBC as VirtualButtonsComponent

    Note over CMS: prepareForDestruction() 重写
    CMS->>CMC: prepareForDestruction()
    CMC-->>CMS: 完成
    CMS->>GS: GenericScreen::prepareForDestruction()
    GS->>VBC: prepareForDestruction()
    VBC-->>GS: 完成

    Note over CMS: ~CircularMenuScreen() 析构函数
    CMS->>CMC: delete circular_menu_
    CMC->>CMC: 销毁圆弧、图标和点击区域
    CMS->>GS: ~GenericScreen()
    GS->>VBC: 删除 virtual_buttons_
    GS->>GS: lv_obj_del(screen_)
```

---

## 常见模式

### 两阶段屏幕销毁

所有屏幕都遵循这一模式；切勿在回调中同步删除屏幕：

```
[user action callback]
  → lv_timer_create(cleanup_timer_cb, 0 ms)   // leave the callback context

[cleanup_timer_cb]
  → prepareForDestruction()          // blocks all further events
  → lv_timer_create(transition_timer_cb, 50 ms)

[transition_timer_cb]
  → createScreen(target)
      → new GenericScreen: lv_screen_load(new)   // no animation
                           lv_obj_del(old)        // synchronous → old onScreenDestroy()
```

### `is_prepared_for_destruction_`

`GenericScreen` 和每个组件（`VirtualButtonsComponent`、`CircularMenuComponent`、
`ListMenuComponent`）都维护各自的 `is_prepared_for_destruction_` 标志。在每个事件处理函数开头
进行的保护检查（`isPreparedForDestruction()`）可防止销毁流程开始后，那些已进入 LVGL 事件管道的
事件引发释放后使用（use-after-free）。

### `transition_in_progress_`（静态）

在 `GenericScreen` 中声明为 `protected`，并由所有具体屏幕共享。任何会触发新屏幕切换的代码都会
先检查该标志，若已置位则直接退出。这样可以避免在 `GenericScreen` 构造函数加载新屏幕并删除旧屏幕
期间发生可重入的切换。

### 向 UIManager 注册

构造函数会调用 `UIManager::registerScreen(host_screen, screen_)`，组件会调用
`UIManager::registerComponent(host_screen, component_type, this)`。`UIManager` 将它们分别存储在
以 `ESP3DScreenType` 和 `ComponentType` 为键的两个 `unordered_map` 表中。需要访问存活组件的静态
事件处理函数使用 `UIManager::getComponent(...)`，而不是捕获裸 `this` 指针——一旦切换开始，裸指针
就不再安全。

---

## 依赖

```mermaid
graph LR
    SBI[屏幕基础架构]

    subgraph ui_components
        VBC[VirtualButtonsComponent]
        CMC[CircularMenuComponent]
        LMC[ListMenuComponent]
        RBC[RotaryBaseComponent]
    end

    subgraph ui_core
        UIM["UIManager\nThemeStyles · ThemeColors · ThemeTimes"]
        EST[ESP3DScreenType 枚举]
        RES[esp3d_resources]
    end

    subgraph platform
        LVGL["LVGL\nlv_obj_t · lv_event_t · lv_timer_t"]
        LOG["esp3d_log\nesp3d_log_e · esp3d_log"]
    end

    SBI --> VBC
    SBI --> CMC
    SBI --> LMC
    SBI --> UIM
    SBI --> EST
    SBI --> LVGL
    SBI --> LOG
    CMC --> RBC
    LMC --> RBC
```

| 依赖项 | 作用 |
|---|---|
| `VirtualButtonsComponent` | 渲染在屏幕底部的实体与模拟按键条；由 `GenericScreen` 管理。参见 [ui_components.md](ui_components.md)。 |
| `CircularMenuComponent` | 支持编码器与触摸拖拽导航的环形分区选择器；由 `CircularMenuScreen` 管理。参见 [ui_components.md](ui_components.md)。 |
| `ListMenuComponent` | 带标题、页脚和编码器导航的可滚动列表；由 `ListMenuScreen` 管理。参见 [ui_components.md](ui_components.md)。 |
| `RotaryBaseComponent` | 线程安全的编码器步进累加器与分发器；两个菜单组件的基础。参见 [ui_components.md](ui_components.md)。 |
| `UIManager` | 活动屏幕与组件的全局注册中心；方向/主题/语言回调的来源。参见 [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)。 |
| `ThemeStyles` | 每种主题只初始化一次的共享 `lv_style_t` 池，供所有样式应用辅助函数引用。参见 [ui_style_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md)。 |
| `ESP3DScreenType` | 标识各个屏幕的枚举；`UIManager` 注册表中的键。 |
| LVGL | 所有对象创建、样式设置、动画与事件分发。 |
| `esp3d_log` | 结构化的调试与错误日志；相关宏在生产版本构建中会被编译移除。参见 [esp3d_log_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md)。 |

## 被使用于

以下模块组在此基础设施之上构建各自的具体屏幕：

- **`modal_dialog_screens`** — `input_screen`、`message_box_screen`（通过自定义键盘/模态布局
  直接使用 `GenericScreen`，参见 [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)）。
- **`network_scan_screens`** — `wifi_scan_screen`、`scan_bt_screen`、`server_scan_screen`
  （使用 `ListMenuScreen`）。
- **`settings_selection_screens`** — `baudrate_screen`、`polling_screen`、
  `screen_timeout_screen`、`output_selection_screen`、`languages_screen`（使用 `ListMenuScreen`）。
- **`connection_status_screen`** — 直接使用 `GenericScreen` 实现其仅显示状态的布局。
- **`system_lifecycle_screens`** — `splash_screen`、`update_screen`（使用 `GenericScreen`）。
- **`cnc_shared`** — `main_screen`、`settings_screen` 使用 `CircularMenuScreen`；`jog_screen`、
  `status_screen`、`macros_screen`、`settings_list_screen` 使用 `ListMenuScreen`；CNC 集成层的说明请参见
  [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md)。
- **`fluidnc_module`**、**`grbl_module`**、**`grblhal_module`** — 与固件相关的屏幕
  （`files_screen`、`probe_screen`、`change_tool_screen`），基于 `ListMenuScreen` 和
  `GenericScreen` 构建。

---

## LVGL 线程约束

> ⚠️ **LVGL 仅在 Core 1 上运行**（即 `tft_ui_task`）。所有 `lv_obj_t*` 操作 ——
> 包括屏幕的创建、更新和销毁 —— 都必须在该任务上执行。

| 规则 | 原因 |
|---|---|
| 绝不在事件回调中调用 `lv_obj_del()` | 此时 LVGL 仍在遍历对象树；删除会导致数据损坏 |
| 始终将销毁操作推迟到 `lv_timer` 中执行 | 可保证在当前 LVGL 分发周期完成后才执行 |
| 在任何定时器触发之前调用 `prepareForDestruction()` | 防止正在执行中的回调访问已被部分销毁的屏幕 |
| 不要在 Core 0 上创建屏幕对象 | 来自 Core 0 任务的数据必须通过 `ESP3DValues` 订阅分发到 LVGL 任务 |

完整的线程模型请参见 [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)，
标准的基于定时器的转场模式请参见
[screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md)。

---

## 内存方面的考虑

本模块面向 RAM 极为紧张的 ESP32（在蓝牙模式下可用堆内存低至约 10 KB）：

- **`GenericScreen`** 分配一个 `VirtualButtonsComponent`。按钮配置
  （`virtual_button_conf_t[BUTTONS_NB]`）是小型的固定大小数组 —— 不会动态增长。
- **`CircularMenuScreen`** 分配一个 `CircularMenuComponent`，其内部会按分区数量分配
  `click_zones[]` 和 `icons[]` 数组。请使用满足需求的分区数量下限。
- **`ListMenuScreen`** 分配一个 `ListMenuComponent`，它使用**虚拟滚动的
  链表** —— 无论 `item_count` 有多大，只有可见行（`visible_lines_`）会被实例化为 LVGL 对象。
  这对条目较多的列表（文件浏览器、语言列表等）至关重要。
- 所有构造函数默认将 `is_valid_` 设为 `false`，仅在完全成功时才设为 `true`。
  **在访问任何成员之前，务必在构造后检查 `isValid()`**。

关于堆内存碎片化的指导，请参见 [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)。

---

## 相关文档

| 文档 | 关系 |
|---|---|
| [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | 屏幕系统总览：UIManager、屏幕类型、完整生命周期 |
| [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) | 标准的基于定时器的安全转场模式；清理顺序细节 |
| [ui_components.md](ui_components.md) | `VirtualButtonsComponent`、`CircularMenuComponent`、`ListMenuComponent`、`RotaryBaseComponent` |
| [ui_style_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) | `ThemeStyles` 架构、`apply*` 函数、各屏幕样式清单 |
| [Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) | 物理编码器、按键、电位器和开关的集成 |
| [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | 堆内存碎片化处理方案；受限构建下的分配规则 |
| [theme_palette.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) | `ThemeStyles` 所引用的颜色标记（`ESP3D_*` 常量） |
| [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | 驱动屏幕内容更新的 CNC 集成 |
