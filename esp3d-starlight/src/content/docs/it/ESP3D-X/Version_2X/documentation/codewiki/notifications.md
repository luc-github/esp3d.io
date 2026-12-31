---
title: "Modulo di notifiche"
---

# Modulo di notifiche

Il modulo di notifiche fornisce un **sistema di notifiche push a canale singolo e modulare** per il firmware della pulsantiera ESP3D-X. Quando si verifica un evento rilevante — avvio del dispositivo, un comando manuale o un errore nel flusso gcode — il modulo invia un titolo breve + un messaggio a un servizio configurato esternamente: Pushover, Email (SMTP/TLS), Telegram, IFTTT, WhatsApp o Home Assistant.

Solo un provider è attivo alla volta. Il provider attivo viene selezionato all'avvio dalle impostazioni NVS, istanziato dal singleton `ESP3DNotificationsService` e resta attivo fino alla chiamata di `end()` o alla riconfigurazione delle impostazioni tramite `[ESP610]`.

Protezione della funzionalità: `ESP3D_NOTIFICATIONS_FEATURE`.

---

## Panoramica dell'architettura

```mermaid
graph TD
    SVC["ESP3DNotificationsService\n(singleton)\nesp3dNotificationsService"]
    IFACE["INotificationProvider\n(interfaccia astratta)"]
    HTTP_BASE["HttpNotificationProvider\n(base HTTP/HTTPS condivisa)"]
    PUSHOVER["PushoverProvider\nHTTPS POST"]
    TELEGRAM["TelegramProvider\nHTTPS POST"]
    IFTTT["IFTTTProvider\nHTTPS POST"]
    WHATSAPP["WhatsAppProvider\nHTTPS GET tramite CallMeBot"]
    HA["HomeAssistantProvider\nHTTP POST (LAN locale)"]
    EMAIL["EmailNotificationProvider\nSMTP tramite mbedTLS\n(nessuna base HTTP)"]
    HTTP_CLIENT["esp_http_client\n(ESP-IDF)"]
    MBED["mbedTLS\n(ESP-IDF)"]
    SETTINGS["ESP3DSettings\n(NVS)"]

    SVC -->|"possiede unique_ptr"| IFACE
    IFACE --> HTTP_BASE
    IFACE --> EMAIL
    HTTP_BASE --> PUSHOVER
    HTTP_BASE --> TELEGRAM
    HTTP_BASE --> IFTTT
    HTTP_BASE --> WHATSAPP
    HTTP_BASE --> HA
    HTTP_BASE -->|"sendHttpPost/Get"| HTTP_CLIENT
    EMAIL -->|"Handshake TLS\nComandi SMTP"| MBED
    SVC -->|"legge tipo + token"| SETTINGS
```

---

## Gerarchia dei componenti

```mermaid
classDiagram
    class INotificationProvider {
        <<interfaccia astratta>>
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
    ESP3DNotificationsService --> INotificationProvider : possiede (unique_ptr)
```

---

## Tipi di provider

| Valore enum | `ESP3DNotificationType` | Trasporto | token1 | token2 | token_setting (`TS`) |
|---|---|---|---|---|---|
| 0 | `none` | — | — | — | — |
| 1 | `pushover` | HTTPS POST `api.pushover.net` | chiave utente | token app | *(non usato)* |
| 2 | `email` | SMTP SSL (465) / STARTTLS (587) | nome utente SMTP | password SMTP | `email#server:port[:method]` |
| ~~3~~ | ~~`line`~~ | *(rimosso — spazio preservato)* | — | — | — |
| 4 | `telegram` | HTTPS POST `api.telegram.org` | token del bot | id della chat | *(non usato)* |
| 5 | `ifttt` | HTTPS POST `maker.ifttt.com` | nome dell'evento | chiave webhook | *(non usato)* |
| 6 | `whatsapp` | HTTPS GET `api.callmebot.com` | numero di telefono | chiave API | *(non usato)* |
| 7 | `homeassistant` | HTTP POST (semplice, LAN locale) | token HA a lunga durata | *(non usato)* | `server:port` |

> ⚠️ Il valore enum `3` è stato rimosso (provider LINE). Lo spazio è intenzionale: i valori NVS persistiti di firmware precedenti possono ancora contenere `3`. Non riutilizzare questo valore.

---

## Impostazioni NVS

| Indice dell'impostazione | Dimensione | Contenuto |
|---|---|---|
| `esp3d_notification_type` | byte | cast di `ESP3DNotificationType` |
| `esp3d_notification_token_1` | 64 B (`SIZE_OF_SETTING_NOFIFICATION_T1`) | credenziale primaria (nome utente, chiave utente, token del bot, telefono …) |
| `esp3d_notification_token_2` | 64 B (`SIZE_OF_SETTING_NOFIFICATION_T2`) | credenziale secondaria (password, token app, id della chat, chiave API …) |
| `esp3d_notification_token_setting` | 128 B (`SIZE_OF_SETTING_NOFIFICATION_TS`) | configurazione extra specifica del provider (vedi tabella sopra) |
| `esp3d_auto_notification` | byte (bool) | invia automaticamente il messaggio "online" all'avvio della rete |

`T1` e `T2` sono **chiavi protette**: vengono offuscate negli export di configurazione `.ok` e non vengono mai restituite dalle query GET `[ESP610]`.

### Parsing dell'impostazione del token

```mermaid
flowchart LR
    subgraph Email ["Email TS: email#server:port[:method]"]
        E1["email"] --> EH["#"] --> E2["server"] --> EC[":"] --> E3["porta"] --> EC2["[:method]"]
    end
    subgraph HA ["HomeAssistant TS: server:port"]
        H1["server"] --> HC[":"] --> H2["porta"]
    end
    subgraph Others ["Tutti gli altri provider"]
        O1["Campo TS ignorato"]
    end
```

---

## Flusso dei dati — sendMSG()

```mermaid
flowchart TD
    CALLER["Chiamante\n(comando ESP600 / host gcode / auto-notifica)"]
    EXPAND["esp3d_string::expandString()\nespandi %ESP_NAME% %ESP_IP% …"]
    EMPTY{"messaggio\nvuoto?"}
    ERR_EMPTY["_lastError = empty_message\nreturn false"]
    WEBUI["esp3dWsWebUiService\n.pushNotification()\nguardia: ESP3D_HTTP_FEATURE"]
    STATUSBAR["esp3dXValues\n.set_value(status_bar_label)\nguardia: ESP3D_HAS_STATUS_BAR"]
    HASPROVIDER{"provider\nconfigurato\n& avviato?"}
    PROVIDER["_provider->send(title, message)"]
    DONE_TRUE["return true"]
    DONE_RESULT["return send() result"]

    CALLER --> EXPAND
    EXPAND --> EMPTY
    EMPTY -->|sì| ERR_EMPTY
    EMPTY -->|no| WEBUI
    WEBUI --> STATUSBAR
    STATUSBAR --> HASPROVIDER
    HASPROVIDER -->|no| DONE_TRUE
    HASPROVIDER -->|sì| PROVIDER
    PROVIDER --> DONE_RESULT
```

> **Invariante principale:** l'eco locale dell'interfaccia (push WebUI + barra di stato) viene sempre attivato, indipendentemente dallo stato del provider o dall'esito dell'invio. Anche `type=none` produce un eco locale.

---

## Ciclo di vita del servizio — begin()

```mermaid
flowchart TD
    START["begin(sendAutoNotificationMsg)"]
    RESET["end()\nazzera _provider\n_started = false"]
    READ_TYPE["Legge esp3d_notification_type\nda NVS"]
    IS_NONE{"type == none?"}
    STARTED_TRUE["_started = true\nreturn true"]
    READ_TOKENS["Legge T1, T2, TS\nda NVS (buffer di dimensione fissa)"]
    SELECT{"Switch sul\ntipo di provider"}
    PARSE_EMAIL["parseEmailSettings(TS)\nemail#server:port[:method]"]
    PARSE_HA["parseServerPort(TS)\nserver:port"]
    MAKE_EMAIL["make_unique EmailNotificationProvider\n(T1, T2, email, server, port, method)"]
    MAKE_PUSHOVER["make_unique PushoverProvider(T1, T2)"]
    MAKE_TELEGRAM["make_unique TelegramProvider(T1, T2)"]
    MAKE_IFTTT["make_unique IFTTTProvider(T1, T2)"]
    MAKE_WHATSAPP["make_unique WhatsAppProvider(T1, T2)"]
    MAKE_HA["make_unique HomeAssistantProvider\n(T1, server, port)"]
    PARSE_FAIL["end()\nreturn false"]
    READ_AUTO["Legge esp3d_auto_notification\n_autonotification = value"]
    SET_STARTED["_started = true"]
    SEND_AUTO{"sendAutoNotificationMsg\n&& _autonotification?"}
    AUTO_MSG["sendAutoNotification\n(ESP3D_NOTIFICATION_ONLINE)"]
    RETURN_TRUE["return true"]

    START --> RESET --> READ_TYPE --> IS_NONE
    IS_NONE -->|sì| STARTED_TRUE
    IS_NONE -->|no| READ_TOKENS --> SELECT
    SELECT -->|pushover| MAKE_PUSHOVER
    SELECT -->|telegram| MAKE_TELEGRAM
    SELECT -->|ifttt| MAKE_IFTTT
    SELECT -->|whatsapp| MAKE_WHATSAPP
    SELECT -->|email| PARSE_EMAIL
    SELECT -->|homeassistant| PARSE_HA
    SELECT -->|altro| PARSE_FAIL
    PARSE_EMAIL -->|ok| MAKE_EMAIL
    PARSE_EMAIL -->|errore| PARSE_FAIL
    PARSE_HA -->|ok| MAKE_HA
    PARSE_HA -->|errore| PARSE_FAIL
    MAKE_EMAIL & MAKE_PUSHOVER & MAKE_TELEGRAM & MAKE_IFTTT & MAKE_WHATSAPP & MAKE_HA --> READ_AUTO
    READ_AUTO --> SET_STARTED --> SEND_AUTO
    SEND_AUTO -->|sì| AUTO_MSG --> RETURN_TRUE
    SEND_AUTO -->|no| RETURN_TRUE
```

---

## Sequenza email SMTP (mbedTLS)

A differenza dei provider basati su HTTP, `EmailNotificationProvider` implementa una conversazione SMTP completa direttamente su mbedTLS, bypassando `esp_http_client`.

**Correzioni TLS (a14):**

- **Bundle di certificati effettivamente utilizzato.** `mbedtls_ssl_config_defaults()` ora viene chiamato **prima** di `esp_crt_bundle_attach()` (ordine canonico di ESP-IDF). `esp_crt_bundle_attach()` installa la sua callback di verifica della CA nella configurazione, e la successiva chiamata a `mbedtls_ssl_config_defaults()` ripristinava la configurazione cancellando silenziosamente il bundle. La catena `cacert` vuota non utilizzata è stata rimossa.
- **Il fallimento della verifica è fatale.** Con `VERIFY_REQUIRED`, un risultato di verifica diverso da zero significa che non è stato possibile autenticare il server: la sessione viene interrotta (`MBEDTLS_ERR_X509_CERT_VERIFY_FAILED`, log di errore con le informazioni sulla verifica) invece di continuare con un avviso, che esporrebbe silenziosamente le credenziali SMTP a un uomo nel mezzo.

```mermaid
sequenceDiagram
    participant APP as EmailNotificationProvider
    participant MBEDTLS as mbedTLS (net + ssl)
    participant SMTP as Server SMTP

    APP->>MBEDTLS: mbedtls_net_connect(server, port)

    alt method == "SSL" (TLS implicito, ad esempio porta 465)
        APP->>MBEDTLS: performTlsHandshake()
        MBEDTLS-->>SMTP: TLS ClientHello
        SMTP-->>MBEDTLS: TLS ServerHello + Certificato
        MBEDTLS-->>APP: handshake OK
        APP->>SMTP: EHLO [hostname]
        SMTP-->>APP: 250 funzionalità
    else method == "TLS" (STARTTLS, ad esempio porta 587)
        APP->>SMTP: EHLO [hostname]
        SMTP-->>APP: 250 funzionalità
        APP->>SMTP: STARTTLS
        SMTP-->>APP: 220 Pronto
        APP->>MBEDTLS: performTlsHandshake()
        MBEDTLS-->>SMTP: TLS ClientHello
        SMTP-->>MBEDTLS: TLS ServerHello + Certificato
        MBEDTLS-->>APP: handshake OK
        APP->>SMTP: EHLO [hostname]
        SMTP-->>APP: 250 capacità
    end

    APP->>SMTP: AUTH LOGIN
    SMTP-->>APP: 334 (richiesta nome utente)
    APP->>SMTP: base64(username)
    SMTP-->>APP: 334 (richiesta password)
    APP->>SMTP: base64(password)
    SMTP-->>APP: 235 Autenticazione riuscita

    APP->>SMTP: MAIL FROM:<email>
    SMTP-->>APP: 250 OK
    APP->>SMTP: RCPT TO:<email>
    SMTP-->>APP: 250 OK
    APP->>SMTP: DATA
    SMTP-->>APP: 354 Inizio input
    APP->>SMTP: Subject: [title]\r\n\r\n[message]\r\n.
    SMTP-->>APP: 250 OK
    APP->>SMTP: QUIT
    SMTP-->>APP: 221 Arrivederci
```

> **Vincoli del buffer:** 512 B fissi (`BUF_SIZE`) per tutte le operazioni I/O SMTP, 128 B per la codifica base64. Nessun VLA. I fallimenti di `calloc()` vengono verificati e registrati. Timeout di connessione: 5000 ms.

---

## Sequenza del provider HTTP (base condivisa)

Tutti i provider tranne Email condividono questo percorso tramite `HttpNotificationProvider`.

```mermaid
sequenceDiagram
    participant PROV as ConcreteProvider
    participant BASE as HttpNotificationProvider
    participant HTTPC as esp_http_client
    participant SRV as Servizio remoto

    PROV->>BASE: sendHttpPost(url, data, host, ssl, ct, auth)
    BASE->>HTTPC: esp_http_client_init(config)\ncrt_bundle_attach (quando ssl=true)
    BASE->>HTTPC: set_header(Host, Content-Type, User-Agent …)
    BASE->>HTTPC: set_post_field(data)
    BASE->>HTTPC: esp_http_client_perform()
    HTTPC-->>SRV: HTTPS/HTTP POST
    SRV-->>HTTPC: Risposta HTTP
    HTTPC-->>BASE: codice di stato
    alt status == 200
        BASE-->>PROV: _lastError = no_error, return true
    else status != 200
        BASE->>PROV: mapStatusCode(code) → enum di errore
        BASE-->>PROV: _lastError impostato, restituisce false
    end
    BASE->>HTTPC: esp_http_client_cleanup()
```

> `TelegramProvider` sovrascrive `mapStatusCode()`: HTTP 401 → `invalid_token1`, 400 → `invalid_token2`, 404 → `invalid_url`. Tutti gli altri provider usano la mappatura predefinita (non-200 → `invalid_data`).

---

## Punti di integrazione

```mermaid
graph LR
    subgraph Network_Boot ["Network Boot\nesp3d_network_services.cpp:143"]
        NET["esp3dNetworkServices.begin()"]
    end
    subgraph Commands ["ESP-Commands"]
        ESP600["ESP600\nInvia ora la notifica\nauth: user"]
        ESP610["ESP610\nOttieni/Imposta configurazione notifica\nset auth: admin"]
        ESP420["ESP420\nReport informazioni firmware"]
        ESP401["ESP401\nScrittura impostazioni → riavvio servizio"]
    end
    subgraph GcodeHost ["Gcode Host\nesp3d_gcode_host_service.cpp:2096"]
        GH["Gestore errori dello stream"]
    end
    SVC["esp3dNotificationsService"]
    subgraph SideChannels ["Uscite laterali (sempre attivate)"]
        WS["WebUI WebSocket\npushNotification()\nESP3D_HTTP_FEATURE"]
        SB["Etichetta della barra di stato\nstatus_bar_label\nESP3D_HAS_STATUS_BAR"]
    end
    PROV["INotificationProvider attivo\n(se configurato)"]

    NET -->|"begin(sendAutoMsg=true)"| SVC
    ESP600 -->|"sendMSG()"| SVC
    ESP610 -->|"begin() / end()"| SVC
    ESP420 -->|"getType() / started()"| SVC
    ESP401 -->|"begin()"| SVC
    GH -->|"sendMSG()"| SVC
    SVC --> WS
    SVC --> SB
    SVC -->|"se provider impostato"| PROV
```

---

## Modello di errori

```mermaid
graph TD
    E0["no_error - Operazione riuscita"]
    E1["empty_message - sendMSG chiamato con stringa vuota"]
    E2["invalid_message - Convalida del messaggio a livello di provider non riuscita"]
    E3["invalid_data - HTTP non-200 (mapping predefinito)"]
    E4["invalid_url - Creazione dell'URL non riuscita o HTTP 404"]
    E5["invalid_token1 - HTTP 401 (Telegram) o credenziale primaria non valida"]
    E6["invalid_token2 - HTTP 400 (Telegram) o credenziale secondaria non valida"]
    E7["error - Errore di rete o TLS"]
```

`ESP3DNotificationsService::getLastError()` delega a `_provider->getLastError()` quando un provider è attivo; ricorre al proprio `_lastError` (ad es. `empty_message`) quando non esiste alcun provider. `[ESP600]` riporta il valore numerico dell'errore in caso di errore di invio.

---

## Personalizzazione

I template dei messaggi di auto-notifica sono definiti per scheda in `customizations/notifications/customizations.h` (sovrascrivibili per scheda in `boards/<board>/customizations/notifications/`):

```c
// Default (customizations/notifications/customizations.h)
#define ESP3D_NOTIFICATION_TITLE  "Hi from ESP3D"
#define ESP3D_NOTIFICATION_ONLINE "Hi, %ESP_NAME% is now online at %ESP_IP%"

// PiBot board override (boards/pibot_pendant_v1_0/customizations/notifications/)
#define ESP3D_NOTIFICATION_TITLE  "PiBot CNC Pendant"
#define ESP3D_NOTIFICATION_ONLINE "Hi, %ESP_NAME% is now online at %ESP_IP%"
```

I segnaposto `%ESP_NAME%` e `%ESP_IP%` (e qualsiasi altro supportato da `esp3d_string::expandString()`) vengono espansi sia nel titolo sia nel messaggio prima di ogni invio.

---

## Riferimento dei comandi

| Comando | Direzione | Livello di autenticazione | Descrizione |
|---|---|---|---|
| `[ESP600]<message>` | Scrittura | utente | Invia immediatamente una notifica usando il provider attivo |
| `[ESP610]` | Lettura | — | Restituisce `type`, `AUTO`, `TS` attuali (non restituisce mai T1/T2) |
| `[ESP610] type=… T1=… T2=… TS=… AUTO=…` | Scrittura | admin | Aggiorna le impostazioni delle notifiche e riavvia il servizio a caldo (senza riavvio) |
| `[ESP420]` | Lettura | — | Report delle informazioni sul firmware — include la stringa del tipo di notifica attivo |

---

## File principali

| File | Ruolo |
|---|---|
| `main/modules/notifications/esp3d_notifications_service.h/.cpp` | Orchestratore singleton — analisi delle impostazioni, ciclo di vita dei provider, `sendMSG()` |
| `main/modules/notifications/esp3d_notification_provider.h` | Interfaccia astratta `INotificationProvider` + enum `ESP3DNotificationError` |
| `main/modules/notifications/esp3d_http_notification_provider.h/.cpp` | Base condivisa POST+GET HTTP/HTTPS (`esp_http_client`) per tutti i provider HTTP |
| `main/modules/notifications/esp3d_email_notification.h/.cpp` | Email: client SMTP mbedTLS grezzo (SSL implicito + STARTTLS) |
| `main/modules/notifications/esp3d_pushover_notification.h/.cpp` | Pushover HTTPS POST |
| `main/modules/notifications/esp3d_telegram_notification.h/.cpp` | Telegram HTTPS POST + `mapStatusCode()` personalizzata |
| `main/modules/notifications/esp3d_ifttt_notification.h/.cpp` | IFTTT webhooks HTTPS POST |
| `main/modules/notifications/esp3d_whatsapp_notification.h/.cpp` | WhatsApp tramite CallMeBot HTTPS GET |
| `main/modules/notifications/esp3d_homeassistant_notification.h/.cpp` | Home Assistant HTTP POST locale |
| `main/core/commands/esp600.cpp` | `[ESP600]` — invia subito la notifica |
| `main/core/commands/esp610.cpp` | `[ESP610]` — ottieni/imposta la configurazione, riavvia il servizio senza riavvio |
| `main/modules/network/esp3d_network_services.cpp:143` | Trigger di auto-notifica alla disponibilità della rete |
| `main/modules/gcode_host/esp3d_gcode_host_service.cpp:2096` | Trigger di auto-notifica in caso di errore di streaming |
| `customizations/notifications/customizations.h` | Template del titolo + messaggio online |

---

## Documentazione correlata

- [authentication.md](authentication.md) — livelli di autenticazione richiesti da ESP600 (utente) ed ESP610 SET (admin)
- [network.md](network.md) — ciclo di vita della rete che attiva l'auto-notifica "online" tramite `esp3dNetworkServices.begin()`
- [gcode_host.md](gcode_host.md) — livello di streaming gcode che attiva le notifiche di errore
- [mdns.md](mdns.md) — record TXT `notification` che pubblicizza il tipo di provider attivo su `_device-info._tcp`
- [websocket_server.md](websocket_server.md) — servizio WebSocket WebUI che riceve la chiamata `pushNotification()` dal canale laterale
- [values.md](values.md) — osservabile `ESP3DValues` che riceve l'aggiornamento di `status_bar_label` a ogni `sendMSG()`


## Documenti di progettazione (repository)

- [notifications_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/notifications_system.md)
