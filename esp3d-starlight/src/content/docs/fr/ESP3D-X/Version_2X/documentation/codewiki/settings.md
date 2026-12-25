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

## Relations entre les composants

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

| Sous-module | Fichier | Classe de base | Rôle |
|---|---|---|---|
| [Settings Screen](settings_settings_screen.md) | `settings_screen.cpp` | `CircularMenuScreen` | Point central du menu radial — préférences de l'interface, thème, routage des sorties |
| [Settings List Screen](settings_settings_list_screen.md) | `settings_list_screen.cpp` | `ListMenuScreen` | Éditeur de liste défilante — réglage du jog, identifiants réseau, activation des fonctionnalités |

---

## Settings Screen — Résumé de haut niveau

Le **Settings Screen** (espace de noms `settingsScreen`) est le point d'entrée principal depuis l'écran principal. Il présente un `CircularMenuScreen` (menu radial d'icônes) dont les sections sont compilées conditionnellement selon les fonctionnalités de compilation.

### Sections du menu (conditionnelles à la compilation)

| Section | Garde de fonctionnalité | Action |
|---|---|---|
| Lock UI | — | Active ou désactive la visibilité du bouton de verrouillage du boîtier de commande |
| Sound | `ESP3D_BUZZER_FEATURE` | Active ou désactive le buzzer |
| Rotation | `ESP3D_DYNAMIC_ROTATION_FEATURE` | Le codeur ajuste l'orientation de l'écran (0°/90°/180°/270°) |
| Backlight | `ESP3D_BRIGHTNESS_CONTROL_FEATURE` | Le codeur ajuste la luminosité de 0 à 100 % |
| Langue | — | Navigue vers l'écran des langues |
| Thème | — | L'encodeur parcourt les thèmes d'interface web disponibles (aperçu en direct) |
| Réinitialiser les paramètres | — | Confirmation → `esp3dXsettings.reset()` → redémarrage |
| Redémarrage usine | `ESP3D_FACTORY_FEATURE` | Confirmation → démarrage de la partition d'usine → redémarrage |
| Éditeur de paramètres | — | Navigue vers l'écran de la liste des paramètres |
| Sélection de la sortie | builds BT/WiFi/UART Ext | Navigue vers l'écran de sélection de la sortie |
| Configuration de la sortie | — | Selon le contexte : débit en bauds / scan WiFi / scan BT |
| Scan du serveur | `ESP3D_IP_CNC_CLIENT_FEATURE` | Navigue vers l'écran de scan du serveur |

### Modes de l'encodeur

Le menu circulaire prend en charge trois sous-modes spéciaux de l'encodeur en plus de la navigation normale entre les sections :

- `ESP3D_ENCODER_THEME` — parcourt les thèmes ; aperçu en direct des couleurs avant confirmation
- `ESP3D_ENCODER_ROTATION` — fait pivoter `pending_orientation_` par pas de ±90° ; confirmé ou annulé sur Back/OK
- `ESP3D_ENCODER_BACKLIGHT` — ajuste la luminosité par incréments de 5 % ; enregistré dans la NVS lors de la confirmation

Voir [Settings Screen](settings_settings_screen.md) pour tous les détails.

---

## Settings List Screen — Résumé général

Le **Settings List Screen** (espace de noms `settingsListScreen`) est un `ListMenuScreen` défilant accessible depuis la section Settings Editor. Il expose deux catégories de paramètres :

### Paramètres de navigation (ouvrent un sous-écran ou une boîte de dialogue)

- Intervalle d'interrogation, Minuterie d'écran, Extensions de fichiers
- Identifiants réseau : WiFi SSID / Mot de passe / Oublier, BT PIN / clé BLE / Oublier l'hôte BT
- Transport IP/WebSocket : Adresse du serveur, Port du serveur, Chemin WebSocket
- Pas de jog et avances de jog par axe (X/Y/Z/A/B/C)

### Paramètres à bascule (activés/désactivés sur place)

- Macros activées, Sonde activée, Changement d'outil activé
- Bypass Safety Focus, Mode MPG (grblHAL uniquement), Échange RX/TX

La liste conserve la position de défilement lors des navigations via `last_selected_index`. Les noms d'axes respectent l'observable de dénomination UVW grblHAL `$376` (`axis_names`).

Voir [Settings List Screen](settings_settings_list_screen.md) pour tous les détails.

---

## Flux de données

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
