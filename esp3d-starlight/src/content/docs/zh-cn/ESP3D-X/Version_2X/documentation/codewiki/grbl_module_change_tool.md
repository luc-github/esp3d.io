---
title: "grbl_module_change_tool"
---

# grbl_module_change_tool

## 简介

`grbl_module_change_tool` 模块为 grbl CNC 固件目标实现了**换刀屏幕**（Tool Change screen）。它为在 grbl 控制的 CNC 机器上管理换刀提供了完整的用户工作流，支持两种不同的操作模式：物理 **CHANGE**（M6T）会暂停固件，让操作者手动更换切削刀具；而逻辑 **SET**（M61Q）则在不移动机器的情况下更新固件状态中的当前刀具编号。

该屏幕由 LVGL 驱动，运行在 Core 1 上，并遵循手持控制器 UI 其余部分所使用的相同的安全定时器过渡与生命周期模式。它订阅 `ESP3DValues` 可观察系统以获取固件状态、解析器状态和实时机器位置；所有更新在操作 LVGL 对象之前都会先校验是否确实发生了变化。

**源文件：** `main/display/cnc/grbl/screens/change_tool_screen.cpp`  
**屏幕类型枚举：** `ESP3DScreenType::change_tool`

---

## 架构

### 模块在系统中的位置

```mermaid
graph TD
    A[grbl_module_screen_router<br/>esp3d_screen_type.cpp] -->|"createScreen()"| B[grbl_module_change_tool<br/>change_tool_screen.cpp]
    B -->|导航到| C[grbl_module_probe<br/>probe_screen.cpp]
    C -->|setReturnScreen / 结果| B
    B -->|导航返回| D[main_screen]
    B -.->|可选覆盖层| E[grbl_module_connection_status<br/>ConnectionStatusComponent]
    B -.->|可选覆盖层| F[cnc_shared / firmware_status<br/>FirmwareStatusComponent]
    B -->|GCode 命令| G[CNC_固件集成<br/>esp3d_gcode_host_service]
    H[Core_Platform / ESP3DValues] -->|订阅| B
```

该屏幕与其他所有 grbl 目标屏幕一起注册在 grbl 屏幕路由器中（[grbl_module_screen_router](grbl_module_screen_router.md)）。当路由器收到 `ESP3DScreenType::change_tool` 时，会委托给 `changeToolScreen::create()`。

---

## 组件结构

```mermaid
graph LR
    subgraph grbl_module_change_tool
        CT[changeToolScreen 命名空间]
        ST[ToolChangeState 枚举]
        TM[ToolChangeMode 枚举]
        PC[PanelComponent<br/>刀具选择器标题]
        PD[位置显示<br/>WPos / MPos]
        SB[状态栏]
        FS[FirmwareStatusComponent 覆盖层]
        CS[ConnectionStatusComponent 覆盖层]
    end

    CT --> ST
    CT --> TM
    CT --> PC
    CT --> PD
    CT --> SB
    CT --> FS
    CT --> CS
```

| 组件 | 作用 |
|-----------|------|
| `ToolChangeState` | 内部状态机 —— 驱动界面标签、按钮标签以及允许的操作 |
| `ToolChangeMode` | 选择要发送的 GCode —— CHANGE（`M6 T<n>`）或 SET（`M61 Q<n>`） |
| `PanelComponent` | 可交互的头部区域，显示 **Mode** 和 **Target tool** 字段；用编码器进行导航/编辑 |
| 位置显示 | 两行实时显示各轴的工作坐标（WPos）和机械坐标（MPos） |
| 状态栏 | 单行文本区域，反映当前状态信息 |
| `FirmwareStatusComponent` | 可选覆盖层 —— 显示固件报警/忙状态；在各 CNC 屏幕间共用 |
| `ConnectionStatusComponent` | 可选覆盖层 —— 显示传输链路健康状况；点击可打开连接状态屏幕 |

---

## 状态机

换刀生命周期被建模为一个显式的状态机。当前状态决定了中心按钮提供哪些操作（开始 / 继续 / 取消），以及面板和返回按钮是否可用。

```mermaid
stateDiagram-v2
    [*] --> IDLE : create() - 固件 IDLE

    IDLE --> MOVING_TO_CHANGE : Button1 CHANGE 模式\n已发送 M6 T 目标
    IDLE --> SUCCESS : Button1 SET 模式\n已发送 M61 Q 目标

    MOVING_TO_CHANGE --> WAITING_USER : 固件状态 HOLD\n换刀暂停
    MOVING_TO_CHANGE --> FAILED : ALARM 或超时

    WAITING_USER --> PROBING : Button1 RESUME\n已发送 GRBL_RT_CYCLE_START
    WAITING_USER --> CANCELLED : Button1 CANCEL\n进给保持 + 复位

    PROBING --> SUCCESS : 固件状态 IDLE\ncurrent_tool = target_tool
    PROBING --> FAILED : ALARM 或超时

    CANCELLED --> IDLE : 固件恢复为 IDLE
    FAILED --> IDLE : 固件恢复为 IDLE\nHOLD 到 IDLE 或 error 到 IDLE
    SUCCESS --> IDLE : 用户编辑下一个目标\n或重新进入该界面
```

### 状态参考

| 状态 | 含义 | 中央按钮标签 |
|-------|---------|---------------------|
| `IDLE` | 已就绪，可以开始 | **开始** |
| `MOVING_TO_CHANGE` | 已发送 M6 命令；固件正在移动到换刀位置 | **取消** |
| `WAITING_USER` | 固件已暂停（HOLD）；操作员手动更换刀具 | **恢复** |
| `PROBING` | 恢复后固件正在探测刀具长度 | **取消** |
| `SUCCESS` | 换刀已确认；`current_tool` 已更新 | **开始**（下一次换刀） |
| `FAILED` | 错误、报警、超时，或检测到为同一把刀具 | **开始**（重试） |
| `CANCELLED` | 用户已取消；固件正在复位 | *（禁用）* |

---

## 换刀模式

```mermaid
flowchart LR
    subgraph CHANGE_mode["更改模式（M6）"]
        C1[选择目标 T n] --> C2[按下开始]
        C2 --> C3[发送 M6 T n]
        C3 --> C4[固件移动到\n换刀位置]
        C4 --> C5[固件 HOLD\n手动更换刀具]
        C5 --> C6[按下继续]
        C6 --> C7[固件探测\n刀具长度]
        C7 --> C8[成功，T n 已激活]
    end

    subgraph SET_mode["设置模式（M61）"]
        S1[选择目标 T n] --> S2[按下开始]
        S2 --> S3[发送 M61 Q n]
        S3 --> S4[固件更新\n当前刀具，不移动]
        S4 --> S5[可选：探针提示]
    end
```

当 **Mode** 面板项处于焦点时，按下 **OK（按钮 0）** 即可切换活动模式。

---

## 按钮布局

屏幕使用三个硬件/虚拟按钮，映射到 `GenericScreen`：

| 按钮 | 物理 ID | 常规标签 | 上下文相关行为 |
|--------|-------------|-------------|-----------------------------|
| **OK** | Button 0 | OK 图标 | 切换 Mode 字段，或在 Target 字段上切换编码器编辑 |
| **Change / Action** | Button 1 | Change 图标 | 根据 `current_state` 执行 开始 / 继续 / 取消 |
| **Back** | Button 2 | Back 图标 | 返回上一屏幕（在活动操作和探测决策期间被阻止） |

### 按钮 1 按状态的行为

| `current_state` | 按钮 1 动作 | 发送的 GCode / 命令 |
|-----------------|-----------------|----------------------|
| `IDLE` + CHANGE 模式 | **开始**换刀 | `M6 T<target>` |
| `IDLE` + SET 模式 | **设置**当前刀具 | `M61 Q<target>` |
| `WAITING_USER` | **继续**（循环启动） | `GRBL_RT_CYCLE_START`（实时，高优先级） |
| `MOVING_TO_CHANGE` 或 `PROBING` | **取消** | 进给保持 + 复位序列 |

---

## 数据流

### 数值订阅

```mermaid
graph LR
    V[ESP3DValues\n可观察对象] -->|parser_state| PSU[on_parser_state_update\n提取当前刀具 T 编号]
    V -->|firmware_status| FSU[on_firmware_status_update\n驱动状态转换 + 报警/恢复]
    V -->|position_wx/wy/wz\nposition_mx/my/mz| PU[on_positions_update\n通过 position_flush_timer 缓冲]
    V -->|server_status| CSU[on_connection_status_update\n记录日志并委托给覆盖层]

    PSU --> CT[changeToolScreen\n内部状态]
    FSU --> CT
    PU --> CT
    CSU --> CT
```

### 位置更新节流

位置值以高频率从固件传来。一个专用的 LVGL 定时器（`position_flush_timer`）会合并这些更新，并最多每 `POSITION_DISPLAY_MIN_INTERVAL_MS + 50 ms` 向显示屏写入一次。待处理标志（`wpos_update_pending`、`mpos_update_pending`）用于在各次 tick 之间跟踪脏状态。

```mermaid
sequenceDiagram
    participant FW as 固件
    participant EV as ESP3DValues
    participant CB as on_positions_update
    participant TM as position_flush_timer
    participant UI as 位置显示

    FW->>EV: 位置更新
    EV->>CB: 回调
    CB->>CB: 存储值，设置待处理标志
    TM->>UI: 每 interval 毫秒 - 若有待处理项则刷新
```

### `on_firmware_status_update` 状态转换逻辑

这是状态机的主要驱动。它处理四类事件：

1. **检测到 `MOVING_TO_CHANGE` → HOLD** → 转换到 `WAITING_USER`（操作员必须更换刀具）
2. **检测到 `WAITING_USER` → RUN** → 转换到 `PROBING`（固件此时正在探测）
3. **检测到 `PROBING` → IDLE** → 转换到 `SUCCESS`；`current_tool` 设为 `target_tool`
4. **检测到 ALARM（任何不可编辑状态）** → 在固件中恢复原刀具；转换到 `FAILED`
5. **HOLD→IDLE 或 error→IDLE 恢复** → 转换回 `IDLE` 或 `FAILED`（同刀具保护）

---

## 屏幕生命周期

```mermaid
sequenceDiagram
    participant Router as createScreen()
    participant NS as changeToolScreen::create()
    participant Sub as ESP3DValues 订阅
    participant GS as GenericScreen / LVGL

    Router->>NS: create()
    NS->>NS: 禁用声音，重置过渡状态
    NS->>GS: new GenericScreen（3 个按钮）
    NS->>NS: createToolSelectorHeader()
    NS->>NS: createPositionDisplay()
    NS->>NS: createStatusBar()
    NS->>NS: new FirmwareStatusComponent（std::nothrow）
    NS->>NS: new ConnectionStatusComponent（std::nothrow）
    NS->>Sub: 订阅 parser_state、firmware_status、6 个位置、server_status
    NS->>NS: setToolChangeState(IDLE or FAILED)
    NS->>NS: handleProbeScreenReturn()
    NS->>NS: 恢复声音

    Note over NS,GS: 屏幕现已在 Core 1 上运行

    GS-->>NS: onScreenDestroy（LV_EVENT_DELETE）
    NS->>NS: prepareForDestruction()
    NS->>Sub: 取消所有订阅
    NS->>NS: 删除面板、覆盖层
    NS->>NS: ui_manager.unregisterScreen()
    NS->>NS: 删除 screen_instance
```

### 销毁保护

该模块使用项目标准的 `ESP3D_TRANSITION_*` 宏来防止重复释放和过早销毁：

- `is_prepared_for_destruction` —— 在任何导航开始前设置；用于抑制订阅回调。
- `cleanup_timer` + `transition_timer` —— 两阶段 LVGL 定时器序列：`cleanup_timer_cb` 完成清理拆除，随后 `transition_timer_cb` 为下一个屏幕调用 `createScreen()`。
- 当 `current_state` 为 `MOVING_TO_CHANGE`、`WAITING_USER` 或 `PROBING` 时，以及当 `awaiting_probe_decision` 为 true 时，返回导航会被阻止。

---

## 探屏集成

当 `SET`（M61Q）操作成功且需要可选的探测步骤时，屏幕会显示一个屏内提示，提供两个选项：

- **Probe** —— 导航到 `grbl_module_probe`，并将换刀屏幕设为返回目标。
- **Ignore** —— 关闭该提示并停留在 SUCCESS 状态。

```mermaid
sequenceDiagram
    participant CTS as 换刀界面
    participant MSG as 探针提示覆盖层
    participant PRB as 探针界面

    CTS->>MSG: showProbePrompt(true)
    MSG-->>CTS: onIgnoreButtonClick
    CTS->>CTS: SUCCESS 状态 - "当前刀具已设为 TX"

    MSG-->>CTS: onProbeButtonClick
    CTS->>PRB: probeScreen::setReturnScreen(change_tool)
    CTS->>PRB: probeScreen::clearResult()
    CTS->>CTS: prepareForDestruction()
    CTS->>PRB: createScreen(ESP3DScreenType::probe)

    PRB-->>CTS: 返回 change_tool 界面
    CTS->>CTS: handleProbeScreenReturn()
    CTS->>CTS: 读取 probeScreen::getResult()
```

---

## 面板组件 — 刀具选择器

头部区域是一个交互式的 `PanelComponent`，包含两个项：

| 面板项 | ID | 内容 | 编码器交互 |
|-----------|-----|---------|---------------------|
| **模式** | `ITEM_ID_MODE` | `CHANGE` 或 `SET` 文本 | 不可通过编码器编辑；使用 OK 按钮切换 |
| **目标** | `ITEM_ID_TARGET` | `T<n>` 目标刀具编号 | 在编辑模式下，编码器递增/递减该数值 |

编码器通过 `panel_component->enableEncoderFor()` 在**导航模式**（焦点在各项之间移动）与**编辑模式**（编码器更改当前聚焦项的值）之间切换。目标刀具值保存在 `saved_target_tool` 中，在屏幕重新创建后依然保留（例如从探针屏幕返回时）。

---

## 超时处理

当 `MOVING_TO_CHANGE` 开始时，会启动一个看门狗 `timeout_timer`。如果固件在配置的超时时间内未进入 `HOLD`：

```mermaid
sequenceDiagram
    participant TM as timeout_timer
    participant CTS as changeToolScreen
    participant GCH as GCodeHost
    participant FW as 固件

    TM->>CTS: timeoutCallback()
    CTS->>GCH: 发送 feed-hold + 复位
    GCH->>FW: 实时命令
    alt 固件已处于 IDLE 状态
        CTS->>CTS: setToolChangeState(FAILED, "timeout")
    else 固件仍在忙
        CTS->>CTS: pending_timeout_revert = true
        FW-->>CTS: on_firmware_status_update("IDLE")
        CTS->>CTS: setToolChangeState(FAILED, "timeout")
    end
```

`pending_timeout_revert` 标志是一种延迟失败机制：如果超时触发时固件尚未处于 IDLE 状态，则改为在下一次进入 IDLE 状态时应用 FAILED 状态，从而避免定时器与固件状态回调之间的竞争。

---

## 解析器状态 —— 当前刀具提取

`on_parser_state_update` 解析 grbl 的 `$G`/`$I` 风格解析器状态字符串，以提取当前活动的刀具号（`T<n>`），使 `current_tool` 与固件报告的内容保持同步。仅当 `current_state` 处于可编辑状态（IDLE、SUCCESS、FAILED、CANCELLED）时才应用更新，以避免覆盖正在进行的操作。

---

## 依赖

| 依赖 | 模块引用 | 用途 |
|-----------|-----------------|----------|
| `GenericScreen` | [common_screens](common_screens.md) | 屏幕容器 + 3 按钮虚拟按钮栏 |
| `PanelComponent` | [ui_components](ui_components.md) | 支持编码器的交互式模式/目标选择器 |
| `FirmwareStatusComponent` | [cnc_shared](cnc_shared.md) | 可选的固件报警覆盖层 |
| `ConnectionStatusComponent` | [grbl_module_connection_status](grbl_module_connection_status.md) | 可选的传输状态覆盖层 |
| `probeScreen` | [grbl_module_probe](grbl_module_probe.md) | 可选的 SET 之后探测流程 |
| `ESP3DValues` / `esp3dXValues` | [values](values.md) | 面向固件状态、位置、连接的可观察系统 |
| `ESP3DGCodeHostService` | [gcode_host](gcode_host.md) | 发送 M6、M61、实时循环启动、进给保持命令 |
| `ESP3DTranslationService` | [translations](translations.md) | 所有用户可见的状态消息 |
| `UIManager` / `ui_manager` | [ui_core](ui_core.md) | 屏幕注册、方向角度 |
| `createScreen()` router | [grbl_module_screen_router](grbl_module_screen_router.md) | 与 change_tool 之间的屏幕切换 |

---

## 与并行实现的关系

grbl 换刀屏幕是共享同一 UX 设计的三个并行实现之一：

```mermaid
graph TD
    CTS[change_tool_screen 用户体验模式]
    CTS --> G[grbl_module_change_tool\nM6 T / M61 Q - grbl 方言]
    CTS --> GH[grblHAL 版本\ngrblHAL 方言]
    CTS --> FN[fluidnc_module_change_tool\nFluidNC 方言]
```

三者都实现了完全相同的状态机和用户体验流程。grbl 变体使用 grbl 专用的 GCode 命令（`M6 T<n>`、`M61 Q<n>`、`GRBL_RT_CYCLE_START`），并解析 grbl 的状态响应格式。FluidNC 的对应实现请参见 [fluidnc_module_change_tool](fluidnc_module_change_tool.md)。

---

## LVGL 约束

- 所有 UI 操作（对象创建、事件回调、定时器回调）都在 **Core 1** 的 LVGL 任务上下文中运行——绝不从通信任务或 GCode 主机任务中调用。
- `position_flush_timer` 会合并高频位置更新，避免 LVGL 任务因每次固件状态轮询都直接调用 `lv_label_set_text` 而过载。
- 屏幕销毁通过 `cleanup_timer` / `transition_timer` 延迟执行，以避免在事件回调内部删除 LVGL 对象。
- 覆盖层组件的所有堆内存分配都使用 `std::nothrow`；分配失败时会将覆盖层降级为不存在，而不是让固件崩溃。

---

## 内存说明

- `screen_instance`（`GenericScreen*`）、`panel_component`、`firmware_status_component` 和 `connection_status_component` 都通过 `new (std::nothrow)` 在堆上分配。
- `last_firmware_state` 是一个 `std::string`，仅用于非关键的更新路径；不在热点路径上。
- 静态状态变量（`current_tool`、`target_tool`、`saved_target_tool`、`returning_from_probe` 等）是模块作用域的静态变量。它们在同一次固件会话中跨屏幕重建而持续存在，因此用户导航到探测屏幕再返回时，不会丢失用户的刀具选择或操作上下文。


## a14 变更

- **移动过程中取消。** 在 `MOVING_TO_CHANGE` / `PROBING` 期间取消会发送进给保持并调用 `requestResetBeforeResume()`：下一次恢复将成为软复位，因此被取消的序列永远不会重新启动（与探测 STOP 相同）。
- **用户操作时不超时。** 当屏幕等待用户更换刀具（`WAITING_USER`）时不会运行超时；序列继续时才开始新的 `TOOL_CHANGE_TIMEOUT_MS`（60 秒）。待处理的超时仅在 IDLE 时结束：任何其他变化（例如延迟的 Resume 之后的 HOLD → RUN）都不是序列的结束；ALARM 则通过报警处理来结束它。
- **错误显示。** 错误会在消息下方显示一个警告图标（错误颜色）；消息具有固定宽度并会滚动，而不是从一端延伸到另一端。错误值以不区分大小写的方式匹配（`ERROR:<code>` / `Error:…`）。
- **从换刀流程发起探测。** “用户停止了探测”和“未探测就退出”会像 “Ignore” 一样上报：M61Q 已经成功，没有取消任何操作。从这里打开的探测屏幕会测量 Z 轴并显示提示信息，而不是 `Idle`。
- **静音保护。** `SoundMuteGuard`（RAII）会在 `create()` 的每条退出路径（正常返回、提前返回、异常）上恢复保存的静音状态，因此蜂鸣器绝不会一直静音到重启。
- 在 MPos / WPos 标题后加上小号的 `mm` / `in` 单位（所报告位置的单位）。

---

## 设计文档（代码仓库）

- [change_tool_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/change_tool_screen.md)
