---
title: "Módulo de recuperación de fábrica del ESP32S3-ZX3D50CE02S-USRC-4832"
---

# Módulo de recuperación de fábrica del ESP32S3-ZX3D50CE02S-USRC-4832

## Descripción general

El módulo `esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery` contiene la **lógica de la aplicación de recuperación** integrada en la partición de fábrica de la placa ESP32S3-ZX3D50CE02S-USRC-4832. Ofrece un menú mínimo navegable con pantalla táctil que se ejecuta de forma independiente del firmware principal y permite recuperar el dispositivo en campo mediante actualizaciones de firmware y de recursos basadas en tarjeta SD, así como la selección manual de las particiones de arranque.

Este módulo es el submódulo de recuperación del [esp32s3_zx3d50ce02s_usrc_4832_factory_app](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md) principal. Está implementado en dos archivos:

| Archivo | Propósito |
|---|---|
| `boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/main/main.c` | Aplicación de recuperación: menú, restauración OTA, grabación en SD, renderizado de la interfaz |
| `boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/main/factory_log.h` | Control del registro de depuración en tiempo de compilación y silenciador de la pila SD |

---

## Restricciones específicas de la placa

Esta placa **no tiene botones físicos, ni codificador, ni zumbador**: todos los pines GPIO correspondientes son `GPIO_NUM_NC`. La navegación es exclusivamente **táctil** y utiliza tres botones virtuales en pantalla situados en la parte inferior de la pantalla.

| Hardware | Presente | Detalle |
|---|---|---|
| Pantalla | ✅ | ST7796, 480×320, bus paralelo Intel 8080 (I80) |
| Táctil | ✅ | FT5x06, I2C |
| Botones físicos | ❌ | Todos `GPIO_NUM_NC` |
| Codificador rotatorio | ❌ | Todos `GPIO_NUM_NC` |
| Zumbador | ❌ | `GPIO_NUM_NC` |
| Tarjeta SD | ✅ | Bus SPI, sistema de archivos FAT, montada en `/sdcard` |
| Instantánea (GPIO0) | Opcional | Indicador de compilación `ENABLE_SNAPSHOT` |

> **Línea de reinicio compartida**: `TFT_RST_PIN` reinicia a la vez el panel de pantalla ST7796 y el controlador táctil FT5x06. `st7796_i80_init()` debe ejecutarse siempre **antes** que `touch_init()`. Consulte el [submódulo de pantalla](esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md) para ver los detalles del controlador.

El código del controlador de botones/codificador/zumbador es **idéntico al de otras placas** (por ejemplo, `pibot_pendant_v1_0`) y simplemente no realiza ninguna operación cuando el GPIO es `GPIO_NUM_NC`, de modo que la misma fuente de firmware se compila limpiamente para todas las variantes.

---

## Arquitectura del módulo

```mermaid
graph TD
    subgraph Recovery["Módulo de recuperación (main.c + factory_log.h)"]
        APP["app_main()"]
        OTA["restore_otadata_from_backup()"]
        MENU["Menu System\ndraw_menu / draw_menu_item\nmenu_move / menu_select"]
        DISPATCH["dispatch_button()"]
        ACTIONS["Actions\naction_boot_partition()\naction_sd_update()\naction_sd_update_res()"]
        TOUCH_HIT["touch_hint_hit_test()"]
        STATUS["show_status() / clear_status()"]
        PROGRESS["draw_progress() / draw_result()"]
        SNAP["Snapshot System\nsnapshot_take() / snapshot_check()\nsnap_find_next_number()"]
        LOG["factory_log_silence_sd_stack()"]
    end

    subgraph Display["Submódulo de visualización"]
        GFX["gfx.c\ngfx_clear / fill_rect / draw_string\ngfx_hline / vline / rect\ngfx_snapshot_begin / end"]
        ST7796["st7796_i80.c\nst7796_i80_init()\nst7796_i80_flush()"]
    end

    subgraph Input["Submódulo de entrada"]
        BTN["buttons.c\nbuttons_init()\nbutton_wait_press()"]
        ENC["encoder.c\nencoder_init()\nencoder_read()"]
        TCH["touch.c\ntouch_init()\ntouch_read()"]
        BUZ["buzzer.c\nbuzzer_init()\nbuzzer_beep_short()"]
    end

    subgraph Storage["Almacenamiento"]
        SD["sdcard.c\nsdcard_mount()\nsdcard_unmount()"]
        FLASH["Memoria flash de ESP-IDF\nesp_ota_begin/write/end\nesp_partition_write\nesp_flash_read/write"]
    end

    APP --> LOG
    APP --> OTA
    APP --> ST7796
    APP --> GFX
    APP --> BTN
    APP --> ENC
    APP --> TCH
    APP --> BUZ
    APP --> MENU
    APP --> DISPATCH

    MENU --> GFX
    MENU --> STATUS
    MENU --> PROGRESS

    DISPATCH --> MENU
    DISPATCH --> ACTIONS

    TOUCH_HIT --> DISPATCH

    ACTIONS --> SD
    ACTIONS --> FLASH
    ACTIONS --> GFX

    OTA --> FLASH
    SNAP --> SD
    SNAP --> GFX
```

---

## Secuencia de inicio

`app_main()` ejecuta una secuencia de inicialización estricta. El orden es crítico debido a la línea de reinicio compartida entre la pantalla y la parte táctil.

```mermaid
sequenceDiagram
    participant OS as FreeRTOS / ESP-IDF
    participant APP as app_main()
    participant LOG as factory_log.h
    participant OTA as Restauración de OTA
    participant DISP as ST7796 I80
    participant GFX as gfx.c
    participant IN as Botones / Codificador / Táctil / Zumbador
    participant SD as sdcard.c

    OS->>APP: app_main() llamado
    APP->>LOG: factory_log_silence_sd_stack()
    Note over LOG: Silencia las etiquetas sdmmc / vfs_fat / sdspi en tiempo de ejecución
    APP->>OTA: restore_otadata_from_backup()
    Note over OTA: Lee el valor mágico en 0xB040<br/>Restaura otadata en 0x10000<br/>Borra el sector de copia de seguridad
    APP->>DISP: st7796_i80_init()
    Note over DISP: Reinicia tanto la pantalla COMO el controlador táctil<br/>(comparten TFT_RST_PIN)
    APP->>APP: gpio_config(TFT_LED) + gpio_set_level HIGH
    APP->>GFX: gfx_init()
    APP->>IN: buttons_init() - sin operación (GPIO_NUM_NC)
    APP->>IN: encoder_init() - sin operación (GPIO_NUM_NC)
    APP->>IN: touch_init()
    Note over IN: FT5x06 mediante I2C<br/>Debe ejecutarse después de st7796_i80_init()
    APP->>IN: buzzer_init() - sin operación (GPIO_NUM_NC)
    APP->>APP: Detectar particiones (¿está app1?)
    APP->>APP: Construir menu_items[]
    APP->>SD: probe_sd_files()
    Note over SD: Comprueba /sdcard/esp3dfw.bin<br/>y /sdcard/ui_resources.bin
    APP->>GFX: draw_menu()
    APP->>APP: Entrar en el bucle principal de eventos
```

---

## Copia de seguridad y restauración de datos OTA

Esta es la primera operación crítica que se realiza al inicio. El firmware principal (`esp444.cpp`) guarda una copia de seguridad de las entradas de la tabla de particiones OTA en una región de memoria flash reservada antes de cambiar a la partición de fábrica. La aplicación de recuperación restaura esta copia de seguridad al inicio, de modo que reiniciar el dispositivo cortando la alimentación desde el modo de recuperación devuelva siempre el equipo a la ranura de firmware correcta.

```mermaid
flowchart TD
    START([app_main se inicia])
    READ_MAGIC["Leer 4 bytes en 0xB000 + 0x40\nOTADATA_BACKUP_OFFSET + BACKUP_MAGIC_OFFSET"]
    CHECK_MAGIC{¿magic == 0xAA55AA55?}
    NO_BACKUP["Registro: No se encontró respaldo\nRetornar false"]
    READ_ENTRIES["Leer entry1[32] desde 0xB000\nLeer entry2[32] desde 0xB020"]
    CHECK_EMPTY{¿Ambas entradas\nrellenas con 0xFF?}
    SKIP["Omitir restauración → goto clear_backup"]
    ERASE_OTA["Borrar el sector otadata 1 en 0x10000\nBorrar el sector otadata 2 en 0x11000"]
    WRITE_OTA["Escribir entry1 en 0x10000\nEscribir entry2 en 0x11000\n(si no está vacío)"]
    CLEAR_BACKUP["Borrar el sector de respaldo en 0xB000"]
    DONE([Continuar el inicio])

    START --> READ_MAGIC --> CHECK_MAGIC
    CHECK_MAGIC -- No --> NO_BACKUP --> DONE
    CHECK_MAGIC -- Sí --> READ_ENTRIES --> CHECK_EMPTY
    CHECK_EMPTY -- Sí --> SKIP --> CLEAR_BACKUP
    CHECK_EMPTY -- No --> ERASE_OTA --> WRITE_OTA --> CLEAR_BACKUP
    CLEAR_BACKUP --> DONE
```

**Constantes del diseño de flash** — deben coincidir exactamente con `esp444.cpp` en el firmware principal:

| Constante | Valor | Descripción |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | Inicio de la región de datos OTA activa |
| `OTADATA_SECTOR_SIZE` | `0x1000` | 4 KB por sector de entrada OTA |
| `OTADATA_ENTRY_SIZE` | `32` | Bytes por entrada OTA |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | Región de copia de seguridad (espacio previo a las particiones, por debajo de `0xC000`) |
| `BACKUP_MAGIC_OFFSET` | `0x40` | Desplazamiento en bytes de la palabra mágica dentro del sector de copia de seguridad |
| `BACKUP_MAGIC` | `0xAA55AA55` | Valor centinela de presencia |

> ⚠️ **`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` es obligatorio** en el sdkconfig de fábrica. De forma predeterminada, el borrado de `0xB000` (por debajo de la primera partición, en `0xD000`) se aborta. La aplicación de fábrica es una herramienta de recuperación privilegiada que gestiona la memoria flash directamente, por lo que esta activación explícita es intencionada.

---

## Sistema de menú de recuperación

El menú es una lista indexada sencilla con resaltado de la selección, representada directamente mediante la capa GFX: sin LVGL y sin dependencia del planificador de FreeRTOS más allá de `vTaskDelay`. Todo el estado del menú se almacena en variables globales de nivel de módulo.

### Modelo de datos del menú

```c
typedef struct {
    const char   *label;    // Display text
    menu_action_t action;   // Action identifier (enum)
    uint16_t      color;    // Text color when not selected
} menu_item_t;

static menu_item_t menu_items[MENU_MAX_ITEMS];  // Max 8 items
static int menu_count    = 0;
static int menu_selected = 0;
```

### Elementos de menú construidos dinámicamente

| Etiqueta del elemento de menú | Condición | Enum de acción |
|---|---|---|
| `Boot app0` | Siempre | `MENU_ACTION_BOOT_APP0` |
| `Boot app1` | Solo si se encuentra la partición `app1` | `MENU_ACTION_BOOT_APP1` |
| `SD -> app0` | Siempre | `MENU_ACTION_SD_UPDATE_APP0` |
| `SD -> app1` | Solo si se encuentra la partición `app1` | `MENU_ACTION_SD_UPDATE_APP1` |
| `SD -> resources` | Siempre | `MENU_ACTION_SD_UPDATE_RES` |

> Esta placa se entrega solo con `app0`. Los elementos de `app1` aparecen solo si la tabla de particiones la incluye.

### Diseño de la pantalla

```
┌──────────────────────────────────────────────────────────────┐  y=0
│              Recovery vX.Y.Z                                  │
│                                                               │  y=40
├───────────────────────────────────────────────────────────────┤
│              Active: app0                                     │  y=45
│ SD: FW RES                                                    │  y=68
├───────────────────────────────────────────────────────────────┤  y=88
│ ▌ Boot app0           (selected - highlight box)             │  y=94
│   Boot app1                                                   │  y=128
│   SD -> app0                                                  │  y=162
│   SD -> app1                                                  │  y=196
│   SD -> resources                                             │  y=230
├───────────────────────────────────────────────────────────────┤  STATUS_Y-7
│              Power off to cancel                              │  STATUS_Y
├───────────────────────────────────────────────────────────────┤  BTN_HINT_BASE_Y
│           (▲)          (▼)          (✓)                      │
└──────────────────────────────────────────────────────────────┘  y=320
```

**Constantes de diseño** (lienzo de 480×320, fuente de 8×16):

| Constante | Valor | Descripción |
|---|---|---|
| `SCREEN_WIDTH` | 480 | De `hw_config.h` |
| `SCREEN_HEIGHT` | 320 | De `hw_config.h` |
| `MENU_START_Y` | 94 | Coordenada Y del primer elemento de menú |
| `MENU_ITEM_H` | 34 | Píxeles por fila de elemento de menú |
| `MENU_PAD_X` | 20 | Margen izquierdo/derecho |
| `FONT_WIDTH` | 8 | Ancho del glifo en píxeles |
| `FONT_HEIGHT` | 16 | Altura del glifo en píxeles |
| `BTN_CIRCLE_R` | 22 | Radio del círculo del botón virtual |
| `BTN_HINT_H` | `2*R+9` | Altura total de la barra de pista del botón |
| `STATUS_Y` | `SCREEN_HEIGHT - 28 - BTN_HINT_H` | Y del texto de pie de página / estado |
| `MENU_HIGHLIGHT` | `RGB565(0,80,160)` | Relleno del cuadro de selección en azul oscuro |
| `MENU_HIGHLIGHT_TXT` | `RGB565(80,160,255)` | Etiqueta seleccionada en azul brillante |

---

## Manejo de entradas y bucle de eventos

El bucle principal sondea de forma concurrente tres fuentes de entrada: el codificador, los botones físicos y la pantalla táctil. Las tres convergen en `dispatch_button()` con un `button_id_t`, lo que mantiene unificada la lógica de acciones con independencia de la fuente de entrada.

```mermaid
flowchart TD
    LOOP([Iteración del bucle principal])
    SNAP_CHK["snapshot_check()\n#ifdef ENABLE_SNAPSHOT"]
    ENC["encoder_read()"]
    ENC_UP{enc > 0?}
    ENC_DN{enc < 0?}
    BTN["button_wait_press(100ms)"]
    TCH["touch_read()"]
    TCH_PRESS{pressed &&\nnot prev pressed?}
    HIT["touch_hint_hit_test(x, y)"]
    HIT_VALID{vbtn != BTN_NONE?}
    FEEDBACK["draw_button_hint_pressed(vbtn)\nbuzzer_beep_short() - no-op\nvTaskDelay(80ms)\ndraw_button_hints()"]
    DISPATCH["dispatch_button(btn / vbtn)"]
    MENU_UP["menu_move(-1) → Arriba"]
    MENU_DN["menu_move(+1) → Abajo"]
    EXEC["execute_selected_action()"]

    LOOP --> SNAP_CHK --> ENC
    ENC --> ENC_UP
    ENC_UP -- Sí --> MENU_UP --> BTN
    ENC_UP -- No --> ENC_DN
    ENC_DN -- Sí --> MENU_DN --> BTN
    ENC_DN -- No --> BTN
    BTN -->|BTN_1| DISPATCH
    BTN -->|BTN_2| DISPATCH
    BTN -->|BTN_3| DISPATCH
    BTN -->|BTN_NONE| TCH
    TCH --> TCH_PRESS
    TCH_PRESS -- No --> LOOP
    TCH_PRESS -- Sí --> HIT --> HIT_VALID
    HIT_VALID -- No --> LOOP
    HIT_VALID -- Sí --> FEEDBACK --> DISPATCH
    DISPATCH -->|BTN_1| MENU_UP
    DISPATCH -->|BTN_2| MENU_DN
    DISPATCH -->|BTN_3| EXEC
    EXEC --> LOOP
    MENU_UP --> LOOP
    MENU_DN --> LOOP
```

### Detección de pulsaciones táctiles en botones virtuales

Los tres botones virtuales (arriba / abajo / ok) están centrados horizontalmente en la pantalla. La detección de pulsaciones divide la pantalla utilizando **los puntos medios entre los centros de los iconos**, y no tercios del ancho de la pantalla, para tener en cuenta correctamente el espaciado no uniforme de los iconos.

```
Screen width: 480 px

  BTN_HINT_CX1 = 240 - 100 = 140   (▲ up)
  BTN_HINT_CX2 = 240             = 240   (▼ down)
  BTN_HINT_CX3 = 240 + 100 = 340   (✓ ok)

  boundary_1_2 = (140 + 240) / 2 = 190
  boundary_2_3 = (240 + 340) / 2 = 290

  Touch zones (y >= BTN_HINT_BASE_Y only):
    x < 190         -> BTN_1 (up)
    190 <= x < 290  -> BTN_2 (down)
    x >= 290        -> BTN_3 (ok)
```

---

## Flujo de grabación del firmware desde la tarjeta SD

`action_sd_update(target_label)` graba `/sdcard/esp3dfw.bin` en la partición de aplicación OTA indicada mediante la API OTA de ESP-IDF.

```mermaid
sequenceDiagram
    participant U as Usuario (BTN_3)
    participant M as main.c
    participant SD as sdcard.c
    participant OTA as ESP-IDF OTA API
    participant FLASH as SPI Flash

    U->>M: execute_selected_action() -> action_sd_update("app0")
    M->>M: esp_partition_find_first(TYPE_APP, ANY, "app0")
    M->>SD: sdcard_mount()
    M->>M: fopen("/sdcard/esp3dfw.bin", "rb")
    M->>M: Validar el tamaño: > 0 y <= tamaño de la partición
    M->>M: draw_flashing_screen()
    M->>OTA: esp_ota_begin(update_part, fw_size, &handle)
    loop Fragmentos de 1 KB
        M->>M: fread(buf, 1, 1024, file)
        M->>OTA: esp_ota_write(handle, buf, read_len)
        M->>M: draw_progress(percent)
    end
    M->>OTA: esp_ota_end(handle)
    M->>OTA: esp_ota_set_boot_partition(update_part)
    M->>M: renombrar esp3dfw.bin a esp3dfw.ok  (o .bad en caso de error)
    M->>SD: sdcard_unmount()
    alt Éxito
        M->>M: draw_result(true, "Success! Rebooting...")
        M->>FLASH: esp_restart()
    else Fallo
        M->>M: draw_result(false, "FAILED! Power cycle.")
        M->>M: probe_sd_files() + draw_menu()
    end
```

**Convenciones de nombres de los archivos SD:**

| Archivo | Función |
|---|---|
| `/sdcard/esp3dfw.bin` | Entrada — binario de firmware a grabar |
| `/sdcard/esp3dfw.ok` | Salida — renombrado desde `.bin` en caso de éxito |
| `/sdcard/esp3dfw.bad` | Salida — renombrado desde `.bin` en caso de error |
| `/sdcard/ui_resources.bin` | Entrada — binario de recursos de la interfaz de usuario a grabar |
| `/sdcard/ui_resources.ok` | Salida — renombrado desde `.bin` en caso de éxito |
| `/sdcard/ui_resources.bad` | Salida — renombrado desde `.bin` en caso de error |

---

## Flujo de grabación de recursos desde la tarjeta SD

`action_sd_update_res()` graba `/sdcard/ui_resources.bin` en la partición de datos `ui_resources` mediante borrado y escritura directos de la partición (no mediante la API OTA, ya que se trata de una partición de datos).

```mermaid
sequenceDiagram
    participant M as main.c
    participant SD as sdcard.c
    participant PART as API de particiones de ESP-IDF

    M->>PART: esp_partition_find_first(TYPE_DATA, ANY, "ui_resources")
    M->>SD: sdcard_mount()
    M->>M: fopen("/sdcard/ui_resources.bin", "rb")
    M->>M: Leer la cabecera de compilación de 16 bytes
    Note over M: Bytes 0-3: valor mágico 'ESP3'<br/>Bytes 4-15: cadena de variante de 12 caracteres<br/>Registrar la variante o advertir si no hay cabecera
    M->>M: Validar el tamaño del archivo: > 0 y <= tamaño de la partición
    M->>M: draw_flashing_screen()
    M->>PART: esp_partition_erase_range(res_part, 0, res_part->size)
    loop Bloques de 1 KB
        M->>M: fread(buf, 1, 1024, file)
        M->>PART: esp_partition_write(res_part, offset, buf, read_len)
        M->>M: draw_progress(percent)
    end
    M->>M: renombrar ui_resources.bin a .ok o .bad
    M->>SD: sdcard_unmount()
    alt Éxito
        M->>M: draw_result(true, "Done! Rebooting...")
        M->>M: esp_restart()
    else Fallo
        M->>M: draw_result(false, "FAILED! Power cycle.")
        M->>M: probe_sd_files() + draw_menu()
    end
```

> **Cabecera de compilación**: los archivos `ui_resources.bin` generados por `generate_resources.py` llevan un prefijo de 16 bytes: los bytes 0–3 son `"ESP3"` y los bytes 4–15 son una cadena de 12 caracteres rellenada con nulos que identifica el tipo de firmware y el transporte. Esto permite detectar de forma temprana los binarios de una variante incorrecta. Los binarios antiguos sin cabecera se aceptan con una advertencia en el log.

---

## Flujo de selección de partición de arranque

`action_boot_partition(label)` usa `esp_ota_set_boot_partition()` para redirigir el siguiente arranque y, a continuación, reinicia de inmediato.

```mermaid
flowchart LR
    A["El usuario selecciona\nBoot app0 o Boot app1"] --> B["show_status('Booting appX...')"]
    B --> C["vTaskDelay(500 ms)"]
    C --> D["esp_partition_find_first(label)"]
    D -- Encontrado --> E["esp_ota_set_boot_partition()"]
    E -- OK --> F["esp_restart()"]
    D -- No encontrado --> G["show_status('appX not found!', RED)"]
    E -- Falla --> G
    G --> H[Volver al menú]
```

---

## Sondeo de la SD e indicadores de estado

Antes de renderizar el menú inicial, `probe_sd_files()` monta la tarjeta SD, comprueba que existan tanto los binarios de firmware como los de recursos y, a continuación, la desmonta. Dos indicadores globales almacenan el resultado:

```c
static bool sd_has_fw  = false;   // /sdcard/esp3dfw.bin exists
static bool sd_has_res = false;   // /sdcard/ui_resources.bin exists
```

`draw_sd_indicators()` muestra un estado de una línea en y=68: `FW` en verde cuando hay firmware y `RES` en cian cuando hay recursos, lo que ofrece al usuario una confirmación visual inmediata antes de seleccionar una acción de actualización.

---

## Sistema de instantáneas (opcional)

Cuando se compila con `ENABLE_SNAPSHOT`, pulsar el botón físico BOOT (GPIO0) guarda una captura de pantalla sin procesar en la tarjeta SD. Es una ayuda para el desarrollo y el diagnóstico: funciona tanto durante la visualización del menú como en las pantallas de progreso de la grabación.

```mermaid
flowchart TD
    CHK["snapshot_check()\nse llama en cada iteración del bucle"]
    GPIO{¿GPIO0 a nivel bajo?}
    DEB1["vTaskDelay(50 ms) antirrebote"]
    STILL{¿Sigue a nivel bajo?}
    TAKE["snapshot_take()"]
    WAIT["Esperar a que se libere GPIO0\n+ antirrebote de 50 ms"]
    SKIP([Retornar])

    CHK --> GPIO
    GPIO -- No --> SKIP
    GPIO -- Sí --> DEB1 --> STILL
    STILL -- No --> SKIP
    STILL -- Sí --> TAKE --> WAIT --> SKIP

    subgraph TAKE_DETAIL["internos de snapshot_take()"]
        SD_MOUNT["sdcard_mount()"]
        FIND_N["snap_find_next_number()\nEscanea desde snap000.raw hasta snap999.raw"]
        GFX_BEGIN["gfx_snapshot_begin('/sdcard/snapNNN.raw')\nEscribe la cabecera: width(u32-LE) + height(u32-LE)\nRellena previamente con ceros los bytes restantes"]
        REDRAW["Redibujo completo de la pantalla\ndraw_menu() o draw_flashing_screen()\ndraw_progress() si está en plena grabación\nTodas las llamadas a gfx_* también escriben mediante snap_write()"]
        GFX_END["gfx_snapshot_end() - cerrar archivo"]
    end

    TAKE --> SD_MOUNT --> FIND_N --> GFX_BEGIN --> REDRAW --> GFX_END
```

**Formato del archivo sin procesar**: ancho LE de 4 bytes + alto LE de 4 bytes + `width × height × 2` bytes de datos de píxeles RGB565 en orden por filas (sin compresión; 480×320 = 300 KB por archivo).

---

## Sistema de registro de depuración

`factory_log.h` ofrece un sistema de registro de dos niveles con controles independientes en tiempo de compilación y en tiempo de ejecución.

```mermaid
flowchart LR
    COMPILE{"ENABLE_FACTORY_DEBUG_LOG\nestablecido en CMakeLists.txt"}
    LEVEL1["FACTORY_LOG_LEVEL = 1\nFACTORY_LOGD se asigna a ESP_LOGI\nel límite de sdkconfig elevado a INFO"]
    LEVEL0["FACTORY_LOG_LEVEL = 0\nFACTORY_LOGD no realiza ninguna acción\nsdkconfig.prod_log suprime\nlos avisos de inicio de IDF"]
    RUNTIME["factory_log_silence_sd_stack() en tiempo de ejecución\nesp_log_level_set a NONE para:\nsdmmc / vfs_fat_sdmmc / sdmmc_periph\nsdmmc_req / sdmmc_common / fatfs\nsdspi / sd_diskio"]

    COMPILE -- Activado --> LEVEL1 --> RUNTIME
    COMPILE -- Desactivado --> LEVEL0 --> RUNTIME
```

> `ESP_LOGW` y `ESP_LOGE` están **siempre activos** independientemente de `FACTORY_LOG_LEVEL`. Solo se limitan los registros habituales de información/progreso (`FACTORY_LOGD`). El silenciador de la pila SD se llama siempre porque las compilaciones de depuración elevan globalmente el límite de sdkconfig, lo que vuelve a hacer visible el diálogo interno de SD de IDF, mientras que la aplicación de fábrica solo se ocupa de su propia lógica.

---

## Relaciones entre componentes

```mermaid
graph LR
    THIS["esp32s3_zx3d50ce02s_usrc_4832\n_factory_app_recovery\nmain.c + factory_log.h"]

    DISPLAY["Submódulo de pantalla\nesp32s3_zx3d50ce02s_usrc_4832\n_factory_app_display\nst7796_i80.c + gfx.c"]

    INPUT["Submódulo de entrada\nesp32s3_zx3d50ce02s_usrc_4832\n_factory_app_input\nbuttons.c + encoder.c\ntouch.c + buzzer.c"]

    FLASH_TOOLS["Submódulo de herramientas de grabación\nesp32s3_zx3d50ce02s_usrc_4832\n_factory_app_flash_tools\nflash_all.py + flash_factory.py"]

    PARENT["Módulo padre\nesp32s3_zx3d50ce02s_usrc_4832\n_factory_app\nsdcard.c + todos los submódulos"]

    ESPIDF["API de ESP-IDF\nesp_ota_ops\nesp_partition\nesp_flash\nesp_vfs_fat / sdmmc"]

    THIS -->|"renderiza mediante"| DISPLAY
    THIS -->|"lee la entrada mediante"| INPUT
    THIS -->|"lee / escribe en SD"| ESPIDF
    THIS -->|"gestiona particiones"| ESPIDF
    THIS -.->|"desplegado por"| FLASH_TOOLS
    THIS -->|"parte de"| PARENT
```

Véase también:
- [Submódulo de pantalla](esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md) — controlador ST7796 I80 y primitivas de dibujo GFX
- [Submódulo de entrada](esp32s3_zx3d50ce02s_usrc_4832_factory_app_input.md) — controladores de botones, codificador, táctil y zumbador
- [Herramientas de grabación](esp32s3_zx3d50ce02s_usrc_4832_factory_app_flash_tools.md) — scripts de Python para grabar la partición de fábrica en el dispositivo

---

## Referencia de funciones clave

| Función | Archivo | Descripción |
|---|---|---|
| `app_main()` | `main.c` | Punto de entrada de recuperación; init completo del hardware + bucle de eventos |
| `restore_otadata_from_backup()` | `main.c` | Restaura la tabla OTA desde la copia de seguridad en flash; primera llamada en `app_main` |
| `boot_partition(label)` | `main.c` | Establece el destino de arranque OTA por etiqueta y activa `esp_restart()` |
| `action_boot_partition(label)` | `main.c` | Envoltura de la interfaz: muestra el mensaje de estado y llama a `boot_partition()` |
| `action_sd_update(label)` | `main.c` | Flujo completo de grabación SD → OTA para particiones de aplicación |
| `action_sd_update_res()` | `main.c` | Flujo completo de grabación SD → escritura directa para la partición de datos `ui_resources` |
| `probe_sd_files()` | `main.c` | Monta SD, comprueba `esp3dfw.bin` / `ui_resources.bin` y desmonta |
| `draw_menu()` | `main.c` | Redibujo completo de la pantalla: cabecera + información de particiones + elementos + pie + barra de botones |
| `draw_menu_item(index)` | `main.c` | Dibuja una fila del menú con un recuadro de resaltado de selección opcional |
| `draw_header()` | `main.c` | Limpia la pantalla, dibuja el borde doble, la cadena de título y el separador |
| `draw_footer_zone()` | `main.c` | Dibuja el mensaje de estado o el texto predeterminado "Power off to cancel" |
| `draw_sd_indicators()` | `main.c` | Dibuja las etiquetas `FW` (verde) / `RES` (cian) según el estado de la sonda SD |
| `draw_button_hints()` | `main.c` | Dibuja 3 círculos de botones virtuales con iconos y línea separadora |
| `draw_button_hint_at(cx,cy,btn,color)` | `main.c` | Dibuja un círculo de botón + icono en las coordenadas centrales indicadas |
| `draw_button_hint_pressed(btn)` | `main.c` | Cambia brevemente el color de un botón virtual para dar retroalimentación de pulsación |
| `draw_progress(percent)` | `main.c` | Actualiza la barra de progreso durante las operaciones de grabación |
| `draw_result(ok, msg)` | `main.c` | Muestra el resultado de éxito o fracaso tras una operación de grabación |
| `draw_flashing_screen()` | `main.c` | Muestra la advertencia a pantalla completa "Flashing... Do NOT power off!" |
| `menu_move(direction)` | `main.c` | Mueve la selección ±1 con retorno al inicio; limpia el estado |
| `menu_select(index)` | `main.c` | Establece el índice de selección, limpia el estado y redibuja las filas afectadas |
| `dispatch_button(btn)` | `main.c` | Asigna BTN_1→arriba, BTN_2→abajo, BTN_3→ejecutar; punto único de despacho |
| `execute_selected_action()` | `main.c` | Ejecuta la acción del elemento de menú resaltado actualmente |
| `touch_hint_hit_test(x, y)` | `main.c` | Asigna las coordenadas táctiles a los botones virtuales BTN_1/2/3 o BTN_NONE |
| `show_status(msg, color)` | `main.c` | Guarda y dibuja un mensaje de estado en la zona del pie |
| `clear_status()` | `main.c` | Limpia el mensaje de estado; el pie vuelve a "Power off to cancel" |
| `snapshot_take()` | `main.c` | Guarda una captura de pantalla RGB565 sin procesar en SD (`#ifdef ENABLE_SNAPSHOT`) |
| `snapshot_check()` | `main.c` | Sondeo de GPIO0 no bloqueante; activa `snapshot_take()` al pulsar |
| `snap_find_next_number()` | `main.c` | Escanea SD para buscar el siguiente nombre de archivo `snapNNN.raw` disponible |
| `factory_log_silence_sd_stack()` | `factory_log.h` | Silencia las etiquetas de registro SD/FAT de ESP-IDF en tiempo de ejecución mediante `esp_log_level_set` |

## Disparador del punto de entrada

A diferencia de las placas con un botón físico de retención del arranque (p. ej., `pibot_pendant_v1_0` con su hook de bootloader personalizado), esta placa **no tiene un bootloader personalizado**. El acceso a la partición de recuperación se activa exclusivamente mediante **el comando `[ESP444]FACTORY` del firmware principal** (`esp444.cpp`), que:

1. Guarda una copia de seguridad de las entradas actuales de la tabla de particiones OTA en la memoria flash, en `0xB000`
2. Llama a `esp_ota_set_boot_partition()` apuntando a la partición de fábrica
3. Reinicia el dispositivo

En el siguiente arranque, el bootloader de ESP-IDF carga la aplicación de fábrica y `app_main()` restaura la copia de seguridad de la tabla OTA antes de mostrar el menú de recuperación. Por lo tanto, un ciclo de alimentación desde el modo de recuperación devuelve el dispositivo a su ranura de firmware original sin ninguna acción adicional del usuario.
