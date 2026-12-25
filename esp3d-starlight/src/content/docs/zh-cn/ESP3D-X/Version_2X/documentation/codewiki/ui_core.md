---
title: "ui_core — UI 框架核心"
---

# ui_core — UI 框架核心

## 简介

`ui_core` 是 ESP3D TFT 显示系统的基础层。它为每一项 UI 层状态提供集中管理：LVGL 任务生命周期、屏幕与组件注册表、主题系统（颜色标记 + LVGL 样式）、显示方向、语言选择、UI 锁定，以及闪存分区资源加载。

`ui_components`、`common_screens` 和 `cnc_shared` 中的所有屏幕、可复用组件以及 CNC 固件 UI 模块都构建在 `ui_core` 之上。它仅运行在 **核心 1** 上——即持有 LVGL 的那个唯一线程——并且是 UI 其余部分中使用的 `lv_style_t` 对象的唯一有效来源。

**源文件：**

| 文件 | 作用 |
|------|------|
| `main/display/esp3d_x_ui.h/.cpp` | LVGL FreeRTOS 任务运行器（`ESP3DXUi`） |
| `main/display/esp3d_ui.h/.cpp` | 集中状态管理器 + 样式注册表（`UIManager`） |
| `main/display/esp3d_resources.cpp` | 分区 mmap、图像/字体/二进制数据加载器 |
| `main/display/esp3d_snapshot.h` | 屏幕捕获状态（`snapshot_state_t`） |
| `main/display/esp3d_translations_id_map.h` | 数字文件 ID ↔ `ESP3DLabel` 枚举查找 |
| `main/display/esp3d_screen_transition.h` | `ESP3D_TRANSITION_START` / 定时器体宏（带异常保护） |
| `main/display/esp3d_unit_sections.h` | 按工作单位划分的点动步距 / 进给速度列表（`mm` / `in` 分段） |

Small UI 层（`main/display/small_ui/`）**不**使用 `ui_core`：它有自己的 LVGL 任务，没有 `UIManager`、主题或 `ui_resources`。3D 打印机 UI 基础（`main/display/3dprinter/`）与 CNC UI 一样构建在 `ui_core` 之上。参见 [UI_Framework_&_Screens](UI_Framework_and_Screens.md)。

---

## 架构概述

```mermaid
graph TD
    subgraph ui_core ["ui_core  (main/display/)"]
        XSYS["ESP3DXUi\nesp3d_x_ui.h/cpp\nLVGL 任务运行器"]
        UM["UIManager  ui_manager\nesp3d_ui.h/cpp\n状态 + 样式注册表"]
        RES["资源系统\nesp3d_resources.cpp\n分区 mmap + 字体加载器"]
        SNAP["snapshot_state_t\nesp3d_snapshot.h"]
        TID["翻译 ID 映射\nesp3d_translations_id_map.h"]
    end

    subgraph Platform ["核心平台"]
        NVS["ESP3DSettings (NVS)"]
        VALS["ESP3DValues"]
        LOG["esp3d_log"]
    end

    subgraph Hardware ["BSP / 硬件驱动"]
        BSP["board_init.c\nlvgl_flush_cb / tick"]
        RENDER["RenderingClient"]
        PART["ui_resources 分区\n(flash 子类型 0x42)"]
    end

    subgraph Consumers
        COMP["ui_components"]
        SCREENS["common_screens"]
        CNC["cnc_shared / 固件模块"]
    end

    XSYS -->|"固定到 Core 1\ncreate_application()"| BSP
    XSYS -->|管理生命周期| RENDER
    XSYS -->|驱动每个周期| UM
    UM -->|读/写| NVS
    UM -->|方向通知| VALS
    UM -->|语言切换时重启| TID
    UM -->|apply* 样式 API| COMP
    UM -->|registerScreen/Component| SCREENS
    UM -->|getTokens / getStyles| CNC
    RES -->|spi_flash_mmap| PART
    UM -->|esp3d_resources_init| RES
```

关于 `ESP3DSettings`、`ESP3DValues` 和 `esp3d_log` 的详细信息，请参阅 [Core_Platform_&_Infrastructure.md](Core_Platform_and_Infrastructure.md)。关于 BSP 和 `RenderingClient` 的详细信息，请参阅 [Hardware_Peripheral_Drivers.md](Hardware_Peripheral_Drivers.md)。

---

## 组件详解

### 1. `ESP3DXUi` — LVGL 任务运行器

**文件：** `esp3d_x_ui.h`、`esp3d_x_ui.cpp`  
**全局实例：** `esp3dXui`

`ESP3DXUi` 拥有在**核心 1**上驱动 LVGL 的 FreeRTOS 任务（`tft_ui_task`）。UI 中没有任何内容在此任务上下文之外运行。

#### 生命周期

```mermaid
sequenceDiagram
    participant Boot as main.cpp（app_main）
    participant XUi  as ESP3DXUi
    participant Task as tft_ui_task（核心 1）
    participant LVGL as LVGL

    Boot->>XUi: esp3dXui.begin()
    XUi->>XUi: renderingClient.begin()
    XUi->>XUi: xSemaphoreCreateBinary() × 2
    XUi->>Task: esp3d_task_create_pinned(Core 1)
    Task->>LVGL: _lock_acquire → create_application() → _lock_release
    loop 每个 LVGL 节拍（min_delay..100 毫秒）
        Task->>LVGL: _lock_acquire
        Task->>LVGL: esp3dXValues.handle()
        Task->>LVGL: time_till_next = lv_timer_handler()
        Task->>LVGL: _lock_release
    end
    Task-->>XUi: notifyFirstFrameRendered()
    Boot->>XUi: waitFirstFrameRendered(timeout_ms)
```

**任务配置常量：**

| 常量 | 用途 |
|----------|---------|
| `LVGL_TASK_CORE` | 绑定的 CPU 核心（始终为核心 1） |
| `LVGL_TASK_PRIORITY` | FreeRTOS 优先级 |
| `LVGL_TASK_STACK_SIZE` | 栈大小（字节） |
| `LVGL_TICK_PERIOD_MS` | 定时器处理函数调用之间的最小延迟 |

#### 启动同步信号量

| 方法 | 发出信号的时机 | 使用方 |
|--------|---------------|---------|
| `waitFirstFrameRendered(ms)` | 在 `create_application()` 之后的第一次 `lv_timer_handler()` 执行完毕之后 | 启动流程 —— 显示屏就绪后，可安全执行启动画面之后的操作 |
| `waitUpdateCompletionRendered(ms)` | 在 `updateScreen::isCompletionHandled()` 返回 true 之后 | 启动流程 —— 在重启前等待更新结果屏幕可见 |

> ⚠️ **LVGL 锁规则：** 每个 `lv_obj_*` / `lv_style_*` 调用都必须在 `_lock_acquire(lvgl_lock)` / `_lock_release(lvgl_lock)` 内部执行，或者在 LVGL 事件/定时器回调中执行（回调本身已在该任务内运行）。违反此规则会在单线程的 LVGL 渲染器上引发竞态条件。

---

### 2. `UIManager` — 集中式状态管理器

**文件：** `esp3d_ui.h`、`esp3d_ui.cpp`  
**全局实例：** `ui_manager`

`UIManager` 是单例，所有屏幕和组件都通过它与 UI 状态交互。它拥有主题配置（令牌 + 样式）、活动屏幕/组件注册表以及所有持久化的 UI 设置。

```mermaid
classDiagram
    class UIManager {
        -user_lock_: bool
        -system_lock_: bool
        -hide_lock_: bool
        -current_orientation_: Orientation
        -current_theme_: Theme
        -current_language_: string
        -theme_: ThemeConfig
        -active_screens_: unordered_map
        -active_components_: unordered_map
        -screens_mutex_: mutex
        -components_mutex_: mutex
        +initialize() bool
        +cleanup()
        +getLockState() bool
        +userSetLockState(bool, save) bool
        +systemSetLockState(bool) bool
        +setHideLock(bool, save) bool
        +setOrientation(Orientation, save) bool
        +rotateCW() bool
        +rotateCCW() bool
        +setTheme(Theme, save) bool
        +nextTheme() bool
        +previousTheme() bool
        +setLanguage(string, save) bool
        +registerScreen(type, obj) bool
        +unregisterScreen(type) bool
        +getScreen(type) lv_obj_t
        +getActiveScreen() ESP3DScreenType
        +registerComponent(screen, component, ptr) bool
        +unregisterComponent(screen, component) bool
        +getComponent(screen, component) void
        +initializeStyles() bool
        +resetStyles()
        +applyButtonDefaultStyle(obj, radius)
        +applyListNodeStyle(obj, selected)
    }
    class ThemeConfig {
        +tokens: ThemeTokens
        +styles: ThemeStyles
    }
    class ThemeTokens {
        +bg_main: uint32_t
        +bg_panel: uint32_t
        +bg_overlay: uint32_t
        +bg_disabled: uint32_t
        +text_primary: uint32_t
        +text_secondary: uint32_t
        +text_disabled: uint32_t
        +icon_idle: uint32_t
        +border_idle: uint32_t
        +border_focus: uint32_t
        +accent_select: uint32_t
        +accent_active: uint32_t
        +accent_alert: uint32_t
        +accent_action: uint32_t
        +glow_select: uint32_t
        +glow_active: uint32_t
        +glow_alert: uint32_t
        +glow_action: uint32_t
        +text_on_select: uint32_t
        +text_on_active: uint32_t
        +text_on_alert: uint32_t
        +text_on_action: uint32_t
        +indicator_success: uint32_t
        +indicator_info: uint32_t
        +indicator_error: uint32_t
        +indicator_warning: uint32_t
    }
    class ThemeStyles {
        +screen_background: lv_style_t
        +screen_container: lv_style_t
        +button_default: lv_style_t
        +button_selected: lv_style_t
        +button_disabled: lv_style_t
        +label_small: lv_style_t
        +label_medium: lv_style_t
        +label_big: lv_style_t
        +container_transparent: lv_style_t
        +container_framed: lv_style_t
        +list_node: lv_style_t
        +list_node_selected: lv_style_t
        +circular_menu_styles: lv_style_t
        +panel_item_styles: lv_style_t
        +axis_button_styles: lv_style_t
        +progress_bar_styles: lv_style_t
        +textarea_input: lv_style_t
        +initialized: bool
    }
    UIManager --> ThemeConfig
    ThemeConfig --> ThemeTokens
    ThemeConfig --> ThemeStyles
```

#### 2.1 初始化序列

```mermaid
flowchart TD
    A([初始化]) --> B[esp3d_system_message_hook_log_errors]
    B --> C[esp3d_resources_init]
    C --> C2["esp3d_sound.reloadDefinitions\n（蜂鸣器构建）"]
    C2 --> D[从分区数据块加载主题名称]
    D --> E{esp3dXValues\n已初始化？}
    E -- 否 --> F[esp3dXValues.initialize]
    E -- 是 --> G
    F --> G{翻译服务\n已启动？}
    G -- 否 --> H[esp3dTranslationService.begin]
    H --> H2["criticalAlert::begin\n（CNC 目标）"]
    G -- 是 --> H2
    H2 --> I[loadStateFromSettings]
    I --> J["读取 hide_lock → user_lock\n读取方向\n读取主题 → applyTheme\n读取语言"]
    J --> K[将方向同步到 ESP3DValues]
    K --> L[initializeStyles]
    L --> M([is_initialized_ = true])
```

#### 2.2 锁定状态（双来源）

当 `user_lock_` 或 `system_lock_` 为 true 时，UI 被视为**已锁定**。两个来源相互独立：

| 来源 | 设置函数 | 是否持久化 | 受 `hide_lock_` 影响 |
|--------|--------|-----------|------------------------|
| `user_lock_` | `userSetLockState()` | 是（NVS） | 是 —— 设置 `hide_lock_` 时强制为 false |
| `system_lock_` | `systemSetLockState()` | 否（仅运行时） | 否 |
| `hide_lock_` | `setHideLock()` | 是（NVS） | —— 激活时强制 `user_lock_ = false` |

> **`ESP3D_NO_CONNECTION_LOCK_FEATURE` 构建版本：**`systemSetLockState()` 为空操作。系统锁永远不会生效 —— 这在 CNC 未连接时进行 UI 测试很有用。

#### 2.3 屏幕与组件注册表

同一时间只能有**一个**屏幕处于活动状态。所有组件类型都是**全局唯一**的（在所有屏幕中，每种类型只有一个实例）。

```mermaid
flowchart LR
    S1[屏幕创建 lv_obj_t] -->|registerScreen| MAP_S[("active_screens_\nESP3DScreenType → lv_obj_t*")]
    C1[组件创建结构体] -->|registerComponent| MAP_C[("active_components_\nscreenType_componentType → void*")]
    MAP_S -->|getActiveScreen| S2["若为空\n则返回 ESP3DScreenType::none"]
    MAP_C -->|getComponent| C2[向调用者返回类型化指针]
    MAP_S -->|销毁时调用 unregisterScreen| S3[条目被删除]
    MAP_C -->|销毁时 unregisterComponent| C3[条目已擦除]
```

两张映射表都使用 `std::mutex`（分别为 `screens_mutex_` 和 `components_mutex_`）来保证从任意任务进行线程安全访问。组件键是字符串 `"screenType_componentType"`。

`registerScreen(type, screen, destructor)` 还会保存该屏幕自身的清理函数（即它在打开另一个屏幕时传入的静态 `prepareForDestruction()`；可选，`nullptr` 表示未知）。`getActiveScreenDestructor()` 会返回它，这样屏幕流程之外的代码——例如关键告警——就能在当前显示的内容之上打开一个屏幕，效果与活动屏幕完全一致（[screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) 中的模式 3）。

**全局切换信号** —— 当计划进行屏幕切换时会调用 `beginScreenTransition()`（`ESP3D_TRANSITION_START`、模式 3 的 `create()`、固件状态组件）；下一个屏幕的 `registerScreen()` 会清除该信号。`isScreenTransitionPending()` 是屏幕之外的代码获知活动屏幕正在被替换的唯一途径（各屏幕自身的标志是文件内局部的）。该信号在 2 秒后被视为过期（`ESP3D_SCREEN_TRANSITION_STALE_MS`，切换失败的情况），因此它永远不会造成永久阻塞。仅限 LVGL 线程使用。

**异常防护** —— 过渡定时器主体（`esp3d_screen_transition.h`）将 `create_screen_func()` 包裹在 `try` / `catch` 中：屏幕和组件的构造函数可能抛出异常（`std::runtime_error`、`std::bad_alloc`），而 LVGL 定时器回调中未捕获的异常会调用 `std::terminate`（导致开发板复位）。失败时会记录日志并回退到主屏幕。

#### 2.4 方向

```
Deg0 (0°) → rotateCW → Deg90 (90°) → rotateCW → Deg180 (180°) → rotateCW → Deg270 (270°) → rotateCW → Deg0
```

角度会持久化到 NVS，并同步到 `ESP3DValues`（索引 `orientation`），以便屏幕能通过可观察系统响应旋转事件。关于 `ESP3DValues` 如何通知观察者，请参阅 [values.md](values.md)。

#### 2.5 语言

`setLanguage(code)` 将区域设置字符串存储到 NVS，并依次调用 `esp3dTranslationService.end()` 和 `esp3dTranslationService.begin()` 以重新加载 `.lng` 二进制包。关于完整的翻译流程和二进制格式，请参阅 [translations.md](translations.md)。

---

### 3. 主题系统

#### 3.1 ThemeTokens —— 语义颜色词汇

26 个 RGBA 令牌存储在 DRAM 中（共 104 字节，格式 `0xRRGGBBAA`）。低字节是 LVGL 的不透明度：

| 分组 | 令牌 | 典型用途 |
|-------|--------|-------------|
| **背景** | `bg_main`, `bg_panel`, `bg_overlay`, `bg_disabled` | 屏幕填充、面板、半透明遮罩层、禁用控件 |
| **文本** | `text_primary`, `text_secondary`, `text_disabled` | 深色背景上的数值、标签、提示 |
| **图标** | `icon_idle` | 静止状态下圆形/虚拟菜单图标的重新着色 |
| **边框** | `border_idle`, `border_focus` | 空闲边框；编码器/触摸焦点环 |
| **强调色填充** | `accent_select`, `accent_active`, `accent_alert`, `accent_action` | 选中、运行、错误、返回/撤销状态 |
| **光晕** | `glow_select`, `glow_active`, `glow_alert`, `glow_action` | 用 LVGL `outline` 模拟霓虹光晕（对应强调色的较暗色调） |
| **强调色上的文本** | `text_on_select`, `text_on_active`, `text_on_alert`, `text_on_action` | 绘制在各强调色背景上的文本/图标 |
| **状态指示器** | `indicator_success`, `indicator_info`, `indicator_error`, `indicator_warning` | 深色背景上的连接指示点、状态标签 |

**令牌访问辅助函数**（内联，零开销）：

```cpp
lv_color_t color = esp3d_token_lv_color(tokens.accent_select); // RGBA → lv_color_t (RGB)
lv_opa_t   opa   = esp3d_token_opa(tokens.accent_select);       // RGBA → alpha byte
uint32_t   rgb   = esp3d_token_rgb(tokens.accent_select);       // RGBA → 0xRRGGBB
```

关于各主题的权威 token 取值、token 命名约定以及设计依据，请参阅 [`docs/ui_resources/theme_palette.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md)。

#### 3.2 调色板存储与回退

```mermaid
flowchart LR
    subgraph Flash
        PART_BLOB["ui_resources 分区\nblobs：主题 0..3\n104 字节 tokens + 24 字节名称"]
        FALLBACK["esp3d_theme_palettes.h\n（编译内置的默认值）\n400 字节 .rodata"]
    end
    subgraph DRAM ["DRAM - 104 字节"]
        TOK["ThemeTokens\ncurrent_theme_"]
    end
    PART_BLOB -- "esp3d_resources_get_blob(THEME_PALETTE_IDS[idx])" --> TOK
    FALLBACK -- "分区不存在，或该主题没有对应的 blob" --> TOK
```

`applyTheme()` 首先尝试从分区 blob 加载 token。如果不可用（旧分区、分区缺失、条目损坏），它会静默回退到编译进固件的调色板——系统仍然完全可用。加载之后会使用 BT.601 亮度进行对比度检查并记录日志，以标记前景色与背景色区分度不足的情况。

#### 3.3 主题名称

每个分区调色板 blob 都可以在 104 字节的颜色块之后附加一个可选的 24 字节显示名称。`loadThemeNames()` 在 `initialize()` 时一次性读取这些名称。如果不存在，`getThemeName()` 会返回 `"Theme 1"` … `"Theme 4"`。

#### 3.4 SD 卡主题更新

```mermaid
sequenceDiagram
    participant UPD  as 更新服务
    participant UI   as esp3d_theme_colors_update_from_sd()
    participant SD   as /esp3dtheme.ini
    participant PART as ui_resources 分区

    UPD->>UI: 在 ESP3DUpdateType::theme_colors 上调用
    UI->>PART: 读取当前调色板数据块 → 基准值
    UI->>SD: 通过 ESP3DConfigFile 解析 [theme1]..[theme4] 各节
    note right of SD: '键:bg_main=0xRRGGBB, accent_select=...\nname=My Theme(可选)'
    loop 所见的每个节
        UI->>PART: esp3d_resources_write_blob(THEME_PALETTE_IDS[i], tokens+name)
    end
    UI-->>UPD: 返回写入数量(0 = 失败)
    UPD->>UPD: 重启(写入后 mmap 视图已过期)
```

INI 值可以是 `0xRRGGBB`（6 位十六进制数字，alpha 通道追加为 `0xFF`）或 `0xRRGGBBAA`（8 位数字，显式指定 alpha）。不完整的节和缺失的键都是合法的 —— 缺失的键会保留当前分区的值。完整的 ini 结构请参见 [`docs/ui_resources/theme_palette.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) 以及 `esp3dtheme.ini.example` 预设文件。

#### 3.5 ThemeStyles — LVGL 样式注册表

`initializeStyles()` 会根据当前生效的 `ThemeTokens` 在 DRAM 中分配约 40 个 `lv_style_t` 结构体。所有屏幕和组件**必须**使用 `UIManager` 的 `apply*Style()` 方法，而不是直接调用 `lv_style_init()`。这样可以保证一次 `setTheme()` 调用就能原子地刷新所有样式：

```mermaid
flowchart TD
    SET[setTheme] --> SAVE[将主题索引持久化到 NVS]
    SAVE --> APPLY[applyTheme]
    APPLY --> LOAD[从分区数据块加载 ThemeTokens，否则使用回退方案]
    LOAD --> RST{styles.initialized?}
    RST -- 是 --> RESET["resetStyles - 对全部约 40 个样式执行 lv_style_reset()"]
    RST -- 否 --> INIT
    RESET --> INIT["initializeStyles - 使用新令牌对全部样式执行 lv_style_init()"]
    INIT --> INV[lv_obj_invalidate active_screen]
```

**样式类别及其 `apply*` API：**

| 类别 | 关键方法 |
|----------|-------------|
| 屏幕 | `applyScreenBackgroundStyle`、`applyScreenContainerStyle`、`applyRotaryContainerStyle`、`applyFramedContainerStyle` |
| 按钮 | `applyButtonDefaultStyle(obj, radius)`、`applyButtonSelectedStyle(obj, state)`、`applyButtonDisabledStyle(obj)` |
| 标签 | `applyLabelStyle(obj, LabelFontSize::small/medium/big)` |
| 容器 | `applyTransparentContainerStyle`、`applyFramedContainerStyle` |
| 状态指示器 | `applyStatusIndicatorStyle`、`applyStatusClickableAreaStyle`、`applyStatusPressCircleStyle` |
| 环形菜单 | `applyCircularMenuContainerStyle`、`applyCircularMenuOuterCircleStyle`、`applyCircularMenuInnerCircleStyle`、`applyCircularMenuCenterRingStyle`、`applyCircularMenuCenterLabelStyle`、`applyCircularMenuOuterArcStyle`、`applyCircularMenuInnerArcStyle`、`applyCircularMenuClickZoneStyle`、`applyCircularMenuHandleStyle` |
| 面板项 | `applyPanelItemStyle(obj, PanelItemStyleState::Default/Focused/Active)` |
| 列表菜单 | `applyListContainerStyle`、`applyListHeaderStyle`、`applyListNodeStyle(obj, selected)`、`tagListNodeStatusColor`、`tagListNodeNonSelectable` |
| 点动 / 探测 | `applyAxisButtonStyle(obj, active)`、`applyPinLabelStyle(obj, inverted)`、`applyProgressBarStyle`、`applyPotentiometerBarStyle` |
| 状态屏幕 | `applySpindleButtonStyle(obj, active)`、`applyPinIndicatorStyle(obj, active)`、`applyJobProgressBarStyle` |
| 探测屏幕 | `applyParamButtonStyle(obj, focused)` |
| 范围编辑器 | `applyRangeArcStyle(obj)`（弧形轨道、数值指示器、旋钮） |
| 通用 / 模态 | `applyTitleSectionStyle`、`applyMessageListStyle`、`applyContentBoxStyle`、`applyTextareaInputStyle`、`applyTextareaCursorStyle`、`applySpinnerStyle`、`applyMessageBoxStyle` |

> **样式共享规则：** 样式是共享对象——**不要**对已设置样式的控件调用 `lv_obj_remove_style_all()`。请使用 `lv_obj_remove_style(obj, &style, part)` 移除某个特定样式，同时保持其他样式不变。

关于完整的各屏幕样式清单、视觉检查清单以及设计决策，请参见 [`docs/ui_resources/ui_style_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md)。

#### 3.6 `applyListNodeStyle` — 特殊传播逻辑

`applyListNodeStyle()` 处理了 LVGL 的一个继承边界情况：类样式会阻止 token 通过子标签继承。该方法直接在子标签对象上设置 `text_on_active`（选中节点）或 `text_primary`（未选中）。两个 LVGL 用户标志用于控制单个节点的行为：

| 标志 | 含义 |
|------|---------|
| `LV_OBJ_FLAG_USER_1` | 节点使用状态颜色（例如指示器）——跳过文本重新着色 |
| `LV_OBJ_FLAG_USER_2` | 节点不可选择——跳过选中样式 |

#### 3.7 UI 声音与操作期间的声音状态

`esp3d_ui.h` 将 UI 声音宏映射到声音模块（`main/modules/buzzer/`，参见 [sound_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/sound_system.md)）的语义事件；音调本身由声音模块定义（编译进固件的默认值，可从 `ui_resources` / `/esp3dsound.ini` 覆盖），而不是在 UI 中定义：

| 宏 | 事件 |
|---|---|
| `ESP3D_SELECTION_BEEP` | `ESP3DSoundEvent::selection` |
| `ESP3D_MOVEMENT_BACKWARD_BEEP` / `_FORWARD_BEEP` | `backward` / `forward` |
| `ESP3D_ACTIVE_ITEM_BEEP` | `active_item` |
| `ESP3D_RESPONSE_NO_BEEP` | `response_no` |
| `ESP3D_ERROR_BEEP` | `error` |
| `ESP3D_BACK_BEEP` | `back` |
| `ESP3D_LOCK_BEEP` / `ESP3D_UNLOCK_BEEP` | `lock` / `unlock` |
| `ESP3D_WAKEUP_SOUND` / `ESP3D_SUCCESS_SOUND` / `ESP3D_STARTING_SOUND` | `wakeup` / `success` / `startup` |

若未启用 `ESP3D_BUZZER_FEATURE`，这些宏为空。`ESP3D_TICK_BEEP` 已不再存在。

`ESP3D_SAVE_SOUND_STATE_AND_DISABLE` / `ESP3D_RESTORE_SOUND_STATE` 调用 `esp3d_sound.muteAndSave()` / `esp3d_sound.restoreMute()`，以便在静默操作期间抑制声音。计数器（`mute_count`）支持嵌套调用；当计数回到 0 时，会恢复之前保存的启用状态：

```cpp
ESP3D_SAVE_SOUND_STATE_AND_DISABLE   // → esp3d_sound.muteAndSave()
// ... silent operation ...
ESP3D_RESTORE_SOUND_STATE            // → esp3d_sound.restoreMute()
```

---

### 4. 资源系统 — `esp3d_resources.cpp`

资源系统会将整个 `ui_resources` 存储器分区映射到内存，并在启动时把图片、字体和数据块解析为可供 LVGL 使用的描述符。完整的二进制格式规范、分区表配置以及构建流水线集成，请参阅 [`docs/ui_resources/development.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md)。

#### 4.1 分区二进制布局

```
Offset 0
┌───────────────────────────────────────────┐
│  PartitionHeader  (24 bytes)              │
│  magic="ESP3", variant_key[12],           │
│  num_images, num_fonts, data_section_off  │
├───────────────────────────────────────────┤
│  ImageDirEntry[num_images]  (20 B each)   │
│  id, cf, w, h, stride,                    │
│  data_offset, data_size                   │
├───────────────────────────────────────────┤
│  FontDirEntry[num_fonts]  (16 B each)     │
│  id, data_offset, data_size, slot_size    │
│  (theme palette blobs share this space)   │
├───────────────────────────────────────────┤  ← data_section_offset
│  DATA SECTION                             │
│  ├─ Image pixel data  (XIP read)         │
│  ├─ Font blobs (header+bitmaps, XIP)     │
│  └─ Theme palette blobs (104 B + name)   │
└───────────────────────────────────────────┘
```

`variant_key`（12 字节，以 null 填充的 ASCII）必须与 `RESOURCES_VARIANT` 编译期常量一致。若不一致，系统会记录日志，所有资源将保持其编译时内置的回退值——系统仍可正常工作。

#### 4.2 图片解析

```mermaid
flowchart LR
    DIR["ImageDirEntry\nid, cf, w, h, stride\ndata_offset, data_size"]
    MAP["静态 ID→lv_image_dsc_t* 映射\n由 ESP3D_IMAGES_LIST 宏构建"]
    DSC["lv_image_dsc_t\nheader.cf/w/h/stride\ndata → flash XIP 指针"]
    FALL["g_fallback_img_dsc\n编译内置的 L8 灰度\n24×24 或 32×32"]
    DIR -->|ID 查找| MAP
    MAP -->|匹配| DSC
    MAP -->|无匹配| FALL
```

所有图像描述符默认使用 `g_fallback_img_dsc`（一个按分辨率匹配的 L8 灰度占位符，在编译时由 `RESOURCES_ICON_SIZE` 选择）。在分区目录中找到的图像会就地覆盖默认描述符。

#### 4.3 字体加载 — XIP + 影子模式

字体字形位图保留在 flash 中（通过 XIP 缓存读取——零 DRAM 拷贝）。只有小型的指针解析结构驻留在 DRAM 中：

```mermaid
flowchart LR
    subgraph Flash["Flash（XIP）"]
        BLOB["字体数据块\nFontBlobHeader (48 B)\nglyph_bitmap[]\nglyph_dsc[]"]
    end
    subgraph DRAM["DRAM（约 150-250 字节/字体）"]
        SHADOW["Esp3dFontShadow\ncmaps[ESP3D_FONT_MAX_CMAPS]\nkern 联合（pairs 或 classes）\ndsc: lv_font_fmt_txt_dsc_t"]
    end
    BLOB -->|"load_font()\n偏移修正，无像素 memcpy"| SHADOW
    SHADOW -->|dsc 指针| LV["lv_font_t\nget_glyph_dsc → flash\nget_glyph_bitmap → flash"]
```

`ESP3D_FONT_MAX_CMAPS = 5` 是针对中等字号字体的 5 个 cmap 范围调优的。`load_font()` 在构造任何指针之前，都会依据 `font_size` 校验每个表的偏移量——魔数有效但内容损坏的 blob 会被拒绝，而不是在渲染时产生越界的 flash 读取。

两个 `static_assert` 断言用于校验布局假设：
- `LV_FONT_FMT_TXT_LARGE == 0` —— cmap/kern 二进制布局所必需
- `sizeof(lv_font_fmt_txt_glyph_dsc_t) == 8` —— 字形描述符数组步长所必需

#### 4.4 Blob 访问（主题调色板）

主题调色板 blob 存储在 `FontDirEntry` 槽位中，与字体共用同一目录和 ID 命名空间。`esp3d_resources_get_blob(id, &size)` 直接返回指向 mmap 分区内部的 const 指针——只要分区仍处于映射状态，且没有 `esp3d_resources_write_blob()` 调用使其失效，该指针就一直有效。

#### 4.5 回退策略

| 资源 | 分区不可用时的回退方案 |
|----------|----------------------------------------|
| 图像不在目录中 | `g_fallback_img_dsc` —— 构建分辨率的 L8 灰度占位符 |
| 字体不在目录中 | `lv_font_montserrat_14`（内置于 LVGL） |
| 主题调色板 blob 缺失 | `THEME_PALETTES[]` 编译进 FLASH 的默认值（400 字节 `.rodata`） |
| 分区缺失或变体错误 | 所有图像/字体保持回退状态；系统仍可正常工作 |

#### 4.6 SD 补丁机制

可以通过把文件放到 SD 卡的 `/esp3dres/` 中来应用单个资源的覆盖，而无需重新刷写整个固件：

```mermaid
sequenceDiagram
    participant UPD  as 更新服务
    participant PATCH as esp3d_resources_patch_sd()
    participant SD   as /esp3dres/
    participant PART as ui_resources 分区

    UPD->>PATCH: 调用 ESP3DUpdateType::resource_patches
    PATCH->>SD: opendir /esp3dres
    loop 每个 *.bin（图像）或 *.fnt（字体）
        PATCH->>SD: fread PatchImageHeader / PatchFontHeader
        PATCH->>PART: 重新读取分区目录
        PATCH->>PART: 校验 id / 尺寸 / 槽位大小
        PATCH->>PART: 通过 patch_write_to_partition() 执行扇区 R-M-E-W
        PATCH->>SD: 重命名为 *.ok（成功）或 *.bad（失败）
    end
    PATCH-->>UPD: 返回已应用的数量
```

- `*.bin` 镜像补丁：必须与现有目录项的 `cf`、`w`、`h`、`stride` 和 `data_size` 匹配。
- `*.fnt` 字体补丁：blob 必须能容纳在 `slot_size` 之内（带填充的槽位允许使用更小的替换文件）。目录中的 `data_size` 字段会在数据写入完成后，通过单独的一次扇区写入原子地更新。
- 如果在数据写入与重命名之间发生掉电，文件将保持未重命名状态；补丁会在下次启动时被安全地重新应用。

完整的 SD 卡更新流程参见 [`docs/guides/ui_resources_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md)。

---

### 5. 快照系统 — `esp3d_snapshot.h`

启用 `ESP3D_SNAPSHOT_FEATURE` 后，`snapshot_state_t` 会在多个 BSP 刷新回调之间跟踪一次实时的屏幕捕获：

| 字段 | 类型 | 用途 |
|-------|------|---------|
| `file` | `FILE*` | 打开的输出文件，用于接收原始像素行 |
| `error` | `volatile bool` | 写入失败时由刷新回调设置的错误标志 |
| `expected_pixels` | `uint32_t` | 用于判断捕获完成的整帧像素总数 |
| `captured_pixels` | `volatile uint32_t` | 每次刷新调用递增的计数器 |
| `mutex` | `SemaphoreHandle_t` | 串行化对状态结构体的并发访问 |
| `initialized` | `volatile bool` | 防止刷新钩子访问未初始化的状态 |
| `ongoing` | `volatile bool` | 捕获进行中的标志；保护 BSP 刷新钩子路径 |

全局实例 `g_snapshot` 在 `esp3d_snapshot.h` 中声明，并由 BSP 刷新回调以及 `main/core/esp3d_lvgl.cpp` 中的 `esp3d_snapshot_deinit()` 共同使用。

---

### 6. 翻译 ID 映射 — `esp3d_translations_id_map.h`

提供 `.lng` 二进制包中使用的数字文件 ID 与整个 UI 源码中使用的强类型 `ESP3DLabel` 枚举之间的双向查找。

```cpp
// Flash-stored lookup table (X-macro generated from .inc definition files)
static const ESP3DTranslationIdEntry ESP3DTranslationIdMap[];

// Bidirectional API (inline, linear scan):
ESP3DLabel label = getLabelFromFileId(file_id);            // .lng numeric ID → enum
uint16_t   id    = getFileIdFromLabel(ESP3DLabel::btn_ok); // enum → .lng numeric ID
```

该表存储在 `.rodata`（flash）中，以避免 DRAM 压力。未知的文件 ID 会返回 `ESP3DLabel::unknown_index`；未知的标签会返回 `UINT16_MAX`。

有关完整的 `.lng` 二进制格式和 `ESP3DTranslationService` 处理流程，请参阅 [translations.md](translations.md)。

---

## 数据流图

### 完整初始化流程

```mermaid
flowchart TD
    MAIN["main.cpp\napp_main"]
    XUI["esp3dXui.begin()"]
    TASK["tft_ui_task\n（固定于核心 1）"]
    CA["create_application()"]
    UM_INIT["ui_manager.initialize()"]
    RES_INIT["esp3d_resources_init()"]
    MMAP["spi_flash_mmap\nui_resources 分区"]
    IMG["解析图像\n→ lv_image_dsc_t[]"]
    FONT["加载字体\n→ Esp3dFontShadow + lv_font_t"]
    BLOB["保留字体目录\n以供 get_blob() 使用"]
    THEME_N["loadThemeNames()"]
    VALS["esp3dXValues.initialize()"]
    TRANS["esp3dTranslationService.begin()"]
    SETT["loadStateFromSettings()\nNVS → 方向/主题/语言/锁定"]
    APPLY["applyTheme()\n分区 blob 或回退 → ThemeTokens"]
    STYLES["initializeStyles()\nThemeTokens → ~40 lv_style_t"]
    SPLASH["启动画面\nlv_timer_handler() 首帧"]
    SEM["notifyFirstFrameRendered()"]

    MAIN --> XUI --> TASK
    TASK --> CA --> UM_INIT
    UM_INIT --> RES_INIT --> MMAP --> IMG & FONT & BLOB
    UM_INIT --> THEME_N
    UM_INIT --> VALS
    UM_INIT --> TRANS
    UM_INIT --> SETT --> APPLY --> STYLES
    CA --> SPLASH --> SEM
```

### 主题切换流程

```mermaid
sequenceDiagram
    participant SCR as 设置界面
    participant UM  as UIManager
    participant NVS as NVS
    participant PAR_X as ui_resources 分区
    participant LV  as LVGL

    SCR->>UM: setTheme(Theme::Theme_2)
    UM->>NVS: writeByte(esp3d_theme_color, 2)
    UM->>UM: applyTheme()
    UM->>PAR_X: esp3d_resources_get_blob(THEME_PALETTE_IDS[2])
    alt Blob 存在
        PAR_X-->>UM: ThemeTokens（104 B）+ 可选名称
    else 分区不存在或没有 blob
        UM->>UM: 使用 THEME_PALETTES[2] 内置回退方案
    end
    UM->>UM: 记录对比度合理性检查日志（BT.601 亮度）
    UM->>UM: resetStyles() - lv_style_reset 重置约 40 个样式
    UM->>UM: initializeStyles() - 使用新 token 调用 lv_style_init
    UM->>LV: lv_obj_invalidate(active_screen)
```

### 资源 SD 补丁流程

```mermaid
flowchart LR
    SD["/esp3dres/icon_home.bin\nPatchImageHeader + 像素"] --> PATCH
    PATCH["esp3d_resources_patch_sd()"] --> VALID{"校验\nid / 尺寸 / slot_size"}
    VALID -- 成功 --> RMEW["扇区 R-M-E-W\n写入分区"]
    RMEW --> REN_OK["重命名 → icon_home.ok"]
    VALID -- 失败 --> REN_BAD["重命名 → icon_home.bad"]
```

---

## 与其他模块的集成

| 模块 | 关系 |
|--------|-------------|
| [Core_Platform_&_Infrastructure.md](Core_Platform_and_Infrastructure.md) | `UIManager` 通过 `esp3dXsettings` 读写 NVS；在方向变化时通知 `ESP3DValues`；全程使用 `esp3d_log` 宏 |
| [Hardware_Peripheral_Drivers.md](Hardware_Peripheral_Drivers.md) | `ESP3DXUi` 启动 `RenderingClient`；BSP 的 `lvgl_flush_cb` / `increase_lvgl_tick` 由各开发板的 `board_init.c` 提供 |
| [values.md](values.md) | 在 LVGL tick 循环中调用 `esp3dXValues.handle()`，无需轮询即可将可观察值的变化传播到 UI 控件 |
| [translations.md](translations.md) | `UIManager::setLanguage()` 重启 `ESP3DTranslationService`；`ESP3DTranslationIdMap` 将 `.lng` 包中的数字 ID 映射为所有 UI 源码中使用的 `ESP3DLabel` 枚举值 |

---

## 关键约束

| 规则 | 理由 |
|------|-----------|
| 所有 `lv_obj_*` / `lv_style_*` 调用都必须位于 `_lock_acquire` / `_lock_release` 之内，或在 LVGL 事件/定时器回调中 | LVGL 在 Core 1 上严格单线程 |
| 切勿在事件回调中销毁 LVGL 对象 | 使用 `lv_timer_create()` 创建清理定时器 —— 参见 [`docs/architecture/screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) |
| `initializeStyles()` / `resetStyles()` 只能从 LVGL 任务中调用，或在其启动之前调用 | `lv_style_*` API 不是线程安全的 |
| 切勿对通过 `apply*Style()` 设置样式的控件调用 `lv_obj_remove_style_all()` | 样式是共享对象；移除全部样式会将它们从共享池中剥离，从而影响所有使用同一样式的其他控件 |
| `esp3d_resources_init()` 是幂等的 —— 可以多次安全调用 | 由 `g_img_base != nullptr` 检查进行保护 |
| 调用 `esp3d_resources_write_blob()` 之后，mmap 视图会失效 | 更新服务必须在写入成功后立即重启 |
| 资源与主题更新路径中的所有 `calloc`/`malloc` 都必须检查返回值 | 系统运行在受限的堆上（BT 模式下可用堆低至 10 KB）；任何分配失败都必须记录日志，并附上总空闲量和最大块 |
| 必须满足 `LV_FONT_FMT_TXT_LARGE == 0` | `load_font()` 所假设的字体 blob 二进制布局要求如此；在构建时通过 `static_assert` 校验 |

---

## 相关文档

| 文档 | 内容 |
|----------|---------|
| [`docs/architecture/screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | 屏幕基础类型，`GenericScreen` / `CircularMenuScreen` / `ListMenuScreen` 的继承与注册模式 |
| [`docs/architecture/screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) | 基于定时器的安全屏幕切换模式；用于安全销毁对象的清理定时器惯用法 |
| [`docs/ui_resources/development.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) | `ui_resources` 分区的二进制格式（字节映射）、`esp3d_resources.h` 完整 API、`generate_resources.py`、SD 卡更新机制 |
| [`docs/ui_resources/theme_palette.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) | 权威的 26 个 token 参考；各主题的 RGBA 值；设计约定 |
| [`docs/ui_resources/ui_style_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) | `ThemeStyles` 架构；完整的 `apply*` 目录；各屏幕的样式清单与视觉审查检查表 |
| [`docs/guides/ui_resources_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md) | 如何添加/修改图标和字体；重新生成 `ui_resources.bin`；SD 卡更新与无需 PC 的工作流程 |
| [`docs/guides/esp3d_log_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md) | `esp3d_log` / `esp3d_log_d` 宏，以及 `esp3d_system_message_hook_log_errors()` 所使用的钩子注册 |
| [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | 堆碎片指导；为什么 `largest_free_block` 比总空闲堆更重要 |


## 设计文档（代码仓库）

- [Lvgl 刷新优化指南](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/Lvgl%20refresh%20optimization%20guide.md)
- [ui_resources_customization](https://github.com/luc-github/ESP3D-X/blob/main/docs/user%20documentation/ui_resources_customization.md)
