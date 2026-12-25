---
title: "状态屏幕"
---

# 状态屏幕

**文件：** `main/display/cnc/screens/status_screen.cpp`  
**命名空间：** `statusScreen`  
**模块组：** `cnc_shared` → `status_screen`

---

## 概述

状态屏幕是 CNC 手持控制器主要的运行视图。它在三个相互独立的区域中呈现机器的实时状态：

| 区域 | 内容 | 控制方式 |
|---|---|---|
| **位置** | 6 轴 MPos/WPos 显示 + 限位销指示器 | 硬件开关（或触摸标题栏） |
| **操作** | 5 个轮换子视图（倍率、快速移动、G 代码状态、主轴/冷却、任务） | 硬件电位器（或图标按钮行） |
| **按钮** | 具有两种行为模式的物理/虚拟按钮 | 按钮 1（在导航与控制之间循环切换） |

所有内容都只创建一次，采用**延迟加载**，并通过显示/隐藏切换，以在资源受限的 ESP32 硬件上尽量减少内存占用和 LVGL 对象抖动。

---

## 布局

```
┌─────────────────────────────────────┐  ← ESP3D_CIRCULAR_MENU_DIAMETER
│  [FW Status]          [Conn Status] │  ← deferred overlay components
│  ┌─────────────────────────────────┐│
│  │     MPos  /  WPos  (title)      ││  ← title strip (touch zone on touch-only)
│  ├─────────────────────────────────┤│
│  │  X  -123.456   |  -123.456      ││
│  │  Y   456.789   |   456.789      ││  ← Positions area (ESP3D_STATUS_PANEL_HEIGHT)
│  │  Z   -12.345   |   -12.345      ││
│  │  ■ ■ ■  (pin indicators)        ││
│  ├─────────────────────────────────┤│
│  │ [pot/icon bar] ──────────────── ││  ← progress bar / view selector band
│  │  ┌──────────────────────────┐   ││
│  │  │  Action view (one of 5)  │   ││  ← Actions area (lazy views)
│  │  └──────────────────────────┘   ││
│  └─────────────────────────────────┘│
│   [BTN0]        [BTN1]       [BTN2] │  ← Virtual buttons row
└─────────────────────────────────────┘
```

---

## 枚举

### `PositionsAreaMode`

控制位置区域显示的内容。由硬件 4 位开关（位置 0–3）驱动，或在仅触摸版中通过点击标题条切换（循环 0–2；锁定不参与触摸循环）。

| 值 | 枚举 | 开关位置 | 显示 |
|---|---|---|---|
| `none` | 0 | — | 初始哨兵值；尚未显示任何内容 |
| `mpos_only` | 1 | 0 | 仅 MPos，大字体 |
| `wpos_only` | 2 | 1 | 仅 WPos，大字体 |
| `mpos_and_wpos` | 3 | 2 | 两列，中等字体 |
| `locked` | 4 | 3 | 渲染为 `mpos_and_wpos` + 启用界面锁定 |

### `ButtonsAreaMode`

通过按钮 1 的按下/释放循环切换。

| 值 | 按钮 0 | 按钮 1 | 按钮 2 |
|---|---|---|---|
| `navigation` | SET（切换面板编辑） | SWITCH（循环切换模式） | BACK（→ 主屏幕） |
| `control` | STOP（`$X`） | SWITCH（循环切换模式） | PAUSE（`!`）或 RESUME（`~`），取决于 `firmware_status` |

### `ActionAreaView`

由电位器控制（0–100 % 映射为循环的 50 单位周期，每个视图 10 个单位）。仅触摸版则改用一行/一列共 5 个图标按钮。

| 值 | 索引 | 电位器范围 | 内容 |
|---|---|---|---|
| `overrides` | 0 | 0–9 % | 进给 + 主轴倍率按钮 + 复位 |
| `rapid_gcodes` | 1 | 10–19 % | 快速移动倍率（25 / 50 / 100 %） |
| `gc_status` | 2 | 20–29 % | G5X / G2X 按钮（`G54` 覆盖 `G21`，打开 GC 状态屏幕）、进给速率、主轴转速 |
| `spindle_coolant` | 3 | 30–39 % | M3/M4/M5（主轴）+ M7/M8/M9（冷却液） |
| `job_status` | 4 | 40–49 % | 作业状态标签 + 作业进度条 + 规划器缓冲区条 |
| `none` | 255 | — | 无活动视图（初始化前的哨兵值） |

---

## 状态变量

### 核心模式状态

| 变量 | 类型 | 说明 |
|---|---|---|
| `current_positions_mode` | `PositionsAreaMode` | 当前活动的位置显示模式 |
| `current_buttons_mode` | `ButtonsAreaMode` | 当前活动的按钮行为模式 |
| `current_action_view` | `ActionAreaView` | 当前活动的操作子视图 |
| `axis_count` | `uint32_t` | 活动轴数（1–6，来自 `ESP3DValuesIndex::axis_count`） |
| `potentiometer_value` | `int32_t` | 最近已知的电位器值（0–100） |
| `action_area_enabled` | `bool` | 操作项是否已启用（false = 已锁定或已断开） |
| `lock_state_on_entry` | `bool` | 进入屏幕时捕获的用户锁定状态；离开开关位置 3 时恢复 |

### 预设 / 恢复状态

| 变量 | 类型 | 说明 |
|---|---|---|
| `preset_action_view_` | `int8_t` | 在 `create()` 时显示的预配置视图（−1 = 由电位器决定） |
| `preset_buttons_mode_` | `int8_t` | `create()` 时的预配置按钮模式（−1 = navigation） |
| `potentiometer_shift_` | `int32_t` | 当预配置视图活动时，应用于电位器读数的计算单位偏移量 |
| `resume_action_view_` | `int8_t` | 从输入/消息框屏幕返回时要恢复的视图；**不会**被 `prepareForDestruction()` 重置，因此可在销毁/重建周期中保留 |

### 显示优化状态

| 变量 | 说明 |
|---|---|
| `last_wpos_display_update_ms` / `last_mpos_display_update_ms` | WPos 与 MPos 组各自独立的节流时间戳（最小 250 ms） |
| `wpos_update_pending` / `mpos_update_pending` | 刷新标志：当某组被节流时置位；由刷新定时器清除 |
| `position_flush_timer` | 300 ms 单次定时器，用于处理待处理的位置更新 |
| `last_planner_display_update_ms` | 规划器缓冲区条的节流时间戳（最小 500 ms） |
| `last_known_pin_states[8]` | 最近看到的引脚状态字符串；未变化时跳过 LVGL 样式调用 |

---

## 关键数据结构

### `InputScreenContext`

保存数值输入屏幕（进给速率、主轴转速）所需的字符串和范围。使用结构体可避免在热路径中产生多个堆分配的 `std::string` 临时对象。

```cpp
struct InputScreenContext {
    std::string title_buffer;
    std::string value_buffer;
    std::string unit_buffer;
    int32_t min_value;
    int32_t max_value;
};
```

### `ViewItemMapping`

将 `ActionAreaView` 映射到属于它的面板项 ID，供 `enableView()` 和 `enableAllActionItems()` 使用，可在不使用针对特定视图的 `switch` 语句的情况下批量启用/禁用面板项。

```cpp
struct ViewItemMapping {
    ActionAreaView view;
    int32_t *item_ids;
    size_t item_count;
};
```

---

## 屏幕生命周期

```mermaid
flowchart TD
    A["setInitialState()（可选）"] --> B["create()"]
    B --> C["createScreenContainer()"]
    C --> D["createPositionTitles()"]
    D --> E["createContainersAndProgressBar()"]
    E --> F["createPanelComponent()"]
    F --> G["createPositionsContentsArea()"]
    G --> H["createActionAreaViews()"]
    H --> I["initializeEventHandlers()"]
    I --> J["performInitialSetup()"]
    J --> K["createDeferredComponents() ← 100 毫秒定时器"]
    K --> L[["屏幕处于活动状态"]]
    L --> M["用户交互 / 数值更新"]
    M --> N{"离开屏幕？"}
    N -- "按钮 2 / 消息框 / 输入框" --> O["prepareForDestruction()"]
    O --> P["cleanup_timer_cb() → transition_timer_cb()"]
    P --> Q["onScreenDestroy() - LV_EVENT_DELETE"]
    Q --> R["删除组件，重置静态变量"]
```

### `create()` — 入口

1. 重置所有转场保护状态。
2. 创建 `GenericScreen`（容器、虚拟按钮、屏幕对象）。
3. 创建标题标签（`MPos` / `WPos` / 双显）。
4. 创建位置区域和操作区域容器，以及电位器进度条/图标行。
5. 创建 `PanelComponent`（可聚焦项导航）。
6. 调用 `createPositionsContentsArea()` —— 将标签指针数组初始化为 `nullptr`；实际标签为延迟创建。
7. 调用 `createActionAreaViews()` —— 注册视图容器但不填充内容；视图为延迟创建。
8. `initializeEventHandlers()` —— 注册开关、电位器和编码器 LVGL 事件；订阅所有 `ESP3DValues`。
9. `performInitialSetup()` —— 读取初始轴数、电位器和开关位置，应用任何 `preset_action_view_` / `preset_buttons_mode_`，调用 `showPositionsMode()` 和首次 `showActionView()`。
10. `createDeferredComponents()` —— 安排一个 100 ms 定时器，用于创建 `FirmwareStatusComponent` 和 `ConnectionStatusComponent`。
11. 在 `LV_EVENT_DELETE` 上注册 `onScreenDestroy`。
12. 应用显示旋转。

### `prepareForDestruction()`

在 LVGL 对象树被删除之前调用一次。通过 `cleanup_executed_` / `is_prepared_for_destruction_` 标志进行保护。

- 重置 `preset_action_view_`、`preset_buttons_mode_`、`potentiometer_shift_`、`last_active_override_item_id_`。
- 从活动屏幕移除 LVGL 事件回调。
- 在 `PanelComponent`、`FirmwareStatusComponent`、`ConnectionStatusComponent` 和 `GenericScreen` 上调用 `prepareForDestruction()`。
- 取消所有 `ESP3DValues` 订阅。
- 如果 `position_flush_timer` 和 `deferred_components_timer` 仍处于活动状态，则将其删除。

### `onScreenDestroy()` — `LV_EVENT_DELETE`

如果尚未调用 `prepareForDestruction()`，则执行紧急清理。然后：

- 删除 `panel_component`、`firmware_status_component`、`connection_status_component`。
- 从 `UIManager` 注销该屏幕。
- 删除 `status_screen_obj_instance`。
- 将所有静态指针和值变量重置为安全的默认值。

---

## 延迟加载 — 位置区域

标签**不会**在屏幕构造时创建。`createPositionsContentsArea()` 只是将指针数组清零。`showPositionsMode()` 在首次调用时创建所需模式对应的标签对象，之后的调用则复用它们。

```mermaid
flowchart LR
    SM["showPositionsMode(mode)"]
    SM --> HideOld["隐藏所有现有标签"]
    HideOld --> UpdateTitles["Update title strip\n(single ↔ dual)"]
    UpdateTitles --> SetMode["current_positions_mode = mode"]
    SetMode --> Loop["对每个活动轴"]
    Loop --> Check{"标签存在？"}
    Check -- 否 --> Create["lv_label_create()\napplyLabelStyle()"]
    Create --> Show["设置位置 + 显示"]
    Check -- 是 --> Show
    Show --> PinCheck{"引脚指示器存在？"}
    PinCheck -- 否 --> CreatePin["lv_obj_create()\napplyPinIndicatorStyle()"]
    CreatePin --> ShowPin["设置位置 + 显示"]
    PinCheck -- 是 --> ShowPin
    ShowPin --> NextAxis["下一轴"]
```

### 双模式与单模式标签集

| 模式 | 轴字母标签 | 数值标签 | 额外 |
|---|---|---|---|
| `mpos_only` / `wpos_only` | `axis_name_labels[i]`（大字体） | `position_axis_labels[i]`（大字体） | — |
| `mpos_and_wpos` / `locked` | `axis_name_mpos_labels[i]`（中字体） | `position_mpos_labels[i]` + `position_wpos_labels[i]`（各为中字体） | WPos 列位于 `ESP3D_CIRCULAR_MENU_DIAMETER/2 + ESP3D_CONTAINER_PAD` |

---

## 懒加载 — 动作视图

`showActionView()` 会在首次请求时创建视图的 LVGL 对象，之后的切换则只显示/隐藏容器。

```mermaid
flowchart TD
    SV["showActionView(view)"]
    SV --> Guard{"view == current_action_view？"}
    Guard -- 是 --> Return["return（无操作）"]
    Guard -- 否 --> DisableOld["enableView(old_view, false)\n隐藏旧容器"]
    DisableOld --> SetCurrent["current_action_view = view"]
    SetCurrent --> Lazy{"容器已填充？"}
    Lazy -- 否 --> CreateContainer["createViewContainer()\ncreateXxxView()"]
    CreateContainer --> EnableNew["enableView(new_view, true)\n显示容器\n面板：setFocusedItem()"]
    Lazy -- 是 --> EnableNew
    EnableNew --> ReApplyLock{"action_area_enabled == false？"}
    ReApplyLock -- 是 --> Disable["enableAllActionItems(false)"]
    ReApplyLock -- 否 --> Done["完成"]
    Disable --> Done
```

---

## 硬件输入处理

### 开关 → `switch_event_cb`

接收 `LV_EVENT_SWITCH_PRESSED`，并附带一个携带 `btn_id`（0–3）的 `control_event_t`。

| btn_id | PositionsAreaMode | 备注 |
|---|---|---|
| 0 | `mpos_only` | — |
| 1 | `wpos_only` | — |
| 2 | `mpos_and_wpos` | — |
| 3 | `locked` | 强制调用 `userSetLockState(true)`；退出时恢复 `lock_state_on_entry` |

锁定/解锁切换会触发 `updateActionAreaState()`，该函数启用或禁用所有面板项和虚拟按钮。

### 电位器 → `potentiometer_event_cb`

接收 `LV_EVENT_POTENTIOMETER_CHANGED`，并附带 `steps`（0–100）。通过 `mapPotentiometerToView()` 映射到某个视图（50 个单位为一个循环周期，每个视图 10 个单位）。视图变化时调用 `showActionView()`；进度条则始终更新。

**仅触摸电位器模拟：** 一排（竖屏）或一列（横屏）共 5 个图标按钮（`pot_view_selector`）取代进度条。每个按钮通过合成 `LV_EVENT_POTENTIOMETER_CHANGED` 事件并抑制中间提示音，直接选择其对应的视图。

### 编码器 → `encoder_event_handler`

将 `LV_EVENT_KEY` 转发给 `PanelComponent::handleEncoderEvent()`。每步之后调用 `updateMCodeButtonsState()`，使 M 代码按钮的颜色与焦点位置保持同步。

**仅触摸编码器模拟：** 当 `encoder_emulation_active_` 为 true 时，按钮 1 通过 `VirtualButtonsComponent::emitEncoderStep()` 发出 `+1` 步进，按钮 2 发出 `−1` 步进。编辑期间，电位器图标行通过 `ShowEncoderControls()` 隐藏。

### 按钮 0 — 设置 / 停止

| 模式 | 释放动作 |
|---|---|
| `navigation` | 在 `PANEL_NAVIGATION_MODE` 与 `PANEL_EDITING_MODE` 之间切换 `PanelComponent`；显示/隐藏编码器控件 |
| `control` | 发送 `$X`（解除报警） |

### 按钮 1 — 切换（始终）

按下/释放：将 `current_buttons_mode` 加 1 后对 2 取模，并调用 `updateButtonsArea()`。在触摸编码器模拟模式下：按下时发出 `+1` 编码器步进。

### 按钮 2 — 返回 / 暂停-恢复

| 模式 | 释放动作 |
|---|---|
| `navigation` | 通过 `ESP3D_TRANSITION_START` 宏导航到 `RETURN_SCREEN`（主界面） |
| `control` | 若 `firmware_status` 以 `"HOLD"` 开头：发送 `GRBL_RT_CYCLE_START`；否则以高优先级发送 `GRBL_RT_FEED_HOLD` |

---

## 面板事件 — `onPanelEvent`

`PanelComponent` 提供四种回调类型：

| 类型 | 含义 | 典型动作 |
|---|---|---|
| `ON_FOCUS` | 编码器将焦点移到该项 | 停用上一项，将面板返回 `NAVIGATION_MODE`，调用 `ShowEncoderControls(false)` |
| `ON_ACTIVE` | 项进入编辑模式 | 高亮按钮，调用 `ShowEncoderControls(true)`（倍率、WCS）或立即发送 G 代码（快速移动、M 代码、复位按钮） |
| `ON_CHANGE` | 编辑模式下的编码器步进 | 发送实时 G 代码字节（进给/主轴倍率步进、WCS 预览更新） |
| `ON_STANDBY` | 项退出编辑模式 | 停用按钮，调用 `ShowEncoderControls(false)`，若有变化则发送最终 WCS 命令 |

### WCS / 单位：GC 状态屏幕（a14）

WCS 选择器已移出状态屏幕。`gc_status` 视图中的 G5X / G2X 按钮（两行：上方为活动 WCS，下方为工作单位，例如 `G54` / `G21`，占据左列）会打开 **GC 状态屏幕**（`gcStateScreen`，`main/display/cnc/screens/gc_state_screen.cpp/.h`，屏幕类型 `gc_state`）。即使该视图在其他方面被禁用，该按钮仍然可达，因为该屏幕会自行校验编辑操作。UX 流程：[gc_state_screen.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/gc_state_screen.md)。

GC 状态屏幕：

- 显示解析器状态报告（`[GC:…]`、`parser_state` 值），只读。
- **G5X 按钮：** 编辑方式与旧状态屏幕的 WCS 项相同：激活 → 用编码器/方向键在 G54…G59 之间循环（`nextWcs()`，循环回绕；扩展的 `G59.x` 或未知值则从 G54 / G59 重新开始）→ 停用时发送，仅在已改变且仍被允许时发送。按钮显示将要发送的 WCS（G54 活动 → `G55`）。
- **单位按钮：** 同时切换工作单位**和**报告单位，无需确认：mm = `G21` + `$13=0`（FluidNC 上为 `$report_inches=false`），in = `G20` + `$13=1`（`$report_inches=true`）；参照的是报告单位，而非 G20/G21。之后会回读报告单位。该设置在 grbl / grblHAL 上持久保存（`$13` 存于 EEPROM），在 FluidNC 上仅存于 RAM。按钮显示另一个报告单位。
- 两个按钮仅在机器处于 Idle、已连接（除非 `NO_CONNECTION_LOCK`）、已解锁且没有作业正在运行或暂停时才启用（`canChangeModalState()`，与点动屏幕的 WCS 按钮共用）。
- `sendModalCommand(cmd)` 发送模态命令，然后在固件自身不推送 `[GC:]` 的情况下再次请求解析器状态（`$G`）（FluidNC 会推送）；失败时发出错误提示音并返回 false。`unitCode(parser_state)` 返回 `G20` 或 `G21`（以最后一次匹配为准，默认 `G21`）。

### 位置单位（`position_unit.h`，a14）

小的 `mm` / `in` 标签位于 MPos / WPos 标题之后（`updatePositionUnitLabels()`）：表示状态报告中位置的单位（`report_unit`，来自 `$13` / `report_inches`），**而非** G20/G21。`positionUnitText(rotary)`（旋转轴为度）和 `parserStateHasWord()` 由状态、点动、探测和换刀屏幕共用，它们也用其显示活动 WCS 徽标。

---

## 发送的 G 代码命令

| 动作 | 命令 | 优先级 |
|---|---|---|
| 进给倍率 +10 % | `GRBL_RT_FEED_INC_10` | 高 |
| 进给倍率 −10 % | `GRBL_RT_FEED_DEC_10` | 高 |
| 进给倍率复位 | `GRBL_RT_FEED_100_PERCENT` | 普通 |
| 主轴倍率 +10 % | `GRBL_RT_SPINDLE_INC_10` | 高 |
| 主轴倍率 −10 % | `GRBL_RT_SPINDLE_DEC_10` | 高 |
| 主轴倍率复位 | `GRBL_RT_SPINDLE_100_PERCENT` | 高 |
| 快速移动 25 % | `GRBL_RT_RAPID_25_PERCENT` | 普通 |
| 快速移动 50 % | `GRBL_RT_RAPID_50_PERCENT` | 普通 |
| 快速移动 100 % | `GRBL_RT_RAPID_100_PERCENT` | 高 |
| 主轴正转 | `M3` | 普通 |
| 主轴反转 | `M4` | 普通 |
| 主轴停止 | `M5` | 普通 |
| 雾喷冷却切换 | `GRBL_RT_COOLANT_MIST_TOGGLE` | 高 |
| 淋注冷却切换 | `GRBL_RT_COOLANT_FLOOD_TOGGLE` | 高 |
| 关闭全部冷却液（M9） | 雾喷切换 + 淋注切换 | 高 × 2 |
| 状态请求 | `GRBL_RT_STATUS_REPORT` | 普通 |
| 解除报警 | `$X` | 普通 |
| 进给保持（暂停） | `GRBL_RT_FEED_HOLD` | 高 |
| 循环启动（恢复） | `GRBL_RT_CYCLE_START` | 普通 |
| WCS 选择 | `G54`…`G59`（来自 GC 状态屏幕） | 普通 |
| 进给速度 | `F<value>`，按工作单位输入并显示；未改变的值不发送（a14） | 普通 |
| 主轴转速 | `S<value>` | 普通 |
| 解析器状态刷新 | F / S 之后发送 `$G`（FluidNC 上不需要，它在 S / F 变化时会推送 `[GC:]`） | 普通 |
| 停止 | 停止向主机流馈送数据，然后软复位 `0x18`（清空规划器） | 高 |

---

## 数值订阅

所有订阅都在 `initializeEventHandlers()` 中注册，并在 `prepareForDestruction()` 中移除。

```mermaid
flowchart LR
    subgraph ESP3DValues 订阅
        AX["轴数"]
        BB["缓冲区块数"]
        SS["服务器状态"]
        PS["引脚状态"]
        MX["position_mx/my/mz/ma/mb/mc"]
        WX["position_wx/wy/wz/wa/wb/wc"]
        FO["进给倍率"]
        RO["快速倍率"]
        SO["主轴倍率"]
        FR["进给速度"]
        SPD["主轴转速"]
        PAR["parser_state"]
        JS["job_status"]
        JP["job_progress"]
        FS["firmware_status"]
    end
    AX --> on_axis_count_update
    BB --> on_planner_buffer_update
    SS --> on_connection_status_update
    PS --> on_pins_state_update
    MX --> on_positions_update
    WX --> on_positions_update
    FO --> on_overrides_update
    RO --> on_overrides_update
    SO --> on_overrides_update
    FR --> on_overrides_update
    SPD --> on_overrides_update
    PAR --> on_parser_state_update
    JS --> on_job_status_update
    JP --> on_job_progress_update
    FS --> on_firmware_status_update
```

### 回调行为详情

| 回调 | 关键行为 |
|---|---|
| `on_axis_count_update` | 限制在 1–6 之间；调用 `updatePositionsAreaMode()`，后者会重新执行 `showPositionsMode()` |
| `on_positions_update` | **节流**：每组 250 ms（WPos/MPos 分别跟踪）。待处理的更新由 `position_flush_timer` 刷新。仅对已可见的标签调用 `lv_label_set_text()`；布局变更推迟到模式切换路径中处理。 |
| `on_pins_state_update` | **变更检测**：与 `last_known_pin_states` 比较；若字符串相同则跳过所有 LVGL 样式操作。由 CNC 状态轮询以最高 10 Hz 触发；变更检测可避免多余的 `lv_obj_set_style_*` 调用。 |
| `on_connection_status_update` | 将 `"C"` 映射为 `systemSetLockState(false)`；其他任何值 → `systemSetLockState(true)`。调用 `updateActionAreaState()`。 |
| `on_overrides_update` | 按 `ESP3DValuesIndex` 分发：更新 `feed_override_item_id` 文本（`F: X%`）、`spindle_override_item_id` 文本（`S: X%`）、`rapid_override_label`、`feed_value_label` 或 `spindle_value_label`。 |
| `on_parser_state_update` | 提取 WCS（`extractWCS`）、进给（`F` 值）、主轴（`S` 值）；更新相应标签；调用 `updateMCodeButtonsState()`。 |
| `on_job_status_update` | 更新 `job_status_label` 文本。 |
| `on_job_progress_update` | 更新 `job_progress_label` 文本，并以动画方式更新 `job_progress_bar` 的值。 |
| `on_planner_buffer_update` | **节流**：500 ms。设置 `planner_progress_bar` 的值；调用 `updatePlannerProgressBarStyle()` 将进度条着色为绿色/橙色/红色（≥73 % → 绿色，≥40 % → 橙色，<40 % → 红色）。 |
| `on_firmware_status_update` | 若 `current_buttons_mode == control`，则调用 `updateButtonsArea()`，在 PAUSE 与 RESUME 之间切换按钮 2 的图标。 |

---

## 操作区 — 启用 / 禁用逻辑

```mermaid
flowchart TD
    UAA["updateActionAreaState()"]
    UAA --> L1{"ui_manager.getLockState()?"}
    L1 -- 是 --> Disable
    L1 -- 否 --> L2{"server_status == 'C'?\n（如果为 NO_CONNECTION_LOCK 则跳过）"}
    L2 -- 否 --> Disable
    L2 -- 是 --> Enable
    Disable["should_enable = false"]
    Enable["should_enable = true"]
    Disable --> Changed{"action_area_enabled 是否发生变化？"}
    Enable --> Changed
    Changed -- 否 --> NoOp["无操作"]
    Changed -- 是 --> Apply["enableAllActionItems(should_enable)"]
    Apply --> PanelItems["对所有视图项调用 panel_component->disableItem()"]
    Apply --> VButtons["VirtualButtonsComponent：使用 enabled 标志更新按钮"]
    Apply --> LVState["对操作按钮调用 lv_obj_add/clear_state(LV_STATE_DISABLED)"]
```

批量禁用之后 G5X / G2X 按键会始终重新启用：它只打开 GC 状态屏幕，其编辑操作在该屏幕内受到保护。

**上下文相关的按键规则（a14）：**

- OK（SET）：在作业状态视图中禁用（该视图中没有可编辑项）；必须先退出编辑模式，以便用户始终能够退出。
- STOP：仅在机器运动或保持时，或有作业正在流式传输时启用（主机流式传输的作业可能在状态上报之间处于间隙，而固件仍报告 IDLE）；它还取决于作业状态。
- PAUSE / RESUME：在 RUN / JOG 下为进给保持，在 HOLD 下为循环启动。
- 启用仅适用于可见视图：隐藏的视图保持禁用，否则编码器会导航到不可见的项。当禁用操作导致面板失去焦点时，焦点会交还给可见视图中第一个启用的项。
- 视图 → 项 id 表按实例重置（过期的 id 可能与下一个实例的面板项冲突）。

**进给与主轴显示（a14）：** F 按工作单位（G20/G21）输入和显示，与手动进给速度相同；当固件以其他单位报告 `[GC:]` 中的 F 时，显示时会进行转换（FluidNC 始终以 mm/min 报告：G20 下的 `F10` 报告为 `F254`）。确认未改变的值（可能经过四舍五入）不会发送任何内容，因此编程进给速度永远不会被改动。`r` = 实际值（状态上报 `FS:`），`s` = 设定值（解析器状态）。

**视图与焦点恢复（a14）：** 进入输入框或消息框时会记住当前视图和聚焦的项（重建后项 id 会变化）；两者都在 `create()` 结束时恢复。

---

## M-Code 按键颜色

视图 3（`spindle_coolant`）显示 M3/M4/M5 和 M7/M8/M9 按键。它们的背景色反映由 `ESP3DValuesIndex::parser_state` 经 `esp3dGcodeHandler.parseMCodes()` 解析出的当前机器状态。

| 状态 | 背景 | 图标颜色 |
|---|---|---|
| 激活 | `ESP3D_ACCENT_ACTIVE_COLOR` | `text_on_active` token |
| 未激活 | `ESP3D_SCREEN_BACKGROUND_COLOR` | `text_primary` token |

解析器状态不明确时的默认规则：
- 未报告主轴 M-code → M5 显示为激活。
- 未报告冷却 M-code → M9 显示为激活。
- M7 和 M8 可以共存；M9 会排除两者。

`updateMCodeButtonsState()` 由 `on_parser_state_update`、`encoder_event_handler`、`showActionView()` 和 `enableAllActionItems()` 调用。

---

## 电位器映射详解

```
pot_value (0–100)
     ↓
If preset_action_view_ != -1:
    pot_value += potentiometer_shift_
    pot_value = ((pot_value % 50) + 50) % 50   ← wrap into 0–49
     ↓
cycle_pos = pot_value % 50
 0– 9  → overrides
10–19  → rapid_gcodes
20–29  → gc_status
30–39  → spindle_coolant
40–49  → job_status
```

`potentiometer_shift_` 在 `performInitialSetup()` 中计算如下：

```
potentiometer_shift_ = (preset_action_view_ - natural_view) * 10
```

以便电位器的物理静止位置映射到预设视图，而无需用户转动旋钮。

---

## 屏幕切换安全性

屏幕切换遵循项目范围内的 `ESP3D_TRANSITION_START` / `ESP3D_CLEANUP_TIMER_BODY` / `ESP3D_TRANSITION_TIMER_BODY` 宏链（参见 [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md)）：

1. `cleanup_timer_cb` 在 `ESP3D_TRANSITION_SCREEN_DELAY_MS` 之后触发：调用 `prepareForDestruction()`，调度 `transition_timer`。
2. `transition_timer_cb` 在第二个延时之后触发：在目标屏幕上调用 `createScreen()`。
3. `onScreenDestroy` 在 LVGL 销毁旧屏幕对象树时触发。

`is_prepared_for_destruction_` 和 `cleanup_executed_` 这两个守卫可防止用户在第一个定时器触发之前就触发第二次切换时发生重复清理。

当屏幕切换到输入屏幕或消息框屏幕时，会在调用 `prepareForDestruction()` 之前将 `resume_action_view_` 设为 `current_action_view`。重新创建时，`performInitialSetup()` 读取 `resume_action_view_` 并将其转换为 `preset_action_view_`，从而自动恢复相同的视图。

---

## 延迟组件创建

`createDeferredComponents()` 在 `ESP3D_DEFERED_SCREEN_CREATION_DELAY_MS`（100 ms）调度一个一次性的 `lv_timer`，用于创建：

- `FirmwareStatusComponent` — 左上角浮层；显示固件状态字符串。参见 [firmware_status.md](firmware_status.md)。
- `ConnectionStatusComponent` — 右上角浮层；显示传输层/服务器状态。参见 [grbl_module_connection_status.md](grbl_module_connection_status.md)。

定时器句柄保存在 `deferred_components_timer` 中，因此如果屏幕在定时器触发之前被销毁（例如快速导航），`prepareForDestruction()` 可以将其取消。

---

## 公共 API

### `setInitialState(ActionView view, ButtonsMode buttons_mode)`

预先配置 `create()` 将要应用的视图和按钮模式。必须在 `create()` 之前调用。向任一参数传入 −1 即使用默认值（由电位器驱动的视图、导航模式）。

| 参数 | 类型 | 默认值 | 说明 |
|---|---|---|---|
| `view` | `ActionView`（映射到 `ActionAreaView`） | −1 | 进入屏幕时显示的视图 |
| `buttons_mode` | `ButtonsMode`（映射到 `ButtonsAreaMode`） | −1 | 进入时的按钮模式 |

由 `main_screen.cpp` 在从特定上下文启动状态屏幕时调用（例如运行中的作业 → `control` 模式下的 `job_status` 视图）。

### `create()`

创建并激活状态屏幕。在关键分配失败（屏幕容器、面板组件）时抛出 `std::runtime_error`。非关键失败（固件/连接状态组件）只记录日志，不会中止创建。

---

## 轴字母解析

`axisLetterAt(uint32_t i)` 解析轴索引 `i` 对应的显示字母：

1. 读取 `ESP3DValuesIndex::axis_names`（由 grblHAL 的 `$376` UVW 响应填充）。
2. 未设置时回退为 `"XYZABC"`（FluidNC、grblHAL ≤3 轴）。

`updatePinsStates()` 中的引脚状态匹配同样使用 `axisLetterAt()`，以便将 grblHAL 的 `|Pn:` 报告与重命名后的 UVW 轴正确匹配。

---

## 条件编译

| 功能标志 | 关闭时 | 开启时 |
|---|---|---|
| `ESP3D_HARDWARE_ENCODER_FEATURE` | 无物理编码器；编辑时通过按钮 1/2 进行编码器仿真 | 物理编码器事件经由 `encoder_event_handler` 分发 |
| `ESP3D_HARDWARE_POTENTIOMETER_FEATURE` | 无物理电位器；由 5 个图标按钮替代进度条进行视图选择 | 电位器 `steps` 驱动 `mapPotentiometerToView()` + 进度条 |
| `ESP3D_HARDWARE_SWITCH_FEATURE` | 无物理开关；标题条变为触摸按钮，循环切换 `mpos_only` → `wpos_only` → `mpos_and_wpos` | 4 位开关直接驱动 `PositionsAreaMode` |
| `ESP3D_NO_CONNECTION_LOCK_FEATURE` | `on_connection_status_update` 在未连接时锁定操作区 | 操作区状态与连接状态无关 |

---

## LVGL 性能约束

遵循项目范围内的 LVGL 约束（在 Core 1 上单线程运行）：

| 技术 | 应用位置 |
|---|---|
| **节流回调** | `on_positions_update`（250 ms，WPos/MPos 分别记录时间戳）；`on_planner_buffer_update`（500 ms） |
| **刷新定时器** | `position_flush_timer`（300 ms 一次性）排空被节流延迟的待处理位置更新 |
| **变更检测** | `on_pins_state_update` — 当引脚字符串相同时跳过所有 `lv_obj_set_style_*` 调用 |
| **延迟对象创建** | 位置标签和操作区视图容器仅在首次使用时创建 |
| **显示/隐藏而非创建/删除** | 所有位置标签组和全部 5 个视图容器在模式/视图切换时仅隐藏，不销毁 |
| **重量级组件延迟创建** | `FirmwareStatusComponent` 和 `ConnectionStatusComponent` 在屏幕创建 100 ms 后创建 |
| **声音抑制** | `ESP3D_SAVE_SOUND_STATE_AND_DISABLE` 包裹那些否则会触发多次重叠提示音的视图切换序列 |

---

## 依赖

| 组件 | 作用 | 参考 |
|---|---|---|
| `GenericScreen` | 基础屏幕容器 + 虚拟按钮 | [screen_base_infrastructure.md](screen_base_infrastructure.md) |
| `PanelComponent` | 可聚焦项导航 + 编码器分发 | [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) |
| `FirmwareStatusComponent` | 左上角状态浮层 | [firmware_status.md](firmware_status.md) |
| `ConnectionStatusComponent` | 右上角连接浮层 | [grbl_module_connection_status.md](grbl_module_connection_status.md) |
| `VirtualButtonsComponent` | 物理/虚拟按钮管理 + 开关/电位器仿真 | [Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) |
| `inputScreen` | 数字/文本输入模态框（进给速度、主轴转速） | [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) |
| `messageBoxScreen` | 信息/确认模态框（GC 信息） | [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) |
| `ESP3DValues` / `esp3dXValues` | 可观察系统 — 所有 CNC 状态 | [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) |
| `esp3dGcodeHandler` | G 代码发送 + 解析辅助函数（`parseMCodes`、`extractValue`、`extractWCS`） | [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) |
| `UIManager` / `ui_manager` | 主题令牌、锁定状态、屏幕注册 | [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) |
| `ESP3DTranslationService` | 标签翻译 | [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) |


## 设计文档（仓库）

- [status_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/status_screen.md)
- [status_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/status_screen.md)
