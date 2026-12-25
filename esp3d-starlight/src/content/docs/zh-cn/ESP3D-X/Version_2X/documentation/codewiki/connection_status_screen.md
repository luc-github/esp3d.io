---
title: "连接状态屏幕"
---

# 连接状态屏幕

## 简介

**连接状态屏幕**是一个全屏 LVGL 界面组件，可实时、交互式地展示当前活动的 CNC 传输链路——无论是 WiFi（STA）、蓝牙经典（SPP）、蓝牙 BLE（GATT）、串口/UART、USB 串口、TCP Socket 还是 WebSocket。当连接失败、卡住或需要手动管理时，用户就会进入这个诊断中心。

与嵌入在操作界面中的紧凑型 `ConnectionStatusComponent` 控件不同，这是一个*专用*的模态屏幕，它完整呈现连接的生命周期：带颜色编码的标题栏、协议详情、设备信息，以及会根据传输层上报的连接状态字符自适应变化的上下文操作按钮。

**源文件：**
- `main/display/screens/connection_status_screen.h`
- `main/display/screens/connection_status_screen.cpp`

---

## 架构概述

```mermaid
graph TD
    subgraph "UI 层 - LVGL / 核心 1"
        CSS["connectionStatusScreen\n（命名空间）"]
        GS["GenericScreen\n（基类）"]
        VBC["VirtualButtonsComponent\n（3 个按钮）"]
        IS["inputScreen\n（PIN / 密码输入）"]
    end

    subgraph "值系统"
        EV["ESP3DValues\n（可观察存储）"]
        CS_IDX["connection_status\n（传输层特征值）"]
        SS_IDX["server_status\n（服务器特征值）"]
        SOC_IDX["socket_server_status\n（可选）"]
    end

    subgraph "传输客户端 - 后台任务"
        WiFi["ESP3DWifiClient\n（WiFi STA）"]
        BTS["ESP3DBTSerialClient\n(BT Classic SPP)"]
        BTLE["ESP3DBTBleClient\n(BT BLE GATT)"]
        SER["ESP3DSerialClient\n(UART)"]
        SOC["ESP3DSocketClient\n(TCP)"]
        WSC["ESP3DWebsocketClient\n(WebSocket)"]
    end

    subgraph "UIManager"
        UM["UIManager\n（屏幕注册表）"]
    end

    CSS -->|"拥有"| GS
    GS -->|"拥有"| VBC
    CSS -->|"订阅"| CS_IDX
    CSS -->|"订阅"| SS_IDX
    CSS -->|"订阅（可选）"| SOC_IDX
    CS_IDX --> EV
    SS_IDX --> EV
    SOC_IDX --> EV
    EV -->|"回调\n（LVGL 任务）"| CSS
    CSS -->|注册| UM
    CSS -->|分派到| WiFi
    CSS -->|分派到| BTS
    CSS -->|分派到| BTLE
    CSS -->|分派到| SER
    CSS -->|分派到| SOC
    CSS -->|分派到| WSC
    CSS -->|"navigates to\n(on auth failure)"| IS
```

该屏幕遵循与 `firmware_status_screen` 相同的生命周期模式——模块级静态状态、基于定时器的状态切换、`prepareForDestruction()` 保护以及 UIManager 注册——因此已经熟悉该屏幕的开发者可以立即上手本屏幕。关于屏幕系统的总体描述，参见 [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)。

---

## 状态字符协议

连接模型为每个逻辑层使用单个 `char`，并通过 `ESP3DValues` 发布。关于完整的协议定义，参见 [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md)。

| 字符 | 含义 | 标题栏颜色令牌 |
|------|---------|-----------------------|
| `C`  | 已连接（传输层或服务器已完全建立） | `ESP3D_ACCENT_SELECT_COLOR`（绿色） |
| `R`  | 只读 / 被动（已连接但 CNC 控制受限） | `ESP3D_ACCENT_ACTION_COLOR`（橙色） |
| `T`  | 正在连接（进行中，显示加载动画） | `ESP3D_ACCENT_ACTIVE_COLOR`（蓝色） |
| `A`  | 认证失败（PIN / 密码错误） | `ESP3D_ACCENT_ACTION_COLOR`（橙色） |
| `.`  | 无线/传输关闭（未尝试连接） | `ESP3D_DISABLED_COLOR`（灰色） |
| `?`  | 未连接 / 未知 | `ESP3D_ACCENT_ALERT_COLOR`（红色） |

系统同时跟踪两个独立的状态索引：

- **`connection_status`** → `transport_char_`：*传输层*的状态（WiFi 关联、BT 链路、串口就绪）。
- **`server_status`** → `server_char_`：在该传输层之上的 *CNC 服务器*连接状态（TCP socket 对端、WebSocket 握手）。仅当输出客户端是 socket 或 WebSocket 客户端时才有意义。

**显示的**状态字符由 `computeDisplayChar()` 计算，它复用了内嵌的 `ConnectionStatusComponent::compute_display_state()` 中相同的逻辑：

```mermaid
flowchart LR
    A{transport_char_?}
    A -- "≠ 'C'" --> B["display = transport_char_"]
    A -- "== 'C'" --> C{server_char_?}
    C -- "'?'" --> D["display = 'T'\nWiFi 已启动，CNC 正在连接"]
    C -- "其他" --> E["display = server_char_"]
```

这样可以确保：当 WiFi 已连接但 TCP/WS 对端尚未响应时，屏幕正确显示“正在连接”（蓝色、加载动画），而不是仅凭传输层状态而具有误导性的“已连接”。

---

## 组件布局

```mermaid
graph TD
    Screen["lv_screen\n（全屏显示）"]
    Container["GenericScreen 容器\n（可旋转）"]
    TitleSection["标题栏\n（颜色：getStatusColor()）"]
    Icon["status_s 图标\n（标题左侧）"]
    TitleLabel["状态文本标签\n（已连接 / 连接中 / ...）"]
    ContentBox["内容区域\n（纵向 flex）"]
    TransportLabel["传输方式标签\n（Socket-TCP / 蓝牙 / 串口）"]
    NetworkLabel["WiFi：SSID 标签\n（仅 WiFi 模式，按颜色区分）"]
    DetailLabel["设备信息标签\n（主机：端口 / 蓝牙名称+MAC / 波特率）"]
    SocketLabel["Socket 服务器状态\n（仅 ESP3D_SOCKET_SERVER_FEATURE）"]
    Spinner["LVGL 加载动画\n（当 display == 'T' 时显示）"]
    VButtons["VirtualButtonsComponent\n（3 个按钮）"]

    Screen --> Container
    Container --> TitleSection
    TitleSection --> Icon
    TitleSection --> TitleLabel
    Container --> ContentBox
    ContentBox --> TransportLabel
    ContentBox --> NetworkLabel
    ContentBox --> DetailLabel
    ContentBox --> SocketLabel
    ContentBox --> Spinner
    Container --> VButtons
```

内容区域使用 LVGL 的 `LV_FLEX_FLOW_COLUMN` 并居中对齐。加载动画始终在列中创建，但在非连接状态时通过 `LV_OBJ_FLAG_HIDDEN` 隐藏，从而避免在回调中创建/删除对象带来的开销。

---

## 按钮布局与状态机

三个虚拟按钮的位置为**左 / 中 / 右**，其图标和启用状态会在每次订阅回调时通过 `updateButtonsForStatus()` 重新计算。

### 按钮 0 — 传输层操作（左）

控制*传输层*：WiFi 关联、BT 链路、串口打开/关闭。

```mermaid
stateDiagram-v2
    [*] --> Disconnected : transport_char_ == '?'
    [*] --> Connected : transport_char_ == 'C'
    [*] --> Connecting : transport_char_ == 'T'
    [*] --> AuthFailed : transport_char_ == 'A'

    Disconnected --> Connecting : 按下 → connect()
    Connected --> Disconnected : 按下 → disconnect()
    AuthFailed --> InputScreen : 按下 → 打开密码或 PIN 输入
    Connecting --> Connecting : 按钮已禁用 - 无法中止
```

**按传输方式划分的图标映射：**

| 传输方式 | `?` 状态 | `C` 状态 | `T` 状态 | `A` 状态 |
|-----------|-----------|-----------|-----------|-----------|
| WiFi STA | `wifi_s`（已启用） | `no_wifi_s` | `wifi_s`（已禁用） | `unlock_b` |
| BT Classic | `connect_bt_b` | `disconnect_bt_b` | `connect_bt_b`（已禁用） | `unlock_b` |
| BT BLE | `connect_bt_b` | `disconnect_bt_b` | `connect_bt_b`（已禁用） | `unlock_b` |
| 串口 / UART | `serial_m` | `disconnect_serial_m` | `serial_m`（已禁用） | — |
| UART Ext | `ext_module_m` | `disconnect_ext_module_m` | `ext_module_m`（已禁用） | — |

### 按钮 1 —— 服务器操作（居中）

仅在特定的构建配置中显示。其行为取决于已启用的功能标志：

- **WiFi + Socket Client 或 WebSocket Client**（`ESP3D_SOCKET_CLIENT_FEATURE` 或 `ESP3D_WS_CLIENT_SERVICE_FEATURE`）：控制与 CNC 主机的 TCP/WS 连接。当活动输出客户端不是基于 IP 的 CNC 客户端时隐藏。
- **串口 / UART（无 BT、无 WiFi socket）**：显示“刷新初始化命令”按钮，仅在传输方式已连接时可见。
- **BT 构建版本**：始终隐藏（BT 主机 = 服务器，单一连接层，没有单独的服务器控制）。
- **grblHAL、串口 / USB 输出 + MPG 模式**（`isMpgTokenControlAvailable()`，适用于任何构建版本，优先级高于刷新按钮）：手动 MPG 令牌控制（2026-12-02）。当手持控制器持有令牌时显示 `give_token_b`（`server_char_ == 'C'`）：按下 → `releaseMpgToken()` 发送 `0x8B`，grblHAL 报告 `|MPG:0`，手持控制器变为只读（`R`、`read_only_s`）且**不会**重新请求令牌，因此其他发送方（WebUI）获得控制权。在只读状态或令牌已归还时显示 `take_token_b`：按下 → `takeMpgToken()`，PASSIVE 状态机发送 `0x8B`。传输方式未连接时隐藏；服务器未就绪时 `take_token_b` 为禁用状态。左侧（串口断开）按钮在手持控制器持有令牌时也会归还令牌（在 `disconnect()` 之前执行 `onUserDisconnect()` + `writeRawNow(0x8B)`）。除非手持控制器处于 ACTIVE 且机器处于 `Idle` 或 `Alarm` 状态，否则释放会被拒绝（错误提示音）。该状态不会持久化：启动时手持控制器仍与之前一样获取令牌。参见 [grblHAL_pendant_connection_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/grblHAL_pendant_connection_flow.md) §4.5。
- **grblHAL 自动令牌流程**（2026-12-02）：在 `esp3d_mpg_idle_release` 秒内没有手持控制器命令之后，令牌也会自动归还（默认 30，0 = 永不），并由下一条手持控制器普通命令重新获取，该命令会被静默丢弃（`wasDiscardedForToken()`）；按钮仍保留用于手动控制。除非 `firmware_status` 为 Idle / Alarm，否则 `give_token_b` 处于禁用状态（`machineAllowsTokenRelease()`，该屏幕也会订阅 `firmware_status`）。参见 `docs/ux_flows/grblhal/grblHAL_pendant_connection_flow.md` §4.5。
- **grblHAL 只读显示**：当显示字符为 `R` 时标题图标为 `read_only_s`（在创建时以及在 `updateDisplayForStatus()` 中设置）；串口 / BT 详情标签（波特率、BT 地址）的颜色由 `linkDetailColor()` 决定：传输方式断开时为禁用色，已连接但非 `C` 时为警告色，变为 `C` 后为正常色。

```mermaid
stateDiagram-v2
    [*] --> WiFi_Down : transport_char_ ≠ 'C'
    [*] --> WiFi_Up : transport_char_ == 'C'

    WiFi_Down --> WiFi_Down : 显示 connect_telnet_b 但已禁用
    WiFi_Up --> CNC_Disconnected : server_char_ == '?'
    WiFi_Up --> CNC_Connected : server_char_ == 'C' or 'R' or 'T'
    WiFi_Up --> CNC_AuthFailed : server_char_ == 'A'

    CNC_Disconnected --> CNC_Connected : 按下 → socketClient.connect()
    CNC_Connected --> CNC_Disconnected : 按下 → socketClient.disconnect()
    CNC_AuthFailed --> InputScreen : 按下 → 输入凭据
```

**a14 的变更（IP CNC 客户端构建）：**

- **未保存服务器时：** 按下服务器按钮（或在 WiFi 配置流程中连接 WiFi，`open_server_scan_when_connected`）会打开[服务器扫描屏幕](network_scan_screens.md)，而不是尝试连接到一个不存在的地址。
- **客户端运行中与已停止：** 仅凭 `server_status` 无法区分“正在重试”和“被用户停止”（在 TCP 链路建立之前，两者都报告 `?`），因此该屏幕还会检查 IP CNC 客户端任务是否存活。运行中涵盖已连接、只读和正在重试三种状态；被用户停止的客户端显示为未连接，而不是正在连接。按下之后，按钮状态会根据客户端状态刷新，因为 `server_status` 可能不会变化。
- **回退到服务器扫描：** 当屏幕显示客户端正在尝试连接其服务器时，会启动一个一次性定时器（`SERVER_AUTO_CONNECT_TIMEOUT_MS` = 20 秒：一次 TCP 尝试可能耗时 10 秒 + 5 秒重试延迟）；一旦服务器连接成功或客户端停止，该定时器即被取消。超时后打开服务器扫描，以便用户确认或选择其他服务器（客户端会在后台继续重试）。
- **WiFi 配置流程：** 当修改 SSID 后 WiFi 连接成功时（该操作会阻止 CNC 自动重连），若未保存服务器，屏幕会打开服务器扫描；否则连接到已保存的服务器，并采用相同的回退机制。

### 按钮 2 — 返回（右）

始终存在且始终启用。它会触发标准的 `cleanup_timer → transition_timer` 链，安全地销毁本屏幕并导航到 `config.return_screen`（通常是 `ESP3DScreenType::main`）。

### 屏幕显示内容（a14）

该屏幕只涉及 **CNC 链路**：

- WiFi 行仅在 WiFi 承载 CNC 链路（socket / WebSocket 客户端输出）时显示并更新，与无线模式无关（在 `wifi_ap_config` 回退模式下，用户仍需要看到 WiFi 状态以便修复它）。使用串口 / UART Ext 输出时，WiFi（远程 / 调试 telnet）保持不可见。
- socket（telnet）服务器状态标签仅在 WiFi STA 且使用 WiFi CNC 客户端输出时显示。
- 当设置了 `UART_EXT_SAME_AS_SERIAL` 时，UART Ext 使用串口波特率设置。
- 打开 BT 扫描屏幕的过程包裹在 `try` / `catch` 中；屏幕通过 `registerScreen(type, screen, prepareForDestruction)` 注册。

---

## 订阅数据流

```mermaid
sequenceDiagram
    participant Transport as 传输任务（Core 0）
    participant Values as ESP3DValues
    participant LVGL as LVGL 任务（Core 1）
    participant Screen as connectionStatusScreen

    Transport->>Values: set_value(connection_status, "C")
    Values->>Values: 将更新加入队列
    LVGL->>Values: handle() - 每个 LVGL tick 都会调用
    Values->>Screen: onConnectionStatusUpdate(connection_status, "C")
    Screen->>Screen: transport_char_ = 'C'
    Screen->>Screen: updateDisplayForStatus()
    Screen->>Screen: updateButtonsForStatus()
    Screen->>LVGL: lv_label_set_text(title_label_, "Connected")
    Screen->>LVGL: lv_obj_set_style_bg_color(title_section_, green)
    Screen->>LVGL: lv_obj_add_flag(spinner_, LV_OBJ_FLAG_HIDDEN)
    Screen->>LVGL: vb->update_button(0, &no_wifi_s, true)
```

> **线程安全**：所有 `lv_obj_*` 调用都发生在 LVGL 任务（Core 1）上，因为 `ESP3DValues::handle()` 由 LVGL tick 定时器调用，而订阅回调是从 `handle()` 中同步调用的。Core 0 上的传输任务只调用 `set_value()`，它把更新放入线程安全的环形缓冲区，不会触碰 LVGL 对象。

---

## 屏幕生命周期

```mermaid
flowchart TD
    A["connectionStatusScreen::create(config)"] --> B["重置过渡状态\nESP3D_TRANSITION_RESET 宏"]
    B --> C["读取初始的 transport_char_ 和 server_char_\n来自 ESP3DValues::get_value()"]
    C --> D["配置 3 个 virtual_button_conf_t 条目"]
    D --> E["new GenericScreen - 不抛出异常"]
    E --> F["构建 LVGL 部件树\n标题栏、内容框、标签、加载指示器"]
    F --> G["updateButtonsForStatus()"]
    G --> H["subscribe(connection_status)\nsubscribe(server_status)\nsubscribe(socket_server_status) - 可选"]
    H --> I["UIManager::registerScreen()"]
    I --> J["绑定 LV_EVENT_DELETE → onScreenDestroy"]
    J --> K["屏幕已激活 - 接收实时更新"]

    K --> L{用户按下返回}
    L --> M["on_back_release()"]
    M --> N["cleanup_timer_cb\nESP3D_CLEANUP_TIMER_BODY"]
    N --> O["prepareForDestruction()\n取消所有订阅\nscreen_instance_->prepareForDestruction()\n将所有 UI 指针置空"]
    O --> P["transition_timer_cb 在\nESP3D_TRANSITION_SCREEN_DELAY_MS 之后触发"]
    P --> Q["createScreen(return_screen)"]
    Q --> R["LV_EVENT_DELETE → onScreenDestroy\nUIManager::unregisterScreen()\ndelete screen_instance_"]
```

`prepareForDestruction()` 保护（`is_prepared_for_destruction_` + `cleanup_executed_`）可防止定时器回调与 `onScreenDestroy` 快速连续触发时重复取消订阅——这在 LVGL 事件模型的快速切换过程中是一个真实存在的风险。该模式在 [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) 中有详细描述。

---

## 认证流程

### WiFi 认证失败（`transport_char_ == 'A'`）

用户在传输状态为 `'A'` 时按下了 Btn 0。屏幕以字母数字（密码）模式打开 `inputScreen`，并在完成后返回 `wifi_scan`。

```mermaid
sequenceDiagram
    participant User
    participant Screen as connectionStatusScreen
    participant IS as inputScreen（密码）
    participant Network as ESP3DNetwork

    User->>Screen: 按下 Btn 0（unlock_b 图标）
    Screen->>Screen: on_transport_release()
    Screen->>Screen: 从 NVS 读取已存储的 sta_password
    Screen->>IS: inputScreen::create(data)\nkeyboard=Alphanumeric, return=wifi_scan
    User->>IS: 输入新密码 → OK
    IS->>Network: writeString(sta_password, new_pwd)
    IS->>Network: setModeAsync(wifi_sta)
    Network-->>Screen: connection_status → 'T'，然后是 'C' 或 'A'
```

### 蓝牙 PIN / BLE 通行码失败（`transport_char_ == 'A'`）

`openBTPinInput()` 辅助函数会根据当前活动的输出客户端选择正确的 PIN 长度（BT Classic HC-06 为 4 位数字，BLE 通行码为 6 位数字）以及 NVS 设置索引。传入 `allow_empty=true` 允许使用空 PIN，即表示不进行认证（SEC_NONE）。

```mermaid
sequenceDiagram
    participant User
    participant Screen as connectionStatusScreen
    participant IS as inputScreen（PIN）
    participant BT as BTSerialClient 或 BTBleClient

    User->>Screen: 按下 Btn 0（unlock_b 图标）
    Screen->>Screen: openBTPinInput()
    Screen->>IS: show_pin_input(return_screen, title, stored_pin, ...)\nallow_empty=true 用于无验证模式
    User->>IS: 输入 PIN 或密码 → OK
    IS->>BT: writeString(pin_setting, new_pin)
    IS->>BT: clearBondedDevices()
    IS->>BT: connect()
    BT-->>Screen: connection_status → 'T'，随后为 'C' 或 'A'
```

有关 PIN 和字母数字键盘模式的详细信息，请参阅 [Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md)。

---

## 与 ConnectionStatusComponent 的关系

紧凑的 `ConnectionStatusComponent`（针对每种 CNC 固件变体分别在 `main/display/cnc/fluidnc/components/`、`main/display/cnc/grbl/components/` 和 `main/display/cnc/grblhal/components/` 中定义）是一个**轻量级可嵌入小部件**，显示在操作界面内（状态界面、点动界面、探测界面）。

| 方面 | `ConnectionStatusComponent` | `connectionStatusScreen` |
|--------|---------------------------|--------------------------|
| 类型 | 内联小部件（图标 + 加载指示器） | 全屏模态框 |
| 用途 | 被动状态指示器 | 交互式诊断与操作中心 |
| 按钮 | 无 —— 点击可打开此界面 | 3 个自适应操作按钮 |
| 导航 | 点击 → 打开 `connection_status` 界面 | 返回按钮 → 返回 `return_screen` |
| 跟踪的状态 | `transport_char_` + `server_char_` | `transport_char_` + `server_char_` |
| 显示逻辑 | `compute_display_state()` | `computeDisplayChar()`（逻辑相同） |
| 认证重试 | 不可用 | 完整的 PIN / 密码重新输入流程 |

当用户点击 `ConnectionStatusComponent` 图标时，定时器会触发 `createScreen(ESP3DScreenType::connection_status)`，并将父界面设置为 `return_screen`，从而显示这个全屏视图。

```mermaid
graph LR
    CSC["ConnectionStatusComponent\n（内嵌小部件）"] -- "点击 → 定时器" --> SCREEN["connectionStatusScreen\n（本模块）"]
    SCREEN -- "返回按钮" --> PARENT["父级 CNC 屏幕\n主界面 / 状态 / 点动"]
```

## 构建期功能开关

该屏幕根据已启用的传输功能进行条件编译。只有已启用的功能才会贡献代码：

| 预处理符号 | 对本屏幕的影响 |
|---------------------|-----------------------|
| `ESP3D_WIFI_FEATURE` | 启用 WiFi 传输按钮、网络标签（`WiFi: SSID`）、`esp_wifi_sta_get_ap_info()` |
| `ESP3D_BT_SERIAL_FEATURE` | 启用 BT Classic 的连接 / 断开 / PIN 码流程 |
| `ESP3D_BT_BLE_FEATURE` | 启用 BLE 的连接 / 断开 / 配对码流程 |
| `ESP3D_SOCKET_CLIENT_FEATURE` | 启用用于 TCP socket CNC 连接的中间按钮 |
| `ESP3D_WS_CLIENT_SERVICE_FEATURE` | 启用用于 WebSocket CNC 连接的中间按钮 |
| `ESP3D_UART_EXT_FEATURE` | 启用外部 UART 模块的连接 / 断开 |
| `ESP3D_SOCKET_SERVER_FEATURE` | 增加 `socket_label_`，显示本地 socket 服务器状态（仅 WiFi STA） |

> **互斥**：`ESP3D_SOCKET_CLIENT_FEATURE` 与 `ESP3D_BT_SERIAL_FEATURE` / `ESP3D_BT_BLE_FEATURE` 在构建层面互斥，由 `cmake/sanity_check.cmake` 强制执行。中间按钮的逻辑体现了这一点：BT 构建始终隐藏 Btn 1；WiFi + Socket 构建仅在活动的输出客户端为 IP 客户端时显示它。完整的兼容性矩阵请参见 [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md)。

---

## 关键设计决策与约束

### 禁止在后台任务中访问 LVGL 对象

所有 `lv_obj_*` 调用（标签文本、颜色、可见性、加载指示器）都只在订阅回调和按钮释放回调中执行，而这两者都运行在 **LVGL 任务（Core 1）** 上。Core 0 上的传输任务只调用 `ESP3DValues::set_value()`，它把更新放入一个线程安全的环形缓冲区，而不触碰 LVGL 对象。这是本项目中所有 UI 更新必须遵循的模式 —— 参见 `CLAUDE.md` 中的 LVGL 约束章节。

### 导航前调用 `prepareForDestruction()`

任何创建新屏幕的代码路径（返回键按下、PIN 码输入进入、WiFi 扫描跳转）都必须先调用 `prepareForDestruction()`，或者把它作为 `prepare_current_screen_destruction` 回调提供。这会在 LVGL 对象树开始被拆除之前取消订阅所有值回调，防止在切换延迟期间回调在被部分销毁的控件树上触发。

### `std::nothrow` 分配

`GenericScreen` 使用 `new (std::nothrow)` 分配，以避免在 LVGL 上下文中出现未捕获的异常。LVGL 回调中的未捕获异常会导致开发板复位。分配失败时会记录堆诊断信息并提前返回，保持现有屏幕不变。

### I4 图标图像 —— 不做重着色

标题栏中的 `status_s` 图标使用 LVGL 9.2 的 I4（4 位索引）图像格式。对索引图像应用带 `LV_OPA_COVER` 的 `image_recolor` 会静默丢弃像素 alpha 通道，导致图标不可见。调色板已预先烘焙为接近白色的像素，可在所有标题栏背景色上正确渲染，无需运行时重着色。

### 加载指示器始终位于 Flex 列中

加载指示器在屏幕创建时创建一次，并插入到内容的 flex 列中。它根据 `computeDisplayChar() == 'T'` 通过 `LV_OBJ_FLAG_HIDDEN` 显示或隐藏。这样可以避免在每次状态变化都会触发的订阅回调中产生 LVGL 对象的创建和销毁开销。

### 颜色编码标签（WiFi + Socket 模式）

在 WiFi + socket/WebSocket 构建中，网络标签和设备信息标签使用三级颜色编码，并在每次状态回调时更新：

- **灰色**（`ESP3D_DISABLED_COLOR`）：WiFi 未关联 —— CNC 主机不可达。
- **橙色**（`ESP3D_INDICATOR_WARNING_COLOR`）：WiFi 已连接但 CNC 未连接。
- **正常文本颜色**（`ESP3D_SCREEN_BACKGROUND_TEXT_COLOR`）：两层均已连接。

---

## 相关文档

- [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) —— 屏幕系统概述、`GenericScreen` 基类、UIManager 屏幕注册表
- [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) —— 基于定时器的切换模式：`cleanup_timer`、`transition_timer`、`prepareForDestruction()` 保护
- [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) —— 完整的连接状态协议（`U`、`T`、`C`、`?`、`A`），各传输方式共用的初始化序列
- [Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) —— 用于认证重试流程的 `inputScreen` PIN / 密码输入模态框
- [ui_components.md](ui_components.md) —— `VirtualButtonsComponent`、`GenericScreen` 及其他共享 UI 构建模块
- [values.md](values.md) —— `ESP3DValues` 可观察存储、订阅 API、线程安全模型
- [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) —— WiFi / BT / socket 客户端的互斥规则、资源预算
