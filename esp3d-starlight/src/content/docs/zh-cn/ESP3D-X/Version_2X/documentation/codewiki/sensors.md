---
title: "传感器模块"
---

# 传感器模块

Guard: `ESP3D_SENSOR_FEATURE`（CMake 选项 `SENSOR_SERVICE`）

> **状态：休眠 / 未随产品发布。** `SENSOR_SERVICE` 已在 `cmake/features.cmake` 和 `cmake/sanity_check.cmake` 中完整接入，运行时代码（`main/modules/sensors/`、`[ESP210]`、`[ESP400]/[ESP401]` 设置、mDNS 的 `sensor` TXT 记录）已完备且可构建——但**目前没有任何开发板的 `CMakeLists.txt` 或 `variants.py` 将 `SENSOR_SERVICE` 设为 `ON`**。这是为将来带传感器硬件的 ESP3D-X 移植预留的基础工作，并非缺陷或疏漏。这里的内容不适用于任何当前已发布的 SKU。

---

## 简介

传感器模块（`main/modules/sensors/`）提供了一个统一的接口，用于在构建时编译进固件的多个硬件传感器驱动中读取环境数据。单个全局 `esp3d_sensor` 对象负责管理所选传感器、处理周期性轮询、为 `[ESP210]` 命令格式化输出，并在每次成功读取后通知已注册的回调。

该模块是一个**编译期选定、单驱动的抽象层**：每次构建只编译一个传感器驱动，通过 `SENSOR_SERVICE` + `SENSOR_DHT` / `SENSOR_BMP280` / `SENSOR_ANALOG` CMake 选项选择（在 `cmake/sanity_check.cmake:186-201` 中强制校验）。它位于 [存储与配置](filesystem.md) 分组中，与文件系统、更新服务和配置文件模块并列，原因是轮询间隔是一项持久化设置，通过 [`ESP3DSettings`](Core_Platform_and_Infrastructure.md) 由 NVS 支撑。

---

## 架构概述

```mermaid
graph TD
    A[ESP3DX::begin\nmain/core/esp3d_x.cpp] --> B[esp3d_sensor.begin]
    B --> J[ESP3DSettings - NVS\nesp3d_sensor_interval\n默认 30 000 ms]
    J --> B

    B --> C{SENSOR_TYPE\nCMake 选项}
    C -->|SENSOR_DHT| D[DHT 单总线驱动\nhardware/common/drivers/sensor_dht]
    C -->|SENSOR_BMP280| E[BMP280 / BME280 I²C 驱动\nhardware/common/drivers/sensor_bmp280]
    C -->|SENSOR_ANALOG| G[sensor_analog 驱动\nhardware/common/drivers/sensor_analog]

    G --> H[ESP-IDF ADC 单次转换单元]
    H --> I[sensor_analog_converter_fn_t\ncustomizations/sensor_analog]

    K[网络服务滴答\nesp3d_x_network.cpp] --> L[esp3d_sensor.handle]
    L --> M{间隔已到期？}
    M -->|是| N[doRead\n编译期分支\n无运行时分发]
    N --> O[ESP3DSensorData]
    O --> P[esp3d_sensor_cb_t 回调\n同步触发]
    O --> Q[getDataString\n例如 24.5C 65.2%]
    P --> R[调用方定义的操作\n例如推送到 esp3d_values\n或 WebSocket]
    Q --> T[ESP210 命令处理器\n类型 + 间隔 + 读数]
```

---

## 组件示意图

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

    ESP3DSensor *-- ESP3DSensorData : 拥有（值成员）
    ESP3DSensor ..> sensor_analog_config_t : 由 BSP 在 begin 之前预先配置
    ESP3DSensor ..> sensor_analog_data_t : 由驱动在每次读取时生成
```

---

## 核心组件

### `ESP3DSensorData` — 统一读数结构体

**文件：** `main/modules/sensors/esp3d_sensor.h`

这是一个扁平结构体，表示一次完整的传感器读数。无论编译了哪个驱动，所有字段始终存在。当前驱动未产生的字段保持为 `0.0f / 0`，其对应的 `_valid` 标志置为 `false`。

| 字段 | 类型 | 说明 |
|---|---|---|
| `valid` | `bool` | 最近一次读取整体成功时为 `true` |
| `temperature` | `float` | 温度，单位 °C |
| `temperature_valid` | `bool` | DHT11、DHT22、BMP280、BME280 为 `true` |
| `humidity` | `float` | 相对湿度，单位 % |
| `humidity_valid` | `bool` | DHT11、DHT22、BME280 为 `true` |
| `pressure` | `float` | 大气压力（单位由驱动定义） |
| `pressure_valid` | `bool` | BMP280、BME280 为 `true` |
| `analog_value` | `float` | 转换后的模拟读数（例如电压，单位 V） |
| `analog_valid` | `bool` | ANALOG 驱动为 `true` |
| `analog_raw` | `int` | 原始 12 位 ADC 值（仅 ANALOG 驱动） |

---

### `ESP3DSensor` — 传感器管理器

**文件：** `main/modules/sensors/esp3d_sensor.h` / `esp3d_sensor.cpp`

核心管理类。头文件底部声明了唯一的全局实例 `esp3d_sensor`。该类为 `final` 且不可复制。它把任何已编译驱动的返回结果归一化为通用的 `ESP3DSensorData` 结构体——调用方无需知道编译进了哪个驱动。

#### 生命周期

```mermaid
stateDiagram-v2
    [*] --> Uninitialized
    Uninitialized --> Started : begin()\n从 NVS 读取间隔\n驱动由 board_init 预先配置
    Started --> Started : handle()\n周期性执行 doRead + 若间隔已过则回调
    Started --> Started : readNow()\n立即读取，绕过间隔计时器
    Started --> Uninitialized : end()
```

#### 方法参考

| 方法 | 描述 |
|---|---|
| `begin()` | 从 `ESP3DSettings` 读取轮询间隔（NVS 键 `esp3d_sensor_interval`，默认 30 000 ms）。底层驱动**必须**已由 `board_init` 配置完成。成功时返回 `true`。 |
| `end()` | 停止轮询，重置内部状态。 |
| `handle()` | 非阻塞、受间隔限制的轮询。由网络服务的 tick 调用。若间隔已到则调用 `doRead()`，随后同步触发回调。 |
| `readNow()` | 在正常间隔计划之外触发一次立即读取。成功时返回 `true`。 |
| `getData()` | 返回对最近一次缓存的 `ESP3DSensorData` 的 `const` 引用。 |
| `getDataString()` | 将数据格式化为兼容 ESP210 的字符串（例如 `"24.5[C] 65.2[%]"`）。返回指向内部 128 字节静态缓冲区的指针——在下一次调用之前有效。 |
| `setCallback(cb, ctx)` | 注册一个在每次成功读取后调用的回调。传入 `nullptr` 可取消注册。 |
| `setInterval(ms)` | 在运行时更改轮询间隔。`0` 表示禁用自动轮询（需手动使用 `readNow()`）。 |
| `getModelString()` | **静态方法。** 编译期分支。返回 `"DHT11"`、`"DHT22"`、`"BMP280"`、`"BME280"` 或 `"ANALOG"`。 |
| `started()` | 若处于活动状态则返回 `true`。 |
| `interval()` | 返回当前的轮询间隔（毫秒）。 |

---

### `esp3d_sensor_cb_t` — 数据回调类型

```c
typedef void (*esp3d_sensor_cb_t)(const ESP3DSensorData &data, void *user_ctx);
```

与 `handle()` 或 `readNow()` 处于同一执行上下文中**同步**调用——没有观察者/订阅的间接层。传感器模块本身不提供 `ESP3DValuesIndex` 集成；如果需要 UI 显示，必须由调用方添加这部分接线（见下文 [ESP3DValues 集成](#esp3dvaluesindex--esp3d_values-集成)）。

> ⚠️ **LVGL 约束：** 如果回调会修改 LVGL 对象，则必须从 Core 1（LVGL 任务）调用。在更新控件之前先做变化检测，以避免不必要的重绘。

---

## 支持的传感器类型

```mermaid
graph LR
    OPT[SENSOR_TYPE\nCMake 选项] --> D1[SENSOR_DHT\nDHT11 / DHT22\n单总线]
    OPT --> D2[SENSOR_BMP280\nBMP280 / BME280\nI²C]
    OPT --> D3[SENSOR_ANALOG\nADC 单次转换\n+ 用户转换器]
    D3 --> C1[sensor_analog_configure\nhardware/common/drivers/sensor_analog]
    D3 --> C2[sensor_analog_deinit]
    D3 --> C3[sensor_analog_converter_fn_t\ncustomizations/sensor_analog]
```

每次构建只编译**一个**驱动。`SENSOR_SERVICE` 要求必须且只能选择 `SENSOR_DHT`、`SENSOR_BMP280`、`SENSOR_ANALOG` 中的一个——该约束在 `cmake/sanity_check.cmake:186-201` 中强制执行。

| CMake 标志 | 功能宏定义 | 驱动路径 | 填充的数据 |
|---|---|---|---|
| `SENSOR_DHT` | `ESP3D_SENSOR_DHT_FEATURE` | `hardware/common/drivers/sensor_dht/` | `temperature`、`humidity` |
| `SENSOR_BMP280` | `ESP3D_SENSOR_BMP280_FEATURE` | `hardware/common/drivers/sensor_bmp280/` | `temperature`、`pressure`、`humidity`（仅 BME280） |
| `SENSOR_ANALOG` | `ESP3D_SENSOR_ANALOG_FEATURE` | `hardware/common/drivers/sensor_analog/` | `analog_value`、`analog_raw` |

### DHT 驱动（`sensor_dht`）

在单个 GPIO 上以位操作方式实现单总线协议（`sensor_dht_config_t::data_pin`）。需要一个外部 4.7 kΩ–10 kΩ 上拉电阻。`sensor_dht_read()` 是**阻塞的（约 4–5 ms）**，并使用 FreeRTOS 临界区（`portMUX`）来完成对时序敏感的位读取。

> **最小重读间隔：** DHT11 为 1 秒，DHT22 为 2 秒。更快的轮询会返回过期数据或读取错误。

### BMP280 / BME280 驱动（`sensor_bmp280`）

I²C 传感器。`sensor_bmp280_configure()` 会探测总线、读取芯片 ID 以自动识别是 BMP280 还是 BME280，并加载校准数据。**调用前必须已初始化 I²C 总线**（例如通过 `bus_i2c_init()`）。湿度仅在 BME280 上填充——在普通 BMP280 上 `ESP3DSensorData::humidity_valid` 保持为 `false`。

### 模拟量驱动（`sensor_analog`）

通过 ESP-IDF 的 `esp_adc/adc_oneshot.h` 进行 ADC 单次（oneshot）读取。可配置单元、通道、衰减和位宽。可选的 `sensor_analog_converter_fn_t` 函数指针用于把 ADC 原始整数值转换为物理单位。`sensor_analog_config_t` 中的 `unit` 字段是一个显示用字符串，在 `getDataString()` 中使用。

完整的模拟量驱动 API 请参见 [analog_sensor.md](analog_sensor.md)。

#### `sensor_analog_config_t`

| 字段 | 类型 | 说明 |
|---|---|---|
| `adc_unit` | `adc_unit_t` | `ADC_UNIT_1` 或 `ADC_UNIT_2` |
| `adc_channel` | `adc_channel_t` | 连接到传感器引脚的 ADC 通道 |
| `adc_atten` | `adc_atten_t` | 输入衰减（影响可测量的电压范围） |
| `adc_bitwidth` | `adc_bitwidth_t` | ADC 分辨率（ESP32-S3 上通常为 12 位） |
| `converter` | `sensor_analog_converter_fn_t` | 原始整数 → 浮点数。传入 `NULL` 表示直接透传原始值。 |
| `unit` | `const char*` | 显示单位标签，例如 `"V"`、`"C"`、`"%"` |

#### 默认转换器（`customizations/sensor_analog/customizations.h`）

```c
static inline float sensor_analog_converter(int raw_value) {
    return (float)raw_value * 3.9f / 4095.0f;
}
```

将 12 位 ADC 量程（0–4095）映射为 0–3.9 V。可替换为针对具体开发板的函数，以转换为温度、百分比或其他任意单位。

---

## 数据流

```mermaid
flowchart TD
    A[硬件引脚\nADC / 单总线 / I²C] --> B[底层驱动\nsensor_analog / sensor_dht / sensor_bmp280]
    B --> C[驱动数据结构\n例如 sensor_analog_data_t]
    C --> D[ESP3DSensor::doRead\n编译期分支\n无运行时分发\n映射到 ESP3DSensorData]
    D --> E[ESP3DSensorData\n缓存在 _data 成员中]
    E --> F[getData\n返回缓存结构的 const 引用]
    E --> G[getDataString\n128 字节静态缓冲区\n例如 24.5C 65.2% 或 1.23V]
    E --> H[esp3d_sensor_cb_t 回调\n每次读取时同步触发]
    G --> I[ESP210 命令处理器\n类型 + 间隔 + 读数\n纯文本或 JSON]
    I --> J[活动传输通道\nSerial / BT / USB / WiFi]
    H --> K[调用方定义的动作\n例如 esp3d_values.set_value\n或 WebSocket 推送]
```

---

## 初始化与轮询流程

```mermaid
sequenceDiagram
    participant Boot as ESP3DX::begin
    participant BSP as board_init（BSP）
    participant Drv as 底层驱动
    participant Mgr as ESP3DSensor
    participant NVS as ESP3DSettings（NVS）
    participant Tick as 网络滴答\nesp3d_x_network.cpp

    BSP->>Drv: sensor_*_configure(&config)
    Note over Drv: ADC / I²C / GPIO 已初始化\n驱动已就绪，可执行读取

    Boot->>Mgr: esp3d_sensor.begin()
    Mgr->>NVS: readUint32(esp3d_sensor_interval)
    NVS-->>Mgr: _interval 毫秒（默认 30 000）
    Mgr-->>Boot: true（_started = true）

    loop 每个网络服务周期
        Tick->>Mgr: esp3d_sensor.handle()
        Mgr->>Mgr: 已用时间 >= _interval？
        alt 是
            Mgr->>Drv: doRead() - 驱动读取调用
            Drv-->>Mgr: 驱动数据结构
            Mgr->>Mgr: 填充 ESP3DSensorData
            Mgr->>Mgr: 调用 _callback(_data, _callbackCtx)
        else 否
            Mgr->>Mgr: 空操作
        end
    end
```

---

## `ESP3DValuesIndex` / `esp3d_values` 集成

**默认情况下没有。** 与大多数其他子系统（WiFi 状态、连接状态等）不同，传感器模块**不会**注册 `ESP3DValuesIndex` 可观察对象。values 系统中没有 `sensor_*` 条目，目前也没有任何 UI 屏幕或 LVGL 控件订阅传感器数据。

传感器数据目前仅通过 ESP 命令和 mDNS 暴露：

| 暴露点 | 详情 |
|---|---|
| `[ESP210]` | 获取/设置轮询间隔（仅管理员可设置）；以纯文本或 JSON 返回类型 + 间隔 + 当前格式化后的值（`main/core/commands/esp210.cpp:32`） |
| `[ESP400]` | 在常规设置中列出 `esp3d_sensor_interval`（`esp400.cpp:549`） |
| `[ESP401]` | 通用设置写入；写入 `esp3d_sensor_interval` 时还会实时调用 `esp3d_sensor.setInterval(value32)`（`esp401.cpp:229-230`） |
| `[ESP420]` | 在设备信息转储中包含当前传感器读数（若未启动则为 `"OFF"`）（`esp420.cpp:868`） |
| mDNS `sensor` TXT 记录 | 广播编译时的型号名称 —— 参见 [网络与 Web 服务](Network_and_Web_Services.md) |

任何未来的界面集成（例如状态屏幕上的一个磁贴）都需要新增一个 `ESP3DValuesIndex` 条目，并把回调数据推送到 `esp3d_values` 中 —— 目前尚无这套衔接机制。可观察系统 API 请参见 [values.md](values.md)。

---

## 构建配置

```mermaid
flowchart LR
    A[板级 CMakeLists.txt\nSENSOR_SERVICE=ON\nSENSOR_ANALOG=ON] --> B[cmake/features.cmake\n定义映射]
    B --> C[ESP3D_SENSOR_FEATURE\nESP3D_SENSOR_ANALOG_FEATURE]
    C --> D[sensor_analog.c 已编译\nhardware/common/drivers/sensor_analog]
    C --> E[customizations/sensor_analog/customizations.h\n为转换函数而包含]
    C --> F[已包含 main/modules/sensors/\nmain/CMakeLists.txt]
    C --> G[ESP3DSensor::doRead\n使用 sensor_analog_read 分支]
    H[cmake/sanity_check.cmake\n第 186-201 行] -->|强制要求恰好一种类型| C
```

| CMake 开关 | 必须与 `SENSOR_SERVICE` 同时开启 | 编译的驱动 |
|---|---|---|
| `SENSOR_DHT` | 是 | DHT11/DHT22 单总线 |
| `SENSOR_BMP280` | 是 | BMP280/BME280 I²C |
| `SENSOR_ANALOG` | 是 | ADC 单次采样 + 用户转换器 |
| _(未设置)_ | — | 被 `cmake/sanity_check.cmake` 拒绝 |

---

## ESP32 内存限制

传感器模块遵循项目的内存约束规则：

- **`handle()` 或 `doRead()` 中禁止动态分配**——所有缓冲区都是固定大小的。
- `_dataString[128]` 是供 `getDataString()` 使用的固定大小成员缓冲区。
- `ESP3DSensorData` 是 `ESP3DSensor` 内部的一个值成员（位于 `.bss`，不使用堆）。
- 回调是单个函数指针——订阅者列表不使用堆分配。
- `sensor_analog_config_t` 在 `sensor_analog_configure()` 期间被复制到驱动内部的静态存储中——初始化之后不再有运行时分配。

---

## 关键文件

| 文件 | 作用 |
|---|---|
| `main/modules/sensors/esp3d_sensor.h` / `.cpp` | `ESP3DSensor` 门面——`begin()`/`handle()`/`readNow()`/`getDataString()` |
| `hardware/common/drivers/sensor_dht/sensor_dht.{h,c,config.h}` | DHT11/DHT22 单总线驱动 |
| `hardware/common/drivers/sensor_bmp280/sensor_bmp280.{h,c,config.h}` | BMP280/BME280 I²C 驱动 |
| `hardware/common/drivers/sensor_analog/sensor_analog.{h,c,config.h}` | ADC 单次采样驱动 |
| `customizations/sensor_analog/customizations.h` | 默认 ADC → 电压转换器（`raw * 3.9 / 4095`） |
| `main/core/commands/esp210.cpp` | `[ESP210]`——获取/设置间隔、获取当前读数 |
| `main/core/commands/esp400.cpp` / `esp401.cpp` | 通用设置列表/写入集成 |
| `main/core/commands/esp420.cpp` | `[ESP420]` 设备信息导出 |
| `main/core/esp3d_x.cpp:149-155` | 启动时调用 `esp3d_sensor.begin()` |
| `main/modules/network/esp3d_x_network.cpp:107-109` | `esp3d_sensor.handle()` 轮询节拍 |
| `main/core/includes/esp3d_settings_defs.inc:711-724` | `esp3d_sensor_interval` NVS 设置（默认 30 000 ms） |
| `cmake/features.cmake` | 功能开关 → 宏定义映射 |
| `cmake/sanity_check.cmake:186-201` | “有且仅有一种传感器类型”的强制检查 |

---

## 相关文档

| 文档 | 相关性 |
|---|---|
| [analog_sensor.md](analog_sensor.md) | `sensor_analog` 驱动完整 API（ADC 配置、去初始化、数据结构） |
| [Hardware_Peripheral_Drivers.md](Hardware_Peripheral_Drivers.md) | 所有硬件驱动：显示屏、触摸、IO 扩展器、物理输入 |
| [Core_Platform_&_Infrastructure.md](Core_Platform_and_Infrastructure.md) | `ESP3DSettings`（NVS）、`ESP3DValues` 可观察系统 |
| [values.md](values.md) | `ESP3DValues` API——将来添加 Web 界面集成时需要 |
| [filesystem.md](filesystem.md) | “存储与配置”组中的同级模块 |
| [update_service.md](update_service.md) | “存储与配置”组中的同级模块 |
| [Network_&_Web_Services.md](Network_and_Web_Services.md) | mDNS `sensor` TXT 记录、通信传输方式 |
| [bsp_board_initialization.md](bsp_board_initialization.md) | BSP `board_init()`——各开发板的传感器驱动预配置 |


## 设计文档（仓库）

- [sensors](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/sensors.md)
