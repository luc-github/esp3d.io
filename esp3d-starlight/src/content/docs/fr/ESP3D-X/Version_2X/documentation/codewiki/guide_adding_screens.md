---
title: "Ajout de nouveaux écrans"
---

# Ajout de nouveaux écrans
Fichiers source pertinents

- [main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp)
- [main/display/cnc/fluidnc/screens/esp3d_screen_type.h](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.h)
- [main/display/cnc/fluidnc/screens/files_screen.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp)
- [main/display/cnc/grblhal/screens/esp3d_screen_type.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/grblhal/screens/esp3d_screen_type.cpp)
- [main/display/esp3d_screen_transition.h](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_screen_transition.h)
- [main/display/esp3d_translations_init.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp)
- [main/display/esp3d_translations_list.h](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_list.h)
- [main/display/screens/generic_screen.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp)
- [main/display/screens/generic_screen.h](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h)
- [tools/language_packs/template.lng](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng)
- [tools/language_packs/ui_fr-fr.lng](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/ui_fr-fr.lng)

Ce guide décrit la procédure étape par étape permettant d'ajouter de nouveaux écrans applicatifs au firmware du boîtier de commande PiBot CNC. Il présente les exigences techniques, la structure du code et les points d'intégration nécessaires pour créer un écran fonctionnel qui s'intègre au framework d'interface existant.

Pour des informations sur la gestion du cycle de vie des écrans et sur les classes de base, voir **7.2. Gestion du cycle de vie des écrans**. Pour les détails sur les composants réutilisables qui peuvent être intégrés aux écrans, voir **8. Composants d'interface réutilisables**

---

## Aperçu

Le système d'écrans repose sur une architecture hiérarchique dans laquelle chaque écran :

1. est identifié par une valeur de l'enum `ESP3DScreenType` [main/display/cnc/fluidnc/screens/esp3d_screen_type.h#26-61](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.h#L26-L61)
2. implémente une fonction `create()` dans un espace de noms dédié [main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#25-115](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#L25-L115)
3. est acheminé par un distributeur centralisé `createScreen()` [main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#122-232](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#L122-L232)
4. hérite de `GenericScreen` pour les fonctionnalités communes telles que l'orientation et le style [main/display/screens/generic_screen.h#26-54](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h#L26-L54)
5. s'enregistre auprès de `UIManager` pour la gestion du cycle de vie [main/display/screens/generic_screen.cpp#160-165](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L160-L165)

Architecture de la couche d'enregistrement des écrans

```mermaid
flowchart TD
    subgraph subGraph3 ["Intégration à l'UIManager"]
        REGISTER["ui_manager.registerComponent()"]
        SCREEN_REG["Registre de composants de l'UIManager"]
        CLEANUP["Callback LV_EVENT_DELETE"]
    end
    subgraph subGraph2 ["Implémentation de l'écran"]
        NAMESPACE["espace de noms yourScreen"]
        CREATE_FUNC["fonction yourScreen::create()"]
        GENERIC["instance GenericScreen"]
        CONTAINER["lv_obj_t* container"]
        UI_ELEMENTS["Éléments d'interface (étiquettes, boutons, etc.)"]
    end
    subgraph subGraph1 ["Distributeur d'écrans"]
        CREATE["createScreen() (esp3d_screen_type.cpp:122-232)"]
        SWITCH["instructions case de switch(screen_type)"]
    end
    subgraph subGraph0 ["Couche d'enregistrement des écrans"]
        ENUM["enum ESP3DScreenType (esp3d_screen_type.h:26-61)"]
        NAMES["tableau screen_type_names (esp3d_screen_type.h:81-103)"]
    end
    ENUM --> CREATE
    CREATE --> SWITCH
    SWITCH --> CREATE_FUNC
    CREATE_FUNC --> GENERIC
    GENERIC --> CONTAINER
    CONTAINER --> UI_ELEMENTS
    CREATE_FUNC --> REGISTER
    REGISTER --> SCREEN_REG
    CREATE_FUNC --> CLEANUP
```

Sources :[main/display/cnc/fluidnc/screens/esp3d_screen_type.h#26-103](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.h#L26-L103)[main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#122-232](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#L122-L232)[main/display/screens/generic_screen.h#26-54](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h#L26-L54)

---

## Séquence de création d'écran

Le diagramme suivant montre le flux complet, de la demande de création d'écran jusqu'à l'écran actif, en utilisant les noms réels de fonctions et de variables du code source :

Séquence d'initialisation de l'écran

```mermaid
sequenceDiagram
    participant Caller
    participant createScreen as "createScreen(type)"
    participant Namespace as "yourScreen::create()"
    participant GenericScreen as "GenericScreen::GenericScreen()"
    participant UIManager as "ui_manager"
    participant LVGL as "LVGL Library"
    Caller->>createScreen: createScreen(ESP3DScreenType::your_screen)
    createScreen->>Namespace: case routes to yourScreen::create()
    Note over Namespace: Define button_configs[]
    Namespace->>GenericScreen: new GenericScreen(parent | screen_type | configs | user_data)
    GenericScreen->>GenericScreen: Check transition_in_progress_
    GenericScreen->>UIManager: applyScreenBackgroundStyle(screen_)
    GenericScreen->>LVGL: lv_obj_create(parent)
    GenericScreen->>LVGL: lv_screen_load(screen_)
    GenericScreen->>GenericScreen: Create VirtualButtonsComponent
    GenericScreen->>UIManager: registerComponent(host_screen | type | this)
    GenericScreen-->>Namespace: Returns instance pointer
    Namespace->>GenericScreen: getContainer()
    GenericScreen-->>Namespace: Returns container_
    Note over Namespace: Create UI elements on container
    Namespace->>LVGL: lv_label_create(container)
    Note over Namespace: Subscribe to value updates
    Namespace->>Namespace: esp3dTftValues.subscribe(index | callback)
    Namespace->>LVGL: lv_obj_add_event_cb(screen | onScreenDestroy | LV_EVENT_DELETE)
```

Sources : [main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#122-232](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#L122-L232)[main/display/screens/generic_screen.cpp#35-177](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L35-L177)[main/display/screens/generic_screen.h#52-54](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h#L52-L54)

---

## Guide de mise en œuvre étape par étape

### 1. Ajouter le type d'écran à l'énumération

Ajoutez votre type d'écran à l'enum `ESP3DScreenType` dans [main/display/cnc/fluidnc/screens/esp3d_screen_type.h#26-61](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.h#L26-L61). Si `ESP3D_LOG` est activé, ajoutez également le nom sous la chaîne au tableau `screen_type_names` situé en [main/display/cnc/fluidnc/screens/esp3d_screen_type.h#81-103](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.h#L81-L103)

### 2. Ajouter la déclaration anticipée et le cas du distributeur

Dans [main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#25-115](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#L25-L115), ajoutez une déclaration anticipée de la fonction `create()` de votre écran dans son espace de noms. Ensuite, ajoutez une instruction case à la fonction `createScreen()` [main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#125-231](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#L125-L231)

### 3. Implémenter la fonction create()

La fonction `create()` est le point d'entrée de l'instanciation de l'écran. Elle suit généralement ce schéma :

1. Vérifier l'existence d'une instance : empêchez la création en double à l'aide d'un pointeur d'instance statique (par exemple `files_screen_obj_instance`) [main/display/cnc/fluidnc/screens/files_screen.cpp#105](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L105-L105)
2. Définir la configuration des boutons : utilisez la structure `virtual_button_conf_t` pour définir les boutons virtuels du bas.
3. Instancier GenericScreen : cette étape prend en charge la création de base de l'écran LVGL, le style de l'arrière-plan et l'enregistrement des composants [main/display/screens/generic_screen.cpp#35-177](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L35-L177)
4. Récupérer le conteneur : accédez au conteneur rotatif via `getContainer()`[main/display/screens/generic_screen.h#63](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h#L63-L63) pour y placer vos éléments d'interface.
5. Créer les éléments d'interface : utilisez les fonctions LVGL standard (`lv_label_create`, etc.) sur le conteneur.
6. S'abonner aux valeurs : si l'écran a besoin de données en temps réel (comme la position), abonnez-vous à `esp3dTftValues` à l'aide de callbacks de type `onFileEntryUpdate` [main/display/cnc/fluidnc/screens/files_screen.cpp#149-150](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L149-L150)
7. Préparer le nettoyage : ajoutez un callback `LV_EVENT_DELETE` à l'objet écran pour gérer la destruction. Utilisez les macros `ESP3D_TRANSITION_START` ou `ESP3D_CLEANUP_TIMER_BODY` si vous adoptez le schéma de transition standard [main/display/esp3d_screen_transition.h#73-130](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_screen_transition.h#L73-L130)

Sources : [main/display/screens/generic_screen.cpp#35-177](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L35-L177)[main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#122-232](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#L122-L232)[main/display/esp3d_screen_transition.h#73-130](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_screen_transition.h#L73-L130)[main/display/cnc/fluidnc/screens/files_screen.cpp#105](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L105-L105)

---

## Intégration des composants

Les écrans utilisent souvent des composants spécialisés. Le constructeur de `GenericScreen` s'enregistre automatiquement en tant que `ComponentType::generic_screen`[main/display/screens/generic_screen.cpp#160-165](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L160-L165)

| Composant | Classe / Type | Rôle |
| --- | --- | --- |
| Boutons virtuels | `VirtualButtonsComponent` | Gère les 3 boutons de navigation/action du bas [main/display/screens/generic_screen.h#31](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h#L31-L31) |
| Menus en liste | `ListMenuScreen` | Classe de base pour les listes défilables telles que la navigation dans les fichiers [main/display/cnc/fluidnc/screens/files_screen.cpp#42](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L42-L42) |
| Indicateurs d'état | `ConnectionStatusComponent` | Affiche l'état du réseau/de la communication [main/display/cnc/fluidnc/screens/esp3d_screen_type.h#72](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.h#L72-L72) |

### Configuration des boutons virtuels

Les boutons sont configurés lors de l'initialisation de `GenericScreen` [main/display/screens/generic_screen.cpp#147-157](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L147-L157)

- `configs` : un tableau de `virtual_button_conf_t`.
- `hardware_btn_id` : correspond aux boutons physiques (0, 1, 2).
- `updateButtonsStyles()` : met à jour l'apparence des boutons lorsque les thèmes changent [main/display/screens/generic_screen.h#67-73](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h#L67-L73)

Sources :[main/display/screens/generic_screen.cpp#147-157](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L147-L157)[main/display/screens/generic_screen.h#31-73](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h#L31-L73)

---

## Cycle de vie et nettoyage

Chaque écran doit implémenter un mécanisme de nettoyage, généralement déclenché par `LV_EVENT_DELETE`.

Processus de nettoyage de l'écran

```mermaid
flowchart TD
    EVENT["LV_EVENT_DELETE déclenché"]
    UNSUB["Désinscription de esp3dTftValues"]
    UNREG["ui_manager.unregisterComponent()"]
    PREP["screen_instance->prepareForDestruction()"]
    DEL["delete screen_instance"]
    RESET["Définition des pointeurs statiques à nullptr"]
    EVENT --> UNSUB
    UNSUB --> PREP
    PREP --> UNREG
    UNREG --> DEL
    DEL --> RESET
```

La méthode `prepareForDestruction()` dans `GenericScreen` est chargée de désinscrire le composant de l'`UIManager` et de nettoyer les boutons virtuels [main/display/screens/generic_screen.cpp#252-272](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L252-L272) Des écrans spécifiques comme `files_screen` l'étendent pour arrêter les minuteries (par ex. `watchdog_timer`) et vider les tampons [main/display/cnc/fluidnc/screens/files_screen.cpp#139-142](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L139-L142)

Sources :[main/display/screens/generic_screen.cpp#252-272](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L252-L272)[main/display/screens/generic_screen.h#58](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h#L58-L58)[main/display/cnc/fluidnc/screens/files_screen.cpp#139-142](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L139-L142)

---

## Intégration de la traduction

Le texte ne doit jamais être codé en dur. Utilisez le `ESP3DTranslationService` et l'énumération `ESP3DLabel`.

1. Définir l'étiquette : ajoutez une définition d'étiquette dans les fichiers de définition `.inc` (par ex. `esp3d_translations_defs.inc`).
2. Générer l'énumération : la macro `ESP3D_TR_DEF` génère la valeur d'énumération dans `ESP3DLabel`[main/display/esp3d_translations_list.h#37-47](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_list.h#L37-L47)
3. Mettre en place le repli : assurez-vous que la chaîne est ajoutée à la table de repli anglaise `kEnglishTexts`[main/display/esp3d_translations_init.cpp#33-37](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp#L33-L37)
4. Récupérer le texte : dans votre écran, récupérez le texte avec `esp3d_translations_english(ESP3DLabel::label_name)`[main/display/esp3d_translations_init.cpp#45-51](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp#L45-L51)

Sources :[main/display/esp3d_translations_init.cpp#33-51](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp#L33-L51)[main/display/esp3d_translations_list.h#32-47](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_list.h#L32-L47)[tools/language_packs/template.lng#11-47](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng#L11-L47)
