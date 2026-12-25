---
title: "grblHAL 模块 — 更换工具屏幕"
---

# grblHAL 模块 — 更换工具屏幕

## 简介

`grblhal_module_change_tool` 模块为 grblHAL 固件目标实现了**更换工具屏幕**。它为两种不同的刀具管理操作提供了完整的用户界面：

- **CHANGE 模式**（`T<n> M6`）：执行完整的 grblHAL 手动换刀协议 —— 读取换刀模式（`$341`）、发送运动命令、等待固件进入 "TOOL" 暂停状态（由 grblHAL 处理程序自动确认）、可选地使用对刀仪探测新刀具长度（`$TPW`、`$341` 模式 1-2），然后通过循环启动（`~`）恢复加工。
- **SET 模式**（`M61Q<n>`）：立即更新固件的当前刀具寄存器而不产生任何运动，然后可选地提示用户在探测屏幕上探测新刀具。

该屏幕作为 [`grblhal_module`](grblhal_module.md) 的子屏幕集成，可通过标准屏幕路由器（[`grblhal_module_screen_router`](grblhal_module_screen_router.md)）从主屏幕进入。

---

## 架构概述

```mermaid
graph TD
    subgraph grblhal_module_change_tool
        CT_SCREEN[change_tool_screen.cpp]
        CT_SM[ToolChangeState 状态机]
        CT_MODE[ToolChangeMode - CHANGE / SET]
        CT_PANEL[PanelComponent\n模式切换 + 目标刀具]
        CT_POS[位置显示\nMPos / WPos X·Y·Z]
        CT_STATUS[状态栏 + 旋转指示器]
        CT_PROBE_PROMPT[探测提示按钮]
    end

    subgraph UI_Framework
        GENERIC[GenericScreen]
        VBUTTONS[VirtualButtonsComponent]
        PANEL_COMP[PanelComponent]
        INPUT_SCR[inputScreen - 数字编辑器]
    end

    subgraph grblhal_shared_components
        FW_STATUS[FirmwareStatusComponent]
        CONN_STATUS[ConnectionStatusComponent]
        PROBE_SCR[probeScreen]
    end

    subgraph Core_Platform
        VALUES[ESP3DValues - 可观察存储]
        GCODE[esp3dGcodeHandler]
        TRANS[ESP3DTranslationService]
    end

    CT_SCREEN --> GENERIC
    CT_SCREEN --> CT_SM
    CT_SCREEN --> CT_PANEL
    CT_SCREEN --> CT_POS
    CT_SCREEN --> CT_STATUS
    CT_SCREEN --> CT_PROBE_PROMPT
    GENERIC --> VBUTTONS
    CT_PANEL --> PANEL_COMP
    CT_SCREEN --> FW_STATUS
    CT_SCREEN --> CONN_STATUS
    CT_SCREEN --> INPUT_SCR
    CT_SCREEN --> PROBE_SCR
    CT_SM --> GCODE
    CT_SCREEN --> VALUES
    CT_SCREEN --> TRANS
```

---

## grblHAL 手动换刀协议

CHANGE 模式的实现严格遵循 [grblHAL 手动换刀协议](https://github.com/grblHAL/core/wiki/Manual-tool-change-protocol)：

```
$341 (single-setting query: tool change mode)
  │
  └─► T<n> M6   (refused if $341 = 4: M6 ignored)
        │
        └─► grblHAL enters "TOOL" paused state
                 │
                 └─► grblHAL handler sends 0xA3 realtime ack (automatic)
                          │
                          └─► User physically installs tool
                                   │
                                   ├─► (Optional, $341 = 1/2) Pendant sends $TPW
                                   │        └─► Tool-setter probe cycles
                                   │
                                   └─► Pendant sends ~ (cycle start)
                                            │
                                            └─► grblHAL returns to IDLE
```

该流程与 WebUI 共用（两侧使用完全相同的流程）：[`tool_change_webui_pendant_consensus.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/tool_change_webui_pendant_consensus.md)。

### 自动应答（grblHAL 处理程序）

应答属于基础设施，而不是屏幕操作。`ESP3DGCodeHandlerService::processStatus()` 在状态报告中每次进入 Tool 状态时都会发送 `0xA3`，无论 M6 由谁发出（本屏幕、控制台、宏、作业、WebUI），即使换刀屏幕未打开也是如此。每次停留在 Tool 状态只发送一次应答（`_tool_ack_sent`，任何其他状态以及重新连接时都会清除它）。只有在手持控制器可以发送时才发送（`canSendNormalCommand()`：MPG 为 ACTIVE，或 MPG 已禁用）；PASSIVE 手持控制器不发送任何内容。这里不存在归属概念：当机器处于 Tool 状态时打开该屏幕，就会以 `WAITING_USER` 恢复流程，无论换刀是由谁发起的。

### 换刀模式（`$341`）

| `$341` | grblHAL 行为 | 屏幕 |
|---|---|---|
| 0 | 普通手动换刀，不对刀 | 无 `$TPW` 按钮 |
| 1 | `$TPW` 在当前位置探测 | `$TPW` 按钮，提示 *点动到对刀仪上方* |
| 2 | `$TPW` 自行移动到 G59.3 | `$TPW` 按钮 |
| 3 | 循环启动时在 G59.3 自动对刀 | 无 `$TPW` 按钮，`COMPLETING` 期间由固件探测 |
| 4 | 忽略 M6 | 拒绝 CHANGE（*请使用 M61Q*） |
| 未知 | 3 秒内无应答，或返回错误 | 与 2 相同 |

`ESP3DGCodeHandlerService::requestToolChangeModeRead()` 将 `fw_tool_change_mode` 设为 `"s"` 并发送 `$341`；`$341=<n>` 应答将其设为 `"0"`..`"4"`，挂起期间收到 `error:` 则设为 `"?"`。

> **重要**：grblHAL 使用标准的 `T<n> M6` 语法。仅 FluidNC 使用的 `M6T<n>` 形式在此**不**使用。关于 FluidNC 的对应实现，参见 [`fluidnc_module_change_tool`](fluidnc_module_change_tool.md)。

---

## 换刀模式

```mermaid
graph LR
    subgraph "面板项目 0 - 模式切换"
        SET["M61Q（SET 模式）\nM61Q&lt;n&gt; - 无运动\n仅更新固件刀具寄存器"]
        CHANGE["T&lt;n&gt; &gt;（CHANGE 模式）\nT&lt;n&gt; M6 - 完整协议\n需要物理换刀"]
    end
    SET <-->|"按下编码器或 OK 按钮"| CHANGE
```

| 模式 | 发送的 GCode | 运动 | 协议步骤 | 探针选项 |
|---|---|---|---|---|
| **SET**（`M61Q`） | `M61Q<n>` | 无 | 立即更新寄存器 | 是 —— 通过探针提示导航到 [`probeScreen`](grblhal_module_probe.md) |
| **CHANGE**（`T<n> M6`） | `$341`，然后 `T<n> M6` | 是 | 完整协议，自动确认 | WAITING_USER 状态期间内置 `$TPW`（`$341` 1/2） |

---

## 状态机

该屏幕拥有一个单线程状态机（`ToolChangeState`），它完全由运行在 LVGL 线程（Core 1）上的固件状态回调驱动。

```mermaid
stateDiagram-v2
    [*] --> IDLE : create()

    IDLE --> CHECKING_MODE : 按钮1（CHANGE 模式）\nrequestModeThenStart() - 已发送 $341
    IDLE --> SUCCESS : 按钮1（SET 模式）\nexecuteSetCurrentTool() - 已发送 M61Q

    CHECKING_MODE --> MOVING_TO_CHANGE : $341 = 0-3 / 未知 / 3 秒\nstartToolChange() - 已发送 T&lt;n&gt; M6
    CHECKING_MODE --> FAILED : $341 = 4（忽略 M6）
    CHECKING_MODE --> CANCELLED : 按钮1 取消（未发送任何内容）

    MOVING_TO_CHANGE --> WAITING_USER : 固件状态包含 "TOOL"\n（处理程序确认 0xA3）超时已取消
    MOVING_TO_CHANGE --> CANCELLED : 按钮1 取消\nabortToolChange() - 软复位

    WAITING_USER --> PROBING : 按钮0 探测（$341 1/2）\nsendToolProbe() - 已发送 $TPW
    WAITING_USER --> COMPLETING : 按钮1 完成\n已发送循环启动 ~

    PROBING --> WAITING_USER : 固件返回 "TOOL"\n在观察到运动之后
    PROBING --> CANCELLED : 按钮1 取消

    COMPLETING --> SUCCESS : 固件状态包含 "IDLE"\ncurrent_tool 已更新

    SUCCESS --> IDLE : 再次按下 Button1 START
    FAILED --> IDLE : 再次按下 Button1 START
    CANCELLED --> IDLE : 再次按下 Button1 START

    MOVING_TO_CHANGE --> FAILED : ALARM 或 60 秒超时
    WAITING_USER --> FAILED : ALARM
    PROBING --> FAILED : ALARM 或 60 秒超时
    COMPLETING --> FAILED : ALARM 或 60 秒超时
```

### 状态说明

| 状态 | 说明 |
|---|---|
| `IDLE` | 就绪。面板和目标刀具选择器可编辑。两种模式均可用。 |
| `CHECKING_MODE` | 已发送 `$341`。在 `T<n> M6` 之前等待应答（3 秒）。可取消（尚未向机器发送任何内容）。 |
| `MOVING_TO_CHANGE` | 已发送 `T<n> M6`。等待固件进入 "TOOL" 暂停状态。60 秒超时生效。可取消。 |
| `WAITING_USER` | 固件处于 "TOOL" 状态，已由处理程序确认。用户必须实际安装新刀具。可使用 `$TPW`（探针、`$341` 1/2 或未知）和 `~`（完成）。提示文本依 `$341` 而定。无超时 —— 由用户驱动。 |
| `PROBING` | 已发送 `$TPW`。等待对刀仪探测循环完成。当固件离开 "TOOL" 状态后重新进入该状态时检测到。60 秒超时生效。 |
| `COMPLETING` | 已发送循环开始符 `~`。等待固件返回 "IDLE"。 |
| `SUCCESS` | 操作完成。`current_tool` 已更新为 `target_tool`。面板重新启用。 |
| `FAILED` | 操作失败（报警、超时或同刀具错误）。面板重新启用以便重试。 |
| `CANCELLED` | 用户中止。发出软复位，然后进行恢复（见 *报警与错误恢复*）：仅在处于 Idle 状态且刀具号发生变化时才发送 `M61Q<previous_tool>`。 |

---

## 组件构成

```mermaid
graph TD
    subgraph "GenericScreen - ESP3DScreenType::change_tool"
        SCREEN_OBJ[lv_screen 根节点]
        CONTAINER[可旋转容器]
        VBTN["VirtualButtonsComponent\n3 个硬件映射按钮"]
    end

    subgraph 容器子元素
        HEADER["刀具选择器标题栏\nmode_btn + target_btn\n由 PanelComponent 管理"]
        POS["位置显示\nMPos X/Y/Z  ·  WPos X/Y/Z\n6 个实时标签"]
        STATUS_BAR["状态栏\nstatus_label + spinner\nprobe_prompt_container"]
        FW_OVL["FirmwareStatusComponent\n（覆盖层）"]
        CONN_OVL["ConnectionStatusComponent\n（覆盖层）"]
    end

    CONTAINER --> HEADER
    CONTAINER --> POS
    CONTAINER --> STATUS_BAR
    CONTAINER --> FW_OVL
    CONTAINER --> CONN_OVL
    SCREEN_OBJ --> VBTN
```

### 面板项

`PanelComponent` 管理 Tool Selector Header 内的两个交互项：

| 常量 | 面板角色 | 默认标签 | 交互 |
|---|---|---|---|
| `ITEM_ID_MODE`（`panel_id_mode`） | 模式切换按钮 | `M61Q` 或 `T<n> >` | 编码器点击 → 立即切换 CHANGE ↔ SET |
| `ITEM_ID_TARGET`（`panel_id_target`） | 目标刀具按钮 | `T<n>` | 编码器滚动 → 递增/递减 · 点击 → 打开数字 [`inputScreen`](common_screens.md)（范围 0–255） |

编码器导航在这两个项之间循环切换焦点。在 SET 模式下，模式按钮标签显示为 `M61Q`；在 CHANGE 模式下显示为 `T<n> >`，其中 `<n>` 为 `current_tool`。

---

## 数值订阅

该屏幕在创建时订阅以下 [`ESP3DValues`](values.md) 可观察对象，并在 `prepareForDestruction()` 中取消订阅：

| 数值索引 | 回调 | 用途 |
|---|---|---|
| `parser_state` | `on_parser_state_update` | 读取 `T` 字段以跟踪 `current_tool` 编号 |
| `firmware_status` | `on_firmware_status_update` | 主状态机驱动（TOOL / IDLE / ALARM / HOLD 状态转换） |
| `position_wx` `position_wy` `position_wz` | `on_positions_update` | 更新 WPos 显示（按组节流） |
| `position_mx` `position_my` `position_mz` | `on_positions_update` | 更新 MPos 显示（按组节流） |
| `server_status` | `on_connection_status_update` | 连接监控（记录日志；覆盖层由 `ConnectionStatusComponent` 处理） |
| `fw_tool_change_mode` | `on_tool_change_mode_update` | `CHECKING_MODE` 中的 `$341` 应答（`"s"` 表示待处理，`"0"`..`"4"`，`"?"`） |

---

## 位置显示节流

位置更新以高频率来自固件状态轮询。两级节流可防止过多的 LVGL 重绘，同时保证最终一致性。

```mermaid
flowchart TD
    CB["on_positions_update callback\n(one of 6 axis indices)"] --> WHICH{"WPos or MPos\ngroup?"}
    WHICH -->|WPos| WT{"now − last_wpos_ms\n< 250 ms?"}
    WHICH -->|MPos| MT{"now − last_mpos_ms\n< 250 ms?"}

    WT -->|是| WP["wpos_update_pending = true\nreturn early"]
    WT -->|否| WU["Update all 3 WPos labels\nfrom values store\nlast_wpos_ms = now"]

    MT -->|是| MP["mpos_update_pending = true\nreturn early"]
    MT -->|否| MU["从 values store 更新全部 3 个 MPos 标签\nlast_mpos_ms = now"]

    subgraph 刷新定时器 - 300 毫秒周期
        FT["position_flush_timer_cb"] --> CHECK{"wpos_pending 或\nmpos_pending？"}
        CHECK -->|是| SYNC["updatePositionDisplay\n从 store 更新全部 6 个标签"]
        CHECK -->|否| NOOP["空操作"]
    end
```

**设计依据**：WPos 和 MPos 各自维护独立的时间戳和独立的待处理标志，因为全部六个位置回调都在同一个 LVGL tick 中触发（来自同一次固件状态上报）。若共用一个时间戳，后触发的那一组会被饿死；若共用一个标志，则当其中一组通过门限而另一组仍在等待时，该标志会被清除。

---

## 虚拟按钮映射

按钮标签和启用状态会根据 `current_state` 和固件状态动态变化。所有更新都通过 `updateVirtualButtons()` 完成。

| 状态 | 按钮 0（左） | 按钮 1（中） | 按钮 2（右） |
|---|---|---|---|
| `IDLE` / `SUCCESS` / `FAILED` / `CANCELLED` | `ok_b` ✓ | `change_b`（仅在 fw=IDLE 且操作有效时启用） | `back_b` ✓ |
| `CHECKING_MODE` / `MOVING_TO_CHANGE` / `PROBING` / `COMPLETING` | — | `stop_b` 取消 | — |
| `WAITING_USER` | `zero_b` $TPW 探测（仅当 `$341` 为 1/2 或未知时） | `play_b` 完成（~） | — |
| *等待探测决定* | 已禁用 | 已禁用 | 已禁用 |

在 CHANGE 模式下，当 `current_tool == target_tool`（换刀将无实际效果）时，中间按钮会额外被禁用；在有取消／失败恢复待处理时同样如此。

---

## 发出的 GCode 命令

所有命令都通过 `esp3dGcodeHandler` 路由（见 [`cnc_grblhal`](cnc_grblhal.md)）：

| 操作 | 命令 | `ESP3DCommandType` | 优先级 |
|---|---|---|---|
| 读取换刀模式 | `$341`（`requestToolChangeModeRead()`） | `normal` | 默认 |
| 开始换刀 | `T<n> M6` | `normal` | 默认 |
| 确认暂停（grblHAL 处理程序，自动） | `0xA3`（`GRBLHAL_RT_TOOL_ACK`） | `realtime` | 高 |
| 对刀仪探测 | `$TPW` | `normal` | 默认 |
| 恢复加工 | `~`（`GRBL_RT_CYCLE_START`） | `realtime` | 高 |
| 中止／取消 | `0x18`（`GRBL_RT_SOFT_RESET`） | `realtime` | 高 |
| 设置刀具寄存器 | `M61Q<n>` | `normal` | 默认 |
| 恢复：进入 Idle 后重新读取刀具 | `$G` | `normal` | 默认 |
| 取消／超时／报警后回退（仅在刀具已改变时） | `M61Q<previous_tool>` | `normal` | 默认 |

---

## 子屏幕导航

```mermaid
sequenceDiagram
    participant User
    participant CT as change_tool_screen
    participant IN as inputScreen
    participant PR as probeScreen

    User->>CT: 点击 target_btn
    CT->>IN: inputScreen::create(numeric, 0-255)
    IN-->>CT: inputEditorCallback(value)
    CT->>CT: target_tool 已更新

    User->>CT: SET 模式 → Button1 START
    CT->>CT: executeSetCurrentTool() - 已发送 M61Q
    CT->>CT: showProbePrompt(true)

    User->>CT: 提示中的 "Probe Tool" 按钮
    CT->>PR: setReturnScreen(change_tool)\nclearResult()\ncreate()
    PR-->>CT: handleProbeScreenReturn()
    CT->>CT: getResult() 映射为\nSUCCESS / FAILED / SUCCESS(cancelled)
```

当用户在探测提示中点击“忽略”时，操作保持为 `SUCCESS`（M61Q 已经成功），并且不会跳转离开当前页面。

---

## 超时处理

在以下情况会创建一个 60 秒的 LVGL 定时器（`TOOL_CHANGE_TIMEOUT_MS = 60 000 ms`）：
- 发送 `T<n> M6` 时（`MOVING_TO_CHANGE` 状态）
- 发送 `$TPW` 时（`PROBING` 状态）
- 发送循环开始符 `~` 时（`COMPLETING` 状态）

在 `WAITING_USER` 状态下不运行超时。另有一个 3 秒定时器（`TOOL_CHANGE_MODE_READ_TIMEOUT_MS`）限制 `CHECKING_MODE`：到期时模式未知，换刀流程继续进行。

60 秒定时器到期时：`abortToolChange(FAILED, "Timeout", reset)` —— 软复位 `0x18`，立即显示 `FAILED`，然后执行下文的恢复流程。

超时定时器在以下情况被取消：
- 固件进入 "TOOL" 状态（`MOVING_TO_CHANGE` → `WAITING_USER` —— 此后由用户驱动）。
- 固件返回 `IDLE`（`COMPLETING` → `SUCCESS`）。
- `$TPW` 探测完成（`PROBING` → `WAITING_USER`）。
- 用户取消，或收到 ALARM（`abortToolChange()`）。

---

## 报警与错误恢复

取消、超时和报警共用同一条恢复规则（共识 §2）：`abortToolChange()` 发送软复位（报警之后不发送：机床已经停止），并设置 `recovery_pending`。当机床处于 ALARM 状态时，屏幕显示 *Alarm: unlock required ($X)*，并且**不**发送 `M61Q`（G 代码被锁定 → 错误 9）。一旦回到 Idle，`startRecoveryRead()` 发送 `$G`，`recovery_timer_cb` 在 1 秒后读取解析器状态（`TOOL_CHANGE_RECOVERY_READ_MS`；数值仅在变化时通知）：只有当固件的刀具号不同时才发送 `M61Q<previous_tool>`。未在本屏幕上启动的换刀（`previous_tool_valid` 为 false：从 Tool 状态恢复）不会执行回退。因离开屏幕而中断的恢复流程，会在屏幕重新打开且机床处于 Idle 状态时继续。

```mermaid
flowchart TD
    ALARM["固件状态包含 'ALARM'"] --> ACTIVE{"当前状态是\n活动操作吗？"}
    ACTIVE -->|是| ABORT["abortToolChange(FAILED, no reset)\nrecovery_pending = true"]
    ABORT --> UNLOCK["'Alarm: unlock required ($X)'\n处于 Alarm 时不发送 M61Q"]
    ACTIVE -->|否 - 已可编辑| IGNORE["无状态变化"]
    UNLOCK --> IDLE_R["固件回到 IDLE ($X)"]
    IDLE_R --> GQ["已发送 $G，1 秒后读取解析器状态"]
    GQ --> CHG{"刀具编号 !=\nprevious_tool？"}
    CHG -->|是| M61["M61Q&lt;previous_tool&gt;"]
    CHG -->|否| NOP["无命令"]

    HOLD_TO_IDLE["先前状态：HOLD / TOOL / error\n新状态：IDLE"] --> CANCELLED_FAILED{"状态为 CANCELLED\n还是 FAILED？"}
    CANCELLED_FAILED -->|是| SAME{"CHANGE 模式且\n当前 == 目标？"}
    SAME -->|是| FAIL2["FAILED - 相同刀具错误"]
    SAME -->|否| IDLE_STATE["IDLE - 就绪"]
    CANCELLED_FAILED -->|否| IDLE_STATE
```

---

## 屏幕生命周期

```mermaid
flowchart TD
    A["createScreen(ESP3DScreenType::change_tool)"] --> B["changeToolScreen::create()"]
    B --> C["如果存在则清理已有实例"]
    C --> D["重置过渡 + 清理状态标志"]
    D --> E["从 parser_state 读取 current_tool"]
    E --> F["如果是重新进入则恢复 saved_target_tool"]
    F --> G["GenericScreen construction\n3 virtual button configs"]
    G --> H["createToolSelectorHeader()\nPanelComponent + 2 items"]
    H --> I["createPositionDisplay()\n6 axis labels"]
    I --> J["createStatusBar()\nstatus_label + spinner\nprobe_prompt_container"]
    J --> K["FirmwareStatusComponent (std::nothrow)"]
    K --> L["ConnectionStatusComponent (std::nothrow)"]
    L --> M["启动 position_flush_timer"]
    M --> N["订阅 9 个数值索引"]
    N --> O["从数值存储中为位置显示提供初始值"]
    O --> P["setToolChangeState() - 确定初始状态"]
    P --> Q["如果是返回则调用 handleProbeScreenReturn()"]
    Q --> R["屏幕活动 - 事件循环"]

    R --> S{"用户或固件事件"}
    S --> R

    R --> T["触发返回或切换"]
    T --> U["prepareForDestruction()\n取消所有订阅 · 删除定时器 · 重置指针"]
    U --> V["cleanup_timer_cb → transition_timer_cb"]
    V --> W["createScreen(next_screen_target)"]
    W --> X["onScreenDestroy()\n删除组件 · 删除 screen_instance"]
```

### 初始状态判定

在 `create()` 中，初始 `ToolChangeState` 按如下方式判定：

| 固件状态 | 条件 | 初始状态 | 消息 |
|---|---|---|---|
| 包含 `"TOOL"` | 任意 | `WAITING_USER` | grblHAL 换刀待处理（已由 handler 确认），无论由谁发起都会继续；`$341` = 最后读取的值 |
| 非 `"IDLE"` 或不可用 | 任意 | `FAILED` | 固件忙或已断开 |
| `"IDLE"` | CHANGE 模式且 `current_tool == target_tool` | `FAILED` | 同刀具错误 |
| `"IDLE"` | 其他情况 | `IDLE` | 就绪 |

### 生命周期防护

| 防护 | 用途 |
|---|---|
| `is_prepared_for_destruction` | 防止重复调用 `prepareForDestruction()` |
| `cleanup_executed` | 防止清理定时器重复执行 |
| `ESP3D_PREPARE_DESTRUCTION_GUARD` 宏 | 在函数入口原子地设置两个标志 |
| 所有 `new` 使用 `std::nothrow` | 分配失败时优雅降级——LVGL 上下文中不会出现未捕获异常 |
| 空值与 `lv_obj_is_valid()` 检查 | 在部分构造后或 `prepareForDestruction()` 之后仍然安全 |

---

## 跨重入的状态保持

该屏幕使用静态局部变量，在跳转到子屏幕（输入编辑器或探测屏幕）并返回时保留上下文：

| 变量 | 是否保留 | 清除时机 |
|---|---|---|
| `saved_target_tool` | 是——在 `prepareForDestruction()` 中设置 | 成功完成，或正常恢复 IDLE |
| `current_tool` | 是——静态 | 由 `on_parser_state_update` 实时更新 |
| `previous_tool` | 是——静态 | 每次调用 `startToolChange()` 时覆盖（`previous_tool_valid` 在成功 / 恢复结束前为 true） |
| `recovery_pending` | 是——静态 | 由 `abortToolChange()` 设置，进入 Idle 后消费一次（`startRecoveryRead()`） |
| `returning_from_probe` | 是——静态 | 在 `handleProbeScreenReturn()` 中清除 |
| `current_mode` | 是——静态 | 从不清除；跨会话持久保留 |
| `last_firmware_state` | 是——静态 | 每次调用 `on_firmware_status_update` 时更新 |
| `first_init`（局部静态） | 仅一次 | 从不清除——控制首次的目标默认值 |

---

## 依赖项汇总

| 模块 / 组件 | 作用 | 参考 |
|---|---|---|
| `GenericScreen` | 基础屏幕、容器、虚拟按钮基础设施 | [ui_core](ui_core.md) |
| `PanelComponent` | 模式切换与目标刀具选择器，支持编码器导航 | [ui_components](ui_components.md) |
| `FirmwareStatusComponent` | 容器顶部的固件状态覆盖层 | [firmware_status](cnc_shared.md) |
| `ConnectionStatusComponent` | 连接状态覆盖层 | [grblhal_module_connection_status](grblhal_module_connection_status.md) |
| `probeScreen` | SET 模式后可选的刀长探测 | [grblhal_module_probe](grblhal_module_probe.md) |
| `inputScreen` | 目标刀具号（0–255）的数字编辑器 | [common_screens](common_screens.md) |
| `ESP3DValues` | 可观察存储：`firmware_status`、`parser_state`、位置 | [values](values.md) |
| `esp3dGcodeHandler` | 向固件发送所有 GCode 与实时命令 | [cnc_grblhal](cnc_grblhal.md) |
| `ESP3DTranslationService` | 所有用户可见字符串 | [translations](translations.md) |
| `esp3d_screen_type.cpp` | 实例化本屏幕的 `createScreen()` 路由 | [grblhal_module_screen_router](grblhal_module_screen_router.md) |

---

## 文件参考

| 文件 | 说明 |
|---|---|
| `main/display/cnc/grblhal/screens/change_tool_screen.cpp` | 完整实现——`changeToolScreen` 命名空间 |
| `main/display/cnc/grblhal/screens/change_tool_screen.h` | 公共 API：`changeToolScreen::create()` |
| `main/display/cnc/grblhal/screens/esp3d_screen_type.cpp` | 屏幕路由：将 `ESP3DScreenType::change_tool` 映射到 `changeToolScreen::create()` |

---

## 并行实现

换刀屏幕存在于全部三种 CNC 固件目标中。grblHAL 变体的区别在于 grblHAL 特有的 `0xA3` 实时确认命令（由 handler 发送）、`$341` 模式读取以及 `$TPW` 对刀仪探测集成：

| 目标 | 模块 | 关键区别 |
|---|---|---|
| **grblHAL** | `grblhal_module_change_tool` *（本文档）* | `$341` + `T<n> M6` + 自动 0xA3 确认 + 可选 `$TPW` + `~` 恢复 |
| **grbl** | [`grbl_module_change_tool`](grbl_module_change_tool.md) | 结构相同；实时常量不同 |
| **FluidNC** | [`fluidnc_module_change_tool`](fluidnc_module_change_tool.md) | `M6T<n>` 语法；状态检测逻辑不同 |


## a14 变更

- **与 WebUI 对齐的流程（2026-11-14，修复）。** grblHAL handler 中自动 `0xA3` 确认（移除手动 Ack 步骤与 `WAITING_ACK`），每次 Start 时读取 `$341`（`CHECKING_MODE`：模式 4 被拒绝，模式 0/3 隐藏 `$TPW`，按模式给出提示），取消 / 超时 / 报警恢复（软复位、上报 Alarm、重新读取 `$G`、条件性 `M61Q`），无所有权（Tool 中的换刀无论由谁发起都会继续）。未经硬件测试：`tests/grblhal_test_plan.md` §4。
- **用户操作期间不计时。** 屏幕等待用户更换刀具（`WAITING_USER`）时不运行超时；序列继续时重新开始 `TOOL_CHANGE_TIMEOUT_MS`（60 秒）计时。
- **错误显示。** 错误在消息下方显示警告图标（错误颜色）；消息具有固定宽度并滚动显示，而不是铺满到边缘。错误值按不区分大小写匹配（`ERROR:<code>` / `Error:…`）。
- **从换刀发起探测。** “用户停止探测”和“未探测即退出”与“忽略”一样上报：M61Q 已成功，没有取消任何内容。从这里打开的探测屏幕测量 Z 并显示提示，而不是 `Idle`。
- **静音防护。** `SoundMuteGuard`（RAII）在 `create()` 的每条退出路径（正常返回、提前返回、异常）上恢复保存的静音状态，因此蜂鸣器绝不会一直静音到重启。
- MPos / WPos 标题后的小号 `mm` / `in` 单位（所报告位置的单位）。

UX 流程：[change_tool_screen.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/change_tool_screen.md)。

---

## 设计文档（仓库）

- [change_tool_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/change_tool_screen.md)
