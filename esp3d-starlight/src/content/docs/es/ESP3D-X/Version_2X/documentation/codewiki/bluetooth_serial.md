---
title: "Módulo de transporte serie Bluetooth (BT SPP)"
---

# Módulo de transporte serie Bluetooth (BT SPP)

El módulo `bluetooth_serial` implementa un transporte de **Bluetooth Classic Serial Port Profile (SPP)** para el firmware del mando ESP3D. Ofrece un enlace serie inalámbrico hacia el controlador de una máquina CNC (FluidNC, grbl, grblHAL) sin ningún cable, utilizando el mismo pipeline de mensajes que los transportes [Serie](serial_client.md) y [Socket Client](socket_client.md).

> **Puerta de compilación:** el módulo completo se compila únicamente cuando `ESP3D_BT_SERIAL_FEATURE` está definido. Bluetooth y WiFi son excluyentes entre sí en el ESP32 (sin PSRAM); vea [Restricciones de compilación](#restricciones-de-compilación).

---

## Tabla de contenidos

1. [Descripción general de la arquitectura](#descripción-general-de-la-arquitectura)
2. [Estructura de componentes](#estructura-del-componente)
3. [Máquina de estados de conexión](#máquina-de-estados-de-conexión)
4. [Flujo de datos](#flujo-de-datos)
5. [Secuencia de inicialización](#secuencia-de-inicialización)
6. [Lógica de reconexión](#lógica-de-reconexión)
7. [Detección de dispositivos (búsqueda)](#detección-de-dispositivos-búsqueda)
8. [Autenticación y manejo del PIN](#autenticación-y-manejo-del-pin)
9. [Configuración](#configuración)
10. [Ajustes de NVS](#ajustes-de-nvs)
11. [Valores de estado de conexión](#valores-del-estado-de-conexión)
12. [Referencia de la API](#referencia-de-la-api)
13. [Modelo de seguridad entre hilos](#modelo-de-seguridad-entre-hilos)
14. [Restricciones de memoria](#restricciones-de-memoria)
15. [Restricciones de compilación](#restricciones-de-compilación)
16. [Módulos relacionados](#módulos-relacionados)

---

## Descripción general de la arquitectura

El módulo se sitúa en la capa de **transportes de comunicación**, junto a los clientes serie, BLE, USB-serie, socket y WebSocket. Todos los transportes comparten la misma clase base `ESP3DClient` y se alimentan del mismo pipeline de GCode.

```mermaid
graph TD
    subgraph "Plataforma principal"
        CMD["esp3dCommands\n(despachador de comandos)"]
        VAL["esp3dXValues\n(valores observables)"]
        SET["esp3dXSettings\n(ajustes NVS)"]
        GCH["esp3dGcodeHandler\n(protocolo CNC)"]
    end

    subgraph "Transportes de comunicación"
        SER["Serial Client\n(UART)"]
        BTS["ESP3DBTSerialClient\n(BT SPP) ← módulo actual"]
        BLE["BT BLE Client\n(GATT)"]
        SOC["Socket Client\n(WiFi TCP)"]
    end

    subgraph "Pila de Bluetooth (ESP-IDF)"
        GAP["Capa GAP\nesp_bt_gap_*"]
        SPP["Capa SPP\nesp_spp_*"]
        BTC["Controlador BT\nesp_bt_controller_*"]
        BDR["Pila Bluedroid\nesp_bluedroid_*"]
    end

    subgraph "Capa de interfaz de usuario"
        SCN["scan_bt_screen\n(selector de dispositivos)"]
        SET_SCN["settings_list_screen\n(configuración de dirección / PIN)"]
        CON_SCN["connection_status_screen\n(estado en vivo)"]
    end

    BTS -->|"process() / handle()"| CMD
    BTS -->|"set_value(connection_status)"| VAL
    BTS -->|"readString / writeString"| SET
    BTS -->|"getInitCommand()"| GCH

    BTS -->|"esp_bt_gap_register_callback"| GAP
    BTS -->|"esp_spp_enhanced_init\nesp_spp_connect\nesp_spp_write"| SPP
    GAP -->|"Callbacks de GAP"| BTS
    SPP -->|"Callbacks de SPP"| BTS

    SPP --> BTC
    GAP --> BDR
    BTC --> BDR

    SCN -->|"btSerialClient.scan()"| BTS
    SET_SCN -->|"setCurrentAddress/Name"| BTS
    CON_SCN -->|"se suscribe a connection_status"| VAL

    style BTS fill:#4a90d9,color:#fff,stroke:#2c6fad
```

---

## Estructura del componente

```mermaid
classDiagram
    class ESP3DClient {
        <<abstract base>>
        +begin() bool
        +handle()
        +end()
        +flush()
        +process(msg) void
        +addRxData(msg) bool
        +addTxData(msg) bool
        +popRx() ESP3DMessage*
        +popTx() ESP3DMessage*
        +enqueueTxByPriority(msg) bool
        +clearRxQueue() bool
        +clearTxQueue() bool
        +getRxMsgsCount() size_t
        +getTxMsgsCount() size_t
        -_rx_queue deque
        -_tx_queue deque
        -_rx_mutex pthread_mutex_t*
        -_tx_mutex pthread_mutex_t*
    }

    class ESP3DBTSerialClient {
        +begin() bool
        +handle()
        +end()
        +process(msg) void
        +flush()
        +connect() bool
        +disconnect() bool
        +scan(devices) bool
        +isConnected() bool
        +canSendData() bool
        +clearBondedDevices() bool
        +clearTargetDevice() bool
        +setCurrentName(name) bool
        +setCurrentAddress(addr) bool
        +getCurrentName() const char*
        +getCurrentAddress() const char*
        +sppWriteSafe(data, size) esp_err_t
        +resetInitCommand()
        +isReconnectActive() bool
        -_connection_state ConnectionState
        -_spp_handle int
        -_rxBuffer uint8_t*
        -_rxBufferPos size_t
        -_autoconnect bool
        -_reconnect_attempts uint8_t
        -_reconnect_delay_ms uint32_t
        -_init_command_sent bool
        -_auth_failed_ volatile bool
        -_connection_closing volatile bool
        -_connection_mutex pthread_mutex_t
        -_rxbuf_mutex pthread_mutex_t
        -_tx_mutex pthread_mutex_t
        -_rx_mutex pthread_mutex_t
        -sendInitCommand()
        -setConnectionState(state)
        -sppCallback(event, param)
        -esp_bt_gap_cb(event, param)
    }

    class ConnectionState {
        <<enumeration>>
        DISCONNECTED
        CONNECTING
        STABILIZING
        CONNECTED
    }

    class BTDevice {
        +addr esp_bd_addr_t
        +name std::string
        +rssi int8_t
    }

    class esp3d_bt_serial_config_t {
        +spp_channel uint32_t
        +device_name char[32]
        +discoverable bool
        +connectable bool
        +scan_duration uint16_t
        +rx_buffer_size size_t
        +tx_buffer_size size_t
    }

    ESP3DBTSerialClient --|> ESP3DClient : hereda de
    ESP3DBTSerialClient --> ConnectionState : usa
    ESP3DBTSerialClient --> BTDevice : descubre / almacena
    ESP3DBTSerialClient --> esp3d_bt_serial_config_t : configurado por
```

### Archivos principales

| Archivo | Propósito |
|---|---|
| `esp3d_bt_serial_client.h` | Declaración de la clase `ESP3DBTSerialClient` |
| `esp3d_bt_serial_client.cpp` | Implementación completa – ciclo de vida, callbacks GAP/SPP, gestión de colas |
| `esp3d_bt_serial_config.h` | Estructura `esp3d_bt_serial_config_t` + extern `esp3dBTSerialConfig` |
| `esp3d_bt_device.h` | Estructura `BTDevice` (resultado del escaneo: dirección, nombre, RSSI) |

---

## Máquina de estados de conexión

El cliente sigue el enlace a través de cuatro estados. Las transiciones se generan por los callbacks SPP y GAP que llegan en la tarea BTC de Bluedroid.

```mermaid
stateDiagram-v2
    [*] --> DISCONNECTED : begin() / end()

    DISCONNECTED --> CONNECTING : connect() invocado\nDirección válida en NVS

    CONNECTING --> STABILIZING : ESP_SPP_OPEN_EVT con éxito\nhandle = válido
    CONNECTING --> DISCONNECTED : ESP_SPP_OPEN_EVT con error\no ESP_SPP_CLOSE_EVT durante CONNECTING\n(emparejamiento obsoleto eliminado)

    STABILIZING --> CONNECTED : CONNECTION_STABILIZATION_DELAY_MS transcurrido (500 ms)\ncanSendData() activa sendInitCommand()
    STABILIZING --> DISCONNECTED : ESP_SPP_CLOSE_EVT

    CONNECTED --> DISCONNECTED : ESP_SPP_CLOSE_EVT\no error de ESP_SPP_WRITE_EVT (sin conexión)\no error de autenticación (ESP_BT_GAP_AUTH_CMPL_EVT)

    DISCONNECTED --> CONNECTING : Reconexión automática\n(hasta 5 intentos, con retardo exponencial)
```

**Efectos de estado:**

| Transición | Efecto secundario |
|---|---|
| `→ DISCONNECTED` | Cola TX vaciada inmediatamente; `_spp_handle = -1` |
| `→ CONNECTING` | Marcas de tiempo a cero; `connection_status = "T"` |
| `→ STABILIZING` | Se guarda la marca de tiempo de la conexión; `connection_status = "C"` |
| `→ CONNECTED` | Se llama a `sendInitCommand()` (cadena de inicialización del manejador GCode) |
| Fallo de autenticación `→ DISCONNECTED` | `autoconnect = false`; `connection_status = "A"` |

---

## Flujo de datos

### Ruta de recepción (CNC → mando)

```mermaid
sequenceDiagram
    participant CNC as Máquina CNC
    participant SPP as Pila SPP de ESP-IDF<br/>(tarea BTC)
    participant CB as sppCallback()<br/>ESP_SPP_DATA_IND_EVT
    participant BUF as _rxBuffer<br/>(acumulación)
    participant RXQ as Cola RX<br/>(ESP3DClient)
    participant HDL as handle()<br/>(tarea del bucle principal)
    participant CMD as esp3dCommands

    CNC->>SPP: Trama de Bluetooth
    SPP->>CB: callback DATA_IND_EVT
    CB->>BUF: bloqueo de _rxbuf_mutex<br/>añadido byte a byte
    alt carácter final detectado (\n o \r)
        BUF->>RXQ: pushMsgToRxQueue()
        Note over BUF: restablecimiento de _rxBufferPos
    else búfer lleno (desbordamiento)
        BUF->>RXQ: vaciar el búfer parcial en pushMsgToRxQueue()
    end
    CB-->>SPP: desbloquear _rxbuf_mutex

    loop sondeo de handle()
        HDL->>HDL: comprobación de RX_FLUSH_TIMEOUT_MS (1500 ms)<br/>vaciar la línea parcial obsoleta
        HDL->>RXQ: getRxMsgsCount() > 0?
        RXQ-->>HDL: msg
        HDL->>CMD: esp3dCommands.process(msg)
    end
```

> **Política de expulsión de la cola RX:** cuando la cola está llena, se descartan los mensajes más antiguos para hacer sitio; nunca se procesan desde dentro del callback de BTC, lo que evita llamadas reentrantes a la API BT y bloqueos de la pila debidos a comandos `[ESP]` pesados.

### Ruta de transmisión (mando → CNC)

```mermaid
sequenceDiagram
    participant CMD as esp3dCommands<br/>/ host GCode
    participant PROC as process()
    participant TXQ as Cola TX<br/>(ESP3DClient)
    participant HDL as handle()<br/>(tarea del bucle principal)
    participant SPP as sppWriteSafe()<br/>esp_spp_write()
    participant CNC as Máquina CNC

    CMD->>PROC: ESP3DMessage (normal o de alta prioridad)
    PROC->>PROC: ¿canSendData()?
    alt no listo
        PROC->>PROC: deleteMsg() - descartar
    else listo
        PROC->>TXQ: enqueueTxByPriority()<br/>alta prioridad → delante, normal → detrás
    end

    loop handle() bucle principal
        HDL->>HDL: canSendData()?
        HDL->>TXQ: popTx()
        TXQ-->>HDL: msg
        HDL->>SPP: sppWriteSafe(data, size)
        Note over SPP: mantiene _connection_mutex<br/>verifica el estado de forma atómica
        SPP->>CNC: trama Bluetooth SPP
    end
```

---

### Cambios en el transporte a14 (compartidos con los demás clientes)

- **Respuestas propias enviadas al instante.** Un comando recibido en este enlace (`[ESP400]`, `[ESP0]`, `[ESP740]`…) se ejecuta en la tarea que también vacía la cola TX de este cliente, por lo que su respuesta larga, encolada línea tras línea, desbordaba el límite de tamaño de TX y se cortaba. Los mensajes recibidos ahora pasan por `processRxMsg()` (en lugar de `esp3dCommands.process()`), y `process()` llama primero a `sendOwnAnswer()`: una respuesta producida en ese contexto se escribe al instante (después de los mensajes encolados, se mantiene el orden). Los registros y los mensajes de otras tareas mantienen la ruta encolada. La escritura del transporte se ha agrupado en `writeTxMsg()`, compartida por el vaciado TX de `handle()` y esta ruta directa.
- **Admisión con poca memoria.** Cada línea recibida pasa primero por `rxAdmit()`; una línea rechazada se descarta a propósito (se informa como procesada, sin registro de error). Los fallos de asignación en la ruta RX llaman a `esp3d_rx_line_lost()`.
- **Líneas TX perdidas.** Un error de escritura (o una cola TX llena) llama a `esp3d_tx_line_lost()`: en el enlace CNC el `ok` de esa línea nunca llegará (S21), por lo que el host de gcode restablece su flujo y detiene las transmisiones.

Consulte [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md), «Líneas perdidas, desbordamiento de entrada y reinicios», y [esp3d_core.md](esp3d_core.md) (protección de admisión con poca memoria).

---

## Secuencia de inicialización

```mermaid
sequenceDiagram
    participant APP as ESP3DX::begin()
    participant CLI as btSerialClient.begin()
    participant ESP as APIs BT de ESP-IDF
    participant GAP as callback GAP
    participant SPP as callback SPP
    participant GCH as esp3dGcodeHandler

    APP->>CLI: begin()
    CLI->>CLI: configure(esp3dBTSerialConfig)
    CLI->>CLI: malloc(_rxBuffer)
    CLI->>CLI: pthread_mutex_init x4
    CLI->>ESP: esp_bt_controller_mem_release(BLE)<br/>liberar la RAM de BLE - no es necesaria
    CLI->>ESP: esp_bt_controller_init(CLASSIC_BT)
    CLI->>ESP: esp_bt_controller_enable(CLASSIC_BT)
    CLI->>ESP: esp_bluedroid_init_with_cfg(ssp_en=false)
    CLI->>ESP: esp_bluedroid_enable()
    CLI->>ESP: esp_bt_gap_register_callback()
    CLI->>ESP: esp_bt_gap_set_device_name(hostname)
    CLI->>ESP: esp_spp_register_callback()
    CLI->>ESP: esp_spp_enhanced_init(MODE_CB)
    CLI->>CLI: connect() llama a esp_spp_connect()
    Note over CLI: connection_status = 'T'

    ESP-->>SPP: ESP_SPP_OPEN_EVT con éxito
    SPP->>CLI: setConnectionState(STABILIZING)
    Note over CLI: connection_status = 'C'

    Note over CLI: esperar 500 ms en el estado STABILIZING
    CLI->>CLI: canSendData() activa CONNECTED
    CLI->>GCH: getInitCommand()
    CLI->>ESP: esp_spp_write(initCmd)
    Note over CLI: _init_command_sent = true
    GCH->>GCH: resetStartupCommandsSent()
```

---

## Lógica de reconexión

El módulo implementa una estrategia de reconexión con **back-off exponencial**, impulsada íntegramente por el sondeo de `handle()`: no hay ninguna tarea de reconexión en segundo plano.

```mermaid
flowchart TD
    A([Se llamó al manejador]) --> B{_started?}
    B -- No --> Z([return])
    B -- Sí --> C{canSendData?}
    C -- Sí --> D[Procesar las colas RX y TX]
    D --> E{_autoconnect?}
    C -- No --> E

    E -- No --> Z
    E -- Sí --> F{state == DISCONNECTED?}
    F -- No --> Z
    F -- Sí --> G{_reconnect_active?}

    G -- No --> H[Inicio: intentos=0<br/>retardo=5000 ms<br/>registrar la marca de tiempo]
    H --> I{¿intentos menores de 5<br/>Y ha transcurrido el retardo?}
    G -- Sí --> I

    I -- No --> Z
    I -- Sí --> J["connect()<br/>intentos++<br/>retardo × 2"]
    J --> K{¿intentos >= 5?}
    K -- No --> Z
    K -- Sí --> L[Restablecer contadores<br/>autoconnect = false<br/>connection_status = '?']
    L --> Z
```

**Calendario de back-off:**

| Intento | Retardo antes del intento |
|---|---|
| 1 | 5 s |
| 2 | 10 s |
| 3 | 20 s |
| 4 | 40 s |
| 5 | 80 s |
| — | Reconexión automática desactivada, `connection_status = "?"` |

> `_autoconnect` queda desactivado de forma permanente tras un **fallo de autenticación** (`ESP_BT_GAP_AUTH_CMPL_EVT` distinto de éxito). El usuario debe reconfigurar el PIN e iniciar manualmente una nueva conexión.

---

## Detección de dispositivos (búsqueda)

El método `scan()` es llamado por la pantalla de interfaz [`scan_bt_screen`](UI_Framework_and_Screens.md). Es **bloqueante** durante toda la duración de la consulta (duración del escaneo + 10 s de margen de seguridad).

```mermaid
sequenceDiagram
    participant UI as scan_bt_screen<br/>bt_scan_task
    participant CLI as btSerialClient.scan()
    participant GAP as esp_bt_gap_*
    participant CB as esp_bt_gap_callback

    UI->>CLI: scan(devices)
    CLI->>CLI: vaciar discovered_devices
    CLI->>GAP: esp_bt_gap_register_callback()
    CLI->>GAP: esp_bt_gap_start_discovery(GENERAL_INQUIRY, duration)

    loop Hasta scan_completed o tiempo de espera
        CLI->>CLI: esperar 100 ms
        GAP-->>CB: DISC_RES_EVT (dispositivo encontrado)
        CB->>CB: analizar EIR para obtener el nombre y el RSSI
        CB->>CB: actualizar o añadir a discovered_devices[]
        alt nombre no presente en EIR
            CB->>GAP: esp_bt_gap_read_remote_name()
            GAP-->>CB: READ_REMOTE_NAME_EVT
            CB->>CB: actualizar el nombre en discovered_devices[]
        end
        GAP-->>CB: DISC_STATE_CHANGED_EVT STOPPED
        CB->>CLI: _scan_completed = true
    end

    CLI-->>UI: dispositivos mediante semántica de movimiento
```

**Deduplicación de los resultados de escaneo:** los dispositivos se emparejan por `esp_bd_addr_t`. Los informes duplicados actualizan el nombre y el RSSI de la entrada existente. La lista está limitada a `ESP3D_BT_MAX_SCAN_RESULTS` entradas.

---

## Autenticación y manejo del PIN

El módulo utiliza **autenticación antigua basada en PIN** (SSP deshabilitado: `ssp_en = false` en la configuración de Bluedroid):

```mermaid
sequenceDiagram
    participant BT as Controlador BT
    participant GAP as esp_bt_gap_callback
    participant NVS as esp3dXSettings

    BT->>GAP: ESP_BT_GAP_PIN_REQ_EVT
    GAP->>NVS: readString(esp3d_btserial_pin)
    alt PIN vacío o sin establecer
        NVS-->>GAP: cadena vacía
        GAP->>GAP: valor predeterminado "1234"
    else PIN configurado
        NVS-->>GAP: cadena de PIN configurada
    end
    GAP->>BT: esp_bt_gap_pin_reply(bda, true, len, pin_code)

    BT->>GAP: ESP_BT_GAP_AUTH_CMPL_EVT
    alt éxito
        GAP->>GAP: registrar el éxito de la autenticación
    else fallo
        GAP->>GAP: _auth_failed_ = true<br/>_autoconnect = false<br/>connection_status = "A"
        GAP->>GAP: setConnectionState(DISCONNECTED)
    end
```

> **Carrera entre fallo de autenticación / CLOSE_EVT:** `_auth_failed_` es un `volatile bool` escrito por la tarea GAP antes de que se dispare `ESP_SPP_CLOSE_EVT` en la tarea BTC. `sppCallback()` lo lee para suprimir la actualización de estado `"?"` duplicada y para omitir el borrado del vínculo cuando el fallo de autenticación ya fue gestionado.

---

## Configuración

El módulo se configura mediante la estructura `esp3d_bt_serial_config_t`. La instancia predeterminada específica de la placa `esp3dBTSerialConfig` se define en el `bt_services_def.h` de la placa.

```c
typedef struct {
    uint32_t spp_channel;      // SPP channel number (typically 1)
    char     device_name[32];  // Pendant's own BT name (overridden by NVS hostname at begin())
    bool     discoverable;     // Whether the pendant is visible to other devices
    bool     connectable;      // Whether the pendant accepts incoming connections
    uint16_t scan_duration;    // Inquiry scan length in seconds
    size_t   rx_buffer_size;   // Line accumulation buffer in bytes
    size_t   tx_buffer_size;   // TX buffer size in bytes (reference only)
} esp3d_bt_serial_config_t;
```

**Sobrescrituras en tiempo de ejecución aplicadas en `begin()`:**
- `device_name` se sobrescribe con el ajuste NVS `esp3d_hostname` (p. ej., `"PibotCNC"`).
- `rx_buffer_size` determina la asignación en el heap para `_rxBuffer`; el máximo de la cola RX está fijado a 4096 bytes mediante `setRxMaxSize(4096)`.

---

## Ajustes de NVS

El módulo lee y escribe los siguientes ajustes respaldados por NVS mediante [`ESP3DSettings`](Core_Platform_and_Infrastructure.md):

| Índice del ajuste | Propósito | Leído por | Escrito por |
|---|---|---|---|
| `esp3d_btserial_address` | MAC del dispositivo de destino (`"AA:BB:CC:DD:EE:FF"`) | `connect()` | `setCurrentAddress()` |
| `esp3d_btserial_name` | Nombre amigable del dispositivo de destino | `connect()` | `setCurrentName()`, `clearTargetDevice()` |
| `esp3d_btserial_pin` | Código PIN para la autenticación | `esp_bt_gap_cb()` PIN_REQ_EVT | Pantalla de ajustes de la interfaz |
| `esp3d_hostname` | Nombre Bluetooth anunciado del propio mando CNC | `begin()` | — |

El análisis de la dirección MAC admite tres formatos: `AA:BB:CC:DD:EE:FF`, `AA-BB-CC-DD-EE-FF` y `AABBCCDDEEFF`.

---

## Valores del estado de conexión

El módulo establece `ESP3DValuesIndex::connection_status` mediante `esp3dXValues.set_value()`. Estos valores los consumen la [`connection_status_screen`](UI_Framework_and_Screens.md) de la interfaz y el `ConnectionStatusComponent`.

| Valor | Significado |
|---|---|
| `"T"` | **Intentando** – conexión SPP iniciada (`connect()` llamado o `SPP_CL_INIT_EVT`) |
| `"C"` | **Conectado** – enlace SPP abierto (`ESP_SPP_OPEN_EVT` con éxito) |
| `"?"` | **Desconectado** – enlace perdido (`ESP_SPP_CLOSE_EVT`) o máximo de reconexiones agotado |
| `"A"` | **Autenticación fallida** – PIN incorrecto (`ESP_BT_GAP_AUTH_CMPL_EVT` con error) |

`server_status` (se establece en `"?"` al desconectar y después en `"C"` desde el manejador de GCode cuando se confirma el comando de inicialización) sigue el mismo modelo que los transportes serie y socket — consulte [`CNC_Firmware_Integration`](CNC_Firmware_Integration.md).

---

## Referencia de la API

### Ciclo de vida

| Método | Descripción |
|---|---|
| `begin()` | Inicializa la pila BT (controlador → Bluedroid → GAP → SPP), asigna búferes e inicia la conexión. Devuelve `false` si falla cualquier inicialización de la pila. |
| `handle()` | Vacía las colas RX/TX, envía las líneas parciales al expirar el tiempo de espera y controla la máquina de estados de reconexión. Debe llamarse con frecuencia desde la tarea del bucle principal. |
| `end()` | Apagado ordenado: desinicializa SPP → Bluedroid → controlador BT y después destruye los mutex y libera `_rxBuffer`. Es seguro llamarlo aunque no se haya iniciado. |
| `flush()` | No hace nada (obsoleto). TX se controla completamente desde `handle()`. |

### Control de conexión

| Método | Descripción |
|---|---|
| `connect()` | Lee la dirección MAC de NVS y llama a `esp_spp_connect()`. Desconecta primero si ya está conectado. |
| `disconnect()` | Desactiva la reconexión automática y llama a `esp_spp_disconnect()`. |
| `isConnected()` | Devuelve `true` si `_spp_handle != -1` (manejador asignado por `ESP_SPP_OPEN_EVT`). |
| `canSendData()` | Comprobación segura para hilos: devuelve `true` solo en CONNECTED, o cuando ha transcurrido el retardo de STABILIZING. Activa la transición a CONNECTED cuando pasa el retardo. |
| `clearTargetDevice()` | Borra la dirección y el nombre en NVS y desactiva la reconexión automática. Se usa en la acción de ajustes "Olvidar host BT". |
| `clearBondedDevices()` | Elimina todos los dispositivos vinculados de la lista de vínculos del controlador BT. Se llama automáticamente al recibir CLOSE sin OPEN estando en CONNECTING (recuperación de un vínculo obsoleto). |

### Detección de dispositivos

| Método | Descripción |
|---|---|
| `scan(devices)` | Búsqueda de inquiry bloqueante. Rellena el vector `devices` con entradas `BTDevice`. Devuelve `false` si se agota el tiempo de espera o hay un error de la pila. |
| `getScanMaxDuration()` | Devuelve el tiempo de espera total en ms para `scan()`: `(scan_duration + 10) * 1000`. |

### Gestión de mensajes

| Método | Descripción |
|---|---|
| `process(msg)` | Punto de entrada desde `esp3dCommands`. Comprueba `canSendData()` y lo pone en la cola TX con prioridad. Descarta el mensaje si no está listo. |
| `pushMsgToRxQueue(buf, size)` | Empaqueta un búfer sin procesar en un `ESP3DMessage` y lo pone en la cola RX. Descarta las entradas más antiguas en caso de desbordamiento. |
| `isEndChar(ch)` | Devuelve `true` para `'\n'` o `'\r'`: detección del terminador de línea para el encuadre de mensajes. |

### Utilidades

| Método | Descripción |
|---|---|
| `bda2str(bda, str, size)` | Convierte una dirección BT binaria en una cadena `"XX:XX:XX:XX:XX:XX"`. |
| `str2bda(str, bda)` | Analiza una cadena MAC (formatos con dos puntos, con guion o hexadecimal sin separadores) y la convierte en un `esp_bd_addr_t` binario. |
| `rssi_to_percentage(rssi)` | Convierte el RSSI en dBm (−100 a −30) en una intensidad de señal del 0 al 100 %. |
| `setCurrentName(name)` | Guarda el nombre amigable en NVS y actualiza `_current_name`. |
| `setCurrentAddress(addr)` | Guarda la dirección MAC en NVS y actualiza `_current_address`. |

---

## Modelo de seguridad entre hilos

El módulo se ejecuta a la vez en dos contextos de ejecución:

| Contexto | Se ejecuta en | Accede a |
|---|---|---|
| **Tarea del bucle principal** | `handle()`, `process()` | Colas TX/RX, estado de reconexión, vaciado de `_rxBuffer` |
| **Tarea BTC de Bluedroid** | Callbacks de GAP y SPP | `_spp_handle`, `_rxBuffer`, `_connection_state`, colas |

Cuatro mutex de pthread coordinan el acceso concurrente:

```mermaid
graph LR
    subgraph Mutex
        TXM["_tx_mutex\ncola TX de la clase base"]
        RXM["_rx_mutex\ncola RX de la clase base"]
        CNX["_connection_mutex\n_spp_handle, _connection_state\n_connection_closing, marcas de tiempo"]
        RXB["_rxbuf_mutex\n_rxBuffer y _rxBufferPos\nsolo acumulación"]
    end

    subgraph "Tarea del bucle principal"
        HDL["handle()"]
        SND["sppWriteSafe()"]
    end

    subgraph "Tarea BTC (callbacks)"
        SPP_CB["sppCallback()"]
        GAP_CB["esp_bt_gap_cb()"]
    end

    HDL --- TXM
    HDL --- RXM
    HDL --- RXB
    SND --- CNX
    SPP_CB --- CNX
    SPP_CB --- RXB
    GAP_CB --- CNX
```

> **Orden de apagado (`end()`):** la pila BT (`esp_spp_deinit()` → `esp_bluedroid_disable()` → `esp_bt_controller_deinit()`) se destruye **antes** de que se destruyan los mutex y se libere `_rxBuffer`. Esto evita que los callbacks en curso escriban en memoria liberada, en sustitución de la anterior espera ciega de 1000 ms que ni detenía los callbacks ni esperaba su finalización.

---

## Restricciones de memoria

> Este módulo se ejecuta en un **ESP32 con memoria limitada** con aproximadamente **10 KB de heap utilizable** en modo Bluetooth.

| Recurso | Tamaño / Notas |
|---|---|
| `_rxBuffer` | `rx_buffer_size` bytes — asignado en el heap en `begin()`, liberado en `end()` |
| Máximo de la cola RX | 4096 bytes, definido mediante `setRxMaxSize(4096)` |
| `discovered_devices` | `std::vector<BTDevice>`, limitado a `ESP3D_BT_MAX_SCAN_RESULTS`; liberado tras el escaneo mediante semántica de movimiento y `shrink_to_fit()` |
| Búfer de la lista de vinculaciones | `malloc(sizeof(esp_bd_addr_t) * N)` temporal en `clearBondedDevices()`, liberado inmediatamente después de su uso |
| Recuperación de memoria BLE | `esp_bt_controller_mem_release(ESP_BT_MODE_BLE)` en `begin()` recupera aproximadamente 60 KB |

**Patrón de guarda de asignación (impuesto en todo el módulo):**
```c
uint8_t* buf = (uint8_t*)malloc(size);
if (!buf) {
    esp3d_log_e("alloc failed (free=%u largest=%u)",
                heap_caps_get_free_size(MALLOC_CAP_INTERNAL),
                heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL));
    return false;
}
```

Consulte [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) para conocer el procedimiento general frente a la fragmentación.

---

## Restricciones de compilación

```mermaid
graph TD
    F1["ESP3D_BT_SERIAL_FEATURE ON"]
    F2["ESP3D_BT_BLE_FEATURE ON"]
    F3["ESP3D_WIFI_FEATURE ON"]
    F4["SOCKET_CLIENT_SERVICE ON"]

    F1 -- "mutuamente excluyentes\nsin radio compartida de PSRAM" --> F3
    F2 -- "mutuamente excluyentes\nsin radio compartida de PSRAM" --> F3
    F1 -- "mutuamente excluyentes\nambos requieren radio BT" --> F2
    F4 -- "mutuamente excluyentes\nse requiere WiFi para TCP" --> F1

    style F1 fill:#4a90d9,color:#fff
    style F3 fill:#e07040,color:#fff
    style F2 fill:#888,color:#fff
    style F4 fill:#888,color:#fff
```

- **BT Serial + WiFi:** no pueden estar activos simultáneamente en el ESP32 estándar (sin PSRAM). Impuesto por `cmake/sanity_check.cmake`.
- **BT Serial + BT BLE:** solo un modo BT puede estar activo a la vez. La memoria de BLE se libera explícitamente en `begin()` mediante `esp_bt_controller_mem_release(ESP_BT_MODE_BLE)`.
- **BT Serial + Socket Client:** Socket Client requiere WiFi, lo cual es incompatible con BT.
- **Memoria recuperada en `begin()`:** liberar la RAM del modo BLE es el requisito previo que permite que la pila BT Classic quepa en la DRAM disponible.

Consulte [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) para ver la matriz completa de compatibilidad de funcionalidades y la contabilidad de tickets de recursos.

---

## Módulos relacionados

| Módulo | Relación |
|---|---|
| [`serial_client`](serial_client.md) | Transporte UART hermano — misma base `ESP3DClient`, mismo modelo de cola y de comando de inicialización |
| [`bluetooth_ble`](bluetooth_ble.md) | Transporte BLE/GATT hermano — mutuamente exclusivo con este módulo en tiempo de compilación |
| [`socket_client`](socket_client.md) | Transporte TCP WiFi hermano — mutuamente exclusivo con este módulo en tiempo de compilación |
| [`Core_Platform_&_Infrastructure`](Core_Platform_and_Infrastructure.md) | Clase base `ESP3DClient`, `ESP3DMessage`, `ESP3DSettings`, `ESP3DValues` |
| [`CNC_Firmware_Integration`](CNC_Firmware_Integration.md) | `esp3dGcodeHandler.getInitCommand()` y `resetStartupCommandsSent()` utilizados por `sendInitCommand()` |
| [`UI_Framework_&_Screens`](UI_Framework_and_Screens.md) | `scan_bt_screen` (selector de dispositivos), `settings_list_screen` (PIN/dirección), `connection_status_screen` (estado en tiempo real) |
| [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) | Compromisos de recursos entre BT y WiFi y combinaciones de feature flags |
| [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Orientación sobre la fragmentación del heap para el modo BT (~10 KB de heap disponible) |
| [`docs/architecture/connection_management.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | Secuencia de inicialización compartida y modelo de estado `"U"/"T"/"C"/"?"` en todos los transportes |
