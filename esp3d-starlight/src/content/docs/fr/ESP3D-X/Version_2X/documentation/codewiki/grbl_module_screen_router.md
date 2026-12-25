---
title: "grbl_module_screen_router"
---

# grbl_module_screen_router

## Aperçu

`grbl_module_screen_router` est la couche centralisée de dispatch des écrans pour la **cible firmware grbl CNC**. Elle possède une seule fonction publique — `createScreen(ESP3DScreenType)` — qui traduit un jeton de type d'écran en un appel concret de création d'écran LVGL. Chaque transition d'écran de la cible grbl passe par ce point d'entrée unique, ce qui offre au reste du système une API stable et indépendante du firmware pour la navigation.

Le module se trouve à :

```
main/display/cnc/grbl/screens/esp3d_screen_type.cpp   (implementation)
main/display/cnc/grbl/screens/esp3d_screen_type.h     (enum + forward declaration)
```

Un équivalent structurellement identique (`grblhal_module_screen_router`) existe sous `main/display/cnc/grblhal/screens/`. Les deux partagent la même définition d'enum et la même logique de routage ; ils ne diffèrent que par les implémentations d'écran propres au firmware qu'ils incluent.

---

## Architecture

### Position dans la hiérarchie de l'interface

```mermaid
graph TD
    UIManager["UIManager\n(esp3d_ui.h)"]
    Router["createScreen()\ngrbl_module_screen_router"]
    Common["Écrans communs\n(common_screens)"]
    CNCShared["Écrans CNC partagés\n(cnc_shared)"]
    GrblSpecific["Écrans spécifiques à grbl\n(grbl_module_files / change_tool / probe)"]
    ConnStatus["ConnectionStatusComponent\n(grbl_module_connection_status)"]

    UIManager -->|"appelle createScreen(type)"| Router
    Router -->|"délègue à namespace::create()"| Common
    Router -->|"délègue à namespace::create()"| CNCShared
    Router -->|"délègue à namespace::create()"| GrblSpecific
    Router -->|"instancie avec cfg"| ConnStatus
```

`UIManager` (voir [ui_core.md](ui_core.md)) gère le registre des écrans actifs et assure le cycle de vie des objets LVGL. Lorsqu'une transition est nécessaire, il appelle `createScreen()` avec un jeton typé ; le routeur résout ce jeton vers la fonction `namespace::create()` correcte, sans que l'appelant ait besoin de savoir quels fichiers d'implémentation sont concernés.

---

## Types principaux

### `ESP3DScreenType` Enum

Défini dans `esp3d_screen_type.h`. Chaque destination navigable possède un énumérateur ; plusieurs sont compilés conditionnellement en fonction des drapeaux matériels/fonctionnalités :

| Énumérateur | Condition | Description |
|---|---|---|
| `none` | toujours | Sentinelle / aucun écran |
| `splash` | toujours | Écran de démarrage |
| `main` | toujours | Centre de navigation CNC principal |
| `settings` | toujours | Menu circulaire des paramètres |
| `settings_list` | toujours | Liste plate des paramètres |
| `information` | toujours | Informations firmware / appareil |
| `languages` | toujours | Sélection de la langue |
| `baudrate` | toujours | Sélecteur de débit en bauds |
| `polling` | toujours | Sélecteur d'intervalle d'interrogation |
| `status` | toujours | État CNC en temps réel (avance, broche, overrides) |
| `gc_state` (a14) | toujours | Sous-écran d'état GC de l'écran d'état : état du parseur, WCS G54–G59, unité de travail G20/G21 (`gcStateScreen::create()`) |
| `range_editor` (a14) | toujours | Éditeur générique de valeurs bornées ; présent dans l'énumération mais ouvert directement par son appelant (`rangeEditorScreen::create(data)`), et non via le routeur |
| `jog` | toujours | Jogging / mouvement d'axe |
| `files` | toujours | Gestionnaire de fichiers (analyse native grbl) |
| `macros` | toujours | Gestionnaire de macros |
| `change_tool` | toujours | Processus de changement d'outil |
| `probe` | toujours | Processus de sondage |
| `firmware_status` | toujours | Journal / état des messages du firmware |
| `connection_status` | toujours | État de connexion transport + serveur |
| `message_box` | toujours | Dialogue modal de message / confirmation |
| `input` | toujours | Saisie générique de texte / numérique / code PIN |
| `output_selection` | BT ou WiFi ou UART ext | Sélecteur de sortie de transport |
| `screen_timeout` | `ESP3D_BRIGHTNESS_CONTROL_FEATURE` | Sélecteur de délai d'extinction de l'affichage |
| `scan_bt` | `ESP3D_BT_SERIAL_FEATURE` ou `ESP3D_BT_BLE_FEATURE` | Scan des appareils Bluetooth |
| `wifi_scan` | `ESP3D_WIFI_FEATURE` | WiFi AP scan |
| `server_scan` | `ESP3D_IP_CNC_CLIENT_FEATURE` | Scan des serveurs CNC-over-IP |
| `update` | `ESP3D_UPDATE_FEATURE` | OTA / SD update |
| `empty` | toujours | Sentinelle (fin de l'enum) |

> **Note :** `message_box`, `input` et `firmware_status` apparaissent dans l'enum mais ne sont pas acheminés via `createScreen()`. Il s'agit de superpositions modales lancées directement par les écrans qui en ont besoin (p. ex. via `messageBoxScreen::show_confirmation()` ou `inputScreen::show_numeric_input()`).

### `ComponentType` Enum

Également défini dans `esp3d_screen_type.h`. Utilisé par `UIManager` comme partie de la clé du registre de composants (`screenType_componentType`) :

| Énumérateur | Composant LVGL |
|---|---|
| `generic_screen` | `GenericScreen` base |
| `circular_menu_screen` | `CircularMenuScreen` |
| `virtual_buttons` | `VirtualButtonsComponent` |
| `circular_menu` | `CircularMenuComponent` |
| `list_menu` | `ListMenuComponent` |
| `list_menu_screen` | `ListMenuScreen` |
| `connection_status` | `ConnectionStatusComponent` |
| `firmware_status` | `FirmwareStatusComponent` |
| `message_box` | Widget boîte de message |
| `panel` | `PanelComponent` |

### Tables de chaînes de débogage

Lorsque `ESP3D_LOG` est activé, l'en-tête définit également deux tableaux de chaînes et deux macros utilitaires :

```cpp
#define SCREEN_STR(index)    screen_type_names[static_cast<uint8_t>(index)]
#define COMPONENT_STR(index) component_type_names[static_cast<uint8_t>(index)]
```

Elles sont utilisées par `createScreen()` pour émettre une ligne de journal lisible par un humain à chaque transition :

```
esp3d_log("Creating screen of type: %s", SCREEN_STR(screen_type));
```

---

## API publique

### `createScreen(ESP3DScreenType screen_type)`

```cpp
// main/display/cnc/grbl/screens/esp3d_screen_type.h
void createScreen(ESP3DScreenType screen_type);
```

**Sécurité thread / LVGL :** doit être appelée exclusivement depuis la tâche LVGL (Core 1). Toutes les transitions d'écran utilisent des callbacks de timer (`lv_timer_*`) pour différer la destruction et la création hors des gestionnaires d'événements ; `createScreen` est l'étape finale de cette séquence différée.

**Gestion des erreurs :** une valeur `screen_type` inconnue journalise une erreur avec `esp3d_log_e` et revient à `mainScreen::create()`, ce qui évite un affichage vide.

---

## Routage écran vers espace de noms

```mermaid
flowchart TD
    IN["createScreen(ESP3DScreenType)"]

    IN --> SPLASH["splash\n→ splashScreen::create()"]
    IN --> MAIN["main\n→ mainScreen::create()"]
    IN --> STATUS["status\n→ statusScreen::create()"]
    IN --> GCSTATE["gc_state\n→ gcStateScreen::create()"]
    IN --> JOG["jog\n→ jogScreen::create()"]
    IN --> FILES["files\n→ filesScreen::create()"]
    IN --> MACROS["macros\n→ macrosScreen::create()"]
    IN --> PROBE["probe\n→ probeScreen::create()"]
    IN --> CHANGE["change_tool\n→ changeToolScreen::create()"]
    IN --> SETTINGS["settings\n→ settingsScreen::create()"]
    IN --> SLIST["settings_list\n→ settingsListScreen::create()"]
    IN --> INFO["information\n→ informationScreen::create()"]
    IN --> LANG["languages\n→ languagesScreen::create()"]
    IN --> BAUD["baudrate\n→ baudrateScreen::create()"]
    IN --> POLL["polling\n→ pollingScreen::create()"]
    IN --> CONN["connection_status\n→ connectionStatusScreen::create(cfg)\ncfg.return_screen = settings"]

    IN -->|"#if BT_SERIAL or BT_BLE"| BTSC["scan_bt\n→ scanBTScreen::create()"]
    IN -->|"#if WIFI_FEATURE"| WIFI["wifi_scan\n→ wifiScanScreen::create()"]
    IN -->|"#if IP_CNC_CLIENT"| SRVSCAN["server_scan\n→ serverScanScreen::create()"]
    IN -->|"#if BT or WIFI or UART_EXT"| OUT["output_selection\n→ outputSelectionScreen::create()"]
    IN -->|"#if BRIGHTNESS_CONTROL"| TOUT["screen_timeout\n→ screenTimeoutScreen::create()"]
    IN -->|"#if UPDATE_FEATURE"| UPD["update\n→ updateScreen::create()"]

    IN -->|"défaut / inconnu"| FALLBACK["⚠ esp3d_log_e + mainScreen::create()"]
```

---

## Dépendances des composants

```mermaid
graph LR
    Router["esp3d_screen_type.cpp\ngrbl_module_screen_router"]

    subgraph "CNC-Shared Screens"
        S1["mainScreen"]
        S2["statusScreen"]
        S3["jogScreen"]
        S4["settingsScreen\nsettingsListScreen"]
        S5["firmwareStatusScreen"]
        S6["macrosScreen"]
        S7["informationScreen"]
    end

    subgraph "grbl-Specific Screens"
        G1["filesScreen\ngrbl_module_files"]
        G2["changeToolScreen\ngrbl_module_change_tool"]
        G3["probeScreen\ngrbl_module_probe"]
    end

    subgraph "Common Screens"
        C1["splashScreen"]
        C2["languagesScreen"]
        C3["baudrateScreen"]
        C4["pollingScreen"]
        C5["connectionStatusScreen"]
        C6["wifiScanScreen"]
        C7["scanBTScreen"]
        C8["serverScanScreen"]
        C9["outputSelectionScreen"]
        C10["screenTimeoutScreen"]
        C11["updateScreen"]
    end

    subgraph "Infrastructure"
        I1["esp3d_log"]
        I2["UIManager"]
        I3["GenericScreen"]
    end

    Router --> S1 & S2 & S3 & S4 & S5 & S6 & S7
    Router --> G1 & G2 & G3
    Router --> C1 & C2 & C3 & C4 & C5 & C6 & C7 & C8 & C9 & C10 & C11
    Router --> I1
    G1 & G2 & G3 & C5 --> I2
    S1 & S2 & S3 & S4 --> I3
```

---

## Activation des fonctionnalités à la compilation

Plusieurs types d'écran sont entièrement exclus du binaire lorsque la fonctionnalité qui les prend en charge est désactivée. Les mêmes gardes `#if` apparaissent à la fois dans l'enum (dans l'en-tête) et dans le `switch` (dans l'implémentation), ce qui garantit que le compilateur ne voit jamais un énumérateur non résoluble ni un symbole `namespace::create` manquant.

```mermaid
graph LR
    BT["ESP3D_BT_SERIAL_FEATURE\nor ESP3D_BT_BLE_FEATURE"]
    WIFI["ESP3D_WIFI_FEATURE"]
    IP["ESP3D_IP_CNC_CLIENT_FEATURE"]
    BRT["ESP3D_BRIGHTNESS_CONTROL_FEATURE"]
    UPD["ESP3D_UPDATE_FEATURE"]
    UART["ESP3D_UART_EXT_FEATURE"]

    BT -->|"active"| SBT["scan_bt"]
    WIFI -->|"active"| SWIFI["wifi_scan"]
    IP -->|"active"| SIP["server_scan"]
    BRT -->|"active"| SBRT["screen_timeout"]
    UPD -->|"active"| SUPD["update"]
    BT & WIFI & UART -->|"l'un quelconque active"| SOUT["output_selection"]
```

Les drapeaux de fonctionnalités sont déclarés sous la forme `OPTION()` dans `CMakeLists.txt` puis convertis en macros de préprocesseur par `cmake/features.cmake`. Les contraintes d'exclusion mutuelle (par exemple Bluetooth et WiFi ne peuvent pas être actifs tous les deux) sont validées par `cmake/sanity_check.cmake`. Voir [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) pour la matrice de compatibilité complète.

---

## Flux de transition d'écran

Toute la navigation suit le pattern différé basé sur les minuteurs imposé par le modèle mono-thread de LVGL (Core 1). `createScreen` est toujours l'étape de *destination* — elle ne détruit jamais directement l'écran précédent.

```mermaid
sequenceDiagram
    participant User as User / System Event
    participant CB as Event Callback<br/>(LVGL task, Core 1)
    participant TTmr as transition_timer_cb<br/>(lv_timer, next tick)
    participant CTmr as cleanup_timer_cb<br/>(lv_timer, later tick)
    participant Router as createScreen()
    participant NS as namespace::create()
    participant UI as UIManager

    User->>CB: touch / encoder / value update
    CB->>TTmr: lv_timer_create(transition_timer_cb)
    Note over CB: Returns immediately - no LVGL objects modified
    TTmr->>Router: createScreen(next_type)
    Router->>NS: namespace::create()
    NS->>UI: registerScreen(type, lv_obj)
    NS->>UI: registerComponent(type, comp_type, ptr)
    UI-->>NS: ok
    NS-->>Router: (new screen live)
    Router-->>TTmr: (returns)
    TTmr->>CTmr: schedule cleanup_timer_cb
    CTmr->>UI: unregisterScreen / unregisterComponent
    UI-->>CTmr: previous screen objects destroyed
```

> **Contrainte LVGL (critique) :** les objets LVGL ne doivent jamais être créés ou détruits à l'intérieur du callback d'événement qui a déclenché la transition. Le motif à deux timers (transition puis nettoyage) garantit que les deux opérations ont lieu sur des ticks LVGL distincts, en toute sécurité hors de la pile d'événements. Le violer provoque des crashes de type use-after-free. Voir [`docs/architecture/screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) pour la référence faisant foi.

---

## Cas particulier `connection_status`

Le cas `connection_status` est le seul à transmettre une structure de configuration à `create()`. Le routeur fixe en dur `cfg.return_screen = ESP3DScreenType::settings`, ce qui signifie que le bouton Retour de l'écran d'état de connexion revient toujours à l'écran des réglages. Les appelants qui ont besoin d'une destination de retour différente doivent appeler `connectionStatusScreen::create(cfg)` directement, au lieu de passer par le routeur.

```cpp
case ESP3DScreenType::connection_status:
{
    connectionStatusScreen::ConnectionStatusScreenConfig cfg;
    cfg.return_screen = ESP3DScreenType::settings;
    connectionStatusScreen::create(cfg);
    break;
}
```

La structure `ConnectionStatusScreenConfig` (définie dans `main/display/screens/connection_status_screen.h`) contient le champ `return_screen` (par défaut `ESP3DScreenType::main`) et, depuis a14, `open_server_scan_when_connected` (par défaut `false`, défini par l'écran de scan WiFi, voir [connection_status_screen.md](connection_status_screen.md)).

---

## Comparaison des routeurs grbl et grblHAL

Les deux cibles de firmware possèdent un fichier de routeur structurellement identique. La seule différence significative est l'implémentation de `filesScreen` qui est liée :

| Aspect | grbl | grblHAL |
|---|---|---|
| Chemin du fichier | `main/display/cnc/grbl/screens/esp3d_screen_type.cpp` | `main/display/cnc/grblhal/screens/esp3d_screen_type.cpp` |
| Énumération / en-tête | `main/display/cnc/grbl/screens/esp3d_screen_type.h` | `main/display/cnc/grblhal/screens/esp3d_screen_type.h` |
| `filesScreen` | Scan SD natif via `file_scan_task` + `scan_check_timer_cb` | Mises à jour par push via `onFileEntryUpdate` + `watchdog_timer_cb` |
| Tous les autres écrans | Routage et implémentation identiques | Routage et implémentation identiques |

Les deux corps de `switch` sont identiques. La sélection de la cible se fait au moment de la compilation via `CMakeLists.txt` ; une seule cible de firmware est compilée par build.

---

## Documentation associée

| Sujet | Référence |
|---|---|
| Aperçu de l'architecture des écrans | [`docs/architecture/screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) |
| Modèles de transitions d'écran sûres | [`docs/architecture/screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) |
| Écran de fichiers grbl | [grbl_module_files.md](grbl_module_files.md) |
| Écran de sonde grbl | [grbl_module_probe.md](grbl_module_probe.md) |
| Écran de changement d'outil grbl | [grbl_module_change_tool.md](grbl_module_change_tool.md) |
| Composant d'état de connexion grbl | [grbl_module_connection_status.md](grbl_module_connection_status.md) |
| Écrans partagés CNC (état, jog, macros, …) | [cnc_shared.md](cnc_shared.md) |
| Écrans communs (splash, scan, sélecteurs de réglages) | [common_screens.md](common_screens.md) |
| UIManager, thème et système de style | [ui_core.md](ui_core.md) |
| Matrice de compatibilité des feature flags | [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) |
| Flux UX écran par écran | [`docs/ux_flows/`](ux_flows/) |
