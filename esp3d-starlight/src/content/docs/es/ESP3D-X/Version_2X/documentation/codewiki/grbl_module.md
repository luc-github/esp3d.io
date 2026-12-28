---
title: "Módulo GRBL"
---

# Módulo GRBL

## Descripción general

`grbl_module` es la **capa de interfaz de usuario específica del firmware GRBL** del mando CNC Pibot. Proporciona un conjunto completo de pantallas de LVGL, un componente superpuesto de estado de conexión y un enrutador de pantallas centralizado, todo ello ajustado al clásico protocolo del controlador CNC GRBL (no FluidNC ni grblHAL).

Sus responsabilidades son:

- Analizar y reaccionar a los informes de estado de GRBL (`<Idle|MPos:…>`, `[PRB:…]`, `error:…`, etc.) mediante suscripciones de `ESP3DValues`
- Mostrar el estado de la máquina en tiempo real (posiciones, estado del firmware, estados de los pines)
- Permitir que el operador interactúe con la máquina: cambios de herramienta, sondeo, transferencia de archivos, ajustes
- Dirigir cada solicitud de creación de pantalla a la función `create()` correcta mediante un único despachador `createScreen()`

El módulo se encuentra en `main/display/cnc/grbl/` y se compila solo cuando se selecciona el destino CNC GRBL en el sistema de compilación.

---

## Descripción general de la arquitectura

```mermaid
graph TD
    subgraph grbl_module["Módulo GRBL - main/display/cnc/grbl/"]
        router["Router de pantallas\nesp3d_screen_type.cpp\ncreateScreen()"]

        subgraph screens["Pantallas"]
            change_tool["changeTool\nPantalla"]
            files["files\nPantalla"]
            probe["probe\nPantalla"]
            shared_screens["Pantallas compartidas\n(main, jog, status,\nsettings, macros, …)"]
        end

        subgraph components_grbl["Componentes de GRBL"]
            conn_status["Estado de conexión\nComponente"]
        end
    end

    subgraph shared_cnc["Pantallas CNC compartidas\nmain/display/cnc/screens/"]
        jog_s["Jog"]
        status_s["Estado"]
        main_s["Principal"]
        settings_s["Ajustes"]
        macros_s["Macros"]
    end

    subgraph infra["Infraestructura principal"]
        values["ESP3DValues\n(observables)"]
        gcode_host["GCode Host\ngcodeHostService"]
        gcode_handler["GRBL GCode\nHandler"]
        globalfs["GlobalFS\n(pendant SD)"]
        ui_mgr["UIManager"]
    end

    router --> change_tool
    router --> files
    router --> probe
    router --> shared_screens
    shared_screens --> shared_cnc

    change_tool --> conn_status
    probe --> conn_status

    change_tool --> values
    files --> values
    probe --> values

    change_tool --> gcode_handler
    files --> gcode_host
    probe --> gcode_handler

    files --> globalfs

    router --> ui_mgr
```

### Restricciones arquitectónicas clave

| Restricción | Detalle |
|---|---|
| **LVGL de un solo hilo** | Todas las operaciones de la interfaz se ejecutan en el Core 1. Ninguna llamada a LVGL desde las tareas de escaneo de FreeRTOS. |
| **Transiciones de pantalla mediante temporizador** | La destrucción y la creación usan `lv_timer_create` para evitar destruir objetos dentro de callbacks de eventos (macro `ESP3D_TRANSITION_TIMER_BODY`). |
| **Actualizaciones de valores mediante suscripciones** | Las pantallas se suscriben a los observables de `ESP3DValues`; los callbacks son despachados por el manejador de GCode de GRBL en el hilo de LVGL. |
| **Seguridad de memoria** | Todas las asignaciones en el heap usan `std::nothrow` con comprobaciones explícitas de `nullptr`. Los parámetros de sondeo se almacenan en un `std::map` con una guarda estática por pantalla. |
| **Cancelación cooperativa** | La tarea asíncrona de escaneo de SD comprueba un indicador `scan_cancel_requested` dentro de su bucle `readdir`; nunca se le fuerza la finalización. |

---

## Componentes del módulo

### 1. Router de pantallas

**Archivo:** `main/display/cnc/grbl/screens/esp3d_screen_type.cpp`

Un único despachador `createScreen(ESP3DScreenType)` que asigna cada valor del enum `ESP3DScreenType` a la función `create()` correspondiente. Es el **único punto de entrada** para la navegación entre pantallas dentro del módulo GRBL, y aplica guardas de funcionalidad en tiempo de compilación (`ESP3D_WIFI_FEATURE`, `ESP3D_BT_SERIAL_FEATURE`, etc.) para que los tipos de pantalla no utilizados queden excluidos del binario.

→ Ver [grbl_module_screen_router.md](grbl_module_screen_router.md)

---

### 2. Componente de estado de conexión

**Archivo:** `main/display/cnc/grbl/components/connection_status.h`

Un widget ligero de LVGL superpuesto, situado en la esquina superior derecha de cualquier pantalla que necesite información del estado de conexión. Se suscribe a los observables `server_status` y `transport_status`, deriva un icono visual a partir de los códigos de estado de dos caracteres y abre `connection_status_screen` al hacer clic.

| Carácter | Significado |
|---|---|
| `?` | Desconectado / no conectado |
| `A` | Autenticación fallida |
| `T` | Conectando (handshake de transporte o de servidor) |
| `C` | Conectado — control CNC completo activo |
| `.` | Radio apagada |

→ Ver [grbl_module_connection_status.md](grbl_module_connection_status.md)

---

### 3. Pantalla de cambio de herramienta

**Archivo:** `main/display/cnc/grbl/screens/change_tool_screen.cpp`

Interfaz de operador para los cambios de herramienta en CNC. Admite dos modos:

- **Modo SET (M61Q)** — establece de inmediato el número de herramienta actual en el firmware, sin movimiento.
- **Modo CHANGE (M6T)** — cambio de herramienta totalmente automatizado mediante la macro `atc_manual` de FluidNC (se desplaza a la posición de cambio → se pausa para que el operador instale la herramienta → sondeo con avance lento).

Tras un M61Q, se ofrece al operador un paso de sondeo opcional mediante un botón **Probe** integrado que cede el control a la pantalla de sondeo y devuelve el resultado.

Máquina de estados: `IDLE → MOVING_TO_CHANGE → WAITING_USER → PROBING → SUCCESS / FAILED / CANCELLED`

→ Ver [grbl_module_change_tool.md](grbl_module_change_tool.md)

---

### 4. Pantalla de archivos

**Archivo:** `main/display/cnc/grbl/screens/files_screen.cpp`

Explorador de archivos de la **tarjeta SD del mando CNC local** (GRBL no tiene SD en el lado del firmware). Funciones principales:

- **Escaneo asíncrono de directorios** (tarea de FreeRTOS) que mantiene animado el spinner de LVGL mientras se lee la tarjeta SD: cero llamadas a LVGL en la tarea y cero llamadas al sistema de archivos en el hilo de LVGL.
- **Cuatro modos de acción sobre archivos** (Process/Macro/Rename/Delete) que se alternan mediante un interruptor de hardware o una pulsación táctil en el pie de página.
- **Transmisión de trabajos** mediante `gcodeHostService.addStream()`: el host de GCode envía líneas usando el control de flujo `ok` al controlador GRBL conectado.
- Admite el filtrado por extensión de archivo, el etiquetado de macros mediante `MacroManager`, el renombrado y el borrado.
- Mecanismo de redirección: tras lanzar un trabajo, la pantalla pasa a la pantalla de estado mediante un temporizador diferido.

→ Ver [grbl_module_files.md](grbl_module_files.md)

---

### 5. Pantalla de sondeo

**Archivo:** `main/display/cnc/grbl/screens/probe_screen.cpp`

Interfaz de sondeo CNC con una **máquina de estados de cuatro pasos**:

`PRE_CHECK → SEEK → RETRACT → FEED → APPLY_OFFSET`

Los parámetros configurables por el operador para cada eje (desplazamiento, recorrido máximo, distancia de retractación, velocidad de avance) se almacenan en un `std::map` estático que persiste entre recreaciones de la pantalla y se editan mediante el `inputScreen` compartido. Admite hasta 6 ejes (X Y Z A B C), la detección de sonda desconectada `|Pn:O` de grblHAL, indicadores de pines en tiempo real y el cálculo dinámico del tiempo de espera.

→ Ver [grbl_module_probe.md](grbl_module_probe.md)

---

## Flujo de datos: ciclo de vida de la pantalla

```mermaid
sequenceDiagram
    participant Op as Operador
    participant Router as createScreen()
    participant Screen as GrblScreen::create()
    participant Values as ESP3DValues
    participant Handler as Manejador de GCode GRBL

    Op->>Router: navegar (botón / atrás / menú)
    Router->>Screen: create()
    Screen->>Screen: Asignar objetos LVGL
    Screen->>Values: subscribe(firmware_status, positions, …)

    loop Actualizaciones en tiempo real
        Handler-->>Values: update(value, idx)
        Values-->>Screen: callback(idx, value, action)
        Screen->>Screen: Actualizar etiquetas / máquina de estados de control
    end

    Op->>Screen: botón / codificador
    Screen->>Handler: sendGcode(cmd)

    Op->>Screen: Atrás
    Screen->>Screen: prepareForDestruction()
    Screen->>Values: unsubscribe(all)
    Screen-->>Router: createScreen(RETURN_SCREEN) [mediante lv_timer]
```

---

## Flujo de datos: limitador de la visualización de posición

Todas las pantallas de GRBL que muestran MPos/WPos aplican un patrón de limitación compartido (intervalo mínimo de 250 ms) para evitar saturar el hilo de LVGL con actualizaciones de posición de 10 Hz procedentes del controlador GRBL:

```mermaid
flowchart TD
    A["callback on_positions_update\n(suscripción a ESP3DValues)"] --> B{¿Han transcurrido < 250 ms?}
    B -- sí --> C["Establecer el indicador pendiente\n(wpos_pending / mpos_pending)\nAlmacenar el último valor"]
    B -- no --> D["Actualizar la(s) etiqueta(s) inmediatamente\nRestablecer el indicador pendiente\nRegistrar la marca de tiempo"]
    C --> E["position_flush_timer_cb\nse activa cada 300 ms"]
    E --> F{¿Se ha establecido algún indicador pendiente?}
    F -- sí --> G["Leer todos los ejes desde\nel almacén de ESP3DValues\nActualizar todas las etiquetas de posición\nRestablecer los indicadores"]
    F -- no --> H["Sin acción"]
```

---

## Patrón de escaneo SD asíncrono (pantalla de archivos)

La pantalla de archivos utiliza un modelo estricto de propiedad en dos capas para mantener la seguridad entre hilos de la tarea de escaneo de FreeRTOS y del hilo de la interfaz de LVGL:

```mermaid
sequenceDiagram
    participant LVGL as Tarea LVGL (núcleo 1)
    participant Task as Tarea de escaneo (FreeRTOS)
    participant SD as GlobalFS / SD

    LVGL->>Task: xTaskCreate(file_scan_task)
    LVGL->>LVGL: Mostrar el spinner, iniciar scan_check_timer

    loop Escaneo de directorio
        Task->>SD: readdir()
        Task->>Task: Añadir a staging_entries_
        Task->>Task: Comprobar la bandera scan_cancel_requested
    end

    Task->>Task: Establecer scan_completed = true
    Task->>Task: vTaskDelete(self)

    LVGL->>LVGL: scan_check_timer_cb consulta scan_completed
    LVGL->>LVGL: Copiar staging_entries_ → entries_
    LVGL->>LVGL: Reconstruir la interfaz de la lista de archivos
    LVGL->>LVGL: Eliminar scan_check_timer
```

**Regla**: la tarea de escaneo **nunca** llama a ninguna función `lv_*`. El temporizador de LVGL **nunca** llama a ninguna función del sistema de archivos.

---

## Relaciones con otros módulos

| Módulo | Relación |
|---|---|
| **fluidnc_module** | Módulo hermano para el firmware FluidNC; estructura de pantalla idéntica, controlador GCode diferente |
| **grblhal_module** | Módulo hermano para el firmware grblHAL; añade los ejes UVW, la nomenclatura `$376`, la detección de sonda `|Pn:O` |
| **UI Framework & Screens** | Módulo padre; proporciona `GenericScreen`, `ListMenuScreen`, `UIManager` y las pantallas CNC compartidas (principal, jog, estado, ajustes, macros) |
| **CNC Firmware Integration** | `ESP3DGCodeHandlerService` (destino GRBL) analiza las respuestas del controlador y envía los valores a `ESP3DValues`; `gcodeHostService` transmite archivos GCode |
| **Core Platform & Infrastructure** | Sistema observable `ESP3DValues`, `ESP3DSettings` (NVS), macros de registro |
| **Storage & Configuration** | `GlobalFileSystem`, utilizado por la pantalla de archivos para el listado, el renombrado y el borrado en la SD |

---

## Índice de documentación de submódulos

| Submódulo | Descripción | Archivo |
|---|---|---|
| Enrutador de pantallas | Despachador centralizado `createScreen()` para todas las pantallas de GRBL | [grbl_module_screen_router.md](grbl_module_screen_router.md) |
| Componente de estado de conexión | Widget superpuesto que sigue el estado de la conexión y se abre al hacer clic | [grbl_module_connection_status.md](grbl_module_connection_status.md) |
| Pantalla de cambio de herramienta | Cambio de herramienta M6T / M61Q con máquina de estados y sonda opcional | [grbl_module_change_tool.md](grbl_module_change_tool.md) |
| Pantalla de archivos | Navegador de archivos SD del mando con escaneo asíncrono y transmisión de trabajos GCode | [grbl_module_files.md](grbl_module_files.md) |
| Pantalla de sonda | Secuencia de sondeo CNC de 4 pasos con parámetros por eje e indicadores de pin | [grbl_module_probe.md](grbl_module_probe.md) |


## Documentos de diseño (repositorio)

- [fluidnc](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/)
