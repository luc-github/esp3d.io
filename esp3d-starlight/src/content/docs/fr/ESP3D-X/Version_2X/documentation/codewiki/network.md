---
title: "Module Network & Web Services"
---

# Module Network & Web Services

## Introduction

Le module **Network & Web Services** est la couche de connectivité centrale du firmware du boîtier de commande Pibot CNC. Il gère l'ensemble du cycle de vie radio — de la mise en route matérielle bas niveau jusqu'aux services de niveau application qui permettent au boîtier de commande de dialoguer avec un contrôleur CNC, de servir une WebUI et de s'annoncer sur le réseau local.

Le module s'exécute dans une seule tâche FreeRTOS dédiée sur le **Core 0**, protégée par un mutex binaire. Tous les sous-services (serveur HTTP, serveurs WebSocket, mDNS, SSDP, authentification, NTP, notifications et transports CNC) ne sont démarrés **qu'après la mise en service complète de l'interface radio sélectionnée**, ce qui garantit une initialisation stable malgré les fortes contraintes de mémoire de l'ESP32.

### Responsabilités clés

| Responsabilité | Propriétaire |
|---|---|
| Machine à états du mode radio (WiFi / Bluetooth / désactivé) | `ESP3DNetwork` |
| Cycle de vie de la tâche FreeRTOS et mutex | `ESP3DXNetwork` / `networkTask` |
| Connexion WiFi STA, reconnexion, IP statique | `ESP3DWifiClient` |
| Mode provisioning AP WiFi | `ESP3DWifiClient` |
| Bluetooth Classic SPP (profil série) | `ESP3DBTSerialClient` |
| Bluetooth BLE (client GATT) | `ESP3DBTBleClient` |
| Serveur HTTP / HTTPS et gestionnaires REST | `ESP3DHttpService` |
| Serveur WebSocket — canal WebUI | `ESP3DWebUiService` |
| Serveur WebSocket — canal de données binaires | `ESP3DWsDataService` |
| Annonces et analyse mDNS / Bonjour | `ESP3DmDNS` |
| Découverte de périphériques SSDP / UPnP | `ESP3Dssdp` |
| Authentification par session | `ESP3DAuthenticationService` |
| Synchronisation de l'heure NTP | `TimeService` |
| Notifications push (Telegram, e-mail, etc.) | `ESP3DNotificationsService` |
| Transport CNC par socket TCP (style Telnet) | `ESP3DSocketClient` |
| Transport CNC WebSocket | `ESP3DWebsocketClient` |

---

## Architecture du module

```mermaid
graph TB
    subgraph "Core 0 · Tâche réseau"
        XNet["ESP3DXNetwork\nLanceur de tâche"]
        NT["networkTask\nTâche FreeRTOS"]
        SEM["xNetworkSemaphore\nMutex binaire"]
        NET["ESP3DNetwork\nOrchestrateur radio"]
        SVC["ESP3DNetworkServices\nGestionnaire de services"]
    end

    subgraph "Couche radio"
        WIFI["ESP3DWifiClient\nSTA + AP"]
        BTS["ESP3DBTSerialClient\nBluetooth SPP"]
        BLE["ESP3DBTBleClient\nBluetooth BLE"]
    end

    subgraph "Services applicatifs (WiFi uniquement)"
        HTTP["ESP3DHttpService\nServeur HTTP / HTTPS"]
        WSUI["ESP3DWebUiService\nWebSocket - WebUI"]
        WSDT["ESP3DWsDataService\nWebSocket - Données"]
        MDNS["ESP3DmDNS\nmDNS / Bonjour"]
        SSDP["ESP3Dssdp\nSSDP / UPnP"]
        AUTH["ESP3DAuthenticationService\nAuth de session"]
        NTP["TimeService\nNTP"]
        NOTIF["ESP3DNotificationsService\nNotifications push"]
    end

    subgraph "Transports CNC (démarrés par les services)"
        SC["ESP3DSocketClient\nSocket TCP brute"]
        WSC["ESP3DWebsocketClient\nClient WebSocket"]
    end

    XNet -->|"esp3d_task_create_pinned\nCore 0"| NT
    NT --> SEM
    NT -->|"begin / handle"| NET
    XNet -->|"handle"| NET
    NET --> WIFI
    NET --> BTS
    NET --> BLE
    NET -->|"quand le WiFi est prêt"| SVC
    SVC --> HTTP
    SVC --> WSUI
    SVC --> WSDT
    SVC --> MDNS
    SVC --> SSDP
    SVC --> AUTH
    SVC --> NTP
    SVC --> NOTIF
    SVC --> SC
    SVC --> WSC
```

---

## Composants principaux

### `ESP3DXNetwork` — Lanceur de tâches

**Files:** `main/modules/network/esp3d_x_network.h` / `esp3d_x_network.cpp`

`ESP3DXNetwork` est le point d'entrée appelé par [`ESP3DX::begin()`](Core_Platform_and_Infrastructure.md) lors de l'initialisation du firmware. Son seul rôle est de créer la tâche FreeRTOS `networkTask` épinglée à un cœur (pin-create), puis de déléguer tout le travail périodique à `ESP3DNetwork::handle()` via la boucle de la tâche.

```cpp
bool ESP3DXNetwork::begin() {
    // Pins networkTask to NETWORK_TASK_CORE (Core 0)
    BaseType_t res = esp3d_task_create_pinned(networkTask, "tftNetwork",
                                              STACKDEPTH, NULL,
                                              TASKPRIORITY, &xHandle, TASKCORE);
}
```

L'instance globale `esp3dXnetwork` est utilisée en interne par la boucle de la tâche. Aucun autre module ne l'appelle directement.

---

### `networkTask` — corps de la tâche FreeRTOS

**Fichier :** `main/modules/network/esp3d_x_network.cpp`

Il s'agit de la boucle principale de toute l'activité réseau. Elle s'exécute sur le **Core 0** et ne revient jamais.

```mermaid
flowchart TD
    A([Début de la tâche]) --> B[Créer xNetworkSemaphore]
    B --> C{WIFI_FEATURE?}
    C -->|Oui| D[esp_netif_init\nesp_event_loop_create_default]
    C -->|Non| E[esp3dNetwork.begin]
    D --> E
    E --> F{Boucle infinie}
    F --> G[Attendre 10 ms]
    G --> H[Prendre le mutex]
    H --> I[esp3dXnetwork.handle]
    I --> J[esp3dNetwork.handle\nesp3d_sensor.handle]
    J --> K[Libérer le mutex]
    K --> F
```

Le mutex (`xNetworkSemaphore`) sérialise les accès concurrents. Toute autre tâche qui appelle des API réseau doit d'abord acquérir ce sémaphore.

---

### `ESP3DNetwork` — Orchestrateur radio

**File:** `main/modules/network/esp3d_network.h`

`ESP3DNetwork` est un **singleton final** (`esp3dNetwork`) qui possède la machine à états des modes radio. Il sélectionne le back-end radio actif et gère toutes les transitions de mode.

#### Enumération des modes radio

```mermaid
stateDiagram-v2
    [*] --> off : begin() / default
    off --> wifi_sta : setMode(wifi_sta)
    off --> wifi_ap : setMode(wifi_ap)
    off --> wifi_ap_config : setMode(wifi_ap_config)
    off --> wifi_ap_limited : setMode(wifi_ap_limited)
    off --> bluetooth_serial : setMode(bluetooth_serial)
    off --> bluetooth_ble : setMode(bluetooth_ble)
    off --> none : setMode(none)

    wifi_sta --> off : setMode(off)
    wifi_ap --> off : setMode(off)
    wifi_ap_config --> off : setMode(off)
    wifi_ap_limited --> off : setMode(off)
    bluetooth_serial --> off : setMode(off)
    bluetooth_ble --> off : setMode(off)
    none --> off : setMode(off)

    wifi_sta --> wifi_ap : mode change
    bluetooth_serial --> bluetooth_ble : mode change
```

| `ESP3DRadioMode` | Valeur | Description |
|---|---|---|
| `off` | 0 | Radio désactivée |
| `wifi_sta` | 1 | Station WiFi — se connecte à un AP existant |
| `wifi_ap` | 2 | Point d'accès WiFi — héberge son propre réseau |
| `wifi_ap_config` | 3 | Configuration de l'AP WiFi / portail captif |
| `bluetooth_serial` | 4 | Bluetooth Classic (profil SPP) |
| `bluetooth_ble` | 5 | Bluetooth Low Energy (GATT) |
| `wifi_ap_limited` | 6 | AP WiFi avec des fonctionnalités limitées |
| `none` | 7 | Radio initialisée mais inactive |

**Validation au démarrage (a14) :** un mode radio lu depuis la NVS qui n'est pas une valeur valide (par exemple 255, enregistré par `[ESP110]WIFI-STA` avant la validation du réglage) est remplacé par la valeur par défaut au lieu de laisser la radio dans un état indéfini.

**Retour en STA depuis le repli de configuration (`[ESP109]`, a14) :** lorsqu'un démarrage en `wifi_sta` échoue et que l'AP de configuration (`wifi_ap_config`) est démarrée en repli, `_in_sta_fallback` est positionné (et `"Waiting for STA network"` est envoyé à tous les clients lorsque le réglage `esp3d_sta_fallback_retry` est activé). Toutes les 2 minutes (`STA_FALLBACK_RETRY_INTERVAL_MS`), `handleStaFallbackRetry()`, sur la tâche réseau, recherche le SSID STA configuré (bloquant, environ 2 s, filtré sur ce SSID afin qu'aucune liste d'AP ne soit conservée en RAM), en mode APSTA pour que l'AP continue de fonctionner. Lorsque le SSID est visible, elle envoie `"STA network found, reconnecting"` et appelle `setMode(wifi_sta)` ; si cette tentative échoue, `setMode()` revient à l'AP de configuration comme au démarrage. La nouvelle tentative est ignorée lorsqu'une station utilise l'AP de configuration (une analyse change de canal), lorsqu'une autre analyse est en cours (l'écran WiFi Scan et `[ESP410]` passent eux-mêmes en APSTA), lorsque le réglage est désactivé, ou lorsque le mode radio enregistré n'est pas `wifi_sta`. Tout autre changement de mode efface `_in_sta_fallback`.

> ⚠️ **Exclusion mutuelle :** le WiFi et le Bluetooth ne peuvent pas fonctionner simultanément sur ce matériel (pas de PSRAM). `cmake/sanity_check.cmake` l'impose à la compilation. Voir [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md).

#### Méthodes clés

| Méthode | Description |
|---|---|
| `begin()` | Lit le mode depuis les réglages NVS et démarre le back-end radio configuré |
| `handle()` | Appelée toutes les 10 ms — interroge le transport actif et déclenche les mises à jour des services |
| `end()` | Arrête tous les services actifs et la radio |
| `setMode(mode, restart)` | Changement de mode synchrone ; arrête le mode actuel et démarre le nouveau |
| `setModeAsync(mode)` | Publie un changement de mode pour une exécution au prochain tick de `handle()` (sûr depuis les callbacks). `_async_radio_mode` est un `std::atomic`, consommé avec `exchange(none)`, de sorte qu'une requête publiée pendant que `handle()` consomme la précédente n'est jamais perdue (a14) |
| `radioIsCncLink()` (statique, a14) | `true` lorsque le client de sortie CNC passe par la radio (client socket / WebSocket, série BT / BLE). Ce n'est que dans ce cas que les couches radio (WiFi, réseau, services réseau) peuvent écrire `connection_status` / `server_status` ; avec une sortie série / UART Ext / USB, la radio sert à l'accès distant ou au débogage et ces valeurs appartiennent au transport CNC. Les écritures des couches radio passent par `setCncLinkStatus()` |
| `getLocalIp()` | Renvoie `ESP3DIpInfos` (IP + DNS) pour l'interface STA active |
| `getBTMac()` | Renvoie la chaîne d'adresse MAC Bluetooth |

---

### `ESP3DNetworkServices` — gestionnaire de services

**Fichier :** `main/modules/network/esp3d_network_services.h`

`ESP3DNetworkServices` démarre tous les services de niveau application une fois la pile WiFi prête. Il utilise un **démarrage différé** avec des échéances absolues pour absorber le délai d'acquisition de l'IP WiFi et éviter une interrogation trop rapprochée.

```mermaid
sequenceDiagram
    participant NET as ESP3DNetwork
    participant SVC as ESP3DNetworkServices
    participant AUTH as Authentification
    participant HTTP as Service HTTP
    participant WS as Services WebSocket
    participant MDNS as mDNS
    participant SSDP as SSDP
    participant NTP as Service d'heure
    participant NOTIF as Notifications

    NET->>SVC: begin() [après acquisition de l'IP]
    SVC->>AUTH: begin()
    SVC->>HTTP: begin()
    HTTP->>WS: enregistrer les gestionnaires WebSocket
    SVC->>NTP: begin()
    SVC->>NOTIF: begin()
    Note over SVC,MDNS: Différé ~500 ms (évite une condition de concurrence lwIP)
    SVC-->>MDNS: begin() [après l'échéance]
    Note over SVC,SSDP: Différé ~500 ms
    SVC-->>SSDP: begin() [après l'échéance]
    Note over SVC: Client Socket / WS démarré\nsi la fonctionnalité SOCKET_CLIENT / WS_CLIENT est activée
    SVC-->>SVC: SocketClient / WsClient begin()
```

L'état de démarrage différé est suivi pour chaque service au moyen d'indicateurs booléens et d'horodatages `int64_t` de date limite :

```cpp
// Excerpt from ESP3DNetworkServices private members
bool _mdns_defer_pending;
std::int64_t _mdns_defer_deadline_ms;
bool _ssdp_defer_pending;
std::int64_t _ssdp_defer_deadline_ms;
#if ESP3D_SOCKET_CLIENT_FEATURE
bool _socket_client_defer_pending;
std::int64_t _socket_client_defer_deadline_ms;
#endif
```

> ℹ️ `esp3dNetworkServices` n'est instancié que lorsque `ESP3D_WIFI_FEATURE` est activé.

---

## Sous-module WiFi

**Fichiers :** `main/modules/wifi/esp3d_wifi_client.h`, `esp3d_wifi_sta.cpp`, `esp3d_wifi_ap.cpp`

`ESP3DWifiClient` (global `esp3dWifiClient`) gère les deux netifs STA et AP via le pilote WiFi de l'ESP-IDF. Un seul groupe d'événements FreeRTOS (`_s_wifi_event_group`) synchronise l'état de la connexion avec la tâche réseau.

### Flux de connexion WiFi STA

```mermaid
sequenceDiagram
    participant NW as ESP3DNetwork
    participant WC as ESP3DWifiClient
    participant EVT as wifi_sta_event_handler
    participant VAL as ESP3DValues

    NW->>WC: connect()
    WC->>WC: esp_wifi_start()
    EVT-->>VAL: connection_status = "T"
    EVT->>WC: esp_wifi_connect()
    alt IP obtenue (IP_EVENT_STA_GOT_IP)
        EVT-->>VAL: connection_status = "C"
        EVT->>WC: Définir WIFI_CONNECTED_BIT
        WC-->>NW: connect() renvoie true
        NW->>NW: esp3dNetworkServices.begin()
    else Échec d'authentification (mot de passe incorrect)
        EVT-->>VAL: connection_status = "A"
        EVT->>WC: disableAutoReconnect()
        EVT->>WC: Définir WIFI_FAIL_BIT
        WC-->>NW: connect() renvoie false
    else Déconnexion / nouvelle tentative
        EVT-->>VAL: connection_status = "?"
        EVT->>WC: esp_wifi_connect() [boucle de nouvelle tentative]
    else Nombre maximal de tentatives dépassé
        EVT->>WC: Définir WIFI_FAIL_BIT
        WC-->>NW: connect() renvoie false
    end
```

### Valeurs de l'état de connexion

Publié dans [`ESP3DValues`](Core_Platform_and_Infrastructure.md) (`ESP3DValuesIndex::connection_status`) et consommé par la couche UI (voir [UI Framework & Screens](UI_Framework_and_Screens.md)). Depuis a14, les couches WiFi et réseau l'écrivent (ainsi que `server_status`) uniquement lorsque le radio constitue le lien CNC (`ESP3DNetwork::radioIsCncLink()`) ; sinon, ce sont les deux valeurs du transport CNC qui font foi.

| Valeur | Signification | Déclencheur |
|---|---|---|
| `"U"` | Non connecté — aucun radio actif | `ESP3DNetwork::startNoRadioMode()` |
| `"T"` | Tentative — connexion STA en cours | gestionnaire `WIFI_EVENT_STA_START` |
| `"C"` | Connecté — IP acquise, services en cours d'exécution | gestionnaire `IP_EVENT_STA_GOT_IP` |
| `"?"` | Inconnu / perdu — nouvelle tentative ou expiration du délai | `WIFI_EVENT_STA_DISCONNECTED` / `IP_EVENT_STA_LOST_IP` |
| `"A"` | Échec d'authentification — mot de passe incorrect, aucune nouvelle tentative | `WIFI_REASON_AUTH_FAIL` / `WIFI_REASON_4WAY_HANDSHAKE_TIMEOUT` |

### Logique de reconnexion automatique

```mermaid
flowchart LR
    A[Événement DISCONNECTED] --> B{Raison ?}
    B -->|AUTH_FAIL ou\n4WAY_TIMEOUT| C[disableAutoReconnect\nstatus = A\nDéfinir FAIL_BIT]
    B -->|autre| D{autoReconnect\ndésactivé ?}
    D -->|oui| E[Rester déconnecté\nstatus = ?]
    D -->|non| F{retry_num <\nMAX_RETRY ?}
    F -->|oui| G[esp_wifi_connect\nretry_num++]
    F -->|non| H[Définir FAIL_BIT\nstatus = ?\nretry_num = 0]
```

`disableAutoReconnect()` est également défini par `userDisconnect()` (déconnexion initiée par l'utilisateur via l'interface). Il est remis à zéro à chaque événement `WIFI_EVENT_STA_START` afin que les changements de mode explicites et les redémarrages fonctionnent normalement.

### `ESP3DIpInfos` Structure

```cpp
struct ESP3DIpInfos {
    esp_netif_ip_info_t ip_info;    // IP / netmask / gateway
    esp_netif_dns_info_t dns_info;  // Primary DNS
};
```

Renseignée par `ESP3DWifiClient::getLocalIp()` et utilisée par le service HTTP, mDNS et SSDP.

---

## Sous-modules Bluetooth

> ⚠️ WiFi et Bluetooth sont **mutuellement exclusifs** sur cette plateforme. Le système de build CMake interdit de les activer simultanément.

### Bluetooth Classic SPP — `ESP3DBTSerialClient`

**Fichiers :** `main/modules/bt_serial/`  
Voir [Transports de communication](Communication_Transports.md) pour le détail complet des transports.

Le client implémente une machine à quatre états et partage les schémas de commande d'initialisation / de reconnexion automatique communs à tous les transports CNC :

```mermaid
stateDiagram-v2
    [*] --> DISCONNECTED
    DISCONNECTED --> CONNECTING : connect()
    CONNECTING --> STABILIZING : SPP_OPEN_EVT
    STABILIZING --> CONNECTED : délai de stabilisation (500 ms)
    CONNECTED --> DISCONNECTED : SPP_CLOSE_EVT / erreur
    CONNECTING --> DISCONNECTED : AUTH_FAIL / expiration du délai
```

Détails clés de l'implémentation :
- `sendInitCommand()` envoyé une seule fois après la transition `STABILIZING → CONNECTED`
- Tampon d'assemblage de lignes RX avec un délai de vidange de 1 500 ms (identique à la série UART)
- Limitation à 5 000 ms des tentatives de commande d'init
- Protection `pthread_mutex_t` pour la file TX, la file RX, le tampon RX et l'état de la connexion

### Bluetooth BLE — `ESP3DBTBleClient`

**Fichiers :** `main/modules/bt_ble/` Voir [Communication Transports](Communication_Transports.md) pour le détail complet des transports.

- Met en œuvre GATTC (client) pour se connecter à un contrôleur CNC diffusant un service UART-over-BLE
- Négociation de la MTU (23 octets par défaut, 247 octets maximum pour les modules BTT)
- Schéma de reconnexion automatique et protocole de commande d'init identiques à ceux de la série BT

---

## HTTP Service

**Files:** `main/modules/http/`

`ESP3DHttpService` (globale `esp3dHttpService`) est un serveur basé sur `httpd` d'ESP-IDF qui sert l'interface web intégrée, expose l'interface de commandes REST et héberge les mises à niveau WebSocket pour les canaux d'interface et de données.

### Gestionnaires d'URL enregistrés

| Chemin | Méthode(s) | Description |
|---|---|---|
| `/` | GET | Redirection de la racine vers l'index de l'interface web |
| `/command` | GET / POST | Exécution de commandes ESP3D |
| `/config` | GET | Export de la configuration JSON |
| `/login` | POST | Connexion de session (auth activée) |
| `/files` | GET / POST | Navigation et téléversement dans le système de fichiers flash |
| `/sdfiles` | GET / POST | Navigation et téléversement sur la carte SD |
| `/updatefw` | POST | Mise à jour OTA du firmware / de la partition brute |
| `/description.xml` | GET | Schéma SSDP UPnP (SSDP activé) |
| `/favicon.ico` | GET | Favicon du navigateur |
| `/ws` | WS Upgrade | WebSocket — canal WebUI |
| `/wsdata` | WS Upgrade | WebSocket — canal de données binaires |
| `/webdav/*` | Verbes DAV | Accès aux fichiers WebDAV (WebDAV activé) |
| `/snap` | GET | Capture de la caméra (caméra activée) |

### Contextes de téléversement de fichiers

Les téléversements multi-parties sont acheminés via des structures `PostUploadContext` — une par destination de téléversement — ce qui permet à chaque destination de fournir son propre écrivain et son gestionnaire de fin de traitement :

```cpp
struct PostUploadContext {
    esp_err_t (*writeFn)(const uint8_t *data, size_t datasize,
                         ESP3DUploadState state, const char *filename,
                         size_t filesize);
    esp_err_t (*nextHandler)(httpd_req_t *req);
    uint packetReadSize;
    uint packetWriteSize;
    std::list<std::pair<std::string, std::string>> args;
};
```

Destinations d'envoi : système de fichiers flash, carte SD, firmware OTA, partition brute (`ui_resources`, etc.).

### Cache PSRAM de WebUI

Lorsque la PSRAM est disponible, `ESP3DWebUiPsramCache` précharge les fichiers WebUI depuis la flash vers la PSRAM pour un service HTTP plus rapide. Une variante compressée `.gz` est préférée au fichier brut lorsque les deux existent. Depuis a14, elle est protégée par un mutex, reconstruite avant `httpd_start()`, et des entrées individuelles peuvent être supprimées avec `invalidate(path)` ; voir [http_service.md](http_service.md).

```mermaid
flowchart LR
    A["HTTP GET /index.html"] --> B{Entrée de cache\nen PSRAM ?}
    B -->|oui| C[Servir directement\ndepuis la PSRAM]
    B -->|non| D[Diffuser depuis le\nsystème de fichiers flash]
```

Le cache est reconstruit au démarrage du service et après les écritures en flash (téléversements, WebDAV) ; `invalidate()` supprime une entrée obsolète (téléversement WebSocket, `preferences.json`).

---

## WebSocket Services

**Files:** `main/modules/websocket_server/`

Deux services WebSocket sont enregistrés comme gestionnaires sur le serveur HTTP, différenciés par chemin.

### `ESP3DWebUiService` — WebUI Channel (`/ws`)

Hérite de `ESP3DWsService`. Gère le canal de commandes/statuts en temps réel consommé par l'interface de navigateur intégrée :
- Envoie des notifications JSON aux clients WebUI connectés via `pushNotification()`
- Traite les commandes ESP3D au format texte de la chaîne navigateur → CNC
- Valide les sessions d'authentification à l'ouverture du WebSocket

### `ESP3DWsDataService` — Canal de données binaires (`/wsdata`)

Hérite de `ESP3DWsService`. Implémente le protocole binaire V1 pour les transferts de fichiers :

```mermaid
sequenceDiagram
    participant C as WS Client
    participant S as ESP3DWsDataService

    C->>S: STATUS_REQUEST (binary frame)
    S->>C: Status frame

    C->>S: UPLOAD_START + filename + size
    loop per packet
        S->>C: UPLOAD_PACKET_ACK (packet_id)
        C->>S: UPLOAD_PACKET (payload)
    end
    C->>S: UPLOAD_END
    S->>C: UPLOAD_ACK

    C->>S: DOWNLOAD_START + path
    loop per packet
        S->>C: DOWNLOAD_PACKET (payload)
        C->>S: DOWNLOAD_PACKET_ACK
    end
    S->>C: DOWNLOAD_END
    C->>S: DOWNLOAD_END_ACK
```

Chaque client connecté est suivi par `ESP3DWebSocketInfos` :

```cpp
struct ESP3DWebSocketInfos {
    int socket_id;
    struct sockaddr_storage source_addr;
    char *buffer;
    uint buf_position;
    char session_id[25];   // populated when ESP3D_AUTHENTICATION_FEATURE is ON
};
```

Pour la spécification complète du protocole binaire, voir [`esp3d.io/esp3d-starlight/docs/specs/websockets_protocol_V1.md`](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md).

---

## Services de découverte

### mDNS — `ESP3DmDNS`

**Fichier :** `main/modules/mdns/esp3d_mdns.h`

Enregistre le boîtier de commande sur le réseau local sous le nom d'hôte configuré et annonce tous les services actifs sous forme d'enregistrements TXT mDNS. Fournit également une API de scan utilisée par le [`server_scan_screen`](UI_Framework_and_Screens.md) pour découvrir les appareils ESP3D à proximité.

```mermaid
sequenceDiagram
    participant SVC as ESP3DNetworkServices
    participant DNS as ESP3DmDNS
    participant NET as Réseau local

    SVC->>DNS: begin() [différé ~500 ms après l'IP]
    DNS->>DNS: mdns_init()
    DNS->>DNS: registerDeviceInfoService()
    DNS->>DNS: registerAnnouncedServices()
    DNS->>NET: Annonce _http._tcp, _esp3d._tcp, _device-info._tcp
    loop handle() à chaque cycle
        DNS->>DNS: refreshAnnouncements() [si nécessaire]
    end
```

Key methods:

| Méthode | Description |
|---|---|
| `begin()` | Initialise mDNS et enregistre tous les services |
| `refreshAnnouncements()` | Ré-enregistre après un redémarrage du service |
| `servicesScan(service, proto)` | Recherche les pairs `_esp3d._tcp` |
| `getRecord(pos)` | Retourne un résultat de scan par index |
| `freeServiceScan()` | Libère la mémoire des résultats de scan |

Pour la référence complète de l'enregistrement TXT, voir [`docs/features/mdns.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/mdns.md).

### SSDP — `ESP3Dssdp`

**Files:** `main/modules/ssdp/esp3d_ssdp.h`, `components/SSDP_IDF/`

Implémente le protocole UPnP Simple Service Discovery Protocol. Répond aux paquets UDP multicast M-SEARCH sur `239.255.255.255:1900` et sert la description XML de l'appareil via le point de terminaison HTTP `/description.xml`.

La tâche SSDP est configurée via `ssdp_config_t` avec des champs pour l'UUID UPnP, le nom amical, le modèle, le fabricant, l'URL de présentation et les descriptions de service.

> ⚠️ **Contrainte de build :** `SSDP_SERVICE` est **interdit** lorsque `SOCKET_CLIENT_SERVICE` est activé. Voir `cmake/sanity_check.cmake` et [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md).

---

## Service d'authentification

**Files:** `main/modules/authentication/`

`ESP3DAuthenticationService` gère l'authentification par session pour tous les clients connectés (HTTP, WebSocket, serveur socket).

### Enregistrement de session

```cpp
struct ESP3DAuthenticationRecord {
    ESP3DAuthenticationLevel level;  // guest | user | admin
    int socket_id;
    ESP3DClientType client_type;     // http | ws_webui | ws_data | socket_server
    char session_id[25];
    int64_t last_time;               // last activity timestamp (ms)
};
```

### Cycle de vie des sessions

```mermaid
flowchart TD
    A[Le client se connecte] --> B["create_session_id\n(source_addr + socket_id)"]
    B --> C[createRecord\nlevel = guest]
    C --> D{"POST de connexion\navec mot de passe"}
    D -->|mot de passe admin| E[updateRecord\nlevel = admin]
    D -->|mot de passe utilisateur| F[updateRecord\nlevel = user]
    D -->|incorrect| G[Retourne 403 / non authentifié]
    E & F --> H{"handle() périodique"}
    H --> I[purgeExpiredSessions\nselon le réglage session_timeout]
    H --> J[Le client se déconnecte]
    J --> K["clearSession\n(socket_id + client_type)"]
```

Les sessions sont protégées par `pthread_mutex_t _sessions_mutex` car la liste est accédée simultanément par les threads workers d'httpd, la tâche du serveur socket, le service WebSocket et `handle()`.

Pour les flux d'authentification détaillés, voir [`docs/architecture/authentication_lifecycle.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md).

---

## Service d'heure

**File:** `main/modules/time/esp3d_time_service.h`

`TimeService` (global `esp3dTimeService`) configure la synchronisation SNTP de lwIP et gère l'horloge de l'appareil. Prend en charge jusqu'à `CONFIG_LWIP_SNTP_MAX_SERVERS` serveurs NTP et une chaîne de fuseau horaire POSIX configurable.

```mermaid
sequenceDiagram
    participant SVC as ESP3DNetworkServices
    participant TS as TimeService
    participant SNTP as lwIP SNTP

    SVC->>TS: begin()
    TS->>TS: updateTimeZone(fromsettings=true)
    TS->>SNTP: esp_sntp_init() + server list
    SNTP-->>TS: time synced (async callback)
    loop handle() periodically
        TS->>TS: getCurrentTime()
    end
```

---

## Service de notifications

**Fichier :** `main/modules/notifications/esp3d_notifications_service.h`

`ESP3DNotificationsService` abstracte plusieurs services de notification push derrière une interface unique `sendMSG(title, message)`. Le fournisseur actif est sélectionné à partir des réglages lors de `begin()`.

| Classe de fournisseur | Canal |
|---|---|
| `TelegramProvider` | Telegram Bot API |
| `EmailNotificationProvider` | E-mail SMTP |
| `IFTTTProvider` | IFTTT Webhooks |
| `PushoverProvider` | Pushover |
| `HomeAssistantProvider` | Home Assistant REST |
| `WhatsAppProvider` | WhatsApp Business API |

L'auto-notification à la connexion est contrôlée par l'indicateur `_autonotification`, réglable via le gestionnaire de commandes HTTP.

Pour les détails d'architecture, voir [`docs/architecture/notifications_system.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/notifications_system.md).

---

## Transports réseau CNC

Ces transports sont démarrés par `ESP3DNetworkServices` lorsque le boîtier de commande est configuré pour atteindre le contrôleur CNC via WiFi. Un seul peut être actif à la fois.

### Client de socket TCP — `ESP3DSocketClient`

**Fichier :** `main/modules/socket_client/esp3d_socket_client.h`  
Voir [Transports de communication](Communication_Transports.md) pour le détail complet. Voir aussi [`docs/architecture/socket_client.md`](socket_client.md).

```mermaid
flowchart LR
    A[begin] --> B[Création de la tâche RX]
    B --> C{Connecté ?}
    C -->|non| D["connectToServer()\nnon bloquant"]
    D --> E[Backoff de nouvelle tentative de 5 s]
    E --> C
    C -->|oui| F["sendInitCommand()\n$I + saut de ligne"]
    F --> G[Boucle readSocket]
    G --> H{Données reçues ?}
    H -->|oui| I[pushMsgToRxQueue]
    H -->|non| J{"Inactif > intervalle\nde ping ?"}
    J -->|oui| K["Envoyer un ping ?"]
    K --> G
    J -->|non| G
```

Notable features:
- Boucle de nouvelle tentative auto-réparatrice dans la tâche RX (aucune supervision externe nécessaire)
- `stopAutoConnect()` empêche la reconnexion lorsque le SSID/le mot de passe WiFi change
- Compteur de backoff pour les erreurs ECONNRESET consécutives afin de laisser au serveur Telnet le temps de supprimer les sessions obsolètes
- Indicateur `_requires_explicit_connect` qui conditionne le démarrage automatique

### WebSocket CNC Client — `ESP3DWebsocketClient`

**Fichier :** `main/modules/websocket_client/esp3d_websocket_client.h` Voir [Communication Transports](Communication_Transports.md) pour plus de détails.

- Se connecte à un point de terminaison WebSocket sur le contrôleur CNC (hôte, port et chemin configurables)
- Utilise le composant IDF `esp_websocket_client` avec un sous-protocole configurable
- La file interne `_chunk_queue` fait le lien en toute sécurité entre le callback d'événement IDF et la tâche RX
- Partage les mêmes schémas de commande d'initialisation (`$I\n`) et de ping d'inactivité que le client socket
- `stopAutoConnect()` / l'indicateur `_requires_explicit_connect` reproduit l'API du client socket

> ⚠️ **Contrainte de compilation :** `WS_CLIENT_SERVICE` et `SOCKET_CLIENT_SERVICE` ne peuvent pas coexister avec `WEBUI_SERVER`, `WS_SERVER_SERVICE` ou `SSDP_SERVICE`. Voir `cmake/sanity_check.cmake`.

---

## Flux de données

### UI → Réseau → CNC (chemin de commande)

```mermaid
sequenceDiagram
    participant UI as UI Screen\n(LVGL · Core 1)
    participant CMD as ESP3DCommands
    participant GH as GCodeHostService\n(Core 0)
    participant TR as Active Transport\n(Serial / BT / Socket / WS)
    participant CNC as CNC Controller

    UI->>CMD: dispatchCommand(gcode)
    CMD->>GH: enqueue (normal / high priority)
    GH->>TR: process(ESP3DMessage)
    TR->>CNC: raw bytes over transport
    CNC-->>TR: response line
    TR->>CMD: pushMsgToRxQueue → dispatchResponse
    CMD->>UI: update ESP3DValues\n(position, status, …)
```

Pour la machine à états complète de l'hôte GCode et les détails de contrôle de flux, voir :
- [`docs/architecture/gcode_host_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md)
- [`docs/architecture/gcode_host_streaming_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md)

### Séquence de démarrage des services réseau

```mermaid
sequenceDiagram
    participant MAIN as main.cpp / app_main
    participant XN as ESP3DXNetwork
    participant NT as networkTask (cœur 0)
    participant NET as ESP3DNetwork
    participant NSVC as ESP3DNetworkServices
    participant SVC as Services individuels

    MAIN->>XN: begin()
    XN->>NT: esp3d_task_create_pinned (Core 0)
    NT->>NT: Créer xNetworkSemaphore
    NT->>NT: esp_netif_init + event_loop_create
    NT->>NET: begin()
    NET->>NET: Lire le mode depuis NVS
    NET->>NET: startWifiStaMode() [ou BT / AP …]
    Note over NET: WiFi STA se connecte, IP acquise
    NET->>NSVC: begin()
    NSVC->>SVC: AUTH begin()
    NSVC->>SVC: HTTP begin()
    NSVC->>SVC: NTP begin()
    NSVC->>SVC: Notifications begin()
    Note over NSVC: ~500 ms différé
    NSVC-->>SVC: mDNS begin()
    NSVC-->>SVC: SSDP begin()
    Note over NSVC: différé si la fonctionnalité SOCKET/WS CLIENT
    NSVC-->>SVC: SocketClient / WsClient begin()
    loop Toutes les 10 ms
        NT->>NET: handle()
        NET->>NSVC: handle()
        NSVC->>SVC: handle() de chaque service actif
    end
```

---

## Diagramme d'interaction des composants

```mermaid
graph LR
    subgraph "Core Platform"
        SETTINGS["ESP3DSettings\nNVS"]
        VALUES["ESP3DValues\nObservable"]
        CMDS["ESP3DCommands\nDispatcher"]
    end

    subgraph "Network Module"
        NET["ESP3DNetwork"]
        NSVC["ESP3DNetworkServices"]
    end

    subgraph "UI Layer (Core 1)"
        UI["UIManager\nScreens"]
        SSCAN["WiFi / BT / Server\nScan Screens"]
        SSET["Settings Screen"]
    end

    subgraph "CNC Integration"
        GH["GCodeHostService"]
        HANDLER["GCodeHandlerService\nFluidNC / grbl / grblHAL"]
    end

    SETTINGS -->|"reads mode / SSID / credentials"| NET
    NET -->|"writes connection_status"| VALUES
    VALUES -->|"notifies"| UI
    SSCAN -->|"setModeAsync()"| NET
    SSET -->|"setModeAsync()"| NET
    CMDS <-->|"ESP3DMessage"| NET
    NET <-->|"transport"| GH
    GH <-->|"parsed responses"| HANDLER
    HANDLER -->|"writes positions / status"| VALUES
```

---

## Configuration de la compilation

Le module réseau est entièrement conditionné par des fonctionnalités. Les options sont définies dans `CMakeLists.txt` et validées dans `cmake/sanity_check.cmake`.

### Indicateurs de fonctionnalités

| Option CMake | Macro de garde | Effet |
|---|---|---|
| `WIFI_FEATURE` | `ESP3D_WIFI_FEATURE` | WiFi, HTTP, serveur WebSocket, mDNS, SSDP |
| `BT_SERIAL_FEATURE` | `ESP3D_BT_SERIAL_FEATURE` | Transport Bluetooth Classic SPP |
| `BT_BLE_FEATURE` | `ESP3D_BT_BLE_FEATURE` | Transport Bluetooth BLE (GATT) |
| `SOCKET_CLIENT_SERVICE` | `ESP3D_SOCKET_CLIENT_FEATURE` | Transport CNC par socket TCP |
| `WS_CLIENT_SERVICE` | `ESP3D_WS_CLIENT_SERVICE_FEATURE` | Transport CNC WebSocket |
| `WEBUI_SERVER` | `ESP3D_WEBUI_SERVER_FEATURE` | Canal WebSocket WebUI intégré |
| `WS_SERVER_SERVICE` | `ESP3D_WS_SERVER_SERVICE_FEATURE` | Canal WebSocket de données binaires |
| `SSDP_SERVICE` | `ESP3D_SSDP_FEATURE` | Découverte SSDP / UPnP |
| `MDNS_FEATURE` | `ESP3D_MDNS_FEATURE` | mDNS / Bonjour |
| `AUTHENTICATION_FEATURE` | `ESP3D_AUTHENTICATION_FEATURE` | Authentification par session |
| `HTTPS_FEATURE` | `ESP3D_HTTPS_FEATURE` | TLS / HTTPS (nécessite certificat + clé) |
| `NOTIFICATIONS_FEATURE` | `ESP3D_NOTIFICATIONS_FEATURE` | Notifications push |

### Matrice de compatibilité SKU

| Scénario | `SOCKET_CLIENT` | `WEBUI_SERVER` | `SSDP` | `WS_SERVER` |
|---|:---:|:---:|:---:|:---:|
| CNC série / USB + télécommande WiFi (**par défaut**) | OFF | ✅ ON | ✅ ON | ✅ ON |
| CNC WiFi uniquement (client socket) | ✅ ON | ❌ OFF | ❌ OFF | ❌ OFF |
| CNC Bluetooth | OFF | OFF | OFF | OFF |

> 🔴 `sanity_check.cmake` interrompt la compilation si des combinaisons interdites sont détectées.  
> Table de compatibilité complète : [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md).

### Budget mémoire

WiFi nécessite environ **~200 KB de DRAM** à l'exécution, ne laissant très peu de place pour le reste du système :

| Configuration | Tas disponible (approx.) |
|---|---|
| WiFi actif (STA + services) | ~75 KB |
| Bluetooth actif | ~10 KB |
| WiFi + HTTP + WebSocket + mDNS | < 50 KB |

Vérifiez toujours `esp_get_minimum_free_heap_size()` dans les journaux de démarrage après avoir activé de nouveaux services.  
Voir [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) pour la procédure complète de fragmentation, en particulier la sous-section *CNC série + télécommande WiFi — procédure de fragmentation*.

---

## Documentation associée

| Document | Description |
|---|---|
| [Transports de communication](Communication_Transports.md) | Transports série, série USB, BT Serial, BT BLE, Socket, WebSocket |
| [Intégration du firmware CNC](CNC_Firmware_Integration.md) | Service hôte GCode, contrôle de flux, analyseurs spécifiques au firmware |
| [Plateforme de base et infrastructure](Core_Platform_and_Infrastructure.md) | ESP3DValues, ESP3DSettings, ESP3DCommands |
| [Framework UI et écrans](UI_Framework_and_Screens.md) | UIManager, transitions d'écran, écrans de scan WiFi/BT/serveur |
| [`docs/architecture/connection_management.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | Cycle de vie de la connexion et séquence d'initialisation partagée entre les transports |
| [`esp3d.io/esp3d-starlight/docs/specs/websockets_protocol_V1.md`](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md) | Référence du protocole binaire WebSocket V1 |
| [`docs/architecture/authentication_lifecycle.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md) | Cycle de vie détaillé de l'authentification par session |
| [`docs/architecture/notifications_system.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/notifications_system.md) | Architecture du service de notifications |
| [`docs/architecture/socket_client.md`](socket_client.md) | Détails d'implémentation du client socket TCP |
| [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) | Compatibilité des fonctionnalités, modèle d'utilisation WiFi/BT/CNC, « tickets » réseau |
| [`docs/features/mdns.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/mdns.md) | Services enregistrés mDNS et référence de l'enregistrement TXT `_device-info._tcp` |
| [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Tas, fragmentation, budgets RAM WiFi vs BT |
| [`docs/guides/https_tls_setup.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/https_tls_setup.md) | Configuration du certificat TLS pour HTTPS |
| [`docs/guides/tools.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md) | Client de test WebSocket, pont série, outils client BT |
