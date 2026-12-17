---
title: "Module cnc_grblhal"
---

# Module cnc_grblhal

## Introduction

Le module `cnc_grblhal` est l'implémentation spécifique à grblHAL de la couche d'intégration du firmware CNC. Il fournit une communication bidirectionnelle complète avec un contrôleur [grblHAL](https://github.com/grblHAL) : analyse de ses rapports d'état et de ses réponses entre crochets, gestion de la séquence de démarrage multi-phases, implémentation de la machine à états de contrôle d'accès basée sur le jeton MPG, et mise à jour du système de valeurs observables afin que l'interface web réagisse en temps réel.

Il s'agit de l'une des trois cibles de firmware CNC du projet (`cnc_grbl`, `cnc_fluidnc` et **`cnc_grblhal`**). Les trois partagent la même interface abstraite déclarée dans le stub `none_target` et sont consommées de manière identique par le moteur de streaming de l'[hôte GCode](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) et par les écrans UI de `grblhal_module`.

---

## Aperçu de l'architecture

```mermaid
graph TD
    subgraph "Couche transport"
        SERIAL[Série / USB-Série]
        BT[Bluetooth SPP / BLE]
        TCP[Client socket]
        WS[Client WebSocket]
    end

    subgraph "Plateforme centrale"
        CMD[ESP3DCommands\ndistribution / canSendData]
        VALUES[ESP3DValues\nétat observable]
        SETTINGS[ESP3DSettings\nconfig NVS]
        GCODE_HOST[Service GCode Host\nmoteur de flux]
    end

    subgraph "Module cnc_grblhal"
        HANDLER[ESP3DGCodeHandlerService\nesp3dGcodeHandler]
        MPG[Machine à états MPG\nDISCONNECTED → UNKNOWN\n→ PASSIVE → ACTIVE]
        STARTUP[Séquence de démarrage\nPhases 0-9]
        PARSER[Analyseur de protocole\nprocessStatus / processCommand\ngetType]
        HOMING[Requêtes de retour à zéro\n$22 / $44-$49]
        HISTORY[Historique des messages\ndeque protégée par mutex pthread]
    end

    subgraph "Écrans de l'interface grblHAL"
        STATUS_SCR[Écran d'état]
        JOG_SCR[Écran de jog]
        FILES_SCR[Écran des fichiers]
        PROBE_SCR[Écran de sonde]
        TOOL_SCR[Écran de changement d'outil]
        FW_STATUS[Écran d'état du micrologiciel]
    end

    SERIAL & BT & TCP & WS -->|octets bruts| CMD
    CMD -->|données entrantes| HANDLER
    HANDLER -->|données classées| PARSER
    PARSER -->|set_value| VALUES
    VALUES -->|abonnements| STATUS_SCR & JOG_SCR & FILES_SCR & PROBE_SCR & TOOL_SCR & FW_STATUS
    HANDLER -->|distribution des messages| CMD
    CMD -->|données sortantes| SERIAL & BT & TCP & WS
    SETTINGS -->|intervalle d'interrogation\nindicateur MPG activé| HANDLER
    GCODE_HOST -->|appels sendGcode| HANDLER
    HANDLER -->|métriques de contrôle de flux| GCODE_HOST
    HANDLER --> MPG
    HANDLER --> STARTUP
    HANDLER --> HOMING
    HANDLER --> HISTORY
```

---

## Structure du module

```
main/target/cnc/grblhal/
├── esp3d_gcode_handler_service.h   — class definition, enums, realtime command constants
└── esp3d_gcode_handler_service.cpp — full implementation
```

Le module expose un singleton global unique :

```cpp
extern ESP3DGCodeHandlerService esp3dGcodeHandler;
```

---

## Concepts clés

### 1. Protocole grblHAL

grblHAL étend le protocole texte GRBL classique avec des jetons de réponse supplémentaires, des octets de commandes temps réel et des blocs d'informations entre crochets.

#### Rapports d'état

Émis sous la forme `<State|field1:val1|field2:val2|...>` — déclenché par `?` (interrogation) ou automatiquement lorsque l'auto-rapport (`$481`) est activé.

| Champ | Exemple | Description |
|-------|---------|-------------|
| State | `<Idle` | État de la machine : Idle, Run, Hold, Jog, Alarm, … |
| `MPos:` | `MPos:0.000,0.000,0.000` | Position machine (jusqu'à 6 axes) |
| `WPos:` | `WPos:0.000,0.000,0.000` | Position de travail (jusqu'à 6 axes) |
| `WCO:` | `WCO:0.000,0.000,0.000` | Décalage des coordonnées de travail |
| `FS:` | `FS:500,0` | Vitesse d'avance et vitesse de broche |
| `Ov:` | `Ov:100,100,100` | Déviations d'avance / d'avance rapide / de broche (%) |
| `Pn:` | `Pn:XY` | Broches d'entrée actives |
| `A:` | `A:FM` | États des accessoires |
| `Bf:` | `Bf:35,1024` | Tampon : blocs du planificateur libres, octets RX libres |
| `SD:` | `SD:50.5,file.nc` | Progression du travail SD et nom de fichier |
| `Ln:` | `Ln:1500` | Numéro de la ligne en cours d'exécution |
| `H:` | `H:1,7` | État de homing et masque de bits des axes |
| `TLR:` | `TLR:0` | Drapeau de référence de longueur d'outil défini |
| `MPG:` | `MPG:1` | État du jeton MPG (spécifique à grblHAL) |
| `AR:` | `AR:200` | Intervalle d'auto-rapport en ms |

#### Réponses entre crochets

| Motif | Description |
|---------|-------------|
| `[VER:...]` | Version du firmware issue de `$I` |
| `[OPT:flags,blocks,bytes]` | Options de compilation et tailles de tampon issues de `$I` |
| `[AXS:N:names]` | Nombre d'axes et chaîne de noms des axes issue de `$I` |
| `[BOARD:...]` | Nom de la carte issue de `$I` |
| `[NEWOPT:...]` | Options étendues — balises `MPG` et `SD` analysées |
| `[GC:...]` | État de l'analyseur issue de `$G` |
| `[PRB:...]` | Résultat de la sonde |
| `[FILE:...]` | Entrée de fichier SD issue de la liste plate `$F` |
| `[MSG:ERR:...]` | Message d'erreur du firmware |
| `[MSG:INFO:...]` | Message d'information du firmware |
| `[MSG:Pgm End]` | Notification de fin de programme |
| `[MSG:Homed...]` | Notification de homing terminé |

#### Codes d'erreur et d'alarme

grblHAL utilise des codes numériques : `error:N` (codes 1–88, 253) et `ALARM:N` (codes 1–21). Le module maintient des tables de recherche internes (`grblhal_error_text` / `grblhal_alarm_text`) et formate à la fois un état compact (par ex. `"ERROR:3"`) et une description lisible par un humain pour l'interface web.

---

### 2. Constantes des commandes temps réel

Toutes les commandes temps réel à un octet sont définies comme constantes de chaîne dans l'en-tête. Elles contournent le contrôle de flux et n'ont jamais besoin d'un saut de ligne ni d'un acquittement `ok`.

#### Commandes temps réel GRBL standard

| Constante | Octet | Rôle |
|----------|------|---------|
| `GRBL_RT_STATUS_REPORT` | `0x3F` (`?`) | Interroger le rapport d'état |
| `GRBL_RT_FEED_HOLD` | `0x21` (`!`) | Mise en attente de l'avance |
| `GRBL_RT_CYCLE_START` | `0x7E` (`~`) | Démarrage / reprise du cycle |
| `GRBL_RT_SOFT_RESET` | `0x18` | Réinitialisation logicielle Ctrl-X |
| `GRBL_RT_SAFETY_DOOR_TOGGLE` | `0x83` | Basculement de la porte de sécurité |
| `GRBL_RT_JOG_CANCEL` | `0x85` | Annulation du jog |
| `GRBL_RT_FEED_100_PERCENT`…`GRBL_RT_SPINDLE_STOP` | `0x90`–`0x9E` | Déviations d'avance / de broche |
| `GRBL_RT_COOLANT_FLOOD_TOGGLE` | `0xA0` | Basculement du liquide réfrigérant abondant |
| `GRBL_RT_COOLANT_MIST_TOGGLE` | `0xA1` | Basculement du brumisateur |

#### Commandes temps réel spécifiques à grblHAL

| Constante | Octet | Rôle |
|----------|------|---------|
| `GRBLHAL_RT_STATUS_REPORT_ALL` | `0x87` | Rapport d'état complet incluant `\|MPG:` et `\|AR:` |
| `GRBLHAL_RT_MPG_MODE_TOGGLE` | `0x8B` | Basculement du jeton MPG (**basculement — pas une interrogation**) |
| `GRBLHAL_RT_AUTO_REPORTING_TOGGLE` | `0x8C` | Basculement de l'auto-rapport (**basculement — pas une interrogation**) |
| `GRBLHAL_RT_TOOL_ACK` | `0xA3` | Acquitter le changement d'outil (flux M6) — envoyé automatiquement par `processStatus()` à chaque entrée dans l'état Tool, uniquement lorsque le boîtier de commande peut envoyer (MPG ACTIVE ou MPG désactivé) |

> ⚠️ **Sémantique de basculement** : `0x8B` et `0x8C` sont des basculements, et non des commandes de mise à 1 ou à 0. Le module lit l'état actuel via `0x87` avant d'envoyer l'une ou l'autre, afin d'éviter d'inverser accidentellement l'état configuré du contrôleur.

---

### 3. Machine à états MPG

grblHAL prend en charge le mode MPG (Manual Pulse Generator) dans lequel plusieurs émetteurs partagent le bus série. Seul l'émetteur qui détient le **jeton** (`|MPG:1`) peut envoyer des commandes normales (non temps réel). Le module implémente une machine à quatre états pour négocier et maintenir le jeton.

#### États

| État | Valeur de `server_status` | Signification |
|-------|-----------------------|---------|
| `DISCONNECTED` | `"?"` | Aucune connexion de transport |
| `UNKNOWN` | `"T"` | Transport connecté ; état du jeton MPG pas encore déterminé |
| `PASSIVE` | `"R"` | Jeton détenu par un autre émetteur ; acquisition en cours |
| `ACTIVE` | `"C"` | Jeton détenu par ce boîtier de commande ; contrôle complet |

> Pour les transports non-MPG (Socket Client, WebSocket, BT BLE), l'acquisition du jeton est supprimée — le boîtier de commande est traité comme le seul émetteur et entre directement en `ACTIVE`.

#### Transitions d'état

```mermaid
stateDiagram-v2
    [*] --> DISCONNECTED

    DISCONNECTED --> UNKNOWN : Le transport se connecte\n(resetStartupCommandsSent)

    UNKNOWN --> PASSIVE : MPG:1 reçu (un autre émetteur détient le jeton)\nou MPG:0 reçu (mode MPG présent)
    UNKNOWN --> ACTIVE : Aucun champ MPG en état UNKNOWN\n(pas de mode MPG / émetteur unique)
    UNKNOWN --> DISCONNECTED : Delai d'attente de 2000ms sans réponse

    PASSIVE --> ACTIVE : MPG:1 reçu après l'envoi de 0x8B\n(jeton acquis)
    PASSIVE --> UNKNOWN : minuterie de surveillance sans réponse\nmax(300ms, 3 x intervalle de rapport)

    ACTIVE --> PASSIVE : MPG:0 reçu\n(jeton perdu)
    ACTIVE --> UNKNOWN : minuterie de surveillance sans réponse\nmax(300ms, 3 x intervalle de rapport)
```

#### Acquisition du jeton (état PASSIVE)

Tant qu'il se trouve en `PASSIVE`, `_tickMpgStateMachine()` envoie `0x8B` toutes les **300 ms** jusqu'à ce que `|MPG:1` soit observé dans un rapport d'état entrant. Le watchdog repasse à `UNKNOWN` si aucune réponse n'est reçue pendant `max(300 ms, 3 × reporting interval)` (a14 : un délai fixe de 300 ms se déclenchait entre deux rapports `<…>` lorsque l'intervalle de rapport était de 500 ms ou plus, et relançait en boucle la séquence de démarrage, en renvoyant `$I` à chaque cycle ; `esp3d_polling_interval_ms` est maintenu à jour par `updateReportingInterval()`). Chaque ligne reçue compte comme une réponse : `processCommand()` actualise `_mpg_last_response` pour n'importe quelle ligne, et pas seulement pour les rapports `<…>` (2026-12-02 : les rapports mis en file derrière la réponse `$I` d'environ 20 lignes faisaient se déclencher le watchdog à chaque connexion, relançant en boucle la séquence de démarrage — état bloqué sur « connexion »). En `ACTIVE`, lorsqu'aucune ligne n'a été reçue depuis la moitié du délai du watchdog, `_tickMpgStateMachine()` envoie un `?` de keep-alive (`sendPingCommand()`, limité par `_mpg_ping_ts`), afin que le watchdog ne se déclenche que si le contrôleur ne répond pas non plus à une interrogation directe — nécessaire lorsque l'auto-rapport est désactivé (`$481=0`) ou pendant le homing.

```mermaid
sequenceDiagram
    participant Pendant
    participant grblHAL

    Pendant->>grblHAL: 0x87 (rapport d'état complet)
    grblHAL-->>Pendant: <Idle|MPos:...|MPG:0>
    Note over Pendant: PASSIVE atteint, minuterie d'acquisition réinitialisée

    loop toutes les 300 ms jusqu'à MPG:1
        Pendant->>grblHAL: 0x8B (bascule du jeton MPG)
        grblHAL-->>Pendant: <Idle|MPos:...|MPG:1>
        Note over Pendant: ACTIVE atteint
    end
```

#### Verrouillage des commandes normales

Toutes les commandes normales (non temps réel) passent par `canSendNormalCommand()` :

```cpp
bool canSendNormalCommand() const {
    if (!_mpg_enabled) { return true; }      // MPG disabled → always allow
    return _mpg_state == MpgState::ACTIVE;   // MPG enabled → token required
}
```

Les commandes de sécurité (`?`, `0x18`, `!`, `~`, `0x85`) contournent toujours le verrou, quel que soit l'état du MPG.

**Notification de l'état du MPG :** tant qu'il est en `ACTIVE` avec le jeton détenu (dernier `|MPG:` = `1`), `_tickMpgStateMachine()` envoie `0x87` toutes les `GRBLHAL_MPG_NOTIFY_INTERVAL_MS` (5 s), sauf pendant le homing. grblHAL diffuse les rapports d'état à toutes les connexions, de sorte que les clients du flux principal (ESP3D, WebUI), qui ne peuvent pas interroger tant que `MPG:1` est actif, voient `|MPG:1`. Voir `docs/ux_flows/grblhal/grblHAL_pendant_connection_flow.md` §4.5.

**Reprise lors d'une entrée utilisateur :** le handler est un abonné non-UI du gestionnaire d'activité (`_onActivityEvent()`, enregistré dans `begin()`). Une entrée utilisateur (et non un changement d'état de connexion) définit `_user_activity` ; `_tickMpgStateMachine()` reprend alors un jeton qui a été rendu (`takeMpgToken()`), ou redémarre le délai de libération à l'arrêt tant que le jeton est détenu. `releaseMpgToken()` annule une entrée en attente (l'appui sur le bouton de restitution lui-même). Tant que le jeton n'est pas détenu, le texte d'état est « Read-only, stop OK » (libellé 96) : les commandes temps réel fonctionnent toujours.

---

### 4. Séquence de démarrage multi-phases

À chaque nouvelle connexion de transport, le handler exécute un démarrage par phases afin d'identifier le contrôleur, de configurer l'auto-rapport et d'interroger les réglages de homing. La séquence est résiliente aussi bien aux transports série (aucun message de bienvenue à l'ouverture du port) qu'aux transports TCP/BT (message de bienvenue à la connexion).

```mermaid
flowchart TD
    START([Nouvelle connexion de transport]) --> P0

    P0{Phase 0\nDétecter le type de transport}
    P0 -->|Série/USB-série/USB CDC| P0S[Définir le statut C\nEnvoyer 0x87 → Phase 7]
    P0 -->|TCP/BT + MPG OFF| P0N[Envoyer 0x87 → Phase 7]
    P0 -->|TCP/BT + MPG ON| P0M[Entrer en UNKNOWN\nÉcoute 400ms → Phase 1]

P0M --> P1{Phase 1\n400ms écoulés ?}
    P1 -->|État stable PASSIVE/ACTIVE| P8
    P1 -->|Toujours UNKNOWN| P1S[Envoyer 0x87 → Phase 2]

    P1S --> P2{Phase 2\nAttendre la stabilisation de l'état MPG}
    P2 -->|Stabilisé| P8

    P7{Phase 7\nAttendre le champ AR\nou expiration de 500ms}
    P0S & P0N --> P7
    P7 --> P3

    P8{Phase 8 - MPG ON\nAttendre l'état ACTIVE}
    P8 -->|Pas encore ACTIVE| P8
    P8 -->|ACTIVE, AR inconnu| P7
    P8 -->|ACTIVE, AR connu| P3

    P3[Phase 3\nEnvoyer $I] --> P4{Phase 4\nAttendre la réponse AXS:}
    P4 --> P5{Phase 5\nNombre d'axes ≤ 3 ?}
    P5 -->|Oui - ignorer $376| P9
    P5 -->|Non - envoyer $376| P6{Phase 6\nAttendre la réponse $376}
    P6 --> P9
    P9[Phase 9\nEnvoyer $G + $13\nMarquer le démarrage terminé\nupdateReportingInterval]
    P9 --> DONE([Démarrage terminé])
```

#### Résumé des phases

| Phase | Action | Signal d'achèvement |
|-------|--------|-------------------|
| 0 | Détecter le transport; envoyer `0x87` ou entrer dans la fenêtre d'écoute MPG | Immédiat |
| 1 | (MPG) Attendre la fenêtre d'écoute de 400 ms | `_mpg_state_ts` écoulé |
| 2 | (MPG) Attendre que l'état MPG se stabilise après `0x87` | `_mpg_state != UNKNOWN` |
| 7 | Attendre le champ `\|AR:` dans le rapport d'état complet | `_ar_status_known` ou délai d'attente de 500 ms |
| 8 | (MPG) Attendre l'état `ACTIVE` avant les requêtes à jeton | `_mpg_state == ACTIVE` |
| 3 | Envoyer `$I` | Immédiat |
| 4 | Attendre la réponse `[AXS:]` | `_fw_info_received` |
| 5 | Envoyer `$376` (mode d'axe) s'il y a plus de 3 axes, sinon ignorer | Immédiat |
| 6 | Attendre la réponse à `$376` | `_axis_mode_received` |
| 9 | Envoyer `$G` et `$13` (unité de rapport); marquer le démarrage comme terminé; configurer `$481` | Immédiat |

**Changements a14 :**

- `handle()` applique d'abord une réinitialisation de session contrôleur en attente (`gcodeHostService.consumeControllerSessionReset()`) avant qu'aucune commande de démarrage du tick ne soit mise en file, afin que la purge ne perde jamais la séquence rejouée. Le message de bienvenue (nouvelle session contrôleur : le contrôleur a vidé son tampon) appelle `gcodeHostService.requestControllerSessionReset()` avant la relecture du démarrage ; voir [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md), "Lost Lines, Input Overflow and Resets".
- Le transport de périphérique USB CDC (`usb_cdc_device`) est traité comme la série / la série USB : grblHAL est déjà en cours d'exécution, aucun message de bienvenue à l'ouverture du port.
- `$13` (réponse à `$13=` → `report_unit`, `0` mm / `1` inch) indique l'unité des positions dans les rapports d'état, indépendamment de G20/G21. Le G-code sortant n'est pas analysé : l'interface web renvoie `$G` après ses propres commandes modales et à l'ouverture de l'écran de jog.

---

### 5. Configuration du rapport automatique

grblHAL peut émettre automatiquement des rapports d'état à un intervalle fixe (`$481`, en ms) sans nécessiter de sondes `?` explicites. Le module lit et écrit ce réglage via `updateReportingInterval()`.

```mermaid
sequenceDiagram
    participant Handler
    participant grblHAL

    Note over Handler: Phase 7 : envoyer 0x87 pour connaître l'état AR
    Handler->>grblHAL: 0x87
    grblHAL-->>Handler: <Idle|...|AR:200>
    Note over Handler: _auto_reporting_active = true

    Note over Handler: Phase 9 terminée - configurer le reporting
    Handler->>grblHAL: $481=200
    Note over Handler: AR déjà actif → ignorer le basculement 0x8C

    alt AR était OFF
        Handler->>grblHAL: 0x8C (activer le basculement)
        Note over Handler: _auto_reporting_active = true
    end
```

> Si le réglage NVS de l'intervalle de sondage vaut `0`, le module ne touche ni à `$481` ni à `0x8C` — la configuration NVS du contrôleur lui-même fait foi.

Lorsque `|Bf:` est absent des rapports, le module envoie une seule fois `$10=2` (auparavant `$10=3` ; one-shot, de nouveau autorisé après une réinitialisation du contrôleur) : WPos plus le tampon. Les valeurs rapportées sont arrondies à 3 décimales, donc WPos calculé comme MPos − WCO peut être écarté de 0,001 (par exemple juste après `G92 X0`) ; la position de travail est rapportée exactement et MPos est calculé (WPos + WCO). La valeur réellement envoyée est `$10=4098` = 2 + bit 12 (4096, « rapport pendant le retour à zéro »).

Rapport pendant le retour à zéro : la séquence de requêtes de retour à zéro se termine par une requête `$10` ; si le bit 12 (`GRBLHAL_REPORT_WHEN_HOMING_BIT`) y est à 0, le module écrit `$10=V|4096` (les autres bits sont conservés). Sans cela, grblHAL envoie un rapport forcé à l'entrée dans `Home`, puis ne répond ni aux `?` ni au rapport automatique jusqu'à la fin du cycle. Le réglage de délai de retour à zéro (`esp3d_homing_timeout`) reste nécessaire : `$H` lui-même n'est acquitté qu'à la fin du cycle, et il constitue la solution de repli si l'écriture de `$10` est refusée.

---

### 6. Chaîne de traitement des commandes (`sendGcode`)

`sendGcode()` est le point d'entrée unique pour toutes les données sortantes. Il applique le verrouillage par jeton MPG, construit un `ESP3DMessage` et le diffuse via `ESP3DCommands`.

```mermaid
flowchart LR
    CALLER([Appelant]) --> SG[sendGcode]

    SG -->|cmdType temps réel| BYPASS[Contourner la porte MPG]
    SG -->|cmdType normal| GATE{canSendNormalCommand?}
    GATE -->|Non| BLOCK([Bloqué - retourne false])
    GATE -->|Oui| BYPASS

    BYPASS --> NEWLINE{Saut de ligne nécessaire ?}
    NEWLINE -->|Oui - utiliser le tampon de pile| BUF[Copier dans le tampon de pile\nde 256 octets + saut de ligne]
    NEWLINE -->|Non| DIRECT[Utiliser les données directement]

    BUF & DIRECT --> MSG[Créer ESP3DMessage\ndéfinir priority, request_id]
    MSG --> DISPATCH[esp3dCommands.dispatch]
    DISPATCH --> TRANSPORT([Transport actif])
```

**Contrainte de tampon** : le tampon de pile est fixe à 256 octets (`kSendBufferSize`). Les commandes dépassant 254 octets de charge utile sont rejetées — bien au-delà de toute longueur réaliste de commande du boîtier de commande.

---

### 7. Classification des données entrantes (`getType`)

Chaque ligne reçue de grblHAL est classée avant son acheminement :

```mermaid
flowchart TD
    DATA([Ligne entrante]) --> EMPTY{Vide / espaces blancs ?}
    EMPTY -->|Oui| T_EMPTY[empty_line]
    EMPTY -->|Non| STATUS{Commence par < se termine par > ?}
    STATUS -->|Oui| T_RESPONSE[response]
    STATUS -->|Non| ACK{Ancré par 'ok' ?}
    ACK -->|Oui| T_ACK[ack]
    ACK -->|Non| COMMENT{"Préfixe ; # ou ( ?"}
    COMMENT -->|Oui| T_COMMENT[comment]
    COMMENT -->|Non| GCODE{M/G/T + séquence de chiffres ?}
    GCODE -->|Correspondance urgence| T_EMERGENCY[emergency_command]
    GCODE -->|Normal| T_GCODE[gcode]
    GCODE -->|Non| DOLLAR{Préfixe $ ?}
    DOLLAR -->|Oui| T_ESP[esp_command]
    DOLLAR -->|Non| RT{Temps réel sur un octet ?}
    RT -->|Oui| T_GCODE2[gcode]
    RT -->|Non| ERROR{Préfixe error: ou ALARM: ?}
    ERROR -->|Oui| T_ERROR[error]
    ERROR -->|Non| BRACKETED{Jeton entre crochets connu ?}
    BRACKETED -->|Oui| T_RESPONSE2[response]
    BRACKETED -->|Non| T_UNKNOWN[unknown]
```

> **Ancrage de `ok`** : le test exige `ok` en position 0, suivi d'un espace ou d'un caractère nul. Une correspondance de sous-chaîne classerait à tort comme acquittements les noms de fichiers contenant "ok", ce qui corromprait les crédits de la régulation de flux du streaming.

---

### 8. Traitement des données de position

Les rapports d'état peuvent contenir `MPos`, `WPos` et `WCO` dans n'importe quelle combinaison. Le module déduit l'ensemble manquant et diffuse les trois à `ESP3DValues`.

```mermaid
flowchart TD
    STATUS([Rapport d'état]) --> PARSE[Analyse MPos / WPos / WCO\njusqu'à 6 axes chacun]
    PARSE --> LOAD[Charge le WCO stocké depuis les valeurs\nsi le WCO est absent du rapport]
    LOAD --> DERIVE{Positions manquantes ?}
    DERIVE -->|WPos manquant| CALC_W[WPos = MPos moins WCO\nlimité au nombre d'axes minimal]
    DERIVE -->|MPos manquant| CALC_M[MPos = WPos plus WCO\nlimité au nombre d'axes minimal]
    DERIVE -->|Toutes deux présentes| SKIP[Aucune dérivation nécessaire]
    CALC_W & CALC_M & SKIP --> DISPATCH[Envoi vers ESP3DValues\nposition_mx/my/mz/ma/mb/mc\nposition_wx/wy/wz/wa/wb/wc\nwco_x/y/z/a/b/c]
    DISPATCH --> AXES[Mise à jour de axis_count\nPlanification des requêtes de homing]
```

Les positions et le WCO conservent la précision du rapport du firmware (a14) : 3 décimales en mm, 4 en pouce (`report_unit` = `1`). `|Pn:` n'est rapporté que tant qu'une broche est active ; en son absence, `pin_states` est vidé une fois, ce qui permet à l'interface web de supprimer les broches obsolètes.

---

### 9. Requêtes de retour à zéro

Après le premier rapport d'état qui révèle le nombre d'axes, le module planifie une requête séquentielle unique des réglages de retour à zéro :

```mermaid
sequenceDiagram
    participant Handler
    participant grblHAL

    Note over Handler: sendHomingQueries(N)\nFenêtre d'ignorance erreur d'armement :3 = N*2

    Handler->>grblHAL: $22
    grblHAL-->>Handler: $22=3 - _homing_enable_flags = 0x03

    loop pour l'axe 0 à N-1
        Handler->>grblHAL: $44+i
        grblHAL-->>Handler: $44+i=<bitmask>
    end

    Note over Handler: _computeHomingValues()\nPublier homing_cycle_* / homing_single_* vers ESP3DValues
```

`_computeHomingValues()` déduit les observables pour chaque axe :
- **`homing_cycle_X`** = `"1"` si le bit de l'axe apparaît dans l'un des masques de bits `$44–$49` ET que le bit 0 de `$22` est défini  
- **`homing_single_X`** = `"1"` si `homing_cycle_X` est vrai ET que le bit 1 de `$22` est défini

---

### 10. Liste des fichiers SD (`$F`)

Le `$F` / `$F+` de grblHAL produit une **liste plate** terminée par un simple `ok` (aucun marqueur de fin `[/sd/]` comme chez FluidNC). Le module active un drapeau à l'envoi et intercepte l'`ok` final pour envoyer une sentinelle synthétique à l'écran des fichiers.

```mermaid
sequenceDiagram
    participant Handler
    participant grblHAL
    participant FilesScreen

    Handler->>grblHAL: $F  (_sd_listing_active = true)
    grblHAL-->>Handler: [FILE:/dir/part.nc SIZE:12345]
    Handler->>FilesScreen: firmware_file_entry = "[FILE:...]"
    grblHAL-->>Handler: [FILE:/dir/tool.nc SIZE:8765]
    Handler->>FilesScreen: firmware_file_entry = "[FILE:...]"
    grblHAL-->>Handler: ok
    Note over Handler: _sd_listing_active = false
    Handler->>FilesScreen: firmware_file_entry = "[FILE_LIST_END]"
```

Les préfixes de point de montage sont supprimés à l'envoi : `/sd/dir/x` → `dir/x`, `/dir/x` → `dir/x`.

---

### 11. Historique des messages

Les messages d'erreur et d'information provenant de grblHAL sont accumulés dans un `std::deque<FirmwareMessage>` borné (30 entrées max). L'accès est protégé par `_message_history_mutex`, car la tâche RX (écrivain) et l'écran d'état du firmware LVGL (lecteur) s'exécutent en parallèle.

```cpp
struct FirmwareMessage {
    FirmwareMessageType type;    // ERR or INFO
    std::string content;
};
```

`getMessageHistory()` renvoie une **copie instantanée** prise sous le verrou — la deque active n'est jamais exposée aux appelants qui pourraient la conserver d'une frame LVGL à l'autre.

**Mémoire insuffisante (a14)** : la construction de la chaîne et l'ajout à la deque sont enveloppés dans `try` / `catch (std::bad_alloc)` ; en cas d'OOM dans la tâche RX, le message est abandonné et l'historique précédent est conservé, au lieu d'un `abort()` qui réinitialiserait la carte.

### 12. Réinitialisation avant reprise et réglages de la cible (a14)

- `requestResetBeforeResume()` (STOP pour la sonde et le changement d'outil) arme la machine à états partagée avec les cibles FluidNC et grbl : tant qu'elle est armée, un cycle start `~` envoyé via `sendGcode()` devient `gcodeHostService.resetAll()` + réinitialisation logicielle `0x18`. Tout statut autre que HOLD (ou RUN juste après `!`), y compris TOOL, l'efface. Voir [cnc_fluidnc.md](cnc_fluidnc.md#réinitialisation-avant-reprise-a14).
- `sendGcode()` définit `msg->realtime` à partir du type de commande qu'il connaît.
- Les entrées de fichier `$F` et le marqueur `[FILE_LIST_END]` sont publiés avec `set_value_wait()`.
- Nouveaux réglages de la cible (mêmes clés et mêmes valeurs par défaut que FluidNC, voir [cnc_fluidnc.md](cnc_fluidnc.md#réglages-de-la-cible-a14)) : `esp3d_jog_show_all_axes`, `esp3d_jog_position_unit`, `esp3d_<axis>_probe_params`, listes de jog avec des sections `mm;…;in;…`, `esp3d_jog_wheel_sensitivity` (builds encodeurs).

---

## Référence des classes

### `ESP3DGCodeHandlerService`

**Fichier** : `main/target/cnc/grblhal/esp3d_gcode_handler_service.h`  
**Instance globale** : `esp3dGcodeHandler`

#### Cycle de vie

| Méthode | Description |
|--------|-------------|
| `begin()` | Lit `esp3d_polling_interval` et `esp3d_mpg_enabled` depuis NVS ; définit `_started = true` |
| `handle()` | Appelée à chaque tick de la tâche hôte ; pilote `sendStartupCommands()`, `_tickMpgStateMachine()`, `tickHomingQueries()` |
| `end()` | Réinitialise tous les états ; vide l'historique des messages ; réinitialise les états MPG et de retour à zéro |

#### Commandes sortantes

| Méthode | Description |
|--------|-------------|
| `sendGcode(data, origin, requestId, cmdType, priority)` | Pipeline d'envoi unifié avec verrou MPG, injection de saut de ligne et diffusion des messages |
| `sendPingCommand()` | Envoie `?` en priorité normale |
| `sendStartupCommands()` | Pilote la machine à états de démarrage multi-phases |
| `sendHomingQueries(axis_count)` | Arme la séquence de requêtes de homing à usage unique |
| `updateReportingInterval(ms)` | Enregistre dans la NVS ; envoie `$481=N` et bascule conditionnellement `0x8C` |
| `runMacroFile(path)` | Exécute une macro SD en envoyant `$F=<absolute_path>` |

#### Traitement des données entrantes

| Méthode | Description |
|--------|-------------|
| `getType(data)` | Classifie une ligne reçue dans `ESP3DDataType` |
| `processCommand(data)` | Traite les réponses entre crochets, les erreurs, les alarmes, les réglages et `ok` |
| `processStatus(data)` | Analyse les rapports d'état `<...>` ; met à jour toutes les observables de position et d'état |
| `hasAck(command)` | Renvoie `true` pour les commandes non temps réel (elles génèrent `ok`) |
| `hasMultiLineReport(data)` | Renvoie toujours `false` (grblHAL utilise des rapports sur une seule ligne) |
| `forwardToScreen(command)` | Achemine les messages `M117` vers l'observable `status_bar_label` |

#### Machine à états MPG

| Méthode | Description |
|--------|-------------|
| `getMpgState()` | Renvoie le `MpgState` actuel |
| `isMpgEnabled()` | Renvoie le réglage NVS |
| `canSendNormalCommand()` | `true` si le MPG est désactivé ou si l'état est `ACTIVE` |
| `resetStartupCommandsSent()` | Sûr pour les threads : incrémente le compteur de génération pour demander une réinitialisation du démarrage depuis n'importe quelle tâche |

#### Contrôle du flux de streaming (consommé par GCode Host)

| Méthode | Renvoi | Description |
|--------|--------|-------------|
| `getStreamMaxInFlight()` | `4` | Nombre maximal de lignes en vol simultanées |
| `getStreamPlannerBlocksFree()` | `uint8_t` | Valeur en direct du champ planner `\|Bf:` |
| `getStreamRxBytesFree()` | `uint16_t` | Valeur en direct du champ octets RX `\|Bf:` |
| `getStreamRxBufferSize()` | `1024` | Taille de l'anneau RX série de grblHAL (plafond maximal) |

#### Historique des messages

| Méthode | Description |
|--------|-------------|
| `addMessageToHistory(type, content)` | Ajoute à la deque bornée ; notifie l'observable `message_history` |
| `getMessageHistory()` | Renvoie une copie instantanée sous mutex |
| `clearMessageHistory()` | Vide la deque et notifie l'observable |
| `getMessageCount()` | Renvoie le nombre actuel sous mutex |

#### Utilitaires statiques

| Méthode | Description |
|--------|-------------|
| `isRealTimeCommand(cmd)` | `true` pour toutes les commandes temps réel d'un octet, y compris `0x87`, `0x8B`, `0x8C` |
| `isSafetyCommand(cmd)` | `true` pour `?`, `0x18`, `!`, `~`, `0x85` |
| `parseMCodes(gc_state)` | Renvoie le masque binaire des codes M actifs (M3/M4/M5/M7/M8/M9) |
| `extractWCS(parser_state)` | Extrait le système de coordonnées de travail actuel (G54–G59, G28, G30, G92) |
| `extractValue(parser_state, prefix)` | Extrait une valeur numérique avec le préfixe de lettre donné |

---

## Énumérations clés

### `MpgState`

```cpp
enum class MpgState : uint8_t {
    DISCONNECTED = 0,  // No transport — server_status "?"
    UNKNOWN      = 1,  // State not yet determined — server_status "T"
    PASSIVE      = 2,  // Token held by another sender — server_status "R"
    ACTIVE       = 3,  // Token held by this pendant — server_status "C"
};
```

### `ESP3DCommandType`

```cpp
enum class ESP3DCommandType : int8_t {
    unknown  = -1,  // Auto-detect: realtime if single byte, else normal
    normal   =  0,  // Requires newline and ok ACK; subject to MPG gate
    realtime =  1,  // Single byte; no newline, no ACK; always passes gate
};
```

### `MCodeMask`

```cpp
enum class MCodeMask : uint8_t {
    M3 = (1 << 0),  // Spindle CW
    M4 = (1 << 1),  // Spindle CCW
    M5 = (1 << 2),  // Spindle OFF
    M7 = (1 << 3),  // Mist coolant
    M8 = (1 << 4),  // Flood coolant
    M9 = (1 << 5),  // Coolant OFF
};
```

### `FirmwareMessageType`

```cpp
enum class FirmwareMessageType : uint8_t {
    INFO = 0,
    ERR  = 1
};
```

---

## Valeurs observables mises à jour

Les entrées `ESP3DValuesIndex` suivantes sont écrites par ce module et consommées par les écrans de l'interface utilisateur grblHAL :

| Observable | Source | Description |
|-----------|--------|-------------|
| `server_status` | Machine à états MPG, accueil | État de la connexion : `"?"` / `"T"` / `"R"` / `"C"` |
| `firmware_status` | `processStatus`, erreurs, alarmes | État du contrôleur ou `"ERROR:N"` / `"ALARM:N"` |
| `last_error_status` | Erreurs, alarmes | Texte d'erreur/d'alarme lisible par un humain |
| `position_mx/my/mz/ma/mb/mc` | `processStatus` | Positions machine (jusqu'à 6 axes) |
| `position_wx/wy/wz/wa/wb/wc` | `processStatus` | Positions de travail (jusqu'à 6 axes) |
| `wco_x/y/z/a/b/c` | `processStatus` | Décalages de coordonnées de travail |
| `axis_count` | `processStatus`, `[AXS:]` | Nombre d'axes détectés |
| `axis_names` | `[AXS:N:names]` de `$I` (au plus 6 lettres) | par ex. `"XYZABC"`, `"XYZU"`. `$376` est le masque binaire des axes rotatifs, conservé dans le gestionnaire (`isRotaryAxis()`), et non une observable |
| `feed_rate` | `processStatus` `\|FS:` / `\|F:` | Avance actuelle |
| `spindle_speed` | `processStatus` `\|FS:` / `\|S:` | Vitesse de broche actuelle |
| `feed_override` | `processStatus` `\|Ov:` | % d'override d'avance |
| `rapid_override` | `processStatus` `\|Ov:` | % d'override des déplacements rapides |
| `spindle_override` | `processStatus` `\|Ov:` | % d'override de broche |
| `pin_states` | `processStatus` `\|Pn:` | Chaîne des entrées actives |
| `accessory_states` | `processStatus` `\|A:` | Chaîne des états des accessoires |
| `homed_state` | `processStatus` `\|H:` | État du homing et masque binaire des axes |
| `tool_length_ref` | `processStatus` `\|TLR:` | Drapeau de référence de longueur d'outil |
| `buffer_blocks` | `processStatus` `\|Bf:` | Blocs planner libres |
| `buffer_bytes` | `processStatus` `\|Bf:` | Octets RX libres |
| `planner_blocks` | `processCommand` `[OPT:]` | Taille totale du tampon planner |
| `job_progress` | `processStatus` `\|SD:` | % de progression du travail SD |
| `job_filename` | `processStatus` `\|SD:` | Nom du fichier du travail SD |
| `job_status` | `processStatus` | `"Processing"` / `"Complete"` / `"Idle"` |
| `job_current_line` | `processStatus` `\|Ln:` | Numéro de la ligne en cours d'exécution |
| `fw_version` | `processCommand` `[VER:]` | Chaîne de version du firmware |
| `target_fw_info` | `processCommand` `[VER:]` | Identique à `fw_version` |
| `board_name` | `processCommand` `[BOARD:]` | Chaîne du nom de la carte |
| `fw_has_sd` | `processCommand` `[NEWOPT:]` | `"1"` si une carte SD est présente |
| `fw_has_mpg` | `processCommand` `[NEWOPT:]` | `"1"` si le mode MPG est disponible |
| `parser_state` | `processCommand` `[GC:]` | Chaîne complète de l'état du parseur |
| `current_unit` | `processCommand` `[GC:]` | `"0"` = mm (G21), `"1"` = pouce (G20) |
| `probe_status` | `processCommand` `[PRB:]` | Données du résultat de sonde |
| `firmware_file_entry` | `processCommand` `[FILE:]` / `ok` | Entrée du listing SD ou `[FILE_LIST_END]` |
| `message_history` | `addMessageToHistory` | Contenu du message le plus récent |
| `homing_cycle_x/y/z/a/b/c` | `_computeHomingValues` | `"1"` si l'axe peut être ramené à l'origine |
| `homing_single_x/y/z/a/b/c` | `_computeHomingValues` | `"1"` si le homing un axe est activé |
| `status_bar_label` | `forwardToScreen` (M117) | Texte de la barre d'état de l'écran |

---

## Configuration (réglages NVS)

| Index de réglage | Type | Description |
|---------------|------|-------------|
| `esp3d_polling_interval` | `uint32_t` | Intervalle de rapport automatique en ms ; `0` = ne pas toucher à la configuration du contrôleur |
| `esp3d_mpg_enabled` | `byte` | `0` = MPG désactivé ; non nul = machine à états MPG active |

---

## Comparaison avec les autres cibles CNC

| Fonctionnalité | cnc_grbl | cnc_fluidnc | **cnc_grblhal** |
|---------|----------|-------------|-----------------|
| Machine à jeton MPG | Non | Non | Oui (4 états, `0x8B`) |
| Rapport automatique (`$481`) | Non | Non | Oui (`$481` + `0x8C`) |
| Temps réel étendu | Non | Non | Oui (`0x87`, `0x8B`, `0x8C`, `0xA3`) |
| Protocole de listing SD | Balayage POSIX (côté boîtier de commande) | `$F` avec marqueur de fin `[/sd/]` | Listing `$F` plat, fin par un simple `ok` |
| Requête du mode des axes (`$376`) | Non | Non | Oui (ABC vs UVW) |
| Info axes (`[AXS:]`) | Non | Non | Oui |
| Options étendues (`[NEWOPT:]`) | Non | Non | Oui |
| Codes d'erreur | 1–38 | 1–38 | 1–88, 253 |
| Codes d'alarme | 1–9 | 1–9 | 1–21 |
| Requêtes des réglages de homing | Non | Non | Oui (`$22`, `$44`–`$49`) |
| Détection de l'accueil | Préfixe `"Grbl"` | Préfixe `"Grbl"` | Préfixe `"Grbl"` |
| Phases de démarrage | Simple | Simple | Séquence en 10 phases |

---

## Sécurité des threads

| Ressource | Protection | Accédée par |
|----------|-----------|-------------|
| `_message_history` | `pthread_mutex_t _message_history_mutex` | Tâches RX (écrivain), écran LVGL (lecteur) |
| `_startup_reset_generation` | `std::atomic<uint32_t>` | N'importe quelle tâche (écrivain), tâche hôte (lecteur) |
| Tous les autres états | Tâche hôte uniquement (écrivain unique) | `handle()` est appelée depuis une seule tâche |

La réinitialisation du démarrage utilise un **modèle de compteur de génération** : les appelants incrémentent le compteur atomique depuis n'importe quelle tâche via `resetStartupCommandsSent()` ; la tâche hôte compare `_startup_reset_generation` à `_startup_reset_applied` au début de `sendStartupCommands()` et applique la réinitialisation entre les phases — la machine à phases n'observe jamais un état de réinitialisation partielle.

---

## Contraintes de mémoire

Conformément aux [contraintes de mémoire ESP32](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) du projet :

- Tous les tampons d'envoi utilisent des tableaux de pile de taille fixe (`kSendBufferSize = 256`)
- Aucun VLA ni `std::string` non borné dans les chemins critiques
- `_message_history` est bornée à `MAX_FIRMWARE_MESSAGE_HISTORY = 30` entrées
- `getMessageHistory()` renvoie une copie instantanée — la deque active n'est jamais exposée aux appelants qui pourraient la conserver d'une frame LVGL à l'autre

---

## Documentation associée

| Document | Description |
|----------|-------------|
| [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | Architecture centrale de l'hôte GCode — comment `sendGcode()` et les métriques de contrôle de flux sont consommées |
| [gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) | Machine à états du streaming, contrôle de flux, ordonnanceur |
| [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | Cycle de vie du transport et machine à états `server_status` |
| [esp3d_message_priority_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_message_priority_system.md) | Système de priorité des messages utilisé par `sendGcode()` |
| [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | Système d'écrans de l'interface utilisateur — comment les écrans grblHAL s'abonnent aux observables |
| [features.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/features.md) | Matrice fonctionnalités × SKU incluant la cible grblHAL |
| [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) | Compatibilité des fonctionnalités et contraintes de ressources |
| [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Règles de tas, de fragmentation et d'allocation |
| [esp3d_log_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md) | Macros de journalisation et flux de débogage |
