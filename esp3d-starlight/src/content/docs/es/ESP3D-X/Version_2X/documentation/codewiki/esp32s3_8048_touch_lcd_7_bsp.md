---
title: "ESP32S3 8048 Touch LCD 7 — Paquete de soporte de placa (BSP)"
---

# ESP32S3 8048 Touch LCD 7 — Paquete de soporte de placa (BSP)

El módulo `esp32s3_8048_touch_lcd_7_bsp` es la capa de abstracción de hardware de la placa **ESP32-S3 8048 Touch LCD 7"**: una placa de pantalla de 7 pulgadas 800 × 480 táctil capacitiva controlada por un controlador compatible con ST7262 a través de una interfaz paralela RGB de 16 bits. Inicializa todos los periféricos de hardware que requiere el firmware del mando, conecta LVGL con el panel RGB y el controlador táctil GT911, gestiona el expansor de E/S CH422G por I²C que proporciona la línea de selección de chip de la tarjeta SD, implementa un parche de reducción del reloj de píxeles para un acceso seguro al sistema de archivos y registra eventos de control personalizados de LVGL propios de la placa que consume la capa de interfaz de usuario.

Esta placa se distingue de sus hermanas de 4,3 y 5 pulgadas por su **panel de pantalla de 7 pulgadas**, su **expansor de E/S CH422G para el enrutado del CS de la SD** (no hay GPIO directo disponible) y el bus I²C compartido que transporta tanto el tráfico táctil como el del expansor. El módulo de placa principal está documentado en [esp32s3_8048_touch_lcd_7](esp32s3_8048_touch_lcd_7.md).

---

## Tabla de contenidos

1. [Descripción general del módulo](#1-descripción-general-del-módulo)
2. [Especificaciones de hardware](#2-especificaciones-de-hardware)
3. [Arquitectura](#3-arquitectura)
4. [Desglose de componentes](#4-desglose-de-componentes)
   - [board_init.c](#41-board_initc)
   - [control_event.h](#42-control_eventh)
   - [control_types.c](#43-control_typesc)
   - [Cabeceras de configuración](#44-cabeceras-de-configuración)
5. [Flujo de inicialización](#5-flujo-de-inicialización)
6. [Subsistema de pantalla](#6-subsistema-de-pantalla)
   - [Canalización paralela RGB](#61-canalización-paralela-rgb)
   - [Sincronización VSYNC](#62-sincronización-vsync)
   - [Búferes de dibujo de LVGL](#63-búferes-de-dibujo-de-lvgl)
   - [Compatibilidad con instantáneas](#64-compatibilidad-con-instantáneas)
7. [Subsistema táctil](#7-subsistema-táctil)
   - [Configuración de GT911](#71-configuración-del-gt911)
   - [Callback táctil y gestor de actividad](#72-callback-táctil-y-gestor-de-actividad)
8. [Integración de la tarjeta SD y del expansor de E/S](#8-integración-de-la-tarjeta-sd-y-del-expansor-de-es)
9. [Parche del reloj de píxeles para el acceso al sistema de archivos](#9-parche-del-reloj-de-píxel-para-el-acceso-al-sistema-de-archivos)
10. [Eventos de control personalizados](#10-eventos-de-control-personalizados)
11. [API pública](#11-api-pública)
12. [Marcas de funciones en tiempo de compilación](#12-banderas-de-funciones-en-tiempo-de-compilación)
13. [Módulos hermanos y referencias](#13-módulos-hermanos-y-referencias)

---

## 1. Descripción general del módulo

| Elemento | Valor |
|------|-------|
| **Nombre de la placa** | `ESP32S3-8048-TOUCH-LCD-7` |
| **MCU** | ESP32-S3 |
| **Pantalla** | ST7262, RGB565 paralelo de 16 bits, 800 × 480 px, 7 pulgadas |
| **Táctil** | Goodix GT911, capacitivo, I²C |
| **Expansor de E/S** | CH422G (I²C, bus compartido con el táctil) — CS de la tarjeta SD |
| **Almacenamiento** | Tarjeta SD mediante SPI2_HOST, CS activado a través de CH422G EXIO3 |
| **Controles físicos** | Ninguno (codificador, botones, interruptor y potenciómetro son NC) |
| **Directorio de origen** | `boards/esp32s3_8048_touch_lcd_7/components/bsp/` |
| **Archivos de origen clave** | `board_init.c`, `control_types.c` |
| **Cabeceras clave** | `board_init.h`, `board_config.h`, `control_event.h`, `control_types.h`, `tasks_def.h`, `disp_st7262_def.h`, `touch_gt911_def.h`, `disp_backlight_def.h` |

El BSP es el **único** lugar del firmware donde residen los detalles de E/S de hardware de esta placa. El resto del firmware (interfaz de usuario, host GCode, transportes de comunicación) es independiente del hardware y se dirige a la placa exclusivamente mediante la API pública que exponen `board_init.h` y los handles de LVGL devueltos por este módulo.

---

## 2. Especificaciones de hardware

### Pantalla

| Parámetro | Valor |
|-----------|-------|
| Controlador | ST7262 (RGB paralelo) |
| Interfaz | RGB565 paralelo de 16 bits (sin SPI) |
| Tamaño físico | 7 pulgadas |
| Resolución | 800 × 480 px |
| Reloj de píxeles (normal) | `DISPLAY_PCLK_FREQ_HZ` (definido en `board_config.h`) |
| Reloj de píxeles (acceso a FS) | `DISPLAY_PATCH_FS_FREQ_HZ` (reducido por seguridad de SD/flash) |
| Formato de color | RGB565 |
| Intercambio de bytes | Controlado por `DISPLAY_SWAP_COLOR_FLAG` |
| Ubicación del búfer de fotogramas | PSRAM (`fb_in_psram = true`) |
| Búfer de dibujo de LVGL | Sencillo o doble, asignado en SPIRAM (`MALLOC_CAP_SPIRAM`) |
| Modo de renderizado de LVGL | `LV_DISPLAY_RENDER_MODE_PARTIAL` |

### Retroiluminación

| Parámetro | Valor |
|-----------|-------|
| Control | PWM (LEDC) |
| Nivel predeterminado | `BACKLIGHT_DEFAULT_LEVEL_PCT` (definido en `board_config.h`) |

### Controlador táctil

| Parámetro | Valor |
|-----------|-------|
| Controlador | GT911 (capacitivo) |
| Interfaz | I²C |
| Bus compartido | Sí — el mismo bus I²C que el expansor CH422G |
| Intervalo de lectura | 10 ms (periodo del temporizador indev de LVGL) |
| Mapeo de coordenadas | `raw_x × DISPLAY_WIDTH_PX / gt911_get_x_max()` |

### Expansor de E/S (CH422G)

| Parámetro | Valor |
|-----------|-------|
| Interfaz | I²C (compartida con GT911) |
| Función | Enruta el CS de la tarjeta SD (EXIO3) — no hay GPIO directo disponible |
| Salida inicial | `0x2E & ~(1<<3)` = `0x26` — EXIO3 LOW, CS activado |
| Conmutación de CS necesaria | No — SPI2_HOST atiende solo a la tarjeta SD |

### Tarjeta SD

| Parámetro | Valor |
|-----------|-------|
| Host SPI | SPI2_HOST |
| Señal CS | CH422G EXIO3 (activo en bajo, activado una vez en la inicialización) |
| CLK / MOSI / MISO | GPIO directo (definido en `board_config.h`) |

### Controles físicos

Todos los GPIO de los controles físicos están establecidos en `GPIO_NUM_NC`. Esta placa no tiene botones, codificador, interruptor, zumbador ni potenciómetro físicos. El marco de eventos de control se conserva para que las capas superiores de la interfaz de usuario (compartidas entre todas las placas) se compilen y funcionen sin modificaciones.

---

## 3. Arquitectura

### Relaciones de alto nivel entre módulos

```mermaid
graph TD
    subgraph BSP["esp32s3_8048_touch_lcd_7_bsp"]
        BI[board_init.c]
        CT[control_types.c]
        CE[control_event.h]
    end

    subgraph HW_Drivers["Hardware_Peripheral_Drivers"]
        D_ST["disp_st7262\n(RGB panel driver)"]
        D_BL["disp_backlight\n(PWM backlight)"]
        T_GT["touch_gt911\n(I2C touch)"]
        B_I2C["bus_i2c\n(shared I2C bus)"]
        IO_CH["io_ch422g\n(I2C IO expander)"]
    end

    subgraph Platform["ESP-IDF / FreeRTOS"]
        LCD["esp_lcd_rgb_panel"]
        TIMER["esp_timer"]
        LEDC["LEDC / PWM"]
        I2C["controlador I2C"]
        SPIRAM["heap_caps (SPIRAM)"]
    end

    subgraph Framework["Core_Platform"]
        AM["activity_manager"]
        LOG["esp3d_log"]
        SNAP["esp3d_snapshot (opcional)"]
    end

    subgraph UI["UI_Framework"]
        LVGL["LVGL"]
        UIManager["UIManager / tft_ui_task"]
    end

    BI -->|configura| D_ST
    BI -->|configura| D_BL
    BI -->|utiliza| B_I2C
    BI -->|configura| IO_CH
    BI -->|configura| T_GT
    BI -->|registra el callback de VSYNC| LCD
    BI -->|crea el temporizador de tick| TIMER
    BI -->|asigna búferes desde| SPIRAM
    BI -->|llama a| AM
    BI -->|registra mediante| LOG
    BI -->|gancho de instantánea en flush| SNAP

    D_ST --> LCD
    D_BL --> LEDC
    T_GT --> I2C
    IO_CH --> I2C
    B_I2C --> I2C

    BI -->|crea lv_display_t| LVGL
    BI -->|crea lv_indev_t| LVGL
    CT -->|registra eventos personalizados| LVGL
    UIManager -->|adquiere el bloqueo, llama a lv_timer_handler| LVGL
    UIManager -->|llama a board_init| BI
```

### Flujo interno de datos del BSP

```mermaid
graph LR
    subgraph ISR["Contexto de ISR (VSYNC)"]
        VSYNC_ISR[disp_on_vsync_event]
    end
    subgraph LVGL_Task["Tarea LVGL - Núcleo 1"]
        FLUSH[lvgl_flush_cb]
        TICK[increase_lvgl_tick]
        TOUCH[touch_read_cb]
    end
    subgraph Semaphores
        SEM_GUI[sem_gui_ready]
        SEM_VSYNC[sem_vsync_end]
    end

    VSYNC_ISR -- "Tomar sem_gui_ready\nDar sem_vsync_end" --> SEM_VSYNC
    FLUSH -- "Dar sem_gui_ready" --> SEM_GUI
    FLUSH -- "Esperar sem_vsync_end" --> SEM_VSYNC
    FLUSH -- "esp_lcd_panel_draw_bitmap" --> PANEL[DMA del panel RGB]
    TICK -- "lv_tick_inc cada LVGL_TICK_PERIOD_MS" --> LVGL_CORE[temporizador principal de LVGL]
    TOUCH -- "touch_gt911_read" --> GT911[controlador GT911]
    TOUCH -- "activity_process_event" --> AM_TOUCH[activity_manager]
```

---

## 4. Desglose de componentes

### 4.1 `board_init.c`

El archivo de origen de inicialización central. Contiene todas las variables de estado interno y todas las funciones callback necesarias para manejar LVGL en esta placa.

#### Estado a nivel de módulo

| Variable | Tipo | Propósito |
|----------|------|---------|
| `lvgl_api_lock` | `_lock_t` | Mutex que protege las llamadas a la API de LVGL frente al acceso concurrente |
| `lvgl_display` | `lv_display_t *` | Manejador de la pantalla de LVGL |
| `lvgl_buf1` | `lv_color16_t *` | Búfer de dibujo principal de LVGL (SPIRAM) |
| `lvgl_buf2` | `lv_color16_t *` | Búfer de dibujo secundario (SPIRAM, solo en modo de doble búfer) |
| `lvgl_tick_timer` | `esp_timer_handle_t` | Temporizador periódico que controla `lv_tick_inc()` |
| `touch_indev` | `lv_indev_t *` | Manejador del dispositivo de entrada de LVGL para el GT911 |
| `disp_panel` | `esp_lcd_panel_handle_t` | Manejador del panel RGB ESP-LCD |
| `sem_vsync_end` | `SemaphoreHandle_t` | Semáforo binario: la ISR de VSYNC libera la canalización de volcado |
| `sem_gui_ready` | `SemaphoreHandle_t` | Semáforo binario: el volcado señala la preparación a la ISR de VSYNC |

#### Funciones

| Función | Ámbito | Descripción |
|----------|-------|-------------|
| `board_init()` | Público | Punto de entrada de más alto nivel: inicializa el gestor de actividad, la retroiluminación, el ST7262, el bus I²C, el CH422G, el GT911, LVGL y los eventos de control |
| `init_lvgl()` | Estático | Crea la pantalla de LVGL, asigna los búferes de dibujo en SPIRAM, registra el callback de volcado, inicia el temporizador de tick y crea el `indev` táctil |
| `init_touch_controller()` | Estático | Inicializa el bus I²C compartido, opcionalmente configura el CH422G (SD CS) y después configura el GT911 |
| `lvgl_flush_cb()` | Estático | Callback de volcado de LVGL: escritura opcional de instantánea → intercambio de color → sincronización con VSYNC → `draw_bitmap` → `flush_ready` |
| `disp_on_vsync_event()` | Estático (ISR) | ISR de VSYNC del panel RGB: se sincroniza con `lvgl_flush_cb` mediante el par de semáforos |
| `touch_read_cb()` | Estático | Callback de lectura del `indev` de LVGL: lee el GT911, mapea las coordenadas y gestiona la supresión del táctil de despertar |
| `increase_lvgl_tick()` | Estático | Callback de `esp_timer`: llama a `lv_tick_inc(LVGL_TICK_PERIOD_MS)` |
| `bsp_accessFs()` | Público (condicional) | Reduce el reloj de píxeles a `DISPLAY_PATCH_FS_FREQ_HZ` antes de las E/S de flash/SD |
| `bsp_releaseFs()` | Público (condicional) | Restaura el reloj de píxeles a `DISPLAY_PCLK_FREQ_HZ` después de las E/S de flash/SD |
| `get_lvgl_display()` | Público | Devuelve el manejador `lvgl_display` para su uso por `ESP3DXUi` |
| `get_lvgl_lock()` | Público | Devuelve `&lvgl_api_lock` para el acceso a LVGL seguro entre hilos |
| `get_touch_indev()` | Público | Devuelve el manejador `touch_indev` |
| `board_get_name()` | Público | Devuelve la cadena con el nombre de la placa (`BOARD_NAME_STR`) |
| `board_get_version()` | Público | Devuelve la cadena con la versión de la placa (`BOARD_VERSION_STR`) |

### 4.2 `control_event.h`

Define la estructura `control_event_t`, la carga útil común que se envía a través del sistema de eventos de LVGL para todos los eventos de entrada de hardware.

```c
typedef struct {
    lv_indev_t        *indev;           // LVGL input device that generated the event
    uint32_t           btn_id;          // Button / control index
    lv_indev_type_t    type;            // LVGL indev type (pointer, button, encoder…)
    control_family_t   family_id;       // Which hardware family generated the event
    int32_t            steps;           // Encoder step count (signed)
    uint32_t           press_duration;  // How long the control was held (ms)
} control_event_t;
```

Dado que todos los GPIO de control físicos son `GPIO_NUM_NC` en esta placa, los eventos `control_event_t` para `CONTROL_FAMILY_BUTTONS`, `CONTROL_FAMILY_SWITCH`, `CONTROL_FAMILY_ENCODER` y `CONTROL_FAMILY_POTENTIOMETER` solo los generan los controles virtuales emulados en la capa superior de la interfaz.

### 4.3 `control_types.c`

Declara y registra tres códigos de evento personalizados de LVGL además del conjunto integrado. Estos reciben IDs reales mediante `lv_event_register_id()` dentro de `control_events_init()`, que `board_init()` llama al final de su secuencia, después de que se haya ejecutado `lv_init()`.

| Evento | Propósito |
|-------|---------|
| `LV_EVENT_SWITCH_PRESSED` | Interruptor físico de 4 posiciones movido a una nueva posición |
| `LV_EVENT_SWITCH_RELEASED` | Interruptor físico de 4 posiciones liberado |
| `LV_EVENT_POTENTIOMETER_CHANGED` | Valor del potenciómetro analógico modificado |

Los tres se inicializan con el centinela `LV_EVENT_ALL` y solo reciben IDs válidos después de que se ejecute `control_events_init()`. El código que envía o recibe estos eventos no debe llamarse antes de que finalice `board_init()`.

### 4.4 Cabeceras de configuración

Todas las constantes de hardware están separadas en cabeceras específicas `*_def.h` para que `board_init.c` quede libre de números mágicos.

| Cabecera | Contenido |
|--------|---------|
| `board_config.h` | Todas las asignaciones de GPIO, frecuencias del reloj de píxeles, resolución de la pantalla, pines y frecuencia de I²C, pines de SD: el mapa de pines autoritativo único para esta placa |
| `tasks_def.h` | Tamaño de las pilas de las tareas de FreeRTOS, afinidades de núcleo, prioridades, `LVGL_TICK_PERIOD_MS` |
| `disp_st7262_def.h` | `disp_st7262_config_t` completo conectado desde `board_config.h`, incluidos los parámetros de temporización RGB |
| `touch_gt911_def.h` | `touch_gt911_config_t` completo conectado desde `board_config.h`, incluidos los indicadores de intercambio/espejado de ejes |
| `disp_backlight_def.h` | `backlight_config_t` conectado desde `board_config.h`, temporizador/canal/frecuencia/resolución del PWM |

---

## 5. Flujo de inicialización

```mermaid
sequenceDiagram
    participant App as app_main / ESP3DX::begin()
    participant BSP as board_init()
    participant AM  as activity_manager
    participant BL  as backlight
    participant DSP as disp_st7262_configure()
    participant TC  as init_touch_controller()
    participant I2C as bus_i2c_init()
    participant CH4 as io_ch422g_configure()
    participant GT9 as touch_gt911_configure()
    participant LVG as init_lvgl()
    participant CTRL as control_events_init()

    App->>BSP: board_init()
    BSP->>AM: activity_manager_init()
    AM-->>BSP: ESP_OK

    BSP->>BL: backlight_configure(&backlight_cfg)
    BL-->>BSP: ESP_OK
    BSP->>BL: backlight_set(0)   ← pantalla apagada durante la inicialización

    BSP->>DSP: disp_st7262_configure(&config, &disp_panel)
    DSP-->>BSP: manejador de disp_panel

    BSP->>TC: init_touch_controller()
    TC->>I2C: bus_i2c_init(I2C_PORT_IDX, SDA, SCL, freq)
    I2C-->>TC: ESP_OK
    TC->>CH4: io_ch422g_configure() ← EXIO3 LOW: SD CS activado
    CH4-->>TC: ESP_OK
    TC->>GT9: touch_gt911_configure(&config)
    GT9-->>TC: ESP_OK
    TC-->>BSP: ESP_OK

    BSP->>LVG: init_lvgl()
    LVG->>LVG: lv_init()
    LVG->>LVG: xSemaphoreCreateBinary × 2
    LVG->>LVG: registrar el callback disp_on_vsync_event
    LVG->>LVG: lv_display_create(800, 480)
    LVG->>LVG: heap_caps_malloc(SPIRAM) - buf1 [+ buf2]
    LVG->>LVG: lv_display_set_buffers / flush_cb / color_format
    LVG->>LVG: esp_timer_start_periodic (lvgl_tick)
    LVG->>LVG: lv_indev_create(POINTER) → touch_read_cb, periodo de 10 ms
    LVG-->>BSP: ESP_OK

    BSP->>BL: backlight_set(DEFAULT_LEVEL_PCT) ← pantalla encendida
    BSP->>CTRL: control_events_init()
    CTRL-->>BSP: IDs de eventos registrados
    BSP-->>App: ESP_OK
```

---

## 6. Subsistema de pantalla

### 6.1 Canalización paralela RGB

El panel ST7262 se controla a través de la interfaz paralela RGB del ESP32-S3. A diferencia de los paneles SPI, donde la transmisión de píxeles está controlada completamente por software, el motor DMA RGB envía los datos de píxeles de forma continua desde un búfer de fotogramas. La canalización del BSP desde LVGL hasta el panel es:

```mermaid
flowchart TD
    A["LVGL renderiza un área parcial\n(Núcleo 1 - tarea LVGL)"]
    B["Se invoca lvgl_flush_cb()\ncon el rectángulo del área + px_map"]
    C{"ESP3D_SNAPSHOT_FEATURE?"}
    D["Escribir píxeles en el archivo de instantánea\n(bloques de 120 bytes mediante fwrite)"]
    E{"DISPLAY_SWAP_COLOR_FLAG?"}
    F["lv_draw_sw_rgb565_swap()\nintercambia el orden de bytes R/B in situ"]
    G["xSemaphoreGive(sem_gui_ready)\nsenaliza la preparación a la ISR de VSYNC"]
    H["xSemaphoreTake(sem_vsync_end, MAX)\nbloquear hasta que se dispare VSYNC"]
    I["esp_lcd_panel_draw_bitmap()\nenvía el búfer al DMA del panel"]
    J["lv_display_flush_ready()\navisar a LVGL: renderizar la siguiente área"]
    K["disp_on_vsync_event() [ISR]\nxSemaphoreTake(sem_gui_ready)\nxSemaphoreGive(sem_vsync_end)"]

    A --> B --> C
    C -- sí --> D --> E
    C -- no  --> E
    E -- sí --> F --> G
    E -- no  --> G
    G --> H
    K -.->|desbloquea en un límite VSYNC seguro| H
    H --> I --> J
```

### 6.2 Sincronización VSYNC

Los paneles RGB en el ESP32-S3 transmiten datos de píxeles desde un único búfer de fotogramas compartido. Si LVGL escribe píxeles nuevos mientras se está emitiendo una línea de barrido, el desgarro de imagen es visible. El BSP lo evita con un par de semáforos binarios:

| Semáforo | Dirección | Función |
|-----------|-----------|------|
| `sem_gui_ready` | flush → ISR | Indica que el búfer de LVGL contiene datos nuevos listos para la transferencia DMA |
| `sem_vsync_end` | ISR → flush | Indica que la ventana de blanking de VSYNC se ha abierto — es seguro transferir |

`lvgl_flush_cb` da `sem_gui_ready` y a continuación se bloquea esperando `sem_vsync_end`. El ISR de VSYNC (`disp_on_vsync_event`) toma `sem_gui_ready` y da `sem_vsync_end`, liberando el flush exactamente en la ventana de blanking. Esto garantiza que cada transferencia DMA empiece en un límite de línea de barrido.

> **Restricción del ISR:** `disp_on_vsync_event` se ejecuta en contexto de interrupción. Utiliza `xSemaphoreTakeFromISR` / `xSemaphoreGiveFromISR` y devuelve el indicador `high_task_awoken` para que FreeRTOS pueda reprogramar las tareas si se ha desbloqueado una tarea de prioridad superior.

### 6.3 Búferes de dibujo de LVGL

Ambos búferes de dibujo se asignan desde SPIRAM (`MALLOC_CAP_SPIRAM`) para reservar la escasa DRAM interna para las pilas de FreeRTOS y el montón de objetos de LVGL.

| Indicador de compilación | Número de búferes | Comportamiento |
|------------|-------------|-----------|
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG = 0` | 1 × `DISP_BUF_SIZE_BYTES` | Búfer único — más sencillo, menor uso de PSRAM |
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG = 1` | 2 × `DISP_BUF_SIZE_BYTES` | Doble búfer — LVGL puede renderizar el siguiente área mientras el DMA está activo |

Ambos búferes usan `LV_DISPLAY_RENDER_MODE_PARTIAL`. LVGL divide la pantalla en franjas horizontales y llama a `lvgl_flush_cb` una vez por franja.

### 6.4 Compatibilidad con instantáneas

Cuando `ESP3D_SNAPSHOT_FEATURE` está activado, `lvgl_flush_cb` escribe los datos de píxeles en un archivo abierto (`g_snapshot.file`) para cada franja renderizada, y así construye una captura en bruto RGB565 de pantalla completa. La captura usa fragmentos de 120 bytes para ajustarse a las restricciones de DMA y de pila del ESP32-S3. La instantánea se marca como completa cuando `captured_pixels >= expected_pixels`.

---

## 7. Subsistema táctil

### 7.1 Configuración del GT911

El GT911 se inicializa mediante `touch_gt911_configure()` usando la configuración específica de la placa que está en `touch_gt911_def.h`. El rango de coordenadas nativo del GT911 puede diferir del del panel de 800 × 480; `touch_read_cb` lo normaliza en el momento de la lectura:

```c
x_px = raw_x × DISPLAY_WIDTH_PX  / touch_gt911_get_x_max();
y_px = raw_y × DISPLAY_HEIGHT_PX / touch_gt911_get_y_max();
```

El período del temporizador de lectura del indev de LVGL se fija en **10 ms** para un seguimiento táctil receptivo.

### 7.2 Callback táctil y gestor de actividad

```mermaid
flowchart TD
    T1["Se activa el temporizador de indev de LVGL (10 ms)"]
    T2["Se llama a touch_read_cb()"]
    T3["touch_gt911_read() → touch_data"]
    T4{"is_pressed?"}
    T5{"¿Primera pulsación (last_pressed_state == false)?"}
    T6["activity_process_event()"]
    T7{"¿La pantalla estaba inactiva?\n(devuelve false si se está despertando)"}
    T8["Marcar touch_consumed_for_wakeup = true\nNotificar RELEASED a LVGL\n(la pulsación de despertar se suprime)"]
    T9["Almacenar x/y mapeadas\nNotificar PRESSED a LVGL"]
    T10{"touch_consumed_for_wakeup?"}
    T11["Notificar RELEASED (arrastre ignorado\ndurante el ciclo de despertar)"]
    T12["Actualizar x/y, notificar PRESSED\n(arrastre en curso)"]
    T13["Liberación: activity_process_event()\nNotificar RELEASED a LVGL"]
    T14["Release: wake-up cycle ends\nReset touch_consumed_for_wakeup"]

    T1 --> T2 --> T3 --> T4
    T4 -- no --> T13 & T14
    T4 -- sí --> T5
    T5 -- yes (nueva pulsación) --> T6
    T5 -- no (mantenido pulsado) --> T10
    T6 --> T7
    T7 -- yes (despertando la pantalla) --> T8
    T7 -- no (pantalla activa) --> T9
    T10 -- sí --> T11
    T10 -- no --> T12
```

**Aislamiento del despertar:** El primer toque tras un período de inactividad despierta la pantalla, pero no se transmite a los widgets de LVGL. La bandera `touch_consumed_for_wakeup` impide que el gesto que despertó la pantalla active accidentalmente un botón o un elemento del menú. Los eventos táctiles posteriores dentro del mismo ciclo de pulsación y liberación también se suprimen hasta que se levanta el dedo.

---

## 8. Integración de la tarjeta SD y del expansor de E/S

La selección de chip de la tarjeta SD (`SD_CS`) no dispone de un GPIO directo del ESP32-S3 en esta placa; está conectada a **EXIO3** del expansor de E/S I²C CH422G. El expansor se inicializa dentro de `init_touch_controller()` cuando `ESP3D_SD_CARD_FEATURE` está habilitado, compartiendo el bus I²C que acaba de abrirse para el GT911.

```mermaid
sequenceDiagram
    participant TC  as init_touch_controller()
    participant I2C as bus_i2c
    participant CH4 as io_ch422g
    participant GT9 as touch_gt911
    participant SD  as Tarjeta SD (SPI)

    TC->>I2C: bus_i2c_init(port, SDA, SCL, freq)
    I2C-->>TC: ESP_OK  ← el bus compartido está listo

    TC->>CH4: io_ch422g_configure(CH422G_INITIAL_OUTPUT = 0x26)
    Note over CH4: EXIO3 = LOW  →  CS de SD activado (tarjeta seleccionada)
    CH4-->>TC: ESP_OK

    TC->>GT9: touch_gt911_configure()
    GT9-->>TC: ESP_OK

    Note over SD: La tarjeta SD está seleccionada de forma permanente mediante EXIO3
    Note over SD: SPI2_HOST no tiene ningún otro dispositivo - el CS nunca necesita conmutar
```

### Mapa de salidas CH422G

```
CH422G_INITIAL_OUTPUT = 0x2E & ~(1<<3)  →  0x26

Bit 1 (EXIO1) = 1  → Touch/LCD reset — HIGH  (no active reset pulse)
Bit 2 (EXIO2) = 1  → Touch/LCD reset — HIGH  (no active reset pulse)
Bit 3 (EXIO3) = 0  → SD CS           — LOW   (card permanently selected)
Bit 5 (EXIO5) = 1  → Reserved        — HIGH
```

> **Importante:** Esta constante debe coincidir entre `board_init.c` y el `main.c` de la aplicación de fábrica. Cualquier divergencia dejará la tarjeta SD deseleccionada y el montaje de la SD fallará.

---

## 9. Parche del reloj de píxel para el acceso al sistema de archivos

En placas con pantallas RGB en paralelo, el DMA SPI de la SD/flash y la señal del reloj de píxel RGB pueden provocar interferencias eléctricas que corrompen el búfer de fotogramas RGB o producen errores SPI. El BSP implementa un limitador del reloj de píxel controlado mediante `ESP3D_PATCH_FS_ACCESS_RELEASE`.

```mermaid
sequenceDiagram
    participant FS  as Capa de sistema de archivos\n(ESP3DFlash::accessFS / ESP3DSd::accessFS)
    participant BSP as BSP
    participant RGB as esp_lcd_rgb_panel

    FS->>BSP: bsp_accessFs()
    BSP->>RGB: esp_lcd_rgb_panel_set_pclk(DISPLAY_PATCH_FS_FREQ_HZ)
    BSP->>BSP: vTaskDelay(DISPLAY_PATCH_FS_DELAY_MS)  ← el panel vuelve a sincronizarse a un reloj más bajo
    BSP-->>FS: ESP_OK

    FS->>FS: Lectura o escritura en SD / flash

    FS->>BSP: bsp_releaseFs()
    BSP->>RGB: esp_lcd_rgb_panel_set_pclk(DISPLAY_PCLK_FREQ_HZ)
    BSP->>BSP: vTaskDelay(DISPLAY_PATCH_FS_DELAY_MS)  ← el panel vuelve a sincronizarse a un reloj normal
    BSP-->>FS: ESP_OK
```

Ambas funciones se protegen frente a un identificador de panel `NULL`: devuelven `ESP_OK` de inmediato si la pantalla no se ha inicializado, de modo que la capa del sistema de archivos puede llamarlas sin condiciones.

> Consulte [`docs/architecture/display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) para conocer la arquitectura del controlador RGB subyacente y una explicación completa del motivo del parche del reloj de FS.

---

## 10. Eventos de control personalizados

`control_types.c` registra tres códigos de evento LVGL personalizados a nivel de placa. Permiten que la aplicación superior envíe eventos de entrada de hardware mediante la API estándar de LVGL `lv_event_send()` / `lv_obj_add_event_cb()`, incluso para tipos de entrada que no tienen un equivalente integrado en LVGL.

| Variable global | Propósito |
|----------------|---------|
| `LV_EVENT_SWITCH_PRESSED` | Se envía cuando un interruptor de 4 posiciones pasa a una posición nueva |
| `LV_EVENT_SWITCH_RELEASED` | Se envía cuando se suelta el interruptor |
| `LV_EVENT_POTENTIOMETER_CHANGED` | Se envía cuando cambia el valor de un potenciómetro analógico |

Los tres se inicializan a `LV_EVENT_ALL` (centinela no válido) en el ámbito del archivo y reciben identificadores válidos de `lv_event_register_id()` cuando se llama a `control_events_init()`. Esta función se llama al final de `board_init()`, después de que `lv_init()` se haya ejecutado dentro de `init_lvgl()`.

Dado que esta placa no tiene interruptor, codificador ni potenciómetro físicos, estos eventos se definen para mantener la compatibilidad de API con el código compartido de la capa superior y no se generarán desde ninguna interrupción de hardware.

---

## 11. API pública

Todos los símbolos siguientes están declarados en `board_init.h`.

### `board_init()`

```c
esp_err_t board_init(void);
```

Inicialización de la placa de más alto nivel. Coordina todo el arranque del hardware en orden de dependencias. Debe llamarse una vez antes de usar cualquier API de LVGL o de hardware.

Devuelve `ESP_OK` si tiene éxito, o el código de error del primer subsistema que falle.

---

### `bsp_accessFs()`

```c
esp_err_t bsp_accessFs(void);
```

Limita el reloj de píxeles RGB a `DISPLAY_PATCH_FS_FREQ_HZ` y espera `DISPLAY_PATCH_FS_DELAY_MS` antes de una operación del sistema de archivos. Es llamado por `ESP3DFlash::accessFS()` y `ESP3DSd::accessFS()`.

Solo se compila cuando `ESP3D_PATCH_FS_ACCESS_RELEASE` está activado. Devuelve `ESP_OK` inmediatamente si `disp_panel` es `NULL`.

---

### `bsp_releaseFs()`

```c
esp_err_t bsp_releaseFs(void);
```

Restaura el reloj de píxel RGB a `DISPLAY_PCLK_FREQ_HZ` después de que se complete una operación del sistema de archivos. Debe emparejarse con cada llamada a `bsp_accessFs()`.

Se compila solo cuando `ESP3D_PATCH_FS_ACCESS_RELEASE` está habilitado.

---

### `get_lvgl_display()`

```c
lv_display_t *get_lvgl_display(void);
```

Devuelve el identificador de pantalla LVGL creado durante `board_init()`. Lo utiliza `tft_ui_task` en [UI Framework](UI_Framework_and_Screens.md). Devuelve `NULL` cuando `ESP3D_DISPLAY_FEATURE` está deshabilitado.

---

### `get_lvgl_lock()`

```c
_lock_t *get_lvgl_lock(void);
```

Devuelve un puntero al mutex de la API de LVGL. La tarea de UI adquiere este bloqueo alrededor de todas las llamadas a la API `lv_*` para protegerse del acceso concurrente de otras tareas. Devuelve `NULL` cuando `ESP3D_DISPLAY_FEATURE` está deshabilitado.

---

### `get_touch_indev()`

```c
lv_indev_t *get_touch_indev(void);
```

Devuelve el identificador del dispositivo de entrada táctil de LVGL. Solo se compila cuando `ESP3D_TOUCH_FEATURE` está activado.

---

### `board_get_name()` / `board_get_version()`

```c
const char *board_get_name(void);
const char *board_get_version(void);
```

Devuelve las cadenas de identificación de la placa definidas en `board_config.h`. Se usan en la salida de registro y en las pantallas de información del sistema.

---

### `control_events_init()`

```c
void control_events_init(void);
```

Registra los tres identificadores de eventos personalizados de LVGL. Se llama automáticamente desde `board_init()` — no se debe llamar directamente.

---

## 12. Banderas de funciones en tiempo de compilación

| Bandera | Efecto al activarla |
|------|---------------------|
| `ESP3D_DISPLAY_FEATURE` | Activa toda la canalización de pantalla + LVGL |
| `ESP3D_TOUCH_FEATURE` | Activa la inicialización del GT911, el registro de `lv_indev` y `touch_read_cb` |
| `ESP3D_BRIGHTNESS_CONTROL_FEATURE` | Activa el control PWM de la retroiluminación mediante `disp_backlight` |
| `ESP3D_SD_CARD_FEATURE` | Activa la inicialización del CH422G y la activación del CS de la SD (EXIO3 a LOW) |
| `ESP3D_PATCH_FS_ACCESS_RELEASE` | Activa la limitación del reloj de píxeles durante las E/S del sistema de archivos |
| `ESP3D_SNAPSHOT_FEATURE` | Activa la captura de píxeles durante el volcado en un archivo SD |
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG` | Reserva un segundo búfer de dibujo en la SPIRAM para LVGL |
| `DISPLAY_SWAP_COLOR_FLAG` | Añade un paso de intercambio de bytes RGB565 en `lvgl_flush_cb` |

---

## 13. Módulos hermanos y referencias

### Otros submódulos BSP de esta placa

| Submódulo | Documentación | Propósito |
|------------|--------------|---------|
| Aplicación de fábrica | [esp32s3_8048_touch_lcd_7_factory](esp32s3_8048_touch_lcd_7_factory.md) | Partición de recuperación: grabación OTA, actualización de los recursos de la UI, menú navegable con la pantalla táctil |
| Scripts de compilación | [esp32s3_8048_touch_lcd_7_build_scripts](esp32s3_8048_touch_lcd_7_build_scripts.md) | Matriz de variantes, automatización de la compilación, generación de recursos |

### Módulos BSP relacionados (misma canalización RGB)

| Placa | Pantalla | Panel | CH422G | Parche FS | Doc |
|-------|---------|-------|--------|----------|-----|
| **esp32s3_8048_touch_lcd_7** | 7" 800×480 | ST7262 | **Sí** | Sí | *(este documento)* |
| esp32s3_8048s043c | 4.3" 800×480 | ST7262 | Sí | Sí | [esp32s3_8048s043c](esp32s3_8048s043c.md) |
| esp32s3_8048s050c | 5" 800×480 | ST7262 | Sí | Sí | [esp32s3_8048s050c](esp32s3_8048s050c.md) |
| esp32s3_8048s070c | 7" 800×480 | ST7262 | Sí | Sí | [esp32s3_8048s070c](esp32s3_8048s070c.md) |
| esp32s3_4827s043c | 4.3" 480×272 | ILI9485 | No | Sí | [esp32s3_4827s043c_bsp](esp32s3_4827s043c_bsp.md) |

> **Diferencia clave respecto a `esp32s3_8048s043c/050c/070c`:** Esas placas conectan el CS de la SD a un GPIO directo. Esta placa lo conecta a través del EXIO3 del CH422G, lo que requiere inicializar el expander I²C antes de cualquier acceso a la SD y mantener el CS activado durante toda la vida de la aplicación.

### Consumidores ascendentes

| Consumidor | Usa de este BSP |
|----------|-------------------|
| [Marco de UI](UI_Framework_and_Screens.md) — `esp3d_x_ui.cpp` | `get_lvgl_display()`, `get_lvgl_lock()`, `get_touch_indev()` |
| [Capa de almacenamiento](Storage_and_Configuration.md) — `ESP3DFlash`, `ESP3DSd` | `bsp_accessFs()`, `bsp_releaseFs()` |
| [Plataforma principal](Core_Platform_and_Infrastructure.md) — `main.cpp` | `board_init()`, `board_get_name()`, `board_get_version()` |

### Referencias cruzadas

- **Controladores de hardware** que consume este BSP: [Hardware_Peripheral_Drivers](Hardware_Peripheral_Drivers.md)
- **Arquitectura del controlador de pantalla** (RGB en paralelo, orientación, motivo del parche de FS): [`docs/architecture/display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)
- **Restricciones de LVGL y modelo de tareas de la UI**: [`docs/architecture/screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)
- **Restricciones de memoria** (uso de la SPIRAM, presupuesto de DRAM): [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)

---

## a14: `lv_conf.h` para LVGL 9.6

`components/bsp/lv_conf.h` se ha regenerado a partir de la plantilla de LVGL 9.6.0 (`Configuration file for v9.6.0`), y los archivos sdkconfig establecen `CONFIG_LV_CONF_SKIP=n` para que este archivo se utilice realmente (consulte [Board_Support_Packages.md](Board_Support_Packages.md)). Se conservan los valores del proyecto (`LV_MEM_SIZE` 48 KB, posiciones de los monitores), `LV_USE_COLOR_FILTER` vale 0 (no se usan filtros de color: la respuesta al pulsar es un estilo local más oscuro, consulte [ui_components.md](ui_components.md)). `LV_COLOR_DEPTH` ya no se define en el archivo: LVGL toma `CONFIG_LV_COLOR_DEPTH`, o 16 de forma predeterminada.
