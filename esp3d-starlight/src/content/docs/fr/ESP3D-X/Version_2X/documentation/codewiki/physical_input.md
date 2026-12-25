---
title: "Module des entrées physiques"
---

# Module des entrées physiques

## Introduction

Le module **physical_inputs** fournit des pilotes matériels de bas niveau pour les dispositifs d'entrée discrets, sans écran tactile, utilisés sur les cartes de boîtier de commande CNC. C'est le seul sous-module de la couche BSP qui traite exclusivement les commandes mécaniques actionnées par l'opérateur : boutons-poussoirs, un codeur rotatif quadraturaire, un sélecteur à plusieurs positions et un potentiomètre analogique.

Chaque pilote est autonome : il expose un cycle de vie **configure / read / deinit** et reste indépendant de la carte. Le câblage propre à chaque carte (numéros de GPIO, canaux ADC, politique de pull-up, temporisation d'anti-rebond, etc.) est injecté à l'exécution au moyen de structures de configuration typées, ce qui permet de partager le code du pilote entre toutes les variantes de carte prises en charge.

Le module se trouve à :

```
hardware/common/drivers/
├── phy_buttons/
│   ├── phy_buttons_config.h        ← configuration type
│   └── phy_buttons.h / .c          ← implementation
├── phy_encoder/
│   ├── phy_encoder_config.h        ← configuration type
│   └── phy_encoder.h / .c          ← implementation (PCNT-based)
├── phy_potentiometer/
│   ├── phy_potentiometer_config.h  ← configuration type
│   └── phy_potentiometer.h / .c    ← implementation (ADC oneshot)
└── phy_switch/
    ├── phy_switch_config.h         ← configuration type
    └── phy_switch.h / .c           ← implementation
```

---

## Aperçu de l'architecture

```mermaid
graph TD
    subgraph physical_inputs["physical_inputs - hardware/common/drivers"]
        BTN["phy_buttons\nGPIO + anti-rebond\n3 boutons-poussoirs"]
        ENC["phy_encoder\nESP-IDF PCNT\ndécodage quadraturaire"]
        POT["phy_potentiometer\nADC oneshot\nposition du curseur"]
        SWT["phy_switch\nGPIO + anti-rebond\nsélecteur 4 positions"]
    end

    subgraph bsp["Couche BSP - boards/pibot_pendant_v1_0/components/bsp"]
        BI["board_init()\ninit_lvgl()"]
        BRC["button_read_cb()"]
        ERC["encoder_read_cb()"]
        PRC["potentiometer_read_cb()"]
        SRC["switch_read_cb()"]
    end

    subgraph lvgl_indev["Couche périphérique d'entrée LVGL"]
        BTN_INDEV["lv_indev\nLV_INDEV_TYPE_BUTTON\n(boutons)"]
        ENC_INDEV["lv_indev\nLV_INDEV_TYPE_ENCODER"]
        POT_INDEV["lv_indev\nLV_INDEV_TYPE_POINTER\n(potentiomètre)"]
        SWT_INDEV["lv_indev\nLV_INDEV_TYPE_BUTTON\n(sélecteur)"]
    end

    subgraph events["Système d'événements de contrôle"]
        CE["control_event_t\nDescripteur d'événement unifié"]
        CEI["control_events_init()\nCodes d'événements LVGL personnalisés"]
    end

    SCR["Écran actif\nlv_screen_active()"]

    BTN -->|"phy_buttons_read()"| BRC
    ENC -->|"phy_encoder_read()"| ERC
    POT -->|"phy_potentiometer_read()"| PRC
    SWT -->|"phy_switch_read()"| SRC

    BRC --> BTN_INDEV
    ERC --> ENC_INDEV
    PRC --> POT_INDEV
    SRC --> SWT_INDEV

    BTN_INDEV -->|"LV_EVENT_PRESSED / RELEASED\n+ control_event_t"| SCR
    ENC_INDEV -->|"LV_EVENT_KEY\n+ control_event_t"| SCR
    POT_INDEV -->|"LV_EVENT_POTENTIOMETER_CHANGED\n+ control_event_t"| SCR
    SWT_INDEV -->|"LV_EVENT_SWITCH_PRESSED / RELEASED\n+ control_event_t"| SCR

    BI -->|"phy_buttons_configure()"| BTN
    BI -->|"phy_encoder_configure()"| ENC
    BI -->|"phy_potentiometer_configure()"| POT
    BI -->|"phy_switch_configure()"| SWT
    BI --> CEI
    CEI --> CE
```

---

## Descriptions des composants

### 1. `phy_buttons` — Boutons-poussoirs physiques

**Files:** `phy_buttons_config.h`, `phy_buttons.h`, `phy_buttons.c`

Gère jusqu'à **3 boutons-poussoirs indépendants** connectés à des broches GPIO. Le pilote gère en interne le rebond et la polarité du niveau actif, et expose une interface de lecture simple sous forme de tableau de booléens.

#### Structure de configuration

```c
typedef struct {
    gpio_num_t button_pins[3]; // GPIO pins for the 3 buttons
    bool       pullups_enabled; // Enable internal pull-up resistors
    uint32_t   debounce_ms;     // Debounce time in milliseconds
    bool       active_low;      // true = pressed when GPIO reads 0
} phy_buttons_config_t;
```

| Champ              | Type         | Description                                            |
|--------------------|--------------|--------------------------------------------------------|
| `button_pins[3]`   | `gpio_num_t` | Numéros de GPIO, un par bouton (index 0–2)             |
| `pullups_enabled`  | `bool`       | Active les pull-up internes d'ESP-IDF                  |
| `debounce_ms`      | `uint32_t`   | Filtre d'anti-rebond des contacts, généralement 20–50 ms |
| `active_low`       | `bool`       | `true` pour les boutons câblés vers GND ; `false` pour le côté VCC |

#### API

| Fonction | Description |
|---|---|
| `phy_buttons_configure(const phy_buttons_config_t *)` | Initialise les broches GPIO et l'état d'anti-rebond |
| `phy_buttons_read(bool states[3])` | Remplit `states[]` avec l'état actuel appuyé/relâché |
| `phy_buttons_deinit(void)` | Libère les ressources GPIO |

---

### 2. `phy_encoder` — Codeur rotatif quadraturaire

**Fichiers :** `phy_encoder_config.h`, `phy_encoder.h`, `phy_encoder.c`

Met en œuvre un décodage quadraturaire accéléré par le matériel grâce au périphérique **PCNT (Pulse Counter)** d'ESP-IDF. Deux canaux PCNT décodent les deux fronts des deux signaux de phase (**résolution 4×**). Depuis a14, le compteur est lu en position absolue par un minuteur d'échantillonnage de 10 ms (voir ci-dessous), de sorte qu'aucune rotation rapide n'est perdue.

#### Structure de configuration

```c
typedef struct {
    gpio_num_t pin_a;               // Phase A GPIO
    gpio_num_t pin_b;               // Phase B GPIO
    bool       pullups_enabled;     // Enable internal pull-ups
    uint32_t   debounce_us;         // Informational; hardware uses pcnt_glitch_ns
    uint32_t   min_step_interval_us;// Reserved — not used in PCNT mode
    uint32_t   steps_per_rev;       // Mechanical steps per revolution
    int32_t    pcnt_high_limit;     // PCNT upper bound before auto-reset
    int32_t    pcnt_low_limit;      // PCNT lower bound before auto-reset
    uint32_t   pcnt_glitch_ns;      // Hardware glitch filter threshold in nanoseconds
} phy_encoder_config_t;
```

| Champ | Description |
|---|---|
| `pin_a` / `pin_b` | Connexions GPIO des phases A et B (paire de signaux quadraturaires) |
| `steps_per_rev` | Utilisé par les couches supérieures pour convertir les clics bruts → tours |
| `pcnt_high_limit` / `pcnt_low_limit` | Limites du compteur matériel ; lors d'un débordement, l'accumulateur du pilote (`accum_count`) ajoute la limite, de sorte que la position signalée reste absolue |
| `pcnt_glitch_ns` | Anti-rebond matériel ; la valeur par défaut de 500 ns équilibre le rejet du bruit et la sensibilité |

#### Modèle d'échantillonnage (a14)

Le pilote a été réécrit pour le jog par molette ([handwheel_jog.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/handwheel_jog.md)) :

- **Position absolue, jamais remise à zéro.** L'unité PCNT est créée avec `accum_count` : le pilote ajoute la limite haute / basse à un accumulateur interne lorsque le compteur matériel déborde, de sorte que `pcnt_unit_get_count()` renvoie une position absolue et que le compteur n'a jamais besoin d'être remis à zéro (une remise à zéro faisait perdre les impulsions reçues entre-temps). Les points de surveillance placés sur les limites ne servent qu'à faire apparaître les débordements à `accum_count` ; l'ancienne ISR + file FreeRTOS a disparu.
- **Échantillonné toutes les 10 ms par un `esp_timer`** (`SAMPLE_PERIOD_US`), indépendamment de la boucle LVGL, qui peut avoir 100 à 300 ms de retard pendant le redessin d'un écran. Le minuteur convertit les impulsions en crans (`PULSES_PER_DETENT` = 4, décodage 4×) avec une division entière arrondie au cran le plus proche, de sorte qu'une gigue de ±1 impulsion au repos ne fait jamais basculer le comptage.
- **Vitesse** = nombre de crans sur une fenêtre glissante de 10 échantillons (100 ms), en crans par seconde.
- Les valeurs écrites par le minuteur sont alignées sur 32 bits (atomiques sur Xtensa) et lues par les autres tâches sans verrou.

#### API

| Fonction | Description |
|---|---|
| `phy_encoder_configure(const phy_encoder_config_t *)` | Initialise l'unité PCNT (les deux canaux, `accum_count`, points de surveillance des limites), réinitialise les positions et la fenêtre de vitesse, démarre le minuteur d'échantillonnage |
| `phy_encoder_read(int32_t *steps)` | Crans écoulés depuis l'appel précédent (position absolue actuelle − position renvoyée par l'appel précédent) : rien n'est perdu entre les appels. Utilisé par le périphérique d'entrée LVGL |
| `phy_encoder_get_total_steps(int32_t *total_steps)` | Position absolue en crans depuis l'initialisation (jamais remise à zéro) |
| `phy_encoder_get_read_position(int32_t *position)` | Position absolue lors du dernier appel à `phy_encoder_read()` (a14) |
| `phy_encoder_get_speed(uint32_t *speed)` | Vitesse de rotation en crans/s sur la fenêtre de 100 ms (a14) |
| `phy_encoder_reset_steps(void)` | Rejette les crans non encore renvoyés par `phy_encoder_read()` ; la position absolue est conservée (les autres consommateurs la suivent) |
| `phy_encoder_get_config(phy_encoder_config_t *)` | Copie la configuration actuelle vers l'extérieur |
| `phy_encoder_deinit(void)` | Arrête d'abord le minuteur d'échantillonnage, puis arrête, désactive et supprime l'unité PCNT |

#### Décodage quadraturaire 4× — Configuration des canaux

```mermaid
graph LR
    subgraph ChanA["Canal PCNT A  (fronts sur pin_a, niveau sur pin_b)"]
        A1["Front montant → +1\nquand pin_b = LOW"]
        A2["Front descendant → −1\nquand pin_b = LOW"]
        A3["Action INVERSE\nquand pin_b = HIGH"]
    end
    subgraph ChanB["Canal PCNT B  (fronts sur pin_b, niveau sur pin_a)"]
        B1["Front montant → +1\nquand pin_a = HIGH"]
        B2["Front descendant → −1\nquand pin_a = HIGH"]
        B3["Action INVERSE\nquand pin_a = LOW"]
    end
    formula["4 comptages PCNT = 1 clic logique\ncrans = pulses_to_detents(comptage absolu)"]
```

Chaque front sur l'un ou l'autre canal contribue au comptage. La minuterie d'échantillonnage de 10 ms convertit le comptage absolu de PCNT en crans (`pulses_to_detents()` : 4 impulsions par cran, arrondi au cran le plus proche), et `phy_encoder_read()` renvoie la différence avec la position qu'elle a renvoyée la dernière fois :

```c
*steps        = position - read_position;  // detents since the last read
read_position = position;
```

---

### 3. `phy_potentiometer` — Potentiomètre analogique

**Fichiers :** `phy_potentiometer_config.h`, `phy_potentiometer.h`, `phy_potentiometer.c`

Lit un signal de position continu provenant d'un potentiomètre résistif via l'API **ADC oneshot** d'ESP-IDF. La valeur ADC brute de 12 bits est facultativement moyennée sur plusieurs échantillons afin de réduire le bruit avant d'être renvoyée à l'appelant.

#### Structure de configuration

```c
typedef struct {
    gpio_num_t      pin;             // GPIO pin connected to wiper
    adc_channel_t   channel;         // ADC channel number
    adc_bitwidth_t  width;           // ADC resolution (typically ADC_BITWIDTH_12)
    adc_atten_t     atten;           // Input voltage range (attenuation)
    bool            filter_enabled;  // Enable sample averaging
    uint32_t        filter_samples;  // Number of samples to average
} phy_potentiometer_config_t;
```

| Champ | Description |
|---|---|
| `channel` | Dérivé de `pin` à l'aide des affectations de canaux ADC propres à la carte |
| `width` | `ADC_BITWIDTH_12` → plage brute 0–4095 |
| `atten` | `ADC_ATTEN_DB_11` → pleine échelle ≈ 3,3 V (le plus courant) |
| `filter_enabled` / `filter_samples` | Moyenne multi-échantillons ; réduit le bruit de l'ADC au prix d'une latence accrue |

#### API

| Fonction | Description |
|---|---|
| `phy_potentiometer_configure(const phy_potentiometer_config_t *)` | Initialise la poignée ADC oneshot et l'étalonnage du canal |
| `phy_potentiometer_read(uint32_t *value)` | Lit la valeur ADC brute (0–4095) ; renvoie `ESP_ERR_INVALID_RESPONSE` si le changement est inférieur au seuil du pilote |
| `phy_potentiometer_deinit(void)` | Supprime la poignée ADC oneshot |

---

### 4. `phy_switch` — Sélecteur rotatif à 4 positions

**Fichiers :** `phy_switch_config.h`, `phy_switch.h`, `phy_switch.c`

Décode un **sélecteur rotatif à 3 fils et 4 positions** dans lequel chaque position active une combinaison unique de 3 entrées GPIO. Le pilote vérifie que le motif de bits GPIO correspond à un état valide connu avant de signaler une position, et renvoie `ESP_ERR_INVALID_RESPONSE` pendant les états de transition mécanique.

#### Structure de configuration

```c
typedef struct {
    gpio_num_t pins[3];        // Three GPIO pins encoding the 4 positions
    bool       pullups_enabled; // Enable internal pull-up resistors
    uint32_t   debounce_ms;     // Debounce time in milliseconds
} phy_switch_config_t;
```

| Champ | Description |
|---|---|
| `pins[3]` | Chaque broche encode un bit de l'état à 4 positions |
| `pullups_enabled` | Active les pull-up GPIO (le curseur relie une broche à GND à chaque position) |
| `debounce_ms` | Empêche les transitions parasites lors de la commutation des contacts mécaniques |

#### API

| Fonction | Description |
|---|---|
| `phy_switch_configure(const phy_switch_config_t *)` | Initialise les broches GPIO |
| `phy_switch_read(bool states[4])` | Remplit `states[]` avec l'état à 4 positions décodé ; renvoie `ESP_ERR_INVALID_RESPONSE` pour des motifs de broches invalides |
| `phy_switch_deinit(void)` | Libère les ressources GPIO |

> **Important :** Le BSP `switch_read_cb` traite `ESP_ERR_INVALID_RESPONSE` comme une opération silencieusement ignorée et **n'appelle pas** `activity_process_event()` pour les états invalides. Cela évite les réveils fantômes de l'affichage pendant le rebond des contacts mécaniques entre les positions.

---

## Flux de données

```mermaid
sequenceDiagram
    participant HW as Matériel (GPIO / ADC / PCNT)
    participant DRV as Pilote phy_*
    participant CB as *_read_cb (BSP)
    participant ACT as activity_manager
    participant LVGL as Minuteur indev LVGL (~10 ms)
    participant SCR as Écran actif

    LVGL->>CB: tick d'interrogation
    CB->>DRV: phy_*_read()
    DRV->>HW: lire GPIO / compteur PCNT / ADC
    HW-->>DRV: valeur brute
    DRV-->>CB: état traité / delta

    alt Entrée modifiée (seuil dépassé)
        CB->>ACT: activity_process_event()
        ACT-->>CB: true = normal / false = réveil
        alt Fonctionnement normal
            CB->>SCR: lv_obj_send_event(active_screen, EVENT_CODE, &control_event_t)
            SCR-->>CB: LV_RES_OK
        else Cycle de réveil (l'écran était en veille)
            CB-->>LVGL: consomme l'événement silencieusement, aucune diffusion vers l'interface
        end
    else Aucune modification ou état invalide
        CB-->>LVGL: LV_INDEV_STATE_RELEASED
    end
```

---

## Système d'événements de commande

Les quatre types d'entrées physiques partagent un descripteur d'événement unifié qui est transmis comme `user_data` dans les callbacks d'événements LVGL :

```c
// boards/pibot_pendant_v1_0/components/bsp/control_event.h
typedef struct {
    lv_indev_t      *indev;          // LVGL input device handle (set per callback)
    uint32_t         btn_id;         // Button/switch position index (0-based)
    lv_indev_type_t  type;           // LVGL indev type of the source
    control_family_t family_id;      // CONTROL_FAMILY_BUTTONS | CONTROL_FAMILY_ENCODER
                                     // | CONTROL_FAMILY_POTENTIOMETER | CONTROL_FAMILY_SWITCH
    int32_t          steps;          // Encoder: ±1 per click; Pot: mapped 0–100 value
    uint32_t         press_duration; // Buttons: ms held before release; others: 0
} control_event_t;
```

Des instances statiques `control_event_t` sont déclarées par callback (et non allouées sur le tas pour chaque événement), ce qui évite toute allocation dynamique dans le chemin critique d'interrogation.

### Codes d'événements LVGL personnalisés

Deux codes d'événements LVGL supplémentaires sont enregistrés au démarrage par `control_events_init()` (appelée à la fin de `board_init()`) :

| Code d'événement | Callback source | Signification |
|---|---|---|
| `LV_EVENT_SWITCH_PRESSED` | `switch_read_cb` | Interrupteur déplacé vers une nouvelle position valide |
| `LV_EVENT_SWITCH_RELEASED` | `switch_read_cb` | Interrupteur quittant une position (transition en cours) |
| `LV_EVENT_POTENTIOMETER_CHANGED` | `potentiometer_read_cb` | Valeur du curseur modifiée au-delà du seuil adaptatif |

Codes d'événements LVGL standard utilisés pour les autres entrées :

| Code d'événement | Callback source | Signification |
|---|---|---|
| `LV_EVENT_PRESSED` | `button_read_cb` | Bouton enfoncé |
| `LV_EVENT_RELEASED` | `button_read_cb` | Bouton relâché (transporte `press_duration`) |
| `LV_EVENT_KEY` | `encoder_read_cb` | Encodeur tourné : `LV_KEY_LEFT` ou `LV_KEY_RIGHT` |

---

## Intégration à LVGL

Chaque entrée physique est enregistrée comme un **périphérique d'entrée LVGL** (`lv_indev_t`) dans `init_lvgl()`, protégé par un drapeau de fonctionnalité évalué à la compilation :

```mermaid
graph TD
    subgraph init_lvgl["init_lvgl() - enregistrement conditionnel des indev"]
        T["ESP3D_TOUCH_FEATURE"]                 --> TI["lv_indev  TYPE_POINTER\ntouch_read_cb  (interrogation 10 ms)"]
        B["ESP3D_HARDWARE_BUTTONS_FEATURE"]       --> BI["lv_indev  TYPE_BUTTON\nbutton_read_cb  (3 points virtuels)"]
        E["ESP3D_HARDWARE_ENCODER_FEATURE"]       --> EI["lv_indev  TYPE_ENCODER\nencoder_read_cb"]
        S["ESP3D_HARDWARE_SWITCH_FEATURE"]        --> SI["lv_indev  TYPE_BUTTON\nswitch_read_cb  (4 points virtuels)"]
        P["ESP3D_HARDWARE_POTENTIOMETER_FEATURE"] --> PI["lv_indev  TYPE_POINTER\npotentiometer_read_cb"]
    end
```

> ⚠️ **Sécurité du thread LVGL :** toutes les fonctions `*_read_cb` s'exécutent sur le **cœur 1** dans la tâche de minuterie de LVGL. Elles ne doivent jamais bloquer, ne doivent jamais effectuer d'allocation dynamique dans le chemin critique, et doivent se terminer rapidement. La tâche LVGL doit rester réactive en permanence — voir [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) pour les contraintes globales de LVGL.

### Encodeur : limitation de débit adaptative

Le callback de l'encodeur applique une limitation adaptative en fonction de la vitesse avant de diffuser `LV_EVENT_KEY`, afin d'empêcher LVGL d'être submergé lors d'une rotation rapide :

| Temps écoulé depuis le dernier événement diffusé | Intervalle de diffusion minimal |
|---|---|
| ≥ `ENCODER_SPEED_THRESHOLD_SLOW_MS` | 80 ms |
| ≥ `ENCODER_SPEED_THRESHOLD_NORMAL_MS` | 40 ms |
| ≥ `ENCODER_SPEED_THRESHOLD_FAST_MS` | 20 ms |
| < seuil rapide | 10 ms |

De plus, les événements par tick d'interrogation sont limités à `max_events_per_call = 5`. La direction peut être inversée de façon facultative par l'indicateur de compilation `ENCODER_INVERT_ROTATION`.

### Potentiomètre : seuil adaptatif

Le callback du potentiomètre utilise une stratégie d'hystérésis pour distinguer les entrées réelles de l'utilisateur du bruit de l'ADC. Les valeurs brutes de l'ADC (0–4095) sont mappées linéairement à 0–100 avant l'application du seuil :

| Condition | Seuil de variation mappé |
|---|---|
| Après `POT_INACTIVITY_THRESHOLD_MS` de silence | `POT_WAKE_THRESHOLD_MAPPED` (élevé) |
| Inversion de direction pendant une utilisation active | 1 unité |
| Valeur descendante pendant une utilisation active | 2 unités |
| Valeur ascendante pendant une utilisation active | 3 unités |

### Bouton : consommation de réveil

Lorsqu'un appui sur un bouton réveille le système depuis la veille de l'affichage, ce cycle appui-relâchement précis est entièrement consommé (non transmis à l'écran actif) :

```c
if (activity_process_event()) {
    // System was already awake — dispatch LV_EVENT_PRESSED normally
    button_consumed_for_wakeup[i] = false;
} else {
    // System just woke up — suppress this press event
    button_consumed_for_wakeup[i] = true;
}
// The subsequent LV_EVENT_RELEASED for a consumed press is also suppressed.
```

---

## Séquence d'initialisation

```mermaid
flowchart TD
    A["board_init()"] --> B["activity_manager_init()"]
    B --> C["Initialisation du pilote d'affichage\n(ILI9341 SPI + rétroéclairage)"]
    C --> D{"ESP3D_TOUCH_FEATURE?"}
    D -->|Oui| E["init_touch_controller()"]
    D -->|Non| F
    E --> F{"ESP3D_HARDWARE_BUTTONS_FEATURE?"}
    F -->|Oui| G["phy_buttons_configure()"]
    F -->|Non| H
    G --> H{"ESP3D_HARDWARE_ENCODER_FEATURE?"}
    H -->|Oui| I["phy_encoder_configure()\nUnité PCNT + minuterie d'échantillonnage 10 ms"]
    H -->|Non| J
    I --> J{"ESP3D_HARDWARE_SWITCH_FEATURE?"}
    J -->|Oui| K["phy_switch_configure()"]
    J -->|Non| L
    K --> L{"ESP3D_HARDWARE_POTENTIOMETER_FEATURE?"}
    L -->|Oui| M["phy_potentiometer_configure()\nHandle ADC oneshot"]
    L -->|Non| N
    M --> N["init_lvgl()\nCréer un lv_indev par fonctionnalité activée"]
    N --> O["control_events_init()\nEnregistrer les identifiants d'événements LVGL personnalisés"]
    O --> P["Carte prête"]
```

---

## Matrice du support des cartes

Le code du pilote des entrées physiques est partagé entre toutes les cartes via `hardware/common/drivers/`. Seul `pibot_pendant_v1_0` active actuellement les quatre types d'entrées physiques grâce à ses drapeaux de fonctionnalité :

| Carte | Boutons (3×) | Encodeur | Commutateur (4 positions) | Potentiomètre |
|---|:---:|:---:|:---:|:---:|
| `pibot_pendant_v1_0` | ✅ | ✅ | ✅ | ✅ |
| `esp32_2432s028r` | — | — | — | — |
| `esp32_3248s035c` | — | — | — | — |
| `esp32_3248s035r` | — | — | — | — |
| `esp32s3_4827s043c` | — | — | — | — |
| `esp32s3_8048*` (panneaux tactiles) | — | — | — | — |
| `esp32s3_bzm_tft35_gt911` | — | — | — | — |
| `esp32s3_hmi43v3` | — | — | — | — |
| `esp32s3_zx3d50ce02s_usrc_4832` | — | — | — | — |
| `dlc32_max_lcd` | — | — | — | — |
| `fysetc_wifi_pro` | — | — | — | — |

Les cartes sans entrées physiques suivent le même schéma `board_init` ; les appels `phy_*_configure()` sont absents car les drapeaux de fonctionnalité correspondants sont définis sur `OFF` dans leur `CMakeLists.txt`.

---

## Contraintes de mémoire et temps réel

| Pilote | Allocation dans le tas | Utilisation des interruptions |
|---|---|---|
| `phy_buttons` | Aucune — état GPIO statique uniquement | Aucune |
| `phy_encoder` | `xQueueCreate(10)` une seule fois lors de `configure` | `encoder_pcnt_on_reach` s'exécute en ISR ; seul `xQueueSendFromISR` est utilisé |
| `phy_potentiometer` | Handle ADC one-shot une seule fois lors de `configure` | Aucune |
| `phy_switch` | Aucune — état GPIO statique uniquement | Aucune |

**Aucune allocation dynamique** n'a lieu pendant le fonctionnement normal (une fois `board_init` terminé). L'ISR de l'encodeur utilise exclusivement `xQueueSendFromISR` — le seul appel FreeRTOS sûr depuis un contexte ISR. Tous les callbacks de lecture du BSP utilisent uniquement des variables locales allouées sur la pile et des variables `static` afin d'éviter la fragmentation du tas. Voir [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) pour la politique d'allocation à l'échelle de la plateforme.

---

## Carte des dépendances

```mermaid
graph LR
    physical_inputs --> ESP_IDF_GPIO["ESP-IDF\ndriver/gpio.h\nbuttons + switch"]
    physical_inputs --> ESP_IDF_PCNT["ESP-IDF\ndriver/pulse_cnt.h\nencoder only"]
    physical_inputs --> ESP_IDF_ADC["ESP-IDF\nesp_adc/adc_oneshot.h\npotentiometer only"]
    physical_inputs --> FREERTOS["FreeRTOS Queue\nPCNT ISR → read task"]
    physical_inputs --> ESP3D_LOG["esp3d_log\nlogging macros"]

    BSP["BSP board_init\nboards/pibot_pendant_v1_0"] --> physical_inputs
    BSP --> LVGL_INDEV["LVGL lv_indev API"]
    BSP --> ACT["activity_manager\ncomponents/esp3d_activity_manager"]
```

- **Pilote GPIO ESP-IDF** — utilisé par `phy_buttons` et `phy_switch` pour les E/S numériques.
- **Pilote PCNT ESP-IDF** — utilisé exclusivement par `phy_encoder` pour le décodage quadrature matériel.
- **ADC oneshot ESP-IDF** — utilisé exclusivement par `phy_potentiometer`.
- **File d'attente FreeRTOS** — fait le lien entre l'ISR PCNT et `phy_encoder_read()` dans le contexte de la tâche.
- **`esp3d_log`** — voir [esp3d_log_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md) pour l'utilisation des macros et les niveaux de log.
- **`activity_manager`** — appelé par les callbacks BSP (et non par les pilotes) pour maintenir l'activité de l'affichage et détecter les cycles de réveil.
- **LVGL** — les périphériques d'entrée sont enregistrés par la couche BSP, et non par les pilotes eux-mêmes. Voir [Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) et [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) pour savoir comment les écrans consomment les charges utiles `control_event_t`.

---

## Documentation associée

| Document | Sujet |
|---|---|
| [Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) | Comment les périphériques d'entrée LVGL sont consommés par les écrans de l'interface |
| [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | Modèles de gestion des événements des écrans et règles de thread LVGL |
| [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) | Comment les entrées physiques déclenchent les transitions d'écran |
| [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | Pilotes d'affichage SPI/RGB/i80 co-initialisés dans `board_init` |
| [pibot-cnc-pendant-hardware-documentation.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/hardware/pibot-cnc-pendant-hardware-documentation.md) | Affectation des broches GPIO, schémas et disposition de la carte |
| [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Contraintes de tas ESP32 et règles d'allocation |
| [esp3d_log_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md) | Utilisation des macros de log, niveaux et flux de débogage |
