---
title: "esp32s3_zx3d50ce02s_usrc_4832 Factory App — sous-système d'entrée"
---

# esp32s3\_zx3d50ce02s\_usrc\_4832 Factory App — sous-système d'entrée

Le **sous-système d'entrée** de l'application d'usine `esp32s3_zx3d50ce02s_usrc_4832` regroupe tous les pilotes de périphériques d'interface humaine utilisés lors des tests de fabrication et de la récupération sur le terrain : trois boutons physiques en GPIO, un encodeur rotatif quadrature, un contrôleur tactile capacitif FT5x06 et un buzzer piloté en bit-banging pour le retour sonore. Chaque pilote est volontairement minimaliste — pas de files d'attente RTOS, pas d'interruptions, pas d'allocation dynamique — afin que l'application d'usine reste déterministe et facile à auditer.

---

## Table des matières

1. [Contexte du module](#1-contexte-du-module)
2. [Aperçu de l'architecture](#2-aperçu-de-larchitecture)
3. [Référence des composants](#3-référence-des-composants)
   - 3.1 [Boutons (`buttons.c`)](#31-buttons-buttonsc)
   - 3.2 [Encodeur rotatif (`encoder.c`)](#32-encodeur-rotatif-encoderc)
   - 3.3 [Écran tactile (`touch.c` / `touch.h`)](#33-écran-tactile-touchc--touchh)
   - 3.4 [Buzzer (`buzzer.c`)](#34-buzzer-buzzerc)
4. [Configuration matérielle](#4-configuration-matérielle)
5. [Diagrammes de flux de données et d'interaction](#5-flux-de-données-et-diagrammes-dinteraction)
6. [Flux de processus](#6-flux-de-traitement)
7. [Contraintes de conception et invariants](#7-contraintes-de-conception-et-invariants)
8. [Pattern inter-cartes](#8-modèle-inter-cartes)
9. [Modules associés](#9-modules-liés)

---

## 1. Contexte du module

Ce module est un enfant de [`esp32s3_zx3d50ce02s_usrc_4832_factory_app`](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md), l'application autonome d'usine/récupération flashée sur la carte ESP32-S3 ZX3D50CE02S-USRC-4832 avant le firmware principal du boîtier de commande.

```
esp32s3_zx3d50ce02s_usrc_4832_factory_app
├── esp32s3_zx3d50ce02s_usrc_4832_factory_app_main     ← orchestration
├── esp32s3_zx3d50ce02s_usrc_4832_factory_app_display  ← gfx + ST7796 I80
├── esp32s3_zx3d50ce02s_usrc_4832_factory_app_input    ◄ THIS MODULE
├── esp32s3_zx3d50ce02s_usrc_4832_factory_app_storage  ← SD card
└── esp32s3_zx3d50ce02s_usrc_4832_factory_app_tools    ← flash helpers
```

La boucle principale de l'application (voir [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_main`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_main.md)) interroge chaque source d'entrée; ce module fournit les quatre API de polling qu'elle appelle.

---

## 2. Aperçu de l'architecture

```mermaid
graph TD
    subgraph Factory_App_Input["Application d'usine - sous-système d'entrée"]
        direction TB
        BTN["buttons.c\nInterrogation GPIO + anti-rebond"]
        ENC["encoder.c\nPCNT quadrature"]
        TCH["touch.c\nFT5x06 sur I2C"]
        BUZ["buzzer.c\nOnde carrée en bit-bang"]
    end

    subgraph ESP_IDF["Pilotes ESP-IDF"]
        GPIO["driver/gpio"]
        PCNT["driver/pulse_cnt"]
        I2C["bus_i2c\n(composant partagé)"]
        FT5["touch_ft5x06\n(composant partagé)"]
        ROM["esp_rom_sys\n(delay)"]
    end

    subgraph Hardware["Matériel physique"]
        HW_BTN["3x boutons-poussoirs\n(actif à l'état BAS)"]
        HW_ENC["Encodeur rotatif\n(quadrature A/B)"]
        HW_TCH["Circuit tactile FT5x06\n(I2C)"]
        HW_BUZ["Buzzer\n(passif)"]
    end

    subgraph Config["hw_config.h"]
        PINS["Affectations de broches\nBUTTON_n_PIN\nENCODER_A/B_PIN\nTOUCH_*\nBUZZER_PIN"]
    end

    MAIN["main.c\n(boucle de l'application d'usine)"]

    Config --> BTN & ENC & TCH & BUZ

    BTN  --> GPIO --> HW_BTN
    ENC  --> PCNT --> HW_ENC
    TCH  --> I2C  --> FT5 --> HW_TCH
    BUZ  --> GPIO & ROM --> HW_BUZ

    MAIN -->|"buttons_init / button_is_pressed\nbutton_wait_press"| BTN
    MAIN -->|"encoder_init / encoder_read"| ENC
    MAIN -->|"touch_init / touch_read"| TCH
    MAIN -->|"buzzer_init / buzzer_beep_short"| BUZ
```

Tous les pilotes partagent le même cycle de vie en deux phases : **init** une seule fois au démarrage, puis **poll** depuis la boucle principale. Pas de callbacks, pas d'ISRs, pas de files d'attente.

---

## 3. Référence des composants

### 3.1 Buttons (`buttons.c`)

**Objectif :** Fournit un accès bloquant et non bloquant à trois boutons-poussoirs physiques avec un rebondissement logiciel de 50 ms intégré.

#### Types

| Identifiant | Description |
|---|---|
| `button_id_t` | Énumération : `BTN_1`, `BTN_2`, `BTN_3`, `BTN_NONE` (définie dans `buttons.h`) |

#### Functions

---

##### `pin_bit` *(fonction auxiliaire locale)*

```c
static uint64_t pin_bit(gpio_num_t pin)
```

Fonction utilitaire interne. Renvoie `1ULL << pin` lorsque `pin` est un GPIO valide, sinon `0`. Évite un avertissement de décalage négatif à la compilation qui surviendrait si `GPIO_NUM_NC` (négatif) était décalé directement dans une expression de masque de bits.

---

##### `buttons_init`

```c
void buttons_init(void)
```

Configure les trois GPIO des boutons en entrées avec pull-up interne activé. Les broches des boutons proviennent de `hw_config.h` (`BUTTON_1_PIN`, `BUTTON_2_PIN`, `BUTTON_3_PIN`).

**Garde :** Si les trois broches valent `GPIO_NUM_NC` (aucun bouton physique sur cette variante de carte), la fonction construit un masque nul et retourne immédiatement sans toucher au pilote GPIO.

**Configuration GPIO appliquée :**

| Champ | Valeur |
|---|---|
| Mode | `GPIO_MODE_INPUT` |
| Pull-up | `GPIO_PULLUP_ENABLE` |
| Pull-down | `GPIO_PULLDOWN_DISABLE` |
| Interruption | `GPIO_INTR_DISABLE` |

---

##### `button_is_pressed`

```c
bool button_is_pressed(button_id_t btn)
```

Renvoie `true` si le bouton indiqué est actuellement maintenu enfoncé (logique active-LOW — un niveau à `0` signifie appuyé). Renvoie `false` immédiatement si l'ID du bouton est hors plage ou si la broche est invalide (`GPIO_NUM_NC`).

---

##### `button_wait_press`

```c
button_id_t button_wait_press(uint32_t timeout_ms)
```

Interrogation bloquante. Scanne tous les boutons dans une boucle de 20 ms jusqu'à ce qu'un appui soit détecté ou que `timeout_ms` millisecondes se soient écoulées. Passer `0` à `timeout_ms` attend indéfiniment.

**Séquence d'anti-rebond :**
1. Détecter le front descendant (niveau GPIO → 0).
2. Attendre 50 ms (`DEBOUNCE_MS`).
3. Confirmer que le bouton est toujours appuyé.
4. Attendre le relâchement (niveau → 1).
5. Attendre encore 50 ms d'anti-rebond après le relâchement.
6. Renvoyer le `button_id_t`.

Renvoie `BTN_NONE` si le délai est dépassé.

---

#### Machine à états des boutons

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Detected : niveau GPIO = 0
    Detected --> Debounce_Wait : attendre 50 ms
    Debounce_Wait --> Confirmed : toujours appuyé
    Debounce_Wait --> Idle : relâché (glitch)
    Confirmed --> Wait_Release : mémoriser le bouton
    Wait_Release --> Release_Debounce : niveau GPIO = 1
    Release_Debounce --> Return_ID : attendre 50 ms
    Return_ID --> [*]
    Idle --> Timeout : écoulé >= timeout_ms ET timeout_ms != 0
    Timeout --> [*] : renvoyer BTN_NONE
```

---

### 3.2 Encodeur rotatif (`encoder.c`)

**Objectif :** Décode un encodeur rotatif quadrature en utilisant le périphérique matériel Pulse Counter (PCNT) de l'ESP32-S3. Retourne le nombre de crans depuis le dernier appel ; aucune file d'attente ni interruption n'est utilisée.

#### Constants

| Macro | Valeur | Description |
|---|---|---|
| `PULSES_PER_DETENT` | `4` | Front PCNT bruts par cran physique. À ajuster si la rotation semble trop sensible ou trop molle. |

#### Functions

---

##### `encoder_init`

```c
esp_err_t encoder_init(void)
```

Configure deux canaux PCNT pour un décodage complet en quadrature (`ENCODER_A_PIN`, `ENCODER_B_PIN` provenant de `hw_config.h`).

**Garde :** Renvoie `ESP_OK` immédiatement si l'une des broches vaut `GPIO_NUM_NC`. `encoder_read()` renverra alors `0` sans danger.

**Configuration appliquée :**

| Réglage | Valeur |
|---|---|
| Limite haute PCNT | `+1000` |
| Limite basse PCNT | `-1000` |
| Filtre anti-glitch | `max_glitch_ns = 1000` (identique au firmware principal) |
| Pull-up | Pull-up interne sur les broches A et B |
| Front du canal A | ENCODER_A_PIN : `DECREASE` au front montant, `INCREASE` au front descendant |
| Niveau du canal A | ENCODER_B_PIN : HIGH → KEEP, LOW → INVERSE |
| Front du canal B | ENCODER_B_PIN : `INCREASE` au front montant, `DECREASE` au front descendant |
| Niveau du canal B | ENCODER_A_PIN : HIGH → KEEP, LOW → INVERSE |

---

##### `encoder_read`

```c
int encoder_read(void)
```

Lit le compteur PCNT accumulé, le convertit en crans (`count / PULSES_PER_DETENT`), remet le compteur à zéro et renvoie le nombre de crans. Renvoie `0` si l'encodeur n'est pas initialisé ou si aucun cran complet n'a été effectué depuis le dernier appel.

**Remarque :** Le compteur est remis à zéro après chaque lecture. Les impulsions restantes (moins d'un cran complet) sont supprimées. Cela évite une dérive d'accumulation au prix d'une précision inférieure au cran, ce qui est acceptable pour la navigation dans le menu d'usine.

Valeur de retour : positive = sens horaire, négative = sens anti-horaire (le signe dépend du câblage physique; inversez `PCNT_CHANNEL_EDGE_ACTION_INCREASE` / `DECREASE` si c'est inversé).

---

#### Câblage des canaux PCNT

```mermaid
graph LR
    subgraph Channel_A["Canal A"]
        A_EDGE["Front : ENCODER_A_PIN\nMontant=DECREASE / Descendant=INCREASE"]
        B_LEVEL["Niveau : ENCODER_B_PIN\nHIGH=KEEP / LOW=INVERSE"]
    end
    subgraph Channel_B["Canal B"]
        B_EDGE["Front : ENCODER_B_PIN\nMontant=INCREASE / Descendant=DECREASE"]
        A_LEVEL["Niveau : ENCODER_A_PIN\nHIGH=KEEP / LOW=INVERSE"]
    end
    A_EDGE --> PCNT_UNIT["Compteur PCNT\nLimites : -1000..+1000\nFiltre anti-glitch : 1000 ns"]
    B_LEVEL --> PCNT_UNIT
    B_EDGE --> PCNT_UNIT
    A_LEVEL --> PCNT_UNIT
    PCNT_UNIT --> encoder_read["encoder_read()\ncount / 4 = crans"]
```

---

### 3.3 Écran tactile (`touch.c` / `touch.h`)

**Objectif :** Enveloppe fine au-dessus du composant de pilote matériel partagé `touch_ft5x06`. Initialise le circuit intégré tactile capacitif FT5x06 via I2C et retourne des coordonnées tactiles déjà remises à l'échelle en pixels d'écran.

#### Types

```c
/* touch.h */
typedef struct {
    bool    pressed;   /* true if a finger is detected */
    int16_t x;         /* screen X pixel [0 .. SCREEN_WIDTH-1], or -1 if not pressed */
    int16_t y;         /* screen Y pixel [0 .. SCREEN_HEIGHT-1], or -1 if not pressed */
} touch_point_t;
```

#### Fonctions

---

##### `touch_init`

```c
void touch_init(void)
```

Initialise le bus I2C (`bus_i2c_init`) et configure le contrôleur FT5x06 (`touch_ft5x06_configure`) à l'aide de constantes de compilation provenant de `hw_config.h`.

**Décisions de conception clés (documentées dans l'en-tête du fichier) :**

- **`x_max` / `y_max` fixes :** La détection automatique est volontairement désactivée. Le FT5x06 d'une autre carte (esp32s3_hmi43v3) renvoyait des valeurs auto-détectées erronées; des valeurs fixes provenant de `hw_config.h` sont utilisées d'emblée pour éviter de reproduire ce bug.
- **Pas de réinitialisation indépendante du tactile :** `TOUCH_RST_PIN` vaut `GPIO_NUM_NC`. Le circuit tactile partage la ligne de réinitialisation physique de l'écran (`TFT_RST_PIN`). Le pilote d'affichage (`st7796_i80_init()`, appelé avant `touch_init()` dans `main.c`) génère déjà une impulsion de réinitialisation, ce qui sort le FT5x06 de son état de reset par effet de bord. `touch_init()` doit donc être appelé **après** l'initialisation de l'affichage.
- En cas d'erreur d'initialisation, `s_initialized` reste à `false` et les appels suivants à `touch_read()` renvoient une valeur sûre « non appuyé » sans plantage.

**Champs de configuration du FT5x06 appliqués :**

| Champ | Source dans `hw_config.h` |
|---|---|
| `i2c_addr` | `TOUCH_I2C_ADDR_LIST` |
| `i2c_port` | `TOUCH_I2C_PORT_IDX` |
| `i2c_clk_speed` | `TOUCH_I2C_FREQ_HZ` |
| `rst_pin` | `TOUCH_RST_PIN` (`GPIO_NUM_NC`) |
| `int_pin` | `TOUCH_IRQ_PIN` |
| `swap_xy` | `TOUCH_SWAP_XY_FLAG` |
| `invert_x` | `TOUCH_MIRROR_X_FLAG` |
| `invert_y` | `TOUCH_MIRROR_Y_FLAG` |
| `x_max` | `TOUCH_X_MAX` (fixe, non auto-détecté) |
| `y_max` | `TOUCH_Y_MAX` (fixe, non auto-détecté) |

---

##### `touch_read`

```c
touch_point_t touch_read(void)
```

Appelle `touch_ft5x06_read()` et convertit les coordonnées brutes du contrôleur en pixels de l'écran :

```
pt.x = raw_x * SCREEN_WIDTH  / touch_ft5x06_get_x_max()
pt.y = raw_y * SCREEN_HEIGHT / touch_ft5x06_get_y_max()
```

Renvoie `{ .pressed = false, .x = -1, .y = -1 }` si le pilote n'est pas initialisé ou si aucun doigt n'est détecté.

---

#### Chaîne de traitement des coordonnées tactiles

```mermaid
flowchart LR
    HW["Circuit FT5x06\n(données I2C brutes)"]
    DRV["touch_ft5x06_read()\npilote matériel partagé"]
    SCALE["Mise à l'échelle des coordonnées\nx = raw_x x SCREEN_WIDTH / x_max\ny = raw_y x SCREEN_HEIGHT / y_max"]
    APP["touch_point_t\n{pressed, x, y}\nen pixels de l'écran"]

    HW -->|"Interrogation I2C"| DRV --> SCALE --> APP
```

---

### 3.4 Buzzer (`buzzer.c`)

**Objectif :** Fournit un bip court de confirmation sonore (40 ms à ~2700 Hz) à l'aide d'un bit-banging logiciel sur un GPIO. Aucun périphérique PWM ni LEDC n'est nécessaire.

#### Constantes

| Macro | Valeur | Description |
|---|---|---|
| `BEEP_FREQ_HZ` | `2700` | Fréquence de basculement de l'onde carrée en Hz |
| `BEEP_DURATION_MS` | `40` | Durée totale du bip en millisecondes |

#### Fonctions

---

##### `pin_bit` *(fonction auxiliaire locale)*

```c
static uint64_t pin_bit(gpio_num_t pin)
```

Même fonction auxiliaire de garde que dans `buttons.c`. Retourne un masque de bits GPIO valide ou `0` pour `GPIO_NUM_NC`. Empêche un avertissement de décalage négatif à la compilation lors de la construction de `gpio_config.pin_bit_mask`.

---

##### `buzzer_init`

```c
void buzzer_init(void)
```

Configure `BUZZER_PIN` en sortie push-pull et le maintient à l'état BAS. Si `BUZZER_PIN` vaut `GPIO_NUM_NC` (aucun buzzer sur cette variante de carte), retourne immédiatement.

---

##### `buzzer_beep_short`

```c
void buzzer_beep_short(void)
```

Produit un seul bip court en basculant le GPIO à la fréquence cible à l'aide de délais en attente active (`esp_rom_delay_us`).

**Calcul de la temporisation :**

```
half_period_us = 1 000 000 / (2 x 2700) = ~185 us
cycles         = (2700 x 40) / 1000     = 108 full square-wave cycles
```

La fonction bloque la tâche appelante pendant environ 40 ms. C'est intentionnel dans le contexte d'usine — la boucle principale n'est pas critique en temps réel et le retour sonore doit être synchrone avec les actions de l'utilisateur (confirmation par bouton, sélection de menu). Cette fonction ne doit **pas** être appelée depuis un contexte d'ISR.

---

## 4. Configuration matérielle

Toutes les affectations de broches et les constantes de réglage de cette carte sont centralisées dans `hw_config.h` (spécifique à la carte). Le tableau ci-dessous résume les constantes logiques utilisées par ce module.

| Constante | Pilote | Description |
|---|---|---|
| `BUTTON_1_PIN` | buttons.c | GPIO du bouton physique 1 |
| `BUTTON_2_PIN` | buttons.c | GPIO du bouton physique 2 |
| `BUTTON_3_PIN` | buttons.c | GPIO du bouton physique 3 |
| `ENCODER_A_PIN` | encoder.c | GPIO du canal quadrature A PCNT |
| `ENCODER_B_PIN` | encoder.c | GPIO du canal quadrature B PCNT |
| `TOUCH_I2C_PORT_IDX` | touch.c | Numéro de port périphérique I2C |
| `TOUCH_I2C_SDA_PIN` | touch.c | GPIO SDA I2C |
| `TOUCH_I2C_SCL_PIN` | touch.c | GPIO SCL I2C |
| `TOUCH_I2C_FREQ_HZ` | touch.c | Fréquence d'horloge I2C |
| `TOUCH_I2C_ADDR_LIST` | touch.c | Adresse(s) I2C du FT5x06 |
| `TOUCH_IRQ_PIN` | touch.c | GPIO d'interruption tactile (facultatif, non utilisé car le polling est employé) |
| `TOUCH_RST_PIN` | touch.c | `GPIO_NUM_NC` — partagée avec `TFT_RST_PIN` |
| `TOUCH_SWAP_XY_FLAG` | touch.c | Drapeau d'échange d'axes |
| `TOUCH_MIRROR_X_FLAG` | touch.c | Drapeau de miroir de l'axe X |
| `TOUCH_MIRROR_Y_FLAG` | touch.c | Drapeau de miroir de l'axe Y |
| `TOUCH_X_MAX` | touch.c | Échelle brute X fixe (non détectée automatiquement) |
| `TOUCH_Y_MAX` | touch.c | Échelle brute Y fixe (non détectée automatiquement) |
| `SCREEN_WIDTH` | touch.c | Largeur en pixels de l'écran cible |
| `SCREEN_HEIGHT` | touch.c | Hauteur en pixels de l'écran cible |
| `BUZZER_PIN` | buzzer.c | GPIO pilotant le buzzer passif |

Toute broche définie comme `GPIO_NUM_NC` amène le pilote correspondant à ignorer silencieusement son initialisation. Cela rend les mêmes fichiers sources compilables et fonctionnels sur les variantes de carte qui omettent certains périphériques.

---

## 5. Flux de données et diagrammes d'interaction

### 5.1 Graphe de dépendance des modules

```mermaid
graph TD
    subgraph This_Module["Sous-système d'entrée (ce module)"]
        BTN["buttons.c"]
        ENC["encoder.c"]
        TCH["touch.c / touch.h"]
        BUZ["buzzer.c"]
    end

    subgraph Shared_HW["Pilotes matériels partagés"]
        FT5X06["touch_ft5x06\nhardware/common/drivers/touch_ft5x06/"]
        BUS_I2C["bus_i2c\nhardware/common/drivers/bus_i2c/"]
    end

    subgraph ESPIDF["ESP-IDF"]
        GPIO_DRV["driver/gpio"]
        PCNT_DRV["driver/pulse_cnt"]
        ROM_DRV["esp_rom_sys"]
    end

    HW_CONFIG["hw_config.h\n(carte des broches)"]
    MAIN_APP["Principal de l'application d'usine\n(factory_app_main)"]

    HW_CONFIG --> BTN & ENC & TCH & BUZ

    BTN --> GPIO_DRV
    ENC --> PCNT_DRV
    TCH --> BUS_I2C --> FT5X06
    BUZ --> GPIO_DRV
    BUZ --> ROM_DRV

    MAIN_APP --> BTN & ENC & TCH & BUZ
```

### 5.2 Séquence d'initialisation

Le pilote d'affichage doit être exécuté avant `touch_init()` car le FT5x06 partage la ligne de réinitialisation du TFT.

```mermaid
sequenceDiagram
    participant main  as main.c (app_main)
    participant disp  as gfx / display driver
    participant btn   as buttons.c
    participant enc   as encoder.c
    participant tch   as touch.c
    participant buz   as buzzer.c
    participant idf   as ESP-IDF drivers

    Note over main: Board power-on / app_main()

    main ->> disp: st7796_i80_init()
    Note over disp: Display reset pulse also brings FT5x06 out of reset

    main ->> btn: buttons_init()
    btn  ->> idf: gpio_config(BTN_1..3, INPUT + PULLUP)

    main ->> enc: encoder_init()
    enc  ->> idf: pcnt_new_unit() + 2x pcnt_new_channel()
    enc  ->> idf: pcnt_unit_start()

    main ->> tch: touch_init()
    tch  ->> idf: bus_i2c_init(port, SDA, SCL)
    tch  ->> idf: touch_ft5x06_configure(config)

    main ->> buz: buzzer_init()
    buz  ->> idf: gpio_config(BUZZER_PIN, OUTPUT)

    Note over main: All inputs ready, enter factory menu loop
```

### 5.3 Cycle de polling à l'exécution

```mermaid
sequenceDiagram
    participant poll as Boucle principale (~20 ms)
    participant btn  as button_is_pressed()
    participant enc  as encoder_read()
    participant tch  as touch_read()
    participant buz  as buzzer_beep_short()

    loop Toutes les ~20 ms
        poll  ->> btn: analyse de BTN_1, BTN_2, BTN_3
        btn  -->> poll: pressé / non pressé

        poll  ->> enc: obtenir les clics depuis le dernier cycle
        enc  -->> poll: int (positif=sens horaire, négatif=sens anti-horaire, 0=aucun changement)

        poll  ->> tch: lire l'état du tactile
        tch  -->> poll: touch_point_t {pressed, x, y}

        alt Action utilisateur confirmée (ex. sélection de menu)
            poll ->> buz: buzzer_beep_short()
            Note over buz: Bloque ~40 ms (attente active bit-bang)
        end
    end
```

---

## 6. Flux de traitement

### 6.1 Détection des boutons et anti-rebond (`button_wait_press`)

```mermaid
flowchart TD
    START([Enter button_wait_press]) --> POLL_LOOP

    POLL_LOOP["Scan BTN_1 to BTN_3\nevery 20 ms"]
    POLL_LOOP --> TIMEOUT_CHK{"elapsed >= timeout_ms\nAND timeout_ms != 0?"}
    TIMEOUT_CHK -->|Yes| RETURN_NONE([Return BTN_NONE])
    TIMEOUT_CHK -->|No| LEVEL_CHK{"GPIO level = 0\n(button pressed)?"}
    LEVEL_CHK -->|No| DELAY["vTaskDelay(20 ms)\nelapsed += 20"]
    DELAY --> POLL_LOOP

    LEVEL_CHK -->|Yes| DEBOUNCE1["vTaskDelay(50 ms)"]
    DEBOUNCE1 --> CONFIRM{"Still pressed?"}
    CONFIRM -->|No - glitch| POLL_LOOP
    CONFIRM -->|Yes| WAIT_REL["Poll until GPIO = 1\n(button released)"]
    WAIT_REL --> DEBOUNCE2["vTaskDelay(50 ms)"]
    DEBOUNCE2 --> RETURN_ID([Return button_id_t])
```

### 6.2 Lecture de l'encodeur et conversion en clics

```mermaid
flowchart TD
    START([encoder_read appelé]) --> INIT_CHK{"s_initialized?"}
    INIT_CHK -->|Non| RET0([Retourner 0])
    INIT_CHK -->|Oui| GET_COUNT["pcnt_unit_get_count()\ncount = valeur PCNT brute"]
    GET_COUNT --> DIVIDE["clicks = count / PULSES_PER_DETENT\n(division entière, reste ignoré)"]
    DIVIDE --> ANY{"clicks != 0?"}
    ANY -->|Non| RET0B([Retourner 0])
    ANY -->|Oui| CLEAR["pcnt_unit_clear_count()\n(évite la dérive d'accumulation)"]
    CLEAR --> RETCLICKS([Retourner les clics])
```

### 6.3 Lecture tactile et mise à l'échelle des coordonnées

```mermaid
flowchart TD
    START([touch_read called]) --> INIT_CHK{"s_initialized?"}
    INIT_CHK -->|No| SAFE([Return pressed=false, x=-1, y=-1])
    INIT_CHK -->|Yes| READ["touch_ft5x06_read()\nraw x, y, is_pressed"]
    READ --> PRESSED{"is_pressed?"}
    PRESSED -->|No| SAFE2([Return pressed=false, x=-1, y=-1])
    PRESSED -->|Yes| SCALE["x = raw_x x SCREEN_WIDTH / x_max\ny = raw_y x SCREEN_HEIGHT / y_max"]
    SCALE --> RETPT([Return touch_point_t])
```

---

## 7. Contraintes de conception et invariants

| Contrainte | Détail |
|---|---|
| **Aucune allocation dynamique** | Tout l'état est conservé dans des variables `static` (`s_pcnt_unit`, `s_initialized`). Aucun `malloc` dans ce module. |
| **Aucune ISR ni file d'attente** | Les boutons et le tactile sont purement interrogés par l'appelant. L'encodeur utilise un comptage PCNT matériel (le matériel accumule le comptage) ; le résultat est interrogé, et non poussé via un callback. |
| **Bip bloquant** | `buzzer_beep_short()` utilise l'attente active `esp_rom_delay_us` et bloque l'appelant pendant ~40 ms. Ne doit **pas** être appelée depuis un contexte d'ISR. Acceptable dans le contexte du menu d'usine où la boucle n'est pas critique en temps réel. |
| **Garde `GPIO_NUM_NC` dans chaque pilote** | Chaque fonction d'initialisation vérifie la validité de la broche à l'exécution. Les broches invalides produisent un masque de bits nul ou un `return` anticipé. La compilation reste valide pour les variantes de carte qui omettent un quelconque périphérique. |
| **Réinitialisation tactile partagée avec l'affichage** | `TOUCH_RST_PIN = GPIO_NUM_NC`. Le FT5x06 doit être initialisé **après** que le pilote d'affichage a émis son impulsion de réinitialisation. Ne pas respecter cet ordre laisse le CI tactile en réinitialisation et `touch_ft5x06_configure` échouera. |
| **Échelle tactile fixe** | La détection automatique de `x_max`/`y_max` est désactivée. Si le CI indique une plage différente de celle spécifiée dans `hw_config.h`, le mappage des coordonnées sera erroné. Mettez `hw_config.h` à jour manuellement si le CI change. |
| **Compteur PCNT remis à zéro à chaque interrogation** | Les impulsions inférieures au crant sont ignorées à chaque appel de `encoder_read()`. Avec des intervalles de polling inférieurs ou égaux à 100 ms et 4 impulsions par crant, cela est indétectable pour l'utilisateur. |
| **Accolades sur toutes les conditions** | Selon les règles du projet : les macros `FACTORY_LOGD` peuvent compiler en instructions vides ; chaque `if`/`else`/`for`/`while` utilise `{}` pour rester correct lorsque les corps de macros disparaissent. |

---

## 8. Modèle inter-cartes

Ce sous-système d'entrée est une instance d'un modèle répété sur toutes les cartes possédant une application d'usine. Les implémentations voisines suivent la même API publique et la même structure de fichiers, en ne variant que sur les détails matériels :

| Carte | CI tactile | Bus d'affichage | Différence notable par rapport à cette carte |
|---|---|---|---|
| `esp32s3_zx3d50ce02s_usrc_4832` (cette carte) | FT5x06 (I2C) | Intel 8080 (ST7796) | RST partagée avec le TFT ; x/y max fixes |
| [`esp32s3_hmi43v3`](esp32s3_hmi43v3_factory_app_input.md) | FT5x06 (I2C) | Intel 8080 (RM68120) | Broche RST séparée |
| [`esp32s3_bzm_tft35_gt911`](esp32s3_bzm_tft35_gt911_factory_app_input.md) | GT911 (I2C) | SPI (ST7796) | Pilote tactile différent |
| [`esp32s3_8048s070c`](esp32s3_8048s070c_factory_app_input.md) | Aucun | RGB parallèle | Pas de tactile dans l'application d'usine |
| [`pibot_pendant_v1_0`](pibot_pendant_v1_0_factory_app_input.md) | XPT2046 (SPI) | SPI (ILI9341) | Tactile résistif avec calibration |

L'API publique (`buttons_init`, `button_is_pressed`, `button_wait_press`, `encoder_init`, `encoder_read`, `touch_init`, `touch_read`, `touch_point_t`, `buzzer_init`, `buzzer_beep_short`) est identique sur toutes les cartes, ce qui permet à `main.c` de compiler sans modification pour chaque cible.

---

## 9. Modules liés

| Module | Relation |
|---|---|
| [`esp32s3_zx3d50ce02s_usrc_4832_factory_app`](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md) | Parent : application d'usine complète pour cette carte |
| [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_main`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_main.md) | Appelant direct : interroge les quatre API d'entrée depuis la boucle du menu d'usine |
| [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_esp32s3_zx3d50ce02s_usrc_4832_factory_app_display`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md) | Module d'affichage voisin : doit être initialisé en premier — son impulsion de réinitialisation réveille le CI tactile FT5x06 |
| [`touch_drivers`](touch_drivers.md) | Composant pilote `touch_ft5x06` partagé, utilisé par `touch.c` |
| [`bus_drivers`](bus_drivers.md) | Composant `bus_i2c` partagé, utilisé pour initialiser le bus I2C du FT5x06 |
| [`physical_input`](physical_input.md) | Composants pilotes `phy_encoder` et `phy_buttons` partagés, utilisés par la couche BSP du firmware principal |
| [`esp32s3_zx3d50ce02s_usrc_4832_bsp`](esp32s3_zx3d50ce02s_usrc_4832_bsp.md) | BSP du firmware principal sur cette carte ; utilise le même pilote `touch_ft5x06` et le même modèle d'encodeur PCNT |
| [`buzzer`](buzzer.md) | Module sonore du firmware principal (`esp3d_sound.h`) ; l'application d'usine utilise à la place cette implémentation bit-bang autonome plus simple |
