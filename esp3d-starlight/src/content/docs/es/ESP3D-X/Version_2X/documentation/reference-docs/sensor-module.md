---
title: "Módulo de sensores — Referencia"
---

Guardia: `ESP3D_SENSOR_FEATURE` (opción de CMake `SENSOR_SERVICE`)

---

> **Estado: inactivo / no se distribuye.** `SENSOR_SERVICE` está completamente integrado en `cmake/features.cmake` y `cmake/sanity_check.cmake`, y el código en tiempo de ejecución (`main/modules/sensors/`, los ajustes `[ESP210]`, `[ESP400]/[ESP401]`, el registro TXT `sensor` de mDNS) está completo y se puede compilar, pero **ningún `CMakeLists.txt` ni `variants.py` de ninguna placa establece `SENSOR_SERVICE` (ni `SENSOR_DHT`/`SENSOR_BMP280`/`SENSOR_ANALOG`) a `ON`**. No aparece en la lista `OPTION()` de ningún `CMakeLists.txt` de placa (confirmado con una búsqueda en todo el repositorio: solo `main/CMakeLists.txt` y los archivos `cmake/*.cmake` hacen referencia a la variable). Es una base preparada y reservada para un futuro puerto de ESP3D-X con hardware de sensores (según el mantenedor), no un error ni una omisión. Nada de lo que se explica en este documento se aplica a ningún SKU actualmente en producción, incluido el PiBot CNC Pendant.

---

## Tipos de sensor admitidos

En cada compilación se compila **exactamente un** controlador de sensor: `SENSOR_SERVICE` exige seleccionar exactamente uno de `SENSOR_DHT`, `SENSOR_BMP280`, `SENSOR_ANALOG` (comprobado en `cmake/sanity_check.cmake:186-201`, "Enable exactly one of...").

| Tipo | Bandera de CMake | Definición de la característica | Controlador | Datos |
|---|---|---|---|---|
| DHT11 / DHT22 | `SENSOR_DHT` | `ESP3D_SENSOR_DHT_FEATURE` | `hardware/common/drivers/sensor_dht/` | temperatura (°C), humedad (%) |
| BMP280 / BME280 | `SENSOR_BMP280` | `ESP3D_SENSOR_BMP280_FEATURE` | `hardware/common/drivers/sensor_bmp280/` | temperatura, presión, humedad (solo BME280) |
| Analógico (ADC) | `SENSOR_ANALOG` | `ESP3D_SENSOR_ANALOG_FEATURE` | `hardware/common/drivers/sensor_analog/` | valor ADC en bruto + valor convertido mediante una función de usuario |

### Controlador DHT

`hardware/common/drivers/sensor_dht/sensor_dht.h` / `.c` — protocolo one-wire implementado por software (bit-banged) sobre un único GPIO (`sensor_dht_config_t::data_pin`); necesita una resistencia de pull-up externa de 4.7k–10k. `sensor_dht_read()` es bloqueante (~4-5ms) y utiliza una sección crítica de FreeRTOS (`portMUX`) para la lectura de bits sensible a la temporización. Intervalo mínimo de lectura: 1s (DHT11) / 2s (DHT22); un sondeo más rápido devuelve datos obsoletos o errores de lectura.

### Controlador BMP280/BME280

`hardware/common/drivers/sensor_bmp280/sensor_bmp280.h` / `.c` — sensor I2C; `sensor_bmp280_configure()` sondea el bus, lee el ID del chip para detectar automáticamente si es un BMP280 o un BME280 y carga los datos de calibración. Requiere que el bus I2C ya esté inicializado (por ejemplo, mediante `bus_i2c_init()`) antes de llamarlo. La humedad solo se rellena en el BME280 (`sensor_bmp280_data_t`/`ESP3DSensorData::humidity_valid` sigue siendo false en un BMP280 normal — `esp3d_sensor.cpp:123-126`).

### Controlador analógico

`hardware/common/drivers/sensor_analog/sensor_analog.h` / `.c` — lectura única (oneshot) del ADC (`esp_adc/adc_oneshot.h`) sobre una unidad/canal/atenución/ancho de bits configurables, con un puntero de función opcional `sensor_analog_converter_fn_t` para convertir el código ADC en bruto en una unidad física (temperatura, voltaje, %, ...); `unit` es una cadena de texto para la pantalla que se define en `sensor_analog_config_t`.

---

## Arquitectura del controlador

```
ESP3DSensor (main/modules/sensors/esp3d_sensor.h/.cpp)   ← single C++ facade, one instance: esp3d_sensor
        |
        | doRead()  — #if-selected at compile time, only one branch compiled in
        v
sensor_dht_read() | sensor_bmp280_read() | sensor_analog_read()   ← C driver, board-specific pin config
```

- `ESP3DSensor` (`main/modules/sensors/esp3d_sensor.h:69`) es la única fachada, independientemente del controlador que esté compilado. Normaliza los resultados en una única estructura `ESP3DSensorData` (`esp3d_sensor.h:32-43`, los campos de temperatura/humedad/presión/analógico, cada uno con un indicador `_valid`; los campos que no corresponden al tipo de sensor compilado siguen siendo `false`).
- El controlador de bajo nivel ya debe estar configurado (`sensor_dht_configure()` / `sensor_bmp280_configure()` / `sensor_analog_configure()`) desde el código de inicialización de la placa antes de que se llame a `ESP3DSensor::begin()`: `ESP3DSensor` nunca toca directamente la configuración de GPIO/I2C/ADC (`esp3d_sensor.h:76-79`).
- `doRead()` (`esp3d_sensor.cpp:94-146`) es una única cadena `#if/#elif` que selecciona el controlador compilado; no hay despacho en tiempo de ejecución ni compatibilidad con varios tipos de sensor simultáneos en una misma compilación.
- `getModelString()` (`esp3d_sensor.cpp:75-88`) y `getDataString()` (`esp3d_sensor.cpp:224-268`) se ramifican igualmente en tiempo de compilación y producen, por ejemplo, `"24.5[C] 65.2[%]"` para DHT, `"24.5[C] 1013.2[Pa] 65.2[%]"` para BME280 o un formato tipo `"12.3[V]"` para el analógico.

### Modelo de sondeo

- `ESP3DSensor::begin()` (`esp3d_sensor.cpp:152`) lee el intervalo de sondeo de NVS (`ESP3DSettingIndex::esp3d_sensor_interval`, valor predeterminado `30000` ms — `main/core/includes/esp3d_settings_defs.inc:717-722`) y se llama una sola vez al arrancar desde `main/core/esp3d_x.cpp:149-155`.
- `ESP3DSensor::handle()` (`esp3d_sensor.cpp:186`) es un sondeo no bloqueante limitado por intervalo (compara el tiempo transcurrido de `esp_timer_get_time()` con `_interval`, sin demora ni tarea propia de FreeRTOS) que se llama en cada ciclo del servicio de red desde `main/modules/network/esp3d_x_network.cpp:107-109`. Si `_interval == 0`, el sondeo automático está desactivado; `readNow()` puede forzar igualmente una lectura inmediata.
- Cuando una lectura se realiza con éxito, se invoca de forma síncrona, desde el contexto que haya llamado a `handle()`/`readNow()`, un callback registrado (`esp3d_sensor_cb_t`, definido mediante `setCallback()`); no hay ninguna indirección de observador/suscripción.

---

## Integración con `ESP3DValuesIndex` / `esp3d_values`

**Ninguna.** A diferencia de la mayoría de los demás subsistemas de este código (WiFi, estado de la conexión, etc.), el módulo de sensores **no** registra un observable `ESP3DValuesIndex`. No existe ninguna entrada `sensor_*` en el sistema de valores, y actualmente ninguna pantalla de la interfaz ni widget de LVGL se suscribe a los datos del sensor. Los datos del sensor solo se exponen mediante:

- Comando `[ESP210]` (`main/core/commands/esp210.cpp:32`): obtiene/establece el intervalo de sondeo (establecerlo está reservado al administrador) y devuelve el tipo + el intervalo + el valor actual formateado como texto sin formato o JSON.
- `[ESP400]` (`main/core/commands/esp400.cpp:549`): lista `esp3d_sensor_interval` entre los ajustes generales.
- `[ESP401]` (`main/core/commands/esp401.cpp:229-230`): ruta genérica de escritura de ajustes; al escribir `esp3d_sensor_interval` también llama a `esp3d_sensor.setInterval(value32)` para aplicar el cambio en caliente.
- `[ESP420]` (`main/core/commands/esp420.cpp:868`): incluye la lectura actual del sensor (o `"OFF"` si no se ha iniciado) en el volcado de información del dispositivo.
- Registro TXT `sensor` de mDNS `_device-info._tcp` (`docs/features/mdns.md`, obtenido de `ESP3DSensor::getModelString()`): anuncia `"DHT22"`, `"BMP280"`, `"BME280"` o `"ANALOG"` cuando la característica está compilada.

Cualquier integración futura en la interfaz (una baldosa en la pantalla de estado, etc.) tendría que añadir una nueva entrada `ESP3DValuesIndex` y volcar en ella los datos del callback de `esp3d_sensor`; esa conexión no existe hoy.

---

## Integración en la compilación

| Aspecto | Ubicación |
|---|---|
| Banderas de característica | `SENSOR_SERVICE` / `SENSOR_DHT` / `SENSOR_BMP280` / `SENSOR_ANALOG` — ninguna `OPTION()` en ningún `CMakeLists.txt` de placa; se leen como no definidas/`OFF` en todas partes |
| Guardia de "exactamente un tipo" | `cmake/sanity_check.cmake:186-201` |
| Definiciones de compilación | `cmake/features.cmake:282-291` → `ESP3D_SENSOR_FEATURE`, `ESP3D_SENSOR_{DHT,BMP280,ANALOG}_FEATURE` |
| Directorio de código incluido | `main/CMakeLists.txt:54-56` — `modules/sensors` solo si `SENSOR_SERVICE` |
| Exclusión de componentes cuando está desactivado | `cmake/features.cmake:242-256` — los componentes IDF `sensor_analog`/`sensor_bmp280`/`sensor_dht` se excluyen salvo que su bandera específica esté activada |
| Ajuste de NVS | `main/core/includes/esp3d_settings_defs.inc:717-722` — `esp3d_sensor_interval`, valor predeterminado `30000` ms |

---

## Archivos principales

| Archivo | Función |
|---|---|
| `main/modules/sensors/esp3d_sensor.h` / `.cpp` | Fachada `ESP3DSensor` — `begin()`/`handle()`/`readNow()`/`getDataString()` |
| `hardware/common/drivers/sensor_dht/sensor_dht.{h,c,config.h}` | Controlador one-wire de DHT11/DHT22 |
| `hardware/common/drivers/sensor_bmp280/sensor_bmp280.{h,c,config.h}` | Controlador I2C de BMP280/BME280 |
| `hardware/common/drivers/sensor_analog/sensor_analog.{h,c,config.h}` | Controlador oneshot del ADC |
| `main/core/commands/esp210.cpp` | `[ESP210]` — obtener/establecer el intervalo, obtener la lectura actual |
| `main/core/commands/esp400.cpp` / `esp401.cpp` | Integración genérica de lista/escritura de ajustes |
| `main/core/commands/esp420.cpp` | `[ESP420]` volcado de información del dispositivo |
| `main/core/esp3d_x.cpp:149-155` | `esp3d_sensor.begin()` al arrancar |
| `main/modules/network/esp3d_x_network.cpp:107-109` | Ciclo de sondeo de `esp3d_sensor.handle()` |
| `main/core/includes/esp3d_settings_defs.inc:711-724` | Definición del ajuste de NVS `esp3d_sensor_interval` |
| `cmake/features.cmake` / `cmake/sanity_check.cmake` | Integración de las banderas de característica y validación de "exactamente un tipo de sensor" |

## Documentación relacionada

- [mdns.md](mdns-services.md) — registro TXT `sensor` en `_device-info._tcp`.
