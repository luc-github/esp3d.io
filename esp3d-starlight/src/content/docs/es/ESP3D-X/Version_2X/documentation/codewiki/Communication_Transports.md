---
title: "Módulo de transportes de comunicación"
---

# Módulo de transportes de comunicación

## Propósito

El módulo `Communication_Transports` (`main/modules/`) proporciona todas las implementaciones del enlace con el controlador CNC para el firmware del mando CNC. Abstrae el medio físico y de red mediante una clase base común `ESP3DClient`, y presenta una interfaz uniforme de cola de mensajes con gestión de prioridades al host GCode y al dispatcher de comandos, independientemente del transporte que esté activo.

Cada transporte es **independiente y mutuamente excluyente** en tiempo de compilación: exactamente un transporte de enlace CNC se compila en cada imagen de firmware. El módulo cubre estas opciones de transporte:

| Transporte | Subruta | Medio físico | Bandera de compilación |
|---|---|---|---|
| UART serie | `serial/` | Pines UART | siempre disponible |
| Bluetooth SPP | `bt_serial/` | Bluetooth clásico | `ESP3D_BT_SERIAL_FEATURE` |
| Bluetooth BLE | `bt_ble/` | BLE GATT | `ESP3D_BT_BLE_FEATURE` |
| USB serie (OTG) | `usb_serial/` | USB Host (VCP) | `ESP3D_USB_SERIAL_FEATURE` |
| Dispositivo USB CDC (a14) | `usb_cdc_device/` | Dispositivo USB nativo (TinyUSB, CDC #0) | `ESP3D_USB_CDC_DEVICE_FEATURE` |
| Cliente de socket (TCP) | `socket_client/` | WiFi TCP | `SOCKET_CLIENT_SERVICE` |
| Servidor de socket (TCP) | `socket_server/` | WiFi TCP | `SOCKET_SERVER_SERVICE` |
| Cliente WebSocket | `websocket_client/` | WiFi WS/WSS | `ESP3D_WS_CLIENT_SERVICE_FEATURE` |

Un cliente interno especial, `rendering` (`rendering/`), actúa como sumidero dentro del proceso y envía los comandos directamente al manejador GCode activo, sin ningún medio físico.

---

## Arquitectura

### Posición del módulo en el firmware

```mermaid
graph TD
    subgraph Core_Platform["Plataforma principal"]
        CMD["esp3dCommands\n(despachador de comandos)"]
        VALUES["ESP3DValues\n(estado observable)"]
        SETTINGS["ESP3DSettings\n(NVS)"]
        BASE["ESP3DClient\n(clase base - colas + mutex)"]
    end

    subgraph Communication_Transports["Transportes de comunicación (este módulo)"]
        SER["ESP3DSerialClient\nserial/"]
        BTS["ESP3DBTSerialClient\nbt_serial/"]
        BLE["ESP3DBTBleClient\nbt_ble/"]
        USB["ESP3DUsbSerialClient\nusb_serial/"]
        SOC["ESP3DSocketClient\nsocket_client/"]
        SSRV["ESP3DSocketServer\nsocket_server/"]
        WSC["ESP3DWebsocketClient\nwebsocket_client/"]
        REND["ESP3DRenderingClient\nrendering/"]
    end

    subgraph CNC_Integration["Integración de CNC"]
        HANDLER["ESP3DGCodeHandlerService\n(FluidNC / grbl / grblHAL)"]
        HOST["ESP3DGCodeHostService\n(streaming + control de flujo)"]
    end

    subgraph Network["Red / Hardware"]
        UART["Controlador UART"]
        BT_STACK["Stack Bluedroid\n(GAP + SPP / GATTC)"]
        USB_STACK["USB Host + CDC-ACM\nControladores VCP"]
        LWIP["lwIP BSD Sockets"]
        WS_LIB["esp_websocket_client\n(RFC 6455)"]
    end

    BASE --> SER & BTS & BLE & USB & SOC & SSRV & WSC & REND

    SER --> UART
    BTS --> BT_STACK
    BLE --> BT_STACK
    USB --> USB_STACK
    SOC --> LWIP
    SSRV --> LWIP
    WSC --> WS_LIB

    SER & BTS & BLE & USB & SOC & SSRV & WSC & REND -->|"popRx → process()"| CMD
    CMD -->|"route"| HANDLER
    HANDLER --> HOST
    HOST -->|"process(msg)"| SER & BTS & BLE & USB & SOC & SSRV & WSC

    CMD -->|"set_value"| VALUES
    SETTINGS -->|"Lecturas de NVS en begin()"| SER & BTS & BLE & USB & SOC & SSRV & WSC

    style SER fill:#4a90d9,color:#fff
    style BTS fill:#4a90d9,color:#fff
    style BLE fill:#4a90d9,color:#fff
    style USB fill:#4a90d9,color:#fff
    style SOC fill:#4a90d9,color:#fff
    style SSRV fill:#4a90d9,color:#fff
    style WSC fill:#4a90d9,color:#fff
    style REND fill:#888,color:#fff
```

### Contrato de transporte compartido

Todos los transportes implementan la misma interfaz de ciclo de vida heredada de `ESP3DClient`:

```mermaid
classDiagram
    class ESP3DClient {
        +begin() bool
        +handle()
        +end()
        +process(msg)
        +flush()
        +addRxData(msg) bool
        +addTxData(msg) bool
        +popRx() ESP3DMessage*
        +popTx() ESP3DMessage*
        +enqueueTxByPriority(msg) bool
        +clearRxQueue()
        +clearTxQueue()
        +getRxMsgsCount() size_t
        +getTxMsgsCount() size_t
        +setRxMutex(m)
        +setTxMutex(m)
        -_rx_queue deque
        -_tx_queue deque
    }

    class ESP3DSerialClient { +change_baud_rate() +swap_rx_tx() }
    class ESP3DBTSerialClient { +scan(devices) +connect() +disconnect() }
    class ESP3DBTBleClient { +scan(devices) +connect() +disconnect() }
    class ESP3DUsbSerialClient { +connectDevice() }
    class ESP3DSocketClient { +connect() +disconnect() +stopAutoConnect() }
    class ESP3DSocketServer { +getClient() +readSockets() +clientsConnected() }
    class ESP3DWebsocketClient { +connect() +disconnect() +stopAutoConnect() }
    class ESP3DRenderingClient { }

    ESP3DClient <|-- ESP3DSerialClient
    ESP3DClient <|-- ESP3DBTSerialClient
    ESP3DClient <|-- ESP3DBTBleClient
    ESP3DClient <|-- ESP3DUsbSerialClient
    ESP3DClient <|-- ESP3DSocketClient
    ESP3DClient <|-- ESP3DSocketServer
    ESP3DClient <|-- ESP3DWebsocketClient
    ESP3DClient <|-- ESP3DRenderingClient
```

### Flujo de datos (todos los transportes, mismo patrón)

```mermaid
sequenceDiagram
    participant CNC as Controlador CNC
    participant Transport as Transporte activo<br/>(tarea RX / callback)
    participant RXQueue as Cola RX<br/>(ESP3DClient)
    participant Handle as handle()<br/>(bucle principal)
    participant CMD as esp3dCommands
    participant TXQueue as Cola TX<br/>(ESP3DClient)

    CNC->>Transport: bytes sin procesar / trama
    Transport->>Transport: Ensamblado de líneas en el búfer
    Transport->>RXQueue: pushMsgToRxQueue(line)
    Handle->>RXQueue: popRx()
    RXQueue-->>Handle: ESP3DMessage*
    Handle->>CMD: process(msg)
    CMD->>TXQueue: enqueueTxByPriority(gcode_line)
    Handle->>TXQueue: popTx()
    TXQueue-->>Handle: ESP3DMessage*
    Handle->>CNC: enviar bytes / trama
```

### Máquina de estados del estado de conexión (compartida entre todos los transportes)

```mermaid
stateDiagram-v2
    [*] --> U : no iniciado
    U --> T : begin() / connect() llamado
    T --> C : firmware identificado\n(respuesta al comando de inicialización recibida)
    T --> QM : conexión fallida / tiempo de espera agotado
    C --> QM : enlace perdido / tiempo de espera por inactividad
    C --> A : fallo de autenticación (BT/BLE)
    QM --> T : intento de reconexión automática
    QM --> [*] : end() llamado
    C --> [*] : end() llamado

    note right of T : connection_status = 'T'
    note right of C : connection_status = 'C'
    note right of QM : connection_status = '?'
    note right of A : connection_status = 'A'
```

### Exclusiones mutuas en tiempo de compilación

```mermaid
graph LR
    SERIAL["Serial UART\n(enlace CNC predeterminado)"]
    BTS["BT serie SPP"]
    BLE["BT BLE GATT"]
    USB["USB serie"]
    CDC["dispositivo USB CDC"]
    SOCLIENT["Socket Client\n(WiFi CNC)"]
    SOSERVER["Socket Server\n(escucha WiFi)"]
    WSC["WebSocket Client\n(WiFi WS CNC)"]

    BTS -- "sin PSRAM:\nse excluyen mutuamente" --> WIFI["Transportes WiFi\n(SOC / SOSERVER / WSC)"]
    BLE -- "sin PSRAM:\nse excluyen mutuamente" --> WIFI
    BTS -- "una única radio BT" --- BLE
    SOCLIENT -- "mismo rol de CNC sobre WiFi" --- SOSERVER
    SOCLIENT -- "mismo rol de CNC sobre WiFi" --- WSC
    SOSERVER -- "mismo rol de WiFi CNC" --- WSC
    USB -- "un único controlador OTG\n(host vs dispositivo)" --- CDC
```

> Las exclusiones se aplican en tiempo de compilación mediante `cmake/sanity_check.cmake`. Consulte `docs/features/feature_resource_matrix.md` para ver la matriz completa de compatibilidad.

---

## Componentes principales

### `ESP3DSerialClient` — `main/modules/serial/`

Transporte UART (el enlace CNC predeterminado). Ejecuta una tarea RX dedicada de FreeRTOS (`esp3d_serial_rx_task`). Admite el cambio de velocidad de baudios en tiempo de ejecución (`change_baud_rate()`) y el intercambio de los pines RX/TX (`swap_rx_tx()`). Implementa un watchdog de ping de 10 s / tiempo de inactividad de 30 s. Libera la memoria del controlador Bluetooth en `begin()` cuando no hay ninguna función BT activa (~70 KB de DRAM recuperados).

Archivos principales:
- `main/modules/serial/esp3d_serial_client.h` — clase `ESP3DSerialClient`
- `main/modules/serial/esp3d_serial_client.cpp` — implementación + tarea de FreeRTOS
- `main/modules/serial/esp3d_serial_config.h` — `esp3d_serial_config_t`

### `ESP3DBTSerialClient` — `main/modules/bt_serial/`

Transporte SPP de Bluetooth Classic. Gestiona el ciclo de vida de la pila Bluedroid (controlador → Bluedroid → GAP → SPP). Admite el escaneo de dispositivos (`scan()`), la autenticación PIN antigua, el borrado de vinculación y la reconexión automática con retroceso exponencial (5 intentos, 5 s → 80 s). Libera la memoria BLE en `begin()`.

Archivos principales:
- `main/modules/bt_serial/esp3d_bt_serial_client.h` — clase `ESP3DBTSerialClient`
- `main/modules/bt_serial/esp3d_bt_serial_client.cpp` — callbacks de GAP/SPP + ciclo de vida
- `main/modules/bt_serial/esp3d_bt_device.h` — `BTDevice` (resultado del escaneo)
- `main/modules/bt_serial/esp3d_bt_serial_config.h` — `esp3d_bt_serial_config_t`

### `ESP3DBTBleClient` — `main/modules/bt_ble/`

Transporte de cliente GATT BLE dirigido al UUID de servicio UART-over-BLE `0xFFF0` (protocolo del módulo BTT). Negocia el MTU (247 bytes de forma predeterminada), descubre los handles de servicio/característica, habilita las notificaciones mediante CCCD y fragmenta los frames TX por MTU−3. Implementa el emparejamiento Secure Connections con protección MITM y compatibilidad con passkey.

Archivos principales:
- `main/modules/bt_ble/esp3d_bt_ble_client.h` — clase `ESP3DBTBleClient`
- `main/modules/bt_ble/esp3d_bt_ble_client.cpp` — callbacks de GAP/GATTC + ciclo de vida
- `main/modules/bt_ble/esp3d_bt_ble_config.h` — `esp3d_bt_ble_config_t`

### `ESP3DUsbSerialClient` — `main/modules/usb_serial/` + `hardware/drivers_usb_otg/usb_serial/`

Transporte serie USB de dos capas. La capa de controlador de hardware (`hardware/drivers_usb_otg/usb_serial/`) gestiona el PHY USB OTG del ESP32-S3 en modo host, instala el controlador host CDC-ACM y registra seis controladores de chipset VCP (FT23x, CP210x, CH34x integrados; PL2303, CH9102, STM32 personalizados). La capa de aplicación (`main/modules/usb_serial/`) se encarga del sondeo de la conexión, del búfer RX y de la integración con el canal de G-code.

Archivos principales:
- `hardware/drivers_usb_otg/usb_serial/usb_serial.cpp` — inicialización del PHY, tarea, registro de VCP
- `main/modules/usb_serial/esp3d_usb_serial_client.h` — clase `ESP3DUsbSerialClient`
- `main/modules/usb_serial/esp3d_usb_serial_client.cpp` — tarea de conexión + callbacks

### `ESP3DUsbCdcDeviceClient` — `main/modules/usb_cdc_device/` + `hardware/drivers_usb_device/usb_cdc_device/` (a14)

Cliente en el CDC #0 del controlador CDC dual de TinyUSB (el CDC #1 transporta los registros, consulte [logging_backends.md](logging_backends.md)). Aquí la placa es el **dispositivo** USB; con USB Serial es el host. Dos roles, según el cliente de salida seleccionado:

| Rol | Cuándo | Comportamiento |
|---|---|---|
| Canal de comandos (predeterminado) | El cliente de salida no es `usb_cdc_device` | Un terminal de PC envía comandos ESP3D y G-code, recibe las respuestas directas y una copia de supervisión de las transmisiones `all_clients` mientras mantiene el puerto abierto (DTR). Mismo modelo que el cliente `socket_server` de telnet. Se habilita con `[ESP935]` (ENABLE / DISABLE en el próximo arranque, CLOSE hasta el arranque o ENABLE) |
| Enlace CNC | `[ESP950]USB-CDC` (cliente de salida `usb_cdc_device`) | El host USB es el lado de la máquina; mismo contrato que el cliente `usb_serial`: comando de inicialización (`$I…`) una vez por conexión, ciclo de ping / inactividad, estado de conexión, todas las líneas de G-code encoladas (sin descarte por observadores). Inicia `ESP3DXStream` sea cual sea el valor de `[ESP935]`. El host debe activar DTR |

- `isConnected()`: enumerado, no suspendido y con DTR activado; `canSendData()` = iniciado y conectado.
- Tarea propia de FreeRTOS (`readData()`: seguimiento de la sesión, espera hasta 10 ms por los datos); búfer estático de ensamblado de líneas (`ESP3D_USB_CDC_DEVICE_RX_BUFFER_SIZE`, 512 en las placas de 1.47"), sin asignaciones en la ruta RX; se informan los desbordes del controlador.
- Autenticación (cuando la autenticación serie no está deshabilitada): manejo de `pwd=` por línea mediante `esp3dCommands.checkCommandChannelLine()`; `logout()` para `[ESP500]LOGOUT`.
- Reglas de compilación (`cmake/sanity_check.cmake`): solo ESP32-S2 / S3; la placa debe declararlo explícitamente (`BOARD_USB_CDC_DEVICE_SUPPORTED`, conector USB en los GPIO19/20 nativos con esos pines libres); exclusivo con `USB_SERIAL_SERVICE` (el host y el dispositivo comparten un controlador OTG). Hoy solo las dos placas de 1.47" lo declaran (`sdkconfig.usb_cdc_device`).

Descripción completa: [usb_cdc_device.md](usb_cdc_device.md). Controlador: ver también [Hardware_Peripheral_Drivers.md](Hardware_Peripheral_Drivers.md), "Native USB Device".

### `ESP3DSocketClient` — `main/modules/socket_client/`

Transporte de cliente TCP WiFi (estilo Telnet). Implementa una tarea RX autocurativa que ejecuta bucles `connect()` / `recv()` / `send()` sin bloqueo y sin orquestación externa. Protege frente a llamadas prematuras a `getaddrinfo()` (ruta rápida `inet_aton()` para IPs simples). Aplica un presupuesto de reintentos de 5 s para EAGAIN en un TX WiFi congestionado y un tiempo de espera de inactividad de 30 s.

Archivos clave:
- `main/modules/socket_client/esp3d_socket_client.h` — clase `ESP3DSocketClient`
- `main/modules/socket_client/esp3d_socket_client.cpp` — tarea RX + máquina de estados

### `ESP3DSocketServer` — `main/modules/socket_server/`

Transporte de servidor TCP WiFi. Acepta hasta dos clientes entrantes simultáneos de estilo telnet. Realiza una autenticación opcional por sesión (`ESP3D_AUTHENTICATION_FEATURE`). Enruta respuestas unicast (por fd de socket) y mensajes broadcast entre los clientes conectados.

Archivos clave:
- `main/modules/socket_server/esp3d_socket_server.h` — `ESP3DSocketServer` + `ESP3DSocketInfos`
- `main/modules/socket_server/esp3d_socket_server.cpp` — bucle de aceptación + despacho RX/TX

### `ESP3DWebsocketClient` — `main/modules/websocket_client/`

Transporte de cliente WebSocket (WS/WSS) WiFi. Construido sobre el componente incorporado `components/esp_websocket_client/` (RFC 6455). Admite un subprotocolo binario `webui-v3` para la compatibilidad con FluidNC. Desacopla el contexto de callback de eventos del IDF de la tarea RX mediante una cola de fragmentos de FreeRTOS (`WsChunk`, 128 bytes por slot, profundidad 24).

Archivos clave:
- `main/modules/websocket_client/esp3d_websocket_client.h` — clase `ESP3DWebsocketClient`
- `main/modules/websocket_client/esp3d_websocket_client.cpp` — manejador de eventos + tarea RX
- `components/esp_websocket_client/esp_websocket_client.c` — transporte WS incorporado

### `ESP3DRenderingClient` — `main/modules/rendering/`

Sumidero interno en el propio proceso. Recibe mensajes de `esp3dCommands` y los entrega directamente a `esp3dGcodeHandler.processCommand()` mediante una tarea de FreeRTOS que sondea a intervalos de 10 ms. Sin endpoint externo: se utiliza para enrutar los comandos GCode despachados localmente en el propio mando CNC.

Archivos clave:
- `main/modules/rendering/esp3d_rendering_client.h` — clase `ESP3DRenderingClient`
- `main/modules/rendering/esp3d_rendering_client.cpp` — tarea de FreeRTOS + despacho

---

## Referencias

### Documentación de arquitectura

- `docs/architecture/connection_management.md` — secuencia de inicialización compartida, códigos de estado `"U"/"T"/"C"/"?"/"A"` y modelo de conexión entre transportes
- `docs/architecture/gcode_host_architecture.md` — integración del host GCode y secuencia de comandos de inicialización consumida por todos los transportes
- `docs/architecture/gcode_host_streaming_flow.md` — control de flujo y mecanismo de límite de comandos en vuelo, relevante para el TX desde los transportes

### Restricciones de funciones y recursos

- `docs/features/feature_resource_matrix.md` — matriz completa de compatibilidad de transportes, modelo de SKU WiFi/CNC, contabilidad de tickets de recursos
- `docs/guides/esp32_memory_constraints.md` — fragmentación del montón (heap), presupuesto de RAM WiFi frente a BT, reglas de asignación

### Archivos fuente clave

| Archivo | Rol |
|---|---|
| `main/core/includes/esp3d_client.h` | Clase base `ESP3DClient` — colas de doble deque, ciclo de vida de los mensajes |
| `main/core/includes/esp3d_commands.h` | `ESP3DCommands` — enruta los mensajes recibidos a los manejadores |
| `main/core/includes/esp3d_settings.h` | `ESP3DSettings` — lecturas de NVS en `begin()` |
| `main/modules/values/esp3d_values.h` | `ESP3DValues` — observables `connection_status` / `server_status` |
| `cmake/sanity_check.cmake` | Aplicación de la exclusión mutua en tiempo de compilación |

## Módulos relacionados

- [rendering](rendering.md)
- [usb_cdc_device](usb_cdc_device.md)


## Documentos de diseño (repositorio)

- [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md)
