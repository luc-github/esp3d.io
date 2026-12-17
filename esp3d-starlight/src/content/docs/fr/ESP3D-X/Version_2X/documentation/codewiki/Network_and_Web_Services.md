---
title: "Réseau & services web"
---

# Réseau & services web

## Objectif

Le module Réseau & services web fournit toutes les capacités de connectivité et d'accès à distance du boîtier de commande CNC. Il gère la radio WiFi (modes Station et Point d'accès), orchestre le cycle de vie des services dépendants au gré des changements d'état du réseau, et expose la WebUI intégrée, l'accès au système de fichiers, les flux de données en temps réel et les protocoles de découverte des appareils sur le réseau local.

**Responsabilités principales :**
- Gestion du cycle de vie du WiFi (STA / AP / désactivé)
- Serveur HTTP avec service de la WebUI, téléversement/téléchargement de fichiers et WebDAV
- Serveur WebSocket pour les données du boîtier de commande en temps réel et les commandes à distance
- mDNS et SSDP pour la découverte des appareils sans configuration
- Authentification des sessions
- Notifications push vers des services externes
- Synchronisation de l'heure NTP (mode STA uniquement)

**Contrainte du modèle produit :** le WiFi remplit soit le rôle distant (HTTP / WebUI / découverte), soit le rôle de transport CNC (client socket TCP) — jamais les deux simultanément. Le Bluetooth CNC et le WiFi sont également mutuellement exclusifs. Ces contraintes sont appliquées à la compilation par `cmake/sanity_check.cmake`.

---

## Architecture

### Vue d'ensemble des dépendances entre services

```mermaid
graph TD
    subgraph Core["Plateforme centrale"]
        ESP3DX["ESP3DX\n(app_main)"]
        Settings["ESP3DSettings\n(NVS)"]
        Values["ESP3DValues\n(observable)"]
    end

    subgraph NetMod["Réseau et services Web"]
        NetMgr["ESP3DNetwork\norchestrateur"]
        NetTask["networkTask\nFreeRTOS"]
        WiFiClient["ESP3DWifiClient\nWiFi bas niveau"]

        subgraph WiFiModes["Modes WiFi"]
            STA["WiFi STA\nwifi_sta_event_handler"]
            AP["WiFi AP\nwifi_ap_event_handler"]
        end

        subgraph Services["Services réseau"]
            HTTP["ESP3DHttpService\nserveur HTTP"]
            WS["serveur WebSocket\nESP3DWsService"]
            WebUI["ESP3DWebUiService\nWebUI sur WS"]
            WsData["ESP3DWsDataService\nflux de données"]
            mDNS["ESP3DmDNS"]
            SSDP["ESP3Dssdp"]
            Auth["ESP3DAuthentication\nService"]
            Notif["ESP3DNotifications\nService"]
            Time["TimeService\nNTP"]
        end
    end

    ESP3DX --> NetMgr
    Settings --> NetMgr
    NetMgr --> NetTask
    NetTask --> WiFiClient
    WiFiClient --> STA
    WiFiClient --> AP
    STA -->|réseau prêt| HTTP
    STA -->|réseau prêt| WS
    STA -->|réseau prêt| mDNS
    STA -->|réseau prêt| SSDP
    STA -->|réseau prêt| Auth
    STA -->|réseau prêt| Notif
    STA -->|STA uniquement| Time
    AP -->|réseau prêt| HTTP
    AP -->|réseau prêt| WS
    AP -->|réseau prêt| Auth
    Time -->|status_bar_label| Values
    WS --> WebUI
    WS --> WsData
```

### Séquence de démarrage des services

```mermaid
sequenceDiagram
    participant App as app_main / ESP3DX
    participant Net as ESP3DNetwork
    participant WiFi as ESP3DWifiClient
    participant Svc as ESP3DNetworkServices

    App->>Net: begin()
    Net->>Net: lecture du mode depuis NVS
    Net->>WiFi: démarrage (STA ou AP)
    WiFi-->>Net: événement CONNECTED
    Net->>Svc: begin()
    Svc->>Svc: démarrage du serveur HTTP
    Svc->>Svc: démarrage du serveur WebSocket
    Svc->>Svc: démarrage mDNS
    Svc->>Svc: démarrage SSDP
    Svc->>Svc: démarrage du service d'authentification
    Svc->>Svc: démarrage des notifications
    Svc->>Svc: TimeService.begin() [STA uniquement]

    loop surveillance de networkTask
        WiFi-->>Net: événement DISCONNECTED
        Net->>Svc: end() - arrêter tous les services
        Net->>WiFi: reconnexion
        WiFi-->>Net: événement CONNECTED
        Net->>Svc: begin() - redémarrer les services
    end
```

### Routage des gestionnaires du service HTTP

```mermaid
graph LR
    Client["Client HTTP\n(navigateur / outil)"]
    HTTP["ESP3DHttpService\nesp-idf httpd"]
    Auth["ESP3DAuthentication\nService"]

    Client -->|requête| HTTP
    HTTP -->|vérification session| Auth
    HTTP -->|GET ressources WebUI| Cache["ESP3DWebUiPsramCache\ncache en PSRAM"]
    HTTP -->|GET/POST /files| Flash["Gestionnaire FS Flash\nesp3d_files.cpp"]
    HTTP -->|GET/POST /sdfiles| SD["Gestionnaire FS SD\nesp3d_sdfiles.cpp"]
    HTTP -->|PROPFIND / PUT / DELETE| WebDAV["Gestionnaire WebDAV\nesp3d_webdav_propfind.cpp"]
```

### Fournisseurs de notifications

```mermaid
graph LR
    NS["ESP3DNotificationsService"]
    NS --> Email["EmailNotificationProvider"]
    NS --> HA["HomeAssistantProvider"]
    NS --> IFTTT["IFTTTProvider"]
    NS --> Pushover["PushoverProvider"]
    NS --> Telegram["TelegramProvider"]
    NS --> WhatsApp["WhatsAppProvider"]
```

---

## Indicateurs de fonctionnalités à la compilation

Les fonctionnalités sont sélectionnées par les déclarations OPTION() de `CMakeLists.txt`, converties en defines dans `cmake/features.cmake`, puis validées dans `cmake/sanity_check.cmake`.

| Fonctionnalité | Option CMake | Défaut | Remarques |
|---|---|---|---|
| Serveur HTTP + WebUI | `WEBUI_SERVER` | ON | Désactivé lorsque `SOCKET_CLIENT_SERVICE` est ON |
| Serveur WebSocket | `WS_SERVER_SERVICE` | ON | Désactivé lorsque `SOCKET_CLIENT_SERVICE` est ON |
| mDNS | `MDNS_SERVICE` | ON | Nécessite WiFi |
| SSDP | `SSDP_SERVICE` | ON | Désactivé lorsque `SOCKET_CLIENT_SERVICE` est ON |
| Client socket CNC WiFi | `SOCKET_CLIENT_SERVICE` | OFF | Mutuellement exclusif avec WebUI / SSDP / WS |
| Notifications | `NOTIFICATION_SERVICE` | — | — |
| Heure NTP | `ESP3D_TIMESTAMP_FEATURE` | — | Mode STA uniquement à l'exécution |

---

## Composants principaux

| Classe / Fichier | Chemin | Rôle |
|---|---|---|
| `ESP3DNetwork` | `main/modules/network/esp3d_network.h` | Orchestrateur de plus haut niveau — gère le cycle de vie des services |
| `ESP3DXNetwork` / `networkTask` | `main/modules/network/esp3d_x_network.h/.cpp` | Enveloppe de tâche FreeRTOS pour la boucle réseau |
| `ESP3DNetworkServices` | `main/modules/network/esp3d_network_services.h` | Démarre/arrête de manière atomique tous les services dépendants |
| `ESP3DWifiClient` / `ESP3DIpInfos` | `main/modules/wifi/esp3d_wifi_client.h` | Pilote WiFi de bas niveau ; expose les informations IP |
| `ESP3DHttpService` | `main/modules/http/esp3d_http_service.h` | Serveur HTTP esp-idf ; service des fichiers et de la WebUI |
| `PostUploadContext` | `main/modules/http/esp3d_http_service.h` | État de téléversement pour les gestionnaires POST multipart |
| `ESP3DWebUiPsramCache` | `main/modules/http/esp3d_webui_psram_cache.h` | Cache d'assets en PSRAM pour les fichiers WebUI |
| `ESP3DWebSocketConfig` / `ESP3DWebSocketInfos` | `main/modules/websocket_server/esp3d_ws_service.h` | Base du serveur WebSocket (configuration + état par client) |
| `ESP3DWebUiService` | `main/modules/websocket_server/esp3d_webui_service.h` | Canal WebUI via WebSocket |
| `ESP3DWsDataService` / `ESP3DWsTransferInfo` | `main/modules/websocket_server/esp3d_ws_data_service.h` | Diffusion en temps réel des données du boîtier de commande |
| `ESP3DmDNS` | `main/modules/mdns/esp3d_mdns.h` | Annonce d'appareil mDNS |
| `ESP3Dssdp` | `main/modules/ssdp/esp3d_ssdp.h` | Découverte d'appareils SSDP / UPnP (enveloppe `SSDP_IDF`) |
| `ESP3DAuthenticationService` | `main/modules/authentication/esp3d_authentication.h` | Authentification par session pour HTTP et WS |
| `ESP3DAuthenticationRecord` | `main/modules/authentication/esp3d_authentication_records.h` | Enregistrement d'identifiants par session |
| `ESP3DNotificationsService` | `main/modules/notifications/esp3d_notifications_service.h` | Envoi de notifications push vers des fournisseurs externes |
| `TimeService` | `main/modules/time/esp3d_time_service.h` | Synchronisation NTP (STA uniquement) et `settimeofday` manuel |

### Modifications a14 dans ce domaine

- **Radio vs lien CNC :** les couches WiFi, réseau et services réseau n'écrivent `connection_status` / `server_status` que lorsque la radio est le lien CNC (`ESP3DNetwork::radioIsCncLink()`) ; [ESP109] permet au repli AP de configuration de rejoindre le réseau STA. Voir [network.md](network.md), [wifi.md](wifi.md).
- **HTTP :** cache PSRAM de la WebUI protégé par mutex avec `invalidate()`, renforcement du protocole WebDAV (411, COPY / MOVE vers le même chemin refusés, pas de `Content-Length` avec les réponses chunked). Voir [http_service.md](http_service.md).
- **WebSocket / authentification :** niveau vérifié sur chaque trame ligne et binaire, `/ws` lié à une session HTTP valide, données diffusées uniquement vers les sockets autorisés, délais d'attente HTTP / STREAM `[ESP510]`, `[ESP500]LOGOUT`. Voir [websocket_server.md](websocket_server.md), [authentication.md](authentication.md), [esp3d_x_stream_authentication.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_x_stream_authentication.md).
- Le client d'appareil USB CDC natif (`main/modules/usb_cdc_device/`) n'est pas un service réseau : il est documenté avec les transports dans [Communication_Transports.md](Communication_Transports.md).

---

## Références de documentation

- `docs/architecture/connection_management.md` — cycle de vie de la connexion, codes d'état (`U`, `T`, `C`, `?`, `A`)
- `docs/features/feature_resource_matrix.md` — tableau d'exclusivité du transport WiFi/CNC, budgets de ressources (§2–§4)
- `docs/features/mdns.md` — services enregistrés mDNS et référence de l'enregistrement TXT `_device-info._tcp`
- `esp3d.io/esp3d-starlight/docs/specs/websockets_protocol_V1.md` — points de terminaison WebSocket, protocole binaire V1, guide serveur
- `docs/guides/esp32_memory_constraints.md` — fragmentation du tas avec CNC série + télécommande WiFi (section playbook de fragmentation)
- `docs/features/features.md` — matrice matériel / connectivité / services × SKU ; §9 backlog (HTTPS, WSS)

## Modules liés

- [http_service](http_service.md)
- [network](network.md), [wifi](wifi.md), [websocket_server](websocket_server.md), [authentication](authentication.md)
- [notifications](notifications.md)
- [ssdp_service](ssdp_service.md)
- [time_service](time_service.md)
- [embedded_webui](embedded_webui.md)


## Documents de conception (dépôt)

- [websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md)
- [authentication_lifecycle.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md)
- [esp3d_x_stream_authentication.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_x_stream_authentication.md)
- [notifications_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/notifications_system.md)
