---
title: "Controladores táctiles BSP"
---

# Controladores táctiles BSP

## Introducción

El módulo `bsp_touch_controllers` proporciona un conjunto unificado de controladores de hardware
para la entrada táctil en todas las variantes de placa admitidas. Es la capa táctil de más bajo
nivel de la pila BSP, situada entre el silicio del controlador táctil y la capa
de [Inicialización de la placa BSP](bsp_bsp_board_initialization.md), que conecta los datos
táctiles con el framework de dispositivos de entrada de LVGL.

Cuatro controladores independientes cubren la gama completa de controladores táctiles desplegados
en las placas admitidas:

| Controlador | Tecnología | Bus | Placas típicas |
|--------|-----------|-----|----------------|
| `touch_ft5x06` | Capacitiva — familia FocalTech FT5x06 | I2C | `esp32_3248s035c`, `esp32s3_hmi43v3`, `esp32s3_zx3d50ce02s_usrc_4832` |
| `touch_ft6336u` | Capacitiva — FocalTech FT6336U | I2C | `esp32s3_4827s043c` |
| `touch_gt911` | Capacitiva — Goodix GT911 | I2C | `esp32s3_bzm_tft35_gt911`, serie `esp32s3_8048*` |
| `touch_xpt2046` | Resistiva — XPT2046 | SPI (compartido con la pantalla) | `esp32_2432s028r`, `esp32_3248s035r`, `pibot_pendant_v1_0` |

Los cuatro controladores exponen una **forma de API pública idéntica** (`configure` / `read` /
`get_x_max` / `get_y_max` / `deinit`), de modo que el código a nivel de placa puede cambiar de
controlador sin tocar la capa de integración con LVGL.

---

## Arquitectura

### Posición del módulo en la pila BSP

El módulo `bsp_touch_controllers` depende únicamente de los controladores de periféricos de
ESP-IDF (I2C, SPI, GPIO) y de `esp3d_log`. Se consume exclusivamente en los archivos
`board_init.c` específicos de cada placa, que conectan los datos táctiles con el dispositivo
puntero `lv_indev_t` de LVGL.

```mermaid
graph TD
    subgraph bsp_touch_controllers ["Controladores táctiles BSP (este módulo)"]
        FT5["touch_ft5x06\nFocalTech FT5x06\nI2C capacitivo"]
        FT6["touch_ft6336u\nFocalTech FT6336U\nI2C capacitivo"]
        GT9["touch_gt911\nGoodix GT911\nI2C capacitivo"]
        XPT["touch_xpt2046\nXPT2046\nSPI resistivo"]
    end

    subgraph idf ["Controladores periféricos de ESP-IDF"]
        I2C["driver/i2c"]
        SPI["driver/spi_master"]
        GPIO["driver/gpio"]
    end

    subgraph bsp_board ["Inicialización de la placa BSP"]
        BSP["board_init.c (por placa)\ninit_touch_controller()\ntouch_read_cb()"]
    end

    subgraph lvgl_input ["Dispositivo de entrada LVGL (Core 1)"]
        INDEV["lv_indev_t\nLV_INDEV_TYPE_POINTER\nTemporizador de lectura de 10 ms"]
    end

    ACT["activity_manager\narbitraje de despertar"]

    FT5 --> I2C & GPIO
    FT6 --> I2C & GPIO
    GT9 --> I2C & GPIO
    XPT --> SPI & GPIO

    BSP --> FT5 & FT6 & GT9 & XPT
    BSP --> INDEV
    BSP --> ACT
```

### Posición en el árbol de módulos del BSP

```mermaid
graph LR
    HAL["Capa de abstracción de hardware"]
    BSP["bsp"]
    BBI["bsp_bsp_board_initialization"]
    BTC["bsp_touch_controllers\n(módulo actual)"]
    BSD_SPI["bsp_display_drivers_spi"]
    BSD_I80["bsp_display_drivers_i80"]
    BSD_RGB["bsp_display_drivers_rgb"]
    BUS["bsp_bus_drivers"]
    IOX["bsp_io_expanders"]
    PHY["bsp_physical_inputs"]

    HAL --> BSP
    BSP --> BBI
    BSP --> BTC
    BSP --> BSD_SPI
    BSP --> BSD_I80
    BSP --> BSD_RGB
    BSP --> BUS
    BSP --> IOX
    BSP --> PHY

    BBI --> BTC
    BBI --> BUS
```

---

## Descripciones de los controladores

### touch_ft5x06 — Familia FocalTech FT5x06 (I2C capacitivo)

**Fuente:** `hardware/common/drivers/touch_ft5x06/`

El controlador FT5x06 está dirigido a los FocalTech FT5206/FT5306/FT5406 y a los CI compatibles. Todas las
direcciones de registro son de 8 bits.

**Características principales:**
- Sondea una lista terminada en 0 de hasta dos direcciones I2C candidatas durante la inicialización — las
  placas pueden venir con una u otra dirección según las resistencias de pull.
- Escribe los umbrales de calibración recomendados por el fabricante (`THGROUP`, `THPEAK`, `THCAL`, `THWATER`,
  `THTEMP`, `THDIFF`, `PERIODACTIVE`, `PERIODMONITOR`) en cada dirección candidata durante el bucle de
  sondeo; se conserva la primera dirección que responde con ACK.
- Puede detectar automáticamente la resolución de la pantalla a partir del propio dispositivo: entra en modo
  de prueba (`FT5X06_TEST_STATE`) y lee los registros `0x0C–0x0F` cuando `x_max`/`y_max` valen 0 en la
  configuración.
- El pin de interrupción se usa **solo como pista** — el ISR establece `volatile bool _touch_active`; el
  registro I2C es la fuente de verdad.
- Timeout de I2C de 50 ms en todas las transacciones para evitar bloquear la tarea de LVGL.

**Secuencia de inicialización:**
1. Lleva el pin INT a nivel bajo (salida) como selección de dirección previa al reinicio.
2. Conmuta el pin RST: LOW (10 ms) → HIGH (10 ms).
3. Reconfigura el pin INT como entrada flotante con ISR de flanco de bajada.
4. Recorre `i2c_addr[]`: escribe los registros de calibración, lee los IDs de Vendor/Firmware. Gana el primer
   intento con éxito.
5. Si `x_max`/`y_max` == 0: lee los registros de resolución en modo de prueba y después restaura el modo de
   operación.
6. Aplica `swap_xy` a los límites de los ejes si está configurado.

---

### touch_ft6336u — FocalTech FT6336U (I2C capacitivo)

**Fuente:** `hardware/common/drivers/touch_ft6336u/`

El FT6336U es un controlador capacitivo de dirección fija única para paneles más pequeños.

**Características principales:**
- Dirección I2C única (sin bucle de sondeo). Usa una **lectura real de registro** del Chip ID (`0xA3`) como
  ping del dispositivo, porque las escrituras I2C de longitud cero no son fiables con el antiguo controlador
  I2C de ESP-IDF y devuelven `ESP_ERR_TIMEOUT` incluso cuando el dispositivo está presente.
- **Interrupción + seguimiento de estado híbridos:** el FT6336U no siempre genera una interrupción al soltar
  el dedo. El controlador mantiene un indicador `_was_pressed` y sigue sondeando los registros hasta observar
  `touch_points == 0`, lo que garantiza que LVGL reciba siempre una transición limpia
  `LV_INDEV_STATE_RELEASED`.
- Admite el modo de interrupción (`FT6336U_INTERRUPT_MODE = 1`) cuando hay un pin INT conectado, o vuelve al
  modo de sondeo puro (`FT6336U_INTERRUPT_MODE = 0`) cuando `int_pin == -1`.
- La secuencia de reinicio por hardware es obligatoria antes del ping — el dispositivo no responde por I2C
  mientras se mantiene en reset.

**Lógica de detección de liberación:**

```
ISR fires  → _touch_active = true
           → read registers → is_pressed = true → _was_pressed = true
Next tick  → _touch_active = false  BUT _was_pressed = true → still read registers
           → touch_points = 0 → is_pressed = false → _was_pressed = false → stop polling
```

---

### touch_gt911 — Goodix GT911 (I2C capacitivo)

**Fuente:** `hardware/common/drivers/touch_gt911/`

El GT911 es un controlador táctil capacitivo de 5 puntos, muy utilizado en paneles ESP32-S3 más grandes.
Todas las direcciones de registro son de 16 bits.

**Características principales:**
- **Selección de dirección mediante el pin INT:** El GT911 muestrea el nivel del pin INT durante el reinicio por hardware
  para seleccionar su dirección I2C. El controlador mantiene INT a nivel bajo durante la conmutación de RST (seleccionando 0x5D
  de forma predeterminada) y después reconfigura INT como entrada de interrupción.
- Sondea una lista de direcciones candidatas terminada en 0 leyendo el registro Product ID (`0x8140`).
- Descubre automáticamente la resolución a partir de `GT911_XY_MAX_REG` (`0x8048`) cuando los valores de configuración son 0.
  El registro de 4 bytes contiene X-max (little-endian) en los bytes 0–1 e Y-max en los bytes 2–3.
- Registro de estado `0x814E`: bit 7 = búfer listo, bits 3:0 = número de puntos táctiles activos.
  El controlador **debe escribir 0 en `0x814E`** después de cada lectura para confirmar el búfer; si no se
  hace, la línea de interrupción se queda bloqueada.
- Todas las transacciones I2C usan un prefijo de dirección de 16 bits (dos bytes de dirección de registro).

**Resumen de la selección de dirección I2C:**

| Nivel de INT durante RST | Dirección I2C |
|--------------------------|---------------|
| LOW (valor predeterminado del controlador) | 0x5D |
| HIGH | 0x14 |

---

### touch_xpt2046 — XPT2046 (SPI resistivo)

**Fuente:** `hardware/common/drivers/touch_xpt2046/`

El XPT2046 es un controlador táctil resistivo con ADC. Difiere fundamentalmente de los controladores
capacitivos I2C: no tiene búfer interno de eventos, requiere validación de presión y comparte el bus
SPI de la pantalla.

**Características principales:**
- **El bus SPI pertenece al código de nivel de placa.** El controlador recibe un puntero a función
  `touch_xpt2046_read_reg12_fn_t` en el momento de la configuración. El `touch_xpt2046_def.h` de la placa
  proporciona una implementación estática inline que usa `spi_device_transmit()`. El XPT2046 se añade
  como segundo dispositivo en el bus SPI de la pantalla mediante `spi_bus_add_device()`.
- **Sin ISR.** El pin IRQ se muestrea de forma sincrónica con `gpio_get_level()` en cada ciclo de lectura.
- **Validación de presión:** lee `CMD_Z1_READ` y `CMD_Z2_READ`; calcula
  `z = z1 + 4095 − z2`. Si `z < touch_threshold`, la lectura se rechaza.
- Los valores ADC brutos son de 12 bits (0–4095). `invert_x`/`invert_y` hacen espejo a partir de 4095 (el rango del ADC),
  no a partir de `x_max` (la resolución del panel).
- Sin descubrimiento automático de coordenadas: `x_max`/`y_max` deben indicarse siempre en la configuración.

**Formato de transacción SPI (semidúplex):**
```
┌──────────────┬─────────────────────────────┐
│  CMD (8-bit) │  RX 16-bit → right-shift 3  │
└──────────────┴─────────────────────────────┘
```

---

## API pública

Los cuatro controladores exponen la misma interfaz de cinco funciones:

```c
/* Initialize the controller.
 * Must be called after the underlying bus (I2C or SPI) is ready.
 * Safe to call only once — subsequent calls return ESP_OK immediately. */
esp_err_t touch_xxx_configure(const touch_xxx_config_t *config);

/* Read current touch state. Non-blocking.
 * Called from touch_read_cb() at ~10 ms intervals on Core 1.
 * Returns { is_pressed=false, x=-1, y=-1 } when idle. */
touch_xxx_data_t touch_xxx_read(void);

/* Return the configured or auto-discovered horizontal resolution. */
uint16_t touch_xxx_get_x_max(void);

/* Return the configured or auto-discovered vertical resolution. */
uint16_t touch_xxx_get_y_max(void);

/* Release GPIO ISR handler and reset internal driver state.
 * Subsequent calls to touch_xxx_read() return not-pressed. */
void touch_xxx_deinit(void);
```

### Estructura de datos devuelta (idéntica para los cuatro controladores)

```c
typedef struct {
    bool    is_pressed;   /* true while the panel is being touched */
    int16_t x;            /* logical X coordinate; -1 when not pressed */
    int16_t y;            /* logical Y coordinate; -1 when not pressed */
} touch_xxx_data_t;
```

---

## Estructuras de configuración

### FT5x06 y GT911 — I2C, sondeo multidirección

```c
typedef struct {
    uint8_t     i2c_addr[3];   /* 0-terminated list of candidate I2C addresses  */
    i2c_port_t  i2c_port;      /* ESP-IDF I2C port number                        */
    int         i2c_clk_speed; /* I2C bus clock in Hz                            */
    int8_t      rst_pin;       /* RST GPIO; -1 = not wired                       */
    int8_t      int_pin;       /* INT GPIO; -1 = pure polling mode               */
    bool        swap_xy;       /* swap logical X and Y axes                      */
    bool        invert_x;      /* mirror on X axis                               */
    bool        invert_y;      /* mirror on Y axis                               */
    uint16_t    x_max;         /* horizontal resolution; 0 = auto-discover       */
    uint16_t    y_max;         /* vertical resolution;   0 = auto-discover       */
} touch_ft5x06_config_t;
/* touch_gt911_config_t has the same field layout */
```

### FT6336U — I2C, dirección única

```c
typedef struct {
    uint8_t     i2c_addr;      /* fixed I2C address (not a probe list)  */
    i2c_port_t  i2c_port;
    int         i2c_clk_speed;
    int8_t      rst_pin;
    int8_t      int_pin;
    bool        swap_xy;
    bool        invert_x;
    bool        invert_y;
    uint16_t    x_max;
    uint16_t    y_max;
} touch_ft6336u_config_t;
```

### XPT2046 — SPI resistivo

```c
/* Board-supplied SPI read callback: sends one 8-bit command, returns 12-bit result */
typedef uint16_t (*touch_xpt2046_read_reg12_fn_t)(uint8_t reg);

typedef struct {
    int8_t                          irq_pin;          /* IRQ GPIO; -1 = not wired           */
    touch_xpt2046_read_reg12_fn_t   read_reg12_fn;    /* board-supplied SPI read callback    */
    uint16_t                        touch_threshold;  /* minimum pressure z to qualify touch */
    bool                            swap_xy;
    bool                            invert_x;
    bool                            invert_y;
    uint16_t                        x_max;            /* panel resolution (not ADC range)    */
    uint16_t                        y_max;
} touch_xpt2046_config_t;
```

## Mapeo de placa a controlador

| Placa | Controlador táctil | Bus | Notas |
|-------|-------------|-----|-------|
| `esp32_2432s028r` | XPT2046 | SPI compartido con ILI9341 | Resistivo |
| `esp32_3248s035c` | FT5x06 | I2C | Capacitivo |
| `esp32_3248s035r` | XPT2046 | SPI compartido con ST7796 | Resistivo; la placa tiene `touch_calibrate()` |
| `esp32s3_4827s043c` | FT6336U | I2C | Capacitivo |
| `esp32s3_8048_touch_lcd_7` | GT911 | I2C | Capacitivo; 5 puntos |
| `esp32s3_8048s043c` | GT911 | I2C | Capacitivo; 5 puntos |
| `esp32s3_8048s050c` | GT911 | I2C | Capacitivo; 5 puntos |
| `esp32s3_8048s070c` | GT911 | I2C | Capacitivo; 5 puntos |
| `esp32s3_bzm_tft35_gt911` | GT911 | I2C | Capacitivo; el nombre de la placa codifica el modelo del chip |
| `esp32s3_hmi43v3` | FT5x06 | I2C | Capacitivo |
| `esp32s3_zx3d50ce02s_usrc_4832` | FT5x06 | I2C | Capacitivo |
| `pibot_pendant_v1_0` | XPT2046 | SPI compartido con ILI9341 | Resistivo; también tiene codificador / botones / potenciómetro |
| `dlc32_max_lcd` | *(ninguno)* | — | Solo pantalla; no hay `init_touch_controller` |
| `fysetc_wifi_pro` | *(ninguno)* | — | Sin pantalla ni táctil |

---

## Secuencia de inicialización

La secuencia siguiente se aplica a toda placa compilada con `ESP3D_TOUCH_FEATURE=1`.
Se ejecuta una sola vez desde `board_init()` antes de que se inicie LVGL.

```mermaid
sequenceDiagram
    participant B as board_init
    participant BUS as Controlador de bus
    participant DRV as touch_xxx_configure
    participant LVGL as LVGL

    B->>BUS: bus_i2c_init o spi_bus_add_device
    BUS-->>B: ESP_OK

    B->>DRV: touch_xxx_configure con estructura de configuración
    DRV->>DRV: Validar la configuración y los pines
    DRV->>DRV: Configurar los pines GPIO de RST e INT
    note over DRV: Solo controladores I2C
    DRV->>DRV: Reinicio por hardware: RST LOW 10ms y luego HIGH 10ms
    DRV->>DRV: Instalar el servicio de ISR y añadir el manejador del pin INT
    DRV->>BUS: Sondear direcciones I2C, escribir registros de calibración, leer Chip ID
    DRV->>DRV: Detectar automáticamente x_max e y_max si los valores de configuración son 0
    DRV->>DRV: Aplicar swap_xy a los límites de eje almacenados
    DRV-->>B: ESP_OK

    B->>LVGL: lv_indev_create
    B->>LVGL: lv_indev_set_type POINTER
    B->>LVGL: lv_indev_set_read_cb touch_read_cb
    B->>LVGL: lv_timer_set_period 10ms
```

---

## Flujo de datos de lectura táctil

LVGL llama a `touch_read_cb()` cada 10 ms en el Core 1. El callback sondea el controlador y
traduce el resultado al estado del dispositivo de entrada de LVGL, con un paso de arbitraje
de activación:

```mermaid
flowchart TD
    T["LVGL read timer\n10 ms - Core 1"] --> CB["touch_read_cb(indev, data)"]
    CB --> DRV["touch_xxx_read()"]

    DRV --> GATE{INT / IRQ pin\nwired?}
    GATE -- Sin pin --> RDBUS["Leer registros del bus (siempre)"]
    GATE -- "flag clear AND\nnot _was_pressed" --> IDLE["Return not-pressed\nNo bus transaction"]
    GATE -- "flag set OR\n_was_pressed" --> RDBUS

    RDBUS --> PARSE["Parse raw coordinates\nApply swap_xy, invert_x, invert_y"]
    PARSE --> DATA["touch_xxx_data_t\n{ is_pressed, x, y }"]

    DATA -- no pulsado --> REL["data.state = RELEASED\nOn leading-edge release:\nactivity_process_event()"]

    DATA -- is_pressed --> FIRST{"First press?\nlast_pressed was false"}
    FIRST -- Sí --> ACT["activity_process_event()"]
    ACT -- la pantalla estaba en reposo --> CONSUMED["data.state = RELEASED\ntouch_consumed_for_wakeup = true"]
    ACT -- la pantalla estaba activa --> LVGLP["data.state = PRESSED\ndata.point = x, y"]

    FIRST -- "No: la pulsación continúa" --> CHK{touch_consumed\n_for_wakeup?}
    CHK -- Sí --> SUPPRESS["data.state = RELEASED"]
    CHK -- No --> LVGLP
```

---

## Estrategias de interrupción por controlador

Cada controlador optimiza el uso del bus de manera distinta según las garantías del hardware:

```mermaid
graph TD
    subgraph S1["FT5x06 / GT911 - Interrupción como pista estricta"]
        A1["ISR: _touch_active = true"] --> B1{"_touch_active?"}
        B1 -- No --> C1["Omitir lectura del bus (inactivo)"]
        B1 -- Sí --> D1["Borrar marca\nLeer registros\nFuente de verdad"]
    end

    subgraph S2["FT6336U - Pista híbrida + seguimiento de liberación"]
        A2["ISR: _touch_active = true"] --> B2{"_touch_active\nOR _was_pressed?"}
        B2 -- No --> C2["Omitir lectura del bus"]
        B2 -- Sí --> D2["Clear flag\nRead registers\nUpdate _was_pressed"]
        D2 --> E2{"_was_pressed?"}
        E2 -- Sí --> B2
        E2 -- No --> C2
    end

    subgraph S3["XPT2046 - IRQ síncrono + puerta de presión"]
        A3["gpio_get_level(irq_pin)"] --> B3{"¿Nivel == 0?"}
        B3 -- No --> C3["Omitir lectura SPI"]
        B3 -- Sí --> D3["Read Z1, Z2\nz = Z1 + 4095 - Z2"]
        D3 --> E3{"¿z >= umbral?"}
        E3 -- No --> C3
        E3 -- Sí --> F3["Read X, Y ADC\n12-bit, 0-4095"]
    end
```

---

## Pipeline de transformación de coordenadas

Todos los controladores aplican las transformaciones en el mismo orden fijo para garantizar una
semántica coherente de los ejes lógicos independientemente de la orientación física de la
pantalla:

```mermaid
flowchart LR
    RAW["Raw x, y\nfrom hardware"] --> SWAP{"swap_xy?"}
    SWAP -- Sí --> SWAPD["x, y = y, x"]
    SWAP -- No --> INVX
    SWAPD --> INVX{"invert_x?"}
    INVX -- "Sí (I2C)" --> INVXD_I2C["x = x_max - x"]
    INVX -- "Sí (SPI)" --> INVXD_SPI["x = 4095 - x"]
    INVX -- No --> INVY
    INVXD_I2C --> INVY{"invert_y?"}
    INVXD_SPI --> INVY
    INVY -- Sí --> INVYD["y = y_max - y\nor 4095 - y for XPT2046"]
    INVY -- No --> LOGICAL
    INVYD --> LOGICAL["Lógico x, y\nnotificado a LVGL"]
```

> **El orden es crítico:** `swap_xy` debe preceder a `invert_x`/`invert_y` para que la inversión
> actúe siempre sobre el eje lógico tras cualquier rotación, no sobre el físico.

---

## Decisiones de diseño y restricciones

### Tiempo de espera I2C corto (50 ms)

Todos los controladores I2C usan `pdMS_TO_TICKS(50)` en cada transacción. El callback de lectura
táctil se ejecuta dentro de la tarea de LVGL (Core 1). Una transacción I2C bloqueada detendría
todo el renderizador de la interfaz. El límite de 50 ms garantiza que LVGL degrade
graciosamente ante errores de bus en lugar de bloquear la pantalla.

### La interrupción como pista, los registros como verdad

Los controladores capacitivos llevan la señal INT a nivel bajo en cada nuevo evento táctil.
Sin embargo, el FT6336U no genera de forma fiable una interrupción al levantar el dedo. Usar la
interrupción únicamente como pista de activación — con el contenido de los registros como estado
definitivo — evita perder eventos de liberación. Cuando no hay ningún pin INT conectado, se usa
sondeo puro, sin diferencia funcional para la capa BSP superior.

### Bus SPI compartido para XPT2046

El XPT2046 no tiene un bus SPI dedicado en ninguna placa compatible: siempre comparte el bus del
controlador de la pantalla (añadido mediante `spi_bus_add_device()`) con su propio pin CS.
Inyectar el callback `read_reg12_fn` mantiene la lógica de gestión del bus en el código de nivel
de placa (donde vive el identificador del dispositivo SPI) y deja el controlador totalmente
agnóstico del bus físico.

### Consumo del toque de activación

`touch_read_cb()` llama a `activity_process_event()` en el flanco de subida de cada pulsación.
Cuando el gestor de actividad informa de que la pantalla estaba dormida, el toque se marca como
`touch_consumed_for_wakeup = true` y se suprime de la cola de eventos de LVGL durante todo ese
ciclo de pulsación. Esto evita una acción accidental en la interfaz cuando el usuario toca la
pantalla solo para despertarla desde el estado de tiempo de espera.

### Guard de compilación `ESP3D_TOUCH_FEATURE`

Todo el código relacionado con la pantalla táctil en `board_init.c` está envuelto en
`#if (ESP3D_TOUCH_FEATURE)`. Las placas sin pantalla táctil (`dlc32_max_lcd`, `fysetc_wifi_pro`)
compilan limpiamente sin arrastrar ninguna cabecera de controlador táctil ni ningún registro de
ISR GPIO.

---

## Dependencias

| Dependencia | Función |
|-----------|------|
| `driver/i2c` (ESP-IDF) | Transacciones I2C para FT5x06, FT6336U, GT911 |
| `driver/spi_master` (ESP-IDF) | Gestión del dispositivo de bus SPI para XPT2046 (nivel de placa) |
| `driver/gpio` (ESP-IDF) | Configuración de los pines RST, INT, IRQ e instalación del ISR |
| `freertos/task.h` | `vTaskDelay()` para el temporizado del reinicio en los controladores I2C |
| `esp3d_log` | Macros de diagnóstico `esp3d_log()` / `esp3d_log_e()` |
| [bsp_bus_drivers](bsp_bus_drivers.md) | `bus_i2c_init()` inicializa el bus I2C compartido antes de configurar cualquier controlador táctil I2C |
| [bsp_bsp_board_initialization](bsp_bsp_board_initialization.md) | Consume los controladores mediante `init_touch_controller()` y `touch_read_cb()` |

---

## Documentación relacionada

- [Inicialización de la placa BSP](bsp_bsp_board_initialization.md) — cómo `board_init()` llama a
  `init_touch_controller()` y conecta `touch_read_cb()` en LVGL
- [Controladores de bus BSP](bsp_bus_drivers.md) — `bus_i2c_init()` debe llamarse antes de
  cualquier controlador táctil I2C
- [Controladores de pantalla BSP SPI](bsp_display_drivers_spi.md) — el XPT2046 comparte el bus
  SPI inicializado por el controlador de pantalla; `spi_bus_add_device()` lo adjunta como
  segundo dispositivo
- [Eventos de control BSP](bsp_bsp_control_events.md) — tipos de eventos de control por placa,
  registrados en `board_init()` junto con la configuración táctil
- [Arquitectura de los controladores de pantalla](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) — resolución
  física frente a lógica, matemáticas de rotación y arquitectura de paneles SPI/RGB
