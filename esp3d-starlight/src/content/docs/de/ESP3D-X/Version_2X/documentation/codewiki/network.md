---
title: "Modul Network & Web Services"
---

# Modul Network & Web Services

## Einführung

Das Modul **Network & Web Services** ist die zentrale Konnektivitätsschicht der Pibot CNC Pendant-Firmware. Es verantwortet den gesamten Funklebenszyklus — von der reinen Hardware-Inbetriebnahme bis hin zu den Diensten auf Anwendungsebene, die es dem Handbediengerät ermöglichen, mit einem CNC-Controller zu kommunizieren, eine WebUI bereitzustellen und sich im lokalen Netzwerk anzukündigen.

Das Modul läuft in einem einzigen dedizierten FreeRTOS-Task auf **Core 0**, geschützt durch einen binären Mutex. Alle Teildienste (HTTP-Server, WebSocket-Server, mDNS, SSDP, Authentifizierung, NTP, Benachrichtigungen und CNC-Transporte) werden **erst gestartet, nachdem die ausgewählte Funkschnittstelle vollständig betriebsbereit ist**, was eine stabile Initialisierung trotz der engen Speicherbeschränkungen des ESP32 gewährleistet.

### Zentrale Aufgaben

| Aufgabe | Eigentümer |
|---|---|
| Zustandsmaschine für den Funkmodus (WiFi / Bluetooth / aus) | `ESP3DNetwork` |
| Task-Lebenszyklus und Mutex von FreeRTOS | `ESP3DXNetwork` / `networkTask` |
| WiFi-STA-Verbindung, erneuter Verbindungsaufbau, statische IP | `ESP3DWifiClient` |
| WiFi-AP-Provisionierungsmodus | `ESP3DWifiClient` |
| Bluetooth Classic SPP (serielles Profil) | `ESP3DBTSerialClient` |
| Bluetooth BLE (GATT-Client) | `ESP3DBTBleClient` |
| HTTP-/HTTPS-Server und REST-Handler | `ESP3DHttpService` |
| WebSocket-Server — WebUI-Kanal | `ESP3DWebUiService` |
| WebSocket-Server — Binärdatenkanal | `ESP3DWsDataService` |
| mDNS-/Bonjour-Ankündigungen und Scan | `ESP3DmDNS` |
| SSDP-/UPnP-Geräteerkennung | `ESP3Dssdp` |
| Sitzungsbasierte Authentifizierung | `ESP3DAuthenticationService` |
| NTP-Zeitsynchronisierung | `TimeService` |
| Push-Benachrichtigungen (Telegram, E-Mail usw.) | `ESP3DNotificationsService` |
| TCP-Socket-CNC-Transport (Telnet-Stil) | `ESP3DSocketClient` |
| WebSocket-CNC-Transport | `ESP3DWebsocketClient` |

---

## Modularchitektur

```mermaid
graph TB
    subgraph "Kern 0 · Netzwerk-Task"
        XNet["ESP3DXNetwork\nTask-Starter"]
        NT["networkTask\nFreeRTOS-Task"]
        SEM["xNetworkSemaphore\nBinäre Mutex"]
        NET["ESP3DNetwork\nFunk-Orchestrator"]
        SVC["ESP3DNetworkServices\nDiensteverwaltung"]
    end

    subgraph "Funkschicht"
        WIFI["ESP3DWifiClient\nSTA + AP"]
        BTS["ESP3DBTSerialClient\nBluetooth SPP"]
        BLE["ESP3DBTBleClient\nBluetooth BLE"]
    end

    subgraph "Application Services (Nur WiFi)"
        HTTP["ESP3DHttpService\nHTTP-/HTTPS-Server"]
        WSUI["ESP3DWebUiService\nWebSocket - WebUI"]
        WSDT["ESP3DWsDataService\nWebSocket - Data"]
        MDNS["ESP3DmDNS\nmDNS / Bonjour"]
        SSDP["ESP3Dssdp\nSSDP / UPnP"]
        AUTH["ESP3DAuthenticationService\nSession Auth"]
        NTP["TimeService\nNTP"]
        NOTIF["ESP3DNotificationsService\nPush Notifications"]
    end

    subgraph "CNC Transports (von Services gestartet)"
        SC["ESP3DSocketClient\nTCP Raw Socket"]
        WSC["ESP3DWebsocketClient\nWebSocket Client"]
    end

    XNet -->|"esp3d_task_create_pinned\nCore 0"| NT
    NT --> SEM
    NT -->|"begin / handle"| NET
    XNet -->|"verarbeiten"| NET
    NET --> WIFI
    NET --> BTS
    NET --> BLE
    NET -->|"wenn WiFi bereit ist"| SVC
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

## Kernkomponenten

### `ESP3DXNetwork` — Task-Starter

**Dateien:** `main/modules/network/esp3d_x_network.h` / `esp3d_x_network.cpp`

`ESP3DXNetwork` ist der Einstiegspunkt, der von [`ESP3DX::begin()`](Core_Platform_and_Infrastructure.md) während der Initialisierung der Firmware aufgerufen wird. Seine einzige Aufgabe besteht darin, die FreeRTOS-Task `networkTask` mit pin-create zu erstellen und anschließend alle periodischen Arbeiten über die Task-Schleife an `ESP3DNetwork::handle()` zu delegieren.

```cpp
bool ESP3DXNetwork::begin() {
    // Pins networkTask to NETWORK_TASK_CORE (Core 0)
    BaseType_t res = esp3d_task_create_pinned(networkTask, "tftNetwork",
                                              STACKDEPTH, NULL,
                                              TASKPRIORITY, &xHandle, TASKCORE);
}
```

Die globale Instanz `esp3dXnetwork` wird intern von der Task-Schleife verwendet. Kein anderes Modul ruft sie direkt auf.

---

### `networkTask` — Task-Body von FreeRTOS

**Datei:** `main/modules/network/esp3d_x_network.cpp`

Dies ist die Hauptschleife für alle Netzwerkaktivitäten. Sie läuft auf **Core 0** und kehrt nie zurück.

```mermaid
flowchart TD
    A([Aufgabenstart]) --> B[xNetworkSemaphore erstellen]
    B --> C{WIFI_FEATURE?}
    C -->|Ja| D[esp_netif_init\nesp_event_loop_create_default]
    C -->|Nein| E[esp3dNetwork.begin]
    D --> E
    E --> F{Endlos schleifen}
    F --> G[10 ms warten]
    G --> H[Mutex sperren]
    H --> I[esp3dXnetwork.handle]
    I --> J[esp3dNetwork.handle\nesp3d_sensor.handle]
    J --> K[Mutex zuweisen]
    K --> F
```

Die Mutex (`xNetworkSemaphore`) serialisiert gleichzeitigen Zugriff. Jeder andere Task, der Netzwerk-APIs aufruft, muss zuerst diesen Semaphor erwerben.

---

### `ESP3DNetwork` — Radio-Orchestrator

**Datei:** `main/modules/network/esp3d_network.h`

`ESP3DNetwork` ist ein **finaler Singleton** (`esp3dNetwork`), der die Zustandsmaschine für den Radio-Modus besitzt. Er wählt aus, welches Radio-Back-End aktiv ist, und verwaltet alle Moduswechsel.

#### Radio-Modus-Enum

```mermaid
stateDiagram-v2
    [*] --> off : begin() / Standard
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

    wifi_sta --> wifi_ap : Moduswechsel
    bluetooth_serial --> bluetooth_ble : Moduswechsel
```

| `ESP3DRadioMode` | Wert | Beschreibung |
|---|---|---|
| `off` | 0 | Radio deaktiviert |
| `wifi_sta` | 1 | WiFi-Station — verbindet sich mit einem vorhandenen AP |
| `wifi_ap` | 2 | WiFi-Zugriffspunkt — stellt sein eigenes Netzwerk bereit |
| `wifi_ap_config` | 3 | WiFi-AP-Konfiguration / Captive Portal |
| `bluetooth_serial` | 4 | Bluetooth Classic (SPP-Profil) |
| `bluetooth_ble` | 5 | Bluetooth Low Energy (GATT) |
| `wifi_ap_limited` | 6 | WiFi-AP mit eingeschränkter Funktionalität |
| `none` | 7 | Radio initialisiert, aber im Leerlauf |

**Boot-Validierung (a14):** Ein aus NVS gelesener Radio-Modus, der keinen gültigen Wert darstellt (zum Beispiel 255, gespeichert von `[ESP110]WIFI-STA`, bevor die Einstellung validiert wurde), wird durch den Standardwert ersetzt, anstatt das Radio in einem undefinierten Zustand zu belassen.

**STA-Wiederbeitritt aus dem Setup-Fallback (`[ESP109]`, a14):** Wenn ein Start von `wifi_sta` fehlschlägt und das Setup-AP (`wifi_ap_config`) als Fallback gestartet wird, wird `_in_sta_fallback` gesetzt (und `"Waiting for STA network"` wird an alle Clients gesendet, wenn die Einstellung `esp3d_sta_fallback_retry` aktiviert ist). Alle 2 Minuten (`STA_FALLBACK_RETRY_INTERVAL_MS`) sucht `handleStaFallbackRetry()` im Netzwerk-Task nach der konfigurierten STA-SSID (blockierend, etwa 2 s, auf diese SSID gefiltert, sodass keine AP-Liste im RAM gehalten wird), im APSTA-Modus, damit das AP weiterläuft. Ist die SSID sichtbar, sendet es `"STA network found, reconnecting"` und ruft `setMode(wifi_sta)` auf; schlägt dieser Versuch fehl, greift `setMode()` wie beim Booten auf das Setup-AP zurück. Der Wiederholungsversuch wird übersprungen, solange eine Station das Setup-AP verwendet (ein Scan wechselt den Kanal), solange ein anderer Scan läuft (die Ansicht WiFi Scan und `[ESP410]` wechseln selbst zu APSTA), wenn die Einstellung deaktiviert ist oder wenn der gespeicherte Radio-Modus nicht `wifi_sta` ist. Jede andere Modusänderung löscht `_in_sta_fallback`.

> ⚠️ **Gegenseitiger Ausschluss:** WiFi und Bluetooth können auf dieser Hardware nicht gleichzeitig laufen (kein PSRAM). `cmake/sanity_check.cmake` erzwingt dies zur Build-Zeit. Siehe [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md).

#### Wichtige Methoden

| Methode | Beschreibung |
|---|---|
| `begin()` | Liest den Modus aus den NVS-Einstellungen, startet das konfigurierte Radio-Back-End |
| `handle()` | Wird alle 10 ms aufgerufen — fragt den aktiven Transport ab und löst Service-Updates aus |
| `end()` | Stoppt alle aktiven Services und das Radio |
| `setMode(mode, restart)` | Synchroner Moduswechsel; stoppt den aktuellen Modus, startet den neuen |
| `setModeAsync(mode)` | Stellt eine Modusänderung zur Ausführung beim nächsten `handle()`-Tick ein (sicher aus Callbacks heraus). `_async_radio_mode` ist ein `std::atomic`, das mit `exchange(none)` verbraucht wird, sodass eine Anfrage, die gestellt wird, während `handle()` die vorherige verbraucht, nie verloren geht (a14) |
| `radioIsCncLink()` (statisch, a14) | `true`, wenn der CNC-Ausgabe-Client über das Radio läuft (Socket-/WebSocket-Client, BT seriell / BLE). Nur dann dürfen die Radio-Schichten (WiFi, Netzwerk, Netzwerk-Services) `connection_status` / `server_status` schreiben; bei einer seriellen / UART Ext / USB-Ausgabe dient das Radio dem Fernzugriff oder Debug-Zugriff und diese Werte gehören zum CNC-Transport. Schreibvorgänge der Radio-Schicht laufen über `setCncLinkStatus()` |
| `getLocalIp()` | Gibt `ESP3DIpInfos` (IP + DNS) für die aktive STA-Schnittstelle zurück |
| `getBTMac()` | Gibt die Bluetooth-MAC-Adresse als String zurück |

---

### `ESP3DNetworkServices` — Service-Manager

**Datei:** `main/modules/network/esp3d_network_services.h`

`ESP3DNetworkServices` startet alle Services auf Anwendungsebene, sobald der WiFi-Stack bereit ist. Es verwendet **verzögerten Start** mit absoluten Fristen, um die Verzögerung bei der IP-Zuweisung durch WiFi abzufangen und enges Polling zu vermeiden.

```mermaid
sequenceDiagram
    participant NET as ESP3DNetwork
    participant SVC as ESP3DNetworkServices
    participant AUTH as Authentifizierung
    participant HTTP as HTTP-Dienst
    participant WS as WebSocket-Dienste
    participant MDNS as mDNS
    participant SSDP as SSDP
    participant NTP as Zeitdienst
    participant NOTIF as Benachrichtigungen

    NET->>SVC: begin() [nach Erhalt der IP-Adresse]
    SVC->>AUTH: begin()
    SVC->>HTTP: begin()
    HTTP->>WS: WebSocket-Handler registrieren
    SVC->>NTP: begin()
    SVC->>NOTIF: begin()
    Note over SVC,MDNS: Verzögert um ~500 ms (vermeidet lwIP-Race)
    SVC-->>MDNS: begin() [nach Fristablauf]
    Note over SVC,SSDP: Verzögert ~500 ms
    SVC-->>SSDP: begin() [nach Fristablauf]
    Note over SVC: Socket / WS-Client gestartet\nif SOCKET_CLIENT / WS_CLIENT feature ON
    SVC-->>SVC: SocketClient / WsClient begin()
```

Der Zustand des verzögerten Starts wird pro Service mit booleschen Flags und `int64_t`-Zeitstempeln für die Fristen verfolgt:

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

> ℹ️ `esp3dNetworkServices` wird nur instanziiert, wenn `ESP3D_WIFI_FEATURE` aktiviert ist.

---

## WiFi-Submodul

**Dateien:** `main/modules/wifi/esp3d_wifi_client.h`, `esp3d_wifi_sta.cpp`, `esp3d_wifi_ap.cpp`

`ESP3DWifiClient` (global `esp3dWifiClient`) verwaltet beide Netifs (STA und AP) über den ESP-IDF-WiFi-Treiber. Eine einzige FreeRTOS-Ereignisgruppe (`_s_wifi_event_group`) synchronisiert den Verbindungsstatus mit dem Netzwerk-Task.

### WiFi-STA-Verbindungsablauf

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
    alt IP erhalten (IP_EVENT_STA_GOT_IP)
        EVT-->>VAL: connection_status = "C"
        EVT->>WC: WIFI_CONNECTED_BIT gesetzt
        WC-->>NW: connect() gibt true zurück
        NW->>NW: esp3dNetworkServices.begin()
    else Authentifizierung fehlgeschlagen (falsches Passwort)
        EVT-->>VAL: connection_status = "A"
        EVT->>WC: disableAutoReconnect()
        EVT->>WC: WIFI_FAIL_BIT setzen
        WC-->>NW: connect() gibt false zurück
    else Verbindung trennen / erneut versuchen
        EVT-->>VAL: connection_status = "?"
        EVT->>WC: esp_wifi_connect() [Wiederholungsschleife]
    else Maximale Zahl an Wiederholungen überschritten
        EVT->>WC: WIFI_FAIL_BIT setzen
        WC-->>NW: connect() gibt false zurück
    end
```

### Werte des Verbindungsstatus

Wird an [`ESP3DValues`](Core_Platform_and_Infrastructure.md) (`ESP3DValuesIndex::connection_status`) veröffentlicht und von der UI-Schicht verwendet (siehe [UI-Framework & Ansichten](UI_Framework_and_Screens.md)). Seit a14 schreiben die WiFi- und Netzwerkschichten diesen Wert (und `server_status`) nur, wenn der Funk die CNC-Verbindung ist (`ESP3DNetwork::radioIsCncLink()`); andernfalls verwaltet der CNC-Transport beide Werte.

| Wert | Bedeutung | Auslöser |
|---|---|---|
| `"U"` | Nicht verbunden — kein Funk aktiv | `ESP3DNetwork::startNoRadioMode()` |
| `"T"` | Verbindung wird versucht — STA-Verbindung läuft | `WIFI_EVENT_STA_START`-Handler |
| `"C"` | Verbunden — IP erhalten, Dienste laufen | `IP_EVENT_STA_GOT_IP`-Handler |
| `"?"` | Unbekannt / verloren — erneuter Versuch oder Zeitüberschreitung | `WIFI_EVENT_STA_DISCONNECTED` / `IP_EVENT_STA_LOST_IP` |
| `"A"` | Authentifizierung fehlgeschlagen — falsches Passwort, kein weiterer Versuch | `WIFI_REASON_AUTH_FAIL` / `WIFI_REASON_4WAY_HANDSHAKE_TIMEOUT` |

### Logik zur automatischen Wiederverbindung

```mermaid
flowchart LR
    A[DISCONNECTED-Ereignis] --> B{Grund?}
    B -->|AUTH_FAIL oder\n4WAY_TIMEOUT| C[disableAutoReconnect\nstatus = A\nFAIL_BIT setzen]
    B -->|Sonstiges| D{autoReconnect\ndeaktiviert?}
    D -->|ja| E[Getrennt bleiben\nstatus = ?]
    D -->|nein| F{retry_num <\nMAX_RETRY?}
    F -->|ja| G[esp_wifi_connect\nretry_num++]
    F -->|nein| H[Set FAIL_BIT\nstatus = ?\nretry_num = 0]
```

`disableAutoReconnect()` wird ebenfalls durch `userDisconnect()` gesetzt (vom Benutzer über die UI ausgelöste Trennung der Verbindung). Sie wird bei jedem `WIFI_EVENT_STA_START`-Ereignis zurückgesetzt, damit explizite Moduswechsel und Neustarts normal funktionieren.

### Struktur von `ESP3DIpInfos`

```cpp
struct ESP3DIpInfos {
    esp_netif_ip_info_t ip_info;    // IP / netmask / gateway
    esp_netif_dns_info_t dns_info;  // Primary DNS
};
```

Wird von `ESP3DWifiClient::getLocalIp()` befüllt und vom HTTP-Dienst, von mDNS und von SSDP verwendet.

---

## Bluetooth-Submodule

> ⚠️ WiFi und Bluetooth sind auf dieser Plattform **sich gegenseitig ausschließend**. Das CMake-Build-System verbietet, beide gleichzeitig zu aktivieren.

### Bluetooth Classic SPP — `ESP3DBTSerialClient`

**Dateien:** `main/modules/bt_serial/`  
Siehe [Kommunikationstransporte](Communication_Transports.md) für vollständige Details zu den Transporten.

Der Client implementiert eine Verbindungsmaschine mit vier Zuständen und teilt die für alle CNC-Transports gemeinsamen Muster für Init-Kommando und Auto-Reconnect:

```mermaid
stateDiagram-v2
    [*] --> DISCONNECTED
    DISCONNECTED --> CONNECTING : connect()
    CONNECTING --> STABILIZING : SPP_OPEN_EVT
    STABILIZING --> CONNECTED : Stabilisierungsverzögerung (500 ms)
    CONNECTED --> DISCONNECTED : SPP_CLOSE_EVT / Fehler
    CONNECTING --> DISCONNECTED : AUTH_FAIL / Zeitüberschreitung
```

Wichtige Implementierungsdetails:
- `sendInitCommand()` wird einmal nach dem Übergang `STABILIZING → CONNECTED` gesendet
- RX-Puffer für die Zeilenzusammenstellung mit Flush-Timeout von 1 500 ms (wie bei der seriellen UART-Schnittstelle)
- Drosselung von 5 000 ms für Wiederholungen des Init-Commands
- `pthread_mutex_t`-Schutz für TX-Warteschlange, RX-Warteschlange, RX-Puffer und Verbindungsstatus

### Bluetooth BLE — `ESP3DBTBleClient`

**Dateien:** `main/modules/bt_ble/`  
Siehe [Kommunikationstransporte](Communication_Transports.md) für vollständige Details zu den Transports.

- Implementiert GATTC (Client), um eine Verbindung zu einem CNC-Controller herzustellen, der einen UART-over-BLE-Dienst anbietet
- MTU-Verhandlung (standardmäßig 23 Bytes, maximal 247 Bytes für BTT-Module)
- Identisches Auto-Reconnect-Muster und identisches Init-Command-Protokoll wie bei BT Serial

---

## HTTP-Dienst

**Dateien:** `main/modules/http/`

`ESP3DHttpService` (global `esp3dHttpService`) ist ein auf ESP-IDF `httpd` basierender Server, der die eingebettete WebUI ausliefert, die REST-Befehlsschnittstelle bereitstellt und WebSocket-Upgrades für UI- und Datenkanäle hostet.

### Registrierte URL-Handler

| Pfad | Methode(n) | Beschreibung |
|---|---|---|
| `/` | GET | Root-Weiterleitung zum WebUI-Index |
| `/command` | GET / POST | Ausführung von ESP3D-Befehlen |
| `/config` | GET | JSON-Konfigurationsexport |
| `/login` | POST | Session-Anmeldung (Authentifizierung aktiviert) |
| `/files` | GET / POST | Durchsuchen und Hochladen im Flash-Dateisystem |
| `/sdfiles` | GET / POST | Durchsuchen und Hochladen auf der SD-Karte |
| `/updatefw` | POST | OTA-Firmware- / Rohpartitions-Update |
| `/description.xml` | GET | SSDP-UPnP-Schema (SSDP aktiviert) |
| `/favicon.ico` | GET | Browser-Favicon |
| `/ws` | WS-Upgrade | WebSocket — WebUI-Kanal |
| `/wsdata` | WS-Upgrade | WebSocket — binärer Datenkanal |
| `/webdav/*` | DAV-Verben | WebDAV-Dateizugriff (WebDAV aktiviert) |
| `/snap` | GET | Kameraaufnahme (Kamera aktiviert) |

### Konten für Datei-Uploads

Multi-Part-Uploads werden über `PostUploadContext`-Strukturen geleitet — eine pro Upload-Ziel — sodass jedes Ziel seinen eigenen Writer und Abschluss-Handler bereitstellen kann:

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

Upload-Ziele: Flash-Dateisystem, SD-Karte, OTA-Firmware, rohe Partition (`ui_resources` usw.).

### WebUI-PSRAM-Cache

Wenn PSRAM verfügbar ist, lädt `ESP3DWebUiPsramCache` WebUI-Dateien vom Flash-Speicher in den PSRAM vor, um eine schnellere HTTP-Auslieferung zu ermöglichen. Eine `.gz`-komprimierte Variante wird gegenüber der einfachen Datei bevorzugt, wenn beide existieren. Seit a14 ist er mutex-geschützt, wird vor `httpd_start()` neu ongebaut, und einzelne Einträge können mit `invalidate(path)` verworfen werden; siehe [http_service.md](http_service.md).

```mermaid
flowchart LR
    A["HTTP GET /index.html"] --> B{Cache hit\nin PSRAM?}
    B -->|ja| C[Serve directly\nfrom PSRAM]
    B -->|nein| D[Stream from\nflash filesystem]
```

Der Cache wird beim Dienststart und nach Flash-Schreibvorgängen (Uploads, WebDAV) neu aufgebaut; `invalidate()` verwirft einen einzelnen veralteten Eintrag (WebSocket-Upload, `preferences.json`).

---

## WebSocket-Dienste

**Dateien:** `main/modules/websocket_server/`

Zwei WebSocket-Dienste sind als Handler auf dem HTTP-Server registriert und werden nach ihrem Pfad unterschieden.

### `ESP3DWebUiService` — WebUI-Kanal (`/ws`)

Vererbt `ESP3DWsService`. Bearbeitet den Echtzeit-Befehls-/Statuskanal, der von der eingebetteten Browser-Schnittstelle genutzt wird:
- Sendet JSON-Benachrichtigungen an verbundene WebUI-Clients über `pushNotification()`
- Verarbeitet ESP3D-Befehle im Textformat aus der Browser-→-CNC-Pipeline
- Validiert Authentifizierungssitzungen beim Öffnen des WebSocket

### `ESP3DWsDataService` — Binärer Datenkanal (`/wsdata`)

Vererbt `ESP3DWsService`. Implementiert das binäre V1-Übertragungsprotokoll für Dateiübertragungen:

```mermaid
sequenceDiagram
    participant C as WS-Client
    participant S as ESP3DWsDataService

    C->>S: STATUS_REQUEST (Binärframe)
    S->>C: Statusframe

    C->>S: UPLOAD_START + Dateiname + Größe
    loop pro Paket
        S->>C: UPLOAD_PACKET_ACK (packet_id)
        C->>S: UPLOAD_PACKET (Nutzdaten)
    end
    C->>S: UPLOAD_END
    S->>C: UPLOAD_ACK

    C->>S: DOWNLOAD_START + Pfad
    loop pro Paket
        S->>C: DOWNLOAD_PACKET (Nutzlast)
        C->>S: DOWNLOAD_PACKET_ACK
    end
    S->>C: DOWNLOAD_END
    C->>S: DOWNLOAD_END_ACK
```

Jeder verbundene Client wird von `ESP3DWebSocketInfos` verfolgt:

```cpp
struct ESP3DWebSocketInfos {
    int socket_id;
    struct sockaddr_storage source_addr;
    char *buffer;
    uint buf_position;
    char session_id[25];   // populated when ESP3D_AUTHENTICATION_FEATURE is ON
};
```

Für die vollständige Spezifikation des Binärprotokolls siehe [`esp3d.io/esp3d-starlight/docs/specs/websockets_protocol_V1.md`](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md).

---

## Entdeckungsdienste

### mDNS — `ESP3DmDNS`

**Datei:** `main/modules/mdns/esp3d_mdns.h`

Registriert das CNC-Handbediengerät im lokalen Netzwerk unter seinem konfigurierten Hostnamen und meldet alle aktiven Dienste als mDNS-TXT-Records. Stellt außerdem eine Scan-API bereit, die von [`server_scan_screen`](UI_Framework_and_Screens.md) verwendet wird, um ESP3D-Geräte in der Nähe zu finden.

```mermaid
sequenceDiagram
    participant SVC as ESP3DNetworkServices
    participant DNS as ESP3DmDNS
    participant NET as Lokales Netzwerk

    SVC->>DNS: begin() [verzögert ~500 ms nach der IP]
    DNS->>DNS: mdns_init()
    DNS->>DNS: registerDeviceInfoService()
    DNS->>DNS: registerAnnouncedServices()
    DNS->>NET: _http._tcp, _esp3d._tcp, _device-info._tcp bekannt geben
    loop handle() in jedem Zyklus
        DNS->>DNS: refreshAnnouncements() [falls erforderlich]
    end
```

Wichtige Methoden:

| Methode | Beschreibung |
|---|---|
| `begin()` | Initialisiert mDNS und registriert alle Dienste |
| `refreshAnnouncements()` | Registriert nach einem Dienstneustart erneut |
| `servicesScan(service, proto)` | Sucht nach `_esp3d._tcp`-Peers |
| `getRecord(pos)` | Gibt ein Scanergebnis anhand des Index zurück |
| `freeServiceScan()` | Gibt den Speicher des Scanergebnisses frei |

Eine vollständige Referenz zum TXT-Datensatz finden Sie unter [`docs/features/mdns.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/mdns.md).

### SSDP — `ESP3Dssdp`

**Dateien:** `main/modules/ssdp/esp3d_ssdp.h`, `components/SSDP_IDF/`

Implementiert das UPnP Simple Service Discovery Protocol. Es antwortet auf M-SEARCH-Multicast-UDP-Pakete auf `239.255.255.255:1900` und stellt die Gerätebeschreibungs-XML über den HTTP-Endpunkt `/description.xml` bereit.

Die SSDP-Aufgabe wird über `ssdp_config_t` konfiguriert, mit Feldern für die UPnP-UUID, den freundlichen Namen, das Modell, den Hersteller, die Präsentations-URL und die Dienstbeschreibungen.

> ⚠️ **Build-Bedingung:** `SSDP_SERVICE` ist **verboten**, wenn `SOCKET_CLIENT_SERVICE` ON ist. Siehe `cmake/sanity_check.cmake` und [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md).

---

## Authentifizierungsdienst

**Dateien:** `main/modules/authentication/`

`ESP3DAuthenticationService` verwaltet die sitzungsbasierte Authentifizierung für alle verbundenen Clients (HTTP, WebSocket, Socket-Server).

### Sitzungsdatensatz

```cpp
struct ESP3DAuthenticationRecord {
    ESP3DAuthenticationLevel level;  // guest | user | admin
    int socket_id;
    ESP3DClientType client_type;     // http | ws_webui | ws_data | socket_server
    char session_id[25];
    int64_t last_time;               // last activity timestamp (ms)
};
```

### Lebenszyklus der Sitzung

```mermaid
flowchart TD
    A[Client verbindet sich] --> B["create_session_id\n(source_addr + socket_id)"]
    B --> C[createRecord\nlevel = guest]
    C --> D{"Login POST\nmit Passwort"}
    D -->|admin-Passwort| E[updateRecord\nlevel = admin]
    D -->|Benutzer-Passwort| F[updateRecord\nlevel = user]
    D -->|falsch| G[Gibt 403 / nicht authentifiziert zurück]
    E & F --> H{"Periodischer Aufruf von handle()"}
    H --> I[purgeExpiredSessions\nbasierend auf der Einstellung session_timeout]
    H --> J[Client trennt die Verbindung]
    J --> K["clearSession\n(socket_id + client_type)"]
```

Sitzungen werden durch `pthread_mutex_t _sessions_mutex` geschützt, da auf die Liste gleichzeitig von den httpd-Worker-Threads, dem Socket-Server-Task, dem WebSocket-Dienst und `handle()` zugegriffen wird.

Ausführliche Authentifizierungsabläufe finden Sie in [`docs/architecture/authentication_lifecycle.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md).

---

## Zeitdienst

**Datei:** `main/modules/time/esp3d_time_service.h`

`TimeService` (global `esp3dTimeService`) konfiguriert die lwIP-SNTP-Synchronisierung und verwaltet die Uhr des Geräts. Es werden bis zu `CONFIG_LWIP_SNTP_MAX_SERVERS` NTP-Server und eine konfigurierbare POSIX-Zeitzone unterstützt.

```mermaid
sequenceDiagram
    participant SVC as ESP3DNetworkServices
    participant TS as TimeService
    participant SNTP as lwIP SNTP

    SVC->>TS: begin()
    TS->>TS: updateTimeZone(fromsettings=true)
    TS->>SNTP: esp_sntp_init() + Serverliste
    SNTP-->>TS: Zeit synchronisiert (asynchroner Callback)
    loop handle() in regelmäßigen Abständen
        TS->>TS: getCurrentTime()
    end
```

---

## Benachrichtigungsdienst

**Datei:** `main/modules/notifications/esp3d_notifications_service.h`

`ESP3DNotificationsService` kapselt mehrere Back-Ends für Push-Benachrichtigungen hinter einer einzigen Schnittstelle `sendMSG(title, message)`. Der aktive Anbieter wird aus den Einstellungen während `begin()` ausgewählt.

| Provider-Klasse | Kanal |
|---|---|
| `TelegramProvider` | Telegram Bot API |
| `EmailNotificationProvider` | SMTP-E-Mail |
| `IFTTTProvider` | IFTTT Webhooks |
| `PushoverProvider` | Pushover |
| `HomeAssistantProvider` | Home Assistant REST |
| `WhatsAppProvider` | WhatsApp Business API |

Die automatische Benachrichtigung beim Verbinden wird über die Flag `_autonotification` gesteuert, die über den HTTP-Befehlshandler gesetzt werden kann.

Details zur Architektur finden Sie unter [`docs/architecture/notifications_system.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/notifications_system.md).

---

## CNC-Netzwerk-Transporte

Diese Transportwege werden von `ESP3DNetworkServices` gestartet, wenn das CNC-Handbediengerät so konfiguriert ist, dass es den CNC-Controller über WiFi erreicht. Es kann immer nur einer davon gleichzeitig aktiv sein.

### TCP-Socket-Client — `ESP3DSocketClient`

**Datei:** `main/modules/socket_client/esp3d_socket_client.h`  
Vollständige Details finden Sie unter [Kommunikationstransporte](Communication_Transports.md). Siehe auch [`docs/architecture/socket_client.md`](socket_client.md).

```mermaid
flowchart LR
    A[begin] --> B[RX-Task starten]
    B --> C{Verbunden?}
    C -->|nein| D["connectToServer()\nnicht blockierend"]
    D --> E[5 s Backoff bei Wiederholung]
    E --> C
    C -->|ja| F["sendInitCommand()\n$I + Zeilenumbruch"]
    F --> G[readSocket-Schleife]
    G --> H{Daten empfangen?}
    H -->|ja| I[pushMsgToRxQueue]
    H -->|nein| J{"Idle > ping\ninterval?"}
    J -->|ja| K["? ping senden"]
    K --> G
    J -->|nein| G
```

Bemerkenswerte Funktionen:
- Selbstheilende Wiederholungsschleife in der RX-Task (keine externe Überwachung erforderlich)
- `stopAutoConnect()` verhindert den Wiederaufbau der Verbindung, wenn sich WiFi-SSID oder Passwort ändern
- Backoff-Zähler für aufeinanderfolgende ECONNRESET-Fehler, um dem Telnet-Server Zeit zu geben, veraltete Sitzungen zu bereinigen
- `_requires_explicit_connect`-Flag als Voraussetzung für den Autostart

### WebSocket-CNC-Client — `ESP3DWebsocketClient`

**Datei:** `main/modules/websocket_client/esp3d_websocket_client.h`  
Siehe [Kommunikationstransporte](Communication_Transports.md) für vollständige Details.

- Stellt eine Verbindung zu einem WebSocket-Endpunkt auf dem CNC-Controller her (Host, Port und Pfad konfigurierbar)
- Verwendet die IDF-Komponente `esp_websocket_client` mit konfigurierbarem Subprotokoll
- Die interne `_chunk_queue` gibt den IDF-Event-Callback sicher an die RX-Task weiter
- Teilt dasselbe Init-Kommando (`$I\n`) und dieselben Inaktivitäts-Ping-Muster wie der Socket-Client
- Das Flag `stopAutoConnect()` / `_requires_explicit_connect` entspricht der API des Socket-Clients

> ⚠️ **Build-Einschränkung:** `WS_CLIENT_SERVICE` und `SOCKET_CLIENT_SERVICE` können nicht mit `WEBUI_SERVER`, `WS_SERVER_SERVICE` oder `SSDP_SERVICE` koexistieren. Siehe `cmake/sanity_check.cmake`.

---

## Datenfluss

### UI → Netzwerk → CNC (Befehlspfad)

```mermaid
sequenceDiagram
    participant UI as UI-Bildschirm\n(LVGL · Core 1)
    participant CMD as ESP3DCommands
    participant GH as GCodeHostService\n(Core 0)
    participant TR as Aktiver Transport\n(Seriell / BT / Socket / WS)
    participant CNC as CNC-Controller

    UI->>CMD: dispatchCommand(gcode)
    CMD->>GH: einreihen (normale / hohe Priorität)
    GH->>TR: process(ESP3DMessage)
    TR->>CNC: Rohbytes über den Transport
    CNC-->>TR: Antwortzeile
    TR->>CMD: pushMsgToRxQueue → dispatchResponse
    CMD->>UI: ESP3DValues aktualisieren\n(Position, Status, …)
```

Für die vollständige GCode-Host-Zustandsmaschine und die Details zur Flusssteuerung siehe:
- [`docs/architecture/gcode_host_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md)
- [`docs/architecture/gcode_host_streaming_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md)

### Startsequenz des Netzwerkdienstes

```mermaid
sequenceDiagram
    participant MAIN as main.cpp / app_main
    participant XN as ESP3DXNetwork
    participant NT as networkTask (Core 0)
    participant NET as ESP3DNetwork
    participant NSVC as ESP3DNetworkServices
    participant SVC as Einzelne Dienste

    MAIN->>XN: begin()
    XN->>NT: esp3d_task_create_pinned (Core 0)
    NT->>NT: xNetworkSemaphore erstellen
    NT->>NT: esp_netif_init + event_loop_create
    NT->>NET: begin()
    NET->>NET: Modus aus NVS lesen
    NET->>NET: startWifiStaMode() [oder BT / AP …]
    Note over NET: WiFi STA verbindet sich, IP erhalten
    NET->>NSVC: begin()
    NSVC->>SVC: AUTH begin()
    NSVC->>SVC: HTTP begin()
    NSVC->>SVC: NTP begin()
    NSVC->>SVC: Notifications begin()
    Note over NSVC: ~500 ms verzögert
    NSVC-->>SVC: mDNS begin()
    NSVC-->>SVC: SSDP begin()
    Note over NSVC: verzögert, wenn die Funktion SOCKET/WS CLIENT aktiv ist
    NSVC-->>SVC: SocketClient / WsClient begin()
    loop Alle 10 ms
        NT->>NET: handle()
        NET->>NSVC: handle()
        NSVC->>SVC: handle() für jeden aktiven Dienst
    end
```

---

## Diagramm der Komponenteninteraktion

```mermaid
graph LR
    subgraph "Kernplattform"
        SETTINGS["ESP3DSettings\nNVS"]
        VALUES["ESP3DValues\nObservable"]
        CMDS["ESP3DCommands\nDispatcher"]
    end

    subgraph "Netzwerkmodul"
        NET["ESP3DNetwork"]
        NSVC["ESP3DNetworkServices"]
    end

    subgraph "UI Layer (Kern 1)"
        UI["UIManager\nAnsichten"]
        SSCAN["WiFi / BT / Server\nScan-Ansichten"]
        SSET["Einstellungsansicht"]
    end

    subgraph "CNC-Integration"
        GH["GCodeHostService"]
        HANDLER["GCodeHandlerService\nFluidNC / grbl / grblHAL"]
    end

    SETTINGS -->|"liest Modus / SSID / Zugangsdaten"| NET
    NET -->|"schreibt connection_status"| VALUES
    VALUES -->|"benachrichtigt"| UI
    SSCAN -->|"setModeAsync()"| NET
    SSET -->|"setModeAsync()"| NET
    CMDS <-->|"ESP3DMessage"| NET
    NET <-->|"Transport"| GH
    GH <-->|"geparste Antworten"| HANDLER
    HANDLER -->|"schreibt Positionen / Status"| VALUES
```

---

## Build-Konfiguration

Das Netzwerkmodul ist vollständig über Feature-Flags gesteuert. Die Optionen werden in `CMakeLists.txt` gesetzt und in `cmake/sanity_check.cmake` überprüft.

### Feature-Flags

| CMake-Option | Guard-Makro | Wirkung |
|---|---|---|
| `WIFI_FEATURE` | `ESP3D_WIFI_FEATURE` | WiFi, HTTP, WebSocket-Server, mDNS, SSDP |
| `BT_SERIAL_FEATURE` | `ESP3D_BT_SERIAL_FEATURE` | SPP-Transport über Bluetooth Classic |
| `BT_BLE_FEATURE` | `ESP3D_BT_BLE_FEATURE` | Bluetooth-BLE-Transport (GATT) |
| `SOCKET_CLIENT_SERVICE` | `ESP3D_SOCKET_CLIENT_FEATURE` | TCP-Socket-CNC-Transport |
| `WS_CLIENT_SERVICE` | `ESP3D_WS_CLIENT_SERVICE_FEATURE` | WebSocket-CNC-Transport |
| `WEBUI_SERVER` | `ESP3D_WEBUI_SERVER_FEATURE` | Eingebetteter WebUI-WebSocket-Kanal |
| `WS_SERVER_SERVICE` | `ESP3D_WS_SERVER_SERVICE_FEATURE` | Binärdaten-WebSocket-Kanal |
| `SSDP_SERVICE` | `ESP3D_SSDP_FEATURE` | SSDP-/UPnP-Erkennung |
| `MDNS_FEATURE` | `ESP3D_MDNS_FEATURE` | mDNS / Bonjour |
| `AUTHENTICATION_FEATURE` | `ESP3D_AUTHENTICATION_FEATURE` | Sitzungsbasierte Authentifizierung |
| `HTTPS_FEATURE` | `ESP3D_HTTPS_FEATURE` | TLS / HTTPS (erfordert Zertifikat + Schlüssel) |
| `NOTIFICATIONS_FEATURE` | `ESP3D_NOTIFICATIONS_FEATURE` | Push-Benachrichtigungen |

### SKU-Kompatibilitätsmatrix

| Szenario | `SOCKET_CLIENT` | `WEBUI_SERVER` | `SSDP` | `WS_SERVER` |
|---|:---:|:---:|:---:|:---:|
| Seriell / USB-CNC + WiFi-Remote (**Standard**) | OFF | ✅ ON | ✅ ON | ✅ ON |
| Nur WiFi-CNC (Socket-Client) | ✅ ON | ❌ OFF | ❌ OFF | ❌ OFF |
| Bluetooth-CNC | OFF | OFF | OFF | OFF |

> 🔴 `sanity_check.cmake` bricht den Build ab, wenn unzulässige Kombinationen erkannt werden.  
> Vollständige Kompatibilitätstabelle: [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md).

### Speicherbudget

WiFi benötigt zur Laufzeit etwa **~200 KB DRAM**, sodass für den Rest des Systems nur sehr wenig übrig bleibt:

| Konfiguration | Verfügbarer Heap (ca.) |
|---|---|
| WiFi aktiv (STA + Dienste) | ~75 KB |
| Bluetooth aktiv | ~10 KB |
| WiFi + HTTP + WebSocket + mDNS | < 50 KB |

Überprüfen Sie `esp_get_minimum_free_heap_size()` immer in den Boot-Logs, nachdem neue Dienste aktiviert wurden.  
Siehe [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) für das vollständige Fragmentierungs-Playbook, insbesondere den Abschnitt *Serial CNC + WiFi remote — fragmentation playbook*.

---

## Verwandte Dokumentation

| Dokument | Beschreibung |
|---|---|
| [Kommunikationstransporte](Communication_Transports.md) | Transporte: seriell, USB-seriell, BT Serial, BT BLE, Socket, WebSocket |
| [CNC-Firmware-Integration](CNC_Firmware_Integration.md) | GCode-Host-Dienst, Flusssteuerung, firmware-spezifische Parser |
| [Kernplattform und Infrastruktur](Core_Platform_and_Infrastructure.md) | ESP3DValues, ESP3DSettings, ESP3DCommands |
| [UI-Framework und Ansichten](UI_Framework_and_Screens.md) | UIManager, Ansichtswechsel, WiFi/BT/Server-Scan-Ansichten |
| [`docs/architecture/connection_management.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | Verbindungslebenszyklus und gemeinsame Init-Sequenz über alle Transporte |
| [`esp3d.io/esp3d-starlight/docs/specs/websockets_protocol_V1.md`](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md) | Referenz zum WebSocket-V1-Binärprotokoll |
| [`docs/architecture/authentication_lifecycle.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md) | Detaillierter Lebenszyklus der Sitzungsauthentifizierung |
| [`docs/architecture/notifications_system.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/notifications_system.md) | Architektur des Benachrichtigungsdienstes |
| [`docs/architecture/socket_client.md`](socket_client.md) | Implementierungsdetails des TCP-Socket-Clients |
| [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) | Feature-Kompatibilität, WiFi/BT/CNC-Nutzungsmodell, Netzwerk-"Tickets" |
| [`docs/features/mdns.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/mdns.md) | Über mDNS registrierte Dienste und Referenz zum TXT-Record `_device-info._tcp` |
| [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Heap, Fragmentierung, RAM-Budgets WiFi vs. BT |
| [`docs/guides/https_tls_setup.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/https_tls_setup.md) | Einrichtung des TLS-Zertifikats für HTTPS |
| [`docs/guides/tools.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md) | WebSocket-Testclient, serielle Brücke, BT-Client-Tools |
