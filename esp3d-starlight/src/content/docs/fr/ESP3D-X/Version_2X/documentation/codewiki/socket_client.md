---
title: "Module Socket Client"
---

# Module Socket Client

## Aperçu

Le module Socket Client (`main/modules/socket_client/`) implémente le **transport TCP WiFi** pour la liaison avec le contrôleur CNC du boîtier de commande. Il s'agit de l'un des quatre transports de communication CNC indépendants — avec [Série](serial_client.md), [BT Serial](bluetooth_serial.md) et [BT BLE](bluetooth_ble.md) — et il est utilisé exclusivement lorsque `SOCKET_CLIENT_SERVICE` est activé à la compilation.

Lorsqu'il est actif, le module établit une connexion TCP brute persistante (de style Telnet) vers un contrôleur CNC exécutant FluidNC, grbl ou grblHAL. Il gère tous les événements du cycle de vie de la connexion — WiFi non prêt, hôte injoignable, connexions à moitié ouvertes, reconnexion gracieuse — au sein d'une seule tâche FreeRTOS auto-réparatrice, sans que la couche réseau ait besoin de la relancer à chaque reconnexion.

> **Exclusivité de compilation :** `SOCKET_CLIENT_SERVICE` et les services `SOCKET_SERVER_SERVICE` / WebUI / SSDP / WS sont mutuellement exclusifs. Consultez `cmake/sanity_check.cmake` et [`feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) avant de modifier la politique de transport.

---

## Architecture

### Position du module dans le système

```mermaid
graph TD
    subgraph Network_Layer["Couche réseau"]
        NET[ESP3DNetwork]
        WIFI[ESP3DWifiClient]
        NETSVC[ESP3DNetworkServices]
    end

    subgraph Socket_Client_Module["Module Socket Client (ce module)"]
        SC[ESP3DSocketClient]
        RX_TASK[esp3d_socket_client_rx_task]
        SM[Machine à états de connexion]
    end

    subgraph Core_Infrastructure["Infrastructure de base"]
        CMD[esp3dCommands]
        VALUES[ESP3DValues]
        SETTINGS[ESP3DSettings / NVS]
        CLIENT_BASE[ESP3DClient base]
    end

    subgraph CNC_Integration["Intégration CNC"]
        GCODE_HANDLER[ESP3DGCodeHandlerService]
        GCODE_HOST[ESP3DGCodeHostService]
    end

    subgraph Hardware["Matériel / OS"]
        LWIP[lwIP BSD Sockets]
        FREERTOS[FreeRTOS]
        CNC[Contrôleur CNC\nFluidNC / grbl / grblHAL]
    end

    NETSVC -->|begin après un différé de 650 ms| SC
    NET -->|vérification du mode| SC
    WIFI -->|getLocalIp| SC
    SETTINGS -->|hôte, port, activé| SC
    SC -->|hérite de| CLIENT_BASE
    SC -->|crée| RX_TASK
    RX_TASK -->|pilote| SM
    SM -->|connectToServer| LWIP
    LWIP <-->|E/S TCP| CNC
    SM -->|pushMsgToRxQueue| CMD
    CMD -->|traite| GCODE_HANDLER
    GCODE_HANDLER -->|sendGcode| GCODE_HOST
    GCODE_HOST -->|traite| SC
    SC -->|set_value server_status| VALUES
    VALUES -->|mise à jour de l'UI| UI["UI / Écrans"]
```

### Relations entre les composants

```mermaid
classDiagram
    class ESP3DClient {
        +addRxData(msg)
        +addTxData(msg)
        +popRx() ESP3DMessage*
        +popTx() ESP3DMessage*
        +clearRxQueue()
        +clearTxQueue()
        +enqueueTxByPriority(msg)
        +getRxMsgsCount() size_t
        +getTxMsgsCount() size_t
        #_rx_queue deque
        #_tx_queue deque
    }

    class ESP3DSocketClient {
        +begin() bool
        +end() void
        +handle() void
        +process(msg) void
        +flush() void
        +connect() bool
        +disconnect() void
        +stopAutoConnect() void
        +connectToServer() bool
        +readSocket() void
        +sendInitCommand() void
        +isConnected() bool
        +isRunning() bool
        +canSendData() bool
        +started() bool
        +resetTaskHandle() void
        -_state ESP3DSocketClientState
        -_socket int
        -_host char[64]
        -_port uint32_t
        -_started bool
        -_isRunning bool
        -_xHandle TaskHandle_t
        -_tx_mutex pthread_mutex_t
        -_rx_mutex pthread_mutex_t
        -_data char*
        -_buffer char*
        -_bufferPos size_t
        -_rxTimeout uint64_t
        -_lastDataReceived uint64_t
        -_lastPingTime uint64_t
        -_init_command_sent bool
        -_requires_explicit_connect bool
        -_consecutive_reset_count uint8_t
        -sendToSocket(data, len) bool
        -closeSocket() void
        -isEndChar(ch) bool
        -pushMsgToRxQueue(msg, size) bool
    }

    class ESP3DSocketClientState {
        <<enumeration>>
        disconnected
        connecting
        connected
        error
    }

    class ESP3DMessage {
        +data uint8_t*
        +size size_t
        +origin ESP3DClientType
        +target ESP3DClientType
        +authentication_level
        +request_id ESP3DRequest
        +type ESP3DMessageType
        +priority ESP3DMessagePriority
    }

    ESP3DClient <|-- ESP3DSocketClient
    ESP3DSocketClient --> ESP3DSocketClientState
    ESP3DSocketClient --> ESP3DMessage
```

---

## Machine à états de connexion

Le cycle de vie de la connexion TCP est régi par l'énumération `ESP3DSocketClientState`. Les transitions sont pilotées exclusivement par la boucle de la tâche RX.

```mermaid
stateDiagram-v2
    [*] --> disconnected : begin() / tâche créée

    disconnected --> connecting : connectToServer() appelé\n(WiFi STA prêt + IP présente)
    disconnected --> disconnected : WiFi STA non prêt\nou aucune IP encore\n(attente de 5 s avant nouvelle tentative)

    connecting --> connected : poignée de main TCP OK\n(select() en écriture + SO_ERROR == 0)
    connecting --> disconnected : poignée de main TCP échouée\nou délai dépassé (10 s)\nou _isRunning = false

    connected --> disconnected : recv() = 0 (FIN gracieuse)\nou ECONNRESET / ENOTCONN / EPIPE\nou délai d'inactivité (30 s)\nou end() appelé

    disconnected --> [*] : end() / _isRunning = false
    connected --> [*] : end() / _isRunning = false

    note right of connected
        TCP_NODELAY activé
        Commande d'init envoyée ($I\n)
        Ping toutes les 10 s en cas d'inactivité
        Fermeture après 30 s d'inactivité
    end note

    note right of disconnected
        Backoff ECONNRESET : 3 s normalement,
        10 s après 3 réinitialisations consécutives
        connectToServer() évite les appels
        prématurés à getaddrinfo()
    end note
```

---

## Flux de données

### Chemin RX : contrôleur CNC → boîtier de commande

```mermaid
sequenceDiagram
    participant CNC as CNC Controller
    participant lwIP as lwIP / BSD Socket
    participant readSocket as readSocket()
    participant RXQueue as RX Queue
    participant handle as handle()
    participant cmds as esp3dCommands
    participant GH as GCodeHandler
    participant UI as UI / Values

    loop Every ~10 ms (RX task loop)
        readSocket->>lwIP: recv(fd, _data, 1024, 0) non-blocking
        lwIP-->>CNC: (data from TCP stream)
        CNC-->>lwIP: GCode response bytes
        lwIP-->>readSocket: len > 0
        readSocket->>readSocket: Assemble into _buffer\nsplit on \n or \r
        readSocket->>RXQueue: pushMsgToRxQueue(line)
        handle->>RXQueue: popRx()
        RXQueue-->>handle: ESP3DMessage*
        handle->>cmds: process(msg)
        cmds->>GH: interpret response
        GH->>UI: update positions / status
    end
```

### Chemin TX : boîtier de commande → contrôleur CNC

```mermaid
sequenceDiagram
    participant GH as GCodeHandler / UI
    participant process as process(msg)
    participant TXQueue as File TX
    participant handle as handle()
    participant sendToSocket as sendToSocket()
    participant lwIP as lwIP / Socket BSD
    participant CNC as Contrôleur CNC

    GH->>process: nouvel ESP3DMessage (ligne GCode)
    process->>TXQueue: enqueueTxByPriority(msg)\nhaute priorité → début\nnormale → fin
    loop Toutes les ~10 ms (state == connected)
        handle->>TXQueue: popTx()
        TXQueue-->>handle: ESP3DMessage*
        handle->>sendToSocket: sendToSocket(data, len)
        sendToSocket->>lwIP: boucle d'écriture send()\ngère les envois partiels\nEAGAIN jusqu'à 5 s
        lwIP-->>CNC: octets TCP
        handle->>handle: deleteMsg(msg)
    end
```

---

## Boucle de connexion auto-réparatrice

La tâche RX (`esp3d_socket_client_rx_task`) ne se termine jamais tant que `end()` n'est pas appelée. Elle implémente en interne toute la logique de nouvelle tentative et de reconnexion, sans orchestration externe.

```mermaid
flowchart TD
    START([Task start]) --> CHECK_RUNNING{_isRunning?}
    CHECK_RUNNING -- No --> EXIT([vTaskDelete self])
    CHECK_RUNNING -- Yes --> CHECK_CONNECTED{isConnected?}

    CHECK_CONNECTED -- No --> CONNECT[connectToServer]
    CONNECT --> CONNECT_OK{Success?}
    CONNECT_OK -- Yes --> HANDLE
    CONNECT_OK -- No --> WAIT["Wait 5 s\n10 ms slices, checks _isRunning"]
    WAIT --> CHECK_RUNNING

    CHECK_CONNECTED -- Yes --> READ[readSocket\nrecv + line assembly\nping + inactivity check]
    READ --> HANDLE[handle\ndrain RX → cmds\ndrain TX → socket]
    HANDLE --> SLEEP[wait 10 ms]
    SLEEP --> CHECK_RUNNING
```

### Détail de connectToServer()

```mermaid
flowchart TD
    A([connectToServer appelé]) --> B{Mode WiFi STA\net IP locale présente ?}
    B -- Non --> FAIL([return false])
    B -- Oui --> C[closeSocket si ouverte]
    C --> D{IPv4 simple ?\ninet_aton}
    D -- Oui --> E[Ignorer getaddrinfo\npas de tas, pas de DNS]
    D -- Non --> F[getaddrinfo\nrésolution du nom d'hôte\nlibération immédiate du résultat]
    E --> G[socket AF_INET SOCK_STREAM]
    F --> G
    G --> H[fcntl O_NONBLOCK]
    H --> I[connect renvoie EINPROGRESS]
    I --> J["boucle select (tranches de 100 ms)\njusqu'à 10 s, vérifie _isRunning"]
    J --> K{Écriture possible et SO_ERROR == 0 ?}
    K -- Non / délai dépassé --> FAIL2([closeSocket, return false])
    K -- Oui --> L[setsockopt TCP_NODELAY]
    L --> M[state = connected\nréinitialisation des horodatages\nvidage des files TX / RX]
    M --> N[définit server_status = T]
    N --> O[sendInitCommand\najoute la commande d'init à la file TX]
    O --> SUCCESS([return true])
```

---

## Keep-Alive et détection d'inactivité

Le module maintient un watchdog à deux niveaux pour détecter les connexions TCP mortes que la pile lwIP ne peut pas détecter seule (par exemple des coupures d'alimentation silencieuses où aucun FIN/RST TCP n'est envoyé) :

```mermaid
timeline
    title Connection health timeline (normal CNC auto-report every 200 ms)
    section Data flowing normally
        t+0s   : CNC sends status report
                 _lastDataReceived = now
                 _lastPingTime = now
    section Data stops
        t+10s  : No data for SOCKET_PING_INTERVAL_MS
                 send ping character
                 _lastPingTime = now
        t+10s+ : FluidNC responds with status
                 _lastDataReceived = now - connection healthy
    section Ping unanswered
        t+20s  : Still no data
                 send second ping
        t+30s  : SOCKET_INACTIVITY_TIMEOUT_MS reached
                 closeSocket
                 state = disconnected
                 server_status = ?
                 self-healing retry
```

| Constante | Valeur | Rôle |
|---|---|---|
| `SOCKET_PING_INTERVAL_MS` | 10 000 ms | Envoie `?` si aucune donnée n'est reçue pendant cette durée |
| `SOCKET_INACTIVITY_TIMEOUT_MS` | 30 000 ms | Ferme la connexion si aucune donnée n'est toujours reçue après les pings |
| `RX_FLUSH_TIMEOUT_MS` | 1 500 ms | Vide le tampon de ligne incomplète (invites sans `\n`) |
| `SEND_EAGAIN_TIMEOUT_MS` | 5 000 ms | Durée maximale de nouvelle tentative d'un `send()` bloqué (congestion TX WiFi) |
| `RESET_BACKOFF_THRESHOLD` | 3 | Réinitialisations consécutives avant de déclencher un backoff plus long |
| `RESET_BACKOFF_LONG_MS` | 10 000 ms | Backoff étendu pour laisser le serveur Telnet distant fermer la session obsolète |

---

## Cycle de vie : begin() / end()

### Déroulement de begin()

`begin()` est appelé par `ESP3DNetworkServices` après un différé de 650 ms, une fois que WiFi STA a obtenu une IP. Il peut aussi être déclenché directement par la commande `[ESP134] ON`.

```mermaid
flowchart TD
    A([begin appelé]) --> LOCK{Verrou atomique de begin\ndéjà posé ?}
    LOCK -- Oui --> BUSY([return false])
    LOCK -- Non --> END_PREV[end - nettoyage de tout état précédent]
    END_PREV --> CHK_OUTPUT{Client de sortie configuré\n== socket_client ?}
    CHK_OUTPUT -- Non --> NOOP([return true, no-op])
    CHK_OUTPUT -- Oui --> CHK_ENABLED{esp3d_socket_client_on == ON ?}
    CHK_ENABLED -- Non --> SET_Q[définit server_status = ?\nreturn true]
    CHK_ENABLED -- Oui --> CHK_EXPLICIT{_requires_explicit_connect?}
    CHK_EXPLICIT -- Oui --> SET_Q2[définit server_status = ?\nreturn true]
    CHK_EXPLICIT -- Non --> READ_HOST[readString esp3d_socket_client_address]
    READ_HOST --> CHK_HOST{hôte vide ?}
    CHK_HOST -- Oui --> SET_Q3[définit server_status = ?\nreturn true]
    CHK_HOST -- Non --> READ_PORT[readUint32 esp3d_socket_client_port]
    READ_PORT --> CHK_PORT{port == 0?}
    CHK_PORT -- Oui --> SET_Q4[définit server_status = ?\nreturn true]
    CHK_PORT -- Non --> ALLOC_DATA[malloc _data 1025 octets]
    ALLOC_DATA --> ALLOC_BUF[malloc _buffer 1025 octets]
    ALLOC_BUF --> SPAWN[esp3d_task_create_pinned\nesp3d_socket_client_rx\npile de 8192 octets\nCœur 0 / priorité 5]
    SPAWN --> OK{pdPASS?}
    OK -- Oui --> SUCCESS([_isRunning = true, return true])
    OK -- Non --> CLEANUP([free buffers, return false])
```

### Flux de `end()`

`end()` est idempotent et peut être appelé sans risque depuis n'importe quel contexte de tâche, y compris depuis la tâche RX elle-même (chemin d'auto-appel, par exemple lorsque `[ESP134] OFF` arrive via la socket TCP).

```mermaid
flowchart TD
    A([end appelé]) --> SELF{Appelé depuis\nla tâche RX elle-même ?\nauto-appel}

    SELF -- Oui --> SIGNAL[_isRunning = false\n_init_command_sent = false]
    SIGNAL --> SKIP_WAIT[Ignorer l'arrêt et l'attente\nimpossible d'attendre notre propre tâche]
    SKIP_WAIT --> CLEANUP

    SELF -- Non --> SIGNAL2[_isRunning = false]
    SIGNAL2 --> SHUTDOWN{Socket ouverte et\nstate == connected ?}
    SHUTDOWN -- Oui --> SHUT[shutdown SHUT_RDWR\ndébloque le recv bloquant dans la tâche RX]
    SHUTDOWN -- Non --> FLUSH
    SHUT --> FLUSH[flush / clearRxQueue / clearTxQueue]
    FLUSH --> WAIT["Attente jusqu'à 2 s de la sortie de la tâche RX\ntranches de 10 ms, _xHandle devient NULL"]
    WAIT --> EXITED{_xHandle == NULL ?}
    EXITED -- Oui --> CLOSE[closeSocket]
    EXITED -- Non --> FORCE["log_e: suppression forcée\nvTaskDelete(_xHandle)\n_xHandle = NULL\ncloseSocket"]
    CLOSE --> CLEANUP
    FORCE --> CLEANUP

    CLEANUP([libérer _data\nlibérer _buffer\nréinitialiser port / host / state])
```

> **Sécurité des mutex :** Les mutex sont initialisées **une seule fois** dans le constructeur et détruites uniquement dans le destructeur. `begin()` et `end()` ne doivent pas les réinitialiser ni les détruire — la tâche RX peut détenir un mutex pendant qu'`end()` est exécutée depuis un autre contexte, et `pthread_mutex_destroy()` sur un mutex détenu provoque un interblocage (Interrupt WDT sur CPU1).

---

## Routage des messages

Les octets reçus sont assemblés en lignes, encapsulés dans `ESP3DMessage`, puis routés selon que le client de socket est ou non le transport de sortie configuré :

| Condition | Champ `target` | Effet |
|---|---|---|
| Le client de socket EST le client de sortie | `ESP3DClientType::all_clients` | Diffuse la réponse à tous les consommateurs (terminal série, interface web, etc.) — reproduit le comportement du client série |
| Le client socket n'est PAS le client de sortie | `ESP3DClientType::stream` | Acheminé uniquement vers l'hôte GCode, ce qui évite le transfert en double |

- **Niveau d'authentification :** défini sur `admin` — le WiFi LAN est traité comme un réseau de confiance.
- **`request_id.id` :** défini sur le descripteur de fichier du socket afin que le routeur de commandes puisse corréler les réponses.

### Politique d'éviction de la file RX

Lorsque la file RX est pleine, le module évince (traite) les anciens messages pour faire de la place plutôt que de supprimer silencieusement les données entrantes :

```mermaid
flowchart LR
    A[pushMsgToRxQueue] --> B{addRxData success?}
    B -- Yes --> OK([done])
    B -- No - queue full --> C[Compute bytes needed]
    C --> D{getRxMsgsCount > 0\nand freed < needed?}
    D -- Yes --> E[popRx oldest message]
    E --> F[esp3dCommands.process\nevicted message]
    F --> D
    D -- No --> G{addRxData retry}
    G -- Yes --> OK
    G -- No --> FAIL([deleteMsg, log error])
```

---

## Configuration

### Paramètres NVS

| Index de paramètre | Type | Description |
|---|---|---|
| `esp3d_socket_client_on` | `uint8_t` | Drapeau d'activation : `1` = ON, `0` = OFF |
| `esp3d_socket_client_address` | `string` (63 caractères max) | Adresse IP ou nom d'hôte du contrôleur CNC cible |
| `esp3d_socket_client_port` | `uint32_t` | Port TCP cible (généralement 23 pour Telnet / FluidNC) |

Les paramètres sont lus depuis NVS via `ESP3DSettings` à chaque appel de `begin()`. Ils peuvent être modifiés à l'exécution depuis l'écran des paramètres (`settings_list_screen`) ou les commandes `[ESP134]`, et prennent effet lors de l'appel suivant de `connect()`.

### Constantes de compilation (`tasks_def.h`)

| Constante | Valeur typique | Description |
|---|---|---|
| `ESP3D_SOCKET_CLIENT_TASK_SIZE` | 8192 octets | Pile de la tâche RX — plus grande que celle du serveur socket (4096) car `getaddrinfo()`/DNS nécessite ~3–4 KB de profondeur de pile lwIP |
| `ESP3D_SOCKET_TASK_PRIORITY` | 5 | Priorité de tâche FreeRTOS (partagée avec le serveur socket) |
| `ESP3D_SOCKET_TASK_CORE` | 0 (cœur 0) | Épinglée au cœur 0 ; LVGL/UI s'exécute sur le cœur 1 |
| `ESP3D_SOCKET_CLIENT_QUEUE_MAX_BYTES` | 2048 octets | Plafonds en octets des files TX et RX |
| `ESP3D_NETSERVICE_SOCKET_CLIENT_DEFER_MS` | 650 ms | Délai avant l'appel de `begin()` après l'obtention d'une IP par WiFi STA |

### Drapeau de fonctionnalité de compilation

```cmake
# CMakeLists.txt
option(SOCKET_CLIENT_SERVICE "Enable TCP socket client (WiFi CNC)" OFF)
```

Lorsque `ON`, `cmake/sanity_check.cmake` interdit que `SSDP_SERVICE`, `WEBUI_SERVER`, `WS_SERVER_SERVICE` et `WS_CLIENT_SERVICE` soient actifs simultanément. Voir [`feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) pour la matrice de compatibilité complète.

---

## Référence de l'API

### Interface publique (`ESP3DSocketClient`)

| Méthode | Description |
|---|---|
| `begin()` | Lit les paramètres, alloue les tampons, lance la tâche RX. Appelée par `ESP3DNetworkServices` ou `[ESP134] ON`. Retourne `true` en cas de succès ou no-op configuré. Un drapeau atomique empêche toute réentrée concurrente. |
| `end()` | Ferme la connexion, arrête la tâche RX, libère tous les tampons. Idempotent. Sans risque depuis n'importe quel contexte de tâche, y compris la tâche RX elle-même. |
| `handle()` | Vide un message RX → `esp3dCommands` ; vide un message TX → socket. **Conception à appelant unique :** doit être appelée uniquement depuis la boucle de la tâche RX. |
| `process(msg)` | Met en file un message sortant dans la file TX (prise en compte de la priorité). Appelée par le routeur de commandes pour transmettre le GCode au contrôleur CNC. |
| `flush()` | No-op (compatibilité d'API avec `ESP3DClient`). La TX est vidée dans `handle()`. |
| `connect()` | Efface `_requires_explicit_connect` et appelle `begin()`. Déclenchée par `[ESP134] ON`. |
| `disconnect()` | Appelle `end()` et définit `server_status = '?'`. Déclenchée par `[ESP134] OFF`. |
| `stopAutoConnect()` | Arrête toute connexion active et définit `_requires_explicit_connect = true`. Appelée depuis `wifi_scan_screen` lorsque le SSID/le mot de passe change, afin d'éviter une reconnexion automatique au mauvais réseau. |
| `connectToServer()` | Résout l'hôte (chemin IPv4 rapide via `inet_aton`, repli sur `getaddrinfo`), crée une socket non bloquante, attend la poignée de main TCP avec des tranches de select de 100 ms. Interne — appelée depuis la boucle de la tâche RX. |
| `readSocket()` | `recv()` → assemblage des lignes → `pushMsgToRxQueue`. Gère aussi le ping de keep-alive et le délai d'inactivité. Interne. |
| `sendInitCommand()` | Met en file la commande d'init du gestionnaire GCode (p. ex. `$I\n`) une fois par connexion TCP pour déclencher l'identification du firmware. Interne. |
| `isConnected()` | `true` lorsque `_state == ESP3DSocketClientState::connected`. |
| `isRunning()` | `true` tant que la boucle de la tâche RX doit continuer à s'exécuter. |
| `canSendData()` | `true` lorsque la tâche est démarrée, connectée et que le fd de la socket est valide. |
| `started()` | `true` entre un `begin()` réussi et le `end()` suivant. |
| `resetTaskHandle()` | Appelée par la tâche RX juste avant `vTaskDelete(NULL)` pour mettre `_xHandle` à NULL. |

### Singleton global

```cpp
extern ESP3DSocketClient esp3dSocketClient;
```

Défini dans `esp3d_socket_client.cpp`. Référencé par :
- `ESP3DNetworkServices` — appelle `begin()` / `end()` lors des transitions réseau
- gestionnaire de commande `[ESP134]` — pour `connect()` / `disconnect()` / `stopAutoConnect()`
- `wifi_scan_screen` — appelle `stopAutoConnect()` lors d'un changement de SSID/mot de passe
- `settings_list_screen` — lit `host()` / `port()` pour l'affichage

---

## Observable server_status

Le client socket écrit dans `ESP3DValuesIndex::server_status` pour piloter l'indicateur de connexion dans l'interface :

| Valeur | Définie par | Signification |
|---|---|---|
| `"T"` | `connectToServer()` | **Tentative** — lien TCP établi, en attente de l'identification du firmware (réponse à `$I`) |
| `"C"` | gestionnaire GCode | **Connecté** — firmware identifié, pleinement opérationnel |
| `"?"` | `begin()` / `end()` / chemins d'erreur | **Inconnu / déconnecté** — aucune connexion active, ou en attente de configuration |

Voir [`connection_management.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) pour le cycle de vie complet des statuts sur tous les transports.

---

## Modifications a14

- **Réponses propres envoyées immédiatement.** Les messages reçus passent par `processRxMsg()`, et `process()` appelle d'abord `sendOwnAnswer()` : une longue réponse à une commande reçue sur cette liaison (`[ESP400]`, `[ESP0]`, `[ESP740]`…) est écrite d'un seul coup au lieu de déborder la file TX. L'écriture vers le transport est factorisée dans `writeTxMsg()`, partagée avec le vidage TX de `handle()`.
- **Admission en cas de mémoire faible et lignes perdues.** Chaque ligne reçue passe d'abord par `rxAdmit()` (une ligne refusée est délibérément rejetée) ; les échecs d'allocation appellent `esp3d_rx_line_lost()`, et une ligne non envoyée au CNC appelle `esp3d_tx_line_lost()` (son `ok` n'arrivera jamais, S21). Voir [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md), « Lost Lines, Input Overflow and Resets ».
- **Ping temps réel brut.** Le keepalive `?` est envoyé sous forme d'un seul octet sans `\n` : avec un saut de ligne, le contrôleur retire le `?` et répond à la ligne vide restante par un `ok` / `error:1` que l'hôte gcode prend pour la réponse à sa propre commande en attente (S20, désynchronisation du flux).
- Une erreur d'écriture ne définit plus directement `_isRunning = false` : `readSocket()` détecte la connexion interrompue lors du `recv()` suivant.
- Les journaux de débogage affichent une copie imprimable des octets envoyés au CNC (octets non imprimables sous la forme `\xNN`) et leur origine.
- `server_status` / `connection_status` des couches réseau suivent `ESP3DNetwork::radioIsCncLink()` ([network.md](network.md)) ; l'écran de statut de connexion peut basculer vers l'analyse des serveurs lorsque le serveur enregistré n'est pas joint dans les 20 s ([connection_status_screen.md](connection_status_screen.md)).

---

## Intégration avec les autres modules

```mermaid
graph LR
    subgraph Uses["Le module dépend de"]
        NETSVC[ESP3DNetworkServices\ncycle de vie begin / end]
        WIFI[ESP3DWifiClient\nprotection getLocalIp]
        NET[ESP3DNetwork\nprotection getMode]
        SETTINGS[ESP3DSettings\nlectures NVS]
        CMDS[esp3dCommands\nroutage des messages]
        GH[GCodeHandlerService\ncommande d'init]
        VALUES[ESP3DValues\nserver_status]
        HAL[esp3d_hal\nmillis / wait]
    end

    SC[ESP3DSocketClient]

    subgraph Drives["Le module pilote"]
        GCODE_HOST[GCodeHostService\ntâche de streaming]
        UI_SCREENS[Écrans UI\nconnection_status\nsettings_list]
    end

    NETSVC --> SC
    WIFI --> SC
    NET --> SC
    SETTINGS --> SC
    CMDS --> SC
    GH --> SC
    VALUES --> SC
    HAL --> SC

    SC --> GCODE_HOST
    SC --> VALUES
    VALUES --> UI_SCREENS
```

| Module | Interaction |
|---|---|
| [`ESP3DNetworkServices`](Network_and_Web_Services.md) | Appelle `begin()` après l'obtention de l'IP WiFi (report de 650 ms) ; appelle `end()` lors de la fermeture du réseau |
| [`ESP3DWifiClient`](wifi.md) | `getLocalIp()` vérifié dans `connectToServer()` pour éviter un `getaddrinfo()` prématuré avant que lwIP ne soit prêt |
| [`ESP3DNetwork`](network.md) | `getMode()` vérifié pour confirmer que le mode WiFi STA est actif avant de tenter une connexion TCP |
| [`ESP3DSettings`](settings.md) | Lectures NVS de l'adresse de l'hôte, du port et du drapeau d'activation pendant `begin()` |
| [`esp3dCommands`](esp3d_commands.md) | Reçoit les réponses CNC analysées via `process()` ; `getOutputClient()` détermine la portée de diffusion des messages |
| [`GCodeHandlerService`](gcode_host.md) | Fournit `getInitCommand()` pour la poignée de main après connexion ; `resetStartupCommandsSent()` relance la séquence de démarrage lors d'une reconnexion |
| [`GCodeHostService`](gcode_host.md) | Envoie les lignes GCode au client socket via `process()` ; contrôlé en flux par la machine à états du streaming GCode |
| [`ESP3DValues`](values.md) | `set_value(server_status, ...)` pilote l'indicateur de connexion de l'interface |
| [`connection_status_screen`](connection_status_screen.md) | S'abonne à `server_status` pour afficher l'état du transport dans l'interface |
| [`settings_list_screen`](settings_settings_list_screen.md) | Lit l'hôte/le port depuis les paramètres et appelle `stopAutoConnect()` lorsqu'ils sont modifiés |

---

## Considérations mémoire

Ce module suit les règles de mémoire ESP32 du projet (voir [`esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)) :

- **Tampons dynamiques :** Deux appels `malloc()` dans `begin()`, chacun de 1025 octets — `_data` (destination brute du `recv()`) et `_buffer` (accumulateur d'assemblage de lignes). Les deux sont vérifiés en cas d'échec, avec journalisation du tas libre et du plus grand bloc libre.
- **Plafonds en octets des files :** Les files TX et RX sont plafonnées à `ESP3D_SOCKET_CLIENT_QUEUE_MAX_BYTES` (2048 octets) afin de borner la réservation de tas dans le pire des cas.
- **Taille de pile :** 8192 octets, contre 4096 pour le serveur socket. Cet espace supplémentaire est nécessaire car `getaddrinfo()` / la résolution DNS utilise ~3–4 KB de profondeur de pile interne lwIP.
- **Chemin rapide pour les IP brutes :** `inet_aton()` est tenté avant `getaddrinfo()`. Pour les adresses IP directes (la cible Telnet CNC la plus courante), cela évite entièrement toute allocation dans le tas et tout aller-retour DNS.
- **Résultat de `getaddrinfo()` :** Libéré immédiatement après la copie de l'adresse résolue — aucune référence dans le tas ne s'échappe du chemin de connexion.
- **Aucune allocation dans le chemin critique :** `readSocket()` réutilise `_data` et `_buffer` alloués statiquement à chaque itération de recv.

## Concurrence et sécurité des threads

| Ressource | Mécanisme de protection |
|---|---|
| `_tx_queue` | `_tx_mutex` (mutex pthread non récursif, initialisé dans le constructeur, détruit dans le destructeur) |
| `_rx_queue` | `_rx_mutex` (même schéma) |
| fd `_socket` | Invalide à `FREE_SOCKET_HANDLE` **avant** `close()`. `sendToSocket()` revalide le fd à chaque itération de la boucle afin de détecter une fermeture concurrente par `end()` ou par la déconnexion WiFi |
| Réentrée de `begin()` | `std::atomic_flag` — `BeginLockRelease` (RAII) garantit que le drapeau est effacé sur toutes les sorties de fonction |
| `_isRunning` | Écrit par `end()`, lu par la boucle de la tâche RX — booléen sur un bit ; la lecture est atomique sur toutes les cibles ESP32 |
| `_state` | Écrit uniquement par la tâche RX ; lu depuis d'autres tâches uniquement pour l'affichage de l'état (la valeur fait 8 bits et les lectures sont sans danger d'un point de vue observationnel pour l'affichage) |

> **Conception à appelant unique :** `handle()`, `readSocket()` et `sendToSocket()` sont appelés exclusivement depuis la tâche RX. Cela supprime le besoin d'un mutex d'écriture sur le chemin de vidange TX et garantit que les octets GCode de deux messages ne peuvent jamais s'entrelacer sur le fil.

---

## Documentation associée

- [`connection_management.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) — Cycle de vie de l'état de connexion pour tous les transports, valeurs de `server_status`
- [`gcode_host.md`](gcode_host.md) — Architecture du service hôte GCode et séquence de démarrage
- [`serial_client.md`](serial_client.md) — Transport série (schéma ping/inactivité reproduit ici)
- [`socket_server.md`](socket_server.md) — Transport TCP côté serveur, équivalent de ce module (mutuellement exclusif)
- [`websocket_client.md`](websocket_client.md) — Transport WebSocket (alternative au client socket ; également mutuellement exclusif)
- [`network.md`](network.md) — Orchestrateur réseau et gestion du mode radio
- [`wifi.md`](wifi.md) — Cycle de vie WiFi STA/AP
- [`feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) — Compatibilité des fonctionnalités et modèle SKU WiFi/CNC
