---
title: "mDNS-Modul — ESP3D-X"
---

# mDNS-Modul — ESP3D-X

Das mDNS-Modul (`ESP3DmDNS`) macht das Handbediengerät für andere Geräte im lokalen Netzwerk sichtbar, ohne dass eine manuelle Konfiguration der IP-Adresse nötig ist. Nach dem Verbindungsaufbau über WiFi registriert es das Gerät unter seinem Hostnamen (z. B. `pendant.local`) und veröffentlicht alle aktiven Dienste — HTTP, WebSocket, WebDAV, Socket-Server — als standardmäßige mDNS-Dienstdatensätze. Außerdem stellt es einen umfangreichen `_device-info._tcp`-Datensatz bereit, der Gerätemetadaten aus der Compile-Zeit und aus dem NVS-Speicher kodiert, die für Erkennungstools und Integrationen nützlich sind. Zusätzlich bietet das Modul eine Scan-API, mit der die Firmware selbst andere ESP3D-Geräte im Netzwerk erkennen kann.

**Build-Guard:** `ESP3D_MDNS_FEATURE`

---

## Architekturübersicht

```mermaid
graph TD
    NW[ESP3DNetwork<br/>network.h] -->|"begin()"| NS[ESP3DNetworkServices<br/>network_services.cpp]
    NS -->|"verzögertes begin()"| MDNS[ESP3DmDNS<br/>esp3d_mdns.cpp]
    NS -->|"verzögertes begin() - nach mDNS"| SSDP[ESP3Dssdp<br/>ssdp.h]

    MDNS -->|"mdns_init() / mdns_hostname_set()"| IDF_MDNS[ESP-IDF mdns-Komponente]
    MDNS -->|"registerAnnouncedServices()"| SVC_ESP3D["_esp3d._tcp"]
    MDNS -->|"registerDeviceInfoService()"| SVC_DEV["_device-info._tcp"]
    MDNS -->|"bedingt"| SVC_HTTP["_http._tcp / _https._tcp"]
    MDNS -->|"bedingt"| SVC_WS["_ws._tcp"]
    MDNS -->|"bedingt"| SVC_WD["_webdav._tcp"]
    MDNS -->|"bedingt"| SVC_TEL["_telnet._tcp"]

    CMD[ESP-Befehle<br/>ESP120/121/130/131/160/190/401] -->|"refreshAnnouncements()"| MDNS

    SCAN["servicesScan() / getRecord()"] -->|"mdns_query_ptr()"| IDF_MDNS

    style MDNS fill:#1e6ba8,color:#fff
    style IDF_MDNS fill:#444,color:#fff
```

---

## Modulabhängigkeiten

```mermaid
graph LR
    subgraph mdns_module [mdns-Modul]
        H("esp3d_mdns.h")
        CPP("esp3d_mdns.cpp")
    end

    CPP --> SETTINGS("esp3d_settings.h<br/>NVS-Lesungen beim Start")
    CPP --> NETWORK("network/esp3d_network.h<br/>getBTMac")
    CPP --> FLASH("filesystem/esp3d_flash.h<br/>flashFs - FS-Name und -Größe")
    CPP --> TARGET("esp3d_target.h<br/>ESP3D_TARGET_NAME")
    CPP --> VERSION("esp3d_version.h<br/>ESP3D_X_VERSION")
    CPP --> CUSTOM("customizations/mdns/customizations.h<br/>benutzerdefinierte TXT-Makros")
    CPP --> IDF_MDNS("ESP-IDF mdns.h")
    CPP --> IDF_FLASH("esp_flash.h<br/>Flash-Größe")
    CPP --> IDF_PSRAM("esp_psram.h<br/>CONFIG_SPIRAM")

    CPP -.->|optional| WS_SVC("websocket_server/esp3d_ws_service.h<br/>WS-URI und Subprotokoll")
    CPP -.->|optional| WD_SVC("webdav/esp3d_webdav_service.h<br/>WebDAV-Wurzelpfad")
    CPP -.->|optional| NOTIF("notifications/esp3d_notifications_service.h<br/>Benachrichtigungstyp")
    CPP -.->|optional| CAMERA("camera/camera.h")
    CPP -.->|optional| SENSOR("sensors/esp3d_sensor.h")
    CPP -.->|optional| SD_CFG("filesystem/esp3d_sd_config.h<br/>SD-Schnittstellentyp")

    style mdns_module fill:#1e6ba8,color:#fff
```

---

## Lebenszyklus und Startablauf

mDNS wird während `ESP3DNetworkServices::begin()` **nicht sofort gestartet**. Der Start wird um `ESP3D_NETSERVICE_ANNOUNCE_DEFER_MS` Millisekunden verzögert, damit lwIP und der Netzwerk-Stack sich nach der WiFi-Verbindung beruhigen können. Die `handle()`-Schleife löst das eigentliche `begin()` aus, sobald die Frist abgelaufen ist.

SSDP (siehe [ssdp.md](ssdp.md)) startet weitere `ESP3D_NETSERVICE_SSDP_AFTER_MDNS_MS` Millisekunden nach dem Abschluss von mDNS; dadurch werden die beiden Ankündigungsprotokolle zeitlich gestaffelt und gleichzeitiger Heap-Druck vermieden.

```mermaid
sequenceDiagram
    participant NT as networkTask
    participant NS as ESP3DNetworkServices
    participant MDNS as ESP3DmDNS
    participant IDF as ESP-IDF mdns

    NT->>NS: begin()
    NS->>NS: Auth / Zeit / HTTP / Benachrichtigungen starten
    NS->>NS: set _mdns_defer_pending = true<br/>deadline = now + ANNOUNCE_DEFER_MS
    NS-->>NT: return (Dienste gestartet)

    loop handle()-Abfrage bei ~10 ms
        NT->>NS: handle()
        alt Frist erreicht
            NS->>MDNS: begin()
            MDNS->>IDF: mdns_init()
            MDNS->>IDF: mdns_hostname_set(hostname)
            MDNS->>IDF: mdns_instance_name_set(hostname)
            MDNS->>MDNS: registerAnnouncedServices()
            MDNS-->>NS: true
            NS->>NS: SSDP-Verzögerung einplanen
        end
    end

    Note over NS,MDNS: Bei Änderung der Netzwerkeinstellungen (ESP-Befehle)
    NT->>MDNS: refreshAnnouncements()
    MDNS->>IDF: mdns_service_remove_all()
    MDNS->>MDNS: registerAnnouncedServices()

    Note over NS,MDNS: Bei Netzwerkstopp
    NT->>NS: end()
    NS->>MDNS: end()
    MDNS->>IDF: mdns_service_remove_all()
    MDNS->>IDF: mdns_free()
```

---

## Klassen-API

```mermaid
classDiagram
    class ESP3DmDNS {
        -bool _started
        -mdns_result_t* _scanResults
        -mdns_result_t* _currentresult
        -uint16_t _count

        +begin() bool
        +handle() void
        +end() void
        +refreshAnnouncements() void
        +started() bool
        +getCount() uint16_t
        +servicesScan(service_name, proto) uint16_t
        +getRecord(pos) mdns_result_t*
        +freeServiceScan() void

        -registerAnnouncedServices() bool
        -registerDeviceInfoService() bool
    }
```

### Methodenreferenz

| Methode | Beschreibung |
|---|---|
| `begin()` | Initialisiert den ESP-IDF-mDNS-Stack, setzt Hostname und Instanzname und registriert anschließend alle Dienste. Ruft zuerst `end()` auf, falls der Dienst bereits gestartet wurde. |
| `end()` | Entfernt alle registrierten Dienste, gibt den mDNS-Stack frei und verwirft ausstehende Scan-Ergebnisse. Kann auch aufgerufen werden, wenn der Dienst nicht gestartet ist. |
| `handle()` | Platzhalter ohne Funktion – reserviert für künftige periodische Aufgaben. Wird von `ESP3DNetworkServices::handle()` aufgerufen. |
| `refreshAnnouncements()` | Ruft `mdns_service_remove_all()` auf und führt danach `registerAnnouncedServices()` erneut aus, wobei NVS neu gelesen wird. Fällt auf einen vollständigen `end()`/`begin()`-Zyklus zurück, wenn `remove_all` fehlschlägt. |
| `servicesScan(service, proto)` | Fragt das Netzwerk nach einem bestimmten Diensttyp ab (Standard `_esp3d._tcp`), blockiert bis zu 3 000 ms und füllt die interne Ergebnisliste. Gibt die Anzahl der Datensätze zurück. |
| `getRecord(pos)` | Gibt den Datensatz mit dem Index `pos` zurück oder den nächsten Datensatz der Reihe nach, wenn `pos == -1` (Iterator-Modus). Gibt `nullptr` zurück, wenn der Index außerhalb des Bereichs liegt oder der Dienst nicht gestartet ist. |
| `freeServiceScan()` | Gibt alle Scan-Ergebnisse über `mdns_query_results_free()` frei und setzt den Iterator zurück. |

---

## Registrierte mDNS-Dienste

```mermaid
graph LR
    subgraph always [Immer registriert]
        S1["_esp3d._tcp<br/>Port: ESP3D_MDNS_ESP3D_TCP_PORT, Standard 8080<br/>TXT: Firmware, Version"]
        S2["_device-info._tcp<br/>Port: ESP3D_MDNS_ESP3D_TCP_PORT<br/>TXT: 10 bis 21 Datensätze"]
    end
    subgraph conditional [Bedingt - Feature + NVS zur Laufzeit]
        S3["_http._tcp oder _https._tcp<br/>Port: http_port aus NVS<br/>Bedingung: ESP3D_HTTP_FEATURE + http_on"]
        S4["_ws._tcp<br/>Port: http_port<br/>TXT: uri, Subprotokoll<br/>Bedingung: ESP3D_WS_SERVER_SERVICE_FEATURE + ws_on"]
        S5["_webdav._tcp<br/>Port: http_port<br/>TXT: Pfad<br/>Bedingung: ESP3D_WEBDAV_SERVICES_FEATURE + webdav_on"]
        S6["_telnet._tcp<br/>Port: socket_port aus NVS<br/>Bedingung: ESP3D_SOCKET_SERVER_FEATURE + socket_on"]
    end
```

### Aufrufreihenfolge der Registrierung

```mermaid
flowchart TD
    A[registerAnnouncedServices] --> B["mdns_service_add _esp3d._tcp<br/>TXT: Firmware + Version + benutzerdefiniert"]
    B --> C[registerDeviceInfoService]
    C --> D["mdns_service_add _device-info._tcp<br/>TXT: feste + bedingte Datensätze"]
    D --> E{ESP3D_HTTP_FEATURE AND http_on?}
    E -->|Ja| F["mdns_service_add _http._tcp oder _https._tcp"]
    F --> G{ESP3D_WS_SERVER_SERVICE_FEATURE AND ws_on?}
    G -->|Ja| H["mdns_service_add _ws._tcp"]
    G -->|Nein| I{ESP3D_WEBDAV_SERVICES_FEATURE AND webdav_on?}
    H --> I
    I -->|Ja| J["mdns_service_add _webdav._tcp"]
    I -->|Nein| K{ESP3D_SOCKET_SERVER_FEATURE AND socket_on?}
    J --> K
    E -->|Nein| K
    K -->|Ja| L["mdns_service_add _telnet._tcp"]
    K -->|Nein| M[return true]
    L --> M
```

---

## TXT-Datensätze `_device-info._tcp`

### Feste Datensätze (immer vorhanden)

| Schlüssel | Wert | Quelle |
|---|---|---|
| `name` | Hostname des Geräts | `esp3dWifiClient.getHostName()` |
| `board` | Chiparchitektur | `CONFIG_IDF_TARGET` (z. B. `"esp32"`, `"esp32s3"`) |
| `fw` | Firmware-Basis | `ESP3D_CODE_BASE` (`"ESP3D-X"`) |
| `ver` | Firmware-Version | `ESP3D_X_VERSION` (z. B. `"2.0.0.a14"`) |
| `target` | CNC-Firmware-Ziel | `ESP3D_TARGET_NAME` (z. B. `"FluidNC"`, `"grblHAL"`) |
| `sdk` | ESP-IDF-Version | `IDF_VER` (z. B. `"v5.4.3"`) |
| `flash` | Größe des Flash-Chips | `esp_flash_get_size()` (z. B. `"16.00 MB"`) |
| `auth` | Status der Authentifizierung | `"enabled"` / `"disabled"` — zur Compile-Zeit `ESP3D_AUTHENTICATION_FEATURE` |
| `log` | Log-Backend/-Ebene | zur Compile-Zeit `ESP3D_LOG_BACKEND` + `ESP3D_LOG` (z. B. `"serial/debug"`, `"none"`) |
| `fs` | Name des Flash-Dateisystems + Gesamtgröße | `flashFs.getFileSystemName()` + `getSpaceInfo()` (z. B. `"LittleFS/1.44 MB"`) |

#### Format des `log`-Werts

Format: `"<backend>/<level>"` oder `"none"`, wenn das Logging vollständig deaktiviert ist (`ESP3D_LOG == 0`).

| Backend-Token | Compile-Bedingung |
|---|---|
| `serial` | `ESP3D_LOG_BACKEND_SERIAL` (Standard) |
| `sd` | `ESP3D_LOG_BACKEND_SD` |
| `uart2` | `ESP3D_LOG_BACKEND_UART2` |
| `telnet` | `ESP3D_LOG_BACKEND_TELNET` |
| `websocket` | `ESP3D_LOG_BACKEND_WEBSOCKET` |

| Level-Token | Compile-Bedingung |
|---|---|
| `all` | `ESP3D_LOG >= ESP3D_LOG_LEVEL_ALL` (4) |
| `debug` | `ESP3D_LOG >= ESP3D_LOG_LEVEL_DEBUG` (3) |
| `warning` | `ESP3D_LOG >= ESP3D_LOG_LEVEL_WARNING` (2) |
| `error` | `ESP3D_LOG >= ESP3D_LOG_LEVEL_ERROR` (1) |

Eine vollständige Logging-Referenz finden Sie in [esp3d_log.md](esp3d_log.md).

### Bedingte Datensätze

Ein Datensatz fehlt, wenn die Funktion nicht einkompiliert ist oder wenn die NVS-Einstellung meldet, dass sie inaktiv ist.

| Schlüssel | Beispielwert | Bedingung | Quelle |
|---|---|---|---|
| `psram` | `"8.00 MB"` | `CONFIG_SPIRAM` | `esp_psram_get_size()` |
| `notification` | `"telegram"` / `"email"` / `"pushover"` / `"ifttt"` / `"whatsapp"` / `"homeassistant"` | `ESP3D_NOTIFICATIONS_FEATURE` **und** Typ ≠ none (NVS) | Einstellung `esp3d_notification_type` |
| `camera` | `"ESP32 Cam"` | `ESP3D_CAMERA_FEATURE` | `esp3d_camera.GetModelString()` |
| `bt` | `"pendant/AA:BB:CC:DD:EE:FF"` | `ESP3D_BT_SERIAL_FEATURE` oder `ESP3D_BT_BLE_FEATURE` | Hostname + `esp3dNetwork.getBTMac()` |
| `sensor` | `"DHT22"` / `"BMP280"` / `"BME280"` / `"ANALOG"` | `ESP3D_SENSOR_FEATURE` | `ESP3DSensor::getModelString()` |
| `sd-update` | `"ON"` / `"OFF"` | `ESP3D_UPDATE_FEATURE` + `ESP3D_SD_CARD_FEATURE` (NVS) | `esp3d_check_update_on_sd` |
| `web-update` | `"enabled"` | `ESP3D_UPDATE_FEATURE` + `ESP3D_HTTP_FEATURE` (zur Compile-Zeit) | — |
| `time` | `"ntp"` / `"manual"` | `ESP3D_TIMESTAMP_FEATURE` (NVS) | `esp3d_use_internet_time` |
| `sd` | `"SPI"` / `"SDIO"` | `ESP3D_SD_CARD_FEATURE` (zur Compile-Zeit über die Board-Konfiguration) | `esp3dSdConfig.interface_type` |
| `usb` | `"enabled"` | `ESP3D_USB_SERIAL_FEATURE` (zur Compile-Zeit) | — |
| `usb-cdc` (a14) | `"enabled"` | `ESP3D_USB_CDC_DEVICE_FEATURE` (zur Compile-Zeit) | — |

> `usb-cdc` verwendet denselben Slot wie `usb`: `USB_CDC_DEVICE_SERVICE` und `USB_SERIAL_SERVICE` schließen sich gegenseitig aus (`cmake/sanity_check.cmake`), daher gelten weiterhin die 21 eingebauten Slots.
| `ssdp` | `"enabled"` | `ESP3D_SSDP_FEATURE` (zur Compile-Zeit) | — |

> **`notification`**: fehlt, wenn der Typ `none` ist. Ein fehlender Datensatz bedeutet, dass kein aktiver Benachrichtigungskanal vorhanden ist — nicht, dass die Funktion fehlt.

> **`bt`**: Bluetooth und WiFi schließen sich auf Boards ohne PSRAM gegenseitig aus. Wenn BT aktiv ist, ist WiFi deaktiviert und mDNS läuft nicht; dieser Datensatz ist für zukünftige Boards vorgesehen, die zwei Funkschnittstellen unterstützen. Eine Beschreibung des Ressourcenmodells der Funktionen finden Sie in [Network_&_Web_Services.md](Network_and_Web_Services.md).

---

## Ablauf des TXT-Datensatz-Aufbaus

```mermaid
flowchart TD
    A[registerDeviceInfoService aufgerufen] --> B[Wertepuffer auf dem Stack reservieren<br/>flash_val fs_val log_val ...]
    B --> C[Flash-Größe über esp_flash_get_size berechnen]
    C --> D[fs_val aus flashFs berechnen]
    D --> E[log_val aus Konstanten zur Kompilierzeit berechnen]
    E --> F[txt-Array deklarieren - mdns_txt_item_t txt 21 + CUSTOM_MAX]
    F --> G[Feste Datensätze füllen<br/>name board fw ver target sdk flash auth log fs]
    G --> H{Feature-Guards}
    H -->|CONFIG_SPIRAM| I[psram anhängen]
    H -->|ESP3D_NOTIFICATIONS_FEATURE| J[NVS lesen - Benachrichtigung anhängen]
    H -->|ESP3D_CAMERA_FEATURE| K[camera anhängen]
    H -->|ESP3D_BT_FEATURE| L[bt anhängen]
    H -->|ESP3D_SENSOR_FEATURE| M[sensor anhängen]
    H -->|UPDATE_FEATURE + SD| N[NVS lesen - sd-update anhängen]
    H -->|UPDATE_FEATURE + HTTP| O[web-update anhängen]
    H -->|ESP3D_TIMESTAMP_FEATURE| P[NVS lesen - Zeit anhängen]
    H -->|ESP3D_SD_CARD_FEATURE| Q[SD anhängen]
    H -->|ESP3D_USB_SERIAL_FEATURE| R[USB anhängen]
    H -->|ESP3D_SSDP_FEATURE| S[SSDP anhängen]
    I & J & K & L & M & N & O & P & Q & R & S --> T{ESP3D_MDNS_CUSTOM_DEVICE_INFO_TXT definiert?}
    T -->|Ja| U[Eigene Datensätze zusammenführen<br/>bestehende Schlüssel überschreiben oder neue anhängen]
    T -->|Nein| V[mdns_service_add _device-info._tcp mit n Datensätzen]
    U --> V
```

## Anpassung

Benutzerdefinierte TXT-Records auf Board- und Projektebene werden zur Compile-Zeit über `customizations/mdns/customizations.h` eingebunden. Dieselbe Header-Datei liegt im `customizations/`-Verzeichnis jedes Boards, sodass boardspezifische Überschreibungen Vorrang vor den Projektstandardwerten haben.

### Makros

| Makro | Gilt für | Wirkung |
|---|---|---|
| `ESP3D_MDNS_CUSTOM_ESP3D_TXT` | `_esp3d._tcp` | Liste von `{ "key", "value" }`-Einträgen. Schlüssel, die bereits in der integrierten Liste stehen, ersetzen ihren Wert; neue Schlüssel werden angehängt. |
| `ESP3D_MDNS_CUSTOM_ESP3D_TXT_MAX` | `_esp3d._tcp` | Stack-Allokierungsgröße für benutzerdefinierte Einträge. Muss der Anzahl der Einträge in `ESP3D_MDNS_CUSTOM_ESP3D_TXT` entsprechen. Standard: `0`. |
| `ESP3D_MDNS_CUSTOM_DEVICE_INFO_TXT` | `_device-info._tcp` | Gleiches Zusammenführungsverhalten — überschreiben oder anhängen. Integrierte Schlüssel, die überschrieben werden können: `name`, `board`, `fw`, `ver`, `target`, `sdk`, `flash`, `auth`, `log`, `fs`, `psram`, `notification`, `camera`, `bt`, `sensor`, `sd-update`, `web-update`, `time`, `sd`, `usb`, `ssdp`. |
| `ESP3D_MDNS_CUSTOM_DEVICE_INFO_TXT_MAX` | `_device-info._tcp` | Obergrenze der Stack-Allokierung. Jeder Eintrag kostet auf dem ESP32 8 Bytes (zwei Pointer). Standard: `0`. |
| `ESP3D_MDNS_ESP3D_TCP_PORT` | Beide Dienste | Discovery-Port für `_esp3d._tcp` und `_device-info._tcp`. Standard: `8080`. Bei Bedarf zur Compile-Zeit überschreiben; nicht an den HTTP-Listen-Port gebunden. |

### Beispiel: Hinzufügen eines `vendor`-Records

```c
// customizations/mdns/customizations.h
#define ESP3D_MDNS_CUSTOM_DEVICE_INFO_TXT_MAX 2
#define ESP3D_MDNS_CUSTOM_DEVICE_INFO_TXT \
    { "vendor", "MyCompany" },            \
    { "model",  "My Custom Board" },
```

> Alle Zeichenkettenwerte **müssen Zeichenkettenliterale zur Kompilierzeit sein**. Während der TXT-Registrierung wird kein Heap-Speicher alloziert; alle Puffer liegen lokal auf dem Stack innerhalb von `registerDeviceInfoService()` und werden von `mdns_service_add()` verbraucht, bevor die Funktion zurückkehrt.

---

## Scan-API: Erkennen anderer ESP3D-Geräte

`ESP3DmDNS` dient zugleich als Client-Scanner. Jeder Code kann das lokale Netzwerk nach anderen ESP3D-Geräten abfragen und die Ergebnisse durchlaufen.

```mermaid
sequenceDiagram
    participant Caller
    participant MDNS as ESP3DmDNS
    participant IDF as ESP-IDF mdns

    Caller->>MDNS: servicesScan("_esp3d", "_tcp")
    MDNS->>MDNS: freeServiceScan() - vorherige Ergebnisse freigeben
    MDNS->>IDF: mdns_query_ptr(service, proto, 3000 ms, MAX_RESULTS)
    IDF-->>MDNS: mdns_result_t* Liste oder NULL
    MDNS->>MDNS: Ergebnisse zählen - _currentresult zurücksetzen
    MDNS-->>Caller: count

    loop while count > 0
        Caller->>MDNS: getRecord(-1) - Iterator-Modus
        MDNS-->>Caller: mdns_result_t* - verschiebt den internen Zeiger
    end

    Caller->>MDNS: freeServiceScan()
    MDNS->>IDF: mdns_query_results_free()
```

`getRecord(pos)` unterstützt auch den direkten indexierten Zugriff: Übergeben Sie ein nicht-negatives `pos`, um die verkettete Liste per Index zu durchlaufen.

Der Scan blockiert bis zu 3 000 ms, während er auf PTR-Antworten wartet. Aufrufer dürfen dies nicht aus der LVGL-Aufgabe heraus ausführen — stattdessen sollte eine Hintergrund-FreeRTOS-Aufgabe verwendet werden.

---

## Integration in ESP-Befehle

Mehrere ESP-Befehle rufen `refreshAnnouncements()` unmittelbar nach dem Speichern einer Änderung einer Netzwerkeinstellung auf, damit die mDNS-Ankündigung ohne einen vollständigen Neustart konsistent bleibt.

| Befehl | Auslöser |
|---|---|
| `[ESP120]` | Änderung des WiFi-Modus |
| `[ESP121]` | HTTP-Port oder HTTP ein/aus |
| `[ESP130]` | Änderung der WiFi-SSID / der Zugangsdaten |
| `[ESP131]` | Änderung des WiFi-Passworts |
| `[ESP160]` | Änderung des Benachrichtigungstyps |
| `[ESP190]` | Werkseinstellungen zurücksetzen / Änderung des Hostnamens |
| `[ESP401]` | Allgemeines Schreiben einer Einstellung (Hostname, WS, HTTP usw.) |

`refreshAnnouncements()` ist an jeder Aufrufstelle durch `if (esp3dmDNS.started())` geschützt — es ist eine No-op, wenn mDNS nicht läuft (z. B. während des ersten Bootens, bevor der verzögerte Start ausgelöst wird).

---

## Speicherdesign

Alle TXT-Wertpuffer werden innerhalb von `registerDeviceInfoService()` **auf dem Stack alloziert**:

| Puffer | Größe | Zweck |
|---|---|---|
| `flash_val[16]` | 16 B | Zeichenkette der Flash-Chip-Größe |
| `fs_val[32]` | 32 B | Zeichenkette aus FS-Name + Größe |
| `log_val[20]` | 20 B | Zeichenkette des Log-Backends/Log-Level |
| `psram_val[16]` | 16 B | PSRAM-Größe (bedingt) |
| `bt_val[52]` | 52 B | BT-Hostname + MAC (bedingt) |
| `txt[21 + CUSTOM_MAX]` | variabel | `mdns_txt_item_t`-Zeigerpaare |

Alle Puffer werden von `mdns_service_add()` innerhalb desselben Stack-Frames verbraucht. Der ESP-IDF-mDNS-Stack kopiert die Zeichenketten intern, bevor der Aufruf zurückkehrt, daher ist keine Heap-Allokierung erforderlich und es besteht kein Risiko durch hängende Zeiger.

Die maximale Anzahl eingebauter TXT-Slots beträgt **21**. Dieser Wert muss in der Array-Deklaration erhöht werden, wenn neue eingebaute Datensätze hinzugefügt werden.

---

## Beziehung zu SSDP

mDNS und SSDP dienen für unterschiedliche Protokolle demselben Zweck der Geräteerkennung (mDNS/DNS-SD für Bonjour/Avahi-Clients; SSDP/UPnP für Windows und andere UPnP-Clients). Sie werden immer nacheinander gestartet — zuerst mDNS, dann SSDP — um eine gleichzeitige Heap-Last durch zwei große Netzwerkinitialisierungen zu vermeiden. Siehe [Network_&_Web_Services.md](Network_and_Web_Services.md) für die Übersicht des Netzwerkdienste-Moduls.

```mermaid
timeline
    title Service startup sequence (approximate)
    section Network ready
        WiFi STA connected : netif up
    section ESP3DNetworkServices begin()
        Authentication : started
        HTTP server : started
        Notifications : started
    section Deferred via handle() loop
        mDNS : ANNOUNCE_DEFER_MS after begin()
        SSDP : SSDP_AFTER_MDNS_MS after mDNS
        Socket client : SOCKET_CLIENT_DEFER_MS after begin()
```

---

## Dateien

| Datei | Rolle |
|---|---|
| `main/modules/mdns/esp3d_mdns.h` | Deklaration der Klasse `ESP3DmDNS`; Standardwert von `ESP3D_MDNS_ESP3D_TCP_PORT` |
| `main/modules/mdns/esp3d_mdns.cpp` | `begin()`, `end()`, `refreshAnnouncements()`, `registerAnnouncedServices()`, `registerDeviceInfoService()`, Scan-API |
| `customizations/mdns/customizations.h` | Makros für benutzerdefinierte TXT-Records auf Projektebene (Standard: alle deaktiviert) |
| `boards/<board>/customizations/mdns/customizations.h` | Boardspezifische Überschreibungen — haben Vorrang gegenüber der Projektebene |
| `main/modules/network/esp3d_network_services.cpp` | Orchestrierung des verzögerten Starts; ruft `esp3dmDNS.begin()` / `end()` auf |
| `main/core/commands/esp120.cpp` … `esp401.cpp` | Aufrufstellen von `refreshAnnouncements()` nach Einstellungsänderungen |


## Design-Dokumente (Repository)

- [mdns](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/mdns.md)
