---
title: "Module grblHAL — Composant d'état de connexion"
---

# Module grblHAL — Composant d'état de connexion

## Introduction

Le module `grblhal_module_connection_status` fournit le **widget d'indicateur d'état de connexion** utilisé dans tous les écrans du firmware grblHAL. Il s'agit d'un composant LVGL compact et cliquable qui occupe en permanence un coin de l'écran hôte et donne à l'opérateur une vue instantanée de l'état de la liaison CNC. Un simple appui sur l'icône navigue vers l'[écran d'état de connexion](connection_status_screen.md) complet.

Le composant est architecturalement identique à ses homologues des modules [fluidnc](fluidnc_module_connection_status.md) et [grbl](grbl_module_connection_status.md), avec une extension propre à grblHAL : l'état de connexion `"R"` (jeton en lecture seule / PASSIF), qui n'a pas d'équivalent dans les autres cibles de firmware.

**Fichiers source**

| Fichier | Rôle |
|------|------|
| `main/display/cnc/grblhal/components/connection_status.h` | Déclaration de classe — `ConnectionStatusComponent`, `ConnectionStatusConfig` |

---

## Aperçu de l'architecture

```mermaid
graph TD
    subgraph "Thread LVGL Core 1"
        HOST["Écran hôte\n(statut / jog / sonde / change_tool)"]
        CSC["ConnectionStatusComponent\n(variante grblHAL)"]
        LVGL_OBJ["Objets LVGL\nclick_container · press_circle\nimg · spinner"]
    end

    subgraph "Système de valeurs"
        VALUES["ESP3DValues\n(store observable)"]
        TRANSPORT["connection_status\n(caractère de transport)"]
        SERVER["server_status\n(caractère serveur)"]
    end

    subgraph "Navigation"
        TIMER["lv_timer (différé)\nopen_status_screen_cb"]
        DEST["connectionStatusScreen"]
    end

    HOST -->|"crée / possède"| CSC
    CSC -->|"s'abonne à"| TRANSPORT
    CSC -->|"s'abonne à"| SERVER
    VALUES --> TRANSPORT
    VALUES --> SERVER
    CSC -->|"affiche"| LVGL_OBJ
    LVGL_OBJ -->|"LV_EVENT_CLICKED"| TIMER
    TIMER -->|"createScreen()"| DEST
```

---

## Connection State Model

The component tracks two independent status characters sourced from `ESP3DValues` and combines them into a single `display_state` byte via `compute_display_state()`.

| Source index | Member field | Meaning |
|---|---|---|
| `ESP3DValuesIndex::connection_status` | `_transport_status_` | Physical/radio link layer (UART, BT, WiFi…) |
| `ESP3DValuesIndex::server_status` | `_server_status_` | Application-level CNC session |

### Status character reference

| Char | Name | Description | grblHAL only |
|------|------|-------------|:---:|
| `?` | Unknown / Disconnected | Default; transport or session not yet established | |
| `.` | Radio off | Transport disabled (WiFi/BT turned off) | |
| `T` | Connecting | Transport connecting or server handshake in progress | |
| `A` | Auth failed | Server rejected authentication | |
| `C` | Connected (full) | Session established with full control | |
| `R` | Connected (read-only) | Connected but grblHAL PASSIVE token not held — display-only mode | ✓ |

> **grblHAL PASSIVE note:** The `"R"` state is unique to grblHAL. It indicates that the pendant has a live connection but does not currently hold the motion-control token, so CNC commands are blocked. The icon reflects this with a distinct visual state. The grbl and fluidnc variants never emit `"R"`.

---

## Component Structure

### `ConnectionStatusConfig`

Plain configuration struct; callers pass this at construction time and can update it later via `updateConfig()`.

```cpp
struct ConnectionStatusConfig {
    lv_align_t align = LV_ALIGN_TOP_RIGHT;                    // Corner placement
    int32_t x_offset = 0;                                     // Pixel offset X
    int32_t y_offset = 0;                                     // Pixel offset Y
    ESP3DScreenType return_screen = ESP3DScreenType::main;    // Where to go on Back
    void (*prepare_parent_screen_destruction)(void) = nullptr;// Pre-destroy hook
};
```

| Champ | Rôle |
|-------|---------|
| `align` | Ancre d'alignement LVGL — par défaut dans le coin supérieur droit |
| `x_offset` / `y_offset` | Décalage de réglage fin par rapport à l'ancre |
| `return_screen` | L'écran vers lequel `connection_status_screen` revient lorsqu'il est fermé |
| `prepare_parent_screen_destruction` | Callback optionnel invoqué juste avant la destruction de l'écran parent (p. ex. pour désabonner les composants frères) |

---

### `ConnectionStatusComponent`

La classe principale du widget. Une instance vit par écran hôte qui intègre un indicateur de connexion.

#### Hiérarchie des objets LVGL

```mermaid
graph TD
    PARENT["parent (conteneur de l'écran hôte)"]
    CC["click_container_\n(transparent, testable par clic)"]
    PC["press_circle_\n(anneau de retour visuel)"]
    IMG["img_\n(image d'icône d'état)"]
    SP["spinner_\n(arc animé - état T uniquement)"]

    PARENT --> CC
    CC --> PC
    CC --> IMG
    CC --> SP
```

| Object | LVGL type | Role |
|--------|-----------|------|
| `click_container_` | `lv_obj_t` | Transparent hit area; receives `LV_EVENT_CLICKED` |
| `press_circle_` | `lv_obj_t` | Circular highlight shown on press for tactile feedback |
| `img_` | `lv_obj_t` (image) | Displays the icon corresponding to the current connection state |
| `spinner_` | `lv_obj_t` (spinner) | Rotating arc; visible only while `_transport_status_ == 'T'` |

#### Public API

| Method | Description |
|--------|-------------|
| `ConnectionStatusComponent(parent, host_screen, config, angle)` | Constructor — creates LVGL objects, subscribes to value updates |
| `~ConnectionStatusComponent()` | Destructor — unsubscribes from values, deletes LVGL objects safely |
| `updateOrientation(angle)` | Re-positions the widget for a new display rotation angle |
| `updatePosition(align, x, y)` | Moves the widget to a new anchor/offset without full re-creation |
| `updateConfig(config)` | Hot-updates the full configuration (useful when screen transitions change the return target) |
| `prepareForDestruction()` | Called by the host screen before destroying itself; disarms callbacks to prevent use-after-free |
| `isValid() → bool` | Guard — returns `false` if construction failed (allocation error) |

#### Static Helpers (orientation-aware placement)

These static helpers let sibling components calculate their own positions relative to where the connection status icon will appear, even before an instance exists.

| Method | Description |
|--------|-------------|
| `get_x_position(get_orientation)` | Returns the X pixel offset adjusted for the current display orientation |
| `get_y_position(get_orientation)` | Returns the Y pixel offset adjusted for the current display orientation |
| `get_alignment(get_orientation)` | Returns the `lv_align_t` anchor adjusted for the current display orientation |
| `getHostScreen() → ESP3DScreenType` | Returns the screen type of the current host — used by `connection_status_screen` to set its return target |

---

## Data & Event Flow

```mermaid
sequenceDiagram
    participant Values as ESP3DValues
    participant CSC as ConnectionStatusComponent
    participant LVGL as LVGL (Core 1)
    participant Screen as connectionStatusScreen

    Note over Values,CSC: Normal status update flow
    Values->>CSC: static_on_status_update(idx, value, action)
    CSC->>CSC: on_status_update() - stores in _transport_status_ or _server_status_
    CSC->>CSC: compute_display_state() → uint8_t
    CSC->>LVGL: update_connection_status(state)\n• swap img_ source\n• show/hide spinner_\n• update press_circle_

    Note over LVGL,Screen: User tap flow
    LVGL->>CSC: on_click_event(LV_EVENT_CLICKED)
    CSC->>CSC: prepareForDestruction()
    CSC->>LVGL: lv_timer_create(open_status_screen_cb, ...)
    Note right of CSC: pending_config_ stores cfg\nfor timer callback
    LVGL->>Screen: open_status_screen_cb(timer)\n→ connectionStatusScreen::create(cfg)
```

### Pattern de passerelle de callback

Les callbacks d'événements LVGL sont de simples pointeurs de fonctions C et ne peuvent pas porter un pointeur `this` C++. Le composant contourne ce problème avec des membres statifs :

```
static bool static_on_status_update(idx, value, action)
    └─► delegates to instance → on_status_update(idx, value, action)

static void on_click_event(lv_event_t *e)
    └─► reads host_screen_static_ and pending_config_
        schedules open_status_screen_cb timer

static void open_status_screen_cb(lv_timer_t *timer)
    └─► calls createScreen(ESP3DScreenType::connection_status)
```

Le pattern de navigation différée par timer est **obligatoire** selon les règles de threading LVGL documentées dans [`screens_architecture`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) : les objets d'UI ne doivent jamais être détruits de manière synchrone dans un callback d'événement.

---

## Cycle de vie et sécurité

```mermaid
stateDiagram-v2
    [*] --> Constructing : new ConnectionStatusComponent(...)
    Constructing --> Valid : objets LVGL créés\nabonnements de valeurs actifs\nis_valid_ = true
    Constructing --> Invalid : allocation échouée\nis_valid_ = false

    Valid --> Updating : le callback ESP3DValues se déclenche
    Updating --> Valid : icône / spinner actualisés

    Valid --> PendingDestroy : l'écran hôte appelle prepareForDestruction()
    PendingDestroy --> PendingDestroy : callbacks entrants ignorés silencieusement\nis_prepared_for_destruction_ = true

    Valid --> Destroyed : ~ConnectionStatusComponent()
    PendingDestroy --> Destroyed : ~ConnectionStatusComponent()
    Invalid --> Destroyed : ~ConnectionStatusComponent()
    Destroyed --> [*]
```

**Key safety invariants:**

1. `is_valid_` is checked at the top of `static_on_status_update` — stale callbacks after construction failure are silently dropped.
2. `is_prepared_for_destruction_` short-circuits all incoming callbacks after `prepareForDestruction()` is called, preventing stale LVGL object access during teardown.
3. Screen navigation is **always deferred** to an `lv_timer` — never triggered synchronously inside an LVGL event callback.
4. `pending_config_` (static member) stores the configuration for the timer callback, avoiding a dangling reference to a stack-allocated struct.

---

## Dependencies

```mermaid
graph LR
    CSC["ConnectionStatusComponent\n(grblHAL)"]

    subgraph "Core Platform"
        VALUES["ESP3DValues\nvalues.md"]
    end

    subgraph "UI Framework"
        LVGL["LVGL library"]
        UIMGR["UIManager\nui_core.md"]
        SCREEN_TYPE["ESP3DScreenType\ngrblhal_module_screen_router.md"]
    end

    subgraph "Navigation Target"
        CSS["connectionStatusScreen\nconnection_status_screen.md"]
    end

    subgraph "Host Screens (consumers)"
        STATUS["statusScreen"]
        JOG["jogScreen"]
        PROBE["probeScreen"]
        TOOL["changeToolScreen"]
    end

    CSC -->|"subscribes / reads"| VALUES
    CSC -->|"lv_obj_* calls"| LVGL
    CSC -->|"getOrientationAngle()"| UIMGR
    CSC -->|"createScreen()"| SCREEN_TYPE
    SCREEN_TYPE -->|"instantiates"| CSS
    STATUS -->|"embeds"| CSC
    JOG -->|"embeds"| CSC
    PROBE -->|"embeds"| CSC
    TOOL -->|"embeds"| CSC
```

| Dépendance | Type | Notes |
|------------|------|-------|
| `ESP3DValues` → [`values`](values.md) | Exécution | Store observable fournissant les événements de changement `connection_status` et `server_status` |
| LVGL | Bibliothèque externe | Tout le rendu du widget ; strictement confiné au Core 1 |
| `UIManager` | Singleton | Fournit l'angle d'orientation actuel pour le positionnement |
| `ESP3DScreenType` | Enum | Identifie l'écran hôte et la cible de navigation |
| `connectionStatusScreen` → [`connection_status_screen`](connection_status_screen.md) | Cible de navigation | Écran en détail complet ouvert au clic |

---

## Variantes inter-firmware

Les trois modules firmware exposent une **API publique identique** pour `ConnectionStatusComponent` et `ConnectionStatusConfig`. La seule différence de comportement se trouve dans `compute_display_state()`, qui mappe les deux caractères de statut bruts vers un octet d'état d'affichage :

| Variante | État supplémentaire | Chemin de l'en-tête |
|---------|-------------|-------------|
| **grblHAL** (ce module) | jeton `"R"` en lecture seule / PASSIF | `main/display/cnc/grblhal/components/connection_status.h` |
| grbl → [`grbl_module_connection_status`](grbl_module_connection_status.md) | — | `main/display/cnc/grbl/components/connection_status.h` |
| fluidnc → [`fluidnc_module_connection_status`](fluidnc_module_connection_status.md) | — | `main/display/cnc/fluidnc/components/connection_status.h` |

This design ensures all host screens can be updated identically across firmware targets — only the grblHAL variant produces a distinct visual for the PASSIF (`"R"`) state.

---

## Modèle d'utilisation

Intégration typique dans un écran hôte grblHAL :

```cpp
#include "cnc/grblhal/components/connection_status.h"

static ConnectionStatusComponent* cs_component = nullptr;

// --- Screen creation ---
static void onScreenAboutToDestroy();

ConnectionStatusConfig cs_config;
cs_config.align               = ConnectionStatusComponent::get_alignment();
cs_config.x_offset            = ConnectionStatusComponent::get_x_position();
cs_config.y_offset            = ConnectionStatusComponent::get_y_position();
cs_config.return_screen       = ESP3DScreenType::main;
cs_config.prepare_parent_screen_destruction = onScreenAboutToDestroy;

cs_component = new (std::nothrow) ConnectionStatusComponent(
    container,
    ESP3DScreenType::status,   // host_screen identity
    cs_config,
    ui_manager.getOrientationAngle()
);

if (!cs_component || !cs_component->isValid()) {
    // Handle allocation failure — do NOT throw in LVGL context
    delete cs_component;
    cs_component = nullptr;
}

// --- Orientation change ---
if (cs_component) {
    cs_component->updateOrientation(new_angle);
}

// --- Pre-destroy hook (called from ConnectionStatusConfig callback) ---
static void onScreenAboutToDestroy() {
    if (cs_component) {
        cs_component->prepareForDestruction();
    }
}

// --- LV_EVENT_DELETE handler ---
static void onScreenDestroy(lv_event_t *e) {
    delete cs_component;
    cs_component = nullptr;
}
```

> **Remarque mémoire :** utilisez `new (std::nothrow)` et vérifiez toujours `isValid()`. Le tas embarqué peut être très petit (< 1 KB comme plus grand bloc libre sous charge). Ne lancez jamais d'exception dans un événement LVGL ou un callback d'écran — une exception non interceptée réinitialise la carte. Voir [`esp32_memory_constraints`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md).

---

## Modifications a14

- **Aucune exception émise par le constructeur.** Les appelants utilisent `new (std::nothrow)` et vérifient `isValid()` ; une exception atteindrait `std::terminate`. En cas d'échec, le constructeur retourne tôt et annule ce qu'il a déjà fait (enregistrement du composant dans `ui_manager`, abonnements aux valeurs), et `is_valid_` n'est défini qu'une fois la construction entièrement réussie. Le destructeur saute alors `prepareForDestruction()` pour un composant partiellement construit.
- **`updateThemeColor()`** réapplique chaque couleur dépendante du thème : la bordure du cercle d'appui (`ESP3D_ACCENT_SELECT_COLOR`), l'arc du spinner (`ESP3D_ACCENT_ACTIVE_COLOR`) et le recoloriage de l'état, recalculé à partir des caractères de transport / serveur mis en cache (`compute_display_state()`). L'écran des paramètres l'appelle lors d'un aperçu de thème en direct et lorsqu'un thème est appliqué.
- Les couches radio n'écrivent `connection_status` / `server_status` que lorsque le radio constitue le lien CNC (`ESP3DNetwork::radioIsCncLink()`, voir [network.md](network.md)), donc avec un lien CNC série et WiFi pour l'accès distant, l'icône suit uniquement le transport CNC.

---

## Documentation associée

| Document | Pertinence |
|----------|-----------|
| [`connection_status_screen`](connection_status_screen.md) | Écran en détail complet vers lequel ce composant navigue au toucher |
| [`grblhal_module_screen_router`](grblhal_module_screen_router.md) | Distributeur `createScreen()` ; achemine `ESP3DScreenType::connection_status` vers `connectionStatusScreen` |
| [`grblhal_module_change_tool`](grblhal_module_change_tool.md) | Écran hôte qui intègre ce composant |
| [`grblhal_module_probe`](grblhal_module_probe.md) | Écran hôte qui intègre ce composant et réagit à `"C"` pour libérer le verrou système |
| [`grbl_module_connection_status`](grbl_module_connection_status.md) | Équivalent grbl (API identique, pas d'état `"R"`) |
| [`fluidnc_module_connection_status`](fluidnc_module_connection_status.md) | Équivalent fluidnc (API identique, pas d'état `"R"`) |
| [`values`](values.md) | Store observable `ESP3DValues` qui alimente les mises à jour d'état |
| [`connection_management`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | Cycle de vie global de la connexion et sémantique des caractères d'état |
| [`screens_architecture`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | Système d'écrans LVGL et règles de transition obligatoires basées sur un timer |
| [`esp32_memory_constraints`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Fragmentation du tas et schémas d'allocation sûrs pour ESP32 |
