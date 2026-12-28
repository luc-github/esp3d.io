---
title: "tools_communication_clients"
---

# tools_communication_clients

## Introducción

El módulo `tools_communication_clients` proporciona **herramientas para desarrolladores en el lado del PC** destinadas a probar, depurar y validar los transportes de comunicación del firmware del Pibot CNC Pendant. Cada herramienta reproduce uno de los canales de transporte del firmware, lo que permite al desarrollador reproducir las secuencias exactas de protocolo que utiliza el mando, sin necesidad de un segundo mando físico ni de una máquina CNC.

Las herramientas se encuentran en el árbol de directorios `tools/` y son **scripts de Python independientes** que se ejecutan en cualquier escritorio o portátil. No se compilan en el firmware; interactúan con el mando o con un controlador CNC a través de USB, Bluetooth, Telnet (TCP) o WebSocket, según la herramienta.

> **Módulo de firmware relacionado:** [Communication_Transports](Communication_Transports.md) — las implementaciones integradas que estas herramientas ponen a prueba.

---

## Descripción general de la arquitectura

```mermaid
graph TB
    subgraph PC ["Estación de trabajo para desarrolladores (herramientas de Python)"]
        direction TB
        SB["serial_bridge.py\nSerialBridge\n(relé bidireccional)"]
        BLE["fluidnc_ble.py\nFluidNcBle\n(cliente BLE GATT)"]
        BTS["fluidnc_bt.py\nFluidNcBt\n(cliente BT SPP)"]
        GBT["grblhal_bt.py\nGrblHalBt\n(cliente BT SPP)"]
        SER["fluidnc_serial.py\nFluidNcSerial\n(cliente UART)"]
        TEL["grblhal_telnet.py\nGrblHalTelnet\n(cliente TCP/Telnet)"]
        WST["ws_transfer_test.py\nWebSocket V1\n(probador de transferencia de archivos)"]
    end

    subgraph FW ["Firmware del mando (ESP32)"]
        direction TB
        ESER["ESP3DSerialClient\nserial/"]
        EBLE["ESP3DBTBleClient\nbt_ble/"]
        EBTS["ESP3DBTSerialClient\nbt_serial/"]
        ESCK["ESP3DSocketClient\nsocket_client/"]
        EWSC["ESP3DWebsocketClient\nwebsocket_client/"]
    end

    subgraph CNC ["Controlador CNC"]
        FNC["FluidNC / grblHAL"]
    end

    SB  <-->|"UART (dos puertos)"| ESER
    SER <-->|"UART"| ESER
    BLE <-->|"BLE GATT FFF0"| EBLE
    BTS <-->|"BT SPP puerto COM"| EBTS
    GBT <-->|"BT SPP puerto COM"| EBTS
    TEL <-->|"TCP:23"| ESCK
    WST <-->|"WebSocket /wsdata\nesp3d-v1"| EWSC

    ESER <-->|"GCode"| FNC
    EBLE <-->|"GCode"| FNC
    EBTS <-->|"GCode"| FNC
    ESCK <-->|"GCode"| FNC
    EWSC <-->|"GCode / archivos"| FNC
```

Cada herramienta se conecta a **un transporte** y utiliza el mismo formato de tramas de protocolo que emplea el firmware, por lo que resultan adecuadas para:

- Validar un transporte tras un cambio de código
- Reproducir manualmente la secuencia de inicio/inicialización del mando CNC
- Capturar tráfico sin procesar para depuración
- Probar la transferencia de archivos binarios (protocolo WebSocket V1)

---

## Submódulos

> **Archivos de documentación de submódulos generados:**
> - [tools_communication_clients_serial_bridge.md](tools_communication_clients_serial_bridge.md) — Serial Bridge
> - [tools_communication_clients_bt_clients.md](tools_communication_clients_bt_clients.md) — Clientes Bluetooth (BLE + BT SPP)
> - [tools_communication_clients_websocket.md](tools_communication_clients_websocket.md) — Prueba de transferencia WebSocket V1

### 1. Serial Bridge — `tools/bridge/serial_bridge.py`

> **Referencia detallada:** [tools_communication_clients_serial_bridge.md](tools_communication_clients_serial_bridge.md)

Un relé serie bidireccional que conecta simultáneamente **dos** puertos serie (USB/UART) y retransmite datos entre ellos en ambas direcciones. Caso de uso principal: insertar un PC entre el mando CNC y el controlador CNC para observar o inyectar tráfico sin modificar el firmware.

| Clase | Responsabilidad |
|---|---|
| `SerialBridge` | Abre dos puertos `pyserial`, genera tres hilos (Port1→Port2, Port2→Port1, teclado) y procesa comandos G-code línea por línea |

Capacidades principales:
- Salida de consola con código de colores (verde = Port1→Port2, azul = Port2→Port1, amarillo = inyección desde el teclado)
- Entrada de teclado interactiva con atajos para cambiar de puerto (`Ctrl+A`/`B`/`S`, o escriba `1`/`2`)
- Comandos de atajo G-code integrados (`status`, `home`, `unlock`, `reset`)
- Multiplataforma (Windows `msvcrt`, Unix `select`)

**Inicio rápido:**
```bash
pip install pyserial
python tools/bridge/serial_bridge.py /dev/ttyUSB0 /dev/ttyUSB1
python tools/bridge/serial_bridge.py --list          # enumerate available ports
```

---

### 2. Clientes Bluetooth — `tools/bt_client/`

> **Referencia detallada:** [tools_communication_clients_bt_clients.md](tools_communication_clients_bt_clients.md)

Tres terminales con GUI de Tkinter que cubren todos los transportes Bluetooth que el firmware admite:

| Script | Clase | Protocolo | Firmware de destino |
|---|---|---|---|
| `fluidnc_ble.py` | `FluidNcBle` | BLE GATT (servicio `0xFFF0`) | `ESP3DBTBleClient` — FluidNC |
| `fluidnc_bt.py` | `FluidNcBt` | BT Classic SPP (puerto COM) | `ESP3DBTSerialClient` — FluidNC |
| `grblhal_bt.py` | `GrblHalBt` | BT Classic SPP (puerto COM) | `ESP3DBTSerialClient` — grblHAL |

Los tres comparten el mismo patrón de interfaz: barra de conexión, registro con desplazamiento (RX/TX/INFO/ERR codificados por color), botones de comandos de un solo byte en tiempo real, una entrada manual de comandos y un remitente hexadecimal sin formato.

El cliente BLE (`FluidNcBle`) además proporciona:
- Escaneo BLE asíncrono mediante `bleak` con ordenación por RSSI y filtrado por UUID de servicio
- Consulta del nombre de dispositivo GATT para dispositivos sin nombre
- Escrituras fragmentadas que tienen en cuenta el MTU (20 bytes, valor predeterminado de BLE)
- Repetición secuenciada del flujo de inicialización que reproduce el comportamiento de arranque del mando

**Inicio rápido:**
```bash
pip install pyserial bleak
python tools/bt_client/fluidnc_ble.py        # BLE
python tools/bt_client/fluidnc_bt.py COM5    # BT SPP — FluidNC
python tools/bt_client/grblhal_bt.py COM5    # BT SPP — grblHAL
```

---

### 3. Cliente serie — `tools/serial_client/fluidnc_serial.py`

Una terminal GUI de Tkinter para observar y reproducir la conexión serie de FluidNC del mando CNC a través de un puerto USB/UART. El UART0 del mando (`GPIO1/GPIO3`) es el mismo puerto que se utiliza para la grabación y aparece como un dispositivo COM estándar en el PC anfitrión.

| Clase | Métodos principales |
|---|---|
| `FluidNcSerial` | `_connect()`, `_recv_loop()`, `_send_raw()`, `_send_text_direct()`, `_send_full_sequence()` |

La interfaz de usuario tiene la misma estructura que los clientes serie BT. Apunta a `ESP3DSerialClient` en el firmware.

**Secuencia de inicio reproducida** (coincide con el arranque del mando):

| Botón | Comando enviado |
|---|---|
| `$I (identificar)` | `$I\n` |
| `$Report/Interval=100` | `$Report/Interval=100\n` |
| `$planner_blocks` | `$planner_blocks\n` |
| `$10=3 (informes completos)` | `$10=3\n` |

**Comandos de un solo byte en tiempo real:** `?`, `!`, `~`, `0x18` (reinicio), `0x85` (cancelación de jog)

**Inicio rápido:**
```bash
pip install pyserial
python tools/serial_client/fluidnc_serial.py /dev/ttyUSB0 115200
```

---

### 4. Cliente Telnet — `tools/telnet_client/grblhal_telnet.py`

Una terminal con GUI de Tkinter que se conecta a un controlador grblHAL mediante un socket TCP sin procesar (puerto 23 de forma predeterminada — telnet). Esto pone a prueba la misma ruta TCP que utiliza el firmware cuando `SOCKET_CLIENT_SERVICE` está activado (`ESP3DSocketClient`).

| Clase | Métodos principales |
|---|---|
| `GrblHalTelnet` | `_connect()`, `_recv_loop()`, `_send_raw()`, `_send_text()`, `_send_hex()` |

**Bytes de tiempo real específicos de grblHAL expuestos:**

| Botón | Byte |
|---|---|
| Informe de estado completo | `0x87` |
| Alternar MPG | `0x8B` |
| Alternar AR | `0x8C` |
| Reinicio suave | `0x18` |
| Pausa de avance / inicio de ciclo / cancelación de jog | `!` / `~` / `0x85` |

**Inicio rápido:**
```bash
python tools/telnet_client/grblhal_telnet.py 192.168.1.100 23
python tools/telnet_client/grblhal_telnet.py 192.168.1.100 23 admin   # ESP3D-X with authentication
```

**Servidor telnet de ESP3D-X (a14):** con la autenticación activada, cada conexión comienza como invitado. Rellene **Password** (usuario o administrador, o indíquelo como tercer argumento) para enviar `[ESP500] pwd=<password>` justo después de conectarse (aparece como `pwd=***` en el registro), o utilice el botón **Login**; **Logout** envía `[ESP500]LOGOUT` (la conexión permanece abierta y vuelve al estado de invitado).

---

### 5. Prueba de transferencia por WebSocket — `tools/websocket/ws_transfer_test.py`

> **Referencia detallada:** [tools_communication_clients_websocket.md](tools_communication_clients_websocket.md)

Herramienta de línea de comandos que implementa la capa completa de transferencia binaria de archivos del **ESP3D WebSocket Protocol V1** en el endpoint `/wsdata` (subprotocolo `esp3d-v1`). Pone a prueba `ESP3DWebsocketClient` y `ESP3DWsDataService`.

| Operación | Subcomando CLI | Descripción |
|---|---|---|
| Probar la compatibilidad binaria | `status` | Enviar `SR` y esperar `RS` — confirma la compatibilidad V1 |
| Listar archivos | `list <path>` | Enviar el comando `[ESP720]`/`[ESP740]` y recibir JSON o texto |
| Subida | `upload <local> <remote_dir>` | `SU → US → UP/PU × N → EU → UE` |
| Descarga | `download <remote_dir> <name>` | `SD → DS → DP/PD × N → ED → DE` |
| Ida y vuelta | `roundtrip <local> <remote_dir>` | Subida + descarga + comparación MD5 |

**Inicio rápido:**
```bash
pip install websockets
python tools/websocket/ws_transfer_test.py --host 192.168.1.100 --port 8282 status
python tools/websocket/ws_transfer_test.py --host 192.168.1.100 --port 8282 list /
python tools/websocket/ws_transfer_test.py --host 192.168.1.100 --port 8282 upload myfile.nc /fs
```

---

## Matriz de comparación de herramientas

| Herramienta | Transporte | GUI | Firmware de destino | Indicador de configuración del firmware |
|---|---|---|---|---|
| `serial_bridge.py` | UART (dos puertos) | CLI | `ESP3DSerialClient` | Disponible siempre |
| `fluidnc_serial.py` | UART (un solo puerto) | Tkinter | `ESP3DSerialClient` | Disponible siempre |
| `fluidnc_ble.py` | BLE GATT `0xFFF0` | Tkinter | `ESP3DBTBleClient` | `BT_BLE_SERVICE` |
| `fluidnc_bt.py` | BT Classic SPP | Tkinter | `ESP3DBTSerialClient` | `BT_SERIAL_SERVICE` |
| `grblhal_bt.py` | BT Classic SPP | Tkinter | `ESP3DBTSerialClient` | `BT_SERIAL_SERVICE` |
| `grblhal_telnet.py` | TCP (Telnet) | Tkinter | `ESP3DSocketClient` | `SOCKET_CLIENT_SERVICE` |
| `ws_transfer_test.py` | WebSocket `/wsdata` | CLI | `ESP3DWebsocketClient` + `ESP3DWsDataService` | `WS_CLIENT_SERVICE` |

> ⚠️ **Exclusión mutua:** El `cmake/sanity_check.cmake` del firmware prohíbe habilitar a la vez `SOCKET_CLIENT_SERVICE` y los servicios WebUI/SSDP. El Bluetooth (BLE/SPP) y el WiFi también son mutuamente excluyentes en placas sin PSRAM. Consulte [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) antes de seleccionar un transporte.

---

## Secuencias de protocolo

### Inicialización de arranque del firmware (clientes serie / BT)

Todos los clientes serie y BT ofrecen un botón «Full sequence» que vuelve a ejecutar el handshake de G-code de arranque del mando CNC:

```mermaid
sequenceDiagram
    participant PC as Cliente de depuración (PC)
    participant FW as Firmware del mando
    participant CNC as Controlador CNC

    FW->>CNC: $I
    CNC-->>FW: Cadena de información del firmware
    FW->>CNC: $Report/Interval=100
    FW->>CNC: $planner_blocks
    FW->>CNC: $10=3

    Note over PC,FW: El cliente de depuración reproduce esta misma secuencia
    PC->>FW: $I\n
    FW->>CNC: (reenviado)
    CNC-->>FW: Información
    FW-->>PC: RX: línea de información
```

### Sonda binaria WebSocket V1 (SR/RS)

```mermaid
sequenceDiagram
    participant PC as ws_transfer_test.py
    participant ESP as ESP WebSocket Server

    PC->>ESP: Conexión WebSocket /wsdata (esp3d-v1)
    ESP-->>PC: Trama TEXT de bienvenida
    PC->>ESP: Trama BINARY [SR][len=0]
    alt Binario admitido
        ESP-->>PC: Trama BINARY [RS][len>=1][status_byte ...]
        Note right of PC: binary_capable = True
    else Sin compatibilidad binaria / tiempo de espera
        Note right of PC: binary_capable = False
    end
```

---

## Dependencias

| Herramienta | Paquetes de Python |
|---|---|
| `serial_bridge.py` | `pyserial` |
| `fluidnc_serial.py` | `pyserial` |
| `fluidnc_bt.py` | `pyserial` |
| `grblhal_bt.py` | `pyserial` |
| `fluidnc_ble.py` | `bleak` |
| `grblhal_telnet.py` | Solo biblioteca estándar (`socket`, `threading`, `tkinter`) |
| `ws_transfer_test.py` | `websockets` |

Todas las herramientas requieren **Python 3.9+** y son multiplataforma (Windows / Linux / macOS).

---

## Estructura de directorios

```
tools/
├── bridge/
│   └── serial_bridge.py          # Bidirectional serial relay
├── bt_client/
│   ├── fluidnc_ble.py            # BLE GATT debug terminal
│   ├── fluidnc_bt.py             # BT Serial debug terminal (FluidNC)
│   └── grblhal_bt.py             # BT Serial debug terminal (grblHAL)
├── serial_client/
│   └── fluidnc_serial.py         # UART debug terminal (FluidNC)
├── telnet_client/
│   └── grblhal_telnet.py         # TCP/Telnet debug terminal (grblHAL)
└── websocket/
    └── ws_transfer_test.py       # WebSocket V1 file transfer tester
```

## Ver también

- [Communication_Transports](Communication_Transports.md) — implementaciones de firmware empleadas por estas herramientas
- [Network_&_Web_Services](Network_and_Web_Services.md) — servidor WebSocket, HTTP y servicios mDNS
- [tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md) — guía general del directorio `tools/` (de `docs/guides/tools.md`)
- [websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md) — referencia del protocolo binario WebSocket V1
- [tools_build_scripts](tools_build_scripts.md) — scripts de automatización de la compilación (módulo hermano)
