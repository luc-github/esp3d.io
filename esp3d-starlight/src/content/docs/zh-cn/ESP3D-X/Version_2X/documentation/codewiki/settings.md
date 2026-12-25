---
title: "设置模块"
---

# 设置模块

## 简介

设置模块为 Pibot CNC 手持控制器提供完整的用户配置界面。它由两个互补的屏幕组成——环形布局的**设置屏幕**和可滚动的**设置列表屏幕**——二者共同呈现所有可配置参数，从界面外观到 CNC 传输控制细节以及点动运动调优。

两个屏幕都仅运行在 LVGL Core 1 上，并遵循手持控制器的标准屏幕生命周期：`create()` → 活跃使用 → `prepareForDestruction()` → LVGL `LV_EVENT_DELETE` 自动清理。所有更改都会通过 `ESP3DSettings`（`esp3dXsettings`）持久化保存到 NVS，并立即生效或在下次重启后生效，具体取决于每项设置的说明。

---

## 架构概述

```mermaid
graph TD
    main_screen["主屏幕\n(main_screen.cpp)"]
    settings["设置屏幕\n(settings_screen.cpp)\nCircularMenuScreen"]
    settings_list["设置列表屏幕\n(settings_list_screen.cpp)\nListMenuScreen"]

    %% Sub-screens launched FROM Settings Screen
    languages["语言屏幕"]
    output_selection["输出选择屏幕"]
    baudrate["波特率屏幕"]
    wifi_scan["WiFi 扫描屏幕"]
    scan_bt["蓝牙扫描屏幕"]
    server_scan["服务器扫描屏幕"]
    message_box["消息框屏幕\n(确认对话框)"]

    %% Sub-screens launched FROM Settings List Screen
    polling["轮询屏幕"]
    screen_timeout["屏幕超时屏幕"]
    input_screen["Input Screen\n(text / numeric / PIN)"]

    main_screen -->|"导航至设置"| settings
    settings -->|"导航返回"| main_screen
    settings -->|"设置编辑器部分"| settings_list
    settings -->|"语言部分"| languages
    settings -->|"输出选择部分"| output_selection
    settings -->|"输出配置（serial/uart_ext）"| baudrate
    settings -->|"输出配置（WiFi socket/ws）"| wifi_scan
    settings -->|"输出配置（BT）"| scan_bt
    settings -->|"服务器扫描部分"| server_scan
    settings -->|"重置 / 恢复出厂设置确认"| message_box

    settings_list -->|"导航返回"| settings
    settings_list -->|"轮询"| polling
    settings_list -->|"屏幕超时"| screen_timeout
    settings_list -->|"文件扩展名 / WiFi SSID / 等"| input_screen
    settings_list -->|"忘记 WiFi / 忘记蓝牙确认"| message_box
```

---

## 组件关系

```mermaid
graph LR
    subgraph 设置模块
        SS["SettingsScreen\n(CircularMenuScreen)"]
        SLS["SettingsListScreen\n(ListMenuScreen)"]
    end

    subgraph UI 框架
        CMScreen["CircularMenuScreen\n(基类)"]
        LMScreen["ListMenuScreen\n(基类)"]
        CMComp["CircularMenuComponent"]
        VBComp["VirtualButtonsComponent"]
    end

    subgraph 状态覆盖层
        ConnStatus["ConnectionStatusComponent"]
        FwStatus["FirmwareStatusComponent"]
    end

    subgraph 核心服务
        UIManager["UIManager\n(ui_manager)"]
        Settings["ESP3DSettings\n(esp3dXsettings)"]
        Trans["TranslationService"]
        Buzzer["esp3d_sound"]
    end

    SS --> CMScreen
    SS --> ConnStatus
    SS --> FwStatus
    SLS --> LMScreen
    CMScreen --> CMComp
    CMScreen --> VBComp
    SS --> UIManager
    SS --> Settings
    SS --> Trans
    SS --> Buzzer
    SLS --> UIManager
    SLS --> Settings
    SLS --> Trans
```

---

## 屏幕生命周期

两个屏幕都实现了整个 UI 框架中统一采用的安全三阶段生命周期模式：

```mermaid
sequenceDiagram
    participant Caller
    participant Screen
    participant LVGL

    Caller->>Screen: create()
    Screen->>LVGL: lv_obj_create() + 注册组件
    Screen->>LVGL: lv_obj_add_event_cb(LV_EVENT_DELETE, onScreenDestroy)
    Screen->>UIManager: registerScreen()

    Note over Screen: 活跃使用

    Caller->>Screen: 通过 ESP3D_TRANSITION_START 执行 navigateTo(target)
    Screen->>Screen: cleanup_timer_cb() 触发
    Screen->>Screen: prepareForDestruction()
    Screen->>LVGL: lv_scr_load_anim(next_screen)
    LVGL-->>Screen: LV_EVENT_DELETE 触发
    Screen->>Screen: onScreenDestroy() - 删除 C++ 对象
    Screen->>UIManager: unregisterScreen()
```

---

## 子模块

| 子模块 | 文件 | 基类 | 用途 |
|---|---|---|---|
| [设置屏幕](settings_settings_screen.md) | `settings_screen.cpp` | `CircularMenuScreen` | 径向菜单中心 —— UI 偏好设置、主题、输出路由 |
| [设置列表屏幕](settings_settings_list_screen.md) | `settings_list_screen.cpp` | `ListMenuScreen` | 可滚动的列表编辑器 —— 点动微调、网络凭据、功能开关 |

---

## 设置屏幕 —— 高层概述

**设置屏幕**（`settingsScreen` 命名空间）是从主屏幕进入的主要入口。它呈现一个 `CircularMenuScreen`（径向图标菜单），其各个分区根据构建功能进行条件编译。

### 菜单分区（编译时条件）

| 分区 | 功能保护宏 | 操作 |
|---|---|---|
| 锁定 UI | — | 切换手持控制器锁定按钮的可见性 |
| 声音 | `ESP3D_BUZZER_FEATURE` | 开启/关闭蜂鸣器 |
| 旋转 | `ESP3D_DYNAMIC_ROTATION_FEATURE` | 编码器调整屏幕方向（0°/90°/180°/270°） |
| 背光 | `ESP3D_BRIGHTNESS_CONTROL_FEATURE` | 编码器调整亮度 0–100% |
| 语言 | — | 导航到语言屏幕 |
| 主题 | — | 编码器循环切换可用的 UI 主题（实时预览） |
| 重置设置 | — | 确认 → `esp3dXsettings.reset()` → 重启 |
| 出厂重启 | `ESP3D_FACTORY_FEATURE` | 确认 → 启动出厂分区 → 重启 |
| 设置编辑器 | — | 导航到设置列表屏幕 |
| 输出选择 | BT/WiFi/UART Ext 构建 | 导航到输出选择屏幕 |
| 输出配置 | — | 依上下文而定：波特率 / WiFi 扫描 / 蓝牙扫描 |
| 服务器扫描 | `ESP3D_IP_CNC_CLIENT_FEATURE` | 导航到服务器扫描屏幕 |

### 编码器模式

除常规的分区导航之外，圆形菜单还支持三种特殊的编码器子模式：

- `ESP3D_ENCODER_THEME` —— 循环切换主题；在确认前实时预览颜色
- `ESP3D_ENCODER_ROTATION` —— 以 ±90° 步长旋转 `pending_orientation_`；在返回/确认时确认或取消
- `ESP3D_ENCODER_BACKLIGHT` —— 以 5% 为增量调整亮度；确认时保存到 NVS

完整详情请参见[设置屏幕](settings_settings_screen.md)。

---

## 设置列表屏幕 —— 高层概述

**设置列表屏幕**（`settingsListScreen` 命名空间）是一个可滚动的 `ListMenuScreen`，从设置编辑器分区进入。它提供两类设置：

### 导航类设置（打开子屏幕或对话框）

- 轮询间隔、屏幕超时、文件扩展名
- 网络凭据：WiFi SSID / 密码 / 忘记，蓝牙 PIN / BLE 通行密钥 / 忘记蓝牙主机
- IP/WebSocket 传输：服务器地址、服务器端口、WebSocket 路径
- 各轴的点动步长和点动进给速度（X/Y/Z/A/B/C）

### 开关类设置（就地勾选开/关）

- 启用宏、启用探针、启用换刀
- 绕过安全焦点、MPG 模式（仅 grblHAL）、交换 RX/TX

列表通过 `last_selected_index` 在各次导航之间保持滚动位置。轴名称遵循 grblHAL 的 `$376` UVW 命名可观察项（`axis_names`）。

完整详情请参见[设置列表屏幕](settings_settings_list_screen.md)。

---

## 数据流

```mermaid
flowchart TD
    NVS[("NVS\n(ESP3DSettings)")]
    User["用户输入\n（触摸 / 编码器 / 按键）"]

    subgraph 设置界面
        SS_Read["读取当前值\n（蜂鸣器、主题、背光……）"]
        SS_Write["写入更新后的值\n（切换 / 编码器确认）"]
    end

    subgraph 设置列表界面
        SLS_Read["读取设置值\n（点动步长、WiFi SSID……）"]
        SLS_Write["写入设置值\n（在 OK 回调中）"]
    end

    NVS -->|"load on create"| SS_Read
    NVS -->|"load on create"| SLS_Read
    User --> SS_Read
    User --> SLS_Read
    SS_Write -->|"writeByte / writeString"| NVS
    SLS_Write -->|"writeByte / writeString\n/ writeUint32"| NVS
```

---

## 集成点

| 系统 | 使用方 | 用途 |
|---|---|---|
| `ESP3DSettings`（`esp3dXsettings`） | 两个屏幕 | 读写所有持久化配置值 |
| `UIManager`（`ui_manager`） | 两个屏幕 | 主题、方向、屏幕注册、覆盖层锚定 |
| `ESP3DTranslationService` | 两个屏幕 | 所有标签在渲染时翻译 |
| `esp3d_sound` | 设置屏幕 | 声音开关 + 听觉反馈 |
| `ESP3DCommands` | 设置列表屏幕 | 检测当前传输类型以决定条件项 |
| `ConnectionStatusComponent` | 设置屏幕 | 实时传输状态覆盖层 |
| `FirmwareStatusComponent` | 设置屏幕 | 实时 CNC 固件状态覆盖层 |
| `messageBoxScreen` | 两个屏幕 | 确认对话框（重置、恢复出厂、忘记 WiFi/蓝牙） |
| `inputScreen` | 设置列表屏幕 | 用于凭据和点动值的文本/数字/PIN 编辑器 |
| `macroManager` | 设置列表屏幕 | 宏开关变化时加载/清除宏列表 |

---

## 相关文档

- [UI 框架核心](ui_core.md) — 基础屏幕类（`CircularMenuScreen`、`ListMenuScreen`）
- [UI 组件](ui_components.md) — `CircularMenuComponent`、`VirtualButtonsComponent`、`ListMenuComponent`
- [通用屏幕](common_screens.md) — `inputScreen`、`messageBoxScreen`、`languagesScreen`、`baudrateScreen`
- [CNC 共享屏幕](cnc_shared.md) — 同级屏幕：主界面、点动、状态、宏、固件状态
- [核心平台](esp3d_core.md) — `ESP3DSettings`、`ESP3DValues`、`UIManager`
- [docs/architecture/screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) — 屏幕系统架构
- [docs/architecture/screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) — 转场安全模式
