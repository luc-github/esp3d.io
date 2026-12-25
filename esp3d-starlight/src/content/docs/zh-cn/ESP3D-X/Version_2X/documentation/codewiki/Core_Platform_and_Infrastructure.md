---
title: "核心平台与基础设施"
---

# 核心平台与基础设施

## 用途

`Core_Platform_&_Infrastructure` 是 ESP3D-X CNC 手持控制器固件的基础层。它负责完整的固件生命周期，从 ESP-IDF 的 `app_main` 入口点一直到所有子系统的初始化，并提供其他每个模块都依赖的共享服务：持久化设置、模块间消息总线、`[ESPxxx]` 命令分发器、可观察的运行时状态系统、带可插拔后端的结构化日志子系统、多语言翻译服务，以及集中式的用户活动跟踪系统。其他所有模块（UI、CNC 集成、网络、传输层）都构建在此处定义的服务之上。

---

## 架构

### 模块组成

```mermaid
graph TB
    subgraph CPI["核心平台与基础设施"]
        direction TB
        EP["entry_point\nmain/main.cpp\napp_main()"]
        CORE["esp3d_core\nmain/core/\nESP3DX · 设置 · 消息\n命令 · HAL · LVGL 工具"]
        CMD["esp3d_commands\nmain/core/commands/\nESP0…ESP950 处理程序"]
        LOG["esp3d_log\ncomponents/esp3d_log/\n宏 · 后端 · 钩子"]
        VAL["values\nmain/modules/values/\nESP3DValues 可观察总线"]
        ACT["esp3d_activity_manager\ncomponents/esp3d_activity_manager/\n输入检测 · 不活动超时"]
        TRANS["translations\nmain/modules/translations/\nESP3DTranslationService\nLNG1 blob 格式"]
    end

    EP --> CORE
    CORE --> CMD
    CORE --> LOG
    CORE --> VAL
    CORE --> TRANS
    ACT --> VAL
    CMD --> VAL
    CMD --> CORE
```

### 初始化流程

```mermaid
sequenceDiagram
    participant IDF as ESP-IDF 运行时
    participant EP  as app_main()
    participant X   as ESP3DX::begin()
    participant NVS as nvs_flash
    participant BSP as board_init()
    participant SET as ESP3DSettings
    participant LOG as esp3d_log_init()
    participant VAL as ESP3DValues
    participant TR  as ESP3DTranslationService
    participant UI  as ESP3DXUi（LVGL 任务 核心 1）
    participant STR as ESP3DXStream
    participant NET as ESP3DXNetwork

    IDF->>EP: app_main() [核心 0]
    EP->>X: ESP3DX::begin()
    X->>LOG: esp3d_log_init()
    X->>NVS: nvs_flash_init()
    X->>BSP: board_init() - 显示屏、触摸、LVGL tick
    X->>SET: 验证 NVS 架构 / 必要时 reset()
    X->>VAL: initialize() - 分配缓冲区池
    X->>TR: begin() - 从分区锁定 LNG1 blob
    X->>UI: begin() - 在核心 1 上生成 tft_ui_task
    X->>STR: begin() - GCode 流水线
    X->>NET: begin() - WiFi 或 BT networkTask
```

### 启动后的 FreeRTOS 任务布局

```mermaid
graph LR
    subgraph "核心 0"
        NET["networkTask\nESP3DXNetwork"]
        STR["streamTask\nESP3DXStream"]
        SER["esp3d_serial_rx_task"]
    end
    subgraph "核心 1"
        UI["tft_ui_task\nLVGL 处理程序"]
    end
    subgraph "共享服务"
        VAL2["ESP3DValues\n（可观察，互斥锁保护）"]
        SET2["ESP3DSettings\n（NVS）"]
        LOG2["esp3d_log\n（互斥锁保护）"]
    end
    NET <--> VAL2
    STR <--> VAL2
    UI  <--> VAL2
    NET <--> SET2
    UI  <--> SET2
```

### 消息总线数据流

```mermaid
flowchart TD
    SERIAL["串口接收任务"] -->|ESP3DMessage| CMD2["ESP3DCommands\nprocess()"]
    BT["蓝牙接收任务"]         -->|ESP3DMessage| CMD2
    HTTP["HTTP 处理程序"]      -->|ESP3DMessage| CMD2
    CMD2 -->|"[ESPxxx] → 执行"| HANDLER["ESPxxx 处理程序"]
    CMD2 -->|"GCode → 转发"| GCODE["GCode 主机"]
    HANDLER -->|"dispatch() 正常"| TXQ["目标 TX 队列（后）"]
    HANDLER -->|"dispatch() 高优先级"| TXF["目标 TX 队列（前）"]
    TXQ --> TX["传输 TX"]
    TXF --> TX
```

### 可观察值更新流程

```mermaid
sequenceDiagram
    participant T as 传输任务（核心 0）
    participant V as ESP3DValues
    participant Q as 更新队列（30 个槽位）
    participant L as LVGL 任务（核心 1）
    participant CB as 屏幕回调

    T->>V: set_value(index, "1.234", Update)
    V->>Q: 入队（或替换重复项）
    loop 每个 LVGL 滴答
        L->>V: handle()
        V->>Q: 出队 → 写入缓冲区池
        V->>V: 快照订阅者列表
        V->>CB: 调用回调（在互斥锁之外）
        CB->>CB: 更新 LVGL 控件（在核心 1 上安全）
    end
```

---

## 子模块参考

| 子模块 | 路径 | 角色 |
|---|---|---|
| `entry_point` | `main/main.cpp` | 轻量 `app_main` 桥接 → `ESP3DX::begin()` |
| `esp3d_core` | `main/core/` | `ESP3DX`、`ESP3DSettings`、`ESP3DJsonSettings`、`ESP3DClient`/`ESP3DMessage`、`ESP3DCommands`、`esp3d_hal`、LVGL 快照工具、系统消息历史、字符串辅助函数 |
| `esp3d_commands` | `main/core/commands/` | `[ESP0]`–`[ESP950]` 处理程序实现 |
| `esp3d_log` | `components/esp3d_log/` | 按严重级别过滤的宏（`esp3d_log`、`_d`、`_w`、`_e`）、互斥量串行化输出、5 种可插拔后端、运行时钩子 API |
| `values` | `main/modules/values/` | `ESP3DValues` 发布/订阅总线——单块池、循环更新队列、订阅者链表、所有回调都在 Core 1 上 |
| `esp3d_activity_manager` | `components/esp3d_activity_manager/` | BSP 输入聚合 → 空闲超时 → 背光淡出/唤醒、首次触摸抑制 |
| `translations` | `main/modules/translations/` | `ESP3DTranslationService`——在内存映射的 flash 中对 LNG1 blob 进行二分查找、英文 `.rodata` 回退、SD 卡语言包更新 |

---

## 关键约束

| 约束 | 详情 |
|---|---|
| LVGL 仅在 **Core 1** 上运行 | 切勿从 Core 0 的任务或 ISR 调用 LVGL API |
| `ESP3DValues::handle()` 由 LVGL 任务调用 | 因此所有订阅者回调都是 UI 安全的 |
| 日志宏在 `ESP3D_LOG=0` 时编译为零 | 始终用 `{}` 包裹，以防止日志被剥离时出现悬空 `if` |
| NVS 写入由互斥量串行化 | 非递归；切勿在读回调中调用 `write` |
| 缓冲区池单块分配 | 在约 10 KB 可用堆（BT 模式）下最小化堆碎片 |
| 禁止在热路径中使用 `std::string` | 使用 `snprintf` 写入固定缓冲区；任何 `std::string` 都要用 `try/catch(std::bad_alloc)` 保护 |

---

## 文档参考

| 文档 | 内容 |
|---|---|
| `docs/guides/esp32_memory_constraints.md` | 堆碎片处理手册；各配置下最坏情况的 RAM 预算 |
| `docs/guides/esp3d_log_guide.md` | 日志宏级别、后端选择、运行时钩子注册 |
| `docs/architecture/connection_management.md` | 传输层如何设置 `connection_status` 和 `server_status` 可观察值 |
| `docs/architecture/gcode_host_architecture.md` | GCode 处理程序如何将 CNC 值写入 `ESP3DValues` |
| `docs/architecture/screens_architecture.md` | UI 屏幕如何订阅值并通过回调响应 |
| `docs/ui_resources/development.md` | `ui_resources` 分区格式；字体/图片/语言 blob 流水线 |
| `docs/features/feature_resource_matrix.md` | 功能开关兼容性矩阵；互斥规则 |
| `cmake/sanity_check.cmake` | 构建时对功能开关约束的强制检查 |

## 设计文档（仓库）

- [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)
- [esp3d_log_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md)
