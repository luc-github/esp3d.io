---
title: "Système de macros"
---

# Système de macros

## Introduction

Le **système de macros** permet à l'opérateur du boîtier de commande d'enregistrer des fichiers GCode utilisés fréquemment sous forme de raccourcis à un seul appui appelés *macros*. Dès qu'un fichier est marqué comme macro, il apparaît dans l'écran Macros dédié, où il peut être exécuté, renommé, réordonné ou supprimé sans parcourir toute l'arborescence des fichiers à chaque fois.

Le module est réparti en deux couches qui coopèrent :

| Couche | Emplacement | Responsabilité |
|---|---|---|
| espace de noms `macroManager` | `main/display/cnc/screens/macro_manager.h/.cpp` | Gestion de la liste en mémoire + persistance INI |
| espace de noms `macrosScreen` | `main/display/cnc/screens/macros_screen.cpp` | Interface utilisateur LVGL construite sur `ListMenuScreen` |

Les deux couches sont partagées entre les trois cibles de firmware CNC prises en charge (FluidNC, grbl, grblHAL).

---

## Aperçu de l'architecture

```mermaid
graph TD
    subgraph UI["Couche UI (LVGL / Core 1)"]
        FS["filesScreen\n(les 3 cibles de firmware)"]
        MS["macrosScreen\n(macros_screen.cpp)"]
    end

    subgraph DataLayer["Couche de données"]
        MM["espace de noms macroManager\n(macro_manager.cpp)"]
        ME["MacroEntry\n{ full_path, description }"]
        VEC["static vector&lt;MacroEntry&gt;"]
    end

    subgraph Storage["Stockage (LittleFS)"]
        INI["/fs/macros.ini"]
    end

    subgraph Execution["Exécution CNC"]
        GH["esp3dGcodeHandler\n.runMacroFile()"]
    end

    FS -- "toggleMacro(path)" --> MM
    MS -- "requêtes CRUD" --> MM
    MM -- "possède" --> VEC
    VEC -- "type d'élément" --> ME
    MM -- "loadFromFile / saveToFile" --> INI
    MS -- "onConfirmMacroRun" --> GH
```

---

## Descriptions des composants

### `MacroEntry` (structure de données)

Defined in `macro_manager.h`.

```cpp
struct MacroEntry {
    std::string full_path;    // e.g. "/jobs/start.gcode"
    std::string description;  // optional human-readable label
};
```

`full_path` est l'identifiant canonique ; `description` est ce que l'interface affiche (repli sur le nom du fichier lorsqu'elle est vide).

---

### Espace de noms `macroManager`

Sans état du point de vue de l'appelant : tout l'état réside dans des variables statiques au module à l'intérieur de `macro_manager.cpp`.

#### Catégories d'API

**Fonctions de consultation** — en lecture seule, appelables à tout moment :

| Fonction | Retourne | Description |
|---|---|---|
| `isMacro(path)` | `bool` | Vrai si le chemin est présent dans la liste |
| `getMacroCount()` | `size_t` | Nombre de macros enregistrées |
| `getMacroAt(index)` | `const MacroEntry*` | Entrée à l'`index`, ou `nullptr` |
| `getMacroList()` | `const vector<MacroEntry>&` | Référence à la liste complète |

**Fonctions de modification** — positionnent le drapeau « modifié » chaque fois qu'elles changent la liste :

| Fonction | Retourne | Description |
|---|---|---|
| `addMacro(path, desc)` | `bool` | Ajoute à la fin ; false si déjà présente ou si la liste est pleine |
| `removeMacro(path)` | `bool` | Supprime par chemin ; false si introuvable |
| `updateDescription(path, desc)` | `bool` | Modifie la description sur place |
| `moveMacro(from, to)` | `bool` | Réordonne par indices |
| `toggleMacro(path)` | `bool` | Ajoute si absente, supprime si présente ; retourne le nouvel état de la macro |
| `clearAllMacros()` | `void` | Vide la liste |

**Fonctions de persistance :**

| Fonction | Retourne | Description |
|---|---|---|
| `loadFromFile()` | `bool` | Analyse `/fs/macros.ini` au démarrage ; retourne true lorsque le fichier est absent |
| `saveToFile()` | `bool` | Écrit l'INI ; aucune action si la liste n'est pas modifiée |
| `isDirty()` | `bool` | Vrai si la liste en mémoire diffère de la dernière sauvegarde |
| `markClean()` | `void` | Efface le drapeau « modifié » (utilisé après une suppression externe du fichier) |

#### Limite de capacité

La liste est plafonnée à `ESP3D_MAX_MACROS` entrées. Toute tentative d'ajout au-delà de cette limite retourne `false` et journalise une erreur. La même limite est appliquée lors de l'analyse dans `loadFromFile()`.

---

### Espace de noms `macrosScreen`

Met en œuvre l'écran Macros en utilisant `ListMenuScreen` comme base — barre de titre + liste d'éléments défilante + ligne de boutons virtuels.

Consultez [screen_base_infrastructure.md](screen_base_infrastructure.md) pour la hiérarchie générale des classes d'écran et [UI_Framework_&_Screens.md](UI_Framework_and_Screens.md) pour la présentation complète du module UI.

#### Disposition de l'écran

```
┌─────────────────────────────┐
│          MACROS             │  ← title bar
├─────────────────────────────┤
│ 🤖  start.gcode            │
│ 🤖  Home all axes           │  ← scrollable macro list
│ 🤖  Tool change             │
│        ...                  │
├─────────────────────────────┤
│ ▶ Run          (mode badge) │  ← footer / mode indicator
├──────┬──────┬───────────────┤
│  OK  │ CLR  │     BACK      │  ← virtual buttons
└──────┴──────┴───────────────┘
```

#### Modes d'action

La commande à sélecteur (sélecteur rotatif matériel ou zone tactile en pied d'écran sur les cartes tactiles uniquement) fait parcourir à l'écran quatre modes d'action. Le mode actuel est affiché en pied d'écran.

| État | Icône | Mode | Comportement à l'appui sur un élément |
|---|---|---|---|
| 0 | `LV_SYMBOL_DRIVE` | **Exécuter** | Confirme, puis appelle `esp3dGcodeHandler.runMacroFile()` |
| 1 | `LV_SYMBOL_EDIT` | **Modifier la description** | Ouvre l'éditeur de texte `inputScreen` |
| 2 | `LV_SYMBOL_LOOP` | **Réordonner** | Le premier appui sélectionne l'élément ; l'encodeur le déplace vers le haut/bas ; le second appui confirme |
| 3 | `LV_SYMBOL_TRASH` | **Supprimer** | Confirme, puis appelle `macroManager::removeMacro()` |

> **Remarque :** Le bouton **CLR** (bouton 1) n'est visible qu'en mode **Supprimer**. Il déclenche une boîte de dialogue de confirmation « effacer toutes les macros ».

#### Boutons virtuels

| Bouton | Libellé | Action |
|---|---|---|
| 0 | OK / Sélectionner | Active l'élément surligné dans le mode actuel |
| 1 | CLR | Effacer toutes les macros (visible uniquement en mode Supprimer) |
| 2 | BACK | Enregistre la liste modifiée, puis revient à l'écran principal |

#### Type d'entrée d'affichage interne

L'écran encapsule chaque macro dans un `MacroDisplayEntry` qui porte les métadonnées de rendu :

```cpp
struct MacroDisplayEntry {
    std::string display_name;  // description if set, else filename
    std::string full_path;     // forwarded to macroManager / gcode handler
    size_t      macro_index;   // index inside macroManager list
    enum class Type : uint8_t { Macro, Info, Error } type;
};
```

Les lignes `Info` et `Error` (par ex. l'espace réservé « Aucune macro ») sont marquées non sélectionnables via `ui_manager.tagListNodeNonSelectable()`.

---

## Flux de données

### 1 — Enregistrer une macro depuis le navigateur de fichiers

```mermaid
sequenceDiagram
    participant User
    participant filesScreen
    participant macroManager

    User->>filesScreen: Menu contextuel sur un fichier GCode
    filesScreen->>filesScreen: Construire full_path à partir de current_path + filename
    filesScreen->>macroManager: toggleMacro(full_path)
    macroManager-->>filesScreen: is_now_macro (bool)
    Note over macroManager: is_dirty_ mis à true
    filesScreen->>filesScreen: Rafraîchir les éléments visibles
```

`toggleMacro()` est appelé de manière identique depuis les fichiers d'écran des trois cibles de firmware CNC — voir [fluidnc_module_files.md](fluidnc_module_files.md), [grbl_module_files.md](grbl_module_files.md) et [grblhal_module_files.md](grblhal_module_files.md). La liste est écrite sur le disque la prochaine fois que `saveToFile()` est déclenché — lorsque l'écran Macros est quitté ou après un changement structurel à l'intérieur de cet écran.

---

### 2 — Exécution d'une macro

```mermaid
sequenceDiagram
    participant User
    participant macrosScreen
    participant messageBoxScreen
    participant GCodeHandler

    User->>macrosScreen: Press OK (mode = Run)
    macrosScreen->>messageBoxScreen: show_confirmation(path)
    User->>messageBoxScreen: Yes
    messageBoxScreen->>macrosScreen: onConfirmMacroRun()
    macrosScreen->>GCodeHandler: runMacroFile(full_path)
    alt Success
        GCodeHandler-->>macrosScreen: true
        macrosScreen->>macrosScreen: setRedirectTarget(status)
        Note over macrosScreen: Next create() call redirects to statusScreen
    else Failure
        GCodeHandler-->>macrosScreen: false
        macrosScreen->>messageBoxScreen: show_error(...)
    end
```

Le mécanisme de redirection (`setRedirectTarget`) est utilisé car les transitions d'écran doivent toujours se produire depuis un rappel de minuterie, jamais depuis l'intérieur d'un gestionnaire d'événements. Lorsque `messageBoxScreen` appelle `macrosScreen::create()` après que l'utilisateur l'a fermée, cette fonction détecte la redirection et planifie une minuterie à usage unique pour créer `statusScreen` à la place. Consultez [modal_dialog_screens.md](modal_dialog_screens.md) pour la présentation complète du motif modal.

---

### 3 — Cycle de vie de la persistance

```mermaid
sequenceDiagram
    participant Boot
    participant macroManager
    participant ESP3DConfigFile
    participant LittleFS
    participant macrosScreen
    participant filesScreen

    Boot->>macroManager: loadFromFile()
    macroManager->>LittleFS: vérifier l'existence de /fs/macros.ini
    LittleFS-->>macroManager: existe
    macroManager->>ESP3DConfigFile: processFile(processMacroEntry cb)
    ESP3DConfigFile-->>macroManager: triplets section / clé / valeur
    Note over macroManager: is_dirty_ = false

    filesScreen->>macroManager: toggleMacro(path)
    Note over macroManager: is_dirty_ = true

    macrosScreen->>macroManager: saveToFile()
    macroManager->>LittleFS: fopen /fs/macros.ini "w" + fwrite sections
    Note over macroManager: is_dirty_ = false
```

---

### 4 — Flux de réordonnancement

```mermaid
stateDiagram-v2
    [*] --> Idle : Screen created
    Idle --> Selecting : Switch → Reorder mode
    Selecting --> Moving : Press OK on target item\n(reorder_mode_active = true)
    Moving --> Moving : Rotate encoder\nmoveMacro(cur, cur±1)
    Moving --> Selecting : Press OK again\n(confirm final position)
    Moving --> Idle : Switch changes mode\n(auto-exit + save if dirty)
    Selecting --> Idle : Switch changes mode
    Idle --> [*] : BACK pressed (save if dirty)
```

En mode réordonnancement, le rappel d'interception de l'encodeur (`encoderInterceptCallback`) a la priorité sur la navigation dans la liste. L'icône de l'élément sélectionné passe du symbole robot à `LV_SYMBOL_LOOP` afin de donner à l'opérateur un retour visuel indiquant qu'un élément est en cours de déplacement.

---

## Format du fichier INI

Le fichier de persistance est stocké à `/fs/macros.ini` sur la partition LittleFS (monmée sur `/fs`).

```ini
[macro_0]
path=/jobs/init.gcode
desc=

[macro_1]
path=/macros/home_all.nc
desc=Home all axes

[macro_2]
path=/jobs/tool_change.nc
desc=Tool change sequence
```

Les sections sont nommées `macro_<index>`. La clé `desc` peut être vide. L'analyse est assurée par `ESP3DConfigFile` (voir [config_file.md](config_file.md)) grâce au rappel statique `processMacroEntry`, qui accumule les champs `path` et `desc` par section et ajoute une entrée `MacroEntry` au vecteur en mémoire chaque fois qu'une nouvelle frontière de section est rencontrée.

---

## Considérations sur la sécurité mémoire

Fonctionner sur le tas limité de l'ESP32 exige une programmation défensive explicite dans l'ensemble de ce module.

| Risque | Atténuation |
|---|---|
| `std::vector::emplace_back` lève `std::bad_alloc` | Tous les appels à `emplace_back` sont encapsulés dans `try/catch` ; les listes partielles sont conservées plutôt que de provoquer un plantage |
| Échec d'allocation de `new ListMenuScreen` | Alloué avec `std::nothrow` ; un contrôle de validité protège tout usage ultérieur |
| La liste croît sans limite | Plafond dur à `ESP3D_MAX_MACROS` ; appliqué à la fois dans `addMacro()` et `loadFromFile()` |
| Suppression d'un objet LVGL dans un rappel d'événement | L'écran suit le motif de destruction par minuterie — les objets ne sont supprimés que via `cleanup_timer_cb` / `transition_timer_cb`, jamais directement dans les gestionnaires d'événements |
| `std::string` dans `saveToFile()` | Les en-têtes de section utilisent `snprintf` dans un tampon `char[32]` fixe ; les lignes path/desc sont des `std::string`, mais la boucle d'écriture s'interrompt immédiatement en cas d'échec de `fwrite` |

Consultez [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) pour des conseils généraux de gestion du tas applicables à ce module.

---

## Points d'intégration

> a14: `macros_screen` s'enregistre auprès de `ui_manager.registerScreen(macros, screen, prepareForDestruction)`, de sorte qu'une surcouche globale (alerte critique) peut le détruire ; voir [ui_core.md](ui_core.md).

| Module | Comment il se connecte |
|---|---|
| **filesScreen** (FluidNC / grbl / grblHAL) | Appelle `macroManager::toggleMacro()` depuis le menu contextuel des fichiers pour ajouter/supprimer des signets de macros ; voir [fluidnc_module_files.md](fluidnc_module_files.md), [grbl_module_files.md](grbl_module_files.md), [grblhal_module_files.md](grblhal_module_files.md) |
| **ListMenuScreen / infrastructure d'écran** | `macrosScreen` est composé au-dessus de `ListMenuScreen` ; voir [screen_base_infrastructure.md](screen_base_infrastructure.md) |
| **inputScreen** | Lancé par `macrosScreen` lors de la modification d'une description en mode Édition ; voir [modal_dialog_screens.md](modal_dialog_screens.md) |
| **messageBoxScreen** | Utilisé pour les boîtes de dialogue de confirmation d'exécution / de suppression / de tout effacer et pour le rapport d'erreurs ; voir [modal_dialog_screens.md](modal_dialog_screens.md) |
| **statusScreen** | `macrosScreen` redirige ici après un lancement de macro réussi ; voir [status_screen.md](status_screen.md) |
| **ESP3DConfigFile** | Pilote l'analyse INI dans `loadFromFile()` via le rappel `processMacroEntry` ; voir [config_file.md](config_file.md) |
| **globalFs** | `fopen` / `fwrite` / `close` bruts pour `saveToFile()` ; `exists()` / `remove()` pour le chemin « tout effacer » ; voir [filesystem.md](filesystem.md) |
| **esp3dGcodeHandler** | Rappel spécifique à la cible qui achemine le fichier de macro vers le firmware CNC ; voir [gcode_host.md](gcode_host.md) |
| **ESP3DTranslationService** | Toutes les chaînes visibles par l'utilisateur (libellés de mode, confirmations, erreurs) sont récupérées via `esp3dTranslationService.translate()` ; voir [translations.md](translations.md) |

## Notes sur le multithreading LVGL

Le système de macros s'exécute entièrement sur le **cœur 1** au sein de la tâche LVGL. Tous les appels aux fonctions de `macroManager` proviennent de gestionnaires d'événements de l'interface et sont donc mono-thread ; aucun mutex n'est nécessaire pour le vecteur `macro_list_`.

`loadFromFile()` est appelé une seule fois lors du démarrage du système, avant que la tâche LVGL ne prenne le relais, il est donc sans risque à ce moment-là.

`saveToFile()` est toujours déclenché depuis des callbacks LVGL (relâchement d'un bouton, changement de mode) — toujours sur le cœur 1.

Consultez [UI_Framework_&_Screens.md](UI_Framework_and_Screens.md) pour le modèle de multithreading LVGL plus général et la séparation entre le cœur 0 et le cœur 1.


## Documents de conception (dépôt)

- [macros_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/macros_screen.md)
