---
title: "esp32s3_bzm_tft35_gt911_factory_app_input"
---

# esp32s3_bzm_tft35_gt911_factory_app_input

## Introduction

Le module `esp32s3_bzm_tft35_gt911_factory_app_input` est le **sous-système d'entrée** de l'application d'usine/de récupération ESP32-S3 BZM TFT3.5 GT911. Il fournit tous les mécanismes d'interaction avec l'utilisateur utilisés par le menu de récupération de l'application d'usine, qui s'exécute sans LVGL ni quelconque framework GUI.

Le module regroupe quatre sources d'entrée distinctes — boutons-poussoirs physiques, un encodeur rotatif, un écran tactile capacitif (GT911, I2C) et un buzzer pour le retour sonore — derrière une abstraction unifiée `button_id_t`. Tous les pilotes partagent un **modèle de garde `GPIO_NUM_NC`** : lorsqu'une variante de carte omet un périphérique (broche définie comme `GPIO_NUM_NC`), le pilote correspondant devient silencieusement un no-op, ce qui permet à la même arborescence de sources de cibler des cartes avec ou sans commandes physiques.

Ce module est un cousin des sous-modules d'affichage et de stockage au sein de l'application d'usine. Pour l'application d'usine dans son ensemble et son contexte de bootloader, voir [esp32s3_bzm_tft35_gt911_factory_app.md](esp32s3_bzm_tft35_gt911_factory_app.md). Pour le BSP et la couche d'entrée LVGL utilisés par le firmware principal (et non l'application d'usine), voir [esp32s3_bzm_tft35_gt911_bsp.md](esp32s3_bzm_tft35_gt911_bsp.md). Pour les pilotes partagés de périphériques matériels encapsulés par ce module, voir [Hardware_Peripheral_Drivers.md](Hardware_Peripheral_Drivers.md).

---

## Architecture du module

```mermaid
graph TD
    subgraph esp32s3_bzm_tft35_gt911_factory_app_input["esp32s3_bzm_tft35_gt911_factory_app_input"]
        BUTTONS["buttons.c\nPhysical Button Driver"]
        ENCODER["encoder.c\nRotary Encoder Driver"]
        TOUCH["touch.c / touch.h\nGT911 Touch Driver"]
        BUZZER["buzzer.c\nBuzzer Feedback Driver"]
    end

    MAIN["main.c\n(Factory App Main Loop)"]

    BUTTONS --> |"button_id_t"| MAIN
    ENCODER --> |"int (clicks)"| MAIN
    TOUCH   --> |"touch_point_t"| MAIN
    MAIN    --> |"buzzer_beep_short()"| BUZZER

    subgraph SharedHW["Shared Hardware Drivers"]
        GT911["touch_gt911\n(hardware/common/drivers)"]
        I2C["bus_i2c\n(hardware/common/drivers)"]
        PCNT["ESP-IDF PCNT\n(pulse_cnt driver)"]
        GPIO["ESP-IDF GPIO\n(gpio driver)"]
    end

    TOUCH   --> I2C
    TOUCH   --> GT911
    ENCODER --> PCNT
    BUTTONS --> GPIO
    BUZZER  --> GPIO
```

---

## Détail des composants

### 1. Pilote de boutons (`buttons.c`)

Gère trois boutons-poussoirs physiques (BTN_1, BTN_2, BTN_3) configurés en entrées GPIO actives à l'état bas (active-LOW) avec résistances de pull-up internes. Fournit à la fois un sondage non bloquant et une attente bloquante d'appui avec un timeout configurable.

**Choix de conception clés :**
- Le rebond (debounce) est de 50 ms, appliqué via `vTaskDelay` après la détection initiale du front.
- `button_wait_press()` sonde par intervalles de 20 ms et attend le relâchement avant de retourner, ce qui empêche les événements de répétition parasites.
- `pin_bit()` est une fonction utilitaire qui appelle `GPIO_IS_VALID_GPIO()` à l'exécution pour construire le masque de broches en toute sécurité — nécessaire car `GPIO_NUM_NC` est négatif et provoquerait une erreur de décalage à la compilation s'il était utilisé comme littéral.

| Symbole | Rôle |
|---|---|
| `buttons_init()` | Configure les broches GPIO en INPUT avec pull-up ; no-op si toutes les broches sont `GPIO_NUM_NC` |
| `button_is_pressed(btn)` | Retourne `true` si la GPIO du bouton indiqué lit LOW (active-LOW) |
| `button_wait_press(timeout_ms)` | Sondage bloquant ; retourne `button_id_t` ou `BTN_NONE` en cas de timeout |
| `pin_bit(pin)` | Utilitaire interne ; retourne `1ULL << pin` ou `0` pour les broches invalides |

```c
// Active-LOW detection: pressed = level 0
return gpio_get_level(btn_pins[btn]) == 0;
```

---

### 2. Pilote d'encodeur rotatif (`encoder.c`)

Met en œuvre le décodage quadraturaire à l'aide du périphérique matériel **PCNT (Pulse Counter)** de l'ESP32-S3. Deux canaux (A et B) sont configurés pour compter les fronts montants et descendants sur les deux phases, ce qui permet une détection précise de la direction sans interruptions logicielles.

**Choix de conception clés :**
- Les limites du compteur PCNT sont fixées à ±1000 pour éviter tout débordement au cours d'un seul intervalle de sondage.
- Un filtre anti-glitch de 1000 ns est appliqué (identique au réglage du BSP du firmware principal).
- `encoder_read()` convertit les comptages bruts du PCNT en « clics de crant » à l'aide de `PULSES_PER_DETENT = 4`, remet le compteur à zéro après la lecture et retourne un entier signé (positif = CW, négatif = CCW).
- Le pilote est entièrement sondé — aucune file FreeRTOS ni aucun callback d'ISR.

| Symbole | Rôle |
|---|---|
| `encoder_init()` | Crée l'unité PCNT et deux canaux ; no-op si les broches de l'encodeur sont `GPIO_NUM_NC` |
| `encoder_read()` | Retourne le nombre de clics signé accumulé depuis le dernier appel ; toujours `0` s'il n'est pas initialisé |

```c
// Quadrature: edge on A, level on B (and vice versa for channel B)
pcnt_channel_set_edge_action(chan_a,
    PCNT_CHANNEL_EDGE_ACTION_DECREASE, PCNT_CHANNEL_EDGE_ACTION_INCREASE);
pcnt_channel_set_level_action(chan_a,
    PCNT_CHANNEL_LEVEL_ACTION_KEEP, PCNT_CHANNEL_LEVEL_ACTION_INVERSE);
```

---

### 3. Pilote tactile (`touch.c` / `touch.h`)

Une fine couche de sondage au-dessus du pilote matériel partagé `touch_gt911` (provenant de `hardware/common/drivers/touch_gt911`). Le GT911 est un contrôleur tactile capacitif connecté en I2C ; il calibre internement les coordonnées à la résolution native du panneau à l'aide d'indicateurs d'échange/inversion stockés dans sa propre configuration, de sorte qu'aucun redimensionnement supplémentaire n'est nécessaire dans cette couche d'application d'usine.

**Choix de conception clés :**
- Réutilise exactement le même composant `touch_gt911` que le BSP du firmware principal, ce qui réduit la charge de maintenance.
- Le pilote partagé `bus_i2c` prend en charge l'initialisation du bus I2C.
- Les indicateurs de transformation des coordonnées (`swap_xy`, `invert_x`, `invert_y`) proviennent des macros de `hw_config.h`, ce qui garde ce fichier indépendant de la carte.
- Retourne `pressed=false, x=-1, y=-1` lorsqu'il n'est pas initialisé ou qu'aucun contact n'est détecté.

| Symbole | Rôle |
|---|---|
| `touch_point_t` | Structure : `bool pressed`, `int16_t x`, `int16_t y` |
| `touch_init()` | Initialise le bus I2C et le GT911 ; dégradation silencieuse en cas d'échec |
| `touch_read()` | Sonde le GT911 et retourne un `touch_point_t` ; non bloquant |

```c
typedef struct {
    bool    pressed;
    int16_t x;
    int16_t y;
} touch_point_t;
```

---

### 4. Pilote de buzzer (`buzzer.c`)

Fournit un retour sonore court en générant par bit-banging une onde carrée sur la broche GPIO du buzzer. Aucun périphérique LEDC ni PWM n'est utilisé — le pilote se contente de basculer la GPIO dans une boucle serrée à l'aide de `esp_rom_delay_us()`.

**Choix de conception clés :**
- Fréquence : 2700 Hz, durée : 40 ms (108 cycles).
- La même technique de bit-bang est utilisée dans le `hooks.c` du bootloader personnalisé, par cohérence.
- `buzzer_beep_short()` est un appel bloquant pendant sa durée d'environ 40 ms ; cela est acceptable dans la boucle principale de l'application d'usine puisqu'il n'est déclenché que par une entrée explicite de l'utilisateur.
- `pin_bit()` est défini localement (même modèle que `buttons.c`) pour la garde de validation du masque de broches.

| Symbole | Rôle |
|---|---|
| `buzzer_init()` | Configure la GPIO du buzzer en OUTPUT, à l'état LOW ; no-op si `BUZZER_PIN = GPIO_NUM_NC` |
| `buzzer_beep_short()` | Émet une onde carrée de 40 ms / 2700 Hz ; no-op si la broche est invalide |
| `pin_bit(pin)` | Utilitaire interne pour la construction sûre du masque GPIO |

---

## Flux de données

```mermaid
flowchart LR
    subgraph Hardware
        HW_BTN["Physical Buttons\n(GPIO, Active-LOW)"]
        HW_ENC["Rotary Encoder\n(PCNT, Quadrature)"]
        HW_TCH["GT911 Touch IC\n(I2C)"]
        HW_BUZ["Buzzer\n(GPIO, Bit-bang)"]
    end

    subgraph Input_Module["Factory App Input Module"]
        BUTTONS["buttons.c"]
        ENCODER["encoder.c"]
        TOUCH["touch.c"]
        BUZZER["buzzer.c"]
    end

    subgraph Main_Loop["main.c - Recovery Menu Loop"]
        DISPATCH["dispatch_button()\nbtn_id → menu action"]
        HIT_TEST["touch_hint_hit_test()\n(x,y) → btn_id"]
        MENU_MOVE["menu_move()\nscroll menu"]
    end

    HW_BTN --> |"gpio_get_level()"| BUTTONS
    HW_ENC --> |"pcnt_unit_get_count()"| ENCODER
    HW_TCH --> |"touch_gt911_read()"| TOUCH
    BUTTONS --> |"button_id_t"| DISPATCH
    ENCODER --> |"±clicks"| MENU_MOVE
    TOUCH   --> |"touch_point_t"| HIT_TEST
    HIT_TEST --> |"button_id_t"| DISPATCH
    DISPATCH --> |"menu action"| MENU_MOVE
    DISPATCH --> |"execute_selected_action()"| MENU_MOVE
    DISPATCH -.-> |"buzzer_beep_short()"| BUZZER
    BUZZER  --> |"GPIO toggle"| HW_BUZ
```

---

## Abstraction unifiée `button_id_t`

Les trois mécanismes d'entrée physiques (boutons, encodeur, tactile) sont normalisés dans la même énumération `button_id_t` avant d'atteindre `dispatch_button()` :

```mermaid
graph LR
    subgraph Sources
        B1["BTN_1 pin\n(Physical)"]
        B2["BTN_2 pin\n(Physical)"]
        B3["BTN_3 pin\n(Physical)"]
        ENC_CW["Encoder CW"]
        ENC_CCW["Encoder CCW"]
        TCH_LEFT["Touch: left zone"]
        TCH_MID["Touch: middle zone"]
        TCH_RIGHT["Touch: right zone"]
    end

    subgraph Abstraction["button_id_t"]
        ID1["BTN_1 → Menu Up"]
        ID2["BTN_2 → Menu Down"]
        ID3["BTN_3 → Confirm/Select"]
        NONE["BTN_NONE → No-op"]
    end

    B1        --> ID1
    ENC_CW    --> ID1
    TCH_LEFT  --> ID1
    B2        --> ID2
    ENC_CCW   --> ID2
    TCH_MID   --> ID2
    B3        --> ID3
    TCH_RIGHT --> ID3
```

La fonction `touch_hint_hit_test()` divise la partie inférieure de l'écran en trois colonnes de largeur égale, chacune correspondant à un bouton virtuel :

```c
// Columns: screen width / 3 each
if      (x < col_w)     // → BTN_1 (Up)
else if (x < 2 * col_w) // → BTN_2 (Down)
else                    // → BTN_3 (Select/OK)
```

---

## Séquence d'initialisation

```mermaid
sequenceDiagram
    participant AppMain as app_main()
    participant BTN as buttons.c
    participant ENC as encoder.c
    participant TCH as touch.c
    participant BUZ as buzzer.c
    participant I2C as bus_i2c
    participant GT911 as touch_gt911 driver
    participant PCNT as ESP-IDF PCNT
    participant GPIO as ESP-IDF GPIO

    AppMain->>BTN: buttons_init()
    BTN->>GPIO: gpio_config(btn_mask, INPUT, PULLUP)
    Note over BTN: Skip entirely if all pins = GPIO_NUM_NC

    AppMain->>ENC: encoder_init()
    ENC->>PCNT: pcnt_new_unit(±1000 limits)
    ENC->>PCNT: pcnt_unit_set_glitch_filter(1000 ns)
    ENC->>PCNT: pcnt_new_channel(chan_a: edge=A, level=B)
    ENC->>PCNT: pcnt_new_channel(chan_b: edge=B, level=A)
    ENC->>PCNT: set_edge_action / set_level_action (quadrature decode)
    ENC->>GPIO: gpio_set_pull_mode(A, B → PULLUP_ONLY)
    ENC->>PCNT: pcnt_unit_enable / clear / start
    Note over ENC: Skip entirely if pins = GPIO_NUM_NC

    AppMain->>TCH: touch_init()
    TCH->>I2C: bus_i2c_init(port, SDA, SCL, freq)
    TCH->>GT911: touch_gt911_configure(config)
    Note over TCH: Silently returns on I2C or GT911 failure

    AppMain->>BUZ: buzzer_init()
    BUZ->>GPIO: gpio_config(BUZZER_PIN, OUTPUT)
    BUZ->>GPIO: gpio_set_level(BUZZER_PIN, 0)
    Note over BUZ: Skip entirely if BUZZER_PIN = GPIO_NUM_NC
```

---

## Flux de sondage de la boucle principale

```mermaid
flowchart TD
    START([Main Loop Iteration])
    SNAP{Snapshot\nenabled?}
    SNAP_CHK["snapshot_check()"]
    ENC_READ["encoder_read()"]
    ENC_ACT{clicks != 0?}
    MENU_UP["menu_move(-1) - Up"]
    MENU_DOWN["menu_move(+1) - Down"]
    BTN_WAIT["button_wait_press(100 ms)"]
    DISPATCH["dispatch_button(btn_id)"]
    TCH_READ["touch_read()"]
    TCH_NEW{pressed AND\nnot prev?}
    HIT_TEST["touch_hint_hit_test(x, y)"]
    VBTN{vbtn !=\nBTN_NONE?}
    FEEDBACK["draw_button_hint_pressed(vbtn)\nbuzzer_beep_short()\nvTaskDelay(80 ms)\ndraw_button_hints()"]
    DISPATCH2["dispatch_button(vbtn)"]
    UPDATE_PREV["touch_was_pressed = touch.pressed"]

    START --> SNAP
    SNAP -- yes --> SNAP_CHK --> ENC_READ
    SNAP -- no  --> ENC_READ
    ENC_READ --> ENC_ACT
    ENC_ACT -- CW / positive --> MENU_UP --> BTN_WAIT
    ENC_ACT -- CCW / negative --> MENU_DOWN --> BTN_WAIT
    ENC_ACT -- zero --> BTN_WAIT
    BTN_WAIT --> DISPATCH --> TCH_READ
    TCH_READ --> TCH_NEW
    TCH_NEW -- yes --> HIT_TEST --> VBTN
    VBTN -- yes --> FEEDBACK --> DISPATCH2 --> UPDATE_PREV
    VBTN -- no  --> UPDATE_PREV
    TCH_NEW -- no --> UPDATE_PREV
    UPDATE_PREV --> START
```

---

## Schéma de garde GPIO

Les quatre pilotes partagent une même formule de sécurité pour gérer les cartes sur lesquelles un périphérique n'est pas peuplé. Lorsqu'une broche est définie à `GPIO_NUM_NC` (−1) dans `hw_config.h`, la garde empêche un masque GPIO invalide d'être transmis aux pilotes ESP-IDF.

```c
// Safe pin-to-bitmask conversion (avoids negative shift count at compile time)
static uint64_t pin_bit(gpio_num_t pin) {
    return GPIO_IS_VALID_GPIO(pin) ? (1ULL << pin) : 0ULL;
}

// Usage in buttons_init():
uint64_t pin_mask = pin_bit(BUTTON_1_PIN) | pin_bit(BUTTON_2_PIN) | pin_bit(BUTTON_3_PIN);
if (pin_mask == 0) { return; }  // no buttons on this board — skip entirely
```

Ce schéma garantit que le `app_main()` de l'application d'usine peut appeler les quatre fonctions `*_init()` sans condition, chaque pilote se mettant alors en veille de lui-même lorsque son matériel est absent.

---

## Dépendances

```mermaid
graph TD
    subgraph ThisModule["esp32s3_bzm_tft35_gt911_factory_app_input"]
        BUTTONS["buttons.c"]
        ENCODER["encoder.c"]
        TOUCH["touch.c / touch.h"]
        BUZZER["buzzer.c"]
    end

    subgraph BoardConfig["Board Configuration"]
        HWCFG["hw_config.h\nPin assignments, I2C params,\ntouch orientation flags"]
    end

    subgraph SharedDrivers["hardware/common/drivers"]
        GT911_DRV["touch_gt911\nGT911 I2C driver"]
        I2C_DRV["bus_i2c\nI2C bus abstraction"]
    end

    subgraph ESPIDF["ESP-IDF"]
        PCNT_DRV["pulse_cnt\nPCNT hardware counter"]
        GPIO_DRV["driver/gpio\nGPIO driver"]
        ROM["esp_rom_sys\nesp_rom_delay_us"]
        RTOS["FreeRTOS\nvTaskDelay"]
    end

    subgraph SiblingModules["Sibling Factory App Modules"]
        MAIN_MOD["esp32s3_bzm_tft35_gt911\n_factory_app_main"]
        DISP_MOD["esp32s3_bzm_tft35_gt911\n_factory_app_display"]
        STOR_MOD["esp32s3_bzm_tft35_gt911\n_factory_app_storage"]
    end

    HWCFG --> BUTTONS
    HWCFG --> ENCODER
    HWCFG --> TOUCH
    HWCFG --> BUZZER

    BUTTONS --> GPIO_DRV
    BUTTONS --> RTOS
    ENCODER --> PCNT_DRV
    ENCODER --> GPIO_DRV
    TOUCH   --> GT911_DRV
    TOUCH   --> I2C_DRV
    BUZZER  --> GPIO_DRV
    BUZZER  --> ROM

    MAIN_MOD --> BUTTONS
    MAIN_MOD --> ENCODER
    MAIN_MOD --> TOUCH
    MAIN_MOD --> BUZZER
    MAIN_MOD --> DISP_MOD
    MAIN_MOD --> STOR_MOD
```

---

## Référence de l'API des composants

### buttons.c

| Fonction | Signature | Description |
|---|---|---|
| `buttons_init` | `void buttons_init(void)` | Configure les GPIO des boutons en INPUT avec pull-ups. Sans effet si toutes les broches sont `GPIO_NUM_NC`. |
| `button_is_pressed` | `bool button_is_pressed(button_id_t btn)` | Retourne `true` si le GPIO du bouton lit LOW (logique active-LOW). |
| `button_wait_press` | `button_id_t button_wait_press(uint32_t timeout_ms)` | Interroge les boutons avec rebond. Retourne le `button_id_t` pressé, ou `BTN_NONE` en cas de timeout. Passez `0` pour une attente infinie. |

**Constantes:**
- `DEBOUNCE_MS = 50` — Fenêtre de rebond après appui, en millisecondes
- `BTN_1`, `BTN_2`, `BTN_3` — Identifiants de boutons valides (associés à `BUTTON_1_PIN`, `BUTTON_2_PIN`, `BUTTON_3_PIN` dans `hw_config.h`)
- `BTN_NONE` — Valeur sentinelle retournée en cas de timeout ou d'absence d'appui

---

### encoder.c

| Fonction | Signature | Description |
|---|---|---|
| `encoder_init` | `esp_err_t encoder_init(void)` | Crée l'unité PCNT et les canaux pour le décodage en quadrature. Sans effet (retourne `ESP_OK`) si les broches sont `GPIO_NUM_NC`. |
| `encoder_read` | `int encoder_read(void)` | Retourne le nombre de clics signé depuis le dernier appel (positif = CW, négatif = CCW). Remet le compteur PCNT à zéro après la lecture. Retourne `0` s'il n'est pas initialisé. |

**Constantes:**
- `PULSES_PER_DETENT = 4` — Impulsions de quadrature par clic de crantage mécanique

---

### touch.c / touch.h

| Symbole | Type | Description |
|---|---|---|
| `touch_point_t` | `struct` | `bool pressed`, `int16_t x`, `int16_t y` — état tactile courant |
| `touch_init` | `void touch_init(void)` | Initialise le bus I2C et le contrôleur GT911. Retourne silencieusement en cas d'échec (dégradation gracieuse). |
| `touch_read` | `touch_point_t touch_read(void)` | Retourne l'état tactile courant. Non bloquant. Retourne `{false, -1, -1}` s'il n'est pas initialisé ou si l'écran n'est pas touché. |

---

### buzzer.c

| Fonction | Signature | Description |
|---|---|---|
| `buzzer_init` | `void buzzer_init(void)` | Configure le GPIO du buzzer en OUTPUT, niveau LOW. Sans effet si `BUZZER_PIN = GPIO_NUM_NC`. |
| `buzzer_beep_short` | `void buzzer_beep_short(void)` | Bloquant : émet une onde carrée de 40 ms à 2700 Hz par bit-bang. Sans effet si la broche est invalide. |

**Constantes:**
- `BEEP_FREQ_HZ = 2700` — Fréquence de l'onde carrée du buzzer
- `BEEP_DURATION_MS = 40` — Durée du bip, en millisecondes

---

## Relation avec les autres variantes de carte

La structure de ce module est cohérente (avec de légères différences de périphériques) sur toutes les cartes d'application d'usine du dépôt BSP :

| Carte | Contrôleur tactile | Encodeur | Boutons | Buzzer |
|---|---|---|---|---|
| **esp32s3_bzm_tft35_gt911** | GT911 (I2C, capacitif) | Quadrature PCNT | 3× GPIO + garde `pin_bit` | GPIO bit-bang |
| pibot_pendant_v1_0 | Résistif (personnalisé) | Quadrature PCNT | 3× GPIO (sans garde `pin_bit`) | GPIO bit-bang |
| esp32s3_8048s070c | GT911 (I2C, capacitif) | Quadrature PCNT | 3× GPIO + garde `pin_bit` | GPIO bit-bang |
| esp32_3248s035r | XPT2046 (SPI, résistif) | Quadrature PCNT | 3× GPIO + garde `pin_bit` | GPIO bit-bang |
| esp32_3248s035c | FT5x06 (I2C, capacitif) | Quadrature PCNT | 3× GPIO + garde `pin_bit` | GPIO bit-bang |

L'élément distinctif de la carte `bzm_tft35_gt911` est le **contrôleur tactile capacitif GT911** encapsulé par `touch.c`, qui délègue au même composant `hardware/common/drivers/touch_gt911` utilisé par le BSP du firmware principal. Cela fait de `touch.c` une couche d'adaptation sans surcoût : aucun remapping de coordonnées n'est nécessaire, car le pilote GT911 gère en interne toutes les transformations d'orientation.

Pour le module d'entrée équivalent sur la carte de référence pibot pendant, voir [pibot_pendant_v1_0_factory_app_input.md](pibot_pendant_v1_0_factory_app_input.md).

---

## Documentation associée

- [esp32s3_bzm_tft35_gt911_factory_app.md](esp32s3_bzm_tft35_gt911_factory_app.md) — Application d'usine parente (bootloader, main, tous les sous-modules)
- [esp32s3_bzm_tft35_gt911_factory_app_main.md](esp32s3_bzm_tft35_gt911_factory_app_main.md) — Logique du menu de récupération principal et gestionnaires d'actions
- [esp32s3_bzm_tft35_gt911_factory_app_display.md](esp32s3_bzm_tft35_gt911_factory_app_display.md) — Sous-système d'affichage (ST7796 SPI, couche gfx)
- [esp32s3_bzm_tft35_gt911_factory_app_storage.md](esp32s3_bzm_tft35_gt911_factory_app_storage.md) — Sous-système de montage/démontage de la carte SD
- [esp32s3_bzm_tft35_gt911_bsp.md](esp32s3_bzm_tft35_gt911_bsp.md) — BSP du firmware principal (LVGL, chemin tactile de production via `touch_read_cb`)
- [Hardware_Peripheral_Drivers.md](Hardware_Peripheral_Drivers.md) — Pilotes matériels partagés : `touch_gt911`, `bus_i2c`, `phy_encoder`, `phy_buttons`, `buzzer`
- [pibot_pendant_v1_0_factory_app_input.md](pibot_pendant_v1_0_factory_app_input.md) — Module d'entrée équivalent pour la carte de référence pibot pendant
