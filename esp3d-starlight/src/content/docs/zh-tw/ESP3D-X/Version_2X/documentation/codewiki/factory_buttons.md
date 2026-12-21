---
title: "Factory Buttons 模組"
---

# Factory Buttons 模組

## 概述

`factory_buttons` 模組是一個輕量且可攜的 GPIO 按鈕驅動程式，僅供 [Factory 應用程式](factory_app.md) 內部使用。它提供一個極簡的輪詢式 API，用於在支援的 ESP32 開發板上初始化、查詢以及等待最多三個實體按鍵，供出廠測試與韌體燒錄作業使用。

其實現在**所有支援的開發板上完全相同**。與開發板相關的引腳指派各自隔離在該板的 `hw_config.h` 中，使驅動程式邏輯保持完全通用。對於沒有實體按鍵的開發板（引腳定義為 `GPIO_NUM_NC`），也能安全地處理：初始化會無聲地不執行任何動作，而所有查詢都會回傳 `false`/`BTN_NONE`。

---

## 架構與在 Factory 應用程式中的位置

`factory_buttons` 模組是數個硬體輸入驅動程式之一，負責將輸入事件送入 Factory 應用程式的核心邏輯。它與 [Factory 編碼器](factory_encoder.md) 及 [Factory 觸控](factory_touch.md) 驅動程式共同提供實體導航輸入層，供 Factory Input Dispatch 子系統使用。

```mermaid
graph TD
    subgraph Factory_Application["工廠應用 (factory_app)"]
        CORE["factory_core<br/>(app_main、選單系統)"]
        DISPATCH["factory_input_dispatch<br/>(dispatch_button, touch_hint_hit_test)"]
        FEEDBACK["factory_visual_feedback<br/>(draw_progress, draw_result…)"]
        ACTIONS["factory_update_actions<br/>(action_sd_update, action_boot_partition…)"]

        subgraph Hardware_Drivers["硬體輸入驅動程式"]
            BUTTONS["📦 factory_buttons<br/>(buttons_init, button_is_pressed,<br/>button_wait_press)"]
            ENCODER["factory_encoder<br/>(encoder_init, encoder_read)"]
            TOUCH["factory_touch<br/>(touch_init, touch_read)"]
        end
    end

    BUTTONS --> DISPATCH
    ENCODER --> DISPATCH
    TOUCH --> DISPATCH
    DISPATCH --> CORE
    CORE --> FEEDBACK
    CORE --> ACTIONS

    subgraph Support_Drivers["支援驅動程式"]
        GFX["factory_graphics<br/>(gfx_*)"]
        BUZZER["factory_buzzer<br/>(buzzer_beep_short)"]
        SDCARD["factory_sdcard<br/>（sdcard_mount/unmount）"]
    end

    FEEDBACK --> GFX
    ACTIONS --> SDCARD
    DISPATCH --> BUZZER
```

---

## 模組元件

此模組提供一個四函式的 API。其中一個函式（`pin_bit`）是 `static` 的內部輔助函式，在該編譯單元之外不可見；其餘三個則構成 `buttons.h` 中所宣告的公開介面。

```mermaid
classDiagram
    class factory_buttons {
        -gpio_num_t btn_pins[3]
        -uint64_t pin_bit(gpio_num_t pin)
        +void buttons_init()
        +bool button_is_pressed(button_id_t btn)
        +button_id_t button_wait_press(uint32_t timeout_ms)
    }

    class buttons_h {
        <<header>>
        +BTN_NONE
        +BTN_1
        +BTN_2
        +BTN_3
        +button_id_t
    }

    class hw_config_h {
        <<board config>>
        +BUTTON_1_PIN
        +BUTTON_2_PIN
        +BUTTON_3_PIN
    }

    class esp_idf_gpio {
        <<ESP-IDF>>
        +gpio_config()
        +gpio_get_level()
        +GPIO_IS_VALID_GPIO()
    }

    class freertos {
        <<FreeRTOS>>
        +vTaskDelay()
        +pdMS_TO_TICKS()
    }

    factory_buttons --> buttons_h : 宣告型別與 API
    factory_buttons --> hw_config_h : 讀取引腳指派
    factory_buttons --> esp_idf_gpio : 設定並讀取 GPIO
    factory_buttons --> freertos : 延遲以進行去抖動與輪詢
```

---

## API 參考

### `static uint64_t pin_bit(gpio_num_t pin)` *(內部)*

安全地將 GPIO 編號轉換為與 `gpio_config_t.pin_bit_mask` 相容的 64 位元位元遮罩。對於任何未通過 `GPIO_IS_VALID_GPIO()` 檢查的引腳（包括 `GPIO_NUM_NC = -1`），都會傳回 `0ULL`。這樣可避免編譯器在將未使用的按鍵引腳定義為 `GPIO_NUM_NC` 的開發板上，針對負數左移操作發出警告。

```c
static uint64_t pin_bit(gpio_num_t pin)
{
    return GPIO_IS_VALID_GPIO(pin) ? (1ULL << pin) : 0ULL;
}
```

---

### `void buttons_init(void)`

將 `BTN_1`、`BTN_2` 與 `BTN_3` 的 GPIO 引腳設定為具內部上拉的輸入模式。使用 `pin_bit()` 組出合併後的遮罩；**若計算出的遮罩為零（所有引腳都是 `GPIO_NUM_NC`），則會直接無聲回傳而不呼叫 `gpio_config()`**，使此函式在沒有實體按鈕的開發板上也能安全執行。

| GPIO 參數             | 值                    | 理由                                |
|----------------------|-------------------------|-------------------------------------|
| `mode`               | `GPIO_MODE_INPUT`       | 唯讀                                |
| `pull_up_en`         | `GPIO_PULLUP_ENABLE`    | 低電位觸發（Active-LOW）接法；未觸發時為 HIGH |
| `pull_down_en`       | `GPIO_PULLDOWN_DISABLE` | 已有上拉，不需要                    |
| `intr_type`          | `GPIO_INTR_DISABLE`     | 純輪詢，不使用 ISR                  |

**呼叫者：** [factory_core](factory_app.md) 中的 `app_main`，於硬體初始化期間呼叫。

---

### `bool button_is_pressed(button_id_t btn)`

立即性的非阻塞 GPIO 電位讀取。若指定按鈕目前處於按壓狀態，則回傳 `true`。

| 條件                               | 回傳值         |
|------------------------------------|--------------|
| `btn` 不在 `[BTN_1, BTN_3]` 範圍內 | `false`      |
| 引腳不是有效的 GPIO                | `false`      |
| `gpio_get_level(pin) == 0`        | `true`       |
| `gpio_get_level(pin) == 1`        | `false`      |

低電位觸發（Active-LOW）慣例：按鈕按下時將 GPIO 線拉至 GND；放開時由上拉電阻維持 HIGH。

**呼叫者：** 由 `button_wait_press()`（內部）呼叫，並在需要立即輪詢狀態的輸入派發層中直接呼叫（例如 `dispatch_button`）。

---

### `button_id_t button_wait_press(uint32_t timeout_ms)`

阻塞式輪詢，以 20 ms 間隔依序掃描所有按鈕（`BTN_1` → `BTN_3`）。當偵測到按鈕被按下時，會套用 50 ms 去彈跳延遲並重新檢查電位。在按鈕完全放開之後，再經過 50 ms 的放開後穩定延遲，才回傳該按鈕的識別碼。逾時時回傳 `BTN_NONE`。

| 參數            | 值  | 說明                                          |
|----------------|-------|---------------------------------------------|
| 輪詢間隔        | 20 ms | 決定最壞情況下的回應延遲                      |
| 去彈跳延遲      | 50 ms | 同時套用於按壓偵測與放開後的穩定等待          |
| 逾時 = 0        | —     | 無限等待；迴圈會持續執行直到有按鈕被按下       |

**呼叫者：** [factory_core](factory_app.md) 中的 `app_main`（開機初始的閘門檢查）與 `dispatch_button`（選單導覽）。

---

## 按鈕按壓偵測流程

```mermaid
flowchart TD
    START([呼叫 button_wait_press]) --> TIMEOUT_CHECK{timeout_ms == 0\n或 elapsed < timeout？}
    TIMEOUT_CHECK -- 否 --> RETURN_NONE([return BTN_NONE])
    TIMEOUT_CHECK -- 是 --> SCAN[掃描 BTN_1 至 BTN_3]
    SCAN --> PRESSED{button_is_pressed?}
    PRESSED -- 否 --> DELAY1[vTaskDelay 20 ms\nelapsed += 20]
    DELAY1 --> TIMEOUT_CHECK
    PRESSED -- 是 --> DEBOUNCE1[vTaskDelay 50 ms\n去抖動]
    DEBOUNCE1 --> RECHECK{button_is_pressed\n再壓一次？}
    RECHECK -- 否 / 彈跳 --> DELAY1
    RECHECK -- 是 --> WAIT_RELEASE[輪詢直到放開\n每 20 ms]
    WAIT_RELEASE --> DEBOUNCE2[vTaskDelay 50 ms\n放開後穩定]
    DEBOUNCE2 --> RETURN_BTN([return button_id_t])
```

---

## 開發板支援矩陣

驅動程式的實作在所有開發板上都完全相同。只有各開發板的 `hw_config.h` 中的引腳指派不同。沒有實體按鈕的開發板會將未使用的引腳常數設為 `GPIO_NUM_NC`,使 `buttons_init()` 完全跳過 GPIO 設定。

| 開發板 | 按鈕檔案路徑 | 備註 |
|---|---|---|
| `esp32_3248s035c` | `boards/esp32_3248s035c/Factory/main/buttons.c` | 最多 3 個實體按鈕 |
| `esp32_3248s035r` | `boards/esp32_3248s035r/Factory/main/buttons.c` | 最多 3 個實體按鈕 |
| `esp32s3_4827s043c` | `boards/esp32s3_4827s043c/Factory/main/buttons.c` | 最多 3 個實體按鈕 |
| `esp32s3_8048_touch_lcd_7` | `boards/esp32s3_8048_touch_lcd_7/Factory/main/buttons.c` | 最多 3 個實體按鈕 |
| `esp32s3_8048s043c` | `boards/esp32s3_8048s043c/Factory/main/buttons.c` | 最多 3 個實體按鈕 |
| `esp32s3_8048s050c` | `boards/esp32s3_8048s050c/Factory/main/buttons.c` | 最多 3 個實體按鈕 |

> **注意:** 開發板 `esp32s3_8048s070c`、`esp32s3_bzm_tft35_gt911`、`esp32s3_hmi43v3`、`esp32s3_zx3d50ce02s_usrc_4832` 與 `pibot_pendant_v1_0` 也附有 `buttons.c`,但在模組樹中被歸類於 `factory_hardware_drivers` / `factory_app_core` 之下。它們的實作遵循相同的一致性模式。

---

## 相依性

```mermaid
graph LR
    subgraph factory_buttons_mod["factory_buttons (buttons.c)"]
        IMPL[實作]
    end

    subgraph Internal_Headers["開發板本地標頭檔"]
        BTN_H["buttons.h\n(button_id_t、API 宣告)"]
        HW_H["hw_config.h\n(BUTTON_1/2/3_PIN)"]
    end

    subgraph ESP_IDF["ESP-IDF"]
        GPIO["driver/gpio.h\n(gpio_config、gpio_get_level、\nGPIO_IS_VALID_GPIO)"]
    end

    subgraph FreeRTOS_mod["FreeRTOS"]
        TASK["freertos/task.h\n(vTaskDelay、pdMS_TO_TICKS)"]
    end

    IMPL --> BTN_H
    IMPL --> HW_H
    IMPL --> GPIO
    IMPL --> TASK
```

| 相依性 | 類型 | 用途 |
|---|---|---|
| `buttons.h` | 本地標頭檔 | 宣告 `button_id_t` 列舉（`BTN_NONE`、`BTN_1`–`BTN_3`）與函式原型 |
| `hw_config.h` | 開發板專用標頭檔 | 提供 `BUTTON_1_PIN`、`BUTTON_2_PIN`、`BUTTON_3_PIN` GPIO 編號常數 |
| `driver/gpio.h` (ESP-IDF) | 系統 | `gpio_config_t`、`gpio_config()`、`gpio_get_level()`、`GPIO_IS_VALID_GPIO()` |
| `freertos/FreeRTOS.h` + `freertos/task.h` | 系統 | `vTaskDelay()`、`pdMS_TO_TICKS()`，用於去彈跳與輪詢延遲 |

---

## 設計說明

**不使用中斷。**
此驅動程式採用純輪詢（`GPIO_INTR_DISABLE`）。這是針對工廠應用情境所做的刻意設計，在該情境下，簡單性與可預測性比中斷驅動輸入所能帶來的效率提升更重要。工廠應用程式不受即時 UI 的約束。

**低電位有效（Active-LOW）慣例。**
所有按鈕皆接線為按下時將 GPIO 拉至低電位。已啟用內部上拉電阻，因此空閒狀態為 HIGH，無需外部元件。

**`GPIO_NUM_NC` 防護。**
`pin_bit()` 輔助函式將無效引腳的檢查集中處理。此設計讓 `buttons_init()` 能組出涵蓋三個按鈕引腳的合併位元遮罩，並在開發板上沒有實體按鈕時完全跳過 `gpio_config()`，而不需要在初始化程式碼中散放各引腳的條件判斷。

**具放開偵測的阻塞式等待。**
`button_wait_press()` 會等待按鈕完全放開後才返回。這可避免同一次按下被消耗兩次（一次在 `button_wait_press()` 內部，一次是呼叫端後續的 `button_is_pressed()` 輪詢），並讓呼叫端不必自行實作放開狀態的追蹤。

**僅供工廠應用。**
此模組僅供工廠應用程式使用。量產韌體使用另一套獨立的輸入系統。關於主應用程式中的執行期按鈕處理，請參見 BSP 的[實體輸入層](Hardware_Peripheral_Drivers.md)（`phy_buttons_config_t`）以及主韌體的[控制事件](Hardware_Peripheral_Drivers.md)處理管線。

---

## 相關模組

| 模組 | 關係 |
|---|---|
| [工廠應用程式 (factory_app)](factory_app.md) | 上層模組；負責初始化順序，並呼叫 `buttons_init()` 與 `button_wait_press()` |
| [工廠編碼器](factory_encoder.md) | 同層輸入驅動程式；提供旋轉編碼器導覽，作為按鍵的替代方案 |
| [工廠觸控](factory_touch.md) | 同層輸入驅動程式；在配有電容式觸控面板的開發板上提供觸控螢幕導覽 |
| [工廠蜂鳴器](factory_buzzer.md) | 同層模組；提供由輸入分派層在按鈕事件時觸發的音效回饋 |
| [工廠圖形](factory_graphics.md) | 同層模組；繪製按鈕提示圖層（`draw_button_hint_at`、`draw_button_hints`），對應此處處理的實體按鈕 |
| [硬體抽象層](Hardware_Peripheral_Drivers.md) | 提供量產韌體中使用的等價執行期按鈕驅動程式（`phy_buttons_config_t`）— 工廠應用程式不使用 |
