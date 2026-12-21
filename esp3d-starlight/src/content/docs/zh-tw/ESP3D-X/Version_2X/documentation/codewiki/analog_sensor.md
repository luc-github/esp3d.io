---
title: "sensor_analog — 類比感測器驅動程式（ADC Oneshot）"
---

# sensor_analog — 類比感測器驅動程式（ADC Oneshot）

封裝 ESP-IDF **ADC oneshot** API 的低階硬體驅動程式，用於一般的類比感測器輸入。  
位置：`hardware/common/drivers/sensor_analog/`

> **建置狀態：** `SENSOR_ANALOG` 旗標已編譯並通過連結測試，但**目前沒有任何開發板的 `CMakeLists.txt` 啟用它**。它是為未來 ESP3D-X 感測器硬體保留的前置基礎。  
> 若要檢視在編譯時期於 `sensor_analog`、`sensor_dht` 與 `sensor_bmp280` 之間做選擇的高階门面，請參見 [sensors.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/sensors.md)。

---

## 目錄

1. [目的與範圍](#1-目的與範圍)
2. [模組架構](#2-模組架構)
3. [檔案結構](#3-檔案結構)
4. [資料結構](#4-資料結構)
5. [公開 API](#5-公開-api)
6. [資料流程](#6-資料流程)
7. [元件互動](#7-元件互動)
8. [整合：ESP3DSensor 门面](#8-整合esp3dsensor-门面)
9. [sensor_analog 與 phy_potentiometer 的比較](#9-sensor_analog-與-phy_potentiometer)
10. [建置串接與功能旗標](#10-建置接線與功能旗標)
11. [ESP32 限制](#11-esp32-constraints)
12. [使用範例](#12-使用範例)
13. [關鍵檔案](#13-關鍵檔案)
14. [相關文件](#14-相關文件)

---

## 1. 目的與範圍

`sensor_analog` 是一個**極簡、通用的 ADC oneshot 驅動程式**，用於讀取單一類比通道，並將原始 ADC 整數轉換為具有物理意義的浮點數值。

設計目標：
- 對 `esp_adc/adc_oneshot.h` 的**薄封裝** — 無濾波、無校正、無內部任務。
- **與開發板無關** — ADC 單位、通道、衰減與位元寬度皆為執行期參數。
- **轉換器注入** — 由使用者提供的 `sensor_analog_converter_fn_t` 將原始 ADC 數值轉換為感測器單位（°C、V、% 等），使驅動程式不必與任何特定感測器硬體耦合。
- **記憶體安全** — 僅使用單一靜態實體；不做堆積配置。

它是可編入 ESP3D-X 建置的三個感測器驅動程式之一；另外兩個是 `sensor_dht`（單線，DHT11/DHT22）與 `sensor_bmp280`（I2C，BMP280/BME280）。每次建置透過 CMake 只選擇其中一個。

---

## 2. 模組架構

```mermaid
graph TD
    subgraph "應用層"
        A[ESP3DSensor 門面<br/>main/modules/sensors/]
    end

    subgraph "sensor_analog 驅動程式"
        B["sensor_analog_configure()"]
        C["sensor_analog_read()"]
        D["sensor_analog_deinit()"]
        E["sensor_analog_get_unit()"]
        F[靜態狀態<br/>_config · _adc_handle · _is_initialized]
    end

    subgraph "ESP-IDF ADC 驅動程式"
        G[adc_oneshot_new_unit]
        H[adc_oneshot_config_channel]
        I[adc_oneshot_read]
        J[adc_oneshot_del_unit]
    end

    subgraph "開發板初始化 / BSP"
        K[開發板專屬設定<br/>sensor_analog_config_t]
        L["轉換函式<br/>(使用者提供 float(*)(int))"]
    end

    K -->|"sensor_analog_configure(config)"| B
    B --> G
    B --> H
    B --> F
    A -->|"sensor_analog_read(&data)"| C
    C --> I
    C --> L
    D --> J
    D --> F
    A -->|"sensor_analog_get_unit()"| E
    E --> F
```

---

## 3. 檔案結構

```
hardware/common/drivers/sensor_analog/
├── CMakeLists.txt           # IDF component: requires esp3d_log, esp_adc
├── sensor_analog_config.h   # sensor_analog_config_t, sensor_analog_data_t, converter fn type
├── sensor_analog.h          # Public API declarations
└── sensor_analog.c          # Implementation (static single-instance)
```

### CMakeLists.txt

```cmake
idf_component_register(
    SRCS "sensor_analog.c"
    INCLUDE_DIRS .
    REQUIRES esp3d_log esp_adc
)
```

除非 `SENSOR_ANALOG` 為 `ON`，否則此元件**不會納入建置**（`cmake/features.cmake`，第 242–256 行）。

---

## 4. 資料結構

### `sensor_analog_converter_fn_t`

```c
typedef float (*sensor_analog_converter_fn_t)(int raw_value);
```

由使用者提供的回呼函式，將原始 ADC 整數（12 位元時為 0–4095）轉換為感測器自然單位下的物理值。傳入 `NULL` 時，直接將原始 ADC 數值強制轉型為 `float` 而不做任何變更。

**範例：**

```c
// 12-bit ADC → voltage (0–3.3 V with ADC_ATTEN_DB_12)
float adc_to_volts(int raw) {
    return raw * (3.3f / 4095.0f);
}

// NTC thermistor: simplified linear approximation
float adc_to_celsius(int raw) {
    return raw * 0.0806f - 10.0f;
}

// 0–100 % scale (e.g. light level)
float adc_to_percent(int raw) {
    return (raw / 4095.0f) * 100.0f;
}
```

---

### `sensor_analog_config_t`

一次性傳入 `sensor_analog_configure()` 的設定。會被複製到靜態儲存區 — 呼叫返回後，呼叫端不需要保留該結構體。

| 欄位 | 類型 | 說明 |
|-------|------|-------------|
| `adc_unit` | `adc_unit_t` | ADC 硬體單位（`ADC_UNIT_1` 或 `ADC_UNIT_2`） |
| `adc_channel` | `adc_channel_t` | 對應至感測器 GPIO 引腳的 ADC 通道 |
| `adc_atten` | `adc_atten_t` | 輸入衰減（`ADC_ATTEN_DB_0` … `ADC_ATTEN_DB_12`） |
| `adc_bitwidth` | `adc_bitwidth_t` | ADC 解析度（`ADC_BITWIDTH_12` → 範圍 0–4095） |
| `converter` | `sensor_analog_converter_fn_t` | 轉換回呼，或 `NULL` 表示輸出原始 float |
| `unit` | `const char *` | 顯示用單位字串（例如 `"C"`、`"V"`、`"%"`） |

**衰減與可用輸入電壓範圍（ESP32，ADC1）：**

| `adc_atten` | 可用輸入範圍 |
|---|---|
| `ADC_ATTEN_DB_0` | 0 – ~950 mV |
| `ADC_ATTEN_DB_2_5` | 0 – ~1250 mV |
| `ADC_ATTEN_DB_6` | 0 – ~1750 mV |
| `ADC_ATTEN_DB_12` | 0 – ~3100 mV *（最常見；涵蓋 0–3.3 V 感測器）* |

---

### `sensor_analog_data_t`

由 `sensor_analog_read()` 填入的輸出結構。

| 欄位 | 類型 | 說明 |
|-------|------|-------------|
| `valid` | `bool` | 只有在 ADC 讀取與轉換成功後才為 `true` |
| `raw` | `int` | 原始 ADC 整數（12 位元時為 0–4095） |
| `value` | `float` | 若有設定 converter 則為 `converter(raw)`；否則為 `(float)raw` |

---

## 5. 公開 API

所有符號都在 `sensor_analog.h` 中以 `extern "C"` 保護宣告，使驅動程式可同時由 C 與 C++ 呼叫。

---

### `sensor_analog_configure`

```c
esp_err_t sensor_analog_configure(const sensor_analog_config_t *config);
```

初始化 ESP-IDF ADC oneshot 單位，並設定所選的通道。

**行為：**
- **具冪等性。** 若已初始化，則記錄一則訊息並回傳 `ESP_OK` — 不會重新初始化。
- 將 `*config` 複製到靜態儲存區（`_config`）。
- 透過 `adc_oneshot_new_unit()` 建立 `adc_oneshot_unit_handle_t`。
- 透過 `adc_oneshot_config_channel()` 設定通道。若失敗，則釋放單位控制代碼並回傳該錯誤。

| 參數 | 方向 | 說明 |
|-----------|-----------|-------|
| `config` | in | 指向已填好的 `sensor_analog_config_t` 的指標。不可為 `NULL`。 |

**回傳值：** `ESP_OK`、`ESP_ERR_INVALID_ARG`（config 為 null），或 ESP-IDF ADC 錯誤碼。

---

### `sensor_analog_read`

```c
esp_err_t sensor_analog_read(sensor_analog_data_t *data);
```

執行單次 ADC oneshot 讀取，並填入 `*data`。

**行為：**
- 進入時先重設 `data->valid = false`、`data->raw = 0`、`data->value = 0.0f`。
- 若在 `sensor_analog_configure()` 之前呼叫，則回傳 `ESP_ERR_INVALID_STATE`。
- 使用儲存的通道控制代碼呼叫 `adc_oneshot_read()`。
- 若有提供 `converter`，則將 `converter(raw)` 存入 `data->value`；否則存入 `(float)raw`。
- 只有在完全成功時才設定 `data->valid = true`。

| 參數 | 方向 | 說明 |
|-----------|-----------|-------|
| `data` | out | 指向要填入的 `sensor_analog_data_t` 的指標。不可為 `NULL`。 |

**回傳值：** `ESP_OK`、`ESP_ERR_INVALID_ARG`（data 為 null）、`ESP_ERR_INVALID_STATE`（尚未初始化），或 ADC 讀取錯誤碼。

---

### `sensor_analog_get_unit`

```c
const char *sensor_analog_get_unit(void);
```

回傳設定中儲存的 `unit` 字串；若驅動程式尚未初始化，或 `config.unit` 為 `NULL`，則回傳 `""`。

---

### `sensor_analog_deinit`

```c
void sensor_analog_deinit(void);
```

釋放 ADC oneshot 單位控制代碼，並清除所有靜態狀態。在未初始化的狀態下呼叫是安全的（無操作）。

---

## 6. 資料流程

```mermaid
sequenceDiagram
    participant BSP as 開發板 BSP / 初始化
    participant SA as sensor_analog
    participant ADC as ESP-IDF ADC oneshot
    participant SVC as ESP3DSensor 門面

    BSP->>SA: sensor_analog_configure(&config)
    SA->>ADC: adc_oneshot_new_unit(unit_id)
    ADC-->>SA: adc_handle
    SA->>ADC: adc_oneshot_config_channel(channel, atten, bitwidth)
    ADC-->>SA: ESP_OK
    SA-->>BSP: ESP_OK (_is_initialized = true)

    loop 每 N ms 輪詢一次（取自 NVS esp3d_sensor_interval，預設 30 000 ms）
        SVC->>SA: sensor_analog_read(&data)
        SA->>ADC: adc_oneshot_read(adc_handle, channel)
        ADC-->>SA: raw_value (int, 0-4095)
        SA->>SA: data.value = converter(raw) 或 (float)raw
        SA-->>SVC: ESP_OK · data.valid=true · data.raw · data.value
        SVC->>SVC: 正規化為 ESP3DSensorData
        SVC->>SVC: 呼叫已註冊的回呼（esp3d_sensor_cb_t）
    end

    BSP->>SA: sensor_analog_deinit()
    SA->>ADC: adc_oneshot_del_unit(adc_handle)
    SA->>SA: _is_initialized = false · _adc_handle = NULL
```

---

## 7. 元件互動

```mermaid
graph LR
    subgraph "建置系統"
        CM["cmake/features.cmake<br/>SENSOR_ANALOG ON<br/>→ ESP3D_SENSOR_ANALOG_FEATURE"]
        SC["cmake/sanity_check.cmake<br/>僅允許一種感測器類型"]
    end

    subgraph "驅動程式層（C）"
        SA["sensor_analog<br/>hardware/common/drivers/sensor_analog/"]
        LOG["esp3d_log<br/>components/esp3d_log/"]
        ADCIDF["esp_adc<br/>（ESP-IDF 內建）"]
    end

    subgraph "應用程式層（C++）"
        ESP3DS["ESP3DSensor<br/>main/modules/sensors/esp3d_sensor.cpp"]
        CMD210["[ESP210] 指令<br/>main/core/commands/esp210.cpp"]
        NVS["NVS：esp3d_sensor_interval<br/>透過 ESP3DSettings"]
    end

    CM --> SA
    SC --> CM
    SA --> LOG
    SA --> ADCIDF
    ESP3DS -->|"#if ESP3D_SENSOR_ANALOG_FEATURE"| SA
    CMD210 --> ESP3DS
    NVS --> ESP3DS
```

`sensor_analog` **不依賴** LVGL、FreeRTOS 任務、網路服務或 ESP3DValues 可觀察數值系統。它是使用靜態儲存區的純 C 驅動程式，可從任何情境呼叫，不會有 LVGL 並發限制風險。

---

## 8. 整合：ESP3DSensor 门面

`sensor_analog` 完全透過 `main/modules/sensors/` 中的 `ESP3DSensor` C++ 门面來使用。關於完整的门面架構 — 輪詢模型、`ESP3DValues` 整合狀態、`[ESP210]`/`[ESP420]` 指令，以及 mDNS `sensor` TXT 記錄 — 請參見 **[sensors.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/sensors.md)**。

`esp3d_sensor.cpp` 中相關的編譯時期分支：

```cpp
// Simplified from esp3d_sensor.cpp — doRead()
#if defined(ESP3D_SENSOR_ANALOG_FEATURE)
    sensor_analog_data_t d;
    esp_err_t ret = sensor_analog_read(&d);
    if (ret == ESP_OK && d.valid) {
        _data.analog       = d.value;
        _data.analog_valid = true;
    }
    return ret;
```

门面會將結果正規化為統一的 `ESP3DSensorData` 結構體。接著 `getDataString()` 會將其格式化為 `"12.3[V]"` 等字串，供 `[ESP210]` 與 `[ESP420]` 回應使用。

> **未整合 `ESP3DValues`。** 與 WiFi 狀態或位置資料不同，感測器讀值不會推送至可觀察數值系統。目前沒有任何 LVGL 畫面訂閱感測器資料。若要新增 UI 圖塊，需要新的 `ESP3DValuesIndex` 項目 — 目前的接線並不存在。

---

## 9. `sensor_analog` 與 `phy_potentiometer`

兩個驅動程式都使用 `esp_adc/adc_oneshot.h` 來讀取類比 GPIO 引腳。它們是**彼此獨立的驅動程式**，服務於不同目的與不同消費者。

```mermaid
graph LR
    subgraph "sensor_analog - 環境感測器"
        SA1[單次 oneshot 讀取]
        SA2[選擇性轉換函式]
        SA3[無濾波]
        SA4[無 ADC 校正]
        SA5[顯示用單位字串]
        SA6[消費者：ESP3DSensor / ESP210]
    end

    subgraph "phy_potentiometer - UI 輸入裝置"
        PP1[每次輪詢 1-3 個取樣]
        PP2[5 點滑動平均濾波]
        PP3["ADC 校正（依晶片進行線性擬合 / 曲線擬合）"]
        PP4[自適應變化閾值：8-15 個 ADC 單位]
        PP5[靜止偵測：2 秒視窗]
        PP6[消費者：LVGL potentiometer_read_cb]
        PP7[發出 LV_EVENT_POTENTIOMETER_CHANGED]
    end
```

| 項目 | `sensor_analog` | `phy_potentiometer` |
|---|---|---|
| **主要用途** | 通用感測器：溫度、電壓、光線 | 實體進給率／速度覆寫旋鈕 |
| **過濾** | 無 | 移動平均（5 個取樣）+ 自適應閾值 |
| **ADC 校正** | 無 | `adc_cali_scheme` — 線性擬合（ESP32）或曲線擬合（ESP32-S3） |
| **輸出類型** | `float` 實體值 + 原始整數 | 原始過濾後 ADC 整數（0–4095） |
| **消費者** | `ESP3DSensor` 外觀層 | LVGL `lv_indev_t`（potentiometer_read_cb） |
| **開發板** | 任何（當 `SENSOR_ANALOG` 為 ON 時） | `pibot_pendant_v1_0` |
| **功能守衛** | `SENSOR_ANALOG`（目前各處皆為 OFF） | 對 pibot_pendant_v1_0 BSP 永遠為 ON |
| **位置** | `hardware/common/drivers/sensor_analog/` | `hardware/common/drivers/phy_potentiometer/` |

> **重要：** `boards/pibot_pendant_v1_0/components/bsp/board_init.c` 中的 `potentiometer_read_cb` 呼叫的是 `phy_potentiometer_read()`，**而非** `sensor_analog_read()`。這兩個驅動程式不共用狀態。

---

## 10. 建置接線與功能旗標

```mermaid
flowchart TD
    A["開發板 CMakeLists.txt<br/>OPTION(SENSOR_SERVICE OFF)<br/>OPTION(SENSOR_ANALOG OFF)"]
    B["cmake/features.cmake"]
    C["#define ESP3D_SENSOR_FEATURE<br/>#define ESP3D_SENSOR_ANALOG_FEATURE"]
    D["元件被排除於建置之外<br/>（features.cmake 第 242-256 行）"]
    E["cmake/sanity_check.cmake<br/>SENSOR_DHT /<br/>SENSOR_BMP280 / SENSOR_ANALOG 之中必須恰好有一個為 ON"]
    F["main/CMakeLists.txt<br/>已包含 modules/sensors/"]
    G["esp3d_sensor.cpp<br/>#if ESP3D_SENSOR_ANALOG_FEATURE"]
    H["sensor_analog.c"]

    A -->|cmake 設定| B
    B -->|"SENSOR_SERVICE ON + SENSOR_ANALOG ON"| C
    B -->|"SENSOR_ANALOG OFF"| D
    C --> E
    C --> F
    F --> G
    G --> H
```

| CMake flag | Effect |
|---|---|
| `SENSOR_SERVICE OFF` *(default for all boards)* | Entire sensor subsystem excluded; `sensor_analog` not compiled |
| `SENSOR_SERVICE ON` + `SENSOR_ANALOG ON` | `sensor_analog` component included; `ESP3D_SENSOR_ANALOG_FEATURE` defined |
| Multiple sensor type flags `ON` simultaneously | Build error raised by `cmake/sanity_check.cmake` lines 186–201 |

**NVS polling interval:** `esp3d_sensor_interval` (default 30 000 ms, defined at `main/core/includes/esp3d_settings_defs.inc` lines 717–722). Adjustable live via `[ESP401]` without reflashing.

---

## 11. ESP32 Constraints

### 單一靜態實體

`sensor_analog.c` uses three module-level statics:

```c
static sensor_analog_config_t _config;
static bool _is_initialized = false;
static adc_oneshot_unit_handle_t _adc_handle = NULL;
```

**每個二進位檔只能有一個類比感測器通道處於啟用狀態。** 建置系統（每次建置恰好一種感測器類型）與冪等初始化守衛都強化了這一點。

### ADC2 / WiFi 衝突

ESP32 的 ADC2 與 WiFi 的 RF 硬體路徑共用，**在 WiFi 啟用時無法可靠地使用**。當 WiFi 啟用時，請務必在 `sensor_analog_config_t` 中選擇 `ADC_UNIT_1`。

### 無堆積配置

`sensor_analog_configure()` 僅使用堆疊區域的 ESP-IDF 設定結構。唯一的持續性資源（`_adc_handle`）是指向 ESP-IDF 內部 ADC 驅動程式池的不透明指標——驅動程式本身不會呼叫 `malloc()`。這符合專案在硬體驅動程式中避免動態配置的要求。

### 執行緒安全

**沒有互斥鎖（mutex）** 來保護 `_is_initialized`、`_adc_handle` 或 `_config`。驅動程式假設：

1. `sensor_analog_configure()` 在開發板初始化時呼叫一次，且在任何會呼叫 `sensor_analog_read()` 的 FreeRTOS 任務啟動之前。
2. `sensor_analog_read()` 從單一情境呼叫（驅動 `ESP3DSensor::handle()` 的網路 tick 迴圈）。
3. `sensor_analog_deinit()` 僅在受控制的關機序列期間呼叫，絕不會與 `sensor_analog_read()` 併發執行。

若必須進行併發存取，請在呼叫點加入 `portMUX_TYPE` 自旋鎖——不要修改驅動程式本身。

---

## 12. 使用範例

```c
#include "sensor_analog.h"

// ── Converter function ────────────────────────────────────────────────────────
// 12-bit ADC (0–4095), ADC_ATTEN_DB_12 (0–3.1 V), 3.3 V supply
// NTC voltage divider, simplified linear fit:
static float ntc_to_celsius(int raw) {
    float voltage = raw * (3.3f / 4095.0f);
    return (voltage - 0.5f) * 100.0f;  // Example only — replace with real curve
}

// ── Board init (called once, before tasks start) ──────────────────────────────
void board_init_temperature_sensor(void) {
    sensor_analog_config_t cfg = {
        .adc_unit     = ADC_UNIT_1,
        .adc_channel  = ADC_CHANNEL_6,    // GPIO34 on ESP32
        .adc_atten    = ADC_ATTEN_DB_12,  // Covers 0–3.1 V
        .adc_bitwidth = ADC_BITWIDTH_12,  // 0–4095 range
        .converter    = ntc_to_celsius,
        .unit         = "C",
    };

    esp_err_t ret = sensor_analog_configure(&cfg);
    if (ret != ESP_OK) {
        esp3d_log_e("Temperature sensor init failed: %d", ret);
    }
}

// ── Polling read (called from ESP3DSensor::doRead() on the polling interval) ──
void read_temperature_sensor(void) {
    sensor_analog_data_t data;
    esp_err_t ret = sensor_analog_read(&data);
    if (ret == ESP_OK && data.valid) {
        esp3d_log("Temperature: %.1f [%s]  raw=%d",
                  data.value,
                  sensor_analog_get_unit(),
                  data.raw);
    } else {
        esp3d_log_e("Temperature read error: %d", ret);
    }
}
```

---

## 13. 關鍵檔案

| 檔案 | 角色 |
|---|---|
| `hardware/common/drivers/sensor_analog/sensor_analog_config.h` | `sensor_analog_config_t`、`sensor_analog_data_t`、`sensor_analog_converter_fn_t` |
| `hardware/common/drivers/sensor_analog/sensor_analog.h` | 公開 API（`configure`、`read`、`get_unit`、`deinit`） |
| `hardware/common/drivers/sensor_analog/sensor_analog.c` | 實作——靜態單一實體、ADC 單次觸發 |
| `hardware/common/drivers/sensor_analog/CMakeLists.txt` | IDF 元件；需要 `esp3d_log`、`esp_adc` |
| `main/modules/sensors/esp3d_sensor.h` / `.cpp` | `ESP3DSensor` 外觀層；呼叫 `sensor_analog_configure()` 與 `sensor_analog_read()` |
| `cmake/features.cmake` | 將 `SENSOR_ANALOG` 旗標對應至 `ESP3D_SENSOR_ANALOG_FEATURE`；OFF 時排除該元件 |
| `cmake/sanity_check.cmake` | 強制每次建置恰好一個感測器驅動程式（第 186–201 行） |
| `main/core/commands/esp210.cpp` | `[ESP210]` — 取得／設定感測器輪詢間隔、取得目前讀值 |
| `main/core/includes/esp3d_settings_defs.inc` | `esp3d_sensor_interval` NVS 定義（第 717–722 行，預設 30 000 ms） |
| `hardware/common/drivers/phy_potentiometer/phy_potentiometer.c` | 獨立的旋鈕驅動程式——**與** `sensor_analog` **無關** |

---

## 14. 相關文件

- **[sensors.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/sensors.md)** — `ESP3DSensor` 外觀層、全部三種感測器驅動程式類型、輪詢模型、`[ESP210]`/`[ESP420]` 指令、mDNS `sensor` TXT 記錄，以及 `ESP3DValues` 整合狀態。
- **[esp3d_log_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md)** — 本驅動程式各處使用的 `esp3d_log` / `esp3d_log_e` 巨集層級與後端設定。
- **[esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)** — 與所有 ESP32 硬體驅動程式相關的堆積碎片化限制。
- **[Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md)** — LVGL 虛擬鍵盤與輸入處理（`phy_potentiometer` 的消費者，而非 `sensor_analog`）。
- **[display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)** — SPI / I80 / RGB 面板驅動程式架構，提供更廣泛 BSP 驅動程式層的脈絡。
