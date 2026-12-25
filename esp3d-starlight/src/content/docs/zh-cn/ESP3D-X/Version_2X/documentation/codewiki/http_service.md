---
title: "HTTP 服务模块"
---

# HTTP 服务模块

## 简介

HTTP 服务模块（`main/modules/http/`）是固件的主要远程访问网关。它承载单个 ESP-IDF `httpd` 服务器实例，该实例同时提供内嵌 WebUI 服务、暴露类 REST 的命令/文件 API、处理多部分文件上传、将连接升级为 WebSocket，并可选地实现 WebDAV 协议——全部通过单个 TCP 端口，使用普通 HTTP 或 TLS（HTTPS）。

该模块**依赖网络**：它由 [`ESP3DNetworkServices`](network.md) 在 WiFi 协议栈就绪后才启动，并在网络断开时干净地关闭。它是**条件编译**的：大多数子系统（HTTPS、SD 卡、WebDAV、WebSocket、身份验证、PSRAM 缓存、摄像头、SSDP）都由 `CMakeLists.txt` 中的功能开关控制，并由 `cmake/sanity_check.cmake` 进行校验。

> ⚠️ **SKU 限制** —— 在默认构建中，HTTP 服务与 `SOCKET_CLIENT_SERVICE` 互斥（CNC-over-WiFi TCP 会占用 WebUI）。参见 `cmake/sanity_check.cmake` 和 [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md)。

---

## 架构概述

```mermaid
graph TD
    subgraph Network_Layer["网络层"]
        NW[ESP3DNetwork]
        NWS[ESP3DNetworkServices]
    end

    subgraph HTTP_Service["HTTP 服务（端口 80 / 443）"]
        HS[ESP3DHttpService\nesp3dHttpService]
        CACHE[ESP3DWebUiPsramCache\nwebUiPsramCache\n仅 PSRAM_FEATURE]
    end

    subgraph URI_Handlers["URI 处理程序（在 begin() 中注册）"]
        H_ROOT["GET /"]
        H_CMD["GET /command"]
        H_CFG["GET /config"]
        H_FAV["GET /favicon.ico"]
        H_LOGIN["POST /login"]
        H_FILES["GET|POST /files\n(flash FS)"]
        H_SD["GET|POST /sdfiles\nSD_CARD_FEATURE"]
        H_UPD["POST /updatefw\nUPDATE_FEATURE"]
        H_WS_UI["GET /ws ↑WS\nWEBUI_SERVER_FEATURE"]
        H_WS_DATA["GET /wsdata ↑WS\nWS_SERVER_FEATURE"]
        H_WEBDAV["ANY /webdav/?*\n12 methods\nWEBDAV_FEATURE"]
        H_SSDP["GET /description.xml\nSSDP_FEATURE"]
        H_SNAP["GET /snap\nCAMERA_FEATURE"]
        H_404["404 处理程序"]
    end

    subgraph Downstream_Services["下游服务"]
        WS_UI[ESP3DWebUiService\nWebUI WebSocket]
        WS_DATA[ESP3DWsDataService\nData WebSocket]
        AUTH[ESP3DAuthenticationService]
        GFS[ESP3DGlobalFileSystem]
        FLASH[ESP3DFlash]
        SD[ESP3DSD]
        GCODE[ESP3DGCodeHostService]
    end

    NW --> NWS
    NWS -->|"begin() 当 WiFi 就绪时"| HS
    HS --> CACHE
    HS --> H_ROOT & H_CMD & H_CFG & H_FAV & H_LOGIN
    HS --> H_FILES & H_SD & H_UPD
    HS --> H_WS_UI & H_WS_DATA & H_WEBDAV
    HS --> H_SSDP & H_SNAP & H_404

    H_WS_UI --> WS_UI
    H_WS_DATA --> WS_DATA
    H_FILES & H_SD & H_WEBDAV --> GFS
    H_FILES --> FLASH
    H_SD --> SD
    H_LOGIN & H_CMD & H_FILES & H_SD --> AUTH
    HS -->|"isStreamingActive()"| GCODE
```

---

## 组件关系

```mermaid
classDiagram
    class ESP3DHttpService {
        -bool _started
        -httpd_handle_t _server
        -uint32_t _port
        -bool _webdav_active
        -bool _is_https
        -char* _chunk
        -list~pair~ _sockets_list
        -PostUploadContext _post_files_upload_ctx$
        -PostUploadContext _post_sdfiles_upload_ctx$
        -PostUploadContext _post_updatefw_upload_ctx$
        -PostUploadContext _post_login_ctx$
        +begin() bool
        +handle()
        +end()
        +process(msg)
        +streamFile(path, req) esp_err_t
        +getAuthenticationLevel(req)$ ESP3DAuthenticationLevel
        +isStreamingActive() bool
        +webdavActive(fromSettings) bool
        +sendStringChunk(req, str, autoClose) esp_err_t
        +sendBinaryChunk(req, data, len, autoClose) esp_err_t
        +sendBufferChunked(req, data, len) esp_err_t
        +pushError(errcode, st)
        +push(type, fd)
        +pop(type, fd)
    }

    class PostUploadContext {
        +writeFn fn_ptr
        +nextHandler fn_ptr
        +uint packetReadSize
        +uint packetWriteSize
        +list~pair~ args
    }

    class ESP3DWebUiPsramCache {
        -vector~CacheEntry~ _entries
        -size_t _total_bytes
        +rebuild()
        +tryServe(path, req) bool
        +entryCount() size_t
        +totalBytes() size_t
        -_clear()
        -_loadFile(fsPath)
        -_scanDir(dirPath, prefix, recurse)
    }

    class CacheEntry {
        +string path
        +char* data
        +size_t size
    }

    class StreamFileGlobalFsGuard {
        -const char* path_
        -bool acquired_
        +access() bool
    }

    ESP3DHttpService "1" --> "4" PostUploadContext : 拥有（静态）
    ESP3DHttpService ..> ESP3DWebUiPsramCache : 使用（PSRAM_FEATURE）
    ESP3DHttpService ..> StreamFileGlobalFsGuard : 在 streamFile() 中创建
    ESP3DWebUiPsramCache "1" --> "0..*" CacheEntry : 持有
```

---

## 模块文件布局

```
main/modules/http/
├── esp3d_http_service.h            # Class declaration, enums, PostUploadContext
├── esp3d_http_service.cpp          # Lifecycle + core utilities
├── esp3d_webui_psram_cache.h       # PSRAM cache declaration (PSRAM_FEATURE)
├── esp3d_webui_psram_cache.cpp     # PSRAM cache implementation
└── handlers/
    ├── flash/
    │   ├── esp3d_files.cpp         # GET|POST /files — flash FS browser
    │   └── esp3d_upload_files.cpp  # Multipart upload → flash write
    ├── sd/
    │   ├── esp3d_sdfiles.cpp       # GET|POST /sdfiles — SD card browser
    │   └── esp3d_upload_sdfiles.cpp
    ├── updatefw/
    │   └── esp3d_updatefw.cpp      # POST /updatefw — OTA / partition raw write
    ├── webdav/
    │   ├── esp3d_webdav_propfind.cpp
    │   └── ...                     # One file per WebDAV method
    └── ...                         # command, config, root, login, ws handlers
```

---

## 生命周期

### 启动（`begin()`）

```mermaid
flowchart TD
    A([begin 由\nESP3DNetworkServices 调用]) --> B{NVS 中已启用\nHTTP？}
    B -- 否 --> Z([return true - 空操作])
    B -- 是 --> C{PSRAM_FEATURE？\n在 SPIRAM 中分配 _chunk}
    C --> D[从 NVS 设置中读取 HTTP 端口]
    D --> E[按功能标志统计\nURI 处理程序]
    E --> RB{PSRAM_FEATURE？}
    RB -- 是 --> R[webUiPsramCache.rebuild\n在 httpd_start 之前]
    RB -- 否 --> F{HTTPS_FEATURE？}
    R --> F
    F -- 是 --> G[_loadCerts 从\n/fs/cert/server.crt + .key 加载]
    G --> H{证书已加载？}
    H -- 是 --> I[httpd_ssl_start\n在配置的端口上启用 HTTPS]
    H -- 否 --> J[httpd_start\nHTTP 回退，允许上传证书]
    F -- 否 --> J
    I & J --> K{服务器启动成功？}
    K -- 否 --> ERR([记录错误、释放证书、返回 false])
    K -- 是 --> L[根据功能标志注册 URI 处理程序\n]
    L --> M{WEBUI_SERVER\n功能？}
    M -- 是 --> N[esp3dWsWebUiService.begin]
    M -- 否 --> O{WS_SERVER\n功能？}
    N --> O
    O -- 是 --> P[esp3dWsServerDataService.begin]
    O -- 否 --> S([_started = true，返回 true])
    P --> S
```

PSRAM 缓存会在 `httpd_start()` 和处理器注册**之前**重建：此时尚不能服务任何请求，因此 `tryServe()` 不会在 `rebuild()` 修改条目列表的同时遍历它。重建只需要 flash 文件系统；即使服务器随后启动失败，重建也会执行（缓存只是为下一次 `begin()` 做好准备）。

### 关闭（`end()`）

1. 停止 `esp3dWsWebUiService` 和 `esp3dWsServerDataService`。
2. 注销所有 URI 处理器。
3. 调用 `httpd_ssl_stop`（HTTPS）或 `httpd_stop`（HTTP），并释放 TLS 证书/密钥缓冲区。
4. 清除所有活动的 WebUI 认证会话（`clearSessions(ESP3DClientType::webui)`）。
5. 将 `_server` 重置为 `nullptr`，`_started` 重置为 `false`。

### 周期性维护（`handle()`）

由 `ESP3DNetworkServices::handle()` 在定时器节拍中调用。它委托 `esp3dWsWebUiService.handle()` 和 `esp3dWsServerDataService.handle()` 来清理僵尸客户端。

---

## URI 路由映射

| URI | 方法 | 功能开关 | 处理器 | 需要认证 |
|-----|-----------|---------------|---------|---------------|
| `/` | GET | 始终 | `root_get_handler` | 否 |
| `/favicon.ico` | GET | 始终 | `favicon_ico_handler` | 否 |
| `/command` | GET | 始终 | `command_handler` | 是 |
| `/config` | GET | 始终 | `config_handler` | 否 |
| `/files` | GET | 始终 | `files_handler` | 是 |
| `/files` | POST | 始终 | `post_multipart_handler` → flash 上传 | 是 |
| `/login` | POST | 始终 | `post_multipart_handler` → `login_handler` | 否 |
| `/sdfiles` | GET | `ESP3D_SD_CARD_FEATURE` | `sdfiles_handler` | 是 |
| `/sdfiles` | POST | `ESP3D_SD_CARD_FEATURE` | `post_multipart_handler` → SD 上传 | 是 |
| `/updatefw` | POST | `ESP3D_UPDATE_FEATURE` | `post_multipart_handler` → 固件/分区写入 | 管理员 |
| `/ws` | GET ↑WS | `ESP3D_WEBUI_SERVER_FEATURE` | `websocket_webui_handler` | 否 |
| `/wsdata` | GET ↑WS | `ESP3D_WS_SERVER_SERVICE_FEATURE` | `websocket_data_handler` | 否 |
| `/snap` | GET | `ESP3D_CAMERA_FEATURE` | `snap_handler` | 是 |
| `/description.xml` | GET | `ESP3D_SSDP_FEATURE` | `description_xml_handler` | 否 |
| `/webdav/?*` | GET、PUT、DELETE、MKCOL、PROPFIND、OPTIONS、HEAD、MOVE、COPY、LOCK、UNLOCK、PROPPATCH | `ESP3D_WEBDAV_SERVICES_FEATURE` | `webdav_*_handler` | 是 |
| *(兜底匹配)* | 任意 | 始终 | `file_not_found_handler`（404） | 否 |

> **`/command` 实时命令（a14）。** 实时性判定在接收时完成，位于 `command_handler`（`handlers/esp3d_command.cpp`）。浏览器以 UTF-8 编码该参数，因此实时字节 `0x80`–`0xA4` 会以 `%C2%xx` 的形式到达：当整条命令恰好就是这一对字节时（`esp3d_rx_is_utf8_realtime_pair()`），会去掉 `0xC2`。如果命令恰好只有一个字节且 `esp3d_rx_is_line_start_realtime()` 为真，则它作为实时的高优先级消息发送，不带任何附加内容（无 `\n`），绕过 gcode 主机队列。更长的内容都视为普通行。规则与 WebSocket 路径相同（[websocket_server.md](websocket_server.md)，“文本帧累积”）。

> WebDAV 使用 `httpd_uri_match_wildcard` 进行 URI 匹配。当 `ESP3D_WEBDAV_SERVICES_FEATURE` 被禁用时，会改用精确匹配模式，以避免在某些 IDF 版本上干扰 WebSocket 路由选择。

---

## 认证流程

认证在编译期完全可选（`ESP3D_AUTHENTICATION_FEATURE`）。禁用时，所有请求都被视为 `admin`。

`esp3d_authentication_types.h` 中定义了三个级别：
- `guest` — 未认证
- `user` — 受密码保护，权限受限
- `admin` — 完全访问

### 级别解析顺序

```mermaid
flowchart TD
    A([getAuthenticationLevel called]) --> B{POST args present?\nSUBMIT + USER + PASSWORD}
    B -- Found and SUBMIT=YES --> C{USER == admin?}
    C -- Yes and password OK --> ADMIN([admin])
    C -- No: user and password OK --> USER([user])
    B -- Missing or SUBMIT not YES --> D{Authorization header?\nBasic auth}
    D -- admin creds match --> ADMIN
    D -- user creds match --> USER
    D -- No match --> E{ESPSESSIONID cookie\npresent?}
    E -- Valid cookie and record found --> F{Session timeout\nconfigured?}
    F -- No timeout --> G[Refresh last_time]
    G --> SESS([return record.level])
    F -- Within timeout --> G
    F -- Expired --> H[Clear session record\nSet-Cookie Max-Age=0]
    H --> GUEST([guest])
    E -- No cookie or no record --> GUEST

    ADMIN --> I{Level != guest:\ncreate/update session}
    USER --> I
    I -- No existing session --> J[create_session_id\ncreateRecord\nSet-Cookie: ESPSESSIONID=...]
    I -- Existing session --> K[Update record.level\nand last_time]
```

会话存储在 `ESP3DAuthenticationService` 中（参见 [authentication.md](authentication.md)）。会话 ID 是由客户端 IP 和套接字 ID 派生出的 24 个字符的字符串。Cookie 使用 `HttpOnly; SameSite=Strict` 属性。

> ⚠️ **HTTPS 安全头** —— 在通过 TLS 运行时，每个响应都会添加 `Strict-Transport-Security`（`max-age=31536000`）和 `Content-Security-Policy: upgrade-insecure-requests`。CSP 头会使浏览器透明地将 WebUI JS 发出的所有子请求从 `ws://` 升级为 `wss://`，包括那些由不带 scheme 前缀的主机 IP 构造的 WebSocket 连接。

---

## 上传流水线

所有文件上传（闪存、SD、固件）共用同一个 `post_multipart_handler` 入口点。上传目标由存储在 `httpd_uri_t::user_ctx` 中的 `PostUploadContext` 决定。

```mermaid
flowchart TD
    C([收到 POST 请求]) --> PM[post_multipart_handler]
    PM --> CTX{user_ctx =\nPostUploadContext 指针}
    CTX --> BS[getBoundaryString\n取自 Content-Type 头]
    BS --> LOOP[通过 httpd_req_recv\n读取 multipart 数据块]
    LOOP --> PARSE[解析 boundary、\n头部与主体分段]
    PARSE --> ARGS[非文件字段存入\nctx.args 列表]
    PARSE --> WRITE{文件分段：\n调用 ctx.writeFn}
    WRITE --> FLASH_W[upload_to_flash_handler\nflashFs.write]
    WRITE --> SD_W[upload_to_sd_handler\nsd.write]
    WRITE --> FW_W[upload_to_updatefw_handler\nOTA 或原始分区]
    FLASH_W & SD_W & FW_W --> NEXT[调用 ctx.nextHandler\n例如 files_handler]
    NEXT --> RESP([返回给客户端的 JSON 响应])
```

### 上传状态（`ESP3DUploadState`）

| 状态 | 含义 |
|-------|---------|
| `upload_start` | 该文件的第一个数据块——打开/创建目标 |
| `file_write` | 中间数据块——追加数据 |
| `upload_end` | 最后一个数据块——关闭/提交目标 |
| `upload_aborted` | 传输错误——丢弃并清理 |

### 上传错误码（`ESP3DUploadError`）

| 错误码 | 含义 |
|------|---------|
| `no_error` | 成功 |
| `authentication_failed` | 身份验证检查拒绝了该请求 |
| `file_create_failed` | 无法创建目标文件 |
| `write_failed` | 写入 I/O 错误 |
| `not_enough_space` | 文件系统已满 |
| `start_update_failed` | OTA `esp_ota_begin` 失败 |
| `mount_sd_failed` | 无法访问 SD 卡 |
| `memory_allocation` | `malloc` 返回空 |
| `access_denied` | 流式传输进行中——写入被阻止 |
| `wrong_size` | 上传大小不匹配 |
| `update_failed` | OTA `esp_ota_end` 或校验失败 |

错误以 `ERROR:<code>:<message>\n` 的形式通过 WebUI WebSocket 经 `pushError()` 发送，该函数会调用 `esp3dWsWebUiService.pushText()`：与流式输出一样，每个接收方在收到文本之前都会先检查其会话（参见 [websocket_server.md](websocket_server.md)）。

### 静态上传上下文

有四个 `PostUploadContext` 实例被声明为 `ESP3DHttpService` 的 `static` 成员：

| 上下文 | URI | writeFn | nextHandler |
|---------|-----|---------|-------------|
| `_post_files_upload_ctx` | POST `/files` | `upload_to_flash_handler` | `files_handler` |
| `_post_sdfiles_upload_ctx` | POST `/sdfiles` | `upload_to_sd_handler` | `sdfiles_handler` |
| `_post_updatefw_upload_ctx` | POST `/updatefw` | `upload_to_updatefw_handler` | `updatefw_handler` |
| `_post_login_ctx` | POST `/login` | `NULL` | `login_handler` |

登录上下文中的 `writeFn = NULL` 表示不写入任何文件数据；只有 `args` 列表（SUBMIT、USER、PASSWORD 字段）会被填充，供 `getAuthenticationLevel()` 使用。

---

## 文件服务（`streamFile`）

由 `root_get_handler` 和 `files_handler` 使用，用于提供来自闪存的静态内容。

```mermaid
flowchart TD
    SF([已调用 streamFile]) --> PATH{是否提供\npath 参数？}
    PATH -- 是 --> DIRECT[直接使用 path]
    PATH -- 否 --> QS[将 URL 查询字符串\n解码为文件名]
    DIRECT & QS --> PSRAM{PSRAM_FEATURE？\n尝试从缓存提供}
    PSRAM -- 缓存命中 --> CACHED([从 SPIRAM 发送\n返回 ESP_OK])
    PSRAM -- 未命中 --> GUARD[StreamFileGlobalFsGuard\nglobalFs.accessFS]
    GUARD --> EXISTS{探测压缩变体}
    EXISTS -- .br 存在且为 HTTPS --> BR[打开 .br 文件\nContent-Encoding: br]
    EXISTS -- .gz 存在 --> GZ[打开 .gz 文件\nContent-Encoding: gzip]
    EXISTS -- 仅普通文件 --> PLAIN[打开普通文件]
    BR & GZ & PLAIN --> MIME[根据文件扩展名\n设置 Content-Type]
    MIME --> STREAM[以 STREAM_CHUNK_SIZE 为单位循环 fread\nhttpd_resp_send_chunk\n+ 各块之间 taskYIELD]
    STREAM --> DONE([发送终止的空块])
    GUARD -->|析构函数| REL[globalFs.releaseFS]
```

`StreamFileGlobalFsGuard` 是一个 RAII 包装器（匿名命名空间），它保证在每一条退出路径上都会调用 `globalFs.releaseFS()`，包括分块发送循环期间的提前返回。

**压缩变体的优先级：**
1. `.br`（Brotli）—— 仅在 HTTPS 下提供（`_is_https` 标志），因为浏览器只会在安全连接上声明 `Accept-Encoding: br`。
2. `.gz`（Gzip）—— 在 HTTP 和 HTTPS 下，只要可用就提供。
3. 原始文件 —— 回退方案。

> **带 PSRAM 的开发板** —— `_chunk` 通过 `heap_caps_malloc(STREAM_CHUNK_SIZE, MALLOC_CAP_SPIRAM)` 在 SPIRAM 中分配。在不带 PSRAM 的开发板上，它是一个静态 `.bss` 数组。`STREAM_CHUNK_SIZE` 在 `boards/*/components/bsp/tasks_def.h` 中按开发板定义。

---

## PSRAM WebUI 缓存（`ESP3DWebUiPsramCache`）

仅在定义了 `ESP3D_PSRAM_FEATURE` 时启用。它在 HTTP 服务启动时，把以读取为主的 WebUI 资源从 flash 预加载到 SPIRAM，这样在 G 代码流运行期间就无需访问 flash 总线即可提供这些资源（参见 [gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md)）。

### 缓存的资源匹配模式

| 资源类型 | 扫描位置 | 名称过滤器 |
|------------|-------------------|-------------|
| 主页面 | `<mp>/` | `index.html[.gz]` |
| 偏好设置 | `<mp>/` | `preferences.json[.gz]` |
| 主题 | `<mp>/themes/` 和 `<mp>/` | `theme-*` |
| 扩展 | `<mp>/extensions/` 和 `<mp>/` | `esp3dext-*/`（整个子树，不做过滤） |
| 语言包 | `<mp>/languages/` 和 `<mp>/` | `lang-*.json[.gz]` |

扩展子目录（`esp3dext-<name>/`）会被完整缓存 —— 包括嵌套的 `assets/` 文件夹 —— 通过 `_scanDir(..., recurse=true)` 实现。

### 缓存生命周期

```mermaid
sequenceDiagram
    participant HS as ESP3DHttpService
    participant CACHE as webUiPsramCache
    participant FS as globalFs / flashFs
    participant SPIRAM as SPIRAM 堆

    HS->>CACHE: rebuild()
    CACHE->>CACHE: _clear() - 用 heap_caps_free 释放所有条目
    CACHE->>FS: accessFS(mount_point)
    loop 对每个候选路径 / 模式
        CACHE->>FS: stat(path)
        FS-->>CACHE: entry_stat
        CACHE->>SPIRAM: heap_caps_malloc(size, MALLOC_CAP_SPIRAM)
        CACHE->>FS: open → fread → close
        CACHE->>CACHE: push_back CacheEntry
    end
    CACHE->>FS: releaseFS()

    Note over HS,CACHE: 每次对已缓存路径发起 GET 请求时：
    HS->>CACHE: tryServe(path, req)
    CACHE->>CACHE: 搜索 _entries（.gz 优先于普通文件）
    alt 缓存命中
        CACHE->>HS: httpd_resp_send 来自 SPIRAM
        CACHE-->>HS: 返回 true
    else 缓存未命中
        CACHE-->>HS: 返回 false，调用方回退到 flash
    end
```

缓存命中时使用 `httpd_resp_send()` 一次性发送，该函数会根据缓冲区大小设置 `Content-Length`。它不使用 `sendBufferChunked()`：分块传输与同一响应中的 `Content-Length` 头同时出现是非法的（RFC 9112）。

### 线程安全

该缓存由 httpd 任务和写入闪存文件系统的任务共享，因此其条目列表由一个 `pthread_mutex_t` 保护（在构造函数中初始化，即静态初始化阶段、`app_main()` 之前）：

- `tryServe()` 在锁内查找条目，将其 `in_use` 计数器加一并复制数据指针和大小，然后**在网络发送之前释放锁**。发送完成后它再次获取锁，通过数据指针找到该条目并将 `in_use` 减一。
- `rebuild()`、`_clear()` 和 `invalidate()` 仅在 `in_use == 0` 时释放缓冲区。正在发送的条目只会被分离（`removed = true`，路径清空）；`tryServe()` 在其发送结束时释放缓冲区。随后 `_purgeDetached()` 会删除缓冲区已释放的条目。
- `entryCount()` / `totalBytes()` 在不加锁的情况下读取（仅用于遥测）。

### 保持缓存最新

| 触发条件 | 调用 |
|---------|------|
| `begin()` | `rebuild()`（在 `httpd_start()` 之前） |
| 上传到闪存（`/files` POST、`upload_end`） | `rebuild()` |
| 对闪存执行 WebDAV PUT、DELETE、MKCOL、MOVE、COPY（成功） | `rebuild()` |
| WebSocket 文件上传结束（`esp3d_ws_data_service.cpp`） | `invalidate(full_path)` |
| `preferences.json` 由 `ESP3DJsonSettings` 写入或创建 | `invalidate("<mount>/preferences.json")` |

`invalidate(path)` 会丢弃一个条目，使用与 `tryServe()` 相同的路径约定（例如 `/fs/preferences.json`）。当该路径未被缓存或缓存为空时（功能关闭、无 PSRAM），它是一个安全的空操作，并且可以从任意任务中调用。

---

## 闪存文件处理器（`/files`）

在 `handlers/flash/esp3d_files.cpp` 中实现。响应 GET（目录列表 + 文件操作）和 POST（通过 `post_multipart_handler` 上传文件）。

### GET `/files` — JSON 响应格式

查询参数：`path`（URL 解码）、`action`（`delete` / `deletedir` / `createdir`）、`filename`。

```json
{
  "files": [
    {"name": "index.html.gz", "size": "142 KB", "time": "2024-01-15 10:30:00"},
    {"name": "themes", "size": "-1"}
  ],
  "path": "/",
  "occupation": "42",
  "status": "ok",
  "total": "1.50 MB",
  "used": "630 KB"
}
```

- 目录始终使用 `"size": "-1"`。
- 仅当定义了 `ESP3D_TIMESTAMP_FEATURE` 时才会包含 `time` 字段。
- **挂载前缀剥离**：处理程序在任何文件系统调用之前，会先规范化诸如 `/fs/fs/…`（某些 WebUI 版本产生的重复挂载前缀）的路径。所有重复出现的闪存挂载点前缀都会被剥离，直到不再剩余。

---

## SD 卡文件处理器（`/sdfiles`）

实现于 `handlers/sd/esp3d_sdfiles.cpp`。其结构与闪存处理器相同，但操作的是 `sd` 单例（`ESP3DSD`）而非 `flashFs`。由 `ESP3D_SD_CARD_FEATURE` 控制。

空间上报使用 `uint64_t` 而非 `size_t`，以支持超过 4 GB 的大容量 SD 卡。

---

## WebDAV 处理器（`/webdav/?*`）

实现分布于 `handlers/webdav/`。由 `ESP3D_WEBDAV_SERVICES_FEATURE` 控制。它操作 `globalFs`，因此通过全局文件系统抽象同时覆盖闪存和 SD 卡（参见 [filesystem.md](filesystem.md)）。

### 支持的方法

| HTTP 方法 | 处理器 | 语义 |
|-------------|---------|-----------|
| `GET` | `webdav_get_handler` | 下载文件 |
| `PUT` | `webdav_put_handler` | 上传 / 覆盖文件 |
| `DELETE` | `webdav_delete_handler` | 删除文件或空目录 |
| `MKCOL` | `webdav_mkcol_handler` | 创建目录 |
| `PROPFIND` | `webdav_propfind_handler` | 列出属性（`Depth: 0` 或 `Depth: 1`） |
| `PROPPATCH` | `webdav_proppatch_handler` | 属性更新桩实现（返回 200） |
| `OPTIONS` | `webdav_options_handler` | 通告允许的方法 |
| `HEAD` | `webdav_head_handler` | 仅返回文件元数据，不含响应体 |
| `MOVE` | `webdav_move_handler` | 重命名 / 移动 |
| `COPY` | `webdav_copy_handler` | 复制文件 |
| `LOCK` | `webdav_lock_handler` | 建议锁（为需要它的客户端提供的桩实现） |
| `UNLOCK` | `webdav_unlock_handler` | 释放建议锁 |

### 协议加固（a14）

| 处理器 | 行为 |
|---------|----------|
| `GET` | 不手动设置 `Content-Length`：文件通过 `httpd_resp_send_chunk()` 流式发送，因此 httpd 会将响应封装为 `Transfer-Encoding: chunked`。两个头部同时出现是非法的（RFC 9112），严格的 WebDAV 客户端会截断或拒绝该文件。 |
| `HEAD` | 成功时：`httpd_resp_send(req, NULL, file_size)`，因此 httpd 会发出 `Content-Length` 并附带空响应体（RFC 9110）。错误以空消息发送，因为 HEAD 响应不得携带响应体。 |
| `PUT` | `Content-Length` 使用 `strtoull()` 解析并完整校验（而非 `atoi()`，后者会接受垃圾输入并在超过 `INT_MAX` 时溢出）。缺失或无效的值会以 **411 Length Required** 应答，而不是静默创建空文件。不排空请求体；WebDAV 头部带有 `Connection: close`，因此响应之后套接字即关闭。 |
| `COPY` | 当源路径与目标路径相同时以 **403** 拒绝（在 `Overwrite: T` 下，以 `w` 方式打开的目标会截断正在读取的源）。可用空间在**目标**卷上检查，该卷可能是另一个文件系统（闪存与 SD 卡）。 |
| `MOVE` | 当源路径与目标路径相同时以 **403** 拒绝（覆盖步骤会在重命名之前删除源）。 |
| `PROPFIND` | 与其他处理器一样，请求路径会经过共享的 `esp3d_webdav_vfs_path_from_req_uri()` 辅助函数：它解码 URI，并通过返回空路径来拒绝路径穿越（`..`、反斜杠），此时应答 400。 |

同路径检查使用 `strcasecmp()`，因为 FAT 不区分大小写。`http_send_response()` 现在支持状态 411。

### PROPFIND 深度处理

对目录使用 `Depth: 1` 时，会为每个直接子项输出一个 `<D:response>` XML 元素，这些子项通过 `globalFs.readdir()` 获取。Infinity 深度或除 `0` / `1` 之外的任何值都会被限制为 `1`。每个元素都包含 `getlastmodified`、`creationdate`、`resourcetype`、`getcontentlength`（仅文件）和 `displayname`。

WebDAV 可以在运行时切换，无需重启服务器，方法是调用 `webdavActive(fromSettings=true)`，它会重新读取 `esp3d_webdav_on` NVS 键。

### PROPFIND 响应流程

```mermaid
sequenceDiagram
    participant Client as WebDAV 客户端
    participant HS as ESP3DHttpService
    participant GFS as globalFs

    Client->>HS: PROPFIND /webdav/themes/ Depth: 1
    HS->>HS: webdav_propfind_handler
    HS->>HS: webdavActive() 检查
    HS->>HS: getAuthenticationLevel 检查
    HS->>HS: _clearPayload（丢弃 PROPFIND XML 正文）
    HS->>HS: 解析 Depth 头，将 infinity 限制为 1
    HS->>GFS: accessFS("/themes/")
    GFS-->>HS: true
    HS->>GFS: stat("/themes/")
    GFS-->>HS: entry_stat（目录）
    HS->>Client: 207 Multi-Status + XML 头
    HS->>Client: /themes/ 本身的响应元素
    HS->>GFS: opendir("/themes/")
    loop 每个目录项
        HS->>GFS: stat(entry)
        GFS-->>HS: entry_stat
        HS->>Client: 响应元素（分块发送）
    end
    HS->>GFS: closedir
    HS->>GFS: releaseFS
    HS->>Client: XML 页脚 + 终止空块
```

---

## HTTPS / TLS 支持

由 `ESP3D_HTTPS_FEATURE` 控制。在 mbedTLS 之上使用 `esp_https_server`。

### 证书加载（`_loadCerts`）

```mermaid
flowchart TD
    LC([_loadCerts 被调用]) --> FREE[_freeCerts - 释放任何\n先前已加载的缓冲区]
    FREE --> ACC{globalFs.accessFS\n/fs/cert/}
    ACC -- 失败 --> NHTTP([return false → 回退到 HTTP])
    ACC -- 成功 --> ST{stat server.crt\n和 server.key}
    ST -- 缺失 --> REL[releaseFS] --> NHTTP
    ST -- 已找到 --> ALLOC["heap_caps_malloc × 2\nMALLOC_CAP_SPIRAM\n(size + 1 用于空终止符)"]
    ALLOC -- 失败 --> FERR[_freeCerts、releaseFS] --> NHTTP
    ALLOC -- 成功 --> READ[fread cert buffer\nfread key buffer]
    READ --> REL2[releaseFS]
    REL2 --> LOADED([返回 true → HTTPS 服务器])
```

- 证书存储在 SPIRAM 中，贯穿服务器实例的整个生命周期。
- `+1` 的空终止符是 mbedTLS PEM 解析器所要求的。
- 如果启动时未找到证书，服务器会回退到普通 HTTP，这样用户无需串口连接即可通过 WebUI 上传证书。
- 在 `end()` 或启动失败时，`_freeCerts()` 始终释放两个缓冲区，以防止在 `begin()` 重试过程中发生泄漏。

### HTTPS 响应头

| 头部 | 值 | 用途 |
|--------|-------|---------|
| `Strict-Transport-Security` | `max-age=31536000` | HSTS —— 浏览器自动将后续的 HTTP 请求升级 |
| `Content-Security-Policy` | `upgrade-insecure-requests` | WebUI 的子请求（XHR、WebSocket）被静默升级为 TLS |

---

## WebSocket 集成

HTTP 服务充当 WebSocket 连接的**传输层**。它持有 `httpd` 服务器句柄；WebSocket 服务（见 [websocket_server.md](websocket_server.md)）持有客户端状态。

```mermaid
sequenceDiagram
    participant Browser
    participant HS as ESP3DHttpService（httpd）
    participant WS_UI as esp3dWsWebUiService
    participant WS_DATA as esp3dWsServerDataService

    Browser->>HS: GET /ws\nUpgrade: websocket\nSec-WebSocket-Protocol: webui-v3
    HS->>WS_UI: websocket_webui_handler(req)
    WS_UI-->>Browser: 101 Switching Protocols

    Browser->>HS: GET /wsdata Upgrade: websocket
    HS->>WS_DATA: websocket_data_handler(req)
    WS_DATA-->>Browser: 101 Switching Protocols

    Browser->>HS: TCP 关闭（socketFd N）
    HS->>HS: close_fn(hd, socketFd N)
    HS->>HS: httpd_ws_get_fd_info → 判定套接字类型
    HS->>WS_UI: 若为 WS 或 webui 服务已知的套接字，则调用 onClose(N)
    HS->>WS_DATA: 若为 WS 或 wsdata 服务已知的套接字，则调用 onClose(N)
    Note right of HS: 普通 HTTP 的关闭不会被转发。\n文件描述符回收防护机制可防止\n误判的会话断开。
```

套接字类型分类（`httpd_ws_get_fd_info` + 检查各服务的客户端注册表）可防止把普通 HTTP 的 `close_fn` 事件转发给 WebSocket 服务。这一点很重要，因为 `httpd` 会复用文件描述符：新的 HTTP 连接可能获得与最近关闭的 WebSocket 相同的 fd。

---

## 流式传输活动守卫

`isStreamingActive()` 查询 `gcodeHostService.getState()`，当 G-code 流处于 `processing` 状态时返回 `true`。

**对 HTTP 处理器的影响：**
- Flash 和 SD 的**文件写入会被立即拒绝**（不会排队或延迟），通过返回 `ESP3DUploadError::access_denied` 实现。这避免了 HTTP 上传 I/O 与 G-code 流式传输任务在共享的 flash/SD 总线上产生争用。
- 用于静态 WebUI 内容的**文件读取**从 PSRAM 缓存提供（当 `ESP3D_PSRAM_FEATURE` 启用时），完全绕过 flash 总线。

---

## 通用响应工具函数

所有处理器都共用 `ESP3DHttpService` 上的这些辅助函数：

| 方法 | 说明 |
|--------|-------------|
| `httpd_resp_set_http_hdr(req)` | 设置 `User-Agent` 和 `Host` 响应头；在 HTTPS 下添加 HSTS + CSP |
| `sendStringChunk(req, str, autoClose)` | 将以空字符结尾的字符串作为一个分块响应段发送 |
| `sendBinaryChunk(req, data, len, autoClose)` | 将原始二进制缓冲区作为一个分块段发送 |
| `sendBufferChunked(req, data, len)` | 将大缓冲区切分为 `STREAM_CHUNK_SIZE` 大小的块，并在每块之间调用 `taskYIELD` |
| `hasArg(req, name)` / `getArg(req, name)` | 读取已解析到当前 `PostUploadContext::args` 列表中的表单字段 |
| `pushError(errcode, msg)` | 通过 WebUI WebSocket 广播 `ERROR:<code>:<msg>\n` |
| `getBoundaryString(req)` | 使用静态固定大小的缓冲区从 `Content-Type` 头中提取 MIME 边界 |
| `streamFile(path, req)` | 从 flash 提供文件，优先使用 PSRAM 缓存，其次是 `.br`，再是 `.gz`，最后是原始文件 |

---

## 完整的请求处理示例

```mermaid
sequenceDiagram
    participant Client as 浏览器 / 工具
    participant httpd as ESP-IDF httpd
    participant HS as ESP3DHttpService
    participant AUTH as AuthService
    participant FS as flashFs

    Client->>httpd: GET /files?path=/&action=delete&filename=old.gcode
    httpd->>HS: files_handler(req)
    HS->>HS: httpd_resp_set_http_hdr(req)
    HS->>AUTH: getAuthenticationLevel(req)
    AUTH-->>HS: admin
    HS->>HS: 解析查询字符串（path、action、filename）
    HS->>FS: accessFS()
    FS-->>HS: true
    HS->>FS: remove("/old.gcode")
    FS-->>HS: true
    HS->>FS: getSpaceInfo() → total、used
    HS->>FS: opendir("/")
    loop 每个目录项
        HS->>FS: stat(entry)
        HS->>httpd: sendStringChunk(JSON 片段)
    end
    HS->>FS: releaseFS()
    HS->>httpd: sendStringChunk(JSON 尾部)
    httpd->>httpd: send_chunk(NULL, 0) - 结束分块传输
    httpd-->>Client: 200 OK + JSON 正文
```

## 构建配置

### 功能开关

| CMake 选项 | 开启时 |
|--------------|---------|
| `ESP3D_WEBUI_SERVER_FEATURE` | 注册 `/ws`；启动 `esp3dWsWebUiService` |
| `ESP3D_WS_SERVER_SERVICE_FEATURE` | 注册 `/wsdata`；启动 `esp3dWsServerDataService` |
| `ESP3D_WEBDAV_SERVICES_FEATURE` | 注册 12 个 WebDAV 处理器；启用通配符 URI 匹配 |
| `ESP3D_SD_CARD_FEATURE` | 注册 `/sdfiles`（GET + POST） |
| `ESP3D_UPDATE_FEATURE` | 注册 POST `/updatefw`；暴露 `setUpdateTargetPartition()` |
| `ESP3D_HTTPS_FEATURE` | 使用 `esp_https_server`；启用证书加载 + 安全头 |
| `ESP3D_SSDP_FEATURE` | 注册 GET `/description.xml` |
| `ESP3D_CAMERA_FEATURE` | 注册 GET `/snap` |
| `ESP3D_PSRAM_FEATURE` | 启用 SPIRAM `_chunk` 缓冲区和 `webUiPsramCache` |
| `ESP3D_AUTHENTICATION_FEATURE` | 启用会话管理、Basic Auth、cookie 处理 |
| `ESP3D_TIMESTAMP_FEATURE` | 为文件列表 JSON 响应添加 `"time"` 字段 |

### sdkconfig 要求

| 配置项 | 最低要求 | 原因 |
|------------|---------|--------|
| `CONFIG_HTTPD_WS_SUPPORT` | 启用 WebUI 或 WS 数据时必须为 `y` | `httpd` 中的 WebSocket 升级支持 |
| `CONFIG_HTTPD_MAX_REQ_HDR_LEN` | 启用 `WEBUI_SERVER_FEATURE` 时 ≥ 1024 | WS 升级头（Origin、Sec-WebSocket-Key 等） |

这两项约束都在编译期通过 `#error` 指令强制执行。

### 在 `begin()` 中读取的 NVS 设置

| 设置索引 | 类型 | 用途 |
|---------------|------|---------|
| `esp3d_http_on` | byte (`ESP3DState`) | 启用 / 禁用 HTTP 服务 |
| `esp3d_http_port` | uint32 | HTTP 监听端口（默认 80） |
| `esp3d_https_port` | uint32 | HTTPS 监听端口（默认 443） |
| `esp3d_webdav_on` | byte (`ESP3DState`) | 启用 / 禁用 WebDAV（可在运行时通过 `webdavActive(true)` 读取） |
| `esp3d_ws_on` | byte (`ESP3DState`) | 启用 / 禁用数据 WebSocket 服务器 |

---

## 内存考量

> 完整的内存碎片化处理方案见 [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)。

| 资源 | 大小 / 分配策略 |
|----------|---------------------------|
| `_chunk` | `STREAM_CHUNK_SIZE` 字节 —— 静态 `.bss`（非 PSRAM）或 SPIRAM（PSRAM）。单个缓冲区在所有文件流传输中复用。运行期间永不重新分配。 |
| `PostUploadContext::args` | `std::list<std::pair<std::string,std::string>>` —— 每个请求填充，各次上传之间清空。仅包含小的文本字段。 |
| TLS 证书 + 密钥缓冲区 | 按文件内容大小 `+1` 字节分配的 SPIRAM。在 `_loadCerts()` 中分配，在 `_freeCerts()` 中释放（由 `end()` 以及任何启动失败时调用）。 |
| PSRAM 缓存条目 | 每个 `CacheEntry::data` 都是一次独立的 SPIRAM 分配。单个文件的分配失败会被记录并跳过；缓存会优雅降级而不是中止。 |
| WebDAV `response_body` | 为每个 PROPFIND 条目构建为 `std::string`，并立即作为一个块刷新输出。峰值分配量与单个目录条目成正比，而非整个列表。 |

---

## 依赖

| 模块 | 关系 |
|--------|-------------|
| [network.md](network.md) | `ESP3DNetworkServices` 在 WiFi 上线/下线时启动和停止 HTTP 服务 |
| [wifi.md](wifi.md) | `esp3dWifiClient.getLocalIpString()` 用于填充 `Host` 响应头 |
| [websocket_server.md](websocket_server.md) | `esp3dWsWebUiService` 和 `esp3dWsServerDataService` 共用本模块持有的 `httpd` 服务器句柄 |
| [authentication.md](authentication.md) | `esp3dAuthenthicationService` 为所有需要认证的端点管理会话记录和凭据校验 |
| [filesystem.md](filesystem.md) | `globalFs`、`flashFs` 和 `sd` 为处理器和 PSRAM 缓存提供全部文件 I/O |
| [gcode_host.md](gcode_host.md) | `gcodeHostService.getState()` 提供流传输活动守卫，保护 flash/SD 写入 |
| [ssdp.md](ssdp.md) | `description_xml_handler` 生成 SSDP 设备描述 XML |
| [mdns.md](mdns.md) | 在网络层独立注册；HTTP 服务不直接与 mDNS 交互 |
| [settings.md](settings.md) | 由 NVS 支撑的端口号、启用标志和运行时开关（WebDAV、WS） |


## 设计文档（仓库）

- [webdav](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/webdav.md)
- [compression-support](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/compression-support.md)
