---
title: "Écran d'état"
---

# Écran d'état

**Fichier :** `main/display/cnc/screens/status_screen.cpp`  
**Espace de noms :** `statusScreen`  
**Groupe de modules :** `cnc_shared` → `status_screen`

---

## Aperçu

L'écran d'état est la vue opérationnelle principale du boîtier de commande CNC. Il présente l'état de la machine en temps réel dans trois zones indépendantes :

| Zone | Contenu | Contrôlé par |
|---|---|---|
| **Positions** | Affichage MPos/WPos 6 axes + indicateurs de broches de butée | Commutateur matériel (ou bande de titre tactile) |
| **Actions** | 5 sous-vues rotatives (overrides, rapid, état GC, broche/refroidissement, job) | Potentiomètre matériel (ou rangée de boutons icônes) |
| **Boutons** | Boutons physiques/virtuels avec deux modes de comportement | Bouton 1 (alterne Navigation ↔ Control) |

Tout le contenu est créé une seule fois grâce au **chargement paresseux**, puis basculé en affiché/masqué afin de minimiser l'occupation mémoire et le remaniement des objets LVGL sur les matériels ESP32 contraints.

---

## Disposition

```
┌─────────────────────────────────────┐  ← ESP3D_CIRCULAR_MENU_DIAMETER
│  [FW Status]          [Conn Status] │  ← deferred overlay components
│  ┌─────────────────────────────────┐│
│  │     MPos  /  WPos  (title)      ││  ← title strip (touch zone on touch-only)
│  ├─────────────────────────────────┤│
│  │  X  -123.456   |  -123.456      ││
│  │  Y   456.789   |   456.789      ││  ← Positions area (ESP3D_STATUS_PANEL_HEIGHT)
│  │  Z   -12.345   |   -12.345      ││
│  │  ■ ■ ■  (pin indicators)        ││
│  ├─────────────────────────────────┤│
│  │ [pot/icon bar] ──────────────── ││  ← progress bar / view selector band
│  │  ┌──────────────────────────┐   ││
│  │  │  Action view (one of 5)  │   ││  ← Actions area (lazy views)
│  │  └──────────────────────────┘   ││
│  └─────────────────────────────────┘│
│   [BTN0]        [BTN1]       [BTN2] │  ← Virtual buttons row
└─────────────────────────────────────┘
```

---

## Énumérations

### `PositionsAreaMode`

Contrôle ce qui est affiché dans la zone des positions. Piloté par le commutateur matériel à 4 positions (positions 0 à 3), ou par un appui sur la bande de titre dans les versions tactiles uniquement (cycle 0–2 ; le verrouillage est exclu du cycle tactile).

| Valeur | Enum | Pos. commutateur | Affichage |
|---|---|---|---|
| `none` | 0 | — | Sentinelle initiale ; rien n'est encore affiché |
| `mpos_only` | 1 | 0 | MPos uniquement, grande police |
| `wpos_only` | 2 | 1 | WPos uniquement, grande police |
| `mpos_and_wpos` | 3 | 2 | Les deux colonnes, police moyenne |
| `locked` | 4 | 3 | S'affiche comme `mpos_and_wpos` + verrouillage de l'interface activé |

### `ButtonsAreaMode`

Alterne par appui/relâchement du bouton 1.

| Valeur | Bouton 0 | Bouton 1 | Bouton 2 |
|---|---|---|---|
| `navigation` | SET (bascule de l'édition du panneau) | SWITCH (cycle du mode) | BACK (→ écran principal) |
| `control` | STOP (`$X`) | SWITCH (cycle du mode) | PAUSE (`!`) ou RESUME (`~`) selon `firmware_status` |

### `ActionAreaView`

Contrôlé par le potentiomètre (0–100 % mappé dans un cycle répétitif de 50 unités, 10 unités par vue). Les versions tactiles uniquement utilisent à la place une rangée/colonne de 5 boutons icônes.

| Valeur | Index | Plage pot. | Contenu |
|---|---|---|---|
| `overrides` | 0 | 0–9 % | Boutons d'override Feed + Spindle + réinitialisation |
| `rapid_gcodes` | 1 | 10–19 % | Override rapid (25 / 50 / 100 %) |
| `gc_status` | 2 | 20–29 % | Bouton G5X / G2X (`G54` au-dessus de `G21`, ouvre l'écran d'état GC), Feed rate, Spindle speed |
| `spindle_coolant` | 3 | 30–39 % | M3/M4/M5 (broche) + M7/M8/M9 (refroidissement) |
| `job_status` | 4 | 40–49 % | Étiquette d'état du job + barre de progression du job + barre du tampon du planner |
| `none` | 255 | — | Aucune vue active (sentinelle de pré-initialisation) |

---

## Variables d'état

### État central des modes

| Variable | Type | Description |
|---|---|---|
| `current_positions_mode` | `PositionsAreaMode` | Mode d'affichage des positions actif |
| `current_buttons_mode` | `ButtonsAreaMode` | Mode de comportement des boutons actif |
| `current_action_view` | `ActionAreaView` | Sous-vue d'action active |
| `axis_count` | `uint32_t` | Nombre d'axes actifs (1–6, issu de `ESP3DValuesIndex::axis_count`) |
| `potentiometer_value` | `int32_t` | Dernière valeur connue du potentiomètre (0–100) |
| `action_area_enabled` | `bool` | Indique si les éléments d'action sont activés (false = verrouillé ou déconnecté) |
| `lock_state_on_entry` | `bool` | État du verrou utilisateur capturé à l'entrée dans l'écran ; restauré lors de la sortie de la position 3 du commutateur |

### État préréglé / reprise

| Variable | Type | Description |
|---|---|---|
| `preset_action_view_` | `int8_t` | Vue préréglée à afficher lors de `create()` (−1 = le potentiomètre décide) |
| `preset_buttons_mode_` | `int8_t` | Mode de boutons préréglé lors de `create()` (−1 = navigation) |
| `potentiometer_shift_` | `int32_t` | Décalage en unités calculé et appliqué aux lectures du potentiomètre lorsqu'une vue préréglée est active |
| `resume_action_view_` | `int8_t` | Vue à restaurer au retour d'un écran de saisie/de boîte de message ; **non** réinitialisée par `prepareForDestruction()` afin de survivre au cycle destruction/recréation |

### État d'optimisation de l'affichage

| Variable | Description |
|---|---|
| `last_wpos_display_update_ms` / `last_mpos_display_update_ms` | Horodatages de limitation distincts pour les groupes WPos et MPos (250 ms minimum) |
| `wpos_update_pending` / `mpos_update_pending` | Drapeaux de vidange : définis lorsqu'un groupe est limité ; effacés par le minuteur de vidange |
| `position_flush_timer` | Minuteur unique de 300 ms qui vide les mises à jour de positions en attente |
| `last_planner_display_update_ms` | Horodatage de limitation pour la barre du tampon du planner (500 ms minimum) |
| `last_known_pin_states[8]` | Dernière chaîne des états de broches observée ; évite les appels de style LVGL lorsqu'elle est inchangée |

---

## Structures de données clés

### `InputScreenContext`

Contient les chaînes et la plage de l'écran de saisie numérique (feed rate, spindle speed). L'utilisation d'une structure évite plusieurs temporaires `std::string` allouées sur le tas dans les chemins critiques.

```cpp
struct InputScreenContext {
    std::string title_buffer;
    std::string value_buffer;
    std::string unit_buffer;
    int32_t min_value;
    int32_t max_value;
};
```

### `ViewItemMapping`

Associe un `ActionAreaView` aux identifiants d'éléments du panneau qui lui appartiennent, utilisé par `enableView()` et `enableAllActionItems()` pour activer/désactiver les éléments du panneau par lots, sans instructions `switch` spécifiques à chaque vue.

```cpp
struct ViewItemMapping {
    ActionAreaView view;
    int32_t *item_ids;
    size_t item_count;
};
```

---

## Cycle de vie de l'écran

```mermaid
flowchart TD
    A["setInitialState() (facultatif)"] --> B["create()"]
    B --> C["createScreenContainer()"]
    C --> D["createPositionTitles()"]
    D --> E["createContainersAndProgressBar()"]
    E --> F["createPanelComponent()"]
    F --> G["createPositionsContentsArea()"]
    G --> H["createActionAreaViews()"]
    H --> I["initializeEventHandlers()"]
    I --> J["performInitialSetup()"]
    J --> K["createDeferredComponents() ← minuteur de 100 ms"]
    K --> L[["Écran actif"]]
    L --> M["Interaction utilisateur / mises à jour de valeurs"]
    M --> N{"Quitter l'écran ?"}
    N -- "Bouton 2 / boîte de message / saisie" --> O["prepareForDestruction()"]
    O --> P["cleanup_timer_cb() → transition_timer_cb()"]
    P --> Q["onScreenDestroy() - LV_EVENT_DELETE"]
    Q --> R["suppression des composants, réinitialisation des statiques"]
```

### `create()` — point d'entrée

1. Réinitialise tout l'état du garde de transition.
2. Crée `GenericScreen` (conteneur, boutons virtuels, objet d'écran).
3. Crée les étiquettes de titre (`MPos` / `WPos` / double).
4. Crée les conteneurs de la zone de positions et de la zone d'actions ainsi que la barre de progression / la ligne d'icônes du potentiomètre.
5. Crée `PanelComponent` (navigation entre éléments focalisables).
6. Appelle `createPositionsContentsArea()` — initialise les tableaux de pointeurs d'étiquettes à `nullptr` ; les étiquettes réelles sont créées à la demande.
7. Appelle `createActionAreaViews()` — enregistre les conteneurs de vues mais ne les remplit pas ; les vues sont créées à la demande.
8. `initializeEventHandlers()` — enregistre les événements LVGL du commutateur, du potentiomètre et de l'encodeur ; s'abonne à tous les `ESP3DValues`.
9. `performInitialSetup()` — lit le nombre d'axes initial, les positions du potentiomètre et des interrupteurs, applique tout `preset_action_view_` / `preset_buttons_mode_`, appelle `showPositionsMode()` et le premier `showActionView()`.
10. `createDeferredComponents()` — planifie un minuteur de 100 ms qui crée `FirmwareStatusComponent` et `ConnectionStatusComponent`.
11. Registers `onScreenDestroy` on `LV_EVENT_DELETE`.
12. Applique la rotation de l'affichage.

### `prepareForDestruction()`

Appelé une fois avant que l'arborescence d'objets LVGL ne soit supprimée. Se protège via les drapeaux `cleanup_executed_` / `is_prepared_for_destruction_`.

- Resets `preset_action_view_`, `preset_buttons_mode_`, `potentiometer_shift_`, `last_active_override_item_id_`.
- Supprime les callbacks d'événements LVGL de l'écran actif.
- Appelle `prepareForDestruction()` sur `PanelComponent`, `FirmwareStatusComponent`, `ConnectionStatusComponent` et `GenericScreen`.
- Désabonne tous les abonnements `ESP3DValues`.
- Supprime `position_flush_timer` et `deferred_components_timer` s'ils sont toujours actifs.

### `onScreenDestroy()` — `LV_EVENT_DELETE`

Nettoyage d'urgence si `prepareForDestruction()` n'a pas déjà été appelé. Ensuite :

- Deletes `panel_component`, `firmware_status_component`, `connection_status_component`.
- Désenregistre l'écran de `UIManager`.
- Deletes `status_screen_obj_instance`.
- Réinitialise tous les pointeurs statiques et les variables de valeur à des valeurs par défaut sûres.

---

## Chargement différé — Zone de positions

Les libellés ne sont **pas** créés lors de la construction de l'écran. `createPositionsContentsArea()` se contente de mettre les tableaux de pointeurs à zéro. `showPositionsMode()` crée, lors du premier appel, les objets libellés nécessaires au mode demandé, puis les réutilise aux appels suivants.

```mermaid
flowchart LR
    SM["showPositionsMode(mode)"]
    SM --> HideOld["Hide all existing labels"]
    HideOld --> UpdateTitles["Update title strip\n(single ↔ dual)"]
    UpdateTitles --> SetMode["current_positions_mode = mode"]
    SetMode --> Loop["For each active axis"]
    Loop --> Check{"Label exists?"}
    Check -- No --> Create["lv_label_create()\napplyLabelStyle()"]
    Create --> Show["Set pos + show"]
    Check -- Yes --> Show
    Show --> PinCheck{"Pin indicator exists?"}
    PinCheck -- No --> CreatePin["lv_obj_create()\napplyPinIndicatorStyle()"]
    CreatePin --> ShowPin["Set pos + show"]
    PinCheck -- Yes --> ShowPin
    ShowPin --> NextAxis["Next axis"]
```

### Jeux d'étiquettes en mode double ou simple

| Mode | Étiquette de lettre d'axe | Étiquette de valeur | Supplément |
|---|---|---|---|
| `mpos_only` / `wpos_only` | `axis_name_labels[i]` (grande police) | `position_axis_labels[i]` (grande police) | — |
| `mpos_and_wpos` / `locked` | `axis_name_mpos_labels[i]` (police moyenne) | `position_mpos_labels[i]` + `position_wpos_labels[i]` (police moyenne chacune) | Colonne WPos à `ESP3D_CIRCULAR_MENU_DIAMETER/2 + ESP3D_CONTAINER_PAD` |

---

## Chargement paresseux — vues d'action

`showActionView()` crée les objets LVGL d'une vue la première fois qu'elle est demandée, puis masque/affiche le conteneur lors des changements suivants.

```mermaid
flowchart TD
    SV["showActionView(view)"]
    SV --> Guard{"view == current_action_view?"}
    Guard -- Oui --> Return["return (aucune opération)"]
    Guard -- Non --> DisableOld["enableView(old_view, false)\nMasquer l'ancien conteneur"]
    DisableOld --> SetCurrent["current_action_view = view"]
    SetCurrent --> Lazy{"Conteneur rempli ?"}
    Lazy -- Non --> CreateContainer["createViewContainer()\ncreateXxxView()"]
    CreateContainer --> EnableNew["enableView(new_view, true)\nAfficher le conteneur\nPanneau : setFocusedItem()"]
    Lazy -- Oui --> EnableNew
    EnableNew --> ReApplyLock{"action_area_enabled == false?"}
    ReApplyLock -- Oui --> Disable["enableAllActionItems(false)"]
    ReApplyLock -- Non --> Done["Terminé"]
    Disable --> Done
```

---

## Gestion des entrées matérielles

### Commutateur → `switch_event_cb`

Reçoit `LV_EVENT_SWITCH_PRESSED` avec un `control_event_t` portant `btn_id` (0–3).

| btn_id | PositionsAreaMode | Remarques |
|---|---|---|
| 0 | `mpos_only` | — |
| 1 | `wpos_only` | — |
| 2 | `mpos_and_wpos` | — |
| 3 | `locked` | Force `userSetLockState(true)` ; restaure `lock_state_on_entry` à la sortie |

Les transitions de verrouillage/déverrouillage déclenchent `updateActionAreaState()`, qui active ou désactive tous les éléments du panneau et les boutons virtuels.

### Potentiomètre → `potentiometer_event_cb`

Reçoit `LV_EVENT_POTENTIOMETER_CHANGED` avec `steps` (0–100). Associe une vue via `mapPotentiometerToView()` (cycle répétitif de 50 unités, 10 unités/vue). Appelle `showActionView()` lors d'un changement de vue ; met toujours à jour la barre de progression.

**Émulation du potentiomètre en mode tactile uniquement :** Une rangée (portrait) ou une colonne (paysage) de 5 boutons d'icônes (`pot_view_selector`) remplace la barre de progression. Chaque bouton sélectionne directement la vue correspondante en synthétisant un événement `LV_EVENT_POTENTIOMETER_CHANGED` et en supprimant les bips intermédiaires.

### Encodeur → `encoder_event_handler`

Transmet `LV_EVENT_KEY` à `PanelComponent::handleEncoderEvent()`. Appelle `updateMCodeButtonsState()` après chaque pas pour maintenir les couleurs des boutons de codes M synchronisées avec la position du focus.

**Émulation de l'encodeur en mode tactile uniquement :** Lorsque `encoder_emulation_active_` vaut true, le bouton 1 émet un pas `+1` et le bouton 2 émet un pas `−1` via `VirtualButtonsComponent::emitEncoderStep()`. La rangée d'icônes du potentiomètre est masquée pendant l'édition via `ShowEncoderControls()`.

### Bouton 0 — SET / STOP

| Mode | Action au relâchement |
|---|---|
| `navigation` | Bascule `PanelComponent` entre `PANEL_NAVIGATION_MODE` et `PANEL_EDITING_MODE` ; affiche/masque les contrôles de l'encodeur |
| `control` | Envoie `$X` (déblocage de l'alarme) |

### Bouton 1 — SWITCH (toujours)

Appui/relâchement : fait avancer `current_buttons_mode` modulo 2, appelle `updateButtonsArea()`. En mode d'émulation de l'encodeur tactile : l'appui émet un pas d'encodeur `+1`.

### Bouton 2 — BACK / PAUSE-RESUME

| Mode | Action au relâchement |
|---|---|
| `navigation` | Navigue vers `RETURN_SCREEN` (principal) via la macro `ESP3D_TRANSITION_START` |
| `control` | Si `firmware_status` commence par `"HOLD"` : envoie `GRBL_RT_CYCLE_START` ; sinon envoie `GRBL_RT_FEED_HOLD` avec une priorité élevée |

---

## Événements du panneau — `onPanelEvent`

`PanelComponent` délivre quatre types de callbacks :

| Type | Signification | Action typique |
|---|---|---|
| `ON_FOCUS` | L'encodeur a déplacé le focus sur cet élément | Désactive l'élément précédent, ramène le panneau en `NAVIGATION_MODE`, appelle `ShowEncoderControls(false)` |
| `ON_ACTIVE` | L'élément est passé en mode édition | Met le bouton en évidence, appelle `ShowEncoderControls(true)` (overrides, WCS) ou envoie immédiatement le G-code (rapid, codes M, boutons de réinitialisation) |
| `ON_CHANGE` | Pas d'encodeur en mode édition | Envoie un octet G-code temps réel (pas d'override de vitesse/de broche, mise à jour de l'aperçu du WCS) |
| `ON_STANDBY` | L'élément a quitté le mode édition | Désactive le bouton, appelle `ShowEncoderControls(false)`, envoie la commande WCS finale si elle a changé |

### WCS / unité : l'écran d'état GC (a14)

Le sélecteur de WCS a été retiré de l'écran de statut. Le bouton G5X / G2X de la vue `gc_status` (deux lignes : le WCS actif au-dessus de l'unité de travail, par exemple `G54` / `G21`, occupant la colonne de gauche) ouvre l'**écran d'état GC** (`gcStateScreen`, `main/display/cnc/screens/gc_state_screen.cpp/.h`, type d'écran `gc_state`). Le bouton reste accessible même lorsque la vue est par ailleurs désactivée, car l'écran protège ses propres éditions. Flux UX : [gc_state_screen.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/gc_state_screen.md).

Écran d'état GC :

- Affiche le rapport d'état du parseur (`[GC:…]`, valeur `parser_state`), en lecture seule.
- **Bouton G5X :** édité comme l'ancien élément WCS de l'écran de statut : activer → l'encodeur / les flèches parcourent G54…G59 (`nextWcs()`, avec bouclage ; une valeur étendue `G59.x` ou inconnue repart de G54 / G59) → désactiver l'envoie, uniquement si elle a changé et reste autorisée. Le bouton affiche le WCS qu'il enverra (G54 actif → `G55`).
- **Bouton d'unité :** change l'unité de travail **et** l'unité de rapport ensemble, sans confirmation : mm = `G21` + `$13=0` (`$report_inches=false` sur FluidNC), in = `G20` + `$13=1` (`$report_inches=true`) ; la référence est l'unité de rapport, et non G20/G21. L'unité de rapport est relue ensuite. Le réglage persiste sur grbl / grblHAL (`$13` dans l'EEPROM), et seulement en RAM sur FluidNC. Le bouton affiche l'autre unité de rapport.
- Les deux boutons ne sont activés que lorsque la machine est à l'état Idle, connectée (sauf si `NO_CONNECTION_LOCK`), déverrouillée et qu'aucun travail n'est en cours ou en pause (`canChangeModalState()`, partagé avec le bouton WCS de l'écran de jog).
- `sendModalCommand(cmd)` envoie la commande modale, puis redemande l'état du parseur (`$G`) là où le firmware ne pousse pas lui-même `[GC:]` (FluidNC le fait) ; en cas d'échec, il émet un bip d'erreur et retourne false. `unitCode(parser_state)` retourne `G20` ou `G21` (la dernière correspondance gagne, `G21` par défaut).

### Unités de position (`position_unit.h`, a14)

De petites étiquettes `mm` / `in` se situent juste après les titres MPos / WPos (`updatePositionUnitLabels()`) : l'unité des positions dans le rapport de statut (`report_unit`, issue de `$13` / `report_inches`), **et non** G20/G21. `positionUnitText(rotary)` (degrés pour un axe rotatif) et `parserStateHasWord()` sont partagées par les écrans de statut, de jog, de sonde et de changement d'outil, qui l'utilisent également pour le badge du WCS actif.

---

## Commandes G-code envoyées

| Action | Commande | Priorité |
|---|---|---|
| Override de vitesse +10 % | `GRBL_RT_FEED_INC_10` | élevée |
| Override de vitesse −10 % | `GRBL_RT_FEED_DEC_10` | élevée |
| Réinitialisation de l'override de vitesse | `GRBL_RT_FEED_100_PERCENT` | normale |
| Override de broche +10 % | `GRBL_RT_SPINDLE_INC_10` | élevée |
| Override de broche −10 % | `GRBL_RT_SPINDLE_DEC_10` | élevée |
| Réinitialisation de l'override de broche | `GRBL_RT_SPINDLE_100_PERCENT` | élevée |
| Rapid 25 % | `GRBL_RT_RAPID_25_PERCENT` | normale |
| Rapid 50 % | `GRBL_RT_RAPID_50_PERCENT` | normale |
| Rapid 100 % | `GRBL_RT_RAPID_100_PERCENT` | élevée |
| Broche sens horaire | `M3` | normale |
| Broche sens antihoraire | `M4` | normale |
| Broche arrêtée | `M5` | normale |
| Basculement de la brume de refroidissement | `GRBL_RT_COOLANT_MIST_TOGGLE` | élevée |
| Basculement de l'arrosage | `GRBL_RT_COOLANT_FLOOD_TOGGLE` | élevée |
| Les deux refroidissements arrêtés (M9) | bascule brume + bascule arrosage | élevée × 2 |
| Demande de statut | `GRBL_RT_STATUS_REPORT` | normale |
| Déblocage de l'alarme | `$X` | normale |
| Arrêt d'avance (pause) | `GRBL_RT_FEED_HOLD` | élevée |
| Démarrage du cycle (reprise) | `GRBL_RT_CYCLE_START` | normale |
| Sélection du WCS | `G54`…`G59` (depuis l'écran d'état GC) | normale |
| Vitesse d'avance | `F<value>`, saisie et affichée dans l'unité de travail ; une valeur inchangée n'est pas envoyée (a14) | normale |
| Vitesse de broche | `S<value>` | normale |
| Actualisation de l'état du parseur | `$G` après F / S (pas sur FluidNC, qui pousse `[GC:]` lors des changements de S / F) | normale |
| STOP | arrête d'alimenter le flux de l'hôte, puis soft reset `0x18` (vide le planificateur) | élevée |

---

## Abonnements de valeurs

Tous les abonnements sont enregistrés dans `initializeEventHandlers()` et supprimés dans `prepareForDestruction()`.

```mermaid
flowchart LR
    subgraph "Abonnements ESP3DValues"
        AX["axis_count"]
        BB["buffer_blocks"]
        SS["server_status"]
        PS["pin_states"]
        MX["position_mx/my/mz/ma/mb/mc"]
        WX["position_wx/wy/wz/wa/wb/wc"]
        FO["feed_override"]
        RO["rapid_override"]
        SO["spindle_override"]
        FR["feed_rate"]
        SPD["spindle_speed"]
        PAR["parser_state"]
        JS["job_status"]
        JP["job_progress"]
        FS["firmware_status"]
    end
    AX --> on_axis_count_update
    BB --> on_planner_buffer_update
    SS --> on_connection_status_update
    PS --> on_pins_state_update
    MX --> on_positions_update
    WX --> on_positions_update
    FO --> on_overrides_update
    RO --> on_overrides_update
    SO --> on_overrides_update
    FR --> on_overrides_update
    SPD --> on_overrides_update
    PAR --> on_parser_state_update
    JS --> on_job_status_update
    JP --> on_job_progress_update
    FS --> on_firmware_status_update
```

### Détails du comportement des callbacks

| Callback | Comportement principal |
|---|---|
| `on_axis_count_update` | Borné à 1–6 ; appelle `updatePositionsAreaMode()` qui relance `showPositionsMode()` |
| `on_positions_update` | **Limité** : 250 ms par groupe (WPos/MPos suivis séparément). Les mises à jour en attente sont vidées par `position_flush_timer`. Ne met à jour `lv_label_set_text()` que sur les libellés déjà visibles ; les changements de mise en page sont différés vers les chemins de changement de mode. |
| `on_pins_state_update` | **Détection de changement** : compare avec `last_known_pin_states` ; ignore toutes les opérations de style LVGL si la chaîne est identique. Déclenché jusqu'à 10 Hz par l'interrogation de l'état du CNC ; la détection de changement évite les appels redondants à `lv_obj_set_style_*`. |
| `on_connection_status_update` | Associe `"C"` → `systemSetLockState(false)` ; toute autre valeur → `systemSetLockState(true)`. Appelle `updateActionAreaState()`. |
| `on_overrides_update` | Aiguille selon `ESP3DValuesIndex` : met à jour le texte de `feed_override_item_id` (`F: X%`), le texte de `spindle_override_item_id` (`S: X%`), `rapid_override_label`, `feed_value_label` ou `spindle_value_label`. |
| `on_parser_state_update` | Extrait le WCS (`extractWCS`), l'avance (valeur `F`), la broche (valeur `S`) ; met à jour les libellés correspondants ; appelle `updateMCodeButtonsState()`. |
| `on_job_status_update` | Met à jour le texte de `job_status_label`. |
| `on_job_progress_update` | Met à jour le texte de `job_progress_label` et la valeur de `job_progress_bar` avec animation. |
| `on_planner_buffer_update` | **Limité** : 500 ms. Définit la valeur de `planner_progress_bar` ; appelle `updatePlannerProgressBarStyle()` pour colorer la barre en vert/orange/rouge (≥ 73 % → vert, ≥ 40 % → orange, < 40 % → rouge). |
| `on_firmware_status_update` | Si `current_buttons_mode == control`, appelle `updateButtonsArea()` pour basculer l'icône du bouton 2 entre PAUSE et RESUME. |

---

## Zone d'actions — Logique d'activation / désactivation

```mermaid
flowchart TD
    UAA["updateActionAreaState()"]
    UAA --> L1{"ui_manager.getLockState()?"}
    L1 -- Yes --> Disable
    L1 -- No --> L2{"server_status == 'C'?\n(skipped if NO_CONNECTION_LOCK)"}
    L2 -- No --> Disable
    L2 -- Yes --> Enable
    Disable["should_enable = false"]
    Enable["should_enable = true"]
    Disable --> Changed{"action_area_enabled changed?"}
    Enable --> Changed
    Changed -- No --> NoOp["no-op"]
    Changed -- Yes --> Apply["enableAllActionItems(should_enable)"]
    Apply --> PanelItems["panel_component->disableItem() for all view items"]
    Apply --> VButtons["VirtualButtonsComponent: update buttons with enabled flag"]
    Apply --> LVState["lv_obj_add/clear_state(LV_STATE_DISABLED) on action buttons"]
```

Le bouton G5X / G2X est toujours réactivé après la désactivation par lots : il ne fait qu'ouvrir l'écran d'état GC, dont les éditions y sont protégées.

**Règles contextuelles des boutons (a14) :**

- OK (SET) : désactivé dans la vue de statut du travail (aucun élément éditable) ; le mode édition est quitté d'abord afin que l'utilisateur puisse toujours en sortir.
- STOP : activé uniquement tant que la machine bouge ou est en attente, ou qu'un travail est transmis (un travail transmis par l'hôte peut se trouver entre deux rapports de statut alors que le firmware signale encore IDLE) ; cela dépend aussi du statut du travail.
- PAUSE / RESUME : feed hold en RUN / JOG, démarrage du cycle en HOLD.
- L'activation ne s'applique qu'à la vue visible : les vues masquées restent désactivées, sinon l'encodeur naviguerait vers des éléments invisibles. Lorsque la désactivation fait perdre le focus au panneau, il est rendu au premier élément activé de la vue visible.
- Les tables vue → id d'élément sont réinitialisées par instance (des id obsolètes pourraient désigner les éléments du panneau de l'instance suivante).

**Affichage de l'avance et de la broche (a14) :** F est saisie et affichée dans l'unité de travail (G20/G21), comme les vitesses d'avance du jog ; le F de `[GC:]` est converti pour l'affichage lorsque le firmware le rapporte dans une autre unité (FluidNC rapporte toujours mm/min : `F254` pour `F10` en G20). Valider une valeur inchangée (éventuellement arrondie) n'envoie rien, donc l'avance programmée n'est jamais modifiée. `r` = réel (rapport de statut `FS:`), `s` = réglé (état du parseur).

**Restauration de la vue et du focus (a14) :** quitter la vue pour une zone de saisie ou une boîte de message mémorise la vue actuelle et l'élément ayant le focus (les id d'éléments changent à la recréation) ; les deux sont restaurés à la fin de `create()`.

---

## Couleurs des boutons de codes M

La vue 3 (`spindle_coolant`) affiche les boutons M3/M4/M5 et M7/M8/M9. La couleur de leur arrière-plan reflète l'état actuel de la machine, analysé depuis `ESP3DValuesIndex::parser_state` via `esp3dGcodeHandler.parseMCodes()`.

| État | Arrière-plan | Couleur de l'icône |
|---|---|---|
| Actif | `ESP3D_ACCENT_ACTIVE_COLOR` | jeton `text_on_active` |
| Inactif | `ESP3D_SCREEN_BACKGROUND_COLOR` | jeton `text_primary` |

Règles par défaut lorsque l'état du parseur est ambigu :
- Aucun code M de broche signalé → M5 affiché comme actif.
- Aucun code M de refroidissement signalé → M9 affiché comme actif.
- M7 et M8 peuvent coexister ; M9 exclut les deux.

`updateMCodeButtonsState()` est appelée depuis `on_parser_state_update`, `encoder_event_handler`, `showActionView()` et `enableAllActionItems()`.

## Détails du mappage du potentiomètre

```
pot_value (0–100)
     ↓
If preset_action_view_ != -1:
    pot_value += potentiometer_shift_
    pot_value = ((pot_value % 50) + 50) % 50   ← wrap into 0–49
     ↓
cycle_pos = pot_value % 50
 0– 9  → overrides
10–19  → rapid_gcodes
20–29  → gc_status
30–39  → spindle_coolant
40–49  → job_status
```

`potentiometer_shift_` est calculé dans `performInitialSetup()` de la manière suivante :

```
potentiometer_shift_ = (preset_action_view_ - natural_view) * 10
```

afin que la position de repos physique du potentiomètre corresponde à la vue prédéfinie sans que l'utilisateur ait besoin de tourner le bouton.

---

## Sécurité des transitions d'écran

Les transitions d'écran suivent la chaîne de macros globale au projet `ESP3D_TRANSITION_START` / `ESP3D_CLEANUP_TIMER_BODY` / `ESP3D_TRANSITION_TIMER_BODY` (voir [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md)) :

1. `cleanup_timer_cb` se déclenche après `ESP3D_TRANSITION_SCREEN_DELAY_MS` : appelle `prepareForDestruction()` et planifie `transition_timer`.
2. `transition_timer_cb` se déclenche après le second délai : appelle `createScreen()` sur l'écran cible.
3. `onScreenDestroy` se déclenche lorsque LVGL détruit l'arborescence d'objets de l'ancien écran.

Les garde-fous `is_prepared_for_destruction_` et `cleanup_executed_` empêchent un double nettoyage si l'utilisateur déclenche une seconde transition avant que le premier minuteur ne se déclenche.

Lorsque l'écran laisse la place à un écran de saisie ou de boîte de messages, `resume_action_view_` est défini sur `current_action_view` avant l'appel à `prepareForDestruction()`. Lors de la recréation, `performInitialSetup()` lit `resume_action_view_` et le convertit en `preset_action_view_` afin que la même vue soit restaurée automatiquement.

---

## Création différée des composants

`createDeferredComponents()` planifie un `lv_timer` à usage unique à `ESP3D_DEFERED_SCREEN_CREATION_DELAY_MS` (100 ms) pour créer :

- `FirmwareStatusComponent` — superposition dans le coin supérieur gauche ; affiche la chaîne d'état du firmware. Voir [firmware_status.md](firmware_status.md).
- `ConnectionStatusComponent` — superposition dans le coin supérieur droit ; affiche l'état du transport/du serveur. Voir [grbl_module_connection_status.md](grbl_module_connection_status.md).

La référence du minuteur est stockée dans `deferred_components_timer` afin que `prepareForDestruction()` puisse l'annuler si l'écran est détruit avant son déclenchement (par ex. navigation rapide).

---

## API publique

### `setInitialState(ActionView view, ButtonsMode buttons_mode)`

Préconfigure la vue et le mode des boutons que `create()` appliquera. Doit être appelé avant `create()`. Passez −1 à l'un ou l'autre paramètre pour utiliser les valeurs par défaut (vue pilotée par le potentiomètre, mode navigation).

| Paramètre | Type | Par défaut | Description |
|---|---|---|---|
| `view` | `ActionView` (correspond à `ActionAreaView`) | −1 | Vue affichée à l'entrée dans l'écran |
| `buttons_mode` | `ButtonsMode` (correspond à `ButtonsAreaMode`) | −1 | Mode des boutons à l'entrée |

Appelé par `main_screen.cpp` lorsqu'il lance l'écran d'état depuis un contexte particulier (par ex. un travail en cours → vue `job_status` en mode `control`).

### `create()`

Crée et active l'écran d'état. Lève une `std::runtime_error` en cas d'échec d'allocation critique (conteneur de l'écran, composant de panneau). Les échecs non critiques (composants d'état du firmware/de la connexion) sont journalisés mais n'interrompent pas la création.

---

## Résolution de la lettre des axes

`axisLetterAt(uint32_t i)` résout la lettre affichée pour l'index d'axe `i` :

1. Lit `ESP3DValuesIndex::axis_names` (renseigné à partir de la réponse UVW de grblHAL `$376`).
2. Revient à `"XYZABC"` s'il n'est pas défini (FluidNC, grblHAL ≤3 axes).

La correspondance des états des broches dans `updatePinsStates()` utilise également `axisLetterAt()` pour associer correctement les rapports `|Pn:` de grblHAL aux axes UVW renommés.

---

## Compilation conditionnelle

| Indicateur de fonctionnalité | Lorsque désactivé | Lorsque activé |
|---|---|---|
| `ESP3D_HARDWARE_ENCODER_FEATURE` | Aucun encodeur physique ; émulation de l'encodeur via les boutons 1/2 lors de l'édition | Les événements de l'encodeur physique sont acheminés via `encoder_event_handler` |
| `ESP3D_HARDWARE_POTENTIOMETER_FEATURE` | Aucun potentiomètre physique ; 5 boutons-icônes remplacent la barre de progression pour la sélection de la vue | Les `steps` du potentiomètre pilotent `mapPotentiometerToView()` + la barre de progression |
| `ESP3D_HARDWARE_SWITCH_FEATURE` | Aucun interrupteur physique ; la barre de titre devient un bouton tactile qui fait défiler `mpos_only` → `wpos_only` → `mpos_and_wpos` | L'interrupteur à 4 positions pilote directement `PositionsAreaMode` |
| `ESP3D_NO_CONNECTION_LOCK_FEATURE` | `on_connection_status_update` verrouille la zone d'action lorsque la connexion est perdue | L'état de la zone d'action est indépendant de l'état de la connexion |

---

## Contraintes de performance LVGL

Conformément aux contraintes LVGL globales au projet (mono-thread sur le Core 1) :

| Technique | Où elle est appliquée |
|---|---|
| **Callbacks limités** | `on_positions_update` (250 ms, horodatages WPos/MPos distincts) ; `on_planner_buffer_update` (500 ms) |
| **Minuteur de vidange** | `position_flush_timer` (300 ms à usage unique) traite les mises à jour de position en attente qui avaient été limitées |
| **Détection des changements** | `on_pins_state_update` — ignore tous les appels à `lv_obj_set_style_*` lorsque la chaîne des broches est identique |
| **Création paresseuse des objets** | Les libellés de positions et les conteneurs de vue d'action ne sont créés qu'à la première utilisation |
| **Affichage/masquage au lieu de création/suppression** | Tous les ensembles de libellés de positions et les 5 conteneurs de vue sont masqués, et non détruits, lors d'un changement de mode/de vue |
| **Composants lourds différés** | `FirmwareStatusComponent` et `ConnectionStatusComponent` sont créés 100 ms après la création de l'écran |
| **Suppression du son** | `ESP3D_SAVE_SOUND_STATE_AND_DISABLE` entoure les séquences de changement de vue qui déclencheraient autrement plusieurs bips superposés |

---

## Dépendances

| Composant | Rôle | Référence |
|---|---|---|
| `GenericScreen` | Conteneur d'écran de base + boutons virtuels | [screen_base_infrastructure.md](screen_base_infrastructure.md) |
| `PanelComponent` | Navigation entre les éléments focalisables + distribution à l'encodeur | [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) |
| `FirmwareStatusComponent` | Superposition d'état en haut à gauche | [firmware_status.md](firmware_status.md) |
| `ConnectionStatusComponent` | Superposition de connexion en haut à droite | [grbl_module_connection_status.md](grbl_module_connection_status.md) |
| `VirtualButtonsComponent` | Gestion des boutons physiques/virtuels + émulation interrupteur/potentiomètre | [Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) |
| `inputScreen` | Modale de saisie numérique/textuelle (avance, vitesse de broche) | [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) |
| `messageBoxScreen` | Modale d'information/de confirmation (infos GC) | [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) |
| `ESP3DValues` / `esp3dXValues` | Système observable — tout l'état CNC | [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) |
| `esp3dGcodeHandler` | Envoi G-code + utilitaires d'analyse (`parseMCodes`, `extractValue`, `extractWCS`) | [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) |
| `UIManager` / `ui_manager` | Jetons de thème, état de verrouillage, enregistrement des écrans | [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) |
| `ESP3DTranslationService` | Traduction des libellés | [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) |


## Documents de conception (dépôt)

- [status_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/status_screen.md)
- [status_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/status_screen.md)
