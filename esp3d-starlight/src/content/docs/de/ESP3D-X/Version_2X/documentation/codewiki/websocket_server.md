---
title: "WebSocket-Server-Modul"
---

# WebSocket-Server-Modul

Das Modul `websocket_server` stellt dem ESP3D-X-Handbediengerät zwei unabhängige WebSocket-Endpunkte bereit, die auf demselben HTTP-Port laufen. Es handelt sich um einen **serverseitigen** Transport — im Gegensatz zum ausgehenden [websocket_client.md](websocket_client.md), der für die CNC-Konnektivität verwendet wird. Gemeinsam ermöglichen die beiden Endpunkte, dass eine entfernte, browserbasierte WebUI und externe Werkzeuge (PC-Dienstprogramme, Dateimanager) gleichzeitig über WiFi mit dem Handbediengerät kommunizieren.

> **Build-Guard:** Die beiden Dienste werden unabhängig voneinander über Kompilierzeit-Flags gesteuert.
> - `ESP3D_WEBUI_SERVER_FEATURE` → aktiviert `ESP3DWebUiService` (`/ws`)
> - `ESP3D_WS_SERVER_SERVICE_FEATURE` → aktiviert `ESP3DWsDataService` (`/wsdata`)
>
> Beide setzen voraus, dass WiFi und der HTTP-Server (`ESP3DHttpService`) laufen. Siehe [Network\_&\_Web\_Services.md](Network_and_Web_Services.md) für die Kompatibilitätsbeschränkungen der Funktionen.

---

## Architekturübersicht

```
ESP3DHttpService (esp_httpd)
  │
  ├── /ws    URI handler ──► ESP3DWebUiService   (subprotocol: webui-v3)
  │                                 │
  │                          inherits from
  │                                 │
  └── /wsdata URI handler ──► ESP3DWsDataService  (subprotocol: esp3d-v1)
                                    │
                             inherits from
                                    │
                            ESP3DWsService  (base class)
                                    │
                          ┌─────────┴──────────┐
                          │                    │
                   esp3dCommands        ESP3DAuthenticationService
                  (message routing)       (session management)
```

### Übersicht der Endpunkte

| Endpunkt | Klasse | Subprotokoll | Frame-Modi | Dateiübertragung |
|----------|-------|-------------|-------------|---------------|
| `/ws` | `ESP3DWebUiService` | `webui-v3` | TEXT (Befehle, Benachrichtigungen) · BINARY (roher CNC-Stream) | Nein |
| `/wsdata` | `ESP3DWsDataService` | `esp3d-v1` | TEXT (ESP-Befehle, G-Code) · BINARY (V1-Upload/Download) | **Ja** |

---

## Klassenhierarchie

### `ESP3DWsService` — Basis

```
class ESP3DWsService
  Public:
    begin(config)          → bool           // allocate client pool, record server handle
    handle()                                // periodic zombie purge
    end()                                   // disconnect all clients, free memory
    http_handler(req)      → esp_err_t      // single URI handler entry point
    process(msg)                            // outbound: broadcast or unicast message
    onOpen(req)            → esp_err_t      // virtual — called on WS upgrade
    onMessage(req)         → esp_err_t      // virtual — called on DATA frame
    onClose(fd)            → esp_err_t      // virtual — called on disconnect
    pushMsgToRxQueue(...)  → bool           // inbound: authenticate + dispatch to command pipeline
    pushMsgTxt(fd, msg)    → esp_err_t      // unicast text frame
    pushMsgBin(fd, msg)    → esp_err_t      // unicast binary frame
    BroadcastTxt(msg)      → esp_err_t      // text to all connected clients
    BroadcastBin(msg)      → esp_err_t      // binary to all connected clients
    clientsConnected()     → uint
    getClientSocketId(i)   → int            // fd of slot i, or -1 (mutex-protected snapshot)
    purgeZombieClients()                    // drop stale lwIP fds
    revoke(fd)                              // [ESP500]LOGOUT: stop broadcast data to fd (AUTHENTICATION)
  Protected:
    processTextFrame(fd, buf, len)          // buffer accumulation + line-flush to rx queue
    socketLevel(fd, has_session)            // per-line / per-frame level (AUTHENTICATION)
    setHttpSession(fd, id) / getHttpSession(fd, out)   // /ws: HTTP session the socket was opened with
    setAuthorized(fd, bool)                 // outbound filtering state
    checkSessions()                         // once a second from handle()
```

### `ESP3DWebUiService` — Endpunkt `/ws`

```
class ESP3DWebUiService : public ESP3DWsService
  process(msg)              // override: broadcast/unicast to WebUI clients
  pushNotification(msg)     // wrap as NOTIFICATION:<msg> TEXT frame, send with pushText()
  pushText(msg)             // TEXT to every /ws client (session checked per recipient)
  handle()                  // base handle() + close sockets whose HTTP session is gone
  onOpen(req)               // override: check HTTP session, register client, send currentID/activeID frames
  onMessage(req)            // override: accept TEXT commands + forward raw binary stream
  Private:
    hasValidSession(fd)     // AUTHENTICATION: true if the HTTP session is valid, else closes fd
```

Globale Instanz: `esp3dWsWebUiService`

### `ESP3DWsDataService` — Endpunkt `/wsdata`

```
class ESP3DWsDataService : public ESP3DWsService
  onOpen(req)               // override: register client, send welcome TEXT frame
  onMessage(req)            // override: route TEXT → base processTextFrame,
                            //           BINARY → V1 opcode dispatch
  onClose(fd)               // override: abortTransfer() then base onClose
  Private:
    _transfer               // ESP3DWsTransferInfo — single in-progress transfer slot
    handleStatusRequest()
    handleUploadStart()
    handleUploadPacket()
    handleUploadEnd()
    handleDownloadStart()
    handleDownloadPacketAck()
    handleDownloadEndAck()
    handleNak()
    handleCommand()
    refuseGuestFrame()      // AUTHENTICATION: status L reply to a guest binary frame
    sendFrame()
    sendDownloadPacket()
    abortTransfer()
```

Globale Instanz: `esp3dWsServerDataService`

---

## Kern-Datenstrukturen

### `ESP3DWebSocketConfig`

Wird an `ESP3DWsService::begin()` übergeben, um eine Service-Instanz zu initialisieren.

```c
struct ESP3DWebSocketConfig {
    httpd_handle_t server_handle;  // shared esp_httpd handle from ESP3DHttpService
    uint           max_clients;    // pool size; each slot allocates a per-client receive buffer
    esp3dSocketType type;          // websocket_server_webui  or  websocket_server_data
};
```

### `ESP3DWebSocketInfos`

Ein Slot pro verbundenem Client, der zum Zeitpunkt von `begin()` als flaches Array alloziert wird.

```c
struct ESP3DWebSocketInfos {
    int                     socket_id;    // lwIP fd; -1 = slot free
    struct sockaddr_storage source_addr;  // IPv4-in-IPv6 address filled on connect
    char                   *buffer;       // per-client receive accumulation buffer
    uint                    buf_position; // current write position in buffer
    // Only present when ESP3D_AUTHENTICATION_FEATURE is enabled:
    char session_id[25];       // /wsdata: session OWNED by the socket (pwd= login), cleared on close
    char http_session_id[25];  // /ws: HTTP cookie session the socket was opened with,
                               // REFERENCED (never cleared on close); the socket is
                               // closed as soon as that session is no longer valid
    bool authorized;           // /wsdata outbound filtering: broadcast data only when true
    uint32_t last_rx_ms;       // last received line / frame (stream inactivity timeout)
};
```

`authorized` ist eine zwischengespeicherte Kopie, die bei jeder empfangenen Zeile oder jedem Frame aktualisiert wird, denn der Sendepfad (`process()`, der auch vom WebSocket-Log-Backend aus dem Logging-Task verwendet wird) darf den Authentifizierungsdienst niemals aufrufen: Dieser Dienst schreibt Logs, während er sein Mutex hält, daher könnte der Aufruf zu einem Deadlock führen.

> **Speicher:** Jeder Slot führt bei `begin()` zwei Heap-Allokierungen durch — das Array-Element und den Empfangspuffer. Diese erfolgen beim Start, bevor der Heap fragmentiert. Der ESP32 im Bluetooth-Modus kann nur 10 KB frei haben; bevorzugen Sie kleine Werte für `max_clients`. Siehe die Anleitung `docs/guides/esp32_memory_constraints.md` des Projekts.

### `ESP3DWsTransferInfo`

Im Besitz von `ESP3DWsDataService`. Verfolgt die einzelne aktive Dateiübertragung.

```c
struct ESP3DWsTransferInfo {
    ESP3DWsTransferState state;   // idle | uploading | downloading
    int      client_fd;           // fd of the transferring client (-1 = none)
    FILE    *file;                // open file handle
    uint32_t total_size;          // declared by client (upload) or from stat (download)
    uint32_t processed_bytes;     // bytes written (upload) or sent (download)
    uint32_t last_packet_id;      // last successfully handled packet id
    char full_path[512];          // ESP3D_WS_TRANSFER_PATH_MAX — path + '/' + filename
};
```

## Komponentendetails

### Basisdienst — `ESP3DWsService`

**Dateien:** `main/modules/websocket_server/esp3d_ws_service.h/.cpp`

Die Basisklasse stellt die gesamte Infrastruktur bereit, die von beiden Endpunkten gemeinsam genutzt wird.

#### Lebenszyklus

`begin()` validiert die Konfiguration, allokiert `_max_clients` Slots und deren Empfangspuffer und markiert den Dienst als gestartet. `end()` löst das Schließen für jeden verbundenen Client aus, löscht die Authentifizierungssitzungen für den Client-Typ dieser Instanz und gibt alle Allokationen frei. `end()` ist idempotent — ein Aufruf auf einem bereits gestoppten Dienst ist unkritisch.

#### Sperrschema (a14)

`_clients[]` wird von drei Tasks verwendet: dem httpd-Task (`onOpen()` / `onMessage()` / `onClose()`), dem Task für Netzwerkdienste (`handle()` → `purgeZombieClients()`, `closeClients()`) und dem Task für die Befehlsverteilung (`process()` → `BroadcastTxt()`, `pushMsgTxt()` aus HTTP-Handlern). Er wird durch `_clients_mutex` geschützt, einen einfachen, nicht rekursiven pthread-Mutex:

- jeder Lese- oder Schreibzugriff auf einen Slot erfolgt unter dem Mutex;
- Netzwerkaufrufe (`httpd_ws_send_frame_async`, `httpd_sess_trigger_close`, `httpd_ws_get_fd_info`, `getpeername`) werden niemals ausgeführt, solange der Mutex gehalten wird: der Slot-Zustand (fd) wird unter der Sperre kopiert, das Senden oder Schließen erfolgt ohne Sperre, danach wird die Sperre erneut gesetzt, um neu zu validieren oder freizugeben;
- Broadcasts ermitteln den fd jedes Slots unter der Sperre und senden außerhalb davon; `onClose()` prüft unter der Sperre `socket_id == fd`, bevor ein Slot freigegeben wird, sodass ein wiederverwendeter fd niemals die falsche Sitzung freigeben kann;
- kein unter dem Mutex aufgerufener Callback betritt die Klasse erneut.

Verwenden Sie `getClientSocketId(index)`, wenn nur der fd benötigt wird: ein rohes `ESP3DWebSocketInfos*` aus `getClientInfos()` ist nicht mehr sicher, sobald die Sperre aufgehoben wird. Der Authentifizierungsdienst wird immer ohne diese Sperre aufgerufen (er besitzt eine eigene).

#### Client-Pool

Ein flaches Array aus `ESP3DWebSocketInfos` mit Socket-ids, die mit `-1` (frei) initialisiert sind. `addClient()` beansprucht den ersten freien Slot und zeichnet die Peer-IP-Adresse über `getpeername()` auf. `onClose()` setzt den Slot wieder auf frei. Wenn `getFreeClientIndex()` keinen freien Slot findet, wird die neue Verbindung sofort über `httpd_sess_trigger_close()` abgelehnt.

#### Zombie-Bereinigung

`purgeZombieClients()` ruft `httpd_ws_get_fd_info()` für jeden belegten Slot auf. Jeder fd, der nicht mehr als `HTTPD_WS_CLIENT_WEBSOCKET` markiert ist, wird über `onClose()` entfernt. Aufruf aus `handle()` regelmäßig und zusätzlich bei Gelegenheit vor jedem Unicast- oder Broadcast-Versand, damit keine veralteten fds im Pool ansammeln.

#### HTTP-Handler

`http_handler()` ist der einzige URI-Callback, der bei `esp_httpd` registriert ist. Verteilungslogik:

- `HTTP_GET` mit gültigem `Upgrade: websocket`-Header → `onOpen()`
- `HTTP_GET` ohne diesen Header → `400 Bad Request` (lehnt den Zugriff über normales HTTP auf die WS-URI ab)
- Jede andere Methode (das IDF-DATA-Ereignis für hergestellte Verbindungen) → `onMessage()`

#### Frame-Empfang

`onMessage()` ermittelt den Typ des ausstehenden Frames, indem `httpd_ws_recv_frame()` mit Länge 0 aufgerufen wird, in dieser Reihenfolge: TEXT, BINARY, PING, PONG, CLOSE. Bei IDF 5.4 wird `ESP_ERR_INVALID_STATE` zurückgegeben, wenn der untersuchte Typ nicht übereinstimmt — die Schleife probiert jeden Typ, bis einer erfolgreich ist. Ein leeres `content_len` wird mit `ESP_FAIL` abgelehnt, um die enge Callback-Schleife zu vermeiden, die bei IDF 5.4 beobachtet wurde. Frames größer als `ESP3D_WS_RECV_FRAME_BUF_SIZE` weichen auf eine Heap-Allokation aus, wobei bei einer fehlgeschlagenen Allokation eine OOM-Meldung geschrieben wird.

#### Ansammlung von Textframes

`processTextFrame()` kopiert die Bytes unter dem Clients-Mutex einzeln in den Puffer des jeweiligen Clients. Bei `\n`, `\r` oder wenn der Puffer voll ist, gibt es den angesammelten Inhalt an `pushMsgToRxQueue()` weiter und setzt die Position zurück. Auf diese Weise können Befehle mehrere WebSocket-Frames umfassen, solange jede Zeile abgeschlossen ist. `ESP3DWebUiService::onMessage()` verwendet jetzt dieselbe Funktion anstelle einer eigenen Kopie der Schleife.

**Echtzeitbefehle (a14).** Die Echtzeit-Entscheidung wird hier getroffen, beim Empfang, und niemals vom Gcode-Host erneut abgeleitet. Am Anfang einer Zeile (leerer Puffer) wird ein Byte, für das `esp3d_rx_is_line_start_realtime()` true ist (`?`, `!`, `~`, `0x18` und auf CNC-Zielen der erweiterte Bereich `0x80`–`0xFF` außer den UTF-8-Führungsbytes `0xC2`–`0xF4`), sofort allein mit `realtime = true` weitergegeben, ohne auf ein Endzeichen zu warten; innerhalb einer Zeile bleibt es Daten. Ein Textframe ist UTF-8, daher sendet ein Browser ein Echtzeit-Byte `0x80`–`0xA4` als das Paar `C2 xx`: Wenn der Puffer nur `0xC2` enthält und `xx` das **letzte Byte seines Frames** ist (`esp3d_rx_is_utf8_realtime_pair()`, im selben Frame oder im nächsten), wird das `0xC2` verworfen und `xx` als Echtzeit weitergegeben. Wird es im Frame von etwas anderem gefolgt, ist das Paar Text (`¡Hola`, `£5`). Mit ESP3D geteilte Regel: WebSocket-Spezifikation V1, "Realtime commands" ([websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md)).

#### Sendehelfer

`pushMsgTxt()` und `pushMsgBin()` verwenden `httpd_ws_send_frame_async()`. Ein fehlgeschlagener Sendevorgang protokolliert eine Warnung, schließt den Socket jedoch **nicht** — vorübergehende Sendefehler bei gleichzeitiger HTTP-Upload-Last dürfen die WebUI-Verbindung nicht abbauen.

#### Broadcast

`BroadcastTxt()` / `BroadcastBin()` durchlaufen alle belegten Slots und rufen den passenden Unicast-Sender auf. Ein `ignore`-fd-Parameter (Standard `-1`) schließt eine Verbindung aus, typischerweise, um das Zurücksenden einer Nachricht an ihren Absender zu verhindern.

---

#### `pushMsgToRxQueue()` — Routing eingehender Nachrichten

Dies ist die Grenze zwischen dem WebSocket-Transport und der Befehlspipeline der Firmware.

```
Incoming TEXT line (flushed from processTextFrame)
  │
  ▼
ESP3DClient::rxAdmit()  — low-memory admission; a refused line is dropped
  │
  ▼
[ESP3D_AUTHENTICATION_FEATURE enabled]  — checked on EVERY line
  socketLevel(fd) → session valid? level (inactivity timer restarted)
                    session gone?  guest, slot session cleared
  no session → extract pwd= param → getAuthenticatedLevel()
  guest?
    not an ESP command → send AUTH_REQUIRED_MSG, return false
    ESP command        → dispatched (each command checks its own level;
                         this is how a guest logs in or reads [ESP500])
  not guest and no session → create session id + createRecord()
                             (ERROR_MSG if it fails), setAuthorized(true)
  pwd= on an ESP command with a session → authorized follows that level
[no auth feature] → authentication_level = admin
  │
  ▼
ESP3DClient::newMsg()
  Set:  origin         = authClientType()
                          webui_websocket  (for /ws)
                          websocket_server (for /wsdata)
        target         = stream
        type           = unique
        request_id.id  = socket fd
  │
  is_esp_command(msg)?
    yes → target = command
  │
  ▼
esp3dCommands.process(msg)
```

Antworten werden asynchron über `process()` zurückgegeben. Eine Nachricht, die an einen bestimmten fd gerichtet ist (`msg->request_id.id`, die Antwort auf dessen eigenen Befehl), wird immer dorthin gesendet. Ein Broadcast (`request_id.id == 0`) geht, mit Authentifizierung, nur an Sockets, die `authorized` sind und innerhalb des Stream-Timeouts etwas empfangen haben (`getStreamSessionTimeout()`, `[ESP510]STREAM=`, 0 = kein Ablauf); ohne Authentifizierung ist es `BroadcastTxt()`. Der Filter sperrt nur den Slot-Lock, niemals den Authentifizierungsdienst.

`handle()` ruft `checkSessions()` einmal pro Sekunde auf: Ein Socket, dessen Eintrag nicht mehr vorhanden ist (entfernt, anderswo geleert), verliert `authorized`. `revoke(fd)` (aufgerufen von `[ESP500]LOGOUT`) entfernt ihn sofort.

Siehe [esp3d_x_stream_authentication.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_x_stream_authentication.md) für das vollständige Modell.

---

### WebUI-Dienst — `ESP3DWebUiService`

**Datei:** `main/modules/websocket_server/esp3d_webui_service.h`
**Guard:** `ESP3D_WEBUI_SERVER_FEATURE`

Erweitert die Basisklasse für den Endpunkt mit Browseranbindung.

| Methode | Zweck |
|--------|---------|
| `onOpen()` | Verlangt bei Authentifizierung zuerst eine gültige HTTP-Sitzung ohne Gast-Rolle aus dem Cookie `ESPSESSIONID` (`/ws` führt den Maschinen-Stream); andernfalls wird das Upgrade abgelehnt. Die Prüfung erfolgt **bevor** der vorherige Client ersetzt wird, damit ein Gast niemals eine authentifizierte Seite verdrängen kann. Danach wird der Client registriert, die Cookie-Sitzung mit `setHttpSession()` gespeichert und die Synchronisationsframes `currentID` und `activeID` gesendet, damit Browser koordinieren können, welcher Tab die aktive Sitzung hält. |
| `onMessage()` | Nimmt TEXT-Befehle vom Browser entgegen (delegiert an `processTextFrame()`); leitet eingehende BINARY-Frames als rohe CNC-Stream-Bytes ohne jede Änderung weiter. Ein `PING` prüft die Sitzung, mit der der Socket **geöffnet wurde** (nicht die im PING genannte id); ist sie nicht mehr vorhanden, wird der Socket geschlossen, sonst zählt der PING als Aktivität und die Antwort gibt die restliche Zeit an. |
| `process(msg)` | Empfängt Antworten aus der Firmware-Pipeline; broadcastet, wenn `msg->request_id.id == 0`, sonst Unicast an den konkreten fd. Bei Authentifizierung wird die Sitzung pro Empfänger (`hasValidSession()`) zu dem Moment geprüft, in dem die Daten ausgehen, sodass es kein Zeitfenster zwischen einem Logout oder Ablauf und dem Ende des Streams gibt. |
| `pushText(msg)` | TEXT an jeden `/ws`-Client, mit derselben Sitzungsprüfung pro Empfänger (`BroadcastTxt()` ohne Authentifizierung). Wird von `pushNotification()` und vom HTTP-Upload-Fehlerpfad (`pushError()`) verwendet. |
| `pushNotification(msg)` | Verpackt `msg` als TEXT-Frame `NOTIFICATION:<msg>` und sendet ihn mit `pushText()`. Wird vom `[ESP600]`-Befehlshandler aufgerufen. |
| `handle()` | Basisklassen-`handle()`, danach (bei Authentifizierung) einmal pro Sekunde schließt er jeden Socket, dessen HTTP-Sitzung nicht mehr vorhanden ist: WebUI-Logout, `[ESP510]HTTP=`-Timeout erreicht. `hasValidSession()` ist schreibgeschützt: weder ausgehende Daten noch diese Prüfung halten eine Sitzung am Leben. |

Das vollständige Vokabular der `/ws`-Text-Frames (`currentID`, `activeID`, `PING`/`PONG`, `NOTIFICATION`, `ERROR`, `SENSOR`) finden Sie in `esp3d.io/esp3d-starlight/docs/specs/websockets_protocol_V1.md` §1.

---

### Datendienst — `ESP3DWsDataService`

**Datei:** `main/modules/websocket_server/esp3d_ws_data_service.h`
**Guard:** `ESP3D_WS_SERVER_SERVICE_FEATURE`

Erweitert die Basisklasse um das **ESP3D Binary Protocol V1** für Datei-Upload und -Download. TEXT-Frames auf diesem Socket tragen weiterhin ESP-Befehle und G-Code über den geerbten Pfad `processTextFrame()` — beide Frame-Typen werden auf derselben Verbindung gemultiplext.

#### Wichtige Konstanten

| Konstante | Wert | Beschreibung |
|----------|-------|-------------|
| `ESP3D_WS_TRANSFER_PACKET_SIZE` | 1024 | Maximale Anzahl an Nutzdaten-Bytes pro Binary-Frame |
| `ESP3D_WS_TRANSFER_PATH_MAX` | 512 | Maximale Dateipfadlänge in Transfer-Frames |
| `WS_BINARY_PROTOCOL_V1` | 1 | Bytes mit der Protokollrevision in der RS-Idle-Antwort |
| `ESP3D_WS_DATA_URL` | `"/wsdata"` | Registrierte URI |
| `ESP3D_WS_DATA_SUBPROTOCOL` | `"esp3d-v1"` | WebSocket-Subprotokoll, das auf diesem Endpunkt ausgehandelt wird |

#### Header des Binary-Frames

Alle V1-Binary-Frames haben einen festen 4-Byte-Header:

```
Offset  Size  Content
  0      2    Opcode — 2 ASCII bytes (e.g. 'S','R')
  2      2    Payload length — little-endian uint16
  4      N    Payload (N bytes, value from the length field)
```

#### Opcodes des Binärprotokolls

| Opcode | Richtung | Bedeutung |
|--------|-----------|---------|
| `SR` | Client → ESP | Statusanforderung |
| `RS` | ESP → Client | Statusantwort |
| `SU` | Client → ESP | Uploadstart (Pfad + Dateiname + Gesamtgröße) |
| `US` | ESP → Client | ACK für Uploadstart |
| `UP` | Client → ESP | Upload-Datenpaket (4-Byte-Paket-ID + Daten) |
| `PU` | ESP → Client | Upload-Paket-ACK (Statusbyte + 4-Byte-Paket-ID) |
| `EU` | Client → ESP | Ende des Uploads |
| `UE` | ESP → Client | ACK für Upload-Ende |
| `SD` | Client → ESP | Downloadstart (Pfad + Dateiname) |
| `DS` | ESP → Client | ACK für Downloadstart + Dateigröße |
| `DP` | ESP → Client | Download-Datenpaket (4-Byte-Paket-ID + Daten) |
| `PD` | Client → ESP | Download-Paket-ACK |
| `ED` | ESP → Client | Ende des Downloads |
| `DE` | Client → ESP | ACK für Download-Ende |
| `NK` | beide Seiten | NAK / Anfrage zur Wiederübertragung |
| `CM` | Client → ESP | Befehlsbyte — `A` (0x41) = Abbruch |

#### In Payloads verwendete Statusbytes

| Byte | Hex | Verwendet in | Bedeutung |
|------|-----|---------|---------|
| `O` | 0x4F | US, PU, UE, DS, RS | inaktiv / ok |
| `E` | 0x45 | US, PU, UE, DS, RS | Fehler |
| `B` | 0x42 | US, DS, RS | belegt (eine andere Übertragung läuft) |
| `A` | 0x41 | UE, RS | abgebrochen |
| `U` | 0x55 | RS-Payload | Upload läuft |
| `D` | 0x44 | RS-Payload | Download läuft |
| `L` | 0x4C | RS, US, UE, DS, PU | Anmeldung erforderlich (Authentifizierung aktiviert, Socket nicht authentifiziert), wie bei ESP3D |

#### Binärframes und Authentifizierung (a14)

Bei aktivierter Authentifizierung durchläuft jeder Binärframe dieselbe Session-Prüfung wie TEXT (`socketLevel()`), bevor er weitergeleitet wird, sodass ein Gast niemals einen Handler erreicht. Ein akzeptierter Frame setzt den Inaktivitäts-Timeout der Session zurück, sodass ein langer Upload oder Download niemals mitten in der Übertragung abläuft. Ein Frame eines Gasts wird von `refuseGuestFrame()` beantwortet, mit derselben Zuordnung wie bei ESP3D:

| Anforderung | Antwort |
|---|---|
| `SR` | `RS` `L` (kein Versionsbyte: eine Ablehnung, keine Fähigkeitsabfrage) |
| `SU` / `EU` / `SD` | `US` / `UE` / `DS` `L` |
| `UP` | `PU` `L` + Paket-ID (`0xFFFFFFFF`, falls nicht vorhanden) |
| `PD`, `DE`, `NK`, `CM`, unbekannte | keine Antwort, wird ignoriert |

Ist der Gast der Eigentümer der laufenden Übertragung (er hat seine Session verloren: Logout, falsches Passwort, Timeout), wird die Übertragung abgebrochen, anstatt die Datei und den Belegtheitszustand beizubehalten.

#### Zustandsmaschine für Übertragungen

Es ist zu einem Zeitpunkt nur eine Übertragung aktiv. Ein zweiter Client, der einen Start versucht, während eine Übertragung läuft, erhält `B` (belegt) im ACK.

```
               ┌─────────────────────────────────────┐
               │              idle                   │
               │  SR → RS(O + version byte = 1)      │
               └──────┬───────────────┬──────────────┘
                      │               │
              SU received         SD received
              send US(O)          send DS(O) + file size
                      │               │
             ┌────────▼──┐    ┌───────▼────────┐
             │ uploading │    │  downloading   │
             │           │    │                │
             │ UP → PU   │    │  PD → send DP  │
             │  (O or E) │    │                │
             └─────┬─────┘    └──────┬─────────┘
                   │                 │
    EU / CM(A) / error / disconnect  │
    ────────────────────────────►    │
                                     │
             ED / CM(A) / error / disconnect
             ──────────────────────────────►
                                           idle
```

`abortTransfer()` schließt den offenen Datei-Handle, setzt `_transfer.state` auf `idle` zurück und leert `_transfer.client_fd`. Es wird aufgerufen von:
- `onClose()` — der Client trennt die Verbindung, während ein Transfer läuft
- `handleCommand()` — der Client sendet `CM A` (Abbruchbefehl)
- das binäre Session-Gate — der Eigentümer des Transfers hat seine Session verloren

Am Ende eines Uploads verwirft `webUiPsramCache.invalidate(full_path)` eine veraltete zwischengespeicherte Kopie, wenn die Datei aus dem WebUI-PSRAM-Cache ausgeliefert wird (sonst ohne Wirkung, siehe [http_service.md](http_service.md)).

Die vollständige Frame-für-Frame-Sequenz, die Payload-Layouts von RS, den Capability-Probe-Handshake und die Anweisungen für Tests finden Sie in `esp3d.io/esp3d-starlight/docs/specs/websockets_protocol_V1.md` §2.

---

## Lebenszyklus der Verbindung

```
Client                        ESP3DHttpService / ESP3DWsService
  │                                       │
  │── HTTP GET /ws (Upgrade: websocket) ──►│
  │                                        │ http_handler() → onOpen()
  │                                        │   addClient(fd)
  │                                        │   getpeername() → record peer IP
  │◄── 101 Switching Protocols ────────────│
  │◄── TEXT: welcome frame ────────────────│  WebUiService: currentID + activeID
  │                                        │  DataService:  "Welcome to ESP3D-X V…"
  │                                        │
  │── TEXT: [ESP720]\n ────────────────────►│
  │                                        │ onMessage() → processTextFrame()
  │                                        │   buffer → flush on \n
  │                                        │   pushMsgToRxQueue()
  │                                        │     authenticate / look up session
  │                                        │     esp3dCommands.process(msg)
  │◄── TEXT: response ─────────────────────│ process(response_msg) → pushMsgTxt(fd)
  │                                        │
  │── BINARY: SR (DataService only) ───────►│
  │◄── BINARY: RS(O, version=1) ───────────│
  │                                        │
  │── WS CLOSE ────────────────────────────►│
  │                                        │ onClose(fd)
  │                                        │   abortTransfer() if uploading/downloading
  │                                        │   clearSession(session_id)  [if auth enabled]
  │                                        │   free slot (_clients[i].socket_id = -1)
```

## Integration der Authentifizierung

Wenn `ESP3D_AUTHENTICATION_FEATURE` aktiviert ist:

1. **`/ws` (WebUI):** Der Socket wird nur mit einer gültigen HTTP-Cookie-Sitzung (kein Gast) akzeptiert. Er referenziert diese Sitzung (`http_session_id`) und wird geschlossen, sobald die Sitzung nicht mehr gültig ist (geprüft bei jedem Sendevorgang und ein Mal pro Sekunde). Eine Abmeldung aus der WebUI oder das Absenden von `[ESP510]HTTP=` schließt daher den Stream.
2. **`/wsdata`:** Ein Client meldet sich mit `pwd=<password>` in einer Zeile an. `pushMsgToRxQueue()` ermittelt die Stufe mit `getAuthenticatedLevel()` und ruft bei Erfolg `createRecord()` auf; die Sitzungs-ID wird in `ESP3DWebSocketInfos::session_id` gespeichert.
3. Die Stufe wird bei **jeder** Zeile und jedem Binärframe (`socketLevel()`) geprüft, nicht nur bei der ersten. Eine Sitzung, die nicht mehr existiert (Inaktivitäts-Timeout `[ESP510]STREAM=`, Abmeldung, falsches Passwort), macht den Socket wieder zum Gast, und ein neues `pwd=` öffnet eine neue Sitzung. Ein Gast darf nur ESP-Befehle senden.
4. Broadcast-Daten gehen nur an autorisierte Sockets (`authorized`-Flag, Stream-Timeout); Antworten auf die eigenen Befehle eines Sockets werden immer gesendet. `[ESP500]LOGOUT` ruft `revoke(fd)` auf.
5. `onClose()` ruft `clearSession(session_id)` für die eigene Sitzung auf. `end()` ruft `clearSessions(authClientType())` auf, um restliche Datensätze zu bereinigen, wenn der Dienst stoppt, ohne die Sitzungen des anderen Dienstes anzutasten. Die HTTP-Sitzung von `/ws` wird dabei nie gelöscht (sie gehört zu den WebUI-Seiten).
6. Die beiden Dienste registrieren Sitzungen unter unterschiedlichen `ESP3DClientType`-Werten — `webui_websocket` für `/ws` und `websocket_server` für `/wsdata` — damit ihre Datensätze unabhängig voneinander sind und nie kollidieren.

Vollständiges Modell: [esp3d_x_stream_authentication.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_x_stream_authentication.md).

---

## Integration mit dem HTTP-Service

`ESP3DWsService` öffnet **nicht** seinen eigenen TCP-Socket. Er leiht sich das `httpd_handle_t` von `ESP3DHttpService` und registriert URI-Handler bei ihm. `ESP3DHttpService::begin()` erstellt die `ESP3DWebSocketConfig`-Strukturen und ruft `begin()` für jeden WebSocket-Dienst auf, nachdem der HTTP-Server gestartet ist.

```
ESP3DHttpService::begin()
  │
  ├── httpd_register_uri_handler(/ws)     → esp3dWsWebUiService.http_handler
  └── httpd_register_uri_handler(/wsdata) → esp3dWsServerDataService.http_handler
```

Praktische Konsequenzen:

- Beide WebSocket-Endpunkte teilen denselben TCP-Port mit HTTP (Standard 80).
- Das Anhalten von `ESP3DHttpService` beendet implizit alle WebSocket-Verbindungen.
- WebSocket-Verbindungen werden gegen `max_open_sockets` von `esp_httpd` gezählt, gemeinsam mit HTTP-Clients.

---

## Build-Konfiguration

| CMake-Option | C-Define | Wirkung |
|---|---|---|
| `WEBUI_SERVER` ON | `ESP3D_WEBUI_SERVER_FEATURE` | kompiliert `ESP3DWebUiService`, registriert den `/ws`-Handler |
| `WS_SERVER_SERVICE` ON | `ESP3D_WS_SERVER_SERVICE_FEATURE` | kompiliert `ESP3DWsDataService`, registriert den `/wsdata`-Handler |
| `SOCKET_CLIENT_SERVICE` ON | — | **verboten** in Kombination mit einer der beiden WS-Server-Optionen — `cmake/sanity_check.cmake` meldet einen Fehler |

> `sanity_check.cmake` lehnt Builds ab, die `WS_SERVER_SERVICE` oder `WEBUI_SERVER` mit `SOCKET_CLIENT_SERVICE` kombinieren. Die beiden Transportmodelle für CNC über WiFi (TCP-Socket-Client versus WebSocket-Server) können den lwIP-Stack auf einem Board ohne PSRAM nicht sicher teilen.

---

## Wichtige Konstanten

| Symbol | Standard | Beschreibung |
|--------|---------|-------------|
| `ESP3D_WS_RX_BUFFER_SIZE` | sdkconfig | Puffer zur Textakkumulation pro Client, einmalig pro Slot bei `begin()` alloziert |
| `ESP3D_WS_RECV_FRAME_BUF_SIZE` | sdkconfig | Statischer Puffer für empfangene Frames; größere Frames greifen auf Heap-Allokation zurück |
| `ESP3D_WS_TRANSFER_PACKET_SIZE` | 1024 | Nutzdatenbytes pro Paket bei binärem Upload/Download |
| `ESP3D_WS_TRANSFER_PATH_MAX` | 512 | Maximale Länge des Dateipfads in Transfer-Frames |
| `ESP3D_WS_DATA_URL` | `"/wsdata"` | Für den Datenendpunkt registrierte URI |
| `ESP3D_WS_DATA_SUBPROTOCOL` | `"esp3d-v1"` | WebSocket-Subprotokoll, das auf `/wsdata` ausgehandelt wird |

---

## Verwandte Dokumentation

| Dokument | Beziehung |
|----------|-------------|
| [websocket_client.md](websocket_client.md) | Ausgehender WebSocket-Client — verbindet das CNC-Handbediengerät mit einem entfernten CNC-WebSocket-Server; geschwisterliches Transportmodul |
| [Network\_&\_Web\_Services.md](Network_and_Web_Services.md) | Übersicht des übergeordneten Moduls mit allen Netzwerk-Transporten und der Kompatibilität der Feature-Flags |
| [network.md](network.md) | `ESP3DNetwork`-Orchestrierer, der den HTTP-Dienst und damit diese WS-Endpunkte startet |
| [wifi.md](wifi.md) | WiFi-Client/AP — Voraussetzung für jede WebSocket-Server-Funktion |
| [socket_server.md](socket_server.md) | Roher TCP-Socket-Server — Alternative zu WebSocket für die Werkzeuganbindung ohne HTTP-Overhead |
| [esp3d_core.md](esp3d_core.md) | Die Typen `ESP3DClient` / `ESP3DMessage`, die im gesamten eingehenden Routing-Pfad verwendet werden |
| [esp3d_commands.md](esp3d_commands.md) | `esp3dCommands.process()` — der Befehls-Dispatcher, der von `pushMsgToRxQueue()` aufgerufen wird |
| `esp3d.io/esp3d-starlight/docs/specs/websockets_protocol_V1.md` | **Maßgebliche** Referenz zum V1-Binärprotokoll Frame für Frame, zum Text-Vokabular von `/ws`, zur Sequenz der Fähigkeitsabfrage und zu den Testanweisungen — vor der Implementierung eines Clients lesen |


## Design-Dokumente (Repository)

- [websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md)
