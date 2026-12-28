---
title: "Módulo de inicialización de la placa BSP"
---

# Módulo de inicialización de la placa BSP

## Descripción general

El módulo `bsp_bsp_board_initialization` es la **capa de inicialización de hardware específica de cada placa** para el segundo nivel de placas admitidas en el firmware del mando para ESP32/ESP32-S3. Cada variante de placa de este módulo aporta una implementación concreta de `board_init.c` que pone en marcha su combinación específica de controlador de pantalla, controlador táctil, entradas físicas y framework LVGL en la secuencia correcta.

Este módulo es hijo del módulo más amplio [`bsp`](bsp.md) y funciona como el punto de integración de más bajo nivel entre los controladores de hardware sin procesar y el sistema de UI basado en LVGL. Es responsable del **temporizador de tick de LVGL**, la **canalización de volcado de la pantalla**, el **registro de dispositivos de entrada** y del **parche opcional de PCLK para el acceso al sistema de archivos** en las placas con panel RGB.

---

## Placas cubiertas

| Placa | SoC | Pantalla | Bus | Táctil | Entradas adicionales |
|---|---|---|---|---|---|
| `esp32s3_8048s070c` | ESP32-S3 | EK9716 | RGB paralelo | GT911 | — |
| `esp32s3_bzm_tft35_gt911` | ESP32-S3 | ST7796 | SPI | GT911 | — |
| `esp32s3_hmi43v3` | ESP32-S3 | RM68120 | Intel 8080 (i80) | FT5x06 | Expansor de E/S TCA9554 |
| `esp32s3_zx3d50ce02s_usrc_4832` | ESP32-S3 | ST7796 | Intel 8080 (i80) | FT5x06 | — |
| `fysetc_wifi_pro` | ESP32-S3 | — | — | — | WiFi+SD sin pantalla |
| `pibot_pendant_v1_0` | ESP32 | ILI9341 | SPI | FT6336U | Botones, codificador, interruptor de 4 posiciones, potenciómetro, zumbador |

---

## Arquitectura

### Posición del módulo en la jerarquía del BSP

```mermaid
graph TD
    HAL["Capa_de_Abstracción_de_Hardware"]
    BSP["bsp (módulo principal)"]
    THIS["bsp_bsp_board_initialization\n(este módulo)"]
    CTRL["bsp_bsp_control_events"]
    DISP_SPI["bsp_display_drivers_spi"]
    DISP_I80["bsp_display_drivers_i80"]
    DISP_RGB["bsp_display_drivers_rgb"]
    TOUCH["bsp_touch_controllers"]
    IO_EXP["bsp_io_expanders"]
    BUS["bsp_bus_drivers"]
    PHY["bsp_physical_inputs"]
    BUZZ["bsp_buzzer"]

    HAL --> BSP
    BSP --> THIS
    BSP --> CTRL
    BSP --> DISP_SPI
    BSP --> DISP_I80
    BSP --> DISP_RGB
    BSP --> TOUCH
    BSP --> IO_EXP
    BSP --> BUS
    BSP --> PHY
    BSP --> BUZZ

    THIS --> CTRL
    THIS --> DISP_SPI
    THIS --> DISP_I80
    THIS --> DISP_RGB
    THIS --> TOUCH
    THIS --> IO_EXP
    THIS --> BUS
    THIS --> PHY
    THIS --> BUZZ
```

### Cómo se integra en el firmware

```mermaid
graph LR
    MAIN["main.cpp\napp_main()"]
    CORE["Plataforma base\nESP3DX::begin()"]
    BOARD["board_init()\n(este módulo)"]
    LVGL["Framework LVGL\ntft_ui_task - Núcleo 1"]
    UI["Framework de UI\nUIManager / Pantallas"]
    HW["Controladores de hardware\npantalla / táctil / entradas"]

    MAIN --> CORE
    CORE --> BOARD
    BOARD --> HW
    BOARD --> LVGL
    LVGL --> UI

    style BOARD fill:#f0ad4e,color:#000
```

`board_init()` se llama al inicio de la secuencia de arranque del sistema. Debe completarse antes de que `tft_ui_task` empiece a ejecutar LVGL en el Core 1. Todas las llamadas a LVGL a partir de ese punto deben estar protegidas por el mutex `lvgl_api_lock` que devuelve `get_lvgl_lock()`.

---

## Relaciones entre componentes por placa

```mermaid
graph TD
    subgraph rgb ["esp32s3_8048s070c - panel RGB"]
        B1_INIT["board_init()"]
        B1_EK["disp_ek9716_configure()"]
        B1_I2C["bus_i2c_init()"]
        B1_GT["touch_gt911_configure()"]
        B1_LVGL["init_lvgl()"]
        B1_VSYNC["disp_on_vsync_event() - ISR de VSYNC"]
        B1_FLUSH["lvgl_flush_cb()"]
        B1_FS["bsp_accessFs() / bsp_releaseFs()"]

        B1_INIT --> B1_EK
        B1_INIT --> B1_I2C --> B1_GT
        B1_INIT --> B1_LVGL --> B1_FLUSH
        B1_VSYNC -.->|semáforo de VSYNC| B1_FLUSH
        B1_FS -.->|limitar PCLK| B1_EK
    end

    subgraph spi_bzm ["esp32s3_hmi43v3 - panel i80 + expansor de E/S"]
        B2_INIT["board_init()"]
        B2_ST["st7796_spi_configure()"]
        B2_GT2["touch_gt911_configure()"]
        B2_LVGL2["init_lvgl()"]
        B2_CB["notify_lvgl_flush_ready() - ISR de DMA"]
        B2_FLUSH2["lvgl_flush_cb()"]

        B2_INIT --> B2_ST
        B2_INIT --> B2_GT2
        B2_INIT --> B2_LVGL2 --> B2_FLUSH2
        B2_CB -.->|DMA finalizado| B2_LVGL2
    end

    subgraph i80_hmi ["esp32s3_hmi43v3 - panel i80 + expansor de E/S"]
        B3_INIT["board_init()"]
        B3_I2C["bus_i2c_init()"]
        B3_TCA["io_tca9554_configure()"]
        B3_RM["disp_rm68120_configure()"]
        B3_FT["touch_ft5x06_configure()"]
        B3_LVGL3["init_lvgl()"]
        B3_CB3["i80_flush_ready_cb() - ISR de i80"]
        B3_FLUSH3["lvgl_flush_cb()"]

        B3_INIT --> B3_I2C --> B3_TCA --> B3_RM
        B3_INIT --> B3_FT
        B3_INIT --> B3_LVGL3 --> B3_FLUSH3
        B3_CB3 -.->|transferencia completada| B3_LVGL3
    end

    subgraph pibot ["pibot_pendant_v1_0 - SPI + todas las entradas físicas"]
        P_INIT["board_init()"]
        P_ILI["ili9341_spi_configure()"]
        P_FT6["touch_ft6336u_configure()"]
        P_BTN["phy_buttons_configure()"]
        P_ENC["phy_encoder_configure()"]
        P_SW["phy_switch_configure()"]
        P_POT["phy_potentiometer_configure()"]
        P_BUZ["buzzer_configure()"]
        P_LVGL["init_lvgl()"]
        P_DONE["notify_lvgl_flush_ready() - DMA ISR"]

        P_INIT --> P_ILI
        P_INIT --> P_FT6
        P_INIT --> P_BTN
        P_INIT --> P_ENC
        P_INIT --> P_SW
        P_INIT --> P_POT
        P_INIT --> P_BUZ
        P_INIT --> P_LVGL
        P_DONE -.->|DMA completado| P_LVGL
    end
```

---

## Flujos de inicialización

### `board_init()` — Secuencia común

```mermaid
flowchart TD
    START(["Se llama a board_init()"])
    ACT["activity_manager_init()"]
    BL_OFF["backlight_set(0)\nsi ESP3D_BRIGHTNESS_CONTROL_FEATURE"]
    IO_EXP["init_io_expander()\nsolo hmi43v3"]
    DISP["Configuración del controlador de pantalla\nespecífica de la placa"]
    TOUCH_INIT["init_touch_controller()\nsi ESP3D_TOUCH_FEATURE"]
    PHYS["Inicialización de las entradas físicas\nsolo pibot: botones / codificador / interruptor / potenciómetro / zumbador"]
    LVGL_INIT["init_lvgl()"]
    BL_ON["backlight_set(DEFAULT_LEVEL)\nsi ESP3D_BRIGHTNESS_CONTROL_FEATURE"]
    CTRL["control_events_init()"]
    DONE(["board_init() → ESP_OK"])

    START --> ACT --> BL_OFF --> IO_EXP --> DISP --> TOUCH_INIT --> PHYS --> LVGL_INIT --> BL_ON --> CTRL --> DONE

    style START fill:#27ae60,color:#fff
    style DONE fill:#27ae60,color:#fff
    style IO_EXP fill:#e8d5a3,color:#000
    style BL_OFF fill:#e8d5a3,color:#000
    style BL_ON fill:#e8d5a3,color:#000
    style PHYS fill:#e8d5a3,color:#000
```

> Los pasos con fondo beige son condicionales según las banderas de funciones en tiempo de compilación (`ESP3D_BRIGHTNESS_CONTROL_FEATURE`, `ESP3D_TOUCH_FEATURE`, `ESP3D_HARDWARE_BUTTONS_FEATURE`, etc.). `fysetc_wifi_pro` omite todos los pasos de pantalla y de entrada — su `board_init()` registra el estado sin pantalla y retorna de inmediato.

### `init_lvgl()` — Secuencia interna

```mermaid
flowchart TD
    START2(["Se llama a init_lvgl()"])
    LVINIT["lv_init()"]
    GET_HANDLE["Obtener el identificador de panel/IO\ndel controlador de pantalla (getter específico de la placa)"]
    CREATE_DISP["lv_display_create(WIDTH, HEIGHT)"]
    ALLOC["heap_caps_malloc(draw_buf_size)\nSPIRAM para RGB - DMA para SPI e i80"]
    SET_BUF["lv_display_set_buffers(buf1, buf2, size)\nLV_DISPLAY_RENDER_MODE_PARTIAL"]
    SET_FMT["lv_display_set_color_format(LV_COLOR_FORMAT_RGB565)"]
    SET_FLUSH["lv_display_set_flush_cb(lvgl_flush_cb)"]
    TICK_TIMER["esp_timer_create() + esp_timer_start_periodic()\nincrease_lvgl_tick cada LVGL_TICK_PERIOD_MS"]
    REG_CB["Registrar el callback de finalización del controlador\nnotify_lvgl_flush_ready / i80_flush_ready_cb /\ndisp_on_vsync_event (específico de la placa)"]
    TOUCH_INDEV["lv_indev_create(LV_INDEV_TYPE_POINTER)\ntouch_read_cb - si ESP3D_TOUCH_FEATURE"]
    EXTRA_INDEV["Registrar indevs adicionales\nbotón / codificador / interruptor / potenciómetro\nsolo pibot_pendant_v1_0"]
    DONE2(["init_lvgl() → ESP_OK"])

    START2 --> LVINIT --> GET_HANDLE --> CREATE_DISP --> ALLOC --> SET_BUF --> SET_FMT --> SET_FLUSH --> TICK_TIMER --> REG_CB --> TOUCH_INDEV --> EXTRA_INDEV --> DONE2

    style START2 fill:#2980b9,color:#fff
    style DONE2 fill:#2980b9,color:#fff
    style EXTRA_INDEV fill:#e8d5a3,color:#000
```

---

## Flujo de volcado de pantalla por tipo de bus

Cada tipo de bus utiliza un mecanismo diferente para indicar a LVGL que el hardware ha consumido los datos del fotograma.

### SPI — ILI9341 (pibot) y ST7796-SPI (bzm_tft35)

```mermaid
sequenceDiagram
    participant LVGL as LVGL (Core 1)
    participant FLUSH as lvgl_flush_cb()
    participant DRV as SPI DMA
    participant ISR as notify_lvgl_flush_ready() [ISR]

    LVGL->>FLUSH: Renderizado completo → se invoca flush_cb
    FLUSH->>FLUSH: Captura de píxeles de la instantánea [si ESP3D_SNAPSHOT_FEATURE]
    FLUSH->>FLUSH: lv_draw_sw_rgb565_swap() [si DISPLAY_SWAP_COLOR_FLAG]
    FLUSH->>DRV: esp_lcd_panel_draw_bitmap() - DMA asíncrono
    Note over DRV,ISR: La transferencia DMA se ejecuta en segundo plano
    DRV-->>ISR: se dispara on_color_trans_done
    ISR->>LVGL: lv_display_flush_ready()
    LVGL->>LVGL: Se programa el siguiente renderizado
```

### Intel 8080 / i80 — RM68120 (hmi43v3) y ST7796-i80 (zx3d50)

```mermaid
sequenceDiagram
    participant LVGL as LVGL (Core 1)
    participant FLUSH as lvgl_flush_cb()
    participant DRV as Bus i80
    participant ISR as i80_flush_ready_cb() [ISR]

    LVGL->>FLUSH: Renderizado completo → llamar a flush_cb
    FLUSH->>FLUSH: Captura de píxeles de la instantánea [si ESP3D_SNAPSHOT_FEATURE]
    FLUSH->>FLUSH: lv_draw_sw_rgb565_swap() [si DISPLAY_SWAP_COLOR_FLAG]
    FLUSH->>DRV: esp_lcd_panel_draw_bitmap()
    DRV-->>ISR: Transferencia completa - registrada en el momento de la configuración
    ISR->>LVGL: lv_display_flush_ready()
    LVGL->>LVGL: Programar el siguiente renderizado
```

### RGB paralelo — EK9716 (8048s070c) — Sin desgarro con VSYNC

```mermaid
sequenceDiagram
    participant LVGL as LVGL (Core 1)
    participant FLUSH as lvgl_flush_cb()
    participant DRV as Panel RGB
    participant VSYNC as disp_on_vsync_event() [VSYNC ISR]

    Note over LVGL,VSYNC: Dos semáforos binarios: sem_gui_ready y sem_vsync_end

    LVGL->>FLUSH: Renderizado completo → llamar a flush_cb
    FLUSH->>FLUSH: Captura de píxeles de instantánea [si ESP3D_SNAPSHOT_FEATURE]
    FLUSH->>FLUSH: lv_draw_sw_rgb565_swap() [si DISPLAY_SWAP_COLOR_FLAG]
    FLUSH->>FLUSH: xSemaphoreGive(sem_gui_ready)
    FLUSH->>FLUSH: xSemaphoreTake(sem_vsync_end, portMAX_DELAY) - BLOQUEA
    Note over DRV,VSYNC: Se produce la interrupción VSYNC de hardware
    DRV-->>VSYNC: callback on_vsync
    VSYNC->>VSYNC: xSemaphoreTakeFromISR(sem_gui_ready)
    VSYNC->>VSYNC: xSemaphoreGiveFromISR(sem_vsync_end)
    FLUSH->>DRV: esp_lcd_panel_draw_bitmap()
    FLUSH->>LVGL: lv_display_flush_ready()
    LVGL->>LVGL: Programar el siguiente renderizado
```

> **¿Por qué la sincronización con VSYNC?** Los paneles RGB escanean continuamente desde un búfer de fotogramas compartido en la PSRAM. Sin esta sincronización, la escritura de nuevos datos de píxeles compite con el escaneado en curso y produce un desgarro visible. Los dos semáforos garantizan que los datos de píxeles se escriban solo durante el intervalo de blanking vertical. Consulte [`docs/architecture/display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) para conocer el modelo completo del controlador RGB.

---

## Entrada táctil y gestión del despertar

Todas las placas con pantalla táctil implementan el mismo **patrón de consumo del despertar** en `touch_read_cb()`. El primer evento táctil tras un tiempo de inactividad despierta la pantalla, pero **no se reenvía a la interfaz**, lo que evita activaciones accidentales.

```mermaid
flowchart TD
    READ["Leer el controlador táctil\nGT911 / FT5x06 / FT6336U"]
    PRESSED{is_pressed?}

    FIRST{¿Primera pulsación?\nno last_pressed_state}
    WAKE_CHK["activity_process_event()\ndevuelve false = el sistema estaba en suspensión"]
    CONSUME["touch_consumed_for_wakeup = true\nReportar: STATE_RELEASED"]
    NORM_PRESS["touch_consumed_for_wakeup = false\nReportar: STATE_PRESSED en x,y"]

    STILL_HELD{¿Sigue pulsado\ny no consumido?}
    HOLD_PRESS["Reportar: STATE_PRESSED"]
    HOLD_REL["Reportar: STATE_RELEASED"]

    WAS_PRESS{¿Estaba pulsado\nanteriormente?}
    IGNORE_REL["Limpiar la marca de consumido\nIgnorar la liberación (ciclo de despertar)"]
    NORM_REL["activity_process_event()\nReportar: STATE_RELEASED"]
    IDLE["Informe: STATE_RELEASED"]

    READ --> PRESSED
    PRESSED -->|sí| FIRST
    PRESSED -->|no| WAS_PRESS

    FIRST -->|sí - transición| WAKE_CHK
    WAKE_CHK -->|estaba en reposo| CONSUME
    WAKE_CHK -->|estaba activo| NORM_PRESS

    FIRST -->|no - aún retenido| STILL_HELD
    STILL_HELD -->|no consumido| HOLD_PRESS
    STILL_HELD -->|consumido| HOLD_REL

    WAS_PRESS -->|sí - transición de liberación| IGNORE_REL
    IGNORE_REL -->|fue consumido| IGNORE_REL
    IGNORE_REL -->|estaba normal| NORM_REL
    WAS_PRESS -->|no| IDLE
```

La función `activity_process_event()` está proporcionada por el componente `activity_manager`. Consulte [`bsp_bsp_control_events.md`](bsp_bsp_control_events.md) para conocer la estructura `control_event_t` y el registro de eventos.

---

## Callbacks de entrada física (solo PiBot Pendant v1.0)

La placa `pibot_pendant_v1_0` es la variante con más entradas. Registra cinco dispositivos de entrada LVGL además de la entrada táctil, todos ellos envían eventos personalizados a la pantalla LVGL activa.

### Mapa de dispositivos de entrada

```mermaid
graph LR
    subgraph indevs ["Dispositivos de entrada LVGL - pibot_pendant_v1_0"]
        TD["touch_indev\nLV_INDEV_TYPE_POINTER\ntemporizador: sondeo de 10 ms"]
        BD["button_indev\nLV_INDEV_TYPE_BUTTON\n3 botones físicos"]
        ED["encoder_indev\nLV_INDEV_TYPE_ENCODER\nbasado en PCNT"]
        SD["switch_indev\nLV_INDEV_TYPE_BUTTON\nrotativo de 4 posiciones"]
        PD["potentiometer_indev\nLV_INDEV_TYPE_POINTER\nADC de 12 bits"]
    end

    FT6["controlador FT6336U"] --> TD
    PHY_BTN["controlador phy_buttons"] --> BD
    PHY_ENC["phy_encoder / PCNT"] --> ED
    PHY_SW["controlador phy_switch"] --> SD
    PHY_POT["phy_potentiometer / ADC"] --> PD

    TD & BD & ED & SD & PD -->|eventos personalizados en la pantalla activa| SCR["lv_screen_active()"]
```

Los eventos de botones e interruptores llevan una carga útil `control_event_t` con `family_id` (BUTTONS / ENCODER / SWITCH / POTENTIOMETER), `btn_id` y `steps`. Los eventos del codificador se envían como `LV_EVENT_KEY` con `LV_KEY_LEFT` / `LV_KEY_RIGHT`. Los eventos del potenciómetro usan `LV_EVENT_POTENTIOMETER_CHANGED` con `steps` = valor mapeado 0–100.

### Lógica de velocidad adaptativa del codificador

El callback del codificador implementa un limitador de frecuencia multinivel para evitar la saturación de eventos de LVGL y, al mismo tiempo, seguir respondiendo a las rotaciones rápidas:

```mermaid
flowchart TD
    ENC_READ["phy_encoder_read(&clicks)"]
    NO_CHG{"¿clicks == 0?"}
    SKIP["data->state = RELEASED - return"]
    WAKE2{"¿activity_process_event() devuelve false?"}
    CONSUME2["Se consume para el despertar - return"]
    INTERVAL["time_since_last = now − last_output_time"]
    SPEED{"Umbral de time_since_last"}
    S1["≥ SLOW_MS\nmin_interval = 80 ms"]
    S2["≥ NORMAL_MS\nmin_interval = 40 ms"]
    S3["≥ FAST_MS\nmin_interval = 20 ms"]
    S4["muy rápido\nmin_interval = 10 ms"]
    GATE{"¿time_since_last ≥ min_interval?"}
    EMIT["Enviar LV_EVENT_KEY por clic\nmáximo 5 eventos por llamada\nstep = ±1, key = LEFT o RIGHT"]

    ENC_READ --> NO_CHG
    NO_CHG -->|sí| SKIP
    NO_CHG -->|no| WAKE2
    WAKE2 -->|en reposo| CONSUME2
    WAKE2 -->|activo| INTERVAL --> SPEED
    SPEED --> S1 & S2 & S3 & S4 --> GATE
    GATE -->|demasiado pronto| SKIP
    GATE -->|listo| EMIT
```

### Lógica de umbral adaptativo del potenciómetro

El callback del potenciómetro utiliza un umbral adaptativo para distinguir un movimiento real del usuario del ruido del ADC, especialmente después de un período de inactividad:

```mermaid
flowchart TD
    POT_READ["phy_potentiometer_read(&adc)\nmapped = adc × 100 / 4095"]
    DELTA["delta = mapped − last_mapped_value"]
    INACT{tiempo desde la última actividad\nreal > INACTIVITY_THRESHOLD?}
    TH_WAKE["threshold = POT_WAKE_THRESHOLD_MAPPED\nalto - filtra el ruido tras la inactividad"]
    DIR_CHG2{¿Cambio de\ndirección?}
    TH_DIR["threshold = 1\nultrasensible al cambio de dirección"]
    DESCEND{delta < 0?}
    TH_DESC["threshold = 2\nmás sensible al descenso"]
    TH_NORM["threshold = 3\nnormal en el ascenso"]
    GATE2{"abs(delta) ≥ threshold?"}
    EMIT2["Actualizar last_activity_time\nactivity_process_event()\nEnviar LV_EVENT_POTENTIOMETER_CHANGED\nsteps = mapped_value (0-100)"]
    IDLE2["data->state = RELEASED"]

    POT_READ --> DELTA --> INACT
    INACT -->|sí| TH_WAKE
    INACT -->|no| DIR_CHG2
    DIR_CHG2 -->|sí| TH_DIR
    DIR_CHG2 -->|no| DESCEND
    DESCEND -->|sí| TH_DESC
    DESCEND -->|no| TH_NORM
    TH_WAKE & TH_DIR & TH_DESC & TH_NORM --> GATE2
    GATE2 -->|sí| EMIT2
    GATE2 -->|no| IDLE2
```

---

## Parche PCLK de acceso al sistema de archivos (placas RGB)

En las placas que usan un panel paralelo RGB (`esp32s3_8048s070c` y similares), el reloj de píxeles de la pantalla y el bus SPI/SDIO para el acceso a la tarjeta SD compiten por el bus PSRAM del ESP32-S3. El acceso concurrente provoca contención de ancho de banda y una posible corrupción de datos.

El par `bsp_accessFs()` / `bsp_releaseFs()` (compilado cuando `ESP3D_PATCH_FS_ACCESS_RELEASE` está definido) reduce temporalmente el reloj de píxeles de la pantalla antes de cualquier acceso al sistema de archivos y lo restaura después:

```mermaid
sequenceDiagram
    participant APP as ESP3DFlash / ESP3DSd
    participant BSP as board_init.c
    participant PANEL as Controlador de panel RGB

    APP->>BSP: bsp_accessFs()
    BSP->>PANEL: esp_lcd_rgb_panel_set_pclk(DISPLAY_PATCH_FS_FREQ_HZ)
    BSP->>BSP: vTaskDelay(DISPLAY_PATCH_FS_DELAY_MS)
    Note over APP: Lectura/escritura de SD o Flash
    APP->>BSP: bsp_releaseFs()
    BSP->>PANEL: esp_lcd_rgb_panel_set_pclk(DISPLAY_PCLK_FREQ_HZ)
    BSP->>BSP: vTaskDelay(DISPLAY_PATCH_FS_DELAY_MS)
```

El retardo tras cada cambio de PCLK permite que el panel RGB se estabilice. Ambas funciones se protegen frente a un identificador `disp_panel` NULL y devuelven `ESP_OK` de inmediato si la pantalla no se ha inicializado.

Consulte [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) (§ Serial CNC + WiFi remote — guía de fragmentación) para un análisis completo de la contención del bus PSRAM.

---

## Integración de la función de instantánea

Todas las placas con capacidad de pantalla incluyen de forma condicional la lógica de captura de píxeles dentro de `lvgl_flush_cb()` cuando `ESP3D_SNAPSHOT_FEATURE` está activado. Durante una captura, el callback de vaciado:

1. Comprueba `g_snapshot.ongoing` (establecido por el disparo de la instantánea).
2. Toma `g_snapshot.mutex` en un intento **no bloqueante** (`xSemaphoreTake(..., 0)`).
3. Escribe los datos de píxeles de `px_map` en `g_snapshot.file` en **bloques de 120 bytes**, con un tamaño ajustado a la pila limitada y al montón fragmentado del ESP32.
4. Incrementa `g_snapshot.captured_pixels` y limpia `g_snapshot.ongoing` cuando `captured_pixels >= expected_pixels`.
5. Libera el mutex y continúa con la ruta normal de vaciado de la pantalla.

Esto se ejecuta **dentro del callback de vaciado de LVGL en el Core 1** y no debe bloquearse en el mutex. Si el mutex está retenido por otra tarea (por ejemplo, la secuencia de cierre de la instantánea), el vaciado simplemente omite la escritura de ese fotograma. Consulte `esp3d_snapshot.h` en el módulo [`display_core`](ui_core.md) para ver la estructura `g_snapshot`.

---

## API pública

El `board_init.c` de cada placa exporta los siguientes símbolos mediante `board_init.h`:

| Función | Devuelve | Descripción |
|---|---|---|
| `board_init()` | `esp_err_t` | Inicialización completa del hardware y de LVGL. Debe completarse antes de que se inicie `tft_ui_task`. |
| `board_get_name()` | `const char *` | Nombre de la placa legible por humanos procedente de `BOARD_NAME_STR`. |
| `board_get_version()` | `const char *` | Cadena de versión de la placa procedente de `BOARD_VERSION_STR`. |
| `get_lvgl_display()` | `lv_display_t *` | Identificador de la pantalla LVGL. Devuelve `NULL` cuando la función de pantalla está desactivada. |
| `get_lvgl_lock()` | `_lock_t *` | Mutex de la API de LVGL. Debe estar retenido por cualquier llamante de las APIs de LVGL que no sea del Core 1. |
| `get_touch_indev()` | `lv_indev_t *` | Dispositivo de entrada táctil (`ESP3D_TOUCH_FEATURE`). |
| `get_button_indev()` | `lv_indev_t *` | Dispositivo de entrada de botones — solo pibot (`ESP3D_HARDWARE_BUTTONS_FEATURE`). |
| `get_encoder_indev()` | `lv_indev_t *` | Dispositivo de entrada de codificador — solo pibot (`ESP3D_HARDWARE_ENCODER_FEATURE`). |
| `get_switch_indev()` | `lv_indev_t *` | Dispositivo de interruptor de 4 posiciones — solo pibot (`ESP3D_HARDWARE_SWITCH_FEATURE`). |
| `get_potentiometer_indev()` | `lv_indev_t *` | Dispositivo de potenciómetro — solo pibot (`ESP3D_HARDWARE_POTENTIOMETER_FEATURE`). |
| `bsp_accessFs()` | `esp_err_t` | Limita el PCLK de la pantalla antes del acceso al FS — placas RGB (`ESP3D_PATCH_FS_ACCESS_RELEASE`). |
| `bsp_releaseFs()` | `esp_err_t` | Restaura el PCLK de la pantalla después del acceso al FS — placas RGB (`ESP3D_PATCH_FS_ACCESS_RELEASE`). |

---

## Referencia de indicadores de función

| Indicador | Efecto en board_init |
|---|---|
| `ESP3D_DISPLAY_FEATURE` | Condiciona toda la ruta de inicialización de la pantalla y de LVGL. |
| `ESP3D_BRIGHTNESS_CONTROL_FEATURE` | Habilita la configuración de la retroiluminación y las llamadas iniciales de apagado/restauración. |
| `ESP3D_TOUCH_FEATURE` | Habilita la inicialización del controlador táctil y el registro de `touch_indev` en LVGL. |
| `ESP3D_HARDWARE_BUTTONS_FEATURE` | Habilita el controlador GPIO de 3 botones y `button_indev`. |
| `ESP3D_HARDWARE_ENCODER_FEATURE` | Habilita el codificador rotatorio basado en PCNT y `encoder_indev`. |
| `ESP3D_HARDWARE_SWITCH_FEATURE` | Habilita el controlador del interruptor de 4 posiciones y `switch_indev`. |
| `ESP3D_HARDWARE_POTENTIOMETER_FEATURE` | Habilita el controlador del potenciómetro ADC y `potentiometer_indev`. |
| `ESP3D_BUZZER_FEATURE` | Habilita la inicialización del controlador PWM del zumbador. |
| `ESP3D_SNAPSHOT_FEATURE` | Compila la ruta de captura de píxeles dentro de `lvgl_flush_cb()`. |
| `ESP3D_PATCH_FS_ACCESS_RELEASE` | Compila la limitación de PCLK en `bsp_accessFs()` / `bsp_releaseFs()`. |
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG` | Asigna un segundo búfer de dibujo (`lvgl_buf2`) junto a `lvgl_buf1`. |
| `DISPLAY_SWAP_COLOR_FLAG` | Llama a `lv_draw_sw_rgb565_swap()` en el callback de vaciado antes de enviar los píxeles. |

---

## Estrategia de asignación de memoria

Las asignaciones de los búferes de dibujo siguen estrictamente las restricciones de memoria del ESP32. El indicador de capacidad debe coincidir con lo que requiere el motor DMA de la pantalla:

| Tipo de bus | Placas | Capacidad de asignación | Justificación |
|---|---|---|---|
| RGB paralelo | 8048s070c | `MALLOC_CAP_SPIRAM` | El búfer es demasiado grande para la RAM interna; el motor RGB lee directamente de la PSRAM |
| SPI | bzm_tft35, pibot | `MALLOC_CAP_DMA` | El motor DMA SPI requiere una SRAM interna compatible con DMA |
| Intel 8080 (i80) | hmi43v3, zx3d50 | `MALLOC_CAP_DMA` | El motor DMA i80 requiere una SRAM interna compatible con DMA |

Si la asignación falla, `board_init()` devuelve `ESP_ERR_NO_MEM` de inmediato. No hay alternativa: un fallo en la asignación del búfer de la pantalla se considera irrecuperable. Si el modo de doble búfer está activado y falla la segunda asignación, se libera el primer búfer antes de devolver el control.

Consulte [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) para el análisis de la fragmentación del montón y las pautas de dimensionamiento de búferes.

---

## Restricciones de hilos de LVGL

> ⚠️ **Importante:** LVGL es de un solo hilo y se ejecuta exclusivamente en el **Core 1** dentro de `tft_ui_task`. Consulte [`docs/architecture/screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md).

Las siguientes reglas se aplican a todos los callbacks registrados por este módulo:

- **`touch_read_cb`, `button_read_cb`, `encoder_read_cb`, `switch_read_cb`, `potentiometer_read_cb`** — llamados por la tarea de LVGL en el Core 1. No deben bloquearse. Los cálculos pesados o las transacciones I2C/SPI deben delegarse en otra tarea.
- **`increase_lvgl_tick`** — llamado desde una tarea de temporizador ESP de alta prioridad. Solo llama a `lv_tick_inc()`, documentada como segura para ISR.
- **`notify_lvgl_flush_ready`** (ISR de DMA SPI), **`i80_flush_ready_cb`** (ISR de i80), **`disp_on_vsync_event`** (ISR de VSYNC) — llamados desde el contexto de una ISR. Solo pueden llamar a funciones seguras para ISR: `lv_display_flush_ready()` o las variantes `FromISR` de FreeRTOS. No llame nunca a las APIs estándar de LVGL desde estos callbacks.
- Cualquier tarea **distinta del Core 1** que necesite llamar a las APIs de LVGL (por ejemplo, para provocar la actualización de una pantalla) debe adquirir el mutex devuelto por `get_lvgl_lock()` antes de hacerlo y liberarlo inmediatamente después.

---

## Módulos y documentación relacionados

| Referencia | Descripción |
|---|---|
| [`bsp.md`](bsp.md) | Módulo BSP padre — placas de primer nivel (esp32_2432s028r, esp32_3248s035*, esp32s3_4827s043c, esp32s3_8048s043/050/touch_lcd_7) |
| [`bsp_bsp_control_events.md`](bsp_bsp_control_events.md) | Definición de `control_event_t` y `control_events_init()`: tipos de evento personalizados de LVGL |
| [`bsp_display_drivers_spi.md`](bsp_display_drivers_spi.md) | Controladores de paneles SPI ILI9341 y ST7796 |
| [`bsp_display_drivers_i80.md`](bsp_display_drivers_i80.md) | Controladores de bus paralelo RM68120 y ST7796-i80 |
| [`bsp_display_drivers_rgb.md`](bsp_display_drivers_rgb.md) | Controlador de panel paralelo RGB EK9716 |
| [`bsp_touch_controllers.md`](bsp_touch_controllers.md) | Controladores táctiles GT911, FT5x06, FT6336U |
| [`bsp_physical_inputs.md`](bsp_physical_inputs.md) | Controladores phy_buttons, phy_encoder, phy_switch, phy_potentiometer |
| [`bsp_bus_drivers.md`](bsp_bus_drivers.md) | Inicialización de los buses I2C y SPI por software |
| [`bsp_io_expanders.md`](bsp_io_expanders.md) | Controladores de expandidores de E/S TCA9554 y CH422G |
| [`bsp_buzzer.md`](bsp_buzzer.md) | Controlador PWM del zumbador |
| [`display_core.md`](ui_core.md) | `esp3d_snapshot.h`, tarea de interfaz de LVGL (`tft_ui_task`), UIManager |
| [`docs/architecture/display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | Arquitectura de controladores SPI frente a RGB, cálculo de rotación, semántica de PCLK |
| [`docs/architecture/screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | Modelo de hilos de LVGL en el Core 1, ciclo de vida de la pantalla |
| [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Fragmentación del montón, contención del bus PSRAM, guía de dimensionamiento de búferes |
