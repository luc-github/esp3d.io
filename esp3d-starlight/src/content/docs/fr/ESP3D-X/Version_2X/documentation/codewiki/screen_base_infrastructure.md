---
title: "Infrastructure de base des écrans"
---

# Infrastructure de base des écrans

## Introduction

Le module `screen_base_infrastructure` définit les trois classes de base sur lesquelles repose chaque
écran LVGL du système d'interface utilisateur ESP3D-TFT :

| Classe | En-tête | Rôle |
|---|---|---|
| `GenericScreen` | `main/display/screens/generic_screen.h` | Base racine — écran LVGL + conteneur rotatif + bande de boutons virtuels |
| `CircularMenuScreen` | `main/display/screens/circular_menu_screen.h` | Étend `GenericScreen` avec un composant de sélection radiale de sections |
| `ListMenuScreen` | `main/display/screens/list_menu_screen.h` | Étend `GenericScreen` avec un composant de navigation par liste défilable |

Tous les écrans concrets du projet héritent de l'une de ces trois classes. L'infrastructure gère la
propriété des objets LVGL, la rotation d'orientation, les callbacks de thème et de langue, la gestion
des boutons virtuels, la destruction sûre en deux phases et la protection des transitions — afin que
chaque écran n'ait à implémenter que sa propre logique de contenu.

---

## Aperçu de l'architecture

### Hiérarchie des classes

```mermaid
classDiagram
    class GenericScreen {
        -lv_obj_t* screen_
        -lv_obj_t* container_
        -VirtualButtonsComponent* virtual_buttons_
        -bool is_valid_
        -bool is_prepared_for_destruction_
        -int32_t orientation_
        -ComponentType component_type_
        +static bool transition_in_progress_
        +static ESP3DScreenType host_screen_static_
        +prepareForDestruction()
        +rotateContainer(angle)
        +isValid() bool
        +getScreen() lv_obj_t*
        +getContainer() lv_obj_t*
        +getVirtualButtons() VirtualButtonsComponent*
        +updateButtonsStyles()
        +getHostScreen()$ ESP3DScreenType
    }

    class CircularMenuScreen {
        -CircularMenuComponent* circular_menu_
        -bool is_prepared_for_destruction_screen_
        +getCircularMenu() CircularMenuComponent*
        +showMenu()
        +prepareForDestruction()
    }

    class ListMenuScreen {
        -ListMenuComponent* list_menu_
        -bool is_prepared_for_destruction_screen_
        +getListMenu() ListMenuComponent*
        +prepareForDestruction()
    }

    class VirtualButtonsComponent {
        +update_button(idx, img, enabled)
        +show_button(idx, show)
        +simulate_click(idx)
        +updateOrientation(angle)
        +updateButtonsStyles(force)
        +prepareForDestruction()
        +isValid() bool
    }

    class CircularMenuComponent {
        +showMenu()
        +simulate_click(section_id)
        +releaseSection(section_id)
        +navigateToNextSection(direction)
        +update_section_icon(id, img)
        +update_section_color_and_mode(id, color, mode)
        +enableEncoderFor(index)
        +prepareForDestruction()
        +isValid() bool
    }

    class ListMenuComponent {
        +move_to_index(idx)
        +move_up()
        +move_down()
        +updateItemList(items, count, size)
        +refresh_visible_items()
        +setFooterActionZoneEnabled(enabled, count)
        +setEncoderInterceptCallback(cb, data)
        +prepareForDestruction()
        +isValid() bool
    }

    class RotaryBaseComponent {
        <<abstract>>
        +processEncoderStep(direction, step, total)*
    }

    GenericScreen <|-- CircularMenuScreen
    GenericScreen <|-- ListMenuScreen
    GenericScreen *-- VirtualButtonsComponent
    CircularMenuScreen *-- CircularMenuComponent
    ListMenuScreen *-- ListMenuComponent
    RotaryBaseComponent <|-- CircularMenuComponent
    RotaryBaseComponent <|-- ListMenuComponent
```

### Position du module dans l'UI Framework

Ce module se situe au niveau structurel le plus bas de `UI_Framework_&_Screens`. Tous les autres modules d'écran dépendent de lui vers le haut ; rien dans ce module ne dépend d'un écran concret.

```mermaid
graph TD
    UI[UI_Framework_and_Screens]
    UC[ui_core\nUIManager · resources · snapshot]
    COMP[ui_components\nVirtualButtonsComponent\nCircularMenuComponent · ListMenuComponent]
    CS[common_screens]
    SBI["screen_base_infrastructure ← this module"]
    MODAL[modal_dialog_screens]
    NET[network_scan_screens]
    SET[settings_selection_screens]
    CONN[connection_status_screen]
    SYS[system_lifecycle_screens]
    CNC[cnc_shared]
    FW[firmware modules\nfluidnc · grbl · grblhal]

    UI --> UC
    UI --> COMP
    UI --> CS
    CS --> SBI
    CS --> MODAL
    CS --> NET
    CS --> SET
    CS --> CONN
    CS --> SYS
    UI --> CNC
    CNC --> FW

    SBI -.->|base for| MODAL
    SBI -.->|base for| NET
    SBI -.->|base for| SET
    SBI -.->|base for| CONN
    SBI -.->|base for| SYS
    SBI -.->|base for| CNC
    SBI -.->|base for| FW

    style SBI fill:#d4edda,stroke:#155724
```

### Carte de propriété des composants

```mermaid
graph LR
    GS[GenericScreen] -->|creates & owns| SCR[lv_obj_t screen_]
    GS -->|creates & owns| CNT[lv_obj_t container_]
    GS -->|creates & owns| VBC[VirtualButtonsComponent]

    CMS[CircularMenuScreen] -->|inherits| GS
    CMS -->|creates & owns| CMC[CircularMenuComponent]

    LMS[ListMenuScreen] -->|inherits| GS
    LMS -->|creates & owns| LMC[ListMenuComponent]

    CMC -->|implements| RBC[RotaryBaseComponent]
    LMC -->|implements| RBC
```

---

## GenericScreen

**File:** `main/display/screens/generic_screen.h`

### Purpose

`GenericScreen` possède les trois objets LVGL fondamentaux dont chaque écran a besoin :

- **`screen_`** — l'objet écran LVGL racine, chargé par `lv_screen_load` (sans animation) dans le constructeur, qui supprime ensuite de manière synchrone l'écran précédent.
- **`container_`** — un conteneur enfant plein écran qui contient le contenu réel de l'écran et qui est l'objet tourné lorsque l'orientation change.
- **`virtual_buttons_`** — un `VirtualButtonsComponent` qui affiche la rangée de boutons matériels (ou émule les commandes matérielles sur les versions tactiles uniquement) et envoie les callbacks `on_press`/`on_release` à l'écran propriétaire.

Lors de la construction, la classe enregistre également l'écran auprès de `UIManager` et s'abonne aux notifications de changement d'orientation, de thème et de langue via l'infrastructure de callbacks du gestionnaire.

### Constructor

```cpp
GenericScreen(
    lv_obj_t*                  parent,           // nullptr for a root screen
    ESP3DScreenType            host_screen,       // enum ID for this screen
    const virtual_button_conf_t configs[],        // BUTTONS_NB button descriptors
    void*                      user_data,         // forwarded to button callbacks
    int32_t                    angle = 0,         // initial rotation (tenths of degrees)
    ComponentType              component_type = ComponentType::generic_screen
);
```

- `parent` vaut `nullptr` pour un écran de premier niveau; une valeur non nulle intègre l'écran comme
  widget enfant (rare).
- `host_screen` est la valeur de l'énumération `ESP3DScreenType` qui identifie cet écran auprès de
  `UIManager::registerScreen` / `UIManager::getScreen`.
- `configs` doit être un tableau de exactement `BUTTONS_NB` descripteurs `virtual_button_conf_t`. Chaque
  descripteur contient l'image de l'icône, l'état activé/désactivé, le drapeau de sensibilité au
  verrouillage et les pointeurs de callbacks `on_press`/`on_release`.
- `angle` est exprimé en dixièmes de degré (0, 900, 1800, 2700), conformément à
  `UIManager::getOrientationAngle`.

Après la construction, vérifiez `isValid()` avant d'utiliser l'objet — une allocation LVGL en échec
laisse l'objet dans un état invalide.

### Interface publique

| Méthode | Description |
|---|---|
| `isValid() const` | Renvoie `true` lorsque tous les objets LVGL ont été alloués avec succès. |
| `getScreen() const` | Renvoie l'objet écran `lv_obj_t*` sous-jacent. |
| `getContainer() const` | Renvoie le conteneur de contenu rotatif. |
| `getVirtualButtons() const` | Renvoie le `VirtualButtonsComponent` possédé. |
| `prepareForDestruction()` | Commence la destruction en deux phases (voir ci-dessous). |
| `showContainerFrame(bool)` | Active/désactive une bordure de débogage autour du conteneur (utilitaire de diagnostic). |
| `rotateContainer(int32_t angle)` | Applique un nouvel angle de rotation à `container_` et met à jour les boutons virtuels. |
| `updateButtonsStyles()` | Propage les couleurs actuelles du thème à tous les boutons virtuels. |
| `getHostScreen()` (statique) | Renvoie le `ESP3DScreenType` de l'écran actuellement chargé. |

Le drapeau statique `transition_in_progress_` est déclaré `protected` et est accédé à la fois par les
écrans concrets et par les deux sous-classes. Il est défini au début du constructeur de `GenericScreen`
et remis à zéro à sa fin (chargement de l'écran + suppression de l'ancien écran).

### Cycle de vie et sécurité des transitions

Les écrans **ne doivent jamais être détruits de manière synchrone depuis un callback d'événement LVGL**.
Le schéma sûr utilisé dans tout le projet est le suivant :

1. Dans le callback, marquez les boutons virtuels et créez un `lv_timer` à usage unique
   (`cleanup_timer_cb`, 0 ms) pour quitter le contexte du callback (`ESP3D_TRANSITION_START`).
2. Dans `cleanup_timer_cb`, appelez `prepareForDestruction()` (drapeaux de garde sur l'écran et le
   `VirtualButtonsComponent`, désabonnements, timers supprimés, pointeurs réinitialisés), puis créez un
   second timer à usage unique (`transition_timer_cb`, 50 ms, non bloquant).
3. `transition_timer_cb` appelle `createScreen(target)`. Le constructeur `GenericScreen` du nouvel écran
   le charge avec `lv_screen_load` (sans animation) puis supprime l'ancien écran **de manière
   synchrone** (`lv_obj_del`), ce qui exécute le `onScreenDestroy()` de l'ancien écran.

Ce schéma à deux timers garantit :
- qu'aucun callback LVGL ne s'exécute sur des objets en cours de suppression ;
- qu'aucun objet n'est détruit en milieu de cycle de rendu ;
- que `transition_in_progress_` est défini pendant l'exécution du constructeur afin de supprimer les
  transitions réentrantes.

Détails et état de l'ancien `vTaskDelay` de 50 ms dans le constructeur :
[screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) § *Suppression de l'ancien écran*.

`GenericScreen::prepareForDestruction()` appelle
`virtual_buttons_->prepareForDestruction()` et définit `is_prepared_for_destruction_ = true`.
Les sous-classes qui redéfinissent `prepareForDestruction()` doivent appeler
`GenericScreen::prepareForDestruction()` (ou au minimum traiter leurs propres sous-composants) avant
l'appel à la classe de base.

### Prise en charge de l'orientation

`rotateContainer(int32_t angle)` est le point d'entrée unique pour les changements d'orientation. Il :
1. applique `lv_obj_set_style_transform_rotation` sur `container_` ;
2. appelle `virtual_buttons_->updateOrientation(angle)` afin que les zones de détection des boutons
   tournent également.

L'`UIManager` émet une notification de changement d'orientation ; le callback enregistré de l'écran
concret appelle `rotateContainer`.

---

## CircularMenuScreen

**Fichier :** `main/display/screens/circular_menu_screen.h`

### Objectif

`CircularMenuScreen` ajoute un `CircularMenuComponent` au-dessus de `GenericScreen`. C'est la base de
tout écran présentant un menu radial — des sections disposées autour d'un disque central — où
l'utilisateur navigue en tournant un encodeur physique ou en faisant glisser une poignée tactile (sur
les versions tactiles uniquement).

Utilisé par : `main_screen`, `settings_screen` (variantes CNC).

### Constructeur

```cpp
CircularMenuScreen(
    lv_obj_t*                    parent,
    ESP3DScreenType              host_screen,
    const circular_menu_conf_t&  menu_config,      // sections, callbacks, geometry
    const virtual_button_conf_t  button_configs[],
    void*                        user_data,
    int32_t                      angle = 0
);
```

`menu_config` (type `circular_menu_conf_t`) contient :
- un tableau de descripteurs `SectionData` — un par part de camembert — décrivant chacun son image
  d'icône, un libellé traduisible, l'état activé/désactivé, la sensibilité au verrouillage et les
  callbacks `on_press`/`on_release` ;
- des indications de géométrie (rayon extérieur, rayon intérieur) utilisées lors de la disposition des
  icônes et des arcs.

### Interface publique

| Méthode | Description |
|---|---|
| `getCircularMenu() const` | Renvoie le `CircularMenuComponent` possédé. |
| `showMenu()` | Délègue à `CircularMenuComponent::showMenu()` — rend le menu visible. |
| Redéfinition de `prepareForDestruction()` | Appelle `circular_menu_->prepareForDestruction()` puis la classe de base. |

Les écrans concrets accèdent à `getCircularMenu()` pour :
- mettre à jour les icônes de sections (`update_section_icon`) ;
- mettre à jour les couleurs de sections et les modes de couleur (`update_section_color_and_mode`) ;
- simuler une sélection de section programmatique (`simulate_click` / `releaseSection`) ;
- activer le focus de l'encodeur sur un index de sous-mode spécifique (`enableEncoderFor`).

### Interaction encodeur et tactile

`CircularMenuComponent` hérite de `RotaryBaseComponent`. À chaque événement d'encodeur, la classe de base
accumule les pas avec rebond, puis pilote `processEncoderStep` dans `CircularMenuComponent`,
qui appelle `navigateToNextSection` pour déplacer l'arc en surbrillance dans le sens horaire ou antihoraire.

Sur les versions destinées uniquement au tactile (`!ESP3D_HARDWARE_ENCODER_FEATURE`), le composant crée un objet
de poignée de glissement sur le disque central. La faire glisser calcule un angle polaire absolu, le projette
sur la part la plus proche via `getSectionAtAngle`, et sélectionne cette section directement — il n'y a aucune
accumulation de pas dans ce chemin. La poignée revient à la section sélectionnée au relâchement via
`updateHandlePosition`.

La dernière section sélectionnée pour chaque `ESP3DScreenType` est conservée à travers les transitions d'écran dans
le vecteur statique `menu_memories_` (recherche linéaire simple indexée sur `screen_id`). À la construction,
`determineInitialSection()` restaure la sélection persistée.

---

## ListMenuScreen

**Fichier :** `main/display/screens/list_menu_screen.h`

### Objectif

`ListMenuScreen` ajoute un `ListMenuComponent` au-dessus de `GenericScreen`. C'est la base de tout écran
affichant une liste défilante et sélectionnable — entrées de paramètres, codes de langue, débits, noms de
fichiers, etc.

Utilisé par : `baudrate_screen`, `polling_screen`, `screen_timeout_screen`,
`output_selection_screen`, `languages_screen`, `files_screen` (variantes grbl / grblhal / fluidnc),
`macros_screen`, `settings_list_screen`, `wifi_scan_screen`, `scan_bt_screen`,
`server_scan_screen`.

### Constructeur

```cpp
ListMenuScreen(
    lv_obj_t*               parent,
    ESP3DScreenType         host_screen,
    const char*             title_text,            // header label
    const void*             items,                 // opaque pointer to item array
    uint32_t                item_count,
    uint32_t                item_size,             // sizeof(item type)
    void (*display_cb)(lv_obj_t*, const void*, void*, void*),  // render one row
    void (*click_cb)(const void*, void*, void*),               // handle row tap
    const virtual_button_conf_t button_configs[],
    int32_t                 initial_selection = -1,
    void*                   user_data = nullptr,
    int32_t                 angle = 0
);
```

La liste stocke un pointeur **avec effacement de type** vers le tableau d'éléments de l'appelant et le recast via
l'arithmétique sur `item_size`. Cela permet au composant de gérer tout type d'élément plain-old-data sans
templates. Le composant n'est pas responsable de la durée de vie de `items` ; l'écran propriétaire doit maintenir
le tableau en vie.

`display_cb` reçoit `(lv_obj_t* node_container, const void* item, void* list_ptr, void* user_data)`.
Les implémentations appellent les utilitaires de style de `UIManager` (`applyListNodeStyle`, `applyLabelStyle`,
etc.) pour afficher le contenu de la ligne.

`click_cb` reçoit `(const void* item, void* list_ptr, void* user_data)` et est appelé par
`ListMenuComponent` lorsqu'une ligne est touchée ou confirmée par une pression sur l'encodeur.

### Interface publique

| Méthode | Description |
|---|---|
| `getListMenu() const` | Renvoie le `ListMenuComponent` possédé. |
| `prepareForDestruction()` override | Appelle `list_menu_->prepareForDestruction()` puis la classe de base. |

Les écrans concrets accèdent à `getListMenu()` pour :
- Naviguer par programme : `move_to_index`, `move_up`, `move_down`.
- Rafraîchir le contenu après une mise à jour de données asynchrone : `updateItemList`, `refresh_visible_items`.
- Annoter les lignes : `tagListNodeStatusColor`, `tagListNodeNonSelectable` (via `UIManager`).
- Configurer la zone d'action facultative du pied de page : `setFooterActionZoneEnabled` (utilisée par
  `macros_screen` et `files_screen` pour fournir un interrupteur émulé par le tactile).
- Intercepter les mouvements de l'encodeur à des fins autres que la navigation : `setEncoderInterceptCallback`
  (utilisée par `macros_screen` pour prendre en charge le mode de réordonnancement par glissement).
- Mettre à jour le texte du pied de page (symbole du mode actuel) : `update_footer_text`.

### Interaction encodeur et tactile

`ListMenuComponent` hérite de `RotaryBaseComponent`. `processEncoderStep` déplace la sélection d'un élément vers
le haut (pas antihoraire) ou vers le bas (pas horaire). Lorsque la sélection atteint l'une des limites et que
`needs_scrolling()` vaut vrai, la fenêtre visible glisse pour garder l'élément sélectionné à l'écran.

Le bouton DOWN intégré au pied de page fournit une navigation tactile équivalente à un pas d'encodeur vers le bas.
Lorsque `setFooterActionZoneEnabled` est appelé avec `switch_cycle_count >= 2`, la zone de pied de page gauche est
câblée comme émulateur d'interrupteur tactile via
`VirtualButtonsComponent::attachSwitchEmulation`, produisant les mêmes événements `LV_EVENT_SWITCH_RELEASED`
qu'un interrupteur physique, sans aucune modification du gestionnaire d'événements de l'écran consommateur.

Un callback facultatif d'interception d'encodeur (`setEncoderInterceptCallback`) permet à un écran de consommer
les événements d'encodeur avant la navigation par défaut — par exemple pour déplacer des éléments vers le haut ou
vers le bas dans un mode de réordonnancement — et de renvoyer `true` pour supprimer le défilement normal.

---

## Flux de données

### Flux de création d'écran

```mermaid
flowchart TD
    A["create() de l'écran concret appelé\np. ex. baudrate_screen::create"] --> B{Quelle disposition ?}
    B -->|liste| C["new ListMenuScreen(parent, host, title, items, cb…)"]
    B -->|circulaire| D["new CircularMenuScreen(parent, host, menu_config…)"]
    B -->|personnalisé| E["new GenericScreen(parent, host, button_configs…)"]

    C --> F["Constructeur de GenericScreen\ncrée screen_ + container_\ncrée VirtualButtonsComponent\ns'enregistre auprès de UIManager"]
    D --> F
    E --> F

    C --> G["Constructeur de ListMenuComponent\ncrée la barre de titre · la liste de nœuds virtuels · le pied de page"]
    D --> H["Constructeur de CircularMenuComponent\ncrée les arcs · les icônes · le libellé central · les sections"]

    F --> I{"isValid()?"}
    G --> I
    H --> I
    I -->|false| J["esp3d_log_e - abandon"]
    I -->|true| K["Applique les styles · enregistre les abonnements aux valeurs\ncharge les données initiales"]
    F --> L["lv_screen_load (sans animation)\npuis lv_obj_del(old screen) - synchrone"]
```

### Routage des entrées

```mermaid
flowchart LR
    subgraph Hardware
        HW_BTN[GPIO Buttons]
        HW_ENC[Rotary Encoder]
        HW_SW[Switch / Potentiometer]
    end
    subgraph LVGL Touch
        TOUCH[Touch Panel Events]
    end

    HW_BTN --> VBC[VirtualButtonsComponent\non_button_event]
    TOUCH --> VBC
    HW_ENC --> RBC[RotaryBaseComponent\nprocessEncoderStep]
    HW_SW --> VBC

    VBC -->|on_press / on_release| SCR_CB["Screen callback\ne.g. onBackButtonRelease\nonOKButtonPress"]

    RBC -->|CircularMenuScreen| CMC_NAV["CircularMenuComponent\nnavigateToNextSection"]
    RBC -->|ListMenuScreen| LMC_NAV["ListMenuComponent\nmove_up / move_down"]

    CMC_NAV --> ARC["Update arc highlight\n+ center label"]
    LMC_NAV --> RENDER["Refresh visible\nnode rows"]
```

### Destruction sécurisée en deux phases

```mermaid
sequenceDiagram
    participant CB as Callback d'événements
    participant Screen as AnyScreen
    participant VBC as VirtualButtonsComponent
    participant CMC_LMC as Composant CircularMenu / ListMenu
    participant Timer1 as cleanup_timer_cb
    participant Timer2 as transition_timer_cb
    participant LVGL

    CB->>Timer1: lv_timer_create(cleanup_timer_cb, 0 ms)

    Timer1->>Screen: prepareForDestruction()
    Screen->>CMC_LMC: prepareForDestruction()
    CMC_LMC-->>Screen: (événements encodeur + tactile désormais bloqués)
    Screen->>VBC: prepareForDestruction()
    VBC-->>Screen: (événements des boutons désormais bloqués)
    Screen-->>Screen: is_prepared_for_destruction_ = true
    Timer1->>Timer2: lv_timer_create(transition_timer_cb, 50 ms)

    Timer2->>LVGL: createScreen(target) → new GenericScreen
    Note over LVGL: constructeur : lv_screen_load(new) (sans animation),<br/>puis lv_obj_del(old screen) de manière synchrone
    LVGL->>Screen: LV_EVENT_DELETE → onScreenDestroy() → delete instance
```

> **Règle critique :** N'appelez jamais `lv_obj_del()` sur un écran depuis l'intérieur d'un callback d'événement LVGL.
> Reportez toujours l'appel via un timer. Voir [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md).

### Détail de la destruction de CircularMenuScreen

```mermaid
sequenceDiagram
    participant CMS as CircularMenuScreen
    participant GS as GenericScreen (base)
    participant CMC as CircularMenuComponent
    participant VBC as VirtualButtonsComponent

    Note over CMS: prepareForDestruction() override
    CMS->>CMC: prepareForDestruction()
    CMC-->>CMS: done
    CMS->>GS: GenericScreen::prepareForDestruction()
    GS->>VBC: prepareForDestruction()
    VBC-->>GS: done

    Note over CMS: ~CircularMenuScreen() destructor
    CMS->>CMC: delete circular_menu_
    CMC->>CMC: destroys arcs, icons, click zones
    CMS->>GS: ~GenericScreen()
    GS->>VBC: delete virtual_buttons_
    GS->>GS: lv_obj_del(screen_)
```

---

## Modèles courants

### Déconstruction d'écran en deux phases

Tous les écrans suivent ce modèle ; ne supprimez jamais un écran de manière synchrone depuis un callback :

```
[user action callback]
  → lv_timer_create(cleanup_timer_cb, 0 ms)   // leave the callback context

[cleanup_timer_cb]
  → prepareForDestruction()          // blocks all further events
  → lv_timer_create(transition_timer_cb, 50 ms)

[transition_timer_cb]
  → createScreen(target)
      → new GenericScreen: lv_screen_load(new)   // no animation
                           lv_obj_del(old)        // synchronous → old onScreenDestroy()
```

### `is_prepared_for_destruction_`

`GenericScreen` ainsi que chaque composant (`VirtualButtonsComponent`, `CircularMenuComponent`,
`ListMenuComponent`) maintiennent leur propre indicateur `is_prepared_for_destruction_`. Les vérifications de
garde en tête de chaque gestionnaire d'événements (`isPreparedForDestruction()`) empêchent les use-after-free
provenant d'événements déjà mis en file dans le pipeline d'événements LVGL au moment où la déconstruction a
commencé.

### `transition_in_progress_` (statique)

Déclarée `protected` dans `GenericScreen` et partagée par tous les écrans concrets. Tout code susceptible de
déclencher une nouvelle transition d'écran vérifie d'abord cet indicateur et abandonne s'il est défini. Cela
empêche les transitions réentrantes pendant que le constructeur de `GenericScreen` charge le nouvel écran et
supprime l'ancien.

### Enregistrement auprès de UIManager

Le constructeur appelle `UIManager::registerScreen(host_screen, screen_)` et les composants appellent
`UIManager::registerComponent(host_screen, component_type, this)`. `UIManager` les stocke dans deux tables
`unordered_map` indexées sur `ESP3DScreenType` et `ComponentType`. Les gestionnaires d'événements statiques qui
doivent atteindre le composant actif utilisent `UIManager::getComponent(...)` au lieu de capturer des pointeurs
`this` bruts, qui sont dangereux dès qu'une transition a commencé.

---

## Dépendances

```mermaid
graph LR
    SBI[screen_base_infrastructure]

    subgraph ui_components
        VBC[VirtualButtonsComponent]
        CMC[CircularMenuComponent]
        LMC[ListMenuComponent]
        RBC[RotaryBaseComponent]
    end

    subgraph ui_core
        UIM["UIManager\nThemeStyles · ThemeColors · ThemeTimes"]
        EST[Enum ESP3DScreenType]
        RES[esp3d_resources]
    end

    subgraph platform
        LVGL["LVGL\nlv_obj_t · lv_event_t · lv_timer_t"]
        LOG["esp3d_log\nesp3d_log_e · esp3d_log"]
    end

    SBI --> VBC
    SBI --> CMC
    SBI --> LMC
    SBI --> UIM
    SBI --> EST
    SBI --> LVGL
    SBI --> LOG
    CMC --> RBC
    LMC --> RBC
```

| Dépendance | Rôle |
|---|---|
| `VirtualButtonsComponent` | Bande de boutons physiques et émulés affichée en bas de l'écran ; gérée par `GenericScreen`. Voir [ui_components.md](ui_components.md). |
| `CircularMenuComponent` | Sélecteur de sections radial avec navigation par encodeur et par glissement tactile ; géré par `CircularMenuScreen`. Voir [ui_components.md](ui_components.md). |
| `ListMenuComponent` | Liste défilante avec titre, pied de page et navigation par encodeur ; gérée par `ListMenuScreen`. Voir [ui_components.md](ui_components.md). |
| `RotaryBaseComponent` | Accumulateur et répartiteur de pas d'encodeur thread-safe ; base des deux composants de menu. Voir [ui_components.md](ui_components.md). |
| `UIManager` | Registre global des écrans et composants actifs ; source des callbacks d'orientation, de thème et de langue. Voir [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md). |
| `ThemeStyles` | Pool `lv_style_t` partagé initialisé une fois par thème, référencé par tous les utilitaires d'application de style. Voir [ui_style_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md). |
| `ESP3DScreenType` | Enum identifiant chaque écran ; clé dans les registres de `UIManager`. |
| LVGL | Toute la création d'objets, la mise en forme, l'animation et la remise des événements. |
| `esp3d_log` | Journalisation structurée du débogage et des erreurs ; les macros sont exclues à la compilation dans les builds de production. Voir [esp3d_log_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md). |

## Utilisé par

Les groupes de modules suivants construisent leurs écrans concrets sur cette infrastructure :

- **`modal_dialog_screens`** — `input_screen`, `message_box_screen` (utilisent `GenericScreen`
  directement via une disposition clavier/modale personnalisée, voir [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)).
- **`network_scan_screens`** — `wifi_scan_screen`, `scan_bt_screen`, `server_scan_screen`
  (utilisent `ListMenuScreen`).
- **`settings_selection_screens`** — `baudrate_screen`, `polling_screen`,
  `screen_timeout_screen`, `output_selection_screen`, `languages_screen` (utilisent `ListMenuScreen`).
- **`connection_status_screen`** — utilise `GenericScreen` directement pour sa disposition
  limitée à l'état.
- **`system_lifecycle_screens`** — `splash_screen`, `update_screen` (utilisent `GenericScreen`).
- **`cnc_shared`** — `main_screen`, `settings_screen` utilisent `CircularMenuScreen` ; `jog_screen`,
  `status_screen`, `macros_screen`, `settings_list_screen` utilisent `ListMenuScreen` ; voir
  [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) pour la couche d'intégration CNC.
- **`fluidnc_module`**, **`grbl_module`**, **`grblhal_module`** — écrans spécifiques au firmware
  (`files_screen`, `probe_screen`, `change_tool_screen`) construits sur `ListMenuScreen` et
  `GenericScreen`.

---

## Contraintes de threading LVGL

> ⚠️ **LVGL s'exécute exclusivement sur le Core 1** (la `tft_ui_task`). Toutes les opérations sur
> `lv_obj_t*` — y compris la construction, la mise à jour et la suppression des écrans — doivent
> avoir lieu sur cette tâche.

| Règle | Justification |
|---|---|
| Ne jamais appeler `lv_obj_del()` dans un callback d'événement | LVGL parcourt encore l'arbre d'objets; la suppression provoque une corruption |
| Toujours différer la destruction à un `lv_timer` | Garantit l'exécution une fois le cycle de distribution LVGL en cours terminé |
| Appeler `prepareForDestruction()` avant le déclenchement de tout timer | Empêche les callbacks en cours d'accéder à un écran partiellement détruit |
| Ne pas construire d'objets d'écran depuis le Core 0 | Les données transmises par les tâches du Core 0 doivent passer par les abonnements `ESP3DValues` distribués à la tâche LVGL |

Voir [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) pour le modèle de threading complet et
[screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) pour le modèle canonique de
transition basé sur les timers.

---

## Considérations relatives à la mémoire

Ce module cible un ESP32 fortement limité en RAM (aussi peu que ~10 KB de tas libre en mode
Bluetooth) :

- **`GenericScreen`** alloue un seul `VirtualButtonsComponent`. Les configurations de boutons
  (`virtual_button_conf_t[BUTTONS_NB]`) sont de petits tableaux de taille fixe — aucune croissance
  dynamique.
- **`CircularMenuScreen`** alloue un seul `CircularMenuComponent`, qui alloue en interne les
  tableaux `click_zones[]` et `icons[]` dimensionnés selon le nombre de sections. Utilisez le
  nombre minimum de sections nécessaire.
- **`ListMenuScreen`** alloue un seul `ListMenuComponent`, qui utilise une **liste chaînée à
  défilement virtuel** — seules les lignes visibles (`visible_lines_`) sont instanciées comme
  objets LVGL, quel que soit `item_count`. C'est critique pour les listes comportant de nombreuses
  entrées (explorateur de fichiers, liste des langues, etc.).
- Tous les constructeurs définissent `is_valid_ = false` par défaut et ne le passent à `true` qu'en
  cas de succès complet. **Vérifiez toujours `isValid()` après la construction** avant d'accéder à
  un quelconque membre.

Pour des recommandations sur la fragmentation du tas, voir [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md).

---

## Documentation associée

| Document | Relation |
|---|---|
| [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | Système d'écrans global : UIManager, types d'écrans, cycle de vie complet |
| [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) | Modèles canoniques de transition sûre basée sur les timers; détail de la séquence de nettoyage |
| [ui_components.md](ui_components.md) | `VirtualButtonsComponent`, `CircularMenuComponent`, `ListMenuComponent`, `RotaryBaseComponent` |
| [ui_style_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) | Architecture de `ThemeStyles`, fonctions `apply*`, inventaire des styles par écran |
| [Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) | Intégration de l'encodeur physique, des boutons, du potentiomètre et des commutateurs |
| [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Guide de la fragmentation du tas; règles d'allocation pour les builds contraints |
| [theme_palette.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) | Jetons de couleur (constantes `ESP3D_*`) référencés par `ThemeStyles` |
| [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | Intégration CNC qui pilote les mises à jour du contenu des écrans |
