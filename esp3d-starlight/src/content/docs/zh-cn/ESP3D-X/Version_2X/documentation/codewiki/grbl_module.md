---
title: "GRBL 模块"
---

# GRBL 模块

## 概述

`grbl_module` 是 Pibot CNC 手持控制器的 **GRBL 固件专用 UI 层**。它提供了一整套 LVGL 屏幕、一个连接状态浮层组件，以及一个集中式屏幕路由器——全部针对经典 GRBL CNC 控制器协议（而非 FluidNC 或 grblHAL）进行了适配调优。

它的职责是：

- 通过 `ESP3DValues` 订阅解析并响应 GRBL 状态报告（`<Idle|MPos:…>`、`[PRB:…]`、`error:…` 等）
- 显示实时机器状态（位置、固件状态、引脚状态）
- 让操作者与机器交互：换刀、探测、文件流式传输、设置
- 通过单一的 `createScreen()` 分发器，将每个屏幕创建请求路由到正确的 `create()` 函数

该模块位于 `main/display/cnc/grbl/`，仅在构建系统中选择了 GRBL CNC 目标时才会被编译。

---

## 架构概述

```mermaid
graph TD
    subgraph grbl_module["GRBL 模块 - main/display/cnc/grbl/"]
        router["Screen Router\nesp3d_screen_type.cpp\ncreateScreen()"]

        subgraph screens["屏幕"]
            change_tool["changeTool\nScreen"]
            files["files\nScreen"]
            probe["probe\nScreen"]
            shared_screens["Shared Screens\n(main, jog, status,\nsettings, macros, …)"]
        end

        subgraph components_grbl["GRBL 组件"]
            conn_status["Connection Status\nComponent"]
        end
    end

    subgraph shared_cnc["Shared CNC Screens\nmain/display/cnc/screens/"]
        jog_s["点动"]
        status_s["状态"]
        main_s["主界面"]
        settings_s["设置"]
        macros_s["宏"]
    end

    subgraph infra["核心基础设施"]
        values["ESP3DValues\n(observables)"]
        gcode_host["GCode Host\ngcodeHostService"]
        gcode_handler["GRBL GCode\nHandler"]
        globalfs["GlobalFS\n(pendant SD)"]
        ui_mgr["UIManager"]
    end

    router --> change_tool
    router --> files
    router --> probe
    router --> shared_screens
    shared_screens --> shared_cnc

    change_tool --> conn_status
    probe --> conn_status

    change_tool --> values
    files --> values
    probe --> values

    change_tool --> gcode_handler
    files --> gcode_host
    probe --> gcode_handler

    files --> globalfs

    router --> ui_mgr
```

### 关键架构约束

| 约束 | 详情 |
|---|---|
| **LVGL 单线程** | 所有 UI 操作都在 Core 1 上运行。不允许从 FreeRTOS 扫描任务中调用 LVGL。 |
| **通过定时器切换屏幕** | 销毁与创建都使用 `lv_timer_create`，以避免在事件回调中销毁对象（`ESP3D_TRANSITION_TIMER_BODY` 宏）。 |
| **通过订阅更新数值** | 屏幕订阅 `ESP3DValues` 可观察对象；回调由 GRBL GCode 处理器在 LVGL 线程上分发。 |
| **内存安全** | 所有堆分配都使用 `std::nothrow` 并显式检查 `nullptr`。探针参数存储在 `std::map` 中，并为每个屏幕提供静态守卫。 |
| **协作式取消** | 异步 SD 扫描任务在其 `readdir` 循环中检查 `scan_cancel_requested` 标志——从不强制终止。 |

---

## 模块组件

### 1. 屏幕路由器

**文件：** `main/display/cnc/grbl/screens/esp3d_screen_type.cpp`

单一的 `createScreen(ESP3DScreenType)` 分发器，把每个 `ESP3DScreenType` 枚举值映射到对应的 `create()` 函数。它是 GRBL 模块内进行屏幕导航的**唯一入口**，并应用编译期功能守卫（`ESP3D_WIFI_FEATURE`、`ESP3D_BT_SERIAL_FEATURE` 等），使未使用的屏幕类型不会进入二进制文件。

→ 参见 [grbl_module_screen_router.md](grbl_module_screen_router.md)

---

### 2. 连接状态组件

**文件：** `main/display/cnc/grbl/components/connection_status.h`

一个轻量级的 LVGL 覆盖层控件，放置在需要连接状态反馈的任何屏幕的右上角。它订阅 `server_status` 和 `transport_status` 可观察对象，根据两字符状态码推导出可视化图标，并在点击时打开 `connection_status_screen`。

| 字符 | 含义 |
|---|---|
| `?` | 已断开 / 未连接 |
| `A` | 认证失败 |
| `T` | 正在连接（传输层或服务器握手） |
| `C` | 已连接——完整 CNC 控制已激活 |
| `.` | 无线电关闭 |

→ 参见 [grbl_module_connection_status.md](grbl_module_connection_status.md)

---

### 3. 换刀屏幕

**文件：** `main/display/cnc/grbl/screens/change_tool_screen.cpp`

用于 CNC 换刀的操作员界面。支持两种模式：

- **SET 模式（M61Q）**——立即在固件中设置当前刀具号，不产生运动。
- **CHANGE 模式（M6T）**——通过 FluidNC `atc_manual` 宏执行完整的自动换刀（移动到换刀位置 → 暂停等待操作员安装刀具 → 慢速进给探针探测）。

在执行 M61Q 之后，会向操作员提供一个可选的探针步骤，通过集成的 **Probe** 按钮交给探针屏幕处理并返回结果。

状态机：`IDLE → MOVING_TO_CHANGE → WAITING_USER → PROBING → SUCCESS / FAILED / CANCELLED`

→ 参见 [grbl_module_change_tool.md](grbl_module_change_tool.md)

---

### 4. 文件屏幕

**文件：** `main/display/cnc/grbl/screens/files_screen.cpp`

用于**本地手持控制器 SD 卡**的文件浏览器（GRBL 在固件侧没有 SD 支持）。主要特性：

- **异步目录扫描**（FreeRTOS 任务）在读取 SD 卡期间保持 LVGL 加载动画持续运行——任务中零 LVGL 调用，LVGL 线程中零文件系统调用。
- **四种文件操作模式**（处理/宏/重命名/删除），通过硬件开关或点击底栏触摸区域循环切换。
- 通过 `gcodeHostService.addStream()` 进行**作业流式传输**——GCode 主机使用 `ok` 流量控制把各行发送到已连接的 GRBL 控制器。
- 支持按文件扩展名过滤、通过 `MacroManager` 进行宏标记、重命名和删除。
- 重定向机制：启动作业后，屏幕通过一个延迟定时器切换到状态屏幕。

→ 参见 [grbl_module_files.md](grbl_module_files.md)

---

### 5. 探针屏幕

**文件：** `main/display/cnc/grbl/screens/probe_screen.cpp`

CNC 探针接口，带有**四步状态机**：

`PRE_CHECK → SEEK → RETRACT → FEED → APPLY_OFFSET`

可按轴配置的操作员参数（偏移、最大行程、回退距离、进给速度）存储在静态 `std::map` 中，在屏幕重新创建之间保持有效，并通过共享的 `inputScreen` 进行编辑。最多支持 6 个轴（X Y Z A B C）、grblHAL `|Pn:O` 探针断开检测、实时引脚指示以及动态超时计算。

→ 参见 [grbl_module_probe.md](grbl_module_probe.md)

---

## 数据流：屏幕生命周期

```mermaid
sequenceDiagram
    participant Op as 操作员
    participant Router as createScreen()
    participant Screen as GrblScreen::create()
    participant Values as ESP3DValues
    participant Handler as GRBL G 代码处理器

    Op->>Router: 导航（按钮 / 返回 / 菜单）
    Router->>Screen: create()
    Screen->>Screen: 分配 LVGL 对象
    Screen->>Values: subscribe(firmware_status, positions, …)

    loop 实时更新
        Handler-->>Values: update(value, idx)
        Values-->>Screen: callback(idx, value, action)
        Screen->>Screen: 更新标签 / 驱动状态机
    end

    Op->>Screen: 按钮 / 编码器
    Screen->>Handler: sendGcode(cmd)

    Op->>Screen: 返回
    Screen->>Screen: prepareForDestruction()
    Screen->>Values: unsubscribe(all)
    Screen-->>Router: createScreen(RETURN_SCREEN) [通过 lv_timer]
```

---

## 数据流：位置显示节流

所有显示 MPos/WPos 的 GRBL 屏幕都采用共享的节流模式（最小间隔 250 ms），以避免来自 GRBL 控制器的 10 Hz 位置更新淹没 LVGL 线程：

```mermaid
flowchart TD
    A["on_positions_update 回调\n（ESP3DValues 订阅）"] --> B{已过去时间 < 250 毫秒？}
    B -- 是 --> C["设置待处理标志\n（wpos_pending / mpos_pending）\n存储最新值"]
    B -- 否 --> D["立即更新标签\n重置待处理标志\n记录时间戳"]
    C --> E["position_flush_timer_cb\n每 300 毫秒触发一次"]
    E --> F{是否有任一待处理标志被设置？}
    F -- 是 --> G["从 ESP3DValues 存储中\n读取所有轴\n更新所有位置标签\n重置标志"]
    F -- 否 --> H["空操作"]
```

---

## 异步 SD 扫描模式（文件屏幕）

文件屏幕采用严格的两层所有权模型，以在 FreeRTOS 扫描任务与 LVGL UI 线程之间维护线程安全：

```mermaid
sequenceDiagram
    participant LVGL as LVGL 任务（核心 1）
    participant Task as 扫描任务（FreeRTOS）
    participant SD as GlobalFS / SD

    LVGL->>Task: xTaskCreate(file_scan_task)
    LVGL->>LVGL: 显示加载动画，启动 scan_check_timer

    loop 目录扫描
        Task->>SD: readdir()
        Task->>Task: 追加到 staging_entries_
        Task->>Task: 检查 scan_cancel_requested 标志
    end

    Task->>Task: 设置 scan_completed = true
    Task->>Task: vTaskDelete(self)

    LVGL->>LVGL: scan_check_timer_cb 轮询 scan_completed
    LVGL->>LVGL: 将 staging_entries_ 复制到 entries_
    LVGL->>LVGL: 重建文件列表界面
    LVGL->>LVGL: 删除 scan_check_timer
```

**规则**：扫描任务**绝不**调用任何 `lv_*` 函数。LVGL 定时器**绝不**调用任何文件系统函数。

---

## 与其他模块的关系

| 模块 | 关系 |
|---|---|
| **fluidnc_module** | FluidNC 固件的同级模块；屏幕结构相同，GCode 处理器不同 |
| **grblhal_module** | grblHAL 固件的同级模块；增加 UVW 轴、`$376` 命名、`|Pn:O` 探针检测 |
| **UI 框架与屏幕** | 父模块；提供 `GenericScreen`、`ListMenuScreen`、`UIManager`、共享的 CNC 屏幕（主界面、点动、状态、设置、宏） |
| **CNC 固件集成** | `ESP3DGCodeHandlerService`（GRBL 目标）解析控制器响应并将数值推送给 `ESP3DValues`；`gcodeHostService` 流式传输 GCode 文件 |
| **核心平台与基础设施** | `ESP3DValues` 可观察系统、`ESP3DSettings`（NVS）、日志宏 |
| **存储与配置** | `GlobalFileSystem` 供文件屏幕用于 SD 列表、重命名、删除 |

---

## 子模块文档索引

| 子模块 | 描述 | 文件 |
|---|---|---|
| 屏幕路由器 | 所有 GRBL 屏幕的集中式 `createScreen()` 分发器 | [grbl_module_screen_router.md](grbl_module_screen_router.md) |
| 连接状态组件 | 跟踪连接状态的覆盖控件，支持点击打开 | [grbl_module_connection_status.md](grbl_module_connection_status.md) |
| 换刀屏幕 | 带状态机和可选探针的 M6T / M61Q 换刀 | [grbl_module_change_tool.md](grbl_module_change_tool.md) |
| 文件屏幕 | 手持控制器 SD 文件浏览器，支持异步扫描和 GCode 作业流式传输 | [grbl_module_files.md](grbl_module_files.md) |
| 探针屏幕 | 4 步 CNC 探测序列，带各轴参数和引脚指示 | [grbl_module_probe.md](grbl_module_probe.md) |


## 设计文档（仓库）

- [fluidnc](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/)
