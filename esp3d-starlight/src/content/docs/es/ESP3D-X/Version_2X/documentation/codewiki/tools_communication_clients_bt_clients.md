---
title: "Herramientas de cliente de depuración Bluetooth (`tools/bt_client/`)"
---

# Herramientas de cliente de depuración Bluetooth (`tools/bt_client/`)

## Introducción

El módulo `tools_communication_clients_bt_clients` proporciona tres **herramientas ligeras de GUI de escritorio para el lado del desarrollador** que permiten probar y depurar los transportes de comunicación Bluetooth del mando CNC directamente desde un PC host. Cada herramienta reproduce una combinación concreta de firmware CNC × tecnología de transporte, y permite a los desarrolladores simular la conexión del mando, inspeccionar el tráfico sin procesar y reproducir secuencias de inicialización específicas del firmware, sin necesidad de grabar ni recompilar el firmware del mando.

| Archivo de herramienta | Transporte | Firmware de destino | Dependencia |
|---|---|---|---|
| `fluidnc_ble.py` | BLE (GATT) | FluidNC | `bleak` |
| `fluidnc_bt.py` | BT Classic SPP | FluidNC | `pyserial` |
| `grblhal_bt.py` | BT Classic SPP | grblHAL | `pyserial` |

Las tres herramientas comparten un patrón de diseño común: una **GUI de Tkinter** en el hilo principal, un **hilo de recepción en segundo plano** (o un hilo dedicado del bucle asyncio en el caso de BLE) y un registro en terminal con código de colores.

> **Alcance** — estas son utilidades de desarrollo solo para el lado del host. No se ejecutan en el ESP32. Para las implementaciones de transporte en el dispositivo, consulte [`tools_communication_clients.md`](tools_communication_clients.md) y los módulos de firmware documentados en [`Communication_Transports.md`](Communication_Transports.md).

---

## Descripción general de la arquitectura

```mermaid
graph TD
    subgraph "PC anfitrión - tools/bt_client/"
        BLE["fluidnc_ble.py\nFluidNcBle"]
        BTF["fluidnc_bt.py\nFluidNcBt"]
        BTG["grblhal_bt.py\nGrblHalBt"]
    end

    subgraph "Biblioteca de transporte"
        BLEAK["bleak\nCliente GATT BLE"]
        PYSERIAL_F["pyserial\nPuerto serie"]
        PYSERIAL_G["pyserial\nPuerto serie"]
    end

    subgraph "Radio / SO"
        BT_RADIO["Radio Bluetooth\n(anuncio BLE + GATT)"]
        COM_PORT["Puerto COM del SO\n(empareamiento BT Classic SPP)"]
    end

    subgraph "Firmware del mando - ESP32"
        BLE_FW["esp3d_bt_ble_client\nBLE GATT server\nservice 0xFFF0"]
        SPP_FW["esp3d_bt_serial_client\nSPP server"]
    end

    BLE   --> BLEAK      --> BT_RADIO --> BLE_FW
    BTF   --> PYSERIAL_F --> COM_PORT  --> SPP_FW
    BTG   --> PYSERIAL_G --> COM_PORT  --> SPP_FW
```

### Principios de diseño comunes a las tres herramientas

- **GUI Tkinter de una sola ventana** — no se necesita ningún framework de interfaz externo; se ejecuta en cualquier equipo donde esté instalado Python 3.
- **E/S sin bloqueo** — la recepción de datos se ejecuta en un hilo daemon (herramientas SPP) o en un hilo dedicado con un bucle de eventos asyncio (herramienta BLE); el hilo principal de Tkinter nunca se bloquea.
- **Registro con código de colores** — TX en cian, RX en verde, gris tenue para las líneas internas del registro del mando que empiezan por `[`, información en amarillo y errores en rojo.
- **Entradas con marca de tiempo** — cada línea del registro lleva el prefijo `HH:MM:SS`.
- **Precarga desde la CLI** — todas las herramientas aceptan argumentos posicionales opcionales para rellenar de antemano los campos de conexión y poder lanzarlas directamente con una configuración conocida.
- **Comprobación elegante de dependencias** — los paquetes de Python que falten se detectan en el momento de la importación y se muestran en un diálogo nativo antes de salir; el usuario no ve trazas de error crípticas.

---

## Componentes del módulo

### 1. `FluidNcBle` — cliente GATT BLE para FluidNC (`fluidnc_ble.py`)

#### Propósito
Se conecta al transporte BLE del mando (`ESP3DBTBleClient`) y ejecuta todo el flujo de arranque de FluidNC sobre BLE. Útil para verificar la entrega de notificaciones GATT, el fragmentado en escrituras sin respuesta y el descubrimiento de servicios desde un PC.

#### Mapa de servicios y características BLE

```mermaid
graph LR
    subgraph "Servicio GATT 0xFFF0"
        RX["Característica RX 0xFFF1\nNotificación - CNC a PC"]
        TX["Característica TX 0xFFF2\nEscritura - PC a CNC"]
    end
    PC["PC host\nFluidNcBle"] -- "write_gatt_char\nsin respuesta, fragmentos de 20 bytes" --> TX
    RX -- "callback de notificación BLE\n_on_notify" --> PC
```

| UUID | Dirección | Propiedad GATT | Descripción |
|---|---|---|---|
| `0000fff0-0000-1000-8000-00805f9b34fb` | — | Primary Service | Servicio BLE de FluidNC |
| `0000fff1-0000-1000-8000-00805f9b34fb` | CNC → PC | Notify | RX — el mando CNC envía las respuestas de CNC |
| `0000fff2-0000-1000-8000-00805f9b34fb` | PC → CNC | Write (no-resp) | TX — el host envía G-code / comandos |
| `00002a00-0000-1000-8000-00805f9b34fb` | solo escaneo | Read | Generic Access / Device Name (resolución del nombre durante el escaneo) |

#### Modelo de hilos

```mermaid
sequenceDiagram
    participant UI as Hilo principal de Tkinter
    participant BLE as Hilo del bucle asyncio de BLE
    participant Radio as Radio BLE / mando CNC

    UI->>BLE: _schedule(coro) mediante run_coroutine_threadsafe
    BLE->>Radio: BleakClient.connect()
    Radio-->>BLE: conectado
    BLE->>Radio: start_notify(RX_CHAR_UUID, _on_notify)
    BLE->>UI: root.after(0, _on_connected, addr)

    Radio-->>BLE: notificación (datos de CNC)
    BLE->>UI: root.after(0, _log, "RX: ...", tag)

    UI->>BLE: _schedule(_do_write(data))
    BLE->>Radio: write_gatt_char(TX_CHAR_UUID, chunk 0-20 bytes)
    BLE->>Radio: write_gatt_char(TX_CHAR_UUID, chunk 20-40 bytes)
```

- El bucle asyncio de BLE se ejecuta de forma permanente en un hilo daemon (`_ble_thread`), iniciado una sola vez en la construcción.
- Todas las corrutinas de BLE se envían desde el hilo de la interfaz mediante `_schedule()` → `asyncio.run_coroutine_threadsafe`.
- Todas las actualizaciones de la interfaz desde el hilo de BLE usan `root.after(0, …)` para volver de forma segura al hilo de Tkinter.

#### Fragmentación de escritura según el MTU
La escritura BLE sin respuesta está limitada por el MTU ATT negociado. `FluidNcBle` utiliza un **valor predeterminado conservador de 20 bytes** (la carga útil mínima garantizada por la especificación BLE) y divide cada escritura:

```python
mtu = 20  # safe BLE default
for i in range(0, len(data), mtu):
    chunk = data[i: i + mtu]
    await self._client.write_gatt_char(TX_CHAR_UUID, chunk, response=False)
```

#### Flujo de escaneo BLE

```mermaid
flowchart TD
    A[El usuario hace clic en Scan] --> B["BleakScanner.discover\nreturn_adv=True - 8 s de tiempo de espera"]
    B --> C{¿Dispositivos\nsin nombre?}
    C -- Sí --> D["_query_device_name\nconexión GATT breve\nlectura de 0x2A00 - 3 s de tiempo de espera por dispositivo"]
    D --> E[Combinar los nombres resueltos]
    C -- No --> E
    E --> F["Orden:\n1. tiene el servicio 0xFFF0 marcado con estrella\n2. RSSI descendente"]
    F --> G["Rellenar el Combobox\nPreseleccionar el primer dispositivo marcado con estrella"]
```

#### Métodos principales

| Método | Descripción |
|---|---|
| `_start_scan` / `_do_scan` | Escaneo BLE pasivo+activo, resolución de nombres, filtrado de servicios |
| `_query_device_name` | Se conecta brevemente y lee el GATT Device Name (0x2A00) para los dispositivos sin nombre |
| `_toggle_connect` / `_do_connect` | Conexión con `disconnected_callback`; inicia notify en el carácter RX |
| `_do_disconnect` | Desconexión controlada; libera la referencia `_client` |
| `_on_notify` | Controlador de notificaciones BLE; acumula bytes en `_rx_buf` y los envía al encontrar `\n` |
| `_do_write` | Escritura asíncrona con fragmentación en chunks de 20 bytes MTU |
| `_send_raw` | Envía `bytes` ya construidos (se usa para comandos de un solo byte en tiempo real) |
| `_send_text_direct` | Envía un comando de texto UTF-8 con nombre al que añade `\n` |
| `_send_text` | Lee el campo de entrada de comandos y lo envía como texto + `\n` |
| `_send_full_sequence` | Repite `INIT_COMMANDS` en un hilo daemon con intervalos de 300 ms |
| `_send_hex` | Analiza tokens hex separados por espacios y llama a `_send_raw` |

---

### 2. `FluidNcBt` — Cliente SPP de Bluetooth clásico para FluidNC (`fluidnc_bt.py`)

#### Propósito
Se conecta al transporte serie BT del mando CNC (`ESP3DBTSerialClient`) a través del puerto COM del sistema operativo que se crea cuando se empareja un dispositivo SPP de Bluetooth clásico. Reproduce la secuencia de inicio del mando para validar el handshake completo de FluidNC sobre SPP.

#### Modelo de hilos

```mermaid
sequenceDiagram
    participant UI as Hilo principal de Tkinter
    participant RX as recv_thread daemon
    participant Port as serial.Serial

    UI->>Port: serial.Serial(port, baud, timeout=1)
    UI->>RX: threading.Thread(_recv_loop).start()

    loop Bucle de recepción
        RX->>Port: ser.read(256) bloqueante con timeout de 1 s
        Port-->>RX: bytes del mando
        RX->>UI: root.after(0, _log, "RX: ...", tag)
    end

    UI->>Port: ser.write(data) - hilo de la interfaz de usuario, escritura pequeña no bloqueante
```

- `_recv_loop` se ejecuta en un hilo daemon; lee hasta 256 bytes a la vez, agrupa por líneas en `\n` y envía a la interfaz mediante `root.after`.
- Todas las escrituras son síncronas en el hilo de la interfaz. Las escrituras serie son pequeñas (líneas de un solo comando) y no bloquean la interfaz de forma perceptible.

#### Secuencia de inicio de FluidNC
La herramienta replica la secuencia exacta de comandos que envía el mando CNC al iniciarse:

| Orden | Comando | Propósito |
|---|---|---|
| 1 | `$I` | Identificar la información de compilación del firmware |
| 2 | `$Report/Interval=100` | Establecer el intervalo de informe automático en 100 ms |
| 3 | `$planner_blocks` | Consultar el tamaño del búfer del planificador |
| 4 | `$10=3` | Habilitar los informes de estado completos |

El botón **▶ Full sequence** ejecuta estos comandos con intervalos de 200 ms entre comandos en un hilo daemon, para evitar bloquear la interfaz.

#### Métodos principales

| Método | Descripción |
|---|---|
| `_refresh_ports` | Enumera los puertos serie disponibles mediante `serial.tools.list_ports` |
| `_connect` | Abre `serial.Serial` e inicia el hilo `_recv_loop` |
| `_disconnect` | Detiene el bucle de recepción, cierra el puerto y restablece el estado de la interfaz |
| `_recv_loop` | Hilo daemon: lee, agrupa por líneas y envía a la interfaz |
| `_send_raw` | Escribe bytes sin procesar (se usa para comandos de un solo byte en tiempo real) |
| `_send_text_direct` | Escribe un comando de texto UTF-8 con nombre + `\n` |
| `_send_text` | Lee el campo de entrada de comandos y lo envía como texto + `\n` |
| `_send_hex` | Analiza tokens hexadecimales separados por espacios y llama a `_send_raw` |
| `_send_full_sequence` | Reproduce `INIT_COMMANDS` en un hilo daemon con intervalos de 200 ms |

---

### 3. `GrblHalBt` — cliente SPP de BT Classic para grblHAL (`grblhal_bt.py`)

#### Propósito
Se conecta al transporte serie BT del mando CNC cuando el mando está dirigido al firmware **grblHAL**. grblHAL utiliza comandos adicionales de un solo byte en tiempo real, más allá del conjunto estándar de grbl, en particular las alternancias de modo MPG y de Auto-Report. Esta herramienta expone esos comandos específicos de grblHAL directamente mediante botones dedicados.

#### Conjunto de comandos en tiempo real de grblHAL

| Etiqueta del botón | Valor del byte | Significado en grblHAL |
|---|---|---|
| `0x87 — Status report all` | `\x87` | Informe de estado ampliado (todos los campos) |
| `0x8B — MPG toggle` | `\x8B` | Alterna el modo MPG (Manual Pulse Generator) |
| `0x8C — AR toggle` | `\x8C` | Alterna el modo Auto-Report |
| `0x18 — Soft reset` | `\x18` | Reinicio suave (igual que en grbl estándar) |
| `! — Feed hold` | `!` | Pausa de avance |
| `~ — Cycle start` | `~` | Inicio de ciclo / reanudar |
| `0x85 — Jog cancel` | `\x85` | Cancelar el jog |
| `? — Status query` | `?` | Consulta de estado en línea |

> **Nota:** `0x8B` (alternancia de MPG) es especialmente importante para los flujos de trabajo con el mando CNC. grblHAL requiere que se reclame el token de MPG antes de aceptar comandos de jog desde un mando externo. Este botón permite a los desarrolladores confirmar el intercambio de tokens sin necesidad de tener un mando físico presente.

#### Modelo de hilos
Idéntico a `FluidNcBt`: un hilo daemon de recepción lee del puerto serie y envía las líneas al hilo de la interfaz mediante `root.after`. Todas las escrituras son síncronas en el hilo de la interfaz.

#### Métodos principales

| Método | Descripción |
|---|---|
| `_refresh_ports` | Enumera los puertos COM mediante `serial.tools.list_ports` |
| `_connect` / `_disconnect` | Abrir/cerrar `serial.Serial`, gestionar el hilo de recepción |
| `_recv_loop` | Hilo daemon: lee, agrupa por líneas y envía (todo el RX se muestra en verde lima, sin distinción de registro atenuado) |
| `_send_raw` | Escribe bytes sin procesar con una línea de registro en formato hexadecimal |
| `_send_text` | Lee el campo de entrada y lo envía como texto UTF-8 + `\n` |
| `_send_hex` | Analiza tokens hexadecimales separados por espacios y llama a `_send_raw` |

---

## Comparación de funciones entre herramientas

| Función | `fluidnc_ble.py` | `fluidnc_bt.py` | `grblhal_bt.py` |
|---|:---:|:---:|:---:|
| GUI de Tkinter | ✓ | ✓ | ✓ |
| Registro con marcas de tiempo y código de color | ✓ | ✓ | ✓ |
| Entrada manual de comandos de texto | ✓ | ✓ | ✓ |
| Envío de bytes hexadecimales | ✓ | ✓ | ✓ |
| Comandos de un solo byte en tiempo real | ✓ | ✓ | ✓ |
| Botón para borrar el registro | ✓ | ✓ | ✓ |
| Precarga de argumentos de CLI | ✓ | ✓ | ✓ |
| Diálogo de dependencia faltante | ✓ | ✓ | ✓ |
| Escáner de dispositivos BLE (RSSI + filtro de servicio) | ✓ | — | — |
| Resolución del nombre del dispositivo GATT (0x2A00) | ✓ | — | — |
| Hilo del bucle de eventos asyncio | ✓ | — | — |
| Fragmentación de escrituras de 20 bytes consciente de la MTU | ✓ | — | — |
| Suscripción a Notify en la característica RX | ✓ | — | — |
| Enumeración de puertos COM | — | ✓ | ✓ |
| Selector de velocidad en baudios (9600–921600) | — | ✓ | ✓ |
| Reproducción de la secuencia de inicio de FluidNC | ✓ | ✓ | — |
| Estilo de registro atenuado para las líneas `[…]` del mando | ✓ | ✓ | — |
| Botones de alternancia MPG / AR de grblHAL | — | — | ✓ |

---

## Diagramas de flujo de datos

### Cliente BLE (`fluidnc_ble.py`)

```mermaid
sequenceDiagram
    participant User
    participant UI as Interfaz Tkinter
    participant BLE as Hilo asyncio BLE
    participant Pendant as Servidor GATT BLE del mando ESP32

    User->>UI: Haga clic en Scan
    UI->>BLE: _schedule(_do_scan)
    BLE->>Pendant: BleakScanner.discover 8 s
    Pendant-->>BLE: Anuncio - servicio 0xFFF0
    BLE->>UI: _on_scan_done - Dispositivo con asterisco preseleccionado en el Combobox

    User->>UI: Haga clic en Connect
    UI->>BLE: _schedule(_do_connect(addr))
    BLE->>Pendant: BleakClient.connect()
    Pendant-->>BLE: Conectado
    BLE->>Pendant: start_notify(0xFFF1, _on_notify)
    BLE->>UI: _on_connected - estado "Conectado" lima

    User->>UI: Haga clic en "? Status query"
    UI->>BLE: _schedule(_do_write(b"?"))
    BLE->>Pendant: write_gatt_char(0xFFF2, b"?")
    Pendant-->>BLE: notify(0xFFF1, b"<Idle|MPos:...>\n")
    BLE->>UI: root.after(0, _log, "RX: <Idle|...>", "rx")
    UI->>User: Línea lima en el registro
```

### Clientes SPP (`fluidnc_bt.py` / `grblhal_bt.py`)

```mermaid
sequenceDiagram
    participant User
    participant UI as Interfaz Tkinter
    participant RX as recv_thread
    participant Port as serial.Serial
    participant Pendant as ESP32 Pendant BT SPP Server

    User->>UI: Haga clic en Connect - COM5 a 115200
    UI->>Port: serial.Serial("COM5", 115200, timeout=1)
    UI->>RX: Iniciar el daemon de recv_thread

    loop Bucle de recepción
        RX->>Port: ser.read(256)
        Port-->>RX: bytes del mando
        RX->>UI: root.after(0, _log, "RX: ...", tag)
    end

    User->>UI: Haga clic en "! Feed hold"
    UI->>Port: ser.write(b"!")
    UI->>UI: _log("TX: [! Feed hold]  bytes: 21", "tx")

    User->>UI: Haga clic en Full sequence
    UI->>UI: iniciar hilo daemon
    loop INIT_COMMANDS con un intervalo de 200 ms
        UI->>Port: ser.write("$I\n")
        UI->>Port: ser.write("$Report/Interval=100\n")
        UI->>Port: ser.write("$planner_blocks\n")
        UI->>Port: ser.write("$10=3\n")
    end
```

---

## Equivalentes del transporte de firmware

Estas herramientas de escritorio ponen a prueba los módulos de firmware correspondientes en el dispositivo:

| Herramienta de escritorio | Módulo de firmware | Ruta de origen |
|---|---|---|
| `fluidnc_ble.py` | `ESP3DBTBleClient` | `main/modules/bt_ble/esp3d_bt_ble_client.cpp` |
| `fluidnc_bt.py` | `ESP3DBTSerialClient` | `main/modules/bt_serial/esp3d_bt_serial_client.cpp` |
| `grblhal_bt.py` | `ESP3DBTSerialClient` | `main/modules/bt_serial/esp3d_bt_serial_client.cpp` |

El servidor GATT BLE en el lado del firmware registra el mismo servicio (`0xFFF0`) y las mismas características (`0xFFF1` notify, `0xFFF2` write) a las que se conecta `fluidnc_ble.py`. El servidor SPP que expone `ESP3DBTSerialClient` es con el que el sistema operativo empareja y que presenta como puerto COM a `fluidnc_bt.py` y `grblhal_bt.py`.

Consulte [`bluetooth_ble.md`](bluetooth_ble.md) y [`bluetooth_serial.md`](bluetooth_serial.md) para conocer el ciclo de vida en el dispositivo, los detalles de las tareas de FreeRTOS y la máquina de estados de la conexión.

> **Recordatorio de restricción de compilación** — Bluetooth y WiFi son mutuamente excluyentes en esta placa (sin PSRAM). Una compilación para un mando con un transporte BT activo tendrá el WiFi desactivado. Consulte `cmake/sanity_check.cmake` y la matriz de recursos de funciones en la documentación del proyecto.

---

## Dependencias e instalación

```mermaid
graph LR
    BLE_TOOL["fluidnc_ble.py"] --> BLEAK["bleak\npip install bleak"]
    BT_TOOL1["fluidnc_bt.py"] --> PYSERIAL["pyserial\npip install pyserial"]
    BT_TOOL2["grblhal_bt.py"] --> PYSERIAL
    BLEAK --> TKINTER["tkinter\nPython stdlib - no requiere instalación"]
    PYSERIAL --> TKINTER
```

| Herramienta | Comando de instalación | Python mínimo |
|---|---|---|
| `fluidnc_ble.py` | `pip install bleak` | 3.8 |
| `fluidnc_bt.py` | `pip install pyserial` | 3.6 |
| `grblhal_bt.py` | `pip install pyserial` | 3.6 |

`tkinter` forma parte de la biblioteca estándar de Python. En Linux Debian/Ubuntu puede que necesite un paquete aparte: `sudo apt install python3-tk`.

---

## Uso

### `fluidnc_ble.py`

```bash
# Interactive — open GUI, scan for devices manually
python tools/bt_client/fluidnc_ble.py

# Pre-seed with a known MAC address (skips the scan step)
python tools/bt_client/fluidnc_ble.py AA:BB:CC:DD:EE:FF

# Pre-seed with a device label as shown in the scan combobox
python tools/bt_client/fluidnc_ble.py "FluidNC BLE  [AA:BB:CC:DD:EE:FF]"
```

**Flujo de trabajo típico:**
1. Haga clic en **Escanear** — recopila anuncios BLE durante 8 s y resuelve los nombres mediante GATT para los dispositivos sin nombre.
2. Los dispositivos que anuncian el servicio `0xFFF0` se marcan con **★** y se ordenan al principio; seleccione uno.
3. Haga clic en **Conectar** — se suscribe a las notificaciones en `0xFFF1` (característica RX).
4. Use **Comandos en tiempo real** para el control instantáneo de un solo byte (`?`, `!`, `~`, reinicio suave, cancelación de jog).
5. Use los botones individuales de **Secuencia de inicio** o **▶ Secuencia completa** para reproducir el flujo de inicio del mando CNC.
6. Escriba G-code arbitrario o comandos `$` en el campo **Comando** y pulse Intro o **Enviar**.
7. Use el campo **Hex** para inyectar bytes sin procesar (p. ej. `18` para el reinicio suave `\x18`).

### `fluidnc_bt.py`

```bash
# Interactive
python tools/bt_client/fluidnc_bt.py

# Pre-seed COM port only (baud defaults to 115200)
python tools/bt_client/fluidnc_bt.py COM5

# Pre-seed COM port and baud rate
python tools/bt_client/fluidnc_bt.py COM5 115200
```

**Nota sobre la plataforma:** En Windows, empareje el mando mediante *Bluetooth & devices → Add device*. Después del emparejamiento, aparece un nuevo puerto COM en el Administrador de dispositivos, en *Ports (COM & LPT)*. En Linux/macOS, use la pila BlueZ (`rfcomm bind`) o la API de D-Bus de BlueZ para crear un dispositivo `/dev/rfcomm*` y selecciónelo en el desplegable.

### `grblhal_bt.py`

```bash
# Interactive
python tools/bt_client/grblhal_bt.py

# Pre-seed COM port
python tools/bt_client/grblhal_bt.py COM5

# Pre-seed COM port and baud rate
python tools/bt_client/grblhal_bt.py COM5 115200
```

**Flujo de trabajo del token MPG de grblHAL:**
1. Conéctese al puerto COM SPP del mando.
2. Haga clic en **0x8B — MPG toggle** para reclamar el token del mando MPG.
3. El firmware responde con un informe de estado que confirma que el modo MPG está activo.
4. Envíe comandos de jog o use `?` para sondear el estado.
5. Vuelva a hacer clic en **0x8B** para liberar el token al terminar.

---

## Esquema de colores del registro

Las tres herramientas usan la misma convención de colores:

| Color | Etiqueta | Significado |
|---|---|---|
| Cian | `tx` | Datos enviados por el PC al mando |
| Verde lima | `rx` | Respuestas del firmware CNC recibidas del mando |
| Gris oscuro `#606060` | `rx_log` | Líneas de registro interno del mando que empiezan por `[` — solo en las herramientas de FluidNC |
| Amarillo | `info` | Eventos de conexión, resultados de escaneo, encabezados de secuencia |
| Rojo | `err` | Errores, pérdida de conexión, entrada no válida |

---

## Documentación relacionada

- [`tools_communication_clients.md`](tools_communication_clients.md) — módulo principal; descripción general de todas las herramientas de clientes de comunicación
- [`tools_communication_clients_serial_bridge.md`](tools_communication_clients_serial_bridge.md) — `tools/bridge/serial_bridge.py`
- [`bluetooth_ble.md`](bluetooth_ble.md) — módulo de firmware `ESP3DBTBleClient` en el dispositivo (ciclo de vida del servidor GATT, tarea de FreeRTOS)
- [`bluetooth_serial.md`](bluetooth_serial.md) — módulo de firmware `ESP3DBTSerialClient` en el dispositivo (ciclo de vida del servidor SPP, callbacks de GAP/SPP)
- [`Communication_Transports.md`](Communication_Transports.md) — descripción general de todos los módulos de transporte
- [`tools_firmware_simulator.md`](tools_firmware_simulator.md) — simulador de firmware CNC en el PC (serie, herramienta complementaria)
