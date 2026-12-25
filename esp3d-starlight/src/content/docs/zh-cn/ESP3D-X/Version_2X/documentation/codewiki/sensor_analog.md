---
title: "sensor_analog — 模拟传感器驱动（ADC Oneshot）"
---

# sensor_analog — 模拟传感器驱动（ADC Oneshot）

底层硬件驱动，封装 ESP-IDF 的 **ADC oneshot** API，用于通用的模拟传感器输入。  
位置：`hardware/common/drivers/sensor_analog/`

> **构建状态：** `SENSOR_ANALOG` 标志已编译并通过链接测试，但**当前没有任何开发板的 `CMakeLists.txt` 启用它**。它是为未来 ESP3D-X 传感器硬件预留的基础工作。  
> 关于在编译期从 `sensor_analog`、`sensor_dht` 和 `sensor_bmp280` 中进行选择的高层门面，请参见 [sensors.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/sensors.md)。

---

## 目录

1. [目的与范围](#1-目的与范围)
2. [模块架构](#2-模块架构)
3. [文件结构](#3-文件结构)
4. [数据结构](#4-数据结构)
5. [公共 API](#5-公共-api)
6. [数据流](#6-数据流)
7. [组件交互](#7-组件交互)
8. [集成：ESP3DSensor 门面](#8-集成esp3dsensor-外观)
9. [sensor_analog 与 phy_potentiometer 对比](#9-sensor_analog-与-phy_potentiometer)
10. [构建接入与功能标志](#10-构建接线与功能开关)
11. [ESP32 约束](#11-esp32-约束条件)
12. [用法示例](#12-用法示例)
13. [关键文件](#13-关键文件)
14. [相关文档](#14-相关文档)

---

## 1. 目的与范围

`sensor_analog` 是一个**极简的通用 ADC oneshot 驱动**，用于读取单个模拟通道，并把原始 ADC 整数值转换为具有物理意义的浮点值。

设计目标：
- **薄封装** —— 对 `esp_adc/adc_oneshot.h` 的薄封装 —— 不做滤波、不做校准、没有内部任务。
- **与开发板无关** —— ADC 单元、通道、衰减和位宽都是运行时参数。
- **转换器注入** —— 由用户提供的 `sensor_analog_converter_fn_t` 把原始 ADC 码值转换为传感器的单位（°C、V、% 等），从而避免驱动与任何特定传感器硬件耦合。
- **内存安全** —— 仅使用单个静态实例；没有堆分配。

它是可以编译进 ESP3D-X 构建的三个传感器驱动之一；另外两个是 `sensor_dht`（单总线，DHT11/DHT22）和 `sensor_bmp280`（I2C，BMP280/BME280）。每次构建通过 CMake 选择其中的一个。

---

## 2. 模块架构

```mermaid
graph TD
    subgraph "应用层"
        A[ESP3DSensor 外观类<br/>main/modules/sensors/]
    end

    subgraph "sensor_analog 驱动"
        B["sensor_analog_configure()"]
        C["sensor_analog_read()"]
        D["sensor_analog_deinit()"]
        E["sensor_analog_get_unit()"]
        F[静态状态<br/>_config · _adc_handle · _is_initialized]
    end

    subgraph "ESP-IDF ADC 驱动"
        G[adc_oneshot_new_unit]
        H[adc_oneshot_config_channel]
        I[adc_oneshot_read]
        J[adc_oneshot_del_unit]
    end

    subgraph "板级初始化 / BSP"
        K[板级特定配置<br/>sensor_analog_config_t]
        L["转换函数<br/>（由用户提供 float(*)(int)）"]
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

## 3. 文件结构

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

除非 `SENSOR_ANALOG` 为 `ON`，否则该组件**不参与构建**（`cmake/features.cmake`，第 242–256 行）。

---

## 4. 数据结构

### `sensor_analog_converter_fn_t`

```c
typedef float (*sensor_analog_converter_fn_t)(int raw_value);
```

由用户提供的回调函数，用于将原始 ADC 整数值（12 位时为 0–4095）转换为以传感器自然单位表示的物理量。传入 `NULL` 时，直接使用未经修改的原始 ADC 值（转换为 `float`）。

**示例：**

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

一次性传递给 `sensor_analog_configure()` 的配置。它会被复制到静态存储区——调用返回后，调用者无需继续保留该结构体。

| 字段 | 类型 | 说明 |
|-------|------|-------------|
| `adc_unit` | `adc_unit_t` | ADC 硬件单元（`ADC_UNIT_1` 或 `ADC_UNIT_2`） |
| `adc_channel` | `adc_channel_t` | 映射到传感器 GPIO 引脚的 ADC 通道 |
| `adc_atten` | `adc_atten_t` | 输入衰减（`ADC_ATTEN_DB_0` … `ADC_ATTEN_DB_12`） |
| `adc_bitwidth` | `adc_bitwidth_t` | ADC 分辨率（`ADC_BITWIDTH_12` → 范围 0–4095） |
| `converter` | `sensor_analog_converter_fn_t` | 转换回调，`NULL` 表示输出原始浮点值 |
| `unit` | `const char *` | 显示单位字符串（例如 `"C"`、`"V"`、`"%"`） |

**衰减与可用输入电压范围（ESP32，ADC1）：**

| `adc_atten` | 可用输入范围 |
|---|---|
| `ADC_ATTEN_DB_0` | 0 – ~950 mV |
| `ADC_ATTEN_DB_2_5` | 0 – ~1250 mV |
| `ADC_ATTEN_DB_6` | 0 – ~1750 mV |
| `ADC_ATTEN_DB_12` | 0 – ~3100 mV *（最常用；覆盖 0–3.3 V 传感器）* |

---

### `sensor_analog_data_t`

由 `sensor_analog_read()` 填充的输出结构体。

| 字段 | 类型 | 说明 |
|-------|------|-------------|
| `valid` | `bool` | 仅在 ADC 读取与转换成功后为 `true` |
| `raw` | `int` | 原始 ADC 整数值（12 位时为 0–4095） |
| `value` | `float` | 若设置了转换器则为 `converter(raw)`，否则为 `(float)raw` |

---

## 5. 公共 API

所有符号都在 `sensor_analog.h` 中以 `extern "C"` 保护声明，使该驱动既可在 C 中也可在 C++ 中调用。

---

### `sensor_analog_configure`

```c
esp_err_t sensor_analog_configure(const sensor_analog_config_t *config);
```

初始化 ESP-IDF ADC 单次采样（oneshot）单元并配置所选通道。

**行为：**
- **幂等。** 如果已经初始化，则记录一条消息并返回 `ESP_OK`——不会重新初始化。
- 将 `*config` 复制到静态存储（`_config`）中。
- 通过 `adc_oneshot_new_unit()` 创建一个 `adc_oneshot_unit_handle_t`。
- 通过 `adc_oneshot_config_channel()` 配置通道。若失败，则释放单元句柄并返回错误。

| 参数 | 方向 | 说明 |
|-----------|-----------|-------|
| `config` | in | 指向已填充的 `sensor_analog_config_t` 的指针。不得为 `NULL`。 |

**返回值：** `ESP_OK`、`ESP_ERR_INVALID_ARG`（config 为空），或某个 ESP-IDF ADC 错误码。

---

### `sensor_analog_read`

```c
esp_err_t sensor_analog_read(sensor_analog_data_t *data);
```

执行单次 ADC 一次性读取，并填充 `*data`。

**行为：**
- 进入时将 `data->valid = false`、`data->raw = 0`、`data->value = 0.0f` 复位。
- 如果在 `sensor_analog_configure()` 之前调用，则返回 `ESP_ERR_INVALID_STATE`。
- 使用已存储的通道句柄调用 `adc_oneshot_read()`。
- 如果提供了 `converter`，则将 `converter(raw)` 存入 `data->value`；否则存入 `(float)raw`。
- 仅在完全成功时才设置 `data->valid = true`。

| 参数 | 方向 | 说明 |
|-----------|-----------|-------|
| `data` | out | 指向待填充的 `sensor_analog_data_t` 的指针。不得为 `NULL`。 |

**返回值：** `ESP_OK`、`ESP_ERR_INVALID_ARG`（data 为空）、`ESP_ERR_INVALID_STATE`（未初始化），或某个 ADC 读取错误码。

---

### `sensor_analog_get_unit`

```c
const char *sensor_analog_get_unit(void);
```

返回配置中存储的 `unit` 字符串；如果驱动未初始化，或 `config.unit` 为 `NULL`，则返回 `""`。

---

### `sensor_analog_deinit`

```c
void sensor_analog_deinit(void);
```

释放 ADC 单次（oneshot）单元句柄并清除所有静态状态。在未初始化时调用是安全的（空操作）。

---

## 6. 数据流

```mermaid
sequenceDiagram
    participant BSP as 板级 BSP / 初始化
    participant SA as sensor_analog
    participant ADC as ESP-IDF ADC 单次采样
    participant SVC as ESP3DSensor 外观模式

    BSP->>SA: sensor_analog_configure(&config)
    SA->>ADC: adc_oneshot_new_unit(unit_id)
    ADC-->>SA: adc_handle
    SA->>ADC: adc_oneshot_config_channel(channel, atten, bitwidth)
    ADC-->>SA: ESP_OK
    SA-->>BSP: ESP_OK（_is_initialized = true）

    loop 每 N 毫秒轮询一次（取自 NVS 的 esp3d_sensor_interval，默认 30 000 毫秒）
        SVC->>SA: sensor_analog_read(&data)
        SA->>ADC: adc_oneshot_read(adc_handle, channel)
        ADC-->>SA: raw_value（int，0-4095）
        SA->>SA: data.value = converter(raw) 或 (float)raw
        SA-->>SVC: ESP_OK · data.valid=true · data.raw · data.value
        SVC->>SVC: 归一化为 ESP3DSensorData
        SVC->>SVC: 调用已注册的回调（esp3d_sensor_cb_t）
    end

    BSP->>SA: sensor_analog_deinit()
    SA->>ADC: adc_oneshot_del_unit(adc_handle)
    SA->>SA: _is_initialized = false · _adc_handle = NULL
```

---

## 7. 组件交互

```mermaid
graph LR
    subgraph "构建系统"
        CM["cmake/features.cmake<br/>SENSOR_ANALOG ON<br/>→ ESP3D_SENSOR_ANALOG_FEATURE"]
        SC["cmake/sanity_check.cmake<br/>必须且只能有一种传感器类型"]
    end

    subgraph "Driver Layer (C)"
        SA["sensor_analog<br/>hardware/common/drivers/sensor_analog/"]
        LOG["esp3d_log<br/>components/esp3d_log/"]
        ADCIDF["esp_adc<br/>（ESP-IDF 内置）"]
    end

    subgraph "Application Layer (C++)"
        ESP3DS["ESP3DSensor<br/>main/modules/sensors/esp3d_sensor.cpp"]
        CMD210["[ESP210] 命令<br/>main/core/commands/esp210.cpp"]
        NVS["NVS：esp3d_sensor_interval<br/>通过 ESP3DSettings"]
    end

    CM --> SA
    SC --> CM
    SA --> LOG
    SA --> ADCIDF
    ESP3DS -->|"#if ESP3D_SENSOR_ANALOG_FEATURE"| SA
    CMD210 --> ESP3DS
    NVS --> ESP3DS
```

`sensor_analog` **不依赖** LVGL、FreeRTOS 任务、网络服务或 ESP3DValues 可观察系统。它是一个使用静态存储的纯 C 驱动，可在任何上下文中调用，不会带来 LVGL 并发约束的风险。

---

## 8. 集成：ESP3DSensor 外观

`sensor_analog` 仅通过 `main/modules/sensors/` 中的 `ESP3DSensor` C++ 外观来使用。有关完整的外观架构——轮询模型、`ESP3DValues` 集成状态、`[ESP210]`/`[ESP420]` 命令以及 mDNS `sensor` TXT 记录——请参阅 **[sensors.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/sensors.md)**。

`esp3d_sensor.cpp` 中相关的编译期分支：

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

外观层将结果规范化为统一的 `ESP3DSensorData` 结构体。随后 `getDataString()` 将其格式化为字符串，例如用于 `[ESP210]` 和 `[ESP420]` 响应的 `"12.3[V]"`。

> **未集成 `ESP3DValues`。** 与 WiFi 状态或位置数据不同，传感器读数不会被推送到可观察数值系统中。目前没有 LVGL 屏幕订阅传感器数据。若要添加一个 UI 磁贴，则需要新增一个 `ESP3DValuesIndex` 条目——目前尚不存在这样的连接。

---

## 9. `sensor_analog` 与 `phy_potentiometer`

两个驱动都使用 `esp_adc/adc_oneshot.h` 来读取模拟 GPIO 引脚。它们是**彼此独立的驱动**，服务于不同的用途和不同的使用者。

```mermaid
graph LR
    subgraph sensor_analog - 环境传感器
        SA1[单次一次性读取]
        SA2[可选的转换函数]
        SA3[无滤波]
        SA4[无 ADC 校准]
        SA5[用于显示的单位字符串]
        SA6[使用方：ESP3DSensor / ESP210]
    end

    subgraph phy_potentiometer - UI 输入设备
        PP1[每次轮询 1-3 个采样]
        PP2[5 点滑动平均滤波]
        PP3["ADC 校准（按芯片线性拟合 / 曲线拟合）"]
        PP4[自适应变化阈值：8-15 个 ADC 单位]
        PP5[无活动检测：2 秒窗口]
        PP6[消费者：LVGL potentiometer_read_cb]
        PP7[发出 LV_EVENT_POTENTIOMETER_CHANGED]
    end
```

| 关注点 | `sensor_analog` | `phy_potentiometer` |
|---|---|---|
| **主要用途** | 通用传感器：温度、电压、光照 | 物理进给速率／速度覆盖旋钮 |
| **滤波** | 无 | 移动平均（5 个采样）+ 自适应阈值 |
| **ADC 校准** | 无 | `adc_cali_scheme` — 线性拟合（ESP32）或曲线拟合（ESP32-S3） |
| **输出类型** | `float` 物理值 + 原始整数 | 滤波后的原始 ADC 整数（0–4095） |
| **使用方** | `ESP3DSensor` 外观（facade） | LVGL `lv_indev_t`（potentiometer_read_cb） |
| **开发板** | 任意（当 `SENSOR_ANALOG` 开启时） | `pibot_pendant_v1_0` |
| **功能开关** | `SENSOR_ANALOG`（目前处处关闭） | 对 pibot_pendant_v1_0 BSP 始终开启 |
| **位置** | `hardware/common/drivers/sensor_analog/` | `hardware/common/drivers/phy_potentiometer/` |

> **重要：** `boards/pibot_pendant_v1_0/components/bsp/board_init.c` 中的 `potentiometer_read_cb` 调用的是 `phy_potentiometer_read()`，**而非** `sensor_analog_read()`。这两个驱动不共享状态。

---

## 10. 构建接线与功能开关

```mermaid
flowchart TD
    A["板级 CMakeLists.txt<br/>OPTION(SENSOR_SERVICE OFF)<br/>OPTION(SENSOR_ANALOG OFF)"]
    B["cmake/features.cmake"]
    C["#define ESP3D_SENSOR_FEATURE<br/>#define ESP3D_SENSOR_ANALOG_FEATURE"]
    D["组件未纳入构建<br/>（features.cmake 第 242-256 行）"]
    E["cmake/sanity_check.cmake<br/>SENSOR_DHT /<br/>SENSOR_BMP280 / SENSOR_ANALOG 中必须且只能有一个为 ON"]
    F["main/CMakeLists.txt<br/>包含 modules/sensors/"]
    G["esp3d_sensor.cpp<br/>#if ESP3D_SENSOR_ANALOG_FEATURE"]
    H["sensor_analog.c"]

    A -->|cmake 配置| B
    B -->|"SENSOR_SERVICE ON + SENSOR_ANALOG ON"| C
    B -->|"SENSOR_ANALOG OFF"| D
    C --> E
    C --> F
    F --> G
    G --> H
```

| CMake 标志 | 作用 |
|---|---|
| `SENSOR_SERVICE OFF` *(所有开发板的默认值)* | 整个传感器子系统被排除；不编译 `sensor_analog` |
| `SENSOR_SERVICE ON` + `SENSOR_ANALOG ON` | 包含 `sensor_analog` 组件；定义 `ESP3D_SENSOR_ANALOG_FEATURE` |
| 多个传感器类型标志同时 `ON` | 由 `cmake/sanity_check.cmake` 第 186–201 行触发构建错误 |

**NVS 轮询间隔：** `esp3d_sensor_interval`（默认 30 000 ms，定义于 `main/core/includes/esp3d_settings_defs.inc` 第 717–722 行）。可通过 `[ESP401]` 实时调整，无需重新刷写。

---

## 11. ESP32 约束条件

### 单一静态实例

`sensor_analog.c` 使用三个模块级静态变量：

```c
static sensor_analog_config_t _config;
static bool _is_initialized = false;
static adc_oneshot_unit_handle_t _adc_handle = NULL;
```

**每个二进制程序只能有一个模拟传感器通道处于活动状态。** 这一点由构建系统（每次构建只允许一种传感器类型）和幂等的初始化保护机制共同保证。

### ADC2 与 WiFi 冲突

ESP32 的 ADC2 与 WiFi 射频硬件通路共用，**在 WiFi 处于活动状态时无法可靠使用**。当启用 WiFi 时，务必在 `sensor_analog_config_t` 中选择 `ADC_UNIT_1`。

### 无堆内存分配

`sensor_analog_configure()` 仅使用栈上的 ESP-IDF 配置结构体。唯一持久存在的资源（`_adc_handle`）是指向 ESP-IDF 内部 ADC 驱动池的不透明指针——驱动本身不会调用 `malloc()`。这满足了项目在硬件驱动中避免动态分配的要求。

### 线程安全

**没有互斥量**来保护 `_is_initialized`、`_adc_handle` 或 `_config`。该驱动假定：

1. `sensor_analog_configure()` 在开发板初始化时只被调用一次，且发生在任何会调用 `sensor_analog_read()` 的 FreeRTOS 任务启动之前。
2. `sensor_analog_read()` 只从单一上下文中调用（即驱动 `ESP3DSensor::handle()` 的网络 tick 循环）。
3. `sensor_analog_deinit()` 只在受控的关闭流程中调用，绝不会与 `sensor_analog_read()` 并发执行。

如果确实需要并发访问，请在调用处添加 `portMUX_TYPE` 自旋锁——不要修改驱动本身。

---

## 12. 用法示例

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

## 13. 关键文件

| 文件 | 作用 |
|---|---|
| `hardware/common/drivers/sensor_analog/sensor_analog_config.h` | `sensor_analog_config_t`、`sensor_analog_data_t`、`sensor_analog_converter_fn_t` |
| `hardware/common/drivers/sensor_analog/sensor_analog.h` | 公共 API（`configure`、`read`、`get_unit`、`deinit`） |
| `hardware/common/drivers/sensor_analog/sensor_analog.c` | 实现 —— 静态单实例、ADC 单次转换（oneshot） |
| `hardware/common/drivers/sensor_analog/CMakeLists.txt` | IDF 组件；依赖 `esp3d_log`、`esp_adc` |
| `main/modules/sensors/esp3d_sensor.h` / `.cpp` | `ESP3DSensor` 门面；调用 `sensor_analog_configure()` 和 `sensor_analog_read()` |
| `cmake/features.cmake` | 将 `SENSOR_ANALOG` 标志映射为 `ESP3D_SENSOR_ANALOG_FEATURE`；关闭时排除该组件 |
| `cmake/sanity_check.cmake` | 强制每次构建只能有一个传感器驱动（第 186–201 行） |
| `main/core/commands/esp210.cpp` | `[ESP210]` —— 获取/设置传感器轮询间隔，获取当前读数 |
| `main/core/includes/esp3d_settings_defs.inc` | `esp3d_sensor_interval` 的 NVS 定义（第 717–722 行，默认 30 000 ms） |
| `hardware/common/drivers/phy_potentiometer/phy_potentiometer.c` | 独立的旋钮驱动 —— 与 `sensor_analog` **无关** |

---

## 14. 相关文档

- **[sensors.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/sensors.md)** —— `ESP3DSensor` 门面、全部三种传感器驱动类型、轮询模型、`[ESP210]`/`[ESP420]` 命令、mDNS `sensor` TXT 记录，以及 `ESP3DValues` 的集成状态。
- **[esp3d_log_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md)** —— 本驱动中使用的 `esp3d_log` / `esp3d_log_e` 宏级别与后端配置。
- **[esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)** —— 与所有 ESP32 硬件驱动相关的堆碎片化限制。
- **[Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md)** —— LVGL 虚拟键盘与输入处理（`phy_potentiometer` 的使用方，而非 `sensor_analog`）。
- **[display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)** —— SPI / I80 / RGB 面板驱动架构，有助于了解更广泛的 BSP 驱动层背景。
