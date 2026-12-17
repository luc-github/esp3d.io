---
title: "Événements de contrôle BSP"
---

# Événements de contrôle BSP

## Introduction

Le module `bsp_control_events` est la couche de **pont d'événements entre le matériel et l'interface utilisateur** du Board Support Package (BSP). Il définit la structure unifiée de charge d'événement (`control_event_t`) et le système d'enregistrement d'événements LVGL personnalisés (`control_events_init`) qui traduisent les entrées matérielles physiques — boutons, encodeurs rotatifs, commutateurs à 4 positions, potentiomètres et écrans tactiles — en événements LVGL exploitables par les écrans de l'interface.

Chaque carte prise en charge embarque sa propre copie de ces fichiers, mais la structure et l'API sont identiques sur toutes les cartes. Cette uniformité permet au code des écrans de couche supérieure de traiter les événements de contrôle indépendamment du matériel physique ou de la carte présents.

Ce module est un enfant direct de [bsp_board_initialization](bsp_board_initialization.md) (qui appelle `control_events_init()`) et un frère de [bsp_physical_inputs](bsp.md) (qui fournit les fonctions de lecture matérielle brute). Les événements qu'il produit sont consommés par les [écrans de l'UI Framework](UI_Framework_and_Screens.md) et les [écrans de l'interface CNC](cnc_shared.md).

---

## Aperçu de l'architecture

```mermaid
graph TD
    subgraph BSP["Support de carte (BSP)"]
        direction TB
        HW["Pilotes matériels physiques<br/>(bsp_physical_inputs)"]
        CB["Rappels de lecture LVGL<br/>button_read_cb / encoder_read_cb<br/>switch_read_cb / potentiometer_read_cb<br/>touch_read_cb"]
        CE["bsp_control_events<br/>control_event_t · control_family_t<br/>control_events_init()"]
    end

    subgraph LVGL["Système d'événements LVGL"]
        STD["Événements standard<br/>LV_EVENT_PRESSED<br/>LV_EVENT_RELEASED<br/>LV_EVENT_KEY"]
        CUSTOM["Événements personnalisés (enregistrés à l'exécution)<br/>LV_EVENT_SWITCH_PRESSED<br/>LV_EVENT_SWITCH_RELEASED<br/>LV_EVENT_POTENTIOMETER_CHANGED"]
    end

    subgraph UI["Couche interface utilisateur"]
        SCREEN["Écran actif<br/>(lv_screen_active())"]
        CNC["Écrans CNC<br/>jog_screen · status_screen<br/>macro_screen…"]
    end

    HW -->|lectures brutes| CB
    CB -->|construit control_event_t| CE
    CE -->|lv_obj_send_event| STD
    CE -->|lv_obj_send_event| CUSTOM
    STD --> SCREEN
    CUSTOM --> SCREEN
    SCREEN --> CNC
```

---

## Fichiers du module

Le module est répliqué pour chaque carte sous `boards/<board>/components/bsp/`. Toutes les cartes partagent une **structure identique** pour `control_event_t` et `control_family_t`.

| Fichier | Rôle |
|------|------|
| `control_types.h` | Définitions de types : énumération `control_family_t`, déclarations `extern` des événements personnalisés, prototype de `control_events_init()` |
| `control_types.c` | Implémentation de `control_events_init()` — enregistre les identifiants d'événements personnalisés auprès de LVGL |
| `control_event.h` | Définit la structure de charge unifiée `control_event_t` (inclut `control_types.h`) |
| `esp3d_snapshot.h` | *(`pibot_pendant_v1_0` uniquement)* `snapshot_state_t` thread-safe pour la capture d'écran |

### Couverture des cartes

| Carte | `control_event.h` | `control_types.c` | `esp3d_snapshot.h` |
|-------|:-----------------:|:-----------------:|:------------------:|
| `dlc32_max_lcd` | ✓ | — | — |
| `esp32_2432s028r` | ✓ | ✓ | — |
| `esp32_3248s035c` | ✓ | ✓ | — |
| `esp32_3248s035r` | ✓ | ✓ | — |
| `esp32s3_4827s043c` | ✓ | ✓ | — |
| `esp32s3_8048_touch_lcd_7` | ✓ | ✓ | — |
| `esp32s3_8048s043c` | ✓ | ✓ | — |
| `esp32s3_8048s050c` | ✓ | ✓ | — |
| `esp32s3_8048s070c` | ✓ | ✓ | — |
| `esp32s3_bzm_tft35_gt911` | ✓ | ✓ | — |
| `esp32s3_hmi43v3` | ✓ | ✓ | — |
| `esp32s3_zx3d50ce02s_usrc_4832` | ✓ | ✓ | — |
| `pibot_pendant_v1_0` | ✓ | ✓ | ✓ |

---

## Structures de données

### `control_family_t` — Famille d'entrée matérielle

Défini dans `control_types.h`. Classifie la source physique d'un événement de contrôle.

```c
typedef enum {
    CONTROL_FAMILY_BUTTONS      = 0, // Momentary push buttons (up to 3)
    CONTROL_FAMILY_SWITCH,           // 4-position rotary/toggle switch
    CONTROL_FAMILY_TOUCH,            // Touchscreen (reserved for future use)
    CONTROL_FAMILY_ENCODER,          // Rotary quadrature encoder
    CONTROL_FAMILY_POTENTIOMETER     // Analog potentiometer (ADC)
} control_family_t;
```

### `control_event_t` — Charge d'événement unifiée

Défini dans `control_event.h`. Cette structure est transmise comme pointeur `user_data` dans chaque appel à `lv_obj_send_event()` effectué par les callbacks de lecture du BSP. L'écran destinataire reconvertit les données de l'événement en `control_event_t *`.

```c
typedef struct {
    lv_indev_t        *indev;          // LVGL input device handle for this control
    uint32_t           btn_id;         // 0-based index: which button/switch position fired
    lv_indev_type_t    type;           // LVGL device type (BUTTON, ENCODER, POINTER…)
    control_family_t   family_id;      // Which hardware family fired this event
    int32_t            steps;          // Encoder: ±1 per detent; Potentiometer: 0–100 mapped
    uint32_t           press_duration; // Time button was held (ms); 0 for non-buttons
} control_event_t;
```

**Sémantique des champs par famille :**

| `family_id` | `btn_id` | `steps` | `press_duration` | Code d'événement LVGL envoyé |
|-------------|----------|---------|------------------|----------------------|
| `CONTROL_FAMILY_BUTTONS` | 0, 1, 2 | 0 | ms de maintien | `LV_EVENT_PRESSED` / `LV_EVENT_RELEASED` |
| `CONTROL_FAMILY_SWITCH` | 0–3 (position) | 0 | 0 | `LV_EVENT_SWITCH_PRESSED` / `LV_EVENT_SWITCH_RELEASED` |
| `CONTROL_FAMILY_ENCODER` | 0 | +1 (sens horaire) / -1 (sens anti-horaire) | 0 | `LV_EVENT_KEY` |
| `CONTROL_FAMILY_POTENTIOMETER` | 0 | 0–100 (ADC mappé) | 0 | `LV_EVENT_POTENTIOMETER_CHANGED` |
| `CONTROL_FAMILY_TOUCH` | — | — | — | Événements tactiles natifs LVGL (pas de `control_event_t`) |

### `snapshot_state_t` — État de capture d'écran *(`pibot_pendant_v1_0` uniquement)*

Défini dans `esp3d_snapshot.h`, compilé conditionnellement sous `#if ESP3D_SNAPSHOT_FEATURE`.

```c
typedef struct {
    FILE                *file;              // Open output file handle
    volatile bool        error;             // Error flag (set on I/O failure)
    uint32_t             expected_pixels;   // Total pixel count for the full capture
    volatile uint32_t    captured_pixels;   // Pixels written so far (volatile, atomic access)
    SemaphoreHandle_t    mutex;             // FreeRTOS mutex for concurrent access
    volatile bool        initialized;       // System initialised flag
    volatile bool        ongoing;           // Capture in progress (replaces .active)
} snapshot_state_t;

extern snapshot_state_t g_snapshot;
```

Cette structure est accédée à la fois par la tâche de rendu LVGL (Core 1) et par le code de gestion des instantanés. Les marqueurs `mutex` et `volatile` garantissent un accès concurrent sécurisé. Consultez la [documentation Factory App Snapshot](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/Snapshot%20system.md) pour la gestion du cycle de vie des instantanés.

---

## Événements LVGL personnalisés

Le module enregistre trois événements qui étendent l'ensemble d'événements intégré de LVGL. Comme ils sont enregistrés via `lv_event_register_id()` à l'exécution, ils reçoivent des identifiants situés hors de la plage réservée par LVGL et ne sont **jamais interceptés par l'acheminement natif des événements des widgets LVGL**.

| Variable globale | Enregistré par | Déclenché quand |
|-----------------|---------------|------------|
| `LV_EVENT_SWITCH_PRESSED` | `control_events_init()` | Un commutateur à 4 positions passe à une nouvelle position |
| `LV_EVENT_SWITCH_RELEASED` | `control_events_init()` | La position précédente du commutateur est relâchée |
| `LV_EVENT_POTENTIOMETER_CHANGED` | `control_events_init()` | La valeur ADC du potentiomètre dépasse le seuil de variation adaptatif |

Les trois sont déclarés `extern` dans `control_types.h` et initialisés à `LV_EVENT_ALL` (sentinelle) à la portée du module dans `control_types.c`. Des identifiants valides ne sont attribués qu'après l'exécution de `control_events_init()`.

> ⚠️ **Contrainte LVGL :** N'utilisez pas ces variables de code d'événement avant que `control_events_init()` ait été appelé. Leur valeur initiale `LV_EVENT_ALL` correspondrait à tous les événements et provoquerait une répartition incorrecte.

---

## Référence de l'API

### `control_events_init()`

```c
void control_events_init(void);
// Declared in: control_types.h
// Implemented in: control_types.c
```

**Enregistre les trois codes d'événement LVGL personnalisés.** Doit être appelé **après** `lv_init()` et **avant** que n'importe quel callback de lecture puisse se déclencher.

- Appelée sans condition depuis `board_init()` sur chaque carte dotée d'un écran (`#if ESP3D_DISPLAY_FEATURE`).
- Appelle en interne `lv_event_register_id()` trois fois, en stockant les codes retournés dans les variables globales `lv_event_code_t`.
- Ne doit être appelée qu'une seule fois par démarrage ; un nouvel appel entraînerait un double enregistrement et un gaspillage d'identifiants d'événements.

---

## Flux d'initialisation

```mermaid
sequenceDiagram
    participant App as Application (main.cpp)
    participant BI as board_init()
    participant HW as Initialisation du matériel physique
    participant LVGL as init_lvgl()
    participant CEI as control_events_init()

    App->>BI: board_init()
    BI->>HW: phy_buttons_configure() [si la fonctionnalité BUTTONS]
    BI->>HW: phy_encoder_configure() [si la fonctionnalité ENCODER]
    BI->>HW: phy_switch_configure() [si la fonctionnalité SWITCH]
    BI->>HW: phy_potentiometer_configure() [si la fonctionnalité POTENTIOMETER]
    BI->>LVGL: init_lvgl() → lv_init() + enregistre les callbacks indev
    BI->>CEI: control_events_init()
    Note over CEI: lv_event_register_id() × 3<br/>attribue LV_EVENT_SWITCH_PRESSED<br/>attribue LV_EVENT_SWITCH_RELEASED<br/>attribue LV_EVENT_POTENTIOMETER_CHANGED
    CEI-->>BI: retourne
    BI-->>App: ESP_OK
```

> ⚠️ **Contrainte d'ordre critique :** `control_events_init()` doit s'exécuter après `lv_init()`. Cela est garanti par la séquence d'appels de `board_init()`. L'appeler avant `lv_init()` produirait des identifiants d'événements indéfinis.

---

## Flux de données : entrée matérielle → écran LVGL

```mermaid
flowchart LR
    subgraph HW["Couche matériel"]
        PHY["Entrée physique<br/>(GPIO / ADC / PCNT)"]
    end

    subgraph BSP_CB["Rappels BSP (Cœur 1 - tâche LVGL)"]
        direction TB
        BCB["button_read_cb()"]
        ECB["encoder_read_cb()"]
        SCB["switch_read_cb()"]
        PCB["potentiometer_read_cb()"]
        TCB["touch_read_cb()"]
    end

    subgraph EVT["Construction de l'événement"]
        CET["control_event_t<br/>{indev, btn_id, type,<br/>family_id, steps,<br/>press_duration}"]
    end

    subgraph LVGL_E["Envoi LVGL"]
        SEND["lv_obj_send_event(<br/>active_screen,<br/>event_code,<br/>&control_event)"]
    end

    subgraph UI_S["Gestionnaire d'écran UI"]
        SCR["on_xxx_press() / on_xxx_release()<br/>encoder_event_handler()<br/>switch_event_cb()<br/>potentiometer_event_cb()"]
    end

    PHY -->|phy_buttons_read| BCB
    PHY -->|phy_encoder_read| ECB
    PHY -->|phy_switch_read| SCB
    PHY -->|phy_potentiometer_read| PCB
    PHY -->|pilote tactile| TCB

    BCB -->|PRESSED / RELEASED| CET
    ECB -->|KEY + steps| CET
    SCB -->|SWITCH_PRESSED / RELEASED| CET
    PCB -->|POTENTIOMETER_CHANGED| CET
    CET --> SEND
    SEND --> SCR
```

### Correspondance des codes d'événement

| Callback de lecture | Déclenchement de l'événement | Code d'événement LVGL envoyé |
|---------------|--------------|----------------------|
| `button_read_cb` | Appui détecté (front montant) | `LV_EVENT_PRESSED` |
| `button_read_cb` | Relâchement détecté (front descendant) | `LV_EVENT_RELEASED` (avec `press_duration`) |
| `encoder_read_cb` | Rotation détectée (bridage adaptatif) | `LV_EVENT_KEY` (un événement par crantage, 5 max par appel) |
| `switch_read_cb` | Position précédente relâchée | `LV_EVENT_SWITCH_RELEASED` |
| `switch_read_cb` | Nouvelle position enfoncée | `LV_EVENT_SWITCH_PRESSED` |
| `potentiometer_read_cb` | Variation ADC supérieure au seuil adaptatif | `LV_EVENT_POTENTIOMETER_CHANGED` |

---

## Intégration au gestionnaire d'activité

Tous les callbacks de lecture interagissent avec le gestionnaire d'activité (voir [Core Platform & Application Services](Core_Platform_and_Infrastructure.md)) via `activity_process_event()` avant de diffuser les événements. Cela met en œuvre la **logique de réveil de l'écran** :

- Si `activity_process_event()` renvoie `false`, l'entrée a été consommée comme un **événement de réveil** — aucun événement LVGL n'est dispatché pour cet appui/rotation.
- Si `true`, la distribution normale des événements LVGL se poursuit.
- Le callback de l'encodeur applique un **throttlage de 100 ms** sur les appels à `activity_process_event()` afin d'éviter des vérifications de réveil excessives pendant une rotation prolongée.

```mermaid
flowchart TD
    A["Entrée détectée"] --> B{"activity_process_event()"}
    B -->|"retourne false\n(réveil consommé)"| C["Supprimer l'événement LVGL\nmarquer le bouton comme consommé"]
    B -->|"retourne true\n(système déjà actif)"| D["Construire control_event_t\nlv_obj_send_event()"]
```

Le callback du bouton suit en plus un drapeau `button_consumed_for_wakeup[]` par index de bouton afin de supprimer l'événement de **relâchement** correspondant lorsque l'appui a été utilisé pour le réveil.

---

## PiBot Pendant : matrice de contrôle complète

La carte `pibot_pendant_v1_0` est la configuration la plus riche en entrées et sollicite simultanément toutes les valeurs de `control_family_t` :

```mermaid
graph LR
    subgraph Inputs["Entrées physiques (pibot_pendant_v1_0)"]
        B0["Bouton 0"] & B1["Bouton 1"] & B2["Bouton 2"]
        ENC["Encodeur rotatif"]
        SW0["Interrupteur pos 0"] & SW1["Interrupteur pos 1"] & SW2["Interrupteur pos 2"] & SW3["Interrupteur pos 3"]
        POT["Potentiomètre (ADC)"]
        TS["Écran tactile (XPT2046)"]
    end

    subgraph LVGL_I["Gestionnaires indev LVGL"]
        ID_B["indev bouton\n(CONTROL_FAMILY_BUTTONS)"]
        ID_E["indev encodeur\n(CONTROL_FAMILY_ENCODER)"]
        ID_S["indev interrupteur\n(CONTROL_FAMILY_SWITCH)"]
        ID_P["indev pointeur\n(CONTROL_FAMILY_POTENTIOMETER)"]
        ID_T["indev tactile\n(CONTROL_FAMILY_TOUCH)"]
    end

    B0 & B1 & B2 --> ID_B
    ENC --> ID_E
    SW0 & SW1 & SW2 & SW3 --> ID_S
    POT --> ID_P
    TS --> ID_T
```

### Vitesse adaptative de l'encodeur

Le callback de l'encodeur met en œuvre un **throttlage adaptatif à 4 niveaux** pour équilibrer la réactivité et la charge CPU sur le Core 1 :

| Temps écoulé depuis le dernier événement | Intervalle minimal appliqué | Cas d'usage |
|----------------------|-----------------------|----------|
| ≥ `ENCODER_SPEED_THRESHOLD_SLOW_MS` | 80 ms | Rotation lente et délibérée |
| ≥ `ENCODER_SPEED_THRESHOLD_NORMAL_MS` | 40 ms | Rotation normale |
| ≥ `ENCODER_SPEED_THRESHOLD_FAST_MS` | 20 ms | Rotation rapide |
| < seuil rapide | 10 ms | Rotation très rapide |

Une limite stricte de **5 événements par appel de callback** évite la surcharge de la tâche LVGL lors des rotations rapides.

### Seuil adaptatif du potentiomètre

Le callback du potentiomètre utilise un **seuil adaptatif sensible à la direction** (valeur ADC mappée sur 0–100) pour distinguer les changements intentionnels du bruit ADC :

| Condition | Seuil | Raison |
|-----------|-----------|--------|
| Après `POT_INACTIVITY_THRESHOLD_MS` de silence | `POT_WAKE_THRESHOLD_MAPPED` | Filtre le bruit ADC au repos pour éviter les réveils intempestifs |
| Inversion de direction détectée | 1 | Ultra-sensible lors d'une inversion (utilisation active) |
| Valeur descendante (100→0) | 2 | Plus réactif pour la diminution du override de vitesse d'avance CNC |
| Valeur ascendante (0→100) | 3 | Sensibilité normale |

---

## Diagramme d'interaction entre composants

```mermaid
graph TD
    subgraph BSP_CE["bsp_control_events (ce module)"]
        CTH["control_types.h\nénumération control_family_t\ndéclarations extern LV_EVENT_xxx\nprototype de control_events_init()"]
        CTC["control_types.c\nimplémentation de control_events_init()\nlv_event_register_id() × 3"]
        CEH["control_event.h\nstructure control_event_t"]
        SSH["esp3d_snapshot.h\nsnapshot_state_t\n(pibot_pendant_v1_0 uniquement)"]
    end

    subgraph BSP_BOARD["bsp_board_initialization"]
        BI["board_init()\nappelle control_events_init()\naprès lv_init()"]
        CB["Rappels de lecture\nbutton_read_cb()\nencoder_read_cb()\nswitch_read_cb()\npotentiometer_read_cb()"]
    end

    subgraph PHY["bsp_physical_inputs"]
        PHY_DRV["phy_buttons\nphy_encoder\nphy_switch\nphy_potentiometer"]
    end

    subgraph LVGL_LAYER["LVGL"]
        LVGL_INIT["lv_init()"]
        LVGL_REG["lv_event_register_id()"]
        LVGL_SEND["lv_obj_send_event()"]
    end

    subgraph UI["Écrans UI"]
        GENERIC["Écrans génériques\n(UI Framework)"]
        CNC_SCR["Écrans CNC\n(UI du firmware CNC)"]
    end

    CTH --> CEH
    CTH --> CTC
    LVGL_INIT -->|doit précéder| CTC
    CTC -->|enregistre les ID personnalisés| LVGL_REG

    BI -->|appelé après lv_init| CTC
    CB -->|lit le matériel via| PHY_DRV
    CB -->|construit| CEH
    CB -->|envoie l'événement via| LVGL_SEND

    LVGL_SEND --> GENERIC
    LVGL_SEND --> CNC_SCR
```

---

## Décisions de conception clés

### Pourquoi un `control_event_t` unifié ?

Plutôt que des structures distinctes par type d'entrée, une charge utile unique permet aux écrans d'enregistrer **un seul gestionnaire d'événements LVGL** et de dispatcher selon `family_id`. Cela maintient la couche UI découplée des spécificités matérielles et évite une divergence du code des écrans d'une carte à l'autre.

### Pourquoi des événements LVGL personnalisés pour le Switch et le potentiomètre ?

`LV_EVENT_PRESSED` et `LV_EVENT_RELEASED` sont interceptés et consommés par le système de widgets de LVGL (boutons, listes, etc.) avant d'être propagés à l'objet écran. Les codes d'événements personnalisés enregistrés via `lv_event_register_id()` contournent cette interception par les widgets — ils atteignent directement l'objet écran, ce qui permet aux événements du switch et du potentiomètre de piloter la logique au niveau de l'écran sans interférence.

### Pourquoi répliquer par carte au lieu d'utiliser un composant partagé ?

Le composant BSP de chaque carte est volontairement autonome. Le duo `control_types.h` / `control_event.h` est petit (aucune logique spécifique à la carte), ce qui rend la duplication peu coûteuse. Le système de build reste simple — le `CMakeLists.txt` de chaque carte ne configure que son propre composant BSP, sans dépendance entre cartes.

---

## Documentation associée

| Document | Relation |
|----------|-------------|
| [bsp_board_initialization](bsp_board_initialization.md) | Appelle `control_events_init()` depuis `board_init()` après l'init LVGL ; implémente les callbacks de lecture |
| [bsp (bsp_physical_inputs)](bsp.md) | Fournit les fonctions `phy_xxx_read()` utilisées par les callbacks de lecture |
| [UI Framework et écrans génériques](UI_Framework_and_Screens.md) | Les écrans reçoivent et traitent les `control_event_t` via les gestionnaires d'événements LVGL |
| [Écrans UI du firmware CNC](cnc_shared.md) | `switch_event_cb`, `encoder_event_handler`, `potentiometer_event_cb` traitent les événements de contrôle |
| [Plateforme centrale et services applicatifs](Core_Platform_and_Infrastructure.md) | `activity_manager` / `activity_process_event()` intégré dans tous les callbacks de lecture |
| [Architecture du système d'entrées](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) | Description de plus haut niveau de la stratégie de gestion des entrées |
| [Factory App — système de snapshot](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/Snapshot%20system.md) | Cycle de vie et détails d'utilisation de `snapshot_state_t` |
