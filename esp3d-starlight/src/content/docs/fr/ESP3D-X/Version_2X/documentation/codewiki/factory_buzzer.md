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

## Philosophie de conception

Le buzzer d'usine est volontairement minimal. L'application d'usine s'exécute avant que le firmware principal soit actif et doit fonctionner dans un environnement épuré — aucune dépendance vis-à-vis du planificateur RTOS, aucune pression sur la mémoire tas, aucune configuration de minuterie LEDC. L'approche bit-bang satisfait toutes ces contraintes sans aucune surcharge de configuration périphérique.

Le tableau ci-dessous le compare au `bsp_buzzer` complet utilisé par le firmware principal du boîtier de commande :

| Aspect | `factory_buzzer` | [`bsp_buzzer`](bsp_buzzer.md) (app principale) |
|---|---|---|
| Génération du signal | Basculement GPIO bit-bang | PWM matériel LEDC |
| Modèle d'exécution | Synchrone / bloquant | Tâche FreeRTOS + file |
| Interface | Fonctions C simples | Classe C++ `Buzzer` |
| Contrôle du ton | Fixe — 2700 Hz / 40 ms | Séquences `buzzer_tone_t[]` |
| Plage de fréquences | Une seule valeur fixe | `freq_hz` arbitraire par ton |
| Dépendances ESP-IDF | `driver/gpio.h`, `esp_rom_sys.h` | LEDC, FreeRTOS, sémaphore |
| Allocation dynamique | Aucune | `malloc` pour le tableau de tons |
| Contexte | Tâche `app_main` d'usine | Toute tâche FreeRTOS |

---

## Support des cartes

Le module est instancié une fois par carte prise en charge. Le fichier `hw_config.h` de chaque carte définit `BUZZER_PIN` comme le numéro de GPIO alloué au transducteur du buzzer.

Les cartes sans buzzer physique définissent `BUZZER_PIN = GPIO_NUM_NC`. Toutes les cartes de la série ESP32-S3 et les variantes ESP32 plus récentes incluent une garde `GPIO_IS_VALID_GPIO()` qui ne fait rien silencieusement sur de telles cartes. Le `pibot_pendant_v1_0` est une variante plus ancienne antérieure à ce schéma de garde — son `BUZZER_PIN` est toujours un GPIO réel, donc aucune garde n'est nécessaire.

| Carte | Buzzer physique | Garde `GPIO_IS_VALID_GPIO` |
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
| `pibot_pendant_v1_0` | ✓ | ✗ (broche toujours valide) |

---

## Structure des fichiers

Chaque carte fournit sa propre copie de `buzzer.c` sous `boards/<board>/Factory/main/`. Les implémentations sont fonctionnellement identiques sur toutes les cartes avec garde ; la variante pibot omet simplement les gardes.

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

Configure `BUZZER_PIN` en sortie push-pull et le maintient à l'état bas (silencieux).

- Si `BUZZER_PIN == GPIO_NUM_NC`, retourne immédiatement sans toucher à aucun registre.
- Doit être appelé une seule fois depuis `app_main` avant tout appel à `buzzer_beep_short`.
- Utilise `gpio_config()` au moyen d'une structure `gpio_config_t` ; le helper interne `pin_bit()` construit le masque de bits en toute sécurité.

### `void buzzer_beep_short(void)`

Émet un unique bip court à l'aide d'une onde carrée obtenue par bit-banging.

| Paramètre | Valeur | Dérivation |
|---|---|---|
| Fréquence | 2700 Hz | `BEEP_FREQ_HZ` |
| Durée | 40 ms | `BEEP_DURATION_MS` |
| Half-period | ≈ 185 µs | `1 000 000 / (2 × 2700)` |
| Nombre de cycles | 108 | `(2700 × 40) / 1000` |

- Si `BUZZER_PIN == GPIO_NUM_NC`, retourne immédiatement.
- **Bloquant** : occupe la tâche appelante pendant ≈ 40 ms. Dans l'application d'usine, cela est acceptable — l'appel est effectué depuis `app_main` avant le démarrage de tout ordonnanceur LVGL et aucune contrainte temps réel ne s'applique à ce moment-là.

### `static uint64_t pin_bit(gpio_num_t pin)` *(internal)*

Retourne le masque de bits GPIO 64 bits requis par `gpio_config_t.pin_bit_mask`. Retourne `0` pour les broches invalides (négatives), ce qui évite un comportement indéfini dû à un nombre de décalage négatif dans `gpio_config()`.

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

## Flux d'initialisation et d'utilisation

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

> La variante pour le bootloader est volontairement autonome. Elle partage la même définition de `BUZZER_PIN` via `hw_config.h`, mais est compilée comme un composant bootloader ESP-IDF distinct et liée à l'image du bootloader, et non au binaire de l'application d'usine.

---

## Dépendances des composants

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
