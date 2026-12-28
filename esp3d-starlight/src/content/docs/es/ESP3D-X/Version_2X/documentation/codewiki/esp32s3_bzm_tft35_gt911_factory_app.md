---
title: "ESP32S3-BZM-TFT35-GT911 Factory App"
---

# ESP32S3-BZM-TFT35-GT911 Factory App

## Descripción general

`esp32s3_bzm_tft35_gt911_factory_app` es la **aplicación de la partición de recuperación (de fábrica)** para la placa ESP32-S3 BZM TFT35 GT911: un panel de pantalla SPI de 3,5 pulgadas y 320×480 con un controlador táctil capacitivo GT911.

La aplicación de fábrica ocupa una partición flash `factory` dedicada y se ejecuta como un **entorno de recuperación autónomo**, independiente del firmware del mando principal. Sus responsabilidades son:

- **Recuperación del firmware**: grabar un nuevo binario de firmware principal (`esp3dfw.bin`) desde la tarjeta SD en `app0` o `app1`.
- **Recuperación de recursos**: grabar un nuevo binario de recursos de la interfaz (`ui_resources.bin`) desde la tarjeta SD en la partición `ui_resources`.
- **Cambio de partición de arranque**: redirigir manualmente el arranque a `app0` o `app1`.
- **Conservación del estado OTA**: restaurar el puntero de arranque OTA del ESP32 (`otadata`) desde una copia escrita por el firmware principal antes de pasar a fábrica, de modo que apagar la impresora durante la recuperación vuelva a la partición correcta.

### Características específicas de la placa

| Característica | Detalle |
|---|---|
| Pantalla | 3.5" 320×480 SPI (controlador ST7796), vertical |
| Táctil | GT911 capacitivo, I2C — **único dispositivo de entrada** |
| Botones físicos | Ninguno — todos `GPIO_NUM_NC` |
| Codificador rotatorio | No poblado — `GPIO_NUM_NC` |
| Zumbador | No poblado — `GPIO_NUM_NC` |
| Tarjeta SD | Interfaz SPI (bus separado del de la pantalla) |
| Fuente | Mapa de bits 11×21 (escalado para 320×480) |
| Cargador de arranque personalizado | **No se usa** — la recuperación se activa por software (`[ESP444]FACTORY`) |

Como no hay botones físicos, codificador ni zumbador poblados, la interacción con el usuario es **solo táctil**, mediante tres botones virtuales dibujados en la parte inferior de la pantalla. Todas las protecciones de abstracción de hardware (`GPIO_IS_VALID_GPIO`) garantizan que el código se compila y se ejecuta correctamente incluso cuando esos GPIO opcionales están ausentes.

---

## Descripción general de la arquitectura

```mermaid
graph TD
    subgraph Flash["Particiones de memoria flash"]
        FACTORY["factory (esta aplicación)"]
        APP0["app0 (firmware principal)"]
        APP1["app1 (firmware principal)"]
        UIRES["ui_resources"]
        OTADATA["otadata"]
        BACKUP["sector de copia de seguridad 0xB000"]
    end

    subgraph FactoryApp["esp32s3_bzm_tft35_gt911_factory_app"]
        MAIN["app_main\n(main.c)"]
        RESTORE["restore_otadata_from_backup"]
        MENU["Menú de recuperación\n(draw_menu / menu_move / dispatch_button)"]
        FLASH_FW["action_sd_update\n(grabación de firmware por OTA)"]
        FLASH_RES["action_sd_update_res\n(recursos de escritura directa)"]
        BOOT["action_boot_partition\n(esp_ota_set_boot_partition)"]

        subgraph Display["Subsistema de visualización"]
            GFX["gfx.c - Capa GFX"]
            ST7796["st7796.c - Controlador SPI"]
            SNAP["Motor de instantáneas"]
        end

        subgraph InputSS["Subsistema de entrada"]
            TOUCH["touch.c (GT911 I2C)"]
            BTN["buttons.c (todos NC)"]
            ENC["encoder.c (NC)"]
            BUZ["buzzer.c (NC)"]
        end

        SD["sdcard.c (SPI)"]
    end

    MAIN --> RESTORE
    RESTORE --> BACKUP
    RESTORE --> OTADATA
    MAIN --> Display
    MAIN --> InputSS
    MAIN --> SD
    MAIN --> MENU
    MENU --> FLASH_FW
    MENU --> FLASH_RES
    MENU --> BOOT
    FLASH_FW --> SD
    FLASH_FW --> APP0
    FLASH_RES --> SD
    FLASH_RES --> UIRES
    BOOT --> APP0
    BOOT --> APP1
    GFX --> ST7796
    GFX --> SNAP
```

### Secuencia de inicio

```mermaid
sequenceDiagram
    participant BL as Bootloader
    participant FA as app_main de fábrica
    participant OTAB as sector de copia de seguridad de otadata
    participant DISP as Pantalla ST7796
    participant IN as Táctil (GT911)
    participant SD as Tarjeta SD

    BL->>FA: Iniciar la partición de fábrica
    FA->>OTAB: restore_otadata_from_backup()
    Note over FA,OTAB: Restaura el puntero OTA del firmware principal para<br/>que al apagar se vuelva a la partición correcta

    FA->>DISP: st7796_init() + retroiluminación activada
    FA->>FA: gfx_init() / buttons_init() / encoder_init()
    FA->>IN: touch_init() - GT911 por I2C
    FA->>SD: probe_sd_files() - detecta esp3dfw.bin / ui_resources.bin
    FA->>FA: Elementos del menú de compilación (app0 / app1 / SD→app0 / SD→res)
    FA->>DISP: draw_menu()

    loop Bucle principal de eventos
        FA->>IN: touch_read()
        FA->>FA: touch_hint_hit_test() → BTN_1/2/3
        FA->>FA: encoder_read() - sin efecto en esta placa
        FA->>FA: button_wait_press() - sin efecto en esta placa
        FA->>FA: dispatch_button() → execute_selected_action()
    end
```

---

## Estructura de archivos

```
boards/esp32s3_bzm_tft35_gt911/Factory/
├── main/
│   ├── main.c            ← Recovery menu, OTA flash, boot switching, snapshot
│   ├── factory_log.h     ← Compile-time log gate (FACTORY_LOGD macro)
│   ├── gfx.c / gfx.h     ← Software graphics layer + snapshot capture
│   ├── st7796.c / st7796.h ← Standalone SPI ST7796 display driver
│   ├── buttons.c / .h    ← GPIO button driver (all NC on this board)
│   ├── encoder.c / .h    ← PCNT rotary encoder driver (NC on this board)
│   ├── touch.c / touch.h ← GT911 capacitive touch — primary input
│   ├── buzzer.c / .h     ← Bit-bang buzzer (NC on this board)
│   └── sdcard.c / .h     ← SPI SD card mount / unmount
└── tools/
    ├── flash_all.py           ← Full-board flash helper (esptool wrapper)
    ├── flash_factory.py       ← Factory-partition-only flash helper
    ├── generate_font/
    │   └── generate_font.py   ← Bitmap font C-source generator (Pillow)
    └── raw2png/
        └── snap2png.py        ← Raw RGB565 snapshot → PNG converter
```

---

## Descripción de los submódulos

### Lógica de la aplicación principal
*→ [esp32s3_bzm_tft35_gt911_factory_app_main.md](esp32s3_bzm_tft35_gt911_factory_app_main.md)*

El núcleo de la aplicación de fábrica. Contiene:

- **`app_main`** — punto de entrada: restaura el estado de OTA, inicializa todos los periféricos, construye el menú y ejecuta el bucle principal de eventos.
- **Gestión del estado de OTA** — `restore_otadata_from_backup()` lee la copia de seguridad de otadata desde un sector de flash reservado (escrita por `esp444.cpp` del firmware principal antes de cambiar a la app de fábrica) y la vuelve a escribir. Esto garantiza que se restaure la partición de la aplicación correcta incluso si el usuario apaga el dispositivo durante la recuperación.
- **Menú de recuperación** — lista `menu_item_t` con selección mediante cuadro de resaltado, `menu_move()`, `menu_select()`, renderizada por `draw_menu()` y su familia de auxiliares `draw_*` (cabecera, pie, indicadores de SD, pistas de botones, barra de progreso, resultado).
- **Barra de botones virtual** — dado que no existen botones físicos, se dibujan tres objetivos táctiles (▲ ▼ ✓) en la parte inferior de la pantalla. `touch_hint_hit_test()` asigna una coordenada de toque a `BTN_1`/`BTN_2`/`BTN_3`. `dispatch_button()` lo traduce en navegación por el menú o ejecución de la acción.
- **Grabación de firmware desde SD** (`action_sd_update`) — escritura por fragmentos basada en la API de OTA, con barra de progreso y renombrado automático a `.ok` / `.bad` al completar.
- **Grabación de recursos desde SD** (`action_sd_update_res`) — `esp_partition_write` sin procesar en la partición `ui_resources`, con seguimiento del progreso y registro de la variante de la cabecera de compilación.
- **Subsistema de instantáneas** (condicional en `ENABLE_SNAPSHOT`) — el botón GPIO0 / BOOT dispara una captura de pantalla completa en un archivo `.raw` de la SD; `snapshot_check()` se llama a lo largo de todo el bucle de eventos y durante las operaciones de grabación.
- **`factory_log.h`** — proporciona `FACTORY_LOGD` (silenciado en tiempo de compilación cuando `ENABLE_FACTORY_DEBUG_LOG` está desactivado) y `factory_log_silence_sd_stack()` (silencia en tiempo de ejecución las etiquetas de los controladores SD/FAT para evitar ruido en los registros de las compilaciones de depuración).

---

### Subsistema de pantalla
*→ [esp32s3_bzm_tft35_gt911_factory_app_display.md](esp32s3_bzm_tft35_gt911_factory_app_display.md)*

Pila de pantalla de dos capas situada por debajo de las llamadas gráficas de la aplicación de fábrica, sin dependencia de LVGL ni del BSP:

**`st7796.c`** — controlador de pantalla SPI independiente para el controlador ST7796, reimplementado directamente sobre el controlador `spi_master` de ESP-IDF (el mismo enfoque que `ili9341.c` en `pibot_pendant_v1_0`). Gestiona el reinicio por hardware, la secuencia de comandos de inicialización (sleep-out, rotación MADCTL, formato de píxeles, tablas gamma) y la transmisión de píxeles por fragmentos.

**`gfx.c`** — biblioteca de gráficos 2D ligera, sin búfer de fotogramas, sobre `st7796_flush`:

| Función | Propósito |
|---|---|
| `gfx_init()` | Inicializador de marcador de posición |
| `gfx_clear(color)` | Rellena toda la pantalla fila por fila usando un búfer de línea estático |
| `gfx_draw_char(x,y,c,fg,bg)` | Dibuja un carácter desde el bitmap `font11x21` integrado |
| `gfx_draw_string(x,y,str,fg,bg)` | Dibuja una cadena terminada en nulo mediante `gfx_draw_char` |
| `gfx_hline / gfx_vline` | Líneas horizontales / verticales |
| `gfx_rect / gfx_fill_rect` | Rectángulo de contorno / relleno |
| `gfx_flush(x0,y0,x1,y1,data,n)` | Interno — envía los píxeles a `st7796_flush` y opcionalmente al archivo de instantáneas |

**Motor de instantáneas** (condicional en `ENABLE_SNAPSHOT`): Cuando se llama a `gfx_snapshot_begin(filepath)`, cada `gfx_flush` posterior escribe simultáneamente sus píxeles en el archivo `.raw` abierto en el desplazamiento de bytes correcto. Un redibujado de pantalla completa rellena el archivo por completo; `gfx_snapshot_end()` lo cierra. Formato: cabecera de 8 bytes (ancho + alto como `uint32_t LE`) seguida de píxeles RGB565 sin procesar, en el orden de bytes nativo (se deshace el intercambio de bytes desde el big-endian de SPI).

---

### Subsistema de entrada
*→ [esp32s3_bzm_tft35_gt911_factory_app_input.md](esp32s3_bzm_tft35_gt911_factory_app_input.md)*

Cuatro controladores de entrada de hardware, todos con guardas `GPIO_IS_VALID_GPIO` para que se conviertan en operaciones nulas cuando los pines sean `GPIO_NUM_NC`:

| Controlador | Chip / Método | Estado en esta placa |
|---|---|---|
| `buttons.c` | GPIO activo en nivel bajo, antirrebote de 50 ms | Todos NC — operación nula |
| `encoder.c` | PCNT de ESP-IDF, cuadratura, 4 pulsos por clic | NC — operación nula |
| `touch.c` | GT911 I2C mediante el componente compartido `touch_gt911` | **Activo — entrada principal** |
| `buzzer.c` | Onda cuadrada por software (bit-bang) a 2700 Hz, 40 ms | NC — operación nula |

A diferencia del controlador táctil de la placa 8048s070c, el `touch_read()` de esta placa **no** reescala las coordenadas: el GT911 detecta automáticamente la resolución nativa del panel y notifica directamente las coordenadas de píxeles calibradas (configurado mediante `x_max = 0` / `y_max = 0` en `touch_gt911_config_t`). Las transformaciones de orientación (swap_xy, invert_x/y) se configuran mediante las banderas de `hw_config.h` que se pasan al controlador.

---

### Subsistema de almacenamiento
*→ [esp32s3_bzm_tft35_gt911_factory_app_storage.md](esp32s3_bzm_tft35_gt911_factory_app_storage.md)*

Un controlador mínimo de tarjeta SD SPI que usa `esp_vfs_fat_sdspi_mount` para el acceso al sistema de archivos FAT. Expone `sdcard_mount()` y `sdcard_unmount()`. El bus SPI se inicializa una sola vez en el primer montaje y se reutiliza en los ciclos de montaje/desmontaje posteriores, evitando interferencias con la pantalla TFT (que usa un host SPI separado). Punto de montaje: `/sdcard`.

---

### Herramientas para desarrolladores
*→ [esp32s3_bzm_tft35_gt911_factory_app_tools.md](esp32s3_bzm_tft35_gt911_factory_app_tools.md)*

Cuatro scripts de utilidad en Python para el despliegue y el desarrollo:

| Script | Propósito |
|---|---|
| `flash_all.py` | Envoltura de `esptool` — graba bootloader + particiones + factory ± firmware; modos: `--recovery`, `--full`, `--fw` |
| `flash_factory.py` | Graba solo la partición de factory; detecta automáticamente el desplazamiento desde el CSV de la tabla de particiones |
| `generate_font/generate_font.py` | Convierte una fuente TTF en un par de bitmap `font_WxH.c/.h` para integrarla en la aplicación de fábrica (usa Pillow) |
| `raw2png/snap2png.py` | Convierte archivos de instantáneas `.raw` RGB565 en imágenes PNG (usa Pillow) |

---

## Flujos de datos principales

### Grabación de firmware desde SD

```mermaid
flowchart TD
    A([El usuario toca la marca de verificación en SD para app0]) --> B[sdcard_mount]
    B --> C{¿Existe esp3dfw.bin?}
    C -- No --> D[show_status: No hay esp3dfw.bin en SD]
    C -- Sí --> E[esp_ota_begin en la partición de destino]
    E --> F[draw_flashing_screen]
    F --> G[fread por fragmentos en el bucle esp_ota_write\ncon actualizaciones de draw_progress]
    G --> H{¿Escritura correcta?}
    H -- No --> I[esp_ota_abort\nrenombrar .bin a .bad\ndraw_result FAILED\nvTaskDelay 3s para draw_menu]
    H -- Sí --> J[esp_ota_end\nesp_ota_set_boot_partition]
    J --> K[renombrar .bin a .ok\nsdcard_unmount]
    K --> L[draw_result Éxito\nvTaskDelay 2s\nesp_restart]
```

### Restauración de la copia de seguridad de OTA

```mermaid
flowchart TD
    A([app_main se inicia]) --> B[esp_flash_read en OTADATA_BACKUP_OFFSET + 0x40]
    B --> C{¿magic == 0xAA55AA55?}
    C -- No --> D[Omitir la restauración - no hay copia de seguridad]
    C -- Sí --> E[Leer dos entradas OTA de 32 bytes del sector de copia de seguridad]
    E --> F{¿Ambas entradas son todo 0xFF?}
    F -- Sí --> G[Omitir la escritura - ir a borrar la copia de seguridad]
    F -- No --> H[esp_flash_erase_region: dos sectores otadata]
    H --> I[esp_flash_write entradas válidas de nuevo a otadata]
    I --> G
    G --> J[esp_flash_erase_region sector de respaldo\nEvitar la doble restauración en el próximo arranque]
```

---

## Constantes y direcciones clave

| Constante | Valor | Propósito |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | Inicio de la partición de datos OTA del ESP32 |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | Sector de copia de seguridad reservado (debajo de la tabla de particiones) |
| `BACKUP_MAGIC` | `0xAA55AA55` | Centinela para detectar una copia de seguridad válida |
| `FW_FILENAME` | `/sdcard/esp3dfw.bin` | Origen del binario de firmware en la SD |
| `RES_FILENAME` | `/sdcard/ui_resources.bin` | Origen del binario de recursos en la SD |
| `MENU_HIGHLIGHT` | `RGB(0, 80, 160)` | Color de fondo del cuadro de selección |
| `BTN_HINT_CX1/2/3` | `W/2−100`, `W/2`, `W/2+100` | Centros X de los botones virtuales |
| `BTN_CIRCLE_R` | `27` | Radio del círculo del botón virtual (px) |
| `FONT_WIDTH / FONT_HEIGHT` | `11 / 21` | Tamaño de celda de la fuente bitmap incrustada |
| `PULSES_PER_DETENT` | `4` | Bordes de cuadratura del codificador por clic de detente |
| `BEEP_FREQ_HZ` | `2700` | Frecuencia de onda cuadrada del zumbador |
| `BEEP_DURATION_MS` | `40` | Duración del pitido del zumbador |

> **⚠ Requisito de configuración**: El `sdkconfig` de fábrica debe establecer `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` porque `esp_flash_erase_region` apunta a direcciones situadas por debajo de la primera partición declarada (el sector de copia de seguridad de otadata en `0xB000`). Esto es intencionado: la app de fábrica es una herramienta de recuperación privilegiada.

> **⚠ Nota de portabilidad**: `OTADATA_BACKUP_OFFSET` (0xB000) y los offsets exactos de entrada OTA deben coincidir **exactamente** con `esp444.cpp` del firmware principal. Al portar a una placa con un tamaño de bootloader o un offset de tabla de particiones diferente, recalcula y actualiza ambos archivos a la vez.

---

## Relación con otros módulos

- **[esp32s3_bzm_tft35_gt911_bsp](esp32s3_bzm_tft35_gt911_bsp.md)** — El BSP se usa solo en el **firmware principal**. La app de fábrica controla la pantalla directamente mediante su propio controlador autónomo `st7796.c`, sin LVGL ni la capa de abstracción del BSP, pero reutiliza los componentes compartidos de controlador de hardware `touch_gt911` y `bus_i2c`.
- **[Hardware_Peripheral_Drivers / touch_drivers](touch_drivers.md)** — La app de fábrica reutiliza los controladores compartidos `touch_gt911` y `bus_i2c` de la biblioteca de controladores de hardware, evitando reimplementar el protocolo I2C del GT911. Con la pantalla ocurre lo contrario: se reimplementa de forma autónoma.
- **[esp32s3_bzm_tft35_gt911_build_scripts](esp32s3_bzm_tft35_gt911_build_scripts.md)** — Los `build_scripts/` a nivel de placa (`build_one.py`, `common.py`, `variants.py`) orquestan la compilación del binario de fábrica en las distintas variantes de firmware.
- **Apps de fábrica hermanas** — Arquitectónicamente idénticas a [`pibot_pendant_v1_0_factory_app`](pibot_pendant_v1_0_factory_app.md) y [`esp32s3_8048s070c_factory_app`](esp32s3_8048s070c_factory_app.md). Diferencias clave con pibot_pendant_v1_0: pantalla SPI ST7796 (frente a ILI9341 SPI), táctil capacitivo GT911 I2C (frente a XPT2046 SPI resistivo), sin botones físicos, sin bootloader personalizado, panel más grande de 320×480 con fuente de 11×21. Diferencias clave con 8048s070c: pantalla SPI (frente a EK9716 RGB en paralelo), 320×480 en vertical (frente a 800×480), sin necesidad de reescalar coordenadas para el GT911.


## Documentos relacionados (análisis en profundidad)

- [esp32s3_bzm_tft35_gt911_factory_app_flash_tools](esp32s3_bzm_tft35_gt911_factory_app_flash_tools.md)
- [esp32s3_bzm_tft35_gt911_factory_app_recovery](esp32s3_bzm_tft35_gt911_factory_app_recovery.md)


## Documentos de diseño (repositorio)

- [factory_app_technical_doc.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/factory_app_technical_doc.md)
