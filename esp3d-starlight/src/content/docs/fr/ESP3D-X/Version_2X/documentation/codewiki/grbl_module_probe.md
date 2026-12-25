---
title: "grbl_module_probe"
---

# grbl_module_probe

## Introduction

`grbl_module_probe` est l'**écran de sonde de longueur d'outil / zéro pièce** propre au firmware grbl. Il fournit une interface de sonde CNC plein écran qui exécute un cycle de sonde G38.2 en deux passes sur n'importe quel axe disponible, permet à l'utilisateur de configurer quatre paramètres par axe (décalage, course maximale, distance de rétractation, vitesse d'avancement), affiche en temps réel les positions pièce et machine, montre les états actifs des broches de butée et de sonde, et écrit le résultat dans le système de coordonnées pièce via `G10 L20 P0`.

**Fichiers source :**
- `main/display/cnc/grbl/screens/probe_screen.cpp` — implémentation complète (namespace `probeScreen`)
- `main/display/cnc/grbl/screens/probe_screen.h` — API publique (`create`, `setReturnScreen`, `clearResult`, `getResult`, `ProbeResult`)

L'écran est un module grbl de premier plan : il s'abonne directement aux observables `ESP3DValues`, envoie du G-code via `esp3dGcodeHandler` et s'intègre au système de verrouillage partagé `UIManager` pour le contrôle d'accès selon la connexion.

---

## Aperçu de l'architecture

```mermaid
graph TD
    subgraph grbl_module["grbl_module (UI_Framework_&_Screens)"]
        PS[probeScreen namespace\ngrbl/screens/probe_screen.cpp]
        PH[probe_screen.h\nProbeResult · create · setReturnScreen]
    end

    subgraph ui_components["Composants UI"]
        GS[GenericScreen]
        PC[PanelComponent\n4 éléments de paramètres de sonde]
        VBC[VirtualButtonsComponent\nOK · Lecture/Arrêt · Retour]
        FSC[FirmwareStatusComponent]
        CSC[ConnectionStatusComponent\ngrbl_module_connection_status]
        IS[inputScreen\néditeur numérique]
    end

    subgraph values["Cœur - ESP3DValues"]
        FW[firmware_status]
        PRB[probe_status]
        ERR[last_error_status]
        AC[axis_count]
        PIN[pin_states]
        WP[position_wx…wc]
        MP[position_mx…mc]
        SS[server_status]
    end

    subgraph gcode["Intégration du firmware CNC"]
        GH[esp3dGcodeHandler\nsendGcode]
    end

    subgraph router["grbl_module_screen_router"]
        SR[esp3d_screen_type.cpp\ncreateScreen]
    end

    subgraph caller["Écran appelant"]
        CTS[change_tool_screen\nou main_screen]
    end

    caller -->|"setReturnScreen()\ncreateScreen(probe)"| SR
    SR -->|"probeScreen::create()"| PS
    PS -->|"possède"| GS
    GS -->|"héberge"| VBC
    GS -->|"héberge"| PC
    PS -->|"création différée"| FSC
    PS -->|"création différée"| CSC
    PS -->|"s'abonne à"| FW
    PS -->|"s'abonne à"| PRB
    PS -->|"s'abonne à"| ERR
    PS -->|"s'abonne à"| AC
    PS -->|"s'abonne à"| PIN
    PS -->|"s'abonne à"| WP
    PS -->|"s'abonne à"| MP
    PS -->|"s'abonne à"| SS
    PS -->|"sendGcode(G38.2 / G1 / G10 / ? / !)"| GH
    PS -->|"show_numeric_input()"| IS
    IS -->|"probeParamInputCallback()"| PS
    caller -->|"getResult()"| PH
```

---

## UI Layout

```
┌─────────────────────────────────────────┐
│  [FirmwareStatus]       [ConnStatus]    │  ← overlays, deferred
│                                         │
│              [Z]                        │  ← btnAxe (axis selector)
│          0000.000                       │  ← position_big_label (WPos)
│        MPos:0000.000                    │  ← position_small_label (MPos)
│                                         │
│  ┌──────────────┐  ┌──────────────┐    │
│  │  O: 10.0     │  │  T: -50.0   │    │  ← Offset | MaxTravel
│  └──────────────┘  └──────────────┘    │
│  ┌──────────────┐  ┌──────────────┐    │
│  │  R: 3.0      │  │  F: 200     │    │  ← Retract | FeedRate
│  └──────────────┘  └──────────────┘    │
│                                         │
│  [status label ...........]  [●/✓/✗]  │  ← probe_status_label + icon/spinner
│                                         │
│  [X][Y][Z]          [A][B][C][P][O]   │  ← pin state indicators
│                                         │
│  [OK]          [▶/■]         [←]       │  ← VirtualButtons
└─────────────────────────────────────────┘
```

- **`btnAxe`** — puce d'axe en haut au centre. Appuyable sur les versions uniquement tactiles (parcourt tous les axes) ou uniquement sur l'emplacement d'axe étendu sur les versions avec sélecteur matériel. Devient une icône `lock_b` lorsque le sélecteur est en position 3 sur les machines à ≤3 axes.
- **`position_big_label`** — position de travail actuelle (WPos) de l'axe sélectionné, grande police (22 px).
- **`position_small_label`** — position machine actuelle (MPos), préfixée `MPos:`, police moyenne (14 px).
- **Boutons de paramètres de sonde** — grille 2×2, chacun navigable via `PanelComponent` et appuyable pour ouvrir un éditeur numérique.
- **Barre d'état** — à gauche : étiquette de texte défilante ; à droite : spinner LVGL (actif) ou icône (`ok_b` vert / `close_b` rouge).
- **Indicateurs d'état des broches** — jusqu'à 8 carrés compacts (X Y Z A B C P O), masqués lorsque la broche est inactive.
- **Boutons virtuels** — OK (basculer le mode encodeur), Play/Stop (démarrer/interrompre la sonde), Back (retour).

---

## Types de données

### `ProbeResult` (public, `probe_screen.h`)

```cpp
enum class ProbeResult : uint8_t {
    NONE      = 0,  // no probe performed / result cleared
    SUCCESS   = 1,  // completed successfully
    FAILED    = 2,  // error, alarm, or no contact
    CANCELLED = 3   // user cancelled
};
```

Utilisé pour la communication entre écrans. L'écran appelant (par ex. `change_tool_screen`) lit cette valeur après le retour de l'utilisateur depuis l'écran de sonde via `probeScreen::getResult()`.

### `ProbeState` (privé, machine à états interne)

```cpp
enum class ProbeState {
    IDLE,         // ready to start
    PRE_CHECK,    // sent "?", waiting for Idle
    SEEK,         // G38.2 fast pass in progress
    RETRACT,      // retract move in progress
    FEED,         // G38.2 slow precise pass in progress
    APPLY_OFFSET, // G10 L20 P0 in progress
    SUCCESS,      // terminal — probe OK
    FAILED,       // terminal — error / no contact
    CANCELLED     // terminal — user stopped
};
```

### `ProbeAxisValues` (privé, paramètres par axe)

```cpp
struct ProbeAxisValues {
    float offset;      // Probe offset applied via G10 L20 P0 (mm)
    float max_travel;  // Max probe travel distance; negative = toward workpiece (mm)
    float retract;     // Retract distance after fast contact (mm, always positive)
    float feed_rate;   // Fast-pass feed rate (mm/min); slow pass = feed_rate / 2
};
```

Stocké dans un `std::map<uint32_t, ProbeAxisValues>` indexé par l'index réel de l'axe (0=X, 1=Y, 2=Z, 3=A/U, 4=B/V, 5=C/W). Les valeurs survivent aux changements de nombre d'axes : `initializeProbeAxisValues()` n'insère que les entrées manquantes, en préservant toute modification effectuée par l'utilisateur pendant la session.

### `ProbeInputContext` (privé, état de l'éditeur de saisie)

```cpp
struct ProbeInputContext {
    std::string title;
    std::string value;
    std::string unit;
    float min_value;
    float max_value;
    int decimal_places;
};
```

Rempli par `openInputEditorForProbeParam()` juste avant le lancement de `inputScreen::show_numeric_input()`. Conservé dans une variable statique car l'écran de saisie est un écran LVGL distinct qui détruit et recrée le contexte de l'écran de sonde.

---

## Machine à états de la séquence de sonde

```mermaid
stateDiagram-v2
    direction LR

    [*] --> IDLE : écran créé

    IDLE --> PRE_CHECK : Bouton 1 (Lecture)\nstartProbeSequence()
    PRE_CHECK --> SEEK : firmware_status == IDLE\nsendProbeCommand(SEEK)
    PRE_CHECK --> FAILED : firmware_status == ALARM/error
    SEEK --> RETRACT : PRB contact == 1\nsendProbeCommand(RETRACT)
    SEEK --> FAILED : PRB contact == 0
    SEEK --> FAILED : firmware_status == ALARM/error
    RETRACT --> FEED : firmware_status == IDLE\nsendProbeCommand(FEED)
    RETRACT --> FAILED : firmware_status == ALARM/error
    FEED --> APPLY_OFFSET : PRB contact == 1\nsendProbeCommand(APPLY_OFFSET)
    FEED --> FAILED : PRB contact == 0
    FEED --> FAILED : firmware_status == ALARM/error
    APPLY_OFFSET --> SUCCESS : firmware_status == IDLE
    APPLY_OFFSET --> FAILED : firmware_status == ALARM/error

    SEEK --> CANCELLED : Bouton 1 (Arrêt)\nstopProbeSequence()
    RETRACT --> CANCELLED : Bouton 1 (Arrêt)
    FEED --> CANCELLED : Bouton 1 (Arrêt)
    APPLY_OFFSET --> CANCELLED : Bouton 1 (Arrêt)

    PRE_CHECK --> FAILED : délai dépassé
    SEEK --> FAILED : délai dépassé
    RETRACT --> FAILED : délai dépassé
    FEED --> FAILED : délai dépassé
    APPLY_OFFSET --> FAILED : délai dépassé

    SUCCESS --> IDLE : Bouton 1 (Lecture) pressé à nouveau
    FAILED --> IDLE : Bouton 1 (Lecture) pressé à nouveau
    CANCELLED --> IDLE : Bouton 1 (Lecture) pressé à nouveau
```

**États actifs** (indicateur de chargement visible, le bouton Lecture devient Arrêt) : `PRE_CHECK`, `SEEK`, `RETRACT`, `FEED`, `APPLY_OFFSET`.

**États finaux** (icône visible, `ProbeResult` défini) : `SUCCESS` → `ok_b` vert ; `FAILED` / `CANCELLED` → `close_b` rouge.

Les transitions sont pilotées par deux callbacks d'abonnement indépendants :
- `on_firmware_status_update` — réagit à `"IDLE"` / `"RUN"` / `"ALARM"` / `"error:"` dans l'observable `firmware_status`.
- `on_probe_status_update` — analyse `[PRB:x,y,z:0|1]` dans l'observable `probe_status`.

---

## Commandes G-code

| Phase | Modèle de commande | Exemple (axe Z) | Notes |
|---|---|---|---|
| `PRE_CHECK` | `?` (temps réel) | `?` | Requête d'état temps réel à haute priorité |
| `SEEK` | `G91 G38.2 [axis][max_travel] F[feed_rate]` | `G91 G38.2 Z-50.0 F200` | Relatif, s'arrête au contact ou en fin de course |
| `RETRACT` | `G91 G1 [axis][±retract] F[feed_rate]` | `G91 G1 Z3 F200` | La direction est opposée au signe de `max_travel` ; vitesse d'avancement de l'utilisateur depuis a14 (était un `F200` fixe) |
| `FEED` | `G91 G38.2 [axis][max_travel] F[feed_rate/2]` | `G91 G38.2 Z-50.0 F100` | Demi-vitesse pour la précision |
| `APPLY_OFFSET` | `G10 L20 P0 [axis][offset]` | `G10 L20 P0 Z10.0` | Définit le zéro WCS avec le décalage d'épaisseur de plaque |
| Arrêt / délai dépassé | `!` (temps réel) | `!` | Maintien d'avancement à haute priorité envoyé par `stopProbeSequence()` |

`[axis]` est résolu via `getAxisLetter(real_index)`, qui lit l'observable `axis_names` (`"XYZUVW"` / `"XYZABC"`) en respectant le renommage UVW de grblHAL `$376`. Repli sur `"XYZABC"` s'il n'est pas défini (grbl standard utilise toujours `"XYZABC"`).

---

## Système de paramètres de sonde

Les quatre paramètres sont affichés dans une grille de boutons 2×2 et sont modifiables indépendamment pour chaque axe :

| Index du bouton | Libellé court | Libellé complet | Unité | Contraintes | Défaut Z | Défaut X/Y |
|---|---|---|---|---|---|---|
| 0 | `O:` | Décalage | mm / pouce | −9999.9 … +9999.9, 3 décimales | 10.0 | 0.0 |
| 1 | `T:` | Course maximale | mm / pouce | −9999.9 … +9999.9, 3 décimales | −50.0 | +30.0 |
| 2 | `R:` | Distance de rétractation | mm / pouce | 0.0 … +9999.9, 3 décimales | 3.0 | 5.0 |
| 3 | `F:` | Vitesse d'avancement | mm ou pouce/min | 1.0 … +9999.9, 0 décimale (entier) | 200 | 300 |

Les jeux de valeurs par défaut diffèrent selon la famille d'axes :
- **X, Y** — décalage=0, course=+30, rétractation=5, avancement=300
- **Z** — décalage=10, course=−50 (négatif = vers la pièce), rétractation=3, avancement=200
- **A/B/C (rotatifs)** — décalage=0, course=+360, rétractation=10, avancement=100

### Flux d'édition

1. L'utilisateur appuie sur un bouton de paramètre (ou navigue avec l'encodeur puis appuie sur OK).
2. `onPanelEvent(ON_ACTIVE, item_id)` → `openInputEditorForProbeParam(item_id)`.
3. `inputScreen::show_numeric_input()` est lancé avec le titre, la valeur actuelle, l'unité, min/max et le nombre de décimales.
4. Lors de la confirmation, le callback de fonction C `probeParamInputCallback(value, user_data)` est déclenché.
5. `onProbeParamValueChanged(item_id, new_value)` met à jour `probe_axis_values_map[effective_index]` et actualise le libellé du bouton.
6. Le focus est restauré sur l'élément modifié et son surlignage de bordure est réappliqué.

La chaîne d'unité des éléments 0 à 2 est résolue depuis l'observable `current_unit` (`"1"` = pouce / autre = mm). L'élément 3 ajoute `/min` via le libellé de traduction `unit_per_min`.

---

## Gestion des axes

### Modes de sélection

| Drapeau de compilation | Cycle des axes | Comportement du verrouillage |
|---|---|---|
| Tactile uniquement (`!ESP3D_HARDWARE_SWITCH_FEATURE`) | Un appui sur `btnAxe` parcourt tous les axes réels (X→Y→Z→A→…→X) | Aucune position de verrouillage |
| Commutateur matériel (`ESP3D_HARDWARE_SWITCH_FEATURE`) | `btnAxe` cliquable uniquement lorsque `axis_count > 4` et `axis_index == 3` — parcourt les axes étendus (A/B/C) | Position 3 du commutateur sur une machine à ≤3 axes = verrouillage utilisateur |

### Index d'axe effectif

`getCurrentAxisEffectiveIndex()` fait correspondre l'emplacement d'interface (`axis_index` 0 à 3) et `extended_axis_index` à l'index réel de l'axe (0 à 5) :

| `axis_count` | `axis_index` | `extended_axis_index` | Index réel |
|---|---|---|---|
| ≤ 3 | 0/1/2 | — | 0/1/2 (X/Y/Z) |
| ≤ 3 | 3 | — | état de verrouillage (pas de sonde) |
| 4 | 0/1/2/3 | — | 0/1/2/3 (X/Y/Z/A) |
| ≥ 5 | 0/1/2 | — | 0/1/2 (X/Y/Z) |
| ≥ 5 | 3 | 0/1/2 | 3/4/5 (A/B/C) |

### Prise en charge du renommage UVW

L'étiquette d'axe affichée (`getAxisName` → `getAxisLetter`) ainsi que toutes les commandes G-code (`getAxisLetter`) résolvent les lettres d'axe à partir de l'observable `axis_names`. Sur une machine grblHAL avec `$376=1`, le 4e axe est sondé en `U` (et non `A`). Lorsque `axis_names` n'est pas défini (grbl standard, ou grblHAL ≤ 3 axes), la valeur de repli est `"XYZABC"`.

Chaque lettre d'axe est stockée dans un stockage statique par index (`static char letters[6][2]`) afin que le pointeur renvoyé reste valide au-delà de l'appel.

---

## Affichage de la position

Deux étiquettes LVGL affichent la position actuelle des axes, mise à jour par des abonnements `ESP3DValues` aux douze observables de position :

- **`position_big_label`** — WPos (`position_wx` … `position_wc`), grande police (22 px).
- **`position_small_label`** — MPos (`position_mx` … `position_mc`), préfixé par `MPos:`, police moyenne (14 px).

### Limitation de débit (couche 3)

Les callbacks de position se déclenchent à 10 Hz (un par champ du rapport d'état). Un intervalle d'affichage minimal de 250 ms évite de saturer LVGL :

- Les groupes WPos et MPos conservent des **horodatages distincts** (`last_wpos_display_update_ms` / `last_mpos_display_update_ms`) car tous les callbacks d'un même rapport d'état arrivent dans le même tick LVGL. Un horodatage partagé affamerait le second groupe.
- Lorsque le débit est limité, un indicateur d'attente par groupe est positionné (`wpos_update_pending` / `mpos_update_pending`). Un `position_flush_timer` se déclenche toutes les 300 ms pour rattraper d'éventuelles mises à jour manquées.
- Lorsque l'axe affiché reçoit une nouvelle valeur et que la porte de limitation est franchie, l'indicateur d'attente correspondant est effacé immédiatement.

---

## Indicateurs d'état des broches

Huit petites étiquettes carrées indiquent l'activité des broches de butée et de sonde :

| Index | Broche | Caractère source | Visibilité |
|---|---|---|---|
| 0–5 | X Y Z A B C (ou U V W selon `$376`) | `getAxisLetter(i)` | Masquée quand l'index ≥ `axis_count` |
| 6 | Sonde déclenchée (P) | `'P'` (fixe) | Emplacement toujours visible |
| 7 | Sonde déconnectée (O) | `'O'` (fixe) | Extension grblHAL ; mutuellement exclusif avec P |

Les étiquettes se trouvent dans deux conteneurs `LV_FLEX_FLOW_ROW` :
- `pins_container_linear` — X, Y, Z (en haut à gauche, position absolue).
- `pins_container_rotary` — A, B, C, P, O (en haut à droite, `LV_ALIGN_TOP_RIGHT`).

Les éléments flex masqués n'occupent aucun espace horizontal, si bien que `O`, qui réutilise l'emplacement de `P`, n'ajoute aucun coût de mise en page.

### Détection de changement (couche 2)

`on_pins_state_update()` compare la chaîne `|Pn:` entrante à `last_known_pin_states[12]` avec `strcmp`. Toutes les opérations LVGL de masquage/affichage sont ignorées lorsque la chaîne est inchangée — le callback se déclenche à 10 Hz avec des valeurs identiques entre deux événements réels de broche.

### Porte sonde déconnectée (`|Pn:O`)

`probe_disconnected_` est positionné par `updatePinsStates()` à partir du caractère `'O'`. Deux effets s'appliquent :

1. **Bouton Play désactivé de manière préventive** — `update_button(1, &play_b, false)` tant qu'aucune séquence de sonde active n'est en cours, afin que l'interface signale le problème avant que l'utilisateur n'appuie.
2. **Porte défensive de `startProbeSequence()`** — même si le bouton était appuyé alors que la sonde est déconnectée, la fonction refuse, affiche la traduction `probe_error_disconnected` et émet un bip d'erreur.

---

## Porte de verrouillage et de connexion

L'écran participe au système de verrouillage à deux niveaux de `UIManager` :

| Niveau de verrouillage | Déclencheur | Effet |
|---|---|---|
| **Verrouillage système** | `server_status ≠ "C"` ou `canSendData() == false` | Bouton Play désactivé ; boutons des paramètres de sonde désactivés (`LV_STATE_DISABLED`) ; étiquettes de position estompées (opacité 30 %) |
| **Verrouillage utilisateur** | Commutateur en position 3 sur une machine à ≤ 3 axes | Même effet visuel ; étiquette d'axe remplacée par l'icône `lock_b` |

Les deux niveaux sont évalués ensemble dans `updateAxisDisplay()` via `ui_manager.getLockState()`. `on_connection_status_update()` appelle `systemSetLockState()` immédiatement au changement d'état; `on_axis_count_update()` est différé via `pending_axis_display_update` jusqu'à ce que la connexion soit confirmée (`"C"`), ce qui évite une lecture erronée du nombre d'axes avant que le firmware ait répondu.

---

## Cycle de vie LVGL

```mermaid
sequenceDiagram
    participant SR as Routeur d'écran
    participant PS as probeScreen::create()
    participant LVGL as LVGL (Core 1)
    participant EV as ESP3DValues

    SR->>PS: create()
    PS->>LVGL: GenericScreen(probe, button_configs)
    PS->>LVGL: PanelComponent(container, onPanelEvent)
    PS->>LVGL: btnAxe + axe_label
    PS->>LVGL: position_big_label + position_small_label
    PS->>LVGL: createProbeParameterButtons(container) - 4 boutons
    PS->>LVGL: createProbeStatusBar(container)
    PS->>LVGL: pins_container_linear + pins_container_rotary + 8 étiquettes de broches
    PS->>EV: subscribe × 15 (firmware_status, probe_status,\nerror_status, axis_count, pin_states,\npositions×12, server_status)
    PS->>LVGL: lv_timer (différé) → FirmwareStatusComponent\n+ ConnectionStatusComponent
    PS->>LVGL: updateAxisDisplay() - état initial

    note over LVGL: Écran actif - les callbacks se déclenchent à ≤ 10 Hz

    PS->>LVGL: onButton1Release() → startProbeSequence()
    PS->>EV: firmware_status / probe_status pilotent la machine à états
    PS->>LVGL: setProbeUIState() - spinner / icône / étiquette / icône de bouton

    PS->>LVGL: onButton2Release() → cleanup_timer_cb
    PS->>PS: prepareForDestruction()\n  - unsubscribe × 15\n  - stopProbeSequence si actif\n  - suppression de position_flush_timer\n  - suppression de probe_timeout_timer
    PS->>LVGL: transition_timer_cb → createScreen(next_screen_target)
    LVGL->>PS: LV_EVENT_DELETE → onScreenDestroy()\n  - suppression de panel_component\n  - suppression de firmware_status_component\n  - suppression de connection_status_component\n  - ui_manager.unregisterScreen(probe)\n  - suppression de probe_screen_obj_instance
```

**Key invariants:**

- `prepareForDestruction()` est protégé par `ESP3D_PREPARE_DESTRUCTION_GUARD` — idempotent; appelable plusieurs fois sans risque.
- Les objets C++ de l'écran sont supprimés dans `onScreenDestroy` (déclenché par `LV_EVENT_DELETE` de LVGL), et non dans le minuteur de nettoyage.
- `FirmwareStatusComponent` et `ConnectionStatusComponent` sont créés dans un minuteur différé (`ESP3D_DEFERED_SCREEN_CREATION_DELAY_MS`) afin de garder `create()` rapide et d'éviter la contention d'objets LVGL pendant l'animation de chargement de l'écran.
- Le minuteur de délai d'expiration de la sonde (`probe_timeout_timer`) est un `lv_timer_t` à usage unique. Dans `probeTimeoutCallback`, le pointeur est mis à NULL **avant** l'appel à `stopProbeSequence()` — cela évite une double suppression car `stopProbeSequence()` tente également d'annuler le minuteur.

### Calcul du timeout

```
timeout_ms = clamp((seek + retract + feed times in min) × 60 × 1.5 + 5 s, 10 s, 300 s) × 1000   // a14
```

Appliqué dans `startProbeSequence()`. Le facteur de sécurité de 1,5× couvre la latence de communication ; la marge de +5 s couvre les retards de poignée de main. Le plafond de 300 s (120 s avant a14, trop court une fois prise en compte la passe FEED à demi-vitesse) empêche des timeouts indéfiniment longs en cas de paramètres mal configurés.

---

## Référence des abonnements

| `ESP3DValuesIndex` | Callback | Rôle |
|---|---|---|
| `firmware_status` | `on_firmware_status_update` | Pilote les transitions PRE_CHECK→SEEK→RETRACT→FEED→APPLY_OFFSET→SUCCESS/FAILED selon Idle/Run/Alarm |
| `probe_status` | `on_probe_status_update` | Analyse `[PRB:x,y,z:0\|1]` — détection de contact pour les phases SEEK et FEED |
| `last_error_status` | `on_error_status_update` | Tout message d'erreur du firmware pendant une sonde active → FAILED immédiat |
| `axis_count` | `on_axis_count_update` | Réinitialise la carte des valeurs d'axe ; actualise l'étiquette de l'axe et les affichages des paramètres de sonde |
| `pin_states` | `on_pins_state_update` | Carrés indicateurs des broches de butée/sonde ; définit le verrou `probe_disconnected_` |
| `position_wx` … `position_wc` | `on_positions_update` | DRO WPos (grande étiquette), bridé à 250 ms |
| `position_mx` … `position_mc` | `on_positions_update` | DRO MPos (petite étiquette), bridé à 250 ms |
| `server_status` | `on_connection_status_update` | Contrôle du verrouillage système ; `"C"` = déverrouillé, toute autre valeur = verrouillé |

---

## Référence de l'API publique

**Header:** `main/display/cnc/grbl/screens/probe_screen.h`

### `probeScreen::create()`

```cpp
void create();
```

Crée l'écran de sonde complet et en fait l'écran LVGL actif. Appelée exclusivement par le routeur d'écran grbl (`esp3d_screen_type.cpp::createScreen`). Lève une `std::runtime_error` en cas d'échec critique (échec d'abonnement, échec d'enregistrement auprès de l'UIManager). Les échecs non critiques des composants (`FirmwareStatusComponent`, `ConnectionStatusComponent`) sont journalisés et ignorés silencieusement — l'écran reste opérationnel sans ces widgets de surimpression.

### `probeScreen::setReturnScreen()`

```cpp
void setReturnScreen(ESP3DScreenType screen);
```

Remplace la destination de retour par défaut (écran `main`, `RETURN_SCREEN`) pour le bouton Retour et pour la navigation une fois la séquence terminée. Doit être appelée **avant** `create()` si une cible de retour non par défaut est nécessaire. La valeur est réinitialisée à `RETURN_SCREEN` lorsque l'écran est détruit.

### `probeScreen::clearResult()`

```cpp
void clearResult();
```

Réinitialise `last_result` à `ProbeResult::NONE`. Doit être appelée par l'écran d'ouverture avant d'empiler l'écran de sonde, afin qu'un résultat obsolète provenant d'une session précédente ne soit pas mal interprété au retour.

### `probeScreen::getResult()`

```cpp
ProbeResult getResult();
```

Renvoie le résultat de la séquence de sonde la plus récente. Interrogez cette valeur immédiatement après le retour de l'utilisateur depuis l'écran de sonde.

| `ProbeResult` | Signification |
|---|---|
| `NONE` | Aucune sonde effectuée, ou `clearResult()` a été appelée |
| `SUCCESS` | Cycle en deux passes terminé et `G10 L20 P0` confirmé par l'état Idle |
| `FAILED` | Aucun contact, alarme, erreur de firmware ou timeout |
| `CANCELLED` | L'utilisateur a appuyé sur le bouton Stop |

---

## Pattern d'intégration

L'appelant de référence est `change_tool_screen`, qui enchaîne la vérification du résultat de sonde avec l'accusé de réception du changement d'outil :

```cpp
// Before launching the probe screen:
probeScreen::clearResult();
probeScreen::setReturnScreen(ESP3DScreenType::change_tool);
createScreen(ESP3DScreenType::probe);

// When returning from probe screen (in change_tool_screen::create()):
ProbeResult result = probeScreen::getResult();
if (result == ProbeResult::SUCCESS) {
    // proceed with tool change confirmation
} else if (result == ProbeResult::FAILED) {
    // show error state
}
```

---

## Navigation à l'encodeur (PanelComponent)

`PanelComponent` gère le focus entre les quatre boutons de paramètres de sonde. L'encodeur génère des événements `LV_EVENT_KEY` sur l'objet d'écran LVGL ; `encoder_event_handler` les transmet à `panel_component->handleEncoderEvent(e)`.

Le bouton 0 (OK) bascule `PanelComponent` entre `PANEL_NAVIGATION_MODE` (l'encodeur fait défiler le focus) et `PANEL_EDITING_MODE` (l'encodeur ajuste la valeur) sur les builds avec encodeur matériel (`ESP3D_HARDWARE_ENCODER_FEATURE`). Sur les builds tactiles uniquement, les éléments sont activés directement par appui, sans distinction de mode.

**Surbrillance du focus :** le bouton de paramètre focalisé reçoit une bordure plus épaisse (`ESP3D_BORDER_WIDTH_THICK`) de la couleur du thème `border_focus`. Les boutons non focalisés utilisent `ESP3D_BORDER_WIDTH_STANDARD` avec `ESP3D_MENU_BORDER_COLOR`. `onPanelEvent(ON_FOCUS, item_id)` applique cela aux quatre boutons à chaque changement de focus. `onPanelEvent(ON_ACTIVE, item_id)` ouvre l'éditeur de saisie numérique pour le paramètre focalisé.

---

## Modifications a14 (identiques à l'écran de sonde FluidNC)

Voir [fluidnc_module_probe.md](fluidnc_module_probe.md) pour les détails ; résumé :

- **Paramètres stockés dans la NVS** (`esp3d_<axis>_probe_params`, `"offset;max_travel;retract;feed_rate"`, modifiables uniquement depuis cet écran). Les axes linéaires ont une section par unité de travail (`mm;…;in;…`) ; les axes rotatifs, une liste simple. `probe_axis_values_map` est désormais un cache des valeurs de l'unité pour laquelle elles ont été chargées, rechargé lorsque l'unité de sonde change ; les modifications sont écrites dans la section de l'unité active. Valeurs par défaut : X/Y `mm;0;30;5;300;in;0;1.2;0.2;12`, Z `mm;10;-50;3;200;in;0.4;-2;0.12;8`, A/B/C `0;360;10;100`.
- **Unité de sonde :** G20/G21, ou l'unité du rapport (`$13`) lorsque `esp3d_jog_position_unit` est activé ; les axes rotatifs ne sont jamais en pouces. Chaque ligne est en G91 avec un mot d'unité lorsque l'unité de sonde n'est pas l'unité de travail ; après une sonde réussie, l'unité de travail et le mode de distance lus dans `[GC:]` sont restaurés. Les valeurs ont jusqu'à 4 décimales ; la vitesse d'avance a 1 décimale en in/min.
- **Retrait à la vitesse d'avance de l'utilisateur** (`F[feed_rate]`) au lieu d'un `F200` fixe, ce qui signifiait 200 in/min en G20.
- **Le timeout couvre toute la séquence** (recherche + retrait + avance à demi-vitesse), × 1,5 + 5 s, borné à 10–300 s (contre 120 s auparavant).
- **Démarrage refusé** lorsque la machine se trouve dans un état stable qui ne devient jamais Idle de lui-même (Hold après un STOP, Alarm, Door, grblHAL Tool, erreur) ; une machine déjà Idle démarre immédiatement (valeur lue directement, ESP3DValues ne notifie qu'aux changements).
- **STOP** envoie un feed hold et `requestResetBeforeResume()` : le `~` suivant devient un purge de l'hôte + un soft reset, de sorte que le mouvement annulé ne reprend jamais ([cnc_grbl.md](cnc_grbl.md), [cnc_fluidnc.md](cnc_fluidnc.md#réinitialisation-avant-reprise-a14)).
- Badges des boutons de position : unité des positions rapportées et WCS actif (rafraîchi avec `$G` à chaque ouverture, car grbl / grblHAL ne rapportent l'état du parser qu'à la connexion).

## Modules équivalents

L'écran de sonde est structurellement identique pour les trois cibles firmware. Les différences se limitent au fichier `.cpp` :

| Module | Fichier | Firmware | Différences notables |
|---|---|---|---|
| `grbl_module_probe` *(ce module)* | `main/display/cnc/grbl/screens/probe_screen.cpp` | grbl | Chaînes d'état grbl standard ; aucune extension grblHAL `|Pn:O` en pratique |
| `fluidnc_module_probe` (voir [fluidnc_module_probe](fluidnc_module_probe.md)) | `main/display/cnc/fluidnc/screens/probe_screen.cpp` | FluidNC | Commandes transmises via WebSocket ; sensible au système de fichiers |
| Sonde grblHAL (dans `grblhal_module`) | `main/display/cnc/grblhal/screens/probe_screen.cpp` | grblHAL | Renommage UVW `$376` ; verrou `|Pn:O` sonde déconnectée ; `server_status == "R"` PASSIVE bloque le démarrage de la sonde |

Le verrou `|Pn:O` et le code de renommage UVW sont présents dans cette variante grbl (code partagé par copie), mais `server_status == "R"` (mode PASSIVE) est une notion propre à grblHAL — grbl n'utilise que `"C"` et `"?"`.

---

## Dépendances

| Dépendance | Rôle |
|---|---|
| `lvgl` | Rendu de l'interface, système d'événements, minuteries |
| [values](values.md) | Système observable `ESP3DValues` — toute la transmission des données en temps réel |
| [grbl_module_connection_status](grbl_module_connection_status.md) | Superposition d'indicateur de connexion intégrée à cet écran |
| [cnc_shared](cnc_shared.md) | Superposition `FirmwareStatusComponent` |
| [ui_components](ui_components.md) | `PanelComponent` (navigation par encodeur), `VirtualButtonsComponent` |
| [common_screens](common_screens.md) | `inputScreen::show_numeric_input()` — éditeur de paramètres numériques |
| [grbl_module_screen_router](grbl_module_screen_router.md) | `createScreen()` — seul point d'entrée qui appelle `probeScreen::create()` |
| [gcode_host](gcode_host.md) | `esp3dGcodeHandler.sendGcode()` — achemine toutes les commandes G-code et temps réel de la sonde |
| [ui_core](ui_core.md) | `UIManager` — état de verrouillage, jetons de thème, orientation, enregistrement des écrans |
| `esp3dTranslationService` | Toutes les chaînes visibles par l'utilisateur (inactif, traitement, libellés des étapes de sonde, messages d'erreur) |

---

## Contraintes principales

- **Uniquement dans le thread LVGL.** Toutes les méthodes — y compris tous les callbacks d'abonnement — s'exécutent sur le Core 1 (tâche LVGL). Aucune synchronisation supplémentaire n'est nécessaire dans ce module.
- **Aucun blocage dans les callbacks.** `on_firmware_status_update` et `on_probe_status_update` n'appellent que `lv_obj_*` et `sendProbeCommand()`. `sendProbeCommand()` met les G-code en file sans blocage via `esp3dGcodeHandler.sendGcode()`.
- **`prepareForDestruction()` est obligatoire** avant toute navigation hors de l'écran. La macro `ESP3D_CLEANUP_TIMER_BODY` dans `cleanup_timer_cb` et le gestionnaire du bouton Back l'appellent tous les deux avant de lancer le minuteur de transition.
- **Aucune sonde pendant le verrouillage.** `startProbeSequence()` est conditionné par l'indicateur `isLockable = true` du bouton Play dans `VirtualButtonsComponent`, qui désactive automatiquement le bouton lorsque `ui_manager.getLockState()` vaut true.
- **Changement d'axe pendant une sonde active.** Si la position du commutateur ou le bouton d'axe modifie l'axe sélectionné pendant qu'une séquence de sonde est en cours, `stopProbeSequence()` est appelé immédiatement et l'état passe à `FAILED` avec la chaîne de traduction `probe_error_axis` — un abandon sécurisé plutôt qu'une divergence d'axe silencieuse.
- **Allocation de `std::map`.** `probe_axis_values_map` alloue dynamiquement, mais il est rempli une seule fois lors de la création de l'écran et ne grandit jamais pendant une séquence de sonde. Sur une machine à 3 axes, il contient 3 entrées ; sur une machine à 6 axes, 6 entrées.
- **`std::string` dans les callbacks de la machine à états.** `last_firmware_state` et les comparaisons temporaires dans `on_firmware_status_update` utilisent `std::string`. Ils s'exécutent à ≤10 Hz et n'allouent de la mémoire qu'au changement de valeur — acceptable pour un chemin d'interface non temps réel. Voir [esp32_memory_constraints](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) pour les règles globales du projet sur l'utilisation de `std::string`.
