---
title: "grbl_module_probe"
---

# grbl_module_probe

## 简介

`grbl_module_probe` 是 grbl 固件专用的**刀具长度 / 工作零点探测屏幕**。它提供一个全屏的 CNC 探测接口，可在任意可用轴上运行两遍 G38.2 探测循环，允许用户配置四个每轴参数（偏移、最大行程、退刀距离、进给速度），实时显示工件坐标和机器坐标位置，显示限位开关与探测针引脚的当前状态，并通过 `G10 L20 P0` 将结果写回工件坐标系。

**源文件：**
- `main/display/cnc/grbl/screens/probe_screen.cpp` —— 完整实现（命名空间 `probeScreen`）
- `main/display/cnc/grbl/screens/probe_screen.h` —— 公共 API（`create`、`setReturnScreen`、`clearResult`、`getResult`、`ProbeResult`）

该屏幕是一等 grbl 模块：它直接订阅 `ESP3DValues` 可观察对象，通过 `esp3dGcodeHandler` 发送 G 代码，并与共享的 `UIManager` 锁系统集成以实现连接门控。

---

## 架构概述

```mermaid
graph TD
    subgraph grbl_module["grbl_module（UI 框架与界面）"]
        PS[probeScreen 命名空间\ngrbl/screens/probe_screen.cpp]
        PH[probe_screen.h\nProbeResult · create · setReturnScreen]
    end

    subgraph ui_components["UI 组件"]
        GS[GenericScreen]
        PC[PanelComponent\n4 个探测参数项]
        VBC[VirtualButtonsComponent\n确定 · 播放/停止 · 返回]
        FSC[FirmwareStatusComponent]
        CSC[ConnectionStatusComponent\ngrbl_module_connection_status]
        IS[inputScreen\n数字编辑器]
    end

    subgraph values["Core - ESP3DValues"]
        FW[firmware_status]
        PRB[probe_status]
        ERR[last_error_status]
        AC[axis_count]
        PIN[pin_states]
        WP[position_wx…wc]
        MP[position_mx…mc]
        SS[server_status]
    end

    subgraph gcode["CNC 固件集成"]
        GH[esp3dGcodeHandler\nsendGcode]
    end

    subgraph router["grbl_module_screen_router"]
        SR[esp3d_screen_type.cpp\ncreateScreen]
    end

    subgraph caller["调用界面"]
        CTS[change_tool_screen\n或 main_screen]
    end

    caller -->|"setReturnScreen()\ncreateScreen(probe)"| SR
    SR -->|"probeScreen::create()"| PS
    PS -->|"拥有"| GS
    GS -->|"承载"| VBC
    GS -->|"承载"| PC
    PS -->|"延迟创建"| FSC
    PS -->|"延迟创建"| CSC
    PS -->|subscribes| FW
    PS -->|subscribes| PRB
    PS -->|subscribes| ERR
    PS -->|subscribes| AC
    PS -->|订阅| PIN
    PS -->|订阅| WP
    PS -->|订阅| MP
    PS -->|订阅| SS
    PS -->|"sendGcode(G38.2 / G1 / G10 / ? / !)"| GH
    PS -->|"show_numeric_input()"| IS
    IS -->|"probeParamInputCallback()"| PS
    caller -->|"getResult()"| PH
```

---

## 界面布局

```
┌─────────────────────────────────────────┐
│  [FirmwareStatus]       [ConnStatus]    │  ← overlays, deferred
│                                         │
│              [Z]                        │  ← btnAxe (axis selector)
│          0000.000                       │  ← position_big_label (WPos)
│        MPos:0000.000                    │  ← position_small_label (MPos)
│                                         │
│  ┌──────────────┐  ┌──────────────┐    │
│  │  O: 10.0     │  │  T: -50.0   │    │  ← Offset | MaxTravel
│  └──────────────┘  └──────────────┘    │
│  ┌──────────────┐  ┌──────────────┐    │
│  │  R: 3.0      │  │  F: 200     │    │  ← Retract | FeedRate
│  └──────────────┘  └──────────────┘    │
│                                         │
│  [status label ...........]  [●/✓/✗]  │  ← probe_status_label + icon/spinner
│                                         │
│  [X][Y][Z]          [A][B][C][P][O]   │  ← pin state indicators
│                                         │
│  [OK]          [▶/■]         [←]       │  ← VirtualButtons
└─────────────────────────────────────────┘
```

- **`btnAxe`** — 顶部中央的轴标签。在仅触摸的构建中可点击（循环切换所有轴），在带硬件开关的构建中仅在扩展轴槽位可点击。当开关处于位置 3 时，在 ≤3 轴的机器上会变为 `lock_b` 图标。
- **`position_big_label`** — 所选轴的当前工作位置（WPos），大字体（22 px）。
- **`position_small_label`** — 当前机器位置（MPos），带 `MPos:` 前缀，中等字体（14 px）。
- **探测参数按钮** — 2×2 网格，每个都可通过 `PanelComponent` 导航，并可点击打开数字编辑器。
- **状态栏** — 左侧：滚动文本标签；右侧：LVGL 加载动画（激活时）或图标（`ok_b` 绿色 / `close_b` 红色）。
- **引脚状态指示器** — 最多 8 个紧凑方块（X Y Z A B C P O），引脚未激活时隐藏。
- **虚拟按钮** — OK（切换编码器模式）、Play/Stop（开始/中止探测）、Back（返回）。

---

## 数据类型

### `ProbeResult`（public，`probe_screen.h`）

```cpp
enum class ProbeResult : uint8_t {
    NONE      = 0,  // no probe performed / result cleared
    SUCCESS   = 1,  // completed successfully
    FAILED    = 2,  // error, alarm, or no contact
    CANCELLED = 3   // user cancelled
};
```

用于屏幕间通信。调用方屏幕（例如 `change_tool_screen`）在用户从探测屏幕返回后，通过 `probeScreen::getResult()` 读取该值。

### `ProbeState`（私有，内部状态机）

```cpp
enum class ProbeState {
    IDLE,         // ready to start
    PRE_CHECK,    // sent "?", waiting for Idle
    SEEK,         // G38.2 fast pass in progress
    RETRACT,      // retract move in progress
    FEED,         // G38.2 slow precise pass in progress
    APPLY_OFFSET, // G10 L20 P0 in progress
    SUCCESS,      // terminal — probe OK
    FAILED,       // terminal — error / no contact
    CANCELLED     // terminal — user stopped
};
```

### `ProbeAxisValues`（私有，各轴参数）

```cpp
struct ProbeAxisValues {
    float offset;      // Probe offset applied via G10 L20 P0 (mm)
    float max_travel;  // Max probe travel distance; negative = toward workpiece (mm)
    float retract;     // Retract distance after fast contact (mm, always positive)
    float feed_rate;   // Fast-pass feed rate (mm/min); slow pass = feed_rate / 2
};
```

存储在 `std::map<uint32_t, ProbeAxisValues>` 中，以实际轴索引为键（0=X、1=Y、2=Z、3=A/U、4=B/V、5=C/W）。这些值在轴数量发生变化时依然保留：`initializeProbeAxisValues()` 只插入缺失的条目，从而保留用户在本次会话中所做的任何修改。

### `ProbeInputContext`（私有，输入编辑器状态）

```cpp
struct ProbeInputContext {
    std::string title;
    std::string value;
    std::string unit;
    float min_value;
    float max_value;
    int decimal_places;
};
```

由 `openInputEditorForProbeParam()` 在启动 `inputScreen::show_numeric_input()` 之前立即填充。之所以保存在静态变量中，是因为输入屏幕是一个独立的 LVGL 屏幕，它会销毁并重建探测屏幕的上下文。

---

## 探测序列状态机

```mermaid
stateDiagram-v2
    direction LR

    [*] --> IDLE : 屏幕已创建

    IDLE --> PRE_CHECK : 按钮 1（播放）\nstartProbeSequence()
    PRE_CHECK --> SEEK : firmware_status == IDLE\nsendProbeCommand(SEEK)
    PRE_CHECK --> FAILED : firmware_status == ALARM/error
    SEEK --> RETRACT : PRB contact == 1\nsendProbeCommand(RETRACT)
    SEEK --> FAILED : PRB contact == 0
    SEEK --> FAILED : firmware_status == ALARM/error
    RETRACT --> FEED : firmware_status == IDLE\nsendProbeCommand(FEED)
    RETRACT --> FAILED : firmware_status == ALARM/error
    FEED --> APPLY_OFFSET : PRB contact == 1\nsendProbeCommand(APPLY_OFFSET)
    FEED --> FAILED : PRB contact == 0
    FEED --> FAILED : firmware_status == ALARM/error
    APPLY_OFFSET --> SUCCESS : firmware_status == IDLE
    APPLY_OFFSET --> FAILED : firmware_status == ALARM/error

    SEEK --> CANCELLED : 按钮 1（停止）\nstopProbeSequence()
    RETRACT --> CANCELLED : 按钮 1（停止）
    FEED --> CANCELLED : 按钮 1（停止）
    APPLY_OFFSET --> CANCELLED : 按钮 1（停止）

    PRE_CHECK --> FAILED : 超时
    SEEK --> FAILED : 超时
    RETRACT --> FAILED : 超时
    FEED --> FAILED : 超时
    APPLY_OFFSET --> FAILED : 超时

    SUCCESS --> IDLE : 按钮 1（播放）再次按下
    FAILED --> IDLE : 按钮 1（播放）再次按下
    CANCELLED --> IDLE : 按钮 1（播放）再次按下
```

**活动状态**（显示加载动画，播放按钮变为停止）：`PRE_CHECK`、`SEEK`、`RETRACT`、`FEED`、`APPLY_OFFSET`。

**终止状态**（显示图标，已设置 `ProbeResult`）：`SUCCESS` → 绿色 `ok_b`；`FAILED` / `CANCELLED` → 红色 `close_b`。

状态转换由两个独立的订阅回调驱动：
- `on_firmware_status_update` —— 响应 `firmware_status` 可观察值中的 `"IDLE"` / `"RUN"` / `"ALARM"` / `"error:"`。
- `on_probe_status_update` —— 从 `probe_status` 可观察值中解析 `[PRB:x,y,z:0|1]`。

---

## G-code 命令

| 阶段 | 命令模板 | 示例（Z 轴） | 说明 |
|---|---|---|---|
| `PRE_CHECK` | `?`（实时） | `?` | 高优先级实时状态查询 |
| `SEEK` | `G91 G38.2 [axis][max_travel] F[feed_rate]` | `G91 G38.2 Z-50.0 F200` | 相对移动，接触工件或走完全程时停止 |
| `RETRACT` | `G91 G1 [axis][±retract] F[feed_rate]` | `G91 G1 Z3 F200` | 方向与 `max_travel` 的符号相反；自 a14 起使用用户设定的进给速度（此前为固定的 `F200`） |
| `FEED` | `G91 G38.2 [axis][max_travel] F[feed_rate/2]` | `G91 G38.2 Z-50.0 F100` | 半速以提高精度 |
| `APPLY_OFFSET` | `G10 L20 P0 [axis][offset]` | `G10 L20 P0 Z10.0` | 设置 WCS 零点并计入探板厚度偏移 |
| 停止 / 超时 | `!`（实时） | `!` | 由 `stopProbeSequence()` 发送的高优先级进给保持 |

`[axis]` 通过 `getAxisLetter(real_index)` 解析，该函数读取 `axis_names` 可观察值（`"XYZUVW"` / `"XYZABC"`），并遵循 grblHAL 的 `$376` UVW 重命名设置。未设置时回退为 `"XYZABC"`（标准 grbl 始终使用 `"XYZABC"`）。

---

## 探针参数系统

这四个参数以 2×2 按钮网格显示，并且可以按轴独立编辑：

| 按钮索引 | 短标签 | 完整标签 | 单位 | 约束条件 | 默认 Z | 默认 X/Y |
|---|---|---|---|---|---|---|
| 0 | `O:` | 偏移 | mm / in | −9999.9 … +9999.9，3 位小数 | 10.0 | 0.0 |
| 1 | `T:` | 最大行程 | mm / in | −9999.9 … +9999.9，3 位小数 | −50.0 | +30.0 |
| 2 | `R:` | 回缩距离 | mm / in | 0.0 … +9999.9，3 位小数 | 3.0 | 5.0 |
| 3 | `F:` | 进给速度 | mm-or-in/min | 1.0 … +9999.9，0 位小数（整数） | 200 | 300 |

默认值按轴类型有所不同：
- **X、Y** —— offset=0，travel=+30，retract=5，feed=300
- **Z** —— offset=10，travel=−50（负值 = 朝向工件），retract=3，feed=200
- **A/B/C（旋转轴）** —— offset=0，travel=+360，retract=10，feed=100

### 编辑流程

1. 用户点击某个参数按钮（或用编码器导航后按 OK）。
2. `onPanelEvent(ON_ACTIVE, item_id)` → `openInputEditorForProbeParam(item_id)`。
3. 启动 `inputScreen::show_numeric_input()`，传入标题、当前值、单位、最小/最大值以及小数位数。
4. 确认后，触发 C 函数回调 `probeParamInputCallback(value, user_data)`。
5. `onProbeParamValueChanged(item_id, new_value)` 更新 `probe_axis_values_map[effective_index]` 并刷新按钮标签。
6. 焦点恢复到被编辑的项，并重新应用其边框高亮。

项 0–2 的单位字符串由 `current_unit` 可观察值解析（`"1"` = 英寸 / 其他 = mm）。项 3 通过 `unit_per_min` 翻译标签追加 `/min`。

---

## 轴处理

### 选择模式

| 构建标志 | 轴循环切换 | 锁定行为 |
|---|---|---|
| 仅触摸（`!ESP3D_HARDWARE_SWITCH_FEATURE`） | 点击 `btnAxe` 循环切换所有实际轴（X→Y→Z→A→…→X） | 无锁定位置 |
| 硬件开关（`ESP3D_HARDWARE_SWITCH_FEATURE`） | 仅当 `axis_count > 4` 且 `axis_index == 3` 时 `btnAxe` 可点击 —— 循环切换扩展轴（A/B/C） | 在 ≤3 轴机器上开关置于位置 3 = 用户锁定 |

### 有效轴索引

`getCurrentAxisEffectiveIndex()` 将 UI 槽位（`axis_index` 0–3）和 `extended_axis_index` 映射为实际轴索引（0–5）：

| `axis_count` | `axis_index` | `extended_axis_index` | 实际索引 |
|---|---|---|---|
| ≤ 3 | 0/1/2 | — | 0/1/2 (X/Y/Z) |
| ≤ 3 | 3 | — | 锁定状态（无探头） |
| 4 | 0/1/2/3 | — | 0/1/2/3 (X/Y/Z/A) |
| ≥ 5 | 0/1/2 | — | 0/1/2 (X/Y/Z) |
| ≥ 5 | 3 | 0/1/2 | 3/4/5 (A/B/C) |

### UVW 重命名支持

显示的轴标签（`getAxisName` → `getAxisLetter`）和所有 G 代码命令（`getAxisLetter`）都从 `axis_names` 可观察值解析轴字母。在 `$376=1` 的 grblHAL 机器上，第 4 轴被探测为 `U`（而不是 `A`）。当 `axis_names` 未设置时（标准 grbl，或轴数 ≤ 3 的 grblHAL），回退值为 `"XYZABC"`。

每个轴字母都存放在按索引划分的静态存储中（`static char letters[6][2]`），因此返回的指针在调用之间始终保持有效。

---

## 位置显示

两个 LVGL 标签显示当前轴位置，通过 `ESP3DValues` 对全部十二个位置可观察值的订阅来更新：

- **`position_big_label`** — WPos（`position_wx` … `position_wc`），大字体（22 px）。
- **`position_small_label`** — MPos（`position_mx` … `position_mc`），带 `MPos:` 前缀，中等字体（14 px）。

### 节流（第 3 层）

位置回调以 10 Hz 触发（每个状态报告字段一次）。250 ms 的最小显示间隔可防止 LVGL 被淹没：

- WPos 和 MPos 两组维护**各自独立的时间戳**（`last_wpos_display_update_ms` / `last_mpos_display_update_ms`），因为来自同一次状态报告的所有回调都在同一个 LVGL tick 中到达。共用一个时间戳会让第二组得不到更新。
- 被节流时，会设置每组的待处理标志（`wpos_update_pending` / `mpos_update_pending`）。`position_flush_timer` 每 300 ms 触发一次，以捕获任何遗漏的更新。
- 当显示的轴收到新值且节流闸门通过时，相应的待处理标志会立即被清除。

---

## 引脚状态指示器

八个紧凑的方形标签显示限位和探头引脚的活动状态：

| 索引 | 引脚 | 来源字符 | 可见性 |
|---|---|---|---|
| 0–5 | X Y Z A B C（或按 `$376` 为 U V W） | `getAxisLetter(i)` | 当索引 ≥ `axis_count` 时隐藏 |
| 6 | 探头触发 (P) | `'P'`（固定） | 始终可见的槽位 |
| 7 | 探头断开 (O) | `'O'`（固定） | grblHAL 扩展；与 P 互斥 |

标签位于两个 `LV_FLEX_FLOW_ROW` 容器中：
- `pins_container_linear` — X、Y、Z（左上，绝对定位）。
- `pins_container_rotary` — A、B、C、P、O（右上，`LV_ALIGN_TOP_RIGHT`）。

隐藏的 flex 项不占用水平空间，因此 `O` 复用 `P` 的槽位不会带来额外的布局开销。

### 变化检测（第 2 层）

`on_pins_state_update()` 用 `strcmp` 将传入的 `|Pn:` 字符串与 `last_known_pin_states[12]` 比较。当字符串未变化时，所有 LVGL 隐藏/显示操作都会被跳过——该回调以 10 Hz 触发，而在实际引脚事件之间其值完全相同。

### 探头断开闸门（`|Pn:O`）

`probe_disconnected_` 由 `updatePinsStates()` 根据 `'O'` 字符设置。会产生两个效果：

1. **主动禁用播放按钮** — 在不处于活动探测序列时调用 `update_button(1, &play_b, false)`，以便在用户点击之前就通过界面传达该问题。
2. **`startProbeSequence()` 防御性闸门** — 即使按钮在断开状态下不知何故被点击，该函数也会拒绝执行，显示 `probe_error_disconnected` 翻译文本，并播放错误提示音。

---

## 锁定与连接闸门

该屏幕参与 `UIManager` 的两级锁定系统：

| 锁定级别 | 触发条件 | 效果 |
|---|---|---|
| **系统锁定** | `server_status ≠ "C"` 或 `canSendData() == false` | 播放按钮禁用；探测参数按钮禁用（`LV_STATE_DISABLED`）；位置标签变暗（30% 不透明度） |
| **用户锁定** | 在 ≤3 轴机器上开关位于位置 3 | 视觉效果相同；轴标签被 `lock_b` 图标替代 |

两个级别都在 `updateAxisDisplay()` 中通过 `ui_manager.getLockState()` 一并评估。`on_connection_status_update()` 在状态变化时立即调用 `systemSetLockState()`；`on_axis_count_update()` 则通过 `pending_axis_display_update` 延迟到连接确认（`"C"`）之后执行，以防止在固件尚未响应之前读取到错误的轴数。

---

## LVGL 生命周期

```mermaid
sequenceDiagram
    participant SR as 屏幕路由器
    participant PS as probeScreen::create()
    participant LVGL as LVGL（核心 1）
    participant EV as ESP3DValues

    SR->>PS: create()
    PS->>LVGL: GenericScreen(probe, button_configs)
    PS->>LVGL: PanelComponent(container, onPanelEvent)
    PS->>LVGL: btnAxe + axe_label
    PS->>LVGL: position_big_label + position_small_label
    PS->>LVGL: createProbeParameterButtons(container) - 4 个按钮
    PS->>LVGL: createProbeStatusBar(container)
    PS->>LVGL: pins_container_linear + pins_container_rotary + 8 个引脚标签
    PS->>EV: subscribe × 15（firmware_status、probe_status、\nerror_status、axis_count、pin_states、\npositions×12、server_status）
    PS->>LVGL: lv_timer（延迟执行）→ FirmwareStatusComponent\n+ ConnectionStatusComponent
    PS->>LVGL: updateAxisDisplay() - 初始状态

    note over LVGL: 屏幕处于活动状态 - 回调以 ≤10 Hz 触发

    PS->>LVGL: onButton1Release() → startProbeSequence()
    PS->>EV: firmware_status / probe_status 驱动状态机
    PS->>LVGL: setProbeUIState() - 加载指示器 / 图标 / 标签 / 按钮图标

    PS->>LVGL: onButton2Release() → cleanup_timer_cb
    PS->>PS: prepareForDestruction()\\n  - 取消订阅 × 15\\n  - 若正在运行则停止 stopProbeSequence\\n  - 删除 position_flush_timer\\n  - 删除 probe_timeout_timer
    PS->>LVGL: transition_timer_cb → createScreen(next_screen_target)
    LVGL->>PS: LV_EVENT_DELETE → onScreenDestroy()\\n  - 删除 panel_component\\n  - 删除 firmware_status_component\\n  - 删除 connection_status_component\\n  - ui_manager.unregisterScreen(probe)\\n  - 删除 probe_screen_obj_instance
```

**关键不变量：**

- `prepareForDestruction()` 受 `ESP3D_PREPARE_DESTRUCTION_GUARD` 保护——幂等；可以安全地多次调用。
- 屏幕 C++ 对象在 `onScreenDestroy` 中删除（由 LVGL 的 `LV_EVENT_DELETE` 触发），而不是在清理定时器中删除。
- `FirmwareStatusComponent` 和 `ConnectionStatusComponent` 在延迟定时器（`ESP3D_DEFERED_SCREEN_CREATION_DELAY_MS`）中创建，以便让 `create()` 保持快速，并避免在屏幕加载动画期间出现 LVGL 对象争用。
- 探测超时定时器（`probe_timeout_timer`）是一次性的 `lv_timer_t`。在 `probeTimeoutCallback` 中，指针在调用 `stopProbeSequence()` **之前**就被置为 NULL——这样可以避免重复删除，因为 `stopProbeSequence()` 也会尝试取消该定时器。

### 超时计算

```
timeout_ms = clamp((seek + retract + feed times in min) × 60 × 1.5 + 5 s, 10 s, 300 s) × 1000   // a14
```

应用于 `startProbeSequence()`。1.5× 安全系数用于覆盖通信延迟；+5 s 余量用于覆盖握手延迟。300 s 上限（此前为 120 s，在计入半速 FEED 行程后过短）可防止在参数配置错误时出现无限长的超时。

---

## 订阅参考

| `ESP3DValuesIndex` | 回调 | 用途 |
|---|---|---|
| `firmware_status` | `on_firmware_status_update` | 根据 Idle/Run/Alarm 驱动 PRE_CHECK→SEEK→RETRACT→FEED→APPLY_OFFSET→SUCCESS/FAILED 状态转换 |
| `probe_status` | `on_probe_status_update` | 解析 `[PRB:x,y,z:0\|1]` —— 用于 SEEK 与 FEED 阶段的接触检测 |
| `last_error_status` | `on_error_status_update` | 探测过程中出现任何固件错误信息 → 立即置为 FAILED |
| `axis_count` | `on_axis_count_update` | 重新初始化轴数值映射；刷新轴标签与探测参数显示 |
| `pin_states` | `on_pins_state_update` | 限位/探测引脚指示方块；设置 `probe_disconnected_` 门控 |
| `position_wx` … `position_wc` | `on_positions_update` | WPos DRO（大标签），节流为 250 ms |
| `position_mx` … `position_mc` | `on_positions_update` | MPos DRO（小标签），节流为 250 ms |
| `server_status` | `on_connection_status_update` | 系统锁定控制；`"C"` = 未锁定，其他任何值 = 已锁定 |

---

## 公共 API 参考

**头文件：** `main/display/cnc/grbl/screens/probe_screen.h`

### `probeScreen::create()`

```cpp
void create();
```

创建完整的探测屏幕，并将其设为当前活动的 LVGL 屏幕。仅由 grbl 屏幕路由器（`esp3d_screen_type.cpp::createScreen`）调用。发生严重故障时会抛出 `std::runtime_error`（订阅失败、UIManager 注册失败）。非关键组件故障（`FirmwareStatusComponent`、`ConnectionStatusComponent`）会被记录日志并静默跳过——屏幕在缺少这些覆盖组件的情况下仍可正常工作。

### `probeScreen::setReturnScreen()`

```cpp
void setReturnScreen(ESP3DScreenType screen);
```

覆盖返回按钮以及完成后导航所使用的默认返回目标（`main` 屏幕、`RETURN_SCREEN`）。如果需要非默认的返回目标，必须在 `create()` **之前**调用。当屏幕被销毁时，该值会重置为 `RETURN_SCREEN`。

### `probeScreen::clearResult()`

```cpp
void clearResult();
```

将 `last_result` 重置为 `ProbeResult::NONE`。应由起始屏幕在进入探测屏幕之前调用，以免上一次会话遗留的过期结果在返回时被误读。

### `probeScreen::getResult()`

```cpp
ProbeResult getResult();
```

返回最近一次探测序列的结果。用户从探测屏幕返回后应立即轮询此方法。

| `ProbeResult` | 含义 |
|---|---|
| `NONE` | 未执行探测，或调用了 `clearResult()` |
| `SUCCESS` | 两遍循环完成，且空闲状态确认了 `G10 L20 P0` |
| `FAILED` | 未接触、报警、固件错误或超时 |
| `CANCELLED` | 用户按下了 Stop 按钮 |

---

## 集成模式

标准的调用方是 `change_tool_screen`，它将探测结果检查与换刀确认串联起来：

```cpp
// Before launching the probe screen:
probeScreen::clearResult();
probeScreen::setReturnScreen(ESP3DScreenType::change_tool);
createScreen(ESP3DScreenType::probe);

// When returning from probe screen (in change_tool_screen::create()):
ProbeResult result = probeScreen::getResult();
if (result == ProbeResult::SUCCESS) {
    // proceed with tool change confirmation
} else if (result == ProbeResult::FAILED) {
    // show error state
}
```

---

## 编码器导航（PanelComponent）

`PanelComponent` 管理四个探测参数按钮之间的焦点。编码器在 LVGL 屏幕对象上生成 `LV_EVENT_KEY` 事件；`encoder_event_handler` 将这些事件转发给 `panel_component->handleEncoderEvent(e)`。

在带硬件编码器的构建版本（`ESP3D_HARDWARE_ENCODER_FEATURE`）中，按钮 0（OK）在 `PANEL_NAVIGATION_MODE`（编码器滚动焦点）与 `PANEL_EDITING_MODE`（编码器调整数值）之间切换 `PanelComponent`。在仅支持触摸的构建版本中，项目通过点按直接激活，不区分模式。

**焦点高亮：** 获得焦点的参数按钮使用更粗的边框（`ESP3D_BORDER_WIDTH_THICK`），颜色取自 `border_focus` 主题标记。未获得焦点的按钮使用 `ESP3D_BORDER_WIDTH_STANDARD` 与 `ESP3D_MENU_BORDER_COLOR`。每次焦点变化时，`onPanelEvent(ON_FOCUS, item_id)` 都会把这一样式应用到全部四个按钮。`onPanelEvent(ON_ACTIVE, item_id)` 会为获得焦点的参数打开数值输入编辑器。

---

## a14 变更（与 FluidNC 探测屏幕相同）

详细信息请参见 [fluidnc_module_probe.md](fluidnc_module_probe.md)；摘要如下：

- **参数存储在 NVS 中**（`esp3d_<axis>_probe_params`、`"offset;max_travel;retract;feed_rate"`，仅可从本屏幕编辑）。直线轴为每个工作单元保存一个区段（`mm;…;in;…`）；旋转轴则是一个简单的列表。`probe_axis_values_map` 现在是其所加载单元数值的缓存，当探测单元变化时会重新加载；编辑内容会写入当前活动单元的区段。默认值：X/Y `mm;0;30;5;300;in;0;1.2;0.2;12`，Z `mm;10;-50;3;200;in;0.4;-2;0.12;8`，A/B/C `0;360;10;100`。
- **探测单元：** G20/G21，或在 `esp3d_jog_position_unit` 开启时使用报告单元（`$13`）；旋转轴绝不使用英寸。当探测单元与工作单元不同时，每一行都是 G91 并带单元字；探测成功后会恢复从 `[GC:]` 读取的工作单元和距离模式。数值最多保留 4 位小数；进给速度在 in/min 下保留 1 位小数。
- **回缩使用用户设定的进给速度**（`F[feed_rate]`），而不是固定的 `F200`（在 G20 下意味着 200 in/min）。
- **超时覆盖整个序列**（寻的 + 回缩 + 半速进给），× 1.5 + 5 秒，并限制在 10–300 秒之间（原为 120 秒）。
- **启动被拒绝**的情况：机器处于不会自行变为 Idle 的稳定状态（STOP 之后的 Hold、Alarm、Door、grblHAL Tool、错误）；已处于 Idle 的机器会立即启动（该值直接读取，ESP3DValues 仅在变化时通知）。
- **STOP** 会发送进给保持并调用 `requestResetBeforeResume()`：下一个 `~` 会变成主机清除 + 软复位，因此被取消的移动永远不会恢复（[cnc_grbl.md](cnc_grbl.md)、[cnc_fluidnc.md](cnc_fluidnc.md#reset-before-resume-a14)）。
- 位置按钮徽标：报告位置的单元和活动 WCS（每次打开时用 `$G` 刷新，因为 grbl / grblHAL 只在连接时报告解析器状态）。

## 对应模块

探针屏幕在三个固件目标之间结构完全相同。差异仅限于 `.cpp` 文件：

| 模块 | 文件 | 固件 | 显著差异 |
|---|---|---|---|
| `grbl_module_probe` *(本模块)* | `main/display/cnc/grbl/screens/probe_screen.cpp` | grbl | 标准 grbl 状态字符串；实际中没有 `|Pn:O` grblHAL 扩展 |
| `fluidnc_module_probe`（见 [fluidnc_module_probe](fluidnc_module_probe.md)） | `main/display/cnc/fluidnc/screens/probe_screen.cpp` | FluidNC | 命令通过 WebSocket 下发；具备文件系统感知能力 |
| grblHAL 探针（位于 `grblhal_module` 内） | `main/display/cnc/grblhal/screens/probe_screen.cpp` | grblHAL | `$376` UVW 重命名；`|Pn:O` 探针断开门控；`server_status == "R"` PASSIVE 会阻止探针启动 |

`|Pn:O` 门控与 UVW 重命名代码在这个 grbl 变体中也存在（代码以复制方式共享），但 `server_status == "R"`（PASSIVE 模式）是 grblHAL 独有的概念——grbl 只使用 `"C"` 和 `"?"`。

---

## 依赖

| 依赖 | 作用 |
|---|---|
| `lvgl` | UI 渲染、事件系统、定时器 |
| [values](values.md) | `ESP3DValues` 可观察系统——所有实时数据下发 |
| [grbl_module_connection_status](grbl_module_connection_status.md) | 嵌入本屏幕的连接状态指示覆盖层 |
| [cnc_shared](cnc_shared.md) | `FirmwareStatusComponent` 覆盖层 |
| [ui_components](ui_components.md) | `PanelComponent`（编码器导航）、`VirtualButtonsComponent` |
| [common_screens](common_screens.md) | `inputScreen::show_numeric_input()`——数值参数编辑器 |
| [grbl_module_screen_router](grbl_module_screen_router.md) | `createScreen()`——调用 `probeScreen::create()` 的唯一入口 |
| [gcode_host](gcode_host.md) | `esp3dGcodeHandler.sendGcode()`——下发所有探针 G-code 与实时命令 |
| [ui_core](ui_core.md) | `UIManager`——锁定状态、主题令牌、方向、屏幕注册 |
| `esp3dTranslationService` | 所有用户可见字符串（空闲、处理中、探针步骤标签、错误信息） |

---

## 关键约束

- **仅限 LVGL 线程。** 所有方法——包括所有订阅回调——都运行在 Core 1（LVGL 任务）上。本模块内部无需额外的同步。
- **回调中不得阻塞。** `on_firmware_status_update` 与 `on_probe_status_update` 只调用 `lv_obj_*` 和 `sendProbeCommand()`。`sendProbeCommand()` 通过 `esp3dGcodeHandler.sendGcode()` 以非阻塞方式将 G-code 入队。
- **在离开屏幕之前必须调用 `prepareForDestruction()`。** `cleanup_timer_cb` 中的 `ESP3D_CLEANUP_TIMER_BODY` 宏与返回按钮处理器都会在启动过渡定时器之前调用它。
- **锁定期间不能启动探针。** `startProbeSequence()` 受 `VirtualButtonsComponent` 中播放按钮的 `isLockable = true` 标志控制，当 `ui_manager.getLockState()` 为 true 时该按钮会自动禁用。
- **探针运行中切换轴。** 如果探针序列正在运行时，开关位置或轴按钮改变了所选轴，则会立即调用 `stopProbeSequence()`，状态转为 `FAILED` 并使用 `probe_error_axis` 翻译字符串——这是一种安全中止，而不是静默的轴不匹配。
- **`std::map` 内存分配。** `probe_axis_values_map` 会动态分配内存，但只在屏幕创建时填充一次，且在探针序列运行期间不会增长。在三轴机器上它保存 3 个条目；在六轴机器上保存 6 个条目。
- **状态机回调中的 `std::string`。** `last_firmware_state` 以及 `on_firmware_status_update` 中的临时比较使用 `std::string`。它们以 ≤10 Hz 的频率运行，且仅在值变化时才分配内存——对于非实时的 UI 路径而言这是可接受的。关于项目中 `std::string` 使用的全局规则，参见 [esp32_memory_constraints](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)。
