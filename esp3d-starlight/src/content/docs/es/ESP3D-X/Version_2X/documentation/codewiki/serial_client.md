---
title: "Módulo Serial Client"
---

# Módulo Serial Client

## Introducción

El módulo **Serial Client** (`main/modules/serial/`) implementa el transporte serie de hardware basado en UART para la comunicación con la máquina CNC. Es el enlace CNC principal en la configuración predeterminada del mando CNC (CNC serie/USB + control remoto WiFi), donde el mando se comunica con el controlador CNC (FluidNC, grbl, grblHAL) mediante una conexión UART directa.

El módulo ofrece un canal UART bidireccional y orientado a líneas, una cola de mensajes bidireccional (que utiliza la infraestructura compartida `ESP3DClient`), un establecimiento automático de conexión, un mecanismo periódico de ping/temporizador de inactividad y controles en tiempo de ejecución para el cambio de velocidad de transmisión y el intercambio de los pines RX/TX.

> **Nota sobre el modelo de compilación:** Solo hay un transporte CNC activo a la vez. Cuando `SOCKET_CLIENT_SERVICE` está en OFF (el valor predeterminado), el enlace CNC es el serie. Consulte [`connection_management.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) para conocer el modelo completo de selección de transporte y la [matriz de recursos por función](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) para las restricciones de memoria.

---

## Descripción general de la arquitectura

```mermaid
graph TB
    subgraph "Módulo de cliente serie"
        CFG["esp3d_serial_config_t<br/><small>esp3d_serial_config.h</small>"]
        CLIENT["ESP3DSerialClient<br/><small>esp3d_serial_client.h/.cpp</small>"]
        RXTASK["esp3d_serial_rx_task<br/><small>tarea de FreeRTOS</small>"]
    end

    subgraph "Plataforma principal"
        BASE["ESP3DClient (base)<br/><small>esp3d_client.h</small>"]
        CMD["ESP3DCommands<br/><small>esp3d_commands.h</small>"]
        SETTINGS["ESP3DSettings / NVS<br/><small>esp3d_settings.h</small>"]
        VALUES["ESP3DValues<br/><small>esp3d_values.h</small>"]
    end

    subgraph "Integración con CNC"
        GCODEHANDLER["ESP3DGCodeHandlerService<br/><small>esp3d_gcode_handler_service.h</small>"]
        GCODEHOST["ESP3DGCodeHostService<br/><small>esp3d_gcode_host_service.h</small>"]
    end

    subgraph "Controlador UART de ESP-IDF"
        UART["uart_driver / GPIO"]
    end

    subgraph "Interfaz / Pantalla"
        UI["ESP3DValues:<br/>connection_status<br/>server_status"]
    end

    CFG --> CLIENT
    CLIENT --> BASE
    CLIENT --> RXTASK
    RXTASK --> CLIENT
    CLIENT --> CMD
    CLIENT --> SETTINGS
    CLIENT --> VALUES
    CLIENT --> GCODEHANDLER
    GCODEHANDLER --> GCODEHOST
    CLIENT --> UART
    UART --> CLIENT
    VALUES --> UI

    style CLIENT fill:#4a90d9,color:#fff
    style RXTASK fill:#5ba85b,color:#fff
    style CFG fill:#d97a4a,color:#fff
```

---

## Referencia de archivos

| Archivo | Función |
|---|---|
| `main/modules/serial/esp3d_serial_config.h` | Struct de configuración `esp3d_serial_config_t` |
| `main/modules/serial/esp3d_serial_client.h` | Declaración de la clase `ESP3DSerialClient` |
| `main/modules/serial/esp3d_serial_client.cpp` | Implementación + tarea de FreeRTOS |

---

## Componentes principales

### `esp3d_serial_config_t`

Definido en `esp3d_serial_config.h`. Agrupa todos los parámetros del driver UART en un único struct para que el cliente pueda (re)configurarse sin dispersar constantes por el código.

```c
typedef struct {
    uart_port_t   port;             // UART_NUM_0 / UART_NUM_1 / UART_NUM_2
    gpio_num_t    rx_pin;           // Physical RX GPIO
    gpio_num_t    tx_pin;           // Physical TX GPIO
    gpio_num_t    rts_pin;          // RTS GPIO (GPIO_NUM_NC if unused)
    gpio_num_t    cts_pin;          // CTS GPIO (GPIO_NUM_NC if unused)
    bool          swap_rx_tx;       // Runtime pin-swap flag
    uart_config_t uart_config;      // ESP-IDF standard UART config (baud, bits, parity…)
    size_t        rx_buffer_size;   // Driver RX ring-buffer (bytes)
    size_t        tx_buffer_size;   // Driver TX ring-buffer (bytes)
    uint16_t      rx_flush_timeout; // ms — flush partial line if no new byte arrives
    uint32_t      task_priority;    // FreeRTOS priority for the RX task
    uint32_t      task_stack_size;  // RX task stack in bytes
    BaseType_t    task_core;        // Core affinity (0 or 1)
} esp3d_serial_config_t;
```

La única instancia global `esp3dSerialConfig` se rellena en tiempo de compilación a partir de macros específicas de la placa (`UART_PORT_IDX`, `UART_RX_PIN`, `UART_TX_PIN`, etc.) definidas mediante `serial_def.h` → `board_config.h`. A continuación, `loadSettings()` sobrescribe `baud_rate` y `swap_rx_tx` en tiempo de ejecución desde NVS.

---

### `ESP3DSerialClient`

Declarada en `esp3d_serial_client.h`, hereda de `ESP3DClient` (consulte [`esp3d_core.md`](esp3d_core.md)).

#### Diagrama de clases

```mermaid
classDiagram
    class ESP3DClient {
        +addRxData(msg)
        +addTxData(msg)
        +popRx() ESP3DMessage*
        +popTx() ESP3DMessage*
        +clearRxQueue()
        +clearTxQueue()
        +getRxMsgsCount() size_t
        +getTxMsgsCount() size_t
        +enqueueTxByPriority(msg) bool
        +setRxMaxSize(max)
        +setTxMaxSize(max)
        #purgeRxByOrigin()
        #purgeTxByOrigin()
    }

    class ESP3DSerialClient {
        +configure(config) bool
        +begin() bool
        +handle()
        +end()
        +process(msg)
        +flush()
        +readSerial()
        +pushMsgToRxQueue(msg, size) bool
        +isEndChar(ch) bool
        +started() bool
        +canSendData() bool
        +isActive() bool
        +reconnect()
        +disconnect()
        +change_baud_rate(baud) esp_err_t
        +swap_rx_tx(swap) esp_err_t
        +resetInitCommand()
        +isInitCommandSent() bool
        +markInitCommandSent()
        +resetTaskHandle()
        #loadSettings()
        -sendInitCommand()
        -sendPingCommand()
        -_configure_uart_pins()
        -_config esp3d_serial_config_t*
        -_xHandle TaskHandle_t
        -_started bool
        -_active bool
        -_data uint8_t*
        -_buffer uint8_t*
        -_bufferPos size_t
        -_init_command_sent bool
        -_ping_command_sent bool
        -_tx_mutex pthread_mutex_t
        -_rx_mutex pthread_mutex_t
    }

    ESP3DClient <|-- ESP3DSerialClient
```

#### Roles de los miembros clave

| Miembro | Tipo | Propósito |
|---|---|---|
| `_started` | `bool` | Controlador UART instalado y tarea RX en ejecución |
| `_active` | `bool` | Procesamiento habilitado. `false` tras `disconnect()`, `true` tras `reconnect()` |
| `_init_command_sent` | `bool` | Handshake de inicio enviado a la CNC; se restablece en timeout/reconexión/desconexión |
| `_ping_command_sent` | `bool` | Ping enviado (informativo; controla el seguimiento del ping) |
| `_data` | `uint8_t*` | Búfer de lectura en bruto — salida directa de `uart_read_bytes()` |
| `_buffer` | `uint8_t*` | Búfer de ensamblado de líneas — acumula bytes hasta `\n`/`\r` o hasta que el búfer esté lleno |
| `_bufferPos` | `size_t` | Posición actual de escritura en `_buffer` |
| `_config` | ptr | Puntero a la estructura de configuración activa (apunta a `esp3dSerialConfig`) |
| `_xHandle` | `TaskHandle_t` | Manejador de `esp3d_serial_rx_task`; la tarea la limpia antes de eliminarse a sí misma |

---

## Gestión del ciclo de vida

```mermaid
sequenceDiagram
    participant System as ESP3DX::begin()
    participant Client as ESP3DSerialClient
    participant UART as Controlador UART de ESP-IDF
    participant Task as esp3d_serial_rx_task
    participant CNC as Controlador CNC

    System->>Client: begin()
    Note over Client: Liberar la memoria de BT si BT no se utiliza
    Client->>Client: loadSettings() → baud/intercambio de NVS
    Client->>Client: malloc(_data, _buffer)
    Client->>Client: pthread_mutex_init(rx, tx)
    Client->>UART: uart_driver_install()
    Client->>UART: uart_param_config()
    Client->>Client: _configure_uart_pins()
    Client->>Client: _started=true, _active=true
    Client->>Task: esp3d_task_create_pinned()

    loop mientras started()
        Task->>Client: readSerial()
        alt isActive()
            Client->>UART: uart_read_bytes()
            UART-->>Client: bytes sin procesar
            Client->>Client: ensamblar líneas → pushMsgToRxQueue()
        else
            Client->>Client: wait(ESP3D_MINIMAL_WAIT)
        end
    end

    System->>Client: end()
    Client->>Client: _started=false
    Client->>Client: clearRxQueue(), clearTxQueue()
    Note over Client: Esperar hasta 500 ms a que la tarea finalice
    Client->>UART: uart_driver_delete()
    Client->>Client: free(_data, _buffer), destruir los mutex
```

### `begin()`

1. **Liberación de memoria BT** — si no se selecciona ni `ESP3D_BT_SERIAL_FEATURE` ni `ESP3D_BT_BLE_FEATURE`, libera la memoria del controlador BT (recupera ~70 KB de DRAM).
2. **Dimensionamiento de las colas** — RX máx. 4 KB (2 KB para salidas no CNC), TX máx. 4 KB (para almacenar en búfer una salida completa de ayuda de `[ESP0]` en una sola pasada a 115 200 baudios).
3. **`loadSettings()`** — lee `esp3d_baud_rate` y `esp3d_swap_rx_tx` de NVS; recurre a los valores predeterminados si los valores no son válidos.
4. **Asignación de búferes** — dos bloques `malloc()` de `rx_buffer_size` bytes cada uno; aborta en caso de fallo, registrando el montón libre y el bloque libre más grande.
5. **Inicialización del mutex** — un `pthread_mutex_t` independiente para la cola RX y otro para la cola TX.
6. **Instalación del controlador UART** — `uart_driver_install()` con el búfer circular duplicado para disponer de margen.
7. **Configuración de pines** — `_configure_uart_pins()` gestiona el intercambio opcional.
8. **Creación de la tarea** — `esp3d_task_create_pinned()` en el núcleo configurado.
9. **Estado inicial** — establece `connection_status = "T"` (conectando) mediante `ESP3DValues` si el puerto serie es el cliente de salida.

### `end()`

Se apaga de forma ordenada en orden inverso: señala la tarea limpiando `_started`, espera hasta 500 ms a que la tarea se autoelimine (la tarea llama a `resetTaskHandle()` antes de `vTaskDelete(NULL)`), la elimina a la fuerza si se queda bloqueada, destruye los mutex (anulando el puntero de la clase base para evitar un comportamiento indefinido por mutex obsoletos al reentrar), desinstala el controlador UART y, a continuación, libera los búferes.

### `disconnect()` / `reconnect()`

| Acción | `disconnect()` | `reconnect()` |
|---|---|---|
| `_active` | `false` | `true` |
| `_init_command_sent` | `true` (suprime la reinicialización) | `false` (permite la reinicialización) |
| Búfer circular RX de UART | vaciado | vaciado |
| Cola RX del cliente | limpiada | limpiada |
| Cola TX del cliente | **limpiada** | no se limpia |
| `connection_status` | `"?"` | `"T"` (conectando) |
| Ping inmediato | — | sí (mediante `sendPingCommand()`) |

`disconnect()` limpia la cola TX para evitar que el tráfico obsoleto de stream/script caduque por tiempo de espera en un destino sin supervisión. `reconnect()` se llama desde el botón de reintento de la interfaz: vacía los datos RX obsoletos y envía un ping de inmediato para que la CNC responda sin esperar hasta 10 s al temporizador de ping periódico.

---

## Máquina de estados de conexión

```mermaid
stateDiagram-v2
    [*] --> Stopped

    Stopped --> Connecting : begin()
    note right of Connecting : connection_status = 'T'

    Connecting --> Connected : datos válidos recibidos\nsendInitCommand() se activa\nel controlador GCode confirma la identidad
    note right of Connected : connection_status = 'C'

    Connected --> Connecting : tiempo de inactividad de 30 s\nreinicio de _init_command_sent
    Connected --> Disconnected : se llama a disconnect()
    note right of Disconnected : connection_status = '?'

    Connecting --> Disconnected : tiempo de espera de 30 s sin envío de init\natascado en T, se fuerza a signo de interrogación

    Disconnected --> Connecting : se llama a reconnect()
    note right of Connecting : connection_status = 'T'\nping enviado de inmediato

    Connected --> Stopped : end()
    Connecting --> Stopped : end()
    Disconnected --> Stopped : end()
```

**Códigos de estado** utilizados en `ESP3DValuesIndex::connection_status`:

| Código | Significado |
|---|---|
| `"T"` | Conectando / intentando |
| `"C"` | Conectado e identificado |
| `"?"` | Desconectado / desconocido |
| `"U"` | Sin inicializar (antes de `begin()`) |

---

## Flujo de datos

### Ruta RX (CNC → mando CNC)

```mermaid
flowchart TD
    UART_HW["RX de hardware UART"] -->|La ISR llena el búfer circular| DRIVER["Controlador UART de ESP-IDF"]
    DRIVER -->|uart_read_bytes con tiempo de espera de 10 ms| RXTASK["esp3d_serial_rx_task"]
    RXTASK --> READSERIAL["readSerial()"]

    READSERIAL -->|Bucle de bytes| ASSEMBLE["Ensamblado de línea en _buffer\nacumular hasta salto de línea o búfer lleno"]
    ASSEMBLE -->|línea completa| FILTER{"Filtro de ruido BT\nsolo ESP3D_DISPLAY_FEATURE"}
    FILTER -->|empieza con DISCONNECT| VALUPDATE["connection_status = signo de interrogación\nrestablecer indicadores de inicialización"]
    FILTER -->|empieza con SCANNING| DROP["Descartado silenciosamente"]
    FILTER -->|línea válida| PUSH["pushMsgToRxQueue()"]
    PUSH -->|ESP3DMessage| RXQUEUE["Cola RX\nESP3DClient deque\nmáx. 4 KB"]
    RXQUEUE -->|Procesar en la tarea LVGL| CMD["esp3dCommands.process(msg)"]
    CMD --> GCODEHANDLER["ESP3DGCodeHandlerService\nanalizar respuestas\nactualizar valores de la pantalla"]
    CMD --> RENDER["ESP3DRenderingClient\nsi target = all_clients"]
```

### Ruta TX (mando CNC → CNC)

```mermaid
flowchart TD
    GCODEHOST["Comando de GCode Host / interfaz"] -->|procesar msg| TXENQUEUE["enqueueTxByPriority\nlos de alta prioridad al frente de la cola"]
    TXENQUEUE --> TXQUEUE["Cola TX\nDeque de ESP3DClient\nmáx. 4 KB"]
    TXQUEUE -->|gestionar en la tarea LVGL| GATE{"canSendData\n_started Y _active"}
    GATE -->|false tras la desconexión| HOLD["TX retenida\nesperar la reconexión"]
    GATE -->|true| WRITE["uart_write_bytes()"]
    WRITE --> UART_HW["TX de hardware UART"]
```

**Puntos clave de diseño:**
- La tarea RX llama a `readSerial()`, que bloquea hasta 10 ms dentro de `uart_read_bytes()`. No se añade ningún `vTaskDelay` adicional para minimizar la latencia del ACK durante la transmisión de GCode.
- El vaciado de TX se ejecuta en `handle()` en la tarea LVGL (núcleo 1), condicionado por `canSendData()`. Esto evita que TX se vacíe mientras `_active == false`.
- El vaciado de RX en `handle()` **no** está condicionado por `_active` de forma intencionada, para que las respuestas del firmware entrantes sigan procesándose durante un evento de desconexión.
- Cuando la cola RX está llena, `pushMsgToRxQueue()` elimina mensajes antiguos procesándolos de inmediato (`esp3dCommands.process()`) para hacer sitio, en lugar de descartar silenciosamente el mensaje entrante.

---

## Ping y tiempo de espera por inactividad

Este mecanismo se compila solo cuando `ESP3D_DISPLAY_FEATURE` está habilitado y solo se ejecuta cuando el puerto serie (o `uart_ext`) es el cliente de salida activo.

```mermaid
sequenceDiagram
    participant Task as bucle de readSerial()
    participant GCode as esp3dGcodeHandler
    participant Values as ESP3DValues

    Note over Task: lastActivity se inicializa a millis() en la primera llamada
    Note over Task: lastPing se inicializa a millis() en la primera llamada

    loop en cada invocación de readSerial()
        Task->>Task: age = now - lastActivity
        Task->>Task: pingAge = now - lastPing

        alt age > 10 000 ms Y pingAge > 10 000 ms
            Task->>GCode: sendPingCommand()
            Task->>Task: lastPing = now
        end

        alt age > 30 000 ms tiempo de espera por inactividad
            alt _init_command_sent == true estaba conectado
                Task->>Values: connection_status = "?"
                Task->>Values: server_status = "?"
                Task->>Task: _init_command_sent = false
            else la inicialización nunca se envió, se queda en T
                Task->>Values: connection_status = "?"
            end
            Task->>Task: lastActivity = ahora, rearmar para el siguiente ciclo
        end
    end

    Note over Task: los datos válidos recibidos actualizan lastActivity
    Note over Task: los eventos espurios de BT DISCONNECT restablecen los indicadores de inicialización y el estado
```

**Constantes:**

| Constante | Valor | Propósito |
|---|---|---|
| `ESP3D_PING_INTERVAL` | 10 000 ms | Periodo entre pings automáticos cuando está inactivo |
| `ESP3D_INACTIVITY_TIMEOUT` | 30 000 ms | Declara la desconexión tras este número de ms sin datos válidos. Mediante `gcodeHostService.linkSilenceTimeoutMs()`: ciclo de homing de grblHAL (`firmware_status` `HOME`) → ajuste de homing timeout si es más largo (grblHAL permanece en silencio durante el homing) |

Las líneas `SCANNING` del módulo BT no actualizan `lastActivity`, por lo que el ciclo de ping/timeout funciona correctamente incluso cuando hay un módulo puente Bluetooth conectado y generando salida periódica.

---

## Handshake de inicialización

```mermaid
sequenceDiagram
    participant Client as ESP3DSerialClient
    participant Handler as ESP3DGCodeHandlerService
    participant CNC as Controlador CNC

    Note over Client: Primeros datos válidos recibidos del CNC

    Client->>Client: sendInitCommand()
    alt _init_command_sent == false
        Client->>Handler: getInitCommand()
        Handler-->>Client: p. ej. dólar-I con salto de línea para FluidNC o vacío si no hay destino
        alt el comando no está vacío
            Client->>Client: construir ESP3DMessage\norigin=serial type=unique
            Client->>Client: addTxData(msg)
            Client->>Client: _init_command_sent = true
            Client->>Handler: resetStartupCommandsSent()
            Client->>CNC: comando por UART TX
            CNC-->>Client: respuesta de identidad
            Note over Client: el gestor de GCode analiza la respuesta\nestablece connection_status = 'C'
        else el comando está vacío
            Client->>Client: _init_command_sent = true
            Note over Client: Handshake omitido para compilaciones TARGET_IS_NONE
        end
    else ya enviado
        Client->>Client: no-op
    end
```

---

## Configuración en tiempo de ejecución

### Cambio de velocidad en baudios (`change_baud_rate`)

```mermaid
sequenceDiagram
    participant UI as Pantalla de ajustes
    participant Client as ESP3DSerialClient
    participant UART as Controlador UART

    UI->>Client: change_baud_rate(new_baud)
    Client->>Client: restablecer _init_command_sent y _ping_command_sent
    Client->>Client: pthread_mutex_lock rx_mutex y tx_mutex
    Client->>Client: flush()
    Client->>UART: uart_set_baudrate(port, new_baud)
    Client->>Client: _config.uart_config.baud_rate = new_baud
    Client->>Client: pthread_mutex_unlock tx_mutex y rx_mutex
    Client->>UART: uart_get_baudrate() verificar la velocidad real
```

Restablecer `_init_command_sent` garantiza que el handshake se vuelva a ejecutar a la nueva velocidad en baudios cuando la CNC responda.

### Intercambio de pines RX/TX (`swap_rx_tx`)

Algunas configuraciones de cable tienen RX y TX cruzados físicamente. `swap_rx_tx(bool)` reasigna las señales GPIO mediante `esp_rom_gpio_connect_out/in_signal()` sin reinstalar el controlador UART. El ajuste se persiste en NVS desde la pantalla de ajustes.

```mermaid
flowchart LR
    A["swap_rx_tx == false"] -->|normal| B["Señal TX en tx_pin\nSeñal RX en rx_pin"]
    C["swap_rx_tx == true"] -->|intercambiado| D["Señal TX en rx_pin\nSeñal RX en tx_pin"]
    B --> E["gpio_reset_pin en ambos pines físicos\nesp_rom_gpio_connect conecta las señales\ngpio_set_pull_mode PULLUP en el RX lógico\n_bufferPos se restablece a 0"]
    D --> E
```

`_configure_uart_pins()` es llamado tanto por `begin()` como por `swap_rx_tx()`, de modo que la configuración de los pines sea siempre coherente.

---

## Disposición de memoria

```mermaid
graph LR
    subgraph "Montículo de memoria DRAM"
        D1["_data\nrx_buffer_size bytes\nsalida bruta de uart_read_bytes"]
        D2["_buffer\nrx_buffer_size bytes\nárea de trabajo para el ensamblado de líneas"]
        MRX["_rx_mutex\npthread_mutex_t"]
        MTX["_tx_mutex\npthread_mutex_t"]
        RXQ["Cola RX deque\nmáx. 4 KB de carga útil total"]
        TXQ["Cola TX deque\nmáx. 4 KB de carga útil total"]
    end

    subgraph "Búferes del controlador UART"
        URX["Búfer circular RX de UART\nrx_buffer_size x 2"]
        UTX["Búfer circular TX de UART\ntx_buffer_size"]
    end
```

**Reglas de asignación (según las restricciones de memoria del ESP32):**
- Tanto `_data` como `_buffer` se asignan con `malloc()` en `begin()`. Si alguna de las dos falla, `begin()` registra el montón libre total y el bloque libre más grande, y después devuelve `false`.
- Los búferes se liberan con `free()` en `end()` antes de que la función devuelva el control.
- `rx_buffer_size` procede de `UART_RX_BUFFER_SIZE * 2` (configuración de la placa); el búfer circular del controlador UART se duplica de nuevo (`rx_buffer_size * 2`) para dar margen al controlador.
- El máximo de la cola TX es de 4 KB para que la salida de ayuda completa de `[ESP0]` (~2700 bytes) quepa en una sola pasada. A 115 200 baudios, el UART vacía ~115 bytes por cada tick de 10 ms; un límite de 1 KB provoca un livelock en el que cada ciclo de vaciado libera menos de lo que añade la entrada siguiente.
- Consulte [`esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) para conocer el montón, la fragmentación y los compromisos de RAM entre WiFi y BT que afectan a las decisiones de dimensionado.

---

## Cambios de a14

- **Respuestas propias enviadas de inmediato.** Los mensajes recibidos pasan por `processRxMsg()`, y `process()` llama primero a `sendOwnAnswer()`: una respuesta larga a un comando recibido en este enlace (`[ESP400]`, `[ESP0]`, `[ESP740]`…) se escribe de una sola vez en lugar de desbordar la cola TX. La escritura de transporte se ha extraído en `writeTxMsg()`, que se comparte con el vaciado TX de `handle()`.
- **Admisión con poca memoria y líneas perdidas.** Cada línea recibida pasa primero por `rxAdmit()` (una línea rechazada se descarta a propósito); los fallos de asignación llaman a `esp3d_rx_line_lost()`, y una línea que no se envía al CNC llama a `esp3d_tx_line_lost()` (su `ok` nunca llegará, S21). Consulte [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md), "Lost Lines, Input Overflow and Resets".
- **Dos funciones.** `isCncLink()` es cierto cuando la serie / UART Ext es la salida del CNC: respuestas del controlador, sin autenticación. En caso contrario, UART0 es una **consola de comandos**: con autenticación (y si la autenticación serie no está deshabilitada), su nivel lo conserva el cliente y se comprueba en **cada** línea mediante `checkCommandChannelLine()`; un invitado solo puede enviar comandos ESP, recibe respuestas únicamente a sus propios comandos (sin flujo de la máquina) y un texto de rechazo en los demás casos; `logout()` atiende `[ESP500]LOGOUT`. Una consola (re)iniciada empieza como invitado. Consulte [esp3d_x_stream_authentication.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_x_stream_authentication.md), sección 2.2.
- **Detección de desbordamiento del UART (desbordamiento de entrada S7).** Sin control de flujo, el controlador pierde bytes dentro de las líneas cuando su anillo RX está lleno, y esos datos podrían llegar al CNC como G-code truncado pero válido. Se instala una cola de eventos del UART (`UART_EVENT_QUEUE_SIZE` = 20) únicamente para ver `UART_FIFO_OVF` / `UART_BUFFER_FULL`; `readSerial()` la vacía sin bloquear cada bucle, y `checkUartOverflow()` también detecta un anillo que se encuentra lleno cuando los eventos se han descartado. Reacción: se vacían los datos almacenados en el búfer, se descarta la línea actual y el resto de la línea rota hasta el siguiente carácter de fin, y la pérdida se informa como un desbordamiento local del búfer de esta fuente (en el enlace CNC se restablece el flujo y las transmisiones se detienen con un error). Los eventos de desbordamiento producidos durante una pausa afectan a datos purgados y no constituyen una pérdida.
- **Escrituras completas.** `uart_write_bytes()` puede devolver un recuento parcial cuando el anillo TX está lleno; el resto solía descartarse, con lo que el G-code quedaba truncado a mitad de palabra (`S1000` → `S1`). Ahora el cliente entra en un bucle hasta que se escriba el mensaje completo, duerme un tick real cuando no hay progreso y renuncia tras unos 500 ms con el búfer TX estancado.
- **Ping de arranque.** En cuanto se ejecuta la tarea host de gcode, se envía un ping (como `reconnect()`), de modo que un controlador que ya está en marcha responde de inmediato y la secuencia de arranque, que espera `server_status` `C`, no queda esperando al primer ping de los 10 s. El comando de inicialización (`$I`) se escribe directamente en la cola TX, no a través del host de gcode, porque se envía cuando puede que los comandos del host estén bloqueados esperando un `ok`; su `ok` resulta inesperado para el host, que nunca permite que un ack así termine un comando que aún no se ha enviado.
- **`begin()` robusto.** Ningún `ESP_ERROR_CHECK` (un fallo no debe llamar a `abort()`); cualquier fallo posterior a la instalación del controlador revierte mediante `end()`, de modo que un `begin()` posterior empiece limpio.
- **Informe de descartes con frecuencia limitada.** Los mensajes RX descartados por `pushMsgToRxQueue()` se informan una vez por segundo con un recuento (un registro de error por línea bajo una inundación mantenía ocupada la tarea del núcleo 0 hasta que se activó el watchdog de tareas, 2026-10-20).
- El tipo de cliente informado es `uart_ext` cuando es el cliente de salida y `serial` en caso contrario.

---

## Banderas de funciones en tiempo de compilación

| Bandera | Efecto en este módulo |
|---|---|
| `ESP3D_DISPLAY_FEATURE` | Habilita el filtrado de ruido BT, el bucle de ping/timeout y las actualizaciones de `connection_status` / `server_status` mediante `ESP3DValues` |
| `ESP3D_BT_SERIAL_FEATURE` / `ESP3D_BT_BLE_FEATURE` | Cuando faltan ambas, `begin()` llama a `esp_bt_controller_mem_release(ESP_BT_MODE_BTDM)` para recuperar la RAM del BT |
| `ESP3D_UART_EXT_FEATURE` | El `origin` / `target` del mensaje RX se fija a `uart_ext` cuando ese cliente es el cliente de salida activo |
| `ESP3D_DISABLE_SERIAL_AUTHENTICATION_FEATURE` | Fuerza `authentication_level = admin` en todos los mensajes RX entrantes |
| `TARGET_IS_NONE` | Omite la lectura NVS de `swap_rx_tx`; `getInitCommand()` devuelve `""` (el apretón de manos se omite) |
| `CONFIG_UART_ISR_IN_IRAM` | Fija `ESP_INTR_FLAG_IRAM` para el ISR del controlador UART, con el fin de evitar paradas por fallos de caché durante las operaciones de memoria flash |

---

## Integración con otros módulos

```mermaid
graph TD
    SC["ESP3DSerialClient"] -->|"process(msg)"| CMD["esp3dCommands\ndespacho RX"]
    SC -->|uart_write_bytes| CNC["Controlador CNC\nFluidNC / grbl / grblHAL"]
    CNC -->|UART RX| SC

    SC -->|set_value| VAL["ESP3DValues\nconnection_status\nserver_status"]
    VAL --> UI["UIManager / callbacks de pantalla\nvisualización del estado de conexión"]

    SC -->|getInitCommand\nresetStartupCommandsSent\nsendPingCommand| GCODEHANDLER["ESP3DGCodeHandlerService"]
    GCODEHANDLER -->|respuestas analizadas| GCODEHOST["ESP3DGCodeHostService\nstreaming / control de flujo"]

    SETTINGS["ESP3DSettings NVS"] -->|baud_rate\nswap_rx_tx| SC

    CMD -->|despacho| RENDER["ESP3DRenderingClient"]
    CMD -->|despacho| GCODEHANDLER

    style SC fill:#4a90d9,color:#fff
```

| Colaborador | Interacción |
|---|---|
| [`esp3d_core.md`](esp3d_core.md) — `ESP3DClient` | Clase base — colas de mensajes de doble deque, factoría de mensajes (`newMsg`, `setDataContent`, `deleteMsg`), utilidades de mutex, encolado por prioridad |
| [`esp3d_commands.md`](esp3d_commands.md) — `ESP3DCommands` | `process(msg)` se llama para cada mensaje RX extraído de la cola; se comprueba `getOutputClient()` para decidir el enrutado y el filtrado de ruido |
| [`gcode_host.md`](gcode_host.md) — `ESP3DGCodeHandlerService` | `getInitCommand()`, `sendPingCommand()`, `resetStartupCommandsSent()` — hooks específicos del firmware de destino |
| [`values.md`](values.md) — `ESP3DValues` | `set_value(connection_status / server_status)` para la retroalimentación de la interfaz; la sobrecarga `get_value()` segura para hilos, utilizada desde la tarea RX |
| `ESP3DSettings` | `readUint32(esp3d_baud_rate)`, `readByte(esp3d_swap_rx_tx)` desde NVS en `loadSettings()` |
| `ESP3DRenderingClient` | Recibe las respuestas de CNC cuando el puerto serie es el cliente de salida (destino del mensaje = `all_clients`) |
| [`bluetooth_serial`](bluetooth_serial.md) | Módulo de transporte hermano — la misma base `ESP3DClient` y el mismo modelo de estado de conexión |
| [`socket_client.md`](socket_client.md) | Módulo de transporte hermano — la misma base `ESP3DClient` y el mismo modelo de estado de conexión |
| [`usb_serial.md`](usb_serial.md) | Módulo de transporte hermano — la misma base `ESP3DClient` y el mismo modelo de estado de conexión |
| [`gcode_host.md`](gcode_host.md) | Detalles del control de flujo de streaming, mecanismo de límite de mensajes en vuelo y secuencia de comandos de inicio |
| [`CNC_Firmware_Integration.md`](CNC_Firmware_Integration.md) | Descripción general de la integración del firmware de CNC |
| [`Communication_Transports.md`](Communication_Transports.md) | Módulo principal — los cuatro módulos de transporte en su contexto |

---

## Instancia global

```cpp
// esp3d_serial_client.cpp — definition
ESP3DSerialClient serialClient;

// esp3d_serial_client.h — declaration for other translation units
extern ESP3DSerialClient serialClient;
```

`serialClient` es un singleton de ámbito de archivo. Otros módulos (host de GCode, dispatcher de comandos, pantalla de ajustes de la interfaz) lo referencian mediante la declaración `extern`. El singleton de configuración de la placa `esp3dSerialConfig` se define en el mismo archivo `.cpp` y se pasa al cliente mediante `configure(&esp3dSerialConfig)` dentro de `loadSettings()`.
