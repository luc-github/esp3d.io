---
title: "ESP3D Activity Manager"
---

# ESP3D Activity Manager

## Aperçu

Le module `esp3d_activity_manager` fournit un **système centralisé de détection de l'activité utilisateur et de notification** pour le firmware du boîtier de commande. Ses responsabilités principales sont :

- **Détection des entrées utilisateur** (touch, boutons, encodeur, potentiomètre) dans les callbacks d'entrée du BSP de chaque carte.
- **Diffusion des événements d'activité** à tous les abonnés intéressés au moyen d'un diffuseur léger, sans allocation sur le tas.
- **Gestion des délais d'inactivité** par abonné, avec déclenchement des callbacks de sommeil et de réveil accompagnés d'une animation de fondu d'extinction de l'écran.
- **Contrôle de la consommation des entrées** : lorsque l'écran se réveille du sommeil, le premier événement de touch est avalé afin de ne pas activer accidentellement un élément de l'interface.

Le module est un composant ESP-IDF obligatoire, initialisé par le `board_init()` du BSP de chaque carte prise en charge, et utilisé depuis la couche UI par l'espace de noms `ActivityMonitoring`.

---

## Architecture

Le module est réparti en trois couches, chacune ayant un rôle clairement délimité :

```mermaid
graph TD
    subgraph "Composant ESP-IDF (components/esp3d_activity_manager/)"
        AM["activity_manager.c/.h<br/><b>Diffuseur C</b><br/>Tableau statique de 4 emplacements d'abonnés<br/>activity_manager_init()<br/>activity_manager_register/unregister()<br/>activity_process_event()"]
        AS["ActivitySubscriber.h/.cpp<br/><b>Enveloppe RAII C++</b><br/>Machine à états du délai d'inactivité<br/>Callbacks Wake / Sleep<br/>Drapeau d'interruption du fondu"]
    end

    subgraph "Couche UI (main/display/)"
        AMon["activity_monitoring.cpp<br/><b>Espace de noms ActivityMonitoring</b><br/>g_screenSubscriber<br/>Minuterie LVGL (1 s)<br/>setup()"]
    end

    subgraph "Couche BSP (boards/*/components/bsp/)"
        BSP["board_init.c<br/>touch_read_cb()<br/>button_read_cb()<br/>encoder_read_cb()<br/>…"]
    end

    BSP -->|"activity_manager_init() au démarrage"| AM
    BSP -->|"activity_process_event() à chaque événement d'entrée"| AM
    AM -->|"diffuse vers les emplacements enregistrés"| AS
    AS -->|"enable() / disable() enregistrent/désenregistrent l'emplacement"| AM
    AS -->|"appartient à"| AMon
    AMon -->|"la minuterie LVGL déclenche handle() toutes les 1 s"| AS
    AMon -->|"s'abonne à la valeur server_status"| AM
```

### Fichiers du composant

| Fichier | Langage | Rôle |
|---|---|---|
| `components/esp3d_activity_manager/activity_manager.h` | C | API C publique, types, constantes |
| `components/esp3d_activity_manager/activity_manager.c` | C | Implémentation du diffuseur |
| `components/esp3d_activity_manager/ActivitySubscriber.h` | C++ | Déclaration du wrapper RAII |
| `components/esp3d_activity_manager/ActivitySubscriber.cpp` | C++ | Implémentation du wrapper RAII |
| `main/display/activity_monitoring.h` | C++ | `ActivityMonitoring` public API |
| `main/display/activity_monitoring.cpp` | C++ | Abonné de l'écran + minuterie LVGL |

---

## C Layer: `activity_manager`

### Types et constantes

```c
// Maximum number of simultaneous subscribers (compile-time, default 4)
#ifndef ACTIVITY_MANAGER_MAX_SUBSCRIBERS
#define ACTIVITY_MANAGER_MAX_SUBSCRIBERS 4
#endif

// Subscriber handle type
typedef uint8_t activity_subscriber_id_t;
#define ACTIVITY_SUBSCRIBER_ID_INVALID 0xFF

// Callback signature:
// - user_data:    context pointer provided at registration
// - is_ui_linked: output — set true if this subscriber is tied to the UI
// - returns true  on wake-up (first activity after sleep) → event consumed
// - returns false for normal activity                     → event processed
typedef bool (*activity_callback_t)(void *user_data, bool *is_ui_linked);
```

Le tableau interne des abonnés est un **tableau statique** en DRAM — aucune allocation sur le tas, aucun risque de fragmentation :

```c
typedef struct {
    activity_callback_t callback;
    void *user_data;
} subscriber_entry_t;

static subscriber_entry_t subscribers[ACTIVITY_MANAGER_MAX_SUBSCRIBERS];
```

### API publique

| Fonction | Description |
|---|---|
| `activity_manager_init()` | Remplit le tableau des abonnés avec des zéros. Appelée une seule fois par le `board_init()` du BSP. |
| `activity_manager_register(callback, user_data)` | Trouve le premier emplacement libre et y stocke le callback. Retourne l'index de l'emplacement (ID) ou `ACTIVITY_SUBSCRIBER_ID_INVALID`. |
| `activity_manager_unregister(id)` | Efface l'emplacement. Retourne `ESP_ERR_INVALID_ARG` ou `ESP_ERR_NOT_FOUND` en cas d'utilisation incorrecte. |
| `activity_process_event()` | Appelle chaque callback non nul. Retourne **`true`** si l'événement doit être transmis à LVGL, **`false`** si un abonné lié à l'UI vient de se réveiller et que l'événement doit être consommé. |
| `activity_manager_get_subscriber_count()` | Retourne le nombre d'emplacements actifs (non nuls). |
| `activity_process_system_event()` | Identique à `activity_process_event()`, pour un événement qui **n'est pas une entrée utilisateur** (changement d'état de connexion). Pendant sa diffusion, `activity_event_is_user_input()` retourne `false`. |
| `activity_event_is_user_input()` | Pour le callback d'un abonné : `true` lorsque l'événement provient d'une entrée utilisateur (touch, bouton, encodeur, interrupteur, potentiomètre), `false` à l'intérieur de `activity_process_system_event()`. Un événement utilisateur diffusé au même moment depuis une autre tâche est alors perçu comme un événement système (sans conséquence). |

### Abonnés

| Abonné | Lié à l'UI | Rôle |
|---|---|---|
| `ActivityMonitoring::g_screenSubscriber` | Oui | Délai de l'écran : sommeil (fondu) et réveil (luminosité restaurée) ; le touch de réveil est consommé |
| MPG grblHAL (`ESP3DGCodeHandlerService::_onActivityEvent`, enregistré dans `begin()`) | Non | Entrée utilisateur uniquement : récupère un jeton MPG qui a été rendu, ou relance le délai de libération au repos tant qu'il est maintenu (voir `docs/ux_flows/grblhal/grblHAL_pendant_connection_flow.md` §4.5). Ne consomme jamais l'entrée. |

### Logique de traitement des événements

```mermaid
flowchart TD
    A["activity_process_event() appelé"] --> B["Parcourir tous les emplacements d'abonnés"]
    B --> C{"slot.callback\n!= NULL?"}
    C -- Non --> B
    C -- Oui --> D["Call callback(user_data, &is_ui_linked)"]
    D --> E{"a retourné true\n(réveil) ?"}
    E -- Non --> B
    E -- "Oui + is_ui_linked = true" --> F["any_ui_wake_up = true"]
    F --> B
    E -- "Oui + is_ui_linked = false" --> G["Journaliser le réveil non-UI\n(ne bloque PAS l'entrée)"]
    G --> B
    B --> H{"any_ui_wake_up?"}
    H -- Oui --> I["return false\n(événement consommé)"]
    H -- Non --> J["return true\n(événement traité normalement)"]
```

---

## C++ Layer: `ActivitySubscriber`

`ActivitySubscriber` est un **objet RAII déplaçable uniquement** qui encapsule un emplacement d'abonné avec :

- Un **délai d'inactivité** configurable (`uint64_t`, millisecondes, mesuré via les ticks FreeRTOS).
- Un **callback de réveil** (`std::function<void()>`) appelé la première fois qu'une activité est détectée après que l'abonné s'est endormi.
- Un **callback de veille** invoqué une fois le délai écoulé sans aucune activité intermédiaire.
- Un **drapeau `linkedToUI`** qui détermine si, lors d'un réveil, l'événement d'entrée qui l'a déclenché est consommé par LVGL ou non.
- Un **drapeau `_fading` partagé** (static, volatile) qui permet d'interrompre proprement la boucle de fondu de la veille par un réveil concurrent.

### Machine à états

```mermaid
stateDiagram-v2
    [*] --> Disabled : constructed
    Disabled --> Active : enable()\nregisters slot\n_isActive = (timeout > 0)
    Active --> Sleeping : handle() detects\nelapsed >= timeout\nonSleep() fired
    Sleeping --> Active : onNotify() called by broadcaster\nonWakeUp() fired\nreturns true (wake-up)
    Active --> Active : onNotify() called\nreturns false (normal activity)\n_lastActivityMs updated
    Active --> Disabled : disable() or destructor
    Sleeping --> Disabled : disable() or destructor
```

### Méthodes principales

| Méthode | Description |
|---|---|
| `enable()` | S'enregistre auprès du gestionnaire d'activité ; démarre la mesure d'inactivité. Garde idempotente — retourne `false` si l'abonné est déjà enregistré. |
| `disable()` | Désenregistre l'emplacement. Appelée automatiquement par le destructeur. |
| `handle()` | Appelée par la minuterie LVGL toutes les 1 s. Vérifie `elapsed >= _timeoutMs` ; si c'est vrai, passe à l'état sommeil et déclenche `_onSleep`. |
| `onNotify(is_ui_linked*)` | Callback interne invoqué via une trampoline statique. Met à jour `_lastActivityMs`. Retourne `true` lors de la transition de réveil, `false` lors d'une activité normale. Définit `*is_ui_linked` à partir de `_linkedToUI`. |
| `setTimeout(ms)` | Met à jour le délai et réinitialise la mesure d'activité. Sans danger s'il est appelé alors que l'abonné est actif. |
| `getElapsedTime()` | Retourne le nombre de millisecondes écoulées depuis la dernière activité détectée. |
| `isActive()` | `true` tant que l'abonné est réveillé et que le délai n'est pas écoulé. |
| `isFading()` / `setFading()` / `interruptFade()` | Aides statiques pour coordonner l'animation de fondu du rétroéclairage entre les callbacks de sommeil et de réveil. |

### Drapeau `linkedToUI`

Ce drapeau distingue deux classes d'abonnés :

| `linkedToUI` | Comportement au réveil |
|---|---|
| `true` (p. ex. rétroéclairage de l'écran) | `activity_process_event()` retourne `false` → le BSP **supprime l'entrée** afin que le premier touch ne déclenche pas d'action dans l'UI. |
| `false` (p. ex. encodeur MPG) | `activity_process_event()` retourne `true` → le BSP **traite l'entrée normalement** — les commandes physiques répondent toujours immédiatement, même lors du réveil de l'écran. |

---

## Couche UI : espace de noms `ActivityMonitoring`

Défini dans `main/display/activity_monitoring.h/.cpp`, cet espace de noms possède l'abonné écran concret et le relie à la boucle d'événements LVGL.

### Abonné écran global

```cpp
ActivitySubscriber g_screenSubscriber(
    0,              // timeout disabled initially; set by initialize() from NVS
    wakeUpCallback, // restores saved brightness; emits ESP3D_WAKEUP_SOUND
    sleepCallback,  // gradual fade: current brightness → 0 in 50 ms steps,
                    //               interruptible by concurrent wake-up
    true            // linkedToUI: consume first touch on wake-up
);
```

Le **callback de sommeil** exécute un fondu bloquant dans une boucle `vTaskDelay`. À chaque itération, il vérifie `ActivitySubscriber::isFading()` — si un réveil concurrent efface le drapeau via `interruptFade()`, la boucle sort plus tôt et laisse le rétroéclairage à son niveau actuel. Le **callback de réveil** le restaure ensuite à la luminosité enregistrée dans la NVS (`esp3d_brightness_level`).

### Séquence d'initialisation

```mermaid
sequenceDiagram
    participant BSP as BSP board_init()
    participant AM as activity_manager.c
    participant UI as ActivityMonitoring::setup()
    participant Sub as g_screenSubscriber
    participant Val as ESP3DValues / ESP3DSettings

    BSP->>AM: activity_manager_init()
    Note over AM: tableau des abonnés mis à zéro

    UI->>UI: initialize() [premier appel uniquement]
    UI->>Val: esp3dXsettings.readUint32(esp3d_screen_timeout)
    UI->>Sub: setTimeout(timeout_ms)
    UI->>Val: esp3dXValues.subscribe(server_status, onServerStatusActivity)
    UI->>AM: lv_timer_create(activity_timer_callback, 1000 ms)
    Note over AM: la minuterie LVGL déclenche handle() chaque seconde

    UI->>Sub: enable()
    Sub->>AM: activity_manager_register(onNotifyStatic, this)
    AM-->>Sub: subscriber_id (p. ex. emplacement 0)
```

`ActivityMonitoring::setup()` est **idempotent** : il est sûr de l'appeler depuis plusieurs écrans. Le drapeau interne `system_initialized` garantit que `initialize()` ne s'exécute qu'une seule fois. Un appel ultérieur se contente d'appeler `enable()` si l'abonné n'est pas encore enregistré.

Appelé depuis : `main/display/cnc/screens/main_screen.cpp` (fonction `create()`).

### L'état du serveur comme source d'activité

En plus des entrées matérielles directes, tout changement de la valeur observable `server_status` (voir [values](values.md)) déclenche un événement d'activité :

```cpp
static bool onServerStatusActivity(ESP3DValuesIndex idx,
                                    const char *value,
                                    ESP3DValuesCbAction action)
{
    if (idx == ESP3DValuesIndex::server_status) {
        activity_process_system_event();   // keeps screen awake on connection events
    }
    return true;   // remain subscribed
}
```

Cela empêche l'écran de s'éteindre lors des changements d'état de connexion CNC (connexion en cours, connecté, déconnexion). Il s'agit d'un événement **système**, et non d'une entrée utilisateur : l'abonné MPG l'ignore (rendre le jeton MPG modifie l'état ; en tant qu'entrée utilisateur, il reprendrait le jeton immédiatement).

### Configuration du délai d'expiration

La valeur du délai d'expiration est lue depuis NVS à l'initialisation :

```
ESP3DSettingIndex::esp3d_screen_timeout  →  uint32_t (seconds)  →  converted to ms
```

Elle peut être mise à jour à l'exécution depuis l'écran de paramètres Screen Timeout (`main/display/screens/screen_timeout_screen.cpp`) :

```cpp
ActivityMonitoring::g_screenSubscriber.setTimeout(timeout_ms);
```

Un appel à `setTimeout()` tant que l'abonné est activé réinitialise l'horloge d'inactivité et marque `_isActive = true`, ce qui empêche un déclenchement erroné immédiat de la mise en veille.

---

## Flux de données : de l'événement d'entrée au réveil de l'écran

```mermaid
sequenceDiagram
    participant HW as Matériel (toucher / bouton / encodeur)
    participant BSP as Rappels d'entrée BSP
    participant AM as activity_manager.c
    participant Sub as g_screenSubscriber
    participant LVGL as Moteur LVGL

    HW->>BSP: entrée brute détectée
    BSP->>AM: activity_process_event()
    AM->>Sub: onNotifyStatic(userData, &is_ui_linked)
    Sub->>Sub: _lastActivityMs = now (ticks FreeRTOS)

    alt L'écran était en veille (_isActive == false)
        Sub->>Sub: _isActive = true
        Sub->>Sub: _onWakeUp() - restaure la luminosité
        Sub-->>AM: retourne true (réveil), *is_ui_linked = true
        AM-->>BSP: retourne false (événement consommé)
        BSP->>LVGL: supprime l'entrée (state = RELEASED)
    else L'écran était déjà actif (_isActive == true)
        Sub-->>AM: retourne false (activité normale), *is_ui_linked = true
        AM-->>BSP: retourne true (traitement normal)
        BSP->>LVGL: transmet les coordonnées d'entrée
    end
```

---

## Flux de données : délai d'inactivité → mise en veille de l'écran

```mermaid
sequenceDiagram
    participant Timer as LVGL Timer (1 s)
    participant Sub as g_screenSubscriber
    participant BL as Backlight driver

    Timer->>Sub: handle()
    Sub->>Sub: elapsed = now - _lastActivityMs

    alt elapsed >= _timeoutMs
        Sub->>Sub: _isActive = false
        Sub->>Sub: _onSleep() - begin fade
        Sub->>BL: setFading(true)
        loop every 50 ms, brightness step -10
            Sub->>BL: backlight_set(brightness--)
            alt wake-up event during fade
                Note over Sub,BL: interruptFade() clears _fading flag
                Sub->>Sub: exit loop early
            end
        end
        Sub->>BL: backlight_set(0) if not interrupted
        Sub->>Sub: setFading(false)
    else elapsed < _timeoutMs
        Note over Sub: screen remains active, nothing to do
    end
```

---

## Modèle d'intégration BSP

Le `board_init()` de chaque carte prise en charge suit le même modèle :

```c
// 1. Initialize at board startup (before LVGL starts)
ret = activity_manager_init();

// 2a. In touch / button callbacks — on press start:
//     Check if the event should reach LVGL or be consumed for wake-up.
if (activity_process_event()) {
    // Event processed normally — forward coordinates to LVGL
    data->state   = LV_INDEV_STATE_PRESSED;
    data->point.x = x;
    data->point.y = y;
} else {
    // Event consumed for screen wake-up — do not forward to LVGL
    data->state = LV_INDEV_STATE_RELEASED;
    touch_consumed_for_wakeup = true;
}

// 2b. On release — always signal activity (sustains screen while gesture runs)
if (!touch_consumed_for_wakeup) {
    activity_process_event();
}
```

L'indicateur local `touch_consumed_for_wakeup` garantit que **toute la séquence appui-glissé-relâchement** est supprimée au réveil, et non seulement le touché initial.

---

## Mémoire et contraintes

| Propriété | Valeur |
|---|---|
| Abonnés maximum | 4 (`ACTIVITY_MANAGER_MAX_SUBSCRIBERS`, à la compilation) |
| Empreinte DRAM | `4 × sizeof(subscriber_entry_t)` ≈ 32 octets |
| Allocation sur le tas | **Aucune** — tableau statique uniquement |
| Dépendance FreeRTOS | `xTaskGetTickCount()` pour les horodatages en ms via `pdTICKS_TO_MS()` |
| Sûreté de threads | Tous les appels proviennent de la tâche LVGL (cœur 1). Aucune synchronisation inter-cœur n'est nécessaire pour l'ensemble actuel d'abonnés. |
| Indicateur `_fading` | `volatile bool` — visible à travers toute frontière de tâche potentielle entre le fondu d'extinction et les rappels de réveil. |

> ⚠️ **Règle de threads LVGL** : `ActivitySubscriber::handle()` et tous les appels à `ActivityMonitoring` s'exécutent sur le cœur 1 (tâche LVGL). Appeler `activity_process_event()` depuis une tâche du cœur 0 nécessiterait un mutex autour de la table d'abonnés.

---

## Dépendances

```mermaid
graph LR
    AM["esp3d_activity_manager\n(composant)"] --> LOG["esp3d_log\n(composant)"]
    AM --> IDF["ESP-IDF\nesp_err.h / FreeRTOS"]
    AMon["activity_monitoring.cpp"] --> AM
    AMon --> LVGL["LVGL\nlv_timer_create"]
    AMon --> VAL["ESP3DValues\nabonnement server_status"]
    AMon --> SET["ESP3DSettings\nesp3d_screen_timeout\nesp3d_brightness_level"]
    AMon --> BL["pilote BSP disp_backlight\nbacklight_set()"]
    BSP["BSP board_init.c\n(toutes les cartes)"] --> AM
```

- **[esp3d_log](esp3d_log.md)** : macros `esp3d_log()` / `esp3d_log_e()` utilisées partout.
- **[values](values.md)** : système de valeurs observables ; l'abonnement à `server_status` maintient l'écran actif lors des événements de connexion.
- **ESP3DSettings** : paramètres stockés dans NVS ; `esp3d_screen_timeout` et `esp3d_brightness_level` sont lus respectivement à l'initialisation et à chaque réveil.
- **[bsp_board_initialization](bsp_board_initialization.md)** : Le `board_init()` de chaque carte appelle `activity_manager_init()` comme première étape et conditionne tous les callbacks d'entrée ultérieurs à `activity_process_event()`.
- **Pilote BSP du rétroéclairage de l'affichage** : `disp_backlight.h` / `backlight_set()` — contrôle matériel de la luminosité, protégé par l'indicateur de compilation `ESP3D_BRIGHTNESS_CONTROL_FEATURE`.
- **LVGL** : `lv_timer_create()` gère l'appel périodique `handle()` toutes les secondes.

---

## Configuration de compilation

Le composant est déclaré comme dépendance dans le `CMakeLists.txt` du BSP de chaque carte :

```cmake
# boards/<board>/components/bsp/CMakeLists.txt
idf_component_register(
    ...
    REQUIRES "esp3d_activity_manager"
)
```

Le composant lui-même ne nécessite que `esp3d_log` :

```cmake
# components/esp3d_activity_manager/CMakeLists.txt
idf_component_register(
    SRCS "activity_manager.c" "ActivitySubscriber.cpp"
    INCLUDE_DIRS .
    REQUIRES "esp3d_log"
)
```

L'option CMake `ESP3D_BRIGHTNESS_CONTROL_FEATURE` conditionne toute la logique de fondu du rétroéclairage dans `activity_monitoring.cpp`. Lorsqu'elle est désactivée, la minuterie LVGL est toujours créée (pour des raisons d'extensibilité), mais `g_screenSubscriber` n'est pas instancié et aucun appel au rétroéclairage n'est effectué.

---

## Ajout d'un nouvel abonné

Pour ajouter un second abonné (par ex. un indicateur de réveil MPG) :

```cpp
// 1. Construct with linkedToUI = false — physical input is never blocked
ActivitySubscriber mpgSubscriber(
    30000,                          // 30-second inactivity timeout
    []() { /* wake indication */ },
    []() { /* sleep indication */ },
    false                           // linkedToUI = false: never consumes input
);

// 2. Enable during setup (before LVGL starts processing events)
mpgSubscriber.enable();

// 3. handle() must be called periodically.
//    Either reuse the existing LVGL timer in activity_monitoring.cpp,
//    or create a dedicated lv_timer_create() call for this subscriber.
```

La table d'abonnés prend en charge jusqu'à `ACTIVITY_MANAGER_MAX_SUBSCRIBERS` (4 par défaut) emplacements concurrents. Augmentez cette constante si davantage d'abonnés sont nécessaires — le coût en DRAM est de 8 octets par emplacement supplémentaire.

---

## Documentation associée

- [bsp_board_initialization](bsp_board_initialization.md) — le `board_init()` de chaque carte intègre ce module.
- [bsp_board_initialization_inputs](bsp_board_initialization_inputs.md) — modèles de rappels d'entrée BSP où `activity_process_event()` est conditionné.
- [bsp_board_initialization_display](bsp_board_initialization_display.md) — initialisation de l'afficheur et du rétroéclairage que les rappels de veille/réveil contrôlent.
- [values](values.md) — système de valeurs observables ; `server_status` déclenche les événements d'activité.
- [esp3d_log](esp3d_log.md) — macros de journalisation utilisées dans l'ensemble de ce module.
