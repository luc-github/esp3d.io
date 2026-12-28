---
title: "Inicialización de la placa BSP — Subsistema táctil"
---

# Inicialización de la placa BSP — Subsistema táctil

El módulo `bsp_board_initialization_touch` proporciona la inicialización del controlador táctil y la capa de integración con el dispositivo de entrada de LVGL para todas las placas que incluyen una pantalla táctil capacitiva. Se sitúa dentro del BSP de nivel de placa y se llama como parte de `board_init()`, conectando un IC táctil de hardware con el modelo de dispositivo de entrada de puntero de LVGL mediante una máquina de estados compartida que también gestiona los eventos de despertar del activity-manager.

---

## Tabla de contenidos

1. [Descripción general](#descripción-general)
2. [Posición del módulo en la jerarquía del BSP](#posición-del-módulo-en-la-jerarquía-del-bsp)
3. [Placas y controladores táctiles admitidos](#placas-y-controladores-táctiles-compatibles)
4. [Arquitectura](#arquitectura)
5. [Descripción de los componentes](#descripción-de-los-componentes)
   - [init_touch_controller](#init_touch_controller)
   - [touch_read_cb](#touch_read_cb)
6. [Máquina de estados de despertar](#máquina-de-estados-de-activación)
7. [Flujo de datos](#flujo-de-datos)
8. [Variaciones específicas de cada placa](#variaciones-específicas-de-placa)
9. [Integración con LVGL](#integración-con-lvgl)
10. [Secuencia de inicialización](#secuencia-de-inicialización)
11. [Dependencias](#dependencias)
12. [Restricciones clave](#restricciones-clave)

---

## Descripción general

Todas las placas admitidas por este módulo utilizan un IC táctil capacitivo conectado por I2C. El módulo es responsable de dos tareas:

- **Inicialización de hardware** (`init_touch_controller`): poner en marcha el bus I2C y configurar el controlador del IC táctil para que empiece a generar coordenadas táctiles sin procesar.
- **Puente con LVGL** (`touch_read_cb`): actuar como callback de lectura del dispositivo de entrada de LVGL, traduciendo los datos táctiles sin procesar en eventos de puntero de LVGL y aplicando el protocolo de despertar del activity-manager.

El módulo está protegido por el flag de compilación `ESP3D_TOUCH_FEATURE`; en las placas donde ese flag está desactivado, las funciones se excluyen por completo de la compilación.

---

## Posición del módulo en la jerarquía del BSP

```mermaid
graph TD
    board_init["board_init()"]
    init_touch["init_touch_controller()"]
    init_lvgl["init_lvgl() - [bsp_board_initialization_lvgl]"]
    touch_cb["touch_read_cb() - registrado como lv_indev"]
    display_cb["lvgl_flush_cb() - [bsp_board_initialization_display]"]
    activity["activity_manager - [Core Platform]"]
    touch_drv["Controlador del IC táctil - [bsp_touch_controllers]"]
    i2c_bus["bus_i2c - [bsp_bus_drivers]"]

    board_init --> init_touch
    board_init --> init_lvgl
    init_touch --> i2c_bus
    init_touch --> touch_drv
    init_lvgl --> touch_cb
    init_lvgl --> display_cb
    touch_cb --> touch_drv
    touch_cb --> activity
```

`bsp_board_initialization_touch` es hijo de [`bsp_board_initialization`](bsp_board_initialization.md). Sus submódulos hermanos son:

| Módulo hermano | Responsabilidad |
|---|---|
| [`bsp_board_initialization_lvgl`](bsp_board_initialization_lvgl.md) | Inicialización de la biblioteca LVGL, temporizador de tick, búferes de dibujo |
| [`bsp_board_initialization_display`](bsp_board_initialization_display.md) | `lvgl_flush_cb`, callbacks de listo para volcado VSYNC/i80 |
| [`bsp_board_initialization_inputs`](bsp_board_initialization_inputs.md) | Botones, codificador, interruptor, potenciómetro (solo pibot) |

---

## Placas y controladores táctiles compatibles

| Placa | Archivo de origen | CI táctil | Configuración del bus I2C | Escalado de coordenadas |
|---|---|---|---|---|
| `esp32s3_8048s070c` | `boards/esp32s3_8048s070c/components/bsp/board_init.c` | **GT911** | Puerto dedicado | **Sí** — resolución nativa de GT911 → píxeles de la pantalla |
| `esp32s3_bzm_tft35_gt911` | `boards/esp32s3_bzm_tft35_gt911/components/bsp/board_init.c` | **GT911** | Puerto dedicado | No |
| `esp32s3_hmi43v3` | `boards/esp32s3_hmi43v3/components/bsp/board_init.c` | **FT5x06** | Compartido con el expander de E/S TCA9554 | No |
| `esp32s3_zx3d50ce02s_usrc_4832` | `boards/esp32s3_zx3d50ce02s_usrc_4832/components/bsp/board_init.c` | **FT5x06** | Puerto dedicado | No |
| `pibot_pendant_v1_0` | `boards/pibot_pendant_v1_0/components/bsp/board_init.c` | **FT6336U** | Puerto dedicado | No |

Los detalles del controlador de GT911, FT5x06 y FT6336U están documentados en [`bsp_touch_controllers`](bsp_touch_controllers.md).

---

## Arquitectura

```mermaid
graph LR
    subgraph Hardware
        IC_GT911["GT911\n(I2C)"]
        IC_FT5X06["FT5x06\n(I2C)"]
        IC_FT6336U["FT6336U\n(I2C)"]
    end

    subgraph bsp_touch_controllers
        drv_gt911["touch_gt911_read()\ntouch_gt911_configure()"]
        drv_ft5x06["touch_ft5x06_read()\ntouch_ft5x06_configure()"]
        drv_ft6336u["touch_ft6336u_read()\ntouch_ft6336u_configure()"]
    end

    subgraph bsp_board_initialization_touch
        init_touch["init_touch_controller()"]
        read_cb["touch_read_cb()"]
        state["estado estático\nlast_pressed_state\ntouch_consumed_for_wakeup"]
    end

    subgraph activity_manager
        activity["activity_process_event()"]
    end

    subgraph LVGL
        indev["lv_indev_t POINTER\nlv_indev_data_t"]
    end

    IC_GT911 -->|I2C| drv_gt911
    IC_FT5X06 -->|I2C| drv_ft5x06
    IC_FT6336U -->|I2C| drv_ft6336u

    drv_gt911 --> init_touch
    drv_ft5x06 --> init_touch
    drv_ft6336u --> init_touch

    drv_gt911 --> read_cb
    drv_ft5x06 --> read_cb
    drv_ft6336u --> read_cb

    read_cb <--> state
    read_cb --> activity
    read_cb --> indev
```

---

## Descripción de los componentes

### `init_touch_controller`

```c
static esp_err_t init_touch_controller(void);
```

**Propósito:** Poner en marcha el bus I2C y configurar el IC táctil específico de cada placa.

**Comportamiento (todas las placas excepto hmi43v3):**

```mermaid
flowchart TD
    A([init_touch_controller llamado]) --> B["bus_i2c_init\n(port, SDA, SCL, freq)"]
    B --> C{¿I2C OK?}
    C -- No --> D[esp3d_log_e\nreturn ESP_FAIL]
    C -- Sí --> E["touch_xxx_configure\n(default_config)"]
    E --> F{¿Configuración correcta?}
    F -- No --> G[esp3d_log_e\nreturn ESP_FAIL]
    F -- Sí --> H([return ESP_OK])
```

**Caso especial — `esp32s3_hmi43v3`:**

En esta placa el bus I2C se comparte entre el expander de E/S TCA9554 (habilitación de la retroiluminación, reinicio del táctil) y el FT5x06. Por ello, el bus se inicializa en `init_io_expander()`, que se ejecuta antes que `init_touch_controller()` en `board_init()`. En consecuencia, `init_touch_controller()` en hmi43v3 **solo** llama a `touch_ft5x06_configure()`; no se realiza ninguna llamada a `bus_i2c_init()`.

```mermaid
sequenceDiagram
    participant board_init
    participant init_io_expander
    participant bus_i2c
    participant io_tca9554
    participant init_touch_controller
    participant touch_ft5x06

    board_init->>init_io_expander: call
    init_io_expander->>bus_i2c: bus_i2c_init(shared port)
    init_io_expander->>io_tca9554: io_tca9554_configure()
    board_init->>init_touch_controller: call
    Note over init_touch_controller: I2C ya activo - omitir bus_i2c_init
    init_touch_controller->>touch_ft5x06: touch_ft5x06_configure()
```

**Configuración de I2C por placa:**

| Placa | Constante de puerto | SDA | SCL | Frecuencia |
|---|---|---|---|---|
| esp32s3_8048s070c | `I2C_PORT_IDX` | `I2C_SDA_PIN` | `I2C_SCL_PIN` | `I2C_FREQ_HZ` |
| esp32s3_bzm_tft35_gt911 | `TOUCH_I2C_PORT_IDX` | `TOUCH_I2C_SDA_PIN` | `TOUCH_I2C_SCL_PIN` | `TOUCH_I2C_FREQ_HZ` |
| esp32s3_hmi43v3 | `TOUCH_I2C_PORT_IDX` *(mediante io_expander)* | `TOUCH_I2C_SDA_PIN` | `TOUCH_I2C_SCL_PIN` | `TOUCH_I2C_FREQ_HZ` |
| esp32s3_zx3d50ce02s_usrc_4832 | `TOUCH_I2C_PORT_IDX` | `TOUCH_I2C_SDA_PIN` | `TOUCH_I2C_SCL_PIN` | `TOUCH_I2C_FREQ_HZ` |
| pibot_pendant_v1_0 | desde `touch_ft6336u_default_config.i2c_port` | `TOUCH_SDA_PIN` | `TOUCH_SCL_PIN` | desde la estructura de configuración |

Todas las constantes de pines y puertos se definen por placa en `board_config.h` (no forman parte de este módulo).

---

### `touch_read_cb`

```c
static void touch_read_cb(lv_indev_t *indev, lv_indev_data_t *data);
```

**Propósito:** callback de lectura del dispositivo de entrada de LVGL para el puntero táctil. Lo llama la tarea de entrada de LVGL cada **10 ms** (periodo establecido explícitamente mediante `lv_timer_set_period(lv_indev_get_read_timer(touch_indev), 10)`).

**Responsabilidades:**
1. Leer los datos táctiles sin procesar del controlador específico de la placa.
2. Aplicar el escalado de coordenadas si es necesario (solo esp32s3_8048s070c).
3. Ejecutar la máquina de estados de activación del gestor de actividad.
4. Rellenar `data->state` y `data->point` para LVGL.

**Variables de estado estáticas (por instancia de callback):**

| Variable | Tipo | Propósito |
|---|---|---|
| `last_pressed_state` | `bool` | Registra si la consulta anterior informó de una pulsación; se usa para detectar transiciones de flanco |
| `touch_consumed_for_wakeup` | `bool` | Se establece cuando la pulsación inicial se usó únicamente para despertar el sistema; suprime el evento de liberación correspondiente |
| `last_x`, `last_y` | `uint16_t` | Coordenadas escaladas guardadas; solo esp32s3_8048s070c, para un informe estable de pulsaciones mantenidas |

---

## Máquina de estados de activación

Todas las placas implementan el mismo protocolo de activación. `activity_process_event()` se llama **solo en las transiciones de pulsación y liberación**, nunca durante una pulsación mantenida.

```mermaid
stateDiagram-v2
    [*] --> Idle : inicio del sistema

    Idle --> PressTransition : táctil pulsado Y se había liberado antes

    PressTransition --> ActivePress : activity_process_event devuelve true\ndeliver PRESSED\ntouch_consumed_for_wakeup = false
    PressTransition --> SuppressedPress : activity_process_event devuelve false\ndeliver RELEASED\ntouch_consumed_for_wakeup = true

    ActivePress --> ActivePress : sigue pulsado\ndeliver PRESSED\nactualiza point.x y point.y
    SuppressedPress --> SuppressedPress : sigue pulsado\ndeliver RELEASED

    ActivePress --> ReleaseTransition : táctil liberado Y se había pulsado antes
    SuppressedPress --> SuppressedRelease : táctil liberado Y se había pulsado antes

    ReleaseTransition --> Idle : activity_process_event\ndeliver RELEASED
    SuppressedRelease --> Idle : limpiar touch_consumed_for_wakeup\nla liberación es ignorada silenciosamente por LVGL
```

**Resumen de las reglas:**

| Condición | `data->state` entregado a LVGL | Actividad notificada |
|---|---|---|
| Transición released→pressed, sistema activo | `LV_INDEV_STATE_PRESSED` | Sí (devuelve `true`) |
| Transición released→pressed, sistema en suspensión | `LV_INDEV_STATE_RELEASED` | Sí (devuelve `false`, el sistema despierta) |
| Pulsación mantenida, no es una pulsación de despertar | `LV_INDEV_STATE_PRESSED` | No |
| Pulsación mantenida, fue una pulsación de despertar | `LV_INDEV_STATE_RELEASED` | No |
| Transición pressed→released, normal | `LV_INDEV_STATE_RELEASED` | Sí |
| Transición pressed→released, fue de despertar | `LV_INDEV_STATE_RELEASED` | No (la liberación se ignora silenciosamente) |

---

## Flujo de datos

```mermaid
sequenceDiagram
    participant LVGL_Timer as Temporizador LVGL 10 ms
    participant touch_read_cb
    participant touch_driver as Controlador del IC táctil
    participant activity as activity_manager
    participant LVGL_Core as LVGL Core

    LVGL_Timer->>touch_read_cb: poll
    touch_read_cb->>touch_driver: touch_xxx_read()
    touch_driver-->>touch_read_cb: touch_xxx_data_t {is_pressed, x, y}

    alt Táctil pulsado y transición de liberado a pulsado
        touch_read_cb->>activity: activity_process_event()
        activity-->>touch_read_cb: true activo o false despertar

        alt Sistema activo
            touch_read_cb->>LVGL_Core: state=PRESSED, point={x,y}
        else Despertar
            touch_read_cb->>LVGL_Core: state=RELEASED, press consumed
        end

    else Táctil aún presionado
        touch_read_cb->>LVGL_Core: state=PRESSED si no es wake-up, en caso contrario RELEASED

    else Táctil liberado y transición de presionado a liberado
        alt Liberación normal
            touch_read_cb->>activity: activity_process_event()
            touch_read_cb->>LVGL_Core: state=RELEASED
        else Liberación por wake-up
            touch_read_cb->>LVGL_Core: state=RELEASED ignorado silenciosamente
        end
    end
```

---

## Variaciones específicas de placa

### Escalado de coordenadas — `esp32s3_8048s070c` (GT911)

La resolución táctil interna del GT911 es independiente de la rejilla de píxeles del panel. En esta placa el área táctil puede ser mayor que la pantalla, por lo que las coordenadas sin procesar deben mapearse:

```c
uint16_t x = touch_data.x * DISPLAY_WIDTH_PX  / touch_gt911_get_x_max();
uint16_t y = touch_data.y * DISPLAY_HEIGHT_PX / touch_gt911_get_y_max();
```

`touch_gt911_get_x_max()` y `touch_gt911_get_y_max()` las proporciona el controlador del GT911 (consulte [`bsp_touch_controllers`](bsp_touch_controllers.md)). El resultado escalado se almacena en caché en las variables estáticas `last_x`/`last_y` para que los informes de pulsación mantenida sigan siendo estables incluso si las lecturas sin procesar posteriores devuelven valores intermedios ligeramente distintos.

### Bus I2C compartido — `esp32s3_hmi43v3` (FT5x06 + TCA9554)

Esta placa encamina la habilitación de la retroiluminación y la señal de reinicio del táctil a través de un expansor de E/S TCA9554 que comparte el bus I2C con el circuito integrado táctil FT5x06. El bus debe estar activo antes de configurar el expansor de E/S, y el expansor de E/S debe estar configurado antes de liberar el circuito integrado táctil del reinicio. `board_init()` impone este orden estricto:

```
activity_manager_init()
→ init_io_expander()        ← bus_i2c_init() + io_tca9554_configure()
→ disp_rm68120_configure()
→ init_touch_controller()   ← touch_ft5x06_configure() only (bus already up)
→ init_lvgl()
```

Consulte [`bsp_io_expanders`](bsp_io_expanders.md) para obtener los detalles del controlador TCA9554.

### Caché de posición en pulsación sostenida — solo `esp32s3_8048s070c`

Dado que el escalado de coordenadas se aplica en cada lectura, la variante 8048s070c almacena la última posición escalada válida en `last_x`/`last_y` y la reutiliza al informar de una pulsación continuada. Las otras cuatro placas pasan `touch_data.x`/`touch_data.y` directamente sin usar caché, porque no se necesita ningún mapeo.

---

## Integración con LVGL

El registro del táctil se realiza dentro de `init_lvgl()` (perteneciente a [`bsp_board_initialization_lvgl`](bsp_board_initialization_lvgl.md)), inmediatamente después de inicializar LVGL:

```c
touch_indev = lv_indev_create();
lv_indev_set_type(touch_indev, LV_INDEV_TYPE_POINTER);
lv_indev_set_read_cb(touch_indev, touch_read_cb);
lv_indev_set_display(touch_indev, lvgl_display);
lv_timer_set_period(lv_indev_get_read_timer(touch_indev), 10);  // 10 ms
```

La referencia `touch_indev` se expone mediante `get_touch_indev()` para que la capa de interfaz la utilice.

**Restricciones críticas de LVGL:**
- `touch_read_cb` se ejecuta en el **núcleo 1** dentro de la tarea de LVGL: sin llamadas bloqueantes, sin asignación en el montículo, sin creación de tareas de FreeRTOS.
- El callback debe devolver el control rápidamente; el temporizador de entrada de LVGL lo llama cada 10 ms de forma incondicional.
- `LV_INDEV_TYPE_POINTER` significa que LVGL lo trata como un puntero absoluto (pantalla táctil), no como un codificador relativo ni como un dispositivo de teclado numérico.

---

## Secuencia de inicialización

```mermaid
flowchart TD
    A([Se llama a board_init]) --> B[activity_manager_init]
    B --> C{ESP3D_DISPLAY_FEATURE?}
    C -- No --> Z([return ESP_OK])
    C -- Sí --> D[backlight_configure\nbacklight_set 0]
    D --> E["Configuración del IC de pantalla\np. ej. disp_ek9716_configure"]
    E --> F{ESP3D_TOUCH_FEATURE?}
    F -- No --> G[init_lvgl]
    F -- Sí --> H[init_touch_controller]
    H --> H1["bus_i2c_init\nexcepto hmi43v3 - ya hecho"]
    H1 --> H2[touch_xxx_configure]
    H2 --> G
    G --> I1[lv_init]
    I1 --> I2[lv_display_create / establecer búferes]
    I2 --> I3[lv_display_set_flush_cb → lvgl_flush_cb]
    I3 --> I4[inicio de esp_timer → increase_lvgl_tick]
    I4 --> I5{ESP3D_TOUCH_FEATURE?}
    I5 -- Sí --> I6["lv_indev_create POINTER\nlv_indev_set_read_cb → touch_read_cb\nperiodo del timer = 10 ms"]
    I6 --> J[backlight_set DEFAULT_LEVEL]
    I5 -- No --> J
    J --> K[control_events_init]
    K --> Z
```

---

## Dependencias

### Dependencias internas

| Dependencia | Función | Documentación |
|---|---|---|
| `bus_i2c` | Inicialización del bus I2C (`bus_i2c_init`) | [`bsp_bus_drivers`](bsp_bus_drivers.md) |
| Controladores de CI táctil (GT911, FT5x06, FT6336U) | Lectura de datos táctiles sin procesar, configuración del controlador, consultas de resolución máxima | [`bsp_touch_controllers`](bsp_touch_controllers.md) |
| `io_tca9554` | Expansor de E/S en hmi43v3; el bus I2C compartido debe inicializarse antes del táctil | [`bsp_io_expanders`](bsp_io_expanders.md) |
| `activity_manager` | Seguimiento de eventos de despertar mediante `activity_process_event()` | [`bsp_board_initialization`](bsp_board_initialization.md) |
| `bsp_board_initialization_lvgl` | Define `init_lvgl()`, donde se crea y registra el indev de LVGL | [`bsp_board_initialization_lvgl`](bsp_board_initialization_lvgl.md) |
| `bsp_board_initialization_display` | Define la ruta de volcado de la pantalla; el táctil y la pantalla comparten la llamada a `init_lvgl()` | [`bsp_board_initialization_display`](bsp_board_initialization_display.md) |

### API externas de ESP-IDF / LVGL utilizadas

| API | Propósito |
|---|---|
| `lv_indev_create()` | Crear el dispositivo de entrada de LVGL |
| `lv_indev_set_type(…, LV_INDEV_TYPE_POINTER)` | Declararlo como puntero absoluto (pantalla táctil) |
| `lv_indev_set_read_cb(…, touch_read_cb)` | Registrar el callback de lectura |
| `lv_indev_set_display()` | Vincular el dispositivo de entrada a la pantalla |
| `lv_timer_set_period(lv_indev_get_read_timer(…), 10)` | Anular el período de sondeo predeterminado y fijarlo en 10 ms |
| `touch_gt911_get_x_max()` / `touch_gt911_get_y_max()` | Consultar la resolución nativa del GT911 para el escalado de coordenadas |

---

## Restricciones clave

| Restricción | Detalle |
|---|---|
| **LVGL de un solo hilo** | `touch_read_cb` se ejecuta en el núcleo 1 dentro de la tarea de LVGL. No debe bloquear, asignar memoria dinámicamente ni llamar a ninguna API que no sea segura para tareas con esta prioridad. |
| **Protocolo del gestor de actividad** | `activity_process_event()` se llama **solo en las transiciones de pulsación/liberación**, nunca durante una pulsación mantenida. Llamarlo en cada sondeo provocaría reinicios de actividad espurios y una detección incorrecta del despertar. |
| **Supresión de la pulsación de despertar** | La primera pulsación después de un despertar se oculta deliberadamente a LVGL para evitar que toques accidentales provoquen acciones de la interfaz al despertar la pantalla. |
| **Disponibilidad del escalado de coordenadas (8048s070c)** | `touch_gt911_get_x_max()` y `touch_gt911_get_y_max()` deben devolver valores válidos después de que `init_touch_controller()` finalice. El controlador del GT911 los rellena durante `touch_gt911_configure()`. |
| **Orden del bus I2C (hmi43v3)** | En hmi43v3, `init_io_expander()` **debe** ejecutarse antes que `init_touch_controller()`. El expansor TCA9554 controla la línea de reinicio del FT5x06; llamar a `touch_ft5x06_configure()` antes de que el expansor esté listo deja el CI táctil en estado de reinicio y provoca un fallo de inicialización. |
| **Período de sondeo de 10 ms** | El período de sondeo de entrada predeterminado de LVGL es `LV_DEF_REFR_PERIOD` (~30 ms). Este módulo lo anula y lo fija en 10 ms para reducir la latencia entre el toque y el evento y evitar perder ciclos rápidos de pulsación/liberación en todas las placas compatibles. |
| **Sin asignación en el montículo dentro del callback** | Las estructuras de datos táctiles se declaran como variables locales en la pila dentro de `touch_read_cb`: no hay asignación dinámica por ciclo de sondeo. |
