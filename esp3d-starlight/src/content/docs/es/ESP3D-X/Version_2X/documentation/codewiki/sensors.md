---
title: "Módulo de sensores"
---

# Módulo de sensores

Guard: `ESP3D_SENSOR_FEATURE` (opción de CMake `SENSOR_SERVICE`)

> **Estado: inactivo / no se incluye en ningún producto.** `SENSOR_SERVICE` está totalmente integrado en `cmake/features.cmake` y `cmake/sanity_check.cmake`, y el código en tiempo de ejecución (`main/modules/sensors/`, los ajustes `[ESP210]`, `[ESP400]/[ESP401]`, el registro TXT `sensor` de mDNS) está completo y se puede compilar, pero **ningún `CMakeLists.txt` ni `variants.py` de una placa establece actualmente `SENSOR_SERVICE` en `ON`**. Se trata de un trabajo preparatorio reservado para un futuro puerto de ESP3D-X con hardware de sensores, no de un error ni de una omisión. Nada de esto se aplica a ningún SKU en producción actualmente.

---

## Introducción

El módulo de sensores (`main/modules/sensors/`) ofrece una interfaz unificada para leer datos ambientales de uno de varios controladores de hardware de sensores compilados en el firmware en tiempo de compilación. Un único objeto global `esp3d_sensor` gestiona el sensor seleccionado, se encarga del sondeo periódico, formatea la salida para el comando `[ESP210]` y notifica a los callbacks registrados en cada lectura correcta.

El módulo es una **abstracción de un único controlador, seleccionada en tiempo de compilación**: exactamente un controlador de sensor se compila por compilación, elegido mediante las opciones de CMake `SENSOR_SERVICE` + `SENSOR_DHT` / `SENSOR_BMP280` / `SENSOR_ANALOG` (impuesto en `cmake/sanity_check.cmake:186-201`). Se sitúa dentro del grupo [Almacenamiento y configuración](filesystem.md), junto a los módulos del sistema de archivos, del servicio de actualización y de los archivos de configuración, porque el intervalo de sondeo es un ajuste persistente respaldado por NVS mediante [`ESP3DSettings`](Core_Platform_and_Infrastructure.md).

---

## Descripción general de la arquitectura

```mermaid
graph TD
    A[ESP3DX::begin\nmain/core/esp3d_x.cpp] --> B[esp3d_sensor.begin]
    B --> J[ESP3DSettings - NVS\nesp3d_sensor_interval\npredeterminado 30 000 ms]
    J --> B

    B --> C{SENSOR_TYPE\nOpción de CMake}
    C -->|SENSOR_DHT| D[Controlador DHT One-wire\nhardware/common/drivers/sensor_dht]
    C -->|SENSOR_BMP280| E[Controlador BMP280 / BME280 I²C\nhardware/common/drivers/sensor_bmp280]
    C -->|SENSOR_ANALOG| G[Controlador sensor_analog\nhardware/common/drivers/sensor_analog]

    G --> H[ESP-IDF ADC Oneshot Unit]
    H --> I[sensor_analog_converter_fn_t\ncustomizations/sensor_analog]

    K[Tick del servicio de red\nesp3d_x_network.cpp] --> L[esp3d_sensor.handle]
    L --> M{¿Ha transcurrido el intervalo?}
    M -->|sí| N[doRead\nramificación en tiempo de compilación\nsin despacho en tiempo de ejecución]
    N --> O[ESP3DSensorData]
    O --> P[esp3d_sensor_cb_t callback\ninvocado de forma sincrónica]
    O --> Q[getDataString\np. ej. 24.5C 65.2%]
    P --> R[Acción definida por quien llama\np. ej. publicar en esp3d_values\no WebSocket]
    Q --> T[Gestor de comandos ESP210\ntipo + intervalo + lectura]
```

---

## Diagrama de componentes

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

    ESP3DSensor *-- ESP3DSensorData : posee (miembro por valor)
    ESP3DSensor ..> sensor_analog_config_t : preconfigurado por el BSP antes de begin
    ESP3DSensor ..> sensor_analog_data_t : producido por el controlador en cada lectura
```

---

## Componentes principales

### `ESP3DSensorData` — Estructura unificada de lectura

**Archivo:** `main/modules/sensors/esp3d_sensor.h`

Una estructura plana que representa una lectura completa de un sensor. Todos los campos están siempre presentes, independientemente de qué controlador esté compilado. Los campos que no genera el controlador activo permanecen en `0.0f / 0` con su indicador `_valid` establecido en `false`.

| Campo | Tipo | Descripción |
|---|---|---|
| `valid` | `bool` | `true` si la lectura más reciente fue correcta en general |
| `temperature` | `float` | Temperatura en °C |
| `temperature_valid` | `bool` | `true` para DHT11, DHT22, BMP280, BME280 |
| `humidity` | `float` | Humedad relativa en % |
| `humidity_valid` | `bool` | `true` para DHT11, DHT22, BME280 |
| `pressure` | `float` | Presión atmosférica (unidad definida por el controlador) |
| `pressure_valid` | `bool` | `true` para BMP280, BME280 |
| `analog_value` | `float` | Lectura analógica convertida (p. ej., voltaje en V) |
| `analog_valid` | `bool` | `true` para el controlador ANALOG |
| `analog_raw` | `int` | Valor ADC sin procesar de 12 bits (solo controlador ANALOG) |

---

### `ESP3DSensor` — Gestor de sensores

**Archivo:** `main/modules/sensors/esp3d_sensor.h` / `esp3d_sensor.cpp`

La clase de gestión central. Se declara una única instancia global `esp3d_sensor` al final de la cabecera. La clase es `final` y no se puede copiar. Normaliza los resultados de cualquier controlador compilado en la estructura común `ESP3DSensorData` — el consumidor nunca necesita saber qué controlador se compiló.

#### Ciclo de vida

```mermaid
stateDiagram-v2
    [*] --> Uninitialized
    Uninitialized --> Started : begin()\nlee el intervalo de NVS\ndriver preconfigurado por board_init
    Started --> Started : handle()\ndoRead periódico + callback si ha transcurrido el intervalo
    Started --> Started : readNow()\nlectura inmediata que omite el temporizador de intervalo
    Started --> Uninitialized : end()
```

#### Referencia de métodos

| Método | Descripción |
|---|---|
| `begin()` | Lee el intervalo de lectura de `ESP3DSettings` (clave NVS `esp3d_sensor_interval`, valor predeterminado 30 000 ms). El controlador de bajo nivel **debe** estar ya configurado por `board_init`. Devuelve `true` en caso de éxito. |
| `end()` | Detiene la lectura y restablece el estado interno. |
| `handle()` | Lectura no bloqueante, condicionada por el intervalo. Se llama desde el tick del servicio de red. Llama a `doRead()` si ha transcurrido el intervalo y después dispara el callback de forma sincrónica. |
| `readNow()` | Dispara una lectura inmediata fuera del esquema normal de intervalos. Devuelve `true` en caso de éxito. |
| `getData()` | Devuelve una referencia `const` al último `ESP3DSensorData` almacenado en caché. |
| `getDataString()` | Da formato a los datos como una cadena compatible con ESP210 (p. ej. `"24.5[C] 65.2[%]"`). Devuelve un puntero a un búfer estático interno de 128 bytes, válido hasta la siguiente llamada. |
| `setCallback(cb, ctx)` | Registra un callback que se invoca después de cada lectura correcta. Pase `nullptr` para desregistrarlo. |
| `setInterval(ms)` | Cambia el intervalo de lectura en tiempo de ejecución. `0` desactiva la lectura automática (use `readNow()` manualmente). |
| `getModelString()` | **Estático.** Ramificado en tiempo de compilación. Devuelve `"DHT11"`, `"DHT22"`, `"BMP280"`, `"BME280"` o `"ANALOG"`. |
| `started()` | Devuelve `true` si está activo. |
| `interval()` | Devuelve el intervalo de lectura actual en milisegundos. |

---

### `esp3d_sensor_cb_t` — Tipo de callback de datos

```c
typedef void (*esp3d_sensor_cb_t)(const ESP3DSensorData &data, void *user_ctx);
```

Se invoca **de forma sincrónica** desde el mismo contexto de ejecución que `handle()` o `readNow()`; sin la indirección de un observador ni de una suscripción. El módulo de sensor no proporciona por sí mismo la integración con `ESP3DValuesIndex`; ese cableado debe añadirlo quien llama si se necesita mostrarlo en la interfaz (consulte [Integración con ESP3DValues](#integración-con-esp3dvaluesindex--esp3d_values) más abajo).

> ⚠️ **Restricción de LVGL:** Si el callback modifica objetos de LVGL, debe llamarse desde el Core 1 (la tarea de LVGL). Utilice detección de cambios antes de actualizar los widgets para evitar redibujados innecesarios.

---

## Tipos de sensor admitidos

```mermaid
graph LR
    OPT[SENSOR_TYPE\nOpción de CMake] --> D1[SENSOR_DHT\nDHT11 / DHT22\none-wire]
    OPT --> D2[SENSOR_BMP280\nBMP280 / BME280\nI²C]
    OPT --> D3[SENSOR_ANALOG\nADC oneshot\n+ conversor de usuario]
    D3 --> C1[sensor_analog_configure\nhardware/common/drivers/sensor_analog]
    D3 --> C2[sensor_analog_deinit]
    D3 --> C3[sensor_analog_converter_fn_t\ncustomizations/sensor_analog]
```

En cada compilación se compila **exactamente un** driver. `SENSOR_SERVICE` requiere seleccionar exactamente uno de `SENSOR_DHT`, `SENSOR_BMP280` o `SENSOR_ANALOG`; se comprueba en `cmake/sanity_check.cmake:186-201`.

| Indicador de CMake | Definición de funcionalidad | Ruta del driver | Datos rellenados |
|---|---|---|---|
| `SENSOR_DHT` | `ESP3D_SENSOR_DHT_FEATURE` | `hardware/common/drivers/sensor_dht/` | `temperature`, `humidity` |
| `SENSOR_BMP280` | `ESP3D_SENSOR_BMP280_FEATURE` | `hardware/common/drivers/sensor_bmp280/` | `temperature`, `pressure`, `humidity` (solo BME280) |
| `SENSOR_ANALOG` | `ESP3D_SENSOR_ANALOG_FEATURE` | `hardware/common/drivers/sensor_analog/` | `analog_value`, `analog_raw` |

### Driver DHT (`sensor_dht`)

Protocolo one-wire implementado por software (bit-banging) sobre un único GPIO (`sensor_dht_config_t::data_pin`). Requiere una resistencia de pull-up externa de 4.7 kΩ–10 kΩ. `sensor_dht_read()` es **bloqueante (~4–5 ms)** y utiliza una sección crítica de FreeRTOS (`portMUX`) para la lectura de bits sensible al tiempo.

> **Intervalo mínimo de lectura:** 1 s para DHT11, 2 s para DHT22. Un sondeo más rápido devuelve datos obsoletos o errores de lectura.

### Driver BMP280 / BME280 (`sensor_bmp280`)

Sensor I²C. `sensor_bmp280_configure()` sondea el bus, lee el ID del chip para detectar automáticamente si se trata de un BMP280 o de un BME280 y carga los datos de calibración. **Requiere que el bus I²C esté inicializado** (por ejemplo, mediante `bus_i2c_init()`) antes de llamarlo. La humedad solo se rellena en el caso del BME280; `ESP3DSensorData::humidity_valid` sigue siendo `false` en un BMP280 normal.

### Driver analógico (`sensor_analog`)

Lectura oneshot del ADC mediante `esp_adc/adc_oneshot.h` de ESP-IDF. Permite configurar la unidad, el canal, la atenuación y la anchura de bits. Un puntero a función opcional `sensor_analog_converter_fn_t` convierte el entero ADC sin procesar en una unidad física. El campo `unit` de `sensor_analog_config_t` es una cadena de texto para mostrar que se utiliza en `getDataString()`.

Para conocer la API completa del driver analógico, consulte [analog_sensor.md](analog_sensor.md).

#### `sensor_analog_config_t`

| Campo | Tipo | Descripción |
|---|---|---|
| `adc_unit` | `adc_unit_t` | `ADC_UNIT_1` o `ADC_UNIT_2` |
| `adc_channel` | `adc_channel_t` | Canal del ADC conectado al pin del sensor |
| `adc_atten` | `adc_atten_t` | Atenuación de la entrada (afecta al rango de tensión medible) |
| `adc_bitwidth` | `adc_bitwidth_t` | Resolución del ADC (normalmente de 12 bits en ESP32-S3) |
| `converter` | `sensor_analog_converter_fn_t` | `int sin procesar → float`. Pase `NULL` para obtener el valor sin procesar directamente. |
| `unit` | `const char*` | Etiqueta de unidad mostrada, p. ej. `"V"`, `"C"`, `"%"` |

#### Convertidor predeterminado (`customizations/sensor_analog/customizations.h`)

```c
static inline float sensor_analog_converter(int raw_value) {
    return (float)raw_value * 3.9f / 4095.0f;
}
```

Convierte el rango del ADC de 12 bits (0–4095) en 0–3.9 V. Sustitúyalo por una función específica de la placa para convertir a temperatura, porcentaje o a cualquier otra unidad.

---

## Flujo de datos

```mermaid
flowchart TD
    A[Pin de hardware\nADC / One-wire / I²C] --> B[Controlador de bajo nivel\nsensor_analog / sensor_dht / sensor_bmp280]
    B --> C[Estructura de datos del controlador\np. ej. sensor_analog_data_t]
    C --> D[ESP3DSensor::doRead\nramificación en tiempo de compilación\nsin despacho en tiempo de ejecución\nmapea a ESP3DSensorData]
    D --> E[ESP3DSensorData\nen caché en el miembro _data]
    E --> F[getData\nreferencia constante a la estructura en caché]
    E --> G[getDataString\nbúfer estático de 128 bytes\np. ej. 24.5C 65.2% o 1.23V]
    E --> H[Callback esp3d_sensor_cb_t\nse invoca de forma síncrona en cada lectura]
    G --> I[Manejador de comandos ESP210\ntipo + intervalo + lectura\ntexto sin formato o JSON]
    I --> J[Transporte activo\nSerial / BT / USB / WiFi]
    H --> K[Acción definida por el llamador\np. ej. esp3d_values.set_value\no envío por WebSocket]
```

---

## Secuencia de inicialización y sondeo

```mermaid
sequenceDiagram
    participant Boot as ESP3DX::begin
    participant BSP as board_init (BSP)
    participant Drv as Controlador de bajo nivel
    participant Mgr as ESP3DSensor
    participant NVS as ESP3DSettings (NVS)
    participant Tick as Tick de red\nesp3d_x_network.cpp

    BSP->>Drv: sensor_*_configure(&config)
    Note over Drv: ADC / I²C / GPIO inicializados\ndriver listo para lecturas

    Boot->>Mgr: esp3d_sensor.begin()
    Mgr->>NVS: readUint32(esp3d_sensor_interval)
    NVS-->>Mgr: _interval ms (predeterminado 30 000)
    Mgr-->>Boot: true (_started = true)

    loop En cada tick del servicio de red
        Tick->>Mgr: esp3d_sensor.handle()
        Mgr->>Mgr: elapsed >= _interval?
        alt sí
            Mgr->>Drv: doRead() - llamada de lectura del controlador
            Drv-->>Mgr: estructura de datos del controlador
            Mgr->>Mgr: rellenar ESP3DSensorData
            Mgr->>Mgr: invocar _callback(_data, _callbackCtx)
        else no
            Mgr->>Mgr: no-op
        end
    end
```

---

## Integración con `ESP3DValuesIndex` / `esp3d_values`

**Ninguna de forma predeterminada.** A diferencia de la mayoría de los demás subsistemas (estado de WiFi, estado de la conexión, etc.), el módulo de sensores **no** registra un observable `ESP3DValuesIndex`. No existe ninguna entrada `sensor_*` en el sistema de valores, y actualmente ninguna pantalla de la interfaz ni widget de LVGL se suscribe a los datos de los sensores.

Los datos de los sensores se exponen actualmente solo mediante comandos ESP y mDNS:

| Punto de exposición | Detalle |
|---|---|
| `[ESP210]` | Obtener/establecer el intervalo de sondeo (solo el administrador puede establecerlo); devuelve el tipo + el intervalo + el valor actual formateado como texto sin formato o JSON (`main/core/commands/esp210.cpp:32`) |
| `[ESP400]` | Lista `esp3d_sensor_interval` entre los ajustes generales (`esp400.cpp:549`) |
| `[ESP401]` | Escritura genérica de ajustes; al escribir `esp3d_sensor_interval` también llama en caliente a `esp3d_sensor.setInterval(value32)` (`esp401.cpp:229-230`) |
| `[ESP420]` | Incluye la lectura actual del sensor (o `"OFF"` si no se ha iniciado) en el volcado de información del dispositivo (`esp420.cpp:868`) |
| Registro TXT `sensor` de mDNS | Anuncia el nombre del modelo compilado — consulte [Red y servicios web](Network_and_Web_Services.md) |

Cualquier integración futura en la interfaz (por ejemplo, un mosaico en la pantalla de estado) requeriría añadir una nueva entrada `ESP3DValuesIndex` y enviar datos de callback a `esp3d_values`; esa parte de la infraestructura no existe hoy. Consulte [values.md](values.md) para conocer la API del sistema de observables.

---

## Configuración de la compilación

```mermaid
flowchart LR
    A[placa CMakeLists.txt\nSENSOR_SERVICE=ON\nSENSOR_ANALOG=ON] --> B[cmake/features.cmake\nmapeo de define]
    B --> C[ESP3D_SENSOR_FEATURE\nESP3D_SENSOR_ANALOG_FEATURE]
    C --> D[sensor_analog.c compilado\nhardware/common/drivers/sensor_analog]
    C --> E[customizations/sensor_analog/customizations.h\nincluido para la función del conversor]
    C --> F[main/modules/sensors/ incluido\nmain/CMakeLists.txt]
    C --> G[ESP3DSensor::doRead\nusa la rama sensor_analog_read]
    H[cmake/sanity_check.cmake\nlíneas 186-201] -->|exigir exactamente un tipo| C
```

| Bandera de CMake | Debe estar activada junto a `SENSOR_SERVICE` | Controlador compilado |
|---|---|---|
| `SENSOR_DHT` | Sí | DHT11/DHT22 one-wire |
| `SENSOR_BMP280` | Sí | BMP280/BME280 I²C |
| `SENSOR_ANALOG` | Sí | ADC oneshot + conversor de usuario |
| _(ninguna establecida)_ | — | Rechazado por `cmake/sanity_check.cmake` |

---

## Restricciones de memoria del ESP32

El módulo de sensor sigue las reglas de restricción de memoria del proyecto:

- **Sin asignación dinámica** en `handle()` o `doRead()` — todos los búferes son fijos.
- `_dataString[128]` es un búfer de miembro de tamaño estático para `getDataString()`.
- `ESP3DSensorData` es un miembro por valor dentro de `ESP3DSensor` (vive en `.bss`, sin heap).
- El callback es un único puntero a función — sin asignación en el heap para las listas de suscriptores.
- `sensor_analog_config_t` se copia en un almacenamiento estático interno del controlador durante `sensor_analog_configure()` — sin asignación en tiempo de ejecución después de la inicialización.

---

## Archivos clave

| Archivo | Función |
|---|---|
| `main/modules/sensors/esp3d_sensor.h` / `.cpp` | Fachada `ESP3DSensor` — `begin()`/`handle()`/`readNow()`/`getDataString()` |
| `hardware/common/drivers/sensor_dht/sensor_dht.{h,c,config.h}` | Controlador one-wire DHT11/DHT22 |
| `hardware/common/drivers/sensor_bmp280/sensor_bmp280.{h,c,config.h}` | Controlador I²C BMP280/BME280 |
| `hardware/common/drivers/sensor_analog/sensor_analog.{h,c,config.h}` | Controlador ADC oneshot |
| `customizations/sensor_analog/customizations.h` | Conversor predeterminado de ADC → voltaje (`raw * 3.9 / 4095`) |
| `main/core/commands/esp210.cpp` | `[ESP210]` — obtener/establecer el intervalo, obtener la lectura actual |
| `main/core/commands/esp400.cpp` / `esp401.cpp` | Integración genérica de lista/escritura de ajustes |
| `main/core/commands/esp420.cpp` | `[ESP420]` volcado de información del dispositivo |
| `main/core/esp3d_x.cpp:149-155` | `esp3d_sensor.begin()` al arrancar |
| `main/modules/network/esp3d_x_network.cpp:107-109` | Ciclo de sondeo de `esp3d_sensor.handle()` |
| `main/core/includes/esp3d_settings_defs.inc:711-724` | Ajuste NVS `esp3d_sensor_interval` (valor predeterminado 30 000 ms) |
| `cmake/features.cmake` | Mapeo de bandera de función → define |
| `cmake/sanity_check.cmake:186-201` | Aplicación de la regla «Exactamente un tipo de sensor» |

---

## Documentación relacionada

| Documento | Relevancia |
|---|---|
| [analog_sensor.md](analog_sensor.md) | API completa del controlador `sensor_analog` (configuración del ADC, desinicialización, estructura de datos) |
| [Hardware_Peripheral_Drivers.md](Hardware_Peripheral_Drivers.md) | Todos los controladores de hardware: pantalla, táctil, expandidores de E/S, entradas físicas |
| [Core_Platform_&_Infrastructure.md](Core_Platform_and_Infrastructure.md) | `ESP3DSettings` (NVS), sistema observable `ESP3DValues` |
| [values.md](values.md) | API de `ESP3DValues`: necesaria si se añade una integración futura con la interfaz |
| [filesystem.md](filesystem.md) | Módulo hermano en el grupo Almacenamiento y configuración |
| [update_service.md](update_service.md) | Módulo hermano en el grupo Almacenamiento y configuración |
| [Network_&_Web_Services.md](Network_and_Web_Services.md) | Registro TXT `sensor` de mDNS, transportes de comunicación |
| [bsp_board_initialization.md](bsp_board_initialization.md) | `board_init()` del BSP — preconfiguración del controlador de sensor por placa |


## Documentos de diseño (repositorio)

- [sensors](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/sensors.md)
