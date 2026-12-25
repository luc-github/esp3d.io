---
title: "宏系统"
---

# 宏系统

## 简介

**宏系统**让手持控制器操作者把常用的 GCode 文件注册为只需一键即可触发的快捷方式，称为*宏*。文件被标记为宏之后，就会出现在专用的宏屏幕中，可以在那里运行、重命名、重新排序或移除，而不必每次都浏览完整的文件树。

该模块分为两个协同工作的层：

| 层 | 位置 | 职责 |
|---|---|---|
| `macroManager` 命名空间 | `main/display/cnc/screens/macro_manager.h/.cpp` | 内存中的列表管理 + INI 持久化 |
| `macrosScreen` 命名空间 | `main/display/cnc/screens/macros_screen.cpp` | 基于 `ListMenuScreen` 构建的 LVGL 用户界面 |

这两个层在三个受支持的 CNC 固件目标（FluidNC、grbl、grblHAL）之间共用。

---

## 架构概述

```mermaid
graph TD
    subgraph UI["UI 层（LVGL / Core 1）"]
        FS["filesScreen\n（全部 3 个固件目标）"]
        MS["macrosScreen\n（macros_screen.cpp）"]
    end

    subgraph DataLayer["数据层"]
        MM["macroManager 命名空间\n（macro_manager.cpp）"]
        ME["MacroEntry\n{ full_path, description }"]
        VEC["static vector&lt;MacroEntry&gt;"]
    end

    subgraph Storage["存储（LittleFS）"]
        INI["/fs/macros.ini"]
    end

    subgraph Execution["CNC 执行"]
        GH["esp3dGcodeHandler\n.runMacroFile()"]
    end

    FS -- "toggleMacro(路径)" --> MM
    MS -- "CRUD 查询" --> MM
    MM -- "拥有" --> VEC
    VEC -- "元素类型" --> ME
    MM -- "loadFromFile / saveToFile" --> INI
    MS -- "onConfirmMacroRun" --> GH
```

---

## 组件说明

### `MacroEntry`（数据结构）

定义于 `macro_manager.h`。

```cpp
struct MacroEntry {
    std::string full_path;    // e.g. "/jobs/start.gcode"
    std::string description;  // optional human-readable label
};
```

`full_path` 是规范标识符；`description` 是 UI 显示的内容（为空时回退为文件名）。

---

### `macroManager` 命名空间

从调用者的角度看是无状态的：所有状态都保存在 `macro_manager.cpp` 内部的模块静态变量中。

#### API 分类

**查询函数** —— 只读，可在任何时候安全调用：

| 函数 | 返回值 | 说明 |
|---|---|---|
| `isMacro(path)` | `bool` | 路径在列表中时返回 true |
| `getMacroCount()` | `size_t` | 已注册宏的数量 |
| `getMacroAt(index)` | `const MacroEntry*` | `index` 处的条目，否则为 `nullptr` |
| `getMacroList()` | `const vector<MacroEntry>&` | 完整列表的引用 |

**修改函数** —— 在改变列表时设置 dirty 标志：

| 函数 | 返回值 | 说明 |
|---|---|---|
| `addMacro(path, desc)` | `bool` | 追加；若已存在或列表已满则返回 false |
| `removeMacro(path)` | `bool` | 按路径移除；未找到则返回 false |
| `updateDescription(path, desc)` | `bool` | 就地修改描述 |
| `moveMacro(from, to)` | `bool` | 按索引重新排序 |
| `toggleMacro(path)` | `bool` | 不存在则添加，存在则移除；返回新的宏状态 |
| `clearAllMacros()` | `void` | 清空列表 |

**持久化函数：**

| 函数 | 返回值 | 说明 |
|---|---|---|
| `loadFromFile()` | `bool` | 启动时解析 `/fs/macros.ini`；文件不存在时返回 true |
| `saveToFile()` | `bool` | 写入 INI；未变脏时不执行任何操作 |
| `isDirty()` | `bool` | 内存中的列表与上次保存的内容不一致时返回 true |
| `markClean()` | `void` | 强制清除 dirty 标志（在外部删除文件后使用） |

#### 容量限制

列表最多容纳 `ESP3D_MAX_MACROS` 个条目。超出该限制的添加尝试会返回 `false` 并记录一条错误日志。`loadFromFile()` 在解析过程中也会强制执行相同的上限。

---

### `macrosScreen` 命名空间

使用 `ListMenuScreen` 作为基类实现宏（Macros）屏幕 —— 标题栏 + 可滚动条目列表 + 虚拟按钮行。

通用的屏幕类层次结构参见 [screen_base_infrastructure.md](screen_base_infrastructure.md)，完整的 UI 模块概述参见 [UI_Framework_&_Screens.md](UI_Framework_and_Screens.md)。

#### 屏幕布局

```
┌─────────────────────────────┐
│          MACROS             │  ← title bar
├─────────────────────────────┤
│ 🤖  start.gcode            │
│ 🤖  Home all axes           │  ← scrollable macro list
│ 🤖  Tool change             │
│        ...                  │
├─────────────────────────────┤
│ ▶ Run          (mode badge) │  ← footer / mode indicator
├──────┬──────┬───────────────┤
│  OK  │ CLR  │     BACK      │  ← virtual buttons
└──────┴──────┴───────────────┘
```

#### 操作模式

切换控件（硬件旋转开关，或仅有触摸屏幕的开发板上的底部点击区域）会在四种操作模式之间循环切换屏幕。当前模式显示在底部栏中。

| 状态 | 图标 | 模式 | 按下条目时的行为 |
|---|---|---|---|
| 0 | `LV_SYMBOL_DRIVE` | **运行** | 确认后调用 `esp3dGcodeHandler.runMacroFile()` |
| 1 | `LV_SYMBOL_EDIT` | **编辑描述** | 打开 `inputScreen` 文本编辑器 |
| 2 | `LV_SYMBOL_LOOP` | **重新排序** | 第一次按下选中条目；编码器可将其上移或下移；第二次按下确认 |
| 3 | `LV_SYMBOL_TRASH` | **移除** | 确认后调用 `macroManager::removeMacro()` |

> **注意：** **CLR** 按钮（Button 1）仅在**移除**模式下可见。它会触发“清除所有宏”确认对话框。

#### 虚拟按钮

| 按钮 | 标签 | 动作 |
|---|---|---|
| 0 | OK / 选择 | 在当前模式下激活高亮条目 |
| 1 | CLR | 清除所有宏（仅在移除模式下可见） |
| 2 | BACK | 保存已修改的列表，然后返回主屏幕 |

#### 内部显示条目类型

屏幕将每个宏包装在一个 `MacroDisplayEntry` 中，该对象携带渲染元数据：

```cpp
struct MacroDisplayEntry {
    std::string display_name;  // description if set, else filename
    std::string full_path;     // forwarded to macroManager / gcode handler
    size_t      macro_index;   // index inside macroManager list
    enum class Type : uint8_t { Macro, Info, Error } type;
};
```

`Info` 和 `Error` 行（例如 "No macros" 占位符）通过 `ui_manager.tagListNodeNonSelectable()` 标记为不可选中。

---

## 数据流

### 1 — 从文件浏览器注册宏

```mermaid
sequenceDiagram
    participant User
    participant filesScreen
    participant macroManager

    User->>filesScreen: GCode 文件上的上下文菜单
    filesScreen->>filesScreen: 由 current_path + filename 构建 full_path
    filesScreen->>macroManager: toggleMacro(full_path)
    macroManager-->>filesScreen: is_now_macro（bool）
    Note over macroManager: is_dirty_ 设为 true
    filesScreen->>filesScreen: 刷新可见项
```

`toggleMacro()` 在全部三种 CNC 固件目标的文件界面中的调用方式完全相同 —— 参见 [fluidnc_module_files.md](fluidnc_module_files.md)、[grbl_module_files.md](grbl_module_files.md) 和 [grblhal_module_files.md](grblhal_module_files.md)。列表会在下一次触发 `saveToFile()` 时写入磁盘 —— 即退出 Macros 界面时，或在该界面内发生结构性变更之后。

---

### 2 — 运行宏

```mermaid
sequenceDiagram
    participant User
    participant macrosScreen
    participant messageBoxScreen
    participant GCodeHandler

    User->>macrosScreen: 按 OK（模式 = Run）
    macrosScreen->>messageBoxScreen: show_confirmation(path)
    User->>messageBoxScreen: 是
    messageBoxScreen->>macrosScreen: onConfirmMacroRun()
    macrosScreen->>GCodeHandler: runMacroFile(full_path)
    alt 成功
        GCodeHandler-->>macrosScreen: true
        macrosScreen->>macrosScreen: setRedirectTarget(status)
        Note over macrosScreen: 下一次 create() 调用会重定向到 statusScreen
    else 失败
        GCodeHandler-->>macrosScreen: false
        macrosScreen->>messageBoxScreen: show_error(...)
    end
```

使用重定向机制（`setRedirectTarget`）的原因是：屏幕切换必须始终由定时器回调触发，绝不能从事件处理程序内部执行。当 `messageBoxScreen` 在用户将其关闭后调用 `macrosScreen::create()` 时，该函数会检测到重定向，并安排一个一次性定时器来创建 `statusScreen`。完整的模态模式请参见 [modal_dialog_screens.md](modal_dialog_screens.md)。

---

### 3 — 持久化生命周期

```mermaid
sequenceDiagram
    participant Boot
    participant macroManager
    participant ESP3DConfigFile
    participant LittleFS
    participant macrosScreen
    participant filesScreen

    Boot->>macroManager: loadFromFile()
    macroManager->>LittleFS: 检查 /fs/macros.ini 是否存在
    LittleFS-->>macroManager: 存在
    macroManager->>ESP3DConfigFile: processFile(processMacroEntry cb)
    ESP3DConfigFile-->>macroManager: 节 / 键 / 值三元组
    Note over macroManager: is_dirty_ = false

    filesScreen->>macroManager: toggleMacro(path)
    Note over macroManager: is_dirty_ = true

    macrosScreen->>macroManager: saveToFile()
    macroManager->>LittleFS: fopen /fs/macros.ini "w" + fwrite 各节
    Note over macroManager: is_dirty_ = false
```

---

### 4 — 重新排序流程

```mermaid
stateDiagram-v2
    [*] --> Idle : 界面已创建
    Idle --> Selecting : 切换 → 重排模式
    Selecting --> Moving : 在目标项上按 OK\n（reorder_mode_active = true）
    Moving --> Moving : 旋转编码器\nmoveMacro(cur, cur±1)
    Moving --> Selecting : 再次按 OK\n（确认最终位置）
    Moving --> Idle : 切换改变模式\n（自动退出 + 若有修改则保存）
    Selecting --> Idle : 切换改变模式
    Idle --> [*] : 按下 BACK（若有修改则保存）
```

在重新排序模式下，编码器拦截回调（`encoderInterceptCallback`）的优先级高于列表导航。所选项目的图标会从机器人符号变为 `LV_SYMBOL_LOOP`，从而为操作者提供正在移动某个项目的视觉反馈。

---

## INI 文件格式

持久化文件存储在 LittleFS 分区（挂载于 `/fs`）上的 `/fs/macros.ini`。

```ini
[macro_0]
path=/jobs/init.gcode
desc=

[macro_1]
path=/macros/home_all.nc
desc=Home all axes

[macro_2]
path=/jobs/tool_change.nc
desc=Tool change sequence
```

各节以 `macro_<index>` 命名。`desc` 键可以为空。解析工作由 `ESP3DConfigFile` 完成（见 [config_file.md](config_file.md)），它通过 `processMacroEntry` 静态回调按节累积 `path` 和 `desc` 字段，并在每次遇到新的节边界时向内存中的 vector 追加一个 `MacroEntry`。

---

## 内存安全性考量

在 ESP32 受限的堆上运行时，整个模块都需要显式采用防御性编码。

| 风险 | 缓解措施 |
|---|---|
| `std::vector::emplace_back` 抛出 `std::bad_alloc` | 所有 `emplace_back` 调用都包裹在 `try/catch` 中；保留已部分构建的列表而不是让程序崩溃 |
| `new ListMenuScreen` 分配失败 | 使用 `std::nothrow` 分配；有效性检查保护后续的所有使用 |
| 列表无限增长 | 以 `ESP3D_MAX_MACROS` 为硬上限；在 `addMacro()` 和 `loadFromFile()` 中都有强制限制 |
| 在事件回调中删除 LVGL 对象 | 屏幕遵循基于定时器的销毁模式——对象仅通过 `cleanup_timer_cb` / `transition_timer_cb` 删除，绝不在事件处理函数中直接删除 |
| `saveToFile()` 中的 `std::string` | 节标题使用 `snprintf` 写入固定的 `char[32]` 缓冲区；path/desc 行是 `std::string`，但写入循环在 `fwrite` 失败时立即中断 |

关于适用于本模块的通用堆内存管理指导，参见 [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)。

---

## 集成点

> a14：`macros_screen` 通过 `ui_manager.registerScreen(macros, screen, prepareForDestruction)` 注册，因此全局覆盖层（关键告警）可以将其销毁；见 [ui_core.md](ui_core.md)。

| 模块 | 连接方式 |
|---|---|
| **filesScreen**（FluidNC / grbl / grblHAL） | 从文件上下文菜单调用 `macroManager::toggleMacro()` 来添加/移除宏书签；见 [fluidnc_module_files.md](fluidnc_module_files.md)、[grbl_module_files.md](grbl_module_files.md)、[grblhal_module_files.md](grblhal_module_files.md) |
| **ListMenuScreen / 屏幕基础设施** | `macrosScreen` 构建在 `ListMenuScreen` 之上；见 [screen_base_infrastructure.md](screen_base_infrastructure.md) |
| **inputScreen** | 在编辑模式下由 `macrosScreen` 启动，用于编辑描述；见 [modal_dialog_screens.md](modal_dialog_screens.md) |
| **messageBoxScreen** | 用于运行 / 移除 / 全部清除的确认对话框以及错误报告；见 [modal_dialog_screens.md](modal_dialog_screens.md) |
| **statusScreen** | 宏成功启动后，`macrosScreen` 会重定向到此屏幕；见 [status_screen.md](status_screen.md) |
| **ESP3DConfigFile** | 通过 `processMacroEntry` 回调在 `loadFromFile()` 中驱动 INI 解析；见 [config_file.md](config_file.md) |
| **globalFs** | `saveToFile()` 使用原始的 `fopen` / `fwrite` / `close`；全部清除路径使用 `exists()` / `remove()`；见 [filesystem.md](filesystem.md) |
| **esp3dGcodeHandler** | 面向具体目标的处理器，将宏文件路由到 CNC 固件；见 [gcode_host.md](gcode_host.md) |
| **ESP3DTranslationService** | 所有用户可见的字符串（模式标签、确认信息、错误信息）都通过 `esp3dTranslationService.translate()` 获取；见 [translations.md](translations.md) |

## LVGL 线程说明

宏系统完全运行在 **Core 1** 上的 LVGL 任务中。所有对 `macroManager` 函数的调用都源自 UI 事件处理程序，因此是单线程的；`macro_list_` 向量不需要互斥锁。

`loadFromFile()` 在系统启动期间、LVGL 任务接管之前只被调用一次，因此在该时点是安全的。

`saveToFile()` 始终由 LVGL 回调（按钮释放、模式切换）触发——始终在 Core 1 上。

关于更广泛的 LVGL 线程模型以及 Core 0 / Core 1 的划分，请参见 [UI_Framework_&_Screens.md](UI_Framework_and_Screens.md)。


## 设计文档（仓库）

- [macros_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/macros_screen.md)
