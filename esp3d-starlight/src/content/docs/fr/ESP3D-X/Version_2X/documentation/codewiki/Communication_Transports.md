---
title: "Module Communication Transports"
---

# Module Communication Transports

## Objectif

Le module `Communication_Transports` (`main/modules/`) fournit toutes les implémentations de liaison avec le contrôleur CNC pour le firmware du boîtier de commande. Il abstrait le support physique et réseau grâce à une classe de base commune `ESP3DClient`, et présente une interface uniforme de file de messages tenant compte des priorités à l'hôte GCode et au répartiteur de commandes, quel que soit le transport actif.

Chaque transport est **indépendant et mutuellement exclusif** au moment de la compilation : un seul transport de liaison CNC est compilé par image firmware. Le module couvre les options de transport suivantes :

| Transport | Sous-chemin | Support physique | Drapeau de compilation |
|---|---|---|---|
| UART série | `serial/` | Broches UART | toujours disponible |
| Bluetooth SPP | `bt_serial/` | Bluetooth classique | `ESP3D_BT_SERIAL_FEATURE` |
| Bluetooth BLE | `bt_ble/` | BLE GATT | `ESP3D_BT_BLE_FEATURE` |
| USB série (OTG) | `usb_serial/` | Hôte USB (VCP) | `ESP3D_USB_SERIAL_FEATURE` |
| Périphérique USB CDC (a14) | `usb_cdc_device/` | Périphérique USB natif (TinyUSB, CDC #0) | `ESP3D_USB_CDC_DEVICE_FEATURE` |
| Client de socket (TCP) | `socket_client/` | WiFi TCP | `SOCKET_CLIENT_SERVICE` |
| Serveur de socket (TCP) | `socket_server/` | WiFi TCP | `SOCKET_SERVER_SERVICE` |
| Client WebSocket | `websocket_client/` | WiFi WS/WSS | `ESP3D_WS_CLIENT_SERVICE_FEATURE` |

Un client interne particulier, `rendering` (`rendering/`), agit comme un puits en processus et achemine les commandes directement vers le gestionnaire GCode actif, sans aucun support physique.

---

## Architecture

### Position du module dans le firmware

```mermaid
graph TD
    subgraph Core_Platform["Plateforme centrale"]
        CMD["esp3dCommands\n(dispatcheur de commandes)"]
        VALUES["ESP3DValues\n(état observable)"]
        SETTINGS["ESP3DSettings\n(NVS)"]
        BASE["ESP3DClient\n(classe de base - files + mutex)"]
    end

    subgraph Communication_Transports["Transports de communication (ce module)"]
        SER["ESP3DSerialClient\nserial/"]
        BTS["ESP3DBTSerialClient\nbt_serial/"]
        BLE["ESP3DBTBleClient\nbt_ble/"]
        USB["ESP3DUsbSerialClient\nusb_serial/"]
        SOC["ESP3DSocketClient\nsocket_client/"]
        SSRV["ESP3DSocketServer\nsocket_server/"]
        WSC["ESP3DWebsocketClient\nwebsocket_client/"]
        REND["ESP3DRenderingClient\nrendering/"]
    end

    subgraph CNC_Integration["Intégration CNC"]
        HANDLER["ESP3DGCodeHandlerService\n(FluidNC / grbl / grblHAL)"]
        HOST["ESP3DGCodeHostService\n(streaming + contrôle du flux)"]
    end

    subgraph Network["Réseau / Matériel"]
        UART["Pilote UART"]
        BT_STACK["Pile Bluedroid\n(GAP + SPP / GATTC)"]
        USB_STACK["Hôte USB + CDC-ACM\nPilotes VCP"]
        LWIP["lwIP BSD Sockets"]
        WS_LIB["esp_websocket_client\n(RFC 6455)"]
    end

    BASE --> SER & BTS & BLE & USB & SOC & SSRV & WSC & REND

    SER --> UART
    BTS --> BT_STACK
    BLE --> BT_STACK
    USB --> USB_STACK
    SOC --> LWIP
    SSRV --> LWIP
    WSC --> WS_LIB

    SER & BTS & BLE & USB & SOC & SSRV & WSC & REND -->|"popRx → process()"| CMD
    CMD -->|"routage"| HANDLER
    HANDLER --> HOST
    HOST -->|"process(msg)"| SER & BTS & BLE & USB & SOC & SSRV & WSC

    CMD -->|"set_value"| VALUES
    SETTINGS -->|"lectures NVS lors de begin()"| SER & BTS & BLE & USB & SOC & SSRV & WSC

    style SER fill:#4a90d9,color:#fff
    style BTS fill:#4a90d9,color:#fff
    style BLE fill:#4a90d9,color:#fff
    style USB fill:#4a90d9,color:#fff
    style SOC fill:#4a90d9,color:#fff
    style SSRV fill:#4a90d9,color:#fff
    style WSC fill:#4a90d9,color:#fff
    style REND fill:#888,color:#fff
```

### Contrat de transport partagé

Tous les transports implémentent la même interface de cycle de vie héritée de `ESP3DClient` :

```mermaid
classDiagram
    class ESP3DClient {
        +begin() bool
        +handle()
        +end()
        +process(msg)
        +flush()
        +addRxData(msg) bool
        +addTxData(msg) bool
        +popRx() ESP3DMessage*
        +popTx() ESP3DMessage*
        +enqueueTxByPriority(msg) bool
        +clearRxQueue()
        +clearTxQueue()
        +getRxMsgsCount() size_t
        +getTxMsgsCount() size_t
        +setRxMutex(m)
        +setTxMutex(m)
        -_rx_queue deque
        -_tx_queue deque
    }

    class ESP3DSerialClient { +change_baud_rate() +swap_rx_tx() }
    class ESP3DBTSerialClient { +scan(devices) +connect() +disconnect() }
    class ESP3DBTBleClient { +scan(devices) +connect() +disconnect() }
    class ESP3DUsbSerialClient { +connectDevice() }
    class ESP3DSocketClient { +connect() +disconnect() +stopAutoConnect() }
    class ESP3DSocketServer { +getClient() +readSockets() +clientsConnected() }
    class ESP3DWebsocketClient { +connect() +disconnect() +stopAutoConnect() }
    class ESP3DRenderingClient { }

    ESP3DClient <|-- ESP3DSerialClient
    ESP3DClient <|-- ESP3DBTSerialClient
    ESP3DClient <|-- ESP3DBTBleClient
    ESP3DClient <|-- ESP3DUsbSerialClient
    ESP3DClient <|-- ESP3DSocketClient
    ESP3DClient <|-- ESP3DSocketServer
    ESP3DClient <|-- ESP3DWebsocketClient
    ESP3DClient <|-- ESP3DRenderingClient
```

### Flux de données (tous les transports, même schéma)

```mermaid
sequenceDiagram
    participant CNC as Contrôleur CNC
    participant Transport as Transport actif<br/>(tâche RX / callback)
    participant RXQueue as File RX<br/>(ESP3DClient)
    participant Handle as handle()<br/>(boucle principale)
    participant CMD as esp3dCommands
    participant TXQueue as File TX<br/>(ESP3DClient)

    CNC->>Transport: octets bruts / trame
    Transport->>Transport: Assemblage des lignes dans le tampon
    Transport->>RXQueue: pushMsgToRxQueue(line)
    Handle->>RXQueue: popRx()
    RXQueue-->>Handle: ESP3DMessage*
    Handle->>CMD: process(msg)
    CMD->>TXQueue: enqueueTxByPriority(gcode_line)
    Handle->>TXQueue: popTx()
    TXQueue-->>Handle: ESP3DMessage*
    Handle->>CNC: envoi d'octets / trame
```

### Machine à états de l'état de connexion (partagée par tous les transports)

```mermaid
stateDiagram-v2
    [*] --> U : non démarré
    U --> T : begin() / connect() appelé
    T --> C : firmware identifié\n(réponse à la commande d'init reçue)
    T --> QM : échec de connexion / délai dépassé
    C --> QM : liaison perdue / délai d'inactivité dépassé
    C --> A : échec d'authentification (BT/BLE)
    QM --> T : tentative de reconnexion automatique
    QM --> [*] : end() appelé
    C --> [*] : end() appelé

    note right of T : connection_status = 'T'
    note right of C : connection_status = 'C'
    note right of QM : connection_status = '?'
    note right of A : connection_status = 'A'
```

### Exclusions mutuelles à la compilation

```mermaid
graph LR
    SERIAL["UART série\n(liaison CNC par défaut)"]
    BTS["BT série SPP"]
    BLE["BT BLE GATT"]
    USB["USB série"]
    CDC["Périphérique USB CDC"]
    SOCLIENT["Client socket\n(CNC WiFi)"]
    SOSERVER["Serveur socket\n(écoute WiFi)"]
    WSC["Client WebSocket\n(CNC WS WiFi)"]

    BTS -- "pas de PSRAM :\nmutuellement exclusifs" --> WIFI["Transports WiFi\n(SOC / SOSERVER / WSC)"]
    BLE -- "pas de PSRAM :\nmutuellement exclusifs" --> WIFI
    BTS -- "une seule radio BT" --- BLE
    SOCLIENT -- "même rôle CNC sur WiFi" --- SOSERVER
    SOCLIENT -- "même rôle CNC sur WiFi" --- WSC
    SOSERVER -- "même rôle CNC WiFi" --- WSC
    USB -- "un seul contrôleur OTG\n(hôte ou périphérique)" --- CDC
```

> Les exclusions sont appliquées à la compilation par `cmake/sanity_check.cmake`. Voir `docs/features/feature_resource_matrix.md` pour la matrice de compatibilité complète.

---

## Composants principaux

### `ESP3DSerialClient` — `main/modules/serial/`

Transport UART (la liaison CNC par défaut). Exécute une tâche RX FreeRTOS dédiée (`esp3d_serial_rx_task`). Prend en charge le changement de vitesse en bauds à l'exécution (`change_baud_rate()`) et l'échange des broches RX/TX (`swap_rx_tx()`). Implémente une surveillance avec ping toutes les 10 s et délai d'inactivité de 30 s. Libère la mémoire du contrôleur Bluetooth à `begin()` lorsqu'aucune fonctionnalité BT n'est active (~70 KB de DRAM récupérés).

Fichiers principaux :
- `main/modules/serial/esp3d_serial_client.h` — classe `ESP3DSerialClient`
- `main/modules/serial/esp3d_serial_client.cpp` — implémentation + tâche FreeRTOS
- `main/modules/serial/esp3d_serial_config.h` — `esp3d_serial_config_t`

### `ESP3DBTSerialClient` — `main/modules/bt_serial/`

Transport Bluetooth Classic SPP. Gère le cycle de vie de la pile Bluedroid (contrôleur → Bluedroid → GAP → SPP). Prend en charge l'analyse des appareils (`scan()`), l'authentification PIN ancienne, l'effacement des appairages et la reconnexion automatique avec back-off exponentiel (5 tentatives, 5 s → 80 s). Libère la mémoire BLE à `begin()`.

Fichiers principaux :
- `main/modules/bt_serial/esp3d_bt_serial_client.h` — classe `ESP3DBTSerialClient`
- `main/modules/bt_serial/esp3d_bt_serial_client.cpp` — callbacks GAP/SPP + cycle de vie
- `main/modules/bt_serial/esp3d_bt_device.h` — `BTDevice` (résultat d'analyse)
- `main/modules/bt_serial/esp3d_bt_serial_config.h` — `esp3d_bt_serial_config_t`

### `ESP3DBTBleClient` — `main/modules/bt_ble/`

Transport client BLE GATT visant le service UART-over-BLE d'UUID `0xFFF0` (protocole du module BTT). Négocie la MTU (247 octets par défaut), découvre les poignées de service et de caractéristique, active les notifications via le CCCD et fragmente les trames TX selon MTU−3. Implémente l'appairage Secure Connections avec protection MITM et support de la passkey.

Fichiers principaux :
- `main/modules/bt_ble/esp3d_bt_ble_client.h` — classe `ESP3DBTBleClient`
- `main/modules/bt_ble/esp3d_bt_ble_client.cpp` — callbacks GAP/GATTC + cycle de vie
- `main/modules/bt_ble/esp3d_bt_ble_config.h` — `esp3d_bt_ble_config_t`

### `ESP3DUsbSerialClient` — `main/modules/usb_serial/` + `hardware/drivers_usb_otg/usb_serial/`

Transport série USB à deux couches. La couche pilote matériel (`hardware/drivers_usb_otg/usb_serial/`) gère le PHY USB OTG de l'ESP32-S3 en mode hôte, installe le pilote hôte CDC-ACM et enregistre six pilotes de puces VCP (FT23x, CP210x, CH34x intégrés ; PL2303, CH9102, STM32 personnalisés). La couche applicative (`main/modules/usb_serial/`) gère l'interrogation de la connexion, la mise en mémoire tampon RX et l'intégration au pipeline GCode.

Fichiers principaux :
- `hardware/drivers_usb_otg/usb_serial/usb_serial.cpp` — init du PHY, tâche, enregistrement VCP
- `main/modules/usb_serial/esp3d_usb_serial_client.h` — classe `ESP3DUsbSerialClient`
- `main/modules/usb_serial/esp3d_usb_serial_client.cpp` — tâche de connexion + callbacks

### `ESP3DUsbCdcDeviceClient` — `main/modules/usb_cdc_device/` + `hardware/drivers_usb_device/usb_cdc_device/` (a14)

Client sur le CDC #0 du pilote TinyUSB double CDC (le CDC #1 transporte les journaux, voir [logging_backends.md](logging_backends.md)). La carte est le **périphérique** USB ici ; avec USB série, c'est l'hôte. Deux rôles, selon le client de sortie sélectionné :

| Rôle | Quand | Comportement |
|---|---|---|
| Canal de commandes (par défaut) | Le client de sortie n'est pas `usb_cdc_device` | Un terminal PC envoie les commandes ESP3D et le G-code, reçoit les réponses directes et une copie de surveillance des diffusions `all_clients` tant qu'il maintient le port ouvert (DTR). Même modèle que le client `socket_server` de telnet. Activé avec `[ESP935]` (ENABLE / DISABLE au prochain démarrage, CLOSE jusqu'au démarrage ou ENABLE) |
| Liaison CNC | `[ESP950]USB-CDC` (client de sortie `usb_cdc_device`) | L'hôte USB est le côté machine ; même contrat que le client `usb_serial` : commande d'initialisation (`$I…`) une fois par connexion, cycle ping / inactivité, état de connexion, chaque ligne de G-code mise en file (aucune perte pour l'observateur). Démarré par `ESP3DXStream` quel que soit `[ESP935]`. L'hôte doit activer DTR |

- `isConnected()` : énuméré, non suspendu et DTR activé ; `canSendData()` = démarré et connecté.
- Tâche FreeRTOS propre (`readData()` : suivi de session, attend les données jusqu'à 10 ms) ; tampon statique d'assemblage de ligne (`ESP3D_USB_CDC_DEVICE_RX_BUFFER_SIZE`, 512 sur les cartes 1.47"), aucune allocation dans le chemin RX ; les dépassements du pilote sont signalés.
- Authentification (lorsque l'authentification série n'est pas désactivée) : gestion de `pwd=` ligne par ligne via `esp3dCommands.checkCommandChannelLine()` ; `logout()` pour `[ESP500]LOGOUT`.
- Règles de build (`cmake/sanity_check.cmake`) : ESP32-S2 / S3 uniquement ; la carte doit l'activer explicitement (`BOARD_USB_CDC_DEVICE_SUPPORTED`, connecteur USB sur les GPIO19/20 natifs avec ces broches libres) ; exclusif avec `USB_SERIAL_SERVICE` (l'hôte et le périphérique partagent un même contrôleur OTG). Aujourd'hui, seules les deux cartes 1.47" l'activent (`sdkconfig.usb_cdc_device`).

Description complète : [usb_cdc_device.md](usb_cdc_device.md). Pilote : voir aussi [Hardware_Peripheral_Drivers.md](Hardware_Peripheral_Drivers.md), "Native USB Device".

### `ESP3DSocketClient` — `main/modules/socket_client/`

Transport client TCP WiFi (style Telnet). Implémente une tâche RX auto-réparante qui exécute des boucles `connect()` / `recv()` / `send()` non bloquantes, sans orchestration externe. Se protège contre un appel prématuré à `getaddrinfo()` (chemin rapide `inet_aton()` pour les adresses IP brutes). Applique un budget de 5 s de nouvelles tentatives EAGAIN sur un TX WiFi congestionné et un délai d'inactivité de 30 s.

Fichiers clés :
- `main/modules/socket_client/esp3d_socket_client.h` — classe `ESP3DSocketClient`
- `main/modules/socket_client/esp3d_socket_client.cpp` — tâche RX + machine à états

### `ESP3DSocketServer` — `main/modules/socket_server/`

Transport serveur TCP WiFi. Accepte jusqu'à deux clients entrants simultanés de style telnet. Effectue une authentification facultative par session (`ESP3D_AUTHENTICATION_FEATURE`). Achemine les réponses unicast (par fd de socket) et les messages de diffusion vers les clients connectés.

Fichiers clés :
- `main/modules/socket_server/esp3d_socket_server.h` — `ESP3DSocketServer` + `ESP3DSocketInfos`
- `main/modules/socket_server/esp3d_socket_server.cpp` — boucle d'acceptation + répartition RX/TX

### `ESP3DWebsocketClient` — `main/modules/websocket_client/`

Transport client WebSocket (WS/WSS) WiFi. Construit sur le composant intégré `components/esp_websocket_client/` (RFC 6455). Prend en charge un sous-protocole binaire `webui-v3` pour la compatibilité avec FluidNC. Découple le contexte de rappel d'événements de l'IDF de la tâche RX à l'aide d'une file de blocs FreeRTOS (`WsChunk`, 128 octets par emplacement, profondeur 24).

Fichiers clés :
- `main/modules/websocket_client/esp3d_websocket_client.h` — classe `ESP3DWebsocketClient`
- `main/modules/websocket_client/esp3d_websocket_client.cpp` — gestionnaire d'événements + tâche RX
- `components/esp_websocket_client/esp_websocket_client.c` — transport WS intégré

### `ESP3DRenderingClient` — `main/modules/rendering/`

Puits (sink) interne au processus. Reçoit les messages de `esp3dCommands` et les transmet directement à `esp3dGcodeHandler.processCommand()` via une tâche FreeRTOS interrogée à intervalles de 10 ms. Aucun point de terminaison externe — utilisé pour acheminer localement les commandes GCode sur le boîtier de commande lui-même.

Fichiers clés :
- `main/modules/rendering/esp3d_rendering_client.h` — classe `ESP3DRenderingClient`
- `main/modules/rendering/esp3d_rendering_client.cpp` — tâche FreeRTOS + répartition

---

## Références

### Documentation d'architecture

- `docs/architecture/connection_management.md` — séquence d'initialisation partagée, codes d'état `"U"/"T"/"C"/"?"/"A"` et modèle de connexion inter-transports
- `docs/architecture/gcode_host_architecture.md` — intégration de l'hôte GCode et séquence de commandes d'initialisation consommée par tous les transports
- `docs/architecture/gcode_host_streaming_flow.md` — mécanisme de contrôle de flux et de limitation des commandes en vol, pertinent pour le TX depuis les transports

### Contraintes de fonctionnalités et de ressources

- `docs/features/feature_resource_matrix.md` — matrice complète de compatibilité des transports, modèle SKU WiFi/CNC, comptabilisation des tickets de ressources
- `docs/guides/esp32_memory_constraints.md` — fragmentation du tas, budget RAM WiFi vs BT, règles d'allocation

### Fichiers sources clés

| Fichier | Rôle |
|---|---|
| `main/core/includes/esp3d_client.h` | classe de base `ESP3DClient` — files à double deque, cycle de vie des messages |
| `main/core/includes/esp3d_commands.h` | `ESP3DCommands` — achemine les messages reçus vers les gestionnaires |
| `main/core/includes/esp3d_settings.h` | `ESP3DSettings` — lectures NVS lors de `begin()` |
| `main/modules/values/esp3d_values.h` | `ESP3DValues` — observables `connection_status` / `server_status` |
| `cmake/sanity_check.cmake` | application de l'exclusion mutuelle à la compilation |

## Modules associés

- [rendering](rendering.md)
- [usb_cdc_device](usb_cdc_device.md)


## Documents de conception (dépôt)

- [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md)
