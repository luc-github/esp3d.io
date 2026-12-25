---
title: "工具 — 通信客户端：WebSocket（`tools_communication_clients_websocket`）"
---

# 工具 — 通信客户端：WebSocket（`tools_communication_clients_websocket`）

## 简介

`tools_communication_clients_websocket` 模块提供了一个独立的 Python 开发与测试工具 —— `tools/websocket/ws_transfer_test.py` —— 它实现了 **ESP3D WebSocket 协议 V1** 二进制文件传输协议。该工具面向固件数据 WebSocket 服务所暴露的 `/wsdata` WebSocket 端点，是二进制上传、下载以及协议能力探测的主要主机端参考实现。

在开发过程中，该工具用于验证固件的 WebSocket 二进制通道、评估传输完整性，并调试内部闪存文件系统与 SD 卡上的文件读写 —— 所有这些操作都通过标准的 Wi-Fi TCP 连接在一台正在运行的手持控制器设备上进行。

> **范围边界：** 该工具仅面向使用 `esp3d-v1` 子协议（二进制 V1 协议）的 `/wsdata`。位于 `/ws`、使用 `webui-v3` 子协议的 WebUI socket 采用不同的二进制流格式来传输实时状态更新，不在本文讨论范围内。关于本系列中的其他通信客户端工具，请参阅 [`tools_communication_clients_serial_bridge`](tools_communication_clients_serial_bridge.md) 和 [`tools_communication_clients_bt_clients`](tools_communication_clients_bt_clients.md)。

---

## 架构概述

```mermaid
graph TD
    CLI["CLI 入口点<br/>(main)"]
    CONN["WebSocket 连接<br/>ws://host:port/wsdata<br/>子协议：esp3d-v1"]
    PROBE["二进制能力探测<br/>exchange_sr_rs<br/>SR → RS"]
    TEXT["文本通道<br/>ESP720 / ESP740<br/>list_files"]
    BINARY["二进制通道<br/>V1 帧协议<br/>upload_file / download_file"]
    ABORT["中止处理器<br/>abort_transfer<br/>CM(A)"]

    CLI --> CONN
    CONN -->|"Welcome TEXT 帧"| PROBE
    PROBE -->|"binary_capable=True"| BINARY
    PROBE -->|"任意路径"| TEXT
    BINARY --> ABORT

    subgraph Commands
        CMD_STATUS["status<br/>run_status"]
        CMD_LIST["list<br/>run_list"]
        CMD_UPLOAD["upload<br/>run_upload"]
        CMD_DOWNLOAD["下载<br/>run_download"]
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

---

## 模块组件

### 文件结构

```
tools/websocket/
└── ws_transfer_test.py     # Single-file tool — all logic self-contained
```

### 关键函数

| 函数 | 作用 |
|---|---|
| `main` | CLI 参数解析器与命令分发器 |
| `run_status` | 打开 WebSocket，执行 SR/RS 探测，报告能力 |
| `run_list` | 打开 WebSocket，发送 ESP720/ESP740 文本命令，解析响应 |
| `run_upload` | 打开 WebSocket，可选执行探测，然后上传本地文件 |
| `run_download` | 打开 WebSocket，可选执行探测，然后下载远程文件 |
| `run_roundtrip` | 在同一会话中上传 + 下载，然后进行 MD5 比较 |
| `upload_file` | 核心上传状态机（SU→US→UP/PU 循环→EU→UE） |
| `download_file` | 核心下载状态机（SD→DS→DP/PD 循环→ED/DE） |
| `abort_transfer` | 发送 CM(A) 中止命令，以中断正在进行的传输 |
| `exchange_sr_rs` | 发送 SR 二进制帧，等待 RS 响应，返回解析后的信息字典 |
| `ensure_binary_file_transfer` | 包装 `exchange_sr_rs`；失败时抛出 `WsTransferError` |
| `interpret_rs` | 解析 RS 负载字段（状态、版本、进度） |
| `make_frame` | 构建 4 字节头部 + 负载的二进制帧 |
| `parse_frame` | 将传入的二进制帧解码为 (opcode, payload) |
| `recv_binary` | 等待下一条二进制 WebSocket 消息；跳过交错的文本帧 |
| `recv_text_responses` | 收集文本帧，直到结束标记、超时或错误停止 |
| `recv_json_document` | 累积文本帧，直到组装出有效的 JSON |
| `list_files` | 发送 ESP720/ESP740 命令；处理 JSON 或旧版文本响应 |

---

## 协议参考

### 传输层

该工具使用 [`websockets`](https://pypi.org/project/websockets/) Python 库进行连接：

| 参数 | 值 |
|---|---|
| URL | `ws://<host>:<port>/wsdata` |
| 子协议 | `esp3d-v1` |
| 首帧 | 服务器发来的 TEXT 欢迎消息 |
| 后续帧 | 二进制（V1 协议）或 TEXT（ESP 命令响应） |

### 二进制帧格式

每条二进制消息（双向皆是）都由固定的 4 字节头部加上可选负载组成：

```
┌──────────────┬──────────────────────┬─────────────────────┐
│  Opcode[2B]  │  Payload Length[2B]  │  Payload[N bytes]   │
│  ASCII chars │  Little-Endian u16   │  (protocol-specific)│
└──────────────┴──────────────────────┴─────────────────────┘
```

- **操作码**：2 个 ASCII 字符（例如 `SR`、`US`、`DP`）
- **负载长度**：uint16 小端序 —— 负载中的字节数
- **负载**：0 到 N 字节，格式取决于操作码

### 操作码表

| 操作码 | 方向 | 含义 |
|---|---|---|
| `SR` | 客户端 → 服务器 | 状态请求（探测） |
| `RS` | 服务器 → 客户端 | 状态响应 |
| `SU` | 客户端 → 服务器 | 开始上传 |
| `US` | 服务器 → 客户端 | 上传开始 ACK |
| `UP` | 客户端 → 服务器 | 上传数据包 |
| `PU` | 服务器 → 客户端 | 上传数据包 ACK |
| `EU` | 客户端 → 服务器 | 结束上传 |
| `UE` | 服务器 → 客户端 | 上传结束 ACK |
| `SD` | 客户端 → 服务器 | 开始下载 |
| `DS` | 服务器 → 客户端 | 下载开始 ACK |
| `DP` | 服务器 → 客户端 | 下载数据包 |
| `PD` | 客户端 → 服务器 | 下载数据包 ACK |
| `ED` | 服务器 → 客户端 | 结束下载 |
| `DE` | 客户端 → 服务器 | 下载结束 ACK |
| `NK` | 客户端 → 服务器 | 否定确认（请求重传） |
| `CM` | 客户端 → 服务器 | 命令（例如 `A` = 中止） |

### 状态字节值

大多数 ACK 负载的第一个字节是状态指示符：

| 字节 | ASCII | 含义 |
|---|---|---|
| `O` (0x4F) | OK | 操作已接受 / 成功 |
| `E` (0x45) | ERROR | 一般 I/O 或路径错误 |
| `B` (0x42) | BUSY | 已有另一个传输正在进行 |
| `A` (0x41) | ABORT | 传输已被中止 |
| `U` (0x55) | UPLOAD | 服务器当前处于上传传输中 |
| `D` (0x44) | DLOAD | 服务器当前处于下载传输中 |
| `L` (0x4C) | LOGIN | 需要登录：已启用身份验证且该套接字未通过身份验证（a14，`S_LOGIN`） |

### 数据包大小

每个 `UP` 帧的上传数据包恰好携带 `PACKET_SIZE = 1024` 个数据字节（最后一个数据包可能更短）。该常量必须与固件端的 `ESP3D_WS_TRANSFER_PACKET_SIZE` 保持一致。

---

## 数据流图

### (1) 连接握手

```mermaid
sequenceDiagram
    participant Tool as ws_transfer_test.py
    participant ESP as ESP32 固件<br/>/wsdata 处理程序

    Tool->>ESP: WebSocket 升级（HTTP GET /wsdata，Sec-WebSocket-Protocol: esp3d-v1）
    ESP-->>Tool: 101 切换协议
    ESP-->>Tool: TEXT "Welcome to ESP3D..."（欢迎帧）
    opt --pwd PASSWORD（a14）
        Tool->>ESP: TEXT "[ESP500] json=yes pwd=<password>"
        ESP-->>Tool: JSON {"status":"ok","data":"user" 或 "admin"}
    end
    Note over Tool: 握手完成 - 连接就绪
```

**身份验证（a14）：** 当 ESP 上启用了身份验证时，每个 `/wsdata` 套接字都以访客身份启动。`open_session()` 读取欢迎信息，并在给出 `--pwd`（用户密码或管理员密码）时发送 `[ESP500] json=yes pwd=<password>`（任何带有有效 `pwd=` 的 ESP 命令都会对该套接字完成身份验证；之所以使用 `[ESP500]`，是因为它会返回相应的级别）。密码错误时，工具会以 `ERROR: Login failed` 停止。若未提供 `--pwd`，`SR` 会由 `RS` `L` 应答：`status` 报告 **LOGIN REQUIRED**（这是一次拒绝，而不是缺少 V1 支持），并且上传 / 下载 / 往返测试都会以明确的错误停止。示例：`python ws_transfer_test.py --host 192.168.1.100 --port 80 --pwd admin status`。

### (2) 二进制能力探测（SR → RS）

```mermaid
sequenceDiagram
    participant Tool as ws_transfer_test.py
    participant ESP as ESP32 固件

    Tool->>ESP: BINARY [SR]（make_frame SR，空载荷）
    alt RS 在 binary_timeout（默认 3 秒）内到达
        ESP-->>Tool: BINARY [RS] payload[0]=status_byte，payload[1]=protocol_version
        Note over Tool: interpret_rs → binary_capable=True
    else 超时
        Note over Tool: interpret_rs → binary_capable=False，timeout=True
    end
```

状态为 `OK` 时的 `RS` 载荷：
```
Byte 0    : status byte (S_OK = 'O')
Byte 1    : protocol version (1 = V1)
```

当状态为 `UPLOAD` 或 `DLOAD`（正在进行可续传传输）时，RS 载荷携带扩展的进度数据：
```
Byte 0    : status byte (S_UPLOAD or S_DLOAD)
Bytes 1-4 : total bytes (uint32 LE)
Bytes 5-8 : done bytes (uint32 LE)
Bytes 9-12: last packet ID (uint32 LE)
```

### (3) 文件上传流程

```mermaid
sequenceDiagram
    participant Tool as ws_transfer_test.py
    participant ESP as ESP32 固件

    Tool->>ESP: [SU] path_len + path + name_len + name + file_size(u32 LE)
    ESP-->>Tool: [US] status=OK
    Note over Tool: 开始以 1024 字节为单位分块读取本地文件

    loop 对于每个 1024 字节的数据块
        Tool->>ESP: [UP] packet_id(u32 LE) + data(≤1024 B)
        ESP-->>Tool: [PU] status=OK + ack_packet_id(u32 LE)
    end

    Tool->>ESP: [EU]（无负载）
    ESP-->>Tool: [UE] status=OK

    Note over Tool: 上传完成
```

**SU 载荷布局：**
```
Byte 0       : len(path)
Bytes 1..N   : path (UTF-8)
Byte N+1     : len(filename)
Bytes N+2..M : filename (UTF-8)
Bytes M+1..  : file_size (uint32 little-endian)
```

### (4) 文件下载流程

```mermaid
sequenceDiagram
    participant Tool as ws_transfer_test.py
    participant ESP as ESP32 固件

    Tool->>ESP: [SD] path_len + path + name_len + name
    ESP-->>Tool: [DS] status=OK + file_size(u32 LE)

    loop 直到收到 ED
        ESP-->>Tool: [DP] packet_id(u32 LE) + data(≤1024 B)
        alt 数据包按顺序
            Tool->>ESP: [PD] status=OK + packet_id(u32 LE)
        else 数据包顺序错误
            Tool->>ESP: [NK] expected_packet_id(u32 LE)
            Note over ESP: 从期望的 ID 重新发送
        end
    end

    ESP-->>Tool: [ED]（文件结束）
    Tool->>ESP: [DE] status=OK

    Note over Tool: 下载完成，文件已写入磁盘
```

### (5) 往返测试流程

```mermaid
sequenceDiagram
    participant Tool as ws_transfer_test.py
    participant ESP as ESP32 固件

    Note over Tool: 两种传输共用单个 WebSocket 会话

    Tool->>ESP: SR 探测
    ESP-->>Tool: RS（支持二进制）

    Note over Tool: 阶段 1 - 上传
    Tool->>ESP: SU + UP 数据包 + EU
    ESP-->>Tool: US + PU ACK + UE

    Note over Tool: 阶段 2 - 下载
    Tool->>ESP: SD + PD ACK + DE
    ESP-->>Tool: DS + DP 数据包 + ED

    Note over Tool: MD5(原始) == MD5(接收)？
```

### (6) 文件列表流程（文本通道）

```mermaid
sequenceDiagram
    participant Tool as ws_transfer_test.py
    participant ESP as ESP32 固件

    Note over Tool: 无二进制 SR/RS 探测 - 仅文本路径

    alt SD 路径（以 /sd 开头）
        Tool->>ESP: 文本 "[ESP740]/sd/gcodes json=yes\n"
    else Flash 路径
        Tool->>ESP: 文本 "[ESP720]/ json=yes\n"
    end

    ESP-->>Tool: 文本（包含 JSON 的一个或多个帧）
    Note over Tool: recv_json_document 组装各帧直到得到有效 JSON
    Note over Tool: print_listing_from_json 渲染输出

    alt --text 标志（旧版模式）
        Tool->>ESP: 文本 "[ESP720]/ \n"
        ESP-->>Tool: 文本行（D:/dir  F:/file 大小）
        ESP-->>Tool: TEXT "总计：... 可用：..."
        ESP-->>Tool: TEXT "ok"
    end
```

---

## 组件交互图

```mermaid
graph LR
    subgraph Host ["主机（开发者计算机）"]
        CLI["ws_transfer_test.py<br/>命令行工具"]
        PY["Python asyncio +<br/>websockets 库"]
    end

    subgraph ESP32 ["ESP32 Pendant 固件"]
        WS_SRV["WebSocket 数据服务<br/>esp3d_ws_data_service.h<br/>/wsdata 端点"]
        WS_CLIENT["WebSocket 客户端模块<br/>esp3d_websocket_client.h<br/>（出站，此处未使用）"]
        HTTP["HTTP 服务<br/>esp3d_http_service.h"]
        FLASH["Flash 文件系统<br/>esp3d_flash.h"]
        SD["SD 卡<br/>esp3d_sd.h"]
        GCODE["GCode 主机<br/>esp3d_gcode_host_service.h"]
    end

    CLI -->|"ws://host:port/wsdata"| PY
    PY <-->|"WebSocket 帧<br/>Binary V1 协议"| WS_SRV
    WS_SRV <--> FLASH
    WS_SRV <--> SD
    HTTP <--> FLASH
    HTTP <--> SD
    WS_CLIENT -->|"外发 CNC 连接"| GCODE
```

> **注意：** 此工具连接的是固件的 **WebSocket 服务器**（`esp3d_ws_data_service`）。独立的 **WebSocket 客户端**（`esp3d_websocket_client`）是手持控制器用于连接 CNC 控制器的出站传输方式，与该工具无关。有关固件侧的出站客户端，请参阅 [`websocket_client`](websocket_client.md)；有关完整的服务器端架构，请参阅 [`Network_&_Web_Services`](Network_and_Web_Services.md)。

---

## 错误处理

### `WsTransferError`

这是一个带类型的异常类，用于封装所有可预期的协议层失败。`_run_async()` 包装器会捕获它，在输出到 `stderr` 后以代码 `1` 退出。这样就能把干净的协议拒绝（路径错误、文件缺失、服务器繁忙）与意外的 Python 或网络错误区分开来。

### ACK 失败原因

| 状态 | 含义 | 检测位置 |
|---|---|---|
| `E` ERROR | 文件缺失、路径无效或 I/O 错误 | SU、SD、UP、EU 响应 |
| `B` BUSY | 已有另一项传输正在进行 | SU、SD 响应 |
| `A` ABORT | 传输被中止 | SU、SD 响应 |
| 操作码不匹配 | 收到意外的响应操作码 | 任意 ACK 步骤 |
| 空负载 | ACK 帧到达时没有状态字节 | 任意 ACK 步骤 |
| 数据包 ID 不匹配 | ESP 确认的数据包 ID 与发送的不同 | UP/PU 循环 |
| 帧过短 | 帧头少于 4 字节 | `parse_frame` |

### 文本响应错误终止

`recv_text_responses` 辅助函数会识别来自 ESP 的以下字符串，并将其视为终止性错误状态（其后不会再期待 `ok`）：

- `No SD` — SD 卡缺失或未挂载
- `SD busy` — SD 卡正被其他操作占用
- `Flash not available` / `Flash partition not mounted`
- `Cannot open :`（前缀匹配）
- `Path incorrect` / `Path inccorrect`（固件中的拼写错误变体也已处理）

---

## CLI 参考

### 安装

```bash
pip install websockets
```

### 全局选项

| 选项 | 默认值 | 说明 |
|---|---|---|
| `--host` | `192.168.1.100` | ESP32 手持控制器的 IP 地址 |
| `--port` | `8282` | WebSocket 端口 |
| `--binary-timeout` | `3.0` | 等待 SR→RS 二进制响应的秒数 |
| `--skip-binary-check` | false | 在上传/下载/往返测试前跳过 SR/RS 探测 |

### 命令

#### `status` — 二进制功能探测

```bash
python ws_transfer_test.py --host 192.168.1.100 --port 8282 status
python ws_transfer_test.py --host 192.168.1.100 --port 8282 --binary-timeout 5 status
```

执行两步验证：
1. 使用子协议 `esp3d-v1` 将 WebSocket 升级到 `/wsdata` —— 检查数据端点是否存在，以及服务器是否接受该子协议
2. SR → RS 二进制探测 —— 确认服务器响应 V1 二进制协议

#### `list` — 目录列表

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

使用 `[ESP720]` 表示闪存路径，`[ESP740]` 表示 SD 路径。为兼容 ESP720，`/fs` 会被规范化为 `/`。

#### `upload` — 文件上传

```bash
python ws_transfer_test.py --host 192.168.1.100 --port 8282 upload myfile.txt /fs
python ws_transfer_test.py --host 192.168.1.100 --port 8282 --skip-binary-check upload myfile.txt /fs
```

先运行 SR/RS 探测（除非使用 `--skip-binary-check`），然后以 1024 字节的数据包流式传输文件，每个数据包都有确认。

#### `download` — 文件下载

```bash
# Save as ./test.txt in the current directory (default)
python ws_transfer_test.py --host 192.168.1.100 --port 8282 download /fs test.txt

# Save to an explicit local path
python ws_transfer_test.py --host 192.168.1.100 --port 8282 download /fs test.txt ./received.txt
```

先运行 SR/RS 探测（除非使用 `--skip-binary-check`），以数据包流式传输并逐包 ACK，对任何乱序的数据包发送 NAK。

#### `roundtrip` — 完整性测试

```bash
python ws_transfer_test.py --host 192.168.1.100 --port 8282 roundtrip myfile.txt /fs
```

在单个 WebSocket 会话中：上传文件，再将其下载回一个 `.received` 临时文件，计算两个文件的 MD5，打印通过/失败结果，并在成功时删除临时文件。MD5 不匹配时以代码 `1` 退出。

---

## 处理流程：内部状态机

### 上传状态机

```mermaid
stateDiagram-v2
    [*] --> Connecting
    Connecting --> Probing : WebSocket 已打开 + 收到欢迎信息
    Probing --> SendingSU : SR→RS 正常（或已跳过检查）
    Probing --> Failed : 未收到 RS / 出错
    SendingSU --> WaitingUS : 已发送 SU 帧
    WaitingUS --> SendingPackets : US 正常
    WaitingUS --> Failed : US 错误 / 忙 / 中止
    SendingPackets --> WaitingPU : 已发送 UP 数据包
    WaitingPU --> SendingPackets : PU 正常（还有更多数据）
    WaitingPU --> SendingEU : PU 正常（最后一个数据包）
    WaitingPU --> Failed : PU 错误 / ID 不匹配
    SendingEU --> WaitingUE : 已发送 EU 帧
    WaitingUE --> Done : UE 正常
    WaitingUE --> Failed : UE 错误
    Done --> [*]
    Failed --> [*]
```

### 下载状态机

```mermaid
stateDiagram-v2
    [*] --> Connecting
    Connecting --> Probing : WebSocket 已打开 + 收到欢迎信息
    Probing --> SendingSD : SR→RS 正常（或已跳过检查）
    Probing --> Failed : 未收到 RS / 出错
    SendingSD --> WaitingDS : 已发送 SD 帧
    WaitingDS --> ReceivingPackets : DS 正常（已知 file_size）
    WaitingDS --> Failed : DS 错误 / 忙 / 中止
    ReceivingPackets --> CheckSequence : 收到 DP 数据包
    CheckSequence --> SendingPD : 顺序正确 → 写入数据块 + 发送 ACK
    CheckSequence --> SendingNAK : 顺序不正确
    SendingNAK --> ReceivingPackets : 已发送 NAK → 等待重传
    SendingPD --> ReceivingPackets : 还有更多数据包
    ReceivingPackets --> SendingDE : 收到 ED 文件结束标记
    SendingDE --> Done : DE 已发送
    Done --> [*]
    Failed --> [*]
```

---

## 依赖项

### 外部（Python）

| 包 | 用途 |
|---|---|
| `websockets` | 异步 WebSocket 客户端（`pip install websockets`） |
| `asyncio` | 所有异步 I/O 操作的协程运行时 |
| `argparse` | 命令行参数解析 |
| `hashlib` | 用于往返比较的 MD5 校验和计算 |
| `struct` | 帧头与负载字段的二进制打包/解包 |
| `json` | 解析 ESP720/ESP740 的 JSON 目录列表 |
| `os`、`sys` | 文件 I/O、路径工具以及进程退出码 |

### 固件侧对应组件

| 固件组件 | 文档 | 关系 |
|---|---|---|
| `esp3d_ws_data_service.h` | [`websocket_server`](websocket_server.md) | 本工具所连接的 `/wsdata` 服务端点 |
| `esp3d_websocket_client.h` | [`websocket_client`](websocket_client.md) | 面向 CNC 的出站 WS 传输——独立模块，此处未测试 |
| `esp3d_flash.h` | [`Storage_&_Configuration`](Storage_and_Configuration.md) | 上传/下载期间由服务端访问的 Flash 文件系统 |
| `esp3d_sd.h` | [`Storage_&_Configuration`](Storage_and_Configuration.md) | 上传/下载期间由服务端访问的 SD 卡 |
| `esp3d_ws_service.h` | [`Network_&_Web_Services`](Network_and_Web_Services.md) | 底层 WebSocket 服务器基础设施 |

---

## 相关模块

| 模块 | 文档 | 说明 |
|---|---|---|
| Serial Bridge | [`tools_communication_clients_serial_bridge`](tools_communication_clients_serial_bridge.md) | 主机 ↔ 串口桥接，用于 UART 调试 |
| BT Clients | [`tools_communication_clients_bt_clients`](tools_communication_clients_bt_clients.md) | BLE/SPP 蓝牙测试客户端 |
| Firmware Simulator | [`tools_firmware_simulator`](tools_firmware_simulator.md) | 用于离线测试的模拟 CNC 固件 |
| WebSocket Server | [`Network_&_Web_Services`](Network_and_Web_Services.md) | 固件 WS 服务器（`/wsdata`、`/ws`） |
| WebSocket Client | [`websocket_client`](websocket_client.md) | 固件侧面向 CNC 的出站 WS 传输 |
| Communication Transports | [`Communication_Transports`](Communication_Transports.md) | 所有固件传输模块概述 |

---

## 用法说明

### 路径约定

| 位置 | 工具路径参数 | 使用的 ESP 命令 |
|---|---|---|
| Flash 根目录 | `/` 或 `/fs` | `ESP720`，路径为 `/` |
| Flash 子目录 | `/subdir` | `ESP720`，路径为 `/subdir` |
| SD 根目录 | `/sd` | `ESP740`，路径为 `/sd` |
| SD 子目录 | `/sd/gcodes` | `ESP740`，路径为 `/sd/gcodes` |

> 在为 `ESP720` 列出 Flash 文件时，`/fs` 会自动规范化为 `/`，与固件的 VFS 根目录约定一致。

### 交错的文本帧

固件可能在二进制传输过程中的任意时刻发送非请求的 TEXT 帧（状态更新、日志行）。`recv_binary` 辅助函数会透明地跳过并打印这些帧，使它们永远不会破坏二进制协议状态机。

### 二进制探测超时

默认的 `--binary-timeout` 为 3 秒，这是有意设置得较短。如果服务器运行的是未启用数据处理器的构建版本，RS 帧将永远不会到达，较长的超时会让工具停滞。只有在调试缓慢或拥塞的网络状况时，才增加到 5–10 秒。

### 构建标志依赖

`/wsdata` 的二进制传输能力仅存在于编译了 WebSocket 数据服务的固件构建版本中。在执行上传或下载命令之前，请查阅 `docs/features/feature_resource_matrix.md` 以及项目的 `CMakeLists.txt` 选项，确认目标构建版本包含该服务。
