---
title: "设置选择屏幕"
---

# 设置选择屏幕

## 概述

**设置选择屏幕**模块由五个单一用途的列表选择屏幕组成，允许用户从一组预定义选项中选择一个值，并将其保存到 NVS（非易失性存储器）中。每个屏幕都构建在 [`ListMenuScreen`](UI_Framework_and_Screens.md) 之上，并遵循严格统一的生存周期模式，使它们保持一致、内存安全，并且可以安全地在 LVGL 事件回调中销毁自身。

这五个屏幕分别是：

| 屏幕 | 命名空间 | 修改的设置 |
|---|---|---|
| 波特率 | `baudrateScreen` | `esp3d_baud_rate` |
| 轮询间隔 | `pollingScreen` | `esp3d_polling_interval`（通过 GCode 处理程序） |
| 屏幕超时 | `screenTimeoutScreen` | `esp3d_screen_timeout` |
| 输出客户端 | `outputSelectionScreen` | `esp3d_output_client` / `esp3d_radio_mode` |
| 语言 | `languagesScreen` | 当前激活的翻译包 |

---

## 架构

### 在 UI 层级中的位置

设置选择屏幕是叶子节点，从设置导航流程中到达：

```
main_screen
  └── settings_screen (circular menu)
        ├── baudrate_screen          ← this module
        ├── output_selection_screen  ← this module
        ├── languages_screen         ← this module
        └── settings_list_screen
              ├── polling_screen              ← this module
              └── screen_timeout_screen (*)   ← this module
                  (* requires ESP3D_BRIGHTNESS_CONTROL_FEATURE)
```

本模块中的屏幕都不会再打开更下级的子屏幕，只有 `output_selection_screen` 例外，它可能在重启前打开一个 `message_box_screen` 确认对话框。

### 组件依赖

| 依赖项 | 使用方 |
|---|---|
| `ListMenuScreen` | 全部五个屏幕（基类） |
| `UIManager`（`esp3d_ui.h`） | 全部五个屏幕 |
| `ESP3DSettings` | baudrate、polling、screen\_timeout、output\_selection |
| `ESP3DTranslationService` | 全部五个屏幕（标签和语言列表） |
| `esp3d_resources`（图标） | 全部五个屏幕（`back_b`、`ok_b`、`refresh_b`） |
| `message_box_screen` | output\_selection（重启确认） |
| `ActivityMonitoring` | screen\_timeout（实时超时更新） |
| `ESP3DGCodeHandlerService` | polling（实时间隔更新） |
| `ESP3DSerialClient` / `ESP3DUartExtClient` | baudrate（实时波特率更改） |
| `ESP3DNetwork` | output\_selection（单选模式切换） |

---

## 通用屏幕生命周期

全部五个屏幕都实现了相同的状态机，该状态机通过共享宏来强制执行
（`ESP3D_TRANSITION_START`、`ESP3D_TRANSITION_RESET`、`ESP3D_CLEANUP_TIMER_BODY`、
`ESP3D_PREPARE_DESTRUCTION_GUARD`、`ESP3D_TRANSITION_TIMER_BODY`）。

```
create()
  ├── reset transition state  (ESP3D_TRANSITION_RESET)
  ├── build item list
  ├── new ListMenuScreen(...)  [std::nothrow + try/catch]
  ├── ui_manager.registerScreen(type, screen, prepareForDestruction)
  ├── lv_obj_add_event_cb(..., LV_EVENT_DELETE, onScreenDestroy)
  └── move_to_index(initial_selection)

─── user presses Back ───────────────────────────────────────────
  └── onBackButtonRelease()
        └── ESP3D_TRANSITION_START → cleanup_timer_cb scheduled

cleanup_timer_cb()
  ├── prepareForDestruction()
  │     └── screen->prepareForDestruction()   [idempotent guard]
  └── schedule transition_timer_cb(delay)

transition_timer_cb()
  └── createScreen(next_screen_target)   [dispatches to target]

─── LVGL deletes screen object ──────────────────────────────────
  └── onScreenDestroy()
        ├── prepareForDestruction()  (if not already called)
        ├── ui_manager.unregisterScreen(...)
        └── delete instance_ptr; ptr = nullptr
```

### 关键生命周期函数

| 函数 | 作用 |
|---|---|
| `create()` | 构建条目列表，创建 `ListMenuScreen`，向 `UIManager` 注册（并注册其 `prepareForDestruction`，因此诸如关键警报这样的全局覆盖层可以销毁该屏幕，参见 [ui_core.md](ui_core.md)），附加 `LV_EVENT_DELETE` 回调 |
| `onScreenDestroy()` | LVGL 删除回调：若尚未执行则触发 `prepareForDestruction()`，然后注销并释放 `ListMenuScreen` |
| `prepareForDestruction()` | 幂等（通过 `ESP3D_PREPARE_DESTRUCTION_GUARD`）：调用 `screen->prepareForDestruction()` 以取消待处理的 LVGL 定时器和回调 |
| `cleanup_timer_cb()` | 在按钮释放后触发；调用 `prepareForDestruction()`，然后安排 `transition_timer_cb` |
| `transition_timer_cb()` | 在 `ESP3D_TRANSITION_SCREEN_DELAY_MS` 之后触发；调用 `createScreen(next_screen_target)` |

### 通用按钮布局

| 位置 | 默认分配 | `languages_screen` |
|---|---|---|
| 按钮 1（左） | OK | 设置 / 选择 |
| 按钮 2（中） | *（空）* | 刷新 |
| 按钮 3（右） | 返回 | 返回 |

### 内存安全

所有 `new` 调用都在 `try/catch` 块中使用 `std::nothrow`。LVGL 回调中未被捕获的 `std::bad_alloc` 会调用 `std::terminate` 并复位 ESP32。失败时函数会记录错误并返回，保持上一个屏幕不变。

条目列表向量同样把构造过程包裹在 `try/catch` 中：如果分配在中途失败，`create()` 会检测到列表为空或不完整并提前返回，而不会创建出损坏的屏幕。

### 列表项显示模式

每个屏幕的 `display*Item()` 回调都遵循相同的布局：

1. `lv_obj_clean(container)` — 重绘前先清空。
2. 如果条目是当前活动值：在 `LV_ALIGN_LEFT_MID` 位置以 `ESP3D_INDICATOR_SUCCESS_COLOR` 创建 `LV_SYMBOL_OK` 标签。
3. 在 `ESP3D_LIST_START_TEXT` 偏移处创建文本标签，使用 `LV_LABEL_LONG_DOT` 溢出处理方式。
4. 禁用标签和容器上的滚动条。

---

## 屏幕参考

### `baudrate_screen`

**文件：** `main/display/screens/baudrate_screen.cpp`

**用途：** 允许用户从 `SupportedBaudList` 中选择串口波特率。该更改会立即应用到 UART 驱动，无需重启。

#### 条目结构

```cpp
struct BaudrateItem {
    uint32_t baudrate;   // e.g. 115200
    std::string display; // e.g. "115200 bps"
};
```

#### 选择时的数据流

```
onBaudrateItemClick(item)
  ├── esp3dXsettings.writeUint32(esp3d_baud_rate, value)
  └── serialClient.change_baud_rate(value)        [or uartExtClient if active]
        └── on success → refresh_visible_items()  [update checkmark]
```

#### 行为说明

- 项目列表由特定于开发板的 `SupportedBaudList[]` / `SupportedBaudListSize` 编译期常量构建。
- 每个条目使用 `ESP3DLabel::bps` 翻译标记为 `"<value> bps"`。
- 当启用 `ESP3D_UART_EXT_FEATURE` 时，如果 `uartExtClient` 是当前活动的输出客户端，实时波特率更改将路由到 `uartExtClient.change_baud_rate()`。
- **导航：** 返回 → `ESP3DScreenType::settings`

---

### `polling_screen`

**文件：** `main/display/screens/polling_screen.cpp`

**用途：** 让用户从 `SupportedPollingList` 中选择 CNC 状态报告的轮询间隔。该更改通过 GCode 处理程序服务实时应用。

#### 项目结构

```cpp
struct PollingItem {
    uint32_t interval;   // milliseconds; 0 = disabled
    std::string display; // e.g. "200 ms", "1 sec", "None"
};
```

#### 选择时的数据流

```
onPollingItemClick(item)
  └── esp3dGcodeHandler.updateReportingInterval(interval_ms)
        ├── saves to NVS (esp3d_polling_interval)
        ├── updates live reporting timer
        └── on success → refresh_visible_items()  [update checkmark]
```

#### 行为说明

- 显示格式：`0` → `"None"`，`< 1000 ms` → `"X ms"`，`≥ 1000 ms` → `"X sec"`。
- **grblHAL 限制：** 大于 `1000 ms` 的值会从列表中跳过，因为 grblHAL 的 `$481` 自动报告间隔上限为 1000 ms。
- `updateReportingInterval()` 调用一步完成 NVS 持久化和实时定时器更新。
- **导航：** 返回 → `ESP3DScreenType::settings_list`

---

### `screen_timeout_screen`

**文件：** `main/display/screens/screen_timeout_screen.cpp`

**编译守卫：** `ESP3D_BRIGHTNESS_CONTROL_FEATURE`

**用途：** 允许用户从 `SupportedTimeoutList` 中选择屏幕自动关闭超时时间。更改会保存到 NVS，并立即应用到活动监控订阅者。

#### 条目结构

```cpp
struct TimeoutItem {
    uint32_t timeout_seconds; // 0 = disabled
    std::string display;      // e.g. "30 sec", "5 min", "1 hour", "None"
};
```

#### 选择时的数据流

```
onTimeoutItemClick(item)
  ├── esp3dXsettings.writeUint32(esp3d_screen_timeout, seconds)
  └── ActivityMonitoring::g_screenSubscriber.setTimeout(seconds * 1000)
        └── on success → refresh_visible_items()  [update checkmark]
```

#### 行为说明

- 显示格式：`0` → `"None"`，`< 60 s` → `"X sec"`，`< 3600 s` → `"X min"`，`≥ 3600 s` → `"X hour"`。
- 超时值在传递给 `ActivitySubscriber::setTimeout()` 之前会先转换为毫秒。
- 当未定义 `ESP3D_BRIGHTNESS_CONTROL_FEATURE` 时，该屏幕不会包含在构建中。`settings_list_screen` 也在同一编译条件下有条件地省略其菜单项。
- **导航：** 返回 → `ESP3DScreenType::settings_list`

---

### `output_selection_screen`

**文件：** `main/display/screens/output_selection_screen.cpp`

**编译条件：** `(ESP3D_BT_SERIAL_FEATURE || ESP3D_BT_BLE_FEATURE) || ESP3D_WIFI_FEATURE || ESP3D_UART_EXT_FEATURE`

**用途：** 让用户选择 CNC 通信输出客户端。自 a14 起，**所有**更改都会保存到 NVS，并通过开发板重启生效，适用于所有构建。

#### 可用客户端（按功能标志）

| 客户端类型 | 功能标志 | 显示标签 |
|---|---|---|
| `serial` | 始终包含 | `ESP3DLabel::serial` |
| `bt_serial` | `ESP3D_BT_SERIAL_FEATURE` | `ESP3DLabel::bluetooth` |
| `bt_ble` | `ESP3D_BT_BLE_FEATURE` | `ESP3DLabel::bluetooth_ble` |
| `socket_client` | `ESP3D_SOCKET_CLIENT_FEATURE` | `ESP3DLabel::wifi` |
| `websocket_client` | `ESP3D_WS_CLIENT_SERVICE_FEATURE` | `ESP3DLabel::wifi_websocket` |
| `uart_ext` | `ESP3D_UART_EXT_FEATURE` | `ESP3DLabel::external_module` |

#### 行指示器

正在运行的客户端（`esp3dCommands.getOutputClient()`）与已保存的客户端（NVS 中的 `esp3d_output_client`）在下次启动前可能不一致，因此每行会显示三种状态之一：

| 指示器 | 含义 |
|---|---|
| `LV_SYMBOL_OK`（成功颜色） | 正在运行且已保存：生效并持久 |
| `->`（成功颜色） | 正在运行，但为下次启动保存了另一个客户端 |
| `LV_SYMBOL_WARNING`（警告颜色） | 已为下次启动保存，但尚未运行 |

在 a14 之前，已保存的客户端会立即显示一个勾选标记，这让人以为切换已经完成（2026-10-14 的现场报告）。

#### 选择时的决策流程

```
onOutputItemClick(item)
  ├── [item == running client?]      → beep, return
  ├── [item == client saved in NVS?] → beep, showRestartConfirmation(), return
  ├── writeByte(esp3d_output_client, new_client)
  ├── writeByte(esp3d_radio_mode, derived_radio_mode)
  ├── refresh the visible rows
  └── showRestartConfirmation()
        ├── [confirmed] → show_information("Board will restart...")
        │                  → esp_restart() after 2 s
        └── [cancelled] → stay; the row shows the warning icon
```

点击已为下次启动保存的行会再次提供重启选项，因此用户在取消之后仍可触发重启。

#### 写入的 NVS 字段

| 字段 | 类型 | 说明 |
|---|---|---|
| `esp3d_output_client` | `uint8_t` | 所选的 `ESP3DClientType` |
| `esp3d_radio_mode` | `uint8_t` | 由客户端类型推导：`off`、`wifi_sta`、`bluetooth_serial`、`bluetooth_ble` |

#### 行为说明

- `esp3d_output_client` 和 `esp3d_radio_mode` 都以原子方式写入，因此它们在重启后保持一致。
- 每次更改都需要重启。原先在串口与 WiFi 之间实时切换的功能已被移除：`setOutputClient()` 会立即改变路由，而 `setModeAsync()` 需要数秒才能完成连接，旧通道上正在传输的字节会在 G-code 行的中间被截断（2026-10-14 的现场报告）。BT 和 UART Ext 一直都需要重启（无线协议栈、启动时的客户端选择）。旧的实时生效分支仍保留在源码中，但已不可达（`constexpr bool needs_restart = true`）。
- `esp3d_radio_mode` 由客户端推导得出：BT 对应 `bluetooth_serial` / `bluetooth_ble`，socket 和 WebSocket 客户端对应 `wifi_sta`，其他情况为 `off`。在通过网络输出日志的调试构建中（`ESP3D_LOG_BACKEND` 3 = telnet 或 4 = WebSocket），串口 / UART Ext 会保持当前的无线模式，以便日志仍可访问。
- `prepareForDestruction` 函数指针会传递给 `message_box_screen`，以便在对话框出现之前正确销毁当前屏幕。
- **导航：** 返回 → `ESP3DScreenType::settings`

---

### `languages_screen`

**文件：** `main/display/screens/languages_screen.cpp`、`main/display/screens/languages_screen.h`

**用途：** 允许用户从存储在 `ui_resources` 分区中的语言包选择界面语言。更改会立即生效——无需重启。标题栏本身也会随之更新，以反映新的语言区域。

#### `LanguageInfo` 结构（来自 `languages_screen.h`）

```cpp
struct LanguageInfo {
    std::string code;    // e.g. "fr-fr", "default"
    std::string display; // e.g. "Français", "English"

    LanguageInfo(const std::string& c, const std::string& d) : code(c), display(d) {}
};
```

#### 数据流

```
create()
  └── build_language_list()
        ├── esp3dTranslationService.getLanguagesList()
        └── populate scanned_languages_ from values[] + labels[]
  └── ListMenuScreen(...)
  └── onScreenCreated() → select_current_language()

─── user taps item or Set button ────────────────────────────────
onLanguageItemClick(item)
  └── ui_manager.setLanguage(code)
        ├── on success → update_title_text(translate(select_language))
        └── refresh_visible_items()   [update checkmark]

─── user presses Refresh button ─────────────────────────────────
onRefreshButtonRelease()
  └── refresh_language_list()
        ├── build_language_list()          [re-read partition slots]
        ├── updateItemList(...)
        └── select_current_language()      [scroll to active entry]
```

#### 行为说明

- 语言数据来自 `esp3dTranslationService`，它直接从 `ui_resources` 分区读取可用的语言槽位——无需扫描文件系统，操作是即时完成的。
- `select_current_language()` 会将列表滚动到 `code` 与 `esp3dTranslationService.getLanguageCode()` 匹配的那一项，若未设置则回退到 `"default"`。
- 语言变更后，会调用 `update_title_text()` 并传入重新翻译后的 `select_language` 标签，使屏幕标题立即反映新语言。
- Refresh 按钮会重新读取分区，以防语言包是通过 SD 卡更新添加而未重启的情况。
- **导航：** Back → `ESP3DScreenType::settings`

---

### `range_editor_screen`

**文件：** `main/display/screens/range_editor_screen.cpp`、`main/display/screens/range_editor_screen.h`（a14 中新增）

**用途：** 用于有界整数值的通用编辑器（例如 0–100）。一段圆弧显示该值在其范围内的位置，上方是标题，中间是对当前值的可选描述以及该值本身。它不是 `ListMenuScreen`。

#### 控件

| 输入 | 动作 |
|---|---|
| 编码器旋转 | 每个档位使值 − / + 一个 `step` |
| 按钮 0 / 2（左 / 右） | `-` / `+`，或 `Set` / `Back` |
| 按钮 1（中） | 在两种模式之间切换按钮 0 / 2（以 `-` / `+` 模式打开） |
| 触摸 | 可以拖动圆弧 |

#### `RangeEditorScreenData`

| 字段 | 作用 |
|---|---|
| `title`、`unit` | 显示在圆弧上方 / 附加在值之后（例如 `%`）。标题会被复制到 `rangeEditorScreen::shared_title`，因为 `translate()` 返回的是共享缓冲区 |
| `min_value`、`max_value`、`step`、`value` | 范围、每档位或每次按下的变化量、初始值（会被钳制到范围内） |
| `describe(value, user_data)` | 当前值的可选文本 |
| `on_change(value, user_data)` | 每次变化时的可选实时预览（例如亮度） |
| `on_set(value, user_data)` | 按下 Set 时以最终值调用：在此保存该值 |
| `on_back(initial_value, user_data)` | 可选，按下 Back 时调用（例如撤销预览） |
| `return_screen` | 按下 Set 或 Back 后打开的屏幕 |
| `prepare_current_screen_destruction` | 调用方的清理操作，在创建编辑器之前以 0 ms 定时器运行 |

#### 生命周期

与 `inputScreen` / `messageBoxScreen` 相同的模式（[screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md)，模式 3）：调用方直接在其点击处理函数中调用 `rangeEditorScreen::create(data)`（不使用 `ESP3D_TRANSITION_START`）。调用方的清理操作在 0 ms 定时器中运行，随后编辑器在延迟定时器中创建。Set 和 Back 通过标准的 `ESP3D_TRANSITION_START` 流程返回到 `return_screen`。圆弧使用 `applyRangeArcStyle()`（[ui_core.md](ui_core.md)）。

当前调用方：`settings_list_screen` → `onWheelSensitivityClick()`（`ESP3D_HARDWARE_ENCODER_FEATURE`），它编辑 `esp3d_jog_wheel_sensitivity`（0 = 经典 jog，1–100 = 比例式，参见 [handwheel_jog.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/handwheel_jog.md)）。

---

## 调用方参考

下表总结了每个屏幕从哪里打开，以及由哪个函数触发转场。

| 屏幕 | 打开来源 | 触发函数 |
|---|---|---|
| `baudrate_screen` | `settings_screen` | 波特率菜单项回调 |
| `output_selection_screen` | `settings_screen` | 输出客户端菜单项回调 |
| `languages_screen` | `settings_screen` | 语言菜单项回调 |
| `polling_screen` | `settings_list_screen` | `onPollingClick()` |
| `screen_timeout_screen` | `settings_list_screen` | `onScreenTimeoutClick()` |
| `range_editor_screen` | `settings_list_screen` | `onWheelSensitivityClick()`（直接调用 `create()`，见上文） |

所有列表屏幕的调用方都使用 `ESP3D_TRANSITION_START` 宏，它会保存当前滚动位置（`last_selected_index`）、为调用方屏幕的销毁做准备，并通过 `transition_timer_cb` 安排目标屏幕的创建。

---

## 相关文档

- **[UI_Framework_&_Screens](UI_Framework_and_Screens.md)** — `ListMenuScreen`、`UIManager`、屏幕生命周期宏、`GenericScreen` 基类
- **[Core_Platform_&_Infrastructure](Core_Platform_and_Infrastructure.md)** — `ESP3DSettings`（NVS 读写）、`ESP3DTranslationService`
- **[Communication_Transports](Communication_Transports.md)** — `ESP3DSerialClient`（`change_baud_rate`）、`ESP3DSocketClient`、`ESP3DBTSerialClient`
- **[Network_&_Web_Services](Network_and_Web_Services.md)** — `ESP3DNetwork`（`setModeAsync`）
- **[CNC_Firmware_Integration](CNC_Firmware_Integration.md)** — `ESP3DGCodeHandlerService`（`updateReportingInterval`）
- **[screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)** — 完整的屏幕架构参考
- **[screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md)** — 转场时序与宏的细节
- **[ui_style_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md)** — 样式令牌以及 `applyLabelStyle` / `applyListNodeStyle` 的用法
- **[theme_palette.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md)** — `ESP3D_INDICATOR_SUCCESS_COLOR` 及相关颜色令牌
- **[development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md)** — `ui_resources` 分区：语言包二进制格式与 SD 卡更新流程
