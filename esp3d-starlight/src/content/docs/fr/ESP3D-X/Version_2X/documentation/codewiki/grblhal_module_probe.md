---
title: "grblhal_module_probe"
---

# grblhal_module_probe

## Introduction

Le module `grblhal_module_probe` implémente l'**écran de sonde de longueur d'outil / de pièce** pour la cible firmware **grblHAL**. Il fournit une interface pilotée par écran tactile/encodeur qui guide l'opérateur à travers un cycle de sonde en deux passes (recherche rapide → recul → avance lente et précise → application du décalage), surveille l'état de la machine grâce aux rapports d'état en temps réel de grblHAL et transmet le résultat de la sonde à l'écran appelant.

Le module se trouve à :
```
main/display/cnc/grblhal/screens/probe_screen.cpp
namespace probeScreen
```

Il s'agit de l'une des trois implémentations parallèles d'écrans de sonde — les deux autres ciblant [grbl_module_probe](grbl_module_probe.md) et [fluidnc_module_probe](fluidnc_module_probe.md) — chacune adaptée au protocole de rapport d'état de son firmware tout en partageant la même structure visuelle.

---

## Aperçu de l'architecture

```mermaid
graph TD
    subgraph grblhal_module["grblhal_module"]
        ROUTER["Routeur d'écran<br/>(esp3d_screen_type.cpp)"]
        CONN["ConnectionStatusComponent<br/>(variante grblhal)"]
        FW["FirmwareStatusComponent<br/>(CNC partagé)"]
        PROBE["espace de noms probeScreen<br/>(probe_screen.cpp)"]
        CHANGE["écran changeTool"]
        FILES["écran files"]
    end

    subgraph ui_framework["Framework d'interface"]
        GENERIC["GenericScreen"]
        PANEL["PanelComponent<br/>(4 paramètres de sonde)"]
        VBTN["VirtualButtonsComponent<br/>(OK · Lecture/Arrêt · Retour)"]
        INPUT_SCR["inputScreen (numérique)"]
    end

    subgraph core_platform["Plateforme centrale"]
        VALUES["ESP3DValues<br/>(store observable)"]
        GCODE_HANDLER["esp3dGcodeHandler<br/>(grblHAL)"]
        UIMGR["UIManager"]
        TRANS["TranslationService"]
    end

    ROUTER -->|"createScreen(probe)"| PROBE
    PROBE --> GENERIC
    PROBE --> PANEL
    PROBE --> CONN
    PROBE --> FW
    GENERIC --> VBTN
    PROBE -->|"édition de param"| INPUT_SCR
    PROBE -->|"abonnement/lecture"| VALUES
    PROBE -->|"sendGcode"| GCODE_HANDLER
    PROBE -->|"état de verrou"| UIMGR
    PROBE -->|"traduire les libellés"| TRANS
```

Voir [grblhal_module](grblhal_module.md) pour l'ensemble plus complet des écrans. Voir [cnc_grblhal](cnc_grblhal.md) pour le gestionnaire GCode qui distribue les commandes. Voir [gcode_host](gcode_host.md) pour les mécanismes de streaming et de contrôle de flux.

---

## Inventaire des composants

### Structures de données

#### `ProbeAxisValues`
Jeu de paramètres de sonde par axe. Une instance est conservée pour chaque index d'axe dans un `std::map<uint32_t, ProbeAxisValues>` qui **persiste à travers les changements d'axe** — les modifications apportées par l'utilisateur sur un axe ne sont pas perdues lorsque l'opérateur sélectionne un autre axe.

| Champ | Type | Défaut (Z) | Description |
|---|---|---|---|
| `offset` | `float` | `10.0` mm | Décalage de coordonnées pièce appliqué après contact via `G10 L20` |
| `max_travel` | `float` | `−50.0` mm | Course maximale de la sonde ; négatif = vers le bas (Z), positif = vers le haut |
| `retract` | `float` | `3.0` mm | Distance de retract entre les passes de recherche et d'avance (toujours positive) |
| `feed_rate` | `float` | `200.0` mm/min | Vitesse d'avance de recherche rapide ; la passe d'avance s'exécute à `feed_rate / 2` |

Valeurs par défaut par famille d'axes :

| Axe | offset | max_travel | retract | feed_rate |
|---|---|---|---|---|
| X, Y | 0 mm | +30 mm | 5 mm | 300 mm/min |
| Z | 10 mm | −50 mm | 3 mm | 200 mm/min |
| A, B, C | 0 mm | +360 mm | 10 mm | 100 mm/min |

#### `ProbeInputContext`
Contexte transitoire transmis à [inputScreen](common_screens.md) lorsque l'opérateur ouvre un éditeur numérique pour l'un des quatre paramètres de sonde.

#### `ProbeResult` (énumération de l'API publique)
Résultat terminal renvoyé à l'appelant après la sortie de l'écran :
- `NONE` — aucune sonde n'a encore été exécutée
- `SUCCESS` — contact détecté et décalage appliqué
- `FAILED` — la sonde ne s'est pas déclenchée ou une erreur grblHAL s'est produite
- `CANCELLED` — l'opérateur a appuyé sur Stop

#### `ProbeState` (énumération de la machine à états interne)
Voir [Machine à états de la sonde](#machine-à-états-de-la-sonde) ci-dessous.

---

### UI Components

```mermaid
graph TD
    SCR["GenericScreen (ESP3DScreenType::probe)"]
    SCR --> AXE["Axis Chip (btnAxe)<br/>tap-to-cycle axis"]
    SCR --> POS["Position Area<br/>WPos (large) / MPos (small)"]
    SCR --> PARAMS["4x Param Buttons (2x2 grid)<br/>O: Offset · T: MaxTravel<br/>R: Retract · F: FeedRate"]
    SCR --> STATBAR["Probe Status Bar<br/>text label · spinner · ok/close icon"]
    SCR --> PINS_LIN["Pin Indicators linear (XYZ)"]
    SCR --> PINS_ROT["Pin Indicators rotary (ABC · P · O)"]
    SCR --> VBTN["VirtualButtons<br/>btn0: OK/EncoderMode<br/>btn1: Play-Stop<br/>btn2: Back"]
    SCR --> FW_COMP["FirmwareStatusComponent<br/>(deferred, top-left)"]
    SCR --> CONN_COMP["ConnectionStatusComponent<br/>(deferred, top-right)"]
    PARAMS -->|"encoder nav + activate"| PANEL["PanelComponent<br/>(4 items, encoder focus ring)"]
    PARAMS -->|"edit value"| INPUT["inputScreen (numeric)"]
```

#### Boutons de paramètres de sonde (grille 2 × 2)

| ID | Libellé court | Libellé complet | Unité | Contraintes |
|---|---|---|---|---|
| 0 | `O:` | Décalage | mm / in | `-9999.9 … +9999.9`, 3 décimales |
| 1 | `T:` | Course max | mm / in | `-9999.9 … +9999.9`, 3 décimales |
| 2 | `R:` | Distance de recul | mm / in | `0 … +9999.9` (positif uniquement), 3 décimales |
| 3 | `F:` | Vitesse d'avance | mm/min | `1 … +9999`, 0 décimale (entier) |

L'élément focalisé est mis en évidence par une bordure plus épaisse de la couleur `border_focus` ; tous les autres affichent `ESP3D_MENU_BORDER_COLOR` avec une largeur standard. Le [PanelComponent](ui_components.md) pilote la navigation par encodeur entre ces quatre éléments.

#### Boutons virtuels

| Index | Icône au repos | Icône active (sonde en cours) | Fonction |
|---|---|---|---|
| 0 | `ok_b` | `ok_b` | Basculer le mode encodeur (navigation vs édition) |
| 1 | `play_b` | `stop_b` | Démarrer la sonde / arrêter la sonde. Désactivé tant que la sonde est déconnectée (`Pn:O`). |
| 2 | `back_b` | `back_b` | Retour en arrière (avec nettoyage de la transition) |

#### Indicateurs de broches
Huit libellés d'indicateurs carrés sont maintenus — un par caractère de broche machine :

| Index | Caractère de broche | Conteneur | Affiché quand |
|---|---|---|---|
| 0–2 | X, Y, Z | `pins_container_linear` | `axis_count` le couvre ET la broche est active |
| 3–5 | A / U, B / V, C / W | `pins_container_rotary` | `axis_count` le couvre ET la broche est active |
| 6 | P | `pins_container_rotary` | Contact de sonde déclenché (`Pn:P`) |
| 7 | O | `pins_container_rotary` | Sonde **déconnectée** (`Pn:O`) |

`P` et `O` sont mutuellement exclusifs dans les rapports grblHAL et partagent le même emplacement flex, aucun espace horizontal supplémentaire n'est donc consommé.

---

## Gestion des axes

### Modes de nombre d'axes

L'écran s'adapte au nombre d'axes configuré dans grblHAL (reçu via `ESP3DValuesIndex::axis_count`) :

```mermaid
graph LR
    subgraph three["3 axes ou moins"]
        A0["position de commutateur 0-2 - X / Y / Z"]
        A3["position de commutateur 3 - VERROU"]
    end
    subgraph four["4 axes"]
        B0["position de commutateur 0-3 - X / Y / Z / A"]
    end
    subgraph five["5 axes ou plus"]
        C0["position de commutateur 0-2 - X / Y / Z"]
        C3["position de commutateur 3 - emplacement étendu<br/>(appuyez sur la puce d'axe pour parcourir A-B-C)"]
    end
```

La position de verrouillage (position 3 de l'interrupteur sur les machines à 3 axes ou moins) définit `UIManager::userSetLockState(true)`, grise tous les éléments interactifs et désactive le bouton Play.

### UVW Renaming (grblHAL `$376`)
`getAxisLetter(uint32_t axis_index)` lit l'observable `axis_names` (`ESP3DValuesIndex::axis_names`). Lorsque grblHAL indique `"XYZUVW"`, les axes 3/4/5 sont nommés U/V/W au lieu de A/B/C. Toutes les commandes GCode (`G38.2`, `G1`, `G10 L20`) et les libellés d'indicateurs de broche respectent automatiquement cette dénomination.

---

## Machine à états de la sonde

```mermaid
stateDiagram-v2
    [*] --> IDLE

    IDLE --> PRE_CHECK : Play pressed (probe connected)
    IDLE --> FAILED : Play pressed (probe disconnected Pn:O)

    PRE_CHECK --> SEEK : firmware_status IDLE - machine ready
    PRE_CHECK --> FAILED : firmware_status ALARM or ERROR

    SEEK --> RETRACT : PRB contact 1 - contact detected
    SEEK --> FAILED : PRB contact 0 - no contact or ALARM/ERROR

    RETRACT --> FEED : firmware_status IDLE - retract complete
    RETRACT --> FAILED : firmware_status ALARM or ERROR

    FEED --> APPLY_OFFSET : PRB contact 1 - contact detected
    FEED --> FAILED : PRB contact 0 - no contact or ALARM/ERROR

    APPLY_OFFSET --> SUCCESS : firmware_status IDLE - G10 complete
    APPLY_OFFSET --> FAILED : firmware_status ALARM or ERROR

    SEEK --> CANCELLED : Stop pressed
    RETRACT --> CANCELLED : Stop pressed
    FEED --> CANCELLED : Stop pressed
    APPLY_OFFSET --> CANCELLED : Stop pressed

    PRE_CHECK --> FAILED : timeout
    SEEK --> FAILED : timeout
    RETRACT --> FAILED : timeout
    FEED --> FAILED : timeout
    APPLY_OFFSET --> FAILED : timeout

    SUCCESS --> IDLE : Play pressed again
    FAILED --> IDLE : Play pressed again
    CANCELLED --> IDLE : Play pressed again

    SUCCESS --> [*] : Back pressed
    FAILED --> [*] : Back pressed
    CANCELLED --> [*] : Back pressed
    IDLE --> [*] : Back pressed
```

Chaque état terminal (`SUCCESS`, `FAILED`, `CANCELLED`) définit `ProbeResult` pour la communication entre écrans et met à jour l'icône de la barre d'état (`ok_b` vert / `close_b` rouge).

---

## Séquence de sonde GCode

```mermaid
sequenceDiagram
    participant UI as probeScreen
    participant GH as esp3dGcodeHandler
    participant FW as firmware grblHAL
    participant VAL as ESP3DValues

    Note over UI: Bouton Lecture appuyé - startProbeSequence()
    UI->>GH: "?" statut en temps réel, haute priorité
    FW-->>VAL: firmware_status = IDLE
    VAL-->>UI: on_firmware_status_update - de PRE_CHECK à SEEK
    UI->>GH: "G91 G38.2 Z-50.0 F200" - passe SEEK rapide

    FW-->>VAL: firmware_status = RUN
    FW-->>VAL: PRB 0.000,0.000,-12.345:1
    VAL-->>UI: on_probe_status_update - contact vrai - de SEEK à RETRACT
    UI->>GH: "G91 G1 Z3 F200" - RETRACT (F = vitesse d'avance utilisateur)

    FW-->>VAL: firmware_status = IDLE
    VAL-->>UI: on_firmware_status_update - de RETRACT à FEED
    UI->>GH: "G91 G38.2 Z-50.0 F100" - vitesse FEED divisée par 2

    FW-->>VAL: PRB 0.000,0.000,-12.347:1
    VAL-->>UI: on_probe_status_update - contact vrai - de FEED à APPLY_OFFSET
    UI->>GH: "G10 L20 P0 Z10.0" - APPLY_OFFSET

    FW-->>VAL: firmware_status = IDLE
    VAL-->>UI: on_firmware_status_update - SUCCESS
    Note over UI: icône ok_b affichée, ProbeResult SUCCESS stocké
```

### Commandes GCode par étape

| Étape | Modèle GCode | Notes |
|---|---|---|
| PRE_CHECK | `?` (temps réel) | Envoyée avec une priorité élevée ; vérifie que la machine est à l'état Idle avant le sondage |
| SEEK | `G91 G38.2 {axis}{max_travel} F{feed_rate}` | Passage de sondage rapide ; mode incrémental |
| RETRACT | `G91 G1 {axis}{±retract} F{feed_rate}` | La direction est opposée au signe de `max_travel` ; vitesse d'avance définie par l'utilisateur depuis a14 (c'était un `F200` fixe) |
| FEED | `G91 G38.2 {axis}{max_travel} F{feed_rate/2}` | Passage lent et précis à moitié de la vitesse de SEEK |
| APPLY_OFFSET | `G10 L20 P0 {axis}{offset}` | Définit le décalage de coordonnées de pièce au point de contact de la sonde |
| STOP | `!` (feed hold, temps réel) | Priorité élevée ; envoyée en cas d'annulation par l'utilisateur, de changement d'axe ou de délai dépassé |

---

## Sécurité et délai d'expiration

```mermaid
graph LR
    START["startProbeSequence()"]
    CALC["Calculate timeout:\n(seek + retract + feed times) x 60 x 1.5 + 5 s\nclamped to 10 s min, 300 s max"]
    TIMER["One-shot lv_timer\n- probeTimeoutCallback()"]
    TIMEOUT["Send Feed Hold (!)\nsetProbeUIState(FAILED, timeout)"]
    CANCEL["stopProbeSequence()\nTimer deleted"]

    START --> CALC --> TIMER
    TIMER -->|"fires"| TIMEOUT
    CANCEL -->|"user stop / axis change / screen destroy"| TIMER
```

De plus, l'écran **refuse de démarrer** une séquence de sonde lorsque `probe_disconnected_` vaut `true` (défini par `Pn:O` dans la chaîne d'états des broches). Le bouton Lecture est également désactivé de manière proactive dans cet état.

---

## Flux de données et abonnements

```mermaid
graph TD
    subgraph Store["ESP3DValues store observable"]
        FS["firmware_status"]
        PS["probe_status"]
        ES["last_error_status"]
        AC["axis_count"]
        PI["pin_states"]
        SS["server_status"]
        POS_W["position_w x y z a b c"]
        POS_M["position_m x y z a b c"]
        AN["axis_names"]
    end

    subgraph Subscriptions["abonnements de probeScreen"]
        FSU["on_firmware_status_update\n- transitions de la machine à états"]
        PSU["on_probe_status_update\n- détection du contact à partir du message PRB"]
        ESU["on_error_status_update\n- force FAILED en cas d'erreur firmware"]
        ACU["on_axis_count_update\n- réinitialise les paramètres, redessine"]
        PIU["on_pins_state_update\n- indicateurs de broches et drapeau probe_disconnected"]
        CSU["on_connection_status_update\n- bascule du verrou système"]
        POSU["on_positions_update\n- affichage WPos et MPos limité"]
    end

    FS --> FSU
    PS --> PSU
    ES --> ESU
    AC --> ACU
    PI --> PIU
    SS --> CSU
    POS_W --> POSU
    POS_M --> POSU
    AN -->|"lecture directe"| GAL["getAxisLetter()"]
```

### Limitation de l'affichage de la position

Les mises à jour de position arrivent à 10 Hz (interrogation d'état grblHAL). L'écran applique un **intervalle minimal de 250 ms** par groupe (WPos et MPos indépendamment), avec une minuterie de vidange qui se déclenche 300 ms plus tard afin d'appliquer toute mise à jour en attente ayant été bridée. WPos et MPos possèdent chacun leur horodatage `last_*_display_update_ms` afin qu'un groupe passant le filtre ne puisse pas affamer l'autre — les deux groupes sont dispatchés depuis un seul rapport d'état grblHAL dans le même tick LVGL.

### Détection des changements d'état des broches

`on_pins_state_update` compare la chaîne reçue à la dernière valeur connue à l'aide de `strcmp`. Si elles sont identiques, toutes les opérations LVGL de masquage/affichage sont ignorées. Cela évite 8+ mises à jour d'objets par seconde lorsque la machine est au repos.

---

## Cycle de vie de l'écran

```mermaid
sequenceDiagram
    participant ROUTER as Routeur d'écran
    participant NS as probeScreen::create()
    participant LVGL as Cœur LVGL
    participant TIMER as Minuteries LVGL

    ROUTER->>NS: create()
    NS->>NS: Réinitialiser l'état de transition
    NS->>NS: S'abonner à ESP3DValues (firmware, probe, error, axis, pins, positions, server)
    NS->>LVGL: new GenericScreen(ESP3DScreenType::probe)
    NS->>LVGL: new PanelComponent (4 éléments probe-param)
    NS->>LVGL: Créer la puce d'axe, les étiquettes de position, les boutons de param 2x2
    NS->>LVGL: Créer la barre d'état de sonde (étiquette + spinner + icône)
    NS->>LVGL: Créer les conteneurs d'indicateurs de broches (linéaire XYZ + rotatif ABC P O)
    NS->>LVGL: Enregistrer les callbacks d'événements encodeur, interrupteur et destruction
    NS->>TIMER: Minuterie différée - new FirmwareStatusComponent
    NS->>TIMER: Minuterie différée - new ConnectionStatusComponent
    NS->>TIMER: position_flush_timer (300 ms répétitif)
    NS->>NS: updateAxisDisplay() - état initial

    Note over NS,TIMER: L'écran est actif

    ROUTER->>NS: Bouton Retour ou transition
    NS->>NS: prepareForDestruction()
    NS->>NS: Se désabonner de tous les ESP3DValues
    NS->>NS: stopProbeSequence() si la sonde est active
    NS->>TIMER: Supprimer probe_timeout_timer
    NS->>TIMER: Supprimer position_flush_timer
    NS->>LVGL: prepareForDestruction() sur tous les composants
    NS->>LVGL: Retirer les callbacks d'événements encodeur et interrupteur
    LVGL->>NS: LV_EVENT_DELETE déclenché - onScreenDestroy()
    NS->>NS: supprimer les composants, désenregistrer l'écran, supprimer GenericScreen
```

Tout le nettoyage suit le modèle **préparer-puis-détruire** utilisé dans l'ensemble de l'[UI Framework](ui_core.md) : `prepareForDestruction()` se désabonne et détache d'abord les gestionnaires d'événements ; le rappel LVGL `LV_EVENT_DELETE` libère ensuite la mémoire. Cela empêche les rappels orphelins de s'exécuter après la suppression de l'objet.

---

## Communication entre écrans (API publique)

```cpp
namespace probeScreen {
    // Called before navigating to the probe screen to configure its return target
    void setReturnScreen(ESP3DScreenType screen);

    // Entry point — called by the screen router
    void create();

    // Called after returning from the probe screen to read the outcome
    ProbeResult getResult();

    // Reset result to NONE (call before launching a new probe sequence)
    void clearResult();
}
```

Modèle d'appel typique (p. ex., depuis l'[écran changeTool](grblhal_module_change_tool.md)) :
```cpp
probeScreen::clearResult();
probeScreen::setReturnScreen(ESP3DScreenType::change_tool);
// transition to probe screen via UIManager ...

// ... after returning:
if (probeScreen::getResult() == ProbeResult::SUCCESS) {
    // offset has been applied; resume tool change workflow
}
```

---

## Comportement de verrouillage et de désactivation

| Condition | Effet |
|---|---|
| `server_status != "C"` (non connecté) | `systemSetLockState(true)` — tous les éléments grisés, Play désactivé |
| Interrupteur en position 3 sur une machine avec 3 axes ou moins | `userSetLockState(true)` — même verrouillage visuel |
| `probe_disconnected_` (`Pn:O` reçu) | bouton Play désactivé de manière proactive ; démarrage de la sonde bloqué avec retour d'erreur |
| L'une des conditions ci-dessus levée | Éléments réactivés, `panel_component->updateFocusVisuals()` appelé |

Lorsque l'écran est verrouillé, les quatre boutons de paramètres de sonde reçoivent `LV_STATE_DISABLED` et l'opacité de leur étiquette tombe à 30 %. Les étiquettes de position sont également estompées. Le bouton Retour (`isLockable = false`) reste toujours actif.

---

## Diagramme d'interaction des composants

```mermaid
graph LR
    subgraph State["État statique de probeScreen"]
        PM["probe_axis_values_map\nstd::map par index d'axe"]
        ST["current_probe_state\nénum ProbeState"]
        AX["axis_index\nextended_axis_index"]
        PD["probe_disconnected_\nbool - porte Pn:O"]
    end

    subgraph LVGLObj["Objets LVGL"]
        BTN_AXE["btnAxe - puce d'axe"]
        POS_BIG["position_big_label - WPos"]
        POS_SM["position_small_label - MPos"]
        PARAM_BTN["probe_param_btns 0 à 3"]
        STAT_LABEL["probe_status_label"]
        SPINNER["processing_spinner"]
        ICON["probe_status_icon"]
        PIN_L["pins_labels 0 à 7"]
    end

    subgraph ChildComp["Composants enfants"]
        PANEL_C["PanelComponent\nfocus encodeur, 4 éléments"]
        VBTN_C["VirtualButtonsComponent\n3 boutons"]
        FW_C["FirmwareStatusComponent"]
        CONN_C["ConnectionStatusComponent"]
    end

    PM -->|"getCurrentProbeValues()"| PARAM_BTN
    ST -->|"setProbeUIState()"| SPINNER
    ST -->|"setProbeUIState()"| STAT_LABEL
    ST -->|"setProbeUIState()"| ICON
    ST -->|"update_button(1, play_b or stop_b)"| VBTN_C
    PD -->|"update_button(1, enabled?)"| VBTN_C
    AX -->|"getAxisName()"| BTN_AXE
    AX -->|"updatePositionDisplay()"| POS_BIG
    AX -->|"updatePositionDisplay()"| POS_SM
    PANEL_C -->|"ON_FOCUS - surbrillance de la bordure"| PARAM_BTN
    PANEL_C -->|"ON_ACTIVE - ouvrir inputScreen"| PARAM_BTN
```

---

## Décisions de conception clés

1. **Carte de paramètres persistante par axe** — `probe_axis_values_map` n'est jamais vidée lors d'un changement d'axe. Les valeurs par défaut ne sont insérées que pour les nouvelles entrées (protégé par `map::find`), ce qui préserve toute modification de l'utilisateur à travers les changements d'axe au sein d'une même session d'écran.

2. **Sondage en deux passes (recherche puis avance)** — La recherche rapide à vitesse d'avance pleine trouve rapidement le contact approximatif ; la passe lente à `feed_rate / 2` depuis la position rétractée assure une répétabilité précise. C'est la pratique standard de sondage pour les contrôleurs grblHAL / Grbl.

3. **Porte de sécurité `Pn:O` propre à grblHAL** — Le caractère de broche `O` indique que l'entrée de sonde est ouverte (déconnectée). L'écran le détecte dans `on_pins_state_update` et désactive à la fois le bouton Play et refuse `startProbeSequence()`, ce qui évite un faux contact ou une condition de course incontrôlée propre au rapport de broches étendu de grblHAL.

4. **Aucune allocation dynamique de mémoire pendant le sondage** — Les chaînes de commandes GCode sont construites dans des tampons `char cmd[128]` alloués sur la pile. `probe_axis_values_map` est la seule allocation sur le tas et est remplie à la création, et non pendant la séquence de sondage elle-même.

5. **Création différée des composants de superposition** — `FirmwareStatusComponent` et `ConnectionStatusComponent` sont créés via une minuterie LVGL à déclenchement unique (`ESP3D_DEFERED_SCREEN_CREATION_DELAY_MS`) une fois la mise en page principale de l'écran terminée, ce qui évite la surcharge de la tâche LVGL lors du rendu initial.

6. **Horodatages de limitation par groupe de positions** — WPos et MPos ont chacun des horodatages `last_*_display_update_ms` indépendants. Un horodatage partagé provoquerait la famine d'un groupe lorsque l'autre passe le filtre, puisque les deux groupes sont dispatchés depuis un seul rapport d'état grblHAL dans le même tick LVGL.

7. **Un changement d'axe interrompt le sondage en cours** — Si l'interrupteur matériel ou le sélecteur d'axe tactile change pendant qu'une séquence de sondage est en cours, `stopProbeSequence()` est appelé immédiatement (Feed Hold `!`) et l'état passe à `FAILED` avec un message « axe changé ». Cela évite de sonder sur le mauvais axe.

---

## Modifications a14 (identiques à l'écran de sonde FluidNC)

Voir [fluidnc_module_probe.md](fluidnc_module_probe.md) pour les détails ; résumé :

- **Paramètres stockés dans la NVS** (`esp3d_<axis>_probe_params`, `"offset;max_travel;retract;feed_rate"`, modifiables uniquement depuis cet écran). Les axes linéaires possèdent une section par unité de travail (`mm;…;in;…`) ; les axes rotatifs, une liste simple. `probe_axis_values_map` est désormais un cache des valeurs de l'unité pour laquelle elles ont été chargées, rechargé lorsque l'unité de sonde change ; les modifications sont écrites dans la section de l'unité active. Valeurs par défaut : X/Y `mm;0;30;5;300;in;0;1.2;0.2;12`, Z `mm;10;-50;3;200;in;0.4;-2;0.12;8`, A/B/C `0;360;10;100`.
- **Unité de sonde :** G20/G21, ou l'unité de rapport (`$13`) lorsque `esp3d_jog_position_unit` est activé ; les axes rotatifs ne sont jamais en pouces. Chaque ligne est en G91 avec un mot d'unité lorsque l'unité de sonde n'est pas l'unité de travail ; après un sondage réussi, l'unité de travail et le mode de distance lus depuis `[GC:]` sont restaurés. Les valeurs ont jusqu'à 4 décimales ; la vitesse d'avance a 1 décimale en in/min.
- **Rétraction à la vitesse d'avance de l'utilisateur** (`F[feed_rate]`) au lieu d'un `F200` fixe, ce qui signifiait 200 in/min en G20.
- **Le délai d'expiration couvre toute la séquence** (recherche + rétraction + avance à demi-vitesse), × 1,5 + 5 s, borné à 10–300 s (contre 120 s auparavant).
- **Démarrage refusé** lorsque la machine se trouve dans un état stable qui ne devient jamais Idle de lui-même (Hold après un STOP, Alarm, Door, grblHAL Tool, erreur) ; une machine déjà Idle démarre immédiatement (valeur lue directement, ESP3DValues ne notifie qu'aux changements).
- **STOP** envoie un feed hold et `requestResetBeforeResume()` : le `~` suivant devient une purge de l'hôte + un soft reset, afin que le mouvement annulé ne reprenne jamais ([cnc_grbl.md](cnc_grbl.md), [cnc_fluidnc.md](cnc_fluidnc.md#réinitialisation-avant-reprise-a14)).
- Badges des boutons de position : unité des positions rapportées et WCS actif (rafraîchi avec `$G` à chaque ouverture, car grbl / grblHAL ne rapportent l'état du parser qu'à la connexion).

---

## Documentation associée

| Document | Relation |
|---|---|
| [grblhal_module](grblhal_module.md) | Module parent — ensemble d'écrans, routeur d'écrans |
| [grblhal_module_change_tool](grblhal_module_change_tool.md) | Appelant principal de l'écran de sonde pour le flux de changement d'outil |
| [grblhal_module_files](grblhal_module_files.md) | Écran frère dans l'ensemble d'écrans grblHAL |
| [grblhal_module_connection_status](grblhal_module_connection_status.md) | `ConnectionStatusComponent` utilisé en superposition |
| [grbl_module_probe](grbl_module_probe.md) | Écran de sonde équivalent pour le firmware grbl |
| [fluidnc_module_probe](fluidnc_module_probe.md) | Écran de sonde équivalent pour le firmware FluidNC |
| [cnc_shared](cnc_shared.md) | `FirmwareStatusComponent` partagé, écran jog, écran d'état |
| [cnc_grblhal](cnc_grblhal.md) | `esp3dGcodeHandler` — dispatche toutes les commandes GCode de sonde |
| [gcode_host](gcode_host.md) | Streaming, contrôle de flux, niveaux de priorité `ESP3DCommandType` |
| [ui_components](ui_components.md) | `PanelComponent`, `VirtualButtonsComponent` |
| [common_screens](common_screens.md) | `inputScreen` utilisé pour l'édition numérique des paramètres de sonde |
| [ui_core](ui_core.md) | `GenericScreen`, `UIManager`, `ThemeStyles` |
| [values](values.md) | Store observable `ESP3DValues` — tous les indices abonnés |


## Documents de conception (dépôt)

- [probe_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/probe_screen.md)
