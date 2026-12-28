---
title: "Controladores de bus BSP"
---

# Controladores de bus BSP

## Descripción general

El módulo `bsp_bus_drivers` proporciona **abstracciones de bus de comunicación de bajo nivel** para la Capa de Abstracción de Hardware (HAL). Contiene exactamente dos controladores:

| Controlador | Protocolo | Propósito |
|--------|----------|---------|
| `bus_i2c` | I²C (hardware) | Bus maestro I²C compartido — sirve a varios periféricos simultáneamente (controladores táctiles, expandidores de E/S) |
| `bus_sw_spi` | SPI (bit-banging) | Bus SPI por software — para controladores táctiles que no pueden compartir el bus SPI por hardware de la pantalla |

Estos controladores son **componentes de infraestructura**, no API para el usuario final. Se sitúan por debajo de los controladores táctiles y los expandidores de E/S, y por encima de los controladores periféricos de ESP-IDF. Ningún código de aplicación los llama directamente — siempre son llamados por [bsp_touch_controllers](bsp_touch_controllers.md) y [bsp_io_expanders](bsp_io_expanders.md) durante [bsp_board_initialization](bsp_board_initialization.md).

---

## Arquitectura

### Posición en la Capa de Abstracción de Hardware

```mermaid
graph TD
    BSP["BSP - board_init.c\n(bsp_board_initialization)"]

    subgraph BUS["bsp_bus_drivers - Módulo actual"]
        I2C["bus_i2c\nMaestro I²C de hardware"]
        SWSPI["bus_sw_spi\nSPI por software"]
    end

    subgraph TOUCH["bsp_touch_controllers"]
        FT5["FT5x06 (I²C)"]
        FT6["FT6336U (I²C)"]
        GT9["GT911 (I²C)"]
        XPT["XPT2046 (SPI)"]
    end

    subgraph IOEXP["bsp_io_expanders"]
        TCA["TCA9554 (I²C)"]
        CH4["CH422G (I²C)"]
    end

    ESPIDF["ESP-IDF\ni2c_driver_install / GPIO"]

    BSP -->|"llama a bus_i2c_init()"| I2C
    BSP -->|"llama a bus_sw_spi_init()"| SWSPI

    I2C --> FT5
    I2C --> FT6
    I2C --> GT9
    I2C --> TCA
    I2C --> CH4

    SWSPI --> XPT

    I2C --> ESPIDF
    SWSPI --> ESPIDF

    style BUS fill:#e8f5e9,stroke:#388e3c
```

### Selección del bus por placa

El `board_init.c` de cada placa selecciona su bus en función de los periféricos instalados:

```mermaid
flowchart LR
    subgraph I2C_Boards["Placas de bus I²C"]
        B1["esp32s3_4827s043c\nGT911"]
        B2["esp32s3_8048_touch_lcd_7\nCH422G + GT911"]
        B3["esp32s3_8048s043c/050c/070c\nGT911"]
        B4["esp32s3_bzm_tft35_gt911\nGT911"]
        B5["esp32s3_hmi43v3\nFT5x06 + TCA9554"]
        B6["esp32s3_zx3d50ce02s_usrc_4832\nFT5x06"]
        B7["pibot_pendant_v1_0\nFT6336U"]
    end

    subgraph SWSPI_Boards["Placas SPI por software"]
        C1["esp32_2432s028r\nXPT2046"]
    end

    subgraph HWSPI_Boards["Placas SPI por hardware\n(sin bus_sw_spi)"]
        D1["esp32_3248s035r\nXPT2046 en el SPI de la pantalla"]
    end

    I2C_Boards --> BUS_I2C["bus_i2c"]
    SWSPI_Boards --> BUS_SWSPI["bus_sw_spi"]
    HWSPI_Boards --> ESP_SPI["ESP-IDF spi_bus_add_device\n(directo - sin envoltura de bus)"]
```

> **Nota sobre `esp32_3248s035r`**: En esta placa, el controlador táctil XPT2046 está conectado directamente al bus SPI por hardware de la pantalla mediante `spi_bus_add_device()`. **No** utiliza `bus_sw_spi`. El controlador `bus_sw_spi` solo es necesario cuando el controlador táctil funciona en un bus SPI completamente separado y dedicado (como en `esp32_2432s028r`).

---

## Componentes

### 1. Controlador de bus I²C (`bus_i2c`)

**Archivos**: `hardware/common/drivers/bus_i2c/bus_i2c.c` / `bus_i2c.h`

#### Propósito

Proporciona un *wrapper* de **bus maestro I²C idempotente**. El problema crítico que resuelve: en placas donde un controlador táctil y un expansor de E/S comparten el mismo bus I²C físico, ambos controladores llaman a `bus_i2c_init()` de forma independiente. Sin este *wrapper*, la segunda llamada a `i2c_driver_install()` fallaría: ESP-IDF no devuelve de forma fiable `ESP_ERR_INVALID_STATE` al reinstalar (se ha observado que devuelve `ESP_FAIL` en `esp32s3_hmi43v3`). El *wrapper* registra los puertos instalados en una matriz estática y hace que la inicialización sea segura aunque se llame varias veces.

#### API

| Función | Firma | Descripción |
|----------|-----------|-------------|
| `bus_i2c_init` | `esp_err_t bus_i2c_init(i2c_port_t port, gpio_num_t sda, gpio_num_t scl, int clk_speed)` | Instala el controlador maestro I²C en `port`. Es idempotente: devuelve `ESP_OK` de inmediato si ya está instalado. Activa las resistencias de pull-up en SDA y SCL. |
| `bus_i2c_deinit` | `esp_err_t bus_i2c_deinit(i2c_port_t port)` | Elimina el controlador I²C de `port` y borra su marca de seguimiento. |

#### Seguimiento interno

```c
/* Per-port installation state */
static bool s_installed[I2C_NUM_MAX] = {false};
```

Esta matriz estática persiste durante toda la vida útil del firmware. Un puerto se marca como instalado tras una llamada correcta a `i2c_driver_install()` y se limpia solo mediante `bus_i2c_deinit()`.

#### Configuración

El controlador siempre configura I²C como maestro con las resistencias de pull-up de hardware activadas:

```c
i2c_config_t conf = {
    .mode             = I2C_MODE_MASTER,
    .sda_io_num       = sda_pin,
    .scl_io_num       = scl_pin,
    .sda_pullup_en    = GPIO_PULLUP_ENABLE,   // always ON
    .scl_pullup_en    = GPIO_PULLUP_ENABLE,   // always ON
    .master.clk_speed = clk_speed,
};
```

---

### 2. Controlador de bus SPI por software (`bus_sw_spi`)

**Archivos**: `hardware/common/drivers/bus_sw_spi/bus_sw_spi.c` / `bus_sw_spi.h`

#### Finalidad

Implementa un **bus SPI por software (bit-banged)** para el controlador táctil XPT2046 cuando este no puede compartir el bus SPI por hardware de la pantalla. Es necesario en placas como `esp32_2432s028r`, donde la pantalla y el táctil están en buses SPI separados con una temporización o un manejo de CS incompatibles.

#### Estructura de configuración

```c
typedef struct {
    int8_t cs_pin;    // Chip Select GPIO
    int8_t clk_pin;   // Clock GPIO
    int8_t mosi_pin;  // MOSI GPIO
    int8_t miso_pin;  // MISO GPIO
} bus_sw_spi_config_t;
```

#### API

| Función | Firma | Descripción |
|----------|-----------|-------------|
| `bus_sw_spi_init` | `esp_err_t bus_sw_spi_init(const bus_sw_spi_config_t *config)` | Configura los cuatro pines GPIO para el funcionamiento SPI por software (bit-banged). |
| `bus_sw_spi_read_reg16` | `uint16_t bus_sw_spi_read_reg16(uint8_t reg)` | Envía un byte de comando/registro y lee una respuesta de 16 bits. La utiliza `touch_xpt2046_spi_read_reg12` para leer el valor ADC de 12 bits sin procesar. |

#### Integración con XPT2046

El archivo `touch_xpt2046_def.h` a nivel de placa proporciona un adaptador ligero que mapea `bus_sw_spi_read_reg16()` a la interfaz de callback del controlador XPT2046:

```c
static inline uint16_t touch_xpt2046_spi_read_reg12(uint8_t reg) {
    return bus_sw_spi_read_reg16(reg) >> 3;  // 16-bit raw → 12-bit ADC value
}
```

Este callback se conecta a `touch_xpt2046_config_t.read_reg12_fn` durante la inicialización de la placa, de modo que el controlador XPT2046 en sí sigue siendo independiente del bus: solo ve el callback, no el tipo de bus.

---

## Flujo de datos y secuencias de inicialización

### Inicialización del bus I²C (patrón de bus compartido)

```mermaid
sequenceDiagram
    participant BI as board_init.c
    participant BUS as bus_i2c
    participant IO as io_ch422g / io_tca9554
    participant TC as touch_gt911 / touch_ft5x06

    BI->>BUS: bus_i2c_init(port, sda, scl, freq)
    BUS->>BUS: comprobar s_installed[port]
    alt El puerto aún no está instalado
        BUS->>BUS: i2c_param_config()
        BUS->>BUS: i2c_driver_install()
        BUS->>BUS: s_installed[port] = true
    else El puerto ya está instalado
        BUS-->>BI: ESP_OK (no-op)
    end
    BUS-->>BI: ESP_OK

    opt Expansor de E/S presente (p. ej. esp32s3_8048_touch_lcd_7)
        BI->>IO: io_ch422g_configure(&cfg)
        IO->>BUS: bus_i2c_init(port, ...) ← idempotente, devuelve inmediatamente
        IO->>BUS: i2c_master_write_read_device(...)
    end

    BI->>TC: touch_gt911_configure(&cfg)
    TC->>BUS: bus_i2c_init(port, ...) ← idempotente, devuelve inmediatamente
    TC->>BUS: i2c_master_write_read_device(...)
```

### Inicialización de SPI por software (bus solo de pantalla táctil)

```mermaid
sequenceDiagram
    participant BI as board_init.c (esp32_2432s028r)
    participant BSS as bus_sw_spi
    participant XPT as touch_xpt2046

    BI->>BSS: bus_sw_spi_init(&sw_spi_cfg)
    BSS->>BSS: gpio_set_direction(cs, clk, mosi, miso)
    BSS-->>BI: ESP_OK

    BI->>XPT: touch_xpt2046_configure(&cfg)
    Note over XPT: cfg.read_reg12_fn = touch_xpt2046_spi_read_reg12

    loop Sondeo táctil de LVGL (cada 10 ms)
        XPT->>BSS: bus_sw_spi_read_reg16(reg)
        BSS->>BSS: bit-bang CS/CLK/MOSI/MISO
        BSS-->>XPT: uint16_t raw_value
        XPT->>XPT: raw_value >> 3 → ADC de 12 bits
    end
```

---

## Patrón de bus compartido: I²C

El patrón de diseño más importante de este módulo es el **bus I²C compartido**. En muchas placas, un único bus I²C conecta dos periféricos independientes, normalmente un controlador táctil y un expansor de E/S. Cada controlador llama a `bus_i2c_init()` de forma independiente durante su propia inicialización.

```mermaid
graph LR
    subgraph SharedI2C["Bus I²C físico (compartido)"]
        GT["GT911 táctil\n(dir 0x5D o 0x14)"]
        CH["Expansor de E/S CH422G\n(dir 0x24)"]
    end

    BUS["seguimiento de bus_i2c\ns_installed"] --> GT
    BUS --> CH

    BI1["board_init:\ninit_touch_controller()"] -->|"Primera llamada: instala el controlador"| BUS
    BI1 -->|"io_ch422g_configure()"| CH
    BI1 -->|"touch_gt911_configure()"| GT
```

**Por qué se necesita el wrapper**: En `esp32s3_hmi4v3`... 

**Por qué se necesita el wrapper**: En `esp32s3_hmi43v3`, la inicialización del expansor TCA9554 y el controlador táctil FT5x06 intentan ambos `i2c_driver_install()` en el mismo puerto. Sin idempotencia, la segunda llamada devuelve `ESP_FAIL` (no `ESP_ERR_INVALID_STATE` como sugiere la documentación de ESP-IDF), lo que provoca un fallo de inicialización espurio. La guarda estática `s_installed[]` lo evita por completo.

---

## Matriz de controladores de bus × placa

| Placa | Bus I²C | Bus SPI SW | Controlador táctil | Expansor de E/S |
|-------|:-------:|:----------:|-----------------|-------------|
| `esp32_2432s028r` | ✗ | ✓ | XPT2046 | — |
| `esp32_3248s035r` | ✗ | ✗ | XPT2046 (HW SPI, directo) | — |
| `esp32s3_4827s043c` | ✓ | ✗ | GT911 | — |
| `esp32s3_8048_touch_lcd_7` | ✓ | ✗ | GT911 | CH422G |
| `esp32s3_8048s043c` | ✓ | ✗ | GT911 | — |
| `esp32s3_8048s050c` | ✓ | ✗ | GT911 | — |
| `esp32s3_8048s070c` | ✓ | ✗ | GT911 | — |
| `esp32s3_bzm_tft35_gt911` | ✓ | ✗ | GT911 | — |
| `esp32s3_hmi43v3` | ✓ | ✗ | FT5x06 | TCA9554 |
| `esp32s3_zx3d50ce02s_usrc_4832` | ✓ | ✗ | FT5x06 | — |
| `pibot_pendant_v1_0` | ✓ | ✗ | FT6336U | — |
| `dlc32_max_lcd` | — | — | (específico de la placa) | — |
| `fysetc_wifi_pro` | — | — | ninguno | — |

---

## Dependencias

### Ascendentes (de las que depende este módulo)

| Dependencia | Función |
|------------|------|
| **Controlador I²C de ESP-IDF** | `i2c_param_config`, `i2c_driver_install`, `i2c_driver_delete`, `i2c_master_write_read_device` |
| **Controlador GPIO de ESP-IDF** | Configuración de GPIO y ajuste de la dirección de los pines SPI por software |

### Descendientes (módulos que dependen de este módulo)

| Módulo | Documentación | Usos |
|--------|--------------|-------|
| Controladores táctil | [bsp_touch_controllers.md](bsp_touch_controllers.md) | `bus_i2c_init` (FT5x06, FT6336U, GT911) · `bus_sw_spi_init` / `bus_sw_spi_read_reg16` (XPT2046) |
| Expansores de E/S | [bsp_io_expanders.md](bsp_io_expanders.md) | `bus_i2c_init` (TCA9554, CH422G) |
| Inicialización de la placa | [bsp_board_initialization.md](bsp_board_initialization.md) | Llama a `bus_i2c_init` / `bus_sw_spi_init` al arrancar |

```mermaid
graph TD
    BUS_DRV["bsp_bus_drivers\n(current module)"]

    TOUCH["bsp_touch_controllers\nFT5x06 · FT6336U · GT911 · XPT2046"]
    IO_EXP["bsp_io_expanders\nTCA9554 · CH422G"]
    BOARD["bsp_board_initialization\nboard_init.c"]

    BUS_DRV -->|"transporte I²C"| TOUCH
    BUS_DRV -->|"transporte I²C"| IO_EXP
    BOARD -->|"bus_i2c_init / bus_sw_spi_init"| BUS_DRV

    TOUCH -->|"touch_read_cb → LVGL indev"| LVGL["UI Framework\n(LVGL)"]
    IO_EXP -->|"GPIO del expansor"| PANEL["display panel init\nSD card mux"]
```

---

## Restricciones de diseño

### Memoria

Ambos controladores utilizan únicamente **almacenamiento estático** (`s_installed[]` para I²C; estado del GPIO para el SPI por software). No hay **asignación en el montículo** en tiempo de ejecución. Esto es intencionado en un ESP32 con memoria limitada, donde la asignación dinámica durante la ruta de inicialización puede provocar fragmentación. Consulte [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) para conocer el presupuesto general del montículo.

### Seguridad en tiempo real

- `bus_i2c_init` / `bus_i2c_deinit` **no son seguros para ISR**. Deben llamarse solo desde el contexto de una tarea, siempre desde `board_init()` antes de que se inicie la tarea de LVGL.
- `bus_sw_spi_read_reg16()` se llama desde el callback de lectura táctil de LVGL (`touch_read_cb`), que se ejecuta en la tarea de LVGL (núcleo 1) cada 10 ms. El bucle de bit-bang debe completarse dentro de un margen seguro del periodo de tick de LVGL. **No se llame a esta función desde un ISR de alta frecuencia.**
- Las lecturas I²C realizadas por los controladores táctiles y los expandidores de E/S durante el sondeo de LVGL utilizan `i2c_master_write_read_device()`, que bloquea durante toda la duración de la transacción I²C. Mantenga las velocidades de reloj I²C dentro de rangos probados (normalmente 400 kHz) para evitar bloquear la tarea de LVGL. Consulte [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) para conocer las restricciones de temporización de la tarea de LVGL.

### Orden del bus compartido

Cuando un controlador táctil y un amplificador de E/S comparten un mismo puerto I²C, el BSP de la placa **debe inicializar el bus una sola vez** antes de configurar cualquiera de los dos periféricos. El patrón recomendado (procedente de `esp32s3_8048_touch_lcd_7`):

```c
// 1. Initialize shared bus once
bus_i2c_init(I2C_PORT_IDX, I2C_SDA_PIN, I2C_SCL_PIN, I2C_FREQ_HZ);

// 2. Configure IO expander (calls bus_i2c_init internally — no-op)
io_ch422g_configure(&ch422g_cfg);

// 3. Configure touch controller (calls bus_i2c_init internally — no-op)
touch_gt911_configure(&touch_gt911_default_config);
```

La idempotencia de `bus_i2c_init()` hace que el orden de los pasos sea flexible: cualquier controlador de periférico puede llamarlo con seguridad incluso si el bus ya está activo.

### Limitaciones del SPI por software

La implementación de SPI por software (bit-banging) es de **instancia única**: guarda el estado de los pines en estáticos a nivel de módulo. Solo puede haber un bus SPI por software activo a la vez en cada compilación del firmware. Esto es suficiente porque solo se compila una variante de placa a la vez y en cada placa hay como máximo un controlador táctil XPT2046.
