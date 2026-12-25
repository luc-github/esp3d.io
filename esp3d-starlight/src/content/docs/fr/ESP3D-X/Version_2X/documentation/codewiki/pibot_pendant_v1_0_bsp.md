---
title: "PiBot Pendant v1.0 — Package de support de carte (BSP)"
---

# PiBot Pendant v1.0 — Package de support de carte (BSP)

Le module `pibot_pendant_v1_0_bsp` est la couche d'abstraction matérielle de la carte **PiBot CNC Pendant v1.0**. Il initialise chaque élément matériel du boîtier de commande — affichage, tactile, boutons physiques, encodeur rotatif, commutateur 4 positions, potentiomètre analogique, buzzer et rétroéclairage — et relie chaque périphérique au sous-système de périphériques d'entrée de LVGL afin que le reste du firmware puisse fonctionner à partir d'événements d'interface pur, sans rien savoir du matériel sous-jacent.

Parmi la famille des cartes prises en charge, il s'agit du BSP le plus riche en entrées : c'est la seule carte qui prend en charge simultanément un panneau tactile capacitif, des boutons-poussoirs physiques, un encodeur rotatif, un commutateur multi-positions et un potentiomètre analogique.

---

## Table des matières

1. [Fichiers du module](#1-fichiers-du-module)
2. [Aperçu du matériel](#2-aperçu-du-matériel)
3. [Architecture](#3-architecture)
4. [Détail des composants](#4-détails-des-composants)
   - 4.1 [board\_init.c — Initialisation principale](#41-board_initc--initialisation-principale)
   - 4.2 [control\_event.h — Structure d'événement unifiée](#42-control_eventh--structure-dévénement-unifiée)
   - 4.3 [control\_types.c — Enregistrement d'événements LVGL personnalisés](#43-control_typesc--enregistrement-dévénements-lvgl-personnalisés)
   - 4.4 [esp3d\_snapshot.h — État de capture d'écran](#44-esp3d_snapshoth--état-de-capture-décran)
5. [Séquence d'initialisation](#5-séquence-dinitialisation)
6. [Sous-systèmes d'entrée](#6-sous-systèmes-dentrée)
   - 6.1 [Tactile capacitif (FT6336U)](#61-toucher-capacitif-ft6336u)
   - 6.2 [Boutons physiques](#62-boutons-physiques)
   - 6.3 [Encodeur rotatif](#63-encodeur-rotatif)
   - 6.4 [Commutateur 4 positions](#64-commutateur-à-4-positions)
   - 6.5 [Potentiomètre analogique](#65-potentiomètre-analogique)
7. [Chaîne d'affichage](#7-chaîne-daffichage)
   - 7.1 [Flush LVGL et fin de DMA](#71-flush-lvgl-et-achèvement-du-dma)
   - 7.2 [Fonction de capture d'écran](#72-fonctionnalité-de-capture-décran)
8. [Intégration au gestionnaire d'activités](#8-intégration-au-gestionnaire-dactivité)
9. [Événements LVGL personnalisés](#9-événements-lvgl-personnalisés)
10. [Drapeaux de fonctionnalités](#10-flags-de-fonctionnalités)
11. [Dépendances](#11-dépendances)
12. [Modules associés](#12-modules-liés)

---

## 1. Fichiers du module

| Fichier | Rôle |
|------|---------|
| `boards/pibot_pendant_v1_0/components/bsp/board_init.c` | Initialisation principale de la carte ; tous les callbacks LVGL |
| `boards/pibot_pendant_v1_0/components/bsp/control_event.h` | `control_event_t` — charge utile unifiée pour tous les événements d'entrée |
| `boards/pibot_pendant_v1_0/components/bsp/control_types.c` | Enregistre les codes d'événement LVGL personnalisés à l'exécution |
| `boards/pibot_pendant_v1_0/components/bsp/esp3d_snapshot.h` | `snapshot_state_t` — structure d'état pour la capture d'écran |

---

## 2. Aperçu du matériel

| Périphérique | Composant / Interface | Drapeau de fonctionnalité |
|-----------|-----------------|--------------|
| Affichage | ILI9341 via SPI | `ESP3D_DISPLAY_FEATURE` |
| Rétroéclairage | PWM via `disp_backlight` | `ESP3D_BRIGHTNESS_CONTROL_FEATURE` |
| Tactile | FT6336U via I2C | `ESP3D_TOUCH_FEATURE` |
| Boutons physiques | 3 boutons GPIO via `phy_buttons` | `ESP3D_HARDWARE_BUTTONS_FEATURE` |
| Encodeur rotatif | Encodeur à quadrature via `phy_encoder` (PCNT) | `ESP3D_HARDWARE_ENCODER_FEATURE` |
| Commutateur 4 positions | 4 entrées GPIO via `phy_switch` | `ESP3D_HARDWARE_SWITCH_FEATURE` |
| Potentiomètre | ADC via `phy_potentiometer` | `ESP3D_HARDWARE_POTENTIOMETER_FEATURE` |
| Buzzer | PWM LEDC via `buzzer` (volume = rapport cyclique, `BUZZER_PWM_DUTY_PERCENT`) | `ESP3D_BUZZER_FEATURE` |

L'affichage ILI9341 utilise un bus SPI (pilote `disp_ili9341_spi`). Le contrôleur tactile capacitif FT6336U partage un bus I2C (`bus_i2c`) initialisé avec la paire de broches définie par `TOUCH_SDA_PIN` / `TOUCH_SCL_PIN` dans `board_config.h`.

---

## 3. Architecture

```mermaid
graph TD
    subgraph BSP["pibot_pendant_v1_0_bsp"]
        BI[board_init.c]
        CE[control_event.h]
        CT[control_types.c]
        SN[esp3d_snapshot.h]
    end

    subgraph HW_Drivers["Pilotes matériels"]
        ILI[disp_ili9341_spi]
        BL[disp_backlight]
        FT[touch_ft6336u]
        I2C[bus_i2c]
        PENC[phy_encoder]
        PBTN[phy_buttons]
        PSWI[phy_switch]
        PPOT[phy_potentiometer]
        BUZ[buzzer]
    end

    subgraph LVGL_Layer["Couche LVGL"]
        LDISP[lv_display]
        LINDEV_T[indev tactile]
        LINDEV_B[indev bouton]
        LINDEV_E[indev encodeur]
        LINDEV_S[indev commutateur]
        LINDEV_P[indev potentiomètre]
    end

    subgraph App["Couche applicative"]
        AM[activity_manager]
        UI[ESP3DXUi / UIManager]
        SCR[Écrans]
    end

    BI -->|configure| ILI
    BI -->|configure| BL
    BI -->|configure| FT
    BI -->|init bus I2C| I2C
    I2C --> FT
    BI -->|configure| PENC
    BI -->|configure| PBTN
    BI -->|configure| PSWI
    BI -->|configure| PPOT
    BI -->|configure| BUZ

    BI -->|lv_display_create| LDISP
    BI -->|lv_indev_create| LINDEV_T
    BI -->|lv_indev_create| LINDEV_B
    BI -->|lv_indev_create| LINDEV_E
    BI -->|lv_indev_create| LINDEV_S
    BI -->|lv_indev_create| LINDEV_P

    FT -.->|touch_ft6336u_read| LINDEV_T
    PBTN -.->|phy_buttons_read| LINDEV_B
    PENC -.->|phy_encoder_read| LINDEV_E
    PSWI -.->|phy_switch_read| LINDEV_S
    PPOT -.->|phy_potentiometer_read| LINDEV_P

    CE -->|type de charge utile| LINDEV_B
    CE -->|type de charge utile| LINDEV_E
    CE -->|type de charge utile| LINDEV_S
    CE -->|type de charge utile| LINDEV_P
    CT -->|enregistre les événements personnalisés| LVGL_Layer

    LINDEV_T -->|LV_EVENT_PRESSED| SCR
    LINDEV_B -->|LV_EVENT_PRESSED/RELEASED + control_event_t| SCR
    LINDEV_E -->|LV_EVENT_KEY + control_event_t| SCR
    LINDEV_S -->|LV_EVENT_SWITCH_PRESSED/RELEASED + control_event_t| SCR
    LINDEV_P -->|LV_EVENT_POTENTIOMETER_CHANGED + control_event_t| SCR

    BI -->|activity_manager_init| AM
    AM -.->|activity_process_event| LINDEV_T
    AM -.->|activity_process_event| LINDEV_B
    AM -.->|activity_process_event| LINDEV_E
    AM -.->|activity_process_event| LINDEV_S
    AM -.->|activity_process_event| LINDEV_P

    SN -.->|g_snapshot| BI

    UI -->|get_lvgl_display| BI
    UI -->|get_lvgl_lock| BI
    UI -->|get_touch_indev| BI
    UI -->|get_button_indev| BI
    UI -->|get_encoder_indev| BI
    UI -->|get_switch_indev| BI
    UI -->|get_potentiometer_indev| BI
```

---

## 4. Détails des composants

### 4.1 `board_init.c` — Initialisation principale

Ce seul fichier est le point d'entrée de tout le matériel du boîtier de commande. Il contient :

- **Statiques de niveau module** (tous protégés par des drapeaux de fonctionnalité) : `lvgl_display`, `lvgl_buf1/2`, `lvgl_tick_timer`, et un `lv_indev_t *` par périphérique d'entrée.
- **`board_init()`** — la seule fonction appelée par le firmware externe (via `board_init.h`). Elle exécute la séquence complète d'initialisation du matériel dans un ordre de dépendance strict (voir §5).
- **Pipeline de vidage LVGL** — `lvgl_flush_cb()` + `notify_lvgl_flush_ready()` (voir §7).
- **Cinq callbacks de lecture LVGL** — un par périphérique d'entrée (voir §6).
- **Fonctions d'accès** — `get_lvgl_display()`, `get_lvgl_lock()`, `get_touch_indev()`, etc., appelées par `ESP3DXUi` lors du démarrage de la tâche UI.

```c
// Public API exposed by board_init.c
esp_err_t      board_init(void);
const char    *board_get_name(void);
const char    *board_get_version(void);

lv_display_t  *get_lvgl_display(void);
_lock_t        *get_lvgl_lock(void);

lv_indev_t    *get_touch_indev(void);         // ESP3D_TOUCH_FEATURE
lv_indev_t    *get_button_indev(void);        // ESP3D_HARDWARE_BUTTONS_FEATURE
lv_indev_t    *get_encoder_indev(void);       // ESP3D_HARDWARE_ENCODER_FEATURE
lv_indev_t    *get_switch_indev(void);        // ESP3D_HARDWARE_SWITCH_FEATURE
lv_indev_t    *get_potentiometer_indev(void); // ESP3D_HARDWARE_POTENTIOMETER_FEATURE
```

### 4.2 `control_event.h` — Structure d'événement unifiée

Tous les périphériques d'entrée non tactiles (boutons, encodeur, commutateur, potentiomètre) transmettent les événements à l'écran LVGL actif au moyen d'une charge utile commune. Le pointeur vers cette structure est passé comme argument `user_data` de `lv_obj_send_event()`.

```c
typedef struct {
    lv_indev_t       *indev;          // LVGL indev handle that originated this event
    uint32_t          btn_id;         // Button/switch channel index (0-based)
    lv_indev_type_t   type;           // LV_INDEV_TYPE_BUTTON / ENCODER / POINTER
    control_family_t  family_id;      // Which physical input family
    int32_t           steps;          // Encoder clicks (+-1) or potentiometer mapped value (0-100)
    uint32_t          press_duration; // Milliseconds since the corresponding PRESSED event
} control_event_t;
```

`control_family_t` est déclaré dans `control_types.h` et énumère `CONTROL_FAMILY_BUTTONS`, `CONTROL_FAMILY_ENCODER`, `CONTROL_FAMILY_SWITCH`, `CONTROL_FAMILY_POTENTIOMETER`. Les écrans utilisent `family_id` pour distinguer quel périphérique physique a envoyé l'événement lorsque plusieurs indevs partagent le même code d'événement LVGL (par ex. les indevs bouton et commutateur lèvent tous deux `LV_EVENT_PRESSED`).

### 4.3 `control_types.c` — Enregistrement d'événements LVGL personnalisés

LVGL ne définit qu'un ensemble fixe de codes d'événement intégrés. Pour exprimer proprement les changements d'état du commutateur et du potentiomètre, trois codes supplémentaires sont enregistrés à l'exécution après `lv_init()` :

| Variable globale | Valeur au démarrage | Assignée par |
|----------------|---------------|-------------|
| `LV_EVENT_SWITCH_PRESSED` | `LV_EVENT_ALL` (sentinelle) | `lv_event_register_id()` |
| `LV_EVENT_SWITCH_RELEASED` | `LV_EVENT_ALL` | `lv_event_register_id()` |
| `LV_EVENT_POTENTIOMETER_CHANGED` | `LV_EVENT_ALL` | `lv_event_register_id()` |

`control_events_init()` est appelé à la fin de `init_lvgl()` (à l'intérieur de `board_init()`). Après cet appel, les trois variables globales contiennent des valeurs `lv_event_code_t` uniques qui peuvent être utilisées avec `lv_obj_add_event_cb()` et `lv_obj_send_event()` partout dans l'application. Voir §9 pour des exemples d'utilisation.

### 4.4 `esp3d_snapshot.h` — État de capture d'écran

Lorsque `ESP3D_SNAPSHOT_FEATURE` est activé, le callback de flush intercepte les données brutes de pixels que LVGL envoie à l'affichage et les accumule dans un fichier. Tout le sous-système de capture est coordonné par une seule structure globale :

```c
typedef struct {
    FILE                *file;             // Open file receiving pixel data
    volatile bool        error;            // Set on any write failure
    uint32_t             expected_pixels;  // Total pixels in one full frame
    volatile uint32_t    captured_pixels;  // Running count of pixels written
    SemaphoreHandle_t    mutex;            // Guards concurrent flush access
    volatile bool        initialized;      // Snapshot system ready
    volatile bool        ongoing;          // A capture is in progress
} snapshot_state_t;

extern snapshot_state_t g_snapshot;
```

Le drapeau `ongoing` est la seule condition : le callback de flush le vérifie de manière atomique avant de tenter de prendre le mutex. Les données de pixels sont écrites par blocs de 120 octets au maximum afin de rester dans la limite sûre du tampon de pile pour les cibles embarquées (voir les contraintes de mémoire dans CLAUDE.md). Lorsque `captured_pixels >= expected_pixels`, `ongoing` est remis à zéro, ce qui arrête la capture.

Reportez-vous au module ``lvgl_system`` pour l'API de capture de plus haut niveau (`esp3d_snapshot_deinit`).

---

## 5. Séquence d'initialisation

`board_init()` est exécuté une seule fois depuis le point d'entrée de l'application, avant le démarrage de la tâche UI LVGL. L'ordre est imposé par les dépendances matérielles.

```mermaid
flowchart TD
    A([board_init]) --> AM[activity_manager_init]
    AM --> BL["backlight_configure\n+ backlight_set(0)"]
    BL --> DISP[ili9341_spi_configure]
    DISP --> TOUCH["init_touch_controller\nbus_i2c_init -> touch_ft6336u_configure"]
    TOUCH --> BTN[phy_buttons_configure]
    BTN --> ENC[phy_encoder_configure]
    ENC --> SWI[phy_switch_configure]
    SWI --> POT[phy_potentiometer_configure]
    POT --> BUZ[buzzer_configure]
    BUZ --> LVGL[init_lvgl]

    subgraph init_lvgl["init_lvgl()"]
        L1[lv_init] --> L2[lv_display_create]
        L2 --> L3["heap_caps_malloc buf1\n+/- buf2 avec MALLOC_CAP_DMA"]
        L3 --> L4["lv_display_set_buffers\nLV_DISPLAY_RENDER_MODE_PARTIAL"]
        L4 --> L5[lv_display_set_flush_cb --> lvgl_flush_cb]
        L5 --> L6["esp_timer_create\nincrease_lvgl_tick à LVGL_TICK_PERIOD_MS"]
        L6 --> L7["esp_lcd_panel_io_register_event_callbacks\n-> notify_lvgl_flush_ready"]
        L7 --> L8["lv_indev_create x5\ntactile / bouton / encodeur / commutateur / potentiomètre"]
        L8 --> L9[control_events_init]
    end

    LVGL --> DONE([Initialisation terminée])

    style AM fill:#e8f4f8
    style LVGL fill:#f0f7e6
    style init_lvgl fill:#f0f7e6
    style DONE fill:#d4edda
```

**Gestion des échecs** : chaque étape vérifie `ret != ESP_OK` et retourne immédiatement avec un journal d'erreur. L'appelant (`ESP3DX::begin()`) est responsable de l'arrêt du démarrage si l'initialisation de la carte échoue.

**Le rétroéclairage** est mis à 0 avant l'initialisation de l'affichage afin que l'utilisateur ne voie jamais de données aberrantes sur le panneau pendant la séquence d'initialisation. Il est remonté au niveau de luminosité configuré plus tard par la couche d'interface, une fois le premier écran rendu.

---

## 6. Sous-systèmes d'entrée

Tous les périphériques d'entrée sont interrogés par le timer interne de LVGL via leurs callbacks de lecture enregistrés. La période d'interrogation de chaque indev utilise la période de rafraîchissement par défaut de LVGL **sauf** pour l'indev tactile, dont le timer est explicitement raccourci à **10 ms** afin de réduire le risque de manquer des cycles appui/relâchement rapides.

### 6.1 Toucher capacitif (FT6336U)

**Callback** : `touch_read_cb()`  
**Type LVGL** : `LV_INDEV_TYPE_POINTER`  
**Période d'interrogation** : 10 ms (remplace la valeur par défaut)

Le callback implémente une détection de front afin d'éviter de saturer LVGL avec des transitions pressé/relâché répétées :

```mermaid
stateDiagram-v2
    [*] --> Released

    Released --> WakeUp : pressé ET activity_process_event() == false
    Released --> Pressed : pressé ET activity_process_event() == true

    WakeUp --> ConsumedHold : toujours pressé (signaler RELEASED à LVGL)
    ConsumedHold --> Released : relâché - ignorer la libération

    Pressed --> Pressed : toujours pressé (signaler la position à chaque interrogation)
    Pressed --> Released : relâché - activity_process_event()
```

- **Cycle de réveil** : le tout premier toucher après l'expiration du délai d'extinction de l'écran est consommé (signalé comme `RELEASED` à LVGL) afin qu'il se contente de réveiller l'écran et ne soit jamais transmis à l'application comme une action UI.
- **Rapport de position** : tant que le doigt est maintenu, les coordonnées sont transmises à LVGL à chaque cycle d'interrogation.

### 6.2 Boutons physiques

**Callback** : `button_read_cb()` **Type LVGL** : `LV_INDEV_TYPE_BUTTON` **Canaux** : 3 (indices 0, 1, 2)

Ordre de traitement dans un appel de callback : **toutes les transitions vers l'état relâché sont traitées avant les transitions vers l'état appuyé**. Cela évite le cas limite où un bouton qui passe de relâché à appuyé dans le même cycle d'interrogation déclenche son appui avant son relâchement.

Each button:
- Reçoit son propre `control_event_t` avec `family_id = CONTROL_FAMILY_BUTTONS` et `btn_id = i`.
- Accumule `press_duration` (ms) entre le début de l'appui et le relâchement.
- Achemine les événements directement vers l'écran actif via `lv_obj_send_event(active_screen, LV_EVENT_PRESSED/RELEASED, &button_events[i])`.
- Applique la même logique de consommation au réveil que le tactile : le premier appui après une inactivité est consommé.

Le pointeur d'écran actif est validé avant chaque diffusion d'événement ; si l'écran est détruit en cours de callback, l'événement est ignoré silencieusement avec un message de log.

### 6.3 Encodeur rotatif

**Callback** : `encoder_read_cb()` **Type LVGL** : `LV_INDEV_TYPE_ENCODER` **Direction** : inversible par logiciel via `ENCODER_INVERT_ROTATION`

L'encodeur utilise un **algorithme de vitesse adaptative** pour équilibrer la réactivité et la surcharge de LVGL :

```mermaid
flowchart LR
    R["phy_encoder_read\nclicks != 0"] --> WAKE{"activity_process_event\nevery 100 ms?"}
    WAKE -- "wake-up" --> IGN["ignore\ndata.state = RELEASED"]
    WAKE -- "normal" --> DELTA["measure\ntime_since_last (ms)"]

    DELTA --> TH{"compare to\nspeed thresholds"}
    TH -- "< 10 ms" --> SKIP["skip - too fast"]
    TH -- ">= SLOW_MS" --> I80["min_interval = 80 ms"]
    TH -- ">= NORMAL_MS" --> I40["min_interval = 40 ms"]
    TH -- ">= FAST_MS" --> I20["min_interval = 20 ms"]
    TH -- "< FAST_MS" --> I10["min_interval = 10 ms"]

    I80 --> SEND["Send up to 5 LV_EVENT_KEY events\nper callback\nsteps = +-1"]
    I40 --> SEND
    I20 --> SEND
    I10 --> SEND
```

La notification d'activité est limitée à une fois par 100 ms afin d'empêcher le blocage du callback lors de rotations fréquentes de l'encodeur.

Chaque événement envoyé à l'écran actif transporte un `control_event_t` avec :
- `family_id = CONTROL_FAMILY_ENCODER`
- `steps = +1` (sens horaire) ou `-1` (sens antihoraire)
- `type = LV_INDEV_TYPE_ENCODER`

### 6.4 Commutateur à 4 positions

**Callback** : `switch_read_cb()`  
**Type LVGL** : `LV_INDEV_TYPE_BUTTON` (4 canaux virtuels)  
**Événements personnalisés** : `LV_EVENT_SWITCH_PRESSED`, `LV_EVENT_SWITCH_RELEASED`

Le commutateur modélise un sélecteur rotatif exclusif : une seule position peut être active à la fois. Le pilote (`phy_switch_read`) renvoie `ESP_ERR_INVALID_RESPONSE` pour les états multi-positions physiquement impossibles (erreur de câblage matériel ou rebond de contact). Ces états sont silencieusement ignorés et **ne déclenchent pas le gestionnaire d'activité**, ce qui évite les réveils intempestifs.

Traitement : les transitions de relâchement sont déclenchées avant les transitions d'appui (même schéma que pour les boutons). Les événements sont transmis directement à l'écran actif :

```c
lv_obj_send_event(active_screen, LV_EVENT_SWITCH_PRESSED,  &switch_events[i]);
lv_obj_send_event(active_screen, LV_EVENT_SWITCH_RELEASED, &switch_events[i]);
```

La charge utile `control_event_t` transporte `btn_id = i` (0–3) et `family_id = CONTROL_FAMILY_SWITCH`.

### 6.5 Potentiomètre analogique

**Callback** : `potentiometer_read_cb()`  
**Type LVGL** : `LV_INDEV_TYPE_POINTER` (réutilisé pour une valeur analogique)  
**Événement personnalisé** : `LV_EVENT_POTENTIOMETER_CHANGED`  
**Plage mappée** : 0–100 (à partir de la valeur brute ADC 0–4095)

L'ADC du potentiomètre est bruité, le callback applique donc un schéma de **seuil adaptatif** :

| Condition | Seuil |
|-----------|-----------|
| Inactif depuis plus de `POT_INACTIVITY_THRESHOLD_MS` | `POT_WAKE_THRESHOLD_MAPPED` (élevé — supprime le bruit ADC) |
| Changement de direction détecté (utilisation active) | 1 (ultra-sensible) |
| Valeur décroissante (utilisation active) | 2 |
| Valeur croissante (utilisation active) | 3 |

Un **horodatage de la dernière activité** indique le moment où le potentiomètre a produit un vrai changement pour la dernière fois. Si aucun vrai changement ne se produit dans `POT_INACTIVITY_THRESHOLD_MS`, le seuil revient à la valeur élevée de suppression du bruit, afin que le tremblement de l'ADC à l'arrêt ne réveille pas l'écran de façon répétée.

Lors du premier appel, `initialization_done` verrouille la valeur courante afin qu'il n'y ait aucun saut au démarrage.

Le champ `control_event_t.steps` transporte la **valeur mappée (0–100)**, et non un delta. Les écrans qui reçoivent `LV_EVENT_POTENTIOMETER_CHANGED` lisent `.steps` comme la position absolue du potentiomètre.

---

## 7. Chaîne d'affichage

### 7.1 Flush LVGL et achèvement du DMA

```mermaid
sequenceDiagram
    participant LVGL as Noyau LVGL
    participant FCB as lvgl_flush_cb
    participant SNAP as Logique de capture
    participant LCD as esp_lcd_panel_draw_bitmap
    participant DMA as SPI DMA
    participant RCMPL as notify_lvgl_flush_ready

    LVGL->>FCB: lvgl_flush_cb(disp, area, px_map)
    FCB->>SNAP: si g_snapshot.ongoing -> écrire les pixels dans un fichier (blocs <= 120 o)
    FCB->>FCB: lv_draw_sw_rgb565_swap (si DISPLAY_SWAP_COLOR_FLAG)
    FCB->>LCD: esp_lcd_panel_draw_bitmap(x1, y1, x2+1, y2+1, px_map)
    LCD->>DMA: Transfert SPI DMA
    DMA-->>RCMPL: IRQ on_color_trans_done
    RCMPL-->>LVGL: lv_display_flush_ready(disp)
```

`lv_display_flush_ready()` est appelé **uniquement** depuis `notify_lvgl_flush_ready()` (le callback de fin de transfert DMA SPI enregistré via `esp_lcd_panel_io_register_event_callbacks()`), jamais directement depuis `lvgl_flush_cb()`. Cela garantit que LVGL attend la fin du traitement matériel avant de démarrer le cycle de rendu suivant.

`DISPLAY_SWAP_COLOR_FLAG` est une constante de compilation dans `board_config.h`. Lorsqu'elle est définie, l'ordre des octets RGB565 est inversé avant le transfert DMA afin de correspondre à l'ordre des octets natif de l'ILI9341.

### 7.2 Fonctionnalité de capture d'écran

Lorsque `ESP3D_SNAPSHOT_FEATURE` est activé, `lvgl_flush_cb()` intercepte les données de pixels avant qu'elles n'atteignent le bus SPI. L'instantané est accumulé au fil de plusieurs appels de flush (LVGL vide des zones partielles en mode `LV_DISPLAY_RENDER_MODE_PARTIAL`) jusqu'à ce que `captured_pixels >= expected_pixels`.

Key constraints:

- **Taille de bloc** : les données de pixels sont écrites par blocs d'au plus 120 octets afin de rester dans la limite sûre du tampon de pile pour les cibles embarquées.
- **Mutex** : un accès à `g_snapshot.mutex` est tenté avec un délai d'attente nul (`xSemaphoreTake(..., 0)`). Si le mutex est indisponible, le flush se poursuit sans écriture, ce qui laisse LVGL débloqué.
- **Reprise d'erreur** : tout échec de `fwrite` définit `g_snapshot.error = true` et `g_snapshot.ongoing = false`, ce qui termine proprement la capture sans affecter le pipeline d'affichage.
- **Format de pixel** : déduit de `sizeof(lv_color_t)` à l'exécution — 2 octets pour RGB565, 4 octets pour ARGB8888.

---

## 8. Intégration au gestionnaire d'activité

Les cinq callbacks d'entrée interrogent le **gestionnaire d'activité** avant de traiter le moindre événement. Cela crée un mécanisme unifié de réveil de l'écran pour tous les types d'entrée.

```mermaid
flowchart TD
    INPUT["Input event detected\n(touch / button / encoder / switch / potentiometer)"] --> APE["activity_process_event()"]

    APE -- "returns true\n(system already active)" --> NORMAL["Forward event to LVGL\nas normal UI event"]
    APE -- "returns false\n(system was sleeping / just woke up)" --> CONSUME["Consume event\n(report RELEASED to LVGL)\ndo NOT forward to UI"]

    CONSUME --> WAKE["Screen wakes\nfirst input silently discarded"]
    NORMAL --> UI["Active screen receives event"]
```

Chaque type d'entrée a une limitation de la vérification d'activité légèrement différente :

| Entrée | Quand `activity_process_event()` est appelé |
|-------|------------------------------------------|
| Toucher | À chaque transition d'appui (non pressé à pressé) |
| Boutons | À chaque transition d'appui ; au relâchement si l'appui n'était pas un réveil |
| Encodeur | Au plus une fois par fenêtre de 100 ms |
| Commutateur | À chaque transition d'appui valide ; les états invalides (multi-positions) l'ignorent complètement |
| Potentiomètre | Seulement lorsqu'un vrai changement au-dessus du seuil adaptatif est détecté |

Consultez [`activity_manager`](esp3d_activity_manager.md) pour les détails d'implémentation de `activity_manager_init()` et `activity_process_event()`.

---

## 9. Événements LVGL personnalisés

Ce BSP enregistre trois codes d'événement LVGL absents de tous les autres BSP de cartes du projet :

| Code d'événement | Déclencheur | Charge utile (`user_data`) |
|-----------|---------|----------------------|
| `LV_EVENT_SWITCH_PRESSED` | Le canal du commutateur passe à actif | `control_event_t *` avec `family_id = CONTROL_FAMILY_SWITCH`, `btn_id = 0..3` |
| `LV_EVENT_SWITCH_RELEASED` | Le canal du commutateur passe à inactif | Idem |
| `LV_EVENT_POTENTIOMETER_CHANGED` | Le potentiomètre franchit le seuil adaptatif | `control_event_t *` avec `steps = 0..100` |

Ces codes sont enregistrés par `control_events_init()` à l'aide de `lv_event_register_id()`, qui renvoie des entiers uniques au-delà de `LV_EVENT_LAST`. Les variables globales sont déclarées `extern` dans `control_types.h` et visibles par tous les écrans.

**Utilisation dans les écrans :**

```c
// Register in a screen's create() function
lv_obj_add_event_cb(screen_obj, my_handler, LV_EVENT_SWITCH_PRESSED,       NULL);
lv_obj_add_event_cb(screen_obj, my_handler, LV_EVENT_POTENTIOMETER_CHANGED, NULL);

// In the handler
void my_handler(lv_event_t *e) {
    control_event_t *ctrl = (control_event_t *)lv_event_get_user_data(e);

    if (ctrl->family_id == CONTROL_FAMILY_SWITCH) {
        uint32_t position = ctrl->btn_id;   // 0-3
    }
    if (ctrl->family_id == CONTROL_FAMILY_POTENTIOMETER) {
        int32_t value = ctrl->steps;        // 0-100
    }
}
```

Principaux consommateurs de ces événements : [`cnc_shared_screens`](cnc_shared.md) (`jog_screen`, `status_screen`, `macros_screen`).

---

## 9b. Modifications de la carte a14

| Fichier | Modification |
|---|---|
| `board_config.h` | `BUZZER_PWM_DUTY_PERCENT` = 15 (rapport cyclique de la tonalité = volume, 1–50 %, 50 = le plus fort). Abaissé depuis 50 : les pics de courant de l'amplificateur SC8002B lors de bips rapides et répétés sont suspectés de provoquer des réinitialisations BROWNOUT (2026-11-01, non confirmé sur le matériel). |
| `buzzer_def.h` | `.duty_percent = BUZZER_PWM_DUTY_PERCENT` passé à `buzzer_configure()` (voir [bsp_buzzer.md](bsp_buzzer.md)). |
| `tasks_def.h` | `STREAM_TASK_PRIORITY` 0 → **13**. À la priorité 0, la vidange TX (dernier maillon de chaque jog et de chaque commande) ne s'exécutait que dans le temps laissé par LVGL (15) et l'hôte gcode (14) sur le cœur 1 : 10–40 ms de latence d'ordonnancement par jog ont été mesurées, et jusqu'à 500 ms de plus lorsque la boucle de réessai UART se mettait en route. 13 le maintient en dessous de l'hôte et de LVGL tout en restant ordonçable juste après eux ; la tâche dort toujours 10 ms par boucle, elle ne peut donc pas affamer les autres (audit de latence 2026-10-17, risque B2). |
| `lv_conf.h` | Regénéré pour LVGL 9.6 (avec `CONFIG_LV_CONF_SKIP=n` dans les fichiers sdkconfig, voir [Board_Support_Packages.md](Board_Support_Packages.md)). |

La répartition des partitions de 8 Mo du PiBot (emplacements d'application de 3 Mo, `ui_resources` à 0x620000, factory à 0x780000) est décrite dans [Board_Support_Packages.md](Board_Support_Packages.md).

---

## 10. Flags de fonctionnalités

Tout le matériel optionnel est contrôlé par des flags de compilation définis dans `board_config.h` (ou `sdkconfig`). Le BSP compile proprement avec n'importe quelle combinaison :

| Flag | Protège |
|------|--------|
| `ESP3D_DISPLAY_FEATURE` | L'ensemble de l'affichage et du sous-système LVGL |
| `ESP3D_BRIGHTNESS_CONTROL_FEATURE` | L'initialisation du PWM du rétroéclairage |
| `ESP3D_TOUCH_FEATURE` | `init_touch_controller`, `touch_read_cb`, `touch_indev` |
| `ESP3D_HARDWARE_BUTTONS_FEATURE` | `button_read_cb`, `button_indev` |
| `ESP3D_HARDWARE_ENCODER_FEATURE` | `encoder_read_cb`, `encoder_indev` |
| `ESP3D_HARDWARE_SWITCH_FEATURE` | `switch_read_cb`, `switch_indev`, `LV_EVENT_SWITCH_*` |
| `ESP3D_HARDWARE_POTENTIOMETER_FEATURE` | `potentiometer_read_cb`, `potentiometer_indev`, `LV_EVENT_POTENTIOMETER_CHANGED` |
| `ESP3D_BUZZER_FEATURE` | `buzzer_configure` |
| `ESP3D_SNAPSHOT_FEATURE` | Le bloc snapshot à l'intérieur de `lvgl_flush_cb` et `snapshot_state_t` |
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG` | Alloue `lvgl_buf2` (double tampon DMA) |
| `ENCODER_INVERT_ROTATION` |Inverse le sens horaire/antihoraire de l'encodeur |

Les combinaisons de variantes de build sont gérées par [`pibot_pendant_v1_0_build`](pibot_pendant_v1_0_build_scripts.md).

---

## 11. Dépendances

```mermaid
graph LR
    BSP[pibot_pendant_v1_0_bsp]

    BSP --> ILI9341["disp_ili9341_spi\ndisplay_drivers_spi"]
    BSP --> BACKLIGHT["disp_backlight\ndisplay_drivers_spi"]
    BSP --> FT6336["touch_ft6336u\ntouch_drivers"]
    BSP --> I2C["bus_i2c\ncommunication_bus_drivers"]
    BSP --> ENCODER["phy_encoder\nphysical_input_drivers"]
    BSP --> BUTTONS["phy_buttons\nphysical_input_drivers"]
    BSP --> SWITCH["phy_switch\nphysical_input_drivers"]
    BSP --> POTENT["phy_potentiometer\nphysical_input_drivers"]
    BSP --> BUZZER["buzzer\nbuzzer_driver"]
    BSP --> ACT[activity_manager]
    BSP --> LVGL["lvgl\nlvgl_system"]
    BSP --> ESP_LCD["esp_lcd\nESP-IDF"]
    BSP --> ESP_TIMER["esp_timer\nESP-IDF"]
    BSP --> FREERTOS["FreeRTOS\nESP-IDF"]
```

| Dépendance | Rôle |
|-----------|---------|
| [`display_drivers_spi`](display_drivers_spi.md) | Pilote de panneau SPI ILI9341 et pilote de rétroéclairage |
| [`touch_drivers`](touch_drivers.md) | Pilote tactile capacitif FT6336U |
| [`communication_bus_drivers`](bus_drivers.md) | Initialisation partagée du bus I2C pour le contrôleur tactile |
| [`physical_input_drivers`](physical_input.md) | Encodeur (PCNT), boutons GPIO, commutateur 4 positions, potentiomètre (ADC) |
| [`buzzer_driver`](buzzer.md) | Sortie de tonalité du buzzer |
| [`activity_manager`](esp3d_activity_manager.md) | Gestion du délai d'extinction de l'écran et du réveil |
| ``lvgl_system`` | Noyau LVGL, affichage, indev, événements et sous-systèmes de minuterie |
| `esp_lcd` (ESP-IDF) | Abstraction des E/S du panneau LCD et callbacks de fin de transfert DMA |
| `esp_timer` (ESP-IDF) | Minuterie de tick haute résolution qui pilote `lv_tick_inc` |
| `FreeRTOS` (ESP-IDF) | Mutex `SemaphoreHandle_t` utilisé dans l'état du snapshot |

---

## 12. Modules liés

| Module | Relation |
|--------|-------------|
| [`pibot_pendant_v1_0_factory_app`](pibot_pendant_v1_0_factory_app.md) | Application de test d'usine pour le même matériel ; utilise son propre pilote ILI9341 allégé (`ili9341.c`) sans LVGL |
| [`pibot_pendant_v1_0_bootloader`](pibot_pendant_v1_0_bootloader.md) | Bootloader personnalisé avec récupération OTA déclenchée par bouton (`is_button_pressed`, `backup_and_erase_otadata`, `beep_confirm`) |
| [`pibot_pendant_v1_0_build`](pibot_pendant_v1_0_build_scripts.md) | Scripts de build (`build_one.py`, `variants.py`, `common.py`) qui contrôlent les flags de fonctionnalités compilés |
| [`bsp`](bsp.md) | Tous les autres BSP de cartes — référence pour comprendre ce qui est commun (tactile, affichage, boutons) par rapport à ce qui est propre à cette carte (encodeur, commutateur, potentiomètre) |
| [`cnc_shared_screens`](cnc_shared.md) | Principal consommateur de `LV_EVENT_SWITCH_PRESSED`, `LV_EVENT_POTENTIOMETER_CHANGED` et de la charge utile `control_event_t` |
| ``lvgl_system`` | Possède `esp3d_snapshot_deinit()` et `lv_timer_pause_all/resume_all`, utilisés avec la fonctionnalité de capture de snapshot |
| [`activity_monitoring`](activity_monitoring.md) | Surveillance de l'activité côté UI qui complète l'intégration du `activity_manager` côté BSP |


## Documents de conception (dépôt)

- [pibot-cnc-pendant-hardware-documentation.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/hardware/pibot-cnc-pendant-hardware-documentation.md)
