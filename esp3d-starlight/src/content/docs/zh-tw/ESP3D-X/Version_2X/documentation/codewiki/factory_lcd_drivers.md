---
title: "出廠 LCD 驅動程式"
---

# 出廠 LCD 驅動程式

## 總覽

`factory_lcd_drivers` 模組提供針對各開發板的顯示驅動程式，僅供 **出廠應用程式（Factory Application）** 使用——也就是製造階段燒錄的精簡 ESP-IDF 應用程式。每個驅動程式都是一個輕量且獨立完整的 C 檔案，負責初始化面板控制器、驅動背光，以及將出廠應用程式的 [`factory_graphics`](factory_graphics.md) 點陣化器（`gfx.c`）所產出的矩形像素區域繪製到畫面上。

這些驅動程式**刻意與主韌體堆疊隔離**：它們不依賴 LVGL、不呼叫 `esp3d_log`，且在原始 SPI master 即可滿足需求的情況下，不引入 `esp_lcd` 供應商驅動層。這讓出廠韌體保持精簡，並能在全新、未初始化的 flash 上完整開機。

在所有支援的開發板中，共涵蓋三種不同的硬體介面：

| 介面 | 控制器 | 開發板 |
|---|---|---|
| SPI | ILI9341 | `pibot_pendant_v1_0` |
| SPI | ST7796 | `esp32_3248s035c` · `esp32_3248s035r` · `esp32s3_bzm_tft35_gt911` |
| Intel 8080（I80） | RM68120 | `esp32s3_hmi43v3` |
| Intel 8080（I80） | ST7796 I80 | `esp32s3_zx3d50ce02s_usrc_4832` |
| RGB 並行 | ST7262 | `esp32s3_8048s043c` · `esp32s3_8048s050c` |

> **範圍說明：** 模組樹中的 `factory_lcd_drivers` 節點明確列出了 ST7796-SPI 與 ST7262 檔案。RM68120、ST7796-I80 與 ILI9341 驅動程式是 [`factory_hardware_drivers`](factory_app.md) 中的同級節點，但它們扮演完全相同的架構角色，因此在此一併記錄，以呈現完整的全貌。

---

## 架構

```mermaid
graph TD
    subgraph Factory_App["工廠應用程式"]
        GFX["gfx.c\n(像素光柵化器)"]
        MAIN["main.c\n(app_main)"]
    end

    subgraph LCD_Drivers["工廠 LCD 驅動程式"]
        ILI["ili9341.c\nSPI · pibot_pendant_v1_0"]
        ST7796_SPI["st7796.c\nSPI · 3248s035c/r · bzm_tft35"]
        RM["rm68120.c\nI80 · hmi43v3"]
        ST7796_I80["st7796_i80.c\nI80 · zx3d50ce02s"]
        ST7262["st7262.c\nRGB · 8048s043c/050c"]
    end

    subgraph HW_Components["共用硬體元件"]
        DISP_ST7262["disp_st7262\nhardware/drivers_video_rgb"]
        BSP_RM68120["disp_rm68120\nhardware/drivers_video_i80"]
        BSP_ST7796_I80["disp_st7796_i80\nhardware/drivers_video_i80"]
    end

    subgraph ESP_IDF["ESP-IDF"]
        SPI_MASTER["spi_master 驅動程式"]
        ESP_LCD["esp_lcd_rgb_panel"]
        GPIO["gpio 驅動程式"]
    end

    GFX -->|"flush(x0,y0,x1,y1,data,len)"| ILI
    GFX -->|"flush(...)"| ST7796_SPI
    GFX -->|"flush(...)"| RM
    GFX -->|"flush(...)"| ST7796_I80
    GFX -->|"flush(...)"| ST7262

    MAIN -->|"*_init() / *_backlight()"| ILI
    MAIN -->|"*_init() / *_backlight()"| ST7796_SPI
    MAIN -->|"*_init() / *_backlight()"| RM
    MAIN -->|"*_init() / *_backlight()"| ST7796_I80
    MAIN -->|"*_init() / *_backlight()"| ST7262

    ILI --> SPI_MASTER
    ST7796_SPI --> SPI_MASTER
    SPI_MASTER --> GPIO

    ST7262 --> DISP_ST7262
    DISP_ST7262 --> ESP_LCD
    ESP_LCD --> GPIO

    RM --> BSP_RM68120
    ST7796_I80 --> BSP_ST7796_I80
```

---

## 驅動程式家族

### 1 · SPI 家族（ILI9341 / ST7796）

所有以 SPI 連接的面板都共用相同的底層模式：一個靜態的 `spi_device_handle_t`、一個 DC（資料／命令）GPIO，以及三個以 `spi_device_polling_transmit` 為基礎建構的操作原語。

```mermaid
classDiagram
    class SPIDriver {
        <<SPI panel family>>
        -spi_device_handle_t spi_dev
        -lcd_cmd(uint8_t cmd)
        -lcd_data(const uint8_t* data, int len)
        -lcd_data_byte(uint8_t val)
        +init() esp_err_t
        +backlight(bool on)
        +flush(x0,y0,x1,y1,data*,len)
    }

    class ILI9341Driver {
        board: pibot_pendant_v1_0
        reset: software (cmd 0x01)
        inversion: ON (cmd 0x21)
        gamma: minimal (none)
    }

    class ST7796Driver_3248s035c {
        board: esp32_3248s035c
        reset: HW or SW (RST may be NC)
        pin_bit() guard for NC pin
        gamma: extended cmd set
    }

    class ST7796Driver_3248s035r {
        board: esp32_3248s035r
        reset: hardware only (RST wired)
        gamma: extended cmd set
    }

    class ST7796Driver_bzm {
        board: esp32s3_bzm_tft35_gt911
        reset: hardware only (RST wired)
        gamma: extended cmd set
    }

    SPIDriver <|-- ILI9341Driver
    SPIDriver <|-- ST7796Driver_3248s035c
    SPIDriver <|-- ST7796Driver_3248s035r
    SPIDriver <|-- ST7796Driver_bzm
```

#### 內部基本函式

| 功能 | DC 引腳狀態 | 用途 |
|---|---|---|
| `lcd_cmd(cmd)` | LOW (0) | 傳送位元組的命令暫存器位址 |
| `lcd_data(data, len)` | HIGH (1) | 傳送多位元組的資料內容 |
| `lcd_data_byte(val)` | HIGH (1) | 便利包裝函式——呼叫 `lcd_data(&val, 1)` |

這三個輔助函式在每個驅動程式檔案內皆為 `static`，絕不會對外暴露。

#### `pin_bit()` 防護——僅限 esp32_3248s035c

`esp32_3248s035c` 面板版本沒有 RST 線（`TFT_RST = GPIO_NUM_NC`）。若直接在位移運算式 `1ULL << PIN` 中使用編譯期常數 `GPIO_NUM_NC`（其值為 `-1`），即使已包在執行期的 `GPIO_IS_VALID_GPIO()` 防護之中，仍會觸發 `-Wshift-count-negative`。`pin_bit()` 輔助函式便是為了解決這個問題：

```c
static uint64_t pin_bit(gpio_num_t pin) {
    return GPIO_IS_VALID_GPIO(pin) ? (1ULL << pin) : 0ULL;
}
```

當 RST 為 `GPIO_NUM_NC` 時，驅動程式會退回使用軟體重設指令（`0x01`）並加上 150 ms 延遲，而不是翻轉該引腳。`esp32_3248s035r` 與 `esp32s3_bzm_tft35_gt911` 這兩種變體已連接 RST 線，不需要這個防護措施。

#### ILI9341 與 ST7796 的初始化差異

| 步驟 | ILI9341 | ST7796 |
|---|---|---|
| 重設 | 軟體重設（0x01）＋150 ms | 硬體 RST 引腳（10 ms 低電位／120 ms 高電位） |
| 顯示反相 | 開啟（指令 0x21） | 不需要 |
| Gamma 控制 | 無 | 擴充指令 0xF0＋表格 0xE0／0xE1 |
| 像素格式 | RGB565（0x55） | RGB565（0x55） |
| MADCTL 旋轉 | 4 項查詢表 | 相同的 4 項查詢表 |

---

### 2 · Intel 8080（I80）系列（RM68120／ST7796-I80）

開發板 `esp32s3_hmi43v3` 與 `esp32s3_zx3d50ce02s_usrc_4832` 使用 I80 並列匯流排控制器。這些開發板的出廠驅動程式**不會**重新實作面板通訊協定，而是委派給 `hardware/drivers_video_i80` 中的共用 BSP 元件（請參見 [`bsp_display_drivers_i80`](bsp_display_drivers_i80.md)），並只貢獻一個檔案：一個 ISR 安全的 flush 完成回呼函式。

```mermaid
sequenceDiagram
    participant GFX as gfx.c
    participant Driver as 工廠 I80 驅動程式
    participant BSP as disp_rm68120 / disp_st7796_i80
    participant ISR as IRAM_ATTR 回呼函式

    GFX->>Driver: flush(x0, y0, x1, y1, data, len)
    Driver->>BSP: esp_lcd_panel_draw_bitmap()
    Note over BSP: I80 DMA 傳輸開始
    BSP-->>ISR: 傳輸完成中斷觸發
    ISR->>Driver: xSemaphoreGiveFromISR()
    Driver-->>GFX: 已取得號誌量，flush 傳回
```

兩個 I80 回呼函式都遵循相同的 ISR 安全模式：

```c
static void IRAM_ATTR rm68120_flush_ready_cb(void) {
    BaseType_t xHigherPriorityTaskWoken = pdFALSE;
    xSemaphoreGiveFromISR(s_flush_done_sem, &xHigherPriorityTaskWoken);
    portYIELD_FROM_ISR(xHigherPriorityTaskWoken);
}
```

> **`IRAM_ATTR` 為必要**——這些回呼函式在中斷內容中執行。若將它們放在 flash(預設位置),當 ISR 期間發生 cache miss 時就會導致指令快取錯誤。

---

### 3 · RGB 並行系列(ST7262)

開發板 `esp32s3_8048s043c` 與 `esp32s3_8048s050c` 使用由 `esp_lcd_rgb_panel` 驅動的 16 位元 RGB 並行介面。出廠驅動程式是在共用 `disp_st7262` 元件(來自 `hardware/drivers_video_rgb`)之上的一層**薄封裝**(請參見 [`bsp_display_drivers_rgb`](bsp_display_drivers_rgb.md))——與主韌體對這些開發板所使用的元件完全相同。

與 SPI 系列的主要差異:

| 屬性 | SPI / I80 | RGB 並行 |
|---|---|---|
| 幀緩衝區 | 無(像素資料依指令串流輸出) | 常駐於 PSRAM |
| 傳輸機制 | 每個區域的指令＋資料序列 | `esp_lcd_panel_draw_bitmap()` 將資料複製到 PSRAM |
| DC 引腳 | 必須 | 不適用 |
| 面板預期的位元組順序 | 大端序(SPI 慣例) | 原生小端序 |
| 面板相依性 | 獨立(無共用元件) | 重用 `disp_st7262` 元件 |

#### 位元組交換需求

`gfx.c` 一律產生大端序的 RGB565 像素——這是所有 SPI 面板共用的慣例。ST7262 的 RGB 接線則期望原生小端序順序。驅動程式在 `st7262_flush()` 內部使用**靜態暫存緩衝區**來修正此問題:

```c
/* Swap into scratch — NOT in place.
 * gfx_hline()/gfx_fill_rect() fill their line buffer once and call
 * flush() once per row with the SAME buffer pointer. Swapping in place
 * would flip the bytes back and forth on every call, producing
 * alternating wrong-colour rows. */
static uint16_t scratch[SCREEN_WIDTH];
for (size_t i = 0; i < count; i++) {
    uint16_t v = data[i];
    scratch[i] = (uint16_t)((v >> 8) | (v << 8));
}
esp_lcd_panel_draw_bitmap(s_panel, x0, y0, x1 + 1, y1 + 1, scratch);
```

> 傳遞給 `flush()` 的 `len` 是**像素數量**，而非位元組數量。所有開發板的 `gfx.c` 實作都維持此一致性。

#### 方向

`esp32s3_8048s043c` 與 `esp32s3_8048s050c` 皆以原生橫向（landscape）方式安裝。`DISP_ST7262_ORIENTATION_LANDSCAPE` 是純直通設定——不會套用任何 `swap_xy` 或 `mirror` 轉換，實體解析度與邏輯解析度完全相同。這與 `esp32s3_4827s043c`（於主韌體 BSP 中另有文件說明）不同，後者旋轉了 90°，且實體／邏輯尺寸並不相同。完整的方向與旋轉計算方式請參見 [`display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)。

---

## 開發板與驅動程式對應關係

```mermaid
graph LR
    subgraph SPI_Boards["SPI 介面"]
        B1["pibot_pendant_v1_0\n320x240 ILI9341"]
        B2["esp32_3248s035c\n480x320 ST7796\nRST = NC"]
        B3["esp32_3248s035r\n480x320 ST7796\nRST 已接線"]
        B4["esp32s3_bzm_tft35_gt911\n480x320 ST7796\nRST 已接線"]
    end

    subgraph I80_Boards["Intel 8080 介面"]
        B5["esp32s3_hmi43v3\n800x480 RM68120"]
        B6["esp32s3_zx3d50ce02s_usrc_4832\n480x320 ST7796-I80"]
    end

    subgraph RGB_Boards["RGB 並行"]
        B7["esp32s3_8048s043c\n800x480 ST7262"]
        B8["esp32s3_8048s050c\n800x480 ST7262"]
    end

    B1 --> DRV_ILI["ili9341.c"]
    B2 --> DRV_ST7796["st7796.c"]
    B3 --> DRV_ST7796
    B4 --> DRV_ST7796
    B5 --> DRV_RM["rm68120.c"]
    B6 --> DRV_ST7796_I80["st7796_i80.c"]
    B7 --> DRV_ST7262["st7262.c"]
    B8 --> DRV_ST7262
```

---

## 初始化流程

所有 SPI 與 RGB 驅動程式都共用相同的生命週期，由 `app_main` 驅動：

```mermaid
flowchart TD
    START([app_main]) --> INIT["driver_init()"]
    INIT --> GPIO_CFG["設定 GPIO\nDC · LED · RST"]
    GPIO_CFG --> BL_OFF["背光關閉\ngpio_set_level(TFT_LED, 0)"]
    BL_OFF --> BUS_FREE["spi_bus_free()\n清除先前韌體\nSW_RESET 殘留的 SPI 狀態"]
    BUS_FREE --> BUS_INIT["spi_bus_initialize()"]
    BUS_INIT --> DEV_ADD["spi_bus_add_device()"]
    DEV_ADD --> RESET{"RST 有接線嗎？"}
    RESET -->|是| HW_RST["硬體重置\nRST 拉低 10ms 後再拉高 120ms"]
    RESET -->|否| SW_RST["軟體重置\nlcd_cmd(0x01) + 150ms"]
    HW_RST --> SLEEP_OUT["lcd_cmd(0x11) Sleep Out\n+ 120ms 延遲"]
    SW_RST --> SLEEP_OUT
    SLEEP_OUT --> MADCTL["MADCTL (0x36)\n旋轉方向取自 hw_config.h"]
    MADCTL --> COLMOD["COLMOD (0x3A) = 0x55\n16 位元 RGB565"]
    COLMOD --> GAMMA["Gamma 表格\n僅 ST7796：0xF0 / 0xE0 / 0xE1"]
    GAMMA --> DISP_ON["lcd_cmd(0x29) Display ON\n+ 50ms"]
    DISP_ON --> RETURN["將 esp_err_t 回傳給 app_main"]
    RETURN --> BL_ON["driver_backlight(true)\ngfx_init() 繼續執行"]

    style BUS_FREE fill:#fff3cd,stroke:#856404
    style RESET fill:#cfe2ff,stroke:#084298
```

> **SPI 巴士預先釋放：** 在 ESP-IDF 軟體重設之後，SPI2 週邊可能會保留先前的設定。在 `spi_bus_initialize()` 之前呼叫 `spi_bus_free()`，若本次開機程序從未初始化該巴士，則是一個防禦性的無操作（no-op）；若已初始化，則是必要的清理動作。

---

## 重新輸出流程（像素傳輸）

### SPI 重新輸出（ILI9341 / ST7796）

```mermaid
flowchart TD
    GFX["gfx.c 會呼叫 flush(x0, y0, x1, y1, data, len)"]
    GFX --> COL_CMD["lcd_cmd(0x2A)\n欄位址設定"]
    COL_CMD --> COL_DATA["lcd_data(col_bytes, 4)"]
    COL_DATA --> ROW_CMD["lcd_cmd(0x2B)\n列位址設定"]
    ROW_CMD --> ROW_DATA["lcd_data(row_bytes, 4)"]
    ROW_DATA --> MEM_CMD["lcd_cmd(0x2C)\n記憶體寫入"]
    MEM_CMD --> DC_HIGH["gpio_set_level(DC, 1)"]
    DC_HIGH --> LOOP{"剩餘位元組 > 0？"}
    LOOP -->|是| CHUNK["spi_device_polling_transmit\n每次最多傳輸 4096 位元組"]
    CHUNK --> LOOP
    LOOP -->|否| DONE([返回])
```

4096 位元組的分塊上限是由 ESP-IDF 的 SPI DMA 大小限制所決定。完整一頁 480×320 RGB565 畫面為 307 200 位元組，至少需要 75 個分塊。

### RGB parallel 刷新（ST7262）

```mermaid
flowchart TD
    GFX["gfx.c 呼叫 flush(x0, y0, x1, y1, data, len)"]
    GFX --> GUARD{"s_panel != NULL?"}
    GUARD -->|否| BAIL([提前返回 - 面板尚未就緒])
    GUARD -->|是| SWAP["將像素位元組交換後寫入 scratch[SCREEN_WIDTH]\n由大端序轉為本機小端序"]
    SWAP --> DRAW["esp_lcd_panel_draw_bitmap\n(panel, x0, y0, x1+1, y1+1, scratch)"]
    DRAW --> PSRAM["RGB 面板 DMA 將 scratch\n複製到 PSRAM 幀緩衝區"]
    PSRAM --> DONE([返回])
```

---

## 旋轉支援

所有 SPI 與 I80 控制器都透過 MADCTL 暫存器（`0x36`）支援四種方向。出廠驅動程式使用與主韌體相同的 MADCTL 位元值：

| `SCREEN_ROTATION` | MADCTL 值 | 說明 |
|---|---|---|
| `0` | `0x28` | 橫向（預設） |
| `1` | `0x48` | 直向 |
| `2` | `0xE8` | 橫向反轉 |
| `3` | `0x88` | 直向反轉 |

`SCREEN_ROTATION` 在 `hw_config.h` 中依開發板定義。查詢時套用的 `& 0x03` 遮罩可防止任何未預期值造成的存取越界。

---

## 與主韌體驅動程式的關係

出廠驅動程式刻意與主韌體的顯示堆疊相互鏡像——但彼此保持解耦：

```mermaid
graph TD
    subgraph Main_FW["主韌體（BSP / LVGL 路徑）"]
        DISP_ST7796_MAIN["disp_st7796/st7796.c\nesp_lcd 供應商驅動程式"]
        DISP_ST7262_MAIN["disp_st7262 元件\nRGB 面板"]
        DISP_ILI_MAIN["disp_ili9341/disp_ili9341_spi.c\nesp_lcd 供應商驅動程式"]
    end

    subgraph Factory_FW["出廠應用程式"]
        FACTORY_ST7796["出廠 st7796.c\n純 spi_master，無 esp_lcd"]
        FACTORY_ST7262["出廠 st7262.c\n封裝層，沿用 disp_st7262"]
        FACTORY_ILI["出廠 ili9341.c\n純 spi_master，無 esp_lcd"]
    end

    DISP_ST7796_MAIN -.->|"初始化序列鏡射"| FACTORY_ST7796
    DISP_ILI_MAIN -.->|"初始化序列鏡射"| FACTORY_ILI
    DISP_ST7262_MAIN -->|"原樣沿用"| FACTORY_ST7262

    style FACTORY_ST7262 fill:#d1e7dd,stroke:#0f5132
    style DISP_ST7262_MAIN fill:#d1e7dd,stroke:#0f5132
```

- **SPI 面板（ILI9341、ST7796）：** factory 直接在原始的 `spi_master` 驅動之上重新實作初始化序列。不會引入任何 `esp_lcd` 供應商抽象層或 `esp3d_log`。其初始化序列與 MADCTL/gamma 值都與主韌體驅動保持一致，使兩個應用程式能產生完全相同的視覺輸出。

- **RGB 並行（ST7262）：** factory **直接重複使用**未經修改的 `hardware/drivers_video_rgb/disp_st7262`。此元件沒有 LVGL 相依性，因此可以直接重複使用而無風險。

- **I80 面板（RM68120、ST7796-I80）：** factory 重複使用 `hardware/drivers_video_i80` 中共用的 I80 元件，僅額外提供 flush-ready 的 ISR 回呼。

---

## 與 gfx.c 的整合

factory 驅動程式完全是透過 [`gfx.c`](factory_graphics.md) 所預期的三函式介面來使用：

```c
/* Called once at startup by app_main */
esp_err_t <controller>_init(void);

/* Called after gfx_init() succeeds — turns on the backlight */
void <controller>_backlight(bool on);

/* Called by gfx_flush() — one call per scan line or filled rectangle */
void <controller>_flush(uint16_t x0, uint16_t y0,
                        uint16_t x1, uint16_t y1,
                        const uint16_t *data, size_t len);
```

`gfx.c` 是 `flush()` 的**唯一**呼叫者。它一律將 `len` 當作像素數量（而非位元組數）傳遞，且在所有開發板上都保持一致。`data` 指標可能指向一個在下次呼叫時會被重複使用的緩衝區——驅動程式不得原地修改它。（ST7262 的靜態暫存緩衝區正是為此而存在。）

---

## 設計限制

| 限制 | 理由 |
|---|---|
| 無 LVGL 相依性 | 工廠應用程式沒有 LVGL 堆疊；驅動程式必須自行獨立 |
| 不使用 `esp3d_log` | 讓工廠二進位檔獨立於主韌體的日誌子系統 |
| 無動態配置 | 所有驅動程式狀態皆為 `static`；驅動程式層不使用堆積（heap） |
| 4096 位元組的 SPI 區塊 | ESP-IDF SPI DMA 單次傳輸的大小上限；整頁（full-frame）blit 一律必須分塊處理 |
| I80 回呼函式加上 `IRAM_ATTR` | 由 ISR 內容呼叫；放在 flash 上會造成指令快取錯誤 |
| ST7262 flush 中的靜態暫存緩衝區 | 避免位元組交換在多次呼叫後破壞共用的 `gfx.c` 行緩衝區 |
| init 前先呼叫 `spi_bus_free()` | 清除 SW_RESET 後前一個韌體殘留的 SPI 週邊暫存器狀態 |
| 旋轉索引使用 `& 0x03` | 防止發生意外的 `SCREEN_ROTATION` 值時造成越界存取 |

---

## 相關文件

- [`factory_app.md`](factory_app.md) — 工廠應用程式的進入點與整體結構
- [`factory_core.md`](factory_core.md) — 工廠應用程式的核心邏輯（選單、更新動作、視覺回饋）
- [`factory_graphics.md`](factory_graphics.md) — 呼叫這些驅動程式的 `gfx.c` 像素點陣化器
- [`factory_touch.md`](factory_touch.md) — 觸控控制器附屬驅動程式
- [`factory_hardware_drivers.md`](factory_app.md) — 完整的工廠硬體驅動程式集合，包含 ILI9341、RM68120、ST7796-I80、按鍵、蜂鳴器與編碼器
- [`display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) — 主韌體的顯示架構：SPI 與 RGB 並列、實體／邏輯解析度、方向與旋轉計算
- [`bsp_display_drivers_spi.md`](bsp_display_drivers_spi.md) — 主韌體的 SPI 面板驅動程式（ILI9341、ST7796）
- [`bsp_display_drivers_rgb.md`](bsp_display_drivers_rgb.md) — 主韌體的 RGB 並列驅動程式（ST7262、EK9716、ILI9485）
- [`bsp_display_drivers_i80.md`](bsp_display_drivers_i80.md) — 主韌體的 I80 面板驅動程式（RM68120、ST7796-I80）
