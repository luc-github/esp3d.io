---
title: "Module FluidNC — Composant de statut de connexion"
---

# Module FluidNC — Composant de statut de connexion

## Introduction

Le module `fluidnc_module_connection_status` définit un **widget d'interface LVGL compact et cliquable** qui reflète en continu l'état de connexion en direct entre le boîtier de commande et le contrôleur CNC FluidNC. Il affiche une icône (ou un indicateur animé) dans un coin de n'importe quel écran hôte et navigue vers [`connection_status_screen`](connection_status_screen.md) lorsque l'utilisateur y appuie.

**Fichier source :** `main/display/cnc/fluidnc/components/connection_status.h`

> **Composants similaires :** Des variantes structurellement identiques existent pour les autres firmwares CNC pris en charge :
> - Grbl — `main/display/cnc/grbl/components/connection_status.h`
> - GrblHAL — `main/display/cnc/grblhal/components/connection_status.h`
>
> Les trois partagent la même API publique et le même comportement ; seule l'analyse du statut propre au firmware diffère dans leurs implémentations `.cpp`.

---

## Aperçu de l'architecture

```mermaid
graph TD
    subgraph FluidNC_Module["fluidnc_module (interface spécifique à FluidNC)"]
        CSC["ConnectionStatusComponent\n(connection_status.h)"]
        CTC["change_tool_screen.cpp"]
        FS["files_screen.cpp"]
        PS["probe_screen.cpp"]
    end

    subgraph CommonScreens["Écrans communs"]
        CSS["connection_status_screen\n(connection_status_screen.h/.cpp)"]
    end

    subgraph CorePlatform["Plateforme centrale"]
        V["ESP3DValues\n(esp3d_values.h)"]
        ST["ESP3DScreenType\n(esp3d_screen_type.h)"]
    end

    subgraph LVGL["LVGL (cœur 1 - thread UI)"]
        LObj["objets lv_obj_t\n(img, spinner, click_container,\npress_circle)"]
        LTimer["lv_timer_t\n(minuterie de transition d'écran)"]
    end

    CSC -->|"s'abonne au statut du transport et du serveur"| V
    V -->|"callback : static_on_status_update"| CSC
    CSC -->|"créée au clic"| LTimer
    LTimer -->|"open_status_screen_cb"| CSS
    CSC -->|"crée / gère"| LObj
    CSS -.->|"return_screen"| ST
    CTC & FS & PS -->|"intègre"| CSC
```

Le composant est un **sous-widget intégré** — les écrans hôtes (change_tool, files, probe) l'instancient directement, en passant leur propre `lv_obj_t*` comme parent. Il ne s'agit pas d'un écran complet ; il se superpose à l'écran qui a actuellement le focus.

---

## Types de composants

### `ConnectionStatusConfig`

Une structure de configuration de données simples passée au composant à la construction (et modifiable à l'exécution via `updateConfig()`).

```cpp
struct ConnectionStatusConfig {
    lv_align_t align = LV_ALIGN_TOP_RIGHT;          // LVGL alignment anchor
    int32_t    x_offset = 0;                         // Pixel offset from anchor (X)
    int32_t    y_offset = 0;                         // Pixel offset from anchor (Y)
    ESP3DScreenType return_screen = ESP3DScreenType::main; // Where to go after connection_status_screen closes
    void (*prepare_parent_screen_destruction)(void) = nullptr; // Optional teardown hook
};
```

| Champ | Rôle |
|---|---|
| `align` | Constante d'alignement LVGL — par défaut dans le coin supérieur droit |
| `x_offset` / `y_offset` | Ajuste finement la position en pixels par rapport à l'ancre |
| `return_screen` | L'écran à restaurer lorsque l'utilisateur ferme l'écran de statut de connexion |
| `prepare_parent_screen_destruction` | Callback invoqué juste avant la destruction de l'écran hôte lors d'une transition de navigation |

---

### `ConnectionStatusComponent`

La classe du widget. Elle possède l'arborescence d'objets LVGL de l'indicateur et gère l'ensemble du cycle de vie des abonnements et des minuteries.

#### API publique

| Méthode | Description |
|---|---|
| `ConnectionStatusComponent(parent, host_screen, config, angle)` | Constructeur — crée les objets LVGL, s'abonne aux callbacks de valeurs, définit l'état visuel initial |
| `~ConnectionStatusComponent()` | Destructeur — désabonne les callbacks (si ce n'est déjà fait), supprime les objets LVGL |
| `updateOrientation(angle)` | Repositionne l'indicateur lorsque l'écran tourne (0°, 90°, 180°, 270°) |
| `updatePosition(align, x, y)` | Déplace l'indicateur vers une nouvelle ancre sans le reconstruire |
| `updateConfig(config)` | Remplace la configuration complète à l'exécution |
| `prepareForDestruction()` | Se désabonne de `ESP3DValues` et marque un drapeau ; peut être appelé en toute sécurité dans un callback d'événement LVGL |
| `isValid()` | Retourne `true` si la construction a réussi et que le composant est opérationnel |
| `get_x_position(get_orientation)` | Aide statique — retourne le décalage X correct pour l'orientation actuelle ou une orientation par défaut |
| `get_y_position(get_orientation)` | Aide statique — décalage Y |
| `get_alignment(get_orientation)` | Aide statique — `lv_align_t` pour l'orientation actuelle |
| `getHostScreen()` | Statique — retourne quel type d'écran possède actuellement le composant |

---

## Hiérarchie des objets LVGL

```mermaid
graph TD
    parent["parent lv_obj_t\n(racine de l'écran hôte)"]
    cc["click_container_\n(lv_obj_t - transparent, dimensionné pour la cible tactile)"]
    img["img_\n(lv_img - icône de statut)"]
    spinner["spinner_\n(lv_spinner - affiché pendant l'état 'T')"]
    pc["press_circle_\n(lv_obj - retour visuel d'appui)"]

    parent --> cc
    cc --> img
    cc --> spinner
    cc --> pc
```

- **`click_container_`** — un conteneur invisible, dimensionné pour le tactile, enregistré auprès du callback `LV_EVENT_CLICKED`. Le dimensionner plus grand que l'icône garantit une cible tactile confortable sur les petits écrans.
- **`img_`** — affiche l'image de l'icône d'état provenant de la partition `ui_resources`.
- **`spinner_`** — un spinner LVGL animé, rendu visible uniquement lorsque l'état est **connecting** (`T`).
- **`press_circle_`** — un cercle translucide qui clignote brièvement lorsque l'utilisateur appuie, fournissant un retour tactile.

---

## Modèle d'état de connexion

Le composant suit **deux caractères d'état indépendants** — l'un pour la couche de transport, l'autre pour le serveur CNC — et les fusionne en un seul état affiché.

```mermaid
stateDiagram-v2
    [*] --> Unknown : initial (both = '?')

    Unknown --> RadioOff       : transport = '.'
    Unknown --> Connecting     : transport = 'T' or server = 'T'
    Unknown --> AuthFailed     : server = 'A'
    Unknown --> Connected      : server = 'C'

    RadioOff --> Connecting    : transport changes to 'T'
    Connecting --> Connected   : server = 'C'
    Connecting --> AuthFailed  : server = 'A'
    Connecting --> Unknown     : transport or server resets to '?'
    Connected --> Unknown      : server != 'C'
    Connected --> Connecting   : server = 'T'
    AuthFailed --> Connecting  : retrying

    Connected : C - Full control\nIcon: connected\nSpinner: hidden
    Connecting : T - Connecting\nIcon: hidden\nSpinner: visible
    AuthFailed : A - Auth failed\nIcon: warning\nSpinner: hidden
    RadioOff : dot - Radio off\nIcon: radio-off\nSpinner: hidden
    Unknown : ? - Disconnected\nIcon: disconnected\nSpinner: hidden
```

### Référence des caractères de statut

| Caractère | Sémantique | Visuel |
|------|----------|--------|
| `?` | Déconnecté / aucun signal | Icône déconnecté |
| `.` | Radio désactivée (WiFi/BT désactivé) | Icône radio désactivée |
| `T` | Transport ou serveur en cours de connexion | Indicateur animé |
| `A` | Échec de l'authentification | Icône d'avertissement |
| `C` | Connecté — contrôle CNC complet | Icône connecté |

La méthode privée `compute_display_state()` fait correspondre la combinaison de `_transport_status_` et `_server_status_` à un seul code d'état `uint8_t`, que `update_connection_status()` utilise ensuite pour sélectionner le visuel LVGL correct.

---

## Flux de données — Mise à jour du statut

```mermaid
sequenceDiagram
    participant Transport as Transport de communication<br/>(série / BLE / socket / USB)
    participant Values as ESP3DValues
    participant Static as static_on_status_update()
    participant Instance as on_status_update() [instance]
    participant LVGL as LVGL thread UI (cœur 1)

    Transport->>Values: set_value(transport_status_index, "T")
    Values->>Static: invoque le callback abonné
    Static->>Instance: délègue à l'instance actuelle
    Instance->>Instance: met à jour _transport_status_\nou _server_status_
    Instance->>Instance: compute_display_state()
    Instance->>LVGL: update_connection_status(state)\naffiche/masque img_, spinner_, press_circle_
```

**Pourquoi des callbacks statiques ?** `ESP3DValues::subscribe()` accepte un pointeur de fonction simple (`callbackFunctionPtr_t`). Les pointeurs de fonctions membres non statiques de C++ ne sont pas compatibles avec les pointeurs de fonctions simples. Le wrapper statique `static_on_status_update` détient une référence vers l'instance courante via `host_screen_static_`, faisant le lien entre les deux mondes tout en gardant l'état de l'instance privé.

---

## Flux de transition clic → écran

```mermaid
sequenceDiagram
    actor User
    participant CC as click_container_ (LVGL)
    participant on_click as on_click_event() [static]
    participant Timer as lv_timer (one-shot)
    participant OpenCB as open_status_screen_cb() [static]
    participant CSS as connection_status_screen::create()

    User->>CC: tap
    CC->>on_click: LV_EVENT_CLICKED
    on_click->>on_click: store config in pending_config_\ncall prepare_parent_screen_destruction (if set)
    on_click->>Timer: lv_timer_create(open_status_screen_cb, 0ms, 1-shot)
    Note over Timer: deferred to next LVGL tick\nsafe: avoids destroying objects inside callback
    Timer->>OpenCB: fires on next tick
    OpenCB->>CSS: connection_status_screen::create(config)
    CSS-->>User: Connection Status Screen shown
```

> **Règle de sécurité LVGL :** Les objets d'écran ne doivent jamais être détruits *à l'intérieur* d'un callback d'événement — le faire risque un use-after-free au sein du même cycle de dispatch LVGL. La minuterie à usage unique reporte le changement d'écran au tick suivant, ce qui constitue le schéma sûr établi dans l'ensemble de cette base de code. Voir [`screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) pour la justification complète.

---

## Prise en charge de l'orientation

Le boîtier de commande peut être monté dans l'une des quatre orientations. Le composant le prend en charge via:

- **`updateOrientation(angle)`** — appelé par l'écran hôte lorsque l'encodeur ou les paramètres modifient l'angle d'affichage.
- **Aides statiques** (`get_x_position`, `get_y_position`, `get_alignment`) — permettent aux écrans hôtes d'interroger le placement correct *avant* la construction du composant, afin que le `ConnectionStatusConfig` initial soit déjà correct pour l'orientation.

```mermaid
flowchart LR
    OS["Réglage d'orientation\n(0° / 90° / 180° / 270°)"]
    GH["get_alignment()\nget_x_position()\nget_y_position()"]
    Config["ConnectionStatusConfig\n.align / .x_offset / .y_offset"]
    CSC["ConnectionStatusComponent\nconstructor or updatePosition()"]

    OS --> GH --> Config --> CSC
```

---

## Lifecycle

```mermaid
flowchart TD
    A([Host Screen Creates Component]) --> B[Constructor\ncreate LVGL objects\nsubscribe ESP3DValues]
    B --> C{isValid?}
    C -- No --> ERR([Component inert\nis_valid_ = false])
    C -- Yes --> D[Running\nReceives status callbacks\nHandles tap events]
    D --> E[prepareForDestruction\nunsubscribe callbacks\nset flag]
    E --> F[Destructor\ndelete LVGL objects]
    F --> G([Destroyed])
```

`prepareForDestruction()` est volontairement séparé du destructeur afin que les écrans hôtes puissent l'appeler en toute sécurité pendant les callbacks d'événements LVGL, avant l'exécution du destructeur C++. Cette destruction en deux phases évite les invocations de callbacks obsolètes après que l'écran conteneur a commencé sa destruction.

---

## Membres statiques — Justification de la conception

Trois membres sont `static` dans la classe :

| Membre statique | Rôle |
|---|---|
| `host_screen_static_` | Identifie quel `ESP3DScreenType` possède actuellement le composant ; utilisé par le callback statique pour acheminer les mises à jour vers la bonne instance |
| `screen_timer_` | Conserve la poignée de minuterie à usage unique en attente ; empêche une double création si l'utilisateur appuie rapidement |
| `pending_config_` | Stocke la configuration capturée au moment du clic afin que `open_status_screen_cb` puisse la lire après que l'instance a éventuellement été détruite |

Un seul `ConnectionStatusComponent` est actif par écran à la fois, c'est pourquoi ceux-ci peuvent être statiques en toute sécurité.

---

## Dépendances

| Dépendance | Ce qu'elle fournit |
|---|---|
| `esp3d_values.h` ([module ESP3DValues](values.md)) | Bus de valeurs observables — `subscribe()` / `unsubscribe()`, délivre les mises à jour du statut du transport et du serveur |
| `screens/esp3d_screen_type.h` | Enumération `ESP3DScreenType` identifiant tous les écrans navigables |
| `connection_status_screen.h/.cpp` ([Écrans communs](connection_status_screen.md)) | La superposition plein écran ouverte au toucher ; accepte un `ConnectionStatusScreenConfig` portant `return_screen` |
| LVGL (`lvgl.h`) | Boîte à outils de widgets — `lv_obj_t`, `lv_img`, `lv_spinner`, `lv_timer`, système d'événements |

## Exemple d'intégration

```cpp
// Inside a FluidNC host screen's create() function:

ConnectionStatusConfig cs_config;
cs_config.align          = ConnectionStatusComponent::get_alignment();
cs_config.x_offset       = ConnectionStatusComponent::get_x_position();
cs_config.y_offset       = ConnectionStatusComponent::get_y_position();
cs_config.return_screen  = ESP3DScreenType::main;
cs_config.prepare_parent_screen_destruction = myScreen::prepareForDestruction;

auto* cs_component = new ConnectionStatusComponent(
    screen_obj,                 // parent lv_obj_t*
    ESP3DScreenType::main,      // host screen identity
    cs_config,
    current_orientation_angle   // int32_t degrees
);

if (!cs_component->isValid()) {
    delete cs_component;
    // handle error
}
```

Lors de la destruction de l'écran :

```cpp
// Safe to call from inside an LVGL event callback:
cs_component->prepareForDestruction();
// Destructor runs when the object goes out of scope or is deleted.
```

---

## Modifications a14

- **Aucune exception émise par le constructeur.** Les appelants utilisent `new (std::nothrow)` et vérifient `isValid()` ; une exception atteindrait `std::terminate`. En cas d'échec, le constructeur s'arrête plus tôt et annule ce qu'il a déjà fait (enregistrement des composants dans `ui_manager`, abonnements aux valeurs), et `is_valid_` n'est défini qu'une fois la construction entièrement réussie. Le destructeur saute alors `prepareForDestruction()` pour un composant partiellement construit.
- **`updateThemeColor()`** réapplique chaque couleur dépendante du thème : la bordure du cercle de pression (`ESP3D_ACCENT_SELECT_COLOR`), l'arc du spinner (`ESP3D_ACCENT_ACTIVE_COLOR`) et le recoloriage de l'état, recalculé à partir des caractères du transport / du serveur en cache (`compute_display_state()`). L'écran des paramètres l'appelle sur un aperçu de thème en direct et lorsqu'un thème est appliqué.
- Les couches radio n'écrivent `connection_status` / `server_status` que lorsque le radio est le lien CNC (`ESP3DNetwork::radioIsCncLink()`, voir [network.md](network.md)), donc avec un lien CNC série et WiFi pour l'accès distant, l'icône ne suit que le transport CNC.

---

## Documentation associée

| Document | Sujet |
|---|---|
| [`connection_status_screen.md`](connection_status_screen.md) | La superposition plein écran que ce composant ouvre au toucher |
| [`screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) | Modèles de transition d'écran sûrs (destruction basée sur un timer) |
| [`screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | Architecture globale des écrans / composants |
| [`values.md`](values.md) | Système observable `ESP3DValues` — comment fonctionnent les abonnements de statut |
| [`connection_management.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | Cycle de vie du transport et le modèle de statut `?` / `T` / `C` / `A` / `.` |
| [`fluidnc_module_change_tool.md`](fluidnc_module_change_tool.md) | Écran FluidNC voisin qui intègre ce composant |
| [`fluidnc_module_files.md`](fluidnc_module_files.md) | Écran FluidNC voisin qui intègre ce composant |
| [`fluidnc_module_probe.md`](fluidnc_module_probe.md) | Écran FluidNC voisin qui intègre ce composant |
