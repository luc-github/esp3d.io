---
title: "factory_buzzer"
---

# factory_buzzer

El módulo `factory_buzzer` es un controlador de buzzer mínimo y síncrono que se utiliza exclusivamente dentro de la **Factory Application**. Ofrece una respuesta sonora sencilla —un único pitido corto— durante las pruebas de fábrica, la grabación del firmware y las operaciones OTA, mediante una técnica de onda cuadrada por software (bit-banging) que no requiere el periférico LEDC/PWM ni ninguna infraestructura de FreeRTOS.

> **Alcance:** Este módulo cubre únicamente el buzzer a nivel de la aplicación de fábrica. Para el buzzer con todas las funciones del firmware principal del mando CNC (PWM LEDC + tarea de FreeRTOS + secuencias de tonos), consulte [bsp_buzzer](bsp_buzzer.md).

---

## Descripción general de la arquitectura

`factory_buzzer` es uno de varios controladores de hardware por placa que forman la capa fina de abstracción de hardware de la aplicación de fábrica. Se encuentra junto a `factory_buttons`, `factory_encoder`, `factory_touch` y `factory_lcd_drivers` como hijo directo de `factory_app`.

```mermaid
graph TD
    FA[Aplicación de fábrica]
    FA --> FC[factory_core<br/><i>app_main · menús · acciones de actualización</i>]
    FA --> FG[factory_graphics<br/><i>gfx_* · snap_*</i>]
    FA --> FB[factory_buttons<br/><i>buttons_init · button_is_pressed</i>]
    FA --> FBZ[factory_buzzer<br/><i>buzzer_init · buzzer_beep_short</i>]
    FA --> FE[factory_encoder<br/><i>encoder_init · encoder_read</i>]
    FA --> FT[factory_touch<br/><i>touch_init · touch_read</i>]
    FA --> FL[factory_lcd_drivers<br/><i>st7796_* · st7262_* · ili9341_*</i>]
    FA --> FS[factory_sdcard<br/><i>sdcard_mount · sdcard_unmount</i>]
    FA --> FBT[custom_bootloader<br/><i>solo pibot · pitidos previos a la app</i>]

    style FBZ fill:#f0a040,stroke:#c07010,color:#000
```

---

## Filosofía de diseño

El zumbador de fábrica es deliberadamente mínimo. La aplicación de fábrica se ejecuta antes de que el firmware principal esté activo y debe funcionar en un entorno reducido: sin dependencia del planificador de RTOS, sin presión sobre el montículo, sin configuración del temporizador LEDC. El enfoque bit-bang satisface todas estas restricciones sin ninguna sobrecarga de configuración de periféricos.

La tabla siguiente lo contrasta con el `bsp_buzzer` completo que utiliza el firmware del mando principal:

| Aspecto | `factory_buzzer` | [`bsp_buzzer`](bsp_buzzer.md) (app principal) |
|---|---|---|
| Generación de la señal | Conmutación GPIO bit-bang | PWM por hardware LEDC |
| Modelo de ejecución | Síncrono / bloqueante | Tarea FreeRTOS + cola |
| Interfaz | Funciones C puras | Clase `Buzzer` en C++ |
| Control del tono | Fijo — 2700 Hz / 40 ms | Secuencias `buzzer_tone_t[]` |
| Rango de frecuencias | Un único valor fijo | `freq_hz` arbitrario por tono |
| Dependencias de ESP-IDF | `driver/gpio.h`, `esp_rom_sys.h` | LEDC, FreeRTOS, semáforo |
| Asignación dinámica | Ninguna | `malloc` para la matriz de tonos |
| Contexto | Tarea `app_main` de fábrica | Cualquier tarea FreeRTOS |

---

## Compatibilidad con placas

El módulo se instancia una vez por cada placa compatible. El `hw_config.h` de cada placa define `BUZZER_PIN` como el número de GPIO asignado al transductor del zumbador.

Las placas sin zumbador físico establecen `BUZZER_PIN = GPIO_NUM_NC`. Todas las placas de la serie ESP32-S3 y las variantes más recientes de ESP32 incluyen una protección `GPIO_IS_VALID_GPIO()` que no ejecuta ninguna operación de forma silenciosa en esas placas. La `pibot_pendant_v1_0` es una variante más antigua, anterior al patrón de protección: su `BUZZER_PIN` siempre es un GPIO real, por lo que no se necesita ninguna protección.

| Placa | Zumbador físico | Protección `GPIO_IS_VALID_GPIO` |
|---|:---:|:---:|
| `esp32_3248s035c` | ✓ | ✓ |
| `esp32_3248s035r` | ✓ | ✓ |
| `esp32s3_4827s043c` | ✓ | ✓ |
| `esp32s3_8048_touch_lcd_7` | ✓ | ✓ |
| `esp32s3_8048s043c` | ✓ | ✓ |
| `esp32s3_8048s050c` | ✓ | ✓ |
| `esp32s3_8048s070c` | ✓ | ✓ |
| `esp32s3_bzm_tft35_gt911` | ✓ | ✓ |
| `esp32s3_hmi43v3` | ✓ | ✓ |
| `esp32s3_zx3d50ce02s_usrc_4832` | ✓ | ✓ |
| `pibot_pendant_v1_0` | ✓ | ✗ (el pin siempre es válido) |

---

## Estructura de archivos

Cada placa incluye su propia copia de `buzzer.c` en `boards/<board>/Factory/main/`. Las implementaciones son funcionalmente idénticas en todas las placas con protección; la variante pibot simplemente omite las protecciones.

```
boards/
├── esp32_3248s035c/Factory/main/buzzer.c
├── esp32_3248s035r/Factory/main/buzzer.c
├── esp32s3_4827s043c/Factory/main/buzzer.c
├── esp32s3_8048_touch_lcd_7/Factory/main/buzzer.c
├── esp32s3_8048s043c/Factory/main/buzzer.c
├── esp32s3_8048s050c/Factory/main/buzzer.c
├── esp32s3_8048s070c/Factory/main/buzzer.c
├── esp32s3_bzm_tft35_gt911/Factory/main/buzzer.c
├── esp32s3_hmi43v3/Factory/main/buzzer.c
├── esp32s3_zx3d50ce02s_usrc_4832/Factory/main/buzzer.c
└── pibot_pendant_v1_0/
    ├── Factory/main/buzzer.c                       ← factory app (no guard)
    └── Factory/custom_bootloader/hooks.c           ← bootloader-stage beeps
```

---

## Referencia de la API

### `void buzzer_init(void)`

Configura `BUZZER_PIN` como salida push-pull y la mantiene a nivel bajo (silencio).

- Si `BUZZER_PIN == GPIO_NUM_NC`, devuelve de inmediato sin tocar ningún registro.
- Debe llamarse una sola vez desde `app_main` antes de cualquier llamada a `buzzer_beep_short`.
- Utiliza `gpio_config()` mediante una estructura `gpio_config_t`; el auxiliar interno `pin_bit()` construye la máscara de bits de forma segura.

### `void buzzer_beep_short(void)`

Emite un único pitido corto mediante una onda cuadrada generada por software (bit-banging).

| Parámetro | Valor | Derivación |
|---|---|---|
| Frecuencia | 2700 Hz | `BEEP_FREQ_HZ` |
| Duración | 40 ms | `BEEP_DURATION_MS` |
| Semiperiodo | ≈ 185 µs | `1 000 000 / (2 × 2700)` |
| Número de ciclos | 108 | `(2700 × 40) / 1000` |

- Si `BUZZER_PIN == GPIO_NUM_NC`, devuelve de inmediato.
- **Bloqueante**: ocupa la tarea que lo llama durante ≈ 40 ms. En la aplicación de fábrica esto es aceptable — la llamada se realiza desde `app_main` antes de que se inicie ningún planificador LVGL y en ese punto no se aplica ninguna restricción de tiempo real.

### `static uint64_t pin_bit(gpio_num_t pin)` *(interno)*

Devuelve la máscara de bits de GPIO de 64 bits que requiere `gpio_config_t.pin_bit_mask`. Devuelve `0` para pines no válidos (negativos), lo que evita un comportamiento indefinido provocado por un número de desplazamiento negativo dentro de `gpio_config()`.

```c
static uint64_t pin_bit(gpio_num_t pin)
{
    return GPIO_IS_VALID_GPIO(pin) ? (1ULL << pin) : 0ULL;
}
```

> Este helper no aparece en la variante `pibot_pendant_v1_0` porque esa placa desplaza de forma incondicional un número GPIO válido conocido.

---

## Temporización de la señal

### Forma de onda cuadrada (un periodo)

```
          ← 185 µs →← 185 µs →
GPIO  ____|  HIGH   |   LOW   | HIGH ...
                                        × 108 cycles ≈ 40 ms total
```

### Secuencia de llamadas

```mermaid
sequenceDiagram
    participant App  as factory app_main
    participant BZ   as buzzer_beep_short()
    participant GPIO as driver GPIO del ESP32

    App->>BZ: buzzer_beep_short()
    activate BZ
    loop 108 ciclos (~40 ms en total)
        BZ->>GPIO: gpio_set_level(BUZZER_PIN, 1)
        Note over BZ: esp_rom_delay_us(185 µs)
        BZ->>GPIO: gpio_set_level(BUZZER_PIN, 0)
        Note over BZ: esp_rom_delay_us(185 µs)
    end
    BZ-->>App: return
    deactivate BZ
```

---

## Flujo de inicialización y uso

```mermaid
flowchart TD
    AM[app_main] --> BI[buzzer_init]
    AM --> OI[other hardware init\nbuttons · touch · display · encoder]

    BI --> GC{GPIO_IS_VALID_GPIO\nBUZZER_PIN ?}
    GC -- No  --> NOP1[return - sin operación]
    GC -- Sí --> GP[gpio_config push-pull output\nset level LOW]
    GP --> RDY[Zumbador listo]

    RDY --> EV[Acción del usuario / evento de actualización]
    EV --> BS[buzzer_beep_short]
    BS --> GC2{GPIO_IS_VALID_GPIO\nBUZZER_PIN ?}
    GC2 -- No  --> NOP2[return - no-op]
    GC2 -- Sí --> WV[Generar 108 ciclos de onda cuadrada\n≈ 40 ms a 2700 Hz]
    WV --> DONE[devolver al llamador]
```

---

## Variante de bootloader personalizada (solo `pibot_pendant_v1_0`)

La placa `pibot_pendant_v1_0` incluye un componente de bootloader personalizado de ESP-IDF (`Factory/custom_bootloader/hooks.c`) que contiene sus propias primitivas independientes de zumbador. Estas se ejecutan en la etapa de bootloader — antes de que se inicialice el framework de aplicación de IDF — y por lo tanto no pueden compartir código ni periféricos con la capa de aplicación de fábrica.

La implementación utiliza `gpio_ll_set_level()` (acceso directo a registros) en lugar de `gpio_set_level()` para evitar cualquier dependencia del framework de controladores.

### Funciones de zumbador en la etapa de bootloader

| Función | Frecuencia | Duración | Propósito |
|---|---|---|---|
| `buzzer_tone(freq_hz, duration_ms)` | Configurable | Configurable | Primitiva genérica de bit-bang |
| `beep_short()` | 2700 Hz | 100 ms | Confirma la pulsación de BTN3 en recuperación |
| `beep_confirm()` | 2700 Hz + 3200 Hz | 150 ms + 150 ms | Confirma el éxito del reinicio OTA |

### Flujo de arranque de recuperación con retroalimentación del zumbador

```mermaid
flowchart TD
    BAI[bootloader_after_init] --> GI[Init GPIO:\nbuzzer → output\nBTN3 → input + pull-up]
    GI --> W[Esperar 100 ms - estabilización del pull-up]
    W --> BP{¿BTN3 pulsado?}
    BP -- No  --> NB[Arranque normal - sin pitido]
    BP -- Sí --> BS[beep_short\n2700 Hz / 100 ms\nacknowledge]
    BS --> WR{Wait for BTN3 release\nmax 5 s}
    WR -- Tiempo de espera agotado --> NB
    WR -- Soltado --> BOE[backup_and_erase_otadata]
    BOE --> BC[beep_confirm\n2700 Hz + 3200 Hz\nsuccess]
    BC --> RST[Software reset\nfactory partition boots]
```

> La variante de bootloader es deliberadamente autónoma. Comparte la misma definición de `BUZZER_PIN` mediante `hw_config.h`, pero se compila como un componente de bootloader de ESP-IDF independiente y se enlaza en la imagen del bootloader, no en el binario de la aplicación de fábrica.

---

## Dependencias de componentes

```mermaid
graph LR
    FBZ[factory_buzzer]
    HW[hw_config.h<br/><i>BUZZER_PIN</i>]
    GPIO[driver/gpio.h<br/><i>gpio_config · gpio_set_level</i>]
    ROM[esp_rom_sys.h<br/><i>esp_rom_delay_us</i>]

    FBZ --> HW
    FBZ --> GPIO
    FBZ --> ROM

    BSP[bsp_buzzer<br/><i>aplicación principal - no utilizada por la fábrica</i>]
    style BSP fill:#cccccc,stroke:#999,color:#333,stroke-dasharray: 5 5
```

`factory_buzzer` es un controlador hoja sin dependencias en tiempo de ejecución entre módulos. La única relación en tiempo de ejecución es que `factory_core` llama a `buzzer_beep_short()` en los puntos de confirmación de acciones dentro de `app_main`.

---

## Relación con otros módulos

| Módulo | Relación |
|---|---|
| [bsp_buzzer](bsp_buzzer.md) | Zumbador de la aplicación principal — LEDC + FreeRTOS; subsistema completamente separado, no se usa en el contexto de fábrica |
| [factory_app](factory_app.md) | Padre; `app_main` llama a `buzzer_init()` al inicio y a `buzzer_beep_short()` para confirmar acciones |
| [factory_buttons](factory_buttons.md) | Controlador de entrada hermano; ambos se inicializan juntos en `app_main` |
| [factory_hardware_drivers](factory_app.md) | Grupo hermano que contiene el zumbador, los botones, el codificador y la parte táctil equivalentes para la familia de placas ESP32-S3 |
| [custom_bootloader](factory_app.md) | Solo `pibot_pendant_v1_0` — proporciona un zumbador independiente a nivel de registro para las señales de recuperación previas a la aplicación |
