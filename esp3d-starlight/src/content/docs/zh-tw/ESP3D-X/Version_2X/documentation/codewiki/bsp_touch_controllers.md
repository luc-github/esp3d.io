---
title: "BSP 觸控控制器"
---

# BSP 觸控控制器

## 簡介

`bsp_touch_controllers` 模組為所有支援的板子版本提供一套統一的觸控螢幕輸入硬體驅動程式。它是 BSP
堆疊中最底層的觸控層，位於觸控控制器晶片與
[BSP 主機板初始化](bsp_bsp_board_initialization.md) 層之間，後者負責將觸控資料橋接到 LVGL
輸入裝置框架。

四個獨立的驅動程式涵蓋了支援板子上所部署的各種觸控控制器：

| 驅動程式 | 技術 | 匯流排 | 典型板子 |
|--------|-----------|-----|----------------|
| `touch_ft5x06` | 電容式 — FocalTech FT5x06 系列 | I2C | `esp32_3248s035c`、`esp32s3_hmi43v3`、`esp32s3_zx3d50ce02s_usrc_4832` |
| `touch_ft6336u` | 電容式 — FocalTech FT6336U | I2C | `esp32s3_4827s043c` |
| `touch_gt911` | 電容式 — Goodix GT911 | I2C | `esp32s3_bzm_tft35_gt911`、`esp32s3_8048*` 系列 |
| `touch_xpt2046` | 電阻式 — XPT2046 | SPI（與顯示器共用） | `esp32_2432s028r`、`esp32_3248s035r`、`pibot_pendant_v1_0` |

四個驅動程式都具備**完全相同的公開 API 形式**（`configure` / `read` / `get_x_max` /
`get_y_max` / `deinit`），因此板級程式碼可以在不更動 LVGL 整合層的情況下替換控制器。

---

## 架構

### 模組在 BSP 堆疊中的位置

`bsp_touch_controllers` 模組只依賴 ESP-IDF 週邊驅動程式（I2C、SPI、GPIO）與 `esp3d_log`。它僅由
各板子專屬的 `board_init.c` 檔案使用，這些檔案會將觸控資料接到 LVGL 的 `lv_indev_t` 指標裝置。

```mermaid
graph TD
    subgraph bsp_touch_controllers ["BSP 觸控控制器（本模組）"]
        FT5["touch_ft5x06\nFocalTech FT5x06\nI2C 電容式"]
        FT6["touch_ft6336u\nFocalTech FT6336U\nI2C 電容式"]
        GT9["touch_gt911\nGoodix GT911\nI2C 電容式"]
        XPT["touch_xpt2046\nXPT2046\nSPI 電阻式"]
    end

    subgraph idf ["ESP-IDF 週邊驅動程式"]
        I2C["driver/i2c"]
        SPI["driver/spi_master"]
        GPIO["driver/gpio"]
    end

    subgraph bsp_board ["BSP 主機板初始化"]
        BSP["board_init.c（每塊板子）\ninit_touch_controller()\ntouch_read_cb()"]
    end

    subgraph lvgl_input ["LVGL 輸入裝置（Core 1）"]
        INDEV["lv_indev_t\nLV_INDEV_TYPE_POINTER\n10 ms 讀取計時器"]
    end

    ACT["activity_manager\n喚醒仲裁"]

    FT5 --> I2C & GPIO
    FT6 --> I2C & GPIO
    GT9 --> I2C & GPIO
    XPT --> SPI & GPIO

    BSP --> FT5 & FT6 & GT9 & XPT
    BSP --> INDEV
    BSP --> ACT
```

### 在 BSP 模組樹中的位置

```mermaid
graph LR
    HAL["硬體抽象層"]
    BSP["bsp"]
    BBI["bsp_bsp_board_initialization"]
    BTC["bsp_touch_controllers\n（目前模組）"]
    BSD_SPI["bsp_display_drivers_spi"]
    BSD_I80["bsp_display_drivers_i80"]
    BSD_RGB["bsp_display_drivers_rgb"]
    BUS["bsp_bus_drivers"]
    IOX["bsp_io_expanders"]
    PHY["bsp_physical_inputs"]

    HAL --> BSP
    BSP --> BBI
    BSP --> BTC
    BSP --> BSD_SPI
    BSP --> BSD_I80
    BSP --> BSD_RGB
    BSP --> BUS
    BSP --> IOX
    BSP --> PHY

    BBI --> BTC
    BBI --> BUS
```

---

## 驅動程式說明

### touch_ft5x06 — FocalTech FT5x06 系列（I2C 電容式）

**原始碼：** `hardware/common/drivers/touch_ft5x06/`

FT5x06 驅動程式針對 FocalTech FT5206/FT5306/FT5406 及相容 IC。所有暫存器位址皆為 8 位元。

**主要特性：**
- 初始化時會探測以 0 結尾、最多兩個候選 I2C 位址的串列——依電阻 pulls 不同，板子出廠時可能採用
  其中任一位址。
- 在探測迴圈中，將原廠建議的校準門檻值（`THGROUP`、`THPEAK`、`THCAL`、`THWATER`、
  `THTEMP`、`THDIFF`、`PERIODACTIVE`、`PERIODMONITOR`）寫入每個候選位址；第一個回應 ACK
  的位址即被採用。
- 可從裝置本身自動探索螢幕解析度：當設定中的 `x_max`/`y_max` 為 0 時，會進入測試模式
  （`FT5X06_TEST_STATE`）並讀取暫存器 `0x0C–0x0F`。
- 中斷腳只作為**提示**——ISR 會設定 `volatile bool _touch_active`；真正的依據是 I2C 暫存器。
- 所有交易均使用 50 ms 的 I2C 逾時，以避免阻塞 LVGL 任務。

**初始化時序：**
1. 先將 INT 腳拉低（輸出模式），作為重設前的位址選擇。
2. 翻轉 RST 腳：LOW（10 ms）→ HIGH（10 ms）。
3. 將 INT 腳重新設定為浮空輸入，並掛上下降緣 ISR。
4. 走訪 `i2c_addr[]`：寫入校準暫存器、讀取 Vendor/Firmware ID。第一個成功的即為採用者。
5. 若 `x_max`/`y_max` == 0：在測試模式下讀取解析度暫存器，之後恢復為正常運作模式。
6. 若有設定，則對軸向上限套用 `swap_xy`。

---

### touch_ft6336u — FocalTech FT6336U（I2C 電容式）

**原始碼：** `hardware/common/drivers/touch_ft6336u/`

FT6336U 是適用於較小面板的單一固定位址電容式控制器。

**主要特性：**
- 單一 I2C 位址（無探測迴圈）。使用**實際的暫存器讀取** Chip ID（`0xA3`）作為裝置 ping，
  因為在 ESP-IDF 舊版 I2C 驅動程式下，零長度的 I2C 寫入不可靠，即使裝置存在也會回傳
  `ESP_ERR_TIMEOUT`。
- **中斷＋狀態追蹤的混合模式：** FT6336U 在手指放開時不一定會觸發中斷。驅動程式會保留
  `_was_pressed` 旗標，並持續輪詢暫存器直到觀察到 `touch_points == 0`，確保 LVGL 一律收到
  乾淨的 `LV_INDEV_STATE_RELEASED` 狀態轉換。
- 有接 INT 腳時支援中斷模式（`FT6336U_INTERRUPT_MODE = 1`），當 `int_pin == -1` 時則退回
  純輪詢模式（`FT6336U_INTERRUPT_MODE = 0`）。
- ping 之前必須先執行硬體重設時序——裝置處於重設狀態時不會在 I2C 上回應。

**放開偵測邏輯：**

```
ISR fires  → _touch_active = true
           → read registers → is_pressed = true → _was_pressed = true
Next tick  → _touch_active = false  BUT _was_pressed = true → still read registers
           → touch_points = 0 → is_pressed = false → _was_pressed = false → stop polling
```

---

### touch_gt911 — Goodix GT911（I2C 電容式）

**原始碼：** `hardware/common/drivers/touch_gt911/`

GT911 是廣泛用於較大尺寸 ESP32-S3 面板的五點電容式觸控控制器。所有暫存器位址皆為 16 位元。

**主要特性：**
- **透過 INT 腳進行位址選擇：** GT911 在硬體重設期間取樣 INT 腳的位準以決定其 I2C 位址。
  驅動程式在翻轉 RST 期間將 INT 保持為低電位（預設選到 0x5D），之後再將 INT 重新設定為
  中斷輸入。
- 透過讀取 Product ID 暫存器（`0x8140`）來探測以 0 結尾的候選位址串列。
- 當設定值為 0 時，會從 `GT911_XY_MAX_REG`（`0x8048`）自動探索解析度。此 4 位元組暫存器的
  第 0–1 位元組為 X-max（小端序），第 2–3 位元組為 Y-max。
- 狀態暫存器 `0x814E`：bit 7 = 緩衝區已就緒，bit 3:0 = 有效觸控點數量。驅動程式**必須在每次
  讀取後寫入 0 到 `0x814E`** 以確認緩衝區；否則會導致中斷線停滯。
- 所有 I2C 交易都使用 16 位元位址前置（兩個暫存器位址位元組）。

**I2C 位址選擇摘要：**

| RST 期間的 INT 位準 | I2C 位址 |
|----------------------|------------|
| LOW（驅動程式預設） | 0x5D |
| HIGH | 0x14 |

---

### touch_xpt2046 — XPT2046（SPI 電阻式）

**原始碼：** `hardware/common/drivers/touch_xpt2046/`

XPT2046 是電阻式 ADC 觸控控制器。它與 I2C 電容式驅動程式有根本上的差異：沒有內部事件緩衝區、
需要壓力驗證，且與顯示器共用 SPI 匯流排。

**主要特性：**
- **SPI 匯流排由板級程式碼擁有。** 驅動程式在設定時會收到一個函式指標
  `touch_xpt2046_read_reg12_fn_t`。板子的 `touch_xpt2046_def.h` 會提供使用
  `spi_device_transmit()` 的 static inline 實作。XPT2046 透過 `spi_bus_add_device()` 以第二個
  裝置的身分加入到顯示器的 SPI 匯流排上。
- **不使用 ISR。** IRQ 腳在每個讀取週期以 `gpio_get_level()` 同步取樣。
- **壓力驗證：** 讀取 `CMD_Z1_READ` 與 `CMD_Z2_READ`，並計算 `z = z1 + 4095 − z2`。
  若 `z < touch_threshold`，則該次讀取被捨棄。
- 原始 ADC 值為 12 位元（0–4095）。`invert_x`/`invert_y` 是以 4095（ADC 範圍）為基準做鏡像，
  而非以 `x_max`（面板解析度）為基準。
- 沒有座標自動探索功能——`x_max`/`y_max` 一律必須在設定中指定。

**SPI 交易格式（半雙工）：**
```
┌──────────────┬─────────────────────────────┐
│  CMD (8-bit) │  RX 16-bit → right-shift 3  │
└──────────────┴─────────────────────────────┘
```

---

## 公開 API

四個驅動程式都提供相同的五個函式介面：

```c
/* Initialize the controller.
 * Must be called after the underlying bus (I2C or SPI) is ready.
 * Safe to call only once — subsequent calls return ESP_OK immediately. */
esp_err_t touch_xxx_configure(const touch_xxx_config_t *config);

/* Read current touch state. Non-blocking.
 * Called from touch_read_cb() at ~10 ms intervals on Core 1.
 * Returns { is_pressed=false, x=-1, y=-1 } when idle. */
touch_xxx_data_t touch_xxx_read(void);

/* Return the configured or auto-discovered horizontal resolution. */
uint16_t touch_xxx_get_x_max(void);

/* Return the configured or auto-discovered vertical resolution. */
uint16_t touch_xxx_get_y_max(void);

/* Release GPIO ISR handler and reset internal driver state.
 * Subsequent calls to touch_xxx_read() return not-pressed. */
void touch_xxx_deinit(void);
```

### 回傳資料結構（四個驅動程式完全相同）

```c
typedef struct {
    bool    is_pressed;   /* true while the panel is being touched */
    int16_t x;            /* logical X coordinate; -1 when not pressed */
    int16_t y;            /* logical Y coordinate; -1 when not pressed */
} touch_xxx_data_t;
```

---

## 設定資料結構

### FT5x06 與 GT911 — I2C、多位址探測

```c
typedef struct {
    uint8_t     i2c_addr[3];   /* 0-terminated list of candidate I2C addresses  */
    i2c_port_t  i2c_port;      /* ESP-IDF I2C port number                        */
    int         i2c_clk_speed; /* I2C bus clock in Hz                            */
    int8_t      rst_pin;       /* RST GPIO; -1 = not wired                       */
    int8_t      int_pin;       /* INT GPIO; -1 = pure polling mode               */
    bool        swap_xy;       /* swap logical X and Y axes                      */
    bool        invert_x;      /* mirror on X axis                               */
    bool        invert_y;      /* mirror on Y axis                               */
    uint16_t    x_max;         /* horizontal resolution; 0 = auto-discover       */
    uint16_t    y_max;         /* vertical resolution;   0 = auto-discover       */
} touch_ft5x06_config_t;
/* touch_gt911_config_t has the same field layout */
```

### FT6336U — I2C、單一位址

```c
typedef struct {
    uint8_t     i2c_addr;      /* fixed I2C address (not a probe list)  */
    i2c_port_t  i2c_port;
    int         i2c_clk_speed;
    int8_t      rst_pin;
    int8_t      int_pin;
    bool        swap_xy;
    bool        invert_x;
    bool        invert_y;
    uint16_t    x_max;
    uint16_t    y_max;
} touch_ft6336u_config_t;
```

### XPT2046 — SPI 電阻式

```c
/* Board-supplied SPI read callback: sends one 8-bit command, returns 12-bit result */
typedef uint16_t (*touch_xpt2046_read_reg12_fn_t)(uint8_t reg);

typedef struct {
    int8_t                          irq_pin;          /* IRQ GPIO; -1 = not wired           */
    touch_xpt2046_read_reg12_fn_t   read_reg12_fn;    /* board-supplied SPI read callback    */
    uint16_t                        touch_threshold;  /* minimum pressure z to qualify touch */
    bool                            swap_xy;
    bool                            invert_x;
    bool                            invert_y;
    uint16_t                        x_max;            /* panel resolution (not ADC range)    */
    uint16_t                        y_max;
} touch_xpt2046_config_t;
```

---

## 主機板與驅動程式對應

| 主機板 | 觸控驅動程式 | 匯流排 | 備註 |
|-------|-------------|-----|-------|
| `esp32_2432s028r` | XPT2046 | 與 ILI9341 共用 SPI | 電阻式 |
| `esp32_3248s035c` | FT5x06 | I2C | 電容式 |
| `esp32_3248s035r` | XPT2046 | 與 ST7796 共用 SPI | 電阻式；主機板具有 `touch_calibrate()` |
| `esp32s3_4827s043c` | FT6336U | I2C | 電容式 |
| `esp32s3_8048_touch_lcd_7` | GT911 | I2C | 電容式；5 點 |
| `esp32s3_8048s043c` | GT911 | I2C | 電容式；5 點 |
| `esp32s3_8048s050c` | GT911 | I2C | 電容式；5 點 |
| `esp32s3_8048s070c` | GT911 | I2C | 電容式；5 點 |
| `esp32s3_bzm_tft35_gt911` | GT911 | I2C | 電容式；主機板名稱即編碼了晶片型號 |
| `esp32s3_hmi43v3` | FT5x06 | I2C | 電容式 |
| `esp32s3_zx3d50ce02s_usrc_4832` | FT5x06 | I2C | 電容式 |
| `pibot_pendant_v1_0` | XPT2046 | 與 ILI9341 共用 SPI | 電阻式；另有編碼器／按鈕／電位器 |
| `dlc32_max_lcd` | *（無）* | — | 僅有顯示；沒有 `init_touch_controller` |
| `fysetc_wifi_pro` | *（無）* | — | 無顯示器也無觸控 |

---

## 初始化順序

下列順序適用於所有以 `ESP3D_TOUCH_FEATURE=1` 編譯的主機板。
它會在 LVGL 啟動之前，由 `board_init()` 執行一次。

```mermaid
sequenceDiagram
    participant B as board_init
    participant BUS as 匯流排驅動程式
    participant DRV as touch_xxx_configure
    participant LVGL as LVGL

    B->>BUS: bus_i2c_init 或 spi_bus_add_device
    BUS-->>B: ESP_OK

    B->>DRV: touch_xxx_configure 並帶入組態結構
    DRV->>DRV: 驗證組態與引腳
    DRV->>DRV: 設定 RST 與 INT 的 GPIO 引腳
    note over DRV: 僅限 I2C 驅動程式
    DRV->>DRV: 硬體重置：RST 拉低 10ms 後再拉高 10ms
    DRV->>DRV: 安裝 ISR 服務並加入 INT 引腳處理常式
    DRV->>BUS: 探測 I2C 位址、寫入校正暫存器、讀取晶片 ID
    DRV->>DRV: 若組態值為 0 則自動探索 x_max 與 y_max
    DRV->>DRV: 將 swap_xy 套用到已儲存的軸向範圍
    DRV-->>B: ESP_OK

    B->>LVGL: lv_indev_create
    B->>LVGL: lv_indev_set_type POINTER
    B->>LVGL: lv_indev_set_read_cb touch_read_cb
    B->>LVGL: lv_timer_set_period 10ms
```

---

## 觸控讀取資料流程

LVGL calls `touch_read_cb()` every 10 ms on Core 1. The callback polls the driver and
translates the result into LVGL input device state, with a wake-up arbitration step:

```mermaid
flowchart TD
    T["LVGL 讀取計時器\n10 ms - Core 1"] --> CB["touch_read_cb(indev, data)"]
    CB --> DRV["touch_xxx_read()"]

    DRV --> GATE{INT / IRQ 引腳\n有接線嗎？}
    GATE -- 未接引腳 --> RDBUS["讀取匯流排暫存器（一律讀取）"]
    GATE -- "旗標未設且\n非 _was_pressed" --> IDLE["回傳未按下\n不進行匯流排交易"]
    GATE -- "旗標已設或\n_was_pressed" --> RDBUS

    RDBUS --> PARSE["解析原始座標\n套用 swap_xy、invert_x、invert_y"]
    PARSE --> DATA["touch_xxx_data_t\n{ is_pressed, x, y }"]

    DATA -- 未按下 --> REL["data.state = RELEASED\n於釋放的前緣：\nactivity_process_event()"]

    DATA -- is_pressed --> FIRST{"第一次按下？\nlast_pressed 為 false"}
    FIRST -- 是 --> ACT["activity_process_event()"]
    ACT -- 螢幕原本為休眠 --> CONSUMED["data.state = RELEASED\ntouch_consumed_for_wakeup = true"]
    ACT -- 螢幕原本已喚醒 --> LVGLP["data.state = PRESSED\ndata.point = x, y"]

    FIRST -- "否：按壓持續中" --> CHK{touch_consumed\n_for_wakeup?}
    CHK -- 是 --> SUPPRESS["data.state = RELEASED"]
    CHK -- 否 --> LVGLP
```

---

## 各驅動程式的中斷策略

每個驅動程式會依據硬體保證，以不同的方式最佳化匯流排的使用：

```mermaid
graph TD
    subgraph S1["FT5x06 / GT911 - 中斷只是嚴格提示"]
        A1["ISR: _touch_active = true"] --> B1{"_touch_active?"}
        B1 -- 否 --> C1["跳過匯流排讀取（閒置）"]
        B1 -- 是 --> D1["清除旗標\n讀取暫存器\n真正的狀態來源"]
    end

    subgraph S2["FT6336U - 提示與放開追蹤的混合模式"]
        A2["ISR: _touch_active = true"] --> B2{"_touch_active\nOR _was_pressed?"}
        B2 -- 否 --> C2["跳過匯流排讀取"]
        B2 -- 是 --> D2["清除旗標\n讀取暫存器\n更新 _was_pressed"]
        D2 --> E2{"_was_pressed?"}
        E2 -- 是 --> B2
        E2 -- 否 --> C2
    end

    subgraph S3["XPT2046 - 同步 IRQ 與壓力閘門"]
        A3["gpio_get_level(irq_pin)"] --> B3{"Level == 0?"}
        B3 -- 否 --> C3["跳過 SPI 讀取"]
        B3 -- 是 --> D3["讀取 Z1、Z2\nz = Z1 + 4095 - Z2"]
        D3 --> E3{"z >= threshold?"}
        E3 -- 否 --> C3
        E3 -- 是 --> F3["讀取 X、Y 的 ADC\n12 位元，0-4095"]
    end
```

---

## 座標轉換管線

All drivers apply transforms in the same fixed order to guarantee consistent logical-axis
semantics regardless of physical display orientation:

```mermaid
flowchart LR
    RAW["原始 x、y\n來自硬體"] --> SWAP{"swap_xy？"}
    SWAP -- 是 --> SWAPD["x, y = y, x"]
    SWAP -- 否 --> INVX
    SWAPD --> INVX{"invert_x？"}
    INVX -- "是（I2C）" --> INVXD_I2C["x = x_max - x"]
    INVX -- "是（SPI）" --> INVXD_SPI["x = 4095 - x"]
    INVX -- 否 --> INVY
    INVXD_I2C --> INVY{"invert_y？"}
    INVXD_SPI --> INVY
    INVY -- 是 --> INVYD["y = y_max - y\n或 XPT2046 為 4095 - y"]
    INVY -- 否 --> LOGICAL
    INVYD --> LOGICAL["邏輯 x、y\n回報給 LVGL"]
```

> **順序至關重要：** `swap_xy` 必須先於 `invert_x`/`invert_y`，如此反轉一律作用於任何旋轉之後的
> 邏輯軸，而不是實體軸。

---

## 設計決策與限制

### 短的 I2C 逾時（50 ms）

所有 I2C 驅動程式在每筆交易時都使用 `pdMS_TO_TICKS(50)`。觸控讀取回呼是在 LVGL 任務（Core 1）
內執行。一旦 I2C 交易卡住，整個 UI 繪圖程式都會停擺。50 ms 的上限確保 LVGL 在匯流排錯誤時
能平順地降級，而不是讓顯示器鎖死。

### 中斷只是提示，暫存器才是真相

電容式控制器會在每個新的觸控事件時將 INT 拉低產生脈衝。然而 FT6336U 在手指放開時
並不能可靠地發出中斷。只把中斷當作喚醒提示——以暫存器內容為最終狀態——可避免漏掉
放開事件。當沒有連接 INT 引腳時，會改用純輪詢方式，對上層 BSP 而言功能上沒有差別。

### XPT2046 的共用 SPI 匯流排

在任何支援的主機板上，XPT2046 都沒有專屬的 SPI 匯流排——它一律與顯示控制器的匯流排
共用（透過 `spi_bus_add_device()` 加入），並使用自己的 CS 引腳。注入 `read_reg12_fn`
回呼可將匯流排管理邏輯留在主機板層級的程式碼中（SPI 裝置控制代碼所在之處），並讓驅動程式
完全不需了解實體匯流排。

### 喚醒觸控的吸收

`touch_read_cb()` 會在每次按下的前緣呼叫 `activity_process_event()`。當活動管理器回報
顯示器正在睡眠時，該次觸控會被標記為 `touch_consumed_for_wakeup = true`，並在整個按下
週期內從 LVGL 的事件佇列中抑制。這樣可避免使用者只是為了從螢幕逾時狀態喚醒螢幕而觸碰
螢幕時，發生意外的 UI 操作。

### `ESP3D_TOUCH_FEATURE` 建置條件

`board_init.c` 中所有與觸控相關的程式碼都包在 `#if (ESP3D_TOUCH_FEATURE)` 裡。沒有觸控
螢幕的主機板（`dlc32_max_lcd`、`fysetc_wifi_pro`）可以乾淨地編譯，不會引入任何觸控驅動程式
標頭檔或 GPIO ISR 註冊。

---

## 相依性

| 相依項目 | 角色 |
|-----------|------|
| `driver/i2c`（ESP-IDF） | 供 FT5x06、FT6336U、GT911 使用的 I2C 交易 |
| `driver/spi_master`（ESP-IDF） | XPT2046 的 SPI 匯流排裝置管理（主機板層級） |
| `driver/gpio`（ESP-IDF） | RST、INT、IRQ 引腳設定與 ISR 安裝 |
| `freertos/task.h` | I2C 驅動程式中用於重置時序的 `vTaskDelay()` |
| `esp3d_log` | `esp3d_log()` / `esp3d_log_e()` 診斷巨集 |
| [bsp_bus_drivers](bsp_bus_drivers.md) | 在設定任何 I2C 觸控驅動程式之前，`bus_i2c_init()` 會先初始化共用的 I2C 匯流排 |
| [bsp_bsp_board_initialization](bsp_bsp_board_initialization.md) | 透過 `init_touch_controller()` 與 `touch_read_cb()` 使用這些驅動程式 |

---

## 相關文件

- [BSP 主機板初始化](bsp_bsp_board_initialization.md) — `board_init()` 如何呼叫
  `init_touch_controller()`，並將 `touch_read_cb()` 接到 LVGL
- [BSP 匯流排驅動程式](bsp_bus_drivers.md) — 在任何 I2C 觸控驅動程式之前，都必須先呼叫
  `bus_i2c_init()`
- [BSP 顯示驅動程式 SPI](bsp_display_drivers_spi.md) — XPT2046 與顯示驅動程式所初始化的
  SPI 匯流排共用；`spi_bus_add_device()` 會將其掛載為第二個裝置
- [BSP 控制事件](bsp_bsp_control_events.md) — 各主機板的控制事件類型，在 `board_init()` 中
  與觸控設定一起註冊
- [顯示驅動程式架構](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) — 實體與邏輯
  解析度、旋轉計算，以及 SPI/RGB 面板架構
