---
title: "Initialisation de la carte BSP — Entrées physiques"
---

# Initialisation de la carte BSP — Entrées physiques

## Aperçu

Le module `bsp_board_initialization_inputs` contient les quatre callbacks de lecture des périphériques d'entrée (indev) LVGL qui font le lien entre le matériel physique brut et le système d'événements de LVGL sur la carte **PiBot CNC Pendant v1.0**. C'est la seule carte du firmware multi-cartes à inclure ce module, car c'est la seule cible livrée avec un panneau de commande physique complet en plus d'un écran tactile.

Les quatre callbacks définis ici sont :

| Callback | Guard | Périphérique physique | Type d'indev LVGL |
|---|---|---|---|
| `button_read_cb` | `ESP3D_HARDWARE_BUTTONS_FEATURE` | 3 boutons-poussoirs | `LV_INDEV_TYPE_BUTTON` |
| `encoder_read_cb` | `ESP3D_HARDWARE_ENCODER_FEATURE` | Encodeur rotatif quadrature | `LV_INDEV_TYPE_ENCODER` |
| `switch_read_cb` | `ESP3D_HARDWARE_SWITCH_FEATURE` | Commutateur sélecteur 4 positions | `LV_INDEV_TYPE_BUTTON` |
| `potentiometer_read_cb` | `ESP3D_HARDWARE_POTENTIOMETER_FEATURE` | Potentiomètre analogique (ADC) | `LV_INDEV_TYPE_POINTER` |

Les quatre callbacks partagent le même contrat de conception :

1. **Lire** l'état brut du matériel depuis le pilote physique sous-jacent (voir [bsp_physical_inputs.md](bsp_physical_inputs.md)).
2. **Valider** les changements d'état par détection de front — seules les transitions déclenchent des événements, pas les niveaux maintenus.
3. **Filtrer** les événements via le `activity_manager` afin que la première entrée après un délai d'extinction de l'affichage réveille l'écran sans déclencher d'action fonctionnelle.
4. **Diffuser** une charge utile `control_event_t` typée vers l'écran LVGL actif via `lv_obj_send_event()`.

Les callbacks sont *enregistrés* dans `init_lvgl()` (voir [bsp_board_initialization_lvgl.md](bsp_board_initialization_lvgl.md)), et les codes d'événement LVGL personnalisés qu'ils utilisent sont enregistrés par `control_events_init()` (voir [bsp_bsp_control_events.md](bsp_bsp_control_events.md)).

---

## Emplacement du module

| Attribut | Valeur |
|---|---|
| **Fichier source** | `boards/pibot_pendant_v1_0/components/bsp/board_init.c` |
| **Carte** | `pibot_pendant_v1_0` uniquement |
| **Module parent** | [bsp_board_initialization.md](bsp_board_initialization.md) |
| **Modules frères** | [bsp_board_initialization_lvgl.md](bsp_board_initialization_lvgl.md), [bsp_board_initialization_display.md](bsp_board_initialization_display.md), [bsp_board_initialization_touch.md](bsp_board_initialization_touch.md) |
| **Pilotes physiques** | [bsp_physical_inputs.md](bsp_physical_inputs.md) |
| **Types d'événements** | [bsp_bsp_control_events.md](bsp_bsp_control_events.md) |

---

## Aperçu de l'architecture

```mermaid
graph TD
    subgraph BSP_Layer["BSP - pibot_pendant_v1_0"]
        BI["board_init()"]
        IL["init_lvgl()"]
        CE["control_events_init()"]

        subgraph Callbacks["Callbacks d'entrée (ce module)"]
            BRC["button_read_cb()"]
            ERC["encoder_read_cb()"]
            SRC["switch_read_cb()"]
            PRC["potentiometer_read_cb()"]
        end
    end

    subgraph Physical_Drivers["Pilotes d'entrée physiques\nbsp_physical_inputs"]
        PB["phy_buttons_read()"]
        PE["phy_encoder_read()"]
        PS["phy_switch_read()"]
        PP["phy_potentiometer_read()"]
    end

    subgraph LVGL_Layer["Framework Indev LVGL"]
        BINDEV["button_indev\nLV_INDEV_TYPE_BUTTON"]
        EINDEV["encoder_indev\nLV_INDEV_TYPE_ENCODER"]
        SINDEV["switch_indev\nLV_INDEV_TYPE_BUTTON"]
        PINDEV["potentiometer_indev\nLV_INDEV_TYPE_POINTER"]
    end

    subgraph Application["Couche application"]
        AM["activity_manager\nactivity_process_event()"]
        AS["Écran LVGL actif\nlv_screen_active()"]
    end

    BI --> IL
    BI --> CE
    IL --> BINDEV & EINDEV & SINDEV & PINDEV

    BINDEV -- "sondage read_cb" --> BRC
    EINDEV -- "sondage read_cb" --> ERC
    SINDEV -- "sondage read_cb" --> SRC
    PINDEV -- "sondage read_cb" --> PRC

    BRC --> PB
    ERC --> PE
    SRC --> PS
    PRC --> PP

    BRC <--> AM
    ERC <--> AM
    SRC --> AM
    PRC --> AM

    BRC -- "control_event_t\nLV_EVENT_PRESSED / RELEASED" --> AS
    ERC -- "control_event_t\nLV_EVENT_KEY" --> AS
    SRC -- "control_event_t\nLV_EVENT_SWITCH_PRESSED / RELEASED" --> AS
    PRC -- "control_event_t\nLV_EVENT_POTENTIOMETER_CHANGED" --> AS
```

---

## Flux de données

```mermaid
flowchart LR
    HW["Matériel physique\nGPIO / PCNT / ADC"]

    subgraph PHY["Pilotes phy_*"]
        PB["phy_buttons_read(states[3])"]
        PE["phy_encoder_read(&clicks)"]
        PS["phy_switch_read(states[4])"]
        PP["phy_potentiometer_read(&adc_value)"]
    end

    subgraph CBACKS["Rappels BSP (ce module)"]
        BRC["button_read_cb\ndétection de front x3\nfiltrage du réveil\nsuivi de press_duration"]
        ERC["encoder_read_cb\nbridage de vitesse adaptatif\noption d'inversion de rotation\nmax 5 événements / interrogation"]
        SRC["switch_read_cb\ndétection de front x4\nrejet de l'état invalide"]
        PRC["potentiometer_read_cb\ncartographie ADC vers 0..100\nseuil adaptatif\nsuivi de la direction"]
    end

    subgraph EVENTS["Événements LVGL envoyés à l'écran actif"]
        E1["LV_EVENT_PRESSED\nLV_EVENT_RELEASED\n(CONTROL_FAMILY_BUTTONS)"]
        E2["LV_EVENT_KEY\n(CONTROL_FAMILY_ENCODER)"]
        E3["LV_EVENT_SWITCH_PRESSED\nLV_EVENT_SWITCH_RELEASED\n(CONTROL_FAMILY_SWITCH)"]
        E4["LV_EVENT_POTENTIOMETER_CHANGED\n(CONTROL_FAMILY_POTENTIOMETER)"]
    end

    AM["activity_manager\narbitrage du réveil"]

    HW --> PB & PE & PS & PP
    PB --> BRC
    PE --> ERC
    PS --> SRC
    PP --> PRC

    BRC <--> AM
    ERC <--> AM
    SRC --> AM
    PRC --> AM

    BRC --> E1
    ERC --> E2
    SRC --> E3
    PRC --> E4
```

---

## Charge utile `control_event_t`

Les quatre callbacks remplissent une structure `control_event_t` et la transmettent comme pointeur de données utilisateur de l'événement LVGL. L'écran récepteur examine `family_id` pour distinguer la source d'entrée lorsque plusieurs types d'indev sont actifs simultanément.

```c
typedef struct {
    lv_indev_t      *indev;          // Handle of the LVGL indev that fired
    uint32_t         btn_id;         // Button / switch position index (0-based)
    lv_indev_type_t  type;           // LVGL indev type
    control_family_t family_id;      // BUTTONS / ENCODER / SWITCH / POTENTIOMETER
    int32_t          steps;          // Encoder: +/-1 per click  |  Potentiometer: 0-100
    uint32_t         press_duration; // Buttons: hold time ms    |  others: 0
} control_event_t;
```

| Callback | `btn_id` | `family_id` | `steps` | `press_duration` |
|---|---|---|---|---|
| `button_read_cb` | 0 / 1 / 2 | `CONTROL_FAMILY_BUTTONS` | 0 | ms depuis l'appui |
| `encoder_read_cb` | 0 | `CONTROL_FAMILY_ENCODER` | +1 ou -1 | 0 |
| `switch_read_cb` | 0 / 1 / 2 / 3 | `CONTROL_FAMILY_SWITCH` | 0 | 0 |
| `potentiometer_read_cb` | 0 | `CONTROL_FAMILY_POTENTIOMETER` | 0-100 | 0 |

---

## Détails des callbacks

### `button_read_cb`

**Guard :** `ESP3D_HARDWARE_BUTTONS_FEATURE`  
**Gère :** 3 boutons-poussoirs (indices 0, 1, 2)  
**Type d'indev LVGL :** `LV_INDEV_TYPE_BUTTON`

Le callback utilise une détection de front complète sur les trois boutons au sein d'un seul cycle d'interrogation LVGL. Il traite volontairement **tous les fronts de relâchement avant tous les fronts d'appui** afin d'éviter de perdre des transitions lorsque les deux se produisent dans la même fenêtre d'interrogation.

#### Variables d'état

| Variable | Rôle |
|---|---|
| `last_states[3]` | État précédent de chaque bouton (détection de front) |
| `button_consumed_for_wakeup[3]` | Marque un appui ayant provoqué un réveil — le relâchement associé est également supprimé |
| `press_start_time[3]` | Horodatage (ms) du début de chaque appui, utilisé pour calculer `press_duration` au relâchement |
| `button_events[3]` | `control_event_t` préalloué par bouton ; `btn_id` = 0/1/2, `family_id` = `CONTROL_FAMILY_BUTTONS` |

#### Flux de traitement

```mermaid
flowchart TD
    A["button_read_cb appelé"] --> B["phy_buttons_read(states[3])"]
    B -- "ESP_ERR" --> Z["retour - aucun événement"]
    B -- "ESP_OK" --> C

    C["Passe 1 : recherche du relâchement sur tous les boutons\ndernier=pressé ET actuel=relâché"] --> D{{"Transition trouvée\npour le bouton i ?"}}
    D -- "oui" --> E{"consumed_for_wakeup[i] ?"}
    E -- "oui" --> F["Effacer le drapeau\nIgnorer l'événement de relâchement"]
    E -- "non" --> G["activity_process_event()\nCalculer press_duration\nEnvoyer LV_EVENT_RELEASED avec control_event_t"]
    D -- "non" --> H["Passer au passe 2"]
    F --> H
    G --> H

    H["Passe 2 : recherche de l'appui sur tous les boutons\ndernier=relâché ET actuel=pressé"] --> I{{"Transition trouvée\npour le bouton i ?"}}
    I -- "oui" --> J{"activity_process_event()\nretourne true ?"}
    J -- "true (actif)" --> K["Enregistrer press_start_time\nEnvoyer LV_EVENT_PRESSED avec control_event_t"]
    J -- "false (réveil)" --> L["Définir consumed_for_wakeup[i]=true\nSupprimer l'événement"]
    I -- "non" --> M["Fin"]
    K --> M
    L --> M
```

#### Événements diffusés

| Événement LVGL | Condition |
|---|---|
| `LV_EVENT_PRESSED` | Front montant, le système était déjà actif |
| `LV_EVENT_RELEASED` | Front descendant, l'appui n'était pas un réveil |

---

### `encoder_read_cb`

**Guard :** `ESP3D_HARDWARE_ENCODER_FEATURE`  
**Gère :** Un seul encodeur rotatif quadrature (basé sur le PCNT de l'ESP32)  
**Type d'indev LVGL :** `LV_INDEV_TYPE_ENCODER`

Le pilote de l'encodeur accumule les comptes d'impulsions entre deux interrogations. Ce callback convertit le compte accumulé en événements `LV_EVENT_KEY` limités en débit, à l'aide d'un système de vitesse adaptatif qui réduit la latence lors des rotations rapides tout en filtrant toujours le bruit aux vitesses lentes.

#### Seuils de vitesse adaptatifs

| `time_since_last` | `min_interval` appliqué | Effet |
|---|---|---|
| >= `ENCODER_SPEED_THRESHOLD_SLOW_MS` | 80 ms | Rotation lente — filtrage assoupli |
| >= `ENCODER_SPEED_THRESHOLD_NORMAL_MS` | 40 ms | Rotation normale |
| >= `ENCODER_SPEED_THRESHOLD_FAST_MS` | 20 ms | Rotation rapide |
| < `ENCODER_SPEED_THRESHOLD_FAST_MS` | 10 ms | Très rapide — suppression minimale |

Au maximum **5 événements** sont générés par cycle d'interrogation afin d'empêcher la saturation de la file LVGL lors des rotations rapides.

#### Flux de traitement

```mermaid
flowchart TD
    A["encoder_read_cb invoqué"] --> B["phy_encoder_read(&clicks)"]
    B -- "clicks == 0" --> Z["data->RELEASED, return"]
    B -- "clicks != 0" --> C

    C["Limitation d'activité : fenêtre de 100 ms"] --> D{"activity_process_event()\nréveil ?"}
    D -- "réveil (false)" --> Z2["Ignorer tous les événements encodeur\ndata->RELEASED, return"]
    D -- "actif (true)" --> E

    E["time_since_last = now - last_output_time"] --> F{"< 10 ms ?"}
    F -- "oui" --> Z3["Ignoré : trop rapide\ndata->RELEASED, return"]
    F -- "non" --> G

    G["Sélectionner min_interval\nen fonction de time_since_last"] --> H{"time_since_last\n>= min_interval ?"}
    H -- "non" --> Z4["Ignoré\ndata->RELEASED, return"]
    H -- "oui" --> I

    I["Appliquer le drapeau ENCODER_INVERT_ROTATION\nstep = +/-1, key = LV_KEY_RIGHT/LEFT\nevents_to_send = min(abs_clicks, 5)"] --> J["Boucle : envoyer N x LV_EVENT_KEY\navec control_event_t.steps = step"]
    J --> K["Mettre à jour last_output_time après chaque événement"]
```

#### Événements diffusés

| Événement LVGL | `data->key` | `control_event_t.steps` |
|---|---|---|
| `LV_EVENT_KEY` (sens horaire) | `LV_KEY_RIGHT` | +1 |
| `LV_EVENT_KEY` (sens antihoraire) | `LV_KEY_LEFT` | -1 |

---

### `switch_read_cb`

**Guard :** `ESP3D_HARDWARE_SWITCH_FEATURE`  
**Gère :** Commutateur sélecteur 4 positions (indices 0, 1, 2, 3)  
**Type d'indev LVGL :** `LV_INDEV_TYPE_BUTTON`

Le commutateur sélecteur encode une position physique par exactement un GPIO actif parmi quatre. Le callback valide la lecture, rejette les états invalides (par exemple plusieurs positions actives simultanément pendant les rebonds mécaniques), et déclenche un événement d'appui lors du changement de position ainsi qu'un événement de relâchement lorsque l'ancienne position se désactive.

> **Important :** Les états invalides (`ESP_ERR_INVALID_RESPONSE`) sont écartés silencieusement *sans* appeler `activity_process_event()`. Cela empêche les réveils intempestifs de l'affichage lors des transitions mécaniques du commutateur.

#### Flux de traitement

```mermaid
flowchart TD
    A["switch_read_cb est appelé"] --> B["phy_switch_read(states[4])"]
    B -- "ESP_ERR_INVALID_RESPONSE" --> W["Journaliser un avertissement\nNE PAS déclencher l'activité\nreturn"]
    B -- "Autre ESP_ERR" --> E2["Journaliser une erreur, return"]
    B -- "ESP_OK" --> C

C["Recherche de RELEASE\nlast=true ET current=false"] --> D{{"Position i relâchée ?"}}
    D -- "oui" --> F["Envoyer LV_EVENT_SWITCH_RELEASED\nlast_states[i]=false\nreturn"]
    D -- "aucune correspondance" --> G

    G["Recherche de PRESS\nlast=false ET current=true"] --> H{{"Position i enfoncée ?"}}
    H -- "oui" --> I["activity_process_event()\nEnvoyer LV_EVENT_SWITCH_PRESSED\nlast_states[i]=true\nreturn"]
    H -- "aucune correspondance" --> Z["Aucun changement"]
```

#### Événements émis (codes personnalisés enregistrés à l'exécution)

| Événement LVGL | Enregistré par |
|---|---|
| `LV_EVENT_SWITCH_PRESSED` | `control_events_init()` via `lv_event_register_id()` |
| `LV_EVENT_SWITCH_RELEASED` | `control_events_init()` via `lv_event_register_id()` |

---

### `potentiometer_read_cb`

**Garde :** `ESP3D_HARDWARE_POTENTIOMETER_FEATURE`  
**Gère :** un potentiomètre analogique unique sur un canal ADC de l'ESP32  
**Type d'indev LVGL :** `LV_INDEV_TYPE_POINTER`

Le potentiomètre fournit une lecture ADC continue 12 bits (0–4095) mappée sur une plage entière de 0 à 100. Les lectures ADC contiennent un bruit thermique et électrique qui peut osciller autour d'une position mécanique stable. Le callback utilise un seuil adaptatif qui se resserre pendant l'utilisation active et se relâche pendant l'inactivité afin de séparer les mouvements réels du bruit.

#### Logique de seuil adaptatif

| Condition | Seuil | Justification |
|---|---|---|
| Après `POT_INACTIVITY_THRESHOLD_MS` d'inactivité | `POT_WAKE_THRESHOLD_MAPPED` (élevé) | Le bruit au repos ne doit pas réveiller l'écran |
| Inversion de direction (utilisation active) | 1 | Détecter immédiatement les inversions pour une interface réactive |
| Descente (100 à 0) pendant l'utilisation active | 2 | Légèrement plus sensible à la descente |
| Montée (0 à 100) pendant l'utilisation active | 3 | Seuil standard à la montée |

#### Flux de traitement

```mermaid
flowchart TD
    A["potentiometer_read_cb invoqué"] --> B["phy_potentiometer_read(&adc_value)"]
    B -- "ESP_ERR_INVALID_RESPONSE\naucune modification au niveau du pilote" --> Z["data->RELEASED, retour"]
    B -- "Autre ESP_ERR" --> E2["Journaliser l'erreur\ndata->RELEASED, retour"]
    B -- "ESP_OK" --> C

    C["mapped = adc_value x 100 / 4095"] --> D{"Première lecture\ninitialisation ?"}
    D -- "oui" --> INIT["Stocker last_mapped_value = mapped\nStocker last_activity_time = maintenant\nRetourner RELEASED"]
    D -- "non" --> E

    E["delta = mapped - last_mapped_value\nDétecter un changement de direction"] --> F

    F{"Inactif > POT_INACTIVITY_THRESHOLD_MS ?"}
    F -- "oui" --> G["threshold = POT_WAKE_THRESHOLD_MAPPED"]
    F -- "non" --> H{"Direction modifiée ?"}
    H -- "oui" --> I["threshold = 1"]
    H -- "non, delta < 0" --> J["threshold = 2"]
    H -- "non, delta >= 0" --> K["threshold = 3"]

    G & I & J & K --> L{"abs(delta) >= threshold ?"}
    L -- "non" --> Z2["data->RELEASED"]
    L -- "oui" --> M["Mettre à jour last_activity_time\nactivity_process_event()\ncontrol_event_t.steps = mapped\nEnvoyer LV_EVENT_POTENTIOMETER_CHANGED\nMettre à jour last_mapped_value + direction"]
```

#### Événements émis (codes personnalisés enregistrés à l'exécution)

| Événement LVGL | Enregistré par | `control_event_t.steps` |
|---|---|---|
| `LV_EVENT_POTENTIOMETER_CHANGED` | `control_events_init()` via `lv_event_register_id()` | Valeur mappée 0–100 |

---

## Intégration à l'Activity Manager

Chaque callback s'intègre avec `activity_process_event()` du composant `esp3d_activity_manager`. La fonction réinitialise simultanément le minuteur d'inactivité **et** renvoie un booléen indiquant si le système était déjà réveillé :

- `true` — le système était actif ; traitez l'événement normalement et transmettez-le à l'interface.
- `false` — cet événement a *provoqué* le réveil ; consommez-le silencieusement, ne le transmettez pas à l'interface.

```mermaid
sequenceDiagram
    participant LVGL as LVGL tick
    participant CB as Callback d'entrée
    participant AM as activity_manager
    participant SCR as Écran actif

    Note over LVGL,SCR: Délai d'affichage - écran endormi
    LVGL->>CB: interroge read_cb
    CB->>AM: activity_process_event()
    AM-->>CB: false (il dormait, désormais réveillé)
    CB->>CB: marque l'événement comme consumed_for_wakeup
    CB-->>LVGL: data->RELEASED (événement supprimé)

    Note over LVGL,SCR: Utilisation active normale
    LVGL->>CB: interroge read_cb
    CB->>AM: activity_process_event()
    AM-->>CB: true (déjà actif)
    CB->>SCR: lv_obj_send_event(screen, LV_EVENT_*, &control_event_t)
    SCR-->>CB: LV_RES_OK
```

Le callback de switch n'appelle **pas** `activity_process_event()` sur les états invalides, ce qui empêche les réveils provoqués par le bruit pendant les rebonds mécaniques.

---

## Résumé de l'enregistrement des indev LVGL

Le tableau suivant résume la configuration de chaque indev dans `init_lvgl()`. Les indev de bouton et de switch utilisent des coordonnées de point fictives `{-1, -1}` car l'acheminement des événements est effectué manuellement via `lv_obj_send_event()`, ce qui contourne le test de collision bouton-point interne de LVGL.

| Handle indev | `lv_indev_type_t` | `read_cb` | Configuration supplémentaire |
|---|---|---|---|
| `button_indev` | `LV_INDEV_TYPE_BUTTON` | `button_read_cb` | `button_points[3]` tous définis à `{-1, -1}` |
| `encoder_indev` | `LV_INDEV_TYPE_ENCODER` | `encoder_read_cb` | — |
| `switch_indev` | `LV_INDEV_TYPE_BUTTON` | `switch_read_cb` | `switch_points[4]` tous définis à `{-1, -1}` |
| `potentiometer_indev` | `LV_INDEV_TYPE_POINTER` | `potentiometer_read_cb` | — |

---

## Gardes de fonctionnalités à la compilation

Chaque callback et son enregistrement indev correspondant sont encapsulés individuellement dans des gardes de fonctionnalités, ce qui permet de compiler la cible `pibot_pendant_v1_0` avec n'importe quel sous-ensemble d'entrées physiques activé.

```mermaid
graph LR
    subgraph Guards["Garde-fous de fonctionnalités - CMakeLists.txt"]
        F1["ESP3D_HARDWARE_BUTTONS_FEATURE"]
        F2["ESP3D_HARDWARE_ENCODER_FEATURE"]
        F3["ESP3D_HARDWARE_SWITCH_FEATURE"]
        F4["ESP3D_HARDWARE_POTENTIOMETER_FEATURE"]
    end

    F1 --> BRC["button_read_cb\n+ enregistrement de button_indev"]
    F2 --> ERC["encoder_read_cb\n+ enregistrement de encoder_indev"]
    F3 --> SRC["switch_read_cb\n+ enregistrement de switch_indev"]
    F4 --> PRC["potentiometer_read_cb\n+ enregistrement de potentiometer_indev"]
```

---

## Contexte de la séquence d'initialisation

Ces callbacks sont enregistrés comme dernière étape matérielle dans `init_lvgl()`, elle-même appelée près de la fin de `board_init()`. `control_events_init()` doit s'exécuter *après* `init_lvgl()` car `lv_event_register_id()` exige que LVGL soit initialisé au préalable.

```mermaid
sequenceDiagram
    participant APP as app_main / ESP3DX::begin()
    participant BI as board_init()
    participant DISP as Pilote d'affichage
    participant PHY as Pilotes phy_*
    participant IL as init_lvgl()
    participant CE as control_events_init()

    APP->>BI: board_init()
    BI->>BI: activity_manager_init()
    BI->>DISP: backlight_configure() + ili9341_spi_configure()
    BI->>BI: init_touch_controller()         [si TOUCH_FEATURE]
    BI->>PHY: phy_buttons_configure()        [si BUTTONS]
    BI->>PHY: phy_encoder_configure()        [si ENCODER]
    BI->>PHY: phy_switch_configure()         [si SWITCH]
    BI->>PHY: phy_potentiometer_configure()  [si POTENTIOMETER]
    BI->>PHY: buzzer_configure()             [si BUZZER]
    BI->>IL: init_lvgl()
    Note over IL: Enregistre button_read_cb,<br/>encoder_read_cb,<br/>switch_read_cb,<br/>potentiometer_read_cb<br/>comme callbacks de lecture indev LVGL
    IL-->>BI: ESP_OK
    BI->>CE: control_events_init()
    Note over CE: lv_event_register_id() pour<br/>LV_EVENT_SWITCH_PRESSED<br/>LV_EVENT_SWITCH_RELEASED<br/>LV_EVENT_POTENTIOMETER_CHANGED
    CE-->>BI: terminé
    BI-->>APP: ESP_OK
```

---

## Documentation associée

| Document | Relation |
|---|---|
| [bsp_board_initialization.md](bsp_board_initialization.md) | Module parent — orchestration de `board_init()`, vue d'ensemble pour toutes les cartes |
| [bsp_board_initialization_lvgl.md](bsp_board_initialization_lvgl.md) | Page sœur — implémentation de `init_lvgl()` ; lieu où ces callbacks sont enregistrés |
| [bsp_board_initialization_display.md](bsp_board_initialization_display.md) | Page sœur — `lvgl_flush_cb`, `notify_lvgl_flush_ready`, chaîne d'affichage |
| [bsp_board_initialization_touch.md](bsp_board_initialization_touch.md) | Page sœur — `touch_read_cb`, `init_touch_controller()` |
| [bsp_physical_inputs.md](bsp_physical_inputs.md) | Couche de pilote physique : `phy_buttons`, `phy_encoder`, `phy_potentiometer`, `phy_switch` |
| [bsp_bsp_control_events.md](bsp_bsp_control_events.md) | Type `control_event_t`, `control_events_init()`, identifiants d'événements LVGL personnalisés |
