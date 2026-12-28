---
title: "pibot_pendant_v1_0_factory_app_input"
---

# pibot\_pendant\_v1\_0\_factory\_app\_input

Subsistema de entrada para la aplicación de fábrica/recuperación del PiBot Pendant v1.0. Ofrece
controladores basados en sondeo para todos los periféricos de entrada físicos—tres botones
pulsadores, un codificador rotatorio cuadratural, una pantalla táctil capacitiva y un zumbador para la
retroalimentación táctil—construidos directamente sobre las primitivas de ESP-IDF, sin colas de RTOS,
ISRs ni las abstracciones que utiliza el BSP de producción.

---

## Tabla de contenidos

1. [Propósito y alcance](#1-propósito-y-alcance)
2. [Contexto en la aplicación de fábrica](#2-contexto-en-la-aplicación-de-fábrica)
3. [Arquitectura del módulo](#3-arquitectura-de-módulos)
4. [Referencia de componentes](#4-referencia-de-componentes)
   - 4.1 [Botones](#41-botones)
   - 4.2 [Codificador rotatorio](#42-codificador-rotatorio)
   - 4.3 [Controlador táctil](#43-controlador-táctil)
   - 4.4 [Zumbador](#44-zumbador)
5. [Tipos de datos](#5-tipos-de-datos)
6. [Flujo de eventos de entrada](#6-flujo-de-eventos-de-entrada)
7. [Mapeo de hardware](#7-mapeo-de-hardware)
8. [Decisiones de diseño](#8-decisiones-de-diseño)
9. [Módulos relacionados](#9-módulos-relacionados)

---

## 1. Propósito y alcance

La aplicación de fábrica/recuperación se ejecuta de forma independiente al firmware del mando principal.
Su propósito es la validación del hardware, la gestión de particiones OTA y las actualizaciones de
firmware basadas en tarjeta SD. Dado que debe funcionar incluso cuando el firmware principal está ausente
o dañado, no puede depender del BSP de alto nivel ni de la pila de controladores del firmware principal.

Este módulo de entrada proporciona el mínimo absoluto necesario para accionar los controles físicos del
mando durante una sesión de fábrica:

| Periférico | Archivo | Propósito |
|---|---|---|
| Botones pulsadores (×3) | `buttons.c` | Navegación por el menú, confirmación de acciones |
| Codificador rotatorio | `encoder.c` | Desplazamiento de listas, ajuste de valores |
| Panel táctil FT6336U | `touch.c / touch.h` | Interacción con el menú mediante toques |
| Zumbador pasivo | `buzzer.c` | Retroalimentación audible ante las acciones del usuario |

Los cuatro controladores son **solo de sondeo**. No se utilizan rutinas de servicio de interrupción,
grupos de eventos de FreeRTOS ni búferes circulares. El bucle principal de la aplicación en
[`pibot_pendant_v1_0_factory_app_main`](pibot_pendant_v1_0_factory_app_main.md)
llama a cada controlador directamente.

---

## 2. Contexto en la aplicación de fábrica

```mermaid
graph TD
    subgraph pibot_pendant_v1_0_factory_app["pibot_pendant_v1_0_factory_app"]
        MAIN["main.c\n(app_main / bucle de menú)"]
        INPUT["**módulo de entrada** ← está aquí\nbotones · encoder · táctil · zumbador"]
        DISPLAY["módulo de pantalla\ngfx · ili9341"]
        STORAGE["módulo de almacenamiento\nsdcard"]
        TOOLS["herramientas\nflash_all · flash_factory\ngenerate_font · snap2png"]
    end

    MAIN -->|llamadas| INPUT
    MAIN -->|llamadas| DISPLAY
    MAIN -->|llamadas| STORAGE

    subgraph Hardware
        BTN["Botones\n(GPIO, activo-bajo)"]
        ENC["Encoder\n(PCNT en cuadratura)"]
        TCH["Táctil\n(FT6336U / I2C)"]
        BZR["Zumbador\n(GPIO bit-bang)"]
        LCD["LCD ILI9341\n(SPI)"]
        SD["Tarjeta SD\n(SPI)"]
    end

    INPUT -->|Sondeo de GPIO| BTN
    INPUT -->|Lectura de PCNT| ENC
    INPUT -->|Lectura de I2C| TCH
    INPUT -->|Conmutación de GPIO| BZR
    DISPLAY --> LCD
    STORAGE --> SD

    subgraph BOOTLOADER["Bootloader personalizado\n(pibot_pendant_v1_0_bootloader)"]
        BL_HOOKS["hooks.c\nbeep_short / beep_confirm\nbackup_and_erase_otadata"]
    end

    BL_HOOKS -.->|misma técnica bit-bang| BZR
```

La propia aplicación de fábrica se encuentra en `boards/pibot_pendant_v1_0/Factory/` y se compila
como un proyecto ESP-IDF completamente independiente del firmware principal del mando. Comparte
**las definiciones de pines de hardware** (`hw_config.h`) con los hooks del bootloader, pero no tiene
ninguna dependencia en tiempo de compilación del árbol de código fuente del firmware principal.

---

## 3. Arquitectura de módulos

### 3.1 Estructura estática

```mermaid
classDiagram
    class buttons {
        -gpio_num_t btn_pins[3]
        +buttons_init() void
        +button_is_pressed(button_id_t) bool
        +button_wait_press(timeout_ms) button_id_t
    }

    class encoder {
        -pcnt_unit_handle_t s_pcnt_unit
        -bool s_initialized
        +encoder_init() esp_err_t
        +encoder_read() int
    }

    class touch {
        -bool s_initialized
        -touch_write_byte(reg, data) esp_err_t
        -touch_read_registers(reg, data, len) esp_err_t
        +touch_init() void
        +touch_read() touch_point_t
    }

    class touch_point_t {
        +bool pressed
        +int16_t x
        +int16_t y
    }

    class buzzer {
        +buzzer_init() void
        +buzzer_beep_short() void
    }

    touch --> touch_point_t : devuelve
    buttons --> button_id_t : usa enum
```

### 3.2 Mapa de dependencias de periféricos

```mermaid
graph LR
    subgraph "ESP-IDF Periféricos"
        GPIO["driver/gpio"]
        PCNT["driver/pulse_cnt"]
        I2C["driver/i2c"]
        ROM["esp_rom_sys"]
    end

    subgraph "FreeRTOS"
        TASK["freertos/task\n(vTaskDelay)"]
    end

    subgraph "Configuración de la placa"
        HW["hw_config.h\n(asignación de pines)"]
        LOG["factory_log.h\n(macro FACTORY_LOGD)"]
    end

    buttons --> GPIO
    buttons --> TASK
    buttons --> HW

    encoder --> PCNT
    encoder --> GPIO
    encoder --> HW
    encoder --> LOG

    touch --> I2C
    touch --> TASK
    touch --> HW
    touch --> LOG

    buzzer --> GPIO
    buzzer --> ROM
    buzzer --> HW
```

---

## 4. Referencia de componentes

### 4.1 Botones

**Archivo:** `boards/pibot_pendant_v1_0/Factory/main/buttons.c`

#### Descripción general

Gestiona tres botones pulsadores táctiles (BTN_1, BTN_2, BTN_3). Los botones están conectados
**en activo bajo**: el GPIO lee `0` cuando se pulsan y `1` cuando se sueltan. Las resistencias
pull-up internas están activadas; no se necesitan resistencias externas.

#### Inicialización

```c
void buttons_init(void);
```

Configura `BUTTON_1_PIN`, `BUTTON_2_PIN` y `BUTTON_3_PIN` (de `hw_config.h`)
como entradas con pull-up activado y sin interrupciones.

**Configuración de GPIO aplicada:**

| Campo | Valor |
|---|---|
| mode | `GPIO_MODE_INPUT` |
| pull_up_en | `GPIO_PULLUP_ENABLE` |
| pull_down_en | `GPIO_PULLDOWN_DISABLE` |
| intr_type | `GPIO_INTR_DISABLE` |

#### API

```c
bool button_is_pressed(button_id_t btn);
```

Devuelve `true` si el GPIO de `btn` lee `0` (activo en bajo). Devuelve `false`
inmediatamente si `btn` está fuera del rango válido (`BTN_1`–`BTN_3`).

---

```c
button_id_t button_wait_press(uint32_t timeout_ms);
```

Llamada bloqueante. Sondea los tres botones a intervalos de 20 ms, aplicando un
rebote (debounce) de 50 ms en la detección. Espera a que el botón se **suelte**
antes de devolver el control, y después añade un segundo debounce de 50 ms tras
el soltado.

| `timeout_ms` | Comportamiento |
|---|---|
| `0` | Espera indefinidamente |
| `> 0` | Devuelve `BTN_NONE` tras ese número de milisegundos si no se produce ninguna pulsación |

#### Diagrama de temporización de los botones

```mermaid
sequenceDiagram
    participant Caller
    participant Poller as Tarea de sondeo
    participant GPIO as Pin GPIO

    Caller->>Poller: button_wait_press(timeout_ms)
    loop sondear cada 20 ms
        Poller->>GPIO: gpio_get_level()
        GPIO-->>Poller: HIGH (sin pulsar)
    end
    Poller->>GPIO: gpio_get_level()
    GPIO-->>Poller: LOW (pulsación detectada)
    Poller->>Poller: vTaskDelay 50 ms antirrebote
    Poller->>GPIO: gpio_get_level()
    GPIO-->>Poller: LOW (confirmado)
    loop esperar la liberación, sondear cada 20 ms
        Poller->>GPIO: gpio_get_level()
        GPIO-->>Poller: LOW (aún mantenido)
    end
    Poller->>GPIO: gpio_get_level()
    GPIO-->>Poller: HIGH (liberado)
    Poller->>Poller: vTaskDelay 50 ms antirrebote posterior a la liberación
    Poller-->>Caller: button_id_t BTN_1 / BTN_2 / BTN_3
```

---

### 4.2 Codificador rotatorio

**Archivo:** `boards/pibot_pendant_v1_0/Factory/main/encoder.c`

#### Descripción general

Implementa la decodificación en cuadratura del codificador rotatorio del mando mediante el
periférico **PCNT** (Pulse Counter) del ESP32. Funciona completamente por sondeo: el hardware
acumula los conteos de forma autónoma y la aplicación lee los clics acumulados a demanda.

#### Constantes de configuración

| Constante | Valor | Notas |
|---|---|---|
| `PULSES_PER_DETENT` | `4` | Ajustar si la rotación se siente demasiado sensible o demasiado lenta |
| Límite superior | `1000` | Límite de saturación de PCNT |
| Límite inferior | `-1000` | Límite de saturación de PCNT |
| Filtro de glitches | `1000 ns` | Coincide con el ajuste del firmware principal en el BSP de producción |

#### Inicialización

```c
esp_err_t encoder_init(void);
```

Configura una unidad PCNT con dos canales para una decodificación completa en cuadratura:

- **Canal A** — detecta los flancos en `ENCODER_A_PIN` y usa `ENCODER_B_PIN` como nivel
- **Canal B** — detecta los flancos en `ENCODER_B_PIN` y usa `ENCODER_A_PIN` como nivel

Ambos canales se configuran con las acciones estándar en cuadratura (aumento en una dirección de flanco, disminución en la otra, invertidas según el nivel del pin opuesto). Las resistencias de pull-up internas de los GPIO están activadas; no hay resistencias de pull-up externas en la placa.

Devuelve `ESP_OK` si todo es correcto; llama internamente a `ESP_ERROR_CHECK` ante cualquier fallo de la API de PCNT.

#### Lectura de clics

```c
int encoder_read(void);
```

Lee el conteo de la unidad PCNT, lo divide entre `PULSES_PER_DETENT` para obtener **clics de detente** enteros, limpia el contador y devuelve el número de clics. Devuelve `0` si no se ha inicializado o si no ha habido movimiento desde la última llamada.

> **Nota:** Los pulsos restantes (inferiores a un detente completo) se descartan en cada lectura. Esto evita la acumulación de deriva con las tasas de sondeo típicas de 100 ms. La contrapartida es insignificante dada la resolución física de detente del codificador.

#### Diagrama de decodificación en cuadratura

```mermaid
stateDiagram-v2
    direction LR
    [*] --> Idle

    Idle --> CW_Step : Un flanco de subida, B está a HIGH
    CW_Step --> Idle : El contador de PCNT se incrementa

    Idle --> CCW_Step : Un flanco de subida, B está a LOW
    CCW_Step --> Idle : El contador de PCNT se decrementa

    note right of CW_Step
        Un detente completo = 4 flancos de PCNT
        encoder_read() devuelve
        el contador acumulado dividido entre 4
        y luego limpia el contador
    end note
```

---

### 4.3 Controlador táctil

**Archivos:** `boards/pibot_pendant_v1_0/Factory/main/touch.c`,  
`boards/pibot_pendant_v1_0/Factory/main/touch.h`

#### Descripción general

Proporciona una interfaz mínima de sondeo al controlador táctil capacitivo
**FT6336U** mediante I2C. El modo de interrupción se desactiva deliberadamente
para mantener la aplicación de fábrica autónoma y sin interrupciones. Las
coordenadas se devuelven en el espacio de píxeles de la pantalla, sin
transformaciones de intercambio ni inversión necesarias para esta placa.

#### Inicialización

```c
void touch_init(void);
```

Configura el bus maestro I2C en `TOUCH_I2C_PORT_IDX` usando `TOUCH_SDA_PIN` y
`TOUCH_SCL_PIN` a `TOUCH_I2C_FREQ_HZ` (todos ellos de `hw_config.h`). Las
resistencias de pull-up internas se activan en las líneas SDA y SCL.

Tras la instalación del bus, se configuran cuatro registros del FT6336U:

| Registro | Dirección | Valor escrito | Efecto |
|---|---|---|---|
| `FT6336U_DEVICE_MODE` | `0x00` | `0x00` | Modo de funcionamiento normal |
| `FT6336U_THRESHHOLD` | `0x80` | `40` | Umbral de detección táctil |
| `FT6336U_TOUCHRATE_ACTIVE` | `0x88` | `0x0E` | Tasa de informe activa |
| `FT6336U_INTERRUPT_MODE` | `0xA4` | `0` | **Modo de sondeo** (interrupciones desactivadas) |

#### Lectura del estado táctil

```c
touch_point_t touch_read(void);
```

Lee 5 bytes a partir del registro `0x02` (número de toques + coordenadas del
primer punto táctil). Devuelve un `touch_point_t` con `pressed = false` y
`x = y = -1` cuando:

- El controlador no está inicializado
- La transacción I2C falla (tiempo de espera de 50 ms)
- No se detecta ningún toque (`touch_points == 0`)
- El número de toques es ≥ 6 (indica un error de lectura o datos incorrectos)

Con un toque válido, las coordenadas se extraen como:

```
x = ((buf[1] & 0x0F) << 8) | buf[2]   // high nibble of byte 1 + full byte 2
y = ((buf[3] & 0x0F) << 8) | buf[4]   // high nibble of byte 3 + full byte 4
```

#### Secuencia de comunicación I2C

```mermaid
sequenceDiagram
    participant APP as touch_read()
    participant I2C as Maestro I2C
    participant FT as FT6336U

    APP->>I2C: escritura+lectura a partir del registro 0x02
    I2C->>FT: START + dirección del dispositivo (W) + 0x02
    FT-->>I2C: ACK
    I2C->>FT: REPEATED START + dirección del dispositivo (R)
    FT-->>I2C: buf[0] touch_count
    FT-->>I2C: buf[1] xH + event_flag
    FT-->>I2C: buf[2] xL
    FT-->>I2C: buf[3] yH + touch_id
    FT-->>I2C: buf[4] yL
    I2C-->>APP: 5 bytes (timeout de 50 ms)
    APP->>APP: decodificar x, y si touch_count está en [1..5]
    APP-->>APP: devolver touch_point_t
```

### 4.4 Zumbador

**Archivo:** `boards/pibot_pendant_v1_0/Factory/main/buzzer.c`

#### Descripción general

Controla un zumbador piezoeléctrico pasivo mediante **bit-banging de GPIO**. No se
utiliza ningún periférico PWM (LEDC), lo que mantiene la implementación mínima y
compatible con cualquier GPIO libre. La misma técnica se emplea en los hooks del
bootloader personalizado
([`pibot_pendant_v1_0_bootloader`](pibot_pendant_v1_0_bootloader.md): `beep_short`
/ `beep_confirm`).

#### Configuración

| Constante | Valor | Notas |
|---|---|---|
| `BEEP_FREQ_HZ` | `2700 Hz` | Frecuencia audible de rango medio para piezos pequeños |
| `BEEP_DURATION_MS` | `40 ms` | Suficientemente corto para no resultar intrusivo |
| Semiperiodo | `~185 µs` | `1 000 000 / (2 × 2700)` |
| Ciclos totales | `108` | `2700 Hz × 0.040 s` |

#### Inicialización

```c
void buzzer_init(void);
```

Configura `BUZZER_PIN` (en `hw_config.h`) como una salida GPIO push-pull y la deja
a nivel bajo (estado de silencio).

#### Pitido

```c
void buzzer_beep_short(void);
```

Genera una onda cuadrada de 40 ms a 2700 Hz alternando el pin GPIO y llamando a
`esp_rom_delay_us()` entre cada alternancia. Se trata de una llamada **bloqueante con
espera activa**.

Es aceptable en la aplicación de fábrica porque:
1. La aplicación es de un solo hilo: no se ejecutan tareas concurrentes de LVGL ni
   tareas críticas de FreeRTOS durante la retroalimentación.
2. Una latencia de 40 ms en la retroalimentación de botones/codificador es
   imperceptible para el operador.

#### Diagrama de la señal del zumbador

```mermaid
sequenceDiagram
    participant Caller
    participant GPIO as BUZZER_PIN

    Caller->>GPIO: buzzer_beep_short()
    loop 108 ciclos (40ms en total)
        GPIO->>GPIO: gpio_set_level HIGH
        Note over GPIO: esp_rom_delay_us(185µs)
        GPIO->>GPIO: gpio_set_level LOW
        Note over GPIO: esp_rom_delay_us(185µs)
    end
    GPIO-->>Caller: devuelve (el pin permanece en LOW / en silencio)
```

---

## 5. Tipos de datos

### `touch_point_t`

Definido en `touch.h`:

```c
typedef struct {
    bool    pressed;   // true if a touch is currently detected
    int16_t x;         // x-coordinate in screen pixels (-1 if not pressed)
    int16_t y;         // y-coordinate in screen pixels (-1 if not pressed)
} touch_point_t;
```

### `button_id_t` (enum, definido en `buttons.h`)

| Valor | Significado |
|---|---|
| `BTN_NONE` | Ningún botón pulsado / tiempo de espera agotado |
| `BTN_1` | Primer botón físico |
| `BTN_2` | Segundo botón físico |
| `BTN_3` | Tercer botón físico |

---

## 6. Flujo de eventos de entrada

El bucle principal en `main.c` (`app_main`) sondea el módulo de entrada en cada
iteración. El diagrama siguiente muestra cómo los cuatro subsistemas alimentan el menú
y el despacho de acciones de la aplicación de fábrica:

```mermaid
flowchart TD
    START([iteración del bucle de app_main])

    START --> RD_ENC[encoder_read\ndevuelve el número de clics]
    START --> RD_TCH[touch_read\ndevuelve touch_point_t]
    START --> BTN_CHK[button_is_pressed / button_wait_press]

    RD_ENC -->|clicks != 0| MENU_MOVE[menu_move\ndesplaza la selección arriba/abajo]
    RD_TCH -->|pressed = true| HIT_TEST[touch_hint_hit_test\nmapear las coordenadas de la pantalla a la zona del botón]
    BTN_CHK -->|BTN_1/2/3| DISPATCH[dispatch_button\nmapear el ID del botón a la acción]

    HIT_TEST -->|ID del botón virtual| DISPATCH
    MENU_MOVE --> DRAW[draw_menu\nactualiza la pantalla]
    DISPATCH --> EXECUTE[execute_selected_action\nActualización SD / arranque OTA / etc.]

    EXECUTE --> BUZZ[buzzer_beep_short\nConfirmación audible]
    EXECUTE --> DRAW

    DRAW --> START
```

## 7. Mapeo de hardware

Todas las asignaciones de pines están centralizadas en `hw_config.h`. La tabla
siguiente lista los nombres lógicos a los que hace referencia este módulo:

| Controlador | Símbolo de `hw_config.h` | Periférico |
|---|---|---|
| `buttons.c` | `BUTTON_1_PIN` | Entrada GPIO, pull-up interno |
| `buttons.c` | `BUTTON_2_PIN` | Entrada GPIO, pull-up interno |
| `buttons.c` | `BUTTON_3_PIN` | Entrada GPIO, pull-up interno |
| `encoder.c` | `ENCODER_A_PIN` | Entrada de flanco PCNT + pull-up GPIO |
| `encoder.c` | `ENCODER_B_PIN` | Entrada de nivel PCNT + pull-up GPIO |
| `touch.c` | `TOUCH_SDA_PIN` | I2C SDA, pull-up interno |
| `touch.c` | `TOUCH_SCL_PIN` | I2C SCL, pull-up interno |
| `touch.c` | `TOUCH_I2C_PORT_IDX` | Número de bus I2C (0 o 1) |
| `touch.c` | `TOUCH_I2C_ADDR_HEX` | Dirección I2C de 7 bits FT6336U |
| `touch.c` | `TOUCH_I2C_FREQ_HZ` | Velocidad de reloj I2C |
| `buzzer.c` | `BUZZER_PIN` | Salida GPIO push-pull |

> Para conocer los valores de pines oficiales y el esquema de la placa, consulte
> [`docs/hardware/pibot-cnc-pendant-hardware-documentation.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/hardware/pibot-cnc-pendant-hardware-documentation.md).

---

## 8. Decisiones de diseño

### Sondeo frente a interrupciones

Toda la entrada se sondea de forma deliberada. La app de fábrica ejecuta un bucle
cooperativo sencillo; no es necesaria la arquitectura basada en interrupciones y
colas de eventos que utiliza el BSP en producción
([`pibot_pendant_v1_0_bsp`](pibot_pendant_v1_0_bsp.md)). El sondeo elimina la
complejidad de las ISR y reduce el riesgo de problemas de pila o de prioridades
que podrían desestabilizar el entorno de recuperación.

### Sin LVGL, sin controladores de alto nivel

El BSP en producción conecta los botones, el codificador y la pantalla táctil al
sistema `indev` de LVGL mediante los callbacks `button_read_cb`,
`encoder_read_cb`, `potentiometer_read_cb`, `switch_read_cb` y `touch_read_cb`.
La app de fábrica se salta todo esto y controla los periféricos directamente en
crudo, eliminando por completo la dependencia de LVGL.

### PCNT para el codificador, no software puro

Aunque el sondeo es el enfoque general, el **periférico PCNT** sigue
utilizándose para el codificador, porque un conteo cuadraturado por software con
intervalos de sondeo de 20–100 ms perdería rotaciones rápidas. PCNT cuenta de
forma continua en hardware y el conteo se lee simplemente cuando la aplicación lo
necesita: lo mejor de ambos mundos para una arquitectura de sondeo. El filtro de
glitches (1 µs) se mantiene deliberadamente idéntico al ajuste del BSP en
producción.

### Buzzer por bit-banging

El uso de bucles de espera activa con `esp_rom_delay_us` en lugar de LEDC/PWM
evita consumir un canal de temporizador PWM y mantiene el buzzer totalmente
independiente de la disponibilidad de cualquier recurso de temporizador en el
momento de la fabricación. La duración bloqueante de 40 ms es aceptable porque no
existen tareas de interfaz en paralelo.  
Véase también el enfoque idéntico en
[`pibot_pendant_v1_0_bootloader`](pibot_pendant_v1_0_bootloader.md) (`beep_short`
/ `beep_confirm` / `buzzer_tone` en `hooks.c`).

### Transferencia directa de coordenadas táctiles

El FT6336U de esta placa está orientado físicamente de modo que las coordenadas
I2C en crudo se corresponden directamente con las coordenadas de píxeles de la
pantalla, sin intercambio ni inversión. Se indica de forma explícita en `touch.c`
para evitar que futuros mantenedores añadan transformaciones innecesarias. El
`touch_ft6336u_def.h` en producción de esta placa utiliza los mismos valores
predeterminados por el mismo motivo.

### Antirrebote mínimo

El antirrebote de doble muestreo de 50 ms de `button_wait_press` (confirmación de
la pulsación + estabilización tras la liberación) se validó con los botones
mecánicos del mando. El codificador no necesita antirrebote por software porque
el filtro de glitches de 1 µs del PCNT gestiona el ruido eléctrico a nivel de
hardware.

---

## 9. Módulos relacionados

| Módulo | Relación |
|---|---|
| [`pibot_pendant_v1_0_factory_app_main`](pibot_pendant_v1_0_factory_app_main.md) | **Consumidor** — llama a los cuatro controladores desde el bucle de eventos `app_main`; despacha los eventos mediante `dispatch_button`, `touch_hint_hit_test` y `encoder_read` |
| [`pibot_pendant_v1_0_factory_app_display`](pibot_pendant_v1_0_factory_app_display.md) | **Hermano** — la pantalla se actualiza (`draw_menu`, `show_status`) después de procesar los eventos de entrada |
| [`pibot_pendant_v1_0_factory_app_storage`](pibot_pendant_v1_0_factory_app_storage.md) | **Hermano** — las acciones de montaje/desmontaje de la tarjeta SD se activan con eventos de botón y táctiles |
| [`pibot_pendant_v1_0_bootloader`](pibot_pendant_v1_0_bootloader.md) | **Implementación paralela** — el `hooks.c` del bootloader utiliza la misma técnica de buzzer por bit-banging y lee el mismo GPIO del botón para decidir si borrar los datos OTA al arrancar |
| [`pibot_pendant_v1_0_bsp`](pibot_pendant_v1_0_bsp.md) | **Equivalente en producción** — conecta los mismos periféricos de hardware con el `indev` de LVGL mediante `button_read_cb`, `encoder_read_cb`, `touch_read_cb`, `potentiometer_read_cb` y `switch_read_cb` |
| [`physical_inputs`](physical_inputs.md) | **Abstracción de hardware subyacente** — configuraciones `phy_encoder`, `phy_buttons`, `phy_switch` y `phy_potentiometer` utilizadas por el BSP en producción (no las utiliza la app de fábrica) |
| [`buzzer`](buzzer.md) | **Pila de buzzer en producción** — `hardware/common/drivers/buzzer/` + `esp3d_sound.h` (módulo de sonido) utilizados por el firmware principal; la app de fábrica usa su propia implementación más simple y autónoma |
