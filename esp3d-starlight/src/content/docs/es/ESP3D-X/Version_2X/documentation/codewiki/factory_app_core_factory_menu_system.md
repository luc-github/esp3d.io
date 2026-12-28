---
title: "Factory App Core — Sistema de Menú de Fábrica"
---

# Factory App Core — Sistema de Menú de Fábrica

## Introducción

El **Sistema de Menú de Fábrica** es el motor de interfaz de usuario interactivo que
está en el centro de la partición de recuperación. Renderiza un menú desplazable y
navegable con toque en la pantalla bare-metal (sin LVGL, sin capa de UI de RTOS),
acepta entrada de botones físicos, de un codificador rotatorio y de botones virtuales
de la pantalla táctil, y proporciona retroalimentación visual mientras se ejecuta una
acción.

El módulo se ejecuta dentro de la partición de la aplicación de fábrica y se accede a
él bien mediante el hook del bootloader personalizado (PiBot pendant), bien mediante el
disparador de software `[ESP444]FACTORY` del firmware principal (todas las demás
placas). Es totalmente autónomo: sin sincronización de tareas de FreeRTOS, sin bucle de
eventos; solo un `while(1)` sondeado que controla la pantalla, la entrada y las acciones
desde un único hilo.

---

## Posición del módulo en la aplicación de fábrica

```mermaid
graph TD
    FAB["Factory_Application_&_Bootloader"]
    FAB --> FA["factory_app"]
    FAB --> FAC["factory_app_core ◀ este clúster"]
    FAB --> FHW["factory_hardware_drivers"]
    FAB --> FGR["factory_graphics (gfx.c)"]
    FAB --> FSD["factory_sdcard"]

    FAC --> ENTRY["factory_app_core_factory_app_entry\n(app_main)"]
    FAC --> MENU["factory_app_core_factory_menu_system\n★ ESTE MÓDULO"]
    FAC --> UPD["factory_app_core_factory_update_actions"]
    FAC --> VFB["factory_app_core_factory_visual_feedback"]
    FAC --> SNAP["factory_app_core_factory_snapshot"]
    FAC --> INP["factory_app_core_factory_input_dispatch"]
```

> **Ver también:**
> - [`factory_app_core_factory_app_entry.md`](factory_app_core_factory_app_entry.md) — secuencia de inicialización del hardware antes de que se inicie el menú
> - [`factory_app_core_factory_update_actions.md`](factory_update_actions_dispatch.md) — lógica de grabación OTA y de cambio de partición llamada desde el menú
> - [`factory_app_core_factory_visual_feedback.md`](factory_graphics.md) — barra de progreso y superposiciones de resultado mostradas durante la grabación
> - [`factory_app_core_factory_input_dispatch.md`](factory_menu_system.md) — enrutado unificado de entradas con `dispatch_button()` y `touch_hint_hit_test()`
> - [`Factory_Application_&_Bootloader_factory_graphics.md`](factory_graphics.md) — capa de primitivas `gfx_*` utilizada por todas las funciones de dibujo

---

## Placas que implementan este módulo

La lógica del sistema de menús es **idéntica en todas las placas**; solo cambian las constantes
de diseño para adaptarse a la resolución y al tamaño de fuente de cada panel.

| Placa | Lienzo lógico | Fuente (W×H) | R del círculo | Columnas táctiles |
|---|---|---|---|---|
| `pibot_pendant_v1_0` | 240×320 vertical | 8×16 | 20 px | pantalla ÷ 3 |
| `esp32s3_bzm_tft35_gt911` | 320×480 vertical | 11×21 | 27 px | pantalla ÷ 3 |
| `esp32s3_8048s070c` | 800×480 → 272×480¹ | 12×24 | 30 px | punto medio² |
| `esp32s3_hmi43v3` | 800×480 → 272×480¹ | 12×24 | 30 px | punto medio² |
| `esp32s3_zx3d50ce02s_usrc_4832` | 480×320 apaisado | 8×16 | 22 px | punto medio² |

¹ El cristal físico es 480×272 apaisado; la carcasa del mando CNC lo monta rotado 90°, por lo que
  el lienzo lógico LVGL/gfx es 272×480 vertical: la misma topología que la placa bzm.

² En lienzos apaisados anchos, los tres círculos de pistas de botón se agrupan alrededor del
  centro horizontal. Dividir `SCREEN_WIDTH / 3` situaría BTN_1 y BTN_3 en la columna equivocada
  (la central). Estas placas usan en su lugar el punto medio entre los centros de círculos
  adyacentes como límite de columna.

---

## Descripción general de la arquitectura

```mermaid
graph LR
    subgraph "Modelo de datos del menú"
        MIT["menu_item_t\nlabel · action · color"]
        ITEMS["menu_items[MENU_MAX_ITEMS]"]
        IDX["menu_selected\nmenu_count"]
        MIT --> ITEMS
        IDX --> ITEMS
    end

    subgraph "Navigation"
        MV["menu_move(direction)\n±1, envuelve"]
        MS["menu_select(index)\nborra el estado\nredibuja anterior+nuevo"]
        MV --> MS
    end

    subgraph "Redibujo completo"
        DM["draw_menu()"]
        DH["draw_header()"]
        DMI["draw_menu_item(i)"]
        DSD["draw_sd_indicators()"]
        DFZ["draw_footer_zone()"]
        DBH["draw_button_hints()"]
        DM --> DH
        DM --> DMI
        DM --> DSD
        DM --> DFZ
        DM --> DBH
    end

    subgraph "Status"
        SS["show_status(msg, color)"]
        CS["clear_status()"]
        SS --> DFZ
        CS --> DFZ
    end

    subgraph "Pistas de botones"
        DBA["draw_button_hint_at(cx,cy,btn,color)"]
        DBP["draw_button_hint_pressed(btn)"]
        DC["draw_circle()"]
        DUA["draw_up_arrow()"]
        DDA["draw_down_arrow()"]
        DCK["draw_check_mark()"]
        DBH --> DBA
        DBP --> DBA
        DBA --> DC
        DBA --> DUA
        DBA --> DDA
        DBA --> DCK
    end

    subgraph "Input (from factory_input_dispatch)"
        DB["dispatch_button(btn)"]
        DB --> MV
    end

    MS --> DMI
    ITEMS --> DM
    IDX --> MS
```

---

## Anatomía de la pantalla

Cada placa representa la misma estructura lógica de pantalla. Los valores de píxeles
siguientes usan el mando PiBot (240×320) como referencia; otras placas escalan
proporcionalmente.

```
┌──────────────────────────────────────┐  y=0
│  ╔══════════════════════════════════╗│  double-border outline
│  ║  Recovery v1.x.y (cyan)         ║│  y≈10–13  draw_header()
│  ╚══════════════════════════════════╝│
│  ─────────────────────────── (gray) │  y≈30–40  separator
│  Active: app0 (yellow)              │  y≈40–53  OTA label
│  SD: FW RES (green/cyan)            │  y≈61–81  SD indicators
│  ─────────────────────────── (gray) │  y≈78–104 separator
│                                     │
│ ┌ menu item 0 (highlight box) ──── ┐│  MENU_START_Y
│ │  Boot app0 ◀ selected (bright)  ││  MENU_ITEM_H per row
│ └────────────────────────────────── ┘│
│   SD -> app0 (green)                │  draw_menu_item()
│   SD -> app1 (green)                │
│   SD -> resources (cyan)            │
│                                     │
│  ─────────────────────────── (gray) │  STATUS_Y - 5
│  Power off to cancel (dark gray)    │  STATUS_Y  draw_footer_zone()
│  ─────────────────────────── (gray) │  BTN_HINT_BASE_Y - 1
│                                     │
│   ╭───╮      ╭───╮      ╭───╮      │  draw_button_hints()
│   │ ↑ │(blu) │ ↓ │(blu) │ ✓ │(grn) │  BTN_HINT_CY
│   ╰───╯      ╰───╯      ╰───╯      │
└──────────────────────────────────────┘  y=SCREEN_HEIGHT
```

---

## Estructuras de datos

### `menu_item_t`

Definida de forma idéntica en el `main.c` de cada placa:

```c
typedef struct {
    const char *label;    /* Display string (e.g. "Boot app0", "SD -> app0") */
    menu_action_t action; /* Which action execute_selected_action() will run  */
    uint16_t color;       /* RGB565 text color when the item is NOT selected  */
} menu_item_t;
```

### `menu_action_t` (enum)

```c
typedef enum {
    MENU_ACTION_BOOT_APP0,        /* esp_ota_set_boot_partition("app0") + restart  */
    MENU_ACTION_BOOT_APP1,        /* same for "app1" (only on 8 MB boards)          */
    MENU_ACTION_SD_UPDATE_APP0,   /* OTA flash esp3dfw.bin → app0                  */
    MENU_ACTION_SD_UPDATE_APP1,   /* OTA flash esp3dfw.bin → app1                  */
    MENU_ACTION_SD_UPDATE_RES,    /* Raw-write ui_resources.bin → ui_resources part */
} menu_action_t;
```

### Estado global del menú (estático del archivo)

| Variable | Tipo | Propósito |
|---|---|---|
| `menu_items[]` | `menu_item_t[MENU_MAX_ITEMS]` | Se rellena al inicio mediante `app_main` |
| `menu_count` | `int` | Número de entradas válidas (2–5 según las particiones / SD) |
| `menu_selected` | `int` | Índice del elemento resaltado actualmente |
| `last_status_msg[]` | `char[40]` | Cadena de estado persistente para `draw_footer_zone` |
| `last_status_color` | `uint16_t` | Color RGB565 emparejado con `last_status_msg` |

---

## Constantes de diseño (específicas de cada placa)

El `main.c` de cada placa define su propio bloque de constantes de diseño. Estas son las
únicas diferencias entre las implementaciones de las placas.

| Constante | Propósito | pibot (240 px) | bzm (320 px) | hmi/070c (272 px) | zx3d (480 px) |
|---|---|---|---|---|---|
| `MENU_START_Y` | Y del primer elemento del menú | 83 | 111 | 94 | 94 |
| `MENU_ITEM_H` | Alto de la fila (px) | 30 | 40 | 34 | 34 |
| `MENU_PAD_X` | Margen izquierdo/derecho | 15 | 20 | 20 | 20 |
| `FONT_WIDTH` | px por carácter | 8 | 11 | 12 | 8 |
| `FONT_HEIGHT` | px por línea | 16 | 21 | 24 | 16 |
| `BTN_CIRCLE_R` | Radio del icono circular | 20 | 27 | 30 | 22 |
| `BTN_HINT_H` | Alto total de la barra de pistas | 49 | 63 | 69 | 53 |
| `BTN_HINT_CX1/2/3` | Centros X de los iconos | ±75 respecto al centro | ±100 | ±100 | ±100 |

> `STATUS_Y = SCREEN_HEIGHT - <margin> - BTN_HINT_H`  
> `BTN_HINT_H = 2 * BTN_CIRCLE_R + 9` (separador + margen + diámetro + margen + borde)

### Paleta de colores (idéntica en todas las placas)

| Constante | Valor RGB565 | Uso |
|---|---|---|
| `MENU_HIGHLIGHT` | `RGB(0, 80, 160)` azul oscuro | Caja de fondo del elemento seleccionado |
| `MENU_HIGHLIGHT_TXT` | `RGB(80, 160, 255)` azul brillante | Texto de la etiqueta del elemento seleccionado |
| `BTN_NAV_COLOR` | `RGB(100, 160, 255)` azul | Círculos de pista de los botones Arriba / Abajo |
| `BTN_OK_COLOR` | `RGB(100, 220, 100)` verde | Círculo de pista del botón OK / Seleccionar |
| `BTN_PRESSED_COLOR` | `RGB(180, 80, 220)` violeta | Retroalimentación visual de la pulsación táctil |

---

## Referencia de funciones

### Navegación

#### `menu_select(int index)`

Establece `menu_selected` en `index`, borra cualquier mensaje de estado pendiente y realiza un
**redibujado parcial** — solo se vuelven a pintar las filas seleccionadas anteriormente y la
nueva fila seleccionada. Esto evita un refresco de pantalla completa en cada pulsación de tecla.

```
menu_select(index)
  ├── clear_status()        if a status message is pending
  ├── draw_menu_item(old)   repaint the deselected row
  └── draw_menu_item(new)   repaint the newly selected row
```

#### `menu_move(int direction)`

Mueve la selección `+1` (abajo) o `-1` (arriba) con salto circular en los límites de la lista.

```c
target = menu_selected + direction;
if (target < 0)             target = menu_count - 1;   /* wrap to bottom */
if (target >= menu_count)   target = 0;                /* wrap to top    */
menu_select(target);
```

---

### Renderizado

#### `draw_menu()`

Repintado de pantalla completa. Se llama al inicio, después de una operación de grabación fallida y dentro
del sistema de instantáneas al capturar una captura de pantalla en bruto.

```
draw_menu()
  ├── draw_header()              clear + title + top separator
  ├── gfx_draw_string(…)        "Active: <ota_label>" in yellow
  ├── draw_sd_indicators()      "SD: FW RES" availability badges
  ├── gfx_hline(…)              section separator
  ├── draw_menu_item(0..N-1)    all visible items
  ├── gfx_hline(…)              footer separator
  ├── draw_footer_zone()        status message or "Power off to cancel"
  └── draw_button_hints()       virtual button icon bar
```

#### `draw_header()`

1. `gfx_clear(COLOR_BLACK)` — borrado de pantalla completa
2. Dos llamadas a `gfx_rect()` — contorno decorativo de doble borde blanco
3. `gfx_draw_string()` — "Recovery `VERSION_BOOTLOADER`" centrado en cian
4. `gfx_hline()` — separador horizontal gris debajo del título

#### `draw_menu_item(int index)`

Repinta una sola fila. El elemento seleccionado recibe un cuadro de resaltado
de doble borde (`MENU_HIGHLIGHT`) y texto brillante (`MENU_HIGHLIGHT_TXT`); los elementos
no seleccionados usan el campo `.color` propio del elemento.

```
draw_menu_item(index)
  ├── gfx_fill_rect(…)     clear the row background
  ├── if selected:
  │   ├── gfx_rect(…)      outer highlight border (MENU_HIGHLIGHT)
  │   └── gfx_rect(…)      inner highlight border, 1 px inset
  └── gfx_draw_string(…)   label text (MENU_HIGHLIGHT_TXT or item.color)
```

#### `draw_sd_indicators()`

Lee las banderas `sd_has_fw` y `sd_has_res` estáticas del archivo (definidas por `probe_sd_files()`
en [`factory_app_core_factory_update_actions.md`](factory_update_actions_dispatch.md))
y dibuja las etiquetas "FW" (verde) y/o "RES" (cian) alineadas a la derecha dentro de la zona de cabecera.

#### `draw_footer_zone()`

Dibuja, según el caso:
- El `last_status_msg` actual en `last_status_color` cuando hay un estado definido, o
- La pista atenuada predeterminada "Power off to cancel" cuando no hay ningún estado activo.

Esta función es llamada tanto por `show_status()` / `clear_status()` para las actualizaciones inmediatas
**como** por `draw_menu()` durante los redibujados completos, de modo que la línea de estado es siempre coherente.

### Gestión de estados

#### `show_status(const char *msg, uint16_t color)`

Guarda `msg` y `color` en los búferes estáticos del archivo y a continuación llama
inmediatamente a `draw_footer_zone()`. Las acciones de actualización lo usan para
informar del progreso o de los errores sin provocar un redibujado completo de la
pantalla.

#### `clear_status()`

Pone a cero `last_status_msg[0]` y vuelve a pintar la zona del pie. Se llama
automáticamente desde `menu_select()` siempre que el usuario mueve el cursor después
de que haya aparecido un mensaje de error.

---

### Dibujo de las indicaciones de botones

La barra de indicaciones de botones es la franja inferior de la pantalla. Siempre
muestra tres iconos circulares: **↑** (BTN_1, azul), **↓** (BTN_2, azul), **✓**
(BTN_3, verde).

#### `draw_button_hints()`

Dibuja la línea separadora en `BTN_HINT_BASE_Y` y después llama a
`draw_button_hint_at()` para cada una de las tres posiciones fijas (`BTN_HINT_CX1`,
`BTN_HINT_CX2`, `BTN_HINT_CX3`).

#### `draw_button_hint_at(int cx, int cy, button_id_t btn, uint16_t color)`

Renderiza un icono completo:
1. Dos círculos concéntricos en los radios R y R-1 — contorno de doble trazo
2. Redirige a `draw_up_arrow`, `draw_down_arrow` o `draw_check_mark`

Todas las primitivas de los iconos usan llamadas a `gfx_hline()` con coordenadas
exactas al píxel escaladas al `BTN_CIRCLE_R` de la placa. Las tablas de coordenadas se
ajustan manualmente para cada variante de placa (diferentes factores de escala respecto
a la referencia pibot r=20).

#### `draw_button_hint_pressed(button_id_t btn)`

Cambia el color de una única indicación a `BTN_PRESSED_COLOR` (violeta)
inmediatamente en cuanto se toca la pantalla. Quien llama restaura los colores
normales con `draw_button_hints()` tras una breve pausa:

```
touch press detected
  ├── draw_button_hint_pressed(vbtn)   violet flash (instant)
  ├── buzzer_beep_short()              audible click
  ├── vTaskDelay(80 ms)               hold feedback visible
  ├── draw_button_hints()             restore blue/green colors
  └── dispatch_button(vbtn)           execute the action
```

### Primitivas de iconos

Las tres funciones de icono aceptan `(cx, cy)` como el **centro** del círculo
que las contiene.

#### `draw_up_arrow(int cx, int cy, uint16_t color)`

Flecha hacia arriba dibujada píxel a píxel: una cabeza de flecha de 7 filas
(se ensancha desde la punta) sobre un tallo de 10 filas. Las coordenadas se
escalan respecto a la referencia pibot r=20 mediante ×4/3 (bzm) o ×1.5
(hmi / 070c).

#### `draw_down_arrow(int cx, int cy, uint16_t color)`

Espejo de la flecha hacia arriba: tallo de 10 filas arriba + cabeza de flecha
de 7 filas que se estrecha hasta la punta.

#### `draw_check_mark(int cx, int cy, uint16_t color)`

Una marca de verificación de dos brazos (✓): un brazo izquierdo corto que baja
hacia la derecha hasta un vértice, más un brazo derecho largo que sube hacia la
derecha. Se representa con líneas de barrido horizontales de 3–4 px de grosor
más una fila de unión en el vértice para lograr continuidad visual.

#### `draw_circle(int cx, int cy, int r, uint16_t color)`

Algoritmo estándar de círculo por punto medio: dibuja líneas de barrido de un
píxel aprovechando la simetría octante de 8 vías. Se llama dos veces por
indicador de botón (radio R y R-1) para producir un contorno de dos píxeles de
ancho.

---

## Detección de toques

`touch_hint_hit_test(int x, int y)` (definida en
[`factory_app_core_factory_input_dispatch.md`](factory_menu_system.md))
convierte una coordenada de toque sin procesar en un `button_id_t`. Devuelve
`BTN_NONE` para cualquier toque por encima de `BTN_HINT_BASE_Y`.

Se utilizan dos estrategias de límite de columna según la geometría del lienzo:

### Estrategia de tercios de pantalla (placas en orientación vertical: pibot, bzm)

```c
int col_w = SCREEN_WIDTH / 3;
if (x < col_w)       return BTN_1;
if (x < 2 * col_w)   return BTN_2;
return BTN_3;
```

Funciona correctamente cuando los iconos están distribuidos de forma uniforme a lo ancho de toda la pantalla.

### Estrategia del punto medio (placas apaisadas anchas: hmi, 070c, zx3d)

```c
int b12 = (BTN_HINT_CX1 + BTN_HINT_CX2) / 2;
int b23 = (BTN_HINT_CX2 + BTN_HINT_CX3) / 2;
if (x < b12)   return BTN_1;
if (x < b23)   return BTN_2;
return BTN_3;
```

Necesario porque en lienzos de 480–800 px de ancho, los tres iconos se agrupan cerca
del centro horizontal (±100 px). Una división en tercios de la pantalla asignaría BTN_1 y BTN_3
a la banda central estrecha.

---

## Flujo de datos: bucle principal de eventos

```mermaid
sequenceDiagram
    participant Main as bucle app_main
    participant ENC as encoder_read()
    participant BTN as button_wait_press()
    participant TCH as touch_read()
    participant MENU as Sistema de menús
    participant ACT as factory_update_actions

    Main->>ENC: sondeo (no bloqueante)
    alt Rotación horaria
        ENC-->>Main: +1
        Main->>MENU: menu_move(-1)  [arriba]
    else Rotación antihoraria
        ENC-->>Main: -1
        Main->>MENU: menu_move(+1)  [abajo]
    end

    Main->>BTN: button_wait_press(100 ms timeout)
    alt botón físico pulsado
        BTN-->>Main: BTN_1 / BTN_2 / BTN_3
        Main->>MENU: dispatch_button(btn)
    end

    Main->>TCH: touch_read() (no bloqueante)
    alt nuevo evento de pulsación táctil
        TCH-->>Main: touch_point_t {x, y, pressed=true}
        Main->>MENU: touch_hint_hit_test(x, y)
        alt toque dentro de la barra de botones
            MENU-->>Main: BTN_1 / BTN_2 / BTN_3
            Main->>MENU: draw_button_hint_pressed()
            Main->>Main: vTaskDelay(80 ms)
            Main->>MENU: draw_button_hints()
            Main->>MENU: dispatch_button(vbtn)
        end
    end

    MENU->>ACT: execute_selected_action()
    ACT-->>MENU: show_status() or draw_menu()
```

---

## Diagrama de interacción de componentes

```mermaid
graph LR
    subgraph "factory_menu_system"
        MENU["draw_menu()\ndraw_menu_item()\nmenu_move()\nmenu_select()\nshow_status()\nclear_status()"]
        BTNH["draw_button_hints()\ndraw_button_hint_at()\ndraw_button_hint_pressed()"]
        ICONS["draw_up_arrow()\ndraw_down_arrow()\ndraw_check_mark()\ndraw_circle()"]
        BTNH --> ICONS
    end

    subgraph "factory_graphics"
        GFX["gfx_clear()\ngfx_draw_string()\ngfx_fill_rect()\ngfx_rect()\ngfx_hline()"]
    end

    subgraph "factory_input_dispatch"
        DISP["dispatch_button()\ntouch_hint_hit_test()"]
    end

    subgraph "factory_update_actions"
        UPD["execute_selected_action()\naction_boot_partition()\naction_sd_update()\naction_sd_update_res()\nprobe_sd_files()"]
    end

    subgraph "factory_visual_feedback"
        VFB["draw_flashing_screen()\ndraw_progress()\ndraw_result()"]
    end

    subgraph "factory_snapshot"
        SNAP["snapshot_take()\nsnapshot_check()"]
    end

    MENU -- primitivas gfx_* --> GFX
    BTNH -- gfx_hline --> GFX
    ICONS -- gfx_hline --> GFX
    DISP -- "menu_move()\nexecute_selected_action()" --> MENU
    UPD -- "show_status()\ndraw_menu() en caso de error" --> MENU
    UPD -- "indicadores sd_has_fw / sd_has_res" --> MENU
    SNAP -- "draw_menu() dentro de snapshot_take()" --> MENU
    UPD --> VFB
```

---

## Secuencia de inicio: construcción del menú

`app_main()` (consulte [`factory_app_core_factory_app_entry.md`](factory_app_core_factory_app_entry.md))
inicializa el hardware y después construye el menú de forma dinámica en función de las particiones disponibles:

```mermaid
flowchart TD
    A["restore_otadata_from_backup()"]
    B["hardware init\n(display · buttons · encoder · touch · buzzer)"]
    C{"app1 partition\npresent?"}
    D["menu_items:\n+ Boot app0 (white)"]
    E["+ Arranque app1 (blanco)"]
    F["+ SD → app1 (verde)"]
    G["+ SD → app0 (verde)"]
    H["+ SD → resources (cyan)\nalways last"]
    I["probe_sd_files()\nsets sd_has_fw / sd_has_res"]
    J["draw_menu()  ← renderizado completo inicial"]
    K["entrar en el bucle principal de sondeo"]

    A --> B --> C
    C -- sí --> D --> E --> G --> F --> H --> I --> J --> K
    C -- no  --> D --> G --> H --> I --> J --> K
```

Los colores de los elementos del menú comunican de un vistazo el nivel de riesgo de cada acción:

| Color | Significado |
|---|---|
| **Blanco** | Partición de arranque — seguro, sin escritura en flash |
| **Verde** | Grabar firmware desde SD — sustituye la partición de la app |
| **Cian** | Grabar recursos desde SD — sustituye la partición `ui_resources` |

---

## Integración de instantánea

Cuando `ENABLE_SNAPSHOT` está compilado, `snapshot_take()` (véase
[`factory_app_core_factory_snapshot.md`](factory_sdcard.md))
provoca un redibujado de pantalla completa mediante `draw_menu()` o el par de pantallas de grabación.
Como todo el dibujo utiliza las mismas primitivas `gfx_*`, el archivo de instantánea captura
exactamente lo que hay en pantalla, incluido el resaltado de la selección actual y el mensaje de estado.

```mermaid
sequenceDiagram
    participant GPIO as GPIO0 (botón BOOT)
    participant SNAP as factory_snapshot
    participant MENU as Sistema de menús
    participant GFX as factory_graphics
    participant LCD as panel LCD
    participant FILE as sdcard snap.raw

    GPIO->>SNAP: nivel lógico bajo (antirrebote de 50 ms)
    SNAP->>GFX: gfx_snapshot_begin(filepath)
    Note over GFX: Abre FILE e intercepta todas las llamadas a gfx_*
    SNAP->>MENU: draw_menu()
    MENU->>GFX: gfx_clear / gfx_draw_string / gfx_hline
    GFX->>FILE: escribe píxeles RGB565 en bruto
    GFX->>LCD: envía al panel (ruta de visualización normal)
    SNAP->>GFX: gfx_snapshot_end()
    Note over GFX: Cierra FILE y restaura el modo normal
```

La herramienta `snap2png.py` de `Factory/tools/raw2png/` de cada placa convierte los
archivos `.raw` en PNG visibles.

---

## Manejo de errores y recuperación

| Escenario | Respuesta del sistema de menús |
|---|---|
| La acción de actualización llama a `show_status("…", COLOR_RED)` | El pie se redibuja en rojo; el siguiente movimiento del cursor lo borra automáticamente mediante `clear_status()` |
| La acción de grabación falla | Redibujo completo de `draw_menu()` + `show_status("FAILED! …", COLOR_RED)` |
| La inicialización de la pantalla falla en `app_main` | `abort()` — el menú nunca llega a iniciarse |
| No hay SD en el arranque | `probe_sd_files()` deja `sd_has_fw/res = false`; la fila de SD no muestra nada |
| Se retira la SD después del arranque | La acción de actualización informa de `"No SD card!"` mediante `show_status()` |
| No se encuentra la partición de destino | La acción de actualización informa de `"Partition not found!"` mediante `show_status()` |

La línea de estado del pie es el único canal de respuesta entre las acciones de
actualización y el menú. Cada ruta de fallo acaba llamando a `draw_menu()` para
restaurar un estado limpio e interactivo, listo para la siguiente acción del usuario.

---

## Decisiones de diseño clave

1. **Sin LVGL / sin tareas de RTOS** — La aplicación de fábrica es una herramienta
   de recuperación privilegiada que debe funcionar incluso cuando el firmware
   principal está dañado. Utiliza la capa `gfx_*` directamente y ejecuta todo en una
   única tarea de FreeRTOS.

2. **Redibujos parciales en la navegación** — `menu_select()` redibuja solo las dos
   filas afectadas. El `draw_menu()` completo se reserva para la inicialización, la
   recuperación tras una acción y la captura de instantáneas, lo que mantiene la
   interfaz receptiva en paneles SPI lentos.

3. **Ruta de entrada unificada** — `dispatch_button()` acepta tanto IDs de botones
   físicos como IDs de botones virtuales resueltos por `touch_hint_hit_test()`. La
   respuesta es idéntica independientemente del origen de la entrada (tecla física,
   codificador o táctil).

4. **Portabilidad entre placas mediante constantes, no mediante `#ifdef`s** — Toda la
   lógica del menú se duplica por placa y solo difiere el bloque de constantes de
   diseño. Esto hace que los problemas de diseño propios de cada placa sean fáciles
   de localizar y evita una compilación condicional compleja dentro de las funciones
   de dibujo.

5. **Zonas táctiles más grandes que los círculos dibujados** — `touch_hint_hit_test()`
   cubre toda la altura de la barra de pistas y una banda horizontal amplia alrededor
   de cada icono, lo que facilita tocarlos en pantallas táctiles pequeñas sin
   necesidad de una puntería precisa.

6. **Persistencia del estado entre redibujos parciales** — `last_status_msg[]` y
   `last_status_color` son estáticos de archivo. `draw_footer_zone()` siempre lee de
   ellos, por lo que la línea de estado sobrevive a los redibujos parciales de
   `draw_menu_item()` y se reproduce correctamente dentro de `snapshot_take()`.
