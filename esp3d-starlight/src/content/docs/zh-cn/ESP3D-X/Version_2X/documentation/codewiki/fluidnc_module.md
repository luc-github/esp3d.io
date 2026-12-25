---
title: "FluidNC 模块"
---

# FluidNC 模块

## 概述

`fluidnc_module` 为 Pibot CNC 手持控制器固件提供 **FluidNC 专用的 UI 层**。它位于 `UI_Framework_&_Screens` 层级的最底层，实现了三个专用于 FluidNC 固件通信协议的操作屏幕，以及一个共享组件。

FluidNC 使用与 grbl 和 grblHAL 不同的 GCode 扩展和状态格式（`$SD/List`、`M6T<n>`、`M61Q<n>`、`[PRB:...]`、`$SD/Run=`、`$SD/Delete=`、`$SD/Rename=`）。本模块封装了所有这类协议专属逻辑，使共享的 CNC 屏幕保持简洁。

### 在架构中的位置

```
UI_Framework_&_Screens
└── cnc_shared                    (shared CNC screens: jog, status, macros, settings)
    └── fluidnc_module            ← THIS MODULE
        ├── components/
        │   └── connection_status (clickable connection state indicator)
        └── screens/
            ├── change_tool       (M6T / M61Q tool change workflow)
            ├── files             (SD card browser: $SD/List)
            └── probe             (G38.2 touch-probe sequence)
```

面向其他固件目标的同级模块遵循相同的模式：
- `grbl_module` — grbl 专用屏幕
- `grblhal_module` — grblHAL 专用屏幕

---

## 架构概述

```mermaid
graph TD
    subgraph fluidnc_module["fluidnc_module  (main/display/cnc/fluidnc/)"]
        CSS["ConnectionStatusComponent\ncomponents/connection_status.h"]
        CTS["change_tool_screen\nscreens/change_tool_screen.cpp"]
        FS["files_screen\nscreens/files_screen.cpp"]
        PS["probe_screen\nscreens/probe_screen.cpp"]
    end

    subgraph shared_ui["共享 UI 基础设施"]
        GS["GenericScreen"]
        LMS["ListMenuScreen"]
        PC["PanelComponent"]
        VB["VirtualButtonsComponent"]
        FSC["FirmwareStatusComponent"]
    end

    subgraph platform["核心平台"]
        XV["ESP3DValues（可观察对象）"]
        GH["esp3dGcodeHandler"]
        UM["UIManager"]
        TS["ESP3DTranslationService"]
    end

    CTS --> GS
    CTS --> PC
    CTS --> CSS
    CTS --> FSC
    FS  --> LMS
    PS  --> GS
    PS  --> PC
    PS  --> CSS
    PS  --> FSC

    CTS --> XV
    CTS --> GH
    FS  --> XV
    FS  --> GH
    PS  --> XV
    PS  --> GH
    CSS --> XV
    CSS --> UM
```

---

## 组件关系与数据流

```mermaid
sequenceDiagram
    participant FW as FluidNC 固件
    participant GH as GcodeHandler
    participant XV as ESP3DValues
    participant Screen as FluidNC 屏幕
    participant LVGL as LVGL 界面（核心 1）

    FW->>GH: 状态响应（位置、状态、[PRB:...])
    GH->>XV: 更新可观察值
    XV->>Screen: 订阅回调（核心 1）
    Screen->>LVGL: 更新标签 / 图标（检测到变化）
    LVGL->>Screen: 按钮 / 编码器事件
    Screen->>GH: sendGcode(command)
    GH->>FW: GCode / 实时命令
```

---

## 子模块

### 1. 连接状态组件

**文件：** `main/display/cnc/fluidnc/components/connection_status.h`  
**文档：** [fluidnc_module_connection_status.md](fluidnc_module_connection_status.md)

一个轻量、可复用的覆盖层组件，把当前连接状态渲染为一个可点击的图标。它将五种连接状态字符（`?`、`A`、`T`、`C`、`.`）映射为不同的视觉状态，并在点击时打开共享的 `connection_status_screen`。

它被放置在每个 FluidNC 屏幕（`change_tool`、`probe`）的一个角上，并暴露静态的位置辅助 API（`get_alignment()`、`get_x_position()`、`get_y_position()`），使各屏幕无论显示方向如何都能正确放置它。

```mermaid
stateDiagram-v2
    [*] --> Unknown : "?"（默认）
    Unknown --> Connecting : "T"（传输中）
    Connecting --> Connected : "C"（已连接）
    Connected --> AuthFailed : "A"（认证错误）
    Unknown --> RadioOff : "."（无线电关闭）
    Connected --> RadioOff : "."（无线电关闭）
    AuthFailed --> Connecting : 重试
```

---

### 2. 换刀屏幕

**文件：** `main/display/cnc/fluidnc/screens/change_tool_screen.cpp`  
**文档：** [fluidnc_module_change_tool.md](fluidnc_module_change_tool.md)

实现完整的 FluidNC 换刀流程，支持两种模式：

| 模式 | GCode | 行为 |
|------|-------|----------|
| **SET**（M61Q） | `M61Q<n>` | 在不移动的情况下设置当前刀具号。快速，始终允许。 |
| **CHANGE**（M6T） | `M6T<n>` | 完整的 ATC 手动序列：移动到换刀位置 → HOLD 暂停 → 用户安装刀具 → 继续 → ETS 探测。 |

内部状态机：

```mermaid
stateDiagram-v2
    [*] --> IDLE
    IDLE --> MOVING_TO_CHANGE : 已发送 M6T（CHANGE 模式）
    IDLE --> SUCCESS : 已发送 M61Q（SET 模式）
    MOVING_TO_CHANGE --> WAITING_USER : 检测到固件 HOLD
    WAITING_USER --> PROBING : 用户恢复（cycle start）
    PROBING --> SUCCESS : 固件返回 IDLE
    MOVING_TO_CHANGE --> FAILED : 报警 / 取消 / 超时
    WAITING_USER --> CANCELLED : 用户按下取消
    PROBING --> FAILED : 探测过程中报警
    SUCCESS --> [*]
    FAILED --> IDLE : 重新进入可编辑状态
    CANCELLED --> IDLE : 固件返回 IDLE
```

M61Q（SET）成功后，屏幕可选择跳转到 [`probe_screen`](fluidnc_module_probe.md)，以触摸探测新刀具的长度。

**关键实现特性：**
- 位置显示（X/Y/Z 的 MPos + WPos），带 250 ms 节流，以保护 LVGL 免受 10 Hz 数据洪泛
- 60 秒安全超时，到期时优雅地回退 `M61Q`
- 可通过编码器导航的刀具选择器（模式切换 + 目标刀具号），基于 `PanelComponent`

---

### 3. 文件屏幕

**文件：** `main/display/cnc/fluidnc/screens/files_screen.cpp`  
**文档：** [fluidnc_module_files.md](fluidnc_module_files.md)

基于 `ListMenuScreen` 构建的 SD 卡文件浏览器，使用 FluidNC 的 `$SD/List` 流式协议。文件以 `[DIR:name]` / `[FILE:name|SIZE:bytes]` 行的形式异步到达，并通过 `ESP3DValuesIndex::firmware_file_entry` 发布。

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Searching : 子目录的 start_sd_listing()
    Idle --> Collecting : 根目录的 start_sd_listing()
    Searching --> Collecting : 找到目标目录深度
    Collecting --> Done : 收到结束标记
    Collecting --> Error : 检测到挂载失败
    Collecting --> Timeout : 看门狗触发（停滞 10 秒）
    Done --> [*]
    Error --> [*]
    Timeout --> [*]
```

**四种文件操作模式**（由硬件开关或触摸底栏切换控制）：

| 模式 | 选择文件时的操作 |
|------|--------------------------|
| 处理 | 启动 `$SD/Run=<path>` → 跳转到状态屏幕 |
| 宏 | 通过 `macroManager` 将文件切换为宏 |
| 重命名 | 打开文本输入框 → `$SD/Rename=<old>><new>` |
| 删除 | 确认对话框 → `$SD/Delete=<path>` |

**内存安全：** 当可用堆内存低于 30 KB 时停止收集。如果 10 秒内没有新条目到达，看门狗定时器将触发。

---

### 4. 探测屏幕

**文件：** `main/display/cnc/fluidnc/screens/probe_screen.cpp`  
**文档：** [fluidnc_module_probe.md](fluidnc_module_probe.md)

使用标准 G 代码（G38.2、G1、G10 L20 P0）实现 4 步触摸探测流程。支持所有 FluidNC 轴（X/Y/Z/A/B/C），并为每个轴提供独立的参数集（Offset、MaxTravel、Retract、FeedRate）。

```mermaid
stateDiagram-v2
    [*] --> IDLE
    IDLE --> PRE_CHECK : 用户按下 START
    PRE_CHECK --> SEEK : 固件确认 IDLE
    SEEK --> RETRACT : [PRB:...:1] 检测到接触
    SEEK --> FAILED : [PRB:...:0] 无接触／超时
    RETRACT --> FEED : 固件返回 IDLE
    FEED --> APPLY_OFFSET : [PRB:...:1] 精确接触
    FEED --> FAILED : [PRB:...:0] 无接触／超时
    APPLY_OFFSET --> SUCCESS : 固件返回 IDLE
    SUCCESS --> [*]
    FAILED --> [*]
    CANCELLED --> [*]
```

| 步骤 | 发送的 GCode | 用途 |
|------|-----------|---------|
| PRE_CHECK | `?`（实时命令） | 确认机器处于 IDLE 状态 |
| SEEK | `G91 G38.2 <axis><travel> F<rate>` | 快速探测行程 |
| RETRACT | `G91 G1 <axis><retract> F200` | 从表面退开 |
| FEED | `G91 G38.2 <axis><travel> F<rate/2>` | 缓慢精确探测 |
| APPLY_OFFSET | `G10 L20 P0 <axis><offset>` | 设置工件坐标零点 |

**超时安全：** 动态计算为 `(|max_travel| / feed_rate) × 60 × 1.5 + 5s`，并限制在 10s 至 120s 之间。

屏幕通过静态的跨屏幕 API 返回 `ProbeResult`（`SUCCESS` / `FAILED` / `CANCELLED` / `NONE`），使 `change_tool_screen` 能够在换刀之后接着执行探测。

---

## 关键共享模式

### 数值订阅

所有 FluidNC 屏幕都订阅 `ESP3DValues` 可观察对象，并在 LVGL 任务（核心 1）中响应其变化。订阅/取消订阅的生命周期与屏幕的创建以及 `prepareForDestruction()` 绑定。

| 数值索引 | 使用方 |
|-------------|---------|
| `server_status` | ConnectionStatusComponent（所有屏幕） |
| `firmware_status` | change_tool、probe、files |
| `parser_state` | change_tool（提取当前刀具 `T<n>`） |
| `firmware_file_entry` | files（SD 文件列表流） |
| `probe_status` | probe（`[PRB:x,y,z:ok]`） |
| `position_wx/wy/wz` | change_tool、probe |
| `position_mx/my/mz` | change_tool、probe |
| `axis_count` | probe |
| `axis_names` | probe（grblHAL 的 UVW 支持） |
| `pin_states` | probe（限位开关指示） |

### 屏幕切换模式

所有屏幕都遵循相同的安全双定时器切换模式，以避免在事件回调中销毁 LVGL 对象：

```mermaid
sequenceDiagram
    participant User as 用户事件
    participant Screen as 屏幕
    participant CT as cleanup_timer（单次触发）
    participant TT as transition_timer（延时）
    participant NS as 下一屏幕

    User->>Screen: 按键释放
    Screen->>CT: lv_timer_create(cleanup_timer_cb)
    CT->>Screen: prepareForDestruction()
    CT->>TT: lv_timer_create(transition_timer_cb)
    TT->>NS: createScreen(target_type)
```

宏 `ESP3D_TRANSITION_START`、`ESP3D_CLEANUP_TIMER_BODY` 和 `ESP3D_TRANSITION_TIMER_BODY` 一致地实现了这一模式。

### 位置显示节流

所有显示机器/工作位置的屏幕都实现了每组 250 ms 的节流，并配合一个刷新定时器来捕获被跳过的值：

```
Subscription rate:  ~10 Hz per axis (6 axes = 60 callbacks/s)
Throttle gate:      250 ms per WPos group / 250 ms per MPos group
position_flush_timer: ~300 ms period, fires if any pending flag is set
```

这对 LVGL 的响应性至关重要——不做节流的更新会触发每秒 60 次重绘。

---

## 依赖项

| 依赖项 | 作用 |
|------------|------|
| `UI_Framework_&_Screens` → `cnc_shared` | GenericScreen、ListMenuScreen、FirmwareStatusComponent、PanelComponent、VirtualButtonsComponent |
| `Core_Platform_&_Infrastructure` | ESP3DValues、ESP3DSettings、ESP3DTranslationService |
| `CNC_Firmware_Integration` | esp3dGcodeHandler、ESP3DGCodeHandlerService（FluidNC 目标） |
| LVGL（ESP-IDF 组件） | UI 渲染、定时器、事件 |

---

## 相关文档

- [fluidnc_module_connection_status.md](fluidnc_module_connection_status.md) — ConnectionStatusComponent 详情
- [fluidnc_module_change_tool.md](fluidnc_module_change_tool.md) — 换刀屏幕详情
- [fluidnc_module_files.md](fluidnc_module_files.md) — 文件屏幕详情
- [fluidnc_module_probe.md](fluidnc_module_probe.md) — 探测屏幕详情


## 设计文档（仓库）

- [fluidnc](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/)
- [pibot_fluidnc_connection_comparison](https://github.com/luc-github/ESP3D-X/blob/main/docs/pibot_fluidnc_connection_comparison.md)
