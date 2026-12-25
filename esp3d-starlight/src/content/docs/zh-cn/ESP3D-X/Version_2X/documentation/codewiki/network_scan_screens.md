---
title: "网络扫描屏幕"
---

# 网络扫描屏幕

## 简介

**网络扫描屏幕**模块提供三个异步的扫描与选择屏幕，让用户可以直接从手持控制器的触摸屏上发现并配置网络端点。每个屏幕扫描不同类型的网络目标，以可滚动的列表呈现结果，并在发起连接之前将用户的选择持久化保存到 NVS。

| 屏幕 | 文件 | 编译条件 | 目标 |
|---|---|---|---|
| `wifiScanScreen` | `wifi_scan_screen.cpp` | `ESP3D_WIFI_FEATURE` | WiFi 接入点（802.11） |
| `scanBTScreen` | `scan_bt_screen.cpp` | `ESP3D_BT_SERIAL_FEATURE \|\| ESP3D_BT_BLE_FEATURE` | 蓝牙经典 / BLE 设备 |
| `serverScanScreen` | `server_scan_screen.cpp` | `ESP3D_IP_CNC_CLIENT_FEATURE` | 通过 mDNS 发现的 CNC 服务器 |

这三个屏幕共用相同的结构模式：以 `ListMenuScreen` 为基础、在 LVGL 线程之外运行的 FreeRTOS 扫描任务、一个轮询式完成定时器、一个加载指示器，以及三个虚拟按钮（**选择 / 刷新 / 返回**）。下面的章节先介绍共用架构，然后分别说明每个屏幕的特殊之处。

---

## 架构概述

```mermaid
graph TB
    subgraph UI_Framework["UI 框架（LVGL - Core 1）"]
        UM["UIManager"]
        GS["GenericScreen"]
        LMS["ListMenuScreen"]
        LMC["ListMenuComponent"]
        VBC["VirtualButtonsComponent"]
    end

    subgraph network_scan_screens["network_scan_screens（当前模块）"]
        WSS["wifiScanScreen\nwifi_scan_screen.cpp"]
        BTS["scanBTScreen\nscan_bt_screen.cpp"]
        SSS["serverScanScreen\nserver_scan_screen.cpp"]
    end

    subgraph Dependencies["外部依赖"]
        WIFI["ESP3DWifiClient\nesp3d_wifi_client.h"]
        BT_S["ESP3DBTSerialClient\nesp3d_bt_serial_client.h"]
        BT_B["ESP3DBTBleClient\nesp3d_bt_ble_client.h"]
        NET["ESP3DNetwork\nesp3d_network.h"]
        mDNS["ESP3DmDNS\nesp3d_mdns.h"]
        SOCK["ESP3DSocketClient\nesp3d_socket_client.h"]
        WS["ESP3DWebsocketClient\nesp3d_websocket_client.h"]
        SETT["ESP3DSettings\nesp3d_settings.h"]
        TRANS["ESP3DTranslationService"]
        INP["inputScreen"]
        MSG["messageBoxScreen"]
        CONN["connectionStatusScreen"]
    end

    LMS -->|继承| GS
    LMS -->|拥有| LMC
    GS -->|拥有| VBC
    GS -->|注册到| UM

    WSS -->|实例化| LMS
    BTS -->|实例化| LMS
    SSS -->|实例化| LMS

    WSS -->|通过扫描| WIFI
    WSS -->|检查模式| NET
    WSS -->|通过密码| INP
    WSS -->|通过连接| SOCK
    WSS -->|通过连接| WS
    WSS -->|导航到| CONN

    BTS -->|通过扫描| BT_S
    BTS -->|通过扫描| BT_B
    BTS -->|检查模式| NET
    BTS -->|通过 PIN| INP

    SSS -->|通过发现| mDNS
    SSS -->|检查模式| NET
    SSS -->|通过连接| SOCK
    SSS -->|通过连接| WS

    WSS -->|读/写| SETT
    BTS -->|读/写| SETT
    SSS -->|读/写| SETT

    WSS -->|通过报错| MSG
    BTS -->|错误通过| MSG
    SSS -->|错误通过| MSG

    WSS -->|i18n| TRANS
    BTS -->|i18n| TRANS
    SSS -->|i18n| TRANS
```

---

## 常见生命周期模式

三个屏幕都遵循由 LVGL 定时器和 FreeRTOS 任务管理的同一套生命周期。

```mermaid
sequenceDiagram
    participant Caller as 调用方（例如 settings_list_screen）
    participant create_X as create()
    participant LVGL as LVGL / UIManager
    participant Task as FreeRTOS 扫描任务
    participant Timer as scan_check_timer（250 毫秒）
    participant User as 用户

    Caller->>create_X: create()
    create_X->>create_X: 校验无线电模式
    create_X->>LVGL: new ListMenuScreen（初始 "loading" 项）
    create_X->>LVGL: registerScreen(type, screen, prepareForDestruction) + onScreenDestroy 回调
    create_X->>create_X: onScreenCreated()
    create_X->>LVGL: lv_timer 500 毫秒 → start_xxx_scan()

    note over LVGL: 屏幕可见，显示加载动画，按钮隐藏

    LVGL->>Task: esp3d_task_create_unpinned(scan_task)
    LVGL->>Timer: lv_timer_create(scan_check_timer_cb, 250ms)

    Task-->>Task: 阻塞式扫描（WiFi / BT / mDNS）
    Task-->>LVGL: scan_completed = true, vTaskDelete()

    Timer->>LVGL: scan_check_timer_cb 触发
    LVGL->>LVGL: destroy_loading_spinner()，重新启用按钮
    LVGL->>LVGL: updateItemList(results)，move_to_index(current)

    User->>LVGL: 触摸/编码器 → 选择项目 或 按下按钮

    alt 项目已确认（Select / 触摸）
        LVGL->>LVGL: 保存到 NVS
        LVGL->>LVGL: 发起连接
        LVGL->>LVGL: ESP3D_TRANSITION_START → cleanup_timer_cb
    else 刷新
        LVGL->>LVGL: start_xxx_scan()（先清除缓存）
    else 返回
        LVGL->>LVGL: 清除缓存，ESP3D_TRANSITION_START → settings
    end

    LVGL->>LVGL: prepareForDestruction()
    LVGL->>LVGL: UIManager::unregisterScreen()
    LVGL->>LVGL: 删除 ListMenuScreen 实例
```

---

## 屏幕切换与销毁保护

三个屏幕都使用一组一致的宏，以避免 LVGL 回调与导航切换之间的重复释放和竞态条件。

```mermaid
stateDiagram-v2
    [*] --> Created : "create()"
    Created --> Scanning : "onScreenCreated() + start_xxx_scan()"
    Scanning --> Displaying : "scan_check_timer_cb (scan_completed)"
    Displaying --> Confirming : 用户选择条目
    Confirming --> Destroying : "cleanup_timer_cb 触发 - prepareForDestruction()"
    Displaying --> Destroying : "返回按钮 - prepareForDestruction()"
    Scanning --> Error : "scan_result_valid=false - messageBoxScreen.show_error()"
    Error --> Destroying : 用户确认

    Destroying --> [*] : "onScreenDestroy (LV_EVENT_DELETE) - 删除 ListMenuScreen"
```

关键的生命周期保护：

| 变量 | 用途 |
|---|---|
| `is_prepared_for_destruction_` | 由 `prepareForDestruction()` 设置；防止通过 `ESP3D_PREPARE_DESTRUCTION_GUARD` 重入 |
| `cleanup_executed_` | 防止清理主体被执行多次 |
| `transition_timer` | 延迟的屏幕切换；在下一个屏幕创建之前由 `cleanup_timer_cb` 销毁 |
| `cleanup_timer` | 弥合按钮释放与销毁之间的间隔；由 `ESP3D_TRANSITION_START` 创建 |

---

## 组件依赖关系

```mermaid
graph LR
    subgraph network_scan_screens
        WSS["WiFi 扫描界面"]
        BTS["蓝牙扫描界面"]
        SSS["服务器扫描界面"]
    end

    subgraph screen_base_infrastructure
        LMS["列表菜单界面"]
        GS["通用界面"]
        LMC["列表菜单组件"]
        VBC["虚拟按钮组件"]
    end

    subgraph modal_dialog_screens
        INP["输入界面"]
        MSG["消息框界面"]
    end

    subgraph connection_status_screen
        CONN["连接状态界面"]
    end

    WSS --> LMS
    BTS --> LMS
    SSS --> LMS
    LMS --> GS
    LMS --> LMC
    GS --> VBC

    WSS --> INP
    BTS --> INP
    WSS --> MSG
    BTS --> MSG
    SSS --> MSG
    WSS --> CONN
```

> 有关 `ListMenuScreen`、`GenericScreen`、`ListMenuComponent` 和 `VirtualButtonsComponent`，请参阅 [screen_base_infrastructure](screen_base_infrastructure.md)。
>
> 有关 `inputScreen` 和 `messageBoxScreen`，请参阅 [modal_dialog_screens](modal_dialog_screens.md)。
>
> 有关在确认 WiFi 凭据后使用的连接后状态屏幕，请参阅 [connection_status_screen](connection_status_screen.md)。

---

## 数据结构

每个屏幕都定义了一个私有 `struct`，用于保存每个条目的数据。该结构体通过 `ListMenuComponent` 基于 `void*` 的条目 API 以通用方式传递；显示回调再将其转换回具体类型。

```mermaid
classDiagram
    class WifiApInfo {
        +string ssid
        +string signal_str
        +int32_t signal
        +bool is_protected
    }

    class BTDeviceInfo {
        +string address
        +string display
        +string signal_strength
    }

    class ServerInfo {
        +string hostname
        +string ip_addr
        +string port_str
        +uint32_t port_num
        +bool found
    }
```

`ServerInfo::found`（a14）对于添加到列表中的已保存服务器为 `false`，尽管它并未响应 mDNS 扫描。

---

## 共享的异步扫描基础设施

以下数据流在三个屏幕中完全相同。只有阻塞式 API 调用和结果类型有所不同。

```mermaid
flowchart TD
    subgraph LVGL_Thread["LVGL 线程（核心 1）"]
        A["start_xxx_scan()"] --> B["清空列表\n将标题更新为正在扫描"]
        B --> C["create_loading_spinner\n隐藏全部 3 个按钮"]
        C --> D["esp3d_task_create_unpinned\n（xxx_scan_task，4096 B 栈）"]
        D --> E["lv_timer_create\n（scan_check_timer_cb，250 ms）"]
        E --> F{扫描完成？}
        F -->|否 - 下一个 tick| F
        F -->|是| G["stop_xxx_scan\ndestroy_loading_spinner\n显示全部 3 个按钮"]
        G --> H["updateItemList(results)\nmove_to_index(current_config)"]
    end

    subgraph FreeRTOS_Task["FreeRTOS 任务（不绑定核心）"]
        T["阻塞式扫描 API\nesp_wifi_scan_start\nbtClient.scan\nesp3dmDNS.servicesScan"] --> R["构建本地结果向量\n移至静态存储区"]
        R --> S["scan_completed = true\nvTaskDelete(nullptr)"]
    end

    D -.->|创建| T
    S -.->|被……轮询的标志| F
```

### 内存安全

所有扫描任务都对结果向量的增长做了 `std::bad_alloc` 防护。分配失败时循环会跳出，并显示到目前为止已收集到的条目。`ListMenuScreen` 使用 `new (std::nothrow)` 构造，并在向 `UIManager` 注册前进行校验；结果为空时会保持上一个屏幕不变。

```cpp
// Pattern used in all three scan tasks:
try {
    local_xxx.emplace_back(...);
} catch (const std::exception &e) {
    esp3d_log_e("OOM: %s — keeping %d entries", e.what(), local_xxx.size());
    break;
}
```

---

## 按钮布局

三个屏幕都使用相同的三按钮配置。

```
┌──────────┬──────────┬──────────┐
│  Select  │ Refresh  │   Back   │
│ (ok_b)   │(refresh_b│ (back_b) │
│ Button 0 │ Button 1 │ Button 2 │
└──────────┴──────────┴──────────┘
```

| 按钮 | 按下提示音 | 松开动作 |
|---|---|---|
| 0 – 选择 | `ESP3D_SELECTION_BEEP` | 为当前聚焦的项调用 `onXxxItemClick` |
| 1 – 刷新 | `ESP3D_SELECTION_BEEP` | 清除缓存，重新执行扫描 |
| 2 – 返回 | `ESP3D_BACK_BEEP` | 清除缓存，切换到 `settings` |

在扫描进行期间，三个按钮都会通过 `show_button(N, false)` 隐藏，并在 `destroy_loading_spinner()` 中恢复。

---

## WiFi 扫描屏幕（`wifiScanScreen`）

### 用途

扫描可见的 802.11 接入点，按信号强度降序显示，并允许用户通过选择 AP 进行连接。受保护的网络会通过 `inputScreen` 触发密码输入提示。

### 无线模式支持

该屏幕在创建时会进行无线模式检查。它在扫描时处理三种不同的 WiFi 驱动状态：

| 无线模式 | 扫描时的驱动状态 | 行为 |
|---|---|---|
| `wifi_sta` | STA 正在运行 | 直接运行 `esp_wifi_scan_start()` |
| `wifi_ap_config` | 仅 AP（`WIFI_MODE_AP`） | 临时切换到 `WIFI_MODE_APSTA`；扫描后恢复为 `WIFI_MODE_AP` |
| 任意（SSID 为空 / 未初始化） | 已停止或未初始化 | 完整执行 `esp_wifi_init()` + `set_mode(STA)` + `start()`；扫描后释放资源 |

### 列表项布局

```
┌─────────────────────────────────────────────────────────┐
│ [✓]  MyNetwork                          75%  [lock]     │
│      OpenNetwork                        60%             │
│      AnotherAP                          30%  [lock]     │
└─────────────────────────────────────────────────────────┘
  ↑                                        ↑    ↑
  LV_SYMBOL_OK (active SSID)          signal  lock icon
```

- **当前 SSID**（与 `esp3d_sta_ssid` NVS 值匹配）：以 `ESP3D_INDICATOR_SUCCESS_COLOR` 显示 `LV_SYMBOL_OK`
- **锁图标**（`ESP3D_SYMBOL_LOCK`）：当 `authmode != WIFI_AUTH_OPEN` 时显示
- 过长的 SSID 会用 `LV_LABEL_LONG_DOT` 截断；当存在信号百分比和/或锁图标时，标签宽度会动态缩小

### 选择与凭据流程

```mermaid
flowchart TD
    A[用户选择 AP] --> B{是否加密？}
    B -->|否| C[将 SSID 写入 NVS\n清除 NVS 中的密码]
    B -->|是| D[保存列表选择索引\n从 NVS 读取当前密码]
    D --> E["inputScreen::show_text_input\n（取消则返回 wifi_scan）"]
    E -->|onPasswordOK| F[将 SSID 和密码写入 NVS]
    C --> G["写入 esp3d_radio_mode = wifi_sta\nsetModeAsync(wifi_sta)"]
    F --> G
    G --> H["跳转到 connectionStatusScreen\n（return_screen = settings，\nopen_server_scan_when_connected = true）"]
```

`open_server_scan_when_connected`（a14）：WiFi 连接成功后，如果输出为 WiFi IP CNC 客户端且尚未保存服务器地址，连接状态屏幕会跳转到服务器扫描屏幕，从而让 WiFi 设置继续进行服务器选择。

**手动输入（a14）。** 列表的第一行始终是一个“手动输入”条目（`APInfo::is_manual`），用于隐藏 SSID 或扫描未发现的接入点。OK 会打开一个文本输入框，并预填已保存的 SSID；`onManualSsidOK()` 像列表选择那样保存 SSID，然后 `scheduleManualPasswordInput()` 在屏幕恢复后通过一个短定时器打开密码输入框（接受空密码：手动输入的 SSID 其安全性未知）。流程的结尾与列表中的 AP 相同。在任何步骤取消都会返回扫描结果而不保存。

> 这里使用 `setModeAsync()` 而不是同步的 `setMode()`，以避免在 WiFi 重连期间（`xEventGroupWaitBits(portMAX_DELAY)`，最多重试 10 次）阻塞 LVGL 任务。

### 扫描结果缓存

`scanned_aps_` 在过渡到 `inputScreen` 时会被**保留**，因此在取消时可以立即恢复列表。`saved_selection_` 索引会将高亮恢复到之前聚焦的条目。缓存只会在**刷新**或**返回**时清除。

### 写入的 NVS 键

| 设置索引 | 写入的值 |
|---|---|
| `esp3d_sta_ssid` | 所选 AP 的 SSID |
| `esp3d_sta_password` | 密码（开放网络为空） |
| `esp3d_radio_mode` | `wifi_sta`（确保 `begin()` 在下次启动时自动连接） |

### 扫描任务

```mermaid
flowchart LR
    T["wifi_scan_task\n(FreeRTOS，未绑定核心)"] --> S["esp_wifi_scan_start\n(阻塞，最多 15 个 AP)"]
    S --> G["esp_wifi_scan_get_ap_records\nesp_wifi_clear_ap_list"]
    G --> F["筛选：getSignal > 0\n排序：按数值 RSSI 降序"]
    F --> C["scanned_aps_ = std::move(local_aps)"]
    C --> R["若 scan_was_ap_config 则恢复 WIFI_MODE_AP\n若 scan_started_driver 则停止/反初始化驱动"]
    R --> D["scan_completed = true\nvTaskDelete"]
```

---

## 蓝牙扫描屏幕（`scanBTScreen`）

### 用途

扫描附近的蓝牙经典（SPP）或 BLE（GATT）设备，并允许用户选择其中一个作为 CNC 主机。蓝牙经典需要 PIN 码确认（留空 = `SEC_NONE`）；BLE 则使用协议栈自身的配对机制直接连接。

从蓝牙扫描返回设置屏幕的过程包裹在 `try` / `catch` 中（a14）：`createScreen()` 中的异常会被记录日志，而不是导致程序终止。每个条目都会记录其 `signal_strength`。

### 倒计时计时器

由于蓝牙扫描有一个已知的最长持续时间（由 `getScanMaxDuration()` 返回），加载指示器的标签会显示实时倒计时。每次 `scan_check_timer_cb` 触发时，都会根据 `(scan_max_duration - elapsed_ms) / 1000` 重新计算剩余秒数并更新标签。

### 列表项布局

```
┌─────────────────────────────────────────────────────────┐
│ [✓]  None                                               │
│ [✓]  FluidNC CNC  (currently connected, inserted)       │
│      Printer001                                  88%    │
│      OtherDevice                                 45%    │
└─────────────────────────────────────────────────────────┘
```

- **None**（MAC `00:00:00:00:00:00`）：始终排在最前；不选择任何主机
- **当前连接的设备**：如果未出现在扫描结果中，则插入到位置 1，且不显示信号百分比
- 名称经 `str_trim` 处理后为空的设备会从结果集中丢弃

### BT Classic PIN 流程

```mermaid
flowchart TD
    A[用户选择 BT Classic 设备] --> B[保存 selected_index_\n存储 pending_address_ 和 pending_name_]
    B --> C["从 NVS 读取当前 PIN\ninputScreen::show_pin_input\n(allow_empty=true 表示 SEC_NONE)"]
    C -->|onBtPinOK| D[将 PIN 写入 NVS\n将 MAC 地址写入 NVS]
    D --> E["btSerialClient.clearBondedDevices\nbtSerialClient.connect"]
    E --> F["跳转到设置页面\n通过 lv_timer 100 ms"]
    C -->|取消| G[恢复 saved_selection_\n返回 scan_bt 列表]
```

### BLE 流程

BLE 选择会立即保存地址并调用 `btBleClient.connect()`。不会显示子屏幕。`refresh_visible_items()` 会在现有列表上就地更新活动设备标记。

### 手动输入（a14）

紧随 “None” 之后，列表中有一个“手动输入”条目（地址哨兵值 `MANUAL_ENTRY_ADDRESS = "manual"`，它永远不会是有效的 BT 地址），用于扫描未找到的主机。`openManualAddressInput()` 会打开一个文本输入框，并预填已保存的主机地址；`validateBTAddress` 接受 `AA:BB:CC:DD:EE:FF`、`AA-BB-CC-DD-EE-FF` 或 `AABBCCDDEEFF`（大小写均可），并拒绝其他任何输入（发出错误提示音）。当地址与已保存的地址相同时，`onManualAddressOK()` 会保留已保存的名称（`manualHostName()`），然后：**BLE** 保存地址并连接，与列表中的设备一样；**BT Serial** 设置 `manual_pin_pending_` 并打开 PIN 输入框，随后保存地址 + PIN 并连接。在任何步骤取消都会返回扫描界面且不保存。已保存的主机地址也可以在设置列表中编辑（“BT Host Address”）。

### 写入的 NVS 键

| 模式 | 设置索引 | 值 |
|---|---|---|
| BT Serial | `esp3d_btserial_address` | MAC 地址字符串 |
| BT Serial | `esp3d_btserial_pin` | PIN 字符串（空 = `SEC_NONE`） |
| BT BLE | `esp3d_btble_address` | MAC 地址字符串 |

### 扫描任务

```mermaid
flowchart LR
    T["bt_scan_task\n（FreeRTOS，未绑定核心）"] --> S["btSerialClient.scan\n或 btBleClient.scan\n（阻塞）"]
    S --> F["筛选：名称去除首尾空格后非空\n排序：RSSI 降序"]
    F --> A["前置 None\n若结果中不存在，则将已连接设备插入位置 1"]
    A --> C["scanned_devices_ = std::move(local_devices)"]
    C --> D["scan_completed = true\nvTaskDelete"]
```

---

## 服务器扫描屏幕（`serverScanScreen`）

### 用途

使用 mDNS 服务发现在局域网上发现 CNC 服务器。mDNS 服务类型在构建时选择：

- `ESP3D_SOCKET_CLIENT_FEATURE` → 查询 `_telnet._tcp`
- `ESP3D_WS_CLIENT_SERVICE_FEATURE` → 查询 `_ws._tcp`

用户选择发现的服务器；其解析出的 IPv4 地址和端口会保存到 NVS，并发起连接。

### 列表项布局

```
┌─────────────────────────────────────────────────────────┐
│ [✓]  fluidnc.local                                23    │
│      grblhal-machine.local                        80    │
└─────────────────────────────────────────────────────────┘
  ↑                                                  ↑
  hostname (mDNS service name)                    port
```

- **活动服务器**：当 IP 和端口都与 `esp3d_socket_client_address` / `esp3d_socket_client_port` 匹配时显示 `LV_SYMBOL_OK`
- **已保存但无响应的服务器（a14）**：当某个服务器已保存但不在扫描结果中时，它仍会首先添加到列表中，并以其 IP 作为名称，以便用户看到当前配置的内容并进行确认或替换。该行显示 `LV_SYMBOL_WARNING`（警告颜色）而不是对勾，其标签使用 `LV_OPA_50` 变暗（使用不透明度而非颜色，因为列表选中样式会覆盖子文本的颜色，而不是不透明度）
- 端口右对齐；主机名在需要时使用 `LV_LABEL_LONG_DOT` 截断

### 选择流程

```mermaid
flowchart TD
    A[用户选择服务器] --> B["将 ip_addr 写入\nesp3d_socket_client_address"]
    B --> C["将 port_num 写入\nesp3d_socket_client_port"]
    C --> D{已连接到\n相同的 IP:端口？}
    D -->|是| E["跳过 connect()\n以避免 TLSF/lwIP 竞态条件"]
    D -->|否| F["esp3dSocketClient.connect()\n或 esp3dWebsocketClient.connect()"]
    E --> G["ESP3D_TRANSITION_START\n导航到设置"]
    F --> G
```

**手动输入（a14）。** 第一行始终是"手动输入"条目（`is_manual`），用于没有 mDNS 的服务器（例如普通的 Telnet 服务器）。它会打开地址输入框（预填已保存的地址），然后 —— `manual_port_pending_`，地址保存在 `manual_address_` 中 —— 打开端口输入框（1–65535，预填已保存的端口）。两者保存后，手持控制器按与已列出服务器相同的方式连接，随后屏幕返回设置。在任何一步取消都会返回扫描结果且不保存。

> 已连接保护可防止一个已知的崩溃：在处于活动状态的套接字上调用 `connect()` 会触发 `closeSocket()`，而此时 lwIP 可能正在投递数据包。这会破坏 TLSF 空闲块指针，并在几秒后导致 `StoreProhibited` 异常。

### 写入的 NVS 键

| 设置索引 | 值 |
|---|---|
| `esp3d_socket_client_address` | 解析后的 IPv4 字符串 |
| `esp3d_socket_client_port` | 端口号（uint32） |

### 扫描任务

```mermaid
flowchart LR
    T["server_scan_task\n(FreeRTOS,未绑定核心)"] --> M["esp3dmDNS.servicesScan\n(_telnet 或 _ws,_tcp)\n阻塞约 3 秒"]
    M --> I["遍历记录\n从 mdns_ip_addr_t 中提取第一个 IPv4\n调用 ip4addr_ntoa 后立即复制"]
    I --> C["scanned_servers_ = std::move(local_servers)"]
    C --> D["scan_completed = true\nvTaskDelete"]
```

> `ip4addr_ntoa` 返回指向静态缓冲区的指针。必须立即把该字符串复制到 `std::string` 中，以避免过期指针错误。

---

## 完整连接设置数据流

```mermaid
flowchart TD
    Start([设置界面\n用户点击网络条目]) --> Open["打开扫描界面\ncreate()"]
    Open --> Scan["异步扫描任务启动\n(500 毫秒延迟)"]
    Scan --> List["结果显示\n在可滚动列表中"]
    List --> Select[用户选择条目]
    Select --> Sub{需要凭据吗？}
    Sub -->|WiFi 受保护| PW["inputScreen: WiFi 密码\n(文本输入)"]
    Sub -->|BT Classic| PIN["inputScreen: PIN\n(数字, allow_empty)"]
    Sub -->|WiFi 开放 / BLE / 服务器| NVS[直接写入 NVS]
    PW -->|onPasswordOK| NVS
    PIN -->|onBtPinOK| NVS
    NVS --> Connect["发起连接\nsetModeAsync / btClient.connect\n或 socketClient.connect"]
    Connect --> Nav{转到}
    Nav -->|WiFi| ConnStatus["connectionStatusScreen\nreturn_screen = settings"]
    Nav -->|BT 串口| SettingsScreen[设置界面]
    Nav -->|BT BLE| ScanRefresh["就地刷新列表\n停留在 scan_bt"]
    Nav -->|服务器| SettingsScreen
```

---

## 集成到屏幕系统

```mermaid
graph TB
    subgraph common_screens
        SBI["屏幕基础架构\nListMenuScreen, GenericScreen"]
        MDS["模态对话框屏幕\ninputScreen, messageBoxScreen"]
        CSS["连接状态屏幕"]
        SLS["设置选择屏幕"]
        NSS["网络扫描屏幕\n当前模块"]
        SYS["系统生命周期屏幕"]
    end

    CNC["CNC 共享\n设置列表屏幕"] -->|打开| NSS
    NSS -->|返回到| CNC
    NSS -->|使用| SBI
    NSS -->|使用| MDS
    NSS -->|使用| CSS
```

**入口点**来自 `settings_list_screen.cpp`：

| 处理程序 | 打开的屏幕 |
|---|---|
| `onWifiSSIDClick` / `onForgetWifiClick` | `wifiScanScreen::create()` |
| BT 主机选择 / `onForgetBTHostClick` | `scanBTScreen::create()` |
| `onServerAddressClick` | `serverScanScreen::create()` |

---

## ESP32 限制

| 关注点 | 缓解措施 |
|---|---|
| **LVGL 单线程规则** | 所有阻塞式扫描调用都在专用的 FreeRTOS 任务中运行；LVGL 对象仅从运行在 Core 1 上的 250 ms 检查定时器回调中访问 |
| **RAM 碎片化** | 结果向量使用带 `try/catch` 的 `emplace_back`；清空后调用 `shrink_to_fit()`；`ListMenuScreen` 使用 `new (std::nothrow)` |
| **堆诊断** | 每个 `create()`、`prepareForDestruction()` 和 `onScreenDestroy()` 都会记录 `esp_get_free_heap_size()` |
| **栈大小** | 三个扫描任务都通过 `esp3d_task_create_unpinned` 使用 4096 字节栈空间 |
| **WiFi 驱动状态** | `wifiScanScreen` 处理三种驱动状态：STA 运行中、仅 AP（扫描期间采用 APSTA 变通方案）以及未初始化（完整初始化 + 启动，扫描后拆除） |
| **重复连接崩溃** | `serverScanScreen` 在调用 `connect()` 之前检查 `isConnected() && same IP:port`，以避免 TLSF/lwIP 分配器中一个已知的竞态问题 |
| **WiFi / BT 互斥** | 在该开发板上两者不能同时活动；`create()` 处的无线模式保护可防止打开错误的扫描屏幕 |

## 相关文档

- [screen_base_infrastructure](screen_base_infrastructure.md) — `ListMenuScreen`、`GenericScreen`、`ListMenuComponent`、`VirtualButtonsComponent`
- [modal_dialog_screens](modal_dialog_screens.md) — `inputScreen`（密码 / PIN 输入）与 `messageBoxScreen`（错误对话框）
- [connection_status_screen](connection_status_screen.md) — WiFi 连接后的状态屏幕，带连接中旋转指示器和认证失败重试
- [screens_architecture](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) — 整体屏幕系统设计以及 `UIManager`
- [screen_transitions_flow](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) — 基于定时器的安全过渡模式（`ESP3D_TRANSITION_START`、`ESP3D_CLEANUP_TIMER_BODY`）
- [connection_management](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) — 传输层生命周期、无线模式与连接状态
- [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) — WiFi 与 BT 的构建排除项及 RAM 预算
- [`docs/features/mdns.md`](mdns.md) — mDNS 注册的服务（与 `serverScanScreen` 相关）
- [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) — 堆内存碎片、WiFi 与 BT 的 RAM 分配
