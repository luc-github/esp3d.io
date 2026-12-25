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

## Relations entre les composants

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

> **Sécurité de délai** : un timer LVGL à déclenchement unique est démarré dans `startProbeSequence()` et couvre **toute** la séquence : SEEK = `|max_travel|` à `feed_rate`, RETRACT = `retract` à `feed_rate`, FEED = `|max_travel|` à `feed_rate / 2`. Sa durée est `clamp(sum of step times (min) × 60 × 1.5 + 5, 10, 300) seconds` (la limite était de 120 s, trop courte avec la passe à demi-vitesse sur les longs déplacements). À l'expiration, un feed-hold (`!`) est envoyé et l'état passe à `FAILED`.

> **STOP (a14) :** le feed hold est suivi de `esp3dGcodeHandler.requestResetBeforeResume()` : reprendre relancerait le mouvement de sonde annulé, si bien que le `~` suivant devient une purge de l'hôte + un soft reset (voir [cnc_fluidnc.md](cnc_fluidnc.md#réinitialisation-avant-reprise-a14)). Le hold maintient la machine, et le rapport CANCELLED / FAILED, en place jusqu'à ce que l'utilisateur agisse. Appuyer de nouveau sur STOP en CANCELLED n'envoie rien (pas de second `!`). Les valeurs d'erreur sont comparées sans distinction de casse (`ERROR:<code>`, `ERROR:<msg>` ou une ligne brute `Error:`).

---

## GCode Commands

| Étape de sonde | GCode envoyé | Notes |
|---|---|---|
| `PRE_CHECK` | `?` (temps réel), seulement si la machine n'est pas déjà Idle | Confirme que la machine est Idle avant de démarrer |
| `SEEK` | `G91 [unit] G38.2 {Axis}{max_travel} F{feed_rate}` | Passe de sonde rapide ; `max_travel` peut être négatif (p. ex. Z vers le bas) |
| `RETRACT` | `G91 [unit] G1 {Axis}{±retract} F{feed_rate}` | Rétraction dans le sens opposé au signe de `max_travel`, à la vitesse d'avance de l'utilisateur (un `F200` fixe signifiait 200 in/min en G20) |
| `FEED` | `G91 G38.2 {Axis}{max_travel} F{feed_rate/2}` | Sonde précise lente |
| `APPLY_OFFSET` | `G10 L20 P0 {Axis}{offset}`, puis la ligne de restauration | Définit le zéro de coordonnées pièce à la position sondée + l'offset ; puis restaure l'unité de pièce et le mode de distance lus dans `[GC:]` au démarrage |
| STOP / Timeout | `!` (Feed Hold temps réel) | Envoyé en cas d'annulation par l'utilisateur ou de délai de sécurité dépassé |

**Mots modaux (`prepareProbeModalState()`, a14) :** chaque ligne de sonde est en G91 et porte un mot d'unité (`G20` / `G21`) lorsque l'unité de sonde n'est pas l'unité de pièce (unité de rapport avec `esp3d_jog_position_unit`, ou un axe rotatif en G20). Les deux sont modaux, donc la dernière ligne d'une séquence réussie restaure le mode de distance et l'unité de pièce lus dans `[GC:]`. Rien n'est restauré après un échec (alarme) ou un STOP (hold, puis reset à la reprise) : le reset restaure les modes par défaut du contrôleur, et une ligne en file serait refusée en alarme. Avec un état du parseur inconnu (pas encore de `[GC:]`), rien n'est restauré.

La lettre de l'axe est résolue depuis `ESP3DValuesIndex::axis_names` pour respecter correctement la dénomination UVW de grblHAL `$376` (p. ex. `U`, `V`, `W` au lieu de `A`, `B`, `C`). FluidNC revient à `XYZABC` lorsque le champ est absent.

---

## UI Layout

L'écran utilise un conteneur `GenericScreen` avec trois zones :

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

### Optimisations de performances

| Couche | Mécanisme | Détail |
|---|---|---|
| **Couche 2** — États des broches | Détection de changement de chaîne | `last_known_pin_states[]` comparé via `strcmp` ; les 7 appels LVGL hide/show sont ignorés lorsque la chaîne est inchangée (les callbacks s'exécutent à 10 Hz) |
| **Couche 3** — Affichage de position | Limitation par horodatage par groupe | `last_wpos_display_update_ms` / `last_mpos_display_update_ms` séparés ; intervalle minimal de 250 ms par groupe afin que les callbacks WPos et MPos soient limités indépendamment |
| **Couche 3** — Vidage des positions | `position_flush_timer` | Déclenché toutes les 300 ms pour appliquer toute mise à jour en attente limitée, garantissant qu'aucune mise à jour n'est définitivement perdue |
| **Superpositions différées** | `lv_timer_create` au démarrage | `FirmwareStatusComponent` et `ConnectionStatusComponent` sont créés après `ESP3D_DEFERED_SCREEN_CREATION_DELAY_MS` pour éviter de bloquer le premier affichage de l'écran |

---

## Support multi-axes

L'écran supporte 3 à 6 axes physiques via `axis_count` (piloté par `ESP3DValuesIndex::axis_count`) :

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

La destruction suit le schéma de macro standard `ESP3D_TRANSITION_*` partagé par tous les écrans. `prepareForDestruction()` est protégé contre une double exécution par les drapeaux `cleanup_executed_` et `is_prepared_for_destruction_`. Si la séquence de sonde est active lorsque la destruction est déclenchée, un feed-hold temps réel (`!`) est envoyé avant le désabonnement.

---

## Public API

Declared in `main/display/cnc/fluidnc/screens/probe_screen.h`.

| Fonction | Signature | Description |
|---|---|---|
| `create` | `void create()` | Crée et charge l'écran de sonde. Lève une `std::runtime_error` en cas d'échec d'allocation critique (screen, PanelComponent). |
| `setReturnScreen` | `void setReturnScreen(ESP3DScreenType screen)` | Remplace la cible de retour par défaut (écran principal). Doit être appelé **avant** `create()` si un appelant personnalisé doit recevoir le résultat. Rétablit la valeur par défaut après chaque transition. |
| `clearResult` | `void clearResult()` | Réinitialise `last_result` à `ProbeResult::NONE`. Doit être appelé avant de naviguer vers l'écran de sonde. |
| `getResult` | `ProbeResult getResult()` | Retourne le résultat de la dernière séquence de sonde terminée. |

### Flux d'appel typique (par ex., `change_tool_screen`)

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
