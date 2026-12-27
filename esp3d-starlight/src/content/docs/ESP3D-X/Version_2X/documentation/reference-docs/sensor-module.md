---
title: "Sensor Module — Reference"
---

Guard: `ESP3D_SENSOR_FEATURE` (CMake option `SENSOR_SERVICE`)

---

> **Status: dormant / not shipping.** `SENSOR_SERVICE` is fully wired through `cmake/features.cmake` and `cmake/sanity_check.cmake`, and the runtime code (`main/modules/sensors/`, `[ESP210]`, `[ESP400]/[ESP401]` settings, the mDNS `sensor` TXT record) is complete and buildable — but **no board's `CMakeLists.txt` or `variants.py` ever sets `SENSOR_SERVICE` (or `SENSOR_DHT`/`SENSOR_BMP280`/`SENSOR_ANALOG`) to `ON`**. It does not appear in any board's `CMakeLists.txt` `OPTION()` list at all (confirmed by repo-wide search — only `main/CMakeLists.txt` and the `cmake/*.cmake` files reference the variable). This is reserved groundwork for a future ESP3D-X port with sensor hardware (per the maintainer), not a bug or an oversight. Nothing in this doc applies to any currently shipping SKU, including the PiBot CNC pendant.

---

## Supported sensor types

Exactly **one** sensor driver is compiled per build — `SENSOR_SERVICE` requires selecting exactly one of `SENSOR_DHT`, `SENSOR_BMP280`, `SENSOR_ANALOG` (enforced in `cmake/sanity_check.cmake:186-201`, "Enable exactly one of...").

| Type | CMake flag | Feature define | Driver | Data |
|---|---|---|---|---|
| DHT11 / DHT22 | `SENSOR_DHT` | `ESP3D_SENSOR_DHT_FEATURE` | `hardware/common/drivers/sensor_dht/` | temperature (°C), humidity (%) |
| BMP280 / BME280 | `SENSOR_BMP280` | `ESP3D_SENSOR_BMP280_FEATURE` | `hardware/common/drivers/sensor_bmp280/` | temperature, pressure, humidity (BME280 only) |
| Analog (ADC) | `SENSOR_ANALOG` | `ESP3D_SENSOR_ANALOG_FEATURE` | `hardware/common/drivers/sensor_analog/` | raw ADC value + converted value via user function |

### DHT driver

`hardware/common/drivers/sensor_dht/sensor_dht.h` / `.c` — bit-banged one-wire protocol on a single GPIO (`sensor_dht_config_t::data_pin`), needs an external 4.7k–10k pull-up. `sensor_dht_read()` is blocking (~4-5ms) and uses a FreeRTOS critical section (`portMUX`) for the timing-sensitive bit read. Minimum re-read interval: 1s (DHT11) / 2s (DHT22) — faster polling returns stale data or read errors.

### BMP280/BME280 driver

`hardware/common/drivers/sensor_bmp280/sensor_bmp280.h` / `.c` — I2C sensor; `sensor_bmp280_configure()` probes the bus, reads the chip ID to auto-detect BMP280 vs BME280, and loads calibration data. Requires the I2C bus already initialized (e.g. via `bus_i2c_init()`) before calling. Humidity is only populated for BME280 (`sensor_bmp280_data_t`/`ESP3DSensorData::humidity_valid` stays false on plain BMP280 — `esp3d_sensor.cpp:123-126`).

### Analog driver

`hardware/common/drivers/sensor_analog/sensor_analog.h` / `.c` — ADC oneshot read (`esp_adc/adc_oneshot.h`) on a configurable unit/channel/attenuation/bitwidth, with an optional `sensor_analog_converter_fn_t` function pointer to turn the raw ADC code into a physical unit (temperature, voltage, %, ...); `unit` is a display string set in `sensor_analog_config_t`.

---

## Driver architecture

```
ESP3DSensor (main/modules/sensors/esp3d_sensor.h/.cpp)   ← single C++ facade, one instance: esp3d_sensor
        |
        | doRead()  — #if-selected at compile time, only one branch compiled in
        v
sensor_dht_read() | sensor_bmp280_read() | sensor_analog_read()   ← C driver, board-specific pin config
```

- `ESP3DSensor` (`main/modules/sensors/esp3d_sensor.h:69`) is the single facade regardless of which driver is compiled in. It normalizes results into one `ESP3DSensorData` struct (`esp3d_sensor.h:32-43`, temperature/humidity/pressure/analog fields each with a `_valid` flag; fields not applicable to the compiled sensor type stay `false`).
- The low-level driver itself must already be configured (`sensor_dht_configure()` / `sensor_bmp280_configure()` / `sensor_analog_configure()`) from board init code before `ESP3DSensor::begin()` is called — `ESP3DSensor` never touches GPIO/I2C/ADC config directly (`esp3d_sensor.h:76-79`).
- `doRead()` (`esp3d_sensor.cpp:94-146`) is a single `#if/#elif` chain selecting the compiled driver; there is no runtime dispatch and no support for multiple simultaneous sensor types in one build.
- `getModelString()` (`esp3d_sensor.cpp:75-88`) and `getDataString()` (`esp3d_sensor.cpp:224-268`) are similarly compile-time branched, producing e.g. `"24.5[C] 65.2[%]"` for DHT, `"24.5[C] 1013.2[Pa] 65.2[%]"` for BME280, `"12.3[V]"`-style for analog.

### Polling model

- `ESP3DSensor::begin()` (`esp3d_sensor.cpp:152`) reads the polling interval from NVS (`ESP3DSettingIndex::esp3d_sensor_interval`, default `30000` ms — `main/core/includes/esp3d_settings_defs.inc:717-722`) and is called once at boot from `main/core/esp3d_x.cpp:149-155`.
- `ESP3DSensor::handle()` (`esp3d_sensor.cpp:186`) is a non-blocking, interval-gated poll (compares `esp_timer_get_time()` elapsed time against `_interval`, no FreeRTOS delay/task of its own) called every network service tick from `main/modules/network/esp3d_x_network.cpp:107-109`. If `_interval == 0`, auto-polling is disabled — `readNow()` can still force an immediate read.
- On a successful read, a registered callback (`esp3d_sensor_cb_t`, set via `setCallback()`) is invoked synchronously from whichever context called `handle()`/`readNow()` — no observer/subscription indirection.

---

## `ESP3DValuesIndex` / `esp3d_values` integration

**None.** Unlike most other subsystems in this codebase (WiFi, connection status, etc.), the sensor module does **not** register an `ESP3DValuesIndex` observable. There is no `sensor_*` entry in the values system, and no UI screen or LVGL widget currently subscribes to sensor data. Sensor data is exposed only through:

- `[ESP210]` command (`main/core/commands/esp210.cpp:32`) — get/set polling interval (admin-only to set), returns type + interval + current formatted value as plain text or JSON.
- `[ESP400]` (`main/core/commands/esp400.cpp:549`) — lists `esp3d_sensor_interval` among the general settings.
- `[ESP401]` (`main/core/commands/esp401.cpp:229-230`) — generic settings-write path; on writing `esp3d_sensor_interval` it also calls `esp3d_sensor.setInterval(value32)` to apply the change live.
- `[ESP420]` (`main/core/commands/esp420.cpp:868`) — includes the current sensor reading (or `"OFF"` if not started) in the device info dump.
- mDNS `_device-info._tcp` `sensor` TXT record (`docs/features/mdns.md`, sourced from `ESP3DSensor::getModelString()`) — advertises `"DHT22"`, `"BMP280"`, `"BME280"`, or `"ANALOG"` when the feature is compiled in.

Any future UI integration (a status screen tile, etc.) would need to add a new `ESP3DValuesIndex` entry and push `esp3d_sensor`'s callback data into it — that plumbing does not exist today.

---

## Build wiring

| Concern | Location |
|---|---|
| Feature flags | `SENSOR_SERVICE` / `SENSOR_DHT` / `SENSOR_BMP280` / `SENSOR_ANALOG` — no `OPTION()` in any board `CMakeLists.txt`; read as unset/`OFF` everywhere |
| "exactly one type" guard | `cmake/sanity_check.cmake:186-201` |
| Compile defines | `cmake/features.cmake:282-291` → `ESP3D_SENSOR_FEATURE`, `ESP3D_SENSOR_{DHT,BMP280,ANALOG}_FEATURE` |
| Source dir included | `main/CMakeLists.txt:54-56` — `modules/sensors` only if `SENSOR_SERVICE` |
| Component exclusion when off | `cmake/features.cmake:242-256` — `sensor_analog`/`sensor_bmp280`/`sensor_dht` IDF components excluded unless their specific flag is on |
| NVS setting | `main/core/includes/esp3d_settings_defs.inc:717-722` — `esp3d_sensor_interval`, default `30000` ms |

---

## Key files

| File | Role |
|---|---|
| `main/modules/sensors/esp3d_sensor.h` / `.cpp` | `ESP3DSensor` facade — `begin()`/`handle()`/`readNow()`/`getDataString()` |
| `hardware/common/drivers/sensor_dht/sensor_dht.{h,c,config.h}` | DHT11/DHT22 one-wire driver |
| `hardware/common/drivers/sensor_bmp280/sensor_bmp280.{h,c,config.h}` | BMP280/BME280 I2C driver |
| `hardware/common/drivers/sensor_analog/sensor_analog.{h,c,config.h}` | ADC oneshot driver |
| `main/core/commands/esp210.cpp` | `[ESP210]` — get/set interval, get current reading |
| `main/core/commands/esp400.cpp` / `esp401.cpp` | Generic settings list/write integration |
| `main/core/commands/esp420.cpp` | `[ESP420]` device info dump |
| `main/core/esp3d_x.cpp:149-155` | `esp3d_sensor.begin()` at boot |
| `main/modules/network/esp3d_x_network.cpp:107-109` | `esp3d_sensor.handle()` polling tick |
| `main/core/includes/esp3d_settings_defs.inc:711-724` | `esp3d_sensor_interval` NVS setting definition |
| `cmake/features.cmake` / `cmake/sanity_check.cmake` | Feature flag wiring and "exactly one sensor type" validation |

## Related documentation

- [mdns.md](mdns-services.md) — `sensor` TXT record in `_device-info._tcp`.
