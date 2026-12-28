---
title: "BSP IO Expanders"
---

# BSP IO Expanders

## Introducción

El módulo `bsp_io_expanders` proporciona controladores ligeros y agnósticos respecto a la placa de expandidores de IO I2C, utilizados dentro de la capa de abstracción de hardware (HAL). Actualmente cubre dos chips — **CH422G** y **TCA9554** —, que amplían ambos el número de líneas GPIO disponibles sobre el bus I2C. Estos controladores se comparten en todas las variantes de placa admitidas y se encuentran en `hardware/common/drivers/`.

Los expandidores de IO se utilizan siempre que el ESP32 o el ESP32-S3 no dispone de suficientes pines GPIO nativos para controlar señales de retroiluminación de la pantalla, líneas de reinicio, pines de habilitación u otras señales de control a nivel de placa. El código BSP específico de cada placa en [`bsp_bsp_board_initialization`](bsp_bsp_board_initialization.md) instancia y configura estos controladores durante el arranque; se sitúan por encima del bus I2C proporcionado por [`bsp_bus_drivers`](bsp_bus_drivers.md).

---

## Descripción general de la arquitectura

```mermaid
graph TD
    subgraph HAL["Capa de abstracción de hardware"]
        subgraph BSP["Paquete de soporte de placa"]
            BOARD_INIT["bsp_board_initialization\n(board_init)"]
        end

        subgraph IO_EXP["bsp_io_expanders (este módulo)"]
            CH422G["Controlador CH422G\nio_ch422g.c\nio_ch422g_config.h"]
            TCA9554["Controlador TCA9554\nio_tca9554.c\nio_tca9554_config.h"]
        end

        subgraph BUS["bsp_bus_drivers"]
            I2C["bus_i2c\n(controlador i2c de ESP-IDF)"]
        end
    end

    BOARD_INIT -->|"io_ch422g_configure()"| CH422G
    BOARD_INIT -->|"io_tca9554_configure()"| TCA9554
    CH422G -->|"i2c_master_write_to_device()"| I2C
    TCA9554 -->|"i2c_master_write_to_device()\ni2c_master_write_read_device()"| I2C
    I2C -->|"Transacciones del bus I2C"| HW["Chips expandidores de E/S físicos"]
```

Ambos controladores siguen el mismo patrón de ciclo de vida:

1. El BSP llama a `*_configure()` una vez durante `board_init`.
2. El BSP (o el código de inicialización de pantalla/táctil) llama a las funciones de escritura/lectura según sea necesario en tiempo de ejecución.
3. `*_deinit()` marca el controlador como no inicializado; el bus I2C en sí se gestiona por separado mediante [`bsp_bus_drivers`](bsp_bus_drivers.md).

---

## Descripciones de los componentes

### Controlador CH422G

**Archivos:**
- `hardware/common/drivers/io_ch422g/io_ch422g.c`
- `hardware/common/drivers/io_ch422g/io_ch422g_config.h`

El CH422G es un expansor de E/S puramente **de solo salida** (EXIO0–EXIO7, push-pull) con un modelo de direccionamiento I2C poco convencional: en lugar de una única dirección de dispositivo combinada con un byte de selección de registro, el chip expone cada registro como una **dirección de bus I2C distinta y fija**. Esto significa:

| Registro | Dirección I2C fija | Propósito |
|---|---|---|
| Sistema/Modo | `0x24` | Configura EXIO0-7 en modo de salida push-pull (escribir `0x01`) |
| Datos de salida | `0x38` | Establece EXIO0-7 en alto/bajo (un byte, un bit por pin) |

El controlador mantiene un estado de singleton (`_is_initialized`, `_i2c_port`) para poder llamarse desde cualquier punto del BSP sin pasar un handle.

#### Estructura de configuración — `io_ch422g_config_t`

| Campo | Tipo | Descripción |
|---|---|---|
| `i2c_port` | `i2c_port_t` | Puerto I2C de ESP-IDF (`I2C_NUM_0` o `I2C_NUM_1`) |
| `i2c_clk_speed` | `int` | Frecuencia de reloj I2C en Hz |
| `initial_output` | `uint8_t` | Máscara de bits escrita en EXIO0-7 durante la inicialización |

#### API pública

| Función | Devuelve | Descripción |
|---|---|---|
| `io_ch422g_configure(const io_ch422g_config_t *config)` | `esp_err_t` | Coloca el chip en modo de salida y escribe el valor de salida inicial. Debe llamarse una vez antes de cualquier escritura. |
| `io_ch422g_write_output_pins(uint8_t pin_val)` | `esp_err_t` | Escribe los 8 bits de salida simultáneamente. |
| `io_ch422g_deinit(void)` | `void` | Restablece el indicador de inicialización; no toca el bus I2C. |

> **Nota:** Las direcciones I2C `0x24` y `0x38` son constantes fijas dentro del controlador: las define el chip, no la política de la placa. Solo `initial_output` y los ajustes del puerto provienen del BSP de la placa.

---

### Controlador TCA9554

**Archivos:**
- `hardware/common/drivers/io_tca9554/io_tca9554.c`
- `hardware/common/drivers/io_tca9554/io_tca9554_config.h`

El TCA9554 es un expansor de E/S **bidireccional de 8 bits** con funciones completas que utiliza un modelo I2C convencional: una única dirección de dispositivo con un byte de desplazamiento de registro. Admite control de dirección por pin, inversión de polaridad y operaciones de lectura y escritura.

#### Mapa de registros

| Registro | Desplazamiento | Descripción |
|---|---|---|
| Puerto de entrada | `0x00` | Lee el nivel lógico real de cada pin (independientemente de la dirección) |
| Puerto de salida | `0x01` | Establece el latch de salida para los pins configurados como salida |
| Inversión de polaridad | `0x02` | Invierte la polaridad observada en las lecturas de entrada (1 = invertido por bit) |
| Configuración | `0x03` | Dirección del pin: 1 = entrada, 0 = salida |

Dado que la dirección I2C del chip se fija mediante pines de dirección por hardware (A0, A1, A2), el controlador admite **detección automática de direcciones**: el BSP de la placa proporciona hasta tres direcciones candidatas en `i2c_addr[]`; el controlador sondea cada una en el momento de la configuración y utiliza la primera que responde correctamente.

#### Estructura de configuración — `io_tca9554_config_t`

| Campo | Tipo | Descripción |
|---|---|---|
| `i2c_addr[3]` | `uint8_t[]` | Direcciones I2C candidatas, terminadas en cero |
| `i2c_port` | `i2c_port_t` | Puerto I2C de ESP-IDF |
| `i2c_clk_speed` | `int` | Frecuencia de reloj I2C en Hz |
| `direction_mask` | `uint8_t` | Dirección por bit (1 = entrada, 0 = salida) |
| `initial_output` | `uint8_t` | Valor inicial del latch de salida escrito al configurar |

#### API pública

| Función | Devuelve | Descripción |
|---|---|---|
| `io_tca9554_configure(const io_tca9554_config_t *config)` | `esp_err_t` | Sondea las direcciones candidatas, establece la dirección y escribe la salida inicial. |
| `io_tca9554_deinit(void)` | `void` | Restablece los indicadores de estado; no toca el bus I2C. |
| `io_tca9554_set_configuration(uint8_t val)` | `esp_err_t` | Actualiza el registro de dirección en tiempo de ejecución (1=entrada, 0=salida por bit). |
| `io_tca9554_write_output_pins(uint8_t pin_val)` | `esp_err_t` | Escribe los 8 bits de salida simultáneamente mediante el registro de puerto de salida. |
| `io_tca9554_read_output_pins(uint8_t *pin_val)` | `esp_err_t` | Vuelve a leer el registro del latch de salida (no el nivel real del pin). |
| `io_tca9554_read_input_pins(uint8_t *pin_val)` | `esp_err_t` | Lee el nivel lógico real de los 8 pins mediante el registro de puerto de entrada. |
| `io_tca9554_set_polarity_inversion(uint8_t val)` | `esp_err_t` | Establece el registro de inversión de polaridad (1 = invertir por bit). |

---

## Comparación de controladores

| Característica | CH422G | TCA9554 |
|---|---|---|
| Número de pines | 8 (EXIO0-7) | 8 (P0-P7) |
| Dirección | Solo salida | Configurable por bit |
| Esquema de direcciones I2C | Dos direcciones de bus fijas y separadas por registro | Una única dirección de dispositivo + byte de desplazamiento de registro |
| Sondeo de direcciones | No es necesario (fijo en el chip) | Sí — se escanean hasta 3 direcciones candidatas |
| Lectura de entrada | No | Sí (`io_tca9554_read_input_pins`) |
| Relectura del latch de salida | No | Sí (`io_tca9554_read_output_pins`) |
| Inversión de polaridad | No | Sí (`io_tca9554_set_polarity_inversion`) |
| Cambio de dirección en tiempo de ejecución | No | Sí (`io_tca9554_set_configuration`) |
| Protección de tiempo de espera I2C | 50 ms | 50 ms |

---

## Flujo de datos

### Secuencia de inicialización

```mermaid
sequenceDiagram
    participant BSP as board_init (BSP)
    participant DRV as Controlador de IO Expander
    participant I2C as ESP-IDF I2C
    participant CHIP as Chip físico

    BSP->>DRV: *_configure(&config)
    DRV->>I2C: Escribir en el registro de modo/dirección
    I2C->>CHIP: Transacción I2C
    CHIP-->>I2C: ACK
    I2C-->>DRV: ESP_OK
    DRV->>I2C: Escribir en el registro de salida inicial
    I2C->>CHIP: Transacción I2C
    CHIP-->>I2C: ACK
    I2C-->>DRV: ESP_OK
    DRV-->>BSP: ESP_OK (_is_initialized = true)
```

### Escritura en tiempo de ejecución (ambos controladores)

```mermaid
sequenceDiagram
    participant BSP as Llamador (BSP / Inicialización de pantalla)
    participant DRV as Controlador de expander de E/S
    participant I2C as ESP-IDF I2C
    participant CHIP as Chip físico

    BSP->>DRV: *_write_output_pins(val)
    DRV->>DRV: Guardia: comprobación de _is_initialized
    DRV->>I2C: i2c_master_write_to_device(port, addr, &val, 1, timeout)
    I2C->>CHIP: Transacción de escritura I2C
    CHIP-->>I2C: ACK
    I2C-->>DRV: ESP_OK
    DRV-->>BSP: ESP_OK
```

### Lectura en tiempo de ejecución (solo TCA9554)

```mermaid
sequenceDiagram
    participant BSP as Llamante (BSP)
    participant DRV as Driver TCA9554
    participant I2C as ESP-IDF I2C
    participant CHIP as Chip TCA9554

    BSP->>DRV: io_tca9554_read_input_pins(&pin_val)
    DRV->>DRV: Protección: _is_initialized + pin_val != NULL
    DRV->>I2C: i2c_master_write_read_device(port, addr, &reg, 1, &data, 1, timeout)
    I2C->>CHIP: Escribir el byte de dirección de registro (0x00)
    CHIP-->>I2C: Byte de datos (estados de los pines) + ACK
    I2C-->>DRV: 1 byte en datos
    DRV-->>BSP: ESP_OK + *pin_val rellenado
```

---

## Flujo de detección de la dirección del TCA9554

```mermaid
flowchart TD
    A["io_tca9554_configure() llamado"] --> B["Copiar la configuración en _config estático"]
    B --> C["i = 0, probe_ret = ESP_FAIL"]
    C --> D{"¿i2c_addr[i] != 0\nY i < 3?"}
    D -->|No| E["No se encontró ningún dispositivo"]
    E --> F["Devolver probe_ret\n(ESP_ERR_*)"]
    D -->|Sí| G["Establecer _i2c_addr = i2c_addr[i]"]
    G --> H["Escribir CONFIGURATION_REG\ncon direction_mask"]
    H --> I{"¿ESP_OK?"}
    I -->|No| J["_i2c_addr = 0, i++"]
    J --> D
    I -->|Sí| K["Dispositivo confirmado en la dirección"]
    K --> L["Escriba OUTPUT_PORT_REG\ncon initial_output"]
    L --> M["_is_initialized = true"]
    M --> N["Devuelva ESP_OK"]
```

---

## Notas de implementación

### Patrón singleton
Ambos controladores usan estado estático a nivel de módulo (`_is_initialized`, `_i2c_port`/`_config`, `_i2c_addr`). Esto significa que solo puede haber una instancia activa de cada tipo de chip por compilación. Es una decisión de diseño deliberada para evitar la asignación en el heap en el ESP32, que tiene memoria limitada — consulte las restricciones de memoria de `CLAUDE.md`.

### Tiempo de espera de I2C
Ambos controladores fijan de forma fija un tiempo de espera de I2C de 50 ms (`I2C_TIMEOUT_MS 50`). Es deliberadamente corto para evitar bloquear la tarea de LVGL que se ejecuta en el Core 1. El comentario en los archivos fuente lo indica explícitamente: *"keep short to avoid blocking LVGL polling"*. Consulte [`bsp_bus_drivers`](bsp_bus_drivers.md) para la inicialización del bus I2C.

### Propagación de errores
Todas las funciones públicas devuelven `esp_err_t`. En cada función de escritura/lectura hay comprobaciones que evitan el uso antes de la inicialización: devuelven `ESP_ERR_INVALID_STATE` de inmediato si el controlador no se ha configurado. Los fallos durante la configuración se registran con `esp3d_log_e()` y se propagan de vuelta a `board_init`.

### Particularidad de direccionamiento del CH422G
El CH422G no tiene byte de dirección de registro en su protocolo I2C. Cada registro es una dirección de dispositivo I2C distinta en el bus. Al escribir en el chip, solo se envía **un único byte de datos** (sin un byte de dirección de registro previo). Esto es lo contrario del patrón convencional que usan el TCA9554 y la mayoría de los demás periféricos I2C.

---

## Dependencias

```mermaid
graph TD
    IO_EXP["bsp_io_expanders"] --> BUS["bsp_bus_drivers\n(bus_i2c)"]
    IO_EXP --> LOG["esp3d_log\n(macros de registro)"]
    IO_EXP --> ESPIDF["ESP-IDF\ndriver/i2c.h"]
    BOARD["bsp_bsp_board_initialization"] --> IO_EXP
```

| Dependencia | Función |
|---|---|
| [`bsp_bus_drivers`](bsp_bus_drivers.md) | Proporciona el `i2c_port_t` inicializado que se usa en todas las transacciones. El bus I2C **debe** inicializarse antes de llamar a cualquier función `*_configure()`. |
| `esp3d_log` | Registro de diagnóstico mediante las macros `esp3d_log()` y `esp3d_log_e()` |
| ESP-IDF `driver/i2c.h` | `i2c_master_write_to_device`, `i2c_master_write_read_device` |

Los controladores **no** inicializan el bus I2C por sí mismos. El BSP es el responsable de llamar a la inicialización del bus I2C antes de llamar a `io_ch422g_configure()` o `io_tca9554_configure()`.

---

## Módulos relacionados

| Módulo | Relación |
|---|---|
| [`bsp_bus_drivers`](bsp_bus_drivers.md) | Proporciona el bus I2C subyacente compartido por los expansores de IO, los controladores táctiles y otros periféricos |
| [`bsp_bsp_board_initialization`](bsp_bsp_board_initialization.md) | Llama a `*_configure()` al arrancar; gestiona el ciclo de vida de las instancias de expansores de IO |
| [`bsp_touch_controllers`](bsp_touch_controllers.md) | Los controladores táctiles (FT5x06, GT911) comparten el mismo bus I2C que los expansores de IO |
| [`bsp`](bsp.md) | Módulo BSP principal que agrupa todos los controladores de hardware en la HAL |
