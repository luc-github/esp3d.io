---
title: "pibot_pendant_v1_0_factory_app_input"
---

# pibot\_pendant\_v1\_0\_factory\_app\_input

Sous-système d'entrée de l'application d'usine/récupération du PiBot Pendant v1.0. Fournit
des pilotes à interrogation pour tous les périphériques d'entrée physiques—trois boutons-poussoirs, un
encodeur rotatif à quadrature, un écran tactile capacitif et un buzzer pour le retour
tactile—construits directement sur les primitives ESP-IDF, sans file d'attente RTOS, sans ISR et
sans les abstractions utilisées par le BSP de production.

---

## Table des matières

1. [Objet et périmètre](#1-objet-et-périmètre)
2. [Contexte dans l'application d'usine](#2-contexte-dans-lapplication-dusine)
3. [Architecture du module](#3-architecture-des-modules)
4. [Référence des composants](#4-référence-des-composants)
   - 4.1 [Boutons](#41-buttons)
   - 4.2 [Encodeur rotatif](#42-encodeur-rotatif)
   - 4.3 [Contrôleur tactile](#43-contrôleur-tactile)
   - 4.4 [Buzzer](#44-buzzer)
5. [Types de données](#5-types-de-données)
6. [Flux des événements d'entrée](#6-flux-des-événements-dentrée)
7. [Mappage matériel](#7-mappage-matériel)
8. [Décisions de conception](#8-décisions-de-conception)
9. [Modules associés](#9-modules-associés)

---

## 1. Objet et périmètre

L'application d'usine/récupération fonctionne indépendamment du firmware principal du boîtier de commande.
Elle a pour objet la validation matérielle, la gestion des partitions OTA et les mises à jour de
firmware par carte SD. Comme elle doit fonctionner même lorsque le firmware principal est absent ou
corrompu, elle ne peut pas dépendre du BSP de haut niveau ni de la pile de pilotes du firmware principal.

Ce module d'entrée fournit le strict minimum nécessaire pour piloter les commandes physiques du
boîtier de commande pendant une session d'usine :

| Périphérique | Fichier | Rôle |
|---|---|---|
| Boutons-poussoirs (×3) | `buttons.c` | Navigation dans les menus, confirmation des actions |
| Encodeur rotatif | `encoder.c` | Défilement des listes, ajustement des valeurs |
| Dalle tactile FT6336U | `touch.c / touch.h` | Interaction avec les menus par toucher |
| Buzzer passif | `buzzer.c` | Retour sonore sur les actions de l'utilisateur |

Les quatre pilotes fonctionnent **exclusivement par interrogation**. Aucune routine de service d'interruption,
aucun groupe d'événements FreeRTOS et aucun tampon circulaire n'est utilisé. La boucle principale de
l'application dans [`pibot_pendant_v1_0_factory_app_main`](pibot_pendant_v1_0_factory_app_main.md)
appelle chaque pilote directement.

---

## 2. Contexte dans l'application d'usine

```mermaid
graph TD
    subgraph pibot_pendant_v1_0_factory_app["pibot_pendant_v1_0_factory_app"]
        MAIN["main.c\n(app_main / boucle de menu)"]
        INPUT["**module d'entrée** ← vous êtes ici\nbuttons · encoder · touch · buzzer"]
        DISPLAY["module d'affichage\ngfx · ili9341"]
        STORAGE["module de stockage\nsdcard"]
        TOOLS["outils\nflash_all · flash_factory\ngenerate_font · snap2png"]
    end

    MAIN -->|appelle| INPUT
    MAIN -->|appelle| DISPLAY
    MAIN -->|appelle| STORAGE

    subgraph Hardware
        BTN["Boutons\n(GPIO, actif bas)"]
        ENC["Encodeur\n(quadrature PCNT)"]
        TCH["Tactile\n(FT6336U / I2C)"]
        BZR["Buzzer\n(bit-bang GPIO)"]
        LCD["LCD ILI9341\n(SPI)"]
        SD["Carte SD\n(SPI)"]
    end

    INPUT -->|interrogation GPIO| BTN
    INPUT -->|lecture PCNT| ENC
    INPUT -->|lecture I2C| TCH
    INPUT -->|basculement GPIO| BZR
    DISPLAY --> LCD
    STORAGE --> SD

    subgraph BOOTLOADER["Bootloader personnalisé\n(pibot_pendant_v1_0_bootloader)"]
        BL_HOOKS["hooks.c\nbeep_short / beep_confirm\nbackup_and_erase_otadata"]
    end

    BL_HOOKS -.->|même technique de bit-bang| BZR
```

L'application d'usine elle-même se trouve dans `boards/pibot_pendant_v1_0/Factory/` et est construite comme un projet ESP-IDF totalement distinct du firmware principal du boîtier de commande. Elle partage les **définitions de broches matérielles** (`hw_config.h`) avec les hooks du bootloader, mais n'a aucune dépendance à la compilation sur l'arborescence source du firmware principal.

---

## 3. Architecture des modules

### 3.1 Structure statique

```mermaid
classDiagram
    class buttons {
        -gpio_num_t btn_pins[3]
        +buttons_init() void
        +button_is_pressed(button_id_t) bool
        +button_wait_press(timeout_ms) button_id_t
    }

    class encoder {
        -pcnt_unit_handle_t s_pcnt_unit
        -bool s_initialized
        +encoder_init() esp_err_t
        +encoder_read() int
    }

    class touch {
        -bool s_initialized
        -touch_write_byte(reg, data) esp_err_t
        -touch_read_registers(reg, data, len) esp_err_t
        +touch_init() void
        +touch_read() touch_point_t
    }

    class touch_point_t {
        +bool pressed
        +int16_t x
        +int16_t y
    }

    class buzzer {
        +buzzer_init() void
        +buzzer_beep_short() void
    }

    touch --> touch_point_t : returns
    buttons --> button_id_t : uses enum
```

### 3.2 Carte des dépendances périphériques

```mermaid
graph LR
    subgraph "Périphériques ESP-IDF"
        GPIO["driver/gpio"]
        PCNT["driver/pulse_cnt"]
        I2C["driver/i2c"]
        ROM["esp_rom_sys"]
    end

    subgraph "FreeRTOS"
        TASK["freertos/task\n(vTaskDelay)"]
    end

    subgraph "Configuration de la carte"
        HW["hw_config.h\n(affectations de broches)"]
        LOG["factory_log.h\n(macro FACTORY_LOGD)"]
    end

    buttons --> GPIO
    buttons --> TASK
    buttons --> HW

    encoder --> PCNT
    encoder --> GPIO
    encoder --> HW
    encoder --> LOG

    touch --> I2C
    touch --> TASK
    touch --> HW
    touch --> LOG

    buzzer --> GPIO
    buzzer --> ROM
    buzzer --> HW
```

---

## 4. Référence des composants

### 4.1 Buttons

**File:** `boards/pibot_pendant_v1_0/Factory/main/buttons.c`

#### Overview

Gère trois boutons-poussoirs tactiles (BTN_1, BTN_2, BTN_3). Les boutons sont câblés **actifs bas** : le GPIO lit `0` lorsqu'ils sont enfoncés et `1` lorsqu'ils sont relâchés. Les résistances de pull-up internes sont activées ; aucune résistance externe n'est requise.

#### Initialization

```c
void buttons_init(void);
```

Configure `BUTTON_1_PIN`, `BUTTON_2_PIN` et `BUTTON_3_PIN` (provenant de `hw_config.h`)
en entrées avec pull-up activés et sans interruption.

**Configuration GPIO appliquée:**

| Champ | Valeur |
|---|---|
| mode | `GPIO_MODE_INPUT` |
| pull_up_en | `GPIO_PULLUP_ENABLE` |
| pull_down_en | `GPIO_PULLDOWN_DISABLE` |
| intr_type | `GPIO_INTR_DISABLE` |

#### API

```c
bool button_is_pressed(button_id_t btn);
```

Renvoie `true` si le GPIO de `btn` lit `0` (actif bas). Renvoie `false` immédiatement
si `btn` est hors de la plage valide (`BTN_1`–`BTN_3`).

---

```c
button_id_t button_wait_press(uint32_t timeout_ms);
```

Appel bloquant. Interroge les trois boutons à intervalles de 20 ms, en appliquant un anti-rebond
de 50 ms à la détection. Attend que le bouton soit **relâché** avant de renvoyer, puis ajoute un
second anti-rebond de 50 ms après le relâchement.

| `timeout_ms` | Comportement |
|---|---|
| `0` | Attend indéfiniment |
| `> 0` | Renvoie `BTN_NONE` après ce nombre de millisecondes si aucun appui ne se produit |

#### Diagramme de chronologie des boutons

```mermaid
sequenceDiagram
    participant Caller
    participant Poller as Tâche d'interrogation
    participant GPIO as Broche GPIO

    Caller->>Poller: button_wait_press(timeout_ms)
    loop interrogation toutes les 20 ms
        Poller->>GPIO: gpio_get_level()
        GPIO-->>Poller: HIGH (non pressé)
    end
    Poller->>GPIO: gpio_get_level()
    GPIO-->>Poller: LOW (appui détecté)
    Poller->>Poller: vTaskDelay 50 ms anti-rebond
    Poller->>GPIO: gpio_get_level()
    GPIO-->>Poller: LOW (confirmé)
    loop attente du relâchement, interrogation toutes les 20 ms
        Poller->>GPIO: gpio_get_level()
        GPIO-->>Poller: LOW (toujours maintenu)
    end
    Poller->>GPIO: gpio_get_level()
    GPIO-->>Poller: HIGH (relâché)
    Poller->>Poller: vTaskDelay 50 ms anti-rebond après relâchement
    Poller-->>Caller: button_id_t BTN_1 / BTN_2 / BTN_3
```

---

### 4.2 Encodeur rotatif

**File:** `boards/pibot_pendant_v1_0/Factory/main/encoder.c`

#### Overview

Implémente le décodage quadraturaire de l'encodeur rotatif du boîtier de commande à l'aide du périphérique **PCNT** (Pulse Counter) de l'ESP32. Le tout est entièrement interrogé : le matériel accumule les comptes de manière autonome et l'application lit les clics accumulés à la demande.

#### Constantes de configuration

| Constante | Valeur | Notes |
|---|---|---|
| `PULSES_PER_DETENT` | `4` | À ajuster si la rotation semble trop sensible ou trop lente |
| Limite haute | `1000` | Limite de saturation du PCNT |
| Limite basse | `-1000` | Limite de saturation du PCNT |
| Filtre anti-glitch | `1000 ns` | Correspond au réglage du firmware principal dans le BSP de production |

#### Initialization

```c
esp_err_t encoder_init(void);
```

Met en place une unité PCNT avec deux canaux pour un décodage complet en quadrature :

- **Canal A** — détecte les fronts sur `ENCODER_A_PIN`, utilise `ENCODER_B_PIN` comme niveau
- **Canal B** — détecte les fronts sur `ENCODER_B_PIN`, utilise `ENCODER_A_PIN` comme niveau

Les deux canaux sont configurés pour les actions standard en quadrature (incrément dans un sens du
front, décrémentation dans l'autre, inversée selon le niveau de la broche opposée). Les pull-up GPIO
internes sont activés ; aucun pull-up externe n'est présent sur la carte.

Renvoie `ESP_OK` en cas de succès ; appelle `ESP_ERROR_CHECK` en interne en cas d'échec de
l'API PCNT.

#### Lecture des clics

```c
int encoder_read(void);
```

Lit le compteur PCNT, le divise par `PULSES_PER_DETENT` pour produire des **clics de créneau**
entiers, remet le compteur à zéro et renvoie le nombre de clics. Renvoie `0` s'il n'est pas
initialisé ou s'il n'y a pas eu de mouvement depuis le dernier appel.

> **Remarque:** les impulsions restantes (inférieures à un créneau complet) sont ignorées à chaque
> lecture. Cela empêche l'accumulation de dérive aux cadences d'interrogation typiques de 100 ms. Le
> compromis est négligeable compte tenu de la résolution physique en créneaux de l'encodeur.

#### Diagramme de décodage en quadrature

```mermaid
stateDiagram-v2
    direction LR
    [*] --> Idle

    Idle --> CW_Step : front montant de A, B à HIGH
    CW_Step --> Idle : le compteur PCNT s'incrémente

    Idle --> CCW_Step : front montant de A, B à LOW
    CCW_Step --> Idle : le compteur PCNT se décrémente

    note right of CW_Step
        Créneau complet = 4 fronts PCNT
        encoder_read() renvoie
        le compteur cumulé divisé par 4
        puis remet le compteur à zéro
    end note
```

---

### 4.3 Contrôleur tactile

**Files:** `boards/pibot_pendant_v1_0/Factory/main/touch.c`,  
`boards/pibot_pendant_v1_0/Factory/main/touch.h`

#### Overview

Fournit une interface d'interrogation minimale vers le contrôleur tactile capacitif **FT6336U** via I2C. Le mode par interruption est volontairement désactivé afin que l'application d'usine reste autonome et sans interruption. Les coordonnées sont renvoyées dans l'espace des pixels de l'écran, sans transformation d'échange ni d'inversion nécessaire pour cette carte.

#### Initialization

```c
void touch_init(void);
```

Configure le bus maître I2C sur `TOUCH_I2C_PORT_IDX` à l'aide de `TOUCH_SDA_PIN` et
`TOUCH_SCL_PIN` à `TOUCH_I2C_FREQ_HZ` (tout provenant de `hw_config.h`). Les pull-up internes
sont activés sur les lignes SDA et SCL.

Après l'installation du bus, quatre registres du FT6336U sont configurés :

| Registre | Adresse | Valeur écrite | Effet |
|---|---|---|---|
| `FT6336U_DEVICE_MODE` | `0x00` | `0x00` | Mode de fonctionnement normal |
| `FT6336U_THRESHHOLD` | `0x80` | `40` | Seuil de détection tactile |
| `FT6336U_TOUCHRATE_ACTIVE` | `0x88` | `0x0E` | Fréquence de rapport active |
| `FT6336U_INTERRUPT_MODE` | `0xA4` | `0` | **Mode par interrogation** (interruptions désactivées) |

#### Lecture de l'état tactile

```c
touch_point_t touch_read(void);
```

Lit 5 octets à partir du registre `0x02` (nombre de points tactiles + coordonnées du premier point
tactile). Renvoie un `touch_point_t` avec `pressed = false` et `x = y = -1` lorsque :

- le pilote n'est pas initialisé
- la transaction I2C échoue (délai d'attente de 50 ms)
- aucun contact tactile n'est détecté (`touch_points == 0`)
- le nombre de points tactiles est ≥ 6 (indique une erreur de lecture ou des données invalides)

Lors d'un contact valide, les coordonnées sont extraites ainsi :

```
x = ((buf[1] & 0x0F) << 8) | buf[2]   // high nibble of byte 1 + full byte 2
y = ((buf[3] & 0x0F) << 8) | buf[4]   // high nibble of byte 3 + full byte 4
```

#### Séquence de communication I2C

```mermaid
sequenceDiagram
    participant APP as touch_read()
    participant I2C as Maître I2C
    participant FT as FT6336U

    APP->>I2C: écriture+lecture à partir du registre 0x02
    I2C->>FT: START + adresse du dispositif (W) + 0x02
    FT-->>I2C: ACK
    I2C->>FT: REPEATED START + adresse du dispositif (R)
    FT-->>I2C: buf[0] touch_count
    FT-->>I2C: buf[1] xH + event_flag
    FT-->>I2C: buf[2] xL
    FT-->>I2C: buf[3] yH + touch_id
    FT-->>I2C: buf[4] yL
    I2C-->>APP: 5 octets (délai d'attente de 50 ms)
    APP->>APP: décode x, y si touch_count est dans [1..5]
    APP-->>APP: renvoie touch_point_t
```

### 4.4 Buzzer

**Fichier :** `boards/pibot_pendant_v1_0/Factory/main/buzzer.c`

#### Aperçu

Pilote un buzzer piézo passif en **bit-banging GPIO**. Aucun périphérique PWM (LEDC)
n'est utilisé, ce qui garde une implémentation minimale et compatible avec n'importe
quelle GPIO libre. La même technique est utilisée dans les hooks du bootloader
personnalisé ([`pibot_pendant_v1_0_bootloader`](pibot_pendant_v1_0_bootloader.md) :
`beep_short` / `beep_confirm`).

#### Configuration

| Constante | Valeur | Notes |
|---|---|---|
| `BEEP_FREQ_HZ` | `2700 Hz` | Fréquence audible moyenne pour les petits piézos |
| `BEEP_DURATION_MS` | `40 ms` | Assez court pour ne pas être intrusif |
| Demi-période | `~185 µs` | `1 000 000 / (2 × 2700)` |
| Cycles totaux | `108` | `2700 Hz × 0.040 s` |

#### Initialisation

```c
void buzzer_init(void);
```

Configure `BUZZER_PIN` (provenant de `hw_config.h`) comme sortie GPIO en push-pull et
la maintient à l'état bas (état silencieux).

#### Bip

```c
void buzzer_beep_short(void);
```

Génère un signal carré de 40 ms à 2700 Hz en basculant la broche GPIO et en appelant
`esp_rom_delay_us()` entre chaque basculement. Il s'agit d'un appel **bloquant, en
attente active**.

Cela est acceptable dans l'application d'usine car :
1. L'application est mono-thread — aucune tâche LVGL ni tâche FreeRTOS critique
   concurrente ne s'exécute pendant le retour d'information.
2. Une latence de 40 ms sur le retour des boutons/de l'encodeur est imperceptible
   pour l'opérateur.

#### Diagramme du signal du buzzer

```mermaid
sequenceDiagram
    participant Caller
    participant GPIO as BUZZER_PIN

    Caller->>GPIO: buzzer_beep_short()
    loop 108 cycles (40 ms au total)
        GPIO->>GPIO: gpio_set_level HIGH
        Note over GPIO: esp_rom_delay_us(185µs)
        GPIO->>GPIO: gpio_set_level LOW
        Note over GPIO: esp_rom_delay_us(185µs)
    end
    GPIO-->>Caller: retourne (la broche reste LOW / silencieux)
```

---

## 5. Types de données

### `touch_point_t`

Defined in `touch.h`:

```c
typedef struct {
    bool    pressed;   // true if a touch is currently detected
    int16_t x;         // x-coordinate in screen pixels (-1 if not pressed)
    int16_t y;         // y-coordinate in screen pixels (-1 if not pressed)
} touch_point_t;
```

### `button_id_t` (enum, défini dans `buttons.h`)

| Valeur | Signification |
|---|---|
| `BTN_NONE` | Aucun bouton pressé / expiration du délai |
| `BTN_1` | Premier bouton physique |
| `BTN_2` | Deuxième bouton physique |
| `BTN_3` | Troisième bouton physique |

---

## 6. Flux des événements d'entrée

La boucle principale de `main.c` (`app_main`) interroge le module d'entrée à chaque
itération. Le diagramme ci-dessous montre comment les quatre sous-systèmes alimentent
le menu et la distribution des actions de l'application d'usine :

```mermaid
flowchart TD
    START([itération de la boucle app_main])

    START --> RD_ENC[encoder_read\nretourne le nombre de clics]
    START --> RD_TCH[touch_read\nretourne touch_point_t]
    START --> BTN_CHK[button_is_pressed / button_wait_press]

    RD_ENC -->|clicks != 0| MENU_MOVE[menu_move\ndéfile la sélection vers le haut/bas]
    RD_TCH -->|pressed = true| HIT_TEST[touch_hint_hit_test\nmappe les coordonnées écran vers la zone de bouton]
    BTN_CHK -->|BTN_1/2/3| DISPATCH[dispatch_button\nmappe l'ID du bouton vers l'action]

    HIT_TEST -->|ID de bouton virtuel| DISPATCH
    MENU_MOVE --> DRAW[draw_menu\nrafraîchit l'affichage]
    DISPATCH --> EXECUTE[execute_selected_action\nmise à jour SD / démarrage OTA / etc.]

    EXECUTE --> BUZZ[buzzer_beep_short\nconfirmation audible]
    EXECUTE --> DRAW

    DRAW --> START
```

---

## 7. Mappage matériel

Toutes les affectations de broches sont centralisées dans `hw_config.h`. Le tableau
ci-dessous liste les noms logiques référencés par ce module :

| Pilote | Symbole `hw_config.h` | Périphérique |
|---|---|---|
| `buttons.c` | `BUTTON_1_PIN` | Entrée GPIO, pull-up interne |
| `buttons.c` | `BUTTON_2_PIN` | Entrée GPIO, pull-up interne |
| `buttons.c` | `BUTTON_3_PIN` | Entrée GPIO, pull-up interne |
| `encoder.c` | `ENCODER_A_PIN` | Entrée de bord PCNT + pull-up GPIO |
| `encoder.c` | `ENCODER_B_PIN` | Entrée de niveau PCNT + pull-up GPIO |
| `touch.c` | `TOUCH_SDA_PIN` | I2C SDA, pull-up interne |
| `touch.c` | `TOUCH_SCL_PIN` | I2C SCL, pull-up interne |
| `touch.c` | `TOUCH_I2C_PORT_IDX` | Numéro de bus I2C (0 ou 1) |
| `touch.c` | `TOUCH_I2C_ADDR_HEX` | Adresse I2C 7 bits FT6336U |
| `touch.c` | `TOUCH_I2C_FREQ_HZ` | Fréquence d'horloge I2C |
| `buzzer.c` | `BUZZER_PIN` | Sortie GPIO push-pull |

> Pour les valeurs de broches faisant foi et le schéma de la carte, voir
> [`docs/hardware/pibot-cnc-pendant-hardware-documentation.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/hardware/pibot-cnc-pendant-hardware-documentation.md).

---

## 8. Décisions de conception

### Interrogation vs. interruptions

Toutes les entrées sont interrogées volontairement. L'application d'usine exécute une
boucle coopérative simple ; il n'est pas nécessaire d'utiliser l'architecture
pilotée par interruptions et par files d'événements employée par le BSP de production
([`pibot_pendant_v1_0_bsp`](pibot_pendant_v1_0_bsp.md)). L'interrogation élimine la
complexité des ISR et réduit le risque de problèmes de pile ou de priorités susceptibles
de déstabiliser l'environnement de récupération.

### Pas de LVGL, pas de pilotes de haut niveau

Le BSP de production raccorde les boutons, l'encodeur et le tactile au système `indev`
de LVGL via les callbacks `button_read_cb`, `encoder_read_cb`,
`potentiometer_read_cb`, `switch_read_cb` et `touch_read_cb`. L'application d'usine
contourne tout cela et pilote directement les périphériques bruts, supprimant
entièrement la dépendance à LVGL.

### PCNT pour l'encodeur — pas du logiciel pur

Bien que l'interrogation soit la règle, le **périphérique PCNT** est tout de même
utilisé pour l'encodeur, car un comptage quadrature logiciel avec des intervalles
d'interrogation de 20 à 100 ms raterait les rotations rapides. Le PCNT compte en
continu dans le matériel et le compteur est simplement lu lorsque l'application en a
besoin — le meilleur des deux mondes pour une architecture par interrogation. Le filtre
anti-glitch (1 µs) est volontairement conservé identique au réglage du BSP de production.

### Buzzer en bit-banging

L'utilisation de boucles actives `esp_rom_delay_us` plutôt que de LEDC/PWM évite de
consommer un canal de timer PWM et garde le buzzer totalement indépendant de la
disponibilité d'une ressource de timer au moment de l'usine. La durée bloquante de
40 ms est acceptable car aucune tâche d'interface concurrente n'existe.  
Voir aussi l'approche identique dans
[`pibot_pendant_v1_0_bootloader`](pibot_pendant_v1_0_bootloader.md) (`beep_short`
/ `beep_confirm` / `buzzer_tone` dans `hooks.c`).

### Transmission directe des coordonnées tactiles

Le FT6336U de cette carte est physiquement orienté de sorte que les coordonnées I2C
brutes se mappent directement sur les coordonnées de pixels de l'écran, sans échange ni
inversion. Cela est explicitement indiqué dans `touch.c` pour empêcher les futurs
mainteneurs d'ajouter des transformations inutiles. Le fichier de production
`touch_ft6336u_def.h` pour cette carte utilise les mêmes valeurs par défaut pour la
même raison.

### Rebond minimal

Le rebond à double échantillonnage de 50 ms dans `button_wait_press` (confirmation de
l'appui + stabilisation après relâchement) a été validé sur les boutons mécaniques du
boîtier de commande. L'encodeur n'a pas besoin de rebond logiciel car le filtre
anti-glitch de 1 µs du PCNT gère le bruit électrique au niveau matériel.

---

## 9. Modules associés

| Module | Relation |
|---|---|
| [`pibot_pendant_v1_0_factory_app_main`](pibot_pendant_v1_0_factory_app_main.md) | **Consommateur** — appelle les quatre pilotes depuis la boucle d'événements `app_main` ; distribue les événements via `dispatch_button`, `touch_hint_hit_test` et `encoder_read` |
| [`pibot_pendant_v1_0_factory_app_display`](pibot_pendant_v1_0_factory_app_display.md) | **Frère** — l'affichage est mis à jour (`draw_menu`, `show_status`) après le traitement des événements d'entrée |
| [`pibot_pendant_v1_0_factory_app_storage`](pibot_pendant_v1_0_factory_app_storage.md) | **Frère** — les actions de montage/démontage de la carte SD sont déclenchées par les événements de bouton et de tactile |
| [`pibot_pendant_v1_0_bootloader`](pibot_pendant_v1_0_bootloader.md) | **Implémentation parallèle** — le `hooks.c` du bootloader utilise la même technique de buzzer en bit-bang et lit les mêmes GPIO de boutons pour décider s'il faut effacer les données OTA au démarrage |
| [`pibot_pendant_v1_0_bsp`](pibot_pendant_v1_0_bsp.md) | **Équivalent de production** — raccorde les mêmes périphériques matériels au `indev` de LVGL via `button_read_cb`, `encoder_read_cb`, `touch_read_cb`, `potentiometer_read_cb` et `switch_read_cb` |
| [`physical_inputs`](physical_inputs.md) | **Abstraction matérielle sous-jacente** — les configurations `phy_encoder`, `phy_buttons`, `phy_switch` et `phy_potentiometer` utilisées par le BSP de production (non utilisées par l'application d'usine) |
| [`buzzer`](buzzer.md) | **Pile buzzer de production** — `hardware/common/drivers/buzzer/` + `esp3d_sound.h` (module son) utilisé par le firmware principal ; l'application d'usine utilise sa propre implémentation plus simple et autonome |
