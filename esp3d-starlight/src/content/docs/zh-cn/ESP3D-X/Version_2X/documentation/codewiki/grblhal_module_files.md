---
title: "grblHAL 文件屏幕模块"
---

# grblHAL 文件屏幕模块

**grblHAL Files Screen**（`grblhal_module_files`）为与 [grblHAL](https://github.com/grblHAL) 控制器通信的手持控制器固件目标实现了 SD 卡文件浏览器。它是 FluidNC 和 Grbl 模块中对应屏幕的 grblHAL 专用版本，但在文件树的获取与导航方式上有根本区别：

- **grblHAL 在一个 `$F` 请求中以扁平且递归的方式列出整个 SD 卡** —— 不会输出 `[DIR:]` 条目。响应是一系列 `[FILE:/absolute/path.ext|SIZE:n]` 行，并以合成的 `[FILE_LIST_END]` 哨兵结束。
- **所有目录导航都在手持控制器本地完成**，仅在最初进行一次扫描。不会向控制器发出逐目录的重复查询。
- grblHAL SD 协议**不支持重命名**；因此 4 位开关的第四位重复执行*运行*，而不是提供重命名操作。

---

## 目录

1. [模块在系统中的位置](#1-模块在系统中的位置)
2. [文件结构](#2-文件结构)
3. [架构概述](#3-架构概述)
4. [核心数据结构](#4-核心数据结构)
5. [状态机](#5-状态机)
6. [grblHAL SD 协议](#6-grblhal-sd-协议)
7. [文件列表流程](#7-文件列表流程)
8. [本地目录导航](#8-本地目录导航)
9. [文件操作模式](#9-文件操作模式)
10. [组件交互](#10-组件交互)
11. [关键函数参考](#11-关键函数参考)
12. [内存安全策略](#12-内存安全策略)
13. [依赖](#13-依赖项)

---

## 1. 模块在系统中的位置

```mermaid
graph TD
    UIFramework["UI_Framework_&_Screens"]
    CNCShared["cnc_shared<br/>（共享的 CNC 界面）"]
    GrblHALMod["grblhal_module"]
    FilesMod["grblhal_module_files<br/>（当前模块）"]
    ScreenRouter["grblhal_module_screen_router"]
    ConnStatus["grblhal_module_connection_status"]
    ChangeTool["grblhal_module_change_tool"]
    Probe["grblhal_module_probe"]

    UIFramework --> CNCShared
    UIFramework --> GrblHALMod
    GrblHALMod --> FilesMod
    GrblHALMod --> ScreenRouter
    GrblHALMod --> ConnStatus
    GrblHALMod --> ChangeTool
    GrblHALMod --> Probe

    style FilesMod fill:#2a4a7f,color:#fff
```

文件屏幕属于 `UI_Framework_&_Screens` 中的 `grblhal_module` 子树。它由屏幕路由器（[grblhal_module_screen_router.md](grblhal_module_screen_router.md)）创建，并通过 [cnc_shared.md](cnc_shared.md) 共享通用的 CNC 基础设施（状态屏幕、宏管理器、消息框）。

---

## 2. 文件结构

```
main/display/cnc/grblhal/screens/
└── files_screen.cpp       ← entire module (namespace filesScreen)
    ├── FileEntry           data structure for display rows
    ├── RawFile             flat-listing record from $F
    ├── FileListState       enum – async listing state machine
    ├── FileActionMode      enum – 4-position switch actions
    ├── build_current_view()  local tree navigation
    ├── process_listing_line() line parser for $F output
    └── compareFileEntries()  sort comparator
```

所有内容都位于 **`filesScreen` 命名空间**内，采用静态内部链接。没有公共头文件——只能通过屏幕路由器分发的 `createScreen(ESP3DScreenType::files)` 来访问该屏幕。

---

## 3. 架构概述

```mermaid
graph LR
    subgraph "grblHAL 控制器"
        CTRL["grblHAL\n$F / $F= / $FD="]
    end

    subgraph "CNC 固件集成"
        HANDLER["esp3d_gcode_handler_service\n(grblHAL target)"]
        VALUES["ESP3DValues\nfirmware_file_entry\nfirmware_status"]
    end

    subgraph "grblhal_module_files"
        LISTING["Flat Listing\nall_files_ (RawFile[])"]
        VIEW["Current View\nfile_entries_ (FileEntry[])"]
        NAV["Local Navigation\ncurrent_path"]
        PARSE["process_listing_line()"]
        BUILD["build_current_view()"]
        WATCHDOG["Watchdog Timer\n(10 s stall detection)"]
    end

    subgraph "UI 层"
        LMS["ListMenuScreen\n(common_screens)"]
        SPINNER["加载动画"]
        MSGBOX["messageBoxScreen\n(confirm/cancel)"]
        MACROS["macroManager\n(cnc_shared)"]
        STATUS["statusScreen\n(cnc_shared)"]
    end

    CTRL -->|"$F 输出行"| HANDLER
    HANDLER -->|"firmware_file_entry\ncallback"| VALUES
    VALUES -->|"onFileEntryUpdate()"| PARSE
    PARSE -->|"push_back(RawFile)"| LISTING
    PARSE -->|"[FILE_LIST_END]"| BUILD
    LISTING -->|"本地重建"| BUILD
    BUILD -->|"填充"| VIEW
    NAV -->|"路径前缀筛选"| BUILD
    VIEW -->|"updateItemList()"| LMS
    WATCHDOG -->|"检测到堵转"| VIEW
    LMS -->|"点击项目"| MSGBOX
    MSGBOX -->|"确认启动"| CTRL
    MSGBOX -->|"确认删除"| CTRL
    LMS -->|"点击项目"| MACROS
    MSGBOX -->|"启动已确认"| STATUS

    style LISTING fill:#1a3a5c,color:#fff
    style BUILD fill:#1a3a5c,color:#fff
```

### 关键架构决策

| 决策 | 理由 |
|---|---|
| 单次 `$F` 扫描，本地导航 | grblHAL 一次性输出整棵树——不存在按目录查询的命令 |
| `RawFile` 主列表保存在内存中 | 无需与控制器往返即可即时遍历子目录 |
| `[FILE_LIST_END]` 哨兵标记 | grblHAL 的 `"ok"` 行由 gcode 处理器拦截，并由它合成该标记；屏幕依赖该哨兵标记，而不是解析 `"ok"` |
| 位置 3 上没有重命名操作 | `$F` 协议没有重命名命令；switch 的位置 3 重复 *Run* |
| 看门狗定时器（10 秒） | 防止控制器未能输出列表结束哨兵标记 |

---

## 4. 核心数据结构

### 4.1 `RawFile`

```cpp
struct RawFile {
    std::string path;   // full absolute path, e.g. "/subdir/CUBE.gcode"
    std::string size;   // size in bytes as string (may be empty)
};
static std::vector<RawFile> all_files_;
```

**主平面列表** —— `$F` 报告的每个文件对应一个条目。每次扫描时填充一次。目录导航不再与控制器通信；`build_current_view()` 从该向量推导出可见的目录树。

### 4.2 `FileEntry`

```cpp
struct FileEntry {
    std::string name;   // display name (basename or directory component)
    std::string size;   // formatted size (empty for directories)
    enum class Type : uint8_t {
        File, Dir, Parent, Info, Error
    } type;
};
static std::vector<FileEntry> file_entries_;   // current directory view
```

当前目录的**显示列表**。每当用户进入或退出某个目录时，都由 `build_current_view()` 重新构建。`Info` 行和 `Error` 行由 UI 管理器标记为不可选择。

### 4.3 `FileActionMode`

```cpp
enum class FileActionMode : uint8_t {
    Process_file   = 0,  // LV_SYMBOL_DRIVE  – $F=<path>
    Set_as_macro   = 1,  // ESP3D_SYMBOL_ROBOT – pendant-side macro tagging
    Delete_file    = 2,  // LV_SYMBOL_TRASH  – $FD=<path>
    Process_file_2 = 3   // LV_SYMBOL_DRIVE  – repeats Run (no rename on grblHAL)
};
```

直接映射到四档硬件开关的档位。在仅支持触摸的硬件上，位置 0–2 由模拟实现（位置 3 被屏蔽）。

---

## 5. 状态机

### 5.1 文件列表状态机（`FileListState`）

```mermaid
stateDiagram-v2
    [*] --> Idle : 模块已加载

    Idle --> Collecting : start_sd_listing()\n$F 已发送至控制器
    Collecting --> Done : 已收到 [FILE_LIST_END]\nfinalize_listing()
    Collecting --> Error : 已收到 [MSG:ERR:...]\n或固件错误状态
    Collecting --> Timeout : 看门狗触发（停滞 10 秒）\n没有新条目

    Done --> Collecting : 用户按下 Refresh\n再次调用 start_sd_listing()
    Error --> Collecting : 用户按下 Refresh
    Timeout --> Collecting : 用户按下 Refresh

    Done --> [*] : 屏幕已销毁
    Error --> [*] : 屏幕已销毁
    Timeout --> [*] : 屏幕已销毁
```

| 状态 | 含义 |
|---|---|
| `Idle` | 初始状态，尚未开始扫描 |
| `Collecting` | 正在从 `$F` 接收 `[FILE:...]` 行；`listing_active = true` |
| `Done` | 已接收完整列表；`all_files_` 为权威数据源 |
| `Error` | 收到 SD 卡挂载错误或固件错误状态 |
| `Timeout` | 看门狗触发；连续 10 秒无进展 |

### 5.2 看门狗定时器逻辑

看门狗每 **1 秒** 触发一次（`WATCHDOG_INTERVAL_MS = 1000`）。它将 `total_entries_processed` 与 `last_entry_count` 进行比较。如果在连续 `MAX_STALL_COUNT = 10` 个周期（10 秒）内没有变化，则中止列表读取并置为 `Timeout` 状态。

```mermaid
flowchart TD
    TICK["Watchdog tick\n(every 1 s)"]
    CHECK{"total_entries_processed\n== last_entry_count?"}
    INC["stall_count++"]
    RESET["stall_count = 0\nlast_entry_count = total"]
    LIMIT{"stall_count\n>= 10?"}
    ABORT["list_state = Timeout\nlisting_active = false\nshow error message\nshow buttons"]

    TICK --> CHECK
    CHECK -- 是 --> INC --> LIMIT
    CHECK -- 否 --> RESET
    LIMIT -- 是 --> ABORT
    LIMIT -- 否 --> TICK
```

---

## 6. grblHAL SD 协议

### 6.1 命令

| 命令 | 用途 |
|---|---|
| `$F` | 递归列出所有文件，扁平格式，绝对路径 |
| `$F=<absolute-path>` | 运行（流式传输）文件 |
| `$FD=<absolute-path>` | 删除文件 |

> **注意：** 不支持重命名。因此，4 位开关的第三个位置（索引 3）重复执行*运行*操作。

### 6.2 列表响应格式

```
[FILE:/path/to/file.gcode|SIZE:315841]
[FILE:/another/file.nc|SIZE:1024]
[FILE:/deep/subdir/file.tap|SIZE:4096]
...
[FILE_LIST_END]
```

- 每行以 `[FILE:` 开头，并包含**完整绝对路径**（没有单独的 `[DIR:]` 条目）。
- `|SIZE:n` 段是可选的，但通常会出现。
- `[FILE_LIST_END]` 哨兵值由 **gcode 处理器**（grblHAL 目标为 `esp3d_gcode_handler_service`）**合成**，触发条件是它检测到终止 `$F` 命令的 `"ok"`。屏幕本身从不解析原始的 `"ok"` 行。

### 6.3 错误检测

```
[MSG:ERR: Failed to mount device]
```

由 `is_error_message()` 检测。会立即转换到 `Error` 状态，并清空 `all_files_` 和 `file_entries_`。

### 6.4 解析流程

```mermaid
flowchart LR
    LINE["来自\nfirmware_file_entry 回调的原始行"]
    EM{"is_end_marker()？"}
    ERR{"is_error_message()？"}
    FILE{"is_file_entry()？"}
    IGNORE["忽略该行"]

    LINE --> EM
    EM -- 是 --> FINALIZE["finalize_listing()"]
    EM -- 否 --> ERR
    ERR -- 是 --> ERRHANDLER["错误状态\n清空列表\n显示错误界面"]
    ERR -- 否 --> FILE
    FILE -- 是 --> EXTRACT["extract_entry_name()\nextract_entry_size()"]
    EXTRACT --> MEMCHECK{"free heap\n>= 30 KB?"}
    MEMCHECK -- 是 --> PUSH["all_files_.push_back(RawFile)\ntotal_entries_processed++"]
    MEMCHECK -- 否 --> FINALIZE
    FILE -- 否 --> IGNORE
```

---

## 7. 文件列表流程

从屏幕创建到文件列表填充完成的完整序列：

```mermaid
sequenceDiagram
    participant UI as LVGL / UI 任务
    participant Screen as filesScreen::create()
    participant Handler as GCodeHandlerService
    participant Values as ESP3DValues
    participant Parser as process_listing_line()
    participant Builder as build_current_view()
    participant ListUI as ListMenuScreen

    UI->>Screen: createScreen(files)
    Screen->>Screen: 订阅 firmware_file_entry
    Screen->>Screen: 订阅 firmware_status
    Screen->>ListUI: 创建时使用 "Loading..." 占位符
    Screen->>Screen: lv_timer（500 毫秒延迟）
    Screen->>Handler: sendGcode("$F")
    Screen->>Screen: start_watchdog_timer()
    Screen->>ListUI: 隐藏操作按钮
    Screen->>ListUI: create_loading_spinner()

    loop 对于每一行 [FILE:...]
        Handler->>Values: 设置 firmware_file_entry = line
        Values->>Parser: onFileEntryUpdate(line)
        Parser->>Parser: 提取路径 + 大小
        Parser->>Screen: all_files_.push_back(RawFile)
        Parser->>ListUI: update_scan_status() 标签
    end

    Handler->>Values: 设置 firmware_file_entry = "[FILE_LIST_END]"
    Values->>Parser: onFileEntryUpdate("[FILE_LIST_END]")
    Parser->>Screen: finalize_listing()
    Screen->>Screen: stop_watchdog_timer()
    Screen->>Screen: destroy_loading_spinner()
    Screen->>Builder: build_current_view()
    Builder->>Screen: 填充 file_entries_
    Screen->>ListUI: updateItemList(file_entries_)
    Screen->>ListUI: 显示操作按钮
```

### 主列表持久化

`all_files_` **在屏幕销毁或 messageBox 切换时不会被清空**。这意味着：
- 从确认对话框返回时会立即重新显示已有列表，无需重新扫描。
- `all_files_` 仅由 `start_sd_listing()`（新扫描）或在 SD 出错时显式清空。

---

## 8. 本地目录导航

### 8.1 模型

```mermaid
graph TD
    ROOT["/（根目录）\nall_files_ 仅保留直接子项"]
    D1["/subdir\n文件 + 更多子目录"]
    D2["/subdir/deep\n仅文件"]

    ROOT -->|"用户选择 'subdir' 目录项"| D1
    D1 -->|"用户选择 'deep' 目录项"| D2
    D2 -->|"用户选择 '..' 上级"| D1
    D1 -->|"用户选择 '..' 上级"| ROOT
```

导航过程中**不会向控制器发送任何请求**。每次目录变更都会使用 `build_current_view()` 从 `all_files_` 重建 `file_entries_`。

### 8.2 `build_current_view()` 逻辑

```mermaid
flowchart TD
    START["build_current_view()\ncurrent_path = e.g. '/subdir'"]
    PREFIX["prefix = current_path + '/'"]
    LOOP["遍历 all_files_ 中的每个 RawFile"]
    MATCH{"rf.path starts\nwith prefix?"}
    REL["rel = rf.path.substr(prefix.size())"]
    SLASH{"rel 是否包含 '/'？"}
    ADDFILE["file_entries_.emplace_back(rel, rf.size, File)"]
    ADDDIR["dir = rel.substr(0, slash)\nif not in subdirs: subdirs.push_back(dir)"]
    PREPEND["For each dir in subdirs:\nfile_entries_.emplace_back(dir, Dir)"]

    START --> PREFIX --> LOOP --> MATCH
    MATCH -- 否 --> LOOP
    MATCH -- 是 --> REL --> SLASH
    SLASH -- 否 --> ADDFILE --> LOOP
    SLASH -- 是 --> ADDDIR --> LOOP
    LOOP -->|"完成"| PREPEND
```

### 8.3 路径辅助函数

| 函数 | 输入 | 输出 |
|---|---|---|
| `get_parent_path(path)` | `/subdir/deep` | `/subdir` |
| `get_parent_path(path)` | `/subdir` | `/` |
| `get_parent_path(path)` | `/` | `/`（无操作） |
| `append_to_path(name)` | `/` + `"subdir"` | `/subdir` |
| `append_to_path(name)` | `/subdir` + `"deep"` | `/subdir/deep` |

### 8.4 排序顺序（`compareFileEntries`）

```
1. Parent (..) entry — always first
2. Error / Info placeholder rows — second
3. Files (alphabetical, case-insensitive)
4. Directories (alphabetical, case-insensitive)
```

---

## 9. 文件操作模式

4 档硬件开关（或 3 档触摸模拟）用于控制用户选择文件时触发的操作：

```mermaid
stateDiagram-v2
    [*] --> Process_file : 屏幕已创建\n（读取开关初始位置）

    Process_file --> Set_as_macro : 开关 → 位置 1
    Set_as_macro --> Delete_file : 开关 → 位置 2
    Delete_file --> Process_file_2 : 开关 → 位置 3

    Process_file_2 --> Delete_file : 开关 → 位置 2
    Delete_file --> Set_as_macro : 开关 → 位置 1
    Set_as_macro --> Process_file : 开关 → 位置 0
    Process_file --> Process_file_2 : 开关 → 位置 3

    note right of Set_as_macro : isDirty()？saveToFile()\n退出模式时
    note right of Process_file_2 : 与 Process_file 相同\n（grblHAL 上不重命名）
```

### 操作详情

| 开关档位 | 图标 | 选择文件时的操作 |
|---|---|---|
| 0 — `Process_file` | `LV_SYMBOL_DRIVE` | 显示确认提示 → `$F=<path>` → 切换到 `statusScreen` |
| 1 — `Set_as_macro` | `ESP3D_SYMBOL_ROBOT`（禁用宏时为 `LV_SYMBOL_FILE`） | 显示文件信息 / 通过 `macroManager` 切换宏标记 |
| 2 — `Delete_file` | `LV_SYMBOL_TRASH` | 显示确认提示 → `$FD=<path>` → 更新本地 `all_files_` |
| 3 — `Process_file_2` | `LV_SYMBOL_DRIVE` | 与档位 0 相同（grblHAL 不支持重命名） |

#### 目录选择（任意模式）

- **目录条目**：进入该目录（本地操作，无网络请求）。
- **上级 `..` 条目**：返回上级目录（本地操作）。
- **错误 / 信息行**：忽略（不可选择）。
- **删除模式下的目录**：以 `ESP3D_ERROR_BEEP` 拒绝——只能删除文件。

#### 底栏显示

底栏始终显示当前操作模式的图标和已翻译的标签。在触摸硬件上，底栏左侧区域兼作模式切换按钮（3 种状态：运行 → 宏 → 删除）。

---

## 10. 组件交互

### 10.1 交互图

```mermaid
graph TD
    subgraph "grblhal_module_files"
        FS["文件界面\n(files_screen.cpp)"]
    end

    subgraph "cnc_shared"
        MM["宏管理器\n(macro_manager.cpp)"]
        SS["状态界面\n(status_screen.cpp)"]
        MS["主界面\n(main_screen.cpp)"]
    end

    subgraph "common_screens"
        LMS["ListMenuScreen"]
        MBS["消息框界面\n(确认 / 信息 / 错误)"]
    end

    subgraph "CNC 固件集成"
        GCH["GCodeHandlerService\n(grblHAL 目标)"]
        XValues["ESP3DValues\nfirmware_file_entry\nfirmware_status"]
    end

    subgraph "核心平台"
        UIM["UIManager\n(界面注册)"]
        Settings["ESP3DSettings\nesp3d_macros_enabled"]
    end

    FS -->|"sendGcode($F, $F=, $FD=)"| GCH
    GCH -->|"firmware_file_entry 更新"| XValues
    XValues -->|"onFileEntryUpdate 回调"| FS
    XValues -->|"on_firmware_status_update 回调"| FS
    FS -->|"创建 / updateItemList"| LMS
    FS -->|"show_confirmation\nshow_information\nshow_error"| MBS
    FS -->|"isMacro / toggleMacro\nisDirty / saveToFile"| MM
    FS -->|"setInitialState (JobStatus)"| SS
    FS -->|"转换回"| MS
    FS -->|"registerScreen\ngetComponent"| UIM
    FS -->|"readByte macros_enabled"| Settings

    style FS fill:#2a4a7f,color:#fff
```

### 10.2 屏幕生命周期事件

| 事件 | 处理函数 | 作用 |
|---|---|---|
| 屏幕创建 | `create()` → `onScreenCreated()` | 订阅数值；决定是扫描还是复用列表 |
| LVGL `LV_EVENT_DELETE` | `onScreenDestroy()` | 从 UIManager 注销；删除 C++ 实例 |
| `prepareForDestruction()` | 在任何切换之前调用 | 停止看门狗；取消订阅；隐藏加载指示器；如有变更则保存宏 |
| 设置 `redirect_target_` | `create()` 开始时 | 通过 `lv_timer` 延迟重定向；跳过完整的屏幕构建 |

### 10.3 切换目标

| 用户操作 | 目标屏幕 |
|---|---|
| 确认启动任务 | `statusScreen`（JobStatus / 控制模式） |
| 返回按钮 | `mainScreen` |
| 确认 / 取消对话框关闭 | 返回 `filesScreen`（重新创建，复用 `all_files_`） |

---

## 11. 关键函数参考

### 11.1 `process_listing_line(const char *line) → bool`

解析 grblHAL gcode 处理程序输出的单行内容。返回 `true` 表示继续，返回 `false` 表示列表已完成或已中止。

```
Input variants
  [FILE:/path/name.ext|SIZE:n]  → add RawFile to all_files_
  [FILE_LIST_END]               → finalize_listing()
  [MSG:ERR: ...]                → error state, clear lists
  anything else                 → ignored
```

内存保护：当空闲内部堆低于 `MIN_FREE_HEAP_BYTES`（30 KB）时，会立即调用 `finalize_listing()`，停止收集并显示目前已收集到的内容。

### 11.2 `build_current_view()`

根据 `all_files_` 为当前目录（`current_path`）重建 `file_entries_`。当前目录下的文件子项成为 `File` 条目；更深层的路径最多为其直接子目录部分贡献一个 `Dir` 条目。

调用方：`display_file_list()`，而后者又由 `finalize_listing()` 以及每一次本地导航操作调用。

### 11.3 `display_file_list()`

填充列表控件的唯一权威入口。执行顺序：

1. 调用 `build_current_view()`。
2. 将列表标题更新为 `current_path`。
3. 如果 `file_entries_` 为空 → 显示 `no_files` 提示信息。
4. 使用 `compareFileEntries()` 排序。
5. 如果 `current_path != "/"`，则在开头插入一个 `Parent` 条目。
6. 调用 `ListMenuScreen::updateItemList()`。
7. 如果设置了 `pending_job_selection_index`，则将焦点恢复到该索引（从取消操作返回时）。

### 11.4 `compareFileEntries(a, b) → bool`

供 `std::sort` 使用的严格弱序。优先级：Parent → Error/Info → File（按字母顺序）→ Dir（按字母顺序）。通过 `strcasecmp` 实现大小写不敏感比较。

### 11.5 `RawFile`（结构体）

用于存储 `$F` 返回的每个文件的内部数据结构。字段：`path`（完整绝对路径）、`size`（以字符串表示的字节数）。存储在 `all_files_` 中（静态，跨屏幕访问持续存在）。

### 11.6 `finalize_listing()`

正常列表结束路径与低内存／停滞截断路径共用的终止处理：

1. `stop_watchdog_timer()`
2. `list_state = Done`，`listing_active = false`
3. `destroy_loading_spinner()`
4. `display_file_list()`
5. 显示操作按钮

### 11.7 `setRedirectTarget(ESP3DScreenType target)`

设置一次性重定向目标。下次调用 `create()` 时（例如在 messageBox 关闭之后），它会通过一个零延时的 LVGL 定时器立即导航到 `target`，而不是再次构建文件屏幕。用于在任务成功启动后跳转到 `statusScreen`。

---

## 12. 内存安全策略

ESP32 的堆内存非常受限（参见 [docs/guides/esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)）。该模块采用了若干防御性模式：

### 12.1 最小空闲堆保护

```cpp
static const uint32_t MIN_FREE_HEAP_BYTES = 30000; // 30 KB
```

在 `process_listing_line()` 中，每次 `push_back` 之前都会进行检查。一旦超过阈值，就会立即调用 `finalize_listing()` —— 用户得到的是已经收集到的那些文件。

### 12.2 `std::bad_alloc` 的防护

在 LVGL 回调上下文中发生的每一次 `std::vector` 变更都包裹在 `try/catch(const std::exception&)` 中。LVGL 上下文中未被捕获的 `std::bad_alloc` 会调用 `std::terminate` 并使开发板重启。捕获异常后，函数会记录错误并带着已部分构建好的结构返回，绝不向上传播该异常。

### 12.3 `file_entries_` 在各对话框之间的保留

`prepareForDestruction()` 刻意**不清空** `file_entries_` 或 `all_files_`。这样可以在确认对话框的往返过程（确认启动、确认删除、取消）中保留用户的目录视图。这些列表只在以下情况下被清空：

- `start_sd_listing()` —— 显式刷新
- `on_firmware_status_update()` —— SD 卡错误
- `process_listing_line()` —— 挂载错误行

### 12.4 屏幕实例使用 `new (std::nothrow)`

```cpp
files_screen_obj_instance = new (std::nothrow) ListMenuScreen(...);
```

防止抛出的 `std::bad_alloc` 逃逸出去。会立即检查是否为 Null；失败时函数直接返回，不显示屏幕。

---

## 13. 依赖项

### 13.1 编译期依赖

| 依赖项 | 模块 | 作用 |
|---|---|---|
| `ListMenuScreen` | [common_screens.md](common_screens.md) | 可滚动文件列表的基础控件 |
| `messageBoxScreen` | [common_screens.md](common_screens.md) | 确认与错误对话框 |
| `macroManager` | [cnc_shared.md](cnc_shared.md) | 手持控制器侧的宏标记与持久化 |
| `statusScreen` | [cnc_shared.md](cnc_shared.md) | 任务启动后的跳转目标 |
| `mainScreen` | [cnc_shared.md](cnc_shared.md) | 返回导航目标 |
| `ESP3DGCodeHandlerService` | [cnc_grblhal.md](cnc_grblhal.md) | 发送 `$F`、`$F=`、`$FD=` 命令 |
| `ESP3DValues` | [values.md](values.md) | 提供 `firmware_file_entry` 和 `firmware_status` 回调 |
| `ESP3DSettings` | [esp3d_core.md](esp3d_core.md) | 读取 `esp3d_macros_enabled` 设置 |
| `ESP3DTranslationService` | [translations.md](translations.md) | 本地化的界面字符串 |
| `UIManager` | [ui_core.md](ui_core.md) | 屏幕注册与组件查找 |
| `VirtualButtonsComponent` | [ui_components.md](ui_components.md) | 操作按钮与开关位置读取 |
| `esp3d_resources` | [ui_core.md](ui_core.md) | 图片描述符（`ok_b`、`refresh_b`、`back_b` 等） |

### 13.2 运行时数值订阅

| `ESP3DValuesIndex` | 方向 | 用途 |
|---|---|---|
| `firmware_file_entry` | 订阅 | 接收每一条已解析的 `[FILE:...]` 行以及 `[FILE_LIST_END]` 哨兵标记 |
| `firmware_status` | 订阅 | 检测带 `"error:"` 前缀的状态，在 SD 卡失败时中止列表 |

这两个订阅都在 `create()` 中建立，并在 `prepareForDestruction()` 中拆除。`start_sd_listing()` 会有意识地先取消订阅再重新订阅 `firmware_file_entry`，以防止在刷新周期之间出现重复订阅。

### 13.3 同级 grblHAL 屏幕

| 屏幕 | 模块 | 关系 |
|---|---|---|
| 屏幕路由器 | [grblhal_module_screen_router.md](grblhal_module_screen_router.md) | 派发 `createScreen(ESP3DScreenType::files)` |
| 连接状态 | [grblhal_module_connection_status.md](grblhal_module_connection_status.md) | 独立；显示在主屏幕和状态屏幕上 |
| 换刀 | [grblhal_module_change_tool.md](grblhal_module_change_tool.md) | 当控制器报告换刀请求时启动 |
| 探测 | [grblhal_module_probe.md](grblhal_module_probe.md) | 独立的探测流程 |

关于其他固件目标中对应的文件屏幕实现，请参见 [fluidnc_module_files.md](fluidnc_module_files.md)（事件驱动、按目录扫描）和 [grbl_module_files.md](grbl_module_files.md)（使用 `dirent` 的后台扫描任务）。

---

## a14 变更

- **修复排序比较器。** `std::sort` 要求严格弱序（`compare(x, x)` 必须为 false）。此前对 Parent / Error / Info 条目提前 `return true` 的做法，在比较两个此类条目时会破坏该要求（未定义行为，可能崩溃）。现在条目先按等级排序：Parent，然后是 Error / Info，然后是文件，最后是目录；Parent / Error / Info 彼此之间等价。
- **列出目录期间出错。** 列出过程中出现固件错误状态（前缀以不区分大小写的方式检测：处理程序会发布 `ERROR:<code>` 或 `Error:…`）时，会显示翻译后的 `no_sd_card` 消息：此处的错误意味着存储卡缺失或不可读（例如 FluidNC 4.x 的 `sdmmc_card_init failed`、3.x 的 `Failed to mount device`）。此时不读取 `last_error_status`，因为处理程序在其之前发布 `firmware_status`，而该值仍保存着上一个错误；原始固件文本仍保留在日志和消息历史中。
- 列表行通过 `firmware_file_entry` 传递，它是一个流式值，从不被合并或跳过，由处理程序使用 `set_value_wait()` 设置，因此在 115200 波特率下突发的大量行不再被截断（参见 [values.md](values.md)）。
