---
title: "grblHAL Module — Routeur d'écrans"
---

# grblHAL Module — Routeur d'écrans

Le **routeur d'écrans grblHAL** est le point d'entrée unique pour la création de chaque écran de l'interface dans la variante de firmware grblHAL. Il met en œuvre le patron *Factory* : les appelants fournissent une valeur d'énumération `ESP3DScreenType`, et le routeur délègue à la fonction `create()` du bon espace de noms d'écran. Toutes les gardes de compilation conditionnelle qui contrôlent les écrans de fonctionnalités optionnelles (Bluetooth, Wi-Fi, analyse des serveurs, luminosité, mise à jour OTA) se trouvent ici — aucun autre code n'a besoin de savoir quels types d'écrans sont réellement compilés.

---

## Table des matières

1. [Vue d'ensemble du module](#1-vue-densemble-du-module)
2. [Position dans l'architecture](#2-position-dans-larchitecture)
3. [Référence des composants](#3-référence-des-composants)
4. [Catalogue des types d'écrans](#4-catalogue-des-types-décrans)
5. [Flux de répartition](#5-flux-de-répartition)
6. [Écrans conditionnés par une fonctionnalité](#6-écrans-conditionnés-par-les-fonctionnalités)
7. [Relation avec le routeur d'écrans grbl](#7-relation-avec-le-routeur-décrans-grbl)
8. [Diagramme de flux de données](#8-diagramme-de-flux-de-données)
9. [Dépendances](#9-dépendances)
10. [Règles de conception et contraintes](#10-règles-de-conception-et-contraintes)

---

## 1. Vue d'ensemble du module

| Propriété | Valeur |
|---|---|
| **Fichier source** | `main/display/cnc/grblhal/screens/esp3d_screen_type.cpp` |
| **En-tête** | `main/display/cnc/grblhal/screens/esp3d_screen_type.h` |
| **API publique** | `void createScreen(ESP3DScreenType screen_type)` |
| **Cible CNC** | grblHAL |
| **Thread LVGL** | Core 1 — doit être appelé uniquement depuis la tâche LVGL |

Le comportement d'exécution du routeur se résume à une seule instruction `switch` sur l'énumération `ESP3DScreenType`. Chaque `case` appelle la fonction `create()` de l'espace de noms correspondant, puis retourne. Aucun état d'écran n'est conservé dans le routeur lui-même.

---

## 2. Position dans l'architecture

Le routeur se situe à la frontière entre le **framework d'interface** (UIManager, cycle de vie des écrans) et les **implémentations d'écrans spécifiques à grblHAL**.

```mermaid
flowchart TD
    A[UIManager\nesp3d_ui.h] -->|"createScreen()"| B[Routeur d'écrans grblHAL\nesp3d_screen_type.cpp]

    B --> C[Écrans communs\nscreens/]
    B --> D[Écrans partagés CNC\ncnc/screens/]
    B --> E[Écrans spécifiques à grblHAL\ncnc/grblhal/screens/]

    C --> C1[splash / main / settings\nlanguages / baudrate\npolling / update …]
    D --> D1[status / gc_state / jog / macros\nfirmware_status / settings_list\ninformation]
    E --> E1[change_tool\nprobe\nfiles]

    style B fill:#2d6a9f,color:#fff
```

> **See also**
> - [grblhal_module_connection_status.md](grblhal_module_connection_status.md) — composant d'écran `connection_status` câblé ici
> - [grblhal_module_change_tool.md](grblhal_module_change_tool.md) — `change_tool` screen
> - [grblhal_module_files.md](grblhal_module_files.md) — `files` screen
> - [grblhal_module_probe.md](grblhal_module_probe.md) — `probe` screen
> - [grbl_module_screen_router.md](grbl_module_screen_router.md) — équivalent côté grbl (structurellement identique)

---

## 3. Référence des composants

### `ESP3DScreenType` enum (`esp3d_screen_type.h`)

Une enum class basée sur `uint8_t` qui nomme chaque écran possible du système. Les routeurs grblHAL et grbl partagent cette même enum ; chaque routeur ne compile que les branches `case` dont les drapeaux de fonctionnalité sont actifs.

```cpp
enum class ESP3DScreenType : uint8_t {
    none = 0,
    splash, main, settings, information, languages,
#if (ESP3D_BT_SERIAL_FEATURE || ESP3D_BT_BLE_FEATURE)
    scan_bt,
#endif
    baudrate, change_tool, probe, macros, files, jog, status, gc_state,
    output_selection, message_box, polling, screen_timeout,
    input, range_editor, settings_list, firmware_status, connection_status,
#if ESP3D_WIFI_FEATURE
    wifi_scan,
#endif
#if ESP3D_IP_CNC_CLIENT_FEATURE
    server_scan,
#endif
#if ESP3D_UPDATE_FEATURE
    update,
#endif
    empty
};
```

### Énumération `ComponentType` (`esp3d_screen_type.h`)

Énumère les sous-composants réutilisables enregistrés dans `UIManager`. Utilisés dans tout le système d'écrans, mais **non** répartis par le routeur lui-même.

```cpp
enum class ComponentType : uint8_t {
    none = 0,
    generic_screen, circular_menu_screen, virtual_buttons,
    circular_menu, list_menu, list_menu_screen,
    connection_status, firmware_status, message_box, panel
};
```

### `createScreen(ESP3DScreenType screen_type)` (`esp3d_screen_type.cpp`)

L'unique fonction publique de ce module.

| Aspect | Détail |
|---|---|
| **Signature** | `void createScreen(ESP3DScreenType screen_type)` |
| **Thread** | Doit être appelée depuis le thread de la tâche LVGL (Core 1) |
| **Effets de bord** | Appelle la fonction `create()` d'un espace de noms d'écran, qui alloue des objets LVGL |
| **Chemin d'erreur** | Valeur d'énumération inconnue → `esp3d_log_e()` + repli sur `mainScreen::create()` |
| **Journalisation** | À l'entrée : `esp3d_log("Creating screen of type: %s", SCREEN_STR(screen_type))` |

**Cas particulier de `connection_status`** — c'est le seul `case` qui transmet une structure de configuration à `create()` :

```cpp
case ESP3DScreenType::connection_status: {
    connectionStatusScreen::ConnectionStatusScreenConfig cfg;
    cfg.return_screen = ESP3DScreenType::settings;
    connectionStatusScreen::create(cfg);
    break;
}
```

La cible de retour est codée en dur sur `settings` pour cette variante de firmware.

### Macro `SCREEN_STR(index)` (`esp3d_screen_type.h`)

Aide de compilation qui convertit une valeur `ESP3DScreenType` en chaîne lisible par un humain pour la journalisation. Définie uniquement lorsque `ESP3D_LOG` est activé.

---

## 4. Catalogue des types d'écrans

Le tableau ci-dessous liste chaque `case` réparti par le routeur grblHAL, l'espace de noms qu'il appelle et le module source propriétaire de l'implémentation de l'écran.

| `ESP3DScreenType` | Espace de noms appelé | Module propriétaire / doc |
|---|---|---|
| `splash` | `splashScreen` | [common_screens](grblhal_module.md) |
| `main` | `mainScreen` | [cnc_shared / navigation_screens](grblhal_module.md) |
| `settings` | `settingsScreen` | [cnc_shared / settings](grblhal_module.md) |
| `settings_list` | `settingsListScreen` | [cnc_shared / settings](grblhal_module.md) |
| `information` | `informationScreen` | [cnc_shared / navigation_screens](grblhal_module.md) |
| `languages` | `languagesScreen` | [common_screens](grblhal_module.md) |
| `baudrate` | `baudrateScreen` | [common_screens](grblhal_module.md) |
| `polling` | `pollingScreen` | [common_screens](grblhal_module.md) |
| `status` | `statusScreen` | [cnc_shared / status_screen](grblhal_module.md) |
| `jog` | `jogScreen` | [cnc_shared / jog_screen](grblhal_module.md) |
| `macros` | `macrosScreen` | [cnc_shared / macro_system](grblhal_module.md) |
| `change_tool` | `changeToolScreen` | [grblhal_module_change_tool.md](grblhal_module_change_tool.md) |
| `probe` | `probeScreen` | [grblhal_module_probe.md](grblhal_module_probe.md) |
| `files` | `filesScreen` | [grblhal_module_files.md](grblhal_module_files.md) |
| `connection_status` | `connectionStatusScreen` | [grblhal_module_connection_status.md](grblhal_module_connection_status.md) |
| `output_selection` *(facultatif)* | `outputSelectionScreen` | [common_screens](grblhal_module.md) |
| `scan_bt` *(facultatif)* | `scanBTScreen` | [common_screens](grblhal_module.md) |
| `wifi_scan` *(facultatif)* | `wifiScanScreen` | [common_screens](grblhal_module.md) |
| `server_scan` *(facultatif)* | `serverScanScreen` | [common_screens](grblhal_module.md) |
| `screen_timeout` *(facultatif)* | `screenTimeoutScreen` | [common_screens](grblhal_module.md) |
| `update` *(facultatif)* | `updateScreen` | [common_screens](grblhal_module.md) |

> **Non acheminés ici :** `none`, `message_box`, `input`, `firmware_status`, `empty`
> Ces types d'écrans sont gérés directement par les écrans qui leur appartiennent (superpositions modales, composants intégrés) et ne sont jamais demandés via `createScreen()`.

---

## 5. Flux de répartition

```mermaid
flowchart TD
    CALLER["Appelant\n(UIManager / transition d'écran)"]
    ENTRY["createScreen(screen_type)"]
    LOG["esp3d_log(SCREEN_STR)"]
    SWITCH{switch\nscreen_type}

    CALLER -->|ESP3DScreenType| ENTRY
    ENTRY --> LOG --> SWITCH

    SWITCH -->|main| S_MAIN["mainScreen::create()"]
    SWITCH -->|settings| S_SET["settingsScreen::create()"]
    SWITCH -->|settings_list| S_SETL["settingsListScreen::create()"]
    SWITCH -->|information| S_INFO["informationScreen::create()"]
    SWITCH -->|languages| S_LANG["languagesScreen::create()"]
    SWITCH -->|baudrate| S_BAUD["baudrateScreen::create()"]
    SWITCH -->|polling| S_POLL["pollingScreen::create()"]
    SWITCH -->|status| S_STAT["statusScreen::create()"]
    SWITCH -->|jog| S_JOG["jogScreen::create()"]
    SWITCH -->|macros| S_MAC["macrosScreen::create()"]
    SWITCH -->|change_tool| S_CT["changeToolScreen::create()"]
    SWITCH -->|probe| S_PRB["probeScreen::create()"]
    SWITCH -->|files| S_FIL["filesScreen::create()"]
    SWITCH -->|splash| S_SPL["splashScreen::create()"]
    SWITCH -->|connection_status| S_CONN["connectionStatusScreen::create(cfg)\ncfg.return_screen = settings"]
    SWITCH -->|"écrans facultatifs\n(BT/WiFi/IP/OTA/Luminosité)"| S_OPT["optional screen::create()"]
    SWITCH -->|default| S_DEF["esp3d_log_e + mainScreen::create()"]

    style S_CONN fill:#4a8,color:#fff
    style S_DEF fill:#a44,color:#fff
    style S_OPT fill:#886,color:#fff
```

---

## 6. Écrans conditionnés par les fonctionnalités

Plusieurs écrans sont compilés conditionnellement en fonction des drapeaux de fonctionnalité au moment de la compilation. Le routeur utilise les mêmes drapeaux pour inclure ou exclure les branches `case` correspondantes.

```mermaid
flowchart LR
    subgraph "Always compiled"
        A1[main / settings / status]
        A2[jog / probe / files]
        A3[macros / change_tool]
        A4[splash / information / languages]
        A5[baudrate / polling / settings_list]
        A6[connection_status]
    end

    subgraph "ESP3D_BT_SERIAL_FEATURE\nor ESP3D_BT_BLE_FEATURE"
        B1[scan_bt]
    end

    subgraph "BT or WiFi or UART_EXT"
        B2[output_selection]
    end

    subgraph "ESP3D_WIFI_FEATURE"
        C1[wifi_scan]
    end

    subgraph "ESP3D_IP_CNC_CLIENT_FEATURE"
        D1[server_scan]
    end

    subgraph "ESP3D_BRIGHTNESS_CONTROL_FEATURE"
        E1[screen_timeout]
    end

    subgraph "ESP3D_UPDATE_FEATURE"
        F1[update]
    end
```

L'écran `output_selection` est inclus lorsque **l'un** des drapeaux suivants est défini :
- `ESP3D_BT_SERIAL_FEATURE`
- `ESP3D_BT_BLE_FEATURE`
- `ESP3D_WIFI_FEATURE`
- `ESP3D_UART_EXT_FEATURE`

> **Note mémoire :** Sur ESP32 avec Bluetooth actif, le tas disponible peut descendre à ~10 KB. Les drapeaux de fonctionnalité qui désactivent les services inutilisés réduisent à la fois la taille du binaire et l'empreinte du tas à l'exécution. Voir [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md).

---

## 7. Relation avec le routeur d'écrans grbl

Les routeurs grblHAL et grbl sont structurellement identiques. Ils partagent :
- La même énumération `ESP3DScreenType` et l'énumération `ComponentType` (définies dans `esp3d_screen_type.h`)
- La même liste de types d'écrans répartis
- Les mêmes gardes de compilation de fonctionnalités

Ils ne diffèrent que par les **espaces de noms d'implémentation d'écrans** qu'ils déclarent en avant et qu'ils appellent :

| Écran | Le routeur grbl appelle | Le routeur grblHAL appelle |
|---|---|---|
| `change_tool` | `grbl/screens/change_tool_screen.cpp` | `grblhal/screens/change_tool_screen.cpp` |
| `probe` | `grbl/screens/probe_screen.cpp` | `grblhal/screens/probe_screen.cpp` |
| `files` | `grbl/screens/files_screen.cpp` | `grblhal/screens/files_screen.cpp` |

Tous les autres écrans (communs + partagés CNC) correspondent aux mêmes unités de traduction `.cpp` physiques pour les deux routeurs.

Voir [grbl_module_screen_router.md](grbl_module_screen_router.md) pour la variante grbl.

---

## 8. Diagramme de flux de données

Ce diagramme montre le cycle de vie d'une demande de transition d'écran, depuis le déclenchement d'un événement de l'interface jusqu'à la création des objets LVGL.

```mermaid
sequenceDiagram
    participant Screen as Écran actif<br/>(ex. mainScreen)
    participant UIManager
    participant Router as createScreen()<br/>routeur grblHAL
    participant Target as Écran cible<br/>namespace::create()
    participant LVGL as LVGL<br/>(Core 1)

    Screen->>UIManager: demande de transition (ESP3DScreenType)
    UIManager->>UIManager: planifie une transition basée sur un minuteur
    note over UIManager: Patron de minuteur sûr - ne jamais<br/>détruire d'objets dans le callback d'événement
    UIManager->>Router: createScreen(screen_type)
    Router->>Router: log + switch(screen_type)
    Router->>Target: create()
    Target->>LVGL: lv_obj_create() + disposition
    Target->>UIManager: registerScreen(type, lv_obj)
    LVGL-->>Target: poignée d'objet
    Target-->>Router: (retour)
    Router-->>UIManager: (retour)
```

> **Contrainte de threading LVGL :** `createScreen()` **doit** être appelé depuis la tâche LVGL (Core 1). Les objets d'écran ne doivent jamais être créés ou détruits depuis des ISR, des tâches FreeRTOS sur le Core 0, ou depuis des callbacks d'événements LVGL. Utilisez `lv_timer_create()` pour les transitions différées.
> Voir [`docs/architecture/screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) pour le motif du timer de transition.

---

## 9. Dépendances

### Inclusions directes

| En-tête | Rôle |
|---|---|
| `esp3d_screen_type.h` | énumération `ESP3DScreenType`, macro `SCREEN_STR`, déclaration de `createScreen` |
| `esp3d_log.h` | macros de journalisation `esp3d_log()` / `esp3d_log_e()` |
| `screens/connection_status_screen.h` | structure `ConnectionStatusScreenConfig` (la seule inclusion directe d'en-tête en dehors de l'en-tête propre du module) |

### Namespaces à déclaration préalable

Le routeur utilise des déclarations préalables de namespaces C++ — aucune inclusion d'en-tête supplémentaire — afin de maintenir un couplage minimal. Chaque namespace est résolu au moment de l'édition de liens vers l'unité de traduction `.cpp` de son écran.

```mermaid
graph LR
    R[Routeur d'écran grblHAL] -- "dcl. préalable" --> NS1[mainScreen]
    R -- "dcl. préalable" --> NS2[settingsScreen\nsettingsListScreen]
    R -- "dcl. préalable" --> NS3[statusScreen]
    R -- "dcl. préalable" --> NS4[jogScreen]
    R -- "dcl. préalable" --> NS5["changeToolScreen\n★ spécifique à grblHAL"]
    R -- "dcl. préalable" --> NS6["probeScreen\n★ spécifique à grblHAL"]
    R -- "dcl. préalable" --> NS7["filesScreen\n★ spécifique à grblHAL"]
    R -- "dcl. préalable" --> NS8[macrosScreen]
    R -- "dcl. préalable" --> NS9["languagesScreen / baudrateScreen\npollingScreen / splashScreen\ninformationScreen / …"]

    style NS5 fill:#2d6a9f,color:#fff
    style NS6 fill:#2d6a9f,color:#fff
    style NS7 fill:#2d6a9f,color:#fff
```

### Dépendances à l'exécution (via UIManager)

Le routeur lui-même n'interagit pas directement avec `UIManager`. Les fonctions `create()` qu'il appelle appellent `UIManager::registerScreen()` en interne. Voir [module ui_core](grblhal_module.md) pour la documentation de `UIManager`.

---

## 10. Règles de conception et contraintes

### Ajouter un nouvel écran au routeur grblHAL

1. **Définissez la valeur d'enum** dans `ESP3DScreenType` dans `esp3d_screen_type.h`. Répliquez la modification dans le tableau de débogage `screen_type_names[]` (même fichier, à l'intérieur de `#if ESP3D_LOG`).
2. **Ajoutez une déclaration anticipée** dans `esp3d_screen_type.cpp` :
   ```cpp
   namespace myNewScreen {
       void create();
   }
   ```
3. **Ajoutez un `case`** dans `createScreen()` :
   ```cpp
   case ESP3DScreenType::my_new_screen:
       myNewScreen::create();
       break;
   ```
4. **Encadrez le tout avec une garde de fonctionnalité** si l'écran est optionnel :
   ```cpp
   #if YOUR_FEATURE_FLAG
   case ESP3DScreenType::my_new_screen:
       myNewScreen::create();
       break;
   #endif
   ```
5. **Implémentez `myNewScreen::create()`** en suivant les motifs de timer de transition et de cycle de vie LVGL documentés dans [`docs/architecture/screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md).

### Invariants

| Règle | Justification |
|---|---|
| `createScreen()` se limite à appeler et revenir | Le routeur ne conserve aucun état; tout l'état des écrans réside dans l'unité de traduction propre à l'écran |
| Chaque `case` doit avoir un `break` | Le fall-through appellerait deux fonctions `create()` de façon séquentielle, ce qui produirait des objets LVGL en double |
| Les types inconnus retombent sur `main` avec un journal d'erreur | Empêche un affichage vide sur des valeurs d'énumération inattendues |
| `connection_status` revient toujours à `settings` | Politique de la variante grblHAL appliquée au niveau du routeur; le routeur grbl comporte le même codage en dur |
| Tous les appels `create()` ont lieu sur le Core 1 | LVGL est mono-thread; un accès depuis le Core 0 provoque des data races et des échecs d'assertion |
| Toutes les conditions utilisent des accolades `{}` | Les macros de journalisation (`esp3d_log`) ne produisent rien en production; un `if (cond) esp3d_log(...)` nu devient `if (cond) ;` — flux de contrôle cassé |

### Résumé des contraintes LVGL

- N'appelez jamais `createScreen()` directement depuis un callback d'événement LVGL.
- Planifiez toujours la navigation avec `lv_timer_create()` + `lv_timer_set_repeat_count(t, 1)`.
- Utilisez `lv_obj_del_async()` (et non `lv_obj_del()`) lorsque vous supprimez un écran depuis un contexte d'événement.
- Appliquez la détection de changement avant les appels `lv_obj_*` afin d'éviter les redessins inutiles.

> Règles complètes de transition : [`docs/architecture/screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md)
> Vue d'ensemble de l'architecture des écrans : [`docs/architecture/screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)
> Guide de journalisation : [`docs/guides/esp3d_log_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md)
