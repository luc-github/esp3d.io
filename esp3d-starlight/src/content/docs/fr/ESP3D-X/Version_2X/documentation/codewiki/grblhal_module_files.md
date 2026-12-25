---
title: "Module d'écran des fichiers grblHAL"
---

# Module d'écran des fichiers grblHAL

L'**écran des fichiers grblHAL** (`grblhal_module_files`) implémente le navigateur de fichiers de la carte SD pour les cibles firmware de boîtier de commande qui communiquent avec un contrôleur [grblHAL](https://github.com/grblHAL). C'est l'équivalent propre à grblHAL des écrans correspondants des modules FluidNC et Grbl, mais il diffère fondamentalement de la manière dont l'arborescence des fichiers est obtenue et parcourue :

- **grblHAL liste toute la carte SD de façon plate et récursive** en une seule requête `$F` — aucune entrée `[DIR:]` n'est émise. La réponse est une séquence de lignes `[FILE:/absolute/path.ext|SIZE:n]` terminée par une sentinelle `[FILE_LIST_END]` synthétisée.
- **Toute la navigation dans les répertoires se fait localement** sur le boîtier de commande après le seul scan initial. Aucune nouvelle interrogation par répertoire n'est envoyée au contrôleur.
- **Le renommage n'est pas pris en charge** par le protocole SD de grblHAL ; la quatrième position de l'interrupteur à 4 positions répète donc *Exécuter* au lieu de proposer une action de renommage.

---

## Table des matières

1. [Position du module dans le système](#1-position-du-module-dans-le-système)
2. [Structure des fichiers](#2-structure-des-fichiers)
3. [Aperçu de l'architecture](#3-aperçu-de-larchitecture)
4. [Structures de données principales](#4-structures-de-données-principales)
5. [Machines à états](#5-machines-à-états)
6. [Protocole SD grblHAL](#6-protocole-sd-grblhal)
7. [Flux de liste des fichiers](#7-flux-de-la-liste-de-fichiers)
8. [Navigation locale dans les répertoires](#8-navigation-locale-dans-les-répertoires)
9. [Modes d'action sur les fichiers](#9-modes-daction-sur-les-fichiers)
10. [Interactions entre les composants](#10-interactions-entre-les-composants)
11. [Référence des fonctions principales](#11-référence-des-fonctions-principales)
12. [Stratégie de sécurité mémoire](#12-stratégie-de-sécurité-mémoire)
13. [Dépendances](#13-dépendances)

---

## 1. Position du module dans le système

```mermaid
graph TD
    UIFramework["UI_Framework_&_Screens"]
    CNCShared["cnc_shared<br/>(écrans CNC partagés)"]
    GrblHALMod["grblhal_module"]
    FilesMod["grblhal_module_files<br/>(module actuel)"]
    ScreenRouter["grblhal_module_screen_router"]
    ConnStatus["grblhal_module_connection_status"]
    ChangeTool["grblhal_module_change_tool"]
    Probe["grblhal_module_probe"]

    UIFramework --> CNCShared
    UIFramework --> GrblHALMod
    GrblHALMod --> FilesMod
    GrblHALMod --> ScreenRouter
    GrblHALMod --> ConnStatus
    GrblHALMod --> ChangeTool
    GrblHALMod --> Probe

    style FilesMod fill:#2a4a7f,color:#fff
```

L'écran files appartient au sous-arbre `grblhal_module` à l'intérieur de `UI_Framework_&_Screens`. Il est créé par le routeur d'écrans ([grblhal_module_screen_router.md](grblhal_module_screen_router.md)) et partage l'infrastructure CNC commune (écran d'état, gestionnaire de macros, boîte de messages) via [cnc_shared.md](cnc_shared.md).

---

## 2. Structure des fichiers

```
main/display/cnc/grblhal/screens/
└── files_screen.cpp       ← module entier (namespace filesScreen)
    ├── FileEntry           structure de données pour les lignes d'affichage
    ├── RawFile             enregistrement de liste plate provenant de $F
    ├── FileListState       enum – machine à états asynchrone de liste
    ├── FileActionMode      enum – actions de l'interrupteur à 4 positions
    ├── build_current_view()  navigation locale dans l'arborescence
    ├── process_listing_line() analyseur de lignes pour la sortie de $F
    └── compareFileEntries()  comparateur de tri
```

Tout se trouve dans l'espace de noms **`filesScreen`**, avec une liaison interne statique. Il n'y a pas d'en-tête public — l'écran est atteint exclusivement via `createScreen(ESP3DScreenType::files)` acheminé par le routeur d'écrans.

---

## 3. Aperçu de l'architecture

```mermaid
graph LR
    subgraph "grblHAL Controller"
        CTRL["grblHAL\n$F / $F= / $FD="]
    end

    subgraph "CNC Firmware Integration"
        HANDLER["esp3d_gcode_handler_service\n(grblHAL target)"]
        VALUES["ESP3DValues\nfirmware_file_entry\nfirmware_status"]
    end

    subgraph "grblhal_module_files"
        LISTING["Flat Listing\nall_files_ (RawFile[])"]
        VIEW["Current View\nfile_entries_ (FileEntry[])"]
        NAV["Local Navigation\ncurrent_path"]
        PARSE["process_listing_line()"]
        BUILD["build_current_view()"]
        WATCHDOG["Watchdog Timer\n(10 s stall detection)"]
    end

    subgraph "UI Layer"
        LMS["ListMenuScreen\n(common_screens)"]
        SPINNER["Loading Spinner"]
        MSGBOX["messageBoxScreen\n(confirm/cancel)"]
        MACROS["macroManager\n(cnc_shared)"]
        STATUS["statusScreen\n(cnc_shared)"]
    end

    CTRL -->|"$F output lines"| HANDLER
    HANDLER -->|"firmware_file_entry\ncallback"| VALUES
    VALUES -->|"onFileEntryUpdate()"| PARSE
    PARSE -->|"push_back(RawFile)"| LISTING
    PARSE -->|"[FILE_LIST_END]"| BUILD
    LISTING -->|"local rebuild"| BUILD
    BUILD -->|"populates"| VIEW
    NAV -->|"path prefix filter"| BUILD
    VIEW -->|"updateItemList()"| LMS
    WATCHDOG -->|"stall detected"| VIEW
    LMS -->|"item click"| MSGBOX
    MSGBOX -->|"confirm launch"| CTRL
    MSGBOX -->|"confirm delete"| CTRL
    LMS -->|"item click"| MACROS
    MSGBOX -->|"launch confirmed"| STATUS

    style LISTING fill:#1a3a5c,color:#fff
    style BUILD fill:#1a3a5c,color:#fff
```

### Décisions architecturales clés

| Décision | Justification |
|---|---|
| Un seul scan `$F`, navigation locale | grblHAL émet toute l'arborescence en une fois — aucune commande par répertoire n'existe |
| Liste maîtresse `RawFile` conservée en mémoire | Permet de parcourir instantanément les sous-répertoires sans aller-retours avec le contrôleur |
| Sentinelle `[FILE_LIST_END]` | La ligne `"ok"` de grblHAL est interceptée par le gestionnaire gcode qui synthétise ce marqueur; l'écran s'appuie sur la sentinelle, et non sur l'analyse de `"ok"` |
| Aucune action de renommage en position 3 | Le protocole `$F` n'a pas de commande de renommage; la position 3 de l'interrupteur répète *Exécuter* |
| Minuteur de surveillance (10 s) | Protège contre le cas où le contrôleur n'émettrait pas la sentinelle de fin de liste |

---

## 4. Structures de données principales

### 4.1 `RawFile`

```cpp
struct RawFile {
    std::string path;   // full absolute path, e.g. "/subdir/CUBE.gcode"
    std::string size;   // size in bytes as string (may be empty)
};
static std::vector<RawFile> all_files_;
```

La **liste plate maîtresse** — une entrée par fichier signalé par `$F`. Remplie une fois par scan. La navigation dans les répertoires ne sollicite jamais à nouveau le contrôleur; `build_current_view()` dérive l'arborescence visible à partir de ce vecteur.

### 4.2 `FileEntry`

```cpp
struct FileEntry {
    std::string name;   // display name (basename or directory component)
    std::string size;   // formatted size (empty for directories)
    enum class Type : uint8_t {
        File, Dir, Parent, Info, Error
    } type;
};
static std::vector<FileEntry> file_entries_;   // current directory view
```

La **liste d'affichage** du répertoire courant. Reconstruite par `build_current_view()` chaque fois que l'utilisateur entre ou sort d'un répertoire. Les lignes `Info` et `Error` sont marquées non sélectionnables par le gestionnaire d'interface.

### 4.3 `FileActionMode`

```cpp
enum class FileActionMode : uint8_t {
    Process_file   = 0,  // LV_SYMBOL_DRIVE  – $F=<path>
    Set_as_macro   = 1,  // ESP3D_SYMBOL_ROBOT – pendant-side macro tagging
    Delete_file    = 2,  // LV_SYMBOL_TRASH  – $FD=<path>
    Process_file_2 = 3   // LV_SYMBOL_DRIVE  – repeats Run (no rename on grblHAL)
};
```

Correspond directement à la position de l'interrupteur matériel à 4 positions. Sur le matériel tactile uniquement, les positions 0 à 2 sont émulées (la position 3 est supprimée).

---

## 5. Machines à états

### 5.1 Machine à états de liste des fichiers (`FileListState`)

```mermaid
stateDiagram-v2
    [*] --> Idle : module chargé

    Idle --> Collecting : start_sd_listing()\n$F envoyé au contrôleur
    Collecting --> Done : [FILE_LIST_END] reçu\nfinalize_listing()
    Collecting --> Error : [MSG:ERR:...] reçu\nou statut d'erreur du firmware
    Collecting --> Timeout : watchdog déclenché (blocage de 10 s)\naucune nouvelle entrée

    Done --> Collecting : l'utilisateur appuie sur Refresh\nstart_sd_listing() à nouveau
    Error --> Collecting : l'utilisateur appuie sur Refresh
    Timeout --> Collecting : l'utilisateur appuie sur Refresh

    Done --> [*] : écran détruit
    Error --> [*] : écran détruit
    Timeout --> [*] : écran détruit
```

| État | Signification |
|---|---|
| `Idle` | État initial, aucun scan encore démarré |
| `Collecting` | Réception des lignes `[FILE:...]` de `$F` ; `listing_active = true` |
| `Done` | Liste complète reçue ; `all_files_` est la source faisant foi |
| `Error` | Erreur de montage de la carte SD ou statut d'erreur du firmware reçu |
| `Timeout` | Watchdog déclenché ; aucune progression pendant 10 secondes consécutives |

### 5.2 Logique du minuteur watchdog

Le watchdog se déclenche toutes les **1 seconde** (`WATCHDOG_INTERVAL_MS = 1000`). Il compare `total_entries_processed` à `last_entry_count`. Si cette valeur ne change pas pendant `MAX_STALL_COUNT = 10` ticks consécutifs (10 secondes), la liste est abandonnée avec un état `Timeout`.

```mermaid
flowchart TD
    TICK["Watchdog tick\n(every 1 s)"]
    CHECK{"total_entries_processed\n== last_entry_count?"}
    INC["stall_count++"]
    RESET["stall_count = 0\nlast_entry_count = total"]
    LIMIT{"stall_count\n>= 10?"}
    ABORT["list_state = Timeout\nlisting_active = false\nshow error message\nshow buttons"]

    TICK --> CHECK
    CHECK -- Yes --> INC --> LIMIT
    CHECK -- No --> RESET
    LIMIT -- Yes --> ABORT
    LIMIT -- No --> TICK
```

---

## 6. Protocole SD grblHAL

### 6.1 Commandes

| Commande | Objectif |
|---|---|
| `$F` | Lister tous les fichiers de manière récursive, format plat, chemins absolus |
| `$F=<absolute-path>` | Exécuter (diffuser) un fichier |
| `$FD=<absolute-path>` | Supprimer un fichier |

> **Remarque :** Le renommage n'est pas pris en charge. La troisième position de l'interrupteur à 4 positions (index 3) répète donc l'action *Exécuter*.

### 6.2 Format de la réponse de liste

```
[FILE:/path/to/file.gcode|SIZE:315841]
[FILE:/another/file.nc|SIZE:1024]
[FILE:/deep/subdir/file.tap|SIZE:4096]
...
[FILE_LIST_END]
```

- Chaque ligne commence par `[FILE:` et contient le **chemin absolu complet** (aucune entrée `[DIR:]` distincte).
- Le segment `|SIZE:n` est facultatif mais généralement présent.
- La sentinelle `[FILE_LIST_END]` est **synthétisée par le gestionnaire gcode** (`esp3d_gcode_handler_service` pour la cible grblHAL) lorsqu'il voit le `"ok"` qui termine la commande `$F`. L'écran lui-même n'analyse jamais les lignes `"ok"` brutes.

### 6.3 Détection des erreurs

```
[MSG:ERR: Failed to mount device]
```

Détectée par `is_error_message()`. Provoque une transition immédiate vers l'état `Error`, en vidant à la fois `all_files_` et `file_entries_`.

### 6.4 Chaîne d'analyse

```mermaid
flowchart LR
    LINE["Ligne brute provenant du\ncallback firmware_file_entry"]
    EM{"is_end_marker()?"}
    ERR{"is_error_message()?"}
    FILE{"is_file_entry()?"}
    IGNORE["Ignorer la ligne"]

    LINE --> EM
    EM -- Oui --> FINALIZE["finalize_listing()"]
    EM -- Non --> ERR
    ERR -- Oui --> ERRHANDLER["État d'erreur\neffacer les listes\nafficher l'interface d'erreur"]
    ERR -- Non --> FILE
    FILE -- Oui --> EXTRACT["extract_entry_name()\nextract_entry_size()"]
    EXTRACT --> MEMCHECK{"tas libre\n>= 30 KB ?"}
    MEMCHECK -- Oui --> PUSH["all_files_.push_back(RawFile)\ntotal_entries_processed++"]
    MEMCHECK -- Non --> FINALIZE
    FILE -- Non --> IGNORE
```

---

## 7. Flux de la liste de fichiers

La séquence complète, de la création de l'écran jusqu'à l'obtention d'une liste de fichiers remplie :

```mermaid
sequenceDiagram
    participant UI as LVGL / UI Task
    participant Screen as filesScreen::create()
    participant Handler as GCodeHandlerService
    participant Values as ESP3DValues
    participant Parser as process_listing_line()
    participant Builder as build_current_view()
    participant ListUI as ListMenuScreen

    UI->>Screen: createScreen(files)
    Screen->>Screen: subscribe firmware_file_entry
    Screen->>Screen: subscribe firmware_status
    Screen->>ListUI: create with "Loading..." placeholder
    Screen->>Screen: lv_timer (500 ms delay)
    Screen->>Handler: sendGcode("$F")
    Screen->>Screen: start_watchdog_timer()
    Screen->>ListUI: hide action buttons
    Screen->>ListUI: create_loading_spinner()

    loop For each [FILE:...] line
        Handler->>Values: set firmware_file_entry = line
        Values->>Parser: onFileEntryUpdate(line)
        Parser->>Parser: extract path + size
        Parser->>Screen: all_files_.push_back(RawFile)
        Parser->>ListUI: update_scan_status() label
    end

    Handler->>Values: set firmware_file_entry = "[FILE_LIST_END]"
    Values->>Parser: onFileEntryUpdate("[FILE_LIST_END]")
    Parser->>Screen: finalize_listing()
    Screen->>Screen: stop_watchdog_timer()
    Screen->>Screen: destroy_loading_spinner()
    Screen->>Builder: build_current_view()
    Builder->>Screen: populates file_entries_
    Screen->>ListUI: updateItemList(file_entries_)
    Screen->>ListUI: show action buttons
```

### Persistance de la liste principale

`all_files_` n'est **pas vidé lors de la destruction de l'écran ou des transitions de messageBox**. Cela signifie :
- Le retour d'une boîte de dialogue de confirmation réaffiche immédiatement la liste existante sans nouveau scan.
- `all_files_` n'est vidé explicitement que par `start_sd_listing()` (nouveau scan) ou en cas d'erreur SD.

---

## 8. Navigation locale dans les répertoires

### 8.1 Modèle

```mermaid
graph TD
    ROOT["/ (racine)\nall_files_ filtré aux enfants directs"]
    D1["/subdir\nfichiers + sous-répertoires supplémentaires"]
    D2["/subdir/deep\nfichiers uniquement"]

    ROOT -->|"l'utilisateur sélectionne l'entrée de répertoire 'subdir'"| D1
    D1 -->|"l'utilisateur sélectionne l'entrée de répertoire 'deep'"| D2
    D2 -->|"l'utilisateur sélectionne le parent '..'"| D1
    D1 -->|"l'utilisateur sélectionne le parent '..'"| ROOT
```

Il n'y a **aucune requête vers la carte** pendant la navigation. Chaque changement de dossier reconstruit `file_entries_` à partir de `all_files_` au moyen de `build_current_view()`.

### 8.2 `build_current_view()` Logic

```mermaid
flowchart TD
    START["build_current_view()\ncurrent_path = e.g. '/subdir'"]
    PREFIX["prefix = current_path + '/'"]
    LOOP["For each RawFile in all_files_"]
    MATCH{"rf.path starts\nwith prefix?"}
    REL["rel = rf.path.substr(prefix.size())"]
    SLASH{"rel contains '/'?"}
    ADDFILE["file_entries_.emplace_back(rel, rf.size, File)"]
    ADDDIR["dir = rel.substr(0, slash)\nif not in subdirs: subdirs.push_back(dir)"]
    PREPEND["For each dir in subdirs:\nfile_entries_.emplace_back(dir, Dir)"]

    START --> PREFIX --> LOOP --> MATCH
    MATCH -- No --> LOOP
    MATCH -- Yes --> REL --> SLASH
    SLASH -- No --> ADDFILE --> LOOP
    SLASH -- Yes --> ADDDIR --> LOOP
    LOOP -->|"done"| PREPEND
```

### 8.3 Utilitaires de chemin

| Fonction | Entrée | Sortie |
|---|---|---|
| `get_parent_path(path)` | `/subdir/deep` | `/subdir` |
| `get_parent_path(path)` | `/subdir` | `/` |
| `get_parent_path(path)` | `/` | `/` (sans effet) |
| `append_to_path(name)` | `/` + `"subdir"` | `/subdir` |
| `append_to_path(name)` | `/subdir` + `"deep"` | `/subdir/deep` |

### 8.4 Ordre de tri (`compareFileEntries`)

```
1. Parent (..) entry — always first
2. Error / Info placeholder rows — second
3. Files (alphabetical, case-insensitive)
4. Directories (alphabetical, case-insensitive)
```

---

## 9. Modes d'action sur les fichiers

L'interrupteur matériel à 4 positions (ou l'émulation tactile à 3 positions) détermine ce qui se passe lorsque l'utilisateur sélectionne un fichier :

```mermaid
stateDiagram-v2
    [*] --> Process_file : écran créé\n(lit la position initiale de l'interrupteur)

    Process_file --> Set_as_macro : interrupteur → pos 1
    Set_as_macro --> Delete_file : interrupteur → pos 2
    Delete_file --> Process_file_2 : interrupteur → pos 3

    Process_file_2 --> Delete_file : interrupteur → pos 2
    Delete_file --> Set_as_macro : interrupteur → pos 1
    Set_as_macro --> Process_file : interrupteur → pos 0
    Process_file --> Process_file_2 : interrupteur → pos 3

    note right of Set_as_macro : isDirty()? saveToFile()\nà la sortie du mode
    note right of Process_file_2 : Identique à Process_file\n(aucun renommage sur grblHAL)
```

### Détail des actions

| Position de l'interrupteur | Icône | Action lors de la sélection du fichier |
|---|---|---|
| 0 — `Process_file` | `LV_SYMBOL_DRIVE` | Afficher la confirmation → `$F=<path>` → transition vers `statusScreen` |
| 1 — `Set_as_macro` | `ESP3D_SYMBOL_ROBOT` (ou `LV_SYMBOL_FILE` si les macros sont désactivées) | Afficher les informations du fichier / activer ou désactiver le tag macro via `macroManager` |
| 2 — `Delete_file` | `LV_SYMBOL_TRASH` | Afficher la confirmation → `$FD=<path>` → mettre à jour `all_files_` en local |
| 3 — `Process_file_2` | `LV_SYMBOL_DRIVE` | Identique à la position 0 (grblHAL ne gère pas le renommage) |

#### Sélection d'un dossier (quel que soit le mode)

- **Entrée de dossier** : descendre dans le dossier (en local, aucune requête réseau).
- **Entrée parente `..`** : remonter au dossier parent (en local).
- **Ligne Erreur / Info** : ignorée (non sélectionnable).
- **Dossier en mode Suppression** : rejeté avec `ESP3D_ERROR_BEEP` — seuls les fichiers peuvent être supprimés.

#### Affichage du pied de page

La barre de pied de page affiche toujours l'icône du mode d'action actuel et un libellé traduit. Sur le matériel tactile, la zone gauche du pied de page sert aussi de bouton de cycle de modes (3 états : Exécution → Macro → Suppression).

---

## 10. Interactions entre les composants

### 10.1 Diagramme d'interaction

```mermaid
graph TD
    subgraph "grblhal_module_files"
        FS["filesScreen\n(files_screen.cpp)"]
    end

    subgraph "cnc_shared"
        MM["macroManager\n(macro_manager.cpp)"]
        SS["statusScreen\n(status_screen.cpp)"]
        MS["mainScreen\n(main_screen.cpp)"]
    end

    subgraph "common_screens"
        LMS["ListMenuScreen"]
        MBS["messageBoxScreen\n(confirm / info / error)"]
    end

    subgraph "CNC Firmware Integration"
        GCH["GCodeHandlerService\n(grblHAL target)"]
        XValues["ESP3DValues\nfirmware_file_entry\nfirmware_status"]
    end

    subgraph "Core Platform"
        UIM["UIManager\n(screen registration)"]
        Settings["ESP3DSettings\nesp3d_macros_enabled"]
    end

    FS -->|"sendGcode($F, $F=, $FD=)"| GCH
    GCH -->|"firmware_file_entry updates"| XValues
    XValues -->|"onFileEntryUpdate callback"| FS
    XValues -->|"on_firmware_status_update callback"| FS
    FS -->|"create / updateItemList"| LMS
    FS -->|"show_confirmation\nshow_information\nshow_error"| MBS
    FS -->|"isMacro / toggleMacro\nisDirty / saveToFile"| MM
    FS -->|"setInitialState (JobStatus)"| SS
    FS -->|"transition back to"| MS
    FS -->|"registerScreen\ngetComponent"| UIM
    FS -->|"readByte macros_enabled"| Settings

    style FS fill:#2a4a7f,color:#fff
```

### 10.2 Événements du cycle de vie de l'écran

| Événement | Gestionnaire | Effet |
|---|---|---|
| Écran créé | `create()` → `onScreenCreated()` | S'abonne aux valeurs ; décide s'il faut scanner ou réutiliser la liste |
| LVGL `LV_EVENT_DELETE` | `onScreenDestroy()` | Se désenregistre de UIManager ; détruit l'instance C++ |
| `prepareForDestruction()` | Appelée avant toute transition | Arrête le watchdog ; se désabonne ; masque le spinner ; enregistre les macros si elles sont modifiées |
| `redirect_target_` défini | Début de `create()` | Redirection différée via `lv_timer` ; évite la construction complète de l'écran |

### 10.3 Écrans de destination

| Action de l'utilisateur | Écran de destination |
|---|---|
| Confirmation du lancement d'un travail | `statusScreen` (mode JobStatus / Control) |
| Bouton retour | `mainScreen` |
| Fermeture de la boîte de dialogue de confirmation / annulation | Retour à `filesScreen` (recréé, réutilise `all_files_`) |

---

## 11. Référence des fonctions principales

### 11.1 `process_listing_line(const char *line) → bool`

Analyse une seule ligne émise par le gestionnaire gcode grblHAL. Retourne `true` pour continuer, `false` lorsque le listage est terminé ou interrompu.

```
Input variants
  [FILE:/path/name.ext|SIZE:n]  → add RawFile to all_files_
  [FILE_LIST_END]               → finalize_listing()
  [MSG:ERR: ...]                → error state, clear lists
  anything else                 → ignored
```

Garde mémoire : si le tas interne libre descend sous `MIN_FREE_HEAP_BYTES` (30 Ko), `finalize_listing()` est appelé immédiatement pour arrêter la collecte et afficher ce qui a été recueilli jusqu'ici.

### 11.2 `build_current_view()`

Reconstruit `file_entries_` à partir de `all_files_` pour le répertoire courant (`current_path`). Les fichiers enfants directs deviennent des entrées `File` ; les chemins plus profonds contribuent à au plus une entrée `Dir` pour leur composant de sous-répertoire direct.

Appelée par : `display_file_list()`, qui est elle-même appelée par `finalize_listing()` et par chaque action de navigation locale.

### 11.3 `display_file_list()`

Point d'entrée unique et faisant autorité pour remplir le widget de liste. Séquence :

1. Appelle `build_current_view()`.
2. Met à jour le titre de la liste avec `current_path`.
3. Si `file_entries_` est vide → affiche le message d'information `no_files`.
4. Trie avec `compareFileEntries()`.
5. Ajoute une entrée `Parent` au début si `current_path != "/"`.
6. Appelle `ListMenuScreen::updateItemList()`.
7. Restaure le focus sur `pending_job_selection_index` s'il est défini (retour d'une annulation).

### 11.4 `compareFileEntries(a, b) → bool`

Ordre faible strict pour `std::sort`. Priorité : Parent → Erreur/Info → Fichier (alphabétique) → Répertoire (alphabétique). Insensible à la casse via `strcasecmp`.

### 11.5 `RawFile` (struct)

Stockage interne de chaque fichier renvoyé par `$F`. Champs : `path` (chemin absolu complet), `size` (nombre d'octets sous forme de chaîne). Stocké dans `all_files_` (statique, persiste entre les visites de l'écran).

### 11.6 `finalize_listing()`

Terminaison commune au chemin de fin de liste normal et au chemin d'arrêt pour mémoire faible / blocage :

1. `stop_watchdog_timer()`
2. `list_state = Done`, `listing_active = false`
3. `destroy_loading_spinner()`
4. `display_file_list()`
5. Affiche les boutons d'action

### 11.7 `setRedirectTarget(ESP3DScreenType target)`

Définit une redirection unique. Lorsque `create()` est appelée ensuite (par exemple après la fermeture d'une messageBox), elle navigue immédiatement vers `target` via un minuteur LVGL à délai nul au lieu de reconstruire l'écran des fichiers. Utilisée après un lancement de travail réussi pour passer à `statusScreen`.

---

## 12. Stratégie de sécurité mémoire

Le tas de l'ESP32 est très contraint (voir [docs/guides/esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)). Le module applique plusieurs patrons défensifs :

### 12.1 Garde du tas libre minimum

```cpp
static const uint32_t MIN_FREE_HEAP_BYTES = 30000; // 30 KB
```

Vérifiée dans `process_listing_line()` avant chaque `push_back`. Si le seuil est dépassé, `finalize_listing()` est appelé immédiatement — l'utilisateur obtient les fichiers déjà collectés.

### 12.2 Confinement de `std::bad_alloc`

Toute mutation de `std::vector` effectuée dans un contexte de callback LVGL est encapsulée dans `try/catch(const std::exception&)`. Un `std::bad_alloc` non attrapé dans un contexte LVGL appelle `std::terminate` et redémarre la carte. En cas d'attrapage, la fonction journalise l'erreur et retourne avec la structure partiellement construite, sans jamais propager l'exception.

### 12.3 Préservation de `file_entries_` entre les boîtes de dialogue

`prepareForDestruction()` ne **vide volontairement pas** `file_entries_` ni `all_files_`. Cela préserve la vue de répertoire de l'utilisateur à travers les allers-retours de boîtes de dialogue de confirmation (confirmation de lancement, confirmation de suppression, annulation). Les listes ne sont vidées que par :

- `start_sd_listing()` — rafraîchissement explicite
- `on_firmware_status_update()` — erreur de carte SD
- `process_listing_line()` — ligne d'erreur de montage

### 12.4 `new (std::nothrow)` pour l'instance d'écran

```cpp
files_screen_obj_instance = new (std::nothrow) ListMenuScreen(...);
```

Empêche un `std::bad_alloc` levé de s'échapper. Le pointeur nul est vérifié immédiatement ; en cas d'échec, la fonction retourne sans afficher l'écran.

---

## 13. Dépendances

### 13.1 Dépendances de compilation

| Dépendance | Module | Rôle |
|---|---|---|
| `ListMenuScreen` | [common_screens.md](common_screens.md) | Widget de base pour la liste de fichiers défilante |
| `messageBoxScreen` | [common_screens.md](common_screens.md) | Boîtes de dialogue de confirmation et d'erreur |
| `macroManager` | [cnc_shared.md](cnc_shared.md) | Marquage et persistance des macros côté boîtier de commande |
| `statusScreen` | [cnc_shared.md](cnc_shared.md) | Écran de destination après le lancement d'un travail |
| `mainScreen` | [cnc_shared.md](cnc_shared.md) | Écran de destination du retour en arrière |
| `ESP3DGCodeHandlerService` | [cnc_grblhal.md](cnc_grblhal.md) | Envoie les commandes `$F`, `$F=`, `$FD=` |
| `ESP3DValues` | [values.md](values.md) | Fournit les callbacks `firmware_file_entry` et `firmware_status` |
| `ESP3DSettings` | [esp3d_core.md](esp3d_core.md) | Lit le réglage `esp3d_macros_enabled` |
| `ESP3DTranslationService` | [translations.md](translations.md) | Chaînes d'interface localisées |
| `UIManager` | [ui_core.md](ui_core.md) | Enregistrement des écrans et recherche de composants |
| `VirtualButtonsComponent` | [ui_components.md](ui_components.md) | Boutons d'action et lecture de la position de l'interrupteur |
| `esp3d_resources` | [ui_core.md](ui_core.md) | Descripteurs d'images (`ok_b`, `refresh_b`, `back_b`, etc.) |

### 13.2 Abonnements aux valeurs à l'exécution

| `ESP3DValuesIndex` | Direction | Objectif |
|---|---|---|
| `firmware_file_entry` | Abonnement | Reçoit chaque ligne `[FILE:...]` analysée et la sentinelle `[FILE_LIST_END]` |
| `firmware_status` | Abonnement | Détecte les statuts préfixés par `"error:"` pour interrompre le listage en cas d'échec SD |

Les deux abonnements sont établis dans `create()` et supprimés dans `prepareForDestruction()`. `start_sd_listing()` se désabonne et se réabonne de manière défensive à `firmware_file_entry` pour empêcher un double abonnement entre les cycles de rafraîchissement.

### 13.3 Écrans frères de grblHAL

| Écran | Module | Relation |
|---|---|---|
| Routeur d'écrans | [grblhal_module_screen_router.md](grblhal_module_screen_router.md) | Délègue à `createScreen(ESP3DScreenType::files)` |
| État de la connexion | [grblhal_module_connection_status.md](grblhal_module_connection_status.md) | Indépendant ; affiché sur les écrans principal et d'état |
| Changement d'outil | [grblhal_module_change_tool.md](grblhal_module_change_tool.md) | Lancé lorsque le contrôleur signale une demande de changement d'outil |
| Sonde | [grblhal_module_probe.md](grblhal_module_probe.md) | Flux de sondage indépendant |

Pour les implémentations équivalentes de l'écran de fichiers dans d'autres cibles firmware, voir [fluidnc_module_files.md](fluidnc_module_files.md) (pilote par événements, analyse par répertoire) et [grbl_module_files.md](grbl_module_files.md) (tâche d'analyse en arrière-plan avec `dirent`).

---

## a14 Modifications

- **Comparateur de tri corrigé.** `std::sort` exige un ordre partiel strict (`compare(x, x)` doit être faux). L'ancien `return true` anticipé pour les entrées Parent / Error / Info le rompait lorsque deux entrées de ce type étaient comparées (comportement indéfini, plantage possible). Les entrées sont désormais triées d'abord par rang : Parent, puis Error / Info, puis les fichiers, puis les répertoires ; Parent / Error / Info sont équivalentes entre elles.
- **Erreur pendant un listage.** Un statut d'erreur firmware pendant un listage (préfixe testé sans tenir compte de la casse : les gestionnaires publient `ERROR:<code>` ou `Error:…`) affiche le message traduit `no_sd_card` : une erreur ici signifie que la carte est absente ou illisible (par exemple FluidNC 4.x `sdmmc_card_init failed`, 3.x `Failed to mount device`). `last_error_status` n'est pas lu à ce moment-là, car le gestionnaire publie `firmware_status` avant et il contient encore l'erreur précédente ; le texte brut du firmware reste dans les journaux et dans l'historique des messages.
- Les lignes de listage arrivent via `firmware_file_entry`, une valeur de flux qui n'est jamais fusionnée ni ignorée, définie avec `set_value_wait()` par le gestionnaire, de sorte qu'une rafale de lignes à 115200 bauds n'est plus tronquée (voir [values.md](values.md)).
