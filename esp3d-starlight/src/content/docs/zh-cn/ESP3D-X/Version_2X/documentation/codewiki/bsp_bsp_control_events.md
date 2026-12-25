---
title: "BSP 控制事件"
---

# BSP 控制事件

## 概述

**BSP 控制事件**模块定义了统一的事件类型系统，供所有板级硬件输入驱动与 LVGL 界面层通信时使用。它提供了一套共享的"词汇"——类型、事件结构和自定义事件 ID——将物理硬件控制部件（按键、编码器、开关、电位器、触摸）与 LVGL 屏幕事件处理器连接起来。每个带有物理输入且受支持的开发板，都会在其 BSP 组件中包含该模块的一份独立副本。

`pibot_pendant_v1_0` 开发板还额外包含 `esp3d_snapshot.h`，这是一个配套的头文件，用于在屏幕快照期间跟踪显示画面的帧捕获状态。

---

## 模块架构

```mermaid
graph TD
    subgraph BSP["BSP 层（按板划分）"]
        CT["control_types.h<br/><i>control_family_t 枚举</i><br/><i>自定义事件声明</i>"]
        CTIMPL["control_types.c<br/><i>control_events_init()</i>"]
        CE["control_event.h<br/><i>control_event_t 结构体</i>"]
        SNAP["esp3d_snapshot.h<br/><i>snapshot_state_t</i><br/>（仅 pibot_pendant_v1_0）"]
    end

    subgraph PHYS["物理输入驱动"]
        BTN["phy_buttons"]
        ENC["phy_encoder"]
        SW["phy_switch"]
        POT["phy_potentiometer"]
        TCH["touch_*"]
    end

    subgraph BINIT["开发板初始化（board_init.c）"]
        BCB["button_read_cb()"]
        ECB["encoder_read_cb()"]
        SCB["switch_read_cb()"]
        PCB["potentiometer_read_cb()"]
        TKCB["touch_read_cb()"]
        FLUSH["lvgl_flush_cb()"]
    end

    subgraph LVGL["LVGL 事件系统"]
        REG["lv_event_register_id()"]
        SEND["lv_obj_send_event()"]
        SCR["活动屏幕对象"]
    end

    CT --> CE
    CT --> CTIMPL
    CTIMPL -->|"在运行时注册"| REG
    REG -->|"为…分配 ID"| LV_EVT["LV_EVENT_SWITCH_PRESSED<br/>LV_EVENT_SWITCH_RELEASED<br/>LV_EVENT_POTENTIOMETER_CHANGED"]

    PHYS --> BINIT
    CE --> BCB
    CE --> ECB
    CE --> SCB
    CE --> PCB

    BCB -->|"LV_EVENT_PRESSED/RELEASED + control_event_t"| SEND
    ECB -->|"LV_EVENT_KEY + control_event_t"| SEND
    SCB -->|"LV_EVENT_SWITCH_PRESSED/RELEASED + control_event_t"| SEND
    PCB -->|"LV_EVENT_POTENTIOMETER_CHANGED + control_event_t"| SEND
    TKCB -->|"LV_INDEV_STATE_PRESSED/RELEASED"| LVGL

    SEND --> SCR

    SNAP -->|"由…使用"| FLUSH

    style SNAP fill:#ffe0b2,stroke:#e65100
    style LV_EVT fill:#e8f5e9,stroke:#2e7d32
```

---

## 文件

| 文件 | 开发板范围 | 用途 |
|---|---|---|
| `boards/*/components/bsp/control_types.h` | 所有带输入的开发板 | `control_family_t` 枚举 + 自定义事件的 extern 声明 |
| `boards/*/components/bsp/control_types.c` | 所有带输入的开发板 | `control_events_init()` 实现 |
| `boards/*/components/bsp/control_event.h` | 所有带输入的开发板 | `control_event_t` 结构体定义 |
| `boards/pibot_pendant_v1_0/components/bsp/esp3d_snapshot.h` | 仅 PiBot Pendant V1.0 | 用于显示帧捕获的 `snapshot_state_t` |

该模块在每个开发板上各有一份副本（不在各开发板之间共享）。所有开发板的内容完全相同；开发板标识仅体现在文件头部注释中。

---

## 开发板覆盖范围

| 开发板 | control_event.h | control_types.c | esp3d_snapshot.h |
|---|:---:|:---:|:---:|
| `pibot_pendant_v1_0` | ✓ | ✓ | ✓ |
| `esp32s3_8048s070c` | ✓ | ✓ | — |
| `esp32s3_hmi43v3` | ✓ | ✓ | — |
| `esp32s3_zx3d50ce02s_usrc_4832` | ✓ | ✓ | — |
| `esp32s3_bzm_tft35_gt911` | ✓ | ✓ | — |
| `esp32s3_4827s043c` | ✓ | ✓ | — |
| `esp32s3_8048s043c` | ✓ | ✓ | — |
| `esp32s3_8048s050c` | ✓ | ✓ | — |
| `esp32s3_8048_touch_lcd_7` | ✓ | ✓ | — |
| `esp32_2432s028r` | ✓ | ✓ | — |
| `esp32_3248s035c` | ✓ | ✓ | — |
| `esp32_3248s035r` | ✓ | ✓ | — |
| `dlc32_max_lcd` | ✓ | — | — |
| `fysetc_wifi_pro` | — | — | — |

---

## 类型参考

### `control_family_t` — 输入设备家族分类器

定义于 `control_types.h`。用于标识产生某个控制事件的硬件家族。

```c
typedef enum {
    CONTROL_FAMILY_BUTTONS      = 0, // Physical push buttons
    CONTROL_FAMILY_SWITCH,           // Multi-position rotary/toggle switch
    CONTROL_FAMILY_TOUCH,            // Touchscreen (reserved, future use)
    CONTROL_FAMILY_ENCODER,          // Incremental rotary encoder
    CONTROL_FAMILY_POTENTIOMETER     // Analog potentiometer
} control_family_t;
```

| 值 | 数值 | 说明 |
|---|---|---|
| `CONTROL_FAMILY_BUTTONS` | 0 | 物理按键（PiBot Pendant 上最多 3 个） |
| `CONTROL_FAMILY_SWITCH` | 1 | 4 档位旋转/拨动开关 |
| `CONTROL_FAMILY_TOUCH` | 2 | 触摸屏（为将来扩展预留） |
| `CONTROL_FAMILY_ENCODER` | 3 | 带方向和步数的增量式旋转编码器 |
| `CONTROL_FAMILY_POTENTIOMETER` | 4 | 映射到 0–100 范围的模拟电位器 |

---

### `control_event_t` — 统一控制事件载荷

定义于 `control_event.h`。它作为每个由控制控件产生的 LVGL 事件的 `user_data` 指针传递。屏幕在其事件回调中接收该结构体，以确定是哪个控件被触发、控件的类型以及对应的值。

```c
typedef struct {
    lv_indev_t       *indev;          // LVGL input device handle
    uint32_t          btn_id;         // Index of the button/position within its family
    lv_indev_type_t   type;           // LVGL indev type (BUTTON, ENCODER, POINTER…)
    control_family_t  family_id;      // Hardware family (see control_family_t)
    int32_t           steps;          // Encoder: ±1 per click; 0 for non-encoder inputs
    uint32_t          press_duration; // Duration of press in milliseconds (0 if not applicable)
} control_event_t;
```

| 字段 | 类型 | 说明 |
|---|---|---|
| `indev` | `lv_indev_t *` | 生成该事件的 LVGL 输入设备句柄。在读取回调时设置。 |
| `btn_id` | `uint32_t` | 从 0 开始的索引，标识该系列中触发的按钮/位置。 |
| `type` | `lv_indev_type_t` | LVGL 原生 indev 类型（`LV_INDEV_TYPE_BUTTON`、`LV_INDEV_TYPE_ENCODER`、`LV_INDEV_TYPE_POINTER`）。 |
| `family_id` | `control_family_t` | 语义系列；使屏幕可以按硬件类型分支处理，而无需仅检查 `type`。 |
| `steps` | `int32_t` | 编码器步进的方向与幅度（每个事件归一化为 ±1）。所有其他输入系列均为 `0`。 |
| `press_duration` | `uint32_t` | 按钮在释放前按下的时长（毫秒）。仅在 `RELEASED` 事件时计算；`PRESSED` 时为 `0`。 |

---

### 自定义 LVGL 事件代码

在 `control_types.h` 中以 `extern` 声明，并在 `control_types.c` 中定义并注册。这些事件代码扩展了 LVGL 内置的事件集合，使开关和电位器事件不会与 LVGL 原生的控件事件处理发生冲突。

| 全局变量 | 类型 | 含义 |
|---|---|---|
| `LV_EVENT_SWITCH_PRESSED` | `lv_event_code_t` | 4 档开关移动到新位置 |
| `LV_EVENT_SWITCH_RELEASED` | `lv_event_code_t` | 4 档开关从其位置释放 |
| `LV_EVENT_POTENTIOMETER_CHANGED` | `lv_event_code_t` | 电位器值的变化超过配置的阈值 |

这三者在文件作用域内均初始化为 `LV_EVENT_ALL`（无效哨兵值），只有在调用 `control_events_init()` 之后才会获得有效的运行时 ID。

---

### `control_events_init()` — 自定义事件注册

```c
void control_events_init(void);
```

向 LVGL 的事件 ID 分配器注册三个自定义事件码。**必须在 `lv_init()` 之后、任何输入回调触发之前调用。** 实际上，`board_init()` 会在 LVGL 初始化之后、输入设备注册之前，于 LVGL 设置阶段调用它。

```c
void control_events_init(void)
{
    LV_EVENT_SWITCH_PRESSED        = (lv_event_code_t)lv_event_register_id();
    LV_EVENT_SWITCH_RELEASED       = (lv_event_code_t)lv_event_register_id();
    LV_EVENT_POTENTIOMETER_CHANGED = (lv_event_code_t)lv_event_register_id();
}
```

---

### `snapshot_state_t` — 显示帧捕获状态（PiBot Pendant V1.0）

定义于 `esp3d_snapshot.h`，并由 `#if ESP3D_SNAPSHOT_FEATURE` 条件编译控制。全局实例 `g_snapshot` 在 `lvgl_flush_cb()` 内被访问，用于在 LVGL 渲染周期中拦截像素数据并将其写入文件。

```c
typedef struct {
    FILE                *file;              // Open output file
    volatile bool        error;             // Write error flag
    uint32_t             expected_pixels;   // Total pixels expected for one frame
    volatile uint32_t    captured_pixels;   // Pixels written so far (updated atomically)
    SemaphoreHandle_t    mutex;             // FreeRTOS mutex for concurrent access
    volatile bool        initialized;       // System initialised flag
    volatile bool        ongoing;           // Snapshot capture in progress
} snapshot_state_t;

extern snapshot_state_t g_snapshot;
```

| 字段 | 访问方式 | 用途 |
|---|---|---|
| `file` | 由 `mutex` 保护 | 原始像素数据的目标 |
| `error` | `volatile` | 在 `fwrite` 失败时设置；停止后续写入 |
| `expected_pixels` | 捕获期间只读 | 帧完成阈值 |
| `captured_pixels` | `volatile`，在 flush 回调中更新 | 进度计数器；当 ≥ `expected_pixels` 时捕获结束 |
| `mutex` | `xSemaphoreTake(mutex, 0)`（非阻塞） | 防止 flush 回调（核心 1 的 LVGL 任务）与快照控制器之间的竞争 |
| `initialized` | 只设置一次 | 防止在首次读取前使用 |
| `ongoing` | `volatile` | 启用捕获的单一标志；完成或出错时清除 |

> ⚠️ 该互斥量在 `lvgl_flush_cb()` 内以**零超时**（`xSemaphoreTake(mutex, 0)`）方式获取，以避免阻塞 LVGL 渲染管线。如果在 flush 时互斥量被快照控制器持有，则 flush 周期正常完成，但不写入该区域的快照数据。

---

## 数据流

### 控制事件生命周期

```mermaid
sequenceDiagram
    participant HW as 硬件驱动<br/>（phy_buttons / phy_switch / phy_encoder / phy_potentiometer）
    participant CB as LVGL 读取回调<br/>（button_read_cb / switch_read_cb / …）
    participant LVGL as LVGL 任务（核心 1）
    participant SCR as 活动屏幕

    LVGL->>CB: 轮询 indev（每个 LVGL tick）
    CB->>HW: 读取硬件状态
    HW-->>CB: 状态 / 值
    alt 状态发生变化
        CB->>CB: 填充 control_event_t
        CB->>LVGL: lv_obj_send_event(screen, event_code, &evt)
        LVGL->>SCR: 分发携带 control_event_t 负载的事件
        SCR->>SCR: 处理（根据 family_id / btn_id / steps 分支）
    else 无变化
        CB-->>LVGL: data->state = RELEASED（空操作）
    end
```

### 各输入族的事件代码映射

| 硬件 | 读取回调 | LVGL 事件代码 | `family_id` | 使用的主要字段 |
|---|---|---|---|---|
| 按键 | `button_read_cb` | `LV_EVENT_PRESSED` / `LV_EVENT_RELEASED` | `CONTROL_FAMILY_BUTTONS` | `btn_id`（0–2）、`press_duration` |
| 旋转编码器 | `encoder_read_cb` | `LV_EVENT_KEY` | `CONTROL_FAMILY_ENCODER` | `steps`（每次事件 ±1） |
| 四档开关 | `switch_read_cb` | `LV_EVENT_SWITCH_PRESSED` / `LV_EVENT_SWITCH_RELEASED` | `CONTROL_FAMILY_SWITCH` | `btn_id`（0–3） |
| 电位器 | `potentiometer_read_cb` | `LV_EVENT_POTENTIOMETER_CHANGED` | `CONTROL_FAMILY_POTENTIOMETER` | `steps`（映射为 0–100 的值） |
| 触摸 | `touch_read_cb` | LVGL 原生指针事件 | — | 仅 LVGL 坐标；无 `control_event_t` |

---

### 快照帧捕获流程（PiBot Pendant V1.0）

```mermaid
sequenceDiagram
    participant CTRL as 快照控制器
    participant FLUSH as lvgl_flush_cb()<br/>（核心 1）
    participant FILE as SD 文件

    CTRL->>CTRL: 设置 g_snapshot.ongoing = true
    CTRL->>CTRL: 打开 FILE，设置 expected_pixels

    loop 每次 LVGL 渲染刷新
        FLUSH->>FLUSH: 检查 g_snapshot.ongoing
        FLUSH->>FLUSH: xSemaphoreTake(mutex, 0)
        alt 已获取互斥锁
            FLUSH->>FILE: fwrite(px_map, chunk by chunk, 120 B max)
            FLUSH->>FLUSH: captured_pixels += area_pixels
            alt captured_pixels >= expected_pixels
                FLUSH->>FLUSH: ongoing = false（捕获完成）
            end
            FLUSH->>FLUSH: xSemaphoreGive(mutex)
        else 互斥锁忙
            FLUSH->>FLUSH: 跳过写入，继续渲染
        end
        FLUSH->>FLUSH: 正常位图推送到 LCD 面板
    end
```

---

## 初始化时序

```mermaid
flowchart TD
    A["调用了 board_init()"] --> B["lv_init()"]
    B --> C["control_events_init()"]
    C --> D["已分配 LV_EVENT_SWITCH_PRESSED\n已分配 LV_EVENT_SWITCH_RELEASED\n已分配 LV_EVENT_POTENTIOMETER_CHANGED"]
    D --> E["init_lvgl()\n注册显示与输入设备"]
    E --> F["LVGL 任务启动（核心 1）"]
    F --> G["每个 tick 轮询输入回调"]
    G --> H["填充 control_event_t 并分发\n至当前活动屏幕"]

    style C fill:#e3f2fd,stroke:#1565c0
    style D fill:#e8f5e9,stroke:#2e7d32
```

> ⚠️ **关键约束：** `control_events_init()` 必须在 `lv_init()` **之后**、且在注册任何输入设备**之前**调用。若在 `lv_init()` 之前调用，`lv_event_register_id()` 将返回无效编码；若在 indev 注册之后调用，则可能导致事件在编码生效之前就被触发。

---

## 屏幕侧事件处理模式

屏幕通过 LVGL 事件系统接收 `control_event_t *`。活动屏幕上的事件处理器的标准模式如下：

```c
// Example: handling inputs on the active screen
static void my_screen_event_cb(lv_event_t *e)
{
    lv_event_code_t code = lv_event_get_code(e);
    control_event_t *ctrl = (control_event_t *)lv_event_get_param(e);

    if (code == LV_EVENT_PRESSED && ctrl != NULL) {
        if (ctrl->family_id == CONTROL_FAMILY_BUTTONS) {
            switch (ctrl->btn_id) {
                case 0: /* Button 0 pressed */ break;
                case 1: /* Button 1 pressed */ break;
                case 2: /* Button 2 pressed */ break;
            }
        }
    }

    if (code == LV_EVENT_RELEASED && ctrl != NULL) {
        if (ctrl->family_id == CONTROL_FAMILY_BUTTONS) {
            // ctrl->press_duration holds hold time in ms
        }
    }

    if (code == LV_EVENT_SWITCH_PRESSED && ctrl != NULL) {
        // ctrl->btn_id is the switch position (0–3)
    }

    if (code == LV_EVENT_KEY && ctrl != NULL) {
        if (ctrl->family_id == CONTROL_FAMILY_ENCODER) {
            // ctrl->steps is +1 (CW) or -1 (CCW)
        }
    }
}
```

关于处理这些事件模式的 CNC 专用屏幕示例，请参阅 [CNC Common Screens](cnc_shared.md) 文档中的屏幕实现。

---

## 依赖项

```mermaid
graph LR
    CE["control_event.h"] -->|包含| CT["control_types.h"]
    CT -->|包含| LV["lvgl.h"]
    CTIMPL["control_types.c"] -->|包含| CT
    SNAP["esp3d_snapshot.h"] -->|包含| LV
    SNAP -->|包含| FREERTOS["freertos/semphr.h\nfreertos/task.h"]

    BI["board_init.c"] -->|包含| CE
    BI -->|包含| CT
    BI -->|包含| SNAP
    BI -->|使用| PHYS["bsp_physical_inputs\n(phy_buttons / phy_encoder\n/ phy_switch / phy_potentiometer)"]
```

| 依赖项 | 类型 | 备注 |
|---|---|---|
| `lvgl.h` | 外部库 | 提供 `lv_indev_t`、`lv_indev_type_t`、`lv_event_code_t`、`lv_event_register_id()` |
| FreeRTOS（`semphr.h`、`task.h`） | ESP-IDF 组件 | 仅 `snapshot_state_t` 需要；由 `ESP3D_SNAPSHOT_FEATURE` 保护 |
| [bsp_physical_inputs](bsp_physical_inputs.md) | 同级 BSP 模块 | `board_init.c` 中的读取回调所使用的物理驱动 |
| [bsp_bsp_board_initialization](bsp_bsp_board_initialization.md) | 同级 BSP 模块 | `board_init()` 持有产生 `control_event_t` 的读取回调，并调用 `control_events_init()` |

---

## 设计说明

### 为什么采用每块开发板独立副本，而不是共享头文件？

每块开发板都作为独立的 ESP-IDF 组件构建，拥有各自的 CMake 作用域。共享组件会要求显式的跨组件包含，并把各开发板的 BSP 耦合在一起。每块开发板独立副本的策略使每块开发板保持自包含，并允许未来的开发板独立地扩展或偏离 `control_family_t`，而不影响其他开发板。

### 为什么为开关和电位器使用自定义事件码？

LVGL 原生的按钮事件码（`LV_EVENT_PRESSED`、`LV_EVENT_RELEASED`）适用于轻触按钮，因为 LVGL 的控件系统不会在屏幕层面拦截它们。但开关位置变化和电位器数值变化在 LVGL 中没有对应的内置事件，因此需要不同的事件码，屏幕处理函数才能无歧义地分派它们。使用 `lv_event_register_id()` 可确保分配的事件码永远不会与当前或未来 LVGL 内置事件码冲突。

### 按钮与开关事件码的选择

轻触按钮复用 `LV_EVENT_PRESSED`/`LV_EVENT_RELEASED`（标准 LVGL 事件码），而不是自定义事件码。这是有意为之：按钮天然对应 LVGL 的按下/释放模型，且屏幕上监听这些事件的现有 LVGL 控件都能正确响应。`control_event_t` 载荷（`family_id = CONTROL_FAMILY_BUTTONS`、`btn_id`）提供了足够的上下文，使屏幕能够将按钮事件与其他按下/释放来源区分开。

### 快照捕获设计（PiBot Pendant V1.0）

快照在 LVGL flush 周期过程中捕获原始像素数据，而不是在其之后，从而避免第二次渲染。`lvgl_flush_cb` 中的非阻塞互斥锁（`timeout = 0`）至关重要：它确保显示流水线绝不会因等待快照控制器而停滞。捕获过程中错过某个 flush 周期是可以接受的——被错过的那次 flush 对应的像素数据 simply 不会被捕获到该渲染区域——而完成性检查（`captured_pixels >= expected_pixels`）能正确处理部分 flush 的帧。
