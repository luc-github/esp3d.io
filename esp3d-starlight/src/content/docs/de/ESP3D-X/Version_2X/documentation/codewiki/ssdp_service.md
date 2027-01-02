---
title: "SSDP Service"
---

# SSDP Service

Das Modul SSDP Service stellt eine vollständige, in sich abgeschlossene Implementierung des **Simple Service Discovery Protocol (SSDP)** für ESP-IDF bereit. SSDP ist die Entdeckungsschicht des UPnP-Protokollstapels. Es ermöglicht dem Handbediengerät, sich im lokalen Netzwerk zu melden, damit Host-Tools, Browser und Bedienpanels den HTTP-Endpunkt des Geräts automatisch finden können, ohne dass eine IP-Adresse manuell eingegeben werden muss.

Das Modul ist in zwei Schichten aufgebaut:

- **`components/SSDP_IDF/`** — Eine portable ESP-IDF-Komponente in reinem C, die das SSDP-Protokoll über lwIP-Sockets, FreeRTOS-Tasks und Semaphore implementiert.
- **`main/modules/ssdp/esp3d_ssdp.h`** (`ESP3Dssdp`) — Ein dünner C++-Wrapper, der die Komponente in den Service-Lebenszyklus der Anwendung integriert, die Geräteidentität aus ESP3DSettings liest und den Start über `ESP3DNetworkServices` koordiniert.

> **Build-Einschränkung:** `SSDP_SERVICE` ist standardmäßig für die serielle/USB-CNC- + WiFi-Fernbedienungskonfiguration aktiviert. Es ist **ausschließlich** neben `SOCKET_CLIENT_SERVICE` möglich — siehe `cmake/sanity_check.cmake`. Aktivieren Sie nicht beide. Lesen Sie [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md), bevor Sie die Transportpolitik ändern.

---

## Architekturübersicht

```mermaid
graph TD
    subgraph Application["Anwendungsschicht"]
        NS["ESP3DNetworkServices\n(esp3d_network_services.h)"]
        SSDP_CPP["ESP3Dssdp\n(esp3d_ssdp.h)"]
    end

    subgraph Component["SSDP_IDF-Komponente (C)"]
        API["Öffentliche API\nssdp_init / ssdp_start / ssdp_stop\nget_ssdp_schema_str"]
        TASK["ssdp_running_task\n(FreeRTOS-Task)"]
        CFG["ssdp_task_config_t\n(Interner Laufzeitzustand)"]
        SOCK["IPv4-UDP-Multicast-Socket\n239.255.255.250:1900"]
        SEM["Semaphore\nssdp_send / ssdp_on_packet"]
    end

    subgraph Network["Netzwerkschicht"]
        NETIF["esp_netif (lwIP)\nWIFI_STA / WIFI_AP / ETH"]
    end

    subgraph Callers["Externe Aufrufer"]
        HTTP["HTTP-Dienst\n(esp3d_http_service)"]
        BROWSER["UPnP-Client\n(Browser / Host-Tool)"]
    end

    NS -->|"deferred begin()"| SSDP_CPP
    SSDP_CPP -->|"ssdp_init() + ssdp_start()"| API
    API --> TASK
    API --> CFG
    TASK --> SOCK
    TASK --> SEM
    SOCK <-->|"UDP-Multicast"| NETIF
    NETIF <-.->|"M-SEARCH / NOTIFY"| BROWSER
    HTTP -->|"GET /description.xml"| BROWSER
    SSDP_CPP -->|"get_schema()"| HTTP
```

---

## Komponentenstruktur

```mermaid
graph LR
    subgraph Header["ssdp.h (öffentliche Schnittstelle)"]
        CONFIG["ssdp_config_t"]
        DEFAULT["SDDP_DEFAULT_CONFIG()"]
        FN1["ssdp_init()"]
        FN2["ssdp_start()"]
        FN3["ssdp_stop()"]
        FN4["get_ssdp_schema_str()"]
    end

    subgraph Impl["ssdp.c (Implementierung)"]
        RTCFG["ssdp_task_config_t\n(internes Laufzeit-Struct)"]
        RTASK["ssdp_running_task()"]
        ONPKT["onPacket()"]
        SEND["ssdp_send()"]
        UUID["ssdp_set_UUID()"]
        IP["ssdp_get_LocalIP()"]
    end

    FN1 --> SEM_INIT["Binäre Semaphoren erstellen"]
    FN2 --> RTCFG
    FN2 --> RTASK
    FN3 --> BYEBYE["BYEBYE senden\n+ gesamten Heap-Speicher freigeben"]
    FN4 --> SCHEMA_BUILD["XML bei Bedarf erstellen\nmittels sprintf in calloc-Puffer"]

    RTASK --> ONPKT
    RTASK --> SEND
    ONPKT --> SEND
    FN2 --> UUID
    UUID --> IP
```

---

## Zweischichtiges Design

| Ebene | Datei | Sprache | Rolle |
|---|---|---|---|
| **Anwendungs-Wrapper** | `main/modules/ssdp/esp3d_ssdp.h` | C++ | Liest die Einstellungen, integriert sich in `ESP3DNetworkServices`, verwaltet den verzögerten Start |
| **Protokollkomponente** | `components/SSDP_IDF/ssdp.c/.h` | C | Implementiert das SSDP-Wire-Protokoll, besitzt die FreeRTOS-Task und den Socket |

Der Wrapper ruft `ssdp_init()` einmal während des Firmware-Boots und `ssdp_start()` auf, wenn das Netzwerk bereit ist, und übergibt eine gefüllte `ssdp_config_t`. Aus Sicht des Wrappers ist die Komponente zustandslos — der gesamte Runtime-Zustand liegt in der internen Heap-Zuweisung von `ssdp_task_config_t`, die vollständig durch `ssdp_stop()` freigegeben wird.

---

## Konfigurationsreferenz — `ssdp_config_t`

Definiert in `components/SSDP_IDF/include/ssdp.h`. Alle String-Felder werden während `ssdp_start()` in interne Heap-Puffer **kopiert**, damit vom Aufrufer besessene Strings unmittelbar nach der Rückkehr des Aufrufs freigegeben werden können.

### Task-Parameter

| Feld | Typ | Standard | Beschreibung |
|---|---|---|---|
| `task_priority` | `unsigned` | `tskIDLE_PRIORITY + 5` | FreeRTOS-Task-Priorität |
| `stack_size` | `size_t` | `4096` | Stackgröße in Bytes für die SSDP-Task |
| `core_id` | `BaseType_t` | `tskNO_AFFINITY` | CPU-Kern-Zugehörigkeit (`0`, `1` oder `tskNO_AFFINITY`) |

### Protokollparameter

| Feld | Typ | Standard | Beschreibung |
|---|---|---|---|
| `ttl` | `uint8_t` | `2` | UDP-Multicast-TTL (Hops) |
| `port` | `uint16_t` | `80` | HTTP-Port, der im SSDP-LOCATION-Header angekündigt wird |
| `interval` | `uint32_t` | `1200` | Periodisches NOTIFY-Intervall in Sekunden |
| `mx_max_delay` | `uint16_t` | `10000` | Maximale MX-Antwortverzögerung in Millisekunden |

### Geräteidentität

| Feld | Typ | Maximale Länge | Beschreibung |
|---|---|---|---|
| `uuid_root` | `const char*` | 27 Zeichen | Wurzelpräfix für die aus der MAC abgeleitete UUID (muss exakt der Länge von `SSDP_UUID_ROOT` entsprechen) |
| `uuid` | `const char*` | 36 Zeichen | Vollständige UUID als Überschreibung; wenn gesetzt, wird `uuid_root` ignoriert |
| `device_type` | `const char*` | 64 Zeichen | UPnP-Gerätetyp (z. B. `"Basic"`) |
| `friendly_name` | `const char*` | 64 Zeichen | Für Menschen lesbarer Gerätename, der in den Discovery-Ergebnissen angezeigt wird |
| `serial_number` | `const char*` | 32 Zeichen | Seriennummer des Geräts |

### URLs

| Feld | Typ | Maximale Länge | Beschreibung |
|---|---|---|---|
| `schema_url` | `const char*` | 64 Zeichen | Pfad zum UPnP-XML-Schema (z. B. `"description.xml"`) |
| `presentation_url` | `const char*` | 128 Zeichen | URL der Browser-Landingpage |
| `manufacturer_url` | `const char*` | 128 Zeichen | Website des Herstellers |
| `model_url` | `const char*` | 128 Zeichen | URL mit Modellinformationen |

### Gerätedetails

| Feld | Typ | Maximale Länge | Beschreibung |
|---|---|---|---|
| `manufacturer_name` | `const char*` | 64 Zeichen | Anzeigename des Herstellers |
| `model_name` | `const char*` | 64 Zeichen | Modellname |
| `model_number` | `const char*` | 32 Zeichen | Modellnummer / Firmware-Version |
| `model_description` | `const char*` | 64 Zeichen | Kurze Gerätebeschreibung |
| `server_name` | `const char*` | 64 Zeichen | SERVER-Header-Zeichenkette (z. B. `"SSDPServer/1.0"`) |
| `services_description` | `const char*` | 256 Zeichen | Roher XML-Inhalt von `<serviceList>` |
| `icons_description` | `const char*` | 256 Zeichen | Roher XML-Inhalt von `<iconList>` |

**Makro für die Standardkonfiguration:**

```c
ssdp_config_t cfg = SDDP_DEFAULT_CONFIG();
// Override as needed:
cfg.port          = 80;
cfg.friendly_name = "Pibot Pendant";
cfg.model_name    = "PibotCNC";
ssdp_start(&cfg);
```

---

## Lebenszyklus und Prozessablauf

```mermaid
sequenceDiagram
    participant NET as ESP3DNetworkServices
    participant CPP as ESP3Dssdp
    participant API as ssdp_init / ssdp_start / ssdp_stop
    participant TASK as ssdp_running_task
    participant SOCK as Multicast-Socket

    NET->>CPP: begin() [nach Netzwerkbereitstellung verzögert]
    CPP->>API: ssdp_init()
    note over API: Erzeugt zwei binäre Semaphoren:\nssdp_send + ssdp_on_packet
    API-->>CPP: ESP_OK
    CPP->>API: ssdp_start(&config)
    note over API: Weist ssdp_task_config_t zu\nKopiert alle String-Felder\nErzeugt UUID aus MAC
    API->>TASK: xTaskCreatePinnedToCore()
    TASK->>SOCK: create_multicast_ipv4_socket()\nbind(:1900), IP_ADD_MEMBERSHIP
    note over TASK: select()-Schleife, 2 s Timeout

    loop Alle interval Sekunden
        TASK->>SOCK: ssdp_send(NOTIFY)
        SOCK-->>TASK: SSDP NOTIFY gesendet an 239.255.255.250:1900
    end

    note over NET: Bei Netzwerk-Shutdown
    NET->>CPP: end()
    CPP->>API: ssdp_stop()
    API->>SOCK: ssdp_send(BYEBYE)
    API->>TASK: ssdp_running = false
    note over TASK: Schleife endet -> vTaskDelete(NULL)
    API->>SOCK: Shutdown + Socket schließen
    note over API: Gibt ssdp_task_config_t\nund alle String-Puffer frei
```

---

## Interne Task-Architektur

> a14: Die Verzögerung für den Socket-Wiederholungsversuch beträgt `vTaskDelay(pdMS_TO_TICKS(10))` (ein Tick). Das frühere `vTaskDelay(5 / portTICK_PERIOD_MS)` ergab bei `FREERTOS_HZ=100` 0 Ticks, also ein reines Yield, sodass die Wiederholungsschleife im Busy-Wait lief.

`ssdp_running_task` ist der Kern der Komponente. Er führt eine **select-basierte Socket-Schleife** mit einem Timeout von 2 Sekunden aus und verarbeitet sowohl eingehende Discovery-Pakete als auch ausgehende periodische Benachrichtigungen. Schlägt der Socket fehl (z. B. Netzwerk ausgefallen), schließt die Schleife ihn und erstellt den Socket von neuem.

```mermaid
flowchart TD
    START([ssdp_running_task startet])
    CREATE["create_multicast_ipv4_socket()\nPF_INET / SOCK_DGRAM\nbind :1900\nIP_MULTICAST_TTL\nIP_ADD_MEMBERSHIP"]
    FAIL_CHECK{Socket < 0?}
    DELAY5[vTaskDelay 10 ms]
    SELECT["select()\n2 s Timeout"]
    RECV_CHECK{Daten bereit?}
    RECV["recvfrom()\nPuffer bis zu 1401 Bytes"]
    ONPKT["onPacket()\nZustandsmaschine parsen + Antwort"]
    NOTIFY_CHECK{"notify_time\nabgelaufen?"}
    SEND_NOTIFY["ssdp_send(NOTIFY)\nan Multicast-Gruppe"]
    ERR_CHECK{select-Fehler?}
    RESTART["shutdown + Socket schließen\näußere Schleife neu starten"]
    STOP_CHECK{ssdp_running\n== false?}
    DELETE([vTaskDelete NULL])

    START --> CREATE
    CREATE --> FAIL_CHECK
    FAIL_CHECK -->|ja| DELAY5 --> CREATE
    FAIL_CHECK -->|nein| SELECT
    SELECT --> RECV_CHECK
    RECV_CHECK -->|ja| RECV --> ONPKT --> NOTIFY_CHECK
    RECV_CHECK -->|nein| NOTIFY_CHECK
    NOTIFY_CHECK -->|ja| SEND_NOTIFY --> ERR_CHECK
    NOTIFY_CHECK -->|nein| ERR_CHECK
    ERR_CHECK -->|Fehler| RESTART --> STOP_CHECK
    ERR_CHECK -->|OK| SELECT
    STOP_CHECK -->|true| DELETE
    STOP_CHECK -->|false| CREATE
```

### Absicherung durch Semaphoren

Zwei binäre Semaphoren verhindern gleichzeitige Sendeoperationen oder eine gleichzeitige Paketverarbeitung:

| Semaphore | Schützt | Gehalten während |
|---|---|---|
| `ssdp_send_xSemaphore` | `ssdp_send()` | Gesamter Datagrammaufbau + `sendto()` |
| `ssdp_on_packet_xSemaphore` | `onPacket()` | Vollständiges M-SEARCH-Parsing + Antwortweiterleitung |

Beide werden mit einem Timeout von 10 Ticks genommen. Ein Fehler beim Akquirieren wird als Fehler protokolliert und die Operation für diesen Zyklus stillschweigend übersprungen.

---

## SSDP-Nachrichtenfluss

### M-SEARCH-Discovery (Eingehend)

Wenn ein UPnP-Client ein M-SEARCH-Datagramm an `239.255.255.250:1900` sendet, parst `onPacket()` es mit einer zeichenweisen Zustandsmaschine (`METHOD -> URI -> PROTO -> KEY -> VALUE`) und sendet eine Unicast-Antwort HTTP/1.1 an den anfragenden Host zurück.

```mermaid
sequenceDiagram
    participant CLIENT as UPnP-Client
    participant SOCK as Multicast-Socket:1900
    participant PARSER as Zustandsautomat onPacket()
    participant SEND as ssdp_send()

    CLIENT->>SOCK: M-SEARCH * HTTP/1.1\nHOST: 239.255.255.250:1900\nMAN: "ssdp:discover"\nST: ssdp:all\nMX: 3

    SOCK->>PARSER: Rohdatagramm + entfernte Adresse/Port

    alt ST = "ssdp:all" oder "upnp:rootdevice"
        PARSER->>PARSER: stmatch=true, usn_suffix="::upnp:rootdevice"
    else ST entspricht dem konfigurierten device_type
        PARSER->>PARSER: stmatch=true, usn_suffix="::<device_type>"
    else Keine Übereinstimmung
        PARSER->>PARSER: state=ABORT, Paket verwerfen
    end

    PARSER->>SEND: ssdp_send(sock, NONE, remote_addr, remote_port)
    SEND->>CLIENT: HTTP/1.1 200 OK\nEXT:\nCACHE-CONTROL: max-age=1200\nSERVER: <server_name> UPNP/1.1 <model>/<version>\nUSN: uuid:<uuid>::upnp:rootdevice\nST: upnp:rootdevice\nLOCATION: http://<ip>:<port>/description.xml
```

### Periodisches NOTIFY (Ausgehend)

Alle `interval` Sekunden sendet der Task eine unaufgefordert gesendete `ssdp:alive`-Ankündigung an die SSDP-Multicast-Gruppe, sodass alle UPnP-Clients im Subnetz ihre Gerätetabelle ohne Abfragen aktualisieren können.

```mermaid
sequenceDiagram
    participant TASK as ssdp_running_task
    participant SEND as ssdp_send(NOTIFY)
    participant MCAST as 239.255.255.250:1900

    note over TASK: notify_time abgelaufen (Intervall in Sekunden abgelaufen)
    TASK->>SEND: ssdp_send(sock, NOTIFY, 0, 0)
    note over SEND: Sets respond_type = 'upnp:rootdevice'\nusn_suffix = '::upnp:rootdevice'
    SEND->>MCAST: NOTIFY * HTTP/1.1\nHOST: 239.255.255.250:1900\nNTS: ssdp:alive\nCACHE-CONTROL: max-age=1200\nSERVER: ...\nUSN: uuid:<uuid>::upnp:rootdevice\nNT: upnp:rootdevice\nLOCATION: http://<ip>:<port>/description.xml
```

### BYEBYE (Herunterfahren)

Wird einmalig während `ssdp_stop()` gesendet, um die Entfernung aus dem Netzwerk zu signalisieren, bevor der Socket geschlossen wird. Dies ermöglicht es UPnP-Clients, das Gerät sofort aus ihren Listen zu entfernen, anstatt auf das Ablaufen des Cache zu warten.

```mermaid
sequenceDiagram
    participant APP as ssdp_stop()
    participant SEND as ssdp_send(BYEBYE)
    participant MCAST as 239.255.255.250:1900

    APP->>SEND: ssdp_send(sock, BYEBYE, 0, 0)
    SEND->>MCAST: NOTIFY * HTTP/1.1\nHOST: 239.255.255.250:1900\nNTS: ssdp:byebye\nUSN: uuid:<uuid>::upnp:rootdevice\nNT: upnp:rootdevice
    APP->>APP: ssdp_running = false\nvTaskDelay(100 ms)\nalle Puffer freigeben
```

---

## UUID-Generierung

Die Geräte-UUID wird deterministisch aus der in den eFuses hinterlegten MAC-Adresse des ESP32 abgeleitet. `ssdp_set_UUID()` liest die MAC über `esp_efuse_mac_get_default()` und hängt die unteren drei Bytes (Indizes 2, 1, 0) als Hex-Ziffern an einen konfigurierbaren Root-Präfix an.

```
Default root:  "38323636-4558-4dda-9188-cda0e6"
MAC bytes 2-0:  XX  YY  ZZ
Result UUID:   "38323636-4558-4dda-9188-cda0e6XXYYZZ"
```

Dies stellt sicher, dass jedes physische Gerät eine eindeutige, stabile UUID besitzt, ohne dass NVS-Speicher erforderlich ist. Priorität der UUID-Auswahl:

1. `configuration->uuid` gesetzt (genau 36 Zeichen) — wird unverändert verwendet.
2. `configuration->uuid_root` gesetzt (genau 27 Zeichen) — kombiniert mit dem MAC-Suffix.
3. Keiner von beiden gesetzt — Standardpräfix `SSDP_UUID_ROOT` + MAC-Suffix.

---

## UPnP-XML-Schema

`get_ssdp_schema_str()` erstellt dynamisch die UPnP-Gerätebeschreibungs-XML, die HTTP-Clients von der LOCATION-URL abrufen (typischerweise `GET /description.xml`). Die XML folgt dem UPnP-1.1-Geräteschema:

```xml
<?xml version="1.0"?>
<root xmlns="urn:schemas-upnp-org:device-1-0">
  <specVersion><major>1</major><minor>0</minor></specVersion>
  <URLBase>http://<ip>:<port>/</URLBase>
  <device>
    <deviceType>urn:schemas-upnp-org:device:<device_type>:1</deviceType>
    <friendlyName>...</friendlyName>
    <presentationURL>...</presentationURL>
    <serialNumber>...</serialNumber>
    <modelName>...</modelName>
    <modelDescription>...</modelDescription>
    <modelNumber>...</modelNumber>
    <modelURL>...</modelURL>
    <manufacturer>...</manufacturer>
    <manufacturerURL>...</manufacturerURL>
    <UDN>uuid:...</UDN>
    <serviceList>...</serviceList>
    <iconList>...</iconList>
  </device>
</root>
```

> **Hinweis zum Speicher:** Der Schema-Puffer wird bei jedem Aufruf neu allokiert, und die vorherige Allokierung wird zuerst freigegeben. Der Aufrufer darf den zurückgegebenen Pointer **nicht** freigegeben und ihn nicht über mehrere Aufrufe hinweg cachen. Prüfen Sie bei wenig Speicher vor dem Aufruf den verfügbaren Heap.

---

## Integration in Netzwerkdienste

`ESP3DNetworkServices` besitzt alle Discovery-Dienste (mDNS und SSDP) und verwaltet deren verzögerten Start. Beide werden bei `begin()` als ausstehend markiert und tatsächlich erst gestartet, sobald die Netzwerkschnittstelle als bereit bestätigt wurde.

```mermaid
flowchart LR
    subgraph begin["ESP3DNetworkServices::begin()"]
        MDNS_D["_mdns_defer_pending = true"]
        SSDP_D["_ssdp_defer_pending = true"]
    end

    subgraph handle["ESP3DNetworkServices::handle()\naus networkTask aufgerufen"]
        MDNS_CHECK{"mDNS-Frist\nerreicht?"}
        SSDP_CHECK{"SSDP-Frist\nerreicht?"}
        MDNS_START["ESP3DmDNS::begin()"]
        SSDP_START["ESP3Dssdp::begin()\nssdp_init() + ssdp_start()"]
    end

    MDNS_D --> MDNS_CHECK
    SSDP_D --> SSDP_CHECK
    MDNS_CHECK -->|ja| MDNS_START
    SSDP_CHECK -->|ja| SSDP_START
```

Siehe [mdns.md](mdns.md) für den begleitenden mDNS-Dienst, der parallel zu SSDP läuft. Den vollständigen Netzwerklebenszyklus finden Sie in [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md).

---

## Build-Beschränkungen

| Bedingung | SSDP-Status | Hinweise |
|---|---|---|
| `SOCKET_CLIENT_SERVICE=OFF` (Standard) | **Aktiviert** | Serielles/USB-CNC + WiFi-Fernkonfiguration |
| `SOCKET_CLIENT_SERVICE=ON` | **Verboten** | `sanity_check.cmake` blockiert diese Kombination hart |
| Bluetooth-Modus aktiv | **N/V** | WiFi-Stack nicht vorhanden; SSDP wird nicht kompiliert oder gestartet |

Wenn `SOCKET_CLIENT_SERVICE` ON ist, ist der WiFi-Stack vollständig dem TCP-CNC-Link gewidmet. SSDP-Multicast auf derselben Schnittstelle erhöht das Fragmentierungsrisiko und kann `EAGAIN`-Fehler im lwIP-Stack verursachen. Siehe [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) für das Vorgehen bei Fragmentierung und [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) für die vollständige Feature-Kompatibilitätsmatrix.

---

## Speicheraspekte

Die SSDP-Komponente führt während `ssdp_start()` mehrere `calloc()`-Allokierungen durch — eine pro String-Feld in `ssdp_config_t` plus einen UDP-Empfangspuffer mit 1401 Bytes. Alle werden von `ssdp_stop()` freigegeben.

| Allokierung | Ungefähre Größe |
|---|---|
| Struct `ssdp_task_config_t` | ~200 Bytes |
| Empfangspuffer für UDP-Datengramme | 1401 Bytes |
| UUID-Puffer | 37 Bytes |
| Alle String-Felder zusammen (typisch) | ~600 Bytes |
| FreeRTOS-Task-Stack | 4096 Bytes (konfigurierbar über `stack_size`) |
| Schema-Puffer (bei Bedarf, pro Aufruf) | ~500–800 Bytes |
| Datengrammpuffer pro Sendevorgang | Dynamisch; wird unmittelbar nach `sendto()` freigegeben |

**Wichtige Regeln:**

- Wenn eine Allokierung innerhalb von `ssdp_start()` fehlschlägt, wird `err_start` zu `ESP_ERR_NO_MEM` und die Funktion kehrt zurück — aber **teilweise Allokierungen werden nicht** von `ssdp_start()` selbst freigegeben. Rufen Sie nach einem fehlgeschlagenen `ssdp_start()` immer `ssdp_stop()` auf, um den teilweisen Zustand freizugeben.
- Der Schema-Puffer wird bei jedem Aufruf von `get_ssdp_schema_str()` freigegeben und neu allokiert. Cachen Sie den zurückgegebenen Pointer nicht über mehrere Aufrufe hinweg.

---

## API-Zusammenfassung

### C-API auf niedriger Ebene (`components/SSDP_IDF/`)

| Funktion | Gibt zurück | Beschreibung |
|---|---|---|
| `ssdp_init()` | `esp_err_t` | Erstellt die zwei binären Semaphore. Einmal vor `ssdp_start()` aufrufen. Gibt bei Allokierungsfehler `ESP_ERR_NO_MEM` zurück. |
| `ssdp_start(config)` | `esp_err_t` | Validiert und kopiert alle Konfigurationsfelder, allokiert den Runtime-Zustand und startet den FreeRTOS-Task. Gibt `ESP_ERR_INVALID_STATE` zurück, wenn der Dienst bereits läuft oder nicht initialisiert wurde. |
| `ssdp_stop()` | `esp_err_t` | Sendet BYEBYE, signalisiert der Task-Schleife das Beenden, schließt den Socket und gibt den gesamten allozierten Speicher frei. Kann nach einem teilweise fehlgeschlagenen `ssdp_start()` aufgerufen werden. |
| `get_ssdp_schema_str()` | `const char*` | Gibt die dynamisch erstellte UPnP-XML-Beschreibung zurück. Gibt `NULL` zurück, wenn SSDP nicht gestartet ist oder die Allokierung fehlschlägt. Der Aufrufer darf den Pointer nicht freigegeben. |

### C++-Wrapper der Anwendungsschicht (`ESP3Dssdp`)

| Methode | Beschreibung |
|---|---|
| `begin()` | Ruft `ssdp_init()` + `ssdp_start()` mit den aus ESP3DSettings stammenden Einstellungen auf |
| `handle()` | Keine Aktion — das Protokoll wird vollständig vom internen FreeRTOS-Task gesteuert |
| `end()` | Ruft `ssdp_stop()` auf |
| `get_schema()` | Delegiert an `get_ssdp_schema_str()` |
| `started()` | Gibt den `_started`-Status zurück |

---

## Verwandte Dokumentation

| Dokument | Beziehung |
|---|---|
| [mdns.md](mdns.md) | Peer-Discovery-Dienst, der von `ESP3DNetworkServices` gemeinsam mit SSDP verwaltet wird |
| [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | Netzwerklebenszyklus, der den SSDP-Start steuert |
| [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) | Feature-Kompatibilitätsmatrix; WiFi/CNC-Nutzungsmodell und Design der Netzwerk-"Tickets" |
| [features.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/features.md) | Matrix Hardware / Konnektivität / Dienste × SKU |
| [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Vorgehen bei Heap-Fragmentierung; Abschnitt zur Fragmentierung bei seriellem CNC + WiFi-Fernbedienung |
