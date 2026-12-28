---
title: "factory_encoder"
---

# factory_encoder

## Descripción general

`factory_encoder` es el controlador del codificador rotatorio que se utiliza exclusivamente dentro de la aplicación de fábrica. Ofrece una implementación mínima, sin interrupciones, de la decodificación en cuadratura mediante el periférico **PCNT** (Pulse Counter) de ESP-IDF.

El controlador expone exactamente dos funciones —`encoder_init()` y `encoder_read()`— y se sondea directamente desde el bucle principal de la aplicación de fábrica. No hay ISRs, ni colas de FreeRTOS, ni callbacks; el diseño se mantiene deliberadamente lo más simple posible para el contexto de fábrica, donde un intervalo de sondeo de ~100 ms resulta totalmente suficiente.

La misma implementación se comparte de forma literal en todas las placas compatibles. Una protección en tiempo de compilación (`GPIO_IS_VALID_GPIO`) permite que el mismo binario se ejecute en placas que no tienen codificador físico: `encoder_init()` devuelve `ESP_OK` de inmediato y `encoder_read()` siempre devuelve 0.

---

## Posición en el sistema

`factory_encoder` se encuentra dentro de la capa [Aplicación de fábrica y bootloader](factory_app.md). Es un controlador de entrada de hardware homólogo de [factory_buttons](factory_buttons.md) y [factory_touch](factory_touch.md). Los tres los utiliza `factory_input_dispatch` en `main.c` para generar eventos de navegación unificados para el sistema de menús.

```mermaid
graph TD
    FA["factory_app<br/>(main.c)"]
    FID["factory_input_dispatch<br/>(dispatch_button / touch_hint_hit_test)"]
    FMS["factory_menu_system<br/>(menu_move / menu_select)"]
    FE["factory_encoder<br/>encoder_init / encoder_read"]
    FB["factory_buttons<br/>button_is_pressed / button_wait_press"]
    FT["factory_touch<br/>touch_init / touch_read"]

    FA --> FID
    FID --> FMS
    FE -->|clics| FID
    FB -->|pulsado| FID
    FT -->|x,y| FID
```

A nivel de hardware, el controlador de codificador de fábrica es una contrapartida simplificada del controlador `phy_encoder` de producción [bsp_physical_inputs](bsp_physical_inputs.md). El controlador de producción añade compatibilidad con callbacks (`encoder_pcnt_on_reach`) y seguimiento acumulativo de pasos (`phy_encoder_get_total_steps`); el controlador de fábrica omite estas funciones para mantener el binario de fábrica pequeño y sencillo.

---

## Placas compatibles

El módulo `factory_encoder` se instancia para las siguientes placas (un `encoder.c` por directorio de placa). Todos los archivos llevan una implementación idéntica; solo difieren las constantes de pines en `hw_config.h`.

| Placa | Archivo fuente |
|---|---|
| esp32_3248s035c | `boards/esp32_3248s035c/Factory/main/encoder.c` |
| esp32_3248s035r | `boards/esp32_3248s035r/Factory/main/encoder.c` |
| esp32s3_4827s043c | `boards/esp32s3_4827s043c/Factory/main/encoder.c` |
| esp32s3_8048_touch_lcd_7 | `boards/esp32s3_8048_touch_lcd_7/Factory/main/encoder.c` |
| esp32s3_8048s043c | `boards/esp32s3_8048s043c/Factory/main/encoder.c` |
| esp32s3_8048s050c | `boards/esp32s3_8048s050c/Factory/main/encoder.c` |

Las asignaciones de pines específicas de cada placa se inyectan mediante `hw_config.h` (`ENCODER_A_PIN`, `ENCODER_B_PIN`). Las placas sin codificador físico definen esas constantes como `GPIO_NUM_NC`.

---

## Arquitectura

### Estado estático

```c
static pcnt_unit_handle_t s_pcnt_unit = NULL;  // PCNT unit handle
static bool s_initialized = false;              // guard for encoder_read()
```

Todo el estado es estático a nivel de archivo y local del módulo. No hay ninguna estructura de datos compartida ni sobrecarga de sincronización, lo que resulta apropiado para una aplicación de fábrica de un solo hilo.

### Configuración de PCNT

El controlador configura una unidad PCNT con dos canales para realizar una decodificación en cuadratura estándar:

```mermaid
flowchart LR
    subgraph Encoder_Hardware["Hardware del codificador"]
        A["Señal A<br/>(ENCODER_A_PIN)"]
        B["Señal B<br/>(ENCODER_B_PIN)"]
    end

    subgraph PCNT_Unit["Unidad PCNT  (límites ±1000)"]
        CHA["Canal A<br/>flanco=A_PIN, nivel=B_PIN"]
        CHB["Canal B<br/>flanco=B_PIN, nivel=A_PIN"]
        CTR["Registro contador"]
    end

    A -->|señal de flanco| CHA
    B -->|señal de nivel| CHA
    B -->|señal de flanco| CHB
    A -->|señal de nivel| CHB
    CHA -->|±1| CTR
    CHB -->|±1| CTR
```

**Acciones de flanco del canal A:**
- Flanco positivo en A → DECREASE (movimiento en sentido horario)
- Flanco negativo en A → INCREASE

**Acciones de nivel del canal A:**
- B alto → KEEP (conservar la acción actual)
- B bajo → INVERSE (invertir la acción actual)

**Acciones de flanco del canal B:**
- Flanco positivo en B → INCREASE
- Flanco negativo en B → DECREASE

**Acciones de nivel del canal B:**
- A alto → KEEP (conservar la acción actual)
- A bajo → INVERSE (invertir la acción actual)

Esto produce la tabla estándar de decodificación en cuadratura: cuatro transiciones del contador por ciclo mecánico completo, una por cada flanco de cualquiera de las señales. Combinado con `PULSES_PER_DETENT = 4`, la división entera resultante produce exactamente un clic por detente mecánico para un codificador estándar de 4 pulsos por ciclo.

### Filtro antipicos

Se aplica un filtro antipicos de hardware de 1000 ns en la unidad PCNT:

```c
pcnt_glitch_filter_config_t filt = { .max_glitch_ns = 1000 };
pcnt_unit_set_glitch_filter(s_pcnt_unit, &filt);
```

Este valor es intencionadamente idéntico al ajuste que utiliza el controlador de producción `phy_encoder` para garantizar un comportamiento de debounce coherente a lo largo de todo el ciclo de vida del firmware.

---

## API

### `encoder_init()`

```c
esp_err_t encoder_init(void);
```

**Responsabilidad**: Configurar la unidad PCNT, aplicar el filtro de glitches, configurar las acciones de decodificación en cuadratura en ambos canales, activar las resistencias de pull-up internas y arrancar el contador.

**Flujo**:

```mermaid
flowchart TD
    START([Se llama a encoder_init]) --> CHK{"GPIO_IS_VALID_GPIO\nA_PIN AND B_PIN?"}
    CHK -- No --> SKIP["Log: no encoder on this board\nreturn ESP_OK\ns_initialized stays false"]
    CHK -- Sí --> UNIT["pcnt_new_unit\n(limits ±1000)"]
    UNIT --> FILT["pcnt_unit_set_glitch_filter\n(1000 ns)"]
    FILT --> CHA["pcnt_new_channel A\nedge=A_PIN, level=B_PIN"]
    CHA --> CHB["pcnt_new_channel B\nedge=B_PIN, level=A_PIN"]
    CHB --> EDGE["Set edge and level actions\n(quadrature decode table)"]
    EDGE --> PULL["gpio_set_pull_mode\nPULLUP_ONLY on A and B"]
    PULL --> EN["pcnt_unit_enable\npcnt_unit_clear_count\npcnt_unit_start"]
    EN --> DONE["s_initialized = true\nreturn ESP_OK"]
```

**Notas**:
- Todas las llamadas a ESP-IDF usan `ESP_ERROR_CHECK` — cualquier fallo de hardware aborta con un panic. Esto es apropiado para un entorno de pruebas de fábrica, donde una placa mal configurada debe ser visible de inmediato.
- Las resistencias de pull-up internas se activan porque ninguna de las placas compatibles incluye resistencias de pull-up externas en las líneas de señal del codificador.
- El indicador `s_initialized` evita que `encoder_read()` llame a `pcnt_unit_get_count()` con un manejador NULL en placas sin codificador.

**Valor de retorno**: `esp_err_t` — siempre `ESP_OK` en el funcionamiento normal (los errores de hardware provocan un panic mediante `ESP_ERROR_CHECK`).

---

### `encoder_read()`

```c
int encoder_read(void);
```

**Responsabilidad**: Devolver el número de clics de detente acumulados desde la última llamada y, a continuación, restablecer el contador.

**Flujo**:

```mermaid
flowchart TD
    START([Se llama a encoder_read]) --> CHK{s_initialized?}
    CHK -- No --> RET0[return 0]
    CHK -- Sí --> GET["pcnt_unit_get_count → count"]
    GET --> DIV["clicks = count / PULSES_PER_DETENT"]
    DIV --> NZ{clicks != 0?}
    NZ -- No --> RETC[return 0]
    NZ -- Sí --> CLR["pcnt_unit_clear_count\n(el resto de pulsos se descarta)"]
    CLR --> LOG["ESP_LOGV: pulses=X clicks=Y"]
    LOG --> RETV[return clicks]
```

**Valor devuelto**: Número entero de clics de detente desde la última lectura distinta de cero.
- Positivo → rotación en sentido horario
- Negativo → rotación en sentido antihorario
- 0 → no se ha detectado ningún movimiento, o el codificador no está presente en esta placa

**Gestión del resto**: Después de dividir el recuento de pulsos brutos por `PULSES_PER_DETENT`, los pulsos sobrantes se descartan cuando se vacía el contador. Esto evita una deriva de acumulación a lo largo del tiempo. Con un sondeo de 100 ms, la probabilidad de que un resto perdido produzca un error visible de navegación es insignificante —un detente mecánico parcial nunca se completa entre sondeos a las velocidades normales de giro manual—.

---

## Flujo de datos

```mermaid
sequenceDiagram
    participant HW as Hardware del codificador
    participant PCNT as Controlador PCNT de ESP-IDF
    participant ENC as factory_encoder
    participant ML as Bucle principal de fábrica

    HW->>PCNT: Bordes de señal A/B (hardware, continuo)
    PCNT->>PCNT: registro del contador de incremento/decremento

    ML->>ENC: encoder_read()
    ENC->>PCNT: pcnt_unit_get_count()
    PCNT-->>ENC: cuento bruto (p. ej. 8)
    ENC->>ENC: clics = 8 / 4 = 2
    ENC->>PCNT: pcnt_unit_clear_count()
    ENC-->>ML: 2 (dos detentes en sentido horario)

    ML->>ML: dispatch_button / menu_move(+2)
```

---

## Integración con la aplicación de fábrica

`encoder_init()` se llama una sola vez durante el inicio de `app_main()`, junto con `buttons_init()`, `buzzer_init()` y `touch_init()`. A partir de ese momento, el bucle principal de la aplicación de fábrica consulta `encoder_read()` en cada iteración (~100 ms) y pasa el resultado a `dispatch_button()` en `factory_input_dispatch`.

```mermaid
sequenceDiagram
    participant AM as app_main
    participant ENC as encoder_init
    participant BT as buttons_init
    participant ML as bucle principal
    participant ER as encoder_read
    participant DB as dispatch_button
    participant MM as menu_move

    AM->>ENC: encoder_init()
    AM->>BT: buttons_init()
    AM->>ML: entrar en el bucle de sondeo

    loop Cada 100ms
        ML->>ER: encoder_read()
        ER-->>ML: clics
        ML->>DB: dispatch_button(clicks, ...)
        DB->>MM: menu_move(clicks)
    end
```

El codificador proporciona la entrada principal de navegación en las placas que incluyen un control rotatorio físico. En las placas que no lo incluyen (p. ej., paneles solo táctiles), `encoder_read()` devuelve 0 de forma silenciosa y toda la navegación se gestiona exclusivamente mediante la pantalla táctil y los botones.

---

## Constantes y valores ajustables clave

| Constante | Valor | Definida en | Propósito |
|---|---|---|---|
| `PULSES_PER_DETENT` | `4` | `encoder.c` | Pulsos PCNT brutos por detente mecánico. Auméntelo si la rotación resulta demasiado sensible; redúzcalo si resulta demasiado lenta. |
| `high_limit` | `1000` | `encoder_init()` | Límite superior del contador PCNT: evita el desbordamiento del hardware entre consultas. |
| `low_limit` | `-1000` | `encoder_init()` | Límite inferior del contador PCNT. |
| `max_glitch_ns` | `1000` | `encoder_init()` | Ventana de antirrebote de hardware en nanosegundos. Coincide con el ajuste del firmware de producción. |
| `ENCODER_A_PIN` | específico de la placa | `hw_config.h` | Número de GPIO para la señal A del codificador. Establézcalo en `GPIO_NUM_NC` si la placa no tiene codificador. |
| `ENCODER_B_PIN` | específico de la placa | `hw_config.h` | Número de GPIO para la señal B del codificador. Establézcalo en `GPIO_NUM_NC` si la placa no tiene codificador. |

---

## Relación con el controlador de codificador de producción

El controlador de codificador de fábrica y el controlador de codificador BSP de producción (`phy_encoder`) son implementaciones paralelas pero independientes respaldadas por el mismo periférico PCNT de ESP-IDF:

| Característica | `factory_encoder` | `bsp_physical_inputs` / `phy_encoder` |
|---|---|---|
| Periférico | PCNT | PCNT |
| Decodificación en cuadratura (2 canales) | ✅ | ✅ |
| Filtro de glitches (1000 ns) | ✅ | ✅ |
| Protección para placa ausente (`GPIO_NUM_NC`) | ✅ | ✅ |
| ISR / callback de alcance | ❌ | ✅ `encoder_pcnt_on_reach` |
| Seguimiento acumulativo de pasos | ❌ | ✅ `phy_encoder_get_total_steps` |
| Estructura de configuración (`phy_encoder_config_t`) | ❌ (solo constantes de pines) | ✅ |
| Desinicialización | ❌ | ✅ `phy_encoder_deinit` |

El controlador de fábrica omite deliberadamente las funciones que no necesita. La aplicación de fábrica es de corta duración (se ejecuta una sola vez para la validación de hardware y la grabación), por lo que la desinicialización y la acumulación por interrupción añaden complejidad sin ningún beneficio.

---

## Registro

Este módulo sigue la convención de registro de fábrica proporcionada por [factory_logging](factory_logging.md) (`factory_log.h`):

| Macro | Nivel | Disparo |
|---|---|---|
| `FACTORY_LOGD` | Debug | `encoder_init()`: mensaje de omisión por placa ausente y resumen de inicialización correcta con los números de pin y la tasa de pulsos. |
| `ESP_LOGV` | Verbose | `encoder_read()`: traza por lectura que muestra el número de pulsos brutos y el valor de clic calculado. |

La salida detallada (`ESP_LOGV`) se suprime en las compilaciones normales. Para observar los datos de pulsos brutos al depurar la sensibilidad del codificador en una placa nueva, compile con `CONFIG_LOG_DEFAULT_LEVEL_VERBOSE` o promueva temporalmente la llamada de registro a `ESP_LOGD`.

## Módulos relacionados

| Módulo | Relación |
|---|---|
| [factory_app](factory_app.md) | Aplicación principal; es propietaria de `app_main()` y del bucle principal de sondeo que llama a ambas funciones de API. |
| [factory_buttons](factory_buttons.md) | Controlador de entrada hermano; botones pulsadores físicos que se alimentan en la misma ruta `dispatch_button()`. |
| [factory_touch](factory_touch.md) | Controlador de entrada hermano; panel táctil capacitivo/resistivo también integrado en `dispatch_button()`. |
| [factory_logging](factory_logging.md) | Proporciona la macro `FACTORY_LOGD` y el auxiliar de silencio de la pila SD que se usa en todos los controladores de factory. |
| [bsp_physical_inputs](bsp_physical_inputs.md) | Equivalente en el firmware de producción (`phy_encoder`); controlador de codificador completo con callbacks y desinicialización. |
