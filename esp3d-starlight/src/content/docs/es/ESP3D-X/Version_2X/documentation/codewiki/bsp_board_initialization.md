---
title: "BSP Board Initialization"
---

# BSP Board Initialization

## Descripción general

El módulo **BSP Board Initialization** es el punto de entrada de la abstracción de hardware para todas las placas compatibles del firmware del mando ESP3D. Cada placa incluye su propio `board_init.c`, que implementa una interfaz C común (`board_init.h`) que la aplicación llama una sola vez al arrancar mediante `ESP3DX::begin()`.

El módulo se encarga de:
- Encender y configurar el panel de visualización (SPI / I80 / RGB paralelo)
- Configurar los búferes de dibujo de LVGL, la canalización de volcado y el temporizador de tick
- Registrar con LVGL los dispositivos de entrada táctil, botones, codificadores, interruptores y potenciómetros
- Inicializar el gestor de actividad (arbitraje de despertar/sueño de la pantalla)
- Delegar en `control_events_init()` para registrar los eventos personalizados de LVGL propios de cada placa

Las placas que no tienen pantalla (p. ej. `fysetc_wifi_pro`) implementan un stub mínimo que sigue cumpliendo la interfaz.

---

## Placas compatibles

| ID de placa | Pantalla | Bus | CI táctil | Entradas adicionales |
|---|---|---|---|---|
| `esp32s3_8048s070c` | EK9716 800×480 | RGB paralelo | GT911 | — |
| `esp32s3_bzm_tft35_gt911` | ST7796 480×320 | SPI | GT911 | — |
| `esp32s3_hmi43v3` | RM68120 800×480 | I80 | FT5x06 | Expansor de E/S TCA9554 |
| `esp32s3_zx3d50ce02s_usrc_4832` | ST7796 480×320 | I80 | FT5x06 | — |
| `fysetc_wifi_pro` | *(ninguna)* | — | — | — |
| `pibot_pendant_v1_0` | ILI9341 320×240 | SPI | FT6336U | Botones, codificador, interruptor de 4 posiciones, potenciómetro, zumbador |

---

## Descripción general de la arquitectura

```mermaid
graph TD
    APP["app_main / ESP3DX::begin()"]
    BI["board_init()"]
    AM["activity_manager_init()"]
    BL["backlight_configure() + set(0)"]
    DISP["Configuración del panel de visualización\n(SPI / I80 / RGB)"]
    TC["init_touch_controller()"]
    LVGL["init_lvgl()"]
    CE["control_events_init()"]
    BL_ON["backlight_set(DEFAULT_LEVEL)"]

    APP --> BI
    BI --> AM
    BI --> BL
    BI --> DISP
    BI --> TC
    BI --> LVGL
    LVGL --> CE
    BI --> BL_ON

    subgraph "init_lvgl()"
        LVI["lv_init()"]
        LVD["lv_display_create()"]
        LVB["Asignar búfer(es) de dibujo\nDMA / SPIRAM"]
        LVF["lv_display_set_flush_cb()"]
        LVT["esp_timer_create(increase_lvgl_tick)"]
        LVR["lv_indev_create() × N"]

        LVI --> LVD --> LVB --> LVF --> LVT --> LVR
    end
```

---

## Secuencia de inicialización

```mermaid
sequenceDiagram
    participant App as Aplicación
    participant BI as board_init()
    participant AM as ActivityManager
    participant Panel as Panel de visualización
    participant Touch as CIR táctil
    participant LVGL as LVGL

    App->>BI: board_init()
    BI->>AM: activity_manager_init()
    AM-->>BI: ESP_OK
    BI->>Panel: configurar (SPI/I80/RGB)
    Panel-->>BI: ESP_OK + identificador del panel
    BI->>Touch: init_touch_controller()
    Touch-->>BI: ESP_OK
    BI->>LVGL: init_lvgl()
    LVGL->>LVGL: lv_init()
    LVGL->>LVGL: lv_display_create()
    LVGL->>LVGL: heap_caps_malloc(draw buf)
    LVGL->>LVGL: registrar flush_cb / temporizador de tick
    LVGL->>LVGL: lv_indev_create() por dispositivo
    LVGL-->>BI: ESP_OK
    BI->>Panel: backlight_set(DEFAULT)
    BI-->>App: ESP_OK
```

---

## Variantes del pipeline de volcado de pantalla

El `lvgl_flush_cb()` de cada placa envía una región de píxeles renderizada al panel mediante una de tres estrategias de sincronización, según el tipo de bus de la pantalla:

```mermaid
graph LR
    LVGL["Motor de renderizado de LVGL"]

    subgraph "SPI (ILI9341 / ST7796)"
        SPI_CB["lvgl_flush_cb()"]
        SPI_DMA["esp_lcd_panel_draw_bitmap()"]
        SPI_DONE["notify_lvgl_flush_ready()\n(ISR de on_color_trans_done)"]
        SPI_CB --> SPI_DMA --> SPI_DONE
    end

    subgraph "I80 (RM68120 / ST7796-I80)"
        I80_CB["lvgl_flush_cb()"]
        I80_DMA["esp_lcd_panel_draw_bitmap()"]
        I80_ISR["i80_flush_ready_cb()\n(ISR de fin de bus I80)"]
        I80_CB --> I80_DMA --> I80_ISR
    end

    subgraph "RGB parallel (EK9716)"
        RGB_CB["lvgl_flush_cb()"]
        RGB_SEM1["xSemaphoreGive(sem_gui_ready)"]
        RGB_SEM2["xSemaphoreTake(sem_vsync_end)"]
        RGB_DMA["esp_lcd_panel_draw_bitmap()"]
        RGB_VSYNC["disp_on_vsync_event()\n(ISR de VSYNC)"]
        RGB_CB --> RGB_SEM1
        RGB_VSYNC --> RGB_SEM2
        RGB_SEM1 --> RGB_SEM2 --> RGB_DMA
    end

    LVGL --> SPI_CB
    LVGL --> I80_CB
    LVGL --> RGB_CB
```

---

## Diagrama de interacción entre componentes

```mermaid
graph TD
    BSP["bsp_board_initialization\n(board_init.c)"]

    BSP -->|"configura"| DISP_DRV["Controladores de pantalla\n(SPI / I80 / RGB)"]
    BSP -->|"configura"| TOUCH_DRV["Controladores táctiles\n(GT911 / FT5x06 / FT6336U)"]
    BSP -->|"configura"| PHY_IN["Entradas físicas\n(botones / codificador / interruptor / potenciómetro)"]
    BSP -->|"alimenta"| LVGL_INT["Integración con LVGL\n(pantalla + registro de indev)"]
    BSP -->|"inicializa"| ACT_MGR["Gestor de actividad\n(arbitraje de despertar/sueño)"]
    BSP -->|"delegate"| CE["Eventos de control\n(eventos LVGL específicos de cada placa)"]
    BSP -->|"usa"| BUS_DRV["Controladores de bus\n(I2C / SPI)"]
    BSP -->|"usa"| IO_EXP["Expandidores de E/S\n(TCA9554 en hmi43v3)"]
    BSP -->|"usa (PiBot)"| BUZZ["Zumbador"]

    LVGL_INT -->|"se ejecuta en"| LVGL_CORE["LVGL (Core 1)"]
    DISP_DRV -->|"manejador del panel →"| LVGL_INT
    TOUCH_DRV -->|"datos táctiles →"| LVGL_INT
    PHY_IN -->|"eventos de entrada →"| LVGL_INT
```

---

## Documentación de los submódulos

El módulo `bsp_board_initialization` se documenta además en cuatro archivos de submódulo. Cada archivo es autónomo y se centra en un área funcional que se comparte (o se especializa) entre las variantes de placa.

| Archivo de submódulo | Alcance | Placas cubiertas |
|---|---|---|
| [bsp_board_initialization_lvgl.md](bsp_board_initialization_lvgl.md) | `init_lvgl()`, `increase_lvgl_tick()`, asignación del búfer de dibujo (DMA frente a SPIRAM), registro de la pantalla/indev de LVGL, funciones de acceso (`get_lvgl_display`, `get_lvgl_lock`, `get_touch_indev`) | Todas las placas con pantalla |
| [bsp_board_initialization_display.md](bsp_board_initialization_display.md) | `lvgl_flush_cb()` por tipo de bus, `notify_lvgl_flush_ready` (SPI), `i80_flush_ready_cb` (I80), `disp_on_vsync_event` + sincronización con doble semáforo (RGB), parche del reloj de píxeles `bsp_accessFs` / `bsp_releaseFs` | Todas las placas con pantalla |
| [bsp_board_initialization_touch.md](bsp_board_initialization_touch.md) | `init_touch_controller()`, máquina de estados de despertar de `touch_read_cb()` (detección de transiciones, indicador de consumido para despertar), mapeo de coordenadas nativas de GT911 al panel | Todas las placas táctiles |
| [bsp_board_initialization_inputs.md](bsp_board_initialization_inputs.md) | `button_read_cb()` (3 botones, despertar por botón, `LV_EVENT_PRESSED/RELEASED`), `encoder_read_cb()` (velocidad adaptativa, normalización de ±1 paso), `switch_read_cb()` (4 posiciones, protección frente a estado no válido), `potentiometer_read_cb()` (mapeo ADC→0–100, umbral adaptativo, tiempo de espera por inactividad) | Solo `pibot_pendant_v1_0` |

---

## Placa sin pantalla — fysetc_wifi_pro

La placa `fysetc_wifi_pro` no tiene pantalla, ni panel táctil, ni controles de hardware. Su `board_init()` es un stub mínimo:

```c
esp_err_t board_init(void)
{
    esp3d_log("Initializing %s %s", BOARD_NAME_STR, BOARD_VERSION_STR);
    esp3d_log("Headless WiFi+SD board — no display, no touch, no hardware controls");
    return ESP_OK;
}
```

Esta placa actúa puramente como puerta de enlace de red y SD; toda la interfaz de usuario se ejecuta sobre la WebUI servida desde la capa [Red, servicios web y descubrimiento](Network_and_Web_Services.md).

---

## Relaciones con otros módulos

| Módulo relacionado | Relación |
|---|---|
| [Eventos de control BSP](bsp_control_events.md) | `control_events_init()` se llama al final de `board_init()` para registrar los eventos personalizados de LVGL propios de la placa y los enlaces de grupos de dispositivos de entrada |
| [Controladores de pantalla — SPI](display_drivers_spi.md) | `board_init` llama a `ili9341_spi_configure()` / `st7796_spi_configure()` para obtener los manejadores del panel y de E/S que se usan en `init_lvgl()` |
| [Controladores de pantalla — I80](display_drivers_i80.md) | `board_init` llama a `disp_rm68120_configure()` / `disp_st7796_i80_configure()` y pasa la ISR `i80_flush_ready_cb` |
| [Controladores de pantalla — RGB](display_drivers_rgb.md) | `board_init` llama a `disp_ek9716_configure()` y registra `disp_on_vsync_event` mediante `esp_lcd_rgb_panel_register_event_callbacks()` |
| [Controladores táctiles](touch_controllers.md) | `init_touch_controller()` delega en `touch_gt911_configure()`, `touch_ft5x06_configure()` o `touch_ft6336u_configure()` |
| [Expandidores de E/S](io_expanders.md) | `esp32s3_hmi43v3` llama a `io_tca9554_configure()` antes de inicializar la pantalla o el táctil para controlar el bus I2C compartido |
| [Controladores de bus](bus_drivers.md) | Todos los controladores táctiles comparten un bus I2C inicializado por `bus_i2c_init()` dentro de `init_touch_controller()` |
| [Entradas físicas](physical_inputs.md) | El mando PiBot configura `phy_buttons`, `phy_encoder`, `phy_switch`, `phy_potentiometer` dentro de `board_init()` |
| [Zumbador](buzzer.md) | El mando PiBot llama a `buzzer_configure()` dentro de `board_init()` |
| [Marco de UI — display_core](ui_core.md) | La tarea de LVGL (`tft_ui_task`) recoge el manejador de la pantalla y el bloqueo devueltos por `get_lvgl_display()` / `get_lvgl_lock()` |
| [Plataforma principal — activity_manager](esp3d_activity_manager.md) | `activity_manager_init()` es la primera llamada en cada `board_init()`; `activity_process_event()` se usa en cada callback de lectura de entrada |

---

## Flags de funcionalidad clave en tiempo de compilación

| Flag | Efecto |
|---|---|
| `ESP3D_DISPLAY_FEATURE` | Protege toda la inicialización de la pantalla y de LVGL; sin él, `board_init()` solo llama a `activity_manager_init()` |
| `ESP3D_TOUCH_FEATURE` | Habilita `init_touch_controller()` y registra `touch_indev` en LVGL |
| `ESP3D_BRIGHTNESS_CONTROL_FEATURE` | Habilita `backlight_configure()` y el ajuste a 0 / ajuste al valor predeterminado alrededor de la inicialización de la pantalla |
| `ESP3D_SNAPSHOT_FEATURE` | Habilita la captura de píxeles a archivo dentro de `lvgl_flush_cb` (captura de pantalla en SD) |
| `ESP3D_PATCH_FS_ACCESS_RELEASE` | Habilita `bsp_accessFs()` / `bsp_releaseFs()` para limitar el reloj de píxeles RGB durante el acceso a SD |
| `ESP3D_HARDWARE_BUTTONS_FEATURE` | Habilita `button_read_cb()` y `button_indev` (solo PiBot) |
| `ESP3D_HARDWARE_ENCODER_FEATURE` | Habilita `encoder_read_cb()` y `encoder_indev` (solo PiBot) |
| `ESP3D_HARDWARE_SWITCH_FEATURE` | Habilita `switch_read_cb()` y `switch_indev` (solo PiBot) |
| `ESP3D_HARDWARE_POTENTIOMETER_FEATURE` | Habilita `potentiometer_read_cb()` y `potentiometer_indev` (solo PiBot) |
| `ESP3D_BUZZER_FEATURE` | Habilita `buzzer_configure()` (solo PiBot) |
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG` | Reserva un segundo búfer de dibujo para reducir el desgarro de imagen en placas SPI/I80 |
