---
title: "esp32s3_8048s043c — Aplicación de fábrica / recuperación"
---

# esp32s3_8048s043c — Aplicación de fábrica / recuperación

## Introducción

El módulo `esp32s3_8048s043c_factory` es el firmware autónomo de recuperación para la placa **ESP32-S3 8048S043C**: una placa LCD táctil capacitiva de 800 × 480 controlada por un panel RGB en paralelo ST7262 y un controlador táctil GT911 I2C.

A diferencia de las placas que entran en recuperación manteniendo pulsado un botón físico al encenderlas (p. ej. `pibot_pendant_v1_0`), **esta placa no lleva poblados botones físicos, codificador ni zumbador** — los tres periféricos están conectados a `GPIO_NUM_NC`. La recuperación se inicia exclusivamente mediante el comando por software `[ESP444]FACTORY` emitido desde el firmware principal, que hace una copia de seguridad de la partición OTA-data antes de cambiar la partición de arranque a `factory`. La aplicación de fábrica restaura después esa copia de seguridad al arrancar, de modo que un posterior ciclo de encendido devuelve a la partición de aplicación correcta.

La aplicación de fábrica es totalmente autónoma: implementa su propia pila gráfica ligera (sin LVGL), su propio controlador táctil y su propio controlador de pantalla — todo ello construido sin ninguna dependencia de la infraestructura del firmware principal.

> **Diferenciador clave de esta placa frente a otras aplicaciones de fábrica similares:** El ST7262 es un panel RGB en paralelo que requiere un búfer de fotogramas en PSRAM. Todas las demás placas portadas hasta ahora usan paneles SPI (ST7796, ILI9341, ILI9485). Esto significa que `st7262_flush()` debe invertir el orden de los bytes antes de llamar a `esp_lcd_panel_draw_bitmap()`, mientras que los paneles SPI consumen datos big-endian directamente en el bus.

---

## Ubicación del módulo

```
boards/esp32s3_8048s043c/Factory/
├── main/
│   ├── main.c            # App entry point, recovery menu, OTA actions
│   ├── gfx.c             # Graphics primitives + optional snapshot capture
│   ├── st7262.c          # ST7262 RGB-parallel display driver wrapper
│   ├── touch.c           # GT911 I2C touch controller wrapper
│   ├── touch.h           # touch_point_t type + API declaration
│   ├── sdcard.c          # SD card mount / unmount (SPI, FAT-VFS)
│   ├── buttons.c         # Button driver (no-op on this board)
│   ├── buzzer.c          # Buzzer driver (no-op on this board)
│   ├── encoder.c         # Rotary encoder driver (no-op on this board)
│   └── factory_log.h     # Compile-time debug logging gate
├── CMakeLists.txt
└── sdkconfig             # Base sdkconfig (+ sdkconfig.prod_log overlay)
```

> **Sin directorio de bootloader personalizado:** Esta placa no tiene ningún botón físico que detectar al encender, por lo que `ENABLE_CUSTOM_BOOT_LOADER` no está definido y no existe la carpeta `custom_bootloader/` ni `bootloader_components/`. El contrato de copia de seguridad/restauración de datos OTA se cumple íntegramente en software.

---

## Descripción general de la arquitectura

```mermaid
block-beta
  columns 3

  block:hardware["Hardware"]:1
    ST7262["ST7262\nPanel RGB paralelo\n800×480 horizontal nativo"]
    GT911["GT911\nTáctil capacitivo I2C"]
    SDCARD["Tarjeta SD\nSPI / FAT-VFS"]
    NOPHY["Botones / Encoder / Zumbador\n(GPIO_NUM_NC - no poblados)"]
  end

  block:drivers["Envolturas de controladores"]:1
    st7262c["st7262.c\nInicialización de panel RGB + volcado\n(framebuffer PSRAM)"]
    touchc["touch.c\nConfiguración + lectura de GT911\n+ reescalado de coordenadas"]
    sdcardc["sdcard.c\nBus SPI + montaje FAT"]
    buttonsc["buttons.c\n(protege GPIO_NUM_NC)"]
    buzzerc["buzzer.c\n(protege GPIO_NUM_NC)"]
    encoderc["encoder.c\n(protege GPIO_NUM_NC)"]
  end

  block:app["Aplicación"]:1
    gfxc["gfx.c\nRenderizado de píxeles\n+ instantánea a SD"]
    mainc["main.c\nMenú de recuperación\nOTA + flash a SD\nNavegación táctil"]
    factorylog["factory_log.h\nPuerta de log condicional"]
  end

  ST7262 --> st7262c
  GT911 --> touchc
  SDCARD --> sdcardc
  NOPHY --> buttonsc
  NOPHY --> buzzerc
  NOPHY --> encoderc

  st7262c --> gfxc
  touchc --> mainc
  sdcardc --> mainc
  buttonsc --> mainc
  buzzerc --> mainc
  encoderc --> mainc
  gfxc --> mainc
  factorylog --> mainc
```

---

## Flujo de arranque e inicialización

```mermaid
flowchart TD
    A([Encendido\nmediante disparo de software ESP444]) --> B[app_main]
    B --> C[factory_log_silence_sd_stack\nSilenciar etiquetas SD/FAT de ESP-IDF]
    C --> D[restore_otadata_from_backup\ncomprobar 0xB000 en busca del magic 0xAA55AA55]

    D --> E{¿Se encontró una copia de seguridad?}
    E -- No --> F[Omitir restauración]
    E -- Sí --> G[Leer dos entradas OTA\nde la copia de seguridad @ 0xB000]
    G --> H{Ambas entradas\n¿todo 0xFF?}
    H -- Sí --> I[Omitir escritura]
    H -- No --> J[Borrar otadata\n@ 0x10000 + 0x11000]
    J --> K[Volver a escribir las entradas\nen los sectores de otadata]
    K --> I
    I --> L[Borrar el sector de copia de seguridad\n@ 0xB000]

    F --> M
    L --> M[st7262_init\nGPIO retroiluminación + panel RGB + FB PSRAM]
    M --> N{¿Inicialización OK?}
    N -- No --> O[abortar tras 200 ms de vaciado de UART]
    N -- Sí --> P[st7262_backlight activado\ngfx_init]
    P --> Q[buttons_init\nencoder_init\ntouch_init\nbuzzer_init]
    Q --> R[Detectar la partición app1]
    R --> S[Construir la matriz menu_items]
    S --> T[probe_sd_files\ndetectar esp3dfw.bin + ui_resources.bin]
    T --> U[draw_menu]
    U --> V([Bucle principal de eventos])
```

---

## Bucle principal de eventos — Despacho de entradas

Todas las fuentes de entrada se unifican a través de `dispatch_button(button_id_t)`, de modo que los botones físicos, los giros del codificador y los botones táctiles virtuales producen resultados idénticos. En esta placa, los botones físicos y el codificador devuelven siempre `BTN_NONE` / 0.

```mermaid
flowchart LR
    LOOP([Tick del bucle]) --> SNAP

    subgraph opt ["ENABLE_SNAPSHOT (opcional)"]
        SNAP[snapshot_check\nantirrebote GPIO0]
    end

    SNAP --> ENC[encoder_read\npulsos PCNT ÷ 4]
    ENC --> |CW → menu_move −1\nCCW → menu_move +1| LOOP2[ ]
    ENC --> BTN[button_wait_press\nespera de 100 ms]
    BTN --> |BTN_1/2/3| DISPATCH
    BTN --> TCH[touch_read\nsondeo GT911]
    TCH --> |No pulsado| LOOP
    TCH --> HIT[touch_hint_hit_test\nx/y → virtual BTN_1/2/3]
    HIT --> |BTN_NONE| LOOP
    HIT --> |vbtn| FB[draw_button_hint_pressed\nbuzzer_beep_short\nretardo de 80 ms\ndraw_button_hints]
    FB --> DISPATCH[dispatch_button]
    DISPATCH --> |BTN_1| UP[menu_move −1\n← Arriba]
    DISPATCH --> |BTN_2| DN[menu_move +1\n← Abajo]
    DISPATCH --> |BTN_3| EX[execute_selected_action]
    UP --> LOOP
    DN --> LOOP
    EX --> LOOP
```

---

## Sistema de menús

### Tipo de elemento de menú

```c
typedef struct {
    const char *label;      // Text shown in the menu list
    menu_action_t action;   // Action executed on BTN_3 / touch OK
    uint16_t color;         // Foreground color when not selected
} menu_item_t;
```

### Acciones de menú disponibles

| Acción | Se muestra cuando | Descripción |
|---|---|---|
| `MENU_ACTION_BOOT_APP0` | Siempre | `esp_ota_set_boot_partition("app0")` → `esp_restart()` |
| `MENU_ACTION_BOOT_APP1` | Existe la partición `app1` | `esp_ota_set_boot_partition("app1")` → `esp_restart()` |
| `MENU_ACTION_SD_UPDATE_APP0` | Siempre | Graba `/sdcard/esp3dfw.bin` en `app0` mediante la API OTA |
| `MENU_ACTION_SD_UPDATE_APP1` | Existe `app1` | Graba `/sdcard/esp3dfw.bin` en `app1` mediante la API OTA |
| `MENU_ACTION_SD_UPDATE_RES` | Siempre | Graba `/sdcard/ui_resources.bin` en la partición `ui_resources` |

> Esta placa se entrega solo con `app0`; la rama `app1` está compilada, pero los elementos de menú correspondientes se omiten en tiempo de ejecución si la partición no está presente.

---

## Copia de seguridad y restauración de datos OTA

Esta placa no usa un bootloader personalizado. El `esp444.cpp` del firmware principal escribe la copia de seguridad de otadata antes de cambiar a la partición de fábrica; `restore_otadata_from_backup()` se ejecuta como la primera operación de `app_main()`.

Consulte [factory_update_actions_otadata.md](factory_update_actions_otadata.md) para conocer el diseño general de copia/restauración. Las constantes específicas de la placa son:

| Constante | Valor | Restricción |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | Ubicación estándar de otadata en ESP32-S3 |
| `OTADATA_SECTOR_SIZE` | `0x1000` (4 KB) | Dos sectores (uno por ranura OTA) |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | Después del final del bootloader, antes de la tabla de particiones (`0xC000`) |
| `BACKUP_MAGIC_OFFSET` | `0x40` | Desplazamiento dentro del sector de copia de seguridad |
| `BACKUP_MAGIC` | `0xAA55AA55` | Valor centinela que coincide exactamente con `esp444.cpp` |

> ⚠️ **Se requiere `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED`.** La aplicación de fábrica escribe en `0xB000`, que está por debajo de la primera partición. El valor predeterminado de ESP-IDF, `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ABORTS`, abortaría esta escritura. El sdkconfig de fábrica debe habilitar `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`. Esto es intencional — la aplicación de fábrica es una herramienta de recuperación privilegiada.

```mermaid
sequenceDiagram
    participant MF as Firmware principal\nesp444.cpp
    participant Flash as Memoria flash SPI
    participant FA as App de fábrica\nmain.c

    MF->>Flash: Leer las entradas de otadata @ 0x10000
    MF->>Flash: Escribir las entradas en la copia de seguridad @ 0xB000
    MF->>Flash: Escribir el valor mágico 0xAA55AA55 @ 0xB040
    MF->>Flash: esp_ota_set_boot_partition(factory)
    MF->>MF: esp_restart()

    Note over FA: La app de fábrica arranca (app_main)

    FA->>Flash: Leer el valor mágico @ 0xB040
    alt Valor mágico válido (0xAA55AA55)
        FA->>Flash: Leer entry1, entry2 desde 0xB000
        FA->>Flash: Borrar otadata @ 0x10000 y 0x11000
        FA->>Flash: Volver a escribir las entradas en los sectores de otadata
        FA->>Flash: Borrar sector de copia de seguridad @ 0xB000
    else No hay una copia de seguridad válida
        FA->>FA: Omitir la restauración - continuar normalmente
    end
    FA->>FA: Continuar con la inicialización de la pantalla y el menú
```

---

## Flujo de actualización de firmware por SD

Consulte también [factory_update_actions_sd_flash.md](factory_update_actions_sd_flash.md) para ver la descripción de este patrón entre placas.

```mermaid
flowchart TD
    START([action_sd_update\ntarget_label]) --> FIND[esp_partition_find_first\nAPP por etiqueta]
    FIND --> |No encontrado| E1[show_status: Partición no encontrada]
    FIND --> MOUNT[sdcard_mount]
    MOUNT --> |Fallo| E2[show_status: No hay tarjeta SD]
    MOUNT --> OPEN[fopen /sdcard/esp3dfw.bin]
    OPEN --> |Fallo| E3[show_status: No hay esp3dfw.bin en la SD]
    OPEN --> SIZE[fseek SEEK_END\ncomprobar tamaño ≤ tamaño de partición]
    SIZE --> |No válido| E4[show_status: Tamaño de firmware no válido]
    SIZE --> FLASH[draw_flashing_screen\nesp_ota_begin]
    FLASH --> LOOP["Bucle: fread 1 KB\nesp_ota_write\ndraw_progress(%)"]
    LOOP --> |Error de lectura/escritura| FAIL
    LOOP --> |Todos los bytes escritos| OTAEND[esp_ota_end\nesp_ota_set_boot_partition]
    OTAEND --> |Fallo| FAIL
    OTAEND --> OK[draw_result: Éxito\nrename → esp3dfw.ok\nsdcard_unmount\n2 s\nesp_restart]
    FAIL[draw_result: ERROR\nrename → esp3dfw.bad\nsdcard_unmount\n3 s\ndraw_menu]
```

---

## Flujo de actualización de recursos por SD

```mermaid
flowchart TD
    START([action_sd_update_res]) --> FIND[esp_partition_find_first\nDATOS: ui_resources]
    FIND --> |No se encontró| E1[show_status: No hay partición ui_resources]
    FIND --> MOUNT[sdcard_mount]
    MOUNT --> |Fallo| E2[show_status: No hay tarjeta SD]
    MOUNT --> OPEN[fopen /sdcard/ui_resources.bin]
    OPEN --> |Fallo| E3[show_status: No hay ui_resources.bin]
    OPEN --> HDR["Leer la cabecera de compilación de 16 bytes\nregistrar la cadena de variante si magic == 'ESP3'"]
    HDR --> SIZE[Comprobar que el tamaño del archivo ≤ tamaño de la partición]
    SIZE --> |No válido| E4[show_status: tamaño de res no válido]
    SIZE --> ERASE[esp_partition_erase_range\npartición ui_resources completa]
    ERASE --> |Fallo| FAIL
    ERASE --> LOOP["Bucle: fread 1 KB\nesp_partition_write\ndraw_progress(%)"]
    LOOP --> |Error| FAIL
    LOOP --> |Hecho| OK[draw_result: Hecho\nrename → ui_resources.ok\nsdcard_unmount\n2 s\nesp_restart]
    FAIL[draw_result: FALLÓ\nrename → ui_resources.bad\nsdcard_unmount\n3 s\ndraw_menu]
```

---

## Controlador de pantalla — `st7262.c`

Wrapper ligero sobre el componente compartido `hardware/drivers_video_rgb/disp_st7262`. Consulte [display_drivers_rgb.md](display_drivers_rgb.md) para ver la referencia del controlador compartido.

### Cómo difiere esta placa de las placas con panel SPI

| Aspecto | Placas SPI (ST7796 / ILI9341 / ILI9485) | Esta placa — ST7262 RGB |
|---|---|---|
| Framebuffer | Ninguno (píxeles transmitidos vía DMA SPI) | PSRAM obligatoria (`fb_in_psram=true`) |
| API de dibujo | `lcd_panel_draw_bitmap` → transacción SPI | `esp_lcd_panel_draw_bitmap` → copia en PSRAM |
| Orden de bytes | Big-endian en el bus (convención SPI) | Endianness nativo en PSRAM |
| Retroiluminación | A menudo PWM / LEDC | Simple conmutación GPIO (`TFT_LED`) |
| Orientación | A menudo rotada 90° (carcasas verticales) | Apaisado nativo — `DISP_ST7262_ORIENTATION_LANDSCAPE` (paso directo puro, sin `swap_xy/mirror`) |

### Intercambio de bytes en `st7262_flush()`

`gfx.c` escribe los píxeles en **RGB565 big-endian** (convención compartida por todas las placas). `st7262_flush()` debe deshacer el intercambio para devolver el orden nativo al búfer de fotogramas de la PSRAM:

```c
for (size_t i = 0; i < count; i++) {
    uint16_t v = data[i];
    scratch[i] = (uint16_t)((v >> 8) | (v << 8));  // big-endian → native
}
esp_lcd_panel_draw_bitmap(s_panel, x0, y0, x1 + 1, y1 + 1, scratch);
```

Se utiliza un búfer local `scratch[SCREEN_WIDTH]` en lugar de un intercambio in situ porque `gfx_hline()` / `gfx_fill_rect()` / `gfx_clear()` rellenan `line_buf` **una sola vez** y llaman a `gfx_flush()` una vez por fila con el **mismo puntero**: el intercambio in situ produciría filas con colores incorrectos de forma alternada en cada otra llamada.

---

## Capa de gráficos — `gfx.c`

Un renderizador de píxeles mínimo y sin LVGL. Consulte [factory_graphics.md](factory_graphics.md) para ver la descripción del diseño entre placas.

### Canal de renderizado

```mermaid
flowchart LR
    APP["Aplicación\ngfx_clear / gfx_fill_rect\ngfx_draw_string / gfx_rect\ngfx_hline / gfx_vline"] --> PREP["gfx.c\nIntercambio de bytes del color → big-endian\nRelleno de line_buf[SCREEN_WIDTH] estático"]
    PREP --> FLUSH["gfx_flush(x0,y0,x1,y1,data,count)"]
    FLUSH --> ST7262["st7262_flush()\nIntercambio inverso → orden nativo\nen scratch[SCREEN_WIDTH]\nesp_lcd_panel_draw_bitmap"]
    FLUSH --> |ENABLE_SNAPSHOT| SNAP["snap_write()\nfseek al desplazamiento de píxel\nfwrite RGB565 nativo"]
    ST7262 --> PANEL["Panel ST7262\nframebuffer en PSRAM\n→ pantalla"]
    SNAP --> FILE["/sdcard/snap###.raw"]
```

### Formato del archivo de instantánea (`ENABLE_SNAPSHOT`)

| Desplazamiento | Tamaño | Contenido |
|---|---|---|
| 0 | 4 B | Anchura en píxeles (`uint32` little-endian) |
| 4 | 4 B | Altura en píxeles (`uint32` little-endian) |
| 8 | W × H × 2 B | Píxeles RGB565 sin procesar, endian nativo, orden por filas |

Conviértalo a PNG con `tools/images_converter/raw2png.py`. Consulte [factory_snapshot.md](factory_snapshot.md) para conocer el diseño completo de la instantánea.

---

## Controlador táctil — `touch.c`

Envoltura sobre el componente compartido `hardware/common/drivers/touch_gt911`. Consulte [factory_touch.md](factory_touch.md) para ver el patrón del controlador táctil entre placas y [touch_controllers.md](touch_controllers.md) para el controlador de hardware GT911 compartido.

### Reescalado de coordenadas del GT911

Los registros internos `x_max` / `y_max` del GT911 **no** coinciden con la resolución física del panel de 800 × 480 en esta placa (medida en aproximadamente 468 × 253 en hardware real). Las coordenadas sin procesar deben reescalarse:

```c
pt.x = (int)data.x * SCREEN_WIDTH  / touch_gt911_get_x_max();
pt.y = (int)data.y * SCREEN_HEIGHT / touch_gt911_get_y_max();
```

Esto es idéntico a cómo el `board_init.c` del firmware principal gestiona el mismo controlador (consulte [esp32s3_8048s043c.md](esp32s3_8048s043c.md)).

### Detección de pulsaciones en botones virtuales

Se dibujan tres iconos de botones virtuales (flecha arriba / flecha abajo / marca de verificación) en el área de la barra inferior. `touch_hint_hit_test()` asigna una coordenada táctil sin procesar a un `button_id_t` usando los puntos medios de las columnas entre los centros reales de los iconos — **no** una división simple del ancho de pantalla ÷ 3, que asignaría mal los iconos agrupados en un lienzo ancho de 800 px:

```
SCREEN_WIDTH = 800 px

BTN_HINT_CX1 = 400 − 100 = 300   (BTN_1 — Up)
BTN_HINT_CX2 = 400               (BTN_2 — Down)
BTN_HINT_CX3 = 400 + 100 = 500   (BTN_3 — OK)

boundary_1_2 = (300 + 400) / 2 = 350
boundary_2_3 = (400 + 500) / 2 = 450

x < 350  →  BTN_1 (Up)
x < 450  →  BTN_2 (Down)
x ≥ 450  →  BTN_3 (OK)
```

---

## Diseño de la pantalla

```
y=  0  ┌────────────────────────────────────────────────────────────────────────────┐
       │ ╔══════════════════════════════════════════════════════════════════════════╗ │
       │ ║                Recovery <version>               ← title, cyan           ║ │
       │ ╚══════════════════════════════════════════════════════════════════════════╝ │
y= 40  │────────────────────────────────────────────────────────────────────────────│ hline
y= 45  │             Active: <partition label>             ← yellow                  │
y= 68  │ SD:   FW (green)   RES (cyan)                   ← right-aligned SD status  │
y= 88  │────────────────────────────────────────────────────────────────────────────│ hline
y= 94  │ ┌──────────────────────────────────────────────────────────────────────┐    │ ← MENU_START_Y
       │ │ ▶ Boot app0          ← highlight box (dark blue) + bright-blue text  │    │   item 0, h=34
       │ └──────────────────────────────────────────────────────────────────────┘    │
       │   SD -> app0           ← green                                              │   item 1
       │   SD -> app1           ← green  (if app1 exists)                           │   item 2
       │   SD -> resources      ← cyan                                               │   item 3
       │                                                                              │
       │────────────────────────────────────────────────────────────────────────────│ STATUS_Y−7 hline
STATUS_Y  │   Power off to cancel   OR   <status message>  ← footer zone            │
BTN_BASE  │━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ │ separator
       │       ⬆ blue (CX1=300)      ⬇ blue (CX2=400)      ✓ green (CX3=500)       │ virtual btns
y=480  └────────────────────────────────────────────────────────────────────────────┘
```

### Constantes de diseño

| Constante | Valor | Derivación |
|---|---|---|
| `MENU_START_Y` | `94` | Escalado ×0.85 desde las placas de referencia en vertical de 320×480 |
| `MENU_ITEM_H` | `34` | Altura de la fila de elemento (incluye una separación de 2 px) |
| `MENU_PAD_X` | `20` | Margen horizontal |
| `FONT_WIDTH` | `12` | Ancho de columna de la fuente monoespaciada (`font12x24`) |
| `FONT_HEIGHT` | `24` | Altura de fila de la fuente monoespaciada |
| `BTN_CIRCLE_R` | `30` | Radio del círculo del botón virtual |
| `BTN_HINT_CX1/2/3` | `300 / 400 / 500` | Centros de los iconos (agrupados alrededor de `SCREEN_WIDTH/2 = 400`) |

---

## Controlador de la tarjeta SD — `sdcard.c`

La tarjeta SD usa SPI (no SDIO) con la capa FAT-VFS de ESP-IDF, montada en `/sdcard`. Consulte [factory_sdcard.md](factory_sdcard.md) para ver el patrón entre placas.

### Ciclo de vida de los archivos SD

| Archivo | Estado tras una grabación correcta | Estado tras una grabación fallida |
|---|---|---|
| `/sdcard/esp3dfw.bin` | Renombrado a `esp3dfw.ok` | Renombrado a `esp3dfw.bad` |
| `/sdcard/ui_resources.bin` | Renombrado a `ui_resources.ok` | Renombrado a `ui_resources.bad` |
| `/sdcard/snap###.raw` | Creado por la función de instantánea | — |

> El bus SPI se inicializa una sola vez y nunca se libera entre ciclos de montaje/desmontaje para evitar interferencias con otros periféricos SPI (patrón compartido por todos los controladores SD de fábrica).

---

## Controladores de periféricos físicos

Los tres controladores de periféricos siguen el mismo patrón de protección: comprueban `GPIO_NUM_NC` y se convierten en operaciones nulas en esta placa. El código es idéntico al de otras placas, por lo que funciona sin cambios si en algún momento se montan estos componentes.

Consulte [factory_buttons.md](factory_buttons.md), [factory_encoder.md](factory_encoder.md) y [factory_buzzer.md](factory_buzzer.md) para ver los diseños de los controladores entre placas.

| Controlador | Pin | Comportamiento en esta placa |
|---|---|---|
| `buttons.c` — `buttons_init()` | `BUTTON_1/2/3_PIN = GPIO_NUM_NC` | `pin_mask == 0` → salida anticipada; `button_wait_press()` siempre devuelve `BTN_NONE` tras el tiempo de espera |
| `encoder.c` — `encoder_init()` | `ENCODER_A/B_PIN = GPIO_NUM_NC` | `!GPIO_IS_VALID_GPIO()` → omite PCNT; `encoder_read()` siempre devuelve `0` |
| `buzzer.c` — `buzzer_beep_short()` | `BUZZER_PIN = GPIO_NUM_NC` | `!GPIO_IS_VALID_GPIO()` → salida anticipada |

---

## Función de instantánea (`ENABLE_SNAPSHOT`)

Un mecanismo opcional de captura de pantalla que se activa al pulsar el botón BOOT (`GPIO_NUM_0`). Consulte [factory_snapshot.md](factory_snapshot.md) para ver el diseño completo.

```mermaid
flowchart TD
    CHK[snapshot_check] --> G0{GPIO0 == 0?}
    G0 -- No --> RET([return])
    G0 -- Sí --> DEB1[Antirrebote de 50 ms]
    DEB1 --> G0B{¿Sigue pulsado?}
    G0B -- No --> RET
    G0B -- Sí --> MT[sdcard_mount]
    MT --> NUM[snap_find_next_number\nel primer snap###.raw no está en SD]
    NUM --> BEGIN[gfx_snapshot_begin\ncrear archivo, escribir cabecera,\nprellenar con ceros]
    BEGIN --> RDR{s_snap_in_flash?}
    RDR -- Sí --> FP[draw_flashing_screen\ndraw_progress último %]
    RDR -- No --> MP[draw_menu\nshow_status si está pendiente]
    FP --> END[gfx_snapshot_end\ncerrar archivo]
    MP --> END
    END --> WAIT[Esperar a que GPIO0 se libere + 50 ms]
    WAIT --> RET
```

Se llama a `snapshot_check()`:
- En cada iteración del bucle principal
- Al inicio de `action_sd_update()` (antes de iniciar el OTA)
- En cada actualización de progreso durante la grabación del firmware / de los recursos
- Después de que finaliza `draw_result()`

---

## Registro — `factory_log.h`

Consulte [factory_logging.md](factory_logging.md) para ver el diseño de registro entre placas. Esta placa sigue el patrón estándar.

| Macro | Activa cuando | Se traduce a |
|---|---|---|
| `ESP_LOGE` / `ESP_LOGW` | Siempre | error / advertencia de ESP-IDF |
| `FACTORY_LOGD(tag, fmt, ...)` | `FACTORY_LOG_LEVEL != 0` | `ESP_LOGI` |
| `FACTORY_LOGD(tag, fmt, ...)` | `FACTORY_LOG_LEVEL == 0` | Sin operación |

`factory_log_silence_sd_stack()` silencia en tiempo de ejecución las siguientes etiquetas de ESP-IDF: `sdmmc`, `vfs_fat_sdmmc`, `sdmmc_periph`, `sdmmc_req`, `sdmmc_common`, `fatfs`, `sdspi`, `sd_diskio`.

---

## Configuración de la compilación

| Opción de CMake | Efecto |
|---|---|
| `ENABLE_FACTORY_DEBUG_LOG` | `FACTORY_LOG_LEVEL=1` → `FACTORY_LOGD` activa; el límite superior de registro de sdkconfig se eleva a INFO |
| `ENABLE_SNAPSHOT` | Compila el disparador de instantánea de GPIO0 y `gfx_snapshot_begin/end/snap_write` |
| `ENABLE_CUSTOM_BOOT_LOADER` | **No definida** en esta placa — sin hooks de bootloader |

Cuando `ENABLE_FACTORY_DEBUG_LOG` está en OFF, se aplica `sdkconfig.prod_log` encima del `sdkconfig` base, silenciando los registros de inicio de ESP-IDF emitidos antes de `app_main()`.

---

## Secuencia de interacción de los componentes

```mermaid
sequenceDiagram
    participant ML as Bucle principal
    participant ENC as encoder.c
    participant BTN as buttons.c
    participant TCH as touch.c / GT911
    participant GFX as gfx.c
    participant DSP as st7262.c
    participant SD as sdcard.c
    participant OTA as ESP-IDF OTA

    ML->>ENC: encoder_read() → 0 (sin codificador)
    ML->>BTN: button_wait_press(100 ms) → BTN_NONE
    ML->>TCH: touch_read()
    TCH-->>ML: {pressed=true, x=410, y=440}
    ML->>ML: touch_hint_hit_test(410, 440) → BTN_3
    ML->>GFX: draw_button_hint_pressed(BTN_3)
    GFX->>DSP: st7262_flush(pixels)
    ML->>ML: execute_selected_action → action_sd_update("app0")
    ML->>SD: sdcard_mount()
    SD-->>ML: ESP_OK
    ML->>GFX: draw_flashing_screen()
    loop por cada bloque de 1 KB
        ML->>SD: fread(buf, 1, 1024, fw_file)
        ML->>OTA: esp_ota_write(handle, buf, len)
        ML->>GFX: draw_progress(percent)
        GFX->>DSP: st7262_flush(píxeles de la barra de progreso)
    end
    ML->>OTA: esp_ota_end()
    ML->>OTA: esp_ota_set_boot_partition("app0")
    ML->>GFX: draw_result(true, "¡Éxito! Reiniciando...")
    ML->>SD: sdcard_unmount()
    ML->>ML: vTaskDelay(2000 ms) → esp_restart()
```

## Referencia de hardware de la placa

| Propiedad | Valor |
|---|---|
| MCU | ESP32-S3 |
| Controlador de pantalla | ST7262 RGB paralelo |
| Resolución del panel | 800 × 480 (apaisado físico, sin rotación) |
| Bus de datos | RGB paralelo de 16 bits |
| Búfer de fotogramas | PSRAM, 1 fotograma (`fb_in_psram=true`) |
| Ajuste de orientación | `DISP_ST7262_ORIENTATION_LANDSCAPE` (paso directo) |
| Controlador táctil | GT911 |
| Bus táctil | I2C |
| Escalado de coordenadas táctiles | Obligatorio (GT911 informa de ~468 × 253, no de 800 × 480) |
| Botones físicos | Ninguno — `GPIO_NUM_NC` |
| Codificador rotatorio | Ninguno — `GPIO_NUM_NC` |
| Zumbador | Ninguno — `GPIO_NUM_NC` |
| Interfaz de tarjeta SD | SPI |
| Entrada de recuperación | Solo software (ESP444 desde el firmware principal) |
| Bootloader personalizado | No se usa |
| Disparador de instantánea | GPIO0 (botón BOOT) cuando `ENABLE_SNAPSHOT` |

---

## Documentación relacionada

| Documento | Relación |
|---|---|
| [esp32s3_8048s043c.md](esp32s3_8048s043c.md) | Descripción general de la placa; BSP del firmware principal para esta placa |
| [Factory_Application_&_Bootloader.md](factory_app.md) | Descripción general de nivel superior de la app de fábrica en todas las placas |
| [factory_app_core.md](factory_app.md) | Diseño del núcleo de la app de fábrica (menú, OTA, patrones compartidos) |
| [factory_graphics.md](factory_graphics.md) | Diseño de la capa de gráficos `gfx.c` entre placas |
| [factory_touch.md](factory_touch.md) | Patrón del controlador táctil entre placas |
| [factory_sdcard.md](factory_sdcard.md) | Patrón del controlador de tarjeta SD entre placas |
| [factory_buttons.md](factory_buttons.md) | Patrón del controlador de botones entre placas |
| [factory_encoder.md](factory_encoder.md) | Patrón del controlador del codificador entre placas |
| [factory_buzzer.md](factory_buzzer.md) | Patrón del controlador del zumbador entre placas |
| [factory_snapshot.md](factory_snapshot.md) | Diseño de la función de instantánea |
| [factory_logging.md](factory_logging.md) | Registro condicional de `factory_log.h` |
| [factory_update_actions_otadata.md](factory_update_actions_otadata.md) | Diseño de la copia de seguridad y restauración de datos OTA |
| [factory_update_actions_sd_flash.md](factory_update_actions_sd_flash.md) | Diseño del flujo de grabación del firmware desde SD |
| [display_drivers_rgb.md](display_drivers_rgb.md) | Controlador de hardware `disp_st7262` compartido |
| [touch_controllers.md](touch_controllers.md) | Controlador de hardware `touch_gt911` compartido |
| [bus_drivers.md](bus_drivers.md) | `bus_i2c` compartido usado en `touch.c` |
| [esp32s3_4827s043c_factory.md](esp32s3_4827s043c_factory.md) | App de fábrica similar para ESP32-S3 (panel RGB, GT911) |
| [esp32s3_8048_touch_lcd_7_factory.md](esp32s3_8048_touch_lcd_7_factory.md) | App de fábrica similar para ESP32-S3 (panel RGB, GT911, 7 pulgadas) |
