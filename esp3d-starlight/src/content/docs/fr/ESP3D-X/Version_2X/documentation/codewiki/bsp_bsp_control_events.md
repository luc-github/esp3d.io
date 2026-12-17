---
title: "Événements de contrôle BSP"
---

# Événements de contrôle BSP

## Vue d'ensemble

Le module **Événements de contrôle BSP** définit le système unifié de types d'événements utilisé par tous les pilotes d'entrée matériel de niveau carte pour communiquer avec la couche UI LVGL. Il fournit un vocabulaire partagé — types, structures d'événements et identifiants d'événements personnalisés — qui fait le lien entre les commandes matérielles physiques (boutons, encodeurs, commutateurs, potentiomètres, tactile) et les gestionnaires d'événements d'écran LVGL. Chaque carte prise en charge qui possède des entrées physiques contient sa propre copie de ce module, propre à la carte, à l'intérieur de son composant BSP.

La carte `pibot_pendant_v1_0` héberge en plus `esp3d_snapshot.h`, un en-tête compagnon qui suit l'état de capture de trame d'affichage pendant les captures d'écran.

---

## Architecture du module

```mermaid
graph TD
    subgraph BSP["Couche BSP (par carte)"]
        CT["control_types.h<br/><i>énumération control_family_t</i><br/><i>déclarations d'événements personnalisés</i>"]
        CTIMPL["control_types.c<br/><i>control_events_init()</i>"]
        CE["control_event.h<br/><i>structure control_event_t</i>"]
        SNAP["esp3d_snapshot.h<br/><i>snapshot_state_t</i><br/>(pibot_pendant_v1_0 uniquement)"]
    end

    subgraph PHYS["Pilotes d'entrées physiques"]
        BTN["phy_buttons"]
        ENC["phy_encoder"]
        SW["phy_switch"]
        POT["phy_potentiometer"]
        TCH["touch_*"]
    end

    subgraph BINIT["Initialisation de la carte (board_init.c)"]
        BCB["button_read_cb()"]
        ECB["encoder_read_cb()"]
        SCB["switch_read_cb()"]
        PCB["potentiometer_read_cb()"]
        TKCB["touch_read_cb()"]
        FLUSH["lvgl_flush_cb()"]
    end

    subgraph LVGL["Système d'événements LVGL"]
        REG["lv_event_register_id()"]
        SEND["lv_obj_send_event()"]
        SCR["Objet d'écran actif"]
    end

    CT --> CE
    CT --> CTIMPL
    CTIMPL -->|"s'enregistre à l'exécution"| REG
    REG -->|"attribue des ID à"| LV_EVT["LV_EVENT_SWITCH_PRESSED<br/>LV_EVENT_SWITCH_RELEASED<br/>LV_EVENT_POTENTIOMETER_CHANGED"]

    PHYS --> BINIT
    CE --> BCB
    CE --> ECB
    CE --> SCB
    CE --> PCB

    BCB -->|"LV_EVENT_PRESSED/RELEASED + control_event_t"| SEND
    ECB -->|"LV_EVENT_KEY + control_event_t"| SEND
    SCB -->|"LV_EVENT_SWITCH_PRESSED/RELEASED + control_event_t"| SEND
    PCB -->|"LV_EVENT_POTENTIOMETER_CHANGED + control_event_t"| SEND
    TKCB -->|"LV_INDEV_STATE_PRESSED/RELEASED"| LVGL

    SEND --> SCR

    SNAP -->|"consommé par"| FLUSH

    style SNAP fill:#ffe0b2,stroke:#e65100
    style LV_EVT fill:#e8f5e9,stroke:#2e7d32
```

---

## Fichiers

| Fichier | Périmètre carte | Objectif |
|---|---|---|
| `boards/*/components/bsp/control_types.h` | Toutes les cartes avec entrées | Enum `control_family_t` + déclarations extern d'événements personnalisés |
| `boards/*/components/bsp/control_types.c` | Toutes les cartes avec entrées | Implémentation de `control_events_init()` |
| `boards/*/components/bsp/control_event.h` | Toutes les cartes avec entrées | Définition de la structure `control_event_t` |
| `boards/pibot_pendant_v1_0/components/bsp/esp3d_snapshot.h` | PiBot Pendant V1.0 uniquement | `snapshot_state_t` pour la capture de trame d'affichage |

Le module est répliqué par carte (non partagé entre les cartes). Toutes les cartes contiennent un contenu identique ; l'identité de la carte n'est indiquée que dans le commentaire d'en-tête du fichier.

---

## Couverture des cartes

| Carte | control_event.h | control_types.c | esp3d_snapshot.h |
|---|:---:|:---:|:---:|
| `pibot_pendant_v1_0` | ✓ | ✓ | ✓ |
| `esp32s3_8048s070c` | ✓ | ✓ | — |
| `esp32s3_hmi43v3` | ✓ | ✓ | — |
| `esp32s3_zx3d50ce02s_usrc_4832` | ✓ | ✓ | — |
| `esp32s3_bzm_tft35_gt911` | ✓ | ✓ | — |
| `esp32s3_4827s043c` | ✓ | ✓ | — |
| `esp32s3_8048s043c` | ✓ | ✓ | — |
| `esp32s3_8048s050c` | ✓ | ✓ | — |
| `esp32s3_8048_touch_lcd_7` | ✓ | ✓ | — |
| `esp32_2432s028r` | ✓ | ✓ | — |
| `esp32_3248s035c` | ✓ | ✓ | — |
| `esp32_3248s035r` | ✓ | ✓ | — |
| `dlc32_max_lcd` | ✓ | — | — |
| `fysetc_wifi_pro` | — | — | — |

---

## Référence des types

### `control_family_t` — Classificateur de famille de périphérique d'entrée

Défini dans `control_types.h`. Identifie la famille matérielle à l'origine d'un événement de contrôle.

```c
typedef enum {
    CONTROL_FAMILY_BUTTONS      = 0, // Physical push buttons
    CONTROL_FAMILY_SWITCH,           // Multi-position rotary/toggle switch
    CONTROL_FAMILY_TOUCH,            // Touchscreen (reserved, future use)
    CONTROL_FAMILY_ENCODER,          // Incremental rotary encoder
    CONTROL_FAMILY_POTENTIOMETER     // Analog potentiometer
} control_family_t;
```

| Valeur | Numérique | Description |
|---|---|---|
| `CONTROL_FAMILY_BUTTONS` | 0 | Boutons-poussoirs physiques (jusqu'à 3 sur PiBot Pendant) |
| `CONTROL_FAMILY_SWITCH` | 1 | Commutateur rotatif/bascule à 4 positions |
| `CONTROL_FAMILY_TOUCH` | 2 | Écran tactile (réservé pour une extension future) |
| `CONTROL_FAMILY_ENCODER` | 3 | Encodeur rotatif incrémental avec sens et nombre de pas |
| `CONTROL_FAMILY_POTENTIOMETER` | 4 | Potentiomètre analogique mappé sur la plage 0–100 |

---

### `control_event_t` — Charge utile unifiée de l'événement de contrôle

Défini dans `control_event.h`. Transporté comme pointeur `user_data` de chaque événement LVGL d'origine contrôle. Les écrans reçoivent cette structure dans leurs callbacks d'événement afin de déterminer quelle commande s'est déclenchée, de quel type, et avec quelle valeur.

```c
typedef struct {
    lv_indev_t       *indev;          // LVGL input device handle
    uint32_t          btn_id;         // Index of the button/position within its family
    lv_indev_type_t   type;           // LVGL indev type (BUTTON, ENCODER, POINTER…)
    control_family_t  family_id;      // Hardware family (see control_family_t)
    int32_t           steps;          // Encoder: ±1 per click; 0 for non-encoder inputs
    uint32_t          press_duration; // Duration of press in milliseconds (0 if not applicable)
} control_event_t;
```

| Champ | Type | Description |
|---|---|---|
| `indev` | `lv_indev_t *` | Poignée vers le périphérique d'entrée LVGL qui a généré l'événement. Définie au moment du callback de lecture. |
| `btn_id` | `uint32_t` | Index à partir de 0 identifiant quel bouton/position de la famille s'est déclenché. |
| `type` | `lv_indev_type_t` | Type indev LVGL natif (`LV_INDEV_TYPE_BUTTON`, `LV_INDEV_TYPE_ENCODER`, `LV_INDEV_TYPE_POINTER`). |
| `family_id` | `control_family_t` | Famille sémantique ; permet aux écrans de brancher selon le type matériel sans examiner `type` seul. |
| `steps` | `int32_t` | Sens et amplitude du pas de l'encodeur (normalisés à ±1 par événement). `0` pour toutes les autres familles d'entrée. |
| `press_duration` | `uint32_t` | Durée pendant laquelle le bouton a été maintenu avant le relâchement (ms). Calculé uniquement sur les événements `RELEASED` ; `0` sur `PRESSED`. |

---

### Codes d'événements LVGL personnalisés

Déclarés `extern` dans `control_types.h`, puis définis + enregistrés dans `control_types.c`. Ces codes d'événements étendent l'ensemble intégré de LVGL afin que les événements de commutateur et de potentiomètre n'entrent pas en collision avec la gestion native des événements de widget de LVGL.

| Variable globale | Type | Signification |
|---|---|---|
| `LV_EVENT_SWITCH_PRESSED` | `lv_event_code_t` | Un commutateur à 4 positions a été déplacé vers une nouvelle position |
| `LV_EVENT_SWITCH_RELEASED` | `lv_event_code_t` | Un commutateur à 4 positions a été relâché depuis sa position |
| `LV_EVENT_POTENTIOMETER_CHANGED` | `lv_event_code_t` | La valeur du potentiomètre a changé au-delà du seuil configuré |

Les trois sont initialisés à `LV_EVENT_ALL` (sentinelle invalide) à la portée du fichier et ne reçoivent un ID valide à l'exécution qu'après l'appel à `control_events_init()`.

---

### `control_events_init()` — Enregistrement des événements personnalisés

```c
void control_events_init(void);
```

Enregistre les trois codes d'événements personnalisés auprès de l'allocateur d'ID d'événements de LVGL. **Doit être appelé après `lv_init()` et avant le déclenchement de tout callback d'entrée.** En pratique, `board_init()` l'appelle pendant la phase de configuration de LVGL, après l'initialisation de LVGL mais avant l'enregistrement des périphériques d'entrée.

```c
void control_events_init(void)
{
    LV_EVENT_SWITCH_PRESSED        = (lv_event_code_t)lv_event_register_id();
    LV_EVENT_SWITCH_RELEASED       = (lv_event_code_t)lv_event_register_id();
    LV_EVENT_POTENTIOMETER_CHANGED = (lv_event_code_t)lv_event_register_id();
}
```

---

### `snapshot_state_t` — État de capture de trame d'affichage (PiBot Pendant V1.0)

Défini dans `esp3d_snapshot.h` et protégé par `#if ESP3D_SNAPSHOT_FEATURE`. L'instance globale `g_snapshot` est accédée à l'intérieur de `lvgl_flush_cb()` afin d'intercepter les données de pixels pendant un cycle de rendu LVGL et de les écrire dans un fichier.

```c
typedef struct {
    FILE                *file;              // Open output file
    volatile bool        error;             // Write error flag
    uint32_t             expected_pixels;   // Total pixels expected for one frame
    volatile uint32_t    captured_pixels;   // Pixels written so far (updated atomically)
    SemaphoreHandle_t    mutex;             // FreeRTOS mutex for concurrent access
    volatile bool        initialized;       // System initialised flag
    volatile bool        ongoing;           // Snapshot capture in progress
} snapshot_state_t;

extern snapshot_state_t g_snapshot;
```

| Champ | Pattern d'accès | Objectif |
|---|---|---|
| `file` | Protégé par `mutex` | Destination des données brutes de pixels |
| `error` | `volatile` | Défini en cas d'échec de `fwrite` ; arrête les écritures suivantes |
| `expected_pixels` | Lecture seule pendant la capture | Seuil d'achèvement de la trame |
| `captured_pixels` | `volatile`, mis à jour dans le callback de flush | Compteur de progression ; la capture se termine lorsque ≥ `expected_pixels` |
| `mutex` | `xSemaphoreTake(mutex, 0)` (non bloquant) | Empêche les conditions de course entre le callback de flush (tâche LVGL du Core 1) et le contrôleur de capture |
| `initialized` | Défini une seule fois | Protège contre une utilisation avant la première lecture |
| `ongoing` | `volatile` | Drapeau unique qui active la capture ; remis à zéro une fois terminée ou en cas d'erreur |

> ⚠️ Le mutex est acquis avec un **délai d'attente nul** (`xSemaphoreTake(mutex, 0)`) à l'intérieur de `lvgl_flush_cb()` afin d'éviter de bloquer le pipeline de rendu LVGL. Si le mutex est détenu par le contrôleur de capture au moment du flush, le cycle de flush se termine normalement sans écrire les données de capture pour cette zone.

---

## Flux de données

### Cycle de vie de l'événement de contrôle

```mermaid
sequenceDiagram
    participant HW as Pilote matériel<br/>(phy_buttons / phy_switch / phy_encoder / phy_potentiometer)
    participant CB as Rappel de lecture LVGL<br/>(button_read_cb / switch_read_cb / …)
    participant LVGL as Tâche LVGL (cœur 1)
    participant SCR as Écran actif

    LVGL->>CB: Interroger indev (à chaque tick LVGL)
    CB->>HW: Lire l'état du matériel
    HW-->>CB: État / valeur
    alt État modifié
        CB->>CB: Remplir control_event_t
        CB->>LVGL: lv_obj_send_event(screen, event_code, &evt)
        LVGL->>SCR: Diffuser l'événement avec la charge utile control_event_t
        SCR->>SCR: Traiter (selon family_id / btn_id / steps)
    else Aucune modification
        CB-->>LVGL: data->state = RELEASED (aucune action)
    end
```

### Mappage des codes d'événements par famille d'entrée

| Matériel | Callback de lecture | Code d'événement LVGL | `family_id` | Champs clés utilisés |
|---|---|---|---|---|
| Boutons-poussoirs | `button_read_cb` | `LV_EVENT_PRESSED` / `LV_EVENT_RELEASED` | `CONTROL_FAMILY_BUTTONS` | `btn_id` (0–2), `press_duration` |
| Encodeur rotatif | `encoder_read_cb` | `LV_EVENT_KEY` | `CONTROL_FAMILY_ENCODER` | `steps` (±1 par événement) |
| Commutateur à 4 positions | `switch_read_cb` | `LV_EVENT_SWITCH_PRESSED` / `LV_EVENT_SWITCH_RELEASED` | `CONTROL_FAMILY_SWITCH` | `btn_id` (0–3) |
| Potentiomètre | `potentiometer_read_cb` | `LV_EVENT_POTENTIOMETER_CHANGED` | `CONTROL_FAMILY_POTENTIOMETER` | `steps` (valeur mappée 0–100) |
| Tactile | `touch_read_cb` | Événements pointeur natifs de LVGL | — | Coordonnées LVGL uniquement ; pas de `control_event_t` |

---

### Flux de capture de trame (PiBot Pendant V1.0)

```mermaid
sequenceDiagram
    participant CTRL as Contrôleur d'instantané
    participant FLUSH as lvgl_flush_cb()<br/>(Cœur 1)
    participant FILE as Fichier SD

    CTRL->>CTRL: Définir g_snapshot.ongoing = true
    CTRL->>CTRL: Ouvrir FILE, définir expected_pixels

loop Chaque vidage de rendu LVGL
        FLUSH->>FLUSH: Vérifier g_snapshot.ongoing
        FLUSH->>FLUSH: xSemaphoreTake(mutex, 0)
        alt Mutex acquis
            FLUSH->>FILE: fwrite(px_map, par blocs, 120 o max)
            FLUSH->>FLUSH: captured_pixels += area_pixels
            alt captured_pixels >= expected_pixels
                FLUSH->>FLUSH: ongoing = false (capture terminée)
            end
            FLUSH->>FLUSH: xSemaphoreGive(mutex)
        else Mutex occupé
            FLUSH->>FLUSH: Ignorer l'écriture, poursuivre le rendu
        end
        FLUSH->>FLUSH: Envoi normal du bitmap vers le panneau LCD
    end
```

---

## Séquence d'initialisation

```mermaid
flowchart TD
    A["board_init() appelé"] --> B["lv_init()"]
    B --> C["control_events_init()"]
    C --> D["LV_EVENT_SWITCH_PRESSED assigné\nLV_EVENT_SWITCH_RELEASED assigné\nLV_EVENT_POTENTIOMETER_CHANGED assigné"]
    D --> E["init_lvgl()\nEnregistrement de l'affichage + des périphériques d'entrée"]
    E --> F["La tâche LVGL démarre (Core 1)"]
    F --> G["Les callbacks d'entrée sont interrogés à chaque tick"]
    G --> H["control_event_t rempli puis transmis\nà l'écran actif"]

    style C fill:#e3f2fd,stroke:#1565c0
    style D fill:#e8f5e9,stroke:#2e7d32
```

> ⚠️ **Contrainte critique :** `control_events_init()` doit être appelé **après** `lv_init()` et **avant** l'enregistrement de tout périphérique d'entrée. L'appeler avant `lv_init()` provoquera le retour de codes invalides par `lv_event_register_id()` ; l'appeler après l'enregistrement des indev risque de déclencher des événements avant que les codes ne soient valides.

---

## Modèle de gestion des événements côté écran

Les écrans reçoivent un `control_event_t *` via le système d'événements LVGL. Le modèle canonique d'un gestionnaire d'événements sur l'écran actif :

```c
// Example: handling inputs on the active screen
static void my_screen_event_cb(lv_event_t *e)
{
    lv_event_code_t code = lv_event_get_code(e);
    control_event_t *ctrl = (control_event_t *)lv_event_get_param(e);

    if (code == LV_EVENT_PRESSED && ctrl != NULL) {
        if (ctrl->family_id == CONTROL_FAMILY_BUTTONS) {
            switch (ctrl->btn_id) {
                case 0: /* Button 0 pressed */ break;
                case 1: /* Button 1 pressed */ break;
                case 2: /* Button 2 pressed */ break;
            }
        }
    }

    if (code == LV_EVENT_RELEASED && ctrl != NULL) {
        if (ctrl->family_id == CONTROL_FAMILY_BUTTONS) {
            // ctrl->press_duration holds hold time in ms
        }
    }

    if (code == LV_EVENT_SWITCH_PRESSED && ctrl != NULL) {
        // ctrl->btn_id is the switch position (0–3)
    }

    if (code == LV_EVENT_KEY && ctrl != NULL) {
        if (ctrl->family_id == CONTROL_FAMILY_ENCODER) {
            // ctrl->steps is +1 (CW) or -1 (CCW)
        }
    }
}
```

Pour des exemples d'écrans spécifiques au CNC qui gèrent ces modèles d'événements, voir les implémentations d'écrans dans la documentation [CNC Common Screens](cnc_shared.md).

---

## Dépendances

```mermaid
graph LR
    CE["control_event.h"] -->|inclut| CT["control_types.h"]
    CT -->|inclut| LV["lvgl.h"]
    CTIMPL["control_types.c"] -->|inclut| CT
    SNAP["esp3d_snapshot.h"] -->|inclut| LV
    SNAP -->|inclut| FREERTOS["freertos/semphr.h\nfreertos/task.h"]

    BI["board_init.c"] -->|inclut| CE
    BI -->|inclut| CT
    BI -->|inclut| SNAP
    BI -->|utilise| PHYS["bsp_physical_inputs\n(phy_buttons / phy_encoder\n/ phy_switch / phy_potentiometer)"]
```

| Dépendance | Type | Remarques |
|---|---|---|
| `lvgl.h` | Bibliothèque externe | Fournit `lv_indev_t`, `lv_indev_type_t`, `lv_event_code_t`, `lv_event_register_id()` |
| FreeRTOS (`semphr.h`, `task.h`) | Composant ESP-IDF | Requis uniquement par `snapshot_state_t` ; protégé par `ESP3D_SNAPSHOT_FEATURE` |
| [bsp_physical_inputs](bsp_physical_inputs.md) | Module BSP voisin | Pilotes physiques consommés par les callbacks de lecture dans `board_init.c` |
| [bsp_bsp_board_initialization](bsp_bsp_board_initialization.md) | Module BSP voisin | `board_init()` possède les callbacks de lecture qui produisent les `control_event_t` et appelle `control_events_init()` |

---

## Notes de conception

### Pourquoi des copies par carte plutôt qu'un en-tête partagé ?

Chaque carte est construite comme un composant ESP-IDF indépendant avec sa propre portée CMake. Un composant partagé exigerait des inclusions explicites entre composants et couplerait les BSP des cartes entre eux. La stratégie de copie par carte maintient chaque carte autonome et permet aux futures cartes d'étendre ou de faire diverger `control_family_t` de manière indépendante, sans affecter les autres.

### Pourquoi des codes d'événements personnalisés pour l'interrupteur et le potentiomètre ?

Les codes d'événements natifs de LVGL pour les boutons (`LV_EVENT_PRESSED`, `LV_EVENT_RELEASED`) conviennent aux boutons-poussoirs, car le système de widgets de LVGL ne les intercepte pas au niveau de l'écran. En revanche, les changements de position d'interrupteur et les changements de valeur de potentiomètre n'ont aucun équivalent intégré dans LVGL et nécessitent des codes distincts afin que les gestionnaires d'écran puissent les acheminer sans ambiguïté. L'utilisation de `lv_event_register_id()` garantit que les codes alloués n'entrent jamais en collision avec les codes intégrés actuels ou futurs de LVGL.

### Choix du code d'événement : boutons contre interrupteur

Les boutons-poussoirs réutilisent `LV_EVENT_PRESSED`/`LV_EVENT_RELEASED` (codes LVGL standard) plutôt que des codes personnalisés. C'est intentionnel : les boutons correspondent naturellement au modèle appui/relâchement de LVGL, et les widgets LVGL existants qui écoutent ces événements sur l'objet écran réagiront correctement. La charge utile `control_event_t` (`family_id = CONTROL_FAMILY_BUTTONS`, `btn_id`) fournit suffisamment de contexte pour que les écrans distinguent les événements de bouton des autres sources d'appui ou de relâchement.

### Conception de la capture d'instantané (PiBot Pendant V1.0)

L'instantané capture les données de pixels brutes pendant le cycle de flush de LVGL plutôt qu'après, ce qui évite un second passage de rendu. Le mutex non bloquant (`timeout = 0`) dans `lvgl_flush_cb` est essentiel : il garantit que le pipeline d'affichage n'est jamais suspendu en attendant le contrôleur d'instantané. Manquer un cycle de flush pendant la capture est acceptable — les données de pixels des flushs manqués ne sont simplement pas capturées pour cette zone de rendu — et la vérification de complétion (`captured_pixels >= expected_pixels`) traite correctement les frames à flush partiel.
