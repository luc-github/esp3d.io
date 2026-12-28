---
title: "Módulo de botones de fábrica"
---

# Módulo de botones de fábrica

## Descripción general

El módulo `factory_buttons` es un controlador ligero y portátil de botones GPIO que se utiliza exclusivamente dentro de la [Aplicación de fábrica](factory_app.md). Ofrece una API mínima basada en sondeo para inicializar, consultar y esperar hasta tres botones pulsadores físicos en las placas ESP32 compatibles durante las pruebas de fábrica y las operaciones de grabación del firmware.

La implementación es **idéntica en todas las placas compatibles**. Las asignaciones de pines específicas de cada placa están aisladas en el `hw_config.h` de cada placa, lo que mantiene la lógica del controlador completamente genérica. Las placas que no tienen botones físicos (donde los pines se definen como `GPIO_NUM_NC`) se gestionan de forma segura: la inicialización no hace nada silenciosamente y todas las consultas devuelven `false`/`BTN_NONE`.

---

## Arquitectura y posición en la Aplicación de fábrica

El módulo `factory_buttons` es uno de varios controladores de entrada de hardware que alimentan los eventos de entrada en la lógica principal de la aplicación de fábrica. Junto con los controladores [Codificador de fábrica](factory_encoder.md) y [Táctil de fábrica](factory_touch.md), proporciona la capa de entrada de navegación física que utiliza el subsistema de despacho de entrada de fábrica.

```mermaid
graph TD
    subgraph Factory_Application["Aplicación de fábrica (factory_app)"]
        CORE["factory_core<br/>(app_main, sistema de menús)"]
        DISPATCH["factory_input_dispatch<br/>(dispatch_button, touch_hint_hit_test)"]
        FEEDBACK["factory_visual_feedback<br/>(draw_progress, draw_result…)"]
        ACTIONS["factory_update_actions<br/>(action_sd_update, action_boot_partition…)"]

        subgraph Hardware_Drivers["Controladores de entrada de hardware"]
            BUTTONS["📦 factory_buttons<br/>(buttons_init, button_is_pressed,<br/>button_wait_press)"]
            ENCODER["factory_encoder<br/>(encoder_init, encoder_read)"]
            TOUCH["factory_touch<br/>(touch_init, touch_read)"]
        end
    end

    BUTTONS --> DISPATCH
    ENCODER --> DISPATCH
    TOUCH --> DISPATCH
    DISPATCH --> CORE
    CORE --> FEEDBACK
    CORE --> ACTIONS

    subgraph Support_Drivers["Controladores auxiliares"]
        GFX["factory_graphics<br/>(gfx_*)"]
        BUZZER["factory_buzzer<br/>(buzzer_beep_short)"]
        SDCARD["factory_sdcard<br/>(sdcard_mount/unmount)"]
    end

    FEEDBACK --> GFX
    ACTIONS --> SDCARD
    DISPATCH --> BUZZER
```

---

## Componentes del módulo

El módulo expone una API de cuatro funciones. Una de ellas (`pin_bit`) es un auxiliar interno `static` que no es visible fuera de la unidad de traducción; las tres restantes forman la interfaz pública declarada en `buttons.h`.

```mermaid
classDiagram
    class factory_buttons {
        -gpio_num_t btn_pins[3]
        -uint64_t pin_bit(gpio_num_t pin)
        +void buttons_init()
        +bool button_is_pressed(button_id_t btn)
        +button_id_t button_wait_press(uint32_t timeout_ms)
    }

    class buttons_h {
        <<cabecera>>
        +BTN_NONE
        +BTN_1
        +BTN_2
        +BTN_3
        +button_id_t
    }

    class hw_config_h {
        <<configuración de placa>>
        +BUTTON_1_PIN
        +BUTTON_2_PIN
        +BUTTON_3_PIN
    }

    class esp_idf_gpio {
        <<ESP-IDF>>
        +gpio_config()
        +gpio_get_level()
        +GPIO_IS_VALID_GPIO()
    }

    class freertos {
        <<FreeRTOS>>
        +vTaskDelay()
        +pdMS_TO_TICKS()
    }

    factory_buttons --> buttons_h : declara tipos y API
    factory_buttons --> hw_config_h : lee las asignaciones de pines
    factory_buttons --> esp_idf_gpio : configura y lee GPIO
    factory_buttons --> freertos : aplica retardos para el antirrebote y el sondeo
```

---

## Referencia de la API

### `static uint64_t pin_bit(gpio_num_t pin)` *(interna)*

Convierte de forma segura un número de GPIO en una máscara de bits de 64 bits compatible con `gpio_config_t.pin_bit_mask`. Devuelve `0ULL` para cualquier pin que no supere la comprobación `GPIO_IS_VALID_GPIO()` (incluido `GPIO_NUM_NC = -1`). Esto evita que el compilador detecte un desplazamiento a la izquierda negativo en placas que definen los pines de botón sin usar como `GPIO_NUM_NC`.

```c
static uint64_t pin_bit(gpio_num_t pin)
{
    return GPIO_IS_VALID_GPIO(pin) ? (1ULL << pin) : 0ULL;
}
```

---

### `void buttons_init(void)`

Configura los pines GPIO de `BTN_1`, `BTN_2` y `BTN_3` como entradas con pull-up internos. Utiliza `pin_bit()` para construir la máscara combinada; **sale silenciosamente sin llamar a `gpio_config()`** si la máscara calculada es cero (todos los pines son `GPIO_NUM_NC`), lo que hace que la función sea segura en placas sin botones físicos.

| Parámetro GPIO         | Valor                   | Justificación                       |
|----------------------|-------------------------|-------------------------------------|
| `mode`               | `GPIO_MODE_INPUT`       | Solo lectura                         |
| `pull_up_en`         | `GPIO_PULLUP_ENABLE`    | Cableado activo-BAJO; estado en reposo en nivel ALTO |
| `pull_down_en`       | `GPIO_PULLDOWN_DISABLE` | No es necesario con pull-up          |
| `intr_type`          | `GPIO_INTR_DISABLE`     | Sondeo puro, sin ISR                 |

**Llamada por:** `app_main` en [factory_core](factory_app.md) durante la inicialización del hardware.

---

### `bool button_is_pressed(button_id_t btn)`

Lectura instantánea y no bloqueante del nivel GPIO. Devuelve `true` si el botón indicado está pulsado en ese momento.

| Condición                            | Valor devuelto |
|------------------------------------|--------------|
| `btn` fuera de `[BTN_1, BTN_3]`     | `false`      |
| El pin no es un GPIO válido          | `false`      |
| `gpio_get_level(pin) == 0`        | `true`       |
| `gpio_get_level(pin) == 1`        | `false`      |

Convención activo-BAJO: el botón lleva la línea GPIO a GND al pulsarse; la resistencia de pull-up la mantiene en nivel ALTO al soltarlo.

**Llamada por:** `button_wait_press()` (internamente) y directamente por la capa de despacho de entradas cuando se necesita sondeo inmediato del estado (p. ej., `dispatch_button`).

---

### `button_id_t button_wait_press(uint32_t timeout_ms)`

Sondeo bloqueante que recorre todos los botones en orden (`BTN_1` → `BTN_3`) con un intervalo de 20 ms. Cuando se detecta un botón pulsado, se aplica un retardo antirrebote de 50 ms y se vuelve a comprobar el nivel. Devuelve el identificador del botón una vez que este se ha liberado por completo, más un retardo de estabilización de 50 ms posterior a la liberación. Devuelve `BTN_NONE` si se agota el tiempo de espera.

| Parámetro        | Valor | Notas                                       |
|----------------|-------|---------------------------------------------|
| Intervalo de sondeo  | 20 ms | Determina la latencia de respuesta en el peor de los casos      |
| Retardo antirrebote | 50 ms | Se aplica tanto en la detección de la pulsación como en la estabilización posterior a la liberación |
| Tiempo de espera = 0    | —     | Espera infinita; el bucle se ejecuta hasta que se pulsa un botón |

**Llamada por:** `app_main` (comprobación de la puerta de arranque inicial) y `dispatch_button` (navegación por el menú) en [factory_core](factory_app.md).

---

## Flujo de detección de la pulsación de botones

```mermaid
flowchart TD
    START([Se llama a button_wait_press]) --> TIMEOUT_CHECK{timeout_ms == 0\no elapsed < timeout?}
    TIMEOUT_CHECK -- No --> RETURN_NONE([return BTN_NONE])
    TIMEOUT_CHECK -- Sí --> SCAN[Escanear BTN_1 a BTN_3]
    SCAN --> PRESSED{button_is_pressed?}
    PRESSED -- No --> DELAY1[vTaskDelay 20 ms\nelapsed += 20]
    DELAY1 --> TIMEOUT_CHECK
    PRESSED -- Sí --> DEBOUNCE1[vTaskDelay 50 ms\nantirrebote]
    DEBOUNCE1 --> RECHECK{button_is_pressed\notra vez?}
    RECHECK -- No / rebote --> DELAY1
    RECHECK -- Sí --> WAIT_RELEASE[Sondear hasta que se suelte\ncada 20 ms]
    WAIT_RELEASE --> DEBOUNCE2[vTaskDelay 50 ms\nestabilización tras la liberación]
    DEBOUNCE2 --> RETURN_BTN([return button_id_t])
```

---

## Matriz de compatibilidad de placas

La implementación del controlador es idéntica en todas las placas. Solo difieren las asignaciones de pines en el `hw_config.h` de cada placa. Las placas sin botones físicos establecen las constantes de pines no utilizados en `GPIO_NUM_NC`, lo que hace que `buttons_init()` omita por completo la configuración de GPIO.

| Placa | Ruta del archivo de botones | Notas |
|---|---|---|
| `esp32_3248s035c` | `boards/esp32_3248s035c/Factory/main/buttons.c` | Hasta 3 botones físicos |
| `esp32_3248s035r` | `boards/esp32_3248s035r/Factory/main/buttons.c` | Hasta 3 botones físicos |
| `esp32s3_4827s043c` | `boards/esp32s3_4827s043c/Factory/main/buttons.c` | Hasta 3 botones físicos |
| `esp32s3_8048_touch_lcd_7` | `boards/esp32s3_8048_touch_lcd_7/Factory/main/buttons.c` | Hasta 3 botones físicos |
| `esp32s3_8048s043c` | `boards/esp32s3_8048s043c/Factory/main/buttons.c` | Hasta 3 botones físicos |
| `esp32s3_8048s050c` | `boards/esp32s3_8048s050c/Factory/main/buttons.c` | Hasta 3 botones físicos |

> **Nota:** Las placas `esp32s3_8048s070c`, `esp32s3_bzm_tft35_gt911`, `esp32s3_hmi43v3`, `esp32s3_zx3d50ce02s_usrc_4832` y `pibot_pendant_v1_0` también incluyen un `buttons.c`, pero están clasificadas bajo `factory_hardware_drivers` / `factory_app_core` en el árbol de módulos. Sus implementaciones siguen el mismo patrón idéntico.

---

## Dependencias

```mermaid
graph LR
    subgraph factory_buttons_mod["factory_buttons (buttons.c)"]
        IMPL[Implementación]
    end

    subgraph Internal_Headers["Encabezados locales de la placa"]
        BTN_H["buttons.h\n(button_id_t, declaraciones de API)"]
        HW_H["hw_config.h\n(BUTTON_1/2/3_PIN)"]
    end

    subgraph ESP_IDF["ESP-IDF"]
        GPIO["driver/gpio.h\n(gpio_config, gpio_get_level,\nGPIO_IS_VALID_GPIO)"]
    end

    subgraph FreeRTOS_mod["FreeRTOS"]
        TASK["freertos/task.h\n(vTaskDelay, pdMS_TO_TICKS)"]
    end

    IMPL --> BTN_H
    IMPL --> HW_H
    IMPL --> GPIO
    IMPL --> TASK
```

| Dependencia | Tipo | Propósito |
|---|---|---|
| `buttons.h` | Cabecera local | Declara la enumeración `button_id_t` (`BTN_NONE`, `BTN_1`–`BTN_3`) y los prototipos de función |
| `hw_config.h` | Cabecera específica de la placa | Proporciona las constantes de número de GPIO `BUTTON_1_PIN`, `BUTTON_2_PIN`, `BUTTON_3_PIN` |
| `driver/gpio.h` (ESP-IDF) | Sistema | `gpio_config_t`, `gpio_config()`, `gpio_get_level()`, `GPIO_IS_VALID_GPIO()` |
| `freertos/FreeRTOS.h` + `freertos/task.h` | Sistema | `vTaskDelay()`, `pdMS_TO_TICKS()` para el rebote y los retardos de sondeo |

---

## Notas de diseño

**Sin interrupciones.**
El controlador utiliza sondeo puro (`GPIO_INTR_DISABLE`). Esto es intencionado en el contexto de la aplicación de fábrica, donde la simplicidad y la predictibilidad pesan más que las ganancias de eficiencia de la entrada por interrupciones. La aplicación de fábrica no funciona bajo restricciones de interfaz en tiempo real.

**Convención de nivel activo-BAJO.**
Todos los botones están conectados de modo que hacen que el GPIO baje a nivel bajo al pulsarlos. Se han activado las resistencias de pull-up internas para que el estado en reposo sea ALTO sin necesidad de componentes externos.

**Protección `GPIO_NUM_NC`.**
La función auxiliar `pin_bit()` centraliza la comprobación de pin no válido. Este diseño permite que `buttons_init()` ensamble una máscara de bits combinada para los tres pines de botón y omita por completo `gpio_config()` si la placa no tiene botones físicos, en lugar de exigir condicionales por pin dispersos por el código de inicialización.

**Espera bloqueante con detección de liberación.**
`button_wait_press()` espera a que el botón se haya liberado por completo antes de devolver el control. Esto evita que la misma pulsación se consuma dos veces (una dentro de `button_wait_press()` y otra en un sondeo posterior de `button_is_pressed()` en el invocador), y elimina la necesidad de que los invocadores implementen un seguimiento de la liberación.

**Ámbito exclusivo de fábrica.**
Este módulo es exclusivo de la aplicación de fábrica. El firmware de producción utiliza un sistema de entrada independiente. Consulte la [capa de entradas físicas](Hardware_Peripheral_Drivers.md) del BSP (`phy_buttons_config_t`) y el canal de [evento de control](Hardware_Peripheral_Drivers.md) del firmware principal para el tratamiento de los botones en tiempo de ejecución en la aplicación principal.

---

## Módulos relacionados

| Módulo | Relación |
|---|---|
| [Aplicación de fábrica (factory_app)](factory_app.md) | Módulo principal; controla el orden de inicialización y llama a `buttons_init()` y `button_wait_press()` |
| [Codificador de fábrica](factory_encoder.md) | Controlador de entrada hermano; proporciona la navegación mediante codificador rotatorio como alternativa a los botones pulsadores |
| [Táctil de fábrica](factory_touch.md) | Controlador de entrada hermano; proporciona la navegación mediante pantalla táctil en placas con panel capacitivo |
| [Zumbador de fábrica](factory_buzzer.md) | Hermano; proporciona retroalimentación sonora activada por la capa de despacho de entradas en los eventos de botón |
| [Gráficos de fábrica](factory_graphics.md) | Hermano; renderiza las superposiciones de indicación de botones (`draw_button_hint_at`, `draw_button_hints`) que corresponden a los botones físicos tratados aquí |
| [Capa de abstracción de hardware](Hardware_Peripheral_Drivers.md) | Proporciona el controlador de botones equivalente en tiempo de ejecución (`phy_buttons_config_t`) que se usa en el firmware de producción; no se usa en la aplicación de fábrica |
