---
title: "BSP 主機板初始化 — 顯示器更新管線"
---

# BSP 主機板初始化 — 顯示器更新管線

## 簡介

`bsp_board_initialization_display` 子模組為每個支援的主機板實作了 **LVGL 至硬體顯示器的更新（flush）管線**。它是 LVGL 繪圖引擎與底層面板控制器驅動之間的狹窄接合處，負責：

- 將已完成的 LVGL 繪圖緩衝區傳輸至實體顯示面板
- 在硬體傳輸完成時通知 LVGL（使其能重複使用該緩衝區）
- 擷取原始像素資料，供選擇性的螢幕截圖／快照功能使用
- 處理匯流排專屬的同步（RGB 的 VSYNC 號誌、SPI/I80 的 ISR 回呼）
- 在存取 SD 卡或 Flash 檔案系統期間暫時降低 RGB 像素時鐘（`bsp_accessFs` / `bsp_releaseFs`）

本模組**不**負責 LVGL 初始化、緩衝區配置或觸控輸入 — 這些屬於同層模組 [bsp_board_initialization_lvgl](bsp_board_initialization_lvgl.md) 與 [bsp_board_initialization_touch](bsp_board_initialization_touch.md)。

---

## 在 BSP 階層中的位置

```mermaid
graph TD
    HAL["硬體抽象層 (BSP)"]
    BI["bsp_board_initialization"]
    BID["bsp_board_initialization_display\n(目前模組)"]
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

See [bsp_board_initialization.md](bsp_board_initialization.md) for the full board initialisation sequence that calls into this module.

---

## 支援的開發板與顯示介面

Each board in scope uses a different physical bus to drive its panel controller. The bus type determines which flush-ready signalling mechanism is used.

| Board | Panel Controller | Bus Type | Flush-Ready Signal |
|---|---|---|---|
| `esp32s3_8048s070c` | EK9716 | RGB Parallel | `disp_on_vsync_event` (VSYNC ISR semaphore) |
| `esp32s3_bzm_tft35_gt911` | ST7796 | SPI | `notify_lvgl_flush_ready` (`on_color_trans_done`) |
| `esp32s3_hmi43v3` | RM68120 | Intel 8080 (I80) | `i80_flush_ready_cb` (driver callback) |
| `esp32s3_zx3d50ce02s_usrc_4832` | ST7796 i80 | Intel 8080 (I80) | `i80_flush_ready_cb` (driver callback) |
| `pibot_pendant_v1_0` | ILI9341 | SPI | `notify_lvgl_flush_ready` (`on_color_trans_done`) |

For hardware-level driver details (panel init commands, SPI clock, RGB timing) see:
- [bsp_display_drivers_spi.md](bsp_display_drivers_spi.md)
- [bsp_display_drivers_i80.md](bsp_display_drivers_i80.md)
- [bsp_display_drivers_rgb.md](bsp_display_drivers_rgb.md)

---

## 架構：三種 Flush 管線變體

All five boards share a single logical flush pipeline — they differ only in how the hardware signals "transfer complete" back to LVGL.

```mermaid
graph LR
    subgraph LVGL["LVGL（核心 1）"]
        RENDER["渲染引擎\nlv_refr_task"]
        FLUSH_CB["lvgl_flush_cb()"]
    end

    subgraph SPI_PATH["SPI 路徑\n（ILI9341 / ST7796 SPI）"]
        SPI_DRV["esp_lcd_panel_draw_bitmap()"]
        SPI_DONE["notify_lvgl_flush_ready()\non_color_trans_done 中斷"]
    end

    subgraph I80_PATH["I80 路徑\n（RM68120 / ST7796 i80）"]
        I80_DRV["esp_lcd_panel_draw_bitmap()"]
        I80_DONE["i80_flush_ready_cb()\n驅動程式刷新回呼"]
    end

    subgraph RGB_PATH["RGB 路徑\n（EK9716）"]
        RGB_SEM["sem_gui_ready /\nsem_vsync_end"]
        RGB_DRV["esp_lcd_panel_draw_bitmap()"]
        RGB_VSYNC["disp_on_vsync_event()\nVSYNC 中斷"]
    end

    RENDER -->|"繪製緩衝區已就緒"| FLUSH_CB
    FLUSH_CB -->|"SPI 面板"| SPI_DRV --> SPI_DONE -->|"lv_display_flush_ready()"| RENDER
    FLUSH_CB -->|"I80 面板"| I80_DRV --> I80_DONE -->|"lv_display_flush_ready()"| RENDER
    FLUSH_CB -->|"RGB 面板"| RGB_SEM -->|"等待 VSYNC"| RGB_DRV --> RGB_VSYNC -->|"lv_display_flush_ready()"| RENDER
```

---

## 核心函式參考

### `lvgl_flush_cb` — 所有主機板皆有

**函式簽名**（所有主機板）：
```c
static void lvgl_flush_cb(lv_display_t *disp, const lv_area_t *area, uint8_t *px_map);
```

這是透過 `lv_display_set_flush_cb()` 向 LVGL 註冊的唯一函式。當部分繪圖緩衝區已準備好可送至顯示器時，LVGL 便會在其繪圖任務中呼叫它。

**職責（依序）**：

1. **快照擷取**（依 `ESP3D_SNAPSHOT_FEATURE` 條件成立）：若正在進行螢幕截圖，則在資料送至面板之前，先將目前更新區域的像素資料以 120 位元組為單位寫入檔案。
2. **顏色位元組交換**（`DISPLAY_SWAP_COLOR_FLAG`）：當面板控制器期望的端序與 LVGL 內部格式不同時，可選擇使用 `lv_draw_sw_rgb565_swap()` 就地交換 RGB565 的位元組順序。
3. **匯流排類型同步**（僅限 RGB）：給出 `sem_gui_ready` 並等待 `sem_vsync_end`，使點陣圖傳輸與顯示器的 VSYNC 脈衝對齊（請參閱 [RGB 專屬章節](#disp_on_vsync_event--僅限-rgb-主機板)）。
4. **DMA 傳輸**：呼叫 `esp_lcd_panel_draw_bitmap()`，透過實體匯流排將像素緩衝區推送至面板控制器。
5. **更新完成通知**：對於 SPI 與 I80 主機板，此處**不會**呼叫 `lv_display_flush_ready()` — 而是延後至 DMA 傳輸完成時所觸發的 ISR 回呼（`notify_lvgl_flush_ready` 或 `i80_flush_ready_cb`）。對於 RGB 主機板，則在 `lvgl_flush_cb` 結束時（受 VSYNC 節流的傳輸之後）直接呼叫 `lv_display_flush_ready()`。

> ⚠️ **LVGL 執行緒規則**：`lvgl_flush_cb` 在 LVGL 任務內於核心 1 上執行。快照寫入路徑使用 FreeRTOS 互斥鎖（`g_snapshot.mutex`），並搭配非阻塞的 `xSemaphoreTake(..., 0)`，以避免在快照系統不可用時使 LVGL 任務停滯。

---

### `notify_lvgl_flush_ready` — 僅限 SPI 主機板

**主機板**：`esp32s3_bzm_tft35_gt911`、`pibot_pendant_v1_0`

**函式簽名**：
```c
static bool notify_lvgl_flush_ready(esp_lcd_panel_io_handle_t panel_io,
                                    esp_lcd_panel_io_event_data_t *edata,
                                    void *user_ctx);
```

註冊為 `esp_lcd_panel_io` 控制代碼上的 `on_color_trans_done` 回呼。當點陣圖的 DMA 傳輸完成時，ESP-IDF 的 SPI LCD 驅動會在其 ISR 中觸發此回呼。`user_ctx` 內含在 `init_lvgl()` 期間所設定的 `lv_display_t *` 指標。

```c
lv_display_flush_ready((lv_display_t *)user_ctx);
return false;  // no high-priority task woken
```

此呼叫會解除 LVGL 繪圖排程器的阻塞，使其能立即開始下一幀或部分更新。

---

### `i80_flush_ready_cb` — 僅限 I80 主機板

**主機板**：`esp32s3_hmi43v3`、`esp32s3_zx3d50ce02s_usrc_4832`

**函式簽名**：
```c
static void i80_flush_ready_cb(void);
```

在設定階段以函式指標的形式傳入主機板專屬的 I80 顯示器驅動（例如 `disp_rm68120_configure(&cfg, i80_flush_ready_cb)`）。I80 驅動會在其傳輸完成的 ISR 中呼叫它。由於 I80 驅動包裝層抽象化了回呼類型，此函式不接受任何參數，而是直接使用模組靜態的 `lvgl_display` 指標：

```c
lv_display_flush_ready(lvgl_display);
```

這有別於 SPI 路徑（該路徑透過 `user_ctx` 傳遞顯示器指標）。兩種機制達成相同效果：在 DMA 完成後解除 LVGL 繪圖任務的阻塞。

---

### `disp_on_vsync_event` — 僅限 RGB 主機板

**主機板**：`esp32s3_8048s070c`

**函式簽名**：
```c
static bool disp_on_vsync_event(esp_lcd_panel_handle_t panel,
                                const esp_lcd_rgb_panel_event_data_t *event_data,
                                void *user_data);
```

透過 `esp_lcd_rgb_panel_register_event_callbacks()` 註冊為 RGB 面板上的 `.on_vsync` 事件回呼。與 SPI/I80 面板不同，RGB 面板會從單一幀緩衝區持續串流像素資料。這意味著 `esp_lcd_panel_draw_bitmap()` 呼叫會寫入目前正在掃描輸出的緩衝區；若無同步機制，DMA 掃描輸出引擎可能讀到僅部分更新的緩衝區，造成可見的畫面撕裂。

VSYNC 回呼實作了雙號誌交握：

| 步驟 | LVGL 任務 | VSYNC ISR |
|---|---|---|
| 1 | 繪圖完成，呼叫 `lvgl_flush_cb` | — |
| 2 | `xSemaphoreGive(sem_gui_ready)` | — |
| 3 | `xSemaphoreTake(sem_vsync_end, MAX_DELAY)` — **阻塞** | — |
| 4 | — | `xSemaphoreTakeFromISR(sem_gui_ready)` — 非阻塞 |
| 5 | — | `xSemaphoreGiveFromISR(sem_vsync_end)` — 解除 LVGL 阻塞 |
| 6 | `esp_lcd_panel_draw_bitmap()` — 安全：掃描輸出剛開始新幀 | — |
| 7 | `lv_display_flush_ready()` | — |

`BaseType_t high_task_awoken` 傳回值可讓 FreeRTOS 在給出 `sem_vsync_end` 喚醒了較高優先權任務時，於 ISR 內容中立即切換回 LVGL 任務。

---

### `bsp_accessFs` / `bsp_releaseFs` — 僅限 RGB 主機板

**主機板**：`esp32s3_8048s070c`
**條件**：`ESP3D_PATCH_FS_ACCESS_RELEASE`

```c
esp_err_t bsp_accessFs(void);
esp_err_t bsp_releaseFs(void);
```

在 RGB 主機板上，像素時鐘（`DISPLAY_PCLK_FREQ_HZ`）與 SD/Flash 的 SPI 時鐘共用 GPIO 路由或匯流排頻寬。在全速像素時鐘下，並行的 SPI 檔案系統存取會造成資料損毀或 DMA 停滯。這兩個函式由 `ESP3DFlash::accessFS()` 與 `ESP3DSd::accessFS()`（宣告於 `board_init.h`）呼叫，以便在檔案系統操作前降低像素時鐘，並在操作後將其還原。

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

兩個函式都會防範 `disp_panel` 控制代碼為 `NULL` 的情況（若面板從未初始化，則靜默地回傳 `ESP_OK`）。時鐘變更後的 `vTaskDelay` 可讓顯示器 PLL 在檔案系統存取開始或繪圖恢復之前穩定下來。

---

## 資料流圖

### SPI 管線（`pibot_pendant_v1_0`、`esp32s3_bzm_tft35_gt911`）

```mermaid
sequenceDiagram
    participant LVGL as LVGL 繪圖任務 (Core 1)
    participant FCB as lvgl_flush_cb()
    participant SNAP as 快照寫入器 (選擇性)
    participant SPI as esp_lcd SPI 驅動 (DMA)
    participant ISR as notify_lvgl_flush_ready() [ISR]

    LVGL->>FCB: 以繪圖緩衝區與區域呼叫
    FCB->>SNAP: 將像素寫入檔案 (若在擷取中)
    FCB->>FCB: rgb565_swap (若有 DISPLAY_SWAP_COLOR_FLAG)
    FCB->>SPI: esp_lcd_panel_draw_bitmap()
    Note over SPI: DMA 傳輸進行中
    SPI-->>ISR: on_color_trans_done 回呼
    ISR->>LVGL: lv_display_flush_ready()
    Note over LVGL: 已排程下一幀 / 部分更新
```

### Intel 8080 管線（`esp32s3_hmi43v3`、`esp32s3_zx3d50ce02s_usrc_4832`）

```mermaid
sequenceDiagram
    participant LVGL as LVGL 繪圖渲染任務（核心 1）
    participant FCB as lvgl_flush_cb()
    participant SNAP as Snapshot 寫入器（可選）
    participant I80 as esp_lcd I80 驅動程式（DMA）
    participant ISR as i80_flush_ready_cb() [ISR]

    LVGL->>FCB: 以繪圖緩衝區 + 區域進行呼叫
    FCB->>SNAP: 將像素寫入檔案（若在擷取中）
    FCB->>FCB: rgb565_swap（若為 DISPLAY_SWAP_COLOR_FLAG）
    FCB->>I80: esp_lcd_panel_draw_bitmap()
    Note over I80: I80 並行 DMA 傳輸
    I80-->>ISR: 傳輸完成回呼
    ISR->>LVGL: lv_display_flush_ready()
```

### RGB 平行管線（`esp32s3_8048s070c`）

```mermaid
sequenceDiagram
    participant LVGL as LVGL 繪圖任務 (Core 1)
    participant FCB as lvgl_flush_cb()
    participant SNAP as 快照寫入器 (選擇性)
    participant SEM as 號誌對
    participant RGB as RGB 面板 DMA 掃描輸出
    participant VSYNC as disp_on_vsync_event() [ISR]

    LVGL->>FCB: 以繪圖緩衝區與區域呼叫
    FCB->>SNAP: 將像素寫入檔案 (若在擷取中)
    FCB->>FCB: rgb565_swap (若有 DISPLAY_SWAP_COLOR_FLAG)
    FCB->>SEM: xSemaphoreGive(sem_gui_ready)
    FCB->>SEM: xSemaphoreTake(sem_vsync_end, MAX_DELAY)
    Note over FCB,SEM: 阻塞中 - 等待 VSYNC 脈衝
    RGB-->>VSYNC: VSYNC ISR 觸發
    VSYNC->>SEM: TakeFromISR(sem_gui_ready)
    VSYNC->>SEM: GiveFromISR(sem_vsync_end)
    SEM-->>FCB: 解除阻塞
    FCB->>RGB: esp_lcd_panel_draw_bitmap()
    FCB->>LVGL: lv_display_flush_ready()
```

> **為何 VSYNC 同步很重要**：RGB DMA 引擎會持續不斷地將幀緩衝區掃描輸出。若沒有號誌（semaphore）閘門，LVGL 可能會開始將新的像素寫入 DMA 目前正在讀取的同一個緩衝區，進而產生水平撕裂。這對號誌可確保點陣圖寫入會在 VSYNC 邊緣之後立即發生 —— 也就是整個幀週期中最安全的時間點。

---

## 快照功能整合

當在建置時啟用 `ESP3D_SNAPSHOT_FEATURE` 時，每個 `lvgl_flush_cb` 實作都會包含一段內嵌的像素擷取路徑。LVGL 以局部模式（partial mode，逐區域）算繪，因此快照會跨多次 flush 呼叫累積資料，直到 `captured_pixels >= expected_pixels` 為止。

```mermaid
flowchart TD
    START["呼叫 lvgl_flush_cb()"]
    SNAP_CHECK{g_snapshot.ongoing?}
    MUTEX_TRY{"xSemaphoreTake\n(mutex, 0)"}
    WRITE["以 120 位元組區塊執行 fwrite()"]
    WRITE_ERR{寫入錯誤?}
    COMPLETE{"captured_pixels\n≥ expected_pixels?"}
    DONE_SNAP["g_snapshot.ongoing = false\ng_snapshot.error = true/false"]
    CONTINUE["色彩交換 + 匯流排傳輸\n(一般 flush 路徑)"]

    START --> SNAP_CHECK
    SNAP_CHECK -->|否| CONTINUE
    SNAP_CHECK -->|是| MUTEX_TRY
    MUTEX_TRY -->|失敗 - 跳過| CONTINUE
    MUTEX_TRY -->|已取得| WRITE
    WRITE --> WRITE_ERR
    WRITE_ERR -->|是 - 設定錯誤並中止| DONE_SNAP
    WRITE_ERR -->|否| COMPLETE
    COMPLETE -->|是 - 擷取完成| DONE_SNAP
    COMPLETE -->|否 - 還有區域待處理| CONTINUE
    DONE_SNAP --> CONTINUE
```

**Key constraints**:
- The mutex is taken **non-blocking** (`timeout = 0`) to guarantee the LVGL task is never stalled waiting for snapshot state.
- File writes use fixed 120-byte chunks to stay within ESP32 safe stack and heap allocation patterns (see [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)).
- On error, both `g_snapshot.error` and `g_snapshot.ongoing` are set to stop the capture without crashing.
- Pixel size is determined at runtime from `sizeof(lv_color_t)` (2 bytes for RGB565, 4 bytes for ARGB8888).

---

## RGB FS-Access 修補流程

This flow applies only to boards using the RGB parallel interface (`esp32s3_8048s070c`) when `ESP3D_PATCH_FS_ACCESS_RELEASE` is defined.

```mermaid
sequenceDiagram
    participant FS as ESP3DFlash / ESP3DSd
    participant BSP as bsp_accessFs / bsp_releaseFs
    participant RGB as RGB 面板驅動程式（EK9716）

    FS->>BSP: bsp_accessFs()
    BSP->>RGB: esp_lcd_rgb_panel_set_pclk(DISPLAY_PATCH_FS_FREQ_HZ)
    BSP->>BSP: vTaskDelay - 時鐘穩定
    BSP-->>FS: ESP_OK
    FS->>FS: SD 卡 / Flash 讀取或寫入
    FS->>BSP: bsp_releaseFs()
    BSP->>RGB: esp_lcd_rgb_panel_set_pclk(DISPLAY_PCLK_FREQ_HZ)
    BSP->>BSP: vTaskDelay - 時鐘穩定
    BSP-->>FS: ESP_OK
```

---

## 元件互動圖

```mermaid
graph LR
    subgraph BSP["開發板 BSP - board_init.c"]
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

    subgraph DRIVERS["面板驅動程式"]
        SPI_DRV["disp_ili9341_spi\ndisp_st7796_spi"]
        I80_DRV["disp_rm68120\ndisp_st7796_i80"]
        RGB_DRV["disp_ek9716"]
    end

    subgraph FS_LAYER["檔案系統層"]
        ESP3DFLASH["ESP3DFlash\nESP3DSd"]
    end

    LDISP -->|flush 回呼| LFC
    LFC -->|SPI 開發板| SPI_DRV
    LFC -->|I80 開發板| I80_DRV
    LFC -->|通過 VSYNC 閘門後的 RGB 開發板| RGB_DRV

    SPI_DRV -->|on_color_trans_done ISR| NLFR --> LFR
    I80_DRV -->|傳輸完成回呼| I80CB --> LFR
    RGB_DRV -->|VSYNC ISR| VSYNC
    VSYNC -->|釋放 sem_vsync_end| LFC
    LFC -->|僅限 RGB 開發板| LFR

    ESP3DFLASH -->|FS 操作前| AFS
    AFS -->|set_pclk 節流 / 還原| RGB_DRV
```

---

## 建置時功能防護

| 防護巨集 | 對本模組的影響 |
|---|---|
| `ESP3D_DISPLAY_FEATURE` | 整個 flush 管線僅在值為 `1` 時才編譯。若為 `0`，存取子函式會傳回 `NULL`。 |
| `ESP3D_SNAPSHOT_FEATURE` | `lvgl_flush_cb` 內的像素擷取區塊採條件式編譯。 |
| `ESP3D_PATCH_FS_ACCESS_RELEASE` | `bsp_accessFs()` / `bsp_releaseFs()` 僅在值為 `1`（RGB 開發板）時才編譯。 |
| `DISPLAY_SWAP_COLOR_FLAG` | 各開發板的設定常數；值為 `0` 時會完全跳過 `lv_draw_sw_rgb565_swap()` 呼叫。 |
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG` | 控制 `init_lvgl()`（同層模組）中的緩衝區數量；單緩衝與雙緩衝的 flush 路徑完全相同。 |

---

## 關鍵設計限制

1. **LVGL 單執行緒規則**：`lvgl_flush_cb` 絕不可讓 LVGL 任務阻塞無上限的時間。快照互斥鎖使用 `xSemaphoreTake(..., 0)`（非阻塞）。在 RGB 開發板上，`xSemaphoreTake(sem_vsync_end, portMAX_DELAY)` 的等待時間受限於顯示器更新週期（通常為 60 Hz → ≤ 17 ms）。

2. **ISR 安全性**：`disp_on_vsync_event` 與 `notify_lvgl_flush_ready` 在 ISR 內容中執行。它們只使用 `FromISR` 系列的 FreeRTOS 原語。`disp_on_vsync_event` 會傳回 `high_task_awoken`，以便立即切換內容到已解除阻塞的 LVGL 任務。

3. **每次 flush 必須恰好呼叫一次 flush-ready**：LVGL 的局部算繪模式會反覆呼叫 `lvgl_flush_cb`。每次呼叫都必須恰好產生一次 `lv_display_flush_ready()` —— 不可多也不可少。漏掉會造成 LVGL 死鎖；呼叫兩次則會破壞算繪狀態。

4. **`bsp_accessFs` 中的 `disp_panel` 空值防護**：兩個 FS 存取函式都會檢查 `if (!disp_panel) return ESP_OK`，以安全處理在面板初始化之前的開機早期階段所發生的呼叫。

5. **flush 路徑中不做動態配置**：繪圖緩衝區只在 `init_lvgl()` 期間配置一次（請參見 [bsp_board_initialization_lvgl.md](bsp_board_initialization_lvgl.md)）。在 RGB 開發板上使用 `MALLOC_CAP_SPIRAM`（需要外部 PSRAM）。在 SPI／I80 開發板上使用 `MALLOC_CAP_DMA`（內部具 DMA 能力的 SRAM）。flush 路徑本身完全沒有任何動態配置。

---

## 相關文件

| 文件 | 關係 |
|---|---|
| [bsp_board_initialization.md](bsp_board_initialization.md) | 上層模組：完整的開發板初始化順序與 `board_init()` 進入點 |
| [bsp_board_initialization_lvgl.md](bsp_board_initialization_lvgl.md) | 同層：LVGL 初始化、繪圖緩衝區配置、tick 計時器設定 |
| [bsp_board_initialization_touch.md](bsp_board_initialization_touch.md) | 同層：觸控控制器初始化，以及註冊到同一個 `lv_display_t` 的 `touch_read_cb` |
| [bsp_display_drivers_spi.md](bsp_display_drivers_spi.md) | SPI 面板驅動程式（ILI9341、ST7796 SPI）—— 在 `init_lvgl()` 之前由 `board_init()` 呼叫 |
| [bsp_display_drivers_i80.md](bsp_display_drivers_i80.md) | Intel 8080 面板驅動程式（RM68120、ST7796 i80） |
| [bsp_display_drivers_rgb.md](bsp_display_drivers_rgb.md) | RGB 並列面板驅動程式（EK9716） |
| [docs/architecture/display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | 架構參考：SPI 與 RGB 驅動程式架構、方向／旋轉計算、實體與邏輯解析度 |
| [docs/guides/esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | 與緩衝區大小及區塊寫入模式相關的記憶體配置規則 |
