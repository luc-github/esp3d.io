---
title: "Entrées physiques BSP"
---

# Entrées physiques BSP

Le module `bsp_physical_inputs` fournit des pilotes de bas niveau pour les périphériques d'entrée physiques du PiBot CNC Pendant (`pibot_pendant_v1_0`). Il regroupe quatre périphériques matériels distincts — boutons poussoirs, encodeur rotatif, potentiomètre analogique et commutateur rotatif à 4 positions — derrière une API de configuration/lecture cohérente, utilisée par la couche BSP.

Ces pilotes se situent au bas de la pile d'entrée : ils gèrent le cycle de vie des périphériques matériels (GPIO, PCNT, ADC) et exposent de simples fonctions de lecture. Les callbacks d'initialisation de la carte du BSP convertissent ces lectures en événements d'appareil d'entrée LVGL et les acheminent vers l'écran actif sous forme de structures `control_event_t` typées.

---

## Position du module dans le HAL

```mermaid
graph TD
    subgraph Application["Couche application"]
        CNC["Écrans CNC<br/>(statut, jog, macros…)"]
    end

    subgraph BSP["Couche BSP - pibot_pendant_v1_0"]
        BINIT["board_init.c<br/>button_read_cb / encoder_read_cb<br/>potentiometer_read_cb / switch_read_cb"]
        CE["control_event_t<br/>+ événements LVGL personnalisés"]
        CTI["control_events_init()"]
    end

    subgraph PHY["bsp_physical_inputs - Pilotes d'entrées physiques"]
        BTN["phy_buttons<br/>Lecture GPIO avec anti-rebond"]
        ENC["phy_encoder<br/>Décodage de quadrature PCNT"]
        POT["phy_potentiometer<br/>ADC one-shot + filtre"]
        SW["phy_switch<br/>Décodage de position GPIO"]
    end

    subgraph HW["Périphériques matériels ESP32"]
        GPIO["GPIO"]
        PCNT["Unité PCNT"]
        ADC["ADC one-shot"]
    end

    CNC -- "LV_EVENT_PRESSED/KEY<br/>LV_EVENT_SWITCH_PRESSED/RELEASED<br/>LV_EVENT_POTENTIOMETER_CHANGED" --> BINIT
    BINIT -- "phy_buttons_read()" --> BTN
    BINIT -- "phy_encoder_read()" --> ENC
    BINIT -- "phy_potentiometer_read()" --> POT
    BINIT -- "phy_switch_read()" --> SW
    BTN --> GPIO
    SW --> GPIO
    ENC --> PCNT
    POT --> ADC
    CTI --> CE
    CE --> BINIT
```

> **Périmètre carte :** Ces pilotes sont utilisés exclusivement par `pibot_pendant_v1_0`. Les cartes à écran tactile uniquement (p. ex. `esp32s3_8048s043c`, `esp32_2432s028r`) n'instancient aucun pilote `phy_*`. Voir [bsp_board_initialization.md](bsp_board_initialization.md) pour le contexte complet de l'initialisation de la carte et [bsp_bsp_control_events.md](bsp_bsp_control_events.md) pour la couche d'acheminement des événements.

---

## Architecture des composants

```mermaid
graph LR
    subgraph bsp_physical_inputs
        subgraph phy_buttons["phy_buttons"]
            BC["phy_buttons_config.h<br/>phy_buttons_config_t"]
            BH["phy_buttons.h<br/>configurer / lire"]
        end
        subgraph phy_encoder["phy_encoder"]
            EC["phy_encoder_config.h<br/>phy_encoder_config_t"]
            EH["phy_encoder.h<br/>configurer / lire / désinitialisation"]
            EI["phy_encoder.c<br/>PCNT + file d'ISR"]
        end
        subgraph phy_potentiometer["phy_potentiometer"]
            PC["phy_potentiometer_config.h<br/>phy_potentiometer_config_t"]
            PH["phy_potentiometer.h<br/>configurer / lire"]
        end
        subgraph phy_switch["phy_switch"]
            SC["phy_switch_config.h<br/>phy_switch_config_t"]
            SH["phy_switch.h<br/>configurer / lire / get_state"]
        end
    end

    BC --> BH
    EC --> EH
    EH --> EI
    PC --> PH
    SC --> SH
```

Chaque sous-pilote suit le même schéma :

| Fichier | Rôle |
|---|---|
| `phy_<device>_config.h` | Structure de configuration (broches, temporisation, paramètres ADC) |
| `phy_<device>.h` | Déclarations de l'API publique |
| `phy_<device>.c` | Implémentation ; conserve l'état matériel statique |

---

## Référence des pilotes

### phy_buttons — Boutons poussoirs

**Fichiers :** `hardware/common/drivers/phy_buttons/`

#### Configuration

```c
typedef struct {
    gpio_num_t button_pins[3];  // GPIO pins for the 3 buttons
    bool pullups_enabled;       // Enable internal pull-up resistors
    uint32_t debounce_ms;       // Debounce window (milliseconds)
    bool active_low;            // true → pressed = GPIO low
} phy_buttons_config_t;
```

#### API

| Fonction | Description |
|---|---|
| `phy_buttons_configure(config)` | Initialise les broches GPIO selon la configuration |
| `phy_buttons_read(bool states[3])` | Lit les 3 boutons avec rebond ; définit `states[i] = true` lorsqu'ils sont enfoncés |

#### Notes de comportement
- Les trois boutons sont lus en un seul appel ; le BSP traite les transitions d'enfoncement et de relâchement en passes séparées afin de ne pas manquer les événements multi-boutons.
- `active_low = true` est la valeur matérielle par défaut sur le boîtier de commande (les boutons ramènent la GPIO à GND lorsqu'ils sont enfoncés, pull-up activés).

---

### phy_encoder — Encodeur rotatif

**Fichiers :** `hardware/common/drivers/phy_encoder/`

#### Configuration

```c
typedef struct {
    gpio_num_t pin_a;               // Phase A GPIO
    gpio_num_t pin_b;               // Phase B GPIO
    bool pullups_enabled;           // Enable internal pull-ups
    uint32_t debounce_us;           // (reserved — PCNT glitch filter used instead)
    uint32_t min_step_interval_us;  // (reserved — adaptive throttle in BSP)
    uint32_t steps_per_rev;         // Pulses per full revolution (informational)
    int32_t pcnt_high_limit;        // PCNT counter upper wrap limit
    int32_t pcnt_low_limit;         // PCNT counter lower wrap limit
    uint32_t pcnt_glitch_ns;        // Glitch filter threshold (nanoseconds)
} phy_encoder_config_t;
```

#### API

| Fonction | Description |
|---|---|
| `phy_encoder_configure(config)` | Crée l'unité PCNT, deux canaux quadrature, le filtre anti-glitch, les callbacks de point de surveillance, et démarre le comptage |
| `phy_encoder_read(int32_t *steps)` | Retourne le nombre de clics depuis le dernier appel ; remet le compteur PCNT à zéro |
| `phy_encoder_get_total_steps(int32_t *total)` | Retourne le nombre absolu de clics cumulés depuis l'initialisation |
| `phy_encoder_reset_steps()` | Remet à zéro le compteur cumulé et efface l'unité PCNT |
| `phy_encoder_get_config(config)` | Copie la configuration active dans la structure fournie par l'appelant |
| `phy_encoder_deinit()` | Arrête, désactive et supprime l'unité PCNT ; libère la file d'événements |

#### Interne : décodage quadrature PCNT

```mermaid
sequenceDiagram
    participant HW as "Broches de l'encodeur (A, B)"
    participant PCNT as "Unité PCNT (ESP-IDF)"
    participant ISR as "encoder_pcnt_on_reach (ISR)"
    participant Q as "File FreeRTOS"
    participant Read as "phy_encoder_read()"

    HW->>PCNT: Transitions de front sur A/B
    PCNT->>PCNT: Décodage en quadrature (±1 par clic, mode 4X)
    PCNT-->>ISR: Point de surveillance atteint (limite haute/basse)
    ISR->>Q: xQueueSendFromISR(watch_point_value)
    Read->>PCNT: pcnt_unit_get_count()
    Read->>Q: Vidage des événements de surveillance → réinitialisation si limite atteinte
    Read->>Read: accumulated += raw_count<br/>clicks = accumulated/4 − last_clicks
    Read->>PCNT: pcnt_unit_clear_count()
    Read-->>BSP: delta de clics
```

- **Mode 4X** — les deux front de A et de B sont comptés, ce qui donne 4 impulsions par cran mécanique.
- **Points de surveillance de limite** (`pcnt_high_limit`, `pcnt_low_limit`) déclenchent une ISR lorsque le compteur déborde ; l'ISR met l'événement en file afin que `phy_encoder_read()` puisse réinitialiser le cumul lors du prochain cycle d'interrogation.
- **Filtre anti-glitch** — un filtre matériel de 500 ns (codé en dur, remplace `pcnt_glitch_ns`) supprime le rebond des contacts au niveau du PCNT.
- **Priorité d'interruption 1** est utilisée pour maintenir une faible latence IRQ de l'encodeur sans entrer en conflit avec les périphériques de priorité supérieure.

---

### phy_potentiometer — Potentiomètre analogique

**Fichiers :** `hardware/common/drivers/phy_potentiometer/`

#### Configuration

```c
typedef struct {
    gpio_num_t pin;              // GPIO / ADC input pin
    adc_channel_t channel;       // ESP-IDF ADC channel
    adc_bitwidth_t width;        // ADC resolution (e.g. ADC_BITWIDTH_12)
    adc_atten_t atten;           // Input attenuation (e.g. ADC_ATTEN_DB_12)
    bool filter_enabled;         // Enable multi-sample averaging
    uint32_t filter_samples;     // Number of samples to average
} phy_potentiometer_config_t;
```

#### API

| Fonction | Description |
|---|---|
| `phy_potentiometer_configure(config)` | Initialise la poignée ADC oneshot avec le canal et l'atténuation indiqués |
| `phy_potentiometer_read(uint32_t *value)` | Retourne la lecture ADC brute (0–4095 en 12 bits) ; applique une moyenne multi-échantillons lorsque `filter_enabled = true` |

#### Utilisation dans le BSP

Le callback BSP `potentiometer_read_cb` convertit la valeur brute 0–4095 en 0–100 et applique des **seuils de bruit adaptatifs** :

| Condition | Seuil appliqué |
|---|---|
| Après `POT_INACTIVITY_THRESHOLD_MS` sans changement | `POT_WAKE_THRESHOLD_MAPPED` (élevé — empêche le réveil dû au bruit ADC) |
| Inversion de sens détectée (utilisation active) | 1 (ultrasensible) |
| Sens descendant (utilisation active) | 2 |
| Sens ascendant (utilisation active) | 3 |

Lorsqu'un seuil est dépassé, le BSP déclenche `LV_EVENT_POTENTIOMETER_CHANGED` avec `control_event_t.steps` défini à la valeur mappée 0–100.

Le potentiomètre est utilisé comme **sélecteur de vue** sur l'écran d'état CNC (`status_screen.cpp`) pour parcourir les vues position / override / données du planner. Voir [cnc_common_screens.md](cnc_shared.md) pour l'utilisation au niveau de l'écran.

---

### phy_switch — Commutateur rotatif à 4 positions

**Fichiers :** `hardware/common/drivers/phy_switch/`

#### Configuration

```c
typedef struct {
    gpio_num_t pins[3];      // 3 GPIO pins encoding 4 positions (binary)
    bool pullups_enabled;    // Enable internal pull-up resistors
    uint32_t debounce_ms;    // Debounce window (milliseconds)
} phy_switch_config_t;
```

#### API

| Fonction | Description |
|---|---|
| `phy_switch_configure(config)` | Initialise les broches GPIO selon la configuration |
| `phy_switch_read(bool *states)` | Décode la position actuelle ; remplit `states[4]` en one-hot (seul `states[pos] = true`) ; retourne `ESP_ERR_INVALID_RESPONSE` pour les combinaisons de broches illégales (bruit de transition) |
| `phy_switch_get_state(uint32_t *key_code)` | Retourne l'index de la position actuelle (0–3) |

#### Notes de comportement
- **3 broches GPIO → 4 positions** grâce à un encodage binaire. Les combinaisons invalides (qui ne correspondent pas à un motif 3 bits valide pour les positions 0–3) retournent `ESP_ERR_INVALID_RESPONSE`.
- Le BSP ignore les retours invalides sans appeler `activity_process_event()`, ce qui empêche les réveils d'écran intempestifs lors des changements de position.
- Les événements du commutateur pilotent la sélection de l'axe et de la taille de pas dans l'écran de jog et les écrans de macros. Voir [cnc_common_screens.md](cnc_shared.md).

---

## Flux de données : de l'entrée physique à l'écran LVGL

```mermaid
flowchart TD
    subgraph HW["Matériel"]
        BTN_HW["Boutons poussoirs<br/>GPIO x3"]
        ENC_HW["Encodeur<br/>GPIO A/B → PCNT"]
        POT_HW["Potentiomètre<br/>GPIO → ADC"]
        SW_HW["Sélecteur rotatif<br/>GPIO x3"]
    end

    subgraph PHY["bsp_physical_inputs"]
        BTN_DRV["phy_buttons_read()"]
        ENC_DRV["phy_encoder_read()"]
        POT_DRV["phy_potentiometer_read()"]
        SW_DRV["phy_switch_read()"]
    end

    subgraph BSP["BSP board_init - rappels indev LVGL"]
        BCB["button_read_cb()"]
        ECB["encoder_read_cb()"]
        PCB["potentiometer_read_cb()"]
        SCB["switch_read_cb()"]
        ACT["activity_process_event()"]
    end

    subgraph LVGL_EVT["Distribution des événements LVGL"]
        EVT_P["LV_EVENT_PRESSED / RELEASED<br/>(control_family: BUTTONS)"]
        EVT_K["LV_EVENT_KEY<br/>(control_family: ENCODER, steps: ±1)"]
        EVT_SW["LV_EVENT_SWITCH_PRESSED / RELEASED<br/>(control_family: SWITCH, btn_id: 0-3)"]
        EVT_POT["LV_EVENT_POTENTIOMETER_CHANGED<br/>(control_family: POTENTIOMETER, steps: 0-100)"]
    end

    subgraph APP["Écran LVGL actif"]
        SCREEN["on_button_event / switch_event_cb<br/>encoder_event_handler / potentiometer_event_cb"]
    end

    BTN_HW --> BTN_DRV --> BCB
    ENC_HW --> ENC_DRV --> ECB
    POT_HW --> POT_DRV --> PCB
    SW_HW --> SW_DRV --> SCB

    BCB -->|vérification réveil| ACT
    ECB -->|vérification réveil| ACT
    PCB -->|vérification réveil| ACT
    SCB -->|état valide uniquement| ACT

    BCB --> EVT_P
    ECB --> EVT_K
    PCB --> EVT_POT
    SCB --> EVT_SW

    EVT_P --> SCREEN
    EVT_K --> SCREEN
    EVT_POT --> SCREEN
    EVT_SW --> SCREEN
```

---

## Structure des événements de contrôle

Les quatre pilotes rapportent via le type partagé `control_event_t` défini dans le BSP :

```c
typedef struct {
    lv_indev_t      *indev;          // LVGL input-device handle (set by BSP callback)
    uint32_t         btn_id;          // Button index (0–2) or switch position (0–3)
    lv_indev_type_t  type;            // LV_INDEV_TYPE_BUTTON / LV_INDEV_TYPE_ENCODER / LV_INDEV_TYPE_POINTER
    control_family_t family_id;       // CONTROL_FAMILY_BUTTONS / ENCODER / SWITCH / POTENTIOMETER
    int32_t          steps;           // Encoder: ±1 per normalised click; Potentiometer: mapped 0–100
    uint32_t         press_duration;  // Buttons: ms held before release; others: 0
} control_event_t;
```

Les codes d'événements LVGL personnalisés sont enregistrés au démarrage par `control_events_init()` :

```c
LV_EVENT_SWITCH_PRESSED        = lv_event_register_id();
LV_EVENT_SWITCH_RELEASED       = lv_event_register_id();
LV_EVENT_POTENTIOMETER_CHANGED = lv_event_register_id();
```

Les événements LVGL standard (`LV_EVENT_PRESSED`, `LV_EVENT_RELEASED`, `LV_EVENT_KEY`) sont respectivement réutilisés pour les boutons et l'encodeur.

Consultez [bsp_bsp_control_events.md](bsp_bsp_control_events.md) pour la taxonomie complète des événements de contrôle et le cycle de vie de leur enregistrement.

---

## Limitation adaptative de la vitesse de l'encodeur

Le rappel d'encodeur du BSP limite la fréquence de sortie en fonction de la vitesse à laquelle l'utilisateur tourne, ce qui évite la saturation de la file LVGL tout en conservant une réponse fluide lors des rotations rapides :

```mermaid
flowchart TD
    R["phy_encoder_read() → clics ≠ 0"]
    T["Mesurer time_since_last (ms)"]
    S1{"≥ seuil SLOW ?"}
    S2{"≥ seuil NORMAL ?"}
    S3{"≥ seuil FAST ?"}

    R --> T --> S1
    S1 -- oui --> I1["min_interval = 80 ms"]
    S1 -- non --> S2
    S2 -- oui --> I2["min_interval = 40 ms"]
    S2 -- non --> S3
    S3 -- oui --> I3["min_interval = 20 ms"]
    S3 -- non --> I4["min_interval = 10 ms"]

    I1 & I2 & I3 & I4 --> CHK{"time_since_last ≥ min_interval ?"}
    CHK -- oui --> SEND["Envoyer jusqu'à 5 événements LV_EVENT_KEY<br/>(pas = ±1 chacun, direction = LV_KEY_LEFT/RIGHT)"]
    CHK -- non --> SKIP["Ignorer (data->state = RELEASED)"]
```

- Un maximum de 5 événements par appel de rappel empêche l'accumulation en cascade dans la file LVGL lors des rotations rapides.
- L'option de compilation `ENCODER_INVERT_ROTATION` inverse `clicks` avant le mappage de la direction, ce qui permet un montage physique dans les deux orientations sans modifier le pilote.

---

## Intégration du réveil

Les quatre rappels BSP participent au **gestionnaire d'activité** pour prendre en charge l'atténuation et la mise en veille de l'écran :

```mermaid
sequenceDiagram
    participant DRV as "pilote phy_*"
    participant CB as "callback de lecture BSP"
    participant AM as "activity_process_event()"
    participant UI as "Écran LVGL actif"

    CB->>DRV: lire l'état matériel
    DRV-->>CB: état modifié
    CB->>AM: activity_process_event()
    alt Le système était endormi
        AM-->>CB: renvoie false (événement de réveil)
        CB->>CB: consomme l'entrée - NE PAS envoyer à l'UI
        Note over CB: Évite un jog/une action accidentelle au réveil
    else Le système était déjà réveillé
        AM-->>CB: renvoie true
        CB->>UI: lv_obj_send_event(active_screen, …, &control_event)
    end
```

**Différence clé :** `phy_switch_read()` renvoie `ESP_ERR_INVALID_RESPONSE` pour les combinaisons GPIO invalides (bruit de transition mécanique). Le rappel BSP `switch_read_cb` ignore complètement `activity_process_event()` dans ce cas, ce qui évite les réveils accidentels provoqués par le rebond du commutateur entre les positions.

---

## Cycle de vie du PCNT de l'encodeur

```mermaid
stateDiagram-v2
    [*] --> Unconfigured
    Unconfigured --> Configured : phy_encoder_configure()
    note right of Configured
        Unité PCNT créée
        Deux canaux quadrature installés
        Filtre anti-rebonds réglé (500 ns)
        Points de surveillance : limites haute + basse
        Callback ISR enregistré
        File créée (profondeur 10)
        Compteur remis à zéro et démarré
    end note
    Configured --> Counting : pcnt_unit_start()
    Counting --> Counting : pcnt_unit_get_count() + clear [par lecture]
    Counting --> LimitHit : Point de surveillance déclenché → ISR → file
    LimitHit --> Counting : phy_encoder_read() vide la file → réinitialise l'accumulateur
    Counting --> Unconfigured : phy_encoder_deinit()
    note right of Unconfigured
        pcnt_unit_stop()
        pcnt_unit_disable()
        pcnt_del_unit()
        vQueueDelete()
        Variables d'état remises à zéro
    end note
```

---

## Matrice de support des cartes

| Carte | Boutons | Encodeur | Potentiomètre | Commutateur | Tactile |
|---|:---:|:---:|:---:|:---:|:---:|
| `pibot_pendant_v1_0` | ✅ | ✅ | ✅ | ✅ | ✅ |
| `esp32_2432s028r` | — | — | — | — | ✅ |
| `esp32_3248s035c/r` | — | — | — | — | ✅ |
| `esp32s3_4827s043c` | — | — | — | — | ✅ |
| `esp32s3_8048s043c/050c/070c` | — | — | — | — | ✅ |
| `esp32s3_bzm_tft35_gt911` | — | — | — | — | ✅ |
| `esp32s3_hmi43v3` | — | — | — | — | ✅ |
| `esp32s3_zx3d50ce02s_usrc_4832` | — | — | — | — | ✅ |
| `dlc32_max_lcd` | — | — | — | — | ✅ |
| `fysetc_wifi_pro` | — | — | — | — | — |

Les pilotes de contrôleurs tactiles de toutes les cartes sont décrits dans [bsp_touch_controllers.md](bsp_touch_controllers.md).

---

## Récapitulatif de l'utilisation des périphériques ESP-IDF

| Pilote | Périphérique ESP-IDF | API principale |
|---|---|---|
| `phy_buttons` | GPIO | `gpio_config()`, `gpio_get_level()` |
| `phy_encoder` | PCNT (unité de comptage d'impulsions) | `pcnt_new_unit()`, `pcnt_new_channel()`, `pcnt_unit_register_event_callbacks()`, `pcnt_unit_get_count()` |
| `phy_potentiometer` | ADC Oneshot | `adc_oneshot_new_unit()`, `adc_oneshot_config_channel()`, `adc_oneshot_read()` |
| `phy_switch` | GPIO | `gpio_config()`, `gpio_get_level()` |

> **Note mémoire :** tout l'état des pilotes est conservé dans des variables statiques. Aucune allocation dans le tas n'est effectuée après `phy_encoder_configure()` (qui alloue une file FreeRTOS de profondeur 10 pour les événements PCNT). Cela respecte la contrainte du projet visant à éviter toute allocation dans le tas à l'exécution sur les chemins critiques. Consultez `docs/guides/esp32_memory_constraints.md` pour la politique d'allocation complète.

---

## Modules associés

| Module | Relation |
|---|---|
| [bsp_board_initialization.md](bsp_board_initialization.md) | Héberge le `board_init()` du BSP qui appelle `phy_*_configure()` et enregistre les rappels indev LVGL |
| [bsp_bsp_control_events.md](bsp_bsp_control_events.md) | Définit `control_event_t`, `control_family_t` et les identifiants d'événements LVGL personnalisés consommés par les appelants de ce module |
| [bsp_touch_controllers.md](bsp_touch_controllers.md) | Sous-système d'entrée parallèle pour le tactile capacitif/résistif ; partage le même cycle de vie `board_init` du BSP |
| [bsp_bus_drivers.md](bsp_bus_drivers.md) | Pilotes de bus I2C/SPI utilisés par les contrôleurs tactiles ; aucune dépendance directe depuis les pilotes `phy_*` |
| [bsp_sensor_analog.md](bsp_sensor_analog.md) | Pilote de capteur ADC généraliste ; `phy_potentiometer` est une instance spécialisée du même schéma ADC oneshot |
| [cnc_common_screens.md](cnc_shared.md) | Écrans de l'interface CNC qui consomment les événements `control_event_t` provenant des boutons, de l'encodeur, du potentiomètre et du commutateur |
