---
title: "esp3d_core"
---

# esp3d_core

Das Modul `esp3d_core` ist die Basisschicht der ESP3D-X-Firmware. Es umfasst den Bootstrap-Lifecycle der Firmware, alle persistenten Einstellungen, den Nachrichtenbus zwischen den Modulen, den `[ESP...]`-Befehls-Dispatcher, die Hardware-Abstraktionsschicht, LVGL-Anzeigedienstprogramme (einschließlich Bildschirm-Snapshot), einen systemweiten diagnostischen Nachrichtenverlauf und eine Reihe speichersicherer String-Helferfunktionen. Alle anderen Module sind von den hier definierten Diensten abhängig.

---

## Inhaltsverzeichnis

1. [Architekturübersicht](#architekturübersicht)
2. [Komponenten](#komponenten)
   - [ESP3DX — Bootstrap](#esp3dx--bootstrap)
   - [ESP3DSettings — Persistente NVS-Einstellungen](#esp3dsettings--persistente-nvs-einstellungen)
   - [ESP3DJsonSettings — INI-/JSON-Konfig-Parser](#esp3djsonsettings--parser-für-ini-json-konfiguration)
   - [ESP3DClient & ESP3DMessage — Nachrichtenbus](#esp3dclient--esp3dmessage--nachrichtenbus)
   - [ESP3DCommands — Befehls-Dispatcher](#esp3dcommands--befehls-dispatcher)
   - [esp3d_hal / Esp3dTimout — Hardware-Abstraktion](#esp3d_hal--esp3dtimout--hardware-abstraktion)
   - [LVGL-Dienstprogramme — Snapshot & Timer-Steuerung](#lvgl-dienstprogramme--snapshot--und-timer-steuerung)
   - [System-Nachrichtenverlauf](#verlauf-der-systemmeldungen)
   - [esp3d_string — String-Dienstprogramme](#esp3d_string--string-hilfsfunktionen)
3. [Abhängigkeitsdiagramm der Komponenten](#abhängigkeitsgraph-der-komponenten)
4. [Initialisierungsablauf](#initialisierungsablauf)
5. [Datenfluss des Nachrichtenbusses](#datenfluss-des-message-bus)
6. [Ablauf des Einstellungssystems](#ablauf-des-einstellungssystems)
7. [Ablauf der Snapshot-Aufnahme](#ablauf-der-snapshot-aufnahme)
8. [Speicher- und Thread-Sicherheitsbeschränkungen](#einschränkungen-für-speicher-und-thread-sicherheit)
9. [Referenz der Schlüsseltypen](#referenz-der-wichtigsten-typen)
10. [Verwandte Dokumentation](#verwandte-dokumentation)

---

## Architekturübersicht

```mermaid
graph TB
    subgraph esp3d_core["esp3d_core - Kernplattform & Infrastruktur"]
        direction TB
        ESP3DX["ESP3DX\nBootstrap-Lebenszyklus"]
        Settings["ESP3DSettings\nNVS-basierte Einstellungen"]
        JsonSettings["ESP3DJsonSettings\nINI-/JSON-Konfig-Parser"]
        Client["ESP3DClient\nNachrichtenwarteschlangen (RX/TX)"]
        Message["ESP3DMessage\nStruktur als Nachrichtenträger"]
        Commands["ESP3DCommands\nDispatcher für [ESP...]-Befehle"]
        HAL["esp3d_hal\nHAL · Zeitmessung · Esp3dTimout"]
        LvglUtils["esp3d_lvgl\nSnapshot · Timer pausieren/fortsetzen"]
        SysMsg["System-Nachrichtenverlauf\nRing-Puffer + Log-Hook"]
        StringUtils["esp3d_string\nString-Helfer (threadlokal)"]
    end

    entry_point["entry_point\nmain/main.cpp"] -->|"ESP3DX::begin()"| ESP3DX
    ESP3DX --> Settings
    ESP3DX --> Client
    ESP3DX --> Commands

    Commands --> Settings
    Commands --> Client
    Client --> Message

    LvglUtils -->|"Momentaufnahme → SD"| Storage["Speicher & Konfiguration\n(esp3d_sd)"]
    SysMsg -->|"set_value()"| Values["Werte\nESP3DValues"]
    SysMsg -->|"Log-Hook"| Log["esp3d_log"]

    Commands -->|"ESP900/ESP901/..."| CNCModules["CNC-/Transportmodule"]
    Settings -->|"NVS lesen/schreiben"| NVS[("NVS-Flash")]
    JsonSettings -->|"INI-Datei"| FlashFS[("FS / SD flashen")]
```

---

## Komponenten

### ESP3DX — Bootstrap

**Datei:** `main/core/includes/esp3d_x.h`

`ESP3DX` ist der einzige Owner des Lebenszyklus auf oberster Ebene für die gesamte Firmware. Es wird einmal instanziiert (`main/main.cpp → app_main`) und stellt nur zwei Methoden bereit:

| Methode | Beschreibung |
|--------|-------------|
| `begin()` | Initialisiert alle Teilsysteme in Abhängigkeitsreihenfolge (siehe unten) |
| `end()` | Stub, gibt `true` zurück (es wird nichts heruntergefahren) |

Die Klasse ist als `final` markiert — sie soll nicht vererbt werden. Sie dient als Kompositionsroot: Nichts über die interne Startreihenfolge wird an andere Module weitergegeben.

```mermaid
sequenceDiagram
    participant main as app_main
    participant X as ESP3DX
    participant S as ESP3DSettings
    participant V as ESP3DValues
    participant UI as UI (esp3dXui / esp3dSmallUi)
    participant ST as esp3dXstream
    participant N as esp3dXnetwork

    main->>X: begin()
    X->>X: Reset-Grund protokollieren, nvs_flash_init(), board_init()
    X->>S: NVS-Schema überprüfen (bei Ungültigkeit auf Standardwerte zurücksetzen)
    X->>X: optionale Dienste: Sound, Lua, Sensor, serielle USB-Schnittstelle, Kamera
    X->>X: FS + SD flashen, ausstehendes Update erkennen (noch keine Ausführung)
    X->>V: initialize()
    X->>UI: Übersetzungen + UI-Task (oder Small-UI-Dashboard)
    X->>X: Headless- oder UI-gesteuerte Ausführung des Updates, danach Neustart
    X->>ST: begin() - CNC-Ausgabeclient und gcode-Host
    X->>X: USB-CDC-Geräteclient (PC-Befehle, wenn aktiviert)
    X->>N: begin() - WiFi / BT
    X-->>main: Erfolg
```

Hinweise zur aktuellen Reihenfolge:

- Der **Reset-Grund** wird absichtlich auf Error-Ebene geloggt (bei jedem Log-Level sichtbar).
- Bei einem Display wird ein **unerwarteter** Reset-Grund zusätzlich als Fehler in der Historie der Systemmeldungen des Bildschirms eingetragen, `Unexpected reboot: <reason>` (`UIManager::initialize()`), damit er in Produktions-Builds gelesen werden kann, in denen `esp3d_log` nicht kompiliert wird. Normale Starts werden nicht gemeldet: Einschalten, Reset-Pin, `esp_restart()`, Aufwachen aus dem Deep Sleep, USB-/JTAG-Reset (Flashen oder Debug-Tools). Typischer Fall: `BROWNOUT` = Spannungsabfall an der Versorgung (schwacher USB-Hub/Kabel, schwacher Akku), kein Firmware-Fehler.
- Ein ausstehendes Update (Firmware, Konfiguration, Ressourcen, Ressourcen-Patches) wird erst **erkannt**, bevor die UI startet; bei einem Display führt der Update-Bildschirm es aus, nachdem der erste Frame gerendert wurde (`waitFirstFrameRendered()`); ohne Display läuft es nur im Log. Die Small-UI-Stufe hat keinen Update-Bildschirm: Sie zeigt den Fortschritt über die Werte `update_progress` / `update_status`.
- **USB-CDC-Gerät** (`ESP3D_USB_CDC_DEVICE_FEATURE`): wenn es nicht der CNC-Ausgang ist, startet der PC-Befehlsclient auf CDC #0 nach dem Stream; ein Fehler lässt den Boot nicht scheitern. `[ESP935]DISABLE` hält den Client angehalten, aber der Treiber bleibt installiert (der Log-Port auf CDC #1 funktioniert weiter). Wenn es der CNC-Ausgang ist (`[ESP950]USB-CDC`), hat ihn der Stream bereits gestartet.
- `esp3d_heap_milestone()` zeichnet den Heap nach jeder Stufe auf (`after_nvs_board`, `after_fs`, `after_lvgl_ui`, `after_gcode_stream`, `before_network_task`, `boot_complete`).

> Siehe [entry_point.md](entry_point.md) für den Kontext von `app_main`.

---

### ESP3DSettings — persistente NVS-Einstellungen

**Dateien:** `main/core/includes/esp3d_settings.h`

`ESP3DSettings` speichert die gesamte Firmware-Konfiguration im Non-Volatile Storage (NVS) von ESP-IDF. Es ist die **einzige Quelle der Wahrheit** für alle persistenten Zustände — kein anderes Modul schreibt direkt auf NVS.

#### Designprinzipien

- **Typsicherer Zugriff** — separate Lese-/Schreibmethoden pro Typ (`byte`, `uint32`, `string`, `IP`).
- **Threadsichere Schreibvorgänge** — ein `pthread_mutex_t` serialisiert NVS-Schreib- und Commit-Sequenzen sowie `reset()`. Lesevorgänge sind lock-free, da NVS selbst intern threadsicher ist und entweder den alten oder den neuen committed Wert zurückgibt, niemals einen rissigen Wert (torn read).
- **Schema-Versionierung** — `checkSchemaVersion()` erkennt veraltete NVS-Layouts nach einem Firmware-Upgrade und löst ein Zurücksetzen auf die Standardwerte aus. `reset()` selbst schreibt die Schema-Version, sobald die Standardwerte gespeichert sind: ohne dies hätte der nächste Boot Version 0 gesehen (major mismatch) und erneut zurückgesetzt, wodurch jede seit dem ersten Reset geänderte Einstellung verloren ginge (z. B. der beim ersten Boot nach dem Löschen des Flash-Speichers gewählte Output-Client).
- **Validierung** — jeder öffentliche Schreibvorgang wird vor dem Zugriff auf NVS durch eine Validierungsmethode geprüft. Beispiele für build-abhängige Regeln:
  - `esp3d_radio_mode` akzeptiert nur die im Build kompilierten Funkmodi (off, WiFi STA / AP / setup AP, BT serial, BLE); `esp3d_fallback_mode` (WiFi-Builds) akzeptiert nur off, STA, setup AP, limited AP und BT serial;
  - Jog-Schritt-/Vorschublisten (`esp3d_<axis>_jog_steps` / `_jog_feedrates`) akzeptieren neben Zahlen auch die Abschnitts-Tags `mm` / `in` (case-insensitive), siehe [jog_unit_lists.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/jog_unit_lists.md);
  - `esp3d_jog_wheel_sensitivity` (Encoder-Builds, CNC-Ziele) akzeptiert 0–100 (0 = klassischer Schritt-Jog).
- **IP-Einstellungen** — `readUint32()` liest in WiFi-Builds auch `ip_t`-Einstellungen (und gibt bei einem Fehler die Standard-IP zurück); die Settings-API gab für sie früher einen falschen Wert zurück.

#### Index der Einstellungen

Die Einstellungen sind in `ESP3DSettingIndex` enumeriert (generiert aus `.inc`-X-Macro-Dateien). Dadurch bleibt der Header kurz, und board-spezifische Ziel-Einstellungen können das Enum erweitern, ohne gemeinsamen Code zu ändern.

```mermaid
classDiagram
    class ESP3DSettingDescription {
        +ESP3DSettingIndex index
        +const char* nvs_key
        +ESP3DSettingType type
        +uint16_t size
        +const char* default_val
        +const char* ini_section
        +const char* ini_key
    }

    class ESP3DSettings {
        +bool begin()
        +uint8_t readByte(index)
        +uint32_t readUint32(index)
        +const char* readString(index, buf, len)
        +bool writeByte(index, value)
        +bool writeUint32(index, value)
        +bool writeString(index, value)
        +bool isValidStringSetting(value, index)
        +bool reset()
        -pthread_mutex_t _mutex
        -bool writeByte_nolock(index, value)
        -bool writeUint32_nolock(index, value)
    }

    ESP3DSettings --> ESP3DSettingDescription : verwendet Tabelle
    ESP3DSettings --> NVS : lesen/schreiben
```

#### Einstellungstypen

| `ESP3DSettingType` | Speicher | Hinweise |
|--------------------|---------|-------|
| `byte_t`           | 1 Byte  | Enums, Flags |
| `integer_t`        | 4 Bytes | Portnummern, Baudraten |
| `string_t`         | variabel| SSIDs, Hostnamen, Passwörter |
| `ip_t`             | 4 Bytes | IP gespeichert als `uint32_t` |
| `float_t`          | ≤15 Zeichen | Gespeichert als ASCII-Zeichenkette |
| `mask` / `bitsfield` | variabel | Funktions-Flags |

#### Globale Instanz

```cpp
extern ESP3DSettings esp3dXsettings;
```

---

### ESP3DJsonSettings — Parser für INI-/JSON-Konfiguration

**Datei:** `main/core/includes/esp3d_json_settings.h`

`ESP3DJsonSettings` liest und schreibt Abschnitt-/Schlüssel-Werte aus Konfigurationsdateien im INI-Stil (gespeichert im Flash-Speicher oder auf der SD-Karte). Es wird vom **Update-Service** verwendet, um Einstellungen aus einer vom Benutzer bereitgestellten Konfigurationsdatei ohne vollständiges Flashen zu übernehmen.

| Methode | Beschreibung |
|--------|-------------|
| `readString(section, key)` | Gibt den Zeichenkettenwert für `[section] key =` zurück |
| `writeString(section, key, value)` | Speichert einen Wert dauerhaft in der Datei |

Ein `pthread_mutex_t` schützt den internen Parser-Zustand (`_value`, `_valueIndex`) über die gesamte Dauer von `readString` und `writeString` — das Mutex muss während des Durcharbeitens der Datei gehalten werden, da sonst zwei Tasks den gemeinsamen Parser-Zustand beschädigen könnten.

`ESP3DParseError` meldet strukturierte Fehlergründe an die Aufrufer zurück anstelle eines einfachen booleschen Werts.

```cpp
extern ESP3DJsonSettings esp3dXJsonSettings;
```

> Verwandt: [Modul für Speicherung & Konfiguration](Storage_and_Configuration.md) (Der Update-Service verwendet dies, um INI-Patches von der SD-Karte anzuwenden).

---

### ESP3DClient & ESP3DMessage — Nachrichtenbus

**Datei:** `main/core/includes/esp3d_client.h`

Diese beiden Typen sind das Rückgrat der gesamten modulübergreifenden Kommunikation in der Firmware. Jeder Transport (Serial, BT, USB, Socket, WebSocket) und jeder Service, der Daten erzeugt oder verbraucht, erbt von `ESP3DClient`.

#### ESP3DMessage

Ein einzelnes Paket, das Daten transportiert und zwischen Komponenten übergeben wird:

```cpp
struct ESP3DMessage {
    uint8_t*                 data;
    size_t                   size;
    ESP3DClientType          origin;       // Sender identity
    ESP3DClientType          target;       // Intended receiver
    ESP3DAuthenticationLevel authentication_level;
    ESP3DRequest             request_id;   // HTTP request handle or numeric ID
    ESP3DMessageType         type;         // head | core | tail | unique
    ESP3DMessagePriority     priority;     // normal → back of queue; high → front
};
```

- `origin` / `target` verwenden `ESP3DClientType` (ein Enum mit allen Transport-/Service-Typen).
- `type` unterstützt mehrteiliges Streaming: `head` eröffnet eine Antwort, `core` trägt Nutzlast-Chunks, `tail` schließt sie ab, `unique` ist eine eigenständige Nachricht.
- **Priorität**: Nachrichten mit `high` werden über `addFrontTxData()` an den **Anfang** der TX-Warteschlange gehängt und dadurch sofort vor den in der Warteschlange stehenden normalen Nachrichten verarbeitet.

#### ESP3DClient

Ein bidirektionaler Verwalter von Warteschlangen. Jede konkrete Transportimplementierung leitet von ihm ab:

```mermaid
classDiagram
    class ESP3DClient {
        +bool addRxData(msg)
        +bool addTxData(msg)
        +bool addFrontTxData(msg)
        +bool enqueueTxByPriority(msg)
        +ESP3DMessage* popRx()
        +ESP3DMessage* popTx()
        +bool clearRxQueue()
        +bool clearTxQueue()
        +size_t getRxMsgsCount()
        +size_t getTxMsgsCount()
        +static ESP3DMessage* newMsg(...)
        +static void deleteMsg(msg)
        +static ESP3DMessage* copyMsg(msg)
        -deque~ESP3DMessage*~ _rx_queue
        -deque~ESP3DMessage*~ _tx_queue
        -pthread_mutex_t* _rx_mutex
        -pthread_mutex_t* _tx_mutex
        -size_t _rx_max_size
        -size_t _tx_max_size
    }

    class ESP3DSerialClient { }
    class ESP3DBTSerialClient { }
    class ESP3DSocketClient { }
    class ESP3DWebsocketClient { }

    ESP3DClient <|-- ESP3DSerialClient
    ESP3DClient <|-- ESP3DBTSerialClient
    ESP3DClient <|-- ESP3DSocketClient
    ESP3DClient <|-- ESP3DWebsocketClient
```

> Siehe [Communication_Transports.md](Communication_Transports.md) für Transportimplementierungen.

#### Warteschlangen-Disziplin

```mermaid
flowchart LR
    Producer -->|"normale Priorität"| BackOfQueue["TX-Warteschlange\n(hinten)"]
    Producer -->|"hohe Priorität"| FrontOfQueue["TX-Warteschlange\n(vorne)"]
    FrontOfQueue --> Dispatcher
    BackOfQueue --> Dispatcher
    Dispatcher -->|"popTx()"| Transport
```

- Die maximalen Warteschlangengrößen werden pro Client mit `setRxMaxSize()` / `setTxMaxSize()` festgelegt (standardmäßig 1024 Bytes).
- `purgeRxByOrigin()` / `purgeTxByOrigin()` ermöglichen eine gezielte Entfernung von Einträgen, wenn ein Transport getrennt wird.
- `addRxData()` / `addTxData()` fangen `std::bad_alloc` aus dem Deque ab und protokollieren den gesamten freien Speicher + den größten Block.

#### Absicherung bei wenig Speicher

Jeder Transport ruft `ESP3DClient::rxAdmit(origin, data, size)` in seiner `pushMsgToRxQueue()` auf, **vor jeder Allokation**. Schwellwerte (`main/core/esp3d_client.cpp`): Reserve 6144 B frei / 2048 B größter Block; harte Untergrenze für die CNC-Verbindung 3072 / 1024 B.

| Ursprung | Heap über der Reserve | Unter der Reserve | Unter der harten CNC-Grenze |
|---|---|---|---|
| CNC-Verbindung (Ausgabe-Client) | zugelassen | nur wichtige Zeilen (`ok`, `error`, `ALARM:`, `Grbl…`-Banner, `<…>`-Statusmeldungen) werden zugelassen; Echos, `[MSG:…]`, `[GC:…]` werden übersprungen | auch wichtige Zeilen abgelehnt: Speichersättigung (Overflow) |
| Jede andere Eingabe | zugelassen | abgelehnt; innerhalb eines Bursts (eine weitere Zeile < 500 ms zuvor) oder die 3. Ablehnung innerhalb von 1 s → Overflow, sonst wird nur diese Zeile verworfen (isoliertes Verwerfen) | — |

Ein Overflow (`esp3d_rx_overflow_raise()`) **schließt die Eingabe**: Jede Eingabe außer der CNC-Verbindung wird abgelehnt, bis ein Neustart / Recover (`esp3d_rx_input_reopen()`) erfolgt, mit Ausnahme einzelner Safety-Realtime-Befehle (`! ~ ? 0x18 0x85`, `esp3d_rx_is_safety_realtime()`). Dieselbe Datei enthält die anderen allokarationsfreien Flags für verlorene Zeilen, die von der Gcode-Host-Aufgabe gelesen werden: `esp3d_rx_line_lost()` / `esp3d_rx_buffer_lost()` (Zeile nach der Zulassung verloren, pro Ursprung), `esp3d_tx_line_lost()` (Zeile für den Controller nicht gesendet). Host-Reaktionen: [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md) "Lost Lines, Input Overflow and Resets"; Design: [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) §3.

---

### ESP3DCommands — Befehls-Dispatcher

**Datei:** `main/core/includes/esp3d_commands.h`

`ESP3DCommands` parst und leitet `[ESPNNN]`-Befehle weiter, die von einem beliebigen Transport empfangen werden. Es ist der einheitliche Einstiegspunkt für die gesamte Firmware-Konfiguration und -Steuerung über den ESP3D-Befehlssatz.

#### Weiterleitungsablauf

```mermaid
flowchart TD
    RX["Eingehende ESP3DMessage\naus einem beliebigen Transport"] --> Check{"is_esp_command()"}
    Check -->|"Nein"| GCode["Weiterleitung an GCode-Host"]
    Check -->|"Ja"| Auth{"Überprüfung\nder Authentifizierungsstufe"}
    Auth -->|"Fehler"| AuthErr["dispatchAuthenticationError()"]
    Auth -->|"Erfolg"| Exec["execute_internal_command(cmd, pos, msg)"]
    Exec --> Handler["ESP0 … ESP950\nspezifischer Handler"]
    Handler --> Dispatch["dispatch() → TX-Warteschlange des Zielclients"]
```

- `is_esp_command()` durchsucht den Nachrichtenpuffer nach dem Präfix `[ESP`.
- `get_param()` / `hasTag()` extrahieren benannte Parameter aus dem Befehlsstring.
- `dispatch()` ist überladen, um rohe Puffer, C-Strings oder eine vollständige `ESP3DMessage*` zu akzeptieren.
- `dispatchAnswer()` formatiert Antwortnachrichten als JSON oder als reinen Text.
- `_lastESP3DCmdOrigin` verschluckt das abschließende `\n`/`\r` **nur auf demselben Transportweg**, der den Befehl gesendet hat — so wird verhindert, dass ein überflüssiges Zeilenende auf der seriellen Schnittstelle stillschweigend verworfen wird, weil ein BT-Befehl vorlag.
- `checkCommandChannelLine(level, msg, size)` (Builds mit Authentifizierung) schränkt die Befehlskanäle ein, die keinen Sitzungsdatensatz besitzen — die UART0-Konsole und der USB-CDC-Geräteclient behalten ihren eigenen `level`. Ein `pwd=` auf einem ESP-Befehl setzt den Level (ein falsches Passwort ergibt Gast); in einer anderen Zeile kann er nur einen Gast anmelden. Die Zeile wird abgelehnt, wenn der Level Gast ist und es sich nicht um einen ESP-Befehl handelt. Siehe [esp3d_x_stream_authentication.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_x_stream_authentication.md) §2.2.
- **Serielle Debug-Echoausgabe** der CNC-Zeilen (wenn seriell nicht der Ausgabeclient ist): Statusberichte `<…>` vom Socket-/WebSocket-Client werden nicht ausgegeben (sie kommen alle ~200 ms), außer der Antwort auf ein `?`, das innerhalb der letzten Sekunde auf der seriellen Konsole eingegeben wurde; ein bloßes Zeilenende wird nur übersprungen, wenn es auf eine übersprungene Zeile folgt (FluidNC sendet `\r\n`, das durch den Transportweg in zwei Teile geteilt wird).
- `ESP3DClientType::usb_cdc_device` (18) ist der native USB-CDC-Geräteclient (`ESP3D_USB_CDC_DEVICE_FEATURE`): `dispatch()` leitet an `usbCdcDeviceClient.process()` weiter und lehnt die Nachricht ab, wenn der Client nicht gestartet ist.

#### Übersicht der Befehlsbereiche

| Bereich | Gebiet |
|-------|------|
| ESP0 | Hilfe / Befehlsliste |
| ESP100–ESP115 | Einrichtung von Funk und Netzwerk (STA / AP, IP, Hostname, Funkmodus, `[ESP109]` STA-Wiedereintritt aus dem Setup-Fallback) |
| ESP120–ESP135 | HTTP, Socketserver, CNC-over-IP-Client (TCP-Socket / WebSocket) |
| ESP140 | Zeit / NTP |
| ESP160–ESP190 | WebSocket-Server, Kamera, WebDAV |
| ESP200–ESP216 | SD-Karte, Sensor, Statusausgabe des Bildschirms, Display-Snapshot |
| ESP250–ESP290 | Ton, Helligkeit, Ausrichtung, Design, Verzögerung |
| ESP300–ESP301 | Lua-Skripte (Ausführen, Status / Steuerung) |
| ESP400–ESP460 | Einstellungen, AP-Scan, Status (`[ESP420]`, inkl. Build-Variante), LVGL-Speicherpool, `[ESP444]` RESET / RESTART / FACTORY (Boot in die Factory-App), ESP3D- und CNC-over-IP-Erkennung (mDNS), Sprache der UI |
| ESP500–ESP555 | Authentifizierung / Passwörter |
| ESP600–ESP610 | Push-Benachrichtigungen |
| ESP700–ESP800 | Flash-/SD-/globale Dateisysteme, Datei-Streaming und die zugehörigen Skripte, Firmware-Version |
| ESP900–ESP950 | Seriell und USB-seriell, Summer, native USB-CDC-Geräteclient (`[ESP935]`), Standard-Ausgabeclient (`[ESP950]`, inkl. `USB-OTG` / `USB-CDC`) |

> Die einzelnen Befehlsimplementierungen befinden sich in [esp3d_commands.md](esp3d_commands.md).

#### Globale Instanz

```cpp
extern ESP3DCommands esp3dCommands;
```

### esp3d_hal / Esp3dTimout — Hardware-Abstraktion

**Datei:** `main/core/includes/esp3d_hal.h`

Der Namespace `esp3d_hal` kapselt die FreeRTOS-Timing-Primitiven, damit der Rest der Firmware die Tick-APIs von ESP-IDF nicht direkt aufruft.

| Funktion / Klasse | Beschreibung |
|-----------------|-------------|
| `esp3d_hal::millis()` | Millisekunden seit dem Booten (`int64_t`) |
| `esp3d_hal::micros()` | Mikrosekunden seit dem Booten (`int64_t`) |
| `esp3d_hal::seconds()` | Sekunden seit dem Booten (`int64_t`) |
| `esp3d_hal::getEfuseMac()` | Eindeutige 64-Bit-Chip-MAC-Adresse |
| `esp3d_hal::wait(ms)` | Blockierende Verzögerung — Minimum `ESP3D_MINIMAL_WAIT` (10 ms = 1 FreeRTOS-Tick bei 100 Hz). `wait(0)` = reines `taskYIELD()`. Ein Wert unter einem Tick ist nur ein Yield und protokolliert einen Fehler (Tripwire) |
| `esp3d_hal::resetReason()` | Lesbarer Grund des letzten Resets (Einschalten, externes Pin, Software-Neustart, PANIC, Interrupt-/Task-/sonstiger Watchdog, Deep Sleep, BROWNOUT, SDIO). Wird beim Booten protokolliert und von der Debug-Ausgabe `[ESP420]` gemeldet, um ein Kabel-/Versorgungsproblem von einem Absturz oder einem Watchdog zu unterscheiden |
| `Esp3dTimout` | RAII-Timeout-Objekt |

#### `Esp3dTimout`

```cpp
class Esp3dTimout final {
public:
    Esp3dTimout(int64_t timeout);   // timeout in milliseconds
    bool isTimeout();               // true if elapsed > timeout
    void reset();                   // restart the timer
};
```

**Typische Verwendung:**

```cpp
Esp3dTimout t(5000); // 5-second timeout
while (!t.isTimeout()) {
    if (done()) { break; }
    esp3d_hal::wait(ESP3D_MINIMAL_WAIT);
}
```

#### Wartekonstanten

| Konstante | Wert | Bedeutung |
|----------|-------|---------|
| `ESP3D_MINIMAL_WAIT` | 10 ms | Kürzester tatsächlicher Sleep (1 FreeRTOS-Tick) |
| `ESP3D_ONLY_YIELD` | 0 ms | Reines Yield — keine Verzögerung, kein IDLE-Feed |

---

### LVGL-Dienstprogramme — Snapshot- und Timer-Steuerung

**Dateien:** `main/core/esp3d_lvgl.cpp`, `main/core/includes/esp3d_lvgl.h`

Diese Dienstprogramme verbinden die LVGL-Anzeigeengine mit dem restlichen Teil der Firmware und decken zwei spezielle Anforderungen ab: **das Anhalten aller LVGL-Timer** vor einem Screenshot und **das Erfassen eines Vollbild-Snapshots** in eine Datei auf der SD-Karte.

> ⚠️ Alle LVGL-Vorgänge laufen auf **Core 1** im LVGL-Task. Diese Dienstprogramme dürfen niemals aus einer ISR mit hoher Frequenz oder aus einem Nicht-LVGL-Task ohne ordnungsgemäße Synchronisierung aufgerufen werden.

#### Timer-Verwaltung

| Funktion | Beschreibung |
|----------|-------------|
| `lv_timer_pause_all()` | Durchläuft alle aktiven LVGL-Timer und hält jeden an; speichert ihre Handles (bis zu `MAX_TRACKED_TIMERS = 32`). Idempotent — Aufruf auch bei bereits angehaltenen Timern sicher. |
| `lv_timer_resume_all()` | Setzt nur die Timer fort, die vom vorherigen Aufruf angehalten wurden; prüft jeden Handle mit `lv_timer_is_valid()` vor dem Fortsetzen. |
| `lv_timer_is_valid(timer)` | Durchsucht die LVGL-Timer-Liste, um zu prüfen, ob ein Handle noch existiert. |

#### Snapshot-Funktion (`ESP3D_SNAPSHOT_FEATURE`)

Eine mutex-geschützte Zustandsmaschine erfasst jeden Pixel des LVGL-Flush-Callbacks in einer Binärdatei auf der SD-Karte:

```mermaid
stateDiagram-v2
    [*] --> Uninitialised
    Uninitialised --> Ready: esp3d_snapshot_init()
    Ready --> Capturing: esp3d_snapshot(filename)
    Capturing --> Ready: Erfassung abgeschlossen / Fehler / Abbruch
    Ready --> [*]: esp3d_snapshot_deinit()

    state Capturing {
        [*] --> Phase1_Prepare: SD-Datei öffnen, Header schreiben
        Phase1_Prepare --> Phase2_Config: expected_pixels festlegen, ongoing=true
        Phase2_Config --> Phase3_Capture: lv_obj_invalidate + lv_refr_now
        Phase3_Capture --> Phase4_Finalise: alle Pixel erfasst oder Zeitüberschreitung (5 s)
        Phase4_Finalise --> [*]: Datei schließen, Zustand zurücksetzen
    }
```

**Dateiformat (`raw_header_t`):**

```c
typedef struct {
    char     signature[4];  // "E3D\0"
    uint32_t width;         // horizontal resolution
    uint32_t height;        // vertical resolution
    uint32_t format;        // 0 = RGB565, 1 = RGB888
    uint32_t reserved;
} __attribute__((packed)) raw_header_t;
```

Auf den Header folgen die Pixeldaten als rohe gepackte Pixel (2 Bytes/Pixel für RGB565, 4 Bytes/Pixel für RGB888). Die Konverter-Tools in `tools/images_converter/` können daraus ein PNG erstellen.

> **Bekannte LVGL-Eigenheit:** Mit dem ILI9341-Treiber bei `LV_COLOR_DEPTH == 16` meldet `sizeof(lv_color_t)` 3 Bytes (falsch). Der Snapshot-Code erzwingt `bytes_per_pixel = 2` für RGB565. Bei jedem LVGL-Upgrade erneut prüfen.

| API | Beschreibung |
|-----|-------------|
| `esp3d_snapshot_init()` | Einmalige Mutex-Erstellung |
| `esp3d_snapshot(filename)` | Aufnahme auslösen; blockiert, bis sie abgeschlossen ist oder ein Timeout eintritt |
| `esp3d_snapshot_is_active()` | Abfrage aus anderen Tasks |
| `esp3d_snapshot_abort()` | Eine laufende Aufnahme abbrechen |
| `esp3d_snapshot_deinit()` | Mutex freigeben |
| `esp3d_snapshot_estimate_size()` | Erwartete Dateigröße vor der Aufnahme berechnen |

---

### Verlauf der Systemmeldungen

**Dateien:** `main/core/esp3d_system_message_history.cpp`, `main/core/includes/esp3d_system_message_history.h`

Ein threadsicherer Ringpuffer (max. 20 Einträge) mit diagnostischen Meldungen des CNC-Handbediengeräts — getrennt von den Meldungen der CNC-Firmware. Die Weboberfläche verwendet ihn, um Startwarnungen, Fehler beim Laden von Ressourcen und Fehler bei der Design-Anpassung anzuzeigen.

#### Meldungstypen

```cpp
enum class ESP3DSystemMessageType : uint8_t {
    info    = 0,
    warning = 1,
    error   = 2
};

struct ESP3DSystemMessage {
    ESP3DSystemMessageType type;
    std::string content;
};
```

#### API

| Funktion | Beschreibung |
|----------|-------------|
| `esp3d_system_message_add(type, content)` | An den Ringpuffer anhängen; benachrichtigt die Weboberfläche über `ESP3DValues` |
| `esp3d_system_message_clear()` | Puffer leeren; Wert der Weboberfläche löschen |
| `esp3d_system_message_get_history()` | Gibt eine **Snapshot-Kopie** unter Sperre zurück — die aktive deque niemals direkt durchlaufen |
| `esp3d_system_message_hook_log_errors()` | Registriert einen `esp3d_log`-Hook: Jeder Aufruf von `esp3d_log_e()` irgendwo in der Firmware wird automatisch hierher als `error`-Meldung weitergeleitet |

Allokationsfehler werden abgefangen: `std::bad_alloc` bei `push_back` oder bei der Snapshot-Kopie wird abgefangen und nur gezählt (`s_drop_count`). Der Add-Pfad protokolliert selbst nichts — er läuft aus dem Log-Error-Hook, während das Log-Mutex gehalten wird, ein Aufruf von `esp3d_log` dort würde also einen Selbst-Deadlock verursachen.

#### Integration mit ESP3DValues

Jede Operation `add` / `clear` ruft auf:

```cpp
esp3dXValues.set_value(ESP3DValuesIndex::local_message_history, content);
```

Dies löst jeden Subscriber der Benutzeroberfläche aus (z. B. die Statusansicht der Firmware), ohne dass abgefragt werden muss. Das Mutex, das den Ringpuffer schützt, wird während des Aufrufs von `set_value()` **niemals gehalten** — das Values-System besitzt eine eigene Sperre, und verschachteltes Sperren würde zu einem Deadlock führen.

```mermaid
flowchart LR
    AnyModule -->|"esp3d_log_e(...)"| LogEngine["esp3d_log"]
    LogEngine -->|"onLogHook(ERROR, msg)"| SysHistory["Verlauf der Systemmeldungen\n(Ringpuffer, max. 20)"]
    SysHistory -->|"set_value(local_message_history)"| Values["ESP3DValues\n(beobachtbar)"]
    Values -->|"Callback des Empfängers"| UIScreen["Ansicht des Firmware-Status\n/ beliebiger Empfänger"]
```

> Siehe [esp3d_log.md](esp3d_log.md) für die API zur Registrierung von Hooks. Siehe [values.md](values.md) für das beobachtbare System.

---

### esp3d_string — String-Hilfsfunktionen

**Datei:** `main/core/esp3d_string.cpp`

Eine Sammlung von Hilfsfunktionen, die in der gesamten Firmware zur Formatierung und Bearbeitung von Strings verwendet wird. Alle Funktionen, die Pointer zurückgeben, verwenden **`thread_local` statische Puffer** — die zurückgegebenen Pointer bleiben gültig, bis dieselbe Funktion **aus demselben Thread** erneut aufgerufen wird. Speichern Sie diese Pointer niemals über Tasks hinweg oder über einen zweiten Aufruf hinaus.

#### Funktionen

| Funktion | Beschreibung |
|----------|-------------|
| `set_precision(str, precision)` | Formatiert einen Float-String auf `N` Nachkommastellen |
| `str_replace(str, old, new)` | Ersetzt alle Vorkommen einer Teilzeichenkette |
| `str_trim(str)` | Entfernt führende und nachfolgende Leerzeichen |
| `str_toUpperCase(str*)` | In-Place-Uppercase (`std::string`) |
| `str_toLowerCase(str*)` | In-Place-Lowercase (`std::string`) |
| `formatBytes(bytes)` | Lesbarer Größentext (`B`, `KB`, `MB`, `GB`) |
| `urlDecode(text)` | Dekodiert einen URL-String (Prozent-Dekodierung) |
| `urlEncode(text)` | Kodiert einen URL-String (Prozent-Kodierung) |
| `endsWith(str, endpart)` | Prüfung auf ein Suffix |
| `startsWith(str, startPart)` | Prüfung auf ein Präfix |
| `getContentType(filename)` | Ordnet einer Dateiendung den MIME-Typ zu |
| `find(str, sub, start)` | Vorwärtssuche einer Teilzeichenkette |
| `rfind(str, sub, start)` | Rückwärtssuche einer Teilzeichenkette |
| `getPathFromString(str)` | Extrahiert den Verzeichnispfad (entfernt den Dateinamen) |
| `getFilenameFromString(str)` | Extrahiert den Dateinamen (behandelt ein abschließendes `/`) |
| `getTimeString(time, isGMT)` | Formatiert `time_t` als RFC 1123 (GMT) oder ISO 8601 (lokal) |
| `generateUUID(seed)` | Erzeugt eine pseudozufällige UUID mit 36 Zeichen |
| `expandString(s, formatspace)` | Erweitert die Makros `%ESP_IP%`, `%ESP_NAME%`, `%ESP_DATETIME%` |
| `char_toUpperCase(char*)` | In-Place-Uppercase (C-String) |

#### Modell der Thread-Sicherheit

```mermaid
flowchart TD
    TaskA["Task A\nRuft str_trim() auf"] --> TLSA["thread_local-Puffer A"]
    TaskB["Task B\nRuft str_trim() auf"] --> TLSB["thread_local-Puffer B"]
    TLSA -.->|"Unabhängig"| TLSB
```

Jeder FreeRTOS-Task besitzt eine eigene Kopie jedes `thread_local`-Puffers. Zwei Tasks können dieselbe Hilfsfunktion gleichzeitig aufrufen, ohne dass es zu Race Conditions kommt. Innerhalb eines Tasks **überschreibt** ein zweiter Aufruf das vorherige Ergebnis.

> ⚠️ Operationen auf `std::string` in diesen Hilfsfunktionen können bei erschöpftem Heap `std::bad_alloc` auslösen. Alle Funktionen fangen das ab und geben einen sicheren Ersatzwert zurück (in der Regel die ursprüngliche Eingabe), in Übereinstimmung mit den [Speicherbeschränkungen](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) des Projekts.

---

## Abhängigkeitsgraph der Komponenten

```mermaid
graph TD
    ESP3DX --> ESP3DSettings
    ESP3DX --> ESP3DClient
    ESP3DX --> ESP3DCommands
    ESP3DX --> LvglUtils["esp3d_lvgl-Dienstprogramme"]
    ESP3DX --> SysMsg["Verlauf der Systemmeldungen"]

    ESP3DCommands --> ESP3DSettings
    ESP3DCommands --> ESP3DClient
    ESP3DCommands --> StringUtils["esp3d_string"]

    ESP3DClient --> ESP3DMessage

    SysMsg --> Values["ESP3DValues\n(Values-Modul)"]
    SysMsg --> LogEngine["esp3d_log"]

    LvglUtils --> HAL["esp3d_hal"]
    LvglUtils --> SDCard["esp3d_sd\n(Snapshot-Schreiben)"]

    ESP3DJsonSettings --> FlashFS["Flash FS"]
    ESP3DSettings --> NVS[("NVS Flash")]

    StringUtils --> HAL
    StringUtils -.->|"optional"| WiFi["ESP3DWifiClient\n(IP/Hostname erweitern)"]
    StringUtils -.->|"optional"| Time["TimeService\n(datetime erweitern)"]

    subgraph External
        NVS
        FlashFS
        SDCard
        Values
        LogEngine
        WiFi
        Time
    end
```

---

## Initialisierungsablauf

```mermaid
sequenceDiagram
    participant main as app_main
    participant X as ESP3DX::begin()
    participant S as ESP3DSettings
    participant J as ESP3DJsonSettings
    participant V as ESP3DValues
    participant C as ESP3DCommands
    participant T as Transports
    participant UI as LVGL / UIManager
    participant H as System-Meldungsverlauf

    main->>X: begin()
    X->>S: isValidSettingsNvs() / checkSchemaVersion()
    alt Schema ungültig oder erster Boot
        S->>S: reset() → alle Standardwerte + Schema-Version schreiben
    end
    X->>J: (bereit - Lazy-Init bei erster Verwendung)
    X->>V: Wertspeicher initialisieren
    X->>UI: LVGL-Task starten (Core 1)
    UI->>H: esp3d_system_message_hook_log_errors() (in UIManager::initialize)
    X->>T: esp3dXstream.begin() - Ausgabeclient + Gcode-Host
    X->>T: esp3dXnetwork.begin() - WiFi-/BT-Transporte
    X-->>main: Erfolg
```

`ESP3DCommands` ist eine globale Instanz ohne expliziten Startschritt. Die vollständige Reihenfolge inklusive der optionalen Dienste finden Sie in [ESP3DX — Bootstrap](#esp3dx--bootstrap).

---

## Datenfluss des Message Bus

```mermaid
flowchart TD
    Serial["Serieller RX-Task\n(Core 0)"] -->|"ESP3DMessage*"| SerialClient["ESP3DSerialClient\nRX-Warteschlange"]
    BT["BT-Serieller RX-Task\n(Core 0)"] -->|"ESP3DMessage*"| BTClient["ESP3DBTSerialClient\nRX-Warteschlange"]
    HTTP["HTTP-Handler\n(httpd-Task)"] -->|"ESP3DMessage*"| Commands

    SerialClient -->|"popRx()"| Commands["ESP3DCommands::process()"]
    BTClient -->|"popRx()"| Commands

    Commands -->|"is_esp_command → ausführen"| Handler["ESPxxx-Handler"]
    Commands -->|"kein ESP-Befehl → weiterleiten"| GCodeHost["GCode-Host-Dienst"]

    Handler -->|"dispatch() → normale Priorität"| TargetTX["Zielclient\nTX-Warteschlange (hinten)"]
    Handler -->|"dispatch() → hohe Priorität"| TargetTXFront["Zielclient\nTX-Warteschlange (vorn)"]

    TargetTX --> TX["Transport-TX-Task\n→ physischer Ausgang"]
    TargetTXFront --> TX
```

---

## Ablauf des Einstellungssystems

```mermaid
flowchart TD
    Boot["Boot / ESP3DX::begin()"] -->|"isValidSettingsNvs()"| NVS[("NVS-Flash")]
    NVS -->|"Schema OK"| Ready["Einstellungen bereit"]
    NVS -->|"Schema stimmt nicht überein\noder fehlt"| Reset["reset()\nalle Standardwerte schreiben"]
    Reset --> NVS

    UIScreen["LVGL-Einstellungsansicht"] -->|"[ESP401] key=... val=..."| Commands["ESP3DCommands\nESP401-Handler"]
    Commands -->|"isValidXxxSetting()"| Validate{"Gültig?"}
    Validate -->|"Nein"| ErrResp["Fehlerantwort"]
    Validate -->|"Ja"| Write["writeXxx(index, value)"]
    Write -->|"Mutex sperren → nvs_set + nvs_commit → Mutex entsperren"| NVS

    SD["SD-Update-Datei\n(esp3d.ini)"] -->|"INI parsen"| JsonSettings["ESP3DJsonSettings"]
    JsonSettings -->|"findSettingByIni(section, key)"| Settings["ESP3DSettings"]
    Settings -->|"writeXxx()"| NVS
```

---

## Ablauf der Snapshot-Aufnahme

```mermaid
sequenceDiagram
    participant CMD as ESP216-Handler
    participant Snap as esp3d_snapshot()
    participant LVGL as LVGL-Flush-Callback
    participant SD as SD-Karte

    CMD->>Snap: esp3d_snapshot("/sd/snap.raw")
    Snap->>Snap: Mutex sperren
    Snap->>SD: Datei öffnen, raw_header_t schreiben
    Snap->>Snap: ongoing=true setzen, Mutex freigeben
    Snap->>LVGL: lv_obj_invalidate + lv_refr_now
    loop Jeder Flush-Aufruf (Pixelzeilen)
        LVGL->>SD: fwrite Pixeldaten
        LVGL->>Snap: captured_pixels erhöhen
    end
    Snap->>Snap: abfragen, bis captured_pixels == expected (Timeout 5 s)
    Snap->>Snap: Mutex sperren, ongoing=false
    Snap->>SD: fclose
    Snap->>Snap: Mutex freigeben
    Snap-->>CMD: true (Erfolg) / false (Fehler/Zeitüberschreitung)
```

---

## Einschränkungen für Speicher und Thread-Sicherheit

| Aspekt | Implementierung |
|---------|----------------|
| Atomizität des NVS-Schreibens | `pthread_mutex_t` in `ESP3DSettings` — nicht rekursiv, wird nur während `set + commit` oder `reset()` gehalten |
| Zugriff auf die Nachrichtenwarteschlange | `pthread_mutex_t*` pro Client für beide Warteschlangen (RX und TX) |
| Verlauf der Systemnachrichten | `pthread_mutex_t` — wird niemals gehalten, während `esp3dXValues.set_value()` aufgerufen wird |
| Zustand des JSON-Einstellungs-Parsens | `pthread_mutex_t` für die gesamte Dauer von `readString` / `writeString` |
| Snapshot-Zustand | `SemaphoreHandle_t` FreeRTOS-Mutex — 1-Sekunden-Timeout beim Akquirieren |
| String-Dienstprogramme | `thread_local` statische Puffer — eine Kopie pro FreeRTOS-Task, keine gemeinsame Nutzung |
| `std::string` in heißen Pfaden | Wird vermieden oder in `try/catch(std::bad_alloc)` mit sicherem Fallback gekapselt |
| LVGL-Vorgänge | Müssen nur im LVGL-Task von **Core 1** laufen; niemals von Core 0 oder aus einem ISR aufrufen |
| Dynamische Speicherallokierung | Heap-Prüfungen erforderlich — im ungünstigsten Fall ~10 KB verfügbar im BT-Modus |

> Siehe [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) für das vollständige Vorgehen bei Heap-Fragmentierung.

---

## Referenz der wichtigsten Typen

| Typ | Header | Zweck |
|------|--------|---------|
| `ESP3DX` | `esp3d_x.h` | Wurzel des Firmware-Lebenszyklus |
| `ESP3DSettings` | `esp3d_settings.h` | Zugriff auf NVS-Einstellungen |
| `ESP3DSettingIndex` | `esp3d_settings.h` | Typisierte Einstellungsbezeichner |
| `ESP3DSettingDescription` | `esp3d_settings.h` | Metadaten pro Einstellung |
| `ESP3DJsonSettings` | `esp3d_json_settings.h` | INI/JSON-Konfigurations-Parser |
| `ESP3DClient` | `esp3d_client.h` | Basisklasse der Nachrichtenwarteschlange |
| `ESP3DMessage` | `esp3d_client.h` | Nachrichtenträger |
| `ESP3DMessageType` | `esp3d_client.h` | `head/core/tail/unique` |
| `ESP3DMessagePriority` | (Client-Typen) | `normal/high` |
| `ESP3DCommands` | `esp3d_commands.h` | `[ESP...]`-Befehls-Router |
| `Esp3dTimout` | `esp3d_hal.h` | RAII-Timeout-Dienstprogramm |
| `raw_header_t` | `esp3d_lvgl.h` | Header der Snapshot-Datei |
| `ESP3DSystemMessage` | `esp3d_system_message_history.h` | Datensatz für Diagnosenachrichten |
| `ESP3DSystemMessageType` | `esp3d_system_message_history.h` | `info/warning/error` |
| `ESP3DParseError` | `esp3d_json_settings.h` | Fehlercodes für das JSON-Parsing |

---

## Verwandte Dokumentation

| Dokument | Beziehung |
|----------|-------------|
| [entry_point.md](entry_point.md) | Ruft `ESP3DX::begin()` auf — Firmware-Start |
| [esp3d_commands.md](esp3d_commands.md) | Implementiert Befehls-Handler für `ESP0`–`ESP950` |
| [esp3d_log.md](esp3d_log.md) | Logging-Infrastruktur; `esp3d_core` registriert einen Error-Hook |
| [values.md](values.md) | `ESP3DValues` beobachtbares System — erhält Benachrichtigungen über Systemnachrichten |
| [esp3d_activity_manager.md](esp3d_activity_manager.md) | Aktivitätsverfolgung, verwendet den `ESP3DClient`-Nachrichtenfluss |
| [translations.md](translations.md) | Übersetzungsdienst, von der UI über die `esp3d_string`-Helfer aufgerufen |
| [Communication_Transports.md](Communication_Transports.md) | Alle Transportschichten leiten von `ESP3DClient` ab |
| [ui_core.md](ui_core.md) | Die LVGL-Benutzeroberfläche nutzt Snapshot- und Timer-Dienstprogramme aus diesem Modul |
| [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Heap-/Fragmentierungsbeschränkungen, die die Allokationsregeln hier bestimmen |
| [esp3d_log_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md) | `esp3d_log`-Makro-Ebenen, Backends, Hook-Registrierung |
