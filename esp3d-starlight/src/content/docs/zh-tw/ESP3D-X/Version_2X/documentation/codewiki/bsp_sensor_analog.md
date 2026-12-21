---
title: "BSP Sensor Analog 模組"
---

# BSP Sensor Analog 模組

## 簡介

`bsp_sensor_analog` 模組是適用於 ESP32/ESP32-S3 平台的輕量通用類比感測器驅動程式。它在 ESP-IDF 5.x 的 `adc_oneshot` API 之上提供了乾淨的抽象層，並專為**遙測／監控用途**而設計——量測電壓、溫度（透過熱敏電阻）或任何其他可表示為類比電壓的物理量。

主要設計特性：

| 屬性 | 內容 |
|---|---|
| 位置 | `hardware/common/drivers/sensor_analog/` |
| 範圍 | 單一共用實體（singleton） |
| ADC API | ESP-IDF `adc_oneshot`（oneshot 模式） |
| 建置旗標 | `SENSOR_ANALOG=ON` → `ESP3D_SENSOR_ANALOG_FEATURE=1` |
| 過濾 | 無（遙測用途；過濾屬於應用層的責任） |
| 執行緒安全 | 不可重入——呼叫端必須自行序列化存取 |

> **請勿與**[`bsp_physical_inputs`](bsp_physical_inputs.md) 的電位計驅動程式（`phy_potentiometer`）混淆。兩者內部都使用 `adc_oneshot`，但扮演的角色完全不同。請參閱 [§ 與 `phy_potentiometer` 的關係](#與-phy_potentiometer-的關係)。

---

## 架構

### 在分層堆疊中的位置

```mermaid
graph TD
    subgraph Application["應用層"]
        ESP3D["ESP3DSensor<br/>(main/modules/sensors/esp3d_sensor.h/.cpp)"]
    end
    subgraph HAL["硬體抽象層"]
        SA["sensor_analog<br/>(hardware/common/drivers/sensor_analog/)"]
        CUST["自訂化 Hook<br/>(customizations/sensor_analog/customizations.h)"]
    end
    subgraph IDF["ESP-IDF 5.x"]
        ADC["adc_oneshot API<br/>(esp_adc/adc_oneshot.h)"]
    end
    subgraph HW["實體硬體"]
        PIN["ADC GPIO 引腳<br/>(分壓電路、熱敏電阻等)"]
    end

    ESP3D -- "sensor_analog_read()" --> SA
    ESP3D -- "sensor_analog_get_unit()" --> SA
    CUST -- "轉換函式 + 單位字串" --> SA
    SA -- "adc_oneshot_read()" --> ADC
    ADC --> PIN
```

### 元件總覽

```mermaid
graph LR
    subgraph bsp_sensor_analog["bsp_sensor_analog (hardware/common/drivers/sensor_analog/)"]
        CFG["sensor_analog_config.h<br/>─────────────────<br/>sensor_analog_config_t<br/>sensor_analog_data_t<br/>sensor_analog_converter_fn_t"]
        HDR["sensor_analog.h<br/>─────────────────<br/>sensor_analog_configure()<br/>sensor_analog_read()<br/>sensor_analog_get_unit()<br/>sensor_analog_deinit()"]
        IMPL["sensor_analog.c<br/>─────────────────<br/>_config (static)<br/>_adc_handle (static)<br/>_is_initialized (static)"]
    end

    CFG --> HDR
    HDR --> IMPL
```

---

## 元件

### `sensor_analog_config.h` — 資料型別

#### `sensor_analog_converter_fn_t`

將原始 12 位元 ADC 值轉換為物理值的函式指標。

```c
typedef float (*sensor_analog_converter_fn_t)(int raw_value);
```

對於 12 位元 ADC，`raw_value` 的範圍為 0 到 4095。回傳的 `float` 單位由感測器需求決定。傳入 `NULL` 時，`sensor_analog_read()` 會使用原始整數值轉成的 `float`。

---

#### `sensor_analog_data_t`

由 `sensor_analog_read()` 填入的結果結構。

```c
typedef struct {
    bool  valid;    // true if the ADC read succeeded
    int   raw;      // Raw ADC integer (0-4095 at 12-bit)
    float value;    // Physical value after conversion (e.g. 3.14 V)
} sensor_analog_data_t;
```

| 欄位 | 說明 |
|---|---|
| `valid` | 防止使用到過期資料。使用 `value` 前務必先檢查此欄位。 |
| `raw` | 未經處理的 ADC 計數值。可用於校正或除錯。 |
| `value` | 轉換器輸出（未設定轉換器時為原始值轉成的 float）。 |

---

#### `sensor_analog_config_t`

啟動時一次傳入 `sensor_analog_configure()` 的設定。

```c
typedef struct {
    adc_unit_t                   adc_unit;      // ADC_UNIT_1 or ADC_UNIT_2
    adc_channel_t                adc_channel;   // ESP-IDF channel constant
    adc_atten_t                  adc_atten;     // ADC_ATTEN_DB_0/2_5/6/12
    adc_bitwidth_t               adc_bitwidth;  // ADC_BITWIDTH_12 (typical)
    sensor_analog_converter_fn_t converter;     // NULL = identity (raw as float)
    const char                  *unit;          // e.g. "V", "C", "%", "mV"
} sensor_analog_config_t;
```

| 欄位 | 指引 |
|---|---|
| `adc_unit` | 建議使用 `ADC_UNIT_1`。在 ESP32 上，Wi-Fi 啟用時無法使用 `ADC_UNIT_2`。 |
| `adc_atten` | `ADC_ATTEN_DB_12` 在 ESP32 上可提供 0–3.9 V 的輸入範圍；請依感測器輸出的電壓調整。 |
| `adc_bitwidth` | `ADC_BITWIDTH_12` 為標準的 12 位元解析度（0–4095）。 |
| `converter` | 設為 `NULL` 可輸出原始計數值，或指向特定板子的函式（見 [§ 自訂化](#customization)）。 |
| `unit` | 以指標儲存的字串——必須在驅動程式的整個生命週期內保持有效（請使用字串字面值或 `customizations.h` 中的巨集）。 |

---

### `sensor_analog.h` — 公開 API

#### `sensor_analog_configure()`

```c
esp_err_t sensor_analog_configure(const sensor_analog_config_t *config);
```

初始化 ADC oneshot 單位並設定所選通道。若已初始化，再次呼叫是安全的——會直接回傳 `ESP_OK` 而不會重新初始化。

| 傳回值 | 意義 |
|---|---|
| `ESP_OK` | 驅動程式已就緒 |
| `ESP_ERR_INVALID_ARG` | `config == NULL` |
| ESP-IDF ADC 錯誤 | 單位或通道設定失敗；`_adc_handle` 會被釋放並清空 |

---

#### `sensor_analog_read()`

```c
esp_err_t sensor_analog_read(sensor_analog_data_t *data);
```

執行一次 ADC oneshot 讀取，若已設定轉換器則轉換原始值。成功時 `data->valid` 會設為 `true`。

| 傳回值 | 意義 |
|---|---|
| `ESP_OK` | 已填入 `data`，`data->valid == true` |
| `ESP_ERR_INVALID_ARG` | `data == NULL` |
| `ESP_ERR_INVALID_STATE` | 驅動程式尚未初始化 |
| ESP-IDF ADC 錯誤 | 硬體讀取失敗；`data->valid` 維持為 `false` |

---

#### `sensor_analog_get_unit()`

```c
const char *sensor_analog_get_unit(void);
```

從儲存的設定中回傳單位字串（例如 `"V"`、`"C"`）。若尚未初始化或未設定單位，則回傳 `""`。

---

#### `sensor_analog_deinit()`

```c
void sensor_analog_deinit(void);
```

釋放 ADC oneshot 單位控制代碼並重設內部狀態。對已反初始化的驅動程式呼叫是安全的（無動作）。

---

## 資料流

```mermaid
sequenceDiagram
    participant BSP as board_init (BSP)
    participant SA as sensor_analog 驅動程式
    participant ADC as ESP-IDF adc_oneshot
    participant SENS as ESP3DSensor
    participant CB as 使用者回呼

    BSP->>SA: sensor_analog_configure(&config)
    SA->>ADC: adc_oneshot_new_unit()
    SA->>ADC: adc_oneshot_config_channel()
    ADC-->>SA: 控制代碼存入 _adc_handle

    loop 每 _interval 毫秒 (ESP3DSensor::handle)
        SENS->>SA: sensor_analog_read(&data)
        SA->>ADC: adc_oneshot_read(_adc_handle, channel, &raw)
        ADC-->>SA: 原始整數值
        SA->>SA: data.value = config.converter(raw)
        SA-->>SENS: ESP_OK, data.valid=true
        SENS->>CB: callback(data, user_ctx)
    end

    Note over SENS: getDataString() 呼叫<br/>sensor_analog_get_unit()
```

---

## 內部狀態機

```mermaid
stateDiagram-v2
    [*] --> Uninitialized : 模組已載入

    Uninitialized --> Initialized : sensor_analog_configure() 傳回 ESP_OK

    Initialized --> Reading : 已呼叫 sensor_analog_read()
    Reading --> Initialized : 讀取完成（成功或錯誤）

    Initialized --> Uninitialized : sensor_analog_deinit()

    Uninitialized --> Uninitialized : sensor_analog_deinit() [無動作]
    Initialized --> Initialized : sensor_analog_configure() [已初始化，立即傳回 ESP_OK]
```

**內部靜態變數：**

| 變數 | 型別 | 說明 |
|---|---|---|
| `_config` | `sensor_analog_config_t` | 初始化時傳入設定值的副本 |
| `_is_initialized` | `bool` | 防止重複初始化與讀取呼叫 |
| `_adc_handle` | `adc_oneshot_unit_handle_t` | ESP-IDF ADC 單位控制代碼 |

---

## 與建置系統的整合

```mermaid
graph TD
    A["CMakeLists.txt<br/>OPTION(SENSOR_ANALOG ON)"] --> B["cmake/features.cmake<br/>add_compile_options(-DESP3D_SENSOR_ANALOG_FEATURE=1)<br/>元件 'sensor_analog' 已納入建置"]
    B --> C["cmake/sanity_check.cmake<br/>驗證 SENSOR_DHT / SENSOR_BMP280 / SENSOR_ANALOG<br/>三者中恰好有一個為 ON"]
    C --> D["esp3d_sensor.cpp<br/>#if ESP3D_SENSOR_ANALOG_FEATURE<br/>#include 'sensor_analog.h'"]
    D --> E["ESP3DSensor::doRead()<br/>呼叫 sensor_analog_read()<br/>ESP3DSensor::getDataString()<br/>呼叫 sensor_analog_get_unit()"]
```

### 感測器類型之間的互斥

`cmake/sanity_check.cmake` enforces that **exactly one** sensor type is active per build:

| CMake Option | Driver | Measures |
|---|---|---|
| `SENSOR_DHT=ON` | `sensor_dht` | Temperature + Humidity (DHT11 / DHT22, 1-wire) |
| `SENSOR_BMP280=ON` | `sensor_bmp280` | Temperature + Pressure ± Humidity (I²C) |
| `SENSOR_ANALOG=ON` | `sensor_analog` | Any analog voltage (ADC) |

If no sensor is required, all three must be `OFF` and `ESP3D_SENSOR_FEATURE` must also be `OFF`.

---

## Customization

Board- or product-specific conversion logic lives exclusively in:

```
customizations/sensor_analog/customizations.h
```

This file is the **only file that should be edited** to adapt `sensor_analog` to a new sensor. The default ships with a linear voltage-divider example:

```c
// Unit label displayed after the value (e.g. in [ESP210] response)
#define SENSOR_ANALOG_UNIT_STR  "V"

// Converter: 12-bit ADC, ADC_ATTEN_DB_12 → 0–3.9 V linear range on ESP32
static inline float sensor_analog_converter(int raw_value)
{
    return (float)raw_value * 3.9f / 4095.0f;
}

#define SENSOR_ANALOG_CONVERTER_FN  sensor_analog_converter
```

### 常見轉換公式

| 感測器類型 | 單位字串 | 公式 |
|---|---|---|
| 直接電壓（11 dB 衰減，ESP32） | `"V"` | `raw * 3.9f / 4095.0f` |
| 直接電壓（11 dB 衰減，ESP32-S3） | `"V"` | `raw * 3.1f / 4095.0f` |
| NTC 熱敏電阻 | `"C"` | 對推導出的電壓套用 Steinhart-Hart 方程式 |
| 光源感測器（百分比） | `"%"` | `(float)raw * 100.0f / 4095.0f` |
| 原始值直接輸出 | `"raw"` | `NULL`（無轉換器；原始整數轉為 float） |

> **記憶體注意事項：** `sensor_analog_converter` 在標頭檔中為 `static inline`。它不會增加任何執行期額外開銷，初始化後也不需要額外的 RAM。

---

## 與應用層的整合

`ESP3DSensor` 類別（`main/modules/sensors/esp3d_sensor.h`）是 `sensor_analog` 在應用層唯一的消費者。它：

1. **不會呼叫** `sensor_analog_configure()`——該責任屬於 `board_init()`。
2. 在 `ESP3DSensor::doRead()` 中於每個輪詢間隔呼叫 `sensor_analog_read()`。
3. 將 `sensor_analog_data_t` 的欄位對應到 `ESP3DSensorData`（`analog_value`、`analog_raw`、`analog_valid`）。
4. 在 `getDataString()` 中呼叫 `sensor_analog_get_unit()`，以產生與 `[ESP210]` 指令及 WebSocket 派送相容的格式化輸出（例如 `"3.3[V]"`）。

```mermaid
graph LR
    SA["sensor_analog_read()<br/>sensor_analog_get_unit()"]
    ES["ESP3DSensor::doRead()<br/>ESP3DSensor::getDataString()"]
    CB["esp3d_sensor_cb_t 回呼<br/>(UI 更新、WebSocket 推送、...)"]
    CMD["ESP210 指令回應<br/>例如 '3.3[V]'"]

    SA --> ES
    ES --> CB
    ES --> CMD
```

如需 `ESP3DSensor`、其輪詢機制與 `[ESP210]` 整合的完整細節，請參閱**核心平台與應用服務（Core Platform & Application Services）**模組文件。

---

## 與 `phy_potentiometer` 的關係

兩種驅動程式內部都使用 `adc_oneshot`，但用途完全不同，不可混淆：

| 面向 | `sensor_analog` | `phy_potentiometer` |
|---|---|---|
| **角色** | 遙測感測器（監控、回報） | UI 輸入裝置（吊掛控制器速度／進給選擇器） |
| **位置** | `hardware/common/drivers/sensor_analog/` | `hardware/common/drivers/phy_potentiometer/` |
| **所屬模組** | `bsp_sensor_analog`（本模組） | [`bsp_physical_inputs`](bsp_physical_inputs.md) |
| **過濾** | 無（單次 oneshot 讀取） | 5 點滑動平均、自適應門檻 |
| **校正** | 無 | ADC 線性擬合或曲線擬合方案 |
| **輸出消費者** | `ESP3DSensor` → `[ESP210]` / WebSocket | `potentiometer_read_cb` → LVGL `LV_EVENT_POTENTIOMETER_CHANGED` |
| **建置旗標** | `SENSOR_ANALOG=ON` | `ESP3D_HARDWARE_POTENTIOMETER_FEATURE=1` |
| **可共存** | 可，位於不同的 ADC 通道 | 可，位於不同的 ADC 通道 |

---

## 使用範例

最精簡的板級設定（`board_init.c` 中採用的模式）：

```c
#include "sensor_analog.h"
#include "customizations/sensor_analog/customizations.h"

static const sensor_analog_config_t analog_sensor_cfg = {
    .adc_unit     = ADC_UNIT_1,
    .adc_channel  = ADC_CHANNEL_0,            // GPIO1 on ESP32-S3
    .adc_atten    = ADC_ATTEN_DB_12,           // 0–3.9 V input range (ESP32)
    .adc_bitwidth = ADC_BITWIDTH_12,           // 12-bit resolution (0–4095)
    .converter    = SENSOR_ANALOG_CONVERTER_FN,
    .unit         = SENSOR_ANALOG_UNIT_STR,
};

// Called from board_init(), guarded by #if ESP3D_SENSOR_ANALOG_FEATURE
esp_err_t ret = sensor_analog_configure(&analog_sensor_cfg);
if (ret != ESP_OK) {
    esp3d_log_e("Analog sensor init failed: %d", ret);
    return ret;
}

// Direct read (normally done automatically by ESP3DSensor::handle()):
sensor_analog_data_t data;
ret = sensor_analog_read(&data);
if (ret == ESP_OK && data.valid) {
    esp3d_log("Sensor: raw=%d, value=%.2f %s",
              data.raw, data.value, sensor_analog_get_unit());
}
```

---

## 限制與約束

| 約束 | 詳細說明 |
|---|---|
| **單例（Singleton）** | 每次建置僅能使用一個 ADC 通道。第二次呼叫 `sensor_analog_configure()` 會被靜默接受（回傳 `ESP_OK`）但不會重新初始化——以第一次的設定為準。 |
| **無濾波** | 每次呼叫 `sensor_analog_read()` 僅進行單次一次性讀取。雜訊較大的訊號應在轉換子函式內或應用層進行平均處理。 |
| **ADC_UNIT_2 + Wi-Fi** | 在 ESP32 上，當 Wi-Fi 啟用時 `ADC_UNIT_2` 無法使用（硬體晶片限制）。所有啟用網路的建置請使用 `ADC_UNIT_1`。 |
| **非中斷安全（Not ISR-safe）** | 不可在中斷內容中呼叫 `adc_oneshot_read()`。請只在任務內容中呼叫 `sensor_analog_read()`。 |
| **記憶體佔用** | 三個靜態變數（`_config` 約 28 位元組、`_is_initialized`、`_adc_handle`）；`sensor_analog_configure()` 之後不再有堆積配置。 |
| **感測器類型互斥** | 建置系統強制每個韌體映像僅能使用一種感測器類型（`SENSOR_DHT`、`SENSOR_BMP280` 或 `SENSOR_ANALOG`）。 |

---

## 相關模組

| 模組 | 關係 |
|---|---|
| [`bsp_physical_inputs`](bsp_physical_inputs.md) | 同層的 BSP 驅動程式；`phy_potentiometer` 使用相同的 ADC 週邊作為 UI 輸入，而非遙測用途。 |
| [`bsp_bsp_board_initialization`](bsp_bsp_board_initialization.md) | 當 `ESP3D_SENSOR_ANALOG_FEATURE=1` 時，`board_init()` 會呼叫 `sensor_analog_configure()`。 |
| [`bsp`](bsp.md) | 上層 BSP 模組，彙整所有硬體驅動程式子模組。 |
