---
title: "grbl_module_change_tool"
---

# grbl_module_change_tool

## Introducción

El módulo `grbl_module_change_tool` implementa la **pantalla de cambio de herramienta** para el destino de firmware CNC grbl. Ofrece un flujo de trabajo completo para el usuario al gestionar los cambios de herramienta en una máquina CNC controlada por grbl, y admite dos modos de funcionamiento distintos: un **CHANGE** físico (M6T) que pausa el firmware para que el operador sustituya físicamente la herramienta de corte, y un **SET** lógico (M61Q) que actualiza el número de herramienta activo en el estado del firmware sin mover la máquina.

La pantalla está impulsada por LVGL, se ejecuta en el Core 1 y sigue los mismos patrones seguros de transición y ciclo de vida basados en temporizadores que se utilizan en el resto de la interfaz del mando CNC. Se suscribe al sistema observable `ESP3DValues` para el estado del firmware, el estado del parser y las posiciones en vivo de la máquina; todas las actualizaciones se validan para comprobar el cambio antes de tocar los objetos de LVGL.

**Archivo fuente:** `main/display/cnc/grbl/screens/change_tool_screen.cpp`  
**Enum de tipo de pantalla:** `ESP3DScreenType::change_tool`

---

## Arquitectura

### Posición del módulo en el sistema

```mermaid
graph TD
    A[grbl_module_screen_router<br/>esp3d_screen_type.cpp] -->|"createScreen()"| B[grbl_module_change_tool<br/>change_tool_screen.cpp]
    B -->|navegar a| C[grbl_module_probe<br/>probe_screen.cpp]
    C -->|setReturnScreen / resultado| B
    B -->|volver atrás| D[main_screen]
    B -.->|superposición opcional| E[grbl_module_connection_status<br/>ConnectionStatusComponent]
    B -.->|superposición opcional| F[cnc_shared / firmware_status<br/>FirmwareStatusComponent]
    B -->|Comandos GCode| G[CNC_Firmware_Integration<br/>esp3d_gcode_host_service]
    H[Core_Platform / ESP3DValues] -->|suscripciones| B
```

La pantalla está registrada en el enrutador de pantallas de grbl ([grbl_module_screen_router](grbl_module_screen_router.md)) junto con todas las demás pantallas destinadas a grbl. Cuando el enrutador recibe `ESP3DScreenType::change_tool`, delega en `changeToolScreen::create()`.

---

## Estructura de componentes

```mermaid
graph LR
    subgraph grbl_module_change_tool
        CT[changeToolScreen espacio de nombres]
        ST[ToolChangeState enum]
        TM[ToolChangeMode enum]
        PC[PanelComponent<br/>encabezado del selector de herramienta]
        PD[Visualización de posición<br/>WPos / MPos]
        SB[Barra de estado]
        FS[Superposición FirmwareStatusComponent]
        CS[Superposición ConnectionStatusComponent]
    end

    CT --> ST
    CT --> TM
    CT --> PC
    CT --> PD
    CT --> SB
    CT --> FS
    CT --> CS
```

| Componente | Función |
|-----------|------|
| `ToolChangeState` | Máquina de estados interna — controla la etiqueta de la interfaz, las etiquetas de los botones y las acciones permitidas |
| `ToolChangeMode` | Selecciona el GCode que se envía — CHANGE (`M6 T<n>`) o SET (`M61 Q<n>`) |
| `PanelComponent` | Cabecera interactiva que muestra los campos **Mode** y **Target tool**; el codificador permite navegar y editar |
| Visualización de posición | Display en vivo de dos filas con la posición de trabajo (WPos) y la posición de máquina (MPos) por eje |
| Barra de estado | Área de texto de una sola línea que refleja el mensaje de estado actual |
| `FirmwareStatusComponent` | Superposición opcional — muestra el estado de alarma/ocupado del firmware; compartida entre las pantallas de CNC |
| `ConnectionStatusComponent` | Superposición opcional — muestra el estado del enlace de transporte; se puede tocar para abrir la pantalla de estado de la conexión |

---

## Máquina de estados

El ciclo de vida del cambio de herramienta se modela como una máquina de estados explícita. El estado actual determina qué acciones expone el botón central (Start / Resume / Cancel) y si el panel y el botón de retroceso son accesibles.

```mermaid
stateDiagram-v2
    [*] --> IDLE : create() - firmware IDLE

    IDLE --> MOVING_TO_CHANGE : Modo CHANGE del Button1\nSe envía M6 T target
    IDLE --> SUCCESS : Modo SET del Button1\nSe envía M61 Q target

    MOVING_TO_CHANGE --> WAITING_USER : Estado del firmware HOLD\nPausa por cambio de herramienta
    MOVING_TO_CHANGE --> FAILED : ALARM o tiempo de espera

    WAITING_USER --> PROBING : Button1 RESUME\nSe envía GRBL_RT_CYCLE_START
    WAITING_USER --> CANCELLED : Button1 CANCEL\nfeed-hold + reset

    PROBING --> SUCCESS : Estado del firmware IDLE\ncurrent_tool = target_tool
    PROBING --> FAILED : ALARM o tiempo de espera

    CANCELLED --> IDLE : El firmware se recupera a IDLE
    FAILED --> IDLE : El firmware se recupera a IDLE\nHOLD a IDLE o error a IDLE
    SUCCESS --> IDLE : El usuario edita el siguiente objetivo\no vuelve a entrar en la pantalla
```

### Referencia de estados

| Estado | Significado | Etiqueta del botón central |
|-------|---------|---------------------|
| `IDLE` | Listo para empezar | **Inicio** |
| `MOVING_TO_CHANGE` | Comando M6 enviado; el firmware se mueve a la posición de cambio | **Cancelar** |
| `WAITING_USER` | Firmware detenido (HOLD); el operador cambia la herramienta manualmente | **Reanudar** |
| `PROBING` | El firmware sondea la longitud de la herramienta tras reanudar | **Cancelar** |
| `SUCCESS` | Cambio de herramienta confirmado; `current_tool` actualizado | **Inicio** (siguiente cambio) |
| `FAILED` | Error, alarma, tiempo de espera agotado o misma herramienta detectada | **Inicio** (reintentar) |
| `CANCELLED` | El usuario canceló; el firmware se está restableciendo | *(deshabilitado)* |

---

## Modos de cambio de herramienta

```mermaid
flowchart LR
    subgraph CHANGE_mode["Modo CHANGE (M6)"]
        C1[Seleccione el destino T n] --> C2[Pulse Start]
        C2 --> C3[Envíe M6 T n]
        C3 --> C4[El firmware se mueve a la\nposición de cambio de herramienta]
        C4 --> C5[Firmware en HOLD\nCambie la herramienta físicamente]
        C5 --> C6[Pulse Resume]
        C6 --> C7[El firmware mide la\nlongitud de la herramienta]
        C7 --> C8[Éxito - T n activa]
    end

    subgraph SET_mode["Modo SET (M61)"]
        S1[Seleccione el destino T n] --> S2[Pulse Start]
        S2 --> S3[Enviar M61 Q n]
        S3 --> S4[El firmware actualiza\nla herramienta actual - sin movimiento]
        S4 --> S5[Opcional: aviso de sondeo]
    end
```

El modo activo se alterna pulsando **OK (Button 0)** mientras el elemento del panel **Mode** tiene el foco.

---

## Disposición de los botones

La pantalla utiliza tres botones físicos/virtuales asignados a `GenericScreen`:

| Botón | ID físico | Etiqueta normal | Comportamiento sensible al contexto |
|--------|-------------|-------------|-----------------------------|
| **OK** | Button 0 | Icono OK | Alterna el campo Mode o alterna la edición con el codificador en el campo Target |
| **Change / Action** | Button 1 | Icono Change | Iniciar / Reanudar / Cancelar según `current_state` |
| **Back** | Button 2 | Icono Back | Navega a la pantalla de retorno (bloqueado durante operaciones activas y la decisión de sondeo) |

### Comportamiento del botón 1 según el estado

| `current_state` | Acción del botón 1 | GCode / comando enviado |
|-----------------|-----------------|----------------------|
| `IDLE` + modo CHANGE | **Iniciar** el cambio de herramienta | `M6 T<target>` |
| `IDLE` + modo SET | **Establecer** la herramienta actual | `M61 Q<target>` |
| `WAITING_USER` | **Reanudar** (inicio de ciclo) | `GRBL_RT_CYCLE_START` (en tiempo real, prioridad alta) |
| `MOVING_TO_CHANGE` o `PROBING` | **Cancelar** | secuencia de feed-hold + reset |

---

## Flujo de datos

### Suscripciones de valores

```mermaid
graph LR
    V[ESP3DValues\nobservable] -->|parser_state| PSU[on_parser_state_update\nextrae el número de herramienta actual T]
    V -->|firmware_status| FSU[on_firmware_status_update\ncontrola las transiciones de estado + alarma/recuperación]
    V -->|position_wx/wy/wz\nposition_mx/my/mz| PU[on_positions_update\nen búfer mediante position_flush_timer]
    V -->|server_status| CSU[on_connection_status_update\nregistrado y delegado a la capa superpuesta]

    PSU --> CT[changeToolScreen\nestado interno]
    FSU --> CT
    PU --> CT
    CSU --> CT
```

### Limitación de la actualización de posición

Los valores de posición llegan a alta frecuencia desde el firmware. Un temporizador LVGL dedicado (`position_flush_timer`) agrupa las actualizaciones y escribe en la pantalla como máximo cada `POSITION_DISPLAY_MIN_INTERVAL_MS + 50 ms`. Los indicadores pendientes (`wpos_update_pending`, `mpos_update_pending`) registran el estado sucio entre ciclos.

```mermaid
sequenceDiagram
    participant FW as Firmware
    participant EV as ESP3DValues
    participant CB as on_positions_update
    participant TM as position_flush_timer
    participant UI as Visualización de posición

    FW->>EV: actualización de posición
    EV->>CB: callback
    CB->>CB: guardar valor, establecer indicador pendiente
    TM->>UI: cada interval ms - volcar si está pendiente
```

### Lógica de transición de `on_firmware_status_update`

Es el motor principal de la máquina de estados. Gestiona cuatro categorías de evento:

1. **`MOVING_TO_CHANGE` → HOLD detectado** → transición a `WAITING_USER` (el operador debe cambiar la herramienta)
2. **`WAITING_USER` → RUN detectado** → transición a `PROBING` (el firmware está sondeando)
3. **`PROBING` → IDLE detectado** → transición a `SUCCESS`; `current_tool` se establece en `target_tool`
4. **ALARM detectado (cualquier estado no editable)** → se restaura la herramienta en el firmware; transición a `FAILED`
5. **Recuperación HOLD→IDLE o error→IDLE** → transición de vuelta a `IDLE` o `FAILED` (protección de misma herramienta)

---

## Ciclo de vida de la pantalla

```mermaid
sequenceDiagram
    participant Router as createScreen()
    participant NS as changeToolScreen::create()
    participant Sub as Suscripciones a ESP3DValues
    participant GS as GenericScreen / LVGL

    Router->>NS: create()
    NS->>NS: desactivar el sonido, restablecer el estado de transición
    NS->>GS: new GenericScreen (3 botones)
    NS->>NS: createToolSelectorHeader()
    NS->>NS: createPositionDisplay()
    NS->>NS: createStatusBar()
    NS->>NS: new FirmwareStatusComponent (std::nothrow)
    NS->>NS: new ConnectionStatusComponent (std::nothrow)
    NS->>Sub: suscribirse a parser_state, firmware_status, 6x posiciones, server_status
    NS->>NS: setToolChangeState(IDLE or FAILED)
    NS->>NS: handleProbeScreenReturn()
    NS->>NS: restaurar el sonido

    Note over NS,GS: La pantalla ahora está activa en el Core 1

    GS-->>NS: onScreenDestroy (LV_EVENT_DELETE)
    NS->>NS: prepareForDestruction()
    NS->>Sub: cancelar todas las suscripciones
    NS->>NS: eliminar panel, superposiciones
    NS->>NS: ui_manager.unregisterScreen()
    NS->>NS: eliminar screen_instance
```

### Protección contra la destrucción

El módulo utiliza las macros `ESP3D_TRANSITION_*` estándar del proyecto para protegerse frente a la doble liberación y la destrucción prematura:

- `is_prepared_for_destruction` — se establece antes de que comience cualquier navegación; suprime los callbacks de suscripción.
- `cleanup_timer` + `transition_timer` — secuencia de dos fases de temporizadores LVGL: `cleanup_timer_cb` finaliza el desmontaje y, después, `transition_timer_cb` llama a `createScreen()` para la pantalla siguiente.
- La navegación hacia atrás está bloqueada mientras `current_state` es `MOVING_TO_CHANGE`, `WAITING_USER` o `PROBING`, y mientras `awaiting_probe_decision` sea true.

---

## Integración con la pantalla de sondeo

Cuando una operación `SET` (M61Q) se completa con éxito y se desea un paso opcional de sondeo, la pantalla muestra un aviso en la propia pantalla que ofrece dos opciones:

- **Probe** — navega a `grbl_module_probe` con la pantalla de cambio de herramienta establecida como destino de retorno.
- **Ignore** — descarta el aviso y permanece en el estado SUCCESS.

```mermaid
sequenceDiagram
    participant CTS as changeToolScreen
    participant MSG as Superposición de aviso de la sonda
    participant PRB as probeScreen

    CTS->>MSG: showProbePrompt(true)
    MSG-->>CTS: onIgnoreButtonClick
    CTS->>CTS: Estado SUCCESS - "herramienta actual establecida en TX"

    MSG-->>CTS: onProbeButtonClick
    CTS->>PRB: probeScreen::setReturnScreen(change_tool)
    CTS->>PRB: probeScreen::clearResult()
    CTS->>CTS: prepareForDestruction()
    CTS->>PRB: createScreen(ESP3DScreenType::probe)

    PRB-->>CTS: vuelve a la pantalla change_tool
    CTS->>CTS: handleProbeScreenReturn()
    CTS->>CTS: leer probeScreen::getResult()
```

---

## Componente Panel — Selector de herramienta

El área de la cabecera es un `PanelComponent` interactivo con dos elementos:

| Elemento del panel | ID | Contenido | Interacción con el codificador |
|-----------|-----|---------|---------------------|
| **Modo** | `ITEM_ID_MODE` | texto `CHANGE` o `SET` | No editable con el codificador; se alterna con el botón OK |
| **Destino** | `ITEM_ID_TARGET` | número de herramienta de destino `T<n>` | El codificador incrementa/decrementa el valor en modo de edición |

El codificador pasa del **modo de navegación** (el foco se mueve entre los elementos) al **modo de edición** (el codificador cambia el valor del elemento enfocado) mediante `panel_component->enableEncoderFor()`. El valor de la herramienta de destino se conserva en `saved_target_tool` a lo largo de las recreaciones de la pantalla (por ejemplo, al volver desde la pantalla de sondeo).

---

## Manejo del tiempo de espera

Se inicia un `timeout_timer` de vigilancia cuando comienza `MOVING_TO_CHANGE`. Si el firmware no alcanza `HOLD` dentro del tiempo de espera configurado:

```mermaid
sequenceDiagram
    participant TM as timeout_timer
    participant CTS as changeToolScreen
    participant GCH as GCodeHost
    participant FW as Firmware

    TM->>CTS: timeoutCallback()
    CTS->>GCH: enviar feed-hold + reset
    GCH->>FW: comando en tiempo real
    alt el firmware ya está IDLE
        CTS->>CTS: setToolChangeState(FAILED, "timeout")
    else el firmware sigue ocupado
        CTS->>CTS: pending_timeout_revert = true
        FW-->>CTS: on_firmware_status_update("IDLE")
        CTS->>CTS: setToolChangeState(FAILED, "timeout")
    end
```

El indicador `pending_timeout_revert` es un mecanismo de fallo diferido: si el firmware aún no está en IDLE cuando se produce el timeout, el estado FAILED se aplica en la siguiente transición a IDLE, evitando así una carrera entre el temporizador y el callback de estado del firmware.

---

## Estado del parser — extracción de la herramienta actual

`on_parser_state_update` analiza la cadena de estado del parser con el estilo `$G`/`$I` de grbl para extraer el número de herramienta activa (`T<n>`), manteniendo `current_tool` sincronizado con lo que informa el firmware. Las actualizaciones se aplican solo cuando `current_state` es un estado editable (IDLE, SUCCESS, FAILED, CANCELLED), para evitar sobrescribir una operación en curso.

---

## Dependencias

| Dependencia | Referencia del módulo | Se usa para |
|-----------|-----------------|----------|
| `GenericScreen` | [common_screens](common_screens.md) | Contenedor de pantalla + barra de botones virtuales de 3 botones |
| `PanelComponent` | [ui_components](ui_components.md) | Selector interactivo de modo/destino con compatibilidad con codificador |
| `FirmwareStatusComponent` | [cnc_shared](cnc_shared.md) | Superposición opcional de alarma del firmware |
| `ConnectionStatusComponent` | [grbl_module_connection_status](grbl_module_connection_status.md) | Superposición opcional del estado del transporte |
| `probeScreen` | [grbl_module_probe](grbl_module_probe.md) | Flujo de trabajo opcional de sondaje posterior a SET |
| `ESP3DValues` / `esp3dXValues` | [values](values.md) | Sistema observable para el estado del firmware, las posiciones y la conexión |
| `ESP3DGCodeHostService` | [gcode_host](gcode_host.md) | Envío de los comandos M6, M61, inicio de ciclo en tiempo real y feed-hold |
| `ESP3DTranslationService` | [translations](translations.md) | Todos los mensajes de estado visibles para el usuario |
| `UIManager` / `ui_manager` | [ui_core](ui_core.md) | Registro de pantallas, ángulo de orientación |
| `createScreen()` router | [grbl_module_screen_router](grbl_module_screen_router.md) | Transiciones de pantalla hacia/desde change_tool |

---

## Relación con las implementaciones paralelas

La pantalla de cambio de herramienta de grbl es una de las tres implementaciones paralelas que comparten el mismo diseño de UX:

```mermaid
graph TD
    CTS[patrón UX de change_tool_screen]
    CTS --> G[grbl_module_change_tool\nM6 T / M61 Q - dialecto grbl]
    CTS --> GH[versión de grblHAL\ndialecto grblHAL]
    CTS --> FN[fluidnc_module_change_tool\ndialecto FluidNC]
```

Las tres implementan máquinas de estado y flujos de UX idénticos. La variante grbl utiliza comandos GCode específicos de grbl (`M6 T<n>`, `M61 Q<n>`, `GRBL_RT_CYCLE_START`) y analiza el formato de respuesta de estado de grbl. Consulte [fluidnc_module_change_tool](fluidnc_module_change_tool.md) para ver el equivalente de FluidNC.

---

## Restricciones de LVGL

- Todas las operaciones de la interfaz (creación de objetos, callbacks de eventos, callbacks de temporizador) se ejecutan en el **Core 1** dentro del contexto de la tarea de LVGL, nunca desde tareas de comunicación o del host de GCode.
- El `position_flush_timer` agrupa las actualizaciones de posición de alta frecuencia para que la tarea de LVGL no se sobrecargue con llamadas directas a `lv_label_set_text` en cada consulta de estado del firmware.
- La destrucción de la pantalla se aplaza mediante `cleanup_timer` / `transition_timer` para evitar eliminar objetos de LVGL dentro de los callbacks de eventos.
- Todas las asignaciones en el heap de los componentes superpuestos utilizan `std::nothrow`; si la asignación falla, la superposición pasa a estar ausente en lugar de bloquear el firmware.

---

## Notas de memoria

- `screen_instance` (`GenericScreen*`), `panel_component`, `firmware_status_component` y `connection_status_component` se asignan en el heap con `new (std::nothrow)`.
- `last_firmware_state` es un `std::string` que se utiliza solo en rutas de actualización no críticas, no en rutas de ejecución intensiva.
- Las variables de estado estáticas (`current_tool`, `target_tool`, `saved_target_tool`, `returning_from_probe`, etc.) son estáticas con ámbito de módulo. Persisten entre re-creaciones de la pantalla dentro de la misma sesión de firmware, de modo que ir a la pantalla de sondeo y volver no haga perder la selección de herramienta del usuario ni el contexto de la operación.


## Cambios en a14

- **Cancelación durante el movimiento.** Cancelar durante `MOVING_TO_CHANGE` / `PROBING` envía un feed hold y `requestResetBeforeResume()`: la siguiente reanudación se convierte en un reinicio suave, por lo que la secuencia cancelada nunca puede volver a iniciarse (igual que en el STOP del sondeo).
- **Sin tiempo de espera mientras el usuario trabaja.** No se aplica ningún tiempo de espera mientras la pantalla espera a que el usuario cambie la herramienta (`WAITING_USER`); un nuevo `TOOL_CHANGE_TIMEOUT_MS` (60 s) se inicia cuando la secuencia continúa. Un tiempo de espera pendiente termina solo con IDLE: cualquier otro cambio (por ejemplo, HOLD → RUN tras un Resume tardío) no supone el final de la secuencia; un ALARM lo finaliza mediante el manejo de alarmas.
- **Visualización de errores.** Los errores muestran un icono de advertencia debajo del mensaje (en color de error); el mensaje tiene un ancho fijo y se desplaza en lugar de extenderse de borde a borde. Los valores de error se comparan sin distinguir mayúsculas de minúsculas (`ERROR:<code>` / `Error:…`).
- **Sondeo desde el cambio de herramienta.** «El usuario detuvo el sondeo» y «retrocedió sin sondear» se informan igual que «Ignore»: M61Q ya se ha completado con éxito y no se ha cancelado nada. La pantalla de sondeo que se abre desde aquí mide Z y muestra una pista en lugar de `Idle`.
- **Protección del silenciado de sonido.** `SoundMuteGuard` (RAII) restaura el estado de silenciado guardado en cada ruta de salida de `create()` (retorno normal, retorno anticipado, excepción), de modo que el zumbador nunca pueda quedar silenciado hasta el reinicio.
- Unidad pequeña `mm` / `in` después de los títulos de MPos / WPos (unidad de las posiciones informadas).

---

## Documentos de diseño (repositorio)

- [change_tool_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/change_tool_screen.md)
