---
title: "firmware_status 模块"
---

# firmware_status 模块

## 简介

`firmware_status` 模块是一个 CNC 专用的 UI 模块，用于向操作员显示所连接 CNC 固件的实时状态。它由两个互补的部分组成：

| 部分 | 文件 | 作用 |
|---|---|---|
| **FirmwareStatusComponent** | `main/display/cnc/components/firmware_status.h` | 紧凑且始终可见的图标，嵌入在其他屏幕中。点击它会打开全屏视图。 |
| **FirmwareStatusScreen** | `main/display/cnc/screens/firmware_status_screen.h/.cpp` | 全屏视图，带有动态标题栏、可滚动的消息历史以及与上下文相关的控制按钮。 |

这两个部分都是纯粹的使用者。所有 CNC 状态都通过 `esp3dXValues` 可观察总线传递（参见 [values](values.md)），底层数据则由针对目标平台的 GCode 处理程序服务提供（参见 [CNC 固件集成](CNC_Firmware_Integration.md)）。

---

## 架构概述

```mermaid
graph TD
    subgraph Data_Providers["数据提供者（其他模块）"]
        GH["esp3dGcodeHandler\n（CNC 固件解析器）"]
        SH["esp3d_system_message_history\n（手持终端系统日志）"]
        XV["esp3dXValues\n（可观察总线）"]
    end

    subgraph firmware_status_module["firmware_status 模块"]
        FSC["FirmwareStatusComponent\n（嵌入式图标部件）"]
        FSS["FirmwareStatusScreen\n（全屏视图）"]
    end

    subgraph Host_Screens["主机界面"]
        JS["点动界面"]
        SS["状态界面"]
        OS["其他 CNC 界面"]
    end

    GH -->|"firmware_status\nmessage_history"| XV
    SH -->|local_message_history| XV

    XV -->|"subscribe(firmware_status)"| FSC
    XV -->|"subscribe(connection_status)"| FSC
    XV -->|"subscribe(firmware_status\nmessage_history\nlocal_message_history)"| FSS

    FSC -->|嵌入于| JS
    FSC -->|嵌入于| SS
    FSC -->|嵌入于| OS

    FSC -->|点击 → 打开| FSS

    GH -->|"getMessageHistory()"| FSS
    SH -->|"get_history()"| FSS
```

---

## 组件 1：FirmwareStatusComponent

### 用途

`FirmwareStatusComponent` 是一个可复用的 LVGL 控件，宿主屏幕嵌入它，以便让操作员随时一目了然地查看 CNC 固件状态。它是一个可点击的图标：点击后会跳转到 `FirmwareStatusScreen`。

### 配置

```cpp
// firmware_status.h
struct FirmwareStatusConfig {
    lv_align_t align = LV_ALIGN_TOP_LEFT;
    int32_t x_offset = 0;
    int32_t y_offset = 0;
    ESP3DScreenType return_screen = ESP3DScreenType::main;
    void (*prepare_parent_screen_destruction)(void) = nullptr;
};
```

| 字段 | 说明 |
|---|---|
| `align` | LVGL 在父容器内的对齐锚点 |
| `x_offset` / `y_offset` | 相对于锚点的位置偏移 |
| `return_screen` | 操作员关闭 `FirmwareStatusScreen` 时返回的屏幕 |
| `prepare_parent_screen_destruction` | 可选回调，在导航过渡期间宿主屏幕被销毁之前调用 |

### 视觉结构

```
┌─────────────────────────┐
│  [Status Icon]          │  ← lv_img (icon changes with firmware state)
│  [Press Circle]         │  ← feedback circle on tap
└─────────────────────────┘
```

图标图像对应 `ESP3DFirmwareState` 的取值（定义于 `main/display/cnc/esp3d_firmware_states.h`）：

| 状态 | 图标变量 | 含义 |
|---|---|---|
| `Unknown` | `status_s` | 未连接／状态未知 |
| `idle` | `idle_s` | 机器空闲，就绪 |
| `run` | `run_s` | 正在执行任务 |
| `alarm` | `alarm_s` | 报警状态 |
| `check` | `check_s` | 检查模式（空运行） |
| `door` | `door_s` | 门联锁打开 |
| `hold` | `hold_s` | 进给保持生效 |
| `home` | `home_s` | 回零循环 |
| `sleep` | `sleep_s` | 睡眠模式 |
| `jog` | `jog_s` | 点动 |
| `tool` | `tools_s` | 换刀 |
| `error` | `error_s` | 错误状态 |

### 值订阅

| 索引 | 处理函数 | 作用 |
|---|---|---|
| `ESP3DValuesIndex::firmware_status` | `static_on_status_update` | 重绘图标以匹配新的固件状态 |
| `ESP3DValuesIndex::server_status` | `static_on_connection_update` | 根据连接可用性显示或隐藏该组件 |

**输入溢出（a14）：** 当 `gcodeHostService.inputOverflowLatched()` 为 true 时，无论 CNC 处于何种状态，图标都显示 `error`，直到用户在 `FirmwareStatusScreen` 中按下 Restart（这会调用 `gcodeHostService.resetAll()`）。最后收到的状态会保存在 `current_state_` 中。

**主题刷新（a14）：** `updateThemeColor()` 会重新应用按下圆圈边框颜色（`ESP3D_ACCENT_SELECT_COLOR`），并根据 `current_state_` 重绘图标。设置界面会在实时主题预览时以及应用某个主题时调用它。

**构造（a14）：** 构造函数不再抛出异常（调用方使用 `new (std::nothrow)` 并检查 `isValid()`；异常会到达 `std::terminate`）。失败时，它在回滚已完成的操作（值订阅、组件注册）之后提前返回，随后析构函数会跳过 `prepareForDestruction()`。

### 导航流程

```mermaid
sequenceDiagram
    participant Operator
    participant FSC as FirmwareStatusComponent
    participant Timer as open_status_screen_cb（LVGL 定时器）
    participant FSScreen as FirmwareStatusScreen

    Operator->>FSC: 点按图标
    FSC->>FSC: on_click_event()
    FSC->>Timer: lv_timer_create（单次触发）
    Timer->>FSScreen: firmwareStatusScreen::create(config)
    FSScreen-->>Operator: 显示全屏视图
```

定时器间接层使 LVGL 事件回调保持简短且不阻塞（LVGL 约束：事件回调内不得执行繁重工作；不得在事件内部销毁屏幕）。定时器创建完成后，组件会调用 `ui_manager.beginScreenTransition()`：这个全局过渡信号会告知屏幕流程之外的代码（关键告警）有一个过渡正在等待处理（参见 [ui_core.md](ui_core.md)）。

### 静态位置辅助函数

```cpp
static int32_t    get_x_position(bool get_orientation = true);
static int32_t    get_y_position(bool get_orientation = true);
static lv_align_t get_alignment(bool get_orientation = true);
```

这些辅助函数让宿主屏幕在所有显示方向上都能一致地放置该组件，而无需重复编写布局计算代码。

---

## 组件 2：FirmwareStatusScreen

### 用途

`FirmwareStatusScreen` 是全屏详情视图。它提供：
- 一个**状态头部**，其背景色反映固件状态的紧急程度。
- 一个**可滚动的消息列表**，既可以显示远程 CNC 固件消息（`MSG:ERR`、`MSG:INFO`），也可以显示手持控制器自身的本地系统消息。
- **上下文相关的操作按钮**，其图标和行为会随当前固件状态而变化。
- 消息列表的**编码器滚动**（硬件编码器或虚拟按钮滚动模式）。

### 配置

```cpp
// firmware_status_screen.h
struct FirmwareStatusScreenConfig {
    ESP3DScreenType return_screen = ESP3DScreenType::main;
};
```

`return_screen` 是操作员按下返回时重新创建的屏幕。这里没有 `prepare_parent_screen_destruction` 回调，因为父屏幕总是通过 `createScreen()` 重新创建，而不是从保存的状态恢复。

### 屏幕布局

```
┌──────────────────────────────────────────────┐
│ [Icon]  [STATUS TEXT]           title_section │  ← color-coded by state
├──────────────────────────────────────────────┤
│     [RemoteName / LocalName  ⟳]              │  ← source_toggle_bar (clickable)
├──────────────────────────────────────────────┤
│                                              │
│  MSG: Latest message (newest first)          │  ← message_list
│  MSG: Older message                          │    (scrollable, flex-column)
│  MSG: Oldest visible                         │
│  ...                                         │
│                                              │
├──────────────────────────────────────────────┤
│  [Action]     [Secondary]       [Back]       │  ← VirtualButtonsComponent
└──────────────────────────────────────────────┘
```

### 状态 → 视觉映射

| 固件状态 | 标题颜色标记 | 主按钮 | 发送的 GCode | 次按钮 | 发送的 GCode |
|---|---|---|---|---|---|
| `ALARM` | `ESP3D_ACCENT_ALERT_COLOR` | `alarm_off_b` | `$X`（解锁） | `soft_reset_b` | `0x18`（软复位） |
| `HOLD` | `ESP3D_ACCENT_ACTION_COLOR` | `play_b` | `~`（继续） | `status_query_b` | `?`（状态查询） |
| `RUN` | `ESP3D_ACCENT_SELECT_COLOR` | `hold_feed_b` | `!`（进给保持） | `status_query_b` | `?`（状态查询） |
| `JOG` | `ESP3D_ACCENT_SELECT_COLOR` | `stop_jog_b` | `0x85`（点动取消） | `status_query_b` | `?`（状态查询） |
| `IDLE` | `ESP3D_ACCENT_ACTIVE_COLOR` | `soft_reset_b` | `0x18`（软复位） | `status_query_b` | `?`（状态查询） |
| `ERROR` | `ESP3D_ACCENT_ALERT_COLOR` | `soft_reset_b` | `0x18`（软复位） | `status_query_b` | `?`（状态查询） |
| 其他 | `ESP3D_ACCENT_SELECT_COLOR` | `soft_reset_b` | `0x18`（软复位） | `status_query_b` | `?`（状态查询） |

返回按钮（按钮 2）始终导航到 `return_screen`。所有上下文按钮都不会关闭屏幕——操作员可以连续发出多条命令，而无需离开当前视图。

**软复位（a14）：** 在发送 `0x18` 之前，软复位动作会调用 `gcodeHostService.resetAll()`。控制器在复位时会丢弃其缓冲区，因此正在传输中的那一行永远不会被确认，主机将无限期等待；`resetAll()` 会丢弃主机队列，同时清除输入溢出锁存。复位之后会跟随一次状态查询 `?`。

**输入溢出（a14）：** 当 `gcodeHostService.inputOverflowLatched()` 为 true 时，标题会在 CNC 状态之上显示 `ERROR`（并显示 ERROR 按钮组，其中含 Restart），直到 Restart 清除锁存。参见 [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md) 中的“Lost Lines, Input Overflow and Resets”。

次按钮使用 `status_query_b` 图标（带 `?` 的刷新箭头），因此它表示“查询 CNC 状态”，而不是本地刷新。

### 数值订阅

| 索引 | 来源 | 处理程序 | 效果 |
|---|---|---|---|
| `ESP3DValuesIndex::firmware_status` | `esp3dGcodeHandler` | `onFirmwareStatusUpdate` | 更新标题颜色、图标、标题文本和按钮组 |
| `ESP3DValuesIndex::message_history` | `esp3dGcodeHandler` | `onMessageHistoryUpdate` | 当 Remote 来源处于活动状态时重建消息列表 |
| `ESP3DValuesIndex::local_message_history` | `esp3d_system_message_history` | `onMessageHistoryUpdate` | 当 Local 来源处于活动状态时重建消息列表 |

---

## 关键警报（`criticalAlert`）

**文件：** `main/display/cnc/components/critical_alert.h/.cpp`（a14 中新增）。`criticalAlert::begin()` 由 `UIManager::initialize()`（LVGL 任务）调用一次。

当 UI 之外产生的某种状况需要用户介入时，关键警报会**在当前活动屏幕之上**打开一个错误消息框。类型（值 `<kind>[:<details>]`）：

- `overflow` — 输入溢出清除：Error 框，OK = Recover（时序见下文）。
- `mpg_required`（仅 grblHAL，2026-12-03）— 当手持控制器的 MPG 模式设置处于关闭状态时，MPG 端口上出现 `error:78`（见 [grblHAL_pendant_connection_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/grblHAL_pendant_connection_flow.md) §4.5）：InformationWithAction 框“Enable MPG mode in the pendant settings.”，动作按钮 `take_token_b` = 写入 `esp3d_mpg_enabled` = 1 + `requestMpgModeReload()`，OK = 关闭；随后返回活动屏幕。这不是阻塞式警报（未设置 `shown_`）：每一次被拒绝的尝试都会再次触发（处理程序先清除该值再重新设置，因为 ESP3DValues 只在值变化时通知），在消息框显示期间会被丢弃，若在待处理状态下则会被 `overflow` 警报替换。

```mermaid
sequenceDiagram
    participant GH as gcode 主机任务
    participant XV as esp3dXValues
    participant CA as criticalAlert（LVGL 任务）
    participant UIM as UIManager
    participant MB as messageBoxScreen

    GH->>XV: 设置 critical_alert "overflow:<details>"
    XV->>CA: onCriticalAlert()
    CA->>CA: 构建标题 + 内容，启动重试定时器（100 毫秒）
    loop 直到安全
        CA->>UIM: isScreenTransitionPending()? getActiveScreen()? getActiveScreenDestructor()?
    end
    CA->>MB: create(Error, prepare = active screen destructor, OK = onRecover)
    MB-->>CA: 已按下 OK
    CA->>GH: resetAll()，然后 0x18 软复位 + ? 状态查询
```

- gcode host 任务将 `ESP3DValuesIndex::critical_alert` 发布为 `"<kind>[:<details>]"`；空值会清除它（并取消待执行的一次打开）。值回调在 LVGL 任务中运行。
- `overflow` 使用翻译后的 `input_overflow_title` / `input_overflow_msg` 标签，并把详细信息放在括号中；其他任何类型都显示通用错误标题和原始值。
- 打开流程遵循 [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) 的模式 3，析构函数为在 `UIManager::registerScreen()` 中注册的活跃屏幕。定时器每隔 `CRITICAL_ALERT_RETRY_MS`（100 ms）重试一次，直到条件安全为止：有待执行的屏幕切换、没有活跃屏幕、正在运行固件更新（绝不中断），或已经显示了消息框（单实例，它不能替换自身）。
- OK（`onRecover`）调用 `gcodeHostService.resetAll()`，发送软复位（高优先级）和状态查询，消息框返回主屏幕。

---

## 数据流

```mermaid
flowchart LR
    subgraph CNC_Transport["CNC 传输（其他模块）"]
        RX["串口 / BT / USB RX\nesp3d_rendering_client"]
    end

    subgraph GCodeHandler["GCode 处理程序（其他模块）"]
        Parse["processCommand()\n解析 status + MSG: 行"]
        MH["addMessageToHistory()\n_message_history deque\n[pthread_mutex 保护]"]
    end

    subgraph SystemLog["系统日志（其他模块）"]
        SysMsg["esp3d_system_message_history\ndeque [mutex 保护]"]
    end

    subgraph Values["esp3dXValues 总线"]
        FV["firmware_status"]
        MHV["message_history"]
        LMV["local_message_history"]
    end

    subgraph FirmwareStatusScreen["FirmwareStatusScreen（LVGL / Core 1）"]
        FSU["onFirmwareStatusUpdate()\n→ updateStatusDisplay()\n→ updateButtonsForStatus()"]
        MHU["onMessageHistoryUpdate()\n→ refreshMessageList()"]
        GL["getMessageHistory() 快照\n或 get_history() 快照"]
    end

    RX --> Parse
    Parse -->|"set_value(firmware_status)"| FV
    Parse --> MH
    MH -->|"set_value(message_history)"| MHV
    SysMsg -->|"set_value(local_message_history)"| LMV

    FV --> FSU
    MHV --> MHU
    LMV --> MHU
    MHU --> GL
    MH -->|"getMessageHistory()"| GL
    SysMsg -->|"get_history()"| GL
```

### 粘性滚动防抖动

`refreshMessageList()` 仅在视图已滚动到顶部（最新消息）时才重建 LVGL 子列表。如果操作员已向下滚动以查看较早的消息，则传入的更新通知会被静默跳过，直到操作员滚动回顶部。这样可以防止大量传入的固件消息与操作员的滚动位置发生冲突。

---

## 消息来源切换

来源切换栏让操作员无需离开屏幕即可在运行时在两个来源之间切换消息列表：

```
Remote  (default) → esp3dGcodeHandler.getMessageHistory()
                    Shows CNC firmware MSG:ERR and MSG:INFO lines
                    Error lines: ESP3D_INDICATOR_ERROR_COLOR
                    Info lines:  ESP3D_INDICATOR_INFO_COLOR

Local             → esp3d_system_message_get_history()
                    Shows pendant system messages (e.g. resource/theme warnings)
                    Error:   ESP3D_INDICATOR_ERROR_COLOR
                    Warning: ESP3D_INDICATOR_WARNING_COLOR
                    Info:    ESP3D_INDICATOR_INFO_COLOR
```

`onMessageHistoryUpdate()` 将传入的通知索引与当前可见的来源进行比较，仅在两者匹配时才重绘，从而避免为隐藏的来源执行不必要的 LVGL 操作。

---

## 编码器 / 滚动交互

### 硬件编码器（已定义 `ESP3D_HARDWARE_ENCODER_FEATURE`）

屏幕在 `LV_EVENT_KEY` 上注册 `onEncoderEvent()`。每收到一次编码器步进：
1. 检查滚动边界（`lv_obj_get_scroll_top` / `lv_obj_get_scroll_bottom`）。
2. 播放方向提示音（`ESP3D_MOVEMENT_FORWARD_BEEP` / `ESP3D_MOVEMENT_BACKWARD_BEEP`）。
3. 通过 `lv_obj_scroll_by(..., LV_ANIM_ON)` 滚动 `ENCODER_SCROLL_STEP`（15 px）。

### 虚拟按钮（无硬件编码器）

```mermaid
stateDiagram-v2
    [*] --> Normal : 屏幕已创建
    Normal --> ScrollMode : 操作员点击消息列表
    ScrollMode --> Normal : 操作员点击按钮 0（退出滚动模式）
    ScrollMode --> ScrollMode : 按钮 1 → 向上滚动\n按钮 2 → 向下滚动
    Normal --> Normal : 按钮 0 = 上下文操作\n按钮 1 = 次要操作\n按钮 2 = 返回
```

在滚动模式下，按钮 1 和 2 会发出合成的编码器步进（`emitEncoderStep(±1)`），这些步进由 `onEncoderEvent()` 处理，从而把滚动逻辑集中在一处，消除代码重复。

---

## 屏幕生命周期

```mermaid
sequenceDiagram
    participant Caller as 调用方（FirmwareStatusComponent\n或其他屏幕）
    participant FSS as FirmwareStatusScreen
    participant XV as esp3dXValues
    participant UIManager

    Caller->>FSS: firmwareStatusScreen::create(config)
    FSS->>FSS: 创建 GenericScreen（按钮、容器）
    FSS->>FSS: 构建界面（标题区域、切换栏、消息列表）
    FSS->>XV: subscribe(firmware_status)
    FSS->>XV: subscribe(message_history)
    FSS->>XV: subscribe(local_message_history)
    FSS->>UIManager: registerScreen(firmware_status, prepareForDestruction)
    FSS->>FSS: lv_obj_add_event_cb(LV_EVENT_DELETE → onScreenDestroy)
    FSS->>FSS: lv_obj_add_event_cb(LV_EVENT_KEY   → onEncoderEvent)

    note over FSS: 屏幕已激活 - 接收数值更新

    Caller->>FSS: 操作员按下返回
    FSS->>FSS: cleanup_timer_cb → prepareForDestruction()
    FSS->>XV: unsubscribe(firmware_status)
    FSS->>XV: unsubscribe(message_history)
    FSS->>XV: unsubscribe(local_message_history)
    FSS->>FSS: GenericScreen::prepareForDestruction()
    FSS->>FSS: transition_timer_cb → createScreen(return_screen)

    note over FSS: LVGL 删除屏幕对象

    FSS->>UIManager: unregisterScreen(firmware_status)
    FSS->>FSS: 删除 screen_instance_
```

关键的生命周期规则（与整个项目的屏幕切换模式保持一致）：

- **不要在事件回调中直接销毁屏幕。** 所有切换都通过一次性 LVGL 定时器完成（`cleanup_timer_cb` → `prepareForDestruction` → `transition_timer_cb`）。
- `prepareForDestruction()` 是幂等的（由 `is_prepared_for_destruction_` 保护）。如果定时器路径已经执行过，`LV_EVENT_DELETE` 再次调用它是安全的。
- 取消订阅后，所有静态 UI 指针（`title_label_`、`message_list_` 等）都会被设为 `nullptr`，以免过期的订阅回调访问已释放的 LVGL 对象。

---

## 依赖项

```mermaid
graph LR
    FM["firmware_status\n（此模块）"]

    LVGL["LVGL\n（UI 渲染）"]
    XV["esp3dXValues\n（可观察总线）"]
    GH["esp3dGcodeHandler\n（CNC 固件集成）"]
    SH["esp3d_system_message_history\n（手持终端系统日志）"]
    GS["GenericScreen\n（基础屏幕）"]
    VB["VirtualButtonsComponent\n（按钮栏）"]
    UIM["UIManager\n（屏幕注册与样式）"]
    FS["ESP3DFirmwareState\n（状态枚举）"]
    ST["ESP3DScreenType\n（屏幕路由）"]

    FM --> LVGL
    FM --> XV
    FM --> GH
    FM --> SH
    FM --> GS
    FM --> VB
    FM --> UIM
    FM --> FS
    FM --> ST
```

| 依赖项 | 模块文档 | 作用 |
|---|---|---|
| LVGL | — | 所有 UI 对象的创建、布局、事件与渲染 |
| `esp3dXValues` | [values](values.md) | 可观察总线；该模块订阅其中三个索引 |
| `esp3dGcodeHandler` | [CNC Firmware Integration](CNC_Firmware_Integration.md) | 远程消息历史提供方与 GCode 命令接收端 |
| `esp3d_system_message_history` | [esp3d_core](esp3d_core.md) | 本地（手持控制器）消息历史提供方 |
| `GenericScreen` | [UI Framework & Screens](UI_Framework_and_Screens.md) | 提供容器、旋转支持和按钮栏的基础屏幕 |
| `VirtualButtonsComponent` | [UI Framework & Screens](UI_Framework_and_Screens.md) | 三按钮栏，支持运行时图标与颜色更新 |
| `UIManager` | [UI Framework & Screens](UI_Framework_and_Screens.md) | 样式应用、屏幕注册表、方向角度 |
| `ESP3DFirmwareState` | — (`esp3d_firmware_states.h`) | 规范状态枚举，与 `FirmwareStatusComponent` 的图标映射器共用 |
| `ESP3DScreenType` | — | 供路由器使用的类型化屏幕标识符 |

---

## 线程与安全注意事项

| 关注点 | 缓解措施 |
|---|---|
| `_message_history` 双端队列由 CNC RX 任务（Core 0）写入 | 提供方内部使用 `pthread_mutex_t`；调用方始终通过 `getMessageHistory()` 获取快照——从不直接遍历实时双端队列 |
| `esp3d_system_message_history` 双端队列由日志钩子写入 | 提供方内部使用互斥锁；调用方使用 `esp3d_system_message_get_history()`，它返回快照副本 |
| 值订阅回调在 Core 1（LVGL 任务）上被调用 | 所有 LVGL 对象更新都保留在订阅回调内——不存在跨核心的 LVGL 调用 |
| 在 LVGL 事件回调内删除屏幕 | 禁止；所有销毁路径都使用一次性 LVGL 定时器，把工作推迟到事件上下文之外 |
| 快速刷新的固件消息流与操作员的滚动位置 | `refreshMessageList()` 中的粘性滚动检查——仅当视图固定在顶部时才重建子项列表 |

---

## 关键函数参考

### FirmwareStatusComponent

| 函数 | 说明 |
|---|---|
| `FirmwareStatusComponent(parent, host_screen, config, angle)` | 创建图标控件并订阅值更新（不抛出异常；请检查 `isValid()`） |
| `updateThemeColor()` | 重新应用与主题相关的颜色（按压圆圈、图标） |
| `~FirmwareStatusComponent()` | 取消值订阅并销毁 LVGL 对象 |
| `updateOrientation(angle)` | 为新的显示旋转角度重新定位图标 |
| `updatePosition(align, x, y)` | 在其父容器内移动图标 |
| `updateConfig(config)` | 更新返回屏幕和销毁回调 |
| `prepareForDestruction()` | 在宿主屏幕被销毁之前取消值订阅 |
| `get_x_position(orientation)` | 静态：返回与方向相关的 X 偏移量 |
| `get_y_position(orientation)` | 静态：返回与方向相关的 Y 偏移量 |
| `get_alignment(orientation)` | 静态：返回与方向相关的 LVGL 对齐方式 |

### FirmwareStatusScreen（命名空间 `firmwareStatusScreen`）

| 函数 | 说明 |
|---|---|
| `create(config)` | 构建并注册整个屏幕 |
| `onFirmwareStatusUpdate(idx, value, action)` | 订阅回调：更新标题颜色、图标和按钮组 |
| `onMessageHistoryUpdate(idx, value, action)` | 订阅回调：按需为当前活动来源重建消息列表 |
| `onSourceTogglePressed(e)` | 在远程（固件）与本地（手持控制器）之间切换消息列表来源 |
| `onEncoderEvent(e)` | 处理硬件编码器步进以滚动消息列表 |
| `on_action_press/release(idx, ...)` | 按钮 0：发送与上下文匹配的 GCode 命令 |
| `on_secondary_press/release(idx, ...)` | 按钮 1：发送次级命令（ALARM 时为软复位，其他情况为状态查询） |
| `on_back_press/release(idx, ...)` | 按钮 2：启动基于定时器的过渡，返回 `return_screen` |
| `cleanup_timer_cb(timer)` | 运行 `prepareForDestruction()`，然后启动过渡定时器 |
| `transition_timer_cb(timer)` | 调用 `createScreen(next_screen_target_)` 重新创建父屏幕 |
| `onScreenDestroy(e)` | `LV_EVENT_DELETE` 处理器：从 UIManager 注销并删除实例 |

---

## 相关文档

- [UI Framework & Screens](UI_Framework_and_Screens.md) — `GenericScreen` 基类、屏幕生命周期模式、过渡宏
- [CNC Firmware Integration](CNC_Firmware_Integration.md) — GCode 处理服务、消息历史提供方、实时命令常量
- [values](values.md) — `ESP3DValues` 可观察总线、订阅模型、值索引（`critical_alert`）
- [ui_core](ui_core.md) — 屏幕注册表的析构函数，以及关键警报所使用的全局过渡信号
- [esp3d_core](esp3d_core.md) — 系统消息历史（`ESP3DSystemMessage`、`ESP3DSystemMessageType`）
- [theme_palette](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) — 状态到颜色映射中引用的语义颜色标记
- [development](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) — 图标与字体管理（例如 `idle_s`、`alarm_s` 等图标变量）
