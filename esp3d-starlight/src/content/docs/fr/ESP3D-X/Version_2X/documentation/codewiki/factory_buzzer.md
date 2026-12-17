---
title: "factory_buzzer"
---

# factory_buzzer

Le module `factory_buzzer` est un pilote de buzzer minimal et synchrone utilisé exclusivement au sein de la **Factory Application**. Il fournit un retour audio simple — un unique bip court — pendant les tests d'usine, le flashage du firmware et les opérations OTA, au moyen d'une technique d'onde carrée en bit-banging qui ne nécessite aucun périphérique LEDC/PWM ni aucune infrastructure FreeRTOS.

> **Périmètre :** Ce module ne couvre que le buzzer au niveau de l'application factory. Pour le buzzer complet du firmware principal du boîtier de commande (LEDC PWM + tâche FreeRTOS + séquences de tonalités), voir [bsp_buzzer](bsp_buzzer.md).

---

## Aperçu de l'architecture

`factory_buzzer` est l'un des pilotes matériels par carte qui forment la fine couche d'abstraction matérielle de l'application factory. Il se situe aux côtés de `factory_buttons`, `factory_encoder`, `factory_touch` et `factory_lcd_drivers`, en tant qu'enfant direct de `factory_app`.

```mermaid
graph TD
    FA[Factory Application]
    FA --> FC[factory_core<br/><i>app_main · menus · actions de mise à jour</i>]
    FA --> FG[factory_graphics<br/><i>gfx_* · snap_*</i>]
    FA --> FB[factory_buttons<br/><i>buttons_init · button_is_pressed</i>]
    FA --> FBZ[factory_buzzer<br/><i>buzzer_init · buzzer_beep_short</i>]
    FA --> FE[factory_encoder<br/><i>encoder_init · encoder_read</i>]
    FA --> FT[factory_touch<br/><i>touch_init · touch_read</i>]
    FA --> FL[factory_lcd_drivers<br/><i>st7796_* · st7262_* · ili9341_*</i>]
    FA --> FS[factory_sdcard<br/><i>sdcard_mount · sdcard_unmount</i>]
    FA --> FBT[custom_bootloader<br/><i>pibot uniquement · bips pré-application</i>]

    style FBZ fill:#f0a040,stroke:#c07010,color:#000
```

---

## Design Philosophy

The factory buzzer is intentionally minimal. The factory application runs before the main firmware is active and must operate in a stripped-down environment — no RTOS scheduler dependence, no heap pressure, no LEDC timer setup. The bit-bang approach satisfies all these constraints with zero peripheral configuration overhead.

The table below contrasts it with the full `bsp_buzzer` used by the main pendant firmware:

| Aspect | `factory_buzzer` | [`bsp_buzzer`](bsp_buzzer.md) (main app) |
|---|---|---|
| Signal generation | Bit-bang GPIO toggle | LEDC hardware PWM |
| Execution model | Synchronous / blocking | FreeRTOS task + queue |
| Interface | Plain C functions | C++ `Buzzer` class |
| Tone control | Fixed — 2700 Hz / 40 ms | `buzzer_tone_t[]` sequences |
| Frequency range | Single fixed value | Arbitrary per-tone `freq_hz` |
| ESP-IDF dependencies | `driver/gpio.h`, `esp_rom_sys.h` | LEDC, FreeRTOS, semaphore |
| Dynamic allocation | None | `malloc` for tone array |
| Context | Factory `app_main` task | Any FreeRTOS task |

---

## Board Support

The module is instantiated once per supported board. Each board's `hw_config.h` defines `BUZZER_PIN` as the GPIO number allocated to the buzzer transducer.

Boards without a physical buzzer set `BUZZER_PIN = GPIO_NUM_NC`. All ESP32-S3 series boards and the newer ESP32 variants include a `GPIO_IS_VALID_GPIO()` guard that silently no-ops on such boards. The `pibot_pendant_v1_0` is an older variant that predates the guard pattern — its `BUZZER_PIN` is always a real GPIO, so no guard is needed.

| Board | Physical buzzer | `GPIO_IS_VALID_GPIO` guard |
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
| `pibot_pendant_v1_0` | ✓ | ✗ (pin always valid) |

---

## File Structure

Each board ships its own copy of `buzzer.c` under `boards/<board>/Factory/main/`. The implementations are functionally identical across all guarded boards; the pibot variant simply omits the guards.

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

## API Reference

### `void buzzer_init(void)`

Configures `BUZZER_PIN` as a push-pull output and drives it low (silent).

- If `BUZZER_PIN == GPIO_NUM_NC`, returns immediately without touching any register.
- Must be called once from `app_main` before any call to `buzzer_beep_short`.
- Uses `gpio_config()` via a `gpio_config_t` struct; the internal `pin_bit()` helper constructs the bitmask safely.

### `void buzzer_beep_short(void)`

Emits a single short beep using a bit-banged square wave.

| Parameter | Value | Derivation |
|---|---|---|
| Frequency | 2700 Hz | `BEEP_FREQ_HZ` |
| Duration | 40 ms | `BEEP_DURATION_MS` |
| Half-period | ≈ 185 µs | `1 000 000 / (2 × 2700)` |
| Cycle count | 108 | `(2700 × 40) / 1000` |

- If `BUZZER_PIN == GPIO_NUM_NC`, returns immediately.
- **Blocking**: occupies the calling task for ≈ 40 ms. In the factory application this is acceptable — the call is made from `app_main` before any LVGL scheduler starts and no real-time constraint applies at that point.

### `static uint64_t pin_bit(gpio_num_t pin)` *(internal)*

Returns the 64-bit GPIO bitmask required by `gpio_config_t.pin_bit_mask`. Returns `0` for invalid (negative) pins, preventing undefined behaviour from a negative shift count inside `gpio_config()`.

```c
static uint64_t pin_bit(gpio_num_t pin)
{
    return GPIO_IS_VALID_GPIO(pin) ? (1ULL << pin) : 0ULL;
}
```

> Cette fonction utilitaire n'apparaît pas dans la variante `pibot_pendant_v1_0` car cette carte applique inconditionnellement un décalage à un numéro de GPIO dont la validité est connue.

---

## Chronogramme des signaux

### Forme d'onde carrée (une période)

```
          ← 185 µs →← 185 µs →
GPIO  ____|  HIGH   |   LOW   | HIGH ...
                                        × 108 cycles ≈ 40 ms total
```

### Séquence d'appels

```mermaid
sequenceDiagram
    participant App  as factory app_main
    participant BZ   as buzzer_beep_short()
    participant GPIO as pilote GPIO ESP32

    App->>BZ: buzzer_beep_short()
    activate BZ
    loop 108 cycles (~40 ms au total)
        BZ->>GPIO: gpio_set_level(BUZZER_PIN, 1)
        Note over BZ: esp_rom_delay_us(185 µs)
        BZ->>GPIO: gpio_set_level(BUZZER_PIN, 0)
        Note over BZ: esp_rom_delay_us(185 µs)
    end
    BZ-->>App: return
    deactivate BZ
```

---

## Initialization and Usage Flow

```mermaid
flowchart TD
    AM[app_main] --> BI[buzzer_init]
    AM --> OI[other hardware init\nbuttons · touch · display · encoder]

    BI --> GC{GPIO_IS_VALID_GPIO\nBUZZER_PIN ?}
    GC -- No  --> NOP1[return - no-op]
    GC -- Yes --> GP[gpio_config push-pull output\nset level LOW]
    GP --> RDY[Buzzer ready]

    RDY --> EV[User action / update event]
    EV --> BS[buzzer_beep_short]
    BS --> GC2{GPIO_IS_VALID_GPIO\nBUZZER_PIN ?}
    GC2 -- No  --> NOP2[return - no-op]
    GC2 -- Yes --> WV[Generate 108 square-wave cycles\n≈ 40 ms at 2700 Hz]
    WV --> DONE[return to caller]
```

---

## Variante de bootloader personnalisé (`pibot_pendant_v1_0` uniquement)

La carte `pibot_pendant_v1_0` est livrée avec un composant de bootloader ESP-IDF personnalisé (`Factory/custom_bootloader/hooks.c`) qui contient ses propres primitives de buzzer indépendantes. Elles s'exécutent au stade du bootloader — avant l'initialisation du framework d'application IDF — et ne peuvent donc pas partager de code ou de périphériques avec la couche de l'application factory.

L'implémentation utilise `gpio_ll_set_level()` (accès direct aux registres) plutôt que `gpio_set_level()` afin d'éviter toute dépendance au framework de pilote.

### Fonctions buzzer au stade du bootloader

| Fonction | Fréquence | Durée | Rôle |
|---|---|---|---|
| `buzzer_tone(freq_hz, duration_ms)` | Configurable | Configurable | Primitive bit-bang générique |
| `beep_short()` | 2700 Hz | 100 ms | Accuse réception de l'appui sur BTN3 en mode recovery |
| `beep_confirm()` | 2700 Hz + 3200 Hz | 150 ms + 150 ms | Confirme le succès de la réinitialisation OTA |

### Flux de démarrage en recovery avec retour du buzzer

```mermaid
flowchart TD
    BAI[bootloader_after_init] --> GI[Initialisation GPIO :\nbuzzer → sortie\nBTN3 → entrée + pull-up]
    GI --> W[Attente 100 ms - stabilisation du pull-up]
    W --> BP{BTN3 enfoncé ?}
    BP -- Non  --> NB[Démarrage normal - aucun bip]
    BP -- Oui --> BS[beep_short\n2700 Hz / 100 ms\nconfirmation]
    BS --> WR{Attente du relâchement de BTN3\nmax 5 s}
    WR -- Timeout --> NB
    WR -- Relâché --> BOE[backup_and_erase_otadata]
    BOE --> BC[beep_confirm\n2700 Hz + 3200 Hz\nsuccès]
    BC --> RST[Réinitialisation logicielle\nla partition factory démarre]
```

> The bootloader variant is deliberately self-contained. It shares the same `BUZZER_PIN` definition via `hw_config.h` but is compiled as a separate ESP-IDF bootloader component and linked into the bootloader image, not into the factory application binary.

---

## Component Dependencies

```mermaid
graph LR
    FBZ[factory_buzzer]
    HW[hw_config.h<br/><i>BUZZER_PIN</i>]
    GPIO[driver/gpio.h<br/><i>gpio_config · gpio_set_level</i>]
    ROM[esp_rom_sys.h<br/><i>esp_rom_delay_us</i>]

    FBZ --> HW
    FBZ --> GPIO
    FBZ --> ROM

    BSP[bsp_buzzer<br/><i>main app - not used by factory</i>]
    style BSP fill:#cccccc,stroke:#999,color:#333,stroke-dasharray: 5 5
```

`factory_buzzer` est un pilote feuille, sans dépendance d'exécution inter-modules. La seule relation d'exécution est que `factory_core` appelle `buzzer_beep_short()` aux points de confirmation d'action dans `app_main`.

---

## Relation avec les autres modules

| Module | Relation |
|---|---|
| [bsp_buzzer](bsp_buzzer.md) | Buzzer de l'application principale — LEDC + FreeRTOS ; sous-système entièrement séparé, non utilisé dans le contexte factory |
| [factory_app](factory_app.md) | Parent ; `app_main` appelle `buzzer_init()` au démarrage et `buzzer_beep_short()` pour confirmer les actions |
| [factory_buttons](factory_buttons.md) | Pilote d'entrée frère ; les deux sont initialisés ensemble dans `app_main` |
| [factory_hardware_drivers](factory_app.md) | Groupe frère contenant le buzzer, les boutons, l'encodeur et le tactile équivalents pour la famille de cartes ESP32-S3 |
| [custom_bootloader](factory_app.md) | `pibot_pendant_v1_0` uniquement — fournit un buzzer indépendant au niveau des registres pour la signalisation de recovery pré-application |
