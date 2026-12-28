---
title: "factory_input_dispatch"
---

# factory_input_dispatch

## Introducción

El módulo `factory_input_dispatch` es la **puerta de entrada unificada** de la aplicación de recuperación de fábrica. Ofrece una capa de abstracción ligera que normaliza todos los eventos de entrada físicos y virtuales —botones de hardware, codificador rotatorio y toques en la pantalla táctil— en un único flujo de acciones basado en `button_id_t` que consume el sistema de menús.

Dos funciones constituyen todo el módulo:

| Función | Rol |
|---|---|
| `dispatch_button(button_id_t)` | Asocia un ID de botón lógico con una operación de menú |
| `touch_hint_hit_test(int x, int y)` | Asocia coordenadas táctiles sin procesar con un ID de botón lógico |

El módulo no mantiene estado; no contiene datos propios y se implementa directamente dentro del archivo `Factory/main/main.c` de cada placa. Existe en las 11 placas admitidas de la aplicación de fábrica.

---

## Posición en la aplicación de fábrica

La aplicación de recuperación de fábrica es una aplicación ESP-IDF independiente que reside en la partición `factory`. No tiene ninguna dependencia de LVGL, de las tareas de FreeRTOS ni de la pila de firmware principal. Toda la interfaz se dibuja directamente mediante el módulo `gfx` usando operaciones de píxel sin procesar.

```mermaid
graph TD
    subgraph Aplicación de fábrica
        APP[app_main]
        DISP[factory_input_dispatch<br/>dispatch_button · touch_hint_hit_test]
        MENU[factory_menu_system<br/>menu_move · menu_select]
        ACTIONS[factory_update_actions<br/>execute_selected_action]
        GFX[factory_graphics<br/>gfx_* · draw_*]
        VFB[factory_visual_feedback<br/>draw_button_hint_pressed<br/>draw_button_hints]
    end

    subgraph Controladores de hardware
        BTN[factory_buttons<br/>button_wait_press]
        ENC[factory_encoder<br/>encoder_read]
        TCH[factory_touch<br/>touch_read]
        BUZ[factory_buzzer<br/>buzzer_beep_short]
    end

    APP -->|delta del codificador| MENU
    APP -->|button_id_t| DISP
    APP -->|coordenadas táctiles| DISP
    DISP -->|menu_move| MENU
    DISP -->|execute| ACTIONS
    ACTIONS --> GFX
    MENU --> GFX
    APP --> VFB
    BTN --> APP
    ENC --> APP
    TCH --> APP
    VFB --> BUZ

    style DISP fill:#2a4a7f,color:#fff,stroke:#4a7abf
```

Para obtener el contexto más amplio de la aplicación de fábrica —incluidas las acciones de actualización OTA, el sondeo de archivos SD y el pipeline de dibujo del menú—, consulte [factory_app_entry.md](factory_app_entry.md).

---

## Arquitectura

### Multiplexado de entradas

El bucle principal de fábrica sondea tres fuentes de entrada en cada iteración. Convergen en `dispatch_button()`:

```mermaid
graph LR
    ENC["Codificador rotatorio<br/>encoder_read()"]
    BTN["Botones físicos<br/>button_wait_press(100ms)"]
    TCH["Pantalla táctil<br/>touch_read()"]

    subgraph factory_input_dispatch
        HIT["touch_hint_hit_test(x,y)"]
        DISP["dispatch_button(btn)"]
    end

    MENU["menu_move(±1)"]
    ACT["execute_selected_action()"]

    ENC -- "CW → -1<br/>CCW → +1" --> MENU
    BTN -- "button_id_t" --> DISP
    TCH -- "x, y" --> HIT
    HIT -- "button_id_t o BTN_NONE" --> DISP
    DISP -- "BTN_1 / BTN_2" --> MENU
    DISP -- "BTN_3" --> ACT
```

> **¿Por qué el codificador omite `dispatch_button()`?**
> El codificador devuelve un delta con signo (positivo = horario, negativo = antihorario) que ya codifica la dirección. Convertirlo mediante un `button_id_t` requeriría una traducción en dos pasos sin ninguna ventaja. `menu_move()` se llama directamente, llegando al mismo punto de llamada al que llegaría `dispatch_button()`.

---

## Funciones

### `dispatch_button`

```c
static void dispatch_button(button_id_t btn);
```

Asocia un identificador lógico de botón con una operación de menú. Este es el único punto de llamada que alcanza `menu_move()` y `execute_selected_action()` desde las rutas de botón físico y virtual.

**Parámetros**

| Parámetro | Tipo | Descripción |
|---|---|---|
| `btn` | `button_id_t` | Identificador lógico de botón. Valores: `BTN_1`, `BTN_2`, `BTN_3`, `BTN_NONE` |

**Tabla de asignación**

| Valor de `btn` | Operación | Efecto |
|---|---|---|
| `BTN_1` | `menu_move(-1)` | Mueve la selección hacia arriba (vuelve al último elemento) |
| `BTN_2` | `menu_move(+1)` | Mueve la selección hacia abajo (vuelve al primer elemento) |
| `BTN_3` | `execute_selected_action()` | Confirma la selección actual |
| `BTN_NONE` | *(no-op)* | Se ignora silenciosamente |

**Implementación (idéntica en todas las placas)**

```c
static void dispatch_button(button_id_t btn)
{
    switch (btn) {
        case BTN_1:
            menu_move(-1);  /* Up */
            break;
        case BTN_2:
            menu_move(+1);  /* Down */
            break;
        case BTN_3:
            execute_selected_action();
            break;
        default:
            break;
    }
}
```

**Puntos de llamada**

1. **Ruta del botón físico** — se llama una vez por cada iteración del bucle principal con un tiempo de espera de 100 ms:
   ```c
   dispatch_button(button_wait_press(100));
   ```
2. **Ruta táctil** — se llama después de la detección de toques y de la retroalimentación visual/sonora:
   ```c
   button_id_t vbtn = touch_hint_hit_test(touch.x, touch.y);
   if (vbtn != BTN_NONE) {
       draw_button_hint_pressed(vbtn);
       buzzer_beep_short();
       vTaskDelay(pdMS_TO_TICKS(80));
       draw_button_hints();
       dispatch_button(vbtn);
   }
   ```

---

### `touch_hint_hit_test`

```c
static button_id_t touch_hint_hit_test(int x, int y);
```

Convierte un par de coordenadas en bruto de la pantalla táctil en un `button_id_t` lógico comprobando si el toque cae dentro de una de las tres zonas de botón virtual situadas en la parte inferior de la pantalla.

**Parámetros**

| Parámetro | Tipo | Descripción |
|---|---|---|
| `x` | `int` | Coordenada táctil horizontal en píxeles lógicos del lienzo |
| `y` | `int` | Coordenada táctil vertical en píxeles lógicos del lienzo |

**Valores devueltos**

| Valor devuelto | Condición |
|---|---|
| `BTN_NONE` | `y < BTN_HINT_BASE_Y` — el toque está por encima de la barra de indicación de botones |
| `BTN_1` | El toque cae en la zona del botón izquierdo |
| `BTN_2` | El toque cae en la zona del botón central |
| `BTN_3` | El toque cae en la zona del botón derecho |

Las zonas de detección abarcan intencionadamente **toda la altura de la barra de indicación** en lugar de solo el círculo dibujado, para ofrecer objetivos táctiles fiables en pantallas pequeñas.

---

## Algoritmo de detección de toques: dos variantes

La función `touch_hint_hit_test` tiene dos estrategias distintas de cálculo de límites, seleccionadas en tiempo de compilación según la geometría de la pantalla de cada placa. Ambas comparten la misma puerta de eje Y `BTN_HINT_BASE_Y`.

### Variante A — División en tercios iguales (pantallas verticales / estrechas)

Se usa en placas donde el lienzo de la pantalla mide **≤ 320 px de ancho** (orientación vertical).

```c
static button_id_t touch_hint_hit_test(int x, int y)
{
    if (y < BTN_HINT_BASE_Y) {
        return BTN_NONE;
    }

    int col_w = SCREEN_WIDTH / 3;
    if (x < col_w)          { return BTN_1; }
    else if (x < 2 * col_w) { return BTN_2; }
    else                    { return BTN_3; }
}
```

En un lienzo de 320 px de ancho, los tres centros de los iconos (`BTN_HINT_CX1/2/3`) quedan en x = 60, 160, 260 px. Las columnas de tercios iguales (0–106, 107–213, 214–320) enmarcan estrechamente cada icono: la división simple es lo bastante precisa.

### Variante B — División por puntos medios entre los centros (pantallas anchas / horizontales)

Se usa en placas donde el lienzo de la pantalla es **> 400 px de ancho** (cristal horizontal o panel rotado ancho).

```c
static button_id_t touch_hint_hit_test(int x, int y)
{
    if (y < BTN_HINT_BASE_Y) {
        return BTN_NONE;
    }

    /* Column boundaries are the midpoints between the actual button centres.
     * On wide landscape canvases the icons cluster around screen centre
     * (BTN_HINT_CX1/2/3), so splitting the full screen width into thirds
     * maps BTN_1 and BTN_3 into the wrong (middle) column. */
    int boundary_1_2 = (BTN_HINT_CX1 + BTN_HINT_CX2) / 2;
    int boundary_2_3 = (BTN_HINT_CX2 + BTN_HINT_CX3) / 2;
    if (x < boundary_1_2)       { return BTN_1; }
    else if (x < boundary_2_3)  { return BTN_2; }
    else                        { return BTN_3; }
}
```

En un lienzo de 800 px de ancho, los centros de los iconos quedan en x = 300, 400, 500 px, todos en el 25 % central de la pantalla. Una división ingenua en 1/3 (límites en 267 y 533 px) haría que BTN_1 y BTN_3 colapsaran en la columna central. Los límites por puntos medios (350 y 450 px) mantienen cada zona centrada en su icono.

### Por qué el desplazamiento fijo de ±100 px determina la elección del algoritmo

Todas las placas definen los centros de los iconos con la misma fórmula:

```c
#define BTN_HINT_CX1  (SCREEN_WIDTH / 2 - 100)
#define BTN_HINT_CX2  (SCREEN_WIDTH / 2)
#define BTN_HINT_CX3  (SCREEN_WIDTH / 2 + 100)
```

La separación total de 200 px es fija, independientemente del ancho de la pantalla. En un lienzo vertical de 272 px (placas de la variante A) los iconos ocupan casi todo el ancho; en un lienzo horizontal de 800 px (placas de la variante B) ocupan solo el 25 % central, lo que hace que la división en 1/3 sea geométricamente incorrecta.

### Selección de variante por placa

```mermaid
graph TD
    W{Ancho de pantalla}
    W -->|"≤ 320 px (vertical)"| VA["Variante A<br/>SCREEN_WIDTH / 3"]
    W -->|"> 400 px (ancho/horizontal)"| VB["Variante B<br/>Punto medio entre los centros de los iconos"]

    VA --> BA[esp32_3248s035c<br/>320 × 480]
    VA --> BB[esp32_3248s035r<br/>320 × 480]
    VA --> BC[esp32s3_4827s043c<br/>272 × 480]

    VB --> BD[esp32s3_8048s043c]
    VB --> BE[esp32s3_8048s050c]
    VB --> BF[esp32s3_8048_touch_lcd_7]
    VB --> BG[esp32s3_8048s070c]
    VB --> BH[esp32s3_bzm_tft35_gt911]
    VB --> BI[esp32s3_hmi43v3]
    VB --> BJ[esp32s3_zx3d50ce02s_usrc_4832]
    VB --> BK[pibot_pendant_v1_0]
```

---

## Geometría de la barra de indicación de botones

Las tres zonas de botones virtuales comparten un diseño común. Las constantes se escalan según la placa (el radio del círculo y el tamaño de la fuente son diferentes), pero las relaciones topológicas son idénticas en todas las placas.

```
┌─────────────────────────────────────────────┐  ← y = 0 (screen top)
│                                             │
│               Menu items                   │
│                                             │
├─────────────────────────────────────────────┤  ← STATUS_Y - 7 (separator)
│              Status message                 │
├─────────────────────────────────────────────┤  ← BTN_HINT_BASE_Y (separator)
│                                             │
│   [↑ BTN_1]       [↓ BTN_2]       [✓ BTN_3]│
│                                             │
└─────────────────────────────────────────────┘  ← y = SCREEN_HEIGHT
      CX1               CX2              CX3
 (WIDTH/2 - 100)    (WIDTH/2)     (WIDTH/2 + 100)
```

| Constante | Fórmula | Descripción |
|---|---|---|
| `BTN_HINT_BASE_Y` | `SCREEN_HEIGHT - BTN_HINT_H` | Coordenada Y de la línea separadora |
| `BTN_HINT_H` | `2 * BTN_CIRCLE_R + 9` | Altura total de la barra de indicación |
| `BTN_HINT_CY` | `BTN_HINT_BASE_Y + 5 + BTN_CIRCLE_R` | Centro vertical de los tres círculos de los iconos |
| `BTN_HINT_CX1` | `SCREEN_WIDTH / 2 - 100` | Centro X de BTN_1 (flecha hacia arriba) |
| `BTN_HINT_CX2` | `SCREEN_WIDTH / 2` | Centro X de BTN_2 (flecha hacia abajo) |
| `BTN_HINT_CX3` | `SCREEN_WIDTH / 2 + 100` | Centro X de BTN_3 (marca de verificación) |

**Radio de círculo específico de cada placa (`BTN_CIRCLE_R`)**

| Grupo de placas | `BTN_CIRCLE_R` | `FONT_WIDTH` × `FONT_HEIGHT` |
|---|---|---|
| esp32_3248s035c / esp32_3248s035r | 27 px | 11 × 21 |
| esp32s3_4827s043c | 22 px | 8 × 16 |
| esp32s3_8048* / pibot_pendant_v1_0 | 30 px | 12 × 24 |

---

## Flujo de datos

### Canal de entrada completo

```mermaid
sequenceDiagram
    participant HW as Hardware (Codificador/Botones/Táctil)
    participant MAIN as ciclo de sondeo de app_main
    participant HIT as touch_hint_hit_test
    participant DISP as dispatch_button
    participant NAV as menu_move
    participant ACT as execute_selected_action
    participant VFB as Realimentación visual + acústica

    Note over MAIN: Cada iteración de sondeo

    HW->>MAIN: encoder_read() devuelve un delta con signo
    alt delta != 0
        MAIN->>NAV: menu_move(±1) - directo, omite dispatch_button
    end

    HW->>MAIN: button_wait_press(100ms) devuelve btn
    MAIN->>DISP: dispatch_button(btn)
    alt BTN_1 o BTN_2
        DISP->>NAV: menu_move(±1)
    else BTN_3
        DISP->>ACT: execute_selected_action()
    end

    HW->>MAIN: touch_read() devuelve (x, y, pressed)
    alt pressed and not touch_was_pressed
        MAIN->>HIT: touch_hint_hit_test(x, y)
        HIT-->>MAIN: button_id_t
        alt vbtn != BTN_NONE
            MAIN->>VFB: draw_button_hint_pressed(vbtn)
            MAIN->>VFB: buzzer_beep_short()
            MAIN->>MAIN: vTaskDelay(80ms)
            MAIN->>VFB: draw_button_hints()
            MAIN->>DISP: dispatch_button(vbtn)
        end
    end
    MAIN->>MAIN: touch_was_pressed = touch.pressed
```

### Secuencia de retroalimentación de la pulsación táctil

Cuando un evento táctil produce un `button_id_t` válido, el bucle principal inserta retroalimentación visual y sonora antes de despachar. Esto garantiza que el usuario vea y oiga la confirmación incluso cuando la acción posterior (p. ej., la grabación del firmware) tarda varios segundos.

```mermaid
sequenceDiagram
    participant APP as bucle principal
    participant VFB as Visual + Zumbador
    participant DISP as dispatch_button

    APP->>VFB: draw_button_hint_pressed(vbtn)
    Note right of VFB: cambiar el color del círculo a BTN_PRESSED_COLOR
    APP->>VFB: buzzer_beep_short()
    Note right of VFB: clic audible corto
    APP->>APP: vTaskDelay(80ms)
    Note right of APP: mantener visible el color de pulsado
    APP->>VFB: draw_button_hints()
    Note right of VFB: restaurar los colores normales
    APP->>DISP: dispatch_button(vbtn)
    Note right of DISP: realizar la acción
```

---

## Matriz de capacidades de las placas

No todas las placas tienen todos los periféricos de entrada poblados. El código de despacho de entrada es idéntico en todas partes; los periféricos no poblados se asignan a `GPIO_NUM_NC` en `hw_config.h` y se convierten en no-ops silenciosos a nivel de controlador.

| Placa | Botones físicos | Codificador | Zumbador | Táctil | Variante de prueba de impacto |
|---|---|---|---|---|---|
| `esp32_3248s035c` | — | — | — | ✓ XPT2046 | A |
| `esp32_3248s035r` | — | — | — | ✓ XPT2046 | A |
| `esp32s3_4827s043c` | — | — | — | ✓ | A |
| `esp32s3_8048s043c` | — | — | — | ✓ | B |
| `esp32s3_8048s050c` | — | — | — | ✓ | B |
| `esp32s3_8048_touch_lcd_7` | — | — | — | ✓ | B |
| `esp32s3_8048s070c` | — | — | — | ✓ | B |
| `esp32s3_bzm_tft35_gt911` | — | — | — | ✓ GT911 | B |
| `esp32s3_hmi43v3` | — | — | — | ✓ | B |
| `esp32s3_zx3d50ce02s_usrc_4832` | — | — | — | ✓ | B |
| `pibot_pendant_v1_0` | ✓ GPIO | ✓ GPIO | ✓ GPIO | ✓ | B |

`pibot_pendant_v1_0` es la única placa que se entrega con todos los periféricos de entrada poblados. En el resto de las placas, los botones táctiles virtuales son el único método de navegación.

---

## Antirrebote táctil

El bucle principal mantiene una única variable de estado `bool touch_was_pressed`. `dispatch_button()` se activa solo en el **flanco de subida** de la señal táctil, es decir, en la transición de no pulsado a pulsado, lo que evita despachos repetidos durante una pulsación mantenida o prolongada.

```c
bool touch_was_pressed = false;

while (1) {
    /* ... encoder and button polling ... */

    touch_point_t touch = touch_read();
    if (touch.pressed && !touch_was_pressed) {
        button_id_t vbtn = touch_hint_hit_test(touch.x, touch.y);
        if (vbtn != BTN_NONE) {
            /* feedback + dispatch */
        }
    }
    touch_was_pressed = touch.pressed;  /* update edge-detect state */
}
```

## Integración con los módulos hermanos

`factory_input_dispatch` es un **puente** puro. No introduce lógica de negocio más allá de la tabla de despacho y la geometría de detección de pulsaciones. Todo el trabajo se delega en los módulos siguientes.

| Función llamada | Módulo | Propósito |
|---|---|---|
| `menu_move(direction)` | [factory_menu_system.md](factory_menu_system.md) | Avanzar o retroceder el cursor de selección y redibujar |
| `execute_selected_action()` | [factory_update_actions_dispatch.md](factory_update_actions_dispatch.md) | Ejecutar la acción del elemento de menú seleccionado actualmente |
| `draw_button_hint_pressed(btn)` | [factory_visual_feedback.md](factory_visual_feedback.md) | Cambiar el color de un círculo de botón virtual para indicar una pulsación |
| `draw_button_hints()` | [factory_visual_feedback.md](factory_visual_feedback.md) | Redibujar los tres círculos de botones virtuales con sus colores normales |
| `buzzer_beep_short()` | [factory_snapshot.md](factory_snapshot.md) | Emitir un tono corto de confirmación |
| `button_wait_press(ms)` | [physical_inputs.md](physical_inputs.md) | Bloquear brevemente y devolver `button_id_t` desde los botones GPIO físicos |
| `encoder_read()` | [physical_inputs.md](physical_inputs.md) | Lectura sin bloqueo del delta de posición del codificador rotatorio |
| `touch_read()` | [bsp_touch_controllers.md](bsp_touch_controllers.md) | Lectura sin bloqueo del punto táctil actual |

---

## Restricciones de diseño

- **Un solo hilo**: Toda la aplicación de fábrica se ejecuta en `app_main` dentro de una única tarea de FreeRTOS. No hay ISRs ni tareas en segundo plano que despachen la entrada; todo se sondea en el bucle principal.
- **Ventana de sondeo de botón de 100 ms**: `button_wait_press(100)` bloquea hasta 100 ms por iteración. Esto elimina los rebotes de los botones físicos sin volver lentos el sondeo del codificador y del táctil.
- **Detección de flanco de subida del táctil**: `dispatch_button()` se llama solo al producirse la pulsación, no mientras se mantiene, mediante la variable de detección de flanco `touch_was_pressed`.
- **Sin dependencia de LVGL**: La aplicación de fábrica dibuja directamente mediante primitivas `gfx_*`. No hay callbacks de eventos de LVGL, requisitos de sincronización de tareas ni restricciones de temporizador.
- **Módulo sin estado**: Ni `dispatch_button` ni `touch_hint_hit_test` mantienen variables estáticas. Todo el estado del menú pertenece a `factory_menu_system`.
- **Retroalimentación antes de la acción**: Se emite la retroalimentación visual y sonora y transcurre el retraso de 80 ms antes de que se llame a `dispatch_button()`. Esto garantiza que el usuario reciba la confirmación incluso si la acción posterior bloquea durante un periodo prolongado.
