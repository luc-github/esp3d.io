---
title: "settings_settings_screen"
---

# settings_settings_screen

## 简介

`settings_settings_screen` 是**顶层手持控制器配置屏幕**。它以一个圆形（辐射状）菜单呈现，
每个扇形分区对应手持控制器的一个可配置项 —— 从外观选项（主题、语言、背光）到传输接线
（串口波特率、蓝牙设备扫描、WiFi 服务器扫描），再到破坏性操作（恢复出厂设置、恢复出厂重启）。

**源文件：** `main/display/cnc/screens/settings_screen.cpp`

该屏幕基于 [`CircularMenuScreen`](screen_base_infrastructure.md) 构建，
因此继承了标准的辐射状导航、两阶段拆卸以及编码器/触摸拖动基础设施。它还承载了两个覆盖层组件 ——
`ConnectionStatusComponent` 和 `FirmwareStatusComponent` —— 与其他 CNC 工作屏幕保持一致。

---

## 架构概述

```mermaid
graph TD
    subgraph cnc_shared["cnc_shared（UI 框架与界面）"]
        SS["settingsScreen::create()\nmain/display/cnc/screens/settings_screen.cpp"]
        CMS["CircularMenuScreen\n（基类）"]
        GS["GenericScreen\n（基类）"]
        CSC["ConnectionStatusComponent"]
        FSC["FirmwareStatusComponent"]
    end

    subgraph child_screens["子界面"]
        LANG["languages_screen"]
        SLS["settings_list_screen"]
        BR["baudrate_screen"]
        WS["wifi_scan_screen"]
        BT["scan_bt_screen"]
        SRV["server_scan_screen"]
        OPS["output_selection_screen"]
        MB["message_box_screen"]
    end

    subgraph parent["父界面"]
        MAIN["main_screen"]
    end

    subgraph settings_nvm["持久化存储"]
        NVS["ESP3DSettings (NVS)\nesp3d_output_client\nesp3d_brightness_level\nesp3d_hide_lock\nesp3d_orientation\nesp3d_theme"]
    end

    MAIN -->|"导航至"| SS
    SS --> CMS --> GS
    SS -->|"覆盖"| CSC
    SS -->|"覆盖"| FSC
    SS -->|"语言部分"| LANG
    SS -->|"设置编辑器部分"| SLS
    SS -->|输出配置 serial/uart| BR
    SS -->|输出配置 wifi/ws| WS
    SS -->|输出配置 BT| BT
    SS -->|服务器扫描部分| SRV
    SS -->|输出选择部分| OPS
    SS -->|确认| MB
    SS -->|读/写| NVS
```

---

## 节总览

圆形菜单由若干节组成，这些节通过预处理器标志在**编译期**被包含或排除。各节从 0 开始被分配连续的 ID
（`SettingsSections` 枚举）；总数为 `ESP3D_TOTAL_SECTIONS`。

| 节枚举 | 默认 ID | 编译守卫 | 标签键 | 行为 |
|---|---|---|---|---|
| `ESP3D_SECTION_LOCK_UI` | 0 | 始终 | `show_lock_ui` / `hide_lock_ui` | 切换 UI 锁的可见性（持久化到 NVS，图标就地更新） |
| `ESP3D_SECTION_SOUND` | 1 | `ESP3D_BUZZER_FEATURE` | `enable_sound` / `disable_sound` | 切换声音开/关（持久化，`esp3d_sound.enable()`，参见 [buzzer.md](buzzer.md)） |
| `ESP3D_SECTION_ROTATION` | 2 | `ESP3D_DYNAMIC_ROTATION_FEATURE` | `orientation` | 进入旋转编辑模式；编码器循环 0→90→180→270 度 |
| `ESP3D_SECTION_BACKLIGHT` | 3 | `ESP3D_BRIGHTNESS_CONTROL_FEATURE` | 原始 `"N%"` | 进入背光编辑模式；编码器步进 ±5%（0–100%） |
| `ESP3D_SECTION_LANGUAGE` | +0 | 始终 | `ui_language` | 导航到 `languages_screen` |
| `ESP3D_SECTION_THEME` | +1 | 始终 | `theme` + 主题名称 | 进入主题选择编辑模式；编码器步进时实时预览 |
| `ESP3D_SECTION_RESET_SETTINGS` | +2 | 始终 | `reset_settings` | 确认对话框，然后 `esp3dXsettings.reset()` + `esp_restart()` |
| `ESP3D_SECTION_FACTORY_REBOOT` | +3 | `ESP3D_FACTORY_FEATURE && ESP3D_SHOW_MENU_FACTORY` | `factory_reboot` | 确认对话框，然后 `esp3dCommands.rebootToFactory()` + `esp_restart()` |
| `ESP3D_SECTION_SETTINGS_EDITOR` | +n | 始终 | `settings_editor` | 导航到 `settings_list_screen` |
| `ESP3D_SECTION_OUTPUT_SELECTION` | +n+1 | `ESP3D_BT_SERIAL_FEATURE or ESP3D_BT_BLE_FEATURE or ESP3D_WIFI_FEATURE or ESP3D_UART_EXT_FEATURE` | 动态 | 导航到 `output_selection_screen` |
| `ESP3D_SECTION_OUTPUT_CONFIGURATION` | +n+2 | 始终 | 按客户端类型动态确定 | 根据**正在运行**的输出客户端导航到 `baudrate_screen`、`wifi_scan_screen` 或 `scan_bt_screen` |
| `ESP3D_SECTION_SERVER_SCAN` | +n+3 | `ESP3D_IP_CNC_CLIENT_FEATURE` | `server_scan` | 导航到 `server_scan_screen`；除非 `socket_client` 或 `websocket_client` 是活动输出，否则隐藏 |

### 输出配置的动态路由

`ESP3D_SECTION_OUTPUT_CONFIGURATION` 节的导航目标在运行时由**正在运行**的输出客户端
（`esp3dCommands.getOutputClient()`）解析得到，`create()`（a14）中显示的节也是如此。NVS 值
（`esp3d_output_client`）表示下次启动时的模式：在"选择 WiFi + 拒绝重启"之后，设备仍然处于串口模式，
而显示 WiFi（扫描按钮等）所提供的操作在重启发生之前只会以"无效模式"失败。输出选择屏幕参见
[settings_selection_screens.md](settings_selection_screens.md)。

| `ESP3DClientType` | 目标屏幕 |
|---|---|
| `serial` | `baudrate_screen` |
| `uart_ext`（若 `ESP3D_UART_EXT_FEATURE`） | `baudrate_screen` |
| `socket_client`（若 `ESP3D_IP_CNC_CLIENT_FEATURE`） | `wifi_scan_screen` |
| `websocket_client`（若 `ESP3D_WS_CLIENT_SERVICE_FEATURE`） | `wifi_scan_screen` |
| `bt_serial` / `bt_ble`（若 `ESP3D_BT_*_FEATURE`） | `scan_bt_screen` |

---

## 编码器模式

编码器可以在三个节中被**改作他用**，从菜单导航变为数值编辑。当前生效的模式在
`CircularMenuComponent::encoderEnabledFor()` 内部跟踪，并由 `onEncoderEvent` 查询。

| 模式常量 | 值 | 生效条件 | 编码器方向的效果 |
|---|---|---|---|
| `ESP3D_MENU_SELECTION` | 基准 | 默认 | 导航到相邻的节 |
| `ESP3D_ENCODER_ROTATION` | `ESP3D_MENU_SELECTION + 1` | 旋转节被切换开启 | 循环切换方向 0/900/1800/2700（十分之一度），循环回绕 |
| `ESP3D_ENCODER_BACKLIGHT` | `ESP3D_MENU_SELECTION + 2` | 背光节被切换开启 | 调整亮度 ±5%（限制在 0–100%） |
| `ESP3D_ENCODER_THEME` | `ESP3D_MENU_SELECTION + 3` | 主题节被切换开启 | 循环到下一个/上一个主题，并实时预览 |

**节在第一次点击时进入编辑模式**，**在第二次点击时退出并保存**；返回按钮则取消并恢复之前缓存的值。
处于活动状态时，节的弧线和图标颜色会变为 `ESP3D_ACCENT_ACTIVE_COLOR`，以提供视觉反馈。

```mermaid
stateDiagram-v2
    direction LR
    [*] --> SelectionMode : create()
    SelectionMode --> RotationEdit : 点按 Rotation 部分（第 1 次）
    SelectionMode --> BacklightEdit : 点按 Backlight 部分（第 1 次）
    SelectionMode --> ThemeEdit : 点按 Theme 部分（第 1 次）
    RotationEdit --> SelectionMode : 点按 Rotation 部分（第 2 次）——应用
    RotationEdit --> SelectionMode : 返回键按下——取消并恢复 cached_orientation_
    BacklightEdit --> SelectionMode : 点按 Backlight 部分（第 2 次）——保存到 NVS
    BacklightEdit --> SelectionMode : 返回键按下——取消并恢复 cached_backlight_level_
    ThemeEdit --> SelectionMode : 点按 Theme 部分（第 2 次）——保存到 NVS
    ThemeEdit --> SelectionMode : 返回键按下——取消并恢复 cached_theme_
```

---

## 虚拟按钮

屏幕底部定义了三个虚拟按钮：

| 按钮槽位 | 图标（选择模式） | 图标（编辑模式，仅触摸） | 按下行为 | 释放行为 |
|---|---|---|---|---|
| 按钮 0（OK） | 确认图标 | 确认图标 | 在圆形菜单上执行 `simulate_click(current_section)` | `releaseSection(current_section)` |
| 按钮 1（顺时针旋转） | 隐藏 | `arrow_up_b` | 通过 `emitEncoderStep(1)` 发出 `+1` 编码器步进 | 无动作 |
| 按钮 2（返回／逆时针旋转） | `back_b` | `arrow_down_b` | 选择模式：蜂鸣。硬件编码器编辑：无操作。仅触摸编辑：发出 `-1` 编码器步进 | 选择模式：导航到 `main_screen`。硬件编码器编辑：取消并恢复缓存值 |

每次菜单项按下／释放后都会调用 `ShowEncoderControls(bool state)`，用于显示／隐藏按钮 1，并在
`back_b` 与 `arrow_down_b` 之间切换按钮 2 的图标，使按钮条与当前编码器模式保持一致。该函数在硬件编码器
版本（`ESP3D_HARDWARE_ENCODER_FEATURE`）上为空操作。

---

## 函数参考

### `create()`

当请求 `ESP3DScreenType::settings` 时由屏幕路由器调用的入口点。

1. 通过 `ESP3D_TRANSITION_RESET` 重置所有静态转场保护标志。
2. 若实例已存在则抛出 `std::runtime_error`（表示屏幕管理存在缺陷）。
3. 构建静态 `settings_menu_sections[]` 数组（在编译期按功能标志过滤）。
4. 使用 `std::nothrow` 创建 `CircularMenuScreen`；并用 `isValid()` 校验。
5. 在 `showMenu()` 渲染之前预初始化主题菜单项的文本（避免首次启动时静态 sections 数组仍为
   `Translatable`，从而闪现普通的 "Theme" 标签）。
6. 调用 `showMenu()` 渲染径向菜单。
7. 向 `UIManager` 注册该屏幕，并将 `LV_EVENT_DELETE` 处理器（`onScreenDestroy`）附加到 LVGL 根对象上，
   以便安全地自动清理。
8. 调用 `onScreenCreated()`，将运行时已知的初始状态应用到每个菜单项。
9. 在仅触摸版本中，初始时隐藏按钮 1（仅在编辑数值时显示）。
10. 使用 `std::nothrow` 创建 `ConnectionStatusComponent` 和 `FirmwareStatusComponent` 覆盖层；
    若分配失败则记录日志并优雅跳过。

### `onScreenDestroy(lv_event_t *e)`

注册在根屏幕对象上的 LVGL `LV_EVENT_DELETE` 处理器。

- 若尚未调用 `prepareForDestruction()`（紧急路径），则此时调用它。
- 删除 `firmware_status_component` 和 `connection_status_component`。
- 调用 `ui_manager.unregisterScreen(ESP3DScreenType::settings)`。
- 删除 `settings_screen_obj_instance` 并将所有静态指针置空。

### `onMenuSectionPress(int32_t section_id)`

由 `CircularMenuComponent` 在任意菜单项按下事件时调用。

- 防止无效的屏幕状态和转场锁（`isActionAllowed`）。
- 播放 `ESP3D_SELECTION_BEEP`。

### `onMenuSectionRelease(int32_t section_id, uint32_t duration_ms)`

主要的动作分发器。处理释放时的所有菜单项专属逻辑。

| 菜单项 | 执行的动作 |
|---|---|
| `LOCK_UI` | 切换 `ui_manager.getHideLock()`，并就地更新菜单项的图标和标签 |
| `SOUND` | 切换 `esp3d_sound.enable(!esp3d_sound.enabled(), true)`（保存到设置），并就地更新菜单项的图标和标签 |
| `ROTATION` | 切换 `ESP3D_ENCODER_ROTATION` 模式；退出时通过 `ui_manager.setOrientationFromAngle()` 应用待定的方向 |
| `BACKLIGHT` | 切换 `ESP3D_ENCODER_BACKLIGHT` 模式；退出时若有变化则将 `esp3d_brightness_level` 写入 NVS |
| `LANGUAGE` | `navigateTo(ESP3DScreenType::languages)` |
| `THEME` | 切换 `ESP3D_ENCODER_THEME` 模式；退出时若有变化则调用 `ui_manager.setTheme()`。在实时预览以及应用主题时，连接状态和固件状态组件会像虚拟按钮和圆形菜单一样调用 `updateThemeColor()`（a14） |
| `RESET_SETTINGS` | 打开确认用 `message_box_screen`；确认后：`esp3dXsettings.reset()`，接着信息框，接着 2 秒定时器，最后 `esp_restart()` |
| `FACTORY_REBOOT` | 打开确认用 `message_box_screen`；确认后：`esp3dCommands.rebootToFactory()`，接着信息框，接着 2 秒定时器，最后 `esp_restart()` |
| `SETTINGS_EDITOR` | `navigateTo(ESP3DScreenType::settings_list)` |
| `OUTPUT_SELECTION` | `navigateTo(ESP3DScreenType::output_selection)` |
| `OUTPUT_CONFIGURATION` | 使用正在运行的输出客户端（`getOutputClient()`）；路由到 `baudrate`、`wifi_scan` 或 `scan_bt` |
| `SERVER_SCAN` | `navigateTo(ESP3DScreenType::server_scan)` |

每次释放后都会调用 `ShowEncoderControls`，使按钮的可见性与新的编码器模式保持同步。

### `onEncoderEvent(int32_t direction, int32_t step, int32_t total_steps)`

根据当前编码器模式分发编码器步进：

- **`ESP3D_ENCODER_ROTATION`**：将 `pending_orientation_` 递增或递减 900
  （十分之一度），并在 [0, 2700] 边界处回绕。调用 `setCenterTextRotation`
  以实现实时预览。
- **`ESP3D_ENCODER_BACKLIGHT`**：将 `pending_backlight_level_` 按 `direction * 5` 调整，并限制在
  [0, 100] 范围内。调用 `backlight_set()` 并更新该分区的原始文本标签。
- **`ESP3D_ENCODER_THEME`**：调用 `ui_manager.nextTheme(false)` 或 `previousTheme(false)`，
  更新主题分区的文本，并通过 `lv_obj_invalidate` 强制重绘虚拟按钮和圆形菜单，
  从而获得完整的实时预览。
- **`ESP3D_MENU_SELECTION`**（默认）：此处不执行任何操作；基类会自动处理分区
  导航。

### `onBackButtonPress(int32_t button_idx, void *user_data)`

- **选择模式**：播放 `ESP3D_BACK_BEEP`。
- **编辑模式、硬件编码器**：不播放提示音；取消操作在释放时触发。
- **编辑模式、仅触摸**：通过
  `VirtualButtonsComponent::emitEncoderStep(-1)` 发出 `-1` 编码器步进（按钮 2 兼作逆时针旋转）。

### `onBackButtonRelease(int32_t button_idx, uint32_t duration_ms, void *user_data)`

- **仅触摸、编辑模式**：释放时无操作（按下时已执行该操作）。
- **硬件编码器、编辑模式**：将编码器重置为 `ESP3D_MENU_SELECTION` 并恢复缓存
  的值：
  - **旋转**：通过 `updateOrientation` +
    `setCenterTextRotation` 恢复 `cached_orientation_`。
  - **背光**：通过 `backlight_set()` 恢复 `cached_backlight_level_` 并更新标签。
  - **主题**：通过 `ui_manager.setTheme(cached_theme_, false)` 恢复 `cached_theme_`，并
    强制刷新虚拟按钮和圆形菜单上的主题颜色。
- **选择模式**：调用 `navigateTo(RETURN_SCREEN)`（`ESP3DScreenType::main`）。

### `onOKButtonPress(int32_t button_idx, void *user_data)`

通过
`CircularMenuComponent::simulate_click` 在 `get_current_section()` 上模拟一次分区按下。

### `onOKButtonRelease(int32_t button_idx, uint32_t duration_ms, void *user_data)`

通过 `CircularMenuComponent::releaseSection` 释放模拟的分区按下。

### `onRotatePress(int32_t button_idx, void *user_data)`

仅适用于仅触摸的构建版本（`!ESP3D_HARDWARE_ENCODER_FEATURE`）。

通过 `VirtualButtonsComponent::emitEncoderStep(1)` 发出 `+1` 编码器步进。在数值编辑模式下，按钮 1
充当顺时针方向的编码器替代。

### `cleanup_timer_cb(lv_timer_t *timer)`

两阶段销毁流程的第一阶段。对该屏幕及所有覆盖层组件调用 `prepareForDestruction()`，启动指向目标屏幕的
LVGL 加载动画，然后以 `ESP3D_TRANSITION_SCREEN_DELAY_MS` 启动
`transition_timer_cb`。

### `transition_timer_cb(lv_timer_t *timer)`

销毁流程的第二阶段。在 LVGL 动画完成后触发。调用
`createScreen(next_screen_target)` 实例化目标屏幕，并清除
`transition_in_progress_`。

---

## 生命周期与销毁

```mermaid
sequenceDiagram
    participant User
    participant SS as settingsScreen
    participant UIManager
    participant LVGL

    User->>SS: 点击返回按钮（选择模式）
    SS->>SS: navigateTo(main)
    SS->>SS: prepareForDestruction() - 在屏幕和覆盖层上设置 guard
    SS->>LVGL: lv_timer_create(cleanup_timer_cb, 1 tick)

    LVGL->>SS: cleanup_timer_cb 触发
    SS->>LVGL: lv_screen_load_anim(main_screen, ...)
    SS->>LVGL: lv_timer_create(transition_timer_cb, delay)

    LVGL->>SS: transition_timer_cb 触发
    SS->>UIManager: createScreen(main)

    LVGL->>SS: 旧屏幕对象上的 LV_EVENT_DELETE
    SS->>SS: onScreenDestroy() - 删除覆盖层、注销、删除实例
```

`is_prepared_for_destruction_` 标志是一个单向锁存。一旦置位，所有分区按下、编码器和按钮回调
都会提前返回，不再触碰 LVGL 对象。`cleanup_executed_` 标志可防止在显式导航与 LVGL 删除事件
同时到达时 `prepareForDestruction()` 被执行两次。

---

## 数据流：数值编辑模式（背光示例）

```mermaid
sequenceDiagram
    participant User
    participant SS as settingsScreen
    participant CM as CircularMenuComponent
    participant HW as backlight_set()
    participant NVS as esp3dXsettings

    User->>SS: 点击背光区域（第 1 次点击，进入编辑模式）
    SS->>CM: enableEncoderFor(ESP3D_ENCODER_BACKLIGHT)
    SS->>CM: update_section_color(ESP3D_ACCENT_ACTIVE_COLOR)
    SS->>SS: 缓存值和待确认值设为当前亮度

    User->>SS: 顺时针旋转编码器
    SS->>SS: pending_backlight_level_ += 5
    SS->>HW: backlight_set(pending_)
    SS->>CM: updateSectionRawText("75%")

    User->>SS: 点击背光区域（第 2 次点击 —— 确认）
    SS->>CM: enableEncoderFor(ESP3D_MENU_SELECTION)
    SS->>CM: update_section_color(ESP3D_MENU_ICON_COLOR)
    SS->>NVS: writeByte(esp3d_brightness_level, pending_)

    alt 用户按下返回键而不是确认
        User->>SS: 松开返回按钮（硬件编码器）
        SS->>HW: backlight_set(cached_backlight_level_)
        SS->>CM: updateSectionRawText("50%")
        SS->>CM: enableEncoderFor(ESP3D_MENU_SELECTION)
    end
```

---

## 重置 / 恢复出厂重启确认流程

这两种破坏性操作都采用两步式消息框模式，以防误执行：

```mermaid
flowchart TD
    A["User taps Reset Settings\nor Factory Reboot"] --> B["messageBoxScreen::show_confirmation()"]
    B --> C{用户选择}
    C -- "取消" --> D["Return to settings_screen\nno state change"]
    C -- "确认" --> E["Execute action\nreset() or rebootToFactory()"]
    E --> F["200 ms timer\nlet confirmation box close"]
    F --> G["messageBoxScreen::show_information()\nBoard will restart..."]
    G --> H["2000 ms timer\nuser reads the message"]
    H --> I["esp_restart()"]
```

`prepareForDestruction` 会传递给 `show_confirmation`，这样在消息框渲染到其上方之前，
设置屏幕已被安全拆除。

---

## 初始分区状态（`onScreenCreated`）

径向菜单渲染完成后，`onScreenCreated()` 会应用只能在运行时确定、无法写入静态
`settings_menu_sections[]` 数组的覆盖设置：

| 分区 | 初始化 |
|---|---|
| `LOCK_UI` | 图标与标签设置为与 `ui_manager.getHideLock()` 匹配 |
| `SOUND` | 图标与标签设置为与 `esp3d_sound.enabled()` 匹配 |
| `BACKLIGHT` | 原始文本标签设置为来自 `backlight_get_current()` 的 `"N%"` |
| `THEME` | 弧形颜色设置为 `ESP3D_ACCENT_SELECT_COLOR`；标签通过 `getCurrentThemeName()` 更新为当前主题名称 |
| `OUTPUT_SELECTION` | 图标与标签设置为与当前 `esp3d_output_client` 匹配 |
| `OUTPUT_CONFIGURATION` | 图标与标签设置为与当前 `esp3d_output_client` 匹配 |
| `SERVER_SCAN` | 对除 `socket_client` / `websocket_client` 之外的所有客户端隐藏（`UIItemType::Hidden`） |

---

## 覆盖层组件

两个覆盖层组件都使用 `std::nothrow` 创建。如果分配失败，屏幕仍可完全正常工作，
只是不显示该覆盖层指示器。

### `ConnectionStatusComponent`

以顶部角落的小图标显示实时连接状态（传输方式 + 服务器）。点击它会导航到
`connection_status_screen`，并带上 `return_screen = ESP3DScreenType::settings`。
详细的接口参考请参见 [`grbl_module_connection_status.md`](grbl_module_connection_status.md)；
设置屏幕与其他 CNC 屏幕使用同一个组件。

### `FirmwareStatusComponent`

显示实时固件状态图标。点击它会导航到 `firmware_status_screen`，按返回键时回到
`settings_screen`。

两个覆盖层都把 `prepareForDestruction` 作为其 `prepare_parent_screen_destruction` 钩子传入，
这样通过点击覆盖层离开设置屏幕时，会在覆盖层的目标屏幕打开之前正确拆除设置屏幕。

---

## 静态状态变量

| 变量 | 类型 | 用途 |
|---|---|---|
| `settings_screen_obj_instance` | `CircularMenuScreen *` | 唯一实例指针；导航之间为 null |
| `connection_status_component` | `ConnectionStatusComponent *` | 连接状态覆盖层实例 |
| `firmware_status_component` | `FirmwareStatusComponent *` | 固件状态覆盖层实例 |
| `transition_timer` | `lv_timer_t *` | 第二阶段拆除定时器句柄 |
| `cleanup_timer` | `lv_timer_t *` | 第一阶段拆除定时器句柄 |
| `is_prepared_for_destruction_` | `bool` | 由 `prepareForDestruction()` 设置的单向锁存 |
| `cleanup_executed_` | `bool` | 防止清理逻辑重复执行 |
| `next_screen_target` | `ESP3DScreenType` | 过渡开始前保存的目标屏幕 |
| `cached_orientation_` | `int32_t` | 进入旋转编辑模式时的方向 |
| `pending_orientation_` | `int32_t` | 旋转编辑过程中的工作方向值 |
| `cached_backlight_level_` | `int` | 进入背光编辑模式时的亮度 |
| `pending_backlight_level_` | `int` | 背光编辑过程中的工作亮度值 |
| `cached_theme_` | `Theme` | 进入主题编辑模式时的主题 |

---

## LVGL 对象层级

```mermaid
graph TD
    SCR["lv_screen 根节点\n向 UIManager 注册\nLV_EVENT_DELETE 触发 onScreenDestroy"]
    CON["container_\n可旋转的全屏子元素"]
    CIR["CircularMenuComponent\n径向分区与中心圆盘"]
    VBT["VirtualButtonsComponent\n底部三按钮条"]
    CSC["ConnectionStatusComponent\n右上角覆盖层"]
    FSC["FirmwareStatusComponent\n左上角覆盖层"]

    SCR --> CON
    CON --> CIR
    CON --> VBT
    CON --> CSC
    CON --> FSC
```

---

## 导航图

```mermaid
flowchart LR
    MAIN["主界面"] -->|"设置部分"| SS["设置界面"]
    SS -->|"语言部分"| LANG["语言界面"]
    SS -->|"设置编辑器部分"| SLS["设置列表界面"]
    SS -->|"输出配置 serial 或 uart_ext"| BR["波特率界面"]
    SS -->|"输出配置 socket 或 websocket"| WS["WiFi 扫描界面"]
    SS -->|"输出配置 bt_serial 或 bt_ble"| BT["scan_bt_screen"]
    SS -->|"服务器扫描部分"| SRV["server_scan_screen"]
    SS -->|"输出选择部分"| OPS["output_selection_screen"]
    SS -->|"重置或恢复出厂确认"| MB["message_box_screen"]
    SS -->|"返回按钮"| MAIN
    SS -->|"点击 ConnectionStatus"| CSS["connection_status_screen"]
    SS -->|"点击 FirmwareStatus"| FS["firmware_status_screen"]
```

---

## 依赖项

| 依赖项 | 作用 |
|---|---|
| [`CircularMenuScreen`](screen_base_infrastructure.md) | 基类——径向菜单、方向、虚拟按钮、两阶段销毁 |
| [`ConnectionStatusComponent`](grbl_module_connection_status.md) | 实时连接状态覆盖层；与点动/状态/探测屏幕使用同一组件 |
| `FirmwareStatusComponent` (`cnc/components/firmware_status.h`) | 实时固件状态覆盖层 |
| [`messageBoxScreen`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | 用于“重置设置”和“恢复出厂重启”的确认与信息对话框 |
| `UIManager` (`esp3d_ui.h`) | 主题管理（`getTheme`、`setTheme`、`nextTheme`、`previousTheme`、`getCurrentThemeName`）、方向（`setOrientationFromAngle`、`getOrientationAngle`）、隐藏锁定状态 |
| `ESP3DSettings` / `esp3dXsettings` | 对 `esp3d_output_client`、`esp3d_brightness_level` 的 NVS 读写 |
| `esp3d_sound` | 声音开/关切换与启用状态查询 |
| `backlight_set` / `backlight_get_current` | 硬件背光控制（需要 `ESP3D_BRIGHTNESS_CONTROL_FEATURE`） |
| `esp3dCommands.rebootToFactory()` | 用于恢复出厂重启的 OTA 分区切换（需要 `ESP3D_FACTORY_FEATURE`） |
| `ESP3DTranslationService` | 在运行时翻译确认与信息消息文本的标签 |
| LVGL | 全部渲染、定时器与事件分发 |

---

## 相关文档

- [`screen_base_infrastructure.md`](screen_base_infrastructure.md) — `GenericScreen`、`CircularMenuScreen`、两阶段销毁模式
- [`screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) — 完整的屏幕连接图与硬件矩阵
- [`screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) — 基于定时器的转场协议细节
- [`settings_settings_list_screen.md`](settings_settings_list_screen.md) — 手持控制器高级设置的子屏幕（点动步距/进给速度、网络参数、轮询等）
- [`grbl_module_connection_status.md`](grbl_module_connection_status.md) — `ConnectionStatusComponent` API 参考
- [`ui_style_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) — 主题令牌参考（`ESP3D_ACCENT_ACTIVE_COLOR`、`ESP3D_ACCENT_SELECT_COLOR` 等）
- [`theme_palette.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) — 主题系统的语义颜色令牌定义
