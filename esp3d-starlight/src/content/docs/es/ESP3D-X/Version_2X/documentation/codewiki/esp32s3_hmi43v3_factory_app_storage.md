---
title: "esp32s3_hmi43v3_factory_app_storage"
---

# esp32s3_hmi43v3_factory_app_storage

Controlador de almacenamiento de la tarjeta SD para la aplicación de fábrica/recuperación del ESP32-S3 HMI43V3. Este módulo proporciona el único punto de acceso al almacenamiento externo: monta la tarjeta SD sobre SPI, la expone como una ruta VFS POSIX y la desmonta limpiamente después de cada operación. Toda la lógica de negocio (detección de archivos, escrituras OTA, grabación de particiones) reside en el [módulo principal de la aplicación de fábrica](esp32s3_hmi43v3_factory_app_main.md); este módulo se ocupa únicamente del ciclo de vida del bus SPI y del punto de montaje FAT-VFS.

---

## Descripción general

El módulo de almacenamiento es un subsistema de un solo archivo (`sdcard.c`) que agrupa la pila `sdspi_host` + `esp_vfs_fat` de ESP-IDF en dos operaciones sencillas: **montar** y **desmontar**.

### Características principales

| Propiedad | Valor |
|----------|-------|
| Interfaz | SPI (`sdspi_host`) |
| Sistema de archivos | FAT mediante `esp_vfs_fat` |
| Punto de montaje | Definido por `SD_MOUNT_POINT` en `hw_config.h` |
| Máximo de archivos abiertos | 4 |
| Formateo automático en caso de error | **Desactivado**: la aplicación de fábrica nunca debe formatear una tarjeta del usuario |
| Comprobación del estado del disco | Activada |
| Liberación del bus SPI al desmontar | **No**: el bus se mantiene activo entre operaciones (consulte [Decisiones de diseño](#decisiones-de-diseño)) |
| Tareas de RTOS | Ninguna: todas las operaciones se ejecutan de forma sincrónica en la tarea principal de fábrica |

---

## Posición del módulo en la aplicación de fábrica

Este submódulo de almacenamiento es uno de los cinco submódulos que juntos componen [esp32s3_hmi43v3_factory_app](esp32s3_hmi43v3_factory_app.md):

```mermaid
graph TD
    FACTORY["esp32s3_hmi43v3_factory_app"]

    FACTORY --> MAIN["esp32s3_hmi43v3_factory_app_main\nmain.c - orquestación del menú, lógica OTA"]
    FACTORY --> DISPLAY["esp32s3_hmi43v3_factory_app_display\ngfx.c + rm68120.c - framebuffer y controlador LCD i80"]
    FACTORY --> INPUT["esp32s3_hmi43v3_factory_app_input\ntáctil / botones / encoder / zumbador (la mayoría son no-op en esta placa)"]
    FACTORY --> STORAGE["esp32s3_hmi43v3_factory_app_storage\nsdcard.c - montaje/desmontaje de la tarjeta SD por SPI"]
    FACTORY --> TOOLS["esp32s3_hmi43v3_factory_app_tools\nflash_all.py / flash_factory.py / herramientas de fuentes y de instantáneas"]

    MAIN -->|"sdcard_mount()\nsdcard_unmount()"| STORAGE
    MAIN -. "fopen / fread / fwrite\nmediante POSIX VFS" .-> STORAGE

    style STORAGE fill:#d0e8ff,stroke:#2277cc,color:#000
```

> Solo `main.c` llama a este módulo. Los submódulos de pantalla y de entrada no tienen dependencia de almacenamiento.

---

## Arquitectura

```mermaid
graph LR
    subgraph "Aplicación de fábrica (tarea principal)"
        MAIN["main.c\napp_main / probe_sd_files\naction_sd_update\naction_sd_update_res"]
    end

    subgraph "esp32s3_hmi43v3_factory_app_storage (sdcard.c)"
        SDMOUNT["sdcard_mount()"]
        SDUNMOUNT["sdcard_unmount()"]
        STATE["Estado del módulo\nsdmmc_card_t *card\nbool spi_bus_inited"]
    end

    subgraph "Controladores ESP-IDF"
        SPIDRV["spi_bus_initialize()\nSPI_DMA_CH_AUTO"]
        VFSFAT["esp_vfs_fat_sdspi_mount()\nesp_vfs_fat_sdcard_unmount()"]
        SDSPI["driver/sdspi_host\nsdmmc_cmd"]
        POSIX["POSIX VFS\n(fopen / fread / fclose)"]
    end

    subgraph "Hardware"
        SPIBUS["Bus SPI\n(SD_SPI_HOST)"]
        SDCARD["Tarjeta MicroSD\nFAT32"]
    end

    MAIN -->|"sdcard_mount()"| SDMOUNT
    MAIN -->|"sdcard_unmount()"| SDUNMOUNT
    MAIN -. "fopen / fread mediante VFS" .-> POSIX
    SDMOUNT --> STATE
    SDUNMOUNT --> STATE
    SDMOUNT --> SPIDRV
    SDMOUNT --> VFSFAT
    SDUNMOUNT --> VFSFAT
    VFSFAT --> SDSPI
    VFSFAT --> POSIX
    SPIDRV --> SPIBUS
    SDSPI --> SPIBUS
    SPIBUS --> SDCARD
```

---

## Relaciones entre componentes

```mermaid
classDiagram
    class sdcard_storage {
        -sdmmc_card_t* card
        -bool spi_bus_inited
        +sdcard_mount() esp_err_t
        +sdcard_unmount() void
    }

    class hw_config {
        <<header>>
        +SD_MOSI : gpio_num_t
        +SD_MISO : gpio_num_t
        +SD_CLK  : gpio_num_t
        +SD_CS   : gpio_num_t
        +SD_SPI_HOST : spi_host_device_t
        +SD_FREQ_KHZ : int
        +SD_MOUNT_POINT : const char*
    }

    class factory_app_main {
        +probe_sd_files()
        +action_sd_update()
        +action_sd_update_res()
    }

    class esp_vfs_fat {
        <<ESP-IDF>>
        +esp_vfs_fat_sdspi_mount()
        +esp_vfs_fat_sdcard_unmount()
    }

    class sdspi_host {
        <<ESP-IDF>>
        +spi_bus_initialize()
        +SDSPI_HOST_DEFAULT()
        +SDSPI_DEVICE_CONFIG_DEFAULT()
    }

    sdcard_storage ..> hw_config : lee la configuración de pines
    sdcard_storage --> esp_vfs_fat : monta el sistema de archivos FAT
    sdcard_storage --> sdspi_host : inicializa el bus SPI
    factory_app_main --> sdcard_storage : llama a mount / unmount
    factory_app_main ..> esp_vfs_fat : usa VFS (fopen / fread)
```

---

## Configuración de hardware

Todas las asignaciones de GPIO y las constantes de temporización se definen en `hw_config.h` (cabecera específica de la placa, que no forma parte de este submódulo). Este módulo solo hace referencia a las siguientes macros:

| Constante | Función |
|----------|------|
| `SD_MOSI` | Salida de datos SPI hacia la tarjeta SD |
| `SD_MISO` | Entrada de datos SPI desde la tarjeta SD |
| `SD_CLK` | Reloj SPI |
| `SD_CS` | Selección de chip de la tarjeta SD (activo en bajo) |
| `SD_SPI_HOST` | Identificador de host SPI de ESP-IDF (p. ej. `SPI2_HOST`) |
| `SD_FREQ_KHZ` | Frecuencia máxima del reloj SPI para el acceso a la SD, en kHz |
| `SD_MOUNT_POINT` | Ruta de montaje de VFS (p. ej. `"/sdcard"`) |

El bus SPI se configura con `max_transfer_sz = 4096` bytes y `SPI_DMA_CH_AUTO` para la selección automática del canal DMA.

> **Contexto de la placa:** en la HMI43V3, la pantalla RM68120 utiliza un **bus paralelo i80 de 16 bits**, no SPI. Por lo tanto, la tarjeta SD es el único dispositivo SPI del periférico `SD_SPI_HOST`. Consulte [esp32s3_hmi43v3_bsp](esp32s3_hmi43v3_bsp.md) para ver las asignaciones físicas de los pines.

### Parámetros de montaje FAT de VFS

| Parámetro | Valor | Justificación |
|-----------|-------|-----------|
| `format_if_mount_failed` | `false` | Nunca debe reformatear de forma silenciosa la tarjeta de un técnico |
| `max_files` | `4` | Suficiente para el flujo de trabajo de fábrica (firmware + recursos + un manejador de reserva) |
| `allocation_unit_size` | `0` | Utiliza el tamaño de clúster predeterminado del sistema de archivos |
| `disk_status_check_enable` | `true` | Permite la verificación de presencia de la tarjeta a nivel de hardware |

---

## Referencia de la API

### `sdcard_mount`

```c
esp_err_t sdcard_mount(void);
```

Monta la tarjeta SD como un VFS FAT en `SD_MOUNT_POINT`.

**Comportamiento:**

1. **Guardia idempotente** — si `card != NULL`, la función devuelve `ESP_OK` de inmediato sin reinicializar nada.
2. Inicializa el bus SPI en la primera llamada mediante `spi_bus_initialize()` con `SPI_DMA_CH_AUTO`. En llamadas posteriores (tras un desmontaje) el paso de inicialización se omite porque `spi_bus_inited` sigue siendo `true`.
3. Configura el dispositivo SDSPI con el pin CS y la frecuencia de la placa tomados de `hw_config.h`.
4. Llama a `esp_vfs_fat_sdspi_mount()` para registrar la tarjeta en el VFS en `SD_MOUNT_POINT`.
5. Cuando `FACTORY_LOG_LEVEL` es distinto de cero, muestra la geometría de la tarjeta mediante `sdmmc_card_print_info()`.

**Valores de retorno:**

| Valor | Significado |
|-------|---------|
| `ESP_OK` | La tarjeta se montó correctamente (o ya estaba montada) |
| `ESP_ERR_*` (de `spi_bus_initialize`) | Falló la inicialización del bus SPI — registrado con `ESP_LOGE` |
| `ESP_ERR_*` (de `esp_vfs_fat_sdspi_mount`) | Falló el montaje FAT (p. ej. tarjeta ausente) — registrado con `ESP_LOGW` |

**Responsabilidad del llamador:** El valor de retorno debe comprobarse siempre antes de realizar cualquier E/S de archivos en `SD_MOUNT_POINT`.

---

### `sdcard_unmount`

```c
void sdcard_unmount(void);
```

Desmonta el VFS de FAT y libera el identificador interno de la tarjeta.

**Comportamiento:**

1. Si `card == NULL` (no está montada), la función no hace nada y retorna silenciosamente.
2. Llama a `esp_vfs_fat_sdcard_unmount()` y establece `card = NULL`.
3. **No libera el bus SPI.** `spi_bus_inited` sigue siendo `true`, de modo que el bus ya inicializado se puede reutilizar en la siguiente llamada a `sdcard_mount()` sin la sobrecarga de volver a inicializarlo.

---

## Estado estático

| Variable | Tipo | Propósito |
|----------|------|---------|
| `card` | `sdmmc_card_t *` | Identificador devuelto por `esp_vfs_fat_sdspi_mount`; `NULL` cuando está desmontada |
| `spi_bus_inited` | `bool` | Evita la doble inicialización del bus SPI en ciclos repetidos de montaje/desmontaje |

Ambas variables son estáticas a nivel de archivo, lo que convierte al módulo en un singleton, adecuado para esta aplicación de fábrica de tarea única.

---

## Modelo de estados

```mermaid
stateDiagram-v2
    [*] --> UNINITIALIZED : encendido\ncard=NULL, spi_bus_inited=false

    UNINITIALIZED --> BUS_INIT_FAILED : spi_bus_initialize() != ESP_OK
    BUS_INIT_FAILED --> UNINITIALIZED : el llamador vuelve a intentar sdcard_mount()

    UNINITIALIZED --> BUS_READY : spi_bus_initialize() == ESP_OK\nspi_bus_inited = true

    BUS_READY --> MOUNT_FAILED : esp_vfs_fat_sdspi_mount() != ESP_OK
    MOUNT_FAILED --> BUS_READY : el llamador vuelve a intentar sdcard_mount()

    BUS_READY --> MOUNTED : esp_vfs_fat_sdspi_mount() == ESP_OK\ncard != NULL

    MOUNTED --> MOUNTED : sdcard_mount() se vuelve a llamar\n(devuelve ESP_OK inmediatamente)

    MOUNTED --> BUS_READY : sdcard_unmount()\ncard = NULL\nspi_bus_inited permanece en true

    BUS_READY --> MOUNTED : sdcard_mount() se vuelve a intentar\n(omite spi_bus_initialize)
```

| Estado | `card` | `spi_bus_inited` |
|-------|--------|-----------------|
| `UNINITIALIZED` | `NULL` | `false` |
| `BUS_READY` | `NULL` | `true` |
| `MOUNTED` | puntero válido | `true` |

---

## Flujo de datos

### Secuencia de montaje

```mermaid
sequenceDiagram
    participant MAIN as main.c
    participant STORE as sdcard.c
    participant SPIDRV as spi_master
    participant FATDRV as esp_vfs_fat

    MAIN->>STORE: sdcard_mount()
    alt ya montada (card != NULL)
        STORE-->>MAIN: ESP_OK (no-op)
    else primer montaje o remontaje después de desmontar
        alt bus SPI aún no inicializado
            STORE->>SPIDRV: spi_bus_initialize(SD_SPI_HOST, bus_cfg, SPI_DMA_CH_AUTO)
            SPIDRV-->>STORE: ESP_OK / error
            alt error
                STORE-->>MAIN: devolver error (ESP_LOGE)
            end
            Note over STORE: spi_bus_inited = true
        end
        STORE->>FATDRV: esp_vfs_fat_sdspi_mount(SD_MOUNT_POINT, host, slot, mount_cfg, &card)
        FATDRV-->>STORE: ESP_OK / error
        alt error
            STORE-->>MAIN: devolver error (ESP_LOGW)
        else éxito
            Note over STORE: card != NULL
            STORE-->>MAIN: ESP_OK
        end
    end
```

### Secuencia de desmontaje

```mermaid
sequenceDiagram
    participant MAIN as main.c
    participant STORE as sdcard.c
    participant FATDRV as esp_vfs_fat

    MAIN->>STORE: sdcard_unmount()
    alt card == NULL
        Note over STORE: no-op, retorno silencioso
    else card está montada
        STORE->>FATDRV: esp_vfs_fat_sdcard_unmount(SD_MOUNT_POINT, card)
        FATDRV-->>STORE: (void)
        Note over STORE: card = NULL\nspi_bus_inited permanece en true
        STORE-->>MAIN: (void)
    end
```

---

## Patrones de uso en la aplicación de fábrica

La tarjeta SD nunca se mantiene montada de forma permanente. Cada consumidor de `main.c` sigue el mismo patrón de **montaje → uso → desmontaje**:

```mermaid
flowchart TD
    START([Acción del usuario o inicio])
    PROBE["probe_sd_files()"]
    FW_UPDATE["action_sd_update()"]
    RES_UPDATE["action_sd_update_res()"]

    MOUNT["sdcard_mount()"]
    CHECK{¿Montaje correcto?}
    USE["fopen / fread / fwrite\n(POSIX mediante VFS en SD_MOUNT_POINT)"]
    UNMOUNT["sdcard_unmount()"]
    ERR["Mostrar el estado de error en la pantalla\n(texto en rojo)"]

    START --> PROBE & FW_UPDATE & RES_UPDATE
    PROBE & FW_UPDATE & RES_UPDATE --> MOUNT
    MOUNT --> CHECK
    CHECK -- No --> ERR
    CHECK -- Sí --> USE
    USE --> UNMOUNT
```

### Resumen de los llamadores

| Llamador en `main.c` | Cuándo se invoca | Propósito de la tarjeta SD |
|--------------------|--------------|-----------------|
| `probe_sd_files()` | Al inicio y después de ciertas rutas de recuperación ante fallos | Detecta la presencia de `esp3dfw.bin` / `ui_resources.bin` para habilitar o atenuar elementos del menú; desmonta inmediatamente después del escaneo |
| `action_sd_update()` | El usuario toca Confirmar (✓) en "SD → app0" o "SD → app1" | Lee `esp3dfw.bin` en bloques de 1 KB mediante `fread` y escribe en la partición OTA mediante `esp_ota_write`; la renombra a `.ok` / `.bad` al finalizar |
| `action_sd_update_res()` | El usuario toca Confirmar (✓) en "SD → resources" | Lee `ui_resources.bin`, valida la cabecera de compilación de 16 bytes y escribe directamente en la partición de datos `ui_resources` mediante `esp_partition_write` |

---

## Flujo del proceso de operación de grabación

Este diagrama muestra cómo el módulo de almacenamiento participa en el flujo completo de actualización del firmware, desde la selección en el menú del usuario hasta el reinicio:

```mermaid
flowchart TD
    A([El usuario selecciona la actualización de firmware por SD]) --> B["sdcard_mount()"]
    B --> C{¿Montaje correcto?}
    C -- No --> D["Mostrar 'No SD card!'\n(sdcard_unmount no hace nada)"]
    C -- Sí --> E["fopen(esp3dfw.bin)"]
    E --> F{¿Archivo encontrado?}
    F -- No --> G["Mostrar 'No esp3dfw.bin!'\nfclose\nsdcard_unmount()"]
    F -- Sí --> I["Validar el tamaño del archivo\nfrente al tamaño de la partición de destino"]
    I --> J{¿Tamaño válido?}
    J -- No --> K["Mostrar 'Invalid size!'\nfclose\nsdcard_unmount()"]
    J -- Sí --> L["esp_ota_begin()"]
    L --> M["Bucle: fread de un fragmento de 1 KB\n-> esp_ota_write\n-> draw_progress()"]
    M --> N{¿Se han escrito todos los bytes?}
    N -- error --> O["esp_ota_abort()\nfclose\nsdcard_unmount()"]
    N -- Sí --> P["esp_ota_end()\nesp_ota_set_boot_partition()"]
    P --> Q["fclose\nRenombrar a esp3dfw.ok\nsdcard_unmount()"]
    Q --> R["esp_restart()"]
```

---

## Registro

| Macro | Visibilidad | Se usa para |
|-------|-----------|---------|
| `FACTORY_LOGD(TAG, ...)` | Solo cuando `FACTORY_LOG_LEVEL != 0` | Progreso detallado: montaje iniciado, ruta montada, guarda de ya montado, desmontado |
| `ESP_LOGE(TAG, ...)` | Siempre | Errores fatales: fallo en la inicialización del bus SPI |
| `ESP_LOGW(TAG, ...)` | Siempre | Advertencias no fatales: fallo en el montaje FAT (tarjeta ausente o ilegible) |
| `sdmmc_card_print_info(stdout, card)` | Solo cuando `FACTORY_LOG_LEVEL != 0` | Imprime la geometría de la tarjeta (capacidad, clase de velocidad, ancho de bus) cuando el montaje se realiza correctamente |

### Silencio de la pila SD

Al iniciar la aplicación, `factory_log_silence_sd_stack()` (en `factory_log.h`) establece todas las etiquetas de registro del subsistema SD de ESP-IDF en `ESP_LOG_NONE`:

```
sdmmc, vfs_fat_sdmmc, sdmmc_periph, sdmmc_req,
sdmmc_common, fatfs, sdspi, sd_diskio
```

Esto evita que la salida de inicialización detallada de la pila SD de ESP-IDF sature la consola de la aplicación de fábrica. Los errores del propio `sdcard.c` siguen siendo siempre visibles porque usan `ESP_LOGE` / `ESP_LOGW` directamente: esos omiten el filtro por etiqueta aplicado a los controladores del SDK.

---

## Decisiones de diseño

### Bus SPI retenido después del desmontaje

El bus SPI se inicializa una sola vez en la primera llamada a `sdcard_mount()` y **nunca se libera**, ni siquiera después de `sdcard_unmount()`. El comentario en línea del código fuente dice:

> *"Mantener el bus SPI inicializado — liberarlo puede interferir con el SPI del TFT. El bus se reutilizará en el próximo montaje."*

**Nota específica de la placa:** En la HMI43V3, la pantalla RM68120 utiliza un **bus paralelo i80** (no SPI), por lo que no hay ningún dispositivo TFT compitiendo por `SD_SPI_HOST`. El comentario en línea proviene de la plantilla común de la aplicación de fábrica que comparten todas las placas de la colección BSP (en placas como `esp32s3_bzm_tft35_gt911`, la pantalla ST7796 sí comparte el periférico SPI — vea [esp32s3_bzm_tft35_gt911_factory_app_storage](esp32s3_bzm_tft35_gt911_factory_app_storage.md)). En esta placa, retener el bus sigue siendo el enfoque correcto porque:

1. Evita la sobrecarga de `spi_bus_initialize()` en cada ciclo de montaje/desmontaje (se llama varias veces durante una sola sesión de fábrica).
2. Mantiene un patrón de código coherente y predecible en todas las placas, sin ramas `#ifdef` específicas de cada placa en este archivo de plantilla compartido.

### Sin formateo automático

`format_if_mount_failed = false` garantiza que la aplicación de fábrica nunca destruya accidentalmente el contenido de la tarjeta SD. Normalmente se trata de una tarjeta del técnico que puede contener binarios de firmware para varias variantes de placa.

### Montaje/desmontaje bajo demanda

La tarjeta SD se monta solo durante la duración de cada operación individual y se desmonta inmediatamente después. Esto:

- Mantiene inactiva la capa FAT durante el renderizado intensivo de pantalla (los redibujados del menú de fábrica se controlan mediante DMA i80, sin relación con la SD).
- Evita dejar la tarjeta en un estado inconsistente si la placa pierde alimentación a mitad de la operación.
- Permite que la ruta del VFS refleje con claridad la presencia de la tarjeta: quienes reciben un error de montaje saben que la tarjeta está ausente en lugar de descubrirlo a mitad de una lectura.

### Guardia de montaje idempotente

La comprobación `card != NULL` al inicio de `sdcard_mount()` hace que la función se pueda llamar varias veces con seguridad, sin reinicializar dos veces la capa FAT. `probe_sd_files()` se llama al arrancar y después de ciertas rutas de recuperación de fallos; quienes la llaman no necesitan seguir el estado del montaje por su cuenta.

---

## Módulos relacionados

| Módulo | Relación |
|--------|-------------|
| [esp32s3_hmi43v3_factory_app_main](esp32s3_hmi43v3_factory_app_main.md) | Único llamador — invoca `sdcard_mount()` / `sdcard_unmount()` y realiza todas las operaciones de E/S de archivos POSIX mediante el VFS (`probe_sd_files`, `action_sd_update`, `action_sd_update_res`) |
| [esp32s3_hmi43v3_factory_app_display](esp32s3_hmi43v3_factory_app_display.md) | Utiliza el bus paralelo i80 (no SPI); sin dependencia en tiempo de ejecución del bus SPI de este módulo |
| [esp32s3_hmi43v3_factory_app_input](esp32s3_hmi43v3_factory_app_input.md) | Sin dependencia directa; los eventos táctiles de `main.c` activan operaciones de la SD de forma indirecta |
| [esp32s3_hmi43v3_factory_app_tools](esp32s3_hmi43v3_factory_app_tools.md) | Scripts de grabación del lado del host que se usan para programar inicialmente los binarios residentes en la SD; sin dependencia en tiempo de ejecución |
| [esp32s3_hmi43v3_bsp](esp32s3_hmi43v3_bsp.md) | Proporcina `hw_config.h` con las macros de pines y frecuencia `SD_*` que se consumen aquí |
| [esp32s3_hmi43v3_factory_app](esp32s3_hmi43v3_factory_app.md) | Módulo principal — contexto completo de la aplicación de fábrica, incluida la distribución de particiones, la interacción con el bootloader, el diseño de la pantalla i80 y el flujo de trabajo OTA |
| [pibot_pendant_v1_0_factory_app_storage](pibot_pendant_v1_0_factory_app_storage.md) | Módulo análogo en el mando PiBot (mismo patrón SPI-FAT; esa placa tiene zumbador, codificador y botones físicos) |
| [esp32s3_bzm_tft35_gt911_factory_app_storage](esp32s3_bzm_tft35_gt911_factory_app_storage.md) | Hermano más cercano — misma plantilla de implementación; la pantalla comparte el bus SPI, y por eso el comentario sobre el bus retenido hace referencia al SPI de la TFT |
| [esp32s3_8048s070c_factory_app_storage](esp32s3_8048s070c_factory_app_storage.md) | Módulo análogo en la placa de pantalla RGB de 7" |
