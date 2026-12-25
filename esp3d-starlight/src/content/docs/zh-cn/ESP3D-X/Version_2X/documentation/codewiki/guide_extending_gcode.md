---
title: "扩展 G 代码支持"
---

# 扩展 G 代码支持
相关源文件

- [docs/ux_flows/grblhal/grblHAL_pendant_connection_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/grblHAL_pendant_connection_flow.md?plain=1)
- [docs/ux_flows/grblhal/jog_screen.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/jog_screen.md?plain=1)
- [docs/ux_flows/grblhal/macros_screen.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/macros_screen.md?plain=1)
- [docs/ux_flows/grblhal/probe_screen.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/probe_screen.md?plain=1)
- [docs/ux_flows/grblhal/status_screen.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/status_screen.md?plain=1)
- [main/display/cnc/screens/firmware_status_screen.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/firmware_status_screen.cpp)
- [main/display/screens/update_screen.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/update_screen.cpp)
- [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h)
- [main/target/cnc/grblhal/esp3d_gcode_handler_service.h](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_gcode_handler_service.h)

目的：本文档指导开发者如何扩展 G 代码处理服务，以支持新的固件命令、解析额外的状态信息，并将自定义功能集成到 FluidNC/grblHAL 固件中。内容涵盖命令分类、状态解析、响应处理，以及与实时数值系统的集成。

关于 G 代码处理服务的整体架构和数值订阅系统，请参阅 [G-code Handler Service](UI_Framework_and_Screens.md) 和 [Real-time Value System](ui_core.md)。关于向系统添加新的实时数值，请参阅 [Adding Real-time Values](guide_adding_realtime_values.md)。

---

## 命令分类系统

G 代码处理服务将命令划分为若干类别，以确定恰当的处理方式、确认要求和传输协议。

### 命令类型枚举

系统在 [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#82-86](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L82-L86) 中定义了命令类型：

```
enum class ESP3DCommandType : int8_t {
    unknown = -1,
    normal = 0,
    realtime = 1
};
```

### 分类数组

在实现中，命令通过静态数组进行分类。例如，`screenCommands` 用于标识 UI 显示类命令（如 `M117`），这些命令会被转发到状态栏。

Sources: [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#82-86](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L82-L86)[main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#157](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L157-L157)

---

## 发送 G-code 命令

### sendGcode() 接口

发送 G-code 的主要方法是 `ESP3DGCodeHandlerService::sendGcode()`，定义于 [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#134-138](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L134-L138)

```
bool sendGcode(const char* data, 
               ESP3DClientType origin = ESP3DClientType::system,
               ESP3DRequest requestId = {.id = 0},
               ESP3DCommandType cmdType = ESP3DCommandType::unknown,
               ESP3DMessagePriority priority = ESP3DMessagePriority::normal);
```

### 命令流程图

此图展示了 `ESP3DGCodeHandlerService` 如何与 `ESP3DCommands` 和 `ESP3DClient` 实体交互，以分发 G-code。

标题: "G-code 分发流程"

```mermaid
flowchart TD
    A["sendGcode(data, origin, requestId, cmdType)"]
    B["cmdType？"]
    C["needsNewline = false"]
    D["needsNewline = (data#91;len-1#93; != '\n')"]
    E["isRealTimeCommand(data)"]
    F["esp3dCommands.canSendData()"]
    G["return false"]
    H["ESP3DClient::newMsg()"]
    I["needsNewline？"]
    J["tempBuffer = data + '\n'"]
    K["按原样使用数据"]
    L["setDataContent()"]
    M["设置 request_id、type"]
    N["esp3dCommands.dispatch()"]
    O["return result"]
    A --> B
    B --> C
    B --> D
    B --> E
    E --> C
    E --> D
    C --> F
    D --> F
    F --> G
    F --> H
    H --> I
    I --> J
    I --> K
    J --> L
    K --> L
    L --> M
    M --> N
    N --> O
```

### 实时命令与普通命令处理

系统支持标准的 GRBL 实时命令，这些命令在 [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#42-79](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L42-L79) 中以宏的形式定义：

- 核心命令：`GRBL_RT_STATUS_REPORT`（`?`）、`GRBL_RT_FEED_HOLD`（`!`）、`GRBL_RT_SOFT_RESET`（`0x18`）[main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#46-49](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L46-L49)
- 覆盖：进给（`0x90`-`0x94`）、快速移动（`0x95`-`0x97`）和主轴（`0x99`-`0x9E`）[main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#57-74](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L57-L74)

Sources: [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#42-86](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L42-L86)[main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#134-138](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L134-L138)

---

## 扩展状态解析

### 状态消息格式

FluidNC 和 grblHAL 的状态报告遵循 `<State|Field1:Value1|Field2:Value2|...>` 模式。解析器提取各字段，并将其分发到 values 系统。

### 状态处理架构

标题: "固件状态解析架构"

```mermaid
flowchart TD
    A["processStatus(data)"]
    B["isStatus(data)"]
    C["return false"]
    D["提取固件状态（位于 '<' 和 '|' 之间）"]
    E["esp3dTftValues.set_value (firmware_status)"]
    F["解析 MPos、WPos、WCO"]
    G["是否存在 WCO？"]
    H["从 esp3dTftValues 加载已存储的 WCO"]
    I["存储 WCO 值"]
    J["计算缺失的位置 WPos = MPos - WCO"]
    K["将位置分发给 position_wx/wy/wz/wa/wb/wc"]
    L["提取进给速度（FS 或 F）"]
    M["提取主轴转速（FS 或 S）"]
    N["提取倍率（Ov）"]
    O["提取引脚状态（Pn）"]
    P["提取缓冲区信息（Bf）"]
    Q["提取作业进度（SD）"]
    R["return true"]
    A --> B
    B --> C
    B --> D
    D --> E
    E --> F
    F --> G
    G --> H
    G --> I
    H --> J
    I --> J
    J --> K
    K --> L
    L --> M
    M --> N
    N --> O
    O --> P
    P --> Q
    Q --> R
```

### grblHAL 专用扩展

对于 grblHAL，该处理器实现了一个 MPG 状态机来管理控制令牌 [main/target/cnc/grblhal/esp3d_gcode_handler_service.h#104-109](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_gcode_handler_service.h#L104-L109)：

- `DISCONNECTED`：无传输连接。
- `UNKNOWN`：传输已连接，MPG 状态尚未确定。
- `PASSIVE`：已连接，只读（令牌被另一个发送方持有）。
- `ACTIVE`：已连接，完全控制（令牌由该手持控制器持有）。

它使用特定的实时命令（如 `GRBLHAL_RT_MPG_MODE_TOGGLE`（`0x8B`））来获取令牌 [main/target/cnc/grblhal/esp3d_gcode_handler_service.h#86](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_gcode_handler_service.h#L86-L86)

Sources: [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#149](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L149-L149)[main/target/cnc/grblhal/esp3d_gcode_handler_service.h#104-109](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_gcode_handler_service.h#L104-L109)

---

## 处理新的响应类型

### 命令处理流程

主分发器 `processCommand()` 根据前缀路由传入的固件响应 [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#149](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L149-L149)：

Title: "响应分发流程"

```mermaid
flowchart LR
    A["processCommand(data)"]
    B["响应类型？"]
    C["return true（已确认）"]
    D["isStatus(data)"]
    E["processStatus(data)"]
    F["固件标识"]
    G["set connection_status = 'C'"]
    H["解析错误代码"]
    I["通过 fluidnc_error_text(N) 查找文本"]
    J["解析报警代码"]
    K["通过 fluidnc_alarm_text(N) 查找文本"]
    Q["解析器状态"]
    R["提取模态命令"]
    S["设置 parser_state 值"]
    T["错误消息"]
    U["addMessageToHistory(ERR)"]
    W["信息消息"]
    X["addMessageToHistory(INFO)"]
    A --> B
    B --> C
    B --> D
    D --> E
    B --> F
    F --> G
    B --> H
    H --> I
    B --> J
    J --> K
    B --> Q
    Q --> R
    R --> S
    B --> T
    T --> U
    B --> W
    W --> X
```

Sources: [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#149](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L149-L149)

---

## 消息历史系统

### 架构

消息历史系统在 [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#102-114](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L102-L114) 中为固件消息（`MSG:ERR` 和 `MSG:INFO`）提供了一个环形缓冲区：

Title: "消息历史结构"

```mermaid
classDiagram
    class FirmwareMessageType {
        <<enumeration>>
        INFO = 0
        ERR = 1
    }
    class FirmwareMessage {
        +FirmwareMessageType type
        +string content
    }
    class ESP3DGCodeHandlerService {
        -deque<FirmwareMessage> _message_history
        -MAX_FIRMWARE_MESSAGE_HISTORY = 30
        +addMessageToHistory(type, content)
        +getMessageHistory() : deque<FirmwareMessage>
    }
    ESP3DGCodeHandlerService --> FirmwareMessage
    FirmwareMessage --> FirmwareMessageType
```

### 使用消息历史

`FirmwareStatusScreen` 订阅消息历史更新，以刷新界面中的消息列表 [main/display/cnc/screens/firmware_status_screen.cpp#77](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/firmware_status_screen.cpp#L77-L77) 它使用 `refreshMessageList()` 从 `esp3dGcodeHandler` 的历史缓冲区中拉取数据 [main/display/cnc/screens/firmware_status_screen.cpp#80](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/firmware_status_screen.cpp#L80-L80)

Sources: [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#102-114](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L102-L114)[main/display/cnc/screens/firmware_status_screen.cpp#77-80](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/firmware_status_screen.cpp#L77-L80)

---

## 实用示例

### 示例：换刀状态机

换刀界面展示了带状态跟踪的复杂 G 代码集成：

1. IDLE：等待用户输入。
2. MOVING_TO_CHANGE：已发送命令 `M6T<num>`。
3. WAITING_USER：固件处于 `HOLD` 状态。
4. PROBING：用户已恢复运行；机器正在执行 ETS 探测。
5. SUCCESS/FAILED：操作的终止状态。

### 示例：提取解析器状态值

处理程序中的实用函数可以从 `$G` 解析器状态响应中提取特定的模态值。例如，`parseMCodes` 提取主轴/冷却液状态 [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#88-95](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L88-L95)

Sources: [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#88-95](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L88-L95)

---

## 总结清单

扩展 G-code 支持时：

- 分类命令类型：判断该命令是 `realtime`（立即执行，不带换行符）还是 `normal`[main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#82-86](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L82-L86)
- 扩展状态解析：更新 `processStatus` 以处理 `<...>` 状态报告中的新字段 [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#149](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L149-L149)
- 分发给 Values：使用 `esp3dTftValues.set_value()` 将解析后的数据传递到界面。
- 处理启动流程：如果新功能需要配置机器，则在 `sendStartupCommands()` 中添加初始化命令 [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#163](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L163-L163)

Sources: [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#82-163](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L82-L163)
