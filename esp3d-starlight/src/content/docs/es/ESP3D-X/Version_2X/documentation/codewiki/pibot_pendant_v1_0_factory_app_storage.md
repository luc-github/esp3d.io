---
title: "pibot_pendant_v1_0_factory_app_storage"
---

# pibot\_pendant\_v1\_0\_factory\_app\_storage

Módulo de almacenamiento de la tarjeta SD para la aplicación de fábrica de PiBot Pendant v1.0.
Proporciona la interfaz de dos funciones (`sdcard_mount` / `sdcard_unmount`) que la aplicación de
fábrica utiliza para leer el firmware y los binarios de recursos desde una tarjeta SD y
transmitirlos a las particiones de memoria flash mediante la capa VFS FAT de ESP-IDF.

> **Contexto entre placas:** Cada placa compatible tiene su propio `sdcard.c` con la misma API
> `sdcard_mount` / `sdcard_unmount`. El comportamiento genérico y el razonamiento de diseño
> comunes a todas las placas están documentados en [factory\_sdcard.md](factory_sdcard.md). Este
> documento cubre los detalles específicos de PiBot Pendant v1.0: el cableado exacto del
> hardware, las asignaciones de pines, la topología de dos buses y cómo el módulo se integra
> dentro del árbol de submódulos de la aplicación de fábrica de PiBot.

---

## Tabla de contenidos

1. [Propósito del módulo](#1-propósito-del-módulo)
2. [Posición en la aplicación de fábrica](#2-posición-en-la-aplicación-de-fábrica)
3. [Arquitectura y componentes](#3-arquitectura-y-componentes)
4. [API pública](#4-api-pública)
5. [Configuración de hardware](#5-configuración-de-hardware)
6. [Ciclo de vida del bus SPI](#6-ciclo-de-vida-del-bus-spi)
7. [Máquina de estados de montaje / desmontaje](#7-máquina-de-estados-de-montaje--desmontaje)
8. [Flujo de datos — operaciones con la SD en la aplicación de fábrica](#8-flujo-de-datos--operaciones-sd-en-la-app-de-fábrica)
9. [Control del registro](#9-control-de-registro)
10. [Decisiones de diseño y restricciones](#10-decisiones-de-diseño-y-restricciones)
11. [Inventario de archivos](#11-inventario-de-archivos)

---

## 1. Propósito del módulo

La aplicación de fábrica de PiBot Pendant v1.0 es una app ESP-IDF mínima y autónoma almacenada en
una partición `factory` dedicada. Su función principal es permitir la grabación en campo del
firmware principal del mando y del binario de recursos de la UI sin necesidad de un cable USB ni
de un servidor OTA: el operador copia un archivo binario en una tarjeta SD y selecciona la acción
de actualización correspondiente desde el menú de la aplicación de fábrica.

Este módulo de almacenamiento gestiona toda la capa de la tarjeta SD:

- Inicializar el bus SPI una vez por encendido.
- Montar y desmontar el sistema de archivos FAT según se solicite.
- Exponer un par `mount` / `unmount` limpio para que el resto de la aplicación de fábrica pueda
  abrir archivos mediante llamadas POSIX estándar sin necesidad de conocer nada sobre SPI o sobre
  la configuración de VFS.

El módulo mantiene deliberadamente un alcance reducido. **No** lee ni escribe archivos: esa
responsabilidad corresponde a los llamantes en `main.c` (`action_sd_update`,
`action_sd_update_res`, `probe_sd_files`), que utilizan llamadas estándar `fopen` / `fread` /
`fclose` sobre el punto de montaje de VFS `/sdcard`.

---

## 2. Posición en la aplicación de fábrica

La aplicación de fábrica se divide en cinco submódulos con funciones bien definidas. Este módulo
de almacenamiento es el único lugar que toca el hardware de la tarjeta SD.

```mermaid
graph TD
    FACTORY["pibot_pendant_v1_0_factory_app"]

    MAIN["pibot_pendant_v1_0_factory_app_main<br/>(main.c - menú, lógica de grabación OTA)"]
    DISPLAY["pibot_pendant_v1_0_factory_app_display<br/>(gfx.c + ili9341.c - búfer de fotogramas sin procesar)"]
    INPUT["pibot_pendant_v1_0_factory_app_input<br/>(botones, codificador, táctil, zumbador)"]
    STORAGE["⬛ pibot_pendant_v1_0_factory_app_storage<br/>(sdcard.c - este módulo)"]
    TOOLS["pibot_pendant_v1_0_factory_app_tools<br/>(scripts de grabación y de fuentes en el host)"]

    FACTORY --> MAIN
    FACTORY --> DISPLAY
    FACTORY --> INPUT
    FACTORY --> STORAGE
    FACTORY --> TOOLS

    MAIN -->|sdcard_mount / sdcard_unmount| STORAGE
    MAIN -->|llamadas de dibujo gfx_*| DISPLAY
    MAIN -->|lecturas de botón / codificador / táctil| INPUT
```

El bootloader que decide si lanzar la aplicación de fábrica o el firmware principal está documentado
en [pibot\_pendant\_v1\_0\_bootloader.md](pibot_pendant_v1_0_bootloader.md).

---

## 3. Arquitectura y componentes

### 3.1 Diagrama de dependencias de los componentes

```mermaid
graph LR
    subgraph "Módulo de almacenamiento de la aplicación de fábrica"
        sdcard_c["sdcard.c"]
    end

    subgraph "Framework ESP-IDF"
        VFS["esp_vfs_fat<br/>FAT sobre VFS"]
        SDSPI["sdspi_host<br/>puente SPI ↔ SDMMC"]
        SPIDRV["spi_common<br/>controlador de bus SPI"]
        SDMMC["sdmmc_cmd<br/>auxiliar de información de la tarjeta"]
    end

    subgraph "Compatibilidad con la placa"
        HWCFG["hw_config.h<br/>constantes de pin + frecuencia"]
        FACTLOG["factory_log.h<br/>macro FACTORY_LOGD<br/>+ auxiliar de silenciamiento"]
    end

    sdcard_c --> VFS
    sdcard_c --> SDSPI
    sdcard_c --> SPIDRV
    sdcard_c --> SDMMC
    sdcard_c --> HWCFG
    sdcard_c --> FACTLOG
```

### 3.2 Símbolos internos del módulo

| Símbolo | Tipo | Visibilidad | Propósito |
|---|---|---|---|
| `card` | `static sdmmc_card_t *` | privado del archivo | Apunta al descriptor de la tarjeta montada; `NULL` cuando no está montada |
| `spi_bus_inited` | `static bool` | privado del archivo | Protege la inicialización única del bus SPI |
| `sdcard_mount()` | función | **pública** | Inicializa el bus SPI (una vez) y monta el volumen FAT |
| `sdcard_unmount()` | función | **pública** | Desmonta el volumen FAT; mantiene el bus SPI en funcionamiento |

---

## 4. API pública

Declarada en `boards/pibot_pendant_v1_0/Factory/main/sdcard.h`.

### `sdcard_mount`

```c
esp_err_t sdcard_mount(void);
```

**Secuencia de operaciones:**

1. Devuelve `ESP_OK` de inmediato si `card != NULL` — los llamadores pueden invocarlo de forma
   especulativa sin incurrir en el coste de volver a montarla.
2. Si `spi_bus_inited == false`, llama a `spi_bus_initialize(SD_SPI_HOST, …)` con la configuración
   de pines de `hw_config.h` y `max_transfer_sz = 4096`. Establece `spi_bus_inited = true`
   si la operación tiene éxito.
3. Construye `sdspi_device_config_t` con `gpio_cs = SD_CS` y `host_id = SD_SPI_HOST`.
4. Construye `sdmmc_host_t` con `slot = SD_SPI_HOST` y `max_freq_khz = SD_FREQ_KHZ`.
5. Llama a `esp_vfs_fat_sdspi_mount()` con una configuración de montaje que:
   - establece `format_if_mount_failed = false`: la herramienta de fábrica nunca debe borrar
     datos del usuario de forma silenciosa
   - limita los archivos abiertos a `max_files = 4`
   - habilita `disk_status_check_enable = true` para detectar la extracción de la tarjeta
     entre operaciones
6. Si la operación tiene éxito, guarda el puntero de la tarjeta en `card` y, si `FACTORY_LOG_LEVEL`
   es distinto de cero, imprime la información de la tarjeta mediante `sdmmc_card_print_info`.

**Valores de retorno:**

| Valor | Significado |
|---|---|
| `ESP_OK` | Tarjeta montada (o ya estaba montada) |
| `ESP_ERR_*` de `spi_bus_initialize` | Falló la inicialización del bus SPI |
| `ESP_ERR_*` de `esp_vfs_fat_sdspi_mount` | No hay ninguna tarjeta insertada, tarjeta defectuosa o error de VFS |

Los llamadores muestran un estado de error ante cualquier valor devuelto distinto de `ESP_OK` y no
continúan con las operaciones de E/S de archivos.
El módulo no realiza nuevos intentos internamente.

---

### `sdcard_unmount`

```c
void sdcard_unmount(void);
```

Si `card != NULL`, llama a `esp_vfs_fat_sdcard_unmount(SD_MOUNT_POINT, card)` y establece
`card = NULL`. El bus SPI (`SD_SPI_HOST`) **no** se libera al desmontar.
Consulte [§6](#6-ciclo-de-vida-del-bus-spi) para conocer la justificación.

---

## 5. Configuración de hardware

Todas las constantes están definidas en `boards/pibot_pendant_v1_0/Factory/main/hw_config.h`.

### Bus SPI de la tarjeta SD (`SPI3_HOST` / VSPI)

| Constante | Valor | Función |
|---|---|---|
| `SD_SPI_HOST` | `SPI3_HOST` | Periférico VSPI del ESP32 |
| `SD_MOSI` | `GPIO_NUM_23` | SPI MOSI |
| `SD_MISO` | `GPIO_NUM_19` | SPI MISO |
| `SD_CLK` | `GPIO_NUM_18` | Reloj SPI |
| `SD_CS` | `GPIO_NUM_5` | Selección de chip de la SD (activo en nivel bajo) |
| `SD_FREQ_KHZ` | `20000` | Reloj máximo de 20 MHz |
| `SD_MOUNT_POINT` | `"/sdcard"` | Prefijo de ruta VFS para todas las operaciones de E/S de archivos |

### Bus SPI de la pantalla TFT (`SPI2_HOST` / HSPI), a modo de referencia

| Constante | Valor |
|---|---|
| `TFT_HOST` | `SPI2_HOST` |
| `TFT_MOSI` | `GPIO_NUM_13` |
| `TFT_CLK` | `GPIO_NUM_14` |
| `TFT_MISO` | `GPIO_NUM_12` |
| `TFT_CS` | `GPIO_NUM_15` |

El PiBot Pendant v1.0 conecta la tarjeta SD y la TFT a **periféricos SPI distintos del ESP32**
(`SPI3_HOST` frente a `SPI2_HOST`) y en **pines GPIO distintos**: son eléctricamente independientes.
Esto distingue al PiBot de las placas en las que ambos dispositivos comparten un único host SPI. Consulte
[§6](#6-ciclo-de-vida-del-bus-spi) para saber por qué `SPI3_HOST` sigue activo después del desmontaje.

---

## 6. Ciclo de vida del bus SPI

```mermaid
sequenceDiagram
    participant APP as Aplicación de fábrica (main.c)
    participant STORE as sdcard.c
    participant SPI3 as SPI3_HOST - SD (VSPI)
    participant SPI2 as SPI2_HOST - TFT (HSPI)

    Note over SPI2: Inicializado por ili9341_init() al arrancar: totalmente independiente

    APP->>STORE: sdcard_mount()
    STORE->>SPI3: spi_bus_initialize() [solo en la primera llamada]
    Note right of SPI3: spi_bus_inited = true
    STORE->>SPI3: esp_vfs_fat_sdspi_mount()
    SPI3-->>STORE: manejador de la tarjeta
    STORE-->>APP: ESP_OK

    APP->>APP: fopen / fread / fclose mediante VFS

    APP->>STORE: sdcard_unmount()
    STORE->>SPI3: esp_vfs_fat_sdcard_unmount()
    Note right of SPI3: Capa de host VFS + SDMMC eliminada<br/>El controlador del bus SPI3 sigue activo<br/>spi_bus_inited sigue siendo true

    APP->>STORE: sdcard_mount() [segunda llamada, p. ej. después de probe_sd_files]
    STORE->>SPI3: esp_vfs_fat_sdspi_mount() [omite spi_bus_initialize]
    SPI3-->>STORE: manejador de tarjeta
    STORE-->>APP: ESP_OK
```

**Por qué el bus SPI nunca se libera:**

Aunque `SPI3_HOST` y `SPI2_HOST` son periféricos independientes en esta placa, llamar a
`spi_bus_free()` y después a `spi_bus_initialize()` en cada ciclo de montaje/desmontaje añade una
carga innecesaria y arriesga interferir con el registro interno de canales DMA de ESP-IDF. Mantener
`SPI3_HOST` activo significa que las llamadas posteriores a `sdcard_mount` se saltan la inicialización
del bus y van directamente a `esp_vfs_fat_sdspi_mount`, lo que es más rápido y evita cualquier riesgo de
corrupción del estado interno de IDF. El indicador `spi_bus_inited` garantiza que `spi_bus_initialize`
se llame como máximo una vez por encendido, independientemente de cuántos ciclos de montaje/desmontaje
ocurran.

El mismo patrón de código se ejecuta en placas donde TFT y SD **sí** comparten un único host SPI; en
esas placas, liberar el bus rompería la pantalla de inmediato. El diseño de dos buses del PiBot hace que
la restricción sea menos grave, pero se mantiene el diseño conservador por portabilidad y seguridad.

---

## 7. Máquina de estados de montaje / desmontaje

```mermaid
stateDiagram-v2
    [*] --> Uninitialized : encendido\nspi_bus_inited = false\ncard = NULL

    Uninitialized --> BusReady : sdcard_mount()\nspi_bus_initialize() OK\nspi_bus_inited = true

    Uninitialized --> Uninitialized : sdcard_mount()\nspi_bus_initialize() FALLA\n(el estado no cambia)

    BusReady --> Mounted : sdcard_mount()\nesp_vfs_fat_sdspi_mount() OK\ncard != NULL

    BusReady --> BusReady : sdcard_mount()\nel montaje FALLA (no hay tarjeta / tarjeta defectuosa)\ncard sigue siendo NULL

    Mounted --> Mounted : sdcard_mount() se vuelve a llamar\ncard != NULL → se devuelve ESP_OK\n(no-op)

    Mounted --> BusReady : sdcard_unmount()\nesp_vfs_fat_sdcard_unmount()\ncard = NULL\nel bus SPI3 sigue activo

    BusReady --> Mounted : sdcard_mount()\nesp_vfs_fat_sdspi_mount() OK\n(se omite spi_bus_initialize)
```

**Invariante clave:** `spi_bus_inited` nunca se restablece a `false`. Una vez que el bus SPI está activo,
permanece activo durante toda la vida de la sesión de la app de fábrica.

---

## 8. Flujo de datos — Operaciones SD en la app de fábrica

Tres funciones en `main.c` usan este módulo. Todas siguen el mismo patrón de adquisición → uso → liberación,
con `sdcard_mount` y `sdcard_unmount` delimitando cada sesión de E/S de archivos.

```mermaid
sequenceDiagram
    participant MENU as menú de main.c
    participant STORE as sdcard.c
    participant VFS as VFS / FAT (/sdcard)
    participant FLASH as esp_partition / esp_ota

    rect rgb(230, 245, 255)
        Note over MENU,VFS: probe_sd_files() - se llama al inicio y tras una actualización fallida
        MENU->>STORE: sdcard_mount()
        STORE-->>MENU: ESP_OK
        MENU->>VFS: fopen("/sdcard/esp3dfw.bin")
        VFS-->>MENU: FILE* o NULL → establece sd_has_fw
        MENU->>VFS: fopen("/sdcard/ui_resources.bin")
        VFS-->>MENU: FILE* o NULL → establece sd_has_res
        MENU->>STORE: sdcard_unmount()
    end

    rect rgb(230, 255, 230)
        Note over MENU,FLASH: action_sd_update() - acción de menú 'Grabar firmware'
        MENU->>STORE: sdcard_mount()
        STORE-->>MENU: ESP_OK (el bus ya está activo)
        MENU->>VFS: fopen("/sdcard/esp3dfw.bin", "rb")
        MENU->>FLASH: esp_ota_begin(update_part, fw_size)
        loop Fragmentos de 1 KiB hasta EOF
            MENU->>VFS: fread(buf, 1, 1024, file)
            MENU->>FLASH: esp_ota_write(ota_handle, buf, len)
            MENU->>MENU: draw_progress(percent)
        end
        MENU->>VFS: fclose(file)
        MENU->>FLASH: esp_ota_end() → esp_ota_set_boot_partition()
        MENU->>VFS: renombrar esp3dfw.bin → esp3dfw.ok  [en caso de éxito]
        MENU->>STORE: sdcard_unmount()
        MENU->>MENU: esp_restart()
    end

    rect rgb(255, 245, 220)
        Note over MENU,FLASH: action_sd_update_res() - acción del menú «Grabar recursos de la interfaz»
        MENU->>STORE: sdcard_mount()
        STORE-->>MENU: ESP_OK
        MENU->>VFS: fopen("/sdcard/ui_resources.bin", "rb")
        MENU->>FLASH: esp_partition_erase_range(ui_resources, 0, size)
        loop Bloques de 1 KiB hasta el EOF
            MENU->>VFS: fread(buf, 1, 1024, file)
            MENU->>FLASH: esp_partition_write(ui_resources, offset, buf, len)
            MENU->>MENU: draw_progress(percent)
        end
        MENU->>VFS: fclose(file)
        MENU->>VFS: renombrar ui_resources.bin → ui_resources.ok  [en caso de éxito]
        MENU->>STORE: sdcard_unmount()
        MENU->>MENU: esp_restart()
    end
```

### Convenciones de los archivos en la tarjeta SD

Los archivos deben colocarse en la raíz del sistema de archivos FAT de la tarjeta SD:

| Nombre de archivo | Propósito | Renombrado al tener éxito | Renombrado al fallar |
|---|---|---|---|
| `esp3dfw.bin` | Firmware principal del mando CNC (binario OTA) | `esp3dfw.ok` | `esp3dfw.bad` |
| `ui_resources.bin` | Imagen de la partición de recursos de iconos/fuentes de la interfaz | `ui_resources.ok` | `ui_resources.bad` |

Renombrar el archivo de origen después de cada operación evita una grabación accidental en el
siguiente arranque y, al mismo tiempo, deja un artefacto de diagnóstico en la tarjeta. La
extensión `.ok` / `.bad` permite a un operador distinguir una ejecución anterior correcta de una
incorrecta sin necesidad de un monitor UART.

> Para conocer el formato binario de `ui_resources.bin` y cómo generarlo, consulte la guía
> [`ui_resources/development.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md).

---

## 9. Control de registro

### Macro `FACTORY_LOGD`

`sdcard.c` emite mensajes de traza mediante `FACTORY_LOGD(TAG, ...)` con la etiqueta `"SDCARD"`. La
macro se expande a `ESP_LOGI` cuando `FACTORY_LOG_LEVEL` es distinto de cero, y a una operación nula
sin coste alguno en las compilaciones de producción:

```c
/* factory_log.h */
#if FACTORY_LOG_LEVEL
#define FACTORY_LOGD(tag, fmt, ...) ESP_LOGI(tag, fmt, ##__VA_ARGS__)
#else
#define FACTORY_LOGD(tag, fmt, ...) do {} while (0)   /* compiled out */
#endif
```

`FACTORY_LOG_LEVEL` se define en tiempo de compilación mediante `ENABLE_FACTORY_DEBUG_LOG` en
`Factory/CMakeLists.txt`. Los errores graves (`ESP_LOGE`) y los avisos (`ESP_LOGW`) de `sdcard.c`
**no** están condicionados por esta macro: permanecen activos en todas las compilaciones. La salida
de información de la tarjeta (`sdmmc_card_print_info`) está además protegida por
`#if FACTORY_LOG_LEVEL`.

### `factory_log_silence_sd_stack()`

La pila de controladores SD/FAT de ESP-IDF es muy detallada en el nivel `INFO`. En las
compilaciones de depuración (`FACTORY_LOG_LEVEL = 1`), el límite superior de registro de sdkconfig
se eleva a `INFO` para todas las etiquetas, lo que hace que aparezca el ruido del subsistema SD
aunque no aporta ningún valor para depurar la lógica propia de la aplicación de fábrica.
`factory_log_silence_sd_stack()` aplica anulaciónes dinámicas de nivel en tiempo de ejecución para
suprimir ocho etiquetas internas concretas de los controladores:

| Etiqueta silenciada | Capa |
|---|---|
| `sdmmc` | Capa de protocolo SDMMC |
| `vfs_fat_sdmmc` | Puente VFS FAT ↔ SDMMC |
| `sdmmc_periph` | Inicialización del periférico SPI |
| `sdmmc_req` | Gestor de solicitudes SDMMC |
| `sdmmc_common` | Utilidades compartidas de SDMMC |
| `fatfs` | Biblioteca FatFs |
| `sdspi` | Controlador de host SPI ↔ SDMMC |
| `sd_diskio` | Capa de E/S de disco |

Esta función se llama desde `main.c` antes de la primera invocación de `sdcard_mount()`. No tiene
ningún efecto sobre la etiqueta `"SDCARD"` que utiliza `sdcard.c` en sí.

> Los registros internos de IDF emitidos antes de `app_main()` (inicialización de la memoria flash
> SPI, tabla de particiones, banner de inicio) no se pueden condicionar en tiempo de ejecución. Se
> silencian por separado mediante `sdkconfig.prod_log`, aplicado por `cmake/targets.cmake` cuando
> `ENABLE_FACTORY_DEBUG_LOG` está en OFF.

---

## 10. Decisiones de diseño y restricciones

| Decisión | Justificación |
|---|---|
| `format_if_mount_failed = false` | Una herramienta de fábrica nunca debe borrar datos del usuario de forma silenciosa. Un fallo de montaje se manifiesta como un error visible en la pantalla; la tarjeta SD nunca se reformatea. |
| `max_files = 4` | La aplicación de fábrica abre como máximo dos archivos a la vez. Un límite pequeño reduce la tabla interna de descriptores de archivos de la capa FAT y ahorra RAM en un dispositivo con memoria limitada. |
| `disk_status_check_enable = true` | Detecta la extracción de la tarjeta entre una llamada a `probe_sd_files` y una llamada posterior a `action_sd_update`, de modo que el montaje falle correctamente en lugar de operar sobre un estado obsoleto. |
| `max_transfer_sz = 4096` | Coincide con el búfer de lectura de 1 KiB del bucle de grabación y deja margen al motor DMA. `SPI_DMA_CH_AUTO` selecciona el canal automáticamente. |
| `SD_FREQ_KHZ = 20000` (20 MHz) | Reloj conservador, bien dentro del rango fiable para las tarjetas SD típicas. No se necesitan velocidades más altas para una grabación de firmware única. |
| El bus SPI nunca se libera | Evita la sobrecarga de `spi_bus_free` / `spi_bus_initialize` en cada ciclo de montaje/desmontaje y elimina cualquier riesgo de alteración del estado DMA interno de IDF. El patrón también es seguro en placas que comparten un host SPI entre TFT y SD. Consulte [§6](#6-ciclo-de-vida-del-bus-spi). |
| Bloqueo de montaje reentrante (`card != NULL`) | Los llamadores pueden invocar `sdcard_mount` sin necesidad de llevar un control de si la tarjeta ya está montada, lo cual resulta útil cuando `probe_sd_files` y `action_sd_update*` se ejecutan de forma consecutiva. |
| Bloqueo de inicialización SPI de un solo uso (`spi_bus_inited`) | `spi_bus_initialize` no es idempotente: llamarlo dos veces sobre el mismo host devuelve un error. El indicador booleano garantiza que se llame exactamente una vez por encendido. |

---

## 11. Inventario de archivos

| Archivo | Función |
|---|---|
| `boards/pibot_pendant_v1_0/Factory/main/sdcard.c` | Implementación del módulo: `sdcard_mount` / `sdcard_unmount` |
| `boards/pibot_pendant_v1_0/Factory/main/sdcard.h` | Cabecera pública: declara `sdcard_mount` / `sdcard_unmount` |
| `boards/pibot_pendant_v1_0/Factory/main/hw_config.h` | Constantes de pines y frecuencias a nivel de placa (grupo `SD_*`, grupo `TFT_*`) |
| `boards/pibot_pendant_v1_0/Factory/main/factory_log.h` | Macro `FACTORY_LOGD` + `factory_log_silence_sd_stack()` |

### Documentación relacionada

| Documento | Relación |
|---|---|
| [factory\_sdcard.md](factory_sdcard.md) | Referencia entre placas para el mismo patrón `sdcard_mount` / `sdcard_unmount`: cubre todas las placas compatibles, la justificación de diseño genérica y el contrato de símbolos de `hw_config.h` |
| [pibot\_pendant\_v1\_0\_factory\_app\_main.md](pibot_pendant_v1_0_factory_app_main.md) | Único llamador de `sdcard_mount` / `sdcard_unmount`; implementa `probe_sd_files`, `action_sd_update`, `action_sd_update_res` |
| [pibot\_pendant\_v1\_0\_factory\_app\_display.md](pibot_pendant_v1_0_factory_app_display.md) | Controlador de pantalla ILI9341 que posee `SPI2_HOST`; contexto de la topología de dos buses descrita en §5 y §6 |
| [pibot\_pendant\_v1\_0\_bootloader.md](pibot_pendant_v1_0_bootloader.md) | Bootloader personalizado que lanza la aplicación de fábrica al pulsar un botón; documenta la secuencia de copia de seguridad/restauración de otadata |
| [pibot\_pendant\_v1\_0\_factory\_app\_tools.md](pibot_pendant_v1_0_factory_app_tools.md) | Herramientas Python en el host (`flash_all.py`, `flash_factory.py`) para la grabación inicial de producción sin tarjeta SD |
