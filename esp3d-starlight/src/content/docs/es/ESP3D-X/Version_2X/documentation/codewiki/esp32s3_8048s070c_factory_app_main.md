---
title: "esp32s3_8048s070c_factory_app_main"
---

# esp32s3_8048s070c_factory_app_main

## Descripción general

El módulo `esp32s3_8048s070c_factory_app_main` es el **punto de entrada de la aplicación de recuperación** para la placa ESP32-S3 8048S070C. Se ejecuta desde la partición OTA dedicada `factory` y proporciona un menú navegable con táctil que permite a los operadores:

- Arrancar una partición de aplicación OTA concreta (`app0` o `app1`)
- Grabar un nuevo firmware principal desde una tarjeta SD (`esp3dfw.bin`)
- Grabar nuevos datos de recursos de la interfaz desde una tarjeta SD (`ui_resources.bin`)
- (Opcional, solo para depuración) Capturar instantáneas de pantalla RGB565 sin procesar en la SD mediante GPIO0

El módulo es el equivalente directo de [`pibot_pendant_v1_0_factory_app_main`](pibot_pendant_v1_0_factory_app_main.md): comparte la misma arquitectura de menú, el mismo mecanismo de restauración OTA y el mismo conjunto de acciones, pero está destinado a una **placa solo táctil**: la 8048S070C **no tiene botones físicos ni enganche de bootloader personalizado**. Toda la navegación se gestiona mediante tres botones virtuales representados en la parte inferior de la pantalla, que se pulsan a través de la pantalla táctil capacitiva GT911. Un codificador rotatorio y los botones físicos están admitidos a nivel de arquitectura, pero no están poblados (`GPIO_NUM_NC`) en la placa comercializada; sus rutas de código tienen guardas y se convierten en operaciones nulas en tiempo de ejecución.

---

## Contexto de hardware de la placa

| Propiedad | Valor |
|---|---|
| MCU | ESP32-S3 |
| Pantalla | 800 × 480, RGB paralelo (controlador EK9716) |
| Orientación física del cristal | Apaisado |
| Montaje en la carcasa del mando CNC | Rotado 90° |
| Lienzo lógico | 480 de ancho × 272 de alto (vertical) |
| Controlador táctil | GT911 capacitivo, I2C |
| Botones físicos | Ninguno — `BUTTON_n_PIN = GPIO_NUM_NC` |
| Codificador | Ninguno — `ENCODER_A/B_PIN = GPIO_NUM_NC` |
| Zumbador | Ninguno — `BUZZER_PIN = GPIO_NUM_NC` |
| Tarjeta SD | SPI (FATFS, montada en `/sdcard`) |
| Disparo de instantánea | GPIO0 (botón BOOT) — solo cuando se define `ENABLE_SNAPSHOT` |

Dado que esta placa no tiene botón físico de arranque, **no hay bootloader personalizado** para la aplicación de fábrica. La entrada en la partición de fábrica se produce exclusivamente mediante el comando de software `[ESP444]FACTORY` emitido por el firmware principal (véase `esp444.cpp`).

---

## Arquitectura

### Estructura del módulo

```
boards/esp32s3_8048s070c/Factory/main/
├── main.c              ← This module: app entry, menu, OTA actions
├── factory_log.h       ← Compile-time log gate (FACTORY_LOGD macro)
├── gfx.c / gfx.h       ← Pixel drawing layer, snapshot capture
├── buttons.c           ← GPIO button polling (no-op on this board)
├── encoder.c           ← PCNT quadrature decoder (no-op on this board)
├── touch.c / touch.h   ← GT911 I2C capacitive touch driver
├── buzzer.c            ← GPIO square-wave buzzer (no-op on this board)
└── sdcard.c            ← SPI FATFS SD mount / unmount
```

### Posición en el árbol de módulos

```
esp32s3_8048s070c_factory_app
├── esp32s3_8048s070c_factory_app_main      ← THIS MODULE
├── esp32s3_8048s070c_factory_app_display   (gfx.c)
├── esp32s3_8048s070c_factory_app_input     (buttons, encoder, touch, buzzer)
├── esp32s3_8048s070c_factory_app_storage   (sdcard.c)
└── esp32s3_8048s070c_factory_app_tools     (flash scripts)
```

El BSP (`esp32s3_8048s070c_bsp`) **no se usa** en la aplicación de fábrica. La aplicación de fábrica controla el hardware directamente mediante sus propios controladores ligeros, en lugar de la capa BSP integrada con LVGL que usa el firmware principal.

---

## Arquitectura de componentes

```mermaid
graph TD
    subgraph Factory["Aplicación de fábrica - esp32s3_8048s070c"]
        MAIN["main.c\n─────────────\napp_main()\nrestore_otadata_from_backup()\nboot_partition()\nMáquina de estados del menú\nAcciones de grabación OTA\nCoordinador de instantáneas"]

        GFX["gfx.c\n─────────────\ngfx_init / gfx_clear\ngfx_draw_string / gfx_hline\ngfx_fill_rect / gfx_rect\ngfx_flush\ngfx_snapshot_begin/end"]

        TOUCH["touch.c\n─────────────\ntouch_init() - GT911 I2C\ntouch_read() → touch_point_t"]

        BTN["buttons.c\n─────────────\nbuttons_init()\nbutton_wait_press()\n[no-op: GPIO_NUM_NC]"]

        ENC["encoder.c\n─────────────\nencoder_init()\nencoder_read()\n[no-op: GPIO_NUM_NC]"]

        BUZ["buzzer.c\n─────────────\nbuzzer_init()\nbuzzer_beep_short()\n[no-op: GPIO_NUM_NC]"]

        SD["sdcard.c\n─────────────\nsdcard_mount()\nsdcard_unmount()"]

        LOG["factory_log.h\n─────────────\nmacro FACTORY_LOGD\nfactory_log_silence_sd_stack()"]
    end

    subgraph HW["Hardware / ESP-IDF"]
        FLASH["esp_ota_ops\nesp_flash\nesp_partition"]
        GT911["GT911 táctil\nI2C"]
        EK9716_HW["Driver EK9716\nRGB en paralelo"]
        SDSPI["SPI FATFS\n/sdcard"]
        GPIO0["GPIO0\nDisparador de instantánea"]
    end

    MAIN --> GFX
    MAIN --> TOUCH
    MAIN --> BTN
    MAIN --> ENC
    MAIN --> BUZ
    MAIN --> SD
    MAIN --> LOG
    MAIN --> FLASH

    GFX --> EK9716_HW
    TOUCH --> GT911
    SD --> SDSPI
```

---

## Estructuras de datos clave

### `menu_item_t`

Describe una entrada individual del menú de recuperación.

```c
typedef struct {
    const char *label;       // Display string
    menu_action_t action;    // Enum identifying the action to execute
    uint16_t color;          // RGB565 foreground color when not selected
} menu_item_t;
```

**Acciones del menú (`menu_action_t`):**

| Valor de enumeración | Efecto |
|---|---|
| `MENU_ACTION_BOOT_APP0` | Establece la partición de arranque en `app0` y reinicia |
| `MENU_ACTION_BOOT_APP1` | Establece la partición de arranque en `app1` y reinicia |
| `MENU_ACTION_SD_UPDATE_APP0` | Graba `esp3dfw.bin` desde SD en `app0` |
| `MENU_ACTION_SD_UPDATE_APP1` | Graba `esp3dfw.bin` desde SD en `app1` |
| `MENU_ACTION_SD_UPDATE_RES` | Graba `ui_resources.bin` desde SD en la partición `ui_resources` |

### `touch_point_t`

Devuelto por `touch_read()` tras escalar las coordenadas en bruto del GT911 a coordenadas lógicas de pantalla.

```c
typedef struct {
    bool    pressed;   // True when a touch contact exists
    int16_t x;         // Scaled X in [0, SCREEN_WIDTH)
    int16_t y;         // Scaled Y in [0, SCREEN_HEIGHT)
} touch_point_t;
```

---

## Mapa de direcciones de flash (restauración OTA)

El firmware principal (mediante `esp444.cpp`) escribe una copia de seguridad del sector de datos OTA en un área reservada antes de cambiar la partición de arranque a la de fábrica. Al arrancar, este módulo lee la copia de seguridad y restaura la configuración OTA original, y después borra el sector de la copia de seguridad para que no se repita.

```
Flash address map (relevant region)
────────────────────────────────────────
0x00000  Bootloader
   ...
0x0B000  OTADATA_BACKUP_OFFSET   ← 4 KB backup sector (written by main firmware)
           [entry1 — 32 bytes]
           [entry2 — 32 bytes]
           [zeros until...]
   0x40:  BACKUP_MAGIC (0xAA55AA55)
0x0C000  Partition table
0x0D000  NVS partition
   ...
0x10000  OTADATA_OFFSET          ← Live OTA data (2 × 4 KB sectors)
0x11000
   ...
[app partitions]
```

> **Nota sobre la portabilidad:** `OTADATA_BACKUP_OFFSET` (0xB000) debe situarse después del final del bootloader y antes de la tabla de particiones (0xC000), y debe estar alineado a 4 KB. Al portar a otra placa, recalcule este valor y manténgalo idéntico en `factory/main/main.c` y en el `esp444.cpp` del firmware principal.

> **Requisito de compilación:** `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` es obligatorio en el `sdkconfig` de la aplicación de fábrica porque el desplazamiento de la copia de seguridad queda por debajo del límite de la primera partición. Esto es intencionado: la aplicación de fábrica es una herramienta de recuperación privilegiada que gestiona la memoria flash directamente.

---

## Secuencia de arranque

```mermaid
sequenceDiagram
    participant POR as Encendido / Reinicio
    participant BL as Bootloader
    participant FM as Firmware principal (app0/app1)
    participant FA as App de fábrica (app_main)
    participant Flash as Memoria flash SPI

    POR->>BL: Arranque
    BL->>BL: Leer otadata, seleccionar la partición activa
    BL->>FM: Iniciar el firmware principal

    note over FM: [ESP444] Comando FACTORY recibido
    FM->>Flash: Escribir la copia de seguridad de otadata en 0xB000
    FM->>Flash: esp_ota_set_boot_partition("factory")
    FM->>FM: esp_restart()

    BL->>FA: Iniciar la app de fábrica

    FA->>Flash: restore_otadata_from_backup()
    note over FA: Lee la marca mágica en 0xB040,<br/>restaura las entradas en 0x10000,<br/>borra el sector de copia de seguridad

    FA->>FA: factory_log_silence_sd_stack()
    FA->>FA: ek9716_init() + gfx_init()
    FA->>FA: buttons_init() [sin efecto]
    FA->>FA: encoder_init() [sin efecto]
    FA->>FA: touch_init() [GT911 vía I2C]
    FA->>FA: buzzer_init() [sin efecto]
    FA->>FA: Comprobar la existencia de la partición app1
    FA->>FA: probe_sd_files()
    FA->>FA: draw_menu()
    FA->>FA: Entrar en el bucle principal de entrada
```

---

## Bucle principal — Distribución de entradas

Las tres fuentes de entrada (botones físicos, codificador y táctil) se unifican en una única función `dispatch_button()`. Dado que en esta placa los botones físicos y el codificador no están poblados, la ruta táctil es el **único mecanismo de entrada activo en tiempo de ejecución**.

```mermaid
flowchart TD
    LOOP([Tick del bucle principal])

    LOOP --> SNAP{{"ifdef ENABLE_SNAPSHOT\nsnapshot_check()"}}
    SNAP --> ENC_READ["encoder_read()\ndevuelve 0 - sin codificador"]
    ENC_READ --> ENC_ACT{enc != 0?}
    ENC_ACT -- "Sentido horario: positivo" --> UP["menu_move(-1)\ndesplazar hacia arriba"]
    ENC_ACT -- "Sentido antihorario: negativo" --> DOWN["menu_move(+1)\ndesplazar hacia abajo"]
    ENC_ACT -- "0" --> BTN_WAIT["button_wait_press(100 ms)\ndevuelve BTN_NONE"]
    UP --> BTN_WAIT
    DOWN --> BTN_WAIT
    BTN_WAIT --> DISPATCH1["dispatch_button(BTN_NONE)\nsin operación"]
    DISPATCH1 --> TOUCH_READ["touch_read() - GT911 activo"]
    TOUCH_READ --> TOUCH_PRESS{"¿Pulsado Y\nno pulsado\npreviamente?"}
    TOUCH_PRESS -- Sí --> HIT["touch_hint_hit_test(x, y)"]
    HIT --> VBTN{vbtn != BTN_NONE?}
    VBTN -- Sí --> FEEDBACK["draw_button_hint_pressed(vbtn)\nbuzzer_beep_short() - sin efecto\nvTaskDelay(80 ms)\ndraw_button_hints()"]
    FEEDBACK --> DISPATCH2["dispatch_button(vbtn)"]
    DISPATCH2 --> ACTION{botón}
    ACTION -- BTN_1 --> MU["menu_move(-1)"]
    ACTION -- BTN_2 --> MD["menu_move(+1)"]
    ACTION -- BTN_3 --> EXE["execute_selected_action()"]
    VBTN -- No --> LOOP
    TOUCH_PRESS -- No --> LOOP
    MU --> LOOP
    MD --> LOOP
    EXE --> LOOP
```

---

## Diseño de la pantalla

El lienzo lógico tiene 480 px de ancho × 272 px de alto (orientación vertical en la carcasa). Todas las constantes de coordenada Y se escalan ×0.85 con respecto a las placas de referencia de 320 px de ancho en orientación vertical (p. ej., `esp32_3248s035r`).

```
┌─────────────────────────────────────────────────────────────────────────┐  y=0
│  ╔═══════════════════════════════════════════════════════════════════╗   │
│  ║         Recovery v1.2.3              (title, cyan)               ║   │  y=13
│  ║  ───────────────────────────────────────────────────────────     ║   │  y=40
│  ║  Active: app0                        (yellow)                    ║   │  y=45
│  ║  SD: FW RES             (gray label / green FW / cyan RES)       ║   │  y=68
│  ║  ───────────────────────────────────────────────────────────     ║   │  y=88
│  ║                                                                  ║   │
│  ║  ██████████████████  Boot app0  (selected — blue highlight box)  ║   │  y=94
│  ║                       SD → app0                (green)           ║   │  y=128
│  ║                       SD → resources           (cyan)            ║   │  y=162
│  ║                                                                  ║   │
│  ║  ───────────────────────────────────────────────────────────     ║   │
│  ║       Power off to cancel   (or transient status message)        ║   │  STATUS_Y
│  ║  ───────────────────────────────────────────────────────────     ║   │
│  ║                                                                  ║   │
│  ║    ◎ Up         ◎ Down       ✓ OK                               ║   │  BTN_HINT_CY
│  ╚═══════════════════════════════════════════════════════════════════╝   │  y=271
└─────────────────────────────────────────────────────────────────────────┘
```

### Geometría de la barra de botones virtuales

En la parte inferior de la pantalla se dibujan tres objetivos táctiles circulares. La detección de pulsaciones divide la pantalla en los **puntos medios entre los centros de los iconos** en lugar de en tercios del ancho de la pantalla, porque en este lienzo ancho los iconos están agrupados alrededor del centro de la pantalla.

| Botón virtual | Constante de X central | Icono | Acción |
|---|---|---|---|
| BTN_1 (Arriba) | `SCREEN_WIDTH/2 − 100` | ↑ flecha | `menu_move(-1)` |
| BTN_2 (Abajo) | `SCREEN_WIDTH/2` | ↓ flecha | `menu_move(+1)` |
| BTN_3 (OK) | `SCREEN_WIDTH/2 + 100` | ✓ marca | `execute_selected_action()` |

---

## Referencia de funciones

### `app_main()`

Punto de entrada de la aplicación ESP-IDF. Orquesta la secuencia completa de arranque y ejecuta indefinidamente el bucle principal de entrada. Nunca devuelve el control.

### `restore_otadata_from_backup()`

```c
static bool restore_otadata_from_backup(void);
```

Se llama como la primera operación en `app_main()`, antes de cualquier inicialización de hardware. Lee la marca de 4 bytes en `OTADATA_BACKUP_OFFSET + BACKUP_MAGIC_OFFSET`. Si la marca coincide con `0xAA55AA55`:

1. Lee ambas entradas de datos OTA de 32 bytes desde el sector de copia de seguridad.
2. Borra el área de datos OTA activa (dos sectores de 4 KB en `OTADATA_OFFSET`).
3. Vuelve a escribir cualquier entrada no vacía.
4. Borra el sector de copia de seguridad para que la restauración no se repita en el próximo reinicio.

Devuelve `true` si se encontró una copia de seguridad y se actuó sobre ella.

### `boot_partition(const char *label)`

Busca la partición de aplicación indicada, llama a `esp_ota_set_boot_partition()` y llama a `esp_restart()`. Registra un error y termina sin reiniciar si no se encuentra la partición o si la llamada OTA falla.

### `probe_sd_files()`

Monta la tarjeta SD, comprueba la existencia de `esp3dfw.bin` y `ui_resources.bin`, y después la desmonta. Establece las banderas a nivel de módulo `sd_has_fw` y `sd_has_res`, que usa `draw_sd_indicators()` para mostrar pistas sobre el contenido de la SD en la cabecera del menú.

### `touch_hint_hit_test(int x, int y)`

Devuelve el `button_id_t` virtual (`BTN_1` / `BTN_2` / `BTN_3` / `BTN_NONE`) correspondiente a una coordenada táctil. Solo se activa cuando `y >= BTN_HINT_BASE_Y`. Los límites de columna se calculan como los puntos medios entre `BTN_HINT_CX1`, `BTN_HINT_CX2`, `BTN_HINT_CX3`.

### `dispatch_button(button_id_t btn)`

Manejador unificado para todas las fuentes de entrada. Asocia `BTN_1` → `menu_move(-1)`, `BTN_2` → `menu_move(+1)`, `BTN_3` → `execute_selected_action()`. Ignora `BTN_NONE`.

### `execute_selected_action()`

Lee `menu_items[menu_selected].action` y llama a la función de acción correspondiente (`action_boot_partition`, `action_sd_update` o `action_sd_update_res`).

---

## Acciones de actualización desde la tarjeta SD

### `action_sd_update(const char *target_label)`

Transfiere `esp3dfw.bin` desde la SD a la partición de aplicación OTA indicada mediante la API OTA de ESP-IDF (`esp_ota_begin` / `esp_ota_write` / `esp_ota_end`). Lee y escribe en bloques de 1 KB; llama a `draw_progress()` en cada cambio de porcentaje. Si tiene éxito:

- Fija la partición de arranque en la partición de destino actualizada.
- Renombra `esp3dfw.bin` → `esp3dfw.ok`.
- Reinicia después de 2 segundos.

Si falla:
- Renombra `esp3dfw.bin` → `esp3dfw.bad`.
- Vuelve al menú de recuperación después de 3 segundos.
- Vuelve a comprobar los archivos de la SD para actualizar los indicadores de la cabecera.

### `action_sd_update_res()`

Transfiere `ui_resources.bin` desde la SD directamente a la partición de datos `ui_resources` usando `esp_partition_erase_range` + `esp_partition_write`. Lee y registra la cabecera de compilación de 16 bytes (`"ESP3"` + cadena de variante de 12 caracteres) para detectar discrepancias de variante antes de la grabación. Si tiene éxito:

- Renombra `ui_resources.bin` → `ui_resources.ok`.
- Reinicia después de 2 segundos.

Si falla:
- Renombra `ui_resources.bin` → `ui_resources.bad`.
- Vuelve al menú de recuperación.

---

## Convención de nombres de los archivos de la SD

| Ruta | Propósito |
|---|---|
| `/sdcard/esp3dfw.bin` | Imagen principal de firmware a grabar |
| `/sdcard/esp3dfw.ok` | Renombrado desde `.bin` tras una grabación correcta |
| `/sdcard/esp3dfw.bad` | Renombrado desde `.bin` tras una grabación fallida |
| `/sdcard/ui_resources.bin` | Imagen de la partición de recursos de la UI |
| `/sdcard/ui_resources.ok` | Renombrado tras una grabación correcta |
| `/sdcard/ui_resources.bad` | Renombrado tras una grabación fallida |
| `/sdcard/snap%03d.raw` | Instantáneas de depuración (si se define `ENABLE_SNAPSHOT`) |

---

## Grabación del firmware en SD — Diagrama de secuencia

```mermaid
sequenceDiagram
    participant User as Usuario (táctil)
    participant MAIN as main.c
    participant GFX as gfx.c
    participant SD as sdcard.c
    participant OTA as esp_ota_ops

    User->>MAIN: Pulse OK (BTN_3) con "SD to app0" seleccionado
    MAIN->>GFX: draw_flashing_screen()
    MAIN->>SD: sdcard_mount()
    SD-->>MAIN: ESP_OK
    MAIN->>SD: fopen("/sdcard/esp3dfw.bin", "rb")
    SD-->>MAIN: FILE*
    MAIN->>OTA: esp_ota_begin(app0_part, fw_size, &handle)
    OTA-->>MAIN: ESP_OK

    loop Cada bloque de 1 KB
        MAIN->>SD: fread(buf, 1, 1024, file)
        MAIN->>OTA: esp_ota_write(handle, buf, read_len)
        MAIN->>GFX: draw_progress(percent)
    end

    MAIN->>OTA: esp_ota_end(handle)
    MAIN->>OTA: esp_ota_set_boot_partition(app0_part)
    MAIN->>GFX: draw_result(true, "Success! Rebooting...")
    MAIN->>SD: renombrar esp3dfw.bin a esp3dfw.ok
    MAIN->>SD: sdcard_unmount()
    MAIN->>MAIN: vTaskDelay(2000 ms) + esp_restart()
```

---

## Subsistema de instantáneas (opcional — `ENABLE_SNAPSHOT`)

Al compilar con `ENABLE_SNAPSHOT`, pulsar GPIO0 (el botón BOOT en los módulos ESP32-S3) activa una captura de pantalla completa en la tarjeta SD.

```mermaid
flowchart LR
    GPIO0["Botón BOOT GPIO0\npulsado"] --> SC["snapshot_check()\nantirrebote de 50 ms"]
    SC --> SN["snap_find_next_number()\nbusca el siguiente\nsnap###.raw libre en SD"]
    SN --> MT["sdcard_mount()"]
    MT --> BEG["gfx_snapshot_begin(path)\nabre el archivo .raw\nescribe la cabecera: ancho+alto como u32 LE\nrellena el fotograma de negro"]
    BEG --> RD["Redibujo completo de la pantalla:\ndraw_menu() O\ndraw_flashing_screen() + draw_progress()"]
    RD --> SW["snap_write() es llamada por cada primitiva gfx\ndurante el redibujo: los píxeles se\nescriben en .raw con el desplazamiento correcto fila x col"]
    SW --> END["gfx_snapshot_end()\ncierra el archivo e incrementa el contador"]
    END --> WAIT["Esperar a que se suelte GPIO0\n+ antirrebote de 50 ms"]
```

**Formato de archivo sin procesar:** `[width: u32 LE][height: u32 LE][RGB565 pixels, row-major, native byte order]`

Los archivos `.raw` se pueden convertir a PNG con `boards/esp32s3_8048s070c/Factory/tools/raw2png/snap2png.py`.

Las variables de estado `s_snap_in_flash` y `s_flash_last_percent` garantizan que la instantánea vuelva a dibujar la pantalla correcta (grabación en curso o menú en reposo) incluso cuando se activa a mitad de una actualización.

---

## Sistema de registro

### Macro `FACTORY_LOGD` (`factory_log.h`)

Una **compuerta de registro en tiempo de compilación** independiente del nivel de registro principal de `sdkconfig`:

```c
#if FACTORY_LOG_LEVEL          // Controlled by ENABLE_FACTORY_DEBUG_LOG in CMakeLists.txt
#define FACTORY_LOGD(tag, fmt, ...) ESP_LOGI(tag, fmt, ##__VA_ARGS__)
#else
#define FACTORY_LOGD(tag, fmt, ...) do {} while (0)
#endif
```

`ESP_LOGW` y `ESP_LOGE` están siempre activos independientemente de `FACTORY_LOG_LEVEL`.

### `factory_log_silence_sd_stack()`

Se llama como primera instrucción en `app_main()`. Desactiva en tiempo de ejecución las etiquetas de registro internas detalladas de SD/FATFS de ESP-IDF para evitar que el ruido de la pila SD oculte la lógica de la app de fábrica en compilaciones de depuración:

```
sdmmc  vfs_fat_sdmmc  sdmmc_periph  sdmmc_req
sdmmc_common  fatfs  sdspi  sd_diskio
```

---

## Comparación con los módulos de placas hermanas

Este módulo es arquitectónicamente idéntico a los módulos main de la app de fábrica de las placas hermanas. Diferencias clave frente a la implementación de referencia:

| Característica | pibot_pendant_v1_0 | esp32s3_8048s070c |
|---|---|---|
| Controlador de pantalla | ILI9341 (SPI) | EK9716 (RGB paralelo) |
| Controlador táctil | Resistivo / ninguno | GT911 capacitivo (I2C) |
| Botones físicos | Sí (GPIO) | No — `GPIO_NUM_NC` |
| Codificador | Sí (PCNT) | No — `GPIO_NUM_NC` |
| Zumbador | Sí (GPIO) | No — `GPIO_NUM_NC` |
| Bootloader personalizado | Sí (mantener pulsado el botón físico) | No — solo activación por software |
| Barra de botones virtual | Sí (alternativa táctil) | Sí (entrada principal y única) |
| Resolución lógica de la pantalla | 320 × 480 retrato | 480 × 272 retrato (rotado) |
| Escala Y del diseño | 1.0× (referencia) | ~0.85× de la referencia |

Las placas con un perfil similar (panel RGB, solo táctil, sin punto de entrada al bootloader) incluyen `esp32s3_8048s043c`, `esp32s3_8048s050c` y `esp32s3_8048_touch_lcd_7`. Sus módulos main de la app de fábrica siguen el mismo patrón.

---

## Configuración de la compilación

### Banderas de funciones (CMakeLists.txt)

| Bandera | Efecto |
|---|---|
| `ENABLE_FACTORY_DEBUG_LOG` | Establece `FACTORY_LOG_LEVEL=1`; habilita la salida de `FACTORY_LOGD` |
| `ENABLE_SNAPSHOT` | Habilita la captura de instantáneas de GPIO0; añade llamadas a `snapshot_check()` en todo el bucle principal y en las acciones de grabación |
| `ENABLE_CUSTOM_BOOT_LOADER` | **No establecida** para esta placa — la entrada en la app de fábrica se activa solo por software |
| `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` | **Obligatorio** en el sdkconfig de fábrica para permitir escrituras directas en flash en la región previa a la partición que utiliza la restauración de la copia de seguridad OTA |

### Constantes de compilación clave (`main.c`)

| Constante | Valor | Descripción |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | Dirección de flash de los datos OTA activos |
| `OTADATA_SECTOR_SIZE` | `0x1000` | 4 KB por sector |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | Dirección del sector de copia de seguridad escrito por el firmware principal |
| `BACKUP_MAGIC_OFFSET` | `0x40` | Desplazamiento de la palabra mágica dentro del sector de copia de seguridad |
| `BACKUP_MAGIC` | `0xAA55AA55` | Centinela que confirma que existe una copia de seguridad válida |
| `MENU_START_Y` | `94` | Píxel Y del primer elemento del menú |
| `MENU_ITEM_H` | `34` | Altura de cada elemento del menú en píxeles |
| `BTN_CIRCLE_R` | `30` | Radio de los círculos de los botones virtuales |
| `BTN_HINT_CX1/2/3` | `SW/2−100`, `SW/2`, `SW/2+100` | Centros X de los tres botones virtuales |

---

## Documentación relacionada

- [`esp32s3_8048s070c_factory_app_display`](esp32s3_8048s070c_factory_app_display.md) — Capa de dibujo GFX y escritor del archivo de instantáneas (`gfx.c`)
- [`esp32s3_8048s070c_factory_app_input`](esp32s3_8048s070c_factory_app_input.md) — Controladores de táctil (GT911), botones, codificador y zumbador
- [`esp32s3_8048s070c_factory_app_storage`](esp32s3_8048s070c_factory_app_storage.md) — Montaje/desmontaje FATFS SPI de la tarjeta SD (`sdcard.c`)
- [`esp32s3_8048s070c_factory_app_tools`](esp32s3_8048s070c_factory_app_tools.md) — Scripts auxiliares de grabación en flash y conversor de instantáneas
- [`esp32s3_8048s070c_bsp`](esp32s3_8048s070c_bsp.md) — Board Support Package (utilizado solo por el firmware principal, no por esta app de fábrica)
- [`pibot_pendant_v1_0_factory_app_main`](pibot_pendant_v1_0_factory_app_main.md) — Implementación de referencia (botones físicos, pantalla ILI9341 SPI)
- `docs/Factory/` — Documentación de diseño de la app de fábrica y del bootloader
- `docs/architecture/display_drivers.md` — Controlador del panel RGB EK9716, orientación y semántica de rotación
