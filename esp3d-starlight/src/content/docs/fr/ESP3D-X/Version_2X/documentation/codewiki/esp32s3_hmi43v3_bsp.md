---
title: "Package de support de carte ESP32-S3 HMI43V3 (BSP)"
---

# Package de support de carte ESP32-S3 HMI43V3 (BSP)

Le module `esp32s3_hmi43v3_bsp` est le package de support de carte (Board Support Package) de la **ESP32-S3 HMI43V3** — une carte dotée d'un écran tactile capacitif de 4,3 pouces construit autour d'un SoC ESP32-S3. Il initialise chaque sous-système matériel (affichage, tactile, extenseur d'E/S, LVGL) et expose une interface BSP uniforme utilisée par le firmware principal. Comme tout accès au matériel est encapsulé ici, le reste du firmware de l'application est indépendant de la carte.

---

## Table des matières

1. [Aperçu du module](#1-aperçu-du-module)
2. [Topologie matérielle](#2-topologie-matérielle)
3. [Architecture logicielle](#3-architecture-logicielle)
4. [Séquence d'initialisation](#4-séquence-dinitialisation)
5. [Référence des composants](#5-référence-des-composants)
   - 5.1 [board\_init.c](#51-board_initc)
   - 5.2 [control\_event.h](#52-control_eventh)
   - 5.3 [control\_types.c](#53-control_typesc)
6. [Intégration de LVGL](#6-intégration-de-lvgl)
7. [Chaîne d'affichage](#7-chaîne-daffichage)
8. [Chaîne tactile](#8-chaîne-tactile)
9. [Système d'événements de commande](#9-système-dévénements-de-contrôle)
10. [Fonctionnalité de capture](#10-fonctionnalité-snapshot)
11. [Système de build](#11-système-de-build)
12. [Application d'usine](#12-application-dusine)
13. [Dépendances](#13-dépendances)
14. [Constantes de configuration (référence rapide)](#14-constantes-de-configuration-référence-rapide)

---

## 1. Aperçu du module

| Propriété | Valeur |
|---|---|
| **Identifiant de la carte** | `esp32s3_hmi43v3` |
| **SoC** | ESP32-S3 |
| **Contrôleur d'affichage** | RM68120 (4,3 ″, bus parallèle Intel 8080 / I80) |
| **Contrôleur tactile** | FT5x06 capacitif (I²C) |
| **Extenseur d'E/S** | TCA9554 (I²C, bus partagé avec le tactile) |
| **Bus I²C partagé** | Activation du rétroéclairage + réinitialisation du tactile acheminés via le TCA9554 |
| **Format de couleur** | RGB 565 |
| **Mode de rendu LVGL** | Partiel, tampon DMA unique ou double |
| **Interrogation de l'indev tactile** | 10 ms |
| **Période de tick LVGL** | `LVGL_TICK_PERIOD_MS` (provenant de `tasks_def.h`) |

### Emplacement dans l'arborescence du module

```
esp32s3_hmi43v3_bsp           ← this BSP (current module)
boards/esp32s3_hmi43v3/
  components/bsp/
    board_init.c              ← hardware initialisation & LVGL wiring
    control_event.h           ← control_event_t struct
    control_types.c           ← custom LVGL event registration
  build_scripts/              → esp32s3_hmi43v3_build
  Factory/                    → esp32s3_hmi43v3_factory_app
```

---

## 2. Topologie matérielle

```mermaid
graph TD
    subgraph ESP32-S3 SoC
        I80["Intel 8080 (I80)\nBus parallèle"]
        I2C["Bus I²C\n(partagé)"]
        DMA["Moteur DMA"]
        TIMER["esp_timer\n(tick LVGL)"]
        CPU["Cœurs du CPU"]
    end

    subgraph Sous-système d'affichage
        RM68120["RM68120\nContrôleur d'affichage\nPanneau TFT 4,3 ″"]
    end

    subgraph Sous-système tactile
        FT5x06["FT5x06\nContrôleur tactile\ncapacitif"]
    end

    subgraph Extenseur d'E/S
        TCA9554["TCA9554\nExtenseur GPIO 8 bits\n(rétroéclairage + réinit. tactile)"]
    end

    I80 -->|"données parallèles 16 bits\n+ signaux de commande"| RM68120
    DMA -->|"données de pixels"| I80
    I2C -->|"commande/statut"| TCA9554
    I2C -->|"coordonnées tactiles"| FT5x06
    TCA9554 -->|"GPIO: BL_EN"| RM68120
    TCA9554 -->|"GPIO: RST"| FT5x06
    TIMER -->|"lv_tick_inc()"| CPU
    CPU -->|"lv_task_handler()"| DMA
```

> **Contrainte clé** : l'extenseur d'E/S TCA9554 **doit être initialisé avant** à la fois l'affichage RM68120 et le contrôleur tactile FT5x06, car les signaux d'activation du rétroéclairage et de réinitialisation du tactile passent par lui.

---

## 3. Architecture logicielle

```mermaid
graph TD
    subgraph "Couche application"
        APP["main/main.cpp\n(app_main)"]
        LVGL_SYS["esp3d_lvgl.cpp\n(gestionnaire de tâches LVGL)"]
        UI["UIManager\n(esp3d_ui.cpp)"]
    end

    subgraph "Couche BSP  -  esp32s3_hmi43v3_bsp"
        BOARD_INIT["board_init()\nboard_init.c"]
        INIT_IO["init_io_expander()"]
        INIT_DISP["disp_rm68120_configure()"]
        INIT_TOUCH["init_touch_controller()"]
        INIT_LVGL["init_lvgl()"]
        CTRL_EVT["control_events_init()\ncontrol_types.c"]
        FLUSH_CB["lvgl_flush_cb()"]
        I80_CB["i80_flush_ready_cb()  [ISR]"]
        TOUCH_CB["touch_read_cb()"]
        TICK_CB["increase_lvgl_tick()"]
        EVT_STRUCT["control_event_t\ncontrol_event.h"]
    end

    subgraph "Couche pilotes matériels"
        RM68120_DRV["disp_rm68120\n(display_drivers_i80)"]
        FT5X06_DRV["touch_ft5x06\n(touch_drivers)"]
        TCA9554_DRV["io_tca9554\n(io_expander_drivers)"]
        BUS_I2C_DRV["bus_i2c\n(communication_bus_drivers)"]
    end

    subgraph "Pile LVGL"
        LV_DISPLAY["lv_display_t"]
        LV_INDEV["lv_indev_t"]
        LV_TICK["lv_tick_inc()"]
        LV_EVENTS["lv_event_register_id()"]
    end

    subgraph "Transversal"
        ACTIVITY["activity_manager\n(activity_manager)"]
        LOG["esp3d_log\n(logging_system)"]
        SNAPSHOT["esp3d_snapshot\n(optional)"]
    end

    APP --> BOARD_INIT
    BOARD_INIT --> INIT_IO
    BOARD_INIT --> INIT_DISP
    BOARD_INIT --> INIT_TOUCH
    BOARD_INIT --> INIT_LVGL
    BOARD_INIT --> CTRL_EVT

    INIT_IO --> BUS_I2C_DRV
    INIT_IO --> TCA9554_DRV
    INIT_DISP --> RM68120_DRV
    INIT_TOUCH --> FT5X06_DRV

    INIT_LVGL --> LV_DISPLAY
    INIT_LVGL --> LV_INDEV
    INIT_LVGL --> TICK_CB
    TICK_CB --> LV_TICK
    FLUSH_CB --> RM68120_DRV
    I80_CB --> LV_DISPLAY
    TOUCH_CB --> FT5X06_DRV
    TOUCH_CB --> ACTIVITY

    CTRL_EVT --> LV_EVENTS
    CTRL_EVT --> EVT_STRUCT

    LVGL_SYS --> LV_DISPLAY
    UI --> LV_DISPLAY
    UI --> LV_INDEV

    FLUSH_CB -.->|"facultatif"| SNAPSHOT
    LOG -.-> BOARD_INIT
```

---

## 4. Séquence d'initialisation

`board_init()` impose un ordre strict. Chaque étape est un prérequis de la suivante :

```mermaid
sequenceDiagram
    participant APP as app_main
    participant BSP as board_init()
    participant ACT as activity_manager
    participant IO as init_io_expander()
    participant I2C as bus_i2c
    participant TCA as io_tca9554
    participant DISP as disp_rm68120_configure()
    participant TOUCH as init_touch_controller()
    participant FT5 as touch_ft5x06
    participant LVGL as init_lvgl()
    participant LV as pile LVGL

    APP->>BSP: board_init()
    BSP->>ACT: activity_manager_init()
    ACT-->>BSP: ESP_OK

    BSP->>IO: init_io_expander()
    IO->>I2C: bus_i2c_init(port, SDA, SCL, freq)
    I2C-->>IO: ESP_OK
    IO->>TCA: io_tca9554_configure(&default_config)
    Note over TCA: Met la sortie BL_EN à HIGH,<br/>sortie RST tactile à HIGH
    TCA-->>IO: ESP_OK
    IO-->>BSP: ESP_OK

    BSP->>DISP: disp_rm68120_configure(&config, i80_flush_ready_cb)
    Note over DISP: Crée le bus I80,<br/>les IO du panneau, le panneau RM68120,<br/>envoie la séquence d'initialisation
    DISP-->>BSP: ESP_OK (panel_handle stocké en interne)

    BSP->>TOUCH: init_touch_controller()
    TOUCH->>FT5: touch_ft5x06_configure(&default_config)
    Note over FT5: Détecte l'adresse I²C,<br/>applique la config swap/invert
    FT5-->>TOUCH: ESP_OK
    TOUCH-->>BSP: ESP_OK

    BSP->>LVGL: init_lvgl()
    LVGL->>LV: lv_init()
    LVGL->>LV: lv_display_create(W, H)
    LVGL->>LV: heap_caps_malloc(DMA) → buf1 [, buf2]
    LVGL->>LV: lv_display_set_buffers()
    LVGL->>LV: lv_display_set_flush_cb(lvgl_flush_cb)
    LVGL->>LV: esp_timer_create / start_periodic → increase_lvgl_tick
    LVGL->>LV: lv_indev_create() + set_read_cb(touch_read_cb)
    LV-->>LVGL: OK
    LVGL-->>BSP: ESP_OK

    BSP->>BSP: control_events_init()
    Note over BSP: Enregistre les identifiants d'événements LVGL personnalisés
    BSP-->>APP: ESP_OK
```

---

## 5. Référence des composants

### 5.1 `board_init.c`

Fichier principal : `boards/esp32s3_hmi43v3/components/bsp/board_init.c`

#### API publique

| Symbole | Signature | Description |
|---|---|---|
| `board_init` | `esp_err_t board_init(void)` | Initialisation de la carte au plus haut niveau. Retourne `ESP_OK` en cas de succès; l'échec de n'importe quelle sous-étape est propagé immédiatement (fail-fast). |
| `board_get_name` | `const char *board_get_name(void)` | Retourne `BOARD_NAME_STR` (constante de compilation issue de `board_config.h`). |
| `board_get_version` | `const char *board_get_version(void)` | Retourne `BOARD_VERSION_STR`. |
| `get_lvgl_display` | `lv_display_t *get_lvgl_display(void)` | Accesseur au handle d'affichage LVGL (utilisé par `ESP3DXUi`). Retourne `NULL` lorsque `ESP3D_DISPLAY_FEATURE` est désactivé. |
| `get_lvgl_lock` | `_lock_t *get_lvgl_lock(void)` | Accesseur au mutex de l'API LVGL (utilisé par `ESP3DXUi`). Retourne `NULL` lorsque l'affichage est désactivé. |
| `get_touch_indev` | `lv_indev_t *get_touch_indev(void)` | Accesseur au handle du périphérique d'entrée tactile (protégé par `ESP3D_TOUCH_FEATURE`). |

#### Fonctions privées / statiques

| Symbole | Description |
|---|---|
| `i80_flush_ready_cb` | Enregistré comme callback ISR de fin de transfert DMA auprès du pilote RM68120. Appelle `lv_display_flush_ready()` pour débloquer le rendu LVGL. Exécuté dans le contexte ISR. |
| `lvgl_flush_cb` | Callback de flush LVGL. Écrit éventuellement les pixels dans le fichier de capture (`ESP3D_SNAPSHOT_FEATURE`), permute éventuellement les octets du tampon RGB565 (`DISPLAY_SWAP_COLOR_FLAG`), puis appelle `esp_lcd_panel_draw_bitmap()`. |
| `touch_read_cb` | Callback de lecture du périphérique d'entrée LVGL (période de 10 ms). Lit `touch_ft5x06_data_t`, implémente la suppression du réveil (le premier toucher réveille l'écran mais n'est pas transmis à LVGL), et appelle `activity_process_event()`. |
| `increase_lvgl_tick` | Callback périodique `esp_timer`. Appelle `lv_tick_inc(LVGL_TICK_PERIOD_MS)` pour faire avancer l'horloge interne de LVGL. |
| `init_io_expander` | Initialise le bus I²C partagé via `bus_i2c_init()` puis configure le TCA9554. Doit être le premier appel lié à l'affichage. |
| `init_touch_controller` | Initialise le FT5x06 sur le bus I²C partagé (déjà démarré par `init_io_expander`). |
| `init_lvgl` | Alloue les tampons de pixels DMA, crée l'affichage LVGL et l'indev tactile, démarre le timer de tick périodique. |

#### Variables d'état principales portées par le fichier

| Variable | Type | Rôle |
|---|---|---|
| `lvgl_api_lock` | `_lock_t` | Exclusion mutuelle pour tous les appels d'API `lv_*` provenant de l'extérieur de la tâche LVGL |
| `lvgl_display` | `lv_display_t *` | Objet d'affichage LVGL encapsulant le panneau RM68120 |
| `lvgl_buf1` / `lvgl_buf2` | `lv_color16_t *` | Tampons de pixels capables DMA (alloués depuis `MALLOC_CAP_DMA`) |
| `lvgl_tick_timer` | `esp_timer_handle_t` | Timer périodique haute résolution qui pilote `lv_tick_inc()` |
| `touch_indev` | `lv_indev_t *` | Périphérique d'entrée pointeur LVGL adossé au FT5x06 |

---

### 5.2 `control_event.h`

Fichier : `boards/esp32s3_hmi43v3/components/bsp/control_event.h`

Définit la charge d'événement unifiée transportée par chaque entrée de commande (tactile, encodeur, interrupteur, potentiomètre) lorsqu'elle est diffusée comme événement personnalisé LVGL.

```c
typedef struct {
    lv_indev_t        *indev;           // originating LVGL input device
    uint32_t           btn_id;          // button / control identifier
    lv_indev_type_t    type;            // LVGL indev type (pointer, encoder, …)
    control_family_t   family_id;       // logical grouping (switch, encoder, …)
    int32_t            steps;           // signed encoder step count
    uint32_t           press_duration;  // hold duration in milliseconds
} control_event_t;
```

Cette structure est passée comme `event_data` dans les appels à `lv_event_send()` dans toute la couche UI. Les écrans de l'interface la récupèrent avec :

```c
control_event_t *evt = (control_event_t *)lv_event_get_param(e);
```

Voir [`pibot_pendant_v1_0_bsp.md`](pibot_pendant_v1_0_bsp.md) pour la conception complète de la famille de commandes — le BSP du boîtier de commande utilise le même schéma `control_event_t` avec des types d'entrées physiques supplémentaires (encodeur, potentiomètre, interrupteurs).

---

### 5.3 `control_types.c`

Fichier : `boards/esp32s3_hmi43v3/components/bsp/control_types.c`

Enregistre trois identifiants d'événements LVGL personnalisés après l'exécution de `lv_init()` :

| Variable globale | Événement enregistré |
|---|---|
| `LV_EVENT_SWITCH_PRESSED` | Un interrupteur physique a été enfoncé |
| `LV_EVENT_SWITCH_RELEASED` | Un interrupteur physique a été relâché |
| `LV_EVENT_POTENTIOMETER_CHANGED` | La valeur du potentiomètre a changé |

```c
void control_events_init(void);   // called by board_init() after init_lvgl()
```

Les trois variables sont initialisées à `LV_EVENT_ALL` à la compilation et se voient attribuer des ID uniques par `lv_event_register_id()` à l'exécution.

> **Règle de threads LVGL** : `control_events_init()` doit être appelé depuis la tâche LVGL (Core 1) strictement après `lv_init()` et avant que aucun écran de l'UI ne s'abonne à ces événements.

---

## 6. Intégration de LVGL

```mermaid
graph LR
    subgraph "Tâche LVGL  (Core 1)"
        TH["lv_task_handler()"]
        RENDER["Moteur de rendu\n(lv_draw_sw)"]
        FLUSH["lvgl_flush_cb()"]
        INDEV["touch_read_cb()\n(timer 10 ms)"]
    end

    subgraph "Contexte ISR / timer"
        TICK["increase_lvgl_tick()\n(esp_timer périodique)"]
        I80ISR["i80_flush_ready_cb()\n(ISR fin de DMA I80)"]
    end

    subgraph "Matériel"
        DMA_BUF["Tampons DMA\nbuf1 [+ buf2]"]
        PANEL["RM68120\npanel_draw_bitmap()"]
        TOUCH_HW["FT5x06\ntouch_ft5x06_read()"]
    end

    TH --> RENDER
    RENDER --> DMA_BUF
    DMA_BUF --> FLUSH
    FLUSH --> PANEL
    PANEL -->|"ISR fin de DMA"| I80ISR
    I80ISR -->|"lv_display_flush_ready()"| TH
    TICK -->|"lv_tick_inc()"| TH
    INDEV --> TOUCH_HW
    INDEV --> TH
```

**Mode double tampon** (`DISPLAY_USE_DOUBLE_BUFFER_FLAG`) : lorsqu'il est activé, un second tampon DMA est alloué afin que LVGL puisse préparer la frame suivante pendant que la précédente est transférée sur le bus I80, ce qui élimine la pause lors du flush.

**Échange d'octets des couleurs** (`DISPLAY_SWAP_COLOR_FLAG`) : certaines variantes de panneau RM68120 attendent des octets RGB565 en ordre inversé. Lorsque le drapeau est défini, `lv_draw_sw_rgb565_swap()` est appelé dans `lvgl_flush_cb()` avant `esp_lcd_panel_draw_bitmap()`. Cela est appliqué par logiciel et entraîne un coût CPU faible, proportionnel à la taille du rectangle modifié.

**Précision du tick** : `increase_lvgl_tick` est déclenché via `esp_timer` (timer matériel, et non le tick FreeRTOS), ce qui donne une précision sub-milliseconde pour les temporisations d'animation de LVGL, quelle que soit la fréquence du tick FreeRTOS.

---

## 7. Chaîne d'affichage

```mermaid
flowchart LR
    A["LVGL rend\nles pixels → buf1"] --> B{Snapshot\nen cours ?}
    B -->|"oui (ESP3D_SNAPSHOT_FEATURE)"| C["Écrit les tuiles dans\ng_snapshot.file\npar blocs de 120 octets"]
    B -->|"non"| D{Inversion\ndes couleurs ?}
    C --> D
    D -->|"oui (DISPLAY_SWAP_COLOR_FLAG)"| E["lv_draw_sw_rgb565_swap()"]
    D -->|"non"| F["esp_lcd_panel_draw_bitmap()"]
    E --> F
    F -->|"Bus I80 parallèle\n16 bits"| G["RM68120\nContrôleur d'affichage"]
    G -->|"ISR fin de DMA"| H["i80_flush_ready_cb()"]
    H -->|"lv_display_flush_ready()"| I["LVGL débloque\nla frame suivante"]
```

Le pilote RM68120 (`display_drivers_i80` → `disp_rm68120`) gère :
- la création du bus I80 avec `esp_lcd_new_i80_bus()`
- le handle d'IO du panneau avec `esp_lcd_new_panel_io_i80()`
- la séquence d'initialisation du panneau : SLEEP OUT → MADCTL → COLMOD → DISPLAY ON
- l'ISR interne `disp_rm68120_notify_flush_ready` qui appelle le `i80_flush_ready_cb` fourni par le BSP

Voir [`display_drivers_i80.md`](display_drivers_i80.md) pour la référence complète du pilote.

---

## 8. Chaîne tactile

```mermaid
flowchart TD
    A["FT5x06 HW\n(capteur capacitif)"] -->|"Lecture I²C"| B["touch_ft5x06_read()\n→ touch_ft5x06_data_t"]
    B --> C["touch_read_cb()\n(LVGL indev, 10 ms)"]
    C --> D{Premier appui\nde cette session ?}
    D -->|"oui"| E["activity_process_event()"]
    E --> F{Écran\nendormi ?}
    F -->|"oui → réveil"| G["Met touch_consumed_for_wakeup = true\nTransmet : LV_INDEV_STATE_RELEASED"]
    F -->|"non → déjà réveillé"| H["Met touch_consumed_for_wakeup = false\nTransmet : LV_INDEV_STATE_PRESSED (x,y)"]
    D -->|"appui de continuation"| I{Cycle de réveil\nactif ?}
    I -->|"oui"| J["Transmet : LV_INDEV_STATE_RELEASED\n(suppression)"]
    I -->|"non"| K["Transmet : LV_INDEV_STATE_PRESSED (x,y)"]
    C --> L{Relâchement\ndétecté ?}
    L -->|"oui + cycle de réveil"| M["Efface le drapeau\nSupprime l'événement de relâchement"]
    L -->|"oui + normal"| N["activity_process_event()\nTransmet : LV_INDEV_STATE_RELEASED"]
```

**La suppression au réveil** est implémentée avec deux booléens statiques :
- `last_pressed_state` — suit l'état tactile précédent pour détecter les fronts
- `touch_consumed_for_wakeup` — lorsque `true`, empêche à la fois l'appui et le relâchement correspondant d'atteindre LVGL

Cela garantit qu'aucun appui accidentel dans l'UI n'est déclenché au réveil de l'écran.

La configuration du pilote FT5x06 (`touch_ft5x06_config_t`) prend en charge :
- jusqu'à 3 adresses I²C candidates (détectées automatiquement à l'init)
- l'échange de coordonnées (`swap_xy`) et l'inversion (`invert_x`, `invert_y`) pour les panneaux montés en position tournée
- des pines GPIO facultatives de reset matériel (`rst_pin`) et d'interruption (`int_pin`)
- une plage de coordonnées configurable (`x_max`, `y_max` ; 0 = lu depuis le périphérique)

Voir [`touch_drivers.md`](touch_drivers.md) pour l'API complète du pilote.

---

## 9. Système d'événements de contrôle

Le BSP HMI43V3 enregistre trois événements LVGL personnalisés pour les contrôles physiques. La charge utile de l'événement (`control_event_t`) transporte toutes les informations nécessaires aux écrans de l'UI, sans qu'ils aient besoin de connaître le matériel d'origine.

```mermaid
graph TD
    CE["control_events_init()"] -->|"lv_event_register_id()"| E1["LV_EVENT_SWITCH_PRESSED"]
    CE -->|"lv_event_register_id()"| E2["LV_EVENT_SWITCH_RELEASED"]
    CE -->|"lv_event_register_id()"| E3["LV_EVENT_POTENTIOMETER_CHANGED"]

    E1 -->|"lv_event_send(obj, event, &evt)"| UI["Écran UI\nhandlers d'événements"]
    E2 --> UI
    E3 --> UI

    subgraph "Charge utile de control_event_t"
        P1["indev → lv_indev_t* d'origine"]
        P2["btn_id → identifiant du contrôle"]
        P3["type → lv_indev_type_t"]
        P4["family_id → control_family_t"]
        P5["steps → delta signée de l'encodeur"]
        P6["press_duration → durée maintenue en ms"]
    end

    UI --> P1
    UI --> P2
    UI --> P3
    UI --> P4
    UI --> P5
    UI --> P6
```

**Moment de l'enregistrement** : les ID sont attribués à l'exécution par `lv_event_register_id()` dans `control_events_init()`, qui est appelé par `board_init()` une fois `init_lvgl()` terminé. Les trois variables globales (`LV_EVENT_SWITCH_PRESSED`, `LV_EVENT_SWITCH_RELEASED`, `LV_EVENT_POTENTIOMETER_CHANGED`) contiennent les codes numériques attribués et leur utilisation est sûre depuis n'importe quelle tâche après le retour de `board_init()`.

---

## 10. Fonctionnalité Snapshot

Lorsque `ESP3D_SNAPSHOT_FEATURE` est défini, `lvgl_flush_cb()` capture chaque tuile rendue dans un handle de fichier ouvert avant que les pixels ne soient envoyés à l'affichage. Le snapshot accumule plusieurs appels de flush jusqu'à ce que la frame logique complète ait été capturée.

**Flux de capture** (dans `lvgl_flush_cb`, protégé par `ESP3D_SNAPSHOT_FEATURE`) :

1. Vérifie `g_snapshot.ongoing` (lecture non atomique — sans danger car seule la tâche LVGL l'écrit ici).
2. Prend `g_snapshot.mutex` (`xSemaphoreTake(... , 0)` non bloquant) — ignore la tuile si le mutex est occupé, plutôt que de bloquer la chaîne de rendu.
3. Écrit les pixels par blocs de `CHUNK_SIZE = 120` octets via `fwrite()` afin d'éviter une grande utilisation de la pile.
4. Accumule `g_snapshot.captured_pixels` ; lorsque `>= g_snapshot.expected_pixels`, efface `g_snapshot.ongoing`.
5. En cas d'erreur de `fwrite` : définit `g_snapshot.error = true`, efface `ongoing` et s'arrête.

Ceci s'intègre avec l'API snapshot de plus haut niveau documentée dans ``lvgl_system.md``.

---

## 11. Système de build

Module : `esp32s3_hmi43v3_build`
Chemin : `boards/esp32s3_hmi43v3/build_scripts/`

```mermaid
flowchart TD
    A["build_one.py\nmain()"] --> B["check_variant()\ncommon.py"]
    B --> C["make_variant_args(*on_flags)\nvariants.py"]
    C -->|"Liste d'arguments CMake -D"| D["build_variant(config)\ncommon.py"]
    D --> E{"Drapeau\n--clean ?"}
    E -->|"oui"| F["clean_build_dir()\n+ répertoire d'installation"]
    E -->|"non"| G["generate_resources()\npartition ui_resources"]
    G --> H["run_cmake_build()\nidf.py -B build_dir"]
    H --> I["_show_size_report()"]
    I --> J["copy_factory_artifacts()"]
    J --> K["_copy_ui_resources_bin()"]
    K --> L["_package_user_resources_kit()"]
    L --> M["generate_flash_map()"]
```

**`make_variant_args()`** (`variants.py`) : part de `DEFAULT_OFF_CMAKE_ARGS` (toutes les fonctionnalités désactivées) et n'active que les drapeaux passés en paramètre, ce qui produit une liste d'arguments CMake déterministe. Cela contrôle quelles fonctionnalités sont compilées (WiFi, BT, WebUI, sélection du transport, etc.).

**Étapes de la chaîne de build** :
1. Génère la partition binaire `ui_resources` (icônes, polices, palettes de thèmes) avant toute compilation.
2. Exécute `idf.py` via CMake dans le répertoire de build propre à la carte.
3. Affiche un rapport de taille pour détecter précocement les régressions mémoire.
4. Copie les artefacts de l'application d'usine dans le répertoire de l'installateur.
5. Copie `ui_resources.bin` dans l'installateur.
6. Empaquette `ui_resources_kit/` pour les mises à jour par carte SD de l'utilisateur final (non bloquant en cas d'échec).
7. Écrit la carte des adresses de flash.

Voir [`docs/guides/board_build_guidelines.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md) pour le flux de build complet entre cartes et [`docs/ui_resources/development.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) pour le format de la partition `ui_resources`.

---

## 12. Application d'usine

Module : `esp32s3_hmi43v3_factory_app`
Chemin : `boards/esp32s3_hmi43v3/Factory/`

L'application d'usine est un projet ESP-IDF autonome utilisé pour le flashage en production et la validation de la carte. Elle n'utilise **pas** LVGL — elle pilote le RM68120 directement avec une pile minimale de framebuffer, afin de garder le binaire petit et totalement indépendant du firmware principal.

```mermaid
graph TD
    subgraph "Application d'usine  -  esp32s3_hmi43v3/Factory/"
        MAIN["main.c  ·  app_main()"]

        subgraph "Affichage"
            RM_FAC["rm68120.c\nrm68120_flush_ready_cb()\n(ISR IRAM_ATTR → sémaphore)"]
            GFX["gfx.c\ngfx_init / gfx_flush\ngfx_draw_string / gfx_fill_rect\ngfx_snapshot_begin/end"]
        end

        subgraph "Entrées"
            TOUCH_FAC["touch.c\ntouch_init / touch_read"]
            BUTTONS["buttons.c\nbuttons_init\nbutton_is_pressed\nbutton_wait_press"]
            ENCODER["encoder.c\nencoder_init / encoder_read"]
            BUZZER["buzzer.c\nbuzzer_init\nbuzzer_beep_short"]
        end

        subgraph "Stockage"
            SDCARD["sdcard.c\nsdcard_mount / unmount"]
        end

        subgraph "Actions de récupération"
            BOOT["action_boot_partition()\nsélectionne le slot OTA"]
            SD_UPD["action_sd_update()\nflashe le firmware depuis la SD"]
            SD_RES["action_sd_update_res()\nflashe ui_resources depuis la SD"]
            RESTORE["restore_otadata_from_backup()"]
        end

        subgraph "Menu UI (framebuffer)"
            MENU["draw_menu / draw_menu_item\ndraw_header / draw_footer_zone\ndraw_progress / draw_result"]
        end
    end

    subgraph "Outils de flash"
        FLASH_ALL["tools/flash_all.py"]
        FLASH_FAC["tools/flash_factory.py"]
    end

    MAIN --> RM_FAC
    MAIN --> GFX
    MAIN --> TOUCH_FAC
    MAIN --> BUTTONS
    MAIN --> ENCODER
    MAIN --> BUZZER
    MAIN --> SDCARD
    MAIN --> MENU
    MENU --> BOOT
    MENU --> SD_UPD
    MENU --> SD_RES
    MENU --> RESTORE

    FLASH_ALL -->|"esptool"| MAIN
    FLASH_FAC -->|"esptool"| MAIN
```

**Différence clé avec le BSP principal** : le `rm68120_flush_ready_cb` d'usine est `IRAM_ATTR` et notifie un sémaphore FreeRTOS depuis un contexte ISR (`xSemaphoreGiveFromISR` + `portYIELD_FROM_ISR`). Ce schéma synchrone d'attente de sémaphore convient à l'application d'usine à usage unique, mais il est incompatible avec la chaîne asynchrone de LVGL utilisée dans le firmware principal.

Voir [`docs/Factory/`](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/) pour les détails de l'architecture de l'application d'usine, partagés par toutes les cartes.

---

## 13. Dépendances

```mermaid
graph LR
    BSP["esp32s3_hmi43v3_bsp"] --> D1["display_drivers_i80\ndisp_rm68120"]
    BSP --> D2["touch_drivers\ntouch_ft5x06"]
    BSP --> D3["io_expander_drivers\nio_tca9554"]
    BSP --> D4["communication_bus_drivers\nbus_i2c"]
    BSP --> D5["activity_manager"]
    BSP --> D6["logging_system\nesp3d_log"]
    BSP --> D7["lvgl_object_core"]
    BSP --> D8["lvgl_display"]
    BSP --> D9["input_device\nlv_indev"]
    BSP --> D10["lvgl_event_system"]
    BSP -.->|"facultatif"| D11["esp3d_snapshot\n(ESP3D_SNAPSHOT_FEATURE)"]
```

| Dépendance | Rôle dans ce BSP |
|---|---|
| [`display_drivers_i80`](display_drivers_i80.md) | Pilote de panneau RM68120 sur bus I80 ; fournit `disp_rm68120_configure()`, `disp_rm68120_get_panel_handle()` et le hook ISR interne de fin de flush |
| [`touch_drivers`](touch_drivers.md) | Tactile capacitif FT5x06 ; fournit `touch_ft5x06_configure()` et `touch_ft5x06_read()` |
| [`io_expander_drivers`](io_expanders.md) | Expander d'IO 8 bits TCA9554 ; fournit `io_tca9554_configure()` pour l'activation du rétroéclairage et le GPIO de reset du tactile |
| [`communication_bus_drivers`](bus_drivers.md) | Aide au bus I²C partagé ; `bus_i2c_init()` est idempotent et peut être appelé une seule fois sans risque pour le bus partagé |
| [`activity_manager`](esp3d_activity_manager.md) | Logique d'inactivité / réveil de l'écran ; appelée dans `board_init()` (init) et `touch_read_cb()` (événement) |
| [`logging_system`](esp3d_log.md) | Macros `esp3d_log` / `esp3d_log_e` dans toute l'initialisation et les callbacks |
| Cœur LVGL | `lv_display_t`, `lv_indev_t`, `lv_event_register_id()`, `lv_tick_inc()` — voir ``lvgl_object_core``, ``lvgl_display``, [`input_device`](physical_input.md) |
| ``lvgl_system`` | Intégration de la fonctionnalité snapshot (`g_snapshot`, `esp3d_snapshot.h`) |

**Autres BSP utilisant la même interface I80** (pour référence croisée) :
- [`esp32s3_zx3d50ce02s_usrc_4832_bsp.md`](esp32s3_zx3d50ce02s_usrc_4832_bsp.md) — ST7796 en I80, même schéma `i80_flush_ready_cb`
- [`esp32s3_bzm_tft35_gt911_bsp.md`](esp32s3_bzm_tft35_gt911_bsp.md) — ST7796 en SPI avec tactile GT911

**Cartes utilisant un bus parallèle RGB** (architecture d'affichage différente) :
- [`esp32s3_8048s043c`](bsp.md), [`esp32s3_8048s050c`](bsp.md), [`esp32s3_8048s070c`](bsp.md) — utilisent `disp_on_vsync_event` au lieu de `i80_flush_ready_cb`

---

## 14. Constantes de configuration (référence rapide)

Toutes les constantes propres à la carte sont définies dans `board_config.h` et `tasks_def.h`. Le tableau ci-dessous liste chaque symbole référencé dans `board_init.c` :

| Constante | Utilisée dans | Signification |
|---|---|---|
| `BOARD_NAME_STR` | `board_init`, `board_get_name` | Chaîne de caractères du nom de la carte lisible par un humain |
| `BOARD_VERSION_STR` | `board_init`, `board_get_version` | Chaîne de caractères de la révision matérielle |
| `DISPLAY_WIDTH_PX` | `init_lvgl` | Largeur logique de l'affichage en pixels |
| `DISPLAY_HEIGHT_PX` | `init_lvgl` | Hauteur logique de l'affichage en pixels |
| `DISP_BUF_SIZE_BYTES` | `init_lvgl` | Taille en octets de chaque tampon de dessin DMA |
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG` | `init_lvgl` | `1` = alloue `buf2` pour un rendu en double tampon |
| `DISPLAY_SWAP_COLOR_FLAG` | `lvgl_flush_cb` | `1` = inverse l'ordre des octets RGB565 avant l'écriture dans le panneau |
| `LVGL_TICK_PERIOD_MS` | `init_lvgl`, `increase_lvgl_tick` | Période d'incrément du tick LVGL en millisecondes |
| `TOUCH_I2C_PORT_IDX` | `init_io_expander` | Numéro de port I²C ESP-IDF pour le bus partagé |
| `TOUCH_I2C_SDA_PIN` | `init_io_expander` | Numéro de GPIO pour la ligne SDA I²C |
| `TOUCH_I2C_SCL_PIN` | `init_io_expander` | Numéro de GPIO pour la ligne SCL I²C |
| `TOUCH_I2C_FREQ_HZ` | `init_io_expander` | Fréquence d'horloge I²C en Hz |

### Drapeaux de fonctionnalités de compilation

| Drapeau | Effet lorsqu'il est défini |
|---|---|
| `ESP3D_DISPLAY_FEATURE` | Active l'initialisation de l'extenseur IO + de l'affichage + du tactile + de LVGL dans `board_init()` |
| `ESP3D_TOUCH_FEATURE` | Active `init_touch_controller()` et l'enregistrement de `lv_indev_t` dans `init_lvgl()` |
| `ESP3D_SNAPSHOT_FEATURE` | Active le chemin de capture de pixels dans `lvgl_flush_cb()` |

---

*Pour l'architecture générale du pilote d'affichage (SPI vs I80 vs RGB-parallèle), voir [`docs/architecture/display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md). Pour les contraintes de mémoire relatives au dimensionnement des tampons DMA, voir [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md).*

---

## a14 : `lv_conf.h` pour LVGL 9.6

`components/bsp/lv_conf.h` a été regénéré à partir du modèle LVGL 9.6.0 (`Configuration file for v9.6.0`), et les fichiers sdkconfig définissent `CONFIG_LV_CONF_SKIP=n` afin que ce fichier soit réellement utilisé (voir [Board_Support_Packages.md](Board_Support_Packages.md)). Les valeurs du projet sont conservées (`LV_MEM_SIZE` 48 KB, positions des moniteurs), `LV_USE_COLOR_FILTER` vaut 0 (les filtres de couleur ne sont pas utilisés: le retour visuel d'appui est un style local plus sombre, voir [ui_components.md](ui_components.md)). `LV_COLOR_DEPTH` n'est plus défini dans le fichier: LVGL prend `CONFIG_LV_COLOR_DEPTH`, ou 16 par défaut.
