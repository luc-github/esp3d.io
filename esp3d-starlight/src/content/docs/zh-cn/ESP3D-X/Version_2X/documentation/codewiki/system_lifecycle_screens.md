---
title: "系统生命周期屏幕"
---

# 系统生命周期屏幕

## 简介

**系统生命周期屏幕**模块包含两个在固件运行周期两端起衔接作用的屏幕：首次启动时立即显示的**启动画面（splash screen）**，以及每当从 SD 卡应用固件、资源或配置更新时显示的**更新屏幕**。这两个屏幕都位于常规 CNC 工作流导航树之外——它们由启动序列无条件进入，并且只有在一次性任务完成后才会退出（转入主界面，或重启）。

**源文件：**
- `main/display/screens/splash_screen.cpp`
- `main/display/screens/update_screen.cpp`

---

## 在整体启动序列中的角色

这两个屏幕分别占据设备生命周期中互不重叠的阶段：

```mermaid
sequenceDiagram
    participant Boot as ESP3DX::begin()
    participant Update as ESP3DUpdateService
    participant UI as tft_ui_task（核心 1）
    participant Splash as splashScreen
    participant UpdateScr as updateScreen
    participant Main as main_screen / status_screen

    Boot->>Update: detect() - 扫描 SD 卡中的固件/配置/资源文件
    alt 发现待处理的更新
        Boot->>UI: createScreen(ESP3DScreenType::update)
        UI->>UpdateScr: updateScreen::create()
        Boot->>Update: executeXxxUpdate(updateCallbackWithDisplay)
        Update-->>UpdateScr: updateCallbackWithDisplay(percent, status)
        UpdateScr-->>UI: esp3dXValues.set_value(update_progress / update_status)
        UpdateScr-->>UI: onUpdateValueChange() - 刷新进度条
        alt 成功
            UpdateScr->>UI: showSuccess() - notifyUpdateCompletionRendered()
            Boot->>Boot: waitUpdateCompletionRendered() - esp_restart()
        else 失败
            UpdateScr->>UI: showError() - 显示 OK 按钮
            UI-->>Boot: 用户点击 OK - esp_restart()
        end
    else 无更新
        Boot->>UI: createScreen(ESP3DScreenType::splash)
        UI->>Splash: splashScreen::create()
        Splash->>Splash: 加载宏，启动 1500 毫秒定时器
        Splash->>Main: createScreen(ESP3DScreenType::main)
    end
```

---

## 模块架构

```mermaid
graph TD
    subgraph system_lifecycle_screens["system_lifecycle_screens（本模块）"]
        SS[splashScreen\nsplash_screen.cpp]
        US[updateScreen\nupdate_screen.cpp]
    end

    subgraph ui_core["UI 核心（参见 ui_core.md）"]
        XUI[ESP3DXUi\nesp3dXui]
        UIM[UIManager\nui_manager]
        GS[GenericScreen]
    end

    subgraph common_screens["常用界面（参见 common_screens.md）"]
        VB[VirtualButtonsComponent]
    end

    subgraph core_platform["核心平台（参见 core_platform.md）"]
        VAL[ESP3DValues\nesp3dXValues]
        SET[ESP3DSettings\nesp3dXsettings]
        TR[ESP3DTranslationService\nesp3dTranslationService]
    end

    subgraph storage["存储与更新（参见 storage_and_configuration.md）"]
        UPD[ESP3DUpdateService\nesp3dUpdateService]
        MM[macroManager]
    end

    SS -->|set_current_screen| XUI
    SS -->|loadFromFile| MM
    SS -->|readByte macros_enabled| SET
    SS -->|lv_timer_create createScreen| GS

    US -->|new GenericScreen| GS
    US -->|getVirtualButtons| VB
    US -->|subscribe / unsubscribe| VAL
    US -->|set_value update_progress| VAL
    US -->|getPendingUpdate / getStatus| UPD
    US -->|updateCallbackWithDisplay| UPD
    US -->|translate| TR
    US -->|registerScreen / unregisterScreen| UIM
    US -->|waitUpdateCompletionRendered| XUI
    US -->|applyLabelStyle| UIM
```

---

## 启动画面

### 用途

启动画面是用户上电后看到的第一个屏幕。它的目标是：

1. 在后台初始化完成期间，提供一个带有品牌标识的“加载”时刻。
2. 在徽标显示期间，从 SD/Flash 文件加载宏列表（`macroManager::loadFromFile`）。
3. 自动过渡到主操作屏幕。

### 配置

| 符号 | 作用 |
|---|---|
| `ESP3D_SPLASH_DELAY` | 若为 `0`，则**完全跳过**启动画面 —— `create()` 会立即调用 `createScreen(NEXT_SCREEN)` 并返回。否则徽标会显示约 1 500 ms。 |
| `ESP3D_STARTING_SOUND` | 屏幕创建成功时发出的宏；触发蜂鸣器的启动旋律。 |
| `ESP3DSettingIndex::esp3d_macros_enabled` | NVS 字节。若已设置，则会在启动画面延时期间调用 `macroManager::loadFromFile()`。 |

### 屏幕布局

```
┌─────────────────────────────────────┐
│                                     │
│                                     │
│           ┌───────────┐             │
│           │  [LOGO]   │  (centered) │
│           └───────────┘             │
│                                     │
│  Black background, no scrollbar     │
└─────────────────────────────────────┘
```

logo 图片（`logo`）在运行时从 `ui_resources` 分区读取。它的旋转角度通过 `ui_manager.getOrientationAngle()` 与当前显示方向对齐，做法是将 LVGL 的 `transform_angle` / `transform_pivot` 样式直接应用到图片控件上——这样可以避免旋转整个屏幕对象。

### 创建流程

```mermaid
flowchart TD
    A([splashScreen::create]) --> B{ESP3D_SPLASH_DELAY == 0?}
    B -- 是 --> C[createScreen NEXT_SCREEN\nimmediate jump to main]
    B -- 否 --> D[lv_obj_create screen\nlv_screen_load]
    D --> E{上一个屏幕有效？}
    E -- 是 --> F[lv_obj_del previous screen\nvTaskDelay 50 ms]
    E -- 否 --> G[Set black bg\nScrollbar off]
    F --> G
    G --> H[lv_image_create img\nset_src logo\nalign CENTER]
    H --> I[读取方向角\n设置 transform_pivot_x/y\n设置 transform_angle]
    I --> J[set_current_screen splash\nESP3D_STARTING_SOUND]
    J --> K{macros_enabled?}
    K -- 是 --> L[macroManager::loadFromFile]
    K -- 否 --> M[lv_timer_create 1500 毫秒]
    L --> M
    M --> N([启动画面可见 - 等待定时器])
    N --> O[定时器触发：lv_timer_delete\ncreateScreen NEXT_SCREEN]
```

### 生命周期回调

| 回调 | 触发条件 | 动作 |
|---|---|---|
| `onDestroy` | 屏幕对象上的 `LV_EVENT_DELETE` | 记录堆剩余大小；在调试版本中调用 `ui_manager.debugPrintAllInstances()`。**不会**执行任何资源清理——该屏幕没有创建任何订阅或堆内存分配。 |

### 定时器安全

该模块防止定时器被重入创建：

```cpp
if (transition_timer) {
    lv_timer_delete(transition_timer);
    transition_timer = nullptr;
}
```

定时器回调是一个 lambda，它在调用 `createScreen` 之前先删除自身（`lv_timer_delete(transition_timer)`），从而避免 `create()` 意外被再次调用时出现释放后使用（use-after-free）问题。

---

## 更新屏幕

### 用途

更新屏幕负责处理所有由 SD 卡触发的更新类型的视觉反馈：

| 更新类型 | `ESP3DUpdateType` | 标题翻译键 |
|---|---|---|
| 固件二进制文件 | `firmware` | `ESP3DLabel::firmware_update` |
| UI 资源分区 | `resources` | `ESP3DLabel::resources_update` |
| 资源补丁 | `resource_patches` | `ESP3DLabel::resources_update` |
| 主题颜色 | `theme_colors` | `ESP3DLabel::resources_update` |
| UI 声音（`/esp3dsound.ini`、a14） | `sounds` | `ESP3DLabel::resources_update` |
| 配置 INI | *（其他所有）* | `ESP3DLabel::settings_update` |

受编译期特性标志 `ESP3D_UPDATE_FEATURE` 保护。

### 屏幕布局

```
┌──────────────────────────────────────┐
│  [Title: "Firmware Update" / ...]    │  ← title_label (montserrat_14)
│                                      │
│  ┌────────────────────────────────┐  │
│  │░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░│  │  ← progress_bar (animated)
│  └────────────────────────────────┘  │
│                  42%                 │  ← percent_label
│                                      │
│          Please wait…                │  ← status_label
│       (or error / success msg)       │
│                                      │
│  [     ]  [    OK    ]  [     ]      │  ← VirtualButtonsComponent
│   hidden   (error only)   hidden     │
└──────────────────────────────────────┘
```

此屏幕中的所有字体引用都被强制指定为 `lv_font_montserrat_14` —— 一个直接编译进固件二进制文件中的字体 —— 而不是从 `ui_resources` 分区加载的自定义 XIP 字体。这是有意为之的：在屏幕处于活动状态时，**资源更新**会擦除并重写该分区，从而使 XIP 字体指针变得不安全。同样出于这个原因，OK 按钮图片也使用了静态编译的 `ok_b_static` 符号。

### 状态机

```mermaid
stateDiagram-v2
    [*] --> Created : updateScreen.create()

    Created --> InProgress : updateCallbackWithDisplay(pct, status)

    InProgress --> InProgress : "progress callback\nonUpdateValueChange()\nrefresh bar + percent label"

    InProgress --> Success : "ESP3DUpdateStatus.success\ncompletion_handled = true"
    InProgress --> Failed : "ESP3DUpdateStatus.failed\ncompletion_handled = true"

    Success --> Rebooting : "showSuccess()\nESP3D_SUCCESS_SOUND\nservice calls esp_restart()"
    Rebooting --> [*]

    Failed --> WaitingUser : "showError()\nstatus label red\nESP3D_ERROR_BEEP\nOK button revealed"
    WaitingUser --> Rebooting : "user taps OK\nonOkButtonRelease()\nesp_restart()"
```

### 进度回调链

外部调用方（`ESP3DUpdateService`，运行在 Core 0 / 启动任务上）通过 `updateCallbackWithDisplay` 上报进度。更新屏幕从不直接从 Core 0 操作 LVGL 对象 —— 所有变更都通过 `ESP3DValues` 队列传递，并由 Core 1 上的 LVGL 任务执行。

```mermaid
sequenceDiagram
    participant Svc as ESP3DUpdateService（核心 0）
    participant CB as updateCallbackWithDisplay（核心 0）
    participant Val as ESP3DValues（线程安全队列）
    participant LVGL as LVGL 任务（核心 1）
    participant Bar as progress_bar / percent_label / status_label

    Svc->>CB: updateCallbackWithDisplay(42, "writing...")
    CB->>Val: set_value(update_progress, "42")
    CB->>Val: set_value(update_status, "writing...")
    Note over Val: 更新已安全地进入队列
    LVGL->>Val: 在 UI 循环中调用 esp3dXValues.handle()
    Val-->>LVGL: onUpdateValueChange(update_progress, "42")
    LVGL->>Bar: lv_bar_set_value(42, LV_ANIM_ON)
    LVGL->>Bar: lv_label_set_text("42%")
    LVGL->>LVGL: checkCompletionState()
    Note over LVGL: completion_handled guards\nagainst duplicate calls
```

### 启动序列同步

`ESP3DXUi` 提供了两个基于信号量的方法，用于协调启动任务与 LVGL 任务：

| 方法 | 发出信号时机 | 消费者 |
|---|---|---|
| `waitFirstFrameRendered(timeout_ms)` | 屏幕创建后的第一次 LVGL 渲染 | 启动任务在调用 `executeXxxUpdate()` 之前等待，以确保屏幕已可见 |
| `waitUpdateCompletionRendered(timeout_ms)` | 在 `isCompletionHandled()` 为 `true` 且最终状态已绘制之后 | 启动任务在调用 `esp_restart()` 之前等待，以确保用户能看到结果 |

`isCompletionHandled()` 是公开的判定函数，LVGL 任务在渲染周期之间轮询它，以决定何时调用 `notifyUpdateCompletionRendered()`。

### 生命周期回调

| 回调 | 触发条件 | 动作 |
|---|---|---|
| `onScreenDestroy` | 屏幕对象上的 `LV_EVENT_DELETE` | 取消订阅 `update_progress` 和 `update_status`；调用 `ui_manager.unregisterScreen`；删除 `GenericScreen` 实例；将所有控件指针置空。 |
| `onOkButtonPress` | 虚拟按钮按下（索引 1，中间） | 播放 `ESP3D_SELECTION_BEEP`。 |
| `onOkButtonRelease` | 虚拟按钮释放（索引 1，中间） | `esp_hal::wait(100)`，然后 `esp_restart()`。 |

### 资源管理说明

- `GenericScreen` 实例使用 `new (std::nothrow)` 在堆上分配，以避免分配失败时中止程序；代码会检查该指针并优雅返回，而不是抛出异常。
- `completion_handled` 在每次 `create()` 调用开始时被重置为 `false`，确保即使屏幕被重新创建，该标志也是正确的。
- 全部四个控件指针（`progress_bar`、`status_label`、`title_label`、`percent_label`）都会在 `onScreenDestroy` 中、`GenericScreen` 析构函数运行之前被显式置空，防止任何残留的值回调使用失效指针。

## 依赖关系图

| 依赖项 | 模块 | 用途 |
|---|---|---|
| `GenericScreen` | [common_screens](common_screens.md) | 屏幕容器 + 虚拟按钮条 |
| `VirtualButtonsComponent` | [common_screens](common_screens.md) | 三按钮底栏；中间按钮动态显示/隐藏 |
| `UIManager` / `ui_manager` | [ui_core](ui_core.md) | 屏幕注册、样式应用、方向角度 |
| `ESP3DXUi` / `esp3dXui` | [ui_core](ui_core.md) | 当前屏幕跟踪；启动序列信号量 |
| `ESP3DValues` / `esp3dXValues` | [core_platform](Core_Platform_and_Infrastructure.md) | 线程安全的值总线，把 Core 0 的进度更新桥接到 Core 1 的 LVGL 变更 |
| `ESP3DSettings` / `esp3dXsettings` | [core_platform](Core_Platform_and_Infrastructure.md) | 读取 `esp3d_macros_enabled` 的 NVS 字节 |
| `ESP3DTranslationService` | [core_platform](Core_Platform_and_Infrastructure.md) | 所有用户可见字符串在运行时翻译 |
| `ESP3DUpdateService` / `esp3dUpdateService` | [storage_and_configuration](Storage_and_Configuration.md) | 查询更新类型/状态；接收 `updateCallbackWithDisplay` 作为进度钩子 |
| `macroManager` | [cnc_shared](cnc_shared.md) | 在启动画面延时期间从文件加载宏列表 |
| `esp3d_log` / `esp3d_log_e` | [core_platform](Core_Platform_and_Infrastructure.md) | 两个屏幕全程的堆内存与状态日志 |

---

## 设计决策

### 为什么启动画面不使用 `GenericScreen`

启动画面没有按钮条、没有容器，也不订阅任何值系统。使用 `GenericScreen` 会在启动初期堆内存压力最大的那段短暂窗口中带来不必要的内存开销。直接使用 `lv_obj_create(NULL)` 创建的原始屏幕就足够了，不会产生额外的内存分配。

### 为什么更新界面使用固件内置的字体和图片

在**资源分区更新**过程中，`ui_resources` 闪存分区会在更新界面显示期间被擦除并重写。任何指向该分区的指针（XIP 字体、来自 `esp3d_resources.cpp` 的图像描述符）所引用的内存正在被修改，这会导致数据损坏或闪存缓存一致性故障。更新界面是本项目中唯一满足以下条件的屏幕：

- 用硬编码的 `lv_font_montserrat_14` 引用重写 `ui_manager.applyLabelStyle()`（该字体已编译进固件 ELF）。
- 使用静态编译的 `ok_b_static` 图像符号（在构建时生成到 `res_320_240/ok_b_static.c` 或 `res_480_320/ok_b_static.c`）。

关于 `ui_resources` 分区的二进制格式与更新机制，参见 `docs/ui_resources/development.md`。

### 为什么进度更新通过 `ESP3DValues` 进行

更新在 Core 0（启动任务）上执行，而所有 LVGL 对象变更都必须在 Core 1（LVGL 任务）上进行，以符合 LVGL 的单线程约束。通过 `ESP3DValues` 投递值提供了一个线程安全的 FIFO，由 LVGL 任务循环中的 `esp3dXValues.handle()` 消费，从而在屏幕自身代码中无需任何显式互斥锁或 `xTaskNotify`。关于更广泛的 LVGL 线程模型，参见 `docs/architecture/screens_architecture.md`。

### 完成状态守卫（`completion_handled`）

`checkCompletionState()` 会在每一次 `onUpdateValueChange` 调用时被执行。如果没有 `completion_handled` 守卫，在接近 100 % 时出现的密集进度回调（随后还有一个收尾的状态更新）可能会多次调用 `showSuccess()` 或 `showError()`，从而破坏控件状态或触发两次 `esp_restart()`。


## 设计文档（代码仓库）

- [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)
