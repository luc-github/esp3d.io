---
title: "Authentifizierungsmodul"
---

# Authentifizierungsmodul

Referenzdokumentation für `main/modules/authentication/`. Sie behandelt
Datenstrukturen, die vollständige API von `ESP3DAuthenticationService`,
Session-Mechanik, NVS-Einstellungen und Integrationspunkte. Zum Dienst-Lebenszyklus,
zur Orchestrierung durch `ESP3DNetworkServices` und zum defensiven Leeren pro
Dienst siehe [authentication_lifecycle.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md).

---

## Feature-Flag zur Buildzeit

```cmake
# CMakeLists.txt
option(ESP3D_AUTHENTICATION_FEATURE ...)
```

| `ESP3D_AUTHENTICATION_FEATURE` | Wirkung |
|---|---|
| **ON** | Die vollständige sessionbasierte Authentifizierung ist aktiv. Passwörter und Timeout werden aus NVS geladen. Alle APIs zur Session-Verwaltung werden mitkompiliert. |
| **OFF** | Jede Authentifizierungsprüfung gibt bedingungslos `ESP3DAuthenticationLevel::admin` zurück. Keine Sessions, kein Mutex, keine NVS-Lesezugriffe. Kein Laufzeit-Overhead. |

Das Flag wird im gesamten Modul und in jedem Befehlshandler (`esp0.cpp`,
`esp550.cpp`, `esp555.cpp`, `esp510.cpp`, …) mit
`#if ESP3D_AUTHENTICATION_FEATURE` geprüft.

---

## Authentifizierungsstufen

Definiert in `main/modules/authentication/esp3d_authentication_types.h`:

```cpp
enum class ESP3DAuthenticationLevel : uint8_t {
  guest,            // unauthenticated / unknown
  user,             // logged in as the user account
  admin,            // logged in as the admin account
  not_authenticated,
};
```

Die Reihenfolge `guest < user < admin` wird von den Befehlshandlern implizit
verwendet — ein Befehl, der `admin` erfordert, lehnt jede darunterliegende
Stufe ab.

Wenn `ESP3D_AUTHENTICATION_FEATURE` auf **OFF** ist, gibt
`getAuthenticatedLevel()` unabhängig von einem Passwortargument immer `admin`
zurück, sodass alle Befehle ohne Zugangsdaten aufgerufen werden können.

---

## Datenstrukturen

### `ESP3DAuthenticationRecord`

Definiert in `main/modules/authentication/esp3d_authentication_records.h`.
Nur aktiv, wenn `ESP3D_AUTHENTICATION_FEATURE` ON ist.

```cpp
struct ESP3DAuthenticationRecord {
  ESP3DAuthenticationLevel level;   // granted level for this session
  int socket_id;                    // underlying socket fd (-1 = any)
  ESP3DClientType client_type;      // which service owns this session
  char session_id[25];              // 24-char hex string + NUL
  int64_t last_time;                // esp3d_hal::millis() at record creation
};
```

**`client_type`** unterscheidet Sessions verschiedener Transports, die dieselbe
Liste teilen. Verwendete aktuelle Werte:

| `ESP3DClientType` | Dienst, der den Datensatz erstellt |
|---|---|
| `webui` | HTTP-Login-Handler (`esp3d_login.cpp`), Cookie `ESP3D_SESSIONID` |
| `webui_websocket` | WebSocket-Endpunkt `/ws` (`esp3dWsWebUiService`) |
| `websocket_server` | WebSocket-Endpunkt `/wsdata` (`esp3dWsServerDataService`) |
| `socket_server` | Telnet-/Roher-Socket-Server (`esp3d_socket_server.cpp`) |

**`last_time`** wird bei der Datensatzerstellung auf `esp3d_hal::millis()`
gesetzt und bei Aktivität erneuert, daher sind beide Timeouts
**Inaktivitäts**-Timeouts: Der HTTP-Dienst erneuert es bei jeder
authentifizierten Anfrage (und beim WebUI-`PING` auf `/ws`), Stream-Clients bei
jeder empfangenen Zeile oder jedem Frame über `touchRecord()`.

**Speicherkosten**: ~50 Bytes pro Datensatz (Struktur mit fester Größe, keine
Heap-Zuweisung pro Feld). Bei `MAX_SESSION_RECORDS = 10` verbraucht die
Session-Liste höchstens ~500 Bytes Heap, einschließlich des Overheads der
`std::list`-Knoten — auch in der ungünstigsten Bluetooth-Konfiguration
(~10 KB freier Heap) akzeptabel.

---

## `ESP3DAuthenticationService`

Singleton, der in `esp3d_authentication.h` als `extern` deklariert ist:

```cpp
extern ESP3DAuthenticationService esp3dAuthenthicationService;
```

Die Instanz ist in `esp3d_authentication.cpp` definiert. Erstellen Sie keine
weiteren Instanzen — Mutex, Session-Liste und Passwörter sind instanzlokal.

### Lebenszyklus-API

| Methode | Was sie tut |
|---|---|
| `begin()` | Liest `_admin_pwd`, `_user_pwd`, `_session_timeout` und `_stream_session_timeout` (a14) aus NVS. Berührt `_sessions` **nicht**. |
| `handle()` | Ruft `purgeExpiredSessions()` auf. Wird bei jedem Loop-Tick von `ESP3DNetworkServices::handle()` aufgerufen. |
| `end()` | Löscht die Passwörter und ruft `clearAllSessions()` auf. |

Nur `ESP3DNetworkServices` ruft diese auf — HTTP, WebSocket und Socket-Server
rufen sie nicht direkt auf. Die vollständige Orchestrierungssequenz finden Sie
in [authentication_lifecycle.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md).

### Passwortüberprüfung

```cpp
ESP3DAuthenticationLevel getAuthenticatedLevel(const char *pwd = nullptr);
bool isAdmin(const char *pwd);
bool isUser(const char *pwd);
```

`getAuthenticatedLevel()` prüft zuerst admin und dann user und gibt `guest`
zurück, wenn keines von beiden übereinstimmt. Sowohl `isAdmin()` als auch
`isUser()` geben bei einem `nullptr`-Argument `false` zurück. Wenn das Feature
OFF ist, geben sie immer `true` / `admin` zurück.

Passwörter werden mit `std::string::operator==` verglichen — exakter,
case-sensitiver, binärer Abgleich mit dem in NVS gespeicherten Wert.

### Erzeugung der Session-ID

```cpp
const char *create_session_id(struct sockaddr_storage source_addr,
                               int socketId);
```

Erzeugt eine 24-stellige Hex-Zeichenkette in Großbuchstaben aus **12 Bytes des
Hardware-RNG** (`esp_fill_random()`, 96 zufällige Bits). Seit a14 fließt nichts
Vorhersagbares mehr ein: kein `millis()`, keine IP und kein Socket (die
vorherige ID mischte 8 zufällige Bytes mit 4 Bytes von `millis()`). Die Länge
bleibt 24, so wie es der Cookie-Parser, `clearSession()` und der `/ws`-Handshake
prüfen. `esp_random()` ist ein echter RNG, solange WiFi oder BT eingeschaltet
ist, was immer der Fall ist, wenn eine Netzwerk-Session erstellt werden kann.

Das Ergebnis wird in einen Puffer `static char[25]` geschrieben — **nicht
threadsicher und nicht reentrant**. Aufrufer müssen den zurückgegebenen Pointer
vor jedem anderen Aufruf kopieren. Die Parameter `source_addr` und `socketId`
werden aus API-Kompatibilitätsgründen akzeptiert, aber nicht verwendet.

### API zur Session-Verwaltung

Alle Methoden sind No-Ops oder geben sichere Standardwerte zurück, wenn
`ESP3D_AUTHENTICATION_FEATURE` OFF ist.

#### Anlegen

```cpp
bool createRecord(const char *sessionId, int socketId,
                  ESP3DAuthenticationLevel level,
                  ESP3DClientType client_type);
```

Gibt `false` zurück, wenn `sessionId` null, leer oder länger als 24 Zeichen ist.
Sperrt `_sessions_mutex` und führt dann aus:

1. Ruft `purgeExpiredSessions_nolock()` auf, um die Liste vor dem Einfügen zu
   verkleinern.
2. Wenn `_sessions.size() >= MAX_SESSION_RECORDS` (10) ist, verdrängt er den
   Datensatz mit dem kleinsten `last_time` über alle Client-Typen hinweg.
3. Hängt den neuen Datensatz am Ende von `_sessions` an.

#### Lesen

```cpp
ESP3DAuthenticationRecord *getRecord(const char *sessionId);
ESP3DAuthenticationRecord *getRecord(int socketId,
                                     ESP3DClientType client_type);
```

Beide geben einen rohen Pointer in die Liste zurück oder `NULL`, wenn kein
Treffer vorliegt. Der Pointer ist nur gültig, solange kein gleichzeitiges
`clearSession()` oder `clearAllSessions()` läuft. Verwenden Sie ihn
unmittelbar innerhalb desselben Request-Handler-Bereichs.
`getRecord(-1, client_type)` passt auf jeden Socket, wenn `socketId == -1` ist.

#### Aktualisieren

```cpp
bool updateRecord(int socketId, ESP3DClientType client_type,
                  ESP3DAuthenticationLevel newlevel);
```

Aktualisiert das Feld `level` des ersten passenden Datensatzes. Gibt `false`
zurück, wenn kein Treffer gefunden wird.

#### Löschen — einzelne Session

```cpp
bool clearSession(const char *sessionId);
bool clearSession(int socketId, ESP3DClientType client_type);
```

`clearSession(sessionId)` erfordert eine Zeichenkette mit genau 24 Zeichen;
andernfalls wird `false` zurückgegeben. `clearSession(socketId, client_type)`
entfernt **alle** Datensätze, die auf das Paar zutreffen, und gibt `true`
zurück, wenn mindestens einer entfernt wurde.

#### Löschen — Massenlöschung

```cpp
void clearSessions(ESP3DClientType client_type);
void clearAllSessions();
```

`clearSessions(type)` wird von jedem Dienst aus seinem eigenen `end()`
aufgerufen, um seinen Bereich zu leeren. `clearAllSessions()` wird von
`ESP3DNetworkServices::end()` aufgerufen.

#### Streamsichere Prüfungen (a14)

```cpp
bool touchRecord(const char *sessionId, ESP3DAuthenticationLevel &level,
                 int64_t *idle_ms = nullptr);
bool isValidSession(const char *sessionId, ESP3DClientType client_type);
uint64_t timeoutFor(ESP3DClientType client_type);
```

- `touchRecord()`: Nachschlagen, Ablaufprüfung und Erneuerung **unter einer
  einzigen Sperre**, sodass kein Datensatz-Pointer den Dienst verlässt. Gibt
  `true` und die Stufe zurück, wenn die Session gültig ist (ihr
  Inaktivitäts-Timer startet neu; `idle_ms` liefert die Idle-Zeit vor dieser
  Erneuerung und wird für die Antwort auf das WebUI-`PING` verwendet). Ein
  abgelaufener Datensatz, der von `handle()` noch nicht geleert wurde, wird
  gelöscht und `false` zurückgegeben. Wird von den WebSocket- und
  Telnet-Diensten bei jeder Zeile / jedem Frame verwendet.
- `isValidSession()`: reine Leseprüfung für eine Session dieses Client-Typs;
  startet den Timer **nicht** (wird von den periodischen `/ws`-Prüfungen
  verwendet: Weder ausgehende Daten noch eine Prüfung dürfen eine Session am
  Leben erhalten).
- `timeoutFor()`: das Stream-Timeout für `socket_server` (Telnet) und
  `websocket_server` (`/wsdata`), die kein Keepalive wie das WebUI-`PING`
  haben; das HTTP-Timeout für die anderen Client-Typen.

Das Zeilen-für-Zeilen-Modell finden Sie in
[esp3d_x_stream_authentication.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_x_stream_authentication.md).

#### Anzahl

```cpp
uint8_t activeSessionsCount(ESP3DClientType type);
```

Gibt die Anzahl der Datensätze für den angegebenen Client-Typ zurück.
Unterscheidet nicht zwischen abgelaufenen, aber noch nicht geleerten
Datensätzen und aktiven.

### Ablauf und Verdrängung von Sessions

Zwei unabhängige Richtlinien begrenzen die Session-Liste:

| Richtlinie | Auslöser | Regel |
|---|---|---|
| **Zeitbasierter Ablauf** | Periodisch über `handle()` → `purgeExpiredSessions()` | Entfernt jeden Datensatz, bei dem `millis() − last_time ≥ timeoutFor(client_type)` gilt. Ein Timeout von `0` deaktiviert den Ablauf nur für diese Art von Session. |
| **Verdrängung bei Kapazitätsüberschreitung** | Bei `createRecord()`, wenn `size >= 10` | Verdrängt den Datensatz mit dem kleinsten `last_time`, unabhängig vom Client-Typ. |

Der Timeout-Getter rechnet die gespeicherten Minuten in Millisekunden um:

```cpp
uint64_t getSessionTimeout()       { return 60 * 1000 * _session_timeout; }        // HTTP / WebUI
uint64_t getStreamSessionTimeout() { return 60 * 1000 * _stream_session_timeout; } // telnet, /wsdata
```

Beide werden mit `[ESP510]` gesetzt (`HTTP=` / `STREAM=`, Minuten, 0–255). Seit
a14 kehrt die Löschung nicht mehr vorzeitig zurück, wenn das HTTP-Timeout 0 ist:
Jeder Datensatz wird gegen sein eigenes Timeout geprüft.

### Threadsicherheit

`_sessions_mutex` (ein POSIX-`pthread_mutex_t`) serialisiert jedes Lesen und
Schreiben auf `_sessions`.

- Sperren, arbeiten, freigeben — während die Sperre gehalten wird, wird kein
  externer Dienst aufgerufen. `esp3d_log`-Aufrufe innerhalb der Sperre sind
  zulässig.
- `purgeExpiredSessions_nolock()` ist die Variante ohne Sperre; sie wird nur
  innerhalb von `createRecord()` aufgerufen, das die Sperre bereits hält.
- `getRecord()` gibt einen rohen Pointer zurück, nachdem die Sperre gelöst
  wurde. Dies ist ein bekanntes, akzeptiertes TOCTOU-Restrisiko: Aufrufer
  verwenden den Pointer unmittelbar innerhalb desselben Request-Handlers, wo kein
  gleichzeitiges Löschen zu erwarten ist. Die Stream-Pfade verwenden stattdessen
  `touchRecord()` / `isValidSession()` (kein Pointer verlässt den Dienst).

---

## NVS-Einstellungen

Nur aktiv, wenn `ESP3D_AUTHENTICATION_FEATURE` ON ist.
Definiert in `main/core/includes/esp3d_settings_defs.inc`:

| Einstellungsindex | Typ | Standard | Beschreibung |
|---|---|---|---|
| `esp3d_admin_password` | string | `"admin"` | Passwort auf Admin-Stufe |
| `esp3d_user_password` | string | `"user"` | Passwort auf Benutzer-Stufe |
| `esp3d_session_timeout` | uint8 | `0` | Inaktivitäts-Timeout der HTTP-Session in Minuten; `0` = läuft nie ab |
| `esp3d_stream_session_timeout` (a14) | uint8 | `0` | Inaktivitäts-Timeout des Streams (Telnet, `/wsdata`) in Minuten, NVS-Schlüssel `auth_stream_to`, INI `[services] Stream_session_timeout`; `0` = läuft nie ab |

**ESP-Befehle, die diese Einstellungen lesen/schreiben:**

| Befehl | Betroffene Einstellung |
|---|---|
| `ESP550` | Admin-Passwort (lesen/schreiben) |
| `ESP555` | Benutzer-Passwort (lesen/schreiben) |
| `ESP510` | Session-Timeout (lesen/schreiben) |
| `ESP400` / `ESP401` | Massen-Dump / -Schreiben der Einstellungen (umfasst alle drei) |

`begin()` muss nach jeder Änderung eines Passworts oder Timeouts aufgerufen
werden, um die Werte im Speicher aus NVS neu zu laden. Derzeit ist ein
vollständiger Netzwerk-Neustart (`ESP3DNetworkServices::end()` + `begin()`) der
einzige Code-Pfad, der dies auslöst.

## Integrationsschnittpunkte

### HTTP-Dienst (`ESP3DHttpService`)

- Erstellt Sitzungen über `createRecord()` bei erfolgreichem Login; die Sitzungs-ID wird
  als Cookie `ESP3D_SESSIONID` gesendet.
- Sucht Sitzungen über `getRecord(sessionId)` bei jeder authentifizierten Anfrage.
- Ruft `clearSession(sessionId)` bei explizitem Logout auf.
- Ruft `clearSessions(ESP3DClientType::webui)` aus seinem eigenen `end()` auf.

HTTP-Sitzungen sind cookie-basiert und überleben den zugrunde liegenden TCP-Socket, weshalb
die Sammellöschung in `ESP3DHttpService::end()` zusätzlich zu einem Abbau pro Socket
notwendig ist.

### WebSocket-Dienst (`ESP3DWsService`)

Zwei Instanzen teilen sich `ESP3DWsService`, unterschieden durch `authClientType()`:
`webui_websocket` für `/ws`, `websocket_server` für `/wsdata`.
`pushMsgToRxQueue()` ruft `createRecord()` auf und versieht den `origin` der resultierenden
Nachricht mit demselben `ESP3DClientType`, sodass Befehlsantworten an den richtigen Endpunkt
und nicht an den falschen Broadcast-Pool weitergeleitet werden. Jede Instanz ruft
`clearSessions(authClientType())` aus ihrem eigenen `end()` auf.

Siehe [authentication_lifecycle.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md) §"Client types
sharing the session list" und [websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md)
für die vollständige Beschreibung des Routings.

### Socket-Server / Telnet (`ESP3DSocketServer`)

- Erstellt Sitzungen über `createRecord()` beim Verbindungsaufbau (`ESP3DClientType::socket_server`).
- Sucht Sitzungen über `getRecord(socketId, socket_server)`.
- Ruft `clearSession(socketId, socket_server)` beim Trennen der Verbindung auf.
- Ruft `clearSessions(ESP3DClientType::socket_server)` aus seinem eigenen `end()` auf.

### Weboberfläche für Einstellungen

`onNetworkAuthClick` in
`main/display/cnc/screens/settings_list_screen.cpp` startet die PIN-Eingabeansicht zum
Ändern des Administratorpassworts. Nach dem Speichern wird der Wert über `ESP550` in NVS
geschrieben; ein vollständiger Netzwerkneustart wendet ihn an.

---

## Verwandte Dokumentation

- [authentication_lifecycle.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md) — Dienst-
  Orchestrierung, Ablaufreihenfolge von `begin()`/`end()`, defensive Löschung pro Dienst
  und der Fix für das Client-Typ-Routing.
- [websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md) — Routing der
  WebSocket-Endpunkte und wie `authClientType()` die Authentifizierung mit der
  Nachrichtenverteilung verbindet.
- [websockets_protocol_V2_0_draft.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/websockets_protocol_V2_0_draft.md) — geplante
  Verbesserungen der WebSocket-Authentifizierung (`esp3d-v2` Entwurf).
- [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) — der umfassendere
  Lebenszyklus der Netzwerkdienste, der `ESP3DNetworkServices::begin()`/`end()` steuert.
- [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) — Hinweise zum
  Heap-Budget und zur Fragmentierung, die für die Dimensionierung der Sitzungsliste
  relevant sind.
