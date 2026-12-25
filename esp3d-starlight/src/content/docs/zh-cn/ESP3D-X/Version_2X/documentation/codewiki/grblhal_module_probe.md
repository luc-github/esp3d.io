---
title: "grblhal_module_probe"
---

# grblhal_module_probe

## 简介

`grblhal_module_probe` 模块为 **grblHAL** 固件目标实现了**刀具长度 / 工件探测屏幕**。它提供由触摸/编码器驱动的界面，引导操作者完成两遍探测循环（快速寻位 → 退回 → 慢速精确进给 → 应用偏移），通过 grblHAL 的实时状态报告监控机床状态，并将探测结果回传给调用它的界面。

该模块位于：
```
main/display/cnc/grblhal/screens/probe_screen.cpp
namespace probeScreen
```

它是三个并行探测屏幕实现之一 —— 另外两个面向 [grbl_module_probe](grbl_module_probe.md) 和 [fluidnc_module_probe](fluidnc_module_probe.md) —— 每一种都针对其固件的状态报告协议做了适配，同时共享相同的视觉结构。

---

## 架构概述

```mermaid
graph TD
    subgraph grblhal_module["grblhal_module"]
        ROUTER["屏幕路由器<br/>（esp3d_screen_type.cpp）"]
        CONN["ConnectionStatusComponent<br/>（grblhal 变体）"]
        FW["FirmwareStatusComponent<br/>（共享 CNC）"]
        PROBE["probeScreen 命名空间<br/>（probe_screen.cpp）"]
        CHANGE["changeTool 屏幕"]
        FILES["files 屏幕"]
    end

    subgraph ui_framework["UI 框架"]
        GENERIC["GenericScreen"]
        PANEL["PanelComponent<br/>（4 个探测参数）"]
        VBTN["VirtualButtonsComponent<br/>（确定 · 播放/停止 · 返回）"]
        INPUT_SCR["inputScreen（数值）"]
    end

    subgraph core_platform["核心平台"]
        VALUES["ESP3DValues<br/>（可观察存储）"]
        GCODE_HANDLER["esp3dGcodeHandler<br/>（grblHAL）"]
        UIMGR["UIManager"]
        TRANS["TranslationService"]
    end

    ROUTER -->|"createScreen(probe)"| PROBE
    PROBE --> GENERIC
    PROBE --> PANEL
    PROBE --> CONN
    PROBE --> FW
    GENERIC --> VBTN
    PROBE -->|"参数编辑"| INPUT_SCR
    PROBE -->|"subscribe/get"| VALUES
    PROBE -->|"sendGcode"| GCODE_HANDLER
    PROBE -->|"锁定状态"| UIMGR
    PROBE -->|"翻译标签"| TRANS
```

参见 [grblhal_module](grblhal_module.md) 了解更完整的屏幕集合。  
参见 [cnc_grblhal](cnc_grblhal.md) 了解负责分发命令的 GCode 处理程序。  
参见 [gcode_host](gcode_host.md) 了解流式传输与流控机制。

---

## 组件清单

### 数据结构

#### `ProbeAxisValues`
每个轴的探测参数集。在 `std::map<uint32_t, ProbeAxisValues>` 中为每个轴索引保留一个实例，该实例**在轴切换之间持续保留** —— 操作者选择其他轴时，在某个轴上所做的编辑不会丢失。

| 字段 | 类型 | 默认值（Z） | 说明 |
|---|---|---|---|
| `offset` | `float` | `10.0` mm | 接触后通过 `G10 L20` 应用的工作坐标系偏移 |
| `max_travel` | `float` | `−50.0` mm | 最大探测行程；负值 = 向下（Z），正值 = 向上 |
| `retract` | `float` | `3.0` mm | 快速探测与进给探测之间的回退距离（始终为正） |
| `feed_rate` | `float` | `200.0` mm/min | 快速探测进给速度；进给探测以 `feed_rate / 2` 运行 |

各轴族的默认值：

| 轴 | offset | max_travel | retract | feed_rate |
|---|---|---|---|---|
| X、Y | 0 mm | +30 mm | 5 mm | 300 mm/min |
| Z | 10 mm | −50 mm | 3 mm | 200 mm/min |
| A、B、C | 0 mm | +360 mm | 10 mm | 100 mm/min |

#### `ProbeInputContext`
当操作者为四个探测参数之一打开数值编辑器时，传递给 [inputScreen](common_screens.md) 的临时上下文。

#### `ProbeResult`（公共 API 枚举）
屏幕退出后返回给调用方的最终结果：
- `NONE` —— 尚未运行探测
- `SUCCESS` —— 检测到接触并已应用偏移
- `FAILED` —— 探测未触发或发生了 grblHAL 错误
- `CANCELLED` —— 操作者按下了 Stop

#### `ProbeState`（内部状态机枚举）
参见下方的[探测状态机](#探测状态机)。

---

### UI 组件

```mermaid
graph TD
    SCR["GenericScreen（ESP3DScreenType::probe）"]
    SCR --> AXE["轴标签（btnAxe）<br/>点按循环切换轴"]
    SCR --> POS["位置区域<br/>WPos（大）/ MPos（小）"]
    SCR --> PARAMS["4 个参数按钮（2x2 网格）<br/>O：偏移 · T：最大行程<br/>R：退刀 · F：进给速度"]
    SCR --> STATBAR["探针状态栏<br/>文字标签 · 加载指示器 · 确定/关闭图标"]
    SCR --> PINS_LIN["引脚指示器 直线（XYZ）"]
    SCR --> PINS_ROT["引脚指示器 旋转（ABC · P · O）"]
    SCR --> VBTN["VirtualButtons<br/>btn0：确定/编码器模式<br/>btn1：播放-停止<br/>btn2：返回"]
    SCR --> FW_COMP["FirmwareStatusComponent<br/>（延迟加载，左上角）"]
    SCR --> CONN_COMP["ConnectionStatusComponent<br/>（延迟加载，右上角）"]
    PARAMS -->|编码器导航 + 激活| PANEL["PanelComponent<br/>（4 个项目，编码器焦点环）"]
    PARAMS -->|"编辑值"| INPUT["inputScreen（数值）"]
```

#### 探测参数按钮（2 × 2 网格）

| ID | 短标签 | 完整标签 | 单位 | 约束 |
|---|---|---|---|---|
| 0 | `O:` | 偏移 | mm / in | `-9999.9 … +9999.9`，3 位小数 |
| 1 | `T:` | 最大行程 | mm / in | `-9999.9 … +9999.9`，3 位小数 |
| 2 | `R:` | 回抽距离 | mm / in | `0 … +9999.9`（仅正值），3 位小数 |
| 3 | `F:` | 进给速度 | mm/min | `1 … +9999`，0 位小数（整数） |

聚焦项以较粗的 `border_focus` 颜色边框高亮显示；其余各项以标准宽度显示 `ESP3D_MENU_BORDER_COLOR`。[PanelComponent](ui_components.md) 负责驱动这四个项目之间基于编码器的导航。

#### 虚拟按钮

| 索引 | 空闲图标 | 激活（探测中）图标 | 功能 |
|---|---|---|---|
| 0 | `ok_b` | `ok_b` | 切换编码器模式（导航与编辑之间） |
| 1 | `play_b` | `stop_b` | 开始探测 / 停止探测。探针断开时禁用（`Pn:O`）。 |
| 2 | `back_b` | `back_b` | 返回上一级（带过渡清理） |

#### 引脚指示
维护八个方形指示标签——每个机器引脚字符对应一个：

| 索引 | 引脚字符 | 容器 | 显示条件 |
|---|---|---|---|
| 0–2 | X、Y、Z | `pins_container_linear` | `axis_count` 包含该轴且引脚处于活动状态 |
| 3–5 | A / U、B / V、C / W | `pins_container_rotary` | `axis_count` 包含该轴且引脚处于活动状态 |
| 6 | P | `pins_container_rotary` | 探针接触触发（`Pn:P`） |
| 7 | O | `pins_container_rotary` | 探针**断开**（`Pn:O`） |

在 grblHAL 报告中，`P` 与 `O` 互斥，并共用同一个 flex 槽位，因此不会占用额外的水平空间。

---

## 轴管理

### 轴数模式

屏幕会适配 grblHAL 配置的轴数（通过 `ESP3DValuesIndex::axis_count` 获取）：

```mermaid
graph LR
    subgraph three["3 轴或更少"]
        A0["开关位置 0-2 - X / Y / Z"]
        A3["开关位置 3 - LOCK"]
    end
    subgraph four["4 轴"]
        B0["开关位置 0-3 - X / Y / Z / A"]
    end
    subgraph five["5 轴或更多"]
        C0["开关位置 0-2 - X / Y / Z"]
        C3["开关位置 3 - 扩展插槽<br/>（点按轴标签可在 A-B-C 之间循环切换）"]
    end
```

锁定位置（3 轴或更少轴的机器上为开关槽 3）会设置 `UIManager::userSetLockState(true)`，将所有交互元素置灰并禁用 Play 按钮。

### UVW 重命名（grblHAL `$376`）
`getAxisLetter(uint32_t axis_index)` 读取 `axis_names` 可观察值（`ESP3DValuesIndex::axis_names`）。当 grblHAL 报告 `"XYZUVW"` 时，轴 3/4/5 会被命名为 U/V/W，而不是 A/B/C。所有 GCode 命令（`G38.2`、`G1`、`G10 L20`）和引脚指示标签都会自动遵循这一命名。

---

## 探测状态机

```mermaid
stateDiagram-v2
    [*] --> IDLE

    IDLE --> PRE_CHECK : 按下播放（探针已连接）
    IDLE --> FAILED : 按下播放（探针断开 Pn:O）

    PRE_CHECK --> SEEK : firmware_status IDLE - 机器就绪
    PRE_CHECK --> FAILED : firmware_status ALARM 或 ERROR

    SEEK --> RETRACT : PRB 触点 1 - 检测到接触
    SEEK --> FAILED : PRB 触点 0 - 无接触或 ALARM/ERROR

    RETRACT --> FEED : firmware_status IDLE - 回抽完成
    RETRACT --> FAILED : firmware_status ALARM 或 ERROR

    FEED --> APPLY_OFFSET : PRB 触点 1 - 检测到接触
    FEED --> FAILED : PRB 触点 0 - 无接触或 ALARM/ERROR

    APPLY_OFFSET --> SUCCESS : firmware_status IDLE - G10 完成
    APPLY_OFFSET --> FAILED : firmware_status ALARM 或 ERROR

    SEEK --> CANCELLED : 已按下停止
    RETRACT --> CANCELLED : 已按下停止
    FEED --> CANCELLED : 已按下停止
    APPLY_OFFSET --> CANCELLED : 已按下停止

    PRE_CHECK --> FAILED : 超时
    SEEK --> FAILED : 超时
    RETRACT --> FAILED : 超时
    FEED --> FAILED : 超时
    APPLY_OFFSET --> FAILED : 超时

    SUCCESS --> IDLE : 再次按下播放
    FAILED --> IDLE : 再次按下播放
    CANCELLED --> IDLE : 再次按下播放

    SUCCESS --> [*] : 返回已按下
    FAILED --> [*] : 返回已按下
    CANCELLED --> [*] : 返回已按下
    IDLE --> [*] : 返回已按下
```

每个终止状态（`SUCCESS`、`FAILED`、`CANCELLED`）都会设置 `ProbeResult` 用于跨屏幕通信，并更新状态栏图标（`ok_b` 绿色 / `close_b` 红色）。

---

## GCode 探测序列

```mermaid
sequenceDiagram
    participant UI as probeScreen
    participant GH as esp3dGcodeHandler
    participant FW as grblHAL 固件
    participant VAL as ESP3DValues

    Note over UI: 按下播放 - startProbeSequence()
    UI->>GH: "?" 实时状态，高优先级
    FW-->>VAL: firmware_status = IDLE
    VAL-->>UI: on_firmware_status_update - 从 PRE_CHECK 到 SEEK
    UI->>GH: "G91 G38.2 Z-50.0 F200" - SEEK 快速通过

    FW-->>VAL: firmware_status = RUN
    FW-->>VAL: PRB 0.000,0.000,-12.345:1
    VAL-->>UI: on_probe_status_update - 接触为真 - 从 SEEK 到 RETRACT
    UI->>GH: "G91 G1 Z3 F200" - 回缩（F = 用户进给速度）

    FW-->>VAL: firmware_status = IDLE
    VAL-->>UI: on_firmware_status_update - 从回缩转为进给
    UI->>GH: "G91 G38.2 Z-50.0 F100" - 进给速度除以 2

    FW-->>VAL: PRB 0.000,0.000,-12.347:1
    VAL-->>UI: on_probe_status_update - contact 为 true - 从进给转为应用偏移
    UI->>GH: "G10 L20 P0 Z10.0" - 应用偏移

    FW-->>VAL: firmware_status = IDLE
    VAL-->>UI: on_firmware_status_update - 成功
    Note over UI: 显示 ok_b 图标，存储 ProbeResult SUCCESS
```

### 每一步的 GCode 命令

| 步骤 | GCode 模板 | 说明 |
|---|---|---|
| PRE_CHECK | `?`（实时） | 以高优先级发送；在探测前确认机器处于 Idle 状态 |
| SEEK | `G91 G38.2 {axis}{max_travel} F{feed_rate}` | 快速探测行程；增量模式 |
| RETRACT | `G91 G1 {axis}{±retract} F{feed_rate}` | 方向与 `max_travel` 的符号相反；自 a14 起使用用户的进给速度（此前为固定的 `F200`） |
| FEED | `G91 G38.2 {axis}{max_travel} F{feed_rate/2}` | 以 SEEK 速度一半进行的慢速精确行程 |
| APPLY_OFFSET | `G10 L20 P0 {axis}{offset}` | 在探针接触点处设置工件坐标系偏移 |
| STOP | `!`（进给保持，实时） | 高优先级；在用户取消、切换轴或超时时发送 |

---

## 安全与超时

```mermaid
graph LR
    START["startProbeSequence()"]
    CALC["计算超时时间：\n（寻位 + 回抽 + 进给时间）x 60 x 1.5 + 5 秒\n限制为最小 10 秒、最大 300 秒"]
    TIMER["一次性 lv_timer\n- probeTimeoutCallback()"]
    TIMEOUT["发送进给保持（!）\nsetProbeUIState(FAILED, timeout)"]
    CANCEL["stopProbeSequence()\n定时器已删除"]

    START --> CALC --> TIMER
    TIMER -->|"触发"| TIMEOUT
    CANCEL -->|用户停止 / 轴切换 / 界面销毁| TIMER
```

此外，当 `probe_disconnected_` 为 `true` 时（由引脚状态字符串中的 `Pn:O` 设置），屏幕会**拒绝启动**探测序列。在此状态下，Play 按钮也会被主动禁用。

---

## 数据流与订阅

```mermaid
graph TD
    subgraph Store["ESP3DValues 可观察存储"]
        FS["firmware_status"]
        PS["probe_status"]
        ES["last_error_status"]
        AC["axis_count"]
        PI["pin_states"]
        SS["server_status"]
        POS_W["position_w x y z a b c"]
        POS_M["position_m x y z a b c"]
        AN["axis_names"]
    end

    subgraph Subscriptions["probeScreen 订阅"]
        FSU["on_firmware_status_update\n- 状态机转换"]
        PSU["on_probe_status_update\n- 根据 PRB 消息进行触点检测"]
        ESU["on_error_status_update\n- 固件出错时强制置为 FAILED"]
        ACU["on_axis_count_update\n- 重新初始化参数并重绘"]
        PIU["on_pins_state_update\n- 引脚指示器和 probe_disconnected 标志"]
        CSU["on_connection_status_update\n- 切换系统锁定"]
        POSU["on_positions_update\n- 对 WPos 和 MPos 显示进行节流"]
    end

    FS --> FSU
    PS --> PSU
    ES --> ESU
    AC --> ACU
    PI --> PIU
    SS --> CSU
    POS_W --> POSU
    POS_M --> POSU
    AN -->|"直接读取"| GAL["getAxisLetter()"]
```

### 位置显示节流

位置更新以 10 Hz 的频率到达（grblHAL 状态轮询）。屏幕对每一组（WPos 和 MPos 各自独立）应用 **250 ms 最小间隔**，并配有一个在 300 ms 后触发的刷新定时器，用于应用被节流而积压的更新。WPos 和 MPos 各自携带自己的 `last_*_display_update_ms` 时间戳，因此一组通过门限不会让另一组被饿死 —— 两个组都在同一个 LVGL tick 中由同一条 grblHAL 状态报告分发。

### 引脚状态变化检测

`on_pins_state_update` 使用 `strcmp` 将传入的字符串与上一次已知的值进行比较。如果完全相同，则跳过所有 LVGL 隐藏/显示操作。这避免了机器空闲时每秒 8 次以上的对象更新。

---

## 屏幕生命周期

```mermaid
sequenceDiagram
    participant ROUTER as 屏幕路由器
    participant NS as probeScreen::create()
    participant LVGL as LVGL 核心
    participant TIMER as LVGL 定时器

    ROUTER->>NS: create()
    NS->>NS: 重置过渡状态
    NS->>NS: 订阅 ESP3DValues（固件、探测、错误、轴、引脚、位置、服务器）
    NS->>LVGL: new GenericScreen(ESP3DScreenType::probe)
    NS->>LVGL: new PanelComponent（4 个探测参数项）
    NS->>LVGL: 创建轴标签块、位置标签、参数按钮 2x2 网格
    NS->>LVGL: 创建探测状态栏（标签 + 加载指示器 + 图标）
    NS->>LVGL: 创建引脚指示容器（直线 XYZ + 旋转 ABC P O）
    NS->>LVGL: 注册编码器、开关和销毁事件回调
    NS->>TIMER: 延迟定时器 - 新的 FirmwareStatusComponent
    NS->>TIMER: 延迟定时器 - 新的 ConnectionStatusComponent
    NS->>TIMER: position_flush_timer（300 毫秒重复执行）
    NS->>NS: updateAxisDisplay() - 初始状态

    Note over NS,TIMER: 屏幕已激活

    ROUTER->>NS: 返回按钮或界面切换
    NS->>NS: prepareForDestruction()
    NS->>NS: 取消订阅所有 ESP3DValues
    NS->>NS: 若探针处于活动状态则调用 stopProbeSequence()
    NS->>TIMER: 删除 probe_timeout_timer
    NS->>TIMER: 删除 position_flush_timer
    NS->>LVGL: 对所有组件调用 prepareForDestruction()
    NS->>LVGL: 移除编码器和开关的事件回调
    LVGL->>NS: LV_EVENT_DELETE 触发 - onScreenDestroy()
    NS->>NS: 删除组件，注销屏幕，删除 GenericScreen
```

所有清理工作都遵循 [UI Framework](ui_core.md) 中通用的**先准备后销毁**模式：`prepareForDestruction()` 先取消订阅并分离事件处理器；随后 LVGL 的 `LV_EVENT_DELETE` 回调释放内存。这样可以防止对象删除后仍有悬空回调被触发。

---

## 屏幕间通信（公共 API）

```cpp
namespace probeScreen {
    // Called before navigating to the probe screen to configure its return target
    void setReturnScreen(ESP3DScreenType screen);

    // Entry point — called by the screen router
    void create();

    // Called after returning from the probe screen to read the outcome
    ProbeResult getResult();

    // Reset result to NONE (call before launching a new probe sequence)
    void clearResult();
}
```

典型的调用方模式（例如来自 [changeTool 屏幕](grblhal_module_change_tool.md)）：
```cpp
probeScreen::clearResult();
probeScreen::setReturnScreen(ESP3DScreenType::change_tool);
// transition to probe screen via UIManager ...

// ... after returning:
if (probeScreen::getResult() == ProbeResult::SUCCESS) {
    // offset has been applied; resume tool change workflow
}
```

---

## 锁定与禁用行为

| 条件 | 效果 |
|---|---|
| `server_status != "C"`（未连接） | `systemSetLockState(true)` — 所有元素变灰，Play 被禁用 |
| 在 3 轴或更少的机器上开关处于位置 3 | `userSetLockState(true)` — 相同的视觉锁定效果 |
| `probe_disconnected_`（收到 `Pn:O`） | 主动禁用 Play 按钮；探测启动被阻止并给出错误反馈 |
| 上述任一条件解除 | 元素重新启用，调用 `panel_component->updateFocusVisuals()` |

锁定时，四个探测参数按钮会收到 `LV_STATE_DISABLED`，其标签不透明度降至 30%。位置标签同样会变暗。Back 按钮（`isLockable = false`）始终保持可用。

---

## 组件交互图

```mermaid
graph LR
    subgraph State["probeScreen 静态状态"]
        PM["probe_axis_values_map\n每个轴索引对应一个 std::map"]
        ST["current_probe_state\nProbeState 枚举"]
        AX["axis_index\nextended_axis_index"]
        PD["probe_disconnected_\nbool - Pn:O 门控"]
    end

    subgraph LVGLObj["LVGL 对象"]
        BTN_AXE["btnAxe - 轴标签"]
        POS_BIG["position_big_label - WPos"]
        POS_SM["position_small_label - MPos"]
        PARAM_BTN["probe_param_btns 0 至 3"]
        STAT_LABEL["probe_status_label"]
        SPINNER["processing_spinner"]
        ICON["probe_status_icon"]
        PIN_L["pins_labels 0 到 7"]
    end

    subgraph ChildComp["子组件"]
        PANEL_C["PanelComponent\n编码器焦点，4 项"]
        VBTN_C["VirtualButtonsComponent\n3 个按钮"]
        FW_C["FirmwareStatusComponent"]
        CONN_C["ConnectionStatusComponent"]
    end

    PM -->|"getCurrentProbeValues()"| PARAM_BTN
    ST -->|"setProbeUIState()"| SPINNER
    ST -->|"setProbeUIState()"| STAT_LABEL
    ST -->|"setProbeUIState()"| ICON
    ST -->|"update_button(1, play_b or stop_b)"| VBTN_C
    PD -->|"update_button(1, enabled?)"| VBTN_C
    AX -->|"getAxisName()"| BTN_AXE
    AX -->|"updatePositionDisplay()"| POS_BIG
    AX -->|"updatePositionDisplay()"| POS_SM
    PANEL_C -->|"ON_FOCUS - 边框高亮"| PARAM_BTN
    PANEL_C -->|"ON_ACTIVE - 打开 inputScreen"| PARAM_BTN
```

---

## 关键设计决策

1. **每个轴的参数映射持久保存** —— 切换轴时从不清空 `probe_axis_values_map`。仅为新条目插入默认值（由 `map::find` 保护），从而在单次屏幕会话内跨轴切换时保留用户的任何修改。

2. **两遍探测（先搜索后进给）** —— 快速搜索阶段以全进给速率迅速找到大致接触点；随后从退回位置以 `feed_rate / 2` 的慢速进给实现精确的重复性。这是 grblHAL / Grbl 控制器的标准探测做法。

3. **grblHAL 特有的 `Pn:O` 安全门控** —— `O` 引脚字符表示探测输入处于开路（未连接）状态。屏幕在 `on_pins_state_update` 中检测到该状态后，既禁用 Play 按钮，也拒绝 `startProbeSequence()`，从而避免 grblHAL 扩展引脚上报所特有的误接触或失控情况。

4. **探测期间不进行动态内存分配** —— GCode 命令字符串在栈上分配的 `char cmd[128]` 缓冲区中构建。`probe_axis_values_map` 是唯一的堆分配，且在创建时填充，而非在探测序列过程中。

5. **延迟创建覆盖层组件** —— `FirmwareStatusComponent` 和 `ConnectionStatusComponent` 通过一次性 LVGL 定时器（`ESP3D_DEFERED_SCREEN_CREATION_DELAY_MS`）在主屏幕布局完成后创建，避免初始渲染期间 LVGL 任务过载。

6. **按组独立的位置节流时间戳** —— WPos 和 MPos 各自拥有独立的 `last_*_display_update_ms` 时间戳。若共用一个时间戳，会导致其中一组的门控通过使另一组被饿死，因为两组都是在同一个 LVGL tick 中由同一条 grblHAL 状态报告分发的。

7. **切换轴会中止正在进行的探测** —— 如果在探测序列运行期间硬件开关或触摸轴选择器发生变化，会立即调用 `stopProbeSequence()`（Feed Hold `!`），状态转为 `FAILED` 并显示 "axis changed" 消息。这可防止在错误的轴上探测。

---

## a14 变更（与 FluidNC 探测屏幕相同）

详细信息请参见 [fluidnc_module_probe.md](fluidnc_module_probe.md)；摘要如下：

- **参数存储在 NVS 中**（`esp3d_<axis>_probe_params`、`"offset;max_travel;retract;feed_rate"`，仅可从本屏幕编辑）。直线轴为每个工作单位保存一个段（`mm;…;in;…`）；旋转轴则是一个简单的列表。`probe_axis_values_map` 现在是其所加载单位的数值缓存，当探测单位改变时重新加载；编辑内容会写入当前活动单位对应的段。默认值：X/Y `mm;0;30;5;300;in;0;1.2;0.2;12`，Z `mm;10;-50;3;200;in;0.4;-2;0.12;8`，A/B/C `0;360;10;100`。
- **探测单位：** G20/G21，或在 `esp3d_jog_position_unit` 开启时使用上报单位（`$13`）；旋转轴绝不使用英寸。当探测单位与工作单位不同时，每一行都是带单位字的 G91；探测成功后会恢复从 `[GC:]` 读取的工作单位和距离模式。数值最多 4 位小数；以 in/min 表示的进给速率保留 1 位小数。
- **以用户设定的进给速率退回**（`F[feed_rate]`），而非固定的 `F200`（在 G20 下即 200 in/min）。
- **超时覆盖整个序列**（搜索 + 退回 + 半速进给），× 1.5 + 5 秒，并限制在 10–300 秒之间（原为 120 秒）。
- **在机器处于不会自行变为 Idle 的稳定状态时拒绝启动**（STOP 之后的 Hold、Alarm、Door、grblHAL Tool、error）；已处于 Idle 的机器会立即启动（该值直接读取，ESP3DValues 仅在变化时通知）。
- **STOP** 会发送进给保持并调用 `requestResetBeforeResume()`：下一个 `~` 将变成主机清除 + 软复位，因此被取消的移动绝不会恢复（[cnc_grbl.md](cnc_grbl.md)、[cnc_fluidnc.md](cnc_fluidnc.md#reset-before-resume-a14)）。
- 位置按钮徽标：上报位置的单位以及当前活动的 WCS（每次打开时用 `$G` 刷新，因为 grbl / grblHAL 仅在连接时上报解析器状态）。

---

## 相关文档

| 文档 | 关系 |
|---|---|
| [grblhal_module](grblhal_module.md) | 父模块 —— 屏幕集合、屏幕路由器 |
| [grblhal_module_change_tool](grblhal_module_change_tool.md) | 换刀工作流中探测屏幕的主要调用方 |
| [grblhal_module_files](grblhal_module_files.md) | grblHAL 屏幕集合中的同级屏幕 |
| [grblhal_module_connection_status](grblhal_module_connection_status.md) | 作为覆盖层使用的 `ConnectionStatusComponent` |
| [grbl_module_probe](grbl_module_probe.md) | grbl 固件的等效探测屏幕 |
| [fluidnc_module_probe](fluidnc_module_probe.md) | FluidNC 固件的等效探测屏幕 |
| [cnc_shared](cnc_shared.md) | 共享的 `FirmwareStatusComponent`、点动屏幕、状态屏幕 |
| [cnc_grblhal](cnc_grblhal.md) | `esp3dGcodeHandler` —— 分发所有探测 GCode 命令 |
| [gcode_host](gcode_host.md) | 流式传输、流控、`ESP3DCommandType` 优先级级别 |
| [ui_components](ui_components.md) | `PanelComponent`、`VirtualButtonsComponent` |
| [common_screens](common_screens.md) | 用于探测参数数值编辑的 `inputScreen` |
| [ui_core](ui_core.md) | `GenericScreen`、`UIManager`、`ThemeStyles` |
| [values](values.md) | `ESP3DValues` 可观察存储 —— 所有已订阅的索引 |


## 设计文档（仓库）

- [probe_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/probe_screen.md)
