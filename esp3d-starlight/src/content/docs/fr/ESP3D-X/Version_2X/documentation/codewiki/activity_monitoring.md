---
title: "Surveillance de l'activité"
---

# Surveillance de l'activité

## Introduction

`activity_monitoring` (`main/display/activity_monitoring.cpp/.h`) est le module de la couche d'affichage qui implémente le délai d'inactivité de l'écran et le comportement de réveil/mise en veille de l'affichage du boîtier de commande. Il fait le lien entre le composant [`esp3d_activity_manager`](esp3d_activity_manager.md) au niveau plateforme et le reste du système d'interface : il lit le délai configuré dans les réglages NVS, branche l'animation de dégradation du rétroéclairage, s'abonne aux changements d'état de connexion comme source d'activité et pilote la vérification périodique du délai grâce à un timer LVGL.

Lorsque `ESP3D_BRIGHTNESS_CONTROL_FEATURE` est activé, le module réduit progressivement la luminosité de l'écran jusqu'au noir après une période d'inactivité configurable, puis restaure la luminosité maximale au prochain toucher de l'utilisateur ou événement système. Lorsque la fonctionnalité est désactivée, le module initialise quand même son timer LVGL (corps sans effet), afin que les appelants n'aient jamais besoin de protéger leur code vis-à-vis du drapeau de compilation.

L'ensemble du module s'exécute sur le **cœur 1** (la tâche LVGL). Aucun appel inter-cœur n'est effectué.

---

## Position dans la couche d'interface

```mermaid
graph TD
    subgraph "Couche UI - main/display/"
        ACT["activity_monitoring\n(ce module)"]
        UI["ui_core\nUIManager / tâche LVGL"]
        SCR["common_screens\nÉcran de démarrage → appelant de setup()"]
        CNC["cnc_shared\nÉcran principal → appelant de setup()"]
    end

    subgraph "Composant plateforme"
        MGR["esp3d_activity_manager\nDiffuseur C + ActivitySubscriber"]
    end

    subgraph "Services plateforme"
        SETS["ESP3DSettings\n(NVS)"]
        VALS["ESP3DValues\nserver_status"]
        BL["disp_backlight\nbacklight_set()"]
    end

    SCR -->|"ActivityMonitoring::setup()"| ACT
    CNC -->|"ActivityMonitoring::setup()"| ACT
    ACT -->|"ActivitySubscriber\nactivity_process_event"| MGR
    ACT -->|"lv_timer_create (1000 ms)"| UI
    ACT -->|"readUint32 / readByte"| SETS
    ACT -->|"subscribe server_status"| VALS
    ACT -->|"backlight_set()"| BL

    MGR -->|"Rappels tactile/bouton BSP\nactivity_process_event()"| BSP["BSP board_init\n(toutes les cartes)"]
```

Pour l'architecture complète de `esp3d_activity_manager` (broadcaster, machine à états `ActivitySubscriber`, pattern d'intégration BSP), voir [esp3d_activity_manager.md](esp3d_activity_manager.md).

---

## Architecture du module

Le module possède deux éléments concrets : un **objet abonné global** et un **timer LVGL privé**, reliés par l'unique fonction publique `setup()`.

```mermaid
graph LR
    subgraph "activity_monitoring.cpp"
        GS["g_screenSubscriber\nActivitySubscriber\n(linkedToUI=true)"]
        TIMER["Minuterie LVGL\n1000 ms"]
        SETUP["setup()"]
        INIT["initialize()\n(appelée une seule fois)"]
        SRV["onServerStatusActivity()\nobservateur server_status"]
    end

    SETUP --> INIT
    INIT -->|"setTimeout(ms)"| GS
    INIT -->|"lv_timer_create"| TIMER
    INIT -->|"esp3dXValues.subscribe"| SRV
    SETUP -->|"enable()"| GS

    TIMER -->|"activity_timer_callback()"| GS
    SRV  -->|"activity_process_event()"| GS
```

### `g_screenSubscriber` — abonné d'écran global

Construit à l'initialisation statique, avant l'appel à `setup()`. Son délai démarre à `0` (désactivé) et est configuré avec la valeur NVS dans `initialize()`.

**Lambda de réveil** (déclenché lorsque `activity_process_event()` réveille l'abonné endormi) :

```
1. ActivitySubscriber::interruptFade() — clears _fading to stop any running fade loop
2. ESP3D_WAKEUP_SOUND macro — plays audible wake tone (board-dependent)
3. backlight_set( readByte(esp3d_brightness_level) ) — restores saved brightness
```

**Lambda de mise en veille** (déclenché lorsque `handle()` détecte que le temps écoulé est ≥ au délai) :

```
1. _fading = true
2. Read current brightness from NVS
3. Loop: backlight_set(brightness); vTaskDelay(50 ms); brightness -= 10
   Exit condition: brightness <= 0  OR  _fading == false (interrupted by wake-up)
4. backlight_set(0) if loop ended naturally
5. _fading = false
```

> **Note LVGL :** `vTaskDelay()` est appelé dans le lambda de mise en veille, qui s'exécute dans un callback de timer LVGL. Le délai est borné (~1,25 s max pour une dégradation complète) et est immédiatement interruptible via `interruptFade()`. N'ajoutez pas de traitement plus lourd dans ce callback.

---

## Flux d'initialisation

```mermaid
flowchart TD
    A["ActivityMonitoring::setup()"] --> B{system_initialized?}

    B -- Non --> C["lire esp3d_screen_timeout\n(NVS, uint32_t secondes → ms)"]
    C --> D["g_screenSubscriber.setTimeout(timeout_ms)"]
    D --> E["esp3dXValues.subscribe(\n  server_status, onServerStatusActivity)"]
    E --> F["lv_timer_create(\n  activity_timer_callback, 1000 ms, nullptr)"]
    F --> G["system_initialized = true"]
    G --> H

    B -- Oui --> H{ESP3D_BRIGHTNESS\n_CONTROL_FEATURE?}

    H -- Non --> Z["return"]
    H -- Oui --> I{"g_screenSubscriber\n.isEnabled()?"}
    I -- Oui --> Z
    I -- Non --> J["g_screenSubscriber.enable()\nenregistre le slot auprès de activity_manager\n_isActive = true"]
    J --> Z
```

`setup()` est **idempotent** — il est sûr de l'appeler depuis plusieurs écrans :

| Appel | Effet |
|---|---|
| Premier appel (p. ex. écran de splash) | Exécute l'initialisation complète : lit la NVS, démarre le timer LVGL, s'abonne à `server_status`, active l'abonné |
| Appels suivants (p. ex. écran principal) | Sans effet si l'abonné est déjà activé ; le réactive s'il avait été explicitement désactivé |

---

## Flux de données

### Vérification périodique du délai (timer LVGL → mise en veille)

```mermaid
sequenceDiagram
    participant LVGL as Tâche LVGL (Cœur 1)
    participant TCB as activity_timer_callback
    participant GS as g_screenSubscriber.handle()
    participant BL as pilote de rétroéclairage

    loop Toutes les 1000 ms
        LVGL->>TCB: déclencher le timer
        TCB->>GS: handle()
        GS->>GS: elapsed = now - _lastActivityMs

        alt elapsed >= timeout ET _isActive
            GS->>GS: _isActive = false
            GS->>BL: lambda sleep → fondu à 0 (pas de 50 ms)
        else
            GS->>GS: aucune action - toujours dans la fenêtre de timeout
        end
    end
```

### Événement d'état de connexion → réveil de l'écran

```mermaid
sequenceDiagram
    participant NET as Réseau/transport
    participant VAL as ESP3DValues
    participant SRV as onServerStatusActivity
    participant AM as activity_manager
    participant GS as g_screenSubscriber

    NET->>VAL: setValue(server_status, new_value)
    VAL->>SRV: onServerStatusActivity(idx, value, action)
    SRV->>AM: activity_process_event()
    AM->>GS: onNotifyStatic → _lastActivityMs = now
    alt L'écran était en veille
        GS->>GS: _isActive = true
        GS->>BL: lambda de réveil → restaurer la luminosité
    end
```

Cela garantit que l'écran se réveille chaque fois qu'une connexion CNC est établie ou perdue, même sans aucune entrée physique de l'utilisateur.

### Entrée matérielle → réveil / transmission

Ce chemin appartient à la couche BSP, et non à ce module. Voir [esp3d_activity_manager.md](esp3d_activity_manager.md) — *BSP Integration Pattern* et *Data Flow: Input Event to Screen Wake-Up* pour la séquence complète, y compris la manière dont `activity_process_event()` renvoie `false` pour supprimer le premier toucher au réveil.

---

## Animation de dégradation de la luminosité

```mermaid
flowchart LR
    A["_onSleep() appelé\n_isActive → false"] --> B["_fading = true"]
    B --> C["brightness = readByte(esp3d_brightness_level)"]
    C --> D{"brightness > 0\nET _fading ?"}
    D -- Oui --> E["backlight_set(brightness)\nvTaskDelay(50 ms)\nbrightness -= 10"]
    E --> D
    D -- Non --> F{"_fading toujours vrai ?"}
    F -- Oui --> G["backlight_set(0)\n_fading = false\n(terminé)"]
    F -- Non --> H["Interrompu par le réveil\naucune autre écriture"]

    style G fill:#222,color:#eee
    style H fill:#f90,color:#111
```

L'appel à `interruptFade()` dans le lambda de réveil efface `_fading` de manière atomique, ce qui amène la boucle de dégradation à sortir à son itération suivante sans écrire `backlight_set(0)`. Le lambda de réveil écrit ensuite immédiatement la luminosité cible.

---

## Configuration à l'exécution

### Réglages lus à l'initialisation

| Index de réglage | Type | Utilisé pour |
|---|---|---|
| `esp3d_screen_timeout` | `uint32_t` (secondes) | Seuil d'inactivité ; `0` désactive le délai |
| `esp3d_brightness_level` | `uint8_t` | Luminosité restaurée au réveil ; point de départ de la dégradation |

Les deux sont lus via `esp3dXsettings`. Voir [Core_Platform_&_Infrastructure.md](Core_Platform_and_Infrastructure.md) pour l'API NVS `ESP3DSettings`.

### Mise à jour du délai à l'exécution

L'écran de réglage du délai d'écran (`screen_timeout_screen.cpp`) met à jour le délai à l'exécution sans redémarrer le système :

```cpp
// From screen_timeout_screen.cpp (after user confirms a new value)
ActivityMonitoring::g_screenSubscriber.setTimeout(new_timeout_ms);
```

`setTimeout()` remet le chronomètre d'inactivité à zéro et marque `_isActive = true`, ce qui évite une mise en veille immédiate intempestive si le délai était précédemment expiré.

---

## Configuration de la compilation

```cmake
# CMakeLists.txt
option(ESP3D_BRIGHTNESS_CONTROL_FEATURE "Enable display brightness / screen timeout" OFF)
```

| Symbole | Lorsque OFF |
|---|---|
| `g_screenSubscriber` | Non compilé |
| Lambdas de réveil/mise en veille | Non compilé |
| `onServerStatusActivity` | Non compilé |
| Timer LVGL | Créé, le corps du callback est un no-op vide |
| `setup()` | Sûr à appeler ; enregistre `system_initialized`, crée le timer |

Les appelants n'ont pas besoin de garde de compilation autour de `ActivityMonitoring::setup()`.

---

## API publique

### `ActivityMonitoring::setup()`

```cpp
// main/display/activity_monitoring.h
namespace ActivityMonitoring {
    void setup();
}
```

| Propriété | Détail |
|---|---|
| Thread | Doit être appelé depuis la tâche LVGL (cœur 1) |
| Idempotent | Oui — sûr à appeler depuis n'importe quel écran, un nombre quelconque de fois |
| Effets de bord du premier appel | Lit la NVS, démarre le timer LVGL, s'abonne à `server_status`, active l'abonné |
| Effets de bord des appels suivants | Active l'abonné s'il est désactivé ; sans effet s'il est déjà activé |
| Garde de fonctionnalité nécessaire | Non — toujours sûr, quel que soit `ESP3D_BRIGHTNESS_CONTROL_FEATURE` |

### `ActivityMonitoring::g_screenSubscriber` (contrôlé par la fonctionnalité)

```cpp
#if ESP3D_BRIGHTNESS_CONTROL_FEATURE
extern ActivitySubscriber g_screenSubscriber;
#endif
```

Exposé pour deux cas d'usage :
1. **Mise à jour du délai à l'exécution** — `g_screenSubscriber.setTimeout(ms)` depuis l'écran de réglages.
2. **Interrogation d'état** — `g_screenSubscriber.isActive()`, `g_screenSubscriber.getElapsedTime()` pour les écrans de diagnostic.

Pour le chemin de notification standard « l'utilisateur a fait quelque chose », appelez `activity_process_event()` depuis l'activity manager (les callbacks BSP le font déjà).

---

## Décisions de conception clés

| Décision | Justification |
|---|---|
| Timer LVGL (et non une tâche FreeRTOS) | La vérification du délai est une vérification légère effectuée une fois par seconde. L'exécuter dans le timer LVGL évite une tâche dédiée, une allocation de pile et toute surcharge de synchronisation. |
| `_fading` en `static volatile bool` | Le lambda de mise en veille s'exécute dans le callback de timer LVGL sur le cœur 1. Le chemin de réveil s'exécute également sur le cœur 1 (via `activity_process_event()` depuis le callback d'entrée LVGL). Un drapeau `volatile` suffit ; aucun mutex n'est nécessaire car les deux chemins partagent le même cœur. |
| `linkedToUI = true` pour l'abonné d'écran | Le premier toucher doit réveiller l'écran, et non déclencher un élément d'interface. Cela est garanti par `activity_process_event()` qui renvoie `false` au callback d'entrée BSP, lequel signale alors `LV_INDEV_STATE_RELEASED` au lieu de transmettre les coordonnées à LVGL. |
| Abonnement à `server_status` | Les événements de connexion sont des transitions d'interface significatives. L'écran doit rester réveillé pendant les séquences de connexion/déconnexion, quelle que soit l'activité physique. |
| `setup()` idempotent | Les écrans sont créés puis détruits. L'appelant de `setup()` (p. ex. l'écran principal) ne sait pas si l'écran de splash a déjà exécuté l'initialisation. Un point d'entrée unique et idempotent supprime le besoin de coordination. |

---

## Documentation associée

| Document | Sujet |
|---|---|
| [esp3d_activity_manager.md](esp3d_activity_manager.md) | Machine à états complète d'ActivitySubscriber, API de diffusion C, pattern d'intégration BSP, séquence de consommation des entrées |
| [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | Cycle de vie des écrans ; où `setup()` est appelé dans les fonctions `create()` de l'écran de démarrage et de l'écran principal |
| [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) | Patterns de timers LVGL sûrs ; règles de durée de vie des objets qui s'appliquent au timer d'activité |
| [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | API `disp_backlight` (`backlight_set`, `backlight_config_t`) utilisée par les lambdas de réveil/mise en veille |
| [Core_Platform_&_Infrastructure.md](Core_Platform_and_Infrastructure.md) | Lectures NVS de `ESP3DSettings` et API d'abonnement `ESP3DValues` |
| [Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) | Comment la valeur de retour de `activity_process_event()` supprime le toucher de réveil dans le pipeline d'entrées BSP |
| [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Contexte du budget de heap expliquant la conception de la table statique d'abonnés |
