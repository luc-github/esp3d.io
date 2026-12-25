---
title: "SSDP 服务"
---

# SSDP 服务

SSDP 服务模块为 ESP-IDF 提供了**简单服务发现协议（Simple Service Discovery Protocol，SSDP）**的完整、独立实现。SSDP 是 UPnP 协议栈中的发现层。它让手持控制器能够在本地网络上广播自己，从而使主机工具、浏览器和控制面板可以自动发现设备的 HTTP 端点，无需手动输入 IP 地址。

该模块分为两层：

- **`components/SSDP_IDF/`** —— 一个可移植的纯 C 语言 ESP-IDF 组件，使用 lwIP 套接字、FreeRTOS 任务和信号量实现 SSDP 线路协议。
- **`main/modules/ssdp/esp3d_ssdp.h`**（`ESP3Dssdp`）—— 一个轻量的 C++ 封装层，将该组件集成到应用的服务生命周期中，从 ESP3DSettings 读取设备身份信息，并通过 `ESP3DNetworkServices` 协调启动过程。

> **构建约束：** 对于串口/USB CNC + WiFi 远程配置，`SSDP_SERVICE` 默认启用。它与 `SOCKET_CLIENT_SERVICE` **互斥** —— 参见 `cmake/sanity_check.cmake`。请勿同时启用两者。在更改传输策略之前，请参阅 [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md)。

---

## 架构概述

```mermaid
graph TD
    subgraph Application["应用层"]
        NS["ESP3DNetworkServices\n(esp3d_network_services.h)"]
        SSDP_CPP["ESP3Dssdp\n(esp3d_ssdp.h)"]
    end

    subgraph Component["SSDP_IDF 组件（C）"]
        API["公共 API\nssdp_init / ssdp_start / ssdp_stop\nget_ssdp_schema_str"]
        TASK["ssdp_running_task\n（FreeRTOS 任务）"]
        CFG["ssdp_task_config_t\n（内部运行状态）"]
        SOCK["IPv4 UDP 组播套接字\n239.255.255.250:1900"]
        SEM["信号量\nssdp_send / ssdp_on_packet"]
    end

    subgraph Network["网络层"]
        NETIF["esp_netif（lwIP）\nWIFI_STA / WIFI_AP / ETH"]
    end

    subgraph Callers["外部调用者"]
        HTTP["HTTP 服务\n(esp3d_http_service)"]
        BROWSER["UPnP 客户端\n(浏览器 / 上位机工具)"]
    end

    NS -->|"延迟的 begin()"| SSDP_CPP
    SSDP_CPP -->|"ssdp_init() + ssdp_start()"| API
    API --> TASK
    API --> CFG
    TASK --> SOCK
    TASK --> SEM
    SOCK <-->|"UDP 组播"| NETIF
    NETIF <-.->|"M-SEARCH / NOTIFY"| BROWSER
    HTTP -->|"GET /description.xml"| BROWSER
    SSDP_CPP -->|"get_schema()"| HTTP
```

---

## 组件结构

```mermaid
graph LR
    subgraph Header["ssdp.h（公共接口）"]
        CONFIG["ssdp_config_t"]
        DEFAULT["SDDP_DEFAULT_CONFIG()"]
        FN1["ssdp_init()"]
        FN2["ssdp_start()"]
        FN3["ssdp_stop()"]
        FN4["get_ssdp_schema_str()"]
    end

    subgraph Impl["ssdp.c（实现）"]
        RTCFG["ssdp_task_config_t\n（内部运行时结构体）"]
        RTASK["ssdp_running_task()"]
        ONPKT["onPacket()"]
        SEND["ssdp_send()"]
        UUID["ssdp_set_UUID()"]
        IP["ssdp_get_LocalIP()"]
    end

    FN1 --> SEM_INIT["创建二进制信号量"]
    FN2 --> RTCFG
    FN2 --> RTASK
    FN3 --> BYEBYE["发送 BYEBYE\n+ 释放所有堆内存"]
    FN4 --> SCHEMA_BUILD["按需构建 XML\n通过 sprintf 写入 calloc 分配的缓冲区"]

    RTASK --> ONPKT
    RTASK --> SEND
    ONPKT --> SEND
    FN2 --> UUID
    UUID --> IP
```

---

## 双层设计

| 层 | 文件 | 语言 | 作用 |
|---|---|---|---|
| **应用封装层** | `main/modules/ssdp/esp3d_ssdp.h` | C++ | 读取设置、与 `ESP3DNetworkServices` 集成、管理延迟启动 |
| **协议组件** | `components/SSDP_IDF/ssdp.c/.h` | C | 实现 SSDP 线路协议，持有 FreeRTOS 任务与套接字 |

封装层在固件启动期间调用一次 `ssdp_init()`，并在网络就绪时调用 `ssdp_start()`，传入已填充好的 `ssdp_config_t`。从封装层的角度看，该组件是无状态的——所有运行时状态都保存在内部的 `ssdp_task_config_t` 堆分配中，并由 `ssdp_stop()` 完全释放。

---

## 配置参考 — `ssdp_config_t`

定义于 `components/SSDP_IDF/include/ssdp.h`。所有字符串字段在 `ssdp_start()` 期间都会被**复制**到内部堆缓冲区中，因此调用方拥有的字符串可以在调用返回后立即释放。

### 任务参数

| 字段 | 类型 | 默认值 | 说明 |
|---|---|---|---|
| `task_priority` | `unsigned` | `tskIDLE_PRIORITY + 5` | FreeRTOS 任务优先级 |
| `stack_size` | `size_t` | `4096` | SSDP 任务的栈大小（字节） |
| `core_id` | `BaseType_t` | `tskNO_AFFINITY` | CPU 核心亲和性（`0`、`1` 或 `tskNO_AFFINITY`） |

### 协议参数

| 字段 | 类型 | 默认值 | 说明 |
|---|---|---|---|
| `ttl` | `uint8_t` | `2` | UDP 组播 TTL（跳数） |
| `port` | `uint16_t` | `80` | SSDP LOCATION 头中通告的 HTTP 端口 |
| `interval` | `uint32_t` | `1200` | 周期性 NOTIFY 间隔（秒） |
| `mx_max_delay` | `uint16_t` | `10000` | 最大 MX 响应延迟（毫秒） |

### 设备标识

| 字段 | 类型 | 最大长度 | 说明 |
|---|---|---|---|
| `uuid_root` | `const char*` | 27 字符 | 由 MAC 派生的 UUID 的根前缀（长度必须与 `SSDP_UUID_ROOT` 完全一致） |
| `uuid` | `const char*` | 36 字符 | 完整 UUID 覆盖值；若设置，则忽略 `uuid_root` |
| `device_type` | `const char*` | 64 字符 | UPnP 设备类型（例如 `"Basic"`） |
| `friendly_name` | `const char*` | 64 字符 | 在发现结果中显示的可读设备名称 |
| `serial_number` | `const char*` | 32 字符 | 设备序列号 |

### 网址

| 字段 | 类型 | 最大长度 | 说明 |
|---|---|---|---|
| `schema_url` | `const char*` | 64 字符 | UPnP XML 架构文件的路径（例如 `"description.xml"`） |
| `presentation_url` | `const char*` | 128 字符 | 浏览器着陆页 URL |
| `manufacturer_url` | `const char*` | 128 字符 | 制造商网站 |
| `model_url` | `const char*` | 128 字符 | 型号信息 URL |

### 设备详情

| 字段 | 类型 | 最大长度 | 说明 |
|---|---|---|---|
| `manufacturer_name` | `const char*` | 64 字符 | 制造商显示名称 |
| `model_name` | `const char*` | 64 字符 | 型号名称 |
| `model_number` | `const char*` | 32 字符 | 型号编号 / 固件版本 |
| `model_description` | `const char*` | 64 字符 | 简短的设备描述 |
| `server_name` | `const char*` | 64 字符 | SERVER 头字符串（例如 `"SSDPServer/1.0"`） |
| `services_description` | `const char*` | 256 字符 | 原始 XML `<serviceList>` 内容 |
| `icons_description` | `const char*` | 256 字符 | 原始 XML `<iconList>` 内容 |

**默认配置宏：**

```c
ssdp_config_t cfg = SDDP_DEFAULT_CONFIG();
// Override as needed:
cfg.port          = 80;
cfg.friendly_name = "Pibot Pendant";
cfg.model_name    = "PibotCNC";
ssdp_start(&cfg);
```

---

## 生命周期与流程

```mermaid
sequenceDiagram
    participant NET as ESP3DNetworkServices
    participant CPP as ESP3Dssdp
    participant API as ssdp_init / ssdp_start / ssdp_stop
    participant TASK as ssdp_running_task
    participant SOCK as 组播套接字

    NET->>CPP: begin() [在网络就绪后延迟执行]
    CPP->>API: ssdp_init()
    note over API: Creates two binary semaphores:\nssdp_send + ssdp_on_packet
    API-->>CPP: ESP_OK
    CPP->>API: ssdp_start(&config)
    note over API: Allocates ssdp_task_config_t\nCopies all string fields\nGenerates UUID from MAC
    API->>TASK: xTaskCreatePinnedToCore()
    TASK->>SOCK: create_multicast_ipv4_socket()\nbind(:1900), IP_ADD_MEMBERSHIP
    note over TASK: select() 循环，超时 2 秒

    loop 每隔 interval 秒
        TASK->>SOCK: ssdp_send(NOTIFY)
        SOCK-->>TASK: SSDP NOTIFY 已发送至 239.255.255.250:1900
    end

    note over NET: 网络关闭时
    NET->>CPP: end()
    CPP->>API: ssdp_stop()
    API->>SOCK: ssdp_send(BYEBYE)
    API->>TASK: ssdp_running = false
    note over TASK: 循环退出 -> vTaskDelete(NULL)
    API->>SOCK: shutdown + 关闭套接字
    note over API: 释放 ssdp_task_config_t\n及所有字符串缓冲区
```

---

## 内部任务架构

> a14：socket 重试延迟为 `vTaskDelay(pdMS_TO_TICKS(10))`（一个 tick）。原先的 `vTaskDelay(5 / portTICK_PERIOD_MS)` 在 `FREERTOS_HZ=100` 时为 0 个 tick，即纯粹的让出（yield），因此重试循环会处于忙等状态。

`ssdp_running_task` 是该组件的核心。它运行一个**基于 select 的 socket 循环**，超时时间为 2 秒，同时处理传入的发现报文和传出的周期性通知。如果 socket 失败（例如网络断开），循环会将其关闭，并从头重新创建 socket。

```mermaid
flowchart TD
    START([ssdp_running_task 启动])
    CREATE["create_multicast_ipv4_socket()\nPF_INET / SOCK_DGRAM\nbind :1900\nIP_MULTICAST_TTL\nIP_ADD_MEMBERSHIP"]
    FAIL_CHECK{socket < 0？}
    DELAY5[vTaskDelay 10 毫秒]
    SELECT["select()\n2 秒超时"]
    RECV_CHECK{数据就绪？}
    RECV["recvfrom()\n缓冲区最多 1401 字节"]
    ONPKT["onPacket()\n状态机解析 + 回复"]
    NOTIFY_CHECK{"notify_time\n已过期？"}
    SEND_NOTIFY["ssdp_send(NOTIFY)\n发送至组播组"]
    ERR_CHECK{select 出错？}
    RESTART["shutdown + close socket\n重启外层循环"]
    STOP_CHECK{ssdp_running\n== false?}
    DELETE([vTaskDelete NULL])

    START --> CREATE
    CREATE --> FAIL_CHECK
    FAIL_CHECK -->|是| DELAY5 --> CREATE
    FAIL_CHECK -->|否| SELECT
    SELECT --> RECV_CHECK
    RECV_CHECK -->|是| RECV --> ONPKT --> NOTIFY_CHECK
    RECV_CHECK -->|否| NOTIFY_CHECK
    NOTIFY_CHECK -->|是| SEND_NOTIFY --> ERR_CHECK
    NOTIFY_CHECK -->|否| ERR_CHECK
    ERR_CHECK -->|错误| RESTART --> STOP_CHECK
    ERR_CHECK -->|确定| SELECT
    STOP_CHECK -->|true| DELETE
    STOP_CHECK -->|false| CREATE
```

### 信号量保护

两个二值信号量用于防止并发的发送操作或并发的报文处理：

| 信号量 | 保护对象 | 持有期间 |
|---|---|---|
| `ssdp_send_xSemaphore` | `ssdp_send()` | 整个数据报构建 + `sendto()` |
| `ssdp_on_packet_xSemaphore` | `onPacket()` | 完整的 M-SEARCH 解析 + 响应分发 |

两者都以 10 个 tick 的超时时间获取。获取失败会被记录为错误，并在该周期内静默跳过相应操作。

---

## SSDP 消息流程

### M-SEARCH 发现（传入）

当 UPnP 客户端向 `239.255.255.250:1900` 发送 M-SEARCH 数据报时，`onPacket()` 使用逐字符状态机（`METHOD -> URI -> PROTO -> KEY -> VALUE`）对其进行解析，并向查询主机分发一个单播 HTTP/1.1 响应。

```mermaid
sequenceDiagram
    participant CLIENT as UPnP 客户端
    participant SOCK as 组播套接字 :1900
    participant PARSER as onPacket() 状态机
    participant SEND as ssdp_send()

    CLIENT->>SOCK: M-SEARCH * HTTP/1.1\nHOST: 239.255.255.250:1900\nMAN: "ssdp:discover"\nST: ssdp:all\nMX: 3

    SOCK->>PARSER: 原始数据报 + 远程地址/端口

    alt ST = "ssdp:all" 或 "upnp:rootdevice"
        PARSER->>PARSER: stmatch=true, usn_suffix="::upnp:rootdevice"
    else ST 与配置的 device_type 匹配
        PARSER->>PARSER: stmatch=true, usn_suffix="::<device_type>"
    else 不匹配
        PARSER->>PARSER: state=ABORT，丢弃数据包
    end

    PARSER->>SEND: ssdp_send(sock, NONE, remote_addr, remote_port)
    SEND->>CLIENT: HTTP/1.1 200 OK\nEXT:\nCACHE-CONTROL: max-age=1200\nSERVER: <server_name> UPNP/1.1 <model>/<version>\nUSN: uuid:<uuid>::upnp:rootdevice\nST: upnp:rootdevice\nLOCATION: http://<ip>:<port>/description.xml
```

### 周期性 NOTIFY（传出）

每隔 `interval` 秒，该任务会向 SSDP 组播组发送一条未经请求的 `ssdp:alive` 通告，使子网上的所有 UPnP 客户端无需轮询即可刷新其设备表。

```mermaid
sequenceDiagram
    participant TASK as ssdp_running_task
    participant SEND as ssdp_send(NOTIFY)
    participant MCAST as 239.255.255.250:1900

    note over TASK: notify_time 已过期（间隔秒数已过去）
    TASK->>SEND: ssdp_send(sock, NOTIFY, 0, 0)
    note over SEND: Sets respond_type = 'upnp:rootdevice'\nusn_suffix = '::upnp:rootdevice'
    SEND->>MCAST: NOTIFY * HTTP/1.1\nHOST: 239.255.255.250:1900\nNTS: ssdp:alive\nCACHE-CONTROL: max-age=1200\nSERVER: ...\nUSN: uuid:<uuid>::upnp:rootdevice\nNT: upnp:rootdevice\nLOCATION: http://<ip>:<port>/description.xml
```

### BYEBYE（关闭）

在 `ssdp_stop()` 期间发送一次，用于在套接字关闭之前通知设备已从网络中移除。这样 UPnP 客户端可以立即将设备从其列表中删除，而不必等待缓存过期。

```mermaid
sequenceDiagram
    participant APP as ssdp_stop()
    participant SEND as ssdp_send(BYEBYE)
    participant MCAST as 239.255.255.250:1900

    APP->>SEND: ssdp_send(sock, BYEBYE, 0, 0)
    SEND->>MCAST: NOTIFY * HTTP/1.1\nHOST: 239.255.255.250:1900\nNTS: ssdp:byebye\nUSN: uuid:<uuid>::upnp:rootdevice\nNT: upnp:rootdevice
    APP->>APP: ssdp_running = false\nvTaskDelay(100 ms)\n释放所有缓冲区
```

---

## UUID 生成

设备 UUID 由 ESP32 的熔丝 MAC 地址确定性地推导而来。`ssdp_set_UUID()` 通过 `esp_efuse_mac_get_default()` 读取 MAC，并将低三个字节（索引 2、1、0）以十六进制数字的形式附加到可配置的根前缀之后。

```
Default root:  "38323636-4558-4dda-9188-cda0e6"
MAC bytes 2-0:  XX  YY  ZZ
Result UUID:   "38323636-4558-4dda-9188-cda0e6XXYYZZ"
```

这样可确保每台物理设备都拥有唯一且稳定的 UUID，而无需 NVS 存储。UUID 选择优先级：

1. `configuration->uuid` 已设置（恰好 36 个字符）——原样使用。
2. `configuration->uuid_root` 已设置（恰好 27 个字符）——与 MAC 后缀组合使用。
3. 两者均未设置——使用 `SSDP_UUID_ROOT` 默认前缀 + MAC 后缀。

---

## UPnP XML 架构

`get_ssdp_schema_str()` 动态构建 UPnP 设备描述 XML，HTTP 客户端从 LOCATION URL 获取该 XML（通常是 `GET /description.xml`）。该 XML 遵循 UPnP 1.1 设备架构：

```xml
<?xml version="1.0"?>
<root xmlns="urn:schemas-upnp-org:device-1-0">
  <specVersion><major>1</major><minor>0</minor></specVersion>
  <URLBase>http://<ip>:<port>/</URLBase>
  <device>
    <deviceType>urn:schemas-upnp-org:device:<device_type>:1</deviceType>
    <friendlyName>...</friendlyName>
    <presentationURL>...</presentationURL>
    <serialNumber>...</serialNumber>
    <modelName>...</modelName>
    <modelDescription>...</modelDescription>
    <modelNumber>...</modelNumber>
    <modelURL>...</modelURL>
    <manufacturer>...</manufacturer>
    <manufacturerURL>...</manufacturerURL>
    <UDN>uuid:...</UDN>
    <serviceList>...</serviceList>
    <iconList>...</iconList>
  </device>
</root>
```

> **内存注意事项：** schema 缓冲区在每次调用时都重新分配，并会先释放上一次的分配。调用方**不得**释放返回的指针，也不得跨调用缓存它。在低内存条件下调用之前，请确认可用的堆内存。

---

## 与网络服务集成

`ESP3DNetworkServices` 拥有全部发现服务（mDNS 与 SSDP），并管理它们的延迟启动。两者在 `begin()` 时被标记为待处理，只有在网络接口确认就绪后才会真正启动。

```mermaid
flowchart LR
    subgraph begin["ESP3DNetworkServices::begin()"]
        MDNS_D["_mdns_defer_pending = true"]
        SSDP_D["_ssdp_defer_pending = true"]
    end

    subgraph handle["ESP3DNetworkServices::handle()\n由 networkTask 调用"]
        MDNS_CHECK{"mDNS 截止时间\n已到？"}
        SSDP_CHECK{"SSDP 截止时间\n已到？"}
        MDNS_START["ESP3DmDNS::begin()"]
        SSDP_START["ESP3Dssdp::begin()\nssdp_init() + ssdp_start()"]
    end

    MDNS_D --> MDNS_CHECK
    SSDP_D --> SSDP_CHECK
    MDNS_CHECK -->|是| MDNS_START
    SSDP_CHECK -->|是| SSDP_START
```

与 SSDP 一同运行的配套 mDNS 服务，请参见 [mdns.md](mdns.md)。关于完整的网络生命周期，请参见 [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md)。

---

## 构建约束

| 条件 | SSDP 状态 | 说明 |
|---|---|---|
| `SOCKET_CLIENT_SERVICE=OFF`（默认） | **启用** | 串口/USB CNC + WiFi 远程配置 |
| `SOCKET_CLIENT_SERVICE=ON` | **禁止** | `sanity_check.cmake` 硬性阻止该组合 |
| 蓝牙模式激活 | **不适用** | 无 WiFi 协议栈；SSDP 不会编译或启动 |

当 `SOCKET_CLIENT_SERVICE` 为 ON 时，WiFi 协议栈已完全用于 TCP CNC 链路。在同一接口上运行 SSDP 组播会增加碎片化风险，并可能导致 lwIP 协议栈出现 `EAGAIN` 错误。关于碎片化处理方案，请参见 [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)；关于完整的功能兼容性矩阵，请参见 [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md)。

---

## 内存方面的考虑

SSDP 组件在 `ssdp_start()` 期间执行多次 `calloc()` 分配 —— `ssdp_config_t` 中的每个字符串字段各一次，外加一个 1401 字节的 UDP 接收缓冲区。它们全部由 `ssdp_stop()` 释放。

| 分配项 | 大致大小 |
|---|---|
| `ssdp_task_config_t` 结构体 | 约 200 字节 |
| UDP 数据报接收缓冲区 | 1401 字节 |
| UUID 缓冲区 | 37 字节 |
| 所有字符串字段合计（典型值） | 约 600 字节 |
| FreeRTOS 任务栈 | 4096 字节（可通过 `stack_size` 配置） |
| schema 缓冲区（按需，每次调用） | 约 500–800 字节 |
| 每次发送的数据报缓冲区 | 动态分配；在 `sendto()` 后立即释放 |

**关键规则：**

- 如果 `ssdp_start()` 内部有任何分配失败，`err_start` 会变为 `ESP_ERR_NO_MEM` 并且函数返回 —— 但 `ssdp_start()` 本身**不会释放已部分完成的分配**。在 `ssdp_start()` 失败后，务必调用 `ssdp_stop()` 以释放残留状态。
- schema 缓冲区在每次调用 `get_ssdp_schema_str()` 时都会被释放并重新分配。不要跨调用缓存返回的指针。

---

## API 摘要

### 底层 C API（`components/SSDP_IDF/`）

| 函数 | 返回值 | 说明 |
|---|---|---|
| `ssdp_init()` | `esp_err_t` | 创建两个二进制信号量。在 `ssdp_start()` 之前调用一次。分配失败时返回 `ESP_ERR_NO_MEM`。 |
| `ssdp_start(config)` | `esp_err_t` | 校验并复制所有配置字段，分配运行时状态，创建 FreeRTOS 任务。若已在运行或尚未初始化，返回 `ESP_ERR_INVALID_STATE`。 |
| `ssdp_stop()` | `esp_err_t` | 发送 BYEBYE，通知任务循环退出，关闭套接字，释放所有已分配的内存。在 `ssdp_start()` 部分失败之后调用是安全的。 |
| `get_ssdp_schema_str()` | `const char*` | 返回动态构建的 UPnP XML 描述。若 SSDP 未启动或分配失败则返回 `NULL`。调用方不得释放该指针。 |

### 应用层 C++ 封装（`ESP3Dssdp`）

| 方法 | 说明 |
|---|---|
| `begin()` | 使用取自 ESP3DSettings 的设置调用 `ssdp_init()` + `ssdp_start()` |
| `handle()` | 空操作 —— 协议完全由内部 FreeRTOS 任务驱动 |
| `end()` | 调用 `ssdp_stop()` |
| `get_schema()` | 委托给 `get_ssdp_schema_str()` |
| `started()` | 返回 `_started` 标志 |

---

## 相关文档

| 文档 | 关系 |
|---|---|
| [mdns.md](mdns.md) | 由 `ESP3DNetworkServices` 与 SSDP 一同管理的对等发现服务 |
| [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | 控制 SSDP 启动的网络生命周期 |
| [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) | 功能兼容性矩阵；WiFi/CNC 使用模型与网络“票据”设计 |
| [features.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/features.md) | 硬件 / 连接 / 服务 × SKU 矩阵 |
| [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | 堆碎片化处理方案；串口 CNC + WiFi 远程的碎片化章节 |
