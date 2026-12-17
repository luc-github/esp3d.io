---
title: "Module serveur WebSocket"
---

# Module serveur WebSocket

Le module `websocket_server` fournit au boîtier de commande ESP3D-X deux points de terminaison WebSocket indépendants hébergés sur le même port HTTP. Il s'agit d'un transport **côté serveur** — distinct du [websocket_client.md](websocket_client.md) sortant utilisé pour la connectivité CNC. Ensemble, les deux points de terminaison permettent à une WebUI distante basée sur un navigateur et à des outils externes (utilitaires PC, gestionnaires de fichiers) de communiquer simultanément avec le boîtier de commande via WiFi.

> **Garde de compilation :** les deux services sont contrôlés indépendamment par des drapeaux de compilation.
> - `ESP3D_WEBUI_SERVER_FEATURE` → active `ESP3DWebUiService` (`/ws`)
> - `ESP3D_WS_SERVER_SERVICE_FEATURE` → active `ESP3DWsDataService` (`/wsdata`)
>
> Les deux nécessitent que WiFi et le serveur HTTP (`ESP3DHttpService`) soient en cours d'exécution. Voir [Network\_&\_Web\_Services.md](Network_and_Web_Services.md) pour les contraintes de compatibilité des fonctionnalités.

---

## Aperçu de l'architecture

```
ESP3DHttpService (esp_httpd)
  │
  ├── /ws    URI handler ──► ESP3DWebUiService   (subprotocol: webui-v3)
  │                                 │
  │                          inherits from
  │                                 │
  └── /wsdata URI handler ──► ESP3DWsDataService  (subprotocol: esp3d-v1)
                                    │
                             inherits from
                                    │
                            ESP3DWsService  (base class)
                                    │
                          ┌─────────┴──────────┐
                          │                    │
                   esp3dCommands        ESP3DAuthenticationService
                  (message routing)       (session management)
```

### Récapitulatif des points de terminaison

| Point de terminaison | Classe | Sous-protocole | Modes de trames | Transfert de fichiers |
|----------|-------|-------------|-------------|---------------|
| `/ws` | `ESP3DWebUiService` | `webui-v3` | TEXT (commandes, notifications) · BINARY (flux CNC brut) | Non |
| `/wsdata` | `ESP3DWsDataService` | `esp3d-v1` | TEXT (commandes ESP, G-code) · BINARY (V1 envoi/réception) | **Oui** |

---

## Hiérarchie des classes

### `ESP3DWsService` — Base

```
class ESP3DWsService
  Public:
    begin(config)          → bool           // allocate client pool, record server handle
    handle()                                // periodic zombie purge
    end()                                   // disconnect all clients, free memory
    http_handler(req)      → esp_err_t      // single URI handler entry point
    process(msg)                            // outbound: broadcast or unicast message
    onOpen(req)            → esp_err_t      // virtual — called on WS upgrade
    onMessage(req)         → esp_err_t      // virtual — called on DATA frame
    onClose(fd)            → esp_err_t      // virtual — called on disconnect
    pushMsgToRxQueue(...)  → bool           // inbound: authenticate + dispatch to command pipeline
    pushMsgTxt(fd, msg)    → esp_err_t      // unicast text frame
    pushMsgBin(fd, msg)    → esp_err_t      // unicast binary frame
    BroadcastTxt(msg)      → esp_err_t      // text to all connected clients
    BroadcastBin(msg)      → esp_err_t      // binary to all connected clients
    clientsConnected()     → uint
    getClientSocketId(i)   → int            // fd of slot i, or -1 (mutex-protected snapshot)
    purgeZombieClients()                    // drop stale lwIP fds
    revoke(fd)                              // [ESP500]LOGOUT: stop broadcast data to fd (AUTHENTICATION)
  Protected:
    processTextFrame(fd, buf, len)          // buffer accumulation + line-flush to rx queue
    socketLevel(fd, has_session)            // per-line / per-frame level (AUTHENTICATION)
    setHttpSession(fd, id) / getHttpSession(fd, out)   // /ws: HTTP session the socket was opened with
    setAuthorized(fd, bool)                 // outbound filtering state
    checkSessions()                         // once a second from handle()
```

### `ESP3DWebUiService` — point de terminaison `/ws`

```
class ESP3DWebUiService : public ESP3DWsService
  process(msg)              // override: broadcast/unicast to WebUI clients
  pushNotification(msg)     // wrap as NOTIFICATION:<msg> TEXT frame, send with pushText()
  pushText(msg)             // TEXT to every /ws client (session checked per recipient)
  handle()                  // base handle() + close sockets whose HTTP session is gone
  onOpen(req)               // override: check HTTP session, register client, send currentID/activeID frames
  onMessage(req)            // override: accept TEXT commands + forward raw binary stream
  Private:
    hasValidSession(fd)     // AUTHENTICATION: true if the HTTP session is valid, else closes fd
```

Instance globale : `esp3dWsWebUiService`

### `ESP3DWsDataService` — point de terminaison `/wsdata`

```
class ESP3DWsDataService : public ESP3DWsService
  onOpen(req)               // override: register client, send welcome TEXT frame
  onMessage(req)            // override: route TEXT → base processTextFrame,
                            //           BINARY → V1 opcode dispatch
  onClose(fd)               // override: abortTransfer() then base onClose
  Private:
    _transfer               // ESP3DWsTransferInfo — single in-progress transfer slot
    handleStatusRequest()
    handleUploadStart()
    handleUploadPacket()
    handleUploadEnd()
    handleDownloadStart()
    handleDownloadPacketAck()
    handleDownloadEndAck()
    handleNak()
    handleCommand()
    refuseGuestFrame()      // AUTHENTICATION: status L reply to a guest binary frame
    sendFrame()
    sendDownloadPacket()
    abortTransfer()
```

Instance globale : `esp3dWsServerDataService`

---

## Structures de données principales

### `ESP3DWebSocketConfig`

Passé à `ESP3DWsService::begin()` pour initialiser une instance de service.

```c
struct ESP3DWebSocketConfig {
    httpd_handle_t server_handle;  // shared esp_httpd handle from ESP3DHttpService
    uint           max_clients;    // pool size; each slot allocates a per-client receive buffer
    esp3dSocketType type;          // websocket_server_webui  or  websocket_server_data
};
```

### `ESP3DWebSocketInfos`

Un emplacement par client connecté, alloué sous forme de tableau plat au moment de `begin()`.

```c
struct ESP3DWebSocketInfos {
    int                     socket_id;    // lwIP fd; -1 = slot free
    struct sockaddr_storage source_addr;  // IPv4-in-IPv6 address filled on connect
    char                   *buffer;       // per-client receive accumulation buffer
    uint                    buf_position; // current write position in buffer
    // Only present when ESP3D_AUTHENTICATION_FEATURE is enabled:
    char session_id[25];       // /wsdata: session OWNED by the socket (pwd= login), cleared on close
    char http_session_id[25];  // /ws: HTTP cookie session the socket was opened with,
                               // REFERENCED (never cleared on close); the socket is
                               // closed as soon as that session is no longer valid
    bool authorized;           // /wsdata outbound filtering: broadcast data only when true
    uint32_t last_rx_ms;       // last received line / frame (stream inactivity timeout)
};
```

`authorized` est une copie en cache, mise à jour à chaque ligne ou trame reçue, car le chemin d'envoi (`process()`, également utilisé par le backend de journal WebSocket depuis la tâche de journalisation) ne doit jamais appeler le service d'authentification : ce service journalise tout en détenant son mutex, l'appel pourrait donc provoquer un interblocage.

> **Mémoire :** chaque emplacement effectue deux allocations dans le tas au moment de `begin()` — l'élément du tableau et le tampon de réception. Cela se produit au démarrage, avant que le tas ne se fragmente. L'ESP32 en mode Bluetooth peut ne disposer que de 10 KB libres ; préférez de petites valeurs de `max_clients`. Voir le guide `docs/guides/esp32_memory_constraints.md` du projet.

### `ESP3DWsTransferInfo`

Propriété de `ESP3DWsDataService`. Suit le seul transfert de fichier actif.

```c
struct ESP3DWsTransferInfo {
    ESP3DWsTransferState state;   // idle | uploading | downloading
    int      client_fd;           // fd of the transferring client (-1 = none)
    FILE    *file;                // open file handle
    uint32_t total_size;          // declared by client (upload) or from stat (download)
    uint32_t processed_bytes;     // bytes written (upload) or sent (download)
    uint32_t last_packet_id;      // last successfully handled packet id
    char full_path[512];          // ESP3D_WS_TRANSFER_PATH_MAX — path + '/' + filename
};
```

---

## Détails des composants

### Service de base — `ESP3DWsService`

**Fichiers :** `main/modules/websocket_server/esp3d_ws_service.h/.cpp`

La classe de base fournit toute l'infrastructure partagée par les deux points de terminaison.

#### Cycle de vie

`begin()` valide la configuration, alloue `_max_clients` emplacements et leurs tampons de réception, et marque le service comme démarré. `end()` déclenche la fermeture de chaque client connecté, efface les sessions d'authentification pour le type de client de cette instance et libère toutes les allocations. `end()` est idempotent — il est sûr de l'appeler sur un service arrêté.

#### Schéma de verrouillage (a14)

`_clients[]` est utilisé par trois tâches : la tâche httpd (`onOpen()` / `onMessage()` / `onClose()`), la tâche des services réseau (`handle()` → `purgeZombieClients()`, `closeClients()`) et la tâche de distribution des commandes (`process()` → `BroadcastTxt()`, `pushMsgTxt()` depuis les gestionnaires HTTP). Il est protégé par `_clients_mutex`, un mutex pthread simple non récursif :

- toute lecture ou modification d'un emplacement s'effectue sous le mutex ;
- les appels réseau (`httpd_ws_send_frame_async`, `httpd_sess_trigger_close`, `httpd_ws_get_fd_info`, `getpeername`) ne sont jamais effectués en le détenant : l'état de l'emplacement (fd) est copié sous le verrou, l'envoi ou la fermeture a lieu hors verrou, puis le verrou est repris pour revalider ou libérer ;
- les diffusions prennent le fd de chaque emplacement sous le verrou et envoient en dehors ; `onClose()` vérifie `socket_id == fd` sous le verrou avant de libérer un emplacement, afin qu'un fd recyclé ne puisse jamais libérer la mauvaise session;
- aucun rappel appelé sous le mutex ne réentre dans la classe.

Utilisez `getClientSocketId(index)` lorsque seul le fd est nécessaire : un `ESP3DWebSocketInfos*` brut provenant de `getClientInfos()` n'est pas sûr une fois le verrou libéré. Le service d'authentification est toujours appelé sans ce verrou (il a le sien).

#### Pool de clients

Un tableau plat de `ESP3DWebSocketInfos` avec des identifiants de socket initialisés à `-1` (libre). `addClient()` réserve le premier emplacement libre et enregistre l'adresse IP du pair via `getpeername()`. `onClose()` remet l'emplacement à l'état libre. Lorsque `getFreeClientIndex()` ne trouve aucun emplacement libre, la nouvelle connexion est rejetée immédiatement via `httpd_sess_trigger_close()`.

#### Purge des zombies

`purgeZombieClients()` appelle `httpd_ws_get_fd_info()` pour chaque emplacement occupé. Tout fd qui n'est plus marqué `HTTPD_WS_CLIENT_WEBSOCKET` est supprimé via `onClose()`. Appelée périodiquement depuis `handle()` et de manière opportuniste avant chaque envoi unicast ou diffusion, cela empêche l'accumulation de fd obsolètes dans le pool.

#### Gestionnaire HTTP

`http_handler()` est l'unique rappel d'URI enregistré auprès de `esp_httpd`. Logique de distribution :

- `HTTP_GET` avec un en-tête `Upgrade: websocket` valide → `onOpen()`
- `HTTP_GET` sans cet en-tête → `400 Bad Request` (refuse l'accès HTTP simple à l'URI WS)
- Toute autre méthode (l'événement IDF DATA pour les connexions établies) → `onMessage()`

#### Réception des trames

`onMessage()` sonde le type de trame en attente en appelant `httpd_ws_recv_frame()` avec une longueur de 0, en réessayant dans l'ordre : TEXT, BINARY, PING, PONG, CLOSE. Sous IDF 5.4, `ESP_ERR_INVALID_STATE` est renvoyé lorsque le type sondé ne correspond pas — la boucle essaie chaque type jusqu'à ce que l'un réussisse. Un `content_len` vide est rejeté avec `ESP_FAIL` afin d'éviter la boucle de rappels serrée observée sous IDF 5.4. Les trames plus grandes que `ESP3D_WS_RECV_FRAME_BUF_SIZE` basculent vers une allocation dans le tas, avec un journal OOM si l'allocation échoue.

#### Accumulation des trames texte

`processTextFrame()` copie les octets dans le tampon par client un par un, sous le mutex des clients. Sur `\n`, `\r`, ou lorsque le tampon est plein, il vide le contenu accumulé vers `pushMsgToRxQueue()` et réinitialise la position. Cela permet aux commandes de s'étendre sur plusieurs trames WebSocket tant que chaque ligne est terminée. `ESP3DWebUiService::onMessage()` utilise désormais la même fonction au lieu de sa propre copie de la boucle.

**Commandes temps réel (a14).** La décision temps réel est prise ici, à la réception, et n'est jamais recalculée par l'hôte gcode. Au début d'une ligne (tampon vide), un octet pour lequel `esp3d_rx_is_line_start_realtime()` est vrai (`?`, `!`, `~`, `0x18`, et sur les cibles CNC la plage étendue `0x80`–`0xFF` sauf les octets de tête UTF-8 `0xC2`–`0xF4`) est poussé seul, immédiatement, avec `realtime = true`, sans attendre de caractère de fin ; à l'intérieur d'une ligne, il reste une donnée. Une trame texte est en UTF-8, donc un navigateur envoie un octet temps réel `0x80`–`0xA4` sous forme de la paire `C2 xx` : lorsque le tampon ne contient que `0xC2` et que `xx` est le **dernier octet de sa trame** (`esp3d_rx_is_utf8_realtime_pair()`, dans la même trame ou la suivante), le `0xC2` est supprimé et `xx` est poussé comme temps réel. Suivi de quoi que ce soit d'autre dans la trame, la paire est du texte (`¡Hola`, `£5`). Règle partagée avec ESP3D : spécification WebSocket V1, « Realtime commands » ([websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md)).

#### Fonctions d'envoi

`pushMsgTxt()` et `pushMsgBin()` utilisent `httpd_ws_send_frame_async()`. Un envoi en échec journalise un avertissement mais ne **ferme pas** la socket — les échecs d'envoi transitoires sous charge concurrente d'upload HTTP ne doivent pas rompre la connexion WebUI.

#### Diffusion

`BroadcastTxt()` / `BroadcastBin()` parcourent tous les emplacements occupés et appellent l'expéditeur unicast correspondant. Un paramètre fd `ignore` (par défaut `-1`) exclut une connexion, typiquement pour éviter de renvoyer un message à son expéditeur.

---

#### `pushMsgToRxQueue()` — Routage des messages entrants

Ceci est la frontière entre le transport WebSocket et le pipeline de commandes du firmware.

```
Incoming TEXT line (flushed from processTextFrame)
  │
  ▼
ESP3DClient::rxAdmit()  — low-memory admission; a refused line is dropped
  │
  ▼
[ESP3D_AUTHENTICATION_FEATURE enabled]  — checked on EVERY line
  socketLevel(fd) → session valid? level (inactivity timer restarted)
                    session gone?  guest, slot session cleared
  no session → extract pwd= param → getAuthenticatedLevel()
  guest?
    not an ESP command → send AUTH_REQUIRED_MSG, return false
    ESP command        → dispatched (each command checks its own level;
                         this is how a guest logs in or reads [ESP500])
  not guest and no session → create session id + createRecord()
                             (ERROR_MSG if it fails), setAuthorized(true)
  pwd= on an ESP command with a session → authorized follows that level
[no auth feature] → authentication_level = admin
  │
  ▼
ESP3DClient::newMsg()
  Set:  origin         = authClientType()
                          webui_websocket  (for /ws)
                          websocket_server (for /wsdata)
        target         = stream
        type           = unique
        request_id.id  = socket fd
  │
  is_esp_command(msg)?
    yes → target = command
  │
  ▼
esp3dCommands.process(msg)
```

Les réponses reviennent de façon asynchrone par `process()`. Un message adressé à un fd (`msg->request_id.id`, la réponse à sa propre commande) lui est toujours envoyé. Une diffusion (`request_id.id == 0`) va, avec authentification, uniquement aux sockets `authorized` qui ont reçu quelque chose dans le délai du flux (`getStreamSessionTimeout()`, `[ESP510]STREAM=`, 0 = aucune expiration) ; sans authentification, c'est `BroadcastTxt()`. Le filtre ne prend que le verrou des emplacements, jamais le service d'authentification.

`handle()` appelle `checkSessions()` une fois par seconde : une socket dont l'enregistrement a disparu (évincée, purgée ailleurs) perd `authorized`. `revoke(fd)` (appelé par `[ESP500]LOGOUT`) la retire immédiatement.

Voir [esp3d_x_stream_authentication.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_x_stream_authentication.md) pour le modèle complet.

---

### Service WebUI — `ESP3DWebUiService`

**Fichier :** `main/modules/websocket_server/esp3d_webui_service.h`
**Garde :** `ESP3D_WEBUI_SERVER_FEATURE`

Étend la classe de base pour le point d'accès destiné au navigateur.

| Méthode | Rôle |
|--------|---------|
| `onOpen()` | Avec authentification, exige d'abord une session HTTP valide et non invitée provenant du cookie `ESPSESSIONID` (`/ws` porte le flux machine) ; sinon la mise à niveau est refusée. Le contrôle s'exécute **avant** que le client précédent ne soit remplacé, afin qu'un invité ne puisse jamais éjecter une page authentifiée. Puis il enregistre le client, stocke la session du cookie avec `setHttpSession()`, et envoie de manière synchrone les trames de synchronisation `currentID` et `activeID` pour que les navigateurs puissent coordonner quel ongét détient la session active. |
| `onMessage()` | Accepte les commandes TEXT du navigateur (déléguées à `processTextFrame()`) ; transmet les trames BINARY entrantes comme octets bruts du flux CNC, sans aucune modification. Un `PING` vérifie la session avec laquelle la socket a **été ouverte** (et non l'identifiant indiqué dans le PING) ; si elle a disparu, la socket est fermée, sinon le PING compte comme activité et la réponse indique le temps restant. |
| `process(msg)` | Reçoit les réponses du pipeline firmware ; diffuse quand `msg->request_id.id == 0`, en envoie en unicast au fd spécifique sinon. Avec authentification, la session est vérifiée par destinataire (`hasValidSession()`) au moment où les données sortent : il n'y a donc aucune fenêtre entre une déconnexion ou une expiration et la fin du flux. |
| `pushText(msg)` | TEXT vers chaque client `/ws`, avec la même vérification de session par destinataire (`BroadcastTxt()` sans authentification). Utilisé par `pushNotification()` et par le chemin d'erreur d'upload HTTP (`pushError()`). |
| `pushNotification(msg)` | Enveloppe `msg` dans une trame TEXT `NOTIFICATION:<msg>` et l'envoie avec `pushText()`. Appelée par le gestionnaire de commande `[ESP600]`. |
| `handle()` | Le `handle()` de la base, puis (authentification) ferme une fois par seconde chaque socket dont la session HTTP a disparu : déconnexion WebUI, délai `[ESP510]HTTP=` atteint. `hasValidSession()` est en lecture seule : ni les données sortantes ni ce contrôle ne maintiennent une session en vie. |

Pour le vocabulaire complet des trames texte `/ws` (`currentID`, `activeID`, `PING`/`PONG`, `NOTIFICATION`, `ERROR`, `SENSOR`), voir `esp3d.io/esp3d-starlight/docs/specs/websockets_protocol_V1.md` §1.

---

### Service de données — `ESP3DWsDataService`

**Fichier :** `main/modules/websocket_server/esp3d_ws_data_service.h`
**Garde :** `ESP3D_WS_SERVER_SERVICE_FEATURE`

Étend la classe de base pour ajouter le **ESP3D Binary Protocol V1** destiné à l'upload et au téléchargement de fichiers. Les trames TEXT sur cette socket continuent de porter les commandes ESP et le G-code via le chemin hérité `processTextFrame()` — les deux types de trames sont multiplexés sur la même connexion.

#### Constantes clés

| Constante | Valeur | Description |
|----------|-------|-------------|
| `ESP3D_WS_TRANSFER_PACKET_SIZE` | 1024 | Nombre maximal d'octets de charge utile par trame binaire |
| `ESP3D_WS_TRANSFER_PATH_MAX` | 512 | Longueur maximale du chemin de fichier dans les trames de transfert |
| `WS_BINARY_PROTOCOL_V1` | 1 | Octet de révision du protocole renvoyé dans la réponse RS au repos |
| `ESP3D_WS_DATA_URL` | `"/wsdata"` | URI enregistrée |
| `ESP3D_WS_DATA_SUBPROTOCOL` | `"esp3d-v1"` | Sous-protocole WebSocket négocié sur ce point d'accès |

#### En-tête de trame binaire

Toutes les trames binaires V1 partagent un en-tête fixe de 4 octets :

```
Offset  Size  Content
  0      2    Opcode — 2 ASCII bytes (e.g. 'S','R')
  2      2    Payload length — little-endian uint16
  4      N    Payload (N bytes, value from the length field)
```

#### Opcodes du protocole binaire

| Opcode | Sens | Signification |
|--------|-----------|---------|
| `SR` | client → ESP | Demande d'état |
| `RS` | ESP → client | Réponse d'état |
| `SU` | client → ESP | Début d'upload (chemin + nom de fichier + taille totale) |
| `US` | ESP → client | ACK de début d'upload |
| `UP` | client → ESP | Paquet de données d'upload (id de paquet de 4 octets + données) |
| `PU` | ESP → client | ACK de paquet d'upload (octet d'état + id de paquet de 4 octets) |
| `EU` | client → ESP | Fin d'upload |
| `UE` | ESP → client | ACK de fin d'upload |
| `SD` | client → ESP | Début de téléchargement (chemin + nom de fichier) |
| `DS` | ESP → client | ACK de début de téléchargement + taille du fichier |
| `DP` | ESP → client | Paquet de données de téléchargement (id de paquet de 4 octets + données) |
| `PD` | client → ESP | ACK de paquet de téléchargement |
| `ED` | ESP → client | Fin de téléchargement |
| `DE` | client → ESP | ACK de fin de téléchargement |
| `NK` | les deux | NAK / demande de retransmission |
| `CM` | client → ESP | Octet de commande — `A` (0x41) = abandon |

#### Octets d'état utilisés dans les charges utiles

| Octet | Hex | Utilisé dans | Signification |
|------|-----|---------|---------|
| `O` | 0x4F | US, PU, UE, DS, RS | au repos / ok |
| `E` | 0x45 | US, PU, UE, DS, RS | erreur |
| `B` | 0x42 | US, DS, RS | occupé (un autre transfert est en cours) |
| `A` | 0x41 | UE, RS | abandonné |
| `U` | 0x55 | charge utile RS | upload en cours |
| `D` | 0x44 | charge utile RS | téléchargement en cours |
| `L` | 0x4C | RS, US, UE, DS, PU | connexion requise (authentification activée, socket non authentifiée), comme ESP3D |

#### Trames binaires et authentification (a14)

Avec authentification, chaque trame binaire passe par la même barrière de session que TEXT (`socketLevel()`) avant toute répartition, afin qu'un invité n'atteigne jamais un gestionnaire. Une trame acceptée réinitialise le délai d'inactivité de la session : un upload ou un téléchargement long n'expire donc jamais à mi-chemin. Une trame d'invité reçoit une réponse de `refuseGuestFrame()`, avec le même mappage qu'ESP3D :

| Requête | Réponse |
|---|---|
| `SR` | `RS` `L` (pas d'octet de version : un refus, et non une sonde de capacités) |
| `SU` / `EU` / `SD` | `US` / `UE` / `DS` `L` |
| `UP` | `PU` `L` + id de paquet (`0xFFFFFFFF` s'il est absent) |
| `PD`, `DE`, `NK`, `CM`, inconnu | aucune réponse, ignorée |

Si l'invité est le propriétaire du transfert en cours (il a perdu sa session : déconnexion, mot de passe erroné, délai dépassé), le transfert est abandonné au lieu de conserver le fichier et l'état occupé.

#### Machine à états du transfert

Un seul transfert est actif à la fois. Un second client qui tente de démarrer pendant qu'un transfert est en cours reçoit `B` (occupé) dans l'ACK.

```
               ┌─────────────────────────────────────┐
               │              idle                   │
               │  SR → RS(O + version byte = 1)      │
               └──────┬───────────────┬──────────────┘
                      │               │
              SU received         SD received
              send US(O)          send DS(O) + file size
                      │               │
             ┌────────▼──┐    ┌───────▼────────┐
             │ uploading │    │  downloading   │
             │           │    │                │
             │ UP → PU   │    │  PD → send DP  │
             │  (O or E) │    │                │
             └─────┬─────┘    └──────┬─────────┘
                   │                 │
    EU / CM(A) / error / disconnect  │
    ────────────────────────────►    │
                                     │
             ED / CM(A) / error / disconnect
             ──────────────────────────────►
                                           idle
```

`abortTransfer()` ferme le descripteur de fichier ouvert, remet `_transfer.state` à `idle` et efface `_transfer.client_fd`. Il est appelé depuis :
- `onClose()` — le client se déconnecte pendant qu'un transfert est en cours
- `handleCommand()` — le client envoie `CM A` (commande d'abandon)
- la barrière de session binaire — le propriétaire du transfert a perdu sa session

À la fin d'un upload, `webUiPsramCache.invalidate(full_path)` supprime une copie en cache périmée lorsque le fichier est servi depuis le cache PSRAM de la WebUI (sans effet dans le cas contraire, voir [http_service.md](http_service.md)).

Pour la séquence complète trame par trame, les mises en forme de la charge utile RS, l'établissement de la sonde de capacités et les instructions de test, voir `esp3d.io/esp3d-starlight/docs/specs/websockets_protocol_V1.md` §2.

---

## Cycle de vie de la connexion

```
Client                        ESP3DHttpService / ESP3DWsService
  │                                       │
  │── HTTP GET /ws (Upgrade: websocket) ──►│
  │                                        │ http_handler() → onOpen()
  │                                        │   addClient(fd)
  │                                        │   getpeername() → record peer IP
  │◄── 101 Switching Protocols ────────────│
  │◄── TEXT: welcome frame ────────────────│  WebUiService: currentID + activeID
  │                                        │  DataService:  "Welcome to ESP3D-X V…"
  │                                        │
  │── TEXT: [ESP720]\n ────────────────────►│
  │                                        │ onMessage() → processTextFrame()
  │                                        │   buffer → flush on \n
  │                                        │   pushMsgToRxQueue()
  │                                        │     authenticate / look up session
  │                                        │     esp3dCommands.process(msg)
  │◄── TEXT: response ─────────────────────│ process(response_msg) → pushMsgTxt(fd)
  │                                        │
  │── BINARY: SR (DataService only) ───────►│
  │◄── BINARY: RS(O, version=1) ───────────│
  │                                        │
  │── WS CLOSE ────────────────────────────►│
  │                                        │ onClose(fd)
  │                                        │   abortTransfer() if uploading/downloading
  │                                        │   clearSession(session_id)  [if auth enabled]
  │                                        │   free slot (_clients[i].socket_id = -1)
```

---

## Intégration de l'authentification

Lorsque `ESP3D_AUTHENTICATION_FEATURE` est activé :

1. **`/ws` (interface web) :** la socket n'est acceptée qu'avec une session HTTP par cookie valide et non invitée. Elle fait référence à cette session (`http_session_id`) et est fermée dès que la session n'est plus valide (vérifié à chaque envoi et une fois par seconde). La déconnexion de l'interface web ou l'atteinte de `[ESP510]HTTP=` ferme donc le flux.
2. **`/wsdata` :** un client se connecte avec `pwd=<password>` dans une ligne. `pushMsgToRxQueue()` obtient le niveau avec `getAuthenticatedLevel()` et, en cas de succès, appelle `createRecord()` ; l'identifiant de session est stocké dans `ESP3DWebSocketInfos::session_id`.
3. Le niveau est vérifié sur **chaque** ligne et chaque trame binaire (`socketLevel()`), et non seulement sur la première. Une session disparue (délai d'inactivité `[ESP510]STREAM=`, déconnexion, mot de passe incorrect) fait repasser la socket au niveau invité, et un nouveau `pwd=` ouvre une nouvelle session. Un invité ne peut envoyer que des commandes ESP.
4. Les données de diffusion ne sont envoyées qu'aux sockets autorisées (drapeau `authorized`, délai du flux) ; les réponses aux commandes propres d'une socket sont toujours envoyées. `[ESP500]LOGOUT` appelle `revoke(fd)`.
5. `onClose()` appelle `clearSession(session_id)` pour la session qui lui appartient. `end()` appelle `clearSessions(authClientType())` pour purger les enregistrements résiduels à l'arrêt du service, sans toucher aux sessions de l'autre service. La session HTTP de `/ws` n'y est jamais purgée (elle appartient aux pages de l'interface web).
6. Les deux services enregistrent les sessions sous des valeurs `ESP3DClientType` distinctes — `webui_websocket` pour `/ws` et `websocket_server` pour `/wsdata` — afin que leurs enregistrements soient indépendants et ne collisionnent jamais.

Modèle complet : [esp3d_x_stream_authentication.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_x_stream_authentication.md).

---

## Intégration avec le service HTTP

`ESP3DWsService` n'ouvre **pas** sa propre socket TCP. Il emprunte le `httpd_handle_t` à `ESP3DHttpService` et y enregistre des gestionnaires d'URI. `ESP3DHttpService::begin()` construit les structures `ESP3DWebSocketConfig` et appelle `begin()` sur chaque service WebSocket une fois le serveur HTTP démarré.

```
ESP3DHttpService::begin()
  │
  ├── httpd_register_uri_handler(/ws)     → esp3dWsWebUiService.http_handler
  └── httpd_register_uri_handler(/wsdata) → esp3dWsServerDataService.http_handler
```

Conséquences pratiques :

- Les deux points de terminaison WebSocket partagent le même port TCP que HTTP (par défaut 80).
- L'arrêt de `ESP3DHttpService` termine implicitement toutes les connexions WebSocket.
- Les connexions WebSocket comptent dans le `max_open_sockets` d'`esp_httpd`, partagé avec les clients HTTP.

---

## Configuration de la compilation

| Option CMake | Define C | Effet |
|---|---|---|
| `WEBUI_SERVER` ON | `ESP3D_WEBUI_SERVER_FEATURE` | Compile `ESP3DWebUiService`, enregistre le gestionnaire `/ws` |
| `WS_SERVER_SERVICE` ON | `ESP3D_WS_SERVER_SERVICE_FEATURE` | Compile `ESP3DWsDataService`, enregistre le gestionnaire `/wsdata` |
| `SOCKET_CLIENT_SERVICE` ON | — | **Interdit** avec l'une ou l'autre option de serveur WS — `cmake/sanity_check.cmake` renverra une erreur |

> `sanity_check.cmake` rejette les compilations qui combinent `WS_SERVER_SERVICE` ou `WEBUI_SERVER` avec `SOCKET_CLIENT_SERVICE`. Les deux modèles de transport CNC-sur-WiFi (client de socket TCP vs. serveur WebSocket) ne peuvent pas partager la pile lwIP en toute sécurité sur une carte sans PSRAM.

---

## Constantes principales

| Symbole | Valeur par défaut | Description |
|--------|---------|-------------|
| `ESP3D_WS_RX_BUFFER_SIZE` | sdkconfig | Tampon d'accumulation de texte par client, alloué une fois par emplacement à `begin()` |
| `ESP3D_WS_RECV_FRAME_BUF_SIZE` | sdkconfig | Tampon statique de trame reçue ; les trames plus grandes basculent vers une allocation sur le tas |
| `ESP3D_WS_TRANSFER_PACKET_SIZE` | 1024 | Octets de charge utile par paquet pour les transferts binaires (envoi/réception) |
| `ESP3D_WS_TRANSFER_PATH_MAX` | 512 | Longueur maximale du chemin de fichier dans les trames de transfert |
| `ESP3D_WS_DATA_URL` | `"/wsdata"` | URI enregistrée pour le point de terminaison de données |
| `ESP3D_WS_DATA_SUBPROTOCOL` | `"esp3d-v1"` | Sous-protocole WebSocket négocié sur `/wsdata` |

---

## Documentation associée

| Document | Relation |
|----------|-------------|
| [websocket_client.md](websocket_client.md) | Client WebSocket sortant — connecte le boîtier de commande à un serveur WebSocket CNC distant ; module de transport frère |
| [Network\_&\_Web\_Services.md](Network_and_Web_Services.md) | Aperçu du module parent couvrant tous les transports réseau et la compatibilité des drapeaux de fonctionnalité |
| [network.md](network.md) | `ESP3DNetwork`, l'orchestrateur qui démarre le service HTTP et donc ces points de terminaison WS |
| [wifi.md](wifi.md) | Client WiFi/AP — prérequis à tout fonctionnement de serveur WebSocket |
| [socket_server.md](socket_server.md) | Serveur de socket TCP brut — alternative à WebSocket pour la connectivité des outils sans la surcharge de HTTP |
| [esp3d_core.md](esp3d_core.md) | Types `ESP3DClient` / `ESP3DMessage` utilisés dans tout le chemin de routage entrant |
| [esp3d_commands.md](esp3d_commands.md) | `esp3dCommands.process()` — le distributeur de commandes appelé depuis `pushMsgToRxQueue()` |
| `esp3d.io/esp3d-starlight/docs/specs/websockets_protocol_V1.md` | Référence **officielle** du protocole binaire V1, trame par trame, du vocabulaire texte de `/ws`, de la séquence de sondage des capacités et des instructions de test — à lire avant d'implémenter un client |


## Documents de conception (dépôt)

- [websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md)
