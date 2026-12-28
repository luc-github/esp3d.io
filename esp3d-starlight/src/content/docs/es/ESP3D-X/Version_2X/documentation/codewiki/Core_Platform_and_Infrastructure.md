---
title: "Plataforma principal e infraestructura"
---

# Plataforma principal e infraestructura

## Propósito

`Core_Platform_&_Infrastructure` es la capa fundamental del firmware del mando CNC ESP3D-X. Es responsable de todo el ciclo de vida del firmware, desde el punto de entrada `app_main` de ESP-IDF hasta la inicialización de todos los subsistemas, y proporciona los servicios compartidos de los que dependen todos los demás módulos: ajustes persistentes, el bus de mensajes entre módulos, el despachador de comandos `[ESPxxx]`, un sistema observable de estado en tiempo de ejecución, un subsistema de registro estructurado con backends intercambiables, un servicio de traducción multiidioma y un sistema centralizado de seguimiento de la actividad del usuario. Todos los demás módulos (UI, integración con CNC, red, transportes) se construyen sobre los servicios definidos aquí.

---

## Arquitectura

### Composición de módulos

```mermaid
graph TB
    subgraph CPI["Plataforma principal e infraestructura"]
        direction TB
        EP["entry_point\nmain/main.cpp\napp_main()"]
        CORE["esp3d_core\nmain/core/\nESP3DX · Ajustes · Mensajes\nComandos · HAL · utilidades LVGL"]
        CMD["esp3d_commands\nmain/core/commands/\nManejadores ESP0…ESP950"]
        LOG["esp3d_log\ncomponents/esp3d_log/\nMacros · Backends · Hooks"]
        VAL["values\nmain/modules/values/\nBus observable ESP3DValues"]
        ACT["esp3d_activity_manager\ncomponents/esp3d_activity_manager/\nDetección de entrada · Tiempos de espera de inactividad"]
        TRANS["translations\nmain/modules/translations/\nESP3DTranslationService\nFormato blob LNG1"]
    end

    EP --> CORE
    CORE --> CMD
    CORE --> LOG
    CORE --> VAL
    CORE --> TRANS
    ACT --> VAL
    CMD --> VAL
    CMD --> CORE
```

### Secuencia de inicialización

```mermaid
sequenceDiagram
    participant IDF as ESP-IDF Runtime
    participant EP  as app_main()
    participant X   as ESP3DX::begin()
    participant NVS as nvs_flash
    participant BSP as board_init()
    participant SET as ESP3DSettings
    participant LOG as esp3d_log_init()
    participant VAL as ESP3DValues
    participant TR  as ESP3DTranslationService
    participant UI  as ESP3DXUi (tarea LVGL núcleo 1)
    participant STR as ESP3DXStream
    participant NET as ESP3DXNetwork

    IDF->>EP: app_main() [núcleo 0]
    EP->>X: ESP3DX::begin()
    X->>LOG: esp3d_log_init()
    X->>NVS: nvs_flash_init()
    X->>BSP: board_init() - pantalla, táctil, tick de LVGL
    X->>SET: validar el esquema de NVS / reset() si es necesario
    X->>VAL: initialize() - asignar el grupo de búferes
    X->>TR: begin() - fijar el blob LNG1 desde la partición
    X->>UI: begin() - crear tft_ui_task en el núcleo 1
    X->>STR: begin() - canal de GCode
    X->>NET: begin() - WiFi o BT networkTask
```

### Distribución de tareas de FreeRTOS tras el arranque

```mermaid
graph LR
    subgraph "Núcleo 0"
        NET["networkTask\nESP3DXNetwork"]
        STR["streamTask\nESP3DXStream"]
        SER["esp3d_serial_rx_task"]
    end
    subgraph "Núcleo 1"
        UI["tft_ui_task\nLVGL handler"]
    end
    subgraph Servicios compartidos
        VAL2["ESP3DValues\n(observable, mutex-protected)"]
        SET2["ESP3DSettings\n(NVS)"]
        LOG2["esp3d_log\n(mutex-protected)"]
    end
    NET <--> VAL2
    STR <--> VAL2
    UI  <--> VAL2
    NET <--> SET2
    UI  <--> SET2
```

### Flujo de datos del bus de mensajes

```mermaid
flowchart TD
    SERIAL["Tarea RX de serie"] -->|ESP3DMessage| CMD2["ESP3DCommands\nprocess()"]
    BT["Tarea RX de BT"]         -->|ESP3DMessage| CMD2
    HTTP["Manejador HTTP"]      -->|ESP3DMessage| CMD2
    CMD2 -->|"[ESPxxx] → ejecutar"| HANDLER["Manejador ESPxxx"]
    CMD2 -->|"GCode → reenviar"| GCODE["Host de GCode"]
    HANDLER -->|"dispatch() normal"| TXQ["Cola TX de destino (final)"]
    HANDLER -->|"dispatch() alto"| TXF["Cola TX de destino (frente)"]
    TXQ --> TX["Transporte TX"]
    TXF --> TX
```

### Flujo de actualización de valores observables

```mermaid
sequenceDiagram
    participant T as Tarea de transporte (núcleo 0)
    participant V as ESP3DValues
    participant Q as Cola de actualización (30 ranuras)
    participant L as Tarea LVGL (núcleo 1)
    participant CB as Callback de pantalla

    T->>V: set_value(index, "1.234", Update)
    V->>Q: encolar (o reemplazar el duplicado)
    loop en cada tick de LVGL
        L->>V: handle()
        V->>Q: desencolar → escribir en el búfer
        V->>V: instantánea de la lista de suscriptores
        V->>CB: invocar callbacks (fuera del mutex)
        CB->>CB: actualizar el widget de LVGL (seguro en el núcleo 1)
    end
```

---

## Referencia de submódulos

| Submódulo | Ruta | Rol |
|---|---|---|
| `entry_point` | `main/main.cpp` | Puente `app_main` ligero → `ESP3DX::begin()` |
| `esp3d_core` | `main/core/` | `ESP3DX`, `ESP3DSettings`, `ESP3DJsonSettings`, `ESP3DClient`/`ESP3DMessage`, `ESP3DCommands`, `esp3d_hal`, utilidades de instantánea de LVGL, historial de mensajes del sistema, utilidades de cadenas |
| `esp3d_commands` | `main/core/commands/` | Implementaciones de los manejadores de `[ESP0]`–`[ESP950]` |
| `esp3d_log` | `components/esp3d_log/` | Macros con filtro de severidad (`esp3d_log`, `_d`, `_w`, `_e`), salida serializada por mutex, 5 backends enchufables, API de hooks en tiempo de ejecución |
| `values` | `main/modules/values/` | Bus pub/sub `ESP3DValues` — pool de bloque único, cola circular de actualizaciones, listas enlazadas de suscriptores, todos los callbacks en el Core 1 |
| `esp3d_activity_manager` | `components/esp3d_activity_manager/` | Agregación de entradas del BSP → tiempo de espera de inactividad → atenuado/despertar de la retroiluminación, supresión del primer toque |
| `translations` | `main/modules/translations/` | `ESP3DTranslationService` — búsqueda binaria del blob LNG1 en la flash mapeada en memoria, respaldo en `.rodata` en inglés, actualización del paquete de idiomas en la SD |

---

## Restricciones clave

| Restricción | Detalle |
|---|---|
| LVGL se ejecuta **solo en el Core 1** | Nunca se deben llamar a las API de LVGL desde tareas o ISRs del Core 0 |
| `ESP3DValues::handle()` se llama desde la tarea de LVGL | Todos los callbacks de suscriptores son, por tanto, seguros para la UI |
| Las macros de log se compilan a cero con `ESP3D_LOG=0` | Envolverlas siempre en `{}` para evitar un `if` colgante cuando el log se elimina |
| Las escrituras en NVS están serializadas por un mutex | No recursivos; nunca llamar a `write` desde dentro de un callback de lectura |
| Asignación de bloque único en el pool de búferes | Minimiza la fragmentación del heap con ~10 KB de heap disponible (modo BT) |
| Prohibido usar `std::string` en rutas críticas | Usar `snprintf` en búferes fijos; proteger cualquier `std::string` con `try/catch(std::bad_alloc)` |

---

## Referencias de documentación

| Documento | Contenido |
|---|---|
| `docs/guides/esp32_memory_constraints.md` | Guía práctica de fragmentación del heap; presupuestos de RAM en el peor caso por configuración |
| `docs/guides/esp3d_log_guide.md` | Niveles de las macros de log, selección de backend, registro de hooks en tiempo de ejecución |
| `docs/architecture/connection_management.md` | Cómo los transportes establecen los valores observables `connection_status` y `server_status` |
| `docs/architecture/gcode_host_architecture.md` | Cómo los manejadores de GCode escriben los valores de CNC en `ESP3DValues` |
| `docs/architecture/screens_architecture.md` | Cómo las pantallas de la UI se suscriben a los valores y responden mediante callbacks |
| `docs/ui_resources/development.md` | Formato de la partición `ui_resources`; canal de blobs de fuentes/imágenes/idiomas |
| `docs/features/feature_resource_matrix.md` | Matriz de compatibilidad de feature flags; reglas de exclusión mutua |
| `cmake/sanity_check.cmake` | Aplicación en tiempo de compilación de las restricciones de feature flags |

## Documentos de diseño (repositorio)

- [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)
- [esp3d_log_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md)
