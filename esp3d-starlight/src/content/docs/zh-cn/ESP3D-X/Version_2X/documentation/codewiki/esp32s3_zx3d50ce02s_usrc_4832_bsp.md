---
title: "ESP32S3 ZX3D50CE02S USRC 4832 — 开发板支持包"
---

# ESP32S3 ZX3D50CE02S USRC 4832 — 开发板支持包

`esp32s3_zx3d50ce02s_usrc_4832_bsp` 模块是 **ZX3D50CE02S USRC 4832** 显示板的开发板支持包（BSP）。这是一款紧凑型的 ESP32-S3 面板，配备 480×320 TFT 屏幕，通过 Intel 8080（i80）并行接口驱动，并搭载电容式 FT5x06 触摸控制器。它属于更大范围的[开发板支持包](Board_Support_Packages.md)集合，并遵循本项目中所有其他 BSP 相同的分层设计。

---

## 目录

1. [硬件概述](#1-硬件概述)
2. [模块架构](#2-模块架构)
3. [组件参考](#3-组件参考)
   - 3.1 [board_init.c — BSP 核心](#31-board_initc--bsp-核心)
   - 3.2 [control_event.h — 控制事件类型](#32-control_eventh--控制事件类型)
   - 3.3 [control_types.c — LVGL 事件注册](#33-control_typesc--lvgl-事件注册)
4. [初始化顺序](#4-初始化顺序)
5. [显示子系统](#5-显示子系统)
6. [触摸子系统](#6-触摸子系统)
7. [LVGL 集成](#7-lvgl-集成)
8. [控制事件系统](#8-控制事件系统)
9. [出厂应用](#9-工厂应用)
10. [构建系统与变体](#10-构建系统与变体)
11. [依赖项](#11-依赖项)
12. [相关模块](#12-相关模块)

---

## 1. 硬件概述

| 属性 | 值 |
|---|---|
| SoC | ESP32-S3 |
| 显示控制器 | ST7796 |
| 显示总线 | Intel 8080（i80）16 位并行 |
| 显示分辨率 | 480 × 320 像素（RGB565） |
| 触摸控制器 | FT5x06（电容式多点触摸） |
| 触摸总线 | I²C |
| 物理按键 | 最多 3 个（GPIO，低电平有效） |
| 旋转编码器 | 可选（PCNT 正交解码器） |
| 蜂鸣器 | 可选（GPIO） |
| 存储 | microSD（SPI） |

> **注意：** 编码器和蜂鸣器的引脚设有保护机制——如果 `ENCODER_A_PIN`、`ENCODER_B_PIN` 或 `BUZZER_PIN` 被定义为 `GPIO_NUM_NC`，初始化会被静默跳过。这使得该 BSP 无需修改代码即可在该面板家族的各种子变体之间移植。

---

## 2. 模块架构

```mermaid
graph TD
    subgraph BSP["esp32s3_zx3d50ce02s_usrc_4832_bsp"]
        BI[board_init.c]
        CE[control_event.h]
        CT[control_types.c]
    end

    subgraph HW_Drivers["硬件外设驱动"]
        ST7796I80["disp_st7796_i80\n（I80 面板驱动）"]
        FT5X06["touch_ft5x06\n（电容触摸）"]
        I2C["bus_i2c\n（I²C 总线）"]
        BL["disp_backlight\n（PWM 背光）"]
    end

    subgraph LVGL_Layer["LVGL（核心 1）"]
        LV_DISP["lv_display_t"]
        LV_INDEV["lv_indev_t（指针）"]
        LV_TIMER["lv_tick 定时器"]
    end

    subgraph App["主固件"]
        UI["ESP3DXUi / UIManager"]
        ACT["activity_manager"]
    end

    BI -->|"配置"| ST7796I80
    BI -->|"配置"| FT5X06
    BI -->|"通过"| I2C
    BI -->|"可选"| BL
    BI -->|"创建"| LV_DISP
    BI -->|"创建"| LV_INDEV
    BI -->|"启动"| LV_TIMER
    CT -->|"在 lv_init() 之后注册 ID"| LV_DISP
    BI -->|"init"| ACT
    UI -->|"get_lvgl_display()\nget_lvgl_lock()\nget_touch_indev()"| BI
```

BSP 是所有硬件句柄（面板、触摸、LVGL 显示、节拍定时器）的唯一持有者。主应用通过 `board_init.h` 暴露的三个访问器函数获取它们：

| 访问器 | 返回值 |
|---|---|
| `get_lvgl_display()` | `lv_display_t *` |
| `get_lvgl_lock()` | `_lock_t *` — 所有 LVGL API 调用的互斥保护 |
| `get_touch_indev()` | `lv_indev_t *`（受 `ESP3D_TOUCH_FEATURE` 保护） |

---

## 3. 组件参考

### 3.1 `board_init.c` — BSP 核心

**路径：** `boards/esp32s3_zx3d50ce02s_usrc_4832/components/bsp/board_init.c`

硬件初始化的唯一权威来源。所有内部函数均为 `static`；只有 `board_init()`、`board_get_name()`、`board_get_version()` 以及三个访问器被导出。

#### 公共 API

| 符号 | 签名 | 描述 |
|---|---|---|
| `board_init` | `esp_err_t board_init(void)` | 总入口。按顺序调用每一个子初始化函数。成功时返回 `ESP_OK`；首次失败即中止并传播错误码。 |
| `board_get_name` | `const char *board_get_name(void)` | 返回 `board_config.h` 中的 `BOARD_NAME_STR`。 |
| `board_get_version` | `const char *board_get_version(void)` | 返回 `board_config.h` 中的 `BOARD_VERSION_STR`。 |
| `get_lvgl_display` | `lv_display_t *get_lvgl_display(void)` | 返回 LVGL 显示句柄（当 `ESP3D_DISPLAY_FEATURE` 禁用时为 NULL）。 |
| `get_lvgl_lock` | `_lock_t *get_lvgl_lock(void)` | 返回 LVGL API 互斥锁指针。 |
| `get_touch_indev` | `lv_indev_t *get_touch_indev(void)` | 返回触摸输入设备句柄。 |

#### 静态内部函数

| 符号 | 用途 |
|---|---|
| `i80_flush_ready_cb` | 通过 `disp_st7796_i80_configure()` 注册的中断上下文回调。在 I80 DMA 传输完成时调用；通过 `lv_display_flush_ready()` 通知 LVGL。 |
| `lvgl_flush_cb` | LVGL 刷新回调。可选地将像素数据捕获到快照文件（`ESP3D_SNAPSHOT_FEATURE`），若设置了 `DISPLAY_SWAP_COLOR_FLAG` 则对 RGB565 数据做字节交换，然后调用 `esp_lcd_panel_draw_bitmap()`。 |
| `touch_read_cb` | LVGL 输入设备轮询回调（10 ms 周期）。读取 `touch_ft5x06_data_t`，将唤醒事件路由到 `activity_manager`，并抑制新唤醒周期的第一次触摸，以防误触发界面操作。 |
| `increase_lvgl_tick` | 周期性 `esp_timer` 回调；调用 `lv_tick_inc(LVGL_TICK_PERIOD_MS)` 推进 LVGL 时间基准。 |
| `init_touch_controller` | 通过 `bus_i2c_init()` 初始化 I²C 总线，然后通过 `touch_ft5x06_configure()` 配置 FT5x06。 |
| `init_lvgl` | 完整的 LVGL 配置：`lv_init()`、创建显示、分配 DMA 缓冲区（单缓冲或双缓冲，取决于 `DISPLAY_USE_DOUBLE_BUFFER_FLAG`）、刷新回调、节拍定时器以及触摸输入设备注册。 |

---

### 3.2 `control_event.h` — 控制事件类型

**路径：** `boards/esp32s3_zx3d50ce02s_usrc_4832/components/bsp/control_event.h`

定义所有自定义 LVGL 控件事件从物理输入设备派发到界面屏幕时所携带的载荷。

```c
typedef struct {
    lv_indev_t       *indev;          // Source input device handle
    uint32_t          btn_id;         // Button / switch identifier
    lv_indev_type_t   type;           // LV_INDEV_TYPE_BUTTON / ENCODER / …
    control_family_t  family_id;      // Device family (switch, encoder, potentiometer…)
    int32_t           steps;          // Encoder delta (positive = CW)
    uint32_t          press_duration; // Duration button was held (milliseconds)
} control_event_t;
```

此结构在整个系统中使用，凡是需要将物理输入状态转发给 LVGL 屏幕时都会用到。关于屏幕如何消费这些事件，请参见 [UI_Framework_&_Screens](UI_Framework_and_Screens.md)。

---

### 3.3 `control_types.c` — LVGL 事件注册

**路径：** `boards/esp32s3_zx3d50ce02s_usrc_4832/components/bsp/control_types.c`

向 LVGL 注册开发板特有的自定义事件，并将其公开为全局 `lv_event_code_t` 常量。

| 全局变量 | 说明 |
|---|---|
| `LV_EVENT_SWITCH_PRESSED` | 当物理开关/按钮变为按下状态时触发。 |
| `LV_EVENT_SWITCH_RELEASED` | 当物理开关/按钮被释放时触发。 |
| `LV_EVENT_POTENTIOMETER_CHANGED` | 当模拟电位器的值发生变化时触发。 |

**`control_events_init(void)`** 必须在 `lv_init()` **之后**调用（它在 `board_init()` 的末尾被调用）。它对每个事件调用一次 `lv_event_register_id()`，并保存返回的动态 ID。

> **重要：** 启动时这三个 ID 都会被初始化为 `LV_EVENT_ALL`。在 `control_events_init()` 运行之前读取它们会得到不正确的结果。

---

## 4. 初始化顺序

```mermaid
sequenceDiagram
    participant App as app_main / ESP3DX::begin()
    participant BI as board_init()
    participant AM as activity_manager
    participant BL as disp_backlight
    participant ST as disp_st7796_i80
    participant TC as bus_i2c + touch_ft5x06
    participant LV as LVGL
    participant CE as control_events_init()

    App->>BI: board_init()
    BI->>AM: activity_manager_init()
    AM-->>BI: ESP_OK

    BI->>BL: backlight_configure() → backlight_set(0)
    BL-->>BI: ESP_OK

    BI->>ST: disp_st7796_i80_configure(config, i80_flush_ready_cb)
    ST-->>BI: panel_handle 已就绪

    BI->>TC: bus_i2c_init()
    TC-->>BI: OK
    BI->>TC: touch_ft5x06_configure()
    TC-->>BI: ESP_OK

    BI->>LV: lv_init()
    BI->>LV: lv_display_create(480, 320)
    BI->>LV: heap_caps_malloc(DMA) → buf1 [, buf2]
    BI->>LV: lv_display_set_buffers() + set_flush_cb()
    BI->>LV: esp_timer_start_periodic(lvgl_tick)
    BI->>LV: lv_indev_create(LV_INDEV_TYPE_POINTER)

    BI->>CE: control_events_init()
    CE-->>BI: 分配自定义事件 ID

    BI-->>App: ESP_OK
```

任何步骤失败都会立即返回错误——后续步骤不再尝试，从而避免硬件处于部分配置状态。

---

## 5. 显示子系统

```mermaid
graph LR
    LVGL_CB["lvgl_flush_cb()"] -->|"可选快照\n分块写入"| SNAP["g_snapshot\n（文件 I/O）"]
    LVGL_CB -->|"RGB565 字节交换\n（DISPLAY_SWAP_COLOR_FLAG）"| SWAP["lv_draw_sw_rgb565_swap()"]
    LVGL_CB -->|"esp_lcd_panel_draw_bitmap()"| PANEL["ST7796 i80 面板"]
    PANEL -->|"DMA 完成中断"| ISR["i80_flush_ready_cb()"]
    ISR -->|"lv_display_flush_ready()"| LVGL_CB
```

### 关键配置常量（来自 `board_config.h`）

| 常量 | 作用 |
|---|---|
| `DISPLAY_WIDTH_PX` / `DISPLAY_HEIGHT_PX` | 传递给 `lv_display_create` 的逻辑分辨率 |
| `DISP_BUF_SIZE_BYTES` | 每个缓冲区的 DMA 缓冲区分配大小 |
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG` | `1` → 为双缓冲分配 `buf2` |
| `DISPLAY_SWAP_COLOR_FLAG` | `1` → 在发送给面板之前就地执行 RGB565 字节交换 |
| `LVGL_TICK_PERIOD_MS` | 滴答定时器周期（毫秒） |

### 快照支持

当编译进 `ESP3D_SNAPSHOT_FEATURE` 时，`lvgl_flush_cb` 会拦截每一次刷新，并以 120 字节为单位把像素数据流式写入已打开的文件（`g_snapshot.file`）。当 `captured_pixels >= expected_pixels` 时，快照被标记为完成。写入错误会设置 `g_snapshot.error = true` 并中止捕获。

> 120 字节的分块上限被有意设置得很小，以便在 ESP32-S3 上保持在安全的栈与堆预算之内。关于内存碎片的处理建议，请参阅 [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)。

---

## 6. 触摸子系统

```mermaid
graph TD
    TCB["touch_read_cb()\n[LVGL timer, 10 ms]"]
    FT["touch_ft5x06_read()"]
    ACT["activity_process_event()"]
    LV_DATA["lv_indev_data_t\n→ LVGL"]

    TCB --> FT
    FT -->|"touch_ft5x06_data_t"| TCB
    TCB --> ACT
    ACT --> WAKE{First touch\nof wake-up cycle?}
    WAKE -->|"是 → 抑制"| LV_DATA
    WAKE -->|"否 → 转发坐标"| LV_DATA
```

### 唤醒抑制逻辑

触摸回调维护两个 `static bool` 标志：

| 标志 | 用途 |
|---|---|
| `last_pressed_state` | 跟踪上一次轮询时手指是否处于按下状态 |
| `touch_consumed_for_wakeup` | 当新唤醒周期的第一次按下被 `activity_process_event()` 消费时置位 |

唤醒显示屏的触摸事件**不会**被转发给 LVGL —— 只有随后的持续按住，或释放之后的新一次按下才会被派发。这样可以避免用户仅仅是唤醒屏幕时误触发界面操作。

### 出厂应用触摸

出厂应用使用自己的一对轻量级 `touch_init()` / `touch_read()`（`Factory/main/touch.c`），它把 FT5x06 的原始坐标线性映射到屏幕尺寸，不包含唤醒逻辑：

```c
pt.x = raw_x * SCREEN_WIDTH  / touch_ft5x06_get_x_max();
pt.y = raw_y * SCREEN_HEIGHT / touch_ft5x06_get_y_max();
```

---

## 7. LVGL 集成

```mermaid
graph TB
    subgraph Core1["FreeRTOS 核心 1 - LVGL 任务"]
        TICK["esp_timer ISR\nincrease_lvgl_tick()"]
        FLUSH["lv_display flush\nlvgl_flush_cb()"]
        INPUT["lv_indev poll 10ms\ntouch_read_cb()"]
        LOCK["_lock_t lvgl_api_lock"]
    end

    TICK -->|"lv_tick_inc()"| LV["LVGL 引擎"]
    FLUSH --> LV
    INPUT --> LV
    LOCK -.->|"guards all lv_* calls\nfrom main app"| LV
```

### 缓冲区策略

| 模式 | 条件 | 说明 |
|---|---|---|
| **单缓冲区** | `DISPLAY_USE_DOUBLE_BUFFER_FLAG = 0` | 一个 DMA 缓冲区；LVGL 等待刷新完成后再渲染下一帧 |
| **双缓冲区** | `DISPLAY_USE_DOUBLE_BUFFER_FLAG = 1` | 两个 DMA 缓冲区；LVGL 可以在 `buf1` 传输数据时向 `buf2` 渲染 |

两个缓冲区都从 `MALLOC_CAP_DMA` 堆中分配。分配失败会立即返回 `ESP_ERR_NO_MEM` 并中止 `board_init`。

### LVGL 线程安全

所有在 LVGL 任务之外调用 `lv_*` API 的代码都必须先获取 `lvgl_api_lock`。主 UI 任务（`tft_ui_task`）在每次调用 `lv_timer_handler()` 时都会持有该锁。任务架构请参见 [UI_Framework_&_Screens](UI_Framework_and_Screens.md)。

> ⚠️ **LVGL 只在核心 1 上运行。** 切勿在未先获取锁的情况下从核心 0 的任务中调用 `lv_*` 函数。

---

## 8. 控制事件系统

BSP 为三类没有原生 LVGL 输入类型的物理外设注册了自定义 LVGL 事件：

```mermaid
graph LR
    subgraph Physical["物理输入"]
        SW["拨动开关"]
        POT["电位器（ADC）"]
    end
    subgraph Events["自定义 LVGL 事件"]
        EVT_SP["LV_EVENT_SWITCH_PRESSED"]
        EVT_SR["LV_EVENT_SWITCH_RELEASED"]
        EVT_POT["LV_EVENT_POTENTIOMETER_CHANGED"]
    end
    subgraph Payload["control_event_t 载荷"]
        CE["family_id · btn_id\nsteps · press_duration"]
    end

    SW -->|"BSP 驱动回调"| EVT_SP
    SW -->|"BSP 驱动回调"| EVT_SR
    POT -->|"BSP 驱动回调"| EVT_POT
    EVT_SP --> CE
    EVT_SR --> CE
    EVT_POT --> CE
```

`control_event_t.family_id`（类型为 `control_family_t`）让 UI 屏幕无需检查原始的 `indev` 指针，就能将事件路由到正确的处理程序。CNC 屏幕——点动、状态、探测——订阅这些事件，从而无需轮询即可响应物理控制。参见 [UI_Framework_&_Screens](UI_Framework_and_Screens.md)。

> **电位器说明：** 无论硬件是否实际装配，本 BSP 都会注册 `LV_EVENT_POTENTIOMETER_CHANGED`。实际的 ADC 读取与事件分发取决于可选的板级驱动钩子。

---

## 9. 工厂应用

配套的工厂应用位于 `boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/`，是一个**独立的 ESP-IDF 项目**——它不与主固件链接。它提供首次上电的硬件校验以及固件更新功能。

```mermaid
graph TD
    FM["app_main() - 工厂"]

    subgraph Display["显示（ST7796 i80 - 直接驱动，无 LVGL）"]
        GFX["gfx.c\ngfx_init · gfx_flush\ngfx_draw_char · gfx_draw_string\ngfx_snapshot_begin/end"]
        ST_I80["st7796_i80.c\nst7796_i80_flush_ready_cb\n（ISR 信号量）"]
        GFX --> ST_I80
    end

    subgraph Input["输入外设"]
        TCH["touch.c - FT5x06（I²C，线性坐标）"]
        BTN["buttons.c - 3× GPIO 低电平有效"]
        ENC["encoder.c - PCNT 正交编码"]
        BUZ["buzzer.c - GPIO 蜂鸣"]
    end

    subgraph Storage["存储"]
        SD["sdcard.c - SPI 挂载 / 卸载"]
    end

    subgraph Actions["菜单操作"]
        BOOT["action_boot_partition\n→ 选择 OTA 槽位"]
        UPD["action_sd_update\n→ 从 SD 刷写固件"]
        RES["action_sd_update_res\n→ 从 SD 刷写 ui_resources"]
        SNAP["snapshot_take\n→ 截取屏幕并保存到 SD"]
    end

    subgraph Tools["上位机 Python 工具"]
        FA["flash_all.py"]
        FF["flash_factory.py"]
        GF["generate_font/generate_font.py"]
        RP["raw2png/snap2png.py"]
    end

    FM --> Display
    FM --> Input
    FM --> Storage
    FM --> Actions
```

### 出厂显示 ISR 设计

出厂显示的 flush 路径使用二值信号量，而不是 LVGL 回调链。`st7796_i80_flush_ready_cb` 带有 `IRAM_ATTR` 属性，如果有更高优先级的任务被解除阻塞，它会主动让出执行权：

```c
static void IRAM_ATTR st7796_i80_flush_ready_cb(void)
{
    BaseType_t xHigherPriorityTaskWoken = pdFALSE;
    xSemaphoreGiveFromISR(s_flush_done_sem, &xHigherPriorityTaskWoken);
    portYIELD_FROM_ISR(xHigherPriorityTaskWoken);
}
```

这比 LVGL 路径更简单，因为出厂应用没有需要与之协调的 LVGL 任务调度器。

### 输入硬件说明

| 外设 | 初始化保护 |
|---|---|
| 按键 | `pin_mask == 0` → 跳过 GPIO 配置（没有引脚被定义为 `GPIO_NUM_NC`） |
| 编码器 | `!GPIO_IS_VALID_GPIO(ENCODER_A_PIN \|\| ENCODER_B_PIN)` → 跳过 PCNT 配置 |
| 蜂鸣器 | `!GPIO_IS_VALID_GPIO(BUZZER_PIN)` → 跳过 GPIO 配置 |

编码器使用 ESP-IDF 的 PCNT（Pulse Counter，脉冲计数器）驱动，工作于正交模式并带有 1000 ns 毛刺滤波器，与主固件的配置一致。

---

## 10. 构建系统与变体

```mermaid
graph TD
    BM["build_scripts/build_one.py\nmain()"] --> CV["common.py\ncheck_variant()"]
    BM --> BV["common.py\nbuild_variant()"]
    BV -->|"cmake 参数来自"| VA["variants.py\nmake_variant_args(*on_flags)"]
    BV -->|"生成"| RES["ui_resources 分区"]
    BV -->|"运行"| CMAKE["idf.py cmake build"]
    BV -->|"打包"| KIT["ui_resources_kit/"]
    BV -->|"产出"| FMAP["flash 映射 JSON + 产物"]
```

### 构建脚本

| 文件 | 关键函数 | 说明 |
|---|---|---|
| `build_scripts/build_one.py` | `main()` | CLI 入口；解析 `--clean` 标志并分派到 `build_variant()` |
| `build_scripts/common.py` | `build_variant()` | 编排完整流水线：清理 → 资源生成 → cmake → 大小报告 → 产物打包 |
| `build_scripts/common.py` | `check_variant()` | 依据已知变体校验所请求的变体名称 |
| `build_scripts/variants.py` | `make_variant_args()` | 从 `DEFAULT_OFF_CMAKE_ARGS`（所有功能关闭）出发，仅启用作为参数传入的标志 |

### 变体模式

```python
# variants.py — shared pattern across all boards
def make_variant_args(*on_flags):
    args = DEFAULT_OFF_CMAKE_ARGS.copy()   # baseline: all features disabled
    for flag in on_flags:
        args.extend(["-D", flag])           # selectively enable per-variant
    return args
```

每个命名变体对应一组特定的 `CMAKE_OPTION` 标志组合（传输类型、UI 功能、CNC 固件目标）。构建输出会放入按变体划分的 `build/<variant_name>/` 子目录。完整的变体列表请参见 [esp32s3_zx3d50ce02s_usrc_4832_build_scripts](esp32s3_zx3d50ce02s_usrc_4832_build_scripts.md)。

---

## 11. 依赖项

```mermaid
graph TD
    BSP["esp32s3_zx3d50ce02s_usrc_4832_bsp"]

    BSP --> ST7796_I80["hardware/drivers_video_i80/disp_st7796_i80\n面板初始化 · draw_bitmap · notify_flush_ready"]
    BSP --> FT5X06["hardware/common/drivers/touch_ft5x06\ntouch_ft5x06_configure · touch_ft5x06_read"]
    BSP --> I2C["hardware/common/drivers/bus_i2c\nbus_i2c_init"]
    BSP --> BL["hardware/common/drivers/disp_backlight\nbacklight_configure · backlight_set"]
    BSP --> ACT_MGR["components/esp3d_activity_manager\nactivity_manager_init · activity_process_event"]
    BSP --> SNAP_H["main/display/esp3d_snapshot.h\ng_snapshot（extern，可选）"]
    BSP --> LOG["components/esp3d_log\nesp3d_log · esp3d_log_e"]
    BSP --> LVGL["LVGL 库\nlv_init · lv_display_create · lv_indev_*"]
    BSP --> ESP_IDF["ESP-IDF\nesp_timer · esp_lcd · driver/gpio · heap_caps"]
```

### 外设驱动依赖详情

| 驱动 | 使用者 | 用途 |
|---|---|---|
| `disp_st7796_i80` | `board_init`、`init_lvgl` | I80 面板配置以及 `esp_lcd_panel_handle_t` 的获取 |
| `touch_ft5x06` | `init_touch_controller`、`touch_read_cb` | 通过 I²C 读取电容触摸 |
| `bus_i2c` | `init_touch_controller` | 共享 I²C 总线的初始化 |
| `disp_backlight` | `board_init` | PWM 控制的背光（由 `ESP3D_BRIGHTNESS_CONTROL_FEATURE` 控制开关） |
| `activity_manager` | `board_init`、`touch_read_cb` | 屏幕超时与唤醒事件处理 |

完整的驱动 API 文档请参见 [Hardware_Peripheral_Drivers](Hardware_Peripheral_Drivers.md)。

---

## 12. 相关模块

| 模块 | 关系 |
|---|---|
| [Board_Support_Packages](Board_Support_Packages.md) | 父级集合；定义所有开发板共用的通用 BSP 模式 |
| [Hardware_Peripheral_Drivers](Hardware_Peripheral_Drivers.md) | 提供此 BSP 所使用的所有底层硬件驱动 |
| [UI_Framework_&_Screens](UI_Framework_and_Screens.md) | 使用 `get_lvgl_display()`、`get_lvgl_lock()`、`get_touch_indev()` 以及自定义 LVGL 事件 |
| [Core_Platform_&_Infrastructure](Core_Platform_and_Infrastructure.md) | `esp3d_log`、调用 `board_init()` 的 `ESP3DX::begin()`、活动管理器组件 |
| [esp32s3_hmi43v3_bsp](esp32s3_hmi43v3_bsp.md) | 架构上最接近的同类模块 —— 同样通过 i80 使用 ST7796，并采用相同的 `i80_flush_ready_cb` 中断服务程序（ISR）模式 |
| [esp32s3_zx3d50ce02s_usrc_4832_factory_app](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md) | 该开发板配套的独立工厂应用 |
| [esp32s3_zx3d50ce02s_usrc_4832_build_scripts](esp32s3_zx3d50ce02s_usrc_4832_build_scripts.md) | 该开发板所有固件变体的构建自动化 |

---

## a14：LVGL 9.6 的 `lv_conf.h`

`components/bsp/lv_conf.h` 由 LVGL 9.6.0 模板（`Configuration file for v9.6.0`）重新生成，并且 sdkconfig 文件设置了 `CONFIG_LV_CONF_SKIP=n`，因此该文件确实会被使用（参见 [Board_Support_Packages.md](Board_Support_Packages.md)）。项目原有的取值被保留（`LV_MEM_SIZE` 48 KB、监视器位置），`LV_USE_COLOR_FILTER` 为 0（未使用颜色滤镜：按下反馈采用一个更暗的局部样式，参见 [ui_components.md](ui_components.md)）。`LV_COLOR_DEPTH` 不再在该文件中设置：LVGL 会读取 `CONFIG_LV_COLOR_DEPTH`，默认为 16。
