---
title: "Écrans du cycle de vie du système"
---

# Écrans du cycle de vie du système

## Introduction

Le module des **écrans du cycle de vie du système** regroupe les deux écrans qui encadrent la vie opérationnelle du firmware : l'**écran de démarrage** affiché immédiatement au premier amorçage, et l'**écran de mise à jour** affiché chaque fois qu'une mise à jour du firmware, des ressources ou de la configuration est appliquée depuis la carte SD. Ces deux écrans se situent en dehors de l'arborescence de navigation normale du flux de travail CNC — ils sont atteints inconditionnellement par la séquence d'amorçage et quittés uniquement une fois leur mission unique accomplie (transition vers l'écran principal, ou redémarrage).

**Fichiers source :**
- `main/display/screens/splash_screen.cpp`
- `main/display/screens/update_screen.cpp`

---

## Rôle dans la séquence d'amorçage globale

Les deux écrans occupent des phases distinctes et sans chevauchement du cycle de vie de l'appareil :

```mermaid
sequenceDiagram
    participant Boot as ESP3DX::begin()
    participant Update as ESP3DUpdateService
    participant UI as tft_ui_task (Core 1)
    participant Splash as splashScreen
    participant UpdateScr as updateScreen
    participant Main as main_screen / status_screen

    Boot->>Update: detect() - recherche des fichiers fw/config/resources sur la carte SD
    alt Mise à jour en attente trouvée
        Boot->>UI: createScreen(ESP3DScreenType::update)
        UI->>UpdateScr: updateScreen::create()
        Boot->>Update: executeXxxUpdate(updateCallbackWithDisplay)
        Update-->>UpdateScr: updateCallbackWithDisplay(percent, status)
        UpdateScr-->>UI: esp3dXValues.set_value(update_progress / update_status)
        UpdateScr-->>UI: onUpdateValueChange() - actualiser la barre de progression
        alt Succès
            UpdateScr->>UI: showSuccess() - notifyUpdateCompletionRendered()
            Boot->>Boot: waitUpdateCompletionRendered() - esp_restart()
        else Échec
            UpdateScr->>UI: showError() - révéler le bouton OK
            UI-->>Boot: l'utilisateur appuie sur OK - esp_restart()
        end
    else Aucune mise à jour
        Boot->>UI: createScreen(ESP3DScreenType::splash)
        UI->>Splash: splashScreen::create()
        Splash->>Splash: charger les macros, démarrer le minuteur de 1500 ms
        Splash->>Main: createScreen(ESP3DScreenType::main)
    end
```

---

## Architecture du module

```mermaid
graph TD
    subgraph system_lifecycle_screens["system_lifecycle_screens (this module)"]
        SS[splashScreen\nsplash_screen.cpp]
        US[updateScreen\nupdate_screen.cpp]
    end

    subgraph ui_core["UI Core (see ui_core.md)"]
        XUI[ESP3DXUi\nesp3dXui]
        UIM[UIManager\nui_manager]
        GS[GenericScreen]
    end

    subgraph common_screens["Common Screens (see common_screens.md)"]
        VB[VirtualButtonsComponent]
    end

    subgraph core_platform["Core Platform (see core_platform.md)"]
        VAL[ESP3DValues\nesp3dXValues]
        SET[ESP3DSettings\nesp3dXsettings]
        TR[ESP3DTranslationService\nesp3dTranslationService]
    end

    subgraph storage["Storage and Update (see storage_and_configuration.md)"]
        UPD[ESP3DUpdateService\nesp3dUpdateService]
        MM[macroManager]
    end

    SS -->|set_current_screen| XUI
    SS -->|loadFromFile| MM
    SS -->|readByte macros_enabled| SET
    SS -->|lv_timer_create createScreen| GS

    US -->|new GenericScreen| GS
    US -->|getVirtualButtons| VB
    US -->|subscribe / unsubscribe| VAL
    US -->|set_value update_progress| VAL
    US -->|getPendingUpdate / getStatus| UPD
    US -->|updateCallbackWithDisplay| UPD
    US -->|translate| TR
    US -->|registerScreen / unregisterScreen| UIM
    US -->|waitUpdateCompletionRendered| XUI
    US -->|applyLabelStyle| UIM
```

---

## Écran de démarrage

### Objectif

L'écran de démarrage est le tout premier écran que l'utilisateur voit après la mise sous tension. Ses objectifs sont :

1. Offrir un moment de « chargement » à l'image de la marque pendant que l'initialisation en arrière-plan s'achève.
2. Charger la liste des macros depuis le fichier SD/Flash (`macroManager::loadFromFile`) pendant que le logo est visible.
3. Passer automatiquement à l'écran opérationnel principal.

### Configuration

| Symbole | Effet |
|---|---|
| `ESP3D_SPLASH_DELAY` | Si la valeur est `0`, l'écran de démarrage est **totalement ignoré** — `create()` appelle immédiatement `createScreen(NEXT_SCREEN)` et revient. Sinon, le logo est affiché pendant environ 1 500 ms. |
| `ESP3D_STARTING_SOUND` | Macro émise lorsque la création de l'écran réussit ; déclenche la mélodie de démarrage du buzzer. |
| `ESP3DSettingIndex::esp3d_macros_enabled` | Octet NVS. Si elle est définie, `macroManager::loadFromFile()` est appelée pendant le délai de l'écran de démarrage. |

### Disposition de l'écran

```
┌─────────────────────────────────────┐
│                                     │
│                                     │
│           ┌───────────┐             │
│           │  [LOGO]   │  (centered) │
│           └───────────┘             │
│                                     │
│  Black background, no scrollbar     │
└─────────────────────────────────────┘
```

L'image du logo (`logo`) est chargée depuis la partition `ui_resources` à l'exécution. Sa rotation est alignée sur l'orientation actuelle de l'affichage via `ui_manager.getOrientationAngle()`, en utilisant les styles LVGL `transform_angle` / `transform_pivot` appliqués directement au widget de l'image — cela évite de faire pivoter l'ensemble de l'objet écran.

### Flux de création

```mermaid
flowchart TD
    A([splashScreen::create]) --> B{ESP3D_SPLASH_DELAY == 0?}
    B -- Oui --> C[createScreen NEXT_SCREEN\nsaut immédiat vers l'écran principal]
    B -- Non --> D[lv_obj_create screen\nlv_screen_load]
    D --> E{écran précédent valide ?}
    E -- Oui --> F[lv_obj_del previous screen\nvTaskDelay 50 ms]
    E -- Non --> G[Définir le fond noir\nScrollbar off]
    F --> G
    G --> H[lv_image_create img\nset_src logo\nalign CENTER]
    H --> I[Lire l'angle d'orientation\nDéfinir transform_pivot_x/y\nDéfinir transform_angle]
    I --> J[set_current_screen splash\nESP3D_STARTING_SOUND]
    J --> K{macros_enabled?}
    K -- Oui --> L[macroManager::loadFromFile]
    K -- Non --> M[lv_timer_create 1500 ms]
    L --> M
    M --> N([Splash visible - en attente du minuteur])
    N --> O[Le minuteur se déclenche : lv_timer_delete\ncreateScreen NEXT_SCREEN]
```

### Callbacks du cycle de vie

| Callback | Déclencheur | Action |
|---|---|---|
| `onDestroy` | `LV_EVENT_DELETE` sur l'objet de l'écran | Journalise la taille libre du tas ; appelle `ui_manager.debugPrintAllInstances()` dans les builds de débogage. N'effectue **aucun** nettoyage de ressources — aucun abonnement ni allocation dans le tas n'est effectué par cet écran. |

### Sécurité des timers

Le module se protège contre la création de timers réentrants :

```cpp
if (transition_timer) {
    lv_timer_delete(transition_timer);
    transition_timer = nullptr;
}
```

Le callback du minuteur est une lambda qui se supprime elle-même (`lv_timer_delete(transition_timer)`) avant d'appeler `createScreen`, ce qui évite un use-after-free si `create()` est appelée de nouveau de manière inattendue.

---

## Écran de mise à jour

### Objectif

L'écran de mise à jour assure le retour visuel pour tous les types de mise à jour déclenchés depuis la carte SD :

| Type de mise à jour | `ESP3DUpdateType` | Clé de traduction du titre |
|---|---|---|
| Binaire firmware | `firmware` | `ESP3DLabel::firmware_update` |
| Partition des ressources de l'interface web | `resources` | `ESP3DLabel::resources_update` |
| Correctifs de ressources | `resource_patches` | `ESP3DLabel::resources_update` |
| Couleurs du thème | `theme_colors` | `ESP3DLabel::resources_update` |
| Sons de l'interface web (`/esp3dsound.ini`, a14) | `sounds` | `ESP3DLabel::resources_update` |
| Fichier INI de configuration | *(tous les autres)* | `ESP3DLabel::settings_update` |

Protégé par l'option de compilation `ESP3D_UPDATE_FEATURE`.

### Disposition de l'écran

```
┌──────────────────────────────────────┐
│  [Title: "Firmware Update" / ...]    │  ← title_label (montserrat_14)
│                                      │
│  ┌────────────────────────────────┐  │
│  │░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░│  │  ← progress_bar (animated)
│  └────────────────────────────────┘  │
│                  42%                 │  ← percent_label
│                                      │
│          Please wait…                │  ← status_label
│       (or error / success msg)       │
│                                      │
│  [     ]  [    OK    ]  [     ]      │  ← VirtualButtonsComponent
│   hidden   (error only)   hidden     │
└──────────────────────────────────────┘
```

Toutes les références de polices de cet écran sont forcées vers `lv_font_montserrat_14` — une police compilée dans le binaire du firmware lui-même — plutôt que vers les polices XIP personnalisées chargées depuis la partition `ui_resources`. C'est volontaire : une **mise à jour des ressources** efface et réécrit cette partition pendant que l'écran est actif, ce qui rend les pointeurs de polices XIP dangereux. L'image du bouton OK utilise également un symbole `ok_b_static` compilé statiquement, pour la même raison.

### Machine à états

```mermaid
stateDiagram-v2
    [*] --> Created : "updateScreen.create()"

    Created --> InProgress : "updateCallbackWithDisplay(pct, status)"

    InProgress --> InProgress : "callback de progression\nonUpdateValueChange()\nactualiser la barre + le libellé du pourcentage"

    InProgress --> Success : "ESP3DUpdateStatus.success\ncompletion_handled = true"
    InProgress --> Failed : "ESP3DUpdateStatus.failed\ncompletion_handled = true"

    Success --> Rebooting : "showSuccess()\nESP3D_SUCCESS_SOUND\nle service appelle esp_restart()"
    Rebooting --> [*]

    Failed --> WaitingUser : "showError()\nlibellé d'état en rouge\nESP3D_ERROR_BEEP\nbouton OK révélé"
    WaitingUser --> Rebooting : "l'utilisateur appuie sur OK\nonOkButtonRelease()\nesp_restart()"
```

### Chaîne de callbacks de progression

Les appelants externes (`ESP3DUpdateService`, exécuté sur le Core 0 / la tâche de démarrage) rapportent la progression via `updateCallbackWithDisplay`. L'écran de mise à jour ne touche jamais directement aux objets LVGL depuis le Core 0 — toutes les mutations sont acheminées par la file `ESP3DValues` et exécutées sur le Core 1 par la tâche LVGL.

```mermaid
sequenceDiagram
    participant Svc as ESP3DUpdateService (Core 0)
    participant CB as updateCallbackWithDisplay (Core 0)
    participant Val as ESP3DValues (thread-safe queue)
    participant LVGL as LVGL task (Core 1)
    participant Bar as progress_bar / percent_label / status_label

    Svc->>CB: updateCallbackWithDisplay(42, "writing...")
    CB->>Val: set_value(update_progress, "42")
    CB->>Val: set_value(update_status, "writing...")
    Note over Val: Updates queued safely
    LVGL->>Val: esp3dXValues.handle() inside UI loop
    Val-->>LVGL: onUpdateValueChange(update_progress, "42")
    LVGL->>Bar: lv_bar_set_value(42, LV_ANIM_ON)
    LVGL->>Bar: lv_label_set_text("42%")
    LVGL->>LVGL: checkCompletionState()
    Note over LVGL: completion_handled guards\nagainst duplicate calls
```

### Synchronisation de la séquence d'amorçage

`ESP3DXUi` fournit deux méthodes fondées sur des sémaphores, utilisées pour coordonner la tâche d'amorçage avec la tâche LVGL :

| Méthode | Signalée quand | Consommateur |
|---|---|---|
| `waitFirstFrameRendered(timeout_ms)` | Premier cycle de rendu LVGL après la création de l'écran | La tâche d'amorçage attend avant d'appeler `executeXxxUpdate()` afin de garantir que l'écran est visible |
| `waitUpdateCompletionRendered(timeout_ms)` | Après que `isCompletionHandled()` vaut `true` et que l'état final est peint | La tâche d'amorçage attend avant d'appeler `esp_restart()` afin de garantir que l'utilisateur voit le résultat |

`isCompletionHandled()` est le prédicat public que la tâche LVGL interroge entre les cycles de rendu pour décider quand appeler `notifyUpdateCompletionRendered()`.

### Callbacks du cycle de vie

| Callback | Déclencheur | Action |
|---|---|---|
| `onScreenDestroy` | `LV_EVENT_DELETE` sur l'objet écran | Se désabonne à la fois de `update_progress` et de `update_status` ; appelle `ui_manager.unregisterScreen` ; détruit l'instance `GenericScreen` ; met tous les pointeurs de widgets à `null`. |
| `onOkButtonPress` | Appui sur le bouton virtuel (index 1, centre) | Joue `ESP3D_SELECTION_BEEP`. |
| `onOkButtonRelease` | Relâchement du bouton virtuel (index 1, centre) | `esp_hal::wait(100)` puis `esp_restart()`. |

### Notes sur la gestion des ressources

- L'instance `GenericScreen` est allouée sur le tas avec `new (std::nothrow)` afin d'éviter un abort en cas d'échec d'allocation ; le code vérifie le pointeur et revient proprement au lieu de lever une exception.
- `completion_handled` est remis à `false` au début de chaque appel à `create()`, ce qui garantit que le drapeau est correct même si l'écran est recréé.
- Les quatre pointeurs de widgets (`progress_bar`, `status_label`, `title_label`, `percent_label`) sont explicitement mis à `null` dans `onScreenDestroy` avant l'exécution du destructeur de `GenericScreen`, ce qui empêche l'utilisation de pointeurs obsolètes dans un callback de valeur résiduel.

## Carte des dépendances

| Dépendance | Module | Objectif |
|---|---|---|
| `GenericScreen` | [common_screens](common_screens.md) | Conteneur d'écran + bande de boutons virtuels |
| `VirtualButtonsComponent` | [common_screens](common_screens.md) | Barre inférieure à trois boutons ; bouton central affiché/masqué dynamiquement |
| `UIManager` / `ui_manager` | [ui_core](ui_core.md) | Enregistrement de l'écran, application du style, angle d'orientation |
| `ESP3DXUi` / `esp3dXui` | [ui_core](ui_core.md) | Suivi de l'écran courant ; sémaphores de la séquence de démarrage |
| `ESP3DValues` / `esp3dXValues` | [core_platform](Core_Platform_and_Infrastructure.md) | Bus de valeurs thread-safe assurant le pont entre les mises à jour de progression du Core 0 et les mutations LVGL du Core 1 |
| `ESP3DSettings` / `esp3dXsettings` | [core_platform](Core_Platform_and_Infrastructure.md) | Lecture d'un octet NVS pour `esp3d_macros_enabled` |
| `ESP3DTranslationService` | [core_platform](Core_Platform_and_Infrastructure.md) | Toutes les chaînes visibles par l'utilisateur sont traduites à l'exécution |
| `ESP3DUpdateService` / `esp3dUpdateService` | [storage_and_configuration](Storage_and_Configuration.md) | Interrogation du type et de l'état de la mise à jour ; reçoit `updateCallbackWithDisplay` comme crochet de progression |
| `macroManager` | [cnc_shared](cnc_shared.md) | Liste de macros chargée depuis un fichier pendant le délai du splash screen |
| `esp3d_log` / `esp3d_log_e` | [core_platform](Core_Platform_and_Infrastructure.md) | Journalisation du tas et de l'état dans les deux écrans |

---

## Décisions de conception

### Pourquoi l'écran de démarrage n'utilise pas `GenericScreen`

L'écran de démarrage n'a pas de bande de boutons, pas de conteneur et pas d'abonnement à un système de valeurs. Utiliser `GenericScreen` ajouterait une surmémoire inutile pendant la brève fenêtre de démarrage, où la pression sur le tas est à son maximum. Un écran brut `lv_obj_create(NULL)` suffit et n'entraîne aucune allocation supplémentaire.

### Pourquoi l'écran de mise à jour utilise des polices et des images intégrées au firmware

Lors d'une **mise à jour de la partition de ressources**, la partition flash `ui_resources` est effacée puis réécrite pendant que l'écran de mise à jour est actif. Tout pointeur vers cette partition (police XIP, descripteur d'image provenant de `esp3d_resources.cpp`) fait référence à une mémoire en cours de modification, ce qui provoquerait une corruption de données ou un défaut de cohérence du cache flash. L'écran de mise à jour est le seul écran du projet qui :

- Remplace `ui_manager.applyLabelStyle()` par une référence codée en dur à `lv_font_montserrat_14` (compilée dans l'ELF du firmware).
- Utilise un symbole d'image compilé statiquement, `ok_b_static` (généré dans `res_320_240/ok_b_static.c` ou `res_480_320/ok_b_static.c` au moment de la compilation).

Voir `docs/ui_resources/development.md` pour le format binaire de la partition `ui_resources` et les mécanismes de mise à jour.

### Pourquoi les mises à jour de progression passent par `ESP3DValues`

La mise à jour s'exécute sur le Core 0 (la tâche de démarrage), tandis que toutes les mutations d'objets LVGL doivent se produire sur le Core 1 (la tâche LVGL) pour respecter la contrainte mono-thread de LVGL. L'envoi de valeurs via `ESP3DValues` fournit une FIFO thread-safe vidée par `esp3dXValues.handle()` dans la boucle de la tâche LVGL, ce qui élimine tout mutex explicite ou `xTaskNotify` dans le code de l'écran lui-même. Voir `docs/architecture/screens_architecture.md` pour le modèle de threading LVGL plus général.

### Garde de fin de traitement (`completion_handled`)

`checkCompletionState()` est appelé à chaque invocation de `onUpdateValueChange`. Sans la garde `completion_handled`, une rafale rapide de callbacks de progression près de 100 % (suivie d'une dernière mise à jour d'état) pourrait appeler `showSuccess()` ou `showError()` plusieurs fois, corrompant l'état des widgets ou déclenchant un double `esp_restart()`.


## Documents de conception (dépôt)

- [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)
