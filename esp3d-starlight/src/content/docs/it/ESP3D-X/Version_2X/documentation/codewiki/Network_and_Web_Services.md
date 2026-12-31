---
title: "Rete e servizi web"
---

# Rete e servizi web

## Scopo

Il modulo Rete e servizi web fornisce tutte le funzionalità di connettività e di accesso remoto della pulsantiera CNC. Gestisce la radio WiFi (modalità Station e Access Point), orchestra il ciclo di vita dei servizi dipendenti in base alle variazioni dello stato della rete ed espone l'interfaccia WebUI integrata, l'accesso al file system, i flussi di dati in tempo reale e i protocolli di discovery dei dispositivi sulla rete locale.

**Responsabilità principali:**
- Gestione del ciclo di vita del WiFi (STA / AP / disattivato)
- Server HTTP con erogazione della WebUI, upload/download di file e WebDAV
- Server WebSocket per i dati della pulsantiera in tempo reale e i comandi remoti
- mDNS e SSDP per il discovery dei dispositivi senza configurazione
- Autenticazione delle sessioni
- Notifiche push verso servizi esterni
- Sincronizzazione oraria NTP (solo modalità STA)

**Vincolo del modello di prodotto:** il WiFi assume o il ruolo remoto (HTTP / WebUI / discovery) **o** il ruolo di trasporto CNC (client socket TCP) — mai entrambi contemporaneamente. Anche Bluetooth CNC e WiFi sono mutuamente esclusivi. Questi vincoli vengono applicati in fase di build da `cmake/sanity_check.cmake`.

---

## Architettura

### Panoramica delle dipendenze dei servizi

```mermaid
graph TD
    subgraph Core["Piattaforma principale"]
        ESP3DX["ESP3DX\n(app_main)"]
        Settings["ESP3DSettings\n(NVS)"]
        Values["ESP3DValues\n(observable)"]
    end

    subgraph NetMod["Rete e servizi web"]
        NetMgr["ESP3DNetwork\norchestratore"]
        NetTask["networkTask\nFreeRTOS"]
        WiFiClient["ESP3DWifiClient\nWiFi di basso livello"]

        subgraph WiFiModes["Modalità WiFi"]
            STA["WiFi STA\nwifi_sta_event_handler"]
            AP["WiFi AP\nwifi_ap_event_handler"]
        end

        subgraph Services["Servizi di rete"]
            HTTP["ESP3DHttpService\nHTTP server"]
            WS["WebSocket server\nESP3DWsService"]
            WebUI["ESP3DWebUiService\nWebUI su WS"]
            WsData["ESP3DWsDataService\ndata streaming"]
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
    STA -->|rete pronta| HTTP
    STA -->|rete pronta| WS
    STA -->|rete pronta| mDNS
    STA -->|Rete pronta| SSDP
    STA -->|Rete pronta| Auth
    STA -->|Rete pronta| Notif
    STA -->|Solo STA| Time
    AP -->|Rete pronta| HTTP
    AP -->|Rete pronta| WS
    AP -->|Rete pronta| Auth
    Time -->|status_bar_label| Values
    WS --> WebUI
    WS --> WsData
```

### Sequenza di avvio dei servizi

```mermaid
sequenceDiagram
    participant App as app_main / ESP3DX
    participant Net as ESP3DNetwork
    participant WiFi as ESP3DWifiClient
    participant Svc as ESP3DNetworkServices

    App->>Net: begin()
    Net->>Net: lettura della modalità da NVS
    Net->>WiFi: avvio (STA o AP)
    WiFi-->>Net: evento CONNECTED
    Net->>Svc: begin()
    Svc->>Svc: avvio del server HTTP
    Svc->>Svc: avvio del server WebSocket
    Svc->>Svc: avvio di mDNS
    Svc->>Svc: avvio di SSDP
    Svc->>Svc: avvio del servizio di autenticazione
    Svc->>Svc: Avvio notifiche
    Svc->>Svc: TimeService.begin() [solo STA]

    loop monitoraggio networkTask
        WiFi-->>Net: evento DISCONNECTED
        Net->>Svc: end() - arrestare tutti i servizi
        Net->>WiFi: riconnessione
        WiFi-->>Net: evento CONNECTED
        Net->>Svc: begin() - riavviare i servizi
    end
```

### Routing dei gestori del servizio HTTP

```mermaid
graph LR
    Client["Client HTTP\n(browser / strumento)"]
    HTTP["ESP3DHttpService\nesp-idf httpd"]
    Auth["ESP3DAuthentication\nService"]

    Client -->|richiesta| HTTP
    HTTP -->|verifica sessione| Auth
    HTTP -->|GET risorse WebUI| Cache["ESP3DWebUiPsramCache\ncache basata su PSRAM"]
    HTTP -->|GET/POST /files| Flash["Gestore FS Flash\nesp3d_files.cpp"]
    HTTP -->|GET/POST /sdfiles| SD["Gestore FS SD\nesp3d_sdfiles.cpp"]
    HTTP -->|PROPFIND / PUT / DELETE| WebDAV["Gestore WebDAV\nesp3d_webdav_propfind.cpp"]
```

### Provider di notifiche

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

## Funzionalità selezionabili in fase di build

Le funzionalità vengono selezionate tramite le dichiarazioni OPTION() in `CMakeLists.txt`, convertite in define in `cmake/features.cmake` e validate in `cmake/sanity_check.cmake`.

| Funzionalità | Opzione CMake | Predefinito | Note |
|---|---|---|---|
| Server HTTP + WebUI | `WEBUI_SERVER` | ON | Disabilitato quando `SOCKET_CLIENT_SERVICE` è ON |
| Server WebSocket | `WS_SERVER_SERVICE` | ON | Disabilitato quando `SOCKET_CLIENT_SERVICE` è ON |
| mDNS | `MDNS_SERVICE` | ON | Richiede WiFi |
| SSDP | `SSDP_SERVICE` | ON | Disabilitato quando `SOCKET_CLIENT_SERVICE` è ON |
| Client socket WiFi CNC | `SOCKET_CLIENT_SERVICE` | OFF | Esclusivo con WebUI / SSDP / WS |
| Notifiche | `NOTIFICATION_SERVICE` | — | — |
| Ora NTP | `ESP3D_TIMESTAMP_FEATURE` | — | Solo modalità STA a runtime |

---

## Componenti principali

| Classe / File | Percorso | Ruolo |
|---|---|---|
| `ESP3DNetwork` | `main/modules/network/esp3d_network.h` | Orchestratore di primo livello — gestisce il ciclo di vita dei servizi |
| `ESP3DXNetwork` / `networkTask` | `main/modules/network/esp3d_x_network.h/.cpp` | Wrapper del task FreeRTOS per il loop di rete |
| `ESP3DNetworkServices` | `main/modules/network/esp3d_network_services.h` | Avvia/arresta in modo atomico tutti i servizi dipendenti |
| `ESP3DWifiClient` / `ESP3DIpInfos` | `main/modules/wifi/esp3d_wifi_client.h` | Driver WiFi di basso livello; espone le informazioni IP |
| `ESP3DHttpService` | `main/modules/http/esp3d_http_service.h` | Server HTTP esp-idf; servizio di file e WebUI |
| `PostUploadContext` | `main/modules/http/esp3d_http_service.h` | Stato di upload per i gestori POST multipart |
| `ESP3DWebUiPsramCache` | `main/modules/http/esp3d_webui_psram_cache.h` | Cache delle risorse per i file WebUI su PSRAM |
| `ESP3DWebSocketConfig` / `ESP3DWebSocketInfos` | `main/modules/websocket_server/esp3d_ws_service.h` | Base del server WebSocket (configurazione + stato per client) |
| `ESP3DWebUiService` | `main/modules/websocket_server/esp3d_webui_service.h` | Canale WebUI su WebSocket |
| `ESP3DWsDataService` / `ESP3DWsTransferInfo` | `main/modules/websocket_server/esp3d_ws_data_service.h` | Streaming in tempo reale dei dati della pulsantiera |
| `ESP3DmDNS` | `main/modules/mdns/esp3d_mdns.h` | Annuncio del dispositivo mDNS |
| `ESP3Dssdp` | `main/modules/ssdp/esp3d_ssdp.h` | Rilevamento dei dispositivi SSDP / UPnP (incapsula `SSDP_IDF`) |
| `ESP3DAuthenticationService` | `main/modules/authentication/esp3d_authentication.h` | Autenticazione basata su sessione per HTTP e WS |
| `ESP3DAuthenticationRecord` | `main/modules/authentication/esp3d_authentication_records.h` | Record delle credenziali per sessione |
| `ESP3DNotificationsService` | `main/modules/notifications/esp3d_notifications_service.h` | Invio di notifiche push ai provider esterni |
| `TimeService` | `main/modules/time/esp3d_time_service.h` | Sincronizzazione NTP (solo STA) e `settimeofday` manuale |

### Modifiche a14 in quest'area

- **Radio vs collegamento CNC:** i livelli WiFi, di rete e dei servizi di rete scrivono `connection_status` / `server_status` solo quando la radio è il collegamento CNC (`ESP3DNetwork::radioIsCncLink()`); [ESP109] consente al fallback dell'AP di setup di rientrare nella rete STA. Vedi [network.md](network.md), [wifi.md](wifi.md).
- **HTTP:** cache PSRAM della WebUI protetta da mutex con `invalidate()`, consolidamento del protocollo WebDAV (411, COPY / MOVE verso lo stesso percorso rifiutati, nessun `Content-Length` con risposte in chunked). Vedi [http_service.md](http_service.md).
- **WebSocket / autenticazione:** livello controllato su ogni riga e ogni frame binario, `/ws` associato a una sessione HTTP valida, dati broadcast solo ai socket autorizzati, timeout HTTP / STREAM `[ESP510]`, `[ESP500]LOGOUT`. Vedi [websocket_server.md](websocket_server.md), [authentication.md](authentication.md), [esp3d_x_stream_authentication.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_x_stream_authentication.md).
- Il client nativo del dispositivo USB CDC (`main/modules/usb_cdc_device/`) non è un servizio di rete: è documentato insieme ai trasporti in [Communication_Transports.md](Communication_Transports.md).

---

## Riferimenti alla documentazione

- `docs/architecture/connection_management.md` — ciclo di vita della connessione, codici di stato (`U`, `T`, `C`, `?`, `A`)
- `docs/features/feature_resource_matrix.md` — tabella di esclusività dei trasporti WiFi/CNC, budget delle risorse (§2–§4)
- `docs/features/mdns.md` — servizi registrati mDNS e riferimento al record TXT `_device-info._tcp`
- `esp3d.io/esp3d-starlight/docs/specs/websockets_protocol_V1.md` — endpoint WebSocket, protocollo binario V1, guida del server
- `docs/guides/esp32_memory_constraints.md` — frammentazione dell'heap con CNC seriale + WiFi remoto (sezione playbook sulla frammentazione)
- `docs/features/features.md` — matrice hardware / connettività / servizi × SKU; §9 backlog (HTTPS, WSS)

## Moduli correlati

- [http_service](http_service.md)
- [network](network.md), [wifi](wifi.md), [websocket_server](websocket_server.md), [authentication](authentication.md)
- [notifications](notifications.md)
- [ssdp_service](ssdp_service.md)
- [time_service](time_service.md)
- [embedded_webui](embedded_webui.md)


## Documenti di progettazione (repository)

- [websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md)
- [authentication_lifecycle.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md)
- [esp3d_x_stream_authentication.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_x_stream_authentication.md)
- [notifications_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/notifications_system.md)
