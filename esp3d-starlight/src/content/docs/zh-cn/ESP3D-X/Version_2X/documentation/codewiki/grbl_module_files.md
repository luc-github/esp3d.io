---
title: "grbl_module_files"
---

# grbl_module_files

## 概述

`grbl_module_files` 模块为 GRBL CNC 固件目标实现了**文件屏幕**。它提供了一个由触摸和编码器驱动的界面，用于浏览**手持控制器本地 SD 卡**、启动 G-code 作业、管理宏、重命名文件以及删除文件。

> **GRBL 的区别**：与 FluidNC（见 [fluidnc_module_files.md](fluidnc_module_files.md)）不同，GRBL 不提供固件端的 SD 卡或文件列表协议。因此，所有文件操作都针对手持控制器自身的 SD 卡，作业由 G-code 主机逐行流式传输，而不是远程触发。

**源文件**：`main/display/cnc/grbl/screens/files_screen.cpp`  
**命名空间**：`filesScreen`  
**父模块**：[grbl_module.md](grbl_module.md) → [UI_Framework_&_Screens](UI_Framework_and_Screens.md)

---

## 目录

1. [用途与范围](#用途与范围)
2. [架构概述](#架构概述)
3. [关键数据结构](#关键数据结构)
4. [组件交互图](#组件交互图)
5. [异步文件扫描子系统](#异步文件扫描子系统)
6. [文件操作模式](#文件操作模式)
7. [屏幕生命周期](#屏幕生命周期)
8. [导航与切换流程](#导航与切换流程)
9. [数据流](#数据流)
10. [状态机](#状态机)
11. [内存安全模式](#内存安全模式)
12. [依赖关系](#依赖项)
13. [相关模块](#相关模块)

---

## 用途与范围

`grbl_module_files` 负责：

| 职责 | 说明 |
|---|---|
| **SD 浏览** | 通过 `globalFs` 列出手持控制器本地 SD 卡上的文件和目录 |
| **作业启动** | 通过 `gcodeHostService.addStream()` 将 G-code 文件逐行流式传输给 GRBL |
| **扩展名过滤** | 仅接受与配置的扩展名列表匹配的文件（`esp3d_files_extensions` NVS 设置） |
| **目录导航** | 进入子目录并返回上级目录，同时实时跟踪路径 |
| **文件操作** | 重命名和删除文件（目录仅用于导航） |
| **宏管理** | 通过 `macroManager` 将文件标记/取消标记为宏；在退出模式或离开屏幕时保存 |
| **操作模式切换** | 通过硬件开关或触摸底部区域在四种操作模式之间切换 |
| **异步扫描** | 在独立的 FreeRTOS 任务中运行 SD `readdir` 循环，使 LVGL 加载动画保持流畅 |

---

## 架构概述

```mermaid
graph TD
    subgraph "LVGL Task (核心 1)"
        CREATE["filesScreen::create()"]
        SCAN_TIMER["scan_check_timer_cb\n（250 毫秒轮询）"]
        DISPLAY["display_file_list()"]
        BUTTONS["按钮 / 开关回调"]
        HANDLERS["文件操作处理程序"]
    end

    subgraph "Scan Task (任意核心)"
        SCAN_TASK["file_scan_task()"]
        GLOBALFS["globalFs\n（opendir / readdir / stat）"]
    end

    subgraph "Shared State (volatile 标志)"
        FLAGS["scan_completed\nscan_result_valid\nscan_cancel_requested\nscan_error\nscan_entries_count"]
        STAGING["staging_entries_\n（由扫描任务写入）"]
        ENTRIES["file_entries_\n（由 LVGL 任务拥有）"]
    end

    subgraph "UI 层"
        LMS["ListMenuScreen"]
        SPINNER["加载动画\n+ 状态标签"]
        FOOTER["页脚\n（动作模式指示器）"]
    end

    subgraph "Services"
        GCODE["gcodeHostService\n.addStream()"]
        MACROS["macroManager"]
        SETTINGS["esp3dXsettings"]
        TRANS["esp3dTranslationService"]
    end

    CREATE --> LMS
    CREATE --> SCAN_TASK
    SCAN_TASK --> GLOBALFS
    GLOBALFS --> STAGING
    SCAN_TASK --> FLAGS
    SCAN_TIMER --> FLAGS
    SCAN_TIMER --> STAGING
    SCAN_TIMER --> ENTRIES
    ENTRIES --> DISPLAY
    DISPLAY --> LMS
    BUTTONS --> HANDLERS
    HANDLERS --> GCODE
    HANDLERS --> MACROS
    HANDLERS --> SETTINGS
    CREATE --> SPINNER
    SCAN_TIMER --> SPINNER
    CREATE --> FOOTER
    HANDLERS --> TRANS
```

该设计强制实行严格的**双线程分离**：

- **扫描任务**只写入 `staging_entries_` 和 volatile 标志变量。
- **LVGL 任务**仅在 `scan_completed` 被置位之后才读取 `staging_entries_`（按序交接），随后原子地将其交换到 `file_entries_` 中。
- **绝不**从扫描任务中调用 LVGL 控件。

---

## 关键数据结构

### `FileEntry`

表示文件列表中的单个条目。

```cpp
struct FileEntry {
    std::string name;   // Display name (filename or "..")
    std::string size;   // File size as decimal string; empty for non-files
    enum class Type : uint8_t {
        File,    // Regular file matching the extension filter
        Dir,     // Subdirectory — navigation only
        Parent,  // ".." entry — go up one level
        Info,    // Non-selectable informational row ("Loading…", "No files")
        Error    // Non-selectable error row ("No SD card", "SD card error")
    } type;
};
```

`Info` 和 `Error` 条目通过 `ui_manager.tagListNodeNonSelectable()` 被标记为不可选择，因此用户不会误对其执行操作。

### `FileListState`

跟踪异步扫描的生命周期，仅对 LVGL 任务可见：

| 状态 | 含义 |
|---|---|
| `Idle` | 没有扫描在运行，或列表已被显式清空 |
| `Done` | 扫描成功完成；`file_entries_` 已填充 |
| `Error` | 扫描失败（无 SD 卡，或打开目录出错） |

### `FileActionMode`

控制选择某个文件条目或按下 OK 按钮时执行的操作：

| 值 | 开关位置 | 符号 | 动作 |
|---|---|---|---|
| `Process_file` | 0 | `LV_SYMBOL_DRIVE` | 通过 gcode host 启动作业 |
| `Set_as_macro` | 1 | `ESP3D_SYMBOL_ROBOT` | 显示文件信息 / 切换宏标志 |
| `Rename_file` | 2 | `LV_SYMBOL_EDIT` | 打开重命名输入屏幕 |
| `Delete_file` | 3 | `LV_SYMBOL_TRASH` | 确认并删除该文件 |

当前激活的模式始终体现在页脚文本中（符号 + 已翻译的标签）。

### 异步扫描状态变量

| 变量 | 写入方 | 读取方 | 作用 |
|---|---|---|---|
| `staging_entries_` | 扫描任务 | LVGL 任务（交接之后） | 中间扫描缓冲区 |
| `file_entries_` | 仅 LVGL 任务 | 仅 LVGL 任务 | 实时显示的列表 |
| `scan_completed` *(volatile)* | 扫描任务 | LVGL 任务 | 完成信号 |
| `scan_result_valid` *(volatile)* | 扫描任务 | LVGL 任务 | 扫描是否成功 |
| `scan_cancel_requested` *(volatile)* | LVGL 任务 | 扫描任务 | 协作式停止信号 |
| `scan_error` *(volatile)* | 扫描任务 | LVGL 任务 | 失败时的错误类型 |
| `scan_entries_count` *(volatile)* | 扫描任务 | LVGL 任务 | 供 spinner 标签使用的实时计数器 |
| `pending_rescan` | LVGL 任务 | LVGL 任务（定时器） | 协作式取消后需要重新扫描 |

---

## 组件交互图

```mermaid
graph LR
    subgraph "grbl_module_files"
        FS["filesScreen"]
    end

    subgraph "基础 UI 层"
        LMS["ListMenuScreen\n(list_menu_screen)"]
        VB["VirtualButtonsComponent"]
        MBS["messageBoxScreen"]
        IS["inputScreen"]
    end

    subgraph "CNC 共享屏幕"
        SS["statusScreen\n(过渡目标)"]
        MS["mainScreen\n(返回目标)"]
        MM["macroManager"]
    end

    subgraph "平台服务"
        GFS["globalFs\n(本地 SD 访问)"]
        GHS["gcodeHostService\n(作业流式传输)"]
        XS["esp3dXsettings\n(扩展、宏标志)"]
        TS["esp3dTranslationService"]
        UM["UIManager"]
    end

    FS -- "拥有" --> LMS
    FS -- "拥有" --> VB
    FS -- "显示模态框" --> MBS
    FS -- "显示模态框" --> IS
    FS -- "切换到" --> SS
    FS -- "切换到" --> MS
    FS -- "加载 / 保存 / 切换" --> MM
    FS -- "opendir / readdir / stat\nrename / remove" --> GFS
    FS -- "addStream()" --> GHS
    FS -- "readByte / readString" --> XS
    FS -- "translate()" --> TS
    FS -- "register / unregister\ngetComponent" --> UM
```

---

## 异步文件扫描子系统

扫描子系统沿用了 `languages_screen` 所建立的模式，但增加了**协作式取消**，以便在快速切换目录时处理这种情况，而不必强制终止可能持有文件系统锁的任务。

```mermaid
sequenceDiagram
    participant LVGL as LVGL 任务
    participant TIMER as scan_check_timer（250 毫秒）
    participant TASK as file_scan_task（FreeRTOS）
    participant FS as globalFs（SD）

    LVGL->>LVGL: start_sd_listing()
    LVGL->>LVGL: 隐藏按钮，显示加载动画
    LVGL->>LVGL: 创建 scan_check_timer
    LVGL->>TASK: launch_scan_task()

    loop readdir 循环
        TASK->>FS: accessFS / opendir / readdir / stat
        TASK->>TASK: 检查 scan_cancel_requested
        TASK->>TASK: 将条目推入 staging_entries_
        TASK->>TASK: 更新 scan_entries_count（volatile）
    end

    TASK->>FS: closedir / releaseFS
    TASK->>TASK: set scan_result_valid\nset scan_completed = true
    TASK->>TASK: vTaskDelete(nullptr)

    loop 每 250 毫秒
        TIMER->>TIMER: 检查 scan_completed 标志
        alt 扫描仍在进行中
            TIMER->>LVGL: 使用 scan_entries_count 更新加载动画标签
        else 扫描完成
            TIMER->>TIMER: lv_timer_delete(scan_check_timer)
            TIMER->>LVGL: destroy_loading_spinner()
            TIMER->>LVGL: 显示按钮
            alt 结果有效
                TIMER->>LVGL: 将 staging_entries_ 替换为 file_entries_
                TIMER->>LVGL: display_file_list()
            else 错误
                TIMER->>LVGL: display_message(error text)
            end
        end
    end
```

### 协作式取消流程

当扫描仍在运行时，用户进入某个子目录：

```mermaid
flowchart TD
    A[用户浏览目录] --> B{scan_task_handle != nullptr?}
    B -- 是 --> C["scan_cancel_requested = true\\npending_rescan = true"]
    C --> D["扫描任务在下次迭代检查时\\n退出 readdir 循环"]
    D --> E["scan_completed = true\\n（任务自行删除）"]
    E --> F["scan_check_timer 触发：scan_completed"]
    F --> G{pending_rescan？}
    G -- 是 --> H["pending_rescan = false\\n为新路径启动 launch_scan_task()"]
    H --> I["恢复 250 ms 轮询"]
    G -- 否 --> J["正常显示路径"]
    B -- 否 --> K["立即启动 launch_scan_task()"]
```

> **为什么采用协作式而非强制式？** 在任务正处于 `accessFS` 过程中时对其调用 `vTaskDelete`，可能使文件系统互斥锁一直被持有，从而导致后续的 SD 访问死锁。任务会自行检查 `scan_cancel_requested`，干净地关闭目录，然后终止。

---

## 文件操作模式

模式选择由硬件开关事件（`LV_EVENT_SWITCH_PRESSED`）驱动；当未定义 `ESP3D_HARDWARE_SWITCH_FEATURE` 时，则由支持触摸的页脚区域驱动，该区域可在四种状态之间循环切换。

```mermaid
stateDiagram-v2
    [*] --> Process_file : 初始（开关位置 0）
    Process_file --> Set_as_macro : 开关 → 1
    Set_as_macro --> Rename_file : 开关 → 2
    Rename_file --> Delete_file : 开关 → 3
    Delete_file --> Process_file : 开关回绕 → 0

    Set_as_macro --> Process_file : 开关 → 0\n（先保存有改动的宏）
    Rename_file --> Process_file : 开关 → 0
    Delete_file --> Process_file : 开关 → 0

    note right of Set_as_macro
        macroManager::saveToFile()
        若 isDirty() 为真，则在任意退出时调用
    end note
```

### 各模式下点击文件的行为

```mermaid
flowchart TD
    CLICK["点击文件条目\n或按下 OK 按钮"] --> TYPE{条目类型？}
    TYPE -- 上级 --> NAV_UP["get_parent_path()\nstart_sd_listing()"]
    TYPE -- 目录 --> NAV_DOWN["append_to_path()\nstart_sd_listing()"]
    TYPE -- 文件 --> MODE{current_file_action_mode?}

    MODE -- Process_file --> CONFIRM_LAUNCH["messageBoxScreen::show_confirmation()\n→ onConfirmJobLaunch()"]
    MODE -- Set_as_macro --> INFO_CHECK{macros_enabled 设置？}
    INFO_CHECK -- 已启用 --> INFO_ACTION["InformationWithAction dialog\n(toggle macro button + OK)"]
    INFO_CHECK -- 已禁用 --> INFO_SIMPLE["Simple information dialog\n(path + size, OK only)"]
    MODE -- Rename_file --> RENAME["inputScreen::show_text_input()\n→ onFileRenamed()"]
    MODE -- Delete_file --> CONFIRM_DEL["messageBoxScreen::show_confirmation()\n→ onConfirmFileDelete()"]

    CONFIRM_LAUNCH -- 成功 --> STATUS_SCREEN["statusScreen::setInitialState(JobStatus, Control)\n→ transition to status_screen"]
    CONFIRM_LAUNCH -- 失败 --> ERR_BOX["messageBoxScreen::show_error()"]
    CONFIRM_DEL -- 成功 --> UPDATE_LIST["Remove from file_entries_\nRebuild display in-place\nRestore focus index"]
    CONFIRM_DEL -- 失败 --> ERR_BOX2["messageBoxScreen::show_error()"]
    RENAME -- 成功 --> RESORT["Update entry name\nRe-sort file_entries_\nFind new position\nRestore focus"]
```

### 目录与文件操作对照矩阵

| 操作 | 文件 | 目录 | 上级目录（`..`） |
|---|---|---|---|
| 处理（运行作业） | ✅ 确认 → 流式传输 | ❌ 错误提示音 | ❌ |
| 设为宏 | ✅ 信息对话框 + 开关 | ❌ 错误提示音 | ❌ |
| 重命名 | ✅ 文本输入屏幕 | ❌ 错误提示音 | ❌ |
| 删除 | ✅ 确认 → 删除 | ❌ 错误提示音 | ❌ |
| 点击（任意模式） | 按上述各模式 | ✅ 进入 | ✅ 退出 |

---

## 屏幕生命周期

```mermaid
flowchart TD
    ROUTER["createScreen(ESP3DScreenType::files)\n[grbl_module_screen_router]"]
    --> B{redirect_target_ 已设置？}

    B -- 是 --> REDIRECT["createScreen(redirect_target_)\n通过 lv_timer 延迟 0 ms\n重置 redirect_target_"]
    B -- 否 --> C["重置过渡状态\n读取 esp3d_files_extensions\n读取开关位置"]

    C --> D["构建 initial_entries：Info('Loading…')"]
    D --> E["new (nothrow) ListMenuScreen(…)"]
    E --> TOUCH_CHECK{硬件开关\n可用？}
    TOUCH_CHECK -- 否 --> FOOTER_ZONE["setFooterActionZoneEnabled(true, 4)\n（触摸循环切换 4 种模式）"]
    TOUCH_CHECK -- 是 --> FORCE_FOOTER["forceFooterDisplay(true)\n（硬件开关模式）"]
    FOOTER_ZONE --> FORCE_FOOTER

    FORCE_FOOTER --> G["registerScreen(ESP3DScreenType::files)"]
    G --> H["注册 onScreenDestroy（LV_EVENT_DELETE）\n注册 switch_event_cb（LV_EVENT_SWITCH_PRESSED）"]
    H --> I["onScreenCreated()\n为初始模式更新页脚"]

    I --> J{file_entries_ 为空？}
    J -- 是 --> K["lv_timer（延迟 500 毫秒）\n→ start_sd_listing()"]
    J -- 否 --> L["display_file_list()\n（复用保留的列表）"]

    K --> M["异步扫描 → scan_check_timer_cb → display_file_list()"]

    DESTROY["返回 / 任务已启动 / 外部"] --> Q["prepareForDestruction()"]
    Q --> R["scan_cancel_requested = true\n删除 scan_check_timer\n销毁加载动画\n移除事件回调\nListMenuScreen::prepareForDestruction()"]
    R --> S["LVGL LV_EVENT_DELETE → onScreenDestroy()"]
    S --> T["unregisterScreen()\ndelete files_screen_obj_instance"]
```

### 关键生命周期不变量

`file_entries_` 在 `prepareForDestruction()` 中**从不清空**。该列表在模态切换（确认对话框 → 取消 → 返回文件屏幕）过程中持续保留，因此用户的滚动位置和文件内容不会丢失，也无需进行开销较大的重新扫描。该列表仅在以下情况下被清空：

| 触发条件 | 函数 |
|---|---|
| 用户点击 **Refresh** 按钮 | `onRefreshButtonRelease()` |
| 开始新的扫描（包括目录导航之后） | `start_sd_listing()` |

---

## 导航与切换流程

```mermaid
flowchart LR
    MAIN["main_screen"] -- "文件菜单项" --> FILES["files_screen\n(grbl_module_files)"]

    FILES -- "返回按钮" --> MAIN
    FILES -- "任务启动成功" --> STATUS["status_screen\n(JobStatus / Control mode)"]
    FILES -- "重命名文件" --> INPUT["input_screen\n(text, 255-char max)"]
    INPUT -- "确定 / 取消" --> FILES
    FILES -- "Launch / Delete confirm\nFile info / Error" --> MSGBOX["message_box_screen"]
    MSGBOX -- "确定 / 取消 / 操作" --> FILES
    FILES -- "redirect_target_ set" --> TARGET["any target screen\n(deferred 0 ms timer)"]
```

`redirect_target_` 机制允许其他屏幕请求在文件页面之后进行重定向：`setRedirectTarget(target)` 保存目标；`create()` 会检测到它，重置该标志，并通过一个零延时的 `lv_timer` 安排 `createScreen(target)`。这样可以避免嵌套的创建调用。

---

## 数据流

```mermaid
flowchart TD
    SD[("本地 SD 卡\n/sd/...")] -->|globalFs readdir + stat| STAGING["staging_entries_\n（扫描任务）"]
    STAGING -->|scan_completed 之后交换| ENTRIES["file_entries_\n（LVGL 任务）"]
    ENTRIES -->|排序 + 可选的 Parent 项| DISPLAY_LIST["display_entries（本地静态变量）"]
    DISPLAY_LIST -->|"updateItemList()"| LMS["ListMenuScreen → LVGL 列表控件"]
    LMS -->|displayFileItem 回调| ROWS["渲染出的行\n（图标 + 标签）"]

    SETTINGS["esp3dXsettings\nesp3d_files_extensions"] -->|"hasValidExtension()"| STAGING
    SETTINGS2["esp3dXsettings\nesp3d_macros_enabled"] -->|显示宏图标？| ROWS
    MACROS["macroManager\n（基于 SD 卡的 JSON）"] -->|"isMacro()"| ROWS
    MACROS -->|"toggleMacro()\nsaveToFile()"| MACROS

    ROWS -->|点击文件 / OK 按钮| HANDLER["操作处理程序"]
    HANDLER -->|"addStream(path, admin)"| GHS["gcodeHostService\n→ 通过串口 / BT / USB 的 GRBL"]
    HANDLER -->|"rename() / remove()"| SD
```

### 扩展名过滤

`esp3d_files_extensions` 包含一个以分号分隔的列表（例如 `gcode;gco;nc;tap;txt`）。扫描任务对每个 `DT_REG` 条目调用 `hasValidExtension()`，使用带哨兵分号的**精确标记匹配**，从而防止部分匹配（例如 `g` 不会匹配 `gco`）。比较不区分大小写。特殊值 `*` 会跳过过滤并接受所有文件。

### 条目排序顺序

扫描完成后，`file_entries_` 会按 `compareFileEntries()` 排序：

1. `Parent` 始终排在最前
2. `Error` / `Info` 排在第二（保持插入顺序）
3. `File` 在 `Dir` 之前（文件是主要内容）
4. 同一类型内：不区分大小写的字母顺序（`strcasecmp`）

---

## 状态机

### 全屏状态

```mermaid
stateDiagram-v2
    [*] --> Creating : create()
    Creating --> Scanning : start_sd_listing()
    Scanning --> Displaying : scan_check_timer（成功）
    Scanning --> ShowingError : scan_check_timer（SD 失败）
    Scanning --> CancelPending : 扫描期间的快速目录导航
    CancelPending --> Scanning : pending_rescan → 为新路径重新启动
    Displaying --> Modal : 文件操作（确认 / 重命名 / 信息）
    Modal --> Displaying : 模态框关闭（文件列表保留）
    ShowingError --> Scanning : 刷新按钮
    Displaying --> Scanning : 刷新按钮或目录导航
    Displaying --> [*] : 返回按钮或作业已启动
    ShowingError --> [*] : 返回按钮
```

### 原地删除更新

删除成功后，模块不会重新扫描，而是执行一次乐观的本地更新，以避免完整 SD 卡重新扫描带来的延迟：

```mermaid
flowchart LR
    DEL_OK["SD 卡上删除成功"] --> REMOVE["从 file_entries_ 中擦除条目"]
    REMOVE --> REBUILD["重建 display_entries\n（若不在根目录则包含 Parent）"]
    REBUILD --> CLAMP["将 pending_job_selection_index 限制\n为新的列表大小"]
    CLAMP --> UPDATE["updateItemList() → LVGL 列表"]
    UPDATE --> MOVE["move_to_index(new_selection_index)"]
```

重命名也采用同样的做法：在 `file_entries_` 中更新该条目，重新排序列表，定位重命名后文件的新位置，并相应更新 `pending_job_selection_index`。

---

## 内存安全模式

该模块面向 DRAM 极为受限的 ESP32，因此采用了多项保护措施：

### 扫描任务中的堆保护

```
MIN_FREE_HEAP_BYTES = 30 000 bytes
```

如果在 `readdir` 循环期间空闲内部堆内存低于该阈值，扫描会提前停止，只保留目前已收集到的条目。加载指示器标签会反映这个部分数量；其 UI 表现与正常扫描完成时完全一致。

### `std::bad_alloc` 捕获位置

在 LVGL 任务中执行的每个 `std::vector::emplace_back()` 或 `insert()` 都包裹在 `try/catch(const std::exception &e)` 中。分配失败时，会保留已有的部分列表；若走空列表路径，则显示已翻译的“No files”行，而不是传播到 `std::terminate`（那会导致开发板复位）。

### 屏幕对象的 `new (std::nothrow)` 与空指针检查

```cpp
files_screen_obj_instance =
    new (std::nothrow) ListMenuScreen(…);
if (!files_screen_obj_instance || !files_screen_obj_instance->isValid()) {
    delete files_screen_obj_instance;
    files_screen_obj_instance = nullptr;
    return;  // Previous screen stays active
}
```

### 用于重复分配的静态缓冲区

`display_entries`、`initial_entries` 和 `message_entries` 在各自函数内部声明为 `static`，以避免每次列表刷新时重复进行堆分配，这遵循了项目编码规则中定义的 ESP32 嵌入式内存规范。

---

## 依赖项

### 运行时依赖

| 组件 | 用法 |
|---|---|
| `ListMenuScreen` | 承载可滚动列表、虚拟按钮和页脚的基础屏幕类 |
| `VirtualButtonsComponent` | 三个按钮：OK/设置、刷新、返回；`getSwitchPosition()` 用于确定初始模式 |
| `messageBoxScreen` | 对话框：`show_confirmation`、`show_information`、`show_error`、`InformationWithAction` |
| `inputScreen` | 用于文件重命名的 `show_text_input()`（最多 255 个字符） |
| `statusScreen` | 任务启动后的跳转目标；跳转前调用 `setInitialState(JobStatus, Control)` |
| `mainScreen` | 返回导航目标 |
| `macroManager` | `isMacro()`、`toggleMacro()`、`isDirty()`、`saveToFile()` |
| `gcodeHostService` | `addStream(path, ESP3DAuthenticationLevel::admin, false)` —— 将 G-code 文件流式传输到 GRBL |
| `globalFs` | `accessFS`、`opendir`、`readdir`、`closedir`、`releaseFS`、`stat`、`rename`、`remove` |
| `esp3dXsettings` | `readString(esp3d_files_extensions)`、`readByte(esp3d_macros_enabled)` |
| `esp3dTranslationService` | 所有用户可见的字符串 |
| `UIManager` | `registerScreen`、`unregisterScreen`、`getComponent`、`tagListNodeNonSelectable`、`getOrientationAngle` |
| `esp3d_task_create_unpinned` | 创建扫描 FreeRTOS 任务（栈 4096 字节，优先级 idle+1） |
| LVGL 定时器 | 使用 `lv_timer_create` 实现扫描轮询（250 毫秒）、跳转、清理和延迟启动（500 毫秒） |

### 构建期功能开关

| 宏 | **未**定义时的效果 | **定义**时的效果 |
|---|---|---|
| `ESP3D_HARDWARE_SWITCH_FEATURE` | 页脚操作区启用；触摸在 4 种模式之间循环切换 | 仅由硬件开关驱动模式切换；页脚只作显示 |

---

## a14 变更

- **修复排序比较器。** `std::sort` 要求严格弱序（`compare(x, x)` 必须为 false）。此前对 Parent / Error / Info 条目提前 `return true` 的做法，在比较两个此类条目时会破坏该要求（未定义行为，可能导致崩溃）。现在条目先按等级排序：Parent，然后是 Error / Info，然后是文件，最后是目录；Parent / Error / Info 彼此等价。

---

## 相关模块

| 模块 | 关系 |
|---|---|
| [grbl_module.md](grbl_module.md) | 父模块，归集所有 GRBL 专用屏幕和组件 |
| [grbl_module_screen_router.md](grbl_module_screen_router.md) | `createScreen(ESP3DScreenType::files)` 路由到 `filesScreen::create()` |
| [grbl_module_connection_status.md](grbl_module_connection_status.md) | 同级组件；共享 GRBL 传输连接上下文 |
| [grbl_module_change_tool.md](grbl_module_change_tool.md) | GRBL 模块中的同级屏幕，从同一菜单进入 |
| [fluidnc_module_files.md](fluidnc_module_files.md) | FluidNC 的对应实现：使用固件侧的文件事件（`onFileEntryUpdate`），而非本地 SD 扫描任务 |
| [common_screens.md](common_screens.md) | 提供 `ListMenuScreen`、`inputScreen`、`messageBoxScreen` —— 本模块全部使用 |
| [ui_components.md](ui_components.md) | `VirtualButtonsComponent`、`ListMenuComponent`、`PanelComponent` |
| [cnc_shared.md](cnc_shared.md) | 共享的 CNC 屏幕：`statusScreen`、`macrosScreen`、`mainScreen`、`macroManager` |


## 设计文档（仓库）

- [files_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/files_screen.md)
