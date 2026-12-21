---
title: "factory_buzzer"
---

# factory_buzzer

`factory_buzzer` 模組是一個極簡的同步蜂鳴器驅動程式，僅用於 **Factory Application**（工廠測試應用程式）。它在工廠測試、韌體燒錄以及 OTA 操作期間提供簡單的聲音提示——一聲短嗶聲——採用位元翻轉（bit-banged）方波技術，不需要 LEDC/PWM 週邊設備，也不需要 FreeRTOS 基礎設施。

> **範圍：** 本模組僅涵蓋工廠應用程式層級的蜂鳴器。若欲瞭解主手控制器（pendant）韌體中功能完整的蜂鳴器（LEDC PWM + FreeRTOS 任務 + 音調序列），請參閱 [bsp_buzzer](bsp_buzzer.md)。

---

## 架構總覽

`factory_buzzer` 是構成工廠應用程式精簡硬體抽象層的多個板級硬體驅動程式之一。它與 `factory_buttons`、`factory_encoder`、`factory_touch` 以及 `factory_lcd_drivers` 並列，同為 `factory_app` 的直接下屬模組。

```mermaid
graph TD
    FA[工廠應用程式]
    FA --> FC[factory_core<br/><i>app_main · 選單 · 更新動作</i>]
    FA --> FG[factory_graphics<br/><i>gfx_* · snap_*</i>]
    FA --> FB[factory_buttons<br/><i>buttons_init · button_is_pressed</i>]
    FA --> FBZ[factory_buzzer<br/><i>buzzer_init · buzzer_beep_short</i>]
    FA --> FE[factory_encoder<br/><i>encoder_init · encoder_read</i>]
    FA --> FT[factory_touch<br/><i>touch_init · touch_read</i>]
    FA --> FL[factory_lcd_drivers<br/><i>st7796_* · st7262_* · ili9341_*</i>]
    FA --> FS[factory_sdcard<br/><i>sdcard_mount · sdcard_unmount</i>]
    FA --> FBT[custom_bootloader<br/><i>僅限 pibot · 應用程式前的嗶聲</i>]

    style FBZ fill:#f0a040,stroke:#c07010,color:#000
```

---

## 設計理念

工廠蜂鳴器刻意做得極簡。工廠應用程式在主韌體啟用之前就會執行，必須能在精簡的環境下運作——不依賴 RTOS 排程器、不造成堆積（heap）壓力、也不需要設定 LEDC 計時器。位元敲擊（bit-bang）方式以零週邊設定成本滿足了所有這些限制。

下表將它與主手持盒韌體所使用的完整 `bsp_buzzer` 進行比較：

| 面向 | `factory_buzzer` | [`bsp_buzzer`](bsp_buzzer.md)（主應用程式） |
|---|---|---|
| 訊號產生 | 位元敲擊（bit-bang）GPIO 翻轉 | LEDC 硬體 PWM |
| 執行模型 | 同步／阻塞 | FreeRTOS 任務＋佇列 |
| 介面 | 純 C 函式 | C++ `Buzzer` 類別 |
| 音調控制 | 固定 — 2700 Hz / 40 ms | `buzzer_tone_t[]` 序列 |
| 頻率範圍 | 單一固定值 | 每個音調皆可任意設定 `freq_hz` |
| ESP-IDF 相依性 | `driver/gpio.h`、`esp_rom_sys.h` | LEDC、FreeRTOS、號誌（semaphore） |
| 動態配置 | 無 | 以 `malloc` 配置音調陣列 |
| 執行上下文 | 工廠 `app_main` 任務 | 任何 FreeRTOS 任務 |

---

## 開發板支援

每個支援的開發板都會各自建立一次此模組的執行個體。每個開發板的 `hw_config.h` 會將 `BUZZER_PIN` 定義為配置給蜂鳴器換能器的 GPIO 編號。

沒有實體蜂鳴器的開發板會將 `BUZZER_PIN` 設為 `GPIO_NUM_NC`。所有 ESP32-S3 系列開發板與較新的 ESP32 變體都包含 `GPIO_IS_VALID_GPIO()` 防護，在此類開發板上會靜默地不做任何動作。`pibot_pendant_v1_0` 是較早的變體，早於此防護模式的出現——它的 `BUZZER_PIN` 永遠是真實的 GPIO，因此不需要防護。

| 開發板 | 實體蜂鳴器 | `GPIO_IS_VALID_GPIO` 防護 |
|---|:---:|:---:|
| `esp32_3248s035c` | ✓ | ✓ |
| `esp32_3248s035r` | ✓ | ✓ |
| `esp32s3_4827s043c` | ✓ | ✓ |
| `esp32s3_8048_touch_lcd_7` | ✓ | ✓ |
| `esp32s3_8048s043c` | ✓ | ✓ |
| `esp32s3_8048s050c` | ✓ | ✓ |
| `esp32s3_8048s070c` | ✓ | ✓ |
| `esp32s3_bzm_tft35_gt911` | ✓ | ✓ |
| `esp32s3_hmi43v3` | ✓ | ✓ |
| `esp32s3_zx3d50ce02s_usrc_4832` | ✓ | ✓ |
| `pibot_pendant_v1_0` | ✓ | ✗（引腳永遠有效） |

---

## 檔案結構

每個開發板都在 `boards/<board>/Factory/main/` 下自帶一份 `buzzer.c`。在所有有防護的開發板上，這些實現在功能上完全相同；pibot 變體只是省略了防護。

```
boards/
├── esp32_3248s035c/Factory/main/buzzer.c
├── esp32_3248s035r/Factory/main/buzzer.c
├── esp32s3_4827s043c/Factory/main/buzzer.c
├── esp32s3_8048_touch_lcd_7/Factory/main/buzzer.c
├── esp32s3_8048s043c/Factory/main/buzzer.c
├── esp32s3_8048s050c/Factory/main/buzzer.c
├── esp32s3_8048s070c/Factory/main/buzzer.c
├── esp32s3_bzm_tft35_gt911/Factory/main/buzzer.c
├── esp32s3_hmi43v3/Factory/main/buzzer.c
├── esp32s3_zx3d50ce02s_usrc_4832/Factory/main/buzzer.c
└── pibot_pendant_v1_0/
    ├── Factory/main/buzzer.c                       ← factory app (no guard)
    └── Factory/custom_bootloader/hooks.c           ← bootloader-stage beeps
```

---

## API 參考

### `void buzzer_init(void)`

將 `BUZZER_PIN` 設定為推挽輸出（push-pull），並將其拉為低電位（靜音）。

- 若 `BUZZER_PIN == GPIO_NUM_NC`，則立即返回，不會更動任何暫存器。
- 必須在 `app_main` 中於任何 `buzzer_beep_short` 呼叫之前呼叫一次。
- 透過 `gpio_config_t` 結構使用 `gpio_config()`；內部的 `pin_bit()` 輔助函式會安全地建構位元遮罩。

### `void buzzer_beep_short(void)`

以軟體翻轉（bit-banged）方波的方式發出一次短促的嗶聲。

| 參數 | 數值 | 推導方式 |
|---|---|---|
| 頻率 | 2700 Hz | `BEEP_FREQ_HZ` |
| 持續時間 | 40 ms | `BEEP_DURATION_MS` |
| 半週期 | ≈ 185 µs | `1 000 000 / (2 × 2700)` |
| 週期數 | 108 | `(2700 × 40) / 1000` |

- 若 `BUZZER_PIN == GPIO_NUM_NC`，則立即返回。
- **阻塞式**：會佔用呼叫它的任務約 40 ms。在出廠測試應用程式中這是可以接受的——此呼叫是在 `app_main` 中、任何 LVGL 排程器啟動之前執行的，此時並不存在即時性限制。

### `static uint64_t pin_bit(gpio_num_t pin)` *(內部函式)*

傳回 `gpio_config_t.pin_bit_mask` 所需的 64 位元 GPIO 位元遮罩。對於無效（負值）的引腳會傳回 `0`，避免 `gpio_config()` 內部因負數位移量而產生未定義行為。

```c
static uint64_t pin_bit(gpio_num_t pin)
{
    return GPIO_IS_VALID_GPIO(pin) ? (1ULL << pin) : 0ULL;
}
```

> 這個輔助函式不會出現在 `pibot_pendant_v1_0` 版本中，因為該開發板會無條件地位移一個已知有效的 GPIO 編號。

---

## 訊號時序

### 方波波形（一個週期）

```
          ← 185 µs →← 185 µs →
GPIO  ____|  HIGH   |   LOW   | HIGH ...
                                        × 108 cycles ≈ 40 ms total
```

### 呼叫順序

```mermaid
sequenceDiagram
    participant App  as factory app_main
    participant BZ   as buzzer_beep_short()
    participant GPIO as ESP32 GPIO 驅動程式

    App->>BZ: buzzer_beep_short()
    activate BZ
    loop 108 個週期（總計約 40 ms）
        BZ->>GPIO: gpio_set_level(BUZZER_PIN, 1)
        Note over BZ: esp_rom_delay_us(185 µs)
        BZ->>GPIO: gpio_set_level(BUZZER_PIN, 0)
        Note over BZ: esp_rom_delay_us(185 µs)
    end
    BZ-->>App: return
    deactivate BZ
```

---

## 初始化與使用流程

```mermaid
flowchart TD
    AM[app_main] --> BI[buzzer_init]
    AM --> OI[其他硬體初始化\n按鈕 · 觸控 · 顯示器 · 編碼器]

    BI --> GC{GPIO_IS_VALID_GPIO\nBUZZER_PIN ?}
    GC -- 否  --> NOP1[return - 無動作]
    GC -- 是 --> GP[gpio_config 推挽輸出\n設定電位為 LOW]
    GP --> RDY[蜂鳴器就緒]

    RDY --> EV[使用者動作 / 更新事件]
    EV --> BS[buzzer_beep_short]
    BS --> GC2{GPIO_IS_VALID_GPIO\nBUZZER_PIN ?}
    GC2 -- 否  --> NOP2[return - 無操作]
    GC2 -- 是 --> WV[產生 108 個方波週期\n在 2700 Hz 下約 40 ms]
    WV --> DONE[傳回呼叫者]
```

---

## 自訂 Bootloader 變體（僅限 `pibot_pendant_v1_0`）

`pibot_pendant_v1_0` 開發板隨附一個自訂的 ESP-IDF bootloader 元件（`Factory/custom_bootloader/hooks.c`），其中含有自己獨立的一組蜂鳴器基礎函式。這些函式在 bootloader 階段執行——早於 IDF 應用框架初始化——因此無法與 factory app 層共用程式碼或週邊設備。

此實作使用 `gpio_ll_set_level()`（直接暫存器存取）而非 `gpio_set_level()`，以避免任何驅動程式框架的相依性。

### Bootloader 階段的蜂鳴器函式

| 函式 | 頻率 | 持續時間 | 用途 |
|---|---|---|---|
| `buzzer_tone(freq_hz, duration_ms)` | 可設定 | 可設定 | 一般用途的位元翻轉（bit-bang）基礎函式 |
| `beep_short()` | 2700 Hz | 100 ms | 在救援模式中回應 BTN3 按下 |
| `beep_confirm()` | 2700 Hz + 3200 Hz | 150 ms + 150 ms | 確認 OTA 重設成功 |

### 具蜂鳴器回饋的救援啟動流程

```mermaid
flowchart TD
    BAI[bootloader_after_init] --> GI[初始化 GPIO：\n蜂鳴器 → 輸出\nBTN3 → 輸入 + 上拉]
    GI --> W[等待 100 ms - 上拉穩定]
    W --> BP{BTN3 已按下？}
    BP -- 否  --> NB[正常啟動 - 不發出嗶聲]
    BP -- 是 --> BS[beep_short\n2700 Hz / 100 ms\n確認]
    BS --> WR{等待放開 BTN3\n最多 5 s}
    WR -- 逾時 --> NB
    WR -- 已放開 --> BOE[backup_and_erase_otadata]
    BOE --> BC[嗶聲確認\n2700 Hz + 3200 Hz\n成功]
    BC --> RST[軟體重置\n出廠分割區啟動]
```

> bootloader 版本是刻意設計為獨立自主的。它透過 `hw_config.h` 共用相同的 `BUZZER_PIN` 定義，但會編譯為独立的 ESP-IDF bootloader 元件，並連結至 bootloader 映像檔，而非 factory 應用程式二進位檔。

---

## 元件相依性

```mermaid
graph LR
    FBZ[factory_buzzer]
    HW[hw_config.h<br/><i>BUZZER_PIN</i>]
    GPIO[driver/gpio.h<br/><i>gpio_config · gpio_set_level</i>]
    ROM[esp_rom_sys.h<br/><i>esp_rom_delay_us</i>]

    FBZ --> HW
    FBZ --> GPIO
    FBZ --> ROM

    BSP[bsp_buzzer<br/><i>主應用程式－工廠測試未使用</i>]
    style BSP fill:#cccccc,stroke:#999,color:#333,stroke-dasharray: 5 5
```

`factory_buzzer` 是一個葉節點驅動程式，沒有跨模組的執行期相依性。唯一的執行期關係是 `factory_core` 會在 `app_main` 的動作確認點呼叫 `buzzer_beep_short()`。

---

## 與其他模組的關係

| 模組 | 關係 |
|---|---|
| [bsp_buzzer](bsp_buzzer.md) | 主應用的蜂鳴器驅動 — LEDC + FreeRTOS；完全獨立的子系統，未用於 factory 情境 |
| [factory_app](factory_app.md) | 上層模組；`app_main` 在啟動時呼叫 `buzzer_init()`，並以 `buzzer_beep_short()` 確認動作 |
| [factory_buttons](factory_buttons.md) | 同層的輸入驅動程式；兩者在 `app_main` 中一起初始化 |
| [factory_hardware_drivers](factory_app.md) | 同層的模組群組，包含 ESP32-S3 板系適用的對應蜂鳴器、按鍵、編碼器與觸控 |
| [custom_bootloader](factory_app.md) | 僅限 `pibot_pendant_v1_0` — 提供獨立於應用層的暫存器層級蜂鳴器，用於應用層啟動前的回復訊號 |
