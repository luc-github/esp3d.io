---
title: "导航屏幕"
---

# 导航屏幕

> **模块：** `cnc_shared > navigation_screens`
> **文件：** `main/display/cnc/screens/main_screen.cpp`、`main/display/cnc/screens/information_screen.cpp`

---

## 概述

`navigation_screens` 模块包含构成 CNC 手持控制器界面顶层导航层的两个屏幕。

- **主屏幕** —— 放射状枢纽；启动画面之后的第一个屏幕。通过圆形菜单提供对所有功能屏幕的访问。承载连接状态与固件状态浮层组件。持有面向用户的锁定按钮，并实时响应 CNC 连接变化。
- **信息屏幕** —— 只读的系统信息面板；从主屏幕的第 1 区进入。显示八行带标签的静态或运行时解析的数据。

两个屏幕都遵循安全切换协议，并构建在屏幕基础框架之上。任一屏幕都不会在 LVGL 事件回调中执行任何界面变更。

---

## 在屏幕树中的位置

```
Splash
  └── Main  ←── this module
        ├── Settings
        ├── Information  ←── this module
        ├── Status
        ├── Jog
        ├── Files
        ├── Macros        (optional, NVS flag)
        ├── Probe         (optional, NVS flag)
        └── Change Tool   (optional, NVS flag; disabled for GRBL targets)
```

---

## 主屏幕

### 文件

| 文件 | 命名空间 |
|---|---|
| `main/display/cnc/screens/main_screen.h` | `mainScreen` |
| `main/display/cnc/screens/main_screen.cpp` | `mainScreen` |

### 公共 API

```cpp
namespace mainScreen {
    void create();
}
```

`create()` 是唯一的公共入口点。它由过渡系统通过 `createScreen(ESP3DScreenType::main)` 调用。

---

### 基类

`CircularMenuScreen` —— 在 `GenericScreen` 基础之上增加了一个环形分区选择器（`CircularMenuComponent`）。屏幕基础架构请参见 [ui_core.md](ui_core.md)。

---

### 环形菜单分区

主屏幕在一个固定的 `circular_menu_section_conf_t` 数组中定义了 8 个分区。分区索引在 `onMenuSectionRelease` 中直接映射为 `ESP3DScreenType`：

| 索引 | 图标 | 标签 | 目标屏幕 | 锁定敏感 | 启用 |
|:---:|---|---|---|:---:|---|
| 0 | `settings_m` | `ESP3DLabel::settings` | `settings` | 否 | 始终 |
| 1 | `information_m` | `ESP3DLabel::information` | `information` | 否 | 始终 |
| 2 | `positions_m` | `ESP3DLabel::status` | `status` | 否 | 始终 |
| 3 | `jog_m` | `ESP3DLabel::jog` | `jog` | **是** | 始终 |
| 4 | `files_m` | `ESP3DLabel::files` | `files` | **是** | 始终 |
| 5 | `macros_m` | `ESP3DLabel::macros` | `macros` | **是** | NVS `esp3d_macros_enabled` |
| 6 | `probe_m` | `ESP3DLabel::probe` | `probe` | **是** | NVS `esp3d_probe_enabled` |
| 7 | `changetool_m` | `ESP3DLabel::change_tool` | `change_tool` | **是** | NVS `esp3d_change_tool_enabled`；对 `TARGET_IS_GRBL` **始终为 `false`** |

分区 0–2 无论锁定状态如何都可访问。当界面被锁定时，分区 3–7 会被禁用。分区 5–7 也可以在运行时通过 NVS 设置移除。

当菜单首次显示时，`activateFirstAllowedSection()` 会选择在当前锁定状态下既已启用又允许访问的第一个分区。

---

### 虚拟按钮

| 按钮索引 | 作用 | 图标 | 条件 |
|:---:|---|---|---|
| 0（按钮 1） | OK —— 确认高亮的分区 | `ok_b` | 始终可见 |
| 1（按钮 2） | 空（无操作） | — | 始终为空 |
| 2（按钮 3） | 锁定 / 解锁切换 | `lock_b` / `unlock_b` | 仅在已连接且 `getHideLock()` 为 false 时显示 |

**OK 按钮行为：** 如果允许该操作，`onOKButtonPress` 会对当前分区调用 `simulate_click()`；`onOKButtonRelease` 调用 `releaseSection()` 以完成点击手势。

**锁定按钮行为：** `onLockButtonPress` 会立即切换 `userSetLockState()`，更新按钮图标，重新运行 `activateFirstAllowedSection()`，并播放 `ESP3D_LOCK_BEEP` 或 `ESP3D_UNLOCK_BEEP`（a14：解锁有自己的声音事件，此前它使用的是选择提示音）。锁定状态通过 `UIManager` 持久化保存。

---

### 连接感知的锁定系统

主屏幕通过 `UIManager` 管理两个独立的锁定层：

| 层 | 持久化 | 设置方 | 清除方 |
|---|:---:|---|---|
| **用户锁定**（`userSetLockState`） | 是（NVS） | 按下锁定按钮 | 按下锁定按钮 |
| **系统锁定**（`systemSetLockState`） | 否 | 断开连接事件 | 连接事件 |

只要任一层处于活动状态，`getLockState()` 就返回 `true`。

**在 `create()` 时：**
1. `locked_at_startup_` 从 NVS 捕获当前的用户锁定状态。
2. 如果 CNC 连接已经是 `"C"`（已连接），则立即清除系统锁定，并将用户锁定恢复为 `locked_at_startup_`。
3. 如果未连接，则系统锁定设为 `true`，并隐藏锁定按钮。

**在连接状态变化时**（`onConnectionStatusUpdate`）：

```
status == "C"  →  systemSetLockState(false)
               →  userSetLockState(locked_at_startup_)
               →  show lock button
               →  update button icon to current user lock state

status != "C"  →  hide lock button
               →  systemSetLockState(true)
```

`ESP3D_NO_CONNECTION_LOCK_FEATURE`（开发版构建标志）：强制 `is_connected = true`，因此锁定按钮始终显示，可以在没有实际 CNC 连接的情况下进行测试。系统锁定本身仍保持释放状态。

---

### `server_status` 值订阅

`onScreenCreated()` 通过 `esp3dXValues.subscribe()` 订阅 `ESP3DValuesIndex::server_status`。回调 `onConnectionStatusUpdate` 会在每次状态变化时触发：

| 值 | 含义 |
|---|---|
| `"C"` | 已连接到 CNC |
| `"T"` | 正在尝试（连接中） |
| `"U"` | 未知 |
| `"?"` | 已断开连接 / 连接丢失 |

该订阅会在 `prepareForDestruction()` 中通过 `esp3dXValues.unsubscribe()` 移除，此时任何 LVGL 对象尚未失效。完整的 `ESP3DValues` 订阅系统请参见 [values.md](values.md)。

---

### 覆盖层组件

两个覆盖层组件在 `main_screen_obj_instance->getContainer()` 内创建：

| 组件 | 类 | 失效模式 |
|---|---|---|
| `ConnectionStatusComponent` | `components/connection_status.h` | 降级：屏幕仍可使用，省略覆盖层 |
| `FirmwareStatusComponent` | `components/firmware_status.h` | 降级：屏幕仍可使用，省略覆盖层 |

两个组件都把 `prepareForDestruction` 作为回调接收，这样它们可以在自己的事件处理器中发起返回 `ESP3DScreenType::main` 的屏幕切换，而无需持有指向屏幕命名空间的裸指针。参见 [ui_components.md](ui_components.md)。

`onScreenDestroy` 中的销毁顺序：
1. 最先删除 `connection_status_component`。
2. 第二个删除 `firmware_status_component`。
3. 屏幕从 `UIManager` 注销。
4. 最后删除 `main_screen_obj_instance`。

---

### ActivityMonitoring

`ActivityMonitoring::setup()` 在 `create()` 内调用，而不是在启动画面中调用。这是有意为之：活动监控不能在主屏幕就绪之前启动，因为它的空闲回调可能触发屏幕切换。参见 [activity_monitoring.md](activity_monitoring.md)。

---

### 模块级状态变量

```cpp
lv_timer_t *transition_timer;                    // created by cleanup_timer_cb
static lv_timer_t *cleanup_timer;                // created by ESP3D_TRANSITION_START
static bool is_prepared_for_destruction_;
static bool cleanup_executed_;
static ESP3DScreenType next_screen_target;
ConnectionStatusComponent *connection_status_component;
FirmwareStatusComponent   *firmware_status_component;
CircularMenuScreen        *main_screen_obj_instance;
static bool locked_at_startup_;                  // user lock state captured at create()
```

---

### 生命周期

```
mainScreen::create()
    │
    ├── ActivityMonitoring::setup()
    ├── ESP3D_TRANSITION_RESET(...)          reset transition state
    ├── locked_at_startup_ = userGetLockState()
    ├── [optional] systemSetLockState(true)  if not connected at creation
    ├── new (nothrow) CircularMenuScreen(...)  LVGL screen + menu
    ├── showMenu()
    ├── new (nothrow) ConnectionStatusComponent(...)  overlay (degraded on failure)
    ├── new (nothrow) FirmwareStatusComponent(...)    overlay (degraded on failure)
    ├── ui_manager.registerScreen(main, ...)
    ├── lv_obj_add_event_cb(..., LV_EVENT_DELETE, onScreenDestroy)
    └── onScreenCreated()
            ├── esp3dXValues.subscribe(server_status, onConnectionStatusUpdate)
            ├── sync lock state with current server_status
            ├── configure lock button visibility
            └── activateFirstAllowedSection()

--- user selects a menu section ---

onMenuSectionRelease(section_id, duration_ms)
    └── ESP3D_TRANSITION_START(cleanup_timer, ..., cleanup_timer_cb)

cleanup_timer_cb()  [0 ms — runs outside LVGL event context]
    └── ESP3D_CLEANUP_TIMER_BODY(...)
            ├── prepareForDestruction()
            │       ├── esp3dXValues.unsubscribe(server_status, ...)
            │       ├── connection_status_component->prepareForDestruction()
            │       ├── firmware_status_component->prepareForDestruction()
            │       └── screen->prepareForDestruction()
            └── lv_timer_create(transition_timer_cb, ESP3D_TRANSITION_SCREEN_DELAY_MS)

transition_timer_cb()  [ESP3D_TRANSITION_SCREEN_DELAY_MS later]
    └── createScreen(next_screen_target)

--- LVGL destroys the old screen object ---

onScreenDestroy(LV_EVENT_DELETE)
    ├── [emergency] prepareForDestruction() if not already called
    ├── delete connection_status_component
    ├── delete firmware_status_component
    ├── ui_manager.unregisterScreen(main)
    └── delete main_screen_obj_instance
```

---

### 分配安全性

`CircularMenuScreen`、`ConnectionStatusComponent` 和 `FirmwareStatusComponent` 都使用 `new (std::nothrow)` 在 `try/catch` 中分配。在 LVGL 任务上下文中，未被捕获的 `std::bad_alloc` 会调用 `std::terminate` 并使开发板重启。

- `CircularMenuScreen` 分配失败 → `create()` 提前返回；不会显示任何屏幕。
- 任一覆盖层分配失败 → 屏幕以降级模式继续运行；不会抛出异常。
- `ui_manager.registerScreen` 失败 → 抛出 `std::runtime_error`（致命错误；没有 UIManager 注册，屏幕无法工作）。

---

## 信息屏幕

### 文件

| 文件 | 命名空间 |
|---|---|
| `main/display/cnc/screens/information_screen.h` | `informationScreen` |
| `main/display/cnc/screens/information_screen.cpp` | `informationScreen` |

### 公共 API

```cpp
namespace informationScreen {
    void create();
}
```

---

### 基类

`GenericScreen` —— 基类，提供 LVGL 屏幕、全屏容器和虚拟按钮。没有旋转菜单组件。参见 [ui_core.md](ui_core.md)。

---

### 虚拟按钮

| 按钮索引 | 作用 | 图标 |
|:---:|---|---|
| 0（按钮 1） | 空 | — |
| 1（按钮 2） | 空 | — |
| 2（按钮 3） | 返回 → 回到 `main` | `back_b` |

`onBackButtonPress` 播放 `ESP3D_BACK_BEEP`。`onBackButtonRelease` 调用 `ESP3D_TRANSITION_START`，目标为 `ESP3DScreenType::main`（通过常量 `RETURN_SCREEN` 定义）。

---

### 内容行

该屏幕渲染 8 个左对齐标签，垂直堆叠，使用：

```cpp
const int line_height = ESP3D_MENU_LINE_HEIGHT - 1;
```

这 1 px 的缩减可防止最后一行（轴数）被容器底边裁切。

**行放置（a14）：** 每个标签都由 `placeInfoLine()` 放置：占满容器宽度（在布局时解析，因此会跟随容器的旋转），将原来的左侧偏移量（`ESP3D_BUTTON_VERTICAL_OFFSET`）作为左右内边距，最大高度为一行，并使用 `LV_LABEL_LONG_DOT`，这样过长的文本会以 `...` 结尾，而不是溢出屏幕（长文本模式需要有界高度，否则标签会换行）。

| 行 | 标签键 | 数据来源 | 回退值 |
|:---:|---|---|---|
| 0 | `version` | `ESP3D_X_VERSION`（编译期常量） | — |
| 1 | `target_firmware` | `ESP3DValuesIndex::fw_version` → `target_fw_info` | `ESP3D_TARGET_NAME` |
| 2 | `unit` | `ESP3DValuesIndex::current_unit`（`"1"` = 英寸，否则为 mm） | — |
| 3 | `communications` | `esp3dCommands.getOutputClient()`（switch + 编译期条件保护） | `"???"` |
| 4 | `board_name` | `ESP3DValuesIndex::board_name` → `target_fw_info` | `ESP3D_TARGET_NAME` |
| 5 | `ui_language` | `esp3dTranslationService.translate(ESP3DLabel::language)` | — |
| 6 | `lock_state` | `ui_manager.getLockState()` | — |
| 7 | `axis_count` | `ESP3DValuesIndex::axis_count` | — |

**目标固件（第 1 行）和开发板名称（第 4 行）** 使用相同的两级回退：主值 → `target_fw_info` → `ESP3D_TARGET_NAME`。当值为空或为 `"?"`（尚未从 CNC 控制器接收到）时触发回退。

所有标签文本都在 `create()` 时解析。屏幕是静态的——显示期间不会刷新数值。离开后再返回将显示最新数值。

---

### 通信模式映射

第 3 行由 `esp3dCommands.getOutputClient()` 构建，并受编译期保护条件控制：

| `ESP3DClientType` | 显示的字符串 | 保护条件 |
|---|---|---|
| `serial` | `ESP3DLabel::serial` | 始终 |
| `uart_ext` | `ESP3DLabel::external_module` | `#if ESP3D_UART_EXT_FEATURE` |
| `bt_serial` | `ESP3DLabel::bluetooth` | 始终 |
| `bt_ble` | `ESP3DLabel::bluetooth_ble` | 始终 |
| `socket_client` | `ESP3DLabel::socket_tcp` | `#if ESP3D_SOCKET_CLIENT_FEATURE` |
| `websocket_client` | `ESP3DLabel::wifi_websocket` | `#if ESP3D_WS_CLIENT_SERVICE_FEATURE` |
| 默认 | `"???"` | — |

有关 `getOutputClient()` 的实现，请参见 [esp3d_commands.md](esp3d_commands.md)。

---

### 生命周期

```
informationScreen::create()
    │
    ├── ESP3D_TRANSITION_RESET(...)
    ├── new (nothrow) GenericScreen(...)
    ├── showContainerFrame(true)
    ├── [create 8 lv_label objects with line_height stride]
    ├── ui_manager.registerScreen(information, ...)
    ├── lv_obj_add_event_cb(..., LV_EVENT_DELETE, onScreenDestroy)
    └── rotateContainer(ui_manager.getOrientationAngle())

--- back button release ---

onBackButtonRelease()
    └── ESP3D_TRANSITION_START(cleanup_timer, ..., RETURN_SCREEN=main)

cleanup_timer_cb()  [0 ms]
    └── prepareForDestruction()
            └── screen->prepareForDestruction()
        lv_timer_create(transition_timer_cb, ESP3D_TRANSITION_SCREEN_DELAY_MS)

transition_timer_cb()
    └── createScreen(ESP3DScreenType::main)

onScreenDestroy(LV_EVENT_DELETE)
    ├── [emergency] prepareForDestruction() if not already called
    ├── ui_manager.unregisterScreen(information)
    └── delete information_screen_obj_instance
```

`rotateContainer()` 在所有 LVGL 对象创建完成之后调用，因此方向变换会一次性应用到已完整构建的容器上。

---

### 分配安全

`GenericScreen` 实例使用 `new (std::nothrow)` 并配合显式的空值/有效性检查。失败时，`create()` 会删除部分构建的对象并提前返回（不抛出异常）。屏幕只是不显示。`registerScreen` 失败时会抛出 `std::runtime_error`。

---

## 共享的过渡模式

两个屏幕都实现了完全相同的两定时器协议：

```
button release  (runs inside LVGL event dispatch — nothing can be invalidated here)
    └── ESP3D_TRANSITION_START  →  creates cleanup_timer (0 ms)

cleanup_timer_cb  (next LVGL scheduler cycle — safe to invalidate objects)
    ├── prepareForDestruction()
    └── creates transition_timer (ESP3D_TRANSITION_SCREEN_DELAY_MS)

transition_timer_cb
    └── createScreen(next_screen_target)

LV_EVENT_DELETE  (LVGL tears down the old screen object)
    └── deallocate objects + unregister from UIManager
```

0 ms 清理定时器是必需的，因为 `prepareForDestruction()` 会使输入设备（`indev`）在当前 tick 中仍可能引用的 LVGL 对象失效。推迟到下一个 LVGL 周期可确保事件处理器在触及任何对象之前已经返回。

关键宏：

| 宏 | 用途 |
|---|---|
| `ESP3D_TRANSITION_RESET` | 在 `create()` 时将所有过渡状态零初始化 |
| `ESP3D_TRANSITION_START` | 防止重复启动；创建 `cleanup_timer` |
| `ESP3D_CLEANUP_TIMER_BODY` | 0 ms 定时器的主体；调用 `prepareForDestruction()`，然后创建 `transition_timer` |
| `ESP3D_TRANSITION_TIMER_BODY` | 延迟定时器的主体；调用 `createScreen()` |
| `ESP3D_PREPARE_DESTRUCTION_GUARD` | `prepareForDestruction()` 顶部的幂等性保护 |

---

## 相关文档

- [ui_core.md](ui_core.md) — `GenericScreen` 与 `CircularMenuScreen` 基类
- [ui_components.md](ui_components.md) — `ConnectionStatusComponent` 与 `FirmwareStatusComponent`
- [system_lifecycle_screens.md](system_lifecycle_screens.md) — 启动屏幕与启动顺序
- [settings_selection_screens.md](settings_selection_screens.md) — 设置屏幕（主菜单的第 0 节）
- [values.md](values.md) — `ESP3DValues` 订阅系统、`server_status` 索引
- [translations.md](translations.md) — `ESP3DLabel` 键与翻译服务
- [activity_monitoring.md](activity_monitoring.md) — 此处调用的 `ActivityMonitoring::setup()`
- [esp3d_commands.md](esp3d_commands.md) — 信息屏幕上使用的 `getOutputClient()`


## 设计文档（仓库）

- [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)
