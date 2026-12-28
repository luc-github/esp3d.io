---
title: "esp32s3_bzm_tft35_gt911_bsp"
---

# esp32s3_bzm_tft35_gt911_bsp

Paquete de soporte de placa (BSP) para la placa **ESP32-S3 BZM TFT 3.5″**, que combina una pantalla SPI controlada por un ST7796 con un controlador táctil capacitivo GT911. El BSP conecta los controladores de hardware sin procesar con LVGL y con la capa de aplicación de ESP3D, y se acompaña de una aplicación de fábrica independiente y de un sistema de variantes de compilación basado en Python.

---

## Tabla de contenidos

1. [Descripción general del hardware](#1-descripción-general-del-hardware)
2. [Estructura del módulo](#2-estructura-del-módulo)
3. [Arquitectura](#3-arquitectura)
4. [Referencia de componentes del BSP](#4-referencia-de-componentes-del-bsp)
   - 4.1 [board_init()](#41-board_init)
   - 4.2 [Subsistema de pantalla](#42-subsistema-de-pantalla)
   - 4.3 [Subsistema táctil](#43-subsistema-táctil)
   - 4.4 [Sistema de eventos de control](#44-sistema-de-eventos-de-control)
5. [Secuencia de inicialización](#5-secuencia-de-inicialización)
6. [Flujo de datos](#6-flujo-de-datos)
7. [Aplicación de fábrica](#7-aplicación-de-fábrica)
8. [Sistema de compilación](#8-sistema-de-compilación)
9. [Referencia de configuración](#9-referencia-de-configuración)
10. [Integración con la capa de aplicación](#10-integración-con-la-capa-de-aplicación)
11. [Módulos relacionados](#11-módulos-relacionados)

---

## 1. Descripción general del hardware

| Atributo | Valor |
|---|---|
| MCU | ESP32-S3 (módulo WROOM) |
| Controlador de pantalla | ST7796 |
| Interfaz de pantalla | SPI (SPI por hardware con DMA) |
| Formato de color de la pantalla | RGB565 (16 bits) |
| Controlador táctil | GT911 |
| Interfaz táctil | I2C |
| Interfaz de tarjeta SD | SPI |
| Control de retroiluminación | GPIO (PWM opcional mediante LEDC) |
| Codificador | Cuadratura mediante ESP32-S3 PCNT (opcional) |
| Botones | Hasta 3, activos en nivel bajo |
| Zumbador | Zumbador pasivo controlado por GPIO |

La placa expone un TFT de 3,5″ con multitáctil capacitivo. A diferencia de las placas táctiles resistivas de la misma familia (consulte [esp32_3248s035r](esp32_3248s035r_bsp.md)), el GT911 no requiere calibración: las coordenadas se leen directamente del controlador por I2C.

---

## 2. Estructura del módulo

```
boards/esp32s3_bzm_tft35_gt911/
├── components/
│   └── bsp/                          ← BSP component (runtime firmware)
│       ├── board_init.c              ← Master HW + LVGL initialization
│       ├── board_init.h
│       ├── board_config.h            ← Pin assignments & display constants
│       ├── control_event.h           ← control_event_t definition
│       ├── control_types.c           ← Custom LVGL event registration
│       ├── control_types.h
│       ├── tasks_def.h               ← FreeRTOS task priorities/stack sizes
│       ├── disp_st7796_spi_def.h     ← ST7796 SPI config instance
│       ├── touch_gt911_def.h         ← GT911 I2C config instance
│       └── disp_backlight_def.h      ← Backlight config instance
├── Factory/
│   ├── bootloader_components/
│   │   └── custom_bootloader/
│   │       └── hooks.c               ← Factory bootloader hooks
│   ├── custom_bootloader/
│   │   └── hooks.c                   ← OTA-backup bootloader hooks
│   ├── main/
│   │   ├── main.c                    ← Factory app entry point
│   │   ├── st7796.c / .h             ← Bare-metal ST7796 driver
│   │   ├── touch.c / touch.h         ← GT911 wrapper (factory context)
│   │   ├── gfx.c / .h               ← Software framebuffer & primitives
│   │   ├── buttons.c / .h            ← GPIO button driver
│   │   ├── buzzer.c / .h             ← Passive buzzer driver
│   │   ├── encoder.c / .h            ← Quadrature encoder (PCNT)
│   │   ├── sdcard.c / .h             ← SPI SD card (FAT)
│   │   └── factory_log.h             ← Factory logging control
│   └── tools/
│       ├── flash_all.py              ← Flash complete image set
│       └── flash_factory.py          ← Flash factory app only
└── build_scripts/
    ├── build_one.py                  ← Single-variant build entry
    ├── common.py                     ← Shared build helpers
    └── variants.py                   ← Firmware variant definitions
```

---

## 3. Arquitectura

### 3.1 Grafo de dependencias de componentes

```mermaid
graph TD
    subgraph Application["Capa de aplicación"]
        APP["ESP3DX / UIManager<br/>(firmware principal)"]
    end

    subgraph BSP["Componente BSP<br/>boards/esp32s3_bzm_tft35_gt911/components/bsp"]
        BI["board_init.c<br/>board_init()"]
        CE["control_event.h<br/>control_event_t"]
        CT["control_types.c<br/>control_events_init()"]
    end

    subgraph HW_Drivers["Controladores de hardware<br/>hardware/common/drivers"]
        ST7796["disp_st7796_spi<br/>Panel SPI ST7796"]
        GT911["touch_gt911<br/>Táctil I2C GT911"]
        BL["disp_backlight<br/>Control de retroiluminación"]
        I2C["bus_i2c<br/>Bus I2C compartido"]
    end

    subgraph LVGL_Stack["Pila LVGL"]
        LVGL["Núcleo LVGL<br/>lv_init / lv_display"]
        INDEV["lv_indev<br/>Dispositivo de entrada táctil"]
    end

    subgraph System["Servicios ESP3D"]
        ACT["activity_manager<br/>Detección de despertar"]
        SNAP["esp3d_snapshot<br/>Captura de pantalla"]
    end

    APP -->|board_init| BI
    APP -->|get_lvgl_display| BI
    APP -->|get_lvgl_lock| BI
    BI -->|st7796_spi_configure| ST7796
    BI -->|bus_i2c_init| I2C
    BI -->|touch_gt911_configure| GT911
    BI -->|backlight_configure| BL
    I2C --> GT911
    BI -->|lv_init, lv_display_create| LVGL
    BI -->|lv_indev_create| INDEV
    INDEV -->|touch_read_cb| GT911
    LVGL -->|lvgl_flush_cb| ST7796
    ST7796 -->|notify_lvgl_flush_ready| LVGL
    BI --> ACT
    BI --> SNAP
    BI -->|control_events_init| CT
    CT --> CE
```

### 3.2 Modelo de tareas en tiempo de ejecución

```mermaid
graph LR
    subgraph Core0["Núcleo 0 - Red y CNC"]
        NET["Tarea de red / serie"]
        GH["Tarea GCode Host"]
    end

    subgraph Core1["Núcleo 1 - Interfaz (LVGL)"]
        UI["tft_ui_task<br/>lv_task_handler()"]
        TICK["esp_timer<br/>increase_lvgl_tick()"]
    end

    TICK -- "lv_tick_inc() cada LVGL_TICK_PERIOD_MS" --> UI
    UI -- "lvgl_flush_cb" --> DISP["Pantalla ST7796<br/>(SPI + DMA)"]
    DISP -- "notify_lvgl_flush_ready<br/>(callback de ISR)SR)" --> UI
    UI -- "touch_read_cb<br/>(sondeo de 10 ms)0 ms)" --> TOUCH["GT911 táctil<br/>(I2C)"]
```

LVGL **debe** ejecutarse por completo en el Core 1. El mutex `_lock_t lvgl_api_lock` (devuelto por `get_lvgl_lock()`) debe estar retenido por cualquier código del Core 0 que llame a las API de LVGL.

---

## 4. Referencia de componentes del BSP

### 4.1 `board_init()`

**Archivo:** `boards/esp32s3_bzm_tft35_gt911/components/bsp/board_init.c`

Inicialización de hardware de más alto nivel. Se llama una sola vez desde `ESP3DX::begin()` antes de que se inicie la tarea de la interfaz de usuario.

```c
esp_err_t board_init(void);
```

**Secuencia de operaciones:**

1. `activity_manager_init()` — inicializa el seguimiento de inactividad / despertar
2. *(si `ESP3D_BRIGHTNESS_CONTROL_FEATURE`)* `backlight_configure()` + `backlight_set(0)` — retroiluminación apagada durante la inicialización
3. `st7796_spi_configure()` — configura el bus SPI y el panel ST7796
4. `init_touch_controller()` — configura el bus I2C y el GT911
5. `init_lvgl()` — crea la pantalla LVGL, asigna los búferes de dibujo, inicia el temporizador de tick y registra los callbacks de flush y de indev
6. `control_events_init()` — registra IDs de eventos personalizados de LVGL

Devuelve `ESP_OK` en caso de éxito; el primer paso que falle devuelve su `esp_err_t` de inmediato.

**Funciones de acceso** (utilizadas por `ESP3DXUi`):

| Función | Devuelve |
|---|---|
| `get_lvgl_display()` | `lv_display_t*` — el manejador de la pantalla LVGL activa |
| `get_lvgl_lock()` | `_lock_t*` — mutex para el acceso a las API de LVGL desde otros cores |
| `get_touch_indev()` | `lv_indev_t*` — el dispositivo de entrada táctil de LVGL |

---

### 4.2 Subsistema de pantalla

#### Controlador: ST7796 sobre SPI

El panel ST7796 es inicializado por el controlador compartido `disp_st7796_spi` (vea [display_drivers_spi](display_drivers_spi.md)). La configuración se proporciona mediante `disp_st7796_spi_def.h` (instancia de pines/timing específica de la placa de `spi_st7796_config_t`).

| Parámetro | Descripción |
|---|---|
| `spi_bus.host` | Índice del host SPI (`SPI2_HOST` o `SPI3_HOST`) |
| `spi_bus.mosi/miso/sclk/cs/dc/rst` | Asignaciones de pines GPIO |
| `spi_bus.clock_speed_hz` | Reloj SPI (normalmente 40–80 MHz) |
| `display.width / height` | Resolución del panel |
| `display.orientation` | Rotación mapeada al registro MADCTL |
| `interface.swap_color_bytes` | Intercambio de bytes RGB565 para la alineación de DMA |

#### Búferes de dibujo de LVGL

Los búferes se asignan desde **DRAM compatible con DMA** (`MALLOC_CAP_DMA`):

```
draw_buf_size = DISPLAY_WIDTH_PX × DISPLAY_BUFFER_LINES_NB × sizeof(lv_color16_t)
```

El doble búfer se controla mediante `DISPLAY_USE_DOUBLE_BUFFER_FLAG`. Cuando está activado, `lvgl_buf2` se asigna junto a `lvgl_buf1`, lo que permite que las transferencias DMA se solapen con el siguiente ciclo de renderizado.

#### `lvgl_flush_cb()`

LVGL la llama cuando una región sucia debe enviarse a la pantalla:

```c
static void lvgl_flush_cb(lv_display_t *disp, const lv_area_t *area, uint8_t *px_map);
```

1. *(si `ESP3D_SNAPSHOT_FEATURE`)* Captura los datos de píxeles en un `FILE*` abierto en `g_snapshot` en bloques de 120 bytes
2. *(si `DISPLAY_SWAP_COLOR_FLAG`)* Intercambia los bytes del búfer RGB565 en el propio búfer mediante `lv_draw_sw_rgb565_swap()`
3. Llama a `esp_lcd_panel_draw_bitmap()` para enviar el rectángulo por SPI/DMA

#### `notify_lvgl_flush_ready()`

Registrada como `esp_lcd_panel_io_callbacks_t.on_color_trans_done`. Se activa cuando se completa la transferencia DMA por SPI y llama a `lv_display_flush_ready()` para desbloquear LVGL.

```c
static bool notify_lvgl_flush_ready(esp_lcd_panel_io_handle_t panel_io,
                                    esp_lcd_panel_io_event_data_t *edata,
                                    void *user_ctx);
```

#### `increase_lvgl_tick()`

Callback `esp_timer` periódico que hace avanzar la base de tiempo de LVGL:

```c
static void increase_lvgl_tick(void *arg);  // calls lv_tick_inc(LVGL_TICK_PERIOD_MS)
```

Periodo: `LVGL_TICK_PERIOD_MS` milisegundos (definido en `tasks_def.h`).

---

### 4.3 Subsistema táctil

Protegido por `ESP3D_TOUCH_FEATURE`. Cuando está deshabilitado, se omiten todos los símbolos táctiles.

#### Controlador: GT911 sobre I2C

El GT911 es un controlador capacitivo multitéctil. LVGL solo utiliza el primer punto táctil. La configuración se proporciona mediante `touch_gt911_def.h` (instancia específica de placa de `touch_gt911_config_t`).

| Campo | Descripción |
|---|---|
| `i2c_addr[3]` | Direcciones I2C candidatas (0x5D / 0x14), terminadas en 0 |
| `i2c_port` | Índice del puerto I2C |
| `i2c_clk_speed` | Frecuencia I2C (normalmente 400 kHz) |
| `rst_pin / int_pin` | Pines GPIO de reinicio e interrupción |
| `swap_xy / invert_x / invert_y` | Correcciones de orientación de coordenadas |
| `x_max / y_max` | 0 = detectado automáticamente a partir de los registros del dispositivo |

#### `init_touch_controller()`

```c
static esp_err_t init_touch_controller(void);
```

1. `bus_i2c_init()` — inicializa el bus I2C compartido
2. `touch_gt911_configure()` — programa el GT911 y verifica la comunicación I2C

#### `touch_read_cb()`

Registrado como el callback de lectura del dispositivo de entrada de LVGL. Se llama cada **10 ms** (configurado mediante `lv_timer_set_period`).

```c
static void touch_read_cb(lv_indev_t *indev, lv_indev_data_t *data);
```

**Lógica de despertar:** El primer evento táctil después de que la pantalla haya estado inactiva se reenvía a `activity_process_event()`. Si el gestor de actividades indica una transición de despertar, el toque se *consume*: restablece el temporizador de inactividad, pero **no** envía un evento de pulsación a LVGL. Esto evita que un toque accidental active acciones de la interfaz después de que la pantalla despierte.

```mermaid
flowchart TD
    A["touch_read_cb llamado"] --> B{"touch_data.is_pressed?"}
    B -- No --> C{"¿estaba pulsado previamente?"}
    C -- Sí --> D{"¿se consumió\npara despertar?"}
    D -- Sí --> E["Borrar la marca de despertar\nLog: se ignora la liberación"]
    D -- No --> F["activity_process_event()\nLog: liberado"]
    E --> G["data->state = RELEASED"]
    F --> G
    C -- No --> G
    B -- Sí --> H{"¿primera pulsación\n(no pulsada previamente)?"}
    H -- Sí --> I["activity_process_event()"]
    I --> J{"¿devolvió true\n(ya activo)?"}
    J -- Sí --> K["data->state = PRESSED\nreenviar coords"]
    J -- No --> L["consumed_for_wakeup = true\ndata->state = RELEASED\nLog: consumed"]
    H -- No --> M{"¿consumed_for_wakeup?"}
    M -- No --> K
    M -- Sí --> G
```

---

### 4.4 Sistema de eventos de control

**Archivos:**
- `control_event.h` — estructura `control_event_t`
- `control_types.c` — `control_events_init()` y IDs de eventos personalizados

#### `control_event_t`

Estructura unificada que se pasa con cualquier evento de control LVGL personalizado:

```c
typedef struct {
    lv_indev_t      *indev;          // Source input device
    uint32_t         btn_id;         // Button / switch ID
    lv_indev_type_t  type;           // POINTER, ENCODER, BUTTON, …
    control_family_t family_id;      // SWITCH, ENCODER, POTENTIOMETER, …
    int32_t          steps;          // Encoder step delta
    uint32_t         press_duration; // Duration in ms (buttons)
} control_event_t;
```

#### Eventos LVGL personalizados

Se registran tres códigos de evento LVGL personalizados después de `lv_init()`:

| Variable global | Significado |
|---|---|
| `LV_EVENT_SWITCH_PRESSED` | Se pulsó un interruptor físico |
| `LV_EVENT_SWITCH_RELEASED` | Se soltó un interruptor físico |
| `LV_EVENT_POTENTIOMETER_CHANGED` | Cambió el valor del potenciómetro analógico |

Los IDs se asignan de forma dinámica con `lv_event_register_id()` y se guardan en variables globales `lv_event_code_t` a nivel de módulo. Esta placa no utiliza las rutas del codificador ni del potenciómetro en el BSP principal (están disponibles para una extensión futura), pero los eventos quedan preregistrados para que la capa de aplicación pueda suscribirse a ellos de forma uniforme en todas las placas compatibles.

> **Nota:** `control_events_init()` **debe** llamarse después de `lv_init()`. `board_init()` garantiza este orden.

---

## 5. Secuencia de inicialización

```mermaid
sequenceDiagram
    participant APP as ESP3DX::begin()
    participant BI as board_init()
    participant ACT as activity_manager
    participant BL as backlight
    participant SPI as ST7796 SPI driver
    participant I2C as bus_i2c
    participant GT911 as touch_gt911
    participant LVGL as LVGL
    participant TIMER as esp_timer

    APP->>BI: board_init()
    BI->>ACT: activity_manager_init()
    ACT-->>BI: ESP_OK

    BI->>BL: backlight_configure() + backlight_set(0)
    BL-->>BI: ESP_OK

    BI->>SPI: st7796_spi_configure(st7796_default_config)
    SPI-->>BI: ESP_OK + panel_handle + io_handle

    BI->>I2C: bus_i2c_init(port, sda, scl, freq)
    I2C-->>BI: ESP_OK

    BI->>GT911: touch_gt911_configure(config)
    GT911-->>BI: ESP_OK

    BI->>LVGL: lv_init()
    BI->>LVGL: lv_display_create(WIDTH, HEIGHT)
    LVGL-->>BI: lvgl_display

    BI->>BI: heap_caps_malloc(buf1, MALLOC_CAP_DMA)
    BI->>BI: heap_caps_malloc(buf2, MALLOC_CAP_DMA) [si hay búfer doble]

    BI->>LVGL: lv_display_set_buffers(buf1, buf2, size, PARTIAL)
    BI->>LVGL: lv_display_set_flush_cb(lvgl_flush_cb)
    BI->>LVGL: lv_display_set_color_format(RGB565)

    BI->>TIMER: esp_timer_create(increase_lvgl_tick)
    TIMER-->>BI: lvgl_tick_timer
    BI->>TIMER: esp_timer_start_periodic(LVGL_TICK_PERIOD_MS * 1000)

    BI->>SPI: esp_lcd_panel_io_register_event_callbacks(notify_lvgl_flush_ready)
    SPI-->>BI: ESP_OK

    BI->>LVGL: lv_indev_create() + set_type(POINTER) + set_read_cb(touch_read_cb)
    BI->>LVGL: lv_timer_set_period(indev_timer, 10ms)

    BI->>BI: control_events_init()
    BI-->>APP: ESP_OK
```

---

## 6. Flujo de datos

### 6.1 Ruta de renderizado (LVGL → pantalla)

```mermaid
flowchart LR
    subgraph Core1["Núcleo 1"]
        LV["LVGL\nlv_task_handler()"] -- "región sucia" --> FC["lvgl_flush_cb()"]
        FC -- "opcional\nintercambio de bytes RGB565" --> FC
        FC -- "opcional\nescritura de instantánea\n(bloques de 120 bytes)ytes)" --> FILE["FILE* en flash/SD"]
        FC -- "esp_lcd_panel_draw_bitmap()" --> DMA["transferencia SPI DMA"]
    end
    DMA -- "ISR on_color_trans_done" --> READY["notify_lvgl_flush_ready()\nlv_display_flush_ready()"]
    READY --> LV
    DMA --> PANEL["Panel ST7796\nTFT de 3,5 pulgadas"]
```

### 6.2 Ruta de entrada táctil (hardware → LVGL)

```mermaid
flowchart LR
    FINGER["Dedo sobre el cristal"] --> GT911["GT911 (I2C)\ntouch_gt911_read()"]
    GT911 --> CB["touch_read_cb()\nevery 10 ms"]
    CB -- "comprobación de actividad" --> ACT["activity_manager\nactivity_process_event()"]
    ACT -- "despertar: consumir" --> DROP["Suprimir evento de pulsación"]
    ACT -- "ya activo: pasar" --> INDEV["lv_indev_data_t\nstate=PRESSED, x, y"]
    INDEV --> LVGL["LVGL gesture\n& routing"]
```

---

## 7. Aplicación de fábrica

**Ubicación:** `boards/esp32s3_bzm_tft35_gt911/Factory/`

La aplicación de fábrica es un **proyecto ESP-IDF independiente** que se compila por separado del firmware principal. Se ejecuta directamente sobre el hardware sin LVGL, usando escrituras SPI bare-metal para la pantalla y un búfer de fotogramas por software (`gfx.c`).

### 7.1 Propósito

- Pruebas de aceptación de hardware tras el ensamblaje del PCB
- Flujo de trabajo de actualización de firmware basado en tarjeta SD
- Gestión de particiones OTA (copia de seguridad/restauración de `otadata`)
- Captura de instantáneas de la pantalla para verificación visual

### 7.2 Módulos principales

| Módulo | Archivo(s) | Descripción |
|---|---|---|
| Pantalla | `st7796.c` | Inicialización SPI bare-metal + flush (sin LVGL) |
| Táctil | `touch.c` / `touch.h` | Wrapper de GT911 que devuelve `touch_point_t` |
| Gráficos | `gfx.c` | Búfer de fotogramas por software, primitivas, instantáneas |
| Botones | `buttons.c` | GPIO activo-BAJO, `button_is_pressed()` / `button_wait_press()` |
| Codificador | `encoder.c` | Decodificador de cuadratura PCNT, guarda GPIO_NUM_NC |
| Zumbador | `buzzer.c` | Zumbador pasivo por GPIO, `buzzer_beep_short()` |
| Tarjeta SD | `sdcard.c` | Montaje/desmontaje FAT por SPI |
| Principal | `main.c` | Sistema de menús, OTA, actualización por SD, instantáneas |

### 7.3 Inicialización de la pantalla de fábrica

`st7796_init()` ejecuta una secuencia completa de hardware:

1. Configurar las salidas GPIO de DC / RST / retroiluminación
2. Inicializar el bus SPI2 + adjuntar el dispositivo a `TFT_SPI_FREQ_HZ`
3. Reinicio por hardware mediante el pin RST (10 ms a nivel bajo → 120 ms de recuperación)
4. SLPOUT (0x11) + 120 ms
5. MADCTL (0x36) — orientación desde `rotation_map[]`
6. COLMOD (0x3A) — formato de píxel 0x55 (RGB565)
7. Curvas gamma positiva/negativa (0xE0 / 0xE1)
8. DISPON (0x29)

`st7796_flush()` transfiere los datos de píxeles en **bloques de 4 096 bytes** mediante SPI por sondeo (polling) para respetar los límites de tamaño de DMA.

### 7.4 Hooks del bootloader de fábrica

Existen dos capas de anulación del bootloader:

| Ruta | Hook | Propósito |
|---|---|---|
| `Factory/bootloader_components/custom_bootloader/hooks.c` | `bootloader_before_init` / `bootloader_after_init` | Marco de hooks ligero |
| `Factory/custom_bootloader/hooks.c` | `backup_and_erase_otadata` + `is_button_pressed` | Detecta si se mantiene pulsado un botón al arrancar; hace una copia de seguridad de `otadata` y la borra para forzar la aplicación de fábrica en el próximo reinicio |

### 7.5 Herramientas de grabación

| Script | Descripción |
|---|---|
| `tools/flash_all.py` | Grabar bootloader + tabla de particiones + aplicación de fábrica + firmware completo |
| `tools/flash_factory.py` | Grabar solo la partición de la aplicación de fábrica |

---

## 8. Sistema de compilación

**Ubicación:** `boards/esp32s3_bzm_tft35_gt911/build_scripts/`

El sistema de compilación sigue el mismo patrón que todas las demás placas del proyecto.

### 8.1 Puntos de entrada

| Script | Uso de CLI | Descripción |
|---|---|---|
| `build_one.py` | `python build_one.py [--clean]` | Compilar una única variante |
| `build_one.py` | `python build_one.py --check` | Ejecución en seco de CMake (sin compilar) |

### 8.2 Pipeline de variantes

```mermaid
flowchart TD
    V["variants.py\nmake_variant_args()"] --> CFG["Crear diccionario de configuración\n{name, cwd, build_dir, cmake}"]
    CFG --> BV["common.py\nbuild_variant()"]
    BV --> CLEAN{"¿Bandera --clean?"}
    CLEAN -- Sí --> RM["clean_build_dir()\nlimpiar el directorio del instalador"]
    CLEAN -- No --> RES["generate_resources()\npartición ui_resources"]
    RES --> CMAKE["run_cmake_build()"]
    CMAKE --> SIZE["_show_size_report()"]
    SIZE --> ART["copy_factory_artifacts()"]
    ART --> PKG["_package_user_resources_kit()"]
    PKG --> MAP["generate_flash_map()"]
```

`make_variant_args()` parte de `DEFAULT_OFF_CMAKE_ARGS` (todas las funciones opcionales en OFF) y habilita banderas de forma selectiva:

```python
def make_variant_args(*on_flags):
    args = DEFAULT_OFF_CMAKE_ARGS.copy()
    for flag in on_flags:
        args.extend(["-D", flag])
    return args
```

La función `check_variant()` ejecuta una pasada de configuración de CMake (`run_cmake_check`) sin compilar — se usa en CI para verificar el sdkconfig y la lógica de CMake sin una compilación completa.

---

## 9. Referencia de configuración

### 9.1 Constantes de pantalla (`board_config.h`)

| Macro | Descripción |
|---|---|
| `BOARD_NAME_STR` | Nombre de la placa legible por humanos |
| `BOARD_VERSION_STR` | Cadena de versión de la placa |
| `DISPLAY_WIDTH_PX` | Resolución horizontal |
| `DISPLAY_HEIGHT_PX` | Resolución vertical |
| `DISPLAY_BUFFER_LINES_NB` | Número de líneas de barrido por búfer de dibujo de LVGL |
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG` | `1` = asignar dos búferes para el solapamiento DMA |
| `DISPLAY_SWAP_COLOR_FLAG` | `1` = intercambiar los bytes de RGB565 antes de la transferencia SPI |
| `LVGL_TICK_PERIOD_MS` | Intervalo de tick de LVGL en milisegundos |

### 9.2 Constantes táctiles

| Macro | Descripción |
|---|---|
| `TOUCH_I2C_PORT_IDX` | Índice del periférico I2C |
| `TOUCH_I2C_SDA_PIN` | GPIO SDA |
| `TOUCH_I2C_SCL_PIN` | GPIO SCL |
| `TOUCH_I2C_FREQ_HZ` | Reloj I2C (p. ej. 400000) |
| `TOUCH_RST_PIN` | GPIO de reinicio del GT911 |
| `TOUCH_IRQ_PIN` | GPIO de interrupción del GT911 |
| `TOUCH_SWAP_XY_FLAG` | Reflejar los ejes X/Y en la configuración del GT911 |
| `TOUCH_MIRROR_X_FLAG` | Invertir la coordenada X |
| `TOUCH_MIRROR_Y_FLAG` | Invertir la coordenada Y |

### 9.3 Guardas de funciones

| Definición de función | Efecto al habilitarla |
|---|---|
| `ESP3D_DISPLAY_FEATURE` | Compila la ruta de inicialización de la pantalla + LVGL |
| `ESP3D_TOUCH_FEATURE` | Compila la inicialización del GT911 + `touch_read_cb` |
| `ESP3D_BRIGHTNESS_CONTROL_FEATURE` | Compila la llamada de configuración de la retroiluminación |
| `ESP3D_SNAPSHOT_FEATURE` | Compila el bloque de captura de píxeles en `lvgl_flush_cb` |

### 9.4 Controlador GT911 (`touch_gt911_config_t`)

Consulte [touch_drivers](touch_drivers.md) para obtener la documentación completa de los campos.

El BSP aporta una instancia de configuración predeterminada específica de la placa en `touch_gt911_def.h`, referida como `touch_gt911_default_config`.

### 9.5 Controlador SPI ST7796 (`spi_st7796_config_t`)

Consulte [display_drivers_spi](display_drivers_spi.md) para obtener la documentación completa de los campos.

El BSP aporta una instancia de configuración predeterminada específica de la placa en `disp_st7796_spi_def.h`, referida como `st7796_default_config`.

### 9.6 Controlador de retroiluminación (`backlight_config_t`)

Consulte [display_drivers_spi](display_drivers_spi.md) para obtener la documentación completa de los campos.

El BSP aporta una instancia de configuración predeterminada específica de la placa en `disp_backlight_def.h`, referida como `backlight_cfg`.

---

## 10. Integración con la capa de aplicación

```mermaid
flowchart TD
    MAIN["main.cpp\napp_main()"] --> ESP3DX["ESP3DX::begin()"]
    ESP3DX --> BI["board_init()"]
    BI --> DONE["Hardware listo"]
    DONE --> UI_TASK["esp3d_x_ui.cpp\ntft_ui_task() on Core 1"]
    UI_TASK --> ACQ["_lock_acquire(get_lvgl_lock())"]
    ACQ --> LVH["lv_task_handler()"]
    LVH --> REL["_lock_release()"]
    REL --> ACQ
    UI_TASK --> DISPLAY["get_lvgl_display()\ntheme init, screen creation"]
```

La tarea de UI adquiere `get_lvgl_lock()` alrededor de cada llamada a `lv_task_handler()`. Cualquier código del Core 0 que deba llamar a las API de LVGL (por ejemplo, observadores de valores) también debe adquirir el mismo bloqueo. Este único mutex protege todo el grafo de llamadas de LVGL.

Consulte:
- `lvgl_system` — `esp3d_lvgl.cpp`, `lv_timer_pause_all` / `lv_timer_resume_all`
- [ui_core](ui_core.md) — `UIManager`, gestión de pantallas, sistema de temas
- [activity_manager](esp3d_activity_manager.md) — tiempo de espera de inactividad, política de despertar

---

## 11. Módulos relacionados

| Módulo | Documentación | Relación |
|---|---|---|
| Controladores SPI ST7796 / ILI9341 | [display_drivers_spi](display_drivers_spi.md) | Controlador de pantalla de hardware utilizado por este BSP |
| Controladores táctiles GT911 / FT5x06 / XPT2046 | [touch_drivers](touch_drivers.md) | Controlador táctil de hardware utilizado por este BSP |
| Controlador de retroiluminación | [display_drivers_spi](display_drivers_spi.md) | Control de retroiluminación PWM/GPIO |
| Controlador de bus I2C | [communication_bus_drivers](bus_drivers.md) | Bus I2C compartido para GT911 |
| Gestor de actividad | [activity_manager](esp3d_activity_manager.md) | Detección de despertar / inactividad |
| Núcleo de LVGL | `lvgl_system` | Motor de gráficos integrado en este BSP |
| Pantalla LVGL | `lvgl_display` | Ciclo de vida de `lv_display_t` |
| Dispositivo de entrada LVGL | [input_device](physical_input.md) | `lv_indev_t` y callback de lectura |
| Sistema de eventos LVGL | `lvgl_event_system` | `lv_event_register_id()` utilizado por `control_events_init()` |
| Núcleo de UI / UIManager | [ui_core](ui_core.md) | Consume `get_lvgl_display()` y `get_lvgl_lock()` |
| BSP Pibot Pendant v1.0 | [pibot_pendant_v1_0_bsp](pibot_pendant_v1_0_bsp.md) | BSP de referencia con pantalla SPI y codificador + botones |
| BSP ESP32 3248S035R | [esp32_3248s035r_bsp](esp32_3248s035r_bsp.md) | Placa similar SPI + ST7796 con pantalla táctil resistiva (XPT2046) |
| BSP ESP32S3 4827S043C | [esp32s3_4827s043c_bsp](esp32s3_4827s043c_bsp.md) | Placa ESP32-S3 similar con pantalla paralela RGB y táctil FT5x06 |
| Documentación de fábrica | [docs/Factory](docs/Factory/) | Arquitectura de la aplicación de fábrica y bootloader OTA |
| Arquitectura de los controladores de pantalla | [docs/architecture/display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | Patrones de controlador de panel SPI frente a RGB |

## a14: `lv_conf.h` para LVGL 9.6

`components/bsp/lv_conf.h` se ha regenerado a partir de la plantilla de LVGL 9.6.0 (`Configuration file for v9.6.0`), y los archivos sdkconfig establecen `CONFIG_LV_CONF_SKIP=n` para que este archivo se utilice realmente (consulte [Board_Support_Packages.md](Board_Support_Packages.md)). Se conservan los valores del proyecto (`LV_MEM_SIZE` 48 KB, posiciones de los monitores), `LV_USE_COLOR_FILTER` vale 0 (no se utilizan filtros de color: la respuesta al pulsar es un estilo local más oscuro, consulte [ui_components.md](ui_components.md)). `LV_COLOR_DEPTH` ya no se define en el archivo: LVGL toma `CONFIG_LV_COLOR_DEPTH`, o 16 de forma predeterminada.
