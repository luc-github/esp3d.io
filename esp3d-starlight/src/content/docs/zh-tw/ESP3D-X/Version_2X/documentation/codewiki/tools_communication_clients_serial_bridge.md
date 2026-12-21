---
title: "Serial Bridge 工具"
---

# Serial Bridge 工具

**Serial Bridge** 是 PC 端的開發與除錯工具，可在兩個序列埠／USB 埠之間建立透明且雙向的資料通道。它最主要的使用情境是同時連接兩台 FluidNC（或相容的 CNC 韌體）裝置，讓工程師能在整合測試期間觀察、轉送與注入 G-code 流量，而無需部署韌體變更。

它是專案中數個通訊客戶端工具之一；Bluetooth 的對應工具請見 [tools_communication_clients_bt_clients.md](tools_communication_clients_bt_clients.md)，以 WebSocket 為基礎的測試請見 [tools_communication_clients_websocket.md](tools_communication_clients_websocket.md)。

---

## 目錄

1. [模組目的](#1-模組目的)
2. [架構總覽](#2-架構總覽)
3. [元件參考](#3-元件參考)
4. [執行緒模型](#4-執行緒模型)
5. [資料流](#5-資料流)
6. [鍵盤輸入與命令處理](#6-鍵盤輸入與命令處理)
7. [設定與 CLI](#7-設定與-cli)
8. [平台考量](#8-平台注意事項)
9. [序列線路設定](#9-序列線設定)
10. [使用範例](#10-使用範例)
11. [與韌體的關係](#11-與韌體的關係)

---

## 1. 模組目的

| 面向 | 詳細內容 |
|---|---|
| **檔案** | `tools/bridge/serial_bridge.py` |
| **語言** | Python 3 |
| **外部相依** | `pyserial` |
| **主要用途** | 在開發者 PC 上，於兩個連接 CNC 的序列埠之間進行雙向轉送 |
| **次要用途** | 手動將 G-code 注入正在運作的裝置，無需另外的終端機模擬程式 |

此工具刻意設計為獨立腳本，不依賴韌體建置系統。開發者在硬體啟動（bring-up）、整合測試或通訊協定除錯時，會直接呼叫它。

---

## 2. 架構總覽

```mermaid
graph TB
    subgraph PC["開發者電腦"]
        subgraph Bridge["SerialBridge 程序"]
            KB["鍵盤輸入執行緒"]
            T1["橋接執行緒\nPort1 → Port2"]
            T2["橋接執行緒\nPort2 → Port1"]

            Q1["queue1to2"]
            Q2["queue2to1"]
            QK1["keyboard_queue_port1"]
            QK2["keyboard_queue_port2"]

            KB -->|"target=1"| QK1
            KB -->|"target=2"| QK2
            T1 --- Q1
            T1 --- QK1
            T2 --- Q2
            T2 --- QK2
        end

        S1["ser1\n(pyserial)"]
        S2["ser2\n(pyserial)"]

        T1 -->|"讀取／寫入"| S1
        T1 -->|"寫入"| S2
        T2 -->|"讀取／寫入"| S2
        T2 -->|"寫入"| S1
    end

    subgraph HW1["裝置 A（例如 FluidNC）"]
        UART1["USB-Serial\n(CH340 / CP210x...)"]
    end
    subgraph HW2["裝置 B（例如 Pendant）"]
        UART2["USB-Serial\n(CH340 / CP210x...)"]
    end

    S1 <-->|"USB 傳輸線"| UART1
    S2 <-->|"USB 傳輸線"| UART2
```

這個橋接器在單一 Python 程序中執行三個並行執行緒。所有執行緒之間的協調都使用 `queue.Queue` 物件——沒有任何共用的可變狀態是在缺少 queue 隱式同步的情況下被存取的。

---

## 3. 元件參考

### `SerialBridge` 類別

中央協調器。由 `main()` 建立一次实体，並由 `start()` 驅動。

| 成員 | 類型 | 用途 |
|---|---|---|
| `port1_name` / `port2_name` | `str` | 作業系統連接埠識別碼（`COM3`、`/dev/ttyUSB0`、...） |
| `baudrate` | `int` | 套用至兩個連接埠的鮑率（預設為 `115200`） |
| `timeout` | `float` | 單次讀取的逾時時間（秒）（預設為 `0.1`） |
| `keyboard_input` | `bool` | 是否產生鍵盤執行緒 |
| `running` | `bool` | 共用的停止旗標；設為 `False` 可讓所有執行緒平穩終止 |
| `ser1` / `ser2` | `serial.Serial` | 兩個連接埠的 pyserial 控制代碼 |
| `queue1to2` / `queue2to1` | `Queue` | 在橋接執行緒之間傳遞資料 |
| `keyboard_queue_port1` / `keyboard_queue_port2` | `Queue` | 使用者輸入的命令，導向適當的連接埠 |
| `target_port` | `int`（1 或 2） | 哪個連接埠接收由鍵盤注入的命令 |
| `command_history` | `list[str]` | 累積已發送的命令，供工作階段參考 |

#### 主要方法

| 方法 | 職責 |
|---|---|
| `connect()` | 以 8N1、無流量控制開啟兩個序列埠。失敗時回傳 `False`。 |
| `disconnect()` | 關閉兩個連接埠；在僅部分連線的狀態下呼叫也是安全的。 |
| `bridge_data(source, dest, ..., keyboard_queue)` | 一條橋接執行緒的主迴圈；從 `source` 讀取、寫入 `dest`，並清空對應的鍵盤佇列。 |
| `keyboard_input_thread()` | 讀取使用者輸入，並派發給 `process_command()`。跨平台實作。 |
| `process_command(command)` | 路由特殊關鍵字（`help`、`exit`、`switch`、`status`、`home`、`unlock`、`reset`），或將原始文字傳遞給 `send_command()`。 |
| `send_command(command, target_port)` | 附加 `\n`、編碼為 UTF-8 位元組，並放入適當的鍵盤佇列。 |
| `start()` | 產生執行緒並阻塞，直到 `running` 變為 `False`。 |

---

### `main()` 函式

進入點。使用 `argparse` 解析 CLI 參數、顯示設定橫幅，並呼叫 `bridge.start()`。

```mermaid
flowchart LR
    A([python serial_bridge.py]) --> B{"--list 或未指定\n任何連接埠？"}
    B -->|"--list"| C[list_serial_ports\n並以最強狀態 0 結束]
    B -->|"無連接埠"| D[list_serial_ports\n並以狀態 1 結束]
    B -->|"已指定連接埠"| E[輸出橫幅\n建立 SerialBridge 實體]
    E --> F[bridge.start]
    F --> G([程序結束])
```

### `list_serial_ports()` 輔助函式

使用 `serial.tools.list_ports.comports()` 列舉可用的連接埠，並印出裝置名稱、描述、製造商與序號。傳回裝置路徑的 `list[str]`。

---

## 4. 執行緒模型

```mermaid
sequenceDiagram
    participant M as 主執行緒
    participant T1 as 執行緒：Port1→Port2
    participant T2 as 執行緒：Port2→Port1
    participant KB as 執行緒：keyboard

    M->>T1: start() [daemon=True]
    M->>T2: start() [daemon=True]
    M->>KB: start() [daemon=True]
    M->>M: 執行期間的休眠迴圈

    loop 執行中
        T1->>T1: 讀取 ser1（in_waiting）
        T1->>T1: 逐行解析
        T1->>T1: 寫入 ser2
        T1->>T1: 清空 keyboard_queue_port1 → ser1

        T2->>T2: 讀取 ser2(in_waiting)
        T2->>T2: 逐行解析
        T2->>T2: 寫入 ser1
        T2->>T2: 清空 keyboard_queue_port2 → ser2

        KB->>KB: 讀取 stdin
        KB->>KB: process_command()
        KB-->>T1: keyboard_queue_port1.put(cmd)
        KB-->>T2: keyboard_queue_port2.put(cmd)
    end

    M->>M: KeyboardInterrupt / running=False
    M->>M: disconnect()
```

三個執行緒皆為精靈執行緒（daemon thread）。若主執行緒因任何原因結束（例如未處理的例外狀況），作業系統會自動終止這些精靈執行緒——不需要明確呼叫 `join()`。

---

## 5. 資料流

### 通訊埠對通訊埠中繼

```mermaid
flowchart TD
    A["ser1.read(in_waiting)"] --> B["擴充 bytearray 緩衝區"]
    B --> C{"'\\n' 在緩衝區中？"}
    C -->|是| D["切出完整行"]
    D --> E["ser2.write(line)"]
    E --> F["ser2.flush()"]
    F --> G["解碼並列印\n[Port1→Port2]"]
    G --> C
    C -->|否| H{"緩衝區 > 100 位元組？"}
    H -->|是| I["ser2.write(buffer)\n清空緩衝區"]
    H -->|否| J["休眠 1 ms\n下一次迭代"]
    I --> J
```

> **設計備註——逐行緩衝。** FluidNC 是以逐行（以 LF 結尾）的方式回應並傳送 G-code。橋接器會累積位元組，直到找到換行符號才進行轉送，如此可讓記錄輸出保持連貫。100 位元組的溢位防護機制，可避免裝置傳送極長且結尾沒有換行符號的行時，緩衝區無限成長。

### 鍵盤輸入注入

```mermaid
flowchart LR
    KB["鍵盤執行緒"] -->|"put(bytes)"| KQ["keyboard_queue_portN"]
    BT["bridge_data 迴圈\n(source=portN)"] -->|"get_nowait()"| KQ
    BT --> W["source.write(cmd)\nsource.flush()"]
    W --> LOG["輸出 [Keyboard→PortN]"]
```

鍵盤命令一律寫入擁有該鍵盤佇列之執行緒的**來源**連接埠，使方向性維持明確。

---

## 6. 鍵盤輸入與命令處理

### 連接埠選擇模型

```mermaid
stateDiagram-v2
    [*] --> Port1 : 預設目標
    Port1 --> Port2 : 輸入 '2' / port2 / Ctrl+B / Ctrl+S / 切換
    Port2 --> Port1 : 輸入 '1' / port1 / Ctrl+A / Ctrl+S / 切換
```

### 內建指令分派

| 輸入 | 傳送至裝置 | 備註 |
|---|---|---|
| `status` | `?` + `\n` | FluidNC/grbl 即時狀態請求 |
| `home` | `$H` + `\n` | 歸零循環 |
| `unlock` | `$X` + `\n` | 解除警報 |
| `reset` | `0x18`（Ctrl+X） | 軟體重置 — 不附加換行 |
| `switch` / `1` / `2` | — | 僅變更 `target_port` |
| `help` | — | 將指令參考輸出至 stdout |
| `exit` | — | 設定 `running = False` |
| *（其他任何輸入）* | 原始文字 + `\n` | 以 G-code 指令轉發 |

### 跨平台鍵盤處理

```mermaid
flowchart TD
    A{平台？}
    A -->|win32| B["msvcrt.kbhit()\nmsvcrt.getch()"]
    A -->|Unix/Mac| C["select.select(stdin)\nstdin.readline()"]
    B --> D["逐字元\n行累積\nCtrl+A / Ctrl+B / Ctrl+S 快捷鍵"]
    C --> E["逐行\n完整 readline（100 ms select 逾時）"]
    D --> F[process_command]
    E --> F
```

Windows 路徑會手動累積字元，以支援 Ctrl 鍵偵測與退格鍵處理。Unix 路徑則使用 `select` 搭配 100 ms 逾時，採用較簡單的 readline 方式。因此，在 Unix 上所有連接埠切換都必須以文字命令（`1`、`2`、`switch`）完成，而非使用 Ctrl 快捷鍵。

---

## 7. 設定與 CLI

### 參數

| 參數 | 預設值 | 說明 |
|---|---|---|
| `port1` | *（必填）* | 第一個序列埠路徑 |
| `port2` | *（必填）* | 第二個序列埠路徑 |
| `-b` / `--baudrate` | `115200` | 鮑率（必須與裝置韌體設定一致） |
| `-t` / `--timeout` | `0.1` | 讀取逾時（秒） |
| `--no-keyboard` | `False` | 停用鍵盤輸入執行緒；純中繼模式 |
| `--list` | `False` | 列舉可用連接埠後結束 |

### 相依性

```bash
pip install pyserial
```

除了 Python 標準函式庫之外，沒有任何其他執行階段相依性。

---

## 8. 平台注意事項

| 功能 | Windows | Linux / macOS |
|---|---|---|
| 鍵盤字元擷取 | `msvcrt.kbhit()` + `msvcrt.getch()` | `select.select([sys.stdin], ...)` + `readline()` |
| Ctrl+按鍵快捷鍵 | `Ctrl+A`（Port1）、`Ctrl+B`（Port2）、`Ctrl+S`（切換） | 不支援；請使用 `1`、`2`、`switch` 文字命令 |
| 埠路徑格式 | `COM3`、`COM10`、... | `/dev/ttyUSB0`、`/dev/ttyACM0`、... |
| 終端機原始模式 | 不需要 | 不需要 |

---

## 9. 序列線設定

兩個埠都以完全相同的固定設定開啟，符合 FluidNC / ESP32 UART 的預設值：

| 參數 | 值 |
|---|---|
| 位元大小 | 8 位元 |
| 同位檢查 | 無 |
| 停止位 | 1 |
| XON/XOFF 流量控制 | 停用 |
| RTS/CTS 流量控制 | 停用 |
| DTR/DSR 流量控制 | 停用 |

這些設定與 `main/modules/serial/esp3d_serial_config.h` 中所設定、韌體端的序列傳輸相符。鮑率是唯一可能需要透過 `-b` 調整的欄位，以符合非預設的韌體設定。

---

## 10. 使用範例

### 列出可用的埠

```bash
python tools/bridge/serial_bridge.py --list
```

### 基本橋接（Linux）

```bash
python tools/bridge/serial_bridge.py /dev/ttyUSB0 /dev/ttyUSB1
```

### 基本橋接（Windows）

```bash
python tools/bridge/serial_bridge.py COM3 COM4
```

### 自訂鮑率

```bash
python tools/bridge/serial_bridge.py /dev/ttyUSB0 /dev/ttyUSB1 -b 250000
```

### 靜默橋接 — 不需鍵盤，適合腳本管線串接

```bash
python tools/bridge/serial_bridge.py COM3 COM4 --no-keyboard
```

### 互動式會話 — 典型工作流程

```
╔════════════════════════════════════════════╗
║   FluidNC Serial Bridge - Bidirectional    ║
╚════════════════════════════════════════════╝

✓ Connected to /dev/ttyUSB0
✓ Connected to /dev/ttyUSB1
Bridge active!

G-code [Port1]> status          <- sends '?' to Port1
[Port1→Port2] <Idle|MPos:0.000,0.000,0.000|FS:0,0>

G-code [Port1]> 2               <- switch target to Port2
   -> Switched to Port2 (/dev/ttyUSB1)

G-code [Port2]> $I              <- send info request to Port2
[Port2→Port1] [VER:3.7.8 FluidNC]

G-code [Port2]> exit
✓ Serial bridge closed.
```

## 11. 與韌體的關係

序列橋接器完全在 PC 端運作——它對 ESP-IDF 韌體沒有任何建置時期的相依性。它在開發工作流程中的角色為：

```mermaid
graph LR
    subgraph Firmware["ESP32 韌體（裝置）"]
        SC["ESP3DSerialClient\nmain/modules/serial/\nesp3d_serial_client.cpp"]
    end

    subgraph PC["開發者電腦"]
        SB["serial_bridge.py\n（此模組）"]
        SIM["fw_simulator.py\n（tools_firmware_simulator）"]
        BT["fluidnc_bt.py / fluidnc_ble.py\n（tools_communication_clients_bt_clients）"]
    end

    SC <-->|"USB / UART"| SB
    SB <-->|"迴環 / 第二連接埠"| SIM
    SC <-->|"Bluetooth SPP/BLE"| BT
```

- **`ESP3DSerialClient`**（`main/modules/serial/esp3d_serial_client.cpp`）——內建的對應實作，它在 ESP32 上持有 UART，並在自己的 FreeRTOS 任務中執行 `esp3d_serial_rx_task`。此橋接器透過 USB 連接到這個裝置。
- **`fw_simulator.py`**（[tools_firmware_simulator.md](tools_firmware_simulator.md)）——可用作橋接器的第二個端點來取代實體裝置，從而以模擬的 FluidNC、grbl 或其他韌體回應進行完全虛擬的整合測試。
- **BT 用戶端**（[tools_communication_clients_bt_clients.md](tools_communication_clients_bt_clients.md)）——當要透過 Bluetooth SPP（`fluidnc_bt.py`、`grblhal_bt.py`）或 BLE（`fluidnc_ble.py`）而非 UART 進行測試時，可作為替代的傳輸用戶端。
- **WebSocket 測試**（[tools_communication_clients_websocket.md](tools_communication_clients_websocket.md)）——當 CNC 傳輸走 WiFi TCP/WebSocket 而非序列埠時使用。

> **傳輸獨占性提醒：** 在預設的韌體建置中，序列埠（UART）是 CNC 傳輸通道，而 WiFi 則提供 WebUI／遠端介面。`SOCKET_CLIENT_SERVICE` 與序列埠在建置層級上是互斥的，並由 `cmake/sanity_check.cmake` 強制執行。完整的連線模型請參閱 `docs/architecture/connection_management.md`。
