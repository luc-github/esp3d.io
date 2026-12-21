---
title: "tools_communication_clients"
---

# tools_communication_clients

## 簡介

`tools_communication_clients` 模組提供 **PC 端開發者工具**,用於測試、除錯與驗證 Pibot CNC Pendant 韌體的通訊傳輸層。每個工具都對應韌體的其中一個傳輸通道,讓開發者能重現手把所使用的確切協定序列——而不需要第二台實體手把或 CNC 機台。

這些工具位於 `tools/` 目錄樹中,是可在任何桌上型／筆記型電腦上執行的**獨立 Python 腳本**。它們不会被編譯進韌體;而是依工具不同,透過 USB、Bluetooth、Telnet (TCP) 或 WebSocket 與手把或 CNC 控制器互動。

> **相關韌體模組:**[Communication_Transports](Communication_Transports.md)——這些工具所測試的嵌入式實作。

---

## 架構總覽

```mermaid
graph TB
    subgraph PC ["開發者工作站（Python 工具）"]
        direction TB
        SB["serial_bridge.py\nSerialBridge\n（雙向中繼）"]
        BLE["fluidnc_ble.py\nFluidNcBle\n（BLE GATT 用戶端）"]
        BTS["fluidnc_bt.py\nFluidNcBt\n（BT SPP 用戶端）"]
        GBT["grblhal_bt.py\nGrblHalBt\n（BT SPP 用戶端）"]
        SER["fluidnc_serial.py\nFluidNcSerial\n（UART 用戶端）"]
        TEL["grblhal_telnet.py\nGrblHalTelnet\n（TCP/Telnet 用戶端）"]
        WST["ws_transfer_test.py\nWebSocket V1\n（檔案傳輸測試程式）"]
    end

    subgraph FW ["手持控制器韌體（ESP32）"]
        direction TB
        ESER["ESP3DSerialClient\nserial/"]
        EBLE["ESP3DBTBleClient\nbt_ble/"]
        EBTS["ESP3DBTSerialClient\nbt_serial/"]
        ESCK["ESP3DSocketClient\nsocket_client/"]
        EWSC["ESP3DWebsocketClient\nwebsocket_client/"]
    end

    subgraph CNC ["CNC 控制器"]
        FNC["FluidNC / grblHAL"]
    end

    SB  <-->|"UART（兩個埠）"| ESER
    SER <-->|"UART"| ESER
    BLE <-->|"BLE GATT FFF0"| EBLE
    BTS <-->|"BT SPP COM 埠"| EBTS
    GBT <-->|"BT SPP COM 埠"| EBTS
    TEL <-->|"TCP :23"| ESCK
    WST <-->|"WebSocket /wsdata\nesp3d-v1"| EWSC

    ESER <-->|"GCode"| FNC
    EBLE <-->|"GCode"| FNC
    EBTS <-->|"GCode"| FNC
    ESCK <-->|"GCode"| FNC
    EWSC <-->|"GCode／檔案"| FNC
```

每個工具都連線至**一種傳輸方式**，並使用與韌體相同的通訊協定框架，因此適合用於：

- 在程式碼變更後驗證傳輸方式
- 手動重播 pendant 的啟動／初始化序列
- 擷取原始流量以供除錯
- 測試二進位檔案傳輸（WebSocket V1 協定）

---

## 子模組

> **自動產生的子模組說明檔案：**
> - [tools_communication_clients_serial_bridge.md](tools_communication_clients_serial_bridge.md) — Serial Bridge
> - [tools_communication_clients_bt_clients.md](tools_communication_clients_bt_clients.md) — Bluetooth 用戶端（BLE + BT SPP）
> - [tools_communication_clients_websocket.md](tools_communication_clients_websocket.md) — WebSocket V1 傳輸測試

### 1. 序列橋接器 — `tools/bridge/serial_bridge.py`

> **詳細參考：** [tools_communication_clients_serial_bridge.md](tools_communication_clients_serial_bridge.md)

雙向序列中繼程式，可同時連線**兩個**序列（USB/UART）連接埠，並在兩者之間雙向轉送資料。主要用途：在 pendant 與 CNC 控制器之間插入一台 PC，以便在不修改韌體的情況下觀察或注入流量。

| 類別 | 職責 |
|---|---|
| `SerialBridge` | 開啟兩個 `pyserial` 連接埠，產生三個執行緒（Port1→Port2、Port2→Port1、鍵盤），並逐行處理 G-code 命令 |

主要功能：
- 主控台輸出以顏色區分（綠色 = Port1→Port2、藍色 = Port2→Port1、黃色 = 鍵盤注入）
- 互動式鍵盤輸入，並提供連接埠切換快捷鍵（`Ctrl+A`/`B`/`S`，或輸入 `1`/`2`）
- 內建 G-code 快捷命令（`status`、`home`、`unlock`、`reset`）
- 跨平台（Windows `msvcrt`、Unix `select`）

**快速開始：**
```bash
pip install pyserial
python tools/bridge/serial_bridge.py /dev/ttyUSB0 /dev/ttyUSB1
python tools/bridge/serial_bridge.py --list          # enumerate available ports
```

### 2. 藍牙用戶端 — `tools/bt_client/`

> **詳細參考：** [tools_communication_clients_bt_clients.md](tools_communication_clients_bt_clients.md)

三個 Tkinter GUI 終端機，涵蓋韌體所支援的各種藍牙傳輸方式：

| 指令碼 | 類別 | 通訊協定 | 目標韌體 |
|---|---|---|---|
| `fluidnc_ble.py` | `FluidNcBle` | BLE GATT（服務 `0xFFF0`） | `ESP3DBTBleClient` — FluidNC |
| `fluidnc_bt.py` | `FluidNcBt` | BT Classic SPP（COM 埠） | `ESP3DBTSerialClient` — FluidNC |
| `grblhal_bt.py` | `GrblHalBt` | BT Classic SPP（COM 埠） | `ESP3DBTSerialClient` — grblHAL |

三者共用相同的 UI 版面配置：連線列、可捲動的記錄（RX/TX/INFO/ERR 以顏色區分）、即時單位元組指令按鈕、手動指令輸入欄，以及原始十六進位傳送器。

BLE 用戶端（`FluidNcBle`）另外提供：
- 透過 `bleak` 進行非同步 BLE 掃描，可依 RSSI 排序並依服務 UUID 篩選
- 針對未命名裝置查詢 GATT 裝置名稱（Device Name）
- 感知 MTU 的分塊寫入（BLE 預設為 20 位元組）
- 依序重播初始化流程，模擬手動控制器（pendant）的啟動行為

**快速開始：**
```bash
pip install pyserial bleak
python tools/bt_client/fluidnc_ble.py        # BLE
python tools/bt_client/fluidnc_bt.py COM5    # BT SPP — FluidNC
python tools/bt_client/grblhal_bt.py COM5    # BT SPP — grblHAL
```

### 3. 序列用戶端 — `tools/serial_client/fluidnc_serial.py`

一個 Tkinter GUI 終端機，用於透過 USB/UART 埠觀察並重播手把（pendant）的 FluidNC 序列連線。手把的 UART0（`GPIO1/GPIO3`）就是用於燒錄的同一片埠，在主機 PC 上會顯示為標準的 COM 裝置。

| 類別 | 主要方法 |
|---|---|
| `FluidNcSerial` | `_connect()`、`_recv_loop()`、`_send_raw()`、`_send_text_direct()`、`_send_full_sequence()` |

其 UI 的結構與 BT Serial 用戶端完全相同。它以韌體中的 `ESP3DSerialClient` 為目標。

**重播的初始化序列**（符合手把的啟動流程）：

| 按鈕 | 傳送的命令 |
|---|---|
| `$I (identify)` | `$I\n` |
| `$Report/Interval=100` | `$Report/Interval=100\n` |
| `$planner_blocks` | `$planner_blocks\n` |
| `$10=3 (full reports)` | `$10=3\n` |

**即時單一位元組命令：** `?`、`!`、`~`、`0x18`（重設）、`0x85`（點動取消）

**快速開始：**
```bash
pip install pyserial
python tools/serial_client/fluidnc_serial.py /dev/ttyUSB0 115200
```

### 4. Telnet 用戶端 — `tools/telnet_client/grblhal_telnet.py`

Tkinter 圖形介面終端機，透過原始 TCP 連線（連接埠 23 — telnet）連接至 grblHAL 控制器。這會走韌體在啟用 `SOCKET_CLIENT_SERVICE` 時所使用的同一條 TCP 路徑（`ESP3DSocketClient`）。

| 類別 | 主要方法 |
|---|---|
| `GrblHalTelnet` | `_connect()`、`_recv_loop()`、`_send_raw()`、`_send_text()`、`_send_hex()` |

**對外提供的 grblHAL 專屬即時位元組：**

| 按鈕 | 位元組 |
|---|---|
| 完整狀態報告 | `0x87` |
| MPG 切換 | `0x8B` |
| AR 切換 | `0x8C` |
| 軟體重設 | `0x18` |
| 進給暫停 / 循環啟動 / 手動進給取消 | `!` / `~` / `0x85` |

**快速開始：**
```bash
python tools/telnet_client/grblhal_telnet.py 192.168.1.100 23
python tools/telnet_client/grblhal_telnet.py 192.168.1.100 23 admin   # ESP3D-X with authentication
```

**ESP3D-X telnet 伺服器（a14）：** 啟用驗證時，每個連線都會先以身分（guest）狀態開始。填入 **Password**（使用者或管理員密碼，或於第三個引數給出）即可在連線後立即傳送 `[ESP500] pwd=<password>`（在記錄中顯示為 `pwd=***`），或使用 **Login** 按鈕；**Logout** 會傳送 `[ESP500]LOGOUT`（連線保持開啟，並回到 guest 狀態）。

---

### 5. WebSocket 傳輸測試 — `tools/websocket/ws_transfer_test.py`

> **詳細參考：** [tools_communication_clients_websocket.md](tools_communication_clients_websocket.md)

一個命令列表工具，在 `/wsdata` 端點（子通訊協定 `esp3d-v1`）上實作了完整的 **ESP3D WebSocket Protocol V1** 二進位檔案傳輸層。它會測試 `ESP3DWebsocketClient` 與 `ESP3DWsDataService`。

| 操作 | CLI 子命令 | 說明 |
|---|---|---|
| 探查二進位支援 | `status` | 傳送 `SR`，等待 `RS` — 確認 V1 能力 |
| 列出檔案 | `list <path>` | 傳送 `[ESP720]`/`[ESP740]` 命令，接收 JSON 或文字 |
| 上傳 | `upload <local> <remote_dir>` | `SU → US → UP/PU × N → EU → UE` |
| 下載 | `download <remote_dir> <name>` | `SD → DS → DP/PD × N → ED → DE` |
| 往返測試 | `roundtrip <local> <remote_dir>` | 上傳 + 下載 + MD5 比對 |

**快速開始：**
```bash
pip install websockets
python tools/websocket/ws_transfer_test.py --host 192.168.1.100 --port 8282 status
python tools/websocket/ws_transfer_test.py --host 192.168.1.100 --port 8282 list /
python tools/websocket/ws_transfer_test.py --host 192.168.1.100 --port 8282 upload myfile.nc /fs
```

## 工具比較矩陣

| 工具 | 傳輸方式 | GUI | 目標韌體 | 韌體設定旗標 |
|---|---|---|---|---|
| `serial_bridge.py` | UART（兩個連接埠） | CLI | `ESP3DSerialClient` | 一律可用 |
| `fluidnc_serial.py` | UART（單一連接埠） | Tkinter | `ESP3DSerialClient` | 一律可用 |
| `fluidnc_ble.py` | BLE GATT `0xFFF0` | Tkinter | `ESP3DBTBleClient` | `BT_BLE_SERVICE` |
| `fluidnc_bt.py` | BT Classic SPP | Tkinter | `ESP3DBTSerialClient` | `BT_SERIAL_SERVICE` |
| `grblhal_bt.py` | BT Classic SPP | Tkinter | `ESP3DBTSerialClient` | `BT_SERIAL_SERVICE` |
| `grblhal_telnet.py` | TCP（Telnet） | Tkinter | `ESP3DSocketClient` | `SOCKET_CLIENT_SERVICE` |
| `ws_transfer_test.py` | WebSocket `/wsdata` | CLI | `ESP3DWebsocketClient` + `ESP3DWsDataService` | `WS_CLIENT_SERVICE` |

> ⚠️ **互斥：** 韌體的 `cmake/sanity_check.cmake` 禁止同時啟用 `SOCKET_CLIENT_SERVICE` 與 WebUI/SSDP 服務。在沒有 PSRAM 的開發板上，藍牙（BLE/SPP）與 WiFi 同樣互斥。選擇傳輸方式前，請先參閱 [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md)。

---

## 通訊協定時序

### 韌體啟動初始化（Serial / BT 用戶端）

所有 serial 與 BT 用戶端都提供一個「Full sequence」按鈕，可重播操作器的啟動 G-code 交握程序：

```mermaid
sequenceDiagram
    participant PC as 除錯用戶端（PC）
    participant FW as 手控器韌體
    participant CNC as CNC 控制器

    FW->>CNC: $I
    CNC-->>FW: 韌體資訊字串
    FW->>CNC: $Report/Interval=100
    FW->>CNC: $planner_blocks
    FW->>CNC: $10=3

    Note over PC,FW: 除錯用戶端會重播此相同序列
    PC->>FW: $I\n
    FW->>CNC: （已轉傳）
    CNC-->>FW: 資訊
    FW-->>PC: RX：資訊行
```

### WebSocket V1 二進位偵測（SR/RS）

```mermaid
sequenceDiagram
    participant PC as ws_transfer_test.py
    participant ESP as ESP WebSocket Server

    PC->>ESP: WebSocket 連線 /wsdata（esp3d-v1）
    ESP-->>PC: TEXT 歡迎訊框
    PC->>ESP: BINARY 訊框 [SR][len=0]
    alt 支援二進位
        ESP-->>PC: BINARY 訊框 [RS][len>=1][status_byte ...]
        Note right of PC: binary_capable = True
    else 不支援二進位／逾時
        Note right of PC: binary_capable = False
    end
```

## 相依套件

| 工具 | Python 套件 |
|---|---|
| `serial_bridge.py` | `pyserial` |
| `fluidnc_serial.py` | `pyserial` |
| `fluidnc_bt.py` | `pyserial` |
| `grblhal_bt.py` | `pyserial` |
| `fluidnc_ble.py` | `bleak` |
| `grblhal_telnet.py` | 僅使用標準函式庫（`socket`, `threading`, `tkinter`） |
| `ws_transfer_test.py` | `websockets` |

所有工具都需要 **Python 3.9+**，並支援跨平台（Windows / Linux / macOS）。

---

## 目錄結構

```
tools/
├── bridge/
│   └── serial_bridge.py          # Bidirectional serial relay
├── bt_client/
│   ├── fluidnc_ble.py            # BLE GATT debug terminal
│   ├── fluidnc_bt.py             # BT Serial debug terminal (FluidNC)
│   └── grblhal_bt.py             # BT Serial debug terminal (grblHAL)
├── serial_client/
│   └── fluidnc_serial.py         # UART debug terminal (FluidNC)
├── telnet_client/
│   └── grblhal_telnet.py         # TCP/Telnet debug terminal (grblHAL)
└── websocket/
    └── ws_transfer_test.py       # WebSocket V1 file transfer tester
```

## 另請參見

- [Communication_Transports](Communication_Transports.md) — 這些工具所呼叫的韌體實作
- [Network_&_Web_Services](Network_and_Web_Services.md) — WebSocket 伺服器、HTTP 與 mDNS 服務
- [tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md) — `tools/` 目錄的總覽指南（來自 `docs/guides/tools.md`）
- [websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md) — WebSocket V1 二進位通訊協定參考
- [tools_build_scripts](tools_build_scripts.md) — 建置自動化指令碼（同層模組）
