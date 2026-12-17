---
title: "Écran de liste des paramètres"
---

# Écran de liste des paramètres

## Aperçu

L'**écran de liste des paramètres** (`settings_settings_list_screen`) est un écran d'interface utilisateur à liste défilante qui expose tous les paramètres configurables par l'utilisateur du boîtier de commande. Il constitue le deuxième niveau de la hiérarchie des paramètres, atteint en sélectionnant la section **Éditeur de paramètres** depuis l'écran parent [Écran de paramètres](settings_settings_screen.md).

L'écran est construit au-dessus de [`ListMenuScreen`](ui_components.md) et présente une liste plate et défilante d'entrées de paramètres hétérogènes. Chaque entrée relève de l'un de deux types de comportement :

| Type | Comportement |
|---|---|
| **Navigation** | Appui/OK ouvre un écran secondaire (saisie, scan, confirmation) |
| **Bascule** | Appui/OK inverse une valeur booléenne NVS sur place ; la coche est mise à jour immédiatement |

Tous les éléments, leurs libellés et leur activation/visibilité sont résolus à l'**exécution** à partir du transport actif, des drapeaux de compilation et des valeurs NVS, ce qui rend la liste entièrement adaptative à la variante de firmware actuelle et au mode de connexion.

---

## Architecture

### Position dans la hiérarchie des écrans

```mermaid
graph TD
    MAIN["Écran principal<br/>(main_screen)"]
    SETTINGS["Écran de paramètres<br/>(settings_screen)<br/>CircularMenu"]
    LIST["Écran de liste des paramètres<br/>(settings_list_screen)<br/>← module actuel →"]
    POLLING["Écran de polling"]
    TIMEOUT["Écran Screen Timeout"]
    INPUT["Écran de saisie<br/>(texte / numérique / PIN / liste)"]
    MSG["Écran de boîte de message<br/>(confirmation / info)"]

    MAIN -->|"Section Paramètres"| SETTINGS
    SETTINGS -->|"Section Éditeur de paramètres"| LIST
    LIST -->|"Polling"| POLLING
    LIST -->|"Screen Timeout"| TIMEOUT
    LIST -->|"File Extensions / SSID / Password<br/>Server Address / Port / WS Path<br/>Auth PIN / Passkey / Steps / Feedrates"| INPUT
    LIST -->|"Forget WiFi / Forget BT Host"| MSG
    LIST -->|"Bouton Retour"| SETTINGS

    style LIST fill:#2a4a7a,color:#fff,stroke:#5588cc
```

### Component Relationship Diagram

```mermaid
classDiagram
    class settingsListScreen {
        +create()
        -initializeSettingItems()
        -displaySettingItem()
        -onSettingItemClick()
        -toggleSetting()
        -prepareForDestruction()
        -onScreenDestroy()
        -cleanup_timer_cb()
        -transition_timer_cb()
    }

    class ListMenuScreen {
        +ListMenuScreen(parent, host_screen, title, items, ...)
        +getListMenu() ListMenuComponent
        +prepareForDestruction()
        +isValid() bool
        +getScreen() lv_obj_t
        +rotateContainer(angle)
    }

    class SettingItem {
        +ESP3DLabel label
        +SettingType type
        +ESP3DSettingIndex setting_index
        +on_click() void
        +int8_t axis_index
    }

    class JogSettingAxisData {
        +char axis_letter
        +ESP3DSettingIndex steps_index
        +ESP3DSettingIndex feedrate_index
    }

    class UIManager {
        +registerScreen()
        +unregisterScreen()
        +getComponent()
        +getOrientationAngle()
        +applyLabelStyle()
        +tagListNodeStatusColor()
    }

    class ESP3DSettings {
        +readByte()
        +writeByte()
        +readString()
        +writeString()
        +readUint32()
        +writeUint32()
        +getSettingPtr()
    }

    class ESP3DValues {
        +get_value(axis_names)
    }

    class ESP3DTranslationService {
        +translate(ESP3DLabel)
        +translate(ESP3DLabel, char)
    }

    settingsListScreen --> ListMenuScreen : creates and owns
    settingsListScreen --> SettingItem : holds vector of
    settingsListScreen --> JogSettingAxisData : uses static array
    settingsListScreen --> UIManager : registers screen
    settingsListScreen --> ESP3DSettings : reads/writes NVS
    settingsListScreen --> ESP3DValues : reads axis_names
    settingsListScreen --> ESP3DTranslationService : translates labels
    ListMenuScreen --> UIManager : styled via
```

---

## Structures de données principales

### `SettingItem`

Décrit une ligne unique de la liste des paramètres. Toutes les lignes sont stockées dans un `std::vector<SettingItem>` construit une seule fois lors de la création de l'écran par `initializeSettingItems()`.

```cpp
struct SettingItem {
    ESP3DLabel        label;          // Translated display text key
    SettingType       type;           // Navigation | Toggle
    ESP3DSettingIndex setting_index;  // NVS key (toggles), or unknown_index for navigation
    void (*on_click)();               // Navigation handler; nullptr for pure toggles
    int8_t            axis_index;     // 0-5 for jog rows (X/Y/Z/A/B/C), -1 otherwise
};
```

### Énumération `SettingType`

```cpp
enum class SettingType : uint8_t {
    Navigation = 0,   // Opens another screen
    Toggle     = 1    // Reads/writes a boolean NVS byte in place
};
```

### `JogSettingAxisData`

Un tableau statique de compilation reliant les index d'axe (0–5) à leurs clés de paramètre NVS. Utilisé par `openJogStepsEditor()` et `openJogFeedrateEditor()`.

```cpp
// Static table — one entry per axis
static const JogSettingAxisData jog_axis_configs[] = {
    {'X', esp3d_x_jog_steps, esp3d_x_jog_feedrates},
    {'Y', esp3d_y_jog_steps, esp3d_y_jog_feedrates},
    {'Z', esp3d_z_jog_steps, esp3d_z_jog_feedrates},
    {'A', esp3d_a_jog_steps, esp3d_a_jog_feedrates},
    {'B', esp3d_b_jog_steps, esp3d_b_jog_feedrates},
    {'C', esp3d_c_jog_steps, esp3d_c_jog_feedrates},
};
```

Les lettres d'affichage des axes sont résolues à l'exécution via `ESP3DValuesIndex::axis_names` (pour respecter le renommage UVW par `$376` de grblHAL), avec repli sur la lettre statique lorsque l'observable n'est pas défini ou est vide pour cette position.

---

## Catalogue des éléments de paramètres

Tous les éléments sont construits dans un seul `std::vector` plat par `initializeSettingItems()` et présentés dans l'ordre décrit ci-dessous.

### 1 — Paramètres de navigation (ouvrent un écran secondaire)

```mermaid
graph LR
    subgraph "Toujours affiché"
        POLL[Polling Interval]
    end
    subgraph "Conditionné par la compilation / le transport"
        TO["Screen Timeout<br/>BRIGHTNESS_CONTROL"]
        EXT["File Extensions<br/>hors grblHAL"]
        AUTH["BT PIN / BLE Passkey<br/>BT_SERIAL ou BT_BLE"]
        FBT["Forget BT Host<br/>BT_SERIAL ou BT_BLE"]
        SSID["WiFi SSID<br/>WIFI_FEATURE"]
        PWD["WiFi Password<br/>WIFI_FEATURE"]
        FW["Forget WiFi<br/>WIFI_FEATURE"]
        SA["Server Address<br/>IP_CNC_CLIENT"]
        SP["Server Port<br/>IP_CNC_CLIENT"]
        WS["WS Path<br/>WS_CLIENT_SERVICE"]
        WHEEL["Wheel sensitivity<br/>HARDWARE_ENCODER"]
    end

    POLL --> POLLING_SCR[polling_screen]
    TO   --> TIMEOUT_SCR[screen_timeout_screen]
    EXT  --> INPUT_SCR["input_screen - text"]
    AUTH --> INPUT_SCR
    FBT  --> MSG_SCR["message_box_screen - confirmation"]
    SSID --> INPUT_SCR
    PWD  --> INPUT_SCR
    FW   --> MSG_SCR
    SA   --> INPUT_SCR
    SP   --> INPUT_SCR
    WS   --> INPUT_SCR
    WHEEL --> RANGE_SCR["range_editor_screen - 0..100"]
```

**Wheel sensitivity (a14, `ESP3D_HARDWARE_ENCODER_FEATURE`):** `onWheelSensitivityClick()` opens the [range editor](settings_selection_screens.md) on `esp3d_jog_wheel_sensitivity` (0–100, step 1), returning to `settings_list`. The description under the arc is Off (0), Low (1–33), Medium (34–66) or High (67–100); `on_set` writes the byte to NVS. The jog screen reads it at entry: 0 = classic handwheel jog, 1–100 = feed follows the wheel speed and the next step is used above a speed threshold (see [handwheel_jog.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/handwheel_jog.md)).

### 2 — Toggle Settings (in-place boolean flip)

| Label | NVS Key | Condition |
|---|---|---|
| Macros | `esp3d_macros_enabled` | Always shown |
| Probe | `esp3d_probe_enabled` | Always shown |
| Tool Change | `esp3d_change_tool_enabled` | Hidden on GRBL |
| Bypass Safety Focus | `esp3d_bypass_safety_focus` | Always shown |
| Show All Axes | `esp3d_jog_show_all_axes` | Always shown, above the jog axis rows |
| Commands in position unit | `esp3d_jog_position_unit` | Toggle, always shown, right after Show All Axes |
| MPG Mode | `esp3d_mpg_enabled` | grblHAL only; hidden over Telnet/WebSocket transport |
| Swap RX/TX | `esp3d_swap_rx_tx` / `esp3d_uart_ext_swap_rxtx` | Serial or UART ext transport only |

When a toggle is flipped, `toggleSetting()` immediately:
1. Reads the current NVS byte.
2. Inverts it and writes it back.
3. Applies item-specific side effects (see table below).
4. Calls `refresh_visible_items()` to redraw visible rows (updates ✓/✗ symbol without a full screen reload).

Side effects per toggle:

| Toggle | Side Effect |
|---|---|
| **Macros enabled** | `macroManager::loadFromFile()` |
| **Macros disabled** | `macroManager::clearAllMacros()` + `markClean()` |
| **MPG mode** (grblHAL) | `esp3dGcodeHandler.requestMpgModeReload()`: applied at once by the host task, no restart (since 2026-12-03) |
| **Swap RX/TX** | Calls `serialClient.swap_rx_tx()` or `uartExtClient.swap_rx_tx()` hot |
| **Show All Axes** | Rebuilds the list (`initializeSettingItems()` + `updateItemList()`) in a 0 ms one-shot timer — rows are never deleted inside their own event callback — keeping the view: same first visible row, same selected row (`move_to_index()` on the former last visible row, then on the selection) |

### 3 — Jog Settings (per-axis navigation to input)

Six axes × two parameters = up to 12 jog entries. **Show All Axes** off (default): only the rows of the detected axes are kept (`axis_count`, "3" before connection, clamped to 3..6); on: the 6 axes. Each opens an `input_screen` with a specialised keyboard type:

| Entry | Keyboard Type | NVS Key |
|---|---|---|
| `<Axis>` Steps | `NumericListFloat` | `esp3d_<axis>_jog_steps` |
| `<Axis>` Feedrates | `NumericListInt` | `esp3d_<axis>_jog_feedrates` |

**Unit sections (a14):** for the linear axes (X, Y, Z) the lists hold one section per unit (`mm;…;in;…`). The editor is opened with `unit_sections = true` and a mm/in toggle key on the keyboard; it opens on the section of the current jog unit (`isMachineInInches()`: the report unit when `esp3d_jog_position_unit` is on, otherwise the G20/G21 work unit). The unit labels are `mm` / `in` for steps and `mm/min` / `in/min` for feedrates. The title and labels are copied into local buffers, because `translate()` returns a shared buffer. Rotary axes (A, B, C) are in degrees, with no sections. See [jog_unit_lists.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/jog_unit_lists.md).

```mermaid
graph TD
    subgraph "X axis (idx 0)"
        XS[X Steps] --> I1["input_screen - NumericListFloat"]
        XF[X Feedrates] --> I2["input_screen - NumericListInt"]
    end
    subgraph "Y (idx 1) through C (idx 5)"
        DOT["(same two-entry pattern for each axis)"]
    end
```

---

## Cycle de vie de l'écran

```mermaid
sequenceDiagram
    participant Caller as settings_screen
    participant SLS as settingsListScreen::create()
    participant LMS as ListMenuScreen
    participant UM as UIManager
    participant LVGL as LVGL

    Caller->>SLS: create()
    SLS->>SLS: initializeSettingItems() - construit le vecteur de SettingItem
    SLS->>LMS: new ListMenuScreen(type, title, items, display_cb, click_cb, buttons)
    LMS->>LVGL: lv_obj_create, lv_list_create, etc.
    SLS->>UM: registerScreen(settings_list, screen_obj, prepareForDestruction)
    SLS->>LVGL: lv_obj_add_event_cb(screen, onScreenDestroy, LV_EVENT_DELETE)
    SLS->>LMS: rotateContainer(orientation_angle)
    SLS->>LMS: move_to_index(last_selected_index)

    Note over SLS,LMS: L'écran est actif - l'utilisateur fait défiler et interagit

    Caller->>SLS: Bouton Retour pressé - onBackButtonRelease()
    SLS->>SLS: ESP3D_TRANSITION_START - définit next_screen_target = settings
    SLS->>LVGL: démarre cleanup_timer
    LVGL-->>SLS: cleanup_timer_cb se déclenche - appelle prepareForDestruction()
    LVGL-->>SLS: transition_timer_cb se déclenche - appelle createScreen(settings)
    LVGL-->>SLS: LV_EVENT_DELETE se déclenche - onScreenDestroy()
    SLS->>UM: unregisterScreen(settings_list)
    SLS->>SLS: delete settings_list_screen_obj_instance
```

### Modèle de sécurité de destruction

L'écran utilise une protection à deux drapeaux afin d'empêcher un double nettoyage, quel que soit le chemin (navigation par l'utilisateur ou suppression initiée par LVGL) qui déclenche la destruction :

- `is_prepared_for_destruction_` — défini une seule fois par `prepareForDestruction()` ; les appels suivants sont des no-ops protégés par `ESP3D_PREPARE_DESTRUCTION_GUARD`.
- `cleanup_executed_` — garde d'idempotence supplémentaire à l'intérieur de la macro.

`onScreenDestroy()` (le callback `LV_EVENT_DELETE`) appelle lui-même `prepareForDestruction()` si le chemin de transition normal ne l'a pas déjà fait, ce qui garantit que la destruction initiée par LVGL (par exemple lors d'un changement d'écran parent) est toujours propre.

L'index sélectionné est persisté dans `last_selected_index` (portée fichier) afin que la liste s'ouvre à nouveau sur la même ligne lorsque l'utilisateur revient d'un sous-écran.

---

## Diagrammes de flux de données

### Interaction de basculement d'un réglage

```mermaid
flowchart TD
    USER[L'utilisateur touche la ligne ou appuie sur OK] --> CLICK[onSettingItemClick]
    CLICK -->|SettingType::Toggle| TOGGLE["toggleSetting(index, label)"]
    TOGGLE --> READ[readByte depuis NVS]
    READ --> INVERT[new_value = !current]
    INVERT --> WRITE[writeByte vers NVS]
    WRITE --> SPECIAL{Effet secondaire spécial\nnécessaire ?}
    SPECIAL -->|Macros activées| LOAD[macroManager::loadFromFile]
    SPECIAL -->|Macros désactivées| CLEAR[macroManager::clearAllMacros + markClean]
    SPECIAL -->|Mode MPG sur grblHAL| INFO[requestMpgModeReload - sans redémarrage]
    SPECIAL -->|Échange RX/TX| SWAP["serialClient / uartExtClient .swap_rx_tx()"]
    SPECIAL -->|Aucun| REFRESH[refresh_visible_items]
    LOAD --> REFRESH
    CLEAR --> REFRESH
    INFO --> REFRESH
    SWAP --> REFRESH
```

### Navigation Setting Interaction

```mermaid
flowchart TD
    USER[User taps row or presses OK] --> CLICK[onSettingItemClick]
    CLICK -->|SettingType::Navigation| HANDLER["on_click() - e.g. onWifiSSIDClick()"]
    HANDLER --> SAVE_IDX[save last_selected_index]
    HANDLER --> DEST{Destination type?}
    DEST -->|input_screen| INPUT["inputScreen::create(data)\nor show_text_input / show_pin_input"]
    DEST -->|message_box| MSG["messageBoxScreen::show_confirmation(...)"]
    DEST -->|list screen| TRANS["ESP3D_TRANSITION_START\npolling or screen_timeout screen"]
    INPUT -->|OK callback fires| WRITE_NVS[Save value to NVS]
    WRITE_NVS -->|return_screen = settings_list| RETURN["settingsListScreen::create()\nrestores saved index"]
    MSG -->|Yes callback fires| ACTION[Perform forget / clear action]
    ACTION --> RETURN
    TRANS --> RETURN
```

### Chemin de lecture / écriture NVS

```mermaid
flowchart LR
    SLS[settings_list_screen] -->|readByte / readString / readUint32| SETTINGS["ESP3DSettings\nesp3dXsettings"]
    SLS -->|writeByte / writeString / writeUint32| SETTINGS
    SETTINGS -->|Adossé à| NVS["ESP-IDF NVS\nStockage flash"]
```

---

## Build-Time Conditional Summary

The complete item list is gated by preprocessor flags evaluated at compile time and transport checks evaluated at screen creation time.

| Setting Item | Guard |
|---|---|
| Screen Timeout | `ESP3D_BRIGHTNESS_CONTROL_FEATURE` |
| File Extensions | `!TARGET_IS_GRBLHAL` |
| BT PIN / BLE Passkey | `ESP3D_BT_SERIAL_FEATURE` or `ESP3D_BT_BLE_FEATURE` + active transport match |
| Forget BT Host | `ESP3D_BT_SERIAL_FEATURE` or `ESP3D_BT_BLE_FEATURE` + active transport match |
| WiFi SSID / Password / Forget | `ESP3D_WIFI_FEATURE` |
| Server Address / Port | `ESP3D_IP_CNC_CLIENT_FEATURE` |
| WebSocket Path | `ESP3D_WS_CLIENT_SERVICE_FEATURE` |
| Tool Change toggle | `!TARGET_IS_GRBL` |
| MPG Mode toggle | `TARGET_IS_GRBLHAL` + serial or uart_ext transport (runtime check) |
| Swap RX/TX toggle | serial or `ESP3D_UART_EXT_FEATURE` transport (runtime check) |

---

## Key Functions Reference

### `create()`
Entry point called by `settings_screen` when the user selects the Settings Editor section. Resets all transition guards, calls `initializeSettingItems()`, allocates the `ListMenuScreen` with `std::nothrow`, registers the screen with `UIManager`, attaches the `LV_EVENT_DELETE` cleanup callback, applies rotation, and restores the previously saved selection index. Protected against double-instantiation via an explicit existence check that throws `std::runtime_error`.

### `initializeSettingItems()`
Clears and rebuilds the file-scope `setting_items_` vector in dependency order. All conditional items are evaluated here against compile-time flags and the runtime active transport. The entire body is wrapped in `try/catch(std::exception)` to catch `std::bad_alloc` on a fragmented heap — a partial list is preferable to a board reset.

### `displaySettingItem(container, item, screen_instance, user_data)`
LVGL display callback invoked by `ListMenuComponent` for each visible row during rendering or after `refresh_visible_items()`.

- **Toggle rows**: renders a ✓ (`ESP3D_INDICATOR_SUCCESS_COLOR`) or ✗ (`ESP3D_INDICATOR_ERROR_COLOR`) symbol read live from NVS, followed by the translated label. The colour is tagged with `ui_manager.tagListNodeStatusColor()` so `applyListNodeStyle()` correctly restores it when the row loses selection highlight.
- **Navigation rows**: renders the translated label; for jog entries the `%c` axis-letter placeholder is filled by `getAxisLetter(axis_index)`.

### `onSettingItemClick(item, screen_instance, user_data)`
Unified click handler called by both the OK button release path and a direct list-tap event:
1. Plays the active-item beep.
2. For **Toggle** items: calls `toggleSetting()`.
3. For **Navigation** items: calls `on_click()`.

### `toggleSetting(index, label)`
Reads the byte at `index` from NVS, inverts it, writes it back, applies any item-specific side effects, then calls `refresh_visible_items()` on the active `ListMenuComponent` to redraw only the visible rows without recreating the screen.

### `getAxisLetter(axis_idx)`
Resolves the display letter for a jog axis row. Reads `ESP3DValuesIndex::axis_names` from the observable system; falls back to `jog_axis_configs[axis_idx].axis_letter` when the observable is empty or shorter than `axis_idx`. This makes grblHAL UVW naming transparent across the entire settings UI.

### `openJogStepsEditor(axis_idx)` / `openJogFeedrateEditor(axis_idx)`
Generic helpers used by the six per-axis click callbacks (`onXStepsClick`, …, `onCFeedrateClick`). They save `last_selected_index`, read the current NVS value into a stack buffer, then build and pass an `InputScreenData` struct to `inputScreen::create()`, encoding the axis index as `user_data` (via `reinterpret_cast<intptr_t>`) for the save callback.

### `cleanup_timer_cb` / `transition_timer_cb`
Standard two-stage deferred transition used throughout the CNC UI layer. `cleanup_timer_cb` calls `prepareForDestruction()` to disable input and stop LVGL updates on the outgoing screen; `transition_timer_cb` then calls `createScreen(next_screen_target)`. See [Screen Transitions Architecture](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) for the full pattern.

### `onScreenDestroy(e)`
`LV_EVENT_DELETE` handler attached to the LVGL screen object. Calls `prepareForDestruction()` as a safety net if the normal transition path has not already done so, then calls `ui_manager.unregisterScreen()` and `delete`s the `ListMenuScreen` C++ object.

---

## Network Authentication Sub-Flow

When the active transport is BT Serial or BT BLE, `onNetworkAuthClick()` reads the active transport from `esp3dCommands.getOutputClient()` and dispatches to the appropriate handler:

```mermaid
flowchart TD
    AUTH[onNetworkAuthClick]
    AUTH --> DETECT{Active transport?}
    DETECT -->|BT Serial| BTPIN["handleBTSerialPIN()\nshow_pin_input - 4 digits\nallow_empty = true"]
    DETECT -->|BT BLE| BTBLE["handleBTBLEPasskey()\nshow_pin_input - 6 digits\ndefault 123456"]
    DETECT -->|Serial / other| NOOP[No auth available - log warning only]
    BTPIN -->|On OK| SAVE_PIN["writeString esp3d_btserial_pin\nbtSerialClient.clearBondedDevices()"]
    BTBLE -->|On OK| SAVE_PASS["writeString esp3d_btble_passkey\nbtBleClient.clearBondedDevices()"]
```

`onForgetBTHostClick()` affiche une confirmation `message_box_screen`. Sur **Oui**, le gestionnaire :
1. Appelle `disconnect()` sur le client BT actif.
2. Appelle `clearTargetDevice()` et `clearBondedDevices()`.
3. Écrit une chaîne vide dans la clé NVS PIN/Passkey.

---

## Contraintes de threads LVGL

Cet écran s'exécute entièrement sur le **cœur 1** (la tâche LVGL). Tous les callbacks (`displaySettingItem`, `onSettingItemClick`, `toggleSetting`, `onScreenDestroy`, callbacks de timer) sont invoqués depuis le contexte de la tâche LVGL et ne doivent pas bloquer.

Contraintes principales respectées par ce module :

- Les lectures/écritures NVS dans les callbacks sont synchrones mais brèves — aucune opération gourmande en heap n'intervient dans le chemin d'affichage par frame.
- L'allocation `std::vector` dans `initializeSettingItems()` a lieu une seule fois lors de la création de l'écran, et non à chaque frame de rendu.
- `refresh_visible_items()` ne redessine que les objets LVGL visibles, ce qui évite une reconstruction complète de la liste et minimise la charge GPU.
- Les timers de transition reportent le changement d'écran hors de la pile de callbacks d'événements LVGL à l'aide de `lv_timer_create`, évitant une suppression réentrante.

Pour le modèle de threads LVGL général et les règles de sécurité, voir [CLAUDE.md — LVGL Constraints](https://github.com/luc-github/ESP3D-X/blob/main/CLAUDE.md).

---

## Modules liés

| Module | Relation |
|---|---|
| [settings_settings_screen](settings_settings_screen.md) | Écran parent ; y navigue via la section circulaire du menu "Settings Editor" |
| [ui_components — ListMenuScreen](ui_components.md) | Classe de base fournissant l'interface de liste défilante et la barre de boutons virtuels |
| [modal_dialog_screens — input_screen](modal_dialog_screens.md) | Utilisé pour toutes les boîtes de dialogue de saisie texte / numérique / PIN / liste lancées depuis cet écran |
| [modal_dialog_screens — message_box_screen](modal_dialog_screens.md) | Utilisé pour les boîtes de dialogue de confirmation Forget WiFi et Forget BT Host |
| [settings_selection_screens — polling_screen](settings_selection_screens.md) | Sous-écran pour la sélection de l'intervalle de polling |
| [settings_selection_screens — screen_timeout_screen](settings_selection_screens.md) | Sous-écran pour la sélection du délai d'extinction du rétroéclairage |
| [macro_system](macro_system.md) | `macroManager::loadFromFile()` et `clearAllMacros()` appelés lors du basculement de Macros |
| [esp3d_core — ESP3DSettings](esp3d_core.md) | Backend de lecture/écriture NVS pour tous les réglages persistés |
| [values — ESP3DValues](values.md) | Observable `axis_names` lu par `getAxisLetter()` pour la résolution dynamique de la lettre d'axe |
| [translations](translations.md) | `esp3dTranslationService.translate()` pour toutes les étiquettes affichées et les titres de jog formatés |
| [screens_architecture](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | Cycle de vie général des écrans, motifs de transition sûrs et modèle de timers à deux étapes |


## Documents de conception (dépôt)

- [settings_list_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/settings_list_screen.md)
- [settings_list_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/settings_list_screen.md)
