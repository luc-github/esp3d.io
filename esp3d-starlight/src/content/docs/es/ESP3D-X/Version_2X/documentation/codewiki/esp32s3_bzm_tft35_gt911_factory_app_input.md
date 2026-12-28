---
title: "esp32s3_bzm_tft35_gt911_factory_app_input"
---

# esp32s3_bzm_tft35_gt911_factory_app_input

## Introducción

El módulo `esp32s3_bzm_tft35_gt911_factory_app_input` es el **subsistema de entrada** de la aplicación de fábrica/recuperación ESP32-S3 BZM TFT3.5 GT911. Proporciona todos los mecanismos de interacción con el usuario que utiliza el menú de recuperación de la app de fábrica, que se ejecuta sin LVGL ni ningún marco de GUI.

El módulo agrupa cuatro fuentes de entrada distintas —botones pulsadores físicos, un codificador rotatorio, una pantalla táctil capacitiva (GT911, I2C) y un zumbador para la retroalimentación audible— detrás de una abstracción unificada `button_id_t`. Todos los controladores comparten un **patrón de protección GPIO_NUM_NC**: cuando una variante de placa omite un periférico (pin definido como `GPIO_NUM_NC`), el controlador correspondiente se convierte silenciosamente en un no-op, lo que permite que el mismo árbol de código destino placas con o sin controles físicos.

Este módulo es hermano de los submódulos de pantalla y de almacenamiento dentro de la aplicación de fábrica. Para conocer la app de fábrica en general y su contexto de bootloader, consulte [esp32s3_bzm_tft35_gt911_factory_app.md](esp32s3_bzm_tft35_gt911_factory_app.md). Para la capa de entrada del BSP y de LVGL utilizada por el firmware principal (no la app de fábrica), consulte [esp32s3_bzm_tft35_gt911_bsp.md](esp32s3_bzm_tft35_gt911_bsp.md). Para los controladores de periféricos de hardware compartidos que este módulo encapsula, consulte [Hardware_Peripheral_Drivers.md](Hardware_Peripheral_Drivers.md).

---

## Arquitectura del módulo

```mermaid
graph TD
    subgraph esp32s3_bzm_tft35_gt911_factory_app_input["esp32s3_bzm_tft35_gt911_factory_app_input"]
        BUTTONS["buttons.c\nControlador de botón físico"]
        ENCODER["encoder.c\nControlador de codificador rotatorio"]
        TOUCH["touch.c / touch.h\nControlador táctil GT911"]
        BUZZER["buzzer.c\nControlador de retroalimentación del zumbador"]
    end

    MAIN["main.c\n(Bucle principal de la app de fábrica)"]

    BUTTONS --> |"button_id_t"| MAIN
    ENCODER --> |"int (clics)"| MAIN
    TOUCH   --> |"touch_point_t"| MAIN
    MAIN    --> |"buzzer_beep_short()"| BUZZER

    subgraph SharedHW["Controladores de hardware compartidos"]
        GT911["touch_gt911\n(hardware/common/drivers)"]
        I2C["bus_i2c\n(hardware/common/drivers)"]
        PCNT["ESP-IDF PCNT\n(controlador pulse_cnt)"]
        GPIO["ESP-IDF GPIO\n(controlador gpio)"]
    end

    TOUCH   --> I2C
    TOUCH   --> GT911
    ENCODER --> PCNT
    BUTTONS --> GPIO
    BUZZER  --> GPIO
```

---

## Desglose de componentes

### 1. Controlador de botones (`buttons.c`)

Gestiona tres botones físicos pulsadores (BTN_1, BTN_2, BTN_3) configurados como entradas GPIO activas en nivel bajo con resistencias de pull-up internas. Ofrece tanto una sondeo no bloqueante como una espera bloqueante de pulsación con un tiempo de espera configurable.

**Decisiones de diseño clave:**
- El rebote (debounce) es de 50 ms, aplicado mediante `vTaskDelay` tras la detección inicial del flanco.
- `button_wait_press()` sondea en intervalos de 20 ms y espera a que se suelte el botón antes de devolver el control, lo que evita eventos de repetición espurios.
- `pin_bit()` es una función auxiliar que llama a `GPIO_IS_VALID_GPIO()` en tiempo de ejecución para construir de forma segura la máscara de bits del pin; es necesario porque `GPIO_NUM_NC` es negativo y provocaría un error de desplazamiento en tiempo de compilación si se usara como literal.

| Símbolo | Propósito |
|---|---|
| `buttons_init()` | Configura los pines GPIO como INPUT con pull-up; no hace nada si todos los pines son `GPIO_NUM_NC` |
| `button_is_pressed(btn)` | Devuelve `true` si el GPIO del botón indicado lee nivel bajo (activo en nivel bajo) |
| `button_wait_press(timeout_ms)` | Sondeo bloqueante; devuelve `button_id_t` o `BTN_NONE` si se agota el tiempo de espera |
| `pin_bit(pin)` | Función auxiliar interna; devuelve `1ULL << pin` o `0` para pines no válidos |

```c
// Active-LOW detection: pressed = level 0
return gpio_get_level(btn_pins[btn]) == 0;
```

---

### 2. Controlador de codificador rotatorio (`encoder.c`)

Implementa el decodificado en cuadratura usando el periférico de hardware **PCNT (Pulse Counter)** del ESP32-S3. Dos canales (A y B) se configuran para contar los flancos de subida y de bajada en ambas fases, lo que permite una detección precisa de la dirección sin interrupciones por software.

**Decisiones de diseño clave:**
- Los límites del contador PCNT se fijan en ±1000 para evitar desbordes durante un solo intervalo de sondeo.
- Se aplica un filtro de glitches de 1000 ns (igual que el ajuste del BSP del firmware principal).
- `encoder_read()` convierte las cuentas brutas del PCNT en "clics de detente" usando `PULSES_PER_DETENT = 4`, limpia el contador después de leer y devuelve un entero con signo (positivo = CW, negativo = CCW).
- El controlador funciona totalmente por sondeo: no hay colas de FreeRTOS ni callbacks de ISR.

| Símbolo | Propósito |
|---|---|
| `encoder_init()` | Crea la unidad PCNT y dos canales; no hace nada si los pines del codificador son `GPIO_NUM_NC` |
| `encoder_read()` | Devuelve el número acumulado de clics con signo desde la última llamada; siempre `0` si no se ha inicializado |

```c
// Quadrature: edge on A, level on B (and vice versa for channel B)
pcnt_channel_set_edge_action(chan_a,
    PCNT_CHANNEL_EDGE_ACTION_DECREASE, PCNT_CHANNEL_EDGE_ACTION_INCREASE);
pcnt_channel_set_level_action(chan_a,
    PCNT_CHANNEL_LEVEL_ACTION_KEEP, PCNT_CHANNEL_LEVEL_ACTION_INVERSE);
```

---

### 3. Controlador táctil (`touch.c` / `touch.h`)

Un envoltorio de sondeo ligero sobre el controlador de hardware compartido `touch_gt911` (de `hardware/common/drivers/touch_gt911`). El GT911 es un controlador táctil capacitivo conectado por I2C; calibra internamente las coordenadas a la resolución nativa del panel mediante indicadores de intercambio/inversión almacenados en su propia configuración, por lo que no se necesita ningún reescalado adicional en este envoltorio de la aplicación de fábrica.

**Decisiones de diseño clave:**
- Reutiliza exactamente el mismo componente `touch_gt911` que el BSP del firmware principal, lo que reduce la carga de mantenimiento.
- El controlador compartido `bus_i2c` se encarga de la inicialización del bus I2C.
- Los indicadores de transformación de coordenadas (`swap_xy`, `invert_x`, `invert_y`) proceden de las macros de `hw_config.h`, lo que mantiene este archivo independiente de la placa.
- Devuelve `pressed=false, x=-1, y=-1` cuando no está inicializado o no se ha tocado la pantalla.

| Símbolo | Propósito |
|---|---|
| `touch_point_t` | Estructura: `bool pressed`, `int16_t x`, `int16_t y` |
| `touch_init()` | Inicializa el bus I2C y el GT911; degrada de forma silenciosa en caso de error |
| `touch_read()` | Sondea el GT911 y devuelve un `touch_point_t`; no bloqueante |

```c
typedef struct {
    bool    pressed;
    int16_t x;
    int16_t y;
} touch_point_t;
```

---

### 4. Controlador del zumbador (`buzzer.c`)

Proporciona una respuesta audible breve mediante bit-banging de una onda cuadrada en el GPIO del zumbador. No se utiliza ningún periférico LEDC ni PWM: el controlador simplemente conmuta el GPIO en un bucle ajustado usando `esp_rom_delay_us()`.

**Decisiones de diseño clave:**
- Frecuencia: 2700 Hz, duración: 40 ms (108 ciclos).
- Se utiliza la misma técnica de bit-bang en el `hooks.c` del bootloader personalizado, por coherencia.
- `buzzer_beep_short()` es una llamada bloqueante durante sus ~40 ms de duración; esto es aceptable en el bucle principal de la app de fábrica, ya que solo se activa con una entrada explícita del usuario.
- `pin_bit()` se define localmente (mismo patrón que `buttons.c`) para la guarda de validación de la máscara de pines.

| Símbolo | Propósito |
|---|---|
| `buzzer_init()` | Configura el GPIO del zumbador como OUTPUT y lo deja en LOW; no hace nada si `BUZZER_PIN = GPIO_NUM_NC` |
| `buzzer_beep_short()` | Emite una onda cuadrada de 40 ms / 2700 Hz; no hace nada si el pin no es válido |
| `pin_bit(pin)` | Ayudante interno para la construcción segura de la máscara de GPIO |

---

## Flujo de datos

```mermaid
flowchart LR
    subgraph Hardware
        HW_BTN["Physical Buttons\n(GPIO, Active-LOW)"]
        HW_ENC["Rotary Encoder\n(PCNT, Quadrature)"]
        HW_TCH["GT911 Touch IC\n(I2C)"]
        HW_BUZ["Buzzer\n(GPIO, Bit-bang)"]
    end

    subgraph Input_Module["Módulo de entrada de la aplicación de fábrica"]
        BUTTONS["buttons.c"]
        ENCODER["encoder.c"]
        TOUCH["touch.c"]
        BUZZER["buzzer.c"]
    end

    subgraph Main_Loop["main.c - Bucle del menú de recuperación"]
        DISPATCH["dispatch_button()\nbtn_id → menu action"]
        HIT_TEST["touch_hint_hit_test()\n(x,y) → btn_id"]
        MENU_MOVE["menu_move()\nscroll menu"]
    end

    HW_BTN --> |"gpio_get_level()"| BUTTONS
    HW_ENC --> |"pcnt_unit_get_count()"| ENCODER
    HW_TCH --> |"touch_gt911_read()"| TOUCH
    BUTTONS --> |"button_id_t"| DISPATCH
    ENCODER --> |"±clics"| MENU_MOVE
    TOUCH   --> |"touch_point_t"| HIT_TEST
    HIT_TEST --> |"button_id_t"| DISPATCH
    DISPATCH --> |"acción de menú"| MENU_MOVE
    DISPATCH --> |"execute_selected_action()"| MENU_MOVE
    DISPATCH -.-> |"buzzer_beep_short()"| BUZZER
    BUZZER  --> |"conmutación de GPIO"| HW_BUZ
```

---

## Abstracción unificada `button_id_t`

Los tres mecanismos de entrada física (botones, codificador, táctil) se normalizan en la misma enumeración `button_id_t` antes de llegar a `dispatch_button()`:

```mermaid
graph LR
    subgraph Sources
        B1["Pin BTN_1\n(físico)"]
        B2["Pin BTN_2\n(físico)"]
        B3["Pin BTN_3\n(físico)"]
        ENC_CW["Codificador CW"]
        ENC_CCW["Codificador CCW"]
        TCH_LEFT["Táctil: zona izquierda"]
        TCH_MID["Táctil: zona central"]
        TCH_RIGHT["Táctil: zona derecha"]
    end

    subgraph Abstraction["button_id_t"]
        ID1["BTN_1 → Menú arriba"]
        ID2["BTN_2 → Menú abajo"]
        ID3["BTN_3 → Confirmar/Seleccionar"]
        NONE["BTN_NONE → Sin operación"]
    end

    B1        --> ID1
    ENC_CW    --> ID1
    TCH_LEFT  --> ID1
    B2        --> ID2
    ENC_CCW   --> ID2
    TCH_MID   --> ID2
    B3        --> ID3
    TCH_RIGHT --> ID3
```

La función `touch_hint_hit_test()` divide la parte inferior de la pantalla en tres columnas de igual ancho, cada una asignada a un botón virtual:

```c
// Columns: screen width / 3 each
if      (x < col_w)     // → BTN_1 (Up)
else if (x < 2 * col_w) // → BTN_2 (Down)
else                    // → BTN_3 (Select/OK)
```

---

## Secuencia de inicialización

```mermaid
sequenceDiagram
    participant AppMain as app_main()
    participant BTN as buttons.c
    participant ENC as encoder.c
    participant TCH as touch.c
    participant BUZ as buzzer.c
    participant I2C as bus_i2c
    participant GT911 as controlador touch_gt911
    participant PCNT as ESP-IDF PCNT
    participant GPIO as ESP-IDF GPIO

    AppMain->>BTN: buttons_init()
    BTN->>GPIO: gpio_config(btn_mask, INPUT, PULLUP)
    Note over BTN: Omitir por completo si todos los pines = GPIO_NUM_NC

    AppMain->>ENC: encoder_init()
    ENC->>PCNT: pcnt_new_unit(±1000 limits)
    ENC->>PCNT: pcnt_unit_set_glitch_filter(1000 ns)
    ENC->>PCNT: pcnt_new_channel(chan_a: edge=A, level=B)
    ENC->>PCNT: pcnt_new_channel(chan_b: edge=B, level=A)
    ENC->>PCNT: set_edge_action / set_level_action (decodificación en cuadratura)
    ENC->>GPIO: gpio_set_pull_mode(A, B → PULLUP_ONLY)
    ENC->>PCNT: pcnt_unit_enable / clear / start
    Note over ENC: Omitir por completo si los pines = GPIO_NUM_NC

    AppMain->>TCH: touch_init()
    TCH->>I2C: bus_i2c_init(port, SDA, SCL, freq)
    TCH->>GT911: touch_gt911_configure(config)
    Note over TCH: Retorna de forma silenciosa en caso de error de I2C o GT911

    AppMain->>BUZ: buzzer_init()
    BUZ->>GPIO: gpio_config(BUZZER_PIN, OUTPUT)
    BUZ->>GPIO: gpio_set_level(BUZZER_PIN, 0)
    Note over BUZ: Omitir por completo si BUZZER_PIN = GPIO_NUM_NC
```

---

## Flujo de sondeo del bucle principal

```mermaid
flowchart TD
    START([Iteración del bucle principal])
    SNAP{Snapshot\nenabled?}
    SNAP_CHK["snapshot_check()"]
    ENC_READ["encoder_read()"]
    ENC_ACT{clicks != 0?}
    MENU_UP["menu_move(-1) - Arriba"]
    MENU_DOWN["menu_move(+1) - Abajo"]
    BTN_WAIT["button_wait_press(100 ms)"]
    DISPATCH["dispatch_button(btn_id)"]
    TCH_READ["touch_read()"]
    TCH_NEW{pressed AND\nnot prev?}
    HIT_TEST["touch_hint_hit_test(x, y)"]
    VBTN{vbtn !=\nBTN_NONE?}
    FEEDBACK["draw_button_hint_pressed(vbtn)\nbuzzer_beep_short()\nvTaskDelay(80 ms)\ndraw_button_hints()"]
    DISPATCH2["dispatch_button(vbtn)"]
    UPDATE_PREV["touch_was_pressed = touch.pressed"]

    START --> SNAP
    SNAP -- sí --> SNAP_CHK --> ENC_READ
    SNAP -- no  --> ENC_READ
    ENC_READ --> ENC_ACT
    ENC_ACT -- CW / positivo --> MENU_UP --> BTN_WAIT
    ENC_ACT -- CCW / negativo --> MENU_DOWN --> BTN_WAIT
    ENC_ACT -- cero --> BTN_WAIT
    BTN_WAIT --> DISPATCH --> TCH_READ
    TCH_READ --> TCH_NEW
    TCH_NEW -- sí --> HIT_TEST --> VBTN
    VBTN -- sí --> FEEDBACK --> DISPATCH2 --> UPDATE_PREV
    VBTN -- no  --> UPDATE_PREV
    TCH_NEW -- no --> UPDATE_PREV
    UPDATE_PREV --> START
```

---

## Patrón de guarda GPIO

Los cuatro controladores comparten un mismo patrón de seguridad para gestionar placas en las que un periférico no está presente. Cuando un pin se define como `GPIO_NUM_NC` (−1) en `hw_config.h`, la guarda evita que se pase una máscara GPIO no válida a los controladores de ESP-IDF.

```c
// Safe pin-to-bitmask conversion (avoids negative shift count at compile time)
static uint64_t pin_bit(gpio_num_t pin) {
    return GPIO_IS_VALID_GPIO(pin) ? (1ULL << pin) : 0ULL;
}

// Usage in buttons_init():
uint64_t pin_mask = pin_bit(BUTTON_1_PIN) | pin_bit(BUTTON_2_PIN) | pin_bit(BUTTON_3_PIN);
if (pin_mask == 0) { return; }  // no buttons on this board — skip entirely
```

Este patrón garantiza que el `app_main()` de la aplicación de fábrica pueda llamar sin condiciones a las cuatro funciones `*_init()`, mientras cada controlador se queda inactivo por sí solo cuando su hardware está ausente.

---

## Dependencias

```mermaid
graph TD
    subgraph ThisModule["esp32s3_bzm_tft35_gt911_factory_app_input"]
        BUTTONS["buttons.c"]
        ENCODER["encoder.c"]
        TOUCH["touch.c / touch.h"]
        BUZZER["buzzer.c"]
    end

    subgraph BoardConfig["Configuración de la placa"]
        HWCFG["hw_config.h\nAsignación de pines, parámetros I2C,\nindicadores de orientación táctil"]
    end

    subgraph SharedDrivers["hardware/common/drivers"]
        GT911_DRV["touch_gt911\ncontrolador I2C GT911"]
        I2C_DRV["bus_i2c\nabstracción del bus I2C"]
    end

    subgraph ESPIDF["ESP-IDF"]
        PCNT_DRV["pulse_cnt\ncontador hardware PCNT"]
        GPIO_DRV["driver/gpio\ncontrolador GPIO"]
        ROM["esp_rom_sys\nesp_rom_delay_us"]
        RTOS["FreeRTOS\nvTaskDelay"]
    end

    subgraph SiblingModules["Módulos hermanos de la aplicación de fábrica"]
        MAIN_MOD["esp32s3_bzm_tft35_gt911\n_factory_app_main"]
        DISP_MOD["esp32s3_bzm_tft35_gt911\n_factory_app_display"]
        STOR_MOD["esp32s3_bzm_tft35_gt911\n_factory_app_storage"]
    end

    HWCFG --> BUTTONS
    HWCFG --> ENCODER
    HWCFG --> TOUCH
    HWCFG --> BUZZER

    BUTTONS --> GPIO_DRV
    BUTTONS --> RTOS
    ENCODER --> PCNT_DRV
    ENCODER --> GPIO_DRV
    TOUCH   --> GT911_DRV
    TOUCH   --> I2C_DRV
    BUZZER  --> GPIO_DRV
    BUZZER  --> ROM

    MAIN_MOD --> BUTTONS
    MAIN_MOD --> ENCODER
    MAIN_MOD --> TOUCH
    MAIN_MOD --> BUZZER
    MAIN_MOD --> DISP_MOD
    MAIN_MOD --> STOR_MOD
```

---

## Referencia de la API de los componentes

### buttons.c

| Función | Firma | Descripción |
|---|---|---|
| `buttons_init` | `void buttons_init(void)` | Configura los GPIO de los botones como INPUT con pull-up. No hace nada si todos los pines son `GPIO_NUM_NC`. |
| `button_is_pressed` | `bool button_is_pressed(button_id_t btn)` | Devuelve `true` si el GPIO del botón lee LOW (lógica activo-LOW). |
| `button_wait_press` | `button_id_t button_wait_press(uint32_t timeout_ms)` | Sondea los botones con antirrebote. Devuelve el `button_id_t` pulsado, o `BTN_NONE` al agotarse el tiempo. Pase `0` para una espera infinita. |

**Constantes:**
- `DEBOUNCE_MS = 50` — Ventana de antirrebote posterior a la pulsación, en milisegundos
- `BTN_1`, `BTN_2`, `BTN_3` — IDs de botón válidos (mapeados a `BUTTON_1_PIN`, `BUTTON_2_PIN`, `BUTTON_3_PIN` desde `hw_config.h`)
- `BTN_NONE` — Centinela devuelto al agotarse el tiempo o al no haber pulsación

---

### encoder.c

| Función | Firma | Descripción |
|---|---|---|
| `encoder_init` | `esp_err_t encoder_init(void)` | Crea la unidad PCNT y los canales para la decodificación en cuadratura. No hace nada (devuelve `ESP_OK`) si los pines son `GPIO_NUM_NC`. |
| `encoder_read` | `int encoder_read(void)` | Devuelve el número de clics con signo desde la última llamada (positivo = CW, negativo = CCW). Limpia el contador PCNT después de leer. Devuelve `0` si no está inicializado. |

**Constantes:**
- `PULSES_PER_DETENT = 4` — Pulsos en cuadratura por clic mecánico de detente

---

### touch.c / touch.h

| Símbolo | Tipo | Descripción |
|---|---|---|
| `touch_point_t` | `struct` | `bool pressed`, `int16_t x`, `int16_t y` — estado táctil actual |
| `touch_init` | `void touch_init(void)` | Inicializa el bus I2C y el controlador GT911. Devuelve silenciosamente ante cualquier fallo (degradación elegante). |
| `touch_read` | `touch_point_t touch_read(void)` | Devuelve el estado táctil actual. Sin bloqueo. Devuelve `{false, -1, -1}` si no está inicializado o si no se ha tocado la pantalla. |

---

### buzzer.c

| Función | Firma | Descripción |
|---|---|---|
| `buzzer_init` | `void buzzer_init(void)` | Configura el GPIO del zumbador como OUTPUT y lo deja a LOW. No hace nada si `BUZZER_PIN = GPIO_NUM_NC`. |
| `buzzer_beep_short` | `void buzzer_beep_short(void)` | Bloqueante: emite una onda cuadrada de 40 ms a 2700 Hz mediante bit-bang. No hace nada si el pin no es válido. |

**Constantes:**
- `BEEP_FREQ_HZ = 2700` — Frecuencia de la onda cuadrada del zumbador
- `BEEP_DURATION_MS = 40` — Duración del pitido en milisegundos

---

## Relación con otras variantes de placa

La estructura de este módulo es coherente (con pequeñas diferencias de periféricos) en todas las placas de aplicaciones de fábrica del repositorio BSP:

| Placa | Controlador táctil | Codificador | Botones | Zumbador |
|---|---|---|---|---|
| **esp32s3_bzm_tft35_gt911** | GT911 (I2C, capacitivo) | PCNT en cuadratura | 3× GPIO + guarda `pin_bit` | GPIO bit-bang |
| pibot_pendant_v1_0 | Resistivo (personalizado) | PCNT en cuadratura | 3× GPIO (sin guarda `pin_bit`) | GPIO bit-bang |
| esp32s3_8048s070c | GT911 (I2C, capacitivo) | PCNT en cuadratura | 3× GPIO + guarda `pin_bit` | GPIO bit-bang |
| esp32_3248s035r | XPT2046 (SPI, resistivo) | PCNT en cuadratura | 3× GPIO + guarda `pin_bit` | GPIO bit-bang |
| esp32_3248s035c | FT5x06 (I2C, capacitivo) | PCNT en cuadratura | 3× GPIO + guarda `pin_bit` | GPIO bit-bang |

El principal diferenciador de la placa `bzm_tft35_gt911` es el **controlador táctil capacitivo GT911** encapsulado por `touch.c`, que delega en el mismo componente `hardware/common/drivers/touch_gt911` que utiliza el BSP del firmware principal. Esto convierte `touch.c` en un shim sin sobrecarga: no se necesita ningún remapeo de coordenadas porque el controlador GT911 gestiona internamente todas las transformaciones de orientación.

Para el módulo de entrada equivalente en la placa de referencia del mando pibot, consulte [pibot_pendant_v1_0_factory_app_input.md](pibot_pendant_v1_0_factory_app_input.md).

---

## Documentación relacionada

- [esp32s3_bzm_tft35_gt911_factory_app.md](esp32s3_bzm_tft35_gt911_factory_app.md) — Aplicación de fábrica principal (bootloader, main, todos los submódulos)
- [esp32s3_bzm_tft35_gt911_factory_app_main.md](esp32s3_bzm_tft35_gt911_factory_app_main.md) — Lógica del menú de recuperación principal y manejadores de acciones
- [esp32s3_bzm_tft35_gt911_factory_app_display.md](esp32s3_bzm_tft35_gt911_factory_app_display.md) — Subsistema de pantalla (ST7796 SPI, capa gfx)
- [esp32s3_bzm_tft35_gt911_factory_app_storage.md](esp32s3_bzm_tft35_gt911_factory_app_storage.md) — Subsistema de montaje/desmontaje de la tarjeta SD
- [esp32s3_bzm_tft35_gt911_bsp.md](esp32s3_bzm_tft35_gt911_bsp.md) — BSP para el firmware principal (LVGL, ruta táctil de producción mediante `touch_read_cb`)
- [Hardware_Peripheral_Drivers.md](Hardware_Peripheral_Drivers.md) — Controladores de hardware compartidos: `touch_gt911`, `bus_i2c`, `phy_encoder`, `phy_buttons`, `buzzer`
- [pibot_pendant_v1_0_factory_app_input.md](pibot_pendant_v1_0_factory_app_input.md) — Módulo de entrada equivalente para la placa de referencia del mando pibot
