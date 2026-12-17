---
title: "Module CNC GRBL"
---

# Module CNC GRBL

## Aperçu

Le module `cnc_grbl` est la couche d'intégration du firmware GRBL 1.1 pour le boîtier de commande PiBot CNC. Il met en œuvre l'interface `ESP3DGCodeHandlerService` spécifiquement pour le protocole GRBL 1.1, en gérant la communication bidirectionnelle avec un contrôleur GRBL connecté sur n'importe quel transport (UART série, série USB, Bluetooth SPP/BLE ou socket TCP).

Le module est responsable de :

- **Analyse du protocole** — décodage de chaque type de réponse produit par GRBL 1.1 (rapports d'état, acquittements `ok`, codes d'erreur/d'alarme, réglages, état du parseur, résultats de sonde, version du firmware)
- **Émission de commandes** — envoi du G-code et des octets temps réel GRBL via le pipeline de messages unifié, avec la priorité et le formatage corrects
- **Cycle de vie de la connexion** — gestion d'une séquence de démarrage en 4 phases qui configure GRBL et remplit les observables de l'interface
- **Interrogation de l'état** — émission périodique de requêtes `?` car GRBL n'a pas d'auto-rapport côté firmware
- **Intégration du contrôle de flux** — exposition de la capacité des blocs du planificateur et du tampon RX aux portes de contrôle de flux du streaming dans `cnc_gcode_host_flow`
- **Historique des messages** — maintien d'un tampon circulaire thread-safe des messages INFO/ERROR du firmware pour affichage dans l'écran d'état du firmware

Ce module est l'une des trois implémentations de cible CNC. Pour les variantes compagnes, voir [cnc_fluidnc.md](cnc_fluidnc.md) et [cnc_grblhal.md](cnc_grblhal.md). L'interface abstraite (nulle) que chaque cible doit satisfaire se trouve dans `main/target/none/esp3d_gcode_handler_service.h`.

---

## Architecture

### Position dans la pile firmware

```mermaid
flowchart TD
    subgraph UI["Framework UI (LVGL - Core 1)"]
        GrblScreens["Écrans grbl_module\n(statut, jog, sonde, fichiers, changement d'outil)"]
        SharedScreens["Écrans CNC partagés\n(principal, paramètres, macros, jog, statut)"]
    end

    subgraph Core["Plateforme centrale"]
        Values["ESP3DValues\n(store observable)"]
        Commands["ESP3DCommands\n(dispatch)"]
        Settings["ESP3DSettings\n(NVS)"]
    end

    subgraph Integration["Intégration du firmware CNC"]
        GcodeHost["ESP3DGCodeHostService\n(gcode_host)"]
        FlowCtrl["gcodeHostFlow\n(cnc_gcode_host_flow)"]
        GrblHandler["ESP3DGCodeHandlerService\n(cnc_grbl - ce module)"]
    end

    subgraph Transport["Transports de communication"]
        Serial["Série / Série USB"]
        BT["Série BT / BLE"]
        Socket["Client Socket TCP"]
    end

    GrblScreens -->|lit| Values
    SharedScreens -->|lit| Values
    GrblHandler -->|écrit| Values
    GrblHandler -->|"sendGcode → dispatch"| Commands
    Commands -->|route| GcodeHost
    GcodeHost -->|porte de flux| FlowCtrl
    FlowCtrl -->|interroge la capacité| GrblHandler
    GcodeHost -->|envoie les octets| Transport
    Transport -->|octets RX| GrblHandler
    GrblHandler -->|lit| Settings
```

### Relations entre les composants

```mermaid
classDiagram
    class ESP3DGCodeHandlerService {
        +begin() bool
        +handle()
        +end()
        +sendGcode(data, origin, requestId, cmdType, priority) bool
        +processCommand(data) bool
        +getType(data) ESP3DDataType
        +hasAck(command) bool
        +sendStartupCommands() bool
        +sendPingCommand() bool
        +resetStartupCommandsSent()
        +updateReportingInterval(interval) bool
        +runMacroFile(path) bool
        +getStreamPlannerBlocksFree() uint8_t
        +getStreamRxBytesFree() uint16_t
        +getStreamRxBufferSize() uint16_t
        +getStreamMaxInFlight() uint8_t
        +addMessageToHistory(type, content)
        +getMessageHistory() vector~FirmwareMessage~
        +clearMessageHistory()
        -_startup_commands_phase uint8_t
        -_startup_reset_generation atomic_uint32
        -_stream_planner_blocks uint8_t
        -_stream_rx_bytes uint16_t
        -_stream_rx_buffer_size uint16_t
        -_message_history deque~FirmwareMessage~
        -_message_history_mutex pthread_mutex_t
    }

    class FirmwareMessage {
        +type FirmwareMessageType
        +content string
    }

    class ESP3DGCodeHostService {
        +addStream(path, auth, asMacro) bool
        +process(msg)
    }

    class gcodeHostFlow {
        +gcodeHostFlowCanSendLine(len) bool
        +gcodeHostFlowOnAck()
        +gcodeHostFlowOnLineSent(len)
    }

    class ESP3DValues {
        +set_value(index, value)
        +get_value(index) const char*
    }

    ESP3DGCodeHandlerService "1" --> "0..*" FirmwareMessage : stocke
    ESP3DGCodeHandlerService ..> ESP3DGCodeHostService : ajoute les macros addStream
    ESP3DGCodeHandlerService ..> ESP3DValues : publie l'état
    gcodeHostFlow ..> ESP3DGCodeHandlerService : interroge la capacité
```

---

## Fichiers source

| Fichier | Rôle |
|---|---|
| `main/target/cnc/grbl/esp3d_gcode_handler_service.h` | Interface publique, définitions de types, macros des commandes temps réel GRBL |
| `main/target/cnc/grbl/esp3d_gcode_handler_service.cpp` | Implémentation complète de toute la logique d'analyse, de distribution et de cycle de vie |

Le singleton global est `esp3dGcodeHandler` (défini dans le `.cpp`).

---

## Référence des commandes temps réel GRBL

Les commandes temps réel sont des valeurs d'un octet envoyées sans saut de ligne et sans attendre d'`ok`. Elles sont traitées immédiatement par le gestionnaire d'interruption de GRBL.

```mermaid
mindmap
  root((Commandes temps réel GRBL))
    Noyau
      ? Rapport d'état 0x3F
      ! Pause d'avance 0x21
      ~ Démarrage du cycle 0x7E
      Ctrl-X Réinitialisation logicielle 0x18
    Étendu
      0x83 Bascule porte de sécurité
      0x84 Porte de sécurité
      0x85 Annulation du jog
    Ajustements d'avance
      0x90 100%
      0x91 +10%
      0x92 -10%
      0x93 +1%
      0x94 -1%
    Ajustements de la vitesse rapide
      0x95 100%
      0x96 50%
      0x97 25%
    Ajustements de la broche
      0x99 100%
      0x9A +10%
      0x9B -10%
      0x9C +1%
      0x9D -1%
      0x9E Arrêt
    Ajustements du refroidissement
      0xA0 Bascule arrosage
      0xA1 Bascule brume
```

Toutes les constantes sont définies comme macros de littéraux de chaîne (`GRBL_RT_*`) dans l'en-tête et sont transmises directement à `sendGcode()` avec `cmdType = ESP3DCommandType::realtime`.

---

## Flux de distribution des commandes

Toutes les commandes — temps réel ou normales — empruntent le même pipeline unifié. La priorité et le type de commande sont orthogonaux : une commande temps réel peut être soit à priorité élevée (par ex. arrêt d'urgence), soit à priorité normale (par ex. la requête d'état `?` qui doit respecter l'ordre de la file).

```mermaid
sequenceDiagram
    participant Caller as Écran / Handler
    participant sendGcode as sendGcode()
    participant Commands as ESP3DCommands::dispatch()
    participant GcodeHost as ESP3DGCodeHostService
    participant FlowCtrl as gcodeHostFlow
    participant Transport as Transport de sortie

    Caller->>sendGcode: data, cmdType, priority
    sendGcode->>sendGcode: Déterminer needsNewline\nrealtime=false, normal=ajouter un saut de ligne si absent
    sendGcode->>sendGcode: Allouer ESP3DMessage\norigine vers le flux, définir la priorité
    sendGcode->>Commands: dispatch(msg)
    Commands->>GcodeHost: process(msg)

    alt priority == high
        GcodeHost->>Transport: Transférer immédiatement en contournant le flux
    else priority == normal
        GcodeHost->>FlowCtrl: gcodeHostFlowCanSendLine(len)
        FlowCtrl->>FlowCtrl: Vérifier le plafond de 4 éléments en vol\nVérifier les blocs du planner\nVérifier la fenêtre RX
        GcodeHost->>Transport: Envoyer dès que les conditions sont dégagées
    end

    Transport-->>GcodeHost: Réponse RX
    GcodeHost->>sendGcode: async processCommand(response)
```

### Sécurité de la pile à taille fixe

`sendGcode()` utilise un tampon de pile de 256 octets (aucune allocation sur le tas, aucune VLA) lorsqu'un saut de ligne doit être ajouté. Les commandes de plus de 254 octets sont rejetées avec un journal d'erreur. Cela respecte les règles de sûreté mémoire embarquée : allocation unique bornée, pas de `malloc`, pas de `std::string` dans le chemin critique.

---

## Cycle de vie de la connexion

### Séquence de démarrage (machine à états à 4 phases)

Lors de la première connexion (ou d'une reconnexion), `sendStartupCommands()` exécute une initialisation séquentielle en 4 phases. Chaque appel fait avancer une phase par invocation afin d'éviter de bloquer la tâche LVGL.

```mermaid
stateDiagram-v2
    [*] --> Wait : begin() appelé
    Wait : Attente du contrôleur\nserver_status == C
    Wait --> Phase0 : rapport d'état, bannière ou réponse $I

    Phase0 : Phase 0 - Masque de rapport\n$10=2\nWPos + Bf dans chaque état
    Phase1 : Phase 1 - Vidage des paramètres\n$$\nanalyse $22 activation du homing, $13 unité de rapport
    Phase2 : Phase 2 - État de l'analyseur\n$G\nrésout l'unité G20/G21, WCS, codes M
    Phase3 : Phase 3 - Premier état\n?\nremplit les positions + état du micrologiciel
    Done : startup_sent = true\nSondage actif

    Phase0 --> Phase1 : ok reçu
    Phase1 --> Phase2 : ok reçu
    Phase2 --> Phase3 : ok reçu
    Phase3 --> Done : état analysé

    Done --> Wait : resetStartupCommandsSent()\nreconnexion du transport ou bannière Grbl
```

**Changements a14 :**

- `handle()` applique d'abord une réinitialisation de session du contrôleur en attente (`gcodeHostService.consumeControllerSessionReset()`) **avant** qu'aucune commande de démarrage du tick ne soit mise en file, afin que la purge ne puisse jamais supprimer la séquence de démarrage rejouée. La séquence ne démarre ensuite qu'une fois `server_status` égal à `C` (rapport d'état, bannière de bienvenue ou réponse à `$I`), comme dans [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) : rien n'est envoyé à l'aveugle vers une ligne silencieuse, où les commandes attendraient leur `ok` indéfiniment.
- **`$10=2`** (anciennement `$10=3`) : WPos plus le tampon. Chaque valeur rapportée est arrondie à 3 décimales, donc une position calculée à partir de deux valeurs arrondies (MPos − WCO) peut être erronée de 0,001, par exemple juste après `G92 X0` sur une position à un demi-micron. La position de travail est celle qui est remise à zéro et utilisée, elle est donc rapportée exactement ; MPos est calculée (WPos + WCO).
- **`$13`** dans le déversement `$$` donne l'unité des positions dans les rapports d'état (`report_unit`), indépendamment de G20/G21. Le G-code sortant n'est pas analysé : l'interface web renvoie `$G` après ses propres commandes modales et lorsque l'écran de jog s'ouvre.
- **Bannière Grbl = nouvelle session :** le contrôleur a redémarré (mise sous tension ou réinitialisation logicielle) et a vidé son tampon. Le handler appelle `gcodeHostService.requestControllerSessionReset()` (l'hôte abandonne son état en vol et toute tâche en cours ; appliqué sur la tâche de l'hôte, purge d'abord), puis `resetStartupCommandsSent()`.

#### Réinitialisation thread-safe (motif du compteur de génération)

N'importe quelle tâche (RX série, connexion BT, gestionnaire de reconnexion LVGL) peut appeler `resetStartupCommandsSent()` à tout moment. La fonction se contente d'incrémenter atomiquement un compteur de génération. La réinitialisation réelle (`_startup_commands_sent = false`, `_startup_commands_phase = 0`) est appliquée par la tâche de l'hôte au **début** de `sendStartupCommands()`, entre les transitions de phase, afin que la machine à phases n'observe jamais un état de réinitialisation à moitié effectuée.

```mermaid
sequenceDiagram
    participant AnyTask as Tâche quelconque RX ou LVGL
    participant HostTask as Tâche hôte GCode
    participant Handler as esp3dGcodeHandler

    AnyTask->>Handler: resetStartupCommandsSent()\n_startup_reset_generation++
    HostTask->>Handler: sendStartupCommands() au tick suivant
    Handler->>Handler: gen != _startup_reset_applied\napplyStartupReset()\nphase=0, sent=false
    Handler->>Handler: Envoi de la phase 0 $10=2
```

---

## Analyse du protocole

### Classification des types de données (`getType`)

Avant de distribuer une ligne reçue, l'hôte gcode appelle `getType()` pour la classer. Cela détermine si un crédit `ok` est libéré, si la ligne est acheminée vers `processCommand()`, etc.

```mermaid
flowchart TD
    IN[Ligne reçue] --> STRIP[Supprimer les espaces de début]
    STRIP --> EMPTY{Vide ou CRLF ?}
    EMPTY -->|oui| T_EMPTY[empty_line]
    EMPTY -->|non| STATUS{Commence par un chevron ?}
    STATUS -->|oui| T_RESP[réponse à processStatus]
    STATUS -->|non| ACK{Ancrage ok en début ?}
    ACK -->|oui| T_ACK[ack - libère le crédit de flux]
    ACK -->|non| COMMENT{Point-virgule, dièse ou parenthèse ?}
    COMMENT -->|oui| T_COMMENT[comment]
    COMMENT -->|non| GCODE{M, G ou T suivi d'un nombre ?}
    GCODE -->|oui| T_GCODE[gcode]
    GCODE -->|non| DOLLAR{Commence par un signe dollar ?}
    DOLLAR -->|oui| T_ESP[esp_command]
    DOLLAR -->|non| RT{Caractère temps réel unique ?}
    RT -->|oui| T_GCODE2[gcode]
    RT -->|non| ERRPFX{error suivi de : ou ALARM suivi de : ?}
    ERRPFX -->|oui| T_ERR[error]
    ERRPFX -->|non| GRBLPUSH{Grbl / MSG / GC / PRB / VER / OPT ?}
    GRBLPUSH -->|oui| T_RESP2[response]
    GRBLPUSH -->|non| T_UNK[unknown]
```

> **Note sur la détection de `ok`** : `getType()` utilise une vérification ancrée — `ptr[0]=='o' && ptr[1]=='k'` suivie d'une vérification de terminateur — et non `strstr`. Une correspondance de sous-chaîne classerait à tort comme ACK des noms de fichiers ou d'autres lignes contenant « ok », ce qui corromprait la comptabilisation des crédits du contrôle de flux du streaming.

### Traitement des réponses (`processCommand`)

```mermaid
flowchart TD
    CMD[données processCommand] --> OK{Commence par ok ?}
    OK -->|oui| RETURN_OK[return true]

    OK -->|non| STAT{isStatus ?}
    STAT -->|oui| PS[processStatus]

    STAT -->|non| BANNER{Commence par « Grbl » suivi d'un espace ?}
    BANNER -->|oui| CONN[Définit connection_status=C\nDéfinit server_status=C\nExtrait fw_version\nrequestControllerSessionReset\nresetStartupCommandsSent]

    BANNER -->|non| ERR{Commence par error : ?}
    ERR -->|oui| ERRTBL[Recherche grbl_error_text N\nDéfinit firmware_status=ERROR:N\nDéfinit last_error_status=texte\naddMessageToHistory ERR]

    ERR -->|non| ALARM{Commence par ALARM : ?}
    ALARM -->|oui| ALARMTBL[Recherche grbl_alarm_text N\nDéfinit firmware_status=ALARM:N\naddMessageToHistory ERR]

    ALARM -->|non| SETTING{Dollar N égal à une valeur ?}
    SETTING -->|oui| S22{Le dollar 22 est-il égal à homing ?}
    S22 -->|oui| HOMING[Définit homing_cycle_x/y/z\nhoming_single_x/y/z=0]

    SETTING -->|non| GC{Commence par « GC: » entre crochets ?}
    GC -->|oui| PARSER[Définit parser_state\nExtrait G20/G21 vers current_unit]

    GC -->|non| MSG{Commence par « MSG: » entre crochets ?}
    MSG -->|oui| MSGSTORE[addMessageToHistory INFO\nSi Pgm End, définit job_status=completed]

    MSG -->|non| PRB{Commence par « PRB: » entre crochets ?}
    PRB -->|oui| PROBE[Définit probe_status]

    PRB -->|non| VER{Commence par « VER: » entre crochets ?}
    VER -->|oui| FWVER[Définit fw_version\nDéfinit target_fw_info]

    VER -->|non| OPT{Commence par « OPT: » entre crochets ?}
    OPT -->|oui| FLOWCAP[Définit planner_blocks\nDéfinit _stream_rx_buffer_size]

    OPT -->|non| FWD[forwardToScreen - vérifier M117]
```

### Analyse des rapports d'état (`processStatus`)

Un rapport d'état GRBL a la forme suivante :
```
<State|MPos:x,y,z|WCO:x,y,z|FS:feed,spindle|Ov:fo,ro,so|Bf:blocks,bytes|Pn:pins|A:acc>
```
WCO n'est inclus que périodiquement par GRBL ; WPos est déduit lorsqu'il est absent à partir des valeurs WCO stockées.

```mermaid
flowchart TD
    SR[Chaîne de rapport d'état] --> STATE[Extraire l'état\nentre chevrons et premier pipe]
    STATE --> SET_FW[Définir firmware_status\nDéfinir server_status=C\nDéfinir connection_status=C si transport série]

    SR --> MPOS{Pipe MPos avec deux-points présent ?}
    MPOS -->|oui| PM[Analyser les coordonnées MPos dans mpos_data]
    MPOS -->|non| SKIP_MP[mpos_data.present = false]

    SR --> WPOS{Pipe WPos avec deux-points présent ?}
    WPOS -->|oui| PW[Analyser les coordonnées WPos dans wpos_data]

    SR --> WCO{Pipe WCO avec deux-points dans le message ?}
    WCO -->|oui| PWC[Analyser WCO dans wco_data]
    WCO -->|non| LOAD[Charger le WCO stocké depuis ESP3DValues]

    PM & PW & PWC & LOAD --> DERIVE[Déduire les positions manquantes\nWPos = MPos - WCO\nMPos = WPos + WCO]

    DERIVE --> DISPATCH_POS[Affecter MPos à position_mx/my/mz/ma/mb/mc\nAffecter WPos à position_wx/wy/wz/wa/wb/wc\nAffecter WCO à wco_x/y/z/a/b/c s'il est présent dans le message]

    SR --> FS{Pipe FS avec deux-points présent ?}
    FS -->|oui| FEEDSPIN[Définir feed_rate et spindle_speed]
    FS -->|non| FSEP{Pipe F avec deux-points et pipe S avec deux-points séparément ?}
    FSEP -->|oui| FEEDSPIN2[Définir séparément]

    SR --> OV{Pipe Ov avec deux-points présent ?}
    OV -->|oui| OVS[Définir feed_override\nrapid_override\nspindle_override]

    SR --> BF{Pipe Bf avec deux-points présent ?}
    BF -->|oui| BFPARSE[Définir buffer_blocks et buffer_bytes\nMettre à jour _stream_planner_blocks\nMettre à jour _stream_rx_bytes pour le contrôle de flux]

    SR --> PN{Pipe Pn avec deux-points présent ?}
    PN -->|oui| PINS[Définir pin_states]
    PN -->|non| NOPINS[Effacer pin_states une seule fois]

    SR --> AC{Pipe A avec deux-points présent ?}
    AC -->|oui| ACC[Définir accessory_states]

    SR --> LN{Pipe Ln avec deux-points présent ?}
    LN -->|oui| LINE[Définir job_current_line]

    SR --> AX[Définir axis_count à partir du nombre maximal d'axes détectés]
```

---

## Contrôle de flux du streaming

GRBL n'a pas de poignée de main côté firmware au-delà de `ok`. Le boîtier de commande met en œuvre un modèle de contrôle de flux à 3 portes via `cnc_gcode_host_flow` afin d'éviter de saturer le buffer circulaire RX et la file du planner du contrôleur.

```mermaid
flowchart LR
    SEND[Tentative d'envoi de la ligne\nde N octets]

    SEND --> INFLIGHT{Oks en attente\n>= max_in_flight 4 ?}
    INFLIGHT -->|oui| BLOCK1[Bloc - plafond en vol]

    INFLIGHT -->|non| PLANNER{Blocs libres du planner\n<= seuil 1 ?}
    PLANNER -->|oui| BLOCK2[Bloc - planner plein]

    PLANNER -->|non| RXWINDOW{inflight_bytes + N+1\n> rx_buffer_size 128 ?}
    RXWINDOW -->|oui| BLOCK3[Bloc - plafond dur RX]

    RXWINDOW -->|non| RXFREE{N+1 > rx_bytes_free\nd'après le champ Bf ?}
    RXFREE -->|oui| BLOCK4[Bloc - octets RX]

    RXFREE -->|non| SEND_OK[Envoyer la ligne\ngcodeHostFlowOnLineSent]

    ACK[Réception d'un ok] --> ONACK[gcodeHostFlowOnAck\npending_ok--\ninflight_bytes -= line_len]
```

### Valeurs de capacité fournies par ce module

| Méthode | Valeur par défaut | Source | Mise à jour |
|---|---|---|---|
| `getStreamMaxInFlight()` | 4 | Codée en dur | Jamais |
| `getStreamPlannerBlocksFree()` | 15 | `\|Bf:blocks,…\|` | À chaque rapport d'état |
| `getStreamRxBytesFree()` | 0 | `\|Bf:…,bytes\|` | À chaque rapport d'état |
| `getStreamRxBufferSize()` | 128 | `[OPT:flags,blocks,rx]` | Une fois au démarrage via `$I` |

La réponse `[OPT:]` de `$I` (envoyée via `getInitCommand()`) affine la taille du buffer RX à partir de la valeur réelle de compilation de la carte. Les portes de contrôle de flux l'utilisent comme plafond absolu, quelle que soit la valeur rapportée par `|Bf:|`.

---

## Réinitialisation avant reprise et précision de position (a14)

- `requestResetBeforeResume()` arme une machine à états partagée avec les cibles FluidNC et grblHAL : tant qu'elle est armée, un cycle start `~` envoyé via `sendGcode()` devient `gcodeHostService.resetAll()` + soft reset `0x18`, afin qu'une séquence annulée maintenue avec `!` (STOP de sonde ou de changement d'outil) ne puisse jamais reprendre. Voir [cnc_fluidnc.md](cnc_fluidnc.md#réinitialisation-avant-reprise-a14) pour les états.
- `sendGcode()` définit `msg->realtime` à partir du type de commande qu'il connaît, afin que l'hôte gcode ne le dérive pas à nouveau.
- Les positions (et WCO) conservent la précision du rapport du firmware : 3 décimales en mm, 4 en pouce (`report_unit` = `1`).
- Réglages cibles ajoutés dans `esp3d_target_settings_defs.inc` : `esp3d_jog_show_all_axes`, `esp3d_jog_position_unit`, les paramètres de sonde par axe `esp3d_<axis>_probe_params`, les listes de jog avec des sections `mm;…;in;…` et `esp3d_jog_wheel_sensitivity` (builds encodeur). Mêmes clés et mêmes valeurs par défaut que FluidNC : voir [cnc_fluidnc.md](cnc_fluidnc.md#réglages-de-la-cible-a14).

---

## Sondage de l'état

GRBL ne rapporte pas automatiquement ; le boîtier de commande doit interroger. Une fois le démarrage terminé, `handle()` envoie une commande `?` à l'intervalle configuré.

```mermaid
sequenceDiagram
    participant Tick as handle() à chaque tour de boucle de l'hôte
    participant Handler as esp3dGcodeHandler
    participant HAL as esp3d_hal::millis()
    participant Send as sendGcode temps réel priorité normale

    Tick->>Handler: handle()
    Handler->>Handler: sendStartupCommands() si pas encore fait
    Handler->>HAL: millis()
    HAL-->>Handler: maintenant
    Handler->>Handler: now - last_ping >= polling_interval ?
    alt intervalle écoulé
        Handler->>Send: GRBL_RT_STATUS_REPORT
        Send-->>Handler: transmis
        Handler->>Handler: last_ping = now
    end
```

L'intervalle de sondage est stocké dans la NVS (`esp3d_polling_interval`) et mis à jour à l'exécution via `updateReportingInterval()`. Les commandes `?` temps réel utilisent la priorité **normale** afin de respecter l'ordre de la file d'envoi et de ne pas passer devant le G-code de l'utilisateur.

---

## Tables des codes d'erreur et d'alarme

GRBL 1.1 ne rapporte que des codes numériques (`error:N`, `ALARM:N`). Le texte lisible par l'humain se trouve entièrement côté boîtier de commande.

### Codes d'erreur (`grbl_error_text`)

| Code | Texte |
|---|---|
| 1 | Lettre de commande attendue |
| 2 | Format de nombre incorrect |
| 3 | Instruction invalide |
| 4 | Valeur < 0 |
| 5 | Réglage désactivé |
| 6 | Valeur < 3 usec |
| 7 | Échec de lecture EEPROM. Utilisation des valeurs par défaut |
| 8 | Non inactif |
| 9 | Verrou G-code |
| 10 | Homing non activé |
| 11 | Débordement de ligne |
| 12 | Fréquence de pas > 30kHz |
| 13 | Vérifier la porte |
| 14 | Longueur de ligne dépassée |
| 15 | Course dépassée |
| 16 | Commande de jog invalide |
| 17 | Réglage désactivé (le laser nécessite une PWM) |
| 20 | Commande non prise en charge |
| 21 | Violation de groupe modal |
| 22 | Vitesse d'avance non définie |
| 23 | Valeur de commande non entière |
| 24 | Conflit de commande d'axe |
| 25 | Mot répété |
| 26 | Aucun mot d'axe |
| 27 | Numéro de ligne invalide |
| 28 | Mot de valeur manquant |
| 29 | Système de coordonnées non pris en charge |
| 30 | Mode de mouvement G53 invalide |
| 31 | Mots d'axe non autorisés |
| 32 | Les arcs G2/G3 nécessitent des mots d'axe |
| 33 | Cible de mouvement invalide |
| 34 | Erreur de rayon d'arc |
| 35 | Les arcs G2/G3 nécessitent un mot de décalage |
| 36 | Mots de valeur inutilisés |
| 37 | Erreur d'axe de décalage dynamique de longueur d'outil G43.1 |
| 38 | Numéro d'outil > max |

### Codes d'alarme (`grbl_alarm_text`)

| Code | Texte |
|---|---|
| 1 | Fin de course matérielle déclenchée |
| 2 | La cible de mouvement dépasse la course |
| 3 | Réinitialisation en cours de mouvement |
| 4 | Échec de sonde (état initial) |
| 5 | Échec de sonde (pas de contact) |
| 6 | Échec de homing (réinitialisation) |
| 7 | Échec de homing (porte ouverte) |
| 8 | Échec de homing (décrochage) |
| 9 | Échec de homing (pas de fin de course) |

Les réponses mal formées (aucun code numérique après `error:` ou `ALARM:`) sont stockées en texte brut plutôt que d'être silencieusement associées au code 0.

---

## Historique des messages

Le module conserve un buffer circulaire borné de messages du firmware (`[MSG:…]`, `error:N`, `ALARM:N`) pour l'écran d'état du firmware.

```mermaid
flowchart LR
    MSG["[MSG:text]"] -->|INFO| ADD
    ERR["erreur:N"] -->|ERR| ADD
    ALARM["ALARME:N"] -->|ERR| ADD

    ADD["addMessageToHistory\nVerrouillage de _message_history_mutex\nDeque push_back\nPop front si taille > 30\nDéverrouillage"]

    ADD -->|hors verrou| NOTIFY["esp3dXValues.set_value\ncontenu de message_history\nNotifie l'écran LVGL"]

    SCREEN["FirmwareStatusScreen\nLVGL Core 1"] -->|"getMessageHistory()\ncopie instantanée sous verrou"| ADD
```

- **Capacité** : 30 messages (le plus ancien est évacué lorsque le buffer est plein)
- **Sécurité du thread** : `pthread_mutex_t` protège la deque. `set_value()` est appelé **en dehors** du mutex car il acquiert en interne le mutex `ESP3DValues` — détenir les deux simultanément présenterait un risque d'interblocage.
- **API consommateur** : `getMessageHistory()` renvoie un instantané `std::vector` (copié sous verrou) afin que les appelants n'itérent jamais sur une deque vivante.
- **Mémoire insuffisante (a14)** : la construction de la chaîne et le push dans la deque sont enveloppés dans `try` / `catch (std::bad_alloc)`. En cas d'OOM dans la tâche RX, le message est abandonné et l'historique précédent est conservé (journal d'erreur avec le tas libre et le plus grand bloc), au lieu d'un `abort()` qui réinitialiserait la carte.

---

## Utilitaires pour les codes M et l'état du parseur

Le module fournit des utilitaires statiques utilisés par les écrans de l'interface du `grbl_module` :

```mermaid
classDiagram
    class StaticUtilities {
        +parseMCodes(gc_state) uint8_t
        +is_mcode_set(mcodes, mask) bool
        +extractWCS(parser_state) const char*
        +extractValue(parser_state, prefix) const char*
        +isRealTimeCommand(cmd) bool
    }

class MCodeMask {
        <<enumeration>>
        M3 = 0x01 Broche sens horaire
        M4 = 0x02 Broche sens anti-horaire
        M5 = 0x04 Broche OFF
        M7 = 0x08 Refroidissement brume
        M8 = 0x10 Refroidissement continu
        M9 = 0x20 Refroidissement OFF
    }
```

| Utilitaire | Rôle |
|---|---|
| `parseMCodes(gc_state)` | Retourne un masque de bits des codes M actifs à partir de la chaîne d'état du parseur `[GC:]` |
| `is_mcode_set(mcodes, mask)` | Teste un bit de code M unique |
| `extractWCS(parser_state)` | Extrait le système de coordonnées de travail actif (G54–G59, G28, G30, G92) |
| `extractValue(parser_state, prefix)` | Extrait une valeur numérique à partir d'un caractère de préfixe (par ex. `'F'`, `'S'`, `'T'`) |
| `isRealTimeCommand(cmd)` | Retourne true pour les octets temps réel d'un octet (0x3F, 0x21, 0x7E, 0x18, 0x83–0x85, 0x90–0x9E, 0xA0–0xA1) |

---

## Exécution des macros

GRBL n'a pas de carte SD dans le firmware. Les macros sont des fichiers stockés sur la **SD du boîtier de commande** et transmis en flux par l'hôte gcode.

```mermaid
sequenceDiagram
    participant Screen as macrosScreen / UI
    participant Handler as esp3dGcodeHandler
    participant GcodeHost as gcodeHostService

    Screen->>Handler: runMacroFile("/macros/mymacro.nc")
    Handler->>Handler: Préfixer le chemin par "/sd"
    Handler->>GcodeHost: addStream("/sd/macros/mymacro.nc", admin, executeAsMacro=true)
    GcodeHost-->>Screen: le streaming démarre en tête de la file de scripts
```

Définir `executeAsMacro = true` place le flux en **tête** de la file de scripts afin qu'il s'exécute avant toute tâche en file.

---

## Routeur d'écrans de l'interface

Le `grbl_module` enregistre son propre routeur d'écrans `createScreen()` dans `main/display/cnc/grbl/screens/esp3d_screen_type.cpp`. Toute la création d'écrans pour la variante GRBL passe par cette fonction. Les écrans sont partagés avec les autres variantes CNC lorsque cela est possible (voir [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)).

```mermaid
flowchart TD
    CS[type createScreen] --> MAIN[main → mainScreen]
    CS --> STATUS[status → statusScreen]
    CS --> JOG[jog → jogScreen]
    CS --> PROBE[probe → probeScreen spécifique GRBL]
    CS --> FILES[files → filesScreen pendant SD avec file_scan_task]
    CS --> TOOL[change_tool → changeToolScreen spécifique GRBL]
    CS --> MACROS[macros → macrosScreen]
    CS --> SETTINGS[settings → settingsScreen]
    CS --> SETTINGS_LIST[settings_list → settingsListScreen]
    CS --> INFO[information → informationScreen]
    CS --> SPLASH[splash → splashScreen]
    CS --> LANG[languages → languagesScreen]
    CS --> BAUD[baudrate → baudrateScreen]
    CS --> CONN[connection_status → connectionStatusScreen]
    CS --> POLL[polling → pollingScreen]
    CS --> SCAN[scan_bt / wifi_scan / server_scan conditionné par les options de compilation]
```

### Écrans spécifiques à GRBL

| Écran | Fichier | Différence principale avec les écrans similaires |
|---|---|---|
| `filesScreen` | `grbl/screens/files_screen.cpp` | Scanne la **SD du boîtier de commande** à l'aide de `file_scan_task` + `dirent` ; aucune liste de fichiers du firmware |
| `probeScreen` | `grbl/screens/probe_screen.cpp` | Lit la valeur `probe_status` définie par le parseur `[PRB:]` |
| `changeToolScreen` | `grbl/screens/change_tool_screen.cpp` | Changement d'outil via une séquence ignore ou probe ; aucune table d'outils côté firmware |

---

## Différences principales avec les cibles sœurs

| Fonctionnalité | cnc_grbl (ce module) | [cnc_fluidnc](cnc_fluidnc.md) | [cnc_grblhal](cnc_grblhal.md) |
|---|---|---|---|
| Rapport d'état | Interrogation `?` à intervalle | Rapport automatique (aucune interrogation nécessaire) | Interrogation `?` à intervalle |
| Fichiers de la carte SD | SD du boîtier de commande uniquement | SD du firmware (FluidNC web FS) | SD du firmware (grblHAL) |
| Retour à l'origine | `$H` tous axes uniquement via `$22` | Configurable par axe | Configurable par axe |
| Format d'erreur | `error:N` numérique | `error:N` identique | `error:N` identique |
| Format d'alarme | `ALARM:N` numérique | `[MSG:ERR …]` format enrichi | `ALARM:N` identique |
| Interrogation de l'état du parseur | `$G` produit `[GC:…]` | `$G` produit `[GC:…]` | `$G` produit `[GC:…]` |
| Capacité du tampon RX | 128 o par défaut, affinée à partir de `[OPT:]` | Cadrage WebSocket plus grand | Configurable |
| Commande d'initialisation au démarrage | `$I` via `getInitCommand()` | `$I` | `$I` |
| Rapports multilignes | Non utilisé | Non utilisé | Utilisé pour certaines réponses |
| Exécution des macros | Transmise en flux depuis la SD du boîtier de commande | Commande Run vers la SD du firmware | Commande Run vers la SD du firmware |

---

## Valeurs observables publiées

Ce module écrit dans `ESP3DValues` à chaque cycle d'analyse d'état. Voir [values.md](values.md) pour la référence complète du magasin de valeurs observables.

| ESP3DValuesIndex | Défini par | Déclencheur |
|---|---|---|
| `firmware_status` | `processStatus`, `processCommand` | État issu du rapport d'état, de l'erreur ou de l'alarme |
| `server_status` | `processStatus`, bannière, réponse `$I` | État valide, bannière `Grbl ` ou réponse `$I` |
| `connection_status` | `processStatus`, bannière, réponse `$I` | Transport série / UART Ext confirmé |
| `report_unit` | `processCommand` | `$13=` dans le dump `$$` (`0` mm, `1` pouce) |
| `position_mx/my/mz/ma/mb/mc` | `processStatus` | `\|MPos:` dans l'état |
| `position_wx/wy/wz/wa/wb/wc` | `processStatus` | `\|WPos:` ou valeur dérivée |
| `wco_x/y/z/a/b/c` | `processStatus` | `\|WCO:` lorsqu'il est présent dans le message |
| `axis_count` | `processStatus` | Nombre maximal d'axes détecté dans les positions |
| `feed_rate` | `processStatus` | `\|FS:` ou `\|F:` |
| `spindle_speed` | `processStatus` | `\|FS:` ou `\|S:` |
| `feed_override` | `processStatus` | `\|Ov:` champ 0 |
| `rapid_override` | `processStatus` | `\|Ov:` champ 1 |
| `spindle_override` | `processStatus` | `\|Ov:` champ 2 |
| `buffer_blocks` | `processStatus` | `\|Bf:` champ 0 |
| `buffer_bytes` | `processStatus` | `\|Bf:` champ 1 |
| `pin_states` | `processStatus` | `\|Pn:` ; remis à zéro une fois lorsque le champ est absent (toutes les broches relâchées) |
| `accessory_states` | `processStatus` | `\|A:` |
| `job_current_line` | `processStatus` | `\|Ln:` |
| `fw_version` | `processCommand` | `[VER:]` ou bannière `Grbl ` |
| `target_fw_info` | `processCommand` | `[VER:]` ou bannière `Grbl ` |
| `planner_blocks` | `processCommand` | `[OPT:]` |
| `parser_state` | `processCommand` | `[GC:]` |
| `current_unit` | `processCommand` | G20/G21 dans `[GC:]` |
| `homing_cycle_x/y/z` | `processCommand` | Réglage `$22=` |
| `homing_single_x/y/z` | `processCommand` | `$22=` toujours `"0"` pour GRBL |
| `probe_status` | `processCommand` | `[PRB:]` |
| `last_error_status` | `processCommand` | `error:N` ou `ALARM:N` |
| `job_status` | `processCommand` | `[MSG:Pgm End]` |
| `message_history` | `addMessageToHistory` | Tout message INFO/ERR |
| `status_bar_label` | `forwardToScreen` | Commande `M117` |

---

## Documentation associée

- [cnc_fluidnc.md](cnc_fluidnc.md) — intégration du firmware FluidNC (cible sœur)
- [cnc_grblhal.md](cnc_grblhal.md) — intégration du firmware grblHAL (cible sœur)
- [gcode_host.md](gcode_host.md) — pipeline de streaming et architecture de contrôle de flux
- [cnc_gcode_host_flow.md](cnc_gcode_host_flow.md) — implémentation du contrôle de flux à 3 portes
- [values.md](values.md) — magasin de valeurs observables `ESP3DValues`
- [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) — cycle de vie du transport et modèle d'état de connexion
- [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) — cœur de l'hôte GCode et répartition du flux CNC
- [gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) — détail de la machine à états du streaming
- [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) — aperçu du système d'écrans de l'interface
