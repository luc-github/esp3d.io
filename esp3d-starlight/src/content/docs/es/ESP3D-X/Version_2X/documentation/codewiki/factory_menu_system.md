---
title: "Sistema del menú de fábrica"
---

# Sistema del menú de fábrica

El módulo `factory_menu_system` implementa el menú interactivo de recuperación que muestra la aplicación de fábrica cuando una placa entra en modo de recuperación. Es una **interfaz ligera y sin LVGL** construida directamente sobre la capa de dibujo primitivo `gfx`, deliberadamente mínima para que se ejecute en el entorno de memoria restringido de la partición de fábrica, que no tiene LVGL, no tiene la sobrecarga del planificador FreeRTOS del firmware principal y debe arrancar de forma fiable incluso cuando el firmware principal está dañado.

El módulo se encarga de representar una lista desplazable de acciones de recuperación, de aceptar la entrada de navegación desde botones físicos, codificador rotatorio o pantalla táctil, y de encaminar la selección confirmada a la capa de acciones de actualización.

> **Contexto**: Este módulo se encuentra dentro del subárbol `factory_core` / `factory_app_core` de [Aplicación de fábrica y bootloader](factory_app_entry.md). Los eventos de entrada se unifican en [factory_input_dispatch](factory_input_dispatch.md), la retroalimentación visual del progreso durante la grabación la gestiona [factory_visual_feedback](factory_visual_feedback.md), y las acciones desencadenadas por las selecciones del menú se implementan en [factory_update_actions](factory_update_actions.md).

---

## Descripción general de la arquitectura

```mermaid
graph TD
    APP["app_main()\nfactory_app_entry"] -->|inicializa el hardware y luego llama a| MENU_INIT["Construir menu_items[]\nprobe_sd_files()"]
    MENU_INIT --> DRAW["draw_menu()"]
    DRAW --> HEADER["draw_header()"]
    DRAW --> ITEMS["draw_menu_item() × N"]
    DRAW --> FOOTER["draw_footer_zone()"]
    DRAW --> HINTS["draw_button_hints()"]

    LOOP["Bucle principal de eventos"] -->|delta del codificador| MOVE["menu_move(±1)"]
    LOOP -->|pulsación de botón| DISPATCH["dispatch_button()\n[factory_input_dispatch]"]
    LOOP -->|toque en la pantalla| HIT["touch_hint_hit_test()"] --> DISPATCH

    DISPATCH -->|BTN_1| MOVE
    DISPATCH -->|BTN_2| MOVE2["menu_move(+1)"]
    DISPATCH -->|BTN_3| EXEC["execute_selected_action()\n[factory_update_actions]"]

    MOVE --> SELECT["menu_select(index)"]
    SELECT -->|redibujar elemento antiguo + nuevo| ITEMS

    style APP fill:#2d4a6b,color:#fff
    style LOOP fill:#2d4a6b,color:#fff
    style EXEC fill:#5a3a6b,color:#fff
```

---

## Referencia de componentes

### Estructura de datos — `menu_item_t`

```c
typedef struct {
    const char    *label;   /* Display text (e.g. "Boot app0", "SD -> app0") */
    menu_action_t  action;  /* Enum: which operation to perform on confirm    */
    uint16_t       color;   /* RGB565 foreground color when NOT selected      */
} menu_item_t;
```

Los cinco valores posibles de `menu_action_t` y los elementos que generan en tiempo de ejecución:

| `menu_action_t`              | Etiqueta (ejemplo)    | Color predeterminado | Condición          |
|------------------------------|-----------------------|----------------------|--------------------|
| `MENU_ACTION_BOOT_APP0`      | `"Boot app0"`         | WHITE                | siempre            |
| `MENU_ACTION_BOOT_APP1`      | `"Boot app1"`         | WHITE                | `has_app1 == true` |
| `MENU_ACTION_SD_UPDATE_APP0` | `"SD -> app0"`        | GREEN                | siempre            |
| `MENU_ACTION_SD_UPDATE_APP1` | `"SD -> app1"`        | GREEN                | `has_app1 == true` |
| `MENU_ACTION_SD_UPDATE_RES`  | `"SD -> resources"`   | CYAN                 | siempre            |

Máximo 8 elementos (`MENU_MAX_ITEMS`). Los elementos se crean una sola vez al inicio en `app_main` a partir de la detección de particiones y permanecen estáticos durante toda la sesión.

---

### Estado del menú

```c
static menu_item_t menu_items[MENU_MAX_ITEMS]; /* item array           */
static int menu_count    = 0;                  /* populated item count  */
static int menu_selected = 0;                  /* 0-based cursor index  */
```

Los tres son estáticos de nivel de módulo: no hay asignación en el heap. Esto es intencional: la aplicación de fábrica está pensada para el peor caso de heap fragmentado (consulte [esp32_memory_constraints](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)).

---

### Funciones de navegación

#### `menu_move(int direction)`

Mueve el cursor `direction` pasos (normalmente ±1) con **retorno circular**:

```
new_index = (menu_selected + direction + menu_count) % menu_count
```

A continuación delega en `menu_select()`.

**Se llama desde**: eventos delta del codificador (`enc > 0` → `menu_move(-1)` para CW=arriba, `enc < 0` → `menu_move(+1)` para CCW=abajo) y `dispatch_button(BTN_1 / BTN_2)`.

#### `menu_select(int index)`

Establece `menu_selected = index` y después:

1. Llama a `clear_status()` si hay un mensaje de estado visible en ese momento (evita que mensajes obsoletos confundan al usuario tras la navegación).
2. Vuelve a dibujar el elemento **anterior** (elimina el resaltado).
3. Vuelve a dibujar el elemento **nuevo** (con resaltado).

Esta estrategia de redibujado parcial evita un redibujado de pantalla completa en cada pulsación, lo cual es importante porque `gfx_flush()` es una transferencia síncrona SPI / I80 / RGB.

---

### Funciones de renderizado

```mermaid
graph LR
    DM["draw_menu()"] --> DH["draw_header()\n- título, versión, borde"]
    DM --> DI["Etiqueta de partición activa\ndraw_sd_indicators()"]
    DM --> DItemLoop["draw_menu_item(i)\nfor i in 0..menu_count"]
    DM --> DFZ["draw_footer_zone()\n- estado o texto predeterminado"]
    DM --> DBH["draw_button_hints()\n- separador + 3 iconos"]

    DBH --> DBA1["draw_button_hint_at(CX1, BTN_1)\n↑ flecha, azul"]
    DBH --> DBA2["draw_button_hint_at(CX2, BTN_2)\n↓ flecha, azul"]
    DBH --> DBA3["draw_button_hint_at(CX3, BTN_3)\n✓ marca de verificación, verde"]

    DBA1 --> DC["draw_circle(cx, cy, r)\n- algoritmo del punto medio"]
    DBA1 --> DAU["draw_up_arrow(cx, cy)"]
    DBA2 --> DC
    DBA2 --> DAD["draw_down_arrow(cx, cy)"]
    DBA3 --> DC
    DBA3 --> DCK["draw_check_mark(cx, cy)"]
```

#### `draw_header()`

Limpia la pantalla a negro, dibuja un borde blanco de dos píxeles alrededor de todo el lienzo y después centra el título `"Recovery <VERSION>"` en cian, seguido de una línea separadora horizontal gris.

#### `draw_menu_item(int index)`

Dibuja una única fila de la lista en `y = MENU_START_Y + index * MENU_ITEM_H`. Para el elemento seleccionado, primero se dibuja un **recuadro de resaltado de doble borde** (`MENU_HIGHLIGHT` = azul oscuro) y después se muestra la etiqueta en `MENU_HIGHLIGHT_TXT` (azul brillante). Los elementos no seleccionados usan `menu_items[index].color`.

#### `draw_footer_zone()`

Muestra la banda de estado/pie por encima de la barra de indicaciones de botones. Muestra `last_status_msg` si está definido (en `last_status_color`) o, si no, el texto de reserva gris tenue `"Power off to cancel"`.

#### `show_status(const char *msg, uint16_t color)` / `clear_status()`

Actualizan `last_status_msg` y `last_status_color` y después llaman a `draw_footer_zone()` directamente. `clear_status()` pone a cero el búfer de mensajes y vuelve a dibujar el pie con el texto predeterminado.

---

### Barra de indicaciones de botones

La franja inferior de la pantalla muestra tres iconos circulares táctiles que actúan como botones virtuales para las placas sin controles físicos.

```
┌──────────────────────────────────────────────────┐
│  ── gray separator line ──────────────────────── │
│                                                  │
│      ○         ○         ○                       │
│      ↑         ↓         ✓                       │
│   (blue)    (blue)    (green)                    │
│   BTN_1    BTN_2     BTN_3                       │
└──────────────────────────────────────────────────┘
```

**Constantes de geometría** (específicas de cada placa, ver [Adaptación del diseño por placa](#adaptación-del-diseño-por-placa)):

| Constante          | Rol                                              |
|--------------------|--------------------------------------------------|
| `BTN_CIRCLE_R`     | Radio del círculo en px                          |
| `BTN_HINT_H`       | Altura total de la barra de indicación (2·R + 9 px de relleno) |
| `BTN_HINT_BASE_Y`  | Coordenada Y donde comienza la barra de indicación |
| `BTN_HINT_CY`      | Centro Y de los tres círculos                    |
| `BTN_HINT_CX1/2/3` | Centros X de los tres círculos                   |

#### `draw_button_hint_at(cx, cy, btn, color)`

Dibuja dos contornos de círculo concéntricos (radio `R` y `R-1`, para obtener un anillo de 2 px de grosor) mediante el algoritmo del punto medio de Bresenham y, a continuación, superpone el icono correspondiente — `draw_up_arrow()`, `draw_down_arrow()` o `draw_check_mark()` — con llamadas de barrido horizontal a la capa `gfx`.

#### `draw_button_hint_pressed(btn)`

Vuelve a dibujar el icono de un único botón en `BTN_PRESSED_COLOR` (violeta) para ofrecer una respuesta visual inmediata de pulsación. Quien llama restaura los colores normales llamando a `draw_button_hints()` poco después.

---

### Detección de pulsación táctil — `touch_hint_hit_test(x, y)`

Devuelve `BTN_NONE` si `y < BTN_HINT_BASE_Y` (la pulsación se produce en el área del menú, no en la barra de botones).

Para las pulsaciones en la barra de botones, la función determina cuál de los tres botones virtuales se ha pulsado. **Se utilizan dos estrategias** en función del formato de la pantalla:

**Pantallas en modo vertical** (lienzos estrechos, p. ej. 240×320, 320×480):

Los tres iconos se distribuyen de forma uniforme a lo ancho de toda la pantalla, por lo que la pantalla se divide en tres partes iguales:

```
x < SCREEN_WIDTH / 3             → BTN_1
SCREEN_WIDTH/3 ≤ x < 2W/3       → BTN_2
x ≥ 2W/3                          → BTN_3
```

**Pantallas anchas o rotadas en horizontal** (p. ej., un panel de 800×480 rotado a un lienzo lógico de 480×800):

Los iconos se agrupan alrededor del centro horizontal (`BTN_HINT_CX1/2/3` se sitúan todos cerca de `SCREEN_WIDTH/2`), por lo que dividir por tercios asignaría los botones exteriores a la columna central. En cambio, los límites de columna utilizan los puntos medios entre los centros de los iconos adyacentes:

```
boundary_1_2 = (BTN_HINT_CX1 + BTN_HINT_CX2) / 2
boundary_2_3 = (BTN_HINT_CX2 + BTN_HINT_CX3) / 2

x < boundary_1_2                  → BTN_1
boundary_1_2 ≤ x < boundary_2_3  → BTN_2
x ≥ boundary_2_3                  → BTN_3
```

Esto ofrece áreas de pulsación amplias y sin solapamientos, sin asignar incorrectamente los iconos en lienzos anchos.

---

## Flujo de datos y control

```mermaid
sequenceDiagram
    participant EL as Bucle principal
    participant Enc as Codificador
    participant Btn as Botones
    participant Tch as Táctil
    participant Menu as Sistema de menús
    participant GFX as Capa GFX

    EL->>Enc: encoder_read()
    Enc-->>EL: delta
    alt delta != 0
        EL->>Menu: menu_move(dir)
        Menu->>Menu: menu_select(new_idx)
        Menu->>GFX: draw_menu_item(old)
        Menu->>GFX: draw_menu_item(new)
    end

    EL->>Btn: button_wait_press(100 ms)
    Btn-->>EL: button_id_t
    EL->>Menu: dispatch_button(btn)
    alt BTN_1 o BTN_2
        Menu->>Menu: menu_move(dir)
    else BTN_3
        Menu->>Menu: execute_selected_action()
    end

    EL->>Tch: touch_read()
    Tch-->>EL: touch_point_t
    alt touch.pressed and not was_pressed
        EL->>Menu: touch_hint_hit_test(x, y)
        Menu-->>EL: button_id_t virtual
        EL->>GFX: draw_button_hint_pressed(vbtn)
        EL->>EL: buzzer_beep_short() y luego un retardo de 80 ms
        EL->>GFX: draw_button_hints()
        EL->>Menu: dispatch_button(vbtn)
    end
```

---

## Adaptación del diseño por placa

Todas las constantes de diseño son literales `#define` locales del `Factory/main/main.c` de cada placa. Están dimensionadas para ajustarse al lienzo lógico de la pantalla concreta. La tabla siguiente muestra la escala de referencia para cada grupo de placas:

| Placa(s)                                                                                                        | Lienzo lógico | `FONT_W×H` | `MENU_ITEM_H` | `BTN_CIRCLE_R` | Estrategia de detección de pulsación |
|------------------------------------------------------------------------------------------------------------------|----------------|------------|---------------|----------------|-------------------|
| `esp32_2432s028r`                                                                                                | 240×320        | 8×16       | 30            | 20             | tercios            |
| `esp32_3248s035c`, `esp32_3248s035r`, `bzm_tft35_gt911`                                                         | 320×480        | 11×21      | 40            | 27             | tercios            |
| `esp32s3_4827s043c`                                                                                              | 272×480 ¹      | 8×16       | 34            | 22             | tercios            |
| `esp32s3_8048s043c`, `esp32s3_8048s050c`, `esp32s3_8048s070c`, `esp32s3_8048_touch_lcd_7`, `hmi43v3`, `zx3d50ce02s_usrc_4832`, `pibot_pendant_v1_0` | 480×800 ²      | 12×24      | 34            | 30             | punto medio          |

> ¹ El cristal físico es de 480×272 en horizontal; la carcasa del mando lo monta rotado 90°, por lo que el lienzo lógico es de 272×480 en vertical.  
> ² El ancho exacto varía según el panel (480 u 800), pero el dimensionado de la fuente y de los círculos es común a todo este grupo.

Las coordenadas Y de `MENU_START_Y` (borde superior del primer elemento), `STATUS_Y` (borde superior de la banda de pie) y de la línea separadora siguen el mismo criterio de escalado, de modo que todas las zonas permanecen proporcionalmente idénticas independientemente del tamaño de la pantalla.

Para más detalles sobre los controladores de pantalla y la semántica de orientación/rotación, consulte [display_drivers](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md).

---

## Diseño de la pantalla (esquemático)

```
┌──────────────────────────────────────┐  ← double-pixel white border
│  Recovery v1.x.x                     │  ← draw_header() — title in CYAN
│ ────────────────────────────────── │  ← gray separator
│  Active: app0                        │  ← active OTA label in YELLOW
│  SD: FW RES                          │  ← draw_sd_indicators() in GREEN/CYAN
│ ────────────────────────────────── │  ← gray separator
│  ▌Boot app0                ▌         │  ← selected — highlight box + bright text
│   Boot app1                          │  ← unselected — COLOR_WHITE
│   SD -> app0                         │  ← COLOR_GREEN
│   SD -> app1                         │  ← COLOR_GREEN (if has_app1)
│   SD -> resources                    │  ← COLOR_CYAN
│                                      │
│ ────────────────────────────────── │  ← gray separator
│  Power off to cancel                 │  ← draw_footer_zone() — dim gray default
│ ────────────────────────────────── │  ← BTN_HINT_BASE_Y separator
│      ○         ○         ○           │
│      ↑         ↓         ✓           │
└──────────────────────────────────────┘
```

## Paleta de colores

| Token                | RGB aproximado               | Uso                                    |
|----------------------|------------------------------|----------------------------------------|
| `MENU_HIGHLIGHT`     | `GFX_RGB565(0,80,160)`        | Caja de fondo del elemento seleccionado |
| `MENU_HIGHLIGHT_TXT` | `GFX_RGB565(80,160,255)`      | Texto del elemento seleccionado         |
| `BTN_NAV_COLOR`      | `GFX_RGB565(100,160,255)`     | Círculos de los botones Arriba/Abajo (azul) |
| `BTN_OK_COLOR`       | `GFX_RGB565(100,220,100)`     | Círculo del botón OK (verde)             |
| `BTN_PRESSED_COLOR`  | `GFX_RGB565(180,80,220)`      | Cualquier botón durante la pulsación (violeta) |
| `COLOR_CYAN`         | sistema                        | Título, marcador de recursos disponibles "SD:" |
| `COLOR_GREEN`        | sistema                        | Elementos de actualización de firmware SD, éxito |
| `COLOR_RED`          | sistema                        | Mensajes de estado de error              |
| `COLOR_YELLOW`       | sistema                        | Etiqueta de información de la partición activa |
| `COLOR_DARKGRAY`     | sistema                        | Etiqueta de prefijo SD, texto de pie de página predeterminado |

---

## Dependencias

```mermaid
graph LR
    FMS["factory_menu_system"] --> GFX["factory_graphics\n(gfx.c)"]
    FMS --> FID["factory_input_dispatch\n(dispatch_button,\ntouch_hint_hit_test)"]
    FMS --> FVF["factory_visual_feedback\n(draw_flashing_screen,\ndraw_progress, draw_result)"]
    FMS --> FUA["factory_update_actions\n(execute_selected_action)"]
    FMS --> FSD["factory_sdcard\n(probe_sd_files)"]

    FAE["factory_app_entry\n(app_main)"] --> FMS

    GFX --> LCD["factory_lcd_drivers\n(inicialización LCD de la placa)"]
    FID --> FBTN["factory_buttons"]
    FID --> FTCH["factory_touch"]
    FID --> FENC["factory_encoder"]
    FID --> FBUZ["factory_buzzer"]
```

| Dependencia                                        | Qué se usa de él                                                              |
|-----------------------------------------------------|--------------------------------------------------------------------------------|
| [factory_graphics](factory_graphics.md)             | Toda la salida de píxeles: `gfx_clear`, `gfx_rect`, `gfx_fill_rect`, `gfx_hline`, `gfx_draw_string` |
| [factory_input_dispatch](factory_input_dispatch.md) | `dispatch_button()`, encaminamiento unificado desde BTN físico / codificador / táctil |
| [factory_visual_feedback](factory_visual_feedback.md)| `draw_flashing_screen()`, `draw_progress()`, `draw_result()` durante la grabación OTA |
| [factory_update_actions](factory_update_actions.md) | `execute_selected_action()`, `probe_sd_files()`, `boot_partition()`            |
| [factory_sdcard](factory_sdcard.md)                 | `sdcard_mount()` / `sdcard_unmount()` llamados por `probe_sd_files()`          |
| [factory_buttons](factory_buttons.md)               | `button_wait_press()` — sondeo del botón físico                                |
| [factory_touch](factory_touch.md)                   | `touch_read()` — sondeo del punto táctil sin procesar                          |
| [factory_encoder](factory_encoder.md)               | `encoder_read()` — delta del codificador rotatorio                             |
| [factory_buzzer](factory_buzzer.md)                 | `buzzer_beep_short()` — retroalimentación táctil al pulsar un botón virtual    |

---

## Integración en la aplicación de fábrica

El sistema de menú de fábrica se inicializa y se controla directamente desde `app_main()` en [factory_app_entry](factory_app_entry.md):

```mermaid
flowchart TD
    START["app_main()"] --> RESTORE["restore_otadata_from_backup()"]
    RESTORE --> DISP["Inicialización de pantalla + gfx_init()"]
    DISP --> PERIPH["buttons_init()\nencoder_init()\ntouch_init()\nbuzzer_init()"]
    PERIPH --> DETECT["Detectar has_app1\n(búsqueda de particiones)"]
    DETECT --> BUILD["Construir menu_items[]\n(3-5 elementos)"]
    BUILD --> PROBE["probe_sd_files()\nsd_has_fw / sd_has_res"]
    PROBE --> DRAW["draw_menu()  ← sistema de menús"]
    DRAW --> LOOP["Bucle de eventos\n(codificador + botones + táctil)"]
    LOOP -->|navegar| MENU["menu_move() / menu_select()\n← sistema de menús"]
    LOOP -->|confirmar| ACTION["execute_selected_action()"]
    ACTION -->|acción de arranque| REBOOT["esp_restart()"]
    ACTION -->|acción de grabación| FLASH["Secuencia de grabación OTA\n+ retroalimentación visual"]
    FLASH --> REBOOT
```

Se llama a `probe_sd_files()` una vez al arrancar para rellenar `sd_has_fw` / `sd_has_res`, que después se muestran en `draw_sd_indicators()`. Tras una grabación fallida se vuelve a llamar para que los indicadores de la SD se actualicen antes de redibujar el menú.

---

## Notas específicas de cada placa

### `esp32_2432s028r`

Variante más sencilla. Sin botones físicos y sin codificador rotatorio (todos `GPIO_NUM_NC`). Toda la navegación es solo táctil. La detección de toques utiliza la estrategia de tercios en vertical sobre un lienzo de 240×320.

### `esp32_3248s035r`

Diseño idéntico al de `esp32_3248s035c` (mismo panel SPI ST7796, 320×480). Añade `touch_calibrate()` para el controlador táctil resistivo XPT2046 antes de entrar en el bucle de eventos.

### `esp32s3_8048_touch_lcd_7`

Pantalla grande de 7" en horizontal montada en orientación vertical. Únicamente en esta variante se inicializa el **expansor de E/S CH422G** al arrancar para activar el pin `SD_CS` antes de cualquier acceso a la tarjeta SD. Utiliza la detección de toques basada en el punto medio.

---

## Notas de adaptación

Al añadir una nueva variante de placa:

1. **Copie** el `Factory/main/main.c` de la placa existente más cercana como punto de partida.
2. **Recalcule las constantes de diseño** (`MENU_START_Y`, `MENU_ITEM_H`, `FONT_WIDTH`, `FONT_HEIGHT`, `BTN_CIRCLE_R`, `BTN_HINT_H`, `STATUS_Y`) en función del tamaño lógico del lienzo de destino. Las placas en vertical comparten los valores de referencia 240×320 o 320×480; las placas anchas rotadas en horizontal comparten el grupo `r=30`.
3. **Verifique la estrategia de detección de toques**: utilice el algoritmo del punto medio si `BTN_HINT_CX1` no está cerca de `SCREEN_WIDTH/3`, es decir, para lienzos anchos donde los iconos se agrupan en el centro.
4. **Recalcule `OTADATA_BACKUP_OFFSET`** si el diseño de la tabla de particiones es diferente. Este valor debe coincidir exactamente con `esp444.cpp` en el firmware principal (consulte los comentarios en el `main.c` de cada placa).
5. **Establezca `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`** en el `sdkconfig` de la aplicación de fábrica. Esto es necesario para las escrituras directas en bruto en la memoria flash por debajo de la primera partición.

Para la configuración del controlador de pantalla y el mapeo de orientación, consulte [display_drivers](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md).  
Para la entrada de la aplicación de fábrica y la secuencia de arranque completas, consulte [factory_app_entry](factory_app_entry.md).
