---
title: "Red y servicios web"
---

# Red y servicios web

## Propósito

El módulo de red y servicios web proporciona todas las capacidades de conectividad y acceso remoto del mando CNC. Gestiona la radio WiFi (modos Station y Access Point), orquesta el ciclo de vida de los servicios dependientes a medida que cambia el estado de la red y expone la WebUI integrada, el acceso al sistema de archivos, los flujos de datos en tiempo real y los protocolos de descubrimiento de dispositivos sobre la red local.

**Responsabilidades principales:**
- Gestión del ciclo de vida de WiFi (STA / AP / desactivado)
- Servidor HTTP con servicio de WebUI, subida/descarga de archivos y WebDAV
- Servidor WebSocket para los datos del mando en tiempo real y los comandos remotos
- mDNS y SSDP para el descubrimiento de dispositivos sin configuración
- Autenticación de sesiones
- Notificaciones push a servicios externos
- Sincronización horaria NTP (solo en modo STA)

**Restricción del modelo de producto:** WiFi asume bien el rol remoto (HTTP / WebUI / descubrimiento) **o** el rol de transporte CNC (cliente de socket TCP), nunca ambos a la vez. El Bluetooth CNC y WiFi también son mutuamente excluyentes. Estas restricciones se aplican en tiempo de compilación mediante `cmake/sanity_check.cmake`.

---

## Arquitectura

### Descripción general de las dependencias de servicios

```mermaid
graph TD
    subgraph Core["Plataforma principal"]
        ESP3DX["ESP3DX\n(app_main)"]
        Settings["ESP3DSettings\n(NVS)"]
        Values["ESP3DValues\n(observable)"]
    end

    subgraph NetMod["Red y servicios web"]
        NetMgr["ESP3DNetwork\norquestador"]
        NetTask["networkTask\nFreeRTOS"]
        WiFiClient["ESP3DWifiClient\nWiFi de bajo nivel"]

        subgraph WiFiModes["Modos WiFi"]
            STA["WiFi STA\nwifi_sta_event_handler"]
            AP["WiFi AP\nwifi_ap_event_handler"]
        end

        subgraph Services["Servicios de red"]
            HTTP["ESP3DHttpService\nservidor HTTP"]
            WS["servidor WebSocket\nESP3DWsService"]
            WebUI["ESP3DWebUiService\nWebUI sobre WS"]
            WsData["ESP3DWsDataService\ntransmisión de datos"]
            mDNS["ESP3DmDNS"]
            SSDP["ESP3Dssdp"]
            Auth["ESP3DAuthentication\nService"]
            Notif["ESP3DNotifications\nService"]
            Time["TimeService\nNTP"]
        end
    end

    ESP3DX --> NetMgr
    Settings --> NetMgr
    NetMgr --> NetTask
    NetTask --> WiFiClient
    WiFiClient --> STA
    WiFiClient --> AP
    STA -->|red lista| HTTP
    STA -->|red lista| WS
    STA -->|red lista| mDNS
    STA -->|red lista| SSDP
    STA -->|red lista| Auth
    STA -->|red lista| Notif
    STA -->|Solo STA| Time
    AP -->|red lista| HTTP
    AP -->|red lista| WS
    AP -->|red lista| Auth
    Time -->|status_bar_label| Values
    WS --> WebUI
    WS --> WsData
```

### Secuencia de inicio de servicios

```mermaid
sequenceDiagram
    participant App as app_main / ESP3DX
    participant Net as ESP3DNetwork
    participant WiFi as ESP3DWifiClient
    participant Svc as ESP3DNetworkServices

    App->>Net: begin()
    Net->>Net: leer el modo desde NVS
    Net->>WiFi: inicio (STA o AP)
    WiFi-->>Net: evento CONNECTED
    Net->>Svc: begin()
    Svc->>Svc: inicio del servidor HTTP
    Svc->>Svc: inicio del servidor WebSocket
    Svc->>Svc: inicio de mDNS
    Svc->>Svc: inicio de SSDP
    Svc->>Svc: inicio del servicio de autenticación
    Svc->>Svc: Inicio de las notificaciones
    Svc->>Svc: TimeService.begin() [solo STA]

    loop monitorización de networkTask
        WiFi-->>Net: evento DISCONNECTED
        Net->>Svc: end() - detiene todos los servicios
        Net->>WiFi: reconectar
        WiFi-->>Net: evento CONNECTED
        Net->>Svc: begin() - reinicia los servicios
    end
```

### Enrutamiento de los controladores del servicio HTTP

```mermaid
graph LR
    Client["Cliente HTTP\n(navegador / herramienta)"]
    HTTP["ESP3DHttpService\nesp-idf httpd"]
    Auth["ESP3DAuthentication\nServicio"]

    Client -->|solicitud| HTTP
    HTTP -->|comprobar sesión| Auth
    HTTP -->|GET recursos de WebUI| Cache["ESP3DWebUiPsramCache\ncaché respaldada por PSRAM"]
    HTTP -->|GET/POST /files| Flash["Gestor del FS de flash\nesp3d_files.cpp"]
    HTTP -->|GET/POST /sdfiles| SD["Gestor del FS SD\nesp3d_sdfiles.cpp"]
    HTTP -->|PROPFIND / PUT / DELETE| WebDAV["Gestor WebDAV\nesp3d_webdav_propfind.cpp"]
```

### Proveedores de notificaciones

```mermaid
graph LR
    NS["ESP3DNotificationsService"]
    NS --> Email["EmailNotificationProvider"]
    NS --> HA["HomeAssistantProvider"]
    NS --> IFTTT["IFTTTProvider"]
    NS --> Pushover["PushoverProvider"]
    NS --> Telegram["TelegramProvider"]
    NS --> WhatsApp["WhatsAppProvider"]
```

---

## Banderas de funciones en tiempo de compilación

Las funciones se seleccionan mediante las declaraciones OPTION() de `CMakeLists.txt`, se convierten en defines en `cmake/features.cmake` y se validan en `cmake/sanity_check.cmake`.

| Función | Opción de CMake | Predeterminado | Notas |
|---|---|---|---|
| Servidor HTTP + WebUI | `WEBUI_SERVER` | ON | Deshabilitado cuando `SOCKET_CLIENT_SERVICE` está en ON |
| Servidor WebSocket | `WS_SERVER_SERVICE` | ON | Deshabilitado cuando `SOCKET_CLIENT_SERVICE` está en ON |
| mDNS | `MDNS_SERVICE` | ON | Requiere WiFi |
| SSDP | `SSDP_SERVICE` | ON | Deshabilitado cuando `SOCKET_CLIENT_SERVICE` está en ON |
| Cliente de socket WiFi CNC | `SOCKET_CLIENT_SERVICE` | OFF | Mutuamente excluyente con WebUI / SSDP / WS |
| Notificaciones | `NOTIFICATION_SERVICE` | — | — |
| Hora NTP | `ESP3D_TIMESTAMP_FEATURE` | — | Solo modo STA en tiempo de ejecución |

---

## Componentes principales

| Clase / Archivo | Ruta | Rol |
|---|---|---|
| `ESP3DNetwork` | `main/modules/network/esp3d_network.h` | Orquestador de más alto nivel: gestiona el ciclo de vida de los servicios |
| `ESP3DXNetwork` / `networkTask` | `main/modules/network/esp3d_x_network.h/.cpp` | Envoltura de tarea FreeRTOS para el bucle de red |
| `ESP3DNetworkServices` | `main/modules/network/esp3d_network_services.h` | Inicia/detiene de forma atómica todos los servicios dependientes |
| `ESP3DWifiClient` / `ESP3DIpInfos` | `main/modules/wifi/esp3d_wifi_client.h` | Controlador WiFi de bajo nivel; expone la información de IP |
| `ESP3DHttpService` | `main/modules/http/esp3d_http_service.h` | Servidor HTTP de esp-idf; servicio de archivos y de WebUI |
| `PostUploadContext` | `main/modules/http/esp3d_http_service.h` | Estado de subida para los controladores POST multipart |
| `ESP3DWebUiPsramCache` | `main/modules/http/esp3d_webui_psram_cache.h` | Caché de recursos respaldada por PSRAM para los archivos de WebUI |
| `ESP3DWebSocketConfig` / `ESP3DWebSocketInfos` | `main/modules/websocket_server/esp3d_ws_service.h` | Base del servidor WebSocket (configuración + estado por cliente) |
| `ESP3DWebUiService` | `main/modules/websocket_server/esp3d_webui_service.h` | Canal WebUI sobre WebSocket |
| `ESP3DWsDataService` / `ESP3DWsTransferInfo` | `main/modules/websocket_server/esp3d_ws_data_service.h` | Transmisión de datos del mando CNC en tiempo real |
| `ESP3DmDNS` | `main/modules/mdns/esp3d_mdns.h` | Anuncio de dispositivos mDNS |
| `ESP3Dssdp` | `main/modules/ssdp/esp3d_ssdp.h` | Descubrimiento de dispositivos SSDP / UPnP (envuelve `SSDP_IDF`) |
| `ESP3DAuthenticationService` | `main/modules/authentication/esp3d_authentication.h` | Autenticación basada en sesión para HTTP y WS |
| `ESP3DAuthenticationRecord` | `main/modules/authentication/esp3d_authentication_records.h` | Registro de credenciales por sesión |
| `ESP3DNotificationsService` | `main/modules/notifications/esp3d_notifications_service.h` | Envío de notificaciones push a proveedores externos |
| `TimeService` | `main/modules/time/esp3d_time_service.h` | Sincronización NTP (solo STA) y `settimeofday` manual |

### Cambios de a14 en esta área

- **Radio frente al enlace CNC:** las capas de WiFi, red y servicios de red escriben `connection_status` / `server_status` solo cuando la radio es el enlace CNC (`ESP3DNetwork::radioIsCncLink()`); [ESP109] permite que el AP de configuración de respaldo vuelva a unirse a la red STA. Consulte [network.md](network.md), [wifi.md](wifi.md).
- **HTTP:** caché PSRAM de WebUI protegida con mutex mediante `invalidate()`, endurecimiento del protocolo WebDAV (411, COPY / MOVE a la misma ruta rechazados, sin `Content-Length` con respuestas fragmentadas (chunked)). Consulte [http_service.md](http_service.md).
- **WebSocket / autenticación:** nivel comprobado en cada línea y en cada frame binario, `/ws` vinculado a una sesión HTTP válida, datos de difusión solo hacia los sockets autorizados, tiempos de espera HTTP / STREAM `[ESP510]`, `[ESP500]LOGOUT`. Consulte [websocket_server.md](websocket_server.md), [authentication.md](authentication.md), [esp3d_x_stream_authentication.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_x_stream_authentication.md).
- El cliente de dispositivo USB CDC nativo (`main/modules/usb_cdc_device/`) no es un servicio de red: se documenta junto con los transportes en [Communication_Transports.md](Communication_Transports.md).

---

## Referencias de documentación

- `docs/architecture/connection_management.md` — ciclo de vida de la conexión, códigos de estado (`U`, `T`, `C`, `?`, `A`)
- `docs/features/feature_resource_matrix.md` — tabla de exclusividad de transportes WiFi/CNC, presupuestos de recursos (§2–§4)
- `docs/features/mdns.md` — servicios registrados en mDNS y referencia del registro TXT `_device-info._tcp`
- `esp3d.io/esp3d-starlight/docs/specs/websockets_protocol_V1.md` — endpoints de WebSocket, protocolo binario V1, guía del servidor
- `docs/guides/esp32_memory_constraints.md` — fragmentación del heap con CNC serie + remoto WiFi (sección del manual de fragmentación)
- `docs/features/features.md` — matriz de hardware / conectividad / servicios × SKU; §9 pendientes (HTTPS, WSS)

## Módulos relacionados

- [http_service](http_service.md)
- [network](network.md), [wifi](wifi.md), [websocket_server](websocket_server.md), [authentication](authentication.md)
- [notifications](notifications.md)
- [ssdp_service](ssdp_service.md)
- [time_service](time_service.md)
- [embedded_webui](embedded_webui.md)


## Documentos de diseño (repositorio)

- [websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md)
- [authentication_lifecycle.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md)
- [esp3d_x_stream_authentication.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_x_stream_authentication.md)
- [notifications_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/notifications_system.md)
