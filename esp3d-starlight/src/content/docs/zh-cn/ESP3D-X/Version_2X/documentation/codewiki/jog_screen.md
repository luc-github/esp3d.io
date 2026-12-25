---
title: "点动屏幕"
---

# 点动屏幕

## 简介

点动屏幕（`main/display/cnc/screens/jog_screen.cpp`，命名空间 `jogScreen`）是 CNC 手动运动控制的主要接口。它提供实时的轴位置显示、按步长点动与连续点动、回零以及工作坐标清零——全部由一个旋转编码器、一个 4 位硬件开关（或触摸）以及三个虚拟按钮驱动。

该屏幕在所有受支持的 CNC 固件目标（FluidNC、grbl、grblHAL）之间共用。它位于 `cnc_shared` 模块组中，可从主屏幕进入。按下返回键时，它会回到 `ESP3DScreenType::main`。

---

## 架构概述

```mermaid
graph TD
    subgraph "UI 框架"
        UIManager["UIManager<br/>（屏幕生命周期、主题、锁定）"]
        GenericScreen["GenericScreen<br/>（LVGL 屏幕 + 容器）"]
        PanelComponent["PanelComponent<br/>（编码器驱动的项列表）"]
        VirtualButtons["VirtualButtonsComponent<br/>（3 个底部按钮）"]
        FirmwareStatus["FirmwareStatusComponent<br/>（右上角状态栏）"]
        ConnectionStatus["ConnectionStatusComponent<br/>（左上角传输图标）"]
    end

    subgraph "jogScreen 命名空间"
        CREATE["create()"]
        AXIS_DISPLAY["updateAxisDisplay()"]
        POS_DISPLAY["updatePositionDisplay()"]
        JOG_EXEC["executeJog()"]
        CONT_JOG["startContinuousJog()\nstopContinuousJog()"]
        MODE_MGR["updateJogUIMode()"]
        AXIS_VALUES["AxisValues 映射<br/>（每轴的步进 / 进给速度）"]
    end

    subgraph "核心服务"
        ESP3DValues["ESP3DValues<br/>（可观察系统）"]
        ESP3DSettings["ESP3DSettings<br/>（NVS 设置）"]
        GCodeHost["ESP3DGCodeHostService<br/>（gcode 流水线）"]
        GCodeHandler["esp3dGcodeHandler<br/>（发送 gcode）"]
        Translation["ESP3DTranslationService"]
    end

    subgraph 输入硬件
        Switch["4 位开关<br/>（轴选择 / 锁定）"]
        Encoder["旋转编码器"]
        Touch["触摸 / 虚拟按钮"]
    end

    CREATE --> GenericScreen
    CREATE --> PanelComponent
    CREATE --> FirmwareStatus
    CREATE --> ConnectionStatus
    CREATE --> VirtualButtons

    AXIS_DISPLAY --> UIManager
    AXIS_DISPLAY --> POS_DISPLAY
    MODE_MGR --> VirtualButtons
    MODE_MGR --> PanelComponent

    JOG_EXEC --> GCodeHandler
    CONT_JOG --> GCodeHandler
    CONT_JOG --> GCodeHost

    Switch -->|switch_event_cb| AXIS_DISPLAY
    Encoder -->|encoder_event_handler| PanelComponent
    Touch -->|onButton*Press/Release| MODE_MGR

    ESP3DValues -->|on_positions_update| POS_DISPLAY
    ESP3DValues -->|on_axis_count_update| AXIS_DISPLAY
    ESP3DValues -->|on_connection_status_update| UIManager
    ESP3DValues -->|on_planner_buffer_update| AXIS_DISPLAY
    ESP3DValues -->|on_pins_state_update| AXIS_DISPLAY

    ESP3DSettings --> AXIS_VALUES
    Translation --> AXIS_VALUES
```

---

## 屏幕布局

```
┌──────────────────────────────────────────────┐
│ [ConnStatus]               [FirmwareStatus]  │
│                                              │
│              ┌──────┐                        │
│              │  X   │   ← Axis chip/button   │
│              └──────┘                        │
│   ┌──────────────────────────────────────┐   │
│   │           123.456                    │   │  ← WPos (big label)
│   │         MPos:125.000                 │   │  ← MPos (small label)
│   └──────────────────────────────────────┘   │
│   ┌─────────────┐  ┌─────────────────────┐   │
│   │  1.000mm    │  │  3000mm/min         │   │  ← Step / Feedrate buttons
│   └─────────────┘  └─────────────────────┘   │
│   ████████████████████████████░░░░░░░░░░░░░  │  ← Planner buffer bar
│                                              │
│   [X][Y][Z]           [A][B][C]              │  ← Limit/probe pin indicators
│                                              │
│  [home] [homeAll]          [zero]            │  ← Home / Zero buttons
│──────────────────────────────────────────────│
│  [OK/Jog-] [mode]          [Back/Jog+]      │  ← Virtual buttons
└──────────────────────────────────────────────┘
```

### UI 元素

| 元素 | LVGL 对象 | 说明 |
|---|---|---|
| 轴标签 | `btnAxe` + `axe_label` | 显示当前轴字母（X/Y/Z/A/B/C）或锁定图标；可点击以切换轴（仅触摸方式）或切换扩展轴（硬件开关 + 超过 4 个轴） |
| 位置按钮 | `position_btn` | 包含 WPos 大标签和 MPos 小标签；同时也是 `jog` 面板项。a14：右上角为位置单位徽标（报告位置的 `mm` / `in`，旋转轴为度），右下角为当前 WCS 徽标（`G54`……，未知时显示 `---`）；为容纳徽标按钮会变宽，并在显示自定义编辑按钮时发生位移 |
| 步长按钮 | `step_btn` | 在预设步长与 Custom 槽位之间循环切换；是 `step` 面板项 |
| 进给速度按钮 | `feedrate_btn` | 在预设进给速度与 Custom 槽位之间循环切换；是 `feedrate` 面板项 |
| 规划器进度条 | `planner_progress_bar` | 以颜色区分的进度条，显示规划器缓冲区的剩余空间（绿/黄/红） |
| 引脚指示器 | `pins_labels[0..5]` | X/Y/Z（直线轴行）与 A/B/C（旋转轴行）的方形标签；除非该引脚处于活动状态，否则隐藏 |
| 回零按钮 | `home_btn` | 对当前单轴执行回零（`$H{axis}`）；禁用单轴回零时隐藏 |
| 全部回零按钮 | `home_all_btn` | 对所有轴执行回零（`$H`）；当没有轴具有回零循环时隐藏 |
| 置零按钮 | `zero_btn` | 使用 `G10 L20 P0 {axis}0` 将当前轴的 WPos 置零（a14，此前为 `G92`）：零点设置在当前活动的 WCS 中并由控制器保存；`G92` 是加到每个 WCS 上的临时偏移，在 grbl 上断电后会丢失。与探测屏幕、FluidDial 和 ESP3D-WebUI 相同 |
| WCS 按钮（a14） | — | 每次按下都会激活下一个工作坐标系（G54 → G59 → G54），与回零 / 置零一样一次性发送。按钮文字显示下一次按下将发送的 WCS；除非处于空闲、已连接、已解锁且没有任务运行，否则禁用（`gcStateScreen::canChangeModalState()`）；若已发送某个 WCS 但 `[GC:]` 尚未报告，快速按下第二次可从该 WCS 继续 |
| 停止 Jog 按钮（a14） | — | 当机器状态为 Jog 或 Home 时替代回零 / 全部回零 / WCS / 置零（即使锁定也会显示）。在 Jog 状态：清除队列中的 jog 指令行，然后发送单个实时指令 `0x85`。在 Home 状态：软复位（回零会忽略 jog 取消和进给保持），与状态屏幕 STOP 相同的序列；此时图标为停止图标 |
| 编辑指示器 | `edit_btn` | 小的编辑符号；在编辑模式下处于 Custom 槽位时显示在步长或进给速度上方；点击或按下 OK 会启动数字输入 |
| 虚拟按钮 | `VirtualButtonsComponent` | 3 个按钮，其含义随 `JogUIMode` 变化 |

---

## Jog UI 模式

中间的虚拟按钮（Button 1）在每次释放时循环切换三种模式。该模式决定左侧（Button 0）和右侧（Button 2）虚拟按钮的行为。

```mermaid
stateDiagram-v2
    [*] --> NAVIGATION : create()

    NAVIGATION --> JOG_SEQUENTIAL : 按钮 1 释放\n或在点动项上按下 OK
    JOG_SEQUENTIAL --> JOG_CONTINUOUS : 按钮 1 释放
    JOG_CONTINUOUS --> NAVIGATION : 按钮 1 释放

    NAVIGATION --> NAVIGATION : 返回键释放 → 返回主屏幕

    JOG_SEQUENTIAL --> JOG_SEQUENTIAL : Btn0 按下 = 点动-\nBtn2 按下 = 点动+

    JOG_CONTINUOUS --> JOG_CONTINUOUS : Btn0 长按 = 连续点动-\nBtn2 长按 = 连续点动+\nBtn0/2 释放 = 停止点动
```

### 模式映射

| 模式 | 按钮 0 | 按钮 1（中央） | 按钮 2 |
|---|---|---|---|
| **NAVIGATION** | OK —— 切换编码器编辑模式；或在点动项获得焦点时进入点动模式 | 模式切换 | 返回 |
| **JOG_SEQUENTIAL** | 点动 −（按下时单步） | 模式切换 | 点动 +（按下时单步） |
| **JOG_CONTINUOUS** | 点动 −（按住时移动较大距离；松开时停止） | 模式切换 | 点动 +（按住时移动较大距离；松开时停止） |

> **LVGL 约束**：按钮按下/释放回调在 LVGL 任务内运行于核心 1。`startContinuousJog()` 和 `stopContinuousJog()` 通过 `esp3dGcodeHandler` 发送 GCode，绝不能阻塞 LVGL 线程。线程模型请参见 [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)。

---

## 轴管理

### 轴数量与选择

该屏幕支持 3 到 6 个轴。一个 4 位硬件开关（位置 0–3）用于选择活动轴。位置 3 比较特殊：

- **`axis_count <= 3`**：位置 3 = **锁定状态** —— 切换用户锁；轴芯片显示一个锁形图标。
- **`axis_count = 4`**：位置 3 = 第 4 个真实轴（A，当 grblHAL 的 `$376` 重命名时为 U）。
- **`axis_count >= 5`**：位置 3 = 扩展轴槽位，可通过点按轴芯片在 A/B/C 之间循环切换。

```mermaid
graph LR
    SW0["开关位置 0"] --> X["轴 X（idx 0）"]
    SW1["开关位置 1"] --> Y["轴 Y（idx 1）"]
    SW2["开关位置 2"] --> Z["轴 Z（idx 2）"]
    SW3["开关位置 3"] -->|"axis_count ≤ 3"| LOCK["用户锁定切换"]
    SW3 -->|"axis_count = 4"| A4["轴 A（idx 3）"]
    SW3 -->|"axis_count ≥ 5"| EXT["外部插槽 - 通过芯片触点在 A→B→C 之间循环切换"]
```

> **仅触摸的开发板**（`!ESP3D_HARDWARE_SWITCH_FEATURE`）：点击轴标签会按顺序在所有真实轴之间循环（X→Y→Z→A→B→C→X）。锁定位置不参与触摸循环。

### 轴命名

`axisLetter(real_idx)` 从数据系统中读取 `ESP3DValuesIndex::axis_names`。当 `$376` 重命名轴时（例如 `"XYZUVW"`），该字符串由 grblHAL 填充。FluidNC 和标准 grbl 则回退到 `"XYZABC"`。显示的轴标签和点动 GCode 命令字母使用同一数据源，因此字母始终与固件一致。

---

## 步进与进给率管理

### AxisValues 结构体

每个真实轴（索引 0–5）在 `axis_values_map` 中都有一个 `AxisValues` 条目：

```cpp
struct AxisValues {
    std::vector<std::string> step_values;      // preset list from settings (e.g. "0.01;0.1;1;10")
    std::vector<std::string> feedrate_values;  // preset list from settings
    size_t current_step_index;                 // 0..step_values.size() (last = Custom slot)
    size_t current_feedrate_index;
    std::string step_unit;                     // "mm" / "in" / "deg"
    std::string feedrate_unit;                 // "mm/min" / "in/min" / "deg/min"
    std::string custom_step_value;             // session-only typed override; never persisted
    std::string custom_feedrate_value;
};
```

### 设置来源

| 轴 | 步进预设值（字符串） | 进给速率预设值（字符串） | 已保存的步进索引（字节） | 已保存的进给速率索引（字节） |
|---|---|---|---|---|
| X | `esp3d_x_jog_steps` | `esp3d_x_jog_feedrates` | `esp3d_x_jog_step_idx` | `esp3d_x_jog_feedrate_idx` |
| Y | `esp3d_y_jog_steps` | `esp3d_y_jog_feedrates` | `esp3d_y_jog_step_idx` | `esp3d_y_jog_feedrate_idx` |
| Z | `esp3d_z_jog_steps` | `esp3d_z_jog_feedrates` | `esp3d_z_jog_step_idx` | `esp3d_z_jog_feedrate_idx` |
| A | `esp3d_a_jog_steps` | `esp3d_a_jog_feedrates` | `esp3d_a_jog_step_idx` | `esp3d_a_jog_feedrate_idx` |
| B | `esp3d_b_jog_steps` | `esp3d_b_jog_feedrates` | `esp3d_b_jog_step_idx` | `esp3d_b_jog_feedrate_idx` |
| C | `esp3d_c_jog_steps` | `esp3d_c_jog_feedrates` | `esp3d_c_jog_step_idx` | `esp3d_c_jog_feedrate_idx` |

预设字符串以分号分隔。自 a14 起，直线轴的列表每个工作单位包含一个分段（`"mm;0.01;0.1;1;10;50;100;in;0.001;0.01;0.1;1;2;4"`），屏幕直接使用当前点动单位所在的分段，不做任何换算（参见 [jog_unit_lists.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/jog_unit_lists.md)）；旋转轴则使用以度为单位的普通列表。当点动单位改变时会重新加载这些列表（索引从各自已保存的设置中恢复，然后进行钳位处理）。所选的索引字节在每次编码器步进时都会持久化到 NVS。索引在加载时会进行校验，若超出范围则重置为 0，从而妥善处理固件升级过程中预设列表的变化。除非 `axis_count` 发生变化，否则 `axis_values_map` 在屏幕切换时不会被清空，这样在返回点动屏幕时可以保留用户选择的索引。

### 自定义槽位

除了预设值之外，循环器还包含一个额外的槽位（索引 == `step_values.size()`）。选中它时：

- 编辑指示器（`EDIT`）会显示在当前活动的 Step 或 Feedrate 按钮上方。
- 按下 OK，或点击该指示器，会打开 [input_screen.md](physical_input.md) 以输入浮点数。
- 输入的值保存在 `custom_step_value` / `custom_feedrate_value` 中——**仅在当前会话内有效，绝不写入 NVS**。
- 如果尚未输入任何值，则使用第一个预设值作为实际的点动值，以确保机器永远不会收到空的命令字符串。

**点动单位（a14）：** 对于直线轴，使用工作单位 G20/G21（`current_unit`），或者当 `esp3d_jog_position_unit` 开启时使用报告单位（`$13` / `report_inches`、`report_unit`）（在每次创建屏幕时读取；设置界面在返回时会重新创建点动界面）。旋转轴始终使用度 / 度每分钟。工作单位（或在位置单位模式下的报告单位）发生变化时，会重新加载列表和标签，因此显示的单位始终与固件实际应用的一致（否则会出现 25.4 倍的错误）。

---

## 点动命令生成

### 单步点动（`executeJog`）

构建并发送：
```
$J=G91[unit]{axis}{sign}{step}F{feedrate}
```

`[unit]`（`jogUnitWord()`，在 `$J` 中为非模态）：旋转轴 → 始终为 `G21`（角度值从不缩放，而在把所有轴都当作线性轴处理的固件上，模态 G20 可能会对其进行缩放）；线性轴 → 经典模式下不输出（沿用模态 G20/G21），在位置单位模式下则输出报告单位字。

发送之前，会将规划器缓冲区（`ESP3DValuesIndex::buffer_blocks`）与 `ESP3D_PLANNER_BUFFER_SIZE_THRESHOLD = 5` 进行比较。如果可用块数小于或等于该阈值，该命令会被静默丢弃，以避免固件的运动规划器溢出。

### 连续点动（`startContinuousJog` / `stopContinuousJog`）

发送单条带有极大距离值的 `$J=G91`，使机器持续点动，直到被显式取消：

```mermaid
sequenceDiagram
    participant User as 用户（按住按钮）
    participant CB as onButton0/2Press
    participant Start as startContinuousJog()
    participant GCH as esp3dGcodeHandler
    participant FW as CNC 固件
    participant Stop as stopContinuousJog()

    User->>CB: 按钮按下
    CB->>Start: startContinuousJog(direction)
    Start->>GCH: GRBL_RT_JOG_CANCEL（实时，高优先级）
    Start->>Start: purgeByRequestId(ESP3D_JOG_REQUEST_ID)
    Start->>Start: esp3d_hal::wait(20 ms)
    Start->>GCH: $J=G91{axis}[sign]10000F{feedrate}
    GCH->>FW: 连续运动

    User->>CB: 按钮释放
    CB->>Stop: stopContinuousJog()
    alt 持续时间 >= 1000 毫秒
        Stop->>GCH: GRBL_RT_JOG_CANCEL（实时，高优先级）
        Stop->>Stop: purgeByRequestId()
    else 持续时间 < 1000 毫秒
        Stop->>Stop: purgeByRequestId()
        Stop->>GCH: GRBL_RT_JOG_CANCEL（实时，普通）
    end
    GCH->>FW: 停止运动
```

发送大距离指令前的 20 毫秒延时，可让固件有时间处理启动前的取消操作并清空其内部缓冲区。

---

## 位置显示

```mermaid
sequenceDiagram
    participant FW as CNC 固件
    participant Val as ESP3DValues
    participant CB as on_positions_update
    participant Gate as 每组节流 250ms
    participant Label as LVGL 标签
    participant Timer as position_flush_timer 300ms

    FW->>Val: 状态报告 WPos 和 MPos
    Val->>CB: 回调 WPos 组或 MPos 组
    CB->>Gate: 检查该组的已用时间
    alt 在 250 ms 时间窗口内
        Gate-->>CB: 丢弃并设置待处理标志
        Timer->>Label: updatePositionDisplay 同步存储的值
    else 窗口外
        Gate-->>CB: 通过并清除待处理标志
        CB->>Label: lv_label_set_text
    end
```

**WPos**（工作坐标）驱动大标签。**MPos**（机械坐标）驱动 `MPos:...` 小标签。它们拥有**独立的** 250 ms 时间戳和待处理标志，因为 `handle()` 会在同一个 LVGL tick 内，从单条状态报告中分发所有位置回调 —— 如果共用时间戳，每当第一组通过时就会限制第二组的更新。

300 ms 刷新定时器持续运行，仅在任一待处理标志被置位时才调用 `updatePositionDisplay()`。这保证了即使运动已经停止、不再有新的状态报告到达，显示也能收敛到正确的值。

---

## 规划缓冲区条

该条将可用缓冲区块数映射为 0–100 %。颜色阈值由 `planner_buffer_max_size` 计算得出（创建时从 `ESP3DValuesIndex::planner_blocks` 读取）：

| 可用块数 | 条颜色 | 设计令牌 |
|---|---|---|
| 0 – 5 | 红色 | `ESP3D_ACCENT_ALERT_COLOR` |
| 6 – `(5 + max/2)` | 黄色 | `ESP3D_ACCENT_ACTION_COLOR` |
| 高于黄色阈值 | 绿色 | `ESP3D_ACCENT_SELECT_COLOR` |

红色阈值固定为 5，以与 `ESP3D_PLANNER_BUFFER_SIZE_THRESHOLD` 保持一致。黄色/绿色的分界点将剩余范围等分，因此无论固件的规划缓冲区多大，该条在视觉上都保持比例正确。

---

## 锁定系统

该屏幕参与由 `UIManager` 管理的两个独立锁定维度：

| 锁定类型 | 触发条件 | UIManager 调用 | 视觉表现 |
|---|---|---|---|
| **用户锁定** | 当 `axis_count <= 3` 时切换到位置 3 | `userSetLockState(true/false)` | 轴标签上显示锁定图标；锁定提示音 |
| **系统锁定** | `server_status != "C"` 或 `canSendData() == false` | `systemSetLockState(true/false)` | 所有点动/回零/清零被禁用；标签变暗 |

两者在 `ui_manager.getLockState()` 中合并。锁定时：
- 所有交互按钮在视觉上被禁用（`LV_STATE_DISABLED`）。
- 位置标签使用 `text_disabled` 不透明度令牌变暗。
- 点动命令路径在发送前中止。
- `updateAxisDisplay()` 在任何 LVGL 调用之前先做变更检测，避免在每条状态报告上都做冗余工作。

`on_connection_status_update` 通过 `axis_refresh_timer` 安排一个延迟 1 秒的 `updateAxisDisplay()`，以便将连续快速的状态变化合并处理，并避免重连期间 LVGL 线程饱和。

---

## 回零按钮

可见性在每次调用 `updateAxisDisplay()` 时评估，使用三个从 `ESP3DValues` 读取数据的辅助函数：

| 辅助函数 | 读取的 Values 索引 | 返回 true 的条件 |
|---|---|---|
| `canHomeAxis(idx)` | `homing_cycle_{x\|y\|z\|a\|b\|c}` | 值为 `"1"` |
| `canHomeSingleAxis(idx)` | `homing_single_{x\|y\|z\|a\|b\|c}` | 值为 `"1"` |
| `anyAxisCanHome()` | 通过 `canHomeAxis` 遍历所有活动轴 | 至少有一个轴返回 true |

按钮布局会根据可见组合动态适配：

自 a14 起，底行容纳 1 到 4 个按钮，从左到右依次为 Home、Home All、WCS、Zero（Zero 保持其右侧位置）：1 个 = 居中，2 个 = 左 / 右，3 个 = 左 / 中 / 右，4 个 = 将可用宽度均分为 5 段间隔（含两端：槽位边距在 240 px 宽的区域内放不下 4 个按钮）。按钮尺寸按分辨率定义，仅在默认尺寸放不下 4 个按钮时才覆盖（`res_320_240`：45 px）。`updateBottomButtons()` 有自己的变更检测，因此在每次可能改变它们的更新时都会调用：回零能力（`$/axes/*/homing/*` 在连接后数秒才到达，可能晚于屏幕构建完成）以及机器状态。点动或回零过程中只显示 Stop Jog（居中）。

---

## 手轮点动（a14）

在点动项处于活动状态时旋转硬件编码器（[handwheel_jog.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/handwheel_jog.md)）：

- LVGL 编码器事件只是**许可门控**（`handwheelOnGateEvent`）：屏幕处于唤醒状态、点动项处于活动状态、模式允许。实际移动的刻度数从编码器驱动读取（绝对位置每 10 ms 采样一次，不会丢失，见 [physical_input.md](physical_input.md)）。
- **灵敏度 0**（经典模式，`esp3d_jog_wheel_sensitivity`，在进入屏幕时读取）：每批发送一条 `$J`，距离 = 刻度数 × 步进，按所选进给速度执行。即使机器跟不上，每个刻度都会被保留；停止转动摇轮也不会取消任何内容：1 个刻度 = 1 个完整步进。
- **灵敏度 1–100：** 进给速度跟随摇轮（摇轮速度 × 步进，上限为所选进给速度）；超过某个速度阈值（在灵敏度 1 与 100 之间对数插值，带迟滞与确认；2026-10-19 校准：慢速 10–20、正常 20–80、快速 290–700 刻度/秒）时，一个刻度相当于轴列表中的下一个步进；距离被限制在机器能够跟上的范围内（估算的积压量），超出部分的刻度被丢弃。不会留下任何排队内容，因此停止转动摇轮即可让轴停止，无需取消点动。
- **反向**（任意灵敏度）：取消点动 `0x85` + 清空已排队的点动指令行，然后反方向的批次在稍后的 tick 发出（控制器处理取消大约需要 20 ms，`deferredJogSendCb`）。反向操作被视为紧急反射处理（2026-10-14 现场报告）。
- 当前无法发送的刻度（规划缓冲区已满、刚发送过取消）会被保留，并在门控仍处于就绪状态时于下一个 tick 重试。

## 其他 a14 变更

- **规划缓冲区条：** 分母（`planner_blocks`）在每次更新时重新同步，因为它可能在屏幕创建之后才到达；最大值未知时显示中性的选中色（select color）而不是红色。
- 在 `unsubscribe()` 之后立即到达的更新会被忽略（与 `on_axis_count_update` 相同的保护逻辑）。
- 初始焦点通过 `setFocusedItem(id, true)` 恢复（创建时不发声）。
- WCS 徽标在每次打开屏幕时刷新（grbl / grblHAL 仅在连接时上报解析器状态；连接后会重新发送 `$G`）。

---

## 面板组件集成

`PanelComponent` 管理三个可用编码器导航的项。完整的 `PanelComponent` 契约见 [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)。

| 项 | LVGL 对象 | 面板模式交互 | 编码器动作 |
|---|---|---|---|
| `step_item_id` | `step_btn` | NAVIGATION → EDITING（OK） | 循环切换步进预设（±1 档，回绕至 Custom） |
| `feedrate_item_id` | `feedrate_btn` | NAVIGATION → EDITING（OK） | 循环切换进给速度预设（±1 档，回绕至 Custom） |
| `jog_item_id` | `position_btn` | 聚焦时始终为 EDITING | 沿编码器方向执行单次点动 |

`onPanelEvent()` 统一回调处理所有面板事件并执行自动模式切换：

- 在 **NAVIGATION** 模式下聚焦 `jog_item_id` → 自动切换到 **JOG_SEQUENTIAL**。
- 在 **JOG_SEQUENTIAL** 模式下聚焦 `step_item_id` 或 `feedrate_item_id` → 自动切换回 **NAVIGATION**。
- `suppress_focus_event_` 防止在程序化切换过程中发生重入。

> **仅触摸的开发板**（`!ESP3D_HARDWARE_ENCODER_FEATURE`）：当某个面板项处于活动状态时会模拟编码器。`setEncoderEmulation(true)` 将按钮 1 映射为顺时针（CW）步进、按钮 2 映射为逆时针（CCW）步进，并相应交换图标。完整的模拟架构见 [input_emulation.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/input_emulation.md)。

---

## 事件订阅

```mermaid
graph LR
    subgraph "屏幕存活期间 ESP3DValues 订阅保持激活"
        V1["axis_count\non_axis_count_update"]
        V2["pin_states\non_pins_state_update"]
        V3["buffer_blocks\non_planner_buffer_update"]
        V4["server_status\non_connection_status_update"]
        V5["position_wx/wy/wz/wa/wb/wc\non_positions_update"]
        V6["position_mx/my/mz/ma/mb/mc\non_positions_update"]
    end

    V1 --> A1["initializeAxisValues()\nupdateAxisDisplay()"]
    V2 --> A2["updatePinsStates()"]
    V3 --> A3["planner_progress_bar 数值 + 颜色"]
    V4 --> A4["UIManager 系统锁定\naxis_refresh_timer"]
    V5 --> A5["position_big_label（WPos）"]
    V6 --> A6["position_small_label（MPos）"]
```

所有订阅都会在 `prepareForDestruction()` 中清理。每个回调都在入口处使用 `jog_screen_obj_instance->isValid()` 进行保护，以防退订之后仍有数据送达（`unsubscribe()` 返回后，队列中的值快照可能仍会到达）。

---

## 屏幕生命周期

```mermaid
sequenceDiagram
    participant Caller as main_screen / UIManager
    participant JogCreate as jogScreen 创建
    participant Phase1 as LVGL 定时器阶段 1
    participant Phase2 as LVGL 定时器阶段 2
    participant Screen as GenericScreen

    Caller->>JogCreate: create()
    JogCreate->>JogCreate: ESP3D_TRANSITION_RESET
    JogCreate->>JogCreate: initializeAxisValues()
    JogCreate->>Screen: createScreenInstance() GenericScreen + PanelComponent
    JogCreate->>Screen: createAxisButton、createPositionButton、createPinsContainers
    JogCreate->>Screen: registerScreen UIManager + onScreenDestroy 回调
    JogCreate->>Phase1: lv_timer_create 延迟执行

    Phase1-->>Screen: FirmwareStatusComponent、ConnectionStatusComponent、步进/进给速率按钮、规划器进度条
    Phase1->>Phase2: lv_timer_create 延迟执行

    Phase2-->>Screen: home/zero/编辑 按钮、setupPanelItems、setupEventCallbacks、setupSubscriptions、updateAxisDisplay

    Note over Screen: 屏幕完全可交互

    Caller->>JogCreate: 返回按钮已释放
    JogCreate->>Screen: cleanup_timer_cb prepareForDestruction
    Screen->>Screen: 取消所有订阅、删除组件、移除回调
    Screen-->>Screen: LVGL 的 LV_EVENT_DELETE 触发 onScreenDestroy
    Screen-->>Screen: 删除 jog_screen_obj_instance、从 UIManager 注销
```

创建过程被拆分到两个延迟 LVGL 定时器阶段中（各阶段之间间隔 `ESP3D_DEFERED_SCREEN_CREATION_DELAY_MS`），以便控制在时间预算之内，并避免在初始化高峰期饿死其他 LVGL 任务。

焦点与编辑状态（`last_focused_item_id`、`last_focused_was_editing`）在屏幕切换后仍然保留。从自定义数值输入屏幕返回时，会精确恢复切换前处于活动状态的面板项及其编辑模式。

---

## 数据流概述

```mermaid
flowchart TD
    FW["CNC 固件\n(grbl / FluidNC / grblHAL)"]

    subgraph "ESP3DValues 可观察对象"
        V1["server_status"]
        V2["axis_count"]
        V3["position_wx..wc / position_mx..mc"]
        V4["buffer_blocks"]
        V5["pin_states"]
        V6["homing_cycle_* / homing_single_*"]
    end

    FW -->|已解析的状态报告| V1 & V2 & V3 & V4 & V5 & V6

    subgraph "jog_screen 回调"
        CB1["on_connection_status_update - 系统锁定"]
        CB2["on_axis_count_update - 重新初始化轴值"]
        CB3["on_positions_update - WPos/MPos 标签已节流"]
        CB4["on_planner_buffer_update - 进度条"]
        CB5["on_pins_state_update - 引脚指示灯"]
    end

    V1 --> CB1
    V2 --> CB2
    V3 --> CB3
    V4 --> CB4
    V5 --> CB5
    V6 -->|由 canHomeAxis 按需读取| HBTNupdate["回零按钮可见性"]

    subgraph "用户输入"
        SW["硬件开关 - switch_event_cb"]
        ENC["编码器 - encoder_event_handler"]
        BTN["虚拟按钮 - onButton0/1/2 Press/Release"]
        TOUCH["触摸轴芯片 - onAxisButtonEvent"]
    end

    SW --> updateAxisDisplay["updateAxisDisplay()"]
    ENC --> PanelComponent["PanelComponent - onPanelEvent()"]
    BTN --> MODE["updateJogUIMode()"]
    TOUCH --> updateAxisDisplay

    PanelComponent -->|ON_CHANGE 步骤| updateStepValue["updateStepValue(direction)"]
    PanelComponent -->|ON_CHANGE 进给速度| updateFeedrateValue["updateFeedrateValue(direction)"]
    PanelComponent -->|ON_CHANGE 点动| executeJog["executeJog()"]
    MODE -->|JOG_SEQUENTIAL Btn0/2 按下| executeJog
    MODE -->|JOG_CONTINUOUS Btn0/2 按下-释放| ContJog["startContinuousJog()\nstopContinuousJog()"]

    executeJog --> GCH["esp3dGcodeHandler\n$J=G91{axis}{sign}{step}F{feedrate}"]
    ContJog --> GCH
    GCH --> FW
```

---

## 关键常量与阈值

| 常量 | 值 | 用途 |
|---|---|---|
| `ESP3D_PLANNER_BUFFER_SIZE_THRESHOLD` | 5 | 发送点动命令前规划器中剩余的最小空闲块数 |
| `CONTINUOUS_JOG_DISTANCE_LINEAR_MM` | 10 000 mm | 连续线性（X/Y/Z）点动时发送的距离 |
| `CONTINUOUS_JOG_DISTANCE_ROTARY_DEG` | 36 000 deg | 连续旋转（A/B/C）点动时发送的距离 |
| `POSITION_DISPLAY_MIN_INTERVAL_MS` | 250 ms | WPos/MPos 标签更新的每组节流间隔 |
| `position_flush_timer` 周期 | 300 ms | 运动停止后在节流更新之后同步标签的定时器 |
| 连续点动停止策略阈值 | 1 000 ms | 超过该时长时优先采用实时取消而非清空队列 |

---

## 相关文档

- [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) —— 整体基于屏幕的 UI 架构、`GenericScreen`、`UIManager` 以及 LVGL 线程模型
- [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) —— `cleanup_timer_cb` 与 `transition_timer_cb` 所使用的定时器安全切换模式
- [Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) —— 硬件编码器、四位置开关与虚拟按钮子系统
- [input_emulation.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/input_emulation.md) —— 仅触摸开发板的编码器仿真（按钮 1/2 重新映射为 CW/CCW 步进）
- [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) —— GCode 流水线、`purgeByRequestId` 以及点动与取消命令所使用的优先级系统
- [gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) —— 进度条所引用的规划器缓冲区流控
- [ui_style_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) —— 本屏幕中使用的 `ThemeStyles`、`applyButtonDefaultStyle` 与颜色标记常量


## 设计文档（仓库）

- [jog_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/jog_screen.md)
- [jog_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/jog_screen.md)
