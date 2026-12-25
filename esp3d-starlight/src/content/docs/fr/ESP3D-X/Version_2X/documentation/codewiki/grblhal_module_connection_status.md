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

## Modèle d'état de connexion

Le composant suit deux caractères d'état indépendants provenant de `ESP3DValues` et les combine en un seul octet `display_state` via `compute_display_state()`.

| Index source | Champ membre | Signification |
|---|---|---|
| `ESP3DValuesIndex::connection_status` | `_transport_status_` | Couche de liaison physique/radio (UART, BT, WiFi…) |
| `ESP3DValuesIndex::server_status` | `_server_status_` | Session CNC au niveau application |

### Référence des caractères d'état

| Caractère | Nom | Description | grblHAL uniquement |
|------|------|-------------|:---:|
| `?` | Inconnu / Déconnecté | Par défaut ; transport ou session pas encore établi | |
| `.` | Radio désactivée | Transport désactivé (WiFi/BT éteints) | |
| `T` | Connexion en cours | Connexion du transport ou négociation avec le serveur en cours | |
| `A` | Échec d'authentification | Le serveur a rejeté l'authentification | |
| `C` | Connecté (complet) | Session établie avec contrôle complet | |
| `R` | Connecté (lecture seule) | Connecté mais le jeton PASSIVE de grblHAL n'est pas détenu — mode affichage seul | ✓ |

> **Note sur grblHAL PASSIVE :** L'état `"R"` est propre à grblHAL. Il indique que le boîtier de commande dispose d'une connexion active mais ne détient pas actuellement le jeton de contrôle du mouvement, les commandes CNC sont donc bloquées. L'icône traduit cela par un état visuel distinct. Les variantes grbl et fluidnc n'émettent jamais `"R"`.

---

## Structure du composant

### `ConnectionStatusConfig`

Structure de configuration simple ; les appelants la transmettent à la construction et peuvent la mettre à jour plus tard via `updateConfig()`.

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

| Objet | Type LVGL | Rôle |
|--------|-----------|------|
| `click_container_` | `lv_obj_t` | Zone de clic transparente ; reçoit `LV_EVENT_CLICKED` |
| `press_circle_` | `lv_obj_t` | Surbrillance circulaire affichée à l'appui pour un retour tactile |
| `img_` | `lv_obj_t` (image) | Affiche l'icône correspondant à l'état de connexion actuel |
| `spinner_` | `lv_obj_t` (spinner) | Arc rotatif; visible uniquement tant que `_transport_status_ == 'T'` |

#### Public API

| Méthode | Description |
|--------|-------------|
| `ConnectionStatusComponent(parent, host_screen, config, angle)` | Constructeur — crée les objets LVGL, s'abonne aux mises à jour de valeurs |
| `~ConnectionStatusComponent()` | Destructeur — se désabonne des valeurs, supprime les objets LVGL en toute sécurité |
| `updateOrientation(angle)` | Repositionne le widget pour un nouvel angle de rotation de l'affichage |
| `updatePosition(align, x, y)` | Déplace le widget vers une nouvelle ancre/décalage sans recréation complète |
| `updateConfig(config)` | Met à jour à chaud toute la configuration (utile lorsque les transitions d'écran modifient la cible de retour) |
| `prepareForDestruction()` | Appelée par l'écran hôte avant de se détruire ; désactive les callbacks pour éviter toute utilisation après libération |
| `isValid() → bool` | Garde — renvoie `false` si la construction a échoué (erreur d'allocation) |

#### Aides statiques (placement tenant compte de l'orientation)

Ces aides statiques permettent aux composants voisins de calculer leur propre position par rapport à l'endroit où l'icône d'état de connexion apparaîtra, même avant qu'une instance n'existe.

| Méthode | Description |
|--------|-------------|
| `get_x_position(get_orientation)` | Renvoie le décalage en pixels X ajusté selon l'orientation actuelle de l'affichage |
| `get_y_position(get_orientation)` | Renvoie le décalage en pixels Y ajusté selon l'orientation actuelle de l'affichage |
| `get_alignment(get_orientation)` | Renvoie l'ancre `lv_align_t` ajustée selon l'orientation actuelle de l'affichage |
| `getHostScreen() → ESP3DScreenType` | Renvoie le type d'écran de l'hôte actuel — utilisé par `connection_status_screen` pour définir sa cible de retour |

---

## Flux des données et des événements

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

**Invariants de sécurité clés :**

1. `is_valid_` est vérifié au début de `static_on_status_update` — les callbacks obsolètes survenant après un échec de construction sont silencieusement ignorés.
2. `is_prepared_for_destruction_` court-circuite tous les callbacks entrants une fois que `prepareForDestruction()` a été appelé, ce qui évite tout accès à des objets LVGL obsolètes pendant la destruction.
3. La navigation entre les écrans est **toujours différée** par un `lv_timer` — jamais déclenchée de façon synchrone à l'intérieur d'un callback d'événement LVGL.
4. `pending_config_` (membre statique) stocke la configuration destinée au callback du timer, ce qui évite une référence pendante vers une structure allouée sur la pile.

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
