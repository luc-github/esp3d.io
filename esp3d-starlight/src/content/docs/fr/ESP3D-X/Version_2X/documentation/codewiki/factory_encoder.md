---
title: "factory_encoder"
---

# factory_encoder

## Aperçu

`factory_encoder` est le pilote d'encodeur rotatif utilisé exclusivement au sein de l'application d'usine. Il fournit une implémentation minimale, sans interruption, du décodage quadrature grâce au périphérique ESP-IDF **PCNT** (Pulse Counter).

Le pilote expose exactement deux fonctions — `encoder_init()` et `encoder_read()` — et est interrogé directement depuis la boucle principale de l'application d'usine. Il n'y a ni ISR, ni files d'attente FreeRTOS, ni callbacks ; la conception est volontairement maintenue aussi simple que possible pour le contexte de l'usine, où un intervalle d'interrogation d'environ 100 ms est totalement suffisant.

La même implémentation est partagée mot pour mot sur toutes les cartes prises en charge. Une garde de compilation (`GPIO_IS_VALID_GPIO`) permet au même binaire de fonctionner sur les cartes qui n'ont pas d'encodeur physique : `encoder_init()` renvoie alors immédiatement `ESP_OK` et `encoder_read()` renvoie toujours 0.

---

## Position dans le système

`factory_encoder` se trouve dans la couche [Factory Application & Bootloader](factory_app.md). C'est un pilote d'entrée matériel au même niveau que [factory_buttons](factory_buttons.md) et [factory_touch](factory_touch.md). Les trois sont utilisés par `factory_input_dispatch` dans `main.c` pour produire des événements de navigation unifiés destinés au système de menus.

```mermaid
graph TD
    FA["factory_app<br/>(main.c)"]
    FID["factory_input_dispatch<br/>(dispatch_button / touch_hint_hit_test)"]
    FMS["factory_menu_system<br/>(menu_move / menu_select)"]
    FE["factory_encoder<br/>encoder_init / encoder_read"]
    FB["factory_buttons<br/>button_is_pressed / button_wait_press"]
    FT["factory_touch<br/>touch_init / touch_read"]

    FA --> FID
    FID --> FMS
    FE -->|clics| FID
    FB -->|pressé| FID
    FT -->|x,y| FID
```

At the hardware level, the factory encoder driver is a simplified counterpart to the production [bsp_physical_inputs](bsp_physical_inputs.md) `phy_encoder` driver. The production driver adds callback support (`encoder_pcnt_on_reach`) and cumulative step tracking (`phy_encoder_get_total_steps`); the factory driver omits these features to keep the factory binary small and straightforward.

---

## Supported Boards

The `factory_encoder` module is instantiated for the following boards (one `encoder.c` per board directory). All files carry an identical implementation; only the pin constants in `hw_config.h` differ.

| Board | Source file |
|---|---|
| esp32_3248s035c | `boards/esp32_3248s035c/Factory/main/encoder.c` |
| esp32_3248s035r | `boards/esp32_3248s035r/Factory/main/encoder.c` |
| esp32s3_4827s043c | `boards/esp32s3_4827s043c/Factory/main/encoder.c` |
| esp32s3_8048_touch_lcd_7 | `boards/esp32s3_8048_touch_lcd_7/Factory/main/encoder.c` |
| esp32s3_8048s043c | `boards/esp32s3_8048s043c/Factory/main/encoder.c` |
| esp32s3_8048s050c | `boards/esp32s3_8048s050c/Factory/main/encoder.c` |

Board-specific pin assignments are injected via `hw_config.h` (`ENCODER_A_PIN`, `ENCODER_B_PIN`). Boards without a physical encoder define those constants as `GPIO_NUM_NC`.

---

## Architecture

### Static State

```c
static pcnt_unit_handle_t s_pcnt_unit = NULL;  // PCNT unit handle
static bool s_initialized = false;              // guard for encoder_read()
```

Tous les états sont statiques au fichier et locaux au module. Il n'y a aucune structure de données partagée et aucun surcoût de synchronisation — ce qui convient à une application d'usine mono-thread.

### Configuration du PCNT

Le pilote configure une unité PCNT avec deux canaux afin d'effectuer un décodage quadrature standard :

```mermaid
flowchart LR
    subgraph Encoder_Hardware["Encodeur matériel"]
        A["Signal A<br/>(ENCODER_A_PIN)"]
        B["Signal B<br/>(ENCODER_B_PIN)"]
    end

    subgraph PCNT_Unit["Unité PCNT  (limites ±1000)"]
        CHA["Canal A<br/>edge=A_PIN, level=B_PIN"]
        CHB["Canal B<br/>edge=B_PIN, level=A_PIN"]
        CTR["Registre du compteur"]
    end

    A -->|signal de front| CHA
    B -->|signal de niveau| CHA
    B -->|signal de front| CHB
    A -->|signal de niveau| CHB
    CHA -->|±1| CTR
    CHB -->|±1| CTR
```

**Channel A edge actions:**
- Positive edge on A → DECREASE (CW motion)
- Negative edge on A → INCREASE

**Channel A level actions:**
- B high → KEEP current action
- B low  → INVERSE current action

**Channel B edge actions:**
- Positive edge on B → INCREASE
- Negative edge on B → DECREASE

**Channel B level actions:**
- A high → KEEP current action
- A low  → INVERSE current action

This produces the standard quadrature decode table: four counter transitions per full mechanical cycle, one per edge on either signal. Combined with `PULSES_PER_DETENT = 4`, the resulting integer division yields exactly one click per mechanical detent for a standard 4-pulse-per-cycle encoder.

### Glitch Filter

A 1000 ns hardware glitch filter is applied on the PCNT unit:

```c
pcnt_glitch_filter_config_t filt = { .max_glitch_ns = 1000 };
pcnt_unit_set_glitch_filter(s_pcnt_unit, &filt);
```

Cette valeur est volontairement identique au réglage utilisé par le pilote de production `phy_encoder`, afin de garantir un comportement de rebond cohérent sur l'ensemble du cycle de vie du firmware.

---

## API

### `encoder_init()`

```c
esp_err_t encoder_init(void);
```

**Responsabilité** : configurer l'unité PCNT, appliquer le filtre anti-glitch, configurer les actions de décodage quadrature sur les deux canaux, activer les pull-ups internes et démarrer le compteur.

**Flux** :

```mermaid
flowchart TD
    START([encoder_init appelé]) --> CHK{"GPIO_IS_VALID_GPIO\nA_PIN AND B_PIN?"}
    CHK -- Non --> SKIP["Log : aucun encodeur sur cette carte\nreturn ESP_OK\ns_initialized reste false"]
    CHK -- Oui --> UNIT["pcnt_new_unit\n(limites ±1000)"]
    UNIT --> FILT["pcnt_unit_set_glitch_filter\n(1000 ns)"]
    FILT --> CHA["pcnt_new_channel A\nedge=A_PIN, level=B_PIN"]
    CHA --> CHB["pcnt_new_channel B\nedge=B_PIN, level=A_PIN"]
    CHB --> EDGE["Définir les actions de front et de niveau\n(table de décodage quadrature)"]
    EDGE --> PULL["gpio_set_pull_mode\nPULLUP_ONLY sur A et B"]
    PULL --> EN["pcnt_unit_enable\npcnt_unit_clear_count\npcnt_unit_start"]
    EN --> DONE["s_initialized = true\nreturn ESP_OK"]
```

**Notes**:
- All ESP-IDF calls use `ESP_ERROR_CHECK` — any hardware failure aborts with a panic. This is appropriate for a factory test environment where a misconfigured board must be immediately visible.
- Internal pull-ups are enabled because none of the supported boards provide external pull-up resistors on encoder signal lines.
- The `s_initialized` flag prevents `encoder_read()` from calling `pcnt_unit_get_count()` on a NULL handle on boards without an encoder.

**Return value**: `esp_err_t` — always `ESP_OK` in normal operation (hardware errors panic via `ESP_ERROR_CHECK`).

---

### `encoder_read()`

```c
int encoder_read(void);
```

**Responsabilité** : renvoyer le nombre de clics de crantage accumulés depuis le dernier appel, puis réinitialiser le compteur.

**Flux** :

```mermaid
flowchart TD
    START([encoder_read appelé]) --> CHK{s_initialized?}
    CHK -- Non --> RET0[return 0]
    CHK -- Oui --> GET["pcnt_unit_get_count → count"]
    GET --> DIV["clicks = count / PULSES_PER_DETENT"]
    DIV --> NZ{clicks != 0?}
    NZ -- Non --> RETC[return 0]
    NZ -- Oui --> CLR["pcnt_unit_clear_count\n(impulsions restantes ignorées)"]
    CLR --> LOG["ESP_LOGV: pulses=X clicks=Y"]
    LOG --> RETV[return clicks]
```

**Return value**: Integer number of detent clicks since the last non-zero read.
- Positive → clockwise rotation
- Negative → counter-clockwise rotation
- 0 → no movement detected, or encoder not present on this board

**Remainder handling**: After dividing the raw pulse count by `PULSES_PER_DETENT`, any remainder pulses are discarded when the counter is cleared. This prevents accumulation drift over time. At 100 ms polling, the probability of a missed remainder producing a visible navigation error is negligible — a partial mechanical detent never completes between polls at normal hand-rotation speeds.

---

## Data Flow

```mermaid
sequenceDiagram
    participant HW as Encoder Hardware
    participant PCNT as ESP-IDF PCNT Driver
    participant ENC as factory_encoder
    participant ML as Factory Main Loop

    HW->>PCNT: A/B signal edges (hardware, continuous)
    PCNT->>PCNT: increment/decrement counter register

    ML->>ENC: encoder_read()
    ENC->>PCNT: pcnt_unit_get_count()
    PCNT-->>ENC: raw count (e.g. 8)
    ENC->>ENC: clicks = 8 / 4 = 2
    ENC->>PCNT: pcnt_unit_clear_count()
    ENC-->>ML: 2 (two CW detents)

    ML->>ML: dispatch_button / menu_move(+2)
```

---

## Intégration avec l'application d'usine

`encoder_init()` est appelé une seule fois lors du démarrage de `app_main()`, aux côtés de `buttons_init()`, `buzzer_init()` et `touch_init()`. À partir de ce moment, la boucle principale de l'application d'usine interroge `encoder_read()` à chaque itération (~100 ms) et transmet le résultat à `dispatch_button()` dans `factory_input_dispatch`.

```mermaid
sequenceDiagram
    participant AM as app_main
    participant ENC as encoder_init
    participant BT as buttons_init
    participant ML as boucle principale
    participant ER as encoder_read
    participant DB as dispatch_button
    participant MM as menu_move

    AM->>ENC: encoder_init()
    AM->>BT: buttons_init()
    AM->>ML: entrer dans la boucle d'interrogation

    loop Toutes les 100 ms
        ML->>ER: encoder_read()
        ER-->>ML: clics
        ML->>DB: dispatch_button(clicks, ...)
        DB->>MM: menu_move(clicks)
    end
```

L'encodeur fournit l'entrée de navigation principale sur les cartes qui intègrent une commande rotative physique. Sur les cartes qui n'en possèdent pas (par ex. les panneaux tactiles uniquement), `encoder_read()` renvoie silencieusement 0 et toute la navigation est assurée exclusivement par le tactile et les boutons.

---

## Constantes et réglages principaux

| Constante | Valeur | Définie dans | Rôle |
|---|---|---|---|
| `PULSES_PER_DETENT` | `4` | `encoder.c` | Impulsions PCNT brutes par cran mécanique. Augmenter si la rotation semble trop sensible; diminuer si elle est trop molle. |
| `high_limit` | `1000` | `encoder_init()` | Borne supérieure du compteur PCNT — empêche le débordement matériel entre deux interrogations. |
| `low_limit` | `-1000` | `encoder_init()` | Borne inférieure du compteur PCNT. |
| `max_glitch_ns` | `1000` | `encoder_init()` | Fenêtre de rebond matériel en nanosecondes. Correspond au réglage du firmware de production. |
| `ENCODER_A_PIN` | propre à la carte | `hw_config.h` | Numéro de GPIO du signal A de l'encodeur. Défini à `GPIO_NUM_NC` s'il n'y a pas d'encodeur sur la carte. |
| `ENCODER_B_PIN` | propre à la carte | `hw_config.h` | Numéro de GPIO du signal B de l'encodeur. Défini à `GPIO_NUM_NC` s'il n'y a pas d'encodeur sur la carte. |

---

## Relation avec le pilote d'encodeur de production

Le pilote d'encodeur d'usine et le pilote d'encodeur BSP de production (`phy_encoder`) sont deux implémentations parallèles mais indépendantes, reposant sur le même périphérique PCNT de l'ESP-IDF :

| Fonctionnalité | `factory_encoder` | `bsp_physical_inputs` / `phy_encoder` |
|---|---|---|
| Périphérique | PCNT | PCNT |
| Décodage quadrature (2 canaux) | ✅ | ✅ |
| Filtre anti-glitch (1000 ns) | ✅ | ✅ |
| Garde carte absente (`GPIO_NUM_NC`) | ✅ | ✅ |
| ISR / callback de reach | ❌ | ✅ `encoder_pcnt_on_reach` |
| Suivi cumulatif des pas | ❌ | ✅ `phy_encoder_get_total_steps` |
| Structure de configuration (`phy_encoder_config_t`) | ❌ (constantes de broches uniquement) | ✅ |
| Désinitialisation | ❌ | ✅ `phy_encoder_deinit` |

Le pilote d'usine omet volontairement les fonctions dont il n'a pas besoin. L'application d'usine est éphémère (elle s'exécute une seule fois, pour la validation matérielle et le flashage), donc la désinitialisation et l'accumulation pilotée par interruption n'ajouteraient que de la complexité sans aucun bénéfice.

---

## Journalisation

Ce module suit la convention de journalisation de l'usine fournie par [factory_logging](factory_logging.md) (`factory_log.h`) :

| Macro | Niveau | Déclencheur |
|---|---|---|
| `FACTORY_LOGD` | Debug | `encoder_init()` : message indiquant qu'aucun encodeur n'est présent sur la carte, et résumé de l'initialisation réussie avec les numéros de broches et la fréquence d'impulsions. |
| `ESP_LOGV` | Verbose | `encoder_read()` : trace à chaque lecture indiquant le nombre d'impulsions brutes et la valeur de clics calculée. |

La sortie détaillée (`ESP_LOGV`) est désactivée dans les builds normaux. Pour observer les données d'impulsions brutes lorsque vous déboguez la sensibilité de l'encodeur sur une nouvelle carte, compilez avec `CONFIG_LOG_DEFAULT_LEVEL_VERBOSE` ou promenez temporairement l'appel de log vers `ESP_LOGD`.

## Modules associés

| Module | Relation |
|---|---|
| [factory_app](factory_app.md) | Application parente; possède `app_main()` et la boucle principale d'interrogation qui appelle les deux fonctions d'API. |
| [factory_buttons](factory_buttons.md) | Pilote d'entrée frère; les boutons-poussoirs physiques alimentent le même chemin `dispatch_button()`. |
| [factory_touch](factory_touch.md) | Pilote d'entrée frère; le panneau tactile capacitif/résistif est également fusionné dans `dispatch_button()`. |
| [factory_logging](factory_logging.md) | Fournit la macro `FACTORY_LOGD` et l'utilitaire de silence de la pile SD utilisé dans tous les pilotes factory. |
| [bsp_physical_inputs](bsp_physical_inputs.md) | Contrepartie du firmware de production (`phy_encoder`); pilote d'encodeur complet avec callbacks et désinitialisation. |
