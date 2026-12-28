---
title: "ESP32S3-8048S070C: aplicación de fábrica — Módulo de entrada"
---

# ESP32S3-8048S070C: aplicación de fábrica — Módulo de entrada

El módulo `esp32s3_8048s070c_factory_app_input` proporciona todo el manejo de entradas de la interfaz humana para la aplicación de fábrica/recuperación de la placa ESP32-S3 8048S070C. Consolida cuatro canales de entrada independientes — botones físicos, codificador rotatorio, táctil capacitivo y retroalimentación del zumbador — en una interfaz de sondeo y no bloqueante que consume el bucle principal de recuperación.

> **Contexto de la placa:** El ESP32-S3 8048S070C es una placa con panel RGB de 7 pulgadas y 800×480 y una pantalla táctil capacitiva GT911. En esta variante concreta de hardware, `BUTTON_n_PIN`, `ENCODER_A/B_PIN` y `BUZZER_PIN` están todos definidos como `GPIO_NUM_NC`: los botones, el codificador y el zumbador **están electrónicamente ausentes**. El táctil es la única entrada activa. Todos los controladores incluyen protecciones `GPIO_NUM_NC`, de modo que degradan con elegancia a operaciones nulas (no-op) en lugar de provocar fallos, y el código sigue siendo portable entre variantes de placa que sí incorporan estos periféricos.

---

## Tabla de contenidos

1. [Estructura del módulo](#1-estructura-del-módulo)
2. [Descripción general de la arquitectura](#2-descripción-general-de-la-arquitectura)
3. [Referencia de componentes](#3-referencia-de-componentes)
   - 3.1 [Botones (`buttons.c`)](#31-botones-buttonsc)
   - 3.2 [Codificador rotatorio (`encoder.c`)](#32-codificador-rotatorio-encoderc)
   - 3.3 [Táctil capacitivo (`touch.c` / `touch.h`)](#33-pantalla-táctil-capacitiva-touchc--touchh)
   - 3.4 [Zumbador (`buzzer.c`)](#34-zumbador-buzzerc)
4. [Flujo de datos](#4-flujo-de-datos)
5. [Flujos de proceso](#5-flujos-de-proceso)
   - 5.1 [Rebote y liberación de los botones](#51-flujo-de-antirrebote-y-liberación-del-botón)
   - 5.2 [Mapeo de táctil a botón virtual](#52-mapeo-de-táctil-a-botón-virtual)
   - 5.3 [Flujo de lectura del codificador](#53-flujo-de-lectura-del-codificador)
6. [Compatibilidad entre placas (protecciones GPIO_NUM_NC)](#6-compatibilidad-entre-placas-protecciones-gpio_num_nc)
7. [Integración con la aplicación de fábrica](#7-integración-con-la-factory-app)
8. [Referencia de configuración de hardware](#8-referencia-de-configuración-de-hardware)

---

## 1. Estructura del módulo

```
boards/esp32s3_8048s070c/Factory/main/
├── buttons.c        # GPIO-based 3-button driver with debounce
├── encoder.c        # Hardware PCNT rotary encoder (quadrature)
├── touch.c          # GT911 I2C capacitive touch (polling, rescaled)
├── touch.h          # touch_point_t type + public API
└── buzzer.c         # Bit-bang square-wave buzzer feedback
```

Este módulo es hijo de [`esp32s3_8048s070c_factory_app`](esp32s3_8048s070c_factory_app.md). Su salida alimenta exclusivamente al bucle principal del menú de recuperación documentado en [`esp32s3_8048s070c_factory_app_main`](esp32s3_8048s070c_factory_app_main.md). El módulo análogo en la placa del mando PiBot es [`pibot_pendant_v1_0_factory_app_input`](pibot_pendant_v1_0_factory_app_input.md) — el código del controlador es arquitectónicamente idéntico; solo difieren las asignaciones de pines de `hw_config.h`.

---

## 2. Descripción general de la arquitectura

```mermaid
graph TD
    subgraph INPUT["esp32s3_8048s070c_factory_app_input"]
        BTN["buttons.c<br/>Sondeo de GPIO + antirrebote<br/>(BTN_1 / BTN_2 / BTN_3)"]
        ENC["encoder.c<br/>Decodificador de cuadratura PCNT<br/>(clics CW / CCW)"]
        TCH["touch.c<br/>Sondeo de I2C GT911<br/>+ reescalado de coordenadas"]
        BUZ["buzzer.c<br/>Pitido bit-bang<br/>2700 Hz / 40 ms"]
    end

    subgraph HW_DRIVERS["Controladores de periféricos de hardware"]
        GT911["Componente touch_gt911<br/>hardware/common/drivers/touch_gt911"]
        I2C["Componente bus_i2c<br/>hardware/common/drivers/bus_i2c"]
        PCNT["Controlador PCNT de ESP-IDF<br/>driver/pulse_cnt.h"]
        GPIO["Controlador GPIO de ESP-IDF<br/>driver/gpio.h"]
    end

    subgraph MAIN["esp32s3_8048s070c_factory_app_main"]
        LOOP["Bucle de app_main()<br/>Ciclo de sondeo de 100 ms"]
        DISPATCH["dispatch_button()<br/>menu_move() / execute()"]
        HITTEST["touch_hint_hit_test()<br/>zona a button_id_t"]
    end

    subgraph DISPLAY["esp32s3_8048s070c_factory_app_display"]
        HINTS["draw_button_hints()<br/>draw_button_hint_pressed()"]
    end

    TCH --> GT911
    TCH --> I2C
    ENC --> PCNT
    BTN --> GPIO
    BUZ --> GPIO

    BTN -->|"button_id_t"| LOOP
    ENC -->|"int clicks"| LOOP
    TCH -->|"touch_point_t"| LOOP
    LOOP --> HITTEST
    HITTEST -->|"button_id_t"| DISPATCH
    DISPATCH -->|"retroalimentación visual"| HINTS
    DISPATCH -->|"retroalimentación sonora"| BUZ
```

---

## 3. Referencia de componentes

### 3.1 Botones (`buttons.c`)

Un controlador de entrada GPIO ligero para hasta tres botones físicos. Todos los botones son activos en nivel bajo, con las resistencias de pull-up internas activadas.

#### API

| Función | Firma | Descripción |
|---|---|---|
| `buttons_init` | `void buttons_init(void)` | Configura los pines GPIO como entradas con pull-up. No realiza ninguna acción si todos los pines son `GPIO_NUM_NC`. |
| `button_is_pressed` | `bool button_is_pressed(button_id_t btn)` | Comprobación de nivel instantánea y no bloqueante. Devuelve `true` cuando el GPIO lee LOW. |
| `button_wait_press` | `button_id_t button_wait_press(uint32_t timeout_ms)` | Sondeo bloqueante: espera un ciclo de pulsación+liberación con antirrebote. Devuelve `BTN_NONE` si se agota el tiempo de espera. Indique `0` para una espera infinita. |
| `pin_bit` *(interno)* | `static uint64_t pin_bit(gpio_num_t pin)` | Ayuda segura para máscaras de bits: devuelve `0` para `GPIO_NUM_NC`, evitando un comportamiento de desplazamiento indefinido con números de pin negativos. |

#### IDs de botones

```c
typedef enum { BTN_NONE = -1, BTN_1 = 0, BTN_2 = 1, BTN_3 = 2 } button_id_t;
```

| Botón | Acción en el menú de recuperación |
|---|---|
| `BTN_1` | Navegar **arriba** (`menu_move(-1)`) |
| `BTN_2` | Navegar **abajo** (`menu_move(+1)`) |
| `BTN_3` | **Ejecutar** el elemento seleccionado |

#### Constantes de temporización

| Constante | Valor | Propósito |
|---|---|---|
| `DEBOUNCE_MS` | 50 ms | Se aplica dos veces: en la detección de la pulsación y tras la liberación |
| `poll_ms` | 20 ms | Intervalo de sondeo dentro de `button_wait_press` |

#### Configuración de GPIO

```c
gpio_config_t io_conf = {
    .pin_bit_mask = /* union of valid pin bits */,
    .mode         = GPIO_MODE_INPUT,
    .pull_up_en   = GPIO_PULLUP_ENABLE,
    .pull_down_en = GPIO_PULLDOWN_DISABLE,
    .intr_type    = GPIO_INTR_DISABLE,   // polling, no ISR
};
```

---

### 3.2 Codificador rotatorio (`encoder.c`)

Utiliza el periférico **PCNT** (Pulse Counter) por hardware del ESP32-S3 para una decodificación en cuadratura inmune al ruido. No se usa ninguna cola de FreeRTOS ni ningún callback de ISR: el contador se sondea desde el bucle principal.

#### API

| Función | Firma | Descripción |
|---|---|---|
| `encoder_init` | `esp_err_t encoder_init(void)` | Configura la unidad PCNT, dos canales en cuadratura, el filtro de glitches y las resistencias de pull-up. No hace nada si los pines son `GPIO_NUM_NC`. |
| `encoder_read` | `int encoder_read(void)` | Devuelve los clics acumulados desde la última llamada. Positivo = sentido horario, negativo = antihorario, 0 = sin movimiento. Reinicia el contador después de leerlo. |

#### Configuración de PCNT

| Parámetro | Valor | Notas |
|---|---|---|
| Límite superior | +1000 | Evita el desbordamiento entre sondeos de 100 ms |
| Límite inferior | −1000 | Simétrico |
| Filtro de glitches | 1000 ns | Coincide con el ajuste de `board_init.c` del firmware principal |
| Pulsos por detente | 4 | Codificador en cuadratura estándar (4 bordes por clic físico) |

#### Cableado de los canales en cuadratura

```
Channel A: edge_gpio = ENCODER_A_PIN,  level_gpio = ENCODER_B_PIN
Channel B: edge_gpio = ENCODER_B_PIN,  level_gpio = ENCODER_A_PIN

Edge actions   (Channel A): DECREASE on rising, INCREASE on falling
Level actions  (Channel A): KEEP on HIGH level, INVERSE on LOW level
Edge actions   (Channel B): INCREASE on rising, DECREASE on falling
Level actions  (Channel B): KEEP on HIGH level, INVERSE on LOW level
```

Esta configuración produce 4 pulsos PCNT por detente física, de modo que `clicks = raw_count / 4`.

#### Uso del bucle principal

```c
int enc = encoder_read();
if      (enc > 0) menu_move(-1);  // CW  → up
else if (enc < 0) menu_move(+1);  // CCW → down
```

---

### 3.3 Pantalla táctil capacitiva (`touch.c` / `touch.h`)

Un envoltorio ligero de sondeo sobre el componente de hardware compartido `touch_gt911`: el mismo controlador que el firmware principal utiliza para esta placa mediante `board_init.c`. No se implementa ningún acceso personalizado a los registros del GT911; el componente se reutiliza tal cual.

#### Tipo público

```c
typedef struct {
    bool    pressed;  // true when screen is touched
    int16_t x;        // pixel X, scaled to [0, SCREEN_WIDTH)
    int16_t y;        // pixel Y, scaled to [0, SCREEN_HEIGHT)
} touch_point_t;
```

Cuando `pressed == false`, `x` e `y` valen `-1`.

#### API

| Función | Firma | Descripción |
|---|---|---|
| `touch_init` | `void touch_init(void)` | Inicializa el bus I2C y configura el controlador GT911. |
| `touch_read` | `touch_point_t touch_read(void)` | Sin bloqueo: lee el estado del GT911 y devuelve una coordenada reescalada. Devuelve `{false, -1, -1}` si no está inicializado. |

#### Reescalado de coordenadas

El GT911 de este panel informa de coordenadas internas en bruto que **no** coinciden con la resolución física de 800×480 (medidas ~468×253 en hardware real). El controlador lee los valores máximos reales del chip y reescala:

```c
pt.x = (int)data.x * SCREEN_WIDTH  / touch_gt911_get_x_max();
pt.y = (int)data.y * SCREEN_HEIGHT / touch_gt911_get_y_max();
```

Esto es idéntico a lo que hace el `board_init.c` del firmware principal.

#### Parámetros de inicialización del GT911

```c
static const touch_gt911_config_t config = {
    .i2c_addr      = TOUCH_I2C_ADDR_LIST,
    .i2c_port      = TOUCH_I2C_PORT_IDX,
    .i2c_clk_speed = TOUCH_I2C_FREQ_HZ,
    .rst_pin       = TOUCH_RST_PIN,
    .int_pin       = TOUCH_IRQ_PIN,
    .swap_xy       = TOUCH_SWAP_XY_FLAG,
    .invert_x      = TOUCH_MIRROR_X_FLAG,
    .invert_y      = TOUCH_MIRROR_Y_FLAG,
    .x_max         = 0,   // auto-detected from GT911 config registers
    .y_max         = 0,   // auto-detected from GT911 config registers
};
```

Todas las macros `TOUCH_*` están definidas en `hw_config.h`. Para la interfaz del componente compartido GT911, consulte [`touch_drivers`](touch_drivers.md).

---

### 3.4 Zumbador (`buzzer.c`)

Un controlador bit-bang mínimo que genera un pitido corto de onda cuadrada como confirmación audible de las pulsaciones de los botones táctiles. Utiliza la misma técnica que el `hooks.c` del bootloader personalizado — no se necesita el periférico PWM/LEDC.

#### API

| Función | Firma | Descripción |
|---|---|---|
| `buzzer_init` | `void buzzer_init(void)` | Configura `BUZZER_PIN` como una salida GPIO en nivel LOW. No hace nada si el pin es `GPIO_NUM_NC`. |
| `buzzer_beep_short` | `void buzzer_beep_short(void)` | Emite un único pitido de 40 ms a 2700 Hz alternando el GPIO. Bloquea durante toda la duración. |
| `pin_bit` *(interno)* | `static uint64_t pin_bit(gpio_num_t pin)` | Ayudante de máscara de bits seguro idéntico al de `buttons.c`. |

#### Temporización

| Constante | Valor | Fórmula |
|---|---|---|
| `BEEP_FREQ_HZ` | 2700 Hz | Fijo |
| `BEEP_DURATION_MS` | 40 ms | Fijo |
| `half_period_us` | ~185 µs | `1 000 000 / (2 × 2700)` |
| `cycles` | 108 | `2700 × 40 / 1000` |

> **⚠ Llamada bloqueante:** `buzzer_beep_short()` llama a `esp_rom_delay_us()` en un bucle estrecho y bloquea durante ~40 ms. Solo se llama desde la tarea principal después de procesar un evento táctil. LVGL no está activo en la app de fábrica, por lo que esto no plantea ninguna preocupación sobre la capacidad de respuesta de la interfaz.

---

## 4. Flujo de datos

```mermaid
flowchart LR
    subgraph HARDWARE["Hardware físico"]
        PB["Botones físicos\n(GPIO_NUM_NC en esta placa)"]
        RE["Codificador rotatorio\n(GPIO_NUM_NC en esta placa)"]
        TS["Pantalla táctil GT911\n(activa en esta placa)"]
        BZ["Zumbador\n(GPIO_NUM_NC en esta placa)"]
    end

    subgraph DRIVERS["Controladores de entrada - este módulo"]
        BTN_DRV["button_wait_press(100)\ndevuelve button_id_t"]
        ENC_DRV["encoder_read()\ndevuelve int clics"]
        TCH_DRV["touch_read()\ndevuelve touch_point_t"]
        BUZ_DRV["buzzer_beep_short()"]
    end

    subgraph MAIN_LOOP["Bucle principal de recuperación (app_main)"]
        ENC_CHECK{"¿enc distinto de 0?"}
        BTN_CHECK{"¿btn distinto de BTN_NONE?"}
        TCH_CHECK{"touch.pressed\nand not was_pressed?"}
        HITTEST["touch_hint_hit_test(x, y)"]
        DISPATCH["dispatch_button(btn)"]
        MENU["menu_move() or\nexecute_selected_action()"]
        FEEDBACK["draw_button_hint_pressed()\nbuzzer_beep_short()"]
    end

    PB --> BTN_DRV
    RE --> ENC_DRV
    TS --> TCH_DRV
    BUZ_DRV --> BZ

    BTN_DRV --> BTN_CHECK
    ENC_DRV --> ENC_CHECK
    TCH_DRV --> TCH_CHECK

    ENC_CHECK -->|"sí"| MENU
    BTN_CHECK -->|"sí"| DISPATCH
    TCH_CHECK -->|"sí"| HITTEST
    HITTEST -->|"button_id_t"| FEEDBACK
    FEEDBACK --> BUZ_DRV
    FEEDBACK --> DISPATCH
    DISPATCH --> MENU
```

---

## 5. Flujos de proceso

### 5.1 Flujo de antirrebote y liberación del botón

```mermaid
flowchart TD
    A["Se llama a button_wait_press(timeout_ms)"] --> B["Sondear los 3 botones cada 20 ms"]
    B --> C{"¿Algún botón en LOW?"}
    C -->|No| D{"¿Tiempo de espera agotado?"}
    D -->|No| B
    D -->|Sí| E["return BTN_NONE"]
    C -->|"Sí - BTN_n"| F["vTaskDelay 50 ms antirrebote"]
    F --> G{"¿BTN_n sigue en LOW?"}
    G -->|"No - glitch"| B
    G -->|"Sí - confirmado"| H["Esperar a que BTN_n pase a HIGH (soltar)"]
    H --> I["vTaskDelay 50 ms de antirrebote tras soltar"]
    I --> J["return BTN_n"]
```

El doble antirrebote (pulsación + liberación) garantiza:
- Se rechazan los picos de rebote de contacto producidos durante el recorrido de pulsación.
- El ID del botón devuelto está disponible solo cuando el usuario ha liberado completamente la tecla, lo que evita activaciones repetidas con una sola pulsación.

---

### 5.2 Mapeo de táctil a botón virtual

El módulo de pantalla dibuja tres iconos de botón virtual (`UP`, `DOWN`, `OK`) en la parte inferior de la pantalla de 800×480, en centros horizontales fijos `BTN_HINT_CX1`, `BTN_HINT_CX2`, `BTN_HINT_CX3`. La función de prueba de impacto asigna una coordenada de toque sin procesar al icono más cercano utilizando límites de punto medio en lugar de tercios iguales, porque los iconos están agrupados en torno al centro de la pantalla en vez de repartidos por todo el ancho.

```mermaid
flowchart TD
    A["touch_read() devuelve touch_point_t"] --> B{"touch.pressed\nand not touch_was_pressed?"}
    B -->|No| C["Actualizar touch_was_pressed - continuar el bucle"]
    B -->|Sí| D["touch_hint_hit_test(touch.x, touch.y)"]
    D --> E{"¿y es menor que BTN_HINT_BASE_Y?"}
    E -->|"Sí - encima del pie de página"| F["return BTN_NONE"]
    E -->|"No - en la zona del pie de página"| G{"¿x es menor que (CX1+CX2)/2?"}
    G -->|Sí| H["return BTN_1 (Arriba)"]
    G -->|No| I{"¿x es menor que (CX2+CX3)/2?"}
    I -->|Sí| J["return BTN_2 (Abajo)"]
    I -->|No| K["return BTN_3 (OK / Ejecutar)"]
    H --> L["draw_button_hint_pressed(vbtn)"]
    J --> L
    K --> L
    L --> M["buzzer_beep_short()"]
    M --> N["vTaskDelay 80 ms - retención visual"]
    N --> O["draw_button_hints() - restaurar el estado normal"]
    O --> P["dispatch_button(vbtn)"]
```

La detección de flanco de subida (`touch.pressed && !touch_was_pressed`) garantiza que solo el fotograma inicial del toque active una acción, evitando que se repita de forma continua mientras el dedo permanece apoyado en la pantalla.

---

### 5.3 Flujo de lectura del codificador

```mermaid
flowchart TD
    A["encoder_read() llamado"] --> B{"¿s_initialized?"}
    B -->|No| C["return 0"]
    B -->|Sí| D["pcnt_unit_get_count() devuelve el conteo bruto"]
    D --> E["clicks = raw_count / PULSES_PER_DETENT"]
    E --> F{"¿clicks distinto de 0?"}
    F -->|No| G["return 0"]
    F -->|Sí| H["pcnt_unit_clear_count()"]
    H --> I["return clicks"]
    I --> J{"Bucle principal: ¿clicks > 0?"}
    J -->|"Sí - CW"| K["menu_move(-1) - arriba"]
    J -->|"No - CCW (clicks < 0)"| L["menu_move(+1) - abajo"]
```

> **Pérdida del resto:** Al borrar el contador se descartan los pulsos que aún no han acumulado un clic de detente completo. Con un intervalo de sondeo de 100 ms esto es insignificante a las velocidades normales de interacción del usuario.

---

## 6. Compatibilidad entre placas (protecciones GPIO_NUM_NC)

Cada controlador de este módulo incluye una protección explícita frente a `GPIO_NUM_NC` (−1). Esto hace que el mismo código fuente sea utilizable en todas las placas de la familia BSP, independientemente de qué periféricos estén físicamente presentes.

```mermaid
flowchart LR
    subgraph BOARDS["Variantes de placa que utilizan un código de controlador idéntico"]
        B1["pibot_pendant_v1_0\nButtons: yes  Encoder: yes\nBuzzer: yes  Touch: yes"]
        B2["esp32s3_8048s070c\nButtons: no  Encoder: no\nBuzzer: no  Touch: yes"]
        B3["Future variant\n(partial population)"]
    end

    subgraph GUARD["Patrón de guarda GPIO_NUM_NC"]
        G1["pin_bit(pin)\nreturns 0 for invalid pin"]
        G2["buttons_init\npin_mask == 0 → early return"]
        G3["encoder_init\nGPIO_IS_VALID false → early return"]
        G4["buzzer_init\nGPIO_IS_VALID false → early return"]
        G5["buzzer_beep_short\nGPIO_IS_VALID false → early return"]
    end

    B1 -->|"todos los pines son válidos"| G1
    B2 -->|"los pines NC devuelven 0 o false"| G1
    B3 --> G1
    G1 --> G2
    G1 --> G3
    G1 --> G4
    G1 --> G5
```

**`pin_bit()` — auxiliar compartido de máscara de bits segura (duplicado en `buttons.c` y `buzzer.c`):**

```c
static uint64_t pin_bit(gpio_num_t pin) {
    return GPIO_IS_VALID_GPIO(pin) ? (1ULL << pin) : 0ULL;
}
```

Esto evita un comportamiento indefinido por desplazar a la izquierda con un número negativo cuando `pin` es `GPIO_NUM_NC` (−1).

---

## 7. Integración con la Factory App

Este módulo se sitúa entre el hardware sin procesar y la lógica del menú de recuperación. No tiene ningún conocimiento del estado del menú: solo notifica los eventos de entrada.

```mermaid
graph TB
    subgraph FACTORY_APP["esp32s3_8048s070c_factory_app"]
        subgraph INPUT_MOD["esp32s3_8048s070c_factory_app_input - este módulo"]
            BTN2["buttons.c"]
            ENC2["encoder.c"]
            TCH2["touch.c"]
            BUZ2["buzzer.c"]
        end

        subgraph MAIN_MOD["esp32s3_8048s070c_factory_app_main"]
            AM["app_main()"]
            DM["dispatch_button()"]
            MV["menu_move()"]
            EA["execute_selected_action()"]
        end

        subgraph DISP_MOD["esp32s3_8048s070c_factory_app_display"]
            DBH["draw_button_hints()"]
            DBHP["draw_button_hint_pressed()"]
        end

        subgraph STOR_MOD["esp32s3_8048s070c_factory_app_storage"]
            SD["sdcard_mount / sdcard_unmount"]
        end
    end

    AM -->|"secuencia de inicio"| INPUT_MOD
    BTN2 -->|"button_id_t"| AM
    ENC2 -->|"int clicks"| AM
    TCH2 -->|"touch_point_t"| AM
    AM --> DM
    DM --> MV
    DM --> EA
    EA --> SD
    AM -->|"restaurar modo normal"| DBH
    AM -->|"respuesta al pulsar"| DBHP
    AM -->|"retroalimentación audible"| BUZ2
```

**Orden de inicialización en `app_main()`:**

1. `restore_otadata_from_backup()` — gestión de particiones
2. Inicialización de la pantalla (`ek9716_init`, `gfx_init`)
3. `buttons_init()`
4. `encoder_init()`
5. `touch_init()`
6. `buzzer_init()`
7. Construcción del menú + `draw_menu()`
8. Entrada en el bucle principal de sondeo

**Ciclo de sondeo del bucle principal (~100 ms):**

| Paso | Llamada | ¿Bloqueante? | Notas |
|---|---|---|---|
| 1 | `encoder_read()` | No | Se comprueba primero para mantener el codificador receptivo |
| 2 | `button_wait_press(100)` | Sí, hasta 100 ms | Cede la CPU mediante `vTaskDelay` durante todo el tiempo |
| 3 | `touch_read()` | No | Detección de flanco de subida mediante `touch_was_pressed` |

---

## 8. Referencia de configuración de hardware

Todas las asignaciones de pines están definidas en `hw_config.h` (no forma parte de este módulo). La tabla siguiente refleja los valores vigentes para esta placa:

| Macro | Valor en esta placa | Controlador |
|---|---|---|
| `BUTTON_1_PIN` | `GPIO_NUM_NC` | `buttons.c` |
| `BUTTON_2_PIN` | `GPIO_NUM_NC` | `buttons.c` |
| `BUTTON_3_PIN` | `GPIO_NUM_NC` | `buttons.c` |
| `ENCODER_A_PIN` | `GPIO_NUM_NC` | `encoder.c` |
| `ENCODER_B_PIN` | `GPIO_NUM_NC` | `encoder.c` |
| `BUZZER_PIN` | `GPIO_NUM_NC` | `buzzer.c` |
| `TOUCH_I2C_PORT_IDX` | definido por la placa | `touch.c` |
| `TOUCH_I2C_SDA_PIN` | definido por la placa | `touch.c` |
| `TOUCH_I2C_SCL_PIN` | definido por la placa | `touch.c` |
| `TOUCH_I2C_FREQ_HZ` | definido por la placa | `touch.c` |
| `TOUCH_I2C_ADDR_LIST` | definido por la placa | `touch.c` |
| `TOUCH_RST_PIN` | definido por la placa | `touch.c` |
| `TOUCH_IRQ_PIN` | definido por la placa | `touch.c` |
| `SCREEN_WIDTH` | 800 | `touch.c` — destino de reescalado |
| `SCREEN_HEIGHT` | 480 | `touch.c` — destino de reescalado |

**Documentación relacionada:**

- Interfaces compartidas de los componentes GT911 e I2C → [`touch_drivers`](touch_drivers.md), [`bus_drivers`](bus_drivers.md)
- Menú de recuperación que consume la salida de este módulo → [`esp32s3_8048s070c_factory_app_main`](esp32s3_8048s070c_factory_app_main.md)
- Primitivas de pantalla usadas para renderizar las superposiciones de indicación de botones → [`esp32s3_8048s070c_factory_app_display`](esp32s3_8048s070c_factory_app_display.md)
- Módulo principal de la aplicación de fábrica → [`esp32s3_8048s070c_factory_app`](esp32s3_8048s070c_factory_app.md)
- Módulo de entrada equivalente en la placa del mando PiBot → [`pibot_pendant_v1_0_factory_app_input`](pibot_pendant_v1_0_factory_app_input.md)
