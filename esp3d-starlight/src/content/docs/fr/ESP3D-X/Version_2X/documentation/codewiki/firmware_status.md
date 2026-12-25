---
title: "Module firmware_status"
---

# Module firmware_status

## Introduction

Le module `firmware_status` est un module d'interface spécifique au CNC qui expose à l'opérateur l'état en direct du firmware CNC connecté. Il se compose de deux éléments complémentaires :

| Élément | Fichiers | Rôle |
|---|---|---|
| **FirmwareStatusComponent** | `main/display/cnc/components/firmware_status.h` | Icône compacte et toujours visible, intégrée dans d'autres écrans. Un clic dessus ouvre la vue en plein écran. |
| **FirmwareStatusScreen** | `main/display/cnc/screens/firmware_status_screen.h/.cpp` | Vue en plein écran avec un en-tête dynamique, un historique de messages défilant et des boutons de commande contextuels. |

Les deux éléments sont de purs consommateurs. Tout l'état du CNC provient du bus observable `esp3dXValues` (voir [values](values.md)) et les données sous-jacentes sont fournies par le service GCode handler spécifique à la cible (voir [CNC Firmware Integration](CNC_Firmware_Integration.md)).

---

## Aperçu de l'architecture

```mermaid
graph TD
    subgraph Data_Providers["Fournisseurs de données (autres modules)"]
        GH["esp3dGcodeHandler\n(analyseur du firmware CNC)"]
        SH["esp3d_system_message_history\n(journal système du boîtier de commande)"]
        XV["esp3dXValues\n(bus observable)"]
    end

    subgraph firmware_status_module["Module firmware_status"]
        FSC["FirmwareStatusComponent\n(widget d'icône intégrée)"]
        FSS["FirmwareStatusScreen\n(vue en plein écran)"]
    end

    subgraph Host_Screens["Écrans hôtes"]
        JS["Écran Jog"]
        SS["Écran d'état"]
        OS["Autres écrans CNC"]
    end

    GH -->|"firmware_status\nmessage_history"| XV
    SH -->|"local_message_history"| XV

    XV -->|"subscribe(firmware_status)"| FSC
    XV -->|"subscribe(connection_status)"| FSC
    XV -->|"subscribe(firmware_status\nmessage_history\nlocal_message_history)"| FSS

    FSC -->|"intégrée dans"| JS
    FSC -->|"intégrée dans"| SS
    FSC -->|"intégrée dans"| OS

    FSC -->|"clic → ouvrir"| FSS

    GH -->|"getMessageHistory()"| FSS
    SH -->|"get_history()"| FSS
```

---

## Component 1: FirmwareStatusComponent

### Purpose

`FirmwareStatusComponent` est un widget LVGL réutilisable que les écrans hôtes intègrent pour offrir aux opérateurs un aperçu permanent et instantané de l'état du firmware CNC. Il s'agit d'une icône cliquable : un appui dessus lance la transition vers `FirmwareStatusScreen`.

### Configuration

```cpp
// firmware_status.h
struct FirmwareStatusConfig {
    lv_align_t align = LV_ALIGN_TOP_LEFT;
    int32_t x_offset = 0;
    int32_t y_offset = 0;
    ESP3DScreenType return_screen = ESP3DScreenType::main;
    void (*prepare_parent_screen_destruction)(void) = nullptr;
};
```

| Champ | Description |
|---|---|
| `align` | Point d'ancrage d'alignement LVGL dans le conteneur parent |
| `x_offset` / `y_offset` | Décalages de position par rapport au point d'ancrage |
| `return_screen` | Écran vers lequel revenir lorsque l'opérateur ferme `FirmwareStatusScreen` |
| `prepare_parent_screen_destruction` | Callback optionnel invoqué avant la destruction de l'écran hôte lors de la transition de navigation |

### Structure visuelle

```
┌─────────────────────────┐
│  [Status Icon]          │  ← lv_img (icon changes with firmware state)
│  [Press Circle]         │  ← feedback circle on tap
└─────────────────────────┘
```

Les images d'icônes correspondent aux valeurs `ESP3DFirmwareState` (définies dans `main/display/cnc/esp3d_firmware_states.h`) :

| État | Variable d'icône | Signification |
|---|---|---|
| `Unknown` | `status_s` | Non connecté / état inconnu |
| `idle` | `idle_s` | Machine à l'arrêt, prête |
| `run` | `run_s` | Exécution d'un travail |
| `alarm` | `alarm_s` | Condition d'alarme |
| `check` | `check_s` | Mode vérification (à vide) |
| `door` | `door_s` | Interverrouillage de porte ouvert |
| `hold` | `hold_s` | Feed hold actif |
| `home` | `home_s` | Cycle de retour à l'origine |
| `sleep` | `sleep_s` | Mode veille |
| `jog` | `jog_s` | Jogging |
| `tool` | `tools_s` | Changement d'outil |
| `error` | `error_s` | État d'erreur |

### Abonnements aux valeurs

| Index | Handler | Effet |
|---|---|---|
| `ESP3DValuesIndex::firmware_status` | `static_on_status_update` | Redessine l'icône pour correspondre au nouvel état du firmware |
| `ESP3DValuesIndex::server_status` | `static_on_connection_update` | Affiche ou masque le composant selon la disponibilité de la connexion |

**Débordement de l'entrée (a14) :** tant que `gcodeHostService.inputOverflowLatched()` vaut true, l'icône affiche `error` quel que soit l'état du CNC, jusqu'à ce que l'utilisateur appuie sur Restart dans `FirmwareStatusScreen` (ce qui appelle `gcodeHostService.resetAll()`). Le dernier état reçu est conservé dans `current_state_`.

**Rafraîchissement du thème (a14) :** `updateThemeColor()` réapplique la couleur de la bordure du cercle de pression (`ESP3D_ACCENT_SELECT_COLOR`) et redessine l'icône à partir de `current_state_`. L'écran des paramètres l'appelle lors d'un aperçu de thème en direct et lorsqu'un thème est appliqué.

**Construction (a14) :** le constructeur ne lève plus d'exception (les appelants utilisent `new (std::nothrow)` et vérifient `isValid()` ; une exception atteindrait `std::terminate`). En cas d'échec, il revient plus tôt après avoir annulé ce qu'il avait déjà fait (abonnements aux valeurs, enregistrement du composant), et le destructeur omet alors `prepareForDestruction()`.

### Flux de navigation

```mermaid
sequenceDiagram
    participant Operator
    participant FSC as FirmwareStatusComponent
    participant Timer as open_status_screen_cb (minuteur LVGL)
    participant FSScreen as FirmwareStatusScreen

    Operator->>FSC: Appui sur l'icône
    FSC->>FSC: on_click_event()
    FSC->>Timer: lv_timer_create (one-shot)
    Timer->>FSScreen: firmwareStatusScreen::create(config)
    FSScreen-->>Operator: Vue en plein écran affichée
```

L'indirection par timer garde le callback d'événement LVGL court et non bloquant (contrainte LVGL : aucun traitement lourd dans les callbacks d'événement ; aucune destruction d'écran depuis un événement). Une fois le timer créé, le composant appelle `ui_manager.beginScreenTransition()` : le signal global de transition indique au code situé hors du flux de l'écran (l'alerte critique) qu'une transition est en attente (voir [ui_core.md](ui_core.md)).

### Utilitaires de positionnement statique

```cpp
static int32_t    get_x_position(bool get_orientation = true);
static int32_t    get_y_position(bool get_orientation = true);
static lv_align_t get_alignment(bool get_orientation = true);
```

Ces utilitaires permettent aux écrans hôtes de placer le composant de manière cohérente dans toutes les orientations d'affichage, sans dupliquer les calculs de mise en page.

---

## Composant 2 : FirmwareStatusScreen

### Objectif

`FirmwareStatusScreen` est la vue détaillée en plein écran. Elle fournit :
- Un **en-tête d'état** dont la couleur de fond reflète l'urgence de l'état du firmware.
- Une **liste de messages défilante** qui peut afficher soit les messages distants du firmware CNC (`MSG:ERR`, `MSG:INFO`), soit les messages système locaux propres au boîtier de commande.
- Des **boutons d'action contextuels** dont les icônes et le comportement s'adaptent à l'état actuel du firmware.
- Un **défilement par encodeur** pour la liste de messages (encodeur matériel ou mode de défilement par boutons virtuels).

### Configuration

```cpp
// firmware_status_screen.h
struct FirmwareStatusScreenConfig {
    ESP3DScreenType return_screen = ESP3DScreenType::main;
};
```

`return_screen` est l'écran recréé lorsque l'opérateur appuie sur Back. Il n'y a pas de callback `prepare_parent_screen_destruction` car l'écran parent est toujours recréé via `createScreen()`, et non restauré depuis un état enregistré.

### Mise en page de l'écran

```
┌──────────────────────────────────────────────┐
│ [Icon]  [STATUS TEXT]           title_section │  ← color-coded by state
├──────────────────────────────────────────────┤
│     [RemoteName / LocalName  ⟳]              │  ← source_toggle_bar (clickable)
├──────────────────────────────────────────────┤
│                                              │
│  MSG: Latest message (newest first)          │  ← message_list
│  MSG: Older message                          │    (scrollable, flex-column)
│  MSG: Oldest visible                         │
│  ...                                         │
│                                              │
├──────────────────────────────────────────────┤
│  [Action]     [Secondary]       [Back]       │  ← VirtualButtonsComponent
└──────────────────────────────────────────────┘
```

### État → correspondance visuelle

| État du firmware | Jeton de couleur de l'en-tête | Bouton principal | GCode envoyé | Bouton secondaire | GCode envoyé |
|---|---|---|---|---|---|
| `ALARM` | `ESP3D_ACCENT_ALERT_COLOR` | `alarm_off_b` | `$X` (déverrouillage) | `soft_reset_b` | `0x18` (soft reset) |
| `HOLD` | `ESP3D_ACCENT_ACTION_COLOR` | `play_b` | `~` (reprise) | `status_query_b` | `?` (requête d'état) |
| `RUN` | `ESP3D_ACCENT_SELECT_COLOR` | `hold_feed_b` | `!` (feed hold) | `status_query_b` | `?` (requête d'état) |
| `JOG` | `ESP3D_ACCENT_SELECT_COLOR` | `stop_jog_b` | `0x85` (annulation du jog) | `status_query_b` | `?` (requête d'état) |
| `IDLE` | `ESP3D_ACCENT_ACTIVE_COLOR` | `soft_reset_b` | `0x18` (soft reset) | `status_query_b` | `?` (requête d'état) |
| `ERROR` | `ESP3D_ACCENT_ALERT_COLOR` | `soft_reset_b` | `0x18` (soft reset) | `status_query_b` | `?` (requête d'état) |
| Autres | `ESP3D_ACCENT_SELECT_COLOR` | `soft_reset_b` | `0x18` (soft reset) | `status_query_b` | `?` (requête d'état) |

Le bouton Back (bouton 2) navigue toujours vers `return_screen`. Aucun des boutons contextuels ne ferme l'écran — l'opérateur peut émettre plusieurs commandes sans quitter la vue.

**Soft reset (a14) :** avant d'envoyer `0x18`, l'action de soft reset appelle `gcodeHostService.resetAll()`. Le contrôleur vide son tampon lors d'un reset, donc la ligne en cours ne serait jamais acquittée et l'hôte attendrait indéfiniment ; `resetAll()` vide les files de l'hôte et efface aussi le verrou de débordement d'entrée. Une requête d'état `?` suit le reset.

**Débordement de l'entrée (a14) :** tant que `gcodeHostService.inputOverflowLatched()` vaut true, l'en-tête affiche `ERROR` (et les boutons ERROR, avec Restart) par-dessus l'état du CNC, jusqu'à ce que Restart efface le verrou. Voir [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md), « Lost Lines, Input Overflow and Resets ».

Le bouton secondaire utilise l'icône `status_query_b` (flèches de rafraîchissement avec un `?`), ce qui se lit donc comme « interroger l'état du CNC » plutôt que comme un rafraîchissement local.

### Abonnements aux valeurs

| Index | Source | Handler | Effet |
|---|---|---|---|
| `ESP3DValuesIndex::firmware_status` | `esp3dGcodeHandler` | `onFirmwareStatusUpdate` | Met à jour la couleur de l'en-tête, l'icône, le texte du titre et l'ensemble des boutons |
| `ESP3DValuesIndex::message_history` | `esp3dGcodeHandler` | `onMessageHistoryUpdate` | Reconstruit la liste de messages lorsque la source Remote est active |
| `ESP3DValuesIndex::local_message_history` | `esp3d_system_message_history` | `onMessageHistoryUpdate` | Reconstruit la liste de messages lorsque la source Local est active |

---

## Alerte critique (`criticalAlert`)

**Fichiers :** `main/display/cnc/components/critical_alert.h/.cpp` (nouveau dans a14). `criticalAlert::begin()` est appelé une seule fois depuis `UIManager::initialize()` (tâche LVGL).

L'alerte critique ouvre une boîte de message d'erreur **par-dessus n'importe quel écran actif** lorsqu'une condition levée en dehors de l'interface nécessite l'utilisateur. Types (valeur `<kind>[:<details>]`) :

- `overflow` — purge de débordement d'entrée : boîte Error, OK = Recover (séquence ci-dessous).
- `mpg_required` (grblHAL uniquement, 2026-12-03) — `error:78` sur le port MPG avec le réglage du mode MPG du boîtier de commande désactivé (voir [grblHAL_pendant_connection_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/grblHAL_pendant_connection_flow.md) §4.5) : boîte InformationWithAction « Enable MPG mode in the pendant settings. », bouton d'action `take_token_b` = écrire `esp3d_mpg_enabled` = 1 + `requestMpgModeReload()`, OK = fermer ; retour à l'écran actif. Ce n'est pas une alerte bloquante (`shown_` non défini) : elle est levée à nouveau à chaque tentative refusée (le handler efface la valeur puis la définit, car ESP3DValues ne notifie que sur changement), ignorée tant qu'une boîte de message est affichée, et remplacée par une alerte `overflow` tant qu'elle est en attente.

```mermaid
sequenceDiagram
    participant GH as tâche hôte gcode
    participant XV as esp3dXValues
    participant CA as criticalAlert (tâche LVGL)
    participant UIM as UIManager
    participant MB as messageBoxScreen

    GH->>XV: définit critical_alert "overflow:<details>"
    XV->>CA: onCriticalAlert()
    CA->>CA: construit le titre + le contenu, démarre le minuteur de nouvelle tentative (100 ms)
    loop jusqu'à ce que ce soit sûr
        CA->>UIM: isScreenTransitionPending()? getActiveScreen()? getActiveScreenDestructor()?
    end
    CA->>MB: create(Error, prepare = destructeur de l'écran actif, OK = onRecover)
    MB-->>CA: OK pressé
    CA->>GH: resetAll(), puis 0x18 soft reset + ? requête d'état
```

- La tâche hôte gcode publie `ESP3DValuesIndex::critical_alert` sous la forme `"<kind>[:<details>]"` ; une valeur vide l'efface (et annule une ouverture en attente). Les callbacks de valeur s'exécutent dans la tâche LVGL.
- `overflow` utilise les libellés traduits `input_overflow_title` / `input_overflow_msg` avec les détails entre parenthèses ; tout autre type affiche le titre d'erreur générique avec la valeur brute.
- L'ouverture suit le motif 3 de [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md), avec pour destructeur l'écran actif enregistré dans `UIManager::registerScreen()`. Le timer réessaie toutes les `CRITICAL_ALERT_RETRY_MS` (100 ms) tant que ce n'est pas sûr : une transition d'écran différée est en attente, aucun écran actif n'existe, une mise à jour du firmware est en cours (jamais interrompue), ou une boîte de message est déjà affichée (instance unique, elle ne peut pas se remplacer elle-même).
- OK (`onRecover`) appelle `gcodeHostService.resetAll()`, envoie un soft reset (priorité élevée) et une requête d'état, puis la boîte de message revient à l'écran principal.

---

## Flux de données

```mermaid
flowchart LR
    subgraph CNC_Transport["CNC Transport (autre module)"]
        RX["Série / BT / USB RX\nesp3d_rendering_client"]
    end

    subgraph GCodeHandler["GCode Handler (autre module)"]
        Parse["processCommand()\nanalyse du statut + lignes MSG:"]
        MH["addMessageToHistory()\ndeque _message_history\n[protégée par pthread_mutex]"]
    end

    subgraph SystemLog["Journal système (autre module)"]
        SysMsg["esp3d_system_message_history\ndeque [protégée par mutex]"]
    end

    subgraph Values["Bus esp3dXValues"]
        FV["firmware_status"]
        MHV["message_history"]
        LMV["local_message_history"]
    end

    subgraph FirmwareStatusScreen["FirmwareStatusScreen  (LVGL / Cœur 1)"]
        FSU["onFirmwareStatusUpdate()\n→ updateStatusDisplay()\n→ updateButtonsForStatus()"]
        MHU["onMessageHistoryUpdate()\n→ refreshMessageList()"]
        GL["Instantané de getMessageHistory()\nou instantané de get_history()"]
    end

    RX --> Parse
    Parse -->|"set_value(firmware_status)"| FV
    Parse --> MH
    MH -->|"set_value(message_history)"| MHV
    SysMsg -->|"set_value(local_message_history)"| LMV

    FV --> FSU
    MHV --> MHU
    LMV --> MHU
    MHU --> GL
    MH -->|"getMessageHistory()"| GL
    SysMsg -->|"get_history()"| GL
```

### Anti-churn du défilement collant

`refreshMessageList()` ne reconstruit la liste des enfants LVGL que lorsque la vue est déjà défilée jusqu'en haut (messages les plus récents). Si l'opérateur a fait défiler vers le bas pour consulter des messages plus anciens, les notifications de mise à jour entrantes sont ignorées silencieusement jusqu'à ce qu'il revienne en haut. Cela empêche un flux rapide de messages firmware entrants de lutter contre la position de défilement de l'opérateur.

---

## Basculement de la source des messages

La barre de basculement permet à l'opérateur de passer la liste des messages d'une source à l'autre à l'exécution, sans quitter l'écran :

```
Remote  (default) → esp3dGcodeHandler.getMessageHistory()
                    Shows CNC firmware MSG:ERR and MSG:INFO lines
                    Error lines: ESP3D_INDICATOR_ERROR_COLOR
                    Info lines:  ESP3D_INDICATOR_INFO_COLOR

Local             → esp3d_system_message_get_history()
                    Shows pendant system messages (e.g. resource/theme warnings)
                    Error:   ESP3D_INDICATOR_ERROR_COLOR
                    Warning: ESP3D_INDICATOR_WARNING_COLOR
                    Info:    ESP3D_INDICATOR_INFO_COLOR
```

`onMessageHistoryUpdate()` compare l'index de la notification entrante à la source actuellement visible et ne redessine que s'ils correspondent, évitant ainsi un travail LVGL inutile pour la source masquée.

---

## Interaction encodeur / défilement

### Encodeur matériel (`ESP3D_HARDWARE_ENCODER_FEATURE` défini)

L'écran enregistre `onEncoderEvent()` sur `LV_EVENT_KEY`. À chaque pas de l'encodeur :
1. Vérifie les limites de défilement (`lv_obj_get_scroll_top` / `lv_obj_get_scroll_bottom`).
2. Joue un bip directionnel (`ESP3D_MOVEMENT_FORWARD_BEEP` / `ESP3D_MOVEMENT_BACKWARD_BEEP`).
3. Fait défiler de `ENCODER_SCROLL_STEP` (15 px) via `lv_obj_scroll_by(..., LV_ANIM_ON)`.

### Boutons virtuels (aucun encodeur matériel)

```mermaid
stateDiagram-v2
    [*] --> Normal : screen created
    Normal --> ScrollMode : operator taps message list
    ScrollMode --> Normal : operator taps button 0 (exit scroll mode)
    ScrollMode --> ScrollMode : button 1 → scroll up\nbutton 2 → scroll down
    Normal --> Normal : button 0 = contextual action\nbutton 1 = secondary action\nbutton 2 = back
```

En mode défilement, les boutons 1 et 2 émettent des pas d'encodeur synthétiques (`emitEncoderStep(±1)`) qui sont traités par `onEncoderEvent()`, ce qui regroupe la logique de défilement en un seul endroit et élimine la duplication de code.

---

## Cycle de vie de l'écran

```mermaid
sequenceDiagram
    participant Caller as Appelant (FirmwareStatusComponent\nou autre écran)
    participant FSS as FirmwareStatusScreen
    participant XV as esp3dXValues
    participant UIManager

    Caller->>FSS: firmwareStatusScreen::create(config)
    FSS->>FSS: Créer GenericScreen (boutons, conteneur)
    FSS->>FSS: Construire l'UI (section de titre, barre de bascule, liste de messages)
    FSS->>XV: subscribe(firmware_status)
    FSS->>XV: subscribe(message_history)
    FSS->>XV: subscribe(local_message_history)
    FSS->>UIManager: registerScreen(firmware_status, prepareForDestruction)
    FSS->>FSS: lv_obj_add_event_cb(LV_EVENT_DELETE → onScreenDestroy)
    FSS->>FSS: lv_obj_add_event_cb(LV_EVENT_KEY   → onEncoderEvent)

    note over FSS: L'écran est actif - il reçoit les mises à jour de valeur

    Caller->>FSS: L'opérateur appuie sur Retour
    FSS->>FSS: cleanup_timer_cb → prepareForDestruction()
    FSS->>XV: unsubscribe(firmware_status)
    FSS->>XV: unsubscribe(message_history)
    FSS->>XV: unsubscribe(local_message_history)
    FSS->>FSS: GenericScreen::prepareForDestruction()
    FSS->>FSS: transition_timer_cb → createScreen(return_screen)

    note over FSS: LVGL supprime l'objet écran

    FSS->>UIManager: unregisterScreen(firmware_status)
    FSS->>FSS: delete screen_instance_
```

Règles clés du cycle de vie (cohérentes avec le schéma de transition d'écran utilisé dans tout le projet) :

- **Aucune destruction directe de l'écran dans les callbacks d'événement.** Toutes les transitions passent par des timers LVGL à usage unique (`cleanup_timer_cb` → `prepareForDestruction` → `transition_timer_cb`).
- `prepareForDestruction()` est idempotent (protégé par `is_prepared_for_destruction_`). `LV_EVENT_DELETE` l'appelle en toute sécurité une seconde fois si le chemin du timer s'est déjà exécuté.
- Après le désabonnement, tous les pointeurs d'interface statiques (`title_label_`, `message_list_`, etc.) sont mis à `nullptr` afin que d'anciens callbacks d'abonnement ne puissent pas accéder à des objets LVGL déjà libérés.

---

## Dependencies

```mermaid
graph LR
    FM["firmware_status\n(this module)"]

    LVGL["LVGL\n(UI rendering)"]
    XV["esp3dXValues\n(observable bus)"]
    GH["esp3dGcodeHandler\n(CNC firmware integration)"]
    SH["esp3d_system_message_history\n(pendant system log)"]
    GS["GenericScreen\n(base screen)"]
    VB["VirtualButtonsComponent\n(button bar)"]
    UIM["UIManager\n(screen registry and styles)"]
    FS["ESP3DFirmwareState\n(state enum)"]
    ST["ESP3DScreenType\n(screen router)"]

    FM --> LVGL
    FM --> XV
    FM --> GH
    FM --> SH
    FM --> GS
    FM --> VB
    FM --> UIM
    FM --> FS
    FM --> ST
```

| Dépendance | Doc du module | Rôle |
|---|---|---|
| LVGL | — | Création de tous les objets UI, mise en page, événements et rendu |
| `esp3dXValues` | [values](values.md) | Bus observable ; le module s'abonne à trois index |
| `esp3dGcodeHandler` | [Intégration du firmware CNC](CNC_Firmware_Integration.md) | Fournisseur de l'historique de messages distant et destinataire des commandes GCode |
| `esp3d_system_message_history` | [esp3d_core](esp3d_core.md) | Fournisseur de l'historique de messages local (boîtier de commande) |
| `GenericScreen` | [Framework UI et écrans](UI_Framework_and_Screens.md) | Écran de base fournissant le conteneur, la prise en charge de la rotation et la barre de boutons |
| `VirtualButtonsComponent` | [Framework UI et écrans](UI_Framework_and_Screens.md) | Barre à trois boutons avec mise à jour des icônes et des couleurs à l'exécution |
| `UIManager` | [Framework UI et écrans](UI_Framework_and_Screens.md) | Application des styles, registre des écrans, angle d'orientation |
| `ESP3DFirmwareState` | — (`esp3d_firmware_states.h`) | Enum d'état canonique partagé avec le mappeur d'icônes de `FirmwareStatusComponent` |
| `ESP3DScreenType` | — | Identifiants d'écran typés pour le routeur |

---

## Notes de threading et de sécurité

| Préoccupation | Atténuation |
|---|---|
| Deque `_message_history` écrite depuis la tâche RX CNC (cœur 0) | `pthread_mutex_t` dans le fournisseur ; les appelants prennent toujours un instantané via `getMessageHistory()` — la deque active n'est jamais parcourue directement |
| Deque `esp3d_system_message_history` écrite depuis les hooks de journalisation | Mutex dans le fournisseur ; les appelants utilisent `esp3d_system_message_get_history()` qui renvoie une copie instantanée |
| Callbacks d'abonnement aux valeurs invoqués sur le cœur 1 (tâche LVGL) | Toutes les mises à jour d'objets LVGL restent à l'intérieur des callbacks d'abonnement — aucun appel LVGL inter-cœurs |
| Suppression d'écran à l'intérieur des callbacks d'événements LVGL | Interdit ; tous les chemins de destruction utilisent des timers LVGL one-shot pour différer le travail hors du contexte d'événement |
| Flux rapide de messages du firmware vs. position de défilement de l'opérateur | Vérification du défilement collant dans `refreshMessageList()` — reconstruit la liste d'enfants uniquement lorsque la vue est épinglée en haut |

---

## Référence des fonctions principales

### FirmwareStatusComponent

| Fonction | Description |
|---|---|
| `FirmwareStatusComponent(parent, host_screen, config, angle)` | Crée le widget d'icône et s'abonne aux mises à jour de valeur (aucune exception ; vérifiez `isValid()`) |
| `updateThemeColor()` | Réapplique les couleurs dépendant du thème (cercle d'appui, icône) |
| `~FirmwareStatusComponent()` | Se désabonne des valeurs et détruit les objets LVGL |
| `updateOrientation(angle)` | Repositionne l'icône pour une nouvelle rotation d'affichage |
| `updatePosition(align, x, y)` | Déplace l'icône dans son parent |
| `updateConfig(config)` | Met à jour l'écran de retour et le callback de destruction |
| `prepareForDestruction()` | Se désabonne des valeurs avant la destruction de l'écran hôte |
| `get_x_position(orientation)` | Statique : renvoie le décalage X selon l'orientation |
| `get_y_position(orientation)` | Statique : renvoie le décalage Y selon l'orientation |
| `get_alignment(orientation)` | Statique : renvoie l'alignement LVGL selon l'orientation |

### FirmwareStatusScreen (namespace `firmwareStatusScreen`)

| Fonction | Description |
|---|---|
| `create(config)` | Construit et enregistre l'écran complet |
| `onFirmwareStatusUpdate(idx, value, action)` | Callback d'abonnement : met à jour la couleur de l'en-tête, l'icône et l'ensemble de boutons |
| `onMessageHistoryUpdate(idx, value, action)` | Callback d'abonnement : reconstruit conditionnellement la liste de messages pour la source active |
| `onSourceTogglePressed(e)` | Bascule la source de la liste de messages entre Distant (firmware) et Local (boîtier de commande) |
| `onEncoderEvent(e)` | Traite les pas de l'encodeur matériel pour faire défiler la liste de messages |
| `on_action_press/release(idx, ...)` | Bouton 0 : envoie la commande GCode adaptée au contexte |
| `on_secondary_press/release(idx, ...)` | Bouton 1 : envoie la commande secondaire (soft reset pour ALARM, requête d'état sinon) |
| `on_back_press/release(idx, ...)` | Bouton 2 : initie une transition basée sur un timer vers `return_screen` |
| `cleanup_timer_cb(timer)` | Exécute `prepareForDestruction()` puis arme le timer de transition |
| `transition_timer_cb(timer)` | Appelle `createScreen(next_screen_target_)` pour recréer l'écran parent |
| `onScreenDestroy(e)` | Handler `LV_EVENT_DELETE` : se désenregistre de UIManager et supprime l'instance |

---

## Documentation associée

- [Framework UI et écrans](UI_Framework_and_Screens.md) — classe de base `GenericScreen`, motifs de cycle de vie des écrans, macros de transition
- [Intégration du firmware CNC](CNC_Firmware_Integration.md) — service du handler GCode, fournisseur d'historique de messages, constantes de commandes temps réel
- [values](values.md) — bus observable `ESP3DValues`, modèle d'abonnement, index de valeurs (`critical_alert`)
- [ui_core](ui_core.md) — destructeurs du registre d'écrans et signal de transition global utilisé par l'alerte critique
- [esp3d_core](esp3d_core.md) — historique des messages système (`ESP3DSystemMessage`, `ESP3DSystemMessageType`)
- [theme_palette](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) — jetons de couleurs sémantiques référencés dans le mappage état-couleur
- [development](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) — gestion des icônes et des polices (variables d'icônes telles que `idle_s`, `alarm_s`)
