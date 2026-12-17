---
title: "Module de paramètres"
---

# Module de paramètres

## Introduction

Le module de paramètres fournit l'interface de configuration complète destinée à l'utilisateur du boîtier de commande Pibot CNC. Il est composé de deux écrans complémentaires — un **écran Paramètres** radial et un **écran de liste des paramètres** défilable — qui exposent ensemble tous les paramètres configurables, de l'apparence de l'interface utilisateur jusqu'aux détails du transport CNC et au réglage des mouvements manuels (jog).

Les deux écrans fonctionnent exclusivement sur LVGL Core 1 et suivent le cycle de vie standard des écrans du boîtier de commande : `create()` → utilisation active → `prepareForDestruction()` → auto-nettoyage LVGL `LV_EVENT_DELETE`. Toutes les modifications sont persistées dans la NVS via `ESP3DSettings` (`esp3dXsettings`) et prennent effet immédiatement ou après le prochain redémarrage, comme indiqué pour chaque paramètre.

---

## Aperçu de l'architecture

```mermaid
graph TD
    main_screen["Écran principal\n(main_screen.cpp)"]
    settings["Écran Paramètres\n(settings_screen.cpp)\nCircularMenuScreen"]
    settings_list["Écran de liste des paramètres\n(settings_list_screen.cpp)\nListMenuScreen"]

    %% Sub-screens launched FROM Settings Screen
    languages["Écran des langues"]
    output_selection["Écran de sélection de la sortie"]
    baudrate["Écran du débit en bauds"]
    wifi_scan["Écran de scan WiFi"]
    scan_bt["Écran de scan BT"]
    server_scan["Écran de scan du serveur"]
    message_box["Écran de boîte de dialogue\n(dialogues de confirmation)"]

    %% Sub-screens launched FROM Settings List Screen
    polling["Écran de sondage"]
    screen_timeout["Écran de délai d'extinction"]
    input_screen["Écran de saisie\n(texte / numérique / code PIN)"]

    main_screen -->|"naviguer vers les paramètres"| settings
    settings -->|"retour"| main_screen
    settings -->|"section Édition des paramètres"| settings_list
    settings -->|"section Langue"| languages
    settings -->|"section Sélection de la sortie"| output_selection
    settings -->|"Configuration de la sortie (serial/uart_ext)"| baudrate
    settings -->|"Configuration de la sortie (WiFi socket/ws)"| wifi_scan
    settings -->|"Configuration de la sortie (BT)"| scan_bt
    settings -->|"section Scan du serveur"| server_scan
    settings -->|"Confirmation réinitialisation / valeurs usine"| message_box

    settings_list -->|"retour"| settings
    settings_list -->|"Sondage"| polling
    settings_list -->|"Délai d'extinction"| screen_timeout
    settings_list -->|"Extension de fichier / SSID WiFi / etc."| input_screen
    settings_list -->|"Confirmation oublier WiFi / oublier BT"| message_box
```

---

## Component Relationships

```mermaid
graph LR
    subgraph Settings Module
        SS["SettingsScreen\n(CircularMenuScreen)"]
        SLS["SettingsListScreen\n(ListMenuScreen)"]
    end

    subgraph UI Framework
        CMScreen["CircularMenuScreen\n(base class)"]
        LMScreen["ListMenuScreen\n(base class)"]
        CMComp["CircularMenuComponent"]
        VBComp["VirtualButtonsComponent"]
    end

    subgraph Status Overlays
        ConnStatus["ConnectionStatusComponent"]
        FwStatus["FirmwareStatusComponent"]
    end

    subgraph Core Services
        UIManager["UIManager\n(ui_manager)"]
        Settings["ESP3DSettings\n(esp3dXsettings)"]
        Trans["TranslationService"]
        Buzzer["esp3d_sound"]
    end

    SS --> CMScreen
    SS --> ConnStatus
    SS --> FwStatus
    SLS --> LMScreen
    CMScreen --> CMComp
    CMScreen --> VBComp
    SS --> UIManager
    SS --> Settings
    SS --> Trans
    SS --> Buzzer
    SLS --> UIManager
    SLS --> Settings
    SLS --> Trans
```

---

## Cycle de vie des écrans

Les deux écrans mettent en œuvre le même modèle de cycle de vie en trois phases, sécurisé, utilisé dans l'ensemble du framework de l'interface utilisateur :

```mermaid
sequenceDiagram
    participant Caller
    participant Screen
    participant LVGL

    Caller->>Screen: create()
    Screen->>LVGL: lv_obj_create() + enregistrement des composants
    Screen->>LVGL: lv_obj_add_event_cb(LV_EVENT_DELETE, onScreenDestroy)
    Screen->>UIManager: registerScreen()

    Note over Screen: Utilisation active

    Caller->>Screen: navigateTo(target) via ESP3D_TRANSITION_START
    Screen->>Screen: cleanup_timer_cb() se déclenche
    Screen->>Screen: prepareForDestruction()
    Screen->>LVGL: lv_scr_load_anim(next_screen)
    LVGL-->>Screen: LV_EVENT_DELETE se déclenche
    Screen->>Screen: onScreenDestroy() - suppression des objets C++
    Screen->>UIManager: unregisterScreen()
```

---

## Sub-modules

| Sub-module | File | Base Class | Purpose |
|---|---|---|---|
| [Settings Screen](settings_settings_screen.md) | `settings_screen.cpp` | `CircularMenuScreen` | Radial menu hub — UI preferences, theme, output routing |
| [Settings List Screen](settings_settings_list_screen.md) | `settings_list_screen.cpp` | `ListMenuScreen` | Scrollable list editor — jog tuning, network credentials, feature toggles |

---

## Settings Screen — High-Level Summary

The **Settings Screen** (`settingsScreen` namespace) is the primary entry point from the Main Screen. It presents a `CircularMenuScreen` (radial icon menu) whose sections are conditionally compiled based on build features.

### Menu Sections (compile-time conditional)

| Section | Feature Guard | Action |
|---|---|---|
| Lock UI | — | Toggles pendant lock button visibility |
| Sound | `ESP3D_BUZZER_FEATURE` | Toggles buzzer on/off |
| Rotation | `ESP3D_DYNAMIC_ROTATION_FEATURE` | Encoder adjusts screen orientation (0°/90°/180°/270°) |
| Backlight | `ESP3D_BRIGHTNESS_CONTROL_FEATURE` | Encoder adjusts brightness 0–100% |
| Language | — | Navigates to Languages Screen |
| Theme | — | Encoder cycles through available UI themes (live preview) |
| Reset Settings | — | Confirmation → `esp3dXsettings.reset()` → restart |
| Factory Reboot | `ESP3D_FACTORY_FEATURE` | Confirmation → boot factory partition → restart |
| Settings Editor | — | Navigates to Settings List Screen |
| Output Selection | BT/WiFi/UART Ext builds | Navigates to Output Selection Screen |
| Output Configuration | — | Context-sensitive: baud rate / WiFi scan / BT scan |
| Server Scan | `ESP3D_IP_CNC_CLIENT_FEATURE` | Navigates to Server Scan Screen |

### Encoder Modes

The circular menu supports three special encoder sub-modes beyond normal section navigation:

- `ESP3D_ENCODER_THEME` — cycles themes; live-previews colors before confirming
- `ESP3D_ENCODER_ROTATION` — rotates `pending_orientation_` ±90° steps; confirmed or cancelled on Back/OK
- `ESP3D_ENCODER_BACKLIGHT` — adjusts brightness in 5% increments; saved to NVS on confirm

See [Settings Screen](settings_settings_screen.md) for full details.

---

## Settings List Screen — High-Level Summary

The **Settings List Screen** (`settingsListScreen` namespace) is a scrollable `ListMenuScreen` reached from the Settings Editor section. It exposes two categories of settings:

### Navigation Settings (open a sub-screen or dialog)

- Polling interval, Screen timeout, File extensions
- Network credentials: WiFi SSID / Password / Forget, BT PIN / BLE passkey / Forget BT Host
- IP/WebSocket transport: Server address, Server port, WebSocket path
- Per-axis Jog steps and Jog feedrates (X/Y/Z/A/B/C)

### Toggle Settings (checked on/off in place)

- Macros enabled, Probe enabled, Tool Change enabled
- Bypass Safety Focus, MPG Mode (grblHAL only), Swap RX/TX

The list preserves scroll position across navigations via `last_selected_index`. Axis names respect the grblHAL `$376` UVW naming observable (`axis_names`).

See [Settings List Screen](settings_settings_list_screen.md) for full details.

---

## Data Flow

```mermaid
flowchart TD
    NVS[("NVS\n(ESP3DSettings)")]
    User["User Input\n(touch / encoder / buttons)"]

    subgraph Settings Screen
        SS_Read["Read current values\n(buzzer, theme, backlight…)"]
        SS_Write["Write updated values\n(toggle / encoder confirm)"]
    end

    subgraph Settings List Screen
        SLS_Read["Read setting values\n(jog steps, WiFi SSID…)"]
        SLS_Write["Write setting values\n(on OK callback)"]
    end

    NVS -->|"load on create"| SS_Read
    NVS -->|"load on create"| SLS_Read
    User --> SS_Read
    User --> SLS_Read
    SS_Write -->|"writeByte / writeString"| NVS
    SLS_Write -->|"writeByte / writeString\n/ writeUint32"| NVS
```

---

## Points d'intégration

| Système | Utilisé par | Comment |
|---|---|---|
| `ESP3DSettings` (`esp3dXsettings`) | Les deux écrans | Lecture/écriture de toutes les valeurs de configuration persistantes |
| `UIManager` (`ui_manager`) | Les deux écrans | Thème, orientation, enregistrement des écrans, ancrage des superpositions |
| `ESP3DTranslationService` | Les deux écrans | Tous les libellés traduits au moment du rendu |
| `esp3d_sound` | Écran Paramètres | Activation du son + retour auditif |
| `ESP3DCommands` | Écran de liste des paramètres | Détection du type de transport actif pour les éléments conditionnels |
| `ConnectionStatusComponent` | Écran Paramètres | Superposition de l'état du transport en temps réel |
| `FirmwareStatusComponent` | Écran Paramètres | Superposition de l'état du firmware CNC en temps réel |
| `messageBoxScreen` | Les deux écrans | Dialogues de confirmation (réinitialisation, valeurs usine, oubli WiFi/BT) |
| `inputScreen` | Écran de liste des paramètres | Éditeurs texte/numérique/code PIN pour les identifiants et les valeurs de jog |
| `macroManager` | Écran de liste des paramètres | Chargement/effacement de la liste de macros lorsque l'activation des macros change |

---

## Documentation associée

- [Framework de l'interface utilisateur](ui_core.md) — classes de base des écrans (`CircularMenuScreen`, `ListMenuScreen`)
- [Composants d'interface utilisateur](ui_components.md) — `CircularMenuComponent`, `VirtualButtonsComponent`, `ListMenuComponent`
- [Écrans communs](common_screens.md) — `inputScreen`, `messageBoxScreen`, `languagesScreen`, `baudrateScreen`
- [Écrans CNC partagés](cnc_shared.md) — écrans voisins : principal, jog, statut, macros, état du firmware
- [Plateforme de base](esp3d_core.md) — `ESP3DSettings`, `ESP3DValues`, `UIManager`
- [docs/architecture/screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) — architecture du système d'écrans
- [docs/architecture/screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) — modèles de sécurité des transitions
