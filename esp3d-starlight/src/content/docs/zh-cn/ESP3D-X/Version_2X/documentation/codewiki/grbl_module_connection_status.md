---
title: "grbl_module_connection_status"
---

# grbl_module_connection_status

## 简介

`grbl_module_connection_status` 是 grbl 固件专用的**连接状态指示组件**。它是一个紧凑、可点击的 LVGL 组件，显示在 CNC 屏幕的右上角。该组件通过将两个独立的状态信号（传输层 + 服务器/应用层）合并为单个图标，反映手持控制器与 grbl CNC 控制器之间的实时连接状态，并在用户点击时打开完整的 [connection_status_screen](connection_status_screen.md)。

**源文件：** `main/display/cnc/grbl/components/connection_status.h`

---

## 架构概述

该组件位于 UI 层与响应式数值系统的交汇处。它拥有自己的 LVGL 对象，直接订阅 `ESP3DValues` 以获取实时更新，并将详细的连接管理委托给一个专用的全屏视图。

```mermaid
graph TD
    subgraph grbl_module["grbl_module（UI 框架与界面）"]
        CSS[ConnectionStatusComponent\ngrbl/components/connection_status.h]
        CFG[ConnectionStatusConfig]
    end

    subgraph host_screens["主机界面（grbl）"]
        JS[jog_screen]
        SS[status_screen]
        PS[probe_screen]
        CTS[change_tool_screen]
        FS[files_screen]
    end

    subgraph common_screens["通用界面"]
        CSScreen[connection_status_screen\ncommon/screens/]
    end

    subgraph values["核心 - ESP3DValues"]
        CV[connection_status\nESP3DValuesIndex]
        SV[server_status\nESP3DValuesIndex]
    end

    subgraph router["grbl_module_screen_router"]
        SR[esp3d_screen_type.cpp\ncreateScreen]
    end

    host_screens -->|"嵌入（父对象 lv_obj_t*）"| CSS
    CSS -->|订阅| CV
    CSS -->|订阅| SV
    CSS -->|点击 → 定时器 → createScreen| SR
    SR -->|创建| CSScreen
    CFG -->|"配置"| CSS
    CSScreen -->|读取相同的值| CV
    CSScreen -->|读取相同的值| SV
```

---

## 组件关系图

```mermaid
classDiagram
    class ConnectionStatusConfig {
        +lv_align_t align = LV_ALIGN_TOP_RIGHT
        +int32_t x_offset = 0
        +int32_t y_offset = 0
        +ESP3DScreenType return_screen = main
        +void (*prepare_parent_screen_destruction)()
    }

    class ConnectionStatusComponent {
        +ConnectionStatusComponent(parent, host_screen, config, angle)
        +~ConnectionStatusComponent()
        +updateOrientation(angle) void
        +updatePosition(align, x, y) void
        +updateConfig(config) void
        +prepareForDestruction() void
        +isValid() bool
        +get_x_position(use_orientation) int32_t$
        +get_y_position(use_orientation) int32_t$
        +get_alignment(use_orientation) lv_align_t$
        +getHostScreen() ESP3DScreenType$
        -img_ lv_obj_t*
        -spinner_ lv_obj_t*
        -click_container_ lv_obj_t*
        -press_circle_ lv_obj_t*
        -is_valid_ bool
        -is_connection_ok_ bool
        -orientation_ int32_t
        -config_ ConnectionStatusConfig
        -_transport_status_ char
        -_server_status_ char
        -compute_display_state() uint8_t
        -update_connection_status(state) void
        -on_status_update(idx, value, action) bool
        -static_on_status_update(idx, value, action) bool$
        -on_click_event(e) void$
        -open_status_screen_cb(timer) void$
        -host_screen_static_ ESP3DScreenType$
        -screen_timer_ lv_timer_t*$
        -pending_config_ ConnectionStatusConfig$
    }

    class ESP3DValues {
        +subscribe(index, callback) bool
        +unsubscribe(index, callback) bool
        +get_value(index) const char*
    }

    ConnectionStatusConfig "1" --> "1" ConnectionStatusComponent : 配置
    ConnectionStatusComponent --> ESP3DValues : 订阅\nconnection_status\nserver_status
```

---

## 连接状态参考

该组件跟踪两个相互独立的状态字符，二者均通过 `ESP3DValues` 提供：

| `ESP3DValuesIndex`   | 字符  | 含义                                        |
|----------------------|-----------|------------------------------------------------|
| `connection_status`  | `U`       | 未知 / 正在初始化                         |
| `connection_status`  | `T`       | 传输层正在连接（WiFi 关联、BT 配对…） |
| `connection_status`  | `C`       | 传输层已连接                            |
| `connection_status`  | `?`       | 传输层已断开 / 未配置        |
| `connection_status`  | `.`       | 无线电已关闭                                      |
| `server_status`      | `T`       | 服务器/应用程序握手进行中       |
| `server_status`      | `C`       | 服务器已连接 — 完整的 CNC 控制            |
| `server_status`      | `A`       | 身份验证失败                          |
| `server_status`      | `?`       | 服务器已断开                            |

私有方法 `compute_display_state()` 将这两个字符合并为一个 `uint8_t` 图标选择值，并传给 `update_connection_status()`。显示的状态遵循**最坏情况优先**原则：任一层出现非 `C` 状态，都会使指示器进入降级状态。只有当传输层和服务器**都**为 `C` 时，组件才显示完全连接的图标。

```mermaid
stateDiagram-v2
    direction LR

    [*] --> Unknown : init (_transport='?', _server='?')
    Unknown --> Connecting : transport 或 server = 'T'
    Connecting --> Connected : both = 'C'
    Connecting --> Disconnected : 超时 / 错误
    Connected --> Disconnected : transport 或 server ≠ 'C'
    Disconnected --> Connecting : 重连尝试
    Connected --> AuthFailed : server = 'A'
    AuthFailed --> Connecting : 重试
```

**`Connecting`（`T`）期间的视觉反馈：** `spinner_` LVGL 对象会被设为可见；在所有其他状态下它都会被隐藏。

---

## LVGL 对象层级

```mermaid
graph TD
    P["parent lv_obj_t*\n（屏幕容器）"]
    CC["click_container_\n（透明，可点击区域）"]
    IMG["img_\n（状态图标 - 随状态变化）"]
    SP["spinner_\n（动画弧线 - 显示 'T' 时可见）"]
    PC["press_circle_\n（按压波纹效果）"]

    P --> CC
    CC --> IMG
    CC --> SP
    CC --> PC
```

- `click_container_` 的尺寸与图标区域一致，并接收 `LV_EVENT_CLICKED` → 转发给 `on_click_event`。
- `img_` 显示组合状态图标（已连接 / 未连接 / 认证失败 / 无线电关闭）。
- `spinner_` 在 `T`（正在连接）状态下用动画弧线替换图标。
- `press_circle_` 提供触感式按压反馈。

---

## 数据流

```mermaid
sequenceDiagram
    participant FW as 固件 / 传输层
    participant EV as ESP3DValues
    participant CSC as ConnectionStatusComponent
    participant LVGL as LVGL（核心 1）
    participant User as 用户

    FW->>EV: set_value(connection_status, "T")
    EV->>CSC: static_on_status_update(connection_status, "T")
    CSC->>CSC: on_status_update() → _transport_status_='T'
    CSC->>CSC: compute_display_state()
    CSC->>LVGL: update_connection_status(state)\n→ 显示 spinner_，隐藏 img_

    FW->>EV: set_value(server_status, "C")
    EV->>CSC: static_on_status_update(server_status, "C")
    CSC->>CSC: on_status_update() → _server_status_='C'
    CSC->>CSC: compute_display_state()
    CSC->>LVGL: update_connection_status(state)\n→ 显示 img_（已连接图标），隐藏 spinner_

    User->>LVGL: 点击图标
    LVGL->>CSC: on_click_event(e)
    CSC->>LVGL: lv_timer_create(open_status_screen_cb)
    LVGL->>CSC: open_status_screen_cb(timer)
    CSC->>CSC: 宿主屏幕上的 prepareForDestruction()
    CSC->>LVGL: createScreen(connection_status)
```

**线程安全说明：** `static_on_status_update` 由 `ESP3DValues::handle()` 调用，该函数运行在 LVGL 任务（Core 1）上。因此回调内的所有后续 LVGL 调用都是安全的，无需额外的锁。基于定时器的屏幕切换（`open_status_screen_cb`）将屏幕创建推迟到下一个 LVGL tick —— 这与 [`docs/architecture/screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) 中规定的屏幕切换安全模式一致。

---

## 订阅生命周期

```mermaid
flowchart TD
    A["ConnectionStatusComponent()\n构造函数"] --> B["esp3dXValues.subscribe\n(connection_status, static_on_status_update)"]
    B --> C["esp3dXValues.subscribe\n(server_status, static_on_status_update)"]
    C --> D["部件存活 - 更新就地渲染"]
    D --> E{"用户点击 或\n屏幕即将关闭"}
    E -- "点击" --> F["on_click_event()\n→ lv_timer_create(open_status_screen_cb)"]
    F --> G["prepareForDestruction()\n宿主屏幕回调"]
    G --> H["open_status_screen_cb()\n→ createScreen(connection_status)"]
    E -- "屏幕销毁" --> I["prepareForDestruction()\n→ is_prepared_for_destruction_=true"]
    I --> J["~ConnectionStatusComponent()\n→ esp3dXValues.unsubscribe × 2"]
```

静态回调（`static_on_status_update`）通过静态指针 `host_screen_static_` 委托给实例方法 `on_status_update`。由于 `static_on_status_update` 被注册为订阅回调，即使在中间的屏幕切换之后它依然有效 —— `is_prepared_for_destruction_` 保护判断可防止对已销毁的控件执行操作。

---

## 公共 API 参考

### `ConnectionStatusConfig`

```cpp
struct ConnectionStatusConfig {
    lv_align_t align = LV_ALIGN_TOP_RIGHT;          // LVGL anchor point
    int32_t    x_offset = 0;                         // Horizontal offset from anchor
    int32_t    y_offset = 0;                         // Vertical offset from anchor
    ESP3DScreenType return_screen = ESP3DScreenType::main; // Screen to return to from detail view
    void (*prepare_parent_screen_destruction)(void) = nullptr; // Called before navigating away
};
```

| 字段 | 默认值 | 用途 |
|-------|---------|---------|
| `align` | `LV_ALIGN_TOP_RIGHT` | 组件的 LVGL 对齐锚点 |
| `x_offset` | `0` | 相对锚点的水平像素偏移 |
| `y_offset` | `0` | 相对锚点的垂直像素偏移 |
| `return_screen` | `ESP3DScreenType::main` | 关闭 `connection_status_screen` 后的返回目标 |
| `prepare_parent_screen_destruction` | `nullptr` | 可选钩子，在导航过程中宿主屏幕被销毁之前调用 |

### `ConnectionStatusComponent`

#### 构造函数

```cpp
ConnectionStatusComponent(lv_obj_t *parent,
                          ESP3DScreenType host_screen,
                          const ConnectionStatusConfig& config,
                          int32_t angle = 0);
```

| 参数 | 描述 |
|-----------|-------------|
| `parent` | 控件要挂载到的 LVGL 对象（通常是 `screen_instance_->getContainer()`） |
| `host_screen` | 标识调用方屏幕；存储在 `host_screen_static_` 中，供屏幕路由回调使用 |
| `config` | 定位与导航配置 |
| `angle` | 初始方向角度（0°、90°、180°、270°），来自 `ui_manager.getOrientationAngle()` |

#### 实例方法

| 方法 | 描述 |
|--------|-------------|
| `updateOrientation(angle)` | 在显示旋转变化后重新定位该控件 |
| `updatePosition(align, x, y)` | 将控件移动到新的 LVGL 锚点/偏移位置，无需重建对象 |
| `updateConfig(config)` | 替换已存储的配置（影响下一次点击导航） |
| `prepareForDestruction()` | 设置销毁保护标志；必须在宿主屏幕的 LVGL 对象被删除之前调用 |
| `isValid()` | 如果组件构造成功则返回 `true` |

#### 静态辅助方法

| 方法 | 描述 |
|--------|-------------|
| `get_x_position(use_orientation)` | 返回按方向调整后的标准 x 偏移 |
| `get_y_position(use_orientation)` | 返回按方向调整后的标准 y 偏移 |
| `get_alignment(use_orientation)` | 返回该方向对应的标准 LVGL 对齐方式 |
| `getHostScreen()` | 返回当前活动宿主屏幕的 `ESP3DScreenType` |

---

## 集成模式

grbl 模块中的宿主屏幕将该组件作为成员嵌入。典型的用法模式如下：

```cpp
// In screen creation (e.g., jog_screen, status_screen, probe_screen)
ConnectionStatusConfig css_cfg;
css_cfg.align         = ConnectionStatusComponent::get_alignment();
css_cfg.x_offset      = ConnectionStatusComponent::get_x_position();
css_cfg.y_offset      = ConnectionStatusComponent::get_y_position();
css_cfg.return_screen = ESP3DScreenType::jog;           // this screen
css_cfg.prepare_parent_screen_destruction = prepareForDestruction;  // host screen cleanup

connection_status_ = new ConnectionStatusComponent(
    container,
    ESP3DScreenType::jog,
    css_cfg,
    ui_manager.getOrientationAngle()
);

// In screen destruction
if (connection_status_) {
    connection_status_->prepareForDestruction();
    delete connection_status_;
    connection_status_ = nullptr;
}
```

该控件被嵌入到以下 grbl 屏幕中：

| 屏幕 | 连接状态对该屏幕的影响 |
|--------|-------------------------------------------|
| `jog_screen` | 切换 `systemSetLockState`；重连时轴显示延迟 1 秒 |
| `status_screen` | 切换 `systemSetLockState`；更新操作区状态 |
| `probe_screen` | 切换 `systemSetLockState`；触发轴数刷新 |
| `change_tool_screen` | 仅记录日志（无锁定效果） |
| `files_screen` | 用于任务启动的门控 |
| `main_screen` | 锁定按钮的可见性和状态由 `server_status` 驱动 |

---

## 点击时的屏幕导航

当用户点击该指示器时，组件会：

1. 播放选择提示音（`ESP3D_SELECTION_BEEP`）。
2. 创建一个一次性的 `lv_timer_t`（`screen_timer_`），将界面切换推迟到下一个 LVGL tick。
3. 在 `open_status_screen_cb` 中，调用 `prepare_parent_screen_destruction`（如果已设置），然后调用 `createScreen(ESP3DScreenType::connection_status)`。
4. grbl 屏幕路由器（`esp3d_screen_type.cpp::createScreen`）实例化 `connectionStatusScreen`，并设置 `return_screen = ESP3DScreenType::settings`。

```mermaid
flowchart LR
    AnyGrblScreen["任意 grbl CNC 界面\n(点动 / 状态 / 探测 / …)"] -->|"触碰指示"| DetailScreen["connection_status_screen\n(传输 + 服务器详情)"]
    DetailScreen -->|"返回按钮"| SettingsScreen["settings_screen\n(grbl 路由器默认值)"]
```

> **注意：** `ConnectionStatusScreenConfig` 中的 `return_screen` 由 grbl 屏幕路由器设置为 `ESP3DScreenType::settings`，会覆盖主机 `ConnectionStatusConfig` 中设置的任何 `return_screen`。这一点在 grbl、grblHAL 和 FluidNC 路由器中是一致的。

---

## 方向感知

该组件会为全部四种显示旋转方向调整自身位置。当 `use_orientation = true`（默认值）时，三个静态辅助函数（`get_alignment`、`get_x_position`、`get_y_position`）会在内部查询 `ui_manager.getOrientationAngle()`，因此调用者可以直接在屏幕创建过程中使用它们，而无需单独保存角度。传入 `false` 则返回标准的未旋转值（在需要重置为默认值时很有用）。

---

## a14 的变更

- **构造函数不抛出异常。** 调用者使用 `new (std::nothrow)` 并检查 `isValid()`；异常会到达 `std::terminate`。失败时构造函数会提前返回，并回滚它已经完成的动作（在 `ui_manager` 中注册组件、值订阅），而 `is_valid_` 只有在构造完全成功后才会被设置。析构函数随后会为部分构造的组件跳过 `prepareForDestruction()`。
- **`updateThemeColor()`** 会重新应用所有依赖主题的颜色：按下圆圈边框（`ESP3D_ACCENT_SELECT_COLOR`）、旋转指示弧（`ESP3D_ACCENT_ACTIVE_COLOR`）以及状态重新着色，这些都由缓存的传输层 / 服务器字符重新计算得出（`compute_display_state()`）。设置屏幕会在实时主题预览时以及主题被应用时调用它。
- 无线电层仅在无线电是 CNC 链路时才写入 `connection_status` / `server_status`（`ESP3DNetwork::radioIsCncLink()`，参见 [network.md](network.md)），因此当 CNC 链路使用串口、远程访问使用 WiFi 时，图标只跟随 CNC 传输层。

---

## 对应模块

对于其他受支持的固件目标，该组件具有结构上**完全相同**的对应模块。三者的接口、生命周期和状态机都是一致的：

| 模块 | 文件 | 固件 |
|--------|------|----------|
| `grbl_module_connection_status` *（本模块）* | `main/display/cnc/grbl/components/connection_status.h` | grbl |
| `fluidnc_module_connection_status` | `main/display/cnc/fluidnc/components/connection_status.h` | FluidNC |
| grblHAL（内嵌于 `grblhal_module`） | `main/display/cnc/grblhal/components/connection_status.h` | grblHAL |

固件相关的差异（如果有）都被隔离在 `.cpp` 实现文件中（而非头文件），具体体现在 `compute_display_state()` 以及 `update_connection_status()` 将状态映射到图标的方式上。

---

## 依赖

| 依赖 | 作用 |
|------------|------|
| `lvgl` | LVGL 界面渲染与事件系统 |
| [ESP3DValues](values.md) | 可观察值系统 —— 提供 `connection_status` 和 `server_status` 更新 |
| `screens/esp3d_screen_type.h` | 用于导航目标的 `ESP3DScreenType` 枚举 |
| [connection_status_screen](connection_status_screen.md) | 点击时打开的全屏详情视图 |
| [UIManager](ui_core.md) | 方向角度、样式应用、屏幕注册 |
| [grbl_module_screen_router](grbl_module_screen_router.md) | `createScreen()` —— 实例化 `connection_status_screen` |

---

## 关键约束

- **仅限 LVGL 线程。** 所有方法都必须从 LVGL 任务（Core 1）调用。订阅回调 `static_on_status_update` 已通过 `ESP3DValues::handle()` 保证在 Core 1 上运行。
- **不得阻塞。** 屏幕切换使用 `lv_timer_create` —— 绝不要在事件回调中直接调用 `createScreen`。
- **`prepareForDestruction()` 是必需的**，必须在删除组件之前，或在父屏幕的 LVGL 对象被释放之前调用，以防止订阅回调作用于悬空指针。
- **静态成员是每个固件目标全局唯一的。** 由于 `host_screen_static_`、`screen_timer_` 和 `pending_config_` 都是 `static`，每个固件模块同一时间只能有一个 `ConnectionStatusComponent` 实例处于活动状态。这一点由屏幕架构保证 —— 每个固件模块在任一时刻都只有一个活动屏幕。
