---
title: "Factory Touch 模組"
---

# Factory Touch 模組

`factory_touch` 模組為 Factory Application 提供**最精簡、以輪詢為基礎的觸控輸入**。它只對外暴露一個統一的 API（`touch_init` / `touch_read`），回傳已校正的螢幕像素座標，並將所有硬體差異隱藏在開發板專屬的 `.c` 實作之後。其中沒有 FreeRTOS 任務、沒有中斷，也不依賴 LVGL——factory app 直接在其主迴圈中透過 [`factory_input_dispatch`](factory_input_dispatch.md) 輪詢觸控。

這是刻意與主 pendant 韌體的 BSP 觸控堆疊分開的設計（請見 [`bsp_touch_controllers`](bsp_touch_controllers.md)）：factory app 是一個獨立的 ESP-IDF 應用程式，燒錄到自己的 OTA 分割區，即使主韌體分割區損毀或不存在，也必須能夠啟動。

---

## 架構總覽

```mermaid
graph TD
    FA["Factory Application\n(app_main)"]
    FID["factory_input_dispatch\ndispatch_button / touch_hint_hit_test"]
    FT["factory_touch\ntouch_init / touch_read"]

    subgraph "開發板專屬實作"
        GT_SIMPLE["GT911 - direct\nesp32_3248s035c\nesp32s3_4827s043c"]
        GT_RESCALE["GT911 - rescaled\nesp32s3_8048_touch_lcd_7\nesp32s3_8048s043c\nesp32s3_8048s050c"]
        XPT_BB["XPT2046 - bit-bang SPI\nesp32_2432s028r"]
        XPT_HW["XPT2046 - shared HW SPI\nesp32_3248s035r"]
    end

    subgraph "Shared hardware drivers (BSP)"
        GT911["touch_gt911\nhardware/common/drivers/touch_gt911"]
        I2C["bus_i2c\nhardware/common/drivers/bus_i2c"]
        SPIDRV["ESP-IDF spi_master"]
    end

    FA --> FID
    FID --> FT
    FT --> GT_SIMPLE
    FT --> GT_RESCALE
    FT --> XPT_BB
    FT --> XPT_HW

    GT_SIMPLE --> GT911
    GT_RESCALE --> GT911
    GT911 --> I2C
    XPT_HW --> SPIDRV
```

---

## 模組在工廠應用中的位置

`factory_touch` 是由 [`factory_app`](factory_app.md) 組裝的數個硬體驅動程式子模組之一。它僅由 [`factory_input_dispatch`](factory_input_dispatch.md) 使用，該模組會將觸控座標對應到畫面上的按鈕點擊區域，並將選單事件分派給 [`factory_core`](factory_core.md)。

```mermaid
graph LR
    subgraph 工廠應用程式
        FC["factory_core\n（選單、更新動作、\n視覺回饋、快照）"]
        FID["factory_input_dispatch"]
        FT["factory_touch"]
        FB["factory_buttons"]
        FENC["factory_encoder"]
        FBUZ["factory_buzzer"]
        FLCD["factory_lcd_drivers"]
        FGFX["factory_graphics"]
        FSDCARD["factory_sdcard"]
    end

    FID --> FT
    FID --> FB
    FC --> FID
    FC --> FGFX
    FC --> FLCD
    FC --> FSDCARD
    FC --> FBUZ
```

---

## Public API

每個開發板變體都透過其 `touch.h` / `touch.c` 檔案配對，提供完全相同的 C 介面。

### `touch_point_t`

```c
typedef struct {
    bool    pressed;   // true when a touch is actively detected
    int16_t x;         // screen X coordinate in pixels, or -1 if not pressed
    int16_t y;         // screen Y coordinate in pixels, or -1 if not pressed
} touch_point_t;
```

所有座標皆已對應至最終的螢幕像素空間（原點位於左上角，向右與向下遞增）。呼叫端無需再進行任何縮放。

### `touch_init(void)`

初始化當前開發板上觸控控制器的硬體。必須在 `app_main` 期間呼叫一次，通常是在 LCD 驅動程式初始化之後（在觸控與顯示共用 SPI 匯流排的開發板上為必要）。

- 若失敗（例如 I2C 匯流排錯誤、SPI 裝置註冊錯誤），函式會靜默返回，並設定內部的 `s_initialized = false` 旗標。後續的 `touch_read()` 呼叫會回傳 `{ .pressed = false, .x = -1, .y = -1 }`。
- 在 GT911 開發板上，此函式也會透過 `bus_i2c_init()` 初始化 I2C 匯流排。

### `touch_read(void) → touch_point_t`

輪詢觸控控制器並回傳目前的觸控狀態。

| 回傳欄位 | 未觸控 | 已觸控 |
|---|---|---|
| `pressed` | `false` | `true` |
| `x` | `-1` | 像素欄 [0, SCREEN_WIDTH − 1] |
| `y` | `-1` | 像素列 [0, SCREEN_HEIGHT − 1] |

此函式為**非阻塞**，且**可在主迴圈中以任意頻率安全呼叫**。它每次呼叫都會執行一次同步的硬體交易（不做快取）。

---

## 開發板與實作對照表

| 開發板 | 控制器 | 匯流排 | 座標策略 |
|---|---|---|---|
| `esp32_2432s028r` | XPT2046 | 軟體模擬 SPI（專屬） | 校正於 `touch.c` 內部處理 |
| `esp32_3248s035c` | GT911 | I2C | 驅動程式內部處理（自動偵測 x/y 最大值，無需重新縮放） |
| `esp32_3248s035r` | XPT2046 | 共用硬體 SPI（與 ST7796 共用） | 透過 `TOUCH_CALIBRATION_X/Y_MIN/MAX` 進行線性校正＋壓力閾值 |
| `esp32s3_4827s043c` | GT911 | I2C | 驅動程式內部處理（自動偵測 x/y 最大值，無需重新縮放） |
| `esp32s3_8048_touch_lcd_7` | GT911 | I2C | 重新縮放：`raw * SCREEN_W / touch_gt911_get_x_max()` |
| `esp32s3_8048s043c` | GT911 | I2C | 重新縮放：`raw * SCREEN_W / touch_gt911_get_x_max()` |
| `esp32s3_8048s050c` | GT911 | I2C | 重新縮放：`raw * SCREEN_H / touch_gt911_get_y_max()` |

> **其他開發板**（`esp32s3_8048s070c`、`esp32s3_bzm_tft35_gt911`、`esp32s3_hmi43v3`、`esp32s3_zx3d50ce02s_usrc_4832`、`pibot_pendant_v1_0`）遵循相同的模式，並在模組樹中歸類於 [`factory_hardware_drivers`](factory_app.md) 之下。

---

## 實作變體

### 變體 A — GT911 / I2C，直接轉傳

**開發板：** `esp32_3248s035c`、`esp32s3_4827s043c`

```mermaid
sequenceDiagram
    participant App as app_main
    participant TH as touch.c
    participant GT as touch_gt911（共用）
    participant HW as GT911 晶片（I2C）

    App->>TH: touch_init()
    TH->>GT: bus_i2c_init(port, sda, scl, freq)
    TH->>GT: touch_gt911_configure(&config)
    GT->>HW: I2C 探測 + 寫入設定暫存器
    HW-->>GT: ACK
    GT-->>TH: ESP_OK

    loop 主迴圈輪詢
        App->>TH: touch_read()
        TH->>GT: touch_gt911_read()
        GT->>HW: I2C 讀取狀態 + 觸控點暫存器
        HW-->>GT: 原始 x、y、按壓狀態
        GT-->>TH: touch_gt911_data_t
        TH-->>App: touch_point_t（x、y 已是螢幕像素）
    end
```

GT911 驅動程式內部會套用 `swap_xy`、`invert_x` 與 `invert_y` 旗標（取自 `hw_config.h`）。回報的座標與面板的原生解析度一致，因此不需要任何後處理。

初始化時所使用的 `touch_gt911_config_t`：

```c
static const touch_gt911_config_t config = {
    .i2c_addr      = TOUCH_I2C_ADDR_LIST,
    .i2c_port      = TOUCH_I2C_PORT_IDX,
    .i2c_clk_speed = TOUCH_I2C_FREQ_HZ,
    .rst_pin       = TOUCH_RST_PIN,
    .int_pin       = TOUCH_IRQ_PIN,
    .swap_xy       = TOUCH_SWAP_XY_FLAG,
    .invert_x      = TOUCH_MIRROR_X_FLAG,
    .invert_y      = TOUCH_MIRROR_Y_FLAG,
    .x_max         = 0,  // auto-detected from device registers
    .y_max         = 0,  // auto-detected from device registers
};
```

---

### 變體 B — GT911 / I2C、重新縮放的座標

**開發板：** `esp32s3_8048_touch_lcd_7`、`esp32s3_8048s043c`、`esp32s3_8048s050c`

初始化程序與變體 A 完全相同。差異在於 `touch_read()`：

```c
// GT911 config registers report ~468x253 for an 800x480 physical panel.
// Rescale to actual SCREEN_WIDTH / SCREEN_HEIGHT at read time.
pt.x = (int)data.x * SCREEN_WIDTH  / touch_gt911_get_x_max();
pt.y = (int)data.y * SCREEN_HEIGHT / touch_gt911_get_y_max();
```

```mermaid
flowchart TD
    A["已呼叫 touch_read()"] --> B{s_initialized?}
    B -- 否 --> C["return\n{pressed=false, x=-1, y=-1}"]
    B -- 是 --> D["touch_gt911_read()"]
    D --> E{is_pressed?}
    E -- 否 --> C
    E -- 是 --> F["pt.x = data.x * SCREEN_WIDTH / get_x_max()\npt.y = data.y * SCREEN_HEIGHT / get_y_max()"]
    F --> G["return {pressed=true, x, y}"]
```

> **為何需要重新縮放：** GT911 會將其自身的最大解析度存放在晶片內的設定暫存器中。在這些面板上，程式化的數值（~468 / ~253）與實體 RGB 面板解析度（800 × 480）並不相符。`touch_gt911_get_x_max()` / `get_y_max()` 會讀回 IC 實際回報的值，因此無論設定值為何，重新縮放的結果都一定準確。

---

### 變體 C — XPT2046 / 共用硬體 SPI

**開發板：** `esp32_3248s035r`

XPT2046 會以第二個 SPI 裝置的形式，加入到 ST7796 LCD 所使用的同一條 `TFT_HOST` 匯流排上。因此 `touch_init()` 必須在 `st7796_init()` 已經完成匯流排設定**之後**才呼叫。

```mermaid
sequenceDiagram
    participant App as app_main
    participant ST as st7796_init() [最先被呼叫]
    participant TH as touch.c
    participant SPI as ESP-IDF spi_master
    participant HW as XPT2046 IC

    App->>ST: st7796_init() - 設定 TFT_HOST 匯流排
    App->>TH: touch_init()
    TH->>SPI: spi_bus_add_device(TFT_HOST, &dev_cfg, &s_spi_dev)
    SPI-->>TH: s_spi_dev 控制代碼

    loop 主迴圈輪詢
        App->>TH: touch_read()
        TH->>SPI: read_reg12(CMD_Z1_READ)
        TH->>SPI: read_reg12(CMD_Z2_READ)
        TH->>TH: z = z1 + 4095 - z2
        alt z < TOUCH_PRESSURE_THRESHOLD
            TH-->>App: {pressed=false, x=-1, y=-1}
        else 已觸碰
            TH->>SPI: read_reg12(CMD_X_READ)
            TH->>SPI: read_reg12(CMD_Y_READ)
            TH->>TH: 套用 swap_xy / mirror_x / mirror_y 旗標
            TH->>TH: calibrate(raw, cal_min, cal_max, screen_range)
            TH-->>App: {pressed=true, x, y}
        end
    end
```

#### XPT2046 原始讀取通訊協定（`read_reg12`）

每次 SPI 傳輸都是一次 3 位元組的全雙工交換。12 位元 ADC 結果會佔用 16 位元回應中的高位元：

```
TX: [ CMD ][ 0x00 ][ 0x00 ]
RX: [ --- ][ MSB  ][ LSB  ]
result = (MSB << 8 | LSB) >> 3   // 12-bit ADC value [0..4095]
```

XPT2046 使用的指令位元組：

| 常數 | 數值 | 測量項目 |
|---|---|---|
| `CMD_X_READ` | `0xD0` | X 位置 |
| `CMD_Y_READ` | `0x90` | Y 位置 |
| `CMD_Z1_READ` | `0xB0` | 壓力 Z1 |
| `CMD_Z2_READ` | `0xC0` | 壓力 Z2 |

#### 壓力偵測

```c
int16_t z = z1 + 4095 - z2;
if (z < TOUCH_PRESSURE_THRESHOLD) { return; }  // TOUCH_PRESSURE_THRESHOLD = 300
```

這並非 XPT2046 資料手冊中的阻抗公式，但在實務上能可靠地將實際按壓與面板雜訊區分開來。

#### 線性校準（`calibrate`）

```c
static int16_t calibrate(int16_t raw, int16_t cal_min, int16_t cal_max, int16_t range)
{
    int32_t clamped = (raw > cal_min) ? (raw - cal_min) : 0;
    return (int16_t)(clamped * range / (cal_max - cal_min));
}
```

`TOUCH_CALIBRATION_X_MIN`、`TOUCH_CALIBRATION_X_MAX`、`TOUCH_CALIBRATION_Y_MIN`、`TOUCH_CALIBRATION_Y_MAX` 定義於各開發板的 `hw_config.h` 中。

#### 軸向轉換順序

在讀取原始值之後、校正之前套用：

```
1. TOUCH_SWAP_XY_FLAG  → swap raw_x ↔ raw_y
2. TOUCH_MIRROR_X_FLAG → raw_x = 4095 - raw_x
3. TOUCH_MIRROR_Y_FLAG → raw_y = 4095 - raw_y
4. calibrate() to pixel coordinates
```

---

### 變體 D — XPT2046 / Bit-Banged SPI

**開發板：** `esp32_2432s028r`

使用專屬的 GPIO 位元翻轉（bit-banged）SPI 匯流排（與顯示器匯流排相互獨立）。引腳指派與校正常數都放在 `hw_config.h` 中。其結構與變體 C 相同，只差沒有 `spi_bus_add_device` 這個步驟。共用驅動程式的參考說明請見 [`bsp_touch_controllers`](bsp_touch_controllers.md) → `touch_xpt2046`。

---

## 資料流：從觸控到工廠選單

```mermaid
flowchart LR
    HW["Touch IC\n(GT911 / XPT2046)"] -->|I2C 或 SPI 輪詢| TR["touch_read()\ntouch_point_t"]
    TR -->|已按下 + x,y| THT["touch_hint_hit_test()\nfactory_input_dispatch"]
    THT -->|命中按鈕索引| DB["dispatch_button()\nfactory_input_dispatch"]
    DB -->|MENU_UP / MENU_DOWN\n/ SELECT| MS["menu_move() / menu_select()\nfactory_menu_system"]
    MS --> EA["execute_selected_action()\nfactory_update_actions"]
```

`touch_hint_hit_test()` 會將 `(x, y)` 座標與 [`factory_graphics`](factory_graphics.md)（`draw_button_hint_at`）繪製在畫面上的按鈕提示矩形進行比對。當偵測到命中時，`dispatch_button()` 會觸發與 [`factory_buttons`](factory_buttons.md) 實體按鈕按下時相同的程式碼路徑。

---

## 初始化守衛模式（Initialization Guard Pattern）

所有實作都使用相同的守衛寫法，讓 `touch_read()` 在 `touch_init()` 成功之前也能安全地呼叫：

```c
static bool s_initialized = false;

void touch_init(void) {
    // ... hardware setup ...
    if (error) { return; }   // s_initialized stays false
    s_initialized = true;
}

touch_point_t touch_read(void) {
    touch_point_t pt = { .pressed = false, .x = -1, .y = -1 };
    if (!s_initialized) {
        return pt;
    }
    // ... hardware poll ...
}
```

這表示即使觸控控制器初始化失敗，工廠選單仍能透過實體按鈕繼續運作。

---

## 相依項目

| 相依項目 | 類型 | 使用的版本 |
|---|---|---|
| `touch_gt911`（`hardware/common/drivers/touch_gt911`） | 共用 BSP 驅動程式 | A、B |
| `bus_i2c`（`hardware/common/drivers/bus_i2c`） | 共用 BSP 驅動程式 | A、B |
| `ESP-IDF spi_master` | ESP-IDF 元件 | C、D |
| `hw_config.h` | 開發板在地的標頭檔（引腳／校正常數） | 全部 |
| `factory_log.h` | 工廠日誌巨集 | 全部 |

完整的共用驅動程式 API 請參見 [`bsp_touch_controllers`](bsp_touch_controllers.md) 與 [`bsp_bus_drivers`](bsp_bus_drivers.md)。

---

## 檔案配置

```
boards/
├── esp32_2432s028r/Factory/main/
│   └── touch.h                     # touch_point_t; XPT2046 bit-banged SPI
├── esp32_3248s035c/Factory/main/
│   ├── touch.h                     # touch_point_t; GT911 I2C
│   └── touch.c                     # Variant A — GT911 direct pass-through
├── esp32_3248s035r/Factory/main/
│   ├── touch.h                     # touch_point_t; XPT2046 shared HW SPI
│   └── touch.c                     # Variant C — XPT2046 shared SPI + calibration
├── esp32s3_4827s043c/Factory/main/
│   ├── touch.h                     # touch_point_t; GT911 I2C
│   └── touch.c                     # Variant A — GT911 direct pass-through
├── esp32s3_8048_touch_lcd_7/Factory/main/
│   ├── touch.h                     # touch_point_t; GT911 I2C
│   └── touch.c                     # Variant B — GT911 rescaled
├── esp32s3_8048s043c/Factory/main/
│   ├── touch.h                     # touch_point_t; GT911 I2C
│   └── touch.c                     # Variant B — GT911 rescaled
└── esp32s3_8048s050c/Factory/main/
    ├── touch.h                     # touch_point_t; GT911 I2C
    └── touch.c                     # Variant B — GT911 rescaled
```

---

## 相關模組

| Module | Relationship |
|---|---|
| [`factory_app`](factory_app.md) | 父模組——組裝所有 factory 硬體子模組 |
| [`factory_input_dispatch`](factory_input_dispatch.md) | 消費者——呼叫 `touch_read()`,並將座標對應為選單事件 |
| [`factory_buttons`](factory_buttons.md) | 同層輸入來源——實體 GPIO 按鈕,走相同的派發路徑 |
| [`factory_encoder`](factory_encoder.md) | 同層輸入來源——用於選單導覽的旋轉編碼器 |
| [`factory_lcd_drivers`](factory_lcd_drivers.md) | 在共用 SPI 的電路板(`esp32_3248s035r`)上必須先行初始化 |
| [`factory_graphics`](factory_graphics.md) | 繪製按鈕提示區域,其座標由 `touch_hint_hit_test()` 檢查 |
| [`bsp_touch_controllers`](bsp_touch_controllers.md) | 提供共用的 `touch_gt911` 與 `touch_xpt2046` 硬體驅動程式 |
| [`bsp_bus_drivers`](bsp_bus_drivers.md) | 提供 GT911 系列所使用的 `bus_i2c_init()` |
