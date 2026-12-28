---
title: "Inicialización de la placa BSP — Subsistema LVGL"
---

# Inicialización de la placa BSP — Subsistema LVGL

Este documento cubre la **capa de inicialización de LVGL** del Board Support Package (BSP). Describe cómo cada placa compatible pone en marcha la biblioteca gráfica LVGL: asignación del búfer de fotogramas, configuración del temporizador de tick, conexión del volcado (flush) de la pantalla y registro de los dispositivos de entrada. Es un submódulo de [`bsp_board_initialization.md`](bsp_board_initialization.md).

---

## Tabla de contenidos

1. [Propósito](#1-propósito)
2. [Posición en la jerarquía del BSP](#2-posición-en-la-jerarquía-del-bsp)
3. [Placas compatibles](#3-placas-compatibles)
4. [Funciones principales](#4-funciones-principales)
   - [`init_lvgl()`](#41-init_lvgl)
   - [`increase_lvgl_tick()`](#42-increase_lvgl_tick)
5. [Flujo de inicialización de LVGL](#5-flujo-de-inicialización-de-lvgl)
6. [Variantes de interfaz de pantalla](#6-variantes-de-la-interfaz-de-pantalla)
   - [Paneles SPI](#61-paneles-spi)
   - [Paneles Intel 8080 (i80)](#62-paneles-intel-8080-i80)
   - [Paneles paralelos RGB](#63-paneles-rgb-en-paralelo)
7. [Estrategia de asignación del búfer de fotogramas](#7-estrategia-de-asignación-del-búfer-de-fotogramas)
8. [Temporizador de tick](#8-temporizador-de-tick)
9. [Registro de dispositivos de entrada](#9-registro-de-dispositivos-de-entrada)
10. [Integración con el Activity Manager](#10-integración-con-el-activity-manager)
11. [Integración con la función de instantáneas](#11-integración-de-la-función-snapshot)
12. [Accesorios exportados](#12-accesorios-exportados)
13. [Integración con el bucle de tareas de LVGL](#13-integración-con-el-bucle-de-la-tarea-de-lvgl)
14. [Matriz de comparación de placas](#14-matriz-de-comparación-de-placas)
15. [Concurrencia y seguridad de hilos](#15-concurrencia-y-seguridad-de-hilos)
16. [Módulos relacionados](#16-módulos-relacionados)

---

## 1. Propósito

El módulo `bsp_board_initialization_lvgl` se encarga de una sola cosa: dejar LVGL en un **estado listo para renderizar** después de que el hardware físico de la pantalla se haya inicializado. Concretamente:

- Llama a `lv_init()` para inicializar la biblioteca LVGL.
- Crea el objeto lógico `lv_display_t` de LVGL y lo vincula al manejador del panel de hardware.
- Asigna los búferes de dibujo en la región de memoria más adecuada (IRAM/PSRAM con capacidad DMA o SPIRAM) y configura el canal de renderizado parcial de LVGL.
- Instala un `esp_timer` periódico que llama a `lv_tick_inc()` para avanzar el reloj interno de milisegundos de LVGL.
- Conecta el mecanismo de finalización del volcado (flush) correspondiente a la placa (callback SPI, callback de ISR i80 o semáforo VSYNC RGB) para que se llame a `lv_display_flush_ready()` de LVGL en el momento adecuado.
- Registra todos los dispositivos de entrada lógicos (`lv_indev_t`) —táctil, botones, codificador, interruptor y potenciómetro— según los indicadores de funciones de la placa.

No **gestiona** el controlador del hardware de la pantalla (gestionado en la sección de pantalla de [`bsp_board_initialization.md`](bsp_board_initialization.md)) ni el del controlador táctil. Esas capas se ejecutan primero; `init_lvgl()` consume sus manejadores ya inicializados.

---

## 2. Posición en la jerarquía del BSP

```mermaid
graph TD
    HAL["Capa de abstracción de hardware (BSP)"]
    BI["bsp_board_initialization"]
    LVGL["bsp_board_initialization_lvgl ← módulo actual"]
    DISP["bsp_board_initialization_display"]
    TOUCH["bsp_board_initialization_touch"]
    INPUTS["bsp_board_initialization_inputs"]
    CTRL["bsp_control_events"]
    DRV_SPI["display_drivers_spi"]
    DRV_I80["display_drivers_i80"]
    DRV_RGB["display_drivers_rgb"]
    TC["bsp_touch_controllers"]

    HAL --> BI
    BI --> LVGL
    BI --> DISP
    BI --> TOUCH
    BI --> INPUTS
    BI --> CTRL
    DISP --> DRV_SPI
    DISP --> DRV_I80
    DISP --> DRV_RGB
    TOUCH --> TC

    style LVGL fill:#4a90d9,color:#fff,stroke:#2c5f8a
```

`board_init()` (en [`bsp_board_initialization.md`](bsp_board_initialization.md)) orquesta el orden de las llamadas:

```
activity_manager_init()
→ backlight_configure()          [optional, ESP3D_BRIGHTNESS_CONTROL_FEATURE]
→ <display driver configure>     (display driver layer)
→ init_touch_controller()        (touch layer)
→ init_lvgl()                    ← THIS MODULE
→ control_events_init()          (control events layer)
→ backlight_set(default level)   [optional]
```

`init_lvgl()` debe ejecutarse **después** de que se inicialicen el controlador de pantalla y el controlador táctil, porque consulta sus identificadores.

---

## 3. Placas compatibles

| ID de placa | Controlador de pantalla | Interfaz | CI táctil | Entradas adicionales |
|---|---|---|---|---|
| `esp32s3_8048s070c` | EK9716 | Paralelo RGB | GT911 | — |
| `esp32s3_bzm_tft35_gt911` | ST7796 | SPI | GT911 | — |
| `esp32s3_hmi43v3` | RM68120 | Intel 8080 | FT5x06 | — |
| `esp32s3_zx3d50ce02s_usrc_4832` | ST7796 i80 | Intel 8080 | FT5x06 | — |
| `pibot_pendant_v1_0` | ILI9341 | SPI | FT6336U | Botones (3), Codificador, Interruptor (4 posiciones), Potenciómetro |

---

## 4. Funciones principales

### 4.1 `init_lvgl()`

**Firma:** `static esp_err_t init_lvgl(void)`  
**Ámbito:** `static` — interno en el `board_init.c` de cada placa.

Esta función realiza la secuencia completa de configuración de LVGL. Se llama una vez durante `board_init()` y devuelve `ESP_OK` si tiene éxito o un código `esp_err_t` concreto si falla. Cualquier fallo es fatal: `board_init()` propaga el error y el firmware no arranca.

**Responsabilidades:**

| Paso | API de LVGL / ESP-IDF | Notas |
|---|---|---|
| 1. Inicialización de la biblioteca | `lv_init()` | Debe ser la primera llamada a LVGL |
| 2. Obtener el identificador del panel | Función getter específica de la placa | p. ej. `ili9341_spi_get_panel_handle()` |
| 3. Crear la pantalla | `lv_display_create(W, H)` | Objeto lógico de pantalla |
| 4. Asignar el búfer o los búferes | `heap_caps_malloc()` | DMA o SPIRAM según la placa |
| 5. Configurar los búferes | `lv_display_set_buffers()` | Modo de renderizado parcial |
| 6. Establecer el formato de color | `lv_display_set_color_format()` | Siempre `LV_COLOR_FORMAT_RGB565` |
| 7. Establecer el callback de volcado | `lv_display_set_flush_cb()` | Apunta a `lvgl_flush_cb` |
| 8. Crear el temporizador de tick | `esp_timer_create()` + `esp_timer_start_periodic()` | Se activa cada `LVGL_TICK_PERIOD_MS` ms |
| 9. Registrar el mecanismo de fin de volcado | Específico de la interfaz | Callback SPI / ISR i80 / semáforo VSYNC RGB |
| 10. Registrar los dispositivos de entrada | `lv_indev_create()` por dispositivo | El táctil siempre está presente si `ESP3D_TOUCH_FEATURE` |

### 4.2 `increase_lvgl_tick()`

**Firma:** `static void increase_lvgl_tick(void *arg)`  
**Llamado por:** el callback periódico de `esp_timer` — se ejecuta en una tarea de temporizador de alta prioridad, **no** en la tarea de LVGL.

```c
static void increase_lvgl_tick(void *arg)
{
    lv_tick_inc(LVGL_TICK_PERIOD_MS);
}
```

Esta es la función más sencilla del módulo. Avanza el contador monotónico de milisegundos de LVGL. LVGL la utiliza internamente para las animaciones, el rebote (debouncing) y la programación de temporizadores. El periodo del temporizador (`LVGL_TICK_PERIOD_MS`) está definido en `tasks_def.h` y suele ser de **5 ms**.

> ⚠️ **Restricción crítica:** `lv_tick_inc()` es la única API de LVGL cuya llamada es segura desde fuera de la tarea de LVGL. Todas las demás llamadas a LVGL requieren tener retenido `lvgl_api_lock`. Esta función, deliberadamente, no toma el bloqueo.

---

## 5. Flujo de inicialización de LVGL

```mermaid
flowchart TD
    START([board_init invocado]) --> ACT[activity_manager_init]
    ACT --> BL[backlight_configure\najustar el brillo a 0]
    BL --> DRVCFG[Configuración del controlador de pantalla\np. ej. ili9341_spi_configure]
    DRVCFG --> TCH[init_touch_controller]
    TCH --> INIT_LVGL

    subgraph INIT_LVGL["init_lvgl()"]
        direction TB
        LI[lv_init]
        LI --> PH[Obtener el identificador del panel\ndel controlador de pantalla]
        PH --> CD[lv_display_create W x H píxeles]
        CD --> ALLOC

        subgraph ALLOC["Asignación de búfer"]
            direction LR
            SB[Búfer único\nheap_caps_malloc buf1]
            DB[Doble búfer\nheap_caps_malloc buf1 y buf2]
            SB -.->|DISPLAY_USE_DOUBLE_BUFFER_FLAG| DB
        end

        ALLOC --> SBF[lv_display_set_buffers\nmodo de renderizado PARTIAL]
        SBF --> SCF[lv_display_set_color_format RGB565]
        SCF --> SFC[lv_display_set_flush_cb lvgl_flush_cb]
        SFC --> TIMER[esp_timer_create más start\nincrease_lvgl_tick cada N ms]
        TIMER --> FLUSH_DONE

        subgraph FLUSH_DONE["Mecanismo de Flush-Done"]
            direction TB
            SPI_CB["SPI: registrar on_color_trans_done\n→ notify_lvgl_flush_ready"]
            I80_CB["i80: registrar i80_flush_ready_cb\n→ lv_display_flush_ready"]
            RGB_SEM["RGB: registrar on_vsync\n→ par de semáforos VSYNC"]
        end

        FLUSH_DONE --> INDEV[Registrar lv_indev_t\ntáctil / botones / codificador / interruptor / potenciómetro]
        INDEV --> DONE([return ESP_OK])
    end

    INIT_LVGL --> CEI[control_events_init]
    CEI --> BL2[backlight_set al nivel predeterminado]
    BL2 --> FINISH([board_init completado])
```

---

## 6. Variantes de la interfaz de pantalla

Los tres tipos de bus de pantalla se gestionan dentro de `init_lvgl()`, pero la señalización de finalización del volcado (flush) difiere de forma significativa.

### 6.1 Paneles SPI

**Placas:** `esp32s3_bzm_tft35_gt911` (ST7796), `pibot_pendant_v1_0` (ILI9341)

En SPI, la capa `esp_lcd` de ESP-IDF proporciona un callback `on_color_trans_done` que se dispara desde la ISR de SPI cuando se completa una transferencia DMA.

```mermaid
sequenceDiagram
    participant LVGL as Tarea LVGL
    participant FCB as lvgl_flush_cb
    participant HW as Hardware DMA SPI
    participant ISR as ISR de on_color_trans_done
    participant NLF as notify_lvgl_flush_ready

    LVGL->>FCB: lv_timer_handler activa el flush
    FCB->>HW: esp_lcd_panel_draw_bitmap()
    Note over HW: Transferencia DMA en curso
    HW-->>ISR: Interrupción de transferencia completada
    ISR->>NLF: Se ejecuta el callback
    NLF->>LVGL: lv_display_flush_ready(disp)
    Note over LVGL: El siguiente ciclo de renderizado puede comenzar
```

El callback se registra en `init_lvgl()`:

```c
const esp_lcd_panel_io_callbacks_t cbs = {
    .on_color_trans_done = notify_lvgl_flush_ready,
};
esp_lcd_panel_io_register_event_callbacks(io_handle, &cbs, lvgl_display);
```

El callback en sí es mínimo — simplemente reenvía la notificación flush-ready a LVGL utilizando el identificador de pantalla pasado como `user_ctx`:

```c
static bool notify_lvgl_flush_ready(esp_lcd_panel_io_handle_t panel_io,
                                    esp_lcd_panel_io_event_data_t *edata,
                                    void *user_ctx)
{
    lv_display_t *disp = (lv_display_t *)user_ctx;
    lv_display_flush_ready(disp);
    return false;
}
```

### 6.2 Paneles Intel 8080 (i80)

**Placas:** `esp32s3_hmi43v3` (RM68120), `esp32s3_zx3d50ce02s_usrc_4832` (ST7796 i80)

El controlador del bus i80 notifica al BSP mediante un puntero directo a un callback void (no un `esp_lcd_panel_io_callbacks_t`), que el BSP registra cuando configura el controlador de pantalla. El módulo del controlador de pantalla llama a `i80_flush_ready_cb()` desde su contexto de ISR.

```mermaid
sequenceDiagram
    participant LVGL as Tarea LVGL
    participant FCB as lvgl_flush_cb
    participant DRV as Controlador de pantalla i80
    participant ISR as ISR de fin de DMA
    participant CB as i80_flush_ready_cb

    LVGL->>FCB: lv_timer_handler activa el flush
    FCB->>DRV: esp_lcd_panel_draw_bitmap()
    Note over DRV: Transferencia DMA de i80
    DRV-->>ISR: Transferencia completada
    ISR->>CB: i80_flush_ready_cb()
    CB->>LVGL: lv_display_flush_ready(lvgl_display)
```

El callback utiliza directamente el puntero estático `lvgl_display` a nivel de módulo (no tiene `user_ctx`):

```c
static void i80_flush_ready_cb(void)
{
    lv_display_flush_ready(lvgl_display);
}
```

> Esto es la razón por la que `lvgl_display` debe inicializarse antes de que el controlador de pantalla realice ninguna transferencia. En la práctica, `i80_flush_ready_cb` solo se activa después de que `init_lvgl()` haya establecido `lvgl_display`.

### 6.3 Paneles RGB en paralelo

**Placa:** `esp32s3_8048s070c` (EK9716)

Los paneles RGB transmiten datos de píxeles de forma continua desde un único búfer de fotogramas compartido. LVGL escribe los tiles renderizados en ese búfer mientras el panel está escaneando activamente; sin sincronización, esto provoca un desgarro visible. La solución es una **pareja de semáforos VSYNC**:

| Semáforo | Dirección | Significado |
|---|---|---|
| `sem_gui_ready` | LVGL → ISR | LVGL indica que ha terminado de escribir el tile |
| `sem_vsync_end` | ISR → LVGL | El ISR indica que ha llegado el período de blanking del VSYNC |

```mermaid
sequenceDiagram
    participant LVGL as Tarea LVGL (núcleo 1)
    participant FCB as lvgl_flush_cb
    participant PANEL as DMA del panel RGB
    participant ISR as disp_on_vsync_event (ISR)

    Note over PANEL: Escaneo continuo del búfer de fotogramas
    LVGL->>FCB: Tesela renderizada lista, volcado activado
    FCB->>FCB: Opcional: lv_draw_sw_rgb565_swap
    FCB->>sem_gui_ready: xSemaphoreGive (tesela lista)
    ISR-->>sem_gui_ready: xSemaphoreTakeFromISR (espera la tesela)
    Note over ISR: Comienza el intervalo de blanking de VSYNC
    ISR->>sem_vsync_end: xSemaphoreGiveFromISR
    FCB->>sem_vsync_end: xSemaphoreTake (bloquea hasta VSYNC)
    FCB->>PANEL: esp_lcd_panel_draw_bitmap (ventana segura)
    FCB->>LVGL: lv_display_flush_ready
```

Ambos semáforos se crean como semáforos binarios en `init_lvgl()`:

```c
sem_vsync_end = xSemaphoreCreateBinary();
sem_gui_ready = xSemaphoreCreateBinary();
```

El callback de VSYNC se registra en el panel RGB:

```c
esp_lcd_rgb_panel_event_callbacks_t cbs = {
    .on_vsync = disp_on_vsync_event,
};
esp_lcd_rgb_panel_register_event_callbacks(disp_panel, &cbs, NULL);
```

> ⚠️ **Nota sobre la memoria:** En `esp32s3_8048s070c`, los búferes de dibujo se asignan desde **SPIRAM** (`MALLOC_CAP_SPIRAM`) porque el gran búfer de fotogramas RGB agota la IRAM con capacidad DMA. Todas las demás placas usan `MALLOC_CAP_DMA`.

---

## 7. Estrategia de asignación del búfer de fotogramas

LVGL funciona en **modo de renderizado parcial** (`LV_DISPLAY_RENDER_MODE_PARTIAL`). Renderiza un mosaico rectangular cada vez en el búfer de dibujo y después lo envía al hardware. Por lo tanto, el dimensionamiento de los búferes equilibra el uso de memoria frente a la frecuencia de envío.

```mermaid
graph LR
    subgraph "Cálculo del tamaño del búfer"
        direction TB
        W["DISPLAY_WIDTH_PX"]
        L["DISPLAY_BUFFER_LINES_NB\no DISP_BUF_SIZE_BYTES"]
        C["sizeof(lv_color16_t) = 2 bytes"]
        W --> SIZE["draw_buf_size\n= W x Líneas x 2"]
        L --> SIZE
        C --> SIZE
    end

    subgraph "Selección de la región de memoria"
        direction TB
        DMA["MALLOC_CAP_DMA\nSPI y placas i80"]
        PSRAM["MALLOC_CAP_SPIRAM\nPlaca RGB: solo 8048s070c"]
    end

    subgraph "Número de búferes"
        direction TB
        SINGLE["Búfer único\nbuf2 = NULL"]
        DOUBLE["Doble búfer\nDISPLAY_USE_DOUBLE_BUFFER_FLAG"]
    end

    SIZE --> DMA
    SIZE --> PSRAM
    DMA --> SINGLE
    DMA --> DOUBLE
    PSRAM --> SINGLE
    PSRAM --> DOUBLE
```

**Doble búfer** (`DISPLAY_USE_DOUBLE_BUFFER_FLAG`) permite a LVGL renderizar en un búfer mientras el DMA transfiere el otro, lo que mejora el rendimiento a costa de duplicar el consumo de memoria del búfer de dibujo.

Se comprueban y registran todos los fallos de asignación:

```c
lvgl_buf1 = heap_caps_malloc(draw_buf_size, MALLOC_CAP_DMA);
if (!lvgl_buf1) {
    esp3d_log_e("Failed to allocate draw buffer 1");
    return ESP_ERR_NO_MEM;
}
```

Si falla la asignación del segundo búfer cuando el doble búfer está activado, `lvgl_buf1` se libera antes de salir para evitar una fuga de memoria.

---

## 8. Temporizador de tick

LVGL necesita un contador de milisegundos de incremento monótono para hacer funcionar los temporizadores, las animaciones y el antirrebote de las entradas.

```mermaid
sequenceDiagram
    participant ET as esp_timer (tarea de alta prioridad)
    participant TK as increase_lvgl_tick
    participant LV as Internos de LVGL
    participant UIT as tft_ui_task
    participant LH as lv_timer_handler

    loop Cada LVGL_TICK_PERIOD_MS (normalmente 5 ms)
        ET->>TK: dispara el callback
        TK->>LV: lv_tick_inc(LVGL_TICK_PERIOD_MS)
    end

    loop Bucle de la tarea de UI (retardo adaptativo de ~5-100 ms)
        UIT->>LH: lv_timer_handler()
        LH->>LV: comprueba con lv_tick_get() los temporizadores vencidos
        LH-->>UIT: devuelve los ms hasta el siguiente temporizador vencido
    end
```

El temporizador se crea y se inicia una sola vez en `init_lvgl()`:

```c
const esp_timer_create_args_t lvgl_tick_timer_args = {
    .callback = &increase_lvgl_tick,
    .name     = "lvgl_tick"
};
esp_timer_create(&lvgl_tick_timer_args, &lvgl_tick_timer);
esp_timer_start_periodic(lvgl_tick_timer, LVGL_TICK_PERIOD_MS * 1000); // period in µs
```

`LVGL_TICK_PERIOD_MS` está definido en `tasks_def.h`. El `esp_timer` se dispara desde una tarea FreeRTOS dedicada con prioridad alta, de forma independiente a la tarea de LVGL. Esto garantiza que el reloj de LVGL avance incluso cuando se retrase `lv_timer_handler()`.

---

## 9. Registro de dispositivos de entrada

Los dispositivos de entrada se registran al final de `init_lvgl()`. Se crea cada dispositivo de entrada de LVGL (`lv_indev_t`), se establecen su tipo y su callback de lectura, y se vincula a la pantalla lógica.

```mermaid
graph TD
    INIT[fin de init_lvgl]

    subgraph "Todas las placas con ESP3D_TOUCH_FEATURE"
        T["lv_indev_create\nlv_indev_set_type → LV_INDEV_TYPE_POINTER\nlv_indev_set_read_cb → touch_read_cb\nperiodo del temporizador de lectura = 10 ms"]
    end

    subgraph "solo pibot_pendant_v1_0"
        B["LV_INDEV_TYPE_BUTTON\nbutton_read_cb\n3 puntos virtuales en -1,-1"]
        E["LV_INDEV_TYPE_ENCODER\nencoder_read_cb\nLimitación adaptativa de velocidad"]
        SW["LV_INDEV_TYPE_BUTTON\nswitch_read_cb\n4 puntos virtuales en -1,-1"]
        P["LV_INDEV_TYPE_POINTER\npotentiometer_read_cb\nUmbral ADC adaptativo"]
    end

    INIT --> T
    INIT --> B
    INIT --> E
    INIT --> SW
    INIT --> P
```

**La frecuencia de sondeo táctil** se fija explícitamente en 10 ms (anulando el periodo de refresco predeterminado de LVGL) para evitar perder ciclos rápidos de pulsación y liberación:

```c
lv_timer_set_period(lv_indev_get_read_timer(touch_indev), 10);
```

**Los dispositivos de botón e interruptor** usan `LV_INDEV_TYPE_BUTTON` con coordenadas de punto virtuales `{-1, -1}`: los eventos se envían directamente a la pantalla activa mediante `lv_obj_send_event()`, omitiendo el mecanismo de hit-test de LVGL. Las implementaciones de los callbacks de lectura están en [`bsp_board_initialization_inputs.md`](bsp_board_initialization_inputs.md).

**El codificador** emplea un modelo de velocidad adaptativo: se mide el intervalo entre eventos y se compara con tres umbrales de velocidad (`ENCODER_SPEED_THRESHOLD_SLOW/NORMAL/FAST_MS`), seleccionando intervalos mínimos de 80 / 40 / 20 / 10 ms. Se envían como máximo 5 eventos por cada llamada al callback de lectura para evitar sobrecargar LVGL.

**El potenciómetro** emplea un umbral ADC adaptativo: se aplica un umbral más alto (`POT_WAKE_THRESHOLD_MAPPED`) después de un periodo de inactividad configurable (`POT_INACTIVITY_THRESHOLD_MS`) para suprimir las oscilaciones de ruido del ADC cuando no se gira el potenciómetro. La detección de cambio de dirección reduce el umbral durante el uso activo para lograr una respuesta rápida.

---

## 10. Integración con el Activity Manager

Todos los callbacks de lectura de entrada se integran con `activity_manager` para implementar un flujo de atenuación de la pantalla y despertar. El patrón es consistente en todos los tipos de entrada:

```mermaid
flowchart TD
    READ[Leer el estado bruto del hardware]
    TRANSITION{State transition\ndetected?}
    PROCESS[activity_process_event]
    WAKEUP{Returns false?\nSystem was sleeping}
    CONSUME[Consume event\ndata.state = RELEASED\nSet consumed_for_wakeup = true]
    NORMAL[Report event normally\ndata.state = PRESSED or KEY]
    RELEASE_CHECK{Release of a\nconsumed press?}
    IGNORE[Ignore release\nClear consumed_for_wakeup]
    REPORT_RELEASE[Report release normally\ncall activity_process_event]
    NOOP[Report current state only\nno activity notification]

    READ --> TRANSITION
    TRANSITION -->|Sin transición| NOOP
    TRANSITION -->|Nueva pulsación o tecla| PROCESS
    PROCESS --> WAKEUP
    WAKEUP -->|Sí - pulsación de despertar| CONSUME
    WAKEUP -->|No - pulsación normal| NORMAL
    TRANSITION -->|Liberación| RELEASE_CHECK
    RELEASE_CHECK -->|Sí - se consumió| IGNORE
    RELEASE_CHECK -->|No - liberación normal| REPORT_RELEASE
```

El invariante clave: **el primer toque/pulsación después de un despertar se consume y nunca se reenvía a LVGL**. Esto evita interacciones accidentales con la interfaz de usuario cuando el usuario solo pretende despertar la pantalla. La variable estática `touch_consumed_for_wakeup` (y `button_consumed_for_wakeup[]` para placas con varios botones) controla esto entre las invocaciones del callback de lectura.

---

## 11. Integración de la función Snapshot

Cuando `ESP3D_SNAPSHOT_FEATURE` está activado en tiempo de compilación, `lvgl_flush_cb` intercepta los datos de píxeles a medida que se envían y los escribe en un archivo. Esto captura el contenido bruto del framebuffer sin una operación de lectura DMA por separado.

```mermaid
flowchart LR
    FCB[Se llama a lvgl_flush_cb] --> SNP{¿g_snapshot.ongoing?}
    SNP -->|No| SKIP[Continuar con\nel vaciado normal]
    SNP -->|Sí| MUTEX[xSemaphoreTake\ng_snapshot.mutex timeout=0]
    MUTEX -->|No adquirido| SKIP
    MUTEX -->|Adquirido| WRITE[Escribir los datos de píxeles\nen bloques de 120 bytes\nen g_snapshot.file]
    WRITE --> CHECK{bytes_written\n== total_bytes?}
    CHECK -->|Error o ferror| ERR[Establecer el indicador de error\nBorrar el indicador ongoing]
    CHECK -->|OK| COUNT[Incrementar captured_pixels]
    COUNT --> COMPLETE{captured_pixels\n>= expected_pixels?}
    COMPLETE -->|Sí| DONE[Borrar el indicador ongoing\ninstantánea completada]
    COMPLETE -->|No| REL[xSemaphoreGive\nseguir capturando]
    DONE --> REL
    ERR --> REL
    REL --> SKIP
```

La instantánea se escribe en **bloques de 120 bytes** para evitar asignaciones grandes en la pila dentro del callback de volcado. El mutex se toma de forma no bloqueante (`timeout = 0`) para que un volcado perdido no detenga la tarea de LVGL; en ese caso, el bloque se omite silenciosamente.

Para más detalles sobre la máquina de estados de la instantánea (`g_snapshot`, `snapshot_state_t`), consulte la cabecera de instantáneas del BSP en `boards/pibot_pendant_v1_0/components/bsp/esp3d_snapshot.h`.

---

## 12. Accesorios exportados

El `board_init.c` de cada placa expone un conjunto de funciones C `extern` que permiten a la capa superior de la interfaz (`ESP3DXUi`, `tft_ui_task`) interactuar con LVGL sin depender de las estáticas internas:

| Función | Devuelve | Protección | Propósito |
|---|---|---|---|
| `get_lvgl_display()` | `lv_display_t *` | `ESP3D_DISPLAY_FEATURE` | El objeto de pantalla lógico de LVGL |
| `get_lvgl_lock()` | `_lock_t *` | `ESP3D_DISPLAY_FEATURE` | Bloqueo de exclusión mutua para todas las llamadas a la API de LVGL |
| `get_touch_indev()` | `lv_indev_t *` | `ESP3D_TOUCH_FEATURE` | Identificador del dispositivo de entrada táctil |
| `get_button_indev()` | `lv_indev_t *` | `ESP3D_HARDWARE_BUTTONS_FEATURE` | Dispositivo de entrada de botones (solo pibot) |
| `get_encoder_indev()` | `lv_indev_t *` | `ESP3D_HARDWARE_ENCODER_FEATURE` | Dispositivo de entrada del codificador (solo pibot) |
| `get_switch_indev()` | `lv_indev_t *` | `ESP3D_HARDWARE_SWITCH_FEATURE` | Dispositivo de entrada de interruptores (solo pibot) |
| `get_potentiometer_indev()` | `lv_indev_t *` | `ESP3D_HARDWARE_POTENTIOMETER_FEATURE` | Dispositivo de entrada del potenciómetro (solo pibot) |

Todos los accesorios devuelven `NULL` cuando `ESP3D_DISPLAY_FEATURE` está deshabilitado o cuando la marca de función correspondiente no está definida, lo que permite a los llamantes comprobar la disponibilidad del hardware en tiempo de ejecución.

---

## 13. Integración con el bucle de la tarea de LVGL

Después de que `board_init()` devuelve el control, `ESP3DXUi` lanza `tft_ui_task` (definida en `main/display/esp3d_x_ui.cpp`). Esta tarea es el **único contexto** que llama a `lv_timer_handler()`.

```mermaid
sequenceDiagram
    participant BI as board_init()
    participant XUI as ESP3DXUi
    participant UIT as tft_ui_task (Core 1)
    participant LOCK as lvgl_api_lock
    participant LH as lv_timer_handler
    participant TICK as increase_lvgl_tick (ISR del temporizador)

    BI->>BI: init_lvgl() se completa
    Note over BI: LVGL listo, temporizador de tick en marcha
    BI-->>XUI: board_init devuelve ESP_OK
    XUI->>UIT: xTaskCreatePinnedToCore (Core 1)

    loop Cada 5-100 ms (adaptativo)
        TICK->>TICK: lv_tick_inc(LVGL_TICK_PERIOD_MS)
        UIT->>LOCK: _lock_acquire(lvgl_lock)
        UIT->>UIT: esp3dXValues.handle()
        UIT->>LH: lv_timer_handler()
        LH-->>UIT: ms hasta el siguiente temporizador
        UIT->>LOCK: _lock_release(lvgl_lock)
        UIT->>UIT: vTaskDelay(clamped 5-100 ms)
    end
```

La tarea `tft_ui_task` también notifica la secuencia de arranque mediante `notifyFirstFrameRendered()` tras el primer ciclo de renderizado completo, lo que desbloquea cualquier lógica de inicio que deba esperar a que la pantalla sea visible.

---

## 14. Matriz de comparación de placas

| Propiedad | `8048s070c` | `bzm_tft35_gt911` | `hmi43v3` | `zx3d50ce02s` | `pibot_pendant_v1_0` |
|---|---|---|---|---|---|
| Interfaz de pantalla | RGB | SPI | i80 | i80 | SPI |
| Controlador de pantalla | EK9716 | ST7796 | RM68120 | ST7796 i80 | ILI9341 |
| Mecanismo de finalización de flush | Semáforos VSYNC | Callback de DMA SPI | Callback de ISR i80 | Callback de ISR i80 | Callback de DMA SPI |
| Memoria de búfer | SPIRAM | DMA IRAM | DMA IRAM | DMA IRAM | DMA IRAM |
| Doble búfer | Configurable | Configurable | Configurable | Configurable | Configurable |
| CI táctil | GT911 | GT911 | FT5x06 | FT5x06 | FT6336U |
| Escalado de coordenadas táctiles | Escala a DISPLAY_W/H | Directo | Directo | Directo | Directo |
| Botones registrados | — | — | — | — | 3 |
| Codificador registrado | — | — | — | — | ✓ |
| Interruptor de 4 posiciones registrado | — | — | — | — | ✓ |
| Potenciómetro registrado | — | — | — | — | ✓ |
| IO Expander requerido | — | — | TCA9554 | — | — |
| `bsp_accessFs/releaseFs` | ✓ Limitación de PCLK | — | — | — | — |

### `bsp_accessFs` / `bsp_releaseFs` (solo panel RGB)

Cuando `ESP3D_PATCH_FS_ACCESS_RELEASE` está activado en `esp32s3_8048s070c`, los accesos a la tarjeta SD reducen el reloj de píxeles del panel RGB a `DISPLAY_PATCH_FS_FREQ_HZ` para evitar conflictos de bus, y después lo restauran a `DISPLAY_PCLK_FREQ_HZ` al liberar. Se aplica una breve `vTaskDelay` tras cada transición. Estas funciones son llamadas por la capa de sistema de archivos y no forman parte de `init_lvgl()` en sí.

---

## 15. Concurrencia y seguridad de hilos

```mermaid
graph TD
    subgraph "Core 0"
        C0["Network / BT / Serial tasks\n(no LVGL access)"]
    end

    subgraph "Core 1"
        UIT["tft_ui_task\nlv_timer_handler - requires lock\nesp3dXValues.handle - requires lock"]
    end

    subgraph "Timer task (prioridad alta)"
        TK["increase_lvgl_tick\nlv_tick_inc - no lock needed\nISR-safe by LVGL design"]
    end

    subgraph "Contexto de ISR"
        ISR1["SPI on_color_trans_done\n→ lv_display_flush_ready\nISR-safe LVGL call"]
        ISR2["i80_flush_ready_cb\n→ lv_display_flush_ready\nISR-safe LVGL call"]
        ISR3["disp_on_vsync_event\n→ xSemaphoreGiveFromISR\nFreeRTOS ISR API only"]
    end

    LOCK["lvgl_api_lock\n_lock_t (C11 mutex)"]

    UIT -->|adquirir antes / liberar después| LOCK
    TK -.->|no se requiere bloqueo| LOCK
    ISR1 -.->|Llamada a LVGL segura para ISR| LOCK
    ISR2 -.->|Llamada a LVGL segura para ISR| LOCK
    ISR3 -.->|no se ha realizado ninguna llamada a LVGL| LOCK
```

**Reglas para desarrolladores:**

1. **`lv_tick_inc()`** — es seguro llamarla desde cualquier contexto, incluida una ISR, sin necesidad de bloqueo.
2. **`lv_display_flush_ready()`** — LVGL la documenta como segura desde el contexto de una ISR.
3. **Todas las demás API `lv_*`** — deben llamarse con `lvgl_api_lock` retenido (`_lock_acquire` / `_lock_release`).
4. **Nunca llame a LVGL desde `board_init()`** en sí — `init_lvgl()` configura las estructuras, pero no inicia el bucle de renderizado. `tft_ui_task` no se ha iniciado en ese punto, por lo que no se necesita ningún bloqueo durante la inicialización.
5. **No realice operaciones pesadas dentro de los callbacks de lectura de entrada** — se ejecutan dentro de `lv_timer_handler()` mientras retienen el bloqueo de LVGL, lo que afecta directamente a la tasa de fotogramas. Consulte las restricciones de LVGL en `CLAUDE.md`.

---

## 16. Módulos relacionados

| Módulo | Relación |
|---|---|
| [`bsp_board_initialization.md`](bsp_board_initialization.md) | Principal — orquesta `init_lvgl()` dentro de `board_init()` |
| [`bsp_display_drivers_spi.md`](bsp_display_drivers_spi.md) | Dependencia — proporciona los identificadores de panel ILI9341 / ST7796 y de IO que consume `init_lvgl()` |
| [`bsp_display_drivers_i80.md`](bsp_display_drivers_i80.md) | Dependencia — proporciona los identificadores de panel RM68120 / ST7796-i80 y la notificación de flush-ready |
| [`bsp_display_drivers_rgb.md`](bsp_display_drivers_rgb.md) | Dependencia — proporciona el identificador de panel RGB EK9716 |
| [`bsp_touch_controllers.md`](bsp_touch_controllers.md) | Dependencia — controladores GT911, FT5x06, FT6336U inicializados antes de `init_lvgl()` |
| [`bsp_physical_inputs.md`](bsp_physical_inputs.md) | Dependencia — controladores `phy_buttons`, `phy_encoder`, `phy_switch`, `phy_potentiometer` |
| [`bsp_control_events.md`](bsp_control_events.md) | Hermano — define `control_event_t`, códigos de evento personalizados de LVGL usados en los callbacks de entrada |
| [`bsp_io_expanders.md`](bsp_io_expanders.md) | Dependencia — el expander TCA9554 en `hmi43v3` debe estar activo antes del táctil y la pantalla |
| [`bsp_bus_drivers.md`](bsp_bus_drivers.md) | Dependencia — controlador de bus I2C (`bus_i2c_init`) usado por la inicialización del controlador táctil |
| [`bsp.md`](bsp.md) | Descripción general del BSP de nivel superior — mapa completo de la capa de abstracción de hardware |
| [`docs/architecture/display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | Referencia de arquitectura — modelo de controladores SPI frente a RGB, cálculo de orientación, convenciones de píxeles de `gfx.c` |
