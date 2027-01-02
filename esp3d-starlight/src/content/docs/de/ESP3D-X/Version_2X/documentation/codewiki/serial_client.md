---
title: "Modul Serial Client"
---

# Modul Serial Client

## Einführung

Das **Modul Serial Client** (`main/modules/serial/`) implementiert den seriellen Hardware-Transport auf UART-Basis für die Kommunikation mit der CNC-Maschine. Es ist die primäre CNC-Verbindung in der Standard-Konfiguration des CNC-Handbediengeräts (seriell/USB CNC + WiFi-Fernbedienung), bei der das CNC-Handbediengerät mit der CNC-Steuerung (FluidNC, grbl, grblHAL) über eine direkte UART-Verbindung kommuniziert.

Das Modul stellt einen Full-Duplex-, zeilenorientierten UART-Kanal, eine bidirektionale Nachrichtenwarteschlange (unter Verwendung der gemeinsamen `ESP3DClient`-Infrastruktur), einen automatischen Verbindungshandshake, einen periodischen Ping-/Inaktivitäts-Timeout-Mechanismus sowie Laufzeitsteuerungen für die Änderung der Baudrate und das Vertauschen der RX/TX-Pins bereit.

> **Hinweis zum Build-Modell:** Es ist zu jedem Zeitpunkt nur ein CNC-Transport aktiv. Wenn `SOCKET_CLIENT_SERVICE` auf OFF steht (Standard), ist seriell die CNC-Verbindung. Siehe [`connection_management.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) für das vollständige Modell zur Transportauswahl und die [Funktions-Ressourcenmatrix](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) für Speicherbeschränkungen.

---

## Architekturübersicht

```mermaid
graph TB
    subgraph "Serielles Client-Modul"
        CFG["esp3d_serial_config_t<br/><small>esp3d_serial_config.h</small>"]
        CLIENT["ESP3DSerialClient<br/><small>esp3d_serial_client.h/.cpp</small>"]
        RXTASK["esp3d_serial_rx_task<br/><small>FreeRTOS-Task</small>"]
    end

    subgraph "Kernplattform"
        BASE["ESP3DClient (Basis)<br/><small>esp3d_client.h</small>"]
        CMD["ESP3DCommands<br/><small>esp3d_commands.h</small>"]
        SETTINGS["ESP3DSettings / NVS<br/><small>esp3d_settings.h</small>"]
        VALUES["ESP3DValues<br/><small>esp3d_values.h</small>"]
    end

    subgraph "CNC-Integration"
        GCODEHANDLER["ESP3DGCodeHandlerService<br/><small>esp3d_gcode_handler_service.h</small>"]
        GCODEHOST["ESP3DGCodeHostService<br/><small>esp3d_gcode_host_service.h</small>"]
    end

    subgraph "ESP-IDF-UART-Treiber"
        UART["uart_driver / GPIO"]
    end

    subgraph "UI / Anzeige"
        UI["ESP3DValues:<br/>connection_status<br/>server_status"]
    end

    CFG --> CLIENT
    CLIENT --> BASE
    CLIENT --> RXTASK
    RXTASK --> CLIENT
    CLIENT --> CMD
    CLIENT --> SETTINGS
    CLIENT --> VALUES
    CLIENT --> GCODEHANDLER
    GCODEHANDLER --> GCODEHOST
    CLIENT --> UART
    UART --> CLIENT
    VALUES --> UI

    style CLIENT fill:#4a90d9,color:#fff
    style RXTASK fill:#5ba85b,color:#fff
    style CFG fill:#d97a4a,color:#fff
```

---

## Dateiverzeichnis

| Datei | Rolle |
|---|---|
| `main/modules/serial/esp3d_serial_config.h` | Konfigurationsstruktur `esp3d_serial_config_t` |
| `main/modules/serial/esp3d_serial_client.h` | Klassendeklaration `ESP3DSerialClient` |
| `main/modules/serial/esp3d_serial_client.cpp` | Implementierung + FreeRTOS-Task |

---

## Kernkomponenten

### `esp3d_serial_config_t`

Definiert in `esp3d_serial_config.h`. Fasst alle Parameter des UART-Treibers in einer einzigen Struktur zusammen, damit der Client (neu) konfiguriert werden kann, ohne dass Konstanten über den gesamten Code verstreut werden müssen.

```c
typedef struct {
    uart_port_t   port;             // UART_NUM_0 / UART_NUM_1 / UART_NUM_2
    gpio_num_t    rx_pin;           // Physical RX GPIO
    gpio_num_t    tx_pin;           // Physical TX GPIO
    gpio_num_t    rts_pin;          // RTS GPIO (GPIO_NUM_NC if unused)
    gpio_num_t    cts_pin;          // CTS GPIO (GPIO_NUM_NC if unused)
    bool          swap_rx_tx;       // Runtime pin-swap flag
    uart_config_t uart_config;      // ESP-IDF standard UART config (baud, bits, parity…)
    size_t        rx_buffer_size;   // Driver RX ring-buffer (bytes)
    size_t        tx_buffer_size;   // Driver TX ring-buffer (bytes)
    uint16_t      rx_flush_timeout; // ms — flush partial line if no new byte arrives
    uint32_t      task_priority;    // FreeRTOS priority for the RX task
    uint32_t      task_stack_size;  // RX task stack in bytes
    BaseType_t    task_core;        // Core affinity (0 or 1)
} esp3d_serial_config_t;
```

Die einzelnen globale Instanz `esp3dSerialConfig` wird beim Kompilieren aus boardspezifischen Makros (`UART_PORT_IDX`, `UART_RX_PIN`, `UART_TX_PIN` usw.) gefüllt, die über `serial_def.h` → `board_config.h` definiert sind. `loadSettings()` überschreibt `baud_rate` und `swap_rx_tx` anschließend zur Laufzeit aus NVS.

---

### `ESP3DSerialClient`

Deklariniert in `esp3d_serial_client.h`, erbt von `ESP3DClient` (siehe [`esp3d_core.md`](esp3d_core.md)).

#### Klassendiagramm

```mermaid
classDiagram
    class ESP3DClient {
        +addRxData(msg)
        +addTxData(msg)
        +popRx() ESP3DMessage*
        +popTx() ESP3DMessage*
        +clearRxQueue()
        +clearTxQueue()
        +getRxMsgsCount() size_t
        +getTxMsgsCount() size_t
        +enqueueTxByPriority(msg) bool
        +setRxMaxSize(max)
        +setTxMaxSize(max)
        #purgeRxByOrigin()
        #purgeTxByOrigin()
    }

    class ESP3DSerialClient {
        +configure(config) bool
        +begin() bool
        +handle()
        +end()
        +process(msg)
        +flush()
        +readSerial()
        +pushMsgToRxQueue(msg, size) bool
        +isEndChar(ch) bool
        +started() bool
        +canSendData() bool
        +isActive() bool
        +reconnect()
        +disconnect()
        +change_baud_rate(baud) esp_err_t
        +swap_rx_tx(swap) esp_err_t
        +resetInitCommand()
        +isInitCommandSent() bool
        +markInitCommandSent()
        +resetTaskHandle()
        #loadSettings()
        -sendInitCommand()
        -sendPingCommand()
        -_configure_uart_pins()
        -_config esp3d_serial_config_t*
        -_xHandle TaskHandle_t
        -_started bool
        -_active bool
        -_data uint8_t*
        -_buffer uint8_t*
        -_bufferPos size_t
        -_init_command_sent bool
        -_ping_command_sent bool
        -_tx_mutex pthread_mutex_t
        -_rx_mutex pthread_mutex_t
    }

    ESP3DClient <|-- ESP3DSerialClient
```

#### Rollen der wichtigsten Member

| Member | Typ | Zweck |
|---|---|---|
| `_started` | `bool` | UART-Treiber installiert und RX-Task läuft |
| `_active` | `bool` | Verarbeitung aktiviert. `false` nach `disconnect()`, `true` nach `reconnect()` |
| `_init_command_sent` | `bool` | Init-Handshake an CNC gesendet; Zurücksetzen bei Timeout/Reconnect/Disconnect |
| `_ping_command_sent` | `bool` | Ping gesendet (nur Informationszweck; schützt die Ping-Verfolgung) |
| `_data` | `uint8_t*` | Roher Lese-Puffer — direkte Ausgabe von `uart_read_bytes()` |
| `_buffer` | `uint8_t*` | Puffer zur Zeilenzusammenstellung — sammelt Bytes bis `\n`/`\r` oder bis der Puffer voll ist |
| `_bufferPos` | `size_t` | Aktuelle Schreibposition in `_buffer` |
| `_config` | ptr | Zeiger auf die aktive Konfigurationsstruktur (weist auf `esp3dSerialConfig`) |
| `_xHandle` | `TaskHandle_t` | Handle von `esp3d_serial_rx_task`; wird vom Task vor dem Selbstlöschen geleert |

---

## Lebenszyklusverwaltung

```mermaid
sequenceDiagram
    participant System as ESP3DX::begin()
    participant Client as ESP3DSerialClient
    participant UART as ESP-IDF UART-Treiber
    participant Task as esp3d_serial_rx_task
    participant CNC as CNC-Controller

    System->>Client: begin()
    Note over Client: BT-Speicher freigeben, wenn BT nicht verwendet wird
    Client->>Client: loadSettings() → NVS Baudrate/Swap
    Client->>Client: malloc(_data, _buffer)
    Client->>Client: pthread_mutex_init(rx, tx)
    Client->>UART: uart_driver_install()
    Client->>UART: uart_param_config()
    Client->>Client: _configure_uart_pins()
    Client->>Client: _started=true, _active=true
    Client->>Task: esp3d_task_create_pinned()

    loop while started()
        Task->>Client: readSerial()
        alt isActive()
            Client->>UART: uart_read_bytes()
            UART-->>Client: Rohbytes
            Client->>Client: Zeilen zusammenfügen → pushMsgToRxQueue()
        else
            Client->>Client: wait(ESP3D_MINIMAL_WAIT)
        end
    end

    System->>Client: end()
    Client->>Client: _started=false
    Client->>Client: clearRxQueue(), clearTxQueue()
    Note over Client: Bis zu 500 ms auf das Beenden des Tasks warten
    Client->>UART: uart_driver_delete()
    Client->>Client: free(_data, _buffer), Mutexe zerstören
```

### `begin()`

1. **Freigabe des BT-Speichers** — wenn weder `ESP3D_BT_SERIAL_FEATURE` noch `ESP3D_BT_BLE_FEATURE` ausgewählt ist, gibt der BT-Controller-Speicher frei (stellt ca. 70 KB DRAM wieder her).
2. **Dimensionierung der Warteschlangen** — RX max. 4 KB (2 KB für Nicht-CNC-Ausgaben), TX max. 4 KB (um eine vollständige `[ESP0]`-Hilfeausgabe in einem Durchgang bei 115 200 Baud zu puffern).
3. **`loadSettings()`** — liest `esp3d_baud_rate` und `esp3d_swap_rx_tx` aus NVS; bei ungültigen Werten wird auf die Standardwerte zurückgegriffen.
4. **Pufferzuweisung** — zwei `malloc()`-Blöcke zu je `rx_buffer_size` Bytes; bricht bei einem Fehler ab und protokolliert den freien Heap und den größten freien Block.
5. **Mutex-Initialisierung** — separates `pthread_mutex_t` für die RX-Warteschlange und die TX-Warteschlange.
6. **Installation des UART-Treibers** — `uart_driver_install()` mit verdoppeltem Ringpuffer für Reserve.
7. **Pin-Konfiguration** — `_configure_uart_pins()` behandelt das optionale Vertauschen.
8. **Task-Erzeugung** — `esp3d_task_create_pinned()` auf dem konfigurierten Kern.
9. **Anfänglicher Status** — setzt `connection_status = "T"` (Verbindungsaufbau) über `ESP3DValues`, wenn seriell der Ausgabeclient ist.

### `end()`

Fährt in umgekehrter Reihenfolge sauber herunter: signalisiert dem Task das Beenden, indem `_started` geleert wird, wartet bis zu 500 ms, bis sich der Task selbst löscht (der Task ruft `resetTaskHandle()` vor `vTaskDelete(NULL)` auf), löscht ihn erzwungenermaßen, falls er blockiert, zerstört die Mutexe (setzt den Zeiger der Basisklasse auf null, um undefiniertes Verhalten durch veraltete Mutexe beim erneuten Aufruf zu vermeiden), deinstalliert den UART-Treiber und gibt anschließend die Puffer frei.

### `disconnect()` / `reconnect()`

| Aktion | `disconnect()` | `reconnect()` |
|---|---|---|
| `_active` | `false` | `true` |
| `_init_command_sent` | `true` (unterdrückt erneutes Init) | `false` (ermöglicht erneutes Init) |
| UART-RX-Ringpuffer | geleert | geleert |
| Client-RX-Warteschlange | geleert | geleert |
| Client-TX-Warteschlange | **geleert** | nicht geleert |
| `connection_status` | `"?"` | `"T"` (Verbindungsaufbau) |
| Sofortiger Ping | — | ja (über `sendPingCommand()`) |

`disconnect()` leert die TX-Warteschlange, um zu verhindern, dass veralteter Stream-/Skript-Traffic auf einem unbeaufsichtigten Ziel in einen Timeout läuft. `reconnect()` wird über die Wiederholen-Schaltfläche der Weboberfläche aufgerufen — sie verwirft veraltete RX-Daten und sendet anschließend sofort einen Ping, damit der CNC antwortet, ohne bis zu 10 s auf den periodischen Ping-Timer zu warten.

---

## Zustandsautomat der Verbindung

```mermaid
stateDiagram-v2
    [*] --> Stopped

    Stopped --> Connecting : begin()
    note right of Connecting : connection_status = 'T'

    Connecting --> Connected : gültige Daten empfangen\nsendInitCommand() wird ausgelöst\nGCode-Handler bestätigt Identität
    note right of Connected : connection_status = 'C'

    Connected --> Connecting : Inaktivitäts-Timeout 30 s\n_init_command_sent zurückgesetzt
    Connected --> Disconnected : disconnect() aufgerufen
    note right of Disconnected : connection_status = '?'

    Connecting --> Disconnected : 30 s Timeout ohne gesendete Init\nbei T hängend wird Fragezeichen erzwungen

    Disconnected --> Connecting : reconnect() aufgerufen
    note right of Connecting : connection_status = 'T'\nimmediate ping sent

    Connected --> Stopped : end()
    Connecting --> Stopped : end()
    Disconnected --> Stopped : end()
```

**Statuscodes**, die in `ESP3DValuesIndex::connection_status` verwendet werden:

| Code | Bedeutung |
|---|---|
| `"T"` | Verbindungsaufbau / Versuch |
| `"C"` | Verbunden und identifiziert |
| `"?"` | Getrennt / unbekannt |
| `"U"` | Uninitialisiert (vor `begin()`) |

---

## Datenfluss

### RX-Pfad (CNC → CNC-Handbediengerät)

```mermaid
flowchart TD
    UART_HW["UART Hardware RX"] -->|ISR füllt Ringpuffer| DRIVER["ESP-IDF-UART-Treiber"]
    DRIVER -->|uart_read_bytes 10-ms-Timeout| RXTASK["esp3d_serial_rx_task"]
    RXTASK --> READSERIAL["readSerial()"]

    READSERIAL -->|Byte-Schleife| ASSEMBLE["Zeilenzusammenstellung in _buffer\nsammeln bis Zeilenumbruch oder Puffer voll"]
    ASSEMBLE -->|vollständige Zeile| FILTER{"BT-Störfilter\nnur ESP3D_DISPLAY_FEATURE"}
    FILTER -->|beginnt mit DISCONNECT| VALUPDATE["connection_status = Fragezeichen\nInit-Flags zurücksetzen"]
    FILTER -->|beginnt mit SCANNING| DROP["Stillschweigend verworfen"]
    FILTER -->|gültige Zeile| PUSH["pushMsgToRxQueue()"]
    PUSH -->|ESP3DMessage| RXQUEUE["RX-Warteschlange\nESP3DClient-Deque\nmax. 4 KB"]
    RXQUEUE -->|Verarbeitung im LVGL-Task| CMD["esp3dCommands.process(msg)"]
    CMD --> GCODEHANDLER["ESP3DGCodeHandlerService\nAntworten parsen\nAnzeigewerte aktualisieren"]
    CMD --> RENDER["ESP3DRenderingClient\nwenn Ziel = all_clients"]
```

### TX-Pfad (Handbediengerät → CNC)

```mermaid
flowchart TD
    GCODEHOST["GCode-Host / UI-Befehl"] -->|Msg verarbeiten| TXENQUEUE["enqueueTxByPriority\nhohe Priorität an den Anfang der Warteschlange"]
    TXENQUEUE --> TXQUEUE["TX-Queue\nESP3DClient-Deque\nmax. 4 KB"]
    TXQUEUE -->|Behandlung im LVGL-Task| GATE{"canSendData\n_started UND _active"}
    GATE -->|false nach Verbindungstrennung| HOLD["TX angehalten\nWarten auf Wiederverbindung"]
    GATE -->|true| WRITE["uart_write_bytes()"]
    WRITE --> UART_HW["UART-Hardware-TX"]
```

**Zentrale Designpunkte:**
- Die RX-Task ruft `readSerial()` auf, das für bis zu 10 ms in `uart_read_bytes()` blockiert. Es wird kein zusätzliches `vTaskDelay` hinzugefügt, um die ACK-Latenz beim GCode-Streaming zu minimieren.
- Das TX-Ableiten erfolgt in `handle()` auf der LVGL-Task (Core 1) und wird durch `canSendData()` gesteuert. Dadurch wird verhindert, dass TX abgeleitet wird, solange `_active == false` ist.
- Das RX-Ableiten in `handle()` ist bewusst **nicht** durch `_active` gesteuert, damit eingehende Firmware-Antworten auch bei einem Trennungsereignis weiterverarbeitet werden.
- Wenn die RX-Warteschlange voll ist, gibt `pushMsgToRxQueue()` Platz frei, indem es alte Nachrichten sofort verarbeitet (`esp3dCommands.process()`), anstatt die eingehende Nachricht stillschweigend zu verwerfen.

---

## Ping und Inaktivitäts-Timeout

Dieser Mechanismus wird nur kompiliert, wenn `ESP3D_DISPLAY_FEATURE` aktiviert ist, und läuft nur, wenn die serielle Schnittstelle (oder `uart_ext`) der aktive Ausgabeclient ist.

```mermaid
sequenceDiagram
    participant Task as readSerial()-Schleife
    participant GCode as esp3dGcodeHandler
    participant Values as ESP3DValues

    Note over Task: lastActivity wird beim ersten Aufruf mit millis() initialisiert
    Note over Task: lastPing wird beim ersten Aufruf mit millis() initialisiert

    loop bei jedem Aufruf von readSerial()
        Task->>Task: age = now - lastActivity
        Task->>Task: pingAge = now - lastPing

        alt age > 10 000 ms UND pingAge > 10 000 ms
            Task->>GCode: sendPingCommand()
            Task->>Task: lastPing = now
        end

        alt age > 30 000 ms Zeitüberschreitung bei Inaktivität
            alt _init_command_sent == true war verbunden
                Task->>Values: connection_status = "?"
                Task->>Values: server_status = "?"
                Task->>Task: _init_command_sent = false
            else Init wurde nie gesendet, hängt bei T fest
                Task->>Values: connection_status = "?"
            end
            Task->>Task: lastActivity = jetzt, für den nächsten Zyklus zurücksetzen
        end
    end

    Note over Task: Bei gültigen Daten wird lastActivity aktualisiert
    Note over Task: Störgeräusch von BT DISCONNECT setzt Init-Flags und Status zurück
```

**Konstanten:**

| Konstante | Wert | Zweck |
|---|---|---|
| `ESP3D_PING_INTERVAL` | 10 000 ms | Zeitraum zwischen automatischen Pings im Leerlauf |
| `ESP3D_INACTIVITY_TIMEOUT` | 30 000 ms | Verbindung als getrennt erklären, wenn diese Anzahl ms ohne gültige Daten vergeht. Über `gcodeHostService.linkSilenceTimeoutMs()`: Homing-Zyklus von grblHAL (`firmware_status` `HOME`) → Homing-Timeout-Einstellung, falls diese länger ist (grblHAL ist während des Homings still) |

`SCANNING`-Zeilen des BT-Moduls aktualisieren `lastActivity` nicht, daher arbeitet der Ping-/Timeout-Zyklus korrekt, auch wenn ein Bluetooth-Bridge-Modul angeschlossen ist und periodisch Ausgaben erzeugt.

---

## Initialisierungs-Handshake

```mermaid
sequenceDiagram
    participant Client as ESP3DSerialClient
    participant Handler as ESP3DGCodeHandlerService
    participant CNC as CNC-Steuerung

    Note over Client: Erste gültige Daten von CNC empfangen

    Client->>Client: sendInitCommand()
    alt _init_command_sent == false
        Client->>Handler: getInitCommand()
        Handler-->>Client: z. B. Dollar-I mit Zeilenumbruch für FluidNC oder leer für kein Ziel
        alt Befehl ist nicht leer
            Client->>Client: ESP3DMessage erstellen\norigin=serial type=unique
            Client->>Client: addTxData(msg)
            Client->>Client: _init_command_sent = true
            Client->>Handler: resetStartupCommandsSent()
            Client->>CNC: Befehl über UART TX
            CNC-->>Client: Identitätsantwort
            Note over Client: GCode-Handler parst Antwort\nsetzt connection_status = 'C'
        else Befehl ist leer
            Client->>Client: _init_command_sent = true
            Note over Client: Handshake bei TARGET_IS_NONE-Builds umgangen
        end
    else bereits gesendet
        Client->>Client: keine Aktion
    end
```

---

## Laufzeitkonfiguration

### Baudrate ändern (`change_baud_rate`)

```mermaid
sequenceDiagram
    participant UI as Einstellungsansicht
    participant Client as ESP3DSerialClient
    participant UART as UART-Treiber

    UI->>Client: change_baud_rate(new_baud)
    Client->>Client: _init_command_sent und _ping_command_sent zurücksetzen
    Client->>Client: pthread_mutex_lock für rx_mutex und tx_mutex
    Client->>Client: flush()
    Client->>UART: uart_set_baudrate(port, new_baud)
    Client->>Client: _config.uart_config.baud_rate = new_baud
    Client->>Client: pthread_mutex_unlock für tx_mutex und rx_mutex
    Client->>UART: uart_get_baudrate() tatsächliche Rate überprüfen
```

Durch das Zurücksetzen von `_init_command_sent` wird sichergestellt, dass der Handshake bei der neuen Baudrate erneut ausgeführt wird, sobald der CNC antwortet.

### Vertauschen der RX/TX-Pins (`swap_rx_tx`)

Einige Kabelführungen haben RX und TX physisch gegeneinander vertauscht. `swap_rx_tx(bool)` leitet die GPIO-Signalzuweisungen über `esp_rom_gpio_connect_out/in_signal()` um, ohne den UART-Treiber neu zu installieren. Die Einstellung wird vom Bildschirm Settings in NVS gespeichert.

```mermaid
flowchart LR
    A["swap_rx_tx == false"] -->|normal| B["TX-Signal an tx_pin\nRX-Signal an rx_pin"]
    C["swap_rx_tx == true"] -->|getauscht| D["TX-Signal an rx_pin\nRX-Signal an tx_pin"]
    B --> E["gpio_reset_pin für beide physischen Pins\nesp_rom_gpio_connect Signale\ngpio_set_pull_mode PULLUP am logischen RX\n_bufferPos zurücksetzen auf 0"]
    D --> E
```

`_configure_uart_pins()` wird von `begin()` und `swap_rx_tx()` aufgerufen, damit die Pin-Konfiguration immer konsistent ist.

---

## Speicherlayout

```mermaid
graph LR
    subgraph "DRAM-Heap"
        D1["_data\nrx_buffer_size Bytes\nRohe Ausgabe von uart_read_bytes"]
        D2["_buffer\nrx_buffer_size Bytes\nArbeitsbereich zum Zusammensetzen von Zeilen"]
        MRX["_rx_mutex\npthread_mutex_t"]
        MTX["_tx_mutex\npthread_mutex_t"]
        RXQ["RX-Queue-Deque\nmax. 4 KB Nutzdaten insgesamt"]
        TXQ["TX-Queue-Deque\nmax. 4 KB Nutzdaten insgesamt"]
    end

    subgraph "UART-Treiber-Puffer"
        URX["UART-RX-Ringpuffer\nrx_buffer_size x 2"]
        UTX["UART-TX-Ringpuffer\ntx_buffer_size"]
    end
```

**Allokierungsregeln (gemäß den ESP32-Speicherbeschränkungen):**
- `_data` und `_buffer` werden in `begin()` mit `malloc()` belegt. Schlägt einer von beiden fehl, protokolliert `begin()` den gesamten freien Heap und den größten freien Block und gibt dann `false` zurück.
- Die Puffer werden in `end()` mit `free()` freigegeben, bevor die Funktion zurückkehrt.
- `rx_buffer_size` ergibt sich aus `UART_RX_BUFFER_SIZE * 2` (Board-Konfiguration); der Ring-Puffer des UART-Treibers wird noch einmal verdoppelt (`rx_buffer_size * 2`), um Reserve für den Treiber zu haben.
- Die maximale Größe der TX-Warteschlange beträgt 4 KB, damit die gesamte Hilfesausgabe von `[ESP0]` (~2700 Bytes) in einem Durchlauf passt. Bei 115 200 Baud leert der UART ~115 Bytes pro 10-ms-Tick; ein Limit von 1 KB verursacht einen Livelock, bei dem jeder Leervorgang weniger Platz schafft, als der nächste Eintrag belegt.
- Siehe [`esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) für Heap, Fragmentierung und die WiFi-vs-BT-RAM-Abwägungen, die die Größenentscheidungen beeinflussen.

---

## Änderungen von a14

- **Eigene Antworten werden sofort gesendet.** Empfangene Nachrichten laufen durch `processRxMsg()`, und `process()` ruft zuerst `sendOwnAnswer()` auf: Eine lange Antwort auf einen Befehl, der über diesen Link empfangen wurde (`[ESP400]`, `[ESP0]`, `[ESP740]`…), wird sofort geschrieben, anstatt die TX-Warteschlange überlaufen zu lassen. Das Transport-Schreiben ist in `writeTxMsg()` ausgegliedert und wird mit dem TX-Leeren in `handle()` geteilt.
- **Zulassung bei wenig Speicher und verlorene Zeilen.** Jede empfangene Zeile durchläuft zuerst `rxAdmit()` (eine abgelehnte Zeile wird absichtlich verworfen); Allokierungsfehler rufen `esp3d_rx_line_lost()` auf, und eine Zeile, die nicht an den CNC gesendet wird, ruft `esp3d_tx_line_lost()` auf (ihr `ok` wird nie eintreffen, S21). Siehe [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md), "Lost Lines, Input Overflow and Resets".
- **Zwei Rollen.** `isCncLink()` ist true, wenn seriell / UART Ext der CNC-Ausgang ist: Controller-Antworten, keine Authentifizierung. Andernfalls ist UART0 eine **Befehlskonsole**: Bei Authentifizierung (und wenn die serielle Authentifizierung nicht deaktiviert ist) wird ihre Stufe vom Client gespeichert und bei **jeder** Zeile über `checkCommandChannelLine()` geprüft; ein Gast darf nur ESP-Befehle senden, erhält Antworten nur auf seine eigenen Befehle (kein Maschinen-Stream) und sonst einen Ablehnungstext; `logout()` bedient `[ESP500]LOGOUT`. Eine (neu) gestartete Konsole startet als Gast. Siehe [esp3d_x_stream_authentication.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_x_stream_authentication.md), Abschnitt 2.2.
- **UART-Überlaufserkennung (Eingabeüberlauf S7).** Ohne Flusskontrolle verliert der Treiber Bytes innerhalb von Zeilen, wenn sein RX-Ring voll ist, was den CNC als abgeschnittenen, aber gültigen G-Code erreichen könnte. Eine UART-Ereignis-Warteschlange (`UART_EVENT_QUEUE_SIZE` = 20) wird nur installiert, um `UART_FIFO_OVF` / `UART_BUFFER_FULL` zu sehen; `readSerial()` leert sie, ohne jede Schleife zu blockieren, und `checkUartOverflow()` erkennt auch einen vollen Ring, wenn die Ereignisse verworfen wurden. Reaktion: Die gepufferten Daten werden geleert, die aktuelle Zeile und der Rest der unterbrochenen Zeile bis zum nächsten Endzeichen werden verworfen, und der Verlust wird als lokaler Pufferüberlauf dieser Quelle gemeldet (auf dem CNC-Link wird der Fluss zurückgesetzt und die Streams enden mit einem Fehler). Überlaufereignisse während einer Pause betreffen verworfene Daten und sind kein Verlust.
- **Vollständige Schreibvorgänge.** `uart_write_bytes()` kann eine teilweise Anzahl zurückgeben, wenn der TX-Ring voll ist; der Rest wurde früher verworfen, wodurch G-Code mitten im Wort abgeschnitten wurde (`S1000` → `S1`). Der Client schleift jetzt so lange, bis die gesamte Nachricht geschrieben ist, schläft einen echten Tick, wenn kein Fortschritt erzielt wird, und gibt nach etwa 500 ms bei einem liegengebliebenen TX-Puffer auf.
- **Boot-Ping.** Sobald die Gcode-Host-Task läuft, wird ein Ping gesendet (wie `reconnect()`), sodass ein bereits laufender Controller sofort antwortet und die Startsequenz, die auf `server_status` `C` wartet, nicht auf den ersten 10-s-Ping wartet. Der Init-Befehl (`$I`) wird direkt in die TX-Warteschlange geschrieben, nicht über den Gcode-Host, denn er wird gesendet, wenn Host-Befehle möglicherweise auf ein `ok` warten; sein `ok` ist für den Host unerwartet, da dieser einen solchen Ack niemals einen noch nicht gesendeten Befehl beenden lässt.
- **Robustes `begin()`.** Kein `ESP_ERROR_CHECK` (ein Fehler darf nicht zu `abort()` führen); jeder Fehler nach der Treiberinstallation wird über `end()` zurückgerollt, damit ein späteres `begin()` sauber startet.
- **Ratenbegrenzte Verlustmeldung.** Von `pushMsgToRxQueue()` verworfene RX-Nachrichten werden einmal pro Sekunde mit einer Anzahl gemeldet (ein Fehlerlog pro Zeile bei einem Flood hielt die Task auf Kern 0 beschäftigt, bis der Task-Watchdog ansprach, 2026-10-20).
- Der gemeldete Client-Typ ist `uart_ext`, wenn es der Ausgangs-Client ist, sonst `serial`.

---

## Feature-Flags zur Build-Zeit

| Flag | Wirkung auf dieses Modul |
|---|---|
| `ESP3D_DISPLAY_FEATURE` | Aktiviert die BT-Rauschfilterung, die Ping/Timeout-Schleife und `connection_status` / `server_status`-Updates über `ESP3DValues` |
| `ESP3D_BT_SERIAL_FEATURE` / `ESP3D_BT_BLE_FEATURE` | Wenn beide fehlen, ruft `begin()` `esp_bt_controller_mem_release(ESP_BT_MODE_BTDM)` auf, um BT-RAM freizugeben |
| `ESP3D_UART_EXT_FEATURE` | `origin` / `target` der RX-Nachricht werden auf `uart_ext` gesetzt, wenn dieser Client der aktive Ausgangs-Client ist |
| `ESP3D_DISABLE_SERIAL_AUTHENTICATION_FEATURE` | Erzwingt `authentication_level = admin` für alle eingehenden RX-Nachrichten |
| `TARGET_IS_NONE` | Überspringt das NVS-Lesen von `swap_rx_tx`; `getInitCommand()` gibt `""` zurück (Handshake umgangen) |
| `CONFIG_UART_ISR_IN_IRAM` | Setzt `ESP_INTR_FLAG_IRAM` für die ISR des UART-Treibers, um Cache-Miss-Blockaden während Flash-Vorgängen zu vermeiden |

---

## Integration mit anderen Modulen

```mermaid
graph TD
    SC["ESP3DSerialClient"] -->|"process(msg)"| CMD["esp3dCommands\nRX-Weiterleitung"]
    SC -->|uart_write_bytes| CNC["CNC Controller\nFluidNC / grbl / grblHAL"]
    CNC -->|UART RX| SC

    SC -->|set_value| VAL["ESP3DValues\nconnection_status\nserver_status"]
    VAL --> UI["UIManager / Screen-Callbacks\nAnzeige des Verbindungsstatus"]

    SC -->|getInitCommand\nresetStartupCommandsSent\nsendPingCommand| GCODEHANDLER["ESP3DGCodeHandlerService"]
    GCODEHANDLER -->|parsierte Antworten| GCODEHOST["ESP3DGCodeHostService\nStreaming / Flusssteuerung"]

    SETTINGS["ESP3DSettings NVS"] -->|baud_rate\nswap_rx_tx| SC

    CMD -->|Weiterleitung| RENDER["ESP3DRenderingClient"]
    CMD -->|Weiterleitung| GCODEHANDLER

    style SC fill:#4a90d9,color:#fff
```

| Kollaborateur | Interaktion |
|---|---|
| [`esp3d_core.md`](esp3d_core.md) — `ESP3DClient` | Basisklasse — Nachrichtenwarteschlangen mit Doppel-Deque, Nachrichtenfabrik (`newMsg`, `setDataContent`, `deleteMsg`), Mutex-Helfer, Einreihung mit Priorität |
| [`esp3d_commands.md`](esp3d_commands.md) — `ESP3DCommands` | `process(msg)` wird für jede aus der Warteschlange genommene RX-Nachricht aufgerufen; `getOutputClient()` wird geprüft, um Routing und Rauschfilterung zu entscheiden |
| [`gcode_host.md`](gcode_host.md) — `ESP3DGCodeHandlerService` | `getInitCommand()`, `sendPingCommand()`, `resetStartupCommandsSent()` — Hooks, die spezifisch für die Ziel-Firmware sind |
| [`values.md`](values.md) — `ESP3DValues` | `set_value(connection_status / server_status)` für Feedback in der Weboberfläche; thread-sichere `get_value()`-Überladung, die aus dem RX-Task verwendet wird |
| `ESP3DSettings` | `readUint32(esp3d_baud_rate)`, `readByte(esp3d_swap_rx_tx)` aus NVS bei `loadSettings()` |
| `ESP3DRenderingClient` | Erhält CNC-Antworten, wenn seriell der Ausgabeclient ist (Nachrichtenziel = `all_clients`) |
| [`bluetooth_serial`](bluetooth_serial.md) | Geschwister-Transportmodul — gleiche `ESP3DClient`-Basis und gleiches Verbindungsstatusmodell |
| [`socket_client.md`](socket_client.md) | Geschwister-Transportmodul — gleiche `ESP3DClient`-Basis und gleiches Verbindungsstatusmodell |
| [`usb_serial.md`](usb_serial.md) | Geschwister-Transportmodul — gleiche `ESP3DClient`-Basis und gleiches Verbindungsstatusmodell |
| [`gcode_host.md`](gcode_host.md) | Details zur Streaming-Flusskontrolle, Mechanismus zur Begrenzung laufender Nachrichten und Startbefehlssequenz |
| [`CNC_Firmware_Integration.md`](CNC_Firmware_Integration.md) | Gesamtübersicht über die CNC-Firmware-Integration |
| [`Communication_Transports.md`](Communication_Transports.md) | Übergeordnetes Modul — alle vier Transportmodule im Kontext |

---

## Globale Instanz

```cpp
// esp3d_serial_client.cpp — definition
ESP3DSerialClient serialClient;

// esp3d_serial_client.h — declaration for other translation units
extern ESP3DSerialClient serialClient;
```

`serialClient` ist ein Singleton auf Dateiebene. Andere Module (GCode-Host, Befehls-Dispatcher, Einstellungsansicht der Weboberfläche) greifen über die `extern`-Deklaration darauf zu. Der Singleton für die Board-Konfiguration `esp3dSerialConfig` ist in derselben `.cpp`-Datei definiert und wird dem Client über `configure(&esp3dSerialConfig)` innerhalb von `loadSettings()` übergeben.
