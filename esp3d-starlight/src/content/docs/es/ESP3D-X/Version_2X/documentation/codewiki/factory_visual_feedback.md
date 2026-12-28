---
title: "Módulo de retroalimentación visual de fábrica"
---

# Módulo de retroalimentación visual de fábrica

El módulo **factory_visual_feedback** es la capa de renderizado de pantalla de la aplicación
de recuperación de fábrica. Es la responsable de cada píxel que comunica el estado de la
operación al operador: la pantalla de advertencia "Flashing…", la barra de progreso en tiempo
real, el banner de resultado de éxito/fallo, los indicadores de archivos de la tarjeta SD en la
cabecera del menú y las primitivas de círculo/marca de verificación que utiliza la barra de
pistas de los botones.

Es deliberadamente ligero — no contiene estado propio. Todas las decisiones sobre *cuándo*
dibujar las toman los módulos hermanos ([factory_menu_system](factory_menu_system.md),
[factory_update_actions](factory_update_actions.md)); este módulo solo decide *cómo* pintar.

---

## Tabla de contenidos

1. [Posición del módulo en la aplicación de fábrica](#1-posición-del-módulo-en-la-aplicación-de-fábrica)
2. [Arquitectura de componentes](#2-arquitectura-de-los-componentes)
3. [Distribución de las zonas de la pantalla](#3-diseño-de-las-zonas-de-la-pantalla)
4. [Referencia de funciones](#4-referencia-de-funciones)
5. [Escalado específico de cada placa](#5-escalado-específico-de-cada-placa)
6. [Flujo de datos de la operación de grabación](#6-flujo-de-datos-de-la-operación-de-grabación)
7. [Dependencia de la capa gráfica](#7-dependencia-de-la-capa-gráfica)
8. [Integración de Snapshot](#8-integración-de-snapshot)
9. [Lista de comprobación de la portabilidad](#9-lista-de-verificación-de-la-portabilidad)

---

## 1. Posición del módulo en la aplicación de fábrica

La aplicación de recuperación de fábrica (`boards/<board>/Factory/main/main.c`) se compila como
una aplicación ESP-IDF independiente que ocupa la partición OTA `factory`. Se accede a ella
cuando el firmware principal ejecuta `[ESP444]FACTORY` o (en el PiBot Pendant) cuando se mantiene
pulsado el botón BOOT durante el encendido mediante el cargador de arranque personalizado.

`factory_visual_feedback` es uno de los seis módulos lógicos que se encuentran dentro de `main.c`:

```mermaid
graph TD
    subgraph factory_core["Aplicación de fábrica (main.c)"]
        FAE["factory_app_entry\n(app_main)"]
        FMS["factory_menu_system\n(draw_menu, menu_move …)"]
        FUA["factory_update_actions\n(action_sd_update …)"]
        FVF["factory_visual_feedback\n← este módulo →"]
        FSN["factory_snapshot\n(snapshot_take …)"]
        FID["factory_input_dispatch\n(dispatch_button …)"]
    end

    FAE --> FMS
    FAE --> FID
    FID --> FMS
    FID --> FUA
    FUA --> FVF
    FMS --> FVF

    subgraph deps["Módulos de soporte"]
        GFX["factory_graphics\n(gfx.c)"]
        LCD["Controlador LCD de la placa\n(st7796 / st7262 / ili9341 …)"]
        SD["factory_sdcard\n(sdcard.c)"]
    end

    FVF --> GFX
    GFX --> LCD
    FUA --> SD
    FSN --> GFX
```

`factory_visual_feedback` se sitúa entre la lógica de negocio (acciones de actualización, sistema de menús)
y la capa de bajo nivel de manipulación de píxeles (factory_graphics / `gfx.c`). No tiene
dependencias ascendentes sobre tareas de FreeRTOS ni APIs de OTA.

---

## 2. Arquitectura de los componentes

```mermaid
classDiagram
    class factory_visual_feedback {
        +draw_flashing_screen()
        +draw_progress(int percent)
        +draw_result(bool success, const char* msg)
        +draw_sd_indicators()
        +draw_circle(int cx, int cy, int r, uint16_t color)
        +draw_check_mark(int cx, int cy, uint16_t color)
    }

    class factory_menu_system {
        +draw_menu()
        +draw_header()
        +draw_menu_item(int index)
        +draw_footer_zone()
        +draw_button_hints()
        +draw_button_hint_at(int cx, int cy, btn, color)
        +draw_button_hint_pressed(button_id_t btn)
        +draw_up_arrow(int cx, int cy, uint16_t color)
        +draw_down_arrow(int cx, int cy, uint16_t color)
    }

    class factory_graphics {
        +gfx_hline(x, y, w, color)
        +gfx_vline(x, y, h, color)
        +gfx_fill_rect(x, y, w, h, color)
        +gfx_rect(x, y, w, h, color)
        +gfx_draw_string(x, y, str, fg, bg)
        +gfx_clear(color)
        +gfx_flush(x0, y0, x1, y1, buf, n)
        +gfx_snapshot_begin(filepath)
        +gfx_snapshot_end()
    }

    class factory_update_actions {
        +action_sd_update(target_label)
        +action_sd_update_res()
        +action_boot_partition(label)
    }

    factory_visual_feedback --> factory_graphics : llama a las primitivas gfx_*
    factory_menu_system --> factory_visual_feedback : llama a draw_circle\ndraw_check_mark\ndraw_sd_indicators
    factory_update_actions --> factory_visual_feedback : llama a draw_flashing_screen\ndraw_progress\ndraw_result
    factory_menu_system --> factory_graphics : llama directamente a las primitivas gfx_*
```

> **Principio de diseño clave:** `draw_circle` y `draw_check_mark` se encuentran en
> `factory_visual_feedback` aunque los consume `draw_button_hint_at` de `factory_menu_system`.
> Esto refleja la propiedad: el icono de marca de confirmación es conceptualmente un símbolo
> de "resultado". Las flechas de navegación (`draw_up_arrow`, `draw_down_arrow`) pertenecen
> a la navegación por menús y, por tanto, se encuentran en `factory_menu_system`.

---

## 3. Diseño de las zonas de la pantalla

La interfaz de recuperación utiliza un mapa de zonas coherente en todas las placas. Las
coordenadas absolutas de píxeles varían según la placa (consulte [Escalado específico de cada
placa](#5-escalado-específico-de-cada-placa)), pero la jerarquía de zonas es siempre:

```
┌──────────────────────────────────────────────┐
│  ┌────────────────────────────────────────┐  │  ← double-border  (gfx_rect × 2)
│  │  Recovery VERSION            (CYAN)    │  │  y = 13
│  │  ─────────────────────────────────────  │  │  y = 40  (separator)
│  │  Active OTA partition label (YELLOW)   │  │  y = 53
│  │  SD: FW RES  ← draw_sd_indicators()   │  │  y = 81
│  │  ─────────────────────────────────────  │  │  y = 104 (separator)
│  │                                         │  │
│  │  ▶ Menu item 0              (WHITE)     │  │  MENU_START_Y
│  │    Menu item 1              (GRAY)      │  │  + MENU_ITEM_H
│  │    Menu item 2              (GRAY)      │  │  + MENU_ITEM_H × 2
│  │                                         │  │
│  │  ─────────────────────────────────────  │  │  STATUS_Y − 7
│  │  Status text                (YELLOW)   │  │  STATUS_Y
│  │  ─────────────────────────────────────  │  │  BTN_HINT_BASE_Y
│  │  ↑     ↓     ✓                          │  │  BTN_HINT_CY
│  └────────────────────────────────────────┘  │
└──────────────────────────────────────────────┘
```

### Superposición de la zona de la pantalla de grabación

Cuando se llama a `draw_flashing_screen()` se conserva la cabecera, pero todo lo que hay
debajo se sustituye:

```
┌──────────────────────────────────────────────┐
│  Recovery VERSION              (CYAN)         │  ← draw_header() preserved
│  ───────────────────────────────────────────  │
│                                               │
│      Flashing firmware...     (YELLOW)        │  ← SCREEN_HEIGHT/2 − 13
│      Do NOT power off!        (RED)           │  ← SCREEN_HEIGHT/2 + 7
│                                               │
│  ┌─────────────────────────────────────────┐  │  ← draw_progress()
│  │  ███████████░░░░░░░░░░░░░░░░░░░░░░░░░  │  │    y = SCREEN_HEIGHT/2 + 27
│  └─────────────────────────────────────────┘  │    height = 27 px
│                   42%                         │
│                                               │
│      Success! Rebooting...    (GREEN)         │  ← draw_result()
│      — OR —                                   │    y = SCREEN_HEIGHT/2 + 93
│      FAILED! Power cycle.     (RED)           │
└──────────────────────────────────────────────┘
```

### Convención de código de colores

| Color  | Uso semántico |
|---------|-------------|
| CIAN    | Etiqueta de título / versión |
| AMARILLO  | Etiqueta de partición activa, título de la operación |
| VERDE   | Indicador SD `"FW"`, relleno de la barra de progreso, resultado de éxito |
| CIAN    | Indicador SD `"RES"` |
| BLANCO   | Elementos de menú (no seleccionados), contorno de la barra de progreso |
| GRIS    | Elementos de menú (deseleccionados) |
| AZUL    | Pistas de los botones de navegación (↑ ↓) |
| VERDE   | Pista del botón de confirmación (✓) |
| VÍOLET  | Retroalimentación visual del botón pulsado |
| ROJO     | Advertencia `"Do NOT power off!"`, resultado de error |

---

## 4. Referencia de funciones

### `draw_circle`

```c
static void draw_circle(int cx, int cy, int r, uint16_t color);
```

Dibuja el contorno de un círculo de 1 píxel de ancho centrado en `(cx, cy)` con radio `r`
mediante el **algoritmo del punto medio de Bresenham**. Cada iteración emite ocho llamadas
`gfx_hline()` simétricas de anchura 1, lo que produce un círculo espejado por octantes sin
aritmética en coma flotante y sin la sobrecarga de vaciado de la LCD por píxel más allá de la
que ya aporta la agrupación del búfer de línea de `gfx_hline`.

Se usa en `draw_button_hint_at()` (en `factory_menu_system`) para dibujar el contorno de un
**círculo doble** (`BTN_CIRCLE_R` y `BTN_CIRCLE_R − 1`), lo que genera un anillo de 2 píxeles de
grosor alrededor de cada icono de botón virtual.

| Parámetro | Descripción |
|-----------|-------------|
| `cx`, `cy` | Centro del círculo en coordenadas lógicas de pantalla |
| `r` | Radio en píxeles |
| `color` | Color de primer plano RGB565 |

---

### `draw_check_mark`

```c
static void draw_check_mark(int cx, int cy, uint16_t color);
```

Dibuja una marca de verificación ✓ centrada en `(cx, cy)` mediante una serie de llamadas a `gfx_hline()`. La
marca tiene un grosor de trazo de 4 píxeles y se representa en dos brazos:

- **Brazo izquierdo** — corto, desciende desde la esquina superior izquierda hasta el vértice
- **Brazo derecho** — largo, asciende desde el vértice hasta la esquina superior derecha
- **Fila de unión** — cierra limpiamente el vértice entre los dos brazos

Se utiliza exclusivamente en `draw_button_hint_at()` para el icono de BTN_3 (OK / confirmar). Las coordenadas
de píxeles se escalan de forma proporcional a `BTN_CIRCLE_R` en todas las variantes de placa.

---

### `draw_flashing_screen`

```c
static void draw_flashing_screen(void);
```

Dibuja el **diseño de advertencia a pantalla completa** que se muestra siempre que la aplicación de fábrica
escribe en la memoria flash:

1. Llama a `draw_header()` (perteneciente a `factory_menu_system`): limpia el lienzo, pinta
   la fila del título y los separadores.
2. Dibuja la cadena con el título de la operación (`s_flash_title`, definida por quien llama) en
   **AMARILLO** en `SCREEN_HEIGHT/2 − 13`.
3. Dibuja `"Do NOT power off!"` en **ROJO** en `SCREEN_HEIGHT/2 + 7`.

Quien llama establece el título antes de invocar la función:

```c
s_flash_title = "Flashing firmware...";
draw_flashing_screen();
```

> ⚠️ Borra toda la pantalla. Solo debe llamarse al inicio de una operación de grabación
> destructiva.

---

### `draw_progress`

```c
static void draw_progress(int percent);
```

Dibuja o actualiza una barra de progreso verde con un contorno blanco y una etiqueta de
porcentaje. El contorno de la barra **se vuelve a dibujar siempre por completo**, lo que
garantiza que las capturas de instantánea reproduzcan un fotograma completo y coherente
independientemente de cuándo se produzcan.

| Elemento | Posición |
|---------|----------|
| Contorno de la barra (WHITE) | `y = SCREEN_HEIGHT/2 + 27`, `h = 27 px`, `w = SCREEN_WIDTH − 53` |
| Relleno verde | 3 px de margen interior dentro del contorno; ancho proporcional a `percent` |
| Etiqueta de porcentaje (WHITE) | `y = bar_y + bar_h + 11`, centrada; el área de texto se limpia antes de volver a dibujarla |

Se llama dentro del bucle de lectura/escritura de SD en cada cambio de porcentaje:

```c
int percent = (int)((written * 100) / total_size);
if (percent != last_percent) {
    draw_progress(percent);
    last_percent = percent;
}
```

> **Nota de rendimiento:** Como máximo 100 llamadas por operación de grabación. Cada llamada realiza 2–3
> operaciones de rectángulo relleno mediante el agrupamiento del búfer de líneas de `gfx.c` — aceptable para
> la app de fábrica, que se ejecuta sin LVGL ni ninguna tarea de interfaz de usuario concurrente.

---

### `draw_result`

```c
static void draw_result(bool success, const char *success_msg);
```

Dibuja el resultado final de una operación de grabación en `y = SCREEN_HEIGHT/2 + 93`, limpiando
primero esa zona.

| `success` | Texto renderizado | Color |
|-----------|---------------|--------|
| `true` | `success_msg` (p. ej. `"Success! Rebooting..."`) | GREEN |
| `false` | `"FAILED! Power cycle."` (codificado de forma fija) | RED |

Se llama una vez por intento de grabación después de que se complete el bucle de escritura OTA o de partición.

---

### `draw_sd_indicators`

```c
static void draw_sd_indicators(void);
```

Dibuja los indicadores de disponibilidad de archivos de la tarjeta SD en la zona de la cabecera. Las variables
de estado `sd_has_fw` y `sd_has_res` las establece `probe_sd_files()` en
[factory_update_actions](factory_update_actions.md); esta función solo las lee.

Distribución (alineada a la derecha en la cabecera):

```
SD:                      FW     RES
(DARK GRAY label)    (GREEN)  (CYAN)
```

- `"FW"` se muestra en GREEN cuando existe `/sdcard/esp3dfw.bin`.
- `"RES"` se muestra en CYAN cuando existe `/sdcard/ui_resources.bin`.
- Las etiquetas se omiten individualmente cuando el archivo correspondiente está ausente.

Llamada desde `draw_menu()` (en `factory_menu_system`) cada vez que el menú se redibuja.

---

## 5. Escalado específico de cada placa

Las seis implementaciones de placa comparten la misma lógica de dibujo, pero adaptan las
coordenadas de píxeles mediante constantes de tiempo de compilación. Hay tres familias de
escalado relativas a una referencia vertical de 240×320:

```mermaid
graph LR
    subgraph REF["Referencia - 240 × 320 vertical"]
        R["pibot_pendant_v1_0\nesp32_2432s028r\nFuente 8×16 | BTN_CIRCLE_R = 20"]
    end
    subgraph MED["Mediano - 320 × 480 vertical"]
        M["esp32_3248s035c\nesp32_3248s035r\nFuente 11×21 | BTN_CIRCLE_R = 27\n(× 4/3 de escala)"]
    end
    subgraph SML["Compacto - 272 × 480 vertical lógico"]
        S["esp32s3_4827s043c\n(pantalla de 480×272, rotada)\nFuente 8×16 | BTN_CIRCLE_R = 22\n(× 0.85 de escala)"]
    end
    subgraph LRG["Grande - 800 × 480 / 480 × 272 lógico"]
        L["esp32s3_8048_touch_lcd_7\nesp32s3_8048s043c\nesp32s3_8048s050c\nFuente 12×24 | BTN_CIRCLE_R = 30\n(× 1.5 de escala)"]
    end
    REF -->|"× 4/3"| MED
    REF -->|"× 0.85"| SML
    REF -->|"× 1.5"| LRG
```

| Constante | Ref. 240×320 | 320×480 (3248s035) | 272×480 (4827s043) | 800×480 (familia 8048) |
|----------|:-----------:|:------------------:|:------------------:|:---------------------:|
| `FONT_WIDTH` | 8 | 11 | 8 | 12 |
| `FONT_HEIGHT` | 16 | 21 | 16 | 24 |
| `BTN_CIRCLE_R` | 20 | 27 | 22 | 30 |
| `MENU_START_Y` | 83 | 111 | 94 | 94 |
| `MENU_ITEM_H` | 30 | 40 | 34 | 34 |

### Estrategia de detección de toques

La función `touch_hint_hit_test()` asigna una coordenada de toque a una de tres zonas de
botón. Las placas nativas en vertical y las rotadas en horizontal utilizan estrategias
diferentes:

```mermaid
flowchart TD
    T["touch_hint_hit_test(x, y)"]
    T --> C1{"y < BTN_HINT_BASE_Y?"}
    C1 -->|"sí"| NONE["return BTN_NONE"]
    C1 -->|"no"| C2{"Familia de orientación de pantalla"}
    C2 -->|"Vertical nativo\n(3248s035c/r, 4827s043c)"| P["Dividir el ancho lógico entre 3\nColumna 0 → BTN_1  (↑)\nColumna 1 → BTN_2  (↓)\nColumna 2 → BTN_3  (✓)"]
    C2 -->|"Horizontal rotado\n(8048s043c, 050c, lcd7)"| L["Usar los puntos medios del centro de los iconos\nboundary_1_2 = (CX1 + CX2) / 2\nboundary_2_3 = (CX2 + CX3) / 2\nEvita asignar a una columna incorrecta\nen lienzos lógicos anchos"]
```

> **¿Cuál es la diferencia?** En las placas de la familia 8048, el lienzo lógico puede tener
> 800 px de ancho, pero los tres iconos de los botones están agrupados dentro de ±100 px del
> centro de la pantalla. Dividir el ancho total en tres partes colocaría BTN_1 y BTN_3 en la
> columna equivocada. Usar el punto medio entre los centros reales de los iconos proporciona
> zonas de detección correctas independientemente del ancho del lienzo.

---

## 6. Flujo de datos de la operación de grabación

```mermaid
sequenceDiagram
    participant UA as factory_update_actions
    participant VF as factory_visual_feedback
    participant GFX as factory_graphics (gfx.c)
    participant LCD as Controlador LCD

    UA->>UA: Establecer la cadena s_flash_title
    UA->>VF: draw_flashing_screen()
    VF->>GFX: gfx_clear(BLACK)  mediante draw_header()
    VF->>GFX: gfx_draw_string("Actualizando…", YELLOW)
    VF->>GFX: gfx_draw_string("¡No lo apague!", RED)
    GFX->>LCD: Vaciado SPI / I80 / RGB

    loop Leer bloques de 1 024 bytes desde SD
        UA->>UA: esp_ota_write() o esp_partition_write()
        alt porcentaje cambiado
            UA->>VF: draw_progress(percent)
            VF->>GFX: gfx_rect(contorno de la barra, WHITE)
            VF->>GFX: gfx_fill_rect(relleno, GREEN)
            VF->>GFX: gfx_draw_string("42%", WHITE)
            GFX->>LCD: vaciado
        end
    end

    UA->>VF: draw_result(ok, "¡Éxito! Reiniciando...")
    VF->>GFX: gfx_fill_rect(área de borrado, BLACK)
    VF->>GFX: gfx_draw_string(msg, GREEN o RED)
    GFX->>LCD: vaciado

    UA->>UA: esp_restart()  o  draw_menu()
```

### Flujo de actualización del indicador SD

```mermaid
sequenceDiagram
    participant UA as factory_update_actions
    participant MS as factory_menu_system
    participant VF as factory_visual_feedback

    UA->>UA: probe_sd_files()
    Note over UA: establece sd_has_fw y sd_has_res

    UA->>MS: draw_menu()
    MS->>MS: draw_header()
    MS->>VF: draw_sd_indicators()
    Note over VF: lee sd_has_fw / sd_has_res\ndibuja las etiquetas FW / RES en la cabecera
    MS->>MS: draw_menu_items()
    MS->>MS: draw_button_hints()
    Note over MS: llama a draw_circle() + draw_check_mark()\ndesde este módulo
```

---

## 7. Dependencia de la capa gráfica

Todo el dibujo de este módulo termina llamando a través de `gfx.c`. La capa gráfica
proporciona cinco primitivas utilizadas aquí:

| Primitiva | Usado por |
|-----------|---------|
| `gfx_hline(x, y, w, color)` | `draw_circle`, `draw_check_mark`, renderizado interno de las funciones auxiliares de rect/cadena |
| `gfx_fill_rect(x, y, w, h, color)` | `draw_progress` (relleno de la barra + borrado del texto), `draw_result` (limpieza del área) |
| `gfx_rect(x, y, w, h, color)` | `draw_progress` (contorno de la barra) |
| `gfx_draw_string(x, y, str, fg, bg)` | `draw_flashing_screen`, `draw_progress`, `draw_result`, `draw_sd_indicators` |
| `gfx_clear(color)` | mediante `draw_header()` en `factory_menu_system` |

```mermaid
graph LR
    VF["factory_visual_feedback"]
    GFX["gfx.c\n(factory_graphics)"]
    SPI["ST7796 / ILI9341\n(controlador SPI)"]
    I80["RM68120 / ST7796-I80\n(paralelo I80)"]
    RGB["ST7262 / EK9716\n(paralelo RGB)"]

    VF -->|"gfx_hline\ngfx_fill_rect\ngfx_rect\ngfx_draw_string"| GFX
    GFX -->|"Placas SPI"| SPI
    GFX -->|"Placas I80"| I80
    GFX -->|"Placas RGB"| RGB
```

> La aplicación de fábrica **no** utiliza LVGL. Todo el renderizado se hace mediante
> llamadas directas a píxeles a través de
> `gfx.c`. Esto evita el montón (heap) y las dependencias de tareas de LVGL, y mantiene la app de
> recuperación ligera (< 100 KB de código) y determinista. Consulte
> [`display_drivers_spi.md`](display_drivers_spi.md),
> [`display_drivers_i80.md`](display_drivers_i80.md) y
> [`display_drivers_rgb.md`](display_drivers_rgb.md) para obtener detalles a nivel de controlador.

### Formato de color RGB565

`gfx.c` acepta todos los colores como RGB565 de 16 bits (`uint16_t`). `gfx_hline()` realiza
el intercambio de bytes internamente antes de escribir en el búfer de línea SPI/I80, por lo que
quien llama siempre pasa valores RGB565 nativos. Use la macro `GFX_RGB565(r, g, b)` definida en
`gfx.h`:

```c
#define GFX_RGB565(r, g, b) \
    (uint16_t)(((r & 0xF8) << 8) | ((g & 0xFC) << 3) | (b >> 3))
```

## 8. Integración de Snapshot

Cuando se define `ENABLE_SNAPSHOT`, el módulo factory_snapshot (activado por el botón
BOOT) puede capturar un volcado de píxeles `.raw` en la tarjeta SD en cualquier momento.
Dado que `gfx_snapshot_begin()` se engancha en la misma ruta de `gfx_flush()` que
utilizan todas las llamadas de dibujo de `gfx.c`, una instantánea tomada durante la
grabación captura una copia precisa del estado actual de la pantalla sin ningún código
de renderizado adicional.

```mermaid
sequenceDiagram
    participant BTN as ISR del botón BOOT
    participant FSN as factory_snapshot
    participant GFX as factory_graphics (gfx.c)
    participant SD as Tarjeta SD
    participant VF as factory_visual_feedback

    BTN->>FSN: snapshot_take()
    FSN->>GFX: gfx_snapshot_begin("/sdcard/snap.raw")
    Note over GFX: escribe la cabecera con el ancho y el alto\nrellena el archivo con píxeles negros\nactiva el modo de doble salida

    FSN->>VF: draw_flashing_screen() + draw_progress(last_percent)
    Note over VF: vuelve a renderizar el fotograma actual completo
    VF->>GFX: gfx_hline / gfx_fill_rect / …
    GFX->>SD: replica cada llamada a flush en el archivo .raw
    GFX-->>LCD: (también se envía a la pantalla como de costumbre)

    FSN->>GFX: gfx_snapshot_end()
    Note over GFX: cierra el archivo .raw\ndesactiva el modo de doble salida
```

### Requisito de renderizado seguro ante instantáneas

`draw_progress` está diseñado para **redibujar siempre el contorno de la barra** (no solo el relleno), de modo
que un redibujado completo provocado por `snapshot_take()` reproduzca la barra de progreso completa
sin rectángulos de relleno huérfanos:

```c
/* Always draw outline — required for consistent snapshot full-redraw */
gfx_rect(bar_x, bar_y, bar_w, bar_h, COLOR_WHITE);
/* Then draw proportional fill */
gfx_fill_rect(bar_x + 3, bar_y + 3, fill_w, bar_h - 6, COLOR_GREEN);
```

---

## 9. Lista de verificación de la portabilidad

Al añadir una nueva placa a la aplicación de fábrica:

```mermaid
flowchart TD
    A["Determine las dimensiones lógicas de la pantalla\n(¿nativas en vertical o apaisadas rotadas?)"] --> B
    B["Defina SCREEN_WIDTH / SCREEN_HEIGHT en main.c\n(orientación lógica tras la rotación)"] --> C
    C["Elija la familia de escalado\n(consulte la tabla del §5)"] --> D
    D["Defina FONT_WIDTH / FONT_HEIGHT\nBTN_CIRCLE_R\nMENU_START_Y / MENU_ITEM_H\nfórmula de STATUS_Y"] --> E
    E{"¿El ancho lógico es > ~500 px?"}
    E -->|"sí - lienzo ancho"| F["Use la prueba de impacto basada en el punto medio\nboundary_1_2 = (CX1 + CX2) / 2\nboundary_2_3 = (CX2 + CX3) / 2"]
    E -->|"no - lienzo estrecho"| G["Use la prueba de impacto SCREEN_WIDTH / 3"]
    F --> H["Verifique que draw_check_mark\nquepa dentro de BTN_CIRCLE_R\n(el mayor intervalo de píxeles ≤ 2 × r)"]
    G --> H
    H --> I["Genere la aplicación de fábrica\nGrabe y verifique visualmente todas las zonas"]
```

**Desplazamientos críticos a verificar en cada placa:**

| Comprobación | Qué buscar |
|-------|-----------------|
| Barra `draw_progress` | Totalmente visible; no recortada por `STATUS_Y` ni por la barra de botones |
| Texto `draw_result` | Visible en `SCREEN_HEIGHT/2 + 93`; sin solaparse con la barra de botones |
| Borde derecho de `draw_sd_indicators` | Las etiquetas alineadas a la derecha no exceden el ancho de la pantalla |
| Vértice de `draw_check_mark` | La fila de la unión se alinea con el centro visual de BTN_CIRCLE_R |
| Doble anillo de `draw_circle` | Los anillos en `BTN_CIRCLE_R` y `BTN_CIRCLE_R − 1` están ambos completamente en pantalla |
