---
title: "Controladores táctiles"
---

# Controladores táctiles

El módulo `touch_controllers` proporciona un conjunto unificado de controladores de bajo nivel para todos los controladores de pantalla táctil utilizados en las SKU de placa admitidas. Cada controlador es autónomo, se asigna estáticamente y expone una API de C consistente, de modo que el BSP a nivel de placa pueda invocarlo del mismo modo independientemente del chip subyacente.

Se admiten cuatro controladores:

| Controlador | Tecnología | Bus | Placas |
|---|---|---|---|
| **FT5x06** | Capacitiva (I²C) | I²C | `esp32s3_hmi43v3`, `esp32s3_zx3d50ce02s_usrc_4832` |
| **FT6336U** | Capacitiva (I²C) | I²C | `pibot_pendant_v1_0` |
| **GT911** | Capacitiva (I²C) | I²C | `esp32_3248s035c`, `esp32s3_4827s043c`, `esp32s3_8048s043c`, `esp32s3_8048s050c`, `esp32s3_8048s070c`, `esp32s3_bzm_tft35_gt911`, `esp32s3_8048_touch_lcd_7` |
| **XPT2046** | Resistiva (SPI) | SPI (HW o SW) | `esp32_2432s028r`, `esp32_3248s035r` |

---

## Arquitectura

```mermaid
graph TD
    subgraph BSP["Paquete de soporte de placa (por placa)"]
        BSP_INIT["init_touch_controller()"]
        BSP_CB["touch_read_cb() - callback indev de LVGL"]
    end

    subgraph BUS["Controladores de bus"]
        I2C["bus_i2c\n(I²C compartido)"]
        SWSPI["bus_sw_spi\n(SPI bit-bang)"]
        HWSPI["ESP-IDF SPI\n(SPI por hardware)"]
    end

    subgraph DRIVERS["Controladores del controlador táctil (este módulo)"]
        FT5["touch_ft5x06\nI²C capacitivo"]
        FT6["touch_ft6336u\nI²C capacitivo"]
        GT9["touch_gt911\nI²C capacitivo"]
        XPT["touch_xpt2046\nSPI resistivo"]
    end

    subgraph LVGL["LVGL (Core 1)"]
        INDEV["lv_indev_t\n(dispositivo señalador)"]
    end

    ACT["activity_manager\n(despertar / tiempo de espera de la pantalla)"]

    BSP_INIT -->|"inicialización del bus y luego configure()"| I2C
    BSP_INIT -->|"inicialización del bus y luego configure()"| SWSPI
    BSP_INIT -->|"inicialización del bus y luego configure()"| HWSPI
    I2C --> FT5
    I2C --> FT6
    I2C --> GT9
    SWSPI --> XPT
    HWSPI -->|"callback read_reg12_fn"| XPT

    BSP_CB -->|"llama a *_read()"| FT5
    BSP_CB -->|"llama a *_read()"| FT6
    BSP_CB -->|"llama a *_read()"| GT9
    BSP_CB -->|"llama a *_read()"| XPT
    BSP_CB -->|"corresponde a lv_indev_data_t"| INDEV
    BSP_CB --> ACT
```

Los controladores se sitúan entre la capa de bus sin procesar y LVGL. El BSP es responsable del bus (I²C o SPI) y del registro del dispositivo de entrada de LVGL; el controlador es responsable del protocolo a nivel de chip, del cableado de las interrupciones GPIO y de las transformaciones de coordenadas.

---

## Estructura del código fuente

```
hardware/common/drivers/
├── touch_ft5x06/
│   ├── touch_ft5x06.c          # Driver implementation
│   ├── touch_ft5x06.h          # Public header
│   └── touch_ft5x06_config.h   # touch_ft5x06_config_t / touch_ft5x06_data_t
├── touch_ft6336u/
│   ├── touch_ft6336u.c
│   ├── touch_ft6336u.h
│   └── touch_ft6336u_config.h
├── touch_gt911/
│   ├── touch_gt911.c
│   ├── touch_gt911.h
│   └── touch_gt911_config.h
└── touch_xpt2046/
    ├── touch_xpt2046.c
    ├── touch_xpt2046.h
    └── touch_xpt2046_config.h

boards/<board>/components/bsp/
├── board_init.c                # init_touch_controller(), touch_read_cb()
└── touch_xpt2046_def.h         # Board-specific SPI read callback (XPT2046 boards only)
```

---

## API unificada

Los cuatro controladores implementan la misma API conceptual. Los tipos llevan el prefijo del controlador pero son estructuralmente idénticos.

### Configuración

```c
// Configure and initialize the controller.
// Must be called once after the underlying bus is up.
// Returns ESP_OK on success, ESP_ERR_* otherwise.
esp_err_t touch_ft5x06_configure (const touch_ft5x06_config_t  *config);
esp_err_t touch_ft6336u_configure(const touch_ft6336u_config_t *config);
esp_err_t touch_gt911_configure  (const touch_gt911_config_t   *config);
esp_err_t touch_xpt2046_configure(const touch_xpt2046_config_t *config);
```

### Lectura (llamada en cada tick de LVGL desde `touch_read_cb`)

```c
touch_ft5x06_data_t  touch_ft5x06_read (void);
touch_ft6336u_data_t touch_ft6336u_read(void);
touch_gt911_data_t   touch_gt911_read  (void);
touch_xpt2046_data_t touch_xpt2046_read(void);
```

Todos devuelven la misma estructura lógica:

```c
typedef struct {
    bool    is_pressed; // true when a touch is detected
    int16_t x;          // X coordinate (after transforms), -1 when not pressed
    int16_t y;          // Y coordinate (after transforms), -1 when not pressed
} touch_<driver>_data_t;
```

### Desinicialización

```c
void touch_ft5x06_deinit (void);
void touch_ft6336u_deinit(void);
void touch_gt911_deinit  (void);
void touch_xpt2046_deinit(void);
```

Elimina el manejador de ISR GPIO (cuando proceda) y borra el estado de inicialización. El bus en sí no se destruye: esa sigue siendo responsabilidad del BSP.

### Accesores

```c
uint16_t touch_<driver>_get_x_max(void);
uint16_t touch_<driver>_get_y_max(void);
```

Devuelve los límites efectivos de la resolución táctil **después** de cualquier transformación `swap_xy`. Lo utiliza el BSP al escalar las coordenadas táctiles a coordenadas de píxeles de la pantalla.

---

## Estructuras de configuración

### Campos comunes (todos los controladores I²C)

| Campo | Tipo | Descripción |
|---|---|---|
| `i2c_port` | `i2c_port_t` | Número de puerto I²C de ESP-IDF |
| `i2c_clk_speed` | `int` | Frecuencia de reloj I²C en Hz |
| `rst_pin` | `int8_t` | GPIO para el reinicio por hardware, `-1` si no está conectado |
| `int_pin` | `int8_t` | GPIO para la interrupción, `-1` si no está conectado |
| `swap_xy` | `bool` | Intercambia X ↔ Y antes de devolver los datos |
| `invert_x` | `bool` | Invierte el eje X (`x_max − x`) |
| `invert_y` | `bool` | Invierte el eje Y (`y_max − y`) |
| `x_max` | `uint16_t` | Resolución táctil en anchura; `0` = leer del dispositivo |
| `y_max` | `uint16_t` | Resolución táctil en altura; `0` = leer del dispositivo |

### Campos específicos del controlador

#### `touch_ft5x06_config_t` y `touch_gt911_config_t`

```c
uint8_t i2c_addr[3];  // Candidate I²C addresses, 0-terminated
```

Ambos controladores pueden tener asignadas de fábrica direcciones I²C distintas. El controlador sondea cada dirección candidata en orden y utiliza la primera que responde.

#### `touch_ft6336u_config_t`

```c
uint8_t i2c_addr;     // Single fixed I²C address
```

#### `touch_xpt2046_config_t`
El XPT2046 es resistivo y funciona por SPI, por lo que su configuración difiere significativamente:

```c
typedef struct {
    int8_t irq_pin;                              // IRQ pin, -1 if not wired
    touch_xpt2046_read_reg12_fn_t read_reg12_fn; // Board SPI read callback
    uint16_t touch_threshold;                    // Pressure threshold (Z1+4095-Z2)
    bool swap_xy;
    bool invert_x;
    bool invert_y;
    uint16_t x_max;
    uint16_t y_max;
} touch_xpt2046_config_t;
```

El callback `read_reg12_fn` desacopla el controlador de la propiedad del bus SPI: en la mayoría de las placas el XPT2046 comparte el bus SPI de la pantalla, por lo que la transacción debe iniciarla el código a nivel de placa. El callback realiza una transferencia SPI de 16 bits y devuelve el resultado del ADC de 12 bits.

---

## Detalles por controlador

### FT5x06 (capacitivo, I²C, direcciones de registro de 8 bits)

```mermaid
sequenceDiagram
    participant BSP
    participant FT5x06
    participant GPIO
    participant I2C_Bus

    BSP->>FT5x06: touch_ft5x06_configure(&cfg)
    FT5x06->>GPIO: Pin INT → OUTPUT, forzar a LOW
    FT5x06->>GPIO: Ciclo del pin RST (10 ms)
    FT5x06->>GPIO: Pin INT → INPUT, ISR de flanco de bajada
    FT5x06->>I2C_Bus: Explorar direcciones candidatas (escribir registros de calibración, leer IDs)
    FT5x06->>I2C_Bus: Leer x/y máx en modo TEST_STATE (si no está en la configuración)
    FT5x06-->>BSP: ESP_OK

    loop Tick de LVGL (núcleo 1)
        BSP->>FT5x06: touch_ft5x06_read()
        alt _touch_active == false (pin INT cableado)
            FT5x06-->>BSP: {is_pressed=false}
        else
            FT5x06->>I2C_Bus: Leer el registro TOUCH_POINTS (0x02)
            FT5x06->>I2C_Bus: Leer TOUCH1_XH..YL (4 bytes en 0x03)
            FT5x06->>FT5x06: Aplicar swap_xy / invert_x / invert_y
            FT5x06-->>BSP: {is_pressed, x, y}
        end
    end
```

**Estrategia de interrupciones:** el ISR establece `_touch_active = true` (seguro para IRAM, volatile). `read()` omite la transacción I²C cuando la bandera está limpia y hay un pin INT cableado. La bandera se limpia al inicio de cada ciclo de lectura.

**Detección de direcciones:** se prueban en orden hasta tres direcciones candidatas. El controlador escribe los registros de umbral del fabricante FT5x06 durante la detección; se adopta la primera dirección que reconoce todas las escrituras.

**Detección automática de límites:** si `x_max` o `y_max` es `0` en la configuración, el controlador pone el chip en `TEST_STATE` (registro `0x00 = 0x40`), lee los límites de hardware desde los registros `0x0C–0x0F` y después vuelve a `OP_STATE`.

---

### FT6336U (capacitiva, I²C, direcciones de registro de 8 bits)

```mermaid
sequenceDiagram
    participant BSP
    participant FT6336U
    participant GPIO
    participant I2C_Bus

    BSP->>FT6336U: touch_ft6336u_configure(&cfg)
    FT6336U->>GPIO: Ciclo del pin RST (20 ms en bajo, 300 ms de estabilización)
    FT6336U->>I2C_Bus: Ping (leer el registro CHIP_ID)
    FT6336U->>I2C_Bus: Escribir DEVICE_MODE, THRESHHOLD, TOUCHRATE_ACTIVE
    FT6336U->>GPIO: Pin INT → INPUT, ISR de flanco descendente (si está cableado)
    FT6336U->>I2C_Bus: Escribir INTERRUPT_MODE (disparo frente a sondeo)
    FT6336U->>I2C_Bus: Leer VENDOR_ID, CHIP_ID (solo en el log)
    FT6336U-->>BSP: ESP_OK

    loop Tick de LVGL (Core 1)
        BSP->>FT6336U: touch_ft6336u_read()
        alt Sin interrupción Y no presionado previamente
            FT6336U-->>BSP: {is_pressed=false}
        else
            FT6336U->>I2C_Bus: Lectura en ráfaga de 5 registros: TOUCH_POINTS, XH, XL, YH, YL (0x02-0x06)
            FT6336U->>FT6336U: Aplicar swap_xy / invert_x / invert_y
            FT6336U->>FT6336U: Actualizar el estado _was_pressed
            FT6336U-->>BSP: {is_pressed, x, y}
        end
    end
```

**Estrategia híbrida de interrupción + sondeo:** el FT6336U no genera de forma fiable una interrupción de liberación. Un indicador `_was_pressed` garantiza que los registros se vuelvan a leer en cada ciclo hasta que se confirme `touch_points == 0`, lo que proporciona una transición de liberación fiable. Cuando no hay ningún pin INT conectado, el chip se configura en modo de sondeo (`INTERRUPT_MODE = 0`) y todas las lecturas son incondicionales.

---

### GT911 (Capacitiva, I²C, direcciones de registro de 16 bits)

```mermaid
sequenceDiagram
    participant BSP
    participant GT911
    participant GPIO
    participant I2C_Bus

    BSP->>GT911: touch_gt911_configure(&cfg)
    GT911->>GPIO: Pin INT → OUTPUT, forzar a LOW (strap de dirección)
    GT911->>GPIO: Ciclo del pin RST (10 ms)
    GT911->>GPIO: Pin INT → INPUT, ISR de flanco de bajada
    GT911->>I2C_Bus: Sondear las direcciones candidatas (leer PRODUCT_ID @ 0x8140)
    GT911->>I2C_Bus: Leer XY_MAX @ 0x8048 (si x_max/y_max == 0)
    GT911-->>BSP: ESP_OK

    loop Tick de LVGL (Core 1)
        BSP->>GT911: touch_gt911_read()
        alt _touch_active == false (pin INT cableado)
            GT911-->>BSP: {is_pressed=false}
        else
            GT911->>I2C_Bus: Leer el byte de estado @ 0x814E
            alt status & 0x80 == 0 O touch_points == 0
                GT911->>I2C_Bus: Escribir 0 en 0x814E (borrar el estado)
                GT911-->>BSP: {is_pressed=false}
            else
                GT911->>I2C_Bus: Leer 4 bytes de coordenadas @ 0x8150
                GT911->>I2C_Bus: Escribir 0 en 0x814E (borrar estado)
                GT911->>GT911: Aplicar swap_xy / invert_x / invert_y
                GT911-->>BSP: {is_pressed, x, y}
            end
        end
    end
```

**Estrapado de dirección:** el GT911 lee el nivel del pin INT durante su secuencia de reinicio para elegir entre las direcciones I²C `0x5D` y `0x14`. Llevar INT a LOW antes de liberar RST estrapa el dispositivo a `0x5D`. Tras el reinicio, el pin se reconfigura como entrada de interrupción flotante. A continuación, el controlador sondea ambas candidatas para confirmar qué dirección se ha seleccionado.

**Handshake del registro de estado:** después de cada lectura, se debe escribir `0x00` en el registro `0x814E` para confirmar los datos y reactivar la interrupción. Omitirlo provoca que el controlador se detenga en las últimas coordenadas informadas.

---

### XPT2046 (Resistiva, SPI)

```mermaid
sequenceDiagram
    participant BSP
    participant XPT2046
    participant GPIO_IRQ
    participant SPI_Callback

    BSP->>XPT2046: touch_xpt2046_configure(&cfg)
    XPT2046->>GPIO_IRQ: Configurar el pin IRQ como entrada (sondeo de nivel, sin ISR)
    XPT2046-->>BSP: ESP_OK

    loop LVGL tick (Core 1)
        BSP->>XPT2046: touch_xpt2046_read()
        alt Pin IRQ en HIGH (sin modificar)
            XPT2046-->>BSP: {is_pressed=false}
        else
            XPT2046->>SPI_Callback: read_reg12_fn(CMD_Z1_READ)
            XPT2046->>SPI_Callback: read_reg12_fn(CMD_Z2_READ)
            XPT2046->>XPT2046: z = Z1 + 4095 - Z2
            alt z < touch_threshold
                XPT2046-->>BSP: {is_pressed=false}
            else
                XPT2046->>SPI_Callback: read_reg12_fn(CMD_X_READ)
                XPT2046->>SPI_Callback: read_reg12_fn(CMD_Y_READ)
                XPT2046->>XPT2046: Aplicar swap_xy / invert_x / invert_y
                XPT2046-->>BSP: {is_pressed=true, x (0-4095), y (0-4095)}
            end
        end
    end
```

**Propiedad del SPI:** el XPT2046 comparte el bus SPI de la pantalla en todas las placas conocidas. El controlador no puede ser el propietario del bus porque el host SPI debe multiplexarse en el tiempo. En su lugar, la placa define una función inline `touch_xpt2046_spi_read_reg12` en `touch_xpt2046_def.h` y la pasa como `read_reg12_fn` en la configuración.

**Dos estrategias SPI entre las placas:**
- `esp32_2432s028r`: el XPT2046 está en su propio bus SPI emulado por software (bit-banged); el callback delega en `bus_sw_spi_read_reg16`.
- `esp32_3248s035r`: el XPT2046 comparte un bus SPI por hardware con la pantalla; el callback ejecuta un `spi_device_transmit` sin procesar.

**Coordenadas ADC sin procesar:** a diferencia de los controladores I²C, el XPT2046 devuelve valores ADC de 12 bits sin procesar (0–4095). El `touch_read_cb` del BSP aplica un mapeo de calibración lineal (`TOUCH_CALIBRATION_X_MIN/MAX`) para convertir estos valores en coordenadas de píxeles de la pantalla.

---

## Pipeline de transformación de coordenadas

Los cuatro controladores aplican internamente la misma cadena de transformación opcional, en este orden:

```mermaid
flowchart LR
    RAW["Raw (x, y)\nfrom hardware"] --> SWAP
    SWAP{"¿Intercambiar x e y?"} -->|Sí| SWAP_DO["x ↔ y"]
    SWAP -->|No| INV_X
    SWAP_DO --> INV_X
    INV_X{"¿Invertir x?"} -->|Sí| INV_X_DO["x = x_max − x"]
    INV_X -->|No| INV_Y
    INV_X_DO --> INV_Y
    INV_Y{"¿Invertir y?"} -->|Sí| INV_Y_DO["y = y_max − y"]
    INV_Y -->|No| DONE["Transformado (x, y)\ndevuelto al BSP"]
    INV_Y_DO --> DONE
```

Estas transformaciones gestionan la orientación física de montaje del panel. A continuación, el BSP puede aplicar un segundo paso de escalado lineal cuando la resolución nativa del controlador táctil difiere de la resolución en píxeles de la pantalla (por ejemplo, `esp32s3_4827s043c` escala las coordenadas táctiles nativas del GT911 a coordenadas de píxeles de la pantalla mediante `get_x_max()` / `get_y_max()`).

---

## Patrón de integración del BSP

Todas las placas siguen el mismo patrón de dos funciones, independientemente del controlador que se seleccione.

### `init_touch_controller()` — se llama una sola vez desde `board_init()`

```c
static esp_err_t init_touch_controller(void) {
    // 1. Initialize the bus (I²C or SPI) — owned by the BSP
    esp_err_t ret = bus_i2c_init(I2C_PORT, SDA_PIN, SCL_PIN, I2C_FREQ_HZ);
    if (ret != ESP_OK) { return ret; }

    // 2. Call the driver configure with a board-specific default config struct
    ret = touch_gt911_configure(&touch_gt911_default_config);
    if (ret != ESP_OK) { return ret; }

    return ESP_OK;
}
```

> **Nota:** `esp32s3_hmi43v3` es una excepción — su FT5x06 comparte un bus I²C que se inicializa en otro punto de board_init, por lo que `init_touch_controller()` llama directamente a `touch_ft5x06_configure()` sin llamar a `bus_i2c_init`.

### `touch_read_cb()` — registrado como el callback del dispositivo de entrada de puntero de LVGL

```c
static void touch_read_cb(lv_indev_t *indev, lv_indev_data_t *data) {
    static bool last_pressed_state        = false;
    static bool touch_consumed_for_wakeup = false;

    touch_<driver>_data_t touch_data = touch_<driver>_read();

    if (touch_data.is_pressed) {
        if (!last_pressed_state) {
            // Transition: released → pressed
            if (activity_process_event()) {          // Wake-up gate
                data->state   = LV_INDEV_STATE_PRESSED;
                data->point.x = touch_data.x;       // (scaled if needed)
                data->point.y = touch_data.y;
                touch_consumed_for_wakeup = false;
            } else {
                touch_consumed_for_wakeup = true;    // Suppress wake-up press
                data->state = LV_INDEV_STATE_RELEASED;
            }
            last_pressed_state = true;
        } else {
            // Sustain press
            data->state   = touch_consumed_for_wakeup
                                ? LV_INDEV_STATE_RELEASED
                                : LV_INDEV_STATE_PRESSED;
            data->point.x = touch_data.x;
            data->point.y = touch_data.y;
        }
    } else {
        if (last_pressed_state) {
            // Transition: pressed → released
            if (!touch_consumed_for_wakeup) {
                activity_process_event();            // Extend screen-on timer
            }
            last_pressed_state        = false;
            touch_consumed_for_wakeup = false;
        }
        data->state = LV_INDEV_STATE_RELEASED;
    }
}
```

**Consumo al despertar:** la primera pulsación táctil después de que la pantalla haya superado su tiempo de espera es interceptada por `activity_process_event()`, que despierta la pantalla y devuelve `false`. El BSP impide que LVGL reciba esa pulsación, de modo que un toque que solo despierta la pantalla no active también un elemento de la interfaz situado debajo del dedo.

Este callback se ejecuta en **la tarea de LVGL (Core 1)**. Por lo tanto, las funciones `read()` del controlador siempre se llaman desde el Core 1 y no deben bloquearse más del tiempo de espera de I²C (50 ms como máximo). Todos los manejadores de ISR se ubican en IRAM (`IRAM_ATTR`) y solo establecen una bandera volatile: nunca tocan I²C ni SPI directamente.

---

## Resumen del manejo de interrupciones

```mermaid
flowchart TB
    subgraph ISR["Contexto de ISR (IRAM, cualquier núcleo)"]
        FLAG["_touch_active = true\n(bool volatile)"]
    end
    subgraph LVGL_TASK["Tarea LVGL - Núcleo 1"]
        READ["touch_*_read()"]
        CHECK{"¿Pin INT conectado?\n+ ¿flag establecido?\no _was_pressed?\n(solo FT6336U)"}
        I2C_READ["Lectura del bus I²C / SPI"]
        RETURN_EMPTY["return {is_pressed=false}"]
        RETURN_DATA["return {is_pressed, x, y}"]
    end

    GPIO_INT["Flanco de bajada de GPIO (pin INT/IRQ)"] --> FLAG
    READ --> CHECK
    CHECK -->|"skip"| RETURN_EMPTY
    CHECK -->|"read"| I2C_READ
    I2C_READ --> RETURN_DATA
```

El **XPT2046** no tiene ISR: el pin IRQ se sondea de forma sincrónica con `gpio_get_level()` dentro de `read()` porque los controladores resistivos no guardan el estado en un registro — la lectura del ADC en bruto debe hacerse siempre mientras el dedo sigue presionando.

---

## Huella de memoria

Todo el estado del controlador se asigna de forma **estática** — no se usa `malloc` ni `new` en ninguna parte de este módulo. Cada controlador mantiene:

- Una copia de su estructura `config_t`
- Unas pocas variables de estado escalares (`_is_initialized`, `_i2c_addr`, `_x_max`, `_y_max`, `_touch_active`, y `_was_pressed` en el caso del FT6336U)

Solo un controlador se compila en cada imagen de firmware (el BSP de cada placa incluye exactamente un componente de controlador táctil), por lo que el consumo de RAM es el de un único controlador, normalmente menos de 64 bytes de `.bss`.

---

## Matriz placa-controlador

| Placa | Controlador | Bus | Dirección(es) I²C |
|---|---|---|---|
| `esp32_2432s028r` | XPT2046 | SPI por software | — |
| `esp32_3248s035c` | GT911 | I²C | `0x5D`, `0x14` (detectada) |
| `esp32_3248s035r` | XPT2046 | SPI por hardware | — |
| `esp32s3_4827s043c` | GT911 | I²C | `0x5D`, `0x14` (detectada) |
| `esp32s3_8048_touch_lcd_7` | GT911 | I²C | `0x5D`, `0x14` (detectada) |
| `esp32s3_8048s043c` | GT911 | I²C | `0x5D`, `0x14` (detectada) |
| `esp32s3_8048s050c` | GT911 | I²C | `0x5D`, `0x14` (detectada) |
| `esp32s3_8048s070c` | GT911 | I²C | `0x5D`, `0x14` (detectada) |
| `esp32s3_bzm_tft35_gt911` | GT911 | I²C | `0x5D`, `0x14` (detectada) |
| `esp32s3_hmi43v3` | FT5x06 | I²C | `0x38`, `0x3B` (detectada) |
| `esp32s3_zx3d50ce02s_usrc_4832` | FT5x06 | I²C | `0x38`, `0x3B` (detectada) |
| `pibot_pendant_v1_0` | FT6336U | I²C | `0x38` (fija) |

---

## Documentación relacionada

- **Inicialización de la placa BSP** (inicialización del bus, registro en LVGL, volcado de la pantalla): [bsp_board_initialization.md](bsp_board_initialization.md)
- **Controladores de bus** (I²C, SPI por software): [bus_drivers.md](bus_drivers.md)
- **Controladores de pantalla** (controladores de panel SPI que comparten el bus con XPT2046): [bsp_display_drivers_spi.md](bsp_display_drivers_spi.md)
- **Arquitectura de los controladores de pantalla** (tipos de panel, RGB/I80, rotación): [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)
- **Sistema de interfaz LVGL y arquitectura de pantallas**: [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)
- **Sistema de entrada** (gestor de actividad, tiempo de espera de la pantalla, despertar): [Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md)
