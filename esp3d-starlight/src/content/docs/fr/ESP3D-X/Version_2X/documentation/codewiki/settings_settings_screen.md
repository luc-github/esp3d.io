---
title: "settings_settings_screen"
---

# settings_settings_screen

## Introduction

`settings_settings_screen` est l'**écran de configuration de premier niveau du boîtier de commande**. Il présente un
menu circulaire (radial) où chaque section en part de cercle correspond à un aspect configurable du
boîtier de commande — des choix cosmétiques (thème, langue, rétroéclairage) au câblage de transport (vitesse
série, analyse des appareils Bluetooth, analyse du serveur WiFi) et aux actions destructives (réinitialisation
d'usine, redémarrage d'usine).

**Fichier source :** `main/display/cnc/screens/settings_screen.cpp`

L'écran est construit sur [`CircularMenuScreen`](screen_base_infrastructure.md) et hérite donc de la navigation
radiale standard, de la fermeture en deux phases et de l'infrastructure encodeur/par glisser tactile. Il héberge
également deux composants superposés — `ConnectionStatusComponent` et `FirmwareStatusComponent` — de manière
cohérente avec les autres écrans de travail CNC.

---

## Aperçu de l'architecture

```mermaid
graph TD
    subgraph cnc_shared["cnc_shared (UI_Framework_&_Screens)"]
        SS["settingsScreen::create()\nmain/display/cnc/screens/settings_screen.cpp"]
        CMS["CircularMenuScreen\n(classe de base)"]
        GS["GenericScreen\n(classe de base)"]
        CSC["ConnectionStatusComponent"]
        FSC["FirmwareStatusComponent"]
    end

    subgraph child_screens["Écrans enfants"]
        LANG["languages_screen"]
        SLS["settings_list_screen"]
        BR["baudrate_screen"]
        WS["wifi_scan_screen"]
        BT["scan_bt_screen"]
        SRV["server_scan_screen"]
        OPS["output_selection_screen"]
        MB["message_box_screen"]
    end

    subgraph parent["Écran parent"]
        MAIN["main_screen"]
    end

    subgraph settings_nvm["Stockage persistant"]
        NVS["ESP3DSettings (NVS)\nesp3d_output_client\nesp3d_brightness_level\nesp3d_hide_lock\nesp3d_orientation\nesp3d_theme"]
    end

    MAIN -->|"navigue vers"| SS
    SS --> CMS --> GS
    SS -->|"superpose"| CSC
    SS -->|"superpose"| FSC
    SS -->|"Section Langue"| LANG
    SS -->|"Section Éditeur de réglages"| SLS
    SS -->|"Config sortie serial/uart"| BR
    SS -->|"Config sortie wifi/ws"| WS
    SS -->|"Config sortie BT"| BT
    SS -->|"Section Analyse serveur"| SRV
    SS -->|"Section Sélection de sortie"| OPS
    SS -->|"confirmation"| MB
    SS -->|"lecture/écriture"| NVS
```

---

## Section Map

The circular menu is composed of sections that are included or excluded at **compile time** via
preprocessor flags. Sections are assigned sequential IDs (the `SettingsSections` enum) starting
from 0; the total count is `ESP3D_TOTAL_SECTIONS`.

| Section enum | Default ID | Compile guard | Label key | Behavior |
|---|---|---|---|---|
| `ESP3D_SECTION_LOCK_UI` | 0 | always | `show_lock_ui` / `hide_lock_ui` | Toggle UI lock visibility (persisted to NVS, icon updated in-place) |
| `ESP3D_SECTION_SOUND` | 1 | `ESP3D_BUZZER_FEATURE` | `enable_sound` / `disable_sound` | Toggle sound on/off (persisted, `esp3d_sound.enable()`, see [buzzer.md](buzzer.md)) |
| `ESP3D_SECTION_ROTATION` | 2 | `ESP3D_DYNAMIC_ROTATION_FEATURE` | `orientation` | Enter rotation edit mode; encoder cycles 0→90→180→270 degrees |
| `ESP3D_SECTION_BACKLIGHT` | 3 | `ESP3D_BRIGHTNESS_CONTROL_FEATURE` | raw `"N%"` | Enter backlight edit mode; encoder steps ±5% (0–100%) |
| `ESP3D_SECTION_LANGUAGE` | +0 | always | `ui_language` | Navigate to `languages_screen` |
| `ESP3D_SECTION_THEME` | +1 | always | `theme` + theme name | Enter theme-selection edit mode; live preview on encoder step |
| `ESP3D_SECTION_RESET_SETTINGS` | +2 | always | `reset_settings` | Confirmation dialog then `esp3dXsettings.reset()` + `esp_restart()` |
| `ESP3D_SECTION_FACTORY_REBOOT` | +3 | `ESP3D_FACTORY_FEATURE && ESP3D_SHOW_MENU_FACTORY` | `factory_reboot` | Confirmation dialog then `esp3dCommands.rebootToFactory()` + `esp_restart()` |
| `ESP3D_SECTION_SETTINGS_EDITOR` | +n | always | `settings_editor` | Navigate to `settings_list_screen` |
| `ESP3D_SECTION_OUTPUT_SELECTION` | +n+1 | `ESP3D_BT_SERIAL_FEATURE or ESP3D_BT_BLE_FEATURE or ESP3D_WIFI_FEATURE or ESP3D_UART_EXT_FEATURE` | dynamic | Navigate to `output_selection_screen` |
| `ESP3D_SECTION_OUTPUT_CONFIGURATION` | +n+2 | always | dynamic per client type | Navigate to `baudrate_screen`, `wifi_scan_screen`, or `scan_bt_screen` depending on the **running** output client |
| `ESP3D_SECTION_SERVER_SCAN` | +n+3 | `ESP3D_IP_CNC_CLIENT_FEATURE` | `server_scan` | Navigate to `server_scan_screen`; hidden unless `socket_client` or `websocket_client` is active output |

### Output Configuration Dynamic Routing

The `ESP3D_SECTION_OUTPUT_CONFIGURATION` section navigation target is resolved at runtime from the
**running** output client (`esp3dCommands.getOutputClient()`), and so is the section shown in
`create()` (a14). The NVS value (`esp3d_output_client`) is the mode for the next boot: after
"select WiFi + refuse reboot" the device is still on serial, and showing WiFi (scan buttons…)
offered actions that could only fail with "invalid mode" until the reboot happened. See
[settings_selection_screens.md](settings_selection_screens.md) for the output selection screen.

| `ESP3DClientType` | Target screen |
|---|---|
| `serial` | `baudrate_screen` |
| `uart_ext` (if `ESP3D_UART_EXT_FEATURE`) | `baudrate_screen` |
| `socket_client` (if `ESP3D_IP_CNC_CLIENT_FEATURE`) | `wifi_scan_screen` |
| `websocket_client` (if `ESP3D_WS_CLIENT_SERVICE_FEATURE`) | `wifi_scan_screen` |
| `bt_serial` / `bt_ble` (if `ESP3D_BT_*_FEATURE`) | `scan_bt_screen` |

---

## Encoder Modes

The encoder can be **repurposed** from menu navigation to value-editing for three sections. The
active mode is tracked inside `CircularMenuComponent::encoderEnabledFor()` and queried by
`onEncoderEvent`.

| Mode constant | Value | Active when | Encoder direction effect |
|---|---|---|---|
| `ESP3D_MENU_SELECTION` | base | default | Navigate to adjacent section |
| `ESP3D_ENCODER_ROTATION` | `ESP3D_MENU_SELECTION + 1` | Rotation section toggled on | Cycle orientation 0/900/1800/2700 (tenths-of-degrees), wrapping |
| `ESP3D_ENCODER_BACKLIGHT` | `ESP3D_MENU_SELECTION + 2` | Backlight section toggled on | Adjust brightness ±5% (clamped 0–100%) |
| `ESP3D_ENCODER_THEME` | `ESP3D_MENU_SELECTION + 3` | Theme section toggled on | Cycle to next/previous theme with live preview |

The **section enters edit mode** on first tap and **exits/saves on second tap**; the Back button
cancels and restores the prior cached value. Section arc and icon colors change to
`ESP3D_ACCENT_ACTIVE_COLOR` while active to provide visual feedback.

```mermaid
stateDiagram-v2
    direction LR
    [*] --> SelectionMode : create()
    SelectionMode --> RotationEdit : tap Rotation section (1st)
    SelectionMode --> BacklightEdit : tap Backlight section (1st)
    SelectionMode --> ThemeEdit : tap Theme section (1st)
    RotationEdit --> SelectionMode : tap Rotation section (2nd) - apply
    RotationEdit --> SelectionMode : Back press - cancel and restore cached_orientation_
    BacklightEdit --> SelectionMode : tap Backlight section (2nd) - save to NVS
    BacklightEdit --> SelectionMode : Back press - cancel and restore cached_backlight_level_
    ThemeEdit --> SelectionMode : tap Theme section (2nd) - save to NVS
    ThemeEdit --> SelectionMode : Back press - cancel and restore cached_theme_
```

---

## Boutons virtuels

Trois boutons virtuels sont définis en bas de l'écran :

| Emplacement du bouton | Icône (mode sélection) | Icône (mode édition, tactile uniquement) | Comportement à l'appui | Comportement au relâchement |
|---|---|---|---|---|
| Bouton 0 (OK) | icône de confirmation | icône de confirmation | `simulate_click(current_section)` sur le menu circulaire | `releaseSection(current_section)` |
| Bouton 1 (rotation horaire) | masquée | `arrow_up_b` | Émet un pas d'encodeur `+1` via `emitEncoderStep(1)` | Aucune action |
| Bouton 2 (Retour / rotation antihoraire) | `back_b` | `arrow_down_b` | Mode sélection : bip. Édition avec encodeur matériel : aucune action. Édition tactile uniquement : émet un pas d'encodeur `-1` | Mode sélection : navigation vers `main_screen`. Édition avec encodeur matériel : annule et restaure la valeur en cache |

`ShowEncoderControls(bool state)` est appelé après chaque appui/relâchement de section pour afficher/masquer le
bouton 1 et échanger l'icône du bouton 2 entre `back_b` et `arrow_down_b`, afin de garder la barre de boutons
cohérente avec le mode d'encodeur actuel. Cette fonction ne fait rien sur les versions avec encodeur matériel
(`ESP3D_HARDWARE_ENCODER_FEATURE`).

---

## Référence des fonctions

### `create()`

Point d'entrée appelé par le routeur d'écrans lorsque `ESP3DScreenType::settings` est demandé.

1. Réinitialise tous les indicateurs statiques de garde de transition via `ESP3D_TRANSITION_RESET`.
2. Lève une `std::runtime_error` si une instance existe déjà (signale un bug de gestion des écrans).
3. Construit le tableau statique `settings_menu_sections[]` (filtré à la compilation par les drapeaux de
   fonctionnalités).
4. Crée un `CircularMenuScreen` avec `std::nothrow` ; valide avec `isValid()`.
5. Pré-initialise le texte de la section thème avant que `showMenu()` ne l'affiche (évite un flash de l'étiquette
   « Theme » au premier démarrage, alors que le tableau statique des sections est encore `Translatable`).
6. Appelle `showMenu()` pour afficher le menu radial.
7. Enregistre l'écran auprès de `UIManager` et attache le gestionnaire `LV_EVENT_DELETE` (`onScreenDestroy`) à
   l'objet LVGL racine pour un nettoyage automatique sécurisé.
8. Appelle `onScreenCreated()` pour appliquer à chaque section l'état initial connu à l'exécution.
9. Sur les versions tactiles uniquement, masque le bouton 1 au départ (il n'est affiché que pendant l'édition de
   valeur).
10. Crée les superpositions `ConnectionStatusComponent` et `FirmwareStatusComponent` avec `std::nothrow` ;
    journalise et passe outre proprement si l'allocation échoue.

### `onScreenDestroy(lv_event_t *e)`

Gestionnaire LVGL `LV_EVENT_DELETE` enregistré sur l'objet racine de l'écran.

- Si `prepareForDestruction()` n'a pas encore été appelé (chemin d'urgence), l'appelle maintenant.
- Supprime `firmware_status_component` et `connection_status_component`.
- Appelle `ui_manager.unregisterScreen(ESP3DScreenType::settings)`.
- Supprime `settings_screen_obj_instance` et met tous les pointeurs statiques à null.

### `onMenuSectionPress(int32_t section_id)`

Appelé par `CircularMenuComponent` sur tout événement d'appui sur une section.

- Se protège contre un état d'écran invalide et les verrous de transition (`isActionAllowed`).
- Joue `ESP3D_SELECTION_BEEP`.

### `onMenuSectionRelease(int32_t section_id, uint32_t duration_ms)`

Le répartiteur d'actions principal. Gère toute la logique propre à chaque section au relâchement.

| Section | Action effectuée |
|---|---|
| `LOCK_UI` | Bascule `ui_manager.getHideLock()` et met à jour l'icône + l'étiquette de la section sur place |
| `SOUND` | Bascule `esp3d_sound.enable(!esp3d_sound.enabled(), true)` (enregistré dans les réglages) et met à jour l'icône + l'étiquette de la section sur place |
| `ROTATION` | Bascule le mode `ESP3D_ENCODER_ROTATION` ; à la sortie applique l'orientation en attente via `ui_manager.setOrientationFromAngle()` |
| `BACKLIGHT` | Bascule le mode `ESP3D_ENCODER_BACKLIGHT` ; à la sortie écrit `esp3d_brightness_level` dans la NVS si la valeur a changé |
| `LANGUAGE` | `navigateTo(ESP3DScreenType::languages)` |
| `THEME` | Bascule le mode `ESP3D_ENCODER_THEME` ; à la sortie appelle `ui_manager.setTheme()` si le thème a changé. En prévisualisation en direct et lorsqu'un thème est appliqué, les composants d'état de connexion et d'état du firmware reçoivent `updateThemeColor()` (a14), comme les boutons virtuels et le menu circulaire |
| `RESET_SETTINGS` | Ouvre le `message_box_screen` de confirmation ; après confirmation : `esp3dXsettings.reset()` puis boîte d'information puis minuteur de 2 s puis `esp_restart()` |
| `FACTORY_REBOOT` | Ouvre le `message_box_screen` de confirmation ; après confirmation : `esp3dCommands.rebootToFactory()` puis boîte d'information puis minuteur de 2 s puis `esp_restart()` |
| `SETTINGS_EDITOR` | `navigateTo(ESP3DScreenType::settings_list)` |
| `OUTPUT_SELECTION` | `navigateTo(ESP3DScreenType::output_selection)` |
| `OUTPUT_CONFIGURATION` | Utilise le client de sortie en cours (`getOutputClient()`) ; redirige vers `baudrate`, `wifi_scan` ou `scan_bt` |
| `SERVER_SCAN` | `navigateTo(ESP3DScreenType::server_scan)` |

Après chaque relâchement, `ShowEncoderControls` est appelé pour synchroniser la visibilité des boutons avec le
nouveau mode d'encodeur.

### `onEncoderEvent(int32_t direction, int32_t step, int32_t total_steps)`

Répartit les pas d'encodeur en fonction du mode d'encodeur actuel :

- **`ESP3D_ENCODER_ROTATION`** : incrémente ou décrémente `pending_orientation_` de 900
  (dixièmes de degré), avec rebouclage à la frontière [0, 2700]. Appelle `setCenterTextRotation` pour
  l'aperçu en direct.
- **`ESP3D_ENCODER_BACKLIGHT`** : ajuste `pending_backlight_level_` de `direction * 5`, avec bornage
  à [0, 100]. Appelle `backlight_set()` et met à jour l'étiquette du texte brut de la section.
- **`ESP3D_ENCODER_THEME`** : appelle `ui_manager.nextTheme(false)` ou `previousTheme(false)`, met à
  jour le texte de la section du thème et force un redessin des boutons virtuels et du menu circulaire
  pour un aperçu en direct complet via `lv_obj_invalidate`.
- **`ESP3D_MENU_SELECTION`** (par défaut) : aucune action ici ; la classe de base gère automatiquement
  la navigation entre les sections.

### `onBackButtonPress(int32_t button_idx, void *user_data)`

- **Mode sélection** : joue `ESP3D_BACK_BEEP`.
- **Mode édition, encodeur matériel** : aucun bip ; l'action d'annulation est déclenchée au
  relâchement.
- **Mode édition, tactile uniquement** : émet un pas d'encodeur `-1` via
  `VirtualButtonsComponent::emitEncoderStep(-1)` (le bouton 2 sert également de rotation dans le sens
  antihoraire).

### `onBackButtonRelease(int32_t button_idx, uint32_t duration_ms, void *user_data)`

- **Tactile uniquement, mode édition** : aucune action au relâchement (l'action a déjà été effectuée
  à l'appui).
- **Encodeur matériel, mode édition** : réinitialise l'encodeur sur `ESP3D_MENU_SELECTION` et restaure
  les valeurs en cache :
  - **Rotation** : restaure `cached_orientation_` via `updateOrientation` +
    `setCenterTextRotation`.
  - **Rétroéclairage** : restaure `cached_backlight_level_` via `backlight_set()` et met à jour
    l'étiquette.
  - **Thème** : restaure `cached_theme_` via `ui_manager.setTheme(cached_theme_, false)` et force le
    rafraîchissement des couleurs du thème sur les boutons virtuels et le menu circulaire.
- **Mode sélection** : appelle `navigateTo(RETURN_SCREEN)` (`ESP3DScreenType::main`).

### `onOKButtonPress(int32_t button_idx, void *user_data)`

Simule un appui sur une section via `CircularMenuComponent::simulate_click` sur
`get_current_section()`.

### `onOKButtonRelease(int32_t button_idx, uint32_t duration_ms, void *user_data)`

Libère l'appui de section simulé via `CircularMenuComponent::releaseSection`.

### `onRotatePress(int32_t button_idx, void *user_data)`

Uniquement dans les compilations tactiles (`!ESP3D_HARDWARE_ENCODER_FEATURE`).

Émet un pas d'encodeur `+1` via `VirtualButtonsComponent::emitEncoderStep(1)`. Le bouton 1 fait office
d'encodeur dans le sens horaire lorsqu'il est en mode édition de valeur.

### `cleanup_timer_cb(lv_timer_t *timer)`

Première étape de la destruction en deux phases. Appelle `prepareForDestruction()` sur l'écran et tous
les composants de surcouche, démarre l'animation de chargement LVGL vers l'écran cible, puis arme
`transition_timer_cb` avec `ESP3D_TRANSITION_SCREEN_DELAY_MS`.

### `transition_timer_cb(lv_timer_t *timer)`

Seconde étape de la destruction. Déclenchée une fois l'animation LVGL terminée. Appelle
`createScreen(next_screen_target)` pour instancier l'écran de destination et réinitialise
`transition_in_progress_`.

---

## Cycle de vie et destruction

```mermaid
sequenceDiagram
    participant User
    participant SS as settingsScreen
    participant UIManager
    participant LVGL

    User->>SS: appui sur le bouton Retour (mode sélection)
    SS->>SS: navigateTo(main)
    SS->>SS: prepareForDestruction() - drapeau de garde positionné sur l'écran et les surcouches
    SS->>LVGL: lv_timer_create(cleanup_timer_cb, 1 tick)

    LVGL->>SS: cleanup_timer_cb déclenché
    SS->>LVGL: lv_screen_load_anim(main_screen, ...)
    SS->>LVGL: lv_timer_create(transition_timer_cb, delay)

    LVGL->>SS: transition_timer_cb déclenché
    SS->>UIManager: createScreen(main)

    LVGL->>SS: LV_EVENT_DELETE sur l'ancien objet écran
    SS->>SS: onScreenDestroy() - supprime les surcouches, désenregistre, détruit l'instance
```

The `is_prepared_for_destruction_` flag is a one-way latch. Once set, all section press,
encoder, and button callbacks return early without touching LVGL objects. The `cleanup_executed_`
flag prevents `prepareForDestruction()` from running twice when both an explicit navigation and
the LVGL delete event arrive.

---

## Data Flow: Value-Edit Mode (Backlight Example)

```mermaid
sequenceDiagram
    participant User
    participant SS as settingsScreen
    participant CM as CircularMenuComponent
    participant HW as backlight_set()
    participant NVS as esp3dXsettings

    User->>SS: tap Backlight section (1st tap, enter edit mode)
    SS->>CM: enableEncoderFor(ESP3D_ENCODER_BACKLIGHT)
    SS->>CM: update_section_color(ESP3D_ACCENT_ACTIVE_COLOR)
    SS->>SS: cache and pending set to current level

    User->>SS: rotate encoder CW
    SS->>SS: pending_backlight_level_ += 5
    SS->>HW: backlight_set(pending_)
    SS->>CM: updateSectionRawText("75%")

    User->>SS: tap Backlight section (2nd tap - confirm)
    SS->>CM: enableEncoderFor(ESP3D_MENU_SELECTION)
    SS->>CM: update_section_color(ESP3D_MENU_ICON_COLOR)
    SS->>NVS: writeByte(esp3d_brightness_level, pending_)

    alt User presses Back instead of confirming
        User->>SS: Back button release (HW encoder)
        SS->>HW: backlight_set(cached_backlight_level_)
        SS->>CM: updateSectionRawText("50%")
        SS->>CM: enableEncoderFor(ESP3D_MENU_SELECTION)
    end
```

---

## Flux de confirmation de réinitialisation / redémarrage usine

Les deux actions destructrices utilisent un schéma à deux étapes avec boîte de dialogue afin d'éviter
toute exécution accidentelle :

```mermaid
flowchart TD
    A["L'utilisateur appuie sur Reset Settings\nou Factory Reboot"] --> B["messageBoxScreen::show_confirmation()"]
    B --> C{Choix de l'utilisateur}
    C -- "Annuler" --> D["Retour à settings_screen\naucun changement d'état"]
    C -- "Confirmer" --> E["Exécuter l'action\nreset() ou rebootToFactory()"]
    E --> F["Minuteur de 200 ms\npour laisser la boîte de confirmation se fermer"]
    F --> G["messageBoxScreen::show_information()\nLa carte va redémarrer..."]
    G --> H["Minuteur de 2000 ms\nl'utilisateur lit le message"]
    H --> I["esp_restart()"]
```

`prepareForDestruction` is passed to `show_confirmation` so the settings screen is safely torn
down before the message box renders over it.

---

## Initial Section State (`onScreenCreated`)

After the radial menu is rendered, `onScreenCreated()` applies runtime-known overrides that
cannot be encoded in the static `settings_menu_sections[]` array:

| Section | Initialization |
|---|---|
| `LOCK_UI` | Icon and label set to match `ui_manager.getHideLock()` |
| `SOUND` | Icon and label set to match `esp3d_sound.enabled()` |
| `BACKLIGHT` | Raw text label set to `"N%"` from `backlight_get_current()` |
| `THEME` | Arc color set to `ESP3D_ACCENT_SELECT_COLOR`; label updated to current theme name via `getCurrentThemeName()` |
| `OUTPUT_SELECTION` | Icon and label set to match current `esp3d_output_client` |
| `OUTPUT_CONFIGURATION` | Icon and label set to match current `esp3d_output_client` |
| `SERVER_SCAN` | Hidden (`UIItemType::Hidden`) for all clients except `socket_client` / `websocket_client` |

---

## Overlay Components

Both overlay components are created with `std::nothrow`. If allocation fails, the screen remains
fully functional but without that overlay indicator.

### `ConnectionStatusComponent`

Displays the live connection state (transport + server) as a small icon in the top corner.
Tapping it navigates to `connection_status_screen` with
`return_screen = ESP3DScreenType::settings`. See
[`grbl_module_connection_status.md`](grbl_module_connection_status.md) for the detailed
interface reference; the settings screen uses the same component as other CNC screens.

### `FirmwareStatusComponent`

Displays the live firmware state icon. Tapping it navigates to `firmware_status_screen` and
returns to `settings_screen` on Back.

Both overlays pass `prepareForDestruction` as their `prepare_parent_screen_destruction` hook so
that navigating away from the settings screen via an overlay tap correctly tears down the
settings screen before the overlay's target screen opens.

---

## Static State Variables

| Variable | Type | Purpose |
|---|---|---|
| `settings_screen_obj_instance` | `CircularMenuScreen *` | Sole instance pointer; null between navigations |
| `connection_status_component` | `ConnectionStatusComponent *` | Connection overlay instance |
| `firmware_status_component` | `FirmwareStatusComponent *` | Firmware overlay instance |
| `transition_timer` | `lv_timer_t *` | Second-phase teardown timer handle |
| `cleanup_timer` | `lv_timer_t *` | First-phase teardown timer handle |
| `is_prepared_for_destruction_` | `bool` | One-way latch set by `prepareForDestruction()` |
| `cleanup_executed_` | `bool` | Prevents double execution of cleanup |
| `next_screen_target` | `ESP3DScreenType` | Destination screen stored before transition starts |
| `cached_orientation_` | `int32_t` | Orientation at the moment rotation edit mode was entered |
| `pending_orientation_` | `int32_t` | Working orientation value during rotation edit |
| `cached_backlight_level_` | `int` | Brightness at the moment backlight edit mode was entered |
| `pending_backlight_level_` | `int` | Working brightness value during backlight edit |
| `cached_theme_` | `Theme` | Theme at the moment theme edit mode was entered |

---

## LVGL Object Hierarchy

```mermaid
graph TD
    SCR["lv_screen root\nregistered with UIManager\nLV_EVENT_DELETE triggers onScreenDestroy"]
    CON["container_\nrotatable full-screen child"]
    CIR["CircularMenuComponent\nradial sections and center disk"]
    VBT["VirtualButtonsComponent\n3-button strip at bottom"]
    CSC["ConnectionStatusComponent\ntop-right overlay"]
    FSC["FirmwareStatusComponent\ntop-left overlay"]

    SCR --> CON
    CON --> CIR
    CON --> VBT
    CON --> CSC
    CON --> FSC
```

---

## Carte de navigation

```mermaid
flowchart LR
    MAIN["main_screen"] -->|"section settings"| SS["settings_screen"]
    SS -->|"section Language"| LANG["languages_screen"]
    SS -->|"section Settings Editor"| SLS["settings_list_screen"]
    SS -->|"Output Config serial ou uart_ext"| BR["baudrate_screen"]
    SS -->|"Output Config socket ou websocket"| WS["wifi_scan_screen"]
    SS -->|"Output Config bt_serial ou bt_ble"| BT["scan_bt_screen"]
    SS -->|"section Server Scan"| SRV["server_scan_screen"]
    SS -->|"section Output Selection"| OPS["output_selection_screen"]
    SS -->|"Confirmation Reset ou Factory"| MB["message_box_screen"]
    SS -->|"Bouton Retour"| MAIN
    SS -->|"Appui sur ConnectionStatus"| CSS["connection_status_screen"]
    SS -->|"Appui sur FirmwareStatus"| FS["firmware_status_screen"]
```

---

## Dépendances

| Dépendance | Rôle |
|---|---|
| [`CircularMenuScreen`](screen_base_infrastructure.md) | Classe de base — menu radial, orientation, boutons virtuels, destruction en deux phases |
| [`ConnectionStatusComponent`](grbl_module_connection_status.md) | Surcouche d'état de connexion en direct ; même composant que les écrans jog/statut/sonde |
| `FirmwareStatusComponent` (`cnc/components/firmware_status.h`) | Surcouche d'état du firmware en direct |
| [`messageBoxScreen`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | Boîtes de dialogue de confirmation et d'information pour Reset Settings et Factory Reboot |
| `UIManager` (`esp3d_ui.h`) | Gestion du thème (`getTheme`, `setTheme`, `nextTheme`, `previousTheme`, `getCurrentThemeName`), de l'orientation (`setOrientationFromAngle`, `getOrientationAngle`), état du verrouillage d'affichage |
| `ESP3DSettings` / `esp3dXsettings` | Lecture/écriture NVS de `esp3d_output_client`, `esp3d_brightness_level` |
| `esp3d_sound` | Activation/désactivation du son et interrogation de l'état activé |
| `backlight_set` / `backlight_get_current` | Contrôle matériel du rétroéclairage (nécessite `ESP3D_BRIGHTNESS_CONTROL_FEATURE`) |
| `esp3dCommands.rebootToFactory()` | Basculement de partition OTA pour le redémarrage usine (nécessite `ESP3D_FACTORY_FEATURE`) |
| `ESP3DTranslationService` | Traduction des étiquettes à l'exécution pour le texte des messages de confirmation et d'information |
| LVGL | Tout le rendu, les minuteurs et la distribution des événements |

---

## Documentation associée

- [`screen_base_infrastructure.md`](screen_base_infrastructure.md) — `GenericScreen`, `CircularMenuScreen`, schéma de destruction en deux phases
- [`screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) — carte complète des connexions entre écrans et matrice matérielle
- [`screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) — détail du protocole de transition basé sur les minuteurs
- [`settings_settings_list_screen.md`](settings_settings_list_screen.md) — écran enfant pour les paramètres avancés du boîtier de commande (pas de jog/vitesses d'avance, paramètres réseau, interrogation, etc.)
- [`grbl_module_connection_status.md`](grbl_module_connection_status.md) — référence de l'API `ConnectionStatusComponent`
- [`ui_style_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) — référence des jetons de thème (`ESP3D_ACCENT_ACTIVE_COLOR`, `ESP3D_ACCENT_SELECT_COLOR`, etc.)
- [`theme_palette.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) — définitions des jetons de couleurs sémantiques pour le système de thème
