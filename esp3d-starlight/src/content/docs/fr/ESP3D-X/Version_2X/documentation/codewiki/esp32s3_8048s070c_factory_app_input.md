---
title: "ESP32S3-8048S070C Factory App — module d'entrée"
---

# ESP32S3-8048S070C Factory App — module d'entrée

Le module `esp32s3_8048s070c_factory_app_input` fournit toute la gestion des entrées de l'interface humaine pour l'application d'usine/restauration de la carte ESP32-S3 8048S070C. Il regroupe quatre canaux d'entrée indépendants — boutons physiques, encodeur rotatif, toucher capacitif et retour du buzzer — en une interface non bloquante interrogée par polling et consommée par la boucle principale de restauration.

> **Contexte de la carte :** L'ESP32-S3 8048S070C est une carte avec un panneau RGB 7 pouces 800×480 et un écran tactile capacitif GT911. Sur cette variante matérielle précise, `BUTTON_n_PIN`, `ENCODER_A/B_PIN` et `BUZZER_PIN` sont tous définis comme `GPIO_NUM_NC` — les boutons, l'encodeur et le buzzer sont **électriquement absents**. Le tactile est la seule entrée active. Tous les pilotes incluent des gardes `GPIO_NUM_NC`, ils se dégradent donc proprement en opérations sans effet plutôt que de provoquer un défaut, et le code reste portable vers les variantes de carte qui intègrent bien ces périphériques.

---

## Table des matières

1. [Structure du module](#1-structure-du-module)
2. [Aperçu de l'architecture](#2-aperçu-de-larchitecture)
3. [Référence des composants](#3-référence-des-composants)
   - 3.1 [Boutons (`buttons.c`)](#31-boutons-buttonsc)
   - 3.2 [Encodeur rotatif (`encoder.c`)](#32-encodeur-rotatif-encoderc)
   - 3.3 [Toucher capacitif (`touch.c` / `touch.h`)](#33-toucher-capacitif-touchc--touchh)
   - 3.4 [Buzzer (`buzzer.c`)](#34-buzzer-buzzerc)
4. [Flux de données](#4-flux-de-données)
5. [Flux de processus](#5-flux-de-processus)
   - 5.1 [Flux d'antirebond et de relâchement des boutons](#51-flux-de-rebondissement-et-de-relâchement-du-bouton)
   - 5.2 [Correspondance entre le tactile et les boutons virtuels](#52-mappage-du-tactile-vers-les-boutons-virtuels)
   - 5.3 [Flux de lecture de l'encodeur](#53-flux-de-lecture-du-codeur)
6. [Compatibilité inter-cartes (gardes GPIO_NUM_NC)](#6-compatibilité-inter-cartes-gardes-gpio_num_nc)
7. [Intégration avec la Factory App](#7-intégration-avec-la-factory-app)
8. [Référence de la configuration matérielle](#8-référence-de-configuration-matérielle)

---

## 1. Structure du module

```
boards/esp32s3_8048s070c/Factory/main/
├── buttons.c        # GPIO-based 3-button driver with debounce
├── encoder.c        # Hardware PCNT rotary encoder (quadrature)
├── touch.c          # GT911 I2C capacitive touch (polling, rescaled)
├── touch.h          # touch_point_t type + public API
└── buzzer.c         # Bit-bang square-wave buzzer feedback
```

Ce module est un enfant de [`esp32s3_8048s070c_factory_app`](esp32s3_8048s070c_factory_app.md). Sa sortie alimente exclusivement la boucle principale du menu de restauration documentée dans [`esp32s3_8048s070c_factory_app_main`](esp32s3_8048s070c_factory_app_main.md). Le module analogue sur la carte boîtier de commande PiBot est [`pibot_pendant_v1_0_factory_app_input`](pibot_pendant_v1_0_factory_app_input.md) — le code des pilotes est architecturalement identique; seules les affectations de broches de `hw_config.h` diffèrent.

---

## 2. Aperçu de l'architecture

```mermaid
graph TD
    subgraph INPUT["esp32s3_8048s070c_factory_app_input"]
        BTN["buttons.c<br/>Interrogation GPIO + anti-rebond<br/>(BTN_1 / BTN_2 / BTN_3)"]
        ENC["encoder.c<br/>Décodeur quadrature PCNT<br/>(clics CW / CCW)"]
        TCH["touch.c<br/>Interrogation GT911 I2C<br/>+ remise à l'échelle des coordonnées"]
        BUZ["buzzer.c<br/>Bip bit-bang<br/>2700 Hz / 40 ms"]
    end

    subgraph HW_DRIVERS["Pilotes des périphériques matériels"]
        GT911["composant touch_gt911<br/>hardware/common/drivers/touch_gt911"]
        I2C["composant bus_i2c<br/>hardware/common/drivers/bus_i2c"]
        PCNT["Pilote PCNT ESP-IDF<br/>driver/pulse_cnt.h"]
        GPIO["Pilote GPIO ESP-IDF<br/>driver/gpio.h"]
    end

    subgraph MAIN["esp32s3_8048s070c_factory_app_main"]
        LOOP["Boucle app_main()<br/>Cycle d'interrogation de 100 ms"]
        DISPATCH["dispatch_button()<br/>menu_move() / execute()"]
        HITTEST["touch_hint_hit_test()<br/>zone vers button_id_t"]
    end

    subgraph DISPLAY["esp32s3_8048s070c_factory_app_display"]
        HINTS["draw_button_hints()<br/>draw_button_hint_pressed()"]
    end

    TCH --> GT911
    TCH --> I2C
    ENC --> PCNT
    BTN --> GPIO
    BUZ --> GPIO

    BTN -->|"button_id_t"| LOOP
    ENC -->|"int clics"| LOOP
    TCH -->|"touch_point_t"| LOOP
    LOOP --> HITTEST
    HITTEST -->|"button_id_t"| DISPATCH
    DISPATCH -->|"retour visuel"| HINTS
    DISPATCH -->|"retour sonore"| BUZ
```

---

## 3. Référence des composants

### 3.1 Boutons (`buttons.c`)

Un pilote d'entrée GPIO léger pour jusqu'à trois boutons physiques. Tous les boutons sont actifs à l'état BAS avec pull-up interne activé.

#### API

| Fonction | Signature | Description |
|---|---|---|
| `buttons_init` | `void buttons_init(void)` | Configure les broches GPIO en entrées avec pull-up. Sans effet si toutes les broches sont `GPIO_NUM_NC`. |
| `button_is_pressed` | `bool button_is_pressed(button_id_t btn)` | Vérification instantanée du niveau, non bloquante. Retourne `true` lorsque le GPIO lit l'état BAS. |
| `button_wait_press` | `button_id_t button_wait_press(uint32_t timeout_ms)` | Polling bloquant : attend un cycle appui + relâchement avec antirebond. Retourne `BTN_NONE` si le délai est dépassé. Passez `0` pour une attente infinie. |
| `pin_bit` *(interne)* | `static uint64_t pin_bit(gpio_num_t pin)` | Auxiliaire de masque de bits sûr — retourne `0` pour `GPIO_NUM_NC`, ce qui évite un comportement de décalage indéfini sur des numéros de broche négatifs. |

#### Identifiants des boutons

```c
typedef enum { BTN_NONE = -1, BTN_1 = 0, BTN_2 = 1, BTN_3 = 2 } button_id_t;
```

| Bouton | Action dans le menu de restauration |
|---|---|
| `BTN_1` | Naviguer **vers le haut** (`menu_move(-1)`) |
| `BTN_2` | Naviguer **vers le bas** (`menu_move(+1)`) |
| `BTN_3` | **Exécuter** l'élément sélectionné |

#### Constantes de temporisation

| Constante | Valeur | Rôle |
|---|---|---|
| `DEBOUNCE_MS` | 50 ms | Appliquée deux fois : lors de la détection de l'appui puis après le relâchement |
| `poll_ms` | 20 ms | Intervalle de balayage dans `button_wait_press` |

#### Configuration GPIO

```c
gpio_config_t io_conf = {
    .pin_bit_mask = /* union of valid pin bits */,
    .mode         = GPIO_MODE_INPUT,
    .pull_up_en   = GPIO_PULLUP_ENABLE,
    .pull_down_en = GPIO_PULLDOWN_DISABLE,
    .intr_type    = GPIO_INTR_DISABLE,   // polling, no ISR
};
```

---

### 3.2 Encodeur rotatif (`encoder.c`)

Utilise le périphérique matériel **PCNT** (Pulse Counter, compteur d'impulsions) de l'ESP32-S3 pour un décodage quadrature insensible au bruit. Aucune file FreeRTOS ni aucun rappel d'ISR n'est utilisé — le compteur est interrogé depuis la boucle principale.

#### API

| Fonction | Signature | Description |
|---|---|---|
| `encoder_init` | `esp_err_t encoder_init(void)` | Configure l'unité PCNT, deux canaux quadrature, le filtre anti-glitch et les pull-up. Sans effet si les broches sont `GPIO_NUM_NC`. |
| `encoder_read` | `int encoder_read(void)` | Retourne les clics accumulés depuis le dernier appel. Positif = sens horaire, négatif = sens anti-horaire, 0 = aucun mouvement. Remet le compteur à zéro après la lecture. |

#### Configuration PCNT

| Paramètre | Valeur | Remarques |
|---|---|---|
| Limite haute | +1000 | Empêche le débordement entre deux polls de 100 ms |
| Limite basse | −1000 | Symétrique |
| Filtre anti-glitch | 1000 ns | Correspond au réglage de `board_init.c` du firmware principal |
| Impulsions par crant | 4 | Encodeur quadrature standard (4 front(s) par clic physique) |

#### Câblage des canaux quadrature

```
Channel A: edge_gpio = ENCODER_A_PIN,  level_gpio = ENCODER_B_PIN
Channel B: edge_gpio = ENCODER_B_PIN,  level_gpio = ENCODER_A_PIN

Edge actions   (Channel A): DECREASE on rising, INCREASE on falling
Level actions  (Channel A): KEEP on HIGH level, INVERSE on LOW level
Edge actions   (Channel B): INCREASE on rising, DECREASE on falling
Level actions  (Channel B): KEEP on HIGH level, INVERSE on LOW level
```

Cette configuration produit 4 impulsions PCNT par crant physique, d'où `clicks = raw_count / 4`.

#### Utilisation dans la boucle principale

```c
int enc = encoder_read();
if      (enc > 0) menu_move(-1);  // CW  → up
else if (enc < 0) menu_move(+1);  // CCW → down
```

---

### 3.3 Toucher capacitif (`touch.c` / `touch.h`)

Un enveloppement léger au polling par-dessus le composant matériel partagé `touch_gt911` — le même pilote que le firmware principal utilise pour cette carte via `board_init.c`. Aucun accès personnalisé aux registres GT911 n'est implémenté; le composant est réutilisé tel quel.

#### Type public

```c
typedef struct {
    bool    pressed;  // true when screen is touched
    int16_t x;        // pixel X, scaled to [0, SCREEN_WIDTH)
    int16_t y;        // pixel Y, scaled to [0, SCREEN_HEIGHT)
} touch_point_t;
```

Lorsque `pressed == false`, `x` et `y` valent `-1`.

#### API

| Fonction | Signature | Description |
|---|---|---|
| `touch_init` | `void touch_init(void)` | Initialise le bus I2C et configure le contrôleur GT911. |
| `touch_read` | `touch_point_t touch_read(void)` | Non bloquant : lit l'état du GT911 et retourne une coordonnée mise à l'échelle. Retourne `{false, -1, -1}` s'il n'est pas initialisé. |

#### Mise à l'échelle des coordonnées

Le GT911 de ce panneau renvoie des coordonnées brutes internes qui ne correspondent **pas** à la résolution physique 800×480 (mesurée à ~468×253 sur le matériel réel). Le pilote relit les valeurs maximales réelles de la puce et met à l'échelle :

```c
pt.x = (int)data.x * SCREEN_WIDTH  / touch_gt911_get_x_max();
pt.y = (int)data.y * SCREEN_HEIGHT / touch_gt911_get_y_max();
```

C'est identique à ce que fait `board_init.c` du firmware principal.

#### Paramètres d'initialisation du GT911

```c
static const touch_gt911_config_t config = {
    .i2c_addr      = TOUCH_I2C_ADDR_LIST,
    .i2c_port      = TOUCH_I2C_PORT_IDX,
    .i2c_clk_speed = TOUCH_I2C_FREQ_HZ,
    .rst_pin       = TOUCH_RST_PIN,
    .int_pin       = TOUCH_IRQ_PIN,
    .swap_xy       = TOUCH_SWAP_XY_FLAG,
    .invert_x      = TOUCH_MIRROR_X_FLAG,
    .invert_y      = TOUCH_MIRROR_Y_FLAG,
    .x_max         = 0,   // auto-detected from GT911 config registers
    .y_max         = 0,   // auto-detected from GT911 config registers
};
```

Toutes les macros `TOUCH_*` sont définies dans `hw_config.h`. Pour l'interface du composant GT911 partagé, voir [`touch_drivers`](touch_drivers.md).

---

### 3.4 Buzzer (`buzzer.c`)

Un pilote minimal en bit-bang qui génère un bref bip carré comme confirmation audible des appuis sur les boutons tactiles. Il utilise la même technique que `hooks.c` du bootloader personnalisé — aucun périphérique PWM/LEDC n'est nécessaire.

#### API

| Fonction | Signature | Description |
|---|---|---|
| `buzzer_init` | `void buzzer_init(void)` | Configure `BUZZER_PIN` comme sortie GPIO pilotée à l'état BAS. Sans effet si la broche est `GPIO_NUM_NC`. |
| `buzzer_beep_short` | `void buzzer_beep_short(void)` | Émet un unique bip de 40 ms à 2700 Hz en basculant le GPIO. Bloque pendant toute la durée. |
| `pin_bit` *(interne)* | `static uint64_t pin_bit(gpio_num_t pin)` | Auxiliaire de masque de bits sûr identique à celui de `buttons.c`. |

#### Temporisation

| Constante | Valeur | Formule |
|---|---|---|
| `BEEP_FREQ_HZ` | 2700 Hz | Fixe |
| `BEEP_DURATION_MS` | 40 ms | Fixe |
| `half_period_us` | ~185 µs | `1 000 000 / (2 × 2700)` |
| `cycles` | 108 | `2700 × 40 / 1000` |

> **⚠ Appel bloquant :** `buzzer_beep_short()` appelle `esp_rom_delay_us()` dans une boucle serrée et bloque pendant ~40 ms. Il n'est appelé que depuis la tâche principale, après le traitement d'un événement tactile. LVGL n'est pas actif dans la factory app, cela ne soulève donc aucun problème de réactivité de l'interface.

---

## 4. Flux de données

```mermaid
flowchart LR
    subgraph HARDWARE["Matériel physique"]
        PB["Boutons physiques\n(GPIO_NUM_NC sur cette carte)"]
        RE["Encodeur rotatif\n(GPIO_NUM_NC sur cette carte)"]
        TS["Écran tactile GT911\n(actif sur cette carte)"]
        BZ["Buzzer\n(GPIO_NUM_NC sur cette carte)"]
    end

    subgraph DRIVERS["Pilotes d'entrée - ce module"]
        BTN_DRV["button_wait_press(100)\nretourne button_id_t"]
        ENC_DRV["encoder_read()\nretourne un nombre de clics (int)"]
        TCH_DRV["touch_read()\nretourne touch_point_t"]
        BUZ_DRV["buzzer_beep_short()"]
    end

    subgraph MAIN_LOOP["Boucle principale de reprise (app_main)"]
        ENC_CHECK{"enc différent de 0 ?"}
        BTN_CHECK{"btn différent de BTN_NONE ?"}
        TCH_CHECK{"touch.pressed\net non was_pressed ?"}
        HITTEST["touch_hint_hit_test(x, y)"]
        DISPATCH["dispatch_button(btn)"]
        MENU["menu_move() ou\nexecute_selected_action()"]
        FEEDBACK["draw_button_hint_pressed()\nbuzzer_beep_short()"]
    end

PB --> BTN_DRV
    RE --> ENC_DRV
    TS --> TCH_DRV
    BUZ_DRV --> BZ

    BTN_DRV --> BTN_CHECK
    ENC_DRV --> ENC_CHECK
    TCH_DRV --> TCH_CHECK

    ENC_CHECK -->|"oui"| MENU
    BTN_CHECK -->|"oui"| DISPATCH
    TCH_CHECK -->|"oui"| HITTEST
    HITTEST -->|"button_id_t"| FEEDBACK
    FEEDBACK --> BUZ_DRV
    FEEDBACK --> DISPATCH
    DISPATCH --> MENU
```

---

## 5. Flux de processus

### 5.1 Flux de rebondissement et de relâchement du bouton

```mermaid
flowchart TD
    A["button_wait_press(timeout_ms) appelé"] --> B["Interroger les 3 boutons toutes les 20 ms"]
    B --> C{"Un bouton à LOW ?"}
    C -->|Non| D{"Délai expiré ?"}
    D -->|Non| B
    D -->|Oui| E["return BTN_NONE"]
    C -->|"Oui - BTN_n"| F["vTaskDelay 50 ms anti-rebond"]
    F --> G{"BTN_n toujours à LOW ?"}
    G -->|"Non - parasite"| B
    G -->|"Oui - confirmé"| H["Attendre que BTN_n passe à HIGH (relâchement)"]
    H --> I["vTaskDelay 50 ms anti-rebond après relâchement"]
    I --> J["return BTN_n"]
```

Le double rebondissement (appui + relâchement) garantit :
- Le rejet des pics de rebond de contact survenant pendant la course de l'appui.
- L'ID du bouton renvoyé n'est disponible qu'une fois que l'utilisateur a complètement relâché la touche, ce qui empêche des déclenchements répétés sur un seul appui.

---

### 5.2 Mappage du tactile vers les boutons virtuels

Le module d'affichage dessine trois icônes de boutons virtuels (`UP`, `DOWN`, `OK`) en bas de l'écran 800×480, à des centres horizontaux fixes `BTN_HINT_CX1`, `BTN_HINT_CX2`, `BTN_HINT_CX3`. La fonction de test de collision associe une coordonnée de touche brute à l'icône la plus proche en utilisant des limites au point médian plutôt que des tiers égaux, car les icônes sont regroupées autour du centre de l'écran au lieu d'être réparties sur toute la largeur.

```mermaid
flowchart TD
    A["touch_read() renvoie touch_point_t"] --> B{"touch.pressed\net pas touch_was_pressed ?"}
    B -->|Non| C["Mettre à jour touch_was_pressed - continuer la boucle"]
    B -->|Oui| D["touch_hint_hit_test(touch.x, touch.y)"]
    D --> E{"y inférieur à BTN_HINT_BASE_Y ?"}
    E -->|"Oui - au-dessus du pied de page"| F["return BTN_NONE"]
    E -->|"Non - dans la zone du pied de page"| G{"x inférieur à (CX1+CX2)/2 ?"}
    G -->|Oui| H["return BTN_1 (Haut)"]
    G -->|Non| I{"x inférieur à (CX2+CX3)/2 ?"}
    I -->|Oui| J["return BTN_2 (Bas)"]
    I -->|Non| K["return BTN_3 (OK / Exécuter)"]
    H --> L["draw_button_hint_pressed(vbtn)"]
    J --> L
    K --> L
    L --> M["buzzer_beep_short()"]
    M --> N["vTaskDelay 80 ms - maintien visuel"]
    N --> O["draw_button_hints() - restaurer l'état normal"]
    O --> P["dispatch_button(vbtn)"]
```

La détection de front montant (`touch.pressed && !touch_was_pressed`) garantit que seul le premier frame de touche déclenche une action, ce qui empêche une répétition continue lorsqu'un doigt reste posé sur l'écran.

---

### 5.3 Flux de lecture du codeur

```mermaid
flowchart TD
    A["encoder_read() est appelé"] --> B{"s_initialized ?"}
    B -->|Non| C["return 0"]
    B -->|Oui| D["pcnt_unit_get_count() renvoie le comptage brut"]
    D --> E["clicks = raw_count / PULSES_PER_DETENT"]
    E --> F{"clicks différent de 0 ?"}
    F -->|Non| G["return 0"]
    F -->|Oui| H["pcnt_unit_clear_count()"]
    H --> I["return clicks"]
    I --> J{"Boucle principale : clicks > 0 ?"}
    J -->|"Oui - CW"| K["menu_move(-1) - vers le haut"]
    J -->|"Non - CCW (clicks < 0)"| L["menu_move(+1) - vers le bas"]
```

> **Perte du reste :** La remise à zéro du compteur écarte les impulsions qui ne se sont pas encore accumulées en un cran complet. À un intervalle d'interrogation de 100 ms, cela reste négligeable aux vitesses normales d'interaction de l'utilisateur.

---

## 6. Compatibilité inter-cartes (gardes GPIO_NUM_NC)

Chaque pilote de ce module contient une garde explicite contre `GPIO_NUM_NC` (−1). Cela rend le même code source utilisable sur toutes les cartes de la famille BSP, quel que soit le matériel physiquement peuplé.

```mermaid
flowchart LR
    subgraph BOARDS["Variantes de cartes utilisant un code de pilote identique"]
        B1["pibot_pendant_v1_0\nBoutons : oui  Encodeur : oui\nBuzzer : oui  Tactile : oui"]
        B2["esp32s3_8048s070c\nBoutons : non  Encodeur : non\nBuzzer : non  Tactile : oui"]
        B3["Variante future\n(population partielle)"]
    end

    subgraph GUARD["Modèle de garde GPIO_NUM_NC"]
        G1["pin_bit(pin)\nrenvoie 0 pour une broche invalide"]
        G2["buttons_init\npin_mask == 0 → retour anticipé"]
        G3["encoder_init\nGPIO_IS_VALID faux → retour anticipé"]
        G4["buzzer_init\nGPIO_IS_VALID faux → retour anticipé"]
        G5["buzzer_beep_short\nGPIO_IS_VALID faux → retour anticipé"]
    end

    B1 -->|"toutes les broches valides"| G1
    B2 -->|"les broches NC renvoient 0 ou faux"| G1
    B3 --> G1
    G1 --> G2
    G1 --> G3
    G1 --> G4
    G1 --> G5
```

**`pin_bit()` — utilitaire partagé de masque de bits sûr (dupliqué dans `buttons.c` et `buzzer.c`) :**

```c
static uint64_t pin_bit(gpio_num_t pin) {
    return GPIO_IS_VALID_GPIO(pin) ? (1ULL << pin) : 0ULL;
}
```

Cela évite un comportement indéfini dû à un décalage à gauche par un nombre négatif lorsque `pin` vaut `GPIO_NUM_NC` (−1).

---

## 7. Intégration avec la Factory App

Ce module se situe entre le matériel brut et la logique du menu de récupération. Il n'a aucune connaissance de l'état du menu lui-même — il se contente de signaler les événements d'entrée.

```mermaid
graph TB
    subgraph FACTORY_APP["esp32s3_8048s070c_factory_app"]
        subgraph INPUT_MOD["esp32s3_8048s070c_factory_app_input - ce module"]
            BTN2["buttons.c"]
            ENC2["encoder.c"]
            TCH2["touch.c"]
            BUZ2["buzzer.c"]
        end

        subgraph MAIN_MOD["esp32s3_8048s070c_factory_app_main"]
            AM["app_main()"]
            DM["dispatch_button()"]
            MV["menu_move()"]
            EA["execute_selected_action()"]
        end

        subgraph DISP_MOD["esp32s3_8048s070c_factory_app_display"]
            DBH["draw_button_hints()"]
            DBHP["draw_button_hint_pressed()"]
        end

        subgraph STOR_MOD["esp32s3_8048s070c_factory_app_storage"]
            SD["sdcard_mount / sdcard_unmount"]
        end
    end

    AM -->|"séquence d'initialisation"| INPUT_MOD
    BTN2 -->|"button_id_t"| AM
    ENC2 -->|"int clicks"| AM
    TCH2 -->|"touch_point_t"| AM
    AM --> DM
    DM --> MV
    DM --> EA
    EA --> SD
    AM -->|"retour au mode normal"| DBH
    AM -->|"retour d'appui"| DBHP
    AM -->|"retour sonore"| BUZ2
```

**Ordre d'initialisation dans `app_main()` :**

1. `restore_otadata_from_backup()` — gestion des partitions
2. Initialisation de l'affichage (`ek9716_init`, `gfx_init`)
3. `buttons_init()`
4. `encoder_init()`
5. `touch_init()`
6. `buzzer_init()`
7. Construction du menu + `draw_menu()`
8. Entrée dans la boucle d'interrogation principale

**Cycle d'interrogation de la boucle principale (~100 ms) :**

| Étape | Appel | Bloquant ? | Notes |
|---|---|---|---|
| 1 | `encoder_read()` | Non | Vérifié en premier pour garder le codeur réactif |
| 2 | `button_wait_press(100)` | Oui, jusqu'à 100 ms | Cède le CPU via `vTaskDelay` pendant toute la durée |
| 3 | `touch_read()` | Non | Détection de front montant via `touch_was_pressed` |

---

## 8. Référence de configuration matérielle

Toutes les affectations de broches sont définies dans `hw_config.h` (hors de ce module). Le tableau ci-dessous reflète les valeurs effectives pour cette carte :

| Macro | Valeur sur cette carte | Pilote |
|---|---|---|
| `BUTTON_1_PIN` | `GPIO_NUM_NC` | `buttons.c` |
| `BUTTON_2_PIN` | `GPIO_NUM_NC` | `buttons.c` |
| `BUTTON_3_PIN` | `GPIO_NUM_NC` | `buttons.c` |
| `ENCODER_A_PIN` | `GPIO_NUM_NC` | `encoder.c` |
| `ENCODER_B_PIN` | `GPIO_NUM_NC` | `encoder.c` |
| `BUZZER_PIN` | `GPIO_NUM_NC` | `buzzer.c` |
| `TOUCH_I2C_PORT_IDX` | défini par la carte | `touch.c` |
| `TOUCH_I2C_SDA_PIN` | défini par la carte | `touch.c` |
| `TOUCH_I2C_SCL_PIN` | défini par la carte | `touch.c` |
| `TOUCH_I2C_FREQ_HZ` | défini par la carte | `touch.c` |
| `TOUCH_I2C_ADDR_LIST` | défini par la carte | `touch.c` |
| `TOUCH_RST_PIN` | défini par la carte | `touch.c` |
| `TOUCH_IRQ_PIN` | défini par la carte | `touch.c` |
| `SCREEN_WIDTH` | 800 | `touch.c` — cible de mise à l'échelle |
| `SCREEN_HEIGHT` | 480 | `touch.c` — cible de mise à l'échelle |

**Documentation associée :**

- Interfaces partagées des composants GT911 et I2C → [`touch_drivers`](touch_drivers.md), [`bus_drivers`](bus_drivers.md)
- Menu de récupération qui consomme la sortie de ce module → [`esp32s3_8048s070c_factory_app_main`](esp32s3_8048s070c_factory_app_main.md)
- Primitives d'affichage utilisées pour dessiner les superpositions d'indices de boutons → [`esp32s3_8048s070c_factory_app_display`](esp32s3_8048s070c_factory_app_display.md)
- Module de l'application Factory parent → [`esp32s3_8048s070c_factory_app`](esp32s3_8048s070c_factory_app.md)
- Module d'entrée équivalent sur la carte PiBot pendant → [`pibot_pendant_v1_0_factory_app_input`](pibot_pendant_v1_0_factory_app_input.md)
