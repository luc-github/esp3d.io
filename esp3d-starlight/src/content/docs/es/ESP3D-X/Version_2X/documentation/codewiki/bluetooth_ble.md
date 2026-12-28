---
title: "Módulo Bluetooth BLE (`bluetooth_ble`)"
---

# Módulo Bluetooth BLE (`bluetooth_ble`)

El módulo `bluetooth_ble` proporciona un transporte **BLE GATT Client** para el mando CNC de ESP32. Permite que el mando se comunique con controladores CNC (p. ej., BTT SKR Pico) mediante Bluetooth Low Energy, usando un protocolo UART-over-BLE. Esta es una de las cuatro opciones de transporte independientes, junto con Serie, BT Serie (SPP) y Socket Client; consulte [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) para conocer el modelo de conexión compartido.

> ⚠️ **Restricción de hardware:** Bluetooth y WiFi son mutuamente excluyentes en las placas compatibles (sin PSRAM). Solo puede estar activo un transporte de radio a la vez. Consulte `cmake/sanity_check.cmake`.

---

## 1. Descripción general del módulo

| Propiedad | Valor |
|---|---|
| **Ruta de origen** | `main/modules/bt_ble/` |
| **Guarda de función** | `ESP3D_BT_BLE_FEATURE` |
| **Rol** | Cliente GATT (lado del mando CNC), se conecta a un servidor BLE de CNC remoto |
| **Protocolo** | UART-over-BLE mediante el UUID de servicio `0xFFF0` |
| **Enum de modo de radio** | `ESP3DRadioMode::bluetooth_ble` (= 5) |
| **Singleton global** | `btBleClient` (`ESP3DBTBleClient`) |
| **Límite de escaneo** | `ESP3D_BT_MAX_SCAN_RESULTS` = 20 dispositivos |
| **MTU predeterminado** | 247 bytes (máximo del módulo BTT) |

### Archivos de origen

| Archivo | Responsabilidad |
|---|---|
| `esp3d_bt_ble_client.h` | Declaración de la clase `ESP3DBTBleClient`, API pública |
| `esp3d_bt_ble_client.cpp` | Callbacks de GAP/GATTC, ciclo de vida, ruta de datos TX/RX |
| `esp3d_bt_ble_config.h` | Estructura de configuración `esp3d_bt_ble_config_t` |
| `boards/*/components/bsp/bt_ble_def.h` | Instancia de configuración predeterminada específica de la placa |

---

## 2. Arquitectura

### 2.1 Jerarquía de clases y contexto

```mermaid
classDiagram
    class ESP3DClient {
        +begin()
        +handle()
        +end()
        +flush()
        +process(msg)
        +addRxData(msg)
        +addTxData(msg)
        +popRx() ESP3DMessage
        +popTx() ESP3DMessage
        +clearRxQueue()
        +clearTxQueue()
        +enqueueTxByPriority(msg)
        -_rx_queue deque
        -_tx_queue deque
        -_rx_mutex pthread_mutex_t*
        -_tx_mutex pthread_mutex_t*
    }

    class ESP3DBTBleClient {
        +begin() bool
        +handle()
        +end()
        +process(msg)
        +scan(devices) bool
        +connect() bool
        +disconnect() bool
        +isConnected() bool
        +canSendData() bool
        +clearTargetDevice() bool
        +clearBondedDevices() bool
        +pushMsgToRxQueue(msg, size) bool
        +esp_ble_gap_cb(event, param)
        +esp_ble_gattc_cb(event, gattc_if, param)
        -_config esp3d_bt_ble_config_t*
        -_gattc_if esp_gatt_if_t
        -_conn_id uint16_t
        -_mtu uint16_t
        -_uart_ready bool
        -_rxBuffer uint8_t*
        -_rxbuf_mutex pthread_mutex_t
        -_autoconnect bool
        -_reconnect_attempts uint8_t
        -_init_command_sent bool
    }

    class esp3d_bt_ble_config_t {
        +device_name char[32]
        +scan_duration uint16_t
        +rx_buffer_size size_t
        +tx_buffer_size size_t
        +mtu uint16_t
        +service_uuid esp_bt_uuid_t
        +char_uuid esp_bt_uuid_t
    }

    class BTDevice {
        +addr esp_bd_addr_t
        +name string
        +rssi int8_t
    }

    ESP3DClient <|-- ESP3DBTBleClient
    ESP3DBTBleClient --> esp3d_bt_ble_config_t : usa
    ESP3DBTBleClient --> BTDevice : descubre mediante scan()
```

### 2.2 Integración del sistema

```mermaid
graph TD
    MAIN["main.cpp\nESP3DX::begin()"]
    NET["ESP3DNetwork\n(startBtBleMode / stopBtBleMode)"]
    BLE["ESP3DBTBleClient\n(btBleClient)"]
    STACK["Stack Bluedroid de ESP-IDF\n(Controlador BT + GAP + GATTC)"]
    CNC["Controlador CNC remoto\n(BTT SKR Pico / servidor UART BLE\nUUID 0xFFF0)"]
    CMD["esp3dCommands.process()"]
    VALUES["ESP3DValues\n(connection_status, server_status)"]
    SETTINGS["ESP3DSettings / NVS\n(btble_address, btble_name, btble_passkey)"]
    GCODE["ESP3DGCodeHandlerService\n(getInitCommand)"]
    UI_SCAN["scan_bt_screen\n(UI de detección de dispositivos BLE)"]
    UI_SET["settings_list_screen\n(Olvidar host BT)"]

    MAIN --> NET
    NET --> BLE
    BLE --> STACK
    STACK <-->|"GAP / GATTC eventos"| BLE
    STACK <-->|"BLE RF"| CNC
    BLE -->|"popRx → process"| CMD
    BLE -->|"set_value"| VALUES
    BLE <-->|"readString / writeString"| SETTINGS
    BLE -->|"getInitCommand"| GCODE
    UI_SCAN -->|"btBleClient.scan()"| BLE
    UI_SET -->|"disconnect / clearTargetDevice\nclearBondedDevices"| BLE
```

---

## 3. Ciclo de vida

### 3.1 Secuencia de inicio

```mermaid
sequenceDiagram
    participant NET as ESP3DNetwork
    participant BLE as ESP3DBTBleClient
    participant STACK as Pila Bluedroid
    participant CNC as Servidor BLE de CNC

    NET->>BLE: begin()
    BLE->>BLE: configure(&esp3dBTBleConfig)
    BLE->>BLE: malloc(_rxBuffer, 1024 bytes)
    BLE->>BLE: pthread_mutex_init (tx, rx, rxbuf)
    BLE->>STACK: esp_bt_controller_mem_release(CLASSIC_BT)
    BLE->>STACK: esp_bt_controller_init(modo BLE)
    BLE->>STACK: esp_bt_controller_enable(BLE)
    BLE->>STACK: esp_bluedroid_init()
    BLE->>STACK: esp_bluedroid_enable()
    BLE->>STACK: esp_ble_gap_set_security_param(...) x6
    BLE->>STACK: esp_ble_gatt_set_local_mtu(247)
    BLE->>STACK: esp_ble_gap_register_callback()
    BLE->>STACK: esp_ble_gattc_register_callback()
    BLE->>STACK: esp_ble_gattc_app_register(0)
    STACK-->>BLE: ESP_GATTC_REG_EVT → _gattc_if guardado
    BLE->>BLE: clearBondedDevices()
    BLE->>BLE: connect()
    BLE->>STACK: esp_ble_gattc_open(_gattc_if, addr, PUBLIC, true)
    BLE->>VALUES: set_value(connection_status, "T")
    STACK->>CNC: Solicitud de conexión BLE
    CNC-->>STACK: Respuesta de conexión BLE
    STACK-->>BLE: ESP_GATTC_OPEN_EVT (estado OK)
    BLE->>STACK: esp_ble_gattc_send_mtu_req()
    STACK-->>BLE: ESP_GATTC_CFG_MTU_EVT → _mtu guardado
    BLE->>STACK: esp_ble_gattc_search_service(NULL)
    STACK-->>BLE: ESP_GATTC_SEARCH_RES_EVT (UUID 0xFFF0 encontrada)
    BLE->>BLE: _service_start/end_handle guardado
    STACK-->>BLE: ESP_GATTC_SEARCH_CMPL_EVT
    BLE->>BLE: _tx_char_handle = start+2, _rx_char_handle = start+4
    BLE->>STACK: esp_ble_gattc_register_for_notify(_rx_char_handle)
    STACK-->>BLE: ESP_GATTC_REG_FOR_NOTIFY_EVT
    BLE->>STACK: esp_ble_gattc_write_char_descr(CCCD, notify_en=1)
    STACK-->>BLE: ESP_GATTC_WRITE_DESCR_EVT (OK)
    BLE->>BLE: _uart_ready = true
    BLE->>VALUES: set_value(connection_status, "C")
    BLE->>BLE: sendInitCommand()
```

### 3.2 Secuencia de apagado

```mermaid
sequenceDiagram
    participant NET as ESP3DNetwork
    participant BLE as ESP3DBTBleClient
    participant STACK as Pila Bluedroid

    NET->>BLE: end()
    BLE->>BLE: flush(), clearRxQueue(), clearTxQueue()
    BLE->>STACK: esp_ble_gattc_app_unregister(_gattc_if)
    BLE->>STACK: esp_bluedroid_disable()
    BLE->>STACK: esp_bluedroid_deinit()
    BLE->>STACK: esp_bt_controller_disable()
    BLE->>STACK: esp_bt_controller_deinit()
    Note over BLE,STACK: La pila se ha detenido por completo: ya no pueden ejecutarse más callbacks
    BLE->>BLE: pthread_mutex_destroy (tx, rx)
    BLE->>BLE: setTxMutex(NULL), setRxMutex(NULL)
    BLE->>BLE: free(_rxBuffer)
```

> **Nota de diseño:** La pila Bluedroid se apaga *antes* de destruir los mutex. Esto evita una condición de carrera en la que un `ESP_GATTC_NOTIFY_EVT` en curso (que escribe en `_rxBuffer` y bloquea `_rxbuf_mutex` en la tarea BTC) compite con la destrucción de los mutex en la tarea de red.

---

## 4. Máquina de estados de conexión

Todos los transportes comparten el mismo modelo de conexión de cinco estados. Consulte [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) para la descripción completa entre transportes.

```mermaid
stateDiagram-v2
    [*] --> U : módulo no iniciado
    U --> T : connect() llamado, dirección válida
    T --> C : configuración GATT completada\n(OPEN + MTU + descubrimiento + escritura de CCCD)
    T --> QM : OPEN_EVT falló
    C --> QM : DISCONNECT_EVT o CLOSE_EVT\n(enlace perdido)
    C --> A : AUTH_CMPL_EVT falló\n(clave incorrecta)
    A --> [*] : autoconexión deshabilitada\nse requiere un nuevo emparejamiento manual
    QM --> T : intento de reconexión automática\nretardo exponencial (hasta 5 intentos)
    QM --> [*] : reintentos máximos agotados\nautoconexión deshabilitada

    note right of C
        _uart_ready = true
        sendInitCommand() activado
    end note

    note right of A
        _conn_id = 0xFFFF
        _autoconnect = false
        el estado permanece en A, NO se sobrescribe con QM
    end note
```

### Valores de estado (`ESP3DValuesIndex::connection_status`)

| Valor | Significado | Establecido por |
|---|---|---|
| `"U"` | Desconocido / no iniciado | — |
| `"T"` | Intentando — `connect()` iniciado | `connect()` |
| `"C"` | Conectado — GATT completamente listo, notificaciones activas | `WRITE_DESCR_EVT` (éxito) |
| `"?"` | Desconectado o conexión fallida | fallo de `OPEN_EVT`, `CLOSE/DISCONNECT_EVT`, reintentos máximos |
| `"A"` | Autenticación fallida (clave incorrecta) | fallo de `AUTH_CMPL_EVT` |

---

## 5. Disposición del servicio GATT

El módulo está orientado a un servicio UART sobre BLE que sigue la convención utilizada por los módulos CNC de BTT:

```mermaid
graph LR
    subgraph "BLE GATT Server (Lado del controlador CNC)"
        SVC["Servicio: 0xFFF0\nServicio UART"]
        TX["Característica 0xFFF2\nTX desde el mando\nhandle = start+2\nWrite No Response"]
        RX["Característica 0xFFF1\nRX hacia el mando\nhandle = start+4\nNotify"]
        CCCD["Descriptor CCCD\nhandle = start+5\nHabilitar notificaciones: 0x0001"]
    end

    SVC --> TX
    SVC --> RX
    RX --> CCCD
```

> **Nota sobre la asignación de handles:** los handles de TX y RX se estiman como `_service_start_handle + 2` y `_service_start_handle + 4` a partir del resultado del descubrimiento del servicio (`SEARCH_RES_EVT`). Esto coincide con la disposición estándar del servicio UART del módulo BTT y evita un recorrido completo de descubrimiento por característica.

---

## 6. Flujo de datos

### 6.1 Ruta de transmisión (mando CNC → CNC)

```mermaid
flowchart LR
    CMD["esp3dCommands\nComando GCode o ESP3D"]
    PROC["btBleClient.process(msg)"]
    TXQUEUE["Cola TX\nDeque con prioridad"]
    HANDLE["btBleClient.handle()\nbucle de tarea de red"]
    CHUNK["Fragmentar por MTU-3\nmáxima carga útil = MTU - 3 bytes"]
    GATTC["esp_ble_gattc_write_char()\nWRITE_NO_RSP"]
    CNC["Controlador CNC"]

    CMD --> PROC
    PROC -->|"enqueueTxByPriority"| TXQUEUE
    TXQUEUE --> HANDLE
    HANDLE --> CHUNK
    CHUNK --> GATTC
    GATTC -->|"BLE RF"| CNC
```

- Los mensajes se fragmentan en trozos de `_mtu - 3` bytes (la sobrecarga del protocolo ATT = 3 bytes).
- Se inserta un retardo `ESP3D_MINIMAL_WAIT` entre trozos consecutivos para evitar el desbordamiento del búfer del receptor.
- Si `canSendData()` devuelve false (configuración GATT no completa), el mensaje se descarta con un aviso en el registro.

### 6.2 Ruta de recepción (CNC → mando)

```mermaid
flowchart LR
    CNC["Controlador CNC"]
    NOTIFY["ESP_GATTC_NOTIFY_EVT\nTarea BTC de Bluedroid"]
    ACCUM["Búfer de acumulación\n_rxBuffer 1024 bytes\nprotegido por _rxbuf_mutex"]
    LINEDET["Detección del carácter final\nsalto de línea o retorno de carro"]
    RXQUEUE["Cola RX\nESP3DMessage*"]
    HANDLE["btBleClient.handle()\ntarea de red"]
    FLUSH["Temporizador de vaciado RX\n1500 ms de inactividad"]
    CMDS["processRxMsg(msg)"]

    CNC -->|"Paquete de notificación BLE"| NOTIFY
    NOTIFY -->|"bloquear _rxbuf_mutex"| ACCUM
    ACCUM --> LINEDET
    LINEDET -->|"línea completa"| RXQUEUE
    HANDLE -->|"popRx"| RXQUEUE
    FLUSH -->|"línea incompleta tras 1500 ms"| RXQUEUE
    RXQUEUE --> CMDS
```

**Política de desbordamiento del búfer:** Si el búfer de acumulación de 1024 bytes se llena antes de que llegue un terminador de línea, el búfer se vacía inmediatamente (misma política que el cliente serie). Si la cola de mensajes RX está llena, se expulsa el mensaje encolado más antiguo para hacer sitio. La expulsión se ejecuta en la tarea BTC, así que solo descarta el mensaje antiguo: llamar a `esp3dCommands.process()` desde la tarea BTC podría reentrar en la API BT no reentrante o detener la pila.

---

### a14 Cambios de transporte (compartidos con los demás clientes)

- **Respuestas propias enviadas al instante.** Un comando recibido en este enlace (`[ESP400]`, `[ESP0]`, `[ESP740]`…) se ejecuta en la tarea que también vacía la cola TX de este cliente, por lo que su respuesta larga, encolada línea tras línea, desbordaba el límite de tamaño de TX y se cortaba. Los mensajes recibidos ahora pasan por `processRxMsg()` (en lugar de `esp3dCommands.process()`), y `process()` llama primero a `sendOwnAnswer()`: una respuesta producida en ese contexto se escribe de inmediato (después de los mensajes encolados, manteniendo el orden). Los registros y los mensajes de otras tareas mantienen la ruta encolada. La escritura de transporte se ha extraído en `writeTxMsg()`, compartida por el vaciado TX de `handle()` y esta ruta directa.
- **Admisión con poca memoria.** Cada línea recibida pasa primero por `rxAdmit()`; una línea rechazada se descarta a propósito (se notifica como procesada, sin registro de error). Los fallos de asignación en la ruta RX llaman a `esp3d_rx_line_lost()`.
- **Líneas TX perdidas.** Un error de escritura (o una cola TX llena) llama a `esp3d_tx_line_lost()`: en el enlace CNC el `ok` de esa línea nunca llegará (S21), así que el host de gcode restablece su flujo y detiene las transmisiones.

Consulte [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md), "Líneas perdidas, desbordamiento de entrada y reinicios", y [esp3d_core.md](esp3d_core.md) (guardia de admisión con poca memoria).

---

## 7. Modelo de seguridad

El módulo implementa el emparejamiento Secure Connections con protección MITM y bonding automático:

```mermaid
sequenceDiagram
    participant PENDANT as ESP32 Pendant\nIO cap: NONE
    participant CNC as Servidor BLE CNC

    PENDANT->>CNC: Solicitud de conexión mediante esp_ble_gattc_open
    CNC->>PENDANT: Solicitud de emparejamiento
    PENDANT-->>CNC: Respuesta de emparejamiento

    alt Passkey solicitada (ESP_GAP_BLE_PASSKEY_REQ_EVT)
        CNC->>PENDANT: Passkey requerida
        PENDANT->>PENDANT: Lectura desde NVS (esp3d_btble_passkey)\nPredeterminado: 123456
        PENDANT-->>CNC: esp_ble_passkey_reply(passkey, true)
    end

    alt Autenticación correcta (ESP_GAP_BLE_AUTH_CMPL_EVT)
        CNC-->>PENDANT: Autenticación completada OK
        Note over PENDANT: La secuencia GATT continúa normalmente
    else Fallo de autenticación
        CNC-->>PENDANT: Se completó la autenticación: FAILED
        PENDANT->>PENDANT: connection_status = "A"
        PENDANT->>PENDANT: _autoconnect = false
        PENDANT->>PENDANT: _conn_id = 0xFFFF
        PENDANT->>PENDANT: esp_ble_gattc_close()
        Note over PENDANT: El CLOSE_EVT posterior se suprime\n¿el estado A no se sobrescribe por?
    end
```

**Resumen de los parámetros de seguridad:**

| Parámetro | Valor | Notas |
|---|---|---|
| Requisito de autenticación | `ESP_LE_AUTH_REQ_SC_MITM_BOND` | Secure Connections + MITM + Bonding |
| Capacidad de E/S | `ESP_IO_CAP_NONE` | El mando no tiene pantalla ni teclado |
| Tamaño de clave | 16 bytes | Cifrado AES de 128 bits |
| Máscaras de clave Init / Rsp | `ENC_KEY_MASK \| ID_KEY_MASK` | Ambos lados intercambian claves de cifrado e identidad |
| Persistencia del bonding | Se borra en cada `begin()` | Garantiza un estado de emparejamiento limpio en cada inicio |
| Almacenamiento de la passkey | NVS `esp3d_btble_passkey` | 6 dígitos (000000–999999), valor predeterminado `123456` |

> **`ESP_IO_CAP_NONE` explicado:** El mando no tiene ninguna pantalla capaz de mostrar una passkey ni entrada numérica. Con `NONE`, se intenta por defecto el modo "Just Works". Si el módulo CNC requiere una passkey (dispara `PASSKEY_REQ_EVT`), el firmware lee automáticamente el valor almacenado en NVS y responde con él — no se necesita ninguna interacción del usuario durante las reconexiones posteriores a la configuración inicial.

---

## 8. Estrategia de reconexión automática

```mermaid
flowchart TD
    DISC["Conexión perdida u OPEN_EVT falló"]
    CHK{¿_autoconnect está activado?}
    INIT["Estado de reconexión inicial:\nattempts = 0, delay = 5000 ms"]
    WAIT["Esperar _reconnect_delay_ms"]
    ATTEMPT["connect()"]
    SUCCESS["Conectado\nstatus C"]
    INC["attempts++\ndelay x= 2"]
    MAX{attempts >= 5?}
    STOP["Dejar de reconectar:\nautoconnect = false\nstatus = ?"]

    DISC --> CHK
    CHK -->|Sí| INIT
    CHK -->|No| STOP
    INIT --> WAIT
    WAIT --> ATTEMPT
    ATTEMPT -->|Éxito| SUCCESS
    ATTEMPT -->|Fallo| INC
    INC --> MAX
    MAX -->|No| WAIT
    MAX -->|Sí| STOP
```

| Intento # | Retardo antes del intento |
|---|---|
| 1 | 5 000 ms |
| 2 | 10 000 ms |
| 3 | 20 000 ms |
| 4 | 40 000 ms |
| 5 | 80 000 ms |
| — | Reconexión automática deshabilitada, estado → `"?"` |

El bucle de reconexión se ejecuta íntegramente dentro de `handle()` en la tarea de red; no hay una tarea dedicada a la reconexión. Comprueba el tiempo transcurrido frente a `_last_reconnect_attempt_ms` en cada llamada a `handle()`.

---

## 9. Ajustes de NVS

Todos los ajustes específicos de BLE se persisten en NVS mediante `ESP3DSettings`. Los tamaños incluyen el terminador nulo.

| Índice del ajuste | Tamaño máx. | Predeterminado | Descripción |
|---|---|---|---|
| `esp3d_btble_address` | 18 bytes | `""` | Dirección MAC de destino (`AA:BB:CC:DD:EE:FF`) |
| `esp3d_btble_name` | 32 bytes | `""` | Nombre de dispositivo legible por personas (solo visualización) |
| `esp3d_btble_passkey` | 16 bytes | `"123456"` | Clave de acceso BLE de 6 dígitos (000000–999999) |

**Análisis de la dirección:** `str2bda()` acepta tres formatos: `AA:BB:CC:DD:EE:FF`, `AA-BB-CC-DD-EE-FF` y `AABBCCDDEEFF` (sin distinguir mayúsculas). Si `esp3d_btble_address` está vacío o no se puede analizar, `connect()` establece `_autoconnect = false` de inmediato y devuelve sin intentar una conexión.

---

## 10. Configuración de la compilación

Todo el módulo está condicionado por una marca de función (feature flag) en tiempo de compilación:

```cmake
# CMakeLists.txt
option(BT_BLE_SERVICE "Enable Bluetooth BLE service" OFF)
```

Esto se convierte en `ESP3D_BT_BLE_FEATURE` mediante `cmake/features.cmake` y se valida con `cmake/sanity_check.cmake`, que aplica la exclusión mutua con los transportes WiFi (las placas sin PSRAM no pueden ejecutar ambas pilas de radio al mismo tiempo).

### Configuración predeterminada de la placa (`bt_ble_def.h`)

```c
esp3d_bt_ble_config_t esp3dBTBleConfig = {
    .device_name    = "PibotCNC",   // Pendant's own BLE device name
    .discoverable   = true,
    .connectable    = true,
    .scan_duration  = 10,           // Active scan duration in seconds
    .service_uuid   = { .len = ESP_UUID_LEN_16, .uuid = { .uuid16 = 0x1800 } },
    .char_uuid      = { .len = ESP_UUID_LEN_16, .uuid = { .uuid16 = 0x2A00 } },
    .advertise      = true,
    .rx_buffer_size = 1024,         // Accumulation buffer (bytes)
    .tx_buffer_size = 1024,         // TX buffer (bytes)
    .mtu            = 247           // Requested MTU (BTT module maximum)
};
```

---

## 11. Escaneo de dispositivos

`scan()` realiza un escaneo BLE activo y bloquea la tarea que lo llama hasta que se completa o se agota el tiempo de espera. Siempre se invoca desde la tarea dedicada `bt_scan_task` de FreeRTOS creada por `scan_bt_screen`, lo que mantiene el hilo LVGL desbloqueado.

```mermaid
sequenceDiagram
    participant UI as scan_bt_screen\nbt_scan_task
    participant BLE as ESP3DBTBleClient
    participant STACK as Bluedroid GAP

    UI->>BLE: btBleClient.scan(devices)
    BLE->>STACK: esp_ble_gap_set_scan_params\nACTIVE, PUBLIC, interval=0x50, window=0x30
    BLE->>STACK: esp_ble_gap_start_scanning(10 s)
    STACK-->>BLE: SCAN_START_COMPLETE_EVT\n_discovery_started = true
    loop Por cada paquete publicitario recibido
        STACK-->>BLE: SCAN_RESULT_EVT\naddr + nombre de los datos AD + RSSI
        BLE->>BLE: Añadir o actualizar discovered_ble_devices[]\nmáximo 20 entradas
    end
    STACK-->>BLE: SEARCH_INQ_CMPL_EVT\n_scan_completed = true
    BLE->>UI: devices = move(discovered_ble_devices)
```

**Postprocesamiento en `scan_bt_screen`:**

- Solo se incluyen dispositivos con nombre (las entradas con nombre vacío se filtran).
- Resultados ordenados por RSSI de forma descendente (la señal más fuerte primero).
- El dispositivo conectado actualmente (obtenido de `btBleClient.getCurrentAddress()`) siempre se antepone, incluso si no aparece en el escaneo.
- RSSI → porcentaje de señal: `(rssi + 100) × 1.43`, limitado a [0, 100].

---

## 12. Integración de la interfaz de usuario

### `scan_bt_screen` — Detección de dispositivos BLE

- Crea `bt_scan_task` para llamar a `btBleClient.scan()` sin bloquear LVGL.
- Dirige la llamada a `btBleClient` o `btSerialClient` según `esp3dNetwork.getMode()`.
- Al seleccionar un dispositivo: guarda la dirección y el nombre en NVS mediante `setCurrentAddress()` / `setCurrentName()` y después vuelve a los ajustes.

### `settings_list_screen` — Olvidar host BT

La acción de ajustes **Forget BT Host** (solo se muestra cuando el modo BLE está activo):

```cpp
btBleClient.disconnect();
btBleClient.clearTargetDevice();    // clears NVS address + name, disables autoconnect
btBleClient.clearBondedDevices();   // removes all Bluedroid bonding records from NVS
esp3dXsettings.writeString(ESP3DSettingIndex::esp3d_btble_passkey, "");
```

Esto deja el mando en un estado limpio y sin emparelar: la próxima vez, el usuario deberá escanear y volver a seleccionar un dispositivo.

---

## 13. Diseño de concurrencia

Tres mutex protegen tres estructuras de datos distintas en dos contextos de ejecución (tarea de red y tarea BTC):

| Mutex | Protege | Escritores | Lectores |
|---|---|---|---|
| `_tx_mutex` | deque de mensajes TX (clase base) | `process()` cualquier tarea | `handle()` tarea de red |
| `_rx_mutex` | deque de mensajes RX (clase base) | `pushMsgToRxQueue()` tarea BTC | `handle()` tarea de red |
| `_rxbuf_mutex` | búfer de acumulación `_rxBuffer[]` | callback `NOTIFY_EVT` tarea BTC | `handle()` tarea de red, ruta de vaciado RX |

**Ruta de ejecución crítica (tarea BTC → tarea de red):**

```
NOTIFY_EVT (BTC task)
  → lock _rxbuf_mutex
  → append bytes to _rxBuffer
  → if end-char: lock _rx_mutex → pushMsgToRxQueue → unlock _rx_mutex
  → unlock _rxbuf_mutex

handle() (network task)
  → lock _rxbuf_mutex → check 1500 ms flush → unlock _rxbuf_mutex
  → lock _rx_mutex → popRx → unlock _rx_mutex
  → esp3dCommands.process(msg)
```

**Prevención de UAF:** `end()` llama a `esp_bluedroid_disable()` y `esp_bt_controller_deinit()` de forma sincrónica antes de tocar ningún mutex ni búfer. Una vez que esas llamadas retornan, la tarea BTC ya no puede disparar más callbacks, por lo que es seguro destruir los mutexes y liberar `_rxBuffer`.

**Guarda de reentrancia en `handle()`:** Después de `esp3dCommands.process(msg)`, `handle()` comprueba `_started` antes de continuar. Un comando (por ejemplo, `[ESP110]` para cambiar el modo de transporte) puede llamar a `end()` durante el procesamiento, dejando la pila BLE desmontada. La guarda evita que el posterior vaciado de TX o la lógica de reconexión se ejecuten sobre una pila destruida.

---

## 14. Herramienta de pruebas para desarrolladores

Se proporciona un cliente de referencia en Python en `tools/bt_client/fluidnc_ble.py`:

```bash
# Connect to a CNC controller by MAC address and send commands interactively
python tools/bt_client/fluidnc_ble.py --address AA:BB:CC:DD:EE:FF
```

```python
class FluidNcBle:
    # BLE GATT client targeting UUID 0xFFF0 — same service as the firmware.
    # Useful for verifying the CNC controller's BLE advertising and
    # GCode command/response behaviour independently of the pendant.
```

Consulte [tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md) para ver la lista completa de clientes de prueba de comunicación.

---

## 15. Resumen de la interacción entre componentes

```mermaid
graph LR
    subgraph "módulo bluetooth_ble"
        CFG["esp3d_bt_ble_config_t\nbt_ble_def.h"]
        CLIENT["ESP3DBTBleClient\nbtBleClient"]
    end

    subgraph "Plataforma principal"
        BASE["ESP3DClient\nclase base"]
        SETTINGS["ESP3DSettings\nNVS"]
        VALUES["ESP3DValues\nvalor observable"]
        CMDS["ESP3DCommands"]
    end

    subgraph "Integración con CNC"
        GCODE["ESP3DGCodeHandlerService\ngetInitCommand"]
    end

    subgraph "Red"
        NET["ESP3DNetwork\norquestador"]
    end

    subgraph "UI"
        SCAN_SCR["scan_bt_screen"]
        SET_SCR["settings_list_screen"]
    end

    subgraph "ESP-IDF"
        BLUEDROID["Pila Bluedroid\nGAP + GATTC"]
    end

    CFG --> CLIENT
    CLIENT --> BASE
    CLIENT --> SETTINGS
    CLIENT --> VALUES
    CLIENT --> GCODE
    CLIENT --> BLUEDROID
    NET --> CLIENT
    SCAN_SCR --> CLIENT
    SET_SCR --> CLIENT
    CLIENT --> CMDS
```

---

## 16. Documentación relacionada

| Tema | Archivo |
|---|---|
| Modelo de conexión compartido (códigos de estado, secuencia de inicialización, todos los transportes) | [architecture/connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) |
| Serie BT (transporte alternativo SPP) | [bluetooth_serial.md](bluetooth_serial.md) |
| Transporte serie | [serial_client.md](serial_client.md) |
| Transporte de cliente socket (WiFi TCP) | [socket_client.md](socket_client.md) |
| Orquestador de red (`ESP3DNetwork`) | [network.md](network.md) |
| Host GCode y comando de inicialización | [architecture/gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) |
| Restricciones de memoria (modo BLE: ~10 KB de heap libre) | [guides/esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) |
| Matriz de compatibilidad de funciones (exclusiones de BT frente a WiFi) | [features/feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) |
| Sistema de compilación e indicadores de funciones | [guides/board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md) |
| Herramientas de prueba de comunicación | [guides/tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md) |
