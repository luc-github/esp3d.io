---
title: "SSDP 服务 — ESP3D-X 参考"
---

# SSDP 服务 — ESP3D-X 参考

构建开关：`ESP3D_SSDP_FEATURE`  
CMake 选项：`SSDP_SERVICE`（默认 **ON**）  
全局实例：`esp3d_ssdp_service`

---

## 概述

SSDP（Simple Service Discovery Protocol，简单服务发现协议）模块通过 UDP 组播，采用基于 UPnP 的 SSDP 标准，在本地网络上广播设备的存在。它使 Windows 网络资源管理器（Windows Network Explorer）、支持 UPnP 的客户端，以及任何监听 SSDP 组播地址（`239.255.255.250:1900`）的工具都能自动发现设备。

该模块是对 `SSDP_IDF` 组件（一个 FreeRTOS 原生、兼容 IDF 的 SSDP 库）的轻量封装。`ESP3Dssdp` 依据 NVS 设置和固件标识宏来配置该库，然后把 UDP 组播循环交给一个自包含的 `SSDP_IDF` FreeRTOS 任务处理。应用层无需轮询：`handle()` 是空操作。

SSDP 与 [mDNS](mdns.md) 互为补充，是第二个网络公告服务。当两者都启用时，SSDP 会在 mDNS 完成初始化**之后**再启动，并带有可配置的错峰延迟，以分散内存分配峰值。

---

## 架构

```mermaid
graph TD
    subgraph Network_Services["ESP3DNetworkServices（WiFi STA/AP）"]
        NS[ESP3DNetworkServices]
        MDNS[ESP3DmDNS]
        SSDP["ESP3Dssdp\nesp3d_ssdp_service"]
    end

    subgraph SSDP_IDF["SSDP_IDF 组件（C 库）"]
        SI["ssdp_init / ssdp_start / ssdp_stop"]
        ST["ssdp_running_task\n（FreeRTOS 任务）"]
        SC[get_ssdp_schema_str]
    end

    subgraph Config_Sources["配置来源"]
        NVS["ESP3DSettings\n（NVS - http_port、hostname）"]
        EFUSE["esp3d_hal::getEfuseMac()"]
        MACROS["自定义宏\ncustomizations/ssdp/customizations.h"]
    end

    HTTP["esp3dHttpService\n(/description.xml 处理程序)"]

    NS -->|"延迟执行的 begin()"| SSDP
    MDNS -->|"完成后触发 SSDP 延迟"| NS
    SSDP -->|ssdp_init + ssdp_start| SI
    SI -->|xTaskCreate| ST
    SSDP -->|get_schema| SC
    SC -->|"XML 字符串"| HTTP
    NVS -->|"port、friendly_name"| SSDP
    EFUSE -->|serial_number| SSDP
    MACROS -->|"model / manufacturer 字段"| SSDP
    ST -->|"UDP 组播\n239.255.255.250:1900"| NET(("网络\nUDP 组播"))
```

---

## 组件层次

| 层 | 文件 | 语言 | 作用 |
|---|---|---|---|
| 应用封装层 | `main/modules/ssdp/esp3d_ssdp.h` / `.cpp` | C++ | 生命周期管理、配置组装 |
| 协议库 | `components/SSDP_IDF/ssdp.c` / `include/ssdp.h` | C | UDP 组播、NOTIFY、M-SEARCH 响应 |
| 自定义 | `customizations/ssdp/customizations.h` | C（宏） | 开发板/产品标识覆盖 |
| 网络编排 | `main/modules/network/esp3d_network_services.cpp` | C++ | 延迟启动与关闭顺序编排 |

---

## 启动流程

SSDP 始终采用**延迟**方式启动，以避免与更早初始化的其他服务（HTTP、认证、mDNS）在 RAM 分配上产生竞争。

```mermaid
sequenceDiagram
    participant NS   as ESP3DNetworkServices
    participant MDNS as ESP3DmDNS
    participant SSDP as ESP3Dssdp
    participant LIB  as "SSDP_IDF (ssdp.c)"
    participant TASK as ssdp_running_task

    NS->>NS: begin()
    NS->>NS: 开始认证、HTTP、通知……

    alt 已启用 mDNS（ESP3D_MDNS_FEATURE）
        NS->>NS: 安排 mDNS 延迟启动
        Note over NS: handle() 在<br/>ESP3D_NETSERVICE_ANNOUNCE_DEFER_MS 之后触发
        NS->>MDNS: begin()
        MDNS-->>NS: 启动成功
        NS->>NS: 安排 SSDP：<br/>+ESP3D_NETSERVICE_SSDP_AFTER_MDNS_MS
    else mDNS 已禁用
        NS->>NS: 安排 SSDP:<br/>+ESP3D_NETSERVICE_ANNOUNCE_DEFER_MS
    end

    Note over NS: 截止时间到达时触发 handle()
    NS->>SSDP: begin()
    SSDP->>LIB: ssdp_init()
    SSDP->>SSDP: 构建 ssdp_config_t<br/>（NVS + 宏 + eFuse MAC）
    SSDP->>LIB: ssdp_start(&config)
    LIB->>TASK: xTaskCreate(ssdp_running_task)
    TASK-->>NET: 加入 239.255.255.250 组播组
    TASK-->>NET: 发送初始 NOTIFY
    SSDP-->>NS: _started = true

    loop 每个间隔（默认 1200 秒）
        TASK-->>NET: NOTIFY（周期性重新通告）
    end

    NET-->>TASK: 收到 M-SEARCH
    TASK-->>NET: HTTP/1.1 200 OK（单播回复）
```

---

## SSDP_IDF 任务行为

`ssdp_running_task` 在 SSDP 服务的整个生命周期内作为一个独立的 FreeRTOS 任务运行。它会：

1. 创建 UDP 组播套接字，并加入 SSDP 组播组（`239.255.255.250:1900`）。
2. 进入带 2 秒超时的 `select()` 循环。
3. 收到数据报时，调用 `onPacket()`：
   - 解析 `M-SEARCH` 请求（来自客户端的设备发现）。
   - 以单播 `HTTP/1.1 200 OK` 响应回复，其中包含 UPnP 设备描述字段。
   - 遵循 `MX` 头部，施加一个以 `mx_max_delay` 为上限的随机延迟（默认 10 000 ms）。
4. 每隔 `interval` 秒（默认 1 200 s = 20 分钟）发送周期性 `NOTIFY` 数据报，使设备在客户端缓存中保持可见。
5. 出现套接字错误时，自动关闭并重新打开套接字（自愈循环）。

---

## 配置字段

`ssdp_config_t` 结构体直接映射到 UPnP 设备描述字段。`SDDP_DEFAULT_CONFIG()` 设置安全的默认值；`ESP3Dssdp::begin()` 会覆盖以下字段。

### 由 `begin()` 在运行时覆盖的字段

| 字段 | 来源 | 示例 |
|---|---|---|
| `friendly_name` | `esp3dWifiClient.getHostName()`（NVS 主机名） | `"pendant-001"` |
| `serial_number` | `esp3d_hal::getEfuseMac()` 转为十进制字符串 | `"3927502938"` |
| `port` | NVS 设置 `esp3d_http_port` | `80` |
| `model_name` | `ESP3D_MODEL_NAME` 宏**或** `TFT_TARGET` | `"pibot_pendant_v1_0"` |
| `model_number` | `ESP3D_MODEL_NUMBER` 宏**或** `ESP3D_X_VERSION` | `"2.0.0.a14"` |
| `model_url` | `ESP3D_MODEL_URL` 宏**或** `ESP3D_X_FW_URL` | GitHub 固件 URL |
| `model_description` | `ESP3D_MODEL_DESCRIPTION` 宏（可选） | `"ESP32 CNC Pendant"` |
| `manufacturer_name` | `ESP3D_MANUFACTURER_NAME` 宏 | `"Espressif Systems"` |
| `manufacturer_url` | `ESP3D_MANUFACTURER_URL` 宏 | `"https://www.espressif.com"` |
| `device_type` | 硬编码为 `"rootdevice"` | `"rootdevice"` |

### 保持默认值的字段

| 字段 | 默认值 | 说明 |
|---|---|---|
| `task_priority` | `tskIDLE_PRIORITY + 5` | FreeRTOS 任务优先级 |
| `stack_size` | `4096` 字节 | 任务栈大小 |
| `core_id` | `tskNO_AFFINITY` | 在 Core 0 与 Core 1 之间浮动 |
| `ttl` | `2` | 组播报文的 IP TTL |
| `interval` | `1200` s | NOTIFY 重新通告间隔 |
| `mx_max_delay` | `10000` ms | M-SEARCH 响应的最大随机延迟 |
| `schema_url` | `"description.xml"` | 由 HTTP 服务提供的 URL 路径 |
| `presentation_url` | `"/"` | 设备 Web 界面 URL |
| `server_name` | `"SSDPServer/1.0"` | HTTP Server 头部的值 |
| `uuid_root` / `uuid` | `NULL` | 由 SSDP_IDF 根据 MAC 自动生成 |
| `services_description` | `NULL` | UPnP 服务列表（未使用） |
| `icons_description` | `NULL` | UPnP 图标列表（未使用） |

---

## 自定义设备标识

覆盖 `customizations/ssdp/customizations.h` 中的宏，可以更改设备向发现客户端标识自身的方式。所有宏都是可选的；未定义时会使用回退值。

```c
// #define ESP3D_MODEL_NAME        "My CNC Pendant"       // fallback: TFT_TARGET
// #define ESP3D_MODEL_NUMBER      "v2.0"                 // fallback: ESP3D_X_VERSION
// #define ESP3D_MODEL_URL         "https://example.com"  // fallback: ESP3D_X_FW_URL
// #define ESP3D_MODEL_DESCRIPTION "ESP32 Pendant"        // optional, Windows ignores it

#define ESP3D_MANUFACTURER_NAME  "Espressif Systems"   // already set in default customizations
#define ESP3D_MANUFACTURER_URL   "https://www.espressif.com"
```

针对特定开发板的覆盖配置（例如 `pibot_pendant_v1_0`）放在该开发板自己的 `customizations/ssdp/customizations.h` 中。

---

## 架构 XML

SSDP_IDF 库在 `ssdp_start()` 时根据 `ssdp_config_t` 的各字段构建一个 XML 设备描述字符串（即 UPnP 架构）。`ESP3Dssdp::get_schema()` 公开该字符串，以便当发现客户端请求 SSDP 响应中 `LOCATION` 头所携带的 URL 时，HTTP 服务能在 `/description.xml` 处提供它。

```
ESP3Dssdp::get_schema()
  └── get_ssdp_schema_str()        ← C function from SSDP_IDF
        └── returns pre-built XML string stored in task config buffer
```

URL 路径（`"description.xml"`）通过 `schema_url` 配置字段写入 SSDP 响应中，并与 `esp3dHttpService` 中注册的处理器相匹配。

---

## 构建集成

### CMake 选项

在 `CMakeLists.txt` 中定义：

```cmake
OPTION(SSDP_SERVICE "SSDP service" ON)
```

### 编译期宏定义

由 `cmake/features.cmake` 在 `WIFI_SERVICE` 和 `SSDP_SERVICE` 均为 ON 时设置：

```cmake
if(WIFI_SERVICE)
    if(SSDP_SERVICE)
        add_compile_options(-DESP3D_SSDP_FEATURE=1)
    endif()
endif()
```

SSDP 需要 WiFi 存在——该宏定义嵌套在 `WIFI_SERVICE` 块内，当 WiFi 被禁用时**不会**设置。

### 与 `SOCKET_CLIENT_SERVICE` 的互斥

`cmake/sanity_check.cmake` 会在两者同时启用时强制产生构建错误：

```cmake
if(WIFI_SERVICE AND SOCKET_CLIENT_SERVICE)
    if(SSDP_SERVICE)
        message(FATAL_ERROR "SSDP_SERVICE cannot be enabled with SOCKET_CLIENT_SERVICE. ...")
    endif()
endif()
```

**原因：** 当 `SOCKET_CLIENT_SERVICE` 为 ON 时，WiFi STA 被专门保留用于到 CNC 控制器的出站 TCP 连接（FluidNC / grblHAL over TCP）。同时运行 SSDP 组播会造成 lwIP 协议栈争用，并增加最小空闲堆（minimum-free-heap）风险。完整分析见 [Network_&_Web_Services.md](Network_and_Web_Services.md) 以及功能资源矩阵（`docs/features/feature_resource_matrix.md`）§2.1。

### 默认构建配置

| 配置 | `SOCKET_CLIENT_SERVICE` | `SSDP_SERVICE` |
|---|---|---|
| 串口/USB CNC + WiFi 远程（**默认**） | OFF | **ON** |
| WiFi TCP CNC（socket 客户端） | ON | OFF（被 sanity check 阻止） |

---

## 数据流——发现序列

```mermaid
sequenceDiagram
    participant Client as "UPnP Client\n(e.g. Windows Explorer)"
    participant MCAST  as "239.255.255.250:1900\n(multicast)"
    participant TASK   as ssdp_running_task
    participant HTTP   as esp3dHttpService

    Client->>MCAST: "M-SEARCH * HTTP/1.1\nST: ssdp:all  MX: 3"

    TASK->>TASK: 在组播套接字上接收 M-SEARCH
    TASK->>TASK: "随机延迟（0..MX 秒，最大 mx_max_delay）"
    TASK-->>Client: "HTTP/1.1 200 OK (unicast)\nUSN / ST / LOCATION: http://device-ip/description.xml"

    Client->>HTTP: "GET /description.xml HTTP/1.1"
    HTTP-->>Client: "200 OK\n(UPnP XML from get_ssdp_schema_str())"

    Note over TASK: '每隔固定时间（默认 1200 秒）：'
    TASK->>MCAST: "NOTIFY * HTTP/1.1 ssdp:alive（组播）"
```

---

## 与网络服务集成

`esp3d_ssdp_service` 由 `ESP3DNetworkServices` 拥有并驱动。`esp3d_network_services.cpp` 中相关的控制流程如下：

```
ESP3DNetworkServices::begin()
  ├─ ESP3D_MDNS_FEATURE ON  → defers mDNS; after mDNS done, defers SSDP by ESP3D_NETSERVICE_SSDP_AFTER_MDNS_MS
  └─ ESP3D_MDNS_FEATURE OFF → defers SSDP by ESP3D_NETSERVICE_ANNOUNCE_DEFER_MS

ESP3DNetworkServices::handle()   ← called every 10 ms from networkTask
  └─ _ssdp_defer_pending && millis() >= deadline → esp3d_ssdp_service.begin()

ESP3DNetworkServices::end()
  └─ _ssdp_defer_pending = false        ← cancels any pending deferred start
     esp3d_ssdp_service.end()           ← stops running service if started
```

延迟（defer）机制可避免 RAM 分配峰值。Auth、HTTP、mDNS 和 SSDP 各自都会分配任务栈和堆缓冲区。错开它们的启动时间，可以让分配器在碎片较少的堆上处理每个请求。有关通用的碎片化模型，请参阅 `docs/guides/esp32_memory_constraints.md`。

---

## `ESP3Dssdp` 类 API

声明于 `main/modules/ssdp/esp3d_ssdp.h`。

| 方法 | 说明 |
|---|---|
| `bool begin()` | 初始化 SSDP_IDF，组装 `ssdp_config_t`，启动组播任务。成功时返回 `true`。若已启动，则先调用 `end()`。 |
| `void handle()` | **空操作。** SSDP_IDF 任务是自包含的；无需应用层轮询。 |
| `void end()` | 调用 `ssdp_stop()`，将 `_started` 设为 `false`。由析构函数和 `ESP3DNetworkServices::end()` 调用。 |
| `const char* get_schema()` | 返回由 SSDP_IDF 生成的预构建 UPnP XML schema 字符串。HTTP 服务用它来响应 `GET /description.xml`。 |
| `bool started()` | 返回 `_started`。内联访问器。 |

## 相关文档

| 文档 | 相关性 |
|---|---|
| [mdns.md](mdns.md) | 并行的发现服务；当两者都启用时，SSDP 在 mDNS 之后启动 |
| [Network_&_Web_Services.md](Network_and_Web_Services.md) | 上级模块概述；网络服务的编排 |
| [network.md](network.md) | `ESP3DNetwork` — WiFi 生命周期，SSDP 启动前它必须已就绪 |
| [wifi.md](wifi.md) | WiFi STA/AP 驱动层；提供 SSDP 所使用的网络接口 |

---

## 文件

| 文件 | 作用 |
|---|---|
| `main/modules/ssdp/esp3d_ssdp.h` | `ESP3Dssdp` 类声明；全局的 `esp3d_ssdp_service` |
| `main/modules/ssdp/esp3d_ssdp.cpp` | `begin()` / `end()` / `get_schema()` 的实现 |
| `customizations/ssdp/customizations.h` | 可选的产品标识宏（`ESP3D_MODEL_NAME` 等） |
| `components/SSDP_IDF/include/ssdp.h` | `ssdp_config_t`、`SDDP_DEFAULT_CONFIG()`、C API 声明 |
| `components/SSDP_IDF/ssdp.c` | `ssdp_running_task`、组播套接字、NOTIFY / M-SEARCH 逻辑 |
| `main/modules/network/esp3d_network_services.cpp` | 延迟启动 / 停止的时序编排 |
| `cmake/features.cmake` | `ESP3D_SSDP_FEATURE` 编译宏定义 |
| `cmake/sanity_check.cmake` | 与 `SOCKET_CLIENT_SERVICE` 的互斥检查 |
