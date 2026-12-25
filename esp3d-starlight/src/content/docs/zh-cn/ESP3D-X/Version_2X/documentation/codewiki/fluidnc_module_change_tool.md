---
title: "FluidNC 模块 — 更换工具屏幕"
---

# FluidNC 模块 — 更换工具屏幕

**更换工具屏幕**是 FluidNC 专用的界面，用于从手持控制器管理 CNC 换刀。它提供两种操作模式——通过 FluidNC 的 `atc_manual` 宏（`M6T`）执行完整的电动换刀，以及即时原地刀具登记（`M61Q`）——此外还提供实时的机床和工作位置读数，以及可选的换刀后探测流程。

---

## 目录

1. [模块概述](#模块概述)
2. [架构定位](#架构定位)
3. [核心抽象](#核心抽象)
   - [换刀状态机](#换刀状态机)
   - [换刀模式](#换刀模式)
   - [面板项](#面板项)
4. [组件架构](#组件架构)
5. [数据流与数值订阅](#数据流与数值订阅)
6. [位置显示与节流](#位置显示与节流)
7. [用户交互模型](#用户交互模型)
   - [虚拟按钮](#虚拟按钮)
   - [面板编码器交互](#面板编码器交互)
   - [探测提示流程](#探针提示流程)
8. [屏幕生命周期](#屏幕生命周期)
9. [内存安全](#内存安全)
10. [关键常量与超时](#关键常量与超时)
11. [依赖](#依赖)

---

## 模块概述

| 属性 | 值 |
|---|---|
| **文件** | `main/display/cnc/fluidnc/screens/change_tool_screen.cpp` |
| **命名空间** | `changeToolScreen` |
| **公共 API** | `changeToolScreen::create()` |
| **返回屏幕** | `ESP3DScreenType::main` |
| **固件目标** | 仅 FluidNC |

该屏幕是一个 **FluidNC 专用**实现。grbl 和 grblHAL 固件的对应屏幕位于它们各自的同级模块中。三者共用 [cnc_shared.md](cnc_shared.md) 中描述的 CNC 共享基础设施。

---

## 架构定位

```
UI Framework (UIManager, GenericScreen, PanelComponent, VirtualButtonsComponent)
       |
       +--> changeToolScreen::create()          [this module]
                  |
                  +--> FirmwareStatusComponent  [cnc_shared.md]
                  +--> ConnectionStatusComponent [fluidnc_module_connection_status.md]
                  +--> probeScreen              [fluidnc_module_probe.md]
                  +--> inputScreen::create()    [common_screens.md]
                  |
                  +--> ESP3DValues (subscribe)  [Core_Platform_&_Infrastructure.md]
                  +--> esp3dGcodeHandler        [CNC_Firmware_Integration.md]
```

该屏幕通过 `createScreen(ESP3DScreenType::change_tool)` 从 `main_screen.cpp` 进入（参见 [cnc_shared.md](cnc_shared.md) — navigation_screens）。

---

## 核心抽象

### 换刀状态机

该屏幕拥有一个本地的 `ToolChangeState` 枚举，用于驱动所有界面更新、按钮状态和 GCode 分发。状态机完全通过固件状态回调和用户操作推进——绝不通过轮询。

```
                     ┌─────────────────────────────────────────────────────┐
                     │                    create()                          │
                     ▼                                                      │
               ┌───────────┐                                               │
         ┌────▶│   IDLE    │◀── recovery (fw → IDLE after HOLD/error)     │
         │     └─────┬─────┘                                               │
         │           │ Button1 (START, CHANGE mode)                        │
         │           │ M6T<target> sent                                    │
         │           ▼                                                      │
         │  ┌──────────────────┐   Button1 (CANCEL)   ┌───────────────┐   │
         │  │ MOVING_TO_CHANGE │─────────────────────▶│   CANCELLED   │   │
         │  └────────┬─────────┘                       └───────────────┘   │
         │           │ fw → HOLD                                            │
         │           │ (atc_manual pauses)                                  │
         │           ▼                                                      │
         │  ┌──────────────────┐   Button1 (CANCEL)   ┌───────────────┐   │
         │  │  WAITING_USER    │─────────────────────▶│   CANCELLED   │   │
         │  └────────┬─────────┘                       └───────────────┘   │
         │           │ Button1 (RESUME)                                     │
         │           │ GRBL_RT_CYCLE_START sent                             │
         │           │ fw → RUN                                             │
         │           ▼                                                      │
         │  ┌──────────────────┐   Button1 (CANCEL)   ┌───────────────┐   │
         │  │    PROBING       │─────────────────────▶│   CANCELLED   │   │
         │  └────────┬─────────┘                       └───────────────┘   │
         │           │ fw → IDLE                                            │
         │           ▼                                                      │
         │     ┌──────────┐   Button1 (SET mode)   ┌───────────┐          │
         │     │ SUCCESS  │◀───────────────────────│   IDLE    │          │
         │     └──────────┘   M61Q sent            └───────────┘          │
         │                                                                  │
         │  ALARM / timeout (60s) → FAILED from any active state           │
         └──────────────────────────────────────────────────────────────────┘
```

**恢复路径**：当 `last_firmware_state` 中包含 `HOLD` 或 `error`，且固件转为 `IDLE` 时，任何 `FAILED` 或 `CANCELLED` 状态都会自动清除并回到 `IDLE`（在 CHANGE 模式下，如果目标刀具等于当前刀具，则回到 `FAILED`）。

**超时处理**：如果 60 秒超时在固件仍然忙碌时触发，则设置 `pending_timeout_revert`，并在下一次固件状态回调时才应用 FAILED 状态，而不是立即应用，以避免回退命令与任何进行中的固件状态变化之间产生竞态。

---

### 换刀模式

| 模式 | 发送的 GCode | FluidNC 行为 | 运动 |
|---|---|---|---|
| **SET**（`M61Q`） | `M61Q<num>` | 仅在解析器状态中登记刀具号 | 无 |
| **CHANGE**（`M6T`） | `M6T<num>` | 触发 `atc_manual` 宏：移动到换刀位置，在 HOLD 中暂停，用户确认后恢复，使用 ETS 探测 | 是 |

模式按钮的标签反映当前活动模式：
- **SET 模式**：标签显示 `M61Q`
- **CHANGE 模式**：标签显示 `TX >`，其中 `X` 为当前刀具号

点击模式按钮（或在模式获得焦点时按下 Button 0）可在两种模式之间立即切换。该切换始终是即时操作——它绝不会进入编码器编辑模式。

---

### 面板项

交互面板恰好包含由 `PanelComponent` 管理的两个项：

| 常量 | `panel_id` 变量 | 部件 | 操作 |
|---|---|---|---|
| `ITEM_ID_MODE = 0` | `panel_id_mode` | `mode_btn` | 切换 SET / CHANGE 模式 |
| `ITEM_ID_TARGET = 1` | `panel_id_target` | `target_btn` | 选择目标刀具（0–255） |

只要状态不可编辑（`MOVING_TO_CHANGE`、`WAITING_USER`、`PROBING`），或 `awaiting_probe_decision` 为 true 时，这两个项都会被禁用。

---

## 组件架构

```
GenericScreen (screen_instance)
│
├── Container (lv_obj_t)
│   │
│   ├── createToolSelectorHeader()
│   │     mode_btn  ──┐
│   │     target_btn ─┴── PanelComponent (2 items)
│   │
│   ├── createPositionDisplay()
│   │     MPos title │ WPos title
│   │     X: [mpos]  │ [wpos]
│   │     Y: [mpos]  │ [wpos]
│   │     Z: [mpos]  │ [wpos]
│   │
│   └── createStatusBar()
│         status_label
│         status_spinner (hidden unless MOVING/PROBING)
│         └── createProbePromptButtons() (hidden until M61Q succeeds)
│               probe_btn │ ignore_btn
│
├── Overlays (on container)
│   ├── FirmwareStatusComponent
│   └── ConnectionStatusComponent
│
└── Bottom button bar (GenericScreen)
      Button 0: ok_b
      Button 1: change_b / stop_b  (dynamic)
      Button 2: back_b
```

### 静态变量分组

所有界面状态都保存在静态的文件作用域变量中（单实例屏幕）：

| 分组 | 关键变量 |
|---|---|
| 屏幕/组件实例 | `screen_instance`、`panel_component`、`firmware_status_component`、`connection_status_component` |
| 状态跟踪 | `current_state`、`current_mode`、`current_tool`、`target_tool`、`previous_tool`、`saved_target_tool` |
| 固件跟踪 | `last_firmware_state`、`pending_timeout_revert` |
| 探针流程 | `awaiting_probe_decision`、`returning_from_probe` |
| 位置节流 | `last_wpos_display_update_ms`、`last_mpos_display_update_ms`、`wpos_update_pending`、`mpos_update_pending` |
| 定时器 | `timeout_timer`、`position_flush_timer`、`transition_timer`、`cleanup_timer` |

---

## 数据流与数值订阅

屏幕在 `create()` 期间订阅 [ESP3DValues](Core_Platform_and_Infrastructure.md) 可观察存储中的 8 个索引，并在 `prepareForDestruction()` 中取消订阅。

| 索引 | 回调 | 效果 |
|---|---|---|
| `parser_state` | `on_parser_state_update` | 提取 `T` 值 → 更新 `current_tool`（仅在可编辑状态下） |
| `firmware_status` | `on_firmware_status_update` | 驱动整个状态机 |
| `position_wx/wy/wz` | `on_positions_update`（WPos） | 以 250 ms 节流更新 WPos 标签 |
| `position_mx/my/mz` | `on_positions_update`（MPos） | 以 250 ms 节流更新 MPos 标签 |
| `server_status` | `on_connection_status_update` | 仅记录日志（无界面操作） |

### `on_firmware_status_update` — 状态转换逻辑

```
Received firmware status string
│
├── pending_timeout_revert == true?
│     YES → setToolChangeState(FAILED, timeout msg), clear flag, return
│
├── current_state == MOVING_TO_CHANGE?
│     "HOLD" in value → → WAITING_USER ("Install tool TN")
│
├── current_state == WAITING_USER?
│     "RUN" in value  → → PROBING
│
├── current_state == PROBING?
│     "IDLE" in value → → SUCCESS
│                         current_tool = target_tool
│                         auto-advance: target_tool = current_tool + 1
│
├── "ALARM" in value AND state is non-editable?
│     revertToolToFirmware(), → FAILED, cancel timeout_timer
│
└── (was HOLD/error) AND (now IDLE) AND (state is FAILED/CANCELLED)?
      → IDLE  (or FAILED if same-tool conflict in CHANGE mode)
```

### `on_parser_state_update` —— 工具提取

辅助函数 `extract_tool_from_parser_state()` 调用 `esp3dGcodeHandler.extractValue(str, 'T')`，从 FluidNC GCode 解析器状态字符串（例如 `"G0 G54 G17 T2 F0 S0"`）中解析 `T` 字段。只有当屏幕处于可编辑状态时，解析结果才会更新 `current_tool`。

---

## 位置显示与节流

位置显示会同时显示 X、Y、Z 的机器位置（MPos）和工作位置（WPos）。由于固件会在单个状态报告周期内快速依次输出全部六个轴的数据，因此采用两级节流来避免 LVGL 标签更新过于频繁。

**第 1 级——每回调门控（250 毫秒）**

```
on_positions_update(idx, value)
│
├── idx is wx/wy/wz?  → WPos group, check last_wpos_display_update_ms
│   └── interval < 250ms → wpos_update_pending = true, return (skip)
│   └── interval >= 250ms → read all 3 WPos from store, update labels, reset timestamp
│
└── idx is mx/my/mz?  → MPos group, check last_mpos_display_update_ms
    └── interval < 250ms → mpos_update_pending = true, return (skip)
    └── interval >= 250ms → read all 3 MPos from store, update labels, reset timestamp
```

**第 2 级——刷新定时器（300 毫秒）**

```
position_flush_timer_cb()  [runs every 300ms]
│
└── wpos_update_pending OR mpos_update_pending?
      YES → clear both flags, call updatePositionDisplay() (reads all 6 values from store)
      NO  → no-op
```

**为什么每组都要有独立的时间戳和标志**：`handle()` 会在同一个 LVGL tick 内分发来自同一次状态报告的所有位置回调。如果共用时间戳，WPos 的透传就可能重置 MPos 的门控，导致其中一组被饿死。每组使用独立的状态，可以确保各组各自独立推进。

**为什么从存储中读取而不是使用回调值**：当一组中的第一个回调通过了节流闸门时，该组其余两个轴就会被阻塞。在通过的那个回调内部重新从 `esp3dXValues.get_value()` 读取，可确保三个标签都基于最新存储的值原子性地更新。

---

## 用户交互模型

### 虚拟按钮

按钮配置是动态的——每次调用 `setToolChangeState()` 和 `updateVirtualButtons()` 时都会变化：

| 状态 | 按钮 0 | 按钮 1 | 按钮 2 |
|---|---|---|---|
| IDLE / SUCCESS / FAILED / CANCELLED | `ok_b` 已启用 | `change_b` 已启用（若为有效操作） | `back_b` 已启用 |
| MOVING\_TO\_CHANGE / PROBING | 已禁用 | `stop_b` 已启用（CANCEL） | 已禁用 |
| WAITING\_USER | 已禁用 | `change_b` 已启用（RESUME） | 已禁用 |
| 等待探测决定 | 全部禁用 | 全部禁用 | 全部禁用 |

CHANGE 模式的“有效操作”要求 `current_tool != target_tool`。SET 模式始终有效。

**按钮 0（OK）**——针对 TARGET 项在 `PANEL_NAVIGATION_MODE` 与 `PANEL_EDITING_MODE` 之间切换编码器；当焦点位于 MODE 项时立即切换模式。

**按钮 1**——依上下文而定：

```
Button 1 released
│
├── awaiting_probe_decision → ignored
│
├── editable state (IDLE/SUCCESS/FAILED/CANCELLED)
│   ├── CHANGE mode
│   │   ├── current_tool == target_tool → FAILED (same tool error)
│   │   └── else → startToolChange() [M6T<target>]
│   └── SET mode → executeSetCurrentTool() [M61Q<target>]
│
├── WAITING_USER → send GRBL_RT_CYCLE_START → PROBING
│
└── MOVING_TO_CHANGE or PROBING → stopToolChange()
      revertToolToFirmware() [M61Q<previous_tool>]
      → CANCELLED
```

**按钮 2（BACK）**——在 `MOVING_TO_CHANGE`、`WAITING_USER`、`PROBING` 和 `awaiting_probe_decision` 期间被屏蔽。其他情况下会触发标准的 `ESP3D_TRANSITION_START` 清理序列，返回 `RETURN_SCREEN`（主界面）。

### 面板编码器交互

| 事件 | 项目 | 效果 |
|---|---|---|
| MODE 上的 `ON_ACTIVE` | 模式按钮 | 立即在 CHANGE ↔ SET 之间切换；保持在导航模式 |
| TARGET 上的 `ON_ACTIVE` | 目标按钮 | 打开 `inputScreen` 进行数字输入（0–255，最多 3 位） |
| TARGET 上的 `ON_CHANGE`（编码器旋转） | 目标按钮 | 递增/递减 `target_tool`（0↔255 循环）——仅在编辑模式下 |
| `ON_FOCUS` | 任意一个 | 仅记录日志 |

### 探针提示流程

在 `M61Q`（SET 模式）成功执行后，屏幕会叠加显示两个按钮并禁用其他所有内容，以提供可选的刀具长度探针操作：

```
executeSetCurrentTool()
│
├── M61Q<target> sent
├── current_tool = target_tool  (immediate, no wait)
└── showProbePrompt(true)
      awaiting_probe_decision = true
      Probe btn + Ignore btn shown
      status_label = "probe prompt" translation
      all panel items disabled
      all virtual buttons disabled

User taps "Probe tool"                User taps "Ignore"
│                                     │
├── showProbePrompt(false)            ├── showProbePrompt(false)
├── returning_from_probe = true       └── → SUCCESS ("Current tool set to TX")
├── prepareForDestruction()
├── navigate to probeScreen
│     probeScreen::setReturnScreen(change_tool)
│     probeScreen::clearResult()
│
└── (back in create() next cycle)
      handleProbeScreenReturn()
        getResult() == SUCCESS  → → SUCCESS ("Probe success")
        getResult() == FAILED   → → FAILED ("Probe failed")
        getResult() == CANCELLED/NONE → → SUCCESS ("Probe cancelled — tool set")
```

## 屏幕生命周期

### 创建（`create()`）

1. `ESP3D_SAVE_SOUND_STATE_AND_DISABLE` — 在构造期间静音音频
2. 销毁任何已存在的 `screen_instance`（防止重复创建）
3. 通过 `ESP3D_TRANSITION_RESET` 重置过渡标志
4. 从 store 读取 `parser_state` → 初始化 `current_tool`
5. 如适用，从 `saved_target_tool` 恢复 `target_tool`（在 FAILED/CANCELLED 循环之间保留用户的选择）
6. `new (std::nothrow) GenericScreen`，带 3 个虚拟按钮配置
7. `createToolSelectorHeader()` → 含 2 个条目的 `PanelComponent`
8. `createPositionDisplay()` → 6 个位置标签
9. `createStatusBar()` → 状态标签 + 加载指示器 + 探测提示按钮（隐藏）
10. `new (std::nothrow) FirmwareStatusComponent` + `ConnectionStatusComponent`
11. 启动 `position_flush_timer`（300 ms）
12. 订阅 8 个 `ESP3DValues` 索引
13. 用当前 store 值初始化位置标签
14. 根据当前固件状态 `setToolChangeState(IDLE 或 FAILED)`
15. `handleProbeScreenReturn()` — 如果从探测屏幕返回则处理结果
16. `ESP3D_RESTORE_SOUND_STATE`

### 销毁（`prepareForDestruction()` + `onScreenDestroy()`）

`prepareForDestruction()` 由 `cleanup_executed` 和 `is_prepared_for_destruction` 保护，以防止重复执行。它会：

1. 保存 `target_tool` → `saved_target_tool`（用于 FAILED/CANCELLED；在 SUCCESS 时清除）
2. 取消订阅全部 8 个 `ESP3DValues` 索引
3. 对全部三个组件调用 `prepareForDestruction()`
4. 删除 `timeout_timer` 和 `position_flush_timer`
5. 移除 LVGL 编码器事件回调
6. 调用 `GenericScreen::prepareForDestruction()`
7. 将所有 UI 元素指针置空（防止悬空的 LVGL 对象引用）

`onScreenDestroy()`（LVGL `LV_EVENT_DELETE` 处理器）随后删除 C++ 对象（`panel_component`、`firmware_status_component`、`connection_status_component`、`screen_instance`）并调用 `ui_manager.unregisterScreen()`。

### 目标刀具持久化

`saved_target_tool`（静态，初始化为 `-1`）在连续的 `create()` 调用之间起衔接作用。在 FAILED 或 CANCELLED 之后，该值会被保存，因此用户无需重新输入目标。在 SUCCESS 时它被清除为 `-1`，使下次打开时以 `current_tool + 1` 重新开始。

---

## 内存安全

本模块遵循项目的嵌入式内存安全规则（见 `docs/guides/esp32_memory_constraints.md`）：

| 模式 | 应用位置 |
|---|---|
| `new (std::nothrow)` | 全部四个堆分配对象（`GenericScreen`、`PanelComponent`、`FirmwareStatusComponent`、`ConnectionStatusComponent`） |
| 每次分配后进行空指针 + 有效性检查 | `if (!ptr \|\| !ptr->isValid())` 保护，记录错误，删除，置为 nullptr，返回或降级 |
| 每次访问 LVGL 前调用 `lv_obj_is_valid()` | 所有 UI 元素指针解引用 |
| 固定大小的 `snprintf` 缓冲区 | 所有字符串格式化 — 热路径中不使用 `std::string` |
| LVGL 上下文中不出现未捕获异常 | 降级覆盖层模式：失败的覆盖层被静默跳过，而不是抛出异常 |
| 双重释放保护 | `cleanup_executed` 标志防止 `prepareForDestruction()` 运行两次 |
| 编码器回调清理 | 在 LVGL 对象被删除之前，在 `prepareForDestruction()` 中调用 `lv_obj_remove_event_cb()` |

---

## 关键常量与超时

| 常量 | 值 | 用途 |
|---|---|---|
| `TOOL_CHANGE_TIMEOUT_MS` | 60 000 ms | 若固件未完成，则自动取消 M6T 操作并回退刀具 |
| `POSITION_DISPLAY_MIN_INTERVAL_MS` | 250 ms | 每个轴组标签更新之间的最小间隔（WPos 与 MPos 分别跟踪） |
| 刷新定时器周期 | 300 ms | `position_flush_timer` 周期（节流间隔 + 50 ms 余量） |
| `RETURN_SCREEN` | `ESP3DScreenType::main` | 按钮 2（BACK）的导航目标 |
| 刀具编号范围 | 0 – 255 | `current_tool` 和 `target_tool`（`uint8_t`）的有效范围，编码器旋转时回绕 |
| 输入编辑器最大长度 | 3 位 | 由 `inputScreen` 对数字刀具输入强制执行 |

---

## 依赖

| 模块 | 作用 |
|---|---|
| [fluidnc_module_connection_status.md](fluidnc_module_connection_status.md) | `ConnectionStatusComponent` 与 `ConnectionStatusConfig` — 显示传输/服务器链路状态的覆盖层 |
| [cnc_shared.md](cnc_shared.md) — `firmware_status` | `FirmwareStatusComponent` 与 `FirmwareStatusConfig` — 显示实时 FluidNC 状态字符串的覆盖层 |
| [fluidnc_module_probe.md](fluidnc_module_probe.md) | 可选的换刀后刀具长度探测；结果通过 `probeScreen::getResult()` 和 `probeScreen::clearResult()` 消费 |
| [common_screens.md](common_screens.md) — 模态对话框 | `inputScreen::create()` 用于数字刀具编号输入（0–255，最多 3 位） |
| [ui_components.md](ui_components.md) | `GenericScreen`、`PanelComponent`、`VirtualButtonsComponent`、`RotaryBaseComponent` |
| [Core_Platform_&_Infrastructure.md](Core_Platform_and_Infrastructure.md) — values | `ESP3DValues` 可观察存储 — `subscribe`、`unsubscribe`、`get_value` |
| [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md) — cnc\_fluidnc | `esp3dGcodeHandler.sendGcode()` 分发 `M6T`、`M61Q`、`GRBL_RT_CYCLE_START`；`extractValue()` 解析解析器状态 |
| [Core_Platform_&_Infrastructure.md](Core_Platform_and_Infrastructure.md) — translations | `esp3dTranslationService.translate()` 用于所有 UI 标签字符串 |
| [ui_core.md](ui_core.md) | `UIManager`（`ui_manager`）— 屏幕注册、样式辅助函数、方向角度 |


## a14 变更

- **换刀器检测（`$CD`）。** 屏幕在每个控制器会话中调用一次 `esp3dGcodeHandler.requestToolChangerScan()`（在创建时，或在屏幕打开后控制器连接时）。当应答尚未返回时（`fw_tool_changer` = `s`），M6T 模式下的 Start 保持禁用并给出说明；为 `0`（没有 `atc:` / `m6_macro:`）时 M6T 无法启动，无 ATC 消息会说明原因（返回 M61Q 时清除）；`?`（未知）则保持允许 M6T。参见 [cnc_fluidnc.md](cnc_fluidnc.md#tool-changer-scan--cd-a14)。
- **没有换刀器的 M6T。** 此时 FluidNC 只更新刀具编号：不运动、不 HOLD，保持 Idle 并推送 `[GC:…T<n>]`。“解析器 T == 目标且处于 Idle”在机器保持 Idle 达 `TOOL_CHANGE_NO_ATC_SETTLE_MS`（1 秒，约 5 次 200 ms 的自动上报）之后被视为完成；期间出现的任何其他状态（ATC 开始移动或保持）都会取消该判定。不会回退任何东西，并且会自动建议下一把刀具，就像换刀已完成一样。
- **移动过程中取消。** 在 `MOVING_TO_CHANGE` / `PROBING` 期间取消会发送进给保持和 `requestResetBeforeResume()`：下一次恢复会变成软复位，因此被取消的序列永远不会重启（与探测 STOP 相同）。
- **用户操作期间不超时。** 当屏幕等待用户更换刀具（`WAITING_USER`）时不运行超时；序列继续时启动一个新的 `TOOL_CHANGE_TIMEOUT_MS`（60 秒）。待处理的超时仅在 IDLE 时结束：任何其他变化（例如延迟 Resume 之后的 HOLD → RUN）都不是序列的结束；ALARM 则通过报警处理结束它。
- **错误显示。** 错误会在消息下方显示警告图标（错误用错误色，警告用橙色）；消息宽度固定并滚动，而不是从一端延伸到另一端。错误值匹配不区分大小写（`ERROR:<code>` / `Error:…`）。
- **从换刀发起探测。** “用户停止了探测”和“未探测就退出”会像 “Ignore” 一样上报：M61Q 已经成功，没有取消任何东西。从这里打开的探测屏幕测量 Z 并显示提示，而不是 `Idle`。
- **静音保护。** `SoundMuteGuard`（RAII）在 `create()` 的每条退出路径（正常返回、提前返回、异常）上恢复保存的静音状态，因此蜂鸣器永远不会一直静音到重启。
- MPos / WPos 标题后加上小的 `mm` / `in` 单位（所上报位置的单位）。

UX 流程：[change_tool_screen.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/change_tool_screen.md)。

---

## 设计文档（仓库）

- [change_tool_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/change_tool_screen.md)
