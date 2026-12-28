---
title: "BSP — Paquete de soporte de placa"
---

# BSP — Paquete de soporte de placa

## Descripción general

El BSP (Board Support Package) es la **capa de abstracción de hardware** del firmware del mando CNC Pibot. Sirve de puente entre la capa de aplicación (interfaz de LVGL, pantallas CNC) y el hardware físico de cada variante de placa compatible. Cada placa destino tiene su propio componente BSP que implementa un único contrato de inicialización uniforme (`board_init()`), lo que hace que el resto del firmware sea independiente de la placa.

El BSP se encarga de:
- Inicialización del controlador de pantalla e integración con LVGL (callback de volcado, temporizador de tick, intercambio de color)
- Inicialización del controlador de pantalla táctil y conexión del dispositivo de entrada de LVGL
- Controles físicos: codificador rotatorio, pulsadores, interruptor de 4 posiciones, potenciómetro
- Control de la retroiluminación (PWM)
- Controlador del zumbador y secuenciador de tonos
- Chips expansores de E/S (expansores de GPIO conectados por I²C)
- Buses de comunicación (I²C, SPI por software) compartidos entre varios periféricos
- Pila de host serie USB OTG (adaptadores de puerto COM virtual)
- Lectura de sensores analógicos (ADC)
- IDs de eventos personalizados de LVGL para los controles de hardware
- Captura de instantáneas de pantalla (copiado de píxeles a archivo durante el volcado de LVGL)
- Integración con el gestor de actividad (despertar de la pantalla en el primer toque/entrada)

---

## Placas compatibles

| Placa | MCU | Pantalla | Interfaz | CI táctil | Entradas adicionales |
|---|---|---|---|---|---|
| `dlc32_max_lcd` | ESP32 | ST7796 | SPI | FT6336U (I²C) | — |
| `esp32_2432s028r` | ESP32 | ILI9341 | SPI | XPT2046 (SW SPI) | — |
| `esp32_3248s035c` | ESP32 | ST7796 | SPI | GT911 (I²C) | — |
| `esp32_3248s035r` | ESP32 | ST7796 | SPI | XPT2046 (SPI compartido) | — |
| `esp32s3_4827s043c` | ESP32-S3 | ILI9485 | RGB | GT911 (I²C) | — |
| `esp32s3_8048_touch_lcd_7` | ESP32-S3 | ST7262 | RGB | GT911 (I²C) | Expansor CH422G (SD-CS) |
| `esp32s3_8048s043c` | ESP32-S3 | ST7262 | RGB | GT911 (I²C) | — |
| `esp32s3_8048s050c` | ESP32-S3 | ST7262 | RGB | GT911 (I²C) | — |
| `esp32s3_8048s070c` | ESP32-S3 | ST7262 | RGB | GT911 (I²C) | — |
| `esp32s3_bzm_tft35_gt911` | ESP32-S3 | ST7796 | SPI | GT911 (I²C) | — |
| `esp32s3_hmi43v3` | ESP32-S3 | RM68120 | Intel 8080 | GT911 (I²C) | — |
| `esp32s3_zx3d50ce02s_usrc_4832` | ESP32-S3 | ST7796 | Intel 8080 | FT5x06 (I²C) | — |
| `fysetc_wifi_pro` | ESP32-S3 | — | — | — | Sin pantalla (solo WiFi+SD) |
| `pibot_pendant_v1_0` | ESP32-S3 | ILI9341 | SPI | XPT2046 (SW SPI) | Codificador, botones, interruptor, potenciómetro, zumbador |

---

## Descripción general de la arquitectura

```mermaid
graph TD
    APP["Capa de aplicación\n(UI de LVGL / pantallas CNC)"]

    subgraph BSP["BSP - Paquete de soporte de placa"]
        BI["board_init()"]
        LVGL_INT["Integración de LVGL\n(flush_cb / tick / indev)"]
        CE["Eventos de control\n(IDs de eventos personalizados de LVGL)"]
        AM["Gestor de actividad\n(despertar de la pantalla)"]

        subgraph DISP["Controladores de pantalla"]
            SPI_D["SPI: ILI9341 / ST7796"]
            I80_D["I80: RM68120 / ST7796-i80"]
            RGB_D["RGB: ILI9485 / ST7262 / EK9716"]
        end

        subgraph TOUCH["Controladores táctiles"]
            T1["GT911 (I²C)"]
            T2["FT5x06 / FT6336U (I²C)"]
            T3["XPT2046 (SPI)"]
        end

        subgraph PHY["Entradas físicas (pibot)"]
            ENC["Codificador rotatorio (PCNT)"]
            BTN["Botones (GPIO)"]
            SW["Interruptor de 4 posiciones"]
            POT["Potenciómetro (ADC)"]
        end

        subgraph BUS["Buses"]
            I2C["Bus I²C"]
            SWSPI["Bus SPI por software"]
        end

        subgraph IO["Expandidores de E/S"]
            CH422G_C["CH422G (I²C)"]
            TCA9554_C["TCA9554 (I²C)"]
        end

        BUZZER["Zumbador / Secuenciador de tonos"]
        USB_S["Host serie USB\n(CH9102 / PL2303 / STM32)"]
        SENSOR["Sensor analógico (ADC)"]
        SNAP["Instantánea (volcado de píxeles)"]
        BL["Retroiluminación (PWM)"]
    end

    APP -- "get_lvgl_display()\nget_lvgl_lock()\nget_touch_indev()" --> BSP
    BI --> BL
    BI --> DISP
    BI --> TOUCH
    BI --> PHY
    BI --> LVGL_INT
    BI --> CE
    BI --> AM
    TOUCH --> BUS
    IO --> BUS
    LVGL_INT --> SNAP
```

---

## Secuencia de inicialización

Cada `board_init()` sigue esta secuencia ordenada, con pasos opcionales protegidos por feature flags de CMake:

```mermaid
sequenceDiagram
    participant APP as Aplicación
    participant BI as board_init()
    participant BL as Retroiluminación
    participant DISP as Controlador de pantalla
    participant TOUCH as Controlador táctil
    participant PHY as Entradas físicas
    participant LVGL as LVGL

    APP->>BI: board_init()
    BI->>BI: activity_manager_init()
    BI->>BL: backlight_configure() → set(0%)
    BI->>DISP: [spi/i80/rgb]_configure()
    BI->>TOUCH: bus_i2c_init() / bus_sw_spi_init()
    BI->>TOUCH: touch_xxx_configure()
    BI->>PHY: phy_encoder / phy_buttons / phy_switch / phy_potentiometer
    note over PHY: pibot_pendant_v1_0 únicamente
    BI->>LVGL: lv_init() + lv_display_create()
    BI->>LVGL: registrar flush_cb / temporizador de tick / indev
    BI->>LVGL: control_events_init()
    BI->>BL: backlight_set(default %)
    BI-->>APP: ESP_OK
```

---

## Arquitectura de la interfaz de pantalla

Se utilizan tres tipos distintos de bus de pantalla, cada uno con una estrategia de volcado de LVGL diferente:

### Pantallas SPI (placas ESP32)

Placas: `dlc32_max_lcd`, `esp32_2432s028r`, `esp32_3248s035c`, `esp32_3248s035r`, `esp32s3_bzm_tft35_gt911`, `pibot_pendant_v1_0`

La transferencia SPI es **asíncrona mediante DMA**. `notify_lvgl_flush_ready` se registra como callback `on_color_trans_done` de la E/S del panel y se activa desde la interrupción SPI para indicar a LVGL que el búfer de fotogramas está libre.

```mermaid
sequenceDiagram
    participant LVGL
    participant flush_cb
    participant LCD_PANEL as panel esp_lcd (SPI)

    LVGL->>flush_cb: lvgl_flush_cb(area, px_map)
    flush_cb-->>flush_cb: captura de instantánea opcional
    flush_cb-->>flush_cb: intercambio de bytes RGB565 opcional
    flush_cb->>LCD_PANEL: esp_lcd_panel_draw_bitmap()
    Note over LCD_PANEL: transferencia DMA (asíncrona)
    LCD_PANEL-->>flush_cb: ISR on_color_trans_done
    flush_cb->>LVGL: lv_display_flush_ready()
```

### Pantallas Intel 8080 (I80) (ESP32-S3)

Placas: `esp32s3_hmi43v3` (RM68120), `esp32s3_zx3d50ce02s_usrc_4832` (ST7796-i80)

Utiliza el controlador de bus paralelo I80 de ESP-IDF. En lugar del callback de fin de transferencia SPI, se registra un `i80_flush_ready_cb` específico. El vaciado se completa de forma sincrónica antes de que se avise a LVGL. Consulte [display_drivers_i80.md](display_drivers_i80.md) para conocer la API específica del panel.

### Pantallas paralelas RGB (ESP32-S3)

Placas: `esp32s3_4827s043c`, `esp32s3_8048_touch_lcd_7`, `esp32s3_8048s043c`, `esp32s3_8048s050c`, `esp32s3_8048s070c`

Los paneles RGB transmiten datos de forma continua desde un búfer de fotogramas compartido. El efecto de tearing se evita sincronizando el vaciado de LVGL con la señal VSYNC del panel mediante dos semáforos binarios:

```mermaid
sequenceDiagram
    participant LVGL
    participant flush_cb as lvgl_flush_cb
    participant VSYNC_ISR as disp_on_vsync_event (ISR)
    participant RGB as DMA del panel RGB

    LVGL->>flush_cb: renderizado completo → llamar a flush_cb
    flush_cb-->>flush_cb: instantánea / intercambio de bytes
    flush_cb->>flush_cb: xSemaphoreGive(sem_gui_ready)
    VSYNC_ISR->>VSYNC_ISR: se dispara el pulso VSYNC del panel
    VSYNC_ISR->>VSYNC_ISR: xSemaphoreTake(sem_gui_ready)
    VSYNC_ISR->>flush_cb: xSemaphoreGive(sem_vsync_end)
    flush_cb->>flush_cb: xSemaphoreTake(sem_vsync_end) se desbloquea
    flush_cb->>RGB: esp_lcd_panel_draw_bitmap()
    flush_cb->>LVGL: lv_display_flush_ready()
```

> **Conflicto entre RGB y la tarjeta SD (`ESP3D_PATCH_FS_ACCESS_RELEASE`):** En placas cuyos pines de datos SPI se solapan con la ruta del reloj de píxeles RGB, acceder a la tarjeta SD mientras el panel RGB funciona a plena velocidad provoca fallos o corrupción de datos. El BSP expone `bsp_accessFs()` y `bsp_releaseFs()` para reducir temporalmente la frecuencia del reloj de píxeles (`DISPLAY_PATCH_FS_FREQ_HZ`) durante las operaciones con la SD. Consulte [display_drivers_rgb.md](display_drivers_rgb.md).

---

## Patrón de despertar táctil

Todas las implementaciones de `touch_read_cb` comparten el mismo protocolo de despertar del gestor de actividad: **el primer evento de pulsación después de que la pantalla haya estado inactiva se consume silenciosamente**: despierta la pantalla, pero no se reenvía a LVGL, lo que evita acciones accidentales en la interfaz de usuario al despertar.

```mermaid
stateDiagram-v2
    [*] --> Released
    Released --> FirstPress: touch_data.is_pressed\n(la pantalla estaba inactiva)
    FirstPress --> WakeUpConsumed: activity_process_event() == false\n(estaba en suspensión)
    FirstPress --> NormalPress: activity_process_event() == true\n(ya activa)
    WakeUpConsumed --> Released: dedo levantado\n(evento suprimido hacia LVGL)
    NormalPress --> Released: dedo levantado\n(evento reenviado a LVGL)
    Released --> NormalPress: touch_data.is_pressed\n(la pantalla ya está activa)
```

---

## Función de instantánea de pantalla

Cuando `ESP3D_SNAPSHOT_FEATURE` está habilitado, `lvgl_flush_cb` intercepta el búfer de píxeles en cada volcado y lo escribe en un archivo en fragmentos de 120 bytes. La estructura `snapshot_state_t` coordina el acceso entre la tarea de LVGL (escritura) y cualquier tarea que inicie una instantánea:

```c
typedef struct {
    FILE*             file;              // Open output file
    volatile bool     error;            // Write error flag
    uint32_t          expected_pixels;  // Full-frame pixel count
    volatile uint32_t captured_pixels;  // Pixels flushed so far
    SemaphoreHandle_t mutex;            // Guards concurrent flush access
    volatile bool     initialized;      // Snapshot system ready
    volatile bool     ongoing;          // Capture in progress
} snapshot_state_t;
```

La instantánea se considera completa cuando `captured_pixels >= expected_pixels`.

---

## Documentación de submódulos

| Submódulo | Descripción | Archivo |
|---|---|---|
| **Inicialización de la placa** | `board_init()` por placa, asignación del búfer de LVGL, estrategias de volcado | [bsp_bsp_board_initialization.md](bsp_bsp_board_initialization.md) |
| **Eventos de control** | Registro de códigos de evento personalizados de LVGL para interruptores y potenciómetros | [bsp_bsp_control_events.md](bsp_bsp_control_events.md) |
| **Controladores de pantalla SPI** | Controladores de panel SPI ILI9341 y ST7796 + controlador de retroiluminación PWM | [bsp_display_drivers_spi.md](bsp_display_drivers_spi.md) |
| **Controladores de pantalla Intel 8080** | Controladores de panel de bus paralelo RM68120 y ST7796-i80 | [bsp_display_drivers_i80.md](bsp_display_drivers_i80.md) |
| **Controladores de pantalla RGB** | Configuración de panel paralelo RGB ILI9485, ST7262, EK9716 | [bsp_display_drivers_rgb.md](bsp_display_drivers_rgb.md) |
| **Controladores táctiles** | Controladores de los circuitos integrados táctiles GT911, FT5x06, FT6336U, XPT2046 | [bsp_touch_controllers.md](bsp_touch_controllers.md) |
| **Expandidores de E/S** | Expandidores GPIO I²C CH422G y TCA9554 | [bsp_io_expanders.md](bsp_io_expanders.md) |
| **Controladores de bus** | Controladores del bus I²C compartido y del bus SPI por software (bit-banging) | [bsp_bus_drivers.md](bsp_bus_drivers.md) |
| **Entradas físicas** | Codificador rotatorio (PCNT), pulsadores, interruptor de 4 posiciones, potenciómetro | [bsp_physical_inputs.md](bsp_physical_inputs.md) |
| **Host USB serie** | Pila host USB OTG e implementaciones CH9102 / PL2303 / STM32 VCP | [bsp_usb_serial.md](bsp_usb_serial.md) |
| **Zumbador** | Controlador de zumbador PWM y tarea de secuenciador de tonos de FreeRTOS | [bsp_buzzer.md](bsp_buzzer.md) |
| **Sensor analógico** | Controlador de sensor analógico basado en ADC | [bsp_sensor_analog.md](bsp_sensor_analog.md) |

---

## Relación con otros módulos

- **[Marco de UI](ui_core.md)** (`ESP3DXUi` / `tft_ui_task`): llama a `get_lvgl_display()`, `get_lvgl_lock()` y `get_touch_indev()` una vez que finaliza `board_init()` para controlar el bucle de eventos de LVGL en el núcleo 1.
- **[Plataforma principal](esp3d_core.md)** (`esp3d_lvgl.cpp`): utiliza `lv_timer_pause_all()` / `lv_timer_resume_all()` e integra el hook de desinicialización de la instantánea.
- **[Sistema de archivos](filesystem.md)** (`ESP3DFlash`, `ESP3DSd`): llama a `bsp_accessFs()` / `bsp_releaseFs()` en placas con contención del reloj de píxeles / del bus SPI (pantalla RGB + tarjeta SD).
- **[Módulo de sonido](buzzer.md)** (`main/modules/buzzer/esp3d_sound.h`): el `ESP3DSound` (`esp3d_sound`) de nivel de aplicación controla el controlador del zumbador del BSP en `hardware/common/drivers/buzzer/` a través de su backend de tonos.
- **[Gestor de actividad](esp3d_core.md)**: inicializado por `board_init()` y consultado en cada evento táctil o de entrada física para gestionar el estado de inactividad/despertar de la pantalla.
