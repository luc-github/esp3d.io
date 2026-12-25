---
title: "Écran de jog"
---

# Écran de jog

## Introduction

L'écran de jog (`main/display/cnc/screens/jog_screen.cpp`, espace de noms `jogScreen`) est l'interface principale de contrôle des mouvements manuels du CNC. Elle fournit l'affichage en temps réel de la position des axes, le jog par pas et en continu, le retour à l'origine et la remise à zéro des coordonnées pièce — le tout piloté par un codeur rotatif, un interrupteur matériel 4 positions (ou tactile) et trois boutons virtuels.

L'écran est partagé entre toutes les cibles de firmware CNC prises en charge (FluidNC, grbl, grblHAL). Il appartient au groupe de modules `cnc_shared` et est accessible depuis l'écran principal. Il revient à `ESP3DScreenType::main` lorsque l'on appuie sur Back.

---

## Aperçu de l'architecture

```mermaid
graph TD
    subgraph "Framework d'interface"
        UIManager["UIManager<br/>(cycle de vie de l'écran, thème, verrou)"]
        GenericScreen["GenericScreen<br/>(écran LVGL + conteneur)"]
        PanelComponent["PanelComponent<br/>(liste d'éléments pilotée par le codeur)"]
        VirtualButtons["VirtualButtonsComponent<br/>(3 boutons en bas)"]
        FirmwareStatus["FirmwareStatusComponent<br/>(barre d'état en haut à droite)"]
        ConnectionStatus["ConnectionStatusComponent<br/>(icône de transport en haut à gauche)"]
    end

    subgraph "Espace de noms jogScreen"
        CREATE["create()"]
        AXIS_DISPLAY["updateAxisDisplay()"]
        POS_DISPLAY["updatePositionDisplay()"]
        JOG_EXEC["executeJog()"]
        CONT_JOG["startContinuousJog()\nstopContinuousJog()"]
        MODE_MGR["updateJogUIMode()"]
        AXIS_VALUES["AxisValues map<br/>(pas / avance par axe)"]
    end

    subgraph "Services principaux"
        ESP3DValues["ESP3DValues<br/>(système observable)"]
        ESP3DSettings["ESP3DSettings<br/>(réglages NVS)"]
        GCodeHost["ESP3DGCodeHostService<br/>(chaîne de traitement gcode)"]
        GCodeHandler["esp3dGcodeHandler<br/>(envoi de gcode)"]
        Translation["ESP3DTranslationService"]
    end

    subgraph "Matériel d'entrée"
        Switch["Interrupteur 4 pos.<br/>(sélecteur d'axe / verrou)"]
        Encoder["Codeur rotatif"]
        Touch["Tactile / boutons virtuels"]
    end

    CREATE --> GenericScreen
    CREATE --> PanelComponent
    CREATE --> FirmwareStatus
    CREATE --> ConnectionStatus
    CREATE --> VirtualButtons

    AXIS_DISPLAY --> UIManager
    AXIS_DISPLAY --> POS_DISPLAY
    MODE_MGR --> VirtualButtons
    MODE_MGR --> PanelComponent

    JOG_EXEC --> GCodeHandler
    CONT_JOG --> GCodeHandler
    CONT_JOG --> GCodeHost

    Switch -->|switch_event_cb| AXIS_DISPLAY
    Encoder -->|encoder_event_handler| PanelComponent
    Touch -->|onButton*Press/Release| MODE_MGR

    ESP3DValues -->|on_positions_update| POS_DISPLAY
    ESP3DValues -->|on_axis_count_update| AXIS_DISPLAY
    ESP3DValues -->|on_connection_status_update| UIManager
    ESP3DValues -->|on_planner_buffer_update| AXIS_DISPLAY
    ESP3DValues -->|on_pins_state_update| AXIS_DISPLAY

    ESP3DSettings --> AXIS_VALUES
    Translation --> AXIS_VALUES
```

---

## Disposition de l'écran

```
┌──────────────────────────────────────────────┐
│ [ConnStatus]               [FirmwareStatus]  │
│                                              │
│              ┌──────┐                        │
│              │  X   │   ← Axis chip/button   │
│              └──────┘                        │
│   ┌──────────────────────────────────────┐   │
│   │           123.456                    │   │  ← WPos (big label)
│   │         MPos:125.000                 │   │  ← MPos (small label)
│   └──────────────────────────────────────┘   │
│   ┌─────────────┐  ┌─────────────────────┐   │
│   │  1.000mm    │  │  3000mm/min         │   │  ← Step / Feedrate buttons
│   └─────────────┘  └─────────────────────┘   │
│   ████████████████████████████░░░░░░░░░░░░░  │  ← Planner buffer bar
│                                              │
│   [X][Y][Z]           [A][B][C]              │  ← Limit/probe pin indicators
│                                              │
│  [home] [homeAll]          [zero]            │  ← Home / Zero buttons
│──────────────────────────────────────────────│
│  [OK/Jog-] [mode]          [Back/Jog+]      │  ← Virtual buttons
└──────────────────────────────────────────────┘
```

### UI Elements

| Élément | Objet LVGL | Description |
|---|---|---|
| Puce d'axe | `btnAxe` + `axe_label` | Affiche la lettre de l'axe actuel (X/Y/Z/A/B/C) ou une icône de verrou ; appuyable pour parcourir les axes (tactile uniquement) ou les axes étendus (interrupteur matériel + plus de 4 axes) |
| Bouton Position | `position_btn` | Contient la grande étiquette WPos et la petite étiquette MPos ; est aussi l'élément de panneau `jog`. a14 : badge d'unité (`mm` / `in` des positions signalées, degrés pour un axe rotatif) en haut à droite et badge du WCS actif (`G54`…, `---` tant qu'inconnu) en bas à droite ; le bouton est élargi pour les badges et glisse tant que le bouton d'édition personnalisé est affiché |
| Bouton Pas | `step_btn` | Parcourt les tailles de pas préréglées + l'emplacement Personnalisé ; est l'élément de panneau `step` |
| Bouton Avance | `feedrate_btn` | Parcourt les avances préréglées + l'emplacement Personnalisé ; est l'élément de panneau `feedrate` |
| Barre du planificateur | `planner_progress_bar` | Barre colorée indiquant la mémoire tampon libre du planificateur (vert/jaune/rouge) |
| Indicateurs de broches | `pins_labels[0..5]` | Puces carrées pour X/Y/Z (ligne linéaire) et A/B/C (ligne rotative) ; masquées sauf si cette broche est active |
| Bouton Origine | `home_btn` | Ramène l'axe actuel à son origine (`$H{axis}`) ; masqué lorsque le retour à l'origine d'un seul axe est désactivé |
| Bouton Tout ramener à l'origine | `home_all_btn` | Ramène tous les axes à l'origine (`$H`) ; masqué lorsqu'aucun axe ne possède de cycle d'origine |
| Bouton Zéro | `zero_btn` | Met WPos à zéro pour l'axe actuel avec `G10 L20 P0 {axis}0` (a14, était `G92`) : le zéro est défini dans le WCS actif et enregistré par le contrôleur ; `G92` est un décalage temporaire ajouté à chaque WCS, perdu à l'extinction sur grbl. Identique à l'écran de sonde, FluidDial et ESP3D-WebUI |
| Bouton WCS (a14) | — | Chaque appui active le système de coordonnées de travail suivant (G54 → G59 → G54), envoyé immédiatement comme Origine / Zéro. Son texte indique le WCS que l'appui suivant enverra ; désactivé sauf si inactif, connecté, déverrouillé et aucune tâche en cours (`gcStateScreen::canChangeModalState()`) ; un WCS envoyé mais pas encore signalé par `[GC:]` permet à un second appui rapide de continuer à partir de celui-ci |
| Bouton Stop Jog (a14) | — | Remplace Home / Home All / WCS / Zero tant que l'état de la machine est Jog ou Home (affiché même lorsque la machine est verrouillée). En Jog : purge des lignes de jog en attente, puis un unique `0x85` temps réel. En Home : réinitialisation logicielle (le cycle de homing ignore l'annulation du jog et le feed hold), même séquence que STOP sur l'écran d'état ; l'icône est alors un stop |
| Indicateur d'édition | `edit_btn` | Petit symbole d'édition ; apparaît au-dessus de Step ou Feedrate lorsqu'on se trouve sur l'emplacement Custom en mode édition ; un appui ou une pression sur OK lance la saisie numérique |
| Boutons virtuels | `VirtualButtonsComponent` | 3 boutons dont la signification change selon `JogUIMode` |

---

## Modes de l'interface de jog

Le bouton virtuel central (Button 1) parcourt trois modes à chaque relâchement. Le mode détermine le rôle des boutons virtuels gauche (Button 0) et droit (Button 2).

```mermaid
stateDiagram-v2
    [*] --> NAVIGATION : create()

    NAVIGATION --> JOG_SEQUENTIAL : Button 1 released\nor OK pressed on jog item
    JOG_SEQUENTIAL --> JOG_CONTINUOUS : Button 1 released
    JOG_CONTINUOUS --> NAVIGATION : Button 1 released

    NAVIGATION --> NAVIGATION : Back released → return to main screen

    JOG_SEQUENTIAL --> JOG_SEQUENTIAL : Btn0 press = Jog-\nBtn2 press = Jog+

    JOG_CONTINUOUS --> JOG_CONTINUOUS : Btn0 hold = continuous Jog-\nBtn2 hold = continuous Jog+\nBtn0/2 release = stop jog
```

### Correspondance des modes

| Mode | Bouton 0 | Bouton 1 (centre) | Bouton 2 |
|---|---|---|---|
| **NAVIGATION** | OK — bascule le mode d'édition du codeur ; ou entre en mode jog lorsque l'élément de jog a le focus | Cycle de mode | Back |
| **JOG_SEQUENTIAL** | Jog − (pas unique à l'appui) | Cycle de mode | Jog + (pas unique à l'appui) |
| **JOG_CONTINUOUS** | Jog − (grande distance lors du maintien ; s'arrête au relâchement) | Cycle de mode | Jog + (grande distance lors du maintien ; s'arrête au relâchement) |

> **Contrainte LVGL** : les callbacks d'appui/relâchement des boutons s'exécutent sur le Core 1 à l'intérieur de la tâche LVGL. `startContinuousJog()` et `stopContinuousJog()` envoient du GCode via `esp3dGcodeHandler` et ne doivent jamais bloquer le thread LVGL. Voir [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) pour le modèle de threads.

---

## Gestion des axes

### Nombre d'axes et sélection

L'écran prend en charge 3 à 6 axes. Un interrupteur matériel 4 positions (positions 0 à 3) sélectionne l'axe actif. La position 3 est particulière :

- **`axis_count <= 3`** : position 3 = **état verrouillé** — bascule le verrou utilisateur ; la puce d'axe affiche une icône de verrou.
- **`axis_count = 4`** : position 3 = le 4e axe réel (A, ou U lorsque grblHAL `$376` le renomme).
- **`axis_count >= 5`** : position 3 = emplacement d'axe étendu qui parcourt A/B/C par appui sur la puce d'axe.

```mermaid
graph LR
    SW0["Interrupteur pos 0"] --> X["Axe X (idx 0)"]
    SW1["Interrupteur pos 1"] --> Y["Axe Y (idx 1)"]
    SW2["Interrupteur pos 2"] --> Z["Axe Z (idx 2)"]
    SW3["Interrupteur pos 3"] -->|"axis_count ≤ 3"| LOCK["Bascule du verrou utilisateur"]
    SW3 -->|"axis_count = 4"| A4["Axe A (idx 3)"]
    SW3 -->|"axis_count ≥ 5"| EXT["Emplacement ext. - parcourt A→B→C par appui sur la puce"]
```

> **Cartes uniquement tactiles** (`!ESP3D_HARDWARE_SWITCH_FEATURE`) : un appui sur la puce d'axe parcourt tous les axes réels dans l'ordre ordinal (X→Y→Z→A→B→C→X). La position de verrouillage est exclue du cycle tactile.

### Nommage des axes

`axisLetter(real_idx)` lit `ESP3DValuesIndex::axis_names` dans le système de valeurs. Cette chaîne est renseignée par grblHAL lorsque `$376` renomme les axes (p. ex. `"XYZUVW"`). FluidNC et grbl standard reviennent à `"XYZABC"`. La puce d'axe affichée et la lettre de commande GCode de jog utilisent la même source, la lettre est donc toujours fidèle au firmware.

---

## Gestion du Step et du Feedrate

### AxisValues Struct

Chaque axe réel (indices 0–5) possède une entrée `AxisValues` dans `axis_values_map` :

```cpp
struct AxisValues {
    std::vector<std::string> step_values;      // preset list from settings (e.g. "0.01;0.1;1;10")
    std::vector<std::string> feedrate_values;  // preset list from settings
    size_t current_step_index;                 // 0..step_values.size() (last = Custom slot)
    size_t current_feedrate_index;
    std::string step_unit;                     // "mm" / "in" / "deg"
    std::string feedrate_unit;                 // "mm/min" / "in/min" / "deg/min"
    std::string custom_step_value;             // session-only typed override; never persisted
    std::string custom_feedrate_value;
};
```

### Source des réglages

| Axe | Préréglages de pas (chaîne) | Préréglages d'avance (chaîne) | Index de pas enregistré (octet) | Index d'avance enregistré (octet) |
|---|---|---|---|---|
| X | `esp3d_x_jog_steps` | `esp3d_x_jog_feedrates` | `esp3d_x_jog_step_idx` | `esp3d_x_jog_feedrate_idx` |
| Y | `esp3d_y_jog_steps` | `esp3d_y_jog_feedrates` | `esp3d_y_jog_step_idx` | `esp3d_y_jog_feedrate_idx` |
| Z | `esp3d_z_jog_steps` | `esp3d_z_jog_feedrates` | `esp3d_z_jog_step_idx` | `esp3d_z_jog_feedrate_idx` |
| A | `esp3d_a_jog_steps` | `esp3d_a_jog_feedrates` | `esp3d_a_jog_step_idx` | `esp3d_a_jog_feedrate_idx` |
| B | `esp3d_b_jog_steps` | `esp3d_b_jog_feedrates` | `esp3d_b_jog_step_idx` | `esp3d_b_jog_feedrate_idx` |
| C | `esp3d_c_jog_steps` | `esp3d_c_jog_feedrates` | `esp3d_c_jog_step_idx` | `esp3d_c_jog_feedrate_idx` |

Les chaînes de préréglages sont séparées par des points-virgules. Depuis a14, les listes des axes linéaires contiennent une section par unité de travail (`"mm;0.01;0.1;1;10;50;100;in;0.001;0.01;0.1;1;2;4"`), et l'écran utilise la section de l'unité de jog active telle quelle, sans conversion (voir [jog_unit_lists.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/jog_unit_lists.md)) ; les axes rotatifs utilisent une liste simple en degrés. Les listes sont rechargées lorsque l'unité de jog change (les index sont restaurés depuis leurs réglages enregistrés, puis bornés). L'octet d'index sélectionné est persisté dans la NVS à chaque pas du codeur. Les index sont validés au chargement et remis à 0 s'ils sont hors limites, ce qui gère proprement les changements de listes de préréglages lors des mises à niveau du firmware. `axis_values_map` n'est pas vidé lors des transitions d'écran, sauf si `axis_count` change, ce qui préserve les index sélectionnés par l'utilisateur lorsqu'on revient à l'écran de jog.

### Emplacement personnalisé

Le cycliseur comprend un emplacement supplémentaire au-delà des préréglages (index == `step_values.size()`). Lorsqu'il est sélectionné :

- L'indicateur d'édition (`EDIT`) apparaît au-dessus du bouton Step ou Feedrate actif.
- Appuyer sur OK, ou toucher l'indicateur, ouvre [input_screen.md](physical_input.md) pour la saisie de nombres à virgule flottante.
- La valeur saisie est stockée dans `custom_step_value` / `custom_feedrate_value` — **uniquement pour la session, jamais écrite dans la NVS**.
- Si aucune valeur n'a encore été saisie, le premier préréglage est utilisé comme valeur de jog réelle afin que la machine ne reçoive jamais une chaîne de commande vide.

**Unité de jog (a14) :** pour les axes linéaires, l'unité de travail G20/G21 (`current_unit`), ou l'unité de rapport (`$13` / `report_inches`, `report_unit`) lorsque `esp3d_jog_position_unit` est activé (lu à chaque création de l'écran ; l'écran des paramètres recrée l'écran de jog au retour). Les axes rotatifs utilisent toujours des degrés / degrés par minute. Un changement d'unité de travail (ou d'unité de rapport en mode unité de position) recharge les listes et les libellés, de sorte que l'unité affichée corresponde toujours à celle appliquée par le firmware (sinon une erreur de 25,4×).

---

## Génération des commandes de jog

### Jog en pas unique (`executeJog`)

Construit et envoie :
```
$J=G91[unit]{axis}{sign}{step}F{feedrate}
```

`[unit]` (`jogUnitWord()`, non modal dans un `$J`) : axe rotatif → toujours `G21` (les degrés ne sont jamais mis à l'échelle, alors qu'un G20 modal pourrait les mettre à l'échelle sur un firmware traitant tous les axes comme linéaires) ; axe linéaire → aucun en mode classique (le G20/G21 modal s'applique), le mot d'unité de rapport en mode unité de position.

Avant l'envoi, le tampon du planner (`ESP3DValuesIndex::buffer_blocks`) est comparé à `ESP3D_PLANNER_BUFFER_SIZE_THRESHOLD = 5`. Si le nombre de blocs disponibles est inférieur ou égal à ce seuil, la commande est supprimée silencieusement afin d'éviter de saturer le planner de mouvement du firmware.

### Jog continu (`startContinuousJog` / `stopContinuousJog`)

Envoie un unique `$J=G91` avec une distance très grande afin que la machine effectue le jog jusqu'à annulation explicite :

```mermaid
sequenceDiagram
    participant User as Utilisateur (maintien du bouton)
    participant CB as onButton0/2Press
    participant Start as startContinuousJog()
    participant GCH as esp3dGcodeHandler
    participant FW as Firmware CNC
    participant Stop as stopContinuousJog()

    User->>CB: Bouton enfoncé
    CB->>Start: startContinuousJog(direction)
    Start->>GCH: GRBL_RT_JOG_CANCEL (temps réel, haute priorité)
    Start->>Start: purgeByRequestId(ESP3D_JOG_REQUEST_ID)
    Start->>Start: esp3d_hal::wait(20 ms)
    Start->>GCH: $J=G91{axis}[sign]10000F{feedrate}
    GCH->>FW: mouvement continu

    User->>CB: Bouton relâché
    CB->>Stop: stopContinuousJog()
    alt durée >= 1000 ms
        Stop->>GCH: GRBL_RT_JOG_CANCEL (temps réel, haute priorité)
        Stop->>Stop: purgeByRequestId()
    else durée < 1000 ms
        Stop->>Stop: purgeByRequestId()
        Stop->>GCH: GRBL_RT_JOG_CANCEL (temps réel, normal)
    end
    GCH->>FW: arrêt du mouvement
```

Le délai de 20 ms avant l'envoi de la commande de grande distance donne au firmware le temps de traiter l'annulation préalable au démarrage et de vider sa mémoire interne.

---

## Affichage de la position

```mermaid
sequenceDiagram
    participant FW as CNC Firmware
    participant Val as ESP3DValues
    participant CB as on_positions_update
    participant Gate as Throttle 250ms per group
    participant Label as LVGL Labels
    participant Timer as position_flush_timer 300ms

    FW->>Val: status report WPos and MPos
    Val->>CB: callback WPos group or MPos group
    CB->>Gate: check elapsed time for this group
    alt within 250 ms window
        Gate-->>CB: drop and set pending flag
        Timer->>Label: updatePositionDisplay sync stored value
    else outside window
        Gate-->>CB: pass and clear pending flag
        CB->>Label: lv_label_set_text
    end
```

**WPos** (position de travail) pilote le grand libellé. **MPos** (position machine) pilote le petit libellé `MPos:...`. Ils possèdent des horodatages de 250 ms et des indicateurs d'attente **indépendants**, car `handle()` distribue tous les rappels de position à partir d'un seul rapport d'état dans le même tick LVGL — un horodatage partagé ralentirait le second groupe chaque fois que le premier passe.

Le minuteur de vidage de 300 ms fonctionne en continu et n'appelle `updatePositionDisplay()` que lorsque l'un des indicateurs d'attente est défini. Cela garantit que l'affichage converge vers la valeur correcte même lorsque le mouvement s'est arrêté et qu'aucun autre rapport d'état n'arrive.

---

## Barre du tampon du planner

La barre fait correspondre les blocs tampon disponibles à 0–100 %. Les seuils de couleur sont calculés à partir de `planner_buffer_max_size` (lu depuis `ESP3DValuesIndex::planner_blocks` à la création) :

| Blocs disponibles | Couleur de la barre | Jeton de design |
|---|---|---|
| 0 – 5 | Rouge | `ESP3D_ACCENT_ALERT_COLOR` |
| 6 – `(5 + max/2)` | Jaune | `ESP3D_ACCENT_ACTION_COLOR` |
| Au-dessus du seuil jaune | Vert | `ESP3D_ACCENT_SELECT_COLOR` |

Le seuil rouge est fixé à 5 pour correspondre à `ESP3D_PLANNER_BUFFER_SIZE_THRESHOLD`. La frontière jaune/vert divise la plage restante en deux parties égales, de sorte que la barre soit visuellement proportionnelle quelle que soit la taille du planner du firmware.

---

## Système de verrouillage

L'écran participe à deux dimensions de verrouillage indépendantes gérées par `UIManager` :

| Type de verrouillage | Déclencheur | Appel UIManager | Effet visuel |
|---|---|---|---|
| **Verrouillage utilisateur** | Passage à la position 3 lorsque `axis_count <= 3` | `userSetLockState(true/false)` | Icône de verrou sur la puce d'axe ; bip de verrouillage |
| **Verrouillage système** | `server_status != "C"` ou `canSendData() == false` | `systemSetLockState(true/false)` | Jog/home/zero désactivés ; libellés atténués |

Les deux sont combinés dans `ui_manager.getLockState()`. Lorsque l'écran est verrouillé :
- Tous les boutons interactifs sont visuellement désactivés (`LV_STATE_DISABLED`).
- Les libellés de position sont atténués à l'aide du jeton d'opacité `text_disabled`.
- Le chemin de commande de jog est interrompu avant l'envoi.
- `updateAxisDisplay()` applique une détection de changement avant tout appel LVGL afin d'éviter un travail redondant à chaque rapport d'état.

`on_connection_status_update` planifie un `updateAxisDisplay()` différé de 1 seconde via `axis_refresh_timer` pour regrouper des changements d'état rapides et consécutifs et éviter la saturation du thread LVGL pendant la reconnexion.

---

## Boutons de homing

La visibilité est évaluée à chaque appel de `updateAxisDisplay()` à l'aide de trois fonctions utilitaires qui lisent dans `ESP3DValues` :

| Fonction utilitaire | Index de valeurs lu | Renvoie true lorsque |
|---|---|---|
| `canHomeAxis(idx)` | `homing_cycle_{x\|y\|z\|a\|b\|c}` | La valeur est `"1"` |
| `canHomeSingleAxis(idx)` | `homing_single_{x\|y\|z\|a\|b\|c}` | La valeur est `"1"` |
| `anyAxisCanHome()` | Parcourt tous les axes actifs via `canHomeAxis` | Au moins un axe renvoie true |

La disposition des boutons s'adapte dynamiquement à la combinaison visible :

Depuis a14, la rangée inférieure contient de 1 à 4 boutons, de gauche à droite Home, Home All, WCS, Zero (Zero conserve son emplacement à droite) : 1 = au centre, 2 = à gauche / à droite, 3 = à gauche / au centre / à droite, 4 = la largeur libre répartie en 5 espaces égaux (bords compris : les marges d'emplacement ne laissent pas assez de place pour 4 boutons dans une zone de 240 px de large). La taille des boutons est définie par résolution lorsque la valeur par défaut ne permet pas d'afficher 4 boutons (`res_320_240` : 45 px). `updateBottomButtons()` possède sa propre détection de changement, elle est donc appelée à chaque mise à jour susceptible de les modifier : les capacités de homing (`$/axes/*/homing/*` arrivent quelques secondes après la connexion, parfois après la construction de l'écran) et l'état de la machine. Pendant un jog ou un homing, seul Stop Jog est affiché (centré).

---

## Jog à la molette (a14)

Encodeur matériel tourné alors que l'élément de jog est actif ([handwheel_jog.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/handwheel_jog.md)) :

- Les événements d'encodeur LVGL ne sont que la **porte d'autorisation** (`handwheelOnGateEvent`) : écran réveillé, élément de jog actif, mode le permettant. Les crans réellement parcourus sont lus depuis le pilote d'encodeur (position absolue échantillonnée toutes les 10 ms, rien n'est perdu, voir [physical_input.md](physical_input.md)).
- **Sensibilité 0** (classique, `esp3d_jog_wheel_sensitivity`, lue à l'entrée de l'écran) : un seul `$J` par lot, distance = crans × pas, à la vitesse d'avance sélectionnée. Chaque cran est conservé même lorsque la machine ne peut pas suivre, et arrêter de tourner la molette n'annule rien : 1 cran = 1 pas complet.
- **Sensibilité 1–100 :** la vitesse d'avance suit la molette (vitesse de rotation × pas, plafonnée à la vitesse d'avance sélectionnée) ; au-dessus d'un seuil de vitesse (interpolation logarithmique entre les sensibilités 1 et 100, avec hystérésis et confirmation ; calibré le 2026-10-19 : lent 10–20, normal 20–80, rapide 290–700 crans/s) un cran vaut le pas suivant de la liste des pas ; la distance est plafonnée à ce que la machine peut suivre (arriéré estimé) et les crans situés au-delà sont supprimés. Rien n'est mis en file, donc arrêter de tourner la molette arrête l'axe sans annulation de jog.
- **Inversion de sens** (toute sensibilité) : annulation de jog `0x85` + purge des lignes de jog en file, puis le lot opposé est envoyé au tick suivant (le contrôleur a besoin d'environ 20 ms pour traiter l'annulation, `deferredJogSendCb`). Une inversion est traitée comme un réflexe d'urgence (retour de terrain du 2026-10-14).
- Les crans qui ne peuvent pas être envoyés maintenant (tampon du planner plein, annulation tout juste envoyée) sont conservés et réessayés au tick suivant tant que la porte est armée.

## Autres changements a14

- **Barre du planner :** le dénominateur (`planner_blocks`) est resynchronisé à chaque mise à jour, car il peut arriver après la création de l'écran ; une valeur maximale inconnue affiche la couleur neutre de sélection au lieu du rouge.
- Les mises à jour arrivant juste après `unsubscribe()` sont ignorées (même garde que `on_axis_count_update`).
- Le focus initial est restauré avec `setFocusedItem(id, true)` (pas de bip à la création).
- Le badge WCS est actualisé à chaque ouverture (grbl / grblHAL ne signalent l'état du parseur qu'à la connexion ; `$G` est renvoyé lorsque la connexion est établie).

---

## Intégration au composant Panel

Le `PanelComponent` gère trois éléments navigables à l'encodeur. Voir [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) pour le contrat complet du `PanelComponent`.

| Élément | Objet LVGL | Interaction en mode panel | Action de l'encodeur |
|---|---|---|---|
| `step_item_id` | `step_btn` | NAVIGATION → EDITING (OK) | Cycle des préréglages de pas (±1 emplacement, boucle vers Custom) |
| `feedrate_item_id` | `feedrate_btn` | NAVIGATION → EDITING (OK) | Cycle des préréglages de vitesse d'avance (±1 emplacement, boucle vers Custom) |
| `jog_item_id` | `position_btn` | Toujours EDITING lorsqu'il a le focus | Exécute un jog unique dans le sens de l'encodeur |

Le rappel unifié `onPanelEvent()` traite tous les événements du panel et applique un changement de mode automatique :

- Le focus sur `jog_item_id` en mode **NAVIGATION** → passage automatique en **JOG_SEQUENTIAL**.
- Le focus sur `step_item_id` ou `feedrate_item_id` en mode **JOG_SEQUENTIAL** → retour automatique en **NAVIGATION**.
- `suppress_focus_event_` empêche la réentrée pendant les transitions programmatiques.

> **Cartes tactiles uniquement** (`!ESP3D_HARDWARE_ENCODER_FEATURE`) : l'encodeur est émulé lorsqu'un élément du panel est actif. `setEncoderEmulation(true)` remappe le bouton 1 sur le pas dans le sens horaire (CW) et le bouton 2 sur le pas dans le sens antihoraire (CCW), en échangeant les icônes en conséquence. Voir [input_emulation.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/input_emulation.md) pour l'architecture complète de l'émulation.

---

## Abonnements aux événements

```mermaid
graph LR
    subgraph "Abonnements ESP3DValues actifs tant que l'écran est en vie"
        V1["axis_count\non_axis_count_update"]
        V2["pin_states\non_pins_state_update"]
        V3["buffer_blocks\non_planner_buffer_update"]
        V4["server_status\non_connection_status_update"]
        V5["position_wx/wy/wz/wa/wb/wc\non_positions_update"]
        V6["position_mx/my/mz/ma/mb/mc\non_positions_update"]
    end

    V1 --> A1["initializeAxisValues()\nupdateAxisDisplay()"]
    V2 --> A2["updatePinsStates()"]
    V3 --> A3["planner_progress_bar valeur + couleur"]
    V4 --> A4["UIManager verrouillage système\naxis_refresh_timer"]
    V5 --> A5["position_big_label (WPos)"]
    V6 --> A6["position_small_label (MPos)"]
```

Tous les abonnements sont nettoyés dans `prepareForDestruction()`. Chaque rappel se protège contre une livraison après désabonnement (une photo instantanée des valeurs en file peut arriver après le retour de `unsubscribe()`) grâce à une garde `jog_screen_obj_instance->isValid()` en entrée.

---

## Cycle de vie de l'écran

```mermaid
sequenceDiagram
    participant Caller as main_screen / UIManager
    participant JogCreate as jogScreen create
    participant Phase1 as LVGL timer phase 1
    participant Phase2 as LVGL timer phase 2
    participant Screen as GenericScreen

    Caller->>JogCreate: create()
    JogCreate->>JogCreate: ESP3D_TRANSITION_RESET
    JogCreate->>JogCreate: initializeAxisValues()
    JogCreate->>Screen: createScreenInstance() GenericScreen + PanelComponent
    JogCreate->>Screen: createAxisButton, createPositionButton, createPinsContainers
    JogCreate->>Screen: registerScreen UIManager + onScreenDestroy CB
    JogCreate->>Phase1: lv_timer_create différé

    Phase1-->>Screen: FirmwareStatusComponent, ConnectionStatusComponent, boutons step/feedrate, barre du planner
    Phase1->>Phase2: lv_timer_create différé

    Phase2-->>Screen: boutons home/zero/edit, setupPanelItems, setupEventCallbacks, setupSubscriptions, updateAxisDisplay

    Note over Screen: Écran entièrement interactif

    Caller->>JogCreate: Bouton Back relâché
    JogCreate->>Screen: cleanup_timer_cb prepareForDestruction
    Screen->>Screen: unsubscribe all, suppression des composants, retrait des callbacks
    Screen-->>Screen: LVGL LV_EVENT_DELETE déclenche onScreenDestroy
    Screen-->>Screen: suppression de jog_screen_obj_instance, désinscription de UIManager
```

La création est répartie en deux phases différées de timer LVGL (`ESP3D_DEFERED_SCREEN_CREATION_DELAY_MS` entre chacune) afin de rester dans le budget et d'éviter de priver les autres tâches LVGL de temps pendant la rafale d'initialisation.

Le focus et l'état d'édition (`last_focused_item_id`, `last_focused_was_editing`) survivent aux transitions d'écran. Le retour depuis l'écran de saisie de valeur personnalisée restaure l'élément de panneau précédemment actif et son mode d'édition exactement tels qu'ils étaient avant la transition.

---

## Résumé du flux de données

```mermaid
flowchart TD
    FW["CNC Firmware\n(grbl / FluidNC / grblHAL)"]

    subgraph "ESP3DValues observable"
        V1["server_status"]
        V2["axis_count"]
        V3["position_wx..wc / position_mx..mc"]
        V4["buffer_blocks"]
        V5["pin_states"]
        V6["homing_cycle_* / homing_single_*"]
    end

    FW -->|parsed status reports| V1 & V2 & V3 & V4 & V5 & V6

    subgraph "jog_screen callbacks"
        CB1["on_connection_status_update - system lock"]
        CB2["on_axis_count_update - re-init axis values"]
        CB3["on_positions_update - WPos/MPos labels throttled"]
        CB4["on_planner_buffer_update - progress bar"]
        CB5["on_pins_state_update - pin indicators"]
    end

    V1 --> CB1
    V2 --> CB2
    V3 --> CB3
    V4 --> CB4
    V5 --> CB5
    V6 -->|read on-demand by canHomeAxis| HBTNupdate["home button visibility"]

    subgraph "User input"
        SW["Hardware switch - switch_event_cb"]
        ENC["Encoder - encoder_event_handler"]
        BTN["Virtual buttons - onButton0/1/2 Press/Release"]
        TOUCH["Touch axis chip - onAxisButtonEvent"]
    end

    SW --> updateAxisDisplay["updateAxisDisplay()"]
    ENC --> PanelComponent["PanelComponent - onPanelEvent()"]
    BTN --> MODE["updateJogUIMode()"]
    TOUCH --> updateAxisDisplay

    PanelComponent -->|ON_CHANGE step| updateStepValue["updateStepValue(direction)"]
    PanelComponent -->|ON_CHANGE feedrate| updateFeedrateValue["updateFeedrateValue(direction)"]
    PanelComponent -->|ON_CHANGE jog| executeJog["executeJog()"]
    MODE -->|JOG_SEQUENTIAL Btn0/2 press| executeJog
    MODE -->|JOG_CONTINUOUS Btn0/2 press-release| ContJog["startContinuousJog()\nstopContinuousJog()"]

    executeJog --> GCH["esp3dGcodeHandler\n$J=G91{axis}{sign}{step}F{feedrate}"]
    ContJog --> GCH
    GCH --> FW
```

---

## Constantes et seuils clés

| Constante | Valeur | Objectif |
|---|---|---|
| `ESP3D_PLANNER_BUFFER_SIZE_THRESHOLD` | 5 | Nombre minimal de blocs libres du planner avant l'envoi d'une commande de jog |
| `CONTINUOUS_JOG_DISTANCE_LINEAR_MM` | 10 000 mm | Distance envoyée pour le jog linéaire continu (X/Y/Z) |
| `CONTINUOUS_JOG_DISTANCE_ROTARY_DEG` | 36 000 deg | Distance envoyée pour le jog rotatif continu (A/B/C) |
| `POSITION_DISPLAY_MIN_INTERVAL_MS` | 250 ms | Intervalle de limitation par groupe pour les mises à jour des libellés WPos/MPos |
| Période de position_flush_timer | 300 ms | Minuterie qui synchronise les libellés après une mise à jour limitée, lorsque le mouvement s'arrête |
| Seuil de la stratégie d'arrêt du jog continu | 1 000 ms | Durée au-delà de laquelle l'annulation temps réel est préférée au vidage de la file |

---

## Documentation associée

- [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) — architecture générale de l'interface basée sur les écrans, `GenericScreen`, `UIManager` et modèle de threads LVGL
- [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) — schémas de transition sûrs pour les minuteries, utilisés par `cleanup_timer_cb` et `transition_timer_cb`
- [Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) — encodeur matériel, commutateur à 4 positions et sous-système de boutons virtuels
- [input_emulation.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/input_emulation.md) — émulation d'encodeur pour les cartes tactiles uniquement (boutons 1/2 remappés en pas CW/CCW)
- [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) — pipeline GCode, `purgeByRequestId` et système de priorités utilisés par les commandes de jog et d'annulation
- [gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) — contrôle du flux du tampon du planner référencé par la barre de progression
- [ui_style_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) — `ThemeStyles`, `applyButtonDefaultStyle` et constantes de jetons de couleur utilisées dans tout cet écran


## Documents de conception (dépôt)

- [jog_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/jog_screen.md)
- [jog_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/jog_screen.md)
