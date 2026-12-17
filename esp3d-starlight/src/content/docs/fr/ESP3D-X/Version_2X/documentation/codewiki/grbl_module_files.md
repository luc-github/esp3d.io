---
title: "grbl_module_files"
---

# grbl_module_files

## Aperçu

Le module `grbl_module_files` implémente l'**écran Files** pour la cible firmware GRBL CNC. Il fournit une interface pilotée par le tactile et par l'encodeur pour parcourir la **carte SD locale du boîtier de commande**, lancer des travaux G-code, gérer des macros, renommer des fichiers et supprimer des fichiers.

> **Distinction GRBL** : Contrairement à FluidNC (voir [fluidnc_module_files.md](fluidnc_module_files.md)), GRBL n'expose aucun protocole de carte SD ni de liste de fichiers côté firmware. Toutes les opérations sur les fichiers ciblent donc la carte SD propre au boîtier de commande, et les travaux sont transmis ligne par ligne par l'hôte G-code plutôt que déclenchés à distance.

**Fichier source** : `main/display/cnc/grbl/screens/files_screen.cpp`  
**Espace de noms** : `filesScreen`  
**Module parent** : [grbl_module.md](grbl_module.md) → [UI_Framework_&_Screens](UI_Framework_and_Screens.md)

---

## Table des matières

1. [Objectif et périmètre](#objectif-et-périmètre)
2. [Aperçu de l'architecture](#aperçu-de-larchitecture)
3. [Structures de données clés](#key-data-structures)
4. [Diagramme d'interaction des composants](#diagramme-dinteraction-des-composants)
5. [Sous-système de scan de fichiers asynchrone](#async-file-scan-subsystem)
6. [Modes d'action sur les fichiers](#file-action-modes)
7. [Cycle de vie de l'écran](#cycle-de-vie-de-lécran)
8. [Flux de navigation et de transition](#navigation-and-transition-flow)
9. [Flux de données](#flux-de-données)
10. [Machine à états](#state-machine)
11. [Modèles de sécurité mémoire](#memory-safety-patterns)
12. [Dépendances](#dépendances)
13. [Modules liés](#modules-liés)

---

## Objectif et périmètre

`grbl_module_files` est chargé de :

| Responsabilité | Détails |
|---|---|
| **Parcours SD** | Liste les fichiers et les répertoires de la carte SD locale du boîtier de commande via `globalFs` |
| **Lancement de travaux** | Transmet les fichiers G-code ligne par ligne à GRBL via `gcodeHostService.addStream()` |
| **Filtrage des extensions** | N'accepte que les fichiers correspondant à la liste d'extensions configurée (réglage NVS `esp3d_files_extensions`) |
| **Navigation dans les répertoires** | Navigue vers les sous-répertoires et revient au répertoire parent avec un suivi du chemin en temps réel |
| **Opérations sur les fichiers** | Renomme et supprime les fichiers (les répertoires sont réservés à la navigation) |
| **Gestion des macros** | Marque/démarque des fichiers comme macros via `macroManager` ; sauvegarde à la sortie du mode ou à la sortie de l'écran |
| **Changement de mode d'action** | Bascule entre quatre modes de fonctionnement via le commutateur matériel ou la zone tactile du pied de page |
| **Scan asynchrone** | Exécute la boucle `readdir` de la carte SD dans une tâche FreeRTOS distincte afin que le spinner LVGL reste animé |

---

## Aperçu de l'architecture

```mermaid
graph TD
    subgraph "Tâche LVGL (cœur 1)"
        CREATE["filesScreen::create()"]
        SCAN_TIMER["scan_check_timer_cb\n(sondage 250 ms)"]
        DISPLAY["display_file_list()"]
        BUTTONS["Rappels de boutons / commutateur"]
        HANDLERS["Gestionnaires d'actions sur les fichiers"]
    end

    subgraph "Tâche de scan (n'importe quel cœur)"
        SCAN_TASK["file_scan_task()"]
        GLOBALFS["globalFs\n(opendir / readdir / stat)"]
    end

    subgraph "État partagé (drapeaux volatile)"
        FLAGS["scan_completed\nscan_result_valid\nscan_cancel_requested\nscan_error\nscan_entries_count"]
        STAGING["staging_entries_\n(écrit par la tâche de scan)"]
        ENTRIES["file_entries_\n(appartient à la tâche LVGL)"]
    end

    subgraph "Couche UI"
        LMS["ListMenuScreen"]
        SPINNER["Spinner de chargement\n+ libellé d'état"]
        FOOTER["Pied de page\n(indicateur de mode d'action)"]
    end

    subgraph "Services"
        GCODE["gcodeHostService\n.addStream()"]
        MACROS["macroManager"]
        SETTINGS["esp3dXsettings"]
        TRANS["esp3dTranslationService"]
    end

    CREATE --> LMS
    CREATE --> SCAN_TASK
    SCAN_TASK --> GLOBALFS
    GLOBALFS --> STAGING
    SCAN_TASK --> FLAGS
    SCAN_TIMER --> FLAGS
    SCAN_TIMER --> STAGING
    SCAN_TIMER --> ENTRIES
    ENTRIES --> DISPLAY
    DISPLAY --> LMS
    BUTTONS --> HANDLERS
    HANDLERS --> GCODE
    HANDLERS --> MACROS
    HANDLERS --> SETTINGS
    CREATE --> SPINNER
    SCAN_TIMER --> SPINNER
    CREATE --> FOOTER
    HANDLERS --> TRANS
```

The design enforces a strict **two-thread separation**:

- The **scan task** writes only to `staging_entries_` and volatile flag variables.
- The **LVGL task** reads `staging_entries_` only after `scan_completed` is set (sequenced handoff), then atomically swaps it into `file_entries_`.
- LVGL widget calls are **never** made from the scan task.

---

## Key Data Structures

### `FileEntry`

Represents a single item in the file listing.

```cpp
struct FileEntry {
    std::string name;   // Display name (filename or "..")
    std::string size;   // File size as decimal string; empty for non-files
    enum class Type : uint8_t {
        File,    // Regular file matching the extension filter
        Dir,     // Subdirectory — navigation only
        Parent,  // ".." entry — go up one level
        Info,    // Non-selectable informational row ("Loading…", "No files")
        Error    // Non-selectable error row ("No SD card", "SD card error")
    } type;
};
```

Les entrées `Info` et `Error` sont marquées non sélectionnables via `ui_manager.tagListNodeNonSelectable()` afin que l'utilisateur ne puisse pas agir par erreur sur celles-ci.

### `FileListState`

Suit le cycle de vie du scan asynchrone, visible uniquement par la tâche LVGL :

| État | Signification |
|---|---|
| `Idle` | Aucun scan en cours, ou liste explicitement vidée |
| `Done` | Scan terminé avec succès ; `file_entries_` est remplie |
| `Error` | Échec du scan (aucune carte SD, ou erreur d'ouverture du répertoire) |

### `FileActionMode`

Contrôle ce qui se passe lorsqu'une entrée de fichier est sélectionnée ou que le bouton OK est appuyé :

| Valeur | Position du commutateur | Symbole | Action |
|---|---|---|---|
| `Process_file` | 0 | `LV_SYMBOL_DRIVE` | Lancer le travail via l'hôte G-code |
| `Set_as_macro` | 1 | `ESP3D_SYMBOL_ROBOT` | Afficher les informations du fichier / basculer le drapeau de macro |
| `Rename_file` | 2 | `LV_SYMBOL_EDIT` | Ouvrir l'écran de saisie de nom |
| `Delete_file` | 3 | `LV_SYMBOL_TRASH` | Confirmer et supprimer le fichier |

Le mode actif est toujours reflété dans le texte du pied de page (symbole + libellé traduit).

### Variables d'état du scan asynchrone

| Variable | Écrit par | Lu par | Rôle |
|---|---|---|---|
| `staging_entries_` | tâche de scan | tâche LVGL (après transfert) | Tampon de scan intermédiaire |
| `file_entries_` | tâche LVGL uniquement | tâche LVGL uniquement | Liste active, affichée |
| `scan_completed` *(volatile)* | tâche de scan | tâche LVGL | Signal de fin |
| `scan_result_valid` *(volatile)* | tâche de scan | tâche LVGL | Indique si le scan a réussi |
| `scan_cancel_requested` *(volatile)* | tâche LVGL | tâche de scan | Signal d'arrêt coopératif |
| `scan_error` *(volatile)* | tâche de scan | tâche LVGL | Type d'erreur en cas d'échec |
| `scan_entries_count` *(volatile)* | tâche de scan | tâche LVGL | Compteur en temps réel pour le libellé du spinner |
| `pending_rescan` | tâche LVGL | tâche LVGL (minuteur) | Nouveau scan nécessaire après un arrêt coopératif |

---

## Diagramme d'interaction des composants

```mermaid
graph LR
    subgraph "grbl_module_files"
        FS["filesScreen"]
    end

    subgraph "Couche UI de base"
        LMS["ListMenuScreen\n(list_menu_screen)"]
        VB["VirtualButtonsComponent"]
        MBS["messageBoxScreen"]
        IS["inputScreen"]
    end

    subgraph "Écrans partagés CNC"
        SS["statusScreen\n(cible de transition)"]
        MS["mainScreen\n(cible de retour)"]
        MM["macroManager"]
    end

    subgraph "Services de plateforme"
        GFS["globalFs\n(accès SD local)"]
        GHS["gcodeHostService\n(transmission des travaux)"]
        XS["esp3dXsettings\n(extensions, drapeau macros)"]
        TS["esp3dTranslationService"]
        UM["UIManager"]
    end

    FS -- "possède" --> LMS
    FS -- "possède" --> VB
    FS -- "affiche en modal" --> MBS
    FS -- "affiche en modal" --> IS
    FS -- "passe à" --> SS
    FS -- "passe à" --> MS
    FS -- "charger / enregistrer / basculer" --> MM
    FS -- "opendir / readdir / stat\nrename / remove" --> GFS
    FS -- "addStream()" --> GHS
    FS -- "readByte / readString" --> XS
    FS -- "translate()" --> TS
    FS -- "register / unregister\ngetComponent" --> UM
```

---

## Async File Scan Subsystem

The scan subsystem mirrors the pattern established by `languages_screen` but adds **cooperative cancellation** to handle fast directory navigation without force-killing a task that might hold a filesystem lock.

```mermaid
sequenceDiagram
    participant LVGL as LVGL Task
    participant TIMER as scan_check_timer (250 ms)
    participant TASK as file_scan_task (FreeRTOS)
    participant FS as globalFs (SD)

    LVGL->>LVGL: start_sd_listing()
    LVGL->>LVGL: hide buttons, show spinner
    LVGL->>LVGL: create scan_check_timer
    LVGL->>TASK: launch_scan_task()

    loop readdir loop
        TASK->>FS: accessFS / opendir / readdir / stat
        TASK->>TASK: check scan_cancel_requested
        TASK->>TASK: push entry to staging_entries_
        TASK->>TASK: update scan_entries_count (volatile)
    end

    TASK->>FS: closedir / releaseFS
    TASK->>TASK: set scan_result_valid\nset scan_completed = true
    TASK->>TASK: vTaskDelete(nullptr)

    loop every 250 ms
        TIMER->>TIMER: check scan_completed flag
        alt scan still running
            TIMER->>LVGL: update spinner label with scan_entries_count
        else scan finished
            TIMER->>TIMER: lv_timer_delete(scan_check_timer)
            TIMER->>LVGL: destroy_loading_spinner()
            TIMER->>LVGL: show buttons
            alt result valid
                TIMER->>LVGL: swap staging_entries_ → file_entries_
                TIMER->>LVGL: display_file_list()
            else error
                TIMER->>LVGL: display_message(error text)
            end
        end
    end
```

### Flux d'annulation coopérative

Lorsque l'utilisateur navigue vers un sous-répertoire alors qu'un scan est encore en cours :

```mermaid
flowchart TD
    A[L'utilisateur navigue dans un répertoire] --> B{scan_task_handle != nullptr?}
    B -- Oui --> C["scan_cancel_requested = true\npending_rescan = true"]
    C --> D["La tâche de scan quitte la boucle readdir\nà la vérification de l'itération suivante"]
    D --> E["scan_completed = true\n(la tâche s'auto-supprime)"]
    E --> F["scan_check_timer se déclenche : scan_completed"]
    F --> G{pending_rescan?}
    G -- Oui --> H["pending_rescan = false\nlaunch_scan_task() pour le nouveau chemin"]
    H --> I["Reprise du sondage de 250 ms"]
    G -- Non --> J["Chemin d'affichage normal"]
    B -- Non --> K["launch_scan_task() immédiatement"]
```

> **Why cooperative, not forced?** `vTaskDelete` on a task mid-`accessFS` could leave the filesystem mutex held, deadlocking future SD access. The task checks `scan_cancel_requested` itself, closes the directory cleanly, then terminates.

---

## File Action Modes

Mode selection is driven by hardware switch events (`LV_EVENT_SWITCH_PRESSED`) or, when `ESP3D_HARDWARE_SWITCH_FEATURE` is not defined, by a touch-enabled footer zone that cycles through the four states.

```mermaid
stateDiagram-v2
    [*] --> Process_file : initial (switch position 0)
    Process_file --> Set_as_macro : switch → 1
    Set_as_macro --> Rename_file : switch → 2
    Rename_file --> Delete_file : switch → 3
    Delete_file --> Process_file : switch wraps → 0

    Set_as_macro --> Process_file : switch → 0\n(saves dirty macros first)
    Rename_file --> Process_file : switch → 0
    Delete_file --> Process_file : switch → 0

    note right of Set_as_macro
        macroManager::saveToFile()
        called on any exit if isDirty()
    end note
```

### Comportement par mode lors d'un clic sur un fichier

```mermaid
flowchart TD
    CLICK["Entrée de fichier cliquée\nou bouton OK appuyé"] --> TYPE{Type d'entrée ?}
    TYPE -- Parent --> NAV_UP["get_parent_path()\nstart_sd_listing()"]
    TYPE -- Répertoire --> NAV_DOWN["append_to_path()\nstart_sd_listing()"]
    TYPE -- Fichier --> MODE{current_file_action_mode?}

    MODE -- Process_file --> CONFIRM_LAUNCH["messageBoxScreen::show_confirmation()\n→ onConfirmJobLaunch()"]
    MODE -- Set_as_macro --> INFO_CHECK{réglage macros_enabled ?}
    INFO_CHECK -- activé --> INFO_ACTION["Boîte de dialogue InformationWithAction\n(bouton de bascule de macro + OK)"]
    INFO_CHECK -- désactivé --> INFO_SIMPLE["Boîte de dialogue d'information simple\n(chemin + taille, OK uniquement)"]
    MODE -- Rename_file --> RENAME["inputScreen::show_text_input()\n→ onFileRenamed()"]
    MODE -- Delete_file --> CONFIRM_DEL["messageBoxScreen::show_confirmation()\n→ onConfirmFileDelete()"]

    CONFIRM_LAUNCH -- succès --> STATUS_SCREEN["statusScreen::setInitialState(JobStatus, Control)\n→ transition vers status_screen"]
    CONFIRM_LAUNCH -- échec --> ERR_BOX["messageBoxScreen::show_error()"]
    CONFIRM_DEL -- succès --> UPDATE_LIST["Retirer de file_entries_\nReconstruire l'affichage sur place\nRestaurer l'index du focus"]
    CONFIRM_DEL -- échec --> ERR_BOX2["messageBoxScreen::show_error()"]
    RENAME -- succès --> RESORT["Mettre à jour le nom de l'entrée\nRetrier file_entries_\nTrouver la nouvelle position\nRestaurer le focus"]
```

### Matrice des opérations : répertoire vs. fichier

| Opération | Fichier | Répertoire | Parent (`..`) |
|---|---|---|---|
| Traiter (lancer le job) | ✅ Confirmation → stream | ❌ Bip d'erreur | ❌ |
| Définir comme macro | ✅ Boîte de dialogue d'information + bascule | ❌ Bip d'erreur | ❌ |
| Renommer | ✅ Écran de saisie de texte | ❌ Bip d'erreur | ❌ |
| Supprimer | ✅ Confirmation → suppression | ❌ Bip d'erreur | ❌ |
| Clic (quel que soit le mode) | Selon le mode ci-dessus | ✅ Naviguer vers l'intérieur | ✅ Naviguer vers l'extérieur |

---

## Cycle de vie de l'écran

```mermaid
flowchart TD
    ROUTER["createScreen(ESP3DScreenType::files)\n[grbl_module_screen_router]"]
    --> B{redirect_target_ set?}

    B -- Yes --> REDIRECT["createScreen(redirect_target_)\ndeferred via lv_timer 0 ms\nreset redirect_target_"]
    B -- No --> C["Reset transition state\nRead esp3d_files_extensions\nRead switch position"]

    C --> D["Build initial_entries: Info('Loading…')"]
    D --> E["new (nothrow) ListMenuScreen(…)"]
    E --> TOUCH_CHECK{Hardware switch\navailable?}
    TOUCH_CHECK -- No --> FOOTER_ZONE["setFooterActionZoneEnabled(true, 4)\n(touch cycles 4 modes)"]
    TOUCH_CHECK -- Yes --> FORCE_FOOTER["forceFooterDisplay(true)\n(hardware switch mode)"]
    FOOTER_ZONE --> FORCE_FOOTER

    FORCE_FOOTER --> G["registerScreen(ESP3DScreenType::files)"]
    G --> H["Register onScreenDestroy (LV_EVENT_DELETE)\nRegister switch_event_cb (LV_EVENT_SWITCH_PRESSED)"]
    H --> I["onScreenCreated()\nupdate footer for initial mode"]

    I --> J{file_entries_ empty?}
    J -- Yes --> K["lv_timer (500 ms delay)\n→ start_sd_listing()"]
    J -- No --> L["display_file_list()\n(reuse preserved list)"]

    K --> M["Async scan → scan_check_timer_cb → display_file_list()"]

    DESTROY["Back / job launched / external"] --> Q["prepareForDestruction()"]
    Q --> R["scan_cancel_requested = true\nDelete scan_check_timer\nDestroy spinner\nRemove event callbacks\nListMenuScreen::prepareForDestruction()"]
    R --> S["LVGL LV_EVENT_DELETE → onScreenDestroy()"]
    S --> T["unregisterScreen()\ndelete files_screen_obj_instance"]
```

### Key Lifecycle Invariant

`file_entries_` is **never cleared** in `prepareForDestruction()`. The list persists across modal transitions (confirm dialog → cancel → back to files screen) so the user's scroll position and file content are preserved without a costly re-scan. The list is only cleared by:

| Trigger | Function |
|---|---|
| User clicks **Refresh** button | `onRefreshButtonRelease()` |
| New scan starts (including after dir navigation) | `start_sd_listing()` |

---

## Navigation and Transition Flow

```mermaid
flowchart LR
    MAIN["main_screen"] -- "Files menu item" --> FILES["files_screen\n(grbl_module_files)"]

    FILES -- "Back button" --> MAIN
    FILES -- "Job launched OK" --> STATUS["status_screen\n(JobStatus / Control mode)"]
    FILES -- "Rename file" --> INPUT["input_screen\n(text, 255-char max)"]
    INPUT -- "OK / Cancel" --> FILES
    FILES -- "Launch / Delete confirm\nFile info / Error" --> MSGBOX["message_box_screen"]
    MSGBOX -- "OK / Cancel / Action" --> FILES
    FILES -- "redirect_target_ set" --> TARGET["any target screen\n(deferred 0 ms timer)"]
```

Le mécanisme `redirect_target_` permet à d'autres écrans de demander une redirection après les fichiers : `setRedirectTarget(target)` stocke la cible ; `create()` la détecte, réinitialise l'indicateur et planifie `createScreen(target)` au moyen d'un `lv_timer` à délai nul. Cela évite les appels de création imbriqués.

---

## Flux de données

```mermaid
flowchart TD
    SD[("Local SD Card\n/sd/...")] -->|globalFs readdir + stat| STAGING["staging_entries_\n(scan task)"]
    STAGING -->|swap after scan_completed| ENTRIES["file_entries_\n(LVGL task)"]
    ENTRIES -->|sort + optional Parent entry| DISPLAY_LIST["display_entries (local static)"]
    DISPLAY_LIST -->|"updateItemList()"| LMS["ListMenuScreen → LVGL list widget"]
    LMS -->|displayFileItem callback| ROWS["Rendered rows\n(icon + label)"]

    SETTINGS["esp3dXsettings\nesp3d_files_extensions"] -->|"hasValidExtension()"| STAGING
    SETTINGS2["esp3dXsettings\nesp3d_macros_enabled"] -->|show macro icon?| ROWS
    MACROS["macroManager\n(SD-backed JSON)"] -->|"isMacro()"| ROWS
    MACROS -->|"toggleMacro()\nsaveToFile()"| MACROS

    ROWS -->|file click / OK button| HANDLER["Action handler"]
    HANDLER -->|"addStream(path, admin)"| GHS["gcodeHostService\n→ GRBL over serial / BT / USB"]
    HANDLER -->|"rename() / remove()"| SD
```

### Extension Filtering

`esp3d_files_extensions` contains a semicolon-delimited list (e.g., `gcode;gco;nc;tap;txt`). The scan task calls `hasValidExtension()` for each `DT_REG` entry using **exact token matching** with sentinel semicolons, preventing partial matches (e.g., `g` would not match `gco`). Comparison is case-insensitive. The special value `*` bypasses filtering and accepts all files.

### Entry Sort Order

After scan completion `file_entries_` is sorted by `compareFileEntries()`:

1. `Parent` always first
2. `Error` / `Info` second (preserve insertion order)
3. `File` before `Dir` (files are the primary content)
4. Within the same type: case-insensitive alphabetical (`strcasecmp`)

---

## State Machine

### Full Screen State

```mermaid
stateDiagram-v2
    [*] --> Creating : create()
    Creating --> Scanning : start_sd_listing()
    Scanning --> Displaying : scan_check_timer (success)
    Scanning --> ShowingError : scan_check_timer (SD failure)
    Scanning --> CancelPending : fast dir navigation during scan
    CancelPending --> Scanning : pending_rescan → relaunch for new path
    Displaying --> Modal : file action (confirm / rename / info)
    Modal --> Displaying : modal dismissed (file list preserved)
    ShowingError --> Scanning : Refresh button
    Displaying --> Scanning : Refresh button or dir navigation
    Displaying --> [*] : Back button or job launched
    ShowingError --> [*] : Back button
```

### Mise à jour locale après suppression

Plutôt que de rescanner après une suppression réussie, le module effectue une mise à jour locale optimiste afin d'éviter la latence d'un rescann complet de la SD :

```mermaid
flowchart LR
    DEL_OK["Delete succeeds on SD"] --> REMOVE["Erase entry from file_entries_"]
    REMOVE --> REBUILD["Rebuild display_entries\n(with Parent if not at root)"]
    REBUILD --> CLAMP["Clamp pending_job_selection_index\nto new list size"]
    CLAMP --> UPDATE["updateItemList() → LVGL list"]
    UPDATE --> MOVE["move_to_index(new_selection_index)"]
```

The same approach is used for rename: the entry is updated in `file_entries_`, the list is re-sorted, the renamed file's new position is located, and `pending_job_selection_index` is updated accordingly.

---

## Memory Safety Patterns

The module targets an ESP32 with severely constrained DRAM. Several safeguards are applied:

### Heap Guard in Scan Task

```
MIN_FREE_HEAP_BYTES = 30 000 bytes
```

If free internal heap drops below this threshold during the `readdir` loop, the scan stops early with the entries collected so far. The spinner label reflects the partial count; the UI behaves identically to a normal scan completion.

### `std::bad_alloc` Catch Sites

Every `std::vector::emplace_back()` or `insert()` executed on the LVGL task is wrapped in `try/catch(const std::exception &e)`. On allocation failure the existing partial list is retained, or the empty-list path displays a translated "No files" row, rather than propagating to `std::terminate` (which resets the board).

### `new (std::nothrow)` with Null-Check for Screen Object

```cpp
files_screen_obj_instance =
    new (std::nothrow) ListMenuScreen(…);
if (!files_screen_obj_instance || !files_screen_obj_instance->isValid()) {
    delete files_screen_obj_instance;
    files_screen_obj_instance = nullptr;
    return;  // Previous screen stays active
}
```

### Tampons statiques pour les allocations récurrentes

`display_entries`, `initial_entries` et `message_entries` sont déclarés `static` à l'intérieur de leurs fonctions afin d'éviter des allocations répétitives sur le tas à chaque actualisation de la liste, conformément à la discipline de mémoire embarquée ESP32 définie dans les règles de codage du projet.

---

## Dépendances

### Dépendances d'exécution

| Composant | Utilisation |
|---|---|
| `ListMenuScreen` | Classe d'écran de base hébergeant la liste défilable, les boutons virtuels et le pied de page |
| `VirtualButtonsComponent` | Trois boutons : OK/Définir, Actualiser, Retour ; `getSwitchPosition()` pour le mode initial |
| `messageBoxScreen` | Boîtes de dialogue `show_confirmation`, `show_information`, `show_error`, `InformationWithAction` |
| `inputScreen` | `show_text_input()` pour le renommage de fichier (255 caractères max.) |
| `statusScreen` | Cible de transition après le lancement du job ; `setInitialState(JobStatus, Control)` appelée avant la transition |
| `mainScreen` | Cible de navigation vers l'arrière |
| `macroManager` | `isMacro()`, `toggleMacro()`, `isDirty()`, `saveToFile()` |
| `gcodeHostService` | `addStream(path, ESP3DAuthenticationLevel::admin, false)` — envoie le fichier G-code en flux vers GRBL |
| `globalFs` | `accessFS`, `opendir`, `readdir`, `closedir`, `releaseFS`, `stat`, `rename`, `remove` |
| `esp3dXsettings` | `readString(esp3d_files_extensions)`, `readByte(esp3d_macros_enabled)` |
| `esp3dTranslationService` | Toutes les chaînes visibles par l'utilisateur |
| `UIManager` | `registerScreen`, `unregisterScreen`, `getComponent`, `tagListNodeNonSelectable`, `getOrientationAngle` |
| `esp3d_task_create_unpinned` | Crée la tâche FreeRTOS de scan (pile de 4096 octets, priorité idle+1) |
| Timers LVGL | `lv_timer_create` pour l'interrogation du scan (250 ms), la transition, le nettoyage et le démarrage différé (500 ms) |

### Protections de fonctionnalités à la compilation

| Macro | Effet lorsqu'elle **n'est pas** définie | Effet lorsqu'elle **est** définie |
|---|---|---|
| `ESP3D_HARDWARE_SWITCH_FEATURE` | Zone d'action du pied de page activée ; le tactile parcourt 4 modes | L'interrupteur matériel pilote uniquement les changements de mode ; le pied de page sert à l'affichage seul |

---

## Modifications a14

- **Comparateur de tri corrigé.** `std::sort` exige un ordre faible strict (`compare(x, x)` doit être faux). L'ancien `return true` anticipé pour les entrées Parent / Erreur / Info le rompait lorsque deux entrées de ce type étaient comparées (comportement indéfini, plantage possible). Les entrées sont désormais triées d'abord par rang : Parent, puis Erreur / Info, puis les fichiers, puis les répertoires ; Parent / Erreur / Info sont équivalents entre eux.

---

## Modules liés

| Module | Relation |
|---|---|
| [grbl_module.md](grbl_module.md) | Module parent regroupant tous les écrans et composants spécifiques à GRBL |
| [grbl_module_screen_router.md](grbl_module_screen_router.md) | `createScreen(ESP3DScreenType::files)` achemine vers `filesScreen::create()` |
| [grbl_module_connection_status.md](grbl_module_connection_status.md) | Composant frère ; partage le contexte de connexion du transport GRBL |
| [grbl_module_change_tool.md](grbl_module_change_tool.md) | Écran frère du module GRBL, atteint depuis le même menu |
| [fluidnc_module_files.md](fluidnc_module_files.md) | Équivalent côté FluidNC : utilise les événements de fichier côté firmware (`onFileEntryUpdate`) au lieu d'une tâche locale de scan SD |
| [common_screens.md](common_screens.md) | Fournit `ListMenuScreen`, `inputScreen`, `messageBoxScreen` — tous utilisés par ce module |
| [ui_components.md](ui_components.md) | `VirtualButtonsComponent`, `ListMenuComponent`, `PanelComponent` |
| [cnc_shared.md](cnc_shared.md) | Écrans CNC partagés : `statusScreen`, `macrosScreen`, `mainScreen`, `macroManager` |


## Documents de conception (dépôt)

- [files_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/files_screen.md)
