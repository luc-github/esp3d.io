---
title: "Module grblHAL — Écran de changement d'outil"
---

# Module grblHAL — Écran de changement d'outil

## Introduction

Le module `grblhal_module_change_tool` implémente l'**écran de changement d'outil** pour la cible firmware grblHAL. Il fournit une interface utilisateur complète pour deux opérations distinctes de gestion des outils :

- **Mode CHANGE** (`T<n> M6`) : pilote l'intégralité du protocole manuel de changement d'outil de grblHAL — lit le mode de changement d'outil (`$341`), envoie la commande de mouvement, attend l'état "TOOL" en pause du firmware (acquitté automatiquement par le handler grblHAL), sonde éventuellement la nouvelle longueur d'outil avec le touche-outil (`$TPW`, modes 1-2 de `$341`), puis reprend l'usinage avec le cycle start (`~`).
- **Mode SET** (`M61Q<n>`) : met à jour instantanément le registre de l'outil courant du firmware sans aucun mouvement, puis invite éventuellement l'utilisateur à sonder le nouvel outil sur l'écran de sonde.

L'écran est intégré comme enfant du [`grblhal_module`](grblhal_module.md) et est accessible depuis l'écran principal via le routeur d'écrans standard ([`grblhal_module_screen_router`](grblhal_module_screen_router.md)).

---

## Aperçu de l'architecture

```mermaid
graph TD
    subgraph grblhal_module_change_tool
        CT_SCREEN[change_tool_screen.cpp]
        CT_SM[Machine d'états ToolChangeState]
        CT_MODE[ToolChangeMode - CHANGE / SET]
        CT_PANEL[PanelComponent\nBascule de mode + Outil cible]
        CT_POS[Affichage de position\nMPos / WPos X·Y·Z]
        CT_STATUS[Barre d'état + Spinner]
        CT_PROBE_PROMPT[Boutons d'invite de sonde]
    end

    subgraph UI_Framework
        GENERIC[GenericScreen]
        VBUTTONS[VirtualButtonsComponent]
        PANEL_COMP[PanelComponent]
        INPUT_SCR[inputScreen - éditeur numérique]
    end

    subgraph grblhal_shared_components
        FW_STATUS[FirmwareStatusComponent]
        CONN_STATUS[ConnectionStatusComponent]
        PROBE_SCR[probeScreen]
    end

    subgraph Core_Platform
        VALUES[ESP3DValues - magasin observable]
        GCODE[esp3dGcodeHandler]
        TRANS[ESP3DTranslationService]
    end

    CT_SCREEN --> GENERIC
    CT_SCREEN --> CT_SM
    CT_SCREEN --> CT_PANEL
    CT_SCREEN --> CT_POS
    CT_SCREEN --> CT_STATUS
    CT_SCREEN --> CT_PROBE_PROMPT
    GENERIC --> VBUTTONS
    CT_PANEL --> PANEL_COMP
    CT_SCREEN --> FW_STATUS
    CT_SCREEN --> CONN_STATUS
    CT_SCREEN --> INPUT_SCR
    CT_SCREEN --> PROBE_SCR
    CT_SM --> GCODE
    CT_SCREEN --> VALUES
    CT_SCREEN --> TRANS
```

---

## Protocole de changement d'outil manuel de grblHAL

L'implémentation du mode CHANGE suit fidèlement le [protocole de changement d'outil manuel de grblHAL](https://github.com/grblHAL/core/wiki/Manual-tool-change-protocol) :

```
$341 (single-setting query: tool change mode)
  │
  └─► T<n> M6   (refused if $341 = 4: M6 ignored)
        │
        └─► grblHAL enters "TOOL" paused state
                 │
                 └─► grblHAL handler sends 0xA3 realtime ack (automatic)
                          │
                          └─► User physically installs tool
                                   │
                                   ├─► (Optional, $341 = 1/2) Pendant sends $TPW
                                   │        └─► Tool-setter probe cycles
                                   │
                                   └─► Pendant sends ~ (cycle start)
                                            │
                                            └─► grblHAL returns to IDLE
```

Le flux est partagé avec l'interface web (un flux identique des deux côtés) : [`tool_change_webui_pendant_consensus.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/tool_change_webui_pendant_consensus.md).

### Acquittement automatique (gestionnaire grblHAL)

L'acquittement relève de l'infrastructure, et non d'une action d'écran. `ESP3DGCodeHandlerService::processStatus()` envoie `0xA3` à chaque entrée dans l'état Tool observée dans un rapport d'état, quelle que soit l'origine du M6 (cet écran, la console, une macro, un job, l'interface web), même lorsque l'écran de changement d'outil n'est pas ouvert. Un seul acquittement par séjour dans Tool (`_tool_ack_sent`, remis à zéro par tout autre état et à la reconnexion). Il n'est envoyé que lorsque le boîtier de commande peut émettre (`canSendNormalCommand()` : MPG ACTIVE, ou MPG désactivé) ; un boîtier de commande PASSIF n'envoie rien. Il n'y a pas de propriété : ouvrir l'écran alors que la machine est en Tool reprend le flux dans `WAITING_USER`, quel que soit l'auteur du changement.

### Mode de changement d'outil (`$341`)

| `$341` | Comportement grblHAL | Écran |
|---|---|---|
| 0 | Changement manuel normal, sans touch off | Pas de bouton `$TPW` |
| 1 | `$TPW` sonde à la position actuelle | Bouton `$TPW`, guide *jog au-dessus du touche-pièce* |
| 2 | `$TPW` se déplace vers G59.3 de lui-même | Bouton `$TPW` |
| 3 | Touch off automatique @ G59.3 au démarrage du cycle | Pas de bouton `$TPW`, sonde du firmware pendant `COMPLETING` |
| 4 | M6 ignoré | CHANGE refusé (*utilisez M61Q*) |
| inconnu | Aucune réponse en 3 s, ou une erreur | Identique à 2 |

`ESP3DGCodeHandlerService::requestToolChangeModeRead()` définit `fw_tool_change_mode` à `"s"`, envoie `$341` ; la réponse `$341=<n>` définit `"0"`..`"4"`, un `error:` reçu en attente définit `"?"`.

> **Important** : grblHAL utilise la syntaxe standard `T<n> M6`. La forme `M6T<n>` propre à FluidNC n'est **pas** utilisée ici. Voir [`fluidnc_module_change_tool`](fluidnc_module_change_tool.md) pour l'équivalent côté FluidNC.

---

## Modes de changement d'outil

```mermaid
graph LR
    subgraph "Panel Item 0 - Mode Toggle"
        SET["M61Q (SET mode)\nM61Q&lt;n&gt; - no motion\nUpdates firmware tool register only"]
        CHANGE["T&lt;n&gt; &gt; (CHANGE mode)\nT&lt;n&gt; M6 - full protocol\nPhysical tool swap required"]
    end
    SET <-->|"Encoder tap or OK button"| CHANGE
```

| Mode | GCode envoyé | Mouvement | Étapes du protocole | Option de sonde |
|---|---|---|---|---|
| **SET** (`M61Q`) | `M61Q<n>` | Aucun | Mise à jour instantanée du registre | Oui — navigue vers [`probeScreen`](grblhal_module_probe.md) via l'invite de sonde |
| **CHANGE** (`T<n> M6`) | `$341`, puis `T<n> M6` | Oui | Protocole complet, acquittement automatique | `$TPW` intégré pendant l'état WAITING_USER (`$341` 1/2) |

---

## Machine d'états

L'écran possède une machine d'états mono-thread (`ToolChangeState`) pilotée exclusivement par des callbacks d'état du firmware exécutés sur le thread LVGL (Core 1).

```mermaid
stateDiagram-v2
    [*] --> IDLE : create()

    IDLE --> CHECKING_MODE : Bouton1 (mode CHANGE)\nrequestModeThenStart() - $341 envoyé
    IDLE --> SUCCESS : Bouton1 (mode SET)\nexecuteSetCurrentTool() - M61Q envoyé

    CHECKING_MODE --> MOVING_TO_CHANGE : $341 = 0-3 / inconnu / 3 s\nstartToolChange() - T&lt;n&gt; M6 envoyé
    CHECKING_MODE --> FAILED : $341 = 4 (M6 ignoré)
    CHECKING_MODE --> CANCELLED : Bouton1 Annuler (rien envoyé)

    MOVING_TO_CHANGE --> WAITING_USER : Le statut FW contient "TOOL"\n(le handler acquitte 0xA3) timeout annulé
    MOVING_TO_CHANGE --> CANCELLED : Bouton1 Annuler\nabortToolChange() - soft reset

    WAITING_USER --> PROBING : Bouton0 Sonder ($341 1/2)\nsendToolProbe() - $TPW envoyé
    WAITING_USER --> COMPLETING : Bouton1 Terminer\ncycle start ~ envoyé

    PROBING --> WAITING_USER : Le FW revient à "TOOL"\naprès détection du mouvement
    PROBING --> CANCELLED : Bouton1 Annuler

    COMPLETING --> SUCCESS : Le statut FW contient "IDLE"\ncurrent_tool mis à jour

    SUCCESS --> IDLE : Bouton1 START à nouveau
    FAILED --> IDLE : Bouton1 START à nouveau
    CANCELLED --> IDLE : Bouton1 START à nouveau

    MOVING_TO_CHANGE --> FAILED : ALARM ou timeout de 60 s
    WAITING_USER --> FAILED : ALARM
    PROBING --> FAILED : ALARM ou timeout de 60 s
    COMPLETING --> FAILED : ALARM ou timeout de 60 s
```

### Descriptions des états

| État | Description |
|---|---|
| `IDLE` | Prêt. Le panneau et le sélecteur d'outil cible sont modifiables. Les deux modes sont disponibles. |
| `CHECKING_MODE` | `$341` envoyé. En attente de la réponse (3 s) avant `T<n> M6`. Annulation possible (rien n'a encore été envoyé à la machine). |
| `MOVING_TO_CHANGE` | `T<n> M6` envoyé. En attente que le firmware atteigne l'état en pause "TOOL". Délai d'expiration de 60 s actif. Annulation possible. |
| `WAITING_USER` | Firmware à l'état "TOOL", acquitté par le gestionnaire. L'utilisateur doit installer physiquement le nouvel outil. `$TPW` (sonde, `$341` 1/2 ou inconnu) et `~` (fin) disponibles. Texte d'assistance selon `$341`. Pas de délai d'expiration — piloté par l'utilisateur. |
| `PROBING` | `$TPW` envoyé. En attente de la fin du cycle de sonde du tool setter. Détecté lorsque le firmware revient à l'état "TOOL" après l'avoir quitté. Délai d'expiration de 60 s actif. |
| `COMPLETING` | Début de cycle `~` envoyé. En attente du retour du firmware à "IDLE". |
| `SUCCESS` | Opération terminée. `current_tool` mis à jour en `target_tool`. Panneau réactivé. |
| `FAILED` | Échec de l'opération (alarme, délai d'attente dépassé ou erreur d'outil identique). Panneau réactivé pour une nouvelle tentative. |
| `CANCELLED` | Abandonné par l'utilisateur. Réinitialisation logicielle émise, puis récupération (voir *Alarme et récupération d'erreur*) : `M61Q<previous_tool>` uniquement une fois en état Idle et uniquement si le numéro d'outil a changé. |

---

## Composition des composants

```mermaid
graph TD
    subgraph "GenericScreen - ESP3DScreenType::change_tool"
        SCREEN_OBJ[lv_screen root]
        CONTAINER[Rotatable container]
        VBTN["VirtualButtonsComponent\n3 hardware-mapped buttons"]
    end

    subgraph "Container children"
        HEADER["Tool Selector Header\nmode_btn + target_btn\nmanaged by PanelComponent"]
        POS["Position Display\nMPos X/Y/Z  ·  WPos X/Y/Z\n6 live labels"]
        STATUS_BAR["Status Bar\nstatus_label + spinner\nprobe_prompt_container"]
        FW_OVL["FirmwareStatusComponent\n(overlay)"]
        CONN_OVL["ConnectionStatusComponent\n(overlay)"]
    end

    CONTAINER --> HEADER
    CONTAINER --> POS
    CONTAINER --> STATUS_BAR
    CONTAINER --> FW_OVL
    CONTAINER --> CONN_OVL
    SCREEN_OBJ --> VBTN
```

### Éléments du panneau

Le `PanelComponent` gère deux éléments interactifs dans l'en-tête du sélecteur d'outil :

| Constante | Rôle dans le panneau | Libellé par défaut | Interaction |
|---|---|---|---|
| `ITEM_ID_MODE` (`panel_id_mode`) | Bouton de bascule de mode | `M61Q` ou `T<n> >` | Appui sur l'encodeur → bascule instantanée CHANGE ↔ SET |
| `ITEM_ID_TARGET` (`panel_id_target`) | Bouton d'outil cible | `T<n>` | Molette de l'encodeur → incrément/décrément · appui → ouvre l'[`inputScreen`](common_screens.md) numérique (plage 0–255) |

La navigation à l'encodeur fait défiler le focus entre ces deux éléments. En mode SET, le libellé du bouton de mode affiche `M61Q` ; en mode CHANGE, il affiche `T<n> >` où `<n>` est `current_tool`.

---

## Abonnements aux valeurs

L'écran s'abonne, lors de sa création, aux observables [`ESP3DValues`](values.md) suivants et se désabonne dans `prepareForDestruction()` :

| Index de valeur | Callback | Objectif |
|---|---|---|
| `parser_state` | `on_parser_state_update` | Lit le champ `T` pour suivre le numéro `current_tool` |
| `firmware_status` | `on_firmware_status_update` | Pilote principal de la machine d'états (transitions TOOL / IDLE / ALARM / HOLD) |
| `position_wx` `position_wy` `position_wz` | `on_positions_update` | Met à jour l'affichage WPos (limité par groupe) |
| `position_mx` `position_my` `position_mz` | `on_positions_update` | Met à jour l'affichage MPos (limité par groupe) |
| `server_status` | `on_connection_status_update` | Surveillance de la connexion (journalisée ; superpositions gérées par `ConnectionStatusComponent`) |
| `fw_tool_change_mode` | `on_tool_change_mode_update` | Réponse à `$341` en `CHECKING_MODE` (`"s"` en attente, `"0"`..`"4"`, `"?"`) |

---

## Limitation de la fréquence d'affichage de la position

Les mises à jour de position arrivent à haute fréquence depuis l'interrogation de l'état du firmware. Une limitation à deux niveaux empêche les redessins LVGL excessifs tout en garantissant une cohérence à terme.

```mermaid
flowchart TD
    CB["callback on_positions_update\n(un des 6 index d'axe)"] --> WHICH{"WPos ou MPos\ngroupe ?"}
    WHICH -->|WPos| WT{"now − last_wpos_ms\n< 250 ms?"}
    WHICH -->|MPos| MT{"now − last_mpos_ms\n< 250 ms?"}

    WT -->|Oui| WP["wpos_update_pending = true\nreturn early"]
    WT -->|Non| WU["Mettre à jour les 3 libellés WPos\ndepuis le magasin de valeurs\nlast_wpos_ms = now"]

    MT -->|Oui| MP["mpos_update_pending = true\nreturn early"]
    MT -->|Non| MU["Mettre à jour les 3 libellés MPos\ndepuis le magasin de valeurs\nlast_mpos_ms = now"]

    subgraph "Minuteur de vidange - période de 300 ms"
        FT["position_flush_timer_cb"] --> CHECK{"wpos_pending or\nmpos_pending?"}
        CHECK -->|Oui| SYNC["updatePositionDisplay\nles 6 libellés depuis le magasin"]
        CHECK -->|Non| NOOP["no-op"]
    end
```

**Justification de la conception** : WPos et MPos conservent des horodatages et des drapeaux d'attente distincts, car les six callbacks de position sont déclenchés dans le même tick LVGL (à partir d'un seul rapport d'état du firmware). Un horodatage partagé priverait le groupe qui se déclenche en second ; un drapeau partagé serait effacé lorsqu'un groupe passe le filtre pendant que l'autre est encore en attente.

---

## Mappage des boutons virtuels

Les libellés des boutons et les états activés changent dynamiquement en fonction de `current_state` et de l'état du firmware. Toutes les mises à jour passent par `updateVirtualButtons()`.

| État | Bouton 0 (gauche) | Bouton 1 (centre) | Bouton 2 (droite) |
|---|---|---|---|
| `IDLE` / `SUCCESS` / `FAILED` / `CANCELLED` | `ok_b` ✓ | `change_b` (activé uniquement si fw=IDLE et opération valide) | `back_b` ✓ |
| `CHECKING_MODE` / `MOVING_TO_CHANGE` / `PROBING` / `COMPLETING` | — | `stop_b` Annuler | — |
| `WAITING_USER` | `zero_b` sonde $TPW (`$341` 1/2 ou inconnu uniquement) | `play_b` Terminer (~) | — |
| *En attente de la décision de sonde* | désactivé | désactivé | désactivé |

Le bouton central est en outre désactivé en mode CHANGE lorsque `current_tool == target_tool` (changement sans effet), et tant qu'une annulation / une récupération d'erreur est en attente.

---

## Commandes GCode émises

Toutes les commandes passent par `esp3dGcodeHandler` (voir [`cnc_grblhal`](cnc_grblhal.md)) :

| Opération | Commande | `ESP3DCommandType` | Priorité |
|---|---|---|---|
| Lecture du mode de changement d'outil | `$341` (`requestToolChangeModeRead()`) | `normal` | par défaut |
| Démarrage du changement d'outil | `T<n> M6` | `normal` | par défaut |
| Acquitter la pause (handler grblHAL, automatique) | `0xA3` (`GRBLHAL_RT_TOOL_ACK`) | `realtime` | haute |
| Sonde de réglage d'outil | `$TPW` | `normal` | par défaut |
| Reprise de l'usinage | `~` (`GRBL_RT_CYCLE_START`) | `realtime` | haute |
| Abandon / annulation | `0x18` (`GRBL_RT_SOFT_RESET`) | `realtime` | haute |
| Définir le registre d'outil | `M61Q<n>` | `normal` | par défaut |
| Récupération : relecture de l'outil une fois Idle | `$G` | `normal` | par défaut |
| Retour arrière après annulation/timeout/alarme (uniquement si l'outil a changé) | `M61Q<previous_tool>` | `normal` | par défaut |

---

## Navigation vers les sous-écrans

```mermaid
sequenceDiagram
    participant User
    participant CT as change_tool_screen
    participant IN as inputScreen
    participant PR as probeScreen

    User->>CT: Appui sur target_btn
    CT->>IN: inputScreen::create(numeric, 0-255)
    IN-->>CT: inputEditorCallback(value)
    CT->>CT: target_tool mis à jour

    User->>CT: Mode SET → Bouton1 START
    CT->>CT: executeSetCurrentTool() - M61Q envoyé
    CT->>CT: showProbePrompt(true)

    User->>CT: bouton « Probe Tool » dans l'invite
    CT->>PR: setReturnScreen(change_tool)\nclearResult()\ncreate()
    PR-->>CT: handleProbeScreenReturn()
    CT->>CT: getResult() mappé vers\nSUCCESS / FAILED / SUCCESS(cancelled)
```

Lorsque l'utilisateur appuie sur « Ignorer » dans l'invite de sonde, l'opération reste `SUCCESS` (M61Q a déjà réussi) sans quitter l'écran.

---

## Gestion des délais d'attente

Un minuteur LVGL de 60 secondes (`TOOL_CHANGE_TIMEOUT_MS = 60 000 ms`) est créé lorsque :
- `T<n> M6` is sent (`MOVING_TO_CHANGE` state)
- `$TPW` is sent (`PROBING` state)
- Le début de cycle `~` est envoyé (état `COMPLETING`)

Aucun délai d'attente n'est actif en `WAITING_USER`. Un minuteur distinct de 3 s (`TOOL_CHANGE_MODE_READ_TIMEOUT_MS`) borne `CHECKING_MODE` : à l'expiration, le mode est inconnu et le changement se poursuit.

À l'expiration du minuteur de 60 s : `abortToolChange(FAILED, "Timeout", reset)` — réinitialisation logicielle `0x18`, `FAILED` affiché immédiatement, puis la récupération décrite ci-dessous.

Le minuteur de délai est annulé quand :
- Le firmware atteint l'état "TOOL" (`MOVING_TO_CHANGE` → `WAITING_USER` — piloté par l'utilisateur à partir de là).
- Le firmware revient à `IDLE` (`COMPLETING` → `SUCCESS`).
- `$TPW` probe completes (`PROBING` → `WAITING_USER`).
- L'utilisateur annule, ou une ALARM arrive (`abortToolChange()`).

---

## Alarme et récupération des erreurs

L'annulation, le délai d'attente et l'alarme partagent une même règle de récupération (consensus §2) : `abortToolChange()` envoie la réinitialisation logicielle (pas après une alarme : la machine est déjà arrêtée) et définit `recovery_pending`. Tant que la machine est en ALARM, l'écran affiche *Alarme : déverrouillage requis ($X)* et n'envoie **pas** `M61Q` (G-code verrouillé → erreur 9). Une fois en Idle, `startRecoveryRead()` envoie `$G` et `recovery_timer_cb` lit l'état du parseur 1 s plus tard (`TOOL_CHANGE_RECOVERY_READ_MS` ; les valeurs ne notifient qu'en cas de changement) : `M61Q<previous_tool>` n'est envoyé que si le numéro d'outil du firmware est différent. Un changement non démarré depuis cet écran (`previous_tool_valid` faux : repris depuis l'état Tool) ne fait l'objet d'aucune annulation. Une récupération interrompue par la sortie de l'écran reprend à sa réouverture lorsque la machine est en Idle.

```mermaid
flowchart TD
    ALARM["FW status contains 'ALARM'"] --> ACTIVE{"Current state is\nan active operation?"}
    ACTIVE -->|Yes| ABORT["abortToolChange(FAILED, no reset)\nrecovery_pending = true"]
    ABORT --> UNLOCK["'Alarm: unlock required ($X)'\nno M61Q while in Alarm"]
    ACTIVE -->|No - already editable| IGNORE["No state change"]
    UNLOCK --> IDLE_R["FW back to IDLE ($X)"]
    IDLE_R --> GQ["$G sent, parser state read 1 s later"]
    GQ --> CHG{"Tool number !=\nprevious_tool?"}
    CHG -->|Yes| M61["M61Q&lt;previous_tool&gt;"]
    CHG -->|No| NOP["No command"]

    HOLD_TO_IDLE["Previous state: HOLD / TOOL / error\nNew state: IDLE"] --> CANCELLED_FAILED{"State is CANCELLED\nor FAILED?"}
    CANCELLED_FAILED -->|Yes| SAME{"CHANGE mode and\ncurrent == target?"}
    SAME -->|Yes| FAIL2["FAILED - same tool error"]
    SAME -->|No| IDLE_STATE["IDLE - Ready"]
    CANCELLED_FAILED -->|No| IDLE_STATE
```

---

## Cycle de vie de l'écran

```mermaid
flowchart TD
    A["createScreen(ESP3DScreenType::change_tool)"] --> B["changeToolScreen::create()"]
    B --> C["Nettoie l'instance existante si présente"]
    C --> D["Réinitialise la transition + les drapeaux d'état de nettoyage"]
    D --> E["Lit current_tool depuis parser_state"]
    E --> F["Restaure saved_target_tool en cas de nouvelle entrée"]
    F --> G["Construction de GenericScreen\n3 configurations de boutons virtuels"]
    G --> H["createToolSelectorHeader()\nPanelComponent + 2 éléments"]
    H --> I["createPositionDisplay()\n6 étiquettes d'axes"]
    I --> J["createStatusBar()\nstatus_label + spinner\nprobe_prompt_container"]
    J --> K["FirmwareStatusComponent (std::nothrow)"]
    K --> L["ConnectionStatusComponent (std::nothrow)"]
    L --> M["Démarre position_flush_timer"]
    M --> N["S'abonne à 9 indices de valeurs"]
    N --> O["Initialise l'affichage de position depuis le store de valeurs"]
    O --> P["setToolChangeState() - détermine l'état initial"]
    P --> Q["handleProbeScreenReturn() en cas de retour"]
    Q --> R["Écran actif - boucle d'événements"]

    R --> S{"Événement utilisateur ou firmware"}
    S --> R

    R --> T["Retour ou transition déclenchée"]
    T --> U["prepareForDestruction()\ndésabonne tout · supprime les timers · réinitialise les pointeurs"]
    U --> V["cleanup_timer_cb → transition_timer_cb"]
    V --> W["createScreen(next_screen_target)"]
    W --> X["onScreenDestroy()\nsupprime les composants · supprime screen_instance"]
```

### Détermination de l'état initial

Lors de `create()`, l'état initial `ToolChangeState` est déterminé comme suit :

| État du firmware | Condition | État initial | Message |
|---|---|---|---|
| Contient `"TOOL"` | Toute | `WAITING_USER` | Changement d'outil grblHAL en attente (déjà acquitté par le handler), repris quel que soit celui qui l'a commencé ; `$341` = dernière valeur lue |
| Pas `"IDLE"` ou indisponible | Toute | `FAILED` | Firmware occupé ou déconnecté |
| `"IDLE"` | Mode CHANGE et `current_tool == target_tool` | `FAILED` | Erreur même outil |
| `"IDLE"` | Sinon | `IDLE` | Prêt |

### Protections du cycle de vie

| Protection | Rôle |
|---|---|
| `is_prepared_for_destruction` | Empêche les appels doubles à `prepareForDestruction()` |
| `cleanup_executed` | Empêche la double exécution du timer de nettoyage |
| Macro `ESP3D_PREPARE_DESTRUCTION_GUARD` | Définit les deux drapeaux de manière atomique à l'entrée de la fonction |
| `std::nothrow` sur tous les `new` | En cas d'échec d'allocation, dégradation gracieuse — aucune exception non interceptée dans le contexte LVGL |
| Vérifications nulles et `lv_obj_is_valid()` | Sûr après une construction partielle ou après `prepareForDestruction()` |

---

## Persistance de l'état entre les réentrées

L'écran utilise des variables statiques locales pour préserver le contexte lorsqu'il quitte l'écran vers un sous-écran (éditeur de saisie ou écran de sonde), puis lorsqu'il y revient :

| Variable | Conservée | Effacée quand |
|---|---|---|
| `saved_target_tool` | Oui — définie dans `prepareForDestruction()` | Achèvement réussi, ou restauration normale en IDLE |
| `current_tool` | Oui — statique | Mise à jour en direct par `on_parser_state_update` |
| `previous_tool` | Oui — statique | Écrasée à chaque appel de `startToolChange()` (`previous_tool_valid` = true jusqu'au succès / à la fin de la récupération) |
| `recovery_pending` | Oui — statique | Définie par `abortToolChange()`, consommée une fois Idle (`startRecoveryRead()`) |
| `returning_from_probe` | Oui — statique | Effacée dans `handleProbeScreenReturn()` |
| `current_mode` | Oui — statique | Jamais effacée ; persiste entre les sessions |
| `last_firmware_state` | Oui — statique | Mise à jour à chaque appel de `on_firmware_status_update` |
| `first_init` (statique locale) | Une seule fois | Jamais — contrôle la valeur cible par défaut au premier lancement |

---

## Récapitulatif des dépendances

| Module / Composant | Rôle | Référence |
|---|---|---|
| `GenericScreen` | Écran de base, conteneur, infrastructure des boutons virtuels | [ui_core](ui_core.md) |
| `PanelComponent` | Sélecteur de mode et d'outil cible avec navigation par encodeur | [ui_components](ui_components.md) |
| `FirmwareStatusComponent` | Superposition de l'état du firmware en haut du conteneur | [firmware_status](cnc_shared.md) |
| `ConnectionStatusComponent` | Superposition de l'état de connexion | [grblhal_module_connection_status](grblhal_module_connection_status.md) |
| `probeScreen` | Sonde de longueur d'outil optionnelle après le mode SET | [grblhal_module_probe](grblhal_module_probe.md) |
| `inputScreen` | Éditeur numérique pour le numéro d'outil cible (0–255) | [common_screens](common_screens.md) |
| `ESP3DValues` | Store observable : `firmware_status`, `parser_state`, positions | [values](values.md) |
| `esp3dGcodeHandler` | Envoie toutes les commandes GCode et temps réel au firmware | [cnc_grblhal](cnc_grblhal.md) |
| `ESP3DTranslationService` | Toutes les chaînes visibles par l'utilisateur | [translations](translations.md) |
| `esp3d_screen_type.cpp` | Routeur `createScreen()` qui instancie cet écran | [grblhal_module_screen_router](grblhal_module_screen_router.md) |

---

## Référence des fichiers

| Fichier | Description |
|---|---|
| `main/display/cnc/grblhal/screens/change_tool_screen.cpp` | Implémentation complète — espace de noms `changeToolScreen` |
| `main/display/cnc/grblhal/screens/change_tool_screen.h` | API publique : `changeToolScreen::create()` |
| `main/display/cnc/grblhal/screens/esp3d_screen_type.cpp` | Routeur d'écrans : mappe `ESP3DScreenType::change_tool` → `changeToolScreen::create()` |

---

## Implémentations parallèles

L'écran de changement d'outil existe dans les trois cibles de firmware CNC. La variante grblHAL se distingue par la commande d'acquittement temps réel `0xA3` propre à grblHAL (envoyée par le handler), la lecture du mode `$341` et l'intégration de la sonde de réglage d'outil `$TPW` :

| Cible | Module | Différenciateur clé |
|---|---|---|
| **grblHAL** | `grblhal_module_change_tool` *(ce document)* | `$341` + `T<n> M6` + acquittement 0xA3 automatique + `$TPW` optionnel + reprise `~` |
| **grbl** | [`grbl_module_change_tool`](grbl_module_change_tool.md) | Même structure ; constantes temps réel différentes |
| **FluidNC** | [`fluidnc_module_change_tool`](fluidnc_module_change_tool.md) | Syntaxe `M6T<n>` ; logique de détection d'état différente |


## Modifications a14

- **Flux aligné sur la WebUI (2026-11-14, correctif).** Acquittement `0xA3` automatique dans le handler grblHAL (étape Ack manuelle et `WAITING_ACK` supprimés), lecture `$341` à chaque Start (`CHECKING_MODE` : mode 4 refusé, `$TPW` masqué dans les modes 0/3, guidance par mode), récupération après annulation / timeout / alarme (soft reset, Alarm signalée, relecture `$G`, `M61Q` conditionnel), pas de notion de propriété (un changement en Tool est repris quel que soit celui qui l'a commencé). Non testé sur matériel : `tests/grblhal_test_plan.md` §4.
- **Aucun timeout tant que l'utilisateur travaille.** Aucun timeout ne s'exécute pendant que l'écran attend que l'utilisateur change l'outil (`WAITING_USER`) ; un nouveau `TOOL_CHANGE_TIMEOUT_MS` (60 s) démarre lorsque la séquence continue.
- **Affichage des erreurs.** Les erreurs reçoivent une icône d'avertissement sous le message (couleur d'erreur) ; le message a une largeur fixe et défile au lieu de s'étaler d'un bord à l'autre. Les valeurs d'erreur sont comparées sans tenir compte de la casse (`ERROR:<code>` / `Error:…`).
- **Sonde depuis le changement d'outil.** « L'utilisateur a arrêté la sonde » et « sortie sans sonde » sont signalés comme « Ignore » : le M61Q a déjà réussi, rien n'a été annulé. L'écran de sonde ouvert depuis ici mesure Z et affiche une indication au lieu de `Idle`.
- **Protection du mute sonore.** `SoundMuteGuard` (RAII) restaure l'état de mute enregistré sur chaque chemin de sortie de `create()` (retour normal, retour anticipé, exception), afin que le buzzer ne puisse jamais rester en mute jusqu'au redémarrage.
- Petite unité `mm` / `in` après les titres MPos / WPos (unité des positions signalées).

UX flow : [change_tool_screen.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/change_tool_screen.md).

---

## Documents de conception (dépôt)

- [change_tool_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/change_tool_screen.md)
