---
title: "Módulo Factory Logging"
---

# Módulo Factory Logging

El módulo `factory_logging` proporciona un mecanismo de registro de depuración mínimo y autónomo para la aplicación Factory. Define una macro de registro condicionada en tiempo de compilación (`FACTORY_LOGD`) y un auxiliar en tiempo de ejecución (`factory_log_silence_sd_stack`) que suprime la salida detallada del controlador SD/FAT. En conjunto, estas dos primitivas mantienen limpia la salida UART en producción y, al mismo tiempo, permiten una salida de depuración específica durante el desarrollo, sin ninguna dependencia de la infraestructura `esp3d_log` del firmware principal.

---

## Descripción general de la arquitectura

```mermaid
graph TD
    A["Factory/CMakeLists.txt<br/>ENABLE_FACTORY_DEBUG_LOG"] -->|define| B["FACTORY_LOG_LEVEL<br/>0 o 1"]

    B -->|"0 - valor predeterminado de producción"| C["FACTORY_LOGD<br/>→ no-op do{}while(0)"]
    B -->|"1 - compilación de depuración"| D["FACTORY_LOGD<br/>→ ESP_LOGI"]

    E["sdkconfig.prod_log<br/>superposición en tiempo de compilación"] -->|"límite estricto de registro<br/>antes de app_main"| F["registros de arranque de ESP-IDF<br/>silenciados estáticamente"]

    D -->|"eleva el límite de sdkconfig a INFO"| G["la pila SD pasa<br/>a modo detallado en tiempo de ejecución"]
    G -->|corrección en tiempo de ejecución| H["factory_log_silence_sd_stack()"]
    H -->|"esp_log_level_set(NONE)"| I["sdmmc / vfs_fat_sdmmc<br/>sdmmc_periph / sdmmc_req<br/>sdmmc_common / fatfs<br/>sdspi / sd_diskio"]

    J["app_main()"] -->|"se llama una vez al inicio"| H
    J -->|"se usa en todo el código"| MACRO["FACTORY_LOGD"]
    J -->|"siempre activo"| K["ESP_LOGW / ESP_LOGE<br/>advertencias y errores"]
```

El módulo es, de forma intencionada, un **diseño de cabecera única**: cada placa copia `factory_log.h` en su propio directorio `Factory/main/`. No existe ninguna dependencia de un componente compartido: la aplicación Factory es un proyecto ESP-IDF autónomo, totalmente aislado del árbol de componentes del firmware principal.

---

## Contexto del módulo

El módulo `factory_logging` es un submódulo de [Aplicación Factory y bootloader](factory_app.md). Se utiliza exclusivamente dentro de la aplicación Factory y **no depende del sistema `esp3d_log` del firmware principal** (documentado en `docs/guides/esp3d_log_guide.md`).

```mermaid
graph LR
    subgraph Factory_Application["Aplicación de fábrica"]
        FL["factory_logging<br/>factory_log.h"]
        CORE["factory_core<br/>main.c"]
        GFX["factory_graphics<br/>gfx.c"]
        SD["factory_sdcard<br/>sdcard.c"]
        BTN["factory_buttons<br/>buttons.c"]
        BUZ["factory_buzzer<br/>buzzer.c"]
        ENC["factory_encoder<br/>encoder.c"]
        FL --> CORE
        FL --> GFX
        FL --> SD
        FL --> BTN
        FL --> BUZ
        FL --> ENC
    end

    subgraph Build_System["Sistema de compilación"]
        CMAKE["Factory/CMakeLists.txt"]
        SDKCFG["sdkconfig.prod_log"]
        CMAKE -->|"ENABLE_FACTORY_DEBUG_LOG"| FL
        SDKCFG -->|"anulación estática del límite máximo de registro"| FL
    end

    subgraph ESP_IDF["Entorno de ejecución de ESP-IDF"]
        ESPLOG["esp_log.h<br/>ESP_LOGI / esp_log_level_set"]
        FL -->|envuelve| ESPLOG
    end
```

---

## Estructura de archivos

La cabecera se replica por placa en el directorio `Factory/main/` de cada placa. Todas las copias son **idénticas** — el archivo no se comparte mediante un componente de CMake con el fin de mantener cada proyecto Factory autónomo y compilable de forma independiente.

| Placa | Ruta |
|---|---|
| esp32\_3248s035c | `boards/esp32_3248s035c/Factory/main/factory_log.h` |
| esp32\_3248s035r | `boards/esp32_3248s035r/Factory/main/factory_log.h` |
| esp32s3\_4827s043c | `boards/esp32s3_4827s043c/Factory/main/factory_log.h` |
| esp32s3\_8048\_touch\_lcd\_7 | `boards/esp32s3_8048_touch_lcd_7/Factory/main/factory_log.h` |
| esp32s3\_8048s043c | `boards/esp32s3_8048s043c/Factory/main/factory_log.h` |
| esp32s3\_8048s050c | `boards/esp32s3_8048s050c/Factory/main/factory_log.h` |
| esp32s3\_8048s070c | `boards/esp32s3_8048s070c/Factory/main/factory_log.h` |
| esp32s3\_bzm\_tft35\_gt911 | `boards/esp32s3_bzm_tft35_gt911/Factory/main/factory_log.h` |
| esp32s3\_hmi43v3 | `boards/esp32s3_hmi43v3/Factory/main/factory_log.h` |
| esp32s3\_zx3d50ce02s\_usrc\_4832 | `boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/main/factory_log.h` |
| pibot\_pendant\_v1\_0 | `boards/pibot_pendant_v1_0/Factory/main/factory_log.h` |

---

## Referencia de la API

### Constante de tiempo de compilación: `FACTORY_LOG_LEVEL`

```c
#ifndef FACTORY_LOG_LEVEL
#define FACTORY_LOG_LEVEL 0
#endif
```

| Atributo | Valor |
|---|---|
| **Predeterminado** | `0` — modo de producción; todas las llamadas a `FACTORY_LOGD` se convierten en operaciones nulas (no-ops) |
| **Definida por** | Opción `ENABLE_FACTORY_DEBUG_LOG` en `Factory/CMakeLists.txt` |
| **Alcance** | Independiente del `CONFIG_LOG_DEFAULT_LEVEL` global en sdkconfig |

> ⚠️ Esta constante controla **solo** las llamadas a `FACTORY_LOGD`. `ESP_LOGW` y `ESP_LOGE` están siempre activas, independientemente de este valor.

---

### Macro: `FACTORY_LOGD`

```c
// When FACTORY_LOG_LEVEL = 1 (debug build):
#define FACTORY_LOGD(tag, fmt, ...) ESP_LOGI(tag, fmt, ##__VA_ARGS__)

// When FACTORY_LOG_LEVEL = 0 (production build):
#define FACTORY_LOGD(tag, fmt, ...) do {} while (0)
```

**Parámetros**

| Parámetro | Tipo | Descripción |
|---|---|---|
| `tag` | `const char *` | Cadena de etiqueta de log de ESP-IDF (p. ej., `"factory_sdcard"`) |
| `fmt` | `const char *` | Cadena de formato de estilo `printf` |
| `...` | variádico | Argumentos de formato |

**Comportamiento**

| Modo | Expansión | Coste en tiempo de ejecución |
|---|---|---|
| Producción (`FACTORY_LOG_LEVEL=0`) | `do {} while (0)` — sentencia nula | Cero — eliminada por el compilador |
| Depuración (`FACTORY_LOG_LEVEL=1`) | `ESP_LOGI(tag, fmt, ...)` | Ruta de log normal de ESP-IDF |

**Ejemplo de uso**

```c
#include "factory_log.h"

static const char *TAG = "factory_sdcard";

esp_err_t sdcard_mount(void) {
    FACTORY_LOGD(TAG, "Mounting SD card...");
    // ... mount logic ...
    FACTORY_LOGD(TAG, "SD card mounted at /sdcard");
    return ESP_OK;
}
```

---

### Función: `factory_log_silence_sd_stack`

```c
static inline void factory_log_silence_sd_stack(void);
```

Suprime la salida detallada en tiempo de ejecución del subsistema de controladores SD/FAT de ESP-IDF estableciendo cada etiqueta de controlador relevante en `ESP_LOG_NONE` mediante `esp_log_level_set()`.

**Etiquetas suprimidas**

| Etiqueta | Componente del controlador |
|---|---|
| `sdmmc` | Controlador principal de SD/MMC |
| `vfs_fat_sdmmc` | Capa VFS sobre FAT en SD |
| `sdmmc_periph` | HAL del periférico SD |
| `sdmmc_req` | Cola de solicitudes de SD |
| `sdmmc_common` | Utilidades comunes de SD |
| `fatfs` | Sistema de archivos FatFS |
| `sdspi` | Controlador de SD sobre SPI |
| `sd_diskio` | Capa de E/S de disco SD |

**Lugar de llamada**: Se llama una vez al inicio de `app_main()`, antes de la primera llamada a `sdcard_mount()`.

```c
void app_main(void) {
    factory_log_silence_sd_stack();  // suppress SD stack chatter first
    // ...
    sdcard_mount();
}
```

> **Por qué es necesario en compilaciones de depuración**: Cuando `FACTORY_LOG_LEVEL=1`, la compilación utiliza el `sdkconfig` base, que eleva el límite global de registro a `INFO`. Esto provoca que la pila del controlador SD/FAT emita sus propios mensajes internos de progreso, ajenos a la lógica de fábrica, lo que dificulta la lectura de la salida UART. `factory_log_silence_sd_stack()` vuelve a silenciar esas etiquetas concretas en tiempo de ejecución, después de la inicialización.

---

## Estrategia de silenciado en dos capas

El módulo utiliza dos mecanismos complementarios para controlar la salida de registro, cada uno dirigido a una fase distinta del arranque:

```mermaid
sequenceDiagram
    participant BUILD as Sistema de compilación
    participant BOOT  as Arranque de ESP-IDF (antes de app_main)
    participant APP   as app_main()
    participant UART  as Salida UART

    BUILD->>BUILD: Aplicar la superposición sdkconfig.prod_log<br/>(solo cuando ENABLE_FACTORY_DEBUG_LOG=OFF)
    Note over BUILD: Silencia el banner de arranque de spi_flash, esp_partition,<br/>fatfs/sdmmc y los registros de inicio
    BOOT->>UART: Registros de arranque internos de ESP-IDF<br/>(filtrados por el límite de sdkconfig)
    APP->>APP: factory_log_silence_sd_stack()
    Note over APP: esp_log_level_set(NONE) dinámico<br/>para las 8 etiquetas de controlador SD/FAT
    APP->>UART: FACTORY_LOGD → ESP_LOGI<br/>(solo cuando FACTORY_LOG_LEVEL=1)
    APP->>UART: ESP_LOGW / ESP_LOGE<br/>(siempre activos, en ambos modos)
```

| Capa | Mecanismo | Fase | Controla |
|---|---|---|---|
| **Estática** | Superposición de compilación `sdkconfig.prod_log` | Antes de `app_main()` | Banner de arranque de ESP-IDF, `spi_flash`, `esp_partition`, registros de inicio tempranos de FAT/SD |
| **Dinámica** | `factory_log_silence_sd_stack()` | Dentro de `app_main()` | Actividad en tiempo de ejecución del controlador SD/FAT en las 8 etiquetas de controlador |

---

## Configuración de la compilación

### Activar el registro de depuración

El `Factory/CMakeLists.txt` de cada placa expone una opción que controla el registro. Cuando se activa:
1. Define `FACTORY_LOG_LEVEL=1`, de modo que `FACTORY_LOGD` se expande a `ESP_LOGI`
2. Selecciona el `sdkconfig` base (límite INFO) en lugar de la superposición `sdkconfig.prod_log`

```cmake
option(ENABLE_FACTORY_DEBUG_LOG "Enable factory debug logging" OFF)

if(ENABLE_FACTORY_DEBUG_LOG)
    add_compile_definitions(FACTORY_LOG_LEVEL=1)
    # Build uses base sdkconfig (INFO-level ceiling)
else()
    # Build applies sdkconfig.prod_log overlay (strict / silent)
endif()
```

Para compilar con el registro de depuración activado:

```bash
idf.py -DENABLE_FACTORY_DEBUG_LOG=ON build
```

### Matriz de niveles de registro

| Modo de compilación | `FACTORY_LOG_LEVEL` | Salida de `FACTORY_LOGD` | sdkconfig utilizado | Pila SD en tiempo de ejecución |
|---|---|---|---|---|
| **Producción** | `0` | Ninguno (no-op) | `sdkconfig.prod_log` (límite estricto) | Silenciado en el nivel de compilación |
| **Depuración** | `1` | `ESP_LOGI(...)` | `sdkconfig` base (límite INFO) | Silenciado en tiempo de ejecución mediante `factory_log_silence_sd_stack()` |

---

## Flujo de datos

```mermaid
flowchart TD
    A["Llamadas del desarrollador<br/>FACTORY_LOGD(TAG, msg)"] --> B{"¿FACTORY_LOG_LEVEL?"}
    B -->|"0 - producción"| C["Macro → do{}while(0)<br/>Nula sobrecarga, sin salida"]
    B -->|"1 - depuración"| D["Macro → ESP_LOGI(TAG, msg)"]
    D --> E{"¿Nivel de registro de ESP-IDF<br/>para esta TAG?"}
    E -->|"> ESP_LOG_NONE"| F["Mensaje emitido<br/>a UART"]
    E -->|"== ESP_LOG_NONE<br/>(establecido por factory_log_silence_sd_stack)"| G["Mensaje suprimido"]

    H["Llamadas a ESP_LOGW / ESP_LOGE"] --> I["Se emite siempre<br/>independientemente de FACTORY_LOG_LEVEL"]
```

---

## Relación con el registro del firmware principal

El sistema de registro de la aplicación de fábrica está **totalmente separado** de la infraestructura `esp3d_log` del firmware principal. Solo comparten la capa subyacente `esp_log.h` de ESP-IDF.

| Aspecto | Aplicación de fábrica (`factory_log.h`) | Firmware principal (`esp3d_log`) |
|---|---|---|
| Macro principal | `FACTORY_LOGD` | `esp3d_log` / `esp3d_log_d` |
| Backend | `ESP_LOGI` — llamada directa a ESP-IDF | Ampliable: serie, SD, telnet, WebSocket, UART2 |
| Ganchos en tiempo de ejecución | Ninguno | `esp3d_log_register_hook` |
| Control de verbosidad | En tiempo de compilación (`FACTORY_LOG_LEVEL`) | Dos niveles: `esp3d_log` (siempre) / `esp3d_log_d` (solo depuración) |
| Alcance | Solo la aplicación independiente de fábrica | Toda la pila del firmware principal |
| Comparte código con el firmware principal | No | Sí — `components/esp3d_log/` |

Para más detalles sobre el registro del firmware principal, consulte `docs/guides/esp3d_log_guide.md`.

---

## Dependencias

```mermaid
graph LR
    FL["factory_log.h<br/>factory_logging"] -->|incluye| ESPLOG["esp_log.h<br/>integrado en ESP-IDF"]
    FL -.->|utilizado por| CORE["factory_core<br/>main.c"]
    FL -.->|utilizado por| GFX["factory_graphics<br/>gfx.c"]
    FL -.->|utilizado por| SD["factory_sdcard<br/>sdcard.c"]
    FL -.->|utilizado por| BTN["factory_buttons<br/>buttons.c"]
    FL -.->|utilizado por| BUZ["factory_buzzer<br/>buzzer.c"]
    FL -.->|consumido por| ENC["factory_encoder<br/>encoder.c"]
```

**Dependencias externas**: solo `esp_log.h` de ESP-IDF.  
**Dependencias internas**: ninguna, sin dependencia en tiempo de enlace de ningún componente del firmware principal.

---

## Notas de diseño

- **Solo cabecera**: el módulo completo es una única cabecera con `#pragma once`, sin archivo `.c` y sin registro como componente de CMake. El coste de inclusión es nulo.
- **Coste nulo en producción**: `FACTORY_LOGD` se expande a `do {} while (0)`. Todos los compiladores optimizadores lo eliminan por completo: no se emiten instrucciones ni literales de cadena en el binario de producción.
- **Sin tablas de cadenas en producción**: como `FACTORY_LOGD` no hace nada cuando `FACTORY_LOG_LEVEL=0`, los literales de cadena `tag` y `fmt` nunca se emiten en la imagen flash de producción.
- **Advertencias y errores siempre activos**: `ESP_LOGW` y `ESP_LOGE` se usan directamente, omiten `FACTORY_LOGD` y nunca están condicionadas. Los problemas críticos siguen siendo visibles tanto en compilaciones de producción como de depuración.
- **La copia por placa es intencional**: la cabecera se duplica en lugar de situarse en un componente compartido. El directorio `Factory/` de cada placa es un proyecto ESP-IDF independiente; un componente compartido requeriría un registro común o una conexión mediante `EXTRA_COMPONENT_DIRS` que contradice el modelo de aislamiento de la aplicación de fábrica.
- **Función `static inline`**: `factory_log_silence_sd_stack()` se declara `static inline` para evitar errores de enlace por símbolos duplicados cuando la cabecera se incluye en varias unidades de traducción dentro de la misma compilación de fábrica.

## Documentación relacionada

- [Aplicación de fábrica y bootloader](factory_app.md) — Módulo principal; contiene el punto de entrada de la aplicación de fábrica (`app_main`) y todos los submódulos de fábrica
- [Tarjeta SD de fábrica](factory_sdcard.md) — El módulo de la tarjeta SD cuya salida detallada del controlador silencia `factory_log_silence_sd_stack()`
- `docs/guides/esp3d_log_guide.md` — Sistema principal de registro del firmware (macros `esp3d_log`, backends, API de hooks); distinto de este módulo
- `docs/Factory/` — Documentación general de la aplicación de fábrica y del bootloader personalizado
