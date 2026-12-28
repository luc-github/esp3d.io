---
title: "Herramienta Serial Bridge"
---

# Herramienta Serial Bridge

**Serial Bridge** es una utilidad de desarrollo y depuración en el lado del PC que crea un canal de datos bidireccional y transparente entre dos puertos serie/USB. Su caso de uso principal es conectar simultáneamente dos dispositivos FluidNC (o firmware CNC compatible), lo que permite a los ingenieros observar, retransmitir e inyectar tráfico G-code durante las pruebas de integración sin necesidad de desplegar cambios en el firmware.

Es una de varias herramientas de cliente de comunicación del proyecto; consulte [tools_communication_clients_bt_clients.md](tools_communication_clients_bt_clients.md) para las equivalentes con Bluetooth y [tools_communication_clients_websocket.md](tools_communication_clients_websocket.md) para las pruebas basadas en WebSocket.

---

## Tabla de contenidos

1. [Propósito del módulo](#1-propósito-del-módulo)
2. [Descripción general de la arquitectura](#2-descripción-general-de-la-arquitectura)
3. [Referencia de componentes](#3-referencia-de-componentes)
4. [Modelo de subprocesos](#4-modelo-de-hilos)
5. [Flujo de datos](#5-flujo-de-datos)
6. [Entrada de teclado y procesamiento de comandos](#6-entrada-de-teclado-y-procesamiento-de-comandos)
7. [Configuración y CLI](#7-configuración-y-cli)
8. [Consideraciones de plataforma](#8-consideraciones-sobre-la-plataforma)
9. [Ajustes de la línea serie](#9-ajustes-de-la-línea-serie)
10. [Ejemplos de uso](#10-ejemplos-de-uso)
11. [Relación con el firmware](#11-relación-con-el-firmware)

---

## 1. Propósito del módulo

| Aspecto | Detalle |
|---|---|
| **Archivo** | `tools/bridge/serial_bridge.py` |
| **Lenguaje** | Python 3 |
| **Dependencia externa** | `pyserial` |
| **Uso principal** | Repetidor bidireccional entre dos puertos serie conectados a una CNC en un PC de desarrollo |
| **Uso secundario** | Inyección manual de G-code en un dispositivo activo sin un emulador de terminal aparte |

La herramienta es deliberadamente un script independiente, sin dependencia del sistema de compilación del firmware. Un desarrollador la invoca directamente durante la puesta en marcha del hardware, las pruebas de integración o la depuración del protocolo.

---

## 2. Descripción general de la arquitectura

```mermaid
graph TB
    subgraph PC["PC de desarrollo"]
        subgraph Bridge["Proceso SerialBridge"]
            KB["Hilo de entrada de teclado"]
            T1["Hilo de puente\nPuerto1 → Puerto2"]
            T2["Hilo de puente\nPuerto2 → Puerto1"]

            Q1["queue1to2"]
            Q2["queue2to1"]
            QK1["keyboard_queue_port1"]
            QK2["keyboard_queue_port2"]

            KB -->|"target=1"| QK1
            KB -->|"target=2"| QK2
            T1 --- Q1
            T1 --- QK1
            T2 --- Q2
            T2 --- QK2
        end

        S1["ser1\n(pyserial)"]
        S2["ser2\n(pyserial)"]

        T1 -->|"lectura / escritura"| S1
        T1 -->|"escritura"| S2
        T2 -->|"lectura / escritura"| S2
        T2 -->|"escritura"| S1
    end

    subgraph HW1["Dispositivo A (p. ej. FluidNC)"]
        UART1["USB-Serial\n(CH340 / CP210x...)"]
    end
    subgraph HW2["Dispositivo B (p. ej. mando)"]
        UART2["USB-Serial\n(CH340 / CP210x...)"]
    end

    S1 <-->|"Cable USB"| UART1
    S2 <-->|"Cable USB"| UART2
```

El puente ejecuta tres hilos concurrentes dentro de un único proceso de Python. Toda la coordinación entre hilos utiliza objetos `queue.Queue` — no se accede a ningún estado compartido mutable sin la sincronización implícita de la cola.

---

## 3. Referencia de componentes

### Clase `SerialBridge`

Orquestador central. Se instancia una única vez desde `main()` y se controla mediante `start()`.

| Miembro | Tipo | Propósito |
|---|---|---|
| `port1_name` / `port2_name` | `str` | Identificadores de puerto del sistema operativo (`COM3`, `/dev/ttyUSB0`, ...) |
| `baudrate` | `int` | Velocidad en baudios aplicada a ambos puertos (valor predeterminado `115200`) |
| `timeout` | `float` | Tiempo de espera por lectura en segundos (valor predeterminado `0.1`) |
| `keyboard_input` | `bool` | Indica si se debe crear el hilo de teclado |
| `running` | `bool` | Bandera de detención compartida; se establece en `False` para terminar todos los hilos de forma controlada |
| `ser1` / `ser2` | `serial.Serial` | Manejadores de pyserial para los dos puertos |
| `queue1to2` / `queue2to1` | `Queue` | Transportan datos entre los hilos del puente |
| `keyboard_queue_port1` / `keyboard_queue_port2` | `Queue` | Comandos escritos por el usuario, enrutados al puerto correspondiente |
| `target_port` | `int` (1 o 2) | Puerto que recibe los comandos inyectados desde el teclado |
| `command_history` | `list[str]` | Acumula los comandos enviados para consulta durante la sesión |

#### Métodos principales

| Método | Responsabilidad |
|---|---|
| `connect()` | Abre ambos puertos serie con 8N1, sin control de flujo. Devuelve `False` si falla. |
| `disconnect()` | Cierra ambos puertos; es seguro llamarlo en un estado de conexión parcial. |
| `bridge_data(source, dest, ..., keyboard_queue)` | Bucle principal de un hilo del puente; lee de `source`, escribe en `dest` y vacía la cola de teclado correspondiente. |
| `keyboard_input_thread()` | Lee la entrada del usuario y la envía a `process_command()`. Implementación multiplataforma. |
| `process_command(command)` | Enruta palabras clave especiales (`help`, `exit`, `switch`, `status`, `home`, `unlock`, `reset`) o pasa el texto sin procesar a `send_command()`. |
| `send_command(command, target_port)` | Añade `\n`, lo codifica en bytes UTF-8 y lo introduce en la cola de teclado correspondiente. |
| `start()` | Crea los hilos y se bloquea hasta que `running` pasa a `False`. |

---

### Función `main()`

Punto de entrada. Analiza los argumentos de CLI con `argparse`, muestra un banner de configuración y llama a `bridge.start()`.

```mermaid
flowchart LR
    A([python serial_bridge.py]) --> B{"--list o\nno se ha indicado ningún puerto?"}
    B -->|"--list"| C[list_serial_ports\ny salir con 0]
    B -->|"no ports"| D[list_serial_ports\ny salir con 1]
    B -->|"ports given"| E[Imprimir banner\nInstanciar SerialBridge]
    E --> F[bridge.start]
    F --> G([El proceso termina])
```

---

### Función auxiliar `list_serial_ports()`

Utiliza `serial.tools.list_ports.comports()` para enumerar los puertos disponibles e imprimir el nombre del dispositivo, la descripción, el fabricante y el número de serie. Devuelve una `list[str]` con las rutas de los dispositivos.

---

## 4. Modelo de hilos

```mermaid
sequenceDiagram
    participant M as hilo principal
    participant T1 as Hilo: Port1→Port2
    participant T2 as Hilo: Port2→Port1
    participant KB as Hilo: teclado

    M->>T1: start() [daemon=True]
    M->>T2: start() [daemon=True]
    M->>KB: start() [daemon=True]
    M->>M: bucle de espera mientras está en ejecución

    loop En ejecución
        T1->>T1: leer ser1 (in_waiting)
        T1->>T1: analizar línea por línea
        T1->>T1: escribir en ser2
        T1->>T1: vaciar keyboard_queue_port1 → ser1

        T2->>T2: leer ser2 (in_waiting)
        T2->>T2: analizar línea por línea
        T2->>T2: escribir en ser1
        T2->>T2: vaciar keyboard_queue_port2 → ser2

        KB->>KB: leer stdin
        KB->>KB: process_command()
        KB-->>T1: keyboard_queue_port1.put(cmd)
        KB-->>T2: keyboard_queue_port2.put(cmd)
    end

    M->>M: KeyboardInterrupt / running=False
    M->>M: disconnect()
```

Los tres hilos son hilos daemon. Si el hilo principal termina por cualquier motivo (p. ej., una excepción no controlada), el sistema operativo destruye los hilos daemon automáticamente — no es necesario un `join()` explícito.

---

## 5. Flujo de datos

### Relevo de puerto a puerto

```mermaid
flowchart TD
    A["ser1.read(in_waiting)"] --> B["Ampliar el búfer bytearray"]
    B --> C{"'\\n' en el búfer?"}
    C -->|sí| D["Extraer la línea completa"]
    D --> E["ser2.write(line)"]
    E --> F["ser2.flush()"]
    F --> G["Decodificar e imprimir\n[Puerto1→Puerto2]"]
    G --> C
    C -->|no| H{"¿el búfer > 100 bytes?"}
    H -->|sí| I["ser2.write(buffer)\nvaciar el búfer"]
    H -->|no| J["esperar 1 ms\nsiguiente iteración"]
    I --> J
```

> **Nota de diseño — búfer línea por línea.** FluidNC responde y envía G-code línea por línea (terminado en LF). El puente acumula bytes hasta encontrar un salto de línea antes de reenviarlos, lo que mantiene coherente la salida del registro. La protección de desbordamiento de 100 bytes evita que el búfer crezca sin límite si un dispositivo envía una línea muy larga sin un salto de línea final.

### Inyección de teclado

```mermaid
flowchart LR
    KB["hilo de teclado"] -->|"put(bytes)"| KQ["keyboard_queue_portN"]
    BT["bridge_data loop\n(source=portN)"] -->|"get_nowait()"| KQ
    BT --> W["source.write(cmd)\nsource.flush()"]
    W --> LOG["print [Teclado→PortN]"]
```

Los comandos de teclado se escriben siempre en el puerto **de origen** del hilo que posee esa cola de teclado, lo que mantiene la direccionalidad sin ambigüedad.

---

## 6. Entrada de teclado y procesamiento de comandos

### Modelo de selección de puerto

```mermaid
stateDiagram-v2
    [*] --> Port1 : destino predeterminado
    Port1 --> Port2 : escribir '2' / puerto2 / Ctrl+B / Ctrl+S / switch
    Port2 --> Port1 : escribir '1' / puerto1 / Ctrl+A / Ctrl+S / switch
```

### Envío de comandos integrado

| Entrada | Se envía al dispositivo | Nota |
|---|---|---|
| `status` | `?` + `\n` | Solicitud de estado en tiempo real de FluidNC/grbl |
| `home` | `$H` + `\n` | Ciclo de retorno a origen |
| `unlock` | `$X` + `\n` | Desbloqueo de alarma |
| `reset` | `0x18` (Ctrl+X) | Reinicio suave — no se añade salto de línea |
| `switch` / `1` / `2` | — | Cambia solo `target_port` |
| `help` | — | Imprime la referencia de comandos en stdout |
| `exit` | — | Establece `running = False` |
| *(cualquier otra cosa)* | texto sin procesar + `\n` | Se reenvía como un comando G-code |

### Manejo del teclado multiplataforma

```mermaid
flowchart TD
    A{¿Plataforma?}
    A -->|win32| B["msvcrt.kbhit()\nmsvcrt.getch()"]
    A -->|Unix/Mac| C["select.select(stdin)\nstdin.readline()"]
    B --> D["Carácter por carácter\nAcumulación de líneas\nAtajos Ctrl+A / Ctrl+B / Ctrl+S"]
    C --> E["Línea por línea\nreadline completo (tiempo de espera de select de 100 ms)"]
    D --> F[process_command]
    E --> F
```

La ruta de Windows acumula los caracteres manualmente para admitir la detección de teclas Ctrl y el manejo de retroceso. La ruta de Unix usa `select` con un tiempo de espera de 100 ms para un enfoque de readline más sencillo. Como resultado, en Unix todo el cambio de puerto debe hacerse con comandos de texto (`1`, `2`, `switch`) en lugar de atajos de Ctrl.

---

## 7. Configuración y CLI

### Argumentos

| Argumento | Predeterminado | Descripción |
|---|---|---|
| `port1` | *(obligatorio)* | Ruta del primer puerto serie |
| `port2` | *(obligatorio)* | Ruta del segundo puerto serie |
| `-b` / `--baudrate` | `115200` | Velocidad de baudios (debe coincidir con el ajuste de firmware del dispositivo) |
| `-t` / `--timeout` | `0.1` | Tiempo de espera de lectura en segundos |
| `--no-keyboard` | `False` | Desactiva el hilo de entrada de teclado; modo relé puro |
| `--list` | `False` | Enumera los puertos disponibles y sale |

### Dependencia

```bash
pip install pyserial
```

No hay otras dependencias en tiempo de ejecución más allá de la biblioteca estándar de Python.

---

## 8. Consideraciones sobre la plataforma

| Característica | Windows | Linux / macOS |
|---|---|---|
| Captura de caracteres del teclado | `msvcrt.kbhit()` + `msvcrt.getch()` | `select.select([sys.stdin], ...)` + `readline()` |
| Atajos Ctrl+tecla | `Ctrl+A` (Port1), `Ctrl+B` (Port2), `Ctrl+S` (switch) | Sin compatibilidad; use los comandos de texto `1`, `2`, `switch` |
| Formato de la ruta del puerto | `COM3`, `COM10`, ... | `/dev/ttyUSB0`, `/dev/ttyACM0`, ... |
| Modo crudo de la terminal | No es necesario | No es necesario |

---

## 9. Ajustes de la línea serie

Ambos puertos se abren con ajustes fijos idénticos, que coinciden con el valor predeterminado de UART de FluidNC / ESP32:

| Parámetro | Valor |
|---|---|
| Tamaño del byte | 8 bits |
| Paridad | Ninguna |
| Bits de parada | 1 |
| Control de flujo XON/XOFF | Desactivado |
| Control de flujo RTS/CTS | Desactivado |
| Control de flujo DTR/DSR | Desactivado |

Estos ajustes coinciden con el transporte serie del lado del firmware configurado en `main/modules/serial/esp3d_serial_config.h`. La velocidad en baudios es el único campo que puede requerir un ajuste mediante `-b` para coincidir con una configuración de firmware no predeterminada.

---

## 10. Ejemplos de uso

### Listar los puertos disponibles

```bash
python tools/bridge/serial_bridge.py --list
```

### Puente básico (Linux)

```bash
python tools/bridge/serial_bridge.py /dev/ttyUSB0 /dev/ttyUSB1
```

### Puente básico (Windows)

```bash
python tools/bridge/serial_bridge.py COM3 COM4
```

### Velocidad en baudios personalizada

```bash
python tools/bridge/serial_bridge.py /dev/ttyUSB0 /dev/ttyUSB1 -b 250000
```

### Puente silencioso — sin teclado, adecuado para canalizaciones por script

```bash
python tools/bridge/serial_bridge.py COM3 COM4 --no-keyboard
```

### Sesión interactiva — flujo de trabajo típico

```
╔════════════════════════════════════════════╗
║   FluidNC Serial Bridge - Bidirectional    ║
╚════════════════════════════════════════════╝

✓ Connected to /dev/ttyUSB0
✓ Connected to /dev/ttyUSB1
Bridge active!

G-code [Port1]> status          <- sends '?' to Port1
[Port1→Port2] <Idle|MPos:0.000,0.000,0.000|FS:0,0>

G-code [Port1]> 2               <- switch target to Port2
   -> Switched to Port2 (/dev/ttyUSB1)

G-code [Port2]> $I              <- send info request to Port2
[Port2→Port1] [VER:3.7.8 FluidNC]

G-code [Port2]> exit
✓ Serial bridge closed.
```

---

## 11. Relación con el firmware

El puente serie funciona íntegramente en el lado del PC: no tiene ninguna dependencia en tiempo de compilación del firmware ESP-IDF. Su papel en el flujo de trabajo de desarrollo es el siguiente:

```mermaid
graph LR
    subgraph Firmware["Firmware ESP32 (dispositivo)"]
        SC["ESP3DSerialClient\nmain/modules/serial/\nesp3d_serial_client.cpp"]
    end

    subgraph PC["PC de desarrollo"]
        SB["serial_bridge.py\n(este módulo)"]
        SIM["fw_simulator.py\n(tools_firmware_simulator)"]
        BT["fluidnc_bt.py / fluidnc_ble.py\n(tools_communication_clients_bt_clients)"]
    end

    SC <-->|"USB / UART"| SB
    SB <-->|"loopback / segundo puerto"| SIM
    SC <-->|"Bluetooth SPP/BLE"| BT
```

- **`ESP3DSerialClient`** (`main/modules/serial/esp3d_serial_client.cpp`) — la contraparte embebida que gestiona la UART en el ESP32 y ejecuta `esp3d_serial_rx_task` en su propia tarea de FreeRTOS. El puente se conecta a este dispositivo por USB.
- **`fw_simulator.py`** ([tools_firmware_simulator.md](tools_firmware_simulator.md)) — puede utilizarse como el segundo extremo del puente en lugar de un dispositivo físico, lo que permite pruebas de integración totalmente virtuales con respuestas simuladas de FluidNC, grbl u otros firmware.
- **Clientes BT** ([tools_communication_clients_bt_clients.md](tools_communication_clients_bt_clients.md)) — clientes de transporte alternativos cuando se prueba sobre Bluetooth SPP (`fluidnc_bt.py`, `grblhal_bt.py`) o BLE (`fluidnc_ble.py`) en lugar de UART.
- **Prueba de WebSocket** ([tools_communication_clients_websocket.md](tools_communication_clients_websocket.md)) — se utiliza cuando el transporte CNC es sobre WiFi TCP/WebSocket en lugar de serie.

> **Recordatorio sobre la exclusividad del transporte:** En la compilación de firmware predeterminada, la serie (UART) es el transporte CNC y WiFi da servicio a la interfaz WebUI/remota. `SOCKET_CLIENT_SERVICE` y la serie son mutuamente excluyentes a nivel de compilación, como exige `cmake/sanity_check.cmake`. Consulte `docs/architecture/connection_management.md` para conocer el modelo completo de conexiones.
