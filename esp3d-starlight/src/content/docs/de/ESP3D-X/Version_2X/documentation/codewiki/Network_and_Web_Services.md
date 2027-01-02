---
title: "Netzwerk- und Webdienste"
---

# Netzwerk- und Webdienste

## Zweck

Das Modul Netzwerk- und Webdienste stellt alle Konnektivitäts- und Fernzugriffsfunktionen für das CNC-Handbediengerät bereit. Es verwaltet den WiFi-Funk (Station- und Access-Point-Modus), steuert den Lebenszyklus abhängiger Dienste, wenn sich der Netzwerkstatus ändert, und stellt die eingebettete WebUI, den Zugriff auf das Dateisystem, Echtzeit-Datenströme und die Geräte-Erkennungsprotokolle über das lokale Netzwerk bereit.

**Zentrale Aufgaben:**
- Verwaltung des WiFi-Lebenszyklus (STA / AP / aus)
- HTTP-Server mit WebUI-Auslieferung, Datei-Upload/-Download und WebDAV
- WebSocket-Server für Echtzeit-Daten des Handbediengeräts und Fernbefehle
- mDNS und SSDP für Geräteerkennung ohne Konfiguration
- Sitzungsauthentifizierung
- Push-Benachrichtigungen an externe Dienste
- NTP-Zeitsynchronisierung (nur STA-Modus)

**Einschränkung des Produktmodells:** WiFi übernimmt entweder die Rolle für den Fernzugriff (HTTP / WebUI / Erkennung) **oder** die Rolle für den CNC-Transport (TCP-Socket-Client) — niemals beide gleichzeitig. Bluetooth-CNC und WiFi sind ebenfalls gegenseitig ausgeschlossen. Diese Einschränkungen werden zur Build-Zeit durch `cmake/sanity_check.cmake` erzwungen.

---

## Architektur

### Übersicht der Service-Abhängigkeiten

```mermaid
graph TD
    subgraph Core["Kernplattform"]
        ESP3DX["ESP3DX\n(app_main)"]
        Settings["ESP3DSettings\n(NVS)"]
        Values["ESP3DValues\n(beobachtbar)"]
    end

    subgraph NetMod["Netzwerk- und Webdienste"]
        NetMgr["ESP3DNetwork\nOrchestrierung"]
        NetTask["networkTask\nFreeRTOS"]
        WiFiClient["ESP3DWifiClient\nWiFi auf niedriger Ebene"]

        subgraph WiFiModes["WiFi-Modi"]
            STA["WiFi STA\nwifi_sta_event_handler"]
            AP["WiFi AP\nwifi_ap_event_handler"]
        end

        subgraph Services["Netzwerkdienste"]
            HTTP["ESP3DHttpService\nHTTP-Server"]
            WS["WebSocket-Server\nESP3DWsService"]
            WebUI["ESP3DWebUiService\nWebUI über WS"]
            WsData["ESP3DWsDataService\nDaten-Streaming"]
            mDNS["ESP3DmDNS"]
            SSDP["ESP3Dssdp"]
            Auth["ESP3DAuthentication\nDienst"]
            Notif["ESP3DNotifications\nDienst"]
            Time["TimeService\nNTP"]
        end
    end

    ESP3DX --> NetMgr
    Settings --> NetMgr
    NetMgr --> NetTask
    NetTask --> WiFiClient
    WiFiClient --> STA
    WiFiClient --> AP
    STA -->|Netzwerk bereit| HTTP
    STA -->|Netzwerk bereit| WS
    STA -->|Netzwerk bereit| mDNS
    STA -->|Netzwerk bereit| SSDP
    STA -->|Netzwerk bereit| Auth
    STA -->|Netzwerk bereit| Notif
    STA -->|Nur STA| Time
    AP -->|Netzwerk bereit| HTTP
    AP -->|Netzwerk bereit| WS
    AP -->|Netzwerk bereit| Auth
    Time -->|status_bar_label| Values
    WS --> WebUI
    WS --> WsData
```

### Startsequenz der Dienste

```mermaid
sequenceDiagram
    participant App as app_main / ESP3DX
    participant Net as ESP3DNetwork
    participant WiFi as ESP3DWifiClient
    participant Svc as ESP3DNetworkServices

    App->>Net: begin()
    Net->>Net: Modus aus NVS lesen
    Net->>WiFi: Start (STA oder AP)
    WiFi-->>Net: CONNECTED-Ereignis
    Net->>Svc: begin()
    Svc->>Svc: HTTP-Server-Start
    Svc->>Svc: WebSocket-Server-Start
    Svc->>Svc: mDNS-Start
    Svc->>Svc: SSDP-Start
    Svc->>Svc: Auth-Dienst-Start
    Svc->>Svc: Benachrichtigungen starten
    Svc->>Svc: TimeService.begin() [nur STA]

    loop networkTask-Überwachung
        WiFi-->>Net: DISCONNECTED-Ereignis
        Net->>Svc: end() - alle Dienste stoppen
        Net->>WiFi: neu verbinden
        WiFi-->>Net: CONNECTED-Ereignis
        Net->>Svc: begin() - Dienste neu starten
    end
```

### Routing des HTTP-Service-Handlers

```mermaid
graph LR
    Client["HTTP-Client\n(Browser / Tool)"]
    HTTP["ESP3DHttpService\nesp-idf httpd"]
    Auth["ESP3DAuthentication\nService"]

    Client -->|Anfrage| HTTP
    HTTP -->|Sitzung prüfen| Auth
    HTTP -->|GET WebUI-Assets| Cache["ESP3DWebUiPsramCache\nCache mit PSRAM"]
    HTTP -->|GET/POST /files| Flash["Flash-FS-Handler\nesp3d_files.cpp"]
    HTTP -->|GET/POST /sdfiles| SD["SD-FS-Handler\nesp3d_sdfiles.cpp"]
    HTTP -->|PROPFIND / PUT / DELETE| WebDAV["WebDAV-Handler\nesp3d_webdav_propfind.cpp"]
```

### Benachrichtigungsanbieter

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

## Feature-Flags zur Build-Zeit

Features werden über OPTION()-Deklarationen in `CMakeLists.txt` ausgewählt, in `cmake/features.cmake` zu Defines konvertiert und in `cmake/sanity_check.cmake` validiert.

| Feature | CMake-Option | Standard | Hinweise |
|---|---|---|---|
| HTTP-Server + WebUI | `WEBUI_SERVER` | ON | Deaktiviert, wenn `SOCKET_CLIENT_SERVICE` ON |
| WebSocket-Server | `WS_SERVER_SERVICE` | ON | Deaktiviert, wenn `SOCKET_CLIENT_SERVICE` ON |
| mDNS | `MDNS_SERVICE` | ON | Erfordert WiFi |
| SSDP | `SSDP_SERVICE` | ON | Deaktiviert, wenn `SOCKET_CLIENT_SERVICE` ON |
| WiFi-CNC-Socket-Client | `SOCKET_CLIENT_SERVICE` | OFF | Schließt sich mit WebUI / SSDP / WS aus |
| Benachrichtigungen | `NOTIFICATION_SERVICE` | — | — |
| NTP-Zeit | `ESP3D_TIMESTAMP_FEATURE` | — | Zur Laufzeit nur im STA-Modus |

---

## Kernkomponenten

| Klasse / Datei | Pfad | Rolle |
|---|---|---|
| `ESP3DNetwork` | `main/modules/network/esp3d_network.h` | Orchestrierung auf oberster Ebene — verwaltet den Lebenszyklus der Dienste |
| `ESP3DXNetwork` / `networkTask` | `main/modules/network/esp3d_x_network.h/.cpp` | FreeRTOS-Task-Wrapper für die Netzwerkschleife |
| `ESP3DNetworkServices` | `main/modules/network/esp3d_network_services.h` | Startet/beendet alle abhängigen Dienste atomar |
| `ESP3DWifiClient` / `ESP3DIpInfos` | `main/modules/wifi/esp3d_wifi_client.h` | WiFi-Treiber auf niedriger Ebene; stellt IP-Informationen bereit |
| `ESP3DHttpService` | `main/modules/http/esp3d_http_service.h` | esp-idf HTTP-Server; Datei- und WebUI-Auslieferung |
| `PostUploadContext` | `main/modules/http/esp3d_http_service.h` | Upload-Status für Multipart-POST-Handler |
| `ESP3DWebUiPsramCache` | `main/modules/http/esp3d_webui_psram_cache.h` | Asset-Cache mit PSRAM für WebUI-Dateien |
| `ESP3DWebSocketConfig` / `ESP3DWebSocketInfos` | `main/modules/websocket_server/esp3d_ws_service.h` | Basis des WebSocket-Servers (Konfiguration + Status pro Client) |
| `ESP3DWebUiService` | `main/modules/websocket_server/esp3d_webui_service.h` | WebUI-Kanal über WebSocket |
| `ESP3DWsDataService` / `ESP3DWsTransferInfo` | `main/modules/websocket_server/esp3d_ws_data_service.h` | Echtzeit-Streaming der Daten des CNC-Handbediengeräts |
| `ESP3DmDNS` | `main/modules/mdns/esp3d_mdns.h` | Ankündigung des Geräts über mDNS |
| `ESP3Dssdp` | `main/modules/ssdp/esp3d_ssdp.h` | SSDP-/UPnP-Geräteerkennung (kapselt `SSDP_IDF`) |
| `ESP3DAuthenticationService` | `main/modules/authentication/esp3d_authentication.h` | Sitzungsbasierte Authentifizierung für HTTP und WS |
| `ESP3DAuthenticationRecord` | `main/modules/authentication/esp3d_authentication_records.h` | Zugangsdatensatz pro Sitzung |
| `ESP3DNotificationsService` | `main/modules/notifications/esp3d_notifications_service.h` | Versand von Push-Benachrichtigungen an externe Anbieter |
| `TimeService` | `main/modules/time/esp3d_time_service.h` | NTP-Synchronisierung (nur STA) und manuelles `settimeofday` |

### a14-Änderungen in diesem Bereich

- **Funk vs. CNC-Verbindung:** Die Schichten für WiFi, Netzwerk und Netzwerkdienste schreiben `connection_status` / `server_status` nur, wenn der Funk die CNC-Verbindung darstellt (`ESP3DNetwork::radioIsCncLink()`); [ESP109] ermöglicht dem Setup-AP-Fallback, dem STA-Netzwerk wieder beizutreten. Siehe [network.md](network.md), [wifi.md](wifi.md).
- **HTTP:** PSRAM-Cache der WebUI mit Mutex-Schutz und `invalidate()`, Härtung des WebDAV-Protokolls (411, COPY / MOVE mit demselben Pfad abgelehnt, kein `Content-Length` bei Chunked-Antworten). Siehe [http_service.md](http_service.md).
- **WebSocket / Authentifizierung:** Level wird bei jeder Zeile und jedem Binärframe geprüft, `/ws` an eine gültige HTTP-Sitzung gebunden, Broadcast-Daten nur an autorisierte Sockets, `[ESP510]` HTTP-/STREAM-Timeouts, `[ESP500]LOGOUT`. Siehe [websocket_server.md](websocket_server.md), [authentication.md](authentication.md), [esp3d_x_stream_authentication.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_x_stream_authentication.md).
- Der native USB-CDC-Geräteclient (`main/modules/usb_cdc_device/`) ist kein Netzwerkdienst: Er ist zusammen mit den Transports in [Communication_Transports.md](Communication_Transports.md) dokumentiert.

---

## Dokumentationsverweise

- `docs/architecture/connection_management.md` — Lebenszyklus der Verbindung, Statuscodes (`U`, `T`, `C`, `?`, `A`)
- `docs/features/feature_resource_matrix.md` — Tabelle zur Exklusivität der WiFi-/CNC-Transports, Ressourcen-Budgets (§2–§4)
- `docs/features/mdns.md` — über mDNS registrierte Dienste und Referenz zum TXT-Datensatz `_device-info._tcp`
- `esp3d.io/esp3d-starlight/docs/specs/websockets_protocol_V1.md` — WebSocket-Endpunkte, V1-Binärprotokoll, Serverleitfaden
- `docs/guides/esp32_memory_constraints.md` — Heap-Fragmentierung bei serieller CNC + WiFi-Remote (Abschnitt Fragmentierungs-Playbook)
- `docs/features/features.md` — Matrix Hardware / Konnektivität / Dienste × SKU; §9 Backlog (HTTPS, WSS)

## Verwandte Module

- [http_service](http_service.md)
- [network](network.md), [wifi](wifi.md), [websocket_server](websocket_server.md), [authentication](authentication.md)
- [notifications](notifications.md)
- [ssdp_service](ssdp_service.md)
- [time_service](time_service.md)
- [embedded_webui](embedded_webui.md)


## Design-Dokumente (Repository)

- [websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md)
- [authentication_lifecycle.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md)
- [esp3d_x_stream_authentication.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_x_stream_authentication.md)
- [notifications_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/notifications_system.md)
