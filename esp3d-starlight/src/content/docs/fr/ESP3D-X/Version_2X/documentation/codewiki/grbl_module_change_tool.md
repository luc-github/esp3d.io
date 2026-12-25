---
title: "grbl_module_change_tool"
---

# grbl_module_change_tool

## Introduction

Le module `grbl_module_change_tool` implémente l'**écran de changement d'outil** pour la cible firmware grbl CNC. Il fournit un parcours utilisateur complet pour gérer les changements d'outils sur une machine CNC pilotée par grbl, avec deux modes de fonctionnement distincts : un **CHANGE** physique (M6T) qui met le firmware en pause afin que l'opérateur puisse remplacer physiquement l'outil de coupe, et un **SET** logique (M61Q) qui met à jour le numéro d'outil actif dans l'état du firmware sans déplacer la machine.

L'écran est piloté par LVGL, s'exécute sur le Core 1 et suit les mêmes motifs de transition et de cycle de vie basés sur un timer, en toute sécurité, utilisés dans le reste de l'interface du boîtier de commande. Il s'abonne au système observable `ESP3DValues` pour l'état du firmware, l'état du parser et les positions en direct de la machine ; toutes les mises à jour sont validées quant à leur changement avant d'agir sur les objets LVGL.

**Fichier source :** `main/display/cnc/grbl/screens/change_tool_screen.cpp`  
**Enumération du type d'écran :** `ESP3DScreenType::change_tool`

---

## Architecture

### Position du module dans le système

```mermaid
graph TD
    A[grbl_module_screen_router<br/>esp3d_screen_type.cpp] -->|"createScreen()"| B[grbl_module_change_tool<br/>change_tool_screen.cpp]
    B -->|naviguer vers| C[grbl_module_probe<br/>probe_screen.cpp]
    C -->|setReturnScreen / résultat| B
    B -->|naviguer vers l'écran précédent| D[main_screen]
    B -.->|superposition facultative| E[grbl_module_connection_status<br/>ConnectionStatusComponent]
    B -.->|superposition facultative| F[cnc_shared / firmware_status<br/>FirmwareStatusComponent]
    B -->|commandes GCode| G[CNC_Firmware_Integration<br/>esp3d_gcode_host_service]
    H[Core_Platform / ESP3DValues] -->|abonnements| B
```

L'écran est enregistré dans le routeur d'écrans grbl ([grbl_module_screen_router](grbl_module_screen_router.md)) alongside tous les autres écrans cibles grbl. Lorsque le routeur reçoit `ESP3DScreenType::change_tool`, il délègue à `changeToolScreen::create()`.

---

## Structure du composant

```mermaid
graph LR
    subgraph grbl_module_change_tool
        CT[changeToolScreen namespace]
        ST[ToolChangeState enum]
        TM[ToolChangeMode enum]
        PC[PanelComponent<br/>tool selector header]
        PD[Position Display<br/>WPos / MPos]
        SB[Status Bar]
        FS[FirmwareStatusComponent overlay]
        CS[ConnectionStatusComponent overlay]
    end

    CT --> ST
    CT --> TM
    CT --> PC
    CT --> PD
    CT --> SB
    CT --> FS
    CT --> CS
```

| Composant | Rôle |
|-----------|------|
| `ToolChangeState` | Machine à états interne — pilote le libellé de l'UI, les libellés des boutons et les actions autorisées |
| `ToolChangeMode` | Sélectionne le GCode à envoyer — CHANGE (`M6 T<n>`) ou SET (`M61 Q<n>`) |
| `PanelComponent` | En-tête interactif affichant les champs **Mode** et **Target tool** ; l'encodeur navigue/édite |
| Affichage des positions | Affichage en direct sur deux lignes de la position de travail (WPos) et de la position machine (MPos) par axe |
| Barre d'état | Zone de texte sur une seule ligne reflétant le message d'état actuel |
| `FirmwareStatusComponent` | Superposition facultative — affiche l'état alarme/occupé du firmware ; partagée entre les écrans CNC |
| `ConnectionStatusComponent` | Superposition facultative — affiche la santé du lien de transport ; accessible par un appui pour ouvrir l'écran d'état de connexion |

---

## Machine à états

Le cycle de vie du changement d'outils est modélisé comme une machine à états explicite. L'état actuel détermine les actions exposées par le bouton central (Start / Resume / Cancel) et si le panneau et le bouton de retour sont accessibles.

```mermaid
stateDiagram-v2
    [*] --> IDLE : create() - firmware IDLE

    IDLE --> MOVING_TO_CHANGE : Button1 mode CHANGE\nM6 T cible envoyé
    IDLE --> SUCCESS : Button1 mode SET\nM61 Q cible envoyé

    MOVING_TO_CHANGE --> WAITING_USER : statut firmware HOLD\npause de changement d'outil
    MOVING_TO_CHANGE --> FAILED : ALARM ou délai dépassé

    WAITING_USER --> PROBING : Button1 RESUME\nGRBL_RT_CYCLE_START envoyé
    WAITING_USER --> CANCELLED : Button1 CANCEL\nfeed-hold + reset

    PROBING --> SUCCESS : statut firmware IDLE\ncurrent_tool = target_tool
    PROBING --> FAILED : ALARM ou délai dépassé

    CANCELLED --> IDLE : le firmware revient à IDLE
    FAILED --> IDLE : le firmware revient à IDLE\nHOLD vers IDLE ou erreur vers IDLE
    SUCCESS --> IDLE : l'utilisateur modifie la cible suivante\nou revient sur l'écran
```

### Référence des états

| État | Signification | Libellé du bouton central |
|-------|---------|---------------------|
| `IDLE` | Prêt à démarrer | **Start** |
| `MOVING_TO_CHANGE` | Commande M6 envoyée ; le firmware se déplace vers la position de changement | **Cancel** |
| `WAITING_USER` | Firmware en pause (HOLD) ; l'opérateur change l'outil manuellement | **Resume** |
| `PROBING` | Le firmware mesure la longueur d'outil après la reprise | **Cancel** |
| `SUCCESS` | Changement d'outil confirmé ; `current_tool` mis à jour | **Start** (changement suivant) |
| `FAILED` | Erreur, alarme, délai dépassé ou même outil détecté | **Start** (réessayer) |
| `CANCELLED` | Annulé par l'utilisateur ; le firmware est en cours de réinitialisation | *(désactivé)* |

---

## Modes de changement d'outil

```mermaid
flowchart LR
    subgraph CHANGE_mode["CHANGE mode (M6)"]
        C1[Select target T n] --> C2[Press Start]
        C2 --> C3[Send M6 T n]
        C3 --> C4[Firmware moves to\ntool change position]
        C4 --> C5[Firmware HOLD\nSwap tool physically]
        C5 --> C6[Press Resume]
        C6 --> C7[Firmware probes\ntool length]
        C7 --> C8[Success - T n active]
    end

    subgraph SET_mode["SET mode (M61)"]
        S1[Select target T n] --> S2[Press Start]
        S2 --> S3[Send M61 Q n]
        S3 --> S4[Firmware updates\ncurrent tool - no move]
        S4 --> S5[Optional: probe prompt]
    end
```

Le mode actif est basculé en appuyant sur **OK (Button 0)** lorsque l'élément de panneau **Mode** est focalisé.

---

## Disposition des boutons

L'écran utilise trois boutons matériels/virtuels mappés sur `GenericScreen` :

| Bouton | ID physique | Libellé normal | Comportement contextuel |
|--------|-------------|----------------|-------------------------|
| **OK** | Button 0 | Icône OK | Bascule le champ Mode OU active/désactive l'édition par l'encodeur sur le champ Target |
| **Change / Action** | Button 1 | Icône Change | Start / Resume / Cancel selon `current_state` |
| **Back** | Button 2 | Icône Back | Navigue vers l'écran de retour (bloqué pendant les opérations actives et la décision de sonde) |

### Comportement du bouton 1 selon l'état

| `current_state` | Action du bouton 1 | GCode / commande envoyée |
|-----------------|--------------------|--------------------------|
| `IDLE` + mode CHANGE | **Start** le changement d'outil | `M6 T<target>` |
| `IDLE` + mode SET | **Set** l'outil actuel | `M61 Q<target>` |
| `WAITING_USER` | **Resume** (cycle start) | `GRBL_RT_CYCLE_START` (temps réel, priorité élevée) |
| `MOVING_TO_CHANGE` ou `PROBING` | **Cancel** | séquence feed-hold + reset |

---

## Flux de données

### Abonnements aux valeurs

```mermaid
graph LR
    V[ESP3DValues\nobservable] -->|parser_state| PSU[on_parser_state_update\nextrait le numéro d'outil T actuel]
    V -->|firmware_status| FSU[on_firmware_status_update\npilote les transitions d'état + alarme/récupération]
    V -->|position_wx/wy/wz\nposition_mx/my/mz| PU[on_positions_update\nmis en tampon via position_flush_timer]
    V -->|server_status| CSU[on_connection_status_update\njournalisé et délégué à la superposition]

    PSU --> CT[changeToolScreen\nétat interne]
    FSU --> CT
    PU --> CT
    CSU --> CT
```

### Limitation des mises à jour de position

Les valeurs de position arrivent à haute fréquence depuis le firmware. Un timer LVGL dédié (`position_flush_timer`) regroupe les mises à jour et écrit à l'affichage au plus une fois toutes les `POSITION_DISPLAY_MIN_INTERVAL_MS + 50 ms`. Les indicateurs en attente (`wpos_update_pending`, `mpos_update_pending`) suivent l'état modifié entre les ticks.

```mermaid
sequenceDiagram
    participant FW as Firmware
    participant EV as ESP3DValues
    participant CB as on_positions_update
    participant TM as position_flush_timer
    participant UI as Position Display

    FW->>EV: position update
    EV->>CB: callback
    CB->>CB: store value, set pending flag
    TM->>UI: every interval ms - flush if pending
```

### Logique de transition de `on_firmware_status_update`

C'est le moteur principal de la machine à états. Elle traite quatre catégories d'événements :

1. **`MOVING_TO_CHANGE` → HOLD détecté** → transition vers `WAITING_USER` (l'opérateur doit changer l'outil)
2. **`WAITING_USER` → RUN détecté** → transition vers `PROBING` (le firmware sonde désormais)
3. **`PROBING` → IDLE détecté** → transition vers `SUCCESS` ; `current_tool` est positionné à `target_tool`
4. **ALARM détecté (tout état non éditable)** → retour de l'outil dans le firmware ; transition vers `FAILED`
5. **Récupération HOLD→IDLE ou erreur→IDLE** → transition vers `IDLE` ou `FAILED` (garde du même outil)

---

## Cycle de vie de l'écran

```mermaid
sequenceDiagram
    participant Router as createScreen()
    participant NS as changeToolScreen::create()
    participant Sub as abonnements ESP3DValues
    participant GS as GenericScreen / LVGL

    Router->>NS: create()
    NS->>NS: désactive le son, réinitialise l'état de transition
    NS->>GS: nouveau GenericScreen (3 boutons)
    NS->>NS: createToolSelectorHeader()
    NS->>NS: createPositionDisplay()
    NS->>NS: createStatusBar()
    NS->>NS: nouveau FirmwareStatusComponent (std::nothrow)
    NS->>NS: nouveau ConnectionStatusComponent (std::nothrow)
    NS->>Sub: s'abonne à parser_state, firmware_status, 6x positions, server_status
    NS->>NS: setToolChangeState(IDLE ou FAILED)
    NS->>NS: handleProbeScreenReturn()
    NS->>NS: restaure le son

    Note over NS,GS: L'écran est désormais actif sur le Core 1

    GS-->>NS: onScreenDestroy (LV_EVENT_DELETE)
    NS->>NS: prepareForDestruction()
    NS->>Sub: se désabonne de tout
    NS->>NS: supprime le panneau, les superpositions
    NS->>NS: ui_manager.unregisterScreen()
    NS->>NS: supprime screen_instance
```

### Garde de destruction

Le module utilise les macros `ESP3D_TRANSITION_*` standard du projet pour se protéger du double-free et de la destruction prématurée :

- `is_prepared_for_destruction` — défini avant le début de toute navigation ; supprime les callbacks d'abonnement.
- `cleanup_timer` + `transition_timer` — séquence de deux timers LVGL : `cleanup_timer_cb` finalise la destruction, puis `transition_timer_cb` appelle `createScreen()` pour l'écran suivant.
- La navigation vers l'arrière est bloquée tant que `current_state` vaut `MOVING_TO_CHANGE`, `WAITING_USER` ou `PROBING`, et tant que `awaiting_probe_decision` est vrai.

---

## Intégration de l'écran de sonde

Lorsqu'une opération `SET` (M61Q) réussit et qu'une étape de sonde optionnelle est souhaitée, l'écran affiche une invite intégrée offrant deux choix :

- **Probe** — navigue vers `grbl_module_probe` avec l'écran de changement d'outil défini comme cible de retour.
- **Ignore** — ferme l'invite et reste sur l'état SUCCESS.

```mermaid
sequenceDiagram
    participant CTS as changeToolScreen
    participant MSG as Probe prompt overlay
    participant PRB as probeScreen

    CTS->>MSG: showProbePrompt(true)
    MSG-->>CTS: onIgnoreButtonClick
    CTS->>CTS: SUCCESS state - "current tool set to TX"

    MSG-->>CTS: onProbeButtonClick
    CTS->>PRB: probeScreen::setReturnScreen(change_tool)
    CTS->>PRB: probeScreen::clearResult()
    CTS->>CTS: prepareForDestruction()
    CTS->>PRB: createScreen(ESP3DScreenType::probe)

    PRB-->>CTS: returns to change_tool screen
    CTS->>CTS: handleProbeScreenReturn()
    CTS->>CTS: read probeScreen::getResult()
```

---

## Composant de panneau — sélecteur d'outil

La zone d'en-tête est un `PanelComponent` interactif avec deux éléments :

| Élément du panneau | ID | Contenu | Interaction avec l'encodeur |
|--------------------|-----|---------|-----------------------------|
| **Mode** | `ITEM_ID_MODE` | Texte `CHANGE` ou `SET` | Non éditable par l'encodeur ; basculé avec le bouton OK |
| **Target** | `ITEM_ID_TARGET` | Numéro d'outil cible `T<n>` | L'encodeur incrémente/décrémente la valeur en mode édition |

L'encodeur bascule entre le **mode navigation** (le focus se déplace entre les éléments) et le **mode édition** (l'encodeur modifie la valeur de l'élément focalisé) via `panel_component->enableEncoderFor()`. La valeur de l'outil cible est conservée dans `saved_target_tool` à travers les recréations de l'écran (par exemple, au retour depuis l'écran de sonde).

---

## Gestion des délais d'attente

Un watchdog `timeout_timer` est démarré lorsque `MOVING_TO_CHANGE` commence. Si le firmware n'atteint pas `HOLD` dans le délai configuré :

```mermaid
sequenceDiagram
    participant TM as timeout_timer
    participant CTS as changeToolScreen
    participant GCH as GCodeHost
    participant FW as Firmware

    TM->>CTS: timeoutCallback()
    CTS->>GCH: envoyer feed-hold + reset
    GCH->>FW: commande temps réel
    alt firmware déjà IDLE
        CTS->>CTS: setToolChangeState(FAILED, "timeout")
    else firmware toujours occupé
        CTS->>CTS: pending_timeout_revert = true
        FW-->>CTS: on_firmware_status_update("IDLE")
        CTS->>CTS: setToolChangeState(FAILED, "timeout")
    end
```

L'indicateur `pending_timeout_revert` est un mécanisme d'échec différé : si le firmware n'est pas encore IDLE lorsque le timeout se déclenche, l'état FAILED est appliqué lors de la transition suivante vers IDLE, ce qui évite une condition de course entre le timer et le callback de statut du firmware.

---

## État du parseur — Extraction de l'outil courant

`on_parser_state_update` analyse la chaîne d'état du parseur de style grbl `$G`/`$I` pour extraire le numéro d'outil actif (`T<n>`), en maintenant `current_tool` synchronisé avec ce que le firmware signale. Les mises à jour ne sont appliquées que lorsque `current_state` est un état modifiable (IDLE, SUCCESS, FAILED, CANCELLED) afin d'éviter d'écraser une opération en cours.

---

## Dependencies

| Dépendance | Référence du module | Utilisé pour |
|-----------|-----------------|----------|
| `GenericScreen` | [common_screens](common_screens.md) | Conteneur d'écran + barre de boutons virtuels à 3 boutons |
| `PanelComponent` | [ui_components](ui_components.md) | Sélecteur interactif de mode/cible avec support de l'encodeur |
| `FirmwareStatusComponent` | [cnc_shared](cnc_shared.md) | Superposition facultative des alarmes du firmware |
| `ConnectionStatusComponent` | [grbl_module_connection_status](grbl_module_connection_status.md) | Superposition facultative de l'état du transport |
| `probeScreen` | [grbl_module_probe](grbl_module_probe.md) | Workflow de sonde post-SET facultatif |
| `ESP3DValues` / `esp3dXValues` | [values](values.md) | Système observable pour l'état du firmware, les positions, la connexion |
| `ESP3DGCodeHostService` | [gcode_host](gcode_host.md) | Envoi des commandes M6, M61, de début de cycle en temps réel et de feed-hold |
| `ESP3DTranslationService` | [translations](translations.md) | Tous les messages d'état visibles par l'utilisateur |
| `UIManager` / `ui_manager` | [ui_core](ui_core.md) | Enregistrement des écrans, angle d'orientation |
| Routeur `createScreen()` | [grbl_module_screen_router](grbl_module_screen_router.md) | Transitions d'écran vers/depuis change_tool |

---

## Relation avec les implémentations parallèles

L'écran de changement d'outil grbl est l'une des trois implémentations parallèles partageant la même conception UX :

```mermaid
graph TD
    CTS[change_tool_screen UX pattern]
    CTS --> G[grbl_module_change_tool\nM6 T / M61 Q - grbl dialect]
    CTS --> GH[grblHAL version\ngrblHAL dialect]
    CTS --> FN[fluidnc_module_change_tool\nFluidNC dialect]
```

Les trois implémentent des machines à états et des flux UX identiques. La variante grbl utilise les commandes GCode propres à grbl (`M6 T<n>`, `M61 Q<n>`, `GRBL_RT_CYCLE_START`) et analyse le format de réponse d'état de grbl. Voir [fluidnc_module_change_tool](fluidnc_module_change_tool.md) pour l'équivalent FluidNC.

---

## Contraintes LVGL

- Toutes les opérations d'interface (création d'objets, callbacks d'événements, callbacks de minuterie) s'exécutent sur le **cœur 1** dans le contexte de la tâche LVGL — jamais depuis les tâches de communication ou l'hôte GCode.
- Le `position_flush_timer` regroupe les mises à jour de position à haute fréquence afin que la tâche LVGL ne soit pas surchargée par des appels directs à `lv_label_set_text` à chaque interrogation de l'état du firmware.
- La destruction de l'écran est différée via `cleanup_timer` / `transition_timer` afin d'éviter de supprimer des objets LVGL à l'intérieur des callbacks d'événements.
- Toutes les allocations dans le tas pour les composants de superposition utilisent `std::nothrow` ; en cas d'échec d'allocation, la superposition est simplement absente au lieu de faire planter le firmware.

---

## Notes mémoire

- `screen_instance` (`GenericScreen*`), `panel_component`, `firmware_status_component` et `connection_status_component` sont alloués dans le tas avec `new (std::nothrow)`.
- `last_firmware_state` est un `std::string` utilisé uniquement dans des chemins de mise à jour non critiques ; pas dans les chemins critiques.
- Les variables d'état statiques (`current_tool`, `target_tool`, `saved_target_tool`, `returning_from_probe`, etc.) sont des statiques de portée module. Elles persistent à travers les recréations d'écran au sein de la même session firmware, afin qu'une navigation vers l'écran de sonde puis un retour ne perde ni la sélection d'outil ni le contexte d'opération de l'utilisateur.


## Modifications a14

- **Annulation en cours de déplacement.** Une annulation pendant `MOVING_TO_CHANGE` / `PROBING` envoie un feed hold et `requestResetBeforeResume()` : la reprise suivante devient un soft reset, la séquence annulée ne peut donc jamais redémarrer (comme pour l'arrêt de la sonde).
- **Aucun timeout tant que l'utilisateur travaille.** Aucun timeout ne s'exécute pendant que l'écran attend que l'utilisateur change l'outil (`WAITING_USER`) ; un nouveau `TOOL_CHANGE_TIMEOUT_MS` (60 s) démarre lorsque la séquence continue. Un timeout en attente se termine uniquement sur IDLE : toute autre modification (par exemple HOLD → RUN après un Resume tardif) ne constitue pas la fin de la séquence ; un ALARM la termine via la gestion des alarmes.
- **Affichage des erreurs.** Les erreurs sont accompagnées d'une icône d'avertissement sous le message (couleur d'erreur) ; le message a une largeur fixe et défile au lieu de s'étendre d'un bord à l'autre. Les valeurs d'erreur sont comparées sans tenir compte de la casse (`ERROR:<code>` / `Error:…`).
- **Sonde depuis le changement d'outil.** « L'utilisateur a arrêté la sonde » et « retrait sans sonde » sont signalés comme « Ignore » : le M61Q a déjà réussi, rien n'a été annulé. L'écran de sonde ouvert depuis ici mesure le Z et affiche une indication au lieu de `Idle`.
- **Garde de sourdine sonore.** `SoundMuteGuard` (RAII) restaure l'état de sourdine enregistré sur chaque chemin de sortie de `create()` (retour normal, retour anticipé, exception), afin que le buzzer ne puisse jamais rester en sourdine jusqu'au redémarrage.
- Petite unité `mm` / `in` après les titres MPos / WPos (unité des positions affichées).

---

## Documents de conception (dépôt)

- [change_tool_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/change_tool_screen.md)
