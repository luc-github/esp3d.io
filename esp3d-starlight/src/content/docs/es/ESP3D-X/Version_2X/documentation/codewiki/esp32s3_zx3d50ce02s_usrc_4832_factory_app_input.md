---
title: "esp32s3_zx3d50ce02s_usrc_4832 Aplicación de fábrica — Subsistema de entrada"
---

# esp32s3\_zx3d50ce02s\_usrc\_4832 Aplicación de fábrica — Subsistema de entrada

El **subsistema de entrada** de la aplicación de fábrica `esp32s3_zx3d50ce02s_usrc_4832` agrupa todos los controladores de dispositivos de interfaz humana que se utilizan durante las pruebas de fabricación y la recuperación en campo: tres botones GPIO físicos, un codificador rotatorio cuadratural, un controlador táctil capacitivo FT5x06 y un zumbador controlado por software (bit-banging) para la retroalimentación auditiva. Todos los controladores son deliberadamente mínimos: sin colas de RTOS, sin interrupciones y sin asignación dinámica, de modo que la aplicación de fábrica sea determinista y fácil de auditar.

---

## Tabla de contenidos

1. [Contexto del módulo](#1-contexto-del-módulo)
2. [Descripción general de la arquitectura](#2-descripción-general-de-la-arquitectura)
3. [Referencia de componentes](#3-referencia-de-componentes)
   - 3.1 [Botones (`buttons.c`)](#31-botones-buttonsc)
   - 3.2 [Codificador rotatorio (`encoder.c`)](#32-codificador-rotatorio-encoderc)
   - 3.3 [Pantalla táctil (`touch.c` / `touch.h`)](#33-pantalla-táctil-touchc--touchh)
   - 3.4 [Zumbador (`buzzer.c`)](#34-zumbador-buzzerc)
4. [Configuración de hardware](#4-configuración-de-hardware)
5. [Diagramas de flujo de datos e interacción](#5-flujo-de-datos-y-diagramas-de-interacción)
6. [Flujos de procesos](#6-flujos-de-procesos)
7. [Restricciones de diseño e invariantes](#7-restricciones-de-diseño-e-invariantes)
8. [Patrón entre placas](#8-patrón-entre-placas)
9. [Módulos relacionados](#9-módulos-relacionados)

---

## 1. Contexto del módulo

Este módulo es hijo de [`esp32s3_zx3d50ce02s_usrc_4832_factory_app`](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md), la aplicación independiente de fábrica/recuperación que se graba en la placa ESP32-S3 ZX3D50CE02S-USRC-4832 antes del firmware principal del mando.

```
esp32s3_zx3d50ce02s_usrc_4832_factory_app
├── esp32s3_zx3d50ce02s_usrc_4832_factory_app_main     ← orchestration
├── esp32s3_zx3d50ce02s_usrc_4832_factory_app_display  ← gfx + ST7796 I80
├── esp32s3_zx3d50ce02s_usrc_4832_factory_app_input    ◄ THIS MODULE
├── esp32s3_zx3d50ce02s_usrc_4832_factory_app_storage  ← SD card
└── esp32s3_zx3d50ce02s_usrc_4832_factory_app_tools    ← flash helpers
```

El bucle principal de la aplicación (consulte [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_main`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_main.md)) sondea todas las fuentes de entrada; este módulo proporciona las cuatro API de sondeo que llama.

---

## 2. Descripción general de la arquitectura

```mermaid
graph TD
    subgraph Factory_App_Input["Aplicación de fábrica - Subsistema de entrada"]
        direction TB
        BTN["buttons.c\nSondeo de GPIO + antirrebote"]
        ENC["encoder.c\nCuadratura PCNT"]
        TCH["touch.c\nFT5x06 sobre I2C"]
        BUZ["buzzer.c\nOnda cuadrada bit-bang"]
    end

    subgraph ESP_IDF["Controladores de ESP-IDF"]
        GPIO["driver/gpio"]
        PCNT["driver/pulse_cnt"]
        I2C["bus_i2c\n(componente compartido)"]
        FT5["touch_ft5x06\n(componente compartido)"]
        ROM["esp_rom_sys\n(delay)"]
    end

    subgraph Hardware["Hardware físico"]
        HW_BTN["3 botones pulsadores\n(activo-BAJO)"]
        HW_ENC["Codificador rotatorio\n(cuadratura A/B)"]
        HW_TCH["Circuito integrado táctil FT5x06\n(I2C)"]
        HW_BUZ["Zumbador\n(pasivo)"]
    end

    subgraph Config["hw_config.h"]
        PINS["Asignación de pines\nBUTTON_n_PIN\nENCODER_A/B_PIN\nTOUCH_*\nBUZZER_PIN"]
    end

    MAIN["main.c\n(bucle de la aplicación de fábrica)"]

    Config --> BTN & ENC & TCH & BUZ

    BTN  --> GPIO --> HW_BTN
    ENC  --> PCNT --> HW_ENC
    TCH  --> I2C  --> FT5 --> HW_TCH
    BUZ  --> GPIO & ROM --> HW_BUZ

    MAIN -->|buttons_init / button_is_pressed\nbutton_wait_press| BTN
    MAIN -->|encoder_init / encoder_read| ENC
    MAIN -->|touch_init / touch_read| TCH
    MAIN -->|buzzer_init / buzzer_beep_short| BUZ
```

Todos los controladores comparten el mismo ciclo de vida de dos fases: **init** una vez al inicio y, después, **poll** desde el bucle principal. Sin callbacks, sin ISRs, sin colas.

---

## 3. Referencia de componentes

### 3.1 Botones (`buttons.c`)

**Propósito:** Proporciona acceso bloqueante y no bloqueante a tres botones pulsadores físicos con un rebote software integrado de 50 ms.

#### Tipos

| Identificador | Descripción |
|---|---|
| `button_id_t` | Enum: `BTN_1`, `BTN_2`, `BTN_3`, `BTN_NONE` (definidos en `buttons.h`) |

#### Funciones

---

##### `pin_bit` *(auxiliar local)*

```c
static uint64_t pin_bit(gpio_num_t pin)
```

Función auxiliar interna. Devuelve `1ULL << pin` cuando `pin` es un GPIO válido; en caso contrario, `0`. Evita un aviso de desplazamiento negativo en tiempo de compilación que se produciría si `GPIO_NUM_NC` (negativo) se desplazara directamente en una expresión de máscara de bits.

---

##### `buttons_init`

```c
void buttons_init(void)
```

Configura los tres GPIO de los botones como entradas con pull-up internos activados. Los pines de los botones se toman de `hw_config.h` (`BUTTON_1_PIN`, `BUTTON_2_PIN`, `BUTTON_3_PIN`).

**Protección:** Si los tres pines dan como resultado `GPIO_NUM_NC` (no hay botones físicos en esta variante de placa), la función construye una máscara a cero y devuelve de inmediato sin tocar el controlador GPIO.

**Configuración de GPIO aplicada:**

| Campo | Valor |
|---|---|
| Modo | `GPIO_MODE_INPUT` |
| Pull-up | `GPIO_PULLUP_ENABLE` |
| Pull-down | `GPIO_PULLDOWN_DISABLE` |
| Interrupción | `GPIO_INTR_DISABLE` |

---

##### `button_is_pressed`

```c
bool button_is_pressed(button_id_t btn)
```

Devuelve `true` si el botón especificado está pulsado en ese momento (lógica activa-BAJO: un nivel `0` significa pulsado). Devuelve `false` de inmediato si el ID del botón está fuera de rango o si el pin no es válido (`GPIO_NUM_NC`).

---

##### `button_wait_press`

```c
button_id_t button_wait_press(uint32_t timeout_ms)
```

Consulta bloqueante. Escanea todos los botones en un bucle de 20 ms hasta que se detecta una pulsación o hasta que transcurren `timeout_ms` milisegundos. Pasar `0` en `timeout_ms` espera indefinidamente.

**Secuencia de antirrebote:**
1. Detectar el flanco de bajada (nivel de GPIO → 0).
2. Esperar 50 ms (`DEBOUNCE_MS`).
3. Confirmar que sigue pulsado.
4. Esperar la liberación (nivel → 1).
5. Esperar otros 50 ms de antirrebote tras la liberación.
6. Devolver el `button_id_t`.

Devuelve `BTN_NONE` si se agota el tiempo de espera.

---

#### Máquina de estados del botón

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Detected : Nivel de GPIO = 0
    Detected --> Debounce_Wait : esperar 50 ms
    Debounce_Wait --> Confirmed : sigue pulsado
    Debounce_Wait --> Idle : soltado (glitch)
    Confirmed --> Wait_Release : botón de grabación
    Wait_Release --> Release_Debounce : Nivel de GPIO = 1
    Release_Debounce --> Return_ID : esperar 50 ms
    Return_ID --> [*]
    Idle --> Timeout : elapsed >= timeout_ms AND timeout_ms != 0
    Timeout --> [*] : return BTN_NONE
```

---

### 3.2 Codificador rotatorio (`encoder.c`)

**Propósito:** Decodifica un codificador rotatorio en cuadratura mediante el periférico Contador de Pulsos (PCNT) por hardware del ESP32-S3. Devuelve el número de clics de detente desde la última llamada; no se utiliza ninguna cola ni interrupción.

#### Constantes

| Macro | Valor | Descripción |
|---|---|---|
| `PULSES_PER_DETENT` | `4` | Flancos PCNT en bruto por detente físico. Ajústelo si la rotación resulta demasiado sensible o perezosa. |

#### Funciones

---

##### `encoder_init`

```c
esp_err_t encoder_init(void)
```

Configura dos canales PCNT para una decodificación completa en cuadratura (`ENCODER_A_PIN`, `ENCODER_B_PIN` de `hw_config.h`).

**Protección:** Devuelve `ESP_OK` inmediatamente si alguno de los pines es `GPIO_NUM_NC`. En ese caso, `encoder_read()` devolverá `0` de forma segura.

**Configuración aplicada:**

| Ajuste | Valor |
|---|---|
| Límite alto de PCNT | `+1000` |
| Límite bajo de PCNT | `-1000` |
| Filtro de glitches | `max_glitch_ns = 1000` (coincide con el firmware principal) |
| Pull-ups | Pull-ups internos en ambos pines A y B |
| Flanco del canal A | ENCODER_A_PIN: `DECREASE` en flanco de subida, `INCREASE` en flanco de bajada |
| Nivel del canal A | ENCODER_B_PIN: HIGH → KEEP, LOW → INVERSE |
| Flanco del canal B | ENCODER_B_PIN: `INCREASE` en flanco de subida, `DECREASE` en flanco de bajada |
| Nivel del canal B | ENCODER_A_PIN: HIGH → KEEP, LOW → INVERSE |

---

##### `encoder_read`

```c
int encoder_read(void)
```

Lee el conteo acumulado de PCNT, lo convierte en clics de detente (`count / PULSES_PER_DETENT`), borra el contador y devuelve el número de clics. Devuelve `0` si el codificador no se ha inicializado o si no se ha completado un detente entero desde la última llamada.

**Nota:** El contador se borra después de cada lectura. Los pulsos restantes (menos de un detente completo) se descartan. Esto evita la deriva por acumulación a costa de una precisión inferior al detente, algo aceptable para la navegación del menú de fábrica.

Valor devuelto: positivo = sentido horario, negativo = sentido antihorario (el signo depende del cableado físico; intercambie `PCNT_CHANNEL_EDGE_ACTION_INCREASE` / `DECREASE` si está invertido).

---

#### Cableado del canal PCNT

```mermaid
graph LR
    subgraph Channel_A["Canal A"]
        A_EDGE["Flanco: ENCODER_A_PIN\nSubida=DECREASE / Bajada=INCREASE"]
        B_LEVEL["Nivel: ENCODER_B_PIN\nHIGH=KEEP / LOW=INVERSE"]
    end
    subgraph Channel_B["Canal B"]
        B_EDGE["Flanco: ENCODER_B_PIN\nSubida=INCREASE / Bajada=DECREASE"]
        A_LEVEL["Nivel: ENCODER_A_PIN\nHIGH=KEEP / LOW=INVERSE"]
    end
    A_EDGE --> PCNT_UNIT["Contador PCNT\nLímites: -1000..+1000\nFiltro de glitches: 1000 ns"]
    B_LEVEL --> PCNT_UNIT
    B_EDGE --> PCNT_UNIT
    A_LEVEL --> PCNT_UNIT
    PCNT_UNIT --> encoder_read["encoder_read()\ncount / 4 = clics"]
```

---

### 3.3 Pantalla táctil (`touch.c` / `touch.h`)

**Propósito:** Capa fina sobre el componente compartido de controlador de hardware `touch_ft5x06`. Inicializa el circuito integrado táctil capacitivo FT5x06 mediante I2C y devuelve las coordenadas táctiles ya reescaladas a píxeles de la pantalla.

#### Tipos

```c
/* touch.h */
typedef struct {
    bool    pressed;   /* true if a finger is detected */
    int16_t x;         /* screen X pixel [0 .. SCREEN_WIDTH-1], or -1 if not pressed */
    int16_t y;         /* screen Y pixel [0 .. SCREEN_HEIGHT-1], or -1 if not pressed */
} touch_point_t;
```

#### Funciones

---

##### `touch_init`

```c
void touch_init(void)
```

Inicializa el bus I2C (`bus_i2c_init`) y configura el controlador FT5x06 (`touch_ft5x06_configure`) mediante constantes de compilación de `hw_config.h`.

**Decisiones de diseño clave (documentadas en la cabecera del archivo):**

- **`x_max` / `y_max` fijos:** La autodetección está deshabilitada intencionadamente. Se observó que el FT5x06 en otra placa (esp32s3_hmi43v3) informaba de valores autodetectados erróneos; se usan proactivamente los valores fijos de `hw_config.h` para evitar repetir ese error.
- **Sin reinicio independiente del táctil:** `TOUCH_RST_PIN` es `GPIO_NUM_NC`. El circuito integrado táctil comparte la línea física de reinicio de la pantalla (`TFT_RST_PIN`). El controlador de la pantalla (`st7796_i80_init()`, llamado antes de `touch_init()` en `main.c`) ya genera un pulso de reinicio, lo que saca del estado de reinicio al FT5x06 como efecto secundario. Por lo tanto, `touch_init()` debe llamarse **después** de la inicialización de la pantalla.
- Ante cualquier error de inicialización, `s_initialized` permanece en `false` y las llamadas posteriores a `touch_read()` devuelven un valor seguro de "no pulsado" sin bloquearse.

**Campos de configuración del FT5x06 aplicados:**

| Campo | Fuente en `hw_config.h` |
|---|---|
| `i2c_addr` | `TOUCH_I2C_ADDR_LIST` |
| `i2c_port` | `TOUCH_I2C_PORT_IDX` |
| `i2c_clk_speed` | `TOUCH_I2C_FREQ_HZ` |
| `rst_pin` | `TOUCH_RST_PIN` (`GPIO_NUM_NC`) |
| `int_pin` | `TOUCH_IRQ_PIN` |
| `swap_xy` | `TOUCH_SWAP_XY_FLAG` |
| `invert_x` | `TOUCH_MIRROR_X_FLAG` |
| `invert_y` | `TOUCH_MIRROR_Y_FLAG` |
| `x_max` | `TOUCH_X_MAX` (fijo, no autodetectado) |
| `y_max` | `TOUCH_Y_MAX` (fijo, no autodetectado) |

---

##### `touch_read`

```c
touch_point_t touch_read(void)
```

Llama a `touch_ft5x06_read()` y mapea las coordenadas sin procesar del controlador a píxeles de la pantalla:

```
pt.x = raw_x * SCREEN_WIDTH  / touch_ft5x06_get_x_max()
pt.y = raw_y * SCREEN_HEIGHT / touch_ft5x06_get_y_max()
```

Devuelve `{ .pressed = false, .x = -1, .y = -1 }` si el controlador no está inicializado o no se detecta ningún dedo.

---

#### Flujo de coordenadas táctiles

```mermaid
flowchart LR
    HW["CI FT5x06\n(datos I2C sin procesar)"]
    DRV["touch_ft5x06_read()\ncontrolador de hardware compartido"]
    SCALE["Reescalado de coordenadas\nx = raw_x x SCREEN_WIDTH / x_max\ny = raw_y x SCREEN_HEIGHT / y_max"]
    APP["touch_point_t\n{pressed, x, y}\nen píxeles de pantalla"]

    HW -->|"sondeo I2C"| DRV --> SCALE --> APP
```

---

### 3.4 Zumbador (`buzzer.c`)

**Propósito:** Proporciona un pitido corto de confirmación auditiva (40 ms a ~2700 Hz) mediante bit-banging por software en un GPIO. No se requiere ningún periférico PWM ni LEDC.

#### Constantes

| Macro | Valor | Descripción |
|---|---|---|
| `BEEP_FREQ_HZ` | `2700` | Frecuencia de conmutación de onda cuadrada en Hz |
| `BEEP_DURATION_MS` | `40` | Duración total del pitido en milisegundos |

#### Funciones

---

##### `pin_bit` *(función auxiliar local)*

```c
static uint64_t pin_bit(gpio_num_t pin)
```

Mismo auxiliar de protección que en `buttons.c`. Devuelve una máscara de bits GPIO válida o `0` para `GPIO_NUM_NC`. Evita un aviso de desplazamiento negativo en tiempo de compilación al construir `gpio_config.pin_bit_mask`.

---

##### `buzzer_init`

```c
void buzzer_init(void)
```

Configura `BUZZER_PIN` como salida push-pull y la pone a nivel LOW. Si `BUZZER_PIN` es `GPIO_NUM_NC` (sin zumbador en esta variante de placa), devuelve de inmediato.

---

##### `buzzer_beep_short`

```c
void buzzer_beep_short(void)
```

Genera un único pitido corto alternando el GPIO a la frecuencia de destino mediante retardos de espera activa (`esp_rom_delay_us`).

**Cálculo de los tiempos:**

```
half_period_us = 1 000 000 / (2 x 2700) = ~185 us
cycles         = (2700 x 40) / 1000     = 108 full square-wave cycles
```

La función bloquea la tarea que la llama durante aproximadamente 40 ms. Esto es intencionado en el contexto de fábrica: el bucle principal no es crítico desde el punto de vista temporal y la respuesta auditiva debe ser sincrónica con las acciones del usuario (confirmación de botón, selección de menú). Esta función **no** debe llamarse desde el contexto de una ISR.

---

## 4. Configuración de hardware

Todas las asignaciones de pines y las constantes de ajuste de esta placa están centralizadas en `hw_config.h` (específico de cada placa). La tabla siguiente resume las constantes lógicas que utiliza este módulo.

| Constante | Controlador | Descripción |
|---|---|---|
| `BUTTON_1_PIN` | buttons.c | GPIO del botón físico 1 |
| `BUTTON_2_PIN` | buttons.c | GPIO del botón físico 2 |
| `BUTTON_3_PIN` | buttons.c | GPIO del botón físico 3 |
| `ENCODER_A_PIN` | encoder.c | GPIO del canal de cuadratura A de PCNT |
| `ENCODER_B_PIN` | encoder.c | GPIO del canal de cuadratura B de PCNT |
| `TOUCH_I2C_PORT_IDX` | touch.c | Número de puerto del periférico I2C |
| `TOUCH_I2C_SDA_PIN` | touch.c | GPIO SDA de I2C |
| `TOUCH_I2C_SCL_PIN` | touch.c | GPIO SCL de I2C |
| `TOUCH_I2C_FREQ_HZ` | touch.c | Velocidad de reloj de I2C |
| `TOUCH_I2C_ADDR_LIST` | touch.c | Dirección(es) I2C de FT5x06 |
| `TOUCH_IRQ_PIN` | touch.c | GPIO de interrupción táctil (opcional, no se usa el sondeo) |
| `TOUCH_RST_PIN` | touch.c | `GPIO_NUM_NC` — compartido con `TFT_RST_PIN` |
| `TOUCH_SWAP_XY_FLAG` | touch.c | Indicador de intercambio de ejes |
| `TOUCH_MIRROR_X_FLAG` | touch.c | Indicador de espejo del eje X |
| `TOUCH_MIRROR_Y_FLAG` | touch.c | Indicador de espejo del eje Y |
| `TOUCH_X_MAX` | touch.c | Escala completa bruta X fija (no se detecta automáticamente) |
| `TOUCH_Y_MAX` | touch.c | Escala completa bruta Y fija (no se detecta automáticamente) |
| `SCREEN_WIDTH` | touch.c | Ancho en píxeles de la pantalla de destino |
| `SCREEN_HEIGHT` | touch.c | Alto en píxeles de la pantalla de destino |
| `BUZZER_PIN` | buzzer.c | GPIO que controla el zumbador pasivo |

Cualquier pin definido como `GPIO_NUM_NC` hace que el controlador correspondiente omita silenciosamente la inicialización. Esto permite que los mismos archivos fuente se compilen y funcionen en variantes de placa que puedan omitir determinados periféricos.

---

## 5. Flujo de datos y diagramas de interacción

### 5.1 Grafo de dependencias de módulos

```mermaid
graph TD
    subgraph This_Module["Subsistema de entrada (este módulo)"]
        BTN["buttons.c"]
        ENC["encoder.c"]
        TCH["touch.c / touch.h"]
        BUZ["buzzer.c"]
    end

    subgraph Shared_HW["Controladores de hardware compartidos"]
        FT5X06["touch_ft5x06\nhardware/common/drivers/touch_ft5x06/"]
        BUS_I2C["bus_i2c\nhardware/common/drivers/bus_i2c/"]
    end

    subgraph ESPIDF["ESP-IDF"]
        GPIO_DRV["driver/gpio"]
        PCNT_DRV["driver/pulse_cnt"]
        ROM_DRV["esp_rom_sys"]
    end

    HW_CONFIG["hw_config.h\n(mapa de pines de la placa)"]
    MAIN_APP["Main de la app de fábrica\n(factory_app_main)"]

    HW_CONFIG --> BTN & ENC & TCH & BUZ

    BTN --> GPIO_DRV
    ENC --> PCNT_DRV
    TCH --> BUS_I2C --> FT5X06
    BUZ --> GPIO_DRV
    BUZ --> ROM_DRV

    MAIN_APP --> BTN & ENC & TCH & BUZ
```

### 5.2 Secuencia de inicialización

El controlador de la pantalla debe ejecutarse antes de `touch_init()` porque el FT5x06 comparte la línea de reinicio del TFT.

```mermaid
sequenceDiagram
    participant main  as main.c (app_main)
    participant disp  as gfx / controlador de pantalla
    participant btn   as buttons.c
    participant enc   as encoder.c
    participant tch   as touch.c
    participant buz   as buzzer.c
    participant idf   as controladores de ESP-IDF

    Note over main: Encendido de la placa / app_main()

    main ->> disp: st7796_i80_init()
    Note over disp: El pulso de reinicio de la pantalla también saca al FT5x06 del estado de reinicio

    main ->> btn: buttons_init()
    btn  ->> idf: gpio_config(BTN_1..3, INPUT + PULLUP)

    main ->> enc: encoder_init()
    enc  ->> idf: pcnt_new_unit() + 2x pcnt_new_channel()
    enc  ->> idf: pcnt_unit_start()

    main ->> tch: touch_init()
    tch  ->> idf: bus_i2c_init(port, SDA, SCL)
    tch  ->> idf: touch_ft5x06_configure(config)

    main ->> buz: buzzer_init()
    buz  ->> idf: gpio_config(BUZZER_PIN, OUTPUT)

    Note over main: Todas las entradas listas, entrar en el bucle del menú de fábrica
```

### 5.3 Ciclo de sondeo en tiempo de ejecución

```mermaid
sequenceDiagram
    participant poll as Bucle principal (~20 ms)
    participant btn  as button_is_pressed()
    participant enc  as encoder_read()
    participant tch  as touch_read()
    participant buz  as buzzer_beep_short()

    loop Cada ~20 ms
        poll  ->> btn: escanear BTN_1, BTN_2, BTN_3
        btn  -->> poll: presionado / no presionado

        poll  ->> enc: obtener los clics desde la última consulta
        enc  -->> poll: int (positivo=horario, negativo=antihorario, 0=sin cambio)

        poll  ->> tch: leer el estado táctil
        tch  -->> poll: touch_point_t {pressed, x, y}

        alt Acción del usuario confirmada (p. ej., selección de menú)
            poll ->> buz: buzzer_beep_short()
            Note over buz: Bloquea ~40 ms (espera activa bit-bang)
        end
    end
```

---

## 6. Flujos de procesos

### 6.1 Detección y antirrebote de botones (`button_wait_press`)

```mermaid
flowchart TD
    START([Entrar en button_wait_press]) --> POLL_LOOP

    POLL_LOOP["Scan BTN_1 to BTN_3\nevery 20 ms"]
    POLL_LOOP --> TIMEOUT_CHK{"elapsed >= timeout_ms\nAND timeout_ms != 0?"}
    TIMEOUT_CHK -->|Sí| RETURN_NONE([Devolver BTN_NONE])
    TIMEOUT_CHK -->|No| LEVEL_CHK{"GPIO level = 0\n(button pressed)?"}
    LEVEL_CHK -->|No| DELAY["vTaskDelay(20 ms)\nelapsed += 20"]
    DELAY --> POLL_LOOP

    LEVEL_CHK -->|Sí| DEBOUNCE1["vTaskDelay(50 ms)"]
    DEBOUNCE1 --> CONFIRM{"¿Sigue pulsado?"}
    CONFIRM -->|No - glitch| POLL_LOOP
    CONFIRM -->|Sí| WAIT_REL["Poll until GPIO = 1\n(button released)"]
    WAIT_REL --> DEBOUNCE2["vTaskDelay(50 ms)"]
    DEBOUNCE2 --> RETURN_ID([Devolver button_id_t])
```

### 6.2 Lectura del codificador y conversión de clics

```mermaid
flowchart TD
    START([Se llama a encoder_read]) --> INIT_CHK{"¿s_initialized?"}
    INIT_CHK -->|No| RET0([Devolver 0])
    INIT_CHK -->|Sí| GET_COUNT["pcnt_unit_get_count()\ncount = valor bruto de PCNT"]
    GET_COUNT --> DIVIDE["clicks = count / PULSES_PER_DETENT\n(división entera, el resto se descarta)"]
    DIVIDE --> ANY{"¿clicks != 0?"}
    ANY -->|No| RET0B([Devolver 0])
    ANY -->|Sí| CLEAR["pcnt_unit_clear_count()\n(evita la deriva por acumulación)"]
    CLEAR --> RETCLICKS([Clics en Return])
```

### 6.3 Lectura táctil y escalado de coordenadas

```mermaid
flowchart TD
    START([Se llama a touch_read]) --> INIT_CHK{"¿s_initialized?"}
    INIT_CHK -->|No| SAFE([Devolver pressed=false, x=-1, y=-1])
    INIT_CHK -->|Sí| READ["touch_ft5x06_read()\nx, y sin procesar, is_pressed"]
    READ --> PRESSED{"¿is_pressed?"}
    PRESSED -->|No| SAFE2([Devolver pressed=false, x=-1, y=-1])
    PRESSED -->|Sí| SCALE["x = raw_x x SCREEN_WIDTH / x_max\ny = raw_y x SCREEN_HEIGHT / y_max"]
    SCALE --> RETPT([Devolver touch_point_t])
```

---

## 7. Restricciones de diseño e invariantes

| Restricción | Detalle |
|---|---|
| **Sin asignación dinámica** | Todo el estado se mantiene en variables `static` (`s_pcnt_unit`, `s_initialized`). No hay `malloc` en ninguna parte de este módulo. |
| **Sin ISRs ni colas** | Los botones y el táctil se sondean puramente por quien llama. El codificador usa conteo PCNT por hardware (el hardware acumula el conteo); el resultado se sondea, no se envía mediante callback. |
| **Pitido bloqueante** | `buzzer_beep_short()` usa espera activa con `esp_rom_delay_us` y bloquea a quien llama durante ~40 ms. **No** debe llamarse desde el contexto de una ISR. Es aceptable en el contexto del menú de fábrica, donde el bucle no es crítico en tiempo. |
| **Protección `GPIO_NUM_NC` en cada controlador** | Cada función de inicialización comprueba la validez del pin en tiempo de ejecución. Los pins no válidos producen una máscara de bits cero o un `return` anticipado. La compilación sigue siendo válida para variantes de placa que omiten cualquier periférico. |
| **Reinicio táctil compartido con la pantalla** | `TOUCH_RST_PIN = GPIO_NUM_NC`. El FT5x06 debe inicializarse **después** de que el controlador de la pantalla haya emitido su pulso de reinicio. Si se viola este orden, el CI táctil queda en reinicio y `touch_ft5x06_configure` fallará. |
| **Escala táctil fija** | La autodetección de `x_max`/`y_max` está deshabilitada. Si el CI informa de un rango diferente al que especifica `hw_config.h`, el mapeo de coordenadas será incorrecto. Actualice `hw_config.h` manualmente si el CI cambia. |
| **Contador PCNT limpiado en cada sondeo** | Los pulsos parciales de detente se descartan en cada llamada a `encoder_read()`. Con intervalos de sondeo de 100 ms o menos y 4 pulsos por detente, esto resulta indetectable para el usuario. |
| **Llaves en todas las condicionales** | Según las reglas del proyecto: las macros `FACTORY_LOGD` pueden compilar a sentencias vacías; todo `if`/`else`/`for`/`while` usa `{}` para seguir siendo correcto cuando los cuerpos de las macros desaparecen. |

---

## 8. Patrón entre placas

Este subsistema de entrada es un ejemplo de un patrón repetido en todas las placas que tienen una aplicación de fábrica. Las implementaciones hermanas siguen la misma API pública y la misma estructura de archivos, y solo varían en los detalles de hardware:

| Placa | CI táctil | Bus de pantalla | Diferencia notable respecto a esta placa |
|---|---|---|---|
| `esp32s3_zx3d50ce02s_usrc_4832` (esta) | FT5x06 (I2C) | Intel 8080 (ST7796) | RST compartido con el TFT; máx. x/y fijos |
| [`esp32s3_hmi43v3`](esp32s3_hmi43v3_factory_app_input.md) | FT5x06 (I2C) | Intel 8080 (RM68120) | Pin RST independiente |
| [`esp32s3_bzm_tft35_gt911`](esp32s3_bzm_tft35_gt911_factory_app_input.md) | GT911 (I2C) | SPI (ST7796) | Controlador táctil diferente |
| [`esp32s3_8048s070c`](esp32s3_8048s070c_factory_app_input.md) | Ninguno | RGB paralelo | Sin táctil en la aplicación de fábrica |
| [`pibot_pendant_v1_0`](pibot_pendant_v1_0_factory_app_input.md) | XPT2046 (SPI) | SPI (ILI9341) | Táctil resistivo con calibración |

La API pública (`buttons_init`, `button_is_pressed`, `button_wait_press`, `encoder_init`, `encoder_read`, `touch_init`, `touch_read`, `touch_point_t`, `buzzer_init`, `buzzer_beep_short`) es idéntica en todas las placas, lo que permite que `main.c` se compile sin cambios para cada destino.

---

## 9. Módulos relacionados

| Módulo | Relación |
|---|---|
| [`esp32s3_zx3d50ce02s_usrc_4832_factory_app`](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md) | Principal: aplicación de fábrica completa para esta placa |
| [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_main`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_main.md) | Llamador directo: sondea las cuatro API de entrada desde el bucle del menú de fábrica |
| [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_esp32s3_zx3d50ce02s_usrc_4832_factory_app_display`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md) | Módulo de pantalla hermano: debe inicializarse primero — su pulso de reinicio despierta el CI táctil FT5x06 |
| [`touch_drivers`](touch_drivers.md) | Componente de controlador `touch_ft5x06` compartido, usado por `touch.c` |
| [`bus_drivers`](bus_drivers.md) | Componente `bus_i2c` compartido, usado para inicializar el bus I2C del FT5x06 |
| [`physical_input`](physical_input.md) | Componentes de controlador `phy_encoder` y `phy_buttons` compartidos, usados por la capa BSP del firmware principal |
| [`esp32s3_zx3d50ce02s_usrc_4832_bsp`](esp32s3_zx3d50ce02s_usrc_4832_bsp.md) | BSP para el firmware principal en esta placa; usa el mismo controlador `touch_ft5x06` y el mismo patrón de codificador PCNT |
| [`buzzer`](buzzer.md) | Módulo de sonido del firmware principal (`esp3d_sound.h`); la aplicación de fábrica usa en su lugar esta implementación más simple y autónoma de bit-bang |
