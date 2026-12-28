---
title: "Módulo de expandidores de IO"
---

# Módulo de expandidores de IO

## Introducción

El módulo `io_expanders` proporciona controladores C ligeros e independientes de la placa para dos CI expandidores de GPIO I²C utilizados en toda la familia de placas compatibles: el **CH422G** y el **TCA9554**. Ambos chips abordan una limitación fundamental del ESP32: el número de pines GPIO directamente accesibles suele ser demasiado pequeño para conectar simultáneamente un controlador de pantalla, un controlador táctil, una tarjeta SD, un zumbador y cualquier circuito adicional de la placa. En lugar de utilizar GPIO de propósito general, esas placas encaminan señales seleccionadas (habilitación de la retroiluminación, reinicio del táctil, selección de la tarjeta SD, reinicio de la LCD) a través de un expandidor I²C que solo requiere dos hilos de bus compartidos, independientemente de cuántas señales controle.

Este módulo reside íntegramente en `hardware/common/drivers/` y se comparte entre todas las placas que lo instancian. No tiene ningún conocimiento de la placa en la que se está ejecutando: toda la política específica de la placa (qué pines son entradas, cuál debe ser el estado inicial de las salidas, qué puerto I²C utilizar) se inyecta mediante una estructura de configuración proporcionada por la capa BSP de la placa.

---

## Arquitectura y posición en el sistema

Los expandidores de IO se sitúan inmediatamente por encima del controlador del bus I²C y los consume exclusivamente el código de inicialización del BSP de la placa. No son accesibles desde la capa de aplicación ni desde LVGL.

```mermaid
graph TD
    subgraph Application["Capa de aplicación (Core 1)"]
        LVGL["LVGL / UIManager"]
    end

    subgraph BSP["Paquete de soporte de placa (BSP)"]
        board_init["board_init.c\n(específico de la placa)"]
        bsp_accessFs["bsp_accessFs / bsp_releaseFs"]
    end

    subgraph IO_Expanders["Módulo de expandidores de E/S\nhardware/common/drivers/"]
        CH422G["io_ch422g\n(solo salida, doble dirección)"]
        TCA9554["io_tca9554\n(bidireccional, desplazamiento de registro)"]
    end

    subgraph Bus["Controladores de bus"]
        I2C["bus_i2c\n(bus I²C compartido)"]
    end

    subgraph HW["Hardware físico"]
        CH422G_HW["CI CH422G\nsalida push-pull EXIO0-7"]
        TCA9554_HW["TCA9554 IC\npuerto bidireccional de 8 bits"]
        SD["CS de la tarjeta SD"]
        BL["Habilitación de la retroiluminación"]
        TR["Reinicio táctil"]
        LR["Reinicio de la LCD"]
    end

    LVGL -->|"lv_display_flush_ready()"| board_init
    board_init -->|"configurar una vez al inicio"| CH422G
    board_init -->|"configurar una vez al inicio"| TCA9554
    bsp_accessFs -->|"conmutación opcional de CS de la SD"| CH422G
    CH422G -->|"i2c_master_write_to_device()"| I2C
    TCA9554 -->|"i2c_master_write_read_device()"| I2C
    I2C --> CH422G_HW
    I2C --> TCA9554_HW
    CH422G_HW --> SD
    CH422G_HW --> BL
    CH422G_HW --> TR
    TCA9554_HW --> BL
    TCA9554_HW --> TR
    TCA9554_HW --> LR
```

### Restricciones de diseño clave

| Restricción | Impacto |
|---|---|
| Temporizador de I²C fijo en **50 ms** | Suficientemente corto para evitar bloquear el sondeo de LVGL en el núcleo 1 durante un ciclo de vaciado |
| **Sin asignación dinámica** | Ambos controladores usan exclusivamente variables estáticas de ámbito de archivo — seguro en un montículo fragmentado |
| **Singleton por tipo de chip** | Cada controlador gestiona exactamente una instancia de dispositivo; las placas que necesiten dos expandidores del mismo tipo deben usar un controlador diferente o ampliar el estado |
| **Todas las funciones son C** | Las cabeceras están envueltas en `extern "C"` para que el código BSP escrito en C++ pueda incluirlas sin problemas de mangling |

---

## Descripción de los componentes

### CH422G — Expandidor de solo salida

**Archivos:** `hardware/common/drivers/io_ch422g/io_ch422g.c` · `io_ch422g.h` · `io_ch422g_config.h`

El CH422G es un expandidor GPIO I²C de 8 bits con un modelo de direccionamiento poco habitual: en lugar de una única dirección de dispositivo I²C con un byte de selección de registro, expone cada registro funcional en su propia **dirección de bus fija**:

| Registro | Dirección I²C | Propósito |
|---|---|---|
| Sistema / Modo | `0x24` | Escribir `0x01` para habilitar el modo de salida push-pull en EXIO0–7 |
| Datos de salida | `0x38` | Valor de salida por bit para EXIO0–7 |

Esto significa que el chip admite **solo salida** — no hay ningún registro de entrada legible y la dirección no es configurable desde la aplicación. El controlador refleja esta restricción ofreciendo únicamente `io_ch422g_write_output_pins()`.

**Uso en la placa:** `esp32s3_8048_touch_lcd_7`  
En esa placa, la selección de chip de la tarjeta SD (`SD_CS`) no está conectada a ningún GPIO del ESP32; en su lugar, pasa por EXIO3 del CH422G. Como el bus SPI2_HOST no tiene ningún otro dispositivo, `SD_CS` se pone a nivel bajo una sola vez al arrancar y nunca necesita alternar en cada transacción.

### TCA9554 — Expandidor bidireccional

**Archivos:** `hardware/common/drivers/io_tca9554/io_tca9554.c` · `io_tca9554.h` · `io_tca9554_config.h`

El TCA9554 es un expandidor GPIO I²C de 8 bits estándar que sigue el modelo convencional de desplazamiento de registros: todos los registros se accede a ellos a través de una **única dirección de dispositivo** con un byte de selección de registro antepuesto a cada transacción.

| Registro | Desplazamiento | Propósito |
|---|---|---|
| Puerto de entrada | `0x00` | Leer el estado lógico actual de todos los pines (omite el latch de salida) |
| Puerto de salida | `0x01` | Valor del latch aplicado en los pines configurados como salida |
| Inversión de polaridad | `0x02` | Por bit: `1` = invertir el estado de entrada informado |
| Configuración | `0x03` | Dirección por bit: `1` = entrada, `0` = salida |

El controlador admite **sondeo de direcciones**: la placa proporciona hasta tres direcciones candidatas (matriz terminada en cero en `io_tca9554_config_t`). Durante `io_tca9554_configure()` el controlador recorre la lista y se detiene en la primera dirección que confirma (ACK) una escritura en un registro de configuración. Esto permite admitir placas en las que los pines de dirección por hardware (`A0`–`A2`) pueden estar conectados de distintas formas según la revisión.

**Uso en la placa:** `esp32s3_hmi43v3`  
En esa placa, tanto la habilitación de la retroiluminación de la pantalla como la línea de reinicio del táctil pasan por el TCA9554, por lo que el expandidor debe inicializarse *antes* que el controlador de la pantalla y el controlador táctil.

---

## Estructuras de configuración

### `io_ch422g_config_t`

```c
typedef struct {
    i2c_port_t i2c_port;    // I²C port number (I2C_NUM_0 or I2C_NUM_1)
    int i2c_clk_speed;      // I²C clock speed in Hz (typically 400000)
    uint8_t initial_output; // Per-bit initial state of EXIO0–7
} io_ch422g_config_t;
```

El campo `i2c_clk_speed` se almacena en la configuración, pero el controlador actual no llama a `i2c_param_config()` por sí mismo — asume que el bus ya ha sido inicializado por el controlador `bus_i2c`. El campo está presente para documentarlo y por coherencia con las configuraciones de otros controladores.

### `io_tca9554_config_t`

```c
typedef struct {
    uint8_t i2c_addr[3];    // Candidate addresses, 0-terminated (e.g. {0x20, 0x21, 0})
    i2c_port_t i2c_port;    // I²C port number
    int i2c_clk_speed;      // I²C clock speed in Hz
    uint8_t direction_mask; // Per-bit: 1 = input, 0 = output
    uint8_t initial_output; // Initial value written to the output port
} io_tca9554_config_t;
```

`direction_mask` e `initial_output` son política pura de la placa: el controlador no asume ningún valor predeterminado. Un `direction_mask` de `0xFF` convierte todos los pines en entradas; `0x00` los convierte en salidas.

---

## Referencia de la API

### API de CH422G

#### `io_ch422g_configure()`

```c
esp_err_t io_ch422g_configure(const io_ch422g_config_t *config);
```

Inicializa el CH422G. Realiza dos escrituras I²C:
1. `0x01` → registro del sistema (`0x24`): selecciona el modo de salida push-pull.
2. `config->initial_output` → registro de salida (`0x38`): establece el estado inicial de los pines.

Se puede llamar varias veces de forma segura; las llamadas posteriores devuelven `ESP_OK` de inmediato sin reinicializar.

| Parámetro | Descripción |
|---|---|
| `config` | Puntero a un `io_ch422g_config_t` relleno. No debe ser `NULL`. |

**Devuelve:** `ESP_OK` en caso de éxito; `ESP_ERR_INVALID_ARG` si `config` es `NULL`; un código de error I²C si la transacción con el bus falla.

---

#### `io_ch422g_write_output_pins()`

```c
esp_err_t io_ch422g_write_output_pins(uint8_t pin_val);
```

Escribe `pin_val` en el registro de salida EXIO0–7 (dirección I²C `0x38`). El bit 0 corresponde a EXIO0 y el bit 7 a EXIO7. Debe llamarse solo después de `io_ch422g_configure()`.

**Devuelve:** `ESP_OK` si se realiza correctamente; `ESP_ERR_INVALID_STATE` si no está inicializado; un error de I²C en caso contrario.

---

#### `io_ch422g_deinit()`

```c
void io_ch422g_deinit(void);
```

Borra el indicador interno de inicialización. No escribe en el hardware. Después de esta llamada, todas las funciones de la API que comprueban la inicialización devolverán `ESP_ERR_INVALID_STATE` hasta que se vuelva a llamar a `io_ch422g_configure()`.

---

### API de TCA9554

#### `io_tca9554_configure()`

```c
esp_err_t io_tca9554_configure(const io_tca9554_config_t *config);
```

Inicializa el TCA9554. Sondea cada dirección de `config->i2c_addr[]` en orden; la primera que reconoce (ACK) una escritura en un registro de configuración se utiliza para todas las operaciones posteriores. A continuación, escribe `config->initial_output` en el registro del puerto de salida.

Se puede llamar varias veces sin problemas; las llamadas posteriores devuelven `ESP_OK` de inmediato sin volver a sondear.

| Parámetro | Descripción |
|---|---|
| `config` | Puntero a un `io_tca9554_config_t` relleno. No debe ser `NULL`. |

**Devuelve:** `ESP_OK` si se realiza correctamente; `ESP_ERR_INVALID_ARG` si `config` es `NULL`; el último código de error de I²C si ninguna dirección reconoció (ACK).

---

#### `io_tca9554_set_configuration()`

```c
esp_err_t io_tca9554_set_configuration(uint8_t val);
```

Escribe `val` en el registro de configuración (`0x03`). Cada bit establece la dirección de forma independiente: `1` = entrada, `0` = salida. La dirección inicial ya se aplica en `io_tca9554_configure()` mediante `config->direction_mask`; llame a esta función solo si la dirección debe cambiar en tiempo de ejecución.

**Devuelve:** `ESP_OK` si se realiza correctamente; `ESP_ERR_INVALID_STATE` si no está inicializado; error de I²C en caso contrario.

---

#### `io_tca9554_write_output_pins()`

```c
esp_err_t io_tca9554_write_output_pins(uint8_t pin_val);
```

Escribe `pin_val` en el registro del puerto de salida (`0x01`). Solo afecta a los pines configurados como salidas; los pines configurados como entradas ignoran este valor.

**Devuelve:** `ESP_OK` si se realiza correctamente; `ESP_ERR_INVALID_STATE` si no está inicializado; error de I²C en caso contrario.

---

#### `io_tca9554_read_output_pins()`

```c
esp_err_t io_tca9554_read_output_pins(uint8_t *pin_val);
```

Lee de nuevo el **registro de cerradura de salida** (`0x01`): el valor escrito por última vez, no el estado real del pin. Útil para secuencias de lectura-modificación-escritura sin necesidad de un registro de sombra externo.

**Devuelve:** `ESP_OK` si tiene éxito; `ESP_ERR_INVALID_STATE` si no está inicializado o si `pin_val` es `NULL`; error de I²C en caso contrario.

---

#### `io_tca9554_read_input_pins()`

```c
esp_err_t io_tca9554_read_input_pins(uint8_t *pin_val);
```

Lee el **registro de puerto de entrada** (`0x00`), que refleja el nivel lógico real de cada pin con independencia del ajuste de dirección. En los pins configurados como salida devuelve el estado aplicado; en los pins configurados como entrada lee el nivel de la señal externa.

**Devuelve:** `ESP_OK` si tiene éxito; `ESP_ERR_INVALID_STATE` si no está inicializado o si `pin_val` es `NULL`; error de I²C en caso contrario.

---

#### `io_tca9554_set_polarity_inversion()`

```c
esp_err_t io_tca9554_set_polarity_inversion(uint8_t val);
```

Escribe `val` en el registro de inversión de polaridad (`0x02`). Por bit: `1` = el pin de entrada correspondiente se informa como invertido a través de `io_tca9554_read_input_pins()`. No afecta a los pines de salida ni al registro de salida.

**Devuelve:** `ESP_OK` si se produce con éxito; `ESP_ERR_INVALID_STATE` si no está inicializado; error de I²C en caso contrario.

---

#### `io_tca9554_deinit()`

```c
void io_tca9554_deinit(void);
```

Borra la dirección interna y el indicador de inicialización. No escribe en el hardware. Después de esta llamada, todas las funciones de la API devolverán `ESP_ERR_INVALID_STATE` hasta que se vuelva a llamar a `io_tca9554_configure()`.

---

## Flujo de inicialización

### Inicialización de CH422G

```mermaid
sequenceDiagram
    participant BSP as board_init.c (BSP)
    participant Driver as io_ch422g.c
    participant I2C as Controlador I²C de ESP-IDF

    BSP->>Driver: io_ch422g_configure(&cfg)
    Driver->>Driver: comprobar _is_initialized → false
    Driver->>Driver: almacenar _i2c_port
    Driver->>I2C: i2c_master_write_to_device(0x24, [0x01], 50 ms)
    note over I2C: Registro del sistema: modo de salida push-pull
    I2C-->>Driver: ESP_OK
    Driver->>Driver: _is_initialized = true
    Driver->>Driver: io_ch422g_write_output_pins(cfg.initial_output)
    Driver->>I2C: i2c_master_write_to_device(0x38, [initial_output], 50 ms)
    note over I2C: Registro de salida: estado inicial del pin
    I2C-->>Driver: ESP_OK
    Driver-->>BSP: ESP_OK
```

### Inicialización de TCA9554 (con detección de direcciones)

```mermaid
sequenceDiagram
    participant BSP as board_init.c (BSP)
    participant Driver as io_tca9554.c
    participant I2C as controlador I²C de ESP-IDF

    BSP->>Driver: io_tca9554_configure(&cfg)
    Driver->>Driver: comprobar _is_initialized → false
    Driver->>Driver: copiar config en _config estático con memcpy

    loop Para cada dirección candidata mientras addr != 0
        Driver->>I2C: i2c_master_write_to_device(addr, [0x03, direction_mask], 50 ms)
        alt ACK recibido (dispositivo encontrado)
            I2C-->>Driver: ESP_OK
            Driver->>Driver: guardar _i2c_addr, dejar de sondear
        else NACK (ningún dispositivo en esta dirección)
            I2C-->>Driver: error de I²C
            Driver->>Driver: borrar _i2c_addr, probar con la siguiente
        end
    end

    alt Ninguna dirección respondió
        Driver-->>BSP: último error de I²C
    else Dispositivo encontrado en _i2c_addr
        Driver->>I2C: i2c_master_write_to_device(_i2c_addr, [0x01, initial_output], 50 ms)
        note over I2C: Registro de salida: estado inicial del pin
        I2C-->>Driver: ESP_OK
        Driver->>Driver: _is_initialized = true
        Driver-->>BSP: ESP_OK
    end
```

---

## Modelos de comunicación I²C

Los dos controladores utilizan patrones de transacciones I²C fundamentalmente distintos, que reflejan las diferentes arquitecturas de los chips:

```mermaid
graph LR
    subgraph CH422G_model["CH422G - modelo de doble dirección fija"]
        direction TB
        ch_sys["Write to addr 0x24\n→ mode_byte only"]
        ch_out["Write to addr 0x38\n→ output_byte only"]
    end

    subgraph TCA9554_model["TCA9554 - modelo de desplazamiento de registro"]
        direction TB
        tca_wr["Write to addr A\n→ reg_byte + data_byte"]
        tca_rd["Read from addr A\n→ write reg_byte\n   read data_byte"]
    end
```

| Aspecto | CH422G | TCA9554 |
|---|---|---|
| Direcciones I²C utilizadas | Dos (`0x24`, `0x38`) | Una (detectada a partir de una lista de candidatas) |
| Selección de registro | Codificada en la dirección de destino | Primer byte de cada transacción |
| Capacidad de lectura | Ninguna | Puerto de entrada y latch de salida |
| Control de dirección | Solo salida, fijo | Por bit mediante el registro de configuración |
| Tipo de transacción I²C | Solo `write_to_device` | `write_to_device` + `write_read_device` |

---

## Flujo de datos: escritura de un pin en tiempo de ejecución

Una vez inicializado, una escritura en un pin desde la capa BSP sigue una ruta síncrona mínima, sin cambios de tarea ni colas:

```mermaid
flowchart LR
    BSP["BSP caller\ne.g. bsp_accessFs()"] -->|"io_ch422g_write_output_pins(val)"| CHK{"_is_initialized?"}
    CHK -->|No| ERR["return\nESP_ERR_INVALID_STATE"]
    CHK -->|Sí| I2C_TX["i2c_master_write_to_device()\n50 ms timeout"]
    I2C_TX --> PHY["Physical I²C bus\n(shared with touch, display)"]
    PHY --> IC["CI expander"]
    IC --> PIN["El pin GPIO cambia de estado"]
```

El tiempo de espera de 50 ms es corto de forma intencionada. Si el bus I²C está bloqueado o el dispositivo está ausente, la llamada devuelve un error sin bloquear la tarea de LVGL.

---

## Matriz de placa × expander

| Placa | Expander | Señales encaminadas a través del expander |
|---|---|---|
| `esp32s3_8048_touch_lcd_7` | CH422G | SD_CS (EXIO3 activo en bajo), reinicio de la pantalla táctil (EXIO2), reinicio de la LCD (EXIO1), EXIO5 mantenido a nivel alto |
| `esp32s3_hmi43v3` | TCA9554 | Habilitación de la retroiluminación, reinicio de la pantalla táctil |

Las placas que no aparecen en la lista gestionan todas las señales necesarias mediante GPIO directos del ESP32 y no enlazan estos controladores.

---

## Patrón de uso (perspectiva del BSP)

Lo siguiente muestra la secuencia canónica para integrar un expander de E/S en el `board_init.c` de una placa:

```c
// 1. Initialize the shared I²C bus first (see bus_drivers module)
ret = bus_i2c_init(&i2c_bus_config);
if (ret != ESP_OK) { return ret; }

// 2. Configure the expander (CH422G example)
io_ch422g_config_t ch422g_cfg = {
    .i2c_port       = I2C_PORT_IDX,
    .i2c_clk_speed  = I2C_FREQ_HZ,
    .initial_output = CH422G_INITIAL_OUTPUT,  // board-specific constant
};
ret = io_ch422g_configure(&ch422g_cfg);
if (ret != ESP_OK) {
    esp3d_log_e("CH422G IO expander initialization failed: %d", ret);
    return ret;
}

// 3. Initialize display and touch drivers that depend on expander pins
ret = init_lvgl();
// ...
```

**Restricción de ordenación:** El amplificador de E/S debe configurarse antes que cualquier controlador que dependa de un pin que este controla. En `esp32s3_hmi43v3`, el TCA9554 debe inicializarse antes que el controlador de pantalla y el controlador táctil, ya que ambos dependen de señales controladas por el amplificador (retroiluminación, reinicio táctil).

---

## Notas de diseño

### ¿Por qué singletons estáticos?

Ambos controladores almacenan todo el estado en variables estáticas de ámbito de archivo (`_is_initialized`, `_i2c_port`, `_config`, `_i2c_addr`). En un ESP32 con memoria limitada y un heap fragmentado, evitar `malloc()` en las rutas de inicialización de los controladores elimina una clase de fallos de asignación a costa de flexibilidad. El propio hardware es un singleton: hay como máximo un CH422G y un TCA9554 por placa. Consulte [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) para conocer las restricciones generales de heap que motivan este patrón en toda la base de código.

### ¿Por qué no hay compatibilidad con interrupciones?

El TCA9554 tiene una salida `INT` que pasa a nivel bajo cuando cambia cualquier pin de entrada; el CH422G no tiene ninguna salida de interrupción. Las lecturas guiadas por interrupción no están conectadas actualmente porque:
- Las placas que utilizan estos amplificadores no conectan la línea `INT` a un GPIO del ESP32.
- Las señales encaminadas a través de los amplificadores (retroiluminación, reinicio, SD CS) son solo de escritura o se consultan con poca frecuencia, de modo que una comprobación periódica es suficiente.

Si en el futuro se añade la lectura de entradas guiada por interrupciones, `io_tca9554_read_input_pins()` ya está disponible y puede llamarse desde una tarea diferida activada por una ISR de GPIO; la transacción I²C en sí no debe ejecutarse dentro de la ISR.

### Tiempo de espera de I²C y seguridad de LVGL

El tiempo de espera de 50 ms (`I2C_TIMEOUT_MS`) evita que el contexto que llama se bloquee indefinidamente si el amplificador no responde. Dado que `board_init()` se ejecuta antes de que se inicie la tarea de LVGL y las escrituras en tiempo de ejecución (p. ej., `bsp_accessFs`) pueden activarse desde cualquier contexto, un tiempo de espera acotado es fundamental. 50 ms está muy por encima del tiempo de una transacción I²C en el peor de los casos a 100–400 kHz, pero es lo bastante corto como para no afectar a la capacidad de respuesta de la interfaz, que requiere que los callbacks de volcado se completen con creces dentro de un periodo de fotograma (~16 ms a 60 Hz).

---

## Módulos relacionados

| Módulo | Relación |
|---|---|
| [bsp.md](bsp.md) | Capa BSP que instancia y configura los amplificadores de E/S durante `board_init()` |
| [bus_drivers.md](bus_drivers.md) | Proporciona el bus I²C compartido (`bus_i2c`) del que dependen ambos controladores de amplificador; debe inicializarse antes de cualquier llamada al amplificador |
| [bsp_touch_controllers.md](bsp_touch_controllers.md) | Los controladores táctiles (FT5x06, GT911) comparten el mismo bus I²C y pueden depender de líneas de reinicio controladas por el amplificador |
| [bsp_display_drivers_i80.md](bsp_display_drivers_i80.md) | Los controladores de pantalla I80 pueden requerir líneas de reinicio/retroiluminación controladas por el amplificador antes de inicializar el panel |
