---
title: "grbl_module_connection_status"
---

# grbl_module_connection_status

## Introduction

`grbl_module_connection_status` est le **widget d'indicateur d'état de connexion** propre au firmware grbl. Il s'agit d'un composant LVGL compact et cliquable affiché dans le coin supérieur droit des écrans CNC. Le widget reflète l'état de connexion en direct entre le boîtier de commande et un contrôleur CNC grbl en combinant deux signaux d'état indépendants (couche de transport + couche serveur/application) au sein d'une seule icône, et ouvre l'écran complet [connection_status_screen](connection_status_screen.md) lorsque l'utilisateur appuie dessus.

**Fichier source :** `main/display/cnc/grbl/components/connection_status.h`

---

## Aperçu de l'architecture

Le composant se situe à l'intersection de la couche UI et du système de valeurs réactives. Il possède ses propres objets LVGL, s'abonne directement à `ESP3DValues` pour les mises à jour en direct, et délègue la gestion détaillée de la connexion à une vue plein écran dédiée.

```mermaid
graph TD
    subgraph grbl_module["grbl_module (UI_Framework_&_Screens)"]
        CSS[ConnectionStatusComponent\ngrbl/components/connection_status.h]
        CFG[ConnectionStatusConfig]
    end

    subgraph host_screens["Écrans hôtes (grbl)"]
        JS[jog_screen]
        SS[status_screen]
        PS[probe_screen]
        CTS[change_tool_screen]
        FS[files_screen]
    end

    subgraph common_screens["Écrans communs"]
        CSScreen[connection_status_screen\ncommon/screens/]
    end

    subgraph values["Core - ESP3DValues"]
        CV[connection_status\nESP3DValuesIndex]
        SV[server_status\nESP3DValuesIndex]
    end

    subgraph router["grbl_module_screen_router"]
        SR[esp3d_screen_type.cpp\ncreateScreen]
    end

    host_screens -->|"intègre (parent lv_obj_t*)"| CSS
    CSS -->|s'abonne| CV
    CSS -->|s'abonne| SV
    CSS -->|clic → timer → createScreen| SR
    SR -->|crée| CSScreen
    CFG -->|"configure"| CSS
    CSScreen -->|lit les mêmes valeurs| CV
    CSScreen -->|lit les mêmes valeurs| SV
```

---

## Diagramme des relations entre composants

```mermaid
classDiagram
    class ConnectionStatusConfig {
        +lv_align_t align = LV_ALIGN_TOP_RIGHT
        +int32_t x_offset = 0
        +int32_t y_offset = 0
        +ESP3DScreenType return_screen = main
        +void (*prepare_parent_screen_destruction)()
    }

    class ConnectionStatusComponent {
        +ConnectionStatusComponent(parent, host_screen, config, angle)
        +~ConnectionStatusComponent()
        +updateOrientation(angle) void
        +updatePosition(align, x, y) void
        +updateConfig(config) void
        +prepareForDestruction() void
        +isValid() bool
        +get_x_position(use_orientation) int32_t$
        +get_y_position(use_orientation) int32_t$
        +get_alignment(use_orientation) lv_align_t$
        +getHostScreen() ESP3DScreenType$
        -img_ lv_obj_t*
        -spinner_ lv_obj_t*
        -click_container_ lv_obj_t*
        -press_circle_ lv_obj_t*
        -is_valid_ bool
        -is_connection_ok_ bool
        -orientation_ int32_t
        -config_ ConnectionStatusConfig
        -_transport_status_ char
        -_server_status_ char
        -compute_display_state() uint8_t
        -update_connection_status(state) void
        -on_status_update(idx, value, action) bool
        -static_on_status_update(idx, value, action) bool$
        -on_click_event(e) void$
        -open_status_screen_cb(timer) void$
        -host_screen_static_ ESP3DScreenType$
        -screen_timer_ lv_timer_t*$
        -pending_config_ ConnectionStatusConfig$
    }

    class ESP3DValues {
        +subscribe(index, callback) bool
        +unsubscribe(index, callback) bool
        +get_value(index) const char*
    }

    ConnectionStatusConfig "1" --> "1" ConnectionStatusComponent : configures
    ConnectionStatusComponent --> ESP3DValues : subscribes to\nconnection_status\nserver_status
```

---

## Référence des états de connexion

Le composant suit deux caractères d'état indépendants, chacun fourni via `ESP3DValues` :

| `ESP3DValuesIndex`   | Caractère | Signification                                  |
|----------------------|-----------|------------------------------------------------|
| `connection_status`  | `U`       | Inconnu / initialisation                       |
| `connection_status`  | `T`       | Transport en cours de connexion (association WiFi, appairage BT…) |
| `connection_status`  | `C`       | Transport connecté                             |
| `connection_status`  | `?`       | Transport déconnecté / non configuré           |
| `connection_status`  | `.`       | Radio désactivée                               |
| `server_status`      | `T`       | Poignée de main serveur/application en cours   |
| `server_status`      | `C`       | Serveur connecté — contrôle CNC complet        |
| `server_status`      | `A`       | Échec de l'authentification                    |
| `server_status`      | `?`       | Serveur déconnecté                             |

La méthode privée `compute_display_state()` fusionne les deux caractères en un sélecteur d'icône `uint8_t` unique transmis à `update_connection_status()`. L'état affiché suit une **priorité au pire cas** : toute condition autre que `C` dans l'une des couches fait basculer l'indicateur dans un état dégradé. Ce n'est que lorsque le transport **et** le serveur sont tous les deux à `C` que le composant affiche une icône de connexion complète.

```mermaid
stateDiagram-v2
    direction LR

    [*] --> Unknown : init (_transport='?', _server='?')
    Unknown --> Connecting : transport ou serveur = 'T'
    Connecting --> Connected : les deux = 'C'
    Connecting --> Disconnected : délai dépassé / erreur
    Connected --> Disconnected : transport ou serveur ≠ 'C'
    Disconnected --> Connecting : tentative de reconnexion
    Connected --> AuthFailed : serveur = 'A'
    AuthFailed --> Connecting : nouvel essai
```

**Retour visuel pendant `Connecting` (`T`) :** l'objet LVGL `spinner_` est rendu visible ; il est masqué pour tous les autres états.

---

## Hiérarchie des objets LVGL

```mermaid
graph TD
    P["parent lv_obj_t*\n(screen container)"]
    CC["click_container_\n(transparent, clickable area)"]
    IMG["img_\n(status icon - varies by state)"]
    SP["spinner_\n(animated arc - visible when 'T')"]
    PC["press_circle_\n(visual press ripple)"]

    P --> CC
    CC --> IMG
    CC --> SP
    CC --> PC
```

- `click_container_` est dimensionné à la zone de l'icône et reçoit `LV_EVENT_CLICKED` → acheminé vers `on_click_event`.
- `img_` affiche l'icône d'état composite (connecté / déconnecté / échec d'authentification / radio désactivée).
- `spinner_` remplace l'icône par un arc animé pendant l'état `T` (connexion en cours).
- `press_circle_` fournit un retour de type appui tactile.

---

## Flux de données

```mermaid
sequenceDiagram
    participant FW as Firmware / couche de transport
    participant EV as ESP3DValues
    participant CSC as ConnectionStatusComponent
    participant LVGL as LVGL (Core 1)
    participant User as Utilisateur

    FW->>EV: set_value(connection_status, "T")
    EV->>CSC: static_on_status_update(connection_status, "T")
    CSC->>CSC: on_status_update() → _transport_status_='T'
    CSC->>CSC: compute_display_state()
    CSC->>LVGL: update_connection_status(state)\n→ afficher spinner_, masquer img_

    FW->>EV: set_value(server_status, "C")
    EV->>CSC: static_on_status_update(server_status, "C")
    CSC->>CSC: on_status_update() → _server_status_='C'
    CSC->>CSC: compute_display_state()
    CSC->>LVGL: update_connection_status(state)\n→ afficher img_ (icône connecté), masquer spinner_

    User->>LVGL: appui sur l'icône
    LVGL->>CSC: on_click_event(e)
    CSC->>LVGL: lv_timer_create(open_status_screen_cb)
    LVGL->>CSC: open_status_screen_cb(timer)
    CSC->>CSC: prepareForDestruction() sur l'écran hôte
    CSC->>LVGL: createScreen(connection_status)
```

**Note sur la sécurité des threads :** `static_on_status_update` est appelé depuis `ESP3DValues::handle()`, qui s'exécute sur la tâche LVGL (cœur 1). Tous les appels LVGL suivants dans le callback sont donc sûrs sans verrouillage supplémentaire. La transition d'écran basée sur un minuteur (`open_status_screen_cb`) reporte la création de l'écran au tick LVGL suivant — cela correspond au modèle de transition d'écran sûr prescrit dans [`docs/architecture/screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md).

---

## Cycle de vie de l'abonnement

```mermaid
flowchart TD
    A["ConnectionStatusComponent()\nconstructor"] --> B["esp3dXValues.subscribe\n(connection_status, static_on_status_update)"]
    B --> C["esp3dXValues.subscribe\n(server_status, static_on_status_update)"]
    C --> D["Widget live - updates rendered in-place"]
    D --> E{"User taps OR\nscreen about to close"}
    E -- "taps" --> F["on_click_event()\n→ lv_timer_create(open_status_screen_cb)"]
    F --> G["prepareForDestruction()\non host screen callback"]
    G --> H["open_status_screen_cb()\n→ createScreen(connection_status)"]
    E -- "screen destroy" --> I["prepareForDestruction()\n→ is_prepared_for_destruction_=true"]
    I --> J["~ConnectionStatusComponent()\n→ esp3dXValues.unsubscribe × 2"]
```

Le callback statique (`static_on_status_update`) délègue à la méthode d'instance `on_status_update` par l'intermédiaire du pointeur statique `host_screen_static_`. Comme `static_on_status_update` est enregistré comme callback d'abonnement, il reste valide même après des transitions d'écran intermédiaires — la garde `is_prepared_for_destruction_` empêche toute action sur un widget détruit.

---

## Référence de l'API publique

### `ConnectionStatusConfig`

```cpp
struct ConnectionStatusConfig {
    lv_align_t align = LV_ALIGN_TOP_RIGHT;          // LVGL anchor point
    int32_t    x_offset = 0;                         // Horizontal offset from anchor
    int32_t    y_offset = 0;                         // Vertical offset from anchor
    ESP3DScreenType return_screen = ESP3DScreenType::main; // Screen to return to from detail view
    void (*prepare_parent_screen_destruction)(void) = nullptr; // Called before navigating away
};
```

| Champ | Valeur par défaut | Rôle |
|-------|-------------------|------|
| `align` | `LV_ALIGN_TOP_RIGHT` | Point d'ancrage d'alignement LVGL du composant |
| `x_offset` | `0` | Décalage horizontal en pixels par rapport à l'ancrage |
| `y_offset` | `0` | Décalage vertical en pixels par rapport à l'ancrage |
| `return_screen` | `ESP3DScreenType::main` | Écran de retour après la fermeture de `connection_status_screen` |
| `prepare_parent_screen_destruction` | `nullptr` | Hook optionnel appelé avant la destruction de l'écran hôte lors de la navigation |

### `ConnectionStatusComponent`

#### Constructeur

```cpp
ConnectionStatusComponent(lv_obj_t *parent,
                          ESP3DScreenType host_screen,
                          const ConnectionStatusConfig& config,
                          int32_t angle = 0);
```

| Paramètre | Description |
|-----------|-------------|
| `parent` | Objet LVGL auquel rattacher le widget (généralement `screen_instance_->getContainer()`) |
| `host_screen` | Identifie l'écran appelant ; stocké dans `host_screen_static_` pour les callbacks du routeur d'écrans |
| `config` | Configuration du positionnement et de la navigation |
| `angle` | Angle d'orientation initial (0°, 90°, 180°, 270°) provenant de `ui_manager.getOrientationAngle()` |

#### Méthodes d'instance

| Méthode | Description |
|---------|-------------|
| `updateOrientation(angle)` | Repositionne le widget pour une nouvelle rotation d'affichage |
| `updatePosition(align, x, y)` | Déplace le widget vers un nouvel ancrage/décalage LVGL sans reconstruire les objets |
| `updateConfig(config)` | Remplace la configuration stockée (affecte la navigation au prochain clic) |
| `prepareForDestruction()` | Active la garde de destruction ; doit être appelée avant la suppression des objets LVGL de l'écran hôte |
| `isValid()` | Renvoie `true` si le composant a été construit avec succès |

#### Aides statiques

| Méthode | Description |
|---------|-------------|
| `get_x_position(use_orientation)` | Renvoie le décalage x canonique ajusté selon l'orientation |
| `get_y_position(use_orientation)` | Renvoie le décalage y canonique ajusté selon l'orientation |
| `get_alignment(use_orientation)` | Renvoie l'alignement LVGL canonique pour l'orientation |
| `getHostScreen()` | Renvoie le `ESP3DScreenType` de l'écran hôte actuellement actif |

## Pattern d'intégration

Les écrans hôtes du module grbl intègrent ce composant en tant que membre. Le pattern d'utilisation typique est le suivant :

```cpp
// In screen creation (e.g., jog_screen, status_screen, probe_screen)
ConnectionStatusConfig css_cfg;
css_cfg.align         = ConnectionStatusComponent::get_alignment();
css_cfg.x_offset      = ConnectionStatusComponent::get_x_position();
css_cfg.y_offset      = ConnectionStatusComponent::get_y_position();
css_cfg.return_screen = ESP3DScreenType::jog;           // this screen
css_cfg.prepare_parent_screen_destruction = prepareForDestruction;  // host screen cleanup

connection_status_ = new ConnectionStatusComponent(
    container,
    ESP3DScreenType::jog,
    css_cfg,
    ui_manager.getOrientationAngle()
);

// In screen destruction
if (connection_status_) {
    connection_status_->prepareForDestruction();
    delete connection_status_;
    connection_status_ = nullptr;
}
```

Le widget est intégré dans les écrans grbl suivants :

| Écran | Effet de l'état de connexion sur cet écran |
|--------|-------------------------------------------|
| `jog_screen` | `systemSetLockState` basculé; affichage des axes retardé de 1 s à la reconnexion |
| `status_screen` | `systemSetLockState` basculé; état de la zone d'action mis à jour |
| `probe_screen` | `systemSetLockState` basculé; actualisation du nombre d'axes déclenchée |
| `change_tool_screen` | Journal uniquement (aucun effet de verrouillage) |
| `files_screen` | Utilisé pour conditionner le lancement d'un travail |
| `main_screen` | Visibilité et état du bouton de verrouillage pilotés par `server_status` |

---

## Navigation d'écran au clic

Lorsque l'utilisateur appuie sur l'indicateur, le composant :

1. Joue un bip de sélection (`ESP3D_SELECTION_BEEP`).
2. Crée un `lv_timer_t` à usage unique (`screen_timer_`) pour différer la transition au tick LVGL suivant.
3. Dans `open_status_screen_cb`, appelle `prepare_parent_screen_destruction` (si défini) puis invoque `createScreen(ESP3DScreenType::connection_status)`.
4. Le routeur d'écrans grbl (`esp3d_screen_type.cpp::createScreen`) instancie `connectionStatusScreen` avec `return_screen = ESP3DScreenType::settings`.

```mermaid
flowchart LR
    AnyGrblScreen["N'importe quel écran CNC grbl\n(jog / status / probe / …)"] -->|"appui sur l'indicateur"| DetailScreen["connection_status_screen\n(transport + détail serveur)"]
    DetailScreen -->|"Bouton Retour"| SettingsScreen["settings_screen\n(valeur par défaut du routeur grbl)"]
```

> **Remarque :** Le `return_screen` dans `ConnectionStatusScreenConfig` est défini à `ESP3DScreenType::settings` par le routeur d'écrans grbl, ce qui remplace toute valeur `return_screen` définie dans le `ConnectionStatusConfig` de l'hôte. Cela est cohérent dans les routeurs grbl, grblHAL et FluidNC.

---

## Prise en compte de l'orientation

Le composant adapte sa position pour les quatre rotations d'affichage. Les trois fonctions statiques (`get_alignment`, `get_x_position`, `get_y_position`) interrogent en interne `ui_manager.getOrientationAngle()` lorsque `use_orientation = true` (par défaut), de sorte que les appelants peuvent les utiliser directement lors de la création de l'écran sans stocker l'angle séparément. Passer `false` renvoie la valeur canonique non tournée (utile pour revenir aux valeurs par défaut).

---

## Changements a14

- **Aucune exception depuis le constructeur.** Les appelants utilisent `new (std::nothrow)` et vérifient `isValid()`; une exception atteindrait `std::terminate`. En cas d'échec, le constructeur sort tôt et annule ce qu'il a déjà fait (enregistrement du composant dans `ui_manager`, abonnements aux valeurs), et `is_valid_` n'est défini qu'une fois la construction entièrement réussie. Le destructeur omet alors `prepareForDestruction()` pour un composant partiellement construit.
- **`updateThemeColor()`** réapplique chaque couleur dépendante du thème : bordure du cercle de pression (`ESP3D_ACCENT_SELECT_COLOR`), arc du spinner (`ESP3D_ACCENT_ACTIVE_COLOR`) et le recoloriage de l'état, recalculé à partir des caractéristiques transport / serveur mises en cache (`compute_display_state()`). L'écran de paramètres l'appelle lors d'un aperçu de thème en direct et lorsqu'un thème est appliqué.
- Les couches radio n'écrivent `connection_status` / `server_status` que lorsque le radio est le lien CNC (`ESP3DNetwork::radioIsCncLink()`, voir [network.md](network.md)), donc avec un lien CNC série et le WiFi pour l'accès distant, l'icône ne suit que le transport CNC.

---

## Modules équivalents

Ce composant possède des équivalents structurellement **identiques** pour les autres cibles firmware prises en charge. L'interface, le cycle de vie et la machine à états sont les mêmes dans les trois cas :

| Module | Fichier | Firmware |
|--------|------|----------|
| `grbl_module_connection_status` *(ce module)* | `main/display/cnc/grbl/components/connection_status.h` | grbl |
| `fluidnc_module_connection_status` | `main/display/cnc/fluidnc/components/connection_status.h` | FluidNC |
| grblHAL (intégré dans `grblhal_module`) | `main/display/cnc/grblhal/components/connection_status.h` | grblHAL |

Les différences propres à un firmware, s'il en existe, sont isolées dans le fichier d'implémentation `.cpp` (et non dans l'en-tête), en particulier dans `compute_display_state()` et dans la manière dont `update_connection_status()` fait correspondre les états aux icônes.

---

## Dépendances

| Dépendance | Rôle |
|------------|------|
| `lvgl` | Rendu de l'interface LVGL et système d'événements |
| [ESP3DValues](values.md) | Système de valeurs observables — fournit les mises à jour de `connection_status` et `server_status` |
| `screens/esp3d_screen_type.h` | Énumération `ESP3DScreenType` pour les cibles de navigation |
| [connection_status_screen](connection_status_screen.md) | Vue détaillée en plein écran ouverte au clic |
| [UIManager](ui_core.md) | Angle d'orientation, application des styles, enregistrement des écrans |
| [grbl_module_screen_router](grbl_module_screen_router.md) | `createScreen()` — instancie `connection_status_screen` |

---

## Contraintes principales

- **Thread LVGL uniquement.** Toutes les méthodes doivent être appelées depuis la tâche LVGL (Core 1). Le callback d'abonnement `static_on_status_update` est déjà garanti s'exécuter sur le Core 1 via `ESP3DValues::handle()`.
- **Aucun blocage.** Les transitions d'écran utilisent `lv_timer_create` — n'appelez jamais `createScreen` directement dans un callback d'événement.
- **`prepareForDestruction()` est obligatoire** avant de supprimer le composant ou avant que les objets LVGL de l'écran parent ne soient libérés, afin d'empêcher le callback d'abonnement d'agir sur des pointeurs pendants.
- **Les membres statiques sont globaux par cible firmware.** Parce que `host_screen_static_`, `screen_timer_` et `pending_config_` sont `static`, une seule instance de `ConnectionStatusComponent` peut être active à la fois par module firmware. Cela est garanti par l'architecture des écrans — chaque module firmware a exactement un écran actif à tout moment.
