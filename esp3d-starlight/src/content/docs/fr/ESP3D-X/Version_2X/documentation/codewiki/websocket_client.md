---
title: "Module client WebSocket"
---

# Module client WebSocket

> **Périmètre :** `main/modules/websocket_client/` + `components/esp_websocket_client/` — transport WebSocket sortant pour la communication CNC
> **Drapeau de compilation :** `ESP3D_WS_CLIENT_SERVICE_FEATURE`
> **Dernière mise à jour :** 2026-09-03

---

## Aperçu

Le module client WebSocket fournit un transport WebSocket (WS/WSS) sortant qui connecte le boîtier de commande directement à un contrôleur CNC exécutant FluidNC ou grblHAL. Il fait l'un des quatre transports CNC indépendants (série, série BT, BT BLE, WebSocket/Socket TCP) et est conditionné à la compilation par `ESP3D_WS_CLIENT_SERVICE_FEATURE`.

Le module est **mutuellement exclusif** avec le client Socket TCP (`ESP3D_SOCKET_CLIENT_FEATURE`) — les deux remplissent le même rôle de TCP sortant vers le CNC ; un seul peut être compilé à la fois (`cmake/sanity_check.cmake` l'impose).

| Transport | Fichiers source | Liaison CNC | Notes |
|---|---|---|---|
| UART série | `esp3d_serial_client.*` | UART | Toujours disponible |
| Série BT (SPP) | `esp3d_bt_serial_client.*` | BT classique | Mutuellement exclusif avec WiFi |
| BT BLE (GATT) | `esp3d_bt_ble_client.*` | BLE | Mutuellement exclusif avec WiFi |
| Client Socket (TCP) | `esp3d_socket_client.*` | TCP WiFi | Mutuellement exclusif avec ce module |
| **Client WebSocket** | `esp3d_websocket_client.*` | **WS/WSS WiFi** | **Ce module** |

Voir [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) pour le flux de connexion de haut niveau et la sémantique des observables d'état, et [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) §2 pour la matrice complète d'exclusion à la compilation.

---

## Structure des fichiers

```
main/modules/websocket_client/
├── esp3d_websocket_client.h     — Class + enum declarations; extern singleton
└── esp3d_websocket_client.cpp   — Full implementation; RX task; event handler

components/esp_websocket_client/
├── esp_websocket_client.c       — Vendored IDF WS transport (TCP + RFC 6455 framing)
└── include/esp_websocket_client.h — API used by this module
```

**Singleton global** (défini dans `esp3d_websocket_client.cpp`) :

```cpp
ESP3DWebsocketClient esp3dWebsocketClient;
```

---

## Hiérarchie des classes

```
ESP3DClient  (esp3d_client.h — queue management, message lifecycle, mutex helpers)
    └── ESP3DWebsocketClient  (esp3d_websocket_client.h/.cpp)
```

`ESP3DClient` fournit :
- `addRxData()` / `popRx()` / `getRxMsgsCount()` / `clearRxQueue()`
- `addTxData()` / `popTx()` / `getTxMsgsCount()` / `clearTxQueue()`
- `enqueueTxByPriority()` — haute priorité → début de la deque, normale → fin
- `setRxMutex()` / `setTxMutex()` — crochets de sûreté vis-à-vis des threads pour les files
- `newMsg()` / `deleteMsg()` / `setDataContent()` — cycle de vie de `ESP3DMessage`

---

## Types internes

### `WsChunk` (espace de noms anonyme, `.cpp`)

Structure de taille fixe transmise via la file de chunks FreeRTOS, du callback d'événement WS à la tâche RX. Évite l'allocation dynamique dans le callback exécuté dans le contexte de l'ISR.

```cpp
struct WsChunk {
  uint16_t len;
  uint8_t  data[ESP3D_WS_CLIENT_CHUNK_MAX];   // 128 bytes (tasks_def.h)
};
```

### `ESP3DWebsocketClientState` (énumération `uint8_t`, `.h`)

```cpp
enum class ESP3DWebsocketClientState : uint8_t {
  disconnected = 0,
  connected,
};
```

### `ESP3DWebSocketSubprotocol` (énumération `uint8_t`, `.h`)

```cpp
enum class ESP3DWebSocketSubprotocol : uint8_t {
  none     = 0,   // No Sec-WebSocket-Protocol header
  webui_v3 = 1,   // "webui-v3" — FluidNC WebUI v3 binary machine stream
  esp3d_v1 = 2,   // "esp3d-v1"
  arduino  = 3,   // "arduino"
};
```

### Champs privés clés

| Champ | Type | Rôle |
|---|---|---|
| `_ws_client` | `esp_websocket_client*` | Poignée vers le transport WebSocket de l'IDF |
| `_state` | `ESP3DWebsocketClientState` | Connecté / déconnecté |
| `_host[64]` | `char[]` | Nom d'hôte ou IP du CNC (préfixe de schéma retiré) |
| `_path[32]` | `char[]` | Chemin WS (p. ex. `/ws`, par défaut `/`) |
| `_uri[128]` | `char[]` | URI assemblée (`ws[s]://host:port/path`) |
| `_port` | `uint32_t` | Port WebSocket du CNC |
| `_started` | `bool` | Vrai entre le succès de `begin()` et `end()` |
| `_isRunning` | `bool` | Contrôle la boucle de la tâche RX |
| `_xHandle` | `TaskHandle_t` | Poignée de la tâche RX; mise à `nullptr` à la sortie de la tâche |
| `_chunk_queue` | `QueueHandle_t` | File sûre pour l'ISR : callback d'événement → tâche RX |
| `_buffer` | `char*` | Tampon d'assemblage des lignes (tas, alloué dans `begin()`) |
| `_buffer_pos` | `size_t` | Curseur d'écriture dans `_buffer` |
| `_rx_timeout_ms` | `uint64_t` | Horodatage du dernier chunk reçu (pilote le minuteur de vidange) |
| `_last_data_received_ms` | `uint64_t` | Horodatage des dernières données CNC (pilote la vérification d'inactivité) |
| `_last_ping_time_ms` | `uint64_t` | Horodatage du dernier ping (limite les envois de `?\n`) |
| `_init_command_sent` | `bool` | Empêche une commande d'init GCode dupliquée par connexion |
| `_requires_explicit_connect` | `bool` | Lorsqu'il est défini, `begin()` saute le démarrage automatique |
| `_subprotocol` | `ESP3DWebSocketSubprotocol` | Sélection du sous-protocole actif |

---

## Configuration de la compilation

Activer dans `CMakeLists.txt` :

```cmake
option(WS_CLIENT_SERVICE "WebSocket client to CNC" OFF)
```

`cmake/features.cmake` le convertit en la définition de préprocesseur `ESP3D_WS_CLIENT_SERVICE_FEATURE`. Elle définit aussi `ESP3D_IP_CNC_CLIENT_FEATURE` lorsque le client socket TCP **ou** le client WebSocket est activé ; cette définition conditionne l'interface partagée (recherche de serveur, paramètres, sélection de la sortie).

`cmake/sanity_check.cmake` interdit de combiner :
- `WS_CLIENT_SERVICE` + `SOCKET_CLIENT_SERVICE` — deux transports CNC-sur-WiFi concurrents.
- `WS_CLIENT_SERVICE` + n'importe quel transport Bluetooth — exclusion mutuelle matérielle (pas de PSRAM sur les cartes cibles).

---

## Cycle de vie

### Machine à états de connexion

```
[firmware start / end()]
        │
        ▼
   Unconfigured
        │
        ├── feature OFF or no addr/port ──────► Disabled   (begin() → true, no-op)
        │
        ├── _requires_explicit_connect set ───► WaitingConnect
        │                                            │
        │                                       connect() called
        │                                            │
        └── all settings present ───────────────────┤
                                                     ▼
                                                  Starting
                                                     │
                                         chunk queue + buffer allocated
                                         esp_websocket_client init + start OK
                                         RX task spawned
                                                     │
                                                     ▼
                                                  Running  ◄──────────────────────────┐
                                              (RX task loop)                           │
                                                     │                                 │
                            WEBSOCKET_EVENT_CONNECTED │                                 │
                                                     ▼                                 │
                                                 Connected                             │
                                                     │                                 │
                       DISCONNECT / ERROR / CLOSED   │                                 │
                       inactivity timeout (30 s) ────┴─────────────────────────────► Running
                                                     │
                                              end() called
                                                     ▼
                                                  Stopped ──► begin() re-called ──► Starting
```

### `begin()` — étape par étape

1. Lire `esp3d_socket_client_on` — retourner `true` (aucune action) s'il est désactivé.
2. Vérifier `_requires_explicit_connect` — retourner `true` (en attente) s'il est défini.
3. Lire `_host`, `_port`, `_path`, `_subprotocol` depuis `ESP3DSettings`.
4. Détecter et retirer le préfixe `wss://` / `ws://` de `_host` ; enregistrer l'indicateur `use_wss`.
5. S'assurer que `_path` commence par `/` ; assembler `_uri = ws[s]://host:port/path`.
6. Définir les budgets d'octets des files RX/TX : `setRxMaxSize(ESP3D_WS_CLIENT_QUEUE_MAX_BYTES)` / `setTxMaxSize(...)`.
7. `xQueueCreate(_chunk_queue)` — profondeur 24 × `sizeof(WsChunk)`.
8. `malloc(_buffer)` — `ESP3D_WS_CLIENT_RX_BUFFER_SIZE` (1 024) + 1 octet.
9. Construire `esp_websocket_client_config_t` (URI, `buffer_size=2048`, `network_timeout_ms=10000`, pile de la tâche interne 4 096 / priorité 5, `skip_cert_common_name_check=true` pour WSS, chaîne de sous-protocole).
10. `esp_websocket_client_init()` + `esp_websocket_register_events(ANY, handler, this)`.
11. `esp_websocket_client_start()` — démarre la poignée de main TCP + WS de manière asynchrone.
12. Créer `esp3d_ws_client_rx_task` épinglée à `ESP3D_SOCKET_TASK_CORE` (cœur 0).

### `end()` — gestion de l'auto-appel

`end()` détecte si elle s'exécute sur la tâche RX elle-même (p. ex. `[ESP134]OFF` arrive via WebSocket → `esp3dCommands.process()` → `disconnect()` → `end()` — le tout sur la tâche RX) :

**Chemin d'auto-appel :** définit `_isRunning = false`, arrête et détruit `_ws_client`, puis retourne. La boucle de la tâche RX voit `_isRunning == false`, appelle `resetTaskHandle()` (`_xHandle = nullptr`) et s'auto-détruit. Le nettoyage des ressources (`_chunk_queue`, `_buffer`) s'exécute après la boucle de garde, qui sort immédiatement dès que `_xHandle` est nul.

**Chemin d'appel externe :**
1. Définir `_isRunning = false` ; arrêter + détruire `_ws_client`.
2. Effacer `_started` ; vider et nettoyer les files RX/TX ; réinitialiser les champs d'état.
3. Attendre `_xHandle → nullptr` jusqu'à 2 000 ms (tranches de 10 ms).
4. Détruire la tâche de force avec `vTaskDelete()` si elle est toujours vivante (dernier recours, journalisé avec `esp3d_log_e`).
5. Libérer `_chunk_queue` et `_buffer`.

> **Cycle de vie des mutex :** `_tx_mutex` et `_rx_mutex` sont initialisés dans le constructeur et détruits dans le destructeur — **jamais** dans `begin()`/`end()`. Les réinitialiser pendant que la tâche RX détient un verrou provoquerait un interblocage dans `pthread_mutex_destroy()`.

---

## Flux de données

### Entrant (CNC → boîtier de commande)

```
CNC Controller
    │  WebSocket text or binary frame
    ▼
esp_websocket_client  (IDF internal task)
    │  WEBSOCKET_EVENT_DATA callback
    ▼
esp3d_ws_cnc_ws_event_handler()
    │
    ├── text frame ──► WsChunk{len, data} ──► xQueueSend(_chunk_queue) ──────────────────┐
    │                                                                                     │
    └── binary frame  (webui_v3 only) ──► feedIncomingByte() directly ──────────────────┐│
                                                                                         ││
esp3d_ws_client_rx_task  (RX task loop)                                                  ││
    │  drainIncomingChunks()                                                              ││
    │    └── xQueueReceive(_chunk_queue) ◄────────────────────────────────────────────── ┘│
    │         └── feedIncomingByte(byte) ◄───────────────────────────────────────────────┘
    │              └── _buffer[_buffer_pos++] = byte
    │                  on '\n' / '\r' / buffer full:
    │                  └── pushMsgToRxQueue(_buffer, _buffer_pos)
    │                       └── ESP3DMessage* → addRxData()
    │
    │  handle()
    │    └── popRx() → esp3dCommands.process(msg)
    ▼
esp3dCommands
```

**Raccourci binaire (`webui_v3` uniquement) :** les trames binaires court-circuitent la file de chunks et alimentent directement `feedIncomingByte()` dans le callback d'événement. Cela traite le flux binaire machine de FluidNC comme un simple flux de lignes texte, sans copie supplémentaire via la file.

### Sortant (boîtier de commande → CNC)

```
UI Screen / GCode Host
    │  process(ESP3DMessage*)
    ▼
ESP3DWebsocketClient::process()
    │  enqueueTxByPriority(msg)
    │    high priority → addFrontTxData()  (front of deque)
    │    normal        → addTxData()       (back of deque)
    ▼
TX deque  (ESP3DClient)
    │  handle()  [called from RX task loop]
    │    └── popTx() → sendWsText(data, len)
    ▼
esp_websocket_client_send_text()
    │  WebSocket text frame
    ▼
CNC Controller
```

## Gestion des événements de connexion

`esp3d_ws_cnc_ws_event_handler` est une fonction libre déclarée comme `friend` dans la classe, enregistrée comme rappel d'événement WS via `esp_websocket_register_events()`. Elle délègue à `ESP3DWebsocketClient::onWebsocketEvent()` par le pointeur `handler_args` :

| Événement WS | État | Effets de bord |
|---|---|---|
| `WEBSOCKET_EVENT_CONNECTED` | → `connected` | `server_status = "T"` ; réinitialisation des minuteurs ping/données; `_init_command_sent = false` ; appel de `sendInitCommand()` ; appel de `esp3dGcodeHandler.resetStartupCommandsSent()` |
| `WEBSOCKET_EVENT_DISCONNECTED` | → `disconnected` | `server_status = "?"` ; `_init_command_sent = false` |
| `WEBSOCKET_EVENT_CLOSED` | → `disconnected` | `server_status = "?"` ; `_init_command_sent = false` |
| `WEBSOCKET_EVENT_ERROR` | → `disconnected` | `server_status = "?"` ; `_init_command_sent = false` |
| `WEBSOCKET_EVENT_DATA` | — | Texte → file de chunks ; binaire (webui_v3) → directement `feedIncomingByte()` |

---

## Keepalive et inactivité

`tickRxFlushAndPing()` est appelé depuis `drainIncomingChunks()` après le vidage de la file de chunks, à chaque itération de la tâche RX :

```
tick
 │
 ├── rx_timeout_ms != 0  AND  elapsed > 1 500 ms  AND  buffer_pos > 0?
 │     YES → pushMsgToRxQueue(partial buffer); reset _buffer_pos, _rx_timeout_ms
 │
 ├── connected  AND  last_data_received > 10 000 ms  AND  last_ping > 10 000 ms?
 │     YES → sendWsText("?\n", 2);  update _last_ping_time_ms
 │
 └── connected  AND  last_data_received > 30 000 ms?
       YES → esp_websocket_client_stop()
             state = disconnected;  server_status = "?";
             reset _last_data_received_ms, _last_ping_time_ms
```

| Minuteur | Seuil | Action |
|---|---|---|
| Vidage RX | 1 500 ms | Vide le tampon de ligne partielle pour éviter les messages partiels obsolètes |
| Ping CNC | 10 000 ms | Envoie une interrogation d'état GCode `?\n` pour maintenir le lien actif |
| Arrêt pour inactivité | 30 000 ms | Arrête le client WS ; passe à l'état déconnecté |

---

## Prise en charge du sous-protocole

Configuré via `ESP3DSettingIndex::esp3d_ws_client_subprotocol` ; il affecte l'en-tête de l'établissement de connexion HTTP Upgrade et le chemin de gestion des trames dans `onWebsocketEvent()` :

| Valeur | `Sec-WebSocket-Protocol` | Gestion des trames binaires |
|---|---|---|
| `none` (0) | Non envoyé | Ignoré |
| `webui_v3` (1) | `webui-v3` | Décodé comme flux d'octets → `feedIncomingByte()` |
| `esp3d_v1` (2) | `esp3d-v1` | Ignoré (trames texte uniquement) |
| `arduino` (3) | `arduino` | Ignoré (trames texte uniquement) |

Le chemin `webui_v3` permet la compatibilité avec le flux binaire machine WebUI v3 de FluidNC. Voir [websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md) pour la spécification complète du cadrage binaire (opcodes V1, disposition des messages).

---

## Prise en charge de TLS / WSS

Le champ hôte dans les paramètres accepte un préfixe de schéma facultatif :

| Valeur stockée | Transport | Validation du certificat |
|---|---|---|
| `192.168.1.100` | `ws://` en clair | — |
| `ws://192.168.1.100` | `ws://` en clair (préfixe supprimé) | — |
| `wss://192.168.1.100` | `wss://` chiffré | Ignorée (`skip_cert_common_name_check = true`) |

La validation du certificat est volontairement ignorée — les contrôleurs CNC situés sur un réseau local utilisent généralement des certificats auto-signés. La vérification complète de la CA figure dans le backlog ([features.md §9](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/features.md#9-implementation-backlog)).

---

## Organisation mémoire

Valeurs issues de `tasks_def.h` (variante pibot_pendant_v1_0 ; les autres cartes utilisent les mêmes valeurs par défaut) :

| Ressource | Taille | Allocation |
|---|---|---|
| `_buffer` (assemblage des lignes) | `ESP3D_WS_CLIENT_RX_BUFFER_SIZE + 1` = 1 025 B | `malloc()` dans `begin()` |
| `_chunk_queue` | 24 emplacements × `sizeof(WsChunk)` ≈ 3 120 B | `xQueueCreate()` dans `begin()` |
| `WsChunk.data` | `ESP3D_WS_CLIENT_CHUNK_MAX` = 128 B par emplacement | Dans le tampon de la file FreeRTOS |
| Deques RX / TX | Jusqu'à `ESP3D_WS_CLIENT_QUEUE_MAX_BYTES` = 2 048 B chacun | Deque `ESP3DClient` (tas) |
| Pile de la tâche RX | `ESP3D_WS_CLIENT_TASK_SIZE` = 8 192 B | Tâche FreeRTOS |
| Tampon interne WS de l'IDF | 2 048 B (`cfg.buffer_size`) | Interne au composant IDF |

**Éviction de la file RX :** lorsque `addRxData()` échoue (file pleine), le message le plus ancien est supprimé pour faire de la place ; le message entrant est réessayé une fois. Si la nouvelle tentative échoue également, le message entrant est supprimé avec `esp3d_log_e`. Il s'agit du même mécanisme de contre-pression que `bt_serial`, `bt_ble` et `usb_serial`. La boucle d'éviction appelle `ESP3DClient::deleteMsg()` sans `esp3dCommands.process()` — sans danger depuis le rappel d'événement comme depuis la tâche RX.

Pour le budget global de fragmentation du tas, voir [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md).

---

## Points d'intégration

### Clés de paramètres lues dans `begin()`

| `ESP3DSettingIndex` | Contenu |
|---|---|
| `esp3d_socket_client_on` | Octet d'activation/désactivation de la fonctionnalité |
| `esp3d_socket_client_address` | Chaîne d'hôte CNC (préfixe `ws://`/`wss://` facultatif) |
| `esp3d_socket_client_port` | Port CNC (uint32) |
| `esp3d_ws_client_path` | Chaîne de chemin WS (par défaut `/`) |
| `esp3d_ws_client_subprotocol` | Octet `ESP3DWebSocketSubprotocol` |

### Type de client, découverte et démarrage

- Type de client en sortie : `ESP3DClientType::websocket_client` (valeur `15`, `esp3d_client_types.h`). Balise `[ESP950]` : `WSOCK`.
- Découverte mDNS (écran Server scan / `[ESP455]`) : analyse **`_ws._tcp`** (nom de service court ; `_websocket._tcp` n'est pas utilisé). Le contrôleur doit annoncer `_ws._tcp` (port = son écouteur WebSocket) pour être trouvé. La version client socket TCP analyse `_telnet._tcp` à la place.
- Démarrage différé : même délai que le client TCP, `ESP3D_NETSERVICE_SOCKET_CLIENT_DEFER_MS` (`tasks_def.h`), appliqué dans `esp3d_network_services.cpp`.
- Le pair CNC doit exposer un point de terminaison WebSocket **texte** transportant le même flux G-code orienté lignes que le TCP brut (dépendant de FluidNC / du contrôleur).

### Valeur observable mise à jour

| `ESP3DValuesIndex` | Valeur | Quand |
|---|---|---|
| `server_status` | `"T"` | `WEBSOCKET_EVENT_CONNECTED` |
| `server_status` | `"?"` | Déconnexion / erreur / inactivité / `disconnect()` / `stopAutoConnect()` |

La sémantique complète des jetons (`"U"`, `"T"`, `"C"`, `"?"`, `"A"`) est documentée dans [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md).

### GCode Handler

Sur `WEBSOCKET_EVENT_CONNECTED` :
- `esp3dGcodeHandler.getInitCommand()` — chaîne d'initialisation propre au firmware (par ex. `$I\n` pour grbl/grblHAL).
- `esp3dGcodeHandler.resetStartupCommandsSent()` — relance la séquence de démarrage pour la nouvelle connexion.

`sendInitCommand()` met la chaîne d'initialisation en file sous forme d'`ESP3DMessage` dans la file TX. Elle est protégée par `_init_command_sent` afin de garantir qu'elle ne soit déclenchée qu'une seule fois par connexion WS.

---

## API publique

```cpp
// Lifecycle — called by ESP3DNetworkServices
bool begin();              // Read settings, allocate resources, start WS client + RX task
void end();                // Stop WS client, wait for RX task exit, free all resources

// Explicit connection control ([ESP134] ON / OFF)
bool connect();            // Clear _requires_explicit_connect, then call begin()
void disconnect();         // end() + server_status = "?"
void stopAutoConnect();    // end() + set _requires_explicit_connect = true

// Init command — sent once per connection
void sendInitCommand();    // Enqueue GCode init string in TX queue (guarded by _init_command_sent)

// Called from the RX task loop
void drainIncomingChunks(); // Dequeue WsChunks → feedIncomingByte() → RX queue
void handle();              // Dispatch one RX msg to commands; send one TX msg over WS

// GCode / command pipeline
void process(ESP3DMessage* msg); // Priority-aware enqueue into TX queue
void flush();                    // No-op — satisfies ESP3DClient interface contract

// State accessors
bool started();         // true after begin() succeeds, before end()
bool canSendData();     // started && state == connected && _ws_client != nullptr
bool isConnected();     // state == ESP3DWebsocketClientState::connected
bool isRunning();       // RX task loop is active
void resetTaskHandle(); // RX task calls this on exit: _xHandle = nullptr

const char* host();     // Configured CNC host (scheme-prefix stripped)
uint32_t    port();     // Configured CNC port
```

---

## Modèle de tâche et de concurrence

```
Core 0                              ESP3D_SOCKET_TASK_CORE (core 0)          IDF internal task
────────────────────────────        ──────────────────────────────────────    ──────────────────────────────────
networkTask                         esp3d_ws_client_rx_task                   esp_websocket_client_task
 └── ESP3DNetworkServices            └── drainIncomingChunks()                 └── TCP + RFC 6455 framing
       ├── begin()                         └── xQueueReceive(_chunk_queue)           └── WEBSOCKET_EVENT_*
       └── end()                           └── feedIncomingByte()                         └── esp3d_ws_cnc_ws_event_handler
                                     └── tickRxFlushAndPing()                                 ├── xQueueSend(WsChunk)
                                     └── handle()                                             └── feedIncomingByte()
                                           └── esp3dCommands.process(msg)                         (webui_v3 binary only)

Core 1 (LVGL)
──────────────────────────
tft_ui_task
 └── ESP3DValues::handle()
      └── UI callbacks on server_status change
```

**Mécanismes de sécurité des threads :**

| Ressource | Protection |
|---|---|
| `_rx_queue` (deque RX) | `pthread_mutex_t _rx_mutex` (via `ESP3DClient::setRxMutex()`) |
| `_tx_queue` (deque TX) | `pthread_mutex_t _tx_mutex` (via `ESP3DClient::setTxMutex()`) |
| `_chunk_queue` | File FreeRTOS — sûre pour les ISR par conception |
| `_buffer` / `_buffer_pos` | Écriture logique unique (tâche RX + rappel d'événement pour le binaire) — pas de mutex supplémentaire |
| Pointeur `_ws_client` | Vérifié contre les valeurs nulles avant chaque utilisation ; écrit uniquement sous la garde de `_started` |
| Énumération `_state` | Écrite depuis le rappel d'événement WS (tâche IDF) ; lue depuis la tâche RX — chargement sur un seul mot, aucune lecture partielle sur Xtensa |

> **Contrainte LVGL :** `esp3dCommands.process()` s'exécute sur la tâche RX, et non sur la tâche LVGL. Les commandes qui mettent à jour l'interface doivent utiliser `esp3dXValues.set_value()`. Le système d'observables transmet le résultat à la tâche LVGL via `ESP3DValues::handle()`. Les appels directs à `lv_obj_*` depuis la tâche RX sont interdits. Voir [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md).

---

## Modifications a14

- **Réponses propres envoyées immédiatement.** Les messages reçus passent par `processRxMsg()`, et `process()` appelle d'abord `sendOwnAnswer()` : une réponse longue à une commande reçue sur cette liaison (`[ESP400]`, `[ESP0]`, `[ESP740]`…) est écrite d'un coup au lieu de déborder la file TX. L'écriture dans le transport est factorisée dans `writeTxMsg()`, partagée avec le vidage TX de `handle()`.
- **Admission en cas de mémoire faible et lignes perdues.** Chaque ligne reçue passe d'abord par `rxAdmit()` (une ligne refusée est supprimée volontairement) ; les échecs d'allocation appellent `esp3d_rx_line_lost()`, et une ligne non envoyée au CNC appelle `esp3d_tx_line_lost()` (son `ok` n'arrivera jamais, S21). Voir [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md), « Lost Lines, Input Overflow and Resets ».
- **Une seule tâche RX pour le tampon de lignes (H3).** Les trames binaires (utiles uniquement pour le sous-protocole `webui-v3`, ignorées ailleurs) passent désormais par `_chunk_queue` comme les trames texte, si bien que `feedIncomingByte()` et le tampon de lignes ne sont touchés que par la tâche RX (`drainIncomingChunks`). L'alimentation directe des octets binaires depuis la tâche de pile `esp_websocket` était en concurrence avec le vidage et pouvait corrompre le tampon. `xQueueSend(..., 0)` est non bloquant et sans allocation ; lorsque la file est pleine, le reste de la trame est supprimé avec un journal.
- **Ping temps réel nu** (sans `\n`), comme pour le client socket (S20).
- Lorsque la file RX est pleine, le message le plus ancien est supprimé, jamais traité depuis cette tâche (même schéma que les autres clients).

## Gestion des erreurs

| Condition | Réponse |
|---|---|
| Fonctionnalité désactivée (`esp3d_socket_client_on` OFF) | `begin()` → `true` (aucune action volontaire) ; `server_status = "?"` |
| Aucun hôte ou port configuré | `begin()` → `true` (aucune action) ; `server_status = "?"` |
| `_requires_explicit_connect` défini | `begin()` → `true` (attend `connect()`) ; `server_status = "?"` |
| Erreur de lecture des paramètres | `begin()` → `false` ; erreur journalisée avec `esp3d_log_e` |
| `xQueueCreate()` échoue | `begin()` → `false` ; aucune fuite de ressources |
| `malloc(_buffer)` échoue | File libérée ; `begin()` → `false` |
| `esp_websocket_client_init()` retourne null | Ressources libérées ; `begin()` → `false` |
| `esp_websocket_client_start()` retourne une erreur | Client détruit, ressources libérées ; `begin()` → `false` |
| La création de la tâche échoue | Client arrêté + détruit, ressources libérées ; `begin()` → `false` |
| File `addRxData()` pleine | Message le plus ancien évacué ; une nouvelle tentative ; si la file est toujours pleine, le message entrant est rejeté (`esp3d_log_e`) |
| `sendWsText()` alors que la connexion n'est pas établie | Retourne `false` ; `handle()` supprime le message TX |
| File de fragments pleine dans le callback d'événement | Trame WS actuelle tronquée ; `esp3d_log_e` émis ; données partielles abandonnées |
| Aucune donnée CNC pendant 30 s | `esp_websocket_client_stop()` ; état → déconnecté ; `server_status = "?"` |
| Tâche RX toujours active après 2 s dans `end()` | `vTaskDelete(_xHandle)` ; `esp3d_log_e` émis — en dernier recours uniquement |
