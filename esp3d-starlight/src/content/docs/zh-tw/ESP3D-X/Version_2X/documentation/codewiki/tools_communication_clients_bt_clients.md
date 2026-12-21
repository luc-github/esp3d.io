---
title: "藍牙除錯用戶端工具（`tools/bt_client/`）"
---

# 藍牙除錯用戶端工具（`tools/bt_client/`）

## 簡介

`tools_communication_clients_bt_clients` 模組提供三個輕量型的**開發者端桌面 GUI 工具**，可直接在主機 PC 上測試與除錯手持控制器（pendant）的藍牙通訊傳輸層。每個工具都對應一種特定的 CNC 韌體 × 傳輸技術組合，讓開發者能夠模擬手持控制器的連線、檢視原始流量，並重播特定於該韌體的初始化序列 — 無需燒錄或重新建置手持控制器韌體。

| 工具檔案 | 傳輸方式 | 韌體目標 | 相依性 |
|---|---|---|---|
| `fluidnc_ble.py` | BLE (GATT) | FluidNC | `bleak` |
| `fluidnc_bt.py` | BT Classic SPP | FluidNC | `pyserial` |
| `grblhal_bt.py` | BT Classic SPP | grblHAL | `pyserial` |

這三個工具共用相同的設計模式：主執行緒上的 **Tkinter GUI**、**背景接收執行緒**（BLE 則為專用的 asyncio 事件迴圈執行緒），以及以顏色區分的終端機記錄。

> **範圍** — 這些僅為主機端的開發工具，不會在 ESP32 上執行。關於裝置端的傳輸層實作，請參閱 [`tools_communication_clients.md`](tools_communication_clients.md) 以及 [`Communication_Transports.md`](Communication_Transports.md) 中所記錄的韌體模組。

---

## 架構總覽

```mermaid
graph TD
    subgraph "主機電腦 - tools/bt_client/"
        BLE["fluidnc_ble.py\nFluidNcBle"]
        BTF["fluidnc_bt.py\nFluidNcBt"]
        BTG["grblhal_bt.py\nGrblHalBt"]
    end

    subgraph "傳輸函式庫"
        BLEAK["bleak\nBLE GATT 用戶端"]
        PYSERIAL_F["pyserial\n序列埠"]
        PYSERIAL_G["pyserial\n序列埠"]
    end

    subgraph "無線／作業系統"
        BT_RADIO["Bluetooth 無線模組\n（BLE 廣播 + GATT）"]
        COM_PORT["作業系統 COM 埠\n（BT Classic SPP 配對）"]
    end

    subgraph "手持盒韌體 - ESP32"
        BLE_FW["esp3d_bt_ble_client\nBLE GATT 伺服器\n服務 0xFFF0"]
        SPP_FW["esp3d_bt_serial_client\nSPP 伺服器"]
    end

    BLE   --> BLEAK      --> BT_RADIO --> BLE_FW
    BTF   --> PYSERIAL_F --> COM_PORT  --> SPP_FW
    BTG   --> PYSERIAL_G --> COM_PORT  --> SPP_FW
```

### 三款工具共用的設計原則

- **單一視窗的 Tkinter GUI** — 不需要外部 UI 框架；只要安裝了 Python 3 就能在何處執行。
- **非阻塞式 I/O** — 接收工作執行於 daemon 執行緒（SPP 工具）或專用的 asyncio event loop 執行緒（BLE 工具）；Tkinter 主執行緒永遠不會被阻塞。
- **以顏色區分的記錄** — TX 為青色、RX 為綠色、以 `[` 開頭的吊掛內部記錄行為暗灰色、資訊為黃色、錯誤為紅色。
- **帶時間戳記的項目** — 每一行記錄都以 `HH:MM:SS` 作為前置。
- **CLI 預先填入** — 所有工具都接受選擇性的位置引數，可預先填入連線欄位，以便直接以已知的設定啟動。
- **友善的相依性檢查** — 缺少的 Python 套件會在匯入時被偵測到，並在結束前以原生對話框顯示；不會讓使用者看到難懂的 traceback。

---

## 模組元件

### 1. `FluidNcBle` — FluidNC 的 BLE GATT 用戶端（`fluidnc_ble.py`）

#### 目的
連線至吊掛裝置的 BLE 傳輸層（`ESP3DBTBleClient`），並透過 BLE 完整跑一遍 FluidNC 的啟動流程。適合用來驗證 GATT notification 的傳遞、write-without-response 的分塊處理，以及從 PC 進行服務探索。

#### BLE 服務與特徵值對照表

```mermaid
graph LR
    subgraph "GATT 服務 0xFFF0"
        RX["RX 特徵值 0xFFF1\nNotify - CNC 至 PC"]
        TX["TX 特徵值 0xFFF2\nWrite - PC 至 CNC"]
    end
    PC["主機 PC\nFluidNcBle"] -- "write_gatt_char\n無回應，20 位元組區塊" --> TX
    RX -- "BLE notify 回呼\n_on_notify" --> PC
```

| UUID | 方向 | GATT 屬性 | 說明 |
|---|---|---|---|
| `0000fff0-0000-1000-8000-00805f9b34fb` | — | Primary Service | FluidNC BLE 服務 |
| `0000fff1-0000-1000-8000-00805f9b34fb` | CNC → PC | Notify | RX——手持器傳送 CNC 回應 |
| `0000fff2-0000-1000-8000-00805f9b34fb` | PC → CNC | Write (no-resp) | TX——主機傳送 G-code／命令 |
| `00002a00-0000-1000-8000-00805f9b34fb` | 僅掃描 | Read | Generic Access / Device Name（掃描期間的名稱解析） |

#### 執行緒模型

```mermaid
sequenceDiagram
    participant UI as Tkinter 主執行緒
    participant BLE as BLE asyncio 迴圈執行緒
    participant Radio as BLE 無線模組／手持控制器

    UI->>BLE: 透過 run_coroutine_threadsafe 執行 _schedule(coro)
    BLE->>Radio: BleakClient.connect()
    Radio-->>BLE: 已連線
    BLE->>Radio: start_notify(RX_CHAR_UUID, _on_notify)
    BLE->>UI: root.after(0, _on_connected, addr)

    Radio-->>BLE: 通知（CNC 資料）
    BLE->>UI: root.after(0, _log, "RX: ...", tag)

    UI->>BLE: _schedule(_do_write(data))
    BLE->>Radio: write_gatt_char(TX_CHAR_UUID, chunk 0-20 bytes)
    BLE->>Radio: write_gatt_char(TX_CHAR_UUID, chunk 20-40 bytes)
```

- BLE 的 asyncio 事件迴圈會常驻於一個精靈執行緒（`_ble_thread`）中，於建構時啟動一次。
- 所有 BLE 協程皆由 UI 執行緒透過 `_schedule()` → `asyncio.run_coroutine_threadsafe` 提交。
- 所有來自 BLE 執行緒的 UI 更新都使用 `root.after(0, …)`，以安全地回到 Tkinter 執行緒處理。

#### 感知 MTU 的寫入分塊
BLE 的 write-without-response 受交握後的 ATT MTU 限制。`FluidNcBle` 採用保守的 **20 位元組預設值**（BLE 規格所保證的最小負載量），並會拆分每一次寫入：

```python
mtu = 20  # safe BLE default
for i in range(0, len(data), mtu):
    chunk = data[i: i + mtu]
    await self._client.write_gatt_char(TX_CHAR_UUID, chunk, response=False)
```

#### BLE 掃描流程

```mermaid
flowchart TD
    A[使用者點擊 掃描] --> B["BleakScanner.discover\nreturn_adv=True - 8 秒逾時"]
    B --> C{裝置\n無名稱？}
    C -- 是 --> D["_query_device_name\n簡短 GATT 連線\n讀取 0x2A00 - 每台裝置 3 秒逾時"]
    D --> E[合併已解析的名稱]
    C -- 否 --> E
    E --> F["排序：\n1. 具服務 0xFFF0 且標記星號\n2. RSSI 降序"]
    F --> G["填入 Combobox\n預選第一台標記星號的裝置"]
```

#### 關鍵方法

| 方法 | 說明 |
|---|---|
| `_start_scan` / `_do_scan` | 被動＋主動 BLE 掃描、名稱解析、服務篩選 |
| `_query_device_name` | 針對未命名的裝置進行短暫連線，並讀取 GATT Device Name（0x2A00） |
| `_toggle_connect` / `_do_connect` | 使用 `disconnected_callback` 進行連線；在 RX 特徵值上啟動 notify |
| `_do_disconnect` | 優雅地中斷連線；清除 `_client` 參照 |
| `_on_notify` | BLE 通知處理常式；將位元組累積於 `_rx_buf`，遇到 `\n` 時輸出 |
| `_do_write` | 非同步寫入，以 20 位元組 MTU 分段傳送 |
| `_send_raw` | 傳送已組建完成的 `bytes`（用於即時的單一位元組命令） |
| `_send_text_direct` | 傳送具名的 UTF-8 文字命令，並附加 `\n` |
| `_send_text` | 讀取命令輸入欄位，並以文字＋`\n` 傳送 |
| `_send_full_sequence` | 在精靈執行緒中以 300 ms 間隔重播 `INIT_COMMANDS` |
| `_send_hex` | 解析以空格分隔的十六進位權杖，並呼叫 `_send_raw` |

---

### 2. `FluidNcBt` — FluidNC 適用的 BT Classic SPP 用戶端（`fluidnc_bt.py`）

#### 用途
透過配對 Classic Bluetooth SPP 裝置時由作業系統建立的 COM 埠，連線至操作器的 BT Serial 傳輸層（`ESP3DBTSerialClient`）。重現操作器的啟動序列，以驗證 SPP 上完整的 FluidNC 交握流程。

#### 執行緒模型

```mermaid
sequenceDiagram
    participant UI as Tkinter 主執行緒
    participant RX as recv_thread 常駐執行緒
    participant Port as serial.Serial

    UI->>Port: serial.Serial(port, baud, timeout=1)
    UI->>RX: threading.Thread(_recv_loop).start()

    loop 接收迴圈
        RX->>Port: ser.read(256) 阻塞，逾時 1 秒
        Port-->>RX: 來自手控盒的位元組
        RX->>UI: root.after(0, _log, "RX: ...", tag)
    end

    UI->>Port: ser.write(data)－UI 執行緒，少量非阻塞寫入
```

- `_recv_loop` 在 daemon 執行緒中執行；每次最多讀取 256 個位元組，以 `\n` 進行行緩衝，並透過 `root.after` 派送到 UI。
- 所有寫入都在 UI 執行緒上同步進行。序列寫入的量很小（單行命令），不會明顯阻塞 UI。

#### FluidNC 初始化序列
此工具會重現手持控制器（pendant）在啟動時所發送的確切命令序列：

| 順序 | 命令 | 用途 |
|---|---|---|
| 1 | `$I` | 查詢韌體版本資訊 |
| 2 | `$Report/Interval=100` | 將自動回報間隔設為 100 ms |
| 3 | `$planner_blocks` | 查詢規劃器緩衝區大小 |
| 4 | `$10=3` | 啟用完整狀態回報 |

**▶ Full sequence** 按鈕會在 daemon 執行緒中以 200 ms 的命令間隔執行這些命令，避免阻塞 UI。

#### 主要方法

| 方法 | 說明 |
|---|---|
| `_refresh_ports` | 透過 `serial.tools.list_ports` 列舉可用的序列埠 |
| `_connect` | 開啟 `serial.Serial`，啟動 `_recv_loop` 執行緒 |
| `_disconnect` | 停止接收迴圈、關閉埠、重設 UI 狀態 |
| `_recv_loop` | daemon 執行緒：讀取、行緩衝、派送到 UI |
| `_send_raw` | 寫入原始位元組（用於即時單位元組命令） |
| `_send_text_direct` | 寫入具名的 UTF-8 文字命令 + `\n` |
| `_send_text` | 讀取命令輸入欄位，以文字 + `\n` 傳送 |
| `_send_hex` | 解析以空格分隔的十六進位權杖，並呼叫 `_send_raw` |
| `_send_full_sequence` | 在 daemon 執行緒中以 200 ms 間隔重播 `INIT_COMMANDS` |

---

### 3. `GrblHalBt` — 用於 grblHAL 的 BT Classic SPP 用戶端（`grblhal_bt.py`）

#### 用途
當手持控制器針對 **grblHAL** 韌體時，會連線至其 BT Serial 傳輸層。grblHAL 在標準 grbl 命令集之外還使用了其他單位元組即時命令——特別是 MPG 與 Auto-Report 模式切換。此工具透過專用按鈕直接提供這些 grblHAL 專屬命令。

#### grblHAL 即時命令集

| 按鈕標籤 | 位元組值 | grblHAL 含義 |
|---|---|---|
| `0x87 — Status report all` | `\x87` | 擴充狀態回報（所有欄位） |
| `0x8B — MPG toggle` | `\x8B` | 切換 MPG（Manual Pulse Generator，手動脈衝產生器）模式 |
| `0x8C — AR toggle` | `\x8C` | 切換 Auto-Report 模式 |
| `0x18 — Soft reset` | `\x18` | 軟體重設（與標準 grbl 相同） |
| `! — Feed hold` | `!` | 進給保持 |
| `~ — Cycle start` | `~` | 循環啟動／繼續 |
| `0x85 — Jog cancel` | `\x85` | 取消 jog |
| `? — Status query` | `?` | 行內狀態查詢 |

> **注意：** `0x8B`（MPG 切換）對手持控制器的操作流程特別重要。grblHAL 要求先取得 MPG token，才會接受來自外部手持控制器的 jog 命令。此按鈕讓開發人員在沒有實體手持控制器在場的情況下，也能確認 token 交握。

#### 執行緒模型
與 `FluidNcBt` 相同：daemon 接收執行緒從序列埠讀取，並透過 `root.after` 將各行派送到 UI 執行緒。所有寫入都在 UI 執行緒上同步進行。

#### 主要方法

| 方法 | 說明 |
|---|---|
| `_refresh_ports` | 透過 `serial.tools.list_ports` 列舉 COM 埠 |
| `_connect` / `_disconnect` | 開啟／關閉 `serial.Serial`，管理接收執行緒 |
| `_recv_loop` | daemon 執行緒：讀取、行緩衝、派送（所有 RX 都以 lime 顯示——不區分淡色 log） |
| `_send_raw` | 寫入原始位元組，並記錄十六進位格式的 log 行 |
| `_send_text` | 讀取輸入欄位，以 UTF-8 文字 + `\n` 傳送 |
| `_send_hex` | 解析以空格分隔的十六進位權杖，並呼叫 `_send_raw` |

---

## 跨工具功能比較

| 功能 | `fluidnc_ble.py` | `fluidnc_bt.py` | `grblhal_bt.py` |
|---|:---:|:---:|:---:|
| Tkinter GUI | ✓ | ✓ | ✓ |
| 依顏色區分的時間戳記 log | ✓ | ✓ | ✓ |
| 手動文字命令輸入 | ✓ | ✓ | ✓ |
| 十六進位位元組傳送器 | ✓ | ✓ | ✓ |
| 單位元組即時命令 | ✓ | ✓ | ✓ |
| 清除 log 按鈕 | ✓ | ✓ | ✓ |
| CLI 參數預先填入 | ✓ | ✓ | ✓ |
| 缺少相依性的對話框 | ✓ | ✓ | ✓ |
| BLE 裝置掃描器（RSSI + 服務篩選） | ✓ | — | — |
| GATT 裝置名稱解析（0x2A00） | ✓ | — | — |
| asyncio 事件迴圈執行緒 | ✓ | — | — |
| 感知 MTU 的 20 位元組寫入分塊 | ✓ | — | — |
| 在 RX 特徵值上訂閱 Notify | ✓ | — | — |
| COM 埠列舉 | — | ✓ | ✓ |
| 鮑率選擇器（9600–921600） | — | ✓ | ✓ |
| FluidNC 初始化序列重播 | ✓ | ✓ | — |
| 手持控制器 `[…]` 行的淡色 log 樣式 | ✓ | ✓ | — |
| grblHAL MPG / AR 切換按鈕 | — | — | ✓ |

## 資料流程圖

### BLE 用戶端（`fluidnc_ble.py`）

```mermaid
sequenceDiagram
    participant User
    participant UI as Tkinter 使用者介面
    participant BLE as BLE asyncio 執行緒
    participant Pendant as ESP32 Pendant BLE GATT 伺服器

    User->>UI: 點擊掃描
    UI->>BLE: _schedule(_do_scan)
    BLE->>Pendant: BleakScanner.discover 8 秒
    Pendant-->>BLE: 廣播訊息 - 服務 0xFFF0
    BLE->>UI: _on_scan_done - 組合方塊預先選取帶星號的裝置

    User->>UI: 點擊連線
    UI->>BLE: _schedule(_do_connect(addr))
    BLE->>Pendant: BleakClient.connect()
    Pendant-->>BLE: 已連線
    BLE->>Pendant: start_notify(0xFFF1, _on_notify)
    BLE->>UI: _on_connected - 狀態 "已連線" 萊姆綠

    User->>UI: 點擊 "? 狀態查詢"
    UI->>BLE: _schedule(_do_write(b"?"))
    BLE->>Pendant: write_gatt_char(0xFFF2, b"?")
    Pendant-->>BLE: notify(0xFFF1, b"<Idle|MPos:...>\n")
    BLE->>UI: root.after(0, _log, "RX: <Idle|...>", "rx")
    UI->>User: 記錄中的萊姆綠行
```

### SPP 用戶端（`fluidnc_bt.py` / `grblhal_bt.py`）

```mermaid
sequenceDiagram
    participant User
    participant UI as Tkinter 使用者介面
    participant RX as recv_thread
    participant Port as serial.Serial
    participant Pendant as ESP32 Pendant BT SPP Server

    User->>UI: 按一下 Connect - COM5，鮑率 115200
    UI->>Port: serial.Serial("COM5", 115200, timeout=1)
    UI->>RX: 啟動 recv_thread 常駐執行緒

    loop 接收迴圈
        RX->>Port: ser.read(256)
        Port-->>RX: 來自 Pendant 的位元組
        RX->>UI: root.after(0, _log, "RX: ...", tag)
    end

    User->>UI: 按一下 ! Feed hold
    UI->>Port: ser.write(b"!")
    UI->>UI: _log("TX: [! Feed hold]  bytes: 21", "tx")

    User->>UI: 點擊 Full sequence
    UI->>UI: 啟動 daemon 執行緒
    loop INIT_COMMANDS 間隔 200 ms
        UI->>Port: ser.write("$I\n")
        UI->>Port: ser.write("$Report/Interval=100\n")
        UI->>Port: ser.write("$planner_blocks\n")
        UI->>Port: ser.write("$10=3\n")
    end
```

## 韌體傳輸端對應元件

這些桌面工具會驅動裝置端相對應的韌體模組：

| 桌面工具 | 韌體模組 | 原始碼路徑 |
|---|---|---|
| `fluidnc_ble.py` | `ESP3DBTBleClient` | `main/modules/bt_ble/esp3d_bt_ble_client.cpp` |
| `fluidnc_bt.py` | `ESP3DBTSerialClient` | `main/modules/bt_serial/esp3d_bt_serial_client.cpp` |
| `grblhal_bt.py` | `ESP3DBTSerialClient` | `main/modules/bt_serial/esp3d_bt_serial_client.cpp` |

韌體端的 BLE GATT 伺服器會註冊與 `fluidnc_ble.py` 相連的相同服務（`0xFFF0`）與特徵值（`0xFFF1` notify、`0xFFF2` write）。由 `ESP3DBTSerialClient` 所曝光的 SPP 伺服器，則是作業系統進行配對、並以 COM 埠形式呈現給 `fluidnc_bt.py` 與 `grblhal_bt.py` 的對象。

關於裝置端的生命週期、FreeRTOS 任務細節與連線狀態機，請參見 [`bluetooth_ble.md`](bluetooth_ble.md) 與 [`bluetooth_serial.md`](bluetooth_serial.md)。

> **建置限制提醒** —— 在此開發板上，Bluetooth 與 WiFi 為互斥（無 PSRAM）。若有啟用 BT 傳輸的吊掛式（pendant）建置，WiFi 將會被停用。請參見 `cmake/sanity_check.cmake` 以及專案文件中的功能資源矩陣。

---

## 相依性與安裝

```mermaid
graph LR
    BLE_TOOL["fluidnc_ble.py"] --> BLEAK["bleak\npip install bleak"]
    BT_TOOL1["fluidnc_bt.py"] --> PYSERIAL["pyserial\npip install pyserial"]
    BT_TOOL2["grblhal_bt.py"] --> PYSERIAL
    BLEAK --> TKINTER["tkinter\nPython 標準函式庫 - 無需安裝"]
    PYSERIAL --> TKINTER
```

| 工具 | 安裝指令 | 最低 Python 版本 |
|---|---|---|
| `fluidnc_ble.py` | `pip install bleak` | 3.8 |
| `fluidnc_bt.py` | `pip install pyserial` | 3.6 |
| `grblhal_bt.py` | `pip install pyserial` | 3.6 |

`tkinter` 是 Python 標準函式庫的一部分。在 Debian/Ubuntu Linux 上可能需要另外安裝套件：`sudo apt install python3-tk`。

---

## 使用方式

### `fluidnc_ble.py`

```bash
# Interactive — open GUI, scan for devices manually
python tools/bt_client/fluidnc_ble.py

# Pre-seed with a known MAC address (skips the scan step)
python tools/bt_client/fluidnc_ble.py AA:BB:CC:DD:EE:FF

# Pre-seed with a device label as shown in the scan combobox
python tools/bt_client/fluidnc_ble.py "FluidNC BLE  [AA:BB:CC:DD:EE:FF]"
```

**典型工作流程：**
1. 按一下 **Scan**——收集 BLE 廣播 8 秒，並透過 GATT 解析未命名裝置的名稱。
2. 廣播服務 `0xFFF0` 的裝置會標示為 **★** 並排到最前面；選取其中一個。
3. 按一下 **Connect**——訂閱 `0xFFF1`（RX 特徵值）的通知。
4. 使用 **Real-time commands** 進行即時的單位元組控制（`?`、`!`、`~`、軟體重置、取消行進）。
5. 使用單一的 **Init sequence** 按鈕或 **▶ Full sequence**，重播手持盒的啟動流程。
6. 在 **Command** 欄位中輸入任意的 G-code 或 `$` 指令，然後按 Enter 或 **Send**。
7. 使用 **Hex** 欄位進行原始位元組注入（例如 `18` 代表 `\x18` 軟體重置）。

### `fluidnc_bt.py`

```bash
# Interactive
python tools/bt_client/fluidnc_bt.py

# Pre-seed COM port only (baud defaults to 115200)
python tools/bt_client/fluidnc_bt.py COM5

# Pre-seed COM port and baud rate
python tools/bt_client/fluidnc_bt.py COM5 115200
```

**平台備註：** 在 Windows 上，請透過 *Bluetooth & devices → Add device* 來配對控制盒。配對完成後，裝置管理員中會在 *Ports (COM & LPT)* 之下出現一個新的 COM 埠。在 Linux/macOS 上，請使用 BlueZ 堆疊（`rfcomm bind`）或 BlueZ 的 D-Bus API 建立 `/dev/rfcomm*` 裝置，並在下拉選單中選取它。

### `grblhal_bt.py`

```bash
# Interactive
python tools/bt_client/grblhal_bt.py

# Pre-seed COM port
python tools/bt_client/grblhal_bt.py COM5

# Pre-seed COM port and baud rate
python tools/bt_client/grblhal_bt.py COM5 115200
```

**grblHAL MPG 權杖工作流程：**
1. 連線到手輪的 SPP COM 埠。
2. 按一下 **0x8B — MPG toggle** 以取得 MPG 手輪權杖。
3. 韌體會以狀態報告回應，確認 MPG 模式已啟用。
4. 傳送點動指令，或使用 `?` 輪詢狀態。
5. 完成後再按一下 **0x8B**，即可釋放權杖。

---

## 日誌色彩配置

三個工具都使用相同的色彩慣例：

| 色彩 | 標籤 | 意義 |
|---|---|---|
| 青色 | `tx` | 由 PC 傳送至手輪的資料 |
| 萊姆綠 | `rx` | 從手輪收到的 CNC 韌體回應 |
| 暗灰色 `#606060` | `rx_log` | 以 `[` 開頭的手輪內部記錄行——僅限 FluidNC 工具 |
| 黃色 | `info` | 連線事件、掃描結果、程序標題 |
| 紅色 | `err` | 錯誤、連線中斷、無效輸入 |

---

## 相關文件

- [`tools_communication_clients.md`](tools_communication_clients.md) — 上層模組；所有通訊用戶端工具總覽
- [`tools_communication_clients_serial_bridge.md`](tools_communication_clients_serial_bridge.md) — `tools/bridge/serial_bridge.py`
- [`bluetooth_ble.md`](bluetooth_ble.md) — 裝置端 `ESP3DBTBleClient` 韌體模組（GATT 伺服器生命週期、FreeRTOS 任務）
- [`bluetooth_serial.md`](bluetooth_serial.md) — 裝置端 `ESP3DBTSerialClient` 韌體模組（SPP 伺服器生命週期、GAP/SPP 回呼）
- [`Communication_Transports.md`](Communication_Transports.md) — 所有傳輸模組總覽
- [`tools_firmware_simulator.md`](tools_firmware_simulator.md) — PC 端 CNC 韌體模擬器（序列埠，互補工具）
