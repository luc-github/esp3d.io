---
title: "UI 框架与屏幕"
---

# UI 框架与屏幕

## 目的

`UI_Framework_&_Screens` 模块（`main/display/`）是 Pibot CNC Pendant 固件完整的显示与交互层。它负责屏幕上的每一个像素：LVGL 任务生命周期、主题系统、从闪存加载资源、屏幕导航、可复用控件组件，以及所有 CNC 固件专用的 UI 屏幕。它仅在 **Core 1** 上运行，并且是整个代码库中唯一调用 LVGL API 的地方。

该模块分为四个层级：

| 层级 | 子模块 | 职责 |
|------|-----------|----------------|
| 基础层 | `ui_core` | LVGL 任务运行器、`UIManager`、主题令牌/样式、闪存资源加载器 |
| 组件层 | `ui_components` | 可复用控件：圆形菜单、列表菜单、面板、虚拟按钮、自定义键盘 |
| 屏幕层 | `common_screens`, `activity_monitoring` | 与传输方式无关的屏幕（启动画面、输入、消息框、扫描、设置选择器） |
| CNC 固件 UI | `cnc_shared`, `fluidnc_module`, `grbl_module`, `grblhal_module` | 机器专用屏幕：主界面、点动、状态、G 代码状态、文件、探测、换刀 |

在 CNC 手持控制器 UI 旁边还存在另外两个 UI 构建，由 CMake 选择：

| 构建 | 文件夹 | 状态 |
|---|---|---|
| **小型 UI 层级**（`UI_TIER=SMALL` → `ESP3D_UI_SMALL`） | `main/display/small_ui/`（`ESP3DSmallUi`） | 面向小屏幕（1.47" 172×320）的基础、自包含只读仪表盘。不使用手持控制器 UI 的任何内容：自有 LVGL 任务，仅使用内置的 LVGL 字体和符号（不使用 `ui_resources`）。页面由开发板上的翻页按钮切换：(1) 远程连接图标（WiFi STA / AP / USB / BT）、网络状态、IP、作业或更新进度弧线；(2) SD 卡状态和 SSID。`cmake/sanity_check.cmake` 只接受 `SMALL`（或未设置），并要求 `TFT_UI_SERVICE=ON` |
| **3D 打印机 UI**（`TARGET_FW_MARLIN` / `REPETIER` / `SMOOTHIEWARE`） | `main/display/3dprinter/` | 基础框架：主屏幕、设置屏幕头部和宏管理器；其他文件夹中只有 `dummy.c` 占位文件 |

---

## 架构

### 模块概述

```mermaid
graph TD
    subgraph UI_Framework_and_Screens["UI 框架与界面 (main/display/)"]
        direction TB
        CORE["ui_core\nesp3d_x_ui / UIManager\n主题系统 / 资源"]
        COMP["ui_components\nCircularMenu / ListMenu\nPanel / VirtualButtons\nCustomKeyboard"]
        COMMON["common_screens\nSplash / Input / MessageBox\nNetworkScan / SettingsPickers\nConnectionStatus / Update"]
        ACT["activity_monitoring\n屏幕超时 / 背光渐暗"]
        SHARED["cnc_shared\nMain / Jog / Status / GcState\nSettings / Macros\nFirmwareStatus / CriticalAlert"]

        subgraph Firmware_Modules["固件专用模块"]
            FLUID["fluidnc_module\nConnectionStatus\nChangeTool / Files / Probe"]
            GRBL["grbl_module\nConnectionStatus\nChangeTool / Files / Probe\n屏幕路由"]
            GRBLHAL["grblhal_module\nConnectionStatus\nChangeTool / Files / Probe\n屏幕路由"]
        end

        CORE --> COMP
        CORE --> COMMON
        COMP --> COMMON
        COMP --> SHARED
        COMMON --> SHARED
        ACT --> SHARED
        SHARED --> Firmware_Modules
    end

    subgraph Platform["核心平台与基础设施"]
        VALS["ESP3DValues\n(可观察系统)"]
        SETS["ESP3DSettings (NVS)"]
        TRANS["ESP3DTranslationService"]
        LOG["esp3d_log"]
    end

    subgraph Hardware["BSP / 硬件驱动"]
        BSP["board_init.c\nlvgl_flush_cb / increase_lvgl_tick"]
        BL["disp_backlight"]
        PART["ui_resources 分区\n(flash, XIP)"]
    end

    subgraph CNC["CNC 固件集成"]
        GH["esp3dGcodeHandler\n(按固件目标)"]
    end

    CORE -->|读/写| SETS
    CORE -->|通知方向| VALS
    CORE -->|语言切换时重启| TRANS
    CORE -->|spi_flash_mmap| PART
    CORE -->|绑定到核心 1 的任务| BSP
    ACT -->|backlight_set| BL
    ACT -->|订阅 server_status| VALS
    SHARED -->|订阅可观察量| VALS
    Firmware_Modules -->|sendGcode| GH
    GH -->|更新可观察量| VALS
```

### LVGL 任务生命周期

```mermaid
sequenceDiagram
    participant Boot as main.cpp（app_main）
    participant XUi  as ESP3DXUi
    participant Task as tft_ui_task（核心 1）
    participant UM   as UIManager
    participant LVGL as LVGL

    Boot->>XUi: esp3dXui.begin()
    XUi->>Task: xTaskCreatePinnedToCore(Core 1)
    Task->>UM: ui_manager.initialize()
    UM->>UM: esp3d_resources_init() → spi_flash_mmap
    UM->>UM: esp3d_sound.reloadDefinitions()（蜂鸣器构建版本）
    UM->>UM: loadThemeNames
    UM->>UM: esp3dXValues.initialize()
    UM->>UM: esp3dTranslationService.begin()
    UM->>UM: criticalAlert::begin()（CNC 目标）
    UM->>UM: loadStateFromSettings / applyTheme / initializeStyles
    Task->>LVGL: create_application() → splash_screen::create()
    loop 每个 LVGL tick
        Task->>LVGL: _lock_acquire
        Task->>LVGL: esp3dXValues.handle()
        Task->>LVGL: lv_timer_handler()
        Task->>LVGL: _lock_release
    end
    Task-->>XUi: notifyFirstFrameRendered()
    Boot->>XUi: waitFirstFrameRendered(timeout_ms)
```

### 主题与样式流水线

```mermaid
flowchart LR
    PART["ui_resources 分区\nblob：theme 0..3\n104 字节 tokens + 名称"]
    FALLBACK["esp3d_theme_palettes.h\n内置默认值"]
    TOKENS["ThemeTokens\n26 个语义化 RGBA token\n（背景、文本、强调色、辉光、\n指示器分组）"]
    STYLES["ThemeStyles\n约 40 个 lv_style_t 对象\napply* API"]
    WIDGETS["LVGL 控件\n（所有界面与组件）"]

    PART -->|"esp3d_resources_get_blob()"| TOKENS
    FALLBACK -->|"分区缺失或已过期"| TOKENS
    TOKENS -->|"initializeStyles()"| STYLES
    STYLES -->|"applyButtonDefaultStyle()\napplyListNodeStyle()\napplyCircularMenuStyle()\n…"| WIDGETS
```

### 屏幕导航（CNC 共享流程）

```mermaid
stateDiagram-v2
    [*] --> Splash
    Splash --> Main : 连接已建立或超时
    Main --> Jog : 菜单分区 → 点动
    Main --> Status : 菜单分区 → 状态
    Main --> Settings : 菜单分区 → 设置
    Main --> FirmwareStatus : 菜单分区 → 控制台
    Settings --> SettingsList : 子设置
    Settings --> Information : 关于
    Status --> GcState : 视图 3,解析器状态
    GcState --> Status : 返回
    SettingsList --> RangeEditor : 手轮灵敏度
    RangeEditor --> SettingsList : 设置 / 返回
    Status --> ChangeTool : 已请求 M6(固件事件)
    Jog --> ChangeTool : 用户导航
    ChangeTool --> Probe : 可选刀具探针
    Probe --> ChangeTool : 返回结果
    Status --> Files : 文件菜单
    Files --> Status : 作业已启动
    Files --> MessageBox : 确认 / 删除
    MessageBox --> Files : 返回
    Settings --> ConnectionStatus : 传输信息
    Settings --> WiFiScan : 连接到 WiFi
    Settings --> ServerScan : 连接到 TCP 服务器
    Settings --> BtScan : 连接到 BT 主机
    Settings --> Baudrate : 波特率选择
    Settings --> Language : 语言选择器
    Settings --> ScreenTimeout : 超时选择器
    Settings --> Polling : 轮询间隔选择器
    Settings --> OutputSelection : 传输方式选择器
    Jog --> Input : 编辑步长/进给速率
    Status --> Input : 编辑覆盖值
    Input --> Jog
    Input --> Status
```

**关键警报**（`main/display/cnc/components/critical_alert.cpp`）不是导航目标：它订阅 `critical_alert` 值，并在 UI 之外产生的某个条件需要用户介入时（输入溢出、Recover 操作），在当前活动屏幕之上打开一个消息框。

### 工作单位（英寸 / 毫米）

两个共享头文件承载了多个屏幕所使用的单位逻辑：

- `main/display/esp3d_unit_sections.h` — 点动步长 / 进给速度列表为每个工作单位保存一个分段（`mm;0.01;0.1;1;10;in;0.001;0.01;0.1;1`）；分段由 G20 / G21 选择，从不进行任何换算。
- `main/display/cnc/screens/position_unit.h` — 位置旁边的 `mm` / `in` 标签遵循**报告单位**（`$13` / `report_inches`），而不是 G20 / G21；位置按钮上活动的 WCS 徽标也是如此。

详情：[jog_unit_lists.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/jog_unit_lists.md)、[inch_mm_units_reference.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/inch_mm_units_reference.md)。

### 组件层级结构

```mermaid
classDiagram
    class RotaryBaseComponent {
        <<abstract>>
        +handleEncoderEvent(lv_event_t*)
        +setDebounceThreshold(int64_t)
        #processEncoderStep(dir, step, total)*
    }
    class CircularMenuComponent {
        +showMenu()
        +simulate_click(section_id)
        +updateOrientation(orientation)
        +updateThemeColor()
        +enableEncoderFor(index)
        +prepareForDestruction()
    }
    class ListMenuComponent {
        +move_up() / move_down()
        +updateItemList(items, count)
        +setEncoderInterceptCallback(cb)
        +prepareForDestruction()
    }
    class PanelComponent {
        +addItem(obj, values) int32_t
        +setFocusedItem(id)
        +enableEncoderFor(mode)
        +activateItem(id)
        +prepareForDestruction()
    }
    class VirtualButtonsComponent {
        +update_button(idx, icon, enabled)
        +simulate_click(idx)
        +updateOrientation(orientation)
        +attachSwitchEmulation(obj, n)$
        +prepareForDestruction()
    }
    class customKeyboard {
        <<namespace>>
        +create(KeyboardConfig) lv_obj_t*
        +set_type(obj, KeyboardType)
        +finalize_numeric_input(obj, allowLeadingZeros)
    }
    RotaryBaseComponent <|-- CircularMenuComponent
    RotaryBaseComponent <|-- ListMenuComponent
    RotaryBaseComponent <|-- PanelComponent
```

---

## 核心组件文档

| 子模块 | 路径 | 关键文件 | 文档 |
|-----------|------|-----------|---------------|
| **ui_core** — LVGL 任务、UIManager、主题、资源 | `main/display/` | `esp3d_x_ui.h/cpp`, `esp3d_ui.h/cpp`, `esp3d_resources.cpp`, `esp3d_snapshot.h`, `esp3d_translations_id_map.h` | [`docs/architecture/screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md), [`docs/ui_resources/development.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md), [`docs/ui_resources/theme_palette.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md), [`docs/ui_resources/ui_style_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) |
| **ui_components** — 可复用控件 | `main/display/components/` | `circular_menu_component.h`, `list_menu_component.h`, `panel_component.h`, `virtual_buttons_component.h`, `custom_keyboard_component.h/cpp` | [`docs/architecture/Input_system.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md), [`docs/architecture/screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) |
| **common_screens** — 与传输方式无关的屏幕 | `main/display/screens/` | `generic_screen.h`, `circular_menu_screen.h`, `list_menu_screen.h`, `input_screen.*`, `message_box_screen.*`, `splash_screen.*`, `wifi_scan_screen.*`, `connection_status_screen.*`, `range_editor_screen.*` | [`docs/architecture/screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md), [`docs/architecture/screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) |
| **activity_monitoring** — 屏幕超时/背光 | `main/display/activity_monitoring.cpp` | `activity_monitoring.cpp/.h` | `components/esp3d_activity_manager/` |
| **cnc_shared** — 共享的 CNC 屏幕 | `main/display/cnc/screens/` | `main_screen.cpp`, `jog_screen.cpp`, `status_screen.cpp`, `settings_screen.cpp`, `macros_screen.cpp`, `macro_manager.h/cpp`, `firmware_status_screen.cpp`, `information_screen.cpp`, `gc_state_screen.cpp`, `position_unit.h`；`components/critical_alert.cpp` | [`docs/ux_flows/`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/) |
| **fluidnc_module** — FluidNC 专用界面 | `main/display/cnc/fluidnc/` | `connection_status.h`, `change_tool_screen.cpp`, `files_screen.cpp`, `probe_screen.cpp` | [`docs/ux_flows/`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/) |
| **grbl_module** — grbl 专用界面 | `main/display/cnc/grbl/` | `esp3d_screen_type.cpp`, `connection_status.h`, `change_tool_screen.cpp`, `files_screen.cpp`, `probe_screen.cpp` | [`docs/ux_flows/`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/) |
| **grblhal_module** — grblHAL 专用界面 | `main/display/cnc/grblhal/` | `esp3d_screen_type.cpp`, `connection_status.h`, `change_tool_screen.cpp`, `files_screen.cpp`, `probe_screen.cpp` | [`docs/ux_flows/`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/) |

### 相关文档

| 主题 | 文档 |
|-------|---------|
| 屏幕架构、`GenericScreen` 基类、注册模式 | [`docs/architecture/screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) |
| 基于定时器的安全屏幕切换惯用法 | [`docs/architecture/screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) |
| 输入系统（编码器、按键、开关、电位器） | [`docs/architecture/Input_system.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) |
| 显示驱动架构（SPI / RGB / I80、方向计算） | [`docs/architecture/display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) |
| `ui_resources` 分区二进制格式、`generate_resources.py`、SD 更新 | [`docs/ui_resources/development.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) |
| 26 个语义化颜色标记、各主题的 RGBA 值、设计约定 | [`docs/ui_resources/theme_palette.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) |
| `ThemeStyles` 架构、`apply*` 目录、各屏幕样式清单 | [`docs/ui_resources/ui_style_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) |
| 添加/修改图标与字体、SD 卡更新流程 | [`docs/guides/ui_resources_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md) |
| FluidNC / grblHAL 逐屏 UX 流程 | [`docs/ux_flows/`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/) |
| UI 声音（语义化 `ESP3DSoundEvent` API、`ESP3D_SELECTION_BEEP` …） | [`docs/architecture/sound_system.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/sound_system.md) |
| 编码器点动、手轮灵敏度设置 | [`docs/architecture/handwheel_jog.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/handwheel_jog.md) |
| UI 分级策略（SMALL / MEDIUM / BIG；1.47" 仪表盘） | [`docs/ongoing_reflection/display_dashboard_and_ui_tiers_strategy.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/display_dashboard_and_ui_tiers_strategy.md) |
| 内存限制（堆、碎片、WiFi 与 BT 对比） | [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) |

---

## 关键约束

| 规则 | 原因 |
|------|--------|
| 所有 `lv_obj_*` / `lv_style_*` 调用必须位于 `_lock_acquire` / `_lock_release` 之内，或在 LVGL 事件/定时器回调中 | LVGL 在核心 1 上严格单线程运行 |
| 切勿在事件回调中销毁 LVGL 对象 | 使用 `lv_timer_create()` 创建清理定时器 —— 参见 `screen_transitions_flow.md` |
| `initializeStyles()` / `resetStyles()` 只能从 LVGL 任务中调用，或在其启动之前调用 | `lv_style_*` API 不是线程安全的 |
| 切勿对通过 `apply*Style()` 设置样式的控件调用 `lv_obj_remove_style_all()` | 样式是共享对象；全部移除会使它们从共享池中剥离 |
| 调用 `esp3d_resources_write_blob()` 之后，mmap 视图已失效 | 更新服务必须在 blob 写入成功后立即重启 |
| 显示代码中所有 `calloc`/`malloc` 都必须检查；失败时记录总剩余内存与最大块 | 在蓝牙模式下堆可能降至约 10 KB；静默的分配失败会导致系统崩溃 |
