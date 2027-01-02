---
title: "WiFi-Modul"
---

# WiFi-Modul

Das WiFi-Modul (`main/modules/wifi/`) stellt den Lifecycle des WiFi-Treibers auf niedriger Ebene für die Firmware des Pibot-CNC-Handbediengeräts bereit. Es kapselt sowohl den **Station-Modus (STA)** — in dem sich das Handbediengerät mit einem vorhandenen Access Point verbindet — als auch den **Access-Point-Modus (AP)** — in dem das Handbediengerät selbst zum AP für direkte Client-Verbindungen wird. Alle höher gelegenen Netzwerkdienste (HTTP, mDNS, SSDP, WebSocket) werden von diesem Modul als Folge von Verbindungsereignissen gestartet und angehalten.

> **Siehe auch:**
> - [Netzwerkmodul](network.md) — steuert, welcher Funkmodus aktiv ist, und ruft dieses Modul auf
> - [Verbindungsverwaltung](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) — der gesamte Verbindungs-Lifecycle über alle Transports hinweg
> - [Funktions-/Ressourcenmatrix](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) — Nutzungsmodell WiFi vs. CNC-Transport und Build-Einschränkungen
> - [Speichereinschränkungen des ESP32](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) — Heap-Auswirkung bei laufendem WiFi

---

## Architekturübersicht

```mermaid
graph TD
    subgraph Core_Platform
        ESP3DX["ESP3DX\n(main.cpp)"]
        ESP3DSettings["ESP3DSettings\n(NVS-basierte Konfiguration)"]
        ESP3DValues["ESP3DValues\n(beobachtbarer Zustand)"]
        ESP3DCommands["ESP3DCommands\n(Nachrichten-Dispatch)"]
    end

    subgraph Network_Layer
        ESP3DNetwork["ESP3DNetwork\nOrchestrator"]
        ESP3DXNetwork["ESP3DXNetwork\n(networkTask / FreeRTOS)"]
        ESP3DNetworkServices["ESP3DNetworkServices\n(HTTP, mDNS, SSDP…)"]
    end

    subgraph WiFi_Module["WiFi-Modul (aktuell)"]
        ESP3DWifiClient["ESP3DWifiClient\n(Singleton esp3dWifiClient)"]
        STA["STA-Implementierung\nesp3d_wifi_sta.cpp"]
        AP["AP-Implementierung\nesp3d_wifi_ap.cpp"]
    end

    subgraph ESP_IDF
        esp_wifi["esp_wifi_*\n(Funk-Treiber)"]
        esp_netif["esp_netif_*\n(TCP/IP-Stack)"]
        esp_event["esp_event\n(Ereignisschleife)"]
        freertos_eg["FreeRTOS EventGroup"]
    end

    ESP3DX --> ESP3DXNetwork
    ESP3DXNetwork --> ESP3DNetwork
    ESP3DNetwork --> ESP3DWifiClient

    ESP3DWifiClient --> STA
    ESP3DWifiClient --> AP

    STA --> esp_wifi
    STA --> esp_netif
    STA --> esp_event
    STA --> freertos_eg

    AP --> esp_wifi
    AP --> esp_netif
    AP --> esp_event

    STA --> ESP3DValues
    STA --> ESP3DSettings
    STA --> ESP3DNetworkServices
    STA --> ESP3DCommands
    AP  --> ESP3DSettings
    AP  --> ESP3DNetworkServices
    AP  --> ESP3DCommands

    style WiFi_Module fill:#d4edff,stroke:#0077cc
```

## Wichtige Dateien

| Datei | Zweck |
|------|---------|
| `main/modules/wifi/esp3d_wifi_client.h` | Klassendeklaration: `ESP3DWifiClient`, `ESP3DIpInfos`, `ESP3DIpMode` |
| `main/modules/wifi/esp3d_wifi_sta.cpp` | STA-Ereignis-Handler, `connect()`, `disconnect()`, `deinit()` |
| `main/modules/wifi/esp3d_wifi_ap.cpp` | AP-Ereignis-Handler, `startAP()`, `stopAP()` |

Alle drei Dateien werden nur kompiliert, wenn `ESP3D_WIFI_FEATURE` in der Build-Konfiguration aktiviert ist.

---

## Klassenreferenz: `ESP3DWifiClient`

Eine `final` Singleton-Klasse, die als `extern ESP3DWifiClient esp3dWifiClient` bereitgestellt wird. Sie verwaltet sowohl die STA- als auch die AP-Netifs und den zugrunde liegenden ESP-IDF-WiFi-Treiber.

```mermaid
classDiagram
    class ESP3DWifiClient {
        -bool _useStaticIp
        -bool _auto_reconnect_disabled
        -bool _wifi_sta_active
        -bool _wifi_driver_started
        -bool _need_services_restart
        -esp_netif_t* _wifiApPtr
        -esp_netif_t* _wifiStaPtr
        -EventGroupHandle_t _s_wifi_event_group
        -string _hostname

        +connect() bool
        +disconnect() bool
        +deinit() bool
        +isConnected() bool
        +userDisconnect() void

        +startAP(configMode, limited) bool
        +stopAP() bool

        +hasLostIp() bool
        +getLocalIp(ipInfo) bool
        +getLocalIpString() const char*
        +getSignal(RSSI, filter) int32_t
        +getAPMac() const char*
        +getSTAMac() const char*

        +disableAutoReconnect() void
        +clearAutoReconnectDisabled() void
        +isAutoReconnectDisabled() bool
        +isWifiDriverStarted() bool
        +setNeedServicesRestart(v) void
        +needServicesRestart() bool
        +useStaticIp() bool
        +getEventGroup() EventGroupHandle_t
        +getHostName() const char*
    }

    class ESP3DIpInfos {
        +esp_netif_ip_info_t ip_info
        +esp_netif_dns_info_t dns_info
    }

    class ESP3DIpMode {
        <<enumeration>>
        dhcp = 0
        staticIp = 1
    }

    ESP3DWifiClient --> ESP3DIpInfos : Rückgabe über getLocalIp()
    ESP3DWifiClient --> ESP3DIpMode : liest aus NVS
```

### Status-Flags

| Flag | Bedeutung |
|------|---------|
| `_wifi_sta_active` | STA ist vollständig verbunden und die Netzwerkdienste laufen |
| `_wifi_driver_started` | `esp_wifi_start()` wurde aufgerufen und noch nicht durch `esp_wifi_stop()` gefolgt |
| `_auto_reconnect_disabled` | Der Benutzer hat die Verbindung explizit getrennt; die automatische Wiederverbindung ist unterdrückt |
| `_need_services_restart` | IP-Adresse wurde während der automatischen Wiederverbindung erneut erhalten; die Netzwerkdienste müssen im nächsten `handle()`-Zyklus neu gestartet werden |

---

## STA-Modus: Lebenszyklus der Verbindung

### Ablauf von `connect()`

```mermaid
flowchart TD
    A([connect aufgerufen]) --> B{SSID konfiguriert?}
    B -->|Nein| Z([return false])
    B -->|Ja| C[FreeRTOS EventGroup erstellen]
    C --> D{_wifiStaPtr vorhanden?}
    D -->|Nein| E[esp_netif_create_default_wifi_sta]
    D -->|Ja| F{WiFi-Treiber initialisiert?}
    E --> F
    F -->|Nein| G[esp_wifi_init\n+ WIFI_STORAGE_RAM]
    F -->|Ja| H[Vorhandenen Treiber wiederverwenden]
    G --> I[Ereignis-Handler registrieren\nWIFI_EVENT + IP_EVENT]
    H --> I
    I --> J[NVS lesen: SSID, Passwort, IP-Modus]
    J --> K{Statischer IP-Modus?}
    K -->|Ja| L[DHCP-Client stoppen\nStatische IP / Gateway / Maske / DNS festlegen]
    K -->|Nein| M[DHCP-Client starten]
    L --> N[wifi_config_t konfigurieren\nSSID, Passwort, Scan-Methode]
    M --> N
    N --> O[Hostname festlegen + NetBIOS-Initialisierung]
    O --> P[esp_wifi_start]
    P --> Q[xEventGroupWaitBits\nmax. 45 Sekunden]
    Q --> R{Bits empfangen?}
    R -->|WIFI_CONNECTED_BIT| S[IP aus netif lesen]
    R -->|WIFI_FAIL_BIT| T[Fehler protokollieren]
    R -->|Timeout| U[Timeout protokollieren\nStatus auf '?' setzen]
    S --> V[IP-Nachricht senden\nStatus 'C' setzen\nNetworkServices starten]
    T --> W([return false])
    U --> W
    V --> X([return true])
```

### Zustandsmaschine für Wiederholungsversuche und Wiederverbindung

Der STA-Ereignis-Handler (`wifi_sta_event_handler`) implementiert eine mehrstufige Strategie für Wiederholungsversuche, die über ein FreeRTOS-`EventGroupHandle_t` koordiniert wird.

```mermaid
stateDiagram-v2
    [*] --> Connecting : WIFI_EVENT_STA_START\nclearAutoReconnectDisabled()\nstatus = T

    Connecting --> Associated : esp_wifi_connect() OK
    Associated --> GotIP : IP_EVENT_STA_GOT_IP\nWIFI_CONNECTED_BIT gesetzt
    GotIP --> Active : connect() entsperrt\nstatus = C\nNetworkServices.begin()

    Connecting --> ConnectFailed : esp_wifi_connect() Fehler\nWIFI_FAIL_BIT gesetzt

    Active --> LostIP : IP_EVENT_STA_LOST_IP\nstatus = ?
    LostIP --> Reconnected : IP_EVENT_STA_GOT_IP\nstatus = C\nneedServicesRestart = true
    Reconnected --> Active : NetworkServices neu gestartet\ndurch networkTask handle()

    Active --> Disconnected : WIFI_EVENT_STA_DISCONNECTED

    Disconnected --> AuthFailed : reason == AUTH_FAIL\noder 4WAY_HANDSHAKE_TIMEOUT\nstatus = A\nauto_reconnect_disabled = true\nWIFI_FAIL_BIT gesetzt

    Disconnected --> Retrying : retry_num < 10\nstatus = ?\nesp_wifi_connect()
    Retrying --> Associated : connect OK
    Retrying --> RetryFailed : retry_num >= 10\nWIFI_FAIL_BIT gesetzt

    Disconnected --> Stopped : isAutoReconnectDisabled()\nnicht erneut versuchen

    ConnectFailed --> [*]
    AuthFailed --> [*]
    RetryFailed --> [*]
```

**Trennungsgründe werden explizit behandelt:**

| Grund | Code | Verhalten |
|--------|------|-----------|
| `WIFI_REASON_AUTH_FAIL` | 202 | Wiederholungen sofort beenden; Status → `"A"` |
| `WIFI_REASON_4WAY_HANDSHAKE_TIMEOUT` | 204 | Wie AUTH_FAIL (typischer Hinweis auf ein falsches Passwort) |
| Jeder andere Grund | — | Bis zu `ESP3D_STA_MAXIMUM_RETRY` (10) Wiederholungen |

**Timeout:** `connect()` wartet höchstens `ESP3D_WIFI_CONNECT_TIMEOUT_MS` (45 000 ms) auf `WIFI_CONNECTED_BIT` oder `WIFI_FAIL_BIT`. Dies verhindert, dass die Netzwerkaufgabe für immer blockiert, wenn sich ein AP verbindet, aber nie auf DHCP antwortet.

---

## Sicherheitskorrekturen (a14)

- **Kopieren von SSID und Passwort:** `wifi_config` wird mit Nullen gefüllt, danach werden SSID und Passwort mit `memcpy(…, strnlen(…, sizeof(field)))` anstelle von `strcpy()` kopiert: Die Felder sind Arrays fester Größe und keine C-Strings, daher können eine 32 Byte lange SSID oder ein 64 Byte langes Passwort sie nicht mehr überlaufen lassen (STA und AP).
- **AP:** Der Passwort-Puffer hat 65 Bytes (zuvor 32, zu klein für eine WPA2-Passphrase mit 64 Zeichen), und `ap.ssid_len` wird aus der SSID berechnet (zuvor wurde sie aus dem Passwort berechnet).
- **`getLocalIp()`:** Das netif wird anhand des aktiven Funkmodus ausgewählt (`wifi_sta` → STA-netif; `wifi_ap`, `wifi_ap_config`, `wifi_ap_limited` → AP-netif). Das STA-netif wird durch `disconnect()` am Leben erhalten (zum Beispiel bei einer fehlgeschlagenen STA-Verbindung mit Rückfall auf das Setup-AP), daher bedeutete allein seine Anwesenheit nicht, dass STA die aktive Rolle war, und im Setup-AP-Modus wurde das STA-netif (ohne Adresse) anstelle des AP-netif gelesen.

---

## AP-Modus: Start und Beendigung

### Ablauf von `startAP()`

```mermaid
flowchart TD
    A([startAP aufgerufen]) --> B{_wifiApPtr gesetzt?}
    B -->|Ja| C[zuerst stopAP]
    C --> D{WiFi-Treiber initialisiert?}
    B -->|Nein| D
    D -->|Nein| E[esp_wifi_init\n+ WIFI_STORAGE_RAM]
    D -->|Ja| F[Vorhandenen Treiber wiederverwenden]
    E --> G[wifi_ap_event_handler registrieren]
    F --> G
    G --> H[NVS lesen: SSID, Passwort,\nKanal, statische IP]
    H --> I[esp_netif_create_default_wifi_ap]
    I --> J[DHCP-Server stoppen\nIP-Info setzen\nDHCP-Server neu starten]
    J --> K[esp_wifi_set_mode WIFI_MODE_AP]
    K --> L[esp_wifi_set_config]
    L --> M[esp_wifi_start]
    M --> N[Hostnamen festlegen]
    N --> O[esp_netif_get_ip_info]
    O --> P{IP-Info OK?}
    P -->|Ja| Q[Meldung bei erfolgreichem Build]
    P -->|Nein| R[Meldung bei fehlgeschlagenem Build]
    Q --> S[Nachricht an alle Clients senden]
    R --> S
    S --> T{Erfolg UND NICHT begrenzt?}
    T -->|Ja| U[NetworkServices.begin]
    T -->|Nein| V([Erfolgs-Flag zurückgeben])
    U --> V
```

**`configMode` vs. normales AP:**

| Flag | Gateway in netif | Anwendungsfall |
|------|-----------------|---------|
| `configMode = true` | Wie AP-IP | Konfigurationsportal — AP fungiert als Standard-Gateway |
| `configMode = false` | `0` (keines) | Standard-AP — Clients erhalten eine IP, aber kein Routing |

**`limited = true`:** AP startet, aber `NetworkServices.begin()` wird unterdrückt. Wird verwendet, wenn nur die WiFi-PHY erforderlich ist, ohne den vollständigen HTTP/mDNS/SSDP-Stack zu starten.

**Offenes vs. gesichertes AP:**

| Passwort | Auth-Modus |
|----------|-----------|
| Leerer String | `WIFI_AUTH_OPEN` |
| Nicht leer | `WIFI_AUTH_WPA_WPA2_PSK` |

---

## Lebenszyklus des Treibers: Soft- vs. vollständiger Teardown

Der WiFi-Treiber (`esp_wifi_init` / `esp_wifi_deinit`) wird **nicht** bei jedem `disconnect()` oder `stopAP()` aufgerufen. Die Wiederverwendung des initialisierten Treibers vermeidet wiederholte Heap-Fragmentierung und Startverzögerungen über die Reconnect-Zyklen hinweg.

```mermaid
sequenceDiagram
    participant Network as ESP3DNetwork
    participant WifiClient as ESP3DWifiClient
    participant EspWifi as esp_wifi_*
    participant EspNetif as esp_netif_*

    Note over Network,EspNetif: Soft-Disconnect (STA) - Treiber bleibt aktiv
    Network->>WifiClient: disconnect()
    WifiClient->>EspWifi: esp_wifi_disconnect()
    WifiClient->>EspWifi: esp_wifi_stop()
    WifiClient->>EspNetif: esp_netif_dhcpc_stop()
    Note right of WifiClient: _wifiStaPtr wird beibehalten\nTreiber nicht deinitialisiert\n_wifi_driver_started = false

    Note over Network,EspNetif: Soft-AP-Stopp - Treiber bleibt aktiv
    Network->>WifiClient: stopAP()
    WifiClient->>EspWifi: esp_wifi_stop()
    WifiClient->>EspNetif: esp_wifi_clear_default_wifi_driver_and_handlers
    WifiClient->>EspNetif: esp_netif_destroy_default_wifi(_wifiApPtr)
    Note right of WifiClient: _wifiApPtr = nullptr\nTreiber nicht deinitialisiert

    Note over Network,EspNetif: Vollständige Deinitialisierung - wenn WiFi vollständig verlassen wird
    Network->>WifiClient: deinit()
    WifiClient->>WifiClient: stopAP(), wenn AP läuft
    WifiClient->>WifiClient: disconnect(), wenn Event-Gruppe gesetzt ist
    WifiClient->>EspNetif: esp_wifi_clear_default_wifi_driver_and_handlers(_wifiStaPtr)
    WifiClient->>EspNetif: esp_netif_destroy_default_wifi(_wifiStaPtr)
    WifiClient->>EspWifi: esp_wifi_deinit()
    Note right of WifiClient: Alle Netzwerkschnittstellen freigegeben\nTreiber vollständig freigegeben
```

| Methode | Treiber danach | STA netif danach | AP netif danach |
|--------|-------------|-----------------|----------------|
| `disconnect()` | Angehalten (nicht deinitialisiert) | Beibehalten | Unverändert |
| `stopAP()` | Nicht deinitialisiert | Unverändert | Zerstört |
| `deinit()` | Vollständig deinitialisiert | Zerstört | Zerstört |

---

## Verwendete NVS-Einstellungen

Das Modul liest die folgenden Einstellungen aus `ESP3DSettings` (im NVS gespeichert).

### STA-Einstellungen

| Einstellungsindex | Typ | Beschreibung |
|---------------|------|-------------|
| `esp3d_sta_ssid` | string (32) | Ziel-AP-SSID |
| `esp3d_sta_password` | string (64) | WPA2-Passphrase |
| `esp3d_sta_ip_mode` | byte | `0` = DHCP, `1` = statisch |
| `esp3d_sta_ip_static` | uint32 | Statische IP (gepacktes IPv4) |
| `esp3d_sta_gw_static` | uint32 | Statisches Gateway |
| `esp3d_sta_mask_static` | uint32 | Statische Subnetzmaske |
| `esp3d_sta_dns_static` | uint32 | Statischer primärer DNS |

### AP-Einstellungen

| Einstellungsindex | Typ | Beschreibung |
|---------------|------|-------------|
| `esp3d_ap_ssid` | string (32) | AP-SSID, die gesendet wird |
| `esp3d_ap_password` | string (64) | WPA2-Passphrase (leer = offenes Netzwerk) |
| `esp3d_ap_channel` | byte | WiFi-Kanal (1–13) |
| `esp3d_ap_ip_static` | uint32 | AP-IP-Adresse (Basis des DHCP-Pools) |

### Allgemein

| Einstellungsindex | Typ | Beschreibung |
|---------------|------|-------------|
| `esp3d_hostname` | string (32) | mDNS-/NetBIOS-Hostname (NetBIOS auf 15 Zeichen gekürzt) |

---

## Observable-Werte des Verbindungsstatus

Das WiFi-Modul schreibt in `ESP3DValuesIndex::connection_status` (und bedingt in `server_status`). Diese steuern die Weboberfläche über das Observable-/Registrierungssystem `ESP3DValues`.

| Wert | Bedeutung | Wird geschrieben, wenn |
|-------|---------|-------------|
| `"U"` | Nicht initialisiert | Systemstart |
| `"T"` | Verbindungsversuch | `WIFI_EVENT_STA_START` wird ausgelöst |
| `"C"` | Verbunden (IP erhalten) | `IP_EVENT_STA_GOT_IP` / Erfolgspfad von `connect()` |
| `"?"` | Getrennt / IP verloren | `STA_DISCONNECTED`, `STA_LOST_IP`, Verbindungs-Timeout |
| `"A"` | Authentifizierungsfehler | Grund `AUTH_FAIL` / `4WAY_HANDSHAKE_TIMEOUT` |

**Absicherung der Radio-CNC-Verbindung (a14):** `connection_status` und `server_status` werden nur geschrieben, wenn `ESP3DNetwork::radioIsCncLink()` true ist (der CNC-Ausgabe-Client ist der WiFi-Socket oder WebSocket-Client oder BT). Der STA-Ereignis-Handler läuft über `wifi_sta_set_connection_status()`. Bei seriellen, UART-Ext- oder USB-CNC-Konfigurationen ist WiFi nur der Remote-/Debug-Zugriff; das Schreiben dieser Werte hier würde den CNC-Transportstatus bei jedem WiFi-Ereignis überschreiben (vor a14 war nur `server_status` abgesichert, und nur für `socket_client`). Siehe [network.md](network.md).

---

## Datenfluss: STA-Verbindung

```mermaid
sequenceDiagram
    participant NET as ESP3DNetwork
    participant WIFI as ESP3DWifiClient
    participant EVT as wifi_sta_event_handler
    participant VAL as ESP3DValues
    participant SVC as ESP3DNetworkServices
    participant CMD as ESP3DCommands

    NET->>WIFI: connect()
    WIFI->>VAL: connection_status = "?"
    WIFI->>WIFI: EventGroup erstellen\nWIFI- und IP-Handler registrieren

    WIFI->>WIFI: esp_wifi_set_mode(STA)\nesp_wifi_set_config\nesp_wifi_start()

    Note over EVT: WIFI_EVENT_STA_START wird ausgelöst
    EVT->>VAL: connection_status = "T"
    EVT->>WIFI: esp_wifi_connect()

    Note over EVT: IP_EVENT_STA_GOT_IP wird ausgelöst
    EVT->>WIFI: xEventGroupSetBits(WIFI_CONNECTED_BIT)

    WIFI->>WIFI: xEventGroupWaitBits entblockiert
    WIFI->>CMD: dispatch("Connected to SSID\n")
    WIFI->>VAL: connection_status = "C"
    WIFI->>SVC: begin()

    Note over SVC: Startet HTTP, mDNS, SSDP,\nSocket-Client/Server wie konfiguriert
```

## Datenfluss: AP-Start

```mermaid
sequenceDiagram
    participant NET as ESP3DNetwork
    participant WIFI as ESP3DWifiClient
    participant SVC as ESP3DNetworkServices
    participant CMD as ESP3DCommands

    NET->>WIFI: startAP()
    WIFI->>WIFI: esp_wifi_init, falls noch nicht erfolgt
    WIFI->>WIFI: wifi_ap_event_handler registrieren
    WIFI->>WIFI: esp_netif_create_default_wifi_ap()
    WIFI->>WIFI: IP + DHCP-Server konfigurieren
    WIFI->>WIFI: esp_wifi_set_mode(AP)\nesp_wifi_set_config\nesp_wifi_start()
    WIFI->>WIFI: Hostnamen festlegen
    WIFI->>CMD: dispatch("Zugriffspunkt-SSID gestartet…\n")
    WIFI->>SVC: begin()
```

---

## Interaktion mit ESP3DNetwork

`ESP3DWifiClient` wird nicht direkt von den Ansichten der Anwendung oder der CNC-Logik aufgerufen. Alle Moduswechsel werden über `ESP3DNetwork::setMode()` oder `ESP3DNetwork::setModeAsync()` angefordert. Der `networkTask` (Kern 0, `ESP3DXNetwork`) fragt das Modul alle 10 ms über `ESP3DXNetwork::handle()` ab.

```mermaid
graph LR
    settings["ESP3DSettings\nesp3d_radio_mode"]
    network["ESP3DNetwork\n.setMode()"]
    wificlient["ESP3DWifiClient"]
    sta["STA-Modus\n.connect()"]
    ap["AP-Modus\n.startAP()"]
    noradio["Kein Funk\n.startNoRadioMode()"]

    settings -->|beim Booten| network
    network -->|WIFI_STA| wificlient
    network -->|WIFI_AP| wificlient
    network -->|NO_RADIO| noradio
    wificlient --> sta
    wificlient --> ap
```

`ESP3DXNetwork::handle()` überwacht außerdem:
- `ESP3DWifiClient::hasLostIp()` — löst den AP-Fallback aus, wenn konfiguriert
- `ESP3DWifiClient::needServicesRestart()` — startet die Netzwerkdienste neu, nachdem die IP während des automatischen Reconnects wieder erlangt wurde

---

## Einbindung der ESP-Befehle

Die WiFi-Einstellungen werden über das Befehlssystem `[ESP...]` bereitgestellt, das über `ESP3DCommands` verteilt wird.

| Befehl | Aktion |
|---------|--------|
| `ESP100` | STA-SSID abrufen/setzen |
| `ESP101` | STA-Passwort abrufen/setzen |
| `ESP102` | STA-IP-Modus abrufen/setzen (DHCP / statisch) |
| `ESP103` | Statische STA-IP abrufen/setzen |
| `ESP104` | Statisches STA-Gateway abrufen/setzen |
| `ESP105` | Statische STA-Netzmaske abrufen/setzen |
| `ESP106` | Statisches STA-DNS abrufen/setzen |
| `ESP107` | AP-SSID abrufen/setzen |
| `ESP108` | AP-Passwort abrufen/setzen |
| `ESP111` | Aktuelle lokale IP-Adresse abrufen |
| `ESP410` | Verfügbare WiFi-Netzwerke scannen (wird von der WiFi-Scan-Ansicht verwendet) |

---

## Build-Beschränkungen

```mermaid
graph TB
    subgraph Mutually_Exclusive["Gegenseitig ausgeschlossen - Hardwaregrenze, kein PSRAM"]
        WIFI["ESP3D_WIFI_FEATURE\n(WiFi-Funk)"]
        BT["ESP3D_BT_SERIAL_FEATURE\noder ESP3D_BT_BLE_FEATURE\n(Bluetooth-Funk)"]
    end

    WIFI -.->|Können nicht koexistieren| BT

    subgraph WiFi_Role["WiFi-Transportrolle"]
        WIFI --> REMOTE["Standard-Build\nSERIAL oder USB CNC + WiFi-Fernzugriff\nWebUI + SSDP ON"]
        WIFI --> SOCKET["SOCKET_CLIENT_SERVICE ON\nWiFi-CNC über TCP\nWebUI + SSDP OFF"]
    end

    SOCKET -.->|sanity_check.cmake verbietet| FORBIDDEN["SSDP_SERVICE\nWEBUI_SERVER\nWS_SERVER_SERVICE\nWS_CLIENT_SERVICE"]
```

**Zentrale Regeln (durch `cmake/sanity_check.cmake` erzwungen):**

- `ESP3D_WIFI_FEATURE` und jede Bluetooth-Funktion sind **gegenseitig ausschließend** — ohne PSRAM können beide Funkstacks nicht koexistieren.
- Wenn `SOCKET_CLIENT_SERVICE` ON ist (WiFi als CNC-Transport), sind `SSDP_SERVICE`, `WEBUI_SERVER`, `WS_SERVER_SERVICE` und `WS_CLIENT_SERVICE` **verboten**.
- In der **standardmäßigen `CMakeLists.txt`** ist `SOCKET_CLIENT_SERVICE` OFF, WebUI und SSDP ON — WiFi ist der Transport für den Fernzugriff, während CNC über seriell oder USB-seriell läuft.

Siehe [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) §2–§4 für die vollständige Kompatibilitätsmatrix.

---

## Speicheraspekte

Der WiFi-Stack ist der größte Verbraucher an DRAM auf dieser Plattform.

| Konfiguration | Verfügbarer Heap (ca.) |
|---------------|--------------------------|
| WiFi aktiv | ~75 KB |
| Bluetooth-Modus | ~10 KB (WiFi muss OFF sein) |
| WiFi + intensive Dienste unter Last | Kann unter einen zusammenhängenden Block von 1 KB fallen |

Designentscheidungen zur Minimierung des Allokationsdrucks:

- `esp_wifi_init()` wird **einmalig** bei der ersten Verwendung aufgerufen und der Treiber wird über Soft-Disconnect-Zyklen hinweg **wiederverwendet**. `esp_wifi_deinit()` wird nur aus `deinit()` aufgerufen, wenn der WiFi-Modus vollständig verlassen wird.
- Die `esp_netif_t`-Zeiger für AP und STA werden einmal erstellt und wiederverwendet; nur `_wifiApPtr` wird bei `stopAP()` freigegeben. `_wifiStaPtr` bleibt bis `deinit()` bestehen.
- Die WiFi-Einstellungen werden in **auf dem Stack allozierte** Char-Puffer fester Größe (max. 65 Bytes) gelesen, niemals in heap-allozierte `std::string` in häufig durchlaufenen Pfaden.
- `WIFI_STORAGE_RAM` wird unmittelbar nach `esp_wifi_init()` gesetzt, um zu verhindern, dass der WiFi-Treiber die Konfiguration im Flash-Speicher ablegt (reduziert den Schreibverschleiß und die Init-Latenz).

Siehe [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) — Unterabschnitt *Serial CNC + WiFi remote — fragmentation playbook* — für die Fragmentierungsanalyse bei gemischten Workloads.

---

## Zusammenfassung

```mermaid
mindmap
  root((WiFi-Modul))
    STA-Modus
      connect
        FreeRTOS EventGroup
        Begrenzter Timeout von 45 s
        Maximal 10 Wiederholungen
        Auth-Fehler stoppt Wiederholungen
        Statische IP oder DHCP
      disconnect
        Soft-Stop, Treiber bleibt aktiv
      deinit
        Vollständiger Abbau des Treibers
      userDisconnect
        Deaktiviert die automatische Wiederverbindung
    AP-Modus
      startAP
        Variante configMode-Gateway
        Der begrenzte Modus überspringt Dienste
        DHCP-Server wird verwaltet
      stopAP
        Netif zerstört, Treiber bleibt erhalten
    Statusmeldung
      connection_status beobachtbar
      Werte U T C ? A
      server_status durch Output-Client geschützt
    Integration
      ESP3DNetwork steuert den Modus
      ESP3DNetworkServices beim Verbinden
      ESP3DValues UI-Observables
      ESP3DCommands ESP1xx
      ESP3DSettings liest NVS
    Build-Einschränkungen
      WiFi XOR Bluetooth
      SOCKET_CLIENT XOR WebUI
      Treiberwiederverwendung über Wiederverbindungen hinweg
      WIFI_STORAGE_RAM wird immer gesetzt
```
