---
title: "Écrans de sélection des paramètres"
---

# Écrans de sélection des paramètres

## Aperçu

Le module **Écrans de sélection des paramètres** est une collection de cinq écrans de sélection en liste à usage unique qui permettent à l'utilisateur de choisir une valeur dans un ensemble d'options prédéfini et de l'enregistrer dans la NVS (Non-Volatile Storage). Chaque écran est construit au-dessus de [`ListMenuScreen`](UI_Framework_and_Screens.md) et suit un schéma de cycle de vie strictement uniforme, ce qui les rend cohérents, sûrs en matière de mémoire et sûrs à détruire depuis des callbacks d'événements LVGL.

Les cinq écrans sont :

| Écran | Espace de noms | Paramètre modifié |
|---|---|---|
| Vitesse de transmission | `baudrateScreen` | `esp3d_baud_rate` |
| Intervalle d'interrogation | `pollingScreen` | `esp3d_polling_interval` (via le gestionnaire GCode) |
| Minuterie d'écran | `screenTimeoutScreen` | `esp3d_screen_timeout` |
| Client de sortie | `outputSelectionScreen` | `esp3d_output_client` / `esp3d_radio_mode` |
| Langue | `languagesScreen` | pack de traduction actif |

---

## Architecture

### Position dans la hiérarchie de l'interface

Les écrans de sélection des paramètres sont des nœuds feuilles atteints depuis le flux de navigation des paramètres :

```
main_screen
  └── settings_screen (circular menu)
        ├── baudrate_screen          ← this module
        ├── output_selection_screen  ← this module
        ├── languages_screen         ← this module
        └── settings_list_screen
              ├── polling_screen              ← this module
              └── screen_timeout_screen (*)   ← this module
                  (* requires ESP3D_BRIGHTNESS_CONTROL_FEATURE)
```

Aucun écran de ce module n'ouvre de sous-écran supplémentaire, sauf `output_selection_screen`, qui peut ouvrir une boîte de dialogue de confirmation `message_box_screen` avant de redémarrer.

### Dépendances des composants

| Dépendance | Utilisée par |
|---|---|
| `ListMenuScreen` | les cinq écrans (classe de base) |
| `UIManager` (`esp3d_ui.h`) | les cinq écrans |
| `ESP3DSettings` | baudrate, polling, screen\_timeout, output\_selection |
| `ESP3DTranslationService` | les cinq écrans (libellés et liste des langues) |
| `esp3d_resources` (icônes) | les cinq écrans (`back_b`, `ok_b`, `refresh_b`) |
| `message_box_screen` | output\_selection (confirmation de redémarrage) |
| `ActivityMonitoring` | screen\_timeout (mise à jour en direct du délai d'inactivité) |
| `ESP3DGCodeHandlerService` | polling (mise à jour en direct de l'intervalle) |
| `ESP3DSerialClient` / `ESP3DUartExtClient` | baudrate (changement de vitesse en direct) |
| `ESP3DNetwork` | output\_selection (bascule du mode radio) |

---

## Cycle de vie commun des écrans

Les cinq écrans implémentent la même machine à états imposée par des macros partagées
(`ESP3D_TRANSITION_START`, `ESP3D_TRANSITION_RESET`, `ESP3D_CLEANUP_TIMER_BODY`,
`ESP3D_PREPARE_DESTRUCTION_GUARD`, `ESP3D_TRANSITION_TIMER_BODY`).

```
create()
  ├── reset transition state  (ESP3D_TRANSITION_RESET)
  ├── build item list
  ├── new ListMenuScreen(...)  [std::nothrow + try/catch]
  ├── ui_manager.registerScreen(type, screen, prepareForDestruction)
  ├── lv_obj_add_event_cb(..., LV_EVENT_DELETE, onScreenDestroy)
  └── move_to_index(initial_selection)

─── user presses Back ───────────────────────────────────────────
  └── onBackButtonRelease()
        └── ESP3D_TRANSITION_START → cleanup_timer_cb scheduled

cleanup_timer_cb()
  ├── prepareForDestruction()
  │     └── screen->prepareForDestruction()   [idempotent guard]
  └── schedule transition_timer_cb(delay)

transition_timer_cb()
  └── createScreen(next_screen_target)   [dispatches to target]

─── LVGL deletes screen object ──────────────────────────────────
  └── onScreenDestroy()
        ├── prepareForDestruction()  (if not already called)
        ├── ui_manager.unregisterScreen(...)
        └── delete instance_ptr; ptr = nullptr
```

### Fonctions clés du cycle de vie

| Fonction | Rôle |
|---|---|
| `create()` | Construit la liste d'éléments, crée le `ListMenuScreen`, s'enregistre auprès de `UIManager` (avec son `prepareForDestruction`, de sorte qu'une superposition globale telle que l'alerte critique peut détruire l'écran, voir [ui_core.md](ui_core.md)), attache le callback `LV_EVENT_DELETE` |
| `onScreenDestroy()` | Callback de suppression LVGL : déclenche `prepareForDestruction()` si ce n'est pas déjà fait, puis désenregistre et libère le `ListMenuScreen` |
| `prepareForDestruction()` | Idempotente (via `ESP3D_PREPARE_DESTRUCTION_GUARD`) : appelle `screen->prepareForDestruction()` pour annuler les minuteurs et callbacks LVGL en attente |
| `cleanup_timer_cb()` | Déclenché après le relâchement du bouton ; appelle `prepareForDestruction()`, puis planifie `transition_timer_cb` |
| `transition_timer_cb()` | Déclenché après `ESP3D_TRANSITION_SCREEN_DELAY_MS` ; appelle `createScreen(next_screen_target)` |

### Disposition commune des boutons

| Position | Affectation par défaut | `languages_screen` |
|---|---|---|
| Bouton 1 (gauche) | OK | Définir / Sélectionner |
| Bouton 2 (milieu) | *(vide)* | Actualiser |
| Bouton 3 (droite) | Retour | Retour |

### Sécurité mémoire

Tous les appels `new` utilisent `std::nothrow` à l'intérieur d'un bloc `try/catch`. Un `std::bad_alloc` non attrapé dans un callback LVGL appellerait `std::terminate` et réinitialiserait l'ESP32. En cas d'échec, la fonction journalise l'erreur et revient, en laissant l'écran précédent intact.

Les vecteurs de liste d'éléments enveloppent également leur construction dans un `try/catch` : si l'allocation échoue en cours de route, `create()` détecte la liste vide ou partielle et revient plus tôt sans créer un écran cassé.

### Modèle d'affichage des éléments de liste

Le callback `display*Item()` de chaque écran suit la même disposition :

1. `lv_obj_clean(container)` — nettoyage avant le redessin.
2. Si l'élément est la valeur active actuelle : créer un libellé `LV_SYMBOL_OK` en `LV_ALIGN_LEFT_MID` avec `ESP3D_INDICATOR_SUCCESS_COLOR`.
3. Créer le libellé de texte à l'offset `ESP3D_LIST_START_TEXT` avec une gestion de débordement `LV_LABEL_LONG_DOT`.
4. Désactiver les barres de défilement sur le libellé comme sur le conteneur.

---

## Référence des écrans

### `baudrate_screen`

**Fichier:** `main/display/screens/baudrate_screen.cpp`

**Objectif:** permet à l'utilisateur de choisir une vitesse de transmission série dans `SupportedBaudList`. Le changement est appliqué immédiatement au pilote UART sans redémarrage.

#### Structure des éléments

```cpp
struct BaudrateItem {
    uint32_t baudrate;   // e.g. 115200
    std::string display; // e.g. "115200 bps"
};
```

#### Flux de données lors de la sélection

```
onBaudrateItemClick(item)
  ├── esp3dXsettings.writeUint32(esp3d_baud_rate, value)
  └── serialClient.change_baud_rate(value)        [or uartExtClient if active]
        └── on success → refresh_visible_items()  [update checkmark]
```

#### Notes de comportement

- La liste d'éléments est construite à partir des constantes de compilation propres à la carte `SupportedBaudList[]` / `SupportedBaudListSize`.
- Chaque entrée est libellée `"<value> bps"` à l'aide de la traduction `ESP3DLabel::bps`.
- Lorsque `ESP3D_UART_EXT_FEATURE` est activé, le changement de vitesse en direct est acheminé vers `uartExtClient.change_baud_rate()` s'il s'agit du client de sortie actif.
- **Navigation:** Retour → `ESP3DScreenType::settings`

---

### `polling_screen`

**Fichier:** `main/display/screens/polling_screen.cpp`

**Objectif:** permet à l'utilisateur de choisir l'intervalle d'interrogation des rapports d'état du CNC dans `SupportedPollingList`. Le changement est appliqué en direct via le service du gestionnaire GCode.

#### Structure des éléments

```cpp
struct PollingItem {
    uint32_t interval;   // milliseconds; 0 = disabled
    std::string display; // e.g. "200 ms", "1 sec", "None"
};
```

#### Flux de données lors de la sélection

```
onPollingItemClick(item)
  └── esp3dGcodeHandler.updateReportingInterval(interval_ms)
        ├── saves to NVS (esp3d_polling_interval)
        ├── updates live reporting timer
        └── on success → refresh_visible_items()  [update checkmark]
```

#### Notes de comportement

- Format d'affichage : `0` → `"None"`, `< 1000 ms` → `"X ms"`, `≥ 1000 ms` → `"X sec"`.
- **Contrainte grblHAL:** les valeurs `> 1000 ms` sont écartées de la liste car l'intervalle d'auto-rapport `$481` de grblHAL est plafonné à 1000 ms.
- L'appel à `updateReportingInterval()` gère en une seule fois la persistance dans la NVS et la mise à jour en direct du minuteur.
- **Navigation:** Retour → `ESP3DScreenType::settings_list`

---

### `screen_timeout_screen`

**Fichier:** `main/display/screens/screen_timeout_screen.cpp`

**Garde de compilation:** `ESP3D_BRIGHTNESS_CONTROL_FEATURE`

**Objectif:** permet à l'utilisateur de choisir un délai d'extinction automatique de l'écran dans `SupportedTimeoutList`. Le changement est enregistré dans la NVS et appliqué immédiatement à l'abonné de la surveillance d'activité.

#### Structure des éléments

```cpp
struct TimeoutItem {
    uint32_t timeout_seconds; // 0 = disabled
    std::string display;      // e.g. "30 sec", "5 min", "1 hour", "None"
};
```

#### Flux de données lors de la sélection

```
onTimeoutItemClick(item)
  ├── esp3dXsettings.writeUint32(esp3d_screen_timeout, seconds)
  └── ActivityMonitoring::g_screenSubscriber.setTimeout(seconds * 1000)
        └── on success → refresh_visible_items()  [update checkmark]
```

#### Notes de comportement

- Format d'affichage : `0` → `"None"`, `< 60 s` → `"X sec"`, `< 3600 s` → `"X min"`, `≥ 3600 s` → `"X hour"`.
- La valeur du délai est convertie en millisecondes avant d'être transmise à `ActivitySubscriber::setTimeout()`.
- Cet écran est absent de la compilation lorsque `ESP3D_BRIGHTNESS_CONTROL_FEATURE` n'est pas défini. Le `settings_list_screen` omet également de façon conditionnelle son entrée de menu sous la même garde.
- **Navigation:** Retour → `ESP3DScreenType::settings_list`

---

### `output_selection_screen`

**Fichier:** `main/display/screens/output_selection_screen.cpp`

**Garde de compilation:** `(ESP3D_BT_SERIAL_FEATURE || ESP3D_BT_BLE_FEATURE) || ESP3D_WIFI_FEATURE || ESP3D_UART_EXT_FEATURE`

**Objectif:** permet à l'utilisateur de sélectionner le client de sortie de communication du CNC. Depuis a14, **tout** changement est enregistré dans la NVS et appliqué par un redémarrage de la carte, sur toutes les compilations.

#### Clients disponibles (selon le drapeau de fonctionnalité)

| Type de client | Drapeau de fonctionnalité | Libellé affiché |
|---|---|---|
| `serial` | toujours inclus | `ESP3DLabel::serial` |
| `bt_serial` | `ESP3D_BT_SERIAL_FEATURE` | `ESP3DLabel::bluetooth` |
| `bt_ble` | `ESP3D_BT_BLE_FEATURE` | `ESP3DLabel::bluetooth_ble` |
| `socket_client` | `ESP3D_SOCKET_CLIENT_FEATURE` | `ESP3DLabel::wifi` |
| `websocket_client` | `ESP3D_WS_CLIENT_SERVICE_FEATURE` | `ESP3DLabel::wifi_websocket` |
| `uart_ext` | `ESP3D_UART_EXT_FEATURE` | `ESP3DLabel::external_module` |

#### Indicateurs de ligne

Le client en cours d'exécution (`esp3dCommands.getOutputClient()`) et celui enregistré (`esp3d_output_client` dans la NVS) peuvent différer jusqu'au prochain démarrage, chaque ligne affiche donc l'un des trois états suivants :

| Indicateur | Signification |
|---|---|
| `LV_SYMBOL_OK` (couleur de succès) | En cours d'exécution et enregistré : actif et persistant |
| `->` (couleur de succès) | En cours d'exécution, mais un autre client est enregistré pour le prochain démarrage |
| `LV_SYMBOL_WARNING` (couleur d'avertissement) | Enregistré pour le prochain démarrage, pas encore en cours d'exécution |

Avant a14, le client enregistré affichait immédiatement une coche, ce qui suggérait que la bascule avait déjà eu lieu (signalement de terrain du 2026-10-14).

#### Flux de décision lors de la sélection

```
onOutputItemClick(item)
  ├── [item == running client?]      → beep, return
  ├── [item == client saved in NVS?] → beep, showRestartConfirmation(), return
  ├── writeByte(esp3d_output_client, new_client)
  ├── writeByte(esp3d_radio_mode, derived_radio_mode)
  ├── refresh the visible rows
  └── showRestartConfirmation()
        ├── [confirmed] → show_information("Board will restart...")
        │                  → esp_restart() after 2 s
        └── [cancelled] → stay; the row shows the warning icon
```

Cliquer sur une ligne déjà enregistrée pour le prochain démarrage propose à nouveau le redémarrage, afin que l'utilisateur puisse encore le déclencher après l'avoir annulé.

#### Champs NVS écrits

| Champ | Type | Notes |
|---|---|---|
| `esp3d_output_client` | `uint8_t` | Le `ESP3DClientType` sélectionné |
| `esp3d_radio_mode` | `uint8_t` | Dérivé du type de client : `off`, `wifi_sta`, `bluetooth_serial`, `bluetooth_ble` |

#### Notes de comportement

- `esp3d_output_client` et `esp3d_radio_mode` sont tous deux écrits de manière atomique afin de rester cohérents entre les redémarrages.
- Tout changement nécessite un redémarrage. L'ancienne bascule en direct entre série et WiFi a été supprimée : `setOutputClient()` changeait l'acheminement immédiatement tandis que `setModeAsync()` mettait plusieurs secondes à se connecter, et les octets en vol sur l'ancien canal étaient coupés en plein milieu d'une ligne de G-code (signalement de terrain du 2026-10-14). BT et UART Ext nécessitaient toujours un redémarrage (pile radio, sélection du client au démarrage). L'ancienne branche d'application en direct est toujours présente dans le code source mais inaccessible (`constexpr bool needs_restart = true`).
- `esp3d_radio_mode` est dérivé du client : `bluetooth_serial` / `bluetooth_ble` pour BT, `wifi_sta` pour les clients socket et WebSocket, `off` sinon. Dans les compilations de débogage qui journalisent sur le réseau (`ESP3D_LOG_BACKEND` 3 = telnet ou 4 = WebSocket), le mode radio actuel est conservé pour série / UART Ext, afin que les journaux restent accessibles.
- Le pointeur de fonction `prepareForDestruction` est transmis à `message_box_screen` afin que l'écran actuel soit correctement détruit avant l'apparition de la boîte de dialogue.
- **Navigation:** Retour → `ESP3DScreenType::settings`

### `languages_screen`

**Fichiers :** `main/display/screens/languages_screen.cpp`, `main/display/screens/languages_screen.h`

**Objectif :** Permet à l'utilisateur de sélectionner une langue d'interface parmi les packs de langue stockés dans la partition `ui_resources`. Le changement est appliqué immédiatement — aucun redémarrage n'est nécessaire. La barre de titre elle-même est mise à jour pour refléter la nouvelle locale.

#### Structure `LanguageInfo` (de `languages_screen.h`)

```cpp
struct LanguageInfo {
    std::string code;    // e.g. "fr-fr", "default"
    std::string display; // e.g. "Français", "English"

    LanguageInfo(const std::string& c, const std::string& d) : code(c), display(d) {}
};
```

#### Flux de données

```
create()
  └── build_language_list()
        ├── esp3dTranslationService.getLanguagesList()
        └── populate scanned_languages_ from values[] + labels[]
  └── ListMenuScreen(...)
  └── onScreenCreated() → select_current_language()

─── user taps item or Set button ────────────────────────────────
onLanguageItemClick(item)
  └── ui_manager.setLanguage(code)
        ├── on success → update_title_text(translate(select_language))
        └── refresh_visible_items()   [update checkmark]

─── user presses Refresh button ─────────────────────────────────
onRefreshButtonRelease()
  └── refresh_language_list()
        ├── build_language_list()          [re-read partition slots]
        ├── updateItemList(...)
        └── select_current_language()      [scroll to active entry]
```

#### Notes de comportement

- Les données de langue proviennent de `esp3dTranslationService`, qui lit les emplacements de langue disponibles directement dans la partition `ui_resources` — aucune analyse du système de fichiers n'est nécessaire et l'opération est instantanée.
- `select_current_language()` fait défiler la liste jusqu'à l'entrée dont le `code` correspond à `esp3dTranslationService.getLanguageCode()`, avec repli sur `"default"` si aucune n'est définie.
- Après un changement de langue, `update_title_text()` est appelé avec le libellé `select_language` retraduit afin que le titre de l'écran reflète immédiatement la nouvelle langue.
- Le bouton Refresh relit la partition au cas où un pack de langue aurait été ajouté via une mise à jour par carte SD sans redémarrage.
- **Navigation :** Retour → `ESP3DScreenType::settings`

---

### `range_editor_screen`

**Fichiers :** `main/display/screens/range_editor_screen.cpp`, `main/display/screens/range_editor_screen.h` (nouveau dans a14)

**Objectif :** Éditeur générique pour une valeur entière bornée (par exemple 0–100). Un arc affiche la valeur dans sa plage, avec le titre au-dessus et, au centre, une description facultative de la valeur actuelle ainsi que la valeur elle-même. Ce n'est pas un `ListMenuScreen`.

#### Commandes

| Entrée | Action |
|---|---|
| Rotation de l'encodeur | Valeur − / + un `step` par cran |
| Boutons 0 / 2 (gauche / droite) | `-` / `+`, ou `Set` / `Back` |
| Bouton 1 (central) | Bascule les boutons 0 / 2 entre les deux modes (s'ouvre en mode `-` / `+`) |
| Toucher | L'arc peut être déplacé |

#### `RangeEditorScreenData`

| Champ | Rôle |
|---|---|
| `title`, `unit` | Affiché au-dessus de l'arc / ajouté à la valeur (par exemple `%`). Le titre est copié dans `rangeEditorScreen::shared_title`, car `translate()` renvoie un tampon partagé |
| `min_value`, `max_value`, `step`, `value` | Plage, variation par cran ou par appui, valeur initiale (bornée) |
| `describe(value, user_data)` | Texte facultatif pour la valeur actuelle |
| `on_change(value, user_data)` | Aperçu en direct facultatif à chaque changement (par exemple la luminosité) |
| `on_set(value, user_data)` | Appelé sur Set avec la valeur finale : enregistrez-la ici |
| `on_back(initial_value, user_data)` | Facultatif, appelé sur Back (par exemple annuler un aperçu) |
| `return_screen` | Écran ouvert après Set ou Back |
| `prepare_current_screen_destruction` | Nettoyage de l'appelant, exécuté dans un timer de 0 ms avant la création de l'éditeur |

#### Cycle de vie

Même schéma que `inputScreen` / `messageBoxScreen` ([screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md), Pattern 3) : l'appelant appelle `rangeEditorScreen::create(data)` directement depuis son gestionnaire de clic (pas de `ESP3D_TRANSITION_START`). Le nettoyage de l'appelant s'exécute dans un timer de 0 ms, puis l'éditeur est créé dans un timer différé. Set et Back reviennent à `return_screen` avec le flux standard `ESP3D_TRANSITION_START`. L'arc utilise `applyRangeArcStyle()` ([ui_core.md](ui_core.md)).

Appelant actuel : `settings_list_screen` → `onWheelSensitivityClick()` (`ESP3D_HARDWARE_ENCODER_FEATURE`), qui modifie `esp3d_jog_wheel_sensitivity` (0 = jog classique, 1–100 = proportionnel, voir [handwheel_jog.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/handwheel_jog.md)).

---

## Référence des appelants

Le tableau ci-dessous résume depuis quel écran chaque écran est ouvert et quelle fonction déclenche la transition.

| Écran | Ouvert depuis | Fonction de déclenchement |
|---|---|---|
| `baudrate_screen` | `settings_screen` | Callback de l'entrée de menu du débit |
| `output_selection_screen` | `settings_screen` | Callback de l'entrée de menu du client de sortie |
| `languages_screen` | `settings_screen` | Callback de l'entrée de menu de la langue |
| `polling_screen` | `settings_list_screen` | `onPollingClick()` |
| `screen_timeout_screen` | `settings_list_screen` | `onScreenTimeoutClick()` |
| `range_editor_screen` | `settings_list_screen` | `onWheelSensitivityClick()` (appel direct à `create()`, voir ci-dessus) |

Tous les appelants des écrans de liste utilisent la macro `ESP3D_TRANSITION_START`, qui enregistre la position de défilement actuelle (`last_selected_index`), prépare l'écran appelant pour sa destruction et planifie la création de l'écran cible via `transition_timer_cb`.

---

## Documentation associée

- **[UI_Framework_&_Screens](UI_Framework_and_Screens.md)** — `ListMenuScreen`, `UIManager`, macros du cycle de vie des écrans, classe de base `GenericScreen`
- **[Core_Platform_&_Infrastructure](Core_Platform_and_Infrastructure.md)** — `ESP3DSettings` (lecture/écriture NVS), `ESP3DTranslationService`
- **[Communication_Transports](Communication_Transports.md)** — `ESP3DSerialClient` (`change_baud_rate`), `ESP3DSocketClient`, `ESP3DBTSerialClient`
- **[Network_&_Web_Services](Network_and_Web_Services.md)** — `ESP3DNetwork` (`setModeAsync`)
- **[CNC_Firmware_Integration](CNC_Firmware_Integration.md)** — `ESP3DGCodeHandlerService` (`updateReportingInterval`)
- **[screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)** — Référence complète de l'architecture des écrans
- **[screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md)** — Délais de transition et détails sur les macros
- **[ui_style_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md)** — Jetons de style et utilisation de `applyLabelStyle` / `applyListNodeStyle`
- **[theme_palette.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md)** — `ESP3D_INDICATOR_SUCCESS_COLOR` et les jetons de couleur associés
- **[development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md)** — Partition `ui_resources` : format binaire des packs de langue et processus de mise à jour par carte SD
