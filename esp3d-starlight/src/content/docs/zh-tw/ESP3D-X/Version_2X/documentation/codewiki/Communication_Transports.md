---
title: "通訊傳輸模組"
---

# 通訊傳輸模組

## 目的

`Communication_Transports` 模組（`main/modules/`）提供 pendant 韌體所需的所有 CNC 控制器連線實作。它透過共同的 `ESP3DClient` 基底類別來抽象化實體與網路介質，無論哪一種傳輸方式處於作用中，都能向 GCode 主機與命令分派器呈現一致的、具優先順序感知能力的訊息佇列介面。

每種傳輸方式在編譯時期都是**彼此獨立且互斥**的：每個韌體映像檔只會編入一種 CNC 連線傳輸方式。本模組涵蓋以下傳輸選項：

| 傳輸方式 | 子路徑 | 實體介質 | 編譯旗標 |
|---|---|---|---|
| 序列 UART | `serial/` | UART 引腳 | 一律可用 |
| 藍牙 SPP | `bt_serial/` | 經典藍牙 | `ESP3D_BT_SERIAL_FEATURE` |
| 藍牙 BLE | `bt_ble/` | BLE GATT | `ESP3D_BT_BLE_FEATURE` |
| USB 序列（OTG） | `usb_serial/` | USB 主機（VCP） | `ESP3D_USB_SERIAL_FEATURE` |
| USB CDC 裝置（a14） | `usb_cdc_device/` | 原生 USB 裝置（TinyUSB、CDC #0） | `ESP3D_USB_CDC_DEVICE_FEATURE` |
| Socket 用戶端（TCP） | `socket_client/` | WiFi TCP | `SOCKET_CLIENT_SERVICE` |
| Socket 伺服器端（TCP） | `socket_server/` | WiFi TCP | `SOCKET_SERVER_SERVICE` |
| WebSocket 用戶端 | `websocket_client/` | WiFi WS/WSS | `ESP3D_WS_CLIENT_SERVICE_FEATURE` |

特殊的內部 `rendering` 用戶端（`rendering/`）作為程式內的接收端（sink），在沒有任何實體介質的情況下，直接將命令路由至作用中的 GCode 處理程式。

---

## 架構

### 模組在韌體中的位置

```mermaid
graph TD
    subgraph Core_Platform["核心平台"]
        CMD["esp3dCommands\n（命令分派器）"]
        VALUES["ESP3DValues\n（可觀察狀態）"]
        SETTINGS["ESP3DSettings\n（NVS）"]
        BASE["ESP3DClient\n（基底類別 - 佇列 + 互斥鎖）"]
    end

    subgraph Communication_Transports["通訊傳輸（本模組）"]
        SER["ESP3DSerialClient\nserial/"]
        BTS["ESP3DBTSerialClient\nbt_serial/"]
        BLE["ESP3DBTBleClient\nbt_ble/"]
        USB["ESP3DUsbSerialClient\nusb_serial/"]
        SOC["ESP3DSocketClient\nsocket_client/"]
        SSRV["ESP3DSocketServer\nsocket_server/"]
        WSC["ESP3DWebsocketClient\nwebsocket_client/"]
        REND["ESP3DRenderingClient\nrendering/"]
    end

    subgraph CNC_Integration["CNC 整合"]
        HANDLER["ESP3DGCodeHandlerService\n（FluidNC / grbl / grblHAL）"]
        HOST["ESP3DGCodeHostService\n（串流 + 流量控制）"]
    end

    subgraph Network["網路 / 硬體"]
        UART["UART 驅動程式"]
        BT_STACK["Bluedroid 堆疊\n（GAP + SPP / GATTC）"]
        USB_STACK["USB 主機 + CDC-ACM\nVCP 驅動程式"]
        LWIP["lwIP BSD Sockets"]
        WS_LIB["esp_websocket_client\n（RFC 6455）"]
    end

    BASE --> SER & BTS & BLE & USB & SOC & SSRV & WSC & REND

    SER --> UART
    BTS --> BT_STACK
    BLE --> BT_STACK
    USB --> USB_STACK
    SOC --> LWIP
    SSRV --> LWIP
    WSC --> WS_LIB

    SER & BTS & BLE & USB & SOC & SSRV & WSC & REND -->|"popRx → process()"| CMD
    CMD -->|"路由"| HANDLER
    HANDLER --> HOST
    HOST -->|"process(msg)"| SER & BTS & BLE & USB & SOC & SSRV & WSC

    CMD -->|"set_value"| VALUES
    SETTINGS -->|"begin() 時讀取 NVS"| SER & BTS & BLE & USB & SOC & SSRV & WSC

    style SER fill:#4a90d9,color:#fff
    style BTS fill:#4a90d9,color:#fff
    style BLE fill:#4a90d9,color:#fff
    style USB fill:#4a90d9,color:#fff
    style SOC fill:#4a90d9,color:#fff
    style SSRV fill:#4a90d9,color:#fff
    style WSC fill:#4a90d9,color:#fff
    style REND fill:#888,color:#fff
```

### 共用傳輸契約

All transports implement the same lifecycle interface inherited from `ESP3DClient`:

```mermaid
classDiagram
    class ESP3DClient {
        +begin() bool
        +handle()
        +end()
        +process(msg)
        +flush()
        +addRxData(msg) bool
        +addTxData(msg) bool
        +popRx() ESP3DMessage*
        +popTx() ESP3DMessage*
        +enqueueTxByPriority(msg) bool
        +clearRxQueue()
        +clearTxQueue()
        +getRxMsgsCount() size_t
        +getTxMsgsCount() size_t
        +setRxMutex(m)
        +setTxMutex(m)
        -_rx_queue deque
        -_tx_queue deque
    }

    class ESP3DSerialClient { +change_baud_rate() +swap_rx_tx() }
    class ESP3DBTSerialClient { +scan(devices) +connect() +disconnect() }
    class ESP3DBTBleClient { +scan(devices) +connect() +disconnect() }
    class ESP3DUsbSerialClient { +connectDevice() }
    class ESP3DSocketClient { +connect() +disconnect() +stopAutoConnect() }
    class ESP3DSocketServer { +getClient() +readSockets() +clientsConnected() }
    class ESP3DWebsocketClient { +connect() +disconnect() +stopAutoConnect() }
    class ESP3DRenderingClient { }

    ESP3DClient <|-- ESP3DSerialClient
    ESP3DClient <|-- ESP3DBTSerialClient
    ESP3DClient <|-- ESP3DBTBleClient
    ESP3DClient <|-- ESP3DUsbSerialClient
    ESP3DClient <|-- ESP3DSocketClient
    ESP3DClient <|-- ESP3DSocketServer
    ESP3DClient <|-- ESP3DWebsocketClient
    ESP3DClient <|-- ESP3DRenderingClient
```

### 資料流（所有傳輸方式，模式相同）

```mermaid
sequenceDiagram
    participant CNC as CNC 控制器
    participant Transport as 作用中的傳輸方式<br/>（RX 任務 / 回呼）
    participant RXQueue as RX 佇列<br/>（ESP3DClient）
    participant Handle as handle()<br/>（主迴圈）
    participant CMD as esp3dCommands
    participant TXQueue as TX 佇列<br/>（ESP3DClient）

    CNC->>Transport: 原始位元組 / 訊框
    Transport->>Transport: 將行組裝進緩衝區
    Transport->>RXQueue: pushMsgToRxQueue(line)
    Handle->>RXQueue: popRx()
    RXQueue-->>Handle: ESP3DMessage*
    Handle->>CMD: process(msg)
    CMD->>TXQueue: enqueueTxByPriority(gcode_line)
    Handle->>TXQueue: popTx()
    TXQueue-->>Handle: ESP3DMessage*
    Handle->>CNC: 傳送位元組 / 訊框
```

### 連線狀態狀態機（所有傳輸共用）

```mermaid
stateDiagram-v2
    [*] --> U : 尚未啟動
    U --> T : 已呼叫 begin() / connect()
    T --> C : 已識別韌體\n(已收到初始化指令回應)
    T --> QM : 連線失敗 / 逾時
    C --> QM : 連線中斷 / 無活動逾時
    C --> A : 驗證失敗（BT/BLE）
    QM --> T : 嘗試自動重連
    QM --> [*] : 已呼叫 end()
    C --> [*] : 已呼叫 end()

    note right of T : connection_status = 'T'
    note right of C : connection_status = 'C'
    note right of QM : connection_status = '?'
    note right of A : connection_status = 'A'
```

### 編譯時期的互斥

```mermaid
graph LR
    SERIAL["Serial UART\n（預設的 CNC 連線）"]
    BTS["BT Serial SPP"]
    BLE["BT BLE GATT"]
    USB["USB Serial"]
    CDC["USB CDC 裝置"]
    SOCLIENT["Socket 用戶端\n（WiFi CNC）"]
    SOSERVER["Socket 伺服器端\n（WiFi 監聽）"]
    WSC["WebSocket 用戶端\n（WiFi WS CNC）"]

    BTS -- "無 PSRAM：\n互斥" --> WIFI["WiFi 傳輸方式\n（SOC / SOSERVER / WSC）"]
    BLE -- "無 PSRAM：\n互斥" --> WIFI
    BTS -- "同一個藍牙無線模組" --- BLE
    SOCLIENT -- "相同的 CNC-over-WiFi 角色" --- SOSERVER
    SOCLIENT -- "相同的 CNC-over-WiFi 角色" --- WSC
    SOSERVER -- "相同的 WiFi CNC 角色" --- WSC
    USB -- "同一個 OTG 控制器\n（主機 vs 裝置）" --- CDC
```

> 互斥性是在編譯時期由 `cmake/sanity_check.cmake` 強制執行。完整的相容性矩請參見 `docs/features/feature_resource_matrix.md`。

---

## 核心元件

### `ESP3DSerialClient` — `main/modules/serial/`

UART 傳輸方式（預設的 CNC 連線）。執行專屬的 FreeRTOS RX 任務（`esp3d_serial_rx_task`）。支援執行期間變更鮑率（`change_baud_rate()`）以及 RX/TX 引腳互換（`swap_rx_tx()`）。實作了 10 秒 ping / 30 秒無活動逾時的看門狗。當沒有啟用任何藍牙功能時，會在 `begin()` 釋放藍牙控制器所佔用的記憶體（可回收約 70 KB DRAM）。

關鍵檔案：
- `main/modules/serial/esp3d_serial_client.h` — `ESP3DSerialClient` 類別
- `main/modules/serial/esp3d_serial_client.cpp` — 實作 + FreeRTOS 任務
- `main/modules/serial/esp3d_serial_config.h` — `esp3d_serial_config_t`

### `ESP3DBTSerialClient` — `main/modules/bt_serial/`

藍牙經典 SPP 傳輸方式。管理 Bluedroid 堆疊的生命週期（控制器 → Bluedroid → GAP → SPP）。支援裝置掃描（`scan()`）、舊式 PIN 驗證、清除配對紀錄，以及指數退避的自動重連（5 次嘗試，5 秒 → 80 秒）。在 `begin()` 釋放 BLE 記憶體。

關鍵檔案：
- `main/modules/bt_serial/esp3d_bt_serial_client.h` — `ESP3DBTSerialClient` 類別
- `main/modules/bt_serial/esp3d_bt_serial_client.cpp` — GAP/SPP 回呼 + 生命週期
- `main/modules/bt_serial/esp3d_bt_device.h` — `BTDevice`（掃描結果）
- `main/modules/bt_serial/esp3d_bt_serial_config.h` — `esp3d_bt_serial_config_t`

### `ESP3DBTBleClient` — `main/modules/bt_ble/`

BLE GATT 用戶端傳輸方式，目標為 UART-over-BLE 服務 UUID `0xFFF0`（BTT 模組通訊協定）。會協商 MTU（預設 247 位元組）、探索服務／特徵值控制代碼、透過 CCCD 啟用通知，並依 MTU−3 分割 TX 訊框。實作了具 MITM 防護與 passkey 支援的安全連線（Secure Connections）配對。

關鍵檔案：
- `main/modules/bt_ble/esp3d_bt_ble_client.h` — `ESP3DBTBleClient` 類別
- `main/modules/bt_ble/esp3d_bt_ble_client.cpp` — GAP/GATTC 回呼 + 生命週期
- `main/modules/bt_ble/esp3d_bt_ble_config.h` — `esp3d_bt_ble_config_t`

### `ESP3DUsbSerialClient` — `main/modules/usb_serial/` + `hardware/drivers_usb_otg/usb_serial/`

雙層式 USB 序列傳輸方式。硬體驅動層（`hardware/drivers_usb_otg/usb_serial/`）管理主機模式下 ESP32-S3 的 USB OTG PHY、安裝 CDC-ACM 主機驅動程式，並註冊六種 VCP 晶片驅動程式（FT23x、CP210x、CH34x 為內建；PL2303、CH9102、STM32 為自訂）。應用層（`main/modules/usb_serial/`）負責連線輪詢、RX 緩衝以及 GCode 管線整合。

關鍵檔案：
- `hardware/drivers_usb_otg/usb_serial/usb_serial.cpp` — PHY 初始化、任務、VCP 註冊
- `main/modules/usb_serial/esp3d_usb_serial_client.h` — `ESP3DUsbSerialClient` 類別
- `main/modules/usb_serial/esp3d_usb_serial_client.cpp` — 連線任務 + 回呼

### `ESP3DUsbCdcDeviceClient` — `main/modules/usb_cdc_device/` + `hardware/drivers_usb_device/usb_cdc_device/` (a14)

TinyUSB 雙 CDC 驅動程式中 CDC #0 上的用戶端（CDC #1 負責記錄，請參見 [logging_backends.md](logging_backends.md)）。在此模式下，開發板是 USB **裝置**；而在 USB Serial 中則是主機。依所選輸出用戶端的不同，共有兩種角色：

| 角色 | 時機 | 行為 |
|---|---|---|
| 命令通道（預設） | 輸出用戶端不是 `usb_cdc_device` | PC 終端機傳送 ESP3D 命令與 G-code，並取得直接回覆，且在保持連接埠開啟（DTR）期間收到 `all_clients` 廣播的監聽副本。與 telnet `socket_server` 用戶端為相同模式。以 `[ESP935]` 啟用（ENABLE / DISABLE 於下次開機生效，CLOSE 則維持到開機或 ENABLE 為止） |
| CNC 連線 | `[ESP950]USB-CDC`（輸出用戶端為 `usb_cdc_device`） | USB 主機端即為機床端；與 `usb_serial` 用戶端相同的契約：每次連線一次的初始化命令（`$I…`）、ping / 無活動週期、連線狀態、每一行 G-code 都進佇列（不會因觀察者而捨棄）。由 `ESP3DXStream` 啟動，不論 `[ESP935]` 為何。主機必須拉起 DTR |

- `isConnected()`：已完成列舉、未處於暫停狀態且 DTR 已拉起；`canSendData()` = 已啟動且已連線。
- 專屬的 FreeRTOS 任務（`readData()`：工作階段追蹤、最多等待 10 ms 以取得資料）；靜態的行組裝緩衝區（`ESP3D_USB_CDC_DEVICE_RX_BUFFER_SIZE`，在 1.47 吋的開發板上為 512），RX 路徑中不做任何記憶體配置；驅動程式溢位會回報。
- 驗證（未停用序列驗證時）：透過 `esp3dCommands.checkCommandChannelLine()` 逐行處理 `pwd=`；`[ESP500]LOGOUT` 使用 `logout()`。
- 編譯規則（`cmake/sanity_check.cmake`）：僅限 ESP32-S2 / S3；開發板必須自行選擇支援（`BOARD_USB_CDC_DEVICE_SUPPORTED`，USB 連接器接在原生 GPIO19/20 且這些引腳未被占用）；與 `USB_SERIAL_SERVICE` 互斥（主機與裝置共用同一個 OTG 控制器）。目前只有兩款 1.47 吋的開發板選擇支援（`sdkconfig.usb_cdc_device`）。

完整說明：[usb_cdc_device.md](usb_cdc_device.md)。驅動程式：另請參見 [Hardware_Peripheral_Drivers.md](Hardware_Peripheral_Drivers.md)，「Native USB Device」。

### `ESP3DSocketClient` — `main/modules/socket_client/`

WiFi TCP 用戶端傳輸層（Telnet 風格）。實作具自我修復能力的 RX 任務，在無需外部協調的情況下執行非阻塞的 `connect()` / `recv()` / `send()` 迴圈。可防範過早呼叫 `getaddrinfo()`（針對純 IP 走快速的 `inet_aton()` 路徑）。在 WiFi TX 壅塞時套用 5 秒的 EAGAIN 重試上限，並設有 30 秒的不活動逾時。

主要檔案：
- `main/modules/socket_client/esp3d_socket_client.h` — `ESP3DSocketClient` 類別
- `main/modules/socket_client/esp3d_socket_client.cpp` — RX 任務＋狀態機

### `ESP3DSocketServer` — `main/modules/socket_server/`

WiFi TCP 伺服器傳輸層。最多可同時接受兩個傳入的 Telnet 風格用戶端。每個連線階段可選擇性進行驗證（`ESP3D_AUTHENTICATION_FEATURE`）。依 socket fd 路由單播回覆，並在已連線的用戶端之間廣播訊息。

主要檔案：
- `main/modules/socket_server/esp3d_socket_server.h` — `ESP3DSocketServer` ＋ `ESP3DSocketInfos`
- `main/modules/socket_server/esp3d_socket_server.cpp` — accept 迴圈＋RX/TX 分派

### `ESP3DWebsocketClient` — `main/modules/websocket_client/`

WiFi WebSocket（WS/WSS）用戶端傳輸層。建置於隨附的 `components/esp_websocket_client/`（RFC 6455）之上。支援用於 FluidNC 相容性的 `webui-v3` 二進位子通訊協定。使用 FreeRTOS 區塊佇列（`WsChunk`，每格 128 位元組，深度 24）將 IDF 的事件回呼情境與 RX 任務解耦。

主要檔案：
- `main/modules/websocket_client/esp3d_websocket_client.h` — `ESP3DWebsocketClient` 類別
- `main/modules/websocket_client/esp3d_websocket_client.cpp` — 事件處理常式＋RX 任務
- `components/esp_websocket_client/esp_websocket_client.c` — 隨附的 WS 傳輸層

### `ESP3DRenderingClient` — `main/modules/rendering/`

內部的行程內接收端（sink）。接收來自 `esp3dCommands` 的訊息，並透過以 10 ms 間隔輪詢的 FreeRTOS 任務，直接將其傳遞給 `esp3dGcodeHandler.processCommand()`。沒有外部端點——用於在掛錘（pendant）本機分派 GCode 指令。

主要檔案：
- `main/modules/rendering/esp3d_rendering_client.h` — `ESP3DRenderingClient` 類別
- `main/modules/rendering/esp3d_rendering_client.cpp` — FreeRTOS 任務＋分派

---

## 參考資料

### 架構文件

- `docs/architecture/connection_management.md` — 共用的初始化時序、`"U"/"T"/"C"/"?"/"A"` 狀態碼，以及跨傳輸層的連線模型
- `docs/architecture/gcode_host_architecture.md` — GCode 主機整合，以及所有傳輸層所使用的初始化指令時序
- `docs/architecture/gcode_host_streaming_flow.md` — 流量控制與在途（in-flight）上限機制，與傳輸層的 TX 相關

### 功能與資源限制

- `docs/features/feature_resource_matrix.md` — 完整的傳輸層相容性矩陣、WiFi/CNC SKU 模型、資源票據計費
- `docs/guides/esp32_memory_constraints.md` — 堆積 fragmentation、WiFi 與 BT 的 RAM 預算、配置規則

### 主要原始碼檔案

| 檔案 | 角色 |
|---|---|
| `main/core/includes/esp3d_client.h` | `ESP3DClient` 基底類別——雙端佇列（dual-deque）、訊息生命週期 |
| `main/core/includes/esp3d_commands.h` | `ESP3DCommands` — 將收到的訊息路由至各處理常式 |
| `main/core/includes/esp3d_settings.h` | `ESP3DSettings` — 在 `begin()` 時讀取 NVS |
| `main/modules/values/esp3d_values.h` | `ESP3DValues` — `connection_status` / `server_status` 可觀察值 |
| `cmake/sanity_check.cmake` | 建置時的互斥強制檢查 |

## 相關模組

- [rendering](rendering.md)
- [usb_cdc_device](usb_cdc_device.md)


## 設計文件（儲存庫）

- [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md)
