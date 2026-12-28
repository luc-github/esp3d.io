---
title: "PiBot Pendant v1.0 — Paquete de soporte de placa (BSP)"
---

# PiBot Pendant v1.0 — Paquete de soporte de placa (BSP)

El módulo `pibot_pendant_v1_0_bsp` es la capa de abstracción de hardware para la placa **PiBot CNC Pendant v1.0**. Inicializa cada componente de hardware del mando —pantalla, táctil, botones físicos, codificador rotatorio, interruptor de 4 posiciones, potenciómetro analógico, zumbador y retroluz— y conecta cada periférico con el subsistema de dispositivos de entrada de LVGL, de modo que el resto del firmware pueda funcionar con eventos de interfaz puros sin conocer nada del hardware subyacente.

Dentro de la familia de placas compatibles, este es el BSP con más entradas: es la única placa que admite de forma simultánea un panel táctil capacitivo, botones pulsadores físicos, un codificador rotatorio, un interruptor multiposición y un potenciómetro analógico.

---

## Tabla de contenidos

1. [Archivos del módulo](#1-archivos-del-módulo)
2. [Descripción general del hardware](#2-descripción-general-del-hardware)
3. [Arquitectura](#3-arquitectura)
4. [Detalle de los componentes](#4-detalles-de-los-componentes)
   - 4.1 [board\_init.c — Inicialización maestra](#41-board_initc--inicialización-principal)
   - 4.2 [control\_event.h — Estructura de evento unificada](#42-control_eventh--estructura-de-eventos-unificada)
   - 4.3 [control\_types.c — Registro de eventos personalizados de LVGL](#43-control_typesc--registro-personalizado-de-eventos-de-lvgl)
   - 4.4 [esp3d\_snapshot.h — Estado de captura de pantalla](#44-esp3d_snapshoth--estado-de-la-captura-de-pantalla)
5. [Secuencia de inicialización](#5-secuencia-de-inicialización)
6. [Subsistemas de entrada](#6-subsistemas-de-entrada)
   - 6.1 [Táctil capacitivo (FT6336U)](#61-táctil-capacitivo-ft6336u)
   - 6.2 [Botones físicos](#62-botones-físicos)
   - 6.3 [Codificador rotatorio](#63-codificador-rotatorio)
   - 6.4 [Interruptor de 4 posiciones](#64--interruptor-de-4-posiciones)
   - 6.5 [Potenciómetro analógico](#65-potenciómetro-analógico)
7. [Canalización de la pantalla](#7-canalización-de-la-pantalla)
   - 7.1 [Flush de LVGL y finalización de DMA](#71-volcado-de-lvgl-y-finalización-de-dma)
   - 7.2 [Función de captura de pantalla](#72-función-de-instantánea-de-pantalla)
8. [Integración con el Activity Manager](#8-integración-con-el-gestor-de-actividad)
9. [Eventos personalizados de LVGL](#9-eventos-personalizados-de-lvgl)
10. [Indicadores de función](#10-banderas-de-características)
11. [Dependencias](#11-dependencias)
12. [Módulos relacionados](#12-módulos-relacionados)

---

## 1. Archivos del módulo

| Archivo | Propósito |
|------|---------|
| `boards/pibot_pendant_v1_0/components/bsp/board_init.c` | Inicialización maestra de la placa; todos los callbacks de LVGL |
| `boards/pibot_pendant_v1_0/components/bsp/control_event.h` | `control_event_t` — carga útil unificada para todos los eventos de entrada |
| `boards/pibot_pendant_v1_0/components/bsp/control_types.c` | Registra en tiempo de ejecución los códigos de evento personalizados de LVGL |
| `boards/pibot_pendant_v1_0/components/bsp/esp3d_snapshot.h` | `snapshot_state_t` — estructura de estado para la captura de pantalla |

---

## 2. Descripción general del hardware

| Periférico | Componente / Interfaz | Indicador de función |
|-----------|-----------------|--------------|
| Pantalla | ILI9341 sobre SPI | `ESP3D_DISPLAY_FEATURE` |
| Retroluz | PWM mediante `disp_backlight` | `ESP3D_BRIGHTNESS_CONTROL_FEATURE` |
| Táctil | FT6336U sobre I2C | `ESP3D_TOUCH_FEATURE` |
| Botones físicos | 3 botones GPIO mediante `phy_buttons` | `ESP3D_HARDWARE_BUTTONS_FEATURE` |
| Codificador rotatorio | Codificador de cuadratura mediante `phy_encoder` (PCNT) | `ESP3D_HARDWARE_ENCODER_FEATURE` |
| Interruptor de 4 posiciones | 4 entradas GPIO mediante `phy_switch` | `ESP3D_HARDWARE_SWITCH_FEATURE` |
| Potenciómetro | ADC mediante `phy_potentiometer` | `ESP3D_HARDWARE_POTENTIOMETER_FEATURE` |
| Zumbador | PWM LEDC mediante `buzzer` (volumen = ciclo de trabajo, `BUZZER_PWM_DUTY_PERCENT`) | `ESP3D_BUZZER_FEATURE` |

La pantalla ILI9341 utiliza un bus SPI (controlador `disp_ili9341_spi`). El controlador táctil capacitivo FT6336U comparte un bus I2C (`bus_i2c`) inicializado con el par de pines definido por `TOUCH_SDA_PIN` / `TOUCH_SCL_PIN` en `board_config.h`.

---

## 3. Arquitectura

```mermaid
graph TD
    subgraph BSP["pibot_pendant_v1_0_bsp"]
        BI[board_init.c]
        CE[control_event.h]
        CT[control_types.c]
        SN[esp3d_snapshot.h]
    end

    subgraph HW_Drivers["Controladores de hardware"]
        ILI[disp_ili9341_spi]
        BL[disp_backlight]
        FT[touch_ft6336u]
        I2C[bus_i2c]
        PENC[phy_encoder]
        PBTN[phy_buttons]
        PSWI[phy_switch]
        PPOT[phy_potentiometer]
        BUZ[buzzer]
    end

    subgraph LVGL_Layer["Capa LVGL"]
        LDISP[lv_display]
        LINDEV_T[indev táctil]
        LINDEV_B[indev de botón]
        LINDEV_E[indev de codificador]
        LINDEV_S[indev de interruptor]
        LINDEV_P[indev de potenciómetro]
    end

    subgraph App["Capa de aplicación"]
        AM[activity_manager]
        UI[ESP3DXUi / UIManager]
        SCR[Pantallas]
    end

    BI -->|configura| ILI
    BI -->|configura| BL
    BI -->|configura| FT
    BI -->|inicializar bus I2C| I2C
    I2C --> FT
    BI -->|configura| PENC
    BI -->|configura| PBTN
    BI -->|configura| PSWI
    BI -->|configura| PPOT
    BI -->|configura| BUZ

    BI -->|lv_display_create| LDISP
    BI -->|lv_indev_create| LINDEV_T
    BI -->|lv_indev_create| LINDEV_B
    BI -->|lv_indev_create| LINDEV_E
    BI -->|lv_indev_create| LINDEV_S
    BI -->|lv_indev_create| LINDEV_P

    FT -.->|touch_ft6336u_read| LINDEV_T
    PBTN -.->|phy_buttons_read| LINDEV_B
    PENC -.->|phy_encoder_read| LINDEV_E
    PSWI -.->|phy_switch_read| LINDEV_S
    PPOT -.->|phy_potentiometer_read| LINDEV_P

    CE -->|tipo de carga útil| LINDEV_B
    CE -->|tipo de carga útil| LINDEV_E
    CE -->|tipo de carga útil| LINDEV_S
    CE -->|tipo de carga útil| LINDEV_P
    CT -->|registra eventos personalizados| LVGL_Layer

    LINDEV_T -->|LV_EVENT_PRESSED| SCR
    LINDEV_B -->|LV_EVENT_PRESSED/RELEASED + control_event_t| SCR
    LINDEV_E -->|LV_EVENT_KEY + control_event_t| SCR
    LINDEV_S -->|LV_EVENT_SWITCH_PRESSED/RELEASED + control_event_t| SCR
    LINDEV_P -->|LV_EVENT_POTENTIOMETER_CHANGED + control_event_t| SCR

    BI -->|activity_manager_init| AM
    AM -.->|activity_process_event| LINDEV_T
    AM -.->|activity_process_event| LINDEV_B
    AM -.->|activity_process_event| LINDEV_E
    AM -.->|activity_process_event| LINDEV_S
    AM -.->|activity_process_event| LINDEV_P

    SN -.->|g_snapshot| BI

    UI -->|get_lvgl_display| BI
    UI -->|get_lvgl_lock| BI
    UI -->|get_touch_indev| BI
    UI -->|get_button_indev| BI
    UI -->|get_encoder_indev| BI
    UI -->|get_switch_indev| BI
    UI -->|get_potentiometer_indev| BI
```

## 4. Detalles de los componentes

### 4.1 `board_init.c` — Inicialización principal

Este único archivo es el punto de entrada de todo el hardware del mando CNC. Es responsable de:

- **Estáticos a nivel de módulo** (todos protegidos por feature flags): `lvgl_display`, `lvgl_buf1/2`, `lvgl_tick_timer` y un `lv_indev_t *` por cada dispositivo de entrada.
- **`board_init()`** — la única función llamada por el firmware externo (mediante `board_init.h`). Ejecuta la secuencia completa de inicialización del hardware en un estricto orden de dependencias (ver §5).
- **Canalización de vaciado de LVGL** — `lvgl_flush_cb()` + `notify_lvgl_flush_ready()` (ver §7).
- **Cinco callbacks de lectura de LVGL** — uno por cada dispositivo de entrada (ver §6).
- **Funciones de acceso** — `get_lvgl_display()`, `get_lvgl_lock()`, `get_touch_indev()`, etc., llamadas por `ESP3DXUi` durante el inicio de la tarea de la interfaz de usuario.

```c
// Public API exposed by board_init.c
esp_err_t      board_init(void);
const char    *board_get_name(void);
const char    *board_get_version(void);

lv_display_t  *get_lvgl_display(void);
_lock_t        *get_lvgl_lock(void);

lv_indev_t    *get_touch_indev(void);         // ESP3D_TOUCH_FEATURE
lv_indev_t    *get_button_indev(void);        // ESP3D_HARDWARE_BUTTONS_FEATURE
lv_indev_t    *get_encoder_indev(void);       // ESP3D_HARDWARE_ENCODER_FEATURE
lv_indev_t    *get_switch_indev(void);        // ESP3D_HARDWARE_SWITCH_FEATURE
lv_indev_t    *get_potentiometer_indev(void); // ESP3D_HARDWARE_POTENTIOMETER_FEATURE
```

### 4.2 `control_event.h` — Estructura de eventos unificada

Todos los dispositivos de entrada no táctiles (botones, codificador, interruptor, potenciómetro) envían eventos a la pantalla LVGL activa mediante una carga útil común. El puntero a esta estructura se pasa como el argumento `user_data` de `lv_obj_send_event()`.

```c
typedef struct {
    lv_indev_t       *indev;          // LVGL indev handle that originated this event
    uint32_t          btn_id;         // Button/switch channel index (0-based)
    lv_indev_type_t   type;           // LV_INDEV_TYPE_BUTTON / ENCODER / POINTER
    control_family_t  family_id;      // Which physical input family
    int32_t           steps;          // Encoder clicks (+-1) or potentiometer mapped value (0-100)
    uint32_t          press_duration; // Milliseconds since the corresponding PRESSED event
} control_event_t;
```

`control_family_t` se declara en `control_types.h` y enumera `CONTROL_FAMILY_BUTTONS`, `CONTROL_FAMILY_ENCODER`, `CONTROL_FAMILY_SWITCH`, `CONTROL_FAMILY_POTENTIOMETER`. Las pantallas usan `family_id` para distinguir qué dispositivo físico envió el evento cuando varios indevs comparten el mismo código de evento de LVGL (p. ej., tanto los indevs de botón como los de interruptor generan `LV_EVENT_PRESSED`).

### 4.3 `control_types.c` — Registro personalizado de eventos de LVGL

LVGL solo define un conjunto fijo de códigos de eventos integrados. Para expresar de forma clara los cambios de estado del interruptor y del potenciómetro, se registran tres códigos adicionales en tiempo de ejecución después de `lv_init()`:

| Variable global | Valor inicial | Asignada por |
|----------------|---------------|-------------|
| `LV_EVENT_SWITCH_PRESSED` | `LV_EVENT_ALL` (centinela) | `lv_event_register_id()` |
| `LV_EVENT_SWITCH_RELEASED` | `LV_EVENT_ALL` | `lv_event_register_id()` |
| `LV_EVENT_POTENTIOMETER_CHANGED` | `LV_EVENT_ALL` | `lv_event_register_id()` |

`control_events_init()` se llama al final de `init_lvgl()` (dentro de `board_init()`). Después de la llamada, las tres variables globales contienen valores `lv_event_code_t` únicos que pueden utilizarse con `lv_obj_add_event_cb()` y `lv_obj_send_event()` en cualquier punto de la aplicación. Consulte §9 para ver ejemplos de uso.

### 4.4 `esp3d_snapshot.h` — Estado de la captura de pantalla

Cuando `ESP3D_SNAPSHOT_FEATURE` está activado, el callback de volcado intercepta los datos de píxeles sin procesar que LVGL envía a la pantalla y los acumula en un archivo. Todo el subsistema de instantáneas se coordina mediante una única estructura global:

```c
typedef struct {
    FILE                *file;             // Open file receiving pixel data
    volatile bool        error;            // Set on any write failure
    uint32_t             expected_pixels;  // Total pixels in one full frame
    volatile uint32_t    captured_pixels;  // Running count of pixels written
    SemaphoreHandle_t    mutex;            // Guards concurrent flush access
    volatile bool        initialized;      // Snapshot system ready
    volatile bool        ongoing;          // A capture is in progress
} snapshot_state_t;

extern snapshot_state_t g_snapshot;
```

La marca `ongoing` es la única puerta de control: el callback de vaciado la comprueba de forma atómica antes de intentar tomar el mutex. Los datos de píxeles se escriben en bloques de hasta 120 bytes para permanecer dentro del límite seguro de búfer de pila para objetivos embebidos (consulte las restricciones de memoria en CLAUDE.md). Cuando `captured_pixels >= expected_pixels`, se limpia `ongoing`, deteniendo la captura.

Consulte el módulo ``lvgl_system`` para conocer la API de instantáneas de nivel superior (`esp3d_snapshot_deinit`).

---

## 5. Secuencia de inicialización

`board_init()` se ejecuta una sola vez desde el punto de entrada de la aplicación antes de que se inicie la tarea de la interfaz de usuario de LVGL. El orden viene fijado por las dependencias de hardware.

```mermaid
flowchart TD
    A([board_init]) --> AM[activity_manager_init]
    AM --> BL["backlight_configure\n+ backlight_set(0)"]
    BL --> DISP[ili9341_spi_configure]
    DISP --> TOUCH["init_touch_controller\nbus_i2c_init -> touch_ft6336u_configure"]
    TOUCH --> BTN[phy_buttons_configure]
    BTN --> ENC[phy_encoder_configure]
    ENC --> SWI[phy_switch_configure]
    SWI --> POT[phy_potentiometer_configure]
    POT --> BUZ[buzzer_configure]
    BUZ --> LVGL[init_lvgl]

    subgraph init_lvgl["init_lvgl()"]
        L1[lv_init] --> L2[lv_display_create]
        L2 --> L3["heap_caps_malloc buf1\n+/- buf2 con MALLOC_CAP_DMA"]
        L3 --> L4["lv_display_set_buffers\nLV_DISPLAY_RENDER_MODE_PARTIAL"]
        L4 --> L5[lv_display_set_flush_cb --> lvgl_flush_cb]
        L5 --> L6["esp_timer_create\nincrease_lvgl_tick en LVGL_TICK_PERIOD_MS"]
        L6 --> L7["esp_lcd_panel_io_register_event_callbacks\n-> notify_lvgl_flush_ready"]
        L7 --> L8["lv_indev_create x5\ntáctil / botón / codificador / interruptor / potenciómetro"]
        L8 --> L9[control_events_init]
    end

    LVGL --> DONE([Inicialización completa])

    style AM fill:#e8f4f8
    style LVGL fill:#f0f7e6
    style init_lvgl fill:#f0f7e6
    style DONE fill:#d4edda
```

**Manejo de fallos**: cada paso comprueba `ret != ESP_OK` y devuelve de inmediato con un registro de error. La función que llama (`ESP3DX::begin()`) es la responsable de detener el arranque si la inicialización de la placa falla.

La **retroiluminación** se establece en 0 antes de la inicialización de la pantalla, para que el usuario nunca vea basura en el panel durante la secuencia de inicialización. Más adelante la eleva al nivel de brillo configurado la capa de la interfaz una vez que se ha renderizado la primera pantalla.

---

## 6. Subsistemas de entrada

Todos los dispositivos de entrada se consultan mediante el temporizador interno de LVGL a través de sus callbacks de lectura registrados. El periodo de consulta de cada indev utiliza el periodo de refresco predeterminado de LVGL **excepto** el indev táctil, cuyo temporizador se acorta explícitamente a **10 ms** para reducir la probabilidad de perder ciclos rápidos de pulsación/liberación.

### 6.1 Táctil capacitivo (FT6336U)

**Callback**: `touch_read_cb()`  
**Tipo de LVGL**: `LV_INDEV_TYPE_POINTER`  
**Periodo de consulta**: 10 ms (anula el valor predeterminado)

El callback implementa detección de flancos para evitar inundar LVGL con transiciones repetidas de pulsado/no pulsado:

```mermaid
stateDiagram-v2
    [*] --> Released

    Released --> WakeUp : presionada Y activity_process_event() == false
    Released --> Pressed : presionada Y activity_process_event() == true

    WakeUp --> ConsumedHold : aún presionada (informar RELEASED a LVGL)
    ConsumedHold --> Released : soltada - ignorar la liberación

    Pressed --> Pressed : aún presionada (informar la posición en cada consulta)
    Pressed --> Released : soltada - activity_process_event()
```

- **Ciclo de activación**: el primer toque posterior al tiempo de espera de la pantalla se consume (se notifica como `RELEASED` a LVGL), de modo que solo despierta la pantalla y nunca se reenvía a la aplicación como una acción de la interfaz.
- **Notificación de posición**: mientras se mantiene pulsado, las coordenadas se reenvían a LVGL en cada ciclo de sondeo.

### 6.2 Botones físicos

**Callback**: `button_read_cb()`  
**Tipo de LVGL**: `LV_INDEV_TYPE_BUTTON`  
**Canales**: 3 (índices 0, 1, 2)

Orden de procesamiento dentro de una invocación del callback: **todas las transiciones a released se gestionan antes que las transiciones a pressed**. Esto evita el caso límite en el que un botón que pasa de released a pressed en el mismo ciclo de sondeo dispara su pulsación antes que su liberación.

Cada botón:
- Obtiene su propio `control_event_t` con `family_id = CONTROL_FAMILY_BUTTONS` y `btn_id = i`.
- Acumula `press_duration` (ms) entre el inicio de la pulsación y la liberación.
- Enruta los eventos directamente a la pantalla activa mediante `lv_obj_send_event(active_screen, LV_EVENT_PRESSED/RELEASED, &button_events[i])`.
- Aplica la misma lógica de consumo por activación que el táctil: la primera pulsación tras un periodo de inactividad se consume.

El puntero de la pantalla activa se valida antes de cada envío de evento; si la pantalla se destruye a mitad del callback, el evento se descarta silenciosamente con un mensaje de registro.

### 6.3 Codificador rotatorio

**Callback**: `encoder_read_cb()`  
**Tipo de LVGL**: `LV_INDEV_TYPE_ENCODER`  
**Dirección**: invertible por software mediante `ENCODER_INVERT_ROTATION`

El codificador utiliza un **algoritmo de velocidad adaptativo** para equilibrar la capacidad de respuesta frente a la sobrecarga de LVGL:

```mermaid
flowchart LR
    R["phy_encoder_read\nclicks != 0"] --> WAKE{"activity_process_event\n¿cada 100 ms?"}
    WAKE -- "despertar" --> IGN["ignorar\ndata.state = RELEASED"]
    WAKE -- "normal" --> DELTA["medir\ntime_since_last (ms)"]

    DELTA --> TH{"comparar con\numbrales de velocidad"}
    TH -- "< 10 ms" --> SKIP["omitir - demasiado rápido"]
    TH -- ">= SLOW_MS" --> I80["min_interval = 80 ms"]
    TH -- ">= NORMAL_MS" --> I40["min_interval = 40 ms"]
    TH -- ">= FAST_MS" --> I20["min_interval = 20 ms"]
    TH -- "< FAST_MS" --> I10["min_interval = 10 ms"]

    I80 --> SEND["Enviar hasta 5 eventos LV_EVENT_KEY\npor callback\nsteps = +-1"]
    I40 --> SEND
    I20 --> SEND
    I10 --> SEND
```

La notificación de actividad se limita a una vez cada 100 ms para evitar bloquear el callback en giros frecuentes del codificador.

Cada evento enviado a la pantalla activa lleva un `control_event_t` con:
- `family_id = CONTROL_FAMILY_ENCODER`
- `steps = +1` (horario) o `-1` (antihorario)
- `type = LV_INDEV_TYPE_ENCODER`

### 6.4  Interruptor de 4 posiciones

**Callback**: `switch_read_cb()`  
**Tipo LVGL**: `LV_INDEV_TYPE_BUTTON` (4 canales virtuales)  
**Eventos personalizados**: `LV_EVENT_SWITCH_PRESSED`, `LV_EVENT_SWITCH_RELEASED`

El interruptor modela un selector rotatorio exclusivo: solo una posición puede estar activa a la vez. El controlador (`phy_switch_read`) devuelve `ESP_ERR_INVALID_RESPONSE` para estados de varias posiciones físicamente imposibles (error de conexión del hardware o rebote de contactos). Esos estados se descartan silenciosamente y **no activan el gestor de actividad**, lo que evita despertares espurios.

Procesamiento: las transiciones de liberación se producen antes que las de pulsación (mismo patrón que los botones). Los eventos se envían directamente a la pantalla activa:

```c
lv_obj_send_event(active_screen, LV_EVENT_SWITCH_PRESSED,  &switch_events[i]);
lv_obj_send_event(active_screen, LV_EVENT_SWITCH_RELEASED, &switch_events[i]);
```

La carga útil `control_event_t` transporta `btn_id = i` (0–3) y `family_id = CONTROL_FAMILY_SWITCH`.

### 6.5 Potenciómetro analógico

**Callback**: `potentiometer_read_cb()`  
**Tipo LVGL**: `LV_INDEV_TYPE_POINTER` (reutilizado para el valor analógico)  
**Evento personalizado**: `LV_EVENT_POTENTIOMETER_CHANGED`  
**Rango mapeado**: 0–100 (desde el valor sin procesar del ADC, 0–4095)

El ADC del potenciómetro es ruidoso, por lo que el callback aplica un esquema de **umbral adaptativo**:

| Condición | Umbral |
|-----------|-----------|
| Inactivo durante más de `POT_INACTIVITY_THRESHOLD_MS` | `POT_WAKE_THRESHOLD_MAPPED` (alto — suprime el ruido del ADC) |
| Cambio de dirección detectado (uso activo) | 1 (ultrasensible) |
| Valor descendente (uso activo) | 2 |
| Valor ascendente (uso activo) | 3 |

Una **marca de tiempo de la última actividad** registra cuándo el potenciómetro produjo un cambio real por última vez. Si no se produce ningún cambio real dentro de `POT_INACTIVITY_THRESHOLD_MS`, el umbral vuelve al valor alto de supresión de ruido, de modo que el temblor del ADC en reposo no despierte la pantalla una y otra vez.

En la primera llamada, `initialization_done` fija el valor actual para que no se produzca ningún salto al iniciar.

El campo `control_event_t.steps` transporta el **valor mapeado (0–100)**, no un delta. Las pantallas que reciben `LV_EVENT_POTENTIOMETER_CHANGED` leen `.steps` como la posición absoluta del potenciómetro.

---

## 7. Canalización de la pantalla

### 7.1 Volcado de LVGL y finalización de DMA

```mermaid
sequenceDiagram
    participant LVGL as Núcleo de LVGL
    participant FCB as lvgl_flush_cb
    participant SNAP as Lógica de instantáneas
    participant LCD as esp_lcd_panel_draw_bitmap
    participant DMA as SPI DMA
    participant RCMPL as notify_lvgl_flush_ready

    LVGL->>FCB: lvgl_flush_cb(disp, area, px_map)
    FCB->>SNAP: si g_snapshot.ongoing -> escribir píxeles en el archivo (bloques <= 120 B)
    FCB->>FCB: lv_draw_sw_rgb565_swap (si DISPLAY_SWAP_COLOR_FLAG)
    FCB->>LCD: esp_lcd_panel_draw_bitmap(x1, y1, x2+1, y2+1, px_map)
    LCD->>DMA: Transferencia SPI DMA
    DMA-->>RCMPL: IRQ de on_color_trans_done
    RCMPL-->>LVGL: lv_display_flush_ready(disp)
```

`lv_display_flush_ready()` se llama **solo** desde `notify_lvgl_flush_ready()` (el callback de finalización del DMA SPI registrado mediante `esp_lcd_panel_io_register_event_callbacks()`), nunca directamente desde `lvgl_flush_cb()`. Esto garantiza que LVGL espere a que el hardware termine antes de iniciar el siguiente ciclo de renderizado.

`DISPLAY_SWAP_COLOR_FLAG` es una constante de compilación en `board_config.h`. Cuando está activada, el orden de bytes RGB565 se intercambia antes de la transferencia DMA para coincidir con el orden de bytes nativo del ILI9341.

### 7.2 Función de instantánea de pantalla

Cuando `ESP3D_SNAPSHOT_FEATURE` está habilitado, `lvgl_flush_cb()` intercepta los datos de píxeles antes de que lleguen al bus SPI. La instantánea se acumula a lo largo de varias llamadas a flush (LVGL envía áreas parciales en modo `LV_DISPLAY_RENDER_MODE_PARTIAL`) hasta que `captured_pixels >= expected_pixels`.

Restricciones clave:

- **Tamaño del fragmento**: los datos de píxeles se escriben en fragmentos de como máximo 120 bytes para permanecer dentro del límite seguro del búfer de pila para objetivos embebidos.
- **Mutex**: se intenta adquirir `g_snapshot.mutex` con un tiempo de espera cero (`xSemaphoreTake(..., 0)`). Si el mutex no está disponible, el flush continúa sin escribir, manteniendo LVGL bloqueado.
- **Recuperación de errores**: cualquier fallo de `fwrite` establece `g_snapshot.error = true` y `g_snapshot.ongoing = false`, terminando limpiamente la captura sin afectar al canal de visualización.
- **Formato de píxel**: se deduce de `sizeof(lv_color_t)` en tiempo de ejecución: 2 bytes para RGB565, 4 bytes para ARGB8888.

---

## 8. Integración con el gestor de actividad

Los cinco callbacks de entrada consultan el **gestor de actividad** antes de procesar cualquier evento. Esto crea un mecanismo unificado de despertar de la pantalla para todos los tipos de entrada.

```mermaid
flowchart TD
    INPUT["Evento de entrada detectado\n(táctil / botón / codificador / interruptor / potenciómetro)"] --> APE["activity_process_event()"]

    APE -- "devuelve true\n(el sistema ya está activo)ivo)" --> NORMAL["Reenviar el evento a LVGL\ncomo evento normal de la interfaz"]
    APE -- "devuelve false\n(el sistema estaba en suspensión / acaba de despertar)caba de despertar)" --> CONSUME["Consumir el evento\n(notificar RELEASED a LVGL)\nNO reenviar a la interfaz"]

    CONSUME --> WAKE["La pantalla despierta\nla primera entrada se descarta silenciosamente"]
    NORMAL --> UI["La pantalla activa recibe el evento"]
```

Cada tipo de entrada tiene un limitador de la comprobación de actividad ligeramente distinto:

| Entrada | Cuándo se llama a `activity_process_event()` |
|-------|------------------------------------------|
| Táctil | En cada transición de pulsación (de no pulsado a pulsado) |
| Botones | En cada transición de pulsación; en la liberación si la pulsación no fue un despertar |
| Codificador | Como máximo una vez por ventana de 100 ms |
| Switch | En cada transición válida a pulsado; los estados no válidos (multiposición) se omiten por completo |
| Potenciómetro | Solo cuando se detecta un cambio real por encima del umbral adaptativo |

Consulte [`activity_manager`](esp3d_activity_manager.md) para ver los detalles de implementación de `activity_manager_init()` y `activity_process_event()`.

---

## 9. Eventos personalizados de LVGL

Este BSP registra tres códigos de evento de LVGL que no aparecen en ningún otro BSP de placas del proyecto:

| Código de evento | Disparador | Carga útil (`user_data`) |
|-----------|---------|----------------------|
| `LV_EVENT_SWITCH_PRESSED` | El canal del switch pasa a activo | `control_event_t *` con `family_id = CONTROL_FAMILY_SWITCH`, `btn_id = 0..3` |
| `LV_EVENT_SWITCH_RELEASED` | El canal del switch pasa a inactivo | Igual |
| `LV_EVENT_POTENTIOMETER_CHANGED` | El potenciómetro cruza el umbral adaptativo | `control_event_t *` con `steps = 0..100` |

Estos códigos se registran mediante `control_events_init()` con `lv_event_register_id()`, que devuelve enteros únicos por encima de `LV_EVENT_LAST`. Las variables globales se declaran `extern` en `control_types.h` y son visibles para todas las pantallas.

**Uso en las pantallas:**

```c
// Register in a screen's create() function
lv_obj_add_event_cb(screen_obj, my_handler, LV_EVENT_SWITCH_PRESSED,       NULL);
lv_obj_add_event_cb(screen_obj, my_handler, LV_EVENT_POTENTIOMETER_CHANGED, NULL);

// In the handler
void my_handler(lv_event_t *e) {
    control_event_t *ctrl = (control_event_t *)lv_event_get_user_data(e);

    if (ctrl->family_id == CONTROL_FAMILY_SWITCH) {
        uint32_t position = ctrl->btn_id;   // 0-3
    }
    if (ctrl->family_id == CONTROL_FAMILY_POTENTIOMETER) {
        int32_t value = ctrl->steps;        // 0-100
    }
}
```

Consumidores principales de estos eventos: [`cnc_shared_screens`](cnc_shared.md) (`jog_screen`, `status_screen`, `macros_screen`).

---

## 9b. Cambios en la placa a14

| Archivo | Cambio |
|---|---|
| `board_config.h` | `BUZZER_PWM_DUTY_PERCENT` = 15 (ciclo de trabajo del tono = volumen, 1–50 %, 50 = el más fuerte). Reducido desde 50: se sospecha que los picos de corriente del amplificador SC8002B con pitidos rápidos y repetidos de teclas provocan reinicios por BROWNOUT (2026-11-01, no confirmado en hardware). |
| `buzzer_def.h` | `.duty_percent = BUZZER_PWM_DUTY_PERCENT` que se pasa a `buzzer_configure()` (ver [bsp_buzzer.md](bsp_buzzer.md)). |
| `tasks_def.h` | `STREAM_TASK_PRIORITY` 0 → **13**. Con prioridad 0, el vaciado de TX (última etapa de cada jog y de cada comando) solo se ejecutaba en el tiempo que dejaban LVGL (15) y el host de gcode (14) en el núcleo 1: se midieron 10–40 ms de latencia de planificación por jog, y hasta 500 ms más cuando entraba en acción el bucle de reintento de UART. 13 lo mantiene por debajo del host y de LVGL, pero planificable justo después de ellos; la tarea sigue durmiendo 10 ms por bucle, por lo que no puede privar de recursos a nadie (auditoría de latencia 2026-10-17, riesgo B2). |
| `lv_conf.h` | Regenerado para LVGL 9.6 (con `CONFIG_LV_CONF_SKIP=n` en los archivos sdkconfig, ver [Board_Support_Packages.md](Board_Support_Packages.md)). |

El diseño de particiones de 8 MB del PiBot (ranuras de aplicación de 3 MB, `ui_resources` en 0x620000, factory en 0x780000) se describe en [Board_Support_Packages.md](Board_Support_Packages.md).

---

## 10. Banderas de características

Todo el hardware opcional se controla mediante banderas de compilación definidas en `board_config.h` (o `sdkconfig`). El BSP se compila sin errores con cualquier combinación:

| Bandera | Protege |
|------|--------|
| `ESP3D_DISPLAY_FEATURE` | Todo el subsistema de pantalla y LVGL |
| `ESP3D_BRIGHTNESS_CONTROL_FEATURE` | Inicialización del PWM de la retroiluminación |
| `ESP3D_TOUCH_FEATURE` | `init_touch_controller`, `touch_read_cb`, `touch_indev` |
| `ESP3D_HARDWARE_BUTTONS_FEATURE` | `button_read_cb`, `button_indev` |
| `ESP3D_HARDWARE_ENCODER_FEATURE` | `encoder_read_cb`, `encoder_indev` |
| `ESP3D_HARDWARE_SWITCH_FEATURE` | `switch_read_cb`, `switch_indev`, `LV_EVENT_SWITCH_*` |
| `ESP3D_HARDWARE_POTENTIOMETER_FEATURE` | `potentiometer_read_cb`, `potentiometer_indev`, `LV_EVENT_POTENTIOMETER_CHANGED` |
| `ESP3D_BUZZER_FEATURE` | `buzzer_configure` |
| `ESP3D_SNAPSHOT_FEATURE` | Bloque de instantánea dentro de `lvgl_flush_cb` y `snapshot_state_t` |
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG` | Asigna `lvgl_buf2` (doble búfer DMA) |
| `ENCODER_INVERT_ROTATION` | Invierte la dirección horaria/antihoraria del codificador |

Las combinaciones de variantes de compilación se gestionan mediante [`pibot_pendant_v1_0_build`](pibot_pendant_v1_0_build_scripts.md).

---

## 11. Dependencias

```mermaid
graph LR
    BSP[pibot_pendant_v1_0_bsp]

    BSP --> ILI9341["disp_ili9341_spi\ndisplay_drivers_spi"]
    BSP --> BACKLIGHT["disp_backlight\ndisplay_drivers_spi"]
    BSP --> FT6336["touch_ft6336u\ntouch_drivers"]
    BSP --> I2C["bus_i2c\ncommunication_bus_drivers"]
    BSP --> ENCODER["phy_encoder\nphysical_input_drivers"]
    BSP --> BUTTONS["phy_buttons\nphysical_input_drivers"]
    BSP --> SWITCH["phy_switch\nphysical_input_drivers"]
    BSP --> POTENT["phy_potentiometer\nphysical_input_drivers"]
    BSP --> BUZZER["buzzer\nbuzzer_driver"]
    BSP --> ACT[activity_manager]
    BSP --> LVGL["lvgl\nlvgl_system"]
    BSP --> ESP_LCD["esp_lcd\nESP-IDF"]
    BSP --> ESP_TIMER["esp_timer\nESP-IDF"]
    BSP --> FREERTOS["FreeRTOS\nESP-IDF"]
```

| Dependencia | Propósito |
|-----------|---------|
| [`display_drivers_spi`](display_drivers_spi.md) | Controlador del panel SPI ILI9341 y controlador de la retroiluminación |
| [`touch_drivers`](touch_drivers.md) | Controlador táctil capacitivo FT6336U |
| [`communication_bus_drivers`](bus_drivers.md) | Inicialización compartida del bus I2C para el controlador táctil |
| [`physical_input_drivers`](physical_input.md) | Codificador (PCNT), botones GPIO, interruptor de 4 posiciones, potenciómetro (ADC) |
| [`buzzer_driver`](buzzer.md) | Salida de tono del zumbador |
| [`activity_manager`](esp3d_activity_manager.md) | Gestión del tiempo de espera de la pantalla y del despertar |
| ``lvgl_system`` | Núcleo de LVGL y subsistemas de pantalla, indev, eventos y temporizador |
| `esp_lcd` (ESP-IDF) | Abstracción de E/S del panel LCD y callbacks de finalización de DMA |
| `esp_timer` (ESP-IDF) | Temporizador de ticks de alta resolución que alimenta `lv_tick_inc` |
| `FreeRTOS` (ESP-IDF) | Mutex `SemaphoreHandle_t` utilizado en el estado de instantánea |

---

## 12. Módulos relacionados

| Módulo | Relación |
|--------|-------------|
| [`pibot_pendant_v1_0_factory_app`](pibot_pendant_v1_0_factory_app.md) | Aplicación de prueba de fábrica para el mismo hardware; utiliza su propio controlador ILI9341 ligero (`ili9341.c`) sin LVGL |
| [`pibot_pendant_v1_0_bootloader`](pibot_pendant_v1_0_bootloader.md) | Bootloader personalizado con recuperación OTA activada por pulsación de botón (`is_button_pressed`, `backup_and_erase_otadata`, `beep_confirm`) |
| [`pibot_pendant_v1_0_build`](pibot_pendant_v1_0_build_scripts.md) | Scripts de compilación (`build_one.py`, `variants.py`, `common.py`) que controlan qué flags de funciones se compilan |
| [`bsp`](bsp.md) | Todos los demás BSP de placas: referencia para entender qué es común (táctil, pantalla, botones) y qué es propio de esta placa (codificador, interruptor, potenciómetro) |
| [`cnc_shared_screens`](cnc_shared.md) | Consumidor principal de `LV_EVENT_SWITCH_PRESSED`, `LV_EVENT_POTENTIOMETER_CHANGED` y de la carga útil `control_event_t` |
| ``lvgl_system`` | Es propietario de `esp3d_snapshot_deinit()` y de `lv_timer_pause_all/resume_all`, utilizados junto con la función de captura de instantánea |
| [`activity_monitoring`](activity_monitoring.md) | Monitorización de actividad en el lado de la interfaz que complementa la integración de `activity_manager` en el lado del BSP |


## Documentos de diseño (repositorio)

- [pibot-cnc-pendant-hardware-documentation.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/hardware/pibot-cnc-pendant-hardware-documentation.md)
