---
title: "esp3d_log — Logging-Modul"
---

# esp3d_log — Logging-Modul

`esp3d_log` (`components/esp3d_log/`) ist das Logging-Subsystem der Firmware. Es stellt vier Makros mit Schweregradfilterung bereit (`esp3d_log`, `esp3d_log_d`, `esp3d_log_w`, `esp3d_log_e`), ein zur Compile-Zeit austauschbares Ausgabe-Backend (seriell, SD-Karte, sekundäre UART, Telnet, WebSocket oder USB CDC) und einen optionalen Hook-Mechanismus zur Laufzeit, mit dem andere Module Log-Aufrufe beobachten können, ohne dass `esp3d_log` etwas über sie wissen muss.

---

## Architekturübersicht

```mermaid
graph TD
    subgraph "Aufrufstellen (Beliebiger Task)"
        M1["esp3d_log(...)"]
        M2["esp3d_log_d(...)"]
        M3["esp3d_log_w(...)"]
        M4["esp3d_log_e(...)"]
    end

    subgraph "components/esp3d_log/"
        GATE["Level-Gate\n(#if zur Kompilierzeit)"]
        CORE["esp3d_log_output()\nesp3d_log.c"]
        MUTEX["FreeRTOS-Mutex\n(statische Puffer serialisieren)"]
        FORMAT["Format:\nPräfix + Zeitstempel\nHeader [Datei:Zeile] func()\nAufteilung in mehrere Zeilen"]
        HOOKS["Hook-Dispatch\n(max. 2 Hooks)"]
        BACKEND_IF["esp3d_log_backend_t\nesp3d_log_backend.h"]
    end

    subgraph "Backends (Auswahl zur Kompilierzeit)"
        B0["Serielle Schnittstelle (0)\ncomponents/esp3d_log/backends/\nesp3d_log_serial.c"]
        B1["SD-Karte (1)\nmain/modules/log/sd/\nesp3d_log_sd_backend.cpp"]
        B2["Zweite UART-Schnittstelle (2)\nmain/modules/log/uart2/\nesp3d_log_uart2_backend.cpp"]
        B3["Telnet (3)\nmain/modules/log/telnet/\nesp3d_log_telnet_backend.cpp"]
        B4["WebSocket (4)\nmain/modules/log/websocket/\nesp3d_log_websocket_backend.cpp"]
    end

    subgraph "Verbraucher von Hooks"
        H1["esp3d_system_message_history\n(Fehler → Statusbildschirm der UI)"]
    end

    M1 & M2 & M3 & M4 --> GATE
    GATE -->|"ESP3D_LOG >= level"| CORE
    GATE -->|"Stufe zu niedrig"| NOOP["(beim Kompilieren entfernt - ohne Kosten)"]
    CORE --> MUTEX
    MUTEX --> FORMAT
    FORMAT --> HOOKS
    FORMAT --> BACKEND_IF
    HOOKS --> H1
    BACKEND_IF --> B0 & B1 & B2 & B3 & B4
```

## Dateistruktur des Moduls

```
components/esp3d_log/
├── esp3d_log.h                         # Public API: macros, levels, hook interface
├── esp3d_log.c                         # Core: esp3d_log_output(), mutex, hook dispatch
├── esp3d_log_backend.h                 # Backend interface (esp3d_log_backend_t)
├── CMakeLists.txt                      # Backend selection; -u linker flag for backends 1–5
└── backends/
    └── esp3d_log_serial.c              # Serial backend (built inside this component)

main/modules/log/                       # App-dependent backends (added by main/CMakeLists.txt)
├── sd/
│   └── esp3d_log_sd_backend.cpp        # Backend 1: SD card (async, RAM buffer + writer task, 1 MB rotation)
├── uart2/
│   └── esp3d_log_uart2_backend.cpp     # Backend 2: secondary UART (board-config gated)
├── telnet/
│   └── esp3d_log_telnet_backend.cpp    # Backend 3: reuses esp3dSocketServer
├── websocket/
│   └── esp3d_log_websocket_backend.cpp # Backend 4: reuses esp3dWsServerDataService
└── usb_cdc/
    └── esp3d_log_usb_cdc_backend.cpp   # Backend 5: native USB CDC #1 (a14)
```

---

## Log-Makros

Vier Makros bilden die vollständige öffentliche API für die Protokollierung:

```c
esp3d_log(format, ...)     // verbose  — level ALL     (4)
esp3d_log_d(format, ...)   // debug    — level DEBUG   (3)
esp3d_log_w(format, ...)   // warning  — level WARNING (2)
esp3d_log_e(format, ...)   // error    — level ERROR   (1)
```

Alle teilen sich dieselbe `printf`-Signatur, sind in `esp3d_log.h` deklariert und laufen über `esp3d_log_output()`. Veraltete Aliase `esp3d_log_error()` und `esp3d_log_warning()` existieren als dünne Wrapper um `esp3d_log_e` bzw. `esp3d_log_w`.

> **`%llu` / `%llx` werden standardmäßig nicht von der nanolib printf unterstützt, die ESP-IDF verlinkt.** Verwenden Sie das Hilfsmakro `U64_STR(x)`, um einen `uint64_t` als String zu formatieren:
> ```c
> esp3d_log("Free heap: %s bytes", U64_STR(esp_get_free_heap_size()));
> ```

### Level-Gating (Zur Kompilierzeit)

Jedes Makro wird nur dann kompiliert, wenn die `ESP3D_LOG`-Konstante des Builds den erforderlichen Level erreicht oder überschreitet; andernfalls expandiert es zu nichts — der Formatstring wird nicht aufbewahrt, und es entstehen keinerlei Kosten zur Laufzeit.

| Wert von `ESP3D_LOG` | Aktive Makros |
|---|---|
| `0` (`NONE`) | keine — alle vier expandieren zu nichts |
| `1` (`ERROR`) | nur `esp3d_log_e` |
| `2` (`WARNING`) | `esp3d_log_e`, `esp3d_log_w` |
| `3` (`DEBUG`) | `esp3d_log_e`, `esp3d_log_w`, `esp3d_log_d` |
| `4` (`ALL`) | alle vier, einschließlich `esp3d_log` (ausführlich) |

```mermaid
graph LR
    L4["ESP3D_LOG=4 (ALL)"]    --> A["esp3d_log ✓"]    & B["esp3d_log_d ✓"]    & C["esp3d_log_w ✓"]    & D["esp3d_log_e ✓"]
    L3["ESP3D_LOG=3 (DEBUG)"]  --> A2["esp3d_log ✗"]   & B2["esp3d_log_d ✓"]   & C2["esp3d_log_w ✓"]   & D2["esp3d_log_e ✓"]
    L1["ESP3D_LOG=1 (ERROR)"]  --> A3["esp3d_log ✗"]   & B3["esp3d_log_d ✗"]   & C3["esp3d_log_w ✗"]   & D3["esp3d_log_e ✓"]
    L0["ESP3D_LOG=0 (NONE)"]   --> A4["esp3d_log ✗"]   & B4["esp3d_log_d ✗"]   & C4["esp3d_log_w ✗"]   & D4["esp3d_log_e ✗"]
```

### Projektkonvention (siehe auch `CLAUDE.md`)

- **`esp3d_log(...)`** — bleibt immer im Codebase erhalten, um langfristig nachvollziehbar zu bleiben, ist aber inaktiv, außer wenn `ESP3D_LOG=4` gesetzt ist. Entfernen Sie diese Aufrufe nicht.
- **`esp3d_log_d(...)`** — nur für die Fehlersuche bestimmt, temporär. Bei der Untersuchung eines bestimmten Bereichs benennen Sie die betreffenden `esp3d_log(`-Aufrufe in `esp3d_log_d(` um (oder fügen Sie neue `_d`-Aufrufe hinzu), damit sie auf Stufe 3 erscheinen. Benennen Sie sie nach Abschluss wieder in `esp3d_log(` um.
- **`esp3d_log_w` / `esp3d_log_e`** — echte Warnungen/Fehler, werden in beiden ausgelieferten Profilen immer mitkompiliert.

### Regel für geschweifte Klammern (kritisch)

Da die Makros zu nichts kompiliert werden können, führt ihre Verwendung ohne geschweifte Klammern in einer bedingten Anweisung zu einem hängenden `if`, wenn das Logging entfernt wird:

```c
// WRONG — becomes "if (cond) ;" in production
if (cond)
    esp3d_log("value=%d", x);

// CORRECT
if (cond) {
    esp3d_log("value=%d", x);
}
```

Vollständige Details finden Sie im Abschnitt „Control Flow Syntax Rules“ von `CLAUDE.md`.

---

## Konfigurationsoptionen

Alle Optionen sind C-Präprozessor-Definitionen. Sie werden über `add_compile_options()` in `cmake/dev_tools.cmake` gesetzt (siehe [Build-Konfiguration](#build-konfiguration)) und besitzen in `esp3d_log.h` Standardwerte, die durch `#ifndef` geschützt sind.

| Definition | Standard | Beschreibung |
|---|---|---|
| `ESP3D_LOG` | *(muss gesetzt werden)* | Aktive Log-Stufe: 0–4. |
| `ESP3D_LOG_BACKEND` | `0` (seriell) | Ausgabeziel. Siehe [Backends](#backends). |
| `ESP3D_LOG_PREFIX` | `";"` | Zeichenkette, die jeder Ausgabzeile vorangestellt wird. Der Standard `";"` lässt die Zeilen wie G-code-Kommentare aussehen — wenn dieselbe UART mit dem CNC-Controller geteilt wird, ignoriert die Ziel-Firmware sie. Auf `""` setzen, um dies zu deaktivieren. |
| `ESP3D_LOG_TIMESTAMP` | `0` | Wenn `1`, stellt `[+SSSSs.MMM]` (Sekunden.Milliseconden seit dem Booten) vor jede Zeile. |
| `ESP3D_LOG_BUFFER_SIZE` | `512` | Maximale Anzahl Bytes in einer formatierten Log-Zeile (statischer Puffer). Erhöhen, wenn Nachrichten abgeschnitten werden; DRAM-Budget beachten — siehe [`esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md). |
| `DISABLE_COLOR_LOG` | *(nicht gesetzt = Farben an)* | Wenn `1`, ersetzt ANSI-Farbcodes durch einfache `[LOG]`/`[ERR]`/`[WNG]`/`[DBG]`-Tags für Terminals, die keine ANSI-Farben verarbeiten. |

---

## Build-Konfiguration

`cmake/dev_tools.cmake` steuert das aktive Profil über die CMake-Option `PROD_BUILD`:

```bash
python tools/build_scripts/build_mgr.py <variant>        # PROD_BUILD=ON (default)
python tools/build_scripts/build_mgr.py <variant> --dev  # PROD_BUILD=OFF
```

| Einstellung | `PROD_BUILD=ON` (Standard) | `PROD_BUILD=OFF` (`--dev`) |
|---|---|---|
| `ESP3D_LOG` | **0** (deaktiviert) | **3** (debug + warning + error) |
| `DISABLE_COLOR_LOG` | 1 | 1 |
| `ESP3D_LOG_TIMESTAMP` | *(Standard im Header: 0)* | **1** |
| `ESP3D_LOG_BACKEND` | *(Standard im Header: 0/serial)* | 0 (serial) |
| `ESP3D_LOG_BUFFER_SIZE` | *(Standard im Header: 512)* | 512 |

> **Produktions-Builds** (`PROD_BUILD=ON`) setzen `ESP3D_LOG=0` — alle vier Makros werden zu nichts kompiliert, kein Laufzeit-Overhead. Um während der Entwicklung eine ausführliche `esp3d_log()`-Ausgabe zu aktivieren, ändern Sie `set(ESP3D_LOG_LEVEL 3)` in `set(ESP3D_LOG_LEVEL 4)` im `else()`-Zweig von `cmake/dev_tools.cmake` (betrifft nur `--dev`-Builds).

---

## Ausgabeformat

Jeder Aufruf von `esp3d_log_output()` setzt die Zeile in der folgenden Reihenfolge zusammen:

```
<PREFIX><TIMESTAMP><COLOR>[filename:line] function(): <message><COLOR_RESET>\n
```

**Beispiel** (mit `ESP3D_LOG_PREFIX=";"`, `ESP3D_LOG_TIMESTAMP=1`, `DISABLE_COLOR_LOG=1`):

```
;[+0042.318] [esp3d_serial_client.cpp:127] begin(): Serial transport initialized
```

### Farb-Tags

| Level | ANSI-Farbe | Einfacher Tag (`DISABLE_COLOR_LOG=1`) |
|---|---|---|
| ALL (verbose) | Cyan `\e[0;36m` | `[LOG]` |
| ERROR | Rot `\e[0;31m` | `[ERR]` |
| WARNING | Fett gelb `\e[1;33m` | `[WNG]` |
| DEBUG | Fett magenta `\e[1;95m` | `[DBG]` |

### Mehrzeilige Nachrichten

Wenn der Formatstring `\n` oder `\r` enthält, teilt `esp3d_log_output()` an diesen Zeichen. Die erste Teilzeile erhält den vollständigen Kopf `[file:line] func():`; die folgenden Teilzeilen werden auf die gleiche Breite eingerückt, um sie visuell auszurichten:

```
;[+0042.319] [esp3d_socket_client.cpp:88] connect(): Resolving host: 192.168.1.100
;                                                      port: 8080
;                                                      timeout: 5000 ms
```

### Threadsicherheit

`esp3d_log_output()` verwendet ein FreeRTOS-Mutex (`s_log_mutex`), das von `esp3d_log_init()` erstellt wird. Alle statischen Formatierungspuffer (`msg_buf`, `header_buf`, `indent_buf`, `line_buf`) werden durch dieses Mutex geschützt, sodass gleichzeitige Log-Aufrufe aus mehreren Tasks (z. B. der LVGL-Task auf Core 1 und `esp3d_serial_rx_task` auf Core 0) sicher serialisiert werden. Wenn das Mutex nicht innerhalb von 200 ms erworben werden kann, wird die Zeile **ohne Fehlermeldung verworfen**, anstatt zu blockieren.

Aufrufe, die vor `esp3d_log_init()` erfolgen (früher Bootvorgang, vor dem Scheduler), laufen ohne Konflikte ab – die Mutex-Prüfung wird übersprungen, wenn `s_log_mutex` noch `NULL` ist.

---

## Backends

Pro Build ist nur ein Backend aktiv, das zur Compile-Zeit über `ESP3D_LOG_BACKEND` ausgewählt wird. Jedes Backend implementiert dieselbe Schnittstelle mit vier Funktionen, die in `esp3d_log_backend.h` definiert ist:

```c
typedef struct {
    void (*init)(void);                       // called once from esp3d_log_init()
    void (*write)(const char *data, int len); // called per formatted line
    void (*flush)(void);                      // called after each write()
    void (*deinit)(void);                     // release resources
} esp3d_log_backend_t;

// Provided by exactly one backend source file (linked at compile time):
const esp3d_log_backend_t *esp3d_log_get_backend(void);
```

### Übersicht der Backend-Auswahl

```mermaid
graph TD
    subgraph "components/esp3d_log/ (Komponentenbibliothek)"
        CORE2["esp3d_log.c\nesp3d_log_init() ruft auf\nesp3d_log_get_backend()"]
    end

    subgraph "Auswahl zur Compile-Zeit (Wert von ESP3D_LOG_BACKEND)"
        S0{"0 - Seriell"}
        S1{"1 - SD-Karte"}
        S2{"2 - UART2"}
        S3{"3 - Telnet"}
        S4{"4 - WebSocket"}
        S5{"5 - USB CDC"}
    end

    subgraph "Backend-Objektdateien"
        F0["backends/esp3d_log_serial.c\nin dieser Komponente\n(keine Abhängigkeit von der App)"]
        F1["main/modules/log/sd/\nesp3d_log_sd_backend.cpp\n(in libmain.a)"]
        F2["main/modules/log/uart2/\nesp3d_log_uart2_backend.cpp\n(in libmain.a)"]
        F3["main/modules/log/telnet/\nesp3d_log_telnet_backend.cpp\n(in libmain.a)"]
        F4["main/modules/log/websocket/\nesp3d_log_websocket_backend.cpp\n(in libmain.a)"]
        F5["main/modules/log/usb_cdc/\nesp3d_log_usb_cdc_backend.cpp\n(in libmain.a)"]
    end

    CORE2 --> S0 & S1 & S2 & S3 & S4 & S5
    S0 --> F0
    S1 --> F1
    S2 --> F2
    S3 --> F3
    S4 --> F4
    S5 --> F5
```

### Warum die Backends 1–5 in `main/` liegen

Die Komponente `esp3d_log` muss ohne Abhängigkeiten bleiben, damit sie in jeden Build eingebunden werden kann. Die Backends 1–5 hängen von Diensten auf Anwendungsebene ab (`ESP3DSd`, Netzwerkdienste usw.), von denen die Komponente nichts wissen darf. Sie liegen daher in `main/modules/log/` und werden von `main/CMakeLists.txt` bedingt zum Build hinzugefügt — niemals mehr als eines gleichzeitig, da jedes seine eigene `esp3d_log_get_backend()` bereitstellt und zwei davon beim Linken kollidieren würden. In `components/esp3d_log/CMakeLists.txt` kompiliert ein einzelner Zweig (`ESP3D_LOG_BACKEND` von 1 bis 5) in der Komponente nichts; jeder andere Wert greift mit einer Warnung auf seriell zurück. Ein Backend hinzufügen = diesen Bereich und `main/CMakeLists.txt` erweitern.

### Das Linker-Flag `-u esp3d_log_get_backend`

`components/esp3d_log/CMakeLists.txt` fügt das Folgende hinzu, sobald `ESP3D_LOG_BACKEND != 0` ist:

```cmake
target_link_libraries(${COMPONENT_LIB} INTERFACE "-u esp3d_log_get_backend")
```

**Dieses Flag ist zwingend erforderlich.** Ohne es schlagen die Backends 1–5 beim Linken mit dem Fehler "undefined reference to `esp3d_log_get_backend`" fehl, obwohl die `.cpp`-Datei des Backends fehlerfrei kompiliert. Ursache: ESP-IDF linked `libmain.a` genau einmal und *vor* der Bibliothek dieser Komponente. Zum Zeitpunkt, zu dem der Verweis aus `esp3d_log.c.obj` sichtbar wird, ist der Linker bereits über `libmain.a` hinaus und wird sie nicht erneut betrachten. Das `-u`-Flag erzwingt, dass das Symbol vom allerersten Anfang des Linkvorgangs an als "benötigt" behandelt wird und holt das Objekt aus `libmain.a` heraus, unabhängig von der Scan-Reihenfolge — dasselbe Idiom, das auch die eigenen Komponenten von ESP-IDF verwenden (z. B. `components/esp_timer/CMakeLists.txt`).

> **Verwenden Sie immer ein frisches Build-Verzeichnis, wenn Sie `ESP3D_LOG_BACKEND` ändern.** Ein vorhandenes `build/`-Verzeichnis kann stillschweigend das alte Backend behalten, ohne einen Fehler oder eine Warnung auszugeben.

---

### Details zu den Backends

#### Backend 0 — Seriell (Standard)

**Datei:** `components/esp3d_log/backends/esp3d_log_serial.c`  
**Status:** Implementiert. Immer verfügbar, ohne Abhängigkeit auf Anwendungsebene.

- Schreibt über `esp_log_write(ESP_LOG_ERROR, "[ESP3D-X]", ...)`, damit die Ausgabe die eigene Log-Level-Filterung von ESP-IDF übersteht.
- `init()` unterdrückt alle anderen ESP-IDF-Log-Tags (`wifi`, `sdmmc`, `vfs_fat_sdmmc` usw.) mit `esp_log_level_set("*", ESP_LOG_NONE)`, um die Konsole sauber zu halten — außer wenn `SHOW_ESP_LOG` definiert ist.
- `flush()` ruft `fflush(stdout)` auf.

#### Backend 1 — SD-Karte

**Datei:** `main/modules/log/sd/esp3d_log_sd_backend.cpp`
**Status:** Implementiert. Erfordert `SD_CARD_SERVICE=ON` (erzwungen durch `cmake/sanity_check.cmake`).
**Abhängigkeit:** `ESP3DSd` (`main/modules/filesystem/esp3d_sd.h`)

Asynchron seit a14 (ein Log-Client ist ein Beobachter, er darf das beobachtete System niemals stören):

- `write()` blockiert nie und greift nie auf die SD-Karte zu: Die gesamte Zeile wird in einen statischen 4-KB-Stream-Puffer kopiert oder verworfen und gezählt, wenn der Puffer voll ist.
- Ein Writer-Task mit niedriger Priorität (Kern 0) leert den Puffer alle 200 ms: ein open / append / close pro Flush, pro Flush begrenzt, damit die gemeinsame Belegung der SD-Karte kurz bleibt; bei einer meldet `accessFS()`, dass die SD-Karte beschäftigt ist, wird später erneut versucht.
- Zeilen, die geloggt werden, bevor die SD-Karte eingebunden ist, bleiben erhalten (bis zur Puffergröße); jeder Boot startet mit einem Marker `===== boot (reset reason: …) =====`; verworfene Zeilen werden in der Datei vermerkt.
- Rotation bei 1 MB: `/esp3dlog.txt` wird in `/esp3dlog.old.txt` umbenannt (die vorherige wird ersetzt).

Details und Sequenzdiagramm: [logging_backends.md](logging_backends.md#backend-1--sd-card).

#### Backend 2 — Sekundäres UART

**Datei:** `main/modules/log/uart2/esp3d_log_uart2_backend.cpp`  
**Status:** Implementiert. **Kein Board in diesem Repo definiert derzeit die erforderlichen Pins.**

Dieses Backend setzt voraus, dass die `board_config.h` des Zielboards eine UART definiert, die **tatsächlich getrennt** von der primären seriellen CNC-Verbindung ist (`UART_PORT_IDX`):

```c
#define ESP3D_LOG_UART_PORT_IDX  UART_NUM_1   // not UART_PORT_IDX
#define ESP3D_LOG_UART_TX_PIN    GPIO_NUM_xx
#define ESP3D_LOG_UART_RX_PIN    GPIO_NUM_xx
// optional — defaults to 115200 if omitted:
#define ESP3D_LOG_UART_BAUD_RATE_BPS 115200
```

Fehlt einer der ersten drei Defines, wird beim Kompilieren ein `#error` ausgelöst — es gibt keinen Rückfall auf die Pins eines anderen Ports.

- `init()` installiert den UART-Treiber mit einem TX-Ringpuffer von 512 Bytes (per ISR geleert, daher kopiert `write()` hinein und gibt sofort zurück) und einem RX-Puffer von 256 Bytes (vom Treiber verlangt, wird aber nie gelesen — dies ist ein reiner Log-Kanal in eine Richtung).
- `write()` ruft `uart_write_bytes()` auf. Sicher aus jedem Task aufrufbar, auch aus LVGL.
- `flush()` ist ein No-op — blockierendes Warten auf `uart_wait_tx_done()` würde hier den aufrufenden Task anhalten.

#### Backend 3 — Telnet

**Datei:** `main/modules/log/telnet/esp3d_log_telnet_backend.cpp`  
**Status:** Implementiert. Erfordert `SOCKET_SERVER_SERVICE=ON` (wird von `cmake/sanity_check.cmake` erzwungen).  
**Abhängigkeit:** `ESP3DSocketServer` (`main/modules/socket_server/esp3d_socket_server.h`)

Verwendet den vorhandenen Telnet-/Raw-TCP-Konsole-Server des Projekts, anstatt einen zweiten aufzusetzen:

- `write()` erzeugt genau ein `ESP3DMessage` (`ESP3DClient::newMsg(..., ESP3DClientType::socket_server, ...)`) und übergibt es an `esp3dSocketServer.process()` — derselbe Pfad, den auch jeder andere socketgebundene Text nimmt. `process()` reiht nur ein (mutex-geschützt) ein und gibt sofort zurück, sicher aus jedem Task, auch aus LVGL.
- Bis tatsächlich ein Telnet-Client verbunden ist, geschieht nichts (`isConnected()`-Prüfung) — keine Netzwerkabhängigkeit beim frühen Boot.
- **Reentrancy-Schutz** (`s_in_write`): `process()` ruft selbst `esp3d_log_e()` auf, wenn die Warteschlange voll ist. Ohne den Schutz würde das `write()` über `esp3d_log_output()` erneut betreten und bei dauerhaft voller Warteschlange ins Unendliche rekursiv aufrufen.

> `SOCKET_SERVER_SERVICE` und `SOCKET_CLIENT_SERVICE` (CNC über WiFi) schließen sich gegenseitig aus — das Telnet-Backend kann nicht mit CNC-over-WiFi-TCP-Varianten verwendet werden.

#### Backend 4 — WebSocket

**Datei:** `main/modules/log/websocket/esp3d_log_websocket_backend.cpp`  
**Status:** Implementiert. Erfordert gemeinsam `WIFI_SERVICE=ON`, `WEB_SERVICES=ON` und `WS_SERVER_SERVICE=ON` (wird von `cmake/sanity_check.cmake` erzwungen).  
**Abhängigkeit:** `ESP3DWsDataService` (`main/modules/websocket_server/esp3d_ws_data_service.h`)

Verwendet den vorhandenen WS-Datenserver auf dieselbe Weise, wie das Telnet-Backend `esp3dSocketServer` verwendet:

- `write()` erzeugt genau ein `ESP3DMessage` (`ESP3DClient::newMsg(..., ESP3DClientType::websocket_server, ...)`) und übergibt es an `esp3dWsServerDataService.process()`, was in `httpd_ws_send_frame_async()` endet — die ESP-IDF-`httpd`-API, die ausdrücklich dafür ausgelegt ist, sicher aus jedem Task aufgerufen zu werden.
- Bis ein WS-Client verbunden ist, geschieht nichts (`isConnected()`-Prüfung).
- **Reentrancy-Schutz** (`s_in_write`): strenger nötig als beim Telnet-Backend — `process()` ruft bei jedem einzelnen Aufruf bedingungslos `esp3d_log()` auf (nicht nur bei einem Fehler). Ohne den Schutz würde schon der allererste Aufruf sofort wieder in `write()` eintreten und endlos rekursiv aufrufen.

- Broadcast-ID (a14-Fix): Die Nachricht wird mit `request_id.id = 0` gesendet; der von `newMsg()` gesetzte Zeitstempel ließ `process()` an einen nicht vorhandenen Socket senden. Das Telnet-Backend erhielt denselben Fix.

> Keine PiBot-Variante liefert diese Kombination standardmäßig aus — alle WiFi-Varianten verwenden `SOCKET_CLIENT_SERVICE`, das sich mit `WS_SERVER_SERVICE` gegenseitig ausschließt. Zum Testen dieses Backends wird eine temporäre eigene Variante mit `WS_SERVER_SERVICE=ON` benötigt (und `WEBUI_SERVER=ON`, um eine damit nicht zusammenhängende Compile-Lücke in `esp3d_http_service.cpp` zu umgehen).

#### Backend 5 — USB CDC (a14)

**Datei:** `main/modules/log/usb_cdc/esp3d_log_usb_cdc_backend.cpp`
**Status:** Implementiert. Erfordert `USB_CDC_DEVICE_SERVICE=ON` (wird von `cmake/sanity_check.cmake` erzwungen). Konstante `ESP3D_LOG_BACKEND_USB_CDC` = 5.
**Abhängigkeit:** Treiber `usb_cdc_device` (CDC #1 = Logs, CDC #0 = Befehle)

Dasselbe Design wie das SD-Backend: statischer Stream-Puffer von 4 KB, Writer-Task mit niedriger Priorität, der nur nach CDC #1 schreibt, solange ein Terminal den Port offen hält (DTR). Er installiert TinyUSB nie (das tut der USB-CDC-Befehlsclient). Details: [logging_backends.md](logging_backends.md#backend-5--usb-cdc-1-a14).

---

## Laufzeit-Hooks

Seit 2026-07 leitet `esp3d_log_output()` jeden Log-Aufruf **zusätzlich zum** normalen Backend-Write an registrierte Hooks weiter. `esp3d_log` bleibt völlig unabhängig davon, was ein Hook mit der Nachricht macht.

```c
// esp3d_log.h
typedef void (*esp3d_log_hook_t)(int level, const char *message);

#define ESP3D_LOG_HOOKS_MAX 2   // fixed-size slots — no dynamic allocation

bool esp3d_log_register_hook(esp3d_log_hook_t hook);   // false if full or NULL
void esp3d_log_unregister_hook(esp3d_log_hook_t hook); // no-op if not found
```

- **`level`** — eine von `ESP3D_LOG_LEVEL_ERROR / WARNING / DEBUG / ALL`.
- **`message`** — eine einfach formatierte Meldung (ohne Datei-/Zeilen-/Zeitstempel-Zusatz), nur gültig für die Dauer des Aufrufs. Sie sollte bei Bedarf kopiert werden.
- **Die Level-Filterung ist Aufgabe des Hooks** — `esp3d_log` gibt jeden Aufruf unverändert weiter.
- Wenn `ESP3D_LOG == 0` (Produktion), werden `register_hook` und `unregister_hook` als No-Op-Stubs kompiliert — um die Registrierungsaufrufe ist keine `#if ESP3D_LOG`-Bedingung nötig.
- Ein dritter Aufruf von `register_hook()` (über `ESP3D_LOG_HOOKS_MAX = 2` hinaus) gibt `false` zurück.
- **Wird ausgelöst, nachdem das Log-Mutex freigegeben wurde (a14).** Die Meldung wird in einen lokalen Puffer kopiert (`msg_buf` ist ein gemeinsamer statischer Puffer, den eine andere Task überschreiben kann), das Mutex wird wieder freigegeben, und erst danach laufen die Hooks. Eine Auslösung unter dem Mutex (das nicht rekursiv ist) verursachte eine Blockierung von 200 ms und eine verworfene Zeile bei jeder gehookten Log-Meldung, wenn ein Hook seinerseits eine Meldung loggte.
- **Reentrancy-Schutz (`s_hook_dispatch_active`, a14).** Solange eine Auslösung läuft, werden verschachtelte Auslösungen übersprungen, damit ein Hook, der selbst wieder loggt, nicht rekursiv wird; die verschachtelte Zeile wird weiterhin an das Backend geschrieben.

```mermaid
sequenceDiagram
    participant Caller
    participant Core as esp3d_log_output()
    participant Backend as Aktives Backend
    participant Hook as onLogHook
    participant Hist as esp3d_system_message_history

    Caller->>Core: esp3d_log_e("message")
    Core->>Core: Format + Aufteilung in mehrere Zeilen
    Core->>Backend: write(formatted_line)
    Core->>Core: Nachricht kopieren, Log-Mutex freigeben
    Core->>Hook: hook(ESP3D_LOG_LEVEL_ERROR, "message") (wird übersprungen, wenn bereits ein Dispatch läuft)
    Hook->>Hook: level == ERROR?
    Hook->>Hist: esp3d_system_message_add(error, "message")
    Hist->>Hist: In Deque einfügen (max. 20 Einträge)
    Hist->>Values: esp3dXValues.set_value(local_message_history, ...)
```

### Referenz-Consumer: `esp3d_system_message_history`

`main/core/esp3d_system_message_history.cpp` registriert einen Hook, der Meldungen der Fehlerstufe in eine kleine volatile Historie schreibt (nur RAM, maximal 20 Einträge, beim Neustart geleert), die in der **Local**-Nachrichtenliste des Firmware-Statusbildschirms angezeigt wird:

```c
// main/core/esp3d_system_message_history.cpp
static void onLogHook(int level, const char *message) {
    if (level == ESP3D_LOG_LEVEL_ERROR) {
        esp3d_system_message_add(ESP3DSystemMessageType::error, message);
    }
}

void esp3d_system_message_hook_log_errors() {
    esp3d_log_register_hook(onLogHook);
}
```

Einmalig registriert aus `UIManager::initialize()` in `main/display/esp3d_ui.cpp` — erst wenn ein Bildschirm vorhanden ist, auf dem Fehler angezeigt werden können. Jeder vorhandene Aufruf von `esp3d_log_e(...)` in der Firmware erscheint dann automatisch auf diesem Bildschirm, ohne dass Änderungen an den Aufrufstellen nötig sind.

### Wann ein Hook oder ein direkter Aufruf zu verwenden ist

| Situation | Empfohlener Ansatz |
|---|---|
| Vorhandenes `esp3d_log_e(...)` soll zusätzlich einen Consumer versorgen | **Einen Hook registrieren** — keine Änderung an der Aufrufstelle nötig |
| Das Ereignis ist keine Fehlermeldung (z. B. eine UI-Warnung) | **Den Consumer direkt aufrufen** — `esp3d_system_message_add(warning, ...)` umgeht den Hook vollständig |

---

## Initialisierungsablauf

`esp3d_log_init()` wird einmalig aus `ESP3DX::begin()` in `main/main.cpp` aufgerufen:

```mermaid
flowchart LR
    A["esp3d_log_init()"]
    B["FreeRTOS-Mutex erstellen\ns_log_mutex"]
    C["Lautstärke ESP-IDF\nLog-Tags (wifi, sdmmc, …)\nunterdrücken, außer bei SHOW_ESP_LOG"]
    D["esp3d_log_get_backend()\n→ aktiver Backend-Deskriptor"]
    E["backend->init()"]

    A --> B --> C --> D --> E
```

---

## Datenfluss

```mermaid
flowchart TD
    A["esp3d_log_e('Failed: %d', err)"]
    B{{"Level-Prüfung:\nESP3D_LOG >= 1?"}}
    C["esp3d_log_output(\n  ESP3D_LOG_LEVEL_ERROR, LOG_COLOR_ERROR,\n  __FILE__, __LINE__, __FUNCTION__,\n  'Failed: %d', err\n)"]
    D["Mutex sperren (200 ms oder verwerfen)"]
    E["vsnprintf → msg_buf\nz. B. 'Failed: 5'"]
    F{{"s_hooks[i] != NULL?\n(max. 2)"}}
    G["hook(ERROR, 'Failed: 5')"]
    H["Header-String erstellen:\n'[esp3d_serial_client.cpp:127] begin(): '"]
    I["Fortsetzungs-Einrückung erstellen\n(gleiche Breite wie der Header)"]
    J["Aufteilen an \\n / \\r"]
    K["write_line(color, header|indent, segment)"]
    L["Zeile zusammenstellen:\nPräfix + Zeitstempel + Farbe\n+ Header + Text + Reset + \\n"]
    M["backend->write(line_buf, len)"]
    N["backend->flush()"]
    O["Mutex freigeben"]

    A --> B
    B -->|"Ja"| C
    B -->|"Nein"| Z["(nichts - keine Kosten)"]
    P["msg_buf in einen lokalen Puffer kopieren"]
    C --> D --> E --> H --> I --> J --> K --> L --> M --> N --> P --> O --> F
    F -->|"Ja, kein Dispatch läuft"| G --> F
    F -->|"Fertig"| END["return"]
```

Hooks werden zuletzt ausgeführt, nachdem der Mutex freigegeben wurde (a14).

---

## Integrationsschnittpunkte

| Modul | Beziehung |
|---|---|
| `main/main.cpp` → `ESP3DX::begin()` | Ruft `esp3d_log_init()` beim Start auf |
| `main/display/esp3d_ui.cpp` → `UIManager::initialize()` | Ruft `esp3d_system_message_hook_log_errors()` auf, um den UI-Fehler-Hook zu registrieren |
| `main/core/esp3d_system_message_history.cpp` | Implementiert `onLogHook`; leitet Fehler an `esp3dXValues` (`local_message_history`) und die Firmware-Statusanzeige weiter |
| `main/modules/socket_server/` | Telnet-Backend (3) hängt von `esp3dSocketServer` ab |
| `main/modules/websocket_server/` | WebSocket-Backend (4) hängt von `esp3dWsServerDataService` ab |
| `main/modules/filesystem/esp3d_sd.h` | SD-Backend (1) hängt vom gemeinsamen SD-Zugriff ab — siehe [`shared_sd_mechanism_V2.md`](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md) |
| `cmake/dev_tools.cmake` | Setzt `ESP3D_LOG`, `ESP3D_LOG_BACKEND`, `ESP3D_LOG_TIMESTAMP`, `DISABLE_COLOR_LOG`, `ESP3D_LOG_BUFFER_SIZE` |
| `cmake/sanity_check.cmake` | Bricht mit einem fatalen Fehler ab, wenn SD-/Telnet-/WebSocket-Backends ohne ihre erforderlichen Dienste ausgewählt werden |

---

## Verwendungsbeispiele

**Routine-Trace — langfristig beibehalten, inaktiv, außer wenn `ESP3D_LOG=4`:**
```c
esp3d_log("Connection state: %d -> %d", old_state, new_state);
```

**Fokussierte Debug-Sitzung** — vorübergehend auf `_d` anheben und danach wieder zurücksetzen:
```c
esp3d_log_d("Parsed value=%d from '%s'", value, raw);
```

**Behebbarer / beeinträchtigter Zustand:**
```c
esp3d_log_w("MTU negotiation failed (status %d), using default: %d", status, mtu);
```

**Fehler, von dem der Benutzer erfahren muss** — wird über den Hook auch in der Firmware-Statusanzeige angezeigt:
```c
esp3d_log_e("Failed to connect to %s:%d", host, port);
```

**Formatierung von `uint64_t` (`%llu` von nanolib printf nicht unterstützt):**
```c
esp3d_log("Free heap: %s bytes", U64_STR(esp_get_free_heap_size()));
```

**Mehrzeilige Meldung — wird automatisch aufgeteilt und zum Ausrichten eingerückt:**
```c
esp3d_log("Connecting:\n  host=%s\n  port=%d\n  timeout=%dms", host, port, timeout_ms);
```
