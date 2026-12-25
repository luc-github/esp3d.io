---
title: "Création de composants d'interface personnalisés"
---

# Création de composants d'interface personnalisés
Fichiers sources pertinents

- [boards/pibot_pendant_v1_0/components/bsp/board_init.h](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/components/bsp/board_init.h)
- [boards/pibot_pendant_v1_0/components/bsp/control_event.h](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/components/bsp/control_event.h)
- [cmake/dev_tools.cmake](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake)
- [components/esp3d_log/esp3d_log.c](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.c)
- [components/esp3d_log/esp3d_log.h](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.h)
- [components/esp3d_log/library.json](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/library.json)
- [main/display/components/panel_component.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp)
- [main/display/components/panel_component.h](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h)
- [main/display/screens/generic_screen.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp)
- [main/display/screens/generic_screen.h](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h)
- [sdkconfig](https://github.com/luc-github/ESP3D-X/blob/main/sdkconfig)
- [tools/fonts/Conversions.txt](https://github.com/luc-github/ESP3D-X/blob/main/tools/fonts/Conversions.txt)

## Objet et périmètre

Ce guide présente les patterns et les bonnes pratiques pour créer des composants d'interface réutilisables dans le firmware PiBot CNC Pendant. Les composants sont des éléments d'interface autonomes qui peuvent être intégrés dans plusieurs écrans, ce qui garantit un comportement et un aspect cohérents dans toute l'application.

Ce document porte sur l'architecture des composants, la gestion de leur cycle de vie et les patterns d'intégration. Pour des informations sur la création d'écrans d'application complets, voir **11.2 Adding New Screens** Pour les bases du framework UI, voir **2.4 UI Layer** et **7.1 UIManager**

---

## Aperçu de l'architecture des composants

Le firmware fournit plusieurs patterns pour créer des composants d'interface, selon leur complexité et selon qu'ils doivent gérer les entrées de l'encodeur. `PanelComponent` est un conteneur spécialisé destiné aux éléments interactifs, qui prend en charge à la fois les modes de navigation et d'édition.

```mermaid
flowchart LR
    subgraph subGraph2 ["Prise en charge des composants"]
        UIMGR["UIManager (esp3d_ui.h) singleton ui_manager"]
        COMPTYPE["ComponentType enum virtual_buttons circular_menu panel firmware_status"]
    end
    subgraph subGraph1 ["Composants réutilisables"]
        VBUTTONS["VirtualButtonsComponent (virtual_buttons_component.h) Interface à 3 boutons"]
        CMENU["CircularMenuComponent (circular_menu_component.h) Menu de navigation radiale"]
        PANEL["PanelComponent (panel_component.h) Liste d'éléments avec modes d'édition"]
        FWSTATUS["FirmwareStatusComponent (firmware_status.h) Indicateur d'état"]
    end
    subgraph subGraph0 ["Classes de base"]
        ROTARY["RotaryBaseComponent (rotary_base_component.h) Gestionnaire d'encodeur abstrait"]
        GENERIC["GenericScreen (generic_screen.h) Classe de base d'écran"]
    end
    ROTARY -.-> CMENU
    ROTARY -.-> PANEL
    GENERIC --> VBUTTONS
    GENERIC --> CMENU
    GENERIC --> PANEL
    VBUTTONS --> UIMGR
    CMENU --> UIMGR
    PANEL --> UIMGR
    FWSTATUS --> UIMGR
    UIMGR --> COMPTYPE
    GENERIC --> UIMGR
```

Hiérarchie de l'architecture des composants

Sources:

- [main/display/components/panel_component.h#56-65](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h#L56-L65)
- [main/display/screens/generic_screen.h#26-54](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h#L26-L54)
- [main/display/components/panel_component.cpp#52-56](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L52-L56)

---

## Types de composants et leurs rôles

| Type de composant | Classe de base | Rôle | Enregistrement requis |
| --- | --- | --- | --- |
| `VirtualButtonsComponent` | Aucun | Interface à 3 boutons avec entrée matérielle/virtuelle | Oui |
| `CircularMenuComponent` | `RotaryBaseComponent` | Menu de navigation radial avec encodeur | Oui |
| `PanelComponent` | `RotaryBaseComponent` | Grille/Liste d'éléments avec modes focus et édition | Oui |
| `FirmwareStatusComponent` | Aucun | Indicateur d'état avec gestionnaire de clic | Oui |
| `GenericScreen` | Aucun | Classe de base fournissant une disposition standard de conteneur et de boutons | Oui |

Sources:

- [main/display/components/panel_component.cpp#30-62](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L30-L62)
- [main/display/screens/generic_screen.cpp#147-165](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L147-L165)
- [main/display/components/panel_component.h#38-44](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h#L38-L44)

---

## Pattern de cycle de vie des composants

Tous les composants suivent un cycle de vie de destruction standardisé en deux phases afin de garantir un nettoyage sûr face aux événements asynchrones et aux transitions d'écran.

```mermaid
stateDiagram-v2
    state "Component handles events responds to encoder input updates display" as Active----note
    state "Block new events Safety flag for callbacks Prevent race conditions" as CleanupPhase----note
```

Machine à états du cycle de vie des composants

Sources :

- [main/display/components/panel_component.cpp#65-72](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L65-L72)
- [main/display/components/panel_component.cpp#143-150](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L143-L150)
- [main/display/screens/generic_screen.cpp#55-60](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L55-L60)

### Drapeaux du cycle de vie

Chaque composant conserve plusieurs drapeaux permettant de suivre son état :

| Drapeau | Objet | Défini pendant |
| --- | --- | --- |
| `is_valid_` | Le composant est opérationnel | Constructeur (après setup) [main/display/components/panel_component.cpp#58](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L58-L58) |
| `is_prepared_for_destruction_` | Destruction initiée, blocage des événements | `prepareForDestruction()`[main/display/components/panel_component.cpp#67](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L67-L67) |
| `transition_in_progress_` | Drapeau statique empêchant les changements d'écran simultanés | Constructeur `GenericScreen` [main/display/screens/generic_screen.cpp#60](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L60-L60) |

Sources :

- [main/display/components/panel_component.h#146-150](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h#L146-L150)
- [main/display/screens/generic_screen.h#35-42](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h#L35-L42)

---

## Le pattern PanelComponent

`PanelComponent` est un composant réutilisable puissant, utilisé dans les écrans qui nécessitent une sélection d'éléments et un ajustement de valeurs. Il gère une collection d'objets `PanelItem`, dont chacun peut être mis au point ou modifié à l'aide de l'encodeur rotatif.

### Système de callbacks unifié

`PanelComponent` utilise un `panel_callback_t` pour informer l'écran parent des changements d'état, tels que la prise de focus ou la mise à jour d'une valeur.

```
// panel_component.h
typedef void (*panel_callback_t)(int32_t item_id,
                                 PanelCallbackType type,
                                 const std::string &value,
                                 int32_t direction);
```

Sources :

- [main/display/components/panel_component.h#50-53](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h#L50-L53)
- [main/display/components/panel_component.cpp#30-35](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L30-L35)

### Gestion des éléments interactifs

Les éléments sont ajoutés au panneau avec une liste de valeurs possibles. Le composant gère le défilement de ces valeurs et les mises à jour visuelles.

- `addItem()` : ajoute un objet LVGL à la liste gérée. Il configure les événements tactiles et les drapeaux si l'élément est modifiable [main/display/components/panel_component.cpp#75-118](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L75-L118)
- `setFocusedItem()` : déplace le focus visuel et la cible de l'encodeur vers un ID donné [main/display/components/panel_component.cpp#218-232](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L218-L232)
- `updateItemText()` : permet à l'écran parent de mettre à jour le texte du libellé (utile pour les traductions) [main/display/components/panel_component.cpp#234-242](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L234-L242)
- `disableItem()` : ignore les éléments lors de la navigation et applique `LV_STATE_DISABLED` à l'objet LVGL [main/display/components/panel_component.cpp#184-216](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L184-L216)

Sources :

- [main/display/components/panel_component.cpp#75-127](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L75-L127)
- [main/display/components/panel_component.h#70-90](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h#L70-L90)

---

## Création d'un composant contrôlé par encodeur

Les composants qui répondent aux entrées de l'encodeur rotatif doivent hériter de `RotaryBaseComponent`.

```mermaid
flowchart LR
    subgraph subGraph1 ["Implémentation concrète"]
        PANEL["PanelComponent"]
        PROCESS["processEncoderStep() override Gère la logique Nav vs Edit"]
    end
    subgraph subGraph0 ["Contrat RotaryBaseComponent"]
        ABSTRACT["RotaryBaseComponent (rotary_base_component.h)"]
        PURE["virtuel pur : processEncoderStep()"]
    end
    PANEL -.-> ABSTRACT
    PANEL --> PROCESS
```

Architecture du composant Encodeur

Sources:

- [main/display/components/panel_component.h#56-57](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h#L56-L57)
- [main/display/components/panel_component.h#159](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h#L159-L159)

### Implementing processEncoderStep

L'implémentation doit surcharger `processEncoderStep` pour définir comment les rotations horaire/antihoraire influent sur l'état du composant. `PanelComponent` utilise deux modes : `PANEL_NAVIGATION_MODE` pour changer d'élément et `PANEL_EDITING_MODE` pour modifier des valeurs [main/display/components/panel_component.h#34-35](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h#L34-L35)

Sources:

- [main/display/components/panel_component.cpp#244-290](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L244-L290)

---

## Intégration avec GenericScreen

`GenericScreen` fournit une base pour les écrans qui nécessitent une disposition standard à 3 boutons en bas, gérée par `VirtualButtonsComponent`. Cette classe crée également un `container_` standard pour le contenu principal de l'interface.

```mermaid
sequenceDiagram
    participant Screen as GenericScreen
    participant VBtn as VirtualButtonsComponent
    participant UIMgr as UIManager
    Screen->>VBtn: "new VirtualButtonsComponent(screen | configs)"
    VBtn->>UIMgr: "registerComponent(host_screen | virtual_buttons | this)"
    VBtn-->>Screen: "return instance"
    Screen->>UIMgr: "registerComponent(host_screen | generic_screen | this)"
```

Intégration des composants GenericScreen

Sources :

- [main/display/screens/generic_screen.cpp#147-165](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L147-L165)
- [main/display/screens/generic_screen.cpp#129-141](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L129-L141)

## Bonnes pratiques

### 1. Sécurité mémoire (std::nothrow)

Les constructeurs doivent utiliser `std::nothrow` pour les allocations dynamiques afin d'empêcher les exceptions non interceptées de faire planter la tâche LVGL.

- Référence :`GenericScreen` alloue `virtual_buttons_` à l'aide de `std::nothrow`[main/display/screens/generic_screen.cpp#147-148](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L147-L148)

### 2. Gestion du tampon de l'encodeur

Lors de la création d'un nouveau composant qui utilise l'encodeur, videz le tampon physique de l'encodeur afin d'éviter les impulsions « fantômes » provenant des écrans précédents.

- Référence :`VirtualButtonsComponent::resetEncoderSteps()` est appelé dans le constructeur de `PanelComponent` [main/display/components/panel_component.cpp#41-45](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L41-L45)

### 3. Navigation réactive

Définissez des limites de debounce et d'accumulation appropriées pour la gestion de l'encodeur, afin que l'interface web reste réactive tout en étant stable.

- Référence :`PanelComponent` définit un seuil de debounce de 50 ms et des limites de -10 à 10 [main/display/components/panel_component.cpp#48-49](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L48-L49)

### 4. Enregistrement des composants

Enregistrez toujours les composants auprès de `UIManager` dans le constructeur et désenregistrez-les dans `prepareForDestruction()`. Cela permet au système d'interface web de gérer correctement le cycle de vie du composant.

- Référence :appel à `ui_manager.registerComponent()` dans [main/display/components/panel_component.cpp#52-56](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L52-L56)

Sources :

- [main/display/components/panel_component.cpp#30-62](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L30-L62)
- [main/display/screens/generic_screen.cpp#147-165](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L147-L165)
- [main/display/components/panel_component.h#1-20](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h#L1-L20)
