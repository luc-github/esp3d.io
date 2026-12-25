---
title: "FluidNC 模块 — 探测屏幕"
---

# FluidNC 模块 — 探测屏幕

## 简介

**探测屏幕**是 FluidNC 专用的界面屏幕，它在手持控制器上提供交互式的 CNC 探测接口。它由一个确定性的状态机驱动，该状态机响应实时的固件状态以及来自 FluidNC 的 `[PRB:...]` 消息，从而完成完整的 G38.2 探测循环——快速寻位、回退、精确进给以及工件坐标系零点的应用。

该屏幕在 `main/display/cnc/fluidnc/screens/probe_screen.cpp` 中实现，位于 `probeScreen` 命名空间下，并对外提供一个小型的公共 API 用于屏幕间通信。

针对 **grbl** 和 **grblHAL** 目标也存在并行的探测屏幕（结构相同，GCode 命令相同）。本文档仅介绍 FluidNC 版本。关于共享的 CNC 屏幕基础设施，请参阅 [fluidnc_module.md](fluidnc_module.md) 和 [UI_Framework_Screens.md](UI_Framework_and_Screens.md)。

---

## 模块架构

```mermaid
graph TD
    subgraph "probeScreen 命名空间"
        CREATE["probeScreen::create()"]
        STATE["Probe State Machine\n(ProbeState enum)"]
        SEQ["Probe Sequence\nstartProbeSequence()\nstopProbeSequence()\nsendProbeCommand()"]
        API["Public API\ngetResult() / clearResult()\nsetReturnScreen()"]
    end

    subgraph "LVGL UI 层"
        GS["GenericScreen\n(screen container + rotation)"]
        VB["VirtualButtonsComponent\n(OK / Play-Stop / Back)"]
        PC["PanelComponent\n(4 probe param items)"]
        FSC["FirmwareStatusComponent\n(overlay, deferred)"]
        CSC["ConnectionStatusComponent\n(overlay, deferred)"]
        AXIS["Axis Button\nbtnAxe + axe_label"]
        POS["位置显示\n（WPos 大字 + MPos 小字）"]
        PARAMS["探测参数按钮 2x2\n偏移 / 最大行程 / 回缩 / 进给速度"]
        SBAR["探测状态栏\n（标签 + 微调框 + 图标）"]
        PINS["引脚状态指示器\n（7 个方块：X Y Z A B C P）"]
    end

    subgraph "Value Subscriptions (ESP3DValues)"
        V1["firmware_status"]
        V2["probe_status"]
        V3["last_error_status"]
        V4["axis_count"]
        V5["pin_states"]
        V6["position_w[x-c]\nposition_m[x-c]"]
        V7["server_status"]
    end

    subgraph "GCode Output (ESP3DGCodeHandler)"
        G1["?（实时）"]
        G2["G91 G38.2 轴移动 F 进给速度"]
        G3["G91 G1 轴回退 F 进给速度"]
        G4["G91 G38.2 轴移动 F feed_half"]
        G5["G10 L20 P0 轴偏移\n+ 恢复工作单位／距离模式"]
        G6["! 进给保持（实时）\n+ requestResetBeforeResume()"]
    end

    CREATE --> GS
    CREATE --> PC
    CREATE --> VB
    GS --> AXIS
    GS --> POS
    GS --> PARAMS
    GS --> SBAR
    GS --> PINS

    STATE --> SEQ
    SEQ --> G1 & G2 & G3 & G4 & G5 & G6

    V1 -->|on_firmware_status_update| STATE
    V2 -->|on_probe_status_update| STATE
    V3 -->|on_error_status_update| STATE
    V4 -->|on_axis_count_update| AXIS & PARAMS
    V5 -->|on_pins_state_update| PINS
    V6 -->|on_positions_update| POS
    V7 -->|on_connection_status_update| GS
```

---

## 组件关系

```mermaid
graph LR
    subgraph "FluidNC 模块"
        PROBE["probe_screen\n（本模块）"]
        CT["change_tool_screen\nsetReturnScreen / getResult"]
        FILES["files_screen"]
    end

    subgraph "CNC 共享"
        MAIN["main_screen"]
    end

    subgraph "通用 UI 基础设施"
        GS["GenericScreen"]
        PC["PanelComponent"]
        IS["input_screen\n（数字 InputEditor）"]
    end

    subgraph "核心平台"
        VALUES["ESP3DValues\n（可观察系统）"]
        GCODE["ESP3DGCodeHandler"]
        UIMGR["UIManager\n(锁定状态、主题、方向)"]
        TRANS["ESP3DTranslationService"]
    end

    PROBE -->|使用| GS & PC & IS
    PROBE -->|订阅| VALUES
    PROBE -->|通过其发送 GCode| GCODE
    PROBE -->|从其中读取锁定状态| UIMGR
    PROBE -->|通过其翻译标签| TRANS

    CT -->|setReturnScreen| PROBE
    CT -->|getResult| PROBE
    MAIN -->|导航到| PROBE

    PROBE -.->|返回到| MAIN
    PROBE -.->|返回到| CT
```

---

## 数据结构

### `ProbeAxisValues`

按**轴**保存四个用户可配置的探测参数。自 a14 起，它们以 `"offset;max_travel;retract;feed_rate"` 的形式**存储在 NVS** 中（设置项 `esp3d_<axis>_probe_params`，仅可从本屏幕编辑）。线性轴为每个工作单位保存一个区段（`mm;…;in;…`，由 G20/G21 选择，不做换算，参见 [inch_mm_units_reference.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/inch_mm_units_reference.md)）；旋转轴（度）则是一个简单的列表。`probe_axis_values_map`（以实际轴索引为键，0=X … 5=C）缓存其所加载单位对应的值，并为每个轴记录已加载的单位（-1 = 未加载，0 = mm，1 = inch）；当探测单位变化时会重新加载。编辑会写入当前活动单位对应的区段，另一个区段保持不变。格式错误的存储列表会回退到该设置的默认值。

| 字段 | 默认 X/Y (mm / in) | 默认 Z (mm / in) | 默认 A/B/C (°) | 说明 |
|---|---|---|---|---|
| `offset` | 0 / 0 | 10 / 0.4 | 0 | 探测后通过 `G10 L20` 应用的工作坐标偏移 |
| `max_travel` | 30 / 1.2 | −50 / −2 | 360 | 最大探测行程；负值 = 朝机床原点探测 |
| `retract` | 5 / 0.2 | 3 / 0.12 | 10 | 首次接触后的回缩距离（始终为正） |
| `feed_rate` | 300 / 12 | 200 / 8 | 100 | 寻的与回缩进给速度；精确进给使用该值的一半 |

**探测单位（a14）：** 线性轴的单位是工作单位 G20/G21，或在 `esp3d_jog_position_unit`（“Commands in position unit”）开启时为报告单位（`$13` / `report_inches`），在每次创建屏幕时读取；旋转轴永远不会使用 inch。数值显示和发送时最多保留 4 位小数（去掉末尾的零）：使用 1 位小数进行四舍五入（15.05 mm 的板变成了 `Z15.1`，0.59 in 变成了 `Z0.6`）。进给速度在 mm/min 下为整数，在 in/min 下保留 1 位小数。

### `ProbeResult`（公开）

用于屏幕间通信。声明于 `probe_screen.h`。

```cpp
enum class ProbeResult : uint8_t {
    NONE      = 0,  // No probe performed / reset
    SUCCESS   = 1,  // Probe completed and offset applied
    FAILED    = 2,  // Error, alarm, or no contact
    CANCELLED = 3   // User pressed STOP
};
```

### `ProbeState`（内部）

内部控制状态机枚举，决定发送哪些 GCode 命令以及期望哪些固件回复。

| 状态 | 说明 |
|---|---|
| `IDLE` | 就绪，等待用户操作 |
| `PRE_CHECK` | 机器已处于 Idle：立即启动（该值直接读取，因为 ESP3DValues 仅在变化时通知）；否则发送 `?`，屏幕等待进入 Idle。若处于不会自行回到 Idle 的稳定非 Idle 状态（Hold、Alarm、Door、error），则拒绝启动并上报；瞬态（Run、Jog、Home）则等待 |
| `SEEK` | 快速 G38.2 探测进行中，等待 `[PRB:...]` |
| `RETRACT` | 回退 `G1` 进行中，等待 Idle |
| `FEED` | 慢速精确 G38.2 进行中，等待 `[PRB:...]` |
| `APPLY_OFFSET` | `G10 L20` 进行中，等待 Idle |
| `SUCCESS` | 序列完成，偏移已应用 |
| `FAILED` | 任一步骤产生错误、报警，或未检测到接触 |
| `CANCELLED` | 用户按下 STOP：已发送进给保持，下一次 resume 被设为软复位 |

---

## 探测序列状态机

```mermaid
stateDiagram-v2
    [*] --> IDLE

    IDLE --> PRE_CHECK : 用户按下 PLAY

    PRE_CHECK --> SEEK : firmware_status IDLE\n发送 G91 G38.2 F_feed
    PRE_CHECK --> FAILED : firmware_status ALARM 或错误\n或启动时稳定处于 Hold / Door 状态
    PRE_CHECK --> PRE_CHECK : firmware_status RUN\n等待

    SEEK --> RETRACT : probe_status contact 1\n发送 G91 G1 F feed_rate
    SEEK --> FAILED : probe_status contact 0\n未检测到接触
    SEEK --> FAILED : firmware_status ALARM 或错误

    RETRACT --> FEED : firmware_status IDLE\n发送 G91 G38.2 F_feed_half
    RETRACT --> FAILED : firmware_status ALARM 或错误

    FEED --> APPLY_OFFSET : probe_status contact 1\n发送 G10 L20 P0
    FEED --> FAILED : probe_status contact 0
    FEED --> FAILED : firmware_status ALARM 或错误

    APPLY_OFFSET --> SUCCESS : firmware_status IDLE\n已应用偏移，模式已恢复
    APPLY_OFFSET --> FAILED : firmware_status ALARM 或错误

    SUCCESS --> IDLE : 用户再次按下 PLAY
    FAILED --> IDLE : 用户再次按下 PLAY
    CANCELLED --> IDLE : 用户再次按下 PLAY

    SEEK --> CANCELLED : 用户按下 STOP\n发送进给保持
    RETRACT --> CANCELLED : 用户按下 STOP\n发送进给保持
    FEED --> CANCELLED : 用户按下 STOP\n发送进给保持
    APPLY_OFFSET --> CANCELLED : 用户按下 STOP\n发送进给保持
```

> **超时安全**：在 `startProbeSequence()` 处启动一个一次性 LVGL 定时器，它覆盖**整个**序列：SEEK = 以 `feed_rate` 移动 `|max_travel|`，RETRACT = 以 `feed_rate` 移动 `retract`，FEED = 以 `feed_rate / 2` 移动 `|max_travel|`。其时长为 `clamp(sum of step times (min) × 60 × 1.5 + 5, 10, 300) seconds`（原上限为 120 s，在长行程配合半速进给时太短）。到期时，发送进给保持（`!`），状态转为 `FAILED`。

> **STOP（a14）：** 进给保持之后会调用 `esp3dGcodeHandler.requestResetBeforeResume()`：恢复运行会重新开始已被取消的探测移动，因此下一个 `~` 会变成主机清空 + 软复位（见 [cnc_fluidnc.md](cnc_fluidnc.md#reset-before-resume-a14)）。该保持状态会让机器以及 CANCELLED / FAILED 报告保持不变，直到用户采取行动。在 CANCELLED 状态下再次按下 STOP 不会发送任何内容（不会发送第二个 `!`）。错误值以不区分大小写的方式匹配（`ERROR:<code>`、`ERROR:<msg>` 或原始的 `Error:` 行）。

---

## GCode 命令

| 探测步骤 | 发送的 GCode | 说明 |
|---|---|---|
| `PRE_CHECK` | `?`（实时命令），仅当机器尚未处于 Idle 时 | 在启动前确认机器处于 Idle 状态 |
| `SEEK` | `G91 [unit] G38.2 {Axis}{max_travel} F{feed_rate}` | 快速探测行程；`max_travel` 可以为负值（例如 Z 向下） |
| `RETRACT` | `G91 [unit] G1 {Axis}{±retract} F{feed_rate}` | 沿 `max_travel` 符号的相反方向回退，使用用户的进给速率（固定的 `F200` 在 G20 下意味着 200 in/min） |
| `FEED` | `G91 G38.2 {Axis}{max_travel} F{feed_rate/2}` | 缓慢的精确探测 |
| `APPLY_OFFSET` | `G10 L20 P0 {Axis}{offset}`，然后是恢复行 | 将工件坐标系零点设在探测位置 + 偏移处；然后恢复启动时从 `[GC:]` 读取的工作单位和距离模式 |
| STOP / 超时 | `!`（实时进给保持） | 在用户取消或安全超时时发送 |

**模态字（`prepareProbeModalState()`，a14）：** 当探测单位不是工作单位时（用 `esp3d_jog_position_unit` 报告的单位，或 G20 下的旋转轴），每条探测行都是 G91 并带有单位字（`G20` / `G21`）。两者都是模态的，因此成功序列的最后一行会恢复从 `[GC:]` 读取的距离模式和工作单位。失败（报警）或 STOP（保持，然后在恢复时复位）之后不会恢复任何内容：复位会恢复控制器的默认模式，而在报警状态下排队的行会被拒绝。如果解析器状态未知（尚无 `[GC:]`），则不会恢复任何内容。

轴字母从 `ESP3DValuesIndex::axis_names` 解析，以正确遵循 grblHAL 的 `$376` UVW 命名（例如使用 `U`、`V`、`W` 而不是 `A`、`B`、`C`）。当该字段不存在时，FluidNC 回退到 `XYZABC`。

---

## 界面布局

屏幕使用一个 `GenericScreen` 容器，包含三个区域：

```
┌──────────────────────────────────────────┐
│  [Axis label / lock icon]  WPos: 0.000   │
│                            MPos: 0.000   │
│  [O: 10.0]  [T: -50.0]                  │
│  [R:  3.0]  [F: 200  ]                  │
│  ──────────────────────────────────────  │
│  Probe status text...      [spinner/icon]│
│  X Y Z      A B C P  (pin indicators)   │
├──────────────────────────────────────────┤
│   [OK]         [Play/Stop]       [Back]  │
└──────────────────────────────────────────┘
```

- **轴按钮**（`btnAxe`）：显示当前活动轴的字母或锁定图标。在触摸模式下点击可循环切换轴；硬件开关模式则使用物理位置。
- **位置显示**：两个上下堆叠的标签 —— WPos（大字号，工件坐标）和 MPos（中等字号，机械坐标），对应所选的轴。
- **参数按钮（2×2 网格）**：`O:` 偏置、`T:` 最大行程、`R:` 回抽、`F:` 进给速度。这四个都是 `PanelComponent` 中的项，可用编码器导航。
- **状态栏**：一个滚动文本标签，加上一个旋转指示器（活动状态）或一个彩色图标（`ok_b` 绿色 = SUCCESS，`close_b` 红色 = FAILED/CANCELLED）。
- **引脚指示器**：7 个小的方形标签（X Y Z A B C P），根据 `[PRB:...]` 和限位输入的活动引脚状态显示或隐藏；仅显示不超过 `axis_count` 的引脚（P=探测引脚始终可见）。
- **按钮 1（中间）**：图标在 `play_b` 和 `stop_b` 之间动态切换，以反映当前的探测状态。

---

## 数值订阅数据流

```mermaid
flowchart LR
    FW["FluidNC Firmware\n(serial / USB / TCP)"]
    GH["ESP3DGCodeHandlerService\n(parses FluidNC output)"]
    VAL["ESP3DValues\n(observable store)"]

    FW -->|原始 GCode 与状态| GH
    GH -->|已解析字段| VAL

    VAL -->|firmware_status| FSU["on_firmware_status_update\nstate machine transitions"]
    VAL -->|probe_status PRB| PSU["on_probe_status_update\ncontact detection"]
    VAL -->|last_error_status| ESU["on_error_status_update\nFAILED if probing active"]
    VAL -->|axis_count| ACU["on_axis_count_update\n重新初始化参数，重绘轴界面"]
    VAL -->|引脚状态| PST["on_pins_state_update\n检测到变化后调用 updatePinsStates"]
    VAL -->|"position_w[x-c]\nposition_m[x-c]"| POU["on_positions_update\n每组节流 250 毫秒"]
    VAL -->|服务器状态| CSU["on_connection_status_update\n系统锁定或解锁"]
```

### 性能优化

| 层 | 机制 | 详情 |
|---|---|---|
| **第 2 层** — 引脚状态 | 字符串变化检测 | `last_known_pin_states[]` 通过 `strcmp` 比较；当字符串未变化时跳过全部 7 次 LVGL 隐藏/显示调用（回调以 10 Hz 触发） |
| **第 3 层** — 位置显示 | 按组时间戳节流 | 分别使用 `last_wpos_display_update_ms` / `last_mpos_display_update_ms`；每组最小间隔 250 ms，使 WPos 和 MPos 回调各自独立节流 |
| **第 3 层** — 位置刷新 | `position_flush_timer` | 每 300 ms 触发一次，用于应用任何待处理的被节流更新，确保没有更新被永久丢失 |
| **延迟覆盖层** | 启动时的 `lv_timer_create` | `FirmwareStatusComponent` 和 `ConnectionStatusComponent` 在 `ESP3D_DEFERED_SCREEN_CREATION_DELAY_MS` 之后创建，以避免阻塞初始屏幕绘制 |

---

## 多轴支持

屏幕通过 `axis_count` 支持 3 到 6 个物理轴（由 `ESP3DValuesIndex::axis_count` 驱动）：

```mermaid
flowchart TD
    AC["axis_count 值"] --> A3["3 axes\nSlot 0=X  1=Y  2=Z\nSlot 3 = LOCK position"]
    AC --> A4["4 axes\nSlot 0=X  1=Y  2=Z  3=A"]
    AC --> A5["5 or 6 axes (extended)\nSlot 0=X  1=Y  2=Z\nSlot 3 cycles A, B, C\nvia extended_axis_index"]
```

**触摸模式**（`!ESP3D_HARDWARE_SWITCH_FEATURE`）：点击轴标签会循环遍历**所有**真实轴（X→Y→Z→A→…→X）。锁定位置不属于触摸循环的一部分——锁定由主屏幕管理。

**硬件开关模式**（`ESP3D_HARDWARE_SWITCH_FEATURE`）：物理四档开关控制轴选择。只有当 `axis_count > 4` 且开关处于第 3 档时，轴标签按钮才可点击，用于切换扩展轴（A/B/C）。

探针参数值（offset、max_travel、retract、feed_rate）按真实轴索引分别存储。`initializeProbeAxisValues()` 只插入**缺失**的条目——用户已有的修改永远不会被覆盖。

---

## 屏幕生命周期与清理

```mermaid
sequenceDiagram
    participant Caller as 调用方（例如 main_screen）
    participant PM as UIManager
    participant PS as probeScreen
    participant LVGL as LVGL

    Caller->>PS: create()
    PS->>LVGL: 新建 GenericScreen + PanelComponent
    PS->>PM: registerScreen(probe)
    PS->>PS: 订阅 ESP3DValues（14 个索引）
    PS->>LVGL: lv_obj_add_event_cb(DELETE, onScreenDestroy)

    Note over PS: 屏幕处于活动状态，用户进行交互

    PS->>PS: 用户按下返回键（onButton2Release）
    PS->>LVGL: cleanup_timer 触发 prepareForDestruction
    PS->>PS: 若探测序列处于活动状态则停止（发送 feed-hold）
    PS->>PS: 取消 probe_timeout_timer
    PS->>PS: 取消 position_flush_timer
    PS->>PS: 取消订阅全部 14 个 ESP3DValues 索引
    PS->>LVGL: transition_timer 调用 createScreen(next_target)
    LVGL->>PS: LV_EVENT_DELETE 触发 onScreenDestroy
    PS->>PM: unregisterScreen(probe)
    PS->>PS: 删除 GenericScreen 实例
```

销毁流程遵循所有屏幕共用的标准 `ESP3D_TRANSITION_*` 宏模式。`prepareForDestruction()` 通过 `cleanup_executed_` 和 `is_prepared_for_destruction_` 标志防止重复执行。如果销毁触发时探测序列仍处于活动状态，则会在取消订阅之前发送实时进给保持（`!`）。

---

## 公共 API

声明于 `main/display/cnc/fluidnc/screens/probe_screen.h`。

| 函数 | 签名 | 说明 |
|---|---|---|
| `create` | `void create()` | 创建并加载探测屏幕。在关键分配失败（屏幕、PanelComponent）时抛出 `std::runtime_error`。 |
| `setReturnScreen` | `void setReturnScreen(ESP3DScreenType screen)` | 覆盖默认的返回目标（主屏幕）。如果自定义调用方需要接收结果，则**必须**在 `create()` 之前调用。每次转场后重置为默认值。 |
| `clearResult` | `void clearResult()` | 将 `last_result` 重置为 `ProbeResult::NONE`。应在导航到探测屏幕之前调用。 |
| `getResult` | `ProbeResult getResult()` | 返回上一次已完成的探测序列的结果。 |

### 典型调用方流程（例如 `change_tool_screen`）

```mermaid
sequenceDiagram
    participant CT as change_tool_screen
    participant PS as probeScreen

    CT->>PS: clearResult()
    CT->>PS: setReturnScreen(change_tool)
    CT->>PS: create()

    Note over PS: 用户运行探测序列直至完成

    PS->>CT: 导航返回 change_tool
    CT->>PS: getResult()
    PS-->>CT: ProbeResult 为 SUCCESS 或 FAILED 或 CANCELLED
```

---

## 依赖项

| 依赖项 | 作用 | 参考 |
|---|---|---|
| `GenericScreen` | 宿主屏幕容器、旋转、`VirtualButtonsComponent` | [UI_Framework_Screens.md](UI_Framework_and_Screens.md) |
| `PanelComponent` | 可用编码器导航的 4 个探测参数项列表 | [UI_Framework_Screens.md](UI_Framework_and_Screens.md) |
| `FirmwareStatusComponent` | 显示 FluidNC 机器状态的覆盖层 | [fluidnc_module.md](fluidnc_module.md) |
| `ConnectionStatusComponent` | 显示传输连接状态的覆盖层 | [fluidnc_module_connection_status.md](fluidnc_module_connection_status.md) |
| `inputScreen` | 用于编辑探测参数的数字 `InputEditor` | [UI_Framework_Screens.md](UI_Framework_and_Screens.md) |
| `ESP3DValues` | 可观察系统 —— 订阅驱动所有界面更新 | [Core_Platform_Infrastructure.md](Core_Platform_and_Infrastructure.md) |
| `ESP3DGCodeHandlerService` | 发送 G38.2 / G1 / G10 以及实时 `?` / `!` 命令 | [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md) |
| `UIManager` | 锁定状态（用户 + 系统）、主题令牌、方向角度 | [UI_Framework_Screens.md](UI_Framework_and_Screens.md) |
| `ESP3DTranslationService` | 所有用户可见字符串（步骤标签、错误消息） | [Core_Platform_Infrastructure.md](Core_Platform_and_Infrastructure.md) |
| `esp_timer` | 用于位置节流时间戳的高分辨率单调时钟 | ESP-IDF 内置 |

---

## 关键实现说明

- **热路径格式化中不使用 `std::string`**：探测参数的显示值使用 `snprintf` 格式化到固定大小的 `char buffer[32]` 中，避免在高频路径上进行堆分配。
- **使用 `std::map` 存储探测值**：这是可以接受的，因为该 map 仅在用户交互期间被访问（轴选择、参数编辑、序列启动），绝不会在高频订阅回调内部被访问。
- **LVGL 定时器回调中不抛出异常**：延迟创建覆盖层使用 `new (std::nothrow)` 并记录错误而不是抛出异常；LVGL 定时器回调内未捕获的异常会调用 `std::terminate` 并复位开发板。
- **在调用时解析轴字母**：`getAxisLetter()` 每次调用时都读取 `ESP3DValuesIndex::axis_names`（不缓存），以便在整个会话中正确反映 grblHAL 的 `$376` UVW 命名，而无需在设置变更时重新渲染。
- **焦点在 InputEditor 往返后保持**：`saved_focus_item_id` 在导航到 `input_screen` 之前存储正在编辑的项。屏幕重新创建时（从 InputEditor 返回），`panel_component->setFocusedItem(saved_focus_item_id)` 会立即恢复视觉高亮。
- **双回调状态机**：`firmware_status` 驱动阶段转换（在各步骤之间检测 Idle），而 `probe_status` 在 SEEK 和 FEED 阶段确认或否认物理接触。两个回调都是必需的；单独任何一个都不足以正确推进序列。
- **轴变更时的位置（a14）**：ESP3DValues 只在变更时通知，因此静止的机器永远不会刷新这些位置；屏幕读取新轴的当前值，而不是保留上一个轴的值或 `0000.000`。
- **位置按钮徽标（a14）**：右上角显示上报位置的单位（`mm` / `in`，`position_unit.h`），右下角显示活动 WCS（即 `G10 L20 P0` 所覆盖的那个），并在每次打开时刷新（在 grbl / grblHAL 上解析器状态仅在连接时查询；除非未连接，否则会重新发送 `$G`）。
- **从换刀屏幕打开（a14）**：探测轴设为 Z，状态行告知用户接下来该做什么，而不是显示 `Idle`（在按下 Play 之前不会有任何移动）。
- **锁定的视觉反馈**：当 `UIManager::getLockState()` 为 `true` 时，所有交互元素（参数按钮、位置标签、面板项）都会应用 `LV_OPA_30` 和 `LV_STATE_DISABLED`。`VirtualButtonsComponent` 会以支持锁定状态的样式重新渲染。锁定由硬件开关位置 3（≤ 3 轴模式）或未连接的传输（`server_status != "C"`）触发。


## 设计文档（仓库）

- [probe_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/probe_screen.md)
