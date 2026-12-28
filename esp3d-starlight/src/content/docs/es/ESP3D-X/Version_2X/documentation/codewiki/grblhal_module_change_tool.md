---
title: "Módulo grblHAL — Pantalla de cambio de herramienta"
---

# Módulo grblHAL — Pantalla de cambio de herramienta

## Introducción

El módulo `grblhal_module_change_tool` implementa la **pantalla de cambio de herramienta** para el destino de firmware grblHAL. Proporciona una interfaz de usuario completa para dos operaciones distintas de gestión de herramientas:

- **modo CHANGE** (`T<n> M6`): controla todo el protocolo manual de cambio de herramienta de grblHAL: lee el modo de cambio de herramienta (`$341`), envía el comando de movimiento, espera el estado de pausa "TOOL" del firmware (confirmado automáticamente por el handler de grblHAL), opcionalmente sondea la longitud de la nueva herramienta con el tocaherramientas (`$TPW`, modos 1-2 de `$341`) y después reanuda el mecanizado con el inicio de ciclo (`~`).
- **modo SET** (`M61Q<n>`): actualiza al instante el registro de herramienta actual del firmware sin ningún movimiento y, opcionalmente, pide al usuario que sondee la nueva herramienta en la pantalla de sondeo.

La pantalla está integrada como hijo de [`grblhal_module`](grblhal_module.md) y se puede alcanzar desde la pantalla principal mediante el enrutador de pantallas estándar ([`grblhal_module_screen_router`](grblhal_module_screen_router.md)).

---

## Descripción general de la arquitectura

```mermaid
graph TD
    subgraph grblhal_module_change_tool
        CT_SCREEN[change_tool_screen.cpp]
        CT_SM[Máquina de estados ToolChangeState]
        CT_MODE[ToolChangeMode - CHANGE / SET]
        CT_PANEL[PanelComponent\nConmutación de modo + Herramienta de destino]
        CT_POS[Visualización de posición\nMPos / WPos X·Y·Z]
        CT_STATUS[Barra de estado + Spinner]
        CT_PROBE_PROMPT[Botones de aviso de sondeo]
    end

    subgraph UI_Framework
        GENERIC[GenericScreen]
        VBUTTONS[VirtualButtonsComponent]
        PANEL_COMP[PanelComponent]
        INPUT_SCR[inputScreen - editor numérico]
    end

    subgraph grblhal_shared_components
        FW_STATUS[FirmwareStatusComponent]
        CONN_STATUS[ConnectionStatusComponent]
        PROBE_SCR[probeScreen]
    end

    subgraph Core_Platform
        VALUES[ESP3DValues - Observable Store]
        GCODE[esp3dGcodeHandler]
        TRANS[ESP3DTranslationService]
    end

    CT_SCREEN --> GENERIC
    CT_SCREEN --> CT_SM
    CT_SCREEN --> CT_PANEL
    CT_SCREEN --> CT_POS
    CT_SCREEN --> CT_STATUS
    CT_SCREEN --> CT_PROBE_PROMPT
    GENERIC --> VBUTTONS
    CT_PANEL --> PANEL_COMP
    CT_SCREEN --> FW_STATUS
    CT_SCREEN --> CONN_STATUS
    CT_SCREEN --> INPUT_SCR
    CT_SCREEN --> PROBE_SCR
    CT_SM --> GCODE
    CT_SCREEN --> VALUES
    CT_SCREEN --> TRANS
```

---

## Protocolo manual de cambio de herramienta de grblHAL

La implementación del modo CHANGE sigue fielmente el [protocolo manual de cambio de herramienta de grblHAL](https://github.com/grblHAL/core/wiki/Manual-tool-change-protocol):

```
$341 (single-setting query: tool change mode)
  │
  └─► T<n> M6   (refused if $341 = 4: M6 ignored)
        │
        └─► grblHAL enters "TOOL" paused state
                 │
                 └─► grblHAL handler sends 0xA3 realtime ack (automatic)
                          │
                          └─► User physically installs tool
                                   │
                                   ├─► (Optional, $341 = 1/2) Pendant sends $TPW
                                   │        └─► Tool-setter probe cycles
                                   │
                                   └─► Pendant sends ~ (cycle start)
                                            │
                                            └─► grblHAL returns to IDLE
```

El flujo es compartido con la WebUI (un único flujo idéntico en ambos lados): [`tool_change_webui_pendant_consensus.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/tool_change_webui_pendant_consensus.md).

### Ack automático (handler de grblHAL)

El ack es infraestructura, no una acción de pantalla. `ESP3DGCodeHandlerService::processStatus()` envía `0xA3` en cada entrada en el estado Tool observado en un informe de estado, sea quien haya enviado el M6 (esta pantalla, la consola, una macro, un trabajo, la WebUI), incluso cuando la pantalla de cambio de herramienta no está abierta. Un ack por cada permanencia en Tool (`_tool_ack_sent`, que se borra con cualquier otro estado y en la reconexión). Solo se envía cuando el mando puede enviar (`canSendNormalCommand()`: MPG ACTIVE, o MPG desactivado); un mando PASSIVE no envía nada. No hay propiedad: abrir la pantalla mientras la máquina está en Tool reanuda el flujo en `WAITING_USER`, sea quien haya iniciado el cambio.

### Modo de cambio de herramienta (`$341`)

| `$341` | Comportamiento de grblHAL | Pantalla |
|---|---|---|
| 0 | Cambio manual normal, sin touch off | Sin botón `$TPW` |
| 1 | `$TPW` sondea en la posición actual | Botón `$TPW`, indicación *hacer jog por encima del localizador de herramienta* |
| 2 | `$TPW` se mueve a G59.3 por sí solo | Botón `$TPW` |
| 3 | Touch off automático en G59.3 al iniciar el ciclo | Sin botón `$TPW`, sondeo del firmware durante `COMPLETING` |
| 4 | M6 ignorado | CHANGE rechazado (*utilice M61Q*) |
| desconocido | Sin respuesta en 3 s, o un error | Igual que 2 |

`ESP3DGCodeHandlerService::requestToolChangeModeRead()` establece `fw_tool_change_mode` en `"s"` y envía `$341`; la respuesta `$341=<n>` establece `"0"`..`"4"`, y un `error:` mientras está pendiente establece `"?"`.

> **Importante**: grblHAL utiliza la sintaxis estándar `T<n> M6`. La forma `M6T<n>` exclusiva de FluidNC **no** se utiliza aquí. Consulte [`fluidnc_module_change_tool`](fluidnc_module_change_tool.md) para ver la contraparte de FluidNC.

---

## Modos de cambio de herramienta

```mermaid
graph LR
    subgraph "Elemento del panel 0 - Alternar modo"
        SET["M61Q (modo SET)\nM61Q&lt;n&gt; - sin movimiento\nActualiza únicamente el registro de herramienta del firmware"]
        CHANGE["T&lt;n&gt; &gt; (modo CHANGE)\nT&lt;n&gt; M6 - protocolo completo\nSe requiere un cambio físico de herramienta"]
    end
    SET <-->|"Pulsación del codificador o botón OK"| CHANGE
```

| Modo | GCode enviado | Movimiento | Pasos del protocolo | Opción de sonda |
|---|---|---|---|---|
| **SET** (`M61Q`) | `M61Q<n>` | Ninguno | Actualización instantánea del registro | Sí — navega a [`probeScreen`](grblhal_module_probe.md) mediante la solicitud de sonda |
| **CHANGE** (`T<n> M6`) | `$341`, después `T<n> M6` | Sí | Protocolo completo, acuse automático | `$TPW` integrado durante el estado WAITING_USER (`$341` 1/2) |

---

## Máquina de estados

La pantalla tiene una máquina de estados de un solo hilo (`ToolChangeState`) controlada exclusivamente por los callbacks de estado del firmware que se ejecutan en el hilo de LVGL (núcleo 1).

```mermaid
stateDiagram-v2
    [*] --> IDLE : create()

    IDLE --> CHECKING_MODE : Botón1 (modo CHANGE)\nrequestModeThenStart() - $341 enviado
    IDLE --> SUCCESS : Botón1 (modo SET)\nexecuteSetCurrentTool() - M61Q enviado

    CHECKING_MODE --> MOVING_TO_CHANGE : $341 = 0-3 / desconocido / 3 s\nstartToolChange() - T&lt;n&gt; M6 enviado
    CHECKING_MODE --> FAILED : $341 = 4 (M6 ignorado)
    CHECKING_MODE --> CANCELLED : Botón1 Cancelar (no se envía nada)

    MOVING_TO_CHANGE --> WAITING_USER : El estado del firmware contiene "TOOL"\n(el controlador confirma 0xA3) se cancela el tiempo de espera
    MOVING_TO_CHANGE --> CANCELLED : Botón1 Cancelar\nabortToolChange() - reinicio suave

    WAITING_USER --> PROBING : Botón0 Sondeo ($341 1/2)\nsendToolProbe() - $TPW enviado
    WAITING_USER --> COMPLETING : Botón1 Finalizar\ncycle start ~ enviado

    PROBING --> WAITING_USER : El firmware vuelve a "TOOL"\ndespués de que se observó movimiento
    PROBING --> CANCELLED : Botón1 Cancelar

    COMPLETING --> SUCCESS : El estado del firmware contiene "IDLE"\ncurrent_tool actualizado

    SUCCESS --> IDLE : Botón1 INICIO de nuevo
    FAILED --> IDLE : Botón1 INICIO de nuevo
    CANCELLED --> IDLE : Botón1 INICIO de nuevo

    MOVING_TO_CHANGE --> FAILED : ALARMA o tiempo de espera de 60 s
    WAITING_USER --> FAILED : ALARMA
    PROBING --> FAILED : ALARMA o tiempo de espera de 60 s
    COMPLETING --> FAILED : ALARMA o tiempo de espera de 60 s
```

### Descripción de los estados

| Estado | Descripción |
|---|---|
| `IDLE` | Listo. El panel y el selector de herramienta de destino son editables. Ambos modos disponibles. |
| `CHECKING_MODE` | `$341` enviado. Espera la respuesta (3 s) antes de `T<n> M6`. Cancelación disponible (todavía no se ha enviado nada a la máquina). |
| `MOVING_TO_CHANGE` | `T<n> M6` enviado. Espera a que el firmware alcance el estado de pausa "TOOL". Tiempo de espera de 60 s activo. Cancelación disponible. |
| `WAITING_USER` | Firmware en el estado "TOOL", con acuse del controlador. El usuario debe instalar físicamente la nueva herramienta. Disponibles `$TPW` (sonda, `$341` 1/2 o desconocido) y `~` (finalizar). Texto de guía según `$341`. Sin tiempo de espera: lo controla el usuario. |
| `PROBING` | `$TPW` enviado. Espera a que se complete el ciclo de sonda de ajuste de herramienta. Se detecta cuando el firmware vuelve al estado "TOOL" tras haberlo abandonado. Tiempo de espera de 60 s activo. |
| `COMPLETING` | Enviado el inicio de ciclo `~`. Espera a que el firmware vuelva a "IDLE". |
| `SUCCESS` | Operación completada. `current_tool` actualizado a `target_tool`. Panel reactivado. |
| `FAILED` | Operación fallida (alarma, tiempo de espera o error de misma herramienta). Panel reactivado para reintentar. |
| `CANCELLED` | El usuario ha cancelado. Se envía un reinicio suave y después la recuperación (ver *Alarma y recuperación de errores*): `M61Q<previous_tool>` solo una vez en Idle y solo si el número de herramienta ha cambiado. |

---

## Composición de los componentes

```mermaid
graph TD
    subgraph "GenericScreen - ESP3DScreenType::change_tool"
        SCREEN_OBJ[Raíz de lv_screen]
        CONTAINER[Contenedor rotatorio]
        VBTN["VirtualButtonsComponent\n3 hardware-mapped buttons"]
    end

    subgraph Elementos secundarios del contenedor
        HEADER["Tool Selector Header\nmode_btn + target_btn\nmanaged by PanelComponent"]
        POS["Position Display\nMPos X/Y/Z  ·  WPos X/Y/Z\n6 live labels"]
        STATUS_BAR["Status Bar\nstatus_label + spinner\nprobe_prompt_container"]
        FW_OVL["FirmwareStatusComponent\n(overlay)"]
        CONN_OVL["ConnectionStatusComponent\n(overlay)"]
    end

    CONTAINER --> HEADER
    CONTAINER --> POS
    CONTAINER --> STATUS_BAR
    CONTAINER --> FW_OVL
    CONTAINER --> CONN_OVL
    SCREEN_OBJ --> VBTN
```

### Elementos del panel

El `PanelComponent` gestiona dos elementos interactivos dentro de la cabecera del selector de herramienta:

| Constante | Función en el panel | Etiqueta predeterminada | Interacción |
|---|---|---|---|
| `ITEM_ID_MODE` (`panel_id_mode`) | Botón de alternancia de modo | `M61Q` o `T<n> >` | Pulsación del codificador → alterna CHANGE ↔ SET al instante |
| `ITEM_ID_TARGET` (`panel_id_target`) | Botón de herramienta de destino | `T<n>` | Desplazamiento del codificador → incrementa/decrementa · pulsación → abre la pantalla numérica [`inputScreen`](common_screens.md) (rango 0–255) |

La navegación con el codificador alterna el foco entre estos dos elementos. En el modo SET la etiqueta del botón de modo muestra `M61Q`; en el modo CHANGE muestra `T<n> >`, donde `<n>` es `current_tool`.

---

## Suscripciones de valores

La pantalla se suscribe a los observables [`ESP3DValues`](values.md) siguientes en su creación y cancela la suscripción en `prepareForDestruction()`:

| Índice de valor | Callback | Propósito |
|---|---|---|
| `parser_state` | `on_parser_state_update` | Lee el campo `T` para seguir el número de `current_tool` |
| `firmware_status` | `on_firmware_status_update` | Controlador principal de la máquina de estados (transiciones TOOL / IDLE / ALARM / HOLD) |
| `position_wx` `position_wy` `position_wz` | `on_positions_update` | Actualiza la visualización de WPos (limitada por grupo) |
| `position_mx` `position_my` `position_mz` | `on_positions_update` | Actualiza la visualización de MPos (limitada por grupo) |
| `server_status` | `on_connection_status_update` | Supervisión de la conexión (registrada; las superposiciones las gestiona `ConnectionStatusComponent`) |
| `fw_tool_change_mode` | `on_tool_change_mode_update` | Respuesta a `$341` en `CHECKING_MODE` (`"s"` pendiente, `"0"`..`"4"`, `"?"`) |

---

## Limitación de la actualización de la posición

Las actualizaciones de posición llegan a alta frecuencia desde la consulta del estado del firmware. Un limitador de dos niveles evita redibujados excesivos de LVGL al tiempo que garantiza la consistencia final.

```mermaid
flowchart TD
    CB["on_positions_update callback\n(one of 6 axis indices)"] --> WHICH{"WPos or MPos\ngroup?"}
    WHICH -->|WPos| WT{"now − last_wpos_ms\n< 250 ms?"}
    WHICH -->|MPos| MT{"now − last_mpos_ms\n< 250 ms?"}

    WT -->|Sí| WP["wpos_update_pending = true\nreturn early"]
    WT -->|No| WU["Update all 3 WPos labels\nfrom values store\nlast_wpos_ms = now"]

    MT -->|Sí| MP["mpos_update_pending = true\nreturn early"]
    MT -->|No| MU["Update all 3 MPos labels\nfrom values store\nlast_mpos_ms = now"]

    subgraph "Temporizador de vaciado - periodo de 300 ms"
        FT["position_flush_timer_cb"] --> CHECK{"wpos_pending or\nmpos_pending?"}
        CHECK -->|Sí| SYNC["updatePositionDisplay\nall 6 labels from store"]
        CHECK -->|No| NOOP["no-op"]
    end
```

**Justificación del diseño**: WPos y MPos mantienen marcas de tiempo e indicadores de pendiente separados porque los seis callbacks de posición se activan en el mismo tick de LVGL (a partir de un único informe de estado del firmware). Una marca de tiempo compartida dejaría sin atender al grupo que se activa en segundo lugar; un indicador compartido se borraría cuando un grupo pase la puerta de control mientras el otro sigue pendiente.

---

## Mapeo de botones virtuales

Las etiquetas de los botones y los estados de habilitación cambian dinámicamente en función de `current_state` y del estado del firmware. Todas las actualizaciones pasan por `updateVirtualButtons()`.

| Estado | Botón 0 (izquierda) | Botón 1 (centro) | Botón 2 (derecha) |
|---|---|---|---|
| `IDLE` / `SUCCESS` / `FAILED` / `CANCELLED` | `ok_b` ✓ | `change_b` (habilitado solo si fw=IDLE y hay una operación válida) | `back_b` ✓ |
| `CHECKING_MODE` / `MOVING_TO_CHANGE` / `PROBING` / `COMPLETING` | — | `stop_b` Cancelar | — |
| `WAITING_USER` | `zero_b` sonda $TPW (`$341` 1/2 o desconocido únicamente) | `play_b` Finalizar (~) | — |
| *A la espera de la decisión de la sonda* | deshabilitado | deshabilitado | deshabilitado |

El botón central se deshabilita además en el modo CHANGE cuando `current_tool == target_tool` (sería un cambio sin efecto), y mientras haya una cancelación / recuperación de un fallo pendiente.

---

## Comandos GCode emitidos

Todos los comandos se enrutan a través de `esp3dGcodeHandler` (consulte [`cnc_grblhal`](cnc_grblhal.md)):

| Operación | Comando | `ESP3DCommandType` | Prioridad |
|---|---|---|---|
| Leer el modo de cambio de herramienta | `$341` (`requestToolChangeModeRead()`) | `normal` | predeterminado |
| Iniciar el cambio de herramienta | `T<n> M6` | `normal` | predeterminado |
| Confirmar la pausa (handler de grblHAL, automático) | `0xA3` (`GRBLHAL_RT_TOOL_ACK`) | `realtime` | alta |
| Sonda de ajuste de herramienta | `$TPW` | `normal` | predeterminado |
| Reanudar el mecanizado | `~` (`GRBL_RT_CYCLE_START`) | `realtime` | alta |
| Abortar / cancelar | `0x18` (`GRBL_RT_SOFT_RESET`) | `realtime` | alta |
| Establecer el registro de herramienta | `M61Q<n>` | `normal` | predeterminado |
| Recuperación: volver a leer la herramienta una vez en Idle | `$G` | `normal` | predeterminado |
| Revertir tras cancelación/temporizador/alarma (solo si la herramienta ha cambiado) | `M61Q<previous_tool>` | `normal` | predeterminado |

---

## Navegación entre subpantallas

```mermaid
sequenceDiagram
    participant User
    participant CT as change_tool_screen
    participant IN as inputScreen
    participant PR as probeScreen

    User->>CT: Pulse target_btn
    CT->>IN: inputScreen::create(numeric, 0-255)
    IN-->>CT: inputEditorCallback(value)
    CT->>CT: target_tool actualizado

    User->>CT: Modo SET → Button1 START
    CT->>CT: executeSetCurrentTool() - M61Q enviado
    CT->>CT: showProbePrompt(true)

    User->>CT: Botón "Probe Tool" en el aviso
    CT->>PR: setReturnScreen(change_tool)\nclearResult()\ncreate()
    PR-->>CT: handleProbeScreenReturn()
    CT->>CT: getResult() mapped to\nSUCCESS / FAILED / SUCCESS(cancelled)
```

Cuando el usuario toca "Ignore" en la solicitud de sondeo, la operación permanece en `SUCCESS` (M61Q ya se ha completado correctamente) sin salir de la pantalla.

---

## Manejo del tiempo de espera

Se crea un temporizador LVGL de 60 segundos (`TOOL_CHANGE_TIMEOUT_MS = 60 000 ms`) cuando:
- se envía `T<n> M6` (estado `MOVING_TO_CHANGE`)
- se envía `$TPW` (estado `PROBING`)
- se envía el inicio de ciclo `~` (estado `COMPLETING`)

En `WAITING_USER` no se ejecuta ningún tiempo de espera. Un temporizador independiente de 3 s (`TOOL_CHANGE_MODE_READ_TIMEOUT_MS`) limita `CHECKING_MODE`: al expirar, el modo es desconocido y el cambio continúa.

Al expirar el temporizador de 60 s: `abortToolChange(FAILED, "Timeout", reset)` — reinicio suave `0x18`, se muestra `FAILED` de inmediato y después la recuperación indicada más abajo.

El temporizador de tiempo de espera se cancela cuando:
- el firmware alcanza el estado "TOOL" (`MOVING_TO_CHANGE` → `WAITING_USER`; a partir de aquí lo controla el usuario).
- el firmware vuelve a `IDLE` (`COMPLETING` → `SUCCESS`).
- el sondeo `$TPW` se completa (`PROBING` → `WAITING_USER`).
- el usuario cancela, o llega una ALARMA (`abortToolChange()`).

---

## Recuperación ante alarmas y errores

La cancelación, el tiempo de espera y la alarma comparten una misma regla de recuperación (consenso §2): `abortToolChange()` envía el reinicio suave (no tras una alarma: la máquina ya está detenida) y establece `recovery_pending`. Mientras la máquina está en ALARM, la pantalla muestra *Alarm: unlock required ($X)* y no envía **ningún** `M61Q` (G-code bloqueado → error 9). Cuando pasa a Idle, `startRecoveryRead()` envía `$G` y `recovery_timer_cb` lee el estado del analizador 1 s después (`TOOL_CHANGE_RECOVERY_READ_MS`; los valores se notifican solo cuando cambian): `M61Q<previous_tool>` se envía únicamente si el número de herramienta del firmware es distinto. Un cambio que no se inició en esta pantalla (`previous_tool_valid` false: reanudado desde el estado Tool) no se revierte. Una recuperación interrumpida al salir de la pantalla se reanuda cuando se vuelve a abrir con la máquina en Idle.

```mermaid
flowchart TD
    ALARM["El estado del firmware contiene 'ALARM'"] --> ACTIVE{"Current state is\nan active operation?"}
    ACTIVE -->|Sí| ABORT["abortToolChange(FAILED, no reset)\nrecovery_pending = true"]
    ABORT --> UNLOCK["'Alarm: unlock required ($X)'\nno M61Q while in Alarm"]
    ACTIVE -->|No - ya editable| IGNORE["Sin cambio de estado"]
    UNLOCK --> IDLE_R["El firmware vuelve a IDLE ($X)"]
    IDLE_R --> GQ["$G enviado, estado del analizador leído 1 s después"]
    GQ --> CHG{"Tool number !=\nprevious_tool?"}
    CHG -->|Sí| M61["M61Q&lt;previous_tool&gt;"]
    CHG -->|No| NOP["Sin comando"]

    HOLD_TO_IDLE["Estado anterior: HOLD / TOOL / error\nNuevo estado: IDLE"] --> CANCELLED_FAILED{"¿El estado es CANCELLED\no FAILED?"}
    CANCELLED_FAILED -->|Sí| SAME{"¿Modo CHANGE y\nactual == objetivo?"}
    SAME -->|Sí| FAIL2["FAILED - error de la misma herramienta"]
    SAME -->|No| IDLE_STATE["IDLE - Listo"]
    CANCELLED_FAILED -->|No| IDLE_STATE
```

---

## Ciclo de vida de la pantalla

```mermaid
flowchart TD
    A["createScreen(ESP3DScreenType::change_tool)"] --> B["changeToolScreen::create()"]
    B --> C["Limpiar la instancia existente si está presente"]
    C --> D["Restablecer la transición + limpiar los indicadores de estado"]
    D --> E["Leer current_tool desde parser_state"]
    E --> F["Restaurar saved_target_tool si se vuelve a entrar"]
    F --> G["Construcción de GenericScreen\n3 configuraciones de botones virtuales"]
    G --> H["createToolSelectorHeader()\nPanelComponent + 2 elementos"]
    H --> I["createPositionDisplay()\n6 etiquetas de ejes"]
    I --> J["createStatusBar()\nstatus_label + spinner\nprobe_prompt_container"]
    J --> K["FirmwareStatusComponent (std::nothrow)"]
    K --> L["ConnectionStatusComponent (std::nothrow)"]
    L --> M["Iniciar position_flush_timer"]
    M --> N["Suscribirse a 9 índices de valores"]
    N --> O["Inicializar la visualización de la posición desde el almacén de valores"]
    O --> P["setToolChangeState() - determinar el estado inicial"]
    P --> Q["handleProbeScreenReturn() si se regresa"]
    Q --> R["Pantalla activa - bucle de eventos"]

    R --> S{"Evento del usuario o del firmware"}
    S --> R

    R --> T["Atrás o transición activados"]
    T --> U["prepareForDestruction()\ndesuscribirse a todo · eliminar temporizadores · restablecer punteros"]
    U --> V["cleanup_timer_cb → transition_timer_cb"]
    V --> W["createScreen(next_screen_target)"]
    W --> X["onScreenDestroy()\neliminar componentes · eliminar screen_instance"]
```

### Determinación del estado inicial

En `create()`, el `ToolChangeState` inicial se determina del siguiente modo:

| Estado del firmware | Condición | Estado inicial | Mensaje |
|---|---|---|---|
| Contiene `"TOOL"` | Cualquiera | `WAITING_USER` | Cambio de herramienta de grblHAL pendiente (ya confirmado por el handler), se reanuda sea quien lo haya iniciado; `$341` = último valor leído |
| No `"IDLE"` o no disponible | Cualquiera | `FAILED` | Firmware ocupado o desconectado |
| `"IDLE"` | Modo CHANGE y `current_tool == target_tool` | `FAILED` | Error de misma herramienta |
| `"IDLE"` | En caso contrario | `IDLE` | Listo |

### Guardas del ciclo de vida

| Guarda | Propósito |
|---|---|
| `is_prepared_for_destruction` | Evita llamadas dobles a `prepareForDestruction()` |
| `cleanup_executed` | Evita la ejecución doble del temporizador de limpieza |
| Macro `ESP3D_PREPARE_DESTRUCTION_GUARD` | Establece ambas banderas de forma atómica al entrar en la función |
| `std::nothrow` en todos los `new` | Un fallo de asignación se degrada con elegancia — sin excepciones no capturadas en el contexto de LVGL |
| Comprobaciones de nulidad y `lv_obj_is_valid()` | Seguro tras una construcción parcial o tras `prepareForDestruction()` |

---

## Persistencia del estado al reentrar

La pantalla utiliza variables estáticas locales para preservar el contexto al navegar a una subpantalla (editor de entrada o pantalla de sondeo) y volver:

| Variable | Se conserva | Se borra cuando |
|---|---|---|
| `saved_target_tool` | Sí — se establece en `prepareForDestruction()` | Finalización correcta, o restauración normal a IDLE |
| `current_tool` | Sí — estático | Actualizado en vivo por `on_parser_state_update` |
| `previous_tool` | Sí — estático | Sobrescrito en cada llamada a `startToolChange()` (`previous_tool_valid` = true hasta el éxito / el final de la recuperación) |
| `recovery_pending` | Sí — estático | Establecido por `abortToolChange()`, consumido al llegar a Idle (`startRecoveryRead()`) |
| `returning_from_probe` | Sí — estático | Se borra en `handleProbeScreenReturn()` |
| `current_mode` | Sí — estático | Nunca se borra; persiste entre sesiones |
| `last_firmware_state` | Sí — estático | Actualizado en cada llamada a `on_firmware_status_update` |
| `first_init` (estático local) | Solo una vez | Nunca — controla el valor predeterminado del objetivo la primera vez |

---

## Resumen de dependencias

| Módulo / Componente | Rol | Referencia |
|---|---|---|
| `GenericScreen` | Pantalla base, contenedor, infraestructura de botones virtuales | [ui_core](ui_core.md) |
| `PanelComponent` | Selector de modo y selector de herramienta de destino con navegación por codificador | [ui_components](ui_components.md) |
| `FirmwareStatusComponent` | Superposición del estado del firmware en la parte superior del contenedor | [firmware_status](cnc_shared.md) |
| `ConnectionStatusComponent` | Superposición del estado de conexión | [grblhal_module_connection_status](grblhal_module_connection_status.md) |
| `probeScreen` | Sondeo opcional de la longitud de herramienta tras el modo SET | [grblhal_module_probe](grblhal_module_probe.md) |
| `inputScreen` | Editor numérico para el número de herramienta de destino (0–255) | [common_screens](common_screens.md) |
| `ESP3DValues` | Almacén observable: `firmware_status`, `parser_state`, posiciones | [values](values.md) |
| `esp3dGcodeHandler` | Envía todos los comandos GCode y en tiempo real al firmware | [cnc_grblhal](cnc_grblhal.md) |
| `ESP3DTranslationService` | Todas las cadenas visibles para el usuario | [translations](translations.md) |
| `esp3d_screen_type.cpp` | Enrutador `createScreen()` que instancia esta pantalla | [grblhal_module_screen_router](grblhal_module_screen_router.md) |

---

## Referencia de archivos

| Archivo | Descripción |
|---|---|
| `main/display/cnc/grblhal/screens/change_tool_screen.cpp` | Implementación completa — espacio de nombres `changeToolScreen` |
| `main/display/cnc/grblhal/screens/change_tool_screen.h` | API pública: `changeToolScreen::create()` |
| `main/display/cnc/grblhal/screens/esp3d_screen_type.cpp` | Enrutador de pantallas: mapea `ESP3DScreenType::change_tool` → `changeToolScreen::create()` |

---

## Implementaciones paralelas

La pantalla de cambio de herramienta existe en los tres destinos de firmware CNC. La variante de grblHAL se diferencia por el comando de acuse de recibo en tiempo real `0xA3` específico de grblHAL (enviado por el handler), la lectura del modo `$341` y la integración con el sondeo del ajustador de herramientas `$TPW`:

| Destino | Módulo | Diferenciador clave |
|---|---|---|
| **grblHAL** | `grblhal_module_change_tool` *(este documento)* | `$341` + `T<n> M6` + acuse 0xA3 automático + `$TPW` opcional + reanudación con `~` |
| **grbl** | [`grbl_module_change_tool`](grbl_module_change_tool.md) | Misma estructura; constantes en tiempo real diferentes |
| **FluidNC** | [`fluidnc_module_change_tool`](fluidnc_module_change_tool.md) | Sintaxis `M6T<n>`; lógica de detección de estado diferente |


## Cambios en a14

- **Flujo alineado con la WebUI (2026-11-14, corrección).** Acuse `0xA3` automático en el handler de grblHAL (se eliminaron el paso manual de Ack y `WAITING_ACK`), lectura de `$341` en cada Start (`CHECKING_MODE`: modo 4 rechazado, `$TPW` oculto en los modos 0/3, indicaciones por modo), cancelación / timeout / recuperación de alarma (soft reset, Alarm reportado, `$G` vuelto a leer, `M61Q` condicional), sin propiedad (un cambio en Tool se reanuda sea quien lo haya iniciado). Sin probar en hardware: `tests/grblhal_test_plan.md` §4.
- **Sin timeout mientras el usuario trabaja.** No se ejecuta ningún timeout mientras la pantalla espera a que el usuario cambie la herramienta (`WAITING_USER`); un nuevo `TOOL_CHANGE_TIMEOUT_MS` (60 s) se inicia cuando la secuencia continúa.
- **Visualización de errores.** Los errores muestran un icono de advertencia bajo el mensaje (color de error); el mensaje tiene un ancho fijo y se desplaza en lugar de ocupar el ancho completo. Los valores de error se comparan sin distinguir mayúsculas y minúsculas (`ERROR:<code>` / `Error:…`).
- **Sondeo desde el cambio de herramienta.** "User stopped the probe" y "backed out without probing" se reportan igual que "Ignore": M61Q ya se ha completado con éxito, no se ha cancelado nada. La pantalla de sondeo abierta desde aquí mide Z y muestra una pista en lugar de `Idle`.
- **Guarda del silencio de sonido.** `SoundMuteGuard` (RAII) restaura el estado de silencio guardado en cada vía de salida de `create()` (retorno normal, retorno anticipado, excepción), de modo que el zumbador nunca pueda quedar en silencio hasta el reinicio.
- Unidad pequeña `mm` / `in` tras los títulos de MPos / WPos (unidad de las posiciones reportadas).

Flujo de UX: [change_tool_screen.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/change_tool_screen.md).

---

## Documentos de diseño (repositorio)

- [change_tool_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/change_tool_screen.md)
