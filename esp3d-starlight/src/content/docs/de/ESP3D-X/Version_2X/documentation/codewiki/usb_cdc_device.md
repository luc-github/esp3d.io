---
title: "USB-CDC-Gerätemodul"
---

# USB-CDC-Gerätemodul

## Zweck und Umfang des Moduls

Das Modul **USB-CDC-Gerät** lässt einen PC über den nativen USB-Port mit dem Board kommunizieren (nur ESP32-S2 / S3). Das Board ist das USB-**Gerät**: Der PC sieht zwei serielle CDC-ACM-Schnittstellen. Es ist das Gegenteil des Moduls [USB Serial](usb_serial.md), bei dem das Board der USB-**Host** eines USB-Seriell-Chips eines CNC-Controllers ist.

Zwei Ebenen:

| Ebene | Pfad | Rolle |
|---|---|---|
| Treiber | `hardware/drivers_usb_device/usb_cdc_device/` | Alleiniger Eigentümer von TinyUSB (`espressif/esp_tinyusb ^1`): Installation, Deskriptoren, beide CDC-Schnittstellen, RX-Callback, Lesen / Schreiben auf niedriger Ebene |
| Client | `main/modules/usb_cdc_device/` | `ESP3DUsbCdcDeviceClient` (`usbCdcDeviceClient`): ein `ESP3DClient` auf CDC #0 mit eigenem Task |

| CDC-Port | Konstante | Verwendet von |
|---|---|---|
| CDC #0 | `USB_CDC_DEVICE_PORT_COMMAND` | `ESP3DUsbCdcDeviceClient` (diese Seite) |
| CDC #1 | `USB_CDC_DEVICE_PORT_LOG` | Log-Backend 5 (`main/modules/log/usb_cdc/`, siehe [logging_backends](logging_backends.md)) |

Der Client hat zwei Rollen, die über den gewählten CNC-Ausgabe-Client ausgewählt werden:

| Rolle | Wann | Verhalten |
|---|---|---|
| **Befehlskanal** (Standard) | Der Ausgabe-Client ist nicht `usb_cdc_device` | Ein PC-Terminal sendet ESP3D-Befehle und G-Code und erhält die direkten Antworten sowie eine Monitoring-Kopie der `all_clients`-Broadcasts, solange es den Port offen hält (DTR). Gleiches Modell wie der Telnet-Client `socket_server` |
| **CNC-Verbindung** | `[ESP950]USB-CDC` (Ausgabe-Client `usb_cdc_device`) | Der USB-Host ist die Maschinenseite. Gleicher Vertrag wie der Client `usb_serial`: Init-Befehl einmal pro Verbindung, Ping-/Inaktivitätszyklus, Verbindungsstatus, jede G-Code-Zeile in der Warteschlange (kein Verwerfen durch den Observer). Der Host muss DTR setzen |

Feature-Flag: `ESP3D_USB_CDC_DEVICE_FEATURE` (aus der Root-Option `USB_CDC_DEVICE_SERVICE`). Boards, die es heute verwenden: [ESP32-S3-Touch-LCD-1.47](esp32_s3_touch_lcd_1_47.md) und [ESP32-S3-LCD-1.47B](esp32_s3_lcd_1_47b.md).

---

## Architekturübersicht

```mermaid
graph TD
    PC["PC: Terminal oder Host-Software\nzwei CDC-ACM-Ports"]

    subgraph DRV["hardware/drivers_usb_device/usb_cdc_device"]
        TUSB["TinyUSB-Task\nesp_tinyusb"]
        RXCB["usb_cdc_device_rx_cb\nnur Kopie"]
        RING["statischer Stream-Puffer\n1 KB, nur CDC #0"]
        API["usb_cdc_device_read / write\nusb_cdc_device_connected"]
    end

    subgraph CLI["main/modules/usb_cdc_device"]
        TASK["esp3d_usb_cdc_task\nreadData + handle"]
        CLIENT["ESP3DUsbCdcDeviceClient\nRX-/TX-Warteschlangen"]
    end

    LOG["Log-Backend 5\nCDC #1"]
    CMD["esp3dCommands"]
    STREAM["ESP3DXStream\nG-Code-Host"]

    PC <--> TUSB
    TUSB --> RXCB --> RING
    RING --> API
    API --> TASK
    TASK --> CLIENT
    CLIENT -->|"Befehlskanal: Ziel stream"| CMD
    CLIENT -->|"CNC-Verbindung: Ziel all_clients"| STREAM
    CMD -->|"Antworten + Monitoring-Kopien"| CLIENT
    STREAM -->|"G-Code, Rolle CNC-Verbindung"| CLIENT
    CLIENT -->|"writeTxMsg"| API
    LOG --> API
```

---

## Verzeichnisstruktur

```
hardware/drivers_usb_device/usb_cdc_device/
├── CMakeLists.txt          # REQUIRES esp3d_log, PRIV_REQUIRES esp_tinyusb
├── idf_component.yml       # espressif/esp_tinyusb: "^1", idf >= 5.0
├── usb_cdc_device.c
└── usb_cdc_device.h

main/modules/usb_cdc_device/
├── esp3d_usb_cdc_device_client.cpp
└── esp3d_usb_cdc_device_client.h
```

`hardware/drivers_usb_device` wird von der `board_config.cmake` des Boards nur dann zu `EXTRA_COMPONENT_DIRS` hinzugefügt, wenn `USB_CDC_DEVICE_SERVICE=ON` ist; `main/CMakeLists.txt` fügt `modules/usb_cdc_device` unter derselben Option hinzu.

---

## Treiberebene (`usb_cdc_device.c`)

Prüfungen zur Compile-Zeit: `#error` ohne einen USB-OTG-Controller (`SOC_USB_OTG_SUPPORTED`) oder mit `CONFIG_TINYUSB_CDC_COUNT < 2`.

| Funktion | Verhalten |
|---|---|
| `usb_cdc_device_init()` | Idempotent. Erstellt den statischen RX-Stream-Puffer (`USB_CDC_DEVICE_RX_BUFFER_SIZE` 1024 Bytes), installiert TinyUSB mit NULL-Deskriptoren (Kconfig-Standard: Espressif-VID, TinyUSB-PID-Schema, Zeichenketten aus der sdkconfig des Boards), busgespeist, ohne VBUS-Überwachung, und initialisiert anschließend CDC #0 und CDC #1 mit demselben RX-Callback. Wird zur Laufzeit nie wieder deinstalliert |
| `usb_cdc_device_connected(port)` | `tud_ready()` (enumeriert, nicht angehalten) **und** `tud_cdc_n_connected(port)` (DTR gesetzt) |
| `usb_cdc_device_read(port, buf, len, timeout_ms)` | Nur CDC #0: liest den Stream-Puffer und wartet höchstens `timeout_ms` auf das erste Byte. Jeder andere Port gibt 0 zurück |
| `usb_cdc_device_write(port, data, len, timeout_ms)` | Gibt sofort 0 zurück, wenn der Port nicht verbunden ist. Reiht die Daten mit `tinyusb_cdcacm_write_queue()` ein und stößt ein nicht blockierendes `tinyusb_cdcacm_write_flush(itf, 0)` an; ist die TX-FIFO voll, wartet einen Tick und versucht es erneut, bis `timeout_ms` erreicht ist oder die Verbindung getrennt wird. Gibt die eingereihten Bytes zurück (teilweises Schreiben möglich) |
| `usb_cdc_device_rx_overruns()` | Auf CDC #0 verlorene Bytes, weil der Stream-Puffer voll war |

RX-Callback (Kontext des TinyUSB-Tasks): liest 64-Byte-Chunks, bis die Schnittstelle leer ist; CDC-#0-Bytes gehen ohne Blockierung in den Stream-Puffer (der Überschuss wird als Overruns gezählt); die Eingaben von CDC #1 werden ausgelesen und verworfen, damit der Host nie blockiert. Keine Speicherallokierung, kein Blockieren, kein Logging im Callback.

**Besitz des USB-PHY.** Sobald TinyUSB installiert ist, gehört das USB-PHY ihm: USB-Serial-JTAG und der Auto-Reset von esptool entfallen, zum Flashen werden BOOT + RESET benötigt. Daher setzt die `sdkconfig.usb_cdc_device` des Boards `CONFIG_ESP_CONSOLE_SECONDARY_NONE=y` (die primäre Konsole bleibt auf UART0; die Konsole wird niemals auf einen TinyUSB-Port geleitet).

---

## Client-Ebene (`ESP3DUsbCdcDeviceClient`)

### Lifecycle

| Aufrufer | Wann | Aufruf |
|---|---|---|
| `ESP3DX::begin()` (`main/core/esp3d_x.cpp`) | nach `esp3dXstream.begin()`, falls der Client noch nicht gestartet ist | Setzen von `esp3d_usb_cdc_on` auf ON → `usbCdcDeviceClient.begin()`; OFF → nur `usb_cdc_device_init()` (der Log-Port CDC #1 funktioniert weiter). Ein Fehler führt nicht zum Fehlschlag des Bootvorgangs |
| `ESP3DXStream` (`main/modules/gcode_host/esp3d_x_stream.cpp`) | Ausgabeclient ist `usb_cdc_device` | `begin()`, was `[ESP935]` auch sagt; `end()`, wenn sich der Ausgabeclient ändert |
| `[ESP935]ENABLE` | Client nicht gestartet | speichert ON, dann `begin()` |
| `[ESP935]CLOSE` | | `end()`, nachdem die Antwort gesendet wurde (damit ein Terminal am USB-Port selbst sie empfängt) |

`begin()`: zuerst `end()`, `usb_cdc_device_init()`, RX-Warteschlangenlimit 4096 Bytes, RX-/TX-Mutexe, dann der Task `esp3d_usb_cdc_task` (`ESP3D_USB_CDC_DEVICE_TASK_SIZE`, `_PRIORITY`, `_CORE` aus der `tasks_def.h` des Boards: 4096 Bytes, 5, Kern 0 auf den 1,47"-Boards). Jeder Fehlerpfad zerstört, was erstellt wurde.

`end()`: stoppt die Task-Schleife, leert beide Warteschlangen, wartet bis zu 1 s auf das Beenden des Tasks (danach erzwungenes Löschen), zerstört dann die Mutexe. Ein Aufruf aus dem eigenen Task des Clients (ein Befehl, der vom Task selbst verarbeitet wird) wartet nicht: Die Schleife sieht `_isRunning == false` und beendet sich. Der TinyUSB-Treiber bleibt installiert.

### Task-Schleife

```mermaid
flowchart TD
    LOOP["esp3d_usb_cdc_task"] --> RD["readData()"]
    RD --> SES{"connected != _session?"}
    SES -->|ja| SC["sessionChanged()"]
    SES -->|nein| READ
    SC --> READ["usb_cdc_device_read\n64 Bytes, 10 ms warten"]
    READ --> OVR{"neue Überläufe?"}
    OVR -->|ja| LOST["Warnung + esp3d_rx_buffer_lost()"]
    OVR -->|nein| CON
    LOST --> CON{"verbunden?"}
    CON -->|nein| HD
    CON -->|ja| LINE["Zeilen zusammenfügen\nin RX-Queue legen"]
    LINE --> HD["handle()\n1 RX-Nachricht, bis zu 8 TX-Nachrichten\nKeep-Alive der CNC-Verbindung"]
    HD --> LOOP
```

### Zeilenaufbau (`readData()`)

- Statischer Puffer `_line[ESP3D_USB_CDC_DEVICE_RX_BUFFER_SIZE + 1]` (512 auf den 1.47"-Boards): keine Speicherallokierung im RX-Pfad.
- Eine Zeile endet bei `\n` oder `\r` oder wenn der Puffer voll ist. Ein einzelnes Endzeichen (zweiter Teil von `\r\n`, leere Zeile) wird übersprungen.
- Eine unvollständige Zeile ohne Endzeichen wird nach 1500 ms Leerlauf (`RX_FLUSH_TIME_OUT`) weitergereicht, so wie bei telnet.
- **Nur Befehlskanal:** Ein Realtime-Byte (siehe `esp3d_rx_is_line_start_realtime()`: `?` `!` `~` `0x18`, jedes Byte ≥ `0x80`, Zielliste) am **Anfang** einer Zeile wird sofort als Ein-Byte-Realtime-Nachricht mit hoher Priorität weitergereicht (umgeht die Warteschlange des G-Code-Hosts, siehe `docs/architecture/esp3d_message_priority_system.md`). Innerhalb einer Zeile bleibt es Daten (ein Befehl oder Passwort kann `!` oder `?` enthalten). In der Rolle CNC-Verbindung sind diese Bytes Ausgaben des Controllers, niemals Befehle.
- Befehle werden nur innerhalb einer Sitzung akzeptiert (DTR gesetzt).
- Treiber-Überläufe (statischer Ring voll, während der Heap möglicherweise in Ordnung ist) sind Fall B des Overflow-Modells ([esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)): `esp3d_rx_buffer_lost(usb_cdc_device)` verwirft die in der Warteschlange liegenden Befehle dieser Quelle; bei der CNC-Verbindung wird der Fluss zurückgesetzt und die Streams stoppen (eine verlorene Antwort kann ein `ok` sein).

### RX-Nachrichten-Routing (`pushMsgToRxQueue()`)

1. Zulassung bei wenig Speicher (`rxAdmit()`) vor jeder Allokierung: Eine abgelehnte Zeile wird absichtlich verworfen.
2. Authentifizierung (nur wenn `ESP3D_AUTHENTICATION_FEATURE` und nicht `ESP3D_DISABLE_SERIAL_AUTHENTICATION_FEATURE`, nur Befehlskanal): Jede Zeile läuft durch `esp3dCommands.checkCommandChannelLine(_authLevel, ...)`. Ein Gast darf nur ESP-Befehle senden; eine abgelehnte Zeile erhält `error: authentication required, use [ESP500] pwd=<password>`. Die Stufe bleibt bestehen, bis der Port geschlossen wird, `[ESP500]LOGOUT` (`logout()`) erfolgt oder ein falsches Passwort eingegeben wird.
3. Nachrichtenziel: `stream` im Befehlskanal; `all_clients` bei der CNC-Verbindung (Broadcast der Controller-Ausgabe wie beim seriellen Client, damit der G-Code-Host und die Konsolen sie erhalten). Origin `usb_cdc_device`, Typ `unique`.
4. RX-Warteschlange voll: Ältere Nachrichten werden sofort verarbeitet, bis Platz vorhanden ist, danach ein erneuter Versuch; ein letzter Fehlschlag ruft `esp3d_rx_line_lost()` auf.

### TX-Pfad

- `process(msg)`:
  - eine Antwort auf einen auf diesem Port eingegebenen Befehl wird sofort gesendet (`sendOwnAnswer()`), eine lange würde die Warteschlange überlaufen;
  - **CNC-Verbindung**: nach Priorität in die Warteschlange gestellt, niemals wegen der Größe verworfen (die Flusskontrolle des G-Code-Hosts begrenzt das Volumen); ein Fehler der Warteschlange ruft `esp3d_tx_line_lost()` auf;
  - **Befehlskanal, Gast**: nur Antworten aus der Origin `command`, kein Maschinen-Stream und keine andere Monitoring-Kopie;
  - **Befehlskanal**: Monitoring-Kopie wird verworfen, wenn sie das Limit der TX-Warteschlange überschreiten würde (Observer-Policy wie bei telnet), gezählt und höchstens einmal pro Sekunde gemeldet (`USB CDC terminal too slow: N message(s) dropped`).
- `writeTxMsg()`: `usb_cdc_device_write(CDC #0, ..., 100 ms)`. Bei der CNC-Verbindung ruft ein unvollständiger Schreibvorgang (Host liest nicht mehr, Port geschlossen) `esp3d_tx_line_lost()` auf: Fluss zurückgesetzt, Streams gestoppt, niemals eine stillschweigend abgeschnittene G-Code-Zeile.
- `esp3dCommands` (`main/core/esp3d_commands.cpp`): `all_clients`-Broadcasts werden zu diesem Client kopiert, solange ein Terminal verbunden ist, niemals zurück an seine Origin und niemals, wenn `usb_cdc_device` die CNC-Ausgabe ist (die Kopien würden den Controller als G-Code erreichen).

### Sitzungen (`sessionChanged()`)

Eine Änderung von `usb_cdc_device_connected(CDC #0)` (DTR hoch / runter, Ausstecken, Suspend) startet eine saubere Sitzung: unvollständige Zeile verworfen, Authentifizierung zurück auf Gast.

| Rolle | Port geöffnet | Port geschlossen |
|---|---|---|
| Befehlskanal | Begrüßungstext **nur in Dev-Builds** (`ESP3D_LOG`): Die Host-Software, die den Port öffnet, darf keinen unangefragten Text erhalten | TX-Warteschlange geleert |
| CNC-Verbindung | Aktivitäts-Timer zurückgesetzt, Init-Befehl gesendet, `connection_status` = `"C"` (`server_status` wird `"C"`, wenn der Controller auf den Init-Befehl antwortet). Kein Begrüßungstext | TX-Warteschlange geleert, `connection_status` und `server_status` = `"?"` |

### Keep-Alive der CNC-Verbindung (`handle()`, nur Display-Builds)

Dieselben Werte wie beim Client `usb_serial`, denn der USB-Host kann den Port offen halten, während die dahinterliegende Maschine nicht mehr reagiert:

| Konstante | Wert | Aktion |
|---|---|---|
| `CNC_PING_INTERVAL` | 10 s ohne empfangene Daten | `esp3dGcodeHandler.sendPingCommand()` |
| `CNC_INACTIVITY_TIMEOUT` | 30 s ohne empfangene Daten (grblHAL-Homing-Zyklus: Homing-Timeout-Einstellung, falls länger, `gcodeHostService.linkSilenceTimeoutMs()`) | `connection_status` und `server_status` = `"?"`, Init-Befehl erneut aktiviert; die nächsten empfangenen Daten senden ihn erneut |

`sendInitCommand()` schreibt `esp3dGcodeHandler.getInitCommand()` direkt in die TX-Warteschlange (nicht über den Gcode-Host), einmal pro Verbindung; ein leeres Init-Kommando wird übersprungen.

---

## Konfiguration

| Element | Wo | Wert / Regel |
|---|---|---|
| `USB_CDC_DEVICE_SERVICE` | Wurzel-`CMakeLists.txt` | standardmäßig `OFF`; ON in den 1.47"-Board-Varianten |
| Build-Regeln | `cmake/sanity_check.cmake` | nur ESP32-S2 / S3 Ziel; das Board muss es aktivieren (`BOARD_USB_CDC_DEVICE_SUPPORTED`, USB-Stecker an den nativen GPIO19/20 mit freien Pins); exklusiv mit `USB_SERIAL_SERVICE` (Host und Gerät teilen sich einen OTG-Controller); `ESP3D_LOG_BACKEND=5` erfordert es |
| sdkconfig | Board-`sdkconfig.usb_cdc_device` | wird beim ersten Konfigurieren angehängt (Build-Verzeichnis löschen, um zu wechseln); `TINYUSB_CDC_COUNT=2`, CDC-RX-/TX-Puffer 512, Task auf Kern 0, sekundäre Konsole NONE |
| `esp3d_usb_cdc_on` | NVS-Einstellung, Standard `1` (ON) | Befehlskanal beim Booten; `[ESP935]`, auch bearbeitbar mit `[ESP400]` / `[ESP401]` |
| `ESP3D_USB_CDC_DEVICE_RX_BUFFER_SIZE`, `_TASK_SIZE`, `_TASK_PRIORITY`, `_TASK_CORE` | Board-`tasks_def.h` | 512 / 4096 / 5 / 0 auf den 1.47"-Boards |

---

## Befehle und Status

| Befehl / Ausgabe | Wirkung |
|---|---|
| `[ESP935]` | Zeigt `ENABLED` / `DISABLED` und `Connected` / `Not connected` an |
| `[ESP935]ENABLE` | Speichert ON und startet den Client sofort |
| `[ESP935]DISABLE` | Speichert OFF: Der Client bleibt ab dem nächsten Booten gestoppt (der Treiber ist weiterhin für den Log-Port installiert) |
| `[ESP935]CLOSE` | Stoppt den Client bis zum nächsten Booten oder bis `ENABLE` |
| `[ESP950]USB-CDC` | Wählt das USB-CDC-Gerät als CNC-Ausgabe-Client |
| `[ESP420]` | `usb_cdc`: `ON (connected)`, `ON (not connected)` oder `OFF` |
| `[ESP500]LOGOUT` | Ruft `usbCdcDeviceClient.logout()` auf |
| mDNS TXT | `usb-cdc=enabled` (gleicher Slot wie `usb`, siehe [mdns](mdns.md)) |
| Kleine UI | Das Symbol für den Remote-Link zeigt **USB** an, wenn kein WiFi-/BT-Link aktiv ist und ein Terminal verbunden ist (`ESP3DSmallUi`) |

Siehe [esp3d_commands](esp3d_commands.md) für die Befehlsreferenz.

---

## Design-Hinweise

- **Keine Allokierung im RX-Pfad**: Treiberring und Zeilenpuffer sind statisch; nur die `ESP3DMessage` wird allokiert, und das erst nach der Prüfung auf ausreichenden Speicher.
- **Begrenzte Schreibvorgänge**: Ein Terminal, das die Schnittstelle offen hält, ohne zu lesen, blockiert den Client-Task pro Nachricht niemals länger als `TX_TIMEOUT_MS` (100 ms), und pro Schleife werden höchstens 8 TX-Nachrichten gesendet, damit RX weiter bedient wird.
- **1-KB-Treiberring**: fasst mehrere eingegebene oder eingefügte Befehlszeilen. Massenhaftes Gcode-Streaming vom PC ist kein Ziel des Befehlskanals.
- **Globaler Treiber-Lebenszyklus**: TinyUSB wird einmal installiert und bleibt installiert; `end()` stoppt nur den Client.

---

## Verwandte Dokumentation

- [Communication_Transports](Communication_Transports.md) — alle Transports, gemeinsamer Vertrag
- [usb_serial](usb_serial.md) — USB-Host-(OTG)-Transport
- [logging_backends](logging_backends.md) — Log-Backend 5 auf CDC #1
- [Hardware_Peripheral_Drivers](Hardware_Peripheral_Drivers.md) — "Native USB Device"
- [esp32_s3_touch_lcd_1_47](esp32_s3_touch_lcd_1_47.md), [esp32_s3_lcd_1_47b](esp32_s3_lcd_1_47b.md) — Boards, die es verwenden

## Design-Dokumente (Repository)

- [usb_device_cdc_client_study.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/usb_device_cdc_client_study.md)
- [esp3d_x_stream_authentication.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_x_stream_authentication.md)
- [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md)
- [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)
