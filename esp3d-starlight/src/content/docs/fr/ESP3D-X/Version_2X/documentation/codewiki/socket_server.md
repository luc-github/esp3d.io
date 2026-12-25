---
title: "Module Socket Server"
---

# Module Socket Server

## Introduction

Le module **socket_server** (`main/modules/socket_server/`) met en œuvre un serveur de sockets TCP passif qui accepte les connexions entrantes provenant d'outils externes — typiquement un terminal côté PC, un script hôte ou un client de débogage — et relaie les commandes GCode au firmware CNC tout en transmettant les réponses du firmware à chaque client connecté.

Il est l'**exact opposé** du module [socket_client](socket_client.md) : le client socket se connecte vers un contrôleur CNC distant via WiFi, tandis que le serveur socket *écoute* et permet aux clients distants de se connecter. Un seul de ces deux transports peut être actif dans une compilation du firmware donnée ; voir [Contraintes de compilation](#contraintes-de-build).

Le serveur expose une **interface TCP de type telnet** classique : des lignes en texte brut en entrée, des réponses en texte brut en sortie. Il prend en charge jusqu'à **deux clients simultanés**, des E/S non bloquantes, une authentification facultative par session et une politique de nouvelle tentative EAGAIN bornée, conçue pour les tampons TX WiFi saturés de l'ESP32.

---

## Aperçu de l'architecture

```mermaid
graph TD
    subgraph "Pile WiFi (lwIP)"
        LS[Socklet d'écoute<br/>SOCK_STREAM / O_NONBLOCK]
        C0[Socklet client 0<br/>TCP_NODELAY]
        C1[Socklet client 1<br/>TCP_NODELAY]
    end

    subgraph "esp3d_socket_rx_task  [Tâche FreeRTOS]"
        GC[getClient<br/>boucle accept]
        RS[readSockets<br/>boucle recv]
        HL[handle<br/>vidage des files RX / TX]
    end

    subgraph "ESP3DSocketServer : ESP3DClient"
        RXQ[(File RX)]
        TXQ[(File TX)]
        CI["_clients[2]<br/>ESP3DSocketInfos"]
    end

    subgraph "Plateforme centrale"
        CMD[esp3dCommands<br/>distribution des commandes]
        VAL[esp3dXValues<br/>socket_server_status]
        SET[esp3dXsettings<br/>port / marche-arrêt]
        AUTH[esp3dAuthenthicationService<br/>gestion des sessions]
    end

    LS -->|accept| GC
    GC --> C0
    GC --> C1
    C0 -->|recv| RS
    C1 -->|recv| RS
    RS -->|pushMsgToRxQueue| RXQ
    RXQ -->|popRx| HL
    HL -->|process| CMD
    CMD -->|process| TXQ
    TXQ -->|popTx| HL
    HL -->|sendToSocket| C0
    HL -->|sendToSocket| C1
    GC <--> CI
    RS <--> CI
    HL <--> CI
    CMD --> VAL
    HL --> VAL
    SET -->|begin| ESP3DSocketServer
    AUTH <-->|session| CI
```

---

## Structure du composant

### `ESP3DSocketInfos` (struct)

Défini dans `esp3d_socket_server.h`. Une instance existe **par emplacement client** dans le tableau `_clients[]`.

| Champ | Type | Description |
|---|---|---|
| `socket_id` | `int` | Descripteur de fichier de la socket lwIP ; `FREE_SOCKET_HANDLE` (-1) lorsque l'emplacement est vide |
| `source_addr` | `struct sockaddr_storage` | Adresse IP et port du client capturés lors de l'appel à `accept()` |
| `session_id` | `char[25]` | Jeton de session d'authentification *(présent uniquement lorsque `ESP3D_AUTHENTICATION_FEATURE` est activé)* |

### `ESP3DSocketServer` (class)

Étend [`ESP3DClient`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) qui fournit l'infrastructure de mise en file des messages à double file (RX/TX).

**Capacity constants:**

| Constante | Valeur | Signification |
|---|---|---|
| `ESP3D_MAX_SOCKET_CLIENTS` | `2` | Nombre maximal de clients TCP simultanés |
| `RX_FLUSH_TIME_OUT` | `1500 ms` | Vide partiel forcé de la ligne si aucun saut de ligne n'arrive dans cette fenêtre |
| `SEND_EAGAIN_TIMEOUT_MS` | `5000 ms` | Temps maximal de nouvelle tentative d'un `send()` bloqué avant d'abandonner |

**Membres privés principaux :**

| Membre | Type | Description |
|---|---|---|
| `_listen_socket` | `int` | Socket principal du serveur (non bloquant) ; -1 lorsqu'il est fermé |
| `_clients[2]` | `ESP3DSocketInfos[]` | Tableau des emplacements clients |
| `_data` | `char*` | Tampon de réception brut partagé (`ESP3D_SOCKET_RX_BUFFER_SIZE + 1` octets) |
| `_buffer` | `char**` | Tampons d'assemblage de ligne par client (2 x `ESP3D_SOCKET_RX_BUFFER_SIZE + 1`) |
| `_port` | `uint32_t` | Port TCP lu dans les paramètres NVS lors de `begin()` |
| `_started` | `bool` | Vrai une fois `begin()` réussi et tant que la tâche est active |
| `_isRunning` | `bool` | Contrôle la boucle principale de la tâche RX ; mis à `false` par `end()` |
| `_xHandle` | `TaskHandle_t` | Handle de la tâche FreeRTOS ; `NULL` lorsque la tâche s'est terminée |
| `_tx_mutex` / `_rx_mutex` | `pthread_mutex_t` | Mutex de protection des files (créés dans `begin()`, détruits dans `end()`) |

---

## Lifecycle

```mermaid
stateDiagram-v2
    [*] --> Idle : constructor / end()
    Idle --> Starting : begin()
    Starting --> Disabled : esp3d_socket_on == OFF
    Starting --> Running : task spawned, socket bound
    Starting --> Idle : allocation or bind failure (rollback)
    Running --> Running : getClient / readSockets / handle  [loop every 10 ms]
    Running --> Stopping : end() called
    Stopping --> Idle : mutexes destroyed, buffers freed
    Idle --> Starting : begin() again
```

### `begin()`

1. Lit `esp3d_socket_on` depuis la NVS ; s'il est à **OFF**, retourne `true` immédiatement (`_started` reste à `false`).
2. Fixe la taille maximale de la file RX à **4096 octets**.
3. Crée `_rx_mutex` et `_tx_mutex` (pthreads).
4. Lit `esp3d_socket_port` depuis la NVS dans `_port`.
5. Alloue `_data` (tampon de lecture brut) et `_buffer[0..1]` (tampons d'assemblage de lignes). En cas d'échec d'allocation, l'ensemble de l'allocation est annulé.
6. Crée la tâche `esp3d_socket_rx_task` épinglée sur `ESP3D_SOCKET_TASK_CORE`.
7. Fixe l'état de `esp3dXValues` à `"X"` (à l'écoute, aucun client).

### `end()`

Traite à la fois le chemin d'appel externe normal et un appel émis depuis la propre tâche RX (chemin d'échec au démarrage) :

1. Fixe `_isRunning = false` pour demander à la boucle de tâche de se terminer.
2. Ferme tous les sockets clients (`closeAllClients()`), ce qui débloque immédiatement toute boucle de nouvelle tentative EAGAIN bloquée dans `sendToSocket()`.
3. Vide les files RX et TX.
4. Supprime toutes les sessions d'authentification de `socket_server` (si la fonctionnalité est activée).
5. Attend jusqu'à **1000 ms** que le handle de la tâche RX devienne `NULL` ; sinon, il est détruit de force.
6. Détruit les deux mutex et met leurs pointeurs à `NULL` dans la classe de base.
7. Ferme le socket d'écoute.
8. Libère `_data` et `_buffer`.
9. Fixe l'état à `"."` (arrêtée).

---

## Tâche FreeRTOS

```c
static void esp3d_socket_rx_task(void *pvParameter)
```

Épinglée sur `ESP3D_SOCKET_TASK_CORE`, pile `ESP3D_SOCKET_TASK_SIZE`, priorité `ESP3D_SOCKET_TASK_PRIORITY`.

```mermaid
flowchart TD
    A[début de esp3d_socket_rx_task] --> B[startSocketServer]
    B -->|échec| Z[end + vTaskDelete]
    B -->|succès| C{isRunning?}
    C -->|oui| D[getClient]
    D --> E[readSockets]
    E --> F[handle]
    F --> G[attente 10 ms]
    G --> C
    C -->|non| Z
```

**`startSocketServer()`** performs:
- `socket(AF_INET, SOCK_STREAM, IPPROTO_IP)` — crée le socket TCP
- `fcntl(O_NONBLOCK)` — non bloquant, donc `accept()` ne bloque jamais la boucle
- `bind()` to `INADDR_ANY : _port`
- `listen()` with backlog 1

---

## Flux de connexion client

```mermaid
sequenceDiagram
    participant Remote as Remote TCP Client
    participant Server as ESP3DSocketServer
    participant Auth as AuthService
    participant Values as esp3dXValues

    Remote->>Server: TCP SYN (connect)
    Server->>Server: accept() - new socket fd
    Server->>Server: fcntl(O_NONBLOCK)
    Server->>Server: setsockopt(TCP_NODELAY)
    Server->>Remote: WELCOME_MSG
    Values-->>Server: set socket_server_status = "S"

    Remote->>Server: "cmd pwd=admin123\n"
    Server->>Server: recv() - line assembly buffer
    Server->>Auth: getAuthenticatedLevel("admin123")
    Auth-->>Server: ESP3DAuthenticationLevel::admin
    Server->>Auth: create_session_id + createRecord
    Server->>Server: pushMsgToRxQueue
    Server->>Server: handle -> esp3dCommands.process
    Server->>Remote: response data

    Remote->>Server: TCP FIN
    Server->>Auth: clearSession(session_id)
    Values-->>Server: set socket_server_status = "X" (if last client)
```

### Authentification (facultative)

Lorsque `ESP3D_AUTHENTICATION_FEATURE` est activée :

- **Le premier message** d'un nouveau client **doit** inclure `pwd=<password>` comme paramètre.
- Le mot de passe est évalué par `esp3dAuthenthicationService.getAuthenticatedLevel()`.
- En cas de succès : un identifiant de session de 24 caractères est créé, stocké dans `client->session_id`, et un enregistrement de session est inséré dans le service d'authentification.
- En cas d'échec : `ERROR_MSG` est renvoyé et le message est **ignoré** (le socket reste ouvert pour une nouvelle tentative).
- Les messages suivants utilisent l'enregistrement de session en cache ; aucune vérification répétée du mot de passe.
- Les sessions sont supprimées lors de `closeSocket()` et de `end()`.

Lorsque `ESP3D_AUTHENTICATION_FEATURE` est **désactivée**, chaque message reçoit automatiquement `ESP3DAuthenticationLevel::admin`.

Pour le cycle de vie complet de l'authentification, voir [authentication_lifecycle.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md).

---

## Flux de données

### Chemin RX (de la réception à la distribution des commandes)

```mermaid
flowchart LR
    subgraph "lwIP / WiFi"
        NET[Octets réseau]
    end
    subgraph "readSockets()"
        RECV["recv() vers _data"]
        LA["Assemblage de lignes dans _buffer[s]"]
        FLUSH["Vidage après délai (1500 ms)"]
    end
    subgraph "pushMsgToRxQueue()"
        AUTH_CHECK[Vérification auth / recherche de session]
        BUILD["Construction d'ESP3DMessage<br/>origin=socket_server<br/>target=stream<br/>request_id=socket_fd"]
        ENQUEUE[addRxData - file RX]
        EVICT["Éviction des anciens messages si pleine<br/>(traiter d'abord, puis réessayer)"]
    end
    subgraph "handle()"
        POP[popRx]
        CMD[esp3dCommands.process]
    end

    NET --> RECV
    RECV --> LA
    LA -->|isEndChar ou tampon plein| AUTH_CHECK
    FLUSH --> AUTH_CHECK
    AUTH_CHECK --> BUILD
    BUILD --> ENQUEUE
    ENQUEUE -->|file pleine| EVICT
    EVICT --> ENQUEUE
    ENQUEUE --> POP
    POP --> CMD
```

**Framing de ligne :** Les caractères s'accumulent dans `_buffer[s]` jusqu'à ce que `'\n'` ou `'\r'` soit détecté (`isEndChar()`) ou que le tampon soit plein (`ESP3D_SOCKET_RX_BUFFER_SIZE`). Un délai d'inactivité de 1500 ms déclenche également un vidage, ce qui garantit que les commandes partielles ne sont pas perdues.

### Chemin TX (réponse à envoyer)

```mermaid
flowchart LR
    CMD2[esp3dCommands / GCode host]
    TXQ2[TX Queue]
    ROUTE{request_id.id}
    ALL[broadcast to all clients]
    ONE[unicast to matching socket]
    SEND[sendToSocket]

    CMD2 -->|process msg| TXQ2
    TXQ2 -->|popTx in handle| ROUTE
    ROUTE -->|id == 0| ALL
    ROUTE -->|id == socket_fd| ONE
    ALL --> SEND
    ONE --> SEND
```

**Fonctionnement interne de `sendToSocket()` :**
- Boucle jusqu'à ce que tous les `len` octets soient écrits.
- Sur `EAGAIN`/`EWOULDBLOCK` (tampons TX WiFi pleins) : attend `ESP3D_MINIMAL_WAIT` ms entre chaque nouvelle tentative, dans la limite d'une **échéance de 5000 ms**. Passé ce délai, l'envoi est abandonné et `false` est retourné.
- Avant chaque nouvelle tentative, revalide que le fd du socket appartient toujours à un emplacement client — cela empêche d'écrire dans un descripteur de fichier réutilisé après un `closeAllClients()` concurrent.
- Un `send()` retournant 0 est traité comme une erreur fatale de flux.

---

## Valeurs d'état

Le serveur indique son état via l'observable `ESP3DValuesIndex::socket_server_status` (voir [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md)) :

| Jeton d'état | Signification |
|---|---|
| `"."` | Serveur non démarré (désactivé ou après `end()`) |
| `"X"` | À l'écoute, aucun client connecté |
| `"S"` | Au moins un client connecté |
| `"F"` | Échec d'authentification lors de la dernière tentative de connexion |

[connection_status_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) s'abonne à cette valeur pour afficher l'état du serveur dans l'interface.

---

## Réglages

Les deux réglages sont gérés par `ESP3DSettings` et stockés dans la NVS.

| Index du réglage | Type | Description |
|---|---|---|
| `esp3d_socket_on` | `uint8_t` | `ESP3DState::on` pour activer le serveur ; toute autre valeur saute `begin()` |
| `esp3d_socket_port` | `uint32_t` | Port TCP auquel le serveur se lie (généralement 23 pour un accès de type telnet) |

Ces réglages sont modifiables depuis l'interface via l'écran de la liste des réglages (`onServerPortClick` / `onServerAddressClick`). Voir [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) pour le flux dans l'interface.

## Contraintes de build

Le serveur de sockets est protégé par l'option CMake `SOCKET_SERVER_SERVICE` et est soumis aux règles d'exclusion mutuelle appliquées dans `cmake/sanity_check.cmake`.

```mermaid
graph LR
    SSrv[SOCKET_SERVER_SERVICE] -->|interdit avec| SClt[SOCKET_CLIENT_SERVICE]
    SSrv -->|interdit avec| SSDP[SSDP_SERVICE]
    SSrv -->|interdit avec| WEB[WEBUI_SERVER]
    SSrv -->|interdit avec| WSS[WS_SERVER_SERVICE]
    SSrv -->|interdit avec| WSC[WS_CLIENT_SERVICE]
    BT[BT_SERIAL / BT_BLE] -->|mutuellement exclusif avec| WiFi[WiFi / SOCKET_SERVER_SERVICE]
```

- **`SOCKET_SERVER_SERVICE` + `SOCKET_CLIENT_SERVICE`** — deux transports TCP WiFi concurrents dépassent la DRAM disponible sur cette carte.
- **WiFi + Bluetooth** — restriction matérielle ; pas de PSRAM sur la carte cible.

Pour la compilation par défaut du boîtier de commande PiBot CNC, `SOCKET_SERVER_SERVICE` est **OFF** (WebUI + SSDP sont actifs à la place). Ne l'activez que lorsque vous utilisez le boîtier de commande comme point de terminaison telnet sans interface web.

Consultez `docs/features/feature_resource_matrix.md` pour la matrice de compatibilité complète.

---

## Disposition mémoire

Tous les tampons sont alloués dans le tas dans `begin()` et libérés dans `end()`, avec un retour arrière complet en cas d'échec partiel.

```
_data                 ->  char[ESP3D_SOCKET_RX_BUFFER_SIZE + 1]   (shared raw recv buffer)
_buffer               ->  char*[2]                                  (pointer array, calloc)
  _buffer[0]          ->  char[ESP3D_SOCKET_RX_BUFFER_SIZE + 1]   (line buffer for client 0)
  _buffer[1]          ->  char[ESP3D_SOCKET_RX_BUFFER_SIZE + 1]   (line buffer for client 1)
_rx_mutex             ->  pthread_mutex_t  (stack, initialized in begin())
_tx_mutex             ->  pthread_mutex_t  (stack, initialized in begin())
_clients[0..1]        ->  ESP3DSocketInfos (stack, zeroed in constructor)
```

`calloc` est utilisé spécifiquement pour le tableau de pointeurs `_buffer` afin que la boucle de retour arrière dans `begin()` puisse appeler en toute sécurité `free(_buffer[s])` sur les emplacements non initialisés (ils sont garantis à `NULL`). Pour des conseils sur les contraintes mémoire de l'ESP32, consultez `docs/guides/esp32_memory_constraints.md`.

---

## Modèle de concurrence

```mermaid
graph TD
    subgraph "Core 1 - LVGL task"
        UI[UI callbacks / settings writes]
    end
    subgraph "Core ? - esp3d_socket_rx_task"
        RX_TASK[getClient + readSockets + handle]
    end
    subgraph "Shared resources"
        RXQ_S[(RX queue - _rx_mutex)]
        TXQ_S[(TX queue - _tx_mutex)]
        SESS[Auth session list - _sessions_mutex]
        VALS[esp3dXValues - internal mutex]
    end

    UI -->|read/write settings| NVS[NVS]
    RX_TASK --> RXQ_S
    RX_TASK --> TXQ_S
    RX_TASK --> SESS
    RX_TASK --> VALS
    CMD_CTX[Command dispatch contexts] --> TXQ_S
    CMD_CTX --> SESS
```

- **Les files RX et TX** sont protégées par des mutex pthread dédiés enregistrés auprès de la classe de base via `setRxMutex()` / `setTxMutex()`.
- **La liste des sessions d'authentification** est protégée par le `_sessions_mutex` interne d'`esp3dAuthenthicationService`.
- **`esp3dXValues`** possède son propre mutex interne ; `set_value()` peut être appelé en toute sécurité depuis n'importe quelle tâche.
- `_clients[]`, `_data` et `_buffer` ne sont **accessibles qu'à partir de la tâche RX** ; aucun verrouillage externe n'est nécessaire pour eux.
- `end()` attend la sortie de la tâche RX (jusqu'à 1000 ms) **avant** de détruire les mutex et de libérer les tampons, ce qui évite les use-after-free.

---

## Relations avec les autres modules

| Module | Relation |
|---|---|
| [socket_client.md](socket_client.md) | Transport frère — mutuellement exclusif au moment du build ; le client se connecte vers l'extérieur, le serveur accepte les connexions entrantes |
| [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | La classe de base `ESP3DClient` fournit des files de messages à double deque et des utilitaires de mutex |
| [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | Reçoit finalement les commandes acheminées depuis la file RX du serveur via `esp3dCommands` |
| [gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) | Flux de streaming qui produit des messages TX destinés à des fds de socket spécifiques |
| [authentication_lifecycle.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md) | Création, recherche et fermeture des sessions pour chaque client connecté |
| [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | `connection_status_screen` s'abonne à `socket_server_status` ; `settings_list_screen` modifie les réglages de port/activation |
| [websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md) | Transport alternatif basé sur WebSocket ; ne peut pas coexister avec le serveur de sockets dans le même build |
| `docs/features/feature_resource_matrix.md` | Matrice complète de compatibilité des transports WiFi / CNC et comptabilisation des tickets de ressources |
| `docs/guides/esp32_memory_constraints.md` | Conseils sur la fragmentation du tas pertinents pour la stratégie d'allocation multi-tampons |

---

## Référence de l'API

### Méthodes publiques

| Méthode | Description |
|---|---|
| `bool begin()` | Lit les réglages, alloue les ressources, crée la tâche. Retourne `true` en cas de succès ou lorsque le serveur est volontairement désactivé. |
| `void end()` | Signale la sortie de la tâche, ferme toutes les sockets, détruit les mutex, libère les tampons. Appels sûrs depuis n'importe quelle tâche, y compris la tâche RX elle-même. |
| `void handle()` | Vide un message RX (vers `esp3dCommands`) et un message TX (vers les sockets). Appelée toutes les 10 ms par la tâche RX. |
| `void process(ESP3DMessage* msg)` | Met en file un message sortant par priorité ; appelle `flush()` après la mise en file. |
| `void flush()` | Aucune opération (conservée pour la compatibilité d'API avec `ESP3DClient`). |
| `bool startSocketServer()` | Crée, lie et écoute sur la socket TCP. Appelée une seule fois par la tâche RX. |
| `bool getClient()` | Accepte une connexion en attente, la configure (non-bloquant, TCP_NODELAY), envoie le message de bienvenue. |
| `void readSockets()` | `recv` non-bloquant sur toutes les sockets clients actives ; assemble les lignes dans les tampons par client. |
| `bool pushMsgToRxQueue(uint index, const uint8_t* msg, size_t size)` | Vérifie l'authentification et met en file une ligne reçue complète dans la file RX. |
| `uint clientsConnected()` | Retourne le nombre de slots clients actuellement actifs. |
| `bool isConnected()` | Retourne `true` si au moins un client est connecté. |
| `bool isRunning()` | Retourne `true` tant que la boucle de la tâche est active. |
| `bool started()` | Retourne `true` après un `begin()` réussi. |
| `uint32_t port()` | Retourne le port TCP actuellement configuré. |
| `ESP3DSocketInfos* getClientInfos(uint index)` | Retourne un pointeur vers la structure d'informations client du slot `index`, ou `nullptr` si le slot est vide. |
| `void closeAllClients()` | Ferme toutes les sockets clients actives (appelée par `end()` et lors d'une fermeture forcée). |
| `void resetTaskHandle()` | Met `_xHandle = NULL` ; appelée par la tâche RX juste avant `vTaskDelete(NULL)`. |

---

## Macros de compilation

| Macro | Défaut | Effet |
|---|---|---|
| `ESP3D_MAX_SOCKET_CLIENTS` | `2` | Nombre maximal de clients TCP simultanés |
| `DISABLE_TELNET_WELCOME_MESSAGE` | *(non définie)* | À définir pour supprimer la bannière de bienvenue envoyée à la connexion d'un client |
| `ESP3D_AUTHENTICATION_FEATURE` | au moment du build | Active l'authentification par mot de passe pour chaque session |
| `KEEPALIVE_IDLE` | `5` | Secondes d'inactivité du keep-alive TCP (définie ; l'appel à `setsockopt` n'est pas encore appliqué) |
| `KEEPALIVE_INTERVAL` | `5` | Secondes d'intervalle du keep-alive TCP (réservée pour un usage futur) |
| `KEEPALIVE_COUNT` | `1` | Nombre de tentatives du keep-alive TCP (réservée pour un usage futur) |

---

## Changements a14

- **Niveau vérifié sur chaque ligne** (et non seulement sur la première de la session) : une session valide réinitialise son délai d'inactivité (`[ESP510]STREAM=`) ; une session disparue (délai dépassé, déconnexion, mot de passe incorrect) redonne au client le statut d'invité, et un nouveau `pwd=` ouvre une nouvelle session au lieu de rejeter chaque ligne jusqu'à la reconnexion. Un invité ne peut envoyer que des commandes ESP (chacune vérifie son propre niveau ; c'est ainsi qu'il se connecte ou lit `[ESP500]`) ; les autres lignes reçoivent le même texte de refus qu'ESP3D.
- **Filtrage sortant (X7).** Les données de diffusion (flux machine, journaux) ne vont qu'aux clients authentifiés qui ne sont pas inactifs au-delà du délai de flux ; une réponse adressée au client passe toujours. L'état de filtrage est défini avant le traitement de la ligne. `revoke()` sert `[ESP500]LOGOUT`.
- **Réponses propres envoyées immédiatement** (`processRxMsg()` / `sendOwnAnswer()`) ; les lignes de journal du backend de log telnet ne prennent jamais ce chemin direct, elles restent en file et non bloquantes.
- **Rejets côté observateur.** Lorsque le client telnet ne suit pas, les copies sont rejetées (c'est l'observateur qui perd, jamais le système), avec un avertissement limité en fréquence (un par seconde avec un compteur ; l'horodatage est mis à jour avant la journalisation, car avec le backend de log telnet l'avertissement revient via `process()`), sans `esp3d_log_e` et sans travail supplémentaire pour la tâche CNC appelante.
- `socket_server_status` (`S` client, `X` aucun, `F` authentification échouée, `.` arrêté) existe désormais dans les définitions de valeurs, ses mises à jour n'échouent plus ([values.md](values.md)).

Voir [esp3d_x_stream_authentication.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_x_stream_authentication.md) et [authentication.md](authentication.md).

---

## Limitations connues et notes de conception

- **`SO_REUSEADDR` commenté** — la solution de contournement pour « address already in use » après un redémarrage rapide est commentée, avec une référence à l'issue ESP-IDF `#6394`. Un cycle `end()` → `begin()` rapide peut connaître une brève fenêtre pendant laquelle le port est indisponible, selon l'état TIME_WAIT de lwIP.
- **TCP keep-alive non appliqué** — les constantes `KEEPALIVE_*` sont définies mais les appels `setsockopt(SO_KEEPALIVE, ...)` correspondants sont absents. Les clients périmés ne sont détectés que lorsque `recv()` ou `send()` échoue ou renvoie 0.
- **Sémantique de diffusion** — un message TX avec `request_id.id == 0` est envoyé à **tous** les clients connectés. L'hôte GCode définit le fd de socket correct dans `request_id` afin que les réponses soient unicast ; les acquittements de commandes provenant de commandes `[ESP...]` peuvent être diffusés selon leur origine.
- **Éviction de file lorsque RX est pleine** — lorsque la file RX est pleine, les messages les plus anciens sont traités de manière anticipée par `esp3dCommands` plutôt que d'être jetés, ce qui préserve l'ordre des commandes en cas de contre-pression, au prix d'une latence supplémentaire sur le chemin de traitement.
- **IPv4 uniquement** — le serveur se lie uniquement à `AF_INET` / `INADDR_ANY`. IPv6 n'est pas pris en charge.
