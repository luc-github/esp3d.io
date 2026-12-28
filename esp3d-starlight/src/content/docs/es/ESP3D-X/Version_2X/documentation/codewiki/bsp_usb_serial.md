---
title: "Módulo BSP USB serie"
---

# Módulo BSP USB serie

El módulo `bsp_usb_serial` proporciona el controlador de host USB OTG de bajo nivel para la comunicación USB-a-serie en el firmware del PiBot CNC Pendant. Al ejecutarse sobre el periférico USB OTG integrado del ESP32-S3, inicializa la pila de host USB, gestiona una tarea de eventos de FreeRTOS dedicada y registra un conjunto de controladores Virtual COM Port (VCP) que cubren los chipsets de adaptadores USB-a-serie más comunes que se encuentran en los controladores CNC y sus accesorios.

Este módulo se sitúa en la parte inferior de la pila de transporte serie USB. La capa superior — `ESP3DUsbSerialClient` (consulte [serial_transports.md](Communication_Transports.md)) — se basa en este controlador para implementar el ciclo de vida completo de la conexión, el búfer RX/TX, la negociación de la velocidad en baudios y la integración con el host GCode.

---

## Descripción general de la arquitectura

```mermaid
graph TB
    subgraph HAL["Capa de abstracción de hardware (bsp_usb_serial)"]
        direction TB
        PHY["USB OTG PHY\n(Interno, modo host)"]
        HOST["Biblioteca de host USB de ESP-IDF\nusb_host_install / usb_host_uninstall"]
        TASK["usb_lib_task\n(FreeRTOS - usb_lib)"]
        CDC["Controlador host CDC-ACM\ncdc_acm_host_install"]
        VCP_SVC["Servicio VCP\nesp_usb::VCP"]

        subgraph BUILTIN["Controladores VCP integrados (ESP-IDF)"]
            FT["FT23x (FTDI)"]
            CP["CP210x (Silicon Labs)"]
            CH34["CH34x (WCH)"]
        end

        subgraph CUSTOM["Controladores VCP personalizados (proyecto)"]
            PL["PL2303 (Prolific)"]
            CH91["CH9102 (WCH)"]
            STM["STM32 VCP\n(STMicroelectronics)"]
        end

        PHY --> HOST
        HOST --> TASK
        HOST --> CDC
        CDC --> VCP_SVC
        VCP_SVC --> BUILTIN
        VCP_SVC --> CUSTOM
    end

    subgraph APP["Capa de aplicación"]
        USB_CLIENT["ESP3DUsbSerialClient\n(serial_transports)"]
    end

    CUSTOM --> USB_CLIENT
    BUILTIN --> USB_CLIENT
    USB_CLIENT -->|"connectDevice() / VCP::open()"| VCP_SVC
```

---

## Componentes del módulo

### Mapa de archivos

| Archivo | Rol |
|------|------|
| `hardware/drivers_usb_otg/usb_serial/usb_serial.cpp` | Init/deinit del host, tarea de la biblioteca USB, registro del controlador VCP |
| `hardware/drivers_usb_otg/usb_serial/ch9102/usb_host_ch9102_vcp.c` | Controlador VCP personalizado — WCH CH9102(F/X) |
| `hardware/drivers_usb_otg/usb_serial/pl2303/usb_host_pl2303_vcp.c` | Controlador VCP personalizado — Prolific PL2303 |
| `hardware/drivers_usb_otg/usb_serial/stm32/usb_host_stm32_vcp.c` | Controlador VCP personalizado — VCP USB nativo de STM32 |

---

## Funciones principales

### `usb_serial.cpp` — Ciclo de vida del host

#### `usb_serial_init()`

Inicializa el PHY USB OTG interno en modo host y a continuación instala la biblioteca de host USB de ESP-IDF.

```
usb_new_phy()          — USB_PHY_CTRL_OTG, USB_PHY_TARGET_INT, USB_OTG_MODE_HOST
usb_host_install()     — skip_phy_setup=true, ESP_INTR_FLAG_LEVEL1
```

Debe llamarse antes de `usb_serial_create_task()`. Devuelve `ESP_FAIL` si no se puede instalar el host.

#### `usb_serial_create_task()`

Crea la tarea FreeRTOS `usb_lib` y realiza el arranque completo de la pila CDC+VCP:

1. Fija `usb_lib_task` al núcleo configurado en `ESP3D_USB_LIB_TASK_PRIORITY` / `ESP3D_USB_LIB_TASK_SIZE`.
2. Llama a `cdc_acm_host_install(NULL)`.
3. Registra los seis controladores VCP (vea [Registro de controladores VCP](#registro-de-controladores-vcp) más abajo).

Devuelve `ESP_FAIL` si no se puede crear la tarea o si falla la instalación de CDC-ACM.

#### `usb_lib_task(void *arg)`

Tarea FreeRTOS permanente (se ejecuta en `ESP3D_USB_LIB_TASK_CORE`). Llama a `usb_host_lib_handle_events()` en un bucle bloqueante, envuelto en `try/catch` para absorber las excepciones espurias que pueden producirse al desconectar el dispositivo. Reacciona a dos indicadores de evento:

| Indicador | Acción |
|------|--------|
| `USB_HOST_LIB_EVENT_FLAGS_NO_CLIENTS` | Llama a `usb_host_device_free_all()` |
| `USB_HOST_LIB_EVENT_FLAGS_ALL_FREE` | Muestra un registro y continúa (admite la reconexión) |

#### `usb_serial_deinit()`

Desmonta la pila en orden inverso:

```
usb_serial_delete_task()   →  cdc_acm_host_uninstall / vTaskDelete
usb_host_device_free_all()
usb_host_uninstall()
usb_del_phy()
```

> **Nota:** `usb_host_uninstall()` devuelve `ESP_ERR_INVALID_STATE` si todavía hay un dispositivo conectado; el error se registra, pero la desinicialización continúa.

#### `usb_serial_delete_task()`

Intenta primero `cdc_acm_host_uninstall()`. Si eso falla, elimina a la fuerza el identificador de la tarea y devuelve `ESP_OK` para permitir que el llamador continúe con la limpieza de todos modos.

---

### Registro de controladores VCP

Los seis controladores se registran durante `usb_serial_create_task()` mediante la plantilla `esp_usb::VCP::register_driver<T>()`:

```mermaid
graph LR
    REG["VCP Service\nesp_usb::VCP"]
    REG --> FT["FT23x - FTDI\n(ESP-IDF integrado)"]
    REG --> CP["CP210x - Silicon Labs\n(ESP-IDF integrado)"]
    REG --> CH34["CH34x - WCH\n(ESP-IDF integrado)"]
    REG --> PL["PL2303 - Prolific\n(personalizado del proyecto)"]
    REG --> CH91["CH9102 - WCH\n(personalizado del proyecto)"]
    REG --> STM["STM32VCP - STMicroelectronics\n(personalizado del proyecto)"]
```

Cuando la capa superior llama a `VCP::open()`, el servicio prueba los controladores registrados en orden y selecciona el primero cuyo VID/PID coincide con el dispositivo conectado. Los controladores personalizados enganchan sus propios callbacks `line_coding_set` / `set_control_line_state` (y opcionalmente `line_coding_get`) directamente en la tabla de funciones de interfaz `cdc_acm_dev_hdl_t` en el momento de la apertura.

---

## Detalles de los controladores VCP personalizados

### CH9102 (`usb_host_ch9102_vcp.c`)

Está dirigido a los conjuntos de chips WCH CH9102F y CH9102X (VID `0x1A86`). Estos chips utilizan una interfaz de registros específica del fabricante (`CMD_WRITE = 0x9A`) en lugar de solicitudes estándar de la clase CDC.

#### PIDs admitidos (orden de detección automática)

| PID | Variante |
|-----|---------|
| `CH9102F_PID` | CH9102F |
| `CH9102X_PID` | CH9102X |

#### Algoritmo de velocidad en baudios

Se calcula un valor de registro de 16 bits a partir de una fórmula personalizada de divisor de reloj. La fuente de reloj se selecciona en bandas:

| Rango de baudios | Fuente de reloj | Byte divisor `b` |
|---|---|---|
| > 23 529 bps | 6 000 000 | 3 |
| > 2 941 bps | 750 000 | 2 |
| > 367 bps | 93 750 | 1 |
| ≤ 367 bps | 11 719 | 0 |

Casos especiales: 921 600 bps → `(0xF3, 7)` y 307 200 bps → `(0xD9, 7)`.

El valor resultante se escribe en el registro `0x1312` con el bit 7 activado: `wValue = (factor << 8) | divisor | 0x80`.

#### Registro de control de línea (LCR — `0x2518`)

| Campo de bits | Significado |
|---|---|
| `0x80` | Habilitar RX |
| `0x40` | Habilitar TX |
| `0x20` | Selección de paridad mark/space |
| `0x10` | Paridad par |
| `0x08` | Habilitar paridad |
| `0x04` | 2 bits de parada |
| `0x03/02/01/00` | 8/7/6/5 bits de datos |

#### Control del módem (`CMD_MODEM_OUT = 0xA4`)

DTR → bit 5 (`0x20`), RTS → bit 6 (`0x40`). Ambas señales se escriben en una única solicitud al fabricante.

---

### PL2303 (`usb_host_pl2303_vcp.c`)

Está dirigido a los Prolific PL2303 y sus variantes (VID `0x067B`).

#### PIDs admitidos (orden de detección automática)

| Constante PID | Variante |
|---|---|
| `PL2303_PID` | Estándar |
| `PL2303_PID_HXD` | Variante HXD |
| `PL2303_PID_RSAQ2` | RSAQ2 |
| `PL2303_PID_DCU11` | DCU11 |

#### Velocidad en baudios

La velocidad en baudios se divide entre los campos `wValue` (16 bits altos) y `wIndex` (16 bits bajos) de una solicitud `SET_LINE_CTL (0x20)` al fabricante, siguiendo el protocolo del controlador Linux para PL2303 HX.

#### Control de línea

Todos los parámetros de línea (bits de datos, paridad, bits de parada) se codifican en un valor de 16 bits y se escriben mediante una segunda solicitud `SET_LINE_CTL`:

| Parámetro | Codificación |
|---|---|
| Bits de datos | 5→`0x00`, 6→`0x01`, 7→`0x02`, 8→`0x03` |
| Paridad | Ninguna/Impar/Par/Mark/Space → `0x00/0x08/0x18/0x28/0x38` |
| Bits de parada | 1→`0x00`, 2→`0x04` |

#### Control del módem

DTR y RTS se activan/desactivan con solicitudes independientes al fabricante:

| Señal | Solicitud de activación | Solicitud de desactivación |
|---|---|---|
| DTR | `0x12` | `0x11` |
| RTS | `0x14` | `0x13` |

---

### STM32 VCP (`usb_host_stm32_vcp.c`)

Está dirigido a microcontroladores STM32 configurados como VCP USB (VID `0x0483`). A diferencia de los chips WCH y Prolific, el firmware STM32 implementa solicitudes estándar de la clase CDC: no se requieren comandos al fabricante.

#### PIDs admitidos (orden de detección automática)

| Constante PID | Placa |
|---|---|
| `STM32F4_DISCOVERY_PID` | STM32F4 Discovery |
| `STM32F1_BLUEPILL_PID` | STM32F1 Blue Pill |
| `STM32G0_NUCLEO_PID` | STM32G0 Nucleo |
| `STM32H7_NUCLEO_PID` | STM32H7 Nucleo |
| `STM32L4_NUCLEO_PID` | STM32L4 Nucleo |

#### Solicitudes de la clase CDC utilizadas

| Función | Solicitud CDC | Dirección |
|---|---|---|
| `stm32_line_coding_set` | `SET_LINE_CODING` | clase, interfaz OUT |
| `stm32_line_coding_get` | `GET_LINE_CODING` | clase, interfaz IN |
| `stm32_set_control_line_state` | `SET_CONTROL_LINE_STATE` | bitmap: DTR=bit0, RTS=bit1 |

STM32VCP es el único controlador de este módulo que también proporciona `line_coding_get`.

---

## Resumen de dispositivos admitidos

| Conjunto de chips | Fabricante | VID | Origen del controlador | Notas |
|---|---|---|---|---|
| FT23x | FTDI | `0x0403` | Integrado en ESP-IDF | Puente USB-UART habitual |
| CP210x | Silicon Labs | `0x10C4` | Integrado en ESP-IDF | Muy común en placas de desarrollo |
| CH34x | WCH | `0x1A86` | Integrado en ESP-IDF | Serie CH340/CH341 |
| PL2303 | Prolific | `0x067B` | Personalizado del proyecto | PL2303, HXD, RSAQ2, DCU11 |
| CH9102F/X | WCH | `0x1A86` | Personalizado del proyecto | Puente WCH más reciente |
| STM32 VCP | STMicroelectronics | `0x0483` | Personalizado del proyecto | Placas F1/F4/G0/H7/L4 |

---

## Secuencia de inicialización y limpieza

```mermaid
sequenceDiagram
    participant App as ESP3DUsbSerialClient<br/>(Capa de aplicación)
    participant Init as usb_serial.cpp
    participant PHY as USB OTG PHY
    participant Host as Biblioteca de host USB
    participant Task as usb_lib_task
    participant CDC as Controlador CDC-ACM
    participant VCP as Servicio VCP

    App->>Init: usb_serial_init()
    Init->>PHY: usb_new_phy() - modo host
    Init->>Host: usb_host_install()
    Init-->>App: ESP_OK

    App->>Init: usb_serial_create_task()
    Init->>Task: xTaskCreatePinnedToCore(usb_lib_task)
    Init->>CDC: cdc_acm_host_install()
    Init->>VCP: registrar FT23x, CP210x, CH34x
    Init->>VCP: registrar PL2303, CH9102, STM32VCP
    Init-->>App: ESP_OK

    loop bucle de eventos USB
        Task->>Host: usb_host_lib_handle_events()
        Host-->>Task: event_flags
        alt NO_CLIENTS
            Task->>Host: usb_host_device_free_all()
        else ALL_FREE
            Task->>Task: registrar y continuar (compatibilidad con reconexión)
        end
    end

    App->>Init: usb_serial_deinit()
    Init->>CDC: cdc_acm_host_uninstall()
    Init->>Task: vTaskDelete(usb_serial_xHandle)
    Init->>Host: usb_host_device_free_all()
    Init->>Host: usb_host_uninstall()
    Init->>PHY: usb_del_phy()
```

---

## Flujo de conexión de dispositivos

```mermaid
sequenceDiagram
    participant Conn as Tarea de conexión<br/>(esp3d_usb_serial_connection_task)
    participant Client as ESP3DUsbSerialClient
    participant VCP as Servicio VCP
    participant Driver as Controlador VCP emparejado<br/>(CH9102 / PL2303 / STM32 / …)
    participant CDC as Host CDC-ACM

    Conn->>Client: connectDevice()
    Client->>VCP: VCP::open(pid, interface, config)
    VCP->>Driver: xxx_vcp_open(pid, interface, config)
    Driver->>CDC: cdc_acm_host_open(VID, PID, ...)
    CDC-->>Driver: cdc_hdl
    Driver->>Driver: Enganchar los callbacks de intf_func\n(line_coding_set, set_control_line_state)
    Driver-->>VCP: ESP_OK + cdc_hdl
    VCP-->>Client: Manejador de CdcAcmDevice

    Client->>Driver: line_coding_set() - baudios / formato
    Client->>Driver: set_control_line_state() - DTR / RTS

    loop Datos RX
        CDC-->>Client: rx_callback(data, len)
        Client->>Client: handle_rx() → añadir a la cola RX
    end

    alt Evento de desconexión del dispositivo
        CDC-->>Client: handle_event(DEVICE_DISCONNECTED)
        Client->>Client: setConnected(false)\n_disconnect_pending = true
    end
```

---

## Dependencias

```mermaid
graph TD
    subgraph This["bsp_usb_serial"]
        usb_serial["usb_serial.cpp"]
        ch9102["ch9102/\nusb_host_ch9102_vcp.c"]
        pl2303["pl2303/\nusb_host_pl2303_vcp.c"]
        stm32["stm32/\nusb_host_stm32_vcp.c"]
    end

    subgraph IDF["Componentes de ESP-IDF"]
        usb_host_lib["usb/usb_host.h"]
        cdc_acm["usb/cdc_acm_host.h"]
        usb_phy["esp_private/usb_phy.h"]
        cdc_common["esp_private/cdc_host_common.h"]
        usb_types["usb/usb_types_ch9.h"]
        vcp_idf["usb/vcp.hpp\nvcp_ch34x / vcp_cp210x / vcp_ftdi"]
    end

    subgraph App["Capa de aplicación"]
        usb_client["ESP3DUsbSerialClient\nserial_transports"]
    end

    subgraph Log["Registro"]
        esp3d_log["esp3d_log\nPlataforma principal"]
    end

    usb_serial --> usb_host_lib
    usb_serial --> cdc_acm
    usb_serial --> usb_phy
    usb_serial --> vcp_idf
    usb_serial --> ch9102
    usb_serial --> pl2303
    usb_serial --> stm32
    ch9102 --> cdc_acm
    ch9102 --> cdc_common
    ch9102 --> usb_types
    pl2303 --> cdc_acm
    pl2303 --> cdc_common
    pl2303 --> usb_types
    stm32 --> cdc_acm
    stm32 --> cdc_common
    stm32 --> usb_types
    usb_serial --> Log
    App --> usb_serial
```

### Dependencias externas

| Dependencia | Fuente | Propósito |
|---|---|---|
| `usb/usb_host.h` | ESP-IDF | Biblioteca host USB (instalación, bucle de eventos, gestión de dispositivos) |
| `usb/cdc_acm_host.h` | ESP-IDF | Controlador host de clase CDC-ACM |
| `esp_private/usb_phy.h` | ESP-IDF | Control del PHY USB OTG interno |
| `esp_private/cdc_host_common.h` | ESP-IDF | Internos de `cdc_acm_dev_hdl_t` para enganchar `intf_func` |
| `usb/vcp.hpp` + cabeceras del chip | ESP-IDF | Abstracción de VCP + FT23x, CP210x y CH34x integrados |
| `freertos/task.h` | ESP-IDF | Creación, fijación a núcleo y eliminación de tareas |
| `esp3d_log` | Plataforma central | Registro estructurado (consulte [logging.md](esp3d_log.md)) |

---

## Resumen de la tarea FreeRTOS

| Nombre de la tarea | Función | Pila | Prioridad | Núcleo |
|---|---|---|---|---|
| `usb_lib` | `usb_lib_task` | `ESP3D_USB_LIB_TASK_SIZE` | `ESP3D_USB_LIB_TASK_PRIORITY` | `ESP3D_USB_LIB_TASK_CORE` |

Las constantes de la tarea están definidas en `usb_serial_def.h`. La tarea se ejecuta durante toda la vida útil del servicio serie USB y no debe quedarse sin tiempo de CPU, ya que controla todos los eventos del host USB, incluida la enumeración y la desconexión de dispositivos.

---

## Notas de diseño

### Manejo de excepciones en `usb_lib_task`

La llamada a `usb_host_lib_handle_events()` está envuelta en `try/catch(...)`. Esto es intencionado: un problema conocido de ESP-IDF puede producir excepciones C++ espurias en eventos de desconexión en caliente de dispositivos. Capturarlas evita que la tarea falle y conserva la capacidad de reconexión.

### Desconexión diferida

`ESP3DUsbSerialClient::handle_event()` no destruye el `CdcAcmDevice` directamente cuando se produce `CDC_ACM_HOST_DEVICE_DISCONNECTED` (ese evento llega desde el contexto de la tarea del host USB). En su lugar, establece `_connected = false` y `_disconnect_pending = true`. La destrucción real del dispositivo se aplaza a `handle()` o `end()`, que poseen el mutex de TX y pueden liberar el objeto con seguridad sin competir con la ruta bloqueante `tx_blocking()`.

### Propiedad del PHY

`usb_serial_init()` adquiere la propiedad exclusiva del PHY USB OTG interno mediante `usb_new_phy()` y pasa `skip_phy_setup = true` a `usb_host_install()` para evitar que la biblioteca host vuelva a configurar el PHY. El identificador se guarda en el estático privado del módulo `phy_hdl` y solo se libera en `usb_serial_deinit()`.

### Patrón de gancho para controladores personalizados

Los tres controladores personalizados del proyecto comparten el mismo patrón de integración:

1. Abrir el dispositivo CDC-ACM mediante `cdc_acm_host_open()` usando el VID y el PID específicos del chip.
2. Obtener el `cdc_acm_dev_hdl_t` sin procesar.
3. Sobrescribir `intf_func.line_coding_set` e `intf_func.set_control_line_state` (y `line_coding_get` para STM32) con implementaciones específicas del chip.

Esto significa que las llamadas públicas `cdc_acm_host_line_coding_set()` y `cdc_acm_host_set_control_line_state()` de la capa host CDC-ACM se dirigen de forma transparente al protocolo correcto del chip sin ningún cambio en la capa superior.

---

## Documentación relacionada

- [serial_transports.md](Communication_Transports.md) — `ESP3DUsbSerialClient`: el cliente serie USB a nivel de aplicación que consume este controlador
- [bsp.md](bsp.md) — Descripción general completa del módulo BSP y de los módulos de controladores hermanos
- [bsp_bsp_board_initialization.md](bsp_bsp_board_initialization.md) — Secuencia de inicialización de la placa que determina qué transporte está activo
- [logging.md](esp3d_log.md) — Referencia de las macros `esp3d_log` / `esp3d_log_e`
- [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) — Ciclo de vida de la conexión entre transportes y códigos de estado
