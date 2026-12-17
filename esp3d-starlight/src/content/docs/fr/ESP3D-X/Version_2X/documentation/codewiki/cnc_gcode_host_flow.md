---
title: "CNC GCode Host Flow — module de contrôle de flux"
---

# CNC GCode Host Flow — module de contrôle de flux

Le module `cnc_gcode_host_flow` est la **porte de contrôle de flux spécifique CNC** pour le streaming GCode dans le firmware du boîtier de commande Pibot. Il applique quatre garde-fous concurrents avant que toute ligne GCode de priorité normale puisse être transmise au contrôleur CNC, suit les lignes en vol dans un tampon circulaire de taille fixe et expose la comptabilisation des crédits via une interface thread-safe.

**À lire d'abord :**

- [`gcode_host.md`](gcode_host.md) — vue d'ensemble du planificateur central ; tableau des couches ; système à double file ; machine à états du flux
- [`gcode_host_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) — pourquoi la couche de flux est séparée du noyau à la compilation ; sélection CMake ; voie future de l'imprimante 3D ; règles de performance
- [`gcode_host_streaming_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) — détail de la machine à états de l'hôte ; sémantique de pause/abandon ; ACK/timeout/keepalive ; prévention du livelock par cession de la porte

---

## Ce que fait ce module

`main/target/cnc/modules/gcode_host/esp3d_gcode_host_flow.cpp` implémente l'interface de contrôle de flux requise par le noyau [gcode_host](gcode_host.md) pour toutes les familles de firmware CNC (FluidNC, grblHAL, GRBL). Il :

- Suit le nombre de lignes envoyées mais pas encore acquittées (crédit `ok`) dans `s_pending_ok`.
- Suit le total d'octets sur le fil de toutes les lignes en vol dans un anneau de taille fixe (`s_inflight_bytes`), indépendamment de la fraîcheur de `|Bf:|`.
- Soumet chaque ligne GCode sortante à quatre conditions via `gcodeHostFlowCanSendLine()`.
- Met à jour la comptabilisation à l'envoi (`gcodeHostFlowOnLineSent`), à l'acquittement positif (`gcodeHostFlowOnAck`) et à l'acquittement négatif (`gcodeHostFlowOnNack`).
- Fournit une voie de réinitialisation sûre en multi-tâches (`gcodeHostFlowReset`) pour la purge et l'arrêt d'urgence.

Le trafic urgent / temps réel (`ESP3DMessagePriority::high`) **n'appelle jamais** ce module — il passe directement par `_forwardUrgent()`. Voir [`esp3d_message_priority_system.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_message_priority_system.md).

---

## Placement dans l'architecture

```mermaid
graph TD
    subgraph "Sélection à la compilation - CMake"
        CNC["<b>target/cnc/modules/gcode_host/</b><br/>esp3d_gcode_host_flow.cpp<br/>← ce module"]
        NONE["target/none/modules/gcode_host/<br/>esp3d_gcode_host_flow.cpp<br/>(stubs permissifs)"]
        FUTURE["target/3dprinter/modules/gcode_host/<br/>esp3d_gcode_host_flow.cpp<br/>(stub - Marlin futur ⬜)"]
    end

    subgraph "Cœur GCode Host (partagé)"
        HOST["ESP3DGCodeHostService<br/>main/modules/gcode_host/<br/>esp3d_gcode_host_service.cpp"]
    end

    subgraph "Gestionnaires de firmware CNC"
        GRBLHAL["cnc_grblhal<br/>esp3d_gcode_handler_service"]
        FLUIDNC["cnc_fluidnc<br/>esp3d_gcode_handler_service"]
        GRBL["cnc_grbl<br/>esp3d_gcode_handler_service"]
    end

    HOST -- "gcodeHostFlowCanSendLine()" --> CNC
    HOST -- "gcodeHostFlowOnLineSent()" --> CNC
    HOST -- "gcodeHostFlowOnAck()" --> CNC
    HOST -- "gcodeHostFlowOnNack()" --> CNC
    HOST -- "gcodeHostFlowReset()" --> CNC
    HOST -- "gcodeHostFlowAtInFlightCap()" --> CNC
    CNC -- "esp3dGcodeHandler.getStreamMaxInFlight()\ngetStreamPlannerBlocksFree()\ngetStreamRxBufferSize()\ngetStreamRxBytesFree()\nhasAck()" --> FLUIDNC
    CNC -. "même interface" .-> GRBLHAL
    CNC -. "même interface" .-> GRBL
```

CMake lie **exactement une** implémentation du flux par build (`cmake/features.cmake`) :

```text
TARGET_FW_GRBL / GRBLHAL / FLUIDNC  →  target/cnc/modules/gcode_host/
TARGET_FW_MARLIN / REPETIER / …     →  target/3dprinter/modules/gcode_host/   (stub)
TARGET_FW_NONE                      →  target/none/modules/gcode_host/         (stubs)
```

Il n'y a pas de polymorphisme à l'exécution. Chemin d'inclusion : `-I main/target/<family>/modules/gcode_host`.

---

## État interne

Tout l'état est statique et protégé par un unique mutex feuille :

| Variable | Type | Description |
|---|---|---|
| `s_pending_ok` | `uint8_t` | Lignes envoyées pour lesquelles `hasAck()` est vrai, moins les `ok`/`error:` reçus. Plafonné à 255. |
| `s_inflight_len[kInFlightRingSize]` | `uint16_t[8]` | Tampon circulaire de taille fixe : longueur en octets sur le fil de chaque ligne en vol. |
| `s_inflight_head` | `uint8_t` | Index de l'entrée la plus ancienne de l'anneau. |
| `s_inflight_count` | `uint8_t` | Nombre d'entrées valides dans l'anneau. |
| `s_inflight_bytes` | `uint16_t` | Somme cumulée des octets sur le fil pour toutes les lignes en vol. |
| `s_last_block_log_ms` | `uint32_t` | Horodatage pour limiter la sortie de journal `Flow block`. |
| `s_flow_mutex` | `pthread_mutex_t` | Mutex feuille — aucun autre verrou du projet n'est acquis tant qu'il est détenu. |

**Constantes clés :**

| Constante | Valeur | Rôle |
|---|---|---|
| `kPlannerBlocksThreshold` | `5` | Planificateur considéré comme plein à ce nombre de blocs libres ou en dessous. Même valeur que dans `jog_screen.cpp`. |
| `kFlowBlockLogIntervalMs` | `500 ms` | Intervalle minimal entre les messages de journal `Flow block` répétés (empêche le débordement de l'UART sur des tentatives de 10 ms). |
| `kInFlightRingSize` | `8` | Capacité de l'anneau. Doit strictement dépasser le `getStreamMaxInFlight()` de n'importe quel firmware (actuellement 4). |

---

## Les quatre portes de flux

`gcodeHostFlowCanSendLine()` vérifie quatre conditions dans l'ordre. Toutes doivent passer :

```mermaid
flowchart TD
    A([gcodeHostFlowCanSendLine\nline_len]) --> B{pending_ok ≥\nmax_in_flight?}
    B -- Oui --> BLOCK1["Bloc : 'limite en vol'\nlog_flow_block() limité"]
    B -- Non --> C{planner_blocks_free ≤\nkPlannerBlocksThreshold?}
    C -- Oui --> BLOCK2["Bloc : 'planner plein'\nlog_flow_block() limité"]
    C -- Non --> D{"inflight_bytes + wire_len\n> rx_buffer_size?\n(seulement si rx_capacity > 0)"}
    D -- Oui --> BLOCK3["Bloc : 'fenêtre rx'\nlog_flow_block() limité"]
    D -- Non --> E{"wire_len > rx_bytes_free?\n(seulement si rx_free > 0)"}
    E -- Oui --> BLOCK4["Bloc : 'octets rx'\nlog_flow_block() limité"]
    E -- Non --> OK(["return true\n- envoi autorisé"])

    BLOCK1 --> RET(["return false"])
    BLOCK2 --> RET
    BLOCK3 --> RET
    BLOCK4 --> RET
```

**Sources des portes :**

| Porte | Source | Valeurs du firmware |
|---|---|---|
| **Crédit `ok`** | `s_pending_ok` vs `esp3dGcodeHandler.getStreamMaxInFlight()` | FluidNC / grblHAL : 4 |
| **Blocs du planificateur** | `esp3dGcodeHandler.getStreamPlannerBlocksFree()` — cache entier mis à jour depuis `\|Bf:blocks\|` dans `processStatus()` | porte inactive jusqu'au premier rapport |
| **Fenêtre RX (limite stricte)** | `s_inflight_bytes + wire_len` vs `getStreamRxBufferSize()` | grblHAL : 1024 B, FluidNC : 256 B. Ne dépend pas de la fraîcheur de `\|Bf:\|`. |
| **Instantané des octets RX** | `wire_len` vs `getStreamRxBytesFree()` — depuis le dernier champ `\|Bf:bytes\|` | porte inactive jusqu'au premier rapport d'état |

Lorsqu'elle est bloquée, `gcodeHostFlowCanSendLine()` retourne `false` et l'hôte sauve la ligne en attente par flux (`_flow_pending_line` / `_flow_pending_cursor`) puis cède la main à `ready_to_read_cursor` — ainsi les scripts en file (par ex. le poller GRBL `?` qui rafraîchit `|Bf:|`) peuvent s'exécuter et rouvrir la porte. Voir [`gcode_host_streaming_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) §"Flow-gate yield".

---

## API publique

Toutes les fonctions sont déclarées dans `esp3d_gcode_host_flow.h` (chemin d'inclusion fourni par CMake). Elles sont appelées depuis la tâche de l'hôte GCode, à l'exception de `gcodeHostFlowReset()`, qui est aussi appelée depuis des voies de purge/urgence sur des tâches quelconques.

### `gcodeHostFlowReset()`

Remet `s_pending_ok` à zéro de façon atomique, vide l'anneau des lignes en vol et réinitialise `s_inflight_bytes`. Sûr depuis n'importe quelle tâche. Empêche les conditions de course « crédit fantôme / dépassement de la fenêtre RX » entre la tâche de l'hôte et les voies de purge/urgence.

**Appelée depuis :** démarrage du flux, abandon, `_clearAllStreams`, voie d'erreur de timeout.

---

### `gcodeHostFlowPendingOk()`

Retourne `s_pending_ok` sous verrou. L'hôte s'en sert pour décider s'il doit entrer dans `wait_for_ack`.

---

### `gcodeHostFlowAtInFlightCap()`

Retourne `true` lorsque `s_pending_ok >= getStreamMaxInFlight()`. Appelée par l'hôte après un envoi réussi pour décider s'il entre dans `wait_for_ack` (saturé) ou s'il enchaîne directement avec la ligne suivante.

---

### `gcodeHostFlowOnLineSent(cmd)`

Appelée immédiatement après qu'une ligne est transmise au transport. Si `hasAck(cmd)` vaut `true` (ce n'est pas une commande temps réel), incrémente `s_pending_ok` et pousse la longueur en octets sur le fil (`strlen(cmd)`, qui inclut déjà le `'\n'` ajouté par l'hôte) dans l'anneau des lignes en vol.

Les commandes temps réel (`?`, `!`, `~`, `0x18`, …) retournent `false` depuis `hasAck()` et ne consomment pas de crédit.

---

### `gcodeHostFlowOnAck()`

Appelée lorsqu'un `ok` est reçu. Décrémente `s_pending_ok` (plancher à 0), dépile l'entrée la plus ancienne de l'anneau et réduit `s_inflight_bytes`.

---

### `gcodeHostFlowOnNack()`

Appelée lorsqu'un `error:N` est reçu. Même comptabilisation de crédit que `gcodeHostFlowOnAck()` — `error:N` est l'**acquittement négatif d'exactement une ligne** et libère un crédit. L'abandon du flux (arrêter le travail, injecter le script d'arrêt) relève de la responsabilité de l'hôte.

---

### `gcodeHostFlowOnError()` *(liaison interne)*

Appelle `gcodeHostFlowReset()`. Invoquée par l'hôte en cas de timeout ou de détection d'une perte de liaison.

---

## Modèle de sûreté des threads

```mermaid
graph LR
    HT["Tâche hôte GCode\n(Cœur 0)"]
    PT["Chemin de purge / urgence\n(toute tâche)"]
    MU["s_flow_mutex\n(mutex feuille pthread)"]

    HT -- "CanSendLine\nOnLineSent\nOnAck · OnNack\nAtInFlightCap\nPendingOk" --> MU
    PT -- "Reset" --> MU
```

`s_flow_mutex` est un **mutex feuille** : aucun autre verrou du projet n'est détenu lorsqu'il est acquis. Le seul travail effectué sous le verrou est du calcul entier, une lecture de `millis()` et des appels de journal — aucune allocation, aucune E/S, aucune API FreeRTOS.

Le mutex empêche la condition de course de la §2.15 : un `gcodeHostFlowReset()` provenant d'une voie de purge en plein acquittement sur la tâche de l'hôte décrémenterait sinon un compteur déjà à zéro ou laisserait `s_inflight_bytes` incohérent avec `s_pending_ok`.

---

## Flux de données — cycle de vie d'une ligne

```mermaid
sequenceDiagram
    participant HOST as Tâche hôte GCode
    participant FLOW as cnc_gcode_host_flow
    participant HANDLER as esp3dGcodeHandler
    participant CNC as Contrôleur CNC

    HOST->>FLOW: gcodeHostFlowCanSendLine(len)
    FLOW->>HANDLER: getStreamMaxInFlight()
    FLOW->>HANDLER: getStreamPlannerBlocksFree()
    FLOW->>HANDLER: getStreamRxBufferSize()
    FLOW->>HANDLER: getStreamRxBytesFree()
    FLOW-->>HOST: true / false

    alt Porte ouverte - envoi autorisé
        HOST->>CNC: transmettre cmd\n (via le transport)
        HOST->>FLOW: gcodeHostFlowOnLineSent(cmd)
        FLOW->>HANDLER: hasAck(cmd)
        alt hasAck == true (ligne normale)
            FLOW->>FLOW: s_pending_ok++\ninflight_push(strlen(cmd))
        end
        HOST->>FLOW: gcodeHostFlowAtInFlightCap()
        FLOW-->>HOST: entrer dans wait_for_ack ?

        CNC-->>HOST: "ok" ou "error:N"
        alt ok
            HOST->>FLOW: gcodeHostFlowOnAck()
            FLOW->>FLOW: s_pending_ok--\ninflight_pop()
        else error:N
            HOST->>FLOW: gcodeHostFlowOnNack()
            FLOW->>FLOW: s_pending_ok--\ninflight_pop()
            note over HOST: l'hôte place le flux en état d'erreur
        end
    else Porte fermée - yield
        HOST->>HOST: sauvegarder dans _flow_pending_line\nyield → ready_to_read_cursor
    end
```

---

## Internes du tampon circulaire des lignes en vol

L'anneau enregistre la longueur en octets sur le fil de chaque ligne non acquittée, afin que la porte de fenêtre RX stricte ne dépende pas de rapports `|Bf:|` périmés.

```
Slots:  [ 0 ][ 1 ][ 2 ][ 3 ][ 4 ][ 5 ][ 6 ][ 7 ]
               ^head               ^(head+count-1) % 8
               (oldest)            (newest)
```

- **`inflight_push(wire_len)`** — ajoute à la position `(head + count) % kInFlightRingSize`. Le dépassement du ring (ne devrait jamais se produire — le ring est plus grand que `max_in_flight`) est journalisé avec `esp3d_log_e` et le slot est ignoré plutôt que de corrompre silencieusement `s_inflight_bytes`.
- **`inflight_pop()`** — retire depuis `head`, fait avancer `head`, soustrait la longueur libérée de `s_inflight_bytes`. Aucune action silencieuse si le ring est vide.
- Les deux helpers sont `static` (internes au fichier) et doivent être appelés sous `s_flow_mutex`.

---

## Interaction de la gate avec la machine à états de l'hôte

Le module de flux ne pilote pas la machine à états ; c'est une gate pure, appelée en deux points fixes de `send_gcode_command` (chemin TX) et `_parseResponse` (chemin RX).

```mermaid
stateDiagram-v2
    ready_to_read_cursor --> read_cursor
    read_cursor --> send_gcode_command : Ligne G-code lue

    send_gcode_command --> wait_for_ack : AtInFlightCap() == true\nou single_command attend toujours
    send_gcode_command --> ready_to_read_cursor : porte ouverte, crédits disponibles

    state send_gcode_command {
        [*] --> check_gate : CanSendLine(len)
        check_gate --> transmit : porte ouverte
        check_gate --> yield_pending : porte fermée
        transmit --> on_sent : OnLineSent(cmd)
        yield_pending --> [*] : enregistrer _flow_pending_line\nretour vers ready_to_read_cursor
    }

    wait_for_ack --> ready_to_read_cursor : OnAck() / OnNack()
    wait_for_ack --> error : délai dépassé → OnError() → Reset()
```

La branche `yield_pending` est le mécanisme de prévention du livelock. Sans elle, l'état `send_gcode_command` non interruptible bloquerait indéfiniment lorsque le planner est plein — le script de polling du statut `?` qui rafraîchirait `|Bf:|` ne peut jamais s'exécuter tant que la machine à états y est bloquée.

---

## Relation avec le stub de la cible `none`

`main/target/none/modules/gcode_host/esp3d_gcode_host_flow.cpp` fournit des no-ops vides pour toutes les fonctions publiques. `gcodeHostFlowReset()` a un corps vide. Le `hasAck()` du handler `none` retourne `true` inconditionnellement, de sorte que tous les envois réussissent sans aucun suivi de crédits. Sélectionné pour `TARGET_FW_NONE` (configurations de build headless / CI).

---

## Convention de journalisation

Tous les appels de log utilisent `esp3d_log` (verbose standard, toujours compilé). Les logs restent visibles dans les sessions `idf.py monitor` normales pendant la mise en service.

| Balise de log | Fréquence | Contenu |
|---|---|---|
| `Flow sent` | À chaque ligne transmise | `pending`, `bf`, `rx`, `inflight_bytes`, drapeau `ack` |
| `Flow ack` | À chaque `ok` reçu | `pending`, `bf`, `rx`, `inflight_bytes` |
| `Flow nack` | À chaque `error:N` reçu | `pending`, `inflight_bytes` |
| `Flow block` | Limitée — 1 maximum par 500 ms | Chaîne de raison, longueur de la ligne, tous les compteurs |
| `Flow reset` | Au reset lorsque `pending_ok > 0` | Valeur précédente de `pending_ok` |
| `Flow error` | Sur `gcodeHostFlowOnError()` | Chaîne fixe |

Pour supprimer les logs de flux une fois le streaming validé, renommez `esp3d_log(` → `esp3d_log_d(` uniquement dans `esp3d_gcode_host_flow.cpp`. Voir [`esp3d_log_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md).

---

## Contraintes de performance

- **Aucune allocation sur le tas** par ligne. Tout l'état est statique (tableau ring + entiers simples).
- **Aucun parsing de chaîne** dans `gcodeHostFlowCanSendLine()`. Le handler maintient des caches entiers (`_stream_planner_blocks`, `_stream_rx_bytes`) mis à jour par `processStatus()`.
- Coût de la gate par ligne : un `pthread_mutex_lock` + quatre comparaisons d'entiers + un `pthread_mutex_unlock`. Négligeable par rapport au tick hôte de 10 ms et à la latence d'E/S du transport.
- `kInFlightRingSize` (8) doit rester strictement supérieur au `getStreamMaxInFlight()` du firmware (actuellement 4). Si `max_in_flight` est augmenté, augmentez la taille du ring en conséquence.
- Les méthodes virtuelles, `std::function` et l'allocation par ligne sur le tas sont interdites dans ce module — voir `gcode_host_architecture.md` §"Performance rules".

---

## Voir aussi

| Document | Relation |
|---|---|
| [`gcode_host.md`](gcode_host.md) | Module gcode_host complet : scheduler, système de files, structures de données de streaming, machine à états |
| [`gcode_host_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | Table des couches, sélection CMake, futur imprimante 3D, règles de performance |
| [`gcode_host_streaming_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) | Détails de la machine à états, ACK/timeout/keepalive, correction du livelock gate-yield, retour du curseur à la reprise |
| [`cnc_fluidnc.md`](cnc_fluidnc.md) | Handler FluidNC — `processStatus()`, `hasAck()`, `getStreamMaxInFlight()`, cache de buffer |
| [`cnc_grblhal.md`](cnc_grblhal.md) | Handler grblHAL — même interface, taille de buffer RX différente (1024 o) |
| [`cnc_grbl.md`](cnc_grbl.md) | Handler GRBL |
| [`esp3d_message_priority_system.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_message_priority_system.md) | Bypass urgent (`_forwardUrgent`) — pourquoi le trafic à haute priorité n'appelle jamais les fonctions de flux |
| [`connection_management.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | Cycle de vie du transport ; comment `gcodeHostFlowReset()` s'intègre dans la récupération après perte de connexion |
