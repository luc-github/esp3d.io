---
title: "Módulo serie USB"
---

# Módulo serie USB

El módulo `usb_serial` proporciona comunicación serie de bajo nivel en modo host USB OTG para el firmware del Pibot CNC Pendant. Inicializa el periférico USB OTG integrado del ESP32-S3 en modo host, instala la biblioteca USB Host de ESP-IDF y el controlador host CDC-ACM, y registra un conjunto de controladores de chip de puerto COM virtual (VCP) que en su conjunto cubren los adaptadores USB-serie más habituales de las placas de control CNC. Está implementado en `hardware/drivers_usb_otg/usb_serial/` y lo consume el cliente a nivel de aplicación [`ESP3DUsbSerialClient`](Communication_Transports.md), que se encarga del almacenamiento en búfer, la reconexión y la integración con el canal de GCode.

---

## Propósito y alcance del módulo

| Aspecto | Responsable |
|---|---|
| Inicialización del PHY USB (modo host) | Este módulo |
| Ciclo de vida de la biblioteca USB Host | Este módulo |
| Instalación del controlador host CDC-ACM | Este módulo |
| Registro de controladores VCP (6 conjuntos de chips) | Este módulo |
| Bucle de eventos del host USB (`usb_lib_task`) | Este módulo |
| Apertura del dispositivo / velocidad de baudios / negociación de las líneas de control | Este módulo (controladores VCP) |
| Sondeo de la conexión, búfer RX, canal de GCode | [`ESP3DUsbSerialClient`](Communication_Transports.md) |
| Asignación de pines a nivel de placa e integración con el BSP | [`bsp_usb_serial`](bsp_usb_serial.md) |

---

## Descripción general de la arquitectura

```mermaid
graph TB
    subgraph AppLayer["Capa de aplicación"]
        USC["ESP3DUsbSerialClient\nmain/modules/usb_serial/"]
    end

    subgraph HWDriver["USB Serial Hardware Driver (this module)\nhardware/drivers_usb_otg/usb_serial/"]
        direction TB
        INIT["usb_serial_init()\nusb_serial_create_task()\nusb_serial_deinit()"]
        TASK["usb_lib_task()\nFreeRTOS - USB host event loop"]
        CDC["CDC-ACM Host Driver\ncdc_acm_host_install()"]
        VCPSVC["VCP Service\nesp_usb::VCP"]

        subgraph BUILTIN["Controladores VCP integrados (ESP-IDF)"]
            FT["FT23x\n(FTDI)"]
            CP["CP210x\n(Silicon Labs)"]
            CH34["CH34x\n(WCH)"]
        end

        subgraph CUSTOM["Controladores VCP personalizados (proyecto)"]
            PL["PL2303\n(Prolific)\npl2303/"]
            CH91["CH9102\n(WCH)\nch9102/"]
            STM["STM32 VCP\n(STMicroelectronics)\nstm32/"]
        end

        INIT --> TASK
        INIT --> CDC
        CDC --> VCPSVC
        VCPSVC --> BUILTIN
        VCPSVC --> CUSTOM
    end

    subgraph ESPIDF["ESP-IDF USB Stack"]
        PHY["USB OTG PHY\n(Interno, modo host)"]
        HOSTLIB["biblioteca usb_host"]
    end

    INIT --> PHY
    INIT --> HOSTLIB
    HOSTLIB --> TASK
    AppLayer -->|"usb_serial_init/create_task\nVCP::open()"| HWDriver
```

---

## Estructura de directorios

```
hardware/drivers_usb_otg/usb_serial/
├── usb_serial.cpp          ← PHY init, host library install, task creation, VCP registration
├── usb_serial.h            ← Public C API declarations
├── usb_serial_def.h        ← Task stack / priority / core constants
├── ch9102/
│   ├── usb_host_ch9102_vcp.c   ← CH9102 VCP driver (baud algorithm, LCR, modem control)
│   ├── vcp_ch9102.hpp          ← C++ VCP wrapper (auto-detect + open)
│   └── vcp_ch9102.h            ← VID/PID constants
├── pl2303/
│   ├── usb_host_pl2303_vcp.c   ← PL2303 VCP driver
│   ├── vcp_pl2303.hpp
│   └── vcp_pl2303.h
└── stm32/
    ├── usb_host_stm32_vcp.c    ← STM32 native USB CDC driver
    ├── vcp_stm32.hpp
    └── vcp_stm32.h
```

> FT23x, CP210x y CH34x son gestionados por los controladores VCP integrados en el componente `usb_host` de ESP-IDF. No se necesita ningún archivo `.c` personalizado para esos conjuntos de chips.

---

## Relaciones entre componentes

```mermaid
graph LR
    subgraph BSP["Capa de abstracción de hardware"]
        BSP_USB["bsp_usb_serial\n(BSP component group)"]
    end

    subgraph MOD["módulo usb_serial"]
        CORE["usb_serial.cpp\n(init / task / registration)"]
        CH9102["ch9102/\nusb_host_ch9102_vcp.c"]
        PL2303["pl2303/\nusb_host_pl2303_vcp.c"]
        STM32["stm32/\nusb_host_stm32_vcp.c"]
    end

    subgraph TRANS["Transportes de comunicación"]
        CLIENT["ESP3DUsbSerialClient\nmain/modules/usb_serial/"]
    end

    subgraph GCODE["Protocolo CNC y motor GCode"]
        HOST["ESP3DGCodeHostService"]
    end

    BSP_USB --> MOD
    CORE --> CH9102
    CORE --> PL2303
    CORE --> STM32
    CLIENT --> CORE
    CLIENT --> HOST
```

---

## Funciones principales

### `usb_serial_init()`

Arranca la pila de host USB. Debe llamarse una vez antes de que se pueda abrir ningún dispositivo VCP.

```c
esp_err_t usb_serial_init();
```

Secuencia interna:
```
usb_new_phy()         ← USB_PHY_CTRL_OTG / USB_PHY_TARGET_INT / USB_OTG_MODE_HOST / speed auto
usb_host_install()    ← skip_phy_setup=true, ESP_INTR_FLAG_LEVEL1, no enum filter
```

El manejador del PHY se almacena en la variable estática `phy_hdl` privada del módulo; `skip_phy_setup = true` evita que la biblioteca del host reconfigure el PHY ya inicializado.

---

### `usb_serial_create_task()`

Crea la tarea de FreeRTOS `usb_lib` y completa el arranque de la pila.

```c
esp_err_t usb_serial_create_task();
```

Pasos realizados:
1. `xTaskCreatePinnedToCore(usb_lib_task, "usb_lib", ...)` — fijada a `ESP3D_USB_LIB_TASK_CORE`
2. `cdc_acm_host_install(NULL)`
3. Seis llamadas a `VCP::register_driver<T>()` (en el orden: FT23x, CP210x, CH34x, PL2303, CH9102, STM32VCP)

Devuelve `ESP_FAIL` si no se puede crear la tarea o si falla la instalación de CDC-ACM.

---

### `usb_lib_task(void *arg)`

Tarea permanente de FreeRTOS. Se bloquea en `usb_host_lib_handle_events(portMAX_DELAY, &event_flags)` y reacciona a los eventos de la biblioteca:

| Bandera de evento | Acción |
|---|---|
| `USB_HOST_LIB_EVENT_FLAGS_NO_CLIENTS` | Llama a `usb_host_device_free_all()` para liberar la memoria del dispositivo cuando ningún cliente mantiene un identificador abierto |
| `USB_HOST_LIB_EVENT_FLAGS_ALL_FREE` | Registra el evento; continúa el bucle para admitir la reconexión en caliente sin reinicio |

La llamada a `usb_host_lib_handle_events()` está envuelta en un bloque `try/catch(...)` para absorber excepciones C++ espurias producidas por la pila USB del IDF en ciertas condiciones de carrera de desconexión en caliente. Capturar la excepción evita que la tarea falle y conserva la capacidad de reconexión.

---

### `usb_serial_deinit()`

Desmonta toda la pila USB en orden inverso:

```c
esp_err_t usb_serial_deinit();
```

```
usb_serial_delete_task()    → cdc_acm_host_uninstall() then vTaskDelete
usb_host_device_free_all()
usb_host_uninstall()        ← may return ESP_ERR_INVALID_STATE if device still connected (logged, not fatal)
usb_del_phy(phy_hdl)
phy_hdl = NULL
```

### `usb_serial_delete_task()`

Intenta primero `cdc_acm_host_uninstall()`. Si eso falla (p. ej., el dispositivo sigue activo), elimina a la fuerza el identificador de la tarea y devuelve `ESP_OK` para permitir que quien llama continúe con la limpieza final.

---

## Secuencia de inicialización

```mermaid
sequenceDiagram
    participant App as ESP3DUsbSerialClient
    participant Mod as usb_serial.cpp
    participant PHY as USB OTG PHY
    participant Host as Biblioteca USB Host
    participant CDC as Controlador CDC-ACM
    participant VCP as Servicio VCP

    App->>Mod: usb_serial_init()
    Mod->>PHY: usb_new_phy() [modo host]
    Mod->>Host: usb_host_install()
    Mod-->>App: ESP_OK

    App->>Mod: usb_serial_create_task()
    Mod->>Host: xTaskCreatePinnedToCore(usb_lib_task)
    Mod->>CDC: cdc_acm_host_install()
    Mod->>VCP: register_driver<FT23x, CP210x, CH34x>()
    Mod->>VCP: register_driver<PL2303, CH9102, STM32VCP>()
    Mod-->>App: ESP_OK

    loop Bucle de eventos del host USB (usb_lib_task)
        Host-->>Mod: event_flags
        alt SIN_CLIENTES
            Mod->>Host: usb_host_device_free_all()
        else TODO_LIBRE
            Mod->>Mod: registrar y continuar
        end
    end
```

---

## Interfaz del controlador VCP

Cada controlador VCP se conecta al marco CDC-ACM sobrescribiendo tres punteros de función en el identificador `cdc_acm_dev_hdl_t` después de llamar correctamente a `cdc_acm_host_open()`:

```c
cdc_hdl->intf_func.line_coding_set        = <driver>_line_coding_set;
cdc_hdl->intf_func.set_control_line_state = <driver>_set_control_line_state;
cdc_hdl->intf_func.line_coding_get        = <driver>_line_coding_get; // STM32 only
```

Este patrón de hook hace que las llamadas de la capa superior a `cdc_acm_host_line_coding_set()` y `cdc_acm_host_set_control_line_state()` se dirijan de forma transparente al protocolo específico correcto del chip, sin que se requieran cambios en `ESP3DUsbSerialClient`.

### Flujo de apertura de VCP (patrón común)

```mermaid
flowchart TD
    OPEN["xxx_vcp_open(pid, iface_idx, dev_config, &hdl)"]
    AUTO{"¿pid == PID_AUTO?"}
    LOOP["Iterar supported_pids[]\nllamar a cdc_acm_host_open() para cada uno"]
    DIRECT["cdc_acm_host_open(VID, pid, ...)"]
    OK{"¿ESP_OK?"}
    HOOK["Escribir los callbacks de intf_func:\nline_coding_set\nset_control_line_state\n[line_coding_get - solo STM32]"]
    RET_OK["Devolver ESP_OK + handle"]
    RET_FAIL["Devolver ESP_ERR_NOT_FOUND"]

    OPEN --> AUTO
    AUTO -->|sí| LOOP
    AUTO -->|no| DIRECT
    LOOP --> OK
    DIRECT --> OK
    OK -->|sí| HOOK --> RET_OK
    OK -->|no - todos los PID agotados| RET_FAIL
```

---

## Controladores VCP personalizados

### CH9102 (WCH CH9102F / CH9102X)

**Archivo:** `ch9102/usb_host_ch9102_vcp.c`  
**VID:** `0x1A86` | **PIDs de detección automática:** `CH9102F_PID`, `CH9102X_PID`

Utiliza solicitudes específicas del fabricante (`CMD_WRITE = 0x9A`) dirigidas a una interfaz de registros, no solicitudes estándar de la clase CDC.

#### Codificación de la velocidad de baudios

Se selecciona un pre-escalador de reloj `b` según la banda de velocidad de baudios y después se calcula un factor de 8 bits `a` con redondeo al entero más cercano:

| Rango de baudios | Fuente de reloj | Pre-escalador `b` |
|---|---|---|
| > 23 529 bps | 6 000 000 Hz | 3 |
| > 2 941 bps | 750 000 Hz | 2 |
| > 367 bps | 93 750 Hz | 1 |
| ≤ 367 bps | 11 719 Hz | 0 |

Dos casos especiales codificados de forma fija: `921 600 bps → (0xF3, 7)`, `307 200 bps → (0xD9, 7)`.

El resultado se escribe en el registro `0x1312` como `(factor << 8) | divisor | 0x80` mediante una solicitud de fabricante `CH9102_CMD_WRITE`.

#### Registro de control de línea (`0x2518`)

| Bit(s) | Significado |
|---|---|
| `0x80` | Habilitar RX |
| `0x40` | Habilitar TX |
| `0x20` | Selección de paridad mark/space |
| `0x10` | Paridad par |
| `0x08` | Habilitar paridad |
| `0x04` | 2 bits de parada (1 bit de parada cuando está a 0) |
| `0x03/02/01/00` | 8/7/6/5 bits de datos |

#### Control del módem

`CMD_MODEM_OUT (0xA4)` — DTR → bit 5 (`0x20`), RTS → bit 6 (`0x40`). Ambos se escriben en una única solicitud de fabricante.

---

### PL2303 (familia Prolific PL2303)

**Archivo:** `pl2303/usb_host_pl2303_vcp.c`  
**VID:** `0x067B` | **PIDs de detección automática:** `PL2303_PID`, `PL2303_PID_HXD`, `PL2303_PID_RSAQ2`, `PL2303_PID_DCU11`

Utiliza solicitudes de clase de fabricante (tipo de solicitud `0x40`) alineadas con el protocolo del controlador Linux PL2303 HX.

#### Velocidad de baudios

La velocidad de baudios de 32 bits se divide en dos campos de una solicitud de fabricante `SET_LINE_CTL (0x20)`:
- `wValue` = bits superiores de 16 de la velocidad de baudios
- `wIndex` = bits inferiores de 16 de la velocidad de baudios

#### Palabra de control de línea

Los bits de datos, la paridad y los bits de parada se combinan mediante OR en un valor de 16 bits y se escriben con una segunda solicitud `SET_LINE_CTL`:

| Parámetro | Codificación del valor |
|---|---|
| Bits de datos | 5→`0x00`, 6→`0x01`, 7→`0x02`, 8→`0x03` |
| Paridad | Ninguna/Impar/Par/Mark/Space → `0x00/0x08/0x18/0x28/0x38` |
| Bits de parada | 1→`0x00`, 2→`0x04` |

#### Control del módem

DTR y RTS se activan y se desactivan mediante cuatro solicitudes de escritura de fabricante independientes:

| Señal | Activar | Desactivar |
|---|---|---|
| DTR | `0x12` | `0x11` |
| RTS | `0x14` | `0x13` |

---

### STM32 VCP (STMicroelectronics)

**Archivo:** `stm32/usb_host_stm32_vcp.c`  
**VID:** `0x0483` | **PIDs de detección automática:** F4 Discovery, F1 Bluepill, G0/H7/L4 Nucleo

El firmware STM32 que habilita el periférico VCP USB presenta un dispositivo CDC estándar. Todo el control usa `USB_BM_REQUEST_TYPE_TYPE_CLASS | USB_BM_REQUEST_TYPE_RECIP_INTERFACE`; no hay comandos de fabricante.

| Función | Solicitud CDC | Dirección |
|---|---|---|
| `stm32_line_coding_set` | `USB_CDC_REQ_SET_LINE_CODING` | Clase, interfaz OUT |
| `stm32_line_coding_get` | `USB_CDC_REQ_GET_LINE_CODING` | Clase, interfaz IN |
| `stm32_set_control_line_state` | `USB_CDC_REQ_SET_CONTROL_LINE_STATE` | Mapa de bits: DTR = bit 0, RTS = bit 1 |

> STM32VCP es el **único controlador de este módulo que implementa `line_coding_get`**, lo que permite al host volver a leer la configuración real del dispositivo.

---

## Resumen de los chipsets admitidos

| Chipset | Proveedor | VID | Origen del controlador | PIDs de detección automática |
|---|---|---|---|---|
| FT23x | FTDI | `0x0403` | Integrado en ESP-IDF | Sí |
| CP210x | Silicon Labs | `0x10C4` | Integrado en ESP-IDF | Sí |
| CH34x | WCH | `0x1A86` | Integrado en ESP-IDF | Sí |
| PL2303 | Prolific | `0x067B` | Personalizado del proyecto | PL2303, HXD, RSAQ2, DCU11 |
| CH9102F/X | WCH | `0x1A86` | Personalizado del proyecto | CH9102F, CH9102X |
| STM32 VCP | STMicroelectronics | `0x0483` | Personalizado del proyecto | Placas F1/F4/G0/H7/L4 |

---

## Flujo de datos de conexión del dispositivo

```mermaid
sequenceDiagram
    participant ConnTask as esp3d_usb_serial_connection_task
    participant Client as ESP3DUsbSerialClient
    participant VCP as Servicio VCP
    participant Driver as Controlador VCP coincidente
    participant CDC as CDC-ACM Host

    ConnTask->>Client: connectDevice()
    Client->>VCP: VCP::open(pid, iface, config, rx_callback, handle_event)
    VCP->>Driver: xxx_vcp_open(pid, iface, dev_config, &hdl)
    Driver->>CDC: cdc_acm_host_open(VID, PID, ...)
    CDC-->>Driver: cdc_hdl
    Driver->>Driver: hook intf_func.line_coding_set\nhook intf_func.set_control_line_state
    Driver-->>VCP: ESP_OK + cdc_hdl
    VCP-->>Client: Manejador de CdcAcmDevice (_vcp_ptr)

    Client->>Driver: line_coding_set() - velocidad de baudios / bits de datos / paridad / bits de stop
    Client->>Driver: set_control_line_state() - DTR=true, RTS=true
    Client->>Client: sendInitCommand()

    loop Recepción de datos RX
        CDC-->>Client: rx_callback(data, data_len)
        Client->>Client: handle_rx() → insertar en la cola RX → host GCode
    end

    alt Desconexión en caliente
        CDC-->>Client: handle_event(CDC_ACM_HOST_DEVICE_DISCONNECTED)
        Client->>Client: setConnected(false)\n_disconnect_pending = true
        Note over Client: Cierre diferido en handle() / end()\npara evitar una carrera con tx_blocking()
    end
```

---

## Resumen de las tareas de FreeRTOS

| Nombre de la tarea | Función | Constante de pila | Constante de prioridad | Constante de núcleo |
|---|---|---|---|---|
| `usb_lib` | `usb_lib_task` | `ESP3D_USB_LIB_TASK_SIZE` | `ESP3D_USB_LIB_TASK_PRIORITY` | `ESP3D_USB_LIB_TASK_CORE` |

Las tres constantes están definidas en `usb_serial_def.h`. La tarea se ejecuta durante todo el ciclo de vida del servicio serie USB. No debe quedarse sin tiempo de CPU: si se bloquea, se retrasan la enumeración del dispositivo, la detección de la desconexión y la liberación de recursos.

Para ver una descripción completa de la topología de tareas concurrentes, consulte [Transportes de comunicación](Communication_Transports.md).

---

## Grafo de dependencias

```mermaid
graph TD
    subgraph This["usb_serial (controlador de hardware)"]
        core["usb_serial.cpp"]
        ch9102["ch9102/\nusb_host_ch9102_vcp.c"]
        pl2303["pl2303/\nusb_host_pl2303_vcp.c"]
        stm32["stm32/\nusb_host_stm32_vcp.c"]
    end

    subgraph IDF["Componentes de ESP-IDF"]
        usb_host["usb/usb_host.h\n(instalación/desinstalación/eventos)"]
        cdc_acm["usb/cdc_acm_host.h\n(instalación/apertura/envío)"]
        usb_phy["esp_private/usb_phy.h\n(control de PHY)"]
        cdc_common["esp_private/cdc_host_common.h\n(gancho de intf_func)"]
        usb_types["usb/usb_types_ch9.h\n(máscaras de tipo de solicitud)"]
        vcp_builtin["usb/vcp.hpp + vcp_ftdi / vcp_cp210x / vcp_ch34x"]
        freertos["freertos/task.h"]
    end

    subgraph App["Aplicación"]
        client["ESP3DUsbSerialClient\n(serial_transports)"]
    end

    subgraph Log["Registro"]
        esp3d_log["esp3d_log / esp3d_log_e\n(core_platform)"]
    end

    core --> usb_host
    core --> cdc_acm
    core --> usb_phy
    core --> vcp_builtin
    core --> freertos
    core --> esp3d_log
    core --> ch9102
    core --> pl2303
    core --> stm32

    ch9102 --> cdc_acm
    ch9102 --> cdc_common
    ch9102 --> usb_types

    pl2303 --> cdc_acm
    pl2303 --> cdc_common
    pl2303 --> usb_types

    stm32 --> cdc_acm
    stm32 --> cdc_common
    stm32 --> usb_types

    client --> core
```

### Dependencias externas clave

| Cabecera | Componente de ESP-IDF | Propósito |
|---|---|---|
| `usb/usb_host.h` | `usb_host` | Instalación de la biblioteca host, despacho de eventos, liberación del dispositivo |
| `usb/cdc_acm_host.h` | `usb_host` | Controlador de clase CDC-ACM, API de solicitudes personalizadas |
| `esp_private/usb_phy.h` | `usb_host` | Ciclo de vida del PHY OTG interno |
| `esp_private/cdc_host_common.h` | `usb_host` | Internos de `cdc_acm_dev_hdl_t` para el enganche de `intf_func` |
| `usb/vcp.hpp` + cabeceras del chip | `usb_host` | Registro de servicios VCP + controladores FT23x / CP210x / CH34x |
| `freertos/task.h` | FreeRTOS | Creación de tareas, fijación, eliminación |
| `esp3d_log` | componente `esp3d_log` | Registro estructurado — consulte [logging](esp3d_log.md) |

---

## Cambios de a14 (`main/modules/usb_serial/`)

- **Respuestas propias enviadas de una vez.** Los mensajes recibidos pasan por `processRxMsg()`, y `process()` llama primero a `sendOwnAnswer()`: una respuesta larga a un comando recibido en este enlace (`[ESP400]`, `[ESP0]`, `[ESP740]`…) se escribe de una vez en lugar de desbordar la cola TX. La escritura del transporte está agrupada en `writeTxMsg()`, compartida con el vaciado TX de `handle()`.
- **Admisión con poca memoria y líneas perdidas.** Cada línea recibida pasa primero por `rxAdmit()` (una línea rechazada se descarta deliberadamente); los fallos de asignación llaman a `esp3d_rx_line_lost()`, y una línea que no se envía a la CNC llama a `esp3d_tx_line_lost()` (su `ok` nunca llegará, S21). Consulte [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md), "Lost Lines, Input Overflow and Resets".
- Los mensajes mayores que el búfer de transferencia (`ESP3D_USB_SERIAL_TX_BUFFER_SIZE`) se envían en fragmentos; la escritura se ejecuta en la tarea que posee la ruta TX (`handle()` o la ruta de respuesta directa).
- El host (este cliente OTG) y el dispositivo (el nuevo cliente de dispositivo USB CDC) comparten un controlador OTG y son exclusivos en tiempo de compilación; consulte [Communication_Transports.md](Communication_Transports.md).

---

## Notas de diseño

### Manejo de excepciones en `usb_lib_task`

La llamada a `usb_host_lib_handle_events()` se envuelve deliberadamente en `try/catch(...)`. Un problema conocido de la pila USB de ESP-IDF puede emitir excepciones C++ espurias durante la desconexión en caliente de un dispositivo. Absorberlas mantiene la tarea viva para la reconexión sin necesidad de reiniciar el firmware.

### Destrucción diferida de la desconexión

Cuando se produce `CDC_ACM_HOST_DEVICE_DISCONNECTED`, el evento llega en el contexto de la tarea host USB, no en la tarea de aplicación que posee el mutex TX. Por eso `handle_event()` solo establece `_connected = false` y `_disconnect_pending = true`. El destructor de `CdcAcmDevice` se llama más tarde desde `handle()` o `end()`, que retienen `_tx_mutex`, lo que evita una carrera con una llamada `tx_blocking()` en curso.

### Propiedad del PHY

`usb_serial_init()` adquiere la propiedad exclusiva del PHY OTG interno mediante `usb_new_phy()`. El identificador se guarda en el estático `phy_hdl`, privado del módulo, y no se libera hasta `usb_serial_deinit()`. Pasar `skip_phy_setup = true` a `usb_host_install()` garantiza que la biblioteca host no vuelva a configurar el PHY ya inicializado.

### Restricción de instancia única

`usb_host_install()` es un singleton global en ESP-IDF. Llamar a `usb_serial_init()` una segunda vez sin haber llamado antes a `usb_serial_deinit()` devuelve `ESP_ERR_INVALID_STATE`. El módulo no tiene ninguna protección contra esto; quien llama es responsable de la gestión correcta del ciclo de vida.

---

## Habilitación en tiempo de compilación

El controlador serie USB se compila condicionalmente mediante el sistema de marcas de función (consulte [`Build Toolchain`](Build_and_Development_Tools.md)). La opción que lo controla suele ser `USB_SERIAL_SERVICE` en el `CMakeLists.txt` de la placa.

**Restricción de plataforma:** el modo host OTG requiere el PHY OTG integrado del ESP32-S3. No está disponible en el ESP32 original. Habilitar esta función en una placa no compatible provocará un fallo de inicialización del PHY al arrancar.

**Exclusión mutua con Bluetooth:** en las variantes sin PSRAM, la pila host USB y la pila de Bluetooth no pueden coexistir debido a la presión de RAM. `cmake/sanity_check.cmake` impone esta exclusión en tiempo de compilación (consulte [`Hardware Abstraction Layer`](bsp.md) para ver la matriz completa de restricciones).

---

## Documentación relacionada

- [bsp_usb_serial.md](bsp_usb_serial.md) — Vista del grupo de componentes de este módulo a nivel BSP (controladores hermanos, hooks de inicialización de la placa)
- [serial_transports.md](Communication_Transports.md) — `ESP3DUsbSerialClient`: capa de aplicación que consume este controlador; cubre la tarea de conexión, la puesta en búfer RX/TX, la secuencia de comandos de inicialización y el ping de mantenimiento
- [bsp.md](bsp.md) — Descripción general completa de la capa de abstracción de hardware y los grupos de controladores hermanos
- [bsp_bsp_board_initialization.md](bsp_bsp_board_initialization.md) — Secuencia de inicialización de la placa y selección del transporte
- [logging.md](esp3d_log.md) — Convenciones de macro `esp3d_log` / `esp3d_log_e` utilizadas en todo este módulo


## Documentos de diseño (repositorio)

- [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md)
