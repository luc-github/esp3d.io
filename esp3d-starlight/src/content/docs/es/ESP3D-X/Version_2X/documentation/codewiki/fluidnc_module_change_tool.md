---
title: "Módulo de FluidNC — Pantalla de cambio de herramienta"
---

# Módulo de FluidNC — Pantalla de cambio de herramienta

La **pantalla de cambio de herramienta** es la interfaz específica de FluidNC para gestionar los cambios de herramienta de la CNC desde el mando CNC. Ofrece dos modos de funcionamiento: un cambio de herramienta motorizado completo mediante la macro `atc_manual` de FluidNC (`M6T`) y un registro de herramienta instantáneo en el sitio (`M61Q`), además de lecturas en vivo de la posición de la máquina y del trabajo, y un flujo opcional de sondeo tras el cambio.

---

## Tabla de contenidos

1. [Descripción general del módulo](#descripción-general-del-módulo)
2. [Posición en la arquitectura](#posición-en-la-arquitectura)
3. [Abstracciones principales](#abstracciones-principales)
   - [Máquina de estados del cambio de herramienta](#máquina-de-estados-de-cambio-de-herramienta)
   - [Modos de cambio de herramienta](#modos-de-cambio-de-herramienta)
   - [Elementos del panel](#elementos-del-panel)
4. [Arquitectura de componentes](#arquitectura-de-los-componentes)
5. [Flujo de datos y suscripciones de valores](#flujo-de-datos-y-suscripciones-de-valores)
6. [Visualización de la posición y limitador](#visualización-de-la-posición-y-limitación)
7. [Modelo de interacción con el usuario](#modelo-de-interacción-con-el-usuario)
   - [Botones virtuales](#botones-virtuales)
   - [Interacción con el codificador del panel](#interacción-del-codificador-del-panel)
   - [Flujo de la solicitud de sondeo](#flujo-de-la-solicitud-de-sondeo)
8. [Ciclo de vida de la pantalla](#ciclo-de-vida-de-la-pantalla)
9. [Seguridad de la memoria](#seguridad-de-memoria)
10. [Constantes clave y tiempos de espera](#constantes-y-tiempos-de-espera-clave)
11. [Dependencias](#dependencias)

---

## Descripción general del módulo

| Propiedad | Valor |
|---|---|
| **Archivo** | `main/display/cnc/fluidnc/screens/change_tool_screen.cpp` |
| **Espacio de nombres** | `changeToolScreen` |
| **API pública** | `changeToolScreen::create()` |
| **Pantalla de retorno** | `ESP3DScreenType::main` |
| **Firmware de destino** | Solo FluidNC |

La pantalla es una implementación **específica de FluidNC**. Las pantallas equivalentes para los firmwares grbl y grblHAL se encuentran en sus propios módulos hermanos. Los tres comparten la infraestructura común de CNC descrita en [cnc_shared.md](cnc_shared.md).

---

## Posición en la arquitectura

```
UI Framework (UIManager, GenericScreen, PanelComponent, VirtualButtonsComponent)
       |
       +--> changeToolScreen::create()          [this module]
                  |
                  +--> FirmwareStatusComponent  [cnc_shared.md]
                  +--> ConnectionStatusComponent [fluidnc_module_connection_status.md]
                  +--> probeScreen              [fluidnc_module_probe.md]
                  +--> inputScreen::create()    [common_screens.md]
                  |
                  +--> ESP3DValues (subscribe)  [Core_Platform_&_Infrastructure.md]
                  +--> esp3dGcodeHandler        [CNC_Firmware_Integration.md]
```

La pantalla se alcanza desde `main_screen.cpp` (consulte [cnc_shared.md](cnc_shared.md) — navigation_screens) mediante `createScreen(ESP3DScreenType::change_tool)`.

---

## Abstracciones principales

### Máquina de estados de cambio de herramienta

La pantalla posee una enumeración local `ToolChangeState` que controla todas las actualizaciones de la interfaz, los estados de los botones y el envío de GCode. La máquina de estados avanza exclusivamente mediante callbacks de estado del firmware y acciones del usuario, nunca por sondeo.

```
                     ┌─────────────────────────────────────────────────────┐
                     │                    create()                          │
                     ▼                                                      │
               ┌───────────┐                                               │
         ┌────▶│   IDLE    │◀── recovery (fw → IDLE after HOLD/error)     │
         │     └─────┬─────┘                                               │
         │           │ Button1 (START, CHANGE mode)                        │
         │           │ M6T<target> sent                                    │
         │           ▼                                                      │
         │  ┌──────────────────┐   Button1 (CANCEL)   ┌───────────────┐   │
         │  │ MOVING_TO_CHANGE │─────────────────────▶│   CANCELLED   │   │
         │  └────────┬─────────┘                       └───────────────┘   │
         │           │ fw → HOLD                                            │
         │           │ (atc_manual pauses)                                  │
         │           ▼                                                      │
         │  ┌──────────────────┐   Button1 (CANCEL)   ┌───────────────┐   │
         │  │  WAITING_USER    │─────────────────────▶│   CANCELLED   │   │
         │  └────────┬─────────┘                       └───────────────┘   │
         │           │ Button1 (RESUME)                                     │
         │           │ GRBL_RT_CYCLE_START sent                             │
         │           │ fw → RUN                                             │
         │           ▼                                                      │
         │  ┌──────────────────┐   Button1 (CANCEL)   ┌───────────────┐   │
         │  │    PROBING       │─────────────────────▶│   CANCELLED   │   │
         │  └────────┬─────────┘                       └───────────────┘   │
         │           │ fw → IDLE                                            │
         │           ▼                                                      │
         │     ┌──────────┐   Button1 (SET mode)   ┌───────────┐          │
         │     │ SUCCESS  │◀───────────────────────│   IDLE    │          │
         │     └──────────┘   M61Q sent            └───────────┘          │
         │                                                                  │
         │  ALARM / timeout (60s) → FAILED from any active state           │
         └──────────────────────────────────────────────────────────────────┘
```

**Ruta de recuperación**: Cuando `last_firmware_state` contenía `HOLD` o `error` y el firmware pasa a `IDLE`, cualquier estado `FAILED` o `CANCELLED` se restablece automáticamente a `IDLE` (o de nuevo a `FAILED` si el objetivo coincide con la herramienta actual en el modo CHANGE).

**Gestión del tiempo de espera**: Si se activa el tiempo de espera de 60 segundos mientras el firmware sigue ocupado, se establece `pending_timeout_revert` y el estado FAILED se aplica en el siguiente callback de estado del firmware en lugar de aplicarse de inmediato, para evitar una carrera entre el comando de reversión y cualquier cambio de estado del firmware en curso.

---

### Modos de cambio de herramienta

| Modo | GCode enviado | Comportamiento de FluidNC | Movimiento |
|---|---|---|---|
| **SET** (`M61Q`) | `M61Q<num>` | Registra el número de herramienta solo en el estado del analizador | Ninguno |
| **CHANGE** (`M6T`) | `M6T<num>` | Activa la macro `atc_manual`: se desplaza a la posición de cambio, se pausa en HOLD, reanuda tras la confirmación del usuario y sondea con ETS | Sí |

La etiqueta del botón de modo refleja el modo activo:
- **Modo SET**: la etiqueta muestra `M61Q`
- **Modo CHANGE**: la etiqueta muestra `TX >`, donde `X` es el número de herramienta actual

Al tocar el botón de modo (o pulsar el botón 0 mientras el modo tiene el foco) se alterna instantáneamente entre los dos modos. La alternancia siempre es de acción inmediata: nunca entra en el modo de edición del codificador.

---

### Elementos del panel

El panel interactivo contiene exactamente dos elementos gestionados por `PanelComponent`:

| Constante | Variable `panel_id` | Widget | Acción |
|---|---|---|---|
| `ITEM_ID_MODE = 0` | `panel_id_mode` | `mode_btn` | Alternar el modo SET / CHANGE |
| `ITEM_ID_TARGET = 1` | `panel_id_target` | `target_btn` | Seleccionar la herramienta de destino (0–255) |

Ambos elementos se desactivan siempre que el estado no sea editable (`MOVING_TO_CHANGE`, `WAITING_USER`, `PROBING`) o mientras `awaiting_probe_decision` sea true.

---

## Arquitectura de los componentes

```
GenericScreen (screen_instance)
│
├── Container (lv_obj_t)
│   │
│   ├── createToolSelectorHeader()
│   │     mode_btn  ──┐
│   │     target_btn ─┴── PanelComponent (2 items)
│   │
│   ├── createPositionDisplay()
│   │     MPos title │ WPos title
│   │     X: [mpos]  │ [wpos]
│   │     Y: [mpos]  │ [wpos]
│   │     Z: [mpos]  │ [wpos]
│   │
│   └── createStatusBar()
│         status_label
│         status_spinner (hidden unless MOVING/PROBING)
│         └── createProbePromptButtons() (hidden until M61Q succeeds)
│               probe_btn │ ignore_btn
│
├── Overlays (on container)
│   ├── FirmwareStatusComponent
│   └── ConnectionStatusComponent
│
└── Bottom button bar (GenericScreen)
      Button 0: ok_b
      Button 1: change_b / stop_b  (dynamic)
      Button 2: back_b
```

### Grupos de variables estáticas

Todo el estado de la interfaz se mantiene en variables estáticas de ámbito de archivo (pantalla de instancia única):

| Grupo | Variables clave |
|---|---|
| Instancias de pantalla/componente | `screen_instance`, `panel_component`, `firmware_status_component`, `connection_status_component` |
| Seguimiento de estado | `current_state`, `current_mode`, `current_tool`, `target_tool`, `previous_tool`, `saved_target_tool` |
| Seguimiento del firmware | `last_firmware_state`, `pending_timeout_revert` |
| Flujo de sondaje | `awaiting_probe_decision`, `returning_from_probe` |
| Limitador de posición | `last_wpos_display_update_ms`, `last_mpos_display_update_ms`, `wpos_update_pending`, `mpos_update_pending` |
| Temporizadores | `timeout_timer`, `position_flush_timer`, `transition_timer`, `cleanup_timer` |

---

## Flujo de datos y suscripciones de valores

La pantalla se suscribe a 8 índices en el almacén observable [ESP3DValues](Core_Platform_and_Infrastructure.md) durante `create()` y cancela la suscripción en `prepareForDestruction()`.

| Índice | Callback | Efecto |
|---|---|---|
| `parser_state` | `on_parser_state_update` | Extrae el valor de `T` → actualiza `current_tool` (solo en estados editables) |
| `firmware_status` | `on_firmware_status_update` | Controla toda la máquina de estados |
| `position_wx/wy/wz` | `on_positions_update` (WPos) | Actualiza las etiquetas WPos con un limitador de 250 ms |
| `position_mx/my/mz` | `on_positions_update` (MPos) | Actualiza las etiquetas MPos con un limitador de 250 ms |
| `server_status` | `on_connection_status_update` | Solo se registra (sin acción en la interfaz) |

### `on_firmware_status_update` — Lógica de transición

```
Received firmware status string
│
├── pending_timeout_revert == true?
│     YES → setToolChangeState(FAILED, timeout msg), clear flag, return
│
├── current_state == MOVING_TO_CHANGE?
│     "HOLD" in value → → WAITING_USER ("Install tool TN")
│
├── current_state == WAITING_USER?
│     "RUN" in value  → → PROBING
│
├── current_state == PROBING?
│     "IDLE" in value → → SUCCESS
│                         current_tool = target_tool
│                         auto-advance: target_tool = current_tool + 1
│
├── "ALARM" in value AND state is non-editable?
│     revertToolToFirmware(), → FAILED, cancel timeout_timer
│
└── (was HOLD/error) AND (now IDLE) AND (state is FAILED/CANCELLED)?
      → IDLE  (or FAILED if same-tool conflict in CHANGE mode)
```

### `on_parser_state_update` — Extracción de la herramienta

La función auxiliar `extract_tool_from_parser_state()` llama a `esp3dGcodeHandler.extractValue(str, 'T')` para analizar el campo `T` de la cadena de estado del analizador de GCode de FluidNC (p. ej., `"G0 G54 G17 T2 F0 S0"`). El resultado actualiza `current_tool` solo cuando la pantalla se encuentra en un estado editable.

---

## Visualización de la posición y limitación

La visualización de la posición muestra la posición de la máquina (MPos) y la posición de trabajo (WPos) de X, Y, Z de forma simultánea. Dado que el firmware emite los seis ejes en rápida sucesión dentro de un único ciclo de informe de estado, un sistema de limitación de dos niveles evita un exceso de actualizaciones de las etiquetas de LVGL.

**Nivel 1 — compuerta por callback (250 ms)**

```
on_positions_update(idx, value)
│
├── idx is wx/wy/wz?  → WPos group, check last_wpos_display_update_ms
│   └── interval < 250ms → wpos_update_pending = true, return (skip)
│   └── interval >= 250ms → read all 3 WPos from store, update labels, reset timestamp
│
└── idx is mx/my/mz?  → MPos group, check last_mpos_display_update_ms
    └── interval < 250ms → mpos_update_pending = true, return (skip)
    └── interval >= 250ms → read all 3 MPos from store, update labels, reset timestamp
```

**Nivel 2 — temporizador de vaciado (300 ms)**

```
position_flush_timer_cb()  [runs every 300ms]
│
└── wpos_update_pending OR mpos_update_pending?
      YES → clear both flags, call updatePositionDisplay() (reads all 6 values from store)
      NO  → no-op
```

**Por qué se usan marcas de tiempo y banderas separadas por grupo**: `handle()` envía todos los callbacks de posición procedentes de un mismo informe de estado en el mismo tick de LVGL. Una marca de tiempo compartida permitiría que la retransmisión de WPos restableciera la compuerta de MPos, dejando a un grupo sin actualizaciones. Un estado separado por grupo garantiza que cada uno avance de forma independiente.

**Por qué se lee del almacén en lugar del valor del callback**: cuando el primer callback de un grupo pasa la compuerta de aceleración (throttle), los dos ejes restantes de ese grupo quedarían bloqueados. Volver a leer de `esp3dXValues.get_value()` dentro del callback que pasa garantiza que las tres etiquetas se actualicen de forma atómica a partir de los últimos valores almacenados.

---

## Modelo de interacción con el usuario

### Botones virtuales

La configuración de los botones es dinámica: cambia en cada llamada a `setToolChangeState()` y `updateVirtualButtons()`:

| Estado | Botón 0 | Botón 1 | Botón 2 |
|---|---|---|---|
| IDLE / SUCCESS / FAILED / CANCELLED | `ok_b` activado | `change_b` activado (si la operación es válida) | `back_b` activado |
| MOVING\_TO\_CHANGE / PROBING | desactivado | `stop_b` activado (CANCEL) | desactivado |
| WAITING\_USER | desactivado | `change_b` activado (RESUME) | desactivado |
| A la espera de la decisión de sondeo | todos desactivados | todos desactivados | todos desactivados |

Una "operación válida" en el modo CHANGE requiere `current_tool != target_tool`. El modo SET siempre es válido.

**Botón 0 (OK)** — alterna el codificador entre `PANEL_NAVIGATION_MODE` y `PANEL_EDITING_MODE` para el elemento TARGET; cambia el modo instantáneamente cuando el elemento MODE tiene el foco.

**Botón 1** — sensible al contexto:

```
Button 1 released
│
├── awaiting_probe_decision → ignored
│
├── editable state (IDLE/SUCCESS/FAILED/CANCELLED)
│   ├── CHANGE mode
│   │   ├── current_tool == target_tool → FAILED (same tool error)
│   │   └── else → startToolChange() [M6T<target>]
│   └── SET mode → executeSetCurrentTool() [M61Q<target>]
│
├── WAITING_USER → send GRBL_RT_CYCLE_START → PROBING
│
└── MOVING_TO_CHANGE or PROBING → stopToolChange()
      revertToolToFirmware() [M61Q<previous_tool>]
      → CANCELLED
```

**Botón 2 (BACK)** — bloqueado durante `MOVING_TO_CHANGE`, `WAITING_USER`, `PROBING` y `awaiting_probe_decision`. En caso contrario, activa la secuencia de limpieza estándar `ESP3D_TRANSITION_START` para volver a `RETURN_SCREEN` (principal).

### Interacción del codificador del panel

| Evento | Elemento | Efecto |
|---|---|---|
| `ON_ACTIVE` en MODE | botón de modo | Alterna CHANGE ↔ SET al instante; permanece en el modo de navegación |
| `ON_ACTIVE` en TARGET | botón de destino | Abre `inputScreen` para la entrada numérica (0–255, máx. 3 dígitos) |
| `ON_CHANGE` (giro del codificador) en TARGET | botón de destino | Incrementa/decrementa `target_tool` (bucle 0↔255) — solo en el modo de edición |
| `ON_FOCUS` | cualquiera de los dos | Solo se registra |

### Flujo de la solicitud de sondeo

Tras un `M61Q` correcto (modo SET), la pantalla superpone dos botones y desactiva todo lo demás para ofrecer un sondeo opcional de la longitud de la herramienta:

```
executeSetCurrentTool()
│
├── M61Q<target> sent
├── current_tool = target_tool  (immediate, no wait)
└── showProbePrompt(true)
      awaiting_probe_decision = true
      Probe btn + Ignore btn shown
      status_label = "probe prompt" translation
      all panel items disabled
      all virtual buttons disabled

User taps "Probe tool"                User taps "Ignore"
│                                     │
├── showProbePrompt(false)            ├── showProbePrompt(false)
├── returning_from_probe = true       └── → SUCCESS ("Current tool set to TX")
├── prepareForDestruction()
├── navigate to probeScreen
│     probeScreen::setReturnScreen(change_tool)
│     probeScreen::clearResult()
│
└── (back in create() next cycle)
      handleProbeScreenReturn()
        getResult() == SUCCESS  → → SUCCESS ("Probe success")
        getResult() == FAILED   → → FAILED ("Probe failed")
        getResult() == CANCELLED/NONE → → SUCCESS ("Probe cancelled — tool set")
```

## Ciclo de vida de la pantalla

### Creación (`create()`)

1. `ESP3D_SAVE_SOUND_STATE_AND_DISABLE` — silencia el audio durante la construcción
2. Destruye cualquier `screen_instance` preexistente (protege contra una doble creación)
3. Restablece los indicadores de transición mediante `ESP3D_TRANSITION_RESET`
4. Lee `parser_state` del store → inicializa `current_tool`
5. Restaura `target_tool` desde `saved_target_tool` si procede (conserva la selección del usuario en ciclos FAILED/CANCELLED)
6. `new (std::nothrow) GenericScreen` con 3 configuraciones de botones virtuales
7. `createToolSelectorHeader()` → `PanelComponent` con 2 elementos
8. `createPositionDisplay()` → 6 etiquetas de posición
9. `createStatusBar()` → etiqueta de estado + spinner + botones de indicación de la sonda (ocultos)
10. `new (std::nothrow) FirmwareStatusComponent` + `ConnectionStatusComponent`
11. Inicia `position_flush_timer` (300 ms)
12. Se suscribe a 8 índices de `ESP3DValues`
13. Inicializa las etiquetas de posición desde los valores actuales del store
14. `setToolChangeState(IDLE o FAILED)` según el estado actual del firmware
15. `handleProbeScreenReturn()` — gestiona el resultado si se vuelve de la pantalla de sonda
16. `ESP3D_RESTORE_SOUND_STATE`

### Destrucción (`prepareForDestruction()` + `onScreenDestroy()`)

`prepareForDestruction()` está protegida por `cleanup_executed` e `is_prepared_for_destruction` para evitar una doble ejecución. Hace lo siguiente:

1. Guarda `target_tool` → `saved_target_tool` (para FAILED/CANCELLED; se limpia en SUCCESS)
2. Cancela la suscripción a los 8 índices de `ESP3DValues`
3. Llama a `prepareForDestruction()` en los tres componentes
4. Elimina `timeout_timer` y `position_flush_timer`
5. Elimina el callback del evento del codificador de LVGL
6. Llama a `GenericScreen::prepareForDestruction()`
7. Anula todos los punteros de elementos de la interfaz (evita referencias colgantes a objetos LVGL)

`onScreenDestroy()` (manejador de `LV_EVENT_DELETE` de LVGL) elimina después los objetos de C++ (`panel_component`, `firmware_status_component`, `connection_status_component`, `screen_instance`) y llama a `ui_manager.unregisterScreen()`.

### Persistencia de la herramienta de destino

`saved_target_tool` (estático, inicializado a `-1`) hace de puente entre llamadas consecutivas a `create()`. Tras FAILED o CANCELLED, el valor se guarda para que el usuario no tenga que volver a introducir su destino. En SUCCESS se limpia a `-1` para que la próxima apertura empiece de nuevo con `current_tool + 1`.

---

## Seguridad de memoria

Este módulo sigue las reglas de seguridad de memoria embebida del proyecto (consulte `docs/guides/esp32_memory_constraints.md`):

| Patrón | Dónde se aplica |
|---|---|
| `new (std::nothrow)` | Los cuatro objetos asignados en el montículo (`GenericScreen`, `PanelComponent`, `FirmwareStatusComponent`, `ConnectionStatusComponent`) |
| Comprobación de nulidad y validez tras cada asignación | Guarda `if (!ptr \|\| !ptr->isValid())`, registra el error, elimina, asigna nullptr, devuelve o degrada |
| `lv_obj_is_valid()` antes de cada acceso a LVGL | Todas las desreferencias de punteros de elementos de la interfaz |
| Búferes `snprintf` de tamaño fijo | Todo el formateo de cadenas — sin `std::string` en rutas críticas |
| Sin excepciones no capturadas en el contexto de LVGL | Patrón de superposición degradada: la superposición que falla se omite en silencio en lugar de lanzar una excepción |
| Guarda contra doble liberación | El indicador `cleanup_executed` evita que `prepareForDestruction()` se ejecute dos veces |
| Limpieza del callback del codificador | `lv_obj_remove_event_cb()` se llama en `prepareForDestruction()` antes de que se elimine el objeto de LVGL |

---

## Constantes y tiempos de espera clave

| Constante | Valor | Propósito |
|---|---|---|
| `TOOL_CHANGE_TIMEOUT_MS` | 60 000 ms | Autocancela la operación M6T y revierte la herramienta si el firmware no la completa |
| `POSITION_DISPLAY_MIN_INTERVAL_MS` | 250 ms | Intervalo mínimo entre actualizaciones de etiquetas por grupo de ejes (WPos y MPos se rastrean por separado) |
| Periodo del temporizador de vaciado | 300 ms | Periodo de `position_flush_timer` (intervalo de limitación + 50 ms de margen) |
| `RETURN_SCREEN` | `ESP3DScreenType::main` | Destino de navegación del botón 2 (BACK) |
| Rango de número de herramienta | 0 – 255 | Rango válido para `current_tool` y `target_tool` (`uint8_t`); se reinicia al girar el codificador |
| Longitud máxima del editor de entrada | 3 dígitos | Impuesta por `inputScreen` para la entrada numérica de herramienta |

---

## Dependencias

| Módulo | Rol |
|---|---|
| [fluidnc_module_connection_status.md](fluidnc_module_connection_status.md) | `ConnectionStatusComponent` y `ConnectionStatusConfig` — superposición que muestra el estado del enlace de transporte / servidor |
| [cnc_shared.md](cnc_shared.md) — `firmware_status` | `FirmwareStatusComponent` y `FirmwareStatusConfig` — superposición que muestra la cadena de estado en vivo de FluidNC |
| [fluidnc_module_probe.md](fluidnc_module_probe.md) | Sonda opcional de longitud de herramienta tras el cambio; el resultado se consume mediante `probeScreen::getResult()` y `probeScreen::clearResult()` |
| [common_screens.md](common_screens.md) — diálogos modales | `inputScreen::create()` para la entrada del número de herramienta (0–255, máx. 3 dígitos) |
| [ui_components.md](ui_components.md) | `GenericScreen`, `PanelComponent`, `VirtualButtonsComponent`, `RotaryBaseComponent` |
| [Core_Platform_&_Infrastructure.md](Core_Platform_and_Infrastructure.md) — valores | Store observable `ESP3DValues` — `subscribe`, `unsubscribe`, `get_value` |
| [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md) — cnc\_fluidnc | `esp3dGcodeHandler.sendGcode()` envía `M6T`, `M61Q`, `GRBL_RT_CYCLE_START`; `extractValue()` analiza el estado del parser |
| [Core_Platform_&_Infrastructure.md](Core_Platform_and_Infrastructure.md) — traducciones | `esp3dTranslationService.translate()` para todas las cadenas de etiquetas de la interfaz |
| [ui_core.md](ui_core.md) | `UIManager` (`ui_manager`) — registro de pantallas, utilidades de estilo, ángulo de orientación |


## Cambios de a14

- **Detección del cambiador de herramientas (`$CD`).** La pantalla llama a `esp3dGcodeHandler.requestToolChangerScan()` una vez por sesión del controlador (al crearse, o cuando el controlador se conecta después de que la pantalla se haya abierto). Mientras la respuesta está pendiente (`fw_tool_changer` = `s`), Start permanece deshabilitado en el modo M6T con una explicación; con `0` (sin `atc:` / `m6_macro:`) M6T no puede iniciarse y el mensaje de sin ATC indica el motivo (se borra al volver a M61Q); `?` (desconocido) mantiene M6T permitido. Consulte [cnc_fluidnc.md](cnc_fluidnc.md#tool-changer-scan--cd-a14).
- **M6T sin cambiador de herramientas.** FluidNC entonces solo actualiza el número de herramienta: sin movimiento, sin HOLD, permanece en Idle y envía `[GC:…T<n>]`. "Parser T == target while Idle" se considera completado en cuanto la máquina permanece en Idle durante `TOOL_CHANGE_NO_ATC_SETTLE_MS` (1 s, unas 5 informaciones automáticas cada 200 ms); cualquier otro estado intermedio (un ATC que empieza a moverse o a retener) cancela esa decisión. No se revierte nada y la siguiente herramienta se sugiere automáticamente, como en un cambio completado.
- **Cancelación durante el movimiento.** Cancelar durante `MOVING_TO_CHANGE` / `PROBING` envía una retención de avance y `requestResetBeforeResume()`: la siguiente reanudación se convierte en un reinicio suave, por lo que la secuencia cancelada no puede volver a iniciarse (igual que en el STOP de la sonda).
- **Sin tiempo de espera mientras el usuario trabaja.** No se ejecuta ningún tiempo de espera mientras la pantalla espera a que el usuario cambie la herramienta (`WAITING_USER`); un nuevo `TOOL_CHANGE_TIMEOUT_MS` (60 s) comienza cuando la secuencia continúa. Un tiempo de espera pendiente termina solo en IDLE: cualquier otro cambio (por ejemplo HOLD → RUN tras un Resume tardío) no es el final de la secuencia; un ALARM lo termina mediante el manejo de alarmas.
- **Visualización de errores.** Los errores muestran un icono de advertencia debajo del mensaje (color de error, naranja en caso de advertencia); el mensaje tiene un ancho fijo y se desplaza en lugar de ir de borde a borde. Los valores de error se comparan sin distinguir mayúsculas y minúsculas (`ERROR:<code>` / `Error:…`).
- **Sonda desde el cambio de herramienta.** "El usuario detuvo la sonda" y "se retiró sin sondear" se informan igual que "Ignore": M61Q ya se completó con éxito y no se canceló nada. La pantalla de sonda abierta desde aquí mide Z y muestra una pista en lugar de `Idle`.
- **Protección del silenciado de sonido.** `SoundMuteGuard` (RAII) restaura el estado de silenciado guardado en cada ruta de salida de `create()` (retorno normal, retorno anticipado, excepción), por lo que el zumbador nunca puede quedar silenciado hasta el reinicio.
- Pequeña unidad `mm` / `in` tras los títulos de MPos / WPos (unidad de las posiciones informadas).

Flujo de UX: [change_tool_screen.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/change_tool_screen.md).

---

## Documentos de diseño (repositorio)

- [change_tool_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/change_tool_screen.md)
