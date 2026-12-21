---
title: "擴充 G-code 支援"
---

# 擴充 G-code 支援
相關原始程式檔

- [docs/ux_flows/grblhal/grblHAL_pendant_connection_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/grblHAL_pendant_connection_flow.md?plain=1)
- [docs/ux_flows/grblhal/jog_screen.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/jog_screen.md?plain=1)
- [docs/ux_flows/grblhal/macros_screen.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/macros_screen.md?plain=1)
- [docs/ux_flows/grblhal/probe_screen.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/probe_screen.md?plain=1)
- [docs/ux_flows/grblhal/status_screen.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/status_screen.md?plain=1)
- [main/display/cnc/screens/firmware_status_screen.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/firmware_status_screen.cpp)
- [main/display/screens/update_screen.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/update_screen.cpp)
- [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h)
- [main/target/cnc/grblhal/esp3d_gcode_handler_service.h](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_gcode_handler_service.h)

目的：本文件引導開發者擴充 G-code 處理程式服務，以支援新的韌體命令、解析額外的狀態資訊，並與 FluidNC/grblHAL 韌體整合自訂功能。內容涵蓋命令分類、狀態解析、回應處理，以及與即時數值系統的整合。

若要進一步瞭解 G-code 處理程式的整體架構與數值訂閱系統，請參閱 [G-code 處理程式服務](UI_Framework_and_Screens.md)與[即時數值系統](ui_core.md)。若要將新的即時數值加入系統，請參閱[新增即時數值](guide_adding_realtime_values.md)。

---

## 命令分類系統

G-code 處理程式會將命令分類為數個類別，以決定適當的處理方式、確認（acknowledgment）需求以及傳輸協定。

### 命令類型列舉

系統在 [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#82-86](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L82-L86) 中定義了命令類型：

```
enum class ESP3DCommandType : int8_t {
    unknown = -1,
    normal = 0,
    realtime = 1
};
```

### 分類陣列

指令在實作中以靜態陣列進行分類。舉例來說,`screenCommands` 會識別出如 `M117` 這類 UI 顯示指令,這些指令會被轉傳到狀態列。

來源:[main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#82-86](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L82-L86)[main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#157](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L157-L157)

---

## 傳送 G-code 指令

### sendGcode() 介面

傳送 G-code 的主要方法為 `ESP3DGCodeHandlerService::sendGcode()`,定義於 [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#134-138](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L134-L138)

```
bool sendGcode(const char* data, 
               ESP3DClientType origin = ESP3DClientType::system,
               ESP3DRequest requestId = {.id = 0},
               ESP3DCommandType cmdType = ESP3DCommandType::unknown,
               ESP3DMessagePriority priority = ESP3DMessagePriority::normal);
```

### 指令流程圖

此圖說明 `ESP3DGCodeHandlerService` 如何與 `ESP3DCommands` 及 `ESP3DClient` 實體互動，以派送 G-code。

Title: "G-code 派送流程"

```mermaid
flowchart TD
    A["sendGcode(data, origin, requestId, cmdType)"]
    B["cmdType?"]
    C["needsNewline = false"]
    D["needsNewline = (data#91;len-1#93; != '\n')"]
    E["isRealTimeCommand(data)"]
    F["esp3dCommands.canSendData()"]
    G["return false"]
    H["ESP3DClient::newMsg()"]
    I["needsNewline?"]
    J["tempBuffer = data + '\n'"]
    K["直接使用資料"]
    L["setDataContent()"]
    M["設定 request_id、type"]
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

### 即時與一般指令處理

系統支援標準的 GRBL 即時指令，這些指令在 [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#42-79](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L42-L79) 中以巨集定義：

- 核心指令：`GRBL_RT_STATUS_REPORT`（`?`）、`GRBL_RT_FEED_HOLD`（`!`）、`GRBL_RT_SOFT_RESET`（`0x18`）[main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#46-49](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L46-L49)
- 覆寫指令：進給（`0x90`-`0x94`）、快速移動（`0x95`-`0x97`）與主軸（`0x99`-`0x9E`）[main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#57-74](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L57-L74)

來源：[main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#42-86](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L42-L86)[main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#134-138](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L134-L138)

---

## 擴充狀態解析

### 狀態訊息格式

FluidNC 與 grblHAL 的狀態回報遵循 `<State|Field1:Value1|Field2:Value2|...>` 的格式。解析器會取出各個欄位，並將其派送至數值（values）系統。

### 狀態處理架構

Title: "韌體狀態解析架構"

```mermaid
flowchart TD
    A["processStatus(data)"]
    B["isStatus(data)"]
    C["return false"]
    D["擷取韌體狀態（介於 '<' 與 '|' 之間）"]
    E["esp3dTftValues.set_value (firmware_status)"]
    F["解析 MPos、WPos、WCO"]
    G["是否存在 WCO？"]
    H["從 esp3dTftValues 載入儲存的 WCO"]
    I["儲存 WCO 數值"]
    J["計算缺少的位置 WPos = MPos - WCO"]
    K["將位置指派至 position_wx/wy/wz/wa/wb/wc"]
    L["擷取進給速率（FS 或 F）"]
    M["擷取主軸轉速（FS 或 S）"]
    N["擷取覆寫值（Ov）"]
    O["擷取引腳狀態（Pn）"]
    P["擷取緩衝區資訊（Bf）"]
    Q["擷取工作進度（SD）"]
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

### grblHAL 特定擴充功能

針對 grblHAL，處理程式實作了一個 MPG 狀態機來管理控制權杖 [main/target/cnc/grblhal/esp3d_gcode_handler_service.h#104-109](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_gcode_handler_service.h#L104-L109)：

- `DISCONNECTED`：沒有傳輸連線。
- `UNKNOWN`：傳輸已連線，但尚未判斷出 MPG 狀態。
- `PASSIVE`：已連線，唯讀（權杖由另一個發送端持有）。
- `ACTIVE`：已連線，擁有完整控制權（權杖由此手持裝置持有）。

它會使用特定的即時命令，例如 `GRBLHAL_RT_MPG_MODE_TOGGLE`（`0x8B`）來取得權杖 [main/target/cnc/grblhal/esp3d_gcode_handler_service.h#86](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_gcode_handler_service.h#L86-L86)

來源：[main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#149](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L149-L149)[main/target/cnc/grblhal/esp3d_gcode_handler_service.h#104-109](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_gcode_handler_service.h#L104-L109)

---

## 處理新的回應類型

### 命令處理流程

主派發器 `processCommand()` 會依據前綴，將傳入的韌體回應路由到對應的處理邏輯 [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#149](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L149-L149)：

Title: "Response Dispatcher 流程"

```mermaid
flowchart LR
    A["processCommand(data)"]
    B["回應類型？"]
    C["傳回 true（已確認）"]
    D["isStatus(data)"]
    E["processStatus(data)"]
    F["韌體識別"]
    G["設定 connection_status = 'C'"]
    H["解析錯誤代碼"]
    I["透過 fluidnc_error_text(N) 查詢文字"]
    J["解析警報代碼"]
    K["透過 fluidnc_alarm_text(N) 查詢文字"]
    Q["剖析器狀態"]
    R["擷取模態指令"]
    S["設定 parser_state 值"]
    T["錯誤訊息"]
    U["addMessageToHistory(ERR)"]
    W["資訊訊息"]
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

來源：[main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#149](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L149-L149)

---

## 訊息歷史系統

### 架構

訊息歷史系統在 [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#102-114](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L102-L114) 中，為韌體訊息（`MSG:ERR` 與 `MSG:INFO`）提供了一個環形緩衝區（ring buffer）：

Title: "訊息歷史結構"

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

### 取用訊息歷史記錄

`FirmwareStatusScreen` 會訂閱訊息歷史記錄的更新，以重新整理 UI 的訊息清單 [main/display/cnc/screens/firmware_status_screen.cpp#77](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/firmware_status_screen.cpp#L77-L77) 它使用 `refreshMessageList()` 從 `esp3dGcodeHandler` 的歷史記錄緩衝區提取資料 [main/display/cnc/screens/firmware_status_screen.cpp#80](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/firmware_status_screen.cpp#L80-L80)

來源：[main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#102-114](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L102-L114)[main/display/cnc/screens/firmware_status_screen.cpp#77-80](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/firmware_status_screen.cpp#L77-L80)

---

## 實際範例

### 範例：換刀狀態機

換刀畫面展示了結合狀態追蹤的複雜 G-code 整合：

1. IDLE：等待使用者輸入。
2. MOVING_TO_CHANGE：已傳送命令 `M6T<num>`。
3. WAITING_USER：韌體處於 `HOLD` 狀態。
4. PROBING：使用者已恢復；機器正在執行 ETS 探測。
5. SUCCESS/FAILED：作業的終止狀態。

### 範例：擷取解析器狀態值

處理程式中的Utility 函式可從 `$G` 解析器狀態回應中擷取特定的模態值。例如，`parseMCodes` 會擷取主軸／冷卻狀態 [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#88-95](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L88-L95)

來源：[main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#88-95](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L88-L95)

---

## 摘要檢查清單

在擴充 G-code 支援時：

- 分類命令類型：判斷該命令是 `realtime`（立即執行、無換行）還是 `normal`[main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#82-86](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L82-L86)
- 擴充狀態解析：更新 `processStatus`，使其能處理 `<...>` 狀態報告中的新欄位 [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#149](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L149-L149)
- 派送到 Values：使用 `esp3dTftValues.set_value()` 將解析後的資料傳遞至 UI。
- 處理啟動程序：若新功能需要設定機器參數，請在 `sendStartupCommands()` 中加入初始化命令 [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#163](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L163-L163)

來源：[main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#82-163](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L82-L163)
