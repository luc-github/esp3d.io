---
title: "Module FluidNC — Écran de changement d'outil"
---

# Module FluidNC — Écran de changement d'outil

L'**écran de changement d'outil** est l'interface spécifique à FluidNC pour gérer les changements d'outils CNC depuis le boîtier de commande. Il fournit deux modes de fonctionnement — un changement d'outil motorisé complet via la macro `atc_manual` de FluidNC (`M6T`) et un enregistrement instantané de l'outil sur place (`M61Q`) — ainsi que des affichages en temps réel des positions machine et de travail et un workflow de sonde optionnel après le changement.

---

## Table des matières

1. [Aperçu du module](#aperçu-du-module)
2. [Position dans l'architecture](#position-dans-larchitecture)
3. [Abstractions principales](#abstractions-principales)
   - [Machine à états du changement d'outil](#machine-à-états-du-changement-doutil)
   - [Modes de changement d'outil](#modes-de-changement-doutil)
   - [Éléments du panneau](#éléments-du-panneau)
4. [Architecture des composants](#architecture-des-composants)
5. [Flux de données et abonnements aux valeurs](#flux-de-données-et-abonnements-aux-valeurs)
6. [Affichage des positions et limitation](#affichage-des-positions-et-limitation)
7. [Modèle d'interaction utilisateur](#modèle-dinteraction-utilisateur)
   - [Boutons virtuels](#boutons-virtuels)
   - [Interaction avec le codeur du panneau](#interaction-avec-lencodeur-du-panneau)
   - [Flux de la demande de sonde](#flux-de-linvite-de-sonde)
8. [Cycle de vie de l'écran](#cycle-de-vie-de-lécran)
9. [Sécurité mémoire](#sécurité-mémoire)
10. [Constantes clés et délais d'attente](#constantes-et-délais-clés)
11. [Dépendances](#dépendances)

---

## Aperçu du module

| Propriété | Valeur |
|---|---|
| **Fichier** | `main/display/cnc/fluidnc/screens/change_tool_screen.cpp` |
| **Espace de noms** | `changeToolScreen` |
| **API publique** | `changeToolScreen::create()` |
| **Écran de retour** | `ESP3DScreenType::main` |
| **Firmware cible** | FluidNC uniquement |

L'écran est une implémentation **spécifique à FluidNC**. Les écrans équivalents pour les firmwares grbl et grblHAL se trouvent dans leurs propres modules frères. Les trois partagent l'infrastructure partagée du CNC décrite dans [cnc_shared.md](cnc_shared.md).

---

## Position dans l'architecture

```
UI Framework (UIManager, GenericScreen, PanelComponent, VirtualButtonsComponent)
       |
       +--> changeToolScreen::create()          [this module]
                  |
                  +--> FirmwareStatusComponent  [cnc_shared.md]
                  +--> ConnectionStatusComponent [fluidnc_module_connection_status.md]
                  +--> probeScreen              [fluidnc_module_probe.md]
                  +--> inputScreen::create()    [common_screens.md]
                  |
                  +--> ESP3DValues (subscribe)  [Core_Platform_&_Infrastructure.md]
                  +--> esp3dGcodeHandler        [CNC_Firmware_Integration.md]
```

L'écran est atteint depuis `main_screen.cpp` (voir [cnc_shared.md](cnc_shared.md) — navigation_screens) via `createScreen(ESP3DScreenType::change_tool)`.

---

## Abstractions principales

### Machine à états du changement d'outil

L'écran possède une énumération locale `ToolChangeState` qui pilote toutes les mises à jour de l'interface, les états des boutons et l'envoi du GCode. La machine à états progresse exclusivement par les callbacks d'état du firmware et les actions de l'utilisateur — jamais par interrogation périodique.

```
                     ┌─────────────────────────────────────────────────────┐
                     │                    create()                          │
                     ▼                                                      │
               ┌───────────┐                                               │
         ┌────▶│   IDLE    │◀── recovery (fw → IDLE after HOLD/error)     │
         │     └─────┬─────┘                                               │
         │           │ Button1 (START, CHANGE mode)                        │
         │           │ M6T<target> sent                                    │
         │           ▼                                                      │
         │  ┌──────────────────┐   Button1 (CANCEL)   ┌───────────────┐   │
         │  │ MOVING_TO_CHANGE │─────────────────────▶│   CANCELLED   │   │
         │  └────────┬─────────┘                       └───────────────┘   │
         │           │ fw → HOLD                                            │
         │           │ (atc_manual pauses)                                  │
         │           ▼                                                      │
         │  ┌──────────────────┐   Button1 (CANCEL)   ┌───────────────┐   │
         │  │  WAITING_USER    │─────────────────────▶│   CANCELLED   │   │
         │  └────────┬─────────┘                       └───────────────┘   │
         │           │ Button1 (RESUME)                                     │
         │           │ GRBL_RT_CYCLE_START sent                             │
         │           │ fw → RUN                                             │
         │           ▼                                                      │
         │  ┌──────────────────┐   Button1 (CANCEL)   ┌───────────────┐   │
         │  │    PROBING       │─────────────────────▶│   CANCELLED   │   │
         │  └────────┬─────────┘                       └───────────────┘   │
         │           │ fw → IDLE                                            │
         │           ▼                                                      │
         │     ┌──────────┐   Button1 (SET mode)   ┌───────────┐          │
         │     │ SUCCESS  │◀───────────────────────│   IDLE    │          │
         │     └──────────┘   M61Q sent            └───────────┘          │
         │                                                                  │
         │  ALARM / timeout (60s) → FAILED from any active state           │
         └──────────────────────────────────────────────────────────────────┘
```

**Chemin de récupération** : lorsque `last_firmware_state` contenait `HOLD` ou `error` et que le firmware passe à `IDLE`, tout état `FAILED` ou `CANCELLED` est automatiquement remis à `IDLE` (ou remis à `FAILED` si la cible est égale à l'outil courant en mode CHANGE).

**Gestion du délai d'attente** : si le délai de 60 secondes se déclenche alors que le firmware est encore occupé, `pending_timeout_revert` est défini et l'état FAILED est appliqué au callback d'état du firmware suivant plutôt qu'immédiatement, afin d'éviter une condition de concurrence entre la commande de retour et un changement d'état du firmware en cours.

---

### Modes de changement d'outil

| Mode | GCode envoyé | Comportement de FluidNC | Mouvement |
|---|---|---|---|
| **SET** (`M61Q`) | `M61Q<num>` | Enregistre le numéro d'outil uniquement dans l'état du parseur | Aucun |
| **CHANGE** (`M6T`) | `M6T<num>` | Déclenche la macro `atc_manual` : se déplace vers la position de changement, met en pause en HOLD, reprend après confirmation de l'utilisateur, sonde avec ETS | Oui |

L'intitulé du bouton de mode reflète le mode actif :
- **mode SET** : l'intitulé affiche `M61Q`
- **mode CHANGE** : l'intitulé affiche `TX >` où `X` est le numéro de l'outil courant

Appuyer sur le bouton de mode (ou appuyer sur le bouton 0 lorsque le mode a le focus) bascule instantanément entre les deux modes. La bascule est toujours instantanée — elle n'entre jamais en mode d'édition par le codeur.

---

### Éléments du panneau

Le panneau interactif contient exactement deux éléments gérés par `PanelComponent` :

| Constante | variable `panel_id` | Widget | Action |
|---|---|---|---|
| `ITEM_ID_MODE = 0` | `panel_id_mode` | `mode_btn` | Basculer entre les modes SET / CHANGE |
| `ITEM_ID_TARGET = 1` | `panel_id_target` | `target_btn` | Sélectionner l'outil cible (0–255) |

Les deux éléments sont désactivés chaque fois que l'état n'est pas éditable (`MOVING_TO_CHANGE`, `WAITING_USER`, `PROBING`) ou tant que `awaiting_probe_decision` est vrai.

---

## Architecture des composants

```
GenericScreen (screen_instance)
│
├── Container (lv_obj_t)
│   │
│   ├── createToolSelectorHeader()
│   │     mode_btn  ──┐
│   │     target_btn ─┴── PanelComponent (2 items)
│   │
│   ├── createPositionDisplay()
│   │     MPos title │ WPos title
│   │     X: [mpos]  │ [wpos]
│   │     Y: [mpos]  │ [wpos]
│   │     Z: [mpos]  │ [wpos]
│   │
│   └── createStatusBar()
│         status_label
│         status_spinner (hidden unless MOVING/PROBING)
│         └── createProbePromptButtons() (hidden until M61Q succeeds)
│               probe_btn │ ignore_btn
│
├── Overlays (on container)
│   ├── FirmwareStatusComponent
│   └── ConnectionStatusComponent
│
└── Bottom button bar (GenericScreen)
      Button 0: ok_b
      Button 1: change_b / stop_b  (dynamic)
      Button 2: back_b
```

### Groupes de variables statiques

Tout l'état de l'interface est stocké dans des variables statiques de portée fichier (écran à instance unique) :

| Groupe | Variables clés |
|---|---|
| Instances d'écran et de composants | `screen_instance`, `panel_component`, `firmware_status_component`, `connection_status_component` |
| Suivi de l'état | `current_state`, `current_mode`, `current_tool`, `target_tool`, `previous_tool`, `saved_target_tool` |
| Suivi du firmware | `last_firmware_state`, `pending_timeout_revert` |
| Flux de sonde | `awaiting_probe_decision`, `returning_from_probe` |
| Limitation des positions | `last_wpos_display_update_ms`, `last_mpos_display_update_ms`, `wpos_update_pending`, `mpos_update_pending` |
| Minuteries | `timeout_timer`, `position_flush_timer`, `transition_timer`, `cleanup_timer` |

---

## Flux de données et abonnements aux valeurs

L'écran s'abonne à 8 index dans le magasin observable [ESP3DValues](Core_Platform_and_Infrastructure.md) pendant `create()` et se désabonne dans `prepareForDestruction()`.

| Index | Callback | Effet |
|---|---|---|
| `parser_state` | `on_parser_state_update` | Extrait la valeur `T` → met à jour `current_tool` (états éditables uniquement) |
| `firmware_status` | `on_firmware_status_update` | Pilote toute la machine à états |
| `position_wx/wy/wz` | `on_positions_update` (WPos) | Met à jour les libellés WPos avec une limitation de 250 ms |
| `position_mx/my/mz` | `on_positions_update` (MPos) | Met à jour les libellés MPos avec une limitation de 250 ms |
| `server_status` | `on_connection_status_update` | Journalisé uniquement (aucune action dans l'interface) |

### `on_firmware_status_update` — Logique de transition

```
Received firmware status string
│
├── pending_timeout_revert == true?
│     YES → setToolChangeState(FAILED, timeout msg), clear flag, return
│
├── current_state == MOVING_TO_CHANGE?
│     "HOLD" in value → → WAITING_USER ("Install tool TN")
│
├── current_state == WAITING_USER?
│     "RUN" in value  → → PROBING
│
├── current_state == PROBING?
│     "IDLE" in value → → SUCCESS
│                         current_tool = target_tool
│                         auto-advance: target_tool = current_tool + 1
│
├── "ALARM" in value AND state is non-editable?
│     revertToolToFirmware(), → FAILED, cancel timeout_timer
│
└── (was HOLD/error) AND (now IDLE) AND (state is FAILED/CANCELLED)?
      → IDLE  (or FAILED if same-tool conflict in CHANGE mode)
```

### `on_parser_state_update` — Extraction de l'outil

La fonction utilitaire `extract_tool_from_parser_state()` appelle `esp3dGcodeHandler.extractValue(str, 'T')` pour analyser le champ `T` dans la chaîne d'état du parseur GCode de FluidNC (par exemple, `"G0 G54 G17 T2 F0 S0"`). Le résultat met à jour `current_tool` uniquement lorsque l'écran se trouve dans un état éditable.

---

## Affichage des positions et limitation

L'affichage des positions montre la position machine (MPos) et la position de travail (WPos) pour X, Y et Z simultanément. Comme le firmware émet les six axes en succession rapide au sein d'un seul cycle de rapport d'état, une limitation à deux niveaux empêche des mises à jour excessives des libellés LVGL.

**Niveau 1 — porte par callback (250 ms)**

```
on_positions_update(idx, value)
│
├── idx is wx/wy/wz?  → WPos group, check last_wpos_display_update_ms
│   └── interval < 250ms → wpos_update_pending = true, return (skip)
│   └── interval >= 250ms → read all 3 WPos from store, update labels, reset timestamp
│
└── idx is mx/my/mz?  → MPos group, check last_mpos_display_update_ms
    └── interval < 250ms → mpos_update_pending = true, return (skip)
    └── interval >= 250ms → read all 3 MPos from store, update labels, reset timestamp
```

**Niveau 2 — minuterie de vidange (300 ms)**

```
position_flush_timer_cb()  [runs every 300ms]
│
└── wpos_update_pending OR mpos_update_pending?
      YES → clear both flags, call updatePositionDisplay() (reads all 6 values from store)
      NO  → no-op
```

**Pourquoi des horodatages et des drapeaux distincts par groupe** : `handle()` distribue tous les callbacks de position provenant d'un même rapport d'état dans le même tick LVGL. Un horodatage partagé permettrait au passage de WPos de réinitialiser la porte pour MPos, privant un groupe de mises à jour. Un état distinct par groupe garantit que chacun progresse indépendamment.

**Pourquoi lire depuis le store plutôt que depuis la valeur du callback** : lorsque le premier callback d'un groupe passe la porte de limitation, les deux autres axes de ce groupe seraient bloqués. Relire `esp3dXValues.get_value()` à l'intérieur du callback qui passe garantit que les trois libellés sont mis à jour de manière atomique à partir des dernières valeurs stockées.

---

## Modèle d'interaction utilisateur

### Boutons virtuels

La configuration des boutons est dynamique — elle change à chaque appel de `setToolChangeState()` et `updateVirtualButtons()` :

| État | Bouton 0 | Bouton 1 | Bouton 2 |
|---|---|---|---|
| IDLE / SUCCESS / FAILED / CANCELLED | `ok_b` activé | `change_b` activé (si opération valide) | `back_b` activé |
| MOVING\_TO\_CHANGE / PROBING | désactivé | `stop_b` activé (CANCEL) | désactivé |
| WAITING\_USER | désactivé | `change_b` activé (RESUME) | désactivé |
| En attente de la décision de sonde | tous désactivés | tous désactivés | tous désactivés |

Une « opération valide » en mode CHANGE nécessite `current_tool != target_tool`. Le mode SET est toujours valide.

**Bouton 0 (OK)** — bascule l'encodeur entre `PANEL_NAVIGATION_MODE` et `PANEL_EDITING_MODE` pour l'élément TARGET ; bascule le mode instantanément lorsque l'élément MODE a le focus.

**Bouton 1** — sensible au contexte :

```
Button 1 released
│
├── awaiting_probe_decision → ignored
│
├── editable state (IDLE/SUCCESS/FAILED/CANCELLED)
│   ├── CHANGE mode
│   │   ├── current_tool == target_tool → FAILED (same tool error)
│   │   └── else → startToolChange() [M6T<target>]
│   └── SET mode → executeSetCurrentTool() [M61Q<target>]
│
├── WAITING_USER → send GRBL_RT_CYCLE_START → PROBING
│
└── MOVING_TO_CHANGE or PROBING → stopToolChange()
      revertToolToFirmware() [M61Q<previous_tool>]
      → CANCELLED
```

**Bouton 2 (BACK)** — bloqué pendant `MOVING_TO_CHANGE`, `WAITING_USER`, `PROBING` et `awaiting_probe_decision`. Sinon, il déclenche la séquence de nettoyage standard `ESP3D_TRANSITION_START` vers `RETURN_SCREEN` (principal).

### Interaction avec l'encodeur du panneau

| Événement | Élément | Effet |
|---|---|---|
| `ON_ACTIVE` sur MODE | bouton mode | Bascule CHANGE ↔ SET instantanément ; reste en mode navigation |
| `ON_ACTIVE` sur TARGET | bouton cible | Ouvre `inputScreen` pour la saisie numérique (0–255, 3 chiffres max) |
| `ON_CHANGE` (rotation de l'encodeur) sur TARGET | bouton cible | Incrémente/décrémente `target_tool` (boucle 0↔255) — uniquement en mode édition |
| `ON_FOCUS` | l'un ou l'autre | Simplement journalisé |

### Flux de l'invite de sonde

Après un `M61Q` réussi (mode SET), l'écran superpose deux boutons et désactive tout le reste pour proposer une sonde facultative de longueur d'outil :

```
executeSetCurrentTool()
│
├── M61Q<target> sent
├── current_tool = target_tool  (immediate, no wait)
└── showProbePrompt(true)
      awaiting_probe_decision = true
      Probe btn + Ignore btn shown
      status_label = "probe prompt" translation
      all panel items disabled
      all virtual buttons disabled

User taps "Probe tool"                User taps "Ignore"
│                                     │
├── showProbePrompt(false)            ├── showProbePrompt(false)
├── returning_from_probe = true       └── → SUCCESS ("Current tool set to TX")
├── prepareForDestruction()
├── navigate to probeScreen
│     probeScreen::setReturnScreen(change_tool)
│     probeScreen::clearResult()
│
└── (back in create() next cycle)
      handleProbeScreenReturn()
        getResult() == SUCCESS  → → SUCCESS ("Probe success")
        getResult() == FAILED   → → FAILED ("Probe failed")
        getResult() == CANCELLED/NONE → → SUCCESS ("Probe cancelled — tool set")
```

---

## Cycle de vie de l'écran

### Création (`create()`)

1. `ESP3D_SAVE_SOUND_STATE_AND_DISABLE` — coupe le son pendant la construction
2. Détruit tout `screen_instance` préexistant (protection contre une double création)
3. Réinitialise les drapeaux de transition via `ESP3D_TRANSITION_RESET`
4. Lit `parser_state` depuis le store → initialise `current_tool`
5. Restaure `target_tool` depuis `saved_target_tool` le cas échéant (préserve la sélection de l'utilisateur à travers les cycles FAILED/CANCELLED)
6. `new (std::nothrow) GenericScreen` avec 3 configurations de boutons virtuels
7. `createToolSelectorHeader()` → `PanelComponent` avec 2 éléments
8. `createPositionDisplay()` → 6 libellés de position
9. `createStatusBar()` → libellé de statut + spinner + boutons de l'invite de sonde (masqués)
10. `new (std::nothrow) FirmwareStatusComponent` + `ConnectionStatusComponent`
11. Démarre `position_flush_timer` (300 ms)
12. S'abonne à 8 indices `ESP3DValues`
13. Initialise les libellés de position à partir des valeurs actuelles du store
14. `setToolChangeState(IDLE or FAILED)` selon l'état actuel du firmware
15. `handleProbeScreenReturn()` — traite le résultat s'il revient de l'écran de sonde
16. `ESP3D_RESTORE_SOUND_STATE`

### Destruction (`prepareForDestruction()` + `onScreenDestroy()`)

`prepareForDestruction()` est protégée par `cleanup_executed` et `is_prepared_for_destruction` pour empêcher une double exécution. Elle :

1. Sauvegarde `target_tool` → `saved_target_tool` (pour FAILED/CANCELLED ; effacée sur SUCCESS)
2. Se désabonne des 8 indices `ESP3DValues`
3. Appelle `prepareForDestruction()` sur les trois composants
4. Supprime `timeout_timer` et `position_flush_timer`
5. Retire le callback d'événement LVGL de l'encodeur
6. Appelle `GenericScreen::prepareForDestruction()`
7. Met tous les pointeurs d'éléments UI à null (empêche les références pendantes vers des objets LVGL)

`onScreenDestroy()` (handler LVGL `LV_EVENT_DELETE`) supprime ensuite les objets C++ (`panel_component`, `firmware_status_component`, `connection_status_component`, `screen_instance`) et appelle `ui_manager.unregisterScreen()`.

### Persistance de l'outil cible

`saved_target_tool` (statique, initialisé à `-1`) fait le lien entre les appels successifs de `create()`. Après FAILED ou CANCELLED, la valeur est conservée afin que l'utilisateur n'ait pas à ressaisir sa cible. Sur SUCCESS, elle est remise à `-1` pour que la prochaine ouverture reparte de `current_tool + 1`.

---

## Sécurité mémoire

Ce module suit les règles du projet relatives à la sécurité mémoire embarquée (voir `docs/guides/esp32_memory_constraints.md`) :

| Pattern | Où il est appliqué |
|---|---|
| `new (std::nothrow)` | Les quatre objets alloués sur le tas (`GenericScreen`, `PanelComponent`, `FirmwareStatusComponent`, `ConnectionStatusComponent`) |
| Test de nullité + de validité après chaque allocation | garde `if (!ptr \|\| !ptr->isValid())`, journalisation de l'erreur, suppression, mise à nullptr, retour ou dégradation |
| `lv_obj_is_valid()` avant chaque accès LVGL | Toutes les déréférencations de pointeurs d'éléments UI |
| Tampons `snprintf` de taille fixe | Toute la mise en forme des chaînes — pas de `std::string` dans les chemins critiques |
| Aucune exception non interceptée dans le contexte LVGL | Pattern de dégradation : une superposition en échec est ignorée silencieusement plutôt que de lever une exception |
| Protection contre le double-free | Le drapeau `cleanup_executed` empêche `prepareForDestruction()` de s'exécuter deux fois |
| Nettoyage du callback d'encodeur | `lv_obj_remove_event_cb()` appelé dans `prepareForDestruction()` avant la suppression de l'objet LVGL |

---

## Constantes et délais clés

| Constante | Valeur | Rôle |
|---|---|---|
| `TOOL_CHANGE_TIMEOUT_MS` | 60 000 ms | Annule automatiquement l'opération M6T et revient à l'outil précédent si le firmware ne termine pas |
| `POSITION_DISPLAY_MIN_INTERVAL_MS` | 250 ms | Intervalle minimal entre les mises à jour des libellés par groupe d'axes (WPos et MPos suivis séparément) |
| Période du timer de vidage | 300 ms | Période de `position_flush_timer` (intervalle de limitation + 50 ms de marge) |
| `RETURN_SCREEN` | `ESP3DScreenType::main` | Cible de navigation pour le bouton 2 (BACK) |
| Plage de numéros d'outil | 0 – 255 | Plage valide pour `current_tool` et `target_tool` (`uint8_t`), boucle lors de la rotation de l'encodeur |
| Longueur maximale de l'éditeur de saisie | 3 chiffres | Imposée par `inputScreen` pour la saisie numérique de l'outil |

---

## Dépendances

| Module | Rôle |
|---|---|
| [fluidnc_module_connection_status.md](fluidnc_module_connection_status.md) | `ConnectionStatusComponent` et `ConnectionStatusConfig` — superposition affichant l'état du lien transport / serveur |
| [cnc_shared.md](cnc_shared.md) — `firmware_status` | `FirmwareStatusComponent` et `FirmwareStatusConfig` — superposition affichant la chaîne d'état FluidNC en direct |
| [fluidnc_module_probe.md](fluidnc_module_probe.md) | Sonde facultative de longueur d'outil après le changement ; résultat consommé via `probeScreen::getResult()` et `probeScreen::clearResult()` |
| [common_screens.md](common_screens.md) — boîtes de dialogue modales | `inputScreen::create()` pour la saisie numérique du numéro d'outil (0–255, 3 chiffres max) |
| [ui_components.md](ui_components.md) | `GenericScreen`, `PanelComponent`, `VirtualButtonsComponent`, `RotaryBaseComponent` |
| [Core_Platform_&_Infrastructure.md](Core_Platform_and_Infrastructure.md) — valeurs | Store observable `ESP3DValues` — `subscribe`, `unsubscribe`, `get_value` |
| [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md) — cnc\_fluidnc | `esp3dGcodeHandler.sendGcode()` envoie `M6T`, `M61Q`, `GRBL_RT_CYCLE_START` ; `extractValue()` analyse l'état du parser |
| [Core_Platform_&_Infrastructure.md](Core_Platform_and_Infrastructure.md) — traductions | `esp3dTranslationService.translate()` pour toutes les chaînes de libellés de l'UI |
| [ui_core.md](ui_core.md) | `UIManager` (`ui_manager`) — enregistrement des écrans, aides de style, angle d'orientation |


## Modifications a14

- **Détection du changeur d'outils (`$CD`).** L'écran appelle `esp3dGcodeHandler.requestToolChangerScan()` une fois par session contrôleur (à la création, ou lorsque le contrôleur se connecte après l'ouverture de l'écran). Tant que la réponse est en attente (`fw_tool_changer` = `s`), Start reste désactivé en mode M6T avec une explication ; avec `0` (pas de `atc:` / `m6_macro:`), M6T ne peut pas démarrer et le message signalant l'absence d'ATC explique pourquoi (effacé au retour à M61Q) ; `?` (inconnu) laisse M6T autorisé. Voir [cnc_fluidnc.md](cnc_fluidnc.md#analyse-du-changeur-doutils--cd-a14).
- **M6T sans changeur d'outils.** FluidNC met alors uniquement à jour le numéro d'outil : aucun mouvement, pas de HOLD, il reste Idle et émet `[GC:…T<n>]`. « Parser T == target pendant Idle » est considéré comme terminé dès que la machine est restée Idle pendant `TOOL_CHANGE_NO_ATC_SETTLE_MS` (1 s, environ 5 auto-reports à 200 ms) ; tout autre statut entre-temps (un ATC qui commence à bouger ou à se maintenir) annule cette décision. Rien n'est restauré et l'outil suivant est suggéré automatiquement, comme pour un changement terminé.
- **Annulation pendant un mouvement.** Annuler pendant `MOVING_TO_CHANGE` / `PROBING` envoie un feed hold et `requestResetBeforeResume()` : la reprise suivante devient un soft reset, donc la séquence annulée ne peut jamais redémarrer (comme pour le STOP de la sonde).
- **Aucun délai tant que l'utilisateur travaille.** Aucun délai ne s'exécute pendant que l'écran attend que l'utilisateur change l'outil (`WAITING_USER`) ; un nouveau `TOOL_CHANGE_TIMEOUT_MS` (60 s) démarre quand la séquence continue. Un délai en attente se termine uniquement sur IDLE : toute autre modification (par exemple HOLD → RUN après un Resume tardif) n'est pas la fin de la séquence ; une ALARM la termine via la gestion des alarmes.
- **Affichage des erreurs.** Les erreurs reçoivent une icône d'avertissement sous le message (couleur d'erreur, orange pour un avertissement) ; le message a une largeur fixe et défile au lieu d'aller d'un bord à l'autre. Les valeurs d'erreur sont comparées sans tenir compte de la casse (`ERROR:<code>` / `Error:…`).
- **Sonde depuis le changement d'outil.** « L'utilisateur a arrêté la sonde » et « sorti sans sonder » sont signalés comme « Ignore » : le M61Q a déjà réussi, rien n'a été annulé. L'écran de sonde ouvert depuis ici mesure Z et affiche une indication au lieu de `Idle`.
- **Protection de la coupure du son.** `SoundMuteGuard` (RAII) restaure l'état de coupure sauvegardé sur chaque chemin de sortie de `create()` (retour normal, retour anticipé, exception), afin que le buzzer ne puisse jamais rester coupé jusqu'au redémarrage.
- Petite unité `mm` / `in` après les titres MPos / WPos (unité des positions rapportées).

Flux UX : [change_tool_screen.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/change_tool_screen.md).

---

## Documents de conception (dépôt)

- [change_tool_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/change_tool_screen.md)
