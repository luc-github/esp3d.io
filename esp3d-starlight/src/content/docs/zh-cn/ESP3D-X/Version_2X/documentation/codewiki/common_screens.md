---
title: "`common_screens` 模块概述"
---

# `common_screens` 模块概述

**路径：** `main/display/screens`

## 用途

`common_screens` 模块为 Pibot CNC 手持控制器提供了完整的、与固件无关的可复用 LVGL 屏幕库。它被划分为六个子模块，共同覆盖应用程序在 CNC 固件专用流程（FluidNC、grbl、grblHAL）之外所需的全部屏幕。每个子模块都构建在同一模块中定义的基础设施之上，遵循由宏（`ESP3D_TRANSITION_START`、`ESP3D_CLEANUP_TIMER_BODY`、`ESP3D_PREPARE_DESTRUCTION_GUARD`）强制执行的统一生命周期模式。

所有屏幕都仅在 **核心 1**（LVGL 任务）上运行，并采用基于定时器的两阶段销毁方式，以避免在事件回调中删除 LVGL 对象。

---

## 子模块概览

| 子模块 | 路径 | 主要屏幕 |
|---|---|---|
| `screen_base_infrastructure` | `generic_screen.h`、`circular_menu_screen.h`、`list_menu_screen.h` | 所有屏幕的基类 |
| `modal_dialog_screens` | `input_screen.h/cpp`、`message_box_screen.h/cpp` | 键盘输入、确认/信息对话框 |
| `network_scan_screens` | `wifi_scan_screen.cpp`、`scan_bt_screen.cpp`、`server_scan_screen.cpp` | WiFi 接入点、BT 设备、mDNS 服务器的异步扫描与选择 |
| `settings_selection_screens` | `baudrate_screen.cpp`、`polling_screen.cpp`、`screen_timeout_screen.cpp`、`output_selection_screen.cpp`、`languages_screen.cpp` | 预定义列表选择器，并持久化保存到 NVS |
| `connection_status_screen` | `connection_status_screen.h/cpp` | 交互式传输/CNC 连接诊断中心 |
| `system_lifecycle_screens` | `splash_screen.cpp`、`update_screen.cpp` | 启动画面与 SD 卡固件/资源更新 |

---

## 架构

### 在 UI 框架中的位置

```mermaid
graph TD
    LVGL[LVGL - 核心 1]
    UC[ui_core\nUIManager · ThemeStyles · esp3d_resources]
    COMP[ui_components\nVirtualButtonsComponent\nCircularMenuComponent · ListMenuComponent]
    CS[common_screens ← 本模块]
    CNC[cnc_shared\nfluidnc · grbl · grblhal]

    LVGL --> UC
    LVGL --> COMP
    UC --> CS
    COMP --> CS
    CS --> CNC

    style CS fill:#d4edda,stroke:#155724
```

### 内部子模块依赖图

```mermaid
graph TD
    SBI[屏幕基础架构\nGenericScreen · CircularMenuScreen · ListMenuScreen]
    MDS[模态对话框屏幕\ninputScreen · messageBoxScreen]
    NSS[网络扫描屏幕\nWiFi · 蓝牙 · 服务器]
    SSS[设置选择屏幕\n波特率 · 轮询 · 超时 · 输出 · 语言]
    CSS[连接状态屏幕]
    SLS[系统生命周期屏幕\n启动画面 · 更新]

    SBI --> MDS
    SBI --> NSS
    SBI --> SSS
    SBI --> CSS
    SBI --> SLS
    MDS -.->|被使用于| NSS
    MDS -.->|被使用于| SSS
    MDS -.->|被使用于| CSS
```

### 类层次结构

```mermaid
classDiagram
    class GenericScreen {
        +lv_obj_t* screen_
        +lv_obj_t* container_
        +VirtualButtonsComponent* virtual_buttons_
        +bool is_prepared_for_destruction_
        +static bool transition_in_progress_
        +prepareForDestruction()
        +rotateContainer(angle)
        +isValid() bool
    }

    class CircularMenuScreen {
        +CircularMenuComponent* circular_menu_
        +showMenu()
        +prepareForDestruction()
    }

    class ListMenuScreen {
        +ListMenuComponent* list_menu_
        +prepareForDestruction()
    }

    GenericScreen <|-- CircularMenuScreen
    GenericScreen <|-- ListMenuScreen

    GenericScreen <.. inputScreen : 实例化
    GenericScreen <.. messageBoxScreen : 实例化
    GenericScreen <.. connectionStatusScreen : 实例化
    GenericScreen <.. splashScreen : 原始 lv_obj（无 GenericScreen）
    GenericScreen <.. updateScreen : 实例化
    ListMenuScreen <.. baudrateScreen : 实例化
    ListMenuScreen <.. wifiScanScreen : 实例化
    ListMenuScreen <.. scanBTScreen : 实例化
    ListMenuScreen <.. serverScanScreen : 实例化
    ListMenuScreen <.. languagesScreen : 实例化
    CircularMenuScreen <.. mainScreen : 实例化（cnc_shared）
```

---

## 共享生命周期模式

本模块中的每个屏幕都遵循相同的两阶段、基于定时器的销毁模式，以满足 LVGL 的单线程约束。

```mermaid
sequenceDiagram
    participant CB as 事件回调（核心 1）
    participant Screen as AnyScreen
    participant T1 as cleanup_timer_cb
    participant T2 as transition_timer_cb
    participant LVGL

    CB->>T1: lv_timer_create(0 ms)
    T1->>Screen: prepareForDestruction()
    Note over Screen: 已设置防护 - 事件被阻止
    T1->>T2: lv_timer_create(50 ms)
    T2->>LVGL: createScreen(next) → 新的 GenericScreen
    Note over LVGL: lv_screen_load(next)（无动画），<br/>然后同步执行 lv_obj_del(old)
    LVGL->>Screen: LV_EVENT_DELETE → onScreenDestroy()
```

没有加载动画（已移除），也没有延迟删除：详见
`docs/architecture/screen_transitions_flow.md` § *旧屏幕删除*。

所有屏幕共享的关键守卫变量：

| 变量 | 作用 |
|---|---|
| `is_prepared_for_destruction_` | 在拆除开始后阻止重入 |
| `cleanup_executed_` | 使 `prepareForDestruction()` 具备幂等性 |
| `transition_in_progress_`（静态） | 防止屏幕切换重入 |

---

## 子模块详情

### `screen_base_infrastructure`

基础层。为项目中所有其他屏幕提供三个基类：

- **`GenericScreen`**（`generic_screen.h`）—— 持有 LVGL 屏幕对象、一个可旋转的内容容器以及一条 `VirtualButtonsComponent` 按钮条。向 `UIManager` 注册。
- **`CircularMenuScreen`**（`circular_menu_screen.h`）—— 在 `GenericScreen` 基础上增加一个环形分区选择器（`CircularMenuComponent`）。由 `main_screen` 和 `settings_screen` 使用。
- **`ListMenuScreen`**（`list_menu_screen.h`）—— 在 `GenericScreen` 基础上增加一个虚拟滚动列表（`ListMenuComponent`）。由所有基于列表的屏幕使用。

### `modal_dialog_screens`

两个全屏覆盖式对话框，可在应用程序中的任意屏幕调用：

- **`inputScreen`** —— 可配置的键盘输入（数字、字母数字、PIN、分号分隔的列表）。校验取值范围、小数位数、长度以及可选的前导零。
- **`messageBoxScreen`** —— 分类型对话框（`Information`、`Confirmation`、`Error`、`InformationWithAction`），最多可含三个操作按钮。

两者都使用**创建定时器链**（以便在对话框出现前完成调用方的拆除）和**关闭定时器链**（以安全地销毁并导航离开）。

### `network_scan_screens`

三个异步扫描并选择的屏幕，采用完全相同的模式：以 `ListMenuScreen` 为基类、一个 FreeRTOS 扫描任务（不在 LVGL 线程上）、一个 250 ms 轮询定时器，以及一个加载指示器。

- **`wifiScanScreen`** —— 扫描 802.11 AP，处理三种 WiFi 驱动状态，通过 `inputScreen` 提示输入密码，并导航到 `connectionStatusScreen`。
- **`scanBTScreen`** —— 扫描 BT Classic / BLE 设备，支持 PIN 输入，并用倒计时定时器显示剩余扫描时长。
- **`serverScanScreen`** —— 通过 mDNS（`_telnet._tcp` 或 `_ws._tcp`）发现 CNC 服务器，并防范重连时已知的 TLSF/lwIP 竞态问题。

### `settings_selection_screens`

五个单一用途的列表选择器，立即写入 NVS 并实时生效：

| 屏幕 | 写入的 NVS 键 | 实时效果 |
|---|---|---|
| `baudrateScreen` | `esp3d_baud_rate` | `serialClient.change_baud_rate()` |
| `pollingScreen` | `esp3d_polling_interval` | `gcodeHandler.updateReportingInterval()` |
| `screenTimeoutScreen` | `esp3d_screen_timeout` | `ActivitySubscriber::setTimeout()` |
| `outputSelectionScreen` | `esp3d_output_client`、`esp3d_radio_mode` | 实时切换或重启 |
| `languagesScreen` | 当前活动语言代码 | `ui_manager.setLanguage()` —— 无需重启 |

### `connection_status_screen`

全屏诊断中心，并排显示传输层与 CNC 服务器状态，其操作按钮会根据当前连接状态字符（`C`、`T`、`A`、`?`、`.`）自适应变化。订阅来自 `ESP3DValues` 的 `connection_status` 和 `server_status` 值。为认证失败提供 PIN/密码重新输入流程。

### `system_lifecycle_screens`

两个贯穿设备运行生命周期的屏幕：

- **`splashScreen`** —— 在启动时显示；加载宏、显示 logo，并在 1 500 ms 后自动切换。直接使用原生 LVGL（不使用 `GenericScreen`），以尽量减小启动时的堆内存压力。
- **`updateScreen`** —— 当 SD 卡更新服务检测到待处理的固件、资源或配置文件时显示。使用固件内置字体（而非 XIP），因为该屏幕显示期间 `ui_resources` 分区可能被擦除。进度通过 `ESP3DValues` 传递以保持线程安全（更新运行在 Core 0，LVGL 运行在 Core 1）。

---

## 关键依赖

```mermaid
graph LR
    CS[common_screens]

    subgraph ui_components
        VBC[VirtualButtonsComponent]
        CMC[CircularMenuComponent]
        LMC[ListMenuComponent]
        RBC[RotaryBaseComponent]
    end

    subgraph ui_core
        UIM[UIManager\nThemeStyles · ThemeColors]
        RES[esp3d_resources]
    end

    subgraph core_platform
        VAL[ESP3DValues]
        SET[ESP3DSettings]
        TR[ESP3DTranslationService]
    end

    LVGL[LVGL]
    LOG[esp3d_log]

    CS --> VBC
    CS --> CMC
    CS --> LMC
    CS --> UIM
    CS --> RES
    CS --> VAL
    CS --> SET
    CS --> TR
    CS --> LVGL
    CS --> LOG
    CMC --> RBC
    LMC --> RBC
```

---

## 核心组件文档

| 文档 | 内容 |
|---|---|
| `docs/architecture/screens_architecture.md` | 完整的屏幕系统：`UIManager`、`ESP3DScreenType`、注册、方向、完整生命周期 |
| `docs/architecture/screen_transitions_flow.md` | 基于定时器的安全过渡模式；`ESP3D_TRANSITION_START` / `ESP3D_CLEANUP_TIMER_BODY` 宏 |
| `docs/architecture/Input_system.md` | 物理编码器、按钮、开关、电位器到虚拟按钮的映射 |
| `docs/ui_resources/ui_style_guide.md` | `ThemeStyles` 架构、`apply*` 函数、各屏幕样式清单 |
| `docs/ui_resources/theme_palette.md` | 26 个语义颜色标记（`ESP3D_*` 常量）、RGBA 格式、各主题取值 |
| `docs/guides/esp32_memory_constraints.md` | 堆碎片处理指南；受限构建的内存分配规则 |
| `docs/features/feature_resource_matrix.md` | WiFi/BT/socket-client 互斥；RAM 预算 |
| `docs/features/mdns.md` | mDNS 注册的服务（与 `serverScanScreen` 相关） |
| `docs/ui_resources/development.md` | `ui_resources` 分区的二进制格式；SD 卡更新机制（与 `updateScreen` 和 `languagesScreen` 相关） |
| `docs/architecture/connection_management.md` | 传输层生命周期与连接状态字符协议 |

## 相关模块

- [network_scan_screens](network_scan_screens.md)


## 设计文档（仓库）

- [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)
- [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md)
