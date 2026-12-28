---
title: "Módulo de red y servicios web"
---

# Módulo de red y servicios web

## Introducción

El módulo **Network & Web Services** es la capa de conectividad central del firmware del Pibot CNC Pendant. Es responsable de todo el ciclo de vida de la radio: desde la puesta en marcha del hardware hasta los servicios de nivel de aplicación que permiten al mando CNC comunicarse con un controlador CNC, servir una WebUI y anunciarse en la red local.

El módulo se ejecuta dentro de una única tarea dedicada de FreeRTOS en el **núcleo 0**, protegida por un mutex binario. Todos los subservicios (servidor HTTP, servidores WebSocket, mDNS, SSDP, autenticación, NTP, notificaciones y transportes CNC) se inician **solo después de que la interfaz de radio seleccionada esté totalmente operativa**, lo que garantiza una inicialización estable dadas las estrictas restricciones de memoria del ESP32.

### Responsabilidades clave

| Responsabilidad | Propietario |
|---|---|
| Máquina de estados del modo de radio (WiFi / Bluetooth / desactivado) | `ESP3DNetwork` |
| Ciclo de vida de la tarea FreeRTOS y mutex | `ESP3DXNetwork` / `networkTask` |
| Conexión WiFi STA, reconexión, IP estática | `ESP3DWifiClient` |
| Modo de aprovisionamiento WiFi AP | `ESP3DWifiClient` |
| Bluetooth Classic SPP (perfil serie) | `ESP3DBTSerialClient` |
| Bluetooth BLE (cliente GATT) | `ESP3DBTBleClient` |
| Servidor HTTP / HTTPS y manejadores REST | `ESP3DHttpService` |
| Servidor WebSocket — canal WebUI | `ESP3DWebUiService` |
| Servidor WebSocket — canal de datos binarios | `ESP3DWsDataService` |
| Anuncios y escaneo mDNS / Bonjour | `ESP3DmDNS` |
| Descubrimiento de dispositivos SSDP / UPnP | `ESP3Dssdp` |
| Autenticación basada en sesiones | `ESP3DAuthenticationService` |
| Sincronización de hora NTP | `TimeService` |
| Notificaciones push (Telegram, correo electrónico, etc.) | `ESP3DNotificationsService` |
| Transporte CNC por socket TCP (estilo Telnet) | `ESP3DSocketClient` |
| Transporte CNC por WebSocket | `ESP3DWebsocketClient` |

---

## Arquitectura del módulo

```mermaid
graph TB
    subgraph "Núcleo 0 · Tarea de red"
        XNet["ESP3DXNetwork\nLanzador de tareas"]
        NT["networkTask\nTarea FreeRTOS"]
        SEM["xNetworkSemaphore\nMutex binario"]
        NET["ESP3DNetwork\nOrquestador de radio"]
        SVC["ESP3DNetworkServices\nGestor de servicios"]
    end

    subgraph "Capa de radio"
        WIFI["ESP3DWifiClient\nSTA + AP"]
        BTS["ESP3DBTSerialClient\nBluetooth SPP"]
        BLE["ESP3DBTBleClient\nBluetooth BLE"]
    end

    subgraph "Application Services (Solo WiFi)"
        HTTP["ESP3DHttpService\nServidor HTTP / HTTPS"]
        WSUI["ESP3DWebUiService\nWebSocket - WebUI"]
        WSDT["ESP3DWsDataService\nWebSocket - Datos"]
        MDNS["ESP3DmDNS\nmDNS / Bonjour"]
        SSDP["ESP3Dssdp\nSSDP / UPnP"]
        AUTH["ESP3DAuthenticationService\nAutenticación de sesión"]
        NTP["TimeService\nNTP"]
        NOTIF["ESP3DNotificationsService\nNotificaciones push"]
    end

    subgraph "CNC Transports (iniciado por Services)"
        SC["ESP3DSocketClient\nTCP Raw Socket"]
        WSC["ESP3DWebsocketClient\nCliente WebSocket"]
    end

    XNet -->|"esp3d_task_create_pinned\nCore 0"| NT
    NT --> SEM
    NT -->|"begin / handle"| NET
    XNet -->|manejar| NET
    NET --> WIFI
    NET --> BTS
    NET --> BLE
    NET -->|al estar listo el WiFi| SVC
    SVC --> HTTP
    SVC --> WSUI
    SVC --> WSDT
    SVC --> MDNS
    SVC --> SSDP
    SVC --> AUTH
    SVC --> NTP
    SVC --> NOTIF
    SVC --> SC
    SVC --> WSC
```

---

## Componentes principales

### `ESP3DXNetwork` — Lanzador de tareas

**Archivos:** `main/modules/network/esp3d_x_network.h` / `esp3d_x_network.cpp`

`ESP3DXNetwork` es el punto de entrada que llama a [`ESP3DX::begin()`](Core_Platform_and_Infrastructure.md) durante la inicialización del firmware. Su única función es crear la tarea FreeRTOS `networkTask` y después delegar todo el trabajo periódico a `ESP3DNetwork::handle()` a través del bucle de la tarea.

```cpp
bool ESP3DXNetwork::begin() {
    // Pins networkTask to NETWORK_TASK_CORE (Core 0)
    BaseType_t res = esp3d_task_create_pinned(networkTask, "tftNetwork",
                                              STACKDEPTH, NULL,
                                              TASKPRIORITY, &xHandle, TASKCORE);
}
```

La instancia global `esp3dXnetwork` se utiliza internamente en el bucle de la tarea. Ningún otro módulo la llama directamente.

---

### `networkTask` — Cuerpo de la tarea FreeRTOS

**Archivo:** `main/modules/network/esp3d_x_network.cpp`

Este es el bucle principal de toda la actividad de red. Se ejecuta en el **núcleo 0** y nunca finaliza.

```mermaid
flowchart TD
    A([Inicio de la tarea]) --> B[Crear xNetworkSemaphore]
    B --> C{WIFI_FEATURE?}
    C -->|Sí| D[esp_netif_init\nesp_event_loop_create_default]
    C -->|No| E[esp3dNetwork.begin]
    D --> E
    E --> F{Bucle infinito}
    F --> G[Esperar 10 ms]
    G --> H[Adquirir mutex]
    H --> I[esp3dXnetwork.handle]
    I --> J[esp3dNetwork.handle\nesp3d_sensor.handle]
    J --> K[Dar mutex]
    K --> F
```

El mutex (`xNetworkSemaphore`) serializa el acceso concurrente. Cualquier otra tarea que llame a las API de red debe adquirir primero este semáforo.

---

### `ESP3DNetwork` — Orquestador de radio

**Archivo:** `main/modules/network/esp3d_network.h`

`ESP3DNetwork` es un **singleton final** (`esp3dNetwork`) que posee la máquina de estados del modo de radio. Selecciona qué back-end de radio está activo y gestiona todas las transiciones de modo.

#### Enumeración del modo de radio

```mermaid
stateDiagram-v2
    [*] --> off : begin() / predeterminado
    off --> wifi_sta : setMode(wifi_sta)
    off --> wifi_ap : setMode(wifi_ap)
    off --> wifi_ap_config : setMode(wifi_ap_config)
    off --> wifi_ap_limited : setMode(wifi_ap_limited)
    off --> bluetooth_serial : setMode(bluetooth_serial)
    off --> bluetooth_ble : setMode(bluetooth_ble)
    off --> none : setMode(none)

    wifi_sta --> off : setMode(off)
    wifi_ap --> off : setMode(off)
    wifi_ap_config --> off : setMode(off)
    wifi_ap_limited --> off : setMode(off)
    bluetooth_serial --> off : setMode(off)
    bluetooth_ble --> off : setMode(off)
    none --> off : setMode(off)

    wifi_sta --> wifi_ap : cambio de modo
    bluetooth_serial --> bluetooth_ble : cambio de modo
```

| `ESP3DRadioMode` | Valor | Descripción |
|---|---|---|
| `off` | 0 | Radio desactivado |
| `wifi_sta` | 1 | WiFi Station — se conecta a un AP existente |
| `wifi_ap` | 2 | WiFi Access Point — aloja su propia red |
| `wifi_ap_config` | 3 | Configuración del AP WiFi / portal cautivo |
| `bluetooth_serial` | 4 | Bluetooth Classic (perfil SPP) |
| `bluetooth_ble` | 5 | Bluetooth Low Energy (GATT) |
| `wifi_ap_limited` | 6 | AP WiFi con funcionalidad limitada |
| `none` | 7 | Radio inicializado pero inactivo |

**Validación en el arranque (a14):** un modo de radio leído de NVS que no sea un valor válido (por ejemplo 255, guardado por `[ESP110]WIFI-STA` antes de que se validara el ajuste) se sustituye por el valor predeterminado en lugar de dejar la radio en un estado indefinido.

**Reconexión STA desde el fallback de configuración (`[ESP109]`, a14):** cuando falla un inicio de `wifi_sta` y se inicia el AP de configuración (`wifi_ap_config`) como fallback, se establece `_in_sta_fallback` (y se envía `"Waiting for STA network"` a todos los clientes cuando el ajuste `esp3d_sta_fallback_retry` está activado). Cada 2 minutos (`STA_FALLBACK_RETRY_INTERVAL_MS`), `handleStaFallbackRetry()`, en la tarea de red, busca el SSID STA configurado (bloqueante, unos 2 s, filtrado por ese SSID para que no se guarde ninguna lista de AP en la RAM), en modo APSTA para que el AP siga funcionando. Cuando el SSID es visible, envía `"STA network found, reconnecting"` y llama a `setMode(wifi_sta)`; si ese intento falla, `setMode()` vuelve al AP de configuración como en el arranque. Se omite el reintento mientras una estación use el AP de configuración (un escaneo cambia de canal), mientras se ejecute otro escaneo (la pantalla WiFi Scan y `[ESP410]` cambian a APSTA por sí solas), cuando el ajuste está desactivado, o cuando el modo de radio guardado no es `wifi_sta`. Cualquier otro cambio de modo limpia `_in_sta_fallback`.

> ⚠️ **Exclusión mutua:** WiFi y Bluetooth no pueden funcionar simultáneamente en este hardware (sin PSRAM). `cmake/sanity_check.cmake` lo impone en tiempo de compilación. Consulte [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md).

#### Métodos principales

| Método | Descripción |
|---|---|
| `begin()` | Lee el modo de los ajustes de NVS e inicia el back-end de radio configurado |
| `handle()` | Se llama cada 10 ms — sondea el transporte activo y desencadena las actualizaciones de los servicios |
| `end()` | Detiene todos los servicios activos y la radio |
| `setMode(mode, restart)` | Cambio de modo sincrónico; detiene el modo actual e inicia el nuevo |
| `setModeAsync(mode)` | Publica un cambio de modo para su ejecución en el siguiente tick de `handle()` (seguro desde callbacks). `_async_radio_mode` es un `std::atomic`, consumido con `exchange(none)`, por lo que una solicitud publicada mientras `handle()` consume la anterior nunca se pierde (a14) |
| `radioIsCncLink()` (estático, a14) | `true` cuando el cliente de salida CNC pasa por la radio (cliente socket / WebSocket, serie BT / BLE). Solo entonces pueden las capas de radio (WiFi, red, servicios de red) escribir `connection_status` / `server_status`; con una salida serie / UART Ext / USB la radio es para acceso remoto o de depuración y esos valores pertenecen al transporte CNC. Las escrituras de la capa de radio pasan por `setCncLinkStatus()` |
| `getLocalIp()` | Devuelve `ESP3DIpInfos` (IP + DNS) de la interfaz STA activa |
| `getBTMac()` | Devuelve la cadena de la dirección MAC de Bluetooth |

---

### `ESP3DNetworkServices` — Gestor de servicios

**Archivo:** `main/modules/network/esp3d_network_services.h`

`ESP3DNetworkServices` inicia todos los servicios a nivel de aplicación cuando la pila WiFi está lista. Utiliza un **arranque diferido** con plazos absolutos para absorber el retardo en la adquisición de la IP WiFi y evitar un sondeo excesivo.

```mermaid
sequenceDiagram
    participant NET as ESP3DNetwork
    participant SVC as ESP3DNetworkServices
    participant AUTH as Autenticación
    participant HTTP as Servicio HTTP
    participant WS as Servicios WebSocket
    participant MDNS as mDNS
    participant SSDP as SSDP
    participant NTP as Servicio de hora
    participant NOTIF as Notificaciones

    NET->>SVC: begin() [tras obtener la IP]
    SVC->>AUTH: begin()
    SVC->>HTTP: begin()
    HTTP->>WS: registrar manejadores de WebSocket
    SVC->>NTP: begin()
    SVC->>NOTIF: begin()
    Note over SVC,MDNS: Diferido ~500 ms (evita la condición de carrera de lwIP)
    SVC-->>MDNS: begin() [después de la fecha límite]
    Note over SVC,SSDP: Diferido ~500 ms
    SVC-->>SSDP: begin() [después de la fecha límite]
    Note over SVC: Cliente Socket / WS iniciado\nsi la función SOCKET_CLIENT / WS_CLIENT está activada
    SVC-->>SVC: SocketClient / WsClient begin()
```

El estado del arranque diferido se rastrea por servicio con banderas booleanas y marcas de tiempo de plazo `int64_t`:

```cpp
// Excerpt from ESP3DNetworkServices private members
bool _mdns_defer_pending;
std::int64_t _mdns_defer_deadline_ms;
bool _ssdp_defer_pending;
std::int64_t _ssdp_defer_deadline_ms;
#if ESP3D_SOCKET_CLIENT_FEATURE
bool _socket_client_defer_pending;
std::int64_t _socket_client_defer_deadline_ms;
#endif
```

> ℹ️ `esp3dNetworkServices` solo se instancia cuando `ESP3D_WIFI_FEATURE` está habilitado.

---

## Submódulo WiFi

**Archivos:** `main/modules/wifi/esp3d_wifi_client.h`, `esp3d_wifi_sta.cpp`, `esp3d_wifi_ap.cpp`

`ESP3DWifiClient` (global `esp3dWifiClient`) gestiona tanto las netifs STA y AP mediante el controlador WiFi de ESP-IDF. Un único grupo de eventos de FreeRTOS (`_s_wifi_event_group`) sincroniza el estado de la conexión con la tarea de red.

### Flujo de conexión WiFi STA

```mermaid
sequenceDiagram
    participant NW as ESP3DNetwork
    participant WC as ESP3DWifiClient
    participant EVT as wifi_sta_event_handler
    participant VAL as ESP3DValues

    NW->>WC: connect()
    WC->>WC: esp_wifi_start()
    EVT-->>VAL: connection_status = "T"
    EVT->>WC: esp_wifi_connect()
    alt Se ha obtenido una IP (IP_EVENT_STA_GOT_IP)
        EVT-->>VAL: connection_status = "C"
        EVT->>WC: Se establece WIFI_CONNECTED_BIT
        WC-->>NW: connect() devuelve true
        NW->>NW: esp3dNetworkServices.begin()
    else Fallo de autenticación (contraseña incorrecta)
        EVT-->>VAL: connection_status = "A"
        EVT->>WC: disableAutoReconnect()
        EVT->>WC: Establecer WIFI_FAIL_BIT
        WC-->>NW: connect() devuelve false
    else Desconectar / reintentar
        EVT-->>VAL: connection_status = "?"
        EVT->>WC: esp_wifi_connect() [bucle de reintentos]
    else Se superó el número máximo de reintentos
        EVT->>WC: Establecer WIFI_FAIL_BIT
        WC-->>NW: connect() devuelve false
    end
```

### Valores del estado de la conexión

Publicado en [`ESP3DValues`](Core_Platform_and_Infrastructure.md) (`ESP3DValuesIndex::connection_status`) y consumido por la capa de interfaz de usuario (consulte [UI Framework & Screens](UI_Framework_and_Screens.md)). Desde a14, las capas de WiFi y de red lo escriben (y `server_status`) solo cuando la radio es el enlace CNC (`ESP3DNetwork::radioIsCncLink()`); de lo contrario, el transporte CNC es el propietario de ambos valores.

| Valor | Significado | Disparador |
|---|---|---|
| `"U"` | Sin conexión — ninguna radio activa | `ESP3DNetwork::startNoRadioMode()` |
| `"T"` | Intentando — conexión STA en curso | Manejador de `WIFI_EVENT_STA_START` |
| `"C"` | Conectado — IP obtenida, servicios en ejecución | Manejador de `IP_EVENT_STA_GOT_IP` |
| `"?"` | Desconocido / perdido — reintentando o con tiempo de espera agotado | `WIFI_EVENT_STA_DISCONNECTED` / `IP_EVENT_STA_LOST_IP` |
| `"A"` | Autenticación fallida — contraseña incorrecta, sin más reintentos | `WIFI_REASON_AUTH_FAIL` / `WIFI_REASON_4WAY_HANDSHAKE_TIMEOUT` |

### Lógica de reconexión automática

```mermaid
flowchart LR
    A[Evento DISCONNECTED] --> B{¿motivo?}
    B -->|AUTH_FAIL o\n4WAY_TIMEOUT| C[disableAutoReconnect\nstatus = A\nEstablecer FAIL_BIT]
    B -->|otro| D{autoReconnect\n¿deshabilitado?}
    D -->|sí| E[Permanecer desconectado\nstatus = ?]
    D -->|no| F{retry_num <\nMAX_RETRY?}
    F -->|sí| G[esp_wifi_connect\nretry_num++]
    F -->|no| H[Establecer FAIL_BIT\nstatus = ?\nretry_num = 0]
```

`disableAutoReconnect()` también se establece mediante `userDisconnect()` (desconexión iniciada por el usuario desde la interfaz web). Se borra en cada evento `WIFI_EVENT_STA_START` para que los cambios de modo explícitos y los reinicios funcionen con normalidad.

### Estructura de `ESP3DIpInfos`

```cpp
struct ESP3DIpInfos {
    esp_netif_ip_info_t ip_info;    // IP / netmask / gateway
    esp_netif_dns_info_t dns_info;  // Primary DNS
};
```

Rellenado por `ESP3DWifiClient::getLocalIp()` y utilizado por el servicio HTTP, mDNS y SSDP.

---

## Submódulos de Bluetooth

> ⚠️ WiFi y Bluetooth son **mutuamente excluyentes** en esta plataforma. El sistema de compilación CMake prohíbe habilitar ambos a la vez.

### Bluetooth Classic SPP — `ESP3DBTSerialClient`

**Archivos:** `main/modules/bt_serial/`  
Consulte [Transportes de comunicación](Communication_Transports.md) para conocer todos los detalles del transporte.

El cliente implementa una máquina de conexión de cuatro estados y comparte los patrones de comando de inicialización / reconexión automática comunes a todos los transportes CNC:

```mermaid
stateDiagram-v2
    [*] --> DISCONNECTED
    DISCONNECTED --> CONNECTING : connect()
    CONNECTING --> STABILIZING : SPP_OPEN_EVT
    STABILIZING --> CONNECTED : retraso de estabilización (500 ms)
    CONNECTED --> DISCONNECTED : SPP_CLOSE_EVT / error
    CONNECTING --> DISCONNECTED : AUTH_FAIL / timeout
```

Detalles clave de la implementación:
- `sendInitCommand()` se envía una sola vez tras la transición `STABILIZING → CONNECTED`
- Búfer de ensamblado de líneas RX con un tiempo de espera de vaciado de 1 500 ms (igual que el UART serie)
- Limitador de 5 000 ms en los reintentos de los comandos de inicialización
- Protección con `pthread_mutex_t` para la cola TX, la cola RX, el búfer RX y el estado de la conexión

### Bluetooth BLE — `ESP3DBTBleClient`

**Archivos:** `main/modules/bt_ble/`  
Consulte [Transportes de comunicación](Communication_Transports.md) para obtener todos los detalles del transporte.

- Implementa GATTC (cliente) para conectarse a un controlador CNC que anuncia un servicio UART sobre BLE
- Negociación de MTU (23 bytes de forma predeterminada, máximo 247 bytes para módulos BTT)
- Patrón de reconexión automática y protocolo de comandos de inicialización idénticos a los de BT Serial

---

## Servicio HTTP

**Archivos:** `main/modules/http/`

`ESP3DHttpService` (global `esp3dHttpService`) es un servidor basado en `httpd` de ESP-IDF que sirve la WebUI integrada, expone la interfaz de comandos REST y aloja las actualizaciones WebSocket tanto para el canal de la interfaz como para el de datos.

### Manejadores de URL registrados

| Ruta | Método(s) | Descripción |
|---|---|---|
| `/` | GET | Redirección de la raíz al índice de la WebUI |
| `/command` | GET / POST | Ejecución de comandos ESP3D |
| `/config` | GET | Exportación de la configuración JSON |
| `/login` | POST | Inicio de sesión (autenticación activada) |
| `/files` | GET / POST | Exploración y subida del sistema de archivos flash |
| `/sdfiles` | GET / POST | Exploración y subida de la tarjeta SD |
| `/updatefw` | POST | Actualización OTA de firmware / de partición sin procesar |
| `/description.xml` | GET | Esquema SSDP UPnP (SSDP activado) |
| `/favicon.ico` | GET | Favicon del navegador |
| `/ws` | WS Upgrade | WebSocket: canal de la WebUI |
| `/wsdata` | WS Upgrade | WebSocket: canal de datos binarios |
| `/webdav/*` | Verbos DAV | Acceso a archivos WebDAV (WebDAV activado) |
| `/snap` | GET | Instantánea de la cámara (cámara activada) |

### Contextos de subida de archivos

Las subidas multiparte se enrutan mediante estructuras `PostUploadContext`, una por cada destino de subida, lo que permite que cada destino proporcione su propio escritor y su propio manejador de finalización:

```cpp
struct PostUploadContext {
    esp_err_t (*writeFn)(const uint8_t *data, size_t datasize,
                         ESP3DUploadState state, const char *filename,
                         size_t filesize);
    esp_err_t (*nextHandler)(httpd_req_t *req);
    uint packetReadSize;
    uint packetWriteSize;
    std::list<std::pair<std::string, std::string>> args;
};
```

Destinos de subida: sistema de archivos flash, tarjeta SD, firmware OTA, partición en bruto (`ui_resources`, etc.).

### Caché de PSRAM de WebUI

Cuando hay PSRAM disponible, `ESP3DWebUiPsramCache` precarga los archivos de WebUI desde la memoria flash en la PSRAM para servirlos por HTTP más rápido. Cuando existen ambos, se prefiere la variante comprimida `.gz` frente al archivo sin comprimir. Desde a14 está protegida por mutex, se reconstruye antes de `httpd_start()` y las entradas individuales se pueden descartar con `invalidate(path)`; consulte [http_service.md](http_service.md).

```mermaid
flowchart LR
    A["HTTP GET /index.html"] --> B{¿Acierto de caché\nen PSRAM?}
    B -->|sí| C[Servir directamente\ndesde PSRAM]
    B -->|no| D[Transmitir desde\nel sistema de archivos flash]
```

La caché se reconstruye al iniciar el servicio y después de las escrituras en flash (subidas, WebDAV); `invalidate()` descarta una entrada obsoleta (subida por WebSocket, `preferences.json`).

---

## Servicios de WebSocket

**Archivos:** `main/modules/websocket_server/`

Dos servicios de WebSocket se registran como manejadores en el servidor HTTP, diferenciados por ruta.

### `ESP3DWebUiService` — canal de WebUI (`/ws`)

Hereda de `ESP3DWsService`. Gestiona el canal de comandos/estado en tiempo real que consume la interfaz de navegador integrada:
- Envía notificaciones JSON a los clientes de WebUI conectados mediante `pushNotification()`
- Procesa comandos ESP3D en formato de texto del flujo navegador → CNC
- Valida las sesiones de autenticación al abrirse el WebSocket

### `ESP3DWsDataService` — canal de datos binarios (`/wsdata`)

Hereda de `ESP3DWsService`. Implementa el protocolo binario de línea V1 para las transferencias de archivos:

```mermaid
sequenceDiagram
    participant C as Cliente WS
    participant S as ESP3DWsDataService

    C->>S: STATUS_REQUEST (trama binaria)
    S->>C: Trama de estado

    C->>S: UPLOAD_START + nombre de archivo + tamaño
    loop por paquete
        S->>C: UPLOAD_PACKET_ACK (packet_id)
        C->>S: UPLOAD_PACKET (carga útil)
    end
    C->>S: UPLOAD_END
    S->>C: UPLOAD_ACK

    C->>S: DOWNLOAD_START + ruta
    loop por paquete
        S->>C: DOWNLOAD_PACKET (payload)
        C->>S: DOWNLOAD_PACKET_ACK
    end
    S->>C: DOWNLOAD_END
    C->>S: DOWNLOAD_END_ACK
```

Cada cliente conectado es seguido por `ESP3DWebSocketInfos`:

```cpp
struct ESP3DWebSocketInfos {
    int socket_id;
    struct sockaddr_storage source_addr;
    char *buffer;
    uint buf_position;
    char session_id[25];   // populated when ESP3D_AUTHENTICATION_FEATURE is ON
};
```

Para obtener la especificación completa del protocolo binario, consulte [`esp3d.io/esp3d-starlight/docs/specs/websockets_protocol_V1.md`](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md).

---

## Servicios de descubrimiento

### mDNS — `ESP3DmDNS`

**Archivo:** `main/modules/mdns/esp3d_mdns.h`

Registra el mando en la red local con el nombre de host configurado y anuncia todos los servicios activos como registros TXT de mDNS. Además, proporciona una API de exploración que utiliza [`server_scan_screen`](UI_Framework_and_Screens.md) para descubrir dispositivos ESP3D cercanos.

```mermaid
sequenceDiagram
    participant SVC as ESP3DNetworkServices
    participant DNS as ESP3DmDNS
    participant NET as Red local

    SVC->>DNS: begin() [diferido ~500 ms después de la IP]
    DNS->>DNS: mdns_init()
    DNS->>DNS: registerDeviceInfoService()
    DNS->>DNS: registerAnnouncedServices()
    DNS->>NET: Anunciar _http._tcp, _esp3d._tcp, _device-info._tcp
    loop handle() en cada ciclo
        DNS->>DNS: refreshAnnouncements() [si es necesario]
    end
```

Métodos principales:

| Método | Descripción |
|---|---|
| `begin()` | Inicializa mDNS y registra todos los servicios |
| `refreshAnnouncements()` | Vuelve a registrar los servicios tras un reinicio de un servicio |
| `servicesScan(service, proto)` | Busca pares `_esp3d._tcp` |
| `getRecord(pos)` | Devuelve un resultado de escaneo por índice |
| `freeServiceScan()` | Libera la memoria de los resultados de escaneo |

Para consultar la referencia completa del registro TXT, vea [`docs/features/mdns.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/mdns.md).

### SSDP — `ESP3Dssdp`

**Archivos:** `main/modules/ssdp/esp3d_ssdp.h`, `components/SSDP_IDF/`

Implementa el protocolo UPnP Simple Service Discovery Protocol. Responde a los paquetes UDP multidifusión M-SEARCH en `239.255.255.255:1900` y sirve el XML de descripción del dispositivo a través del endpoint HTTP `/description.xml`.

La tarea SSDP se configura mediante `ssdp_config_t`, con campos para el UUID de UPnP, el nombre visible, el modelo, el fabricante, la URL de presentación y las descripciones de servicio.

> ⚠️ **Restricción de compilación:** `SSDP_SERVICE` está **prohibido** cuando `SOCKET_CLIENT_SERVICE` está activado. Consulte `cmake/sanity_check.cmake` y [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md).

---

## Servicio de autenticación

**Archivos:** `main/modules/authentication/`

`ESP3DAuthenticationService` gestiona la autenticación basada en sesiones para todos los clientes conectados (HTTP, WebSocket, servidor de socket).

### Registro de sesión

```cpp
struct ESP3DAuthenticationRecord {
    ESP3DAuthenticationLevel level;  // guest | user | admin
    int socket_id;
    ESP3DClientType client_type;     // http | ws_webui | ws_data | socket_server
    char session_id[25];
    int64_t last_time;               // last activity timestamp (ms)
};
```

### Ciclo de vida de la sesión

```mermaid
flowchart TD
    A[El cliente se conecta] --> B["create_session_id\n(source_addr + socket_id)"]
    B --> C[createRecord\nlevel = guest]
    C --> D{"Inicio de sesión POST\ncon contraseña"}
    D -->|contraseña de admin| E[updateRecord\nlevel = admin]
    D -->|contraseña de usuario| F[updateRecord\nlevel = user]
    D -->|incorrecta| G[Devuelve 403 / no autenticado]
    E & F --> H{"handle() periódico"}
    H --> I[purgeExpiredSessions\nsegún el ajuste session_timeout]
    H --> J[El cliente se desconecta]
    J --> K["clearSession\n(socket_id + client_type)"]
```

Las sesiones están protegidas por `pthread_mutex_t _sessions_mutex` porque la lista se accede de forma concurrente desde los hilos de trabajo de httpd, la tarea del servidor de sockets, el servicio WebSocket y `handle()`.

Para obtener más detalles sobre los flujos de autenticación, consulte [`docs/architecture/authentication_lifecycle.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md).

---

## Servicio de tiempo

**Archivo:** `main/modules/time/esp3d_time_service.h`

`TimeService` (global `esp3dTimeService`) configura la sincronización SNTP de lwIP y gestiona el reloj del dispositivo. Admite hasta `CONFIG_LWIP_SNTP_MAX_SERVERS` servidores NTP y una cadena de zona horaria POSIX configurable.

```mermaid
sequenceDiagram
    participant SVC as ESP3DNetworkServices
    participant TS as TimeService
    participant SNTP as lwIP SNTP

    SVC->>TS: begin()
    TS->>TS: updateTimeZone(fromsettings=true)
    TS->>SNTP: esp_sntp_init() + lista de servidores
    SNTP-->>TS: hora sincronizada (callback asíncrono)
    loop handle() periódicamente
        TS->>TS: getCurrentTime()
    end
```

---

## Servicio de notificaciones

**Archivo:** `main/modules/notifications/esp3d_notifications_service.h`

`ESP3DNotificationsService` abstrae varios back-ends de notificaciones push detrás de una única interfaz `sendMSG(title, message)`. El proveedor activo se selecciona desde los ajustes durante `begin()`.

| Clase de proveedor | Canal |
|---|---|
| `TelegramProvider` | Telegram Bot API |
| `EmailNotificationProvider` | correo electrónico SMTP |
| `IFTTTProvider` | IFTTT Webhooks |
| `PushoverProvider` | Pushover |
| `HomeAssistantProvider` | Home Assistant REST |
| `WhatsAppProvider` | WhatsApp Business API |

La notificación automática al conectar se controla mediante la marca `_autonotification`, que puede configurarse a través del manejador de comandos HTTP.

Para más detalles sobre la arquitectura, consulte [`docs/architecture/notifications_system.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/notifications_system.md).

---

## Transportes de red para CNC

Estos transportes se inician mediante `ESP3DNetworkServices` cuando el mando CNC está configurado para llegar al controlador CNC a través de WiFi. Solo uno puede estar activo a la vez.

### Cliente de socket TCP — `ESP3DSocketClient`

**Archivo:** `main/modules/socket_client/esp3d_socket_client.h`  
Consulte [Transportes de comunicación](Communication_Transports.md) para obtener todos los detalles. Consulte también [`docs/architecture/socket_client.md`](socket_client.md).

```mermaid
flowchart LR
    A[begin] --> B[Crear tarea RX]
    B --> C{¿Conectado?}
    C -->|no| D["connectToServer()\nno bloqueante"]
    D --> E[Reintento con espera de 5 s]
    E --> C
    C -->|sí| F["sendInitCommand()\n$I + salto de línea"]
    F --> G[Bucle readSocket]
    G --> H{¿Datos recibidos?}
    H -->|sí| I[pushMsgToRxQueue]
    H -->|no| J{"Idle > intervalo de ping\n?"}
    J -->|sí| K["Enviar ? ping"]
    K --> G
    J -->|no| G
```

Características destacadas:
- Bucle de reintentos autocurativo dentro de la tarea RX (no se necesita supervisión externa)
- `stopAutoConnect()` evita la reconexión cuando cambia el SSID/contraseña del WiFi
- Contador de retroceso (backoff) para errores ECONNRESET consecutivos, que da tiempo al servidor Telnet a limpiar las sesiones obsoletas
- Marcador `_requires_explicit_connect` que condiciona el inicio automático

### Cliente WebSocket CNC — `ESP3DWebsocketClient`

**Archivo:** `main/modules/websocket_client/esp3d_websocket_client.h`  
Consulte [Transportes de comunicación](Communication_Transports.md) para obtener todos los detalles.

- Se conecta a un endpoint WebSocket en el controlador CNC (host, puerto y ruta configurables)
- Utiliza el componente IDF `esp_websocket_client` con un subprotocolo configurable
- La `_chunk_queue` interna transmite de forma segura el callback de eventos del IDF a la tarea RX
- Comparte con el cliente de socket los mismos patrones de comando de inicialización (`$I\n`) y de ping por inactividad
- El marcador `stopAutoConnect()` / `_requires_explicit_connect` refleja la API del cliente de socket

> ⚠️ **Restricción de compilación:** `WS_CLIENT_SERVICE` y `SOCKET_CLIENT_SERVICE` no pueden coexistir con `WEBUI_SERVER`, `WS_SERVER_SERVICE` ni `SSDP_SERVICE`. Consulte `cmake/sanity_check.cmake`.

---

## Flujo de datos

### Interfaz web → Red → CNC (ruta de comandos)

```mermaid
sequenceDiagram
    participant UI as Pantalla de la UI\n(LVGL · Core 1)
    participant CMD as ESP3DCommands
    participant GH as GCodeHostService\n(Core 0)
    participant TR as Transporte activo\n(Serie / BT / Socket / WS)
    participant CNC as Controlador CNC

    UI->>CMD: dispatchCommand(gcode)
    CMD->>GH: enqueue (normal / alta prioridad)
    GH->>TR: process(ESP3DMessage)
    TR->>CNC: bytes sin procesar por el transporte
    CNC-->>TR: línea de respuesta
    TR->>CMD: pushMsgToRxQueue → dispatchResponse
    CMD->>UI: actualizar ESP3DValues\n(posición, estado, …)
```

Para conocer la máquina de estados completa del host GCode y los detalles del control de flujo, consulte:
- [`docs/architecture/gcode_host_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md)
- [`docs/architecture/gcode_host_streaming_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md)

### Secuencia de inicio del servicio de red

```mermaid
sequenceDiagram
    participant MAIN as main.cpp / app_main
    participant XN as ESP3DXNetwork
    participant NT as networkTask (Core 0)
    participant NET as ESP3DNetwork
    participant NSVC as ESP3DNetworkServices
    participant SVC as Servicios individuales

    MAIN->>XN: begin()
    XN->>NT: esp3d_task_create_pinned (Core 0)
    NT->>NT: Crear xNetworkSemaphore
    NT->>NT: esp_netif_init + event_loop_create
    NT->>NET: begin()
    NET->>NET: Leer el modo desde NVS
    NET->>NET: startWifiStaMode() [o BT / AP …]
    Note over NET: WiFi STA se conecta, IP obtenida
    NET->>NSVC: begin()
    NSVC->>SVC: AUTH begin()
    NSVC->>SVC: HTTP begin()
    NSVC->>SVC: NTP begin()
    NSVC->>SVC: Notificaciones begin()
    Note over NSVC: ~500 ms diferido
    NSVC-->>SVC: mDNS begin()
    NSVC-->>SVC: SSDP begin()
    Note over NSVC: diferido si la función SOCKET/WS CLIENT
    NSVC-->>SVC: SocketClient / WsClient begin()
    loop Cada 10 ms
        NT->>NET: handle()
        NET->>NSVC: handle()
        NSVC->>SVC: handle() de cada servicio activo
    end
```

---

## Diagrama de interacción de componentes

```mermaid
graph LR
    subgraph "Plataforma principal"
        SETTINGS["ESP3DSettings\nNVS"]
        VALUES["ESP3DValues\nObservable"]
        CMDS["ESP3DCommands\nDispatcher"]
    end

    subgraph "Módulo de red"
        NET["ESP3DNetwork"]
        NSVC["ESP3DNetworkServices"]
    end

    subgraph "UI Layer (Núcleo 1)"
        UI["UIManager\nPantallas"]
        SSCAN["WiFi / BT / Servidor\nPantallas de búsqueda"]
        SSET["Pantalla de ajustes"]
    end

    subgraph "Integración de CNC"
        GH["GCodeHostService"]
        HANDLER["GCodeHandlerService\nFluidNC / grbl / grblHAL"]
    end

    SETTINGS -->|"lee el modo / SSID / credenciales"| NET
    NET -->|"escribe connection_status"| VALUES
    VALUES -->|"notifica"| UI
    SSCAN -->|"setModeAsync()"| NET
    SSET -->|"setModeAsync()"| NET
    CMDS <-->|"ESP3DMessage"| NET
    NET <-->|"transporte"| GH
    GH <-->|"respuestas analizadas"| HANDLER
    HANDLER -->|"escribe posiciones / estado"| VALUES
```

---

## Configuración de la compilación

El módulo de red depende por completo de las funciones habilitadas en la compilación. Las opciones se definen en `CMakeLists.txt` y se validan en `cmake/sanity_check.cmake`.

### Indicadores de funciones

| Opción de CMake | Macro de protección | Efecto |
|---|---|---|
| `WIFI_FEATURE` | `ESP3D_WIFI_FEATURE` | WiFi, HTTP, servidor WebSocket, mDNS, SSDP |
| `BT_SERIAL_FEATURE` | `ESP3D_BT_SERIAL_FEATURE` | Transporte Bluetooth Classic SPP |
| `BT_BLE_FEATURE` | `ESP3D_BT_BLE_FEATURE` | Transporte Bluetooth BLE (GATT) |
| `SOCKET_CLIENT_SERVICE` | `ESP3D_SOCKET_CLIENT_FEATURE` | Transporte CNC por socket TCP |
| `WS_CLIENT_SERVICE` | `ESP3D_WS_CLIENT_SERVICE_FEATURE` | Transporte CNC por WebSocket |
| `WEBUI_SERVER` | `ESP3D_WEBUI_SERVER_FEATURE` | Canal WebSocket de WebUI integrado |
| `WS_SERVER_SERVICE` | `ESP3D_WS_SERVER_SERVICE_FEATURE` | Canal WebSocket de datos binarios |
| `SSDP_SERVICE` | `ESP3D_SSDP_FEATURE` | Descubrimiento SSDP / UPnP |
| `MDNS_FEATURE` | `ESP3D_MDNS_FEATURE` | mDNS / Bonjour |
| `AUTHENTICATION_FEATURE` | `ESP3D_AUTHENTICATION_FEATURE` | Autenticación basada en sesiones |
| `HTTPS_FEATURE` | `ESP3D_HTTPS_FEATURE` | TLS / HTTPS (requiere certificado + clave) |
| `NOTIFICATIONS_FEATURE` | `ESP3D_NOTIFICATIONS_FEATURE` | Notificaciones push |

### Matriz de compatibilidad por SKU

| Escenario | `SOCKET_CLIENT` | `WEBUI_SERVER` | `SSDP` | `WS_SERVER` |
|---|:---:|:---:|:---:|:---:|
| CNC serie / USB + WiFi Remote (**predeterminado**) | OFF | ✅ ON | ✅ ON | ✅ ON |
| Solo CNC WiFi (cliente socket) | ✅ ON | ❌ OFF | ❌ OFF | ❌ OFF |
| CNC Bluetooth | OFF | OFF | OFF | OFF |

> 🔴 `sanity_check.cmake` cancela la compilación si detecta combinaciones prohibidas.  
> Tabla completa de compatibilidad: [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md).

### Presupuesto de memoria

WiFi requiere aproximadamente **~200 KB de DRAM** en tiempo de ejecución, lo que deja muy poco para el resto del sistema:

| Configuración | Heap disponible (aprox.) |
|---|---|
| WiFi activo (STA + servicios) | ~75 KB |
| Bluetooth activo | ~10 KB |
| WiFi + HTTP + WebSocket + mDNS | < 50 KB |

Verifique siempre `esp_get_minimum_free_heap_size()` en los registros de arranque después de activar nuevos servicios.  
Consulte [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) para obtener la guía completa sobre fragmentación, en particular el subapartado *Serial CNC + WiFi remote — fragmentation playbook*.

---

## Documentación relacionada

| Documento | Descripción |
|---|---|
| [Transportes de comunicación](Communication_Transports.md) | Transportes serie, serie USB, BT Serial, BT BLE, socket y WebSocket |
| [Integración con el firmware CNC](CNC_Firmware_Integration.md) | Servicio host GCode, control de flujo, analizadores específicos del firmware |
| [Plataforma básica e infraestructura](Core_Platform_and_Infrastructure.md) | ESP3DValues, ESP3DSettings, ESP3DCommands |
| [Interfaz de usuario y pantallas](UI_Framework_and_Screens.md) | UIManager, transiciones de pantalla, pantallas de búsqueda de WiFi/BT/servidor |
| [`docs/architecture/connection_management.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | Ciclo de vida de la conexión y secuencia de inicialización compartida entre transportes |
| [`esp3d.io/esp3d-starlight/docs/specs/websockets_protocol_V1.md`](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md) | Referencia del protocolo binario WebSocket V1 |
| [`docs/architecture/authentication_lifecycle.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md) | Ciclo de vida detallado de la autenticación por sesiones |
| [`docs/architecture/notifications_system.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/notifications_system.md) | Arquitectura del servicio de notificaciones |
| [`docs/architecture/socket_client.md`](socket_client.md) | Detalles de la implementación del cliente socket TCP |
| [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) | Compatibilidad de funciones, modelo de uso de WiFi/BT/CNC, "tickets" de red |
| [`docs/features/mdns.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/mdns.md) | Servicios registrados en mDNS y referencia del registro TXT `_device-info._tcp` |
| [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Heap, fragmentación, presupuestos de RAM de WiFi frente a BT |
| [`docs/guides/https_tls_setup.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/https_tls_setup.md) | Configuración del certificado TLS para HTTPS |
| [`docs/guides/tools.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md) | Cliente de prueba WebSocket, puente serie, herramientas de cliente BT |
