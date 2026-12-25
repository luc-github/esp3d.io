---
title: "Module GRBL"
---

# Module GRBL

## Aperçu

Le `grbl_module` est la **couche d'interface spécifique au firmware GRBL** du boîtier de commande Pibot CNC. Il fournit un ensemble complet d'écrans LVGL, un composant de superposition d'état de connexion et un routeur d'écrans centralisé — le tout optimisé pour le protocole classique de contrôleur CNC GRBL (ni FluidNC, ni grblHAL).

Ses responsabilités sont :

- Analyser et réagir aux rapports d'état GRBL (`<Idle|MPos:…>`, `[PRB:…]`, `error:…`, etc.) via les abonnements `ESP3DValues`
- Afficher l'état réel de la machine (positions, statut du firmware, état des broches)
- Permettre à l'opérateur d'interagir avec la machine : changements d'outil, sondage, streaming de fichiers, paramètres
- Acheminer chaque demande de création d'écran vers la fonction `create()` appropriée grâce à un unique dispatcher `createScreen()`

Le module se trouve dans `main/display/cnc/grbl/` et n'est compilé que lorsque la cible CNC GRBL est sélectionnée dans le système de compilation.

---

## Aperçu de l'architecture

```mermaid
graph TD
    subgraph grbl_module["Module GRBL - main/display/cnc/grbl/"]
        router["Routeur d'écrans\nesp3d_screen_type.cpp\ncreateScreen()"]

        subgraph screens["Écrans"]
            change_tool["Écran changeTool"]
            files["Écran files"]
            probe["Écran probe"]
            shared_screens["Écrans partagés\n(main, jog, status,\nsettings, macros, …)"]
        end

        subgraph components_grbl["Composants GRBL"]
            conn_status["Composant\nd'état de connexion"]
        end
    end

    subgraph shared_cnc["Écrans CNC partagés\nmain/display/cnc/screens/"]
        jog_s["Jog"]
        status_s["Status"]
        main_s["Main"]
        settings_s["Settings"]
        macros_s["Macros"]
    end

    subgraph infra["Infrastructure principale"]
        values["ESP3DValues\n(observables)"]
        gcode_host["GCode Host\ngcodeHostService"]
        gcode_handler["GRBL GCode\nHandler"]
        globalfs["GlobalFS\n(SD du boîtier de commande)"]
        ui_mgr["UIManager"]
    end

    router --> change_tool
    router --> files
    router --> probe
    router --> shared_screens
    shared_screens --> shared_cnc

    change_tool --> conn_status
    probe --> conn_status

    change_tool --> values
    files --> values
    probe --> values

    change_tool --> gcode_handler
    files --> gcode_host
    probe --> gcode_handler

    files --> globalfs

    router --> ui_mgr
```

### Contraintes architecturales clés

| Contrainte | Détail |
|---|---|
| **LVGL mono-thread** | Toutes les opérations de l'interface s'exécutent sur le Core 1. Aucun appel LVGL depuis les tâches de scan FreeRTOS. |
| **Transitions d'écran via timer** | La destruction et la création utilisent `lv_timer_create` afin d'éviter de détruire des objets à l'intérieur des callbacks d'événements (macro `ESP3D_TRANSITION_TIMER_BODY`). |
| **Mise à jour des valeurs via abonnements** | Les écrans s'abonnent aux observables `ESP3DValues` ; les callbacks sont dispatchés par le gestionnaire GCode GRBL sur le thread LVGL. |
| **Sécurité mémoire** | Toutes les allocations de tas utilisent `std::nothrow` avec des vérifications explicites de `nullptr`. Les paramètres de sonde sont stockés dans une `std::map` avec un garde statique par écran. |
| **Annulation coopérative** | La tâche de scan SD asynchrone vérifie un drapeau `scan_cancel_requested` dans sa boucle `readdir` — elle n'est jamais tuée de force. |

---

## Composants du module

### 1. Routeur d'écran

**File:** `main/display/cnc/grbl/screens/esp3d_screen_type.cpp`

Un unique dispatcher `createScreen(ESP3DScreenType)` qui associe chaque valeur de l'enum `ESP3DScreenType` à la fonction `create()` correspondante. C'est le **seul point d'entrée** pour la navigation entre les écrans au sein du module GRBL, et il applique des gardes de fonctionnalité à la compilation (`ESP3D_WIFI_FEATURE`, `ESP3D_BT_SERIAL_FEATURE`, etc.) afin que les types d'écran non utilisés soient exclus du binaire.

→ See [grbl_module_screen_router.md](grbl_module_screen_router.md)

---

### 2. Composant d'état de connexion

**File:** `main/display/cnc/grbl/components/connection_status.h`

Un widget LVGL léger en superposition, placé dans le coin supérieur droit de tout écran ayant besoin d'un retour sur l'état de la connexion. Il s'abonne aux observables `server_status` et `transport_status`, déduit une icône visuelle des codes de statut à deux caractères, et ouvre `connection_status_screen` au clic.

| Caractère | Signification |
|---|---|
| `?` | Déconnecté / non connecté |
| `A` | Échec de l'authentification |
| `T` | Connexion (transport ou poignée de main serveur) |
| `C` | Connecté — contrôle CNC complet actif |
| `.` | Radio désactivée |

→ See [grbl_module_connection_status.md](grbl_module_connection_status.md)

---

### 3. Écran de changement d'outil

**File:** `main/display/cnc/grbl/screens/change_tool_screen.cpp`

Interface opérateur pour les changements d'outils CNC. Prend en charge deux modes :

- **Mode SET (M61Q)** — définit immédiatement le numéro d'outil courant dans le firmware, sans mouvement.
- **Mode CHANGE (M6T)** — changement d'outil entièrement automatisé via la macro FluidNC `atc_manual` (déplacement vers la position de changement → pause permettant à l'opérateur d'installer l'outil → sonde en avance lente).

Après un M61Q, l'opérateur peut effectuer une étape de sonde optionnelle grâce à un bouton **Probe** intégré qui transmet la main à l'écran de sonde puis renvoie le résultat.

State machine: `IDLE → MOVING_TO_CHANGE → WAITING_USER → PROBING → SUCCESS / FAILED / CANCELLED`

→ See [grbl_module_change_tool.md](grbl_module_change_tool.md)

---

### 4. Écran Fichiers

**File:** `main/display/cnc/grbl/screens/files_screen.cpp`

Navigateur de fichiers pour la **carte SD du boîtier de commande local** (GRBL n'a pas de SD côté firmware). Fonctions principales :

- **Analyse de répertoire asynchrone** (tâche FreeRTOS) qui maintient l'animation du spinner LVGL pendant la lecture de la carte SD — aucun appel LVGL dans la tâche, aucun appel au système de fichiers dans le thread LVGL.
- **Quatre modes d'action sur les fichiers** (Process/Macro/Rename/Delete) alternés via un interrupteur matériel ou un appui tactile sur le pied de page.
- **Streaming de travaux** via `gcodeHostService.addStream()` — l'hôte GCode envoie les lignes en utilisant le contrôle de flux `ok` au contrôleur GRBL connecté.
- Prend en charge le filtrage par extension de fichier, le marquage de macros via `MacroManager`, le renommage et la suppression.
- Mécanisme de redirection : après le lancement d'un travail, l'écran passe à l'écran État via un minuteur différé.

→ See [grbl_module_files.md](grbl_module_files.md)

---

### 5. Écran de sonde

**File:** `main/display/cnc/grbl/screens/probe_screen.cpp`

Interface de sonde CNC avec une **machine à états en quatre étapes** :

`PRE_CHECK → SEEK → RETRACT → FEED → APPLY_OFFSET`

Les paramètres configurables par l'opérateur pour chaque axe (décalage, course maximale, distance de rétractation, vitesse d'avance) sont stockés dans un `std::map` statique persistant à travers les recréations de l'écran et édités via l'`inputScreen` partagé. Prend en charge jusqu'à 6 axes (X Y Z A B C), la détection de déconnexion de la sonde grblHAL `|Pn:O`, des indicateurs de broche en temps réel et un calcul dynamique des délais d'attente.

→ See [grbl_module_probe.md](grbl_module_probe.md)

---

## Flux de données : cycle de vie de l'écran

```mermaid
sequenceDiagram
    participant Op as Operator
    participant Router as createScreen()
    participant Screen as GrblScreen::create()
    participant Values as ESP3DValues
    participant Handler as GRBL GCode Handler

    Op->>Router: navigate (button / back / menu)
    Router->>Screen: create()
    Screen->>Screen: Allocate LVGL objects
    Screen->>Values: subscribe(firmware_status, positions, …)

    loop Real-time updates
        Handler-->>Values: update(value, idx)
        Values-->>Screen: callback(idx, value, action)
        Screen->>Screen: Update labels / drive state machine
    end

    Op->>Screen: button / encoder
    Screen->>Handler: sendGcode(cmd)

    Op->>Screen: Back
    Screen->>Screen: prepareForDestruction()
    Screen->>Values: unsubscribe(all)
    Screen-->>Router: createScreen(RETURN_SCREEN) [via lv_timer]
```

---

## Flux de données : limitation de l'affichage de position

Tous les écrans GRBL qui affichent MPos/WPos appliquent un mécanisme de limitation partagé (intervalle minimal de 250 ms) afin d'éviter de saturer le thread LVGL avec des mises à jour de position à 10 Hz provenant du contrôleur GRBL :

```mermaid
flowchart TD
    A["Callback on_positions_update\n(abonnement ESP3DValues)"] --> B{Temps écoulé < 250 ms ?}
    B -- oui --> C["Définir l'indicateur en attente\n(wpos_pending / mpos_pending)\nStocker la dernière valeur"]
    B -- non --> D["Mettre à jour le(s) libellé(s) immédiatement\nRéinitialiser l'indicateur en attente\nEnregistrer l'horodatage"]
    C --> E["position_flush_timer_cb\nse déclenche toutes les 300 ms"]
    E --> F{Un indicateur en attente est-il défini ?}
    F -- oui --> G["Lire tous les axes depuis\nle store ESP3DValues\nMettre à jour tous les libellés de position\nRéinitialiser les indicateurs"]
    F -- non --> H["Aucune action"]
```

---

## Modèle d'analyse SD asynchrone (écran Fichiers)

L'écran Fichiers utilise un modèle de propriété à deux couches strict afin de maintenir la sécurité des threads entre la tâche d'analyse FreeRTOS et le thread UI LVGL :

```mermaid
sequenceDiagram
    participant LVGL as LVGL Task (Core 1)
    participant Task as Scan Task (FreeRTOS)
    participant SD as GlobalFS / SD

    LVGL->>Task: xTaskCreate(file_scan_task)
    LVGL->>LVGL: Show spinner, start scan_check_timer

    loop Directory scan
        Task->>SD: readdir()
        Task->>Task: Append to staging_entries_
        Task->>Task: Check scan_cancel_requested flag
    end

    Task->>Task: Set scan_completed = true
    Task->>Task: vTaskDelete(self)

    LVGL->>LVGL: scan_check_timer_cb polls scan_completed
    LVGL->>LVGL: Copy staging_entries_ → entries_
    LVGL->>LVGL: Rebuild file list UI
    LVGL->>LVGL: Delete scan_check_timer
```

**Règle** : la tâche de scan **n'appelle jamais** de fonction `lv_*`. Le timer LVGL **n'appelle jamais** de fonction de système de fichiers.

---

## Relations avec les autres modules

| Module | Relation |
|---|---|
| **fluidnc_module** | Module frère pour le firmware FluidNC ; structure d'écrans identique, GCode handler différent |
| **grblhal_module** | Module frère pour le firmware grblHAL ; ajoute les axes UVW, la dénomination `$376`, la détection de sonde `|Pn:O` |
| **UI Framework & Screens** | Module parent ; fournit `GenericScreen`, `ListMenuScreen`, `UIManager`, les écrans CNC partagés (main, jog, status, settings, macros) |
| **CNC Firmware Integration** | `ESP3DGCodeHandlerService` (cible GRBL) analyse les réponses du contrôleur et transmet les valeurs à `ESP3DValues` ; `gcodeHostService` diffuse les fichiers GCode |
| **Core Platform & Infrastructure** | Système observable `ESP3DValues`, `ESP3DSettings` (NVS), macros de journalisation |
| **Storage & Configuration** | `GlobalFileSystem` utilisé par l'écran files pour le listage SD, le renommage et la suppression |

---

## Index de la documentation des sous-modules

| Sous-module | Description | Fichier |
|---|---|---|
| Routeur d'écrans | Dispatcher `createScreen()` centralisé pour tous les écrans GRBL | [grbl_module_screen_router.md](grbl_module_screen_router.md) |
| Composant état de connexion | Widget de superposition suivant l'état de la connexion, avec ouverture au clic | [grbl_module_connection_status.md](grbl_module_connection_status.md) |
| Écran de changement d'outil | Changement d'outil M6T / M61Q avec machine à états et sonde optionnelle | [grbl_module_change_tool.md](grbl_module_change_tool.md) |
| Écran files | Explorateur de fichiers SD du boîtier de commande avec scan asynchrone et streaming de travaux GCode | [grbl_module_files.md](grbl_module_files.md) |
| Écran de sondage | Séquence de sondage CNC en 4 étapes avec des paramètres par axe et des indicateurs de broche | [grbl_module_probe.md](grbl_module_probe.md) |


## Documents de conception (dépôt)

- [fluidnc](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/)
