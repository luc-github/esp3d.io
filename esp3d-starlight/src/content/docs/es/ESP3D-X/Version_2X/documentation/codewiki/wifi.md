---
title: "Módulo WiFi"
---

# Módulo WiFi

El módulo WiFi (`main/modules/wifi/`) proporciona el ciclo de vida del controlador WiFi de bajo nivel para el firmware del mando CNC Pibot. Encapsula tanto el modo **Station (STA)** —en el que el mando se une a un punto de acceso existente— como el modo **Access Point (AP)** —en el que el propio mando pasa a ser un AP para conexiones directas de clientes—. Todos los servicios de red de nivel superior (HTTP, mDNS, SSDP, WebSocket) son iniciados y detenidos por este módulo como consecuencia de los eventos de conexión.

> **Ver también:**
> - [Módulo de red](network.md) — orquesta qué modo de radio está activo y llama a este módulo
> - [Gestión de la conexión](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) — ciclo de vida general de la conexión en todos los transportes
> - [Matriz de funciones / recursos](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) — modelo de uso de los transportes WiFi y CNC y restricciones de compilación
> - [Restricciones de memoria del ESP32](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) — impacto en el heap al ejecutar WiFi

---

## Descripción general de la arquitectura

```mermaid
graph TD
    subgraph Core_Platform
        ESP3DX["ESP3DX\n(main.cpp)"]
        ESP3DSettings["ESP3DSettings\n(configuración basada en NVS)"]
        ESP3DValues["ESP3DValues\n(estado observable)"]
        ESP3DCommands["ESP3DCommands\n(despacho de mensajes)"]
    end

    subgraph Network_Layer
        ESP3DNetwork["ESP3DNetwork\norquestador"]
        ESP3DXNetwork["ESP3DXNetwork\n(networkTask / FreeRTOS)"]
        ESP3DNetworkServices["ESP3DNetworkServices\n(HTTP, mDNS, SSDP…)"]
    end

    subgraph WiFi_Module["Módulo WiFi (actual)"]
        ESP3DWifiClient["ESP3DWifiClient\n(singleton esp3dWifiClient)"]
        STA["Implementación STA\nesp3d_wifi_sta.cpp"]
        AP["Implementación AP\nesp3d_wifi_ap.cpp"]
    end

    subgraph ESP_IDF
        esp_wifi["esp_wifi_*\n(controlador de radio)"]
        esp_netif["esp_netif_*\n(pila TCP/IP)"]
        esp_event["esp_event\n(bucle de eventos)"]
        freertos_eg["FreeRTOS EventGroup"]
    end

    ESP3DX --> ESP3DXNetwork
    ESP3DXNetwork --> ESP3DNetwork
    ESP3DNetwork --> ESP3DWifiClient

    ESP3DWifiClient --> STA
    ESP3DWifiClient --> AP

    STA --> esp_wifi
    STA --> esp_netif
    STA --> esp_event
    STA --> freertos_eg

    AP --> esp_wifi
    AP --> esp_netif
    AP --> esp_event

    STA --> ESP3DValues
    STA --> ESP3DSettings
    STA --> ESP3DNetworkServices
    STA --> ESP3DCommands
    AP  --> ESP3DSettings
    AP  --> ESP3DNetworkServices
    AP  --> ESP3DCommands

    style WiFi_Module fill:#d4edff,stroke:#0077cc
```

---

## Archivos clave

| Archivo | Propósito |
|------|---------|
| `main/modules/wifi/esp3d_wifi_client.h` | Declaración de clase: `ESP3DWifiClient`, `ESP3DIpInfos`, `ESP3DIpMode` |
| `main/modules/wifi/esp3d_wifi_sta.cpp` | Manejador de eventos STA, `connect()`, `disconnect()`, `deinit()` |
| `main/modules/wifi/esp3d_wifi_ap.cpp` | Manejador de eventos AP, `startAP()`, `stopAP()` |

Los tres archivos solo se compilan cuando `ESP3D_WIFI_FEATURE` está activado en la configuración de compilación.

---

## Referencia de clase: `ESP3DWifiClient`

Una clase singleton `final` expuesta como `extern ESP3DWifiClient esp3dWifiClient`. Gestiona tanto los netifs STA y AP como el controlador WiFi de ESP-IDF subyacente.

```mermaid
classDiagram
    class ESP3DWifiClient {
        -bool _useStaticIp
        -bool _auto_reconnect_disabled
        -bool _wifi_sta_active
        -bool _wifi_driver_started
        -bool _need_services_restart
        -esp_netif_t* _wifiApPtr
        -esp_netif_t* _wifiStaPtr
        -EventGroupHandle_t _s_wifi_event_group
        -string _hostname

        +connect() bool
        +disconnect() bool
        +deinit() bool
        +isConnected() bool
        +userDisconnect() void

        +startAP(configMode, limited) bool
        +stopAP() bool

        +hasLostIp() bool
        +getLocalIp(ipInfo) bool
        +getLocalIpString() const char*
        +getSignal(RSSI, filter) int32_t
        +getAPMac() const char*
        +getSTAMac() const char*

        +disableAutoReconnect() void
        +clearAutoReconnectDisabled() void
        +isAutoReconnectDisabled() bool
        +isWifiDriverStarted() bool
        +setNeedServicesRestart(v) void
        +needServicesRestart() bool
        +useStaticIp() bool
        +getEventGroup() EventGroupHandle_t
        +getHostName() const char*
    }

    class ESP3DIpInfos {
        +esp_netif_ip_info_t ip_info
        +esp_netif_dns_info_t dns_info
    }

    class ESP3DIpMode {
        <<enumeration>>
        dhcp = 0
        staticIp = 1
    }

    ESP3DWifiClient --> ESP3DIpInfos : devuelve mediante getLocalIp()
    ESP3DWifiClient --> ESP3DIpMode : lee de NVS
```

### Banderas de estado

| Bandera | Significado |
|------|---------|
| `_wifi_sta_active` | STA está completamente conectada y los servicios de red están en ejecución |
| `_wifi_driver_started` | Se llamó a `esp_wifi_start()` y aún no le ha seguido `esp_wifi_stop()` |
| `_auto_reconnect_disabled` | El usuario se desconectó explícitamente; la reconexión automática está desactivada |
| `_need_services_restart` | Se volvió a obtener la IP durante la reconexión automática; los servicios de red deben reiniciarse en el siguiente ciclo de `handle()` |

---

## Modo STA: ciclo de vida de la conexión

### Flujo de `connect()`

```mermaid
flowchart TD
    A([se llamó a connect]) --> B{¿SSID configurado?}
    B -->|No| Z([return false])
    B -->|Sí| C[Crear EventGroup de FreeRTOS]
    C --> D{¿_wifiStaPtr existe?}
    D -->|No| E[esp_netif_create_default_wifi_sta]
    D -->|Sí| F{¿controlador de WiFi inicializado?}
    E --> F
    F -->|No| G[esp_wifi_init\n+ WIFI_STORAGE_RAM]
    F -->|Sí| H[Reutilizar el controlador existente]
    G --> I[Registrar los manejadores de eventos\nWIFI_EVENT + IP_EVENT]
    H --> I
    I --> J[Leer NVS: SSID, contraseña, modo IP]
    J --> K{¿Modo IP estático?}
    K -->|Sí| L[Detener el cliente DHCP\nDefinir IP estática / GW / máscara / DNS]
    K -->|No| M[Iniciar el cliente DHCP]
    L --> N[Configurar wifi_config_t\nSSID, contraseña, método de escaneo]
    M --> N
    N --> O[Definir hostname + inicialización de NetBIOS]
    O --> P[esp_wifi_start]
    P --> Q[xEventGroupWaitBits\nmáximo 45 segundos]
    Q --> R{¿Se han recibido los bits?}
    R -->|WIFI_CONNECTED_BIT| S[Leer la IP de netif]
    R -->|WIFI_FAIL_BIT| T[Registrar el fallo]
    R -->|Tiempo de espera agotado| U[Registrar el tiempo de espera\nestablecer el estado en '?']
    S --> V[Enviar el mensaje de IP\nestablecer el estado 'C'\niniciar NetworkServices]
    T --> W([return false])
    U --> W
    V --> X([return true])
```

### Máquina de estados de reintentos y reconexión

El controlador de eventos STA (`wifi_sta_event_handler`) implementa una estrategia de reintentos por capas coordinada mediante un `EventGroupHandle_t` de FreeRTOS.

```mermaid
stateDiagram-v2
    [*] --> Connecting : WIFI_EVENT_STA_START\nclearAutoReconnectDisabled()\nstatus = T

    Connecting --> Associated : esp_wifi_connect() OK
    Associated --> GotIP : IP_EVENT_STA_GOT_IP\nWIFI_CONNECTED_BIT establecido
    GotIP --> Active : connect() desbloqueado\nstatus = C\nNetworkServices.begin()

    Connecting --> ConnectFailed : esp_wifi_connect() error\nWIFI_FAIL_BIT establecido

    Active --> LostIP : IP_EVENT_STA_LOST_IP\nstatus = ?
    LostIP --> Reconnected : IP_EVENT_STA_GOT_IP\nstatus = C\nneedServicesRestart = true
    Reconnected --> Active : NetworkServices reiniciado\npor networkTask handle()

    Active --> Disconnected : WIFI_EVENT_STA_DISCONNECTED

    Disconnected --> AuthFailed : reason == AUTH_FAIL\no 4WAY_HANDSHAKE_TIMEOUT\nstatus = A\nauto_reconnect_disabled = true\nWIFI_FAIL_BIT establecido

    Disconnected --> Retrying : retry_num < 10\nstatus = ?\nesp_wifi_connect()
    Retrying --> Associated : connect OK
    Retrying --> RetryFailed : retry_num >= 10\nWIFI_FAIL_BIT establecido

    Disconnected --> Stopped : isAutoReconnectDisabled()\nno reintentar

    ConnectFailed --> [*]
    AuthFailed --> [*]
    RetryFailed --> [*]
```

**Códigos de motivo de desconexión gestionados explícitamente:**

| Motivo | Código | Comportamiento |
|--------|------|-----------|
| `WIFI_REASON_AUTH_FAIL` | 202 | Deja de reintentar inmediatamente; estado → `"A"` |
| `WIFI_REASON_4WAY_HANDSHAKE_TIMEOUT` | 204 | Igual que AUTH_FAIL (indicador típico de contraseña incorrecta) |
| Cualquier otro motivo | — | Reintenta hasta `ESP3D_STA_MAXIMUM_RETRY` (10) veces |

**Tiempo de espera:** `connect()` espera como máximo `ESP3D_WIFI_CONNECT_TIMEOUT_MS` (45 000 ms) a `WIFI_CONNECTED_BIT` o `WIFI_FAIL_BIT`. Esto evita que la tarea de red se bloquee indefinidamente cuando un AP se asocia pero nunca responde a DHCP.

---

## Correcciones de seguridad (a14)

- **Copia del SSID / contraseña:** `wifi_config` se pone a cero y después el SSID y la contraseña se copian con `memcpy(…, strnlen(…, sizeof(field)))` en lugar de `strcpy()`: los campos son matrices de tamaño fijo, no cadenas C, por lo que un SSID de 32 bytes o una contraseña de 64 bytes ya no pueden desbordarlos (STA y AP).
- **AP:** el búfer de la contraseña es de 65 bytes (antes era de 32, demasiado pequeño para una frase de paso WPA2 de 64 caracteres), y `ap.ssid_len` se calcula a partir del SSID (antes se calculaba a partir de la contraseña).
- **`getLocalIp()`:** la netif se elige según el modo de radio activo (`wifi_sta` → netif STA; `wifi_ap`, `wifi_ap_config`, `wifi_ap_limited` → netif AP). La netif STA se mantiene viva mediante `disconnect()` (por ejemplo, una conexión STA fallida que recurre al AP de configuración), por lo que su simple presencia no significaba que STA fuera el rol activo, y en el modo AP de configuración se leía la netif STA (sin dirección) en lugar de la del AP.

---

## Modo AP: inicio y cierre

### Flujo de `startAP()`

```mermaid
flowchart TD
    A([Se llamó a startAP]) --> B{¿Se estableció _wifiApPtr?}
    B -->|Sí| C[Primero stopAP]
    C --> D{¿Controlador WiFi inicializado?}
    B -->|No| D
    D -->|No| E[esp_wifi_init\n+ WIFI_STORAGE_RAM]
    D -->|Sí| F[Reutilizar el controlador existente]
    E --> G[Registrar wifi_ap_event_handler]
    F --> G
    G --> H[Leer NVS: SSID, contraseña,\ncanal, IP estática]
    H --> I[esp_netif_create_default_wifi_ap]
    I --> J[Detener servidor DHCP\nEstablecer información de IP\nReiniciar servidor DHCP]
    J --> K[esp_wifi_set_mode WIFI_MODE_AP]
    K --> L[esp_wifi_set_config]
    L --> M[esp_wifi_start]
    M --> N[Establecer el nombre de host]
    N --> O[esp_netif_get_ip_info]
    O --> P{¿Información de IP correcta?}
    P -->|Sí| Q[Mensaje de compilación exitosa]
    P -->|No| R[Mensaje de fallo de compilación]
    Q --> S[enviar el mensaje a todos los clientes]
    R --> S
    S --> T{success AND NOT limited?}
    T -->|Sí| U[NetworkServices.begin]
    T -->|No| V([devolver el indicador de éxito])
    U --> V
```

**`configMode` vs AP normal:**

| Indicador | Puerta de enlace en netif | Caso de uso |
|------|-----------------|---------|
| `configMode = true` | Igual que la IP del AP | Portal de configuración — el AP actúa como puerta de enlace predeterminada |
| `configMode = false` | `0` (ninguno) | AP estándar — los clientes reciben IP pero sin enrutamiento |

**`limited = true`:** el AP se inicia, pero `NetworkServices.begin()` se suprime. Se usa cuando solo se necesita la PHY del WiFi sin iniciar la pila completa de HTTP/mDNS/SSDP.

**AP abierto vs protegido:**

| Contraseña | Modo de autenticación |
|----------|-----------|
| Cadena vacía | `WIFI_AUTH_OPEN` |
| Cadena no vacía | `WIFI_AUTH_WPA_WPA2_PSK` |

---

## Ciclo de vida del controlador: cierre suave vs cierre completo

El controlador WiFi (`esp_wifi_init` / `esp_wifi_deinit`) **no** se llama en cada `disconnect()` o `stopAP()`. Reutilizar el controlador ya inicializado evita la fragmentación repetida del heap y la latencia de arranque entre ciclos de reconexión.

```mermaid
sequenceDiagram
    participant Network as ESP3DNetwork
    participant WifiClient as ESP3DWifiClient
    participant EspWifi as esp_wifi_*
    participant EspNetif as esp_netif_*

    Note over Network,EspNetif: Desconexión suave (STA) - el controlador sigue activo
    Network->>WifiClient: disconnect()
    WifiClient->>EspWifi: esp_wifi_disconnect()
    WifiClient->>EspWifi: esp_wifi_stop()
    WifiClient->>EspNetif: esp_netif_dhcpc_stop()
    Note right of WifiClient: _wifiStaPtr se conserva\nEl controlador no se desinicializa\n_wifi_driver_started = false

    Note over Network,EspNetif: Parada del Soft AP - el controlador sigue activo
    Network->>WifiClient: stopAP()
    WifiClient->>EspWifi: esp_wifi_stop()
    WifiClient->>EspNetif: esp_wifi_clear_default_wifi_driver_and_handlers
    WifiClient->>EspNetif: esp_netif_destroy_default_wifi(_wifiApPtr)
    Note right of WifiClient: _wifiApPtr = nullptr\nEl controlador no se desinicializa

    Note over Network,EspNetif: Desinicialización completa - al salir de WiFi por completo
    Network->>WifiClient: deinit()
    WifiClient->>WifiClient: stopAP() si el AP está en ejecución
    WifiClient->>WifiClient: disconnect() si el grupo de eventos está configurado
    WifiClient->>EspNetif: esp_wifi_clear_default_wifi_driver_and_handlers(_wifiStaPtr)
    WifiClient->>EspNetif: esp_netif_destroy_default_wifi(_wifiStaPtr)
    WifiClient->>EspWifi: esp_wifi_deinit()
    Note right of WifiClient: Todas las netifs liberadas\nDriver totalmente liberado
```

| Método | Driver después | netif STA después | netif AP después |
|--------|-------------|-----------------|----------------|
| `disconnect()` | Detenido (no deinicializado) | Conservado | Sin cambios |
| `stopAP()` | No deinicializado | Sin cambios | Destruido |
| `deinit()` | Completamente deinicializado | Destruido | Destruido |

---

## Ajustes de NVS utilizados

El módulo lee los siguientes ajustes de `ESP3DSettings` (con respaldo en NVS).

### Ajustes STA

| Índice de ajuste | Tipo | Descripción |
|---------------|------|-------------|
| `esp3d_sta_ssid` | string (32) | SSID del AP de destino |
| `esp3d_sta_password` | string (64) | Frase de contraseña WPA2 |
| `esp3d_sta_ip_mode` | byte | `0` = DHCP, `1` = estática |
| `esp3d_sta_ip_static` | uint32 | IP estática (IPv4 empaquetada) |
| `esp3d_sta_gw_static` | uint32 | Puerta de enlace estática |
| `esp3d_sta_mask_static` | uint32 | Máscara de subred estática |
| `esp3d_sta_dns_static` | uint32 | DNS primario estático |

### Ajustes AP

| Índice de ajuste | Tipo | Descripción |
|---------------|------|-------------|
| `esp3d_ap_ssid` | string (32) | SSID del AP a emitir |
| `esp3d_ap_password` | string (64) | Frase de contraseña WPA2 (vacía = red abierta) |
| `esp3d_ap_channel` | byte | Canal WiFi (1–13) |
| `esp3d_ap_ip_static` | uint32 | Dirección IP del AP (base del pool DHCP) |

### Común

| Índice de ajuste | Tipo | Descripción |
|---------------|------|-------------|
| `esp3d_hostname` | string (32) | Nombre de host mDNS / NetBIOS (NetBIOS truncado a 15 caracteres) |

---

## Valores observables del estado de conexión

El módulo WiFi escribe en `ESP3DValuesIndex::connection_status` (y, condicionalmente, en `server_status`). Estos valores controlan la interfaz web mediante el sistema observable/suscripción de `ESP3DValues`.

| Valor | Significado | Se escribe cuando |
|-------|---------|-------------|
| `"U"` | Sin inicializar | Inicio del sistema |
| `"T"` | Intentando conectar | Se activa `WIFI_EVENT_STA_START` |
| `"C"` | Conectado (IP obtenida) | Ruta de éxito de `IP_EVENT_STA_GOT_IP` / `connect()` |
| `"?"` | Desconectado / IP perdida | `STA_DISCONNECTED`, `STA_LOST_IP`, tiempo de espera de conexión agotado |
| `"A"` | Fallo de autenticación | Motivo `AUTH_FAIL` / `4WAY_HANDSHAKE_TIMEOUT` |

**Protección del enlace CNC por radio (a14):** tanto `connection_status` como `server_status` solo se escriben cuando `ESP3DNetwork::radioIsCncLink()` es verdadero (el cliente de salida CNC es el socket WiFi o el cliente WebSocket, o BT). El controlador de eventos STA pasa por `wifi_sta_set_connection_status()`. En configuraciones CNC serie, UART Ext o USB, WiFi es únicamente el acceso remoto / de depuración; escribir estos valores aquí sobrescribiría el estado del transporte CNC en cada evento WiFi (antes de a14 solo `server_status` estaba protegido, y solo para `socket_client`). Consulte [network.md](network.md).

---

## Flujo de datos: conexión STA

```mermaid
sequenceDiagram
    participant NET as ESP3DNetwork
    participant WIFI as ESP3DWifiClient
    participant EVT as wifi_sta_event_handler
    participant VAL as ESP3DValues
    participant SVC as ESP3DNetworkServices
    participant CMD as ESP3DCommands

    NET->>WIFI: connect()
    WIFI->>VAL: connection_status = "?"
    WIFI->>WIFI: crear EventGroup\nregistrar los manejadores de WIFI + IP

    WIFI->>WIFI: esp_wifi_set_mode(STA)\nesp_wifi_set_config\nesp_wifi_start()

    Note over EVT: se activa WIFI_EVENT_STA_START
    EVT->>VAL: connection_status = "T"
    EVT->>WIFI: esp_wifi_connect()

    Note over EVT: se activa IP_EVENT_STA_GOT_IP
    EVT->>WIFI: xEventGroupSetBits(WIFI_CONNECTED_BIT)

    WIFI->>WIFI: xEventGroupWaitBits desbloquea
    WIFI->>CMD: dispatch("Connected to SSID\n")
    WIFI->>VAL: connection_status = "C"
    WIFI->>SVC: begin()

    Note over SVC: Inicia HTTP, mDNS, SSDP,\ncliente/servidor de socket según la configuración
```

## Flujo de datos: inicio del AP

```mermaid
sequenceDiagram
    participant NET as ESP3DNetwork
    participant WIFI as ESP3DWifiClient
    participant SVC as ESP3DNetworkServices
    participant CMD as ESP3DCommands

    NET->>WIFI: startAP()
    WIFI->>WIFI: esp_wifi_init si aún no se ha realizado
    WIFI->>WIFI: registrar wifi_ap_event_handler
    WIFI->>WIFI: esp_netif_create_default_wifi_ap()
    WIFI->>WIFI: configurar IP + servidor DHCP
    WIFI->>WIFI: esp_wifi_set_mode(AP)\nesp_wifi_set_config\nesp_wifi_start()
    WIFI->>WIFI: establecer el nombre de host
    WIFI->>CMD: dispatch("Punto de acceso SSID iniciado…\n")
    WIFI->>SVC: begin()
```

---

## Interacción con ESP3DNetwork

`ESP3DWifiClient` no es llamado directamente por las pantallas de la aplicación ni por la lógica de CNC. Todas las transiciones de modo se solicitan mediante `ESP3DNetwork::setMode()` o `ESP3DNetwork::setModeAsync()`. La tarea `networkTask` (núcleo 0, `ESP3DXNetwork`) sondea el módulo cada 10 ms mediante `ESP3DXNetwork::handle()`.

```mermaid
graph LR
    settings["ESP3DSettings\nesp3d_radio_mode"]
    network["ESP3DNetwork\n.setMode()"]
    wificlient["ESP3DWifiClient"]
    sta["modo STA\n.connect()"]
    ap["modo AP\n.startAP()"]
    noradio["Sin radio\n.startNoRadioMode()"]

    settings -->|al arrancar| network
    network -->|WIFI_STA| wificlient
    network -->|WIFI_AP| wificlient
    network -->|NO_RADIO| noradio
    wificlient --> sta
    wificlient --> ap
```

`ESP3DXNetwork::handle()` también supervisa:
- `ESP3DWifiClient::hasLostIp()` — activa el modo AP de reserva cuando está configurado
- `ESP3DWifiClient::needServicesRestart()` — reinicia los servicios de red después de que se vuelva a obtener la IP durante la reconexión automática

---

## Integración con los comandos ESP

Los ajustes de WiFi se exponen mediante el sistema de comandos `[ESP...]` que se distribuye a través de `ESP3DCommands`.

| Comando | Acción |
|---------|--------|
| `ESP100` | Obtener/establecer el SSID de STA |
| `ESP101` | Obtener/establecer la contraseña de STA |
| `ESP102` | Obtener/establecer el modo IP de STA (DHCP / estática) |
| `ESP103` | Obtener/establecer la IP estática de STA |
| `ESP104` | Obtener/establecer la puerta de enlace estática de STA |
| `ESP105` | Obtener/establecer la máscara de red estática de STA |
| `ESP106` | Obtener/establecer el DNS estático de STA |
| `ESP107` | Obtener/establecer el SSID de AP |
| `ESP108` | Obtener/establecer la contraseña de AP |
| `ESP111` | Obtener la dirección IP local actual |
| `ESP410` | Escanear las redes WiFi disponibles (utilizado por la pantalla de escaneo de WiFi) |

---

## Restricciones de compilación

```mermaid
graph TB
    subgraph Mutually_Exclusive["Mutuamente excluyentes - límite de hardware, sin PSRAM"]
        WIFI["ESP3D_WIFI_FEATURE\n(radio WiFi)"]
        BT["ESP3D_BT_SERIAL_FEATURE\no ESP3D_BT_BLE_FEATURE\n(radio Bluetooth)"]
    end

    WIFI -.->|No pueden coexistir| BT

    subgraph WiFi_Role["Rol de transporte WiFi"]
        WIFI --> REMOTE["Compilación predeterminada\nSERIAL o USB CNC + WiFi remoto\nWebUI + SSDP ON"]
        WIFI --> SOCKET["SOCKET_CLIENT_SERVICE ON\nCNC WiFi vía TCP\nWebUI + SSDP OFF"]
    end

    SOCKET -.->|sanity_check.cmake prohíbe| FORBIDDEN["SSDP_SERVICE\nWEBUI_SERVER\nWS_SERVER_SERVICE\nWS_CLIENT_SERVICE"]
```

**Reglas clave (impuestas por `cmake/sanity_check.cmake`):**

- `ESP3D_WIFI_FEATURE` y cualquier función Bluetooth son **mutuamente excluyentes**: sin PSRAM, ambas pilas de radio no pueden coexistir.
- Cuando `SOCKET_CLIENT_SERVICE` está en ON (WiFi como transporte CNC), `SSDP_SERVICE`, `WEBUI_SERVER`, `WS_SERVER_SERVICE` y `WS_CLIENT_SERVICE` están **prohibidos**.
- El **`CMakeLists.txt` predeterminado** tiene `SOCKET_CLIENT_SERVICE` en OFF y WebUI y SSDP en ON: WiFi es el transporte de acceso remoto mientras CNC se ejecuta por serie o USB serie.

Consulte [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) §2–§4 para ver la matriz completa de compatibilidad.

---

## Consideraciones de memoria

La pila WiFi es la mayor consumidora de DRAM en esta plataforma.

| Configuración | Heap disponible (aprox.) |
|---------------|--------------------------|
| WiFi activo | ~75 KB |
| Modo Bluetooth | ~10 KB (WiFi debe estar en OFF) |
| WiFi + servicios pesados bajo carga | Puede descender por debajo de 1 KB de bloque contiguo |

Decisiones de diseño tomadas para minimizar la presión de asignación:

- `esp_wifi_init()` se llama **una sola vez** en el primer uso y el controlador se **reutiliza** en los ciclos de desconexión suave. `esp_wifi_deinit()` solo se invoca desde `deinit()` al abandonar completamente el modo WiFi.
- Los punteros `esp_netif_t` de AP y STA se crean una vez y se reutilizan; solo `_wifiApPtr` se destruye en `stopAP()`. `_wifiStaPtr` persiste hasta `deinit()`.
- Los ajustes de WiFi se leen en búferes de char de tamaño fijo **asignados en la pila** (máximo 65 bytes), nunca en `std::string` asignados en el heap en rutas críticas.
- `WIFI_STORAGE_RAM` se establece inmediatamente después de `esp_wifi_init()` para impedir que el controlador WiFi guarde la configuración en flash (reduce el desgaste de escritura y la latencia de inicialización).

Consulte [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) — subsección *Serial CNC + WiFi remote — fragmentation playbook* — para el análisis de fragmentación bajo cargas de trabajo mixtas.

---

## Resumen

```mermaid
mindmap
  root((Módulo WiFi))
    Modo STA
      conectar
        FreeRTOS EventGroup
        Tiempo de espera limitado de 45 s
        Máximo de 10 reintentos
        El fallo de autenticación detiene los reintentos
        IP estática o DHCP
      desconectar
        Parada suave, controlador activo
      deinit
        Liberación completa del controlador
      userDisconnect
        Desactiva la reconexión automática
    Modo AP
      startAP
        Variante de puerta de enlace en modo configMode
        El modo limitado omite los servicios
        Servidor DHCP gestionado
      stopAP
        Netif destruido, controlador conservado
    Informe de estado
      connection_status como observable
      Valores U T C ? A
      server_status protegido por el cliente de salida
    Integración
      ESP3DNetwork orquesta el modo
      ESP3DNetworkServices en la conexión
      Observables de la interfaz de ESP3DValues
      ESP3DCommands ESP1xx
      Lecturas NVS en ESP3DSettings
    Restricciones de compilación
      WiFi XOR Bluetooth
      SOCKET_CLIENT XOR WebUI
      Reutilización del controlador entre reconexiones
      WIFI_STORAGE_RAM siempre definido
```
