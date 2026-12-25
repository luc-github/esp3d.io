---
title: "Module FluidNC"
---

# Module FluidNC

## Aperçu

Le `fluidnc_module` fournit la **couche d'interface spécifique à FluidNC** pour le firmware du boîtier de commande CNC Pibot. Il se situe au bas de la hiérarchie `UI_Framework_&_Screens` et met en œuvre trois écrans opérationnels ainsi qu'un composant partagé, tous spécifiques au protocole de communication du firmware FluidNC.

FluidNC utilise des extensions GCode et des formats d'état distincts (`$SD/List`, `M6T<n>`, `M61Q<n>`, `[PRB:...]`, `$SD/Run=`, `$SD/Delete=`, `$SD/Rename=`) qui diffèrent de grbl et de grblHAL. Ce module encapsule toute cette logique propre au protocole et maintient les écrans CNC partagés épurés.

### Position dans l'architecture

```
UI_Framework_&_Screens
└── cnc_shared                    (shared CNC screens: jog, status, macros, settings)
    └── fluidnc_module            ← THIS MODULE
        ├── components/
        │   └── connection_status (clickable connection state indicator)
        └── screens/
            ├── change_tool       (M6T / M61Q tool change workflow)
            ├── files             (SD card browser: $SD/List)
            └── probe             (G38.2 touch-probe sequence)
```

Les modules frères destinés aux autres cibles de firmware suivent le même modèle :
- `grbl_module` — écrans spécifiques à grbl
- `grblhal_module` — écrans spécifiques à grblHAL

---

## Aperçu de l'architecture

```mermaid
graph TD
    subgraph fluidnc_module["fluidnc_module  (main/display/cnc/fluidnc/)"]
        CSS["ConnectionStatusComponent\ncomponents/connection_status.h"]
        CTS["change_tool_screen\nscreens/change_tool_screen.cpp"]
        FS["files_screen\nscreens/files_screen.cpp"]
        PS["probe_screen\nscreens/probe_screen.cpp"]
    end

    subgraph shared_ui["Infrastructure d'interface partagée"]
        GS["GenericScreen"]
        LMS["ListMenuScreen"]
        PC["PanelComponent"]
        VB["VirtualButtonsComponent"]
        FSC["FirmwareStatusComponent"]
    end

    subgraph platform["Plateforme centrale"]
        XV["ESP3DValues (observable)"]
        GH["esp3dGcodeHandler"]
        UM["UIManager"]
        TS["ESP3DTranslationService"]
    end

    CTS --> GS
    CTS --> PC
    CTS --> CSS
    CTS --> FSC
    FS  --> LMS
    PS  --> GS
    PS  --> PC
    PS  --> CSS
    PS  --> FSC

    CTS --> XV
    CTS --> GH
    FS  --> XV
    FS  --> GH
    PS  --> XV
    PS  --> GH
    CSS --> XV
    CSS --> UM
```

---

## Relations entre les composants et flux de données

```mermaid
sequenceDiagram
    participant FW as FluidNC Firmware
    participant GH as GcodeHandler
    participant XV as ESP3DValues
    participant Screen as FluidNC Screen
    participant LVGL as LVGL UI (Core 1)

    FW->>GH: Status response (position, state, [PRB:...])
    GH->>XV: update observable values
    XV->>Screen: subscription callback (Core 1)
    Screen->>LVGL: update labels / icons (change-detected)
    LVGL->>Screen: button / encoder event
    Screen->>GH: sendGcode(command)
    GH->>FW: GCode / realtime command
```

---

## Sous-modules

### 1. Composant d'état de connexion

**Fichier :** `main/display/cnc/fluidnc/components/connection_status.h`  
**Documentation :** [fluidnc_module_connection_status.md](fluidnc_module_connection_status.md)

Un composant de superposition léger et réutilisable qui affiche l'état de connexion actuel sous forme d'icône cliquable. Il associe cinq caractères d'état de connexion (`?`, `A`, `T`, `C`, `.`) à des états visuels distincts et ouvre l'écran partagé `connection_status_screen` au clic.

Placé dans un coin de chaque écran FluidNC (`change_tool`, `probe`), il expose une API statique d'aide au positionnement (`get_alignment()`, `get_x_position()`, `get_y_position()`) afin que les écrans puissent le placer correctement, quelle que soit l'orientation de l'affichage.

```mermaid
stateDiagram-v2
    [*] --> Unknown : "?" (par défaut)
    Unknown --> Connecting : "T" (transport)
    Connecting --> Connected : "C" (connecté)
    Connected --> AuthFailed : "A" (erreur d'authentification)
    Unknown --> RadioOff : "." (radio désactivée)
    Connected --> RadioOff : "." (radio désactivée)
    AuthFailed --> Connecting : nouvelle tentative
```

---

### 2. Écran de changement d'outil

**File:** `main/display/cnc/fluidnc/screens/change_tool_screen.cpp`  
**Documentation:** [fluidnc_module_change_tool.md](fluidnc_module_change_tool.md)

Met en œuvre le flux de travail complet de changement d'outil de FluidNC, avec deux modes :

| Mode | GCode | Comportement |
|------|-------|----------|
| **SET** (M61Q) | `M61Q<n>` | Définit le numéro d'outil actuel sans mouvement. Rapide, toujours autorisé. |
| **CHANGE** (M6T) | `M6T<n>` | Séquence manuelle ATC complète : déplacement vers la position de changement d'outil → pause HOLD → l'utilisateur installe l'outil → reprise → sonde ETS. |

Machine à états interne :

```mermaid
stateDiagram-v2
    [*] --> IDLE
    IDLE --> MOVING_TO_CHANGE : M6T sent (CHANGE mode)
    IDLE --> SUCCESS : M61Q sent (SET mode)
    MOVING_TO_CHANGE --> WAITING_USER : firmware HOLD detected
    WAITING_USER --> PROBING : user resumes (cycle start)
    PROBING --> SUCCESS : firmware returns IDLE
    MOVING_TO_CHANGE --> FAILED : alarm / cancel / timeout
    WAITING_USER --> CANCELLED : user presses cancel
    PROBING --> FAILED : alarm during probing
    SUCCESS --> [*]
    FAILED --> IDLE : re-enter editable state
    CANCELLED --> IDLE : firmware returns IDLE
```

Après le succès d'un M61Q (SET), l'écran navigue éventuellement vers [`probe_screen`](fluidnc_module_probe.md) pour sonder par contact la nouvelle longueur d'outil.

**Fonctionnalités clés de l'implémentation :**
- Affichage de la position (MPos + WPos pour X/Y/Z) avec un bridage de 250 ms pour protéger LVGL d'un flux de 10 Hz
- Délai d'attente de sécurité de 60 secondes avec retour gracieux via `M61Q` à l'expiration
- Sélecteur d'outil navigable à l'encodeur (basculement de mode + numéro d'outil cible) via `PanelComponent`

---

### 3. Écran des fichiers

**Fichier :** `main/display/cnc/fluidnc/screens/files_screen.cpp`  
**Documentation :** [fluidnc_module_files.md](fluidnc_module_files.md)

Un explorateur de fichiers de carte SD construit sur `ListMenuScreen` et qui utilise le protocole de streaming `$SD/List` de FluidNC. Les fichiers arrivent de manière asynchrone sous forme de lignes `[DIR:name]` / `[FILE:name|SIZE:bytes]` publiées via `ESP3DValuesIndex::firmware_file_entry`.

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Searching : start_sd_listing() pour un sous-répertoire
    Idle --> Collecting : start_sd_listing() pour la racine
    Searching --> Collecting : profondeur de répertoire cible trouvée
    Collecting --> Done : marqueur de fin reçu
    Collecting --> Error : échec de montage détecté
    Collecting --> Timeout : le watchdog se déclenche (blocage de 10 s)
    Done --> [*]
    Error --> [*]
    Timeout --> [*]
```

**Quatre modes d'action sur les fichiers** (commandés par un interrupteur matériel ou par la bascule en pied d'écran tactile) :

| Mode | Action lors de la sélection du fichier |
|------|--------------------------|
| Processus | Lance `$SD/Run=<path>` → navigation vers l'écran d'état |
| Macro | Bascule le fichier en macro via `macroManager` |
| Renommer | Ouvre la saisie de texte → `$SD/Rename=<old>><new>` |
| Supprimer | Boîte de dialogue de confirmation → `$SD/Delete=<path>` |

**Sécurité mémoire :** la collecte s'arrête lorsque le tas libre descend sous 30 Ko. Un minuteur de surveillance (watchdog) de 10 secondes se déclenche si aucune nouvelle entrée n'arrive.

---

### 4. Écran de sonde

**File:** `main/display/cnc/fluidnc/screens/probe_screen.cpp`  
**Documentation:** [fluidnc_module_probe.md](fluidnc_module_probe.md)

Met en œuvre une séquence de sonde de contact en 4 étapes à l'aide de G-code standard (G38.2, G1, G10 L20 P0). Prend en charge tous les axes FluidNC (X/Y/Z/A/B/C) avec des jeux de paramètres par axe (Offset, MaxTravel, Retract, FeedRate).

```mermaid
stateDiagram-v2
    [*] --> IDLE
    IDLE --> PRE_CHECK : user presses START
    PRE_CHECK --> SEEK : firmware confirms IDLE
    SEEK --> RETRACT : [PRB:...:1] contact detected
    SEEK --> FAILED : [PRB:...:0] no contact / timeout
    RETRACT --> FEED : firmware returns IDLE
    FEED --> APPLY_OFFSET : [PRB:...:1] precise contact
    FEED --> FAILED : [PRB:...:0] no contact / timeout
    APPLY_OFFSET --> SUCCESS : firmware returns IDLE
    SUCCESS --> [*]
    FAILED --> [*]
    CANCELLED --> [*]
```

| Étape | GCode envoyé | Objectif |
|------|-----------|---------|
| PRE_CHECK | `?` (temps réel) | Vérifier que la machine est IDLE |
| SEEK | `G91 G38.2 <axis><travel> F<rate>` | Passage de sonde rapide |
| RETRACT | `G91 G1 <axis><retract> F200` | Retrait de la surface |
| FEED | `G91 G38.2 <axis><travel> F<rate/2>` | Sonde lente et précise |
| APPLY_OFFSET | `G10 L20 P0 <axis><offset>` | Définir le zéro de pièce |

**Sécurité du délai d'attente :** calculé dynamiquement selon `(|max_travel| / feed_rate) × 60 × 1.5 + 5s`, borné entre 10 s et 120 s.

L'écran renvoie un `ProbeResult` (`SUCCESS` / `FAILED` / `CANCELLED` / `NONE`) via une API statique inter-écrans, ce qui permet à `change_tool_screen` d'enchaîner la sonde après le changement d'outil.

---

## Modèles partagés clés

### Abonnements aux valeurs

Tous les écrans FluidNC s'abonnent aux observables `ESP3DValues` et réagissent aux changements dans la tâche LVGL (Core 1). Le cycle de vie de l'abonnement/désabonnement est lié à la création de l'écran et à `prepareForDestruction()`.

| Index de valeur | Utilisé par |
|-------------|---------|
| `server_status` | ConnectionStatusComponent (tous les écrans) |
| `firmware_status` | change_tool, probe, files |
| `parser_state` | change_tool (extrait l'outil actuel `T<n>`) |
| `firmware_file_entry` | files (flux de liste SD) |
| `probe_status` | probe (`[PRB:x,y,z:ok]`) |
| `position_wx/wy/wz` | change_tool, probe |
| `position_mx/my/mz` | change_tool, probe |
| `axis_count` | probe |
| `axis_names` | probe (support UVW de grblHAL) |
| `pin_states` | probe (indicateurs de fins de course) |

### Modèle de transition d'écran

Tous les écrans suivent le même modèle de transition sûr à deux minuteurs afin d'éviter de détruire des objets LVGL à l'intérieur des callbacks d'événements :

```mermaid
sequenceDiagram
    participant User as Événement utilisateur
    participant Screen as Écran
    participant CT as cleanup_timer (tir unique)
    participant TT as transition_timer (délai)
    participant NS as Écran suivant

    User->>Screen: relâchement du bouton
    Screen->>CT: lv_timer_create(cleanup_timer_cb)
    CT->>Screen: prepareForDestruction()
    CT->>TT: lv_timer_create(transition_timer_cb)
    TT->>NS: createScreen(target_type)
```

Les macros `ESP3D_TRANSITION_START`, `ESP3D_CLEANUP_TIMER_BODY` et `ESP3D_TRANSITION_TIMER_BODY` codent ce modèle de manière cohérente.

### Limitation de l'affichage de la position

Tous les écrans affichant la position machine/pièce appliquent une limitation de 250 ms par groupe ainsi qu'un minuteur de vidange pour rattraper les valeurs ignorées :

```
Subscription rate:  ~10 Hz per axis (6 axes = 60 callbacks/s)
Throttle gate:      250 ms per WPos group / 250 ms per MPos group
position_flush_timer: ~300 ms period, fires if any pending flag is set
```

Ceci est critique pour la réactivité de LVGL — des mises à jour non bridées déclencheraient 60 redessins par seconde.

---

## Dépendances

| Dépendance | Rôle |
|------------|------|
| `UI_Framework_&_Screens` → `cnc_shared` | GenericScreen, ListMenuScreen, FirmwareStatusComponent, PanelComponent, VirtualButtonsComponent |
| `Core_Platform_&_Infrastructure` | ESP3DValues, ESP3DSettings, ESP3DTranslationService |
| `CNC_Firmware_Integration` | esp3dGcodeHandler, ESP3DGCodeHandlerService (cible FluidNC) |
| LVGL (composant ESP-IDF) | Rendu de l'interface, minuteurs, événements |

---

## Documentation associée

- [fluidnc_module_connection_status.md](fluidnc_module_connection_status.md) — Détails du ConnectionStatusComponent
- [fluidnc_module_change_tool.md](fluidnc_module_change_tool.md) — Détails de l'écran de changement d'outil
- [fluidnc_module_files.md](fluidnc_module_files.md) — Détails de l'écran des fichiers
- [fluidnc_module_probe.md](fluidnc_module_probe.md) — Détails de l'écran de sonde


## Documents de conception (dépôt)

- [fluidnc](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/)
- [pibot_fluidnc_connection_comparison](https://github.com/luc-github/ESP3D-X/blob/main/docs/pibot_fluidnc_connection_comparison.md)
