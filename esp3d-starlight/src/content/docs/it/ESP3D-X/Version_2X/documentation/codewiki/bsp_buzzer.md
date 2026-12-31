---
title: "Modulo buzzer BSP"
---

# Modulo buzzer BSP

Visione a livello di scheda del buzzer: come un BSP collega il driver LEDC condiviso. Il lato applicativo (eventi audio, priorità, personalizzazione) è il modulo audio, documentato in [buzzer.md](buzzer.md) e [sound_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/sound_system.md).

Il precedente livello applicativo (`Buzzer` class / `esp3d_buzzer`, `esp3d_notes.h`, `buzzer_bip()` bloccante, `buzzer_play()` basato su malloc + task, `buzzer_tone.h`) è stato rimosso in a14.

---

## Stack

```mermaid
graph TD
    SND["Modulo audio (main/modules/buzzer/)\nesp3d_sound · sequencer esp_timer\nbackend dei toni"]
    DRV["Driver LEDC (hardware/common/drivers/buzzer/)\nbuzzer_configure() · buzzer_tone_start() · buzzer_tone_stop()"]
    BSP["BSP (boards/pibot_pendant_v1_0/components/bsp/)\ncostanti board_config.h · buzzer_def.h · board_init()"]
    BSP -->|"buzzer_configure(&buzzer_cfg)"| DRV
    SND -->|"avvio / arresto del tono"| DRV
```

---

## Costanti della scheda (`board_config.h`, PiBot)

| Costante | Valore | Significato |
|---|---|---|
| `BUZZER_PIN` | `GPIO_NUM_26` | Buzzer GPIO |
| `BUZZER_ACTIVE_HIGH_FLAG` | `1` | Livello GPIO per buzzer attivo |
| `BUZZER_PWM_FREQ_HZ` | `1000` | Frequenza PWM predefinita (ogni nota imposta la propria) |
| `BUZZER_PWM_RESOLUTION_BITS` | `10` | Risoluzione del duty cycle |
| `BUZZER_PWM_TIMER_IDX` / `BUZZER_PWM_CHANNEL_IDX` | `1` / `1` | Timer / canale LEDC |
| `BUZZER_PWM_DUTY_PERCENT` | `15` | Volume (1–50 %, 50 = massimo); ridotto perché si sospetta che i picchi di corrente dello SC8002B nei beep rapidi ripetuti dei tasti causino reset BROWNOUT (2026-11-01, non confermato sull'hardware) |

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

## API del driver (`hardware/common/drivers/buzzer/buzzer.h`)

| Funzione | Descrizione |
|---|---|
| `buzzer_configure(const buzzer_config_t *config)` | Configurazione del timer LEDC e del canale per il GPIO del buzzer |
| `buzzer_tone_start(uint16_t freq_hz)` | Tono continuo, non bloccante, sicuro da una callback `esp_timer`; `0` = silenzio |
| `buzzer_tone_stop(void)` | Silenzio, non bloccante |

Solo il backend dei toni del modulo audio chiama `buzzer_tone_start()` / `buzzer_tone_stop()`, dalla sua callback `esp_timer`, quindi non esiste un accesso concorrente al LEDC.

Le schede senza buzzer lasciano `BUZZER_SERVICE` su OFF (oggi solo `pibot_pendant_v1_0` lo abilita). Le app Factory e il bootloader personalizzato di PiBot hanno un codice buzzer autonomo proprio, vedi [buzzer.md](buzzer.md) "Factory App & Bootloader Buzzer".

---

## Moduli correlati

- [buzzer](buzzer.md) — modulo audio, eventi, personalizzazione
- [bsp_board_initialization](bsp_board_initialization.md) — `board_init()`
- [pibot_pendant_v1_0_bsp](pibot_pendant_v1_0_bsp.md) — BSP di PiBot
