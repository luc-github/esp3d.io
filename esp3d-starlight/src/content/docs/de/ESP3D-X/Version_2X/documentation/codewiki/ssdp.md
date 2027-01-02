---
title: "SSDP-Dienst — ESP3D-X-Referenz"
---

# SSDP-Dienst — ESP3D-X-Referenz

Build-Guard: `ESP3D_SSDP_FEATURE`  
CMake-Option: `SSDP_SERVICE` (Standard **ON**)  
Globale Instanz: `esp3d_ssdp_service`

---

## Übersicht

Das SSDP-Modul (Simple Service Discovery Protocol) überträgt die Präsenz des Geräts im lokalen Netzwerk über UDP-Multicast anhand des UPnP-basierten SSDP-Standards. Es ermöglicht die automatische Erkennung durch den Windows-Netzwerk-Explorer, UPnP-fähige Clients und jedes Tool, das auf der SSDP-Multicast-Adresse (`239.255.255.250:1900`) lauscht.

Das Modul ist ein dünner Wrapper um die Komponente `SSDP_IDF` (eine FreeRTOS-native, IDF-kompatible SSDP-Bibliothek). `ESP3Dssdp` konfiguriert die Bibliothek anhand der NVS-Einstellungen und der Identitäts-Makros der Firmware und überlässt die UDP-Multicast-Schleife anschließend einer eigenständigen `SSDP_IDF`-FreeRTOS-Task. Ein aktives Abfragen ist für die Anwendung nicht erforderlich: `handle()` ist ein No-op.

SSDP ergänzt [mDNS](mdns.md) als zweiten Netzwerk-Ankündigungsdienst. Sind beide aktiviert, startet SSDP **nachdem** mDNS seine Initialisierung abgeschlossen hat, mit einstellbarer Verzögerung, um die Spitzen der RAM-Allokierung zu verteilen.

---

## Architektur

```mermaid
graph TD
    subgraph Network_Services["ESP3DNetworkServices (WiFi STA/AP)"]
        NS[ESP3DNetworkServices]
        MDNS[ESP3DmDNS]
        SSDP["ESP3Dssdp\nesp3d_ssdp_service"]
    end

    subgraph SSDP_IDF["SSDP_IDF-Komponente (C-Bibliothek)"]
        SI["ssdp_init / ssdp_start / ssdp_stop"]
        ST["ssdp_running_task\n(FreeRTOS-Task)"]
        SC[get_ssdp_schema_str]
    end

    subgraph Config_Sources["Konfigurationsquellen"]
        NVS["ESP3DSettings\n(NVS - http_port, hostname)"]
        EFUSE["esp3d_hal::getEfuseMac()"]
        MACROS["Customization-Makros\ncustomizations/ssdp/customizations.h"]
    end

    HTTP["esp3dHttpService\n(/description.xml handler)"]

    NS -->|"verzögertes begin()"| SSDP
    MDNS -->|"Abschluss löst SSDP-Verzögerung aus"| NS
    SSDP -->|ssdp_init + ssdp_start| SI
    SI -->|xTaskCreate| ST
    SSDP -->|get_schema| SC
    SC -->|"XML-Zeichenkette"| HTTP
    NVS -->|"port, friendly_name"| SSDP
    EFUSE -->|serial_number| SSDP
    MACROS -->|"Felder model / manufacturer"| SSDP
    ST -->|"UDP multicast\n239.255.255.250:1900"| NET(("Network\nUDP Multicast"))
```

## Komponenten-Schichten

| Schicht | Datei(en) | Sprache | Rolle |
|---|---|---|---|
| Anwendungs-Kapselung | `main/modules/ssdp/esp3d_ssdp.h` / `.cpp` | C++ | Verwaltung des Lebenszyklus, Zusammenstellung der Konfiguration |
| Protokollbibliothek | `components/SSDP_IDF/ssdp.c` / `include/ssdp.h` | C | UDP-Multicast, NOTIFY, M-SEARCH-Antwort |
| Anpassung | `customizations/ssdp/customizations.h` | C (Makros) | Überschreibungen der Board-/Produktidentität |
| Netzwerk-Orchestrierung | `main/modules/network/esp3d_network_services.cpp` | C++ | Reihenfolge von aufgeschobenem Start und Herunterfahren |

---

## Startablauf

SSDP wird immer **aufgeschoben** gestartet, um Konflikte bei der RAM-Zuweisung mit anderen Diensten zu vermeiden, die früher initialisiert werden (HTTP, Authentifizierung, mDNS).

```mermaid
sequenceDiagram
    participant NS   as ESP3DNetworkServices
    participant MDNS as ESP3DmDNS
    participant SSDP as ESP3Dssdp
    participant LIB  as "SSDP_IDF (ssdp.c)"
    participant TASK as ssdp_running_task

    NS->>NS: begin()
    NS->>NS: Auth, HTTP, Benachrichtigungen werden gestartet...

    alt mDNS aktiviert (ESP3D_MDNS_FEATURE)
        NS->>NS: verzögerten Start von mDNS einplanen
        Note over NS: handle() wird ausgelöst nach<br/>ESP3D_NETSERVICE_ANNOUNCE_DEFER_MS
        NS->>MDNS: begin()
        MDNS-->>NS: Start erfolgreich
        NS->>NS: SSDP einplanen:<br/>+ESP3D_NETSERVICE_SSDP_AFTER_MDNS_MS
    else mDNS deaktiviert
        NS->>NS: SSDP planen:<br/>+ESP3D_NETSERVICE_ANNOUNCE_DEFER_MS
    end

    Note over NS: handle() wird ausgelöst, wenn die Frist abläuft
    NS->>SSDP: begin()
    SSDP->>LIB: ssdp_init()
    SSDP->>SSDP: ssdp_config_t erstellen<br/>(NVS + Makros + eFuse-MAC)
    SSDP->>LIB: ssdp_start(&config)
    LIB->>TASK: xTaskCreate(ssdp_running_task)
    TASK-->>NET: tritt der Multicast-Gruppe 239.255.255.250 bei
    TASK-->>NET: sendet initiales NOTIFY
    SSDP-->>NS: _started = true

    loop In jedem Intervall (standardmäßig 1200 s)
        TASK-->>NET: NOTIFY (periodische erneute Ankündigung)
    end

    NET-->>TASK: M-SEARCH empfangen
    TASK-->>NET: HTTP/1.1 200 OK (Unicast-Antwort)
```

---

## Verhalten der SSDP_IDF-Task

Der `ssdp_running_task` läuft als unabhängiger FreeRTOS-Task über die gesamte Lebensdauer des SSDP-Dienstes. Er:

1. Erstellt einen UDP-Multicast-Socket und tritt der SSDP-Multicast-Gruppe bei (`239.255.255.250:1900`).
2. Betritt eine `select()`-Schleife mit einem Timeout von 2 Sekunden.
3. Ruft beim Empfang eines Datagramms `onPacket()` auf:
   - Parst `M-SEARCH`-Anfragen (Geräte-Erkennung durch Clients).
   - Antwortet mit einer Unicast-`HTTP/1.1 200 OK`-Antwort, die die Felder der UPnP-Gerätebeschreibung enthält.
   - Beachtet den `MX`-Header und wendet eine zufällige Verzögerung an, die bei `mx_max_delay` gedeckelt ist (Standard 10 000 ms).
4. Sendet periodisch `NOTIFY`-Datagramme alle `interval` Sekunden (Standard 1 200 s = 20 Minuten), damit das Gerät in den Caches der Clients sichtbar bleibt.
5. Schließt bei einem Socket-Fehler den Socket und öffnet ihn automatisch neu (selbstheilende Schleife).

---

## Konfigurationsfelder

Die Struct `ssdp_config_t` wird direkt auf die Felder der UPnP-Gerätebeschreibung abgebildet. `SDDP_DEFAULT_CONFIG()` setzt sichere Standardwerte; `ESP3Dssdp::begin()` überschreibt die folgenden Felder.

### Felder, die zur Laufzeit von `begin()` überschrieben werden

| Feld | Quelle | Beispiel |
|---|---|---|
| `friendly_name` | `esp3dWifiClient.getHostName()` (NVS-Hostname) | `"pendant-001"` |
| `serial_number` | `esp3d_hal::getEfuseMac()` als Dezimalzeichenkette | `"3927502938"` |
| `port` | NVS-Einstellung `esp3d_http_port` | `80` |
| `model_name` | Makro `ESP3D_MODEL_NAME` **oder** `TFT_TARGET` | `"pibot_pendant_v1_0"` |
| `model_number` | Makro `ESP3D_MODEL_NUMBER` **oder** `ESP3D_X_VERSION` | `"2.0.0.a14"` |
| `model_url` | Makro `ESP3D_MODEL_URL` **oder** `ESP3D_X_FW_URL` | GitHub-Firmware-URL |
| `model_description` | Makro `ESP3D_MODEL_DESCRIPTION` (optional) | `"ESP32 CNC Pendant"` |
| `manufacturer_name` | Makro `ESP3D_MANUFACTURER_NAME` | `"Espressif Systems"` |
| `manufacturer_url` | Makro `ESP3D_MANUFACTURER_URL` | `"https://www.espressif.com"` |
| `device_type` | Fest codiert auf `"rootdevice"` | `"rootdevice"` |

### Felder mit Standardwerten

| Feld | Standardwert | Hinweise |
|---|---|---|
| `task_priority` | `tskIDLE_PRIORITY + 5` | FreeRTOS-Task-Priorität |
| `stack_size` | `4096` Bytes | Task-Stackgröße |
| `core_id` | `tskNO_AFFINITY` | Wechselt zwischen Core 0 und Core 1 |
| `ttl` | `2` | IP-TTL für Multicast-Pakete |
| `interval` | `1200` s | Intervall für die NOTIFY-Wiederbekanntgabe |
| `mx_max_delay` | `10000` ms | Maximale zufällige Verzögerung der M-SEARCH-Antwort |
| `schema_url` | `"description.xml"` | URL-Pfad, der vom HTTP-Dienst bereitgestellt wird |
| `presentation_url` | `"/"` | URL der Geräte-Benutzeroberfläche |
| `server_name` | `"SSDPServer/1.0"` | Wert des HTTP-Server-Headers |
| `uuid_root` / `uuid` | `NULL` | Automatisch aus der MAC von SSDP_IDF generiert |
| `services_description` | `NULL` | UPnP-Diensteliste (nicht verwendet) |
| `icons_description` | `NULL` | UPnP-Symbolliste (nicht verwendet) |

---

## Anpassen der Geräteidentität

Überschreiben Sie Makros in `customizations/ssdp/customizations.h`, um zu ändern, wie sich das Gerät gegenüber Discovery-Clients identifiziert. Alle Makros sind optional; wenn sie nicht definiert sind, werden Ersatzwerte verwendet.

```c
// #define ESP3D_MODEL_NAME        "My CNC Pendant"       // fallback: TFT_TARGET
// #define ESP3D_MODEL_NUMBER      "v2.0"                 // fallback: ESP3D_X_VERSION
// #define ESP3D_MODEL_URL         "https://example.com"  // fallback: ESP3D_X_FW_URL
// #define ESP3D_MODEL_DESCRIPTION "ESP32 Pendant"        // optional, Windows ignores it

#define ESP3D_MANUFACTURER_NAME  "Espressif Systems"   // already set in default customizations
#define ESP3D_MANUFACTURER_URL   "https://www.espressif.com"
```

Board-spezifische Überschreibungen (z. B. für `pibot_pendant_v1_0`) werden in der eigenen `customizations/ssdp/customizations.h` dieses Boards abgelegt.

---

## Schema-XML

Die Bibliothek SSDP_IDF erzeugt aus den Feldern von `ssdp_config_t` zum Zeitpunkt von `ssdp_start()` eine XML-Zeichenkette mit der Gerätebeschreibung (das UPnP-Schema). `ESP3Dssdp::get_schema()` stellt diese Zeichenkette bereit, damit der HTTP-Dienst sie unter `/description.xml` ausliefern kann, wenn ein Discovery-Client die URL abruft, die im `LOCATION`-Header der SSDP-Antwort enthalten ist.

```
ESP3Dssdp::get_schema()
  └── get_ssdp_schema_str()        ← C function from SSDP_IDF
        └── returns pre-built XML string stored in task config buffer
```

Der URL-Pfad (`"description.xml"`) wird über das Konfigurationsfeld `schema_url` fest in die SSDP-Antwort eingetragen und entspricht dem in `esp3dHttpService` registrierten Handler.

---

## Build-Integration

### CMake-Option

Definiert in `CMakeLists.txt`:

```cmake
OPTION(SSDP_SERVICE "SSDP service" ON)
```

### Compile-Definition

Wird von `cmake/features.cmake` gesetzt, wenn sowohl `WIFI_SERVICE` als auch `SSDP_SERVICE` auf ON stehen:

```cmake
if(WIFI_SERVICE)
    if(SSDP_SERVICE)
        add_compile_options(-DESP3D_SSDP_FEATURE=1)
    endif()
endif()
```

SSDP erfordert das Vorhandensein von WiFi — die Definition ist innerhalb des `WIFI_SERVICE`-Blocks verschachtelt und wird **nicht** gesetzt, wenn WiFi deaktiviert ist.

### Gegenseitiger Ausschluss mit `SOCKET_CLIENT_SERVICE`

`cmake/sanity_check.cmake` erzwingt einen harten Build-Fehler, wenn beide gleichzeitig aktiviert sind:

```cmake
if(WIFI_SERVICE AND SOCKET_CLIENT_SERVICE)
    if(SSDP_SERVICE)
        message(FATAL_ERROR "SSDP_SERVICE cannot be enabled with SOCKET_CLIENT_SERVICE. ...")
    endif()
endif()
```

**Begründung:** Wenn `SOCKET_CLIENT_SERVICE` auf ON steht, ist WiFi STA ausschließlich für die ausgehende TCP-Verbindung zum CNC-Controller (FluidNC / grblHAL über TCP) reserviert. SSDP-Multicast gleichzeitig zu betreiben, erzeugt Konflikte im lwIP-Stack und erhöht das Risiko für den minimal freien Heap. Siehe [Network_&_Web_Services.md](Network_and_Web_Services.md) und die Feature-Ressourcen-Matrix (`docs/features/feature_resource_matrix.md`) §2.1 für die vollständige Analyse.

### Standard-Build-Profile

| Profil | `SOCKET_CLIENT_SERVICE` | `SSDP_SERVICE` |
|---|---|---|
| Seriell/USB-CNC + WiFi-Fernzugriff (**Standard**) | OFF | **ON** |
| WiFi-TCP-CNC (Socket-Client) | ON | OFF (durch Sanity-Check blockiert) |

---

## Datenfluss — Entdeckungssequenz

```mermaid
sequenceDiagram
    participant Client as "UPnP-Client\n(z. B. Windows Explorer)"
    participant MCAST  as "239.255.255.250:1900\n(Multicast)"
    participant TASK   as ssdp_running_task
    participant HTTP   as esp3dHttpService

    Client->>MCAST: "M-SEARCH * HTTP/1.1\nST: ssdp:all  MX: 3"

    TASK->>TASK: receives M-SEARCH on multicast socket
    TASK->>TASK: "zufällige Verzögerung (0..MX s, max. mx_max_delay)"
    TASK-->>Client: "HTTP/1.1 200 OK (Unicast)\nUSN / ST / LOCATION: http://device-ip/description.xml"

    Client->>HTTP: "GET /description.xml HTTP/1.1"
    HTTP-->>Client: "200 OK\n(UPnP-XML aus get_ssdp_schema_str())"

    Note over TASK: 'In jedem Intervall (standardmäßig 1200 s):'
    TASK->>MCAST: "NOTIFY * HTTP/1.1 ssdp:alive (Multicast)"
```

---

## Integration in Netzwerkdienste

`esp3d_ssdp_service` wird von `ESP3DNetworkServices` verwaltet und gesteuert. Der relevante Ablauf in `esp3d_network_services.cpp`:

```
ESP3DNetworkServices::begin()
  ├─ ESP3D_MDNS_FEATURE ON  → defers mDNS; after mDNS done, defers SSDP by ESP3D_NETSERVICE_SSDP_AFTER_MDNS_MS
  └─ ESP3D_MDNS_FEATURE OFF → defers SSDP by ESP3D_NETSERVICE_ANNOUNCE_DEFER_MS

ESP3DNetworkServices::handle()   ← called every 10 ms from networkTask
  └─ _ssdp_defer_pending && millis() >= deadline → esp3d_ssdp_service.begin()

ESP3DNetworkServices::end()
  └─ _ssdp_defer_pending = false        ← cancels any pending deferred start
     esp3d_ssdp_service.end()           ← stops running service if started
```

Der Defer-Mechanismus verhindert Spitzen bei der RAM-Allokation. Auth, HTTP, mDNS und SSDP allokieren jeweils Task-Stacks und Heap-Puffer. Durch gestaffelte Starts kann der Allocator jede Anfrage aus einem weniger fragmentierten Heap bedienen. Siehe `docs/guides/esp32_memory_constraints.md` für das allgemeine Fragmentierungsmodell.

---

## API der Klasse `ESP3Dssdp`

Deklariniert in `main/modules/ssdp/esp3d_ssdp.h`.

| Methode | Beschreibung |
|---|---|
| `bool begin()` | Initialisiert SSDP_IDF, baut `ssdp_config_t` zusammen und startet den Multicast-Task. Gibt `true` bei Erfolg zurück. Ruft zuerst `end()` auf, falls bereits gestartet. |
| `void handle()` | **No-op.** Der SSDP_IDF-Task ist eigenständig; ein Polling auf Anwendungsebene ist nicht erforderlich. |
| `void end()` | Ruft `ssdp_stop()` auf und setzt `_started = false`. Wird vom Destruktor und von `ESP3DNetworkServices::end()` aufgerufen. |
| `const char* get_schema()` | Gibt die von SSDP_IDF erzeugte fertige UPnP-XML-Schema-Zeichenkette zurück. Wird vom HTTP-Dienst verwendet, um auf `GET /description.xml` zu antworten. |
| `bool started()` | Gibt `_started` zurück. Inline-Zugriffsmethode. |

## Verwandte Dokumentation

| Dokument | Relevanz |
|---|---|
| [mdns.md](mdns.md) | Paralleler Discovery-Dienst; SSDP startet nach mDNS, wenn beide aktiviert sind |
| [Network_&_Web_Services.md](Network_and_Web_Services.md) | Übersicht des übergeordneten Moduls; Orchestrierung der Netzwerkdienste |
| [network.md](network.md) | `ESP3DNetwork` — WiFi-Lebenszyklus, der aktiv sein muss, bevor SSDP startet |
| [wifi.md](wifi.md) | Treiberebene für WiFi STA/AP; stellt die Netzwerkschnittstelle bereit, die SSDP verwendet |

---

## Dateien

| Datei | Rolle |
|---|---|
| `main/modules/ssdp/esp3d_ssdp.h` | Deklaration der Klasse `ESP3Dssdp`; globales `esp3d_ssdp_service` |
| `main/modules/ssdp/esp3d_ssdp.cpp` | Implementierung von `begin()` / `end()` / `get_schema()` |
| `customizations/ssdp/customizations.h` | Optionale Makros für die Produktidentität (`ESP3D_MODEL_NAME` usw.) |
| `components/SSDP_IDF/include/ssdp.h` | `ssdp_config_t`, `SDDP_DEFAULT_CONFIG()`, C-API-Deklarationen |
| `components/SSDP_IDF/ssdp.c` | `ssdp_running_task`, Multicast-Socket, Logik für NOTIFY / M-SEARCH |
| `main/modules/network/esp3d_network_services.cpp` | Aufgeschobene Start-/Stopp-Sequenz |
| `cmake/features.cmake` | Compile-Define `ESP3D_SSDP_FEATURE` |
| `cmake/sanity_check.cmake` | Prüfung auf gegenseitigen Ausschluss mit `SOCKET_CLIENT_SERVICE` |
