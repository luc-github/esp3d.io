---
title: "Initialisation de la carte BSP — Sous-système tactile"
---

# Initialisation de la carte BSP — Sous-système tactile

Le module `bsp_board_initialization_touch` fournit l'initialisation du contrôleur tactile et la couche d'intégration avec les périphériques d'entrée LVGL pour toute carte intégrant un écran tactile capacitif. Il se situe dans le BSP au niveau de la carte et est appelé dans le cadre de `board_init()`, reliant un circuit intégré tactile matériel au modèle de périphérique d'entrée pointeur de LVGL au moyen d'une machine à états partagée qui gère également les événements de réveil de l'activity manager.

---

## Table des matières

1. [Aperçu](#aperçu)
2. [Position du module dans la hiérarchie du BSP](#position-du-module-dans-la-hiérarchie-du-bsp)
3. [Cartes et contrôleurs tactiles pris en charge](#cartes-et-contrôleurs-tactiles-pris-en-charge)
4. [Architecture](#architecture)
5. [Description des composants](#description-des-composants)
   - [init_touch_controller](#init_touch_controller)
   - [touch_read_cb](#touch_read_cb)
6. [Machine à états de réveil](#machine-à-états-de-réveil)
7. [Flux de données](#flux-de-données)
8. [Variations spécifiques à la carte](#variations-spécifiques-à-la-carte)
9. [Intégration à LVGL](#intégration-à-lvgl)
10. [Séquence d'initialisation](#séquence-dinitialisation)
11. [Dépendances](#dépendances)
12. [Contraintes principales](#contraintes-principales)

---

## Aperçu

Toutes les cartes prises en charge par ce module utilisent un circuit intégré tactile capacitif connecté en I2C. Le module a la responsabilité de deux tâches :

- **Initialisation matérielle** (`init_touch_controller`) : activer le bus I2C et configurer le pilote du circuit tactile afin qu'il commence à produire des coordonnées tactiles brutes.
- **Passerelle LVGL** (`touch_read_cb`) : servir de callback de lecture du périphérique d'entrée LVGL, en traduisant les données tactiles brutes en événements pointeur LVGL tout en appliquant le protocole de réveil de l'activity manager.

Le module est protégé par l'indicateur de compilation `ESP3D_TOUCH_FEATURE` ; sur les cartes où cet indicateur est désactivé, les fonctions sont entièrement exclues de la compilation.

---

## Position du module dans la hiérarchie du BSP

```mermaid
graph TD
    board_init["board_init()"]
    init_touch["init_touch_controller()"]
    init_lvgl["init_lvgl() - [bsp_board_initialization_lvgl]"]
    touch_cb["touch_read_cb() - enregistré comme lv_indev"]
    display_cb["lvgl_flush_cb() - [bsp_board_initialization_display]"]
    activity["activity_manager - [Plateforme centrale]"]
    touch_drv["Pilote du circuit intégré tactile - [bsp_touch_controllers]"]
    i2c_bus["bus_i2c - [bsp_bus_drivers]"]

    board_init --> init_touch
    board_init --> init_lvgl
    init_touch --> i2c_bus
    init_touch --> touch_drv
    init_lvgl --> touch_cb
    init_lvgl --> display_cb
    touch_cb --> touch_drv
    touch_cb --> activity
```

`bsp_board_initialization_touch` est un sous-module de [`bsp_board_initialization`](bsp_board_initialization.md). Ses sous-modules frères sont :

| Sous-module frère | Responsabilité |
|---|---|
| [`bsp_board_initialization_lvgl`](bsp_board_initialization_lvgl.md) | Initialisation de la bibliothèque LVGL, timer de tick, tampons de dessin |
| [`bsp_board_initialization_display`](bsp_board_initialization_display.md) | `lvgl_flush_cb`, callbacks VSYNC/i80 de préparation du flush |
| [`bsp_board_initialization_inputs`](bsp_board_initialization_inputs.md) | Boutons, encodeur, interrupteur, potentiomètre (pibot uniquement) |

---

## Cartes et contrôleurs tactiles pris en charge

| Carte | Fichier source | Circuit tactile | Configuration du bus I2C | Mise à l'échelle des coordonnées |
|---|---|---|---|---|
| `esp32s3_8048s070c` | `boards/esp32s3_8048s070c/components/bsp/board_init.c` | **GT911** | Port dédié | **Oui** — résolution native du GT911 → pixels de l'affichage |
| `esp32s3_bzm_tft35_gt911` | `boards/esp32s3_bzm_tft35_gt911/components/bsp/board_init.c` | **GT911** | Port dédié | Non |
| `esp32s3_hmi43v3` | `boards/esp32s3_hmi43v3/components/bsp/board_init.c` | **FT5x06** | Partagé avec l'extenseur d'E/S TCA9554 | Non |
| `esp32s3_zx3d50ce02s_usrc_4832` | `boards/esp32s3_zx3d50ce02s_usrc_4832/components/bsp/board_init.c` | **FT5x06** | Port dédié | Non |
| `pibot_pendant_v1_0` | `boards/pibot_pendant_v1_0/components/bsp/board_init.c` | **FT6336U** | Port dédié | Non |

Les détails du pilote pour GT911, FT5x06 et FT6336U sont documentés dans [`bsp_touch_controllers`](bsp_touch_controllers.md).

---

## Architecture

```mermaid
graph LR
    subgraph Hardware
        IC_GT911["GT911\n(I2C)"]
        IC_FT5X06["FT5x06\n(I2C)"]
        IC_FT6336U["FT6336U\n(I2C)"]
    end

    subgraph bsp_touch_controllers
        drv_gt911["touch_gt911_read()\ntouch_gt911_configure()"]
        drv_ft5x06["touch_ft5x06_read()\ntouch_ft5x06_configure()"]
        drv_ft6336u["touch_ft6336u_read()\ntouch_ft6336u_configure()"]
    end

    subgraph bsp_board_initialization_touch
        init_touch["init_touch_controller()"]
        read_cb["touch_read_cb()"]
        state["static state\nlast_pressed_state\ntouch_consumed_for_wakeup"]
    end

    subgraph activity_manager
        activity["activity_process_event()"]
    end

    subgraph LVGL
        indev["lv_indev_t POINTER\nlv_indev_data_t"]
    end

    IC_GT911 -->|I2C| drv_gt911
    IC_FT5X06 -->|I2C| drv_ft5x06
    IC_FT6336U -->|I2C| drv_ft6336u

    drv_gt911 --> init_touch
    drv_ft5x06 --> init_touch
    drv_ft6336u --> init_touch

    drv_gt911 --> read_cb
    drv_ft5x06 --> read_cb
    drv_ft6336u --> read_cb

    read_cb <--> state
    read_cb --> activity
    read_cb --> indev
```

---

## Description des composants

### `init_touch_controller`

```c
static esp_err_t init_touch_controller(void);
```

**Objectif :** activer le bus I2C et configurer le circuit tactile spécifique à la carte.

**Comportement (toutes les cartes sauf hmi43v3) :**

```mermaid
flowchart TD
    A([init_touch_controller appelé]) --> B["bus_i2c_init\n(port, SDA, SCL, fréq)"]
    B --> C{I2C OK ?}
    C -- Non --> D[esp3d_log_e\nreturn ESP_FAIL]
    C -- Oui --> E["touch_xxx_configure\n(default_config)"]
    E --> F{Config OK ?}
    F -- Non --> G[esp3d_log_e\nreturn ESP_FAIL]
    F -- Oui --> H([return ESP_OK])
```

**Cas particulier — `esp32s3_hmi43v3` :**

Sur cette carte, le bus I2C est partagé entre l'extenseur d'E/S TCA9554 (activation du rétroéclairage, réinitialisation du tactile) et le FT5x06. Le bus est donc initialisé dans `init_io_expander()`, qui s'exécute avant `init_touch_controller()` dans `board_init()`. Par conséquent, `init_touch_controller()` sur hmi43v3 appelle **uniquement** `touch_ft5x06_configure()` — aucun appel à `bus_i2c_init()` n'est effectué.

```mermaid
sequenceDiagram
    participant board_init
    participant init_io_expander
    participant bus_i2c
    participant io_tca9554
    participant init_touch_controller
    participant touch_ft5x06

    board_init->>init_io_expander: appel
    init_io_expander->>bus_i2c: bus_i2c_init(port partagé)
    init_io_expander->>io_tca9554: io_tca9554_configure()
    board_init->>init_touch_controller: appel
    Note over init_touch_controller: I2C déjà actif - ignorer bus_i2c_init
    init_touch_controller->>touch_ft5x06: touch_ft5x06_configure()
```

**Configuration I2C par carte :**

| Carte | Constante de port | SDA | SCL | Fréquence |
|---|---|---|---|---|
| esp32s3_8048s070c | `I2C_PORT_IDX` | `I2C_SDA_PIN` | `I2C_SCL_PIN` | `I2C_FREQ_HZ` |
| esp32s3_bzm_tft35_gt911 | `TOUCH_I2C_PORT_IDX` | `TOUCH_I2C_SDA_PIN` | `TOUCH_I2C_SCL_PIN` | `TOUCH_I2C_FREQ_HZ` |
| esp32s3_hmi43v3 | `TOUCH_I2C_PORT_IDX` *(via io_expander)* | `TOUCH_I2C_SDA_PIN` | `TOUCH_I2C_SCL_PIN` | `TOUCH_I2C_FREQ_HZ` |
| esp32s3_zx3d50ce02s_usrc_4832 | `TOUCH_I2C_PORT_IDX` | `TOUCH_I2C_SDA_PIN` | `TOUCH_I2C_SCL_PIN` | `TOUCH_I2C_FREQ_HZ` |
| pibot_pendant_v1_0 | depuis `touch_ft6336u_default_config.i2c_port` | `TOUCH_SDA_PIN` | `TOUCH_SCL_PIN` | depuis la structure de configuration |

Toutes les constantes de broches et de ports sont définies par carte dans `board_config.h` (hors de ce module).

---

### `touch_read_cb`

```c
static void touch_read_cb(lv_indev_t *indev, lv_indev_data_t *data);
```

**Objectif :** callback de lecture du périphérique d'entrée LVGL pour le pointeur tactile. Appelée par la tâche d'entrée de LVGL toutes les **10 ms** (période définie explicitement via `lv_timer_set_period(lv_indev_get_read_timer(touch_indev), 10)`).

**Responsabilités :**
1. Lire les données tactiles brutes auprès du pilote spécifique à la carte.
2. Appliquer la mise à l'échelle des coordonnées si nécessaire (esp32s3_8048s070c uniquement).
3. Exécuter la machine à états de réveil de l'activity manager.
4. Remplir `data->state` et `data->point` pour LVGL.

**Variables d'état statiques (par instance de callback) :**

| Variable | Type | Objectif |
|---|---|---|
| `last_pressed_state` | `bool` | Indique si le sondage précédent a signalé un appui — sert à détecter les transitions de front |
| `touch_consumed_for_wakeup` | `bool` | Défini lorsque l'appui initial n'a servi qu'à réveiller le système ; supprime l'événement de relâchement correspondant |
| `last_x`, `last_y` | `uint16_t` | Coordonnées mises à l'échelle enregistrées — esp32s3_8048s070c uniquement, pour un signalement stable des appuis prolongés |

---

## Machine à états de réveil

Toutes les cartes implémentent le même protocole de réveil. `activity_process_event()` est appelée **uniquement lors des transitions appui et relâchement**, jamais pendant un appui prolongé.

```mermaid
stateDiagram-v2
    [*] --> Idle : démarrage du système

    Idle --> PressTransition : touch pressé ET relâché auparavant

    PressTransition --> ActivePress : activity_process_event renvoie true\nenvoi de PRESSED\ntouch_consumed_for_wakeup = false
    PressTransition --> SuppressedPress : activity_process_event renvoie false\nenvoi de RELEASED\ntouch_consumed_for_wakeup = true

    ActivePress --> ActivePress : toujours pressé\nenvoi de PRESSED\nmise à jour de point.x et point.y
    SuppressedPress --> SuppressedPress : toujours pressé\nenvoi de RELEASED

    ActivePress --> ReleaseTransition : touch relâché ET pressé auparavant
    SuppressedPress --> SuppressedRelease : touch relâché ET pressé auparavant

    ReleaseTransition --> Idle : activity_process_event\nenvoi de RELEASED
    SuppressedRelease --> Idle : remise à zéro de touch_consumed_for_wakeup\nrelâchement ignoré silencieusement par LVGL
```

**Résumé des règles :**

| Condition | `data->state` transmis à LVGL | Activité notifiée |
|---|---|---|
| Transition relâché→appuyé, système actif | `LV_INDEV_STATE_PRESSED` | Oui (retourne `true`) |
| Transition relâché→appuyé, système endormi | `LV_INDEV_STATE_RELEASED` | Oui (retourne `false`, le système se réveille) |
| Appui prolongé, appui ne servant pas au réveil | `LV_INDEV_STATE_PRESSED` | Non |
| Appui prolongé, appui ayant servi au réveil | `LV_INDEV_STATE_RELEASED` | Non |
| Transition appuyé→relâché, normale | `LV_INDEV_STATE_RELEASED` | Oui |
| Transition appuyé→relâché, ayant servi au réveil | `LV_INDEV_STATE_RELEASED` | Non (relâchement silencieusement ignoré) |

---

## Flux de données

```mermaid
sequenceDiagram
    participant LVGL_Timer as Minuteur LVGL 10 ms
    participant touch_read_cb
    participant touch_driver as Pilote du circuit intégré tactile
    participant activity as activity_manager
    participant LVGL_Core as Noyau LVGL

    LVGL_Timer->>touch_read_cb: interrogation
    touch_read_cb->>touch_driver: touch_xxx_read()
    touch_driver-->>touch_read_cb: touch_xxx_data_t {is_pressed, x, y}

    alt Tactile enfoncé et transition de relâché à enfoncé
        touch_read_cb->>activity: activity_process_event()
        activity-->>touch_read_cb: true actif ou false réveil

        alt Système actif
            touch_read_cb->>LVGL_Core: state=PRESSED, point={x,y}
        else Réveil
            touch_read_cb->>LVGL_Core: state=RELEASED, appui consommé
        end

    else Tactile toujours enfoncé
        touch_read_cb->>LVGL_Core: state=PRESSED si pas de réveil sinon RELEASED

    else Tactile relâché et transition d'enfoncé à relâché
        alt Relâchement normal
            touch_read_cb->>activity: activity_process_event()
            touch_read_cb->>LVGL_Core: state=RELEASED
        else Relâchement lors du réveil
            touch_read_cb->>LVGL_Core: state=RELEASED ignoré silencieusement
        end
    end
```

---

## Variations spécifiques à la carte

### Mise à l'échelle des coordonnées — `esp32s3_8048s070c` (GT911)

La résolution tactile interne du GT911 est indépendante de la grille de pixels du panneau. Sur cette carte, la zone tactile peut être plus grande que l'affichage, les coordonnées brutes doivent donc être mappées :

```c
uint16_t x = touch_data.x * DISPLAY_WIDTH_PX  / touch_gt911_get_x_max();
uint16_t y = touch_data.y * DISPLAY_HEIGHT_PX / touch_gt911_get_y_max();
```

`touch_gt911_get_x_max()` et `touch_gt911_get_y_max()` sont fournis par le pilote GT911 (voir [`bsp_touch_controllers`](bsp_touch_controllers.md)). Le résultat mis à l'échelle est mis en cache dans les variables statiques `last_x`/`last_y` afin que les rapports d'appui prolongé restent stables, même si les lectures brutes ultérieures renvoient des valeurs intermédiaires légèrement différentes.

### Bus I2C partagé — `esp32s3_hmi43v3` (FT5x06 + TCA9554)

Cette carte achemine l'activation du rétroéclairage et la remise à zéro du tactile par l'intermédiaire d'un extenseur d'E/S TCA9554 qui partage le bus I2C avec le circuit intégré tactile FT5x06. Le bus doit être actif avant que l'extenseur d'E/S ne soit configuré, et l'extenseur d'E/S doit être configuré avant que le circuit tactile ne soit libéré de sa remise à zéro. `board_init()` impose cet ordre strict :

```
activity_manager_init()
→ init_io_expander()        ← bus_i2c_init() + io_tca9554_configure()
→ disp_rm68120_configure()
→ init_touch_controller()   ← touch_ft5x06_configure() only (bus already up)
→ init_lvgl()
```

Voir [`bsp_io_expanders`](bsp_io_expanders.md) pour les détails du pilote TCA9554.

### Mise en cache de la position lors d'un appui prolongé — uniquement `esp32s3_8048s070c`

Comme la mise à l'échelle des coordonnées est appliquée à chaque lecture, la variante 8048s070c stocke la dernière position valide mise à l'échelle dans `last_x`/`last_y` et la réutilise lorsqu'elle signale un appui prolongé. Les quatre autres cartes transmettent directement `touch_data.x`/`touch_data.y` sans mise en cache, car aucun mappage n'est nécessaire.

---

## Intégration à LVGL

L'enregistrement du tactile a lieu dans `init_lvgl()` (propriété de [`bsp_board_initialization_lvgl`](bsp_board_initialization_lvgl.md)), juste après l'initialisation de LVGL :

```c
touch_indev = lv_indev_create();
lv_indev_set_type(touch_indev, LV_INDEV_TYPE_POINTER);
lv_indev_set_read_cb(touch_indev, touch_read_cb);
lv_indev_set_display(touch_indev, lvgl_display);
lv_timer_set_period(lv_indev_get_read_timer(touch_indev), 10);  // 10 ms
```

La poignée `touch_indev` est exposée via `get_touch_indev()` pour être utilisée par la couche UI.

**Contraintes critiques de LVGL :**
- `touch_read_cb` s'exécute sur le **cœur 1** dans la tâche LVGL — aucun appel bloquant, aucune allocation dans le tas, aucune création de tâche FreeRTOS.
- Le callback doit revenir rapidement ; il est appelé inconditionnellement toutes les 10 ms par la minuterie d'entrée de LVGL.
- `LV_INDEV_TYPE_POINTER` signifie que LVGL traite cet appareil comme un pointeur absolu (écran tactile), et non comme un encodeur relatif ou un clavier.

---

## Séquence d'initialisation

```mermaid
flowchart TD
    A([board_init appelé]) --> B[activity_manager_init]
    B --> C{ESP3D_DISPLAY_FEATURE?}
    C -- Non --> Z([retourne ESP_OK])
    C -- Oui --> D[backlight_configure\nbacklight_set 0]
    D --> E["Configuration du CI d'affichage\nex. : disp_ek9716_configure"]
    E --> F{ESP3D_TOUCH_FEATURE?}
    F -- Non --> G[init_lvgl]
    F -- Oui --> H[init_touch_controller]
    H --> H1["bus_i2c_init\nsauf hmi43v3 - déjà fait"]
    H1 --> H2[touch_xxx_configure]
    H2 --> G
    G --> I1[lv_init]
    I1 --> I2[lv_display_create / définit les tampons]
    I2 --> I3[lv_display_set_flush_cb → lvgl_flush_cb]
    I3 --> I4[esp_timer démarré → increase_lvgl_tick]
    I4 --> I5{ESP3D_TOUCH_FEATURE?}
    I5 -- Oui --> I6["lv_indev_create POINTER\nlv_indev_set_read_cb → touch_read_cb\npériode du timer = 10 ms"]
    I6 --> J[backlight_set DEFAULT_LEVEL]
    I5 -- Non --> J
    J --> K[control_events_init]
    K --> Z
```

---

## Dépendances

### Dépendances internes

| Dépendance | Rôle | Documentation |
|---|---|---|
| `bus_i2c` | Initialisation du bus I2C (`bus_i2c_init`) | [`bsp_bus_drivers`](bsp_bus_drivers.md) |
| Pilotes des circuits tactiles (GT911, FT5x06, FT6336U) | Lecture des données tactiles brutes, configuration du pilote, requêtes de résolution maximale | [`bsp_touch_controllers`](bsp_touch_controllers.md) |
| `io_tca9554` | Extenseur d'E/S sur hmi43v3; le bus I2C partagé doit être initialisé avant le tactile | [`bsp_io_expanders`](bsp_io_expanders.md) |
| `activity_manager` | Suivi des événements de réveil via `activity_process_event()` | [`bsp_board_initialization`](bsp_board_initialization.md) |
| `bsp_board_initialization_lvgl` | Possède `init_lvgl()` où l'indev LVGL est créé et enregistré | [`bsp_board_initialization_lvgl`](bsp_board_initialization_lvgl.md) |
| `bsp_board_initialization_display` | Possède le chemin de vidage de l'affichage; le tactile et l'affichage partagent l'appel à `init_lvgl()` | [`bsp_board_initialization_display`](bsp_board_initialization_display.md) |

### API externes ESP-IDF / LVGL utilisées

| API | Objectif |
|---|---|
| `lv_indev_create()` | Créer un périphérique d'entrée LVGL |
| `lv_indev_set_type(…, LV_INDEV_TYPE_POINTER)` | Déclarer comme pointeur absolu (écran tactile) |
| `lv_indev_set_read_cb(…, touch_read_cb)` | Enregistrer le callback de lecture |
| `lv_indev_set_display()` | Lier le périphérique d'entrée à l'affichage |
| `lv_timer_set_period(lv_indev_get_read_timer(…), 10)` | Remplacer la période d'interrogation par défaut par 10 ms |
| `touch_gt911_get_x_max()` / `touch_gt911_get_y_max()` | Interroger la résolution native du GT911 pour la mise à l'échelle des coordonnées |

---

## Contraintes principales

| Contrainte | Détail |
|---|---|
| **LVGL monothread** | `touch_read_cb` s'exécute sur le cœur 1 dans la tâche LVGL. Il ne doit pas bloquer, allouer de mémoire dynamiquement, ni appeler une API qui n'est pas sûre pour les tâches à cette priorité. |
| **Protocole du gestionnaire d'activité** | `activity_process_event()` n'est appelé **que lors des transitions appui/relâchement**, jamais pendant un appui prolongé. L'appeler à chaque interrogation provoquerait des remises à zéro d'activité parasites et une détection de réveil incorrecte. |
| **Suppression de l'appui de réveil** | Le premier appui après un réveil est volontairement masqué à LVGL afin d'empêcher des appuis accidentels de déclencher des actions de l'interface lors du réveil de l'écran. |
| **Disponibilité de la mise à l'échelle des coordonnées (8048s070c)** | `touch_gt911_get_x_max()` et `touch_gt911_get_y_max()` doivent renvoyer des valeurs valides une fois que `init_touch_controller()` a rendu la main. Ces valeurs sont renseignées par le pilote GT911 pendant `touch_gt911_configure()`. |
| **Ordre du bus I2C (hmi43v3)** | Sur hmi43v3, `init_io_expander()` **doit** s'exécuter avant `init_touch_controller()`. L'extenseur TCA9554 commande la ligne de remise à zéro du FT5x06; appeler `touch_ft5x06_configure()` avant que l'extenseur ne soit prêt laisse le circuit tactile en remise à zéro et provoque un échec de l'initialisation. |
| **Période d'interrogation de 10 ms** | La période d'interrogation d'entrée par défaut de LVGL est `LV_DEF_REFR_PERIOD` (~30 ms). Ce module la remplace par 10 ms afin de réduire la latence entre le toucher et l'événement et d'éviter de manquer des cycles appui/relâchement rapides sur toutes les cartes prises en charge. |
| **Aucune allocation dans le tas dans le callback** | Les structures de données tactiles sont déclarées comme variables locales sur la pile dans `touch_read_cb` — aucune allocation dynamique par cycle d'interrogation. |
