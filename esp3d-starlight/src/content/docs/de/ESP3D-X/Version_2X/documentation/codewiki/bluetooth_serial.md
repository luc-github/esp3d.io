---
title: "Bluetooth Serial (BT SPP) Transportmodul"
---

# Bluetooth Serial (BT SPP) Transportmodul

Das Modul `bluetooth_serial` implementiert einen **Bluetooth Classic Serial Port Profile (SPP)**-Transport für die ESP3D-Firmware des CNC-Handbediengeräts. Es stellt eine drahtlose serielle Verbindung zu einem CNC-Maschinencontroller (FluidNC, grbl, grblHAL) ohne Kabel her und verwendet dieselbe Nachrichten-Pipeline wie die Transports [Serial](serial_client.md) und [Socket Client](socket_client.md).

> **Build-Gate:** Das gesamte Modul wird nur kompiliert, wenn `ESP3D_BT_SERIAL_FEATURE` definiert ist. Bluetooth und WiFi schließen sich auf dem ESP32 gegenseitig aus (kein PSRAM); siehe [Build-Beschränkungen](#build-beschränkungen).

---

## Inhaltsverzeichnis

1. [Architekturübersicht](#architekturübersicht)
2. [Struktur der Komponenten](#komponentenstruktur)
3. [Zustandsmaschine der Verbindung](#zustandsmaschine-der-verbindung)
4. [Datenfluss](#datenfluss)
5. [Initialisierungsablauf](#initialisierungsablauf)
6. [Logik für den Wiederaufbau der Verbindung](#logik-zum-wiederverbinden)
7. [Geräteerkennung (Scan)](#geräteerkennung-scan)
8. [Authentifizierung und PIN-Handhabung](#authentifizierung-und-pin-verwaltung)
9. [Konfiguration](#konfiguration)
10. [NVS-Einstellungen](#nvs-einstellungen)
11. [Werte des Verbindungsstatus](#werte-des-verbindungsstatus)
12. [API-Referenz](#api-referenz)
13. [Modell der Threadsicherheit](#modell-der-threadsicherheit)
14. [Speicherbeschränkungen](#speicherbeschränkungen)
15. [Build-Beschränkungen](#build-beschränkungen)
16. [Verwandte Module](#verwandte-module)

---

## Architekturübersicht

Das Modul befindet sich in der Schicht **Kommunikationstransporte** neben den seriellen, BLE-, USB-seriellen, Socket- und WebSocket-Clients. Alle Transports teilen dieselbe Basisklasse `ESP3DClient` und speisen dieselbe GCode-Pipeline.

```mermaid
graph TD
    subgraph "Kernplattform"
        CMD["esp3dCommands\n(Befehls-Dispatcher)"]
        VAL["esp3dXValues\n(beobachtbare Werte)"]
        SET["esp3dXSettings\n(NVS-Einstellungen)"]
        GCH["esp3dGcodeHandler\n(CNC-Protokoll)"]
    end

    subgraph "Kommunikationstransporte"
        SER["Serial Client\n(UART)"]
        BTS["ESP3DBTSerialClient\n(BT SPP) ← aktuelles Modul"]
        BLE["BT BLE Client\n(GATT)"]
        SOC["Socket Client\n(WiFi TCP)"]
    end

    subgraph "Bluetooth-Stack (ESP-IDF)"
        GAP["GAP-Schicht\nesp_bt_gap_*"]
        SPP["SPP-Schicht\nesp_spp_*"]
        BTC["BT-Controller\nesp_bt_controller_*"]
        BDR["Bluedroid-Stack\nesp_bluedroid_*"]
    end

    subgraph "UI-Schicht"
        SCN["scan_bt_screen\n(Geräteauswahl)"]
        SET_SCN["settings_list_screen\n(Adresse / PIN-Konfiguration)"]
        CON_SCN["connection_status_screen\n(Live-Status)"]
    end

    BTS -->|"process() / handle()"| CMD
    BTS -->|"set_value(connection_status)"| VAL
    BTS -->|"readString / writeString"| SET
    BTS -->|"getInitCommand()"| GCH

    BTS -->|"esp_bt_gap_register_callback"| GAP
    BTS -->|"esp_spp_enhanced_init\nesp_spp_connect\nesp_spp_write"| SPP
    GAP -->|"GAP-Callbacks"| BTS
    SPP -->|"SPP-Callbacks"| BTS

    SPP --> BTC
    GAP --> BDR
    BTC --> BDR

    SCN -->|"btSerialClient.scan()"| BTS
    SET_SCN -->|"setCurrentAddress/Name"| BTS
    CON_SCN -->|"registriert connection_status"| VAL

    style BTS fill:#4a90d9,color:#fff,stroke:#2c6fad
```

---

## Komponentenstruktur

```mermaid
classDiagram
    class ESP3DClient {
        <<abstrakte Basisklasse>>
        +begin() bool
        +handle()
        +end()
        +flush()
        +process(msg) void
        +addRxData(msg) bool
        +addTxData(msg) bool
        +popRx() ESP3DMessage*
        +popTx() ESP3DMessage*
        +enqueueTxByPriority(msg) bool
        +clearRxQueue() bool
        +clearTxQueue() bool
        +getRxMsgsCount() size_t
        +getTxMsgsCount() size_t
        -_rx_queue deque
        -_tx_queue deque
        -_rx_mutex pthread_mutex_t*
        -_tx_mutex pthread_mutex_t*
    }

    class ESP3DBTSerialClient {
        +begin() bool
        +handle()
        +end()
        +process(msg) void
        +flush()
        +connect() bool
        +disconnect() bool
        +scan(devices) bool
        +isConnected() bool
        +canSendData() bool
        +clearBondedDevices() bool
        +clearTargetDevice() bool
        +setCurrentName(name) bool
        +setCurrentAddress(addr) bool
        +getCurrentName() const char*
        +getCurrentAddress() const char*
        +sppWriteSafe(data, size) esp_err_t
        +resetInitCommand()
        +isReconnectActive() bool
        -_connection_state ConnectionState
        -_spp_handle int
        -_rxBuffer uint8_t*
        -_rxBufferPos size_t
        -_autoconnect bool
        -_reconnect_attempts uint8_t
        -_reconnect_delay_ms uint32_t
        -_init_command_sent bool
        -_auth_failed_ volatile bool
        -_connection_closing volatile bool
        -_connection_mutex pthread_mutex_t
        -_rxbuf_mutex pthread_mutex_t
        -_tx_mutex pthread_mutex_t
        -_rx_mutex pthread_mutex_t
        -sendInitCommand()
        -setConnectionState(state)
        -sppCallback(event, param)
        -esp_bt_gap_cb(event, param)
    }

    class ConnectionState {
        <<Enumeration>>
        DISCONNECTED
        CONNECTING
        STABILIZING
        CONNECTED
    }

    class BTDevice {
        +addr esp_bd_addr_t
        +name std::string
        +rssi int8_t
    }

    class esp3d_bt_serial_config_t {
        +spp_channel uint32_t
        +device_name char[32]
        +discoverable bool
        +connectable bool
        +scan_duration uint16_t
        +rx_buffer_size size_t
        +tx_buffer_size size_t
    }

    ESP3DBTSerialClient --|> ESP3DClient : erbt von
    ESP3DBTSerialClient --> ConnectionState : verwendet
    ESP3DBTSerialClient --> BTDevice : findet / speichert
    ESP3DBTSerialClient --> esp3d_bt_serial_config_t : wird konfiguriert von
```

### Wichtige Dateien

| Datei | Zweck |
|---|---|
| `esp3d_bt_serial_client.h` | Deklaration der Klasse `ESP3DBTSerialClient` |
| `esp3d_bt_serial_client.cpp` | Vollständige Implementierung – Lebenszyklus, GAP/SPP-Callbacks, Warteschlangenverwaltung |
| `esp3d_bt_serial_config.h` | Struktur `esp3d_bt_serial_config_t` + extern `esp3dBTSerialConfig` |
| `esp3d_bt_device.h` | Struktur `BTDevice` (Scan-Ergebnis: Adresse, Name, RSSI) |

---

## Zustandsmaschine der Verbindung

Der Client verfolgt die Verbindung in vier Zuständen. Die Übergänge werden durch SPP- und GAP-Callbacks ausgelöst, die im Bluedroid-BTC-Task eintreffen.

```mermaid
stateDiagram-v2
    [*] --> DISCONNECTED : begin() / end()

    DISCONNECTED --> CONNECTING : connect() aufgerufen\nAdresse in NVS gültig

    CONNECTING --> STABILIZING : ESP_SPP_OPEN_EVT erfolgreich\nhandle = gültig
    CONNECTING --> DISCONNECTED : ESP_SPP_OPEN_EVT fehlgeschlagen\noder ESP_SPP_CLOSE_EVT während CONNECTING\n(veralteter Bond gelöscht)

    STABILIZING --> CONNECTED : CONNECTION_STABILIZATION_DELAY_MS abgelaufen (500 ms)\ncanSendData() löst sendInitCommand() aus
    STABILIZING --> DISCONNECTED : ESP_SPP_CLOSE_EVT

    CONNECTED --> DISCONNECTED : ESP_SPP_CLOSE_EVT\noder ESP_SPP_WRITE_EVT fehlgeschlagen (keine Verbindung)\noder Authentifizierung fehlgeschlagen (ESP_BT_GAP_AUTH_CMPL_EVT)

    DISCONNECTED --> CONNECTING : Automatischer Reconnect\n(bis zu 5 Versuche, exponentielles Back-off)
```

**Wirkungen der Zustände:**

| Übergang | Nebeneffekt |
|---|---|
| `→ DISCONNECTED` | TX-Warteschlange sofort geleert; `_spp_handle = -1` |
| `→ CONNECTING` | Zeitstempel auf null gesetzt; `connection_status = "T"` |
| `→ STABILIZING` | Verbindungszeitstempel gespeichert; `connection_status = "C"` |
| `→ CONNECTED` | `sendInitCommand()` aufgerufen (Initialisierungsstring des GCode-Handlers) |
| Authentifizierungsfehler `→ DISCONNECTED` | `autoconnect = false`; `connection_status = "A"` |

---

## Datenfluss

### Empfangspfad (CNC → CNC-Handbediengerät)

```mermaid
sequenceDiagram
    participant CNC as CNC-Maschine
    participant SPP as ESP-IDF SPP-Stack<br/>(BTC-Task)
    participant CB as sppCallback()<br/>ESP_SPP_DATA_IND_EVT
    participant BUF as _rxBuffer<br/>(Akkumulation)
    participant RXQ as RX-Warteschlange<br/>(ESP3DClient)
    participant HDL as handle()<br/>(Task der Hauptschleife)
    participant CMD as esp3dCommands

    CNC->>SPP: Bluetooth-Frame
    SPP->>CB: DATA_IND_EVT-Callback
    CB->>BUF: _rxbuf_mutex sperren<br/>Byte-für-Byte anhängen
    alt Endzeichen erkannt (\n oder \r)
        BUF->>RXQ: pushMsgToRxQueue()
        Note over BUF: _rxBufferPos zurückgesetzt
    else Puffer voll (Überlauf)
        BUF->>RXQ: Teilpuffer leeren und an pushMsgToRxQueue() übergeben
    end
    CB-->>SPP: _rxbuf_mutex entsperren

    loop Abfrage von handle()
        HDL->>HDL: RX_FLUSH_TIMEOUT_MS-Prüfung (1500 ms)<br/>veraltete Teilzeile leeren
        HDL->>RXQ: getRxMsgsCount() > 0?
        RXQ-->>HDL: msg
        HDL->>CMD: esp3dCommands.process(msg)
    end
```

> **Verwerfungsstrategie der RX-Warteschlange:** Wenn die Warteschlange voll ist, werden die ältesten Nachrichten verworfen, um Platz zu schaffen—sie werden niemals aus dem BTC-Callback heraus verarbeitet, was wiederauftretende BT-API-Aufrufe und Stack-Blockaden durch `[ESP]`-Befehle mit hoher Last vermeidet.

### Übertragungspfad (CNC-Handbediengerät → CNC)

```mermaid
sequenceDiagram
    participant CMD as esp3dCommands<br/>/ GCode-Host
    participant PROC as process()
    participant TXQ as TX-Warteschlange<br/>(ESP3DClient)
    participant HDL as handle()<br/>(Aufgabe der Hauptschleife)
    participant SPP as sppWriteSafe()<br/>esp_spp_write()
    participant CNC as CNC-Maschine

    CMD->>PROC: ESP3DMessage (normal oder hohe Priorität)
    PROC->>PROC: canSendData()?
    alt nicht bereit
        PROC->>PROC: deleteMsg() - verwerfen
    else bereit
        PROC->>TXQ: enqueueTxByPriority()<br/>hohe Priorität → vorne, normal → hinten
    end

    loop handle() Hauptschleife
        HDL->>HDL: canSendData()?
        HDL->>TXQ: popTx()
        TXQ-->>HDL: msg
        HDL->>SPP: sppWriteSafe(data, size)
        Note over SPP: hält _connection_mutex<br/>überprüft den Zustand atomar
        SPP->>CNC: Bluetooth-SPP-Frame
    end
```

---

### Änderungen am Transport (gemeinsam mit den anderen Clients)

- **Eigene Antworten werden sofort gesendet.** Ein Befehl, der über diesen Link empfangen wird (`[ESP400]`, `[ESP0]`, `[ESP740]`…), läuft in dem Task ab, der auch die TX-Warteschlange dieses Clients abarbeitet, sodass seine lange Antwort, Zeile für Zeile in die Warteschlange gereiht, das TX-Größenlimit überschritt und abgeschnitten wurde. Empfangene Nachrichten laufen jetzt durch `processRxMsg()` (statt `esp3dCommands.process()`), und `process()` ruft zuerst `sendOwnAnswer()` auf: eine Antwort, die in diesem Kontext erzeugt wird, wird sofort geschrieben (nach den Nachrichten in der Warteschlange, Reihenfolge beibehalten). Logs und Nachrichten aus anderen Tasks behalten den Weg über die Warteschlange. Das Schreiben über den Transport ist in `writeTxMsg()` ausgegliedert und wird vom TX-Drain in `handle()` und von diesem direkten Pfad gemeinsam genutzt.
- **Zulassung bei wenig Speicher.** Jede empfangene Zeile durchläuft zuerst `rxAdmit()`; eine abgelehnte Zeile wird absichtlich verworfen (als verarbeitet gemeldet, kein Fehlerlog). Allokationsfehler im RX-Pfad rufen `esp3d_rx_line_lost()` auf.
- **Verlorene TX-Zeilen.** Ein Schreibfehler (oder eine volle TX-Warteschlange) ruft `esp3d_tx_line_lost()` auf: Auf dem CNC-Link kommt das `ok` dieser Zeile nie an (S21), daher setzt der Gcode-Host seinen Fluss zurück und stoppt die Streams.

Siehe [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md), "Lost Lines, Input Overflow and Resets", und [esp3d_core.md](esp3d_core.md) (Zulassungsschutz bei wenig Speicher).

---

## Initialisierungsablauf

```mermaid
sequenceDiagram
    participant APP as ESP3DX::begin()
    participant CLI as btSerialClient.begin()
    participant ESP as ESP-IDF-BT-APIs
    participant GAP as GAP-Callback
    participant SPP as SPP-Callback
    participant GCH as esp3dGcodeHandler

    APP->>CLI: begin()
    CLI->>CLI: configure(esp3dBTSerialConfig)
    CLI->>CLI: malloc(_rxBuffer)
    CLI->>CLI: pthread_mutex_init x4
    CLI->>ESP: esp_bt_controller_mem_release(BLE)<br/>BLE-Arbeitsspeicher freigeben - nicht erforderlich
    CLI->>ESP: esp_bt_controller_init(CLASSIC_BT)
    CLI->>ESP: esp_bt_controller_enable(CLASSIC_BT)
    CLI->>ESP: esp_bluedroid_init_with_cfg(ssp_en=false)
    CLI->>ESP: esp_bluedroid_enable()
    CLI->>ESP: esp_bt_gap_register_callback()
    CLI->>ESP: esp_bt_gap_set_device_name(hostname)
    CLI->>ESP: esp_spp_register_callback()
    CLI->>ESP: esp_spp_enhanced_init(MODE_CB)
    CLI->>CLI: connect() ruft esp_spp_connect() auf
    Note over CLI: connection_status = 'T'

    ESP-->>SPP: ESP_SPP_OPEN_EVT erfolgreich
    SPP->>CLI: setConnectionState(STABILIZING)
    Note over CLI: connection_status = 'C'

    Note over CLI: 500 ms im Zustand STABILIZING warten
    CLI->>CLI: canSendData() löst CONNECTED aus
    CLI->>GCH: getInitCommand()
    CLI->>ESP: esp_spp_write(initCmd)
    Note over CLI: _init_command_sent = true
    GCH->>GCH: resetStartupCommandsSent()
```

---

## Logik zum Wiederverbinden

Das Modul implementiert eine **Wiederverbindungsstrategie mit exponentiellem Back-off**, die vollständig durch `handle()`-Polling gesteuert wird — ohne Hintergrundtask zum Wiederverbinden.

```mermaid
flowchart TD
    A([Handler aufgerufen]) --> B{_started?}
    B -- Nein --> Z([return])
    B -- Ja --> C{canSendData?}
    C -- Ja --> D[RX- und TX-Warteschlangen verarbeiten]
    D --> E{_autoconnect?}
    C -- Nein --> E

    E -- Nein --> Z
    E -- Ja --> F{state == DISCONNECTED?}
    F -- Nein --> Z
    F -- Ja --> G{_reconnect_active?}

    G -- Nein --> H[Init: Versuche=0<br/>Verzögerung=5000 ms<br/>Zeitstempel aufzeichnen]
    H --> I{Versuche kleiner als 5<br/>UND Verzögerung abgelaufen?}
    G -- Ja --> I

    I -- Nein --> Z
    I -- Ja --> J["connect()<br/>Versuche++<br/>Verzögerung × 2"]
    J --> K{Versuche >= 5?}
    K -- Nein --> Z
    K -- Ja --> L[Zähler zurücksetzen<br/>autoconnect = false<br/>connection_status = '?']
    L --> Z
```

**Back-off-Zeitplan:**

| Versuch | Wartezeit vor dem Versuch |
|---|---|
| 1 | 5 s |
| 2 | 10 s |
| 3 | 20 s |
| 4 | 40 s |
| 5 | 80 s |
| — | Automatisches Wiederverbinden deaktiviert, `connection_status = "?"` |

> `_autoconnect` wird nach einem **Authentifizierungsfehler** (`ESP_BT_GAP_AUTH_CMPL_EVT` ohne Erfolg) dauerhaft deaktiviert. Der Benutzer muss die PIN neu konfigurieren und die Verbindung manuell neu aufbauen.

---

## Geräteerkennung (Scan)

Die Methode `scan()` wird von der Benutzeroberflächen-Ansicht [`scan_bt_screen`](UI_Framework_and_Screens.md) aufgerufen. Sie ist **blockierend** für die Dauer der Inquiry (Scan-Dauer + 10 s Sicherheitsmarge).

```mermaid
sequenceDiagram
    participant UI as scan_bt_screen<br/>bt_scan_task
    participant CLI as btSerialClient.scan()
    participant GAP as esp_bt_gap_*
    participant CB as esp_bt_gap_callback

    UI->>CLI: scan(devices)
    CLI->>CLI: discovered_devices leeren
    CLI->>GAP: esp_bt_gap_register_callback()
    CLI->>GAP: esp_bt_gap_start_discovery(GENERAL_INQUIRY, duration)

    loop Bis scan_completed oder Timeout
        CLI->>CLI: 100 ms warten
        GAP-->>CB: DISC_RES_EVT (Gerät gefunden)
        CB->>CB: EIR nach Name und RSSI auswerten
        CB->>CB: discovered_devices[] aktualisieren oder anhängen
        alt Name nicht in EIR
            CB->>GAP: esp_bt_gap_read_remote_name()
            GAP-->>CB: READ_REMOTE_NAME_EVT
            CB->>CB: Namen in discovered_devices[] aktualisieren
        end
        GAP-->>CB: DISC_STATE_CHANGED_EVT STOPPED
        CB->>CLI: _scan_completed = true
    end

    CLI-->>UI: Geräte mit Move-Semantik
```

**Deduplizierung der Scan-Ergebnisse:** Geräte werden über `esp_bd_addr_t` zugeordnet. Doppelte Meldungen aktualisieren den Namen und das RSSI des vorhandenen Eintrags. Die Liste ist auf `ESP3D_BT_MAX_SCAN_RESULTS` Einträge begrenzt.

---

## Authentifizierung und PIN-Verwaltung

Das Modul verwendet die **veraltete PIN-basierte Authentifizierung** (SSP deaktiviert: `ssp_en = false` in der Bluedroid-Konfiguration):

```mermaid
sequenceDiagram
    participant BT as BT-Controller
    participant GAP as esp_bt_gap_callback
    participant NVS as esp3dXSettings

    BT->>GAP: ESP_BT_GAP_PIN_REQ_EVT
    GAP->>NVS: readString(esp3d_btserial_pin)
    alt PIN leer oder nicht festgelegt
        NVS-->>GAP: leere Zeichenkette
        GAP->>GAP: Standard auf "1234"
    else PIN konfiguriert
        NVS-->>GAP: konfigurierte PIN-Zeichenkette
    end
    GAP->>BT: esp_bt_gap_pin_reply(bda, true, len, pin_code)

    BT->>GAP: ESP_BT_GAP_AUTH_CMPL_EVT
    alt Erfolg
        GAP->>GAP: Erfolgreiche Authentifizierung protokollieren
    else Fehler
        GAP->>GAP: _auth_failed_ = true<br/>_autoconnect = false<br/>connection_status = "A"
        GAP->>GAP: setConnectionState(DISCONNECTED)
    end
```

> **Race Condition zwischen Auth-Fehler und CLOSE_EVT:** `_auth_failed_` ist ein `volatile bool`, das von der GAP-Task geschrieben wird, bevor `ESP_SPP_CLOSE_EVT` im BTC-Task ausgelöst wird. `sppCallback()` liest es, um die doppelte `"?"`-Statusmeldung zu unterdrücken und das Löschen der Bonding-Daten zu überspringen, wenn der Authentifizierungsfehler bereits behandelt wurde.

---

## Konfiguration

Das Modul wird über die Struct `esp3d_bt_serial_config_t` konfiguriert. Die board-spezifische Standard-Instanz `esp3dBTSerialConfig` ist in der `bt_services_def.h` des Boards definiert.

```c
typedef struct {
    uint32_t spp_channel;      // SPP channel number (typically 1)
    char     device_name[32];  // Pendant's own BT name (overridden by NVS hostname at begin())
    bool     discoverable;     // Whether the pendant is visible to other devices
    bool     connectable;      // Whether the pendant accepts incoming connections
    uint16_t scan_duration;    // Inquiry scan length in seconds
    size_t   rx_buffer_size;   // Line accumulation buffer in bytes
    size_t   tx_buffer_size;   // TX buffer size in bytes (reference only)
} esp3d_bt_serial_config_t;
```

**Zur Laufzeit angewendete Überschreibungen in `begin()`:**
- `device_name` wird aus der NVS-Einstellung `esp3d_hostname` überschrieben (z. B. `"PibotCNC"`).
- `rx_buffer_size` bestimmt die Heap-Allokierung für `_rxBuffer`; die maximale Größe der RX-Warteschlange ist über `setRxMaxSize(4096)` fest auf 4096 Bytes festgelegt.

---

## NVS-Einstellungen

Das Modul liest und schreibt die folgenden in NVS gespeicherten Einstellungen über [`ESP3DSettings`](Core_Platform_and_Infrastructure.md):

| Einstellungsindex | Zweck | Gelesen von | Geschrieben von |
|---|---|---|---|
| `esp3d_btserial_address` | MAC-Adresse des Zielgeräts (`"AA:BB:CC:DD:EE:FF"`) | `connect()` | `setCurrentAddress()` |
| `esp3d_btserial_name` | Freundlicher Name des Zielgeräts | `connect()` | `setCurrentName()`, `clearTargetDevice()` |
| `esp3d_btserial_pin` | PIN-Code für die Authentifizierung | `esp_bt_gap_cb()` PIN_REQ_EVT | Einstellungsansicht der UI |
| `esp3d_hostname` | Vom Handbediengerät selbst angezeigter Bluetooth-Name | `begin()` | — |

Das Parsen der MAC-Adresse toleriert drei Formate: `AA:BB:CC:DD:EE:FF`, `AA-BB-CC-DD-EE-FF` und `AABBCCDDEEFF`.

---

## Werte des Verbindungsstatus

Das Modul setzt `ESP3DValuesIndex::connection_status` über `esp3dXValues.set_value()`. Diese Werte werden von der UI [`connection_status_screen`](UI_Framework_and_Screens.md) und der `ConnectionStatusComponent` verwendet.

| Wert | Bedeutung |
|---|---|
| `"T"` | **Verbindungsaufbau wird versucht** – SPP-Verbindung eingeleitet (`connect()` aufgerufen oder `SPP_CL_INIT_EVT`) |
| `"C"` | **Verbunden** – SPP-Verbindung offen (`ESP_SPP_OPEN_EVT` erfolgreich) |
| `"?"` | **Getrennt** – Verbindung abgebrochen (`ESP_SPP_CLOSE_EVT`) oder maximale Anzahl an Reconnects erschöpft |
| `"A"` | **Authentifizierung fehlgeschlagen** – Falsche PIN (`ESP_BT_GAP_AUTH_CMPL_EVT` fehlgeschlagen) |

`server_status` (wird beim Trennen auf `"?"` gesetzt und anschließend vom GCode-Handler auf `"C"` gesetzt, nachdem der Init-Befehl bestätigt wurde) folgt dem gleichen Modell wie die seriellen und Socket-Transports – siehe [`CNC_Firmware_Integration`](CNC_Firmware_Integration.md).

---

## API-Referenz

### Lebenszyklus

| Methode | Beschreibung |
|---|---|
| `begin()` | Initialisiert den BT-Stack (Controller → Bluedroid → GAP → SPP), allokiert Puffer und startet die Verbindung. Gibt `false` zurück, wenn die Stack-Initialisierung fehlschlägt. |
| `handle()` | Leert die RX/TX-Warteschlangen, verwirft unvollständige Zeilen bei Timeout und steuert die Reconnect-Zustandsmaschine. Muss häufig aus der Main-Loop-Task aufgerufen werden. |
| `end()` | Sauberer Shutdown: Deinitialisiert SPP → Bluedroid → BT-Controller, zerstört anschließend die Mutexe und gibt `_rxBuffer` frei. Kann auch aufgerufen werden, wenn das Modul nicht gestartet wurde. |
| `flush()` | No-op (veraltet). TX wird vollständig von `handle()` gesteuert. |

### Verbindungssteuerung

| Methode | Beschreibung |
|---|---|
| `connect()` | Liest die MAC-Adresse aus NVS und ruft `esp_spp_connect()` auf. Trennt zuerst, wenn bereits eine Verbindung besteht. |
| `disconnect()` | Deaktiviert den automatischen Reconnect und ruft `esp_spp_disconnect()` auf. |
| `isConnected()` | Gibt `true` zurück, wenn `_spp_handle != -1` ist (Handle wird von `ESP_SPP_OPEN_EVT` vergeben). |
| `canSendData()` | Threadsicherer Check: gibt `true` nur im Zustand CONNECTED oder nach Ablauf der STABILIZING-Verzögerung zurück. Löst den Übergang nach CONNECTED aus, sobald die Verzögerung abgelaufen ist. |
| `clearTargetDevice()` | Löscht Adresse und Name in NVS und deaktiviert den automatischen Reconnect. Wird von der Einstellungsaktion "Forget BT host" verwendet. |
| `clearBondedDevices()` | Entfernt alle gekoppelten Geräte aus der Bond-Liste des BT-Controllers. Wird automatisch aufgerufen bei CLOSE ohne OPEN im Zustand CONNECTING (Wiederherstellung veralteter Bonds). |

### Geräteerkennung

| Methode | Beschreibung |
|---|---|
| `scan(devices)` | Blockierender Inquiry-Scan. Füllt den Vektor `devices` mit `BTDevice`-Einträgen. Gibt `false` bei Timeout oder Stack-Fehler zurück. |
| `getScanMaxDuration()` | Gibt den Gesamt-Timeout in ms für `scan()` zurück: `(scan_duration + 10) * 1000`. |

### Nachrichtenverarbeitung

| Methode | Beschreibung |
|---|---|
| `process(msg)` | Einstiegspunkt aus `esp3dCommands`. Prüft `canSendData()` und reiht die Nachricht mit Priorität in TX ein. Verwirft die Nachricht, wenn das Modul nicht bereit ist. |
| `pushMsgToRxQueue(buf, size)` | Verpackt einen rohen Puffer in eine `ESP3DMessage` und reiht sie in die RX-Warteschlange ein. Bei Überlauf werden die ältesten Einträge verworfen. |
| `isEndChar(ch)` | Gibt `true` für `'\n'` oder `'\r'` zurück — Erkennung des Zeilenendes für die Einrahmung der Nachricht. |

### Hilfsfunktionen

| Methode | Beschreibung |
|---|---|
| `bda2str(bda, str, size)` | Wandelt eine binäre BT-Adresse in einen String `"XX:XX:XX:XX:XX:XX"` um. |
| `str2bda(str, bda)` | Parst einen MAC-String (mit Doppelpunkt, Bindestrich oder als reines Hex-Format) in ein binäres `esp_bd_addr_t`. |
| `rssi_to_percentage(rssi)` | Bildet RSSI dBm (−100 bis −30) auf eine Signalstärke von 0–100 % ab. |
| `setCurrentName(name)` | Speichert den freundlichen Namen in NVS und aktualisiert `_current_name`. |
| `setCurrentAddress(addr)` | Speichert die MAC-Adresse in NVS und aktualisiert `_current_address`. |

---

## Modell der Threadsicherheit

Das Modul läuft gleichzeitig in zwei Ausführungskontexten:

| Kontext | Läuft auf | Greift zu auf |
|---|---|---|
| **Main-Loop-Task** | `handle()`, `process()` | TX/RX-Warteschlangen, Reconnect-Status, Flush von `_rxBuffer` |
| **Bluedroid-BTC-Task** | GAP- und SPP-Callbacks | `_spp_handle`, `_rxBuffer`, `_connection_state`, Warteschlangen |

Vier pthread-Mutexe koordinieren den gleichzeitigen Zugriff:

```mermaid
graph LR
    subgraph Mutexes
        TXM["_tx_mutex\nTX-Warteschlange der Basisklasse"]
        RXM["_rx_mutex\nRX-Warteschlange der Basisklasse"]
        CNX["_connection_mutex\n_spp_handle, _connection_state\n_connection_closing, Zeitstempel"]
        RXB["_rxbuf_mutex\n_rxBuffer und _rxBufferPos\nnur Akkumulation"]
    end

    subgraph "Task der Hauptschleife"
        HDL["handle()"]
        SND["sppWriteSafe()"]
    end

    subgraph "BTC task (Callbacks)"
        SPP_CB["sppCallback()"]
        GAP_CB["esp_bt_gap_cb()"]
    end

    HDL --- TXM
    HDL --- RXM
    HDL --- RXB
    SND --- CNX
    SPP_CB --- CNX
    SPP_CB --- RXB
    GAP_CB --- CNX
```

> **Reihenfolge des Herunterfahrens (`end()`):** Der BT-Stack (`esp_spp_deinit()` → `esp_bluedroid_disable()` → `esp_bt_controller_deinit()`) wird **abgebaut, bevor** die Mutexe zerstört und `_rxBuffer` freigegeben werden. So wird verhindert, dass noch laufende Callbacks auf freigegebenen Speicher schreiben — anstelle des bisherigen blinden Wartens von 1000 ms, das weder die Callbacks stoppte noch auf ihren Abschluss wartete.

---

## Speicherbeschränkungen

> Dieses Modul läuft auf einem **speicherbegrenzten ESP32** mit etwa **10 KB verfügbarem Heap** im Bluetooth-Modus.

| Ressource | Größe / Hinweise |
|---|---|
| `_rxBuffer` | `rx_buffer_size` Bytes — im Heap alloziert in `begin()`, freigegeben in `end()` |
| RX-Warteschlange max. | 4096 Bytes, festgelegt über `setRxMaxSize(4096)` |
| `discovered_devices` | `std::vector<BTDevice>`, begrenzt auf `ESP3D_BT_MAX_SCAN_RESULTS`; nach dem Scan durch Move-Semantik und `shrink_to_fit()` freigegeben |
| Puffer der Bond-Liste | Temporäres `malloc(sizeof(esp_bd_addr_t) * N)` in `clearBondedDevices()`, sofort nach der Verwendung freigegeben |
| Wiedergewinnung von BLE-Speicher | `esp_bt_controller_mem_release(ESP_BT_MODE_BLE)` in `begin()` stellt etwa 60 KB wieder bereit |

**Muster für Allokationsprüfungen (durchgängig erzwungen):**
```c
uint8_t* buf = (uint8_t*)malloc(size);
if (!buf) {
    esp3d_log_e("alloc failed (free=%u largest=%u)",
                heap_caps_get_free_size(MALLOC_CAP_INTERNAL),
                heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL));
    return false;
}
```

Siehe [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) für das allgemeine Vorgehen bei Fragmentierung.

---

## Build-Beschränkungen

```mermaid
graph TD
    F1["ESP3D_BT_SERIAL_FEATURE ON"]
    F2["ESP3D_BT_BLE_FEATURE ON"]
    F3["ESP3D_WIFI_FEATURE ON"]
    F4["SOCKET_CLIENT_SERVICE ON"]

    F1 -- "schließen sich gegenseitig aus\nkein PSRAM, gemeinsamer Funk" --> F3
    F2 -- "schließen sich gegenseitig aus\nkein PSRAM, gemeinsamer Funk" --> F3
    F1 -- "schließen sich gegenseitig aus\nbeide erfordern BT-Funk" --> F2
    F4 -- "schließen sich gegenseitig aus\nWiFi für TCP erforderlich" --> F1

    style F1 fill:#4a90d9,color:#fff
    style F3 fill:#e07040,color:#fff
    style F2 fill:#888,color:#fff
    style F4 fill:#888,color:#fff
```

- **BT Serial + WiFi:** kann auf dem Standard-ESP32 nicht gleichzeitig aktiv sein (kein PSRAM). Wird durch `cmake/sanity_check.cmake` erzwungen.
- **BT Serial + BT BLE:** Es kann immer nur ein BT-Modus gleichzeitig aktiv sein. Der BLE-Speicher wird in `begin()` explizit über `esp_bt_controller_mem_release(ESP_BT_MODE_BLE)` freigegeben.
- **BT Serial + Socket Client:** Socket Client erfordert WiFi, was zu BT nicht kompatibel ist.
- **Bei `begin()` freigegebener Speicher:** Das Freigeben des RAMs aus dem BLE-Modus ist die Voraussetzung dafür, dass der Classic-BT-Stack in den verfügbaren DRAM passt.

Auf [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) finden Sie die vollständige Feature-Kompatibilitätsmatrix und die Erfassung der Ressourcen-Tickets.

---

## Verwandte Module

| Modul | Beziehung |
|---|---|
| [`serial_client`](serial_client.md) | Geschwisterlicher UART-Transport — gleiche `ESP3DClient`-Basis, gleiches Warteschlangen- und Init-Command-Modell |
| [`bluetooth_ble`](bluetooth_ble.md) | Geschwisterlicher BLE/GATT-Transport — im Build-Zeitpunkt gegenseitig ausschließend zu diesem Modul |
| [`socket_client`](socket_client.md) | Geschwisterlicher WiFi-TCP-Transport — im Build-Zeitpunkt gegenseitig ausschließend zu diesem Modul |
| [`Core_Platform_&_Infrastructure`](Core_Platform_and_Infrastructure.md) | Basis-Klasse `ESP3DClient`, `ESP3DMessage`, `ESP3DSettings`, `ESP3DValues` |
| [`CNC_Firmware_Integration`](CNC_Firmware_Integration.md) | `esp3dGcodeHandler.getInitCommand()` und `resetStartupCommandsSent()`, die von `sendInitCommand()` verwendet werden |
| [`UI_Framework_&_Screens`](UI_Framework_and_Screens.md) | `scan_bt_screen` (Geräteauswahl), `settings_list_screen` (PIN/Adresse), `connection_status_screen` (Live-Status) |
| [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) | Ressourcen-Abwägungen zwischen BT und WiFi sowie Kombinationen von Feature-Flags |
| [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Hinweise zur Heap-Fragmentierung im BT-Modus (~10 KB verfügbarer Heap) |
| [`docs/architecture/connection_management.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | Gemeinsame Initialisierungssequenz und `"U"/"T"/"C"/"?"`-Statusmodell über alle Transports hinweg |
