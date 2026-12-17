---
title: "Aperçu du module `common_screens`"
---

# Aperçu du module `common_screens`

**Chemin :** `main/display/screens`

## Objectif

Le module `common_screens` fournit la bibliothèque complète d'écrans LVGL réutilisables et indépendants du firmware pour le boîtier de commande Pibot CNC. Il est découpé en six sous-modules qui couvrent ensemble tous les écrans dont l'application a besoin en dehors des flux propres à un firmware CNC (FluidNC, grbl, grblHAL). Chaque sous-module s'appuie sur l'infrastructure de base définie dans ce même module et suit un pattern de cycle de vie partagé imposé par des macros (`ESP3D_TRANSITION_START`, `ESP3D_CLEANUP_TIMER_BODY`, `ESP3D_PREPARE_DESTRUCTION_GUARD`).

Tous les écrans s'exécutent exclusivement sur le **Core 1** (la tâche LVGL) et utilisent une destruction en deux phases basée sur les timers afin d'éviter de supprimer des objets LVGL depuis des callbacks d'événements.

---

## Résumé des sous-modules

| Sous-module | Chemin | Écrans principaux |
|---|---|---|
| `screen_base_infrastructure` | `generic_screen.h`, `circular_menu_screen.h`, `list_menu_screen.h` | Classes de base pour tous les écrans |
| `modal_dialog_screens` | `input_screen.h/cpp`, `message_box_screen.h/cpp` | Saisie au clavier, boîtes de dialogue de confirmation/info |
| `network_scan_screens` | `wifi_scan_screen.cpp`, `scan_bt_screen.cpp`, `server_scan_screen.cpp` | Recherche et sélection asynchrones des points d'accès WiFi, des appareils BT et des serveurs mDNS |
| `settings_selection_screens` | `baudrate_screen.cpp`, `polling_screen.cpp`, `screen_timeout_screen.cpp`, `output_selection_screen.cpp`, `languages_screen.cpp` | Sélecteurs à liste prédéfinie persistés dans NVS |
| `connection_status_screen` | `connection_status_screen.h/cpp` | Centre de diagnostic interactif des connexions transport/CNC |
| `system_lifecycle_screens` | `splash_screen.cpp`, `update_screen.cpp` | Écran de démarrage et mise à jour du firmware/des ressources depuis la carte SD |

---

## Architecture

### Position dans le framework d'interface utilisateur

```mermaid
graph TD
    LVGL[LVGL - Cœur 1]
    UC[ui_core\nUIManager · ThemeStyles · esp3d_resources]
    COMP[ui_components\nVirtualButtonsComponent\nCircularMenuComponent · ListMenuComponent]
    CS[common_screens ← ce module]
    CNC[cnc_shared\nfluidnc · grbl · grblhal]

    LVGL --> UC
    LVGL --> COMP
    UC --> CS
    COMP --> CS
    CS --> CNC

    style CS fill:#d4edda,stroke:#155724
```

### Graphe de dépendances interne des sous-modules

```mermaid
graph TD
    SBI[screen_base_infrastructure\nGenericScreen · CircularMenuScreen · ListMenuScreen]
    MDS[modal_dialog_screens\ninputScreen · messageBoxScreen]
    NSS[network_scan_screens\nwifi · bt · server]
    SSS[settings_selection_screens\nbaudrate · polling · timeout · output · language]
    CSS[connection_status_screen]
    SLS[system_lifecycle_screens\nsplash · update]

    SBI --> MDS
    SBI --> NSS
    SBI --> SSS
    SBI --> CSS
    SBI --> SLS
    MDS -.->|utilisé par| NSS
    MDS -.->|utilisé par| SSS
    MDS -.->|utilisé par| CSS
```

### Hiérarchie des classes

```mermaid
classDiagram
    class GenericScreen {
        +lv_obj_t* screen_
        +lv_obj_t* container_
        +VirtualButtonsComponent* virtual_buttons_
        +bool is_prepared_for_destruction_
        +static bool transition_in_progress_
        +prepareForDestruction()
        +rotateContainer(angle)
        +isValid() bool
    }

    class CircularMenuScreen {
        +CircularMenuComponent* circular_menu_
        +showMenu()
        +prepareForDestruction()
    }

    class ListMenuScreen {
        +ListMenuComponent* list_menu_
        +prepareForDestruction()
    }

    GenericScreen <|-- CircularMenuScreen
    GenericScreen <|-- ListMenuScreen

    GenericScreen <.. inputScreen : instancie
    GenericScreen <.. messageBoxScreen : instancie
    GenericScreen <.. connectionStatusScreen : instancie
    GenericScreen <.. splashScreen : lv_obj brut (pas de GenericScreen)
    GenericScreen <.. updateScreen : instancie
    ListMenuScreen <.. baudrateScreen : instancie
    ListMenuScreen <.. wifiScanScreen : instancie
    ListMenuScreen <.. scanBTScreen : instancie
    ListMenuScreen <.. serverScanScreen : instancie
    ListMenuScreen <.. languagesScreen : instancie
    CircularMenuScreen <.. mainScreen : instancie (cnc_shared)
```

---

## Pattern de cycle de vie partagé

Chaque écran de ce module suit le même pattern de destruction en deux phases basé sur les timers, afin de respecter la contrainte de thread unique de LVGL.

```mermaid
sequenceDiagram
    participant CB as Callback d'événement (cœur 1)
    participant Screen as AnyScreen
    participant T1 as cleanup_timer_cb
    participant T2 as transition_timer_cb
    participant LVGL

    CB->>T1: lv_timer_create(0 ms)
    T1->>Screen: prepareForDestruction()
    Note over Screen: Garde-fous activés - événements bloqués
    T1->>T2: lv_timer_create(50 ms)
    T2->>LVGL: createScreen(next) → new GenericScreen
    Note over LVGL: lv_screen_load(next) (aucune animation),<br/>puis lv_obj_del(old) de façon synchrone
    LVGL->>Screen: LV_EVENT_DELETE → onScreenDestroy()
```

Il n'y a aucune animation de chargement (supprimée) et aucune suppression différée : voir
`docs/architecture/screen_transitions_flow.md` § *Old screen deletion*.

Variables de garde clés partagées par tous les écrans :

| Variable | Rôle |
|---|---|
| `is_prepared_for_destruction_` | Bloque la réentrée une fois la destruction commencée |
| `cleanup_executed_` | Rend `prepareForDestruction()` idempotente |
| `transition_in_progress_` (statique) | Empêche les transitions d'écran réentrantes |

---

## Détails des sous-modules

### `screen_base_infrastructure`

La couche de fondation. Elle fournit trois classes de base utilisées par tous les autres écrans du projet :

- **`GenericScreen`** (`generic_screen.h`) — possède l'objet d'écran LVGL, un conteneur de contenu rotatif et une barre de boutons `VirtualButtonsComponent`. S'enregistre auprès de `UIManager`.
- **`CircularMenuScreen`** (`circular_menu_screen.h`) — étend `GenericScreen` avec un sélecteur de section radial (`CircularMenuComponent`). Utilisé par `main_screen` et `settings_screen`.
- **`ListMenuScreen`** (`list_menu_screen.h`) — étend `GenericScreen` avec une liste à défilement virtuel (`ListMenuComponent`). Utilisée par tous les écrans à base de liste.

### `modal_dialog_screens`

Deux boîtes de dialogue superposées en plein écran, appelées depuis n'importe quel écran de l'application :

- **`inputScreen`** — saisie clavier configurable (numérique, alphanumérique, PIN, liste séparée par des points-virgules). Valide la plage, le nombre de décimales, la longueur et les zéros initiaux facultatifs.
- **`messageBoxScreen`** — boîtes de dialogue typées (`Information`, `Confirmation`, `Error`, `InformationWithAction`) avec jusqu'à trois boutons d'action.

Les deux utilisent une **chaîne de timers de création** (pour permettre la destruction de l'appelant avant l'affichage de la boîte de dialogue) et une **chaîne de timers de fermeture** (pour détruire l'écran et naviguer ailleurs en toute sécurité).

### `network_scan_screens`

Trois écrans de recherche et de sélection asynchrones qui partagent le même schéma : une base `ListMenuScreen`, une tâche de recherche FreeRTOS (hors du thread LVGL), un timer de sondage de 250 ms et un indicateur de chargement.

- **`wifiScanScreen`** — recherche les points d'accès 802.11, gère trois états du pilote WiFi, invite à saisir les mots de passe via `inputScreen`, puis navigue vers `connectionStatusScreen`.
- **`scanBTScreen`** — recherche les appareils BT Classic / BLE, prend en charge la saisie du PIN, avec un compte à rebours indiquant la durée de recherche restante.
- **`serverScanScreen`** — découvre les serveurs CNC via mDNS (`_telnet._tcp` ou `_ws._tcp`), et se protège contre une condition de concurrence TLSF/lwIP connue lors de la reconnexion.

### `settings_selection_screens`

Cinq sélecteurs à liste à usage unique qui écrivent immédiatement dans NVS et appliquent le changement en direct :

| Écran | Clé NVS écrite | Effet en direct |
|---|---|---|
| `baudrateScreen` | `esp3d_baud_rate` | `serialClient.change_baud_rate()` |
| `pollingScreen` | `esp3d_polling_interval` | `gcodeHandler.updateReportingInterval()` |
| `screenTimeoutScreen` | `esp3d_screen_timeout` | `ActivitySubscriber::setTimeout()` |
| `outputSelectionScreen` | `esp3d_output_client`, `esp3d_radio_mode` | Bascule en direct ou redémarrage |
| `languagesScreen` | code de langue actif | `ui_manager.setLanguage()` — sans redémarrage |

### `connection_status_screen`

Un centre de diagnostic en plein écran qui affiche côte à côte l'état du transport et celui du serveur CNC, avec des boutons d'action adaptatifs qui varient selon le caractère d'état de connexion courant (`C`, `T`, `A`, `?`, `.`). Il s'abonne aux valeurs `connection_status` et `server_status` provenant de `ESP3DValues`. Il fournit des flux de saisie à nouveau du PIN/mot de passe en cas d'échec d'authentification.

### `system_lifecycle_screens`

Deux écrans qui encadrent la vie opérationnelle de l'appareil :

- **`splashScreen`** — affiché au démarrage ; charge les macros, affiche le logo et enchaîne automatiquement après 1 500 ms. Utilise LVGL brut (pas de `GenericScreen`) pour réduire au minimum la pression sur le heap au démarrage.
- **`updateScreen`** — affiché lorsque le service de mise à jour par carte SD détecte un firmware, des ressources ou des fichiers de configuration en attente. Utilise les polices intégrées au firmware (pas XIP), car la partition `ui_resources` peut être effacée pendant que l'écran est actif. La progression est transmise via `ESP3DValues` pour rester thread-safe (la mise à jour s'exécute sur le Core 0, LVGL sur le Core 1).

---

## Dépendances principales

```mermaid
graph LR
    CS[common_screens]

    subgraph ui_components
        VBC[VirtualButtonsComponent]
        CMC[CircularMenuComponent]
        LMC[ListMenuComponent]
        RBC[RotaryBaseComponent]
    end

    subgraph ui_core
        UIM[UIManager\nThemeStyles · ThemeColors]
        RES[esp3d_resources]
    end

    subgraph core_platform
        VAL[ESP3DValues]
        SET[ESP3DSettings]
        TR[ESP3DTranslationService]
    end

    LVGL[LVGL]
    LOG[esp3d_log]

    CS --> VBC
    CS --> CMC
    CS --> LMC
    CS --> UIM
    CS --> RES
    CS --> VAL
    CS --> SET
    CS --> TR
    CS --> LVGL
    CS --> LOG
    CMC --> RBC
    LMC --> RBC
```

---

## Documentation des composants principaux

| Document | Contenu |
|---|---|
| `docs/architecture/screens_architecture.md` | Système d'écrans complet : `UIManager`, `ESP3DScreenType`, enregistrement, orientation, cycle de vie complet |
| `docs/architecture/screen_transitions_flow.md` | Pattern de transition sécurisée basé sur les timers ; macros `ESP3D_TRANSITION_START` / `ESP3D_CLEANUP_TIMER_BODY` |
| `docs/architecture/Input_system.md` | Routage du codeur physique, des boutons, de l'interrupteur et du potentiomètre vers les boutons virtuels |
| `docs/ui_resources/ui_style_guide.md` | Architecture de `ThemeStyles`, fonctions `apply*`, inventaire des styles par écran |
| `docs/ui_resources/theme_palette.md` | 26 jetons de couleurs sémantiques (constantes `ESP3D_*`), format RGBA, valeurs par thème |
| `docs/guides/esp32_memory_constraints.md` | Guide de fragmentation du heap ; règles d'allocation pour les builds contraints |
| `docs/features/feature_resource_matrix.md` | Exclusion mutuelle WiFi/BT/socket-client ; budgets RAM |
| `docs/features/mdns.md` | Services enregistrés en mDNS (pertinent pour `serverScanScreen`) |
| `docs/ui_resources/development.md` | Format binaire de la partition `ui_resources` ; mécanismes de mise à jour par carte SD (pertinent pour `updateScreen` et `languagesScreen`) |
| `docs/architecture/connection_management.md` | Cycle de vie du transport et protocole du caractère d'état de connexion |

## Modules associés

- [network_scan_screens](network_scan_screens.md)


## Documents de conception (dépôt)

- [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)
- [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md)
