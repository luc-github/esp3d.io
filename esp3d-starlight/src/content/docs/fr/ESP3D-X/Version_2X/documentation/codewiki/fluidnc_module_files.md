---
title: "Module FluidNC — Écran Fichiers (`fluidnc_module_files`)"
---

# Module FluidNC — Écran Fichiers (`fluidnc_module_files`)

## Introduction

L'**Écran Fichiers** est l'explorateur de fichiers de la carte SD pour la cible firmware CNC FluidNC. Il permet à l'opérateur de naviguer dans l'arborescence de la carte SD, de lancer des travaux GCode, de marquer des fichiers comme macros d'accès rapide, de renommer des fichiers et de supprimer des fichiers — le tout sans quitter l'interface du boîtier de commande. L'écran est construit sur l'infrastructure partagée [`ListMenuScreen`](UI_Framework_and_Screens.md) et pilote FluidNC par le biais du [`GCode Host Service`](CNC_Firmware_Integration.md) au moyen des commandes FluidNC natives `$SD/…`.

**Fichier source :** `main/display/cnc/fluidnc/screens/files_screen.cpp`  
**Espace de noms :** `filesScreen`

---

## Aperçu de l'architecture

```mermaid
graph TD
    subgraph UI_Layer["Couche UI (LVGL / Core 1)"]
        FS["filesScreen\n(files_screen.cpp)"]
        LMS["ListMenuScreen\n(classe de base)"]
        LMC["ListMenuComponent\n(liste défilante)"]
        VBC["VirtualButtonsComponent\n(Définir / Actualiser / Retour)"]
        MBX["messageBoxScreen\n(boîtes de dialogue de confirmation / info)"]
        INP["inputScreen\n(saisie de texte pour le renommage)"]
    end

    subgraph CNC_Layer["Couche d'intégration CNC"]
        GCH["ESP3DGCodeHandlerService\n(esp3dGcodeHandler)"]
        VAL["ESP3DValues\n(bus de valeurs observables)"]
        SS["statusScreen\n(cible après lancement d'un travail)"]
    end

    subgraph MacroLayer["Système de macros"]
        MM["macroManager\n(macro_manager.cpp)"]
        GFS["GlobalFileSystem\n(fichier INI de macro sur la flash)"]
    end

    subgraph FluidNC["Firmware FluidNC (contrôleur CNC)"]
        SD["Carte SD"]
        FNCMD["$SD/List\n$SD/Run\n$SD/Delete\n$SD/Rename"]
    end

    FS -->|"hérite de / possède"| LMS
    LMS --> LMC
    LMS --> VBC
    FS -->|"boîtes de dialogue modales"| MBX
    FS -->|"saisie de renommage"| INP
    FS -->|"sendGcode()"| GCH
    GCH -->|"série / BT / socket"| FNCMD
    FNCMD --> SD
    VAL -->|"callback firmware_file_entry"| FS
    VAL -->|"callback firmware_status"| FS
    FS -->|"setInitialState() + redirection"| SS
    FS -->|"toggleMacro() / isMacro()"| MM
    MM -->|"lecture/écriture INI"| GFS
```

---

## Module Structure

Every board-level BSP and factory application is documented in [Board Support Packages](Board_Support_Packages.md). The files screen lives exclusively in the FluidNC UI target, as a sibling to the analogous screens in the grbl and grblHAL modules.

```
main/display/cnc/fluidnc/
├── components/
│   └── connection_status.h       ← ConnectionStatusComponent (shared widget)
└── screens/
    ├── files_screen.cpp          ← THIS MODULE
    ├── change_tool_screen.cpp    ← see fluidnc_module_change_tool.md
    └── probe_screen.cpp          ← see fluidnc_module_probe.md
```

---

## Core Data Structures

### `FileEntry`

Represents a single item in the SD card listing. Three constructors cover the different item categories:

```cpp
struct FileEntry {
    std::string name;   // Display name (filename or directory name)
    std::string size;   // Raw size string in bytes (empty for non-files)
    enum class Type : uint8_t {
        File,    // Regular GCode / text file
        Dir,     // Subdirectory
        Parent,  // ".." navigation entry
        Info,    // Placeholder message (e.g. "Loading…")
        Error    // Error message row (non-selectable)
    } type;
};
```

Les lignes `Info` et `Error` sont marquées comme **non sélectionnables** via `ui_manager.tagListNodeNonSelectable()` afin que la navigation à l'encodeur et au tactile les ignore automatiquement.

---

### `FileListState` — Machine à états asynchrone de listage

Le listage de la carte SD est piloté par la commande FluidNC `$SD/List`, dont la sortie arrive ligne par ligne via le callback `onFileEntryUpdate` du bus de valeurs. Une machine à états suit la progression :

```mermaid
stateDiagram-v2
    [*] --> Idle

    Idle --> Collecting : start_sd_listing() à la racine (/)
    Idle --> Searching  : start_sd_listing() dans un sous-répertoire

    Searching --> Collecting : Ligne DIR cible trouvée à la profondeur correcte
    Searching --> Error     : [MSG:ERR: Failed to mount device] reçu
    Searching --> Timeout   : Le watchdog se déclenche après 10 s sans données

    Collecting --> Done    : Marqueur de fin [/sd/…] reçu
    Collecting --> Done    : Entrée à une profondeur inférieure détectée (fin implicite)
    Collecting --> Done    : Garde-fou mémoire faible déclenché (seuil ≥30 KB)
    Collecting --> Error   : [MSG:ERR: Failed to mount device] reçu
    Collecting --> Timeout : Le watchdog se déclenche après 10 s sans données

    Done    --> Idle : Appel suivant de start_sd_listing()
    Error   --> Idle : Appel suivant de start_sd_listing()
    Timeout --> Idle : Appel suivant de start_sd_listing()
```

| State | Meaning |
|---|---|
| `Idle` | No listing in progress |
| `Searching` | Scanning output to find the target subdirectory header |
| `Collecting` | Accumulating child entries at `target_depth` |
| `Done` | Collection complete; list handed to LVGL |
| `Error` | SD mount failure or firmware error |
| `Timeout` | Watchdog expired — no new entries for 10 s |

---

### `FileActionMode` — Multi-Mode File Interaction

A four-position virtual switch (hardware rotary switch or touch-emulated footer toggle) selects the action triggered when the operator clicks a file:

```mermaid
flowchart LR
    S0["0 · Process\nLV_SYMBOL_DRIVE"]
    S1["1 · Macro\nESP3D_SYMBOL_ROBOT"]
    S2["2 · Rename\nLV_SYMBOL_EDIT"]
    S3["3 · Delete\nLV_SYMBOL_TRASH"]

    S0 -->|"switch +"| S1 -->|"switch +"| S2 -->|"switch +"| S3
    S3 -->|"switch -"| S2 -->|"switch -"| S1 -->|"switch -"| S0
```

| Mode | Symbole | Fichier | Répertoire | Parent |
|---|---|---|---|---|
| `Process_file` | `LV_SYMBOL_DRIVE` | Confirmer → `$SD/Run=<path>` | Ouvrir le répertoire | Remonter |
| `Set_as_macro` | `ESP3D_SYMBOL_ROBOT` | Afficher les infos + bascule macro | Bip d'erreur | Bip d'erreur |
| `Rename_file` | `LV_SYMBOL_EDIT` | Ouvrir la saisie de texte `inputScreen` | Bip d'erreur | Bip d'erreur |
| `Delete_file` | `LV_SYMBOL_TRASH` | Confirmer → `$SD/Delete=<path>` | Bip d'erreur | Bip d'erreur |

> **Remarque :** Lorsque les macros sont désactivées dans les paramètres (`esp3d_macros_enabled = 0`), le mode 1 se réduit à un simple dialogue d'information sur le fichier, sans l'action de bascule.

---

## Flux de données

### Séquence de listage de la carte SD

```mermaid
sequenceDiagram
    participant UI as filesScreen (LVGL / Core 1)
    participant GCH as GCodeHandlerService
    participant FNC as firmware FluidNC
    participant VAL as bus ESP3DValues

    UI->>UI: create() appelé
    UI->>VAL: subscribe(firmware_file_entry, onFileEntryUpdate)
    UI->>VAL: subscribe(firmware_status, on_firmware_status_update)
    UI->>UI: start_sd_listing()
    UI->>UI: create_loading_spinner()
    UI->>UI: start_watchdog_timer() [tick de 1 s]
    UI->>GCH: sendGcode("$SD/List")
    GCH->>FNC: $SD/List (via le transport)

    loop Pour chaque ligne de sortie
        FNC-->>VAL: publish(firmware_file_entry, line)
        VAL-->>UI: onFileEntryUpdate(line)
        UI->>UI: process_listing_line(line)
        alt DIR ou FILE à la profondeur cible
            UI->>UI: file_entries_.emplace_back(...)
        else Marqueur de fin / retour à une profondeur inférieure
            UI->>UI: list_state = Done
            UI->>UI: destroy_loading_spinner()
            UI->>UI: display_file_list()
        else Marqueur d'erreur
            UI->>UI: list_state = Error
            UI->>UI: display_message(error, Error)
        end
    end

    alt Le watchdog se déclenche (blocage de 10 s)
        UI->>UI: list_state = Timeout
        UI->>UI: display_message(sd_card_error, Error)
    end
```

---

### File Operation Flow (Process mode)

```mermaid
sequenceDiagram
    participant Op as Operator
    participant UI as filesScreen
    participant MBX as messageBoxScreen
    participant GCH as GCodeHandlerService
    participant SS as statusScreen

    Op->>UI: Click file (mode = Process_file)
    UI->>UI: handleFileUse(entry)
    UI->>UI: pending_job_filename = entry.name
    UI->>MBX: show_confirmation("Launch <file>?")
    MBX-->>Op: Display dialog

    alt Confirmed
        Op->>MBX: Press OK
        MBX->>UI: onConfirmJobLaunch()
        UI->>GCH: sendGcode("$SD/Run=<path>/<file>")
        UI->>SS: setInitialState(JobStatus, Control)
        UI->>UI: setRedirectTarget(ESP3DScreenType::status)
        UI-->>SS: Redirect (via create() deferred timer)
    else Cancelled
        Op->>MBX: Press Cancel
        MBX->>UI: onCancelAction()
        UI->>UI: pending_job_filename.clear()
        UI-->>UI: Return to file list (no re-scan)
    end
```

---

### Flux de renommage

```mermaid
sequenceDiagram
    participant Op as Opérateur
    participant UI as filesScreen
    participant INP as inputScreen
    participant GCH as GCodeHandlerService

    Op->>UI: Clic sur le fichier (mode = Rename_file)
    UI->>UI: handleFileRename(entry)
    UI->>INP: show_text_input(title, current_name, onFileRenamed)
    INP-->>Op: Affiche le clavier avec le nom prérempli

    Op->>INP: Modifie le nom et confirme
    INP->>UI: onFileRenamed(new_name)
    UI->>GCH: sendGcode("$SD/Rename=<old_path>><new_path>")
    UI->>UI: Met à jour file_entries_ sur place (re-tri + restauration de la sélection)
    UI->>UI: display_file_list()
```

---

## Key Subsystems

### Watchdog Timer

Protects against FluidNC not responding (SD removed, firmware hang):

| Parameter | Value |
|---|---|
| Interval | 1 000 ms |
| Stall threshold | 10 consecutive silent ticks → `Timeout` |
| On timeout | Spinner destroyed, error message displayed, buttons re-shown |

The stall counter resets whenever `total_entries_processed` increases, so any data flow — even slow — keeps the watchdog alive.

---

### Loading Spinner

A temporary `lv_spinner` widget with a status label (`"Processing: N"`) is overlaid on the list container while the listing is in progress. It is created by `create_loading_spinner()` and destroyed by `destroy_loading_spinner()` as part of the Done / Error / Timeout transitions. Both widgets use theme tokens (`ESP3D_SPINNER_*`, `ESP3D_ACCENT_ACTIVE_COLOR`) for visual consistency. See [UI Style Guide](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md).

---

### Extension Filter

Only files whose extension (case-insensitive) appears in the `extensions` semicolon-delimited string are added to `file_entries_`. The value is read from NVS setting `esp3d_files_extensions` at screen creation time (default: `"gcode;gco;nc;tap;txt"`). Setting it to `"*"` disables filtering entirely.

```
extensions = "gcode;gco;nc;tap;txt"
           → ;gcode;gco;nc;tap;txt;   (wrapped with semicolons)
           → matches ";gco;" → accept "part.gco"
           → no match for ";stl;" → reject "model.stl"
```

---

### Macro Integration

The macro system is managed by [`macroManager`](cnc_shared.md) (shared across CNC firmware targets). The files screen integrates with it as follows:

```mermaid
flowchart TD
    FC["files_screen.cpp"]
    MM["macroManager\n(macro_manager.cpp / .h)"]
    GFS["GlobalFileSystem\n/macros.ini on flash"]

    FC -->|"isMacro(full_path)"| MM
    FC -->|"toggleMacro(full_path)"| MM
    FC -->|"isDirty()"| MM
    FC -->|"saveToFile() on mode-change or Back"| MM
    MM -->|"loadFromFile() on first use"| GFS
    MM -->|"saveToFile() writes INI"| GFS
```

- **Affichage** : Les fichiers marqués comme macros affichent `ESP3D_SYMBOL_ROBOT` au lieu de `LV_SYMBOL_FILE` dans la liste.
- **Persistance** : La liste des macros est enregistrée de manière paresseuse — `saveToFile()` n'est appelé que lors de la sortie du mode macro (changement de mode quittant le mode 1) ou lors de l'appui sur Retour avec des modifications non enregistrées (`isDirty() == true`).

Le format du fichier INI de macros écrit par `macroManager::saveToFile()` :
```ini
[macro_0]
path=/jobs/start.gcode
desc=

[macro_1]
path=/jobs/finish.gcode
desc=
```

---

### Mécanisme de cible de redirection

Après un lancement de travail réussi, l'écran ne peut pas se détruire depuis l'intérieur d'un callback LVGL. Il stocke plutôt le type d'écran cible et diffère la transition :

```cpp
void setRedirectTarget(ESP3DScreenType target);  // called from onConfirmJobLaunch()
```

Lorsque `create()` est appelé ensuite (par la mécanique de rotation des écrans), il détecte une cible de redirection non `none`, déclenche un timer LVGL à usage unique avec un délai nul qui appelle `createScreen(deferred_target)`, et retourne immédiatement — empêchant ainsi l'écran de fichiers d'être recréé au-dessus de la cible.

### Préservation de l'état entre les boîtes de dialogue modales

`prepareForDestruction()` ne **nettoie** volontairement pas `file_entries_`. La liste persiste en mémoire afin que le retour depuis une boîte de dialogue de confirmation (Confirm / Cancel) appelle `display_file_list()` et reconstruise la vue instantanément, sans nouveau scan de la SD. La liste n'est supprimée que lorsque :

1. `start_sd_listing()` lance un nouveau scan (bouton Refresh ou navigation dans les répertoires).
2. Une erreur SD est détectée dans `on_firmware_status_update()` ou `process_listing_line()`.

---

## Sécurité mémoire

L'écran des fichiers s'exécute sur un ESP32 très limité en ressources. Plusieurs garde-fous sont appliqués partout :

| Garde-fou | Emplacement | Action en cas d'échec |
|---|---|---|
| 30 Ko de heap libre minimum (`MIN_FREE_HEAP_BYTES`) | `process_listing_line()` (état Collecting) | Arrêter la collecte, afficher la liste partielle |
| Blocs catch `std::bad_alloc` | Tous les appels à `emplace_back` / `insert` | Journaliser l'erreur, arrêter la collecte ou laisser la liste inchangée |
| `new` avec `std::nothrow` | Construction de `ListMenuScreen` dans `create()` | Retourner sans créer l'écran, l'écran précédent est conservé |
| Drapeau `file_entries_modification_in_progress` | Détection de modification concurrente | Déclaré `volatile`, empêche les mises à jour asynchrones entrelacées |

Consultez [le guide des contraintes mémoire de l'ESP32](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) pour la politique d'allocation plus générale.

---

## Cycle de vie de l'écran

```mermaid
sequenceDiagram
    participant SYS as UIManager / createScreen()
    participant FS as filesScreen::create()
    participant LMS as ListMenuScreen (objet LVGL)
    participant LVGL as LVGL runtime

    SYS->>FS: create()
    FS->>FS: ESP3D_TRANSITION_RESET (efface les timers/drapeaux)
    FS->>FS: Lire esp3d_files_extensions depuis NVS
    FS->>FS: subscribe(firmware_file_entry)
    FS->>FS: subscribe(firmware_status)
    FS->>LMS: new ListMenuScreen(...)
    LMS-->>FS: instance
    FS->>LVGL: lv_obj_add_event_cb(LV_EVENT_DELETE, onScreenDestroy)
    FS->>LVGL: lv_obj_add_event_cb(LV_EVENT_SWITCH_PRESSED, switch_event_cb)
    FS->>FS: onScreenCreated() - décide scan ou réutilisation
    FS->>FS: start_sd_listing() [différé de 500 ms]

    note over FS,LVGL: L'écran est actif

    SYS->>FS: Bouton Retour → ESP3D_TRANSITION_START
    FS->>FS: prepareForDestruction()
    FS->>FS: stop_watchdog_timer()
    FS->>FS: unsubscribe(firmware_file_entry)
    FS->>FS: unsubscribe(firmware_status)
    LVGL->>FS: LV_EVENT_DELETE → onScreenDestroy()
    FS->>FS: ui_manager.unregisterScreen(files)
    FS->>LMS: delete files_screen_obj_instance
```

### Timer Pair Pattern

Like all CNC screens, the files screen uses the standard two-timer pattern to avoid modifying LVGL objects from within an event callback:

| Timer | Purpose |
|---|---|
| `cleanup_timer` | Calls `prepareForDestruction()` then schedules `transition_timer` |
| `transition_timer` | Calls `createScreen(next_screen_target)` after `ESP3D_TRANSITION_SCREEN_DELAY_MS` |

For the full pattern specification see [Screen Transitions Flow](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md).

---

## Virtual Buttons

| Index | Icon | Press | Release (short) | Release (long) |
|---|---|---|---|---|
| 0 | `ok_b` | — | Confirm selection (same as item click) | — |
| 1 | `refresh_b` | Selection beep | Clear list + `start_sd_listing()` | — |
| 2 | `back_b` | Back beep | Save macros if dirty → transition to `main` screen | — |

All three buttons are **hidden** during an active SD listing and **shown** again once the listing completes (Done, Error, or Timeout).

---

## FluidNC Command Reference

| Operation | Command sent | Response parsed |
|---|---|---|
| List SD card | `$SD/List` | `[DIR:name]`, `[FILE:name\|SIZE:n]`, `[/sd/…]`, `[MSG:ERR:…]` |
| Launch job | `$SD/Run=<full_path>` | Firmware status updates via `firmware_status` value |
| Delete file | `$SD/Delete=<full_path>` | Implicitly confirmed by absence of error |
| Rename file | `$SD/Rename=<old_path>><new_path>` | Implicitly confirmed by absence of error |

### Listing Output Format and Depth Parsing

FluidNC's `$SD/List` output uses the number of spaces after `:` to encode hierarchy depth. The parsing rules are:

- **DIR entries**: depth = number of spaces after `:`
- **FILE entries**: depth = (number of spaces after `:`) − 1

```
[DIR:subdir]                      ← depth 0  (no leading space)
[DIR: child]                      ← depth 1  (one leading space)
[FILE:  file.gco|SIZE:1024]       ← depth 1  (two leading spaces → depth 2-1=1)
[/sd/sd]                          ← end marker
```

The parser sets `target_depth` to the depth of the target directory's children. When a line arrives at a depth shallower than `target_depth`, collection is considered complete.

---

## Component Interactions Summary

```mermaid
graph LR
    subgraph files_screen_internals["files_screen.cpp internals"]
        FE["FileEntry\n(struct)"]
        FLS["FileListState\n(state machine)"]
        FAM["FileActionMode\n(switch position)"]
        WD["Watchdog\n(lv_timer 1 s)"]
        SPIN["Loading Spinner\n(lv_spinner + label)"]
        EXT["Extension Filter\n(semicolon list)"]
        REDIR["Redirect Target\n(deferred navigation)"]
    end

    subgraph External_Modules["External Modules"]
        LMS2["ListMenuScreen"]
        MBX2["messageBoxScreen"]
        INP2["inputScreen"]
        MM2["macroManager"]
        GCH2["GCodeHandlerService"]
        VAL2["ESP3DValues bus"]
        SS2["statusScreen"]
    end

    FLS -->|"show/hide"| SPIN
    FLS -->|"start/stop"| WD
    FLS -->|"on Done → updateItemList()"| LMS2
    FAM -->|"Process → confirm"| MBX2
    FAM -->|"Rename → text input"| INP2
    FAM -->|"Macro → toggle"| MM2
    FAM -->|"Delete → confirm"| MBX2
    VAL2 -->|"onFileEntryUpdate"| FLS
    VAL2 -->|"on_firmware_status_update"| FLS
    GCH2 -->|"job launched"| REDIR
    REDIR -->|"create() redirect"| SS2
    EXT -->|"filters entries into"| FE
    FE -->|"displayed in"| LMS2
```

---

## Modifications a14

- **Comparateur de tri corrigé.** `std::sort` exige un ordre faible strict (`compare(x, x)` doit être faux). L'ancien `return true` anticipé pour les entrées Parent / Error / Info le rompait lorsque deux de ces entrées étaient comparées (comportement indéfini, crash possible). Les entrées sont désormais triées d'abord par rang : Parent, puis Error / Info, puis les fichiers, puis les répertoires ; Parent / Error / Info sont équivalentes entre elles.
- **Erreur pendant un listage.** Un statut d'erreur du firmware pendant le listage (préfixe testé sans distinction de casse : les handlers publient `ERROR:<code>` ou `Error:…`) affiche le message traduit `no_sd_card` : une erreur à cet endroit signifie que la carte est absente ou illisible (par exemple FluidNC 4.x `sdmmc_card_init failed`, 3.x `Failed to mount device`). `last_error_status` n'est pas lu à ce moment-là, car le handler publie `firmware_status` avant et il contient encore l'erreur précédente. Les messages FluidNC « pas de carte SD » (`sdmmc_card_init failed`, `Failed to mount device`, `SD Card is inaccessible`) sont ignorés par le handler (pas d'erreur firmware, pas d'entrée dans l'historique, voir [cnc_fluidnc.md](cnc_fluidnc.md)) ; le listage reconnaît lui-même `[MSG:ERR: Failed to mount device]` (`is_error_message()`).
- Les lignes du listage arrivent via `firmware_file_entry`, une valeur de flux qui n'est jamais fusionnée ni ignorée, définie avec `set_value_wait()` par le handler, si bien qu'une rafale de lignes à 115200 bauds n'est plus tronquée (voir [values.md](values.md)).
- Le marqueur de fin de listage de FluidNC est accepté sous la forme `[/sd/ …]` (anciennes versions) ou `[/sd …]` (versions récentes).

---

## Documentation associée

| Sujet | Documentation |
|---|---|
| Infrastructure de base de l'UI et cycle de vie des écrans | [UI_Framework_Screens.md](UI_Framework_and_Screens.md) |
| macroManager (écrans CNC partagés) | [cnc_shared.md](cnc_shared.md) |
| Écran Change Tool (FluidNC) | [fluidnc_module_change_tool.md](fluidnc_module_change_tool.md) |
| Écran Probe (FluidNC) | [fluidnc_module_probe.md](fluidnc_module_probe.md) |
| Composant de statut de connexion | [fluidnc_module_connection_status.md](fluidnc_module_connection_status.md) |
| Hôte GCode et architecture du streaming | [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md) |
| Patron de timer de transition d'écran | [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) |
| Jetons de thème et guide de style LVGL | [ui_style_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) |
| Contraintes mémoire de l'ESP32 | [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) |


## Documents de conception (dépôt)

- [files_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/files_screen.md)
