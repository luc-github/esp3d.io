---
title: "Benachrichtigungsmodul"
---

# Benachrichtigungsmodul

Das Benachrichtigungsmodul stellt ein **steckbares Push-Benachrichtigungssystem mit einem Kanal** für die ESP3D-X-Handbediengerät-Firmware bereit. Tritt ein bemerkenswertes Ereignis ein — Gerätestart, ein manueller Befehl oder ein Fehler im Gcode-Stream —, sendet das Modul einen kurzen Titel + eine Nachricht an einen extern konfigurierten Dienst: Pushover, E-Mail (SMTP/TLS), Telegram, IFTTT, WhatsApp oder Home Assistant.

Es ist immer nur ein Anbieter aktiv. Der aktive Anbieter wird beim Booten aus den NVS-Einstellungen ausgewählt, vom Singleton `ESP3DNotificationsService` instanziiert und bleibt aktiv, bis `end()` aufgerufen wird oder die Einstellungen über `[ESP610]` neu konfiguriert werden.

Feature-Schutz: `ESP3D_NOTIFICATIONS_FEATURE`.

---

## Architekturübersicht

```mermaid
graph TD
    SVC["ESP3DNotificationsService\n(Singleton)\nesp3dNotificationsService"]
    IFACE["INotificationProvider\n(abstrakte Schnittstelle)"]
    HTTP_BASE["HttpNotificationProvider\n(gemeinsame HTTP/HTTPS-Basis)"]
    PUSHOVER["PushoverProvider\nHTTPS POST"]
    TELEGRAM["TelegramProvider\nHTTPS POST"]
    IFTTT["IFTTTProvider\nHTTPS POST"]
    WHATSAPP["WhatsAppProvider\nHTTPS GET über CallMeBot"]
    HA["HomeAssistantProvider\nHTTP POST (lokales LAN)"]
    EMAIL["EmailNotificationProvider\nSMTP über mbedTLS\n(keine HTTP-Basis)"]
    HTTP_CLIENT["esp_http_client\n(ESP-IDF)"]
    MBED["mbedTLS\n(ESP-IDF)"]
    SETTINGS["ESP3DSettings\n(NVS)"]

    SVC -->|"besitzt unique_ptr"| IFACE
    IFACE --> HTTP_BASE
    IFACE --> EMAIL
    HTTP_BASE --> PUSHOVER
    HTTP_BASE --> TELEGRAM
    HTTP_BASE --> IFTTT
    HTTP_BASE --> WHATSAPP
    HTTP_BASE --> HA
    HTTP_BASE -->|"sendHttpPost/Get"| HTTP_CLIENT
    EMAIL -->|"TLS-Handshake\nSMTP-Befehle"| MBED
    SVC -->|"liest Typ + Tokens"| SETTINGS
```

---

## Komponenten-Hierarchie

```mermaid
classDiagram
    class INotificationProvider {
        <<abstraktes Interface>>
        +send(title, message) bool
        +typeName() const char*
        +getLastError() ESP3DNotificationError
    }

    class HttpNotificationProvider {
        #_lastError ESP3DNotificationError
        #sendHttpPost(url, data, host, ssl, ct, auth) bool
        #sendHttpGet(url, host, ssl, auth) bool
        #mapStatusCode(code) ESP3DNotificationError
        +getLastError() ESP3DNotificationError
    }

    class PushoverProvider {
        -_token1 string
        -_token2 string
        +send(title, message) bool
        +typeName() "pushover"
    }

    class TelegramProvider {
        -_token1 string
        -_token2 string
        +send(title, message) bool
        +typeName() "telegram"
        #mapStatusCode(code) ESP3DNotificationError
    }

    class IFTTTProvider {
        -_token1 string
        -_token2 string
        +send(title, message) bool
        +typeName() "IFTTT"
    }

    class WhatsAppProvider {
        -_token1 string
        -_token2 string
        +send(title, message) bool
        +typeName() "WhatsApp"
    }

    class HomeAssistantProvider {
        -_token1 string
        -_server string
        -_port string
        +send(title, message) bool
        +typeName() "HomeAssistant"
    }

    class EmailNotificationProvider {
        -_token1 string
        -_token2 string
        -_email string
        -_server string
        -_port string
        -_method string
        -_lastError ESP3DNotificationError
        +send(title, message) bool
        +typeName() "email"
        +getLastError() ESP3DNotificationError
        -performTlsHandshake(ssl) int
        -writeSslAndGetResponse(ssl, buf, len) int
        -writeTlsAndGetResponse(sock, buf, len) int
    }

    class ESP3DNotificationsService {
        -_started bool
        -_autonotification bool
        -_notificationType ESP3DNotificationType
        -_lastError ESP3DNotificationError
        -_provider unique_ptr~INotificationProvider~
        +begin(sendAutoNotificationMsg) bool
        +end()
        +sendMSG(title, message) bool
        +sendAutoNotification(msg) bool
        +getTypeString() const char*
        +getType() ESP3DNotificationType
        +started() bool
        +isAutonotification() bool
        +setAutonotification(value)
        +getLastError() ESP3DNotificationError
    }

    INotificationProvider <|-- HttpNotificationProvider
    INotificationProvider <|-- EmailNotificationProvider
    HttpNotificationProvider <|-- PushoverProvider
    HttpNotificationProvider <|-- TelegramProvider
    HttpNotificationProvider <|-- IFTTTProvider
    HttpNotificationProvider <|-- WhatsAppProvider
    HttpNotificationProvider <|-- HomeAssistantProvider
    ESP3DNotificationsService --> INotificationProvider : besitzt (unique_ptr)
```

---

## Typen der Provider

| Enum-Wert | `ESP3DNotificationType` | Transport | token1 | token2 | token_setting (`TS`) |
|---|---|---|---|---|---|
| 0 | `none` | — | — | — | — |
| 1 | `pushover` | HTTPS POST `api.pushover.net` | Benutzerschlüssel | App-Token | *(nicht verwendet)* |
| 2 | `email` | SMTP SSL (465) / STARTTLS (587) | SMTP-Benutzername | SMTP-Passwort | `email#server:port[:method]` |
| ~~3~~ | ~~`line`~~ | *(entfernt — Lücke beibehalten)* | — | — | — |
| 4 | `telegram` | HTTPS POST `api.telegram.org` | Bot-Token | Chat-ID | *(nicht verwendet)* |
| 5 | `ifttt` | HTTPS POST `maker.ifttt.com` | Ereignisname | Webhook-Schlüssel | *(nicht verwendet)* |
| 6 | `whatsapp` | HTTPS GET `api.callmebot.com` | Telefonnummer | API-Schlüssel | *(nicht verwendet)* |
| 7 | `homeassistant` | HTTP POST (plain, lokales LAN) | HA Langzeit-Token | *(nicht verwendet)* | `server:port` |

> ⚠️ Der Enum-Wert `3` wurde entfernt (LINE-Provider). Die Lücke ist absichtlich — persistierte NVS-Werte aus älterer Firmware können weiterhin `3` enthalten. Dieser Wert darf nicht wiederverwendet werden.

---

## NVS-Einstellungen

| Einstellungsindex | Größe | Inhalt |
|---|---|---|
| `esp3d_notification_type` | Byte | Cast von `ESP3DNotificationType` |
| `esp3d_notification_token_1` | 64 B (`SIZE_OF_SETTING_NOFIFICATION_T1`) | Primäre Zugangsdaten (Benutzername, Benutzerschlüssel, Bot-Token, Telefon …) |
| `esp3d_notification_token_2` | 64 B (`SIZE_OF_SETTING_NOFIFICATION_T2`) | Sekundäre Zugangsdaten (Passwort, App-Token, Chat-ID, API-Schlüssel …) |
| `esp3d_notification_token_setting` | 128 B (`SIZE_OF_SETTING_NOFIFICATION_TS`) | Anbieterspezifische zusätzliche Konfiguration (siehe Tabelle oben) |
| `esp3d_auto_notification` | Byte (bool) | "online"-Nachricht beim Netzwerkstart automatisch senden |

`T1` und `T2` sind **geschützte Schlüssel** — sie werden in `.ok`-Konfigurationsexporten verschleiert und von `[ESP610]`-GET-Abfragen niemals zurückgegeben.

### Parsen der Token-Einstellung

```mermaid
flowchart LR
    subgraph Email ["E-Mail TS: email#server:port[:method]"]
        E1["email"] --> EH["#"] --> E2["server"] --> EC[":"] --> E3["port"] --> EC2["[:method]"]
    end
    subgraph HA ["HomeAssistant TS: server:port"]
        H1["server"] --> HC[":"] --> H2["port"]
    end
    subgraph Others ["Alle anderen Anbieter"]
        O1["TS-Feld wird ignoriert"]
    end
```

---

## Datenfluss — sendMSG()

```mermaid
flowchart TD
    CALLER["Aufrufer\n(ESP600-Befehl / Gcode-Host / automatische Benachrichtigung)"]
    EXPAND["esp3d_string::expandString()\nerweitert um %ESP_NAME% %ESP_IP% …"]
    EMPTY{"Nachricht\nleer?"}
    ERR_EMPTY["_lastError = empty_message\nreturn false"]
    WEBUI["esp3dWsWebUiService\n.pushNotification()\nguard: ESP3D_HTTP_FEATURE"]
    STATUSBAR["esp3dXValues\n.set_value(status_bar_label)\nguard: ESP3D_HAS_STATUS_BAR"]
    HASPROVIDER{"Provider\nkonfiguriert\n& gestartet?"}
    PROVIDER["_provider->send(title, message)"]
    DONE_TRUE["return true"]
    DONE_RESULT["return send() result"]

    CALLER --> EXPAND
    EXPAND --> EMPTY
    EMPTY -->|ja| ERR_EMPTY
    EMPTY -->|nein| WEBUI
    WEBUI --> STATUSBAR
    STATUSBAR --> HASPROVIDER
    HASPROVIDER -->|nein| DONE_TRUE
    HASPROVIDER -->|ja| PROVIDER
    PROVIDER --> DONE_RESULT
```

> **Zentrale Invariante:** Das lokale UI-Echo (WebUI-Push + Statusleiste) wird immer ausgelöst, unabhängig vom Zustand des Providers oder vom Sendeergebnis. Selbst `type=none` erzeugt ein lokales Echo.

---

## Service-Lifecycle — begin()

```mermaid
flowchart TD
    START["begin(sendAutoNotificationMsg)"]
    RESET["end()\n_provider zurücksetzen\n_started = false"]
    READ_TYPE["esp3d_notification_type\naus NVS lesen"]
    IS_NONE{"type == none?"}
    STARTED_TRUE["_started = true\nreturn true"]
    READ_TOKENS["T1, T2, TS\n aus NVS lesen (Puffer fester Größe)"]
    SELECT{"Nach\nAnbietertyp verzweigen"}
    PARSE_EMAIL["parseEmailSettings(TS)\nemail#server:port[:method]"]
    PARSE_HA["parseServerPort(TS)\nserver:port"]
    MAKE_EMAIL["make_unique EmailNotificationProvider\n(T1, T2, email, server, port, method)"]
    MAKE_PUSHOVER["make_unique PushoverProvider(T1, T2)"]
    MAKE_TELEGRAM["make_unique TelegramProvider(T1, T2)"]
    MAKE_IFTTT["make_unique IFTTTProvider(T1, T2)"]
    MAKE_WHATSAPP["make_unique WhatsAppProvider(T1, T2)"]
    MAKE_HA["make_unique HomeAssistantProvider\n(T1, server, port)"]
    PARSE_FAIL["end()\nreturn false"]
    READ_AUTO["Lesen esp3d_auto_notification\n_autonotification = value"]
    SET_STARTED["_started = true"]
    SEND_AUTO{"sendAutoNotificationMsg\n&& _autonotification?"}
    AUTO_MSG["sendAutoNotification\n(ESP3D_NOTIFICATION_ONLINE)"]
    RETURN_TRUE["return true"]

    START --> RESET --> READ_TYPE --> IS_NONE
    IS_NONE -->|ja| STARTED_TRUE
    IS_NONE -->|nein| READ_TOKENS --> SELECT
    SELECT -->|pushover| MAKE_PUSHOVER
    SELECT -->|telegram| MAKE_TELEGRAM
    SELECT -->|ifttt| MAKE_IFTTT
    SELECT -->|whatsapp| MAKE_WHATSAPP
    SELECT -->|E-Mail| PARSE_EMAIL
    SELECT -->|homeassistant| PARSE_HA
    SELECT -->|Sonstige| PARSE_FAIL
    PARSE_EMAIL -->|OK| MAKE_EMAIL
    PARSE_EMAIL -->|Fehler| PARSE_FAIL
    PARSE_HA -->|OK| MAKE_HA
    PARSE_HA -->|Fehler| PARSE_FAIL
    MAKE_EMAIL & MAKE_PUSHOVER & MAKE_TELEGRAM & MAKE_IFTTT & MAKE_WHATSAPP & MAKE_HA --> READ_AUTO
    READ_AUTO --> SET_STARTED --> SEND_AUTO
    SEND_AUTO -->|ja| AUTO_MSG --> RETURN_TRUE
    SEND_AUTO -->|nein| RETURN_TRUE
```

---

## E-Mail-SMTP-Sequenz (mbedTLS)

Anders als HTTP-basierte Provider implementiert `EmailNotificationProvider` eine vollständige SMTP-Konversation direkt über mbedTLS und umgeht dabei `esp_http_client`.

**TLS-Fixes (a14):**

- **Zertifikatsbündel wird tatsächlich verwendet.** `mbedtls_ssl_config_defaults()` wird jetzt **vor** `esp_crt_bundle_attach()` aufgerufen (kanonische ESP-IDF-Reihenfolge). `esp_crt_bundle_attach()` installiert seinen CA-Verify-Callback in die Konfiguration, und der spätere Aufruf von `mbedtls_ssl_config_defaults()` setzte die Konfiguration zuvor zurück und entfernte das Bündel unbemerkt. Die ungenutzte leere `cacert`-Kette wurde entfernt.
- **Ein Verifizierungsfehler ist fatal.** Bei `VERIFY_REQUIRED` bedeutet ein von null verschiedenes Verifizierungsergebnis, dass der Server nicht authentifiziert werden konnte: Die Sitzung wird abgebrochen (`MBEDTLS_ERR_X509_CERT_VERIFY_FAILED`, Fehlerprotokoll mit den Verifizierungsinformationen), statt mit einer Warnung fortgesetzt zu werden, was die SMTP-Zugangsdaten stillschweigend einem Man-in-the-Middle aussetzen würde.

```mermaid
sequenceDiagram
    participant APP as EmailNotificationProvider
    participant MBEDTLS as mbedTLS (net + ssl)
    participant SMTP as SMTP-Server

    APP->>MBEDTLS: mbedtls_net_connect(server, port)

    alt method == "SSL" (implizites TLS, z. B. Port 465)
        APP->>MBEDTLS: performTlsHandshake()
        MBEDTLS-->>SMTP: TLS ClientHello
        SMTP-->>MBEDTLS: TLS ServerHello + Zertifikat
        MBEDTLS-->>APP: Handshake OK
        APP->>SMTP: EHLO [hostname]
        SMTP-->>APP: 250 Fähigkeiten
    else method == "TLS" (STARTTLS, z. B. Port 587)
        APP->>SMTP: EHLO [hostname]
        SMTP-->>APP: 250 Fähigkeiten
        APP->>SMTP: STARTTLS
        SMTP-->>APP: 220 Bereit
        APP->>MBEDTLS: performTlsHandshake()
        MBEDTLS-->>SMTP: TLS ClientHello
        SMTP-->>MBEDTLS: TLS ServerHello + Zertifikat
        MBEDTLS-->>APP: Handshake OK
        APP->>SMTP: EHLO [hostname]
        SMTP-->>APP: 250 Fähigkeiten
    end

    APP->>SMTP: AUTH LOGIN
    SMTP-->>APP: 334 (Aufforderung zum Benutzernamen)
    APP->>SMTP: base64(username)
    SMTP-->>APP: 334 (Aufforderung zum Passwort)
    APP->>SMTP: base64(password)
    SMTP-->>APP: 235 Authentifizierung erfolgreich

    APP->>SMTP: MAIL FROM:<email>
    SMTP-->>APP: 250 OK
    APP->>SMTP: RCPT TO:<email>
    SMTP-->>APP: 250 OK
    APP->>SMTP: DATA
    SMTP-->>APP: 354 Eingabe starten
    APP->>SMTP: Subject: [title]\r\n\r\n[message]\r\n.
    SMTP-->>APP: 250 OK
    APP->>SMTP: QUIT
    SMTP-->>APP: 221 Tschüss
```

> **Pufferbeschränkungen:** Fest 512 B (`BUF_SIZE`) für alle SMTP-I/O, 128 B für base64-Encoding. Keine VLAs. `calloc()`-Fehlschläge werden geprüft und protokolliert. Zeitüberschreitung der Verbindung: 5000 ms.

---

## HTTP-Provider-Sequenz (gemeinsame Basis)

Alle Provider außer Email nutzen diesen Pfad über `HttpNotificationProvider`.

```mermaid
sequenceDiagram
    participant PROV as ConcreteProvider
    participant BASE as HttpNotificationProvider
    participant HTTPC as esp_http_client
    participant SRV as Remote-Dienst

    PROV->>BASE: sendHttpPost(url, data, host, ssl, ct, auth)
    BASE->>HTTPC: esp_http_client_init(config)\ncrt_bundle_attach (wenn ssl=true)
    BASE->>HTTPC: set_header(Host, Content-Type, User-Agent …)
    BASE->>HTTPC: set_post_field(data)
    BASE->>HTTPC: esp_http_client_perform()
    HTTPC-->>SRV: HTTPS/HTTP POST
    SRV-->>HTTPC: HTTP-Antwort
    HTTPC-->>BASE: Statuscode
    alt status == 200
        BASE-->>PROV: _lastError = no_error, return true
    else status != 200
        BASE->>PROV: mapStatusCode(code) → Fehler-Enum
        BASE-->>PROV: _lastError gesetzt, false zurückgeben
    end
    BASE->>HTTPC: esp_http_client_cleanup()
```

> `TelegramProvider` überschreibt `mapStatusCode()`: HTTP 401 → `invalid_token1`, 400 → `invalid_token2`, 404 → `invalid_url`. Alle anderen Provider verwenden das Standard-Mapping (alles andere als 200 → `invalid_data`).

---

## Integrationsschnittpunkte

```mermaid
graph LR
    subgraph Network_Boot ["Netzwerk-Boot\nesp3d_network_services.cpp:143"]
        NET["esp3dNetworkServices.begin()"]
    end
    subgraph Commands ["ESP-Befehle"]
        ESP600["ESP600\nBenachrichtigung jetzt senden\nauth: user"]
        ESP610["ESP610\nBenachrichtigungskonfiguration abrufen/setzen\nset auth: admin"]
        ESP420["ESP420\nFirmware-Infobericht"]
        ESP401["ESP401\nEinstellungen schreiben → Neustart des Dienstes"]
    end
    subgraph GcodeHost ["Gcode-Host\nesp3d_gcode_host_service.cpp:2096"]
        GH["Stream-Fehlerbehandlung"]
    end
    SVC["esp3dNotificationsService"]
    subgraph SideChannels ["Ausgaben über Nebenkanäle (werden immer ausgelöst)"]
        WS["WebUI WebSocket\npushNotification()\nESP3D_HTTP_FEATURE"]
        SB["Beschriftung der Statusleiste\nstatus_bar_label\nESP3D_HAS_STATUS_BAR"]
    end
    PROV["Aktiver INotificationProvider\n(wenn konfiguriert)"]

    NET -->|"begin(sendAutoMsg=true)"| SVC
    ESP600 -->|"sendMSG()"| SVC
    ESP610 -->|"begin() / end()"| SVC
    ESP420 -->|"getType() / started()"| SVC
    ESP401 -->|"begin()"| SVC
    GH -->|"sendMSG()"| SVC
    SVC --> WS
    SVC --> SB
    SVC -->|"Wenn Provider gesetzt"| PROV
```

---

## Fehlermodell

```mermaid
graph TD
    E0["no_error - Vorgang erfolgreich"]
    E1["empty_message - sendMSG mit leerem String aufgerufen"]
    E2["invalid_message - Validierung der Meldung auf Anbiiterebene fehlgeschlagen"]
    E3["invalid_data - HTTP ungleich 200 (Standardzuordnung)"]
    E4["invalid_url - Aufbau der URL fehlgeschlagen oder HTTP 404"]
    E5["invalid_token1 - HTTP 401 (Telegram) oder ungültige primäre Zugangsdaten"]
    E6["invalid_token2 - HTTP 400 (Telegram) oder ungültige sekundäre Zugangsdaten"]
    E7["error - Netzwerk- oder TLS-Fehler"]
```

`ESP3DNotificationsService::getLastError()` delegiert an `_provider->getLastError()`, wenn ein Provider aktiv ist; es greift auf das eigene `_lastError` zurück (z. B. `empty_message`), wenn kein Provider vorhanden ist. `[ESP600]` meldet den numerischen Fehlerwert bei einem Sendefehler.

---

## Anpassung

Die Vorlagen für automatische Benachrichtigungstexte werden pro Board in `customizations/notifications/customizations.h` definiert (pro Board überschreibbar unter `boards/<board>/customizations/notifications/`):

```c
// Default (customizations/notifications/customizations.h)
#define ESP3D_NOTIFICATION_TITLE  "Hi from ESP3D"
#define ESP3D_NOTIFICATION_ONLINE "Hi, %ESP_NAME% is now online at %ESP_IP%"

// PiBot board override (boards/pibot_pendant_v1_0/customizations/notifications/)
#define ESP3D_NOTIFICATION_TITLE  "PiBot CNC Pendant"
#define ESP3D_NOTIFICATION_ONLINE "Hi, %ESP_NAME% is now online at %ESP_IP%"
```

Die Platzhalter `%ESP_NAME%` und `%ESP_IP%` (und alle weiteren, die von `esp3d_string::expandString()` unterstützt werden) werden vor jedem Senden sowohl im Titel als auch in der Nachricht ersetzt.

---

## Befehlsreferenz

| Befehl | Richtung | Auth-Stufe | Beschreibung |
|---|---|---|---|
| `[ESP600]<message>` | Schreiben | Benutzer | Sendet sofort eine Benachrichtigung mit dem aktiven Anbieter |
| `[ESP610]` | Lesen | — | Gibt den aktuellen `type`, `AUTO`, `TS` zurück (gibt niemals T1/T2 zurück) |
| `[ESP610] type=… T1=… T2=… TS=… AUTO=…` | Schreiben | admin | Aktualisiert die Benachrichtigungseinstellungen und startet den Dienst live neu (kein Neustart des Systems) |
| `[ESP420]` | Lesen | — | Firmware-Infobericht — enthält die Zeichenkette des aktiven Benachrichtigungstyps |

---

## Wichtige Dateien

| Datei | Rolle |
|---|---|
| `main/modules/notifications/esp3d_notifications_service.h/.cpp` | Singleton-Orchestrator — Parsen der Einstellungen, Lebenszyklus des Anbieters, `sendMSG()` |
| `main/modules/notifications/esp3d_notification_provider.h` | Abstrakte Schnittstelle `INotificationProvider` + Enum `ESP3DNotificationError` |
| `main/modules/notifications/esp3d_http_notification_provider.h/.cpp` | Gemeinsame HTTP/HTTPS-POST+GET-Basis (`esp_http_client`) für alle HTTP-Anbieter |
| `main/modules/notifications/esp3d_email_notification.h/.cpp` | E-Mail: Roher mbedTLS-SMTP-Client (implizites SSL + STARTTLS) |
| `main/modules/notifications/esp3d_pushover_notification.h/.cpp` | Pushover HTTPS POST |
| `main/modules/notifications/esp3d_telegram_notification.h/.cpp` | Telegram HTTPS POST + benutzerdefinierter `mapStatusCode()` |
| `main/modules/notifications/esp3d_ifttt_notification.h/.cpp` | IFTTT-Webhooks HTTPS POST |
| `main/modules/notifications/esp3d_whatsapp_notification.h/.cpp` | WhatsApp über CallMeBot HTTPS GET |
| `main/modules/notifications/esp3d_homeassistant_notification.h/.cpp` | Home Assistant lokale HTTP POST |
| `main/core/commands/esp600.cpp` | `[ESP600]` — Benachrichtigung sofort senden |
| `main/core/commands/esp610.cpp` | `[ESP610]` — Konfiguration abrufen/setzen, Dienst ohne Neustart neu starten |
| `main/modules/network/esp3d_network_services.cpp:143` | Löst die automatische Benachrichtigung aus, wenn das Netzwerk bereit ist |
| `main/modules/gcode_host/esp3d_gcode_host_service.cpp:2096` | Löst die automatische Benachrichtigung bei einem Stream-Fehler aus |
| `customizations/notifications/customizations.h` | Vorlagen für Titel + Online-Nachricht |

---

## Verwandte Dokumentation

- [authentication.md](authentication.md) — die von ESP600 (Benutzer) und ESP610 SET (admin) erforderlichen Authentifizierungsstufen
- [network.md](network.md) — Netzwerk-Lebenszyklus, der die automatische "online"-Benachrichtigung über `esp3dNetworkServices.begin()` auslöst
- [gcode_host.md](gcode_host.md) — die Gcode-Streaming-Schicht, die Fehlerbenachrichtigungen auslöst
- [mdns.md](mdns.md) — `notification`-TXT-Datensatz, der den aktiven Anbietertyp auf `_device-info._tcp` bekannt gibt
- [websocket_server.md](websocket_server.md) — WebUI-WebSocket-Dienst, der den Aufruf `pushNotification()` über den Nebenkanal empfängt
- [values.md](values.md) — `ESP3DValues`-Observable, das die `status_bar_label`-Aktualisierung bei jedem `sendMSG()` empfängt


## Entwurfsdokumente (Repository)

- [notifications_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/notifications_system.md)
