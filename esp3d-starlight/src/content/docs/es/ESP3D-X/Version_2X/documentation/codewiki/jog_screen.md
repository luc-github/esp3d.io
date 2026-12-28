---
title: "Pantalla de jog"
---

# Pantalla de jog

## Introducción

La pantalla de jog (`main/display/cnc/screens/jog_screen.cpp`, namespace `jogScreen`) es la interfaz principal de control de movimiento manual de la CNC. Proporciona la visualización en tiempo real de la posición de los ejes, jog por pasos y continuo, el retorno a cero y la puesta a cero de las coordenadas de trabajo, todo ello controlado mediante un codificador rotatorio, un interruptor de hardware de 4 posiciones (o táctil) y tres botones virtuales.

La pantalla se comparte en todos los destinos de firmware CNC admitidos (FluidNC, grbl, grblHAL). Pertenece al grupo de módulos `cnc_shared` y es accesible desde la pantalla principal. Al pulsar Back, vuelve a `ESP3DScreenType::main`.

---

## Descripción general de la arquitectura

```mermaid
graph TD
    subgraph "Marco de UI"
        UIManager["UIManager<br/>(ciclo de vida de la pantalla, temas, bloqueo)"]
        GenericScreen["GenericScreen<br/>(pantalla LVGL + contenedor)"]
        PanelComponent["PanelComponent<br/>(lista de elementos controlada por codificador)"]
        VirtualButtons["VirtualButtonsComponent<br/>(3 botones inferiores)"]
        FirmwareStatus["FirmwareStatusComponent<br/>(barra de estado superior derecha)"]
        ConnectionStatus["ConnectionStatusComponent<br/>(icono de transporte superior izquierdo)"]
    end

    subgraph "espacio de nombres jogScreen"
        CREATE["create()"]
        AXIS_DISPLAY["updateAxisDisplay()"]
        POS_DISPLAY["updatePositionDisplay()"]
        JOG_EXEC["executeJog()"]
        CONT_JOG["startContinuousJog()\nstopContinuousJog()"]
        MODE_MGR["updateJogUIMode()"]
        AXIS_VALUES["mapa AxisValues<br/>(paso / velocidad de avance por eje)"]
    end

    subgraph "Servicios principales"
        ESP3DValues["ESP3DValues<br/>(sistema observable)"]
        ESP3DSettings["ESP3DSettings<br/>(ajustes NVS)"]
        GCodeHost["ESP3DGCodeHostService<br/>(canalización de gcode)"]
        GCodeHandler["esp3dGcodeHandler<br/>(enviar gcode)"]
        Translation["ESP3DTranslationService"]
    end

    subgraph "Hardware de entrada"
        Switch["Interruptor de 4 posiciones<br/>(selector de eje / bloqueo)"]
        Encoder["Codificador rotatorio"]
        Touch["Botones táctiles / virtuales"]
    end

    CREATE --> GenericScreen
    CREATE --> PanelComponent
    CREATE --> FirmwareStatus
    CREATE --> ConnectionStatus
    CREATE --> VirtualButtons

    AXIS_DISPLAY --> UIManager
    AXIS_DISPLAY --> POS_DISPLAY
    MODE_MGR --> VirtualButtons
    MODE_MGR --> PanelComponent

    JOG_EXEC --> GCodeHandler
    CONT_JOG --> GCodeHandler
    CONT_JOG --> GCodeHost

    Switch -->|switch_event_cb| AXIS_DISPLAY
    Encoder -->|encoder_event_handler| PanelComponent
    Touch -->|onButton*Press/Release| MODE_MGR

    ESP3DValues -->|on_positions_update| POS_DISPLAY
    ESP3DValues -->|on_axis_count_update| AXIS_DISPLAY
    ESP3DValues -->|on_connection_status_update| UIManager
    ESP3DValues -->|on_planner_buffer_update| AXIS_DISPLAY
    ESP3DValues -->|on_pins_state_update| AXIS_DISPLAY

    ESP3DSettings --> AXIS_VALUES
    Translation --> AXIS_VALUES
```

---

## Distribución de la pantalla

```
┌──────────────────────────────────────────────┐
│ [ConnStatus]               [FirmwareStatus]  │
│                                              │
│              ┌──────┐                        │
│              │  X   │   ← Axis chip/button   │
│              └──────┘                        │
│   ┌──────────────────────────────────────┐   │
│   │           123.456                    │   │  ← WPos (big label)
│   │         MPos:125.000                 │   │  ← MPos (small label)
│   └──────────────────────────────────────┘   │
│   ┌─────────────┐  ┌─────────────────────┐   │
│   │  1.000mm    │  │  3000mm/min         │   │  ← Step / Feedrate buttons
│   └─────────────┘  └─────────────────────┘   │
│   ████████████████████████████░░░░░░░░░░░░░  │  ← Planner buffer bar
│                                              │
│   [X][Y][Z]           [A][B][C]              │  ← Limit/probe pin indicators
│                                              │
│  [home] [homeAll]          [zero]            │  ← Home / Zero buttons
│──────────────────────────────────────────────│
│  [OK/Jog-] [mode]          [Back/Jog+]      │  ← Virtual buttons
└──────────────────────────────────────────────┘
```

### Elementos de la interfaz

| Elemento | Objeto LVGL | Descripción |
|---|---|---|
| Chip de eje | `btnAxe` + `axe_label` | Muestra la letra del eje actual (X/Y/Z/A/B/C) o el icono de bloqueo; se puede tocar para alternar de eje (solo pantalla táctil) o para alternar entre los ejes extendidos (interruptor de hardware + más de 4 ejes) |
| Botón de posición | `position_btn` | Contiene la etiqueta grande de WPos y la etiqueta pequeña de MPos; además es el elemento del panel `jog`. En a14: insignia de unidad (`mm` / `in` de las posiciones informadas, grados para un eje rotatorio) arriba a la derecha e insignia del WCS activo (`G54`…, `---` mientras se desconoce) abajo a la derecha; el botón se ensancha para alojar las insignias y se desplaza mientras se muestra el botón de edición personalizada |
| Botón de paso | `step_btn` | Recorre los tamaños de paso predefinidos + la opción Personalizada; es el elemento del panel `step` |
| Botón de avance | `feedrate_btn` | Recorre las velocidades de avance predefinidas + la opción Personalizada; es el elemento del panel `feedrate` |
| Barra del planificador | `planner_progress_bar` | Barra con código de colores que muestra el búfer libre del planificador (verde/amarillo/rojo) |
| Indicadores de pin | `pins_labels[0..5]` | Chips cuadrados para X/Y/Z (fila lineal) y A/B/C (fila rotatoria); ocultos salvo que ese pin esté activo |
| Botón de origen | `home_btn` | Lleva el eje actual a su origen (`$H{axis}`); se oculta cuando el origen de un solo eje está deshabilitado |
| Botón de origen de todos | `home_all_btn` | Lleva todos los ejes a su origen (`$H`); se oculta cuando ningún eje tiene un ciclo de origen |
| Botón de cero | `zero_btn` | Fija WPos a cero para el eje actual con `G10 L20 P0 {axis}0` (a14, antes `G92`): el cero se establece en el WCS activo y lo guarda el controlador; `G92` es un desplazamiento temporal que se suma a todos los WCS y se pierde al apagar en grbl. Igual que en la pantalla de sondeo, FluidDial y ESP3D-WebUI |
| Botón de WCS (a14) | — | Cada pulsación activa el siguiente sistema de coordenadas de trabajo (G54 → G59 → G54), enviado de una sola vez, como los botones de origen / cero. Su texto es el WCS que enviará la siguiente pulsación; deshabilitado salvo que esté inactivo, conectado, desbloqueado y sin ningún trabajo en ejecución (`gcStateScreen::canChangeModalState()`); si se ha enviado un WCS que `[GC:]` aún no ha informado, una segunda pulsación rápida permite continuar desde él |
| Botón de detención del jog (a14) | — | Sustituye a los botones de origen / origen de todos / WCS / cero mientras el estado de la máquina es Jog u Home (se muestra incluso con la máquina bloqueada). En Jog: vacía las líneas de jog en cola y después envía un único `0x85` en tiempo real. En Home: reinicio suave (el ciclo de origen ignora la cancelación del jog y la pausa de avance), la misma secuencia que el STOP de la pantalla de estado; el icono pasa a ser uno de parada |
| Indicador de edición | `edit_btn` | Pequeño símbolo de edición; aparece encima de Paso o Avance cuando están en la opción Personalizada en modo de edición; tocarlo o pulsar OK abre la entrada numérica |
| Botones virtuales | `VirtualButtonsComponent` | 3 botones cuyo significado cambia con `JogUIMode` |

---

## Modos de la interfaz de jog

El botón virtual central (Button 1) recorre tres modos cada vez que se suelta. El modo determina lo que hacen los botones virtuales izquierdo (Button 0) y derecho (Button 2).

```mermaid
stateDiagram-v2
    [*] --> NAVIGATION : create()

    NAVIGATION --> JOG_SEQUENTIAL : Botón 1 liberado\no OK pulsado en el elemento de jog
    JOG_SEQUENTIAL --> JOG_CONTINUOUS : Botón 1 liberado
    JOG_CONTINUOUS --> NAVIGATION : Botón 1 liberado

    NAVIGATION --> NAVIGATION : Back liberado → volver a la pantalla principal

    JOG_SEQUENTIAL --> JOG_SEQUENTIAL : Btn0 pulsado = Jog-\nBtn2 pulsado = Jog+

    JOG_CONTINUOUS --> JOG_CONTINUOUS : Btn0 mantenido = Jog- continuo\nBtn2 mantenido = Jog+ continuo\nBtn0/2 liberado = detener el jog
```

### Correspondencia de modos

| Modo | Botón 0 | Botón 1 (centro) | Botón 2 |
|---|---|---|---|
| **NAVIGATION** | OK — alterna el modo de edición del codificador; o entra en el modo jog cuando el elemento jog tiene el foco | Cambio de modo | Atrás |
| **JOG_SEQUENTIAL** | Jog − (paso único al pulsar) | Cambio de modo | Jog + (paso único al pulsar) |
| **JOG_CONTINUOUS** | Jog − (gran distancia al mantener pulsado; se detiene al soltar) | Cambio de modo | Jog + (gran distancia al mantener pulsado; se detiene al soltar) |

> **Restricción de LVGL**: Los callbacks de pulsación y liberación de los botones se ejecutan en el Core 1 dentro de la tarea de LVGL. `startContinuousJog()` y `stopContinuousJog()` envían GCode mediante `esp3dGcodeHandler` y nunca deben bloquear el hilo de LVGL. Consulte [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) para conocer el modelo de subprocesos.

---

## Gestión de ejes

### Número y selección de ejes

La pantalla admite de 3 a 6 ejes. Un interruptor de hardware de 4 posiciones (posiciones 0–3) selecciona el eje activo. La posición 3 es especial:

- **`axis_count <= 3`**: la posición 3 = **estado de bloqueo** — alterna el bloqueo de usuario; el chip de eje muestra un icono de bloqueo.
- **`axis_count = 4`**: la posición 3 = el 4.º eje real (A, o U cuando grblHAL lo renombra con `$376`).
- **`axis_count >= 5`**: la posición 3 = ranura de eje extendida que recorre A/B/C mediante un toque en el chip de eje.

```mermaid
graph LR
    SW0["Interruptor pos 0"] --> X["Eje X (idx 0)"]
    SW1["Interruptor pos 1"] --> Y["Eje Y (idx 1)"]
    SW2["Interruptor pos 2"] --> Z["Eje Z (idx 2)"]
    SW3["Interruptor pos 3"] -->|"axis_count ≤ 3"| LOCK["Alternar bloqueo de usuario"]
    SW3 -->|"axis_count = 4"| A4["Eje A (idx 3)"]
    SW3 -->|"axis_count ≥ 5"| EXT["Ranura ext. - cicla A→B→C mediante pulsación en el chip"]
```

> **Placas solo táctiles** (`!ESP3D_HARDWARE_SWITCH_FEATURE`): tocar el chip de eje recorre todos los ejes reales en orden ordinal (X→Y→Z→A→B→C→X). La posición de bloqueo queda excluida del ciclo táctil.

### Nombre de los ejes

`axisLetter(real_idx)` lee `ESP3DValuesIndex::axis_names` del sistema de valores. Esta cadena se completa con grblHAL cuando `$376` renombra los ejes (p. ej. `"XYZUVW"`). FluidNC y grbl estándar recurren a `"XYZABC"`. Tanto el chip de eje mostrado como la letra del comando GCode de jog utilizan la misma fuente, por lo que la letra siempre coincide con el firmware.

---

## Gestión de pasos y velocidad de avance

### Estructura AxisValues

Cada eje real (índices 0–5) tiene una entrada `AxisValues` en `axis_values_map`:

```cpp
struct AxisValues {
    std::vector<std::string> step_values;      // preset list from settings (e.g. "0.01;0.1;1;10")
    std::vector<std::string> feedrate_values;  // preset list from settings
    size_t current_step_index;                 // 0..step_values.size() (last = Custom slot)
    size_t current_feedrate_index;
    std::string step_unit;                     // "mm" / "in" / "deg"
    std::string feedrate_unit;                 // "mm/min" / "in/min" / "deg/min"
    std::string custom_step_value;             // session-only typed override; never persisted
    std::string custom_feedrate_value;
};
```

### Origen de los ajustes

| Eje | Preajustes de pasos (cadena) | Preajustes de velocidad de avance (cadena) | Índice de paso guardado (byte) | Índice de velocidad de avance guardado (byte) |
|---|---|---|---|---|
| X | `esp3d_x_jog_steps` | `esp3d_x_jog_feedrates` | `esp3d_x_jog_step_idx` | `esp3d_x_jog_feedrate_idx` |
| Y | `esp3d_y_jog_steps` | `esp3d_y_jog_feedrates` | `esp3d_y_jog_step_idx` | `esp3d_y_jog_feedrate_idx` |
| Z | `esp3d_z_jog_steps` | `esp3d_z_jog_feedrates` | `esp3d_z_jog_step_idx` | `esp3d_z_jog_feedrate_idx` |
| A | `esp3d_a_jog_steps` | `esp3d_a_jog_feedrates` | `esp3d_a_jog_step_idx` | `esp3d_a_jog_feedrate_idx` |
| B | `esp3d_b_jog_steps` | `esp3d_b_jog_feedrates` | `esp3d_b_jog_step_idx` | `esp3d_b_jog_feedrate_idx` |
| C | `esp3d_c_jog_steps` | `esp3d_c_jog_feedrates` | `esp3d_c_jog_step_idx` | `esp3d_c_jog_feedrate_idx` |

Las cadenas de preajustes están separadas por punto y coma. Desde a14, las listas de ejes lineales contienen una sección por unidad de trabajo (`"mm;0.01;0.1;1;10;50;100;in;0.001;0.01;0.1;1;2;4"`), y la pantalla usa tal cual la sección de la unidad de desplazamiento activa, sin conversión (consulte [jog_unit_lists.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/jog_unit_lists.md)); los ejes rotatorios usan una lista simple en grados. Las listas se vuelven a cargar cuando cambia la unidad de desplazamiento (los índices se restauran desde sus ajustes guardados y después se limitan al rango permitido). El byte del índice seleccionado se persiste en NVS en cada paso del codificador. Los índices se validan en el momento de la carga y se restablecen a 0 si están fuera de los límites, lo que gestiona correctamente los cambios en las listas de preajustes entre actualizaciones de firmware. `axis_values_map` no se borra durante las transiciones de pantalla salvo que cambie `axis_count`, de modo que se conservan los índices seleccionados por el usuario al volver a la pantalla de desplazamiento.

### Ranura personalizada

El selector cíclico incluye una ranura adicional más allá de los preajustes (índice == `step_values.size()`). Al seleccionarla:

- El indicador de edición (`EDIT`) aparece encima del botón activo de Step o Feedrate.
- Pulsar OK, o tocar el indicador, abre [input_screen.md](physical_input.md) para la entrada de coma flotante.
- El valor introducido se almacena en `custom_step_value` / `custom_feedrate_value` — **solo durante la sesión, nunca se escribe en NVS**.
- Si todavía no se ha introducido ningún valor, se utiliza el primer preajuste como valor real de jog, para que la máquina nunca reciba una cadena de comando vacía.

**Unidad de jog (a14):** para los ejes lineales, la unidad de trabajo G20/G21 (`current_unit`), o la unidad de informe (`$13` / `report_inches`, `report_unit`) cuando `esp3d_jog_position_unit` está activada (se lee en cada creación de la pantalla; la pantalla de ajustes vuelve a crear la pantalla de jog al regresar). Los ejes rotatorios siempre usan grados / grados por minuto. Un cambio de la unidad de trabajo (o de la unidad de informe en el modo de unidad de posición) vuelve a cargar las listas y las etiquetas, de modo que la unidad mostrada siempre coincide con la que aplica el firmware (si no, se produciría un error de 25,4×).

---

## Generación de comandos de jog

### Jog de un solo paso (`executeJog`)

Construye y envía:
```
$J=G91[unit]{axis}{sign}{step}F{feedrate}
```

`[unit]` (`jogUnitWord()`, no modal dentro de un `$J`): eje rotatorio → siempre `G21` (los grados nunca se escalan, mientras que un G20 modal sí podría escalarlos en un firmware que trata todos los ejes como lineales); eje lineal → ninguno en modo clásico (se aplica el G20/G21 modal), la palabra de unidad del informe en modo de unidad de posición.

Antes de enviarlo, el búfer del planificador (`ESP3DValuesIndex::buffer_blocks`) se compara con `ESP3D_PLANNER_BUFFER_SIZE_THRESHOLD = 5`. Si los bloques disponibles están en este umbral o por debajo, el comando se descarta silenciosamente para evitar desbordar el planificador de movimiento del firmware.

### Jog continuo (`startContinuousJog` / `stopContinuousJog`)

Envía un único `$J=G91` con una distancia muy grande para que la máquina haga jog hasta que se cancele de forma explícita:

```mermaid
sequenceDiagram
    participant User as Usuario (mantener pulsado el botón)
    participant CB as onButton0/2Press
    participant Start as startContinuousJog()
    participant GCH as esp3dGcodeHandler
    participant FW as Firmware CNC
    participant Stop as stopContinuousJog()

    User->>CB: Botón pulsado
    CB->>Start: startContinuousJog(direction)
    Start->>GCH: GRBL_RT_JOG_CANCEL (en tiempo real, prioridad alta)
    Start->>Start: purgeByRequestId(ESP3D_JOG_REQUEST_ID)
    Start->>Start: esp3d_hal::wait(20 ms)
    Start->>GCH: $J=G91{axis}[sign]10000F{feedrate}
    GCH->>FW: movimiento continuo

    User->>CB: Botón liberado
    CB->>Stop: stopContinuousJog()
    alt duración >= 1000 ms
        Stop->>GCH: GRBL_RT_JOG_CANCEL (en tiempo real, prioridad alta)
        Stop->>Stop: purgeByRequestId()
    else duración < 1000 ms
        Stop->>Stop: purgeByRequestId()
        Stop->>GCH: GRBL_RT_JOG_CANCEL (tiempo real, normal)
    end
    GCH->>FW: detener el movimiento
```

El retraso de 20 ms antes de enviar el comando de gran distancia da tiempo al firmware a procesar la cancelación previa al inicio y a vaciar su búfer interno.

---

## Visualización de la posición

```mermaid
sequenceDiagram
    participant FW as Firmware de CNC
    participant Val as ESP3DValues
    participant CB as on_positions_update
    participant Gate as Limitar a 250 ms por grupo
    participant Label as Etiquetas de LVGL
    participant Timer as position_flush_timer 300ms

    FW->>Val: informe de estado WPos y MPos
    Val->>CB: callback del grupo WPos o del grupo MPos
    CB->>Gate: comprobar el tiempo transcurrido para este grupo
    alt dentro de la ventana de 250 ms
        Gate-->>CB: descartar y establecer el indicador pendiente
        Timer->>Label: updatePositionDisplay sincroniza el valor almacenado
    else fuera de la ventana
        Gate-->>CB: pasar y borrar el indicador pendiente
        CB->>Label: lv_label_set_text
    end
```

**WPos** (posición de trabajo) controla la etiqueta grande. **MPos** (posición de la máquina) controla la etiqueta pequeña `MPos:...`. Tienen marcas de tiempo de 250 ms y banderas pendientes **independientes** porque `handle()` despacha todas las devoluciones de llamada de posición desde un único informe de estado en el mismo tick de LVGL: una marca de tiempo compartida limitaría el segundo grupo cada vez que pasara el primero.

El temporizador de vaciado de 300 ms se ejecuta de forma continua y solo llama a `updatePositionDisplay()` cuando alguna de las banderas pendientes está activada. Esto garantiza que la pantalla converja al valor correcto incluso cuando el movimiento se ha detenido y no llegan más informes de estado.

---

## Barra del búfer del planificador

La barra mapea los bloques de búfer disponibles a 0–100 %. Los umbrales de color se calculan a partir de `planner_buffer_max_size` (leído de `ESP3DValuesIndex::planner_blocks` en la creación):

| Bloques disponibles | Color de la barra | Token de diseño |
|---|---|---|
| 0 – 5 | Rojo | `ESP3D_ACCENT_ALERT_COLOR` |
| 6 – `(5 + max/2)` | Amarillo | `ESP3D_ACCENT_ACTION_COLOR` |
| Por encima del umbral amarillo | Verde | `ESP3D_ACCENT_SELECT_COLOR` |

El umbral rojo está fijado en 5 para coincidir con `ESP3D_PLANNER_BUFFER_SIZE_THRESHOLD`. El límite entre amarillo y verde divide el rango restante en partes iguales, de modo que la barra resulte visualmente proporcional independientemente del tamaño del planificador del firmware.

---

## Sistema de bloqueo

La pantalla participa en dos dimensiones de bloqueo independientes gestionadas por `UIManager`:

| Tipo de bloqueo | Disparador | Llamada a UIManager | Efecto visual |
|---|---|---|---|
| **Bloqueo de usuario** | Cambio a la posición 3 cuando `axis_count <= 3` | `userSetLockState(true/false)` | Icono de bloqueo en el chip de eje; pitido de bloqueo |
| **Bloqueo de sistema** | `server_status != "C"` o `canSendData() == false` | `systemSetLockState(true/false)` | Todos los jog/home/zero deshabilitados; etiquetas atenuadas |

Ambos se combinan en `ui_manager.getLockState()`. Cuando está bloqueado:
- Todos los botones interactivos se deshabilitan visualmente (`LV_STATE_DISABLED`).
- Las etiquetas de posición se atenúan usando el token de opacidad `text_disabled`.
- La ruta de comandos de jog se interrumpe antes de enviar.
- `updateAxisDisplay()` aplica detección de cambios antes de cualquier llamada a LVGL para evitar trabajo redundante en cada informe de estado.

`on_connection_status_update` programa un `updateAxisDisplay()` diferido de 1 segundo mediante `axis_refresh_timer` para agrupar cambios de estado rápidos y consecutivos y evitar la saturación del hilo de LVGL durante la reconexión.

---

## Botones de homing

La visibilidad se evalúa en cada llamada a `updateAxisDisplay()` mediante tres utilidades que leen de `ESP3DValues`:

| Utilidad | Índice de valores leído | Devuelve true cuando |
|---|---|---|
| `canHomeAxis(idx)` | `homing_cycle_{x\|y\|z\|a\|b\|c}` | El valor es `"1"` |
| `canHomeSingleAxis(idx)` | `homing_single_{x\|y\|z\|a\|b\|c}` | El valor es `"1"` |
| `anyAxisCanHome()` | Itera todos los ejes activos mediante `canHomeAxis` | Al menos un eje devuelve true |

La disposición de los botones se adapta dinámicamente a la combinación visible:

Desde a14, la fila inferior contiene de 1 a 4 botones, de izquierda a derecha Home, Home All, WCS, Zero (Zero conserva su posición de la derecha): 1 = centro, 2 = izquierda / derecha, 3 = izquierda / centro / derecha, 4 = el ancho libre dividido en 5 huecos iguales (bordes incluidos: los márgenes de la ranura no dejan espacio para 4 botones en un área de 240 px de ancho). El tamaño del botón se define por resolución allí donde el valor predeterminado no permite colocar 4 botones (`res_320_240`: 45 px). `updateBottomButtons()` tiene su propia detección de cambios, por lo que se llama en cada actualización que puede modificarlos: las capacidades de homing (`$/axes/*/homing/*` llegan segundos después de la conexión, posiblemente después de que se creara la pantalla) y el estado de la máquina. Mientras se hace jog o homing solo se muestra Stop Jog (centrado).

---

## Jog con manivela (a14)

Codificador de hardware girado mientras el elemento de jog está activo ([handwheel_jog.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/handwheel_jog.md)):

- Los eventos del codificador de LVGL son solo la **compuerta de permiso** (`handwheelOnGateEvent`): pantalla despierta, elemento de jog activo, el modo lo permite. Los detentes realmente girados se leen del controlador del codificador (posición absoluta muestreada cada 10 ms, sin pérdidas; ver [physical_input.md](physical_input.md)).
- **Sensibilidad 0** (clásico, `esp3d_jog_wheel_sensitivity`, leído al entrar en la pantalla): un `$J` por lote, distancia = detentes × paso, al feedrate seleccionado. Se conserva cada detente incluso cuando la máquina no puede seguir el ritmo, y detener la manivela no cancela nada: 1 detente = 1 paso completo.
- **Sensibilidad 1–100:** el feedrate sigue a la manivela (velocidad de la manivela × paso, limitado al feedrate seleccionado); por encima de un umbral de velocidad (interpolado logarítmicamente entre la sensibilidad 1 y 100, con histéresis y confirmación; calibrado el 2026-10-19: lento 10–20, normal 20–80, rápido 290–700 detentes/s) un detente equivale al siguiente paso de la lista de ejes; la distancia se limita a lo que la máquina puede seguir (cola estimada) y se descartan los detentes adicionales. No queda nada en cola, por lo que detener la manivela detiene el eje sin cancelar el jog.
- **Inversión de sentido** (cualquier sensibilidad): cancelación del jog `0x85` + purga de las líneas de jog en cola, y después el lote opuesto se envía en un tick posterior (el controlador necesita unos 20 ms para procesar la cancelación, `deferredJogSendCb`). Una inversión de sentido se trata como un reflejo de emergencia (informe de campo del 2026-10-14).
- Los detentes que no se puedan enviar ahora (búfer del planificador lleno, cancelación recién enviada) se conservan y se reintentan en el siguiente tick mientras la compuerta esté armada.

## Otros cambios de a14

- **Barra del planificador:** el denominador (`planner_blocks`) se resincroniza en cada actualización, ya que puede llegar después de que se creara la pantalla; un máximo desconocido muestra el color select neutro en lugar de rojo.
- Las actualizaciones que lleguen justo después de `unsubscribe()` se ignoran (misma protección que `on_axis_count_update`).
- El foco inicial se restaura con `setFocusedItem(id, true)` (sin pitido al crearla).
- La insignia de WCS se actualiza en cada apertura (grbl / grblHAL solo informan del estado del analizador en la conexión; `$G` se vuelve a enviar al conectarse).

---

## Integración con el componente Panel

El `PanelComponent` administra tres elementos navegables con el codificador. Consulte [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) para conocer el contrato completo de `PanelComponent`.

| Elemento | Objeto LVGL | Interacción con el modo del panel | Acción del codificador |
|---|---|---|---|
| `step_item_id` | `step_btn` | NAVIGATION → EDITING (OK) | Recorre los presets de paso (±1 ranura, vuelve a Custom) |
| `feedrate_item_id` | `feedrate_btn` | NAVIGATION → EDITING (OK) | Recorre los presets de feedrate (±1 ranura, vuelve a Custom) |
| `jog_item_id` | `position_btn` | Siempre EDITING al tener el foco | Ejecuta un jog único en la dirección del codificador |

El callback unificado `onPanelEvent()` gestiona todos los eventos del panel y aplica el cambio automático de modo:

- Al enfocar `jog_item_id` estando en **NAVIGATION** → cambio automático a **JOG_SEQUENTIAL**.
- Al enfocar `step_item_id` o `feedrate_item_id` estando en **JOG_SEQUENTIAL** → cambio automático de nuevo a **NAVIGATION**.
- `suppress_focus_event_` evita la reentrancia durante las transiciones programáticas.

> **Placas solo táctiles** (`!ESP3D_HARDWARE_ENCODER_FEATURE`): el codificador se emula cuando hay un elemento del panel activo. `setEncoderEmulation(true)` reasigna el botón 1 al paso CW y el botón 2 al paso CCW, intercambiando los iconos en consecuencia. Consulte [input_emulation.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/input_emulation.md) para conocer la arquitectura completa de la emulación.

---

## Suscripciones de eventos

```mermaid
graph LR
    subgraph "Suscripciones de ESP3DValues activas mientras la pantalla esté activa"
        V1["axis_count\non_axis_count_update"]
        V2["pin_states\non_pins_state_update"]
        V3["buffer_blocks\non_planner_buffer_update"]
        V4["server_status\non_connection_status_update"]
        V5["position_wx/wy/wz/wa/wb/wc\non_positions_update"]
        V6["position_mx/my/mz/ma/mb/mc\non_positions_update"]
    end

    V1 --> A1["initializeAxisValues()\nupdateAxisDisplay()"]
    V2 --> A2["updatePinsStates()"]
    V3 --> A3["planner_progress_bar valor + color"]
    V4 --> A4["UIManager system lock\naxis_refresh_timer"]
    V5 --> A5["position_big_label (WPos)"]
    V6 --> A6["position_small_label (MPos)"]
```

Todas las suscripciones se limpian en `prepareForDestruction()`. Cada callback se protege contra la entrega posterior a la anulación de la suscripción (una instantánea de un valor en cola puede llegar después de que `unsubscribe()` devuelva el control) mediante una comprobación `jog_screen_obj_instance->isValid()` al entrar.

---

## Ciclo de vida de la pantalla

```mermaid
sequenceDiagram
    participant Caller as main_screen / UIManager
    participant JogCreate as crear jogScreen
    participant Phase1 as Fase 1 del temporizador LVGL
    participant Phase2 as Fase 2 del temporizador LVGL
    participant Screen as GenericScreen

    Caller->>JogCreate: create()
    JogCreate->>JogCreate: ESP3D_TRANSITION_RESET
    JogCreate->>JogCreate: initializeAxisValues()
    JogCreate->>Screen: createScreenInstance() GenericScreen + PanelComponent
    JogCreate->>Screen: createAxisButton, createPositionButton, createPinsContainers
    JogCreate->>Screen: registerScreen UIManager + onScreenDestroy CB
    JogCreate->>Phase1: lv_timer_create aplazado

    Phase1-->>Screen: FirmwareStatusComponent, ConnectionStatusComponent, botones de paso/velocidad de avance, barra del planificador
    Phase1->>Phase2: lv_timer_create aplazado

    Phase2-->>Screen: botones de inicio/cero/edición, setupPanelItems, setupEventCallbacks, setupSubscriptions, updateAxisDisplay

    Note over Screen: Pantalla totalmente interactiva

    Caller->>JogCreate: Botón atrás liberado
    JogCreate->>Screen: cleanup_timer_cb prepareForDestruction
    Screen->>Screen: cancelar todas las suscripciones, eliminar componentes, quitar callbacks
    Screen-->>Screen: LV_EVENT_DELETE de LVGL activa onScreenDestroy
    Screen-->>Screen: eliminar jog_screen_obj_instance, desregistrar de UIManager
```

La creación se divide en dos fases de temporizador LVGL diferidas (`ESP3D_DEFERED_SCREEN_CREATION_DELAY_MS` entre cada una) para permanecer dentro del presupuesto y evitar privar de recursos a otras tareas de LVGL durante la ráfaga de inicialización.

El foco y el estado de edición (`last_focused_item_id`, `last_focused_was_editing`) sobreviven a las transiciones de pantalla. Al volver desde la pantalla de entrada de valor personalizado se restaura el elemento del panel activo previamente y su modo de edición exactamente como estaban antes de la transición.

---

## Resumen del flujo de datos

```mermaid
flowchart TD
    FW["Firmware CNC\n(grbl / FluidNC / grblHAL)"]

    subgraph "ESP3DValues observable"
        V1["server_status"]
        V2["axis_count"]
        V3["position_wx..wc / position_mx..mc"]
        V4["buffer_blocks"]
        V5["pin_states"]
        V6["homing_cycle_* / homing_single_*"]
    end

    FW -->|informes de estado analizados| V1 & V2 & V3 & V4 & V5 & V6

    subgraph "callbacks de jog_screen"
        CB1["on_connection_status_update - bloqueo del sistema"]
        CB2["on_axis_count_update - reinicializar los valores de los ejes"]
        CB3["on_positions_update - etiquetas WPos/MPos limitadas"]
        CB4["on_planner_buffer_update - barra de progreso"]
        CB5["on_pins_state_update - indicadores de pines"]
    end

    V1 --> CB1
    V2 --> CB2
    V3 --> CB3
    V4 --> CB4
    V5 --> CB5
    V6 -->|lectura a demanda por canHomeAxis| HBTNupdate["visibilidad del botón de origen"]

    subgraph "Entrada de usuario"
        SW["Interruptor físico - switch_event_cb"]
        ENC["Codificador - encoder_event_handler"]
        BTN["Botones virtuales - onButton0/1/2 Press/Release"]
        TOUCH["Chip de eje táctil - onAxisButtonEvent"]
    end

    SW --> updateAxisDisplay["updateAxisDisplay()"]
    ENC --> PanelComponent["PanelComponent - onPanelEvent()"]
    BTN --> MODE["updateJogUIMode()"]
    TOUCH --> updateAxisDisplay

    PanelComponent -->|paso ON_CHANGE| updateStepValue["updateStepValue(direction)"]
    PanelComponent -->|ON_CHANGE velocidad de avance| updateFeedrateValue["updateFeedrateValue(direction)"]
    PanelComponent -->|ON_CHANGE jog| executeJog["executeJog()"]
    MODE -->|JOG_SEQUENTIAL pulsación de Btn0/2| executeJog
    MODE -->|JOG_CONTINUOUS pulsación-soltura de Btn0/2| ContJog["startContinuousJog()\nstopContinuousJog()"]

    executeJog --> GCH["esp3dGcodeHandler\n$J=G91{axis}{sign}{step}F{feedrate}"]
    ContJog --> GCH
    GCH --> FW
```

---

## Constantes y umbrales clave

| Constante | Valor | Propósito |
|---|---|---|
| `ESP3D_PLANNER_BUFFER_SIZE_THRESHOLD` | 5 | Bloques libres mínimos del planificador antes de enviar un comando de jog |
| `CONTINUOUS_JOG_DISTANCE_LINEAR_MM` | 10 000 mm | Distancia enviada para el jog lineal continuo (X/Y/Z) |
| `CONTINUOUS_JOG_DISTANCE_ROTARY_DEG` | 36 000 deg | Distancia enviada para el jog rotatorio continuo (A/B/C) |
| `POSITION_DISPLAY_MIN_INTERVAL_MS` | 250 ms | Intervalo de limitación por grupo para las actualizaciones de las etiquetas WPos/MPos |
| Periodo de `position_flush_timer` | 300 ms | Temporizador que sincroniza las etiquetas tras una actualización limitada cuando el movimiento se detiene |
| Umbral de la estrategia de detención del jog continuo | 1 000 ms | Duración por encima de la cual se prefiere la cancelación en tiempo real frente al vaciado de la cola |

---

## Documentación relacionada

- [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) — arquitectura general de la interfaz basada en pantallas, `GenericScreen`, `UIManager` y el modelo de hilos de LVGL
- [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) — patrones de transición seguros para temporizadores utilizados por `cleanup_timer_cb` y `transition_timer_cb`
- [Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) — codificador de hardware, interruptor de 4 posiciones y subsistema de botones virtuales
- [input_emulation.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/input_emulation.md) — emulación de codificador para placas solo táctiles (Button 1/2 remapeado a pasos CW/CCW)
- [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) — canal de GCode, `purgeByRequestId` y sistema de prioridad utilizado por los comandos de jog y de cancelación
- [gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) — control de flujo del búfer del planificador al que hace referencia la barra de progreso
- [ui_style_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) — `ThemeStyles`, `applyButtonDefaultStyle` y las constantes de tokens de color utilizadas en toda esta pantalla


## Documentos de diseño (repositorio)

- [jog_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/jog_screen.md)
- [jog_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/jog_screen.md)
