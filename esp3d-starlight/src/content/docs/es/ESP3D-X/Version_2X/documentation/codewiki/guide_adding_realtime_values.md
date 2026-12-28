---
title: "Añadir valores en tiempo real"
---

# Añadir valores en tiempo real
Archivos fuente relevantes

- [main/display/cnc/esp3d_system_translations_defs.inc](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/esp3d_system_translations_defs.inc)
- [main/display/cnc/screens/firmware_status_screen.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/firmware_status_screen.cpp)
- [main/display/cnc/screens/main_screen.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/main_screen.cpp)
- [main/display/cnc/screens/settings_list_screen.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/settings_list_screen.cpp)
- [main/display/esp3d_translations_defs.inc](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_defs.inc)
- [main/display/screens/polling_screen.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/polling_screen.cpp)
- [main/display/screens/screen_timeout_screen.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/screen_timeout_screen.cpp)
- [main/display/screens/update_screen.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/update_screen.cpp)
- [main/target/cnc/esp3d_system_values_defs.inc](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/esp3d_system_values_defs.inc)
- [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h)

Esta página explica cómo ampliar el sistema pub/sub de ESP3DValues para añadir nuevos flujos de datos en tiempo real que se propagan desde el manejador de G-code o los módulos de red hasta las pantallas de la interfaz. Esto es esencial para mostrar nueva información del firmware, estados de la máquina o datos de sensores en la interfaz del mando.

---

## Arquitectura del sistema

El sistema `ESP3DValues` ofrece una arquitectura pub/sub centralizada para distribuir datos en tiempo real desde varios servicios a múltiples componentes de la interfaz sin un acoplamiento estrecho. La instancia singleton `esp3dXValues` gestiona todos los estados globales. Los datos normalmente entran en el sistema mediante `set_value()` y salen mediante notificaciones de callback a los suscritos.

### Diagrama de flujo de datos

Título: "Flujo de propagación de valores en tiempo real"

```mermaid
flowchart LR
    subgraph subGraph4 ["Suscritos (pantallas)"]
        UPDATE_SCR["update_screen.cpp onUpdateValueChange"]
        FW_STATUS_SCR["firmware_status_screen.cpp onFirmwareStatusUpdate"]
        FW_COMP["FirmwareStatusComponent static_on_status_update"]
        MAIN_SCR["main_screen.cpp onConnectionStatusUpdate"]
    end
    subgraph subGraph3 ["API de suscripción"]
        SUBSCRIBE["subscribe(index, callback)"]
        UNSUBSCRIBE["unsubscribe(index, callback)"]
        GET_VALUE["get_value(index)"]
    end
    subgraph subGraph2 ["API de publicación"]
        SET_VALUE["set_value(index, value, action)"]
        NOTIFY["Notificar a todos los suscritos"]
    end
    subgraph subGraph1 ["Núcleo de ESP3DValues"]
        VALUES_MGR["esp3dXValues (instancia global)"]
        INDEX_ENUM["ESP3DValuesIndex (enum)"]
        STORAGE["Almacenamiento de valores (_buffer_pool)"]
        SUBSCRIBERS["Registro de suscripciones (_subscriber_pool)"]
    end
    subgraph subGraph0 ["Fuentes de datos"]
        GCODE_HANDLER["ESP3DGCodeHandlerService processStatus()"]
        NETWORK["ESP3DWebsocketClient onWebsocketEvent()"]
        UPDATE["update_screen.cpp updateCallbackWithDisplay()"]
    end
    GCODE_HANDLER --> SET_VALUE
    NETWORK --> SET_VALUE
    UPDATE --> SET_VALUE
    SET_VALUE --> VALUES_MGR
    VALUES_MGR --> STORAGE
    VALUES_MGR --> NOTIFY
    NOTIFY --> SUBSCRIBERS
    SUBSCRIBE --> SUBSCRIBERS
    UNSUBSCRIBE --> SUBSCRIBERS
    GET_VALUE --> STORAGE
    SUBSCRIBERS --> UPDATE_SCR
    SUBSCRIBERS --> FW_STATUS_SCR
    SUBSCRIBERS --> FW_COMP
    SUBSCRIBERS --> MAIN_SCR
```

Sources:

- Uso de `set_value` en la actualización: [main/display/screens/update_screen.cpp#58-71](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/update_screen.cpp#L58-L71)
- Uso de `subscribe` en main: [main/display/cnc/screens/main_screen.cpp#74-85](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/main_screen.cpp#L74-L85)
- Uso de `subscribe` en la pantalla de estado: [main/display/cnc/screens/firmware_status_screen.cpp#76-84](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/firmware_status_screen.cpp#L76-L84)

---

## Definición del índice de valores

Todos los valores en tiempo real se identifican mediante la enumeración `ESP3DValuesIndex`. Este sistema utiliza un patrón X-Macro para mantener la coherencia entre la enumeración y las definiciones estáticas almacenadas en la RAM/Flash.

### Archivos clave para las definiciones

1. `esp3d_system_values_defs.inc`: Contiene los valores globales del sistema, incluidas las cadenas de posición (`position_wx`), las anulaciones y los datos de gestión de trabajos [main/target/cnc/esp3d_system_values_defs.inc#1-110](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/esp3d_system_values_defs.inc#L1-L110)
2. `esp3d_target_values_defs.inc`: Contiene los valores específicos del firmware definidos por destino (p. ej., FluidNC frente a grblHAL).
3. `esp3d_values.h`: Declara dinámicamente la enumeración `ESP3DValuesIndex` utilizando los archivos include anteriores.

### Categorías de valores comunes

| Índice | Propósito | Ejemplo de suscriptor |
| --- | --- | --- |
| `server_status` | Estado de la conexión: 'C' (Conectado), 'T' (Conectando), '?' (Desconectado) | `onConnectionStatusUpdate` en `main_screen.cpp`[main/display/cnc/screens/main_screen.cpp#74-85](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/main_screen.cpp#L74-L85) |
| `firmware_status` | Estado de la máquina (Idle, Run, Hold, Alarm) | `firmware_status_screen.cpp`[main/display/cnc/screens/firmware_status_screen.cpp#76-86](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/firmware_status_screen.cpp#L76-L86) |
| `message_history` | Búfer para los mensajes MSG:ERR o MSG:INFO | `firmware_status_screen.cpp`[main/display/cnc/screens/firmware_status_screen.cpp#77](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/firmware_status_screen.cpp#L77-L77) |
| `update_progress` | Porcentaje de progreso de la grabación (0-100) | `update_screen.cpp`[main/display/screens/update_screen.cpp#138-149](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/update_screen.cpp#L138-L149) |

Sources:

- Contenido de `esp3d_system_values_defs.inc`: [main/target/cnc/esp3d_system_values_defs.inc#18-105](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/esp3d_system_values_defs.inc#L18-L105)
- Gestión del estado de conexión: [main/display/cnc/screens/main_screen.cpp#74-85](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/main_screen.cpp#L74-L85)
- Gestión del progreso de la actualización: [main/display/screens/update_screen.cpp#138-149](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/update_screen.cpp#L138-L149)

---

## Añadir un nuevo índice de valor

Para añadir un nuevo valor en tiempo real, siga estos pasos:

### 1. Actualice la inclusión de definiciones

Añada el nuevo valor a `esp3d_system_values_defs.inc` mediante la macro `ESP3D_VAL_DEF`. Debe especificar el tamaño del búfer (en bytes) necesario para contener la representación en cadena del valor.

```
// Format: ESP3D_VAL_DEF(name, type, size, initial_value)
ESP3D_VAL_DEF(probe_result, string_t, 32, "0.000")
```

*Referencia de las definiciones actuales:*[main/target/cnc/esp3d_system_values_defs.inc#102-106](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/esp3d_system_values_defs.inc#L102-L106)

### 2. Publicación del valor

Utilice el método `set_value` en la instancia global `esp3dXValues`.

Ejemplo en `update_screen.cpp`: El servicio de actualización llama de vuelta a la interfaz, que propaga el progreso al sistema global de valores: [main/display/screens/update_screen.cpp#62-63](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/update_screen.cpp#L62-L63)

```
esp3dXValues.set_value(ESP3DValuesIndex::update_progress, 
                        std::to_string(percent).c_str());
```

---

## Suscripción a valores en las pantallas

Las pantallas y los componentes de la interfaz se suscriben a las actualizaciones de valores para reaccionar en tiempo real.

### Mapeo de entidades de código: Ciclo de vida de la suscripción

Título: "Ciclo de vida de la suscripción en GenericScreen"

```mermaid
sequenceDiagram
    participant SCR as firmwareStatusScreen
    participant VAL as esp3dXValues
    participant LVGL as lv_label_t
    Note over SCR: Creación de la pantalla
    SCR->>VAL: subscribe(ESP3DValuesIndex::firmware_status | onFirmwareStatusUpdate)
    VAL-->>SCR: return true (registrado)
    Note over SCR: El controlador recibe el estado
    VAL->>SCR: onFirmwareStatusUpdate(index | value | Update)
    SCR->>LVGL: lv_label_set_text(title_label_ | value)
    Note over SCR: Destrucción de la pantalla
    SCR->>VAL: unsubscribe(ESP3DValuesIndex::firmware_status | onFirmwareStatusUpdate)
    VAL-->>SCR: return true (eliminado)
```

Fuentes:

- Suscripción de la pantalla de estado: [main/display/cnc/screens/firmware_status_screen.cpp#76-86](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/firmware_status_screen.cpp#L76-L86)
- Suscripción de la pantalla principal: [main/display/cnc/screens/main_screen.cpp#74-85](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/main_screen.cpp#L74-L85)

### Patrón de implementación

1. Definir un callback: la firma del callback debe ser `bool(ESP3DValuesIndex, const char *, ESP3DValuesCbAction)`.
2. Filtrar las acciones: compruebe siempre si `action == ESP3DValuesCbAction::Update`[main/display/screens/update_screen.cpp#131-133](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/update_screen.cpp#L131-L133)
3. Actualizar objetos de LVGL: asegúrese de verificar la validez del objeto con `lv_obj_is_valid()` antes de actualizar los elementos de la interfaz [main/display/screens/update_screen.cpp#140-141](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/update_screen.cpp#L140-L141)
4. Cancelar la suscripción: en `prepareForDestruction()`, elimine la suscripción para evitar que el sistema llame a un puntero de una pantalla destruida.

---

## Buenas prácticas

| Requisito | Detalle de implementación |
| --- | --- |
| Cancelar la suscripción | Debe llamarse en `prepareForDestruction` tanto para los valores del sistema como para los del destino [main/display/cnc/screens/main_screen.cpp#56-59](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/main_screen.cpp#L56-L59) |
| Sincronización inicial | Tras suscribirse, el callback no se dispara automáticamente. Puede que necesite llamar a `get_value(index)` para establecer el estado inicial de la interfaz. |
| Seguridad del heap | Evite lógica compleja dentro del callback; limite a actualizar etiquetas, estilos o iconos. |
| Valor de retorno | Devuelva `true` para mantener la suscripción. Si se devuelve `false`, `esp3dXValues` eliminará automáticamente al suscrito. |

Fuentes:

- Uso de la guarda de destrucción: [main/display/screens/polling_screen.cpp#103-106](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/polling_screen.cpp#L103-L106)
- Lógica de retorno del callback: [main/display/screens/update_screen.cpp#162](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/update_screen.cpp#L162-L162)
- Patrón de actualización de la interfaz: [main/display/cnc/screens/firmware_status_screen.cpp#76-86](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/firmware_status_screen.cpp#L76-L86)
