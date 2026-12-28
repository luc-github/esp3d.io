---
title: "grblhal_module_probe"
---

# grblhal_module_probe

## Introducción

El módulo `grblhal_module_probe` implementa la **pantalla de sondeo de longitud de herramienta / pieza de trabajo** para el destino de firmware **grblHAL**. Ofrece una interfaz controlada por pantalla táctil/codificador que guía al operador a través de un ciclo de sondeo en dos pasadas (búsqueda rápida → retracción → avance lento y preciso → aplicar la compensación), supervisa el estado de la máquina mediante los informes de estado en tiempo real de grblHAL y comunica el resultado del sondeo a la pantalla que lo ha invocado.

El módulo se encuentra en:
```
main/display/cnc/grblhal/screens/probe_screen.cpp
namespace probeScreen
```

Es una de las tres implementaciones paralelas de pantallas de sondeo: las otras dos están dirigidas a [grbl_module_probe](grbl_module_probe.md) y [fluidnc_module_probe](fluidnc_module_probe.md), cada una adaptada al protocolo de informes de estado de su firmware, aunque comparten la misma estructura visual.

---

## Descripción general de la arquitectura

```mermaid
graph TD
    subgraph grblhal_module["grblhal_module"]
        ROUTER["Router de pantallas<br/>(esp3d_screen_type.cpp)"]
        CONN["ConnectionStatusComponent<br/>(variante grblhal)"]
        FW["FirmwareStatusComponent<br/>(CNC compartido)"]
        PROBE["espacio de nombres probeScreen<br/>(probe_screen.cpp)"]
        CHANGE["Pantalla changeTool"]
        FILES["Pantalla files"]
    end

    subgraph ui_framework["Framework de interfaz de usuario"]
        GENERIC["GenericScreen"]
        PANEL["PanelComponent<br/>(4 parámetros de sonda)"]
        VBTN["VirtualButtonsComponent<br/>(OK · Iniciar/Detener · Atrás)"]
        INPUT_SCR["inputScreen (numérico)"]
    end

    subgraph core_platform["Plataforma principal"]
        VALUES["ESP3DValues<br/>(almacén observable)"]
        GCODE_HANDLER["esp3dGcodeHandler<br/>(grblHAL)"]
        UIMGR["UIManager"]
        TRANS["TranslationService"]
    end

    ROUTER -->|"createScreen(probe)"| PROBE
    PROBE --> GENERIC
    PROBE --> PANEL
    PROBE --> CONN
    PROBE --> FW
    GENERIC --> VBTN
    PROBE -->|"editar parámetro"| INPUT_SCR
    PROBE -->|"suscribirse/obtener"| VALUES
    PROBE -->|"sendGcode"| GCODE_HANDLER
    PROBE -->|"estado de bloqueo"| UIMGR
    PROBE -->|"traducir etiquetas"| TRANS
```

Consulte [grblhal_module](grblhal_module.md) para ver el conjunto de pantallas más amplio.  
Consulte [cnc_grblhal](cnc_grblhal.md) para ver el gestor de GCode que despacha los comandos.  
Consulte [gcode_host](gcode_host.md) para conocer la mecánica de streaming y de control de flujo.

---

## Inventario de componentes

### Estructuras de datos

#### `ProbeAxisValues`
Conjunto de parámetros de sonda por eje. Se mantiene una instancia por índice de eje en un `std::map<uint32_t, ProbeAxisValues>` que **persiste entre cambios de eje**: las ediciones del usuario en un eje no se pierden cuando el operador selecciona otro eje.

| Campo | Tipo | Predeterminado (Z) | Descripción |
|---|---|---|---|
| `offset` | `float` | `10.0` mm | Desplazamiento de coordenadas de trabajo aplicado tras el contacto mediante `G10 L20` |
| `max_travel` | `float` | `−50.0` mm | Recorrido máximo de la sonda; negativo = hacia abajo (Z), positivo = hacia arriba |
| `retract` | `float` | `3.0` mm | Distancia de retractación entre la pasada de búsqueda y la de avance (siempre positiva) |
| `feed_rate` | `float` | `200.0` mm/min | Velocidad de avance de búsqueda rápida; la pasada de avance se ejecuta a `feed_rate / 2` |

Valores predeterminados por familia de ejes:

| Eje | offset | max_travel | retract | feed_rate |
|---|---|---|---|---|
| X, Y | 0 mm | +30 mm | 5 mm | 300 mm/min |
| Z | 10 mm | −50 mm | 3 mm | 200 mm/min |
| A, B, C | 0 mm | +360 mm | 10 mm | 100 mm/min |

#### `ProbeInputContext`
Contexto transitorio que se pasa a [inputScreen](common_screens.md) cuando el operador abre un editor numérico para uno de los cuatro parámetros de la sonda.

#### `ProbeResult` (enum de la API pública)
Resultado final que se devuelve al llamante después de que la pantalla sale:
- `NONE` — todavía no se ha ejecutado ninguna sonda
- `SUCCESS` — contacto detectado y desplazamiento aplicado
- `FAILED` — la sonda no se activó o se produjo un error de grblHAL
- `CANCELLED` — el operador pulsó Stop

#### `ProbeState` (enum de la máquina de estados interna)
Consulte [Máquina de estados de la sonda](#máquina-de-estados-de-la-sonda) más abajo.

---

### Componentes de la interfaz de usuario

```mermaid
graph TD
    SCR["GenericScreen (ESP3DScreenType::probe)"]
    SCR --> AXE["Chip de eje (btnAxe)<br/>toque para alternar el eje"]
    SCR --> POS["Área de posición<br/>WPos (grande) / MPos (pequeño)"]
    SCR --> PARAMS["4 botones de parámetro (cuadrícula 2x2)<br/>O: Offset · T: MaxTravel<br/>R: Retract · F: FeedRate"]
    SCR --> STATBAR["Barra de estado de la sonda<br/>etiqueta de texto · spinner · icono ok/cerrar"]
    SCR --> PINS_LIN["Indicadores de pin lineales (XYZ)"]
    SCR --> PINS_ROT["Indicadores de pin rotatorios (ABC · P · O)"]
    SCR --> VBTN["VirtualButtons<br/>btn0: OK/EncoderMode<br/>btn1: Play-Stop<br/>btn2: Back"]
    SCR --> FW_COMP["FirmwareStatusComponent<br/>(diferido, arriba a la izquierda)"]
    SCR --> CONN_COMP["ConnectionStatusComponent<br/>(diferido, arriba a la derecha)"]
    PARAMS -->|"navegación con codificador + activar"| PANEL["PanelComponent<br/>(4 elementos, anillo de foco del codificador)"]
    PARAMS -->|"editar valor"| INPUT["inputScreen (numérico)"]
```

#### Botones de parámetros de la sonda (cuadrícula de 2 × 2)

| ID | Etiqueta corta | Etiqueta completa | Unidad | Restricciones |
|---|---|---|---|---|
| 0 | `O:` | Desplazamiento | mm / in | `-9999.9 … +9999.9`, 3 decimales |
| 1 | `T:` | Recorrido máx. | mm / in | `-9999.9 … +9999.9`, 3 decimales |
| 2 | `R:` | Distancia de retracción | mm / in | `0 … +9999.9` (solo valores positivos), 3 decimales |
| 3 | `F:` | Velocidad de avance | mm/min | `1 … +9999`, 0 decimales (entero) |

El elemento enfocado se resalta con un borde más grueso del color de `border_focus`; todos los demás muestran `ESP3D_MENU_BORDER_COLOR` con el ancho estándar. [PanelComponent](ui_components.md) controla la navegación basada en el codificador entre estos cuatro elementos.

#### Botones virtuales

| Índice | Icono en reposo | Icono activo (sondando) | Función |
|---|---|---|---|
| 0 | `ok_b` | `ok_b` | Alternar el modo del codificador (navegación frente a edición) |
| 1 | `play_b` | `stop_b` | Iniciar la sonda / detener la sonda. Deshabilitado mientras la sonda esté desconectada (`Pn:O`). |
| 2 | `back_b` | `back_b` | Volver atrás (con limpieza de la transición) |

#### Indicadores de pines
Se mantienen ocho etiquetas indicadoras cuadradas, una por carácter de pin de la máquina:

| Índice | Carácter del pin | Contenedor | Se muestra cuando |
|---|---|---|---|
| 0–2 | X, Y, Z | `pins_container_linear` | `axis_count` lo incluye Y el pin está activo |
| 3–5 | A / U, B / V, C / W | `pins_container_rotary` | `axis_count` lo incluye Y el pin está activo |
| 6 | P | `pins_container_rotary` | Contacto de la sonda activado (`Pn:P`) |
| 7 | O | `pins_container_rotary` | Sonda **desconectada** (`Pn:O`) |

`P` y `O` son mutuamente excluyentes en los informes de grblHAL y comparten el mismo hueco flex, por lo que no se consume espacio horizontal adicional.

---

## Gestión de ejes

### Modos de número de ejes

La pantalla se adapta al número de ejes configurado en grblHAL (recibido mediante `ESP3DValuesIndex::axis_count`):

```mermaid
graph LR
    subgraph three["3 ejes o menos"]
        A0["switch pos 0-2 - X / Y / Z"]
        A3["switch pos 3 - BLOQUEO"]
    end
    subgraph four["4 ejes"]
        B0["switch pos 0-3 - X / Y / Z / A"]
    end
    subgraph five["5 o más ejes"]
        C0["switch pos 0-2 - X / Y / Z"]
        C3["switch pos 3 - ranura extendida<br/>(toque el chip del eje para alternar A-B-C)"]
    end
```

La posición de bloqueo (ranura 3 del interruptor en máquinas con 3 ejes o menos) establece `UIManager::userSetLockState(true)`, atenuando todos los elementos interactivos y deshabilitando el botón Play.

### Renombrado de UVW (grblHAL `$376`)
`getAxisLetter(uint32_t axis_index)` lee el observable `axis_names` (`ESP3DValuesIndex::axis_names`). Cuando grblHAL informa de `"XYZUVW"`, los ejes 3/4/5 se llaman U/V/W en lugar de A/B/C. Todos los comandos GCode (`G38.2`, `G1`, `G10 L20`) y las etiquetas de los indicadores de pines respetan automáticamente esta denominación.

---

## Máquina de estados de la sonda

```mermaid
stateDiagram-v2
    [*] --> IDLE

    IDLE --> PRE_CHECK : Play pulsado (sonda conectada)
    IDLE --> FAILED : Play pulsado (sonda desconectada Pn:O)

    PRE_CHECK --> SEEK : firmware_status IDLE - máquina lista
    PRE_CHECK --> FAILED : firmware_status ALARM o ERROR

    SEEK --> RETRACT : PRB contacto 1 - contacto detectado
    SEEK --> FAILED : PRB contacto 0 - sin contacto o ALARM/ERROR

    RETRACT --> FEED : firmware_status IDLE - retracción completada
    RETRACT --> FAILED : firmware_status ALARM o ERROR

    FEED --> APPLY_OFFSET : PRB contacto 1 - contacto detectado
    FEED --> FAILED : PRB contacto 0 - sin contacto o ALARM/ERROR

    APPLY_OFFSET --> SUCCESS : firmware_status IDLE - G10 completado
    APPLY_OFFSET --> FAILED : firmware_status ALARM o ERROR

    SEEK --> CANCELLED : Stop pulsado
    RETRACT --> CANCELLED : Stop pulsado
    FEED --> CANCELLED : Stop pulsado
    APPLY_OFFSET --> CANCELLED : Stop pulsado

    PRE_CHECK --> FAILED : tiempo de espera agotado
    SEEK --> FAILED : tiempo de espera agotado
    RETRACT --> FAILED : tiempo de espera agotado
    FEED --> FAILED : tiempo de espera agotado
    APPLY_OFFSET --> FAILED : tiempo de espera agotado

    SUCCESS --> IDLE : Play pulsado de nuevo
    FAILED --> IDLE : Play pulsado de nuevo
    CANCELLED --> IDLE : Play pulsado de nuevo

    SUCCESS --> [*] : Se pulsó Atrás
    FAILED --> [*] : Se pulsó Atrás
    CANCELLED --> [*] : Se pulsó Atrás
    IDLE --> [*] : Se pulsó Atrás
```

Cada estado terminal (`SUCCESS`, `FAILED`, `CANCELLED`) establece `ProbeResult` para la comunicación entre pantallas y actualiza el icono de la barra de estado (`ok_b` verde / `close_b` rojo).

---

## Secuencia de GCode de la sonda

```mermaid
sequenceDiagram
    participant UI as probeScreen
    participant GH as esp3dGcodeHandler
    participant FW as grblHAL Firmware
    participant VAL as ESP3DValues

    Note over UI: Play pulsado - startProbeSequence()
    UI->>GH: "?" estado en tiempo real, prioridad alta
    FW-->>VAL: firmware_status = IDLE
    VAL-->>UI: on_firmware_status_update - de PRE_CHECK a SEEK
    UI->>GH: "G91 G38.2 Z-50.0 F200" - paso rápido de SEEK

    FW-->>VAL: firmware_status = RUN
    FW-->>VAL: PRB 0.000,0.000,-12.345:1
    VAL-->>UI: on_probe_status_update - contacto verdadero - de SEEK a RETRACT
    UI->>GH: "G91 G1 Z3 F200" - RETRACT (F = velocidad de avance del usuario)

    FW-->>VAL: firmware_status = IDLE
    VAL-->>UI: on_firmware_status_update - RETRACT a FEED
    UI->>GH: "G91 G38.2 Z-50.0 F100" - velocidad de avance dividida por 2

    FW-->>VAL: PRB 0.000,0.000,-12.347:1
    VAL-->>UI: on_probe_status_update - contacto verdadero - FEED a APPLY_OFFSET
    UI->>GH: "G10 L20 P0 Z10.0" - APPLY_OFFSET

    FW-->>VAL: firmware_status = IDLE
    VAL-->>UI: on_firmware_status_update - SUCCESS
    Note over UI: se muestra el icono ok_b, se guarda ProbeResult SUCCESS
```

### Comandos GCode por paso

| Paso | Plantilla GCode | Notas |
|---|---|---|
| PRE_CHECK | `?` (realtime) | Se envía con alta prioridad; verifica que la máquina esté en Idle antes de sondear |
| SEEK | `G91 G38.2 {axis}{max_travel} F{feed_rate}` | Pasada rápida de sondeo; modo incremental |
| RETRACT | `G91 G1 {axis}{±retract} F{feed_rate}` | La dirección es opuesta al signo de `max_travel`; velocidad de avance del usuario desde a14 (antes era un `F200` fijo) |
| FEED | `G91 G38.2 {axis}{max_travel} F{feed_rate/2}` | Pasada lenta y precisa a la mitad de la velocidad de SEEK |
| APPLY_OFFSET | `G10 L20 P0 {axis}{offset}` | Establece el desplazamiento de coordenadas de trabajo en el punto de contacto de la sonda |
| STOP | `!` (feed hold, realtime) | Alta prioridad; se envía al cancelar el usuario, al cambiar de eje o por tiempo de espera |

---

## Seguridad y tiempo de espera

```mermaid
graph LR
    START["startProbeSequence()"]
    CALC["Calculate timeout:\n(seek + retract + feed times) x 60 x 1.5 + 5 s\nclamped to 10 s min, 300 s max"]
    TIMER["One-shot lv_timer\n- probeTimeoutCallback()"]
    TIMEOUT["Send Feed Hold (!)\nsetProbeUIState(FAILED, timeout)"]
    CANCEL["stopProbeSequence()\nTimer deleted"]

    START --> CALC --> TIMER
    TIMER -->|"se dispara"| TIMEOUT
    CANCEL -->|"parada del usuario / cambio de eje / destrucción de la pantalla"| TIMER
```

Además, la pantalla **se niega a iniciar** una secuencia de sondeo cuando `probe_disconnected_` es `true` (establecido por `Pn:O` en la cadena de estados de pines). El botón Play también se deshabilita de forma proactiva en este estado.

---

## Flujo de datos y suscripciones

```mermaid
graph TD
    subgraph Store["ESP3DValues Observable Store"]
        FS["firmware_status"]
        PS["probe_status"]
        ES["last_error_status"]
        AC["axis_count"]
        PI["pin_states"]
        SS["server_status"]
        POS_W["position_w x y z a b c"]
        POS_M["position_m x y z a b c"]
        AN["axis_names"]
    end

    subgraph Subscriptions["suscripciones de probeScreen"]
        FSU["on_firmware_status_update\n- transiciones de la máquina de estados"]
        PSU["on_probe_status_update\n- detección de contacto a partir del mensaje PRB"]
        ESU["on_error_status_update\n- forzar FAILED ante un error de firmware"]
        ACU["on_axis_count_update\n- reinicializar parámetros, redibujar"]
        PIU["on_pins_state_update\n- indicadores de pines y bandera probe_disconnected"]
        CSU["on_connection_status_update\n- alternar bloqueo del sistema"]
        POSU["on_positions_update\n- visualización de WPos y MPos con frecuencia limitada"]
    end

    FS --> FSU
    PS --> PSU
    ES --> ESU
    AC --> ACU
    PI --> PIU
    SS --> CSU
    POS_W --> POSU
    POS_M --> POSU
    AN -->|"leer directamente"| GAL["getAxisLetter()"]
```

### Limitación de la visualización de la posición

Las actualizaciones de posición llegan a 10 Hz (sondeo de estado de grblHAL). La pantalla aplica un **intervalo mínimo de 250 ms** por grupo (WPos y MPos de forma independiente), con un temporizador de vaciado que se activa 300 ms después para aplicar cualquier actualización pendiente que se haya limitado. WPos y MPos llevan cada uno su propia marca de tiempo `last_*_display_update_ms` para que un grupo que pasa el filtro no pueda bloquear al otro — ambos grupos se envían desde un único informe de estado de grblHAL en el mismo tick de LVGL.

### Detección de cambios de estado de los pines

`on_pins_state_update` compara la cadena entrante con el último valor conocido mediante `strcmp`. Si son idénticas, se omiten todas las operaciones de ocultar/mostrar de LVGL. Esto evita más de 8 actualizaciones de objetos por segundo cuando la máquina está inactiva.

---

## Ciclo de vida de la pantalla

```mermaid
sequenceDiagram
    participant ROUTER as Router de pantallas
    participant NS as probeScreen::create()
    participant LVGL as Núcleo de LVGL
    participant TIMER as Temporizadores de LVGL

    ROUTER->>NS: create()
    NS->>NS: Restablecer el estado de transición
    NS->>NS: Suscribirse a ESP3DValues (firmware, sonda, error, eje, pines, posiciones, servidor)
    NS->>LVGL: new GenericScreen(ESP3DScreenType::probe)
    NS->>LVGL: new PanelComponent (4 elementos de parámetros de sonda)
    NS->>LVGL: Crear el chip de eje, las etiquetas de posición y los botones de parámetros en una cuadrícula 2x2
    NS->>LVGL: Crear la barra de estado de la sonda (etiqueta + indicador de carga + icono)
    NS->>LVGL: Crear los contenedores de indicadores de pines (XYZ lineal + ABC P O rotatorio)
    NS->>LVGL: Registrar los callbacks de eventos de codificador, interruptor y destrucción
    NS->>TIMER: Temporizador diferido - nuevo FirmwareStatusComponent
    NS->>TIMER: Temporizador diferido - nuevo ConnectionStatusComponent
    NS->>TIMER: position_flush_timer (300 ms repetitivo)
    NS->>NS: updateAxisDisplay() - estado inicial

    Note over NS,TIMER: La pantalla está activa

    ROUTER->>NS: Botón de volver o transición
    NS->>NS: prepareForDestruction()
    NS->>NS: Cancelar todas las suscripciones a ESP3DValues
    NS->>NS: stopProbeSequence() si la sonda está activa
    NS->>TIMER: Eliminar probe_timeout_timer
    NS->>TIMER: Eliminar position_flush_timer
    NS->>LVGL: prepareForDestruction() en todos los componentes
    NS->>LVGL: Eliminar los callbacks de eventos del codificador y del interruptor
    LVGL->>NS: Se produce LV_EVENT_DELETE - onScreenDestroy()
    NS->>NS: eliminar componentes, desregistrar la pantalla, eliminar GenericScreen
```

Toda la limpieza sigue el patrón **preparar y después destruir** que se utiliza en toda la [interfaz de usuario](ui_core.md): `prepareForDestruction()` cancela primero la suscripción y desvincula los controladores de eventos; a continuación, el callback `LV_EVENT_DELETE` de LVGL libera la memoria. Esto evita que los callbacks colgados se ejecuten después de la eliminación del objeto.

---

## Comunicación entre pantallas (API pública)

```cpp
namespace probeScreen {
    // Called before navigating to the probe screen to configure its return target
    void setReturnScreen(ESP3DScreenType screen);

    // Entry point — called by the screen router
    void create();

    // Called after returning from the probe screen to read the outcome
    ProbeResult getResult();

    // Reset result to NONE (call before launching a new probe sequence)
    void clearResult();
}
```

Patrón típico del llamador (por ejemplo, desde la [pantalla changeTool](grblhal_module_change_tool.md)):
```cpp
probeScreen::clearResult();
probeScreen::setReturnScreen(ESP3DScreenType::change_tool);
// transition to probe screen via UIManager ...

// ... after returning:
if (probeScreen::getResult() == ProbeResult::SUCCESS) {
    // offset has been applied; resume tool change workflow
}
```

---

## Comportamiento de bloqueo y desactivación

| Condición | Efecto |
|---|---|
| `server_status != "C"` (sin conexión) | `systemSetLockState(true)` — todos los elementos en gris, Play desactivado |
| Interruptor en la posición 3 en una máquina con 3 ejes o menos | `userSetLockState(true)` — mismo bloqueo visual |
| `probe_disconnected_` (se recibe `Pn:O`) | El botón Play se desactiva de forma preventiva; el inicio de la sonda se bloquea con una indicación de error |
| Se elimina cualquiera de las condiciones anteriores | Los elementos se vuelven a activar y se llama a `panel_component->updateFocusVisuals()` |

Cuando está bloqueado, los cuatro botones de parámetros de la sonda reciben `LV_STATE_DISABLED` y la opacidad de sus etiquetas baja al 30 %. Las etiquetas de posición se atenúan de forma similar. El botón Back (`isLockable = false`) siempre permanece activo.

---

## Diagrama de interacción de los componentes

```mermaid
graph LR
    subgraph State["estado estático de probeScreen"]
        PM["probe_axis_values_map\nstd::map per axis index"]
        ST["current_probe_state\nProbeState enum"]
        AX["axis_index\nextended_axis_index"]
        PD["probe_disconnected_\nbool - Pn:O gate"]
    end

    subgraph LVGLObj["Objetos de LVGL"]
        BTN_AXE["btnAxe - chip de eje"]
        POS_BIG["position_big_label - WPos"]
        POS_SM["position_small_label - MPos"]
        PARAM_BTN["probe_param_btns de 0 a 3"]
        STAT_LABEL["probe_status_label"]
        SPINNER["processing_spinner"]
        ICON["probe_status_icon"]
        PIN_L["pins_labels 0 a 7"]
    end

    subgraph ChildComp["Componentes secundarios"]
        PANEL_C["PanelComponent\nenfoque del codificador, 4 elementos"]
        VBTN_C["VirtualButtonsComponent\n3 botones"]
        FW_C["FirmwareStatusComponent"]
        CONN_C["ConnectionStatusComponent"]
    end

    PM -->|"getCurrentProbeValues()"| PARAM_BTN
    ST -->|"setProbeUIState()"| SPINNER
    ST -->|"setProbeUIState()"| STAT_LABEL
    ST -->|"setProbeUIState()"| ICON
    ST -->|"update_button(1, play_b o stop_b)"| VBTN_C
    PD -->|"update_button(1, enabled?)"| VBTN_C
    AX -->|"getAxisName()"| BTN_AXE
    AX -->|"updatePositionDisplay()"| POS_BIG
    AX -->|"updatePositionDisplay()"| POS_SM
    PANEL_C -->|"ON_FOCUS - resaltado del borde"| PARAM_BTN
    PANEL_C -->|"ON_ACTIVE - abrir inputScreen"| PARAM_BTN
```

---

## Decisiones de diseño clave

1. **Mapa de parámetros persistente por eje** — `probe_axis_values_map` nunca se borra al cambiar de eje. Los valores predeterminados solo se insertan en las entradas nuevas (protegido por `map::find`), lo que conserva cualquier modificación del usuario entre cambios de eje dentro de una misma sesión de pantalla.

2. **Sondeo en dos pasadas (búsqueda y avance)** — La búsqueda rápida a la velocidad de avance completa encuentra pronto el contacto aproximado; la pasada lenta de avance a `feed_rate / 2` desde la posición retraída logra una repetibilidad precisa. Esta es la práctica estándar de sondeo para los controladores grblHAL / Grbl.

3. **Compuerta de seguridad `Pn:O` específica de grblHAL** — El carácter de pin `O` indica que la entrada de sondeo está abierta (desconectada). La pantalla lo detecta en `on_pins_state_update` y desactiva el botón Play y rechaza `startProbeSequence()`, evitando así una condición de falso contacto o de carrera descontrolada propia del informe de pines ampliado de grblHAL.

4. **Sin asignación dinámica de memoria durante el sondeo** — Las cadenas de comandos GCode se construyen en búferes `char cmd[128]` asignados en la pila. `probe_axis_values_map` es la única asignación en el montículo y se rellena en el momento de la creación, no durante la secuencia de sondeo.

5. **Creación diferida del componente superpuesto** — `FirmwareStatusComponent` y `ConnectionStatusComponent` se crean mediante un único temporizador de LVGL (`ESP3D_DEFERED_SCREEN_CREATION_DELAY_MS`) una vez que el diseño de la pantalla principal está completo, lo que evita la sobrecarga de la tarea de LVGL durante el renderizado inicial.

6. **Marcas de tiempo de limitación de posición por grupo** — WPos y MPos tienen cada uno marcas de tiempo independientes `last_*_display_update_ms`. Una marca de tiempo compartida impediría que el otro grupo pasara por la compuerta, ya que ambos grupos se procesan a partir de un único informe de estado de grblHAL en el mismo tick de LVGL.

7. **El cambio de eje aborta el sondeo activo** — Si el interruptor de hardware o el selector táctil de eje cambia mientras se está ejecutando una secuencia de sondeo, se llama inmediatamente a `stopProbeSequence()` (Feed Hold `!`) y el estado pasa a `FAILED` con un mensaje de "eje cambiado". Esto evita sondear en el eje equivocado.

---

## Cambios de a14 (los mismos que en la pantalla de sondeo de FluidNC)

Consulte [fluidnc_module_probe.md](fluidnc_module_probe.md) para conocer los detalles; resumen:

- **Parámetros almacenados en NVS** (`esp3d_<axis>_probe_params`, `"offset;max_travel;retract;feed_rate"`, editables solo desde esta pantalla). Los ejes lineales guardan una sección por unidad de trabajo (`mm;…;in;…`); los ejes rotatorios, una lista simple. `probe_axis_values_map` es ahora una caché de los valores de la unidad para la que se cargaron, y se vuelve a cargar cuando cambia la unidad de sondeo; las ediciones se escriben en la sección de la unidad activa. Valores predeterminados: X/Y `mm;0;30;5;300;in;0;1.2;0.2;12`, Z `mm;10;-50;3;200;in;0.4;-2;0.12;8`, A/B/C `0;360;10;100`.
- **Unidad de sondeo:** G20/G21, o la unidad de informe (`$13`) cuando `esp3d_jog_position_unit` está activado; los ejes rotatorios nunca en pulgadas. Cada línea es G91 con una palabra de unidad cuando la unidad de sondeo no es la unidad de trabajo; tras un sondeo correcto se restauran la unidad de trabajo y el modo de distancia leídos de `[GC:]`. Los valores tienen hasta 4 decimales; la velocidad de avance tiene 1 decimal en in/min.
- **Retracción a la velocidad de avance del usuario** (`F[feed_rate]`) en lugar de un `F200` fijo, que significaba 200 in/min en G20.
- **El tiempo de espera cubre toda la secuencia** (búsqueda + retracción + avance a media velocidad), × 1.5 + 5 s, limitado a 10–300 s (antes 120 s).
- **Inicio rechazado** cuando la máquina se encuentra en un estado estable que nunca pasa a Idle por sí solo (Hold tras un STOP, Alarm, Door, grblHAL Tool, error); una máquina que ya está en Idle se inicia de inmediato (el valor se lee directamente; ESP3DValues solo notifica cuando cambia).
- **STOP** envía una pausa de avance y `requestResetBeforeResume()`: el siguiente `~` se convierte en una purga del host + un reinicio suave, de modo que el movimiento cancelado nunca se reanuda ([cnc_grbl.md](cnc_grbl.md), [cnc_fluidnc.md](cnc_fluidnc.md#reset-before-resume-a14)).
- Insignias de los botones de posición: unidad de las posiciones informadas y WCS activo (se actualizan con `$G` en cada apertura, ya que grbl / grblHAL solo informan del estado del intérprete al conectarse).

---

## Documentación relacionada

| Documento | Relación |
|---|---|
| [grblhal_module](grblhal_module.md) | Módulo principal — conjunto de pantallas, enrutador de pantallas |
| [grblhal_module_change_tool](grblhal_module_change_tool.md) | Llamador principal de la pantalla de sondeo para el flujo de cambio de herramienta |
| [grblhal_module_files](grblhal_module_files.md) | Pantalla hermana en el conjunto de pantallas de grblHAL |
| [grblhal_module_connection_status](grblhal_module_connection_status.md) | `ConnectionStatusComponent` utilizada como superposición |
| [grbl_module_probe](grbl_module_probe.md) | Pantalla de sondeo equivalente para el firmware grbl |
| [fluidnc_module_probe](fluidnc_module_probe.md) | Pantalla de sondeo equivalente para el firmware FluidNC |
| [cnc_shared](cnc_shared.md) | `FirmwareStatusComponent` compartida, pantalla de jog, pantalla de estado |
| [cnc_grblhal](cnc_grblhal.md) | `esp3dGcodeHandler` — procesa todos los comandos GCode de sondeo |
| [gcode_host](gcode_host.md) | Streaming, control de flujo, niveles de prioridad de `ESP3DCommandType` |
| [ui_components](ui_components.md) | `PanelComponent`, `VirtualButtonsComponent` |
| [common_screens](common_screens.md) | `inputScreen` utilizada para la edición numérica de los parámetros de sondeo |
| [ui_core](ui_core.md) | `GenericScreen`, `UIManager`, `ThemeStyles` |
| [values](values.md) | Almacén observable `ESP3DValues` — todos los índices suscritos |


## Documentos de diseño (repositorio)

- [probe_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/probe_screen.md)
