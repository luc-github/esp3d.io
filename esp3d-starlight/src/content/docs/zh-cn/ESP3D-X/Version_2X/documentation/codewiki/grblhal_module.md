---
title: "grblHAL 模块"
---

# grblHAL 模块

## 概述

`grblhal_module` 是面向 **grblHAL CNC 固件**的专用 UI 集成层。它位于 `main/display/cnc/grblhal/` 目录下，提供所有专属于 grblHAL 的屏幕逻辑、组件和协议处理——这与 `cnc_shared` 中共享的 CNC 基础设施，或 `common_screens` 中与固件无关的屏幕有所不同。

grblHAL 是一款先进的实时 CNC 运动控制器，其部分功能需要专门的 UI 处理：
- 基于 grblHAL 专用实时字节（`0xA3`）和固件状态（`TOOL`）的**手动换刀协议**
- 通过 `$F` 实现的**扁平化 SD 卡文件列表**（递归、完整路径、无目录标记）
- **PASSIVE 连接模式**（`R` 状态），此时远程会话只有只读访问权限，因为控制令牌被另一个客户端持有
- 可通过 `$376` 配置的**扩展轴命名**（UVW 重命名方案）
- 通过状态报告中的 `|Pn:O` 实现的**探针断开检测**

本模块的结构与 `grbl_module` 和 `fluidnc_module` 保持一致，它们都在共享的 `cnc_shared` 基础设施和通用 UI 框架之上，实现各自固件专用的屏幕变体。

---

## 架构概述

```mermaid
graph TD
    subgraph grblhal_module["grblHAL 模块（main/display/cnc/grblhal/）"]
        Router["屏幕路由器\nesp3d_screen_type.cpp\ncreateScreen()"]
        ConnStatus["连接状态组件\ncomponents/connection_status.h"]
        ChangeTool["换刀屏幕\nscreens/change_tool_screen.cpp"]
        Files["文件屏幕\nscreens/files_screen.cpp"]
        Probe["探测屏幕\nscreens/probe_screen.cpp"]
    end

    subgraph shared["共享 CNC（cnc_shared）"]
        MainScr["main_screen"]
        JogScr["jog_screen"]
        StatusScr["status_screen"]
        MacrosScr["macros_screen"]
        SettingsScr["settings_screen / settings_list_screen"]
        InfoScr["information_screen"]
        FirmwareStatus["FirmwareStatusComponent"]
    end

    subgraph common["通用界面"]
        InputScr["input_screen"]
        MsgBox["message_box_screen"]
        SplashScr["splash_screen"]
    end

    subgraph platform["核心平台"]
        Values["ESP3DValues\n（事件总线）"]
        GCodeHandler["esp3d_gcode_handler_service\n（grblHAL 目标）"]
        UIManager["UIManager"]
    end

    Router -->|分发至| ChangeTool
    Router -->|分发至| Files
    Router -->|分发至| Probe
    Router -->|分发至| MainScr
    Router -->|分发至| JogScr
    Router -->|分发至| StatusScr
    Router -->|分发至| MacrosScr
    Router -->|分发至| SettingsScr

    ChangeTool --> ConnStatus
    ChangeTool --> FirmwareStatus
    Probe --> ConnStatus
    Probe --> FirmwareStatus

    ChangeTool -->|订阅| Values
    Files -->|订阅| Values
    Probe -->|订阅| Values

    ChangeTool -->|sendGcode| GCodeHandler
    Files -->|sendGcode| GCodeHandler
    Probe -->|sendGcode| GCodeHandler

    ConnStatus -->|读取| Values
    UIManager -->|调用| Router
```

---

## 模块组成

该模块由五个不同的子组件构成：

| 子模块 | 文件 | 职责 |
|---|---|---|
| [屏幕路由](#屏幕路由器) | `screens/esp3d_screen_type.cpp` | 所有屏幕类型的中央 `createScreen()` 分发器 |
| [连接状态](#连接状态组件) | `components/connection_status.h` | 可点击的连接指示器，支持 grblHAL 的 PASSIVE 状态 |
| [换刀屏幕](#换刀屏幕) | `screens/change_tool_screen.cpp` | M6 / M61Q 换刀，包含完整的 grblHAL 协议状态机 |
| [文件屏幕](#文件屏幕) | `screens/files_screen.cpp` | 使用 grblHAL 的扁平 `$F` 列表浏览 SD 卡 |
| [探测屏幕](#探测屏幕) | `screens/probe_screen.cpp` | 多步 G38.2 探测序列并应用偏移 |

---

## 屏幕导航流程

```mermaid
flowchart LR
    Main["主界面"] --> Jog["点动界面"]
    Main --> Status["状态界面"]
    Main --> Settings["设置界面"]
    Main --> Files["文件界面 ★"]
    Main --> Macros["宏界面"]

    Settings --> SettingsList["设置列表界面"]
    Settings --> Info["信息界面"]

    Status --> ChangeTool["换刀界面 ★"]
    Jog --> ChangeTool

    ChangeTool -->|探测提示| Probe["探测界面 ★"]
    Probe -->|返回结果| ChangeTool

    Files -->|运行文件| Status
    Files -->|确认/删除| MsgBox["message_box_screen"]
    MsgBox -->|返回| Files

    ChangeTool -->|数字输入| Input["input_screen"]
    Input -->|返回| ChangeTool

    Probe -->|数字输入| Input
    Input -->|返回| Probe

    style ChangeTool fill:#d4edda,stroke:#28a745
    style Files fill:#d4edda,stroke:#28a745
    style Probe fill:#d4edda,stroke:#28a745
```

> ★ = grblHAL 专用屏幕。所有其他屏幕均通过 `cnc_shared` 或 `common_screens` 共享。

---

## 屏幕路由器

**文件：** `main/display/cnc/grblhal/screens/esp3d_screen_type.cpp`  
**详细文档：** [grblhal_module_screen_router.md](grblhal_module_screen_router.md)

该模块唯一的 `createScreen(ESP3DScreenType)` 函数是 grblHAL 固件目标中所有屏幕切换的**唯一入口**。系统范围内所有基于定时器的切换回调都会调用它。

**关键行为：**
- 分派到 `mainScreen::create()`、`filesScreen::create()`、`probeScreen::create()`、`changeToolScreen::create()` 以及所有共享屏幕
- 根据构建标志有条件地编译传输方式专用屏幕（`scan_bt`、`wifi_scan`、`server_scan`、`output_selection`）
- 遇到未知屏幕类型时回退到 `mainScreen::create()`
- 处理 `connection_status` 屏幕，其返回目标预配置为 `ESP3DScreenType::settings`

---

## 连接状态组件

**文件：** `main/display/cnc/grblhal/components/connection_status.h`  
**详细文档：** [grblhal_module_connection_status.md](grblhal_module_connection_status.md)

`ConnectionStatusComponent` 是一个可点击的覆盖层控件，显示在所有 grblHAL CNC 屏幕上。它渲染一个连接图标，反映当前的传输方式与服务器状态，并在点击时导航到 `connection_status_screen`。

**grblHAL 专用的连接状态：**

| 状态字符 | 含义 |
|---|---|
| `?` | 未连接 / 未建立连接 |
| `A` | 认证失败 |
| `T` | 正在连接（传输方式或服务器握手进行中） |
| `C` | 已连接 —— 完全控制 |
| `R` | 已连接 —— **只读**（grblHAL PASSIVE：令牌被另一个客户端持有） |
| `.` | 无线电已关闭 |

`R`（PASSIVE）状态是 grblHAL 独有的：它表示当前有另一个客户端持有控制令牌，使手持控制器处于只读状态。grbl 和 fluidnc 变体中没有此状态。

```mermaid
stateDiagram-v2
    [*] --> Disconnected : 初始
    Disconnected --> Connecting : 传输开始
    Connecting --> Connected : 服务器确认
    Connecting --> AuthFailed : 凭据无效
    Connected --> ReadOnly : grblHAL 被动\n（令牌被其他客户端占用）
    ReadOnly --> Connected : 令牌已释放
    Connected --> Disconnected : 链路断开
    AuthFailed --> Disconnected : 重试
```

---

## 换刀屏幕

**文件：** `main/display/cnc/grblhal/screens/change_tool_screen.cpp`  
**详细文档：** [grblhal_module_change_tool.md](grblhal_module_change_tool.md)

换刀屏幕实现了 grblHAL 的**手动换刀协议**（`T<n> M6`）以及即时的**设置当前刀具**命令（`M61Q<n>`）。它提供了一个双项面板（模式切换 + 目标刀具选择器），以及一个会根据当前协议状态动态调整的虚拟三按钮栏。

### 换刀模式

| 模式 | 命令 | 说明 |
|---|---|---|
| **SET**（默认） | `M61Q<n>` | 在不产生运动的情况下设置当前刀具号（即时） |
| **CHANGE** | `$341` 然后 `T<n> M6` | 完整的 grblHAL 手动换刀流程：读取 `$341` 模式，机器移动到换刀位置，Tool 状态由处理器自动应答，用户安装刀具（在 `$341` 模式 1-2 下还需 `$TPW`），然后继续运行 |

### grblHAL 换刀协议状态机

```mermaid
stateDiagram-v2
    [*] --> IDLE
    IDLE --> CHECKING_MODE : $341 已发送\n（CHANGE 模式）
    IDLE --> SUCCESS : M61Q&#60;n&#62; 已发送\n（SET 模式）
    CHECKING_MODE --> MOVING_TO_CHANGE : $341 0-3 / 未知\nT&#60;n&#62; M6 已发送
    CHECKING_MODE --> FAILED : $341 = 4（M6 被忽略）
    MOVING_TO_CHANGE --> WAITING_USER : 固件进入 "TOOL" 状态\n（处理程序确认 0xA3）
    WAITING_USER --> PROBING : 用户请求 $TPW\n（刀具设置器探测，$341 1/2）
    WAITING_USER --> COMPLETING : 用户发送 ~（循环启动）
    PROBING --> WAITING_USER : $TPW 探测完成\n（重新进入 TOOL 状态）
    COMPLETING --> SUCCESS : 固件返回 IDLE

    MOVING_TO_CHANGE --> FAILED : 超时 / ALARM
    MOVING_TO_CHANGE --> CANCELLED : 用户取消
    PROBING --> FAILED : ALARM / 超时
    COMPLETING --> FAILED : 超时 / ALARM
    SUCCESS --> IDLE : 新循环
    FAILED --> IDLE : 复位
    CANCELLED --> IDLE : 复位
```

### 按状态划分的虚拟按钮布局

| 状态 | 按钮 0（左） | 按钮 1（中） | 按钮 2（右） |
|---|---|---|---|
| IDLE / SUCCESS / FAILED | OK（编码器导航） | START（若有效） | BACK |
| CHECKING_MODE / MOVING_TO_CHANGE | — | CANCEL | — |
| WAITING_USER | $TPW（探测，`$341` 1/2 或未知） | FINISH (~) | — |
| PROBING | — | CANCEL | — |
| COMPLETING | — | CANCEL | — |

取消 / 超时 / 报警：软复位（报警之后不复位），报警在未发送 `M61Q` 的情况下上报，随后一旦回到 Idle 状态就重新读取 `$G`，并且仅当刀具号发生变化时才发送 `M61Q<previous>`。参见 [grblhal_module_change_tool](grblhal_module_change_tool.md)。

在 `M61Q` 成功之后，会出现一个**探测提示**，询问用户是打开探测屏幕（在机器处于 Idle 状态时用 `G38.2` 进行工件 Z 轴触摸对刀——而不是 `$TPW`，后者仅在 Tool 状态下有效），还是跳过。导航到探测屏幕会设置 `probeScreen::setReturnScreen(change_tool)`，并在重新进入时通过 `handleProbeScreenReturn()` 消费该结果。

---

## 文件屏幕

**文件：** `main/display/cnc/grblhal/screens/files_screen.cpp`  
**详细文档：** [grblhal_module_files.md](grblhal_module_files.md)

文件屏幕提供了一个针对 grblHAL 平面文件列表协议定制的 SD 卡浏览器。与其他固件采用的逐目录查询不同，grblHAL 会在**单次 `$F` 响应中递归返回所有文件**，并带有完整的绝对路径。

### grblHAL SD 卡协议

| 命令 | 用途 |
|---|---|
| `$F` | 递归列出所有 CNC 文件（平面列表，无 `[DIR:]` 条目） |
| `$F=<path>` | 运行 / 执行文件 |
| `$FD=<path>` | 删除文件 |

grblHAL 中**不存在重命名命令**。4 位硬件开关的映射为：运行 / 宏 / 删除 / 运行（第 3 位重复运行而不是重命名）。

### 文件列表架构

```mermaid
flowchart TD
    A["$F 命令已发送"] --> B["grblHAL 流式传输扁平列表\n[FILE:/path/name.gcode|SIZE:n]"]
    B --> C["onFileEntryUpdate() 回调\n每接收到一行"]
    C --> D["process_listing_line()\n填充 all_files_ 主列表"]
    D --> E{"是否为结束标记？\n[FILE_LIST_END]"}
    E -->|否| C
    E -->|是| F["finalize_listing()\nbuild_current_view()"]
    F --> G["display_file_list()\n渲染 ListMenuScreen"]

    H["用户浏览目录"] --> I["get_parent_path() / append_to_path()"]
    I --> F

    J["看门狗定时器（1 秒间隔）"] -->|"10s 堵转"| K["超时：显示错误"]
```

**关键设计决策：**
- 扁平的 `all_files_` 主列表在每次扫描时构建一次，并在屏幕切换之间持续存在（可在消息框对话框中存活）
- 目录导航是**纯本地的** —— 无需按目录重新扫描
- `[FILE_LIST_END]` 哨兵值由 grblHAL 的 gcode 处理器在终止的 `ok` 响应上合成
- 内存保护：如果空闲堆内存低于 30 KB，则停止收集

### 文件操作模式（开关控制）

| 开关位置 | 操作 | 图标 |
|---|---|---|
| 0 | 运行文件（`$F=<path>`） | Drive |
| 1 | 切换宏标记（手持控制器侧） | Robot |
| 2 | 删除文件（`$FD=<path>`） | Trash |
| 3 | 再次运行文件（grblHAL 中不重命名） | Drive |

---

## 探测屏幕

**文件：** `main/display/cnc/grblhal/screens/probe_screen.cpp`  
**详细文档：** [grblhal_module_probe.md](grblhal_module_probe.md)

探测屏幕使用 grblHAL 支持的标准 G 代码命令执行 **4 步 CNC 探测序列**。它最多支持 6 个轴（X/Y/Z/A/B/C），轴名称可通过 grblHAL 的 `$376` 参数进行配置（UVW 重命名）。

### 探测序列状态机

```mermaid
stateDiagram-v2
    [*] --> IDLE : 界面打开
    IDLE --> PRE_CHECK : 用户按下 START
    PRE_CHECK --> SEEK : 固件确认 IDLE\n(? 查询响应)
    SEEK --> RETRACT : [PRB:...:1] 检测到接触
    SEEK --> FAILED : [PRB:...:0] 无接触 / 超时
    RETRACT --> FEED : 固件返回 IDLE
    FEED --> APPLY_OFFSET : [PRB:...:1] 精确接触
    FEED --> FAILED : [PRB:...:0] 无接触 / 超时
    APPLY_OFFSET --> SUCCESS : 固件返回 IDLE

    SEEK --> CANCELLED : 用户按下 STOP
    RETRACT --> CANCELLED : 用户按下 STOP
    FEED --> CANCELLED : 用户按下 STOP
    APPLY_OFFSET --> CANCELLED : 用户按下 STOP

    PRE_CHECK --> FAILED : 警报 / 错误状态
    SEEK --> FAILED : 警报
    RETRACT --> FAILED : 警报
    FEED --> FAILED : 警报
    APPLY_OFFSET --> FAILED : 警报

    SUCCESS --> IDLE : 新的探针
    FAILED --> IDLE : 重试
    CANCELLED --> IDLE : 重试
```

### 各步骤的 G 代码命令

| 步骤 | 发送的 G 代码 | 说明 |
|---|---|---|
| PRE_CHECK | `?`（实时字节） | 查询机器状态——必须为 IDLE 才能继续 |
| SEEK | `G91 G38.2 <axis><max_travel> F<feedrate>` | 快速第一遍探测 |
| RETRACT | `G91 G1 <axis><retract> F200` | 从接触点退回 |
| FEED | `G91 G38.2 <axis><max_travel> F<feedrate/2>` | 慢速精确的第二遍探测 |
| APPLY_OFFSET | `G10 L20 P0 <axis><offset>` | 设置工作坐标系原点 |

### 探测参数（每轴）

每个轴都维护自己可配置的探测参数，可通过 PanelComponent 进行编辑：

| 参数 | 标签 | 默认值（Z） | 说明 |
|---|---|---|---|
| Offset | `O:` | 10.0 mm | 接触后应用的刀具长度／表面偏移 |
| Max Travel | `T:` | −50.0 mm | 最大探测行程（负值表示 Z 轴向下） |
| Retract | `R:` | 3.0 mm | 第二遍探测前的退回距离 |
| Feed Rate | `F:` | 200 mm/min | 第一遍探测速度（第二遍 = F/2） |

### 多轴与开关行为

```mermaid
graph LR
    Switch["硬件开关\n（4 个位置）"] -->|位置 0| X["轴 X"]
    Switch -->|位置 1| Y["轴 Y"]
    Switch -->|位置 2| Z["轴 Z"]
    Switch -->|"位置 3（≤3 轴）"| Lock["用户锁定（切换）"]
    Switch -->|"位置 3（≥4 轴）"| ExtAxis["扩展轴\nA / B / C"]
    ExtAxis -->|btnAxe 轻触| NextAxis["循环 A → B → C → A"]
```

探针屏幕也可以从 [换刀屏幕](#换刀屏幕) 调用，作为 `M61Q` 换刀后探测流程的一部分。结果通过 `probeScreen::getResult()` / `setReturnScreen()` 回传。

---

## 关键依赖

```mermaid
graph LR
    grblhal_module --> cnc_shared["cnc_shared\n(主界面、点动、状态、宏、\n设置界面)"]
    grblhal_module --> common_screens["common_screens\n(input_screen、message_box、\nconnection_status_screen)"]
    grblhal_module --> ui_core["ui_core\n(UIManager、ThemeStyles、\nResources)"]
    grblhal_module --> values["ESP3DValues\n(可观察事件总线)"]
    grblhal_module --> gcode_target["CNC 固件集成\n(cnc_grblhal 目标：\nesp3d_gcode_handler_service)"]
    grblhal_module --> ui_components["ui_components\n(PanelComponent、\nGenericScreen、ListMenuScreen、\nVirtualButtonsComponent)"]
```

| 依赖项 | 用途 |
|---|---|
| `cnc_shared` | 共享的 CNC 屏幕（主界面、点动、状态、宏、设置） |
| `common_screens` | 模态对话框（输入、消息框）、网络扫描屏幕 |
| `ui_core` | UIManager、主题令牌、资源加载 |
| `ui_components` | PanelComponent、GenericScreen、ListMenuScreen |
| `CNC_Firmware_Integration / cnc_grblhal` | grblHAL gcode 处理器、PositionData、FirmwareMessage |
| `ESP3DValues` | 可观察的系统状态：firmware_status、parser_state、positions、probe_status、pin_states |
| `translations` | 所有界面文本的本地化字符串 |

---

## 与 grbl 和 FluidNC 模块的对比

| 功能特性 | grblHAL | grbl | FluidNC |
|---|---|---|---|
| 换刀协议 | `$341` + `T<n> M6` + 自动 `0xA3` 应答 + `$TPW` | — | `M6T<n>`（单条命令） |
| 设置当前刀具 | `M61Q<n>` | — | — |
| 文件列表 | `$F` 扁平（所有文件、完整路径） | `$F` 按目录 | 通过固件条目按目录 |
| 文件删除 | `$FD=<path>` | `$FD=<path>` | 固件命令 |
| 文件重命名 | ❌ 不支持 | ❌ 不支持 | ✅ 支持 |
| SD 结束标记 | `[FILE_LIST_END]`（合成） | 由固件驱动 | 由固件驱动 |
| PASSIVE / 只读模式 | ✅ `R` 状态 | ❌ | ❌ |
| 探针断开检测 | ✅ `\|Pn:O` 标志 | ❌ | ❌ |
| 轴 UVW 重命名（`$376`） | ✅ | ❌ | ❌ |

---

## 子模块文档

- [grblhal_module_screen_router.md](grblhal_module_screen_router.md) — 集中式屏幕创建分发器
- [grblhal_module_connection_status.md](grblhal_module_connection_status.md) — 带 PASSIVE 模式的连接状态组件
- [grblhal_module_change_tool.md](grblhal_module_change_tool.md) — M6/M61Q 换刀协议与状态机
- [grblhal_module_files.md](grblhal_module_files.md) — 使用扁平 `$F` 列表的 SD 卡文件浏览器
- [grblhal_module_probe.md](grblhal_module_probe.md) — G38.2 多步探测序列


## 设计文档（仓库）

- [grblhal](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/)
- [grblHAL_pendant_connection_flow](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/grblHAL_pendant_connection_flow.md)
