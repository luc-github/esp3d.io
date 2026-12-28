---
title: "Módulo BSP Sensor Analog"
---

# Módulo BSP Sensor Analog

## Introducción

El módulo `bsp_sensor_analog` es un controlador ligero y genérico de sensor analógico para la plataforma ESP32/ESP32-S3. Ofrece una abstracción limpia sobre la API `adc_oneshot` de ESP-IDF 5.x y está diseñado para **casos de uso de telemetría / monitorización**: medir magnitudes físicas como voltaje, temperatura (mediante termistor) o cualquier otro parámetro que pueda expresarse como un voltaje analógico.

Propiedades clave de diseño:

| Propiedad | Valor |
|---|---|
| Ubicación | `hardware/common/drivers/sensor_analog/` |
| Alcance | Instancia única compartida (singleton) |
| API ADC | ESP-IDF `adc_oneshot` (modo oneshot) |
| Bandera de compilación | `SENSOR_ANALOG=ON` → `ESP3D_SENSOR_ANALOG_FEATURE=1` |
| Filtrado | Ninguno (uso de telemetría; el filtrado pertenece a la capa de aplicación) |
| Seguridad de hilos | No reentrante — quien llama debe serializar el acceso |

> **No confundir con** el controlador de potenciómetro [`bsp_physical_inputs`](bsp_physical_inputs.md) (`phy_potentiometer`). Ambos usan `adc_oneshot` internamente, pero cumplen funciones completamente distintas. Ver [§ Relación con `phy_potentiometer`](#relación-con-phy_potentiometer).

---

## Arquitectura

### Posición en la pila de capas

```mermaid
graph TD
    subgraph Application["Capa de aplicación"]
        ESP3D["ESP3DSensor<br/>(main/modules/sensors/esp3d_sensor.h/.cpp)"]
    end
    subgraph HAL["Capa de abstracción de hardware"]
        SA["sensor_analog<br/>(hardware/common/drivers/sensor_analog/)"]
        CUST["Punto de personalización<br/>(customizations/sensor_analog/customizations.h)"]
    end
    subgraph IDF["ESP-IDF 5.x"]
        ADC["adc_oneshot API<br/>(esp_adc/adc_oneshot.h)"]
    end
    subgraph HW["Hardware físico"]
        PIN["Pin GPIO del ADC<br/>(divisor de tensión, termistor, etc.)"]
    end

    ESP3D -- "sensor_analog_read()" --> SA
    ESP3D -- "sensor_analog_get_unit()" --> SA
    CUST -- "fn de conversión + cadena de unidad" --> SA
    SA -- "adc_oneshot_read()" --> ADC
    ADC --> PIN
```

### Descripción general de los componentes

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

## Componentes

### `sensor_analog_config.h` — Tipos de datos

#### `sensor_analog_converter_fn_t`

Un puntero a función que transforma un valor ADC sin procesar de 12 bits en un valor físico.

```c
typedef float (*sensor_analog_converter_fn_t)(int raw_value);
```

`raw_value` oscila entre 0 y 4095 para un ADC de 12 bits. El `float` devuelto se expresa en la unidad física que requiera el sensor. Si se pasa `NULL`, `sensor_analog_read()` utiliza el valor entero sin procesar convertido a `float`.

---

#### `sensor_analog_data_t`

Estructura de resultados que rellena `sensor_analog_read()`.

```c
typedef struct {
    bool  valid;    // true if the ADC read succeeded
    int   raw;      // Raw ADC integer (0-4095 at 12-bit)
    float value;    // Physical value after conversion (e.g. 3.14 V)
} sensor_analog_data_t;
```

| Campo | Descripción |
|---|---|
| `valid` | Protege frente a datos obsoletos. Conviene comprobarlo siempre antes de usar `value`. |
| `raw` | Cuenta ADC sin procesar. Útil para la calibración o la depuración. |
| `value` | Salida del convertidor (o el valor sin procesar convertido a float cuando no hay ningún convertidor configurado). |

---

#### `sensor_analog_config_t`

Configuración que se pasa a `sensor_analog_configure()` una sola vez al inicio.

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

| Campo | Indicaciones |
|---|---|
| `adc_unit` | Se recomienda `ADC_UNIT_1`. `ADC_UNIT_2` no es utilizable con Wi-Fi activo en ESP32. |
| `adc_atten` | `ADC_ATTEN_DB_12` ofrece un rango de entrada de 0–3.9 V en ESP32; ajústelo al voltaje que genera su sensor. |
| `adc_bitwidth` | `ADC_BITWIDTH_12` es la resolución estándar de 12 bits (0–4095). |
| `converter` | Defínalo en `NULL` para exponer valores en bruto, o indíquelo a una función específica de la placa (ver [§ Personalización](#personalización)). |
| `unit` | Cadena almacenada por puntero: debe seguir siendo válida durante toda la vida del controlador (use un literal de cadena o una macro de `customizations.h`). |

---

### `sensor_analog.h` — API pública

#### `sensor_analog_configure()`

```c
esp_err_t sensor_analog_configure(const sensor_analog_config_t *config);
```

Inicializa la unidad ADC oneshot y configura el canal seleccionado. Es seguro volver a llamarla si ya está inicializada — devuelve `ESP_OK` de inmediato sin reinicializar.

| Retorno | Significado |
|---|---|
| `ESP_OK` | Controlador listo |
| `ESP_ERR_INVALID_ARG` | `config == NULL` |
| Error ADC de ESP-IDF | Falló la configuración de la unidad o del canal; `_adc_handle` se libera y se limpia |

---

#### `sensor_analog_read()`

```c
esp_err_t sensor_analog_read(sensor_analog_data_t *data);
```

Realiza una única lectura ADC oneshot y, si hay un convertidor configurado, transforma el valor en bruto. Si se produce con éxito, `data->valid` se establece en `true`.

| Retorno | Significado |
|---|---|
| `ESP_OK` | `data` rellenado, `data->valid == true` |
| `ESP_ERR_INVALID_ARG` | `data == NULL` |
| `ESP_ERR_INVALID_STATE` | Controlador no inicializado |
| Error ADC de ESP-IDF | Error de lectura del hardware; `data->valid` permanece en `false` |

---

#### `sensor_analog_get_unit()`

```c
const char *sensor_analog_get_unit(void);
```

Devuelve la cadena de unidad de la configuración almacenada (p. ej., `"V"`, `"C"`). Devuelve `""` si no se ha inicializado o no se ha establecido ninguna unidad.

---

#### `sensor_analog_deinit()`

```c
void sensor_analog_deinit(void);
```

Libera el identificador de unidad ADC oneshot y restablece el estado interno. Es seguro llamarlo en un controlador ya desinicializado (no-op).

---

## Flujo de datos

```mermaid
sequenceDiagram
    participant BSP as board_init (BSP)
    participant SA as controlador sensor_analog
    participant ADC as ESP-IDF adc_oneshot
    participant SENS as ESP3DSensor
    participant CB as Callback de usuario

    BSP->>SA: sensor_analog_configure(&config)
    SA->>ADC: adc_oneshot_new_unit()
    SA->>ADC: adc_oneshot_config_channel()
    ADC-->>SA: handle almacenado en _adc_handle

    loop Cada _interval ms (ESP3DSensor::handle)
        SENS->>SA: sensor_analog_read(&data)
        SA->>ADC: adc_oneshot_read(_adc_handle, channel, &raw)
        ADC-->>SA: valor entero sin procesar
        SA->>SA: data.value = config.converter(raw)
        SA-->>SENS: ESP_OK, data.valid=true
        SENS->>CB: callback(data, user_ctx)
    end

    Note over SENS: getDataString() llama a<br/>sensor_analog_get_unit()
```

---

## Máquina de estados interna

```mermaid
stateDiagram-v2
    [*] --> Uninitialized : módulo cargado

    Uninitialized --> Initialized : sensor_analog_configure() devuelve ESP_OK

    Initialized --> Reading : se llama a sensor_analog_read()
    Reading --> Initialized : lectura completada (éxito o error)

    Initialized --> Uninitialized : sensor_analog_deinit()

    Uninitialized --> Uninitialized : sensor_analog_deinit() [sin operación]
    Initialized --> Initialized : sensor_analog_configure() [ya inicializado, devuelve ESP_OK de inmediato]
```

**Variables estáticas internas:**

| Variable | Tipo | Descripción |
|---|---|---|
| `_config` | `sensor_analog_config_t` | Copia de la configuración pasada en la inicialización |
| `_is_initialized` | `bool` | Controla la reinicialización y las llamadas de lectura |
| `_adc_handle` | `adc_oneshot_unit_handle_t` | Identificador de unidad ADC de ESP-IDF |

---

## Integración con el sistema de compilación

```mermaid
graph TD
    A["CMakeLists.txt<br/>OPTION(SENSOR_ANALOG ON)"] --> B["cmake/features.cmake<br/>add_compile_options(-DESP3D_SENSOR_ANALOG_FEATURE=1)<br/>componente 'sensor_analog' incluido en la compilación"]
    B --> C["cmake/sanity_check.cmake<br/>Valida que exactamente uno de<br/>SENSOR_DHT / SENSOR_BMP280 / SENSOR_ANALOG esté activado"]
    C --> D["esp3d_sensor.cpp<br/>#if ESP3D_SENSOR_ANALOG_FEATURE<br/>#include 'sensor_analog.h'"]
    D --> E["ESP3DSensor::doRead()<br/>llama a sensor_analog_read()<br/>ESP3DSensor::getDataString()<br/>llama a sensor_analog_get_unit()"]
```

### Exclusión mutua entre tipos de sensor

`cmake/sanity_check.cmake` exige que **exactamente un** tipo de sensor esté activo en cada compilación:

| Opción de CMake | Controlador | Medidas |
|---|---|---|
| `SENSOR_DHT=ON` | `sensor_dht` | Temperatura + Humedad (DHT11 / DHT22, 1-wire) |
| `SENSOR_BMP280=ON` | `sensor_bmp280` | Temperatura + Presión ± Humedad (I²C) |
| `SENSOR_ANALOG=ON` | `sensor_analog` | Cualquier tensión analógica (ADC) |

Si no se necesita ningún sensor, los tres deben estar en `OFF` y `ESP3D_SENSOR_FEATURE` también debe estar en `OFF`.

---

## Personalización

La lógica de conversión específica de placa o de producto reside exclusivamente en:

```
customizations/sensor_analog/customizations.h
```

Este archivo es el **único archivo que se debe editar** para adaptar `sensor_analog` a un sensor nuevo. La versión predeterminada incluye un ejemplo de divisor de tensión lineal:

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

### Fórmulas de conversión habituales

| Tipo de sensor | Cadena de unidad | Fórmula |
|---|---|---|
| Tensión directa (atenuación de 11 dB, ESP32) | `"V"` | `raw * 3.9f / 4095.0f` |
| Tensión directa (atenuación de 11 dB, ESP32-S3) | `"V"` | `raw * 3.1f / 4095.0f` |
| Termistor NTC | `"C"` | Ecuación de Steinhart-Hart aplicada a la tensión derivada |
| Sensor de luz (porcentaje) | `"%"` | `(float)raw * 100.0f / 4095.0f` |
| Paso directo del valor bruto | `"raw"` | `NULL` (sin conversor; int bruto convertido a float) |

> **Nota sobre la memoria:** `sensor_analog_converter` es `static inline` en la cabecera. No añade ninguna sobrecarga en tiempo de ejecución y no requiere RAM adicional tras la inicialización.

---

## Integración con la capa de aplicación

La clase `ESP3DSensor` (`main/modules/sensors/esp3d_sensor.h`) es el único consumidor de `sensor_analog` en la capa de aplicación. Esta:

1. **No llama a** `sensor_analog_configure()` — esa responsabilidad corresponde a `board_init()`.
2. Llama a `sensor_analog_read()` dentro de `ESP3DSensor::doRead()` en cada intervalo de sondeo.
3. Mapea los campos de `sensor_analog_data_t` en `ESP3DSensorData` (`analog_value`, `analog_raw`, `analog_valid`).
4. Llama a `sensor_analog_get_unit()` dentro de `getDataString()` para producir una salida formateada (p. ej., `"3.3[V]"`) compatible con el comando `[ESP210]` y el envío por WebSocket.

```mermaid
graph LR
    SA["sensor_analog_read()<br/>sensor_analog_get_unit()"]
    ES["ESP3DSensor::doRead()<br/>ESP3DSensor::getDataString()"]
    CB["callback esp3d_sensor_cb_t<br/>(actualización de la interfaz, envío por WebSocket, ...)"]
    CMD["Respuesta al comando ESP210<br/>p. ej. '3.3[V]'"]

    SA --> ES
    ES --> CB
    ES --> CMD
```

Para obtener todos los detalles sobre `ESP3DSensor`, su mecanismo de sondeo y la integración con `[ESP210]`, consulte la documentación del módulo **Core Platform & Application Services**.

---

## Relación con `phy_potentiometer`

Ambos controladores usan `adc_oneshot` internamente, pero sirven a propósitos completamente distintos y no deben confundirse:

| Aspecto | `sensor_analog` | `phy_potentiometer` |
|---|---|---|
| **Función** | Sensor de telemetría (monitorización, informes) | Dispositivo de entrada de la interfaz web (selector de velocidad / avance del mando CNC) |
| **Ubicación** | `hardware/common/drivers/sensor_analog/` | `hardware/common/drivers/phy_potentiometer/` |
| **Módulo padre** | `bsp_sensor_analog` (este módulo) | [`bsp_physical_inputs`](bsp_physical_inputs.md) |
| **Filtrado** | Ninguno (lectura oneshot única) | Media móvil de 5 muestras, umbral adaptativo |
| **Calibración** | Ninguna | Esquema de ajuste lineal o de ajuste de curva del ADC |
| **Consumidor de la salida** | `ESP3DSensor` → `[ESP210]` / WebSocket | `potentiometer_read_cb` → LVGL `LV_EVENT_POTENTIOMETER_CHANGED` |
| **Bandera de compilación** | `SENSOR_ANALOG=ON` | `ESP3D_HARDWARE_POTENTIOMETER_FEATURE=1` |
| **Puede coexistir** | Sí, en canales ADC separados | Sí, en canales ADC separados |

---

## Ejemplo de uso

Configuración mínima a nivel de placa (patrón usado en `board_init.c`):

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

## Restricciones y limitaciones

| Restricción | Detalle |
|---|---|
| **Singleton** | Solo un canal ADC por compilación. Una segunda llamada a `sensor_analog_configure()` se acepta silenciosamente (devuelve `ESP_OK`) sin reinicializar — la primera configuración prevalece. |
| **Sin filtrado** | Una única lectura oneshot por llamada a `sensor_analog_read()`. Las señales ruidosas deberían promediarse dentro de la función convertidora o en la capa de aplicación. |
| **ADC_UNIT_2 + Wi-Fi** | `ADC_UNIT_2` no está disponible mientras Wi-Fi está activo en ESP32 (limitación del silicio de hardware). Use `ADC_UNIT_1` en todas las compilaciones con red. |
| **No seguro para ISR** | `adc_oneshot_read()` no debe llamarse desde un contexto de interrupción. Se debe llamar a `sensor_analog_read()` solo desde el contexto de una tarea. |
| **Huella de memoria** | Tres variables estáticas (`_config` ≈ 28 bytes, `_is_initialized`, `_adc_handle`); sin asignaciones en el montículo después de `sensor_analog_configure()`. |
| **Exclusividad del tipo de sensor** | El sistema de compilación exige exactamente un tipo de sensor (`SENSOR_DHT`, `SENSOR_BMP280` o `SENSOR_ANALOG`) por imagen de firmware. |

---

## Módulos relacionados

| Módulo | Relación |
|---|---|
| [`bsp_physical_inputs`](bsp_physical_inputs.md) | Controlador BSP hermano; `phy_potentiometer` usa el mismo periférico ADC para la entrada de la interfaz en lugar de la telemetría. |
| [`bsp_bsp_board_initialization`](bsp_bsp_board_initialization.md) | `board_init()` llama a `sensor_analog_configure()` cuando `ESP3D_SENSOR_ANALOG_FEATURE=1`. |
| [`bsp`](bsp.md) | Módulo BSP padre que agrupa todos los submódulos de controladores de hardware. |
