---
title: "ESP3D-Befehlsmodul"
---

# ESP3D-Befehlsmodul

## Einführung

Das Modul `esp3d_commands` ist die zentrale Engine zur Befehlsweiterleitung der ESP3D-Firmware. Es implementiert die Klasse `ESP3DCommands`, die alle `[ESPxxx]`-Steuerbefehle, die über einen beliebigen Transportkanal empfangen werden, erkennt, parst, authentifiziert, weiterleitet und beantwortet.

Jeder Kommunikationspfad — serielle UART-Schnittstelle, Bluetooth SPP/BLE, USB-Seriell, TCP-Socket, WebSocket — leitet den eingehenden Text durch dieses Modul. Wird in einer Nachricht ein `[ESPxxx]`-Befehlstoken erkannt, übernimmt das Modul die Kontrolle: Es extrahiert die Parameter, prüft die Authentifizierungsstufe des Aufrufers, führt die entsprechende Handler-Methode aus und sendet die Antwort anschließend an den ursprünglichen Client zurück – entweder als Klartext oder im JSON-Format.

Das Modul ist außerdem dafür verantwortlich, Nachrichten ohne Befehl über den aktiven Transport an die CNC-Firmware weiterzuleiten und das Streaming mehrteiliger Antworten (Nachrichtentypen Kopf / Kern / Ende) zu verwalten.

---

## Architekturübersicht

```
                    ┌─────────────────────────────────┐
                    │     Communication Transports     │
                    │  Serial │ BT │ USB │ Socket │ WS │
                    └──────────────┬──────────────────┘
                                   │ ESP3DMessage
                                   ▼
                    ┌──────────────────────────────────┐
                    │         ESP3DCommands            │
                    │  process() → is_esp_command()    │
                    │  → execute_internal_command()    │
                    └───┬──────────────────────────────┘
                        │
            ┌───────────┼──────────────────────────────┐
            ▼           ▼                              ▼
  ESP3DAuthentication  ESP3DSettings            ESP3DValues
  (auth gate)          (NVS read/write)         (runtime events)
            │
            ▼
    ┌──────────────────────────────────────────────────┐
    │               Command Handlers                   │
    │  System │ Network │ Files │ Display │ Auth │ …   │
    └──────────────────────────────────────────────────┘
            │
            ▼  dispatch() / dispatchAnswer()
                    ┌───────────────────┐
                    │  Target Transport │
                    └───────────────────┘
```

---

## Speicherort des Moduls

| Element | Pfad |
|---|---|
| Klassendeklaration | `main/core/includes/esp3d_commands.h` |
| Befehlsimplementierungen | `main/core/commands/esp*.cpp` |
| Gruppe im Modulbaum | `Core_Platform_&_Infrastructure` → `esp3d_commands` |

---

## Wichtigste Datentypen

### `ESP3DMessage`

Der universelle Nachrichtencontainer, der durch jeden Transport und durch dieses Modul fließt.

```cpp
struct ESP3DMessage {
    uint8_t              *data;                    // Raw payload bytes
    size_t                size;                    // Payload size
    ESP3DClientType       origin;                  // Sending client type
    ESP3DClientType       target;                  // Receiving client type
    ESP3DAuthenticationLevel authentication_level; // guest / user / admin
    ESP3DRequest          request_id;              // Response routing key
    ESP3DMessageType      type;                    // head | core | tail
    ESP3DMessagePriority  priority;                // normal (back) | high (front)
};
```

`ESP3DMessageType` steuert das Streaming in mehreren Teilen: Eine einzelne logische Antwort wird in einen `head` (eröffnendes Segment), null oder mehrere `core`-Segmente (Einträge des Hauptteils) und einen `tail` (abschließendes Segment mit Zusammenfassung) aufgeteilt. So werden große Heap-Allokierungen für Verzeichnislisten oder Einstellungen-Dumps vermieden.

### `ESP3DCommands` (Zusammenfassung der öffentlichen API)

```cpp
class ESP3DCommands {
public:
    // Command detection and dispatch
    bool is_esp_command(uint8_t *sbuf, size_t len);
    void process(ESP3DMessage *msg);
    void execute_internal_command(int cmd, int cmd_params_pos, ESP3DMessage *msg);

    // Structured response helpers
    bool dispatchAnswer(ESP3DMessage *msg, uint cmdid, bool json,
                        bool hasError, const char *answerMsg);
    bool dispatchIdValue(bool json, const char *Id, const char *value,
                         ESP3DClientType target, ESP3DRequest requestId,
                         bool isFirst = false);
    bool dispatchKeyValue(bool json, const char *key, const char *value,
                          ESP3DClientType target, ESP3DRequest requestId,
                          bool nested = false, bool isFirst = false);
    bool dispatchSetting(bool json, const char *filter,
                         ESP3DSettingIndex index, const char *help,
                         const char **optionValues, const char **optionLabels,
                         uint32_t maxsize, uint32_t minsize, uint32_t minsize2,
                         uint8_t precision, const char *unit, bool needRestart,
                         ESP3DClientType target, ESP3DRequest requestId,
                         bool isFirst = false);
    bool dispatchAuthenticationError(ESP3DMessage *msg, uint cmdid, bool json);

    // Command channels without a session record (UART0 console, USB CDC
    // device): pwd= handling and guest refusal per line (AUTHENTICATION builds)
    bool checkCommandChannelLine(ESP3DAuthenticationLevel &level,
                                 const uint8_t *msg, size_t size);

    // FACTORY builds: point the next boot to the factory partition
    bool rebootToFactory();

    // Low-level dispatch overloads
    bool dispatch(ESP3DMessage *msg);
    bool dispatch(ESP3DMessage *msg, const char *sbuf);
    bool dispatch(ESP3DMessage *msg, uint8_t *sbuf, size_t len);
    bool dispatch(const char *sbuf, ESP3DClientType target,
                  ESP3DRequest requestId,
                  ESP3DMessageType type = ESP3DMessageType::head,
                  ESP3DClientType origin = ESP3DClientType::command,
                  ESP3DAuthenticationLevel authentication_level =
                      ESP3DAuthenticationLevel::guest);

    // Parameter extraction
    const char *get_param(ESP3DMessage *msg, uint start,
                          const char *label, bool *found = nullptr);
    const char *get_clean_param(ESP3DMessage *msg, uint start);
    bool        hasTag(ESP3DMessage *msg, uint start, const char *label);
    bool        has_param(ESP3DMessage *msg, uint start);

    // Output client management
    ESP3DClientType getOutputClient(bool fromSettings = false);
    void            setOutputClient(ESP3DClientType output_client);
    bool            canSendData();
    void            flush();
};
```

---

## Ablauf der Befehlsverarbeitung

```
Transport RX task
      │
      │  ESP3DMessage (raw bytes from wire)
      ▼
ESP3DCommands::process(msg)
      │
      ├── is_esp_command() ─── No ──► forward to CNC transport (GCode path)
      │
      └── Yes: extract cmd number + params_pos
                │
                ▼
      execute_internal_command(cmd, params_pos, msg)
                │
                ├── [ESP3D_AUTHENTICATION_FEATURE]
                │   check msg->authentication_level
                │   insufficient? ──► dispatchAuthenticationError()
                │
                └── route to ESPxxx(cmd_params_pos, msg)
                            │
                            ├── get_param() / hasTag() / get_clean_param()
                            ├── business logic (FS, settings, network…)
                            │
                            ├── dispatch(msg, head_payload)       [type=head]
                            ├── dispatch(newMsg, entry_payload)   [type=core] ×N
                            └── dispatch(newMsg, tail_payload)    [type=tail]
                                        │
                                        ▼
                               Target client TX queue
```

---

## Antwortformat

Jeder Handler beachtet einen optionalen `json`-Tag in den Befehlsparametern. Ohne diesen ist die Ausgabe menschenlesbarer Text; mit `json` ist sie strukturiertes JSON, das mit der WebUI kompatibel ist.

**Beispiel für Klartext (Verzeichnisliste von ESP720):**
```
Directory on Flash : /
[config]
boot.txt            2024-01-15 10:23:01   512 B
Files: 1, Dirs: 1
Total: 1.00 MB, Used: 24.00 KB, Available: 1.00 MB
```

**JSON-Beispiel (Verzeichnisliste von ESP720):**
```json
{
  "cmd": "720",
  "status": "ok",
  "data": {
    "path": "/",
    "files": [
      {"name": "config", "size": "-1"},
      {"name": "boot.txt", "size": "512 B", "time": "2024-01-15 10:23:01"}
    ],
    "total": "1.00 MB",
    "used": "24.00 KB",
    "occupation": "2"
  }
}
```

---

## Authentifizierungsmodell

Alle Befehle prüfen `msg->authentication_level`, bevor sie ausgeführt werden. Das Modell hat drei Stufen:

| Stufe | Symbol | Zugriff |
|---|---|---|
| Ohne Authentifizierung | `guest` | Nur öffentliche Befehle mit schreibgeschütztem Zugriff |
| Normaler Benutzer | `user` | Die meisten Lese- und begrenzte Schreibbefehle |
| Administrator | `admin` | Alle Befehle einschließlich Schreiben von Einstellungen |

Wenn der Zugriff verweigert wird, sendet `dispatchAuthenticationError()` einen strukturierten Fehler, ohne den Systemzustand preizugeben. Das Standard-Guard-Muster, das in jedem Handler verwendet wird:

```cpp
#if ESP3D_AUTHENTICATION_FEATURE
if (msg->authentication_level == ESP3DAuthenticationLevel::guest) {
    dispatchAuthenticationError(msg, COMMAND_ID, json);
    return;
}
#endif
```

Wie der Level pro Transport zugeteilt wird: [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md), [authentication_lifecycle.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md). Auf den Befehlskanälen (telnet, `/wsdata`, USB-CDC-Gerät, UART0-Konsole) wird der Level bei **jeder Zeile** geprüft: eine Gast-Zeile wird abgelehnt, es sei denn, es handelt sich um einen ESP-Befehl; ein falsches Passwort degradiert zu Gast. Telnet- und `/wsdata`-Sitzungen laufen nach dem Inaktivitäts-Timeout `STREAM=` von `[ESP510]` ab (0 = keiner, Standard); das USB-CDC-Gerät und die UART0-Konsole haben keinen Sitzungsdatensatz und behalten ihren eigenen Level über `checkCommandChannelLine()` bei. `DISABLE_SERIAL_AUTHENTICATION` (standardmäßig ON) gibt jeder Zeile der seriellen Klasse `admin` und schaltet die Authentifizierung auch auf dem USB-CDC-Gerätekanal ab (physischer Zugriff wird vertraut). `[ESP500]LOGOUT` schließt die Sitzung. Siehe [esp3d_x_stream_authentication.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_x_stream_authentication.md).

---

## Befehlsreferenz

Die Befehle sind nach Funktionsbereichen gruppiert. Jede Gruppe wird über CMake-Feature-Flags ein- oder ausgeschlossen, die in `CMakeLists.txt` definiert und von `cmake/features.cmake` in C-Präprozessor-Defines umgewandelt werden. Gegenseitige Ausschlüsse werden in `cmake/sanity_check.cmake` erzwungen.

Die Beschreibungen und Guards unten stammen aus dem Kopfkommentar jedes Handlers (`main/core/commands/espNNN.cpp`) und aus den `#if`-Blöcken um seinen `case` in `ESP3DCommands::execute_internal_command()`. Bei Funktionsnamen entfallen das Präfix `ESP3D_` und das Suffix `_FEATURE`.

### Systembefehle

| Befehl | Guard | Beschreibung |
|---|---|---|
| `[ESP0]` | — | Hilfe: listet die Befehle auf, oder `[ESP0]<command>` für einen einzelnen |
| `[ESP290]` | `DISPLAY` | Verzögerung / Pause (ms) |
| `[ESP400]` | — | Alle ESP3D-Einstellungen abrufen (JSON, admin) |
| `[ESP401]` | — | Eine Einstellung setzen: `P=<position> T=<type> V=<value>` |
| `[ESP402]` | `SD_CARD` + `UPDATE` | "check update at boot" abrufen / setzen (ON / OFF) |
| `[ESP420]` | — | Aktueller Status, inkl. "NVS usage" (`used / total entries (free, namespaces)`, Standard-NVS-Partition; voll, wenn frei etwa eine Seite erreicht, 126 Einträge); `debug` ergänzt Diagnosen (Heap, `dbg:reset_reason`, Build-Variante…) |
| `[ESP421]` | `DISPLAY` | Statistiken des internen LVGL-Speicherpools (total / used / peak / free) |
| `[ESP444]` | — | `RESET` (Einstellungen), `RESTART`, `FACTORY` (Booten in die Factory-App, `FACTORY`-Builds; otadata-Backup geteilt mit dem PiBot-Custom-Bootloader) |
| `[ESP800]` | — | Firmware- / Zielinformationen; empfängt außerdem `time=`, `version=`, `setup=` von der WebUI |

### Funk und Netzwerk

| Befehl | Guard | Beschreibung |
|---|---|---|
| `[ESP100]` | `WIFI` oder BT | STA-SSID abrufen / setzen oder Name des BT-Geräts (`WIFI=` / `BTSERIAL=` / `BTBLE=`) |
| `[ESP101]` | `WIFI` oder BT | STA-Passwort setzen oder BT-Passwort (`WIFI=` / `BTSERIAL=` / `BTBLE=`) |
| `[ESP102]` | `WIFI` | STA-IP-Modus (DHCP / STATIC) |
| `[ESP103]` | `WIFI` | Statische STA-IP / Maske / Gateway / DNS |
| `[ESP104]` | `WIFI` | STA-Fallback-Modus beim Booten: `BT`, `WIFI-SETUP` (früher `CONFIG`), `OFF`, `STA` |
| `[ESP105]` / `[ESP106]` | `WIFI` | AP-SSID / AP-Passwort |
| `[ESP107]` / `[ESP108]` | `WIFI` | AP-IP / AP-Kanal |
| `[ESP109]` | `WIFI` | STA-Wiederverbindung aus dem Setup-Fallback (ON / OFF): Der Netzwerk-Task sucht alle 2 Minuten nach der STA-SSID, solange kein Station das Setup-AP nutzt |
| `[ESP110]` | — | Funk-Modus beim Booten: `BT`, `WIFI-SETUP` (früher `CONFIG`), `STA`, `AP`, `OFF`. In NVS gespeichert und asynchron vom Netzwerk-Task angewendet: `ok` bedeutet akzeptiert, prüfen mit `[ESP111]` oder der Ansicht zum Verbindungsstatus |
| `[ESP111]` | `WIFI` | Aktuelle IP (`ALL` für Details) |
| `[ESP112]` | — | Hostname |
| `[ESP114]` | — | Funk-Status beim Booten (ON / OFF) |
| `[ESP115]` | — | Sofortiger Netzwerkstatus (ON / OFF), wie `[ESP110]` asynchron angewendet |
| `[ESP410]` | `WIFI` oder BT | Scan: WiFi-APs oder BT-Geräte (`WIFI` / `BTSERIAL` / `BTBLE`) |

### Webdienste

| Befehl | Guard | Beschreibung |
|---|---|---|
| `[ESP120]` / `[ESP121]` | `HTTP` | HTTP-Status / Port (`HTTP=` / `HTTPS=`-Ports) |
| `[ESP160]` | `HTTP` + `WS_SERVER_SERVICE` | Status des WebSocket-Servers: ON / OFF / CLOSE |
| `[ESP190]` | `HTTP` + `WEBDAV_SERVICES` | WebDAV-Status |

### CNC-over-IP-Transporte

| Befehl | Guard | Beschreibung |
|---|---|---|
| `[ESP130]` / `[ESP131]` | `SOCKET_SERVER` | Status des Socket-Servers (telnet) / Port |
| `[ESP132]` / `[ESP133]` | `SOCKET_CLIENT` or `WS_CLIENT_SERVICE` | Zieladresse des Clients (IP oder Hostname) / Port |
| `[ESP134]` | `SOCKET_CLIENT` or `WS_CLIENT_SERVICE` | Status des CNC-over-IP-Clients (ON / OFF), symmetrisch zu `[ESP130]` |
| `[ESP135]` | `WS_CLIENT_SERVICE` | Subprotokoll des WebSocket-Clients (0 keine, 1 webui-v3, 2 esp3d-v1, 3 arduino) |
| `[ESP455]` | `IP_CNC_CLIENT` + `MDNS` | CNC-over-IP-Dienste über mDNS erkennen (`_telnet._tcp`, `_ws._tcp`) |

Siehe [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) für das Modell des Transport-Lebenszyklus.

### Zeit `[TIMESTAMP]`

| Befehl | Beschreibung |
|---|---|
| `[ESP140]` | Zeit synchronisieren / setzen / abfragen: NTP-Server `srv1..3`, Zeitzone, `sync` |

### Kamera `[HTTP + CAMERA]`

| Befehl | Beschreibung |
|---|---|
| `[ESP170]` | Einen Kamera-Parameter setzen / alle Werte auflisten |
| `[ESP171]` | Ein Bild in einen Pfad / Dateinamen speichern |

#### ESP171 — Kamera-Snapshot

```
[ESP171] path=<target_path> filename=<target_filename> pwd=<password>
```

- Beide Parameter sind optional. Standardwerte: Pfad = heutiges Datum (`YYYY-MM-DD`), Dateiname = Unix-Zeitstempel + `.jpg`.
- Daten werden mit `localtime_r()` ermittelt — erfordert `ESP3D_TIMESTAMP_FEATURE` oder eine gültige Systemuhr.
- Schlägt fehl mit `"No camera initialized"`, wenn `esp3d_camera.started()` false zurückgibt.
- Übergibt die eigentliche Aufnahme an `esp3d_camera.handle_snap()`.
- Minimale Authentifizierung: `user`.

### SD-Karte `[SD_CARD]`

| Befehl | Bedingung | Beschreibung |
|---|---|---|
| `[ESP200]` | — | Status der SD-Karte; `RELEASE`, `REFRESH` |
| `[ESP202]` | `SD_INTERFACE_TYPE == 0` (SPI) | SD-Geschwindigkeitsfaktor (1 2 4 6 8 16 32) |

### Sensor `[SENSOR]`

| Befehl | Beschreibung |
|---|---|
| `[ESP210]` | Sensortyp, Intervall und aktueller Wert |

### Anzeige / UI `[DISPLAY]`

| Befehl | Bedingung | Beschreibung |
|---|---|---|
| `[ESP214]` | `HAS_STATUS_BAR` | Text in die Statusleiste des Bildschirms schreiben |
| `[ESP216]` | `SNAPSHOT` | Bildschirm-Snapshot: `SNAP [name=<file>]` (`/screenshots/<file>.raw`, sonst `/snapshot<millis>.raw`) |
| `[ESP250]` | `BUZZER` | Ton abspielen: `F=<frequency> D=<duration>` |
| `[ESP270]` | `BRIGHTNESS_CONTROL` | Helligkeit (0–100) |
| `[ESP280]` | — | Ausrichtung (0 / 90 / 180 / 270) |
| `[ESP281]` | — | Design (1..THEME_COUNT) |
| `[ESP460]` | — | UI-Sprache; `DUMP` gibt eine Vorlage für ein Übersetzungspaket aus (alle Beschriftungen) |

### Lua `[LUA_INTERPRETER]`

| Befehl | Beschreibung |
|---|---|
| `[ESP300]` | Ein Lua-Skript asynchron ausführen (Administrator) |
| `[ESP301]` | Status des Skripts; `action=PAUSE` / `RESUME` / `ABORT` |

### Erkennung `[MDNS]`

| Befehl | Beschreibung |
|---|---|
| `[ESP450]` | Listet die im Netzwerk gefundenen ESP3D-Geräte auf |

### Authentifizierung `[AUTHENTICATION]`

| Befehl | Beschreibung |
|---|---|
| `[ESP500]` | Status der Authentifizierung / Anmeldung (`pwd=`); `[ESP500]LOGOUT` beendet die Sitzung |
| `[ESP510]` | Zeitüberschreitung bei Inaktivität der Sitzung in Minuten (0–255, 0 = kein Ablauf): `HTTP=` (Websitzung) und `STREAM=` (telnet, `/wsdata`) |
| `[ESP550]` | Das Administratorpasswort ändern |
| `[ESP555]` | Das Benutzerpasswort ändern |

### Benachrichtigungen `[NOTIFICATIONS]`

| Befehl | Beschreibung |
|---|---|
| `[ESP600]` | Eine Benachrichtigung senden |
| `[ESP610]` | Einstellungen für Benachrichtigungen: `type=` NONE / PUSHOVER / EMAIL / IFTTT / WHATSAPP / HOMEASSISTANT, Tokens, Einstellungen |

### Dateien und Streaming

| Befehl | Bedingung | Beschreibung |
|---|---|---|
| `[ESP700]` | — | Eine Datei lesen / streamen / verarbeiten (Gcode-Host-Stream) |
| `[ESP701]` | — | Den `[ESP700]`-Stream abfragen und steuern: `action=PAUSE` / `RESUME` / `ABORT` / `ABORT_ALL` |
| `[ESP702]` | — | Skripte, die ausgeführt werden, wenn der Stream pausiert / gestoppt / fortgesetzt wird |
| `[ESP710]` | — | Das Flash-Dateisystem formatieren (`FORMATFS`) |
| `[ESP720]` | — | **Das Flash-Dateisystem auflisten** |
| `[ESP730]` | — | Aktion am Flash-Dateisystem (`<Action>=<path>`) |
| `[ESP740]` | `SD_CARD` | **Das SD-Dateisystem auflisten** |
| `[ESP750]` | `SD_CARD` | Aktion am SD-Dateisystem |
| `[ESP780]` | — | **Das globale Dateisystem auflisten** |
| `[ESP790]` | — | Aktion am globalen Dateisystem |

#### ESP720 — Auflistung des Flash-Dateisystems

```
[ESP720] <path> json=<no> pwd=<password>
```

- Standardpfad: `/` (Wurzel der Flash-Partition).
- Erfordert `flashFs.accessFS()` — blockiert, wenn ein anderer Task den Mutex hält.
- `readdir`-Schleife in zwei Durchgängen: Verzeichnisse werden zuerst, dann die Dateien ausgegeben.
- Meldungen: Anzahl der Dateien, Anzahl der Verzeichnisse, gesamte / belegte / freie Speichergröße.
- Optionale Zeitstempel pro Datei, wenn `ESP3D_TIMESTAMP_FEATURE` aktiviert ist.
- Die Antwort wird als `head` → N × `core` → `tail` gestreamt, um einzelne große Allokationen zu vermeiden.
- Speicherwerte werden mit `esp3d_string::formatBytes()` formatiert.

#### ESP740 — SD-Dateisystem-Liste

```
[ESP740] <path> json=<no> pwd=<password>
```

- Gleiches Streaming-Muster mit zwei Durchgängen wie ESP720, mit `sd.accessFS()` / `sd.readdir()`.
- Speichergröße als `uint64_t` angegeben (SD-Karten können mehr als 4 GB haben).
- Unterschiedliche Fehlerzeichenketten: `"SD busy"`, wenn `sd.getState() == ESP3DSdState::busy`, andernfalls `"No SD"`.

#### ESP780 — Globale Dateisystem-Liste

```
[ESP780] <path> json=<no> pwd=<password>
```

- Arbeitet mit `ESP3DGlobalFileSystem` — dem vereinheitlichten VFS, das Pfade je nach Mount-Präfix auf Flash oder SD leitet.
- Verwendet pfadbewusste Sperren: `globalFs.accessFS(path)` / `globalFs.releaseFS(path)`.
- Gleiches Ausgabeformat wie ESP720/ESP740; die Speicherabfrage übergibt den Pfad für die Auflösung pro Mount.
- Fehlerzeichenkette bei Fehlschlag: `"Filesystem not available"`.

### Seriell, USB und Ausgabeclient

| Befehl | Guard | Beschreibung |
|---|---|---|
| `[ESP900]` | `SERIAL` | Zustand der seriellen Kommunikation: ENABLE / DISABLE |
| `[ESP901]` | — | Serielle Baudrate (UART0; `UART0=` explizit) |
| `[ESP902]` | `USB_SERIAL` | Baudrate der seriellen USB-Schnittstelle (OTG-Host) |
| `[ESP935]` | `USB_CDC_DEVICE` | Nativer USB-CDC-Geräteclient: ENABLE / DISABLE (wird beim nächsten Boot angewendet) / CLOSE (stoppt bis Boot oder ENABLE) |
| `[ESP950]` | BT, serielle USB-Schnittstelle, Socket… | Standard-Ausgabeclient: `SERIAL`, `USB-OTG` (war `USB`, wird weiterhin akzeptiert), `USB-CDC`, `BTSERIAL`, `BTBLE`, `SOCKET`, `WSOCK`, `UARTEXT` |

### Ton `[BUZZER]`

| Befehl | Beschreibung |
|---|---|
| `[ESP910]` | Tonzustand: ENABLE / DISABLE |

---

## Verzeichnisliste — Streaming-Datenfluss

ESP720, ESP740 und ESP780 teilen ein identisches internes Muster. Dies ist der kanonische Ablauf am Beispiel ESP720:

```
ESP720 called
      │
      ▼
flashFs.accessFS() ─── fail ──► dispatchAnswer(error)
      │
      ▼
flashFs.opendir(path) ── fail ──► dispatchAnswer("Cannot open")
      │
      ▼
dispatch(msg, head)
    "Directory on Flash : /\n"  or  JSON header with path
      │
      ▼
flashFs.getSpaceInfo()
      │
      ▼
readdir pass 1 — directories only
  for each DT_DIR entry:
      dispatch(newMsg, core)
          "[dirname]\n"  or  JSON dir object  {"name":"…","size":"-1"}
      │
      ▼
flashFs.rewinddir()
      │
      ▼
readdir pass 2 — files only
  for each non-DT_DIR entry:
      flashFs.stat()   ← size + mtime
      dispatch(newMsg, core)
          "name  date  size\n"  or  JSON file object
      │
      ▼
dispatch(newMsg, tail)
    totals + space summary  or  JSON closing with total/used/occupation
      │
      ▼
flashFs.closedir()
flashFs.releaseFS()
```

## Transportbasierter Befehlsstatus

Das Modul behält `_lastESP3DCmdOrigin` (ein `ESP3DClientType`), um zu verfolgen, welcher Transport den letzten `[ESPxxx]`-Befehl gesendet hat. So wird verhindert, dass ein abschließendes Zeilenende, das auf einem Transport eintrifft (z. B. Serial), verschluckt wird, weil gerade ein anderer Transport (z. B. BT) einen Befehl abgeschlossen hat.

Der RX-Handler jedes Transports läuft in einem einzigen dedizierten Task, daher schließt ein nach Ursprung geschlüsselte Zustand das Vermischen verschiedener Transports aus. Die Enum ist byte-groß, daher werden Lese- und Schreibvorgänge nicht zerrissen, ohne dass ein explizites Lock erforderlich wäre.

---

## Nachrichtenpriorität

Befehle, die von der Benutzeroberfläche des CNC-Handbediengeräts (LVGL-Task) injiziert werden, verwenden `ESP3DMessagePriority::high` und werden über `addFrontTxData()` an den Anfang der TX-Warteschlange gesetzt. Befehle, die von einem entfernten Terminal eintreffen, verwenden die normale Priorität und werden mit `addTxData()` an das Ende angehängt.

Das vollständige Prioritätsmodell ist in [esp3d_message_priority_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_message_priority_system.md) beschrieben.

---

## Komponentenabhängigkeiten

| Abhängigkeit | Verwendung für |
|---|---|
| `ESP3DClient` / `ESP3DMessage` (`esp3d_core.md`) | Verwaltung der Basis-Nachrichtenwarteschlange, `copyMsgInfos()`, `newMsg()` |
| `ESP3DAuthentication` | Durchsetzung der Levels, Session-Tokens |
| `ESP3DSettings` (`esp3d_core.md`) | Über NVS gespeicherte Einstellungen für ESP400/ESP401 lesen/schreiben sowie befehlsspezifische Einstellungen |
| `ESP3DValues` (`values.md`) | Veröffentlichen von Laufzeitwert-Updates, die von der UI beobachtet werden können |
| `ESP3DFlash` | Interne Flash-FS-Vorgänge (ESP700–ESP730) |
| `ESP3DSD` | SD-Karten-FS-Vorgänge (ESP740, ESP750) |
| `ESP3DGlobalFileSystem` | Einheitliches VFS (ESP780, ESP790) |
| `esp3d_camera` | Kamera-Snapshot (ESP171) |
| `ESP3DSound` (`esp3d_sound`, [buzzer.md](buzzer.md)) | Tonwiedergabe und Aktivierungsstatus (ESP250, ESP910) |
| `UIManager` / LVGL | Statusleiste, Design, Sprache (ESP214, ESP280, ESP281) |
| `ESP3DmDNS` | Service-Erkennung (ESP450, ESP455) |
| `ESP3DNotificationsService` | Push-Benachrichtigungen (ESP600, ESP610) |
| `TimeService` | NTP-Sync, Zeitstempel (ESP140, Dateilisten) |
| `EspLuaEngine` (`lua_engine.md`) | Ausführung von Lua-Skripten (ESP300, ESP301) |
| `esp3d_log` | `esp3d_log()` / `esp3d_log_e()` in allen Handlern |

---

## Referenz zu Feature-Flags

| C-Präkprocessor-Define | Aktivierte Befehle |
|---|---|
| `ESP3D_WIFI_FEATURE` | ESP100–109, ESP111, ESP410 (ESP110, ESP112, ESP114, ESP115 werden immer kompiliert) |
| `ESP3D_BT_SERIAL_FEATURE` oder `ESP3D_BT_BLE_FEATURE` | ESP100, ESP101, ESP410, ESP950 |
| `ESP3D_HTTP_FEATURE` | ESP120, ESP121, ESP160, ESP170, ESP171, ESP190 |
| `ESP3D_SOCKET_SERVER_FEATURE` | ESP130, ESP131 |
| `ESP3D_SOCKET_CLIENT_FEATURE` oder `ESP3D_WS_CLIENT_SERVICE_FEATURE` | ESP132–134 |
| `ESP3D_WS_CLIENT_SERVICE_FEATURE` | ESP135 |
| `ESP3D_TIMESTAMP_FEATURE` | ESP140; Datei-Zeitstempel in ESP720/ESP740/ESP780 |
| `ESP3D_CAMERA_FEATURE` | ESP170, ESP171 |
| `ESP3D_WEBDAV_SERVICES_FEATURE` | ESP190 |
| `ESP3D_SD_CARD_FEATURE` | ESP200, ESP202, ESP402, ESP740, ESP750 |
| `ESP3D_SENSOR_FEATURE` | ESP210 |
| `ESP3D_DISPLAY_FEATURE` | ESP214, ESP216, ESP250, ESP270, ESP280, ESP281, ESP290, ESP421, ESP460 |
| `ESP3D_HAS_STATUS_BAR` | ESP214 |
| `ESP3D_SNAPSHOT_FEATURE` | ESP216 |
| `ESP3D_BUZZER_FEATURE` | ESP250, ESP910 |
| `ESP3D_BRIGHTNESS_CONTROL_FEATURE` | ESP270 |
| `ESP3D_AUTHENTICATION_FEATURE` | ESP500, ESP510, ESP550, ESP555; Auth-Guard in allen Handlern |
| `ESP3D_NOTIFICATIONS_FEATURE` | ESP600, ESP610 |
| `ESP3D_USB_SERIAL_FEATURE` | ESP902, ESP950 |
| `ESP3D_USB_CDC_DEVICE_FEATURE` | ESP935; `USB-CDC`-Wert von ESP950 |
| `ESP3D_SERIAL_FEATURE` | ESP900 |
| `ESP3D_UPDATE_FEATURE` + `ESP3D_SD_CARD_FEATURE` | ESP402 |
| `ESP3D_MDNS_FEATURE` | ESP450 |
| `ESP3D_IP_CNC_CLIENT_FEATURE` + `ESP3D_MDNS_FEATURE` | ESP455 |
| `ESP3D_LUA_INTERPRETER_FEATURE` | ESP300, ESP301 |
| `ESP3D_FACTORY_FEATURE` | `FACTORY`-Wert von ESP444 (`rebootToFactory()`) |
| `SD_INTERFACE_TYPE == 0` | ESP202 |
| `ESP3D_UART_EXT_FEATURE` | ESP950 |

Build-Constraint-Regeln werden in `cmake/sanity_check.cmake` durchgesetzt — zum Beispiel sind `SOCKET_CLIENT_SERVICE` und `WEBUI_SERVER` gegenseitig ausgeschlossen. Die vollständige SKU-×-Feature-Matrix finden Sie in `docs/features/feature_resource_matrix.md` und `docs/features/features.md`.

---

## Verwandte Dokumentation

| Dokument | Inhalt |
|---|---|
| [esp3d_core.md](esp3d_core.md) | `ESP3DClient`, `ESP3DMessage`, `ESP3DSettings`, `ESP3DX` — die zentralen Plattformtypen, auf denen dieses Modul aufbaut |
| [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | Transport-Lebenszyklus, Statuscodes, Zuordnung des Auth-Levels pro Transport |
| [esp3d_message_priority_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_message_priority_system.md) | Details zur Aneinanderreihung von Befehlen mit hoher und normaler Priorität |
| [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | Wie Nicht-ESP-Nachrichten (GCode) vom Befehlsprozessor weitergeleitet werden |
| [gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) | Zustandsmaschine für das GCode-Streaming, das parallel zur Befehlsverteilung läuft |
| [shared_sd_mechanism_V2.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md) | SD-Zugriffssperre, die von ESP740/ESP750 verwendet wird |
| [websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md) | Rahmenbildung von WebSocket-Befehlen und das JSON-Protokoll, das dieses Modul ausgibt |
| [authentication_lifecycle.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md) | Vollständiger Lebenszyklus des Authentifizierungsdienstes |
