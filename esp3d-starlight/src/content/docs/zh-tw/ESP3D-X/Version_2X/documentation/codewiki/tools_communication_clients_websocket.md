---
title: "工具 — 通訊客戶端：WebSocket（`tools_communication_clients_websocket`）"
---

# 工具 — 通訊客戶端：WebSocket（`tools_communication_clients_websocket`）

## 簡介

`tools_communication_clients_websocket` 模組提供一個獨立運作的 Python 開發與測試工具 — `tools/websocket/ws_transfer_test.py` — 其中實作了 **ESP3D WebSocket Protocol V1** 二進位檔案傳輸協定。它以韌體資料 WebSocket 服務所公開的 `/wsdata` WebSocket 端點為目標，是二進位上傳、下載與協定能力探索的主要主機端參考實作。

此工具在開發期間用於驗證韌體的 WebSocket 二進位通道、評估傳輸完整性，以及除錯內部快閃檔案系統與 SD 卡上的檔案 I/O — 全部透過標準 Wi-Fi TCP 連線到實際運作的 pendant 裝置進行。

> **範圍邊界：** 此工具專門針對子協定為 `esp3d-v1`（二進位 V1 協定）的 `/wsdata`。位於 `/ws`、子協定為 `webui-v3` 的 WebUI socket 使用不同的二進位串流格式來傳輸即時狀態更新，不在本文件的討論範圍內。關於本系列中其他的通訊客戶端工具，請參見 [`tools_communication_clients_serial_bridge`](tools_communication_clients_serial_bridge.md) 與 [`tools_communication_clients_bt_clients`](tools_communication_clients_bt_clients.md)。

---

## 架構總覽

```mermaid
graph TD
    CLI["CLI 進入點<br/>(main)"]
    CONN["WebSocket 連線<br/>ws://host:port/wsdata<br/>子協定：esp3d-v1"]
    PROBE["二進位能力偵測<br/>exchange_sr_rs<br/>SR → RS"]
    TEXT["文字通道<br/>ESP720 / ESP740<br/>list_files"]
    BINARY["二進位通道<br/>V1 訊框協定<br/>upload_file / download_file"]
    ABORT["中止處理常式<br/>abort_transfer<br/>CM(A)"]

    CLI --> CONN
    CONN -->|"Welcome TEXT 訊框"| PROBE
    PROBE -->|"binary_capable=True"| BINARY
    PROBE -->|"任何路徑"| TEXT
    BINARY --> ABORT

    subgraph Commands
        CMD_STATUS["status<br/>run_status"]
        CMD_LIST["list<br/>run_list"]
        CMD_UPLOAD["upload<br/>run_upload"]
        CMD_DOWNLOAD["下載<br/>run_download"]
        CMD_ROUNDTRIP["往返<br/>run_roundtrip"]
    end

    CLI --> CMD_STATUS
    CLI --> CMD_LIST
    CLI --> CMD_UPLOAD
    CLI --> CMD_DOWNLOAD
    CLI --> CMD_ROUNDTRIP

    CMD_STATUS --> PROBE
    CMD_LIST --> TEXT
    CMD_UPLOAD --> PROBE
    CMD_UPLOAD --> BINARY
    CMD_DOWNLOAD --> PROBE
    CMD_DOWNLOAD --> BINARY
    CMD_ROUNDTRIP --> PROBE
    CMD_ROUNDTRIP --> BINARY
```

## 模組元件

### 檔案結構

```
tools/websocket/
└── ws_transfer_test.py     # Single-file tool — all logic self-contained
```

### 主要函式

| 函式 | 角色 |
|---|---|
| `main` | CLI 參數解析器與指令分派器 |
| `run_status` | 開啟 WebSocket、執行 SR/RS 偵測，並回報能力 |
| `run_list` | 開啟 WebSocket、傳送 ESP720/ESP740 文字指令，並解析回應 |
| `run_upload` | 開啟 WebSocket、選擇性進行偵測，然後上傳本機檔案 |
| `run_download` | 開啟 WebSocket、選擇性進行偵測，然後下載遠端檔案 |
| `run_roundtrip` | 於同一工作階段中上傳＋下載，然後進行 MD5 比對 |
| `upload_file` | 核心上傳狀態機（SU→US→UP/PU 迴圈→EU→UE） |
| `download_file` | 核心下載狀態機（SD→DS→DP/PD 迴圈→ED/DE） |
| `abort_transfer` | 傳送 CM(A) 中止指令，以中斷進行中的傳輸 |
| `exchange_sr_rs` | 傳送 SR 二元訊框、等待 RS 回應，並傳回解析後的資訊字典 |
| `ensure_binary_file_transfer` | 包裝 `exchange_sr_rs`；失敗時擲出 `WsTransferError` |
| `interpret_rs` | 解析 RS 負載欄位（狀態、版本、進度） |
| `make_frame` | 組出 4 位元組標頭＋負載的二元訊框 |
| `parse_frame` | 將傳入的二元訊框解碼為 (opcode, payload) |
| `recv_binary` | 等待下一個二元 WebSocket 訊息；跳過交錯插入的文字訊框 |
| `recv_text_responses` | 收集文字訊框，直到結束標記、逾時或錯誤停止為止 |
| `recv_json_document` | 累積文字訊框，直到組出有效的 JSON 為止 |
| `list_files` | 傳送 ESP720/ESP740 指令；處理 JSON 或舊版文字回應 |

---

## 通訊協定參考

### 傳輸層

本工具使用 [`websockets`](https://pypi.org/project/websockets/) Python 函式庫進行連線：

| 參數 | 值 |
|---|---|
| URL | `ws://<host>:<port>/wsdata` |
| 子通訊協定 | `esp3d-v1` |
| 第一個訊框 | 來自伺服器的 TEXT 歡迎訊息 |
| 後續訊框 | 二元（V1 通訊協定）或 TEXT（ESP 指令回應） |

### 二元訊框格式

每個二元訊息（雙向皆是）都由固定的 4 位元組標頭，後接選擇性負載：

```
┌──────────────┬──────────────────────┬─────────────────────┐
│  Opcode[2B]  │  Payload Length[2B]  │  Payload[N bytes]   │
│  ASCII chars │  Little-Endian u16   │  (protocol-specific)│
└──────────────┴──────────────────────┴─────────────────────┘
```

- **Opcode**：2 個 ASCII 字元（例如 `SR`、`US`、`DP`）
- **Payload Length**：uint16 小端序 —— 負載中的位元組數
- **Payload**：0 到 N 個位元組，格式依 opcode 而定

### Opcode 表格

| Opcode | 方向 | 意義 |
|---|---|---|
| `SR` | 用戶端 → 伺服器 | 狀態請求（探測） |
| `RS` | 伺服器 → 用戶端 | 狀態回應 |
| `SU` | 用戶端 → 伺服器 | 開始上傳 |
| `US` | 伺服器 → 用戶端 | 上傳開始 ACK |
| `UP` | 用戶端 → 伺服器 | 上傳封包 |
| `PU` | 伺服器 → 用戶端 | 上傳封包 ACK |
| `EU` | 用戶端 → 伺服器 | 上傳結束 |
| `UE` | 伺服器 → 用戶端 | 上傳結束 ACK |
| `SD` | 用戶端 → 伺服器 | 開始下載 |
| `DS` | 伺服器 → 用戶端 | 下載開始 ACK |
| `DP` | 伺服器 → 用戶端 | 下載封包 |
| `PD` | 用戶端 → 伺服器 | 下載封包 ACK |
| `ED` | 伺服器 → 用戶端 | 下載結束 |
| `DE` | 用戶端 → 伺服器 | 下載結束 ACK |
| `NK` | 用戶端 → 伺服器 | 負向 ACK（要求重傳） |
| `CM` | 用戶端 → 伺服器 | 指令（例如 `A` = 中止） |

### 狀態位元組值

大多數 ACK 負載的第一個位元組是狀態指標：

| 位元組 | ASCII | 意義 |
|---|---|---|
| `O` (0x4F) | OK | 操作已接受／成功 |
| `E` (0x45) | ERROR | 一般 I/O 或路徑錯誤 |
| `B` (0x42) | BUSY | 已有其他傳輸進行中 |
| `A` (0x41) | ABORT | 傳輸已中止 |
| `U` (0x55) | UPLOAD | 伺服器目前處於上傳傳輸中 |
| `D` (0x44) | DLOAD | 伺服器目前處於下載傳輸中 |
| `L` (0x4C) | LOGIN | 需要登入：已啟用驗證且該 socket 尚未通過驗證（a14、`S_LOGIN`） |

### 封包大小

上傳封包在每個 `UP` 框架中正好攜帶 `PACKET_SIZE = 1024` 個資料位元組（最後一個封包可能較短）。此常數必須與韌體端的 `ESP3D_WS_TRANSFER_PACKET_SIZE` 一致。

---

## 資料流程圖

### (1) 連線交握

```mermaid
sequenceDiagram
    participant Tool as ws_transfer_test.py
    participant ESP as ESP32 韌體<br/>/wsdata 處理常式

    Tool->>ESP: WebSocket 升級（HTTP GET /wsdata，Sec-WebSocket-Protocol: esp3d-v1）
    ESP-->>Tool: 101 切換通訊協定
    ESP-->>Tool: TEXT "Welcome to ESP3D..."（歡迎訊框）
    opt --pwd PASSWORD（a14）
        Tool->>ESP: TEXT "[ESP500] json=yes pwd=<password>"
        ESP-->>Tool: JSON {"status":"ok","data":"user" 或 "admin"}
    end
    Note over Tool: 交握完成，連線已就緒
```

**驗證（a14）：** ESP 啟用驗證後，每個 `/wsdata` socket 都會先以 guest 身分開始。`open_session()` 會讀取歡迎訊息，並在提供 `--pwd`（使用者或管理員密碼）時，傳送 `[ESP500] json=yes pwd=<password>`（任何帶有有效 `pwd=` 的 ESP 命令都會驗證該 socket；會使用 `[ESP500]` 是因為它會回覆隨後的等級）。密碼錯誤時，工具會以 `ERROR: Login failed` 停止。若未提供 `--pwd`，`SR` 會由 `RS` `L` 回覆：`status` 會回報 **LOGIN REQUIRED**（這是拒絕，而非缺少 V1 支援），而上傳／下載／roundtrip 則會以明確的錯誤停止。範例：`python ws_transfer_test.py --host 192.168.1.100 --port 80 --pwd admin status`。

### (2) 二進位功能探查（SR → RS）

```mermaid
sequenceDiagram
    participant Tool as ws_transfer_test.py
    participant ESP as ESP32 韌體

    Tool->>ESP: BINARY [SR]（make_frame SR，空負載）
    alt RS 在 binary_timeout 內到達（預設 3 秒）
        ESP-->>Tool: BINARY [RS] payload[0]=status_byte，payload[1]=protocol_version
        Note over Tool: interpret_rs → binary_capable=True
    else 逾時
        Note over Tool: interpret_rs → binary_capable=False，timeout=True
    end
```

當狀態為 `OK` 時的 `RS` 負載內容：
```
Byte 0    : status byte (S_OK = 'O')
Byte 1    : protocol version (1 = V1)
```

當狀態為 `UPLOAD` 或 `DLOAD`（可續傳傳輸進行中）時，RS 負載會攜帶擴充的進度資料：
```
Byte 0    : status byte (S_UPLOAD or S_DLOAD)
Bytes 1-4 : total bytes (uint32 LE)
Bytes 5-8 : done bytes (uint32 LE)
Bytes 9-12: last packet ID (uint32 LE)
```

### (3) 檔案上傳流程

```mermaid
sequenceDiagram
    participant Tool as ws_transfer_test.py
    participant ESP as ESP32 韌體

    Tool->>ESP: [SU] path_len + path + name_len + name + file_size(u32 LE)
    ESP-->>Tool: [US] status=OK
    Note over Tool: 開始以 1024 位元組為區塊讀取本機檔案

    loop 針對每個 1024 位元組的區塊
        Tool->>ESP: [UP] packet_id(u32 LE) + data(≤1024 B)
        ESP-->>Tool: [PU] status=OK + ack_packet_id(u32 LE)
    end

    Tool->>ESP: [EU]（無負載資料）
    ESP-->>Tool: [UE] status=OK

    Note over Tool: 上傳完成
```

**SU payload 配置：**
```
Byte 0       : len(path)
Bytes 1..N   : path (UTF-8)
Byte N+1     : len(filename)
Bytes N+2..M : filename (UTF-8)
Bytes M+1..  : file_size (uint32 little-endian)
```

### (4) 檔案下載流程

```mermaid
sequenceDiagram
    participant Tool as ws_transfer_test.py
    participant ESP as ESP32 韌體

    Tool->>ESP: [SD] path_len + path + name_len + name
    ESP-->>Tool: [DS] status=OK + file_size(u32 LE)

    loop 直到收到 ED 為止
        ESP-->>Tool: [DP] packet_id(u32 LE) + data(≤1024 B)
        alt 封包依序
            Tool->>ESP: [PD] status=OK + packet_id(u32 LE)
        else 順序錯誤
            Tool->>ESP: [NK] expected_packet_id(u32 LE)
            Note over ESP: 從預期的 ID 重新傳輸
        end
    end

    ESP-->>Tool: [ED]（檔案結束）
    Tool->>ESP: [DE] status=OK

    Note over Tool: 下載完成，檔案已寫入磁碟
```

### (5) 往返測試流程

```mermaid
sequenceDiagram
    participant Tool as ws_transfer_test.py
    participant ESP as ESP32 韌體

    Note over Tool: 兩種傳輸共用單一 WebSocket 工作階段

    Tool->>ESP: SR 探測
    ESP-->>Tool: RS（可處理二進位）

    Note over Tool: 階段 1 - 上傳
    Tool->>ESP: SU + UP 封包 + EU
    ESP-->>Tool: US + PU ACKs + UE

    Note over Tool: 階段 2 - 下載
    Tool->>ESP: SD + PD ACKs + DE
    ESP-->>Tool: DS + DP 封包 + ED

    Note over Tool: MD5（原始）== MD5（接收）？
```

### (6) 檔案清單流程（文字通道）

```mermaid
sequenceDiagram
    participant Tool as ws_transfer_test.py
    participant ESP as ESP32 韌體

    Note over Tool: 無二進位 SR/RS 探查，僅文字路徑

    alt SD 路徑（以 /sd 開頭）
        Tool->>ESP: 文字 "[ESP740]/sd/gcodes json=yes\n"
    else 快閃路徑
        Tool->>ESP: 文字 "[ESP720]/ json=yes\n"
    end

    ESP-->>Tool: 文字（一或多個包含 JSON 的訊框）
    Note over Tool: recv_json_document 會組裝訊框直到成為有效的 JSON
    Note over Tool: print_listing_from_json 轉譯輸出

    alt --text 旗標（舊版模式）
        Tool->>ESP: 文字 "[ESP720]/ \n"
        ESP-->>Tool: 文字行（D:/dir  F:/file size）
        ESP-->>Tool: TEXT "總數：... 可用：..."
        ESP-->>Tool: TEXT "確定"
    end
```

## 元件互動圖

```mermaid
graph LR
    subgraph Host ["主機（開發者電腦）"]
        CLI["ws_transfer_test.py<br/>CLI 工具"]
        PY["Python asyncio +<br/>websockets 函式庫"]
    end

    subgraph ESP32 ["ESP32 手持操作盒韌體"]
        WS_SRV["WebSocket 資料服務<br/>esp3d_ws_data_service.h<br/>/wsdata 端點"]
        WS_CLIENT["WebSocket 用戶端模組<br/>esp3d_websocket_client.h<br/>（對外連線－此處未使用）"]
        HTTP["HTTP 服務<br/>esp3d_http_service.h"]
        FLASH["Flash 檔案系統<br/>esp3d_flash.h"]
        SD["SD 卡<br/>esp3d_sd.h"]
        GCODE["GCode 主機<br/>esp3d_gcode_host_service.h"]
    end

    CLI -->|"ws://host:port/wsdata"| PY
    PY <-->|"WebSocket 訊框<br/>Binary V1 通訊協定"| WS_SRV
    WS_SRV <--> FLASH
    WS_SRV <--> SD
    HTTP <--> FLASH
    HTTP <--> SD
    WS_CLIENT -->|"對外 CNC 連線"| GCODE
```

> **注意：**此工具會連線至韌體的 **WebSocket 伺服器**（`esp3d_ws_data_service`）。另外一個獨立的 **WebSocket 用戶端**（`esp3d_websocket_client`）是吊掛盒用来連線至 CNC 控制器的對外傳輸通道，與本工具無關。韌體端的對外用戶端請見 [`websocket_client`](websocket_client.md)，完整的伺服器端架構請見 [`Network_&_Web_Services`](Network_and_Web_Services.md)。

---

## 錯誤處理

### `WsTransferError`

這是一個具型別化的例外類別，用以包覆所有預期的通訊協定層失敗。`_run_async()` 包裝器會捕捉它，在輸出到 `stderr` 之後以代碼 `1` 結束。這樣就能將乾淨的協定拒絕（路徑錯誤、檔案缺失、伺服器忙碌）與非預期的 Python 或網路錯誤區分開來。

### ACK 失敗原因

| 狀態 | 含義 | 偵測位置 |
|---|---|---|
| `E` ERROR | 檔案缺失、路徑無效或 I/O 錯誤 | SU、SD、UP、EU 回應 |
| `B` BUSY | 已有其他傳輸進行中 | SU、SD 回應 |
| `A` ABORT | 傳輸已被中止 | SU、SD 回應 |
| Opcode 不符 | 收到非預期的回應 opcode | 任何 ACK 步驟 |
| 負載空白 | ACK 框架到達時沒有狀態位元組 | 任何 ACK 步驟 |
| 封包 ID 不符 | ESP 確認的封包 ID 與送出的不同 | UP/PU 迴圈 |
| 框架過短 | 框架標頭少於 4 位元組 | `parse_frame` |

### 文字回應錯誤中止

`recv_text_responses` 輔助函式會辨識 ESP 傳回的這些字串，將其視為終止性的錯誤狀態（在這些字串之後不會再出現 `ok`）：

- `No SD` — SD 卡缺失或未掛載
- `SD busy` — SD 卡正被其他操作使用中
- `Flash not available` / `Flash partition not mounted`
- `Cannot open :`（字首比對）
- `Path incorrect` / `Path inccorrect`（韌體拼字錯誤的變體也已處理）

---

## CLI 參考

### 安裝

```bash
pip install websockets
```

### 全域選項

| 選項 | 預設值 | 說明 |
|---|---|---|
| `--host` | `192.168.1.100` | ESP32 手持端的 IP 位址 |
| `--port` | `8282` | WebSocket 連接埠 |
| `--binary-timeout` | `3.0` | 等待 SR→RS 二進位回應的秒數 |
| `--skip-binary-check` | false | 在上傳／下載／往返測試前略過 SR/RS 探測 |

### 指令

#### `status` — 二進位功能探測

```bash
python ws_transfer_test.py --host 192.168.1.100 --port 8282 status
python ws_transfer_test.py --host 192.168.1.100 --port 8282 --binary-timeout 5 status
```

執行兩步驟驗證：
1. WebSocket 升級至 `/wsdata`，子通訊協定為 `esp3d-v1` — 檢查資料端點是否存在，以及伺服器是否接受該子通訊協定
2. SR → RS 二進位探測 — 確認伺服器會回應 V1 二進位通訊協定

#### `list` — 目錄清單

```bash
# Flash root — json=yes by default (structured, fast)
python ws_transfer_test.py --host 192.168.1.100 --port 8282 list /
python ws_transfer_test.py --host 192.168.1.100 --port 8282 list /fs   # alias for /

# SD card subdirectory
python ws_transfer_test.py --host 192.168.1.100 --port 8282 list /sd/gcodes

# Print the raw JSON document instead of formatted output
python ws_transfer_test.py --host 192.168.1.100 --port 8282 list / --raw-json

# Legacy line-by-line text mode (no json=yes)
python ws_transfer_test.py --host 192.168.1.100 --port 8282 list / --text
```

使用 `[ESP720]` 表示快閃記憶體路徑，使用 `[ESP740]` 表示 SD 路徑。`/fs` 會正規化為 `/`，以相容於 ESP720。

#### `upload` — 檔案上傳

```bash
python ws_transfer_test.py --host 192.168.1.100 --port 8282 upload myfile.txt /fs
python ws_transfer_test.py --host 192.168.1.100 --port 8282 --skip-binary-check upload myfile.txt /fs
```

先執行 SR/RS 探測（除非使用 `--skip-binary-check`），然後以 1024 位元組的封包串流傳輸檔案，並針對每個封包進行確認。

#### `download` — 檔案下載

```bash
# Save as ./test.txt in the current directory (default)
python ws_transfer_test.py --host 192.168.1.100 --port 8282 download /fs test.txt

# Save to an explicit local path
python ws_transfer_test.py --host 192.168.1.100 --port 8282 download /fs test.txt ./received.txt
```

先執行 SR/RS 探測（除非使用 `--skip-binary-check`），串流傳輸封包並針對每個封包進行 ACK，任何順序錯誤的封包都會傳送 NAK。

#### `roundtrip` — 完整性測試

```bash
python ws_transfer_test.py --host 192.168.1.100 --port 8282 roundtrip myfile.txt /fs
```

在單一 WebSocket 工作階段中：上傳檔案、將其下載回 `.received` 暫存檔案、計算兩個檔案的 MD5、列印通過／失敗結果，並在上傳成功後刪除暫存檔案。若 MD5 不符，則以代碼 `1` 結束。

---

## 處理流程：內部狀態機

### 上傳狀態機

```mermaid
stateDiagram-v2
    [*] --> Connecting
    Connecting --> Probing : WebSocket 開啟＋已收到歡迎訊息
    Probing --> SendingSU : SR→RS 正確（或已略過檢查）
    Probing --> Failed : 未收到 RS／錯誤
    SendingSU --> WaitingUS : 已傳送 SU 訊框
    WaitingUS --> SendingPackets : US 正確
    WaitingUS --> Failed : US 錯誤／忙碌／中止
    SendingPackets --> WaitingPU : 已傳送 UP 封包
    WaitingPU --> SendingPackets : PU 正確（還有更多資料）
    WaitingPU --> SendingEU : PU 正確（最後一個封包）
    WaitingPU --> Failed : PU 錯誤／ID 不符
    SendingEU --> WaitingUE : 已傳送 EU 訊框
    WaitingUE --> Done : UE 正確
    WaitingUE --> Failed : UE 錯誤
    Done --> [*]
    Failed --> [*]
```

### 下載狀態機

```mermaid
stateDiagram-v2
    [*] --> Connecting
    Connecting --> Probing : WebSocket 已開啟 + 收到歡迎訊息
    Probing --> SendingSD : SR→RS 正常（或已略過檢查）
    Probing --> Failed : 未收到 RS／錯誤
    SendingSD --> WaitingDS : 已傳送 SD 訊框
    WaitingDS --> ReceivingPackets : DS 正常（已知 file_size）
    WaitingDS --> Failed : DS 錯誤／忙碌／中止
    ReceivingPackets --> CheckSequence : 收到 DP 封包
    CheckSequence --> SendingPD : 順序正確 → 寫入資料區塊 + 傳送 ACK
    CheckSequence --> SendingNAK : 順序錯誤
    SendingNAK --> ReceivingPackets : 已傳送 NAK → 等待重傳
    SendingPD --> ReceivingPackets : 預期還有更多封包
    ReceivingPackets --> SendingDE : 收到 ED 檔案結束
    SendingDE --> Done : DE 已傳送
    Done --> [*]
    Failed --> [*]
```

---

## 相依性

### 外部（Python）

| 套件 | 用途 |
|---|---|
| `websockets` | 非同步 WebSocket 用戶端（`pip install websockets`） |
| `asyncio` | 所有非同步 I/O 操作的協程執行階段 |
| `argparse` | CLI 參數解析 |
| `hashlib` | 用於往返比對的 MD5 檢查總和計算 |
| `struct` | 訊框標頭與負載欄位的二進位打包／解包 |
| `json` | 解析 ESP720/ESP740 的 JSON 目錄清單 |
| `os`、`sys` | 檔案 I/O、路徑工具與程序結束代碼 |

### 韌體端對應項目

| 韌體元件 | 文件 | 關係 |
|---|---|---|
| `esp3d_ws_data_service.h` | [`websocket_server`](websocket_server.md) | 本工具所連線的 `/wsdata` 伺服器端點 |
| `esp3d_websocket_client.h` | [`websocket_client`](websocket_client.md) | 供 CNC 使用的輸出（outbound）WS 傳輸——為獨立項目，此處未測試 |
| `esp3d_flash.h` | [`Storage_&_Configuration`](Storage_and_Configuration.md) | 上傳／下載時由伺服器端存取的 Flash 檔案系統 |
| `esp3d_sd.h` | [`Storage_&_Configuration`](Storage_and_Configuration.md) | 上傳／下載時由伺服器端存取的 SD 卡 |
| `esp3d_ws_service.h` | [`Network_&_Web_Services`](Network_and_Web_Services.md) | 底層的 WebSocket 伺服器基礎設施 |

---

## 相關模組

| 模組 | 文件 | 備註 |
|---|---|---|
| 序列橋接器 | [`tools_communication_clients_serial_bridge`](tools_communication_clients_serial_bridge.md) | 主機 ↔ 序列橋接器，用於 UART 除錯 |
| BT 用戶端 | [`tools_communication_clients_bt_clients`](tools_communication_clients_bt_clients.md) | BLE/SPP 藍牙測試用戶端 |
| 韌體模擬器 | [`tools_firmware_simulator`](tools_firmware_simulator.md) | 用於離線測試的模擬 CNC 韌體 |
| WebSocket 伺服器 | [`Network_&_Web_Services`](Network_and_Web_Services.md) | 韌體 WS 伺服器（`/wsdata`、`/ws`） |
| WebSocket 用戶端 | [`websocket_client`](websocket_client.md) | 韌體端往 CNC 的輸出 WS 傳輸 |
| 通訊傳輸層 | [`Communication_Transports`](Communication_Transports.md) | 所有韌體傳輸模組總覽 |

---

## 使用說明

### 路徑慣例

| 位置 | 工具路徑參數 | 使用的 ESP 指令 |
|---|---|---|
| Flash 根目錄 | `/` 或 `/fs` | `ESP720`，路徑為 `/` |
| Flash 子目錄 | `/subdir` | `ESP720`，路徑為 `/subdir` |
| SD 根目錄 | `/sd` | `ESP740`，路徑為 `/sd` |
| SD 子目錄 | `/sd/gcodes` | `ESP740`，路徑為 `/sd/gcodes` |

> 對於 `ESP720` 的 Flash 清單，`/fs` 會自動正規化為 `/`，以符合韌體的 VFS 根目錄慣例。

### 交錯的 TEXT 訊框

在二進位傳輸期間，韌體可能隨時主動傳送非請求的 TEXT 訊框（狀態更新、記錄行）。`recv_binary` 輔助函式會自動略過並列印這些訊框，因此不會破壞二進位通訊協定的狀態機。

### 二進位探測逾時

預設的 `--binary-timeout` 為 3 秒，這是刻意設定得很短的。如果伺服器執行的是未啟用資料處理常式的建置版本，RS 訊框永遠不會送達，較長的逾時會讓工具停滯。只有在除錯緩慢或壅塞的網路狀況時，才提高到 5–10 秒。

### 建置旗標相依性

`/wsdata` 二進位傳輸功能僅存在於已編入 WebSocket 資料服務的韌體建置版本中。在執行上傳或下載指令前，請查閱 `docs/features/feature_resource_matrix.md` 與專案的 `CMakeLists.txt` 選項，確認目標建置版本包含此服務。
