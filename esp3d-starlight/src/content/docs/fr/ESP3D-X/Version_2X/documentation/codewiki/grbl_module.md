---
title: "Module GRBL"
---

# Module GRBL

## Aperçu

Le `grbl_module` est la **couche d'interface spécifique au firmware GRBL** du boîtier de commande Pibot CNC. Il fournit un ensemble complet d'écrans LVGL, un composant de superposition d'état de connexion et un routeur d'écrans centralisé — le tout optimisé pour le protocole classique de contrôleur CNC GRBL (ni FluidNC, ni grblHAL).

Ses responsabilités sont :

- Analyser et réagir aux rapports d'état GRBL (`<Idle|MPos:…>`, `[PRB:…]`, `error:…`, etc.) via les abonnements `ESP3DValues`
- Afficher l'état réel de la machine (positions, statut du firmware, état des broches)
- Permettre à l'opérateur d'interagir avec la machine : changements d'outil, sondage, streaming de fichiers, paramètres
- Acheminer chaque demande de création d'écran vers la fonction `create()` appropriée grâce à un unique dispatcher `createScreen()`

Le module se trouve dans `main/display/cnc/grbl/` et n'est compilé que lorsque la cible CNC GRBL est sélectionnée dans le système de compilation.

---

## Aperçu de l'architecture

```mermaid
graph TD
    subgraph grbl_module["Module GRBL - main/display/cnc/grbl/"]
        router["Routeur d'écrans\nesp3d_screen_type.cpp\ncreateScreen()"]

        subgraph screens["Écrans"]
            change_tool["Écran changeTool"]
            files["Écran files"]
            probe["Écran probe"]
            shared_screens["Écrans partagés\n(main, jog, status,\nsettings, macros, …)"]
        end

        subgraph components_grbl["Composants GRBL"]
            conn_status["Composant\nd'état de connexion"]
        end
    end

    subgraph shared_cnc["Écrans CNC partagés\nmain/display/cnc/screens/"]
        jog_s["Jog"]
        status_s["Status"]
        main_s["Main"]
        settings_s["Settings"]
        macros_s["Macros"]
    end

    subgraph infra["Infrastructure principale"]
        values["ESP3DValues\n(observables)"]
        gcode_host["GCode Host\ngcodeHostService"]
        gcode_handler["GRBL GCode\nHandler"]
        globalfs["GlobalFS\n(SD du boîtier de commande)"]
        ui_mgr["UIManager"]
    end

    router --> change_tool
    router --> files
    router --> probe
    router --> shared_screens
    shared_screens --> shared_cnc

    change_tool --> conn_status
    probe --> conn_status

    change_tool --> values
    files --> values
    probe --> values

    change_tool --> gcode_handler
    files --> gcode_host
    probe --> gcode_handler

    files --> globalfs

    router --> ui_mgr
```

### Key Architectural Constraints

| Constraint | Detail |
|---|---|
| **LVGL single-thread** | All UI operations run on Core 1. No LVGL calls from FreeRTOS scan tasks. |
| **Screen transitions via timer** | Destruction and creation use `lv_timer_create` to avoid destroying objects inside event callbacks (`ESP3D_TRANSITION_TIMER_BODY` macro). |
| **Value updates via subscriptions** | Screens subscribe to `ESP3DValues` observables; callbacks are dispatched by the GRBL GCode handler on the LVGL thread. |
| **Memory safety** | All heap allocations use `std::nothrow` with explicit `nullptr` checks. Probe parameters stored in `std::map` with static per-screen guard. |
| **Cooperative cancellation** | The async SD scan task checks a `scan_cancel_requested` flag inside its `readdir` loop — never force-killed. |

---

## Module Components

### 1. Screen Router

**File:** `main/display/cnc/grbl/screens/esp3d_screen_type.cpp`

Single `createScreen(ESP3DScreenType)` dispatcher that maps every `ESP3DScreenType` enum value to the corresponding `create()` function. It is the **only entry point** for screen navigation within the GRBL module, and applies compile-time feature guards (`ESP3D_WIFI_FEATURE`, `ESP3D_BT_SERIAL_FEATURE`, etc.) so unused screen types are excluded from the binary.

→ See [grbl_module_screen_router.md](grbl_module_screen_router.md)

---

### 2. Connection Status Component

**File:** `main/display/cnc/grbl/components/connection_status.h`

A lightweight LVGL overlay widget placed in the top-right corner of any screen that needs connection-state feedback. It subscribes to `server_status` and `transport_status` observables, derives a visual icon from the two-character status codes, and opens the `connection_status_screen` on click.

| Char | Meaning |
|---|---|
| `?` | Disconnected / not connected |
| `A` | Authentication failed |
| `T` | Connecting (transport or server handshake) |
| `C` | Connected — full CNC control active |
| `.` | Radio off |

→ See [grbl_module_connection_status.md](grbl_module_connection_status.md)

---

### 3. Change Tool Screen

**File:** `main/display/cnc/grbl/screens/change_tool_screen.cpp`

Operator interface for CNC tool changes. Supports two modes:

- **SET mode (M61Q)** — immediately sets the current tool number in firmware without movement.
- **CHANGE mode (M6T)** — full automated tool change via FluidNC `atc_manual` macro (moves to change position → pauses for operator to install the tool → slow-feed probe).

After an M61Q, the operator is offered an optional probe step via an integrated **Probe** button that hands off to the probe screen and returns the result.

State machine: `IDLE → MOVING_TO_CHANGE → WAITING_USER → PROBING → SUCCESS / FAILED / CANCELLED`

→ See [grbl_module_change_tool.md](grbl_module_change_tool.md)

---

### 4. Files Screen

**File:** `main/display/cnc/grbl/screens/files_screen.cpp`

File browser for the **local pendant SD card** (GRBL has no firmware-side SD). Key features:

- **Async directory scan** (FreeRTOS task) keeps the LVGL spinner animated while the SD card is read — zero LVGL calls in the task, zero filesystem calls in the LVGL thread.
- **Four file action modes** (Process/Macro/Rename/Delete) cycled via hardware switch or touch tap on the footer.
- **Job streaming** via `gcodeHostService.addStream()` — the GCode host sends lines using `ok` flow-control to the connected GRBL controller.
- Supports file extension filtering, macro tagging via `MacroManager`, rename, and delete.
- Redirect mechanism: after launching a job, the screen transitions to the Status screen via a deferred timer.

→ See [grbl_module_files.md](grbl_module_files.md)

---

### 5. Probe Screen

**File:** `main/display/cnc/grbl/screens/probe_screen.cpp`

CNC probe interface with a **four-step state machine**:

`PRE_CHECK → SEEK → RETRACT → FEED → APPLY_OFFSET`

Operator-configurable parameters per axis (offset, max-travel, retract distance, feedrate) are stored in a static `std::map` persisted across screen re-creations and edited via the shared `inputScreen`. Supports up to 6 axes (X Y Z A B C), grblHAL `|Pn:O` probe-disconnected detection, real-time pin indicators, and dynamic timeout calculation.

→ See [grbl_module_probe.md](grbl_module_probe.md)

---

## Data Flow: Screen Lifecycle

```mermaid
sequenceDiagram
    participant Op as Operator
    participant Router as createScreen()
    participant Screen as GrblScreen::create()
    participant Values as ESP3DValues
    participant Handler as GRBL GCode Handler

    Op->>Router: navigate (button / back / menu)
    Router->>Screen: create()
    Screen->>Screen: Allocate LVGL objects
    Screen->>Values: subscribe(firmware_status, positions, …)

    loop Real-time updates
        Handler-->>Values: update(value, idx)
        Values-->>Screen: callback(idx, value, action)
        Screen->>Screen: Update labels / drive state machine
    end

    Op->>Screen: button / encoder
    Screen->>Handler: sendGcode(cmd)

    Op->>Screen: Back
    Screen->>Screen: prepareForDestruction()
    Screen->>Values: unsubscribe(all)
    Screen-->>Router: createScreen(RETURN_SCREEN) [via lv_timer]
```

---

## Flux de données : limitation de l'affichage de position

Tous les écrans GRBL qui affichent MPos/WPos appliquent un mécanisme de limitation partagé (intervalle minimal de 250 ms) afin d'éviter de saturer le thread LVGL avec des mises à jour de position à 10 Hz provenant du contrôleur GRBL :

```mermaid
flowchart TD
    A["Callback on_positions_update\n(abonnement ESP3DValues)"] --> B{Temps écoulé < 250 ms ?}
    B -- oui --> C["Définir l'indicateur en attente\n(wpos_pending / mpos_pending)\nStocker la dernière valeur"]
    B -- non --> D["Mettre à jour le(s) libellé(s) immédiatement\nRéinitialiser l'indicateur en attente\nEnregistrer l'horodatage"]
    C --> E["position_flush_timer_cb\nse déclenche toutes les 300 ms"]
    E --> F{Un indicateur en attente est-il défini ?}
    F -- oui --> G["Lire tous les axes depuis\nle store ESP3DValues\nMettre à jour tous les libellés de position\nRéinitialiser les indicateurs"]
    F -- non --> H["Aucune action"]
```

---

## Async SD Scan Pattern (Files Screen)

The files screen uses a strict two-layer ownership model to maintain thread safety between the FreeRTOS scan task and the LVGL UI thread:

```mermaid
sequenceDiagram
    participant LVGL as LVGL Task (Core 1)
    participant Task as Scan Task (FreeRTOS)
    participant SD as GlobalFS / SD

    LVGL->>Task: xTaskCreate(file_scan_task)
    LVGL->>LVGL: Show spinner, start scan_check_timer

    loop Directory scan
        Task->>SD: readdir()
        Task->>Task: Append to staging_entries_
        Task->>Task: Check scan_cancel_requested flag
    end

    Task->>Task: Set scan_completed = true
    Task->>Task: vTaskDelete(self)

    LVGL->>LVGL: scan_check_timer_cb polls scan_completed
    LVGL->>LVGL: Copy staging_entries_ → entries_
    LVGL->>LVGL: Rebuild file list UI
    LVGL->>LVGL: Delete scan_check_timer
```

**Règle** : la tâche de scan **n'appelle jamais** de fonction `lv_*`. Le timer LVGL **n'appelle jamais** de fonction de système de fichiers.

---

## Relations avec les autres modules

| Module | Relation |
|---|---|
| **fluidnc_module** | Module frère pour le firmware FluidNC ; structure d'écrans identique, GCode handler différent |
| **grblhal_module** | Module frère pour le firmware grblHAL ; ajoute les axes UVW, la dénomination `$376`, la détection de sonde `|Pn:O` |
| **UI Framework & Screens** | Module parent ; fournit `GenericScreen`, `ListMenuScreen`, `UIManager`, les écrans CNC partagés (main, jog, status, settings, macros) |
| **CNC Firmware Integration** | `ESP3DGCodeHandlerService` (cible GRBL) analyse les réponses du contrôleur et transmet les valeurs à `ESP3DValues` ; `gcodeHostService` diffuse les fichiers GCode |
| **Core Platform & Infrastructure** | Système observable `ESP3DValues`, `ESP3DSettings` (NVS), macros de journalisation |
| **Storage & Configuration** | `GlobalFileSystem` utilisé par l'écran files pour le listage SD, le renommage et la suppression |

---

## Index de la documentation des sous-modules

| Sous-module | Description | Fichier |
|---|---|---|
| Routeur d'écrans | Dispatcher `createScreen()` centralisé pour tous les écrans GRBL | [grbl_module_screen_router.md](grbl_module_screen_router.md) |
| Composant état de connexion | Widget de superposition suivant l'état de la connexion, avec ouverture au clic | [grbl_module_connection_status.md](grbl_module_connection_status.md) |
| Écran de changement d'outil | Changement d'outil M6T / M61Q avec machine à états et sonde optionnelle | [grbl_module_change_tool.md](grbl_module_change_tool.md) |
| Écran files | Explorateur de fichiers SD du boîtier de commande avec scan asynchrone et streaming de travaux GCode | [grbl_module_files.md](grbl_module_files.md) |
| Écran de sondage | Séquence de sondage CNC en 4 étapes avec des paramètres par axe et des indicateurs de broche | [grbl_module_probe.md](grbl_module_probe.md) |


## Documents de conception (dépôt)

- [fluidnc](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/)
