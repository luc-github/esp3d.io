---
title: "Module Buzzer BSP"
---

# Module Buzzer BSP

Vue au niveau de la carte du buzzer : comment un BSP raccorde le pilote LEDC partagé. Le côté application (événements sonores, priorités, personnalisation) relève du module son, documenté dans [buzzer.md](buzzer.md) et [sound_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/sound_system.md).

L'ancienne couche application (`Buzzer` class / `esp3d_buzzer`, `esp3d_notes.h`, blocking `buzzer_bip()`, malloc + task based `buzzer_play()`, `buzzer_tone.h`) a été supprimée en a14.

---

## Pile

```mermaid
graph TD
    SND["Module son (main/modules/buzzer/)\nesp3d_sound · séquenceur esp_timer\nbackend de tonalité"]
    DRV["Pilote LEDC (hardware/common/drivers/buzzer/)\nbuzzer_configure() · buzzer_tone_start() · buzzer_tone_stop()"]
    BSP["BSP (boards/pibot_pendant_v1_0/components/bsp/)\nconstantes board_config.h · buzzer_def.h · board_init()"]
    BSP -->|"buzzer_configure(&buzzer_cfg)"| DRV
    SND -->|"démarrage / arrêt du ton"| DRV
```

---

## Constantes de carte (`board_config.h`, PiBot)

| Constante | Valeur | Signification |
|---|---|---|
| `BUZZER_PIN` | `GPIO_NUM_26` | GPIO du buzzer |
| `BUZZER_ACTIVE_HIGH_FLAG` | `1` | Niveau GPIO pour activer le buzzer |
| `BUZZER_PWM_FREQ_HZ` | `1000` | Fréquence PWM par défaut (chaque note définit la sienne) |
| `BUZZER_PWM_RESOLUTION_BITS` | `10` | Résolution du rapport cyclique |
| `BUZZER_PWM_TIMER_IDX` / `BUZZER_PWM_CHANNEL_IDX` | `1` / `1` | Minuterie / canal LEDC |
| `BUZZER_PWM_DUTY_PERCENT` | `15` | Volume (1–50 %, 50 = le plus fort) ; abaissé car les pics de courant du SC8002B lors de bips de touche rapides et répétés sont suspectés de provoquer des réinitialisations BROWNOUT (2026-11-01, non confirmé sur le matériel) |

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

## API du pilote (`hardware/common/drivers/buzzer/buzzer.h`)

| Fonction | Description |
|---|---|
| `buzzer_configure(const buzzer_config_t *config)` | Configuration de la minuterie + du canal LEDC pour la GPIO du buzzer |
| `buzzer_tone_start(uint16_t freq_hz)` | Tonalité continue, non bloquante, sûre depuis un callback `esp_timer` ; `0` = silence |
| `buzzer_tone_stop(void)` | Silence, non bloquant |

Seul le backend de tonalité du module son appelle `buzzer_tone_start()` / `buzzer_tone_stop()`, depuis son callback `esp_timer`, il n'y a donc pas d'accès concurrent au LEDC.

Les cartes sans buzzer laissent `BUZZER_SERVICE` OFF (aujourd'hui, seule `pibot_pendant_v1_0` l'active). Les applications Factory et le bootloader personnalisé PiBot possèdent leur propre code buzzer autonome, voir [buzzer.md](buzzer.md) "Factory App & Bootloader Buzzer".

---

## Modules associés

- [buzzer](buzzer.md) — module son, événements, personnalisation
- [bsp_board_initialization](bsp_board_initialization.md) — `board_init()`
- [pibot_pendant_v1_0_bsp](pibot_pendant_v1_0_bsp.md) — BSP PiBot
