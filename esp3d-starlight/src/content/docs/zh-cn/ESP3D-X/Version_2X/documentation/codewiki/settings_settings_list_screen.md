---
title: "设置列表屏幕"
---

# 设置列表屏幕

## 概述

**设置列表屏幕**（`settings_settings_list_screen`）是一个可滚动的基于列表的界面屏幕，用于呈现所有可由用户配置的手持控制器设置。它是设置层级的第二层，通过在父级[设置屏幕](settings_settings_screen.md)中选择**设置编辑器**部分进入。

该屏幕构建于 [`ListMenuScreen`](ui_components.md) 之上，以一个扁平的、可滚动的列表展示各种类型的设置项。每个项属于以下两种行为类型之一：

| 类型 | 行为 |
|---|---|
| **导航** | 点击/OK 打开一个次级屏幕（输入、扫描、确认） |
| **切换** | 点击/OK 就地翻转一个布尔型 NVS 值；对勾标记立即更新 |

所有项、它们的标签以及它们的启用/可见性都在**运行时**根据当前传输方式、构建标志和 NVS 值确定，使该列表能够完全自适应当前的固件变体和连接模式。

---

## 架构

### 在屏幕层级中的位置

```mermaid
graph TD
    MAIN["主屏幕<br/>(main_screen)"]
    SETTINGS["设置屏幕<br/>(settings_screen)<br/>CircularMenu"]
    LIST["设置列表屏幕<br/>(settings_list_screen)<br/>← 当前模块 →"]
    POLLING["轮询屏幕"]
    TIMEOUT["屏幕超时屏幕"]
    INPUT["输入屏幕<br/>(文本 / 数字 / PIN / 列表)"]
    MSG["消息框屏幕<br/>(确认 / 信息)"]

    MAIN -->|"设置部分"| SETTINGS
    SETTINGS -->|"设置编辑器部分"| LIST
    LIST -->|"轮询"| POLLING
    LIST -->|"屏幕超时"| TIMEOUT
    LIST -->|"文件扩展名 / SSID / 密码<br/>服务器地址 / 端口 / WS 路径<br/>认证 PIN / 密钥 / 步进 / 进给速率"| INPUT
    LIST -->|"忘记 WiFi / 忘记 BT 主机"| MSG
    LIST -->|"返回按钮"| SETTINGS

    style LIST fill:#2a4a7a,color:#fff,stroke:#5588cc
```

### 组件关系图

```mermaid
classDiagram
    class settingsListScreen {
        +create()
        -initializeSettingItems()
        -displaySettingItem()
        -onSettingItemClick()
        -toggleSetting()
        -prepareForDestruction()
        -onScreenDestroy()
        -cleanup_timer_cb()
        -transition_timer_cb()
    }

    class ListMenuScreen {
        +ListMenuScreen(parent, host_screen, title, items, ...)
        +getListMenu() ListMenuComponent
        +prepareForDestruction()
        +isValid() bool
        +getScreen() lv_obj_t
        +rotateContainer(angle)
    }

    class SettingItem {
        +ESP3DLabel label
        +SettingType type
        +ESP3DSettingIndex setting_index
        +on_click() void
        +int8_t axis_index
    }

    class JogSettingAxisData {
        +char axis_letter
        +ESP3DSettingIndex steps_index
        +ESP3DSettingIndex feedrate_index
    }

    class UIManager {
        +registerScreen()
        +unregisterScreen()
        +getComponent()
        +getOrientationAngle()
        +applyLabelStyle()
        +tagListNodeStatusColor()
    }

    class ESP3DSettings {
        +readByte()
        +writeByte()
        +readString()
        +writeString()
        +readUint32()
        +writeUint32()
        +getSettingPtr()
    }

    class ESP3DValues {
        +get_value(axis_names)
    }

    class ESP3DTranslationService {
        +translate(ESP3DLabel)
        +translate(ESP3DLabel, char)
    }

    settingsListScreen --> ListMenuScreen : 创建并拥有
    settingsListScreen --> SettingItem : 持有其 vector
    settingsListScreen --> JogSettingAxisData : 使用静态数组
    settingsListScreen --> UIManager : 注册屏幕
    settingsListScreen --> ESP3DSettings : 读写 NVS
    settingsListScreen --> ESP3DValues : 读取 axis_names
    settingsListScreen --> ESP3DTranslationService : 翻译标签
    ListMenuScreen --> UIManager : 通过其设置样式
```

---

## 核心数据结构

### `SettingItem`

描述设置列表中的单行。所有行都存储在一个 `std::vector<SettingItem>` 中，该数组在屏幕创建时由 `initializeSettingItems()` 一次性构建。

```cpp
struct SettingItem {
    ESP3DLabel        label;          // Translated display text key
    SettingType       type;           // Navigation | Toggle
    ESP3DSettingIndex setting_index;  // NVS key (toggles), or unknown_index for navigation
    void (*on_click)();               // Navigation handler; nullptr for pure toggles
    int8_t            axis_index;     // 0-5 for jog rows (X/Y/Z/A/B/C), -1 otherwise
};
```

### `SettingType` 枚举

```cpp
enum class SettingType : uint8_t {
    Navigation = 0,   // Opens another screen
    Toggle     = 1    // Reads/writes a boolean NVS byte in place
};
```

### `JogSettingAxisData`

一个静态编译期数组，将轴索引（0–5）映射到其 NVS 设置键。由 `openJogStepsEditor()` 和 `openJogFeedrateEditor()` 使用。

```cpp
// Static table — one entry per axis
static const JogSettingAxisData jog_axis_configs[] = {
    {'X', esp3d_x_jog_steps, esp3d_x_jog_feedrates},
    {'Y', esp3d_y_jog_steps, esp3d_y_jog_feedrates},
    {'Z', esp3d_z_jog_steps, esp3d_z_jog_feedrates},
    {'A', esp3d_a_jog_steps, esp3d_a_jog_feedrates},
    {'B', esp3d_b_jog_steps, esp3d_b_jog_feedrates},
    {'C', esp3d_c_jog_steps, esp3d_c_jog_feedrates},
};
```

轴的显示字母在运行时通过 `ESP3DValuesIndex::axis_names` 解析（以遵循 grblHAL 的 `$376` UVW 重命名），当该位置的 observable 未设置或为空时，回退到静态字母。

---

## 设置项目录

所有项都由 `initializeSettingItems()` 构建到一个扁平的 `std::vector` 中，并按下述顺序呈现。

### 1 — 导航设置（打开次级屏幕）

```mermaid
graph LR
    subgraph "始终显示"
        POLL[轮询间隔]
    end
    subgraph "取决于构建/传输配置"
        TO["屏幕超时<br/>BRIGHTNESS_CONTROL"]
        EXT["文件扩展名<br/>非 grblHAL"]
        AUTH["蓝牙 PIN / BLE 通行密钥<br/>BT_SERIAL 或 BT_BLE"]
        FBT["忘记蓝牙主机<br/>BT_SERIAL 或 BT_BLE"]
        SSID["WiFi SSID<br/>WIFI_FEATURE"]
        PWD["WiFi 密码<br/>WIFI_FEATURE"]
        FW["忘记 WiFi<br/>WIFI_FEATURE"]
        SA["服务器地址<br/>IP_CNC_CLIENT"]
        SP["服务器端口<br/>IP_CNC_CLIENT"]
        WS["WS 路径<br/>WS_CLIENT_SERVICE"]
        WHEEL["滚轮灵敏度<br/>HARDWARE_ENCODER"]
    end

    POLL --> POLLING_SCR[polling_screen]
    TO   --> TIMEOUT_SCR[screen_timeout_screen]
    EXT  --> INPUT_SCR["input_screen - 文本"]
    AUTH --> INPUT_SCR
    FBT  --> MSG_SCR["message_box_screen - 确认"]
    SSID --> INPUT_SCR
    PWD  --> INPUT_SCR
    FW   --> MSG_SCR
    SA   --> INPUT_SCR
    SP   --> INPUT_SCR
    WS   --> INPUT_SCR
    WHEEL --> RANGE_SCR["range_editor_screen - 0..100"]
```

**滚轮灵敏度（a14，`ESP3D_HARDWARE_ENCODER_FEATURE`）：** `onWheelSensitivityClick()` 打开 `esp3d_jog_wheel_sensitivity` 的[范围编辑器](settings_selection_screens.md)（0–100，步长 1），然后返回 `settings_list`。圆弧下方的描述为关（0）、低（1–33）、中（34–66）或高（67–100）；`on_set` 将该字节写入 NVS。点动屏幕在进入时读取该值：0 = 经典手轮点动，1–100 = 进给跟随滚轮转速，超过速度阈值时使用下一个步长（参见 [handwheel_jog.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/handwheel_jog.md)）。

### 2 — 切换设置（原地布尔翻转）

| 标签 | NVS 键 | 条件 |
|---|---|---|
| 宏 | `esp3d_macros_enabled` | 始终显示 |
| 探针 | `esp3d_probe_enabled` | 始终显示 |
| 换刀 | `esp3d_change_tool_enabled` | 在 GRBL 上隐藏 |
| 绕过安全焦点 | `esp3d_bypass_safety_focus` | 始终显示 |
| 显示所有轴 | `esp3d_jog_show_all_axes` | 始终显示，位于点动轴行上方 |
| 以位置单位输入命令 | `esp3d_jog_position_unit` | 切换项，始终显示，紧跟在“显示所有轴”之后 |
| MPG 模式 | `esp3d_mpg_enabled` | 仅 grblHAL；在 Telnet/WebSocket 传输下隐藏 |
| 交换 RX/TX | `esp3d_swap_rx_tx` / `esp3d_uart_ext_swap_rxtx` | 仅串口或 UART ext 传输 |

当一个切换项被翻转时，`toggleSetting()` 会立即：
1. 读取当前的 NVS 字节。
2. 将其取反并写回。
3. 应用该项特定的副作用（见下表）。
4. 调用 `refresh_visible_items()` 重绘可见行（更新 ✓/✗ 符号，无需整屏重新加载）。

各切换项的副作用：

| 切换项 | 副作用 |
|---|---|
| **宏已启用** | `macroManager::loadFromFile()` |
| **宏已禁用** | `macroManager::clearAllMacros()` + `markClean()` |
| **MPG 模式**（grblHAL） | `esp3dGcodeHandler.requestMpgModeReload()`：由主机任务立即应用，无需重启（自 2026-12-03 起） |
| **交换 RX/TX** | 热调用 `serialClient.swap_rx_tx()` 或 `uartExtClient.swap_rx_tx()` |
| **显示所有轴** | 在 0 ms 单次定时器中重建列表（`initializeSettingItems()` + `updateItemList()`）——绝不在自身的事件回调内删除行——并保持视图：相同的首个可见行、相同的选中行（先对原先最后一个可见行调用 `move_to_index()`，再对选中行调用） |

### 3 — 点动设置（按轴导航到输入）

六个轴 × 两个参数 = 最多 12 个点动条目。**显示所有轴**关闭（默认）：仅保留检测到的轴对应的行（`axis_count`，连接前为 "3"，限制在 3..6）；开启：6 个轴。每个条目都会打开一个 `input_screen`，并带有专门的键盘类型：

| 条目 | 键盘类型 | NVS 键 |
|---|---|---|
| `<Axis>` 步数 | `NumericListFloat` | `esp3d_<axis>_jog_steps` |
| `<Axis>` 进给速度 | `NumericListInt` | `esp3d_<axis>_jog_feedrates` |

**单位分区（a14）：** 对于线性轴（X、Y、Z），列表按单位划分为多个分区（`mm;…;in;…`）。编辑器以 `unit_sections = true` 打开，键盘上带有 mm/in 切换键；它会在当前点动单位对应的分区上打开（`isMachineInInches()`：当 `esp3d_jog_position_unit` 开启时为报告单位，否则为 G20/G21 工作单位）。步数的单位标签为 `mm` / `in`，进给速度的单位标签为 `mm/min` / `in/min`。标题和标签会被复制到本地缓冲区，因为 `translate()` 返回的是共享缓冲区。旋转轴（A、B、C）以度为单位，没有分区。参见 [jog_unit_lists.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/jog_unit_lists.md)。

```mermaid
graph TD
    subgraph "X 轴（idx 0）"
        XS[X 步数] --> I1["input_screen - NumericListFloat"]
        XF[X 进给速率] --> I2["input_screen - NumericListInt"]
    end
    subgraph "Y（idx 1）到 C（idx 5）"
        DOT["（每个轴都采用相同的两项模式）"]
    end
```

---

## 屏幕生命周期

```mermaid
sequenceDiagram
    participant Caller as settings_screen
    participant SLS as settingsListScreen::create()
    participant LMS as ListMenuScreen
    participant UM as UIManager
    participant LVGL as LVGL

    Caller->>SLS: create()
    SLS->>SLS: initializeSettingItems() - 构建 SettingItem 向量
    SLS->>LMS: new ListMenuScreen(type, title, items, display_cb, click_cb, buttons)
    LMS->>LVGL: lv_obj_create、lv_list_create 等
    SLS->>UM: registerScreen(settings_list, screen_obj, prepareForDestruction)
    SLS->>LVGL: lv_obj_add_event_cb(screen, onScreenDestroy, LV_EVENT_DELETE)
    SLS->>LMS: rotateContainer(orientation_angle)
    SLS->>LMS: move_to_index(last_selected_index)

    Note over SLS,LMS: 屏幕处于活动状态 - 用户滚动并进行交互

    Caller->>SLS: 按下返回按钮 - onBackButtonRelease()
    SLS->>SLS: ESP3D_TRANSITION_START - 设置 next_screen_target = settings
    SLS->>LVGL: 启动 cleanup_timer
    LVGL-->>SLS: cleanup_timer_cb 触发 - 调用 prepareForDestruction()
    LVGL-->>SLS: transition_timer_cb 触发 - 调用 createScreen(settings)
    LVGL-->>SLS: LV_EVENT_DELETE 触发 - onScreenDestroy()
    SLS->>UM: unregisterScreen(settings_list)
    SLS->>SLS: 删除 settings_list_screen_obj_instance
```

### 析构安全模式

屏幕使用双标志保护机制来防止重复清理，无论销毁由哪条路径触发（用户导航还是 LVGL 发起的删除）都是如此：

- `is_prepared_for_destruction_` —— 由 `prepareForDestruction()` 设置一次；后续调用会被 `ESP3D_PREPARE_DESTRUCTION_GUARD` 保护并变为空操作。
- `cleanup_executed_` —— 宏内部的额外幂等保护。

`onScreenDestroy()`（`LV_EVENT_DELETE` 回调）会在常规过渡路径尚未执行时自行调用 `prepareForDestruction()`，从而确保 LVGL 发起的销毁（例如由父屏幕切换引起）始终是干净的。

选中索引被持久化保存在文件作用域的 `last_selected_index` 中，因此当用户从子屏幕返回时，列表会在同一行重新进入。

---

## 数据流程图

### 切换设置交互

```mermaid
flowchart TD
    USER[用户点按该行或按下 OK] --> CLICK[onSettingItemClick]
    CLICK -->|SettingType::Toggle| TOGGLE["toggleSetting(index, label)"]
    TOGGLE --> READ[从 NVS 执行 readByte]
    READ --> INVERT[new_value = !current]
    INVERT --> WRITE[执行 writeByte 写入 NVS]
    WRITE --> SPECIAL{需要特殊\n副作用吗？}
    SPECIAL -->|宏已启用| LOAD[macroManager::loadFromFile]
    SPECIAL -->|宏已禁用| CLEAR[macroManager::clearAllMacros + markClean]
    SPECIAL -->|grblHAL 上的 MPG 模式| INFO[requestMpgModeReload - 无需重启]
    SPECIAL -->|交换 RX/TX| SWAP["serialClient / uartExtClient .swap_rx_tx()"]
    SPECIAL -->|无| REFRESH[refresh_visible_items]
    LOAD --> REFRESH
    CLEAR --> REFRESH
    INFO --> REFRESH
    SWAP --> REFRESH
```

### 导航设置交互

```mermaid
flowchart TD
    USER[用户点击行或按下 OK] --> CLICK[onSettingItemClick]
    CLICK -->|SettingType::Navigation| HANDLER["on_click() - 例如 onWifiSSIDClick()"]
    HANDLER --> SAVE_IDX[保存 last_selected_index]
    HANDLER --> DEST{目标类型？}
    DEST -->|input_screen| INPUT["inputScreen::create(data)\n或 show_text_input / show_pin_input"]
    DEST -->|message_box| MSG["messageBoxScreen::show_confirmation(...)"]
    DEST -->|列表屏幕| TRANS["ESP3D_TRANSITION_START\n轮询或 screen_timeout 屏幕"]
    INPUT -->|OK 回调被触发| WRITE_NVS[将值保存到 NVS]
    WRITE_NVS -->|return_screen = settings_list| RETURN["settingsListScreen::create()\n恢复已保存的索引"]
    MSG -->|是 回调被触发| ACTION[执行忘记 / 清除操作]
    ACTION --> RETURN
    TRANS --> RETURN
```

### NVS 读写路径

```mermaid
flowchart LR
    SLS[settings_list_screen] -->|readByte / readString / readUint32| SETTINGS["ESP3DSettings\nesp3dXsettings"]
    SLS -->|writeByte / writeString / writeUint32| SETTINGS
    SETTINGS -->|底层支持| NVS["ESP-IDF NVS\n闪存存储"]
```

---

## 构建期条件汇总

完整的项目列表由编译期求值的预处理器标志，以及屏幕创建期求值的传输方式检查共同控制。

| 设置项 | 守卫条件 |
|---|---|
| 屏幕超时 | `ESP3D_BRIGHTNESS_CONTROL_FEATURE` |
| 文件扩展名 | `!TARGET_IS_GRBLHAL` |
| 蓝牙 PIN / BLE 密码 | `ESP3D_BT_SERIAL_FEATURE` 或 `ESP3D_BT_BLE_FEATURE` + 活动传输方式匹配 |
| 忘记蓝牙主机 | `ESP3D_BT_SERIAL_FEATURE` 或 `ESP3D_BT_BLE_FEATURE` + 活动传输方式匹配 |
| WiFi SSID / 密码 / 忘记 | `ESP3D_WIFI_FEATURE` |
| 服务器地址 / 端口 | `ESP3D_IP_CNC_CLIENT_FEATURE` |
| WebSocket 路径 | `ESP3D_WS_CLIENT_SERVICE_FEATURE` |
| 换刀开关 | `!TARGET_IS_GRBL` |
| MPG 模式开关 | `TARGET_IS_GRBLHAL` + 串口或 uart_ext 传输方式（运行时检查） |
| 交换 RX/TX 开关 | 串口或 `ESP3D_UART_EXT_FEATURE` 传输方式（运行时检查） |

---

## 关键函数参考

### `create()`
入口函数，由 `settings_screen` 在用户选择设置编辑器分区时调用。它会重置所有过渡守卫，调用 `initializeSettingItems()`，使用 `std::nothrow` 分配 `ListMenuScreen`，将该屏幕注册到 `UIManager`，附加 `LV_EVENT_DELETE` 清理回调，应用旋转，并恢复之前保存的选中索引。通过显式的存在性检查防止重复实例化，检查不通过时抛出 `std::runtime_error`。

### `initializeSettingItems()`
按依赖顺序清空并重建文件作用域的 `setting_items_` 向量。所有条件项目都在此处根据编译期标志和运行时活动传输方式求值。整个函数体被包裹在 `try/catch(std::exception)` 中，以便在堆碎片化时捕获 `std::bad_alloc` —— 部分列表也比开发板复位更可取。

### `displaySettingItem(container, item, screen_instance, user_data)`
LVGL 显示回调，由 `ListMenuComponent` 在渲染期间或 `refresh_visible_items()` 之后为每个可见行调用。

- **开关行**：渲染一个从 NVS 实时读取的 ✓（`ESP3D_INDICATOR_SUCCESS_COLOR`）或 ✗（`ESP3D_INDICATOR_ERROR_COLOR`）符号，后接翻译后的标签。该颜色通过 `ui_manager.tagListNodeStatusColor()` 打上标记，因此当该行失去选中高亮时，`applyListNodeStyle()` 能正确恢复它。
- **导航行**：渲染翻译后的标签；对于点动条目，`%c` 轴字母占位符由 `getAxisLetter(axis_index)` 填充。

### `onSettingItemClick(item, screen_instance, user_data)`
统一的点击处理函数，由 OK 按钮释放路径和直接的列表点击事件共同调用：
1. 播放活动项提示音。
2. 对于**开关**项：调用 `toggleSetting()`。
3. 对于**导航**项：调用 `on_click()`。

### `toggleSetting(index, label)`
从 NVS 读取 `index` 处的字节，取反后写回，应用该项特有的副作用，然后在活动的 `ListMenuComponent` 上调用 `refresh_visible_items()`，仅重绘可见行而不重建屏幕。

### `getAxisLetter(axis_idx)`
解析点动轴行的显示字母。从可观察系统读取 `ESP3DValuesIndex::axis_names`；当该可观察值为空或长度小于 `axis_idx` 时，回退到 `jog_axis_configs[axis_idx].axis_letter`。这使得 grblHAL 的 UVW 命名在整个设置界面中透明可用。

### `openJogStepsEditor(axis_idx)` / `openJogFeedrateEditor(axis_idx)`
通用的辅助函数，供六个按轴划分的点击回调（`onXStepsClick`、……、`onCFeedrateClick`）使用。它们保存 `last_selected_index`，将当前 NVS 值读入栈缓冲区，然后构建 `InputScreenData` 结构体并传递给 `inputScreen::create()`，并通过 `reinterpret_cast<intptr_t>` 将轴索引编码为 `user_data`，供保存回调使用。

### `cleanup_timer_cb` / `transition_timer_cb`
整个 CNC 界面层通用的标准两阶段延迟过渡。`cleanup_timer_cb` 调用 `prepareForDestruction()`，以禁用输入并停止离开屏幕上的 LVGL 更新；随后 `transition_timer_cb` 调用 `createScreen(next_screen_target)`。完整模式请参见[屏幕过渡架构](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)。

### `onScreenDestroy(e)`
附加到 LVGL 屏幕对象上的 `LV_EVENT_DELETE` 处理函数。如果正常过渡路径尚未执行，则调用 `prepareForDestruction()` 作为安全兜底，然后调用 `ui_manager.unregisterScreen()` 并 `delete` 掉 `ListMenuScreen` C++ 对象。

---

## 网络认证子流程

当活动传输方式为 BT 串口或 BT BLE 时，`onNetworkAuthClick()` 从 `esp3dCommands.getOutputClient()` 读取活动传输方式，并分派到相应的处理函数：

```mermaid
flowchart TD
    AUTH[onNetworkAuthClick]
    AUTH --> DETECT{当前传输方式？}
    DETECT -->|蓝牙串口| BTPIN["handleBTSerialPIN()\nshow_pin_input - 4 位数字\nallow_empty = true"]
    DETECT -->|蓝牙 BLE| BTBLE["handleBTBLEPasskey()\nshow_pin_input - 6 位数字\n默认 123456"]
    DETECT -->|串口 / 其他| NOOP[无可用认证 - 仅记录警告]
    BTPIN -->|点击确定时| SAVE_PIN["writeString esp3d_btserial_pin\nbtSerialClient.clearBondedDevices()"]
    BTBLE -->|点击确定时| SAVE_PASS["writeString esp3d_btble_passkey\nbtBleClient.clearBondedDevices()"]
```

`onForgetBTHostClick()` 会显示一个 `message_box_screen` 确认框。选择**是**时，该处理程序会：
1. 对当前活动的 BT 客户端调用 `disconnect()`。
2. 调用 `clearTargetDevice()` 和 `clearBondedDevices()`。
3. 向 PIN/Passkey NVS 键写入空字符串。

---

## LVGL 线程约束

本屏幕完全运行在 **Core 1**（LVGL 任务）上。所有回调（`displaySettingItem`、`onSettingItemClick`、`toggleSetting`、`onScreenDestroy`、定时器回调）都在 LVGL 任务上下文中被调用，不得阻塞。

本模块遵循的关键约束：

- 回调中的 NVS 读写是同步的，但耗时很短——每帧显示路径中不会发生大量堆操作。
- `initializeSettingItems()` 中的 `std::vector` 分配只在屏幕创建时发生一次，而不是每个渲染帧。
- `refresh_visible_items()` 仅重绘可见的 LVGL 对象，避免完整重建列表并尽量减少 GPU 负载。
- 过渡定时器使用 `lv_timer_create` 将屏幕切换推迟到 LVGL 事件回调栈之外执行，避免可重入删除。

关于通用的 LVGL 线程模型与安全规则，请参见 [CLAUDE.md — LVGL 约束](https://github.com/luc-github/ESP3D-X/blob/main/CLAUDE.md)。

---

## 相关模块

| 模块 | 关系 |
|---|---|
| [settings_settings_screen](settings_settings_screen.md) | 父屏幕；通过 “Settings Editor” 圆形菜单部分导航到此屏幕 |
| [ui_components — ListMenuScreen](ui_components.md) | 基类，提供可滚动的列表 UI 和虚拟按钮栏 |
| [modal_dialog_screens — input_screen](modal_dialog_screens.md) | 用于从此屏幕启动的所有文本 / 数值 / PIN / 列表输入对话框 |
| [modal_dialog_screens — message_box_screen](modal_dialog_screens.md) | 用于 Forget WiFi 和 Forget BT Host 确认对话框 |
| [settings_selection_screens — polling_screen](settings_selection_screens.md) | 用于选择轮询间隔的子屏幕 |
| [settings_selection_screens — screen_timeout_screen](settings_selection_screens.md) | 用于选择屏幕背光超时的子屏幕 |
| [macro_system](macro_system.md) | 切换 Macros 时调用 `macroManager::loadFromFile()` 和 `clearAllMacros()` |
| [esp3d_core — ESP3DSettings](esp3d_core.md) | 所有持久化设置的 NVS 读写后端 |
| [values — ESP3DValues](values.md) | `axis_names` 可观察量，由 `getAxisLetter()` 读取以动态解析轴字母 |
| [translations](translations.md) | `esp3dTranslationService.translate()` 用于所有显示的标签和格式化的点动标题 |
| [screens_architecture](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | 通用的屏幕生命周期、安全过渡模式以及两阶段定时器模型 |


## 设计文档（仓库）

- [settings_list_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/settings_list_screen.md)
- [settings_list_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/settings_list_screen.md)
