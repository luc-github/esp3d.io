---
title: "Inicialización de la placa BSP — Pipeline de volcado de pantalla"
---

# Inicialización de la placa BSP — Pipeline de volcado de pantalla

## Introducción

El submódulo `bsp_board_initialization_display` implementa el **pipeline de volcado de pantalla de LVGL a hardware** para cada placa compatible. Es la estrecha interfaz entre el motor de renderizado de LVGL y el controlador del panel subyacente, y de él dependen:

- Transferir al panel de pantalla físico los búferes de dibujo de LVGL ya completados
- Avisar a LVGL cuando la transferencia por hardware se ha completado (para que pueda reutilizar el búfer)
- Capturar datos de píxeles sin procesar para la función opcional de captura de pantalla
- Gestionar la sincronización específica del bus (semáforos VSYNC para RGB, callbacks de ISR para SPI/I80)
- Reducir temporalmente el reloj de píxeles RGB durante el acceso al sistema de archivos de la tarjeta SD o de la memoria flash (`bsp_accessFs` / `bsp_releaseFs`)

Este módulo **no** gestiona la inicialización de LVGL, la asignación de búferes ni la entrada táctil: esas tareas corresponden a los módulos hermanos [bsp_board_initialization_lvgl](bsp_board_initialization_lvgl.md) y [bsp_board_initialization_touch](bsp_board_initialization_touch.md).

---

## Posición en la jerarquía BSP

```mermaid
graph TD
    HAL["Capa_Abstracción_Hardware (BSP)"]
    BI["bsp_board_initialization"]
    BID["bsp_board_initialization_display\n(módulo actual)"]
    BIL["bsp_board_initialization_lvgl"]
    BIT["bsp_board_initialization_touch"]
    BII["bsp_board_initialization_inputs"]
    DSP_SPI["bsp_display_drivers_spi"]
    DSP_I80["bsp_display_drivers_i80"]
    DSP_RGB["bsp_display_drivers_rgb"]

    HAL --> BI
    BI --> BID
    BI --> BIL
    BI --> BIT
    BI --> BII
    BID --> DSP_SPI
    BID --> DSP_I80
    BID --> DSP_RGB
```

Consulte [bsp_board_initialization.md](bsp_board_initialization.md) para ver la secuencia completa de inicialización de la placa que llama a este módulo.

---

## Placas y interfaces de pantalla admitidas

Cada placa dentro del alcance utiliza un bus físico distinto para controlar el controlador de su panel. El tipo de bus determina qué mecanismo de señalización de flush listo se emplea.

| Placa | Controlador de panel | Tipo de bus | Señal flush-ready |
|---|---|---|---|
| `esp32s3_8048s070c` | EK9716 | RGB Parallel | `disp_on_vsync_event` (semáforo de la ISR de VSYNC) |
| `esp32s3_bzm_tft35_gt911` | ST7796 | SPI | `notify_lvgl_flush_ready` (`on_color_trans_done`) |
| `esp32s3_hmi43v3` | RM68120 | Intel 8080 (I80) | `i80_flush_ready_cb` (callback del controlador) |
| `esp32s3_zx3d50ce02s_usrc_4832` | ST7796 i80 | Intel 8080 (I80) | `i80_flush_ready_cb` (callback del controlador) |
| `pibot_pendant_v1_0` | ILI9341 | SPI | `notify_lvgl_flush_ready` (`on_color_trans_done`) |

Para los detalles del controlador a nivel de hardware (comandos de inicialización del panel, reloj SPI, temporización RGB), consulte:
- [bsp_display_drivers_spi.md](bsp_display_drivers_spi.md)
- [bsp_display_drivers_i80.md](bsp_display_drivers_i80.md)
- [bsp_display_drivers_rgb.md](bsp_display_drivers_rgb.md)

---

## Arquitectura: tres variantes de canalización de flush

Las cinco placas comparten una única canalización lógica de flush; solo difieren en cómo el hardware indica a LVGL que la «transferencia se ha completado».

```mermaid
graph LR
    subgraph LVGL["LVGL (Core 1)"]
        RENDER["Motor de renderizado\nlv_refr_task"]
        FLUSH_CB["lvgl_flush_cb()"]
    end

    subgraph SPI_PATH["Ruta SPI\n(ILI9341 / ST7796 SPI)"]
        SPI_DRV["esp_lcd_panel_draw_bitmap()"]
        SPI_DONE["notify_lvgl_flush_ready()\non_color_trans_done ISR"]
    end

    subgraph I80_PATH["Ruta i80\n(RM68120 / ST7796 i80)"]
        I80_DRV["esp_lcd_panel_draw_bitmap()"]
        I80_DONE["i80_flush_ready_cb()\ncallback de vaciado del driver"]
    end

    subgraph RGB_PATH["Ruta RGB\n(EK9716)"]
        RGB_SEM["sem_gui_ready /\nsem_vsync_end"]
        RGB_DRV["esp_lcd_panel_draw_bitmap()"]
        RGB_VSYNC["disp_on_vsync_event()\nVSYNC ISR"]
    end

    RENDER -->|"búfer de dibujo listo"| FLUSH_CB
    FLUSH_CB -->|"placa SPI"| SPI_DRV --> SPI_DONE -->|"lv_display_flush_ready()"| RENDER
    FLUSH_CB -->|"placa I80"| I80_DRV --> I80_DONE -->|"lv_display_flush_ready()"| RENDER
    FLUSH_CB -->|"placa RGB"| RGB_SEM -->|"esperar VSYNC"| RGB_DRV --> RGB_VSYNC -->|"lv_display_flush_ready()"| RENDER
```

---

## Referencia de funciones principales

### `lvgl_flush_cb` — presente en todas las placas

**Firma** (todas las placas):
```c
static void lvgl_flush_cb(lv_display_t *disp, const lv_area_t *area, uint8_t *px_map);
```

Es la única función registrada en LVGL mediante `lv_display_set_flush_cb()`. LVGL la llama desde su tarea de renderizado siempre que un búfer de dibujo parcial está listo para enviarse a la pantalla.

**Responsabilidades, en orden**:

1. **Captura de instantánea** (condicional en `ESP3D_SNAPSHOT_FEATURE`): si hay una captura de pantalla en curso, los datos de píxeles del área de volcado actual se escriben en un archivo en fragmentos de 120 bytes antes de que los datos se envíen al panel.
2. **Intercambio de bytes de color** (`DISPLAY_SWAP_COLOR_FLAG`): intercambia opcionalmente el orden de bytes RGB565 en el propio sitio mediante `lv_draw_sw_rgb565_swap()` cuando el controlador del panel espera un orden de bytes distinto del formato interno de LVGL.
3. **Sincronización del tipo de bus** (solo RGB): libera `sem_gui_ready` y espera en `sem_vsync_end` para alinear la transferencia del mapa de bits con el pulso VSYNC de la pantalla (consulte la [sección específica de RGB](#disp_on_vsync_event--solo-placa-rgb)).
4. **Transferencia DMA**: llama a `esp_lcd_panel_draw_bitmap()` para enviar el búfer de píxeles al controlador del panel a través del bus físico.
5. **Señalización de volcado listo**: en las placas SPI e I80 la llamada a `lv_display_flush_ready()` **no** se hace aquí — se aplaza a un callback de ISR (`notify_lvgl_flush_ready` o `i80_flush_ready_cb`) que se activa cuando se completa la transferencia DMA. En la placa RGB, `lv_display_flush_ready()` se llama directamente al final de `lvgl_flush_cb` (después de la transferencia condicionada por VSYNC).

> ⚠️ **Regla de subprocesos de LVGL**: `lvgl_flush_cb` se ejecuta en el núcleo 1 dentro de la tarea de LVGL. La ruta de escritura de instantáneas usa un mutex de FreeRTOS (`g_snapshot.mutex`) con un `xSemaphoreTake(..., 0)` que no bloquea, para evitar detener la tarea de LVGL cuando el sistema de instantáneas no está disponible.

---

### `notify_lvgl_flush_ready` — solo placas SPI

**Placas**: `esp32s3_bzm_tft35_gt911`, `pibot_pendant_v1_0`

**Firma**:
```c
static bool notify_lvgl_flush_ready(esp_lcd_panel_io_handle_t panel_io,
                                    esp_lcd_panel_io_event_data_t *edata,
                                    void *user_ctx);
```

Registrado como el callback `on_color_trans_done` en el handle `esp_lcd_panel_io`. El controlador SPI LCD de ESP-IDF lo dispara desde su ISR cuando la transferencia DMA de un bitmap se completa. `user_ctx` transporta el puntero `lv_display_t *` establecido durante `init_lvgl()`.

```c
lv_display_flush_ready((lv_display_t *)user_ctx);
return false;  // no high-priority task woken
```

Esta llamada desbloquea el planificador de renderizado de LVGL para que pueda iniciar de inmediato el siguiente fotograma o el volcado parcial.

---

### `i80_flush_ready_cb` — solo placas I80

**Placas**: `esp32s3_hmi43v3`, `esp32s3_zx3d50ce02s_usrc_4832`

**Firma**:
```c
static void i80_flush_ready_cb(void);
```

Se pasa como puntero de función al controlador de pantalla I80 específico de la placa en el momento de la configuración (p. ej. `disp_rm68120_configure(&cfg, i80_flush_ready_cb)`). El controlador I80 lo invoca desde su ISR de transferencia completada. Dado que el wrapper del controlador I80 abstrae el tipo de callback, esta función no recibe parámetros y utiliza directamente el puntero `lvgl_display` estático del módulo:

```c
lv_display_flush_ready(lvgl_display);
```

Esto difiere de la ruta SPI, donde el puntero de la pantalla se pasa a través de `user_ctx`. Ambos mecanismos logran el mismo efecto: desbloquear la tarea de renderizado de LVGL una vez que el DMA termina.

---

### `disp_on_vsync_event` — solo placa RGB

**Placa**: `esp32s3_8048s070c`

**Firma**:
```c
static bool disp_on_vsync_event(esp_lcd_panel_handle_t panel,
                                const esp_lcd_rgb_panel_event_data_t *event_data,
                                void *user_data);
```

Se registra como callback del evento `.on_vsync` en el panel RGB mediante `esp_lcd_rgb_panel_register_event_callbacks()`. A diferencia de los paneles SPI/I80, los paneles RGB transmiten datos de píxeles de forma continua desde un único búfer de fotograma. Esto significa que una llamada a `esp_lcd_panel_draw_bitmap()` escribe en el búfer de escaneo activo; sin sincronización, el motor de escaneo DMA puede leer un búfer parcialmente actualizado, lo que provoca un desgarro visible.

El callback de VSYNC implementa un protocolo de dos semáforos:

| Paso | Tarea LVGL | ISR de VSYNC |
|---|---|---|
| 1 | Renderizado terminado, se llama a `lvgl_flush_cb` | — |
| 2 | `xSemaphoreGive(sem_gui_ready)` | — |
| 3 | `xSemaphoreTake(sem_vsync_end, MAX_DELAY)` — **bloquea** | — |
| 4 | — | `xSemaphoreTakeFromISR(sem_gui_ready)` — no bloqueante |
| 5 | — | `xSemaphoreGiveFromISR(sem_vsync_end)` — desbloquea LVGL |
| 6 | `esp_lcd_panel_draw_bitmap()` — seguro: el escaneo acaba de iniciar un nuevo fotograma | — |
| 7 | `lv_display_flush_ready()` | — |

El valor de retorno `BaseType_t high_task_awoken` permite a FreeRTOS realizar un cambio de contexto inmediato de vuelta a la tarea LVGL desde el contexto de la ISR si al dar `sem_vsync_end` se despertó una tarea de prioridad superior.

---

### `bsp_accessFs` / `bsp_releaseFs` — solo placa RGB

**Placa**: `esp32s3_8048s070c`
**Condicional**: `ESP3D_PATCH_FS_ACCESS_RELEASE`

```c
esp_err_t bsp_accessFs(void);
esp_err_t bsp_releaseFs(void);
```

En la placa RGB el reloj de píxeles (`DISPLAY_PCLK_FREQ_HZ`) y el reloj SPI de la SD/Flash comparten el enrutamiento de GPIO o el ancho de banda del bus. A la velocidad máxima del reloj de píxeles, el acceso concurrente al sistema de archivos SPI provoca corrupción de datos o bloqueos de DMA. Estas dos funciones son llamadas por `ESP3DFlash::accessFS()` y `ESP3DSd::accessFS()` (declaradas en `board_init.h`) para limitar el reloj de píxeles antes de una operación del sistema de archivos y restaurarlo después.

```c
esp_err_t bsp_accessFs(void) {
    // Reduce pixel clock to DISPLAY_PATCH_FS_FREQ_HZ
    esp_lcd_rgb_panel_set_pclk(disp_panel, DISPLAY_PATCH_FS_FREQ_HZ);
    vTaskDelay(pdMS_TO_TICKS(DISPLAY_PATCH_FS_DELAY_MS));  // let clock settle
    return ESP_OK;
}

esp_err_t bsp_releaseFs(void) {
    // Restore normal pixel clock
    esp_lcd_rgb_panel_set_pclk(disp_panel, DISPLAY_PCLK_FREQ_HZ);
    vTaskDelay(pdMS_TO_TICKS(DISPLAY_PATCH_FS_DELAY_MS));
    return ESP_OK;
}
```

Ambas funciones protegen contra un identificador `disp_panel` `NULL` (devuelven `ESP_OK` de forma silenciosa si el panel nunca se inicializó). El `vTaskDelay` tras el cambio de reloj permite que el PLL de la pantalla se estabilice antes de que comience el acceso al sistema de archivos o de que el renderizado se reanude.

---

## Diagramas de flujo de datos

### Canalización SPI (`pibot_pendant_v1_0`, `esp32s3_bzm_tft35_gt911`)

```mermaid
sequenceDiagram
    participant LVGL as Tarea de renderizado de LVGL (núcleo 1)
    participant FCB as lvgl_flush_cb()
    participant SNAP as Escritor de instantáneas (opcional)
    participant SPI as controlador SPI esp_lcd (DMA)
    participant ISR as notify_lvgl_flush_ready() [ISR]

    LVGL->>FCB: llamar con búfer de dibujo + área
    FCB->>SNAP: escribir píxeles a un archivo (si se está capturando)
    FCB->>FCB: rgb565_swap (si DISPLAY_SWAP_COLOR_FLAG)
    FCB->>SPI: esp_lcd_panel_draw_bitmap()
    Note over SPI: Transferencia DMA en curso
    SPI-->>ISR: callback on_color_trans_done
    ISR->>LVGL: lv_display_flush_ready()
    Note over LVGL: siguiente fotograma / volcado parcial programado
```

### Canalización Intel 8080 (`esp32s3_hmi43v3`, `esp32s3_zx3d50ce02s_usrc_4832`)

```mermaid
sequenceDiagram
    participant LVGL as Tarea de renderizado de LVGL (Core 1)
    participant FCB as lvgl_flush_cb()
    participant SNAP as Escritor de instantáneas (opcional)
    participant I80 as controlador esp_lcd I80 (DMA)
    participant ISR as i80_flush_ready_cb() [ISR]

    LVGL->>FCB: llamar con búfer de dibujo + área
    FCB->>SNAP: escribir píxeles a un archivo (si se está capturando)
    FCB->>FCB: rgb565_swap (si DISPLAY_SWAP_COLOR_FLAG)
    FCB->>I80: esp_lcd_panel_draw_bitmap()
    Note over I80: Transferencia DMA paralela I80
    I80-->>ISR: callback de transferencia completada
    ISR->>LVGL: lv_display_flush_ready()
```

### Canalización paralela RGB (`esp32s3_8048s070c`)

```mermaid
sequenceDiagram
    participant LVGL as Tarea de renderizado de LVGL (núcleo 1)
    participant FCB as lvgl_flush_cb()
    participant SNAP as Escritor de instantáneas (opcional)
    participant SEM as Par de semáforos
    participant RGB as Salida de barrido DMA del panel RGB
    participant VSYNC as disp_on_vsync_event() [ISR]

    LVGL->>FCB: llamada con búfer de dibujo + área
    FCB->>SNAP: escribir píxeles a un archivo (si se está capturando)
    FCB->>FCB: rgb565_swap (si DISPLAY_SWAP_COLOR_FLAG)
    FCB->>SEM: xSemaphoreGive(sem_gui_ready)
    FCB->>SEM: xSemaphoreTake(sem_vsync_end, MAX_DELAY)
    Note over FCB,SEM: BLOQUEADO - esperando el pulso de VSYNC
    RGB-->>VSYNC: se activa la ISR de VSYNC
    VSYNC->>SEM: TakeFromISR(sem_gui_ready)
    VSYNC->>SEM: GiveFromISR(sem_vsync_end)
    SEM-->>FCB: desbloqueado
    FCB->>RGB: esp_lcd_panel_draw_bitmap()
    FCB->>LVGL: lv_display_flush_ready()
```

> **Por qué importa la sincronización con VSYNC**: El motor DMA de RGB escanea de forma continua el búfer de fotogramas. Sin la puerta del semáforo, LVGL podría empezar a escribir nuevos píxeles en el mismo búfer que el DMA está leyendo en ese momento, produciendo un desgarro horizontal. El par de semáforos garantiza que la escritura del mapa de bits se realice inmediatamente después de un flanco de VSYNC, en el punto más seguro del período de fotograma.

---

## Integración de la función de instantánea

Cuando `ESP3D_SNAPSHOT_FEATURE` está activado en tiempo de compilación, cada implementación de `lvgl_flush_cb` incluye una ruta de captura de píxeles en línea. LVGL renderiza en modo parcial (área por área), por lo que la instantánea va acumulando datos a lo largo de varias llamadas a flush hasta que `captured_pixels >= expected_pixels`.

```mermaid
flowchart TD
    START["Se llama a lvgl_flush_cb()"]
    SNAP_CHECK{g_snapshot.ongoing?}
    MUTEX_TRY{"xSemaphoreTake\n(mutex, 0)"}
    WRITE["fwrite() en bloques de 120 bytes"]
    WRITE_ERR{¿Error de escritura?}
    COMPLETE{"captured_pixels\n≥ expected_pixels?"}
    DONE_SNAP["g_snapshot.ongoing = false\ng_snapshot.error = true/false"]
    CONTINUE["Intercambio de color + transferencia de bus\n(ruta normal de flush)"]

    START --> SNAP_CHECK
    SNAP_CHECK -->|No| CONTINUE
    SNAP_CHECK -->|Sí| MUTEX_TRY
    MUTEX_TRY -->|Error - omitir| CONTINUE
    MUTEX_TRY -->|Adquirido| WRITE
    WRITE --> WRITE_ERR
    WRITE_ERR -->|Sí - error establecido + abortar| DONE_SNAP
    WRITE_ERR -->|No| COMPLETE
    COMPLETE -->|Sí - captura completada| DONE_SNAP
    COMPLETE -->|No - quedan más áreas pendientes| CONTINUE
    DONE_SNAP --> CONTINUE
```

**Restricciones clave**:
- El mutex se toma de forma **no bloqueante** (`timeout = 0`) para garantizar que la tarea de LVGL nunca se detenga esperando el estado de la instantánea.
- Las escrituras en archivos usan bloques fijos de 120 bytes para permanecer dentro de los patrones de asignación seguros de pila y heap del ESP32 (consulte [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)).
- En caso de error, tanto `g_snapshot.error` como `g_snapshot.ongoing` se establecen para detener la captura sin provocar un bloqueo.
- El tamaño de píxel se determina en tiempo de ejecución a partir de `sizeof(lv_color_t)` (2 bytes para RGB565, 4 bytes para ARGB8888).

---

## Flujo del parche de acceso a FS RGB

Este flujo se aplica solo a las placas que utilizan la interfaz paralela RGB (`esp32s3_8048s070c`) cuando `ESP3D_PATCH_FS_ACCESS_RELEASE` está definido.

```mermaid
sequenceDiagram
    participant FS as ESP3DFlash / ESP3DSd
    participant BSP as bsp_accessFs / bsp_releaseFs
    participant RGB as Controlador de panel RGB (EK9716)

    FS->>BSP: bsp_accessFs()
    BSP->>RGB: esp_lcd_rgb_panel_set_pclk(DISPLAY_PATCH_FS_FREQ_HZ)
    BSP->>BSP: vTaskDelay - estabilización del reloj
    BSP-->>FS: ESP_OK
    FS->>FS: Lectura o escritura de la tarjeta SD / memoria flash
    FS->>BSP: bsp_releaseFs()
    BSP->>RGB: esp_lcd_rgb_panel_set_pclk(DISPLAY_PCLK_FREQ_HZ)
    BSP->>BSP: vTaskDelay - estabilización del reloj
    BSP-->>FS: ESP_OK
```

---

## Mapa de interacción de componentes

```mermaid
graph LR
    subgraph BSP["BSP de placa - board_init.c"]
        LFC["lvgl_flush_cb()"]
        VSYNC["disp_on_vsync_event()"]
        NLFR["notify_lvgl_flush_ready()"]
        I80CB["i80_flush_ready_cb()"]
        AFS["bsp_accessFs()\nbsp_releaseFs()"]
    end

    subgraph LVGL_LAYER["LVGL"]
        LDISP["lv_display_t"]
        LFR["lv_display_flush_ready()"]
    end

    subgraph DRIVERS["Controladores de pantalla"]
        SPI_DRV["disp_ili9341_spi\ndisp_st7796_spi"]
        I80_DRV["disp_rm68120\ndisp_st7796_i80"]
        RGB_DRV["disp_ek9716"]
    end

    subgraph FS_LAYER["Capa de sistema de archivos"]
        ESP3DFLASH["ESP3DFlash\nESP3DSd"]
    end

    LDISP -->|callback de vaciado| LFC
    LFC -->|Placas SPI| SPI_DRV
    LFC -->|Placas I80| I80_DRV
    LFC -->|Placa RGB después de la puerta VSYNC| RGB_DRV

    SPI_DRV -->|ISR on_color_trans_done| NLFR --> LFR
    I80_DRV -->|callback de transferencia finalizada| I80CB --> LFR
    RGB_DRV -->|ISR VSYNC| VSYNC
    VSYNC -->|libera sem_vsync_end| LFC
    LFC -->|Solo la placa RGB| LFR

    ESP3DFLASH -->|antes de la operación de FS| AFS
    AFS -->|limitación / restauración de set_pclk| RGB_DRV
```

---

## Protecciones de funciones en tiempo de compilación

| Macro de protección | Efecto en este módulo |
|---|---|
| `ESP3D_DISPLAY_FEATURE` | Toda la canalización de vaciado se compila solo cuando vale `1`. Si vale `0`, las funciones de acceso devuelven `NULL`. |
| `ESP3D_SNAPSHOT_FEATURE` | El bloque de captura de píxeles dentro de `lvgl_flush_cb` se compila condicionalmente. |
| `ESP3D_PATCH_FS_ACCESS_RELEASE` | `bsp_accessFs()` / `bsp_releaseFs()` se compilan solo cuando vale `1` (placas RGB). |
| `DISPLAY_SWAP_COLOR_FLAG` | Constante de configuración por placa; `0` omite por completo la llamada a `lv_draw_sw_rgb565_swap()`. |
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG` | Controla el número de búferes en `init_lvgl()` (módulo hermano); la ruta de vaciado es idéntica para búfer simple y búfer doble. |

---

## Restricciones de diseño clave

1. **Regla de un solo hilo de LVGL**: `lvgl_flush_cb` nunca debe bloquear la tarea de LVGL durante un tiempo no acotado. El mutex de la instantánea usa `xSemaphoreTake(..., 0)` (no bloqueante). En placas RGB, `xSemaphoreTake(sem_vsync_end, portMAX_DELAY)` está acotado por el período de refresco de la pantalla (típicamente 60 Hz → ≤ 17 ms).

2. **Seguridad en ISR**: `disp_on_vsync_event` y `notify_lvgl_flush_ready` se ejecutan en contexto de ISR. Solo usan primitivas FreeRTOS `FromISR`. `disp_on_vsync_event` devuelve `high_task_awoken` para permitir un cambio de contexto inmediato a la tarea de LVGL desbloqueada.

3. **Flush-ready debe llamarse exactamente una vez por vaciado**: el modo de renderizado parcial de LVGL llama repetidamente a `lvgl_flush_cb`. Cada llamada debe dar lugar a exactamente un `lv_display_flush_ready()` — ni una más, ni una menos. Omitirlo provoca un interbloqueo de LVGL; llamarlo dos veces corrompe el estado del renderizado.

4. **Guarda de `disp_panel` nulo en `bsp_accessFs`**: Ambas funciones de acceso al FS comprueban `if (!disp_panel) return ESP_OK` para gestionar con seguridad las llamadas durante el arranque inicial, antes de que el panel se inicialice.

5. **Sin asignación dinámica en la ruta de vaciado**: Los búferes de dibujo se asignan una sola vez durante `init_lvgl()` (vea [bsp_board_initialization_lvgl.md](bsp_board_initialization_lvgl.md)). En placas RGB se usa `MALLOC_CAP_SPIRAM` (se requiere PSRAM externa). En placas SPI/I80 se usa `MALLOC_CAP_DMA` (SRAM interna compatible con DMA). La ruta de vaciado en sí no realiza ninguna asignación dinámica.

---

## Documentación relacionada

| Documento | Relación |
|---|---|
| [bsp_board_initialization.md](bsp_board_initialization.md) | Módulo principal: secuencia completa de inicialización de la placa y punto de entrada `board_init()` |
| [bsp_board_initialization_lvgl.md](bsp_board_initialization_lvgl.md) | Hermano: inicialización de LVGL, asignación del búfer de dibujo, configuración del temporizador de tick |
| [bsp_board_initialization_touch.md](bsp_board_initialization_touch.md) | Hermano: inicialización del controlador táctil y `touch_read_cb` registrado en el mismo `lv_display_t` |
| [bsp_display_drivers_spi.md](bsp_display_drivers_spi.md) | Controladores de panel SPI (ILI9341, ST7796 SPI) — se llaman desde `board_init()` antes de `init_lvgl()` |
| [bsp_display_drivers_i80.md](bsp_display_drivers_i80.md) | Controladores de panel Intel 8080 (RM68120, ST7796 i80) |
| [bsp_display_drivers_rgb.md](bsp_display_drivers_rgb.md) | Controladores de panel paralelo RGB (EK9716) |
| [docs/architecture/display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | Referencia de arquitectura: arquitectura de controladores SPI frente a RGB, cálculo de orientación/rotación, resolución física frente a lógica |
| [docs/guides/esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Reglas de asignación de memoria relevantes para el dimensionamiento de búferes y los patrones de escritura por fragmentos |
