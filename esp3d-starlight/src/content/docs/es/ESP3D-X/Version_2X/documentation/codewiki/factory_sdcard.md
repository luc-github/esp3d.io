---
title: "Módulo de tarjeta SD de fábrica (`factory_sdcard`)"
---

# Módulo de tarjeta SD de fábrica (`factory_sdcard`)

El módulo `factory_sdcard` proporciona las operaciones de montaje y desmontaje de la tarjeta SD para la Aplicación de fábrica. Es la única capa de acceso al almacenamiento que se utiliza durante las actualizaciones de firmware en modo de fábrica: la app de fábrica monta la tarjeta, lee de ella los archivos binarios (firmware, recursos de la interfaz de usuario), los graba en las particiones correspondientes y, después, la desmonta al terminar.

Todas las placas compatibles incluyen su propio `sdcard.c`, pero todas las implementaciones son **funcionalmente idénticas**: acceso basado en SPI mediante `esp_vfs_fat` de ESP-IDF, con los números de pin específicos de cada placa inyectados a través de `hw_config.h`.

---

## Tabla de contenidos

1. [Descripción general de la arquitectura](#descripción-general-de-la-arquitectura)
2. [Posición del módulo en la app de fábrica](#posición-del-módulo-en-la-aplicación-de-fábrica)
3. [Placas compatibles](#placas-compatibles)
4. [API pública](#api-pública)
5. [Estado interno](#estado-interno)
6. [Flujo del proceso de montaje](#flujo-del-proceso-de-montaje)
7. [Diseño del uso compartido del bus SPI](#diseño-de-uso-compartido-del-bus-spi)
8. [Referencia de configuración (`hw_config.h`)](#referencia-de-configuración-hw_configh)
9. [Registro](#registro)
10. [Dependencias](#dependencias)
11. [Módulos relacionados](#módulos-relacionados)

---

## Descripción general de la arquitectura

```mermaid
graph TD
    subgraph "Aplicación de fábrica"
        FM[factory_core / main.c<br/>app_main]
        FUA[factory_update_actions<br/>action_sd_update<br/>action_sd_update_res<br/>probe_sd_files]
        FSD[factory_sdcard<br/>sdcard_mount / sdcard_unmount]
        FGX[factory_graphics<br/>gfx_*]
    end

    subgraph "Pila ESP-IDF"
        SDSPI[driver/sdspi_host<br/>SDSPI_HOST_DEFAULT]
        SPIBUS[driver/spi_common<br/>spi_bus_initialize]
        VFSFAT[esp_vfs_fat<br/>esp_vfs_fat_sdspi_mount<br/>esp_vfs_fat_sdcard_unmount]
        SDMMC[sdmmc_cmd<br/>sdmmc_card_t]
    end

    subgraph "Hardware"
        SPI_HW[Bus SPI<br/>MOSI / MISO / CLK]
        CS[Pin CS]
        SD_CARD[Tarjeta SD<br/>Sistema de archivos FAT]
    end

    FM --> FUA
    FUA -->|sdcard_mount / sdcard_unmount| FSD
    FUA -->|draw_progress / draw_result| FGX
    FSD --> VFSFAT
    FSD --> SDSPI
    FSD --> SPIBUS
    FSD --> SDMMC
    VFSFAT --> SPI_HW
    SDSPI --> CS
    SPI_HW --> SD_CARD
```

---

## Posición del módulo en la aplicación de fábrica

La aplicación de fábrica se ejecuta como una aplicación independiente de ESP-IDF (separada del firmware principal del mando CNC). `factory_sdcard` se sitúa en la base de la pila de llamadas de almacenamiento: no tiene conocimiento de qué archivos se leen; esa responsabilidad pertenece a [`factory_update_actions`](factory_app.md).

```mermaid
graph LR
    A[app_main] --> B[factory_menu_system]
    B --> C[factory_input_dispatch]
    C --> D[factory_update_actions]
    D -->|"sdcard_mount()"| E[factory_sdcard]
    D -->|"action_sd_update / probe_sd_files"| F[Grabar particiones mediante esp_ota_*]
    D -->|"sdcard_unmount()"| E
    E -->|"SD_MOUNT_POINT p. ej. /sdcard"| F
```

`factory_update_actions` llama a `factory_sdcard` para tres operaciones:

| Función que llama | Llamada a `factory_sdcard` |
|---|---|
| `probe_sd_files` | `sdcard_mount()` → escanear archivos → `sdcard_unmount()` |
| `action_sd_update` | `sdcard_mount()` → transmitir el binario de firmware → `sdcard_unmount()` |
| `action_sd_update_res` | `sdcard_mount()` → transmitir el binario de recursos → `sdcard_unmount()` |

---

## Placas compatibles

Todas las placas enumeradas a continuación utilizan la misma implementación de `sdcard_mount` / `sdcard_unmount`. Las asignaciones de pines son distintas y se controlan completamente mediante el `hw_config.h` de cada placa.

| Placa | Ruta del archivo |
|---|---|
| `esp32_2432s028r` | `boards/esp32_2432s028r/Factory/main/sdcard.c` |
| `esp32_3248s035c` | `boards/esp32_3248s035c/Factory/main/sdcard.c` |
| `esp32_3248s035r` | `boards/esp32_3248s035r/Factory/main/sdcard.c` |
| `esp32s3_4827s043c` | `boards/esp32s3_4827s043c/Factory/main/sdcard.c` |
| `esp32s3_8048_touch_lcd_7` | `boards/esp32s3_8048_touch_lcd_7/Factory/main/sdcard.c` |
| `esp32s3_8048s043c` | `boards/esp32s3_8048s043c/Factory/main/sdcard.c` |
| `esp32s3_8048s050c` | `boards/esp32s3_8048s050c/Factory/main/sdcard.c` |
| `esp32s3_8048s070c` | `boards/esp32s3_8048s070c/Factory/main/sdcard.c` |
| `esp32s3_bzm_tft35_gt911` | `boards/esp32s3_bzm_tft35_gt911/Factory/main/sdcard.c` |
| `esp32s3_hmi43v3` | `boards/esp32s3_hmi43v3/Factory/main/sdcard.c` |
| `esp32s3_zx3d50ce02s_usrc_4832` | `boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/main/sdcard.c` |
| `pibot_pendant_v1_0` | `boards/pibot_pendant_v1_0/Factory/main/sdcard.c` |

---

## API pública

### `sdcard_mount()`

```c
esp_err_t sdcard_mount(void);
```

Monta la tarjeta SD sobre el VFS FAT en `SD_MOUNT_POINT`.

**Comportamiento:**
- **Idempotente**: devuelve `ESP_OK` inmediatamente si la tarjeta ya está montada (`card != NULL`).
- Inicializa el bus SPI solo en la primera llamada (protegido por `spi_bus_inited`).
- Monta usando `esp_vfs_fat_sdspi_mount()` con `format_if_mount_failed = false`: la tarjeta **nunca se vuelve a formatear** por parte de la aplicación de fábrica.
- Habilita la comprobación del estado del disco (`disk_status_check_enable = true`).
- Permite hasta 4 archivos abiertos simultáneamente.
- Imprime la información de la tarjeta en stdout cuando `FACTORY_LOG_LEVEL` es distinto de cero.

**Devuelve:**

| Valor | Significado |
|---|---|
| `ESP_OK` | Tarjeta montada correctamente (o ya estaba montada) |
| `ESP_ERR_*` (from `spi_bus_initialize`) | Falló la inicialización del bus SPI |
| `ESP_ERR_*` (from `esp_vfs_fat_sdspi_mount`) | Falló el montaje (tarjeta ausente, error de formato, etc.) |

Quien llama puede invocar `sdcard_mount()` varias veces de forma segura: las llamadas duplicadas no tienen efecto.

---

### `sdcard_unmount()`

```c
void sdcard_unmount(void);
```

Desmonta la tarjeta SD del VFS. El periférico del bus SPI se deja **inicializado** de forma intencionada después del desmontaje (consulte [Diseño de uso compartido del bus SPI](#diseño-de-uso-compartido-del-bus-spi)).

**Comportamiento:**
- No hace nada si `card == NULL` (no está montada actualmente).
- Llama a `esp_vfs_fat_sdcard_unmount(SD_MOUNT_POINT, card)`.
- Restablece `card` a `NULL`.
- **No** llama a `spi_bus_free()`.

---

## Estado interno

El módulo utiliza dos variables estáticas de ámbito de archivo, lo que hace que la implementación no sea reentrante (aceptable — la aplicación de fábrica es de tarea única):

```c
static sdmmc_card_t *card = NULL;    // NULL = not mounted
static bool spi_bus_inited = false;  // true once spi_bus_initialize() succeeds
```

```mermaid
stateDiagram-v2
    [*] --> Unmounted : encendido

    Unmounted --> BusInit : sdcard_mount()\n[spi_bus_inited == false]
    BusInit --> Mounted : esp_vfs_fat_sdspi_mount() OK
    BusInit --> Unmounted : spi_bus_initialize() FAIL

    Unmounted --> Mounted : sdcard_mount()\n[spi_bus_inited == true]
    Mounted --> Mounted : sdcard_mount()\n[card != NULL - no-op]
    Mounted --> Unmounted : sdcard_unmount()
    Unmounted --> Unmounted : sdcard_unmount()\n[card == NULL - no-op]

    note right of Mounted
        spi_bus_inited permanece en true
        incluso después de desmontar
    end note
```

---

## Flujo del proceso de montaje

```mermaid
flowchart TD
    A([Se llamó a sdcard_mount]) --> B{card != NULL?}
    B -- Sí --> C([return ESP_OK\nya montado])
    B -- No --> D{spi_bus_inited?}

    D -- No --> E["spi_bus_initialize(SD_SPI_HOST, bus_cfg, SPI_DMA_CH_AUTO)"]
    E --> F{ret == ESP_OK?}
    F -- No --> G([return ret\nfalló la init de SPI])
    F -- Sí --> H[spi_bus_inited = true]

    D -- Sí --> I
    H --> I["esp_vfs_fat_sdspi_mount(SD_MOUNT_POINT, &host, &slot_config, &mount_config, &card)"]

    I --> J{ret == ESP_OK?}
    J -- No --> K([return ret\nFallo al montar])
    J -- Sí --> L{FACTORY_LOG_LEVEL != 0?}
    L -- Sí --> M[sdmmc_card_print_info stdout]
    L -- No --> N
    M --> N([return ESP_OK])
```

---

## Diseño de uso compartido del bus SPI

Muchas placas comparten el mismo bus SPI entre el controlador de la pantalla TFT y la tarjeta SD. La aplicación de fábrica inicializa la pantalla antes de acceder nunca a la tarjeta SD.

**Restricción clave**: llamar a `spi_bus_free()` después de desmontar la tarjeta SD destruiría el bus SPI compartido, lo que provocaría que el controlador de la pantalla funcionara mal en cualquier redibujado posterior (barras de progreso, pantallas de resultados, etc.).

**Solución**: `sdcard_unmount()` nunca llama a `spi_bus_free()`. El indicador `spi_bus_inited` garantiza que el bus se inicialice una sola vez por ciclo de alimentación. El bus permanece activo durante toda la vida útil de la aplicación de fábrica.

```mermaid
sequenceDiagram
    participant App as Aplicación de fábrica (main)
    participant LCD as Controlador LCD (SPI)
    participant SDCard as factory_sdcard
    participant SPI as Hardware del bus SPI

    App->>LCD: lcd_init() - adquiere el bus SPI
    App->>SDCard: sdcard_mount()
    SDCard->>SPI: spi_bus_initialize() [solo en la primera llamada]
    SDCard-->>App: ESP_OK

    App->>SDCard: [lee los archivos de firmware mediante FAT VFS]
    App->>SDCard: sdcard_unmount()
    Note over SDCard,SPI: spi_bus_free() no se llama intencionadamente
    SDCard-->>App: hecho

    App->>LCD: draw_progress(), draw_result()
    Note over LCD,SPI: El LCD sigue funcionando - el bus está intacto
```

> **Nota**: Este diseño es específico del contexto de la aplicación de fábrica. El firmware principal del mando CNC gestiona el uso compartido de la tarjeta SD mediante un mecanismo de arbitraje diferente: consulte [`shared_sd_mechanism_V2.md`](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md).

---

## Referencia de configuración (`hw_config.h`)

Cada placa proporciona un `hw_config.h` que define las constantes que consume `sdcard.c`. Todos los símbolos siguientes deben estar presentes:

| Símbolo | Tipo | Descripción |
|---|---|---|
| `SD_MOSI` | `int` / `gpio_num_t` | Número de GPIO SPI MOSI |
| `SD_MISO` | `int` / `gpio_num_t` | Número de GPIO SPI MISO |
| `SD_CLK` | `int` / `gpio_num_t` | Número de GPIO del reloj SPI |
| `SD_CS` | `int` / `gpio_num_t` | Número de GPIO de selección de chip de la tarjeta SD |
| `SD_SPI_HOST` | `spi_host_device_t` | Periférico SPI (p. ej., `SPI2_HOST`, `SPI3_HOST`) |
| `SD_FREQ_KHZ` | `int` | Frecuencia máxima del reloj SPI en kHz (p. ej., `4000`) |
| `SD_MOUNT_POINT` | `const char *` | Cadena con la ruta de montaje del VFS (p. ej., `"/sdcard"`) |

Estas son las **únicas** diferencias específicas de la placa: el cuerpo de `sdcard.c` es totalmente independiente de la placa.

---

## Registro

| Macro / llamada | Activa cuando | Propósito |
|---|---|---|
| `FACTORY_LOGD(TAG, ...)` | `FACTORY_LOG_LEVEL != 0` | Mensajes de depuración: intento de montaje, éxito, confirmación de desmontaje. Silenciados en las compilaciones de producción mediante `factory_log_silence_sd_stack`. |
| `ESP_LOGE(TAG, ...)` | Siempre | Error grave: fallo en la inicialización del bus SPI, siempre visible independientemente de `FACTORY_LOG_LEVEL`. |
| `ESP_LOGW(TAG, ...)` | Siempre | Advertencia: fallo de montaje (tarjeta ausente, error del sistema de archivos, etc.). |
| `sdmmc_card_print_info(stdout, card)` | `#if FACTORY_LOG_LEVEL` | Imprime la capacidad de la tarjeta, la clase de velocidad y el CID tras un montaje correcto. |

Consulte [`factory_logging`](factory_app.md) para ver cómo se definen `FACTORY_LOGD` y `factory_log_silence_sd_stack` y cómo suprimen la salida detallada de la pila SD de ESP-IDF durante el funcionamiento normal de la aplicación de fábrica.

---

## Dependencias

```mermaid
graph LR
    subgraph "factory_sdcard"
        SC["sdcard.c<br/>sdcard_mount()<br/>sdcard_unmount()"]
    end

    subgraph "ESP-IDF"
        VF["esp_vfs_fat<br/>esp_vfs_fat_sdspi_mount<br/>esp_vfs_fat_sdcard_unmount"]
        SH["driver/sdspi_host<br/>sdspi_device_config_t<br/>SDSPI_HOST_DEFAULT"]
        SB["driver/spi_common<br/>spi_bus_initialize<br/>spi_bus_config_t"]
        SM["sdmmc_cmd<br/>sdmmc_card_t<br/>sdmmc_card_print_info"]
        EL["esp_log<br/>ESP_LOGE / ESP_LOGW"]
    end

    subgraph "Capa de placa"
        HW["hw_config.h<br/>SD_MOSI, SD_MISO, SD_CLK<br/>SD_CS, SD_SPI_HOST<br/>SD_FREQ_KHZ, SD_MOUNT_POINT"]
    end

    subgraph "Aplicación de fábrica"
        FL["factory_log.h<br/>FACTORY_LOGD<br/>FACTORY_LOG_LEVEL"]
    end

    SC --> VF
    SC --> SH
    SC --> SB
    SC --> SM
    SC --> EL
    SC --> HW
    SC --> FL
```

**API de ESP-IDF utilizadas:**

| API | Cabecera | Propósito |
|---|---|---|
| `spi_bus_initialize()` | `driver/spi_common.h` | Inicializar el periférico del bus SPI (una vez por ciclo de alimentación) |
| `SDSPI_DEVICE_CONFIG_DEFAULT()` | `driver/sdspi_host.h` | Inicializar la configuración del slot SD SPI a los valores predeterminados seguros |
| `SDSPI_HOST_DEFAULT()` | `driver/sdspi_host.h` | Inicializar la configuración del host SDSPI a los valores predeterminados seguros |
| `esp_vfs_fat_sdspi_mount()` | `esp_vfs_fat.h` | Montar el sistema de archivos FAT sobre SPI en el VFS |
| `esp_vfs_fat_sdcard_unmount()` | `esp_vfs_fat.h` | Desmontar el sistema de archivos FAT del VFS de forma controlada |
| `sdmmc_card_print_info()` | `sdmmc_cmd.h` | Imprimir la información de la tarjeta en stdout (solo compilaciones de depuración) |

## Módulos relacionados

| Módulo | Relación |
|---|---|
| [`factory_update_actions`](factory_app.md) | **Llamador principal** — envuelve cada operación de grabación basada en SD con `sdcard_mount()` / `sdcard_unmount()` |
| [`factory_logging`](factory_app.md) | Proporciona la macro `FACTORY_LOGD` y `factory_log_silence_sd_stack` que se utilizan dentro de `sdcard.c` |
| [`factory_lcd_drivers`](factory_app.md) | Comparte el bus SPI en muchas placas — la razón por la que `spi_bus_free()` nunca se llama al desmontar |
| [`factory_core`](factory_app.md) | Punto de entrada de nivel superior de la app factory; dirige el ciclo de vida completo de montaje → grabación → desmontaje |
| [`bsp_bus_drivers`](Hardware_Peripheral_Drivers.md) | Abstracción del bus SPI/I2C del firmware principal — **no utilizada** por la app factory; la app factory gestiona el SPI directamente |
| [`filesystem` (firmware principal)](Core_Platform_and_Infrastructure.md) | Abstracción SD del firmware principal (`esp3d_sd.h`, `esp_sd_spi.cpp`) — ruta de código y ciclo de vida diferentes; consulte [`shared_sd_mechanism_V2.md`](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md) para conocer los detalles de coexistencia |
