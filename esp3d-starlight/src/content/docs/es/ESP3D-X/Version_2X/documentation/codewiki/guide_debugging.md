---
title: "Depuración y pruebas"
---

# Depuración y pruebas
Archivos fuente relevantes

- [boards/pibot_pendant_v1_0/components/bsp/board_init.h](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/components/bsp/board_init.h)
- [boards/pibot_pendant_v1_0/components/bsp/control_event.h](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/components/bsp/control_event.h)
- [cmake/dev_tools.cmake](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake)
- [components/esp3d_log/CMakeLists.txt](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/CMakeLists.txt)
- [components/esp3d_log/esp3d_log.c](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.c)
- [components/esp3d_log/esp3d_log.h](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.h)
- [components/esp3d_log/esp3d_log_backend.h](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log_backend.h)
- [components/esp3d_log/library.json](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/library.json)
- [docs/architecture/authentication_lifecycle.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md?plain=1)
- [docs/features/features.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/features.md?plain=1)
- [docs/guides/esp3d_log_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md?plain=1)
- [main/display/components/panel_component.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp)
- [main/display/components/panel_component.h](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h)
- [main/modules/log/sd/esp3d_log_sd_backend.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/log/sd/esp3d_log_sd_backend.cpp)
- [main/modules/log/uart2/esp3d_log_uart2_backend.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/log/uart2/esp3d_log_uart2_backend.cpp)
- [main/modules/log/websocket/esp3d_log_websocket_backend.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/log/websocket/esp3d_log_websocket_backend.cpp)
- [sdkconfig](https://github.com/luc-github/ESP3D-X/blob/main/sdkconfig)
- [tools/bt_client/fluidnc_ble.py](https://github.com/luc-github/ESP3D-X/blob/main/tools/bt_client/fluidnc_ble.py)
- [tools/bt_client/fluidnc_bt.py](https://github.com/luc-github/ESP3D-X/blob/main/tools/bt_client/fluidnc_bt.py)
- [tools/fonts/Conversions.txt](https://github.com/luc-github/ESP3D-X/blob/main/tools/fonts/Conversions.txt)
- [tools/fw_simulator/fluidnc.py](https://github.com/luc-github/ESP3D-X/blob/main/tools/fw_simulator/fluidnc.py)
- [tools/fw_simulator/fw_simulator.py](https://github.com/luc-github/ESP3D-X/blob/main/tools/fw_simulator/fw_simulator.py)
- [tools/fw_simulator/grbl.py](https://github.com/luc-github/ESP3D-X/blob/main/tools/fw_simulator/grbl.py)

## Propósito y alcance

Esta página ofrece orientación práctica para depurar y probar el firmware del PiBot CNC Pendant. Cubre el sistema de registro centralizado, la inspección de la cola de mensajes, la validación de las suscripciones de valores, la depuración de las transiciones de pantalla y la resolución de problemas del protocolo de comunicación. Estas herramientas son esenciales para mantener la estabilidad de la interfaz basada en LVGL y de la comunicación en tiempo real con los controladores FluidNC/grblHAL.

---

## Sistema de registro

El firmware utiliza un componente de registro especializado, `esp3d_log`, que admite salida multilínea, marcas de tiempo y backends enchufables.

### Configuración del nivel de registro

Los niveles de registro se definen en `esp3d_log.h` y se configuran de forma global mediante `cmake/dev_tools.cmake`.

| Nivel | Macro | Descripción |
| --- | --- | --- |
| 0 | N/A | Registro desactivado |
| 1 | `esp3d_log_e` | Solo mensajes de error |
| 2 | `esp3d_log_w` | Advertencias y errores |
| 3 | `esp3d_log_d` | Depuración, advertencias y errores |
| 4 | `esp3d_log` | Todos los mensajes (Verbose) |

Sources:[components/esp3d_log/esp3d_log.h#28-32](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.h#L28-L32)[cmake/dev_tools.cmake#37-44](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake#L37-L44)

### Implementación del registro

La función de salida principal `esp3d_log_output` se encarga de dividir el texto multilínea y de ensamblarlo en un búfer final. Añade al principio una cabecera que contiene el nombre del archivo, el número de línea y el nombre de la función [components/esp3d_log/esp3d_log.c#200-201](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.c#L200-L201) El acceso a los búferes estáticos internos de formato está protegido por `s_log_mutex` para garantizar la seguridad entre hilos en las tareas de la interfaz y de comunicación [components/esp3d_log/esp3d_log.c#49-50](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.c#L49-L50)

```
// Example usage in code
esp3d_log_d("Initializing %s at baud %d", client_name, baud);
esp3d_log_e("Failed to allocate message buffer");
```

El sistema incluye una utilidad `esp3d_log_u64_to_str` (con el alias `U64_STR(x)`) porque algunas implementaciones de `printf` de la biblioteca estándar en ESP32 carecen de compatibilidad con `%llu` [components/esp3d_log/esp3d_log.h#108-111](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.h#L108-L111) Utiliza 4 búferes rotativos para permitir varias llamadas dentro de una misma línea de registro [components/esp3d_log/esp3d_log.c#100-102](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.c#L100-L102)

Sources:[components/esp3d_log/esp3d_log.c#49-129](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.c#L49-L129)[components/esp3d_log/esp3d_log.h#108-118](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.h#L108-L118)

### Configuración avanzada y backends

Los desarrolladores pueden ajustar el comportamiento del registro en `cmake/dev_tools.cmake`:

- `ESP3D_LOG_TIMESTAMP`: Añade `[+SSSSs.MMM]` (segundos/ms desde el arranque) al principio de cada línea [cmake/dev_tools.cmake#56-57](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake#L56-L57)
- `DISABLE_COLOR_LOG`: Activa o desactiva los códigos de color ANSI para los terminales serie [cmake/dev_tools.cmake#50-51](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake#L50-L51)
- `ESP3D_LOG_BUFFER_SIZE`: Define el tamaño máximo de una línea de registro formateada (512 bytes de forma predeterminada) [cmake/dev_tools.cmake#68-69](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake#L68-L69)
- `ESP3D_LOG_PREFIX`: Su valor predeterminado es `;`, de modo que la salida de registro enviada por una línea serie CNC compartida se trate como un comentario en el firmware de destino [components/esp3d_log/esp3d_log.h#50-52](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.h#L50-L52)

El firmware admite cinco backends seleccionados en tiempo de compilación mediante `ESP3D_LOG_BACKEND`[components/esp3d_log/esp3d_log.h#37-41](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.h#L37-L41):

1. Serie (0): Salida UART estándar mediante `esp_log_write`[components/esp3d_log/CMakeLists.txt#25-26](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/CMakeLists.txt#L25-L26)
2. Tarjeta SD (1): Escribe los registros en la tarjeta SD [main/modules/log/sd/esp3d_log_sd_backend.cpp#1-10](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/log/sd/esp3d_log_sd_backend.cpp#L1-L10)
3. UART2 (2): Salida hacia un puerto UART secundario [main/modules/log/uart2/esp3d_log_uart2_backend.cpp#1-10](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/log/uart2/esp3d_log_uart2_backend.cpp#L1-L10)
4. Telnet (3): Envía los registros en flujo por una conexión Telnet [main/modules/log/telnet/esp3d_log_telnet_backend.cpp#1-10](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/log/telnet/esp3d_log_telnet_backend.cpp#L1-L10)
5. WebSocket (4): Difunde los registros a los clientes WebSocket conectados [main/modules/log/websocket/esp3d_log_websocket_backend.cpp#1-10](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/log/websocket/esp3d_log_websocket_backend.cpp#L1-L10)

Fuentes:[cmake/dev_tools.cmake#59-69](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake#L59-L69)[components/esp3d_log/CMakeLists.txt#3-10](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/CMakeLists.txt#L3-L10)[docs/guides/esp3d_log_guide.md#101-110](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md?plain=1#L101-L110)

---

## Depuración de colas de mensajes

### Descripción general de la arquitectura de colas

El sistema de comunicación se basa en una arquitectura de doble cola (RX y TX) implementada en la clase base `ESP3DClient`.

Título: Entidades de código de la cola de mensajes

```mermaid
flowchart TD
    subgraph Consumer
        GCODE["GcodeHandler"]
    end
    subgraph subGraph1 ["Clase base ESP3DClient"]
        RXQ["_rx_queue (std::deque)"]
        TXQ["_tx_queue (std::deque)"]
        RXM["_rx_mutex"]
        TXM["_tx_mutex"]
        ADDRX["addRxData()"]
        POPRX["popRx()"]
    end
    subgraph subGraph0 ["Implementaciones de transporte"]
        SERIAL["ESP3DSerialClient"]
        USB["ESP3DUsbSerialClient"]
        BT["ESP3DBTSerialClient"]
        BLE["ESP3DBTBleClient"]
    end
    SERIAL --> ADDRX
    USB --> ADDRX
    ADDRX --> RXQ
    RXQ --> POPRX
    POPRX --> GCODE
    RXM -.-> RXQ
    TXM -.-> TXQ
```

Fuentes:[main/core/esp3d_client.cpp#34-247](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_client.cpp#L34-L247)[docs/architecture/connection_management.md#52-58](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md?plain=1#L52-L58)

### Inspección del estado de la cola

Para depurar el retraso de comunicación o los comandos "atascados", los desarrolladores pueden inspeccionar el tamaño de las colas y el uso de memoria con `getRxMsgsCount()` y `getTxMsgsCount()`[main/core/esp3d_client.cpp#114-147](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_client.cpp#L114-L147)

---

## Depuración de las suscripciones de valores

El servicio `esp3dTftValues` es un sistema pub/sub para datos CNC en tiempo real (posiciones, overrides, estado).

Título: Flujo de datos de la suscripción de valores

```mermaid
flowchart LR
    subgraph subGraph2 ["Suscriptores de la UI"]
        JOG["JogScreen::on_value_changed"]
        STAT["StatusScreen::on_value_changed"]
    end
    subgraph subGraph1 ["Registro: ESP3DValues"]
        VAL_SET["set_value(ESP3DValuesIndex, value)"]
        MAP["_values_map"]
    end
    subgraph subGraph0 ["Fuente de datos"]
        PARSER["GcodeHandler::processStatus()"]
    end
    PARSER --> VAL_SET
    VAL_SET --> MAP
    MAP --> JOG
    MAP --> STAT
```

### Patrones de depuración habituales

1. Seguir las suscripciones: Registre cada vez que se activa un callback para asegurarse de que el analizador está extrayendo los datos correctamente.
2. Verificar la cancelación de la suscripción: Asegúrese de que se llama a `unsubscribe()` en `prepareForDestruction()`. Si no se hace, se producen fallos cuando el sistema de publicación/suscripción intenta llamar a un método de un objeto de pantalla ya eliminado [main/display/cnc/screens/jog_screen.cpp#1123-1161](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/jog_screen.cpp#L1123-L1161)

Fuentes:[main/display/cnc/screens/jog_screen.cpp#1123-1161](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/jog_screen.cpp#L1123-L1161)[docs/architecture/connection_management.md#52-58](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md?plain=1#L52-L58)

---

## Depuración de componentes de la interfaz: PanelComponent

`PanelComponent` administra los elementos interactivos con navegación mediante codificador rotatorio. Un problema habitual es la «navegación fantasma», en la que los pulsos del codificador procedentes de la pantalla anterior afectan a la nueva. El constructor llama explícitamente a `VirtualButtonsComponent::resetEncoderSteps()` para evitarlo [main/display/components/panel_component.cpp#41-45](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L41-L45)

### Depuración del modo del codificador

`PanelComponent` funciona en dos modos: `PANEL_NAVIGATION_MODE` y `PANEL_EDITING_MODE`[main/display/components/panel_component.h#34-35](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h#L34-L35) Si un elemento no responde al codificador, compruebe si se llamó a `enableEncoderFor()` con el modo correcto [main/display/components/panel_component.cpp#333-356](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L333-L356)

Fuentes:[main/display/components/panel_component.cpp#29-62](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L29-L62)[main/display/components/panel_component.h#34-53](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h#L34-L53)

---

## Herramientas de pruebas

### Simulador de firmware

El directorio `tools/fw_simulator/` contiene scripts de Python para simular controladores CNC (Marlin, Grbl, FluidNC). Esto permite probar el mando CNC sin hardware CNC físico [tools/fw_simulator/fw_simulator.py#1-11](https://github.com/luc-github/ESP3D-X/blob/main/tools/fw_simulator/fw_simulator.py#L1-L11)

- `fw_simulator.py`: el punto de entrada principal. Detecta los puertos serie y enruta el G-code a la lógica de firmware correspondiente [tools/fw_simulator/fw_simulator.py#12-32](https://github.com/luc-github/ESP3D-X/blob/main/tools/fw_simulator/fw_simulator.py#L12-L32)
- `fluidnc.py`: simula los informes de estado de FluidNC y los comandos Jog.

Sources:[tools/fw_simulator/fw_simulator.py#1-75](https://github.com/luc-github/ESP3D-X/blob/main/tools/fw_simulator/fw_simulator.py#L1-L75)

### Sistema de compilación y herramientas de desarrollo

El archivo `cmake/dev_tools.cmake` proporciona varias banderas para facilitar el desarrollo:

- `NO_CONNECTION_LOCK`: defínalo en `1` en las compilaciones de desarrollo para mantener la interfaz interactiva incluso cuando no haya ninguna CNC conectada [cmake/dev_tools.cmake#83-88](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake#L83-L88)
- `ESP3D_SNAPSHOT_FEATURE`: habilita la API de instantáneas de LVGL para volcar pantallas en la tarjeta SD [cmake/dev_tools.cmake#74-75](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake#L74-L75)
- `-Werror=unused-variable`: se aplica en tiempo de compilación para garantizar la limpieza del código [cmake/dev_tools.cmake#11](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake#L11-L11)

Sources:[cmake/dev_tools.cmake#1-90](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake#L1-L90)

---

## Lista de comprobación para la solución de problemas

| Síntoma | Posible causa | Paso de depuración |
| --- | --- | --- |
| Interfaz bloqueada | Interbloqueo del mutex | Revise el uso de `s_log_mutex` en la salida de `esp3d_log` [components/esp3d_log/esp3d_log.c#49-50](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.c#L49-L50) |
| Fallo al cambiar de pantalla | Falta la desuscripción | Verifique que se llame a `esp3dTftValues.unsubscribe` en `prepareForDestruction`. |
| Datos de posición obsoletos | Fallo del analizador | Use `fw_simulator.py` para enviar cadenas de estado conocidas y compruebe la salida del registro. |
| Sin comunicación serie | Velocidad de baudios no coincidente | Verifique "Serial initialized" en `ESP3D_LOG` y revise los ajustes de NVS. |
| Clics fantasma del codificador | Búfer no vaciado | Asegúrese de que el constructor de `PanelComponent` vacíe el búfer del codificador [main/display/components/panel_component.cpp#41-45](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L41-L45) |

Fuentes:[main/core/esp3d_client.cpp#42-80](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_client.cpp#L42-L80)[main/display/components/panel_component.cpp#41-45](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L41-L45)[cmake/dev_tools.cmake#83-88](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake#L83-L88)[components/esp3d_log/esp3d_log.c#49-50](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.c#L49-L50)
