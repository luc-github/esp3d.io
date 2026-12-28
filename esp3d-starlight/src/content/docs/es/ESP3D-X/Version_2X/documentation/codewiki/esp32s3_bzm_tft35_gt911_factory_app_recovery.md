---
title: "esp32s3_bzm_tft35_gt911_factory_app_recovery"
---

# esp32s3_bzm_tft35_gt911_factory_app_recovery

Aplicación de la partición de recuperación para la placa **ESP32-S3 BZM TFT35 GT911** — un panel de 320×480 en formato vertical con una pantalla táctil capacitiva GT911. Este módulo contiene la lógica principal de recuperación (`main.c`) y la puerta de control del registro de depuración en tiempo de compilación (`factory_log.h`). Es uno de los cuatro módulos secundarios de [`esp32s3_bzm_tft35_gt911_factory_app`](esp32s3_bzm_tft35_gt911_factory_app.md).

La aplicación de recuperación presenta un menú navegable con toques que permite al operador:
- Arrancar directamente en **app0** o **app1**
- Grabar una nueva imagen de firmware (`esp3dfw.bin`) desde la tarjeta SD en **app0** o **app1**
- Grabar nuevos recursos de la interfaz (`ui_resources.bin`) desde la tarjeta SD en la partición **ui_resources**

Dado que esta placa no tiene botones físicos ni codificador, la navegación se realiza exclusivamente mediante tres grandes **zonas táctiles virtuales** representadas en la barra inferior de la pantalla (↑ / ↓ / ✓).

---

## Tabla de contenidos

1. [Arquitectura del módulo](#1-arquitectura-del-módulo)
2. [Contexto de hardware](#2-contexto-de-hardware)
3. [Punto de entrada y secuencia de arranque](#3-punto-de-entrada-y-secuencia-de-inicio)
4. [Mecanismo de copia de seguridad y restauración OTA](#4-mecanismo-de-copia-de-seguridad-y-restauración-ota)
5. [Sistema de menús](#5-sistema-de-menús)
6. [Diseño de la interfaz y renderizado](#6-diseño-y-renderizado-de-la-interfaz)
7. [Gestión de entradas](#7-gestión-de-las-entradas)
8. [Flujo de actualización desde la tarjeta SD](#8-flujo-de-actualización-con-tarjeta-sd)
9. [Función de instantánea (depuración)](#9-función-de-instantánea-depuración)
10. [Sistema de registro](#10-sistema-de-registro)
11. [Constantes clave y configuración](#11-constantes-y-configuración-clave)
12. [Mapa de dependencias entre componentes](#12-mapa-de-dependencias-de-componentes)

---

## 1. Arquitectura del módulo

Este módulo de recuperación es el orquestador a nivel de aplicación. Depende de tres módulos hermanos del mismo nivel, además de las API compartidas de ESP-IDF:

```mermaid
graph TD
    subgraph esp32s3_bzm_tft35_gt911_factory_app["esp32s3_bzm_tft35_gt911_factory_app (principal)"]
        RECOVERY["esp32s3_bzm_tft35_gt911_factory_app_recovery\n(main.c + factory_log.h)\n← ESTE MÓDULO"]
        DISPLAY["esp32s3_bzm_tft35_gt911_factory_app_display\n(st7796.c + gfx.c)"]
        INPUT["esp32s3_bzm_tft35_gt911_factory_app_input\n(buttons.c + encoder.c\n + touch.c / touch.h)"]
        TOOLS["esp32s3_bzm_tft35_gt911_factory_app_flash_tools\n(flash_all.py + flash_factory.py)"]
    end

    RECOVERY -->|"st7796_init/backlight/flush\ngfx_init/draw_*/gfx_snapshot_*"| DISPLAY
    RECOVERY -->|"buttons_init / button_wait_press\nencoder_init / encoder_read\ntouch_init / touch_read"| INPUT
    RECOVERY -->|"sdcard_mount / sdcard_unmount\nesp_ota_* / esp_flash_*\nesp_partition_*"| ESPIDF["API de ESP-IDF para OTA y grabación"]
    TOOLS -->|"Graba la imagen de fábrica\npor USB/UART"| RECOVERY
```

### Responsabilidades de los módulos secundarios

| Módulo | Archivos | Responsabilidad |
|---|---|---|
| **recovery** (este módulo) | `main.c`, `factory_log.h` | Punto de entrada de la app, lógica del menú, copia de seguridad/restauración OTA, grabación en SD, botones virtuales táctiles |
| **display** | `st7796.c`, `gfx.c` | Inicialización SPI del ST7796, renderizado de píxeles, captura de instantáneas |
| **input** | `buttons.c`, `encoder.c`, `touch.c`, `touch.h` | Botones físicos (sin efecto), codificador cuadratura (sin efecto), táctil capacitivo GT911 |
| **flash_tools** | `flash_all.py`, `flash_factory.py` | Scripts para PC que graban la partición de fábrica por USB |

> Consulte [esp32s3_bzm_tft35_gt911_factory_app_display.md](esp32s3_bzm_tft35_gt911_factory_app_display.md) y [esp32s3_bzm_tft35_gt911_factory_app_input.md](esp32s3_bzm_tft35_gt911_factory_app_input.md) para más detalles de los módulos hermanos.

---

## 2. Contexto de hardware

| Característica | Detalle |
|---|---|
| SoC | ESP32-S3 |
| Pantalla | TFT de 3.5″, 320×480 px, vertical |
| Controlador de pantalla | ST7796 mediante SPI |
| Controlador táctil | Multitáctil capacitivo GT911 (I2C) |
| Botones físicos | **Ninguno** — todos `BUTTON_n_PIN = GPIO_NUM_NC` |
| Codificador rotatorio | **Ninguno** — `ENCODER_A/B_PIN = GPIO_NUM_NC` |
| Zumbador | Presente en la inicialización; el pin puede ser NC |
| Tarjeta SD | microSD conectada por SPI mediante `sdcard.c` |
| Coordenadas de pantalla | Origen en la esquina superior izquierda; rotación mediante el byte MADCTL `SCREEN_ROTATION` |

**Implicación clave:** Toda la interacción del usuario con la placa se realiza a través de la capa táctil GT911. `buttons_init()` y `encoder_init()` se llaman para mantener la compatibilidad del código entre placas, pero ambas omiten silenciosamente la configuración de GPIO cuando los pines son `GPIO_NUM_NC`.

**Escalado del diseño:** El diseño de la app de fábrica se escala **×4/3** con respecto a la placa de referencia de 240×320 (pibot_pendant_v1_0 / esp32_2432s028r). Por ejemplo:
- Tamaño de fuente: 8×16 → 11×21 px
- Radio del círculo del botón: 20 → 27 px
- Altura del elemento de menú: 30 → 40 px

---

## 3. Punto de entrada y secuencia de inicio

La app de recuperación se almacena en la partición OTA **factory** y la arranca el firmware principal mediante el comando `[ESP444]FACTORY` (`esp444.cpp`). A diferencia de otras placas, esta placa **no tiene un hook de bootloader personalizado** (no hay ningún botón físico que mantener pulsado al encender). La marca `ENABLE_CUSTOM_BOOT_LOADER` no está definida en su `CMakeLists.txt`.

```mermaid
sequenceDiagram
    participant MainFW as Firmware principal
    participant ESP444 as esp444.cpp
    participant Boot as ESP-IDF Bootloader
    participant Recovery as app_main()

    MainFW->>ESP444: Comando [ESP444]FACTORY
    ESP444->>ESP444: Escribir la copia de seguridad de otadata en 0xB000
    ESP444->>Boot: esp_ota_set_boot_partition("factory")
    ESP444->>Boot: esp_restart()
    Boot->>Recovery: Arrancar la partición de fábrica
    Recovery->>Recovery: factory_log_silence_sd_stack()
    Recovery->>Recovery: restore_otadata_from_backup()
    Recovery->>Recovery: st7796_init() + st7796_backlight(true)
    Recovery->>Recovery: gfx_init()
    Recovery->>Recovery: buttons_init() [sin efecto en esta placa]
    Recovery->>Recovery: encoder_init() [sin efecto en esta placa]
    Recovery->>Recovery: touch_init() [GT911 vía I2C]
    Recovery->>Recovery: buzzer_init()
    Recovery->>Recovery: Detectar las particiones app0 / app1
    Recovery->>Recovery: probe_sd_files()
    Recovery->>Recovery: draw_menu()
    Recovery->>Recovery: Entrar en el bucle principal de eventos
```

### `app_main()` paso a paso

1. **Silenciar el exceso de registros de la SD** — llama a `factory_log_silence_sd_stack()` antes de cualquier operación de montaje de la SD.
2. **Restaurar otadata** — llama a `restore_otadata_from_backup()` para restablecer los metadatos de la partición de arranque original. Esto garantiza que un ciclo de alimentación desde dentro de la aplicación de recuperación vuelva a la ranura OTA correcta, y no a la partición de fábrica.
3. **Inicialización de la pantalla** — `st7796_init()` configura el bus SPI, envía la secuencia de inicialización MADCTL / formato de píxeles / gamma al controlador ST7796 y después `st7796_backlight(true)` activa la retroiluminación. Aborta si falla (200 ms de retardo antes de `abort()` para vaciar la UART).
4. **Inicialización de GFX** — `gfx_init()` (ligera; el estado de los archivos se captura bajo demanda).
5. **Inicialización de los periféricos** — botones, codificador, táctil, zumbador — todos son operaciones nulas seguras si los pines son `GPIO_NUM_NC`.
6. **Detección de particiones** — `esp_partition_find_first()` comprueba si existe `app1`; establece `has_app1`.
7. **Construcción del menú** — construye la matriz `menu_items[]`: siempre `Boot app0`, `SD→app0`, `SD→resources`; añade las variantes de `app1` cuando están presentes.
8. **Sondeo de la SD** — `probe_sd_files()` monta/desmonta la SD para comprobar la presencia de `esp3dfw.bin` y `ui_resources.bin`.
9. **Dibujo del menú** — `draw_menu()` dibuja la pantalla completa.
10. **Bucle principal** — sondea el codificador, los botones (mediante `button_wait_press(100 ms)`) y el táctil; los despacha a `dispatch_button()`.

---

## 4. Mecanismo de copia de seguridad y restauración OTA

### Antecedentes

Cuando el firmware principal ejecuta `[ESP444]FACTORY`, este:
1. Escribe las dos entradas de datos OTA activas (de 32 bytes cada una) en un **sector de copia de seguridad en el desplazamiento de flash `0xB000`**.
2. Escribe una palabra mágica `0xAA55AA55` en `backup_offset + 0x40`.
3. Llama a `esp_ota_set_boot_partition("factory")` y reinicia.

La aplicación de recuperación restaura esta copia de seguridad **al iniciarse**, antes de cualquier interacción del usuario, de modo que:
- Un **ciclo de alimentación** durante o después de la recuperación vuelve a arrancar en la partición OTA original.
- Arrancar explícitamente app0/app1 desde el menú de recuperación vuelve a llamar a `esp_ota_set_boot_partition()` antes de reiniciar; se trata de una operación aparte e intencionada.

### Restricciones del diseño de la memoria flash

```
0x0000  Bootloader
  ...
0xB000  ← OTADATA_BACKUP_OFFSET (must sit in this gap, 4 KB-aligned)
  ...
0xC000  Partition table (CONFIG_PARTITION_TABLE_OFFSET)
0xD000  NVS partition (first app partition)
  ...
0x10000 OTA data (OTADATA_OFFSET) — two consecutive 4 KB sectors
```

> **Advertencia:** `esp_flash_erase_region(NULL, OTADATA_BACKUP_OFFSET, ...)` apunta a una dirección situada por debajo de la primera partición. ESP-IDF lo aborta de forma predeterminada (`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ABORTS`). El `sdkconfig` de la app de fábrica **debe** establecer `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`. Esto es intencionado: la app de fábrica es una herramienta de recuperación privilegiada que gestiona la memoria flash directamente.

> **Nota de adaptación:** Al adaptar el proyecto a otra placa, recalcule `OTADATA_BACKUP_OFFSET` según su distribución de particiones y actualice **tanto** este archivo **como** el `esp444.cpp` del firmware principal con el mismo valor.

### Flujo de `restore_otadata_from_backup()`

```mermaid
flowchart TD
    A([Inicio de restore_otadata_from_backup]) --> B{Read magic word\nat 0xB000 + 0x40}
    B -- "≠ 0xAA55AA55\nor read error" --> C[Return false\nno backup present]
    B -- "== 0xAA55AA55" --> D[Read 2 × 32-byte OTA\nentries from 0xB000]
    D --> E{Both entries\nall 0xFF?}
    E -- Sí --> F[Skip restore\ngoto clear_backup]
    E -- No --> G[Erase two otadata sectors\n0x10000 and 0x11000]
    G --> H[Volver a escribir las entradas no vacías]
    H --> F
    F --> I[Borrar el sector de copia de seguridad 0xB000]
    I --> J([Devolver true])
```

---

## 5. Sistema de menús

### Estructura de datos

```c
typedef struct {
    const char *label;      // Display string
    menu_action_t action;   // One of MENU_ACTION_*
    uint16_t color;         // Foreground text color when not selected
} menu_item_t;
```

Valores de `menu_action_t`:

| Constante | Acción desencadenada |
|---|---|
| `MENU_ACTION_BOOT_APP0` | `action_boot_partition("app0")` |
| `MENU_ACTION_BOOT_APP1` | `action_boot_partition("app1")` |
| `MENU_ACTION_SD_UPDATE_APP0` | `action_sd_update("app0")` |
| `MENU_ACTION_SD_UPDATE_APP1` | `action_sd_update("app1")` |
| `MENU_ACTION_SD_UPDATE_RES` | `action_sd_update_res()` |

### Estado y navegación

```mermaid
stateDiagram-v2
    [*] --> MenuIdle : draw_menu()

    MenuIdle --> MenuIdle : BTN_1 / codificador CW\nmenu_move(-1)
    MenuIdle --> MenuIdle : BTN_2 / codificador CCW\nmenu_move(+1)
    MenuIdle --> ActionRunning : BTN_3 / táctil OK\nexecute_selected_action()

    ActionRunning --> BootAction : BOOT_APP0 / BOOT_APP1
    ActionRunning --> SDUpdate : SD_UPDATE_APP0 / SD_UPDATE_APP1
    ActionRunning --> ResUpdate : SD_UPDATE_RES

    BootAction --> [*] : esp_restart()
    BootAction --> MenuIdle : partición no encontrada\ndraw_menu() + show_status()

    SDUpdate --> [*] : Grabación OK → esp_restart()
    SDUpdate --> MenuIdle : Grabación fallida → draw_menu()

    ResUpdate --> [*] : Grabación OK → esp_restart()
    ResUpdate --> MenuIdle : Grabación fallida → draw_menu()
```

### Funciones de navegación

| Función | Comportamiento |
|---|---|
| `menu_move(direction)` | Ajusta `menu_selected` con retorno al inicio; borra cualquier mensaje de estado; redibuja los elementos antiguos y nuevos |
| `menu_select(index)` | Establece `menu_selected`; borra el estado si está definido; redibuja solo los elementos antiguos y nuevos (actualización parcial) |
| `execute_selected_action()` | Dirige a la función de acción apropiada mediante `switch` sobre `menu_items[menu_selected].action` |
| `dispatch_button(btn)` | Asigna BTN_1→arriba, BTN_2→abajo, BTN_3→ejecutar; punto de entrada unificado para eventos físicos y táctiles |

---

## 6. Diseño y renderizado de la interfaz

### Mapa de regiones de pantalla (320×480)

```
┌────────────────────────────────┐  y=0
│        Double border (2 px)    │
│   "Recovery <version>"         │  y=13
│────────────────────────────────│  y=40  (separator)
│   "Active: <ota_label>"        │  y=53
│   "SD: FW RES"  (indicators)   │  y=81
│────────────────────────────────│  y=104 (separator)
│                                │
│   Menu item 0  (highlighted)   │  y=111
│   Menu item 1                  │  y=151
│   Menu item 2                  │  y=191
│   Menu item 3                  │  y=231
│   Menu item 4                  │  y=271
│                                │
│────────────────────────────────│  STATUS_Y - 7
│   Status / "Power off..."      │  STATUS_Y
│────────────────────────────────│  BTN_HINT_BASE_Y
│  [↑ BTN_1]  [↓ BTN_2]  [✓ BTN_3]│  circle cy = BTN_HINT_CY
└────────────────────────────────┘  y=480
```

`STATUS_Y = SCREEN_HEIGHT - 33 - BTN_HINT_H`

`BTN_HINT_H = 2×27 + 9 = 63 px`

### Funciones de renderizado

| Función | Dibuja |
|---|---|
| `draw_header()` | Limpia la pantalla, doble borde, cadena del título, separador en y=40 |
| `draw_menu()` | Pantalla completa: cabecera + etiqueta OTA activa + indicadores de SD + todos los elementos del menú + pie de página + pistas de los botones |
| `draw_menu_item(index)` | Un solo elemento: rellena el fondo, caja de resaltado opcional, texto de la etiqueta |
| `draw_sd_indicators()` | "SD: FW RES" con colores por token (FW=verde, RES=cian) |
| `draw_footer_zone()` | Mensaje de estado activo, o "Power off to cancel" en gris cuando no hay ningún estado establecido |
| `draw_button_hints()` | Línea separadora gris + tres botones virtuales con círculo e icono |
| `draw_button_hint_at(cx, cy, btn, color)` | Círculo de doble contorno + flecha direccional o icono de marca de verificación |
| `draw_button_hint_pressed(btn)` | Vuelve a dibujar esa pista de botón en violeta para una respuesta transitoria de pulsación |
| `draw_flashing_screen()` | Cabecera + título "Flashing…" + advertencia "Do NOT power off!" |
| `draw_progress(percent)` | Barra de progreso con contorno rellena en verde + texto del porcentaje |
| `draw_result(success, msg)` | "Success! Rebooting…" (verde) o "FAILED! Power cycle." (rojo) |
| `show_status(msg, color)` | Actualiza `last_status_msg` / `last_status_color` y vuelve a dibujar el pie de página |
| `clear_status()` | Limpia `last_status_msg` y vuelve a dibujar el pie de página |

### Dibujo de los iconos

Los iconos se dibujan con llamadas directas a `gfx_hline()`; no se utilizan recursos de fuentes ni de imágenes, por lo que la aplicación de fábrica queda totalmente autónoma y sin dependencia de la partición `ui_resources`:

| Botón | Icono | Construcción |
|---|---|---|
| BTN_1 (↑) | Flecha hacia arriba | Cabeza triangular ensanchada de 7 filas + tallo de 10 filas y 7 px de ancho |
| BTN_2 (↓) | Flecha hacia abajo | Tallo de 10 filas + cabeza triangular que se estrecha de 7 filas |
| BTN_3 (✓) | Marca de verificación | Brazo izquierdo corto hasta el vértice + brazo derecho largo, de 4 px de grosor |

El contorno del círculo utiliza el algoritmo entero del punto medio (Bresenham) mediante `draw_circle()`. Cada botón dibuja un doble contorno (radio `r` y `r-1`) para aportar peso visual.

### Colores

| Símbolo | Valor RGB565 | Uso |
|---|---|---|
| `MENU_HIGHLIGHT` | `RGB(0, 80, 160)` | Caja de fondo del elemento seleccionado |
| `MENU_HIGHLIGHT_TXT` | `RGB(80, 160, 255)` | Texto del elemento seleccionado |
| `BTN_NAV_COLOR` | `RGB(100, 160, 255)` | Contornos de los círculos de los botones Arriba/Abajo |
| `BTN_OK_COLOR` | `RGB(100, 220, 100)` | Contorno del círculo del botón de confirmación |
| `BTN_PRESSED_COLOR` | `RGB(180, 80, 220)` | Respuesta transitoria de pulsación (violeta) |

---

## 7. Gestión de las entradas

### Convergencia de las fuentes de entrada

Las tres fuentes de entrada convergen en `dispatch_button()`:

```mermaid
graph LR
    ENC["Rotary Encoder\nencoder_read()\n[returns 0 on this board]"]
    BTN["Physical Buttons\nbutton_wait_press(100ms)\n[returns BTN_NONE]"]
    TCH["GT911 Touch\ntouch_read()"]

    ENC -- "CW → BTN_1\nCCW → BTN_2" --> DISP["dispatch_button(btn)"]
    BTN -- "BTN_1/2/3\n(o BTN_NONE tras el tiempo de espera)" --> DISP
    TCH -- "touch_hint_hit_test(x,y)\n→ BTN_1 / BTN_2 / BTN_3" --> VISUAL["Visual + buzzer feedback\n(80 ms)"]
    VISUAL --> DISP

    DISP -- "BTN_1" --> UP["menu_move(-1) ↑"]
    DISP -- "BTN_2" --> DOWN["menu_move(+1) ↓"]
    DISP -- "BTN_3" --> EXEC["execute_selected_action()"]
```

### Disposición de las zonas táctiles

`touch_hint_hit_test(x, y)` divide la barra de indicación de ancho completo en tres zonas de toque iguales. El área de toque es deliberadamente más ancha que los círculos dibujados para facilitar el contacto en el panel pequeño:

```
┌──────────────┬──────────────┬──────────────┐
│   x < 107    │  107 ≤ x < 213│   x ≥ 213   │
│    BTN_1     │    BTN_2     │    BTN_3     │
│      ↑       │      ↓       │      ✓       │
└──────────────┴──────────────┴──────────────┘
    y ≥ BTN_HINT_BASE_Y  (entire hint-bar height)
```

Cualquier toque con `y < BTN_HINT_BASE_Y` devuelve `BTN_NONE`.

### Detección del flanco de subida

Se impide que el toque se mantenga pulsado rastreando `touch_was_pressed` entre iteraciones del bucle. Solo la **transición de no pulsado a pulsado** envía una acción, lo que evita activaciones repetidas mientras un dedo descansa sobre la pantalla.

### Comportamiento del botón físico y del codificador en esta placa

`buttons_init()` detecta que todos los `BUTTON_n_PIN = GPIO_NUM_NC` (máscara de pines == 0) y omite por completo la configuración de GPIO. Por lo tanto, `button_wait_press(100 ms)` siempre devuelve `BTN_NONE` tras el tiempo de espera y actúa únicamente como un retardo de sondeo de 100 ms que mantiene receptiva la comprobación del codificador.

`encoder_init()` detecta de forma similar pines no válidos (`!GPIO_IS_VALID_GPIO`) y deja `s_initialized = false`; `encoder_read()` devuelve 0 sin condiciones. La rama del codificador del bucle no tiene ninguna sobrecarga de hardware en esta placa.

---

## 8. Flujo de actualización con tarjeta SD

### Convenciones de archivos

| Ruta de SD | Propósito | Renombrado tras la grabación |
|---|---|---|
| `/sdcard/esp3dfw.bin` | Imagen de firmware para grabar | → `esp3dfw.ok` (éxito) o `esp3dfw.bad` (fallo) |
| `/sdcard/esp3dfw.ok` | Marcador de la última grabación de firmware correcta | — |
| `/sdcard/ui_resources.bin` | Imagen de recursos de la interfaz de usuario para grabar | → `ui_resources.ok` o `ui_resources.bad` |

### `action_sd_update(target_label)` — Grabación del firmware

Utiliza la API OTA de ESP-IDF (`esp_ota_begin` / `esp_ota_write` / `esp_ota_end`). Llama a `esp_ota_abort` si algún paso falla.

```mermaid
flowchart TD
    A([action_sd_update]) --> B{Find APP partition\nby label}
    B -- no encontrado --> ERR1[show_status: Partición no encontrada]
    B -- encontrado --> C{sdcard_mount}
    C -- fallo --> ERR2[show_status: ¡No hay tarjeta SD!]
    C -- ok --> D{fopen esp3dfw.bin}
    D -- fallo --> ERR3[show_status: ¡No hay esp3dfw.bin!]
    D -- ok --> E[Obtener tamaño del archivo\nvalidar ≤ tamaño de la partición]
    E -- no válido --> ERR4[show_status: ¡Tamaño de firmware no válido!]
    E -- válido --> F[draw_flashing_screen]
    F --> G[esp_ota_begin]
    G -- fallo --> ERR5[show_status: ¡Fallo al iniciar OTA!]
    G -- ok --> H[Bucle de lectura + escritura\nbloques de 1 KB\ndraw_progress por %]
    H --> I{¿Se ha escrito todo correctamente?}
    I -- no --> J[esp_ota_abort\ndraw_result false]
    I -- sí --> K[esp_ota_end]
    K -- fallo --> J
    K -- ok --> L[esp_ota_set_boot_partition]
    L -- fallo --> J
    L -- ok --> M[draw_result true\nrename .bin → .ok\nsdcard_unmount]
    M --> N([esp_restart])
    J --> O[rename .bin → .bad\nsdcard_unmount\nespera 3 s\nprobe_sd_files\ndraw_menu]
```

### `action_sd_update_res()` — Grabación de recursos

Utiliza `esp_partition_erase_range()` + `esp_partition_write()` directamente en lugar de la API OTA, porque la partición `ui_resources` es una partición de **datos**, no una partición de aplicación. Se aplica el mismo patrón de validación del tamaño del archivo, bucle de fragmentos de 1 KB, barra de progreso y renombrado en caso de éxito o fracaso.

**Comprobación de la variante de compilación:** Los primeros 16 bytes de `ui_resources.bin` se leen antes de la grabación. Si los primeros 4 bytes son `"ESP3"`, los bytes 4–15 contienen la cadena de la variante de compilación (escrita por `generate_resources.py`). Esto se registra mediante `FACTORY_LOGD` para permitir la detección temprana de archivos de recursos que no coinciden: una variante incorrecta se grabará sin error, pero puede mostrarse de forma incorrecta en el firmware principal.

### Informe de progreso

`draw_progress(percent)` solo se llama cuando cambia el porcentaje entero (`percent != last_percent`), lo que minimiza el tráfico del bus SPI durante el bucle de escritura. La función siempre redibuja el contorno de la barra de progreso para admitir redibujados de pantalla completa provocados por la función de instantánea opcional.

---

## 9. Función de instantánea (depuración)

Controlada en tiempo de compilación mediante `ENABLE_SNAPSHOT` en `Factory/CMakeLists.txt`. Cuando está habilitada, GPIO0 (el botón BOOT del módulo ESP32-S3) actúa como disparador de instantánea.

### Mecanismo

```mermaid
sequenceDiagram
    participant GPIO as GPIO0 (botón BOOT)
    participant SC as snapshot_check()
    participant ST as snapshot_take()
    participant GFX as gfx.c
    participant SD as tarjeta SD

    GPIO->>SC: Nivel = 0 (presionado)
    SC->>SC: antirrebote de 50 ms + revérificación
    SC->>ST: snapshot_take()
    ST->>SD: sdcard_mount()
    ST->>ST: snap_find_next_number() → N
    ST->>GFX: gfx_snapshot_begin("/sdcard/snapNNN.raw")
    GFX->>SD: Escribir la cabecera de 8 bytes (ancho, alto)
    GFX->>SD: Rellenado previo con ceros (fotograma completo)
    ST->>GFX: Redibujado completo (draw_menu o draw_flashing_screen + draw_progress)
    Note over GFX,SD: Cada llamada a gfx_hline/fill_rect/draw_string\nescribe píxeles tanto en la pantalla COMO en el archivo abierto
    ST->>GFX: gfx_snapshot_end()
    GFX->>SD: fclose()
    SC->>SC: Esperar la liberación de GPIO0 + antirrebote de 50 ms
```

### Formato del archivo

Binario sin procesar, sin compresión:

| Desplazamiento | Tamaño | Contenido |
|---|---|---|
| 0 | 4 bytes | Ancho de pantalla (uint32 little-endian) |
| 4 | 4 bytes | Alto de pantalla (uint32 little-endian) |
| 8 | `width × height × 2` bytes | Píxeles RGB565 en orden por filas |

Los archivos se nombran `snap000.raw`, `snap001.raw`, … `snap_find_next_number()` busca el primer índice faltante al inicio de la primera captura para evitar sobrescribir capturas anteriores.

### Redibujado según el contexto

| Estado de `s_snap_in_flash` | Qué se redibuja |
|---|---|
| `false` (el menú está visible) | `draw_menu()` + mensaje de estado activo (si lo hay) |
| `true` (grabación en la SD en curso) | `draw_flashing_screen()` + `draw_progress(s_flash_last_percent)` |

`snapshot_check()` es no bloqueante cuando GPIO0 está a nivel alto, por lo que puede llamarse libremente en el bucle principal y dentro del bucle de escritura de flash sin afectar al rendimiento cuando el botón no está pulsado.

---

## 10. Sistema de registro

### `factory_log.h` — Compuerta en tiempo de compilación

Compuerta de registro de dos niveles, independiente del nivel de registro de sdkconfig:

| `FACTORY_LOG_LEVEL` | `FACTORY_LOGD(tag, ...)` se expande a |
|---|---|
| `0` (producción, predeterminado) | `do {} while (0)` — coste nulo en tiempo de ejecución |
| `≠ 0` (depuración) | `ESP_LOGI(tag, ...)` |

`FACTORY_LOG_LEVEL` se inyecta mediante `-DFACTORY_LOG_LEVEL=1` en `Factory/CMakeLists.txt` cuando la opción `ENABLE_FACTORY_DEBUG_LOG` está en `ON`.

Las llamadas a `ESP_LOGW` / `ESP_LOGE` en todo `main.c` están **siempre** activas y nunca pasan por la compuerta, lo que garantiza que los errores inesperados sean siempre visibles independientemente del modo de compilación.

### `factory_log_silence_sd_stack()`

Se llama primero en `app_main()`, antes de cualquier operación con la SD. Silencia en tiempo de ejecución las siguientes etiquetas de registro de ESP-IDF mediante `esp_log_level_set(..., ESP_LOG_NONE)`:

`sdmmc`, `vfs_fat_sdmmc`, `sdmmc_periph`, `sdmmc_req`, `sdmmc_common`, `fatfs`, `sdspi`, `sd_diskio`

**Por qué es necesario en las compilaciones de depuración:** fijar `FACTORY_LOG_LEVEL=1` eleva a `INFO` el límite de registro en tiempo de compilación de sdkconfig para todas las etiquetas. Sin esta supresión en tiempo de ejecución, cada montaje/desmontaje de la SD inunda la UART con mensajes internos de la pila SD que ocultan la lógica propia de la aplicación de recuperación.

**Mecanismo complementario:** los registros internos de ESP-IDF emitidos *antes* de `app_main()` (exploración de la flash SPI, tabla de particiones, banner de inicio) no pueden silenciarse en tiempo de ejecución. En las compilaciones de producción se gestionan por separado mediante `sdkconfig.prod_log`, aplicado a través de `cmake/targets.cmake`.

---

## 11. Constantes y configuración clave

### Constantes de la distribución de flash

| Constante | Valor | Descripción |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | Dirección base de los dos sectores de datos OTA de 4 KB |
| `OTADATA_SECTOR_SIZE` | `0x1000` | Tamaño de un sector de datos OTA (4 KB) |
| `OTADATA_ENTRY_SIZE` | `32` | Tamaño de una entrada de datos OTA en bytes |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | Sector usado como copia de seguridad (debe coincidir con `esp444.cpp`) |
| `BACKUP_MAGIC_OFFSET` | `0x40` | Desplazamiento en bytes de la palabra mágica dentro del sector de copia de seguridad |
| `BACKUP_MAGIC` | `0xAA55AA55` | Valor centinela que confirma que existe una copia de seguridad válida |

> **Crítico:** `OTADATA_BACKUP_OFFSET` debe mantenerse **sincronizado** con el `esp444.cpp` del firmware principal. Ambos archivos deben usar valores idénticos.

### Constantes del diseño de la interfaz

| Constante | Valor | Descripción |
| --- | --- | --- |
| `MENU_START_Y` | `111` | Coordenada Y del borde superior del primer elemento del menú |
| `MENU_ITEM_H` | `40` | Altura de cada ranura de elemento del menú en píxeles |
| `MENU_PAD_X` | `20` | Relleno izquierdo/derecho de los elementos del menú |
| `FONT_WIDTH` | `11` | Píxeles por columna de carácter (fuente 8×16 escalada ×4/3) |
| `FONT_HEIGHT` | `21` | Píxeles por fila de carácter |
| `BTN_CIRCLE_R` | `27` | Radio del círculo del botón virtual en píxeles |
| `BTN_HINT_H` | `63` | Altura total de la barra de botones virtuales (2×27+9) |
| `BTN_HINT_BASE_Y` | `SCREEN_HEIGHT - 63` | Y superior de la barra de botones virtuales |
| `BTN_HINT_CX1` | `SCREEN_WIDTH/2 - 100` | Centro X del círculo de BTN_1 |
| `BTN_HINT_CX2` | `SCREEN_WIDTH/2` | Centro X del círculo de BTN_2 |
| `BTN_HINT_CX3` | `SCREEN_WIDTH/2 + 100` | Centro X del círculo de BTN_3 |
| `STATUS_Y` | `SCREEN_HEIGHT - 33 - BTN_HINT_H` | Y del texto de estado / pie de página |

### Constantes de rutas de archivos SD

| Constante | Valor |
|---|---|
| `FW_FILENAME` | `/sdcard/esp3dfw.bin` |
| `FW_OK_FILENAME` | `/sdcard/esp3dfw.ok` |
| `FW_BAD_FILENAME` | `/sdcard/esp3dfw.bad` |
| `RES_FILENAME` | `/sdcard/ui_resources.bin` |
| `RES_OK_FILENAME` | `/sdcard/ui_resources.ok` |
| `RES_BAD_FILENAME` | `/sdcard/ui_resources.bad` |

---

## 12. Mapa de dependencias de componentes

```mermaid
graph TD
    subgraph recovery_module["esp32s3_bzm_tft35_gt911_factory_app_recovery"]
        MAIN["main.c\napp_main\nrestore_otadata_from_backup\naction_boot_partition\naction_sd_update\naction_sd_update_res\nmenu_move / menu_select\ndraw_menu / draw_*\ndispatch_button\ntouch_hint_hit_test\nprobe_sd_files\nsnapshot_* / snap_find_next_number"]
        LOG["factory_log.h\nmacro FACTORY_LOGD\nfactory_log_silence_sd_stack()"]
        MAIN --> LOG
    end

    subgraph display_module["esp32s3_bzm_tft35_gt911_factory_app_display"]
        ST7796["st7796.c\nst7796_init\nst7796_backlight\nst7796_flush\nlcd_cmd / lcd_data / lcd_data_byte"]
        GFX["gfx.c\ngfx_init / gfx_clear\ngfx_draw_string / gfx_fill_rect\ngfx_hline / gfx_rect / gfx_flush\ngfx_snapshot_begin / end / is_capturing"]
    end

    subgraph input_module["esp32s3_bzm_tft35_gt911_factory_app_input"]
        BUTTONS["buttons.c\nbuttons_init\nbutton_wait_press\nbutton_is_pressed"]
        ENCODER["encoder.c\nencoder_init\nencoder_read"]
        TOUCH["touch.c + touch.h\ntouch_init\ntouch_read\ntouch_point_t"]
    end

    subgraph espidf["API de ESP-IDF"]
        OTA["esp_ota_ops.h\nesp_ota_begin / write / end\nesp_ota_abort\nesp_ota_set_boot_partition\nesp_ota_get_boot_partition"]
        FLASH["esp_flash.h\nesp_flash_read / write\nesp_flash_erase_region"]
        PART["esp_partition.h\nesp_partition_find_first\nesp_partition_erase_range\nesp_partition_write"]
        SD["sdcard.c\nsdcard_mount\nsdcard_unmount"]
        BUZZER["buzzer.c\nbuzzer_init\nbuzzer_beep_short"]
    end

    MAIN -->|"llamadas a draw_*"| GFX
    MAIN -->|"inicialización de hardware + retroiluminación"| ST7796
    GFX -->|"datos de píxeles mediante SPI"| ST7796
    MAIN --> BUTTONS
    MAIN --> ENCODER
    MAIN --> TOUCH
    MAIN --> OTA
    MAIN --> FLASH
    MAIN --> PART
    MAIN --> SD
    MAIN --> BUZZER
```

### Flujo de datos: evento táctil → acción de recuperación

```mermaid
sequenceDiagram
    participant HW as GT911 Hardware
    participant T as touch.c
    participant M as main.c (loop)
    participant D as dispatch_button()
    participant A as Acción (arranque / grabación)
    participant G as gfx.c / st7796.c

    HW->>T: I2C datos táctiles listos
    T-->>M: touch_read() → {pressed=true, x, y}
    M->>M: Comprobación de flanco de subida (touch_was_pressed == false)
    M->>M: touch_hint_hit_test(x, y) → BTN_3
    M->>G: draw_button_hint_pressed(BTN_3) [violeta]
    M->>M: buzzer_beep_short() + vTaskDelay(80 ms)
    M->>G: draw_button_hints() [restaurar colores]
    M->>D: dispatch_button(BTN_3)
    D->>A: execute_selected_action()
    A->>G: draw_flashing_screen()
    A->>G: draw_progress(%) [por KB escrito]
    A-->>M: esp_restart() en caso de éxito\no draw_menu() en caso de error
```

---

## Documentación relacionada

| Documento | Descripción |
|---|---|
| [esp32s3_bzm_tft35_gt911_factory_app.md](esp32s3_bzm_tft35_gt911_factory_app.md) | Módulo principal — descripción general completa de la aplicación de fábrica |
| [esp32s3_bzm_tft35_gt911_factory_app_display.md](esp32s3_bzm_tft35_gt911_factory_app_display.md) | Driver ST7796 + capa de renderizado GFX |
| [esp32s3_bzm_tft35_gt911_factory_app_input.md](esp32s3_bzm_tft35_gt911_factory_app_input.md) | Drivers de táctil GT911, botones y codificadores |
| [esp32s3_bzm_tft35_gt911_factory_app_flash_tools.md](esp32s3_bzm_tft35_gt911_factory_app_flash_tools.md) | Scripts de grabación en el PC |
| [esp32s3_bzm_tft35_gt911_bsp.md](esp32s3_bzm_tft35_gt911_bsp.md) | Board Support Package (contexto del firmware principal) |
| [factory_bootloader.md](factory_bootloader.md) | Hooks de bootloader personalizados (otras placas — no aplicables aquí) |
