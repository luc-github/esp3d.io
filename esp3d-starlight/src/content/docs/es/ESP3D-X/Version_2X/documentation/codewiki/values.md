---
title: "ESP3DValues — Bus de estado observable"
---

# ESP3DValues — Bus de estado observable

`ESP3DValues` es el sistema central de estado reactivo para el firmware ESP3D-TFT.  
Implementa un **patrón de publicación-suscripción (pub/sub)** que desacopla los productores de datos del firmware CNC (transportes, manejadores de GCode) de los consumidores de la interfaz (pantallas, componentes), sin sondeo, con seguridad total entre hilos y una huella de memoria diseñada para el heap limitado del ESP32.

---

## Tabla de contenidos

1. [Propósito](#1-propósito)
2. [Descripción general de la arquitectura](#2-descripción-general-de-la-arquitectura)
3. [Estructuras de datos](#3-estructuras-de-datos)
4. [Distribución de memoria](#4-organización-de-la-memoria)
5. [Catálogo de valores](#5-catálogo-de-valores)
6. [Ciclo de vida](#6-ciclo-de-vida)
7. [Operaciones principales](#7-operaciones-principales)
8. [Flujo de actualización](#8-flujo-de-actualización)
9. [Modelo de suscripción](#9-modelo-de-suscripción)
10. [Modelo de seguridad entre hilos](#10-modelo-de-seguridad-entre-hilos)
11. [Mapa de integración de componentes](#11-mapa-de-integración-de-componentes)
12. [Constantes de configuración](#12-constantes-de-configuración)
13. [Documentación relacionada](#13-documentación-relacionada)

---

## 1. Propósito

`ESP3DValues` resuelve un problema concreto: **cómo propagar el estado de la máquina CNC que cambia rápidamente (posiciones, velocidades, estado) desde las tareas de transporte en segundo plano hasta la tarea de la interfaz LVGL sin sondeo, sin condiciones de carrera y sin agotar el heap del ESP32.**

Compromisos clave de diseño:

- **Dirigido por eventos** — ninguna tarea sondea ningún valor; todas las actualizaciones fluyen a través de `set_value()` → `handle()` → callback
- **Seguro para LVGL** — todos los callbacks de los suscriptores se ejecutan exclusivamente desde la tarea de LVGL (Core 1), por lo que los widgets pueden actualizarse directamente sin sincronización adicional
- **Ahorro de memoria** — las definiciones residen en Flash (RODATA), los búferes en tiempo de ejecución son un único bloque contiguo del heap y los suscriptores usan un pool plano con punteros a función en lugar de `std::function`
- **A prueba de interbloqueos** — los callbacks siempre se invocan _después_ de que se libere el mutex interno, por lo que las llamadas reentrantes a `set_value()` o `unsubscribe()` desde dentro de un callback no pueden provocar un interbloqueo

---

## 2. Descripción general de la arquitectura

```mermaid
graph TB
    subgraph Producers["Productores (tareas en segundo plano)"]
        GH["GCode Handler\n(target/cnc/*)"]
        NET["Red / Transporte\n(serie, BT, Socket, WS)"]
        UPD["Servicio de actualización"]
    end

    subgraph ValuesModule["Módulo ESP3DValues\n(main/modules/values/)"]
        SV["set_value()\nActualización de la cola"]
        Q["Cola de actualización\n(circular, 30 ranuras)"]
        RT["Grupo de búferes en tiempo de ejecución\n(DRAM - malloc única)"]
        DEF["Definiciones estáticas\n(Flash / RODATA)"]
        SUB["Grupo de suscriptores\n(48 ranuras, listas enlazadas)"]
        H["handle()\nDesencolar → Notificar"]
    end

    subgraph Consumers["Consumidores (tarea LVGL - núcleo 1)"]
        UI["Pantallas y componentes de la interfaz"]
        AM["Monitor de actividad"]
    end

    GH -->|set_value| SV
    NET -->|set_value| SV
    UPD -->|set_value| SV
    SV --> Q
    DEF -.->|define el tamaño y la inicialización| RT
    Q -->|dequeue| H
    H -->|write| RT
    H -->|callbacks de instantánea| SUB
    H -->|invocar callbacks| UI
    H -->|invocar callbacks| AM
    RT -.->|get_value| UI
```

## 3. Estructuras de datos

### `ESP3DValuesDefinition` (Flash / RODATA)

Descripción en tiempo de compilación de cada valor. Se almacena como una matriz `const` en Flash — nunca se copia a DRAM.

| Campo | Tipo | Descripción |
|-------|------|-------------|
| `index` | `ESP3DValuesIndex` | Identificador único de este valor |
| `type` | `ESP3DValuesType` | Tipo de datos (`byte_t`, `integer_t`, `string_t`, `float_t`) |
| `size` | `size_t` | Longitud máxima en bytes de la cadena de valor (excluyendo el terminador nulo) |
| `initial_value` | `const char*` | Puntero a un literal de cadena en Flash, usado en la inicialización y en `clear()` |

### `ESP3DValueRuntime` (DRAM)

Estado en tiempo de ejecución de cada valor. El puntero `value` apunta a la única asignación de `_buffer_pool` — sin `malloc` por valor.

| Campo | Tipo | Descripción |
|-------|------|-------------|
| `value` | `char*` | Puntero al grupo de búferes; siempre terminado en NUL |

### `ESP3DValuesUpdate` (DRAM — cola)

Una ranura en la cola circular de actualización. Existen como máximo 30 entradas a la vez.

| Campo | Tipo | Descripción |
|-------|------|-------------|
| `index` | `ESP3DValuesIndex` | Qué valor se está actualizando |
| `value[128]` | `char[]` | La nueva cadena de valor (máx. `MAX_VALUE_LENGTH`) |
| `action` | `ESP3DValuesCbAction` | `Add`, `Delete`, `Clear` o `Update` |

### `SubscriptionSlot` (DRAM — grupo)

Una entrada en el grupo plano de suscriptores. Forma una lista simplemente enlazada intrusiva por valor.

| Campo | Tipo | Tamaño | Descripción |
|-------|------|------|-------------|
| `callback` | `callbackFunctionPtr_t` | 4 B | Puntero de función sin procesar — evita la sobrecarga de `std::function` |
| `next_slot` | `int8_t` | 1 B | Siguiente ranura en la cadena para este valor (`-1` = fin) |
| `in_use` | `bool` | 1 B | Indicador de asignación en el grupo |
| _(relleno)_ | — | 2 B | Alineación hasta un total de 8 B |

### Firma del callback

```c
typedef bool (*callbackFunctionPtr_t)(
    ESP3DValuesIndex    index,   // Which value changed
    const char*         value,   // New value string
    ESP3DValuesCbAction action   // What happened (Update / Add / Delete / Clear)
);
```

---

## 4. Organización de la memoria

```mermaid
block-beta
    columns 2
    block:flash["Flash / RODATA"]:2
        defs["static_values_definitions[]\nESP3DValuesDefinition × N\n(índice, tipo, tamaño, puntero init_val)"]
        inits["Cadenas literales\n'0.000', '?', 'idle', …"]
    end
    block:dram["DRAM - Heap"]:2
        rtarr["_runtime_values[]\nESP3DValueRuntime × N\n(solo punteros char*)"]
        pool["_buffer_pool\nUna sola malloc - todas las cadenas de valores\ncontiguas, terminadas en NUL"]
        subpool["_subscriber_pool[]\nSubscriptionSlot × 48"]
        firstsub["_first_subscriber[]\nint8_t × N\n(cabeza de lista enlazada por valor)"]
        queue["_update_queue[]\nESP3DValuesUpdate × 30"]
    end
```

**La asignación de un pool de un solo bloque** es la decisión de diseño crítica: en lugar de llamar a `malloc` una vez por valor, `initialize()` calcula el tamaño total del búfer necesario (la suma de todos los `definition.size + 1`), lo asigna de una sola vez y después distribuye dentro de él los punteros internos. Esto minimiza la fragmentación del heap en un heap de ESP32 ya muy ajustado.

---

## 5. Catálogo de valores

Los valores se declaran en tres archivos mediante el **patrón X-macro**. La macro `ESP3D_VAL_DEF(name, type, size, init)` se redefine antes de cada include — como entrada de enum en `esp3d_values_list.h` y como fila de la tabla de definiciones en `esp3d_values.cpp` —, de modo que los mismos archivos `.inc` sirvan para ambos fines sin duplicación.

### 5.1 Valores principales (`esp3d_values.cpp` — siempre presentes)

| Índice | Tipo | Tamaño | Init | Descripción |
|-------|------|------|------|-------------|
| `connection_status` | string | 16 | `"?"` | Estado de la conexión de transporte (`U`/`T`/`C`/`?`/`A`) |
| `server_status` | string | 16 | `"?"` | Accesibilidad del servidor CNC |
| `firmware_status` | string | 128 | `"?"` | Cadena de estado bruta de la máquina enviada por el firmware |
| `orientation` | string | 1 | `"0"` | Rotación / orientación de la pantalla |
| `target_fw_info` | string | 32 | `"?"` | Resumen de la versión del firmware de destino |
| `local_message_history` | string | 128 | `""` | Mensajes del sistema locales del mando (avisos de recursos/temas) |
| `critical_alert` | string | 128 | `""` | Alerta crítica generada fuera de la interfaz (tarea del host de gcode): `"<kind>[:<details>]"` (por ejemplo `overflow:free=… largest=…`) abre la alerta crítica sobre la pantalla activa; vacío = borrada. Consulte [firmware_status.md](firmware_status.md#critical-alert-criticalalert) (a14) |

#### Valores principales condicionales

| Índice | Condición de compilación | Descripción |
|-------|-----------------|-------------|
| `status_bar_label` | `ESP3D_HAS_STATUS_BAR` | Etiqueta mostrada en la barra de estado |
| `current_ip` | `ESP3D_WIFI_FEATURE` | Dirección IP WiFi actual |
| `socket_server_status` | `ESP3D_SOCKET_SERVER_FEATURE` | Estado del servidor telnet: `S` cliente, `X` ninguno, `F` autenticación fallida, `.` detenido (tamaño 2, init `.`). Declarado en el enum de índices pero ausente de las definiciones antes de a14, por lo que todas las llamadas a `set_value()` fallaban |
| `update_progress` | `ESP3D_UPDATE_FEATURE` | Progreso de la actualización OTA/SD `0`–`100` |
| `update_status` | `ESP3D_UPDATE_FEATURE` | Mensaje de estado de la actualización legible para las personas |

### 5.2 Valores del sistema CNC (`esp3d_system_values_defs.inc`)

Compartidos en **todos** los destinos de firmware CNC (grbl, grblHAL, FluidNC).

| Grupo | Índices | Notas |
|-------|---------|-------|
| Posición de la máquina (MPos) | `position_mx/my/mz/ma/mb/mc` | Del informe de estado |
| Posición de trabajo (WPos) | `position_wx/wy/wz/wa/wb/wc` | Del informe de estado |
| Desplazamiento de coordenadas de trabajo (WCO) | `wco_x/y/z/a/b/c` | Del informe de estado |
| Velocidades | `feed_rate`, `spindle_speed`, `rapid_rate` | Velocidades en tiempo real |
| Anulaciones | `feed_override`, `rapid_override`, `spindle_override` | Valores porcentuales |
| Estado de la máquina | `pin_states`, `accessory_states`, `homed_state`, `tool_length_ref` | Estados de pines/accesorios en tiempo real |
| Búfer del planificador | `buffer_blocks`, `buffer_bytes` | Capacidad de planificación disponible |
| Estado del analizador | `parser_state`, `current_unit` | Estado modal de `$G`; `current_unit`: `"0"`=mm, `"1"`=in |
| Trabajo | `job_status`, `job_progress`, `job_duration`, `job_filename`, `job_total_lines`, `job_current_line` | Progreso de la transmisión de GCode |
| Varios | `axis_count`, `axis_names`, `probe_status`, `last_error_status`, `message_history` | Configuración de los ejes, resultado de la sonda, historial de errores |
| Información del firmware | `fw_version`, `board_name`, `fw_has_sd`, `fw_has_mpg` | Se rellenan desde `$I` / la secuencia de bienvenida al inicio |

### 5.3 Valores específicos de cada destino (`esp3d_target_values_defs.inc`)

Cada destino de firmware aporta su propio archivo `.inc` en `main/target/cnc/<fw>/`.

#### grbl / grblHAL

| Índice | Descripción |
|-------|-------------|
| `firmware_file_entry` | Entrada de archivo actual durante el listado de archivos del firmware |
| `planner_blocks` | Profundidad del búfer del planificador (el formato difiere entre grbl y grblHAL) |
| `homing_cycle_x/y/z/a/b/c` | Indicador de capacidad de ciclo de homing por eje |
| `homing_single_x/y/z/a/b/c` | Indicador de compatibilidad con el homing de un solo eje por eje |

#### FluidNC / none

`main/target/cnc/fluidnc/` y `main/target/none/` aportan sus propios valores específicos de destino mediante el mismo mecanismo `.inc`.

---

## 6. Ciclo de vida

```mermaid
stateDiagram-v2
    [*] --> Constructed : ESP3DValues() - inicialización del mutex
    Constructed --> Initialized : initialize()
    note right of Initialized
        Asigna:
          _runtime_values[]
          _buffer_pool (una única malloc)
          _subscriber_pool[]
          _first_subscriber[]
        Establece todos los valores a initial_value
    end note
    Initialized --> Running : handle() se llama en cada tick de LVGL
    Running --> Running : set_value() / subscribe() / unsubscribe()
    Running --> Cleared : clear() - restablece todos los valores a initial_value
    Cleared --> Running : se reanuda normalmente
    Running --> Destroyed : ~ESP3DValues()
    note right of Destroyed
        unsubscribe_all()
        free(_buffer_pool)
        free(_runtime_values)
        free(_subscriber_pool)
        free(_first_subscriber)
        pthread_mutex_destroy()
    end note
    Destroyed --> [*]
```

## 7. Operaciones principales

### `initialize()`

Debe llamarse una vez antes que cualquier otro método. Reserva los cuatro bloques del heap (matriz de valores en tiempo de ejecución, grupo de búferes, grupo de suscriptores, matriz de índices del primer suscriptor), inicializa todos los valores a partir de las definiciones de Flash y restablece la cola de actualizaciones.

### `handle()`

Se llama desde la tarea de LVGL en cada tick (mediante `UIManager` / `tft_ui_task`). Vacía la cola circular de actualizaciones una entrada a la vez. Para cada entrada:

1. Adquiere el mutex
2. Desencola un `ESP3DValuesUpdate`
3. Escribe el nuevo valor en el grupo de búferes (solo si difiere del valor actual — **detección de cambios**; un valor sin cambios NO se notifica, excepto los valores de stream, véase más abajo)
4. Crea una copia instantánea de la lista enlazada de suscriptores en una matriz local de la pila
5. Libera el mutex
6. Invoca todos los callbacks copiados fuera del mutex

### `set_value(index, value, action)`

Es seguro para hilos; puede llamarse desde cualquier tarea de FreeRTOS. Adquiere el mutex, comprueba si el mismo índice ya tiene una entrada pendiente en la cola (en ese caso, la **sustituye** en el sitio en lugar de añadirla al final) y después la encola. Devuelve `false` si la cola está llena (30 entradas).

**Consecuencias para los suscriptores (riesgos):**
- Notificación solo de cambios: una máquina de estados que envía un comando y después espera un valor que *ya puede* tener (p. ej. `firmware_status == "IDLE"` tras `?`) nunca recibe el callback. Lea primero el valor actual con `get_value(index, buf, size)` (consulte la pantalla de sondeo `startProbeSequence()`).
- Agrupación: un valor intermedio breve (p. ej. `RUN` entre dos `IDLE`) puede ser sobrescrito en la cola antes de que se ejecute `handle()` y no llegar a verse nunca.

### Valores de flujo (`is_stream_value()`)

Los valores que llevan una actualización **por línea del firmware** (actualmente `firmware_file_entry`, entradas del listado de SD) se saltan ambos mecanismos: nunca se combinan con una entrada pendiente de la cola y se notifican incluso cuando son idénticos al valor anterior; de lo contrario, una ráfaga de líneas del listado conservaría solo la última y se perderían las líneas repetidas.

### Valores de disparo (`is_trigger_value()`)

Los valores que se usan solo como **disparador de notificación** (actualmente `message_history` y `local_message_history`: el valor es el texto del último mensaje y los suscriptores vuelven a leer todo el historial desde su proveedor) se saltan únicamente la detección de cambios: se notifican incluso cuando son idénticos al valor anterior (el mismo mensaje del firmware recibido dos veces sigue siendo una nueva entrada del historial; de lo contrario, la lista de la pantalla de estado del firmware no se actualizaría), pero sí se combinan en la cola (una actualización cubre cualquier número de entradas nuevas).

### `set_value_wait(index, value, max_wait_ms = 500, action)`

Igual que `set_value()`, pero cuando la cola está llena espera en pasos de 10 ms (1 tick con `FREERTOS_HZ=100`) hasta `max_wait_ms` a que `handle()` la vacíe, en lugar de descartar la actualización (una ráfaga del listado a 115200 baudios, ~3 ms por línea, puede ir más rápido que el bucle de la interfaz, que vacía la cola como máximo cada ~100 ms). Lo usan los controladores de gcode de FluidNC / grblHAL para `firmware_file_entry`. **No se debe llamar desde la tarea que ejecuta `handle()`** (tarea de la interfaz): esperaría a sí misma hasta que se agote el tiempo de espera.

### `get_value(index)` _(antiguo — puntero no seguro)_

Devuelve un puntero directo al búfer interno activo. Es rápido, pero el contenido apuntado puede cambiar de forma concurrente. Es seguro solo cuando se llama desde la tarea de LVGL (la misma tarea que ejecuta `handle()`).

### `get_value(index, out_buffer, out_size)` _(copia segura)_

Adquiere el mutex, copia el valor actual en el búfer del llamante y después lo libera. Prefiera esta opción desde cualquier tarea distinta de la tarea de LVGL.

### `subscribe(index, callback)` / `unsubscribe(index, callback)`

Ambos son seguros para hilos. `subscribe` elimina los duplicados (devuelve `true` silenciosamente si el callback ya está registrado). `unsubscribe` recorre la lista enlazada del índice dado y libera el hueco del pool. `unsubscribe_all()` restablece todo el pool de forma atómica.

---

## 8. Flujo de actualización

```mermaid
sequenceDiagram
    participant T as Tarea de transporte<br/>(Core 0)
    participant V as ESP3DValues
    participant Q as Cola de actualización
    participant L as Tarea LVGL<br/>(Core 1)
    participant CB as Callback de pantalla

    T->>V: set_value(index, "1.234", Update)
    V->>V: bloquear mutex
    V->>Q: buscar índice duplicado
    alt duplicado encontrado
        V->>Q: reemplazar el valor en la entrada existente
    else no hay duplicado y la cola no está llena
        V->>Q: encolar un nuevo ESP3DValuesUpdate
    end
    V->>V: desbloquear mutex

    loop cada tick de LVGL
        L->>V: handle()
        V->>V: bloquear el mutex
        V->>Q: desencolar la siguiente actualización
        V->>V: comparar el nuevo valor con el actual
        alt el valor realmente cambió
            V->>V: strncpy al grupo de búferes
            V->>V: copiar la cadena de suscriptores en una matriz local
        end
        V->>V: desbloquear el mutex
        alt el valor realmente cambió
            loop para cada callback copiado
                V->>CB: callback(index, new_value, action)
                CB->>CB: actualizar el widget de LVGL<br/>(seguro - siempre en la tarea de LVGL)
            end
        end
    end
```

---

## 9. Modelo de suscripción

Cada índice de valor tiene su propia **lista enlazada simple intrusiva** de entradas `SubscriptionSlot`, todas procedentes de un pool plano compartido de 48 ranuras en total.

```mermaid
graph LR
    FS["_first_subscriber[pos_A]\n= ranura 3"]
    FS --> S3["Ranura 3\ncb: onPositionUpdate\nsig: 7"]
    S3 --> S7["Ranura 7\ncb: onJogUpdate\nsig: -1 (fin)"]

    FS2["_first_subscriber[pos_B]\n= ranura 1"]
    FS2 --> S1["Ranura 1\ncb: onStatusUpdate\nsig: -1 (fin)"]

    FREE["Ranuras libres\nin_use=false\nranuras 0, 2, 4, 5…"]
```

**Suscribirse:**

1. Buscar `pos = get_index_position(index)`
2. Recorrer la cadena en `_first_subscriber[pos]` para detectar duplicados
3. `allocate_slot()` — buscar la primera ranura con `in_use == false` en el pool
4. Establecer `callback`, insertar al inicio de la lista enlazada

**Cancelar suscripción:**

1. Recorrer la cadena para el índice dado
2. Parchear `prev.next_slot` alrededor de la ranura encontrada
3. `free_slot()` — marcar como no utilizada, limpiar el callback

**Patrón de instantánea antes de invocar** (en `handle()`):
La cadena de suscriptores se copia en una matriz local en la pila mientras se mantiene el mutex. A continuación se invocan los callbacks una vez liberado el mutex. Esto evita dos clases de errores:

- **Interbloqueo**: un callback que llame a `set_value()` de vuelta en `ESP3DValues` volvería a adquirir el mismo mutex no recursivo
- **ABA / invalidación del recorrido**: un callback que llame a `unsubscribe()` mientras la cadena se está recorriendo

---

## 10. Modelo de seguridad entre hilos

```mermaid
graph LR
    T0["Tareas del núcleo 0\nTransporte / Gestor de GCode"] -->|"set_value()\nadquiere el mutex"| MTX["pthread_mutex_t\n_mutex"]
    T1["Tarea LVGL del núcleo 1\nhandle() / get_value seguro"] -->|"handle() / get_value(seguro)\nadquiere el mutex"| MTX
    MTX --> SHARED["Pool de búferes\nCola de actualizaciones\nPool de suscriptores"]
```

| Incidencia | Mecanismo |
|---------|-----------|
| Carreras de escritura/lectura de la cola | `pthread_mutex_t` protege todas las operaciones de lectura/escritura de la cola |
| Carreras de escritura/lectura del búfer | El mutex se mantiene durante `strncpy` en `handle()` y el `get_value()` seguro |
| Reentrabilidad / interbloqueo del callback | La lista de suscriptores se copia en una instantánea **bajo** el mutex; los callbacks se ejecutan **fuera** de él |
| ABA de la lista de suscriptores durante la notificación | Se toma la instantánea antes de que se ejecuten los callbacks; sin recorrido en vivo durante la invocación |
| Seguridad de hilos de LVGL | `handle()` solo se llama desde la tarea de LVGL; por lo tanto, todos los callbacks se ejecutan en el Core 1 |

> ⚠️ **Regla crítica**: Llame a `handle()` exclusivamente desde la tarea de LVGL. Las actualizaciones de widgets de la interfaz desde los callbacks de suscripción son seguras precisamente porque se mantiene este invariante. Si se viola, provocará una corrupción de LVGL.

---

## 11. Mapa de integración de componentes

### Productores — escriben valores mediante `set_value()`

| Componente | Módulo de origen | Valores escritos |
|-----------|---------------|----------------|
| `ESP3DGCodeHandlerService` | [Integración con el firmware CNC](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | Todos los valores del sistema CNC + de destino (posiciones, estado, overrides, progreso del trabajo…) |
| `ESP3DSerialClient`, `ESP3DBTSerialClient`, `ESP3DBTBleClient`, `ESP3DSocketClient`, `ESP3DUsbSerialClient` | [Transportes de comunicación](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | `connection_status`, `server_status` |
| `ESP3DNetwork` | [Red y servicios web](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | `current_ip`, `connection_status` |
| `ESP3DUpdateService` | Almacenamiento y configuración | `update_progress`, `update_status` |
| `UIManager` | [Framework de la interfaz de usuario](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | `orientation`, `firmware_status`, `local_message_history` |

### Consumidores — se registran mediante `subscribe()` y reaccionan en los callbacks

| Pantalla / Componente | Valores suscritos | Propósito |
|--------------------|------------------|---------|
| `status_screen` | posiciones, overrides, estado del trabajo, avance/husillo, búfer del planificador, pines, conexión | Pantalla principal de estado de CNC |
| `jog_screen` | posiciones, conexión, pines, búfer del planificador, número de ejes | Pantalla de jogging y enclavamiento de seguridad |
| `probe_screen` | posiciones, conexión, estado del firmware, pines, estado de la sonda, número de ejes | Flujo de trabajo de sondeo |
| `firmware_status_screen` | `firmware_status`, `message_history` | Registro de mensajes sin procesar del firmware |
| `connection_status_screen` | `connection_status`, `socket_server_status` | Superposición del indicador de transporte/servidor |
| `files_screen` | `firmware_status`, `firmware_file_entry` | Listado de archivos desde el firmware |
| `update_screen` | `update_progress`, `update_status` | Barra de progreso de la actualización OTA/SD |
| `main_screen` | `connection_status` | Indicador de bloqueo de navegación |
| `information_screen` | `fw_version`, `board_name`, `axis_count`, `axis_names`, toda la información del sistema | Pantalla de información del firmware y de la máquina |
| `change_tool_screen` | `connection_status`, `firmware_status`, `parser_state` | Estado del flujo de trabajo de cambio de herramienta |
| `activity_monitoring` | `server_status` | Seguimiento del tiempo de espera de actividad |

### Llamado por `handle()`

`handle()` es invocado por `tft_ui_task` → `UIManager::handle()` en cada tick del temporizador de LVGL.  
Consulte [`esp3d_core.md`](esp3d_core.md) para ver el bucle completo de la tarea de la interfaz de usuario y la inicialización del sistema.

```mermaid
graph LR
    TICK["Tick de LVGL de FreeRTOS"] --> UI["UIManager::handle()"]
    UI --> VAL["esp3dXValues.handle()"]
    VAL --> CB["Callbacks de pantalla\nActualizaciones de widgets LVGL"]
```

## 12. Constantes de configuración

Definidas en `main/modules/values/esp3d_values.h`:

| Constante | Valor | Propósito |
|----------|-------|---------|
| `MAX_TOTAL_SUBSCRIBERS` | `48` | Plazas de suscripción totales compartidas entre **todos** los valores. Aumentado de 38 en a14: presupuesto = suscriptores permanentes (componentes de estado de conexión / firmware, alerta crítica, monitorización de actividad: unos 6) + la pantalla más grande viva al mismo tiempo (pantalla de jog CNC: 33 con la insignia / botón de WCS). Con 38 las suscripciones de la pantalla de jog fallaban y faltaban los botones de homing. Coste por plaza: 8 bytes de heap + 4 bytes de la pila de la tarea LVGL (`handle()` instantánea) |
| `MAX_VALUE_LENGTH` | `128` | Longitud máxima de cadena almacenada en búfer en la cola de actualización |
| `MAX_UPDATE_QUEUE_SIZE` | `30` | Capacidad de la cola circular para las actualizaciones pendientes |
| `INVALID_SLOT_INDEX` | `-1` | Centinela: fin de la lista enlazada / ningún suscriptor |

> **Orientación de dimensionamiento:**
>
> - Si `subscribe()` devuelve `false`, aumente `MAX_TOTAL_SUBSCRIBERS`.
> - Si los registros muestran "Update queue full", aumente `MAX_UPDATE_QUEUE_SIZE`.
> - Ambas constantes están dentro del rango de `uint8_t` / `int8_t`; manténgalas pequeñas para respetar las restricciones de heap del ESP32 y de tamaño de las estructuras.
> - `MAX_VALUE_LENGTH` (búfer de la cola) es independiente del `size` por valor en la tabla de definición; los valores de más de 128 bytes se truncarán en la cola aunque su definición permita más.

---

## 13. Documentación relacionada

| Documento | Relevancia |
|----------|-----------|
| [`esp3d_core.md`](esp3d_core.md) | Plataforma principal, `ESP3DX::begin()`, inicialización del sistema y tarea LVGL |
| [`connection_management.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | Cómo los transportes establecen `connection_status` y `server_status` |
| [`gcode_host_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | Cómo los manejadores de GCode analizan las respuestas del firmware y escriben valores CNC |
| [`gcode_host_streaming_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) | Máquina de estados que controla las actualizaciones de valores durante la transmisión de un trabajo |
| [`screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | Cómo las pantallas se suscriben a los valores y responden a los callbacks |
| [`screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) | Ciclo de vida de suscripción/desuscripción vinculado a la creación/destrucción de pantallas |
| [`esp3d_log.md`](esp3d_log.md) | Macros de registro (`esp3d_log`, `esp3d_log_e`) utilizadas en todo el módulo de valores |
