---
title: "Framework UI et écrans"
---

# Framework UI et écrans

## Objectif

Le module `UI_Framework_&_Screens` (`main/display/`) est la couche complète d'affichage et d'interaction du firmware du boîtier de commande Pibot CNC. Il gère chaque pixel à l'écran : le cycle de vie de la tâche LVGL, le système de thèmes, le chargement des ressources depuis la flash, la navigation entre les écrans, les composants de widgets réutilisables et tous les écrans UI spécifiques au firmware CNC. Il s'exécute exclusivement sur le **Core 1** et est le seul consommateur des API LVGL dans toute la base de code.

Le module est structuré en quatre niveaux :

| Niveau | Sous-module | Responsabilité |
|------|-----------|----------------|
| Fondations | `ui_core` | Exécuteur de la tâche LVGL, `UIManager`, jetons/styles de thème, chargeur de ressources de flash |
| Composants | `ui_components` | Widgets réutilisables : menu circulaire, menu en liste, panneau, boutons virtuels, clavier personnalisé |
| Écrans | `common_screens`, `activity_monitoring` | Écrans indépendants du transport (splash, saisie, boîte de message, scan, sélecteurs de paramètres) |
| UI du firmware CNC | `cnc_shared`, `fluidnc_module`, `grbl_module`, `grblhal_module` | Écrans spécifiques à la machine : principal, jog, statut, état GC, fichiers, sonde, changement d'outil |

Deux autres compilations UI existent à côté de l'UI du boîtier de commande CNC, sélectionnées par CMake :

| Compilation | Dossier | État |
|---|---|---|
| **Niveau Small UI** (`UI_TIER=SMALL` → `ESP3D_UI_SMALL`) | `main/display/small_ui/` (`ESP3DSmallUi`) | Tableau de bord basique, autonome et en lecture seule pour petits écrans (1.47" 172×320). N'utilise rien de l'UI du boîtier de commande : sa propre tâche LVGL, uniquement les polices et les symboles LVGL intégrés (pas de `ui_resources`). Pages parcourues avec le bouton page de la carte : (1) icône de liaison distante (WiFi STA / AP / USB / BT), état du réseau, IP, arc de progression du job ou de la mise à jour ; (2) état de la carte SD et SSID. `cmake/sanity_check.cmake` n'accepte que `SMALL` (ou non défini) et exige `TFT_UI_SERVICE=ON` |
| **Interface imprimante 3D** (`TARGET_FW_MARLIN` / `REPETIER` / `SMOOTHIEWARE`) | `main/display/3dprinter/` | Travail préparatoire : écran principal, en-tête de l'écran des paramètres et gestionnaire de macros ; les autres dossiers contiennent des fichiers `dummy.c` de substitution |

---

## Architecture

### Aperçu du module

```mermaid
graph TD
    subgraph UI_Framework_and_Screens["Framework UI & Écrans (main/display/)"]
        direction TB
        CORE["ui_core\nesp3d_x_ui / UIManager\nSystème de thèmes / Ressources"]
        COMP["ui_components\nCircularMenu / ListMenu\nPanel / VirtualButtons\nCustomKeyboard"]
        COMMON["common_screens\nSplash / Input / MessageBox\nNetworkScan / SettingsPickers\nConnectionStatus / Update"]
        ACT["activity_monitoring\nMinuterie d'écran / Dégradé du rétroéclairage"]
        SHARED["cnc_shared\nMain / Jog / Status / GcState\nSettings / Macros\nFirmwareStatus / CriticalAlert"]

        subgraph Firmware_Modules["Modules spécifiques au firmware"]
            FLUID["fluidnc_module\nConnectionStatus\nChangeTool / Files / Probe"]
            GRBL["grbl_module\nConnectionStatus\nChangeTool / Files / Probe\nRouteur d'écrans"]
            GRBLHAL["grblhal_module\nConnectionStatus\nChangeTool / Files / Probe\nRouteur d'écrans"]
        end

        CORE --> COMP
        CORE --> COMMON
        COMP --> COMMON
        COMP --> SHARED
        COMMON --> SHARED
        ACT --> SHARED
        SHARED --> Firmware_Modules
    end

    subgraph Platform["Plateforme principale & infrastructure"]
        VALS["ESP3DValues\n(système observable)"]
        SETS["ESP3DSettings (NVS)"]
        TRANS["ESP3DTranslationService"]
        LOG["esp3d_log"]
    end

    subgraph Hardware["BSP / Pilotes matériels"]
        BSP["board_init.c\nlvgl_flush_cb / increase_lvgl_tick"]
        BL["disp_backlight"]
        PART["partition ui_resources\n(flash, XIP)"]
    end

    subgraph CNC["Intégration du firmware CNC"]
        GH["esp3dGcodeHandler\n(par cible firmware)"]
    end

    CORE -->|lit/écrit| SETS
    CORE -->|notifie l'orientation| VALS
    CORE -->|redémarre au changement de langue| TRANS
    CORE -->|spi_flash_mmap| PART
    CORE -->|tâche épinglée sur le cœur 1| BSP
    ACT -->|backlight_set| BL
    ACT -->|s'abonne à server_status| VALS
    SHARED -->|s'abonne aux observables| VALS
    Firmware_Modules -->|sendGcode| GH
    GH -->|met à jour les observables| VALS
```

### Cycle de vie de la tâche LVGL

```mermaid
sequenceDiagram
    participant Boot as main.cpp (app_main)
    participant XUi  as ESP3DXUi
    participant Task as tft_ui_task (Core 1)
    participant UM   as UIManager
    participant LVGL as LVGL

    Boot->>XUi: esp3dXui.begin()
    XUi->>Task: xTaskCreatePinnedToCore(Core 1)
    Task->>UM: ui_manager.initialize()
    UM->>UM: esp3d_resources_init() → spi_flash_mmap
    UM->>UM: esp3d_sound.reloadDefinitions() (construction du buzzer)
    UM->>UM: loadThemeNames
    UM->>UM: esp3dXValues.initialize()
    UM->>UM: esp3dTranslationService.begin()
    UM->>UM: criticalAlert::begin() (cibles CNC)
    UM->>UM: loadStateFromSettings / applyTheme / initializeStyles
    Task->>LVGL: create_application() → splash_screen::create()
    loop À chaque tick LVGL
        Task->>LVGL: _lock_acquire
        Task->>LVGL: esp3dXValues.handle()
        Task->>LVGL: lv_timer_handler()
        Task->>LVGL: _lock_release
    end
    Task-->>XUi: notifyFirstFrameRendered()
    Boot->>XUi: waitFirstFrameRendered(timeout_ms)
```

### Chaîne de traitement des thèmes et des styles

```mermaid
flowchart LR
    PART["partition ui_resources\nblobs : thème 0..3\n104 octets de jetons + nom"]
    FALLBACK["esp3d_theme_palettes.h\nvaleurs par défaut compilées"]
    TOKENS["ThemeTokens\n26 jetons RGBA sémantiques\n(groupes bg, texte, accent,\nlueur, indicateur)"]
    STYLES["ThemeStyles\n~40 objets lv_style_t\nAPI apply*"]
    WIDGETS["Widgets LVGL\n(tous les écrans & composants)"]

    PART -->|"esp3d_resources_get_blob()"| TOKENS
    FALLBACK -->|"partition absente ou obsolète"| TOKENS
    TOKENS -->|"initializeStyles()"| STYLES
    STYLES -->|"applyButtonDefaultStyle()\napplyListNodeStyle()\napplyCircularMenuStyle()\n…"| WIDGETS
```

### Navigation entre les écrans (flux partagé CNC)

```mermaid
stateDiagram-v2
    [*] --> Splash
    Splash --> Main : connexion établie ou délai dépassé
    Main --> Jog : section de menu → Jog
    Main --> Status : section de menu → Status
    Main --> Settings : section de menu → Settings
    Main --> FirmwareStatus : section de menu → Console
    Settings --> SettingsList : sous-réglages
    Settings --> Information : à propos
    Status --> GcState : vue 3, état de l'analyseur
    GcState --> Status : retour
    SettingsList --> RangeEditor : sensibilité de la molette
    RangeEditor --> SettingsList : régler / retour
    Status --> ChangeTool : M6 demandé (événement firmware)
    Jog --> ChangeTool : l'utilisateur navigue
    ChangeTool --> Probe : sonde d'outil optionnelle
    Probe --> ChangeTool : résultat renvoyé
    Status --> Files : menu fichiers
    Files --> Status : tâche lancée
    Files --> MessageBox : confirmer / supprimer
    MessageBox --> Files : retour
    Settings --> ConnectionStatus : infos de transport
    Settings --> WiFiScan : connexion à WiFi
    Settings --> ServerScan : connexion à un serveur TCP
    Settings --> BtScan : connexion à un hôte BT
    Settings --> Baudrate : sélection du débit
    Settings --> Language : sélecteur de langue
    Settings --> ScreenTimeout : sélecteur de délai d'expiration
    Settings --> Polling : sélecteur d'intervalle d'interrogation
    Settings --> OutputSelection : sélecteur de transport
    Jog --> Input : modifier pas/vitesse d'avance
    Status --> Input : modifier les overrides
    Input --> Jog
    Input --> Status
```

L'**alerte critique** (`main/display/cnc/components/critical_alert.cpp`) n'est pas une cible de navigation : elle s'abonne à la valeur `critical_alert` et ouvre une boîte de message par-dessus l'écran actif quel qu'il soit lorsqu'une condition levée en dehors de l'UI nécessite l'intervention de l'utilisateur (débordement de saisie, action Recover).

### Unités de travail (pouce / mm)

Deux en-têtes partagés portent la logique d'unités utilisée par plusieurs écrans :

- `main/display/esp3d_unit_sections.h` — les listes de pas de jog / de feedrate contiennent une section par unité de travail (`mm;0.01;0.1;1;10;in;0.001;0.01;0.1;1`); la section est sélectionnée par G20 / G21, aucune conversion n'est jamais effectuée.
- `main/display/cnc/screens/position_unit.h` — l'étiquette `mm` / `in` à côté des positions suit l'**unité de rapport** (`$13` / `report_inches`), et non G20 / G21 ; c'est aussi le badge du WCS actif du bouton de position.

Détails : [jog_unit_lists.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/jog_unit_lists.md), [inch_mm_units_reference.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/inch_mm_units_reference.md).

### Hiérarchie des composants

```mermaid
classDiagram
    class RotaryBaseComponent {
        <<abstract>>
        +handleEncoderEvent(lv_event_t*)
        +setDebounceThreshold(int64_t)
        #processEncoderStep(dir, step, total)*
    }
    class CircularMenuComponent {
        +showMenu()
        +simulate_click(section_id)
        +updateOrientation(orientation)
        +updateThemeColor()
        +enableEncoderFor(index)
        +prepareForDestruction()
    }
    class ListMenuComponent {
        +move_up() / move_down()
        +updateItemList(items, count)
        +setEncoderInterceptCallback(cb)
        +prepareForDestruction()
    }
    class PanelComponent {
        +addItem(obj, values) int32_t
        +setFocusedItem(id)
        +enableEncoderFor(mode)
        +activateItem(id)
        +prepareForDestruction()
    }
    class VirtualButtonsComponent {
        +update_button(idx, icon, enabled)
        +simulate_click(idx)
        +updateOrientation(orientation)
        +attachSwitchEmulation(obj, n)$
        +prepareForDestruction()
    }
    class customKeyboard {
        <<namespace>>
        +create(KeyboardConfig) lv_obj_t*
        +set_type(obj, KeyboardType)
        +finalize_numeric_input(obj, allowLeadingZeros)
    }
    RotaryBaseComponent <|-- CircularMenuComponent
    RotaryBaseComponent <|-- ListMenuComponent
    RotaryBaseComponent <|-- PanelComponent
```

---

## Documentation des composants principaux

| Sous-module | Chemin | Fichiers clés | Documentation |
|-----------|------|-----------|---------------|
| **ui_core** — tâche LVGL, UIManager, thème, ressources | `main/display/` | `esp3d_x_ui.h/cpp`, `esp3d_ui.h/cpp`, `esp3d_resources.cpp`, `esp3d_snapshot.h`, `esp3d_translations_id_map.h` | [`docs/architecture/screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md), [`docs/ui_resources/development.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md), [`docs/ui_resources/theme_palette.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md), [`docs/ui_resources/ui_style_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) |
| **ui_components** — widgets réutilisables | `main/display/components/` | `circular_menu_component.h`, `list_menu_component.h`, `panel_component.h`, `virtual_buttons_component.h`, `custom_keyboard_component.h/cpp` | [`docs/architecture/Input_system.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md), [`docs/architecture/screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) |
| **common_screens** — écrans indépendants du transport | `main/display/screens/` | `generic_screen.h`, `circular_menu_screen.h`, `list_menu_screen.h`, `input_screen.*`, `message_box_screen.*`, `splash_screen.*`, `wifi_scan_screen.*`, `connection_status_screen.*`, `range_editor_screen.*` | [`docs/architecture/screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md), [`docs/architecture/screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) |
| **activity_monitoring** — expiration d'écran/rétroéclairage | `main/display/activity_monitoring.cpp` | `activity_monitoring.cpp/.h` | `components/esp3d_activity_manager/` |
| **cnc_shared** — écrans CNC partagés | `main/display/cnc/screens/` | `main_screen.cpp`, `jog_screen.cpp`, `status_screen.cpp`, `settings_screen.cpp`, `macros_screen.cpp`, `macro_manager.h/cpp`, `firmware_status_screen.cpp`, `information_screen.cpp`, `gc_state_screen.cpp`, `position_unit.h` ; `components/critical_alert.cpp` | [`docs/ux_flows/`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/) |
| **fluidnc_module** — interface spécifique à FluidNC | `main/display/cnc/fluidnc/` | `connection_status.h`, `change_tool_screen.cpp`, `files_screen.cpp`, `probe_screen.cpp` | [`docs/ux_flows/`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/) |
| **grbl_module** — interface spécifique à grbl | `main/display/cnc/grbl/` | `esp3d_screen_type.cpp`, `connection_status.h`, `change_tool_screen.cpp`, `files_screen.cpp`, `probe_screen.cpp` | [`docs/ux_flows/`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/) |
| **grblhal_module** — interface spécifique à grblHAL | `main/display/cnc/grblhal/` | `esp3d_screen_type.cpp`, `connection_status.h`, `change_tool_screen.cpp`, `files_screen.cpp`, `probe_screen.cpp` | [`docs/ux_flows/`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/) |

### Documentation associée

| Sujet | Document |
|-------|---------|
| Architecture des écrans, base `GenericScreen`, motifs d'enregistrement | [`docs/architecture/screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) |
| Idiome sûr de transition d'écran basé sur les minuteries | [`docs/architecture/screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) |
| Système d'entrée (encodeur, boutons, commutateur, potentiomètre) | [`docs/architecture/Input_system.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) |
| Architecture du pilote d'affichage (SPI / RGB / I80, calcul d'orientation) | [`docs/architecture/display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) |
| Format binaire de la partition `ui_resources`, `generate_resources.py`, mise à jour SD | [`docs/ui_resources/development.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) |
| 26 jetons de couleur sémantiques, valeurs RGBA par thème, conventions de conception | [`docs/ui_resources/theme_palette.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) |
| Architecture de `ThemeStyles`, catalogue `apply*`, inventaire des styles par écran | [`docs/ui_resources/ui_style_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) |
| Ajout/modification d'icônes et de polices, flux de mise à jour par carte SD | [`docs/guides/ui_resources_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md) |
| Flux UX écran par écran pour FluidNC / grblHAL | [`docs/ux_flows/`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/) |
| Sons de l'interface (API sémantique `ESP3DSoundEvent`, `ESP3D_SELECTION_BEEP` …) | [`docs/architecture/sound_system.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/sound_system.md) |
| Jog à l'encodeur, réglage de sensibilité de la molette | [`docs/architecture/handwheel_jog.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/handwheel_jog.md) |
| Stratégie de niveaux d'interface (SMALL / MEDIUM / BIG ; tableau de bord 1.47") | [`docs/ongoing_reflection/display_dashboard_and_ui_tiers_strategy.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/display_dashboard_and_ui_tiers_strategy.md) |
| Contraintes mémoire (tas, fragmentation, WiFi vs BT) | [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) |

---

## Contraintes critiques

| Règle | Raison |
|------|--------|
| Tous les appels `lv_obj_*` / `lv_style_*` doivent se trouver à l'intérieur de `_lock_acquire` / `_lock_release` ou dans les callbacks d'événement/de minuterie LVGL | LVGL est strictement mono-thread sur le Core 1 |
| Ne jamais détruire d'objets LVGL dans un callback d'événement | Utiliser des minuteries de nettoyage `lv_timer_create()` — voir `screen_transitions_flow.md` |
| `initializeStyles()` / `resetStyles()` uniquement depuis la tâche LVGL ou avant son démarrage | Les API `lv_style_*` ne sont pas thread-safe |
| Ne jamais appeler `lv_obj_remove_style_all()` sur les widgets stylisés via `apply*Style()` | Les styles sont des objets partagés ; les supprimer tous les retire du pool partagé |
| Après `esp3d_resources_write_blob()`, la vue mmap est obsolète | Le service de mise à jour doit redémarrer immédiatement après une écriture de blob réussie |
| Tous les `calloc`/`malloc` du code d'affichage doivent être vérifiés ; journaliser la mémoire libre totale + le plus grand bloc en cas d'échec | Le tas peut descendre à ~10 Ko en mode Bluetooth ; un échec d'allocation silencieux fait planter le système |
