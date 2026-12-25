---
title: "Module grblHAL"
---

# Module grblHAL

## Vue d'ensemble

Le `grblhal_module` est la couche d'intégration UI dédiée au **firmware CNC grblHAL**. Il se trouve sous `main/display/cnc/grblhal/` et fournit toute la logique d'écran, les composants et la gestion du protocole propres à grblHAL — par opposition à l'infrastructure CNC partagée dans `cnc_shared` ou aux écrans indépendants du firmware dans `common_screens`.

grblHAL est un contrôleur de mouvement CNC avancé en temps réel, dont les fonctions nécessitent un traitement UI spécialisé :
- Un **protocole de changement d'outil manuel** basé sur des octets temps propres à grblHAL (`0xA3`) et des états du firmware (`TOOL`)
- Un **listage plat des fichiers de la carte SD** via `$F` (récursif, chemins complets, aucun marqueur de répertoire)
- Un **mode de connexion PASSIF** (statut `R`) dans lequel la session distante a un accès en lecture seule parce qu'un autre client détient le jeton de contrôle
- Un **nommage étendu des axes** configurable via `$376` (schéma de renommage UVW)
- Une **détection de sonde déconnectée** via `|Pn:O` dans les rapports d'état

Ce module reproduit la structure de `grbl_module` et de `fluidnc_module`, chacun implémentant des variantes d'écran propres à un firmware par-dessus l'infrastructure partagée `cnc_shared` et le framework UI commun.

---

## Vue d'ensemble de l'architecture

```mermaid
graph TD
    subgraph grblhal_module["Module grblHAL (main/display/cnc/grblhal/)"]
        Router["Routeur d'écrans\nesp3d_screen_type.cpp\ncreateScreen()"]
        ConnStatus["Composant d'état de connexion\ncomponents/connection_status.h"]
        ChangeTool["Écran de changement d'outil\nscreens/change_tool_screen.cpp"]
        Files["Écran de fichiers\nscreens/files_screen.cpp"]
        Probe["Écran de sonde\nscreens/probe_screen.cpp"]
    end

    subgraph shared["CNC partagé (cnc_shared)"]
        MainScr["main_screen"]
        JogScr["jog_screen"]
        StatusScr["status_screen"]
        MacrosScr["macros_screen"]
        SettingsScr["settings_screen / settings_list_screen"]
        InfoScr["information_screen"]
        FirmwareStatus["FirmwareStatusComponent"]
    end

    subgraph common["Écrans communs"]
        InputScr["input_screen"]
        MsgBox["message_box_screen"]
        SplashScr["splash_screen"]
    end

    subgraph platform["Plateforme centrale"]
        Values["ESP3DValues\n(bus d'événements)"]
        GCodeHandler["esp3d_gcode_handler_service\n(cible grblHAL)"]
        UIManager["UIManager"]
    end

    Router -->|dirige vers| ChangeTool
    Router -->|dirige vers| Files
    Router -->|dirige vers| Probe
    Router -->|dirige vers| MainScr
    Router -->|dirige vers| JogScr
    Router -->|dirige vers| StatusScr
    Router -->|dirige vers| MacrosScr
    Router -->|dirige vers| SettingsScr

    ChangeTool --> ConnStatus
    ChangeTool --> FirmwareStatus
    Probe --> ConnStatus
    Probe --> FirmwareStatus

    ChangeTool -->|s'abonne à| Values
    Files -->|s'abonne à| Values
    Probe -->|s'abonne à| Values

    ChangeTool -->|sendGcode| GCodeHandler
    Files -->|sendGcode| GCodeHandler
    Probe -->|sendGcode| GCodeHandler

    ConnStatus -->|lit| Values
    UIManager -->|appelle| Router
```

---

## Composants du module

Le module est organisé en cinq sous-composants distincts :

| Sous-module | Fichier | Responsabilité |
|---|---|---|
| [Routeur d'écran](#routeur-décrans) | `screens/esp3d_screen_type.cpp` | Distributeur central `createScreen()` pour tous les types d'écran |
| [État de la connexion](#composant-détat-de-connexion) | `components/connection_status.h` | Indicateur de connexion cliquable avec support de l'état PASSIVE de grblHAL |
| [Écran de changement d'outil](#écran-de-changement-doutil) | `screens/change_tool_screen.cpp` | Changement d'outil M6 / M61Q avec machine à états complète du protocole grblHAL |
| [Écran de fichiers](#écran-de-fichiers) | `screens/files_screen.cpp` | Navigateur de carte SD utilisant la liste plate `$F` de grblHAL |
| [Écran de sonde](#écran-de-sonde) | `screens/probe_screen.cpp` | Séquence de sonde G38.2 multi-étapes avec application du décalage |

---

## Flux de navigation entre les écrans

```mermaid
flowchart LR
    Main["main_screen"] --> Jog["jog_screen"]
    Main --> Status["status_screen"]
    Main --> Settings["settings_screen"]
    Main --> Files["files_screen ★"]
    Main --> Macros["macros_screen"]

    Settings --> SettingsList["settings_list_screen"]
    Settings --> Info["information_screen"]

    Status --> ChangeTool["change_tool_screen ★"]
    Jog --> ChangeTool

    ChangeTool -->|probe prompt| Probe["probe_screen ★"]
    Probe -->|result returned| ChangeTool

    Files -->|run file| Status
    Files -->|confirm/delete| MsgBox["message_box_screen"]
    MsgBox -->|return| Files

    ChangeTool -->|numeric input| Input["input_screen"]
    Input -->|return| ChangeTool

    Probe -->|numeric input| Input
    Input -->|return| Probe

    style ChangeTool fill:#d4edda,stroke:#28a745
    style Files fill:#d4edda,stroke:#28a745
    style Probe fill:#d4edda,stroke:#28a745
```

> ★ = écrans propres à grblHAL. Tous les autres écrans sont partagés via `cnc_shared` ou `common_screens`.

---

## Routeur d'écrans

**Fichier :** `main/display/cnc/grblhal/screens/esp3d_screen_type.cpp`  
**Documentation détaillée :** [grblhal_module_screen_router.md](grblhal_module_screen_router.md)

L'unique fonction `createScreen(ESP3DScreenType)` du module est le **seul point d'entrée** pour toutes les transitions d'écran au sein de la cible firmware grblHAL. Elle est appelée par tous les callbacks de transition basés sur un minuteur, dans tout le système.

**Comportements clés :**
- Achemine vers `mainScreen::create()`, `filesScreen::create()`, `probeScreen::create()`, `changeToolScreen::create()` et tous les écrans partagés
- Compile conditionnellement les écrans spécifiques au transport (`scan_bt`, `wifi_scan`, `server_scan`, `output_selection`) en fonction des drapeaux de compilation
- Revient à `mainScreen::create()` pour les types d'écran inconnus
- Gère l'écran `connection_status` avec une cible de retour préconfigurée `ESP3DScreenType::settings`

---

## Composant d'état de connexion

**Fichier :** `main/display/cnc/grblhal/components/connection_status.h`  
**Documentation détaillée :** [grblhal_module_connection_status.md](grblhal_module_connection_status.md)

Le `ConnectionStatusComponent` est un widget superposé cliquable affiché sur tous les écrans CNC de grblHAL. Il affiche une icône de connexion qui reflète l'état actuel du transport et du serveur, et navigue vers `connection_status_screen` au clic.

**États de connexion propres à grblHAL :**

| Caractère de statut | Signification |
|---|---|
| `?` | Déconnecté / non connecté |
| `A` | Échec de l'authentification |
| `T` | Connexion (poignée de main du transport ou du serveur en cours) |
| `C` | Connecté — contrôle complet |
| `R` | Connecté — **lecture seule** (grblHAL PASSIVE : jeton détenu par un autre client) |
| `.` | Radio désactivée |

L'état `R` (PASSIVE) est propre à grblHAL : il signale qu'un autre client détient actuellement le jeton de contrôle, ce qui rend le boîtier de commande en lecture seule. Cet état est absent des variantes grbl et fluidnc.

```mermaid
stateDiagram-v2
    [*] --> Disconnected : initial
    Disconnected --> Connecting : démarrage du transport
    Connecting --> Connected : acquittement du serveur
    Connecting --> AuthFailed : identifiants invalides
    Connected --> ReadOnly : grblHAL PASSIVE\n(jeton détenu par un autre client)
    ReadOnly --> Connected : jeton libéré
    Connected --> Disconnected : liaison perdue
    AuthFailed --> Disconnected : nouvelle tentative
```

---

## Écran de changement d'outil

**Fichier :** `main/display/cnc/grblhal/screens/change_tool_screen.cpp` **Documentation détaillée :** [grblhal_module_change_tool.md](grblhal_module_change_tool.md)

L'écran de changement d'outil implémente le **protocole de changement d'outil manuel** de grblHAL (`T<n> M6`) et la commande instantanée **définir l'outil courant** (`M61Q<n>`). Il expose un panneau à deux éléments (bascule de mode + sélecteur d'outil cible) et une barre virtuelle à 3 boutons qui s'adapte dynamiquement à l'état courant du protocole.

### Modes de changement d'outil

| Mode | Commande | Description |
|---|---|---|
| **SET** (par défaut) | `M61Q<n>` | Définit le numéro d'outil actuel sans mouvement (instantané) |
| **CHANGE** | `$341` puis `T<n> M6` | Changement d'outil manuel complet grblHAL : lecture du mode `$341`, la machine se déplace vers la position de changement, l'état de l'outil est acquitté automatiquement par le gestionnaire, l'utilisateur installe l'outil (+ `$TPW` dans les modes 1-2 de `$341`), puis reprend |

### Machine à états du protocole de changement d'outil grblHAL

```mermaid
stateDiagram-v2
    [*] --> IDLE
    IDLE --> CHECKING_MODE : $341 sent\n(CHANGE mode)
    IDLE --> SUCCESS : M61Q&#60;n&#62; sent\n(SET mode)
    CHECKING_MODE --> MOVING_TO_CHANGE : $341 0-3 / unknown\nT&#60;n&#62; M6 sent
    CHECKING_MODE --> FAILED : $341 = 4 (M6 ignored)
    MOVING_TO_CHANGE --> WAITING_USER : firmware enters "TOOL" state\n(handler acks 0xA3)
    WAITING_USER --> PROBING : user requests $TPW\n(tool setter probe, $341 1/2)
    WAITING_USER --> COMPLETING : user sends ~ (cycle start)
    PROBING --> WAITING_USER : $TPW probe done\n(TOOL state re-entered)
    COMPLETING --> SUCCESS : firmware returns to IDLE

    MOVING_TO_CHANGE --> FAILED : timeout / ALARM
    MOVING_TO_CHANGE --> CANCELLED : user cancels
    PROBING --> FAILED : ALARM / timeout
    COMPLETING --> FAILED : timeout / ALARM
    SUCCESS --> IDLE : new cycle
    FAILED --> IDLE : reset
    CANCELLED --> IDLE : reset
```

### Disposition des boutons virtuels par état

| État | Bouton 0 (gauche) | Bouton 1 (centre) | Bouton 2 (droite) |
|---|---|---|---|
| IDLE / SUCCESS / FAILED | OK (navigation par encodeur) | START (si valide) | BACK |
| CHECKING_MODE / MOVING_TO_CHANGE | — | CANCEL | — |
| WAITING_USER | $TPW (sonde, `$341` 1/2 ou inconnu) | FINISH (~) | — |
| PROBING | — | CANCEL | — |
| COMPLETING | — | CANCEL | — |

Annulation / délai dépassé / alarme : réinitialisation logicielle (sauf après une alarme), alarme signalée sans `M61Q`, puis une fois en état Idle, `$G` est relue et `M61Q<previous>` n'est envoyé que si le numéro d'outil a changé. Voir [grblhal_module_change_tool](grblhal_module_change_tool.md).

Après un `M61Q` réussi, une **invite de sonde** apparaît et demande à l'utilisateur s'il souhaite ouvrir l'écran de sonde (touché Z de pièce avec `G38.2`, machine à l'état Idle — et non `$TPW`, qui n'est valide que pendant l'état Tool) ou l'ignorer. La navigation vers l'écran de sonde définit `probeScreen::setReturnScreen(change_tool)` et le résultat est consommé à la nouvelle entrée via `handleProbeScreenReturn()`.

---

## Écran de fichiers

**Fichier :** `main/display/cnc/grblhal/screens/files_screen.cpp`  
**Documentation détaillée :** [grblhal_module_files.md](grblhal_module_files.md)

L'écran de fichiers fournit un navigateur de carte SD adapté au protocole de listage plat de fichiers de grblHAL. Contrairement à l'interrogation par répertoire (utilisée par d'autres firmwares), grblHAL renvoie **tous les fichiers de manière récursive en une seule réponse `$F`** avec des chemins absolus complets.

### Protocole de carte SD de grblHAL

| Commande | Objectif |
|---|---|
| `$F` | Lister tous les fichiers CNC de manière récursive (plat, aucune entrée `[DIR:]`) |
| `$F=<path>` | Exécuter un fichier |
| `$FD=<path>` | Supprimer un fichier |

**Aucune commande de renommage** n'existe dans grblHAL. L'interrupteur matériel à 4 positions se mappe ainsi : Exécuter / Macro / Supprimer / Exécuter (la position 3 répète Exécuter au lieu de Renommer).

### Architecture du listage de fichiers

```mermaid
flowchart TD
    A["Commande $F envoyée"] --> B["grblHAL envoie une liste plate\n[FILE:/path/name.gcode|SIZE:n]"]
    B --> C["Callback onFileEntryUpdate()\npar ligne reçue"]
    C --> D["process_listing_line()\nliste maîtresse all_files_ remplie"]
    D --> E{"marqueur de fin ?\n[FILE_LIST_END]"}
    E -->|Non| C
    E -->|Oui| F["finalize_listing()\nbuild_current_view()"]
    F --> G["display_file_list()\naffiche ListMenuScreen"]

    H["L'utilisateur navigue dans les répertoires"] --> I["get_parent_path() / append_to_path()"]
    I --> F

    J["Minuteur de surveillance (intervalle de 1 s)"] -->|"blocage de 10 s"| K["Délai dépassé : affiche une erreur"]
```

**Décisions de conception clés :**
- La liste maîtresse plate `all_files_` est construite une fois par analyse et persiste à travers les transitions d'écran (survit aux boîtes de dialogue)
- La navigation dans les répertoires est **purement locale** — aucun nouveau balayage par répertoire n'est nécessaire
- La sentinelle `[FILE_LIST_END]` est synthétisée par le gestionnaire gcode de grblHAL sur la réponse `ok` terminale
- Garde-fou mémoire : la collecte s'arrête si le tas libre descend sous 30 KB

### Modes d'action sur les fichiers (contrôle par interrupteur)

| Position de l'interrupteur | Action | Icône |
|---|---|---|
| 0 | Exécuter le fichier (`$F=<path>`) | Drive |
| 1 | Activer/désactiver le tag de macro (côté boîtier de commande) | Robot |
| 2 | Supprimer le fichier (`$FD=<path>`) | Trash |
| 3 | Exécuter à nouveau le fichier (pas de renommage dans grblHAL) | Drive |

## Écran de sonde

**Fichier:** `main/display/cnc/grblhal/screens/probe_screen.cpp`  
**Docs détaillées:** [grblhal_module_probe.md](grblhal_module_probe.md)

L'écran de sonde exécute une **séquence de sonde CNC en 4 étapes** à l'aide de commandes G-code standard prises en charge par grblHAL. Il prend en charge jusqu'à 6 axes (X/Y/Z/A/B/C) avec une dénomination des axes configurable via le paramètre `$376` de grblHAL (renommage UVW).

### Machine à états de la séquence de sonde

```mermaid
stateDiagram-v2
    [*] --> IDLE : l'écran s'ouvre
    IDLE --> PRE_CHECK : l'utilisateur appuie sur START
    PRE_CHECK --> SEEK : le firmware confirme IDLE\n(réponse à la requête ?)
    SEEK --> RETRACT : [PRB:...:1] contact détecté
    SEEK --> FAILED : [PRB:...:0] pas de contact / délai dépassé
    RETRACT --> FEED : le firmware revient à IDLE
    FEED --> APPLY_OFFSET : [PRB:...:1] contact précis
    FEED --> FAILED : [PRB:...:0] pas de contact / délai dépassé
    APPLY_OFFSET --> SUCCESS : le firmware revient à IDLE

    SEEK --> CANCELLED : l'utilisateur appuie sur STOP
    RETRACT --> CANCELLED : l'utilisateur appuie sur STOP
    FEED --> CANCELLED : l'utilisateur appuie sur STOP
    APPLY_OFFSET --> CANCELLED : l'utilisateur appuie sur STOP

    PRE_CHECK --> FAILED : ALARM / état d'erreur
    SEEK --> FAILED : ALARM
    RETRACT --> FAILED : ALARM
    FEED --> FAILED : ALARM
    APPLY_OFFSET --> FAILED : ALARM

    SUCCESS --> IDLE : nouvelle sonde
    FAILED --> IDLE : réessayer
    CANCELLED --> IDLE : réessayer
```

### Commandes G-code par étape

| Étape | G-code envoyé | Description |
|---|---|---|
| PRE_CHECK | `?` (octet temps réel) | Interroge l'état de la machine — doit être IDLE pour continuer |
| SEEK | `G91 G38.2 <axis><max_travel> F<feedrate>` | Sonde rapide, première passe |
| RETRACT | `G91 G1 <axis><retract> F200` | Recul depuis le point de contact |
| FEED | `G91 G38.2 <axis><max_travel> F<feedrate/2>` | Sonde lente et précise, deuxième passe |
| APPLY_OFFSET | `G10 L20 P0 <axis><offset>` | Définit l'origine des coordonnées de pièce |

### Paramètres de sonde (par axe)

Chaque axe possède ses propres paramètres de sonde configurables, modifiables via le PanelComponent :

| Paramètre | Libellé | Défaut (Z) | Description |
|---|---|---|---|
| Décalage | `O:` | 10.0 mm | Longueur d'outil / décalage de surface appliqué après contact |
| Course max. | `T:` | −50.0 mm | Course maximale de la sonde (négative = vers le bas pour Z) |
| Retrait | `R:` | 3.0 mm | Distance de recul avant le deuxième passage |
| Vitesse d'avance | `F:` | 200 mm/min | Vitesse de sonde du premier passage (deuxième passage = F/2) |

### Comportement multi-axes et interrupteur

```mermaid
graph LR
    Switch["Hardware Switch\n(4 positions)"] -->|pos 0| X["Axis X"]
    Switch -->|pos 1| Y["Axis Y"]
    Switch -->|pos 2| Z["Axis Z"]
    Switch -->|"pos 3 (≤3 axes)"| Lock["User Lock (toggle)"]
    Switch -->|"pos 3 (≥4 axes)"| ExtAxis["Extended Axis\nA / B / C"]
    ExtAxis -->|btnAxe tap| NextAxis["Cycles A → B → C → A"]
```

L'écran de sonde est également appelable depuis l'[écran de changement d'outil](#écran-de-changement-doutil) dans le cadre du workflow de sonde post-changement `M61Q`. Les résultats sont communiqués en retour via `probeScreen::getResult()` / `setReturnScreen()`.

---

## Dépendances principales

```mermaid
graph LR
    grblhal_module --> cnc_shared["cnc_shared\n(main, jog, status, macros,\nécrans de paramètres)"]
    grblhal_module --> common_screens["common_screens\n(input_screen, message_box,\nconnection_status_screen)"]
    grblhal_module --> ui_core["ui_core\n(UIManager, ThemeStyles,\nResources)"]
    grblhal_module --> values["ESP3DValues\n(bus d'événements observable)"]
    grblhal_module --> gcode_target["Intégration firmware CNC\n(cible cnc_grblhal :\nesp3d_gcode_handler_service)"]
    grblhal_module --> ui_components["ui_components\n(PanelComponent,\nGenericScreen, ListMenuScreen,\nVirtualButtonsComponent)"]
```

| Dépendance | Rôle |
|---|---|
| `cnc_shared` | Écrans CNC partagés (main, jog, status, macros, settings) |
| `common_screens` | Boîtes de dialogue modales (input, message box), écrans de scan réseau |
| `ui_core` | UIManager, jetons de thème, chargement des ressources |
| `ui_components` | PanelComponent, GenericScreen, ListMenuScreen |
| `CNC_Firmware_Integration / cnc_grblhal` | Gestionnaire gcode grblHAL, PositionData, FirmwareMessage |
| `ESP3DValues` | État système observable : firmware_status, parser_state, positions, probe_status, pin_states |
| `translations` | Chaînes localisées pour tous les textes de l'interface web |

---

## Comparaison avec les modules grbl et FluidNC

| Fonctionnalité | grblHAL | grbl | FluidNC |
|---|---|---|---|
| Protocole de changement d'outil | `$341` + `T<n> M6` + acquittement `0xA3` automatique + `$TPW` | — | `M6T<n>` (commande unique) |
| Définir l'outil actuel | `M61Q<n>` | — | — |
| Liste des fichiers | `$F` plat (tous les fichiers, chemins complets) | `$F` par répertoire | Par répertoire via les entrées du firmware |
| Suppression de fichier | `$FD=<path>` | `$FD=<path>` | Commande du firmware |
| Renommage de fichier | ❌ Non pris en charge | ❌ Non pris en charge | ✅ Pris en charge |
| Marqueur de fin SD | `[FILE_LIST_END]` (synthétisé) | Piloté par le firmware | Piloté par le firmware |
| Mode PASSIVE / lecture seule | ✅ État `R` | ❌ | ❌ |
| Détection de sonde déconnectée | ✅ Indicateur `\|Pn:O` | ❌ | ❌ |
| Renommage des axes UVW (`$376`) | ✅ | ❌ | ❌ |

---

## Documentation des sous-modules

- [grblhal_module_screen_router.md](grblhal_module_screen_router.md) — Distributeur centralisé de création d'écrans
- [grblhal_module_connection_status.md](grblhal_module_connection_status.md) — Composant d'état de connexion avec mode PASSIVE
- [grblhal_module_change_tool.md](grblhal_module_change_tool.md) — Protocole de changement d'outil M6/M61Q et machine à états
- [grblhal_module_files.md](grblhal_module_files.md) — Navigateur de fichiers carte SD avec liste `$F` plate
- [grblhal_module_probe.md](grblhal_module_probe.md) — Séquence de sonde multi-étapes G38.2


## Documents de conception (dépôt)

- [grblhal](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/)
- [grblHAL_pendant_connection_flow](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/grblHAL_pendant_connection_flow.md)
