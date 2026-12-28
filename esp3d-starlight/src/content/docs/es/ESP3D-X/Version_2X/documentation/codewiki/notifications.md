---
title: "Módulo de notificaciones"
---

# Módulo de notificaciones

El módulo de notificaciones ofrece un **sistema de notificaciones push enchufable y de un solo canal** para el firmware del mando ESP3D-X. Cuando se produce un suceso relevante —arranque del dispositivo, un comando manual o un error en el flujo de gcode—, el módulo envía un título y un mensaje breves a un servicio configurado externamente: Pushover, correo electrónico (SMTP/TLS), Telegram, IFTTT, WhatsApp o Home Assistant.

Solo hay un proveedor activo a la vez. El proveedor activo se selecciona en el arranque a partir de los ajustes de NVS, se instancia mediante el singleton `ESP3DNotificationsService` y permanece activo hasta que se llama a `end()` o se reconfiguran los ajustes mediante `[ESP610]`.

Compuerta de función: `ESP3D_NOTIFICATIONS_FEATURE`.

---

## Descripción general de la arquitectura

```mermaid
graph TD
    SVC["ESP3DNotificationsService\n(singleton)\nesp3dNotificationsService"]
    IFACE["INotificationProvider\n(interfaz abstracta)"]
    HTTP_BASE["HttpNotificationProvider\n(base HTTP/HTTPS compartida)"]
    PUSHOVER["PushoverProvider\nHTTPS POST"]
    TELEGRAM["TelegramProvider\nHTTPS POST"]
    IFTTT["IFTTTProvider\nHTTPS POST"]
    WHATSAPP["WhatsAppProvider\nHTTPS GET vía CallMeBot"]
    HA["HomeAssistantProvider\nHTTP POST (LAN local)"]
    EMAIL["EmailNotificationProvider\nSMTP vía mbedTLS\n(sin base HTTP)"]
    HTTP_CLIENT["esp_http_client\n(ESP-IDF)"]
    MBED["mbedTLS\n(ESP-IDF)"]
    SETTINGS["ESP3DSettings\n(NVS)"]

    SVC -->|"posee unique_ptr"| IFACE
    IFACE --> HTTP_BASE
    IFACE --> EMAIL
    HTTP_BASE --> PUSHOVER
    HTTP_BASE --> TELEGRAM
    HTTP_BASE --> IFTTT
    HTTP_BASE --> WHATSAPP
    HTTP_BASE --> HA
    HTTP_BASE -->|"sendHttpPost/Get"| HTTP_CLIENT
    EMAIL -->|"Establecimiento TLS\nComandos SMTP"| MBED
    SVC -->|"lee tipo + tokens"| SETTINGS
```

---

## Jerarquía de componentes

```mermaid
classDiagram
    class INotificationProvider {
        <<interfaz abstracta>>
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
    ESP3DNotificationsService --> INotificationProvider : posee (unique_ptr)
```

---

## Tipos de proveedor

| Valor de enum | `ESP3DNotificationType` | Transporte | token1 | token2 | token_setting (`TS`) |
|---|---|---|---|---|---|
| 0 | `none` | — | — | — | — |
| 1 | `pushover` | HTTPS POST `api.pushover.net` | clave de usuario | token de la app | *(sin usar)* |
| 2 | `email` | SMTP SSL (465) / STARTTLS (587) | usuario SMTP | contraseña SMTP | `email#server:port[:method]` |
| ~~3~~ | ~~`line`~~ | *(eliminado — se conserva el hueco)* | — | — | — |
| 4 | `telegram` | HTTPS POST `api.telegram.org` | token del bot | id del chat | *(sin usar)* |
| 5 | `ifttt` | HTTPS POST `maker.ifttt.com` | nombre del evento | clave del webhook | *(sin usar)* |
| 6 | `whatsapp` | HTTPS GET `api.callmebot.com` | número de teléfono | clave de API | *(sin usar)* |
| 7 | `homeassistant` | HTTP POST (sin cifrar, LAN local) | token de larga duración de HA | *(sin usar)* | `server:port` |

> ⚠️ El valor de enum `3` se eliminó (proveedor LINE). El hueco es intencionado: los valores NVS persistidos de firmwares antiguos pueden seguir conteniendo `3`. No vuelva a reutilizar este valor.

---

## Ajustes de NVS

| Índice del ajuste | Tamaño | Contenido |
|---|---|---|
| `esp3d_notification_type` | byte | conversión de `ESP3DNotificationType` |
| `esp3d_notification_token_1` | 64 B (`SIZE_OF_SETTING_NOFIFICATION_T1`) | Credencial primaria (usuario, clave de usuario, token del bot, teléfono …) |
| `esp3d_notification_token_2` | 64 B (`SIZE_OF_SETTING_NOFIFICATION_T2`) | Credencial secundaria (contraseña, token de la app, id del chat, clave de API …) |
| `esp3d_notification_token_setting` | 128 B (`SIZE_OF_SETTING_NOFIFICATION_TS`) | Configuración extra específica del proveedor (ver la tabla anterior) |
| `esp3d_auto_notification` | byte (bool) | Enviar el mensaje "online" automáticamente al arrancar la red |

`T1` y `T2` son **claves protegidas**: se ofuscan en las exportaciones de configuración `.ok` y nunca se devuelven en las consultas GET de `[ESP610]`.

### Análisis del ajuste de token

```mermaid
flowchart LR
    subgraph Email ["Email TS: email#servidor:puerto[:method]"]
        E1["correo electrónico"] --> EH["#"] --> E2["servidor"] --> EC[":"] --> E3["puerto"] --> EC2["[:method]"]
    end
    subgraph HA ["HomeAssistant TS: servidor:puerto"]
        H1["servidor"] --> HC[":"] --> H2["puerto"]
    end
    subgraph Others ["Todos los demás proveedores"]
        O1["Campo TS ignorado"]
    end
```

---

## Flujo de datos — sendMSG()

```mermaid
flowchart TD
    CALLER["Origen\n(cmd ESP600 / host gcode / auto-notificación)"]
    EXPAND["esp3d_string::expandString()\nexpande %ESP_NAME% %ESP_IP% …"]
    EMPTY{"¿mensaje\nvacío?"}
    ERR_EMPTY["_lastError = empty_message\nreturn false"]
    WEBUI["esp3dWsWebUiService\n.pushNotification()\nprotección: ESP3D_HTTP_FEATURE"]
    STATUSBAR["esp3dXValues\n.set_value(status_bar_label)\nprotección: ESP3D_HAS_STATUS_BAR"]
    HASPROVIDER{"¿proveedor\nconfigurado\ny iniciado?"}
    PROVIDER["_provider->send(title, message)"]
    DONE_TRUE["return true"]
    DONE_RESULT["return send() result"]

    CALLER --> EXPAND
    EXPAND --> EMPTY
    EMPTY -->|sí| ERR_EMPTY
    EMPTY -->|no| WEBUI
    WEBUI --> STATUSBAR
    STATUSBAR --> HASPROVIDER
    HASPROVIDER -->|no| DONE_TRUE
    HASPROVIDER -->|sí| PROVIDER
    PROVIDER --> DONE_RESULT
```

> **Invariant clave:** El eco local en la interfaz (push de WebUI + barra de estado) se produce siempre, independientemente del estado del proveedor o del resultado del envío. Incluso `type=none` produce un eco local.

---

## Ciclo de vida del servicio — begin()

```mermaid
flowchart TD
    START["begin(sendAutoNotificationMsg)"]
    RESET["end()\nreset _provider\n_started = false"]
    READ_TYPE["Read esp3d_notification_type\nfrom NVS"]
    IS_NONE{"¿type == none?"}
    STARTED_TRUE["_started = true\nreturn true"]
    READ_TOKENS["Read T1, T2, TS\nfrom NVS (fixed-size buffers)"]
    SELECT{"Switch on\nprovider type"}
    PARSE_EMAIL["parseEmailSettings(TS)\nemail#server:port[:method]"]
    PARSE_HA["parseServerPort(TS)\nserver:port"]
    MAKE_EMAIL["make_unique EmailNotificationProvider\n(T1, T2, email, server, port, method)"]
    MAKE_PUSHOVER["make_unique PushoverProvider(T1, T2)"]
    MAKE_TELEGRAM["make_unique TelegramProvider(T1, T2)"]
    MAKE_IFTTT["make_unique IFTTTProvider(T1, T2)"]
    MAKE_WHATSAPP["make_unique WhatsAppProvider(T1, T2)"]
    MAKE_HA["make_unique HomeAssistantProvider\n(T1, server, port)"]
    PARSE_FAIL["end()\nreturn false"]
    READ_AUTO["Leer esp3d_auto_notification\n_autonotification = value"]
    SET_STARTED["_started = true"]
    SEND_AUTO{"sendAutoNotificationMsg\n&& _autonotification?"}
    AUTO_MSG["sendAutoNotification\n(ESP3D_NOTIFICATION_ONLINE)"]
    RETURN_TRUE["return true"]

    START --> RESET --> READ_TYPE --> IS_NONE
    IS_NONE -->|sí| STARTED_TRUE
    IS_NONE -->|no| READ_TOKENS --> SELECT
    SELECT -->|pushover| MAKE_PUSHOVER
    SELECT -->|telegram| MAKE_TELEGRAM
    SELECT -->|ifttt| MAKE_IFTTT
    SELECT -->|whatsapp| MAKE_WHATSAPP
    SELECT -->|correo electrónico| PARSE_EMAIL
    SELECT -->|homeassistant| PARSE_HA
    SELECT -->|otro| PARSE_FAIL
    PARSE_EMAIL -->|ok| MAKE_EMAIL
    PARSE_EMAIL -->|fallo| PARSE_FAIL
    PARSE_HA -->|ok| MAKE_HA
    PARSE_HA -->|fallo| PARSE_FAIL
    MAKE_EMAIL & MAKE_PUSHOVER & MAKE_TELEGRAM & MAKE_IFTTT & MAKE_WHATSAPP & MAKE_HA --> READ_AUTO
    READ_AUTO --> SET_STARTED --> SEND_AUTO
    SEND_AUTO -->|sí| AUTO_MSG --> RETURN_TRUE
    SEND_AUTO -->|no| RETURN_TRUE
```

---

## Secuencia SMTP de correo (mbedTLS)

A diferencia de los proveedores basados en HTTP, `EmailNotificationProvider` implementa una conversación SMTP completa directamente sobre mbedTLS, sin pasar por `esp_http_client`.

**Correcciones de TLS (a14):**

- **El paquete de certificados se usa realmente.** Ahora `mbedtls_ssl_config_defaults()` se llama **antes** que `esp_crt_bundle_attach()` (orden canónico de ESP-IDF). `esp_crt_bundle_attach()` instala su callback de verificación de CA en la configuración, y la posterior llamada a `mbedtls_ssl_config_defaults()` restablecía la configuración y borraba el paquete de certificados sin avisar. Se eliminó la cadena `cacert` vacía que no se usaba.
- **Un fallo de verificación es fatal.** Con `VERIFY_REQUIRED`, un resultado de verificación distinto de cero significa que no se pudo autenticar el servidor: la sesión se aborta (`MBEDTLS_ERR_X509_CERT_VERIFY_FAILED`, registro de error con la información de verificación) en lugar de continuar con una advertencia, lo que expondría de forma silenciosa las credenciales SMTP a un hombre en el medio.

```mermaid
sequenceDiagram
    participant APP as EmailNotificationProvider
    participant MBEDTLS as mbedTLS (net + ssl)
    participant SMTP as Servidor SMTP

    APP->>MBEDTLS: mbedtls_net_connect(server, port)

    alt method == "SSL" (TLS implícito, p. ej. puerto 465)
        APP->>MBEDTLS: performTlsHandshake()
        MBEDTLS-->>SMTP: TLS ClientHello
        SMTP-->>MBEDTLS: TLS ServerHello + Certificado
        MBEDTLS-->>APP: handshake correcto
        APP->>SMTP: EHLO [hostname]
        SMTP-->>APP: 250 capacidades
    else method == "TLS" (STARTTLS, p. ej. puerto 587)
        APP->>SMTP: EHLO [hostname]
        SMTP-->>APP: 250 capacidades
        APP->>SMTP: STARTTLS
        SMTP-->>APP: 220 Listo
        APP->>MBEDTLS: performTlsHandshake()
        MBEDTLS-->>SMTP: TLS ClientHello
        SMTP-->>MBEDTLS: TLS ServerHello + Certificado
        MBEDTLS-->>APP: handshake correcto
        APP->>SMTP: EHLO [hostname]
        SMTP-->>APP: 250 capacidades
    end

    APP->>SMTP: AUTH LOGIN
    SMTP-->>APP: 334 (solicitud de nombre de usuario)
    APP->>SMTP: base64(username)
    SMTP-->>APP: 334 (solicitud de contraseña)
    APP->>SMTP: base64(password)
    SMTP-->>APP: 235 Autenticación correcta

    APP->>SMTP: MAIL FROM:<email>
    SMTP-->>APP: 250 OK
    APP->>SMTP: RCPT TO:<email>
    SMTP-->>APP: 250 OK
    APP->>SMTP: DATA
    SMTP-->>APP: 354 Inicie la entrada
    APP->>SMTP: Subject: [title]\r\n\r\n[message]\r\n.
    SMTP-->>APP: 250 OK
    APP->>SMTP: QUIT
    SMTP-->>APP: 221 Adiós
```

> **Restricciones del búfer:** 512 B fijos (`BUF_SIZE`) para todas las E/S de SMTP, 128 B para la codificación base64. Sin VLAs. Los fallos de `calloc()` se comprueban y se registran. Tiempo de espera de conexión: 5000 ms.

---

## Secuencia del proveedor HTTP (base compartida)

Todos los proveedores excepto Email comparten esta ruta a través de `HttpNotificationProvider`.

```mermaid
sequenceDiagram
    participant PROV as ConcreteProvider
    participant BASE as HttpNotificationProvider
    participant HTTPC as esp_http_client
    participant SRV as Servicio remoto

    PROV->>BASE: sendHttpPost(url, data, host, ssl, ct, auth)
    BASE->>HTTPC: esp_http_client_init(config)\ncrt_bundle_attach (cuando ssl=true)
    BASE->>HTTPC: set_header(Host, Content-Type, User-Agent …)
    BASE->>HTTPC: set_post_field(data)
    BASE->>HTTPC: esp_http_client_perform()
    HTTPC-->>SRV: HTTPS/HTTP POST
    SRV-->>HTTPC: respuesta HTTP
    HTTPC-->>BASE: código de estado
    alt status == 200
        BASE-->>PROV: _lastError = no_error, return true
    else status != 200
        BASE->>PROV: mapStatusCode(code) → enum de error
        BASE-->>PROV: _lastError establecido, devolver false
    end
    BASE->>HTTPC: esp_http_client_cleanup()
```

> `TelegramProvider` anula `mapStatusCode()`: HTTP 401 → `invalid_token1`, 400 → `invalid_token2`, 404 → `invalid_url`. Todos los demás proveedores usan el mapeo predeterminado (distinto de 200 → `invalid_data`).

---

## Puntos de integración

```mermaid
graph LR
    subgraph Network_Boot ["Arranque de red\nesp3d_network_services.cpp:143"]
        NET["esp3dNetworkServices.begin()"]
    end
    subgraph Commands ["ESP-Commands"]
        ESP600["ESP600\nEnviar notificación ahora\nauth: user"]
        ESP610["ESP610\nObtener/establecer configuración de notificaciones\nset auth: admin"]
        ESP420["ESP420\nInforme de información del firmware"]
        ESP401["ESP401\nEscritura de ajustes → reinicio del servicio"]
    end
    subgraph GcodeHost ["Servidor Gcode\nesp3d_gcode_host_service.cpp:2096"]
        GH["Manejador de errores de flujo"]
    end
    SVC["esp3dNotificationsService"]
    subgraph SideChannels ["Salidas de canal secundario (siempre se activan)"]
        WS["WebUI WebSocket\npushNotification()\nESP3D_HTTP_FEATURE"]
        SB["Etiqueta de la barra de estado\nstatus_bar_label\nESP3D_HAS_STATUS_BAR"]
    end
    PROV["INotificationProvider activo\n(si está configurado)"]

    NET -->|"begin(sendAutoMsg=true)"| SVC
    ESP600 -->|"sendMSG()"| SVC
    ESP610 -->|"begin() / end()"| SVC
    ESP420 -->|"getType() / started()"| SVC
    ESP401 -->|"begin()"| SVC
    GH -->|"sendMSG()"| SVC
    SVC --> WS
    SVC --> SB
    SVC -->|"si se ha configurado un proveedor"| PROV
```

---

## Modelo de errores

```mermaid
graph TD
    E0["no_error - Operación realizada con éxito"]
    E1["empty_message - se ha llamado a sendMSG con una cadena vacía"]
    E2["invalid_message - ha fallado la validación del mensaje a nivel de proveedor"]
    E3["invalid_data - HTTP distinto de 200 (asignación predeterminada)"]
    E4["invalid_url - no se ha podido construir la URL o HTTP 404"]
    E5["invalid_token1 - HTTP 401 (Telegram) o credencial principal incorrecta"]
    E6["invalid_token2 - HTTP 400 (Telegram) o credencial secundaria incorrecta"]
    E7["error - Error de red o de TLS"]
```

`ESP3DNotificationsService::getLastError()` delega en `_provider->getLastError()` cuando hay un proveedor activo; recurre a su propio `_lastError` (p. ej. `empty_message`) cuando no existe ningún proveedor. `[ESP600]` informa del valor de error numérico cuando el envío falla.

---

## Personalización

Las plantillas de mensajes de autonotificación se definen por placa en `customizations/notifications/customizations.h` (anulables por placa en `boards/<board>/customizations/notifications/`):

```c
// Default (customizations/notifications/customizations.h)
#define ESP3D_NOTIFICATION_TITLE  "Hi from ESP3D"
#define ESP3D_NOTIFICATION_ONLINE "Hi, %ESP_NAME% is now online at %ESP_IP%"

// PiBot board override (boards/pibot_pendant_v1_0/customizations/notifications/)
#define ESP3D_NOTIFICATION_TITLE  "PiBot CNC Pendant"
#define ESP3D_NOTIFICATION_ONLINE "Hi, %ESP_NAME% is now online at %ESP_IP%"
```

Los marcadores de posición `%ESP_NAME%` y `%ESP_IP%` (y cualquier otro admitido por `esp3d_string::expandString()`) se expanden tanto en el título como en el mensaje antes de cada envío.

---

## Referencia de comandos

| Comando | Dirección | Nivel de autenticación | Descripción |
|---|---|---|---|
| `[ESP600]<message>` | Escritura | usuario | Enviar una notificación de inmediato con el proveedor activo |
| `[ESP610]` | Lectura | — | Devuelve el valor actual de `type`, `AUTO`, `TS` (nunca devuelve T1/T2) |
| `[ESP610] type=… T1=… T2=… TS=… AUTO=…` | Escritura | admin | Actualiza los ajustes de notificaciones y reinicia el servicio en caliente (sin reinicio) |
| `[ESP420]` | Lectura | — | Informe de información del firmware — incluye la cadena del tipo de notificación activo |

---

## Archivos clave

| Archivo | Función |
|---|---|
| `main/modules/notifications/esp3d_notifications_service.h/.cpp` | Orquestador singleton — análisis de los ajustes, ciclo de vida del proveedor, `sendMSG()` |
| `main/modules/notifications/esp3d_notification_provider.h` | Interfaz abstracta `INotificationProvider` + enum `ESP3DNotificationError` |
| `main/modules/notifications/esp3d_http_notification_provider.h/.cpp` | Base compartida POST+GET HTTP/HTTPS (`esp_http_client`) para todos los proveedores HTTP |
| `main/modules/notifications/esp3d_email_notification.h/.cpp` | Correo electrónico: cliente SMTP directo de mbedTLS (SSL implícito + STARTTLS) |
| `main/modules/notifications/esp3d_pushover_notification.h/.cpp` | POST HTTPS de Pushover |
| `main/modules/notifications/esp3d_telegram_notification.h/.cpp` | POST HTTPS de Telegram + `mapStatusCode()` personalizado |
| `main/modules/notifications/esp3d_ifttt_notification.h/.cpp` | Webhooks de IFTTT POST HTTPS |
| `main/modules/notifications/esp3d_whatsapp_notification.h/.cpp` | WhatsApp mediante CallMeBot GET HTTPS |
| `main/modules/notifications/esp3d_homeassistant_notification.h/.cpp` | POST HTTP local de Home Assistant |
| `main/core/commands/esp600.cpp` | `[ESP600]` — enviar la notificación ahora |
| `main/core/commands/esp610.cpp` | `[ESP610]` — obtener/establecer la configuración, reiniciar el servicio sin reinicio |
| `main/modules/network/esp3d_network_services.cpp:143` | Disparo de la notificación automática cuando la red está lista |
| `main/modules/gcode_host/esp3d_gcode_host_service.cpp:2096` | Disparo de la notificación automática ante un error de transmisión |
| `customizations/notifications/customizations.h` | Plantillas del título y del mensaje en línea |

---

## Documentación relacionada

- [authentication.md](authentication.md) — niveles de autenticación requeridos por ESP600 (usuario) y ESP610 SET (admin)
- [network.md](network.md) — ciclo de vida de la red que dispara la notificación automática "en línea" mediante `esp3dNetworkServices.begin()`
- [gcode_host.md](gcode_host.md) — capa de transmisión gcode que dispara las notificaciones de error
- [mdns.md](mdns.md) — registro TXT `notification` que anuncia el tipo de proveedor activo en `_device-info._tcp`
- [websocket_server.md](websocket_server.md) — servicio WebSocket de WebUI que recibe la llamada `pushNotification()` por canal paralelo
- [values.md](values.md) — observable `ESP3DValues` que recibe la actualización de `status_bar_label` en cada `sendMSG()`


## Documentos de diseño (repositorio)

- [notifications_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/notifications_system.md)
