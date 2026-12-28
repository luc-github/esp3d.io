---
title: "esp32s3_8048s070c_factory_app_storage"
---

# esp32s3_8048s070c_factory_app_storage

## Introducción

El módulo `esp32s3_8048s070c_factory_app_storage` es la capa de almacenamiento en tarjeta SD para la aplicación de recuperación Factory en la placa **ESP32-S3 8048S070C** (800×480, panel táctil capacitivo de 7,0 pulgadas). Envuelve el VFS FAT de ESP-IDF sobre SDSPI en una API mínima de dos funciones — `sdcard_mount` / `sdcard_unmount` — que la lógica principal de la aplicación Factory llama siempre que necesita leer un binario de firmware o una imagen de recursos de UI desde una tarjeta SD.

El alcance de este módulo es intencionadamente reducido. Solo se ocupa de la configuración del bus SPI, del ciclo de vida del manejador de la tarjeta y del registro en el VFS. La E/S de archivos, la grabación OTA y el informe de progreso son gestionados exclusivamente por el módulo padre [`esp32s3_8048s070c_factory_app_main`](esp32s3_8048s070c_factory_app_main.md).

---

## Posición del módulo dentro de la aplicación Factory

La aplicación Factory está estructurada como cinco submódulos hermanos bajo el módulo padre `esp32s3_8048s070c_factory_app`. El módulo de almacenamiento es el único que se ocupa del almacenamiento masivo persistente:

```mermaid
graph TD
    FAP["esp32s3_8048s070c_factory_app"]

    FAP --> MAIN["esp32s3_8048s070c_factory_app_main<br/>(main.c - orquestación, OTA, menú)"]
    FAP --> DISP["esp32s3_8048s070c_factory_app_display<br/>(gfx.c - búfer de fotogramas, primitivas de dibujo)"]
    FAP --> INPUT["esp32s3_8048s070c_factory_app_input<br/>(botones, codificador, táctil, zumbador)"]
    FAP --> STORE["esp32s3_8048s070c_factory_app_storage<br/>(sdcard.c - montaje/desmontaje SPI SD) ◀ módulo actual"]
    FAP --> TOOLS["esp32s3_8048s070c_factory_app_tools<br/>(flash_all.py, flash_factory.py, …)"]

    style STORE fill:#2d5a27,color:#fff,stroke:#5a9e50
```

La capa BSP utilizada por el firmware **principal** (tarea de LVGL, táctil, vaciado de pantalla) reside en el módulo hermano [`esp32s3_8048s070c_bsp`](esp32s3_8048s070c_bsp.md); ese código **no** está activo durante la ejecución de la aplicación de fábrica.

---

## Archivos fuente

| Archivo | Rol |
|---|---|
| `boards/esp32s3_8048s070c/Factory/main/sdcard.c` | Implementación — inicialización del bus SPI, montaje FAT de VFS, ciclo de vida del identificador de la tarjeta |
| `boards/esp32s3_8048s070c/Factory/main/sdcard.h` | Cabecera pública — declara `sdcard_mount()` y `sdcard_unmount()` |
| `boards/esp32s3_8048s070c/Factory/main/hw_config.h` | Constantes de pines y de bus consumidas por `sdcard.c` |
| `boards/esp32s3_8048s070c/Factory/main/factory_log.h` | macro `FACTORY_LOGD` + `factory_log_silence_sd_stack()` |

---

## Configuración de hardware

Todas las constantes relacionadas con SD están definidas en `hw_config.h` y se consumen en tiempo de compilación desde `sdcard.c`. No se produce ninguna selección de pines en tiempo de ejecución.

### Asignación de pines SPI

| Señal | GPIO | Dirección |
|---|---|---|
| `SD_MOSI` | GPIO 11 | Host → Tarjeta |
| `SD_MISO` | GPIO 13 | Tarjeta → Host |
| `SD_CLK`  | GPIO 12 | Reloj |
| `SD_CS`   | GPIO 10 | Selección de chip (activo bajo) |

### Constantes de bus y de montaje

| Constante | Valor | Descripción |
|---|---|---|
| `SD_SPI_HOST` | `SPI2_HOST` | Identificador del periférico SPI de ESP-IDF |
| `SD_FREQ_KHZ` | `20000` (20 MHz) | Reloj SPI máximo para las transferencias SD |
| `SD_MOUNT_POINT` | `"/sdcard"` | Ruta de montaje de VFS para el acceso a archivos POSIX |

> **Nota sobre el uso compartido del bus SPI:** El bus SPI (`SPI2_HOST`) está dedicado exclusivamente a la tarjeta SD dentro de la aplicación de fábrica. El panel de 7 pulgadas utiliza una **interfaz RGB paralela de 16 bits** (driver EK9716), no SPI, por lo que no existe conflicto de bus entre la pantalla y la tarjeta SD en esta placa. Consulte [`esp32s3_8048s070c_factory_app_display`](esp32s3_8048s070c_factory_app_display.md) para ver la configuración del bus paralelo EK9716.

---

## Arquitectura: capas y dependencias

```mermaid
graph TD
    MAIN["App de fábrica principal\n(main.c)"]

    subgraph StorageModule["esp32s3_8048s070c_factory_app_storage"]
        SDAPI["sdcard_mount() / sdcard_unmount()"]
        STATE["Estado estático\ncard: sdmmc_card_t*\nspi_bus_inited: bool"]
    end

    subgraph ESPIDF["Controladores de ESP-IDF"]
        SDSPI["driver/sdspi_host\n(protocolo SPI↔SD)"]
        SPIDRV["driver/spi_common\n(bus SPI2_HOST)"]
        VFS["esp_vfs_fat\n(FAT sobre SD → VFS POSIX)"]
        SDMMC["sdmmc_cmd\n(información de la tarjeta / sdmmc_card_t)"]
    end

    HW["Hardware de la tarjeta SD\nGPIO 10/11/12/13"]
    HWCFG["hw_config.h\nConstantes de pin y frecuencia"]

    MAIN -->|"sdcard_mount()\nsdcard_unmount()"| SDAPI
    SDAPI --> STATE
    SDAPI --> SDSPI
    SDAPI --> SPIDRV
    SDAPI --> VFS
    SDAPI --> SDMMC
    SPIDRV --> HW
    HWCFG -.->|"constantes de tiempo de compilación"| SDAPI
```

---

## Referencia de la API

### `sdcard_mount()`

```c
esp_err_t sdcard_mount(void);
```

Monta la tarjeta SD en la ruta VFS `/sdcard` mediante SPI.

**Comportamiento:**
- Si la tarjeta ya está montada (`card != NULL`), devuelve `ESP_OK` de inmediato — es idempotente, se puede llamar varias veces sin problema.
- Si el bus SPI (`SPI2_HOST`) aún no se ha inicializado en esta sesión, llama a `spi_bus_initialize()` con las constantes de pines de `hw_config.h` y establece la marca interna `spi_bus_inited`.
- Configura la ranura del dispositivo SDSPI con `SD_CS` y `SD_SPI_HOST`.
- Configura el host con `SD_FREQ_KHZ` (máximo 20 MHz).
- Monta mediante `esp_vfs_fat_sdspi_mount()` con:
  - `format_if_mount_failed = false` — la aplicación de fábrica nunca formatea una tarjeta SD.
  - `max_files = 4` — límite conservador; durante las operaciones de grabación solo hay un archivo abierto a la vez.
  - `disk_status_check_enable = true` — habilita la detección de tarjeta presente.
- Si tiene éxito, registra la información de la tarjeta (solo cuando se define `FACTORY_LOG_LEVEL`).

**Devuelve:** `ESP_OK` si tiene éxito, o el código `esp_err_t` de la llamada de ESP-IDF que haya fallado.

---

### `sdcard_unmount()`

```c
void sdcard_unmount(void);
```

Desmonta la tarjeta SD del VFS.

**Comportamiento:**
- Llama a `esp_vfs_fat_sdcard_unmount(SD_MOUNT_POINT, card)` y establece el manejador `card` a `NULL`.
- **NO desinicializa el bus SPI.** El manejador del bus se mantiene vivo de forma intencionada entre ciclos de montaje/desmontaje para evitar interferencias con otros periféricos SPI. Consulte [Decisiones de diseño](#decisiones-de-diseño) más abajo.

---

## Estado interno

El módulo utiliza dos variables con ámbito de archivo (estáticas):

| Variable | Tipo | Valor inicial | Descripción |
|---|---|---|---|
| `card` | `sdmmc_card_t *` | `NULL` | Manejador de la tarjeta SD montada. `NULL` = no montada. |
| `spi_bus_inited` | `bool` | `false` | Indica si se ha llamado a `spi_bus_initialize()`. Evita reinicializarlo en las llamadas de montaje posteriores. |

---

## Flujo de datos: secuencia de montaje y operación de archivos

Este diagrama muestra el flujo completo desde una acción del menú de la factory-app, a través de este módulo, hasta el hardware de la tarjeta SD y de vuelta a la ruta de escritura OTA:

```mermaid
sequenceDiagram
    participant MAIN as main.c<br/>(Aplicación de fábrica principal)
    participant SD as sdcard.c<br/>(este módulo)
    participant SPIDRV as Controlador SPI<br/>(SPI2_HOST)
    participant VFS as ESP-IDF VFS FAT
    participant CARD as HW de la tarjeta SD

    Note over MAIN: El usuario selecciona 'SD → app0'

    MAIN->>SD: sdcard_mount()
    alt tarjeta ya montada
        SD-->>MAIN: ESP_OK (retorno inmediato)
    else primer montaje
        SD->>SPIDRV: spi_bus_initialize(SPI2_HOST, bus_cfg)
        SPIDRV-->>SD: ESP_OK
        SD->>VFS: esp_vfs_fat_sdspi_mount("/sdcard", ...)
        VFS->>CARD: Inicio de SPI + secuencia CMD0/CMD8/ACMD41
        CARD-->>VFS: Tarjeta lista
        VFS-->>SD: ESP_OK + sdmmc_card_t*
        SD-->>MAIN: ESP_OK
    end

    MAIN->>VFS: fopen("/sdcard/esp3dfw.bin", "rb")
    VFS-->>MAIN: FILE*

    loop Leer bloques de 1 KB
        MAIN->>VFS: fread(buf, 1, 1024, fw_file)
        VFS->>CARD: Lectura SPI
        CARD-->>VFS: datos
        VFS-->>MAIN: bytes leídos
        MAIN->>MAIN: esp_ota_write(ota_handle, buf, len)
        MAIN->>MAIN: draw_progress(percent)
    end

    MAIN->>VFS: fclose(fw_file)
    MAIN->>SD: sdcard_unmount()
    SD->>VFS: esp_vfs_fat_sdcard_unmount("/sdcard", card)
    VFS-->>SD: hecho
    SD->>SD: card = NULL
    Note over SD: Bus SPI mantenido activo (spi_bus_inited=true)
    SD-->>MAIN: (void)
```

---

## Máquina de estados

```mermaid
stateDiagram-v2
    [*] --> Uninitialized : Encendido / reinicio

    Uninitialized --> BusReady : spi_bus_initialize() OK\n(spi_bus_inited = true)
    Uninitialized --> Uninitialized : spi_bus_initialize() FAIL\n(devuelve un error a quien llama)

    BusReady --> Mounted : esp_vfs_fat_sdspi_mount() OK\n(card != NULL)
    BusReady --> BusReady : mount FAIL\n(la tarjeta sigue siendo NULL, devuelve un error)

    Mounted --> Mounted : sdcard_mount() se vuelve a llamar\n(es idempotente, devuelve ESP_OK)
    Mounted --> BusReady : sdcard_unmount()\n(card = NULL, el bus sigue activo)

    note right of BusReady
        El bus SPI se inicializó, pero
        no hay ninguna tarjeta registrada en VFS.
        Volver a montar omite la inicialización del bus.
    end note

    note right of Mounted
        /sdcard es accesible mediante
        llamadas POSIX estándar
        (fopen, fread, rename, remove).
    end note
```

---

## Integración: cómo el main de la aplicación de fábrica usa este módulo

El main de la aplicación de fábrica (`main.c`) llama a este módulo en tres contextos distintos:

### 1. Sonda de arranque (`probe_sd_files`)

Se llama una vez al arrancar para detectar qué archivos de actualización están presentes en la tarjeta SD. El resultado determina la codificación por colores de los elementos del menú (verde = firmware disponible, cian = recursos disponibles):

```
app_main()
  └─ probe_sd_files()
       ├─ sdcard_mount()          ← storage module
       ├─ fopen(FW_FILENAME)      → sd_has_fw  = true/false
       ├─ fopen(RES_FILENAME)     → sd_has_res = true/false
       └─ sdcard_unmount()        ← storage module
```

### 2. Grabación del firmware (`action_sd_update`)

Monta la tarjeta, abre `esp3dfw.bin`, lo transmite en fragmentos de 1 KB mediante `esp_ota_write` y después la desmonta. Si se realiza con éxito, el archivo de origen se renombra a `esp3dfw.ok`; si falla, a `esp3dfw.bad`:

```
action_sd_update(target_label)
  ├─ sdcard_mount()               ← storage module
  ├─ fopen("/sdcard/esp3dfw.bin")
  ├─ [OTA write loop with progress]
  ├─ fclose()
  ├─ rename(FW_FILENAME → FW_OK_FILENAME or FW_BAD_FILENAME)
  └─ sdcard_unmount()             ← storage module
```

### 3. Grabación de recursos de UI (`action_sd_update_res`)

Monta la tarjeta, valida la cabecera de compilación de `ui_resources.bin` (magia `"ESP3"` de 4 bytes + etiqueta de variante de 12 caracteres), borra la partición flash `ui_resources` y escribe la imagen directamente. El archivo se renombra a `ui_resources.ok` o `ui_resources.bad` al completarse:

```
action_sd_update_res()
  ├─ sdcard_mount()               ← storage module
  ├─ fopen("/sdcard/ui_resources.bin")
  ├─ fread(16-byte header) → variant validation
  ├─ esp_partition_erase_range(ui_resources)
  ├─ [partition write loop with progress]
  ├─ fclose()
  ├─ rename(RES_FILENAME → RES_OK_FILENAME or RES_BAD_FILENAME)
  └─ sdcard_unmount()             ← storage module
```

### Convención de nombres de archivos en SD

| Nombre de archivo en SD | Función |
|---|---|
| `esp3dfw.bin` | Imagen de firmware a grabar (entrada) |
| `esp3dfw.ok` | Renombrado tras una grabación de firmware correcta |
| `esp3dfw.bad` | Renombrado tras una grabación de firmware fallida |
| `ui_resources.bin` | Imagen de recursos de UI a grabar (entrada) |
| `ui_resources.ok` | Renombrado tras una grabación de recursos correcta |
| `ui_resources.bad` | Renombrado tras una grabación de recursos fallida |

---

## Registro

El módulo utiliza dos mecanismos de registro:

| Macro / Función | Origen | Activa cuando |
|---|---|---|
| `FACTORY_LOGD(TAG, ...)` | `factory_log.h` | `FACTORY_LOG_LEVEL > 0` (en tiempo de compilación) |
| `ESP_LOGE(TAG, ...)` | ESP-IDF `esp_log.h` | Siempre (los errores nunca se suprimen) |
| `sdmmc_card_print_info(stdout, card)` | `sdmmc_cmd.h` | `FACTORY_LOG_LEVEL > 0` |

Al iniciarse `app_main()`, `factory_log_silence_sd_stack()` establece todas las etiquetas de registro de ESP-IDF relacionadas con SD (`sdmmc`, `vfs_fat_sdmmc`, `sdmmc_periph`, `sdmmc_req`, `sdmmc_common`, `fatfs`, `sdspi`, `sd_diskio`) en `ESP_LOG_NONE`. Esto evita que la pila SD de ESP-IDF inunde la consola UART durante el funcionamiento normal del menú de recuperación. Los errores de este módulo siguen apareciendo porque `ESP_LOGE` omite la supresión por etiqueta en el nivel de severidad `ERROR`.

---

## Decisiones de diseño

### El bus SPI nunca se desinicializa

`sdcard_unmount()` omite intencionadamente la llamada a `spi_bus_free()`. El comentario en el código dice:
> *"Mantener el bus SPI inicializado — liberarlo puede interferir con el SPI del TFT. El bus se reutilizará en el próximo montaje."*

En esta placa concreta el TFT utiliza un bus RGB paralelo de 16 bits (no SPI), por lo que el riesgo de conflicto es menor que en las placas con panel SPI. Sin embargo, se mantiene la elección deliberada de no liberar el bus por dos motivos:
1. **Coherencia** en todas las placas de la familia BSP — el mismo patrón de `sdcard.c` aparece en `pibot_pendant_v1_0`, `esp32s3_8048s043c`, `esp32s3_8048s050c` y otras.
2. **Seguridad** — variantes futuras de la placa o periféricos SPI adicionales no pueden verse perturbados de forma involuntaria por la liberación del bus.

La ventaja práctica es que los ciclos repetidos de `mount → unmount → mount` (por ejemplo, sondeo al arrancar y grabación posterior) evitan la sobrecarga de volver a llamar a `spi_bus_initialize()`.

### `format_if_mount_failed = false`

La app de fábrica no debe formatear nunca de forma silenciosa la tarjeta SD del operador. Si el montaje falla (tarjeta ausente, formato incorrecto, corrupción del sistema de archivos), se devuelve un error al llamante y se muestra en pantalla. Se espera que el operador prepare la tarjeta SD externamente.

### `max_files = 4`

Límite conservador. Solo hay un archivo abierto en cada momento durante las operaciones de fábrica. El margen protege frente a asignaciones internas inesperadas de descriptores de archivos por parte de ESP-IDF.

### Montaje idempotente

`sdcard_mount()` comprueba `card != NULL` antes de realizar ningún trabajo. Esto permite a los llamantes invocar el montaje de forma incondicional sin necesidad de llevar registros, y hace que la API sea segura ante cualquier refactorización futura que pueda invocar el montaje desde varias rutas de código.

---

## Equivalente entre placas

Otro módulo de almacenamiento con un patrón **idéntico** lo utilizan otras placas de esta familia BSP. El módulo hermano en `pibot_pendant_v1_0` está documentado en [`pibot_pendant_v1_0_factory_app_storage`](pibot_pendant_v1_0_factory_app_storage.md). Las únicas diferencias entre placas son las constantes de pines del `hw_config.h` de cada placa y el identificador del host SPI — la lógica de `sdcard.c` en sí es funcionalmente idéntica en todas las placas.

---

## Documentación relacionada

| Documento | Relevancia |
|---|---|
| [`esp32s3_8048s070c_factory_app_main`](esp32s3_8048s070c_factory_app_main.md) | Orquestador principal — llama a `sdcard_mount`/`sdcard_unmount`, gestiona la lógica de OTA y de escritura de particiones |
| [`esp32s3_8048s070c_factory_app_display`](esp32s3_8048s070c_factory_app_display.md) | Capa GFX — dibuja las barras de progreso de la grabación durante las operaciones de actualización de SD |
| [`esp32s3_8048s070c_factory_app_input`](esp32s3_8048s070c_factory_app_input.md) | Capa de entrada — proporciona los eventos de botón/codificador/táctil que activan las acciones de SD |
| [`esp32s3_8048s070c_factory_app_tools`](esp32s3_8048s070c_factory_app_tools.md) | Scripts de grabación para PC destinados a la programación inicial de fábrica |
| [`esp32s3_8048s070c_bsp`](esp32s3_8048s070c_bsp.md) | Capa BSP — utilizada solo por el firmware principal, no activa durante la app de fábrica |
| [`pibot_pendant_v1_0_factory_app_storage`](pibot_pendant_v1_0_factory_app_storage.md) | Equivalente en la placa PiBot Pendant (mismo patrón, pines distintos) |
| `docs/Factory/` | Descripción general de la arquitectura de la app de fábrica y del bootloader |
| `docs/ui_resources/development.md` | Formato binario de la partición `ui_resources` validado durante `action_sd_update_res` |
