---
title: "factory_encoder"
---

# factory_encoder

## 總覽

`factory_encoder` 是僅供出廠應用（factory application）使用的旋轉編碼器驅動程式。它透過 ESP-IDF 的 **PCNT**（Pulse Counter，脈衝計數器）週邊，提供一個精簡且不使用中斷的正交解碼（quadrature decoding）實作。

此驅動程式只對外提供兩個函式 —— `encoder_init()` 與 `encoder_read()` —— 並由出廠應用程式的主迴圈直接輪詢。其中沒有 ISR、沒有 FreeRTOS 佇列，也沒有回呼函式；此設計刻意保持最簡單的形式，以符合出廠應用的情境，在該情境下約 100 ms 的輪詢間隔已完全足夠。

同一份實作在所有支援的開發板上完全共用。編譯期的條件檢查（`GPIO_IS_VALID_GPIO`）讓同一個二進位檔案也能在沒有實體編碼器的開發板上執行：`encoder_init()` 會立即回傳 `ESP_OK`，而 `encoder_read()` 一律回傳 0。

---

## 在系統中的位置

`factory_encoder` 位於 [Factory Application & Bootloader](factory_app.md) 層之內。它是一個硬體輸入驅動程式，與 [factory_buttons](factory_buttons.md) 及 [factory_touch](factory_touch.md) 屬於同層级的伙伴模組。這三者都由 `main.c` 中的 `factory_input_dispatch` 使用，以產生供選單系統使用的統一導覽事件。

```mermaid
graph TD
    FA["factory_app<br/>(main.c)"]
    FID["factory_input_dispatch<br/>(dispatch_button / touch_hint_hit_test)"]
    FMS["factory_menu_system<br/>(menu_move / menu_select)"]
    FE["factory_encoder<br/>encoder_init / encoder_read"]
    FB["factory_buttons<br/>button_is_pressed / button_wait_press"]
    FT["factory_touch<br/>touch_init / touch_read"]

    FA --> FID
    FID --> FMS
    FE -->|點擊次數| FID
    FB -->|已按下| FID
    FT -->|x,y| FID
```

在硬體層級，出廠編碼器驅動程式是量產版 [bsp_physical_inputs](bsp_physical_inputs.md) `phy_encoder` 驅動的簡化版本。量產版驅動程式加入了回呼支援（`encoder_pcnt_on_reach`）與累計步數追蹤（`phy_encoder_get_total_steps`）；出廠版驅動程式則省略這些功能，讓出廠韌體保持精簡、單純。

---

## 支援的開發板

`factory_encoder` 模組會為下列開發板實體化（每個開發板目錄各有一份 `encoder.c`）。所有檔案的內容完全相同；只有 `hw_config.h` 中的引腳常數不同。

| 開發板 | 原始碼檔案 |
|---|---|
| esp32_3248s035c | `boards/esp32_3248s035c/Factory/main/encoder.c` |
| esp32_3248s035r | `boards/esp32_3248s035r/Factory/main/encoder.c` |
| esp32s3_4827s043c | `boards/esp32s3_4827s043c/Factory/main/encoder.c` |
| esp32s3_8048_touch_lcd_7 | `boards/esp32s3_8048_touch_lcd_7/Factory/main/encoder.c` |
| esp32s3_8048s043c | `boards/esp32s3_8048s043c/Factory/main/encoder.c` |
| esp32s3_8048s050c | `boards/esp32s3_8048s050c/Factory/main/encoder.c` |

各開發板專屬的引腳指派是透過 `hw_config.h`（`ENCODER_A_PIN`、`ENCODER_B_PIN`）注入。沒有實體編碼器的開發板會將這些常數定義為 `GPIO_NUM_NC`。

---

## 架構

### 靜態狀態

```c
static pcnt_unit_handle_t s_pcnt_unit = NULL;  // PCNT unit handle
static bool s_initialized = false;              // guard for encoder_read()
```

所有狀態皆為檔案靜態且僅存在於模組內部。沒有共用的資料結構，也沒有同步處理的額外開銷——相當適合單執行緒的工廠應用。

### PCNT 設定

驅動程式會設定一個 PCNT 單元，並使用兩個通道來執行標準的正交解碼：

```mermaid
flowchart LR
    subgraph Encoder_Hardware["編碼器硬體"]
        A["訊號 A<br/>（ENCODER_A_PIN）"]
        B["訊號 B<br/>（ENCODER_B_PIN）"]
    end

    subgraph PCNT_Unit["PCNT 單元（限制 ±1000）"]
        CHA["通道 A<br/>edge=A_PIN，level=B_PIN"]
        CHB["通道 B<br/>edge=B_PIN，level=A_PIN"]
        CTR["計數器暫存器"]
    end

    A -->|邊緣訊號| CHA
    B -->|電平訊號| CHA
    B -->|邊緣訊號| CHB
    A -->|電平訊號| CHB
    CHA -->|±1| CTR
    CHB -->|±1| CTR
```

**A 通道邊緣動作：**
- A 的正緣 → DECREASE（順時針方向移動）
- A 的負緣 → INCREASE

**A 通道電平動作：**
- B 為高電位 → KEEP 目前的動作
- B 為低電位 → INVERSE 目前的動作

**B 通道邊緣動作：**
- B 的正緣 → INCREASE
- B 的負緣 → DECREASE

**B 通道電平動作：**
- A 為高電位 → KEEP 目前的動作
- A 為低電位 → INVERSE 目前的動作

這會產生標準的正交（quadrature）解碼表：每個完整機械週期共有四次計數器狀態轉換，兩路信號的每個邊緣各對應一次。搭配 `PULSES_PER_DETENT = 4`，所得的整數除法對於標準的每週期 4 脈波編碼器而言，每個機械定位段（detent）剛好產生一次 click。

### 突波濾波器

在 PCNT 單元上套用了 1000 ns 的硬體突波濾波器：

```c
pcnt_glitch_filter_config_t filt = { .max_glitch_ns = 1000 };
pcnt_unit_set_glitch_filter(s_pcnt_unit, &filt);
```

此值刻意與正式版 `phy_encoder` 驅動程式所使用的設定相同，以確保整個韌體生命週期中的去抖動（debounce）行為一致。

---

## API

### `encoder_init()`

```c
esp_err_t encoder_init(void);
```

**Responsibility**：設定 PCNT 單元、套用毛刺濾波器、設定兩個通道上的正交解碼動作、啟用內部上拉電阻，並啟動計數器。

**Flow**：

```mermaid
flowchart TD
    START([已呼叫 encoder_init]) --> CHK{"GPIO_IS_VALID_GPIO\nA_PIN 與 B_PIN？"}
    CHK -- 否 --> SKIP["記錄：此開發板上沒有編碼器\nreturn ESP_OK\ns_initialized 維持 false"]
    CHK -- 是 --> UNIT["pcnt_new_unit\n（上限 ±1000）"]
    UNIT --> FILT["pcnt_unit_set_glitch_filter\n（1000 ns）"]
    FILT --> CHA["pcnt_new_channel A\nedge=A_PIN、level=B_PIN"]
    CHA --> CHB["pcnt_new_channel B\nedge=B_PIN、level=A_PIN"]
    CHB --> EDGE["設定 edge 與 level 動作\n（正交解碼表）"]
    EDGE --> PULL["gpio_set_pull_mode\nA 與 B 使用 PULLUP_ONLY"]
    PULL --> EN["pcnt_unit_enable\npcnt_unit_clear_count\npcnt_unit_start"]
    EN --> DONE["s_initialized = true\nreturn ESP_OK"]
```

**注意事項**：
- 所有 ESP-IDF 呼叫都使用 `ESP_ERROR_CHECK`——任何硬體失敗都會以 panic 中止。這對於出廠測試環境相當合適，因為設定錯誤的開發板必須能立即被察覺。
- 內部 pull-up 電阻會被打開，因為所有支援的開發板在編碼器訊號線上都沒有提供外部 pull-up 電阻。
- `s_initialized` 旗標可避免 `encoder_read()` 在沒有編碼器的開發板上，對 NULL handle 呼叫 `pcnt_unit_get_count()`。

**傳回值**：`esp_err_t`——正常運作時一律為 `ESP_OK`（硬體錯誤會透過 `ESP_ERROR_CHECK` 觸發 panic）。

---

### `encoder_read()`

```c
int encoder_read(void);
```

**職責**：回傳自上次呼叫以來累積的 detent（定位段）_click_ 次數，然後重設計數器。

**流程**：

```mermaid
flowchart TD
    START([已呼叫 encoder_read]) --> CHK{s_initialized？}
    CHK -- 否 --> RET0[return 0]
    CHK -- 是 --> GET["pcnt_unit_get_count → count"]
    GET --> DIV["clicks = count / PULSES_PER_DETENT"]
    DIV --> NZ{clicks != 0？}
    NZ -- 否 --> RETC[return 0]
    NZ -- 是 --> CLR["pcnt_unit_clear_count\n（捨棄剩餘脈波）"]
    CLR --> LOG["ESP_LOGV: pulses=X clicks=Y"]
    LOG --> RETV[return clicks]
```

**傳回值**：自上次非零讀取以來的定位咔噠（detent click）次數，以整數表示。
- 正數 → 順時針旋轉
- 負數 → 逆時針旋轉
- 0 → 未偵測到移動，或此電路板上未安裝編碼器

**餘數處理**：將原始脈衝數除以 `PULSES_PER_DETENT` 後，任何剩餘脈衝會在計數器被清除時予以捨棄。此設計可防止誤差隨時間累積而漂移。在以 100 ms 輪詢時，遺漏餘數而產生可見導覽錯誤的機率微乎其微——在正常手動旋轉速度下，部分機械定位段永遠不會在兩次輪詢之間完成。

---

## 資料流

```mermaid
sequenceDiagram
    participant HW as 編碼器硬體
    participant PCNT as ESP-IDF PCNT 驅動程式
    participant ENC as factory_encoder
    participant ML as 工廠主迴圈

    HW->>PCNT: A/B 訊號邊緣（硬體、連續）
    PCNT->>PCNT: 遞增／遞減計數器暫存器

    ML->>ENC: encoder_read()
    ENC->>PCNT: pcnt_unit_get_count()
    PCNT-->>ENC: 原始計數（例如 8）
    ENC->>ENC: clicks = 8 / 4 = 2
    ENC->>PCNT: pcnt_unit_clear_count()
    ENC-->>ML: 2（兩個順時針定位段）

    ML->>ML: dispatch_button / menu_move(+2)
```

---

## 與工廠測試程式的整合

`encoder_init()` 會在 `app_main()` 啟動時被呼叫一次，與 `buttons_init()`、`buzzer_init()` 及 `touch_init()` 一同執行。從那個時點開始，工廠測試程式的主迴圈會在每次迭代時輪詢 `encoder_read()`（約 100 ms），並將結果傳遞給 `factory_input_dispatch` 中的 `dispatch_button()`。

```mermaid
sequenceDiagram
    participant AM as app_main
    participant ENC as encoder_init
    participant BT as buttons_init
    participant ML as 主迴圈
    participant ER as encoder_read
    participant DB as dispatch_button
    participant MM as menu_move

    AM->>ENC: encoder_init()
    AM->>BT: buttons_init()
    AM->>ML: 進入輪詢迴圈

    loop 每 100ms
        ML->>ER: encoder_read()
        ER-->>ML: 點擊數
        ML->>DB: dispatch_button(clicks, ...)
        DB->>MM: menu_move(clicks)
    end
```

编码器在具備實體旋鈕控制的板子上提供主要的導覽輸入。在沒有此類控制的板子上（例如僅支援觸控的面板），`encoder_read()` 會靜默地回傳 0，所有導覽都完全透過觸控與按鍵處理。

---

## 主要常數與可調整參數

| 常數 | 數值 | 定義於 | 用途 |
|---|---|---|---|
| `PULSES_PER_DETENT` | `4` | `encoder.c` | 每個機械定位段（detent）的原始 PCNT 脈衝數。若旋轉感覺太靈敏則調高；若太遲鈍則調低。 |
| `high_limit` | `1000` | `encoder_init()` | PCNT 計數器上限——防止兩次輪詢之間發生硬體溢位回繞。 |
| `low_limit` | `-1000` | `encoder_init()` | PCNT 計數器下限。 |
| `max_glitch_ns` | `1000` | `encoder_init()` | 硬體去抖動（debounce）時間窗，單位為奈秒。與量產韌體的設定一致。 |
| `ENCODER_A_PIN` | 板子特定 | `hw_config.h` | 编码器訊號 A 的 GPIO 編號。若板子上沒有编码器，請設為 `GPIO_NUM_NC`。 |
| `ENCODER_B_PIN` | 板子特定 | `hw_config.h` | 编码器訊號 B 的 GPIO 編號。若板子上沒有编码器，請設為 `GPIO_NUM_NC`。 |

---

## 與量產编码器驅動程式的關係

原廠编码器驅動程式與量產 BSP 编码器驅動程式（`phy_encoder`）是平行但彼此獨立的實作，兩者都以相同的 ESP-IDF PCNT 週邊為基礎：

| 功能 | `factory_encoder` | `bsp_physical_inputs` / `phy_encoder` |
|---|---|---|
| 週邊 | PCNT | PCNT |
| 正交解碼（2 通道） | ✅ | ✅ |
| 毛刺濾波（1000 ns） | ✅ | ✅ |
| 板子未安裝的防護（`GPIO_NUM_NC`） | ✅ | ✅ |
| ISR／reach 回呼 | ❌ | ✅ `encoder_pcnt_on_reach` |
| 累計步數追蹤 | ❌ | ✅ `phy_encoder_get_total_steps` |
| 設定結構（`phy_encoder_config_t`） | ❌（僅有引腳常數） | ✅ |
| 去初始化 | ❌ | ✅ `phy_encoder_deinit` |

原廠驅動程式刻意省略它不需要的功能。原廠應用程式是短暫存在的（只執行一次，用於硬體驗證與燒錄），因此去初始化與中斷驅動的累計只會增加複雜度而沒有任何好處。

---

## 記錄

本模組遵循 [factory_logging](factory_logging.md)（`factory_log.h`）所提供的一般原廠記錄慣例：

| 巨集 | 層級 | 觸發時機 |
|---|---|---|
| `FACTORY_LOGD` | Debug | `encoder_init()`：板子未安裝而跳過的訊息，以及初始化成功的摘要（含引腳編號與脈衝速率）。 |
| `ESP_LOGV` | Verbose | `encoder_read()`：每次讀取的追蹤紀錄，顯示原始脈衝計數與計算出的 click 值。 |

詳細輸出（`ESP_LOGV`）在一般建置中會被抑制。若要在新的板子上除錯编码器靈敏度並觀察原始脈衝資料，請以 `CONFIG_LOG_DEFAULT_LEVEL_VERBOSE` 建置，或暫時將該記錄呼叫提升為 `ESP_LOGD`。

---

## 相關模組

| 模組 | 關係 |
|---|---|
| [factory_app](factory_app.md) | 上層應用程式；擁有 `app_main()` 以及呼叫這兩個 API 函式的輪詢主迴圈。 |
| [factory_buttons](factory_buttons.md) | 同層的輸入驅動程式；實體按鍵會送入相同的 `dispatch_button()` 路徑。 |
| [factory_touch](factory_touch.md) | 同層的輸入驅動程式；電容式／電阻式觸控面板同樣會整合進 `dispatch_button()`。 |
| [factory_logging](factory_logging.md) | 提供 `FACTORY_LOGD` 巨集，以及所有 factory 驅動程式共用的 SD 堆疊靜音輔助函式。 |
| [bsp_physical_inputs](bsp_physical_inputs.md) | 量產韌體的對應版本（`phy_encoder`）；功能完整的編碼器驅動程式，含回呼函式與去初始化。 |
