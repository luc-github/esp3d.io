---
title: "BSP 开发板初始化 — 显示刷新流水线"
---

# BSP 开发板初始化 — 显示刷新流水线

## 简介

`bsp_board_initialization_display` 子模块为每个受支持的开发板实现了 **LVGL 到硬件的显示刷新流水线**。它是 LVGL 渲染引擎与底层面板控制器驱动之间狭窄的衔接层，负责：

- 将已完成的 LVGL 绘制缓冲区传输到物理显示面板
- 在硬件传输完成时通知 LVGL（以便 LVGL 复用该缓冲区）
- 捕获原始像素数据，用于可选的截图/快照功能
- 处理与总线相关的同步（RGB 使用 VSYNC 信号量，SPI/I80 使用 ISR 回调）
- 在访问 SD 卡或 flash 文件系统期间临时降低 RGB 像素时钟（`bsp_accessFs` / `bsp_releaseFs`）

本模块**不**负责 LVGL 初始化、缓冲区分配或触摸输入 — 这些属于同级模块 [bsp_board_initialization_lvgl](bsp_board_initialization_lvgl.md) 和 [bsp_board_initialization_touch](bsp_board_initialization_touch.md)。

---

## 在 BSP 层级中的位置

```mermaid
graph TD
    HAL["硬件抽象层（BSP）"]
    BI["bsp_board_initialization"]
    BID["bsp_board_initialization_display\n（当前模块）"]
    BIL["bsp_board_initialization_lvgl"]
    BIT["bsp_board_initialization_touch"]
    BII["bsp_board_initialization_inputs"]
    DSP_SPI["bsp_display_drivers_spi"]
    DSP_I80["bsp_display_drivers_i80"]
    DSP_RGB["bsp_display_drivers_rgb"]

    HAL --> BI
    BI --> BID
    BI --> BIL
    BI --> BIT
    BI --> BII
    BID --> DSP_SPI
    BID --> DSP_I80
    BID --> DSP_RGB
```

有关调用本模块的完整开发板初始化流程，请参见 [bsp_board_initialization.md](bsp_board_initialization.md)。

---

## 支持的开发板与显示接口

本文涉及的每块开发板都使用不同的物理总线来驱动其面板控制器。总线类型决定了采用哪一种刷新就绪（flush-ready）信号机制。

| 开发板 | 面板控制器 | 总线类型 | 刷新就绪信号 |
|---|---|---|---|
| `esp32s3_8048s070c` | EK9716 | RGB 并行 | `disp_on_vsync_event`（VSYNC ISR 信号量） |
| `esp32s3_bzm_tft35_gt911` | ST7796 | SPI | `notify_lvgl_flush_ready`（`on_color_trans_done`） |
| `esp32s3_hmi43v3` | RM68120 | Intel 8080 (I80) | `i80_flush_ready_cb`（驱动回调） |
| `esp32s3_zx3d50ce02s_usrc_4832` | ST7796 i80 | Intel 8080 (I80) | `i80_flush_ready_cb`（驱动回调） |
| `pibot_pendant_v1_0` | ILI9341 | SPI | `notify_lvgl_flush_ready`（`on_color_trans_done`） |

有关硬件层面的驱动细节（面板初始化命令、SPI 时钟、RGB 时序），请参见：
- [bsp_display_drivers_spi.md](bsp_display_drivers_spi.md)
- [bsp_display_drivers_i80.md](bsp_display_drivers_i80.md)
- [bsp_display_drivers_rgb.md](bsp_display_drivers_rgb.md)

---

## 架构：三种刷新流水线变体

这五块开发板共用一条逻辑刷新流水线——它们的区别仅在于硬件如何向 LVGL 发出“传输完成”信号。

```mermaid
graph LR
    subgraph LVGL["LVGL（核心 1）"]
        RENDER["渲染引擎\nlv_refr_task"]
        FLUSH_CB["lvgl_flush_cb()"]
    end

    subgraph SPI_PATH["SPI 路径\n（ILI9341 / ST7796 SPI）"]
        SPI_DRV["esp_lcd_panel_draw_bitmap()"]
        SPI_DONE["notify_lvgl_flush_ready()\non_color_trans_done 中断服务程序"]
    end

    subgraph I80_PATH["I80 路径\n（RM68120 / ST7796 i80）"]
        I80_DRV["esp_lcd_panel_draw_bitmap()"]
        I80_DONE["i80_flush_ready_cb()\n驱动刷新回调"]
    end

    subgraph RGB_PATH["RGB 路径\n（EK9716）"]
        RGB_SEM["sem_gui_ready /\nsem_vsync_end"]
        RGB_DRV["esp_lcd_panel_draw_bitmap()"]
        RGB_VSYNC["disp_on_vsync_event()\nVSYNC 中断服务程序"]
    end

    RENDER -->|"绘制缓冲区已就绪"| FLUSH_CB
    FLUSH_CB -->|"SPI 板"| SPI_DRV --> SPI_DONE -->|"lv_display_flush_ready()"| RENDER
    FLUSH_CB -->|I80 板| I80_DRV --> I80_DONE -->|"lv_display_flush_ready()"| RENDER
    FLUSH_CB -->|RGB 板| RGB_SEM -->|等待 VSYNC| RGB_DRV --> RGB_VSYNC -->|"lv_display_flush_ready()"| RENDER
```

---

## 核心函数参考

### `lvgl_flush_cb` — 所有开发板均有

**签名**（所有开发板）：
```c
static void lvgl_flush_cb(lv_display_t *disp, const lv_area_t *area, uint8_t *px_map);
```

这是通过 `lv_display_set_flush_cb()` 注册到 LVGL 的唯一函数。每当部分绘制缓冲区准备好发送到屏幕时，LVGL 就会在其渲染任务中调用它。

**职责（按顺序）**：

1. **截图捕获**（取决于 `ESP3D_SNAPSHOT_FEATURE`）：如果正在进行截图捕获，则会在数据发送到面板之前，以 120 字节为单位将当前刷新区域的像素数据写入文件。
2. **颜色字节交换**（`DISPLAY_SWAP_COLOR_FLAG`）：当面板控制器期望的字节序与 LVGL 内部格式不同时，可选地使用 `lv_draw_sw_rgb565_swap()` 就地交换 RGB565 的字节顺序。
3. **总线类型同步**（仅 RGB）：释放 `sem_gui_ready` 并等待 `sem_vsync_end`，使位图传输与屏幕的 VSYNC 脉冲对齐（参见 [RGB 专用章节](#disp_on_vsync_event--仅-rgb-开发板)）。
4. **DMA 传输**：调用 `esp_lcd_panel_draw_bitmap()`，通过物理总线将像素缓冲区推送到面板控制器。
5. **刷新就绪信号**：对于 SPI 和 I80 开发板，此处**不会**调用 `lv_display_flush_ready()` —— 它被推迟到 DMA 传输完成时触发的 ISR 回调（`notify_lvgl_flush_ready` 或 `i80_flush_ready_cb`）中执行。对于 RGB 开发板，`lv_display_flush_ready()` 在 `lvgl_flush_cb` 结束时（在受 VSYNC 门控的传输之后）直接调用。

> ⚠️ **LVGL 线程规则**：`lvgl_flush_cb` 在 LVGL 任务内运行于核心 1。截图写入路径使用 FreeRTOS 互斥量（`g_snapshot.mutex`）配合非阻塞的 `xSemaphoreTake(..., 0)`，以避免在截图系统不可用时阻塞 LVGL 任务。

---

### `notify_lvgl_flush_ready` — 仅 SPI 开发板

**开发板**：`esp32s3_bzm_tft35_gt911`、`pibot_pendant_v1_0`

**签名**：
```c
static bool notify_lvgl_flush_ready(esp_lcd_panel_io_handle_t panel_io,
                                    esp_lcd_panel_io_event_data_t *edata,
                                    void *user_ctx);
```

注册为 `esp_lcd_panel_io` 句柄上的 `on_color_trans_done` 回调。当位图的 DMA 传输完成时，ESP-IDF 的 SPI LCD 驱动会在其中断服务程序（ISR）中触发该回调。`user_ctx` 携带在 `init_lvgl()` 期间设置的 `lv_display_t *` 指针。

```c
lv_display_flush_ready((lv_display_t *)user_ctx);
return false;  // no high-priority task woken
```

此调用会解除 LVGL 渲染调度器的阻塞，使其能够立即开始下一帧或部分刷新。

---

### `i80_flush_ready_cb` — 仅 I80 开发板

**开发板**：`esp32s3_hmi43v3`、`esp32s3_zx3d50ce02s_usrc_4832`

**签名**：
```c
static void i80_flush_ready_cb(void);
```

在配置阶段以函数指针的形式传入板级专用的 I80 显示驱动（例如 `disp_rm68120_configure(&cfg, i80_flush_ready_cb)`）。I80 驱动在其传输完成的中断服务程序中调用该函数。由于 I80 驱动封装层对回调类型做了抽象，此函数不接收任何参数，而是直接使用模块静态的 `lvgl_display` 指针：

```c
lv_display_flush_ready(lvgl_display);
```

这与 SPI 路径不同，在 SPI 路径中显示指针是通过 `user_ctx` 传递的。两种机制达到的效果相同：在 DMA 完成后解除 LVGL 渲染任务的阻塞。

---

### `disp_on_vsync_event` — 仅 RGB 开发板

**开发板**：`esp32s3_8048s070c`

**签名**：
```c
static bool disp_on_vsync_event(esp_lcd_panel_handle_t panel,
                                const esp_lcd_rgb_panel_event_data_t *event_data,
                                void *user_data);
```

通过 `esp_lcd_rgb_panel_register_event_callbacks()` 注册为 RGB 面板上的 `.on_vsync` 事件回调。与 SPI/I80 面板不同，RGB 面板从单个帧缓冲区持续流式输出像素数据。这意味着 `esp_lcd_panel_draw_bitmap()` 调用会写入正在扫描输出的缓冲区；若没有同步，DMA 扫描输出引擎可能读到只更新了一部分的缓冲区，从而造成可见的画面撕裂。

VSYNC 回调实现了双信号量握手：

| 步骤 | LVGL 任务 | VSYNC ISR |
|---|---|---|
| 1 | 渲染完成，调用 `lvgl_flush_cb` | — |
| 2 | `xSemaphoreGive(sem_gui_ready)` | — |
| 3 | `xSemaphoreTake(sem_vsync_end, MAX_DELAY)` — **阻塞** | — |
| 4 | — | `xSemaphoreTakeFromISR(sem_gui_ready)` — 非阻塞 |
| 5 | — | `xSemaphoreGiveFromISR(sem_vsync_end)` — 解除 LVGL 的阻塞 |
| 6 | `esp_lcd_panel_draw_bitmap()` — 安全：扫描输出刚刚开始新的一帧 | — |
| 7 | `lv_display_flush_ready()` | — |

`BaseType_t high_task_awoken` 返回值使 FreeRTOS 能够在 ISR 上下文中立即切换回 LVGL 任务，前提是给出 `sem_vsync_end` 唤醒了更高优先级的任务。

---

### `bsp_accessFs` / `bsp_releaseFs` — 仅 RGB 开发板

**开发板**：`esp32s3_8048s070c`
**条件编译**：`ESP3D_PATCH_FS_ACCESS_RELEASE`

```c
esp_err_t bsp_accessFs(void);
esp_err_t bsp_releaseFs(void);
```

在 RGB 开发板上，像素时钟（`DISPLAY_PCLK_FREQ_HZ`）与 SD/Flash SPI 时钟共用 GPIO 布线或总线带宽。在像素时钟全速运行时，并发的 SPI 文件系统访问会导致数据损坏或 DMA 停顿。这两个函数由 `ESP3DFlash::accessFS()` 和 `ESP3DSd::accessFS()`（在 `board_init.h` 中声明）调用，用于在文件系统操作之前降低像素时钟，并在操作之后将其恢复。

```c
esp_err_t bsp_accessFs(void) {
    // Reduce pixel clock to DISPLAY_PATCH_FS_FREQ_HZ
    esp_lcd_rgb_panel_set_pclk(disp_panel, DISPLAY_PATCH_FS_FREQ_HZ);
    vTaskDelay(pdMS_TO_TICKS(DISPLAY_PATCH_FS_DELAY_MS));  // let clock settle
    return ESP_OK;
}

esp_err_t bsp_releaseFs(void) {
    // Restore normal pixel clock
    esp_lcd_rgb_panel_set_pclk(disp_panel, DISPLAY_PCLK_FREQ_HZ);
    vTaskDelay(pdMS_TO_TICKS(DISPLAY_PATCH_FS_DELAY_MS));
    return ESP_OK;
}
```

这两个函数都会检查 `disp_panel` 句柄是否为 `NULL`（如果面板从未初始化，则静默返回 `ESP_OK`）。时钟变更之后的 `vTaskDelay` 让显示 PLL 在文件系统访问开始或渲染恢复之前得以稳定。

---

## 数据流程图

### SPI 流水线（`pibot_pendant_v1_0`、`esp32s3_bzm_tft35_gt911`）

```mermaid
sequenceDiagram
    participant LVGL as LVGL 渲染任务（核心 1）
    participant FCB as lvgl_flush_cb()
    participant SNAP as 快照写入器（可选）
    participant SPI as esp_lcd SPI 驱动（DMA）
    participant ISR as notify_lvgl_flush_ready() [ISR]

    LVGL->>FCB: 使用绘制缓冲区 + 区域调用
    FCB->>SNAP: 将像素写入文件（如果在捕获）
    FCB->>FCB: rgb565_swap（如果设置了 DISPLAY_SWAP_COLOR_FLAG）
    FCB->>SPI: esp_lcd_panel_draw_bitmap()
    Note over SPI: DMA 传输进行中
    SPI-->>ISR: on_color_trans_done 回调
    ISR->>LVGL: lv_display_flush_ready()
    Note over LVGL: 已调度下一帧 / 部分刷新
```

### Intel 8080 流水线（`esp32s3_hmi43v3`、`esp32s3_zx3d50ce02s_usrc_4832`）

```mermaid
sequenceDiagram
    participant LVGL as LVGL 渲染任务（核心 1）
    participant FCB as lvgl_flush_cb()
    participant SNAP as 快照写入器（可选）
    participant I80 as esp_lcd I80 驱动（DMA）
    participant ISR as i80_flush_ready_cb() [ISR]

    LVGL->>FCB: 使用绘制缓冲区 + 区域调用
    FCB->>SNAP: 将像素写入文件（如果正在捕获）
    FCB->>FCB: rgb565_swap（如果设置了 DISPLAY_SWAP_COLOR_FLAG）
    FCB->>I80: esp_lcd_panel_draw_bitmap()
    Note over I80: I80 并行 DMA 传输
    I80-->>ISR: 传输完成回调
    ISR->>LVGL: lv_display_flush_ready()
```

### RGB 并行流水线（`esp32s3_8048s070c`）

```mermaid
sequenceDiagram
    participant LVGL as LVGL 渲染任务（核心 1）
    participant FCB as lvgl_flush_cb()
    participant SNAP as 快照写入器（可选）
    participant SEM as 信号量对
    participant RGB as RGB 面板 DMA 扫描输出
    participant VSYNC as disp_on_vsync_event() [ISR]

    LVGL->>FCB: 使用绘制缓冲区 + 区域调用
    FCB->>SNAP: 将像素写入文件（如果在捕获）
    FCB->>FCB: rgb565_swap（如果设置了 DISPLAY_SWAP_COLOR_FLAG）
    FCB->>SEM: xSemaphoreGive(sem_gui_ready)
    FCB->>SEM: xSemaphoreTake(sem_vsync_end, MAX_DELAY)
    Note over FCB,SEM: 阻塞 - 等待 VSYNC 脉冲
    RGB-->>VSYNC: VSYNC ISR 触发
    VSYNC->>SEM: TakeFromISR(sem_gui_ready)
    VSYNC->>SEM: GiveFromISR(sem_vsync_end)
    SEM-->>FCB: 解除阻塞
    FCB->>RGB: esp_lcd_panel_draw_bitmap()
    FCB->>LVGL: lv_display_flush_ready()
```

> **为什么 VSYNC 同步很重要**：RGB DMA 引擎会持续扫描输出帧缓冲区。如果没有信号量闸门，LVGL 可能会开始向 DMA 当前正在读取的同一缓冲区写入新像素，从而产生水平撕裂。信号量对确保位图写入在 VSYNC 边沿之后立即发生——这是帧周期中最安全的时刻。

---

## 快照功能集成

当在构建时启用 `ESP3D_SNAPSHOT_FEATURE` 时，每个 `lvgl_flush_cb` 实现都包含一条内联像素捕获路径。LVGL 以部分模式渲染（逐区域进行），因此快照会在多次 flush 调用之间累积数据，直到 `captured_pixels >= expected_pixels`。

```mermaid
flowchart TD
    START["lvgl_flush_cb() 被调用"]
    SNAP_CHECK{g_snapshot.ongoing？}
    MUTEX_TRY{"xSemaphoreTake\n(mutex, 0)"}
    WRITE["fwrite() 按 120 字节分块写入"]
    WRITE_ERR{写入错误？}
    COMPLETE{"captured_pixels\n≥ expected_pixels？"}
    DONE_SNAP["g_snapshot.ongoing = false\ng_snapshot.error = true/false"]
    CONTINUE["颜色交换 + 总线传输\n（正常刷新路径）"]

    START --> SNAP_CHECK
    SNAP_CHECK -->|否| CONTINUE
    SNAP_CHECK -->|是| MUTEX_TRY
    MUTEX_TRY -->|失败，跳过| CONTINUE
    MUTEX_TRY -->|已采集| WRITE
    WRITE --> WRITE_ERR
    WRITE_ERR -->|是 - 设置错误并中止| DONE_SNAP
    WRITE_ERR -->|否| COMPLETE
    COMPLETE -->|是 - 捕获完成| DONE_SNAP
    COMPLETE -->|否 - 还有更多区域待处理| CONTINUE
    DONE_SNAP --> CONTINUE
```

**关键约束**：
- 互斥量以**非阻塞**方式获取（`timeout = 0`），确保 LVGL 任务绝不会因等待快照状态而被阻塞。
- 文件写入使用固定的 120 字节数据块，以保持在 ESP32 安全栈和堆分配模式范围内（见 [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)）。
- 出错时，`g_snapshot.error` 和 `g_snapshot.ongoing` 都会被设置，从而在不崩溃的情况下停止捕获。
- 像素大小在运行时由 `sizeof(lv_color_t)` 确定（RGB565 为 2 字节，ARGB8888 为 4 字节）。

---

## RGB FS-Access 补丁流程

此流程仅适用于使用 RGB 并行接口（`esp32s3_8048s070c`）且定义了 `ESP3D_PATCH_FS_ACCESS_RELEASE` 的开发板。

```mermaid
sequenceDiagram
    participant FS as ESP3DFlash / ESP3DSd
    participant BSP as bsp_accessFs / bsp_releaseFs
    participant RGB as RGB 面板驱动（EK9716）

    FS->>BSP: bsp_accessFs()
    BSP->>RGB: esp_lcd_rgb_panel_set_pclk(DISPLAY_PATCH_FS_FREQ_HZ)
    BSP->>BSP: vTaskDelay - 时钟稳定
    BSP-->>FS: ESP_OK
    FS->>FS: SD 卡 / Flash 读取或写入
    FS->>BSP: bsp_releaseFs()
    BSP->>RGB: esp_lcd_rgb_panel_set_pclk(DISPLAY_PCLK_FREQ_HZ)
    BSP->>BSP: vTaskDelay - 时钟稳定
    BSP-->>FS: ESP_OK
```

---

## 组件交互图

```mermaid
graph LR
    subgraph BSP["开发板 BSP - board_init.c"]
        LFC["lvgl_flush_cb()"]
        VSYNC["disp_on_vsync_event()"]
        NLFR["notify_lvgl_flush_ready()"]
        I80CB["i80_flush_ready_cb()"]
        AFS["bsp_accessFs()\nbsp_releaseFs()"]
    end

    subgraph LVGL_LAYER["LVGL"]
        LDISP["lv_display_t"]
        LFR["lv_display_flush_ready()"]
    end

    subgraph DRIVERS["面板驱动"]
        SPI_DRV["disp_ili9341_spi\ndisp_st7796_spi"]
        I80_DRV["disp_rm68120\ndisp_st7796_i80"]
        RGB_DRV["disp_ek9716"]
    end

    subgraph FS_LAYER["文件系统层"]
        ESP3DFLASH["ESP3DFlash\nESP3DSd"]
    end

    LDISP -->|刷新回调| LFC
    LFC -->|SPI 开发板| SPI_DRV
    LFC -->|I80 板卡| I80_DRV
    LFC -->|VSYNC 门控之后的 RGB 板卡| RGB_DRV

    SPI_DRV -->|on_color_trans_done 中断服务程序| NLFR --> LFR
    I80_DRV -->|传输完成回调| I80CB --> LFR
    RGB_DRV -->|VSYNC 中断服务程序| VSYNC
    VSYNC -->|释放 sem_vsync_end| LFC
    LFC -->|仅 RGB 板卡| LFR

    ESP3DFLASH -->|FS 操作之前| AFS
    AFS -->|set_pclk 限流 / 恢复| RGB_DRV
```

---

## 构建期功能保护

| 保护宏 | 对本模块的影响 |
|---|---|
| `ESP3D_DISPLAY_FEATURE` | 仅当值为 `1` 时才编译整个刷新流水线。若为 `0`，访问器函数返回 `NULL`。 |
| `ESP3D_SNAPSHOT_FEATURE` | `lvgl_flush_cb` 内的像素捕获代码块按条件编译。 |
| `ESP3D_PATCH_FS_ACCESS_RELEASE` | 仅当值为 `1` 时才编译 `bsp_accessFs()` / `bsp_releaseFs()`（RGB 开发板）。 |
| `DISPLAY_SWAP_COLOR_FLAG` | 每块开发板的配置常量；值为 `0` 时完全跳过 `lv_draw_sw_rgb565_swap()` 调用。 |
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG` | 控制 `init_lvgl()`（同级模块）中的缓冲区数量；单缓冲与双缓冲的刷新路径完全相同。 |

---

## 关键设计约束

1. **LVGL 单线程规则**：`lvgl_flush_cb` 绝不能让 LVGL 任务被无限期阻塞。快照互斥量使用 `xSemaphoreTake(..., 0)`（非阻塞）。在 RGB 开发板上，`xSemaphoreTake(sem_vsync_end, portMAX_DELAY)` 受显示屏刷新周期限制（通常为 60 Hz → ≤ 17 ms）。

2. **ISR 安全性**：`disp_on_vsync_event` 和 `notify_lvgl_flush_ready` 在 ISR 上下文中运行。它们只使用 `FromISR` 类 FreeRTOS 原语。`disp_on_vsync_event` 返回 `high_task_awoken`，以便立即切换到已解除阻塞的 LVGL 任务。

3. **每次刷新必须且只能调用一次 flush-ready**：LVGL 的部分渲染模式会反复调用 `lvgl_flush_cb`。每次调用都必须恰好产生一次 `lv_display_flush_ready()`——不多也不少。漏掉它会导致 LVGL 死锁；调用两次则会破坏渲染状态。

4. **`bsp_accessFs` 中的 `disp_panel` 空值保护**：两个文件系统访问函数都会检查 `if (!disp_panel) return ESP_OK`，以安全处理面板初始化之前的早期启动阶段调用。

5. **刷新路径中不做动态分配**：绘制缓冲区在 `init_lvgl()` 期间一次性分配（见 [bsp_board_initialization_lvgl.md](bsp_board_initialization_lvgl.md)）。在 RGB 开发板上使用 `MALLOC_CAP_SPIRAM`（需要外部 PSRAM）。在 SPI/I80 开发板上使用 `MALLOC_CAP_DMA`（内部支持 DMA 的 SRAM）。刷新路径本身不进行任何动态分配。

---

## 相关文档

| 文档 | 关系 |
|---|---|
| [bsp_board_initialization.md](bsp_board_initialization.md) | 父模块：完整的开发板初始化流程与 `board_init()` 入口 |
| [bsp_board_initialization_lvgl.md](bsp_board_initialization_lvgl.md) | 同级模块：LVGL 初始化、绘制缓冲区分配、tick 定时器设置 |
| [bsp_board_initialization_touch.md](bsp_board_initialization_touch.md) | 同级模块：触摸控制器初始化，以及注册到同一个 `lv_display_t` 的 `touch_read_cb` |
| [bsp_display_drivers_spi.md](bsp_display_drivers_spi.md) | SPI 面板驱动（ILI9341、ST7796 SPI）——在 `init_lvgl()` 之前由 `board_init()` 调用 |
| [bsp_display_drivers_i80.md](bsp_display_drivers_i80.md) | Intel 8080 面板驱动（RM68120、ST7796 i80） |
| [bsp_display_drivers_rgb.md](bsp_display_drivers_rgb.md) | RGB 并行面板驱动（EK9716） |
| [docs/architecture/display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | 架构参考：SPI 与 RGB 驱动架构、方向/旋转计算、物理分辨率与逻辑分辨率 |
| [docs/guides/esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | 与缓冲区大小设定和分块写入模式相关的内存分配规则 |
