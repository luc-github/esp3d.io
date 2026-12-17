---
title: "Écrans de navigation"
---

# Écrans de navigation

> **Module:** `cnc_shared > navigation_screens`
> **Fichiers:** `main/display/cnc/screens/main_screen.cpp`, `main/display/cnc/screens/information_screen.cpp`

---

## Vue d'ensemble

Le module `navigation_screens` contient les deux écrans qui forment la couche de navigation de premier niveau de l'interface du boîtier de commande CNC.

- **Écran principal** — hub radial ; premier écran après l'écran de démarrage. Fournit l'accès à tous les écrans fonctionnels au moyen d'un menu circulaire. Héberge les composants de superposition d'état de connexion et d'état du firmware. Possède le bouton de verrouillage destiné à l'utilisateur et réagit en temps réel aux changements de connexion CNC.
- **Écran d'informations** — panneau d'informations système en lecture seule ; accessible depuis la section 1 de l'écran principal. Affiche huit lignes étiquetées de données statiques ou résolues à l'exécution.

Les deux écrans suivent le protocole de transition sécurisé et reposent sur l'infrastructure de base des écrans. Aucun des deux écrans n'effectue de modification de l'interface à l'intérieur d'un rappel d'événement LVGL.

---

## Position dans l'arborescence des écrans

```
Splash
  └── Main  ←── this module
        ├── Settings
        ├── Information  ←── this module
        ├── Status
        ├── Jog
        ├── Files
        ├── Macros        (optional, NVS flag)
        ├── Probe         (optional, NVS flag)
        └── Change Tool   (optional, NVS flag; disabled for GRBL targets)
```

---

## Écran principal

### Fichiers

| Fichier | Espace de noms |
|---|---|
| `main/display/cnc/screens/main_screen.h` | `mainScreen` |
| `main/display/cnc/screens/main_screen.cpp` | `mainScreen` |

### API publique

```cpp
namespace mainScreen {
    void create();
}
```

`create()` est le seul point d'entrée public. Il est appelé par `createScreen(ESP3DScreenType::main)` depuis le système de transitions.

---

### Classe de base

`CircularMenuScreen` — ajoute un sélecteur de section radial (`CircularMenuComponent`) à la base `GenericScreen`. Voir [ui_core.md](ui_core.md) pour l'infrastructure de base des écrans.

---

### Sections du menu circulaire

L'écran principal définit 8 sections dans un tableau `circular_menu_section_conf_t` fixe. L'index de section correspond directement à l'`ESP3DScreenType` dans `onMenuSectionRelease` :

| Index | Icône | Libellé | Écran cible | Sensible au verrouillage | Activé |
|:---:|---|---|---|:---:|---|
| 0 | `settings_m` | `ESP3DLabel::settings` | `settings` | Non | Toujours |
| 1 | `information_m` | `ESP3DLabel::information` | `information` | Non | Toujours |
| 2 | `positions_m` | `ESP3DLabel::status` | `status` | Non | Toujours |
| 3 | `jog_m` | `ESP3DLabel::jog` | `jog` | **Oui** | Toujours |
| 4 | `files_m` | `ESP3DLabel::files` | `files` | **Oui** | Toujours |
| 5 | `macros_m` | `ESP3DLabel::macros` | `macros` | **Oui** | NVS `esp3d_macros_enabled` |
| 6 | `probe_m` | `ESP3DLabel::probe` | `probe` | **Oui** | NVS `esp3d_probe_enabled` |
| 7 | `changetool_m` | `ESP3DLabel::change_tool` | `change_tool` | **Oui** | NVS `esp3d_change_tool_enabled` ; **toujours `false`** pour `TARGET_IS_GRBL` |

Les sections 0 à 2 sont accessibles quel que soit l'état de verrouillage. Les sections 3 à 7 sont désactivées lorsque l'interface est verrouillée. Les sections 5 à 7 peuvent aussi être retirées à l'exécution par des réglages NVS.

Lors de l'affichage initial du menu, `activateFirstAllowedSection()` sélectionne la première section à la fois activée et autorisée par l'état de verrouillage actuel.

---

### Boutons virtuels

| Index du bouton | Rôle | Icône | Condition |
|:---:|---|---|---|
| 0 (bouton 1) | OK — confirme la section en surbrillance | `ok_b` | Toujours visible |
| 1 (bouton 2) | Vide (aucune action) | — | Toujours vide |
| 2 (bouton 3) | Basculer verrouillage / déverrouillage | `lock_b` / `unlock_b` | Affiché uniquement lorsque la connexion est établie et que `getHideLock()` est faux |

**Comportement du bouton OK :** `onOKButtonPress` appelle `simulate_click()` sur la section actuelle si l'action est autorisée ; `onOKButtonRelease` appelle `releaseSection()` pour terminer le geste de tapotement.

**Comportement du bouton de verrouillage :** `onLockButtonPress` bascule immédiatement `userSetLockState()`, met à jour l'icône du bouton, relance `activateFirstAllowedSection()` et joue `ESP3D_LOCK_BEEP` ou `ESP3D_UNLOCK_BEEP` (a14 : le déverrouillage possède son propre événement sonore, il utilisait le bip de sélection). L'état de verrouillage est persisté via `UIManager`.

---

### Système de verrouillage sensible à la connexion

L'écran principal gère deux couches de verrouillage indépendantes via `UIManager` :

| Couche | Persistée | Définie par | Effacée par |
|---|:---:|---|---|
| **Verrou utilisateur** (`userSetLockState`) | Oui (NVS) | Appui sur le bouton de verrouillage | Appui sur le bouton de verrouillage |
| **Verrou système** (`systemSetLockState`) | Non | Événement de déconnexion | Événement de connexion |

`getLockState()` renvoie `true` si l'une des couches est active.

**Au moment de `create()` :**
1. `locked_at_startup_` capture l'état actuel du verrou utilisateur depuis NVS.
2. Si la connexion CNC est déjà `"C"` (connecté), le verrou système est effacé immédiatement et le verrou utilisateur est restauré à partir de `locked_at_startup_`.
3. Si la connexion n'est pas établie, le verrou système est mis à `true` et le bouton de verrouillage est masqué.

**Lors d'un changement d'état de connexion** (`onConnectionStatusUpdate`) :

```
status == "C"  →  systemSetLockState(false)
               →  userSetLockState(locked_at_startup_)
               →  show lock button
               →  update button icon to current user lock state

status != "C"  →  hide lock button
               →  systemSetLockState(true)
```

`ESP3D_NO_CONNECTION_LOCK_FEATURE` (drapeau de compilation de développement) : force `is_connected = true` afin que le bouton de verrouillage soit toujours affiché et puisse être testé sans lien CNC actif. Le verrou système reste pour sa part relâché.

---

### Abonnement à la valeur `server_status`

`onScreenCreated()` s'abonne à `ESP3DValuesIndex::server_status` via `esp3dXValues.subscribe()`. Le rappel `onConnectionStatusUpdate` se déclenche à chaque changement d'état :

| Valeur | Signification |
|---|---|
| `"C"` | Connecté à la CNC |
| `"T"` | Tentative (connexion en cours) |
| `"U"` | Inconnu |
| `"?"` | Déconnecté / connexion perdue |

L'abonnement est supprimé dans `prepareForDestruction()` via `esp3dXValues.unsubscribe()` avant l'invalidation de tout objet LVGL. Voir [values.md](values.md) pour la description complète du système d'abonnement `ESP3DValues`.

---

### Composants de superposition

Deux composants de superposition sont créés à l'intérieur de `main_screen_obj_instance->getContainer()` :

| Composant | Classe | Mode de défaillance |
|---|---|---|
| `ConnectionStatusComponent` | `components/connection_status.h` | Dégradé : l'écran reste utilisable, la superposition est omise |
| `FirmwareStatusComponent` | `components/firmware_status.h` | Dégradé : l'écran reste utilisable, la superposition est omise |

Les deux composants reçoivent `prepareForDestruction` comme rappel afin de pouvoir amorcer une transition d'écran vers `ESP3DScreenType::main` depuis leurs propres gestionnaires d'événements, sans détenir de pointeur brut vers l'espace de noms de l'écran. Voir [ui_components.md](ui_components.md).

Ordre de destruction dans `onScreenDestroy` :
1. `connection_status_component` supprimé en premier.
2. `firmware_status_component` supprimé en second.
3. Écran désenregistré de `UIManager`.
4. `main_screen_obj_instance` supprimé en dernier.

---

### ActivityMonitoring

`ActivityMonitoring::setup()` est appelé dans `create()`, et non dans l'écran de démarrage. C'est volontaire : la surveillance d'activité ne doit pas démarrer avant que l'écran principal ne soit prêt, car ses rappels d'inactivité peuvent déclencher des transitions d'écran. Voir [activity_monitoring.md](activity_monitoring.md).

---

### Variables d'état au niveau du module

```cpp
lv_timer_t *transition_timer;                    // created by cleanup_timer_cb
static lv_timer_t *cleanup_timer;                // created by ESP3D_TRANSITION_START
static bool is_prepared_for_destruction_;
static bool cleanup_executed_;
static ESP3DScreenType next_screen_target;
ConnectionStatusComponent *connection_status_component;
FirmwareStatusComponent   *firmware_status_component;
CircularMenuScreen        *main_screen_obj_instance;
static bool locked_at_startup_;                  // user lock state captured at create()
```

---

### Cycle de vie

```
mainScreen::create()
    │
    ├── ActivityMonitoring::setup()
    ├── ESP3D_TRANSITION_RESET(...)          reset transition state
    ├── locked_at_startup_ = userGetLockState()
    ├── [optional] systemSetLockState(true)  if not connected at creation
    ├── new (nothrow) CircularMenuScreen(...)  LVGL screen + menu
    ├── showMenu()
    ├── new (nothrow) ConnectionStatusComponent(...)  overlay (degraded on failure)
    ├── new (nothrow) FirmwareStatusComponent(...)    overlay (degraded on failure)
    ├── ui_manager.registerScreen(main, ...)
    ├── lv_obj_add_event_cb(..., LV_EVENT_DELETE, onScreenDestroy)
    └── onScreenCreated()
            ├── esp3dXValues.subscribe(server_status, onConnectionStatusUpdate)
            ├── sync lock state with current server_status
            ├── configure lock button visibility
            └── activateFirstAllowedSection()

--- user selects a menu section ---

onMenuSectionRelease(section_id, duration_ms)
    └── ESP3D_TRANSITION_START(cleanup_timer, ..., cleanup_timer_cb)

cleanup_timer_cb()  [0 ms — runs outside LVGL event context]
    └── ESP3D_CLEANUP_TIMER_BODY(...)
            ├── prepareForDestruction()
            │       ├── esp3dXValues.unsubscribe(server_status, ...)
            │       ├── connection_status_component->prepareForDestruction()
            │       ├── firmware_status_component->prepareForDestruction()
            │       └── screen->prepareForDestruction()
            └── lv_timer_create(transition_timer_cb, ESP3D_TRANSITION_SCREEN_DELAY_MS)

transition_timer_cb()  [ESP3D_TRANSITION_SCREEN_DELAY_MS later]
    └── createScreen(next_screen_target)

--- LVGL destroys the old screen object ---

onScreenDestroy(LV_EVENT_DELETE)
    ├── [emergency] prepareForDestruction() if not already called
    ├── delete connection_status_component
    ├── delete firmware_status_component
    ├── ui_manager.unregisterScreen(main)
    └── delete main_screen_obj_instance
```

---

### Sécurité d'allocation

`CircularMenuScreen`, `ConnectionStatusComponent` et `FirmwareStatusComponent` sont tous alloués avec `new (std::nothrow)` à l'intérieur d'un `try/catch`. Un `std::bad_alloc` non attrapé dans le contexte de la tâche LVGL appellerait `std::terminate` et redémarrerait la carte.

- Échec de `CircularMenuScreen` → `create()` s'arrête plus tôt ; aucun écran n'est affiché.
- Échec de l'un des composants de superposition → l'écran continue en mode dégradé ; aucune exception n'est levée.
- Échec de `ui_manager.registerScreen` → `std::runtime_error` levée (fatal ; l'écran ne peut pas fonctionner sans enregistrement auprès de UIManager).

---

## Écran d'informations

### Fichiers

| Fichier | Espace de noms |
|---|---|
| `main/display/cnc/screens/information_screen.h` | `informationScreen` |
| `main/display/cnc/screens/information_screen.cpp` | `informationScreen` |

### API publique

```cpp
namespace informationScreen {
    void create();
}
```

---

### Classe de base

`GenericScreen` — classe de base fournissant l'écran LVGL, le conteneur plein écran et les boutons virtuels. Aucun composant de menu rotatif. Voir [ui_core.md](ui_core.md).

---

### Boutons virtuels

| Index du bouton | Rôle | Icône |
|:---:|---|---|
| 0 (bouton 1) | Vide | — |
| 1 (bouton 2) | Vide | — |
| 2 (bouton 3) | Retour → revient à `main` | `back_b` |

`onBackButtonPress` joue `ESP3D_BACK_BEEP`. `onBackButtonRelease` appelle `ESP3D_TRANSITION_START` avec pour cible `ESP3DScreenType::main` (définie par la constante `RETURN_SCREEN`).

---

### Lignes de contenu

L'écran affiche 8 libellés alignés à gauche et empilés verticalement avec :

```cpp
const int line_height = ESP3D_MENU_LINE_HEIGHT - 1;
```

La réduction de 1 px empêche la dernière ligne (nombre d'axes) d'être coupée par le bord inférieur du conteneur.

**Placement des lignes (a14) :** chaque libellé est placé par `placeInfoLine()` : largeur totale du conteneur (résolue au moment de la mise en page, elle suit donc la rotation du conteneur), l'ancien décalage gauche (`ESP3D_BUTTON_VERTICAL_OFFSET`) comme marge interne gauche et droite, une hauteur maximale d'une ligne et `LV_LABEL_LONG_DOT`, afin qu'un texte long se termine par `...` au lieu de déborder de l'écran (le mode long exige une hauteur bornée, sinon le libellé passe à la ligne).

| Ligne | Clé de libellé | Source de données | Valeur de repli |
|:---:|---|---|---|
| 0 | `version` | `ESP3D_X_VERSION` (constante de compilation) | — |
| 1 | `target_firmware` | `ESP3DValuesIndex::fw_version` → `target_fw_info` | `ESP3D_TARGET_NAME` |
| 2 | `unit` | `ESP3DValuesIndex::current_unit` (`"1"` = pouces, sinon mm) | — |
| 3 | `communications` | `esp3dCommands.getOutputClient()` (switch + gardes de compilation) | `"???"` |
| 4 | `board_name` | `ESP3DValuesIndex::board_name` → `target_fw_info` | `ESP3D_TARGET_NAME` |
| 5 | `ui_language` | `esp3dTranslationService.translate(ESP3DLabel::language)` | — |
| 6 | `lock_state` | `ui_manager.getLockState()` | — |
| 7 | `axis_count` | `ESP3DValuesIndex::axis_count` | — |

**Le firmware cible (ligne 1) et le nom de la carte (ligne 4)** utilisent le même repli en deux étapes : valeur principale → `target_fw_info` → `ESP3D_TARGET_NAME`. Le repli est déclenché lorsque la valeur est vide ou `"?"` (pas encore reçue du contrôleur CNC).

Tout le texte des libellés est résolu au moment de `create()`. L'écran est statique — les valeurs ne sont pas actualisées tant qu'il est affiché. Quitter l'écran puis y revenir affichera des valeurs à jour.

---

### Correspondance des modes de communication

La ligne 3 est construite à partir de `esp3dCommands.getOutputClient()` avec des gardes de compilation :

| `ESP3DClientType` | Chaîne affichée | Garde |
|---|---|---|
| `serial` | `ESP3DLabel::serial` | toujours |
| `uart_ext` | `ESP3DLabel::external_module` | `#if ESP3D_UART_EXT_FEATURE` |
| `bt_serial` | `ESP3DLabel::bluetooth` | toujours |
| `bt_ble` | `ESP3DLabel::bluetooth_ble` | toujours |
| `socket_client` | `ESP3DLabel::socket_tcp` | `#if ESP3D_SOCKET_CLIENT_FEATURE` |
| `websocket_client` | `ESP3DLabel::wifi_websocket` | `#if ESP3D_WS_CLIENT_SERVICE_FEATURE` |
| défaut | `"???"` | — |

Voir [esp3d_commands.md](esp3d_commands.md) pour l'implémentation de `getOutputClient()`.

---

### Cycle de vie

```
informationScreen::create()
    │
    ├── ESP3D_TRANSITION_RESET(...)
    ├── new (nothrow) GenericScreen(...)
    ├── showContainerFrame(true)
    ├── [create 8 lv_label objects with line_height stride]
    ├── ui_manager.registerScreen(information, ...)
    ├── lv_obj_add_event_cb(..., LV_EVENT_DELETE, onScreenDestroy)
    └── rotateContainer(ui_manager.getOrientationAngle())

--- back button release ---

onBackButtonRelease()
    └── ESP3D_TRANSITION_START(cleanup_timer, ..., RETURN_SCREEN=main)

cleanup_timer_cb()  [0 ms]
    └── prepareForDestruction()
            └── screen->prepareForDestruction()
        lv_timer_create(transition_timer_cb, ESP3D_TRANSITION_SCREEN_DELAY_MS)

transition_timer_cb()
    └── createScreen(ESP3DScreenType::main)

onScreenDestroy(LV_EVENT_DELETE)
    ├── [emergency] prepareForDestruction() if not already called
    ├── ui_manager.unregisterScreen(information)
    └── delete information_screen_obj_instance
```

`rotateContainer()` est appelé après la création de tous les objets LVGL, afin que la transformation d'orientation s'applique en une seule fois au conteneur entièrement construit.

---

### Sécurité d'allocation

L'instance `GenericScreen` utilise `new (std::nothrow)` avec un test explicite de nullité/de validité. En cas d'échec, `create()` supprime l'objet partiellement construit et retourne tôt (sans lever d'exception). L'écran n'est simplement pas affiché. Un échec de `registerScreen` lève une `std::runtime_error`.

---

## Pattern de transition partagé

Les deux écrans implémentent le même protocole à deux minuteurs :

```
button release  (runs inside LVGL event dispatch — nothing can be invalidated here)
    └── ESP3D_TRANSITION_START  →  creates cleanup_timer (0 ms)

cleanup_timer_cb  (next LVGL scheduler cycle — safe to invalidate objects)
    ├── prepareForDestruction()
    └── creates transition_timer (ESP3D_TRANSITION_SCREEN_DELAY_MS)

transition_timer_cb
    └── createScreen(next_screen_target)

LV_EVENT_DELETE  (LVGL tears down the old screen object)
    └── deallocate objects + unregister from UIManager
```

Le minuteur de nettoyage de 0 ms est obligatoire car `prepareForDestruction()` invalide des objets LVGL que le périphérique d'entrée (`indev`) peut encore référencer pendant le tick en cours. Reporter l'exécution au cycle LVGL suivant garantit que le gestionnaire d'événements a bien rendu la main avant que des objets ne soient touchés.

Macro clés :

| Macro | Rôle |
|---|---|
| `ESP3D_TRANSITION_RESET` | Initialise à zéro tout l'état de transition dans `create()` |
| `ESP3D_TRANSITION_START` | Empêche un double démarrage ; crée `cleanup_timer` |
| `ESP3D_CLEANUP_TIMER_BODY` | Corps du minuteur de 0 ms ; appelle `prepareForDestruction()`, puis crée `transition_timer` |
| `ESP3D_TRANSITION_TIMER_BODY` | Corps du minuteur de délai ; appelle `createScreen()` |
| `ESP3D_PREPARE_DESTRUCTION_GUARD` | Garde d'idempotence au début de `prepareForDestruction()` |

---

## Documentation associée

- [ui_core.md](ui_core.md) — classes de base `GenericScreen` et `CircularMenuScreen`
- [ui_components.md](ui_components.md) — `ConnectionStatusComponent` et `FirmwareStatusComponent`
- [system_lifecycle_screens.md](system_lifecycle_screens.md) — écran de démarrage et séquence d'amorçage
- [settings_selection_screens.md](settings_selection_screens.md) — écran de paramètres (section 0 du menu principal)
- [values.md](values.md) — système d'abonnement `ESP3DValues`, index `server_status`
- [translations.md](translations.md) — clés `ESP3DLabel` et service de traduction
- [activity_monitoring.md](activity_monitoring.md) — `ActivityMonitoring::setup()` appelé ici
- [esp3d_commands.md](esp3d_commands.md) — `getOutputClient()` utilisé sur l'écran d'informations


## Documents de conception (dépôt)

- [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)
