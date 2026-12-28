---
title: "esp32s3_hmi43v3_factory_app_input"
---

# esp32s3_hmi43v3_factory_app_input

## Introducción

El módulo `esp32s3_hmi43v3_factory_app_input` proporciona la capa completa de entrada humana para la aplicación de fábrica del **ESP32-S3 HMI 4.3" V3**. Agrega cuatro controladores de entrada de hardware independientes —botones físicos, un codificador rotatorio en cuadratura, una pantalla táctil capacitiva y un zumbador de retroalimentación— en un subsistema cohesivo basado en sondeo que consume el bucle principal de la aplicación de fábrica.

Este módulo es un submódulo de [`esp32s3_hmi43v3_factory_app`](esp32s3_hmi43v3_factory_app.md), que es el firmware independiente de diagnóstico y aprovisionamiento que se graba junto con el firmware principal del mando. Es arquitectónicamente idéntico a los módulos `_factory_app_input` que se encuentran en placas hermanas (por ejemplo, [`esp32s3_8048s070c_factory_app_input`](esp32s3_8048s070c_factory_app_input.md), [`pibot_pendant_v1_0_factory_app_input`](pibot_pendant_v1_0_factory_app_input.md)): cada placa lleva su propia copia, conectada a las constantes específicas de la placa en `hw_config.h`.

---

## Posición del módulo en la aplicación de fábrica

```mermaid
graph TD
    FA["esp32s3_hmi43v3_factory_app"]
    MAIN["esp32s3_hmi43v3_factory_app_main\n(main.c - menú, OTA, SD, instantáneas)"]
    DISP["esp32s3_hmi43v3_factory_app_display\n(gfx.c, rm68120.c)"]
    INPUT["esp32s3_hmi43v3_factory_app_input\n▶ buttons.c  encoder.c  touch.c  buzzer.c ◀"]
    STORE["esp32s3_hmi43v3_factory_app_storage\n(sdcard.c)"]
    TOOLS["esp32s3_hmi43v3_factory_app_tools\n(flash_all.py, generate_font.py …)"]

    FA --> MAIN
    FA --> DISP
    FA --> INPUT
    FA --> STORE
    FA --> TOOLS

    MAIN -->|"lee botones / codificador / táctil\nactiva buzzer_beep_short()"| INPUT

    style INPUT fill:#d0e8ff,stroke:#3070b0,stroke-width:2px
```

El módulo de entrada **no tiene dependencias internas con otros submódulos de la factory app**. Se consume de forma unidireccional desde `main.c` en el submódulo [`esp32s3_hmi43v3_factory_app_main`](esp32s3_hmi43v3_factory_app_main.md).

---

## Archivos fuente

| Archivo | Función |
|---|---|
| `boards/esp32s3_hmi43v3/Factory/main/buttons.c` | Controlador de botón físico (hasta 3 botones, GPIO, antirrebote) |
| `boards/esp32s3_hmi43v3/Factory/main/encoder.c` | Controlador de codificador rotatorio en cuadratura (ESP-IDF PCNT) |
| `boards/esp32s3_hmi43v3/Factory/main/touch.c` | Controlador táctil capacitivo (FT5x06, I2C, escalado de coordenadas) |
| `boards/esp32s3_hmi43v3/Factory/main/touch.h` | API pública y el tipo `touch_point_t` |
| `boards/esp32s3_hmi43v3/Factory/main/buzzer.c` | Zumbador de onda cuadrada generado por software (solo retroalimentación táctil) |

---

## Arquitectura

### Arquitectura de componentes

```mermaid
graph TB
    subgraph INPUT_MODULE["esp32s3_hmi43v3_factory_app_input"]
        BUTTONS["buttons.c\nSondeo de GPIO + antirrebote\nBTN_1 / BTN_2 / BTN_3"]
        ENCODER["encoder.c\nDecodificador de cuadratura PCNT\nclics desde la última lectura"]
        TOUCH["touch.c / touch.h\nFT5x06 vía I2C\ncoordenadas de píxeles de la pantalla"]
        BUZZER["buzzer.c\nOnda cuadrada bit-bang\npitido de 2700 Hz / 40 ms"]
    end

    subgraph ESPIDF["Controladores de ESP-IDF"]
        GPIO["driver/gpio"]
        PCNT["driver/pulse_cnt"]
        I2C["bus_i2c (componente compartido)"]
    end

    subgraph SHARED_HW["Controladores de hardware compartidos"]
        FT5["touch_ft5x06\n(hardware/common/drivers)"]
    end

    subgraph CONFIG["Configuración de la placa"]
        HWCFG["hw_config.h\nBUTTON_n_PIN, ENCODER_A/B_PIN\nBUZZER_PIN, TOUCH_* constantes"]
    end

    BUTTONS -->|"gpio_config / gpio_get_level"| GPIO
    ENCODER -->|"pcnt_new_unit / pcnt_unit_get_count"| PCNT
    BUZZER  -->|"gpio_set_level / esp_rom_delay_us"| GPIO
    TOUCH   -->|"bus_i2c_init"| I2C
    TOUCH   -->|"touch_ft5x06_configure / read"| FT5

    HWCFG --> BUTTONS
    HWCFG --> ENCODER
    HWCFG --> TOUCH
    HWCFG --> BUZZER
```

### Mapeo de hardware a controlador

```mermaid
graph LR
    HW1["Botones físicos 1 a 3\n(GPIO activos en nivel bajo)"]
    HW2["Codificador rotatorio\n(cuadratura A+B)"]
    HW3["Circuito integrado táctil FT5x06\n(I2C)"]
    HW4["Zumbador piezoeléctrico\n(GPIO)"]

    DRV1["buttons.c"]
    DRV2["encoder.c"]
    DRV3["touch.c"]
    DRV4["buzzer.c"]

    HW1 -->|"BUTTON_n_PIN"| DRV1
    HW2 -->|"ENCODER_A/B_PIN"| DRV2
    HW3 -->|"TOUCH_I2C_* / TOUCH_RST_PIN"| DRV3
    HW4 -->|"BUZZER_PIN"| DRV4

    DRV1 --> MAIN["main.c\n(bucle de la aplicación de fábrica)"]
    DRV2 --> MAIN
    DRV3 --> MAIN
    DRV4 --> MAIN
```

---

## Detalles de los componentes

### buttons.c — Controlador de botón físico

Proporciona un sondeo con antirrebote para hasta tres botones pulsadores físicos (BTN_1, BTN_2, BTN_3). Todos los botones se configuran como entradas GPIO **activas en nivel bajo** con resistencias de pull-up internas.

#### Decisiones de diseño clave

| Decisión | Detalle |
|---|---|
| **Por sondeo, no por interrupción** | Simplifica la aplicación de fábrica: sin colas, sin ISRs |
| **Protección de `GPIO_NUM_NC` mediante `pin_bit()`** | Las placas que no tienen un botón dado definen su pin como `GPIO_NUM_NC`; la máscara de bits calculada se reduce a cero y `gpio_config()` se omite por completo |
| **Antirrebote de 50 ms** | La pulsación se confirma tras volver a comprobarlo a los 50 ms; la liberación también espera 50 ms antes de devolver el control |
| **`button_wait_press()` bloquea** | Intencionado: el menú de fábrica es secuencial, no concurrente |

#### Funciones

| Función | Firma | Descripción |
|---|---|---|
| `buttons_init` | `void buttons_init(void)` | Configura el GPIO de todos los pines de botón válidos como entradas con pull-up. No hace nada si todos los pines son `GPIO_NUM_NC`. |
| `button_is_pressed` | `bool button_is_pressed(button_id_t btn)` | Devuelve `true` si el GPIO del botón lee nivel bajo. Protege frente a IDs de `btn` no válidos y pines `GPIO_NUM_NC`. |
| `button_wait_press` | `button_id_t button_wait_press(uint32_t timeout_ms)` | Bloquea hasta que se pulsa y se suelta un botón, o hasta que expire el tiempo de espera. Pase `0` para una espera infinita. Devuelve `BTN_NONE` al expirar el tiempo de espera. |
| `pin_bit` *(static)* | `uint64_t pin_bit(gpio_num_t pin)` | Devuelve `(1ULL << pin)` para números de GPIO válidos y `0ULL` para `GPIO_NUM_NC`, evitando avisos de desplazamiento negativo en tiempo de compilación. |

#### Flujo de espera de pulsación de botón

```mermaid
flowchart TD
    A([Se llama a button_wait_press]) --> B{¿timeout_ms == 0\no elapsed < timeout?}
    B -- No --> Z([return BTN_NONE])
    B -- Sí --> C{¿algún botón en LOW?}
    C -- No --> D[esperar 20 ms\nelapsed += 20]
    D --> B
    C -- Sí --> E[esperar 50 ms antirrebote]
    E --> F{¿sigue en LOW?}
    F -- No --> D
    F -- Sí --> G[esperar a que se suelte el botón\n20 ms de sondeo]
    G --> H[esperar 50 ms de antirrebote de liberación]
    H --> I([devolver button_id_t])
```

---

### encoder.c — Controlador de codificador rotatorio

Implementa un **decodificador en cuadratura por hardware** utilizando el periférico PCNT (Pulse Counter) del ESP32-S3. El contador acumula los conteos brutos de los bordes; `encoder_read()` los convierte en **clics de detente con signo** y vacía el contador.

#### Decisiones de diseño clave

| Decisión | Detalle |
|---|---|
| **PCNT, no GPIO-IRQ** | Cuenta los bordes en cuadratura por hardware; carga cero de CPU durante la rotación |
| **4 pulsos por detente** | Habitual en codificadores de 100 detentes; ajuste `PULSES_PER_DETENT` si los pasos se sienten incorrectos |
| **Límites de conteo de ±1000** | Evita el desbordamiento del contador entre intervalos de sondeo |
| **Filtro antiparasitos de 1000 ns** | Coincide con el ajuste BSP del firmware principal; suprime el rebote de los contactos |
| **Resistencias de pull-up internas** | Esta placa no necesita resistencias de pull-up externas |
| **Sondeo, sin callbacks** | `encoder_read()` se llama desde el bucle principal; se descartan los pulsos sobrantes por debajo del detente |
| **Protección `GPIO_NUM_NC`** | Si alguno de los pines del codificador no es válido, `s_initialized` permanece en `false` y `encoder_read()` siempre devuelve 0 |

#### Funciones

| Función | Firma | Descripción |
|---|---|---|
| `encoder_init` | `esp_err_t encoder_init(void)` | Crea la unidad PCNT con dos canales en cuadratura (flanco de A sobre B, flanco de B sobre A). Devuelve `ESP_OK` sin configurar PCNT si los pines del codificador son `GPIO_NUM_NC`. |
| `encoder_read` | `int encoder_read(void)` | Devuelve el número de clics con signo desde la última llamada (positivo = sentido horario, negativo = antihorario). Vacía el contador en cada lectura distinta de cero. Devuelve 0 si no está inicializado. |

#### Matriz de decodificación en cuadratura de PCNT

```mermaid
graph LR
    subgraph "Canal A (flanco=A, nivel=B)"
        A_UP["Flanco de subida en A"] -->|"B=LOW: AUMENTAR\nB=HIGH: DISMINUIR"| CA["Conteo PCNT"]
        A_DN["Flanco de bajada en A"] -->|"B=LOW: DISMINUIR\nB=HIGH: AUMENTAR"| CA
    end
    subgraph "Canal B (flanco=B, nivel=A)"
        B_UP["Flanco de subida en B"] -->|"A=LOW: AUMENTAR\nA=HIGH: DISMINUIR"| CB["Conteo PCNT"]
        B_DN["Flanco de bajada en B"] -->|"A=LOW: DISMINUIR\nA=HIGH: AUMENTAR"| CB
    end
    CA & CB --> TOT["Conteo acumulado\n(se borra al leer)"]
    TOT -->|"dividir entre PULSES_PER_DETENT (4)"| CLICKS["clics con signo"]
```

---

### touch.c / touch.h — Controlador táctil capacitivo

Un envoltorio ligero sobre el componente de controlador de hardware compartido [`touch_ft5x06`](touch_drivers.md). Gestiona la inicialización del bus I2C (idempotente — seguro incluso si `main.c` ya ha iniciado el bus para el expander de E/S TCA9554), configura el controlador táctil FT5x06 con la geometría específica de la placa y reescala las coordenadas táctiles sin procesar al espacio de píxeles de la pantalla.

#### Decisiones de diseño clave

| Decisión | Detalle |
|---|---|
| **`x_max` / `y_max` fijos** | La detección automática del FT5x06 devuelve valores sin sentido en esta placa; en su lugar se usan `TOUCH_X_MAX` / `TOUCH_Y_MAX` de `hw_config.h` |
| **Reescalado de coordenadas** | `raw_x * SCREEN_WIDTH / x_max` — misma fórmula que usan los envoltorios táctiles de todas las demás placas |
| **`bus_i2c_init` idempotente** | Devuelve `ESP_OK` si el puerto I2C ya está instalado; sin fallo por doble inicialización |
| **Solo sondeo** | Sin procesamiento del pin de interrupción; `touch_read()` se llama desde el bucle principal |
| **TAG `[[maybe_unused]]`** | Etiqueta de registro suprimida en las compilaciones de lanzamiento, donde `FACTORY_LOGD` se compila a nada |

#### Tipos de datos

```c
typedef struct {
    bool    pressed;   // true if the screen is currently being touched
    int16_t x;         // screen X coordinate in pixels, -1 if not pressed
    int16_t y;         // screen Y coordinate in pixels, -1 if not pressed
} touch_point_t;
```

#### Funciones

| Función | Firma | Descripción |
|---|---|---|
| `touch_init` | `void touch_init(void)` | Inicializa el bus I2C (idempotente) y configura el FT5x06 con la geometría específica de la placa. Establece la marca interna `s_initialized` en caso de éxito. |
| `touch_read` | `touch_point_t touch_read(void)` | Sondea el FT5x06 y devuelve las coordenadas escaladas a píxeles de la pantalla. Devuelve `{false, -1, -1}` cuando no se ha pulsado o no está inicializado. |

#### Flujo de coordenadas táctiles

```mermaid
flowchart LR
    HW["FT5x06 IC\nX e Y sin procesar\n(de 0 a TOUCH_X/Y_MAX)"] -->|sondeo I2C| DRV["touch_ft5x06_read()"]
    DRV -->|data.x / data.y| SCALE["Reescalar\nx = raw_x x SCREEN_WIDTH / x_max\ny = raw_y x SCREEN_HEIGHT / y_max"]
    SCALE --> PT["touch_point_t\n{ pressed, x, y }"]
    PT --> MAIN["main.c\ntouch_hint_hit_test()"]
```

---

### buzzer.c — Controlador del zumbador de retroalimentación

Un generador mínimo de **onda cuadrada bit-bang** que produce un pitido corto de retroalimentación táctil. No se utiliza hardware PWM ni temporizador LEDC: el GPIO se conmuta en un bucle ajustado mediante `esp_rom_delay_us()`.

#### Decisiones de diseño clave

| Decisión | Detalle |
|---|---|
| **Bit-bang, no LEDC** | La aplicación de fábrica no es sensible al rendimiento; evita conflictos de temporizadores LEDC con el firmware principal |
| **2700 Hz / 40 ms** | Audible, corto y distintivo — misma frecuencia/duración que `beep_short()` del bootloader en `hooks.c` |
| **Protección `GPIO_NUM_NC`** | Las placas sin zumbador definen `BUZZER_PIN` como `GPIO_NUM_NC`; tanto la función de inicialización como la de pitido retornan de inmediato |
| **Función auxiliar `pin_bit()`** | Mismo patrón que `buttons.c` — evita advertencias de desplazamiento negativo en tiempo de compilación con valores de pin no válidos |

#### Funciones

| Función | Firma | Descripción |
|---|---|---|
| `buzzer_init` | `void buzzer_init(void)` | Configura `BUZZER_PIN` como una salida GPIO, inicializada en nivel LOW. No hace nada si el pin es `GPIO_NUM_NC`. |
| `buzzer_beep_short` | `void buzzer_beep_short(void)` | Emite una onda cuadrada de 2700 Hz durante 40 ms (108 ciclos). Bloquea al llamante durante aproximadamente 40 ms. No hace nada si el pin es `GPIO_NUM_NC`. |
| `pin_bit` *(static)* | `uint64_t pin_bit(gpio_num_t pin)` | Función auxiliar segura de máscara de bits GPIO — idéntica a la de `buttons.c`. |

#### Desglose de la temporización del pitido

```
BEEP_FREQ_HZ    = 2700
BEEP_DURATION   = 40 ms
cycles          = 2700 x 40 / 1000  = 108 square-wave cycles
half_period_us  = 1 000 000 / (2 x 2700)  = 185 us (approx)

Per cycle:   GPIO HIGH  ->  delay 185 us  ->  GPIO LOW  ->  delay 185 us
Total time:  108 x 370 us  =  40 ms  (blocks the calling task)
```

---

## Gráfico de dependencias

```mermaid
graph TD
    subgraph input ["esp32s3_hmi43v3_factory_app_input"]
        B[buttons.c]
        E[encoder.c]
        T[touch.c]
        BZ[buzzer.c]
    end

    subgraph board ["Específico de placa"]
        HW["hw_config.h\nAsignación de pines y geometría de pantalla"]
        FLH["factory_log.h\nMacro FACTORY_LOGD"]
    end

    subgraph idf ["ESP-IDF"]
        GPIO["driver/gpio.h"]
        PCNT["driver/pulse_cnt.h"]
        ROM["esp_rom_sys.h\nesp_rom_delay_us"]
        RTOS["freertos/task.h\nvTaskDelay"]
    end

    subgraph shared ["Componentes compartidos"]
        FT5["touch_ft5x06\nhardware/common/drivers/touch_ft5x06"]
        I2C["bus_i2c\nhardware/common/drivers/bus_i2c"]
    end

    B -->|"gpio_config / gpio_get_level"| GPIO
    B -->|"vTaskDelay (antirrebote)"| RTOS
    B -->|"BUTTON_n_PIN"| HW

    E -->|"pcnt_new_unit / pcnt_unit_get_count"| PCNT
    E -->|"ENCODER_A/B_PIN"| HW
    E -->|"FACTORY_LOGD"| FLH

    T -->|"bus_i2c_init"| I2C
    T -->|"touch_ft5x06_configure / read"| FT5
    T -->|"constantes TOUCH_*"| HW
    T -->|"FACTORY_LOGD"| FLH

    BZ -->|"gpio_config / gpio_set_level"| GPIO
    BZ -->|"esp_rom_delay_us"| ROM
    BZ -->|"BUZZER_PIN"| HW
```

---

## Secuencia de inicialización

Los cuatro controladores se inicializan una sola vez desde `app_main()` en [`esp32s3_hmi43v3_factory_app_main`](esp32s3_hmi43v3_factory_app_main.md) antes de que comience el bucle del menú:

```mermaid
sequenceDiagram
    participant MAIN as main.c (app_main)
    participant BZ as buzzer.c
    participant B as buttons.c
    participant E as encoder.c
    participant T as touch.c
    participant ESP as ESP-IDF / HW

    MAIN->>BZ: buzzer_init()
    BZ->>ESP: gpio_config(BUZZER_PIN, OUTPUT)

    MAIN->>B: buttons_init()
    B->>B: pin_bit() x3 -> pin_mask
    alt pin_mask != 0
        B->>ESP: gpio_config(pin_mask, INPUT, PULLUP)
    end

    MAIN->>E: encoder_init()
    alt ENCODER_A/B_PIN válido
        E->>ESP: pcnt_new_unit() + canales A+B
        E->>ESP: pcnt_unit_enable / clear / start
    end

    MAIN->>T: touch_init()
    T->>ESP: bus_i2c_init(TOUCH_I2C_PORT_IDX, ...)
    T->>ESP: touch_ft5x06_configure(&config)

    MAIN->>BZ: buzzer_beep_short()
    Note over MAIN,BZ: Pitido de confirmación al iniciar
```

---

## Bucle de sondeo en tiempo de ejecución

Dentro del bucle del menú de la aplicación de fábrica, `main.c` sondea todos los controladores de entrada y despacha las acciones:

```mermaid
sequenceDiagram
    participant MAIN as main.c (bucle del menú)
    participant B as buttons.c
    participant E as encoder.c
    participant T as touch.c
    participant BZ as buzzer.c

    loop Cada ~20 ms (determinado por el intervalo de sondeo de button_wait_press)
        MAIN->>B: button_wait_press(timeout_ms)
        alt botón pulsado y con rebote filtrado
            B-->>MAIN: button_id_t (BTN_1/2/3)
            MAIN->>BZ: buzzer_beep_short()
            MAIN->>MAIN: dispatch_button(btn)
        else tiempo de espera agotado
            B-->>MAIN: BTN_NONE
        end

        MAIN->>E: encoder_read()
        E-->>MAIN: int clicks (positivo horario / negativo antihorario / 0)
        alt clicks != 0
            MAIN->>MAIN: menu_move(clicks)
        end

        MAIN->>T: touch_read()
        T-->>MAIN: touch_point_t
        alt pulsado
            MAIN->>MAIN: touch_hint_hit_test(pt)
            MAIN->>BZ: buzzer_beep_short()
        end
    end
```

---

## Patrón de protección `GPIO_NUM_NC`

Los cuatro controladores comparten un **patrón de inicialización defensivo** que hace que el módulo sea seguro en placas carentes de determinados periféricos. Es una convención entre placas presente en todo el código de la aplicación de fábrica:

```mermaid
flowchart LR
    subgraph "Tiempo de compilación (hw_config.h)"
        HW["Pin definido como GPIO_NUM_NC\ncuando el periférico está ausente"]
    end
    subgraph Tiempo de ejecución - init del driver
        CHECK{"¿GPIO_IS_VALID_GPIO?\no pin_mask == 0?"}
        SKIP["Retornar inmediatamente\nno se realiza ninguna llamada a ESP-IDF"]
        INIT["Configurar GPIO / PCNT / I2C\nnormalmente"]
    end
    HW --> CHECK
    CHECK -- no válido --> SKIP
    CHECK -- válido --> INIT
```

Esto garantiza que el mismo binario de fábrica pueda compilarse para cualquier variante de placa cambiando solo `hw_config.h`, sin dispersar guardias `#ifdef` por el código de los controladores.

---

## Constantes de configuración (hw_config.h)

Las siguientes constantes de `hw_config.h` rigen todo el comportamiento en tiempo de ejecución de este módulo. **No se definen en el propio módulo de entrada**:

| Constante | Usada por | Propósito |
|---|---|---|
| `BUTTON_1_PIN`, `BUTTON_2_PIN`, `BUTTON_3_PIN` | buttons.c | Números de GPIO para los botones pulsadores físicos |
| `ENCODER_A_PIN`, `ENCODER_B_PIN` | encoder.c | Números de GPIO para los canales del codificador en cuadratura |
| `BUZZER_PIN` | buzzer.c | Número de GPIO para la salida del zumbador |
| `TOUCH_I2C_ADDR_LIST` | touch.c | Dirección(es) del dispositivo I2C FT5x06 |
| `TOUCH_I2C_PORT_IDX` | touch.c | Número de puerto I2C de ESP-IDF |
| `TOUCH_I2C_SDA_PIN`, `TOUCH_I2C_SCL_PIN` | touch.c | Pines del bus I2C |
| `TOUCH_I2C_FREQ_HZ` | touch.c | Frecuencia de reloj I2C |
| `TOUCH_RST_PIN`, `TOUCH_IRQ_PIN` | touch.c | Pines de reinicio e interrupción del FT5x06 |
| `TOUCH_SWAP_XY_FLAG`, `TOUCH_MIRROR_X_FLAG`, `TOUCH_MIRROR_Y_FLAG` | touch.c | Banderas de corrección de orientación |
| `TOUCH_X_MAX`, `TOUCH_Y_MAX` | touch.c | Resolución táctil fija (anula la detección automática del FT5x06) |
| `SCREEN_WIDTH`, `SCREEN_HEIGHT` | touch.c | Resolución de la pantalla para reescalar las coordenadas |

---

## Relación con otros módulos de entrada de placa

Cada placa del BSP que lleva una aplicación de fábrica tiene su propio módulo `_factory_app_input`. Comparten la misma superficie de API (`buttons_init`, `button_is_pressed`, `button_wait_press`, `encoder_init`, `encoder_read`, `touch_init`, `touch_read`, `buzzer_init`, `buzzer_beep_short`) y solo difieren en el IC táctil seleccionado y en las asignaciones de pines de `hw_config.h`.

| Módulo de entrada de placa | IC táctil | Interfaz de pantalla | Notas |
|---|---|---|---|
| [`pibot_pendant_v1_0_factory_app_input`](pibot_pendant_v1_0_factory_app_input.md) | Resistivo (personalizado) | SPI (ILI9341) | Envoltura táctil diferente |
| [`esp32s3_8048s070c_factory_app_input`](esp32s3_8048s070c_factory_app_input.md) | GT911 (I2C) | RGB en paralelo | Panel de 7" |
| [`esp32s3_bzm_tft35_gt911_factory_app_input`](esp32s3_bzm_tft35_gt911_factory_app_input.md) | GT911 (I2C) | SPI (ST7796) | Panel de 3.5" |
| **esp32s3_hmi43v3_factory_app_input** *(este módulo)* | **FT5x06 (I2C)** | **I80 (RM68120)** | **Máx. x/y fijos; bus I2C compartido** |

Para más detalles sobre los controladores de hardware compartidos, consulte [`touch_drivers`](touch_drivers.md), [`physical_input`](physical_input.md) y [`buzzer`](buzzer.md) en la documentación de Controladores de Periféricos de Hardware.
