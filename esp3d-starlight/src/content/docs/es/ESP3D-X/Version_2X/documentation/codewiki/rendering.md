---
title: "Módulo de renderizado — Documentación para desarrolladores"
---

# Módulo de renderizado — Documentación para desarrolladores

> **Alcance:** `main/modules/rendering/` — sumidero interno del bus de mensajes que envía comandos al manejador GCode de la CNC
> **Última actualización:** 2026-09-03

---

## Descripción general

El módulo de renderizado es un **cliente de transporte** interno que conecta el bus de mensajes del firmware con el manejador GCode de la CNC activo. Sigue el mismo contrato `ESP3DClient` que todos los transportes de cable (serie, BT, socket, WebSocket), pero en lugar de reenviar datos a un dispositivo externo entrega los comandos localmente a `esp3dGcodeHandler`.

Es el punto de entrega final de los comandos que deben ejecutarse en el propio mando CNC: las actualizaciones de pantalla desencadenadas por respuestas GCode, los resultados del sondeo de estado y otras operaciones similares enviadas localmente.

---

## Posición en la arquitectura

```
ESP3DCommands / other clients
         │
         │  renderingClient.process(ESP3DMessage*)
         ▼
 ESP3DRenderingClient  ←── RX queue  (pthread_mutex protected)
         │
         │  FreeRTOS task  esp3d_rendering_rx_task  (10 ms poll)
         ▼
    esp3dGcodeHandler.processCommand(char*)
         │
         ▼
 Active CNC target  (FluidNC / grbl / grblHAL)
```

El cliente de renderizado se sitúa en la capa de **Communication Transports** junto a las demás implementaciones de `ESP3DClient`. A diferencia de ellas, no tiene ningún punto final físico ni de red: es un sumidero puro dentro del proceso.

---

## Estructura de archivos

```
main/modules/rendering/
├── esp3d_rendering_client.h    — class declaration, global extern
└── esp3d_rendering_client.cpp  — implementation, FreeRTOS task entry
```

---

## Componentes principales

### Clase `ESP3DRenderingClient`

**Archivo:** `main/modules/rendering/esp3d_rendering_client.h`

Hereda de `ESP3DClient` (vea [esp3d_core.md](esp3d_core.md), `main/core/includes/esp3d_client.h`), que proporciona las primitivas de la cola de mensajes RX/TX y el registro del mutex.

```cpp
class ESP3DRenderingClient : public ESP3DClient {
 public:
  bool    begin();
  void    handle();
  void    end();
  void    process(ESP3DMessage* msg);
  void    flush();       // deprecated — no-op
  bool    started();
 private:
  TaskHandle_t      _xHandle;
  bool              _started;
  SemaphoreHandle_t _xGuiSemaphore;
  pthread_mutex_t   _rx_mutex;
};

extern ESP3DRenderingClient renderingClient;
```

Se define una única instancia global, `renderingClient`, en el archivo `.cpp`. El resto del firmware envía los comandos a esta instancia llamando a `renderingClient.process(msg)`.

---

### Tarea `esp3d_rendering_rx_task`

**Archivo:** `main/modules/rendering/esp3d_rendering_client.cpp`

Punto de entrada de la tarea de FreeRTOS creada por `begin()`. Se ejecuta indefinidamente con un intervalo fijo de 10 ms y llama a `renderingClient.handle()` en cada ciclo.

```c
static void esp3d_rendering_rx_task(void *pvParameter) {
    while (1) {
        esp3d_hal::wait(10);
        renderingClient.handle();
    }
    vTaskDelete(NULL);  // never reached
}
```

Los parámetros de la tarea se toman de `tasks_def.h`:

| Constante | Función |
|---|---|
| `ESP3D_RENDERING_RX_TASK_SIZE` | Tamaño de la pila (bytes) |
| `ESP3D_RENDERING_TASK_PRIORITY` | Prioridad de FreeRTOS |
| `ESP3D_RENDERING_TASK_CORE` | Afinidad de núcleo de CPU (0 o 1) |

> **Restricción de LVGL:** LVGL se ejecuta exclusivamente en el núcleo 1. Compruebe que `ESP3D_RENDERING_TASK_CORE` no fija esta tarea al núcleo 1 salvo que esté coordinado explícitamente con el planificador de tareas de LVGL. Vea [screen_base_infrastructure.md](screen_base_infrastructure.md).

---

## Ciclo de vida

### `begin()`

1. Llama a `end()`, lo que garantiza un estado limpio incluso en caso de reentrada.
2. Llama a `setRxMaxSize(4096)`, que limita cada mensaje RX a 4 096 bytes.
3. Inicializa `_rx_mutex` (POSIX `pthread_mutex_t`) y lo registra en la clase base mediante `setRxMutex()`.
4. Crea `_xGuiSemaphore` (semáforo mutex de FreeRTOS), que serializa el envío de comandos en `handle()`.
5. Establece `_started = true`.
6. Crea la tarea `esp3d_rendering_rx_task` mediante `esp3d_task_create_pinned()`.
7. Llama a `flush()` (no hace nada).

Devuelve `true` si tiene éxito. Devuelve `false` y establece `_started = false` si la creación del mutex o de la tarea falla.

### `end()`

1. Si está iniciada: llama a `flush()` (no hace nada), limpia `_started`, vacía la cola RX con `clearRxQueue()`, espera 1 000 ms a que finalicen las operaciones en curso y después destruye `_rx_mutex`.
2. Elimina el identificador de la tarea de FreeRTOS mediante `vTaskDelete()` si está definido.

### `flush()`

Obsoleto. Actualmente no hace nada. Se mantiene para cumplir el contrato de la interfaz `ESP3DClient` que utilizan otros transportes.

---

## Flujo de mensajes

### `process(ESP3DMessage* msg)` — entrega entrante

`ESP3DCommands` o cualquier otro cliente lo llama para entregar un comando al cliente de renderizado.

1. **Ruta normal:** `addRxData(msg)` pone el mensaje en la cola. Fin.
2. **Recuperación con la cola llena:** si `addRxData` falla, `_started` es true y la cola no está vacía, el método saca de la cola y envía de inmediato los mensajes antiguos (`esp3dGcodeHandler.processCommand()` + `deleteMsg()`) hasta liberar bytes suficientes y después vuelve a intentar `addRxData`.
3. **Fallo:** si la recuperación falla o el cliente no está iniciado, el mensaje se elimina con `deleteMsg()` y se registra un error mediante `esp3d_log_e`.

Esta estrategia de recuperación prioriza entregar el mensaje nuevo por encima de mantener la contrapresión, lo que se ajusta al modelo de comandos en tiempo real del mando.

### `handle()` — envío (llamado desde la tarea, cada 10 ms)

1. Sale de inmediato si `_started` es false o la cola RX está vacía.
2. Toma `_xGuiSemaphore` (bloqueante, `portMAX_DELAY`).
3. Saca un mensaje de la cola con `popRx()`.
4. Llama a `esp3dGcodeHandler.processCommand((char*)msg->data)`.
5. Libera el mensaje con `deleteMsg(msg)`.
6. Devuelve `_xGuiSemaphore`.

Procesar **un mensaje por ciclo** es intencionado. Limita el presupuesto de CPU por ciclo y evita que el procesamiento de comandos prive de CPU a otras tareas. No procese varios mensajes por lotes en una misma llamada a `handle()` sin reevaluar el presupuesto de prioridad de la tarea.

---

## Seguridad de hilos

Se utilizan dos primitivas de bloqueo distintas para ámbitos diferentes:

| Primitiva | Protege | Notas |
|---|---|---|
| `pthread_mutex_t _rx_mutex` | Encolar / desencolar en la cola RX | Registrado en la clase base `ESP3DClient` mediante `setRxMutex()` |
| `SemaphoreHandle_t _xGuiSemaphore` | La llamada a `esp3dGcodeHandler.processCommand()` en `handle()` | Evita el envío reentrante |

El semáforo se toma siempre *después* de sacar un mensaje de la cola (protegida por el mutex), por lo que las dos primitivas no pueden bloquearse mutuamente: el mutex RX se libera antes de adquirir el semáforo.

---

## Dependencias

| Dependencia | Símbolo | Definido en |
|---|---|---|
| `ESP3DClient` (clase base) | `addRxData`, `popRx`, `getRxMsgsCount`, `setRxMaxSize`, `setRxMutex`, `clearRxQueue`, `deleteMsg` | [esp3d_core.md](esp3d_core.md) — `main/core/includes/esp3d_client.h` |
| `esp3dGcodeHandler` | `processCommand(char*)` | [cnc_fluidnc.md](cnc_fluidnc.md) / [cnc_grbl.md](cnc_grbl.md) / [cnc_grblhal.md](cnc_grblhal.md) — `main/target/cnc/*/esp3d_gcode_handler_service.h` |
| `esp3d_hal::wait()` | Retardo de tarea de 10 ms | [esp3d_core.md](esp3d_core.md) — `main/core/includes/esp3d_hal.h` |
| `esp3d_task_create_pinned` | Ayudante para crear tareas fijadas a un núcleo | `esp3d_task_create.h` |
| `ESP3DCommands` | Enruta los mensajes a este cliente | [esp3d_commands.md](esp3d_commands.md) — `main/core/includes/esp3d_commands.h` |
| `esp3d_log` / `esp3d_log_e` / `esp3d_log_w` | Macros de registro estructuradas | [esp3d_log.md](esp3d_log.md) — `components/esp3d_log/` |
| FreeRTOS | `TaskHandle_t`, `xSemaphoreCreateMutex`, `xSemaphoreTake`, `xSemaphoreGive`, `vTaskDelete` | ESP-IDF |
| `pthread_mutex_t` | Mutex POSIX para la cola RX | Capa POSIX de ESP-IDF |

---

## Relación con otros transportes

Todos los transportes implementan `ESP3DClient`. El cliente de renderizado es el único que no tiene punto final externo:

| Transporte | Punto final externo | Documentación |
|---|---|---|
| `ESP3DSerialClient` | UART | [serial_client.md](serial_client.md) |
| `ESP3DBTSerialClient` | Bluetooth SPP | [bluetooth_serial.md](bluetooth_serial.md) |
| `ESP3DBTBleClient` | Bluetooth BLE GATT | [bluetooth_ble.md](bluetooth_ble.md) |
| `ESP3DUsbSerialClient` | USB OTG serie | [usb_serial.md](usb_serial.md) |
| `ESP3DSocketClient` | WiFi TCP | [socket_server.md](socket_server.md) |
| `ESP3DSocketServer` | WiFi TCP (servidor) | [socket_server.md](socket_server.md) |
| `ESP3DWebsocketClient` | WebSocket | [websocket_client.md](websocket_client.md) |
| **`ESP3DRenderingClient`** | **Manejador GCode local (dentro del proceso)** | **este archivo** |

Las reglas de exclusión en tiempo de compilación que determinan qué transportes pueden coexistir se aplican en `cmake/sanity_check.cmake` y están documentadas en `docs/features/feature_resource_matrix.md` del proyecto principal.

---

## Restricciones

- **Ninguna llamada a LVGL dentro de este módulo.** El cliente de renderizado envía los comandos al manejador GCode, no a la capa de interfaz. Cualquier interacción con LVGL derivada debe producirse dentro del manejador GCode y en el núcleo correcto.
- **Ninguna operación bloqueante en `handle()`** más allá de la espera del semáforo. El procesamiento pesado corresponde a la tarea del manejador GCode, no a esta.
- **Memoria:** los objetos `ESP3DMessage` se asignan en el montón. Mantenga las cargas útiles dentro del límite RX de 4 096 bytes. En compilaciones limitadas (modo Bluetooth, ~10 KB de montón libre) la presión de asignación es máxima. Vea `docs/guides/esp32_memory_constraints.md` del proyecto principal.
- **Un solo mensaje por ciclo** limita la carga por diseño. No cambie esto sin reevaluar la temporización de las tareas en todos los transportes activos.
