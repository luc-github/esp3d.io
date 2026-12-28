---
title: "sensor_analog — Controlador de sensor analógico (ADC Oneshot)"
---

# sensor_analog — Controlador de sensor analógico (ADC Oneshot)

Controlador de hardware de bajo nivel que envuelve la API **ADC oneshot** de ESP-IDF para la entrada de sensores analógicos genéricos.  
Ubicado en: `hardware/common/drivers/sensor_analog/`

> **Estado de la compilación:** La marca `SENSOR_ANALOG` se compila y se comprueba el enlazado, pero **no está activada en ningún `CMakeLists.txt` de placa actual**. Es una base reservada para el futuro hardware de sensores de ESP3D-X.  
> Para la fachada de nivel superior que selecciona entre `sensor_analog`, `sensor_dht` y `sensor_bmp280` en tiempo de compilación, consulte [sensors.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/sensors.md).

---

## Tabla de contenidos

1. [Propósito y alcance](#1-propósito-y-alcance)
2. [Arquitectura del módulo](#2-arquitectura-del-módulo)
3. [Estructura de archivos](#3-estructura-de-archivos)
4. [Estructuras de datos](#4-estructuras-de-datos)
5. [API pública](#5-api-pública)
6. [Flujo de datos](#6-flujo-de-datos)
7. [Interacción entre componentes](#7-interacción-de-componentes)
8. [Integración: fachada ESP3DSensor](#8-integración-la-fachada-esp3dsensor)
9. [sensor_analog vs phy_potentiometer](#9-sensor_analog-frente-a-phy_potentiometer)
10. [Cableado de compilación y marcas de funcionalidad](#10-conexión-de-compilación-y-banderas-de-funcionalidad)
11. [Restricciones de ESP32](#11-restricciones-del-esp32)
12. [Ejemplo de uso](#12-ejemplo-de-uso)
13. [Archivos clave](#13-archivos-principales)
14. [Documentación relacionada](#14-documentación-relacionada)

---

## 1. Propósito y alcance

`sensor_analog` es un **controlador ADC oneshot mínimo y genérico** para leer un único canal analógico y convertir el entero ADC en bruto en un valor float con significado físico.

Objetivos de diseño:
- **Envoltorio ligero** alrededor de `esp_adc/adc_oneshot.h` — sin filtrado, sin calibración, sin tarea interna.
- **Independiente de la placa** — la unidad ADC, el canal, la atenuación y el ancho de bits son todos parámetros en tiempo de ejecución.
- **Inyección del conversor** — un `sensor_analog_converter_fn_t` proporcionado por el usuario traduce el código ADC en bruto a la unidad del sensor (°C, V, %, etc.) sin acoplar el controlador a ningún hardware de sensor concreto.
- **Seguro en cuanto a memoria** — utiliza una única instancia estática; sin asignación en el heap.

Es uno de los tres controladores de sensor que pueden compilarse en una compilación de ESP3D-X; los otros dos son `sensor_dht` (one-wire, DHT11/DHT22) y `sensor_bmp280` (I2C, BMP280/BME280). Se selecciona exactamente uno por compilación mediante CMake.

---

## 2. Arquitectura del módulo

```mermaid
graph TD
    subgraph "Capa de aplicación"
        A[Fachada ESP3DSensor<br/>main/modules/sensors/]
    end

    subgraph "Controlador sensor_analog"
        B["sensor_analog_configure()"]
        C["sensor_analog_read()"]
        D["sensor_analog_deinit()"]
        E["sensor_analog_get_unit()"]
        F[Estado estático<br/>_config · _adc_handle · _is_initialized]
    end

    subgraph "Controlador ADC de ESP-IDF"
        G[adc_oneshot_new_unit]
        H[adc_oneshot_config_channel]
        I[adc_oneshot_read]
        J[adc_oneshot_del_unit]
    end

    subgraph "Inicio de placa / BSP"
        K[Configuración específica de placa<br/>sensor_analog_config_t]
        L["fn de conversión<br/>(float(*)(int) proporcionada por el usuario)"]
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

## 3. Estructura de archivos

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

El componente está **excluido de la compilación** a menos que `SENSOR_ANALOG` esté a `ON` (`cmake/features.cmake`, líneas 242–256).

---

## 4. Estructuras de datos

### `sensor_analog_converter_fn_t`

```c
typedef float (*sensor_analog_converter_fn_t)(int raw_value);
```

Callback proporcionado por el usuario que convierte el entero ADC sin procesar (0–4095 para 12 bits) en un valor físico expresado en la unidad natural del sensor. Pase `NULL` para utilizar el código ADC sin procesar convertido a `float` tal cual.

**Ejemplos:**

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

Configuración que se pasa una sola vez a `sensor_analog_configure()`. Se copia en almacenamiento estático: quien llama no necesita conservar la estructura después de que la llamada termine.

| Campo | Tipo | Descripción |
|-------|------|-------------|
| `adc_unit` | `adc_unit_t` | Unidad de hardware del ADC (`ADC_UNIT_1` o `ADC_UNIT_2`) |
| `adc_channel` | `adc_channel_t` | Canal del ADC asignado al pin GPIO del sensor |
| `adc_atten` | `adc_atten_t` | Atenuación de la entrada (`ADC_ATTEN_DB_0` … `ADC_ATTEN_DB_12`) |
| `adc_bitwidth` | `adc_bitwidth_t` | Resolución del ADC (`ADC_BITWIDTH_12` → rango 0–4095) |
| `converter` | `sensor_analog_converter_fn_t` | Callback de conversión, o `NULL` para una salida en float sin procesar |
| `unit` | `const char *` | Cadena con la unidad mostrada (p. ej. `"C"`, `"V"`, `"%"`) |

**Atenuación frente al rango de tensión de entrada utilizable (ESP32, ADC1):**

| `adc_atten` | Rango de entrada utilizable |
|---|---|
| `ADC_ATTEN_DB_0` | 0 – ~950 mV |
| `ADC_ATTEN_DB_2_5` | 0 – ~1250 mV |
| `ADC_ATTEN_DB_6` | 0 – ~1750 mV |
| `ADC_ATTEN_DB_12` | 0 – ~3100 mV *(el más habitual; cubre sensores de 0–3.3 V)* |

---

### `sensor_analog_data_t`

Estructura de salida que rellena `sensor_analog_read()`.

| Campo | Tipo | Descripción |
|-------|------|-------------|
| `valid` | `bool` | `true` solo después de una lectura y una conversión correctas del ADC |
| `raw` | `int` | Entero ADC sin procesar (0–4095 para 12 bits) |
| `value` | `float` | `converter(raw)` si hay un conversor configurado; `(float)raw` en caso contrario |

---

## 5. API pública

Todos los símbolos se declaran en `sensor_analog.h` con guardas `extern "C"`, lo que permite llamar al controlador tanto desde C como desde C++.

---

### `sensor_analog_configure`

```c
esp_err_t sensor_analog_configure(const sensor_analog_config_t *config);
```

Inicializa la unidad oneshot del ADC de ESP-IDF y configura el canal seleccionado.

**Comportamiento:**
- **Idempotente.** Si ya está inicializado, registra un mensaje y devuelve `ESP_OK`: no se vuelve a inicializar.
- Copia `*config` en almacenamiento estático (`_config`).
- Crea un `adc_oneshot_unit_handle_t` mediante `adc_oneshot_new_unit()`.
- Configura el canal mediante `adc_oneshot_config_channel()`. Si falla, libera el identificador de la unidad y devuelve el error.

| Parámetro | Dirección | Notas |
|-----------|-----------|-------|
| `config` | in | Puntero a un `sensor_analog_config_t` relleno. No debe ser `NULL`. |

**Devuelve:** `ESP_OK`, `ESP_ERR_INVALID_ARG` (configuración nula) o un código de error del ADC de ESP-IDF.

---

### `sensor_analog_read`

```c
esp_err_t sensor_analog_read(sensor_analog_data_t *data);
```

Realiza una única lectura one-shot del ADC y rellena `*data`.

**Comportamiento:**
- Al entrar, restablece `data->valid = false`, `data->raw = 0`, `data->value = 0.0f`.
- Devuelve `ESP_ERR_INVALID_STATE` si se llama antes de `sensor_analog_configure()`.
- Llama a `adc_oneshot_read()` con el identificador de canal almacenado.
- Si se ha facilitado un `converter`, guarda `converter(raw)` en `data->value`; en caso contrario, guarda `(float)raw`.
- Establece `data->valid = true` solo si todo se completa con éxito.

| Parámetro | Dirección | Notas |
|-----------|-----------|-------|
| `data` | salida | Puntero a `sensor_analog_data_t` que se debe rellenar. No debe ser `NULL`. |

**Devuelve:** `ESP_OK`, `ESP_ERR_INVALID_ARG` (datos nulos), `ESP_ERR_INVALID_STATE` (sin inicializar) o un código de error de lectura del ADC.

---

### `sensor_analog_get_unit`

```c
const char *sensor_analog_get_unit(void);
```

Devuelve la cadena `unit` almacenada en la configuración, o `""` si el controlador no está inicializado o si `config.unit` era `NULL`.

---

### `sensor_analog_deinit`

```c
void sensor_analog_deinit(void);
```

Libera el identificador de la unidad oneshot del ADC y limpia todo el estado estático. Es seguro llamarlo cuando no está inicializado (no-op).

---

## 6. Flujo de datos

```mermaid
sequenceDiagram
    participant BSP as BSP de la placa / Init
    participant SA as sensor_analog
    participant ADC as ESP-IDF ADC oneshot
    participant SVC as ESP3DSensor Facade

    BSP->>SA: sensor_analog_configure(&config)
    SA->>ADC: adc_oneshot_new_unit(unit_id)
    ADC-->>SA: adc_handle
    SA->>ADC: adc_oneshot_config_channel(channel, atten, bitwidth)
    ADC-->>SA: ESP_OK
    SA-->>BSP: ESP_OK (_is_initialized = true)

    loop Consultar cada N ms (en NVS esp3d_sensor_interval, valor predeterminado 30 000 ms)
        SVC->>SA: sensor_analog_read(&data)
        SA->>ADC: adc_oneshot_read(adc_handle, channel)
        ADC-->>SA: raw_value (int, 0-4095)
        SA->>SA: data.value = converter(raw) OR (float)raw
        SA-->>SVC: ESP_OK · data.valid=true · data.raw · data.value
        SVC->>SVC: Normalizar en ESP3DSensorData
        SVC->>SVC: Invocar el callback registrado (esp3d_sensor_cb_t)
    end

    BSP->>SA: sensor_analog_deinit()
    SA->>ADC: adc_oneshot_del_unit(adc_handle)
    SA->>SA: _is_initialized = false · _adc_handle = NULL
```

---

## 7. Interacción de componentes

```mermaid
graph LR
    subgraph "Sistema de compilación"
        CM["cmake/features.cmake<br/>SENSOR_ANALOG ON<br/>→ ESP3D_SENSOR_ANALOG_FEATURE"]
        SC["cmake/sanity_check.cmake<br/>Exactamente un tipo de sensor"]
    end

    subgraph "Driver Layer (C)"
        SA["sensor_analog<br/>hardware/common/drivers/sensor_analog/"]
        LOG["esp3d_log<br/>components/esp3d_log/"]
        ADCIDF["esp_adc<br/>(integrado en ESP-IDF)"]
    end

    subgraph "Application Layer (C++)"
        ESP3DS["ESP3DSensor<br/>main/modules/sensors/esp3d_sensor.cpp"]
        CMD210["[ESP210] comando<br/>main/core/commands/esp210.cpp"]
        NVS["NVS: esp3d_sensor_interval<br/>mediante ESP3DSettings"]
    end

    CM --> SA
    SC --> CM
    SA --> LOG
    SA --> ADCIDF
    ESP3DS -->|"#if ESP3D_SENSOR_ANALOG_FEATURE"| SA
    CMD210 --> ESP3DS
    NVS --> ESP3DS
```

`sensor_analog` **no tiene ninguna dependencia** de LVGL, de las tareas de FreeRTOS, de los servicios de red ni del sistema observable de ESP3DValues. Es un controlador C puro con almacenamiento estático, que puede llamarse desde cualquier contexto sin riesgo de infringir las restricciones de concurrencia de LVGL.

---

## 8. Integración: la fachada ESP3DSensor

`sensor_analog` se consume exclusivamente a través de la fachada C++ `ESP3DSensor` en `main/modules/sensors/`. Para conocer la arquitectura completa de la fachada —el modelo de sondeo, el estado de la integración con `ESP3DValues`, los comandos `[ESP210]`/`[ESP420]` y el registro TXT `sensor` de mDNS— consulte **[sensors.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/sensors.md)**.

La rama relevante en tiempo de compilación dentro de `esp3d_sensor.cpp`:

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

La fachada normaliza el resultado en una estructura unificada `ESP3DSensorData`. Después, `getDataString()` lo formatea en cadenas como `"12.3[V]"` para las respuestas de `[ESP210]` y `[ESP420]`.

> **Sin integración con `ESP3DValues`.** A diferencia del estado de WiFi o de los datos de posición, las lecturas del sensor no se envían al sistema de valores observables. Actualmente ninguna pantalla LVGL se suscribe a los datos del sensor. Añadir un mosaico de la interfaz requeriría una nueva entrada `ESP3DValuesIndex`; ese cableado no existe hoy.

---

## 9. `sensor_analog` frente a `phy_potentiometer`

Ambos controladores usan `esp_adc/adc_oneshot.h` para leer un pin GPIO analógico. Son **controladores independientes** que sirven a fines y a consumidores distintos.

```mermaid
graph LR
    subgraph "sensor_analog - sensor ambiental"
        SA1[Lectura única puntual]
        SA2[Fn de conversión opcional]
        SA3[Sin filtrado]
        SA4[Sin calibración del ADC]
        SA5[Cadena de unidad para la visualización]
        SA6[Consumer: ESP3DSensor / ESP210]
    end

    subgraph "phy_potentiometer - dispositivo de entrada de la interfaz de usuario"
        PP1[1-3 muestras por sondeo]
        PP2[Filtro de media móvil de 5 muestras]
        PP3["Calibración del ADC (ajuste lineal / ajuste de curva por chip)"]
        PP4[Umbral de cambio adaptativo: 8-15 unidades de ADC]
        PP5[Detección de inactividad: ventana de 2 s]
        PP6[Consumidor: LVGL potentiometer_read_cb]
        PP7[Emite LV_EVENT_POTENTIOMETER_CHANGED]
    end
```

| Cuestión | `sensor_analog` | `phy_potentiometer` |
|---|---|---|
| **Uso principal** | Sensores genéricos: temperatura, voltaje, luz | Perilla física de anulación de la velocidad de avance |
| **Filtrado** | Ninguno | Media móvil (5 muestras) + umbral adaptativo |
| **Calibración del ADC** | Ninguna | `adc_cali_scheme` — ajuste lineal (ESP32) o ajuste por curva (ESP32-S3) |
| **Tipo de salida** | Valor físico `float` + entero en bruto | Entero ADC filtrado en bruto (0–4095) |
| **Consumidor** | Fachada `ESP3DSensor` | `lv_indev_t` de LVGL (potentiometer_read_cb) |
| **Placa** | Cualquiera (cuando `SENSOR_ANALOG` está activado) | `pibot_pendant_v1_0` |
| **Protección de funcionalidad** | `SENSOR_ANALOG` (actualmente desactivado en todas partes) | Siempre activado para el BSP de pibot_pendant_v1_0 |
| **Ubicación** | `hardware/common/drivers/sensor_analog/` | `hardware/common/drivers/phy_potentiometer/` |

> **Importante:** `potentiometer_read_cb` en `boards/pibot_pendant_v1_0/components/bsp/board_init.c` llama a `phy_potentiometer_read()`, **no** a `sensor_analog_read()`. Los dos controladores no comparten estado.

---

## 10. Conexión de compilación y banderas de funcionalidad

```mermaid
flowchart TD
    A["CMakeLists.txt de la placa<br/>OPTION(SENSOR_SERVICE OFF)<br/>OPTION(SENSOR_ANALOG OFF)"]
    B["cmake/features.cmake"]
    C["#define ESP3D_SENSOR_FEATURE<br/>#define ESP3D_SENSOR_ANALOG_FEATURE"]
    D["Componente excluido de la compilación<br/>(features.cmake líneas 242-256)"]
    E["cmake/sanity_check.cmake<br/>Exactamente UNO de SENSOR_DHT /<br/>SENSOR_BMP280 / SENSOR_ANALOG debe estar en ON"]
    F["main/CMakeLists.txt<br/>modules/sensors/ incluido"]
    G["esp3d_sensor.cpp<br/>#if ESP3D_SENSOR_ANALOG_FEATURE"]
    H["sensor_analog.c"]

    A -->|configuración de cmake| B
    B -->|"SENSOR_SERVICE ON + SENSOR_ANALOG ON"| C
    B -->|"SENSOR_ANALOG OFF"| D
    C --> E
    C --> F
    F --> G
    G --> H
```

| Bandera de CMake | Efecto |
|---|---|
| `SENSOR_SERVICE OFF` *(predeterminado para todas las placas)* | Se excluye todo el subsistema de sensores; `sensor_analog` no se compila |
| `SENSOR_SERVICE ON` + `SENSOR_ANALOG ON` | Se incluye el componente `sensor_analog`; se define `ESP3D_SENSOR_ANALOG_FEATURE` |
| Varias banderas de tipo de sensor `ON` simultáneamente | Error de compilación generado por `cmake/sanity_check.cmake` en las líneas 186–201 |

**Intervalo de sondeo de NVS:** `esp3d_sensor_interval` (30 000 ms de forma predeterminada, definido en `main/core/includes/esp3d_settings_defs.inc` en las líneas 717–722). Ajustable en tiempo real mediante `[ESP401]` sin necesidad de volver a grabar el firmware.

---

## 11. Restricciones del ESP32

### Instancia estática única

`sensor_analog.c` utiliza tres variables estáticas a nivel de módulo:

```c
static sensor_analog_config_t _config;
static bool _is_initialized = false;
static adc_oneshot_unit_handle_t _adc_handle = NULL;
```

**Solo puede haber un canal de sensor analógico activo por binario.** Esto se refuerza con el sistema de compilación (exactamente un tipo de sensor por compilación) y con la guarda de inicialización idempotente.

### Conflicto entre ADC2 y WiFi

El ADC2 del ESP32 está compartido con la vía de hardware RF del WiFi y **no se puede usar de forma fiable mientras el WiFi esté activo**. Seleccione siempre `ADC_UNIT_1` en `sensor_analog_config_t` cuando el WiFi esté habilitado.

### Sin asignación en el montón

`sensor_analog_configure()` utiliza únicamente estructuras de configuración de ESP-IDF locales en la pila. El único recurso persistente (`_adc_handle`) es un puntero opaco al grupo interno del controlador ADC de ESP-IDF: en el propio controlador no se llama a `malloc()`. Esto satisface el requisito del proyecto de evitar la asignación dinámica en los controladores de hardware.

### Seguridad entre hilos

**No hay ningún mutex** que proteja `_is_initialized`, `_adc_handle` ni `_config`. El controlador asume que:

1. `sensor_analog_configure()` se llama una sola vez durante la inicialización de la placa, antes de que se inicie cualquier tarea de FreeRTOS que llame a `sensor_analog_read()`.
2. `sensor_analog_read()` se llama desde un único contexto (el bucle de tick de red que controla `ESP3DSensor::handle()`).
3. `sensor_analog_deinit()` se llama únicamente durante una secuencia de apagado controlada, nunca de forma concurrente con `sensor_analog_read()`.

Si llegara a ser necesario el acceso concurrente, añada un spinlock `portMUX_TYPE` en los puntos de llamada; no modifique el controlador en sí.

---

## 12. Ejemplo de uso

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

## 13. Archivos principales

| Archivo | Función |
|---|---|
| `hardware/common/drivers/sensor_analog/sensor_analog_config.h` | `sensor_analog_config_t`, `sensor_analog_data_t`, `sensor_analog_converter_fn_t` |
| `hardware/common/drivers/sensor_analog/sensor_analog.h` | API pública (`configure`, `read`, `get_unit`, `deinit`) |
| `hardware/common/drivers/sensor_analog/sensor_analog.c` | Implementación: instancia única estática, ADC en modo oneshot |
| `hardware/common/drivers/sensor_analog/CMakeLists.txt` | Componente IDF; requiere `esp3d_log`, `esp_adc` |
| `main/modules/sensors/esp3d_sensor.h` / `.cpp` | Fachada `ESP3DSensor`; llama a `sensor_analog_configure()` y `sensor_analog_read()` |
| `cmake/features.cmake` | Asocia la marca `SENSOR_ANALOG` con `ESP3D_SENSOR_ANALOG_FEATURE`; excluye el componente cuando está en OFF |
| `cmake/sanity_check.cmake` | Exige exactamente un controlador de sensor por compilación (líneas 186–201) |
| `main/core/commands/esp210.cpp` | `[ESP210]` — obtener/establecer el intervalo de sondeo del sensor, obtener la lectura actual |
| `main/core/includes/esp3d_settings_defs.inc` | Definición NVS de `esp3d_sensor_interval` (líneas 717–722, valor predeterminado 30 000 ms) |
| `hardware/common/drivers/phy_potentiometer/phy_potentiometer.c` | Controlador de perilla independiente — **no relacionado** con `sensor_analog` |

---

## 14. Documentación relacionada

- **[sensors.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/sensors.md)** — Fachada `ESP3DSensor`, los tres tipos de controlador de sensor, el modelo de sondeo, los comandos `[ESP210]`/`[ESP420]`, el registro TXT `sensor` de mDNS y el estado de la integración con `ESP3DValues`.
- **[esp3d_log_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md)** — Niveles de macro de `esp3d_log` / `esp3d_log_e` y configuración del backend utilizados en todo este controlador.
- **[esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)** — Restricciones de fragmentación del heap, relevantes para todos los controladores de hardware ESP32.
- **[Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md)** — Teclado virtual de LVGL y manejo de entradas (consumidor de `phy_potentiometer`, no de `sensor_analog`).
- **[display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)** — Arquitectura de los controladores de panel SPI / I80 / RGB, para dar contexto sobre la capa más amplia de controladores del BSP.
