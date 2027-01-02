---
title: "logging_backends — Implementierungen der Log-Ausgabe-Backends"
---

# logging_backends — Implementierungen der Log-Ausgabe-Backends

Dieses Modul enthält die fünf app-abhängigen Log-Ausgabe-Backends für das Subsystem `esp3d_log`: SD-Karte, sekundäre UART-Schnittstelle, Telnet, WebSocket und USB CDC (neu in a14). Eine vollständige Systemübersicht (Makros, Level-Steuerung, Format, Hooks, Build-Konfiguration) finden Sie in [esp3d_log.md](esp3d_log.md).

---

## Kontext

Die Komponente `esp3d_log` (`components/esp3d_log/`) bleibt bewusst ohne Abhängigkeiten, damit sie in jeden Build eingebunden werden kann. Backends, die von Diensten auf App-Ebene abhängen (Dateisystem, Netzwerk, UART-Treiber), können nicht in dieser Komponente liegen. Sie liegen hier — ein Unterverzeichnis pro Backend unter `main/modules/log/` — und werden von `main/CMakeLists.txt` bedingt eingebunden, wenn der entsprechende Wert `ESP3D_LOG_BACKEND` ausgewählt ist.

```
main/modules/log/
├── sd/
│   └── esp3d_log_sd_backend.cpp        # Backend 1: SD card
├── uart2/
│   └── esp3d_log_uart2_backend.cpp     # Backend 2: secondary UART
├── telnet/
│   └── esp3d_log_telnet_backend.cpp    # Backend 3: reuses esp3dSocketServer
├── websocket/
│   └── esp3d_log_websocket_backend.cpp # Backend 4: reuses esp3dWsServerDataService
└── usb_cdc/
    └── esp3d_log_usb_cdc_backend.cpp   # Backend 5: native USB CDC #1
```

Das abhängigkeitfreie serielle Backend (Wert 0) liegt in der Komponente unter `components/esp3d_log/backends/esp3d_log_serial.c` und ist immer verfügbar.

---

## Gemeinsame Schnittstelle

Jedes Backend implementiert dieselbe Struct mit vier Funktionen, die in `components/esp3d_log/esp3d_log_backend.h` definiert ist:

```c
typedef struct {
    void (*init)(void);                       // called once from esp3d_log_init()
    void (*write)(const char *data, int len); // called per formatted line
    void (*flush)(void);                      // called after each write()
    void (*deinit)(void);                     // release resources
} esp3d_log_backend_t;

// Each backend source file provides exactly one of these:
const esp3d_log_backend_t *esp3d_log_get_backend(void);
```

Der zentrale Dispatcher (`esp3d_log_output()` in `esp3d_log.c`) ruft `backend->write()` für jede formatierte Zeile auf und unmittelbar danach `backend->flush()`. Der an `write()` übergebene `data`-Zeiger ist ein statischer Puffer, der nur für die Dauer dieses Aufrufs gültig ist — Backends müssen ihn synchron verarbeiten oder kopieren.

### Compile-Guard

Alle fünf Backends werden durch dieselbe Bedingung gesteuert, die auch der Kern verwendet:

```cpp
#if ESP3D_LOG || ESP3D_X_BENCHMARK
// ... implementation ...
#endif
```

Backends nehmen daher auch an Benchmark-Builds (`ESP3D_X_BENCHMARK`) teil, wenn das allgemeine Logging deaktiviert ist.

---

## Gemeinsame Design-Prinzipien

Alle fünf Backends folgen denselben Einschränkungen:

| Prinzip | Begründung |
|---|---|
| **Den aufrufenden Task niemals blockieren** | `write()` kann aus dem LVGL-Task auf Core 1 aufgerufen werden. Jede Blockierung dort verzögert das Rendern der Benutzeroberfläche. |
| **Best-Effort / Verwerfen bei Belegung** | Erneute Versuche oder Warten in `write()` würden einen Log-Aufruf in ein Flow-Control-Ereignis verwandeln, das Echtzeit-Tasks anhalten kann. Die Backends für SD und USB CDC puffern Zeilen in einem statischen RAM-Stream-Puffer, der von einem eigenen Task mit niedriger Priorität geleert wird, und verwerfen Zeilen (und zählen sie), wenn er voll ist. |
| **Keine Heap-Allokierung** | Statische Initialisierer, statische Puffer und Tasks, nur lokal auf dem Stack liegender Zustand; kein `malloc()` innerhalb von `write()`. |
| **Reentrancy-Guard, wo nötig** | Einige Backends laufen über Dienste, die intern `esp3d_log_*` aufrufen und dadurch einen Wiedereintrittspfad über `esp3d_log_output()` erzeugen. Ein `volatile bool s_in_write` verhindert unendliche Rekursion. |
| **`flush()` ohne Funktion außer beim seriellen Backend** | SD und USB CDC arbeiten asynchron (ihr Writer-Task macht den Flush). UART2 und WebSocket müssten auf das Ablaufen der Hardware warten und dabei blockieren. Nur das serielle Backend macht einen Flush (`fflush(stdout)`). |

---

## Backend 1 — SD-Karte

**Datei:** `main/modules/log/sd/esp3d_log_sd_backend.cpp`
**Erfordert:** `SD_CARD_SERVICE=ON` (wird von `cmake/sanity_check.cmake` erzwungen)
**Abhängigkeit:** `ESP3DSd` über `filesystem/esp3d_sd.h`, statischer FreeRTOS-Stream-Puffer und Task

In a14 neu geschrieben nach einer Regel aus [esp3d_log_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md): Ein Log-Client ist ein Beobachter, er darf das beobachtete System niemals stören.

```mermaid
sequenceDiagram
    participant Task as Logging-Task
    participant W as sd_log_write()
    participant BUF as Stream-Puffer (4 KB, statisch)
    participant WT as sd_log-Task (Kern 0, idle+1)
    participant SD as ESP3DSd

    Task->>W: write(line, len) unter dem Mutex esp3d_log_output()
    alt nicht genug Platz für die gesamte Zeile
        W->>W: s_dropped++ (Zeile verworfen)
    else
        W->>BUF: xStreamBufferSend(line, 0 timeout)
    end
    loop alle 200 ms (oder wenn Daten eintreffen)
        WT->>BUF: bis zu 512 B empfangen
        alt SD nicht eingebunden oder accessFS() belegt
            WT->>WT: Chunk behalten, später erneut versuchen
        else SD verfügbar
            WT->>SD: open("/esp3dlog.txt", "a")
            WT->>SD: Boot-Marker (erster Flush) oder "log continued" (nach einer Rotation)
            WT->>SD: Chunk + bis zu 8 weitere Chunks schreiben
            WT->>SD: "[log] N line(s) dropped" sofern vorhanden, am Zeilenende
            WT->>SD: schließen, bei > 1 MB rotieren, releaseFS()
        end
    end
```

### Behaviour

- **`write()` blockiert nie und greift die SD nie an.** Es kopiert die gesamte Zeile in einen statischen 4-KB-RAM-Stream-Puffer (`SD_LOG_BUF_SIZE`), oder verwirft sie und zählt sie, wenn der Puffer voll ist (ganze Zeile oder nichts: eine teilweise Zeile würde die Datei beschädigen). Verliert ist der Beobachter, nie das System.
- **Ein dedizierter Schreib-Task entleert den Puffer** (`sd_log`, 4 KB statischer Stack, Priorität `tskIDLE_PRIORITY + 1`, an Kern 0 gebunden, nicht auf dem LVGL-Kern). Er wacht alle 200 ms auf (`SD_LOG_FLUSH_MS`) und schreibt in Blöcken von 512 Bytes: ein open / append / close pro Flush, nicht pro Zeile, begrenzt auf 8 zusätzliche Blöcke (`SD_LOG_MAX_CHUNKS_PER_FLUSH`), damit die SD für die anderen SD-Nutzer nur kurz blockiert wird. Die Tasks, die loggen (serielles RX, Gcode-Host, LVGL), warten nie auf SD-I/O.
- **Bootzeilen bleiben erhalten.** Zeilen, die geloggt werden, bevor die SD eingebunden ist, bleiben im Puffer (bis zu dessen Größe) und werden geschrieben, sobald die SD verfügbar ist.
- **Boot-Marker.** Die Datei sammelt Boots (Anhängemodus): Der erste Flush schreibt `===== boot (reset reason: <reason>) =====` (`esp3d_hal::resetReason()`). Nach einer Rotation beginnt die neue Datei mit `===== log continued (boot reset reason: <reason>) =====`.
- **Verworfene Zeilen werden gemeldet** als `[log] N line(s) dropped (log buffer full)`, und zwar nur, wenn die bisher geschriebenen Daten eine Zeile beenden, damit der Hinweis nie in der Mitte einer Zeile landet.
- **Rotation statt Kürzung.** Ab `SD_LOG_MAX_SIZE` (1 MB) wird `/esp3dlog.txt` in `/esp3dlog.old.txt` umbenannt (die vorherige alte Datei wird ersetzt) und eine neue Datei beginnt.
- **Gemeinsame SD.** Der Schreib-Task beansprucht die SD nur für die wenigen ms eines Flushs und versucht es später einfach erneut, wenn `accessFS()` meldet, dass sie belegt ist (Job läuft, MCU mit geteilter SD).
- **`flush()` ist ein No-op** (asynchron konzipiert). `init()` erstellt den Stream-Puffer und den Task, alles statisch alloziert (Backend nur für Debug). Kann der Puffer nicht erstellt werden, wird jedes `write()` verworfen.
- **Ein Schreib-Task / ein Lese-Task**, wie es FreeRTOS-Stream-Puffer verlangen: `write()` wird immer unter dem Mutex `esp3d_log_output()` aufgerufen, und der Schreib-Task ist der einzige Leser.

### Consequence

Während eines aktiven Jobs oder während die SD an anderer Stelle belegt ist, warten Zeilen im Puffer, anstatt verloren zu gehen, solange sie in 4 KB passen. Siehe [`shared_sd_mechanism_V2.md`](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md) für das SD-Arbitrierungsmodell.

---

## Backend 2 — Sekundäres UART

**Datei:** `main/modules/log/uart2/esp3d_log_uart2_backend.cpp` **Erforderlich:** Das Board `board_config.h` muss drei Makros definieren (siehe unten). **Kein Board in diesem Repo definiert sie derzeit.** **Abhängigkeit:** ESP-IDF `driver/uart.h`, `driver/gpio.h`

### Erforderliche Board-Definitionen

```c
// Must be a UART port genuinely separate from UART_PORT_IDX (the CNC serial link).
#define ESP3D_LOG_UART_PORT_IDX   UART_NUM_1    // e.g. UART_NUM_1 or UART_NUM_2
#define ESP3D_LOG_UART_TX_PIN     GPIO_NUM_xx
#define ESP3D_LOG_UART_RX_PIN     GPIO_NUM_xx
// Optional — defaults to 115200 if omitted:
#define ESP3D_LOG_UART_BAUD_RATE_BPS  115200
```

Fehlt einer der ersten drei, wird beim Kompilieren ein `#error` mit einer erläuternden Meldung ausgelöst. Es gibt keinen stillen Fallback. Die Pins der primären UART-Schnittstelle lautlos wiederzuverwenden, würde die CNC-Kommunikation beschädigen.

### Verhalten

- **`init()`** installiert den UART-Treiber mit:
  - TX-Ringpuffer: 512 Bytes (wird von der ISR geleert — `write()` kopiert die Daten und gibt sofort zurück)
  - RX-Ringpuffer: 256 Bytes (von der ESP-IDF-Treiber-API gefordert; wird nie gelesen — dies ist ein Einweg-Logkanal)
  - Schlägt ein ESP-IDF-Init-Aufruf fehl, bleibt `s_initialized` auf `false`, und alle weiteren `write()`-Aufrufe sind No-ops.
- **`write()`** ruft `uart_write_bytes()` auf. Sicher aus jedem Task, einschließlich LVGL.
- **`flush()`** ist ein No-op — ein Blockieren auf `uart_wait_tx_done()` würde den aufrufenden Task anhalten.
- **`deinit()`** ruft `uart_driver_delete()` auf, um den Port freizugeben.

### Tests

Da heute kein Board die erforderlichen Pins definiert, besteht das Prüfen, ob das Backend kompiliert, darin, die drei Defines vorübergehend mit beliebigen `GPIO_NUM_*`-Werten in die `board_config.h` eines Boards einzufügen, zu bauen und anschließend zurückzunehmen.

---

## Backend 3 — Telnet

**Datei:** `main/modules/log/telnet/esp3d_log_telnet_backend.cpp`  
**Erfordert:** `SOCKET_SERVER_SERVICE=ON` (wird von `cmake/sanity_check.cmake` erzwungen)  
**Abhängigkeit:** `ESP3DSocketServer` über `socket_server/esp3d_socket_server.h`, `ESP3DClient` über `esp3d_client.h`

```mermaid
sequenceDiagram
    participant Task
    participant Backend als telnet_log_write()
    participant Server als esp3dSocketServer

    Task->>Backend: write(line, len)
    alt s_in_write == true
        Backend-->>Task: (Reentrancy-Guard - verwerfen)
    else
        Backend->>Server: isConnected()?
        alt kein Client verbunden
            Server-->>Backend: false
            Backend-->>Task: (stilles Verwerfen)
        else Client verbunden
            Server-->>Backend: true
            Backend->>Backend: s_in_write = true
            Backend->>Backend: ESP3DClient::newMsg(system, socket_server, data, len)
            Backend->>Server: process(msg)
            note over Server: nur in die Warteschlange einreihen (mutex-geschützt),<br>eigentliches Senden im eigenen Task des Socket-Servers
            Backend->>Backend: s_in_write = false
        end
    end
```

### Verhalten

- **Verwendet `esp3dSocketServer`** erneut, anstatt einen zweiten TCP-Server zu öffnen. Eine Log-Zeile wird zu einer `ESP3DMessage`, die über `ESP3DClientType::socket_server` geroutet wird — demselben Pfad, den jeder andere socketgebundene Text nimmt.
- **`process()` reiht nur in die Warteschlange ein.** Das eigentliche Schreiben in den Socket erfolgt später im eigenen Task des Socket-Servers (dessen Direktsendepfad Command-Antworten vorbehalten ist, niemals diesen systemursprünglichen Zeilen). `write()` kann daher aus jedem Task aufgerufen werden, einschließlich LVGL.
- **Broadcast-ID (Fix in a14).** `ESP3DClient::newMsg()` versieht `request_id` mit einem Zeitstempel, und der Socket-Server sendet nur eine Nachricht, deren ID 0 ist oder zu einem Client-Socket passt, daher wurden die Log-Zeilen verworfen. Das Backend setzt nun `msg->request_id.id = 0` (Broadcast an jeden verbundenen Client).
- **Keine Abhängigkeit beim frühen Boot-Vorgang.** Der Guard `isConnected()` gibt false zurück, bis tatsächlich ein Telnet-Client verbunden ist. Das Backend tut bis dahin nichts.
- **Reentrancy-Guard (`s_in_write`).** `ESP3DSocketServer::process()` ruft `esp3d_log_e()` auf, wenn seine Sendewarteschlange voll ist. Ohne den Guard würde dieser Fehler-Log-Eintrag über `esp3d_log_output()` erneut in `telnet_log_write()` eintreten und sich bei dauerhaft voller Warteschlange unbegrenzt rekursiv wiederholen.

### Build-Einschränkung

`SOCKET_SERVER_SERVICE` und `SOCKET_CLIENT_SERVICE` (CNC-over-WiFi TCP) schließen sich gegenseitig aus. Das Telnet-Backend kann nicht in CNC-over-WiFi-Varianten verwendet werden. Die Kompatibilitätstabelle finden Sie in [`feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md).

## Backend 4 — WebSocket

**Datei:** `main/modules/log/websocket/esp3d_log_websocket_backend.cpp`  
**Erfordert:** `WIFI_SERVICE=ON`, `WEB_SERVICES=ON` und `WS_SERVER_SERVICE=ON` zusammen (erzwingen durch `cmake/sanity_check.cmake`)  
**Abhängigkeit:** `ESP3DWsDataService` über `websocket_server/esp3d_ws_data_service.h`, `ESP3DClient` über `esp3d_client.h`

### Verhalten

- **Verwendet `esp3dWsServerDataService`** erneut, genau so wie das Telnet-Backend `esp3dSocketServer` verwendet. Eine Log-Zeile wird zu einer `ESP3DMessage`, die über `ESP3DClientType::websocket_server` geroutet wird.
- **Aufrufpfad: `process()` → `BroadcastTxt()` → `pushMsgTxt()` → `httpd_ws_send_frame_async()`.** Der letzte Aufruf ist die ESP-IDF-`httpd`-API, die dafür ausgelegt ist, sicher aus jedem Task aufgerufen zu werden — sie reiht den Frame in den eigenen Worker des httpd-Servers ein. `write()` ist aus jedem Task sicher, einschließlich LVGL.
- **Keine Abhängigkeit in der frühen Boot-Phase.** Die `isConnected()`-Prüfung gibt false zurück, bis ein WS-Client verbunden ist.
- **Broadcast-ID (Fix für a14).** Wie bei Telnet ist `msg->request_id.id = 0`: eine von null verschiedene ID ließ `process()` an diesen (nicht vorhandenen) Socket senden. Mit Authentifizierung gehen Broadcast-Daten nur an authentifizierte `/wsdata`-Sockets (siehe [websocket_server.md](websocket_server.md)); `process()` ruft den Authentifizierungsdienst nie auf, daher kann der Logging-Task damit nicht in einen Deadlock geraten.
- **Reentrancy-Schutz (`s_in_write`), strenger als bei Telnet.** `process()` ruft `esp3d_log()` bedingungslos bei *jedem* einzelnen Aufruf auf (nicht nur bei einem Fehler). Ohne den Schutz würde der allererste Backend-Aufruf sofort über `esp3d_log_output()` erneut in `ws_log_write()` eintreten und endlos rekursiv laufen.

### Build-Einschränkung

Keine PiBot-Variante liefert `WS_SERVER_SERVICE=ON` standardmäßig — alle WiFi-Varianten verwenden `SOCKET_CLIENT_SERVICE`, das sich gegenseitig mit `WS_SERVER_SERVICE` ausschließt. Um dieses Backend zu testen, wird eine temporäre eigene Variante benötigt. Beim Bauen einer solchen Variante sollte außerdem `WEBUI_SERVER=ON` aktiviert werden, um eine damit nicht zusammenhängende Compile-Lücke in `esp3d_http_service.cpp` zu vermeiden, die bei `WS_SERVER_SERVICE=ON` + `WEBUI_SERVER=OFF` auftritt.

---

## Backend 5 — USB CDC #1 (a14)

**Datei:** `main/modules/log/usb_cdc/esp3d_log_usb_cdc_backend.cpp`
**Erfordert:** `USB_CDC_DEVICE_SERVICE=ON` (erzwingen durch `cmake/sanity_check.cmake`; Board ESP32-S2 / S3 mit nativem USB)
**Abhängigkeit:** Treiber `usb_cdc_device` (`usb_cdc_device_connected()`, `USB_CDC_DEVICE_PORT_LOG`), statischer FreeRTOS-Stream-Puffer und Task

Das native USB-Gerät stellt zwei CDC-Ports bereit: CDC #0 überträgt Befehle (der USB-CDC-Befehlsclient), CDC #1 überträgt die Logs. Ihre Sitzungen sind unabhängig. Gleiches Design wie beim SD-Backend:

- **`write()` blockiert nie und greift USB nie an.** Er kopiert die Zeile in einen statischen 4-KB-Stream-Puffer oder verwirft und zählt sie, wenn der Puffer voll ist.
- **Ein Writer-Task mit niedriger Priorität** (`usb_log`, 3 KB statischer Stack, `tskIDLE_PRIORITY + 1`, Kern 0) leert den Puffer in 256-Byte-Chunks zu CDC #1 und wacht alle 50 ms auf, **nur solange ein Terminal diesen Port offen hält (DTR)**. Ein Host, der nicht liest, wird pro Schreibvorgang höchstens 100 ms lang erwartet.
- **Boot-Zeilen bleiben erhalten.** Zeilen, die protokolliert werden, bevor der Port geöffnet wird (Boot, TinyUSB noch nicht installiert), bleiben bis zu seiner Größe im Puffer; neuere Zeilen werden verworfen und gezählt, bis ein Terminal sie liest. Wenn ein Terminal den Port öffnet, erhält es einen Marker `===== log (reset reason: <reason>) =====`; verworfene Zeilen werden als `[log] N line(s) dropped (log buffer full)` gemeldet.
- **Dieses Backend installiert TinyUSB nie.** Der globale Treiber wird vom USB-CDC-Befehlsclient installiert, daher ist `USB_CDC_DEVICE_SERVICE` erforderlich. Ausgaben aus ROM / Bootloader und Panic-Meldungen sind nicht erreichbar.
- **Keine Rekursion:** Weder `write()` noch der USB-Schreibpfad ruft `esp3d_log` auf, daher gibt es keinen Reentrancy-Schutz.

Siehe [Hardware_Peripheral_Drivers.md](Hardware_Peripheral_Drivers.md), "Native USB Device".

---

## Vergleich der Schutzmechanismen gegen Wiedereintritt

| Backend | Schutz vorhanden | Auslöser für den Wiedereintritt |
|---|---|---|
| Seriell (0) | Nein | `esp_log_write()` ruft nicht zurück in `esp3d_log` |
| SD-Karte (1) | Nein | SD-Dateisystemoperationen rufen nicht zurück in `esp3d_log` |
| Sekundäre UART (2) | Nein | `uart_write_bytes()` ruft nicht zurück in `esp3d_log` |
| Telnet (3) | Ja (`s_in_write`) | `esp3dSocketServer::process()` ruft `esp3d_log_e()` bei einer vollen Warteschlange auf |
| WebSocket (4) | Ja (`s_in_write`) | `esp3dWsServerDataService::process()` ruft `esp3d_log()` bei jedem Aufruf auf |
| USB CDC (5) | Nein | Weder `write()` noch der USB-Schreibpfad ruft `esp3d_log` auf |

---

## Das Linker-Flag `-u esp3d_log_get_backend`

`components/esp3d_log/CMakeLists.txt` fügt hinzu:

```cmake
target_link_libraries(${COMPONENT_LIB} INTERFACE "-u esp3d_log_get_backend")
```

immer dann, wenn `ESP3D_LOG_BACKEND != 0` ist. **Dies nicht entfernen.** Ohne dieses Flag schlagen die Backends 1–5 beim Linken mit einem Fehler "undefined reference" fehl, obwohl die `.cpp`-Datei des Backends sauber kompiliert. Ursache: ESP-IDF durchsucht `libmain.a` (in dem sich diese Backends befinden) vor der Bibliothek dieser Komponente, sodass der Linker, wenn er die Referenz in `esp3d_log.c.obj` sieht, `libmain.a` bereits überschritten hat und es nicht erneut durchsucht. Das `-u`-Flag erzwingt, dass das Symbol vom Beginn des Linkens an als "benötigt" behandelt wird, und holt das Backend-Objekt aus `libmain.a` — unabhängig von der Suchreihenfolge; dasselbe Idiom, das auch die eigenen Komponenten von ESP-IDF verwenden.

> **Verwenden Sie immer ein neues Build-Verzeichnis, wenn Sie `ESP3D_LOG_BACKEND` wechseln.** Ein inkrementeller Build kann stillschweigend das zuvor kompilierte Backend behalten und ohne Fehler Erfolg melden.

---

## Ein neues Backend hinzufügen

1. **Erstellen Sie ein Unterverzeichnis** unter `main/modules/log/` (z. B. `main/modules/log/mybackend/`).

2. **Implementieren Sie die vier Funktionen** und die Factory nach dem Muster eines vorhandenen Backends:

```cpp
#include "esp3d_log_backend.h"

#if ESP3D_LOG || ESP3D_X_BENCHMARK

namespace {

void mybackend_init(void)   { /* open resources — or no-op */ }
void mybackend_flush(void)  { /* flush if buffered — or no-op */ }
void mybackend_deinit(void) { /* close/release — or no-op */ }

void mybackend_write(const char *data, int len) {
    if (!data || len <= 0) { return; }
    // Must never block. Drop on any busy condition.
    // Add a reentrancy guard (volatile bool s_in_write) if the
    // destination service internally calls any esp3d_log_* macro.
}

const esp3d_log_backend_t my_backend = {
    .init   = mybackend_init,
    .write  = mybackend_write,
    .flush  = mybackend_flush,
    .deinit = mybackend_deinit,
};

}  // namespace

extern "C" const esp3d_log_backend_t *esp3d_log_get_backend(void) {
    return &my_backend;
}

#endif
```

3. **Weisen Sie einen numerischen Wert zu** (z. B. `6`) und fügen Sie in `cmake/sanity_check.cmake` eine Voraussetzungsprüfung für die erforderlichen CMake-Service-Flags hinzu.

4. **Registrieren Sie es in `main/CMakeLists.txt`** im bedingten Block `ESP3D_LOG_BACKEND`, damit immer genau ein Backend-Unterverzeichnis zum Build hinzugefügt wird.

5. **Dokumentieren Sie es** in `cmake/dev_tools.cmake` (der Kommentar mit der Backends-Liste) und in [esp3d_log.md](esp3d_log.md) (die Backend-Tabelle in §4).

---

## Integrationspunkte

| Modul | Beziehung |
|---|---|
| [esp3d_log.md](esp3d_log.md) | Übergeordnetes System: Makros, Format-Pipeline, Mutex und Hook-Mechanismus, die diese Backends aufrufen |
| `components/esp3d_log/esp3d_log_backend.h` | Definiert `esp3d_log_backend_t` — die Schnittstelle, die alle Backends implementieren |
| `components/esp3d_log/esp3d_log.c` | Ruft `esp3d_log_get_backend()` bei der Initialisierung auf; ruft `write()` und `flush()` bei jedem Log-Ereignis auf |
| `main/modules/filesystem/esp3d_sd.h` | SD-Backend (1) verwendet `ESP3DSd::accessFS()` / `releaseFS()` — siehe [`shared_sd_mechanism_V2.md`](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md) |
| [socket_server.md](socket_server.md) | Telnet-Backend (3) hängt von `esp3dSocketServer` ab |
| [websocket_server.md](websocket_server.md) | WebSocket-Backend (4) hängt von `esp3dWsServerDataService` ab |
| `cmake/dev_tools.cmake` | Setzt `ESP3D_LOG_BACKEND` (Standard: `0`); der Kommentar listet alle gültigen Werte auf |
| `cmake/sanity_check.cmake` | Erzwingt die Service-Voraussetzungen für die Backends 1, 3, 4 und 5 |
| Treiber `usb_cdc_device` | USB-CDC-Backend (5) schreibt zu CDC #1; siehe [Hardware_Peripheral_Drivers.md](Hardware_Peripheral_Drivers.md) |
| `main/CMakeLists.txt` | Fügt basierend auf `ESP3D_LOG_BACKEND` genau ein Backend-Unterverzeichnis hinzu |
