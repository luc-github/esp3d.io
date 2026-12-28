---
title: "esp32s3_bzm_tft35_gt911_factory_app_storage"
---

# esp32s3_bzm_tft35_gt911_factory_app_storage

Controlador de almacenamiento de la tarjeta SD para la aplicación de fábrica/restauración ESP32-S3 BZM TFT3.5" GT911. Este módulo proporciona el único punto de acceso al almacenamiento externo que utiliza la aplicación de fábrica para montar la tarjeta SD mediante SPI, leer de ella el firmware y los archivos binarios de recursos de la interfaz, y desmontarla limpiamente después de cada operación.

---

## Descripción general

El módulo de almacenamiento es un subsistema de un solo archivo (`sdcard.c`) que agrupa la pila `sdspi_host` + `esp_vfs_fat` de ESP-IDF en dos operaciones sencillas: **montar** y **desmontar**. Es mínimo de forma deliberada: toda la lógica de negocio (detección de archivos, escrituras OTA, grabación de particiones) reside en el módulo principal de la aplicación de fábrica. Este módulo se ocupa únicamente del ciclo de vida del bus SPI y del punto de montaje FAT-VFS.

### Características principales

| Propiedad | Valor |
|---|---|
| Interfaz | SPI (`sdspi_host`) |
| Sistema de archivos | FAT mediante `esp_vfs_fat` |
| Punto de montaje | Definido por `SD_MOUNT_POINT` en `hw_config.h` |
| Máximo de archivos abiertos | 4 |
| Autoformato en caso de error | Desactivado |
| Comprobación del estado del disco | Activada |
| Liberación del bus SPI al desmontar | **No**: el bus se mantiene activo para no interferir con la pantalla TFT |

---

## Arquitectura

El módulo de almacenamiento se sitúa dentro de la capa de la aplicación de fábrica, un nivel por debajo de la lógica principal de orquestación y un nivel por encima de los controladores SPI / FAT de ESP-IDF.

```mermaid
graph TD
    subgraph Factory_Application ["Aplicación de fábrica - esp32s3_bzm_tft35_gt911_factory_app"]
        MAIN["main.c\n(orquestador de la aplicación)"]
        STORAGE["sdcard.c\n← este módulo →\nsdcard_mount()\nsdcard_unmount()"]
        DISPLAY["gfx.c + st7796.c\n(pantalla)"]
        INPUT["buttons.c + encoder.c\ntouch.c + buzzer.c\n(entrada)"]
    end

    subgraph ESP_IDF_Drivers ["Controladores de ESP-IDF"]
        SPI_DRV["spi_master / sdspi_host"]
        FAT_DRV["esp_vfs_fat\nsdmmc_cmd"]
        VFS["POSIX VFS\n(fopen / fread / fclose)"]
    end

    SD_HW["tarjeta SD\n(SPI)"]

    MAIN -->|"sdcard_mount()\nsdcard_unmount()"| STORAGE
    STORAGE --> SPI_DRV
    STORAGE --> FAT_DRV
    FAT_DRV --> VFS
    SPI_DRV --> SD_HW
    MAIN -->|"fopen / fread / fwrite\nmediante VFS"| VFS
```

### Posición del módulo dentro de la jerarquía de placas

```mermaid
graph LR
    BSP["esp32s3_bzm_tft35_gt911_bsp\n(board_init, LVGL, táctil)"]
    FACTORY["esp32s3_bzm_tft35_gt911\n_factory_app"]
    MAIN_MOD["_factory_app_main"]
    DISPLAY_MOD["_factory_app_display"]
    INPUT_MOD["_factory_app_input"]
    STORAGE_MOD["_factory_app_storage ◄"]
    TOOLS_MOD["_factory_app_tools"]

    FACTORY --> MAIN_MOD
    FACTORY --> DISPLAY_MOD
    FACTORY --> INPUT_MOD
    FACTORY --> STORAGE_MOD
    FACTORY --> TOOLS_MOD
    BSP -.->|"BSP de ejecución normal\n(binario independiente)"| FACTORY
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
        <<cabecera>>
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
    factory_app_main ..> esp_vfs_fat : usa VFS (fopen/fread)
```

---

## Referencia de API

### `sdcard_mount`

```c
esp_err_t sdcard_mount(void);
```

Monta la tarjeta SD en `SD_MOUNT_POINT` mediante SPI.

**Comportamiento:**

1. Devuelve `ESP_OK` de inmediato si ya está montada — protección idempotente mediante `card != NULL`.
2. Inicializa el bus SPI (`spi_bus_initialize`) una sola vez — protegido por `spi_bus_inited`; las llamadas posteriores omiten este paso.
3. Configura el dispositivo SDSPI con `SD_CS` y `SD_SPI_HOST`.
4. Monta mediante `esp_vfs_fat_sdspi_mount` con la siguiente política:
   - `format_if_mount_failed = false` — nunca formatea la tarjeta de forma destructiva
   - `max_files = 4`
   - `disk_status_check_enable = true`
5. Muestra la información de la tarjeta en `stdout` cuando `FACTORY_LOG_LEVEL` es distinto de cero.

**Devuelve:** `ESP_OK` en caso de éxito, o el primer fallo `esp_err_t` procedente de la inicialización del bus SPI o del montaje FAT.

**Manejo de errores:** Los errores se registran con `ESP_LOGE` (siempre visibles). Quien llama a la función comprueba el valor devuelto y muestra mensajes de estado al usuario mediante el módulo de pantalla.

---

### `sdcard_unmount`

```c
void sdcard_unmount(void);
```

Desmonta la tarjeta SD y libera la capa FAT, pero **conserva deliberadamente el bus SPI**.

**Comportamiento:**

1. No hace nada si `card == NULL`.
2. Llama a `esp_vfs_fat_sdcard_unmount(SD_MOUNT_POINT, card)` y restablece `card = NULL`.
3. **No** llama a `spi_bus_free`; esto es intencionado para evitar conflictos con el controlador de la pantalla TFT ST7796, que comparte o depende del mismo estado del periférico SPI. El bus sigue disponible para volver a usarse en la siguiente llamada a `sdcard_mount`.

---

## Estado estático

| Variable | Tipo | Propósito |
|---|---|---|
| `card` | `sdmmc_card_t *` | Manuscrito devuelto por `esp_vfs_fat_sdspi_mount`; `NULL` cuando está desmontada |
| `spi_bus_inited` | `bool` | Evita la doble inicialización del bus SPI en ciclos repetidos de montaje/desmontaje |

Ambas variables son estáticas del archivo, lo que convierte todo el módulo en un singleton: adecuado para esta aplicación de fábrica de una sola tarea.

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
        STORE-->>MAIN: ESP_OK (sin efecto)
    else primer montaje / remontaje tras desmontaje
        alt bus SPI aún no inicializado
            STORE->>SPIDRV: spi_bus_initialize(SD_SPI_HOST, bus_cfg, SPI_DMA_CH_AUTO)
            SPIDRV-->>STORE: ESP_OK / error
        end
        STORE->>FATDRV: esp_vfs_fat_sdspi_mount(SD_MOUNT_POINT, host, slot, mount_cfg, &card)
        FATDRV-->>STORE: ESP_OK / error
        STORE-->>MAIN: ESP_OK / error
    end
```

### Secuencia de desmontaje

```mermaid
sequenceDiagram
    participant MAIN as main.c
    participant STORE as sdcard.c
    participant FATDRV as esp_vfs_fat

    MAIN->>STORE: sdcard_unmount()
    alt card != NULL
        STORE->>FATDRV: esp_vfs_fat_sdcard_unmount(SD_MOUNT_POINT, card)
        FATDRV-->>STORE: (void)
        STORE->>STORE: card = NULL
        Note over STORE: spi_bus_inited permanece en true\nEl bus SPI sigue activo
    end
    STORE-->>MAIN: (void)
```

---

## Patrones de uso en la aplicación de fábrica

La tarjeta SD nunca permanece montada de forma permanente. Cada consumidor de `main.c` sigue el mismo patrón de **montaje → uso → desmontaje**:

```mermaid
flowchart TD
    START([Acción del usuario / inicio])
    PROBE["probe_sd_files()"]
    FW_UPDATE["action_sd_update()"]
    RES_UPDATE["action_sd_update_res()"]

    MOUNT["sdcard_mount()"]
    CHECK{¿Montaje correcto?}
    USE["fopen / fread / fwrite\n(POSIX mediante VFS)"]
    UNMOUNT["sdcard_unmount()"]
    ERR["Mostrar el error en la pantalla\nColor ROJO"]

    START --> PROBE & FW_UPDATE & RES_UPDATE
    PROBE & FW_UPDATE & RES_UPDATE --> MOUNT
    MOUNT --> CHECK
    CHECK -- No --> ERR
    CHECK -- Sí --> USE
    USE --> UNMOUNT
```

### Resumen de los llamadores

| Llamador en `main.c` | Cuándo se invoca | Propósito |
|---|---|---|
| `probe_sd_files()` | Al inicio y después de cualquier operación de grabación fallida | Detecta la presencia de `esp3dfw.bin` / `ui_resources.bin` para habilitar o atenuar elementos del menú |
| `action_sd_update()` | El usuario selecciona "SD → app0" o "SD → app1" | Lee `esp3dfw.bin` y lo escribe en la partición OTA de destino en bloques de 1 KB mediante `esp_ota_write`; llama a `sdcard_unmount` tras el éxito o el fracaso |
| `action_sd_update_res()` | El usuario selecciona "SD → resources" | Lee `ui_resources.bin` y lo escribe directamente en la partición de datos `ui_resources` mediante `esp_partition_write`; valida la cabecera de compilación de 16 bytes antes de la grabación |

---

## Flujo del proceso de grabación

Este diagrama muestra cómo el módulo de almacenamiento participa en el flujo completo de actualización del firmware:

```mermaid
flowchart TD
    A([El usuario selecciona la actualización SD]) --> B["sdcard_mount()"]
    B --> C{¿Montaje correcto?}
    C -- No --> D["Mostrar el estado 'No SD card!'"]
    C -- Sí --> E["fopen(esp3dfw.bin)"]
    E --> F{¿Archivo encontrado?}
    F -- No --> G["Mostrar el estado 'No esp3dfw.bin!'"]
    G --> H["sdcard_unmount()"]
    F -- Sí --> I["Validar el tamaño del archivo\nfrente al tamaño de la partición"]
    I --> J{¿Tamaño válido?}
    J -- No --> K["Mostrar el estado 'Invalid size!'\nsdcard_unmount()"]
    J -- Sí --> L["esp_ota_begin()"]
    L --> M["Bucle: fread de un fragmento de 1 KB\n→ esp_ota_write\n→ draw_progress()"]
    M --> N{¿Se han escrito todos los bytes?}
    N -- error --> O["esp_ota_abort()\nfclose\nsdcard_unmount()"]
    N -- Sí --> P["esp_ota_end()\nesp_ota_set_boot_partition()"]
    P --> Q["fclose\nRenombrar a esp3dfw.ok\nsdcard_unmount()"]
    Q --> R["esp_restart()"]
```

---

## Registro

El registro en este módulo sigue la convención de la factory app:

| Macro | Visibilidad | Se usa para |
|---|---|---|
| `FACTORY_LOGD(TAG, ...)` | Solo cuando `FACTORY_LOG_LEVEL != 0` | Progreso detallado: montaje iniciado, ruta montada, desmontado |
| `ESP_LOGE(TAG, ...)` | Siempre | Errores fatales: fallo en la inicialización del bus SPI, fallo de montaje |
| `ESP_LOGW(TAG, ...)` | Siempre | Advertencias no fatales: montaje fallido (tarjeta ausente) |

### Silenciar la pila SD

Al iniciar la aplicación, `factory_log_silence_sd_stack()` (en `factory_log.h`) establece todas las etiquetas de registro del subsistema SD de ESP-IDF a `ESP_LOG_NONE`:

```
sdmmc, vfs_fat_sdmmc, sdmmc_periph, sdmmc_req,
sdmmc_common, fatfs, sdspi, sd_diskio
```

Esto evita que la salida detallada de inicialización de la pila SD de ESP-IDF sature la consola de la factory app. Los errores del propio `sdcard.c` siguen emitiéndose porque usan `ESP_LOGE` / `ESP_LOGW` directamente: esos no se suprimen con el filtro por etiqueta aplicado a los controladores del SDK.

---

## Decisiones de diseño

### Bus SPI conservado tras el desmontaje

El bus SPI inicializado para la tarjeta SD nunca se libera, ni siquiera después de `sdcard_unmount`. Esto está documentado directamente en el código fuente:

> *"Mantener el bus SPI inicializado — liberarlo puede interferir con el SPI del TFT. El bus se reutilizará en el próximo montaje."*

El controlador de la pantalla ST7796 (`st7796.c`) en la misma factory app también usa SPI. Llamar a `spi_bus_free` entre accesos a la SD arriesga a interrumpir el periférico de la pantalla. Conservar el bus es el compromiso correcto en este contexto de factory de tarea única y con recursos limitados, donde no hay una capa externa de arbitraje de recursos.

### Sin formateo automático

`format_if_mount_failed = false` garantiza que la factory app nunca destruya accidentalmente el contenido de la tarjeta SD. Esto es crítico: la tarjeta SD suele ser una tarjeta del técnico que puede contener varios binarios de firmware para distintas placas.

### Montaje / desmontaje bajo demanda

La tarjeta SD se monta solo durante la duración de cada operación y se desmonta inmediatamente después. Esto mantiene inactiva la capa FAT durante el renderizado intensivo en pantalla y evita dejar la tarjeta en un estado inconsistente si la placa pierde alimentación a mitad de la operación.

### Guarda de montaje idempotente

La comprobación `card != NULL` al inicio de `sdcard_mount` hace que la función sea segura de llamar varias veces sin reinicializar dos veces la capa FAT. Esto importa porque `probe_sd_files` se llama tanto al inicio como después de ciertas rutas de recuperación ante fallos: quienes la llaman no necesitan seguir el estado del montaje por su cuenta.

---

## Configuración de hardware

Todas las asignaciones de pines y los parámetros del bus están centralizados en `hw_config.h`. El módulo de almacenamiento lee las siguientes constantes:

| Constante | Función |
|---|---|
| `SD_MOSI` | Salida de datos SPI hacia la tarjeta SD |
| `SD_MISO` | Entrada de datos SPI desde la tarjeta SD |
| `SD_CLK` | Reloj SPI |
| `SD_CS` | Selección de chip de la tarjeta SD (activa en nivel bajo) |
| `SD_SPI_HOST` | Identificador del host SPI de ESP-IDF (p. ej. `SPI2_HOST`) |
| `SD_FREQ_KHZ` | Frecuencia máxima del reloj SPI para el acceso a la SD |
| `SD_MOUNT_POINT` | Ruta de montaje del VFS (p. ej. `"/sdcard"`) |

El bus SPI se configura con `max_transfer_sz = 4096` bytes y `SPI_DMA_CH_AUTO` para la selección automática del canal DMA.

---

## Módulos relacionados

| Módulo | Relación |
|---|---|
| [esp32s3_bzm_tft35_gt911_factory_app_main](esp32s3_bzm_tft35_gt911_factory_app_main.md) | Consumidor directo — llama a `sdcard_mount` / `sdcard_unmount` y realiza todas las operaciones de E/S de archivos POSIX mediante el VFS |
| [esp32s3_bzm_tft35_gt911_factory_app_display](esp32s3_bzm_tft35_gt911_factory_app_display.md) | Comparte el periférico SPI (ST7796); el diseño intencionado de retención del bus SPI existe debido a esta co-dependencia |
| [esp32s3_bzm_tft35_gt911_factory_app_input](esp32s3_bzm_tft35_gt911_factory_app_input.md) | Sin dependencia directa; los eventos de entrada activan operaciones de SD de forma indirecta mediante `main.c` |
| [esp32s3_bzm_tft35_gt911_factory_app_tools](esp32s3_bzm_tft35_gt911_factory_app_tools.md) | Scripts de grabación en el lado del host utilizados para programar inicialmente los binarios basados en SD; sin dependencia en tiempo de ejecución de este módulo |
| [esp32s3_bzm_tft35_gt911_bsp](esp32s3_bzm_tft35_gt911_bsp.md) | Paquete de soporte de placa para el firmware de funcionamiento normal; no está activo durante la ejecución de la factory app |

Para el módulo de almacenamiento análogo en placas que comparten el mismo patrón de factory app, consulte:
- [pibot_pendant_v1_0_factory_app_storage](pibot_pendant_v1_0_factory_app_storage.md)
- [esp32s3_8048s070c_factory_app_storage](esp32s3_8048s070c_factory_app_storage.md)

Para un contexto más amplio de la factory app (distribución de particiones, interacción con el bootloader, flujo de trabajo OTA), consulte [`factory_app_technical_doc.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/factory_app_technical_doc.md).
