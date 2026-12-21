---
title: "感測器模組"
---

# 感測器模組

守門條件：`ESP3D_SENSOR_FEATURE`（CMake 選項 `SENSOR_SERVICE`）

> **狀態：休眠／未出貨。** `SENSOR_SERVICE` 已完整接線至 `cmake/features.cmake` 與 `cmake/sanity_check.cmake`，且執行期程式碼（`main/modules/sensors/`、`[ESP210]`、`[ESP400]/[ESP401]` 設定、mDNS 的 `sensor` TXT 記錄）已完成且可建置——但**目前沒有任何開發板的 `CMakeLists.txt` 或 `variants.py` 將 `SENSOR_SERVICE` 設為 `ON`**。這是為未來具備感測器硬體的 ESP3D-X 移植所預留的基礎工作，並非 bug 或疏漏。此處內容不適用於任何目前出貨的 SKU。

---

## 簡介

感測器模組（`main/modules/sensors/`）提供一個統一介面，用於在建置時編入韌體的數個硬體感測器驅動程式中，讀取其中一個的環境資料。單一全域的 `esp3d_sensor` 物件負責管理所選的感測器、處理週期性輪詢、格式化 `[ESP210]` 指令的輸出，並在每次成功讀取後通知已註冊的回呼函式。

本模組是**在建置時選擇驅動的單一驅動抽象層**：每次建置只會編入一個感測器驅動程式，透過 `SENSOR_SERVICE` + `SENSOR_DHT` / `SENSOR_BMP280` / `SENSOR_ANALOG` 等 CMake 選項來選擇（於 `cmake/sanity_check.cmake:186-201` 強制檢查）。它隸屬於[儲存與設定](filesystem.md)群組，與檔案系統、更新服務及設定檔模組並列，原因是輪詢間隔是一項持久化設定，由 NVS 儲存並透過 [`ESP3DSettings`](Core_Platform_and_Infrastructure.md) 存取。

---

## 架構總覽

```mermaid
graph TD
    A[ESP3DX::begin\nmain/core/esp3d_x.cpp] --> B[esp3d_sensor.begin]
    B --> J[ESP3DSettings - NVS\nesp3d_sensor_interval\n預設 30 000 ms]
    J --> B

    B --> C{SENSOR_TYPE\nCMake 選項}
    C -->|SENSOR_DHT| D[DHT One-wire 驅動程式\nhardware/common/drivers/sensor_dht]
    C -->|SENSOR_BMP280| E[BMP280 / BME280 I²C 驅動程式\nhardware/common/drivers/sensor_bmp280]
    C -->|SENSOR_ANALOG| G[sensor_analog 驅動程式\nhardware/common/drivers/sensor_analog]

    G --> H[ESP-IDF ADC Oneshot 單元]
    H --> I[sensor_analog_converter_fn_t\ncustomizations/sensor_analog]

    K[網路服務計時\nesp3d_x_network.cpp] --> L[esp3d_sensor.handle]
    L --> M{間隔時間已過？}
    M -->|是| N[doRead\n編譯期分支\n無執行期分派]
    N --> O[ESP3DSensorData]
    O --> P[esp3d_sensor_cb_t callback\n同步觸發]
    O --> Q[getDataString\n例如 24.5C 65.2%]
    P --> R[呼叫端定義的動作\n例如推送至 esp3d_values\n或 WebSocket]
    Q --> T[ESP210 指令處理常式\n類型 + 間隔 + 讀數]
```

---

## 元件示意圖

```mermaid
classDiagram
    class ESP3DSensorData {
        +bool valid
        +float temperature
        +bool temperature_valid
        +float humidity
        +bool humidity_valid
        +float pressure
        +bool pressure_valid
        +float analog_value
        +bool analog_valid
        +int analog_raw
    }

    class ESP3DSensor {
        -bool _started
        -uint32_t _interval
        -int64_t _lastReadTime
        -ESP3DSensorData _data
        -esp3d_sensor_cb_t _callback
        -void* _callbackCtx
        -char _dataString[128]
        +begin() bool
        +end() void
        +handle() void
        +started() bool
        +interval() uint32_t
        +setInterval(uint32_t) void
        +readNow() bool
        +getData() const ESP3DSensorData&
        +getDataString() const char*
        +setCallback(cb, ctx) void
        +getModelString()$ const char*
        -doRead() bool
    }

    class sensor_analog_config_t {
        +adc_unit_t adc_unit
        +adc_channel_t adc_channel
        +adc_atten_t adc_atten
        +adc_bitwidth_t adc_bitwidth
        +sensor_analog_converter_fn_t converter
        +const char* unit
    }

    class sensor_analog_data_t {
        +bool valid
        +int raw
        +float value
    }

    ESP3DSensor *-- ESP3DSensorData : 擁有（value 成員）
    ESP3DSensor ..> sensor_analog_config_t : 由 BSP 在 begin 之前預先設定
    ESP3DSensor ..> sensor_analog_data_t : 由驅動程式在每次讀取時產生
```

---

## 核心元件

### `ESP3DSensorData` — 統一讀取結構

**檔案：** `main/modules/sensors/esp3d_sensor.h`

一個扁平結構，代表一次完整的感測器讀取。無論編入的是哪個驅動程式，所有欄位永遠都存在。作用中驅動程式未產生的欄位會維持為 `0.0f / 0`，且其 `_valid` 旗標設為 `false`。

| 欄位 | 型別 | 說明 |
|---|---|---|
| `valid` | `bool` | 若最近一次讀取整體成功則為 `true` |
| `temperature` | `float` | 溫度，單位 °C |
| `temperature_valid` | `bool` | DHT11、DHT22、BMP280、BME280 為 `true` |
| `humidity` | `float` | 相對濕度，單位 % |
| `humidity_valid` | `bool` | DHT11、DHT22、BME280 為 `true` |
| `pressure` | `float` | 大氣壓力（單位由驅動程式定義） |
| `pressure_valid` | `bool` | BMP280、BME280 為 `true` |
| `analog_value` | `float` | 轉換後的類比讀值（例如電壓，單位 V） |
| `analog_valid` | `bool` | ANALOG 驅動程式為 `true` |
| `analog_raw` | `int` | 原始 12 位元 ADC 數值（僅限 ANALOG 驅動程式） |

---

### `ESP3DSensor` — 感測器管理員

**檔案：** `main/modules/sensors/esp3d_sensor.h` / `esp3d_sensor.cpp`

中央管理類別。標頭檔底部宣告了單一的全域實體 `esp3d_sensor`。此類別為 `final` 且不可複製。它會將任何已編入驅動程式的結果正規化為共用的 `ESP3DSensorData` 結構——取用端永遠不需要知道編入的是哪個驅動程式。

#### 生命週期

```mermaid
stateDiagram-v2
    [*] --> Uninitialized
    Uninitialized --> Started : begin()\n從 NVS 讀取間隔\n驅動程式由 board_init 預先設定
    Started --> Started : handle()\n週期性執行 doRead，若間隔已逾時則觸發回呼
    Started --> Started : readNow()\n立即讀取，略過間隔計時器
    Started --> Uninitialized : end()
```

#### 方法參考

| 方法 | 說明 |
|---|---|
| `begin()` | 從 `ESP3DSettings` 讀取輪詢間隔（NVS 鍵 `esp3d_sensor_interval`，預設 30 000 ms）。底層驅動程式**必須**已由 `board_init` 完成設定。成功時回傳 `true`。 |
| `end()` | 停止輪詢，重設內部狀態。 |
| `handle()` | 非阻塞、依間隔節流的輪詢。由網路服務 tick 呼叫。若已超過間隔時間則呼叫 `doRead()`，然後同步觸發回呼。 |
| `readNow()` | 在正常間隔排程之外觸發一次立即讀取。成功時回傳 `true`。 |
| `getData()` | 回傳最後一次快取的 `ESP3DSensorData` 的 `const` 參照。 |
| `getDataString()` | 將資料格式化為 ESP210 相容的字串（例如 `"24.5[C] 65.2[%]"`）。回傳指向內部 128 位元組靜態緩衝區的指標——在下次呼叫之前皆有效。 |
| `setCallback(cb, ctx)` | 註冊一個在每次成功讀取後被呼叫的回呼。傳入 `nullptr` 即可取消註冊。 |
| `setInterval(ms)` | 在執行期變更輪詢間隔。`0` 會停用自動輪詢（請手動使用 `readNow()`）。 |
| `getModelString()` | **靜態。** 於編譯期分支。回傳 `"DHT11"`、`"DHT22"`、`"BMP280"`、`"BME280"` 或 `"ANALOG"`。 |
| `started()` | 若處於啟用狀態則回傳 `true`。 |
| `interval()` | 回傳目前的輪詢間隔（毫秒）。 |

---

### `esp3d_sensor_cb_t` — 資料回呼型別

```c
typedef void (*esp3d_sensor_cb_t)(const ESP3DSensorData &data, void *user_ctx);
```

由與 `handle()` 或 `readNow()` 相同的執行內容**同步**呼叫——不經過觀察者／訂閱的間接層。感測器模組本身不提供 `ESP3DValuesIndex` 整合；若需要在 UI 上顯示，必須由呼叫端自行加上該連接（請參見下方的 [ESP3DValues 整合](#esp3dvaluesindex--esp3d_values-整合)）。

> ⚠️ **LVGL 限制：**若回呼函式會修改 LVGL 物件，則必須從 Core 1（LVGL 任務）呼叫。在更新小工具之前請先做變化偵測，以避免不必要的重繪。

---

## 支援的感測器類型

```mermaid
graph LR
    OPT[SENSOR_TYPE\nCMake 選項] --> D1[SENSOR_DHT\nDHT11 / DHT22\n單線]
    OPT --> D2[SENSOR_BMP280\nBMP280 / BME280\nI²C]
    OPT --> D3[SENSOR_ANALOG\nADC 單次觸發\n+ 使用者轉換器]
    D3 --> C1[sensor_analog_configure\nhardware/common/drivers/sensor_analog]
    D3 --> C2[sensor_analog_deinit]
    D3 --> C3[sensor_analog_converter_fn_t\ncustomizations/sensor_analog]
```

每次建置只會編譯**一個**驅動程式。`SENSOR_SERVICE` 必須且只能選擇 `SENSOR_DHT`、`SENSOR_BMP280`、`SENSOR_ANALOG` 其中一個——此限制由 `cmake/sanity_check.cmake:186-201` 強制執行。

| CMake 旗標 | 功能定義 | 驅動程式路徑 | 填入的資料 |
|---|---|---|---|
| `SENSOR_DHT` | `ESP3D_SENSOR_DHT_FEATURE` | `hardware/common/drivers/sensor_dht/` | `temperature`、`humidity` |
| `SENSOR_BMP280` | `ESP3D_SENSOR_BMP280_FEATURE` | `hardware/common/drivers/sensor_bmp280/` | `temperature`、`pressure`、`humidity`（僅限 BME280） |
| `SENSOR_ANALOG` | `ESP3D_SENSOR_ANALOG_FEATURE` | `hardware/common/drivers/sensor_analog/` | `analog_value`、`analog_raw` |

### DHT 驅動程式（`sensor_dht`）

在單一 GPIO 上以軟體模擬位元翻轉（bit-banged）方式實作 one-wire 通訊協定（`sensor_dht_config_t::data_pin`）。需要外部 4.7 kΩ–10 kΩ 上拉電阻。`sensor_dht_read()` 為**阻塞式（約 4–5 ms）**，並對時序敏感的位元讀取使用 FreeRTOS 臨界區段（`portMUX`）。

> **最小重讀間隔：** DHT11 為 1 秒，DHT22 為 2 秒。輪詢速度過快會傳回過期資料或讀取錯誤。

### BMP280 / BME280 驅動程式（`sensor_bmp280`）

I²C 感測器。`sensor_bmp280_configure()` 會探測匯流排、讀取晶片 ID 以自動偵測是 BMP280 還是 BME280，並載入校正資料。**呼叫之前必須先初始化 I²C 匯流排**（例如透過 `bus_i2c_init()`）。濕度僅在 BME280 上才會填入——在一般 BMP280 上，`ESP3DSensorData::humidity_valid` 會維持為 `false`。

### 類比驅動程式（`sensor_analog`）

透過 ESP-IDF 的 `esp_adc/adc_oneshot.h` 進行 ADC 單次（oneshot）讀取。可設定單位、通道、衰減與位元寬度。可選擇性地提供 `sensor_analog_converter_fn_t` 函式指標，將原始 ADC 整數轉換為實體單位。`sensor_analog_config_t` 中的 `unit` 欄位是顯示用字串，供 `getDataString()` 使用。

完整的類比驅動程式 API 請參見 [analog_sensor.md](analog_sensor.md)。

#### `sensor_analog_config_t`

| 欄位 | 型別 | 說明 |
|---|---|---|
| `adc_unit` | `adc_unit_t` | `ADC_UNIT_1` 或 `ADC_UNIT_2` |
| `adc_channel` | `adc_channel_t` | 連接到感測器引腳的 ADC 通道 |
| `adc_atten` | `adc_atten_t` | 輸入衰減（影響可量測的電壓範圍） |
| `adc_bitwidth` | `adc_bitwidth_t` | ADC 解析度（ESP32-S3 上通常為 12 位元） |
| `converter` | `sensor_analog_converter_fn_t` | `raw int → float`。傳入 `NULL` 則直接沿用原始值。 |
| `unit` | `const char*` | 顯示單位標籤，例如 `"V"`、`"C"`、`"%"` |

#### 預設轉換器（`customizations/sensor_analog/customizations.h`）

```c
static inline float sensor_analog_converter(int raw_value) {
    return (float)raw_value * 3.9f / 4095.0f;
}
```

將 12 位元 ADC 範圍（0–4095）對應至 0–3.9 V。請視需要取代為可轉換為溫度、百分比或其他單位的開發板專用函式。

---

## 資料流

```mermaid
flowchart TD
    A[硬體接腳\nADC / 單線 / I²C] --> B[底層驅動程式\nsensor_analog / sensor_dht / sensor_bmp280]
    B --> C[驅動程式資料結構\n例如 sensor_analog_data_t]
    C --> D[ESP3DSensor::doRead\n編譯期分支\n無執行期分派\n對應至 ESP3DSensorData]
    D --> E[ESP3DSensorData\n快取於 _data 成員]
    E --> F[getData\n傳回快取結構的常數參考]
    E --> G[getDataString\n128 位元組靜態緩衝區\n例如 24.5C 65.2% 或 1.23V]
    E --> H[esp3d_sensor_cb_t 回呼\n每次讀取時同步觸發]
    G --> I[ESP210 指令處理程式\n類型 + 間隔 + 讀值\n純文字或 JSON]
    I --> J[作用中的傳輸通道\nSerial / BT / USB / WiFi]
    H --> K[呼叫端定義的動作\n例如 esp3d_values.set_value\n或 WebSocket 推送]
```

---

## 初始化與輪詢序列

```mermaid
sequenceDiagram
    participant Boot as ESP3DX::begin
    participant BSP as board_init（BSP）
    participant Drv as 低階驅動程式
    participant Mgr as ESP3DSensor
    participant NVS as ESP3DSettings（NVS）
    participant Tick as 網路 Tick\nesp3d_x_network.cpp

    BSP->>Drv: sensor_*_configure(&config)
    Note over Drv: ADC / I²C / GPIO 已初始化\n驅動程式已可就緒進行讀取

    Boot->>Mgr: esp3d_sensor.begin()
    Mgr->>NVS: readUint32(esp3d_sensor_interval)
    NVS-->>Mgr: _interval ms（預設 30 000）
    Mgr-->>Boot: true（_started = true）

    loop 每次網路服務 tick
        Tick->>Mgr: esp3d_sensor.handle()
        Mgr->>Mgr: elapsed >= _interval?
        alt 是
            Mgr->>Drv: doRead() - 驅動程式讀取呼叫
            Drv-->>Mgr: 驅動程式資料結構
            Mgr->>Mgr: 填入 ESP3DSensorData
            Mgr->>Mgr: 呼叫 _callback(_data, _callbackCtx)
        else 否
            Mgr->>Mgr: 無動作
        end
    end
```

---

## `ESP3DValuesIndex` / `esp3d_values` 整合

**預設為無。** 與大多數其他子系統（WiFi 狀態、連線狀態等）不同，感測器模組**不會**註冊 `ESP3DValuesIndex` 可觀察值。values 系統中沒有 `sensor_*` 項目，目前也沒有任何 UI 畫面或 LVGL 元件訂閱感測器資料。

感測器資料目前僅透過 ESP 命令與 mDNS 提供：

| 提供位置 | 詳細說明 |
|---|---|
| `[ESP210]` | 取得／設定輪詢間隔（僅管理員可設定）；以純文字或 JSON 回傳類型＋間隔＋目前格式化後的數值（`main/core/commands/esp210.cpp:32`） |
| `[ESP400]` | 在一般設定中列出 `esp3d_sensor_interval`（`esp400.cpp:549`） |
| `[ESP401]` | 一般設定寫入；寫入 `esp3d_sensor_interval` 時也會即時呼叫 `esp3d_sensor.setInterval(value32)`（`esp401.cpp:229-230`） |
| `[ESP420]` | 在裝置資訊輸出中包含目前的感測器讀值（若未啟動則為 `"OFF"`）（`esp420.cpp:868`） |
| mDNS `sensor` TXT 記錄 | 公告編譯時使用的型號名稱——請參見[網路與 Web 服務](Network_and_Web_Services.md) |

未來若要進行任何 UI 整合（例如狀態畫面中的一個圖塊），都需要新增一個 `ESP3DValuesIndex` 項目，並將回呼資料推送至 `esp3d_values`——目前並無此類串接機制。可觀察系統的 API 請參見 [values.md](values.md)。

---

## 建置設定

```mermaid
flowchart LR
    A[主機板 CMakeLists.txt\nSENSOR_SERVICE=ON\nSENSOR_ANALOG=ON] --> B[cmake/features.cmake\n定義對應關係]
    B --> C[ESP3D_SENSOR_FEATURE\nESP3D_SENSOR_ANALOG_FEATURE]
    C --> D[已編譯 sensor_analog.c\nhardware/common/drivers/sensor_analog]
    C --> E[customizations/sensor_analog/customizations.h\n因轉換函式而納入]
    C --> F[已納入 main/modules/sensors/\nmain/CMakeLists.txt]
    C --> G[ESP3DSensor::doRead\n使用 sensor_analog_read 分支]
    H[cmake/sanity_check.cmake\n第 186-201 行] -->|強制規定僅能有一種類型| C
```

| CMake 旗標 | 必須與 `SENSOR_SERVICE` 一起開啟 | 編譯的驅動程式 |
|---|---|---|
| `SENSOR_DHT` | 是 | DHT11/DHT22 單線 |
| `SENSOR_BMP280` | 是 | BMP280/BME280 I²C |
| `SENSOR_ANALOG` | 是 | ADC 單次轉換＋使用者轉換器 |
| _(未設定任何項目)_ | — | 由 `cmake/sanity_check.cmake` 拒絕 |

---

## ESP32 記憶體限制

感測器模組遵循專案的記憶體限制規則：

- **`handle()` 或 `doRead()` 中不使用動態配置**——所有緩衝區皆為固定大小。
- `_dataString[128]` 是供 `getDataString()` 使用的固定大小成員緩衝區。
- `ESP3DSensorData` 是 `ESP3DSensor` 內部的值成員（位於 `.bss`，不使用堆積）。
- 回呼為單一函式指標——訂閱者清單不使用堆積配置。
- `sensor_analog_config_t` 會在 `sensor_analog_configure()` 期間複製到驅動程式內部的靜態儲存區——初始化後不再有執行期配置。

---

## 關鍵檔案

| 檔案 | 角色 |
|---|---|
| `main/modules/sensors/esp3d_sensor.h` / `.cpp` | `ESP3DSensor` 門面（facade）——`begin()`/`handle()`/`readNow()`/`getDataString()` |
| `hardware/common/drivers/sensor_dht/sensor_dht.{h,c,config.h}` | DHT11/DHT22 單線驅動程式 |
| `hardware/common/drivers/sensor_bmp280/sensor_bmp280.{h,c,config.h}` | BMP280/BME280 I²C 驅動程式 |
| `hardware/common/drivers/sensor_analog/sensor_analog.{h,c,config.h}` | ADC 單次轉換驅動程式 |
| `customizations/sensor_analog/customizations.h` | 預設的 ADC → 電壓轉換器（`raw * 3.9 / 4095`） |
| `main/core/commands/esp210.cpp` | `[ESP210]`——取得／設定間隔、取得目前讀值 |
| `main/core/commands/esp400.cpp` / `esp401.cpp` | 通用設定清單／寫入整合 |
| `main/core/commands/esp420.cpp` | `[ESP420]` 裝置資訊傾印 |
| `main/core/esp3d_x.cpp:149-155` | 開機時執行 `esp3d_sensor.begin()` |
| `main/modules/network/esp3d_x_network.cpp:107-109` | `esp3d_sensor.handle()` 輪詢計時 |
| `main/core/includes/esp3d_settings_defs.inc:711-724` | `esp3d_sensor_interval` NVS 設定（預設 30 000 ms） |
| `cmake/features.cmake` | 功能旗標 → 巨集定義對應 |
| `cmake/sanity_check.cmake:186-201` | 「僅可使用一種感測器類型」的強制檢查 |

---

## 相關文件

| 文件 | 相關性 |
|---|---|
| [analog_sensor.md](analog_sensor.md) | 完整的 `sensor_analog` 驅動程式 API（ADC 設定、去初始化、資料結構） |
| [Hardware_Peripheral_Drivers.md](Hardware_Peripheral_Drivers.md) | 所有硬體驅動程式：顯示器、觸控、IO 擴充器、實體輸入 |
| [Core_Platform_&_Infrastructure.md](Core_Platform_and_Infrastructure.md) | `ESP3DSettings`（NVS）、`ESP3DValues` 可觀察（observable）系統 |
| [values.md](values.md) | `ESP3DValues` API——日後若要加入 UI 整合時需要 |
| [filesystem.md](filesystem.md) | Storage & Configuration 群組中的同層模組 |
| [update_service.md](update_service.md) | Storage & Configuration 群組中的同層模組 |
| [Network_&_Web_Services.md](Network_and_Web_Services.md) | mDNS `sensor` TXT 記錄、通訊傳輸方式 |
| [bsp_board_initialization.md](bsp_board_initialization.md) | BSP `board_init()`——各開發板的感測器驅動程式預先設定 |


## 設計文件（儲存庫）

- [sensors](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/sensors.md)
