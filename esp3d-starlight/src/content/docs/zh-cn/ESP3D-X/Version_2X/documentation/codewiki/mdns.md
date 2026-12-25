---
title: "mDNS 模块 — ESP3D-X"
---

# mDNS 模块 — ESP3D-X

mDNS 模块（`ESP3DmDNS`）让手持控制器无需手动配置 IP 地址即可被本地网络上的其他设备发现。WiFi 连接后，它会以设备主机名（例如 `pendant.local`）注册该设备，并将所有活动服务——HTTP、WebSocket、WebDAV、socket 服务器——作为标准 mDNS 服务记录进行通告。它还提供了一条内容丰富的 `_device-info._tcp` 记录，其中编码了编译期与来自 NVS 的设备元数据，便于发现工具和集成使用。该模块另外提供了一个扫描 API，使固件本身也能发现网络上的其他 ESP3D 设备。

**构建开关：** `ESP3D_MDNS_FEATURE`

---

## 架构概述

```mermaid
graph TD
    NW[ESP3DNetwork<br/>network.h] -->|"begin()"| NS[ESP3DNetworkServices<br/>network_services.cpp]
    NS -->|"延迟的 begin()"| MDNS[ESP3DmDNS<br/>esp3d_mdns.cpp]
    NS -->|"延迟的 begin() - 在 mDNS 之后"| SSDP[ESP3Dssdp<br/>ssdp.h]

    MDNS -->|"mdns_init() / mdns_hostname_set()"| IDF_MDNS[ESP-IDF mdns 组件]
    MDNS -->|"registerAnnouncedServices()"| SVC_ESP3D["_esp3d._tcp"]
    MDNS -->|"registerDeviceInfoService()"| SVC_DEV["_device-info._tcp"]
    MDNS -->|"条件性"| SVC_HTTP["_http._tcp / _https._tcp"]
    MDNS -->|"条件性"| SVC_WS["_ws._tcp"]
    MDNS -->|"条件性"| SVC_WD["_webdav._tcp"]
    MDNS -->|"条件性"| SVC_TEL["_telnet._tcp"]

    CMD[ESP 命令<br/>ESP120/121/130/131/160/190/401] -->|"refreshAnnouncements()"| MDNS

    SCAN["servicesScan() / getRecord()"] -->|"mdns_query_ptr()"| IDF_MDNS

    style MDNS fill:#1e6ba8,color:#fff
    style IDF_MDNS fill:#444,color:#fff
```

---

## 模块依赖

```mermaid
graph LR
    subgraph mdns_module [mdns 模块]
        H("esp3d_mdns.h")
        CPP("esp3d_mdns.cpp")
    end

    CPP --> SETTINGS("esp3d_settings.h<br/>启动时读取 NVS")
    CPP --> NETWORK("network/esp3d_network.h<br/>getBTMac")
    CPP --> FLASH("filesystem/esp3d_flash.h<br/>flashFs - 文件系统的名称和大小")
    CPP --> TARGET("esp3d_target.h<br/>ESP3D_TARGET_NAME")
    CPP --> VERSION("esp3d_version.h<br/>ESP3D_X_VERSION")
    CPP --> CUSTOM("customizations/mdns/customizations.h<br/>自定义 TXT 宏")
    CPP --> IDF_MDNS("ESP-IDF mdns.h")
    CPP --> IDF_FLASH("esp_flash.h<br/>flash 大小")
    CPP --> IDF_PSRAM("esp_psram.h<br/>CONFIG_SPIRAM")

    CPP -.->|可选| WS_SVC("websocket_server/esp3d_ws_service.h<br/>WS URI 和子协议")
    CPP -.->|可选| WD_SVC("webdav/esp3d_webdav_service.h<br/>WebDAV 根路径")
    CPP -.->|可选| NOTIF("notifications/esp3d_notifications_service.h<br/>通知类型")
    CPP -.->|可选| CAMERA("camera/camera.h")
    CPP -.->|可选| SENSOR("sensors/esp3d_sensor.h")
    CPP -.->|可选| SD_CFG("filesystem/esp3d_sd_config.h<br/>SD 接口类型")

    style mdns_module fill:#1e6ba8,color:#fff
```

---

## 生命周期与启动顺序

mDNS 在 `ESP3DNetworkServices::begin()` 期间**不会立即启动**。它被延迟 `ESP3D_NETSERVICE_ANNOUNCE_DEFER_MS` 毫秒，以便在 WiFi 关联之后让 lwIP 和网络协议栈稳定下来。`handle()` 循环在截止时间到达后触发实际的 `begin()`。

SSDP（见 [ssdp.md](ssdp.md)）在 mDNS 完成后再延迟 `ESP3D_NETSERVICE_SSDP_AFTER_MDNS_MS` 毫秒启动，从而对这两种公告协议进行排序，避免同时产生堆内存压力。

```mermaid
sequenceDiagram
    participant NT as networkTask
    participant NS as ESP3DNetworkServices
    participant MDNS as ESP3DmDNS
    participant IDF as ESP-IDF mdns

    NT->>NS: begin()
    NS->>NS: 启动认证 / 时间 / HTTP / 通知
    NS->>NS: 将 _mdns_defer_pending 设为 true<br/>deadline = now + ANNOUNCE_DEFER_MS
    NS-->>NT: 返回（服务已启动）

    loop handle() 以约 10 ms 轮询
        NT->>NS: handle()
        alt 到达截止时间
            NS->>MDNS: begin()
            MDNS->>IDF: mdns_init()
            MDNS->>IDF: mdns_hostname_set(hostname)
            MDNS->>IDF: mdns_instance_name_set(hostname)
            MDNS->>MDNS: registerAnnouncedServices()
            MDNS-->>NS: true
            NS->>NS: 安排 SSDP 延迟
        end
    end

    Note over NS,MDNS: 网络设置变更时（ESP 命令）
    NT->>MDNS: refreshAnnouncements()
    MDNS->>IDF: mdns_service_remove_all()
    MDNS->>MDNS: registerAnnouncedServices()

    Note over NS,MDNS: 网络停止时
    NT->>NS: end()
    NS->>MDNS: end()
    MDNS->>IDF: mdns_service_remove_all()
    MDNS->>IDF: mdns_free()
```

---

## 类 API

```mermaid
classDiagram
    class ESP3DmDNS {
        -bool _started
        -mdns_result_t* _scanResults
        -mdns_result_t* _currentresult
        -uint16_t _count

        +begin() bool
        +handle() void
        +end() void
        +refreshAnnouncements() void
        +started() bool
        +getCount() uint16_t
        +servicesScan(service_name, proto) uint16_t
        +getRecord(pos) mdns_result_t*
        +freeServiceScan() void

        -registerAnnouncedServices() bool
        -registerDeviceInfoService() bool
    }
```

### 方法参考

| 方法 | 描述 |
|---|---|
| `begin()` | 初始化 ESP-IDF mDNS 协议栈，设置主机名和实例名，然后注册所有服务。若已启动，则先调用 `end()`。 |
| `end()` | 移除所有已注册的服务，释放 mDNS 协议栈，释放任何待处理的扫描结果。在未启动时调用也是安全的。 |
| `handle()` | 空操作占位符——为将来的周期性工作预留。由 `ESP3DNetworkServices::handle()` 调用。 |
| `refreshAnnouncements()` | 调用 `mdns_service_remove_all()`，然后重新运行 `registerAnnouncedServices()`，重新读取 NVS。若 `remove_all` 失败，则回退到完整的 `end()`/`begin()` 周期。 |
| `servicesScan(service, proto)` | 查询网络中给定类型的服务（默认 `_esp3d._tcp`），最多阻塞 3 000 ms，并填充内部结果列表。返回记录数。 |
| `getRecord(pos)` | 返回索引 `pos` 处的记录；当 `pos == -1` 时返回序列中的下一条记录（迭代器模式）。若超出范围或未启动，则返回 `nullptr`。 |
| `freeServiceScan()` | 通过 `mdns_query_results_free()` 释放所有扫描结果并重置迭代器。 |

---

## 已注册的 mDNS 服务

```mermaid
graph LR
    subgraph always [始终注册]
        S1["_esp3d._tcp<br/>端口：ESP3D_MDNS_ESP3D_TCP_PORT 默认 8080<br/>TXT：firmware, version"]
        S2["_device-info._tcp<br/>端口：ESP3D_MDNS_ESP3D_TCP_PORT<br/>TXT：10 至 21 条记录"]
    end
    subgraph conditional [条件性 - 功能开关 + 运行时 NVS]
        S3["_http._tcp 或 _https._tcp<br/>端口：来自 NVS 的 http_port<br/>条件：ESP3D_HTTP_FEATURE + http_on"]
        S4["_ws._tcp<br/>端口：http_port<br/>TXT：uri, subprotocol<br/>条件：ESP3D_WS_SERVER_SERVICE_FEATURE + ws_on"]
        S5["_webdav._tcp<br/>端口：http_port<br/>TXT：path<br/>条件：ESP3D_WEBDAV_SERVICES_FEATURE + webdav_on"]
        S6["_telnet._tcp<br/>端口：来自 NVS 的 socket_port<br/>条件：ESP3D_SOCKET_SERVER_FEATURE + socket_on"]
    end
```

### 注册调用顺序

```mermaid
flowchart TD
    A[registerAnnouncedServices] --> B["mdns_service_add _esp3d._tcp<br/>TXT：固件 + 版本 + 自定义"]
    B --> C[registerDeviceInfoService]
    C --> D["mdns_service_add _device-info._tcp<br/>TXT：固定 + 条件记录"]
    D --> E{ESP3D_HTTP_FEATURE AND http_on?}
    E -->|是| F["mdns_service_add _http._tcp 或 _https._tcp"]
    F --> G{ESP3D_WS_SERVER_SERVICE_FEATURE AND ws_on?}
    G -->|是| H["mdns_service_add _ws._tcp"]
    G -->|否| I{ESP3D_WEBDAV_SERVICES_FEATURE AND webdav_on?}
    H --> I
    I -->|是| J["mdns_service_add _webdav._tcp"]
    I -->|否| K{ESP3D_SOCKET_SERVER_FEATURE AND socket_on?}
    J --> K
    E -->|否| K
    K -->|是| L["mdns_service_add _telnet._tcp"]
    K -->|否| M[return true]
    L --> M
```

---

## `_device-info._tcp` TXT 记录

### 固定记录（始终存在）

| 键 | 值 | 来源 |
|---|---|---|
| `name` | 设备主机名 | `esp3dWifiClient.getHostName()` |
| `board` | 芯片架构 | `CONFIG_IDF_TARGET`（例如 `"esp32"`、`"esp32s3"`） |
| `fw` | 固件基础 | `ESP3D_CODE_BASE`（`"ESP3D-X"`） |
| `ver` | 固件版本 | `ESP3D_X_VERSION`（例如 `"2.0.0.a14"`） |
| `target` | CNC 固件目标 | `ESP3D_TARGET_NAME`（例如 `"FluidNC"`、`"grblHAL"`） |
| `sdk` | ESP-IDF 版本 | `IDF_VER`（例如 `"v5.4.3"`） |
| `flash` | 闪存芯片容量 | `esp_flash_get_size()`（例如 `"16.00 MB"`） |
| `auth` | 认证状态 | `"enabled"` / `"disabled"` —— 编译期 `ESP3D_AUTHENTICATION_FEATURE` |
| `log` | 日志后端/级别 | 编译期 `ESP3D_LOG_BACKEND` + `ESP3D_LOG`（例如 `"serial/debug"`、`"none"`） |
| `fs` | 闪存文件系统名称 + 总容量 | `flashFs.getFileSystemName()` + `getSpaceInfo()`（例如 `"LittleFS/1.44 MB"`） |

#### `log` 值格式

格式：`"<backend>/<level>"`，当日志功能完全禁用时（`ESP3D_LOG == 0`）为 `"none"`。

| 后端标记 | 编译条件 |
|---|---|
| `serial` | `ESP3D_LOG_BACKEND_SERIAL`（默认） |
| `sd` | `ESP3D_LOG_BACKEND_SD` |
| `uart2` | `ESP3D_LOG_BACKEND_UART2` |
| `telnet` | `ESP3D_LOG_BACKEND_TELNET` |
| `websocket` | `ESP3D_LOG_BACKEND_WEBSOCKET` |

| 级别标记 | 编译条件 |
|---|---|
| `all` | `ESP3D_LOG >= ESP3D_LOG_LEVEL_ALL`（4） |
| `debug` | `ESP3D_LOG >= ESP3D_LOG_LEVEL_DEBUG`（3） |
| `warning` | `ESP3D_LOG >= ESP3D_LOG_LEVEL_WARNING`（2） |
| `error` | `ESP3D_LOG >= ESP3D_LOG_LEVEL_ERROR`（1） |

完整的日志参考请参见 [esp3d_log.md](esp3d_log.md)。

### 条件记录

当功能未编译进固件，或 NVS 设置显示其未启用时，该记录不会出现。

| 键 | 示例值 | 门控条件 | 来源 |
|---|---|---|---|
| `psram` | `"8.00 MB"` | `CONFIG_SPIRAM` | `esp_psram_get_size()` |
| `notification` | `"telegram"` / `"email"` / `"pushover"` / `"ifttt"` / `"whatsapp"` / `"homeassistant"` | `ESP3D_NOTIFICATIONS_FEATURE` **且** 类型 ≠ none（NVS） | `esp3d_notification_type` 设置 |
| `camera` | `"ESP32 Cam"` | `ESP3D_CAMERA_FEATURE` | `esp3d_camera.GetModelString()` |
| `bt` | `"pendant/AA:BB:CC:DD:EE:FF"` | `ESP3D_BT_SERIAL_FEATURE` 或 `ESP3D_BT_BLE_FEATURE` | 主机名 + `esp3dNetwork.getBTMac()` |
| `sensor` | `"DHT22"` / `"BMP280"` / `"BME280"` / `"ANALOG"` | `ESP3D_SENSOR_FEATURE` | `ESP3DSensor::getModelString()` |
| `sd-update` | `"ON"` / `"OFF"` | `ESP3D_UPDATE_FEATURE` + `ESP3D_SD_CARD_FEATURE`（NVS） | `esp3d_check_update_on_sd` |
| `web-update` | `"enabled"` | `ESP3D_UPDATE_FEATURE` + `ESP3D_HTTP_FEATURE`（编译期） | — |
| `time` | `"ntp"` / `"manual"` | `ESP3D_TIMESTAMP_FEATURE`（NVS） | `esp3d_use_internet_time` |
| `sd` | `"SPI"` / `"SDIO"` | `ESP3D_SD_CARD_FEATURE`（通过开发板配置在编译期确定） | `esp3dSdConfig.interface_type` |
| `usb` | `"enabled"` | `ESP3D_USB_SERIAL_FEATURE`（编译期） | — |
| `usb-cdc`（a14） | `"enabled"` | `ESP3D_USB_CDC_DEVICE_FEATURE`（编译期） | — |

> `usb-cdc` 与 `usb` 使用同一个槽位：`USB_CDC_DEVICE_SERVICE` 与 `USB_SERIAL_SERVICE` 互斥（`cmake/sanity_check.cmake`），因此 21 个内置槽位依然成立。
| `ssdp` | `"enabled"` | `ESP3D_SSDP_FEATURE`（编译期） | — |

> **`notification`**：当类型为 `none` 时不会出现。记录缺失表示没有启用的通知通道，而不是表示该功能不存在。

> **`bt`**：在没有 PSRAM 的开发板上，蓝牙与 WiFi 互斥。当蓝牙启用时，WiFi 关闭且 mDNS 不运行；此记录为将来支持双射频的开发板预留。功能资源模型请参见 [Network_&_Web_Services.md](Network_and_Web_Services.md)。

---

## TXT 记录构建流程

```mermaid
flowchart TD
    A[registerDeviceInfoService 被调用] --> B[在栈上分配值缓冲区<br/>flash_val fs_val log_val ...]
    B --> C[通过 esp_flash_get_size 计算 flash 大小]
    C --> D[根据 flashFs 计算 fs_val]
    D --> E[根据编译期常量计算 log_val]
    E --> F[声明 txt 数组 - mdns_txt_item_t txt 21 + CUSTOM_MAX]
    F --> G[填充固定记录<br/>name board fw ver target sdk flash auth log fs]
    G --> H{功能宏保护}
    H -->|CONFIG_SPIRAM| I[追加 psram]
    H -->|ESP3D_NOTIFICATIONS_FEATURE| J[读取 NVS - 追加通知]
    H -->|ESP3D_CAMERA_FEATURE| K[添加摄像头]
    H -->|ESP3D_BT_FEATURE| L[添加 bt]
    H -->|ESP3D_SENSOR_FEATURE| M[添加传感器]
    H -->|UPDATE_FEATURE + SD| N[读取 NVS - 添加 sd-update]
    H -->|UPDATE_FEATURE + HTTP| O[添加 web-update]
    H -->|ESP3D_TIMESTAMP_FEATURE| P[读取 NVS - 添加时间]
    H -->|ESP3D_SD_CARD_FEATURE| Q[追加 sd]
    H -->|ESP3D_USB_SERIAL_FEATURE| R[追加 usb]
    H -->|ESP3D_SSDP_FEATURE| S[追加 ssdp]
    I & J & K & L & M & N & O & P & Q & R & S --> T{ESP3D_MDNS_CUSTOM_DEVICE_INFO_TXT 已定义？}
    T -->|是| U[合并自定义记录<br/>覆盖现有键或追加新键]
    T -->|否| V[mdns_service_add _device-info._tcp，带 n 条记录]
    U --> V
```

## 自定义

开发板级和项目级的自定义 TXT 记录会在编译时通过 `customizations/mdns/customizations.h` 注入。每个开发板的 `customizations/` 目录中都有同一个头文件，因此针对开发板的覆盖设置优先于项目级默认值。

### 宏

| 宏 | 应用于 | 效果 |
|---|---|---|
| `ESP3D_MDNS_CUSTOM_ESP3D_TXT` | `_esp3d._tcp` | `{ "key", "value" }` 条目列表。已存在于内置列表中的键会替换其值；新的键会被追加。 |
| `ESP3D_MDNS_CUSTOM_ESP3D_TXT_MAX` | `_esp3d._tcp` | 自定义条目的栈分配大小。必须等于 `ESP3D_MDNS_CUSTOM_ESP3D_TXT` 中的条目数量。默认值：`0`。 |
| `ESP3D_MDNS_CUSTOM_DEVICE_INFO_TXT` | `_device-info._tcp` | 相同的合并行为——覆盖或追加。可被覆盖的内置键：`name`、`board`、`fw`、`ver`、`target`、`sdk`、`flash`、`auth`、`log`、`fs`、`psram`、`notification`、`camera`、`bt`、`sensor`、`sd-update`、`web-update`、`time`、`sd`、`usb`、`ssdp`。 |
| `ESP3D_MDNS_CUSTOM_DEVICE_INFO_TXT_MAX` | `_device-info._tcp` | 栈分配上限。在 ESP32 上每个条目占用 8 字节（两个指针）。默认值：`0`。 |
| `ESP3D_MDNS_ESP3D_TCP_PORT` | 两个服务 | `_esp3d._tcp` 和 `_device-info._tcp` 的发现端口。默认值：`8080`。如有需要在编译时覆盖；它与 HTTP 监听端口无关。 |

### 示例：添加 `vendor` 记录

```c
// customizations/mdns/customizations.h
#define ESP3D_MDNS_CUSTOM_DEVICE_INFO_TXT_MAX 2
#define ESP3D_MDNS_CUSTOM_DEVICE_INFO_TXT \
    { "vendor", "MyCompany" },            \
    { "model",  "My Custom Board" },
```

> 所有字符串值**必须是编译期字符串字面量**。TXT 注册期间不会分配堆内存；所有缓冲区都是 `registerDeviceInfoService()` 内的栈局部变量，并在函数返回前被 `mdns_service_add()` 消费掉。

---

## 扫描 API：发现其他 ESP3D 设备

`ESP3DmDNS` 同时也可充当客户端扫描器。任何代码都可以查询本地网络上的其他 ESP3D 设备并遍历结果。

```mermaid
sequenceDiagram
    participant Caller
    participant MDNS as ESP3DmDNS
    participant IDF as ESP-IDF mdns

    Caller->>MDNS: servicesScan("_esp3d", "_tcp")
    MDNS->>MDNS: freeServiceScan() - 释放之前的结果
    MDNS->>IDF: mdns_query_ptr(service, proto, 3000 ms, MAX_RESULTS)
    IDF-->>MDNS: mdns_result_t* 列表或 NULL
    MDNS->>MDNS: 统计结果数量 - 重置 _currentresult
    MDNS-->>Caller: 计数

    loop while count > 0
        Caller->>MDNS: getRecord(-1) - 迭代器模式
        MDNS-->>Caller: mdns_result_t* - 推进内部指针
    end

    Caller->>MDNS: freeServiceScan()
    MDNS->>IDF: mdns_query_results_free()
```

`getRecord(pos)` 也支持直接按索引访问：传入一个非负的 `pos` 即可按索引遍历链表。

扫描在等待 PTR 响应时会阻塞最多 3 000 ms。调用方不得在 LVGL 任务中运行它——请改用后台 FreeRTOS 任务。

---

## 与 ESP 命令的集成

若干 ESP 命令在持久化网络设置变更后立即调用 `refreshAnnouncements()`，因此无需完整重启即可保持 mDNS 公告一致。

| 命令 | 触发条件 |
|---|---|
| `[ESP120]` | WiFi 模式变更 |
| `[ESP121]` | HTTP 端口或 HTTP 开/关 |
| `[ESP130]` | WiFi SSID / 凭据变更 |
| `[ESP131]` | WiFi 密码变更 |
| `[ESP160]` | 通知类型变更 |
| `[ESP190]` | 恢复出厂设置 / 主机名变更 |
| `[ESP401]` | 通用设置写入（主机名、WS、HTTP 等） |

`refreshAnnouncements()` 在每个调用处都由 `if (esp3dmDNS.started())` 保护——当 mDNS 未运行时它是一个空操作（例如在初始启动阶段、延迟启动尚未触发时）。

---

## 内存设计

所有 TXT 值缓冲区都在 `registerDeviceInfoService()` 内**分配在栈上**：

| 缓冲区 | 大小 | 用途 |
|---|---|---|
| `flash_val[16]` | 16 B | Flash 芯片大小字符串 |
| `fs_val[32]` | 32 B | FS 名称 + 大小字符串 |
| `log_val[20]` | 20 B | 日志后端/级别字符串 |
| `psram_val[16]` | 16 B | PSRAM 大小（条件性） |
| `bt_val[52]` | 52 B | BT 主机名 + MAC（条件性） |
| `txt[21 + CUSTOM_MAX]` | 可变 | `mdns_txt_item_t` 指针对 |

所有缓冲区都在同一栈帧内被 `mdns_service_add()` 消费。ESP-IDF 的 mDNS 协议栈会在调用返回前在内部复制这些字符串，因此无需堆分配，也不存在悬空指针风险。

内置 TXT 槽位的最大数量是 **21**。添加新的内置记录时，必须在数组声明中增加该数值。

---

## 与 SSDP 的关系

mDNS 和 SSDP 针对不同的协议实现相同的设备发现目的（mDNS/DNS-SD 面向 Bonjour/Avahi 客户端；SSDP/UPnP 面向 Windows 及其他 UPnP 客户端）。它们总是按顺序启动——先 mDNS，再 SSDP——以避免两个大型网络初始化同时造成堆内存压力。网络服务模块概述请参见 [Network_&_Web_Services.md](Network_and_Web_Services.md)。

```mermaid
timeline
    title Service startup sequence (approximate)
    section Network ready
        WiFi STA connected : netif up
    section ESP3DNetworkServices begin()
        Authentication : started
        HTTP server : started
        Notifications : started
    section Deferred via handle() loop
        mDNS : ANNOUNCE_DEFER_MS after begin()
        SSDP : SSDP_AFTER_MDNS_MS after mDNS
        Socket client : SOCKET_CLIENT_DEFER_MS after begin()
```

---

## 文件

| 文件 | 角色 |
|---|---|
| `main/modules/mdns/esp3d_mdns.h` | `ESP3DmDNS` 类声明；`ESP3D_MDNS_ESP3D_TCP_PORT` 默认值 |
| `main/modules/mdns/esp3d_mdns.cpp` | `begin()`、`end()`、`refreshAnnouncements()`、`registerAnnouncedServices()`、`registerDeviceInfoService()`、扫描 API |
| `customizations/mdns/customizations.h` | 项目级自定义 TXT 记录宏（默认：全部禁用） |
| `boards/<board>/customizations/mdns/customizations.h` | 开发板专用覆盖 — 优先于项目级 |
| `main/modules/network/esp3d_network_services.cpp` | 延迟启动编排；调用 `esp3dmDNS.begin()` / `end()` |
| `main/core/commands/esp120.cpp` … `esp401.cpp` | 设置变更后调用 `refreshAnnouncements()` 的位置 |


## 设计文档（仓库）

- [mdns](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/mdns.md)
