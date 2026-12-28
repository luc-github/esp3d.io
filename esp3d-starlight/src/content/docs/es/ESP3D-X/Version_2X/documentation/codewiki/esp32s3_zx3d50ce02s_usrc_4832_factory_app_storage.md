---
title: "esp32s3_zx3d50ce02s_usrc_4832 — Aplicación de fábrica: módulo de almacenamiento"
---

# esp32s3_zx3d50ce02s_usrc_4832 — Aplicación de fábrica: módulo de almacenamiento

## Descripción general

El submódulo **Storage** de la aplicación de fábrica `esp32s3_zx3d50ce02s_usrc_4832` proporciona acceso a la tarjeta SD para el firmware de recuperación. Está implementado en un único archivo de origen:

```
boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/main/sdcard.c
```

Sus dos funciones públicas — `sdcard_mount` y `sdcard_unmount` — son la única puerta de enlace entre la aplicación de fábrica y el sistema de archivos FAT montado en la tarjeta SD. Toda operación que lee o escribe en la tarjeta SD (grabación del firmware, grabación de recursos de la interfaz, instantáneas de la pantalla, sondeo de archivos) pasa por este módulo.

> **Contexto principal:** Consulte [esp32s3_zx3d50ce02s_usrc_4832_factory_app](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md) para ver la aplicación de fábrica completa, y [esp32s3_zx3d50ce02s_usrc_4832_bsp](esp32s3_zx3d50ce02s_usrc_4832_bsp.md) para la configuración de hardware de la placa.

---

## Ubicación del módulo en la aplicación de fábrica

```mermaid
graph TD
    subgraph FactoryApp ["Aplicación de fábrica - esp32s3_zx3d50ce02s_usrc_4832"]
        MAIN["main.c\n(app_main)"]
        DISPLAY["Pantalla\ngfx.c / st7796_i80.c"]
        INPUT["Entrada\nbotones / codificador / táctil / zumbador"]
        STORAGE["★ Almacenamiento\nsdcard.c"]
        TOOLS["Herramientas de desarrollo\nflash_all.py / flash_factory.py"]
    end

    MAIN -->|"sdcard_mount()\nsdcard_unmount()"| STORAGE
    MAIN --> DISPLAY
    MAIN --> INPUT

    STORAGE -->|Ruta VFS /sdcard/| ESPIDF["ESP-IDF\nesp_vfs_fat\nsdspi_host\nsdmmc_cmd"]
    ESPIDF --> SDCARD[("Tarjeta SD\n(SPI)")]
```

---

## Arquitectura

### Relaciones entre componentes

```mermaid
graph LR
    subgraph sdcard_c ["sdcard.c"]
        MOUNT["sdcard_mount()"]
        UNMOUNT["sdcard_unmount()"]
        STATE_CARD["static sdmmc_card_t *card"]
        STATE_BUS["static bool spi_bus_inited"]
        MOUNT --> STATE_CARD
        MOUNT --> STATE_BUS
        UNMOUNT --> STATE_CARD
    end

    subgraph main_c ["main.c - funciones que llaman"]
        PROBE["probe_sd_files()"]
        ACTION_FW["action_sd_update()"]
        ACTION_RES["action_sd_update_res()"]
        SNAP["snapshot_take()"]
    end

    subgraph hw_config_h ["hw_config.h - constantes de pines de la placa"]
        PINS["SD_MOSI / SD_MISO\nSD_CLK / SD_CS\nSD_SPI_HOST\nSD_FREQ_KHZ\nSD_MOUNT_POINT"]
    end

    PROBE --> MOUNT
    PROBE --> UNMOUNT
    ACTION_FW --> MOUNT
    ACTION_FW --> UNMOUNT
    ACTION_RES --> MOUNT
    ACTION_RES --> UNMOUNT
    SNAP --> MOUNT

    MOUNT -->|"se lee en tiempo de compilación"| PINS
```

### Dependencias de ESP-IDF

| Componente ESP-IDF | Función |
|---|---|
| `driver/spi_common.h` | `spi_bus_initialize()` — inicializa el bus SPI compartido |
| `driver/sdspi_host.h` | `sdspi_device_config_t`, adaptador de host SD sobre SPI |
| `esp_vfs_fat.h` | `esp_vfs_fat_sdspi_mount()` / `esp_vfs_fat_sdcard_unmount()` — integración con FAT VFS |
| `sdmmc_cmd.h` | `sdmmc_card_t`, `sdmmc_card_print_info()` |
| `esp_log.h` | `ESP_LOGE` / `ESP_LOGW` para el registro de errores siempre activo |
| `factory_log.h` | `FACTORY_LOGD` — registro de depuración protegido por `FACTORY_LOG_LEVEL` |

---

## API pública

### `sdcard_mount()`

```c
esp_err_t sdcard_mount(void);
```

Inicializa el bus SPI (solo en la primera llamada) y monta la tarjeta SD como un VFS FAT en la ruta definida por `SD_MOUNT_POINT` (normalmente `/sdcard`).

**Idempotente:** si el puntero interno `card` no es NULL, la función devuelve `ESP_OK` de inmediato sin volver a montar.

**Devuelve:**
- `ESP_OK` — la tarjeta está montada; la ruta del VFS es accesible mediante llamadas POSIX estándar (`fopen`, `fread`, `fwrite`, `fclose`, `rename`, `remove`).
- Cualquier código de error `esp_err_t` — la inicialización del bus SPI ha fallado, o la tarjeta no estaba presente / no se pudo montar.

**Comportamiento en la primera llamada:**
1. Crea un `spi_bus_config_t` a partir de las constantes de pines de `hw_config.h` y llama a `spi_bus_initialize()`.
2. Configura `sdspi_device_config_t` con `SD_CS` y `SD_SPI_HOST`.
3. Establece `sdmmc_host_t.max_freq_khz = SD_FREQ_KHZ`.
4. Llama a `esp_vfs_fat_sdspi_mount()` con `format_if_mount_failed = false`.
5. Guarda el puntero al manejador `sdmmc_card_t *` resultante.
6. Opcionalmente, muestra la información de la tarjeta en `stdout` cuando `FACTORY_LOG_LEVEL` está definido.

**Efectos secundarios:**
- Establece la marca `spi_bus_inited = true` a nivel de módulo.
- Rellena el puntero estático `card`.

---

### `sdcard_unmount()`

```c
void sdcard_unmount(void);
```

Desmonta el VFS de FAT y limpia el identificador `sdmmc_card_t`.

**Nota:** El bus SPI en sí se **mantiene inicializado de forma intencionada** a lo largo de los ciclos de desmontaje y remontaje. El periférico SPI se comparte con el controlador de la pantalla TFT (`st7796_i80`), o bien convive junto a él; desinicializar el bus podría interferir con él. El bus se reutiliza de forma transparente en la siguiente llamada a `sdcard_mount()`.

---

## Máquina de estados

```mermaid
stateDiagram-v2
    [*] --> Uninitialised : encendido\n(card=NULL, spi_bus_inited=false)

    Uninitialised --> BusReady : sdcard_mount()\nspi_bus_initialize() OK\nspi_bus_inited=true
    BusReady --> Mounted : esp_vfs_fat_sdspi_mount() OK\ncard != NULL
    Mounted --> Mounted : sdcard_mount() se llama de nuevo\nretorno anticipado ESP_OK, sin efecto
    Mounted --> BusReady : sdcard_unmount()\ncard=NULL, el bus se mantiene activo
    BusReady --> Mounted : sdcard_mount()\nomeite spi_bus_initialize()\ncard != NULL

    Uninitialised --> Uninitialised : sdcard_mount() falla\nerror de inicialización del bus
    BusReady --> BusReady : sdcard_mount() falla\ntarjeta ausente o error de FS
```

---

## Flujo de datos

### Grabación del firmware / de los recursos mediante tarjeta SD

```mermaid
sequenceDiagram
    participant MAIN as main.c
    participant STORAGE as sdcard.c
    participant VFS as ESP-IDF VFS/FAT
    participant SD as Tarjeta SD (SPI)
    participant FLASH as Memoria flash interna (OTA / partición)

    MAIN->>STORAGE: sdcard_mount()
    STORAGE->>VFS: spi_bus_initialize() [solo en la primera llamada]
    STORAGE->>VFS: esp_vfs_fat_sdspi_mount("/sdcard", ...)
    VFS->>SD: SPI - inicialización de la tarjeta + análisis de FAT
    VFS-->>STORAGE: ESP_OK
    STORAGE-->>MAIN: ESP_OK

    MAIN->>VFS: fopen("/sdcard/esp3dfw.bin", "rb")
    loop lectura de bloques de 1 KB
        MAIN->>VFS: fread(buf, 1, 1024, fw_file)
        VFS->>SD: lectura SPI
        SD-->>VFS: datos
        VFS-->>MAIN: read_len bytes
        MAIN->>FLASH: esp_ota_write(ota_handle, buf, read_len)
        MAIN->>MAIN: draw_progress(percent)
    end
    MAIN->>VFS: fclose(fw_file)
    MAIN->>VFS: rename("esp3dfw.bin", "esp3dfw.ok")

    MAIN->>STORAGE: sdcard_unmount()
    STORAGE->>VFS: esp_vfs_fat_sdcard_unmount("/sdcard", card)
    Note over STORAGE: el bus SPI permanece activo (compartido con la TFT)
    STORAGE-->>MAIN: void
    MAIN->>MAIN: esp_restart()
```

### Detección de archivos en el arranque

```mermaid
sequenceDiagram
    participant MAIN as main.c (probe_sd_files)
    participant STORAGE as sdcard.c
    participant VFS as VFS/FAT

    MAIN->>STORAGE: sdcard_mount()
    STORAGE-->>MAIN: ESP_OK o error

    alt montaje correcto
        MAIN->>VFS: fopen("/sdcard/esp3dfw.bin", "rb")
        VFS-->>MAIN: FILE* o NULL
        Note over MAIN: sd_has_fw = (f != NULL)

        MAIN->>VFS: fopen("/sdcard/ui_resources.bin", "rb")
        VFS-->>MAIN: FILE* o NULL
        Note over MAIN: sd_has_res = (f != NULL)

        MAIN->>STORAGE: sdcard_unmount()
    end

    Note over MAIN: Elementos del menú coloreados según sd_has_fw / sd_has_res
```

### Instantánea de la pantalla en la tarjeta SD (`ENABLE_SNAPSHOT` opcional)

```mermaid
sequenceDiagram
    participant MAIN as main.c (snapshot_take)
    participant STORAGE as sdcard.c
    participant GFX as gfx.c
    participant VFS as VFS/FAT

    MAIN->>STORAGE: sdcard_mount()
    STORAGE-->>MAIN: ESP_OK

    MAIN->>GFX: gfx_snapshot_begin("/sdcard/snapNNN.raw")
    GFX->>VFS: fopen(..., "wb")

    MAIN->>GFX: draw_menu() / draw_flashing_screen()
    Note over GFX: Cada gfx_flush() también escribe los píxeles en el archivo .raw abierto

    MAIN->>GFX: gfx_snapshot_end()
    GFX->>VFS: fclose(raw_file)

    Note over MAIN: SD permanece montada para la siguiente instantánea en esta sesión
```

---

## Configuración de hardware

Todas las asignaciones de pines y los parámetros del bus son constantes específicas de cada placa que se resuelven desde `hw_config.h` en tiempo de compilación. No aparecen números GPIO en bruto en el propio `sdcard.c`.

| Constante | Función |
|---|---|
| `SD_MOSI` | GPIO — SPI MOSI hacia la tarjeta SD |
| `SD_MISO` | GPIO — SPI MISO desde la tarjeta SD |
| `SD_CLK` | GPIO — reloj SPI |
| `SD_CS` | GPIO — selección de chip de la tarjeta SD |
| `SD_SPI_HOST` | Índice del periférico SPI (`SPI2_HOST` o `SPI3_HOST`) |
| `SD_FREQ_KHZ` | Frecuencia máxima del reloj SPI en kHz |
| `SD_MOUNT_POINT` | Cadena con la ruta de montaje del VFS, normalmente `"/sdcard"` |

> Esta placa controla el panel de pantalla ST7796 a través de una interfaz paralela **Intel 8080 (i80)**, no SPI. La tarjeta SD es el único dispositivo del bus SPI. La guarda `spi_bus_inited` garantiza que el bus se inicialice exactamente una vez.

---

## Nota de diseño del bus SPI compartido

`sdcard_unmount()` omite deliberadamente cualquier llamada a `spi_bus_free()`:

```c
void sdcard_unmount(void)
{
    if (card) {
        esp_vfs_fat_sdcard_unmount(SD_MOUNT_POINT, card);
        card = NULL;
    }
    /* Keep SPI bus initialized - freeing it can interfere with TFT SPI.
     * The bus will be reused on next mount. */
    FACTORY_LOGD(TAG, "SD card unmounted");
}
```

Justificación:
- `spi_bus_free()` es destructivo sobre un periférico activo que puede estar en uso por otro controlador.
- Mantener el bus vivo sin un manejador de tarjeta activo tiene un coste bajo.
- Al volver a montar, se detecta que `spi_bus_inited = true` y se omite `spi_bus_initialize()`, reutilizando el registro de bus existente sin coste alguno.

---

## Detalle de la configuración de montaje

```c
esp_vfs_fat_sdmmc_mount_config_t mount_config = {
    .format_if_mount_failed   = false,  // Never auto-format: protects the user's firmware binary
    .max_files                = 4,      // Small ceiling: only a few files opened at a time
    .allocation_unit_size     = 0,      // Use FAT default cluster size
    .disk_status_check_enable = true,   // Detect card removal between successive mounts
};
```

`format_if_mount_failed = false` es un requisito de seguridad estricto: la aplicación de fábrica nunca debe reformatear una tarjeta SD que contenga el firmware del usuario ni las imágenes de recursos de la interfaz.

---

## Patrones de uso en la aplicación de fábrica

Todos los llamantes siguen un estricto patrón de **montaje → operación → desmontaje**. Cada llamante debe llamar a `sdcard_unmount()` antes de volver al menú principal.

### Patrón 1 — Sonda transitoria (arranque y tras un fallo)

```c
static void probe_sd_files(void)
{
    sd_has_fw  = false;
    sd_has_res = false;
    if (sdcard_mount() != ESP_OK) { return; }
    FILE *f;
    f = fopen(FW_FILENAME,  "rb"); if (f) { sd_has_fw  = true; fclose(f); }
    f = fopen(RES_FILENAME, "rb"); if (f) { sd_has_res = true; fclose(f); }
    sdcard_unmount();
    // result drives menu item highlighting
}
```

### Patrón 2 — Operación de grabación (acción de menú iniciada por el usuario)

```c
// action_sd_update() / action_sd_update_res()
if (sdcard_mount() != ESP_OK) {
    show_status("No SD card!", COLOR_RED);
    return;
}
// ... open file, validate size, flash 1 KB chunks, draw progress bar ...
fclose(fw_file);
sdcard_unmount();
if (ok) { esp_restart(); } else { probe_sd_files(); draw_menu(); }
```

### Patrón 3 — Instantánea de pantalla (`ENABLE_SNAPSHOT` opcional)

```c
// snapshot_take() — triggered by BOOT button (GPIO0)
if (sdcard_mount() != ESP_OK) { return; }
// gfx_snapshot_begin() opens "/sdcard/snapNNN.raw"
// draw_menu() / draw_flashing_screen() writes pixels to both display and file
// gfx_snapshot_end() closes the raw file
// SD intentionally stays mounted for the next snapshot in the same session
```

> **Nota:** `snapshot_take()` es la única llamada que **no** desmonta inmediatamente después de cada operación. La tarjeta se deja montada para evitar la sobrecarga de renegociación SPI entre instantáneas consecutivas dentro de la misma sesión de arranque.

---

## Inventario de archivos de la tarjeta SD

| Nombre de archivo | Descripción |
|---|---|
| `esp3dfw.bin` | Binario principal del firmware para grabar mediante OTA |
| `esp3dfw.ok` | Renombrado desde `esp3dfw.bin` tras una grabación correcta |
| `esp3dfw.bad` | Renombrado desde `esp3dfw.bin` tras una grabación fallida |
| `ui_resources.bin` | Imagen de la partición de recursos de la interfaz de usuario (iconos, fuentes, paletas de temas) |
| `ui_resources.ok` | Renombrado desde `ui_resources.bin` tras una grabación correcta |
| `ui_resources.bad` | Renombrado desde `ui_resources.bin` tras una grabación fallida |
| `snapNNN.raw` | Capturas de pantalla sin procesar (480×320, RGB565), numeradas de forma secuencial |

La estrategia de renombrado al tener éxito / renombrado al fallar permite al operador distinguir una actualización correcta (`*.ok`) de una transferencia dañada (`*.bad`) en la próxima revisión de la tarjeta.

---

## Manejo de errores

| Condición de error | Punto de detección | Comportamiento |
|---|---|---|
| Fallo en la inicialización del bus SPI | `sdcard_mount()` — `spi_bus_initialize()` devuelve un error | `ESP_LOGE`, devuelve un código de error; el llamador muestra un estado rojo en la pantalla |
| Tarjeta no presente / fallo en el montaje | `sdcard_mount()` — `esp_vfs_fat_sdspi_mount()` devuelve un error | `ESP_LOGW`, devuelve un código de error; los llamadores condicionan todas las operaciones de E/S de archivos al valor devuelto |
| Ya montada (`card != NULL`) | `sdcard_mount()` — guarda temprana | Devuelve `ESP_OK` en silencio — totalmente idempotente |
| Archivo no encontrado tras un montaje correcto | El llamador — `fopen()` devuelve `NULL` | `sdcard_unmount()` y a continuación un mensaje de estado rojo en la pantalla |
| Tamaño de archivo no válido o que excede la partición | El llamador — comprobación de rango antes de comenzar la escritura | `sdcard_unmount()` y a continuación un mensaje de estado rojo; la escritura nunca llega a comenzar |
| Error de lectura durante la grabación | El llamador — `fread()` devuelve 0 | `ok = false`; OTA cancelada; el binario se renombra a `*.bad`; se omite `esp_restart()` |

---

## Relación con otros módulos de almacenamiento de placas

Todas las placas de este repositorio comparten la misma interfaz de dos funciones `sdcard_mount` / `sdcard_unmount`. La única variación entre placas son las asignaciones de pines de hardware resueltas a partir del `hw_config.h` de cada placa. Existen módulos de almacenamiento funcionalmente equivalentes para:

| Placa | Documentación |
|---|---|
| pibot_pendant_v1_0 | [pibot_pendant_v1_0_factory_app_storage](pibot_pendant_v1_0_factory_app_storage.md) |
| esp32s3_8048s070c | [esp32s3_8048s070c_factory_app_storage](esp32s3_8048s070c_factory_app_storage.md) |
| esp32s3_bzm_tft35_gt911 | [esp32s3_bzm_tft35_gt911_factory_app_storage](esp32s3_bzm_tft35_gt911_factory_app_storage.md) |
| esp32s3_hmi43v3 | [esp32s3_hmi43v3_factory_app_storage](esp32s3_hmi43v3_factory_app_storage.md) |

Para el subsistema de tarjeta SD del firmware de producción (en contraposición a este módulo de tiempo de fabricación), consulte la sección [Almacenamiento y configuración](Storage_and_Configuration.md) y `main/modules/filesystem/esp3d_sd.h`.
