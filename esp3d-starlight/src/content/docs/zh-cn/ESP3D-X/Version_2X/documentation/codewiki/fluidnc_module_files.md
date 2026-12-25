---
title: "FluidNC 模块 — 文件屏幕（`fluidnc_module_files`）"
---

# FluidNC 模块 — 文件屏幕（`fluidnc_module_files`）

## 简介

**文件屏幕**是面向 FluidNC CNC 固件目标的 SD 卡文件浏览器。它允许操作员浏览 SD 卡目录树、启动 GCode 作业、将文件标记为快速访问宏、重命名文件以及删除文件——所有这些操作都无需离开手持控制器界面。该屏幕构建在共享的 [`ListMenuScreen`](UI_Framework_and_Screens.md) 基础设施之上，并通过 [`GCode Host Service`](CNC_Firmware_Integration.md) 使用 FluidNC 原生的 `$SD/…` 命令来驱动 FluidNC。

**源文件：** `main/display/cnc/fluidnc/screens/files_screen.cpp`  
**命名空间：** `filesScreen`

---

## 架构概述

```mermaid
graph TD
    subgraph UI_Layer["UI 层（LVGL / 核心 1）"]
        FS["filesScreen\\n（files_screen.cpp）"]
        LMS["ListMenuScreen\\n（基类）"]
        LMC["ListMenuComponent\\n（可滚动列表）"]
        VBC["VirtualButtonsComponent\\n（设置 / 刷新 / 返回）"]
        MBX["messageBoxScreen\\n（确认 / 信息对话框）"]
        INP["inputScreen\\n（重命名文本输入）"]
    end

    subgraph CNC_Layer["CNC 集成层"]
        GCH["ESP3DGCodeHandlerService\\n（esp3dGcodeHandler）"]
        VAL["ESP3DValues\\n（可观察值总线）"]
        SS["statusScreen\\n（作业启动后的目标界面）"]
    end

    subgraph MacroLayer["宏系统"]
        MM["macroManager\n(macro_manager.cpp)"]
        GFS["GlobalFileSystem\n（闪存上的宏 INI 文件）"]
    end

    subgraph FluidNC["FluidNC 固件（CNC 控制器）"]
        SD["SD 卡"]
        FNCMD["$SD/List\n$SD/Run\n$SD/Delete\n$SD/Rename"]
    end

    FS -->|"继承 / 拥有"| LMS
    LMS --> LMC
    LMS --> VBC
    FS -->|"模态对话框"| MBX
    FS -->|"重命名输入框"| INP
    FS -->|"sendGcode()"| GCH
    GCH -->|"串口 / 蓝牙 / 套接字"| FNCMD
    FNCMD --> SD
    VAL -->|"firmware_file_entry 回调"| FS
    VAL -->|"firmware_status 回调"| FS
    FS -->|"setInitialState() + 重定向"| SS
    FS -->|"toggleMacro() / isMacro()"| MM
    MM -->|"读取/写入 INI"| GFS
```

---

## 模块结构

每个板级 BSP 和出厂应用都在 [板级支持包](Board_Support_Packages.md) 中有文档说明。文件屏幕仅存在于 FluidNC UI 目标中，与 grbl 和 grblHAL 模块中对应的屏幕并列。

```
main/display/cnc/fluidnc/
├── components/
│   └── connection_status.h       ← ConnectionStatusComponent (shared widget)
└── screens/
    ├── files_screen.cpp          ← THIS MODULE
    ├── change_tool_screen.cpp    ← see fluidnc_module_change_tool.md
    └── probe_screen.cpp          ← see fluidnc_module_probe.md
```

---

## 核心数据结构

### `FileEntry`

表示 SD 卡列表中的单个条目。三个构造函数分别覆盖不同的条目类别：

```cpp
struct FileEntry {
    std::string name;   // Display name (filename or directory name)
    std::string size;   // Raw size string in bytes (empty for non-files)
    enum class Type : uint8_t {
        File,    // Regular GCode / text file
        Dir,     // Subdirectory
        Parent,  // ".." navigation entry
        Info,    // Placeholder message (e.g. "Loading…")
        Error    // Error message row (non-selectable)
    } type;
};
```

`Info` 和 `Error` 行通过 `ui_manager.tagListNodeNonSelectable()` 被标记为**不可选择**，因此编码器和触摸导航会自动跳过它们。

---

### `FileListState` — 异步列表状态机

SD 列表由 FluidNC 的 `$SD/List` 命令驱动，其输出通过值总线回调 `onFileEntryUpdate` 逐行到达。状态机用于跟踪进度：

```mermaid
stateDiagram-v2
    [*] --> Idle

    Idle --> Collecting : 根目录（/）下的 start_sd_listing()
    Idle --> Searching  : 子目录中的 start_sd_listing()

    Searching --> Collecting : 在正确层级匹配到目标 DIR 行
    Searching --> Error     : 收到 [MSG:ERR: Failed to mount device]
    Searching --> Timeout   : 10 秒无数据后看门狗触发

    Collecting --> Done    : 收到结束标记 [/sd/…]
    Collecting --> Done    : 检测到更浅层级的条目（隐式结束）
    Collecting --> Done    : 低内存保护触发（≥30 KB 阈值）
    Collecting --> Error   : 收到 [MSG:ERR: Failed to mount device]
    Collecting --> Timeout : 10 秒无数据后看门狗触发

    Done    --> Idle : 下一次调用 start_sd_listing()
    Error   --> Idle : 下一次调用 start_sd_listing()
    Timeout --> Idle : 下一次调用 start_sd_listing()
```

| 状态 | 含义 |
|---|---|
| `Idle` | 没有正在进行的列表操作 |
| `Searching` | 扫描输出以查找目标子目录标题 |
| `Collecting` | 在 `target_depth` 处累积子项 |
| `Done` | 收集完成；列表交给 LVGL |
| `Error` | SD 挂载失败或固件错误 |
| `Timeout` | 看门狗超时 —— 10 秒内没有新条目 |

---

### `FileActionMode` —— 多模式文件交互

一个四位置虚拟开关（硬件旋转开关或触摸模拟的底部切换按钮）用于选择操作员点击文件时触发的操作：

```mermaid
flowchart LR
    S0["0 · Process\nLV_SYMBOL_DRIVE"]
    S1["1 · Macro\nESP3D_SYMBOL_ROBOT"]
    S2["2 · Rename\nLV_SYMBOL_EDIT"]
    S3["3 · Delete\nLV_SYMBOL_TRASH"]

    S0 -->|"切换 +"| S1 -->|"切换 +"| S2 -->|"切换 +"| S3
    S3 -->|"切换 -"| S2 -->|"切换 -"| S1 -->|"切换 -"| S0
```

| 模式 | 符号 | 文件 | 目录 | 上级目录 |
|---|---|---|---|---|
| `Process_file` | `LV_SYMBOL_DRIVE` | 确认 → `$SD/Run=<path>` | 进入 | 返回上级 |
| `Set_as_macro` | `ESP3D_SYMBOL_ROBOT` | 显示信息 + 宏切换 | 错误提示音 | 错误提示音 |
| `Rename_file` | `LV_SYMBOL_EDIT` | 打开 `inputScreen` 文本输入 | 错误提示音 | 错误提示音 |
| `Delete_file` | `LV_SYMBOL_TRASH` | 确认 → `$SD/Delete=<path>` | 错误提示音 | 错误提示音 |

> **注意：** 当在设置中禁用宏时（`esp3d_macros_enabled = 0`），模式 1 会退化为普通的文件信息对话框，不带切换操作。

---

## 数据流

### SD 卡目录列表时序

```mermaid
sequenceDiagram
    participant UI as filesScreen（LVGL / Core 1）
    participant GCH as GCodeHandlerService
    participant FNC as FluidNC 固件
    participant VAL as ESP3DValues 总线

    UI->>UI: 调用 create()
    UI->>VAL: subscribe(firmware_file_entry, onFileEntryUpdate)
    UI->>VAL: subscribe(firmware_status, on_firmware_status_update)
    UI->>UI: start_sd_listing()
    UI->>UI: create_loading_spinner()
    UI->>UI: start_watchdog_timer()［1 秒滴答］
    UI->>GCH: sendGcode("$SD/List")
    GCH->>FNC: $SD/List（通过传输层）

    loop 遍历每一输出行
        FNC-->>VAL: publish(firmware_file_entry, line)
        VAL-->>UI: onFileEntryUpdate(line)
        UI->>UI: process_listing_line(line)
        alt 目标深度处的 DIR 或 FILE
            UI->>UI: file_entries_.emplace_back(...)
        else 结束标记 / 浅深度返回
            UI->>UI: list_state = Done
            UI->>UI: destroy_loading_spinner()
            UI->>UI: display_file_list()
        else 错误标记
            UI->>UI: list_state = Error
            UI->>UI: display_message(error, Error)
        end
    end

    alt 看门狗触发（停滞 10 秒）
        UI->>UI: list_state = Timeout
        UI->>UI: display_message(sd_card_error, Error)
    end
```

---

### 文件操作流程（Process 模式）

```mermaid
sequenceDiagram
    participant Op as 操作员
    participant UI as filesScreen
    participant MBX as messageBoxScreen
    participant GCH as GCodeHandlerService
    participant SS as statusScreen

    Op->>UI: 点击文件（mode = Process_file）
    UI->>UI: handleFileUse(entry)
    UI->>UI: pending_job_filename = entry.name
    UI->>MBX: show_confirmation("Launch <file>?")
    MBX-->>Op: 显示对话框

    alt 已确认
        Op->>MBX: 按下 OK
        MBX->>UI: onConfirmJobLaunch()
        UI->>GCH: sendGcode("$SD/Run=<path>/<file>")
        UI->>SS: setInitialState(JobStatus, Control)
        UI->>UI: setRedirectTarget(ESP3DScreenType::status)
        UI-->>SS: 重定向（通过 create() 延时定时器）
    else 已取消
        Op->>MBX: 按下取消
        MBX->>UI: onCancelAction()
        UI->>UI: pending_job_filename.clear()
        UI-->>UI: 返回文件列表（不重新扫描）
    end
```

---

### 重命名流程

```mermaid
sequenceDiagram
    participant Op as 操作者
    participant UI as filesScreen
    participant INP as inputScreen
    participant GCH as GCodeHandlerService

    Op->>UI: 点击文件（模式 = Rename_file）
    UI->>UI: handleFileRename(entry)
    UI->>INP: show_text_input(title, current_name, onFileRenamed)
    INP-->>Op: 显示已预填名称的键盘

    Op->>INP: 编辑名称并确认
    INP->>UI: onFileRenamed(new_name)
    UI->>GCH: sendGcode("$SD/Rename=<old_path>><new_path>")
    UI->>UI: 就地更新 file_entries_（重新排序 + 恢复选择）
    UI->>UI: display_file_list()
```

---

## 关键子系统

### 看门狗定时器

防止 FluidNC 无响应（SD 卡被移除、固件卡死）：

| 参数 | 值 |
|---|---|
| 间隔 | 1 000 ms |
| 停滞阈值 | 连续 10 次静默 tick → `Timeout` |
| 超时时 | 销毁加载动画，显示错误信息，重新显示按钮 |

每当 `total_entries_processed` 增加时，停滞计数器就会重置，因此任何数据流——即使很慢——都能让看门狗保持存活。

---

### 加载动画

在列表进行期间，会在列表容器上叠加一个临时的 `lv_spinner` 部件，并带有状态标签（`"Processing: N"`）。它由 `create_loading_spinner()` 创建，并在 Done / Error / Timeout 转换过程中由 `destroy_loading_spinner()` 销毁。两个部件都使用主题标记（`ESP3D_SPINNER_*`、`ESP3D_ACCENT_ACTIVE_COLOR`）以保持视觉一致性。参见 [UI 样式指南](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md)。

---

### 扩展名过滤器

只有扩展名（不区分大小写）出现在 `extensions` 分号分隔字符串中的文件，才会被添加到 `file_entries_` 中。该值在屏幕创建时从 NVS 设置 `esp3d_files_extensions` 中读取（默认：`"gcode;gco;nc;tap;txt"`）。将其设置为 `"*"` 可完全禁用过滤。

```
extensions = "gcode;gco;nc;tap;txt"
           → ;gcode;gco;nc;tap;txt;   (wrapped with semicolons)
           → matches ";gco;" → accept "part.gco"
           → no match for ";stl;" → reject "model.stl"
```

---

### 宏集成

宏系统由 [`macroManager`](cnc_shared.md) 管理（在各 CNC 固件目标之间共享）。文件屏幕与它的集成方式如下：

```mermaid
flowchart TD
    FC["files_screen.cpp"]
    MM["macroManager\n(macro_manager.cpp / .h)"]
    GFS["GlobalFileSystem\n/macros.ini on flash"]

    FC -->|"isMacro(full_path)"| MM
    FC -->|"toggleMacro(full_path)"| MM
    FC -->|"isDirty()"| MM
    FC -->|"saveToFile() 在模式切换或 Back 时"| MM
    MM -->|"loadFromFile() 在首次使用时"| GFS
    MM -->|"saveToFile() 写入 INI"| GFS
```

- **显示**：标记为宏的文件在列表中显示 `ESP3D_SYMBOL_ROBOT` 而不是 `LV_SYMBOL_FILE`。
- **持久化**：宏列表采用延迟保存——只有在离开宏模式（切换开关离开模式 1）或在存在未保存更改时按下返回（`isDirty() == true`）才会调用 `saveToFile()`。

`macroManager::saveToFile()` 写入的宏 INI 文件格式：
```ini
[macro_0]
path=/jobs/start.gcode
desc=

[macro_1]
path=/jobs/finish.gcode
desc=
```

---

### 重定向目标机制

作业成功启动后，屏幕无法在 LVGL 回调内部销毁自身。相反，它会存储目标屏幕类型并推迟界面切换：

```cpp
void setRedirectTarget(ESP3DScreenType target);  // called from onConfirmJobLaunch()
```

当随后调用 `create()` 时（由屏幕旋转机制触发），它会检测到非 `none` 的重定向目标，触发一个零延迟的一次性 LVGL 定时器来调用 `createScreen(deferred_target)`，并立即返回——防止文件屏幕在目标之上被重新创建。

### 模态对话框之间的状态保留

`prepareForDestruction()` 故意**不会**清空 `file_entries_`。该列表会一直保留在内存中，因此从确认对话框（Confirm / Cancel）返回时会调用 `display_file_list()`，无需重新扫描 SD 卡即可立即重建视图。只有在以下情况下才会丢弃该列表：

1. `start_sd_listing()` 开始新的扫描（Refresh 按钮或目录导航）。
2. 在 `on_firmware_status_update()` 或 `process_listing_line()` 中检测到 SD 错误。

---

## 内存安全

文件屏幕运行在资源极为受限的 ESP32 上。整个流程中应用了多重保护：

| 保护措施 | 位置 | 失败时的动作 |
|---|---|---|
| 空闲堆最小 30 KB（`MIN_FREE_HEAP_BYTES`） | `process_listing_line()`（Collecting 状态） | 停止收集，显示已获取的部分列表 |
| `std::bad_alloc` 捕获块 | 所有 `emplace_back` / `insert` 调用 | 记录错误，停止收集或保持列表不变 |
| `std::nothrow` new | `create()` 中构造 `ListMenuScreen` | 直接返回而不创建屏幕，保留上一个屏幕 |
| `file_entries_modification_in_progress` 标志 | 并发修改检测 | 声明为 `volatile`，防止异步更新交错执行 |

关于更广泛的内存分配策略，请参阅 [ESP32 内存限制指南](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)。

---

## 屏幕生命周期

```mermaid
sequenceDiagram
    participant SYS as UIManager / createScreen()
    participant FS as filesScreen::create()
    participant LMS as ListMenuScreen（LVGL 对象）
    participant LVGL as LVGL 运行时

    SYS->>FS: create()
    FS->>FS: ESP3D_TRANSITION_RESET（清除定时器/标志）
    FS->>FS: 从 NVS 读取 esp3d_files_extensions
    FS->>FS: subscribe(firmware_file_entry)
    FS->>FS: subscribe(firmware_status)
    FS->>LMS: new ListMenuScreen(...)
    LMS-->>FS: 实例
    FS->>LVGL: lv_obj_add_event_cb(LV_EVENT_DELETE, onScreenDestroy)
    FS->>LVGL: lv_obj_add_event_cb(LV_EVENT_SWITCH_PRESSED, switch_event_cb)
    FS->>FS: onScreenCreated() - 决定扫描还是复用
    FS->>FS: start_sd_listing() [延迟 500 毫秒]

    note over FS,LVGL: 屏幕已激活

    SYS->>FS: 返回按钮 → ESP3D_TRANSITION_START
    FS->>FS: prepareForDestruction()
    FS->>FS: stop_watchdog_timer()
    FS->>FS: unsubscribe(firmware_file_entry)
    FS->>FS: unsubscribe(firmware_status)
    LVGL->>FS: LV_EVENT_DELETE → onScreenDestroy()
    FS->>FS: ui_manager.unregisterScreen(files)
    FS->>LMS: delete files_screen_obj_instance
```

### 定时器配对模式

与所有 CNC 屏幕一样，文件屏幕使用标准的双定时器模式，以避免在事件回调中修改 LVGL 对象：

| 定时器 | 用途 |
|---|---|
| `cleanup_timer` | 调用 `prepareForDestruction()`，然后安排 `transition_timer` |
| `transition_timer` | 在 `ESP3D_TRANSITION_SCREEN_DELAY_MS` 之后调用 `createScreen(next_screen_target)` |

有关该模式的完整规范，请参见 [屏幕切换流程](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md)。

---

## 虚拟按钮

| 索引 | 图标 | 按下 | 释放（短按） | 释放（长按） |
|---|---|---|---|---|
| 0 | `ok_b` | — | 确认选择（与点击列表项相同） | — |
| 1 | `refresh_b` | 选择提示音 | 清空列表 + `start_sd_listing()` | — |
| 2 | `back_b` | 返回提示音 | 如有修改则保存宏 → 切换到 `main` 屏幕 | — |

在 SD 列表正在进行时，这三个按钮都是**隐藏**的；列表完成（完成、错误或超时）后会重新**显示**。

---

## FluidNC 命令参考

| 操作 | 发送的命令 | 解析的响应 |
|---|---|---|
| 列出 SD 卡 | `$SD/List` | `[DIR:name]`、`[FILE:name\|SIZE:n]`、`[/sd/…]`、`[MSG:ERR:…]` |
| 启动作业 | `$SD/Run=<full_path>` | 固件状态通过 `firmware_status` 值更新 |
| 删除文件 | `$SD/Delete=<full_path>` | 通过无错误隐式确认 |
| 重命名文件 | `$SD/Rename=<old_path>><new_path>` | 通过无错误隐式确认 |

### 列表输出格式与深度解析

FluidNC 的 `$SD/List` 输出使用 `:` 后的空格数量来表示层级深度。解析规则如下：

- **DIR 条目**：深度 = `:` 后的空格数量
- **FILE 条目**：深度 = （`:` 后的空格数量）− 1

```
[DIR:subdir]                      ← depth 0  (no leading space)
[DIR: child]                      ← depth 1  (one leading space)
[FILE:  file.gco|SIZE:1024]       ← depth 1  (two leading spaces → depth 2-1=1)
[/sd/sd]                          ← end marker
```

解析器将 `target_depth` 设置为目标目录子项的深度。当某一行以比 `target_depth` 更浅的深度到达时，即认为收集已完成。

---

## 组件交互总结

```mermaid
graph LR
    subgraph files_screen_internals["files_screen.cpp 内部实现"]
        FE["FileEntry\n(结构体)"]
        FLS["FileListState\n(状态机)"]
        FAM["FileActionMode\n(开关位置)"]
        WD["看门狗\n(lv_timer 1 s)"]
        SPIN["加载动画\n(lv_spinner + 标签)"]
        EXT["扩展名过滤\n(分号列表)"]
        REDIR["重定向目标\n(延迟导航)"]
    end

    subgraph External_Modules["外部模块"]
        LMS2["ListMenuScreen"]
        MBX2["messageBoxScreen"]
        INP2["inputScreen"]
        MM2["macroManager"]
        GCH2["GCodeHandlerService"]
        VAL2["ESP3DValues 总线"]
        SS2["statusScreen"]
    end

    FLS -->|"显示/隐藏"| SPIN
    FLS -->|"启动/停止"| WD
    FLS -->|"on Done → updateItemList()"| LMS2
    FAM -->|"处理 → 确认"| MBX2
    FAM -->|"重命名 → 文本输入"| INP2
    FAM -->|"宏 → 切换"| MM2
    FAM -->|"删除 → 确认"| MBX2
    VAL2 -->|"onFileEntryUpdate"| FLS
    VAL2 -->|on_firmware_status_update| FLS
    GCH2 -->|任务已启动| REDIR
    REDIR -->|"create() 重定向"| SS2
    EXT -->|将条目筛选到| FE
    FE -->|显示在| LMS2
```

---

## a14 变更

- **修复排序比较器。** `std::sort` 要求严格弱序（`compare(x, x)` 必须为 false）。此前对 Parent / Error / Info 条目提前 `return true` 的做法，在比较两个此类条目时会破坏该要求（未定义行为，可能崩溃）。现在条目先按等级排序：Parent，然后是 Error / Info，然后是文件，最后是目录；Parent / Error / Info 彼此之间等价。
- **列表过程中的错误。** 列出文件时若出现固件错误状态（前缀以不区分大小写的方式检测：处理程序发布 `ERROR:<code>` 或 `Error:…`），则显示已翻译的 `no_sd_card` 消息：此处的错误意味着存储卡缺失或不可读（例如 FluidNC 4.x 的 `sdmmc_card_init failed`、3.x 的 `Failed to mount device`）。此时不读取 `last_error_status`，因为处理程序在其之前发布 `firmware_status`，而它仍保存着上一次的错误。FluidNC 的“无 SD 卡”消息（`sdmmc_card_init failed`、`Failed to mount device`、`SD Card is inaccessible`）会被处理程序忽略（不产生固件错误，不写入历史记录，见 [cnc_fluidnc.md](cnc_fluidnc.md)）；列表功能自身仍会识别 `[MSG:ERR: Failed to mount device]`（`is_error_message()`）。
- 列表行通过 `firmware_file_entry` 到达，这是一个流式值，不会被合并或跳过，由处理程序使用 `set_value_wait()` 设置，因此 115200 波特率下的一批行不再被截断（见 [values.md](values.md)）。
- FluidNC 的列表结束标记接受 `[/sd/ …]`（旧版本）或 `[/sd …]`（近期版本）。

---

## 相关文档

| 主题 | 文档 |
|---|---|
| UI 基础架构与屏幕生命周期 | [UI_Framework_Screens.md](UI_Framework_and_Screens.md) |
| macroManager（共享 CNC 屏幕） | [cnc_shared.md](cnc_shared.md) |
| 换刀屏幕（FluidNC） | [fluidnc_module_change_tool.md](fluidnc_module_change_tool.md) |
| 探测屏幕（FluidNC） | [fluidnc_module_probe.md](fluidnc_module_probe.md) |
| 连接状态组件 | [fluidnc_module_connection_status.md](fluidnc_module_connection_status.md) |
| GCode 主机与流式传输架构 | [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md) |
| 屏幕切换定时器模式 | [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) |
| 主题令牌与 LVGL 样式指南 | [ui_style_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) |
| ESP32 内存限制 | [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) |


## 设计文档（仓库）

- [files_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/files_screen.md)
