---
title: "Module de notifications"
---

# Module de notifications

Le module de notifications fournit un **système de notifications push à canal unique et extensible** pour le firmware du boîtier de commande ESP3D-X. Lorsqu'un événement notable se produit — démarrage de l'appareil, commande manuelle ou erreur de flux gcode — le module envoie un titre court + un message à un service configuré extérieurement : Pushover, Email (SMTP/TLS), Telegram, IFTTT, WhatsApp ou Home Assistant.

Un seul fournisseur est actif à la fois. Le fournisseur actif est sélectionné au démarrage à partir des réglages NVS, instancié par le singleton `ESP3DNotificationsService`, et reste actif jusqu'à ce que `end()` soit appelé ou que les réglages soient reconfigurés via `[ESP610]`.

Garde de fonctionnalité : `ESP3D_NOTIFICATIONS_FEATURE`.

---

## Aperçu de l'architecture

```mermaid
graph TD
    SVC["ESP3DNotificationsService\n(singleton)\nesp3dNotificationsService"]
    IFACE["INotificationProvider\n(interface abstraite)"]
    HTTP_BASE["HttpNotificationProvider\n(base HTTP/HTTPS partagée)"]
    PUSHOVER["PushoverProvider\nHTTPS POST"]
    TELEGRAM["TelegramProvider\nHTTPS POST"]
    IFTTT["IFTTTProvider\nHTTPS POST"]
    WHATSAPP["WhatsAppProvider\nHTTPS GET via CallMeBot"]
    HA["HomeAssistantProvider\nHTTP POST (LAN local)"]
    EMAIL["EmailNotificationProvider\nSMTP via mbedTLS\n(pas de base HTTP)"]
    HTTP_CLIENT["esp_http_client\n(ESP-IDF)"]
    MBED["mbedTLS\n(ESP-IDF)"]
    SETTINGS["ESP3DSettings\n(NVS)"]

    SVC -->|"possède unique_ptr"| IFACE
    IFACE --> HTTP_BASE
    IFACE --> EMAIL
    HTTP_BASE --> PUSHOVER
    HTTP_BASE --> TELEGRAM
    HTTP_BASE --> IFTTT
    HTTP_BASE --> WHATSAPP
    HTTP_BASE --> HA
    HTTP_BASE -->|"sendHttpPost/Get"| HTTP_CLIENT
    EMAIL -->|"poignée de main TLS\ncommandes SMTP"| MBED
    SVC -->|"lit le type + les jetons"| SETTINGS
```

---

## Hiérarchie des composants

```mermaid
classDiagram
    class INotificationProvider {
        <<abstract interface>>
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
    ESP3DNotificationsService --> INotificationProvider : owns (unique_ptr)
```

---

## Types de fournisseurs

| Valeur d'enum | `ESP3DNotificationType` | Transport | token1 | token2 | token_setting (`TS`) |
|---|---|---|---|---|---|
| 0 | `none` | — | — | — | — |
| 1 | `pushover` | HTTPS POST `api.pushover.net` | clé utilisateur | jeton d'application | *(non utilisé)* |
| 2 | `email` | SMTP SSL (465) / STARTTLS (587) | nom d'utilisateur SMTP | mot de passe SMTP | `email#server:port[:method]` |
| ~~3~~ | ~~`line`~~ | *(supprimé — l'intervalle est conservé)* | — | — | — |
| 4 | `telegram` | HTTPS POST `api.telegram.org` | jeton du bot | id du chat | *(non utilisé)* |
| 5 | `ifttt` | HTTPS POST `maker.ifttt.com` | nom de l'événement | clé webhook | *(non utilisé)* |
| 6 | `whatsapp` | HTTPS GET `api.callmebot.com` | numéro de téléphone | clé d'API | *(non utilisé)* |
| 7 | `homeassistant` | HTTP POST (clair, LAN local) | jeton longue durée HA | *(non utilisé)* | `server:port` |

> ⚠️ La valeur d'enum `3` a été supprimée (fournisseur LINE). L'intervalle est volontaire — les valeurs NVS persistantes d'anciens firmware peuvent encore contenir `3`. Ne réutilisez pas cette valeur.

---

## Réglages NVS

| Index du réglage | Taille | Contenu |
|---|---|---|
| `esp3d_notification_type` | octet | cast `ESP3DNotificationType` |
| `esp3d_notification_token_1` | 64 B (`SIZE_OF_SETTING_NOFIFICATION_T1`) | Identifiant principal (nom d'utilisateur, clé utilisateur, jeton du bot, téléphone …) |
| `esp3d_notification_token_2` | 64 B (`SIZE_OF_SETTING_NOFIFICATION_T2`) | Identifiant secondaire (mot de passe, jeton d'application, id du chat, clé d'API …) |
| `esp3d_notification_token_setting` | 128 B (`SIZE_OF_SETTING_NOFIFICATION_TS`) | Configuration supplémentaire propre au fournisseur (voir le tableau ci-dessus) |
| `esp3d_auto_notification` | octet (bool) | Envoie automatiquement le message « online » au démarrage du réseau |

`T1` et `T2` sont des **clés protégées** — elles sont brouillées dans les exports de configuration `.ok` et ne sont jamais renvoyées par les requêtes GET de `[ESP610]`.

### Analyse du réglage de jeton

```mermaid
flowchart LR
    subgraph Email ["Email TS : email#server:port[:method]"]
        E1["email"] --> EH["#"] --> E2["server"] --> EC[":"] --> E3["port"] --> EC2["[:method]"]
    end
    subgraph HA ["HomeAssistant TS : server:port"]
        H1["server"] --> HC[":"] --> H2["port"]
    end
    subgraph Others ["Tous les autres fournisseurs"]
        O1["Champ TS ignoré"]
    end
```

---

## Flux de données — sendMSG()

```mermaid
flowchart TD
    CALLER["Caller\n(ESP600 cmd / gcode host / auto-notification)"]
    EXPAND["esp3d_string::expandString()\nexpand %ESP_NAME% %ESP_IP% …"]
    EMPTY{"message\nempty?"}
    ERR_EMPTY["_lastError = empty_message\nreturn false"]
    WEBUI["esp3dWsWebUiService\n.pushNotification()\nguard: ESP3D_HTTP_FEATURE"]
    STATUSBAR["esp3dXValues\n.set_value(status_bar_label)\nguard: ESP3D_HAS_STATUS_BAR"]
    HASPROVIDER{"provider\nconfigured\n& started?"}
    PROVIDER["_provider->send(title, message)"]
    DONE_TRUE["return true"]
    DONE_RESULT["return send() result"]

    CALLER --> EXPAND
    EXPAND --> EMPTY
    EMPTY -->|yes| ERR_EMPTY
    EMPTY -->|no| WEBUI
    WEBUI --> STATUSBAR
    STATUSBAR --> HASPROVIDER
    HASPROVIDER -->|no| DONE_TRUE
    HASPROVIDER -->|yes| PROVIDER
    PROVIDER --> DONE_RESULT
```

> **Invariance clé :** l'écho local de l'interface (push WebUI + barre d'état) se déclenche toujours, quel que soit l'état du fournisseur ou le résultat de l'envoi. Même `type=none` produira un écho local.

---

## Cycle de vie du service — begin()

```mermaid
flowchart TD
    START["begin(sendAutoNotificationMsg)"]
    RESET["end()\nréinitialise _provider\n_started = false"]
    READ_TYPE["Lit esp3d_notification_type\ndepuis NVS"]
    IS_NONE{"type == none?"}
    STARTED_TRUE["_started = true\nreturn true"]
    READ_TOKENS["Lit T1, T2, TS\ndepuis NVS (tampons de taille fixe)"]
    SELECT{"Selon le type de\nfournisseur"}
    PARSE_EMAIL["parseEmailSettings(TS)\nemail#server:port[:method]"]
    PARSE_HA["parseServerPort(TS)\nserver:port"]
    MAKE_EMAIL["make_unique EmailNotificationProvider\n(T1, T2, email, server, port, method)"]
    MAKE_PUSHOVER["make_unique PushoverProvider(T1, T2)"]
    MAKE_TELEGRAM["make_unique TelegramProvider(T1, T2)"]
    MAKE_IFTTT["make_unique IFTTTProvider(T1, T2)"]
    MAKE_WHATSAPP["make_unique WhatsAppProvider(T1, T2)"]
    MAKE_HA["make_unique HomeAssistantProvider\n(T1, server, port)"]
    PARSE_FAIL["end()\nreturn false"]
    READ_AUTO["Lit esp3d_auto_notification\n_autonotification = value"]
    SET_STARTED["_started = true"]
    SEND_AUTO{"sendAutoNotificationMsg\n&& _autonotification?"}
    AUTO_MSG["sendAutoNotification\n(ESP3D_NOTIFICATION_ONLINE)"]
    RETURN_TRUE["return true"]

    START --> RESET --> READ_TYPE --> IS_NONE
    IS_NONE -->|oui| STARTED_TRUE
    IS_NONE -->|non| READ_TOKENS --> SELECT
    SELECT -->|pushover| MAKE_PUSHOVER
    SELECT -->|telegram| MAKE_TELEGRAM
    SELECT -->|ifttt| MAKE_IFTTT
    SELECT -->|whatsapp| MAKE_WHATSAPP
    SELECT -->|email| PARSE_EMAIL
    SELECT -->|homeassistant| PARSE_HA
    SELECT -->|autre| PARSE_FAIL
    PARSE_EMAIL -->|ok| MAKE_EMAIL
    PARSE_EMAIL -->|échec| PARSE_FAIL
    PARSE_HA -->|ok| MAKE_HA
    PARSE_HA -->|échec| PARSE_FAIL
    MAKE_EMAIL & MAKE_PUSHOVER & MAKE_TELEGRAM & MAKE_IFTTT & MAKE_WHATSAPP & MAKE_HA --> READ_AUTO
    READ_AUTO --> SET_STARTED --> SEND_AUTO
    SEND_AUTO -->|oui| AUTO_MSG --> RETURN_TRUE
    SEND_AUTO -->|non| RETURN_TRUE
```

---

## Séquence SMTP par e-mail (mbedTLS)

Contrairement aux fournisseurs basés sur HTTP, `EmailNotificationProvider` met en œuvre une conversation SMTP complète directement via mbedTLS, en contournant `esp_http_client`.

**TLS fixes (a14):**

- **Paquet de certificats réellement utilisé.** `mbedtls_ssl_config_defaults()` est désormais appelé **avant** `esp_crt_bundle_attach()` (ordre canonique de l'ESP-IDF). `esp_crt_bundle_attach()` installe son callback de vérification du CA dans la configuration, et l'appel ultérieur à `mbedtls_ssl_config_defaults()` réinitialisait la configuration et effaçait silencieusement le bundle. La chaîne `cacert` vide non utilisée a été supprimée.
- **L'échec de la vérification est fatal.** Avec `VERIFY_REQUIRED`, un résultat de vérification non nul signifie que le serveur n'a pas pu être authentifié : la session est interrompue (`MBEDTLS_ERR_X509_CERT_VERIFY_FAILED`, journal d'erreurs avec les informations de vérification) au lieu de continuer avec un simple avertissement, ce qui exposerait silencieusement les identifiants SMTP à un homme du milieu.

```mermaid
sequenceDiagram
    participant APP as EmailNotificationProvider
    participant MBEDTLS as mbedTLS (net + ssl)
    participant SMTP as SMTP Server

    APP->>MBEDTLS: mbedtls_net_connect(server, port)

    alt method == "SSL" (implicit TLS, e.g. port 465)
        APP->>MBEDTLS: performTlsHandshake()
        MBEDTLS-->>SMTP: TLS ClientHello
        SMTP-->>MBEDTLS: TLS ServerHello + Certificate
        MBEDTLS-->>APP: handshake OK
        APP->>SMTP: EHLO [hostname]
        SMTP-->>APP: 250 capabilities
    else method == "TLS" (STARTTLS, e.g. port 587)
        APP->>SMTP: EHLO [hostname]
        SMTP-->>APP: 250 capabilities
        APP->>SMTP: STARTTLS
        SMTP-->>APP: 220 Ready
        APP->>MBEDTLS: performTlsHandshake()
        MBEDTLS-->>SMTP: TLS ClientHello
        SMTP-->>MBEDTLS: TLS ServerHello + Certificate
        MBEDTLS-->>APP: handshake OK
        APP->>SMTP: EHLO [hostname]
        SMTP-->>APP: 250 capabilities
    end

    APP->>SMTP: AUTH LOGIN
    SMTP-->>APP: 334 (username prompt)
    APP->>SMTP: base64(username)
    SMTP-->>APP: 334 (password prompt)
    APP->>SMTP: base64(password)
    SMTP-->>APP: 235 Authentication successful

    APP->>SMTP: MAIL FROM:<email>
    SMTP-->>APP: 250 OK
    APP->>SMTP: RCPT TO:<email>
    SMTP-->>APP: 250 OK
    APP->>SMTP: DATA
    SMTP-->>APP: 354 Start input
    APP->>SMTP: Subject: [title]\r\n\r\n[message]\r\n.
    SMTP-->>APP: 250 OK
    APP->>SMTP: QUIT
    SMTP-->>APP: 221 Bye
```

> **Contraintes de tampon :** 512 B fixes (`BUF_SIZE`) pour toutes les E/S SMTP, 128 B pour l'encodage base64. Aucun VLA. Les échecs de `calloc()` sont vérifiés et journalisés. Délai de connexion : 5000 ms.

---

## Séquence du fournisseur HTTP (base partagée)

Tous les fournisseurs sauf Email partagent ce chemin via `HttpNotificationProvider`.

```mermaid
sequenceDiagram
    participant PROV as ConcreteProvider
    participant BASE as HttpNotificationProvider
    participant HTTPC as esp_http_client
    participant SRV as Service distant

    PROV->>BASE: sendHttpPost(url, data, host, ssl, ct, auth)
    BASE->>HTTPC: esp_http_client_init(config)\ncrt_bundle_attach (quand ssl=true)
    BASE->>HTTPC: set_header(Host, Content-Type, User-Agent …)
    BASE->>HTTPC: set_post_field(data)
    BASE->>HTTPC: esp_http_client_perform()
    HTTPC-->>SRV: HTTPS/HTTP POST
    SRV-->>HTTPC: Réponse HTTP
    HTTPC-->>BASE: code de statut
    alt status == 200
        BASE-->>PROV: _lastError = no_error, return true
    else status != 200
        BASE->>PROV: mapStatusCode(code) → énumération d'erreur
        BASE-->>PROV: _lastError défini, return false
    end
    BASE->>HTTPC: esp_http_client_cleanup()
```

> `TelegramProvider` remplace `mapStatusCode()` : HTTP 401 → `invalid_token1`, 400 → `invalid_token2`, 404 → `invalid_url`. Tous les autres fournisseurs utilisent le mappage par défaut (non-200 → `invalid_data`).

---

## Points d'intégration

```mermaid
graph LR
    subgraph Network_Boot ["Network Boot\nesp3d_network_services.cpp:143"]
        NET["esp3dNetworkServices.begin()"]
    end
    subgraph Commands ["ESP-Commands"]
        ESP600["ESP600\nSend notification now\nauth: user"]
        ESP610["ESP610\nGet/Set notification config\nset auth: admin"]
        ESP420["ESP420\nFirmware info report"]
        ESP401["ESP401\nSettings write → restart svc"]
    end
    subgraph GcodeHost ["Gcode Host\nesp3d_gcode_host_service.cpp:2096"]
        GH["Stream error handler"]
    end
    SVC["esp3dNotificationsService"]
    subgraph SideChannels ["Side-channel outputs (always fire)"]
        WS["WebUI WebSocket\npushNotification()\nESP3D_HTTP_FEATURE"]
        SB["Status bar label\nstatus_bar_label\nESP3D_HAS_STATUS_BAR"]
    end
    PROV["Active INotificationProvider\n(if configured)"]

    NET -->|"begin(sendAutoMsg=true)"| SVC
    ESP600 -->|"sendMSG()"| SVC
    ESP610 -->|"begin() / end()"| SVC
    ESP420 -->|"getType() / started()"| SVC
    ESP401 -->|"begin()"| SVC
    GH -->|"sendMSG()"| SVC
    SVC --> WS
    SVC --> SB
    SVC -->|"if provider set"| PROV
```

---

## Modèle d'erreurs

```mermaid
graph TD
    E0["no_error - Opération réussie"]
    E1["empty_message - sendMSG appelé avec une chaîne vide"]
    E2["invalid_message - Échec de la validation du message au niveau du fournisseur"]
    E3["invalid_data - HTTP non-200 (correspondance par défaut)"]
    E4["invalid_url - Échec de construction de l'URL ou HTTP 404"]
    E5["invalid_token1 - HTTP 401 (Telegram) ou identifiant principal incorrect"]
    E6["invalid_token2 - HTTP 400 (Telegram) ou identifiant secondaire incorrect"]
    E7["error - Échec réseau ou TLS"]
```

`ESP3DNotificationsService::getLastError()` délègue à `_provider->getLastError()` lorsqu'un fournisseur est actif ; il revient à son propre `_lastError` (p. ex. `empty_message`) lorsqu'aucun fournisseur n'existe. `[ESP600]` signale la valeur numérique de l'erreur en cas d'échec d'envoi.

---

## Customization

Les modèles de messages d'auto-notification sont définis par carte dans `customizations/notifications/customizations.h` (surchargeables par carte dans `boards/<board>/customizations/notifications/`) :

```c
// Default (customizations/notifications/customizations.h)
#define ESP3D_NOTIFICATION_TITLE  "Hi from ESP3D"
#define ESP3D_NOTIFICATION_ONLINE "Hi, %ESP_NAME% is now online at %ESP_IP%"

// PiBot board override (boards/pibot_pendant_v1_0/customizations/notifications/)
#define ESP3D_NOTIFICATION_TITLE  "PiBot CNC Pendant"
#define ESP3D_NOTIFICATION_ONLINE "Hi, %ESP_NAME% is now online at %ESP_IP%"
```

Les espaces réservés `%ESP_NAME%` et `%ESP_IP%` (et tous ceux pris en charge par `esp3d_string::expandString()`) sont développés dans le titre comme dans le message avant chaque envoi.

---

## Référence des commandes

| Commande | Sens | Niveau d'authentification | Description |
|---|---|---|---|
| `[ESP600]<message>` | Écriture | user | Envoie immédiatement une notification avec le fournisseur actif |
| `[ESP610]` | Lecture | — | Renvoie `type`, `AUTO` et `TS` actuels (ne renvoie jamais T1/T2) |
| `[ESP610] type=… T1=… T2=… TS=… AUTO=…` | Écriture | admin | Met à jour les paramètres de notification et redémarre le service à chaud (sans redémarrage) |
| `[ESP420]` | Lecture | — | Rapport d'informations firmware — inclut la chaîne du type de notification actif |

---

## Fichiers principaux

| Fichier | Rôle |
|---|---|
| `main/modules/notifications/esp3d_notifications_service.h/.cpp` | Orchestrateur singleton — analyse des paramètres, cycle de vie des fournisseurs, `sendMSG()` |
| `main/modules/notifications/esp3d_notification_provider.h` | Interface abstraite `INotificationProvider` + énumération `ESP3DNotificationError` |
| `main/modules/notifications/esp3d_http_notification_provider.h/.cpp` | Base HTTP/HTTPS POST+GET partagée (`esp_http_client`) pour tous les fournisseurs HTTP |
| `main/modules/notifications/esp3d_email_notification.h/.cpp` | Email : client SMTP mbedTLS brut (SSL implicite + STARTTLS) |
| `main/modules/notifications/esp3d_pushover_notification.h/.cpp` | Pushover HTTPS POST |
| `main/modules/notifications/esp3d_telegram_notification.h/.cpp` | Telegram HTTPS POST + `mapStatusCode()` personnalisé |
| `main/modules/notifications/esp3d_ifttt_notification.h/.cpp` | Webhooks IFTTT en HTTPS POST |
| `main/modules/notifications/esp3d_whatsapp_notification.h/.cpp` | WhatsApp via CallMeBot en HTTPS GET |
| `main/modules/notifications/esp3d_homeassistant_notification.h/.cpp` | Home Assistant en HTTP POST local |
| `main/core/commands/esp600.cpp` | `[ESP600]` — envoyer une notification immédiatement |
| `main/core/commands/esp610.cpp` | `[ESP610]` — lire/définir la configuration, redémarrer le service sans redémarrage |
| `main/modules/network/esp3d_network_services.cpp:143` | Déclenchement de l'auto-notification quand le réseau est prêt |
| `main/modules/gcode_host/esp3d_gcode_host_service.cpp:2096` | Déclenchement de l'auto-notification en cas d'erreur de flux |
| `customizations/notifications/customizations.h` | Modèles de titre et de message « en ligne » |

---

## Documentation associée

- [authentication.md](authentication.md) — niveaux d'authentification requis par ESP600 (user) et ESP610 SET (admin)
- [network.md](network.md) — cycle de vie du réseau qui déclenche l'auto-notification « en ligne » via `esp3dNetworkServices.begin()`
- [gcode_host.md](gcode_host.md) — couche de streaming gcode qui déclenche les notifications d'erreur
- [mdns.md](mdns.md) — l'enregistrement TXT `notification` qui annonce le type de fournisseur actif sur `_device-info._tcp`
- [websocket_server.md](websocket_server.md) — service WebSocket de l'interface web qui reçoit l'appel `pushNotification()` en canal secondaire
- [values.md](values.md) — observable `ESP3DValues` qui reçoit la mise à jour de `status_bar_label` à chaque `sendMSG()`


## Documents de conception (dépôt)

- [notifications_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/notifications_system.md)
