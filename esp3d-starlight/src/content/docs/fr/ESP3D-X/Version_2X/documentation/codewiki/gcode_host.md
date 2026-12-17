---
title: "Module GCode Host"
---

# Module GCode Host

Le module `gcode_host` est le **planificateur central de commandes CNC** du firmware du boîtier de commande. Toute commande G-code ou ESP sortante — qu'elle soit saisie de manière interactive, déclenchée par une macro ou transmise en flux depuis un fichier — est ordonnée, cadencée et acquittée par ce module. Il applique le contrôle de flux, sérialise les sources de commandes concurrentes et gère le cycle de vie complet des travaux de streaming.

---

## Documentation associée

| Document | Sujet |
|----------|-------|
| [`gcode_host_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | Répartition flux Core + domaine, câblage CMake, périmètre des tests |
| [`gcode_host_streaming_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) | Détail de la machine à états, sémantique pause/reprise/abandon, portes de flux |
| [`esp3d_message_priority_system.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_message_priority_system.md) | Routage des messages normaux vs haute priorité |
| [`connection_management.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | Cycle de vie du transport, état de la connexion |
| [`Core_Platform_&_Infrastructure.md`](Core_Platform_and_Infrastructure.md) | Classe de base ESP3DClient, système de messages |

---

## 1. Rôle et position du module

Le module `gcode_host` se situe entre tous les producteurs de commandes (écrans de l'interface, macros, gestionnaires HTTP/WebSocket, le sous-système de commandes) et le transport de sortie unique actif (série, USB-série, Bluetooth SPP/BLE, Socket ou WebSocket). Il est le **seul propriétaire du canal CNC sortant**.

```mermaid
graph TB
    subgraph Producers
        UI[Écrans de l'interface<br/>jog / statut / macros]
        CMD[ESP3DCommands<br/>ESP700 / ESP701]
        HTTP[HTTP / WebSocket<br/>gestionnaires]
        MACRO[Macro Manager<br/>scripts SD / Flash]
    end

    GH["ESP3DGCodeHostService<br/>(gcode_host)"]

    subgraph Transports["Transports de sortie - un actif"]
        SER[UART série]
        USB[USB série]
        BT[BT SPP / BLE]
        SOCK[Socket / WebSocket]
    end

    CNC["Firmware CNC<br/>FluidNC / grblHAL / GRBL"]

    Producers -->|"process(msg)"| GH
    GH -->|"dispatch vers _outputClient"| Transports
    Transports <-->|octets| CNC
    CNC -->|"ok / error / status"| Transports
    Transports -->|messages RX| GH
```

---

## 2. High-Level Architecture

The module is split into a **target-independent core** and a **per-firmware-family flow implementation**. The split is fixed at compile time by CMake — there is no runtime polymorphism.

```mermaid
graph LR
    subgraph Core["Core - main/modules/gcode_host/"]
        HSvc["ESP3DGCodeHostService<br/>Queues · State machine · File I/O<br/>Timeout · Purge · ESP700 API"]
        XStr["ESP3DXStream<br/>Transport orchestrator"]
    end

    subgraph Flow["Flow - main/target/family/modules/gcode_host/"]
        CNC_F["CNC flow - target/cnc/<br/>ok credit + planner/RX gates"]
        NONE_F["None flow - target/none/<br/>Permissive passthrough"]
        FUT_F["3D flow - target/3dprinter/ ⬜<br/>Stub until Marlin"]
    end

    subgraph Handler["Handler - main/target/firmware/"]
        FNC[FluidNC handler]
        GBH[grblHAL handler]
        GBL[GRBL handler]
    end

    HSvc -->|"gcodeHostFlow*()"| Flow
    XStr --> HSvc
    HSvc -->|"esp3dGcodeHandler.*"| Handler
```

**Responsabilités par couche :**

| Couche | Chemin | Rôle |
|-------|------|------|
| **Core** | `main/modules/gcode_host/` | Files d'attente, tâche FreeRTOS, E/S fichier, machine à états, `_forwardUrgent`, API ESP700/701 |
| **CNC flow** | `main/target/cnc/modules/gcode_host/` | Crédit `ok` + portes planner-buffer/fenêtre RX — actif aujourd'hui |
| **None flow** | `main/target/none/modules/gcode_host/` | Passage direct permissif pour `TARGET_FW_NONE` |
| **3D flow ⬜** | `main/target/3dprinter/modules/gcode_host/` | Stub tant que le streaming Marlin avec somme de contrôle n'est pas implémenté |
| **Handler** | `main/target/cnc/<fw>/` | Analyse des rapports d'état, maintenance des caches de tampons, `hasAck()`, `isRealTimeCommand()` |

---

## 3. Carte des fichiers sources

```
main/modules/gcode_host/
├── esp3d_gcode_host_service.h      ← ESP3DGCodeHostService, ESP3DGcodeStream, ESP3DPurgeCommand
├── esp3d_gcode_host_service.cpp    ← Main service implementation + FreeRTOS task
├── esp3d_gcode_host_types.h        ← Enums: stream type, stream state, host state, errors
├── esp3d_x_stream.h                ← ESP3DXStream declaration
└── esp3d_x_stream.cpp              ← Transport orchestrator + streamTask

main/target/cnc/modules/gcode_host/
└── esp3d_gcode_host_flow.cpp       ← CNC flow gate logic (ok credit + planner + RX window)

main/target/none/modules/gcode_host/
└── esp3d_gcode_host_flow.cpp       ← Permissive stub (TARGET_FW_NONE)

main/target/cnc/<firmware>/
├── esp3d_gcode_handler_service.h   ← Handler interface
└── esp3d_gcode_handler_service.cpp ← Status parsing, buffer cache, firmware-specific logic
```

---

## 4. Structures de données principales

### `ESP3DGcodeStream`

Chaque élément en file d'attente — qu'il s'agisse d'une commande unique, d'un lot multi-commandes ou d'un chemin de fichier — est un nœud `ESP3DGcodeStream` alloué dans le tas :

| Champ | Type | Description |
|-------|------|-------------|
| `id` | `uint64_t` | Horodatage de création en ms — également utilisé comme base de durée du travail |
| `requestId` | `uint` | Étiquette d'origine pour `purgeByRequestId()` (0 = non étiqueté, jamais purgé) |
| `totalSize` | `uint64_t` | Longueur en octets de la chaîne de charge utile ou taille du fichier |
| `processedSize` | `uint64_t` | Octets confirmés comme traités (utilisé pour le suivi de progression) |
| `cursorPos` | `uint64_t` | Position de lecture actuelle dans la charge utile ou le fichier |
| `type` | `ESP3DGcodeHostStreamType` | Classification du flux (voir le tableau ci-dessous) |
| `state` | `ESP3DGcodeStreamState` | État actuel de la machine à états |
| `auth_type` | `ESP3DAuthenticationLevel` | Contexte d'authentification transmis depuis l'origine |
| `active` | `bool` | Défini par la sélection de flux ; les flux non actifs sont maintenus sans traitement |
| `dataStream` | `char*` | Chaîne de charge utile ou chemin de fichier alloué dans le tas |
| `realtime` | `bool` | Octet de commande temps réel (depuis `ESP3DMessage::realtime`) : envoyée brute, sans `\n`, sans crédit de flux, sans attente d'acquittement (a14) |
| `origin` | `ESP3DClientType` | Client d'origine d'un flux de commandes (`no_client` pour les fichiers et les scripts internes) : permet à un débordement de tampon local de ne purger que cette source (a14) |

`_addStream()` / `_addStreams()` prennent le drapeau `realtime` et l'`origin`. Un échec d'allocation (tas épuisé, par exemple sous un afflux de saisies client) rejette la commande avec un journal d'erreur ; non attrapée, l'exception avait pour effet de `abort()` la tâche hôte.

### `ESP3DPurgeCommand`

Utilisé dans la surcharge de purge séquencée pour des commandes ordonnées après purge avec des délais entre les commandes :

| Champ | Type | Description |
|-------|------|-------------|
| `cmd` | `const char*` | Chaîne de commande à envoyer en haute priorité après la purge |
| `delay_ms` | `uint32_t` | Délai appliqué après l'envoi de cette commande (0 = aucun) |

### Types de flux (`ESP3DGcodeHostStreamType`)

| Type | Source | File d'attente | Description |
|------|--------|-------|-------------|
| `single_command` | UI / API | `_scripts` | Une commande G-code ou ESP |
| `multiple_commands` | API | `_scripts` | Lot de commandes séparées par une nouvelle ligne ou un point-virgule |
| `fs_script` | Macro | `_scripts` | Fichier du système de fichiers Flash, exécuté immédiatement (prioritaire) |
| `sd_script` | Macro | `_scripts` | Fichier de carte SD, exécuté immédiatement (prioritaire) |
| `fs_stream` | ESP700 | `_streams` | Travail de fichier Flash transmis en flux ligne par ligne |
| `sd_stream` | ESP700 | `_streams` | Travail de carte SD transmis en flux ligne par ligne |

La distinction entre `*_script` et `*_stream` est établie dans `_add_stream()` par le drapeau `executeFirst` : les scripts rejoignent la file d'attente prioritaire `_scripts` ; les flux rejoignent la file d'attente `_streams` (travail principal).

---

## 5. Système à double file d'attente

Le service maintient deux listes indépendantes, chacune protégée par son propre mutex :

```mermaid
graph TB
    subgraph Scripts["_scripts  -  file d'attente immédiate / prioritaire"]
        S1[single_command]
        S2[multiple_commands]
        S3[fs_script]
        S4[sd_script]
    end

    subgraph Streams["_streams  -  file d'attente des travaux de fichier longs"]
        M1["fs_stream - travail 1"]
        M2["fs_stream - travail 2"]
    end

    SEL["_handle_stream_selection()"]
    ACT["Flux actif<br/>_current_stream_ptr"]

    Scripts -->|"a la priorité"| SEL
    Streams -->|"repli lorsque _scripts est vide"| SEL
    SEL --> ACT
```

**Selection rules (evaluated every `handle()` tick):**

1. If `_scripts` is non-empty, its front entry becomes the active stream.
2. If `_scripts` is empty and `_streams` has an entry, it becomes active.
3. Only file streams (`fs_stream`, `sd_stream`) can be **preempted** by an incoming script; command streams run to completion uninterrupted.
4. A file stream can only be preempted while in `ready_to_read_cursor` or `paused` state.
5. When all scripts drain and a paused main stream has `_resume_pending` set, stream selection triggers the job restart (`start` state) automatically.

Maximum queue depth: **50 entries** (`ESP3D_MAX_STREAM_SIZE`) per queue independently; excess additions are dropped with a rate-limited error log (at most once per 2 s).

---

## 6. Stream State Machine

Each `ESP3DGcodeStream` advances through the following states, driven by `_handle_stream_states()` up to **4 steps per `handle()` tick** (configurable via `ESP3D_GCODE_HOST_MAX_STATE_STEPS_PER_HANDLE`):

```mermaid
stateDiagram-v2
    direction LR
    [*] --> start : stream enqueued

    start --> ready_to_read_cursor : file opened / command ready
    start --> error : open failed

    ready_to_read_cursor --> read_cursor : no pending request
    ready_to_read_cursor --> pause  : pause requested (main stream only)
    ready_to_read_cursor --> abort  : abort requested (main stream only)

    read_cursor --> send_gcode_command : G-code line read
    read_cursor --> send_esp_command   : ESP command detected
    read_cursor --> end                : cursor == totalSize
    read_cursor --> error              : read failure

    send_gcode_command --> wait_for_ack         : ack needed AND at in-flight cap
    send_gcode_command --> ready_to_read_cursor : ack not needed OR credits available
    send_gcode_command --> ready_to_read_cursor : flow gate closed - yield + save line
    send_gcode_command --> error                : no connection / alloc failure

    wait_for_ack --> ready_to_read_cursor : ok received and credits available
    wait_for_ack --> error                : timeout 10 s

    send_esp_command --> ready_to_read_cursor : continue reading
    send_esp_command --> end                  : single_command done
    send_esp_command --> error                : alloc failure

    pause --> paused : pause script queued or skipped
    paused --> resume : resume notification received

    resume --> paused : resume script queued, _resume_pending set

    abort --> end : stop script queued or skipped

    error --> end : cleanup and user notification

    end --> [*] : stream node freed
```

**États bloquants** — la machine à états n'enchaîne pas d'étapes supplémentaires dans le même tick lorsqu'elle se trouve dans l'un de ceux-ci :
`wait_for_ack`, `paused`, `pause`, `error`, `end`, `abort`

---

## 7. Boucle d'exécution (`handle()`)

`handle()` est appelé toutes les `ESP3D_GCODE_HOST_TASK_TICK_MS` millisecondes (**10 ms** par défaut) depuis la tâche FreeRTOS dédiée (`esp3d_gcode_host_task`, Core 0, priorité 14) :

```mermaid
sequenceDiagram
    participant Task as gcode_host_task
    participant H  as handle()
    participant N  as _handle_notifications()
    participant S  as _handle_stream_selection()
    participant M  as _handle_msgs() - file d'attente RX
    participant ST as _handle_stream_states() - jusqu'à 4 étapes
    participant GH as esp3dGcodeHandler.handle()

    loop toutes les 10 ms
        Task ->> H  : appel
        H  ->> N  : vérifier les notifications FreeRTOS pause/reprise/abandon (indices 1 / 2 / 3)
        H  ->> S  : sélectionner le flux actif (scripts avant les flux)
        H  ->> M  : vider la file d'attente RX - ok / error / status du firmware
        H  ->> ST : faire avancer la machine à états (max 4 étapes, arrêt sur état bloquant)
        H  ->> GH : tick du gestionnaire de firmware
    end
```

**a14 :** `handle()` appelle d'abord `consumeControllerSessionReset()` (voir §11b). La durée du tick par phase est journalisée au niveau debug (instrumentation temporaire, 2026-11-01).

> **Pourquoi RX avant les états ?** Un `ok` reçu dans `_handle_msgs()` libère `wait_for_ack` afin que la chaîne `ready → read → send` puisse s'exécuter entièrement dans le **même tick** — critique pour le débit du streaming GRBL une ligne à la fois sur série/USB/BT.

---

## 8. Contrôle du flux CNC

L'implémentation du flux CNC (`target/cnc/modules/gcode_host/esp3d_gcode_host_flow.cpp`) soumet chaque ligne G-code à quatre vérifications concurrentes avant d'autoriser la transmission :

```mermaid
flowchart TD
    SEND["gcodeHostFlowCanSendLine(line_len)"]
    C1{"pending_ok < max_in_flight?"}
    C2{"planner blocks > threshold?"}
    C3{"inflight_bytes + wire_len ≤ rx_buffer_size?"}
    C4{"wire_len ≤ Bf-bytes snapshot?"}
    OK["✅ peut envoyer"]
    BLOCK["🚫 céder la main à ready_to_read_cursor<br/>(sauvegarder la ligne - des scripts peuvent s'exécuter pour rafraîchir Bf)"]

    SEND --> C1
    C1 -- Non  --> BLOCK
    C1 -- Oui --> C2
    C2 -- Non  --> BLOCK
    C2 -- Oui --> C3
    C3 -- Non  --> BLOCK
    C3 -- Oui --> C4
    C4 -- Non  --> BLOCK
    C4 -- Oui --> OK
```

| Gate | Mechanism | Threshold |
|------|-----------|-----------|
| **ok credit** | `pending_ok` counter (lines sent minus oks received) | `getStreamMaxInFlight()` — 4 on FluidNC / grblHAL |
| **Planner buffer** | `|Bf:blocks|` from status report cache | ≤ 5 blocks → blocked |
| **RX window (hard)** | Local ring of in-flight wire-byte lengths; pushed on send, popped on ok or error | `getStreamRxBufferSize()` — grblHAL: 1024 B, FluidNC: 256 B |
| **RX bytes snapshot** | Last `|Bf:bytes|` value from status report | Line must fit; gate inactive until first report received |

### Flow API (one implementation compiled per build)

| Function | Called when |
|----------|-------------|
| `gcodeHostFlowReset()` | Stream start, abort, clear-all, error |
| `gcodeHostFlowCanSendLine(len)` | Before TX in `send_gcode_command` state |
| `gcodeHostFlowOnLineSent(cmd)` | After successful dispatch — increments `pending_ok`, pushes RX ring |
| `gcodeHostFlowOnAck()` | On RX `ok` — decrements `pending_ok`, pops RX ring |
| `gcodeHostFlowOnNack()` | On RX `error:N` — decrements `pending_ok`, pops RX ring |
| `gcodeHostFlowAtInFlightCap()` | After send — decides whether to enter `wait_for_ack` |
| `gcodeHostFlowPendingOk()` | Query current in-flight credit count |

### Flow-Gate Yield (Livelock Prevention)

When the gate refuses a line in `send_gcode_command`, the stream **does not park** there — that state is non-interruptible, so queued scripts (the GRBL `?` status poller that refreshes `|Bf:|`) would never run and the planner gauge would never reopen the gate. Instead:

1. The already-read line is saved: `_flow_pending_line`, `_flow_pending_stream`, `_flow_pending_cursor`.
2. The stream yields back to `ready_to_read_cursor` (interruptible — scripts can run).
3. On re-entry to `read_cursor`, the saved line is restored and the stream jumps directly back to `send_gcode_command` without re-reading from file.
4. On pause/abort while a line is pending, `cursorPos` is rewound to `_flow_pending_cursor` so that resume re-reads the line correctly (consistent with `_openFile` / `fseek` on resume).

### Keepalive / Link Watchdog

Both `wait_for_ack` and flow-gate-closed states share the same watchdog rule, independent of the user-set polling interval:

- After **`ESP3D_WAIT_ACK_KEEPALIVE_MS`** (2 s) of silence: a realtime `?` is sent at **high priority** (no flow credit consumed) — a live controller always answers `?` even in Hold or dwell.
- After **`ESP3D_COMMAND_TIMEOUT`** (10 s) total silence: flow reset, stream set to `error` state (`time_out`), `communication_lost` displayed on the status bar.
- **Status reports reset the timeout (a14).** CNC `<…>` reports are typed `response`, not `status`; they are now recognised (same test as the handlers' `isStatus()`) and reset the timeout, otherwise a command holding its `ok` for more than 10 s (`$H` homing, long `G4`, feed hold) still ended in `time_out` although the keepalive `?` was answered.

---

## 9. Priority and Urgent Bypass

The service routes messages based on `ESP3DMessagePriority` immediately inside `process()`:

```mermaid
flowchart LR
    MSG["process(msg)"]
    CHK{"msg->priority == high?"}
    URG["_forwardUrgent(msg)<br/>Re-target to _outputClient<br/>Enqueue at TX front<br/>(no flow, no ack wait)"]
    QUEUE["addRxData(msg)<br/>Normal RX queue<br/>Stream state machine + flow control"]

    MSG --> CHK
    CHK -- Yes --> URG
    CHK -- No  --> QUEUE
```

**Les messages à haute priorité (urgents) contournent entièrement :**
- La file RX et la machine à états du flux
- Tous les verrous du contrôle du flux CNC
- L'attente d'ACK et le suivi des délais d'attente

Commandes urgentes typiques : feed hold `!`, cycle start `~`, soft reset `0x18`, jog cancel `0x85`, flux probe/estop, keepalive `?` injecté par le watchdog et commandes d'annulation post-purge injectées par `_sendHighPriorityCommand()`.

Voir [`esp3d_message_priority_system.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_message_priority_system.md) pour la référence complète du routage des priorités.

---

## 10. Pause / Reprise / Abandon

La pause, la reprise et l'abandon sont signalés par des notifications de tâche FreeRTOS sur des indices dédiés (pause=1, resume=2, abort=3 ; l'indice 0 est le signal de réveil général). Ils ne ciblent que le **flux principal** (`_current_main_stream_ptr`) — pas des scripts arbitraires.

```mermaid
sequenceDiagram
    participant UI      as Thread UI
    participant Host    as gcode_host_task
    participant Scripts as file d'attente _scripts
    participant Job     as job fs_stream

    UI   ->> Host    : pause() - xTaskNotifyGiveIndexed(1)
    Note over Host   : Appliqué dans ready_to_read_cursor<br/>seulement si current == flux principal.<br/>Le script (ex. ? poller) s'exécute d'abord jusqu'à la fin.
    Host ->> Job     : state = paused
    opt _pause_script configuré
        Host ->> Scripts : _add_stream(pause_script)
        Scripts -->> Host: le script s'exécute jusqu'à la fin
    end

    UI   ->> Host    : resume() - xTaskNotifyGiveIndexed(2)
    Host ->> Job     : state = resume → retour à paused, _resume_pending = true
    opt _resume_script configuré
        Host ->> Scripts : _add_stream(resume_script)
    end
    Note over Host   : _handle_stream_selection détecte<br/>_scripts vide + _resume_pending<br/>→ déclenche start (réouverture du fichier + fseek)
    Host ->> Job     : state = start → ready_to_read_cursor

    UI   ->> Host    : abort() - xTaskNotifyGiveIndexed(3)
    Host ->> Job     : state = abort → end
    opt _stop_script configuré
        Host ->> Scripts : _add_stream(stop_script)
    end
```

**Key invariants:**

| Rule | Reason |
|------|--------|
| Pending pause/abort deferred while a **script** is active | Prevents trapping a `?` polling script in `pause` state (re-injecting `_pause_script` every tick) |
| `_resume_pending` delays job restart until `_scripts` drains | Prevents job lines going out before the resume script (e.g. motion before spindle restart) |
| Stale requests discarded when main stream ends | Must not fire on the next job |
| Second resume while `_resume_pending` ignored | No double script injection |
| Pause while already paused is ignored | No re-queuing of pause scripts |
| Pause during resume script cancels `_resume_pending` | Job stays paused instead of bouncing |
| `abortAll()` drops all queued `_streams` entries behind the current job | Scripts are kept (stop script must still run) |

---

## 11. Purge API

The purge functions atomically clear queued commands and optionally inject a high-priority command afterward. They gate the host task using `_emergency_stopping` + `_waitHandleIdle(timeout)` (50 ms for the purges, 500 ms for `resetAll()`) before mutating the queues. On timeout the purge is **refused**, never forced: the lists stay untouched and only the command after the purge is sent. See [gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md), "Purges from another task":

```mermaid
sequenceDiagram
    participant Caller as Caller - e.g. jog_screen
    participant Flag   as _emergency_stopping
    participant Host   as handle() tick
    participant Q      as RX / TX / _scripts queues

    Caller ->> Flag   : _emergency_stopping = true
    Caller ->> Host   : _waitHandleIdle(timeout) - waits for in-progress tick to finish (false = purge refused)
    Caller ->> Q      : purgeRxByOrigin / purgeRxByRequestId
    Caller ->> Q      : purgeTxByOrigin / purgeTxByRequestId
    Caller ->> Q      : erase matching _scripts entries<br/>clear _current_stream_ptr before free (no dangling pointer)
    opt commandAfterPurge set
        Caller ->> Host : _sendHighPriorityCommand(cmd)
    end
    Caller ->> Flag   : _emergency_stopping = false
```

### Méthodes de purge disponibles

| Méthode | Filtre | Cas d'usage typique |
|--------|--------|-----------------|
| `purgeByOrigin(origin, cmd?)` | origine `ESP3DClientType` | Annuler toutes les commandes provenant d'une source d'entrée spécifique |
| `purgeByRequestId(id, cmd?)` | `uint requestId` | Annuler les commandes étiquetées avec un ID connu (p. ex. tous les déplacements jog) |
| `purgeByRequestId(id, cmds[], n)` | `uint requestId` + commandes post-purge séquencées | Arrêt jog en douceur avec décélération progressive et délais entre les commandes |

> L'ID de requête `0` est **non étiqueté** et n'est jamais associé par `purgeByRequestId`. Le champ `stream->id` est un horodatage de création — ce n'est pas un ID de requête et il ne faut pas le comparer comme tel.

---

### 11b. API de réinitialisation, de débordement et de session (a14)

| Méthode | Thread | Rôle |
|--------|--------|------|
| `resetAll()` | n'importe quel (UI) | Supprime tout ce que l'hôte détient : commandes et jobs en file (y compris le job courant), état du contrôle du flux, file RX ; efface le verrou de débordement d'entrée. Appelée lors d'un soft reset du contrôleur (Restart, Recover, réinitialisation avant reprise) : le contrôleur jette son tampon, donc aucun `ok` ne reviendrait pour la ligne en cours. Utilise `_waitHandleIdle(500)` ; refusée si le délai est dépassé (le soft reset parvient quand même au contrôleur, et sa bannière réinitialise l'état de l'hôte sur la tâche hôte) |
| `inputOverflowLatched()` | n'importe quel | `esp3d_rx_input_closed()` : positionné par un débordement d'entrée, effacé uniquement par `resetAll()` ; les indicateurs d'état affichent une erreur tant qu'il est positionné |
| `requestControllerSessionReset()` | tâche RX cible | La bannière de bienvenue est arrivée (soft reset provenant de n'importe quelle source, ou redémarrage du contrôleur) : positionne un drapeau atomique |
| `consumeControllerSessionReset()` | tâche hôte | Applique une réinitialisation de session en attente (réinitialise l'état de l'hôte ; message local si un job a été abandonné). Appelée au début de `handle()` et par `sendStartupCommands()` du handler avant qu'elle ne mette quoi que ce soit en file, afin que la séquence de démarrage rejouée ne soit jamais supprimée |

`_waitHandleIdle(timeout_ms = 50)` renvoie `false` lorsque le tick est toujours en cours au moment du délai, et l'appelant ne doit alors pas toucher aux listes ni aux pointeurs de flux (un `resetAll()` forcé a provoqué un `LoadProhibited` dans `_handle_stream_selection()`, 2026-11-01). Appelée depuis la tâche hôte elle-même, elle renvoie `true` immédiatement. Elle attend un vrai tick FreeRTOS (10 ms avec `CONFIG_FREERTOS_HZ=100`) : une attente plus courte est un simple yield, et depuis LVGL (priorité 15) elle n'a jamais laissé la tâche hôte (14, même cœur) terminer son tick.

**Débordement d'entrée :** lorsque la garde de mémoire basse a refusé des messages entrants, les commandes en file ne peuvent plus être considérées comme fiables. L'hôte supprime tout, job compris ; pendant un job, il envoie aussi un feed hold (le contrôleur exécute encore ses déplacements en tampon ; Restart le réinitialise ensuite en soft reset). L'hôte en est notifié une fois par épisode (les chiffres du tas après la purge permettent de distinguer un raz-de-marée d'une fuite), le statut est republié pour que les indicateurs affichent l'erreur, et l'alerte critique est déclenchée ([firmware_status.md](firmware_status.md)). Tant que l'entrée est fermée, les lignes déjà mises en file par un transport sont supprimées, et les commandes normales du boîtier de commande sont également bloquées (les acks des lignes purgées encore dans le contrôleur leur seraient attribuées) ; seules les réponses CNC et les commandes temps réel passent.

**Débordement de tampon local (cas B) :** `_purgeOrigin(origin)` purge les messages RX / TX et les scripts en file d'attente d'une seule source, avec un avis local ; le reste continue de fonctionner. `_cncResponsesLost()` gère les réponses CNC perdues ou les lignes non envoyées au CNC (`esp3d_tx_line_lost`, S21) : réinitialisation du flux et arrêts des flux avec une erreur. Une ligne d'entrée isolée abandonnée en cas de faible mémoire est signalée au plus une fois toutes les 10 s. Les journaux de messages refusés et de liste de scripts pleine sont limités en fréquence (1 par seconde avec un compteur). Modèle complet : [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md), « Lost Lines, Input Overflow and Resets ».

---

## 12. Sélection du transport de sortie (`ESP3DXStream`)

`ESP3DXStream` s'exécute en tant que **tâche FreeRTOS `tftStream`** (cœur 0). Elle démarre `gcodeHostService`, puis démarre exactement un client de transport de sortie en fonction du réglage du client de sortie persisté dans NVS :

```mermaid
flowchart TD
    BEGIN["ESP3DXStream::begin()"]
    READ["getOutputClient() depuis NVS"]

    SER["serialClient.begin()"]
    USB["usbSerialClient.begin()"]
    BT_SPP["btSerialClient.begin()"]
    BT_BLE["btBleClient.begin()"]
    SOCK["esp3dSocketClient.begin()<br/>ou reporté aux services réseau sur WiFi STA"]
    WSC["esp3dWebsocketClient.begin()<br/>ou reporté aux services réseau sur WiFi STA"]
    CDC["usbCdcDeviceClient.begin()<br/>(tâche propre, USB_CDC_DEVICE_FEATURE)"]

    BEGIN --> READ
    READ -->|serial| SER
    READ -->|usb_serial| USB
    READ -->|bt_serial| BT_SPP
    READ -->|bt_ble| BT_BLE
    READ -->|socket_client| SOCK
    READ -->|websocket_client| WSC
    READ -->|usb_cdc_device| CDC
```

The USB CDC device client (a14) is started here as the CNC link whatever `[ESP935]` says (that setting is for the command-channel role); it runs its own task, so `handle()` does not poll it.

`handle()` in `ESP3DXStream` polls all active transport clients once per tick (except `esp3dSocketClient`, which is driven entirely by its own RX task to avoid interleaved writes on the TCP wire).

See [`connection_management.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) for transport lifecycle details.

---

## 13. ACK, Timeout, and Error Handling

Firmware responses are classified by `esp3dGcodeHandler.getType()` in `_parseResponse()`:

| Response class | Action in host |
|----------------|----------------|
| `ack` (`ok`) | `gcodeHostFlowOnAck()` — release one credit; exit `wait_for_ack` when credits are free; end `single_command` when `pending_ok == 0`. Only a command already sent (`wait_for_ack`) can be ended by an ack (a14): an unexpected `ok` (for example the reply to the transport's `$I`) used to end the next single command before it was sent, which was then lost |
| `status` (`<...>`, typed `response`) | Refresh timeout; handler updates planner/RX cache from `\|Bf:\|` |
| `error` (`error:N`) | `gcodeHostFlowOnNack()` — release one credit; set current stream **and** main stream to `error` (`command_rejected`); no automatic resend |
| Other | Ignored by gcode host (logged as "useless response") |

An `error:` with no credits pending (out-of-query) is shown on the status bar only and does not affect stream state.

---

### Realtime Classification of Client Input (a14)

Text received from a client (serial console, telnet, WebUI…) carries no command type; the host classifies it once, and the type is then carried by `stream->realtime`, never re-derived. A single byte is realtime when it is a known realtime command **or any byte in 0x80–0xFF**: the grbl 1.1 protocol (also grblHAL and FluidNC) reserves the extended-ASCII range for realtime commands and the controller throws away the unknown ones. Sent with a `\n`, the controller would strip the byte and answer the empty line with an `ok` the host takes for its own pending command (desync, S20; seen with a parasitic `0xFE` on the USB serial console at boot). Control characters 0x00–0x1F are not reclassified (firmware-specific meaning). A realtime command queued with normal priority (for example the socket client `?` ping) also goes out bare, with no line credit and no ack wait.

---

## 14. Command Escaping Convention

For `single_command` and `multiple_commands` types, commands are separated by an unescaped `;` or `\n`. Characters that must appear literally are escaped before reaching `_add_stream()`:

| To send literally | Write in the command string |
|-------------------|-----------------------------|
| `;` | `\;` |
| `\` | `\\` |
| `\;` (two chars) | `\\\;` |

Any other `\x` sequence is kept verbatim (backslash preserved). Escapes are resolved once in `_add_stream()` before the string is stored in `dataStream`. File paths (`fs_stream`, `sd_stream`) are never escaped or split.

---

## 15. Key Tuneable Constants

All constants are overridable per-board in `bsp/tasks_def.h`:

| Constant | Default | Effect |
|----------|---------|--------|
| `ESP3D_GCODE_HOST_TASK_TICK_MS` | 10 ms | Delay between `handle()` calls. **Do not lower below the FreeRTOS tick period** (`CONFIG_FREERTOS_HZ=100` → 10 ms minimum; lower values round to `vTaskDelay(0)`, turning the priority-14 host task into a busy loop that starves LVGL on Core 1) |
| `ESP3D_GCODE_HOST_MAX_STATE_STEPS_PER_HANDLE` | 4 | State machine steps per tick. **Preferred throughput lever** — 4 ≈ 100 lines/s; 8 ≈ 200 lines/s at no extra wakeup cost |
| `ESP3D_COMMAND_TIMEOUT` | 10 000 ms | No-response timeout → stream `error` + `communication_lost`. grblHAL only: the homing timeout setting (`esp3d_homing_timeout`, seconds, default 120, read through `esp3dGcodeHandler.getHomingTimeoutMs()`) instead while `firmware_status` is `HOME` (grblHAL is silent during a homing cycle and answers `$H` only at the end), see `ack_timeout_ms()` → `linkSilenceTimeoutMs()` (public, also used by the serial / USB serial / USB CDC inactivity timeout) |
| `ESP3D_WAIT_ACK_KEEPALIVE_MS` | 2 000 ms | Silence before sending keepalive `?` (both in `wait_for_ack` and flow-gate-closed) |
| `ESP3D_MAX_STREAM_SIZE` | 50 | Maximum entries per queue (`_scripts` and `_streams` independently) |
| `STREAM_CHUNK_SIZE` | Board-specific | File read buffer size — PSRAM (`heap_caps_malloc(MALLOC_CAP_SPIRAM)`) when `ESP3D_PSRAM_FEATURE` is set, otherwise DRAM |

---

## 16. Error Codes (`ESP3DGcodeHostError`)

| Code | Name | Cause |
|------|------|-------|
| 0 | `no_error` | — |
| 1 | `time_out` | No firmware response within `ESP3D_COMMAND_TIMEOUT` |
| 2 | `data_send` | Transport send failure |
| 4 | `ack_number` | ACK sequence mismatch |
| 5 | `memory_allocation` | `malloc` returned `nullptr` |
| 10 | `unknow` | Unclassified error |
| 11 | `file_not_found` | File does not exist in filesystem |
| 12 | `file_system` | Filesystem access or stat error |
| 13 | `empty_file` | File size reported as 0 |
| 14 | `access_denied` | File open denied |
| 15 | `cursor_out_of_range` | `fseek` to cursor position failed |
| 16 | `list_full` | Queue at `ESP3D_MAX_STREAM_SIZE` capacity |
| 17 | `aborted` | Stream aborted by user request |
| 18 | `command_too_long` | Line exceeds 255 bytes |
| 19 | `no_connection` | No output client configured at send time |
| 20 | `command_rejected` | Firmware returned `error:N` (negative ack of one line) |

---

## 17. Component Interaction Summary

```mermaid
graph TB
    subgraph gcode_host_module["gcode_host Module"]
        XS["ESP3DXStream<br/>streamTask · Core 0"]
        GHS["ESP3DGCodeHostService<br/>gcode_host_task · Core 0"]
        FLOW["gcodeHostFlow*<br/>CNC / None / 3D stub"]
    end

    CMD["ESP3DCommands"]
    FS["ESP3DGlobalFileSystem"]
    VAL["ESP3DValues<br/>job_status · job_progress<br/>job_duration · status_bar_label"]
    TRANS["Translation Service"]
    NOTIF["Notifications Service"]
    GH["ESP3DGCodeHandlerService<br/>per firmware target"]
    TC["Active Transport Client<br/>serial / USB / BT / socket"]

    XS  -->|"begin + handle"| GHS
    XS  -->|begin| TC
    GHS <-->|"gcodeHostFlow*()"| FLOW
    GHS -->|"open / read / close"| FS
    GHS -->|"set_value"| VAL
    GHS -->|translate| TRANS
    GHS -->|"sendMSG"| NOTIF
    GHS <-->|"handle + classify RX"| GH
    GHS -->|dispatch| CMD
    CMD -->|"process to client"| TC
    TC  -->|RX messages| GHS
```

---

## 18. Notes de compilation

- **PSRAM :** lorsque `ESP3D_PSRAM_FEATURE` est défini, le tampon de lecture de fichier est alloué depuis la PSRAM via `heap_caps_malloc(MALLOC_CAP_SPIRAM)`. Sans PSRAM, un tableau DRAM fixe de `STREAM_CHUNK_SIZE` octets est utilisé.
- **Sélection du flux CMake :** `cmake/features.cmake` ajoute le chemin d'inclusion correct (`-I main/target/<family>/modules/gcode_host`) afin qu'exactement un `esp3d_gcode_host_flow.cpp` soit compilé par famille de cibles. Voir [`gcode_host_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) pour le mappage CMake complet.
- **Emplacements de notification FreeRTOS :** `CONFIG_FREERTOS_TASK_NOTIFICATION_ARRAY_ENTRIES` doit être **≥ 4** (wake=0, pause=1, resume=2, abort=3). Un `static_assert` à l'intérieur de `_handle_notifications()` l'impose à la compilation.
- **Contraintes de mémoire :** voir [`esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) pour les recommandations sur la fragmentation du tas, utiles pour les allocations du nœud de flux et des messages.
- **Journalisation :** l'instrumentation du flux utilise `esp3d_log` (verbose standard, toujours présent dans les builds). Voir [`esp3d_log_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md) pour les niveaux de journal et la configuration du backend.
