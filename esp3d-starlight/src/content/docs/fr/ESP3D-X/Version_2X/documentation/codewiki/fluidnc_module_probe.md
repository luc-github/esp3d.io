---
title: "Module FluidNC — Écran de sonde"
---

# Module FluidNC — Écran de sonde

## Introduction

L'**écran de sonde** est un écran d'interface spécifique à FluidNC qui fournit une interface de sondage CNC interactive sur le boîtier de commande. Il orchestre des cycles de sondage G38.2 complets — recherche rapide, recul, avance précise et application du zéro pièce — pilotés par une machine à états déterministe qui réagit à l'état du firmware en temps réel et aux messages `[PRB:...]` de FluidNC.

L'écran est implémenté dans `main/display/cnc/fluidnc/screens/probe_screen.cpp` dans l'espace de noms `probeScreen` et expose une petite API publique pour la communication entre écrans.

Des écrans de sonde parallèles existent pour les cibles **grbl** et **grblHAL** (même structure, mêmes commandes GCode). Ce document ne couvre que la variante FluidNC. Pour l'infrastructure d'écrans CNC partagée, voir [fluidnc_module.md](fluidnc_module.md) et [UI_Framework_Screens.md](UI_Framework_and_Screens.md).

---

## Architecture du module

```mermaid
graph TD
    subgraph "Espace de noms probeScreen"
        CREATE["probeScreen::create()"]
        STATE["Machine à états de sondage\n(énumération ProbeState)"]
        SEQ["Séquence de sondage\nstartProbeSequence()\nstopProbeSequence()\nsendProbeCommand()"]
        API["API publique\ngetResult() / clearResult()\nsetReturnScreen()"]
    end

    subgraph "Couche UI LVGL"
        GS["GenericScreen\n(conteneur d'écran + rotation)"]
        VB["VirtualButtonsComponent\n(OK / Lecture-Arrêt / Retour)"]
        PC["PanelComponent\n(4 éléments de paramètres de sonde)"]
        FSC["FirmwareStatusComponent\n(superposition, différé)"]
        CSC["ConnectionStatusComponent\n(superposition, différé)"]
        AXIS["Bouton d'axe\nbtnAxe + axe_label"]
        POS["Affichage de position\n(WPos grand + MPos petit)"]
        PARAMS["Boutons de paramètres de sonde 2x2\nDécalage / Course max / Recul / Vitesse d'avance"]
        SBAR["Barre d'état de sonde\n(libellé + spinner + icône)"]
        PINS["Indicateurs d'état des broches\n(7 carrés : X Y Z A B C P)"]
    end

    subgraph "Abonnements aux valeurs (ESP3DValues)"
        V1["firmware_status"]
        V2["probe_status"]
        V3["last_error_status"]
        V4["axis_count"]
        V5["pin_states"]
        V6["position_w[x-c]\nposition_m[x-c]"]
        V7["server_status"]
    end

    subgraph "Sortie GCode (ESP3DGCodeHandler)"
        G1["? (temps réel)"]
        G2["G91 G38.2 axis travel F feed"]
        G3["G91 G1 axis retract F feed"]
        G4["G91 G38.2 axis travel F feed_half"]
        G5["G10 L20 P0 axis offset\n+ restauration de l'unité de pièce / du mode de distance"]
        G6["! Feed Hold (temps réel)\n+ requestResetBeforeResume()"]
    end

    CREATE --> GS
    CREATE --> PC
    CREATE --> VB
    GS --> AXIS
    GS --> POS
    GS --> PARAMS
    GS --> SBAR
    GS --> PINS

    STATE --> SEQ
    SEQ --> G1 & G2 & G3 & G4 & G5 & G6

    V1 -->|on_firmware_status_update| STATE
    V2 -->|on_probe_status_update| STATE
    V3 -->|on_error_status_update| STATE
    V4 -->|on_axis_count_update| AXIS & PARAMS
    V5 -->|on_pins_state_update| PINS
    V6 -->|on_positions_update| POS
    V7 -->|on_connection_status_update| GS
```

---

## Component Relationships

```mermaid
graph LR
    subgraph "FluidNC Module"
        PROBE["probe_screen\n(this module)"]
        CT["change_tool_screen\nsetReturnScreen / getResult"]
        FILES["files_screen"]
    end

    subgraph "CNC Shared"
        MAIN["main_screen"]
    end

    subgraph "Common UI Infrastructure"
        GS["GenericScreen"]
        PC["PanelComponent"]
        IS["input_screen\n(numeric InputEditor)"]
    end

    subgraph "Core Platform"
        VALUES["ESP3DValues\n(observable system)"]
        GCODE["ESP3DGCodeHandler"]
        UIMGR["UIManager\n(lock state, theme, orientation)"]
        TRANS["ESP3DTranslationService"]
    end

    PROBE -->|uses| GS & PC & IS
    PROBE -->|subscribes to| VALUES
    PROBE -->|sends GCode via| GCODE
    PROBE -->|reads lock state from| UIMGR
    PROBE -->|translates labels via| TRANS

    CT -->|setReturnScreen| PROBE
    CT -->|getResult| PROBE
    MAIN -->|navigates to| PROBE

    PROBE -.->|returns to| MAIN
    PROBE -.->|returns to| CT
```

---

## Structures de données

### `ProbeAxisValues`

Contient les quatre paramètres de sonde configurables par l'utilisateur **par axe**. Depuis a14, ils sont **stockés dans la NVS** (réglages `esp3d_<axis>_probe_params`, modifiables uniquement depuis cet écran) sous la forme `"offset;max_travel;retract;feed_rate"`. Les axes linéaires contiennent une section par unité de pièce (`mm;…;in;…`, sélectionnée par G20/G21 sans conversion, voir [inch_mm_units_reference.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/inch_mm_units_reference.md)) ; les axes rotatifs (degrés) une liste simple. `probe_axis_values_map` (indexée par l'index réel de l'axe 0=X … 5=C) met en cache les valeurs de l'unité pour laquelle elles ont été chargées, avec une unité chargée par axe (-1 = non chargée, 0 = mm, 1 = pouce) ; elles sont rechargées lorsque l'unité de sonde change. Une modification est écrite dans la section de l'unité active, l'autre section est conservée. Une liste stockée malformée revient à la valeur par défaut du réglage.

| Champ | Défaut X/Y (mm / in) | Défaut Z (mm / in) | Défaut A/B/C (°) | Description |
|---|---|---|---|---|
| `offset` | 0 / 0 | 10 / 0.4 | 0 | Décalage de coordonnées pièce appliqué via `G10 L20` après le sondage |
| `max_travel` | 30 / 1.2 | −50 / −2 | 360 | Course maximale de la sonde ; négatif = sonde vers l'origine machine |
| `retract` | 5 / 0.2 | 3 / 0.12 | 10 | Distance de recul après le premier contact (toujours positive) |
| `feed_rate` | 300 / 12 | 200 / 8 | 100 | Vitesse d'avance de recherche et de recul ; l'avance précise utilise la moitié de cette valeur |

**Unité de sonde (a14) :** l'unité d'un axe linéaire est l'unité de pièce G20/G21, ou l'unité de rapport (`$13` / `report_inches`) lorsque `esp3d_jog_position_unit` (« Commands in position unit ») est activé, lue à chaque création d'écran ; les axes rotatifs ne sont jamais en pouces. Les valeurs sont affichées et envoyées avec jusqu'à 4 décimales (zéros non significatifs supprimés) : une décimale est utilisée pour les arrondir (une plaque de 15.05 mm est devenue `Z15.1`, 0.59 in est devenue `Z0.6`). La vitesse d'avance est un entier en mm/min et comporte 1 décimale en in/min.

### `ProbeResult` (public)

Utilisé pour la communication entre écrans. Déclaré dans `probe_screen.h`.

```cpp
enum class ProbeResult : uint8_t {
    NONE      = 0,  // No probe performed / reset
    SUCCESS   = 1,  // Probe completed and offset applied
    FAILED    = 2,  // Error, alarm, or no contact
    CANCELLED = 3   // User pressed STOP
};
```

### `ProbeState` (interne)

Énumération interne de la machine à états contrôlant les commandes GCode envoyées et les réponses du firmware attendues.

| État | Description |
|---|---|
| `IDLE` | Prêt, en attente d'une action de l'utilisateur |
| `PRE_CHECK` | Machine déjà à Idle : démarrage immédiat (la valeur est lue directement, car ESP3DValues ne notifie que lors d'un changement) ; sinon `?` est envoyé et l'écran attend Idle. Un état stable non-Idle qui ne redevient jamais Idle de lui-même (Hold, Alarm, Door, erreur) refuse le démarrage et le signale ; les états transitoires (Run, Jog, Home) attendent |
| `SEEK` | Sondage G38.2 rapide en cours, en attente de `[PRB:...]` |
| `RETRACT` | Recul `G1` en cours, en attente d'Idle |
| `FEED` | G38.2 précis lent en cours, en attente de `[PRB:...]` |
| `APPLY_OFFSET` | `G10 L20` en cours, en attente d'Idle |
| `SUCCESS` | Séquence terminée, décalage appliqué |
| `FAILED` | Une étape a produit une erreur, une alarme ou aucun contact |
| `CANCELLED` | L'utilisateur a appuyé sur STOP : feed hold envoyé et la reprise suivante armée comme une réinitialisation logicielle |

---

## Machine à états de la séquence de sondage

```mermaid
stateDiagram-v2
    [*] --> IDLE

    IDLE --> PRE_CHECK : L'utilisateur appuie sur PLAY

    PRE_CHECK --> SEEK : firmware_status IDLE\nenvoyer G91 G38.2 F_feed
    PRE_CHECK --> FAILED : firmware_status ALARM ou erreur\nou Hold / Door stable au démarrage
    PRE_CHECK --> PRE_CHECK : firmware_status RUN\nen attente

    SEEK --> RETRACT : probe_status contact 1\nenvoyer G91 G1 F feed_rate
    SEEK --> FAILED : probe_status contact 0\naucun contact détecté
    SEEK --> FAILED : firmware_status ALARM ou erreur

    RETRACT --> FEED : firmware_status IDLE\nenvoyer G91 G38.2 F_feed_half
    RETRACT --> FAILED : firmware_status ALARM ou erreur

    FEED --> APPLY_OFFSET : probe_status contact 1\nenvoyer G10 L20 P0
    FEED --> FAILED : probe_status contact 0
    FEED --> FAILED : firmware_status ALARM ou erreur

    APPLY_OFFSET --> SUCCESS : firmware_status IDLE\ndécalage appliqué, modes restaurés
    APPLY_OFFSET --> FAILED : firmware_status ALARM ou erreur

    SUCCESS --> IDLE : L'utilisateur appuie à nouveau sur PLAY
    FAILED --> IDLE : L'utilisateur appuie à nouveau sur PLAY
    CANCELLED --> IDLE : L'utilisateur appuie à nouveau sur PLAY

    SEEK --> CANCELLED : L'utilisateur appuie sur STOP\nenvoyer feed-hold
    RETRACT --> CANCELLED : L'utilisateur appuie sur STOP\nenvoyer feed-hold
    FEED --> CANCELLED : L'utilisateur appuie sur STOP\nenvoyer feed-hold
    APPLY_OFFSET --> CANCELLED : L'utilisateur appuie sur STOP\nenvoyer feed-hold
```

> **Timeout safety**: A one-shot LVGL timer is started at `startProbeSequence()` and covers the **whole** sequence: SEEK = `|max_travel|` at `feed_rate`, RETRACT = `retract` at `feed_rate`, FEED = `|max_travel|` at `feed_rate / 2`. Its duration is `clamp(sum of step times (min) × 60 × 1.5 + 5, 10, 300) seconds` (the limit was 120 s, too short with the half-speed pass on long travels). On expiry, feed-hold (`!`) is sent and the state transitions to `FAILED`.

> **STOP (a14):** the feed hold is followed by `esp3dGcodeHandler.requestResetBeforeResume()`: resuming would restart the cancelled probe move, so the next `~` becomes a host purge + soft reset (see [cnc_fluidnc.md](cnc_fluidnc.md#réinitialisation-avant-reprise-a14)). The hold keeps the machine, and the CANCELLED / FAILED report, in place until the user acts. Pressing STOP again in CANCELLED sends nothing (no second `!`). Error values are matched case-insensitively (`ERROR:<code>`, `ERROR:<msg>` or a raw `Error:` line).

---

## GCode Commands

| Probe Step | GCode Sent | Notes |
|---|---|---|
| `PRE_CHECK` | `?` (realtime), only if not already Idle | Confirms machine is Idle before starting |
| `SEEK` | `G91 [unit] G38.2 {Axis}{max_travel} F{feed_rate}` | Fast probe pass; `max_travel` may be negative (e.g., Z down) |
| `RETRACT` | `G91 [unit] G1 {Axis}{±retract} F{feed_rate}` | Retract in opposite direction of `max_travel` sign, at the user feed rate (a fixed `F200` meant 200 in/min in G20) |
| `FEED` | `G91 G38.2 {Axis}{max_travel} F{feed_rate/2}` | Slow precise probe |
| `APPLY_OFFSET` | `G10 L20 P0 {Axis}{offset}`, then the restore line | Set work-coordinate zero at probed position + offset; then restore the work unit and distance mode read from `[GC:]` at start |
| STOP / Timeout | `!` (realtime Feed Hold) | Sent on user cancel or safety timeout |

**Modal words (`prepareProbeModalState()`, a14):** every probe line is G91 and carries a unit word (`G20` / `G21`) when the probe unit is not the work unit (report unit with `esp3d_jog_position_unit`, or a rotary axis in G20). Both are modal, so the last line of a successful sequence restores the distance mode and the work unit read from `[GC:]`. Nothing is restored after a failure (alarm) or a STOP (hold, then reset on resume): the reset restores the controller's default modes, and a queued line would be refused in alarm. With an unknown parser state (no `[GC:]` yet) nothing is restored.

The axis letter is resolved from `ESP3DValuesIndex::axis_names` to correctly honor grblHAL `$376` UVW naming (e.g., `U`, `V`, `W` instead of `A`, `B`, `C`). FluidNC falls back to `XYZABC` when the field is absent.

---

## UI Layout

The screen uses a `GenericScreen` container with three zones:

```
┌──────────────────────────────────────────┐
│  [Axis label / lock icon]  WPos: 0.000   │
│                            MPos: 0.000   │
│  [O: 10.0]  [T: -50.0]                  │
│  [R:  3.0]  [F: 200  ]                  │
│  ──────────────────────────────────────  │
│  Probe status text...      [spinner/icon]│
│  X Y Z      A B C P  (pin indicators)   │
├──────────────────────────────────────────┤
│   [OK]         [Play/Stop]       [Back]  │
└──────────────────────────────────────────┘
```

- **Bouton d'axe** (`btnAxe`) : affiche la lettre de l'axe actif ou une icône de verrou. Un appui fait défiler les axes en mode tactile ; le mode à commutateur matériel utilise la position physique.
- **Affichage de position** : deux libellés empilés — WPos (grande police, coordonnées pièce) et MPos (police moyenne, coordonnées machine) pour l'axe sélectionné.
- **Boutons de paramètres (grille 2×2)** : `O:` décalage, `T:` course maximale, `R:` recul, `F:` vitesse d'avance. Les quatre sont des éléments de `PanelComponent` et sont navigables à l'encodeur.
- **Barre d'état** : un libellé textuel défilant accompagné soit d'un spinner (états actifs), soit d'une icône colorée (`ok_b` vert = SUCCESS, `close_b` rouge = FAILED/CANCELLED).
- **Indicateurs de broches** : 7 petits libellés carrés (X Y Z A B C P) qui apparaissent ou disparaissent selon les états actifs des broches provenant de `[PRB:...]` et des entrées de butée ; seules les broches jusqu'à `axis_count` sont affichées (P = broche de sonde est toujours visible).
- **Bouton 1 (centre)** : l'icône bascule dynamiquement entre `play_b` et `stop_b` pour refléter l'état courant du sondage.

## Flux de données de l'abonnement aux valeurs

```mermaid
flowchart LR
    FW["Firmware FluidNC\n(série / USB / TCP)"]
    GH["ESP3DGCodeHandlerService\n(analyse la sortie de FluidNC)"]
    VAL["ESP3DValues\n(store observable)"]

    FW -->|GCode brut et statut| GH
    GH -->|champs analysés| VAL

    VAL -->|firmware_status| FSU["on_firmware_status_update\ntransitions de la machine à états"]
    VAL -->|probe_status PRB| PSU["on_probe_status_update\ndétection du contact"]
    VAL -->|last_error_status| ESU["on_error_status_update\nFAILED si le sondage est actif"]
    VAL -->|axis_count| ACU["on_axis_count_update\nreinit des paramètres, redessin de l'interface des axes"]
    VAL -->|pin_states| PST["on_pins_state_update\ndétection du changement puis updatePinsStates"]
    VAL -->|"position_w[x-c]\nposition_m[x-c]"| POU["on_positions_update\nlimité à 250 ms par groupe"]
    VAL -->|server_status| CSU["on_connection_status_update\nverrouillage ou déverrouillage système"]
```

### Performance Optimizations

| Layer | Mechanism | Detail |
|---|---|---|
| **Layer 2** — Pin states | String change detection | `last_known_pin_states[]` compared via `strcmp`; all 7 LVGL hide/show calls skipped when the string is unchanged (callbacks fire at 10 Hz) |
| **Layer 3** — Position display | Per-group timestamp throttle | Separate `last_wpos_display_update_ms` / `last_mpos_display_update_ms`; minimum interval 250 ms per group so both WPos and MPos callbacks are throttled independently |
| **Layer 3** — Position flush | `position_flush_timer` | Fires every 300 ms to apply any pending throttled update, ensuring no update is permanently lost |
| **Deferred overlays** | `lv_timer_create` at startup | `FirmwareStatusComponent` and `ConnectionStatusComponent` are created after `ESP3D_DEFERED_SCREEN_CREATION_DELAY_MS` to avoid blocking the initial screen paint |

---

## Multi-Axis Support

The screen supports 3 to 6 physical axes via `axis_count` (driven by `ESP3DValuesIndex::axis_count`):

```mermaid
flowchart TD
    AC["axis_count value"] --> A3["3 axes\nSlot 0=X  1=Y  2=Z\nSlot 3 = LOCK position"]
    AC --> A4["4 axes\nSlot 0=X  1=Y  2=Z  3=A"]
    AC --> A5["5 or 6 axes (extended)\nSlot 0=X  1=Y  2=Z\nSlot 3 cycles A, B, C\nvia extended_axis_index"]
```

**Mode tactile** (`!ESP3D_HARDWARE_SWITCH_FEATURE`) : toucher l'étiquette de l'axe fait défiler **tous** les axes réels en boucle (X→Y→Z→A→…→X). La position de verrouillage ne fait pas partie du cycle tactile — le verrouillage est géré par l'écran principal.

**Mode interrupteur matériel** (`ESP3D_HARDWARE_SWITCH_FEATURE`) : l'interrupteur physique à 4 positions pilote la sélection de l'axe. Le bouton d'étiquette d'axe n'est cliquable que lorsque `axis_count > 4` et que l'interrupteur se trouve sur la position 3, afin de parcourir l'axe étendu (A/B/C).

Les valeurs des paramètres de sondage (offset, max_travel, retract, feed_rate) sont stockées par index d'axe réel. `initializeProbeAxisValues()` n'insère que les entrées **manquantes** — les modifications existantes de l'utilisateur ne sont jamais écrasées.

---

## Cycle de vie et nettoyage de l'écran

```mermaid
sequenceDiagram
    participant Caller as Appelant (par ex. main_screen)
    participant PM as UIManager
    participant PS as probeScreen
    participant LVGL as LVGL

    Caller->>PS: create()
    PS->>LVGL: new GenericScreen + PanelComponent
    PS->>PM: registerScreen(probe)
    PS->>PS: s'abonne à ESP3DValues (14 index)
    PS->>LVGL: lv_obj_add_event_cb(DELETE, onScreenDestroy)

    Note over PS: L'écran est actif, l'utilisateur interagit

    PS->>PS: L'utilisateur appuie sur Back (onButton2Release)
    PS->>LVGL: cleanup_timer déclenche prepareForDestruction
    PS->>PS: arrête la séquence de sondage si elle est active (envoie feed-hold)
    PS->>PS: annule probe_timeout_timer
    PS->>PS: annule position_flush_timer
    PS->>PS: se désabonne des 14 index ESP3DValues
    PS->>LVGL: transition_timer appelle createScreen(next_target)
    LVGL->>PS: LV_EVENT_DELETE déclenche onScreenDestroy
    PS->>PM: unregisterScreen(probe)
    PS->>PS: supprime l'instance GenericScreen
```

Destruction follows the standard `ESP3D_TRANSITION_*` macro pattern shared across all screens. `prepareForDestruction()` is guarded against double execution by `cleanup_executed_` and `is_prepared_for_destruction_` flags. If the probe sequence is active when destruction is triggered, a realtime feed-hold (`!`) is sent before unsubscribing.

---

## Public API

Declared in `main/display/cnc/fluidnc/screens/probe_screen.h`.

| Function | Signature | Description |
|---|---|---|
| `create` | `void create()` | Creates and loads the probe screen. Throws `std::runtime_error` on critical allocation failure (screen, PanelComponent). |
| `setReturnScreen` | `void setReturnScreen(ESP3DScreenType screen)` | Overrides the default return target (main screen). Must be called **before** `create()` if a custom caller needs to receive the result. Resets to default after each transition. |
| `clearResult` | `void clearResult()` | Resets `last_result` to `ProbeResult::NONE`. Should be called before navigating to the probe screen. |
| `getResult` | `ProbeResult getResult()` | Returns the outcome of the last completed probe sequence. |

### Typical Caller Flow (e.g., `change_tool_screen`)

```mermaid
sequenceDiagram
    participant CT as change_tool_screen
    participant PS as probeScreen

    CT->>PS: clearResult()
    CT->>PS: setReturnScreen(change_tool)
    CT->>PS: create()

    Note over PS: User runs probe sequence to completion

    PS->>CT: navigates back to change_tool
    CT->>PS: getResult()
    PS-->>CT: ProbeResult SUCCESS or FAILED or CANCELLED
```

---

## Dépendances

| Dépendance | Rôle | Référence |
|---|---|---|
| `GenericScreen` | Conteneur d'écran hôte, rotation, `VirtualButtonsComponent` | [UI_Framework_Screens.md](UI_Framework_and_Screens.md) |
| `PanelComponent` | Liste navigable à l'encodeur des 4 éléments de paramètres de sondage | [UI_Framework_Screens.md](UI_Framework_and_Screens.md) |
| `FirmwareStatusComponent` | Superposition affichant l'état de la machine FluidNC | [fluidnc_module.md](fluidnc_module.md) |
| `ConnectionStatusComponent` | Superposition affichant l'état de la connexion du transport | [fluidnc_module_connection_status.md](fluidnc_module_connection_status.md) |
| `inputScreen` | `InputEditor` numérique pour modifier les paramètres de sondage | [UI_Framework_Screens.md](UI_Framework_and_Screens.md) |
| `ESP3DValues` | Système observable — les abonnements pilotent toutes les mises à jour de l'interface | [Core_Platform_Infrastructure.md](Core_Platform_and_Infrastructure.md) |
| `ESP3DGCodeHandlerService` | Envoie les commandes G38.2 / G1 / G10 et les commandes temps réel `?` / `!` | [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md) |
| `UIManager` | État de verrouillage (utilisateur + système), jetons de thème, angle d'orientation | [UI_Framework_Screens.md](UI_Framework_and_Screens.md) |
| `ESP3DTranslationService` | Toutes les chaînes visibles par l'utilisateur (étiquettes d'étape, messages d'erreur) | [Core_Platform_Infrastructure.md](Core_Platform_and_Infrastructure.md) |
| `esp_timer` | Horloge monotone haute résolution pour les horodatages du bridage des positions | Intégré à ESP-IDF |

---

## Notes d'implémentation clés

- **Aucun `std::string` dans le formatage des chemins critiques** : les valeurs affichées des paramètres de sondage sont formatées dans un `char buffer[32]` de taille fixe avec `snprintf`, ce qui évite toute allocation dans le tas sur les chemins à haute fréquence.
- **`std::map` pour les valeurs de sondage** : acceptable car la map n'est accédée que lors des interactions de l'utilisateur (sélection d'axe, modification de paramètres, démarrage de séquence), jamais à l'intérieur d'un callback d'abonnement à haute fréquence.
- **Aucune exception levée depuis les callbacks de minuteur LVGL** : la création différée de la superposition utilise `new (std::nothrow)` et journalise les erreurs au lieu de lever une exception ; une exception non attrapée dans un callback de minuteur LVGL provoquerait l'appel de `std::terminate` et réinitialiserait la carte.
- **Résolution de la lettre d'axe au moment de l'appel** : `getAxisLetter()` lit `ESP3DValuesIndex::axis_names` à chaque appel (sans cache) afin de refléter correctement la dénomination UVW de grblHAL `$376` tout au long de la session, sans exiger de nouveau rendu lors de changements de réglage.
- **Persistance du focus à travers l'aller-retour dans InputEditor** : `saved_focus_item_id` stocke l'élément en cours de modification avant la navigation vers `input_screen`. Lors de la recréation de l'écran (retour depuis InputEditor), `panel_component->setFocusedItem(saved_focus_item_id)` restaure immédiatement le surlignage visuel.
- **Machine à états à double callback** : `firmware_status` pilote les transitions de phase (détection de Idle entre les étapes), tandis que `probe_status` confirme ou infirme le contact physique dans les phases SEEK et FEED. Les deux callbacks sont nécessaires ; aucun des deux, pris isolément, ne suffit à faire avancer correctement la séquence.
- **Positions lors d'un changement d'axe (a14)** : ESP3DValues ne notifie que lorsqu'un changement survient, une machine à l'arrêt ne les actualise donc jamais ; l'écran lit les valeurs actuelles du nouvel axe au lieu de conserver celles de l'axe précédent ou `0000.000`.
- **Badges des boutons de position (a14)** : l'unité des positions renvoyées (`mm` / `in`, `position_unit.h`) en haut à droite, et le WCS actif (celui que `G10 L20 P0` écrase) en bas à droite, le tout actualisé à chaque ouverture (sur grbl / grblHAL, l'état du parseur n'est interrogé qu'à la connexion ; `$G` est renvoyé sauf si la connexion n'est pas établie).
- **Ouvert depuis l'écran de changement d'outil (a14)** : le sondage est positionné sur Z et la ligne d'état indique à l'utilisateur quoi faire au lieu de `Idle` (rien ne bouge jusqu'à Play).
- **Retour visuel du verrouillage** : lorsque `UIManager::getLockState()` vaut `true`, tous les éléments interactifs (boutons de paramètres, étiquettes de position, éléments du panneau) reçoivent `LV_OPA_30` et `LV_STATE_DISABLED`. Le `VirtualButtonsComponent` est redessiné avec des styles tenant compte du verrouillage. Le verrouillage est déclenché soit par la position 3 de l'interrupteur matériel (mode ≤ 3 axes), soit par un transport non connecté (`server_status != "C"`).


## Documents de conception (dépôt)

- [probe_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/probe_screen.md)
