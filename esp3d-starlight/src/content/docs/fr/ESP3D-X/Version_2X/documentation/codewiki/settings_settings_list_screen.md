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

### Diagramme de relations entre composants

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

**Sensibilité de la molette (a14, `ESP3D_HARDWARE_ENCODER_FEATURE`) :** `onWheelSensitivityClick()` ouvre l'[éditeur de plage](settings_selection_screens.md) sur `esp3d_jog_wheel_sensitivity` (0–100, pas de 1), puis revient à `settings_list`. La description sous l'arc indique Désactivé (0), Faible (1–33), Moyen (34–66) ou Élevé (67–100) ; `on_set` écrit l'octet dans la NVS. L'écran de jog la lit à l'entrée : 0 = jog classique à la manivelle, 1–100 = l'avance suit la vitesse de la molette et le pas suivant est utilisé au-dessus d'un seuil de vitesse (voir [handwheel_jog.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/handwheel_jog.md)).

### 2 — Réglages à bascule (bascule booléenne sur place)

| Libellé | Clé NVS | Condition |
|---|---|---|
| Macros | `esp3d_macros_enabled` | Toujours affiché |
| Sonde | `esp3d_probe_enabled` | Toujours affiché |
| Changement d'outil | `esp3d_change_tool_enabled` | Masqué sur GRBL |
| Ignorer le focus sécurité | `esp3d_bypass_safety_focus` | Toujours affiché |
| Afficher tous les axes | `esp3d_jog_show_all_axes` | Toujours affiché, au-dessus des lignes d'axes de jog |
| Commandes en unité de position | `esp3d_jog_position_unit` | Bascule, toujours affiché, juste après Afficher tous les axes |
| Mode MPG | `esp3d_mpg_enabled` | grblHAL uniquement ; masqué sur le transport Telnet/WebSocket |
| Inverser RX/TX | `esp3d_swap_rx_tx` / `esp3d_uart_ext_swap_rxtx` | Transport série ou UART ext uniquement |

Lorsqu'une bascule est actionnée, `toggleSetting()` agit immédiatement :
1. Lit l'octet NVS actuel.
2. L'inverse et le réécrit.
3. Applique les effets secondaires propres à l'élément (voir le tableau ci-dessous).
4. Appelle `refresh_visible_items()` pour redessiner les lignes visibles (met à jour le symbole ✓/✗ sans rechargement complet de l'écran).

Effets secondaires par bascule :

| Bascule | Effet secondaire |
|---|---|
| **Macros activées** | `macroManager::loadFromFile()` |
| **Macros désactivées** | `macroManager::clearAllMacros()` + `markClean()` |
| **Mode MPG** (grblHAL) | `esp3dGcodeHandler.requestMpgModeReload()` : appliqué immédiatement par la tâche hôte, sans redémarrage (depuis le 2026-12-03) |
| **Inversion RX/TX** | Appelle à chaud `serialClient.swap_rx_tx()` ou `uartExtClient.swap_rx_tx()` |
| **Afficher tous les axes** | Reconstruit la liste (`initializeSettingItems()` + `updateItemList()`) dans un timer one-shot de 0 ms — les lignes ne sont jamais supprimées dans leur propre callback d'événement — en conservant la vue : même première ligne visible, même ligne sélectionnée (`move_to_index()` sur l'ancienne dernière ligne visible, puis sur la sélection) |

### 3 — Réglages du jog (navigation par axe vers la saisie)

Six axes × deux paramètres = jusqu'à 12 entrées de jog. **Show All Axes** désactivé (par défaut) : seules les lignes des axes détectés sont conservées (`axis_count`, « 3 » avant connexion, borné à 3..6) ; activé : les 6 axes. Chacune ouvre un `input_screen` avec un type de clavier spécialisé :

| Entrée | Type de clavier | Clé NVS |
|---|---|---|
| `<Axis>` Steps | `NumericListFloat` | `esp3d_<axis>_jog_steps` |
| `<Axis>` Feedrates | `NumericListInt` | `esp3d_<axis>_jog_feedrates` |

**Sections d'unités (a14) :** pour les axes linéaires (X, Y, Z), les listes contiennent une section par unité (`mm;…;in;…`). L'éditeur est ouvert avec `unit_sections = true` et une touche de bascule mm/in sur le clavier ; il s'ouvre sur la section de l'unité de jog courante (`isMachineInInches()` : l'unité de rapport lorsque `esp3d_jog_position_unit` est activé, sinon l'unité de travail G20/G21). Les libellés d'unités sont `mm` / `in` pour les pas et `mm/min` / `in/min` pour les avances. Le titre et les libellés sont copiées dans des tampons locaux, car `translate()` renvoie un tampon partagé. Les axes rotatifs (A, B, C) sont en degrés, sans sections. Voir [jog_unit_lists.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/jog_unit_lists.md).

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

### Interaction des réglages de navigation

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

## Résumé des conditions de compilation

La liste complète des éléments est conditionnée par des drapeaux de préprocesseur évalués à la compilation et par des vérifications de transport évaluées à la création de l'écran.

| Élément de réglage | Garde |
|---|---|
| Délai d'écran | `ESP3D_BRIGHTNESS_CONTROL_FEATURE` |
| Extensions de fichiers | `!TARGET_IS_GRBLHAL` |
| PIN BT / code de passage BLE | `ESP3D_BT_SERIAL_FEATURE` ou `ESP3D_BT_BLE_FEATURE` + correspondance de transport active |
| Oublier l'hôte BT | `ESP3D_BT_SERIAL_FEATURE` ou `ESP3D_BT_BLE_FEATURE` + correspondance de transport active |
| WiFi SSID / Mot de passe / Oublier | `ESP3D_WIFI_FEATURE` |
| Adresse du serveur / Port | `ESP3D_IP_CNC_CLIENT_FEATURE` |
| WebSocket Path | `ESP3D_WS_CLIENT_SERVICE_FEATURE` |
| Option Tool Change | `!TARGET_IS_GRBL` |
| Option Mode MPG | `TARGET_IS_GRBLHAL` + transport série ou uart_ext (vérification à l'exécution) |
| Option Swap RX/TX | transport série ou `ESP3D_UART_EXT_FEATURE` (vérification à l'exécution) |

---

## Référence des fonctions clés

### `create()`
Point d'entrée appelé par `settings_screen` lorsque l'utilisateur sélectionne la section Settings Editor. Réinitialise toutes les gardes de transition, appelle `initializeSettingItems()`, alloue le `ListMenuScreen` avec `std::nothrow`, enregistre l'écran auprès de `UIManager`, attache le callback de nettoyage `LV_EVENT_DELETE`, applique la rotation et restaure l'index de sélection précédemment enregistré. Protégé contre la double instanciation par une vérification d'existence explicite qui lève une `std::runtime_error`.

### `initializeSettingItems()`
Vide et reconstruit le vecteur `setting_items_` de portée fichier dans l'ordre des dépendances. Tous les éléments conditionnels sont évalués ici par rapport aux drapeaux de compilation et au transport actif à l'exécution. Tout le corps est enveloppé dans `try/catch(std::exception)` pour capturer `std::bad_alloc` sur un tas fragmenté — une liste partielle est préférable à un redémarrage de la carte.

### `displaySettingItem(container, item, screen_instance, user_data)`
Callback d'affichage LVGL appelé par `ListMenuComponent` pour chaque ligne visible lors du rendu ou après `refresh_visible_items()`.

- **Lignes à bascule** : affiche un symbole ✓ (`ESP3D_INDICATOR_SUCCESS_COLOR`) ou ✗ (`ESP3D_INDICATOR_ERROR_COLOR`) lu en direct depuis la NVS, suivi de l'étiquette traduite. La couleur est marquée avec `ui_manager.tagListNodeStatusColor()` afin que `applyListNodeStyle()` la restaure correctement lorsque la ligne perd son surlignage de sélection.
- **Lignes de navigation** : affiche l'étiquette traduite ; pour les entrées de jog, l'espace réservé `%c` de la lettre de l'axe est rempli par `getAxisLetter(axis_index)`.

### `onSettingItemClick(item, screen_instance, user_data)`
Gestionnaire de clic unifié appelé à la fois par le chemin de relâchement du bouton OK et par un événement de touche directe sur la liste :
1. Joue le bip de l'élément actif.
2. Pour les éléments **Toggle** : appelle `toggleSetting()`.
3. Pour les éléments **Navigation** : appelle `on_click()`.

### `toggleSetting(index, label)`
Lit l'octet situé à `index` dans la NVS, l'inverse, le réécrit, applique les effets secondaires propres à l'élément, puis appelle `refresh_visible_items()` sur le `ListMenuComponent` actif pour redessiner uniquement les lignes visibles sans recréer l'écran.

### `getAxisLetter(axis_idx)`
Résout la lettre affichée pour une ligne d'axe de déplacement. Lit `ESP3DValuesIndex::axis_names` dans le système observable ; revient à `jog_axis_configs[axis_idx].axis_letter` lorsque l'observable est vide ou plus court que `axis_idx`. Cela rend la dénomination UVW de grblHAL transparente dans toute l'interface de réglages.

### `openJogStepsEditor(axis_idx)` / `openJogFeedrateEditor(axis_idx)`
Aides génériques utilisées par les six callbacks de clic par axe (`onXStepsClick`, …, `onCFeedrateClick`). Ils enregistrent `last_selected_index`, lisent la valeur NVS actuelle dans un tampon de pile, puis construisent et transmettent une structure `InputScreenData` à `inputScreen::create()`, en encodant l'index de l'axe comme `user_data` (via `reinterpret_cast<intptr_t>`) pour le callback de sauvegarde.

### `cleanup_timer_cb` / `transition_timer_cb`
Transition différée à deux étapes standard utilisée dans toute la couche UI CNC. `cleanup_timer_cb` appelle `prepareForDestruction()` pour désactiver les entrées et arrêter les mises à jour LVGL sur l'écran sortant ; `transition_timer_cb` appelle ensuite `createScreen(next_screen_target)`. Voir [Screen Transitions Architecture](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) pour le modèle complet.

### `onScreenDestroy(e)`
Gestionnaire `LV_EVENT_DELETE` attaché à l'objet écran LVGL. Appelle `prepareForDestruction()` comme filet de sécurité si le chemin de transition normal ne l'a pas déjà fait, puis appelle `ui_manager.unregisterScreen()` et exécute un `delete` sur l'objet C++ `ListMenuScreen`.

---

## Sous-flux d'authentification réseau

Lorsque le transport actif est BT Serial ou BT BLE, `onNetworkAuthClick()` lit le transport actif depuis `esp3dCommands.getOutputClient()` et transmet au gestionnaire approprié :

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
