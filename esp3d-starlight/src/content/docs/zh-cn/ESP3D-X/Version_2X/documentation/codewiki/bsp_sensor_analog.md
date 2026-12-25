---
title: "BSP Sensor Analog 模块"
---

# BSP Sensor Analog 模块

## 简介

`bsp_sensor_analog` 模块是面向 ESP32/ESP32-S3 平台的轻量级通用模拟传感器驱动。它在 ESP-IDF 5.x 的 `adc_oneshot` API 之上提供了简洁的抽象层，专为**遥测 / 监控用途**设计——用于测量电压、温度（通过热敏电阻）或任何可以用模拟电压表示的物理量。

关键设计特性：

| 属性 | 值 |
|---|---|
| 位置 | `hardware/common/drivers/sensor_analog/` |
| 适用范围 | 单一共享实例（单例） |
| ADC API | ESP-IDF `adc_oneshot`（单次采样模式） |
| 构建标志 | `SENSOR_ANALOG=ON` → `ESP3D_SENSOR_ANALOG_FEATURE=1` |
| 滤波 | 无（遥测用途；滤波应放在应用层） |
| 线程安全 | 不可重入——调用方必须串行化访问 |

> **请勿与**电位器驱动 [`bsp_physical_inputs`](bsp_physical_inputs.md)（`phy_potentiometer`）混淆。二者内部都使用 `adc_oneshot`，但承担的角色完全不同。参见 [§ 与 `phy_potentiometer` 的关系](#与-phy_potentiometer-的关系)。

---

## 架构

### 在分层栈中的位置

```mermaid
graph TD
    subgraph Application["应用层"]
        ESP3D["ESP3DSensor<br/>(main/modules/sensors/esp3d_sensor.h/.cpp)"]
    end
    subgraph HAL["硬件抽象层"]
        SA["sensor_analog<br/>(hardware/common/drivers/sensor_analog/)"]
        CUST["自定义钩子<br/>(customizations/sensor_analog/customizations.h)"]
    end
    subgraph IDF["ESP-IDF 5.x"]
        ADC["adc_oneshot API<br/>(esp_adc/adc_oneshot.h)"]
    end
    subgraph HW["物理硬件"]
        PIN["ADC GPIO 引脚<br/>(分压器、热敏电阻等)"]
    end

    ESP3D -- "sensor_analog_read()" --> SA
    ESP3D -- "sensor_analog_get_unit()" --> SA
    CUST -- "转换函数 + 单位字符串" --> SA
    SA -- "adc_oneshot_read()" --> ADC
    ADC --> PIN
```

### 组件概述

```mermaid
graph LR
    subgraph bsp_sensor_analog["bsp_sensor_analog（hardware/common/drivers/sensor_analog/）"]
        CFG["sensor_analog_config.h<br/>─────────────────<br/>sensor_analog_config_t<br/>sensor_analog_data_t<br/>sensor_analog_converter_fn_t"]
        HDR["sensor_analog.h<br/>─────────────────<br/>sensor_analog_configure()<br/>sensor_analog_read()<br/>sensor_analog_get_unit()<br/>sensor_analog_deinit()"]
        IMPL["sensor_analog.c<br/>─────────────────<br/>_config（静态）<br/>_adc_handle（静态）<br/>_is_initialized（静态）"]
    end

    CFG --> HDR
    HDR --> IMPL
```

---

## 组件

### `sensor_analog_config.h` — 数据类型

#### `sensor_analog_converter_fn_t`

一个函数指针，用于将原始的 12 位 ADC 值转换为物理值。

```c
typedef float (*sensor_analog_converter_fn_t)(int raw_value);
```

对于 12 位 ADC，`raw_value` 的取值范围为 0 到 4095。返回的 `float` 采用传感器所需的任意物理单位。传入 `NULL` 会使 `sensor_analog_read()` 使用转换为 `float` 的原始整数值。

---

#### `sensor_analog_data_t`

由 `sensor_analog_read()` 填充的结果结构体。

```c
typedef struct {
    bool  valid;    // true if the ADC read succeeded
    int   raw;      // Raw ADC integer (0-4095 at 12-bit)
    float value;    // Physical value after conversion (e.g. 3.14 V)
} sensor_analog_data_t;
```

| 字段 | 说明 |
|---|---|
| `valid` | 用于防止使用过期数据。在使用 `value` 之前务必先检查此项。 |
| `raw` | 未经处理的 ADC 计数值。可用于校准或调试。 |
| `value` | 转换器的输出（未设置转换器时，为转换为 float 的原始值）。 |

---

#### `sensor_analog_config_t`

在启动时一次性传递给 `sensor_analog_configure()` 的配置。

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

| 字段 | 说明 |
|---|---|
| `adc_unit` | 推荐使用 `ADC_UNIT_1`。在 ESP32 上，Wi-Fi 处于活动状态时 `ADC_UNIT_2` 不可用。 |
| `adc_atten` | `ADC_ATTEN_DB_12` 在 ESP32 上提供 0–3.9 V 的输入范围；请根据传感器输出的电压进行调整。 |
| `adc_bitwidth` | `ADC_BITWIDTH_12` 是标准的 12 位分辨率（0–4095）。 |
| `converter` | 设为 `NULL` 可输出原始计数值，或指向特定于开发板的函数（见 [§ 自定义](#自定义)）。 |
| `unit` | 以指针方式存储的字符串——必须在驱动程序的整个生命周期内保持有效（使用字符串字面量或 `customizations.h` 中的宏）。 |

---

### `sensor_analog.h` — 公共 API

#### `sensor_analog_configure()`

```c
esp_err_t sensor_analog_configure(const sensor_analog_config_t *config);
```

初始化 ADC 单次转换单元并配置所选通道。若已初始化，重复调用是安全的——会立即返回 `ESP_OK` 而不会重新初始化。

| 返回值 | 含义 |
|---|---|
| `ESP_OK` | 驱动就绪 |
| `ESP_ERR_INVALID_ARG` | `config == NULL` |
| ESP-IDF ADC 错误 | 单元或通道配置失败；`_adc_handle` 已被释放并清空 |

---

#### `sensor_analog_read()`

```c
esp_err_t sensor_analog_read(sensor_analog_data_t *data);
```

执行一次 ADC 单次转换读取，并在已配置转换器的情况下对原始值进行转换。成功时，`data->valid` 被置为 `true`。

| 返回值 | 含义 |
|---|---|
| `ESP_OK` | `data` 已填充，`data->valid == true` |
| `ESP_ERR_INVALID_ARG` | `data == NULL` |
| `ESP_ERR_INVALID_STATE` | 驱动未初始化 |
| ESP-IDF ADC 错误 | 硬件读取失败；`data->valid` 保持为 `false` |

---

#### `sensor_analog_get_unit()`

```c
const char *sensor_analog_get_unit(void);
```

从存储的配置中返回单位字符串（例如 `"V"`、`"C"`）。如果未初始化或未设置单位，则返回 `""`。

---

#### `sensor_analog_deinit()`

```c
void sensor_analog_deinit(void);
```

释放 ADC oneshot 单元句柄并重置内部状态。对已经去初始化的驱动调用是安全的（无操作）。

---

## 数据流

```mermaid
sequenceDiagram
    participant BSP as board_init（BSP）
    participant SA as sensor_analog 驱动
    participant ADC as ESP-IDF adc_oneshot
    participant SENS as ESP3DSensor
    participant CB as 用户回调

    BSP->>SA: sensor_analog_configure(&config)
    SA->>ADC: adc_oneshot_new_unit()
    SA->>ADC: adc_oneshot_config_channel()
    ADC-->>SA: 句柄存储在 _adc_handle 中

    loop 每 _interval 毫秒（ESP3DSensor::handle）
        SENS->>SA: sensor_analog_read(&data)
        SA->>ADC: adc_oneshot_read(_adc_handle, channel, &raw)
        ADC-->>SA: 原始整数值
        SA->>SA: data.value = config.converter(raw)
        SA-->>SENS: ESP_OK, data.valid=true
        SENS->>CB: callback(data, user_ctx)
    end

    Note over SENS: getDataString() 调用<br/>sensor_analog_get_unit()
```

---

## 内部状态机

```mermaid
stateDiagram-v2
    [*] --> Uninitialized : 模块已加载

    Uninitialized --> Initialized : sensor_analog_configure() 返回 ESP_OK

    Initialized --> Reading : 已调用 sensor_analog_read()
    Reading --> Initialized : 读取完成（成功或出错）

    Initialized --> Uninitialized : sensor_analog_deinit()

    Uninitialized --> Uninitialized : sensor_analog_deinit() [无操作]
    Initialized --> Initialized : sensor_analog_configure() [已初始化，立即返回 ESP_OK]
```

**内部静态变量：**

| 变量 | 类型 | 描述 |
|---|---|---|
| `_config` | `sensor_analog_config_t` | 初始化时传入配置的副本 |
| `_is_initialized` | `bool` | 防止重复初始化以及读取调用 |
| `_adc_handle` | `adc_oneshot_unit_handle_t` | ESP-IDF ADC 单元句柄 |

---

## 构建系统集成

```mermaid
graph TD
    A["CMakeLists.txt<br/>OPTION(SENSOR_ANALOG ON)"] --> B["cmake/features.cmake<br/>add_compile_options(-DESP3D_SENSOR_ANALOG_FEATURE=1)<br/>组件 'sensor_analog' 已包含在构建中"]
    B --> C["cmake/sanity_check.cmake<br/>校验以下各项中恰好有一个为 ON：<br/>SENSOR_DHT / SENSOR_BMP280 / SENSOR_ANALOG"]
    C --> D["esp3d_sensor.cpp<br/>#if ESP3D_SENSOR_ANALOG_FEATURE<br/>#include 'sensor_analog.h'"]
    D --> E["ESP3DSensor::doRead()<br/>调用 sensor_analog_read()<br/>ESP3DSensor::getDataString()<br/>调用 sensor_analog_get_unit()"]
```

### 传感器类型之间的互斥关系

`cmake/sanity_check.cmake` 强制要求每次构建中**有且仅有一个**传感器类型处于启用状态：

| CMake 选项 | 驱动 | 测量内容 |
|---|---|---|
| `SENSOR_DHT=ON` | `sensor_dht` | 温度 + 湿度（DHT11 / DHT22，1-wire） |
| `SENSOR_BMP280=ON` | `sensor_bmp280` | 温度 + 气压 ± 湿度（I²C） |
| `SENSOR_ANALOG=ON` | `sensor_analog` | 任意模拟电压（ADC） |

如果不需要任何传感器，则三者都必须设为 `OFF`，并且 `ESP3D_SENSOR_FEATURE` 也必须设为 `OFF`。

---

## 自定义

针对特定开发板或产品的转换逻辑仅存在于：

```
customizations/sensor_analog/customizations.h
```

本文件是**唯一需要编辑的文件**，用于将 `sensor_analog` 适配到新的传感器。默认实现提供了一个线性分压器的示例：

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

### 常用转换公式

| 传感器类型 | 单位字符串 | 公式 |
|---|---|---|
| 直接电压（11 dB 衰减，ESP32） | `"V"` | `raw * 3.9f / 4095.0f` |
| 直接电压（11 dB 衰减，ESP32-S3） | `"V"` | `raw * 3.1f / 4095.0f` |
| NTC 热敏电阻 | `"C"` | 对推导出的电压应用 Steinhart-Hart 方程 |
| 光照传感器（百分比） | `"%"` | `(float)raw * 100.0f / 4095.0f` |
| 原始值直通 | `"raw"` | `NULL`（无转换器；原始 int 转换为 float） |

> **内存说明：** `sensor_analog_converter` 在头文件中为 `static inline`。它不带来任何运行时开销，初始化后也不需要额外的 RAM。

---

## 与应用层的集成

`ESP3DSensor` 类（`main/modules/sensors/esp3d_sensor.h`）是 `sensor_analog` 唯一的应用层使用者。它会：

1. **不调用** `sensor_analog_configure()` —— 该职责属于 `board_init()`。
2. 在每个轮询间隔内，于 `ESP3DSensor::doRead()` 中调用 `sensor_analog_read()`。
3. 将 `sensor_analog_data_t` 的字段映射到 `ESP3DSensorData`（`analog_value`、`analog_raw`、`analog_valid`）。
4. 在 `getDataString()` 中调用 `sensor_analog_get_unit()`，以生成格式化输出（例如 `"3.3[V]"`），与 `[ESP210]` 命令和 WebSocket 分发兼容。

```mermaid
graph LR
    SA["sensor_analog_read()<br/>sensor_analog_get_unit()"]
    ES["ESP3DSensor::doRead()<br/>ESP3DSensor::getDataString()"]
    CB["esp3d_sensor_cb_t 回调<br/>（界面更新、WebSocket 推送……）"]
    CMD["ESP210 命令响应<br/>例如 '3.3[V]'"]

    SA --> ES
    ES --> CB
    ES --> CMD
```

有关 `ESP3DSensor`、其轮询机制以及 `[ESP210]` 集成的完整细节，请参阅**核心平台与应用服务**模块文档。

---

## 与 `phy_potentiometer` 的关系

两个驱动内部都使用 `adc_oneshot`，但它们的用途完全不同，不可混淆：

| 方面 | `sensor_analog` | `phy_potentiometer` |
|---|---|---|
| **角色** | 遥测传感器（监控、上报） | UI 输入设备（手持控制器速度 / 进给选择器） |
| **位置** | `hardware/common/drivers/sensor_analog/` | `hardware/common/drivers/phy_potentiometer/` |
| **父模块** | `bsp_sensor_analog`（本模块） | [`bsp_physical_inputs`](bsp_physical_inputs.md) |
| **滤波** | 无（单次 oneshot 读取） | 5 点滑动平均，自适应阈值 |
| **校准** | 无 | ADC 线性拟合或曲线拟合方案 |
| **输出消费者** | `ESP3DSensor` → `[ESP210]` / WebSocket | `potentiometer_read_cb` → LVGL `LV_EVENT_POTENTIOMETER_CHANGED` |
| **构建开关** | `SENSOR_ANALOG=ON` | `ESP3D_HARDWARE_POTENTIOMETER_FEATURE=1` |
| **可共存** | 可以，使用独立的 ADC 通道 | 可以，使用独立的 ADC 通道 |

---

## 用法示例

最小化的板级配置（`board_init.c` 中使用的模式）：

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

## 约束与限制

| 约束 | 说明 |
|---|---|
| **单例** | 每个构建只能使用一个 ADC 通道。第二次调用 `sensor_analog_configure()` 会被静默接受（返回 `ESP_OK`），但不会重新初始化——以第一次配置为准。 |
| **无滤波** | 每次调用 `sensor_analog_read()` 只执行单次一次性读取。噪声较大的信号应在转换函数内部或应用层做平均处理。 |
| **ADC_UNIT_2 + Wi-Fi** | 在 ESP32 上，Wi-Fi 处于活动状态时 `ADC_UNIT_2` 不可用（硬件硅片限制）。所有启用网络的构建都应使用 `ADC_UNIT_1`。 |
| **非 ISR 安全** | 不能在中断上下文中调用 `adc_oneshot_read()`。只能在任务上下文中调用 `sensor_analog_read()`。 |
| **内存占用** | 三个静态变量（`_config` 约 28 字节、`_is_initialized`、`_adc_handle`）；`sensor_analog_configure()` 之后没有堆分配。 |
| **传感器类型互斥** | 构建系统强制每个固件镜像只能使用一种传感器类型（`SENSOR_DHT`、`SENSOR_BMP280` 或 `SENSOR_ANALOG`）。 |

---

## 相关模块

| 模块 | 关系 |
|---|---|
| [`bsp_physical_inputs`](bsp_physical_inputs.md) | 同级 BSP 驱动；`phy_potentiometer` 使用同一个 ADC 外设作为 UI 输入，而非遥测数据。 |
| [`bsp_bsp_board_initialization`](bsp_bsp_board_initialization.md) | 当 `ESP3D_SENSOR_ANALOG_FEATURE=1` 时，`board_init()` 会调用 `sensor_analog_configure()`。 |
| [`bsp`](bsp.md) | 上级 BSP 模块，归集所有硬件驱动子模块。 |
