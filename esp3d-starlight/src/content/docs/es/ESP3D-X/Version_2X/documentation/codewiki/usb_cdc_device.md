---
title: "Módulo del dispositivo USB CDC"
---

# Módulo del dispositivo USB CDC

## Propósito y alcance del módulo

El módulo de **dispositivo USB CDC** permite que un PC se comunique con la placa a través de su puerto USB nativo (solo ESP32-S2 / S3). La placa es el **dispositivo** USB: el PC ve dos puertos serie CDC-ACM. Es lo contrario del módulo [USB serie](usb_serial.md), donde la placa es el **host** USB de un chip USB-serie de un controlador CNC.

Dos capas:

| Capa | Ruta | Función |
|---|---|---|
| Controlador | `hardware/drivers_usb_device/usb_cdc_device/` | Único propietario de TinyUSB (`espressif/esp_tinyusb ^1`): instalación, descriptores, ambas interfaces CDC, callback de RX, lectura / escritura de bajo nivel |
| Cliente | `main/modules/usb_cdc_device/` | `ESP3DUsbCdcDeviceClient` (`usbCdcDeviceClient`): un `ESP3DClient` en CDC #0 con su propia tarea |

| Puerto CDC | Constante | Usado por |
|---|---|---|
| CDC #0 | `USB_CDC_DEVICE_PORT_COMMAND` | `ESP3DUsbCdcDeviceClient` (esta página) |
| CDC #1 | `USB_CDC_DEVICE_PORT_LOG` | backend de log 5 (`main/modules/log/usb_cdc/`, ver [logging_backends](logging_backends.md)) |

El cliente tiene dos funciones, elegidas según el cliente de salida CNC seleccionado:

| Función | Cuándo | Comportamiento |
|---|---|---|
| **Canal de comandos** (predeterminado) | El cliente de salida no es `usb_cdc_device` | Un terminal de PC envía comandos ESP3D y G-code, recibe las respuestas directas y una copia de seguimiento de los envíos `all_clients` mientras mantiene el puerto abierto (DTR). Mismo modelo que el cliente `socket_server` de telnet |
| **Enlace CNC** | `[ESP950]USB-CDC` (cliente de salida `usb_cdc_device`) | El host USB es el lado de la máquina. Mismo contrato que el cliente `usb_serial`: comando de inicialización una vez por conexión, ciclo de ping / inactividad, estado de la conexión, todas las líneas de G-code encoladas (sin descarte por observador). El host debe activar DTR |

Marca de funcionalidad: `ESP3D_USB_CDC_DEVICE_FEATURE` (desde la opción raíz `USB_CDC_DEVICE_SERVICE`). Placas que la usan hoy: [ESP32-S3-Touch-LCD-1.47](esp32_s3_touch_lcd_1_47.md) y [ESP32-S3-LCD-1.47B](esp32_s3_lcd_1_47b.md).

---

## Descripción general de la arquitectura

```mermaid
graph TD
    PC["PC: terminal o software host\ndos puertos CDC-ACM"]

    subgraph DRV["hardware/drivers_usb_device/usb_cdc_device"]
        TUSB["tarea TinyUSB\nesp_tinyusb"]
        RXCB["usb_cdc_device_rx_cb\nsolo copia"]
        RING["búfer de flujo estático\n1 KB, solo CDC #0"]
        API["usb_cdc_device_read / write\nusb_cdc_device_connected"]
    end

    subgraph CLI["main/modules/usb_cdc_device"]
        TASK["esp3d_usb_cdc_task\nreadData + handle"]
        CLIENT["ESP3DUsbCdcDeviceClient\ncolas RX / TX"]
    end

    LOG["backend de log 5\nCDC #1"]
    CMD["esp3dCommands"]
    STREAM["ESP3DXStream\ngcode host"]

    PC <--> TUSB
    TUSB --> RXCB --> RING
    RING --> API
    API --> TASK
    TASK --> CLIENT
    CLIENT -->|"canal de comandos: destino stream"| CMD
    CLIENT -->|"enlace CNC: destino all_clients"| STREAM
    CMD -->|"respuestas + copias de seguimiento"| CLIENT
    STREAM -->|"G-code, función de enlace CNC"| CLIENT
    CLIENT -->|"writeTxMsg"| API
    LOG --> API
```

---

## Estructura de directorios

```
hardware/drivers_usb_device/usb_cdc_device/
├── CMakeLists.txt          # REQUIRES esp3d_log, PRIV_REQUIRES esp_tinyusb
├── idf_component.yml       # espressif/esp_tinyusb: "^1", idf >= 5.0
├── usb_cdc_device.c
└── usb_cdc_device.h

main/modules/usb_cdc_device/
├── esp3d_usb_cdc_device_client.cpp
└── esp3d_usb_cdc_device_client.h
```

`hardware/drivers_usb_device` lo añade `board_config.cmake` de la placa a `EXTRA_COMPONENT_DIRS` solo cuando `USB_CDC_DEVICE_SERVICE=ON`; `main/CMakeLists.txt` añade `modules/usb_cdc_device` con la misma opción.

---

## Capa de controlador (`usb_cdc_device.c`)

Protecciones en tiempo de compilación: `#error` si no hay un controlador USB OTG (`SOC_USB_OTG_SUPPORTED`) o con `CONFIG_TINYUSB_CDC_COUNT < 2`.

| Función | Comportamiento |
|---|---|
| `usb_cdc_device_init()` | Idempotente. Crea el búfer estático de flujo RX (`USB_CDC_DEVICE_RX_BUFFER_SIZE` 1024 bytes), instala TinyUSB con descriptores NULL (valores predeterminados de Kconfig: VID de Espressif, esquema de PID de TinyUSB, cadenas del sdkconfig de la placa), alimentado por el bus, sin monitorización de VBUS, y a continuación inicializa CDC #0 y CDC #1 con el mismo callback RX. Nunca se desinstala en tiempo de ejecución |
| `usb_cdc_device_connected(port)` | `tud_ready()` (enumerado, no suspendido) **y** `tud_cdc_n_connected(port)` (DTR activado) |
| `usb_cdc_device_read(port, buf, len, timeout_ms)` | Solo CDC #0: lee el búfer de flujo y espera como máximo `timeout_ms` al primer byte. Cualquier otro puerto devuelve 0 |
| `usb_cdc_device_write(port, data, len, timeout_ms)` | Devuelve 0 de inmediato si el puerto no está conectado. Encola con `tinyusb_cdcacm_write_queue()` y envía con un `tinyusb_cdcacm_write_flush(itf, 0)` no bloqueante; cuando la FIFO TX está llena, espera un tick y reintenta hasta `timeout_ms` o hasta la desconexión. Devuelve los bytes encolados (es posible una escritura parcial) |
| `usb_cdc_device_rx_overruns()` | Bytes perdidos en CDC #0 porque el búfer de flujo estaba lleno |

Callback RX (contexto de tarea de TinyUSB): lee bloques de 64 bytes hasta que la interfaz esté vacía; los bytes de CDC #0 van al búfer de flujo sin bloquear (el exceso se contabiliza como desbordamientos); la entrada de CDC #1 se vacía y se descarta para que el host nunca se detenga. Sin asignaciones, sin bloqueos, sin registro en el callback.

**Propiedad del PHY USB.** Una vez instalado, TinyUSB es el propietario del PHY USB: USB-Serial-JTAG y el auto-reset de esptool desaparecen, y para grabar el firmware se necesitan BOOT + RESET. Por eso, `sdkconfig.usb_cdc_device` de la placa establece `CONFIG_ESP_CONSOLE_SECONDARY_NONE=y` (la consola principal sigue en UART0; la consola nunca se enruta a un puerto TinyUSB).

---

## Capa de cliente (`ESP3DUsbCdcDeviceClient`)

### Lifecycle

| Quien llama | Cuándo | Llamada |
|---|---|---|
| `ESP3DX::begin()` (`main/core/esp3d_x.cpp`) | después de `esp3dXstream.begin()`, si el cliente aún no se ha iniciado | al poner `esp3d_usb_cdc_on` en ON → `usbCdcDeviceClient.begin()`; OFF → solo `usb_cdc_device_init()` (el puerto de registro CDC #1 sigue funcionando). Un error no impide el arranque |
| `ESP3DXStream` (`main/modules/gcode_host/esp3d_x_stream.cpp`) | el cliente de salida es `usb_cdc_device` | `begin()` independientemente de lo que indique `[ESP935]`; `end()` cuando cambia el cliente de salida |
| `[ESP935]ENABLE` | cliente no iniciado | guarda ON y después `begin()` |
| `[ESP935]CLOSE` | | `end()` después de enviar la respuesta (para que un terminal en el propio puerto USB la reciba) |

`begin()`: primero `end()`, `usb_cdc_device_init()`, límite de la cola RX de 4096 bytes, mutexes RX / TX y a continuación la tarea `esp3d_usb_cdc_task` (`ESP3D_USB_CDC_DEVICE_TASK_SIZE`, `_PRIORITY`, `_CORE` del `tasks_def.h` de la placa: 4096 bytes, 5, núcleo 0 en las placas de 1.47"). Cada ruta de error destruye lo que se ha creado.

`end()`: detiene el bucle de la tarea, vacía ambas colas, espera hasta 1 s a que la tarea salga (después la elimina a la fuerza) y a continuación destruye los mutexes. Una llamada desde la propia tarea del cliente (un comando procesado por la misma tarea) no espera: el bucle ve `_isRunning == false` y sale. El controlador TinyUSB permanece instalado.

### Bucle de la tarea

```mermaid
flowchart TD
    LOOP["esp3d_usb_cdc_task"] --> RD["readData()"]
    RD --> SES{"¿conectado != _session?"}
    SES -->|sí| SC["sessionChanged()"]
    SES -->|no| READ
    SC --> READ["usb_cdc_device_read\n64 bytes, esperar 10 ms"]
    READ --> OVR{"¿nuevos desbordamientos?"}
    OVR -->|sí| LOST["aviso + esp3d_rx_buffer_lost()"]
    OVR -->|no| CON
    LOST --> CON{"¿conectado?"}
    CON -->|no| HD
    CON -->|sí| LINE["ensamblar líneas\nenviar a la cola RX"]
    LINE --> HD["handle()\n1 mensaje RX, hasta 8 mensajes TX\nkeep-alive del enlace CNC"]
    HD --> LOOP
```

### Ensamblado de líneas (`readData()`)

- Búfer estático `_line[ESP3D_USB_CDC_DEVICE_RX_BUFFER_SIZE + 1]` (512 en las placas de 1.47"): sin asignación en la ruta de RX.
- Una línea termina en `\n` o `\r`, o cuando el búfer está lleno. Un carácter de fin aislado (la segunda mitad de `\r\n`, línea vacía) se omite.
- Una línea parcial sin carácter de fin se envía tras 1500 ms de inactividad (`RX_FLUSH_TIME_OUT`), como hace telnet.
- **Solo canal de comandos:** un byte en tiempo real (ver `esp3d_rx_is_line_start_realtime()`: `?` `!` `~` `0x18`, cualquier byte ≥ `0x80`, lista de destinos) al **inicio** de una línea se envía de inmediato como un mensaje de un byte en tiempo real y de prioridad alta (omite la cola del host gcode, ver `docs/architecture/esp3d_message_priority_system.md`). Dentro de una línea sigue siendo datos (un comando o una contraseña pueden contener `!` o `?`). En la función de enlace CNC, los bytes son salida del controlador, nunca comandos.
- Los comandos solo se aceptan dentro de una sesión (DTR activado).
- Los desbordes del controlador (anillo estático lleno aunque el montículo pueda estar bien) son el caso B del modelo de desbordamiento ([esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)): `esp3d_rx_buffer_lost(usb_cdc_device)` purga los comandos encolados de esa fuente; en el enlace CNC se restablece el flujo y los flujos se detienen (una respuesta perdida puede ser un `ok`).

### Enrutamiento de mensajes RX (`pushMsgToRxQueue()`)

1. Admisión con poca memoria (`rxAdmit()`) antes de cualquier asignación: una línea rechazada se descarta a propósito.
2. Autenticación (solo cuando `ESP3D_AUTHENTICATION_FEATURE` y no `ESP3D_DISABLE_SERIAL_AUTHENTICATION_FEATURE`, solo en el canal de comandos): cada línea pasa por `esp3dCommands.checkCommandChannelLine(_authLevel, ...)`. Un invitado solo puede enviar comandos ESP; una línea rechazada recibe `error: authentication required, use [ESP500] pwd=<password>`. El nivel se mantiene hasta que el puerto se cierre, `[ESP500]LOGOUT` (`logout()`) o una contraseña incorrecta.
3. Destino del mensaje: `stream` en el canal de comandos; `all_clients` en el enlace CNC (difusión de la salida del controlador, como la del cliente serie, de modo que el host gcode y las consolas la reciben). Origen `usb_cdc_device`, tipo `unique`.
4. Cola de RX llena: los mensajes más antiguos se procesan de inmediato hasta que haya espacio y luego se reintenta una vez; un fallo final llama a `esp3d_rx_line_lost()`.

### Ruta de TX

- `process(msg)`:
  - una respuesta a un comando escrito en este puerto se envía de inmediato (`sendOwnAnswer()`); una respuesta larga desbordaría la cola;
  - **enlace CNC**: encolado por prioridad, nunca descartado por tamaño (el control de flujo del host gcode limita el volumen); un fallo de la cola llama a `esp3d_tx_line_lost()`;
  - **canal de comandos, invitado**: solo respuestas del origen `command`, sin flujo de máquina ni otras copias de seguimiento;
  - **canal de comandos**: la copia de seguimiento se descarta cuando excedería el límite de la cola de TX (política de observador, como telnet), se cuenta y se informa como máximo una vez por segundo (`USB CDC terminal too slow: N message(s) dropped`).
- `writeTxMsg()`: `usb_cdc_device_write(CDC #0, ..., 100 ms)`. En el enlace CNC, una escritura parcial (el host dejó de leer, puerto cerrado) llama a `esp3d_tx_line_lost()`: flujo restablecido, flujos detenidos, nunca una línea de G-code truncada en silencio.
- `esp3dCommands` (`main/core/esp3d_commands.cpp`): los envíos `all_clients` se copian a este cliente mientras haya un terminal conectado, nunca de vuelta a su origen, y nunca cuando `usb_cdc_device` es la salida CNC (las copias llegarían al controlador como G-code).

### Sesiones (`sessionChanged()`)

Un cambio en `usb_cdc_device_connected(CDC #0)` (DTR activado / desactivado, desconexión, suspensión) inicia una sesión limpia: se descarta la línea parcial y la autenticación vuelve a invitado.

| Función | Puerto abierto | Puerto cerrado |
|---|---|---|
| Canal de comandos | Texto de bienvenida **solo en compilaciones de desarrollo** (`ESP3D_LOG`): el software host que abre el puerto no debe recibir texto no solicitado | Cola de TX vaciada |
| Enlace CNC | Temporizadores de actividad restablecidos, comando de inicialización enviado, `connection_status` = `"C"` (`server_status` pasa a `"C"` cuando el controlador responde al comando de inicialización). Sin texto de bienvenida | Cola de TX vaciada, `connection_status` y `server_status` = `"?"` |

### Keep-alive del enlace CNC (`handle()`, solo compilaciones con pantalla)

Mismos valores que el cliente `usb_serial`, porque el host USB puede mantener el puerto abierto mientras la máquina que hay detrás está inactiva:

| Constante | Valor | Acción |
|---|---|---|
| `CNC_PING_INTERVAL` | 10 s sin datos recibidos | `esp3dGcodeHandler.sendPingCommand()` |
| `CNC_INACTIVITY_TIMEOUT` | 30 s sin datos recibidos (ciclo de homing de grblHAL: ajuste de tiempo de espera de homing si es más largo, `gcodeHostService.linkSilenceTimeoutMs()`) | `connection_status` y `server_status` = `"?"`, comando de inicialización rearmado; los siguientes datos recibidos lo vuelven a enviar |

`sendInitCommand()` escribe `esp3dGcodeHandler.getInitCommand()` directamente en la cola TX (no a través del host gcode), una vez por conexión; un comando de inicialización vacío se omite.

---

## Configuración

| Elemento | Dónde | Valor / regla |
|---|---|---|
| `USB_CDC_DEVICE_SERVICE` | `CMakeLists.txt` raíz | `OFF` de forma predeterminada; ON en las variantes de placa de 1.47" |
| Reglas de compilación | `cmake/sanity_check.cmake` | solo destino ESP32-S2 / S3; la placa debe activarlo explícitamente (`BOARD_USB_CDC_DEVICE_SUPPORTED`, conector USB en los GPIO19/20 nativos con esos pines libres); exclusivo con `USB_SERIAL_SERVICE` (el host y el dispositivo comparten un controlador OTG); `ESP3D_LOG_BACKEND=5` lo requiere |
| sdkconfig | `sdkconfig.usb_cdc_device` de la placa | se añade en la primera configuración (limpie el directorio de compilación para cambiarlo); `TINYUSB_CDC_COUNT=2`, búferes RX / TX de CDC de 512, tarea en el núcleo 0, consola secundaria NONE |
| `esp3d_usb_cdc_on` | ajuste de NVS, valor predeterminado `1` (ON) | canal de comandos en el arranque; `[ESP935]`, también editable con `[ESP400]` / `[ESP401]` |
| `ESP3D_USB_CDC_DEVICE_RX_BUFFER_SIZE`, `_TASK_SIZE`, `_TASK_PRIORITY`, `_TASK_CORE` | `tasks_def.h` de la placa | 512 / 4096 / 5 / 0 en las placas de 1.47" |

---

## Comandos y estado

| Comando / salida | Efecto |
|---|---|
| `[ESP935]` | Muestra `ENABLED` / `DISABLED` y `Connected` / `Not connected` |
| `[ESP935]ENABLE` | Guarda ON y arranca el cliente de inmediato |
| `[ESP935]DISABLE` | Guarda OFF: el cliente permanece detenido desde el próximo arranque (el controlador sigue instalado para el puerto de registro) |
| `[ESP935]CLOSE` | Detiene el cliente hasta el próximo arranque o `ENABLE` |
| `[ESP950]USB-CDC` | Selecciona el dispositivo USB CDC como cliente de salida CNC |
| `[ESP420]` | `usb_cdc`: `ON (connected)`, `ON (not connected)` u `OFF` |
| `[ESP500]LOGOUT` | Llama a `usbCdcDeviceClient.logout()` |
| TXT de mDNS | `usb-cdc=enabled` (mismo campo que `usb`, vea [mdns](mdns.md)) |
| Small UI | el icono de enlace remoto muestra **USB** cuando no hay ningún enlace WiFi / BT activo y hay una terminal conectada (`ESP3DSmallUi`) |

Consulte [esp3d_commands](esp3d_commands.md) para ver la referencia de comandos.

---

## Notas de diseño

- **Sin asignación en la ruta RX**: el anillo del controlador y el búfer de línea son estáticos; solo se asigna el `ESP3DMessage`, después de la admisión de memoria baja.
- **Escrituras acotadas**: una terminal que mantiene el puerto abierto sin leer nunca bloquea la tarea del cliente más de `TX_TIMEOUT_MS` (100 ms) por mensaje, y se envían como máximo 8 mensajes TX por bucle para que el RX siga siendo atendido.
- **Anillo del controlador de 1 KB**: contiene varias líneas de comandos escritas o pegadas. La transmisión masiva de G-code desde el PC no es un objetivo del canal de comandos.
- **Ciclo de vida global del controlador**: TinyUSB se instala una vez y permanece instalado; `end()` solo detiene el cliente.

---

## Documentación relacionada

- [Communication_Transports](Communication_Transports.md) — todos los transportes, contrato compartido
- [usb_serial](usb_serial.md) — transporte USB host (OTG)
- [logging_backends](logging_backends.md) — backend de registro 5 en CDC #1
- [Hardware_Peripheral_Drivers](Hardware_Peripheral_Drivers.md) — "Native USB Device"
- [esp32_s3_touch_lcd_1_47](esp32_s3_touch_lcd_1_47.md), [esp32_s3_lcd_1_47b](esp32_s3_lcd_1_47b.md) — placas que la usan

## Documentos de diseño (repositorio)

- [usb_device_cdc_client_study.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/usb_device_cdc_client_study.md)
- [esp3d_x_stream_authentication.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_x_stream_authentication.md)
- [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md)
- [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)
