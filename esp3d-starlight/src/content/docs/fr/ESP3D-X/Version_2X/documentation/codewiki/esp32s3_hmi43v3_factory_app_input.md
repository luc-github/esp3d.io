---
title: "esp32s3_hmi43v3_factory_app_input"
---

# esp32s3_hmi43v3_factory_app_input

## Introduction

Le module `esp32s3_hmi43v3_factory_app_input` fournit la couche complète d'entrées humaines de l'application d'usine de l'**ESP32-S3 HMI 4.3" V3**. Il regroupe quatre pilotes d'entrée matériels indépendants — boutons physiques, encodeur rotatif à quadrature, écran tactile capacitif et buzzer de retour — au sein d'un sous-système cohérent fondé sur l'interrogation, utilisé par la boucle principale de l'application d'usine.

Ce module est un sous-module de [`esp32s3_hmi43v3_factory_app`](esp32s3_hmi43v3_factory_app.md), qui est le firmware autonome de diagnostic et de provisionnement gravé à côté du firmware principal du boîtier de commande. Il est architecturalement identique aux modules `_factory_app_input` présents sur les cartes sœurs (p. ex., [`esp32s3_8048s070c_factory_app_input`](esp32s3_8048s070c_factory_app_input.md), [`pibot_pendant_v1_0_factory_app_input`](pibot_pendant_v1_0_factory_app_input.md)) — chaque carte possède sa propre copie, reliée aux constantes propres à la carte dans `hw_config.h`.

---

## Position du module dans l'application d'usine

```mermaid
graph TD
    FA["esp32s3_hmi43v3_factory_app"]
    MAIN["esp32s3_hmi43v3_factory_app_main\n(main.c - menu, OTA, SD, instantanés)"]
    DISP["esp32s3_hmi43v3_factory_app_display\n(gfx.c, rm68120.c)"]
    INPUT["esp32s3_hmi43v3_factory_app_input\n▶ buttons.c  encoder.c  touch.c  buzzer.c ◀"]
    STORE["esp32s3_hmi43v3_factory_app_storage\n(sdcard.c)"]
    TOOLS["esp32s3_hmi43v3_factory_app_tools\n(flash_all.py, generate_font.py …)"]

    FA --> MAIN
    FA --> DISP
    FA --> INPUT
    FA --> STORE
    FA --> TOOLS

    MAIN -->|"lit boutons / encodeur / tactile\ndéclenche buzzer_beep_short()"| INPUT

    style INPUT fill:#d0e8ff,stroke:#3070b0,stroke-width:2px
```

Le module d'entrée n'a **aucune dépendance interne vis-à-vis des autres sous-modules de l'application d'usine**. Il est utilisé de manière unidirectionnelle par `main.c` dans le sous-module [`esp32s3_hmi43v3_factory_app_main`](esp32s3_hmi43v3_factory_app_main.md).

---

## Fichiers sources

| Fichier | Rôle |
|---|---|
| `boards/esp32s3_hmi43v3/Factory/main/buttons.c` | Pilote des boutons physiques (jusqu'à 3 boutons, GPIO, anti-rebond) |
| `boards/esp32s3_hmi43v3/Factory/main/encoder.c` | Pilote de l'encodeur rotatif à quadrature (PCNT ESP-IDF) |
| `boards/esp32s3_hmi43v3/Factory/main/touch.c` | Pilote tactile capacitif (FT5x06, I2C, mise à l'échelle des coordonnées) |
| `boards/esp32s3_hmi43v3/Factory/main/touch.h` | API publique et type `touch_point_t` |
| `boards/esp32s3_hmi43v3/Factory/main/buzzer.c` | Buzzer à onde carrée en bit-bang (retour tactile uniquement) |

---

## Architecture

### Architecture des composants

```mermaid
graph TB
    subgraph INPUT_MODULE["esp32s3_hmi43v3_factory_app_input"]
        BUTTONS["buttons.c\ninterrogation GPIO + anti-rebond\nBTN_1 / BTN_2 / BTN_3"]
        ENCODER["encoder.c\ndécodeur quadrature PCNT\nclicks depuis la dernière lecture"]
        TOUCH["touch.c / touch.h\nFT5x06 via I2C\ncoordonnées en pixels d'écran"]
        BUZZER["buzzer.c\nOnde carrée en bit-bang\nbip de 2700 Hz / 40 ms"]
    end

    subgraph ESPIDF["Pilotes ESP-IDF"]
        GPIO["driver/gpio"]
        PCNT["driver/pulse_cnt"]
        I2C["bus_i2c (composant partagé)"]
    end

    subgraph SHARED_HW["Pilotes matériels partagés"]
        FT5["touch_ft5x06\n(hardware/common/drivers)"]
    end

    subgraph CONFIG["Configuration de la carte"]
        HWCFG["hw_config.h\nBUTTON_n_PIN, ENCODER_A/B_PIN\nconstantes BUZZER_PIN, TOUCH_*"]
    end

    BUTTONS -->|"gpio_config / gpio_get_level"| GPIO
    ENCODER -->|"pcnt_new_unit / pcnt_unit_get_count"| PCNT
    BUZZER  -->|"gpio_set_level / esp_rom_delay_us"| GPIO
    TOUCH   -->|"bus_i2c_init"| I2C
    TOUCH   -->|"touch_ft5x06_configure / read"| FT5

    HWCFG --> BUTTONS
    HWCFG --> ENCODER
    HWCFG --> TOUCH
    HWCFG --> BUZZER
```

### Correspondance matériel-pilote

```mermaid
graph LR
    HW1["Boutons physiques 1 à 3\n(GPIO actif bas)"]
    HW2["Encodeur rotatif\n(quadrature A+B)"]
    HW3["Circuit tactile FT5x06\n(I2C)"]
    HW4["Buzzer piézo\n(GPIO)"]

    DRV1["buttons.c"]
    DRV2["encoder.c"]
    DRV3["touch.c"]
    DRV4["buzzer.c"]

    HW1 -->|"BUTTON_n_PIN"| DRV1
    HW2 -->|"ENCODER_A/B_PIN"| DRV2
    HW3 -->|"TOUCH_I2C_* / TOUCH_RST_PIN"| DRV3
    HW4 -->|"BUZZER_PIN"| DRV4

    DRV1 --> MAIN["main.c\n(boucle de l'application d'usine)"]
    DRV2 --> MAIN
    DRV3 --> MAIN
    DRV4 --> MAIN
```

---

## Détails des composants

### buttons.c — Pilote des boutons physiques

Fournit une interrogation avec anti-rebond pour jusqu'à trois boutons-poussoirs physiques (BTN_1, BTN_2, BTN_3). Tous les boutons sont configurés comme des entrées GPIO **actives à l'état bas** avec pull-up internes.

#### Décisions de conception clés

| Décision | Détail |
|---|---|
| **Interrogé, et non piloté par interruption** | Simplifie l'application d'usine : pas de files d'attente, pas d'ISR |
| **Garde `GPIO_NUM_NC` via `pin_bit()`** | Les cartes dépourvues d'un bouton définissent sa broche à `GPIO_NUM_NC` ; le masque calculé tombe à zéro et `gpio_config()` est entièrement ignoré |
| **Anti-rebond de 50 ms** | L'appui est confirmé après une nouvelle vérification à 50 ms ; le relâchement attend également 50 ms avant de retourner |
| **`button_wait_press()` est bloquant** | Volontaire — le menu d'usine est séquentiel, non concurrent |

#### Fonctions

| Fonction | Signature | Description |
|---|---|---|
| `buttons_init` | `void buttons_init(void)` | Configure les GPIO de toutes les broches de boutons valides en entrées avec pull-up. Sans effet si toutes les broches sont `GPIO_NUM_NC`. |
| `button_is_pressed` | `bool button_is_pressed(button_id_t btn)` | Retourne `true` si le GPIO du bouton est à l'état bas. Protège contre les identifiants `btn` invalides et les broches `GPIO_NUM_NC`. |
| `button_wait_press` | `button_id_t button_wait_press(uint32_t timeout_ms)` | Bloque jusqu'à ce qu'un bouton soit enfoncé puis relâché, ou que le délai d'attente expire. Passez `0` pour une attente infinie. Retourne `BTN_NONE` en cas de dépassement. |
| `pin_bit` *(statique)* | `uint64_t pin_bit(gpio_num_t pin)` | Retourne `(1ULL << pin)` pour les numéros de GPIO valides et `0ULL` pour `GPIO_NUM_NC`, évitant les avertissements de décalage négatif à la compilation. |

#### Flux d'attente d'appui sur un bouton

```mermaid
flowchart TD
    A([button_wait_press appelé]) --> B{timeout_ms == 0\nou temps écoulé < timeout ?}
    B -- Non --> Z([retourner BTN_NONE])
    B -- Oui --> C{un bouton à l'état bas ?}
    C -- Non --> D[attendre 20 ms\nelapsed += 20]
    D --> B
    C -- Oui --> E[attendre 50 ms d'anti-rebond]
    E --> F{toujours à l'état bas ?}
    F -- Non --> D
    F -- Oui --> G[attendre le relâchement du bouton\ninterrogations de 20 ms]
    G --> H[attendre 50 ms d'anti-rebond au relâchement]
    H --> I([retourner button_id_t])
```

---

### encoder.c — Pilote de l'encodeur rotatif

Met en œuvre un **décodeur quadrature matériel** à l'aide du périphérique PCNT (Pulse Counter) de l'ESP32-S3. Le compteur accumule les fronts bruts ; `encoder_read()` les convertit en **crans signés** et remet le compteur à zéro.

#### Décisions de conception clés

| Décision | Détail |
|---|---|
| **PCNT, et non IRQ GPIO** | Compte les fronts de quadrature matériellement ; charge CPU nulle pendant la rotation |
| **4 impulsions par cran** | Typique pour les encodeurs à 100 crans ; ajustez `PULSES_PER_DETENT` si les pas semblent incorrects |
| **Limites de comptage ±1000** | Empêche le débordement du compteur entre deux interrogations |
| **Filtre anti-glitch de 1000 ns** | Correspond au réglage BSP du firmware principal ; supprime les rebonds de contact |
| **Pull-up internes** | Aucune résistance de pull-up externe sur cette carte |
| **Interrogé, sans callbacks** | `encoder_read()` est appelé depuis la boucle principale ; les impulsions restantes inférieures à un cran sont ignorées |
| **Garde `GPIO_NUM_NC`** | Si l'une des broches de l'encodeur est invalide, `s_initialized` reste à `false` et `encoder_read()` retourne toujours 0 |

#### Fonctions

| Fonction | Signature | Description |
|---|---|---|
| `encoder_init` | `esp_err_t encoder_init(void)` | Crée une unité PCNT avec deux canaux de quadrature (front A sur B, front B sur A). Retourne `ESP_OK` sans configurer PCNT si les broches de l'encodeur sont `GPIO_NUM_NC`. |
| `encoder_read` | `int encoder_read(void)` | Retourne le nombre de crans signé depuis le dernier appel (positif = sens horaire, négatif = sens anti-horaire). Remet le compteur à zéro à chaque lecture non nulle. Retourne 0 s'il n'est pas initialisé. |

#### Matrice de décodage quadrature PCNT

```mermaid
graph LR
    subgraph "Canal A (front=A, niveau=B)"
        A_UP["Front montant sur A"] -->|"B=BAS : AUGMENTE\nB=HAUT : DIMINUE"| CA["Compteur PCNT"]
        A_DN["Front descendant sur A"] -->|"B=BAS : DIMINUE\nB=HAUT : AUGMENTE"| CA
    end
    subgraph "Canal B (front=B, niveau=A)"
        B_UP["Front montant sur B"] -->|"A=BAS : AUGMENTE\nA=HAUT : DIMINUE"| CB["Compteur PCNT"]
        B_DN["Front descendant sur B"] -->|"A=BAS : DIMINUE\nA=HAUT : AUGMENTE"| CB
    end
    CA & CB --> TOT["Compteur accumulé\n(réinitialisé à la lecture)"]
    TOT -->|"diviser par PULSES_PER_DETENT (4)"| CLICKS["clicks signés"]
```

---

### touch.c / touch.h — Pilote tactile capacitif

Une fine couche d'abstraction au-dessus du composant de pilote matériel partagé [`touch_ft5x06`](touch_drivers.md). Il gère l'initialisation du bus I2C (idempotente — sans risque même si `main.c` a déjà démarré le bus pour l'extension d'E/S TCA9554), configure le contrôleur tactile FT5x06 avec la géométrie propre à la carte et rééchelonne les coordonnées tactiles brutes vers l'espace en pixels de l'écran.

#### Décisions de conception clés

| Décision | Détail |
|---|---|
| **`x_max` / `y_max` fixes** | La détection automatique du FT5x06 renvoie des valeurs aberrantes sur cette carte ; `TOUCH_X_MAX` / `TOUCH_Y_MAX` de `hw_config.h` sont utilisés à la place |
| **Rééchelonnage des coordonnées** | `raw_x * SCREEN_WIDTH / x_max` — même formule utilisée par les couches d'abstraction tactiles de toutes les autres cartes |
| **`bus_i2c_init` idempotent** | Retourne `ESP_OK` si le port I2C est déjà installé ; aucun plantage en cas de double initialisation |
| **Interrogation seule** | Aucun traitement de broche d'interruption ; `touch_read()` est appelé depuis la boucle principale |
| **TAG `[[maybe_unused]]`** | Étiquette de journalisation supprimée dans les builds de release où `FACTORY_LOGD` ne compile à rien |

#### Types de données

```c
typedef struct {
    bool    pressed;   // true if the screen is currently being touched
    int16_t x;         // screen X coordinate in pixels, -1 if not pressed
    int16_t y;         // screen Y coordinate in pixels, -1 if not pressed
} touch_point_t;
```

#### Fonctions

| Fonction | Signature | Description |
|---|---|---|
| `touch_init` | `void touch_init(void)` | Initialise le bus I2C (de manière idempotente) et configure le FT5x06 avec la géométrie propre à la carte. Positionne le drapeau interne `s_initialized` en cas de succès. |
| `touch_read` | `touch_point_t touch_read(void)` | Interroge le FT5x06 et retourne des coordonnées mises à l'échelle en pixels d'écran. Retourne `{false, -1, -1}` en l'absence de contact ou si le module n'est pas initialisé. |

#### Chaîne de traitement des coordonnées tactiles

```mermaid
flowchart LR
    HW["Circuit FT5x06\nX et Y bruts\n(0 à TOUCH_X/Y_MAX)"] -->|"interrogation I2C"| DRV["touch_ft5x06_read()"]
    DRV -->|"data.x / data.y"| SCALE["Rééchelonnage\nx = raw_x x SCREEN_WIDTH / x_max\ny = raw_y x SCREEN_HEIGHT / y_max"]
    SCALE --> PT["touch_point_t\n{ pressed, x, y }"]
    PT --> MAIN["main.c\ntouch_hint_hit_test()"]
```

---

### buzzer.c — Pilote du buzzer de retour

Un générateur d'**onde carrée en bit-bang** minimal qui produit un bref bip de retour tactile. Aucun matériel PWM ni minuterie LEDC n'est utilisé — le GPIO est commuté dans une boucle serrée à l'aide de `esp_rom_delay_us()`.

#### Décisions de conception clés

| Décision | Détail |
|---|---|
| **Bit-bang, et non LEDC** | L'application d'usine n'est pas sensible aux performances ; évite les conflits de minuterie LEDC avec le firmware principal |
| **2700 Hz / 40 ms** | Audible, court et distinct — même fréquence et même durée que le `beep_short()` du bootloader dans `hooks.c` |
| **Garde `GPIO_NUM_NC`** | Les cartes sans buzzer définissent `BUZZER_PIN` à `GPIO_NUM_NC` ; les fonctions d'initialisation et de bip retournent immédiatement |
| **Fonction utilitaire `pin_bit()`** | Même schéma que `buttons.c` — évite les avertissements de décalage négatif à la compilation sur des valeurs de broche invalides |

#### Fonctions

| Fonction | Signature | Description |
|---|---|---|
| `buzzer_init` | `void buzzer_init(void)` | Configure `BUZZER_PIN` comme sortie GPIO, initialisée à l'état bas. Sans effet si la broche est `GPIO_NUM_NC`. |
| `buzzer_beep_short` | `void buzzer_beep_short(void)` | Émet une onde carrée à 2700 Hz pendant 40 ms (108 cycles). Bloque l'appelant pendant environ 40 ms. Sans effet si la broche est `GPIO_NUM_NC`. |
| `pin_bit` *(statique)* | `uint64_t pin_bit(gpio_num_t pin)` | Utilitaire sûr de masque GPIO — identique à celui de `buttons.c`. |

#### Détail du chronogramme du bip

```
BEEP_FREQ_HZ    = 2700
BEEP_DURATION   = 40 ms
cycles          = 2700 x 40 / 1000  = 108 square-wave cycles
half_period_us  = 1 000 000 / (2 x 2700)  = 185 us (approx)

Per cycle:   GPIO HIGH  ->  delay 185 us  ->  GPIO LOW  ->  delay 185 us
Total time:  108 x 370 us  =  40 ms  (blocks the calling task)
```

---

## Graphe de dépendances

```mermaid
graph TD
    subgraph input ["esp32s3_hmi43v3_factory_app_input"]
        B[buttons.c]
        E[encoder.c]
        T[touch.c]
        BZ[buzzer.c]
    end

    subgraph board ["Spécifique à la carte"]
        HW["hw_config.h\nAffectations de broches et géométrie de l'affichage"]
        FLH["factory_log.h\nMacro FACTORY_LOGD"]
    end

    subgraph idf ["ESP-IDF"]
        GPIO["driver/gpio.h"]
        PCNT["driver/pulse_cnt.h"]
        ROM["esp_rom_sys.h\nesp_rom_delay_us"]
        RTOS["freertos/task.h\nvTaskDelay"]
    end

    subgraph shared ["Composants partagés"]
        FT5["touch_ft5x06\nhardware/common/drivers/touch_ft5x06"]
        I2C["bus_i2c\nhardware/common/drivers/bus_i2c"]
    end

    B -->|"gpio_config / gpio_get_level"| GPIO
    B -->|"vTaskDelay (anti-rebond)"| RTOS
    B -->|"BUTTON_n_PIN"| HW

    E -->|"pcnt_new_unit / pcnt_unit_get_count"| PCNT
    E -->|"ENCODER_A/B_PIN"| HW
    E -->|"FACTORY_LOGD"| FLH

    T -->|"bus_i2c_init"| I2C
    T -->|"touch_ft5x06_configure / read"| FT5
    T -->|"Constantes TOUCH_*"| HW
    T -->|"FACTORY_LOGD"| FLH

    BZ -->|"gpio_config / gpio_set_level"| GPIO
    BZ -->|"esp_rom_delay_us"| ROM
    BZ -->|"BUZZER_PIN"| HW
```

---

## Séquence d'initialisation

Les quatre pilotes sont initialisés une seule fois depuis `app_main()` dans [`esp32s3_hmi43v3_factory_app_main`](esp32s3_hmi43v3_factory_app_main.md) avant le début de la boucle de menu :

```mermaid
sequenceDiagram
    participant MAIN as main.c (app_main)
    participant BZ as buzzer.c
    participant B as buttons.c
    participant E as encoder.c
    participant T as touch.c
    participant ESP as ESP-IDF / HW

    MAIN->>BZ: buzzer_init()
    BZ->>ESP: gpio_config(BUZZER_PIN, OUTPUT)

    MAIN->>B: buttons_init()
    B->>B: pin_bit() x3 -> pin_mask
    alt pin_mask != 0
        B->>ESP: gpio_config(pin_mask, INPUT, PULLUP)
    end

    MAIN->>E: encoder_init()
    alt ENCODER_A/B_PIN valide
        E->>ESP: pcnt_new_unit() + channels A+B
        E->>ESP: pcnt_unit_enable / clear / start
    end

    MAIN->>T: touch_init()
    T->>ESP: bus_i2c_init(TOUCH_I2C_PORT_IDX, ...)
    T->>ESP: touch_ft5x06_configure(&config)

    MAIN->>BZ: buzzer_beep_short()
    Note over MAIN,BZ: Bip de confirmation au démarrage
```

---

## Boucle d'interrogation à l'exécution

Dans la boucle de menu de l'application d'usine, `main.c` interroge tous les pilotes d'entrée et distribue les actions :

```mermaid
sequenceDiagram
    participant MAIN as main.c (boucle de menu)
    participant B as buttons.c
    participant E as encoder.c
    participant T as touch.c
    participant BZ as buzzer.c

    loop Toutes les ~20 ms (intervalle d'interrogation de button_wait_press)
        MAIN->>B: button_wait_press(timeout_ms)
        alt bouton pressé et anti-rebond validé
            B-->>MAIN: button_id_t (BTN_1/2/3)
            MAIN->>BZ: buzzer_beep_short()
            MAIN->>MAIN: dispatch_button(btn)
        else expiration du délai
            B-->>MAIN: BTN_NONE
        end

        MAIN->>E: encoder_read()
        E-->>MAIN: int clicks (positif sens horaire / négatif sens antihoraire / 0)
        alt clicks != 0
            MAIN->>MAIN: menu_move(clicks)
        end

        MAIN->>T: touch_read()
        T-->>MAIN: touch_point_t
        alt pressé
            MAIN->>MAIN: touch_hint_hit_test(pt)
            MAIN->>BZ: buzzer_beep_short()
        end
    end
```

---

## Modèle de garde `GPIO_NUM_NC`

Les quatre pilotes partagent un **modèle d'initialisation défensif** qui rend le module sûr sur les cartes dépourvues de certains périphériques. Il s'agit d'une convention inter-cartes valable pour l'ensemble du code de l'application d'usine :

```mermaid
flowchart LR
    subgraph "Compilation (hw_config.h)"
        HW["Broche définie à GPIO_NUM_NC\nlorsque le périphérique est absent"]
    end
    subgraph "Exécution - initialisation du pilote"
        CHECK{"GPIO_IS_VALID_GPIO?\nou pin_mask == 0?"}
        SKIP["Retour immédiat\naucun appel ESP-IDF effectué"]
        INIT["Configuration de GPIO / PCNT / I2C\nnormale"]
    end
    HW --> CHECK
    CHECK -- invalide --> SKIP
    CHECK -- valide --> INIT
```

Cela garantit que le même binaire d'usine peut être compilé pour n'importe quelle variante de carte en modifiant uniquement `hw_config.h`, sans disperser de gardes `#ifdef` dans le code des pilotes.

---

## Constantes de configuration (hw_config.h)

Les constantes suivantes de `hw_config.h` régissent tout le comportement d'exécution de ce module. Elles ne sont **pas définies dans le module d'entrée lui-même** :

| Constante | Utilisée par | Rôle |
|---|---|---|
| `BUTTON_1_PIN`, `BUTTON_2_PIN`, `BUTTON_3_PIN` | buttons.c | Numéros de GPIO des boutons-poussoirs physiques |
| `ENCODER_A_PIN`, `ENCODER_B_PIN` | encoder.c | Numéros de GPIO des canaux du codeur quadrature |
| `BUZZER_PIN` | buzzer.c | Numéro de GPIO pour la sortie du buzzer |
| `TOUCH_I2C_ADDR_LIST` | touch.c | Adresse(s) du périphérique I2C FT5x06 |
| `TOUCH_I2C_PORT_IDX` | touch.c | Numéro de port I2C ESP-IDF |
| `TOUCH_I2C_SDA_PIN`, `TOUCH_I2C_SCL_PIN` | touch.c | Broches GPIO du bus I2C |
| `TOUCH_I2C_FREQ_HZ` | touch.c | Fréquence d'horloge I2C |
| `TOUCH_RST_PIN`, `TOUCH_IRQ_PIN` | touch.c | Broches de réinitialisation et d'interruption du FT5x06 |
| `TOUCH_SWAP_XY_FLAG`, `TOUCH_MIRROR_X_FLAG`, `TOUCH_MIRROR_Y_FLAG` | touch.c | Drapeaux de correction d'orientation |
| `TOUCH_X_MAX`, `TOUCH_Y_MAX` | touch.c | Résolution tactile fixe (remplace la détection automatique du FT5x06) |
| `SCREEN_WIDTH`, `SCREEN_HEIGHT` | touch.c | Résolution de l'affichage pour le recalage des coordonnées |

---

## Relation avec les autres modules d'entrée de carte

Chaque carte du BSP qui embarque une application d'usine possède son propre module `_factory_app_input`. Elles partagent la même surface d'API (`buttons_init`, `button_is_pressed`, `button_wait_press`, `encoder_init`, `encoder_read`, `touch_init`, `touch_read`, `buzzer_init`, `buzzer_beep_short`) et ne diffèrent que par le circuit intégré tactile choisi et les affectations de broches de `hw_config.h`.

| Module d'entrée de carte | Circuit intégré tactile | Interface d'affichage | Remarques |
|---|---|---|---|
| [`pibot_pendant_v1_0_factory_app_input`](pibot_pendant_v1_0_factory_app_input.md) | Résistif (personnalisé) | SPI (ILI9341) | Enveloppe tactile différente |
| [`esp32s3_8048s070c_factory_app_input`](esp32s3_8048s070c_factory_app_input.md) | GT911 (I2C) | RGB parallèle | Panneau 7" |
| [`esp32s3_bzm_tft35_gt911_factory_app_input`](esp32s3_bzm_tft35_gt911_factory_app_input.md) | GT911 (I2C) | SPI (ST7796) | Panneau 3,5" |
| **esp32s3_hmi43v3_factory_app_input** *(ce module)* | **FT5x06 (I2C)** | **I80 (RM68120)** | **Max x/y fixes ; bus I2C partagé** |

Pour les détails des pilotes matériels partagés, voir [`touch_drivers`](touch_drivers.md), [`physical_input`](physical_input.md) et [`buzzer`](buzzer.md) dans la documentation des pilotes de périphériques matériels.
