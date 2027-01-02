---
title: "BSP-Buzzer-Modul"
---

# BSP-Buzzer-Modul

Boardansicht des Buzzers: wie ein BSP den gemeinsamen LEDC-Treiber anschließt. Die Anwendungsseite (Sound-Events, Prioritäten, Anpassung) ist das Soundmodul, dokumentiert in [buzzer.md](buzzer.md) und [sound_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/sound_system.md).

Die frühere Anwendungsschicht (`Buzzer`-Klasse / `esp3d_buzzer`, `esp3d_notes.h`, blockierendes `buzzer_bip()`, `buzzer_play()` auf Basis von malloc + Task, `buzzer_tone.h`) wurde in a14 entfernt.

---

## Stack

```mermaid
graph TD
    SND["Soundmodul (main/modules/buzzer/)\nesp3d_sound · esp_timer-Sequencer\nTon-Backend"]
    DRV["LEDC-Treiber (hardware/common/drivers/buzzer/)\nbuzzer_configure() · buzzer_tone_start() · buzzer_tone_stop()"]
    BSP["BSP (boards/pibot_pendant_v1_0/components/bsp/)\nKonstanten aus board_config.h · buzzer_def.h · board_init()"]
    BSP -->|"buzzer_configure(&buzzer_cfg)"| DRV
    SND -->|"Ton starten / stoppen"| DRV
```

---

## Board-Konstanten (`board_config.h`, PiBot)

| Konstante | Wert | Bedeutung |
|---|---|---|
| `BUZZER_PIN` | `GPIO_NUM_26` | Buzzer GPIO |
| `BUZZER_ACTIVE_HIGH_FLAG` | `1` | GPIO-Pegel für Buzzer ein |
| `BUZZER_PWM_FREQ_HZ` | `1000` | Standard-PWM-Frequenz (jeder Ton setzt ihre eigene fest) |
| `BUZZER_PWM_RESOLUTION_BITS` | `10` | Tastgradauflösung |
| `BUZZER_PWM_TIMER_IDX` / `BUZZER_PWM_CHANNEL_IDX` | `1` / `1` | LEDC-Timer / -Kanal |
| `BUZZER_PWM_DUTY_PERCENT` | `15` | Lautstärke (1–50 %, 50 = am lautesten); reduziert, weil vermutet wird, dass Stromspitzen des SC8002B bei schnell aufeinanderfolgenden Tastenton-Piepsen BROWNOUT-Resets verursachen (2026-11-01, nicht auf der Hardware bestätigt) |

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

## Treiber-API (`hardware/common/drivers/buzzer/buzzer.h`)

| Funktion | Beschreibung |
|---|---|
| `buzzer_configure(const buzzer_config_t *config)` | Einrichtung von LEDC-Timer + Kanal für den Buzzer-GPIO |
| `buzzer_tone_start(uint16_t freq_hz)` | Dauerhafter Ton, nicht blockierend, sicher aus einem `esp_timer`-Callback; `0` = Stille |
| `buzzer_tone_stop(void)` | Stille, nicht blockierend |

Nur das Ton-Backend des Soundmoduls ruft `buzzer_tone_start()` / `buzzer_tone_stop()` auf, und zwar aus seinem `esp_timer`-Callback heraus, daher gibt es keinen gleichzeitigen Zugriff auf den LEDC.

Boards ohne Buzzer lassen `BUZZER_SERVICE` auf OFF (heute aktiviert nur `pibot_pendant_v1_0` es). Die Factory-Apps und der eigene PiBot-Bootloader haben ihren eigenen eigenständigen Buzzer-Code, siehe [buzzer.md](buzzer.md) "Factory App & Bootloader Buzzer".

---

## Verwandte Module

- [buzzer](buzzer.md) — Soundmodul, Events, Anpassung
- [bsp_board_initialization](bsp_board_initialization.md) — `board_init()`
- [pibot_pendant_v1_0_bsp](pibot_pendant_v1_0_bsp.md) — PiBot BSP
