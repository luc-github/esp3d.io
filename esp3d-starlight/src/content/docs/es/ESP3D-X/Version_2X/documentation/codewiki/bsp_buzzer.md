---
title: "Módulo de zumbador BSP"
---

# Módulo de zumbador BSP

Vista a nivel de placa del zumbador: cómo un BSP conecta el controlador LEDC compartido. El lado de la aplicación (eventos de sonido, prioridades, personalización) corresponde al módulo de sonido, documentado en [buzzer.md](buzzer.md) y [sound_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/sound_system.md).

La antigua capa de aplicación (`Buzzer` class / `esp3d_buzzer`, `esp3d_notes.h`, `buzzer_bip()` bloqueante, `buzzer_play()` basado en malloc + tarea, `buzzer_tone.h`) se eliminó en a14.

---

## Pila

```mermaid
graph TD
    SND["Módulo de sonido (main/modules/buzzer/)\nesp3d_sound · secuenciador esp_timer\nbackend de tonos"]
    DRV["Controlador LEDC (hardware/common/drivers/buzzer/)\nbuzzer_configure() · buzzer_tone_start() · buzzer_tone_stop()"]
    BSP["BSP (boards/pibot_pendant_v1_0/components/bsp/)\nconstantes de board_config.h · buzzer_def.h · board_init()"]
    BSP -->|"buzzer_configure(&buzzer_cfg)"| DRV
    SND -->|"inicio / parada de tono"| DRV
```

---

## Constantes de la placa (`board_config.h`, PiBot)

| Constante | Valor | Significado |
|---|---|---|
| `BUZZER_PIN` | `GPIO_NUM_26` | Buzzer GPIO |
| `BUZZER_ACTIVE_HIGH_FLAG` | `1` | Nivel de GPIO para activar el zumbador |
| `BUZZER_PWM_FREQ_HZ` | `1000` | Frecuencia PWM predeterminada (cada nota define la suya) |
| `BUZZER_PWM_RESOLUTION_BITS` | `10` | Resolución del ciclo de trabajo |
| `BUZZER_PWM_TIMER_IDX` / `BUZZER_PWM_CHANNEL_IDX` | `1` / `1` | Temporizador / canal LEDC |
| `BUZZER_PWM_DUTY_PERCENT` | `15` | Volumen (1–50 %, 50 = máximo); se redujo porque se sospecha que los picos de corriente del SC8002B con pitidos rápidos y repetidos de tecla provocan reinicios por BROWNOUT (2026-11-01, sin confirmar en hardware) |

## `buzzer_def.h`

```c
buzzer_config_t buzzer_cfg = {
    .output_invert   = !BUZZER_ACTIVE_HIGH_FLAG, // Invert if not active-high
    .gpio_num        = BUZZER_PIN,
    .timer_idx       = BUZZER_PWM_TIMER_IDX,
    .channel_idx     = BUZZER_PWM_CHANNEL_IDX,
    .freq_hz         = BUZZER_PWM_FREQ_HZ,
    .resolution_bits = BUZZER_PWM_RESOLUTION_BITS,
    .duty_percent    = BUZZER_PWM_DUTY_PERCENT,
};
```

## `board_init()`

```c
#if (ESP3D_BUZZER_FEATURE)
    ret = buzzer_configure(&buzzer_cfg);
    if (ret != ESP_OK)
    {
        esp3d_log_e("Buzzer initialization failed");
        return ret;
    }
#endif  // ESP3D_BUZZER_FEATURE
```

---

## API del controlador (`hardware/common/drivers/buzzer/buzzer.h`)

| Función | Descripción |
|---|---|
| `buzzer_configure(const buzzer_config_t *config)` | Configuración del temporizador y del canal LEDC para el GPIO del zumbador |
| `buzzer_tone_start(uint16_t freq_hz)` | Tono continuo, no bloqueante, seguro desde un callback de `esp_timer`; `0` = silencio |
| `buzzer_tone_stop(void)` | Silencio, no bloqueante |

Solo el backend de tonos del módulo de sonido llama a `buzzer_tone_start()` / `buzzer_tone_stop()`, desde su callback de `esp_timer`, por lo que no existe ningún acceso concurrente al LEDC.

Las placas sin zumbador dejan `BUZZER_SERVICE` en OFF (hoy solo `pibot_pendant_v1_0` lo activa). Las apps Factory y el bootloader personalizado de PiBot tienen su propio código de zumbador independiente; consulte [buzzer.md](buzzer.md) "Factory App & Bootloader Buzzer".

---

## Módulos relacionados

- [buzzer](buzzer.md) — módulo de sonido, eventos, personalización
- [bsp_board_initialization](bsp_board_initialization.md) — `board_init()`
- [pibot_pendant_v1_0_bsp](pibot_pendant_v1_0_bsp.md) — BSP de PiBot
