---
title: "Bluetooth-BLE-Modul (`bluetooth_ble`)"
---

# Bluetooth-BLE-Modul (`bluetooth_ble`)

Das Modul `bluetooth_ble` stellt einen **BLE GATT Client**-Transport für das ESP32-CNC-Handbediengerät bereit. Es ermöglicht dem Handbediengerät, mit CNC-Steuerungen (z. B. BTT SKR Pico) über Bluetooth Low Energy zu kommunizieren, und verwendet dabei ein UART-over-BLE-Protokoll. Dies ist eine von vier unabhängigen Transportoptionen neben Serial, BT Serial (SPP) und Socket Client — siehe [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) für das gemeinsame Verbindungsmodell.

> ⚠️ **Hardwarebeschränkung:** Bluetooth und WiFi sind auf unterstützten Boards (ohne PSRAM) gegenseitig ausgeschlossen. Es darf zu einem Zeitpunkt nur ein Funktransport aktiv sein. Siehe `cmake/sanity_check.cmake`.

---

## 1. Modulübersicht

| Eigenschaft | Wert |
|---|---|
| **Quellpfad** | `main/modules/bt_ble/` |
| **Feature-Guard** | `ESP3D_BT_BLE_FEATURE` |
| **Rolle** | GATT Client (Seite des Handbediengeräts), verbindet sich mit einem entfernten CNC-BLE-Server |
| **Protokoll** | UART-over-BLE über Service-UUID `0xFFF0` |
| **Enum für den Funkmodus** | `ESP3DRadioMode::bluetooth_ble` (= 5) |
| **Globaler Singleton** | `btBleClient` (`ESP3DBTBleClient`) |
| **Scan-Limit** | `ESP3D_BT_MAX_SCAN_RESULTS` = 20 Geräte |
| **Standard-MTU** | 247 Bytes (Maximum des BTT-Moduls) |

### Quelldateien

| Datei | Zuständigkeit |
|---|---|
| `esp3d_bt_ble_client.h` | Deklaration der Klasse `ESP3DBTBleClient`, öffentliche API |
| `esp3d_bt_ble_client.cpp` | GAP/GATTC-Callbacks, Lebenszyklus, TX/RX-Datenpfad |
| `esp3d_bt_ble_config.h` | Konfigurationsstruktur `esp3d_bt_ble_config_t` |
| `boards/*/components/bsp/bt_ble_def.h` | Board-spezifische Instanz der Standardkonfiguration |

---

## 2. Architektur

### 2.1 Klassenhierarchie und Kontext

```mermaid
classDiagram
    class ESP3DClient {
        +begin()
        +handle()
        +end()
        +flush()
        +process(msg)
        +addRxData(msg)
        +addTxData(msg)
        +popRx() ESP3DMessage
        +popTx() ESP3DMessage
        +clearRxQueue()
        +clearTxQueue()
        +enqueueTxByPriority(msg)
        -_rx_queue deque
        -_tx_queue deque
        -_rx_mutex pthread_mutex_t*
        -_tx_mutex pthread_mutex_t*
    }

    class ESP3DBTBleClient {
        +begin() bool
        +handle()
        +end()
        +process(msg)
        +scan(devices) bool
        +connect() bool
        +disconnect() bool
        +isConnected() bool
        +canSendData() bool
        +clearTargetDevice() bool
        +clearBondedDevices() bool
        +pushMsgToRxQueue(msg, size) bool
        +esp_ble_gap_cb(event, param)
        +esp_ble_gattc_cb(event, gattc_if, param)
        -_config esp3d_bt_ble_config_t*
        -_gattc_if esp_gatt_if_t
        -_conn_id uint16_t
        -_mtu uint16_t
        -_uart_ready bool
        -_rxBuffer uint8_t*
        -_rxbuf_mutex pthread_mutex_t
        -_autoconnect bool
        -_reconnect_attempts uint8_t
        -_init_command_sent bool
    }

    class esp3d_bt_ble_config_t {
        +device_name char[32]
        +scan_duration uint16_t
        +rx_buffer_size size_t
        +tx_buffer_size size_t
        +mtu uint16_t
        +service_uuid esp_bt_uuid_t
        +char_uuid esp_bt_uuid_t
    }

    class BTDevice {
        +addr esp_bd_addr_t
        +name string
        +rssi int8_t
    }

    ESP3DClient <|-- ESP3DBTBleClient
    ESP3DBTBleClient --> esp3d_bt_ble_config_t : verwendet
    ESP3DBTBleClient --> BTDevice : findet über scan()
```

### 2.2 Systemintegration

```mermaid
graph TD
    MAIN["main.cpp\nESP3DX::begin()"]
    NET["ESP3DNetwork\n(startBtBleMode / stopBtBleMode)"]
    BLE["ESP3DBTBleClient\n(btBleClient)"]
    STACK["ESP-IDF-Bluedroid-Stack\n(BT-Controller + GAP + GATTC)"]
    CNC["Remote-CNC-Controller\n(BTT SKR Pico / BLE-UART-Server\nUUID 0xFFF0)"]
    CMD["esp3dCommands.process()"]
    VALUES["ESP3DValues\n(connection_status, server_status)"]
    SETTINGS["ESP3DSettings / NVS\n(btble_address, btble_name, btble_passkey)"]
    GCODE["ESP3DGCodeHandlerService\n(getInitCommand)"]
    UI_SCAN["scan_bt_screen\n(UI zum Erkennen von BLE-Geräten)"]
    UI_SET["settings_list_screen\n(BT-Host entfernen)"]

    MAIN --> NET
    NET --> BLE
    BLE --> STACK
    STACK <-->|"GAP / GATTC-Ereignisse"| BLE
    STACK <-->|"BLE-Funk"| CNC
    BLE -->|"popRx → process"| CMD
    BLE -->|"set_value"| VALUES
    BLE <-->|"readString / writeString"| SETTINGS
    BLE -->|"getInitCommand"| GCODE
    UI_SCAN -->|"btBleClient.scan()"| BLE
    UI_SET -->|"disconnect / clearTargetDevice\nclearBondedDevices"| BLE
```

---

## 3. Lebenszyklus

### 3.1 Startsequenz

```mermaid
sequenceDiagram
    participant NET as ESP3DNetwork
    participant BLE as ESP3DBTBleClient
    participant STACK as Bluedroid-Stack
    participant CNC as CNC-BLE-Server

    NET->>BLE: begin()
    BLE->>BLE: configure(&esp3dBTBleConfig)
    BLE->>BLE: malloc(_rxBuffer, 1024 bytes)
    BLE->>BLE: pthread_mutex_init (tx, rx, rxbuf)
    BLE->>STACK: esp_bt_controller_mem_release(CLASSIC_BT)
    BLE->>STACK: esp_bt_controller_init(BLE mode)
    BLE->>STACK: esp_bt_controller_enable(BLE)
    BLE->>STACK: esp_bluedroid_init()
    BLE->>STACK: esp_bluedroid_enable()
    BLE->>STACK: esp_ble_gap_set_security_param(...) x6
    BLE->>STACK: esp_ble_gatt_set_local_mtu(247)
    BLE->>STACK: esp_ble_gap_register_callback()
    BLE->>STACK: esp_ble_gattc_register_callback()
    BLE->>STACK: esp_ble_gattc_app_register(0)
    STACK-->>BLE: ESP_GATTC_REG_EVT → _gattc_if gespeichert
    BLE->>BLE: clearBondedDevices()
    BLE->>BLE: connect()
    BLE->>STACK: esp_ble_gattc_open(_gattc_if, addr, PUBLIC, true)
    BLE->>VALUES: set_value(connection_status, "T")
    STACK->>CNC: BLE-Verbindungsanforderung
    CNC-->>STACK: BLE-Verbindungsantwort
    STACK-->>BLE: ESP_GATTC_OPEN_EVT (Status OK)
    BLE->>STACK: esp_ble_gattc_send_mtu_req()
    STACK-->>BLE: ESP_GATTC_CFG_MTU_EVT → _mtu gespeichert
    BLE->>STACK: esp_ble_gattc_search_service(NULL)
    STACK-->>BLE: ESP_GATTC_SEARCH_RES_EVT (UUID 0xFFF0 gefunden)
    BLE->>BLE: _service_start/end_handle gespeichert
    STACK-->>BLE: ESP_GATTC_SEARCH_CMPL_EVT
    BLE->>BLE: _tx_char_handle = start+2, _rx_char_handle = start+4
    BLE->>STACK: esp_ble_gattc_register_for_notify(_rx_char_handle)
    STACK-->>BLE: ESP_GATTC_REG_FOR_NOTIFY_EVT
    BLE->>STACK: esp_ble_gattc_write_char_descr(CCCD, notify_en=1)
    STACK-->>BLE: ESP_GATTC_WRITE_DESCR_EVT (OK)
    BLE->>BLE: _uart_ready = true
    BLE->>VALUES: set_value(connection_status, "C")
    BLE->>BLE: sendInitCommand()
```

### 3.2 Beendigungssequenz

```mermaid
sequenceDiagram
    participant NET as ESP3DNetwork
    participant BLE as ESP3DBTBleClient
    participant STACK as Bluedroid-Stack

    NET->>BLE: end()
    BLE->>BLE: flush(), clearRxQueue(), clearTxQueue()
    BLE->>STACK: esp_ble_gattc_app_unregister(_gattc_if)
    BLE->>STACK: esp_bluedroid_disable()
    BLE->>STACK: esp_bluedroid_deinit()
    BLE->>STACK: esp_bt_controller_disable()
    BLE->>STACK: esp_bt_controller_deinit()
    Note over BLE,STACK: Stack vollständig gestoppt - es können keine Callbacks mehr ausgelöst werden
    BLE->>BLE: pthread_mutex_destroy (tx, rx)
    BLE->>BLE: setTxMutex(NULL), setRxMutex(NULL)
    BLE->>BLE: free(_rxBuffer)
```

> **Design-Hinweis:** Der Bluedroid-Stack wird *vor* der Zerstörung der Mutexe beendet. Dies verhindert einen Wettlauf, bei dem ein noch laufendes `ESP_GATTC_NOTIFY_EVT` (`_rxBuffer` schreiben und `_rxbuf_mutex` sperren im BTC-Task) gegen die Zerstörung der Mutexe im Netzwerk-Task läuft.

---

## 4. Verbindungs-Zustandsmaschine

Alle Transportschichten verwenden dasselbe Verbindungsmodell mit fünf Zuständen. Eine vollständige transportübergreifende Beschreibung finden Sie in [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md).

```mermaid
stateDiagram-v2
    [*] --> U : Modul nicht gestartet
    U --> T : connect() aufgerufen, Adresse gültig
    T --> C : GATT-Setup abgeschlossen\n(OPEN + MTU + Discovery + CCCD-Write)
    T --> QM : OPEN_EVT fehlgeschlagen
    C --> QM : DISCONNECT_EVT oder CLOSE_EVT\n(Verbindung verloren)
    C --> A : AUTH_CMPL_EVT fehlgeschlagen\n(falscher Passkey)
    A --> [*] : Autoconnect deaktiviert\nmanuelles erneutes Pairing erforderlich
    QM --> T : Erneuter Verbindungsversuch\nexponentielles Backoff (max. 5 Versuche)
    QM --> [*] : Maximale Zahl an Wiederholungen erschöpft\nAutoconnect deaktiviert

    note right of C
        _uart_ready = true
        sendInitCommand() ausgelöst
    end note

    note right of A
        _conn_id = 0xFFFF
        _autoconnect = false
        Status bleibt A, wird NICHT von QM überschrieben
    end note
```

### Statuswerte (`ESP3DValuesIndex::connection_status`)

| Wert | Bedeutung | Gesetzt von |
|---|---|---|
| `"U"` | Unbekannt / nicht gestartet | — |
| `"T"` | Verbindungsaufbau wird versucht — `connect()` eingeleitet | `connect()` |
| `"C"` | Verbunden — GATT vollständig bereit, Benachrichtigungen aktiv | `WRITE_DESCR_EVT` (Erfolg) |
| `"?"` | Getrennt oder Verbindungsfehler | `OPEN_EVT`-Fehler, `CLOSE/DISCONNECT_EVT`, maximale Wiederholungen |
| `"A"` | Authentifizierung fehlgeschlagen (falscher Passkey) | `AUTH_CMPL_EVT`-Fehler |

---

## 5. Aufbau des GATT-Dienstes

Das Modul zielt auf einen UART-over-BLE-Dienst ab, der der Konvention folgt, die von BTT-CNC-Modulen verwendet wird:

```mermaid
graph LR
    subgraph "BLE GATT Server (CNC-Controller-Seite)"
        SVC["Service: 0xFFF0\nUART-Service"]
        TX["Merkmal 0xFFF2\nTX vom Handbediengerät\nhandle = start+2\nWrite No Response"]
        RX["Merkmal 0xFFF1\nRX an das Handbediengerät\nhandle = start+4\nNotify"]
        CCCD["CCCD-Descriptor\nhandle = start+5\nBenachrichtigungen aktivieren: 0x0001"]
    end

    SVC --> TX
    SVC --> RX
    RX --> CCCD
```

> **Hinweis zur Handle-Zuweisung:** Die TX- und RX-Handles werden anhand des Service-Discovery-Ergebnisses (`SEARCH_RES_EVT`) als `_service_start_handle + 2` und `_service_start_handle + 4` geschätzt. Dies entspricht dem UART-Service-Layout des Standard-BTT-Moduls und vermeidet einen vollständigen Discovery-Durchlauf pro Charakteristik.

---

## 6. Datenfluss

### 6.1 Sendepfad (CNC-Handbediengerät → CNC)

```mermaid
flowchart LR
    CMD["esp3dCommands\nGCode oder ESP3D-Befehl"]
    PROC["btBleClient.process(msg)"]
    TXQUEUE["TX-Warteschlange\nprioritätsbewusste Deque"]
    HANDLE["btBleClient.handle()\nSchleife der Netzwerkaufgabe"]
    CHUNK["Fragment nach MTU-3\nmaximale Nutzlast = MTU - 3 Bytes"]
    GATTC["esp_ble_gattc_write_char()\nWRITE_NO_RSP"]
    CNC["CNC-Steuerung"]

    CMD --> PROC
    PROC -->|"enqueueTxByPriority"| TXQUEUE
    TXQUEUE --> HANDLE
    HANDLE --> CHUNK
    CHUNK --> GATTC
    GATTC -->|"BLE RF"| CNC
```

- Nachrichten werden in Chunks von `_mtu - 3` Bytes aufgeteilt (ATT-Protokoll-Overhead = 3 Bytes).
- Zwischen aufeinanderfolgenden Chunks wird eine Verzögerung von `ESP3D_MINIMAL_WAIT` eingefügt, um einen Überlauf des Empfangspuffers zu vermeiden.
- Wenn `canSendData()` false zurückgibt (GATT-Setup nicht abgeschlossen), wird die Nachricht verworfen und mit einer Warnung protokolliert.

### 6.2 Empfangspfad (CNC → Handbediengerät)

```mermaid
flowchart LR
    CNC["CNC-Controller"]
    NOTIFY["ESP_GATTC_NOTIFY_EVT\nBluedroid-BTC-Task"]
    ACCUM["Sammelpuffer\n_rxBuffer 1024 Bytes\ngeschützt durch _rxbuf_mutex"]
    LINEDET["Endzeichen-Erkennung\nZeilenumbruch oder Wagenrücklauf"]
    RXQUEUE["RX-Warteschlange\nESP3DMessage*"]
    HANDLE["btBleClient.handle()\nNetzwerk-Task"]
    FLUSH["RX-Flush-Timer\n1500 ms Inaktivität"]
    CMDS["processRxMsg(msg)"]

    CNC -->|"BLE-Notification-Paket"| NOTIFY
    NOTIFY -->|"_rxbuf_mutex sperren"| ACCUM
    ACCUM --> LINEDET
    LINEDET -->|"vollständige Zeile"| RXQUEUE
    HANDLE -->|"popRx"| RXQUEUE
    FLUSH -->|"unvollständige Zeile nach 1500 ms"| RXQUEUE
    RXQUEUE --> CMDS
```

**Policy bei Pufferüberlauf:** Wenn der 1024-Byte-Akkumulationspuffer gefüllt ist, bevor ein Zeilenende ankommt, wird der Puffer sofort geleert (gleiche Policy wie beim seriellen Client). Wenn die RX-Nachrichtenwarteschlange voll ist, wird die älteste eingereihte Nachricht entfernt, um Platz zu schaffen. Das Entfernen läuft im BTC-Task, daher wird nur die alte Nachricht verworfen — ein Aufruf von `esp3dCommands.process()` aus dem BTC-Task könnte die nicht wiederaufrufbare BT-API erneut betreten oder den Stack anhalten.

---

### a14 Transportänderungen (geteilt mit den anderen Clients)

- **Eigene Antworten werden sofort gesendet.** Ein Befehl, der über diesen Link empfangen wird (`[ESP400]`, `[ESP0]`, `[ESP740]`…), läuft in dem Task, der auch die TX-Warteschlange dieses Clients abarbeitet, sodass seine lange Antwort, Zeile für Zeile eingereiht, das TX-Größenlimit überschrieb und abgeschnitten wurde. Empfangene Nachrichten laufen jetzt über `processRxMsg()` (statt `esp3dCommands.process()`), und `process()` ruft zuerst `sendOwnAnswer()` auf: eine Antwort, die in diesem Kontext entsteht, wird sofort geschrieben (nach den eingereihten Nachrichten, Reihenfolge bleibt erhalten). Logs und Nachrichten aus anderen Tasks behalten den Weg über die Warteschlange. Das Schreiben auf Transportebene ist in `writeTxMsg()` ausgegliedert, das von der TX-Abarbeitung in `handle()` und von diesem direkten Pfad gemeinsam genutzt wird.
- **Annahme bei wenig Speicher.** Jede empfangene Zeile durchläuft zuerst `rxAdmit()`; eine abgelehnte Zeile wird absichtlich verworfen (wird als behandelt gemeldet, kein Fehler-Log). Fehlgeschlagene Speicherallokierungen im RX-Pfad rufen `esp3d_rx_line_lost()` auf.
- **Verlorene TX-Zeilen.** Ein Schreibfehler (oder eine volle TX-Warteschlange) ruft `esp3d_tx_line_lost()` auf: Auf dem CNC-Link wird das `ok` dieser Zeile nie eintreffen (S21), daher setzt der Gcode-Host seinen Fluss zurück und stoppt die Streams.

Siehe [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md), "Lost Lines, Input Overflow and Resets", und [esp3d_core.md](esp3d_core.md) (Admission-Guard bei wenig Speicher).

---

## 7. Sicherheitsmodell

Das Modul implementiert Secure-Connections-Pairing mit MITM-Schutz und automatischem Bonding:

```mermaid
sequenceDiagram
    participant PENDANT as ESP32 Pendant\nIO-Fähigkeit: NONE
    participant CNC as CNC BLE Server

    PENDANT->>CNC: Verbindungsanforderung über esp_ble_gattc_open
    CNC->>PENDANT: Pairing-Anforderung
    PENDANT-->>CNC: Pairing-Antwort

    alt Passkey angefordert (ESP_GAP_BLE_PASSKEY_REQ_EVT)
        CNC->>PENDANT: Passkey erforderlich
        PENDANT->>PENDANT: Aus NVS gelesen (esp3d_btble_passkey)\nStandard: 123456
        PENDANT-->>CNC: esp_ble_passkey_reply(passkey, true)
    end

    alt Authentifizierung erfolgreich (ESP_GAP_BLE_AUTH_CMPL_EVT)
        CNC-->>PENDANT: Authentifizierung abgeschlossen OK
        Note over PENDANT: GATT-Sequenz läuft normal weiter
    else Authentifizierung fehlgeschlagen
        CNC-->>PENDANT: Authentifizierung abgeschlossen FEHLGESCHLAGEN
        PENDANT->>PENDANT: connection_status = "A"
        PENDANT->>PENDANT: _autoconnect = false
        PENDANT->>PENDANT: _conn_id = 0xFFFF
        PENDANT->>PENDANT: esp_ble_gattc_close()
        Note over PENDANT: Nachfolgendes CLOSE_EVT wird unterdrückt\nStatus A wird nicht durch ? überschrieben
    end
```

**Zusammenfassung der Sicherheitsparameter:**

| Parameter | Wert | Hinweise |
|---|---|---|
| Auth-Anforderung | `ESP_LE_AUTH_REQ_SC_MITM_BOND` | Secure Connections + MITM + Bonding |
| IO-Fähigkeit | `ESP_IO_CAP_NONE` | Das Handbediengerät hat kein Display und keine Tastatur |
| Schlüssellänge | 16 Byte | 128-Bit-AES-Verschlüsselung |
| Init-/Rsp-Schlüsselmasken | `ENC_KEY_MASK \| ID_KEY_MASK` | Beide Seiten tauschen Verschlüsselungs- und Identitätsschlüssel aus |
| Bonding-Dauerhaftigkeit | Wird bei jedem `begin()` gelöscht | Stellt bei jedem Start einen sauberen Pairing-Zustand sicher |
| Passkey-Speicherung | NVS `esp3d_btble_passkey` | 6 Ziffern (000000–999999), Standard `123456` |

> **`ESP_IO_CAP_NONE` erklärt:** Das Handbediengerät verfügt über kein Display, das einen Passkey anzeigen könnte, und über keine numerische Eingabe. Mit `NONE` wird standardmäßig der Modus "Just Works" versucht. Erfordert das CNC-Modul einen Passkey (es wird `PASSKEY_REQ_EVT` ausgelöst), liest die Firmware den in NVS gespeicherten Wert automatisch und antwortet damit — bei erneuten Verbindungen nach der Ersteinrichtung ist keine Benutzerinteraktion nötig.

---

## 8. Strategie für automatische Wiederverbindung

```mermaid
flowchart TD
    DISC["Verbindung verloren oder OPEN_EVT fehlgeschlagen"]
    CHK{_autoconnect aktiviert?}
    INIT["Wiederverbindungsstatus initialisieren:\nattempts = 0, delay = 5000 ms"]
    WAIT["_reconnect_delay_ms warten"]
    ATTEMPT["connect()"]
    SUCCESS["Verbunden\nstatus C"]
    INC["attempts++\ndelay x= 2"]
    MAX{attempts >= 5?}
    STOP["Wiederverbindung beenden:\nautoconnect = false\nstatus = ?"]

    DISC --> CHK
    CHK -->|Ja| INIT
    CHK -->|Nein| STOP
    INIT --> WAIT
    WAIT --> ATTEMPT
    ATTEMPT -->|Erfolg| SUCCESS
    ATTEMPT -->|Fehlschlag| INC
    INC --> MAX
    MAX -->|Nein| WAIT
    MAX -->|Ja| STOP
```

| Versuch Nr. | Verzögerung vor dem Versuch |
|---|---|
| 1 | 5 000 ms |
| 2 | 10 000 ms |
| 3 | 20 000 ms |
| 4 | 40 000 ms |
| 5 | 80 000 ms |
| — | Automatischer Verbindungsaufbau deaktiviert, Status → `"?"` |

Die Reconnect-Schleife läuft vollständig innerhalb von `handle()` im Netzwerk-Task — es gibt keinen separaten Reconnect-Task. Bei jedem `handle()`-Aufruf prüft sie die verstrichene Zeit anhand von `_last_reconnect_attempt_ms`.

---

## 9. NVS-Einstellungen

Alle BLE-spezifischen Einstellungen werden in NVS über `ESP3DSettings` persistiert. Die Größen enthalten den Null-Terminator.

| Einstellungsindex | Max. Größe | Standard | Beschreibung |
|---|---|---|---|
| `esp3d_btble_address` | 18 Bytes | `""` | Ziel-MAC-Adresse (`AA:BB:CC:DD:EE:FF`) |
| `esp3d_btble_name` | 32 Bytes | `""` | Für Menschen lesbarer Geräte name (nur Anzeige) |
| `esp3d_btble_passkey` | 16 Bytes | `"123456"` | 6-stelliger BLE-Passkey (000000–999999) |

**Adress-Parsing:** `str2bda()` akzeptiert drei Formate — `AA:BB:CC:DD:EE:FF`, `AA-BB-CC-DD-EE-FF` und `AABBCCDDEEFF` (Groß-/Kleinschreibung egal). Wenn `esp3d_btble_address` leer ist oder nicht geparst werden kann, setzt `connect()` sofort `_autoconnect = false` und kehrt zurück, ohne einen Verbindungsaufbau zu versuchen.

---

## 10. Build-Konfiguration

Das gesamte Modul wird durch ein Feature-Flag zur Compile-Zeit gesteuert:

```cmake
# CMakeLists.txt
option(BT_BLE_SERVICE "Enable Bluetooth BLE service" OFF)
```

Dies wird von `cmake/features.cmake` in `ESP3D_BT_BLE_FEATURE` umgewandelt und von `cmake/sanity_check.cmake` validiert, das die gegenseitige Ausschließung mit WiFi-Transporten durchsetzt (Boards ohne PSRAM können nicht beide Funksysteme gleichzeitig betreiben).

### Standard-Board-Konfiguration (`bt_ble_def.h`)

```c
esp3d_bt_ble_config_t esp3dBTBleConfig = {
    .device_name    = "PibotCNC",   // Pendant's own BLE device name
    .discoverable   = true,
    .connectable    = true,
    .scan_duration  = 10,           // Active scan duration in seconds
    .service_uuid   = { .len = ESP_UUID_LEN_16, .uuid = { .uuid16 = 0x1800 } },
    .char_uuid      = { .len = ESP_UUID_LEN_16, .uuid = { .uuid16 = 0x2A00 } },
    .advertise      = true,
    .rx_buffer_size = 1024,         // Accumulation buffer (bytes)
    .tx_buffer_size = 1024,         // TX buffer (bytes)
    .mtu            = 247           // Requested MTU (BTT module maximum)
};
```

---

## 11. Geräte-Scan

`scan()` führt einen aktiven BLE-Scan durch und blockiert den aufrufenden Task, bis er abgeschlossen ist oder ein Zeitüberschreitung eintritt. Er wird immer aus dem dedizierten FreeRTOS-Task `bt_scan_task` aufgerufen, der von `scan_bt_screen` gestartet wird, wodurch der LVGL-Thread nicht blockiert wird.

```mermaid
sequenceDiagram
    participant UI as scan_bt_screen\nbt_scan_task
    participant BLE as ESP3DBTBleClient
    participant STACK as Bluedroid GAP

    UI->>BLE: btBleClient.scan(devices)
    BLE->>STACK: esp_ble_gap_set_scan_params\nACTIVE, PUBLIC, interval=0x50, window=0x30
    BLE->>STACK: esp_ble_gap_start_scanning(10 s)
    STACK-->>BLE: SCAN_START_COMPLETE_EVT\n_discovery_started = true
    loop Für jedes empfangene Advertising-Paket
        STACK-->>BLE: SCAN_RESULT_EVT\naddr + Name aus AD-Daten + RSSI
        BLE->>BLE: discovered_ble_devices[] hinzufügen oder aktualisieren\nmax. 20 Einträge
    end
    STACK-->>BLE: SEARCH_INQ_CMPL_EVT\n_scan_completed = true
    BLE->>UI: devices = move(discovered_ble_devices)
```

**Nachverarbeitung in `scan_bt_screen`:**

- Nur benannte Geräte werden übernommen (Einträge ohne Namen werden herausgefiltert).
- Ergebnisse absteigend nach RSSI sortiert (stärkstes Signal zuerst).
- Das aktuell verbundene Gerät (aus `btBleClient.getCurrentAddress()`) wird immer vorangestellt, auch wenn es im Scan nicht enthalten ist.
- RSSI → Signalprozentsatz: `(rssi + 100) × 1.43`, begrenzt auf [0, 100].

---

## 12. UI-Integration

### `scan_bt_screen` — BLE-Geräteerkennung

- Startet `bt_scan_task`, um `btBleClient.scan()` aufzurufen, ohne LVGL zu blockieren.
- Leitet anhand von `esp3dNetwork.getMode()` an `btBleClient` oder `btSerialClient` weiter.
- Bei der Geräteauswahl: speichert Adresse und Name in NVS über `setCurrentAddress()` / `setCurrentName()` und navigiert anschließend zurück zu den Einstellungen.

### `settings_list_screen` — Forget BT Host

Die Einstellungen-Aktion **Forget BT Host** (wird nur angezeigt, wenn der BLE-Modus aktiv ist):

```cpp
btBleClient.disconnect();
btBleClient.clearTargetDevice();    // clears NVS address + name, disables autoconnect
btBleClient.clearBondedDevices();   // removes all Bluedroid bonding records from NVS
esp3dXsettings.writeString(ESP3DSettingIndex::esp3d_btble_passkey, "");
```

Dadurch kehrt das Handbediengerät in einen sauberen, ungepaarten Zustand zurück — der Benutzer muss beim nächsten Mal erneut scannen und ein Gerät neu auswählen.

---

## 13. Design der Nebenläufigkeit

Drei Mutexe schützen drei unterschiedliche Datenstrukturen in zwei Ausführungskontexten (Netzwerk-Task und BTC-Task):

| Mutex | Schützt | Schreiber | Leser |
|---|---|---|---|
| `_tx_mutex` | TX-Nachrichten-Deque (Basisklasse) | `process()` beliebiger Task | `handle()` Netzwerk-Task |
| `_rx_mutex` | RX-Nachrichten-Deque (Basisklasse) | `pushMsgToRxQueue()` BTC-Task | `handle()` Netzwerk-Task |
| `_rxbuf_mutex` | Akkumulationspuffer `_rxBuffer[]` | `NOTIFY_EVT`-Callback BTC-Task | `handle()` Netzwerk-Task, RX-Flush-Pfad |

**Kritischer Ausführungspfad (BTC-Task → Netzwerk-Task):**

```
NOTIFY_EVT (BTC task)
  → lock _rxbuf_mutex
  → append bytes to _rxBuffer
  → if end-char: lock _rx_mutex → pushMsgToRxQueue → unlock _rx_mutex
  → unlock _rxbuf_mutex

handle() (network task)
  → lock _rxbuf_mutex → check 1500 ms flush → unlock _rxbuf_mutex
  → lock _rx_mutex → popRx → unlock _rx_mutex
  → esp3dCommands.process(msg)
```

**UAF-Prävention:** `end()` ruft `esp_bluedroid_disable()` und `esp_bt_controller_deinit()` synchron auf, bevor irgendein Mutex oder Puffer angefasst wird. Sobald diese Aufrufe zurückkehren, kann der BTC-Task keine Callbacks mehr auslösen, sodass es sicher ist, die Mutexe zu zerstören und `_rxBuffer` freizugeben.

**Re-Entrancy-Schutz in `handle()`:** Nach `esp3dCommands.process(msg)` prüft `handle()` `_started`, bevor es fortfährt. Ein Befehl (z. B. `[ESP110]` zum Ändern des Transportmodus) kann während der Verarbeitung `end()` aufrufen, wodurch der BLE-Stack bereits abgebaut ist. Der Schutz verhindert, dass die anschließende TX-Auffüllung oder die Reconnect-Logik gegen einen zerstörten Stack ausgeführt wird.

---

## 14. Testwerkzeug für Entwickler

Ein Python-Referenzclient steht unter `tools/bt_client/fluidnc_ble.py` zur Verfügung:

```bash
# Connect to a CNC controller by MAC address and send commands interactively
python tools/bt_client/fluidnc_ble.py --address AA:BB:CC:DD:EE:FF
```

```python
class FluidNcBle:
    # BLE GATT client targeting UUID 0xFFF0 — same service as the firmware.
    # Useful for verifying the CNC controller's BLE advertising and
    # GCode command/response behaviour independently of the pendant.
```

Siehe [tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md) für die vollständige Liste der Kommunikationstest-Clients.

---

## 15. Zusammenfassung der Komponenteninteraktion

```mermaid
graph LR
    subgraph "bluetooth_ble-Modul"
        CFG["esp3d_bt_ble_config_t\nbt_ble_def.h"]
        CLIENT["ESP3DBTBleClient\nbtBleClient"]
    end

    subgraph "Kernplattform"
        BASE["ESP3DClient\nBasisklasse"]
        SETTINGS["ESP3DSettings\nNVS"]
        VALUES["ESP3DValues\nbeobachtbar"]
        CMDS["ESP3DCommands"]
    end

    subgraph "CNC-Integration"
        GCODE["ESP3DGCodeHandlerService\ngetInitCommand"]
    end

    subgraph "Netzwerk"
        NET["ESP3DNetwork\nOrchestrator"]
    end

    subgraph "UI"
        SCAN_SCR["scan_bt_screen"]
        SET_SCR["settings_list_screen"]
    end

    subgraph "ESP-IDF"
        BLUEDROID["Bluedroid Stack\nGAP + GATTC"]
    end

    CFG --> CLIENT
    CLIENT --> BASE
    CLIENT --> SETTINGS
    CLIENT --> VALUES
    CLIENT --> GCODE
    CLIENT --> BLUEDROID
    NET --> CLIENT
    SCAN_SCR --> CLIENT
    SET_SCR --> CLIENT
    CLIENT --> CMDS
```

---

## 16. Verwandte Dokumentation

| Thema | Datei |
|---|---|
| Gemeinsames Verbindungsmodell (Statuscodes, Init-Sequenz, alle Transporte) | [architecture/connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) |
| BT Serial (SPP als alternativer Transport) | [bluetooth_serial.md](bluetooth_serial.md) |
| Serieller Transport | [serial_client.md](serial_client.md) |
| Socket-Client-Transport (WiFi TCP) | [socket_client.md](socket_client.md) |
| Netzwerk-Orchestrator (`ESP3DNetwork`) | [network.md](network.md) |
| GCode-Host und Init-Befehl | [architecture/gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) |
| Speicherbeschränkungen (BLE-Modus: ~10 KB freier Heap) | [guides/esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) |
| Kompatibilitätsmatrix der Funktionen (BT- vs. WiFi-Ausschlüsse) | [features/feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) |
| Bausystem und Feature-Flags | [guides/board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md) |
| Kommunikationstest-Tools | [guides/tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md) |
