---
title: "Controladores de bus"
---

# Controladores de bus

## Introducción

El módulo **bus_drivers** proporciona abstracciones de bus de comunicación compartidas y reutilizables para la Capa de Abstracción de Hardware (HAL). Implementa dos tipos de bus complementarios que forman la base física de comunicación de todos los controladores periféricos de la placa:

- **`bus_i2c`** — controlador maestro I2C por hardware de ESP-IDF con inicialización segura multi-cliente (evita la doble instalación cuando varios periféricos comparten el mismo puerto I2C).
- **`bus_sw_spi`** — bus SPI por software (bit-banging) para controladores táctiles que no pueden compartir el periférico SPI por hardware de la pantalla.

Este módulo se sitúa en el nivel más bajo de la pila del HAL. Los controladores periféricos de nivel superior —controladores táctiles, expandidores de E/S— llaman a este módulo en lugar de llamar directamente a las API de bus de ESP-IDF. Esto garantiza una única ruta de inicialización segura incluso cuando varios controladores están conectados al mismo bus físico.

---

## Arquitectura

```mermaid
graph TD
    subgraph HAL["Capa de abstracción de hardware"]
        subgraph bus_drivers["bus_drivers (este módulo)"]
            I2C["bus_i2c\nhardware/common/drivers/bus_i2c/"]
            SWSPI["bus_sw_spi\nhardware/common/drivers/bus_sw_spi/"]
        end

        subgraph touch["Controladores táctiles"]
            FT5["touch_ft5x06 (I2C)"]
            FT6["touch_ft6336u (I2C)"]
            GT9["touch_gt911 (I2C)"]
            XPT["touch_xpt2046 (SW SPI)"]
        end

        subgraph ioexp["Expandidores de E/S"]
            TCA["io_tca9554 (I2C)"]
            CH4["io_ch422g (I2C)"]
        end
    end

    subgraph ESP_IDF["Controladores de ESP-IDF"]
        HW_I2C["i2c_driver_install()\ni2c_param_config()\ni2c_driver_delete()"]
        HW_GPIO["GPIO bit-bang\n(cs/clk/mosi/miso)"]
    end

    subgraph BSP["Paquete de soporte de placa"]
        BOARD["board_init.c\n(BSP por placa)"]
    end

    FT5 --> I2C
    FT6 --> I2C
    GT9 --> I2C
    TCA --> I2C
    CH4 --> I2C
    XPT --> SWSPI

    I2C --> HW_I2C
    SWSPI --> HW_GPIO

    BOARD --> touch
    BOARD --> ioexp

    style bus_drivers fill:#2a4a6b,color:#fff,stroke:#4a8abf
    style touch fill:#1a3a2a,color:#fff,stroke:#3a7a5a
    style ioexp fill:#3a2a1a,color:#fff,stroke:#7a5a3a
    style ESP_IDF fill:#1a1a3a,color:#fff,stroke:#4a4abf
    style BSP fill:#2a1a3a,color:#fff,stroke:#7a4abf
```

## Componentes

### `bus_i2c` — Controlador de bus I2C por hardware

**Fuente:** `hardware/common/drivers/bus_i2c/bus_i2c.c`  
**Cabecera:** `hardware/common/drivers/bus_i2c/bus_i2c.h`

Envuelve el controlador maestro I2C de ESP-IDF con una **protección de inicialización segura para múltiples clientes**. Esta protección es crítica en placas donde dos controladores de periféricos no relacionados (por ejemplo, un amplificador de E/S TCA9554 y un controlador táctil GT911) apuntan al mismo puerto I2C. Sin la protección, la segunda llamada a `i2c_driver_install()` puede devolver `ESP_FAIL` en lugar del `ESP_ERR_INVALID_STATE` esperado, lo que provoca que se detenga la secuencia de inicialización de la placa.

#### Diseño — Deduplicación de puerto compartido

```c
// Module-level tracking array — one entry per I2C port
static bool s_installed[I2C_NUM_MAX] = {false};
```

El array estático `s_installed[]` controla qué puertos I2C ya se han inicializado. En cualquier llamada posterior a `bus_i2c_init()` para un puerto ya instalado, la función devuelve `ESP_OK` de inmediato sin tocar el controlador. La primera placa que lo requería fue `esp32s3_hmi43v3`, donde el expander TCA9554 y el controlador táctil GT911 comparten el puerto I2C 0.

#### API

| Función | Firma | Descripción |
|---|---|---|
| `bus_i2c_init` | `esp_err_t bus_i2c_init(i2c_port_t port, gpio_num_t sda_pin, gpio_num_t scl_pin, int clk_speed)` | Instala el controlador maestro I2C en `port`. Es idempotente: devuelve `ESP_OK` de inmediato si ya está instalado. Activa las resistencias de pull-up internas de SDA/SCL. |
| `bus_i2c_deinit` | `esp_err_t bus_i2c_deinit(i2c_port_t port)` | Desinstala el controlador I2C y borra el flag de seguimiento, permitiendo que `bus_i2c_init()` lo vuelva a instalar si es necesario. |

#### Flujo de inicialización

```mermaid
flowchart TD
    A["Peripheral driver calls\nbus_i2c_init(port, sda, scl, speed)"] --> B{s_installed\nport already set?}
    B -- Sí --> C["Return ESP_OK immediately\n(no-op - driver already running)"]
    B -- No --> D["i2c_param_config()\nset mode, pins, pull-ups, speed"]
    D --> E["i2c_driver_install()\ninstall master driver"]
    E --> F{ret == ESP_OK or\nESP_ERR_INVALID_STATE?}
    F -- "No (error real)" --> G["Return error code\nto caller"]
    F -- Sí --> H["s_installed[port] = true"]
    H --> I["Devolver ESP_OK"]

    style C fill:#1a3a1a,color:#fff
    style G fill:#3a1a1a,color:#fff
    style I fill:#1a3a1a,color:#fff
```

---

### `bus_sw_spi` — Controlador de bus SPI por software (Bit-Banged)

**Fuente:** `hardware/common/drivers/bus_sw_spi/bus_sw_spi.h`

Proporciona una implementación SPI por software sobre pines GPIO convencionales. Se utiliza exclusivamente para **controladores táctiles resistivos** (XPT2046) en placas donde el CI táctil no puede compartir el bus SPI por hardware del panel de pantalla (p. ej., `esp32_2432s028r`, `esp32_3248s035r`).

#### Estructura de configuración

```c
typedef struct {
    int8_t cs_pin;    // Chip-select (active-low)
    int8_t clk_pin;   // SPI clock (SCK)
    int8_t mosi_pin;  // Master-out, slave-in (MOSI)
    int8_t miso_pin;  // Master-in, slave-out (MISO)
} bus_sw_spi_config_t;
```

#### API

| Función | Firma | Descripción |
|---|---|---|
| `bus_sw_spi_init` | `esp_err_t bus_sw_spi_init(const bus_sw_spi_config_t *config)` | Configura los pines GPIO para SPI bit-banged. Debe llamarse una vez antes de cualquier lectura. |
| `bus_sw_spi_read_reg16` | `uint16_t bus_sw_spi_read_reg16(uint8_t reg)` | Activa CS, saca por reloj el byte de registro/comando, introduce por reloj una respuesta de 16 bits y después desactiva CS. Devuelve el valor de 16 bits leído. |

#### Temporización de las transacciones SPI

```mermaid
sequenceDiagram
    participant Driver as Controlador táctil<br/>(xpt2046)
    participant SWSPI as bus_sw_spi
    participant GPIO as Pines GPIO del ESP32

    Driver->>SWSPI: bus_sw_spi_read_reg16(0x90)
    SWSPI->>GPIO: CS → LOW
    loop 8 ciclos de reloj (byte de comando)
        SWSPI->>GPIO: Conmutación de CLK + bit MOSI
    end
    loop 16 ciclos de reloj (palabra de respuesta)
        SWSPI->>GPIO: Conmutación de CLK
        GPIO-->>SWSPI: Muestreo de MISO
    end
    SWSPI->>GPIO: CS → HIGH
    SWSPI-->>Driver: uint16_t result
```

---

## Integración con el BSP

El módulo bus_drivers es transparente para el código de inicialización de la placa. El `board_init.c` de cada BSP inicializa los controladores periféricos directamente (controladores táctiles, expansores de E/S), y esos controladores llaman internamente a `bus_i2c` o `bus_sw_spi`.

```mermaid
graph LR
    subgraph Board["board_init.c (por placa)"]
        BI["board_init()"]
        IT["init_touch_controller()"]
    end

    subgraph Peripherals["Controladores periféricos"]
        GT["touch_gt911_init()"]
        TCA["io_tca9554_init()"]
        XPT["touch_xpt2046_init()"]
    end

    subgraph Buses["bus_drivers"]
        I2C["bus_i2c_init()"]
        SWS["bus_sw_spi_init()"]
    end

    BI --> IT
    BI --> TCA
    IT --> GT
    IT --> XPT

    GT  -->|"Puerto I2C 0"| I2C
    TCA -->|"Puerto I2C 0"| I2C
    XPT -->|"Pines GPIO"| SWS

    style Buses fill:#2a4a6b,color:#fff,stroke:#4a8abf
```

> **Nota:** Las llamadas a `bus_i2c_init()` desde `touch_gt911_init()` y desde `io_tca9554_init()` apuntan ambas al puerto 0 en placas como `esp32s3_hmi43v3`. La guarda de deduplicación garantiza que solo la primera llamada instala el controlador; la segunda no realiza ninguna acción.

---

## Selección de bus por periférico

| Periférico | Controlador | Bus | Placas |
|---|---|---|---|
| FocalTech FT5x06 | `touch_ft5x06` | `bus_i2c` | `esp32s3_4827s043c`, `esp32s3_8048_touch_lcd_7` |
| FocalTech FT6336U | `touch_ft6336u` | `bus_i2c` | `esp32s3_8048s043c`, `esp32s3_8048s050c`, `esp32s3_8048s070c` |
| Goodix GT911 | `touch_gt911` | `bus_i2c` | `esp32s3_bzm_tft35_gt911`, `esp32s3_hmi43v3` |
| XPT2046 | `touch_xpt2046` | `bus_sw_spi` | `esp32_2432s028r`, `esp32_3248s035r` |
| TI TCA9554 | `io_tca9554` | `bus_i2c` | `esp32s3_hmi43v3`, `esp32s3_zx3d50ce02s_usrc_4832` |
| CH422G | `io_ch422g` | `bus_i2c` | `esp32s3_8048_touch_lcd_7` y la serie 80xx relacionada |

---

## Restricciones de memoria y de tiempo de ejecución en ESP32

- **Solo estado estático:** El array `s_installed[]` es un array estático de tamaño definido en tiempo de compilación (`I2C_NUM_MAX` entradas, normalmente 2 en ESP32 y 1 en ESP32-S3). En este módulo no se produce ninguna asignación en el heap.
- **Sin tareas de FreeRTOS:** Ambos controladores son puramente síncronos. `bus_sw_spi_read_reg16()` es una rutina bloqueante de bit-bang por GPIO; no debe llamarse desde una ISR ni desde la tarea de LVGL durante un volcado de fotograma.
- **Separación entre núcleo 0 y núcleo 1:** La inicialización del bus se realiza desde el contexto de inicialización del BSP (núcleo 0). Después de la inicialización, los callbacks de lectura táctil (`touch_read_cb`) son invocados por LVGL en el núcleo 1. La función `bus_sw_spi_read_reg16()` no mantiene estado entre llamadas y es segura para este patrón de acceso siempre que solo haya un llamador activo a la vez (garantizado por el modelo de sondeo de LVGL).
- **Evitación de conflictos de SPI:** En placas con pantalla táctil resistiva (XPT2046), el panel de visualización utiliza el periférico SPI por hardware y `bus_sw_spi` funciona de forma independiente sobre pines GPIO dedicados, lo que elimina cualquier necesidad de arbitraje o bloqueo del bus.

---

## Dependencias y módulos relacionados

| Módulo | Relación | Documentación |
|---|---|---|
| `touch_controllers` | Consumidor principal de `bus_i2c` (FT5x06, FT6336U, GT911) y de `bus_sw_spi` (XPT2046) | [touch_controllers.md](touch_controllers.md) |
| `io_expanders` | Consumidor de `bus_i2c` (TCA9554, CH422G) | [io_expanders.md](io_expanders.md) |
| `bsp` / `board_init` | Orquesta la inicialización de los periféricos; bus_drivers se invoca de forma transitiva | [bsp_board_initialization.md](bsp_board_initialization.md) |

---

## Estructura de archivos

```
hardware/common/drivers/
├── bus_i2c/
│   ├── bus_i2c.h          # Public API: bus_i2c_init(), bus_i2c_deinit()
│   └── bus_i2c.c          # Implementation with s_installed[] dedup guard
└── bus_sw_spi/
    ├── bus_sw_spi.h        # Public API + bus_sw_spi_config_t struct
    └── bus_sw_spi.c        # Bit-bang GPIO implementation
```
