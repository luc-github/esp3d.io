---
title: "logging_backends — Implementaciones de backends de salida de log"
---

# logging_backends — Implementaciones de backends de salida de log

Este módulo contiene los cinco backends de salida de log dependientes de la aplicación para el subsistema `esp3d_log`: tarjeta SD, UART secundario, Telnet, WebSocket y USB CDC (nuevo en a14). Para la descripción general completa del sistema (macros, filtrado por nivel, formato, hooks, configuración de la compilación), consulte [esp3d_log.md](esp3d_log.md).

---

## Contexto

El componente `esp3d_log` (`components/esp3d_log/`) se mantiene sin dependencias para poder incluirse en cualquier compilación. Los backends que dependen de servicios de nivel de aplicación (sistema de archivos, red, controlador UART) no pueden encontrarse dentro de ese componente. Están aquí — un subdirectorio por backend bajo `main/modules/log/` — y se compilan condicionalmente mediante `main/CMakeLists.txt` cuando se selecciona el valor correspondiente de `ESP3D_LOG_BACKEND`.

```
main/modules/log/
├── sd/
│   └── esp3d_log_sd_backend.cpp        # Backend 1: SD card
├── uart2/
│   └── esp3d_log_uart2_backend.cpp     # Backend 2: secondary UART
├── telnet/
│   └── esp3d_log_telnet_backend.cpp    # Backend 3: reuses esp3dSocketServer
├── websocket/
│   └── esp3d_log_websocket_backend.cpp # Backend 4: reuses esp3dWsServerDataService
└── usb_cdc/
    └── esp3d_log_usb_cdc_backend.cpp   # Backend 5: native USB CDC #1
```

El backend serie sin dependencias (valor 0) se encuentra dentro del componente en `components/esp3d_log/backends/esp3d_log_serial.c` y siempre está disponible.

---

## Interfaz compartida

Cada backend implementa la misma estructura de cuatro funciones definida en `components/esp3d_log/esp3d_log_backend.h`:

```c
typedef struct {
    void (*init)(void);                       // called once from esp3d_log_init()
    void (*write)(const char *data, int len); // called per formatted line
    void (*flush)(void);                      // called after each write()
    void (*deinit)(void);                     // release resources
} esp3d_log_backend_t;

// Each backend source file provides exactly one of these:
const esp3d_log_backend_t *esp3d_log_get_backend(void);
```

El despachador central (`esp3d_log_output()` en `esp3d_log.c`) llama a `backend->write()` para cada línea formateada y, a continuación, llama a `backend->flush()` de inmediato. El puntero `data` que se pasa a `write()` es un búfer estático válido solo durante la duración de esa llamada: los backends deben consumirlo de forma sincrónica o copiarlo.

### Guarda de compilación

Los cinco backends están condicionados a la misma condición que utiliza el núcleo:

```cpp
#if ESP3D_LOG || ESP3D_X_BENCHMARK
// ... implementation ...
#endif
```

Por lo tanto, los backends participan en las compilaciones de benchmark (`ESP3D_X_BENCHMARK`) incluso cuando el log general está desactivado.

---

## Principios de diseño compartidos

Los cinco backends siguen las mismas restricciones:

| Principio | Justificación |
|---|---|
| **Nunca bloquear la tarea que llama** | `write()` puede llamarse desde la tarea de LVGL en el núcleo 1. Cualquier bloqueo allí retrasa el renderizado de la interfaz. |
| **Mejor esfuerzo / descarte cuando está ocupado** | Reintentar o esperar en `write()` convertiría una llamada de log en un evento de control de flujo que puede detener tareas en tiempo real. Los backends de SD y USB CDC almacenan las líneas en un búfer de flujo estático de RAM que drena su propia tarea de baja prioridad, y descartan (y cuentan) las líneas cuando está lleno. |
| **Sin asignación en el heap** | Solo inicializadores estáticos, búferes y tareas estáticas, y estado local en la pila; nada de `malloc()` dentro de `write()`. |
| **Guarda de reentrabilidad donde sea necesario** | Algunos backends pasan por servicios que internamente llaman a `esp3d_log_*`, lo que crea una ruta de reentrada a través de `esp3d_log_output()`. Un `volatile bool s_in_write` evita la recursión infinita. |
| **`flush()` sin efecto salvo el serie** | SD y USB CDC son asíncronos (su tarea de escritura hace el vaciado). UART2 y WebSocket tendrían que bloquearse hasta que el hardware drene. Solo el backend serie hace el vaciado (`fflush(stdout)`). |

---

## Backend 1 — Tarjeta SD

**Archivo:** `main/modules/log/sd/esp3d_log_sd_backend.cpp`
**Requiere:** `SD_CARD_SERVICE=ON` (impuesto por `cmake/sanity_check.cmake`)
**Dependencia:** `ESP3DSd` a través de `filesystem/esp3d_sd.h`, búfer de flujo estático y tarea de FreeRTOS

Reescrito en a14 en torno a una regla de [esp3d_log_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md): un cliente de log es un observador; nunca debe perturbar al sistema observado.

```mermaid
sequenceDiagram
    participant Task as Tarea de log
    participant W as sd_log_write()
    participant BUF as Búfer de flujo (4 KB, estático)
    participant WT as Tarea sd_log (núcleo 0, idle+1)
    participant SD as ESP3DSd

    Task->>W: write(line, len) bajo el mutex de esp3d_log_output()
    alt no hay espacio suficiente para la línea completa
        W->>W: s_dropped++ (línea descartada)
    else
        W->>BUF: xStreamBufferSend(line, 0 timeout)
    end
    loop cada 200 ms (o cuando llegan datos)
        WT->>BUF: recibir hasta 512 B
        alt SD no montada o accessFS() ocupado
            WT->>WT: conservar el fragmento, reintentar más tarde
        else SD disponible
            WT->>SD: open("/esp3dlog.txt", "a")
            WT->>SD: marcador de arranque (primer vaciado) o "log continuado" (tras una rotación)
            WT->>SD: escribir el fragmento + hasta 8 fragmentos más
            WT->>SD: "[log] N line(s) dropped" si hay alguna, al final de una línea
            WT->>SD: close, rotar si > 1 MB, releaseFS()
        end
    end
```

### Behaviour

- **`write()` nunca bloquea y nunca toca la SD.** Copia la línea completa en un búfer de flujo estático de 4 KB en RAM (`SD_LOG_BUF_SIZE`), o la descarta y la cuenta cuando el búfer está lleno (línea completa o nada: una línea parcial corrompería el archivo). Pierde el observador, nunca el sistema.
- **Una tarea de escritura dedicada vacía el búfer** (`sd_log`, pila estática de 4 KB, prioridad `tskIDLE_PRIORITY + 1`, fijada al núcleo 0, fuera del núcleo de LVGL). Se despierta cada 200 ms (`SD_LOG_FLUSH_MS`) y escribe en bloques de 512 bytes: una apertura / anexado / cierre por vaciado, no por línea, limitado a 8 bloques adicionales (`SD_LOG_MAX_CHUNKS_PER_FLUSH`) para que la SD quede retenida poco tiempo para los demás usuarios de la SD. Las tareas que registran (RX serie, host gcode, LVGL) nunca esperan a la E/S de la SD.
- **Las líneas de arranque se conservan.** Las líneas registradas antes de que la SD se monte permanecen en el búfer (hasta su tamaño) y se escriben en cuanto la SD esté disponible.
- **Marcador de arranque.** El archivo acumula arranques (modo de anexado): el primer vaciado escribe `===== boot (reset reason: <reason>) =====` (`esp3d_hal::resetReason()`). Tras una rotación, el nuevo archivo comienza con `===== log continued (boot reset reason: <reason>) =====`.
- **Las líneas descartadas se informan** como `[log] N line(s) dropped (log buffer full)`, solo cuando los datos escritos hasta el momento terminan una línea, para que el aviso nunca caiga en medio de una línea.
- **Rotación en lugar de truncado.** Al superar `SD_LOG_MAX_SIZE` (1 MB), `/esp3dlog.txt` se renombra a `/esp3dlog.old.txt` (el archivo anterior se reemplaza) y comienza un archivo nuevo.
- **SD compartida.** El escritor toma la SD solo durante los pocos ms de un vaciado, y simplemente lo reintenta más tarde cuando `accessFS()` indica que está ocupada (trabajo en curso, MCU con SD compartida).
- **`flush()` no realiza ninguna operación** (asíncrono por diseño). `init()` crea el búfer de flujo y la tarea, con todo asignado estáticamente (backend solo de depuración). Si el búfer no se puede crear, cada `write()` se descarta.
- **Escritor único / lector único**, como exigen los búferes de flujo de FreeRTOS: `write()` siempre se llama bajo el mutex `esp3d_log_output()`, y la tarea escritora es el único lector.

### Consequence

Durante un trabajo activo o mientras la SD pertenezca a otro, las líneas esperan en el búfer en lugar de perderse, siempre que quepan en 4 KB. Consulte [`shared_sd_mechanism_V2.md`](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md) para conocer el modelo de arbitraje de la SD.

---

## Backend 2 — UART secundario

**Archivo:** `main/modules/log/uart2/esp3d_log_uart2_backend.cpp` **Requiere:** El `board_config.h` de la placa debe definir tres macros (ver más abajo). **Ninguna placa de este repositorio las define actualmente.** **Dependencia:** ESP-IDF `driver/uart.h`, `driver/gpio.h`

### Defines de placa requeridos

```c
// Must be a UART port genuinely separate from UART_PORT_IDX (the CNC serial link).
#define ESP3D_LOG_UART_PORT_IDX   UART_NUM_1    // e.g. UART_NUM_1 or UART_NUM_2
#define ESP3D_LOG_UART_TX_PIN     GPIO_NUM_xx
#define ESP3D_LOG_UART_RX_PIN     GPIO_NUM_xx
// Optional — defaults to 115200 if omitted:
#define ESP3D_LOG_UART_BAUD_RATE_BPS  115200
```

Si falta alguno de los tres primeros, se activa un `#error` en tiempo de compilación con un mensaje explicativo. No hay alternativa silenciosa. Reutilizar de forma silenciosa los pines del UART principal corrompería la comunicación CNC.

### Comportamiento

- **`init()`** instala el controlador UART con:
  - Búfer circular de TX: 512 bytes (drenado por la ISR — `write()` copia los datos y devuelve de inmediato)
  - Búfer circular de RX: 256 bytes (lo exige la API del controlador de ESP-IDF; nunca se lee — este es un canal de log unidireccional)
  - Si alguna llamada de inicialización de ESP-IDF falla, `s_initialized` permanece en `false` y todas las llamadas `write()` posteriores no hacen nada.
- **`write()`** llama a `uart_write_bytes()`. Es seguro desde cualquier tarea, incluida LVGL.
- **`flush()`** no hace nada — bloquearse en `uart_wait_tx_done()` detendría la tarea que llama.
- **`deinit()`** llama a `uart_driver_delete()` para liberar el puerto.

### Pruebas

Como ninguna placa define hoy los pines necesarios, verificar que el backend compila requiere añadir temporalmente las tres definiciones al `board_config.h` de una placa con valores arbitrarios de `GPIO_NUM_*`, compilar y después revertirlo.

---

## Backend 3 — Telnet

**Archivo:** `main/modules/log/telnet/esp3d_log_telnet_backend.cpp`  
**Requiere:** `SOCKET_SERVER_SERVICE=ON` (impuesto por `cmake/sanity_check.cmake`)  
**Dependencia:** `ESP3DSocketServer` a través de `socket_server/esp3d_socket_server.h`, `ESP3DClient` a través de `esp3d_client.h`

```mermaid
sequenceDiagram
    participant Task
    participant Backend as telnet_log_write()
    participant Server as esp3dSocketServer

    Task->>Backend: write(line, len)
    alt s_in_write == true
        Backend-->>Task: (guarda de reentrabilidad - descarte)
    else
        Backend->>Server: isConnected()?
        alt no hay ningún cliente conectado
            Server-->>Backend: false
            Backend-->>Task: (descarte silencioso)
        else cliente conectado
            Server-->>Backend: true
            Backend->>Backend: s_in_write = true
            Backend->>Backend: ESP3DClient::newMsg(system, socket_server, data, len)
            Backend->>Server: process(msg)
            note over Server: solo encolar (protegido por mutex),<br>envío real en la tarea propia del socket server
            Backend->>Backend: s_in_write = false
        end
    end
```

### Comportamiento

- **Reutiliza `esp3dSocketServer`** en lugar de abrir un segundo servidor TCP. Una línea de log se convierte en un `ESP3DMessage` enrutado mediante `ESP3DClientType::socket_server`, la misma ruta que sigue cualquier otro texto destinado a un socket.
- **`process()` solo encola.** La escritura real en el socket se produce más tarde en la tarea propia del socket server (su ruta de envío directo está reservada a las respuestas de comandos, nunca a estas líneas de origen del sistema). Por lo tanto, `write()` puede llamarse de forma segura desde cualquier tarea, incluida LVGL.
- **Id de difusión (corrección de a14).** `ESP3DClient::newMsg()` marca `request_id` con una marca de tiempo, y el socket server solo envía un mensaje cuyo id sea 0 o coincida con el socket de un cliente, por lo que las líneas de log se descartaban. Ahora el backend establece `msg->request_id.id = 0` (difusión a todos los clientes conectados).
- **Sin dependencia del arranque temprano.** La guarda `isConnected()` devuelve false hasta que un cliente telnet se conecta realmente. El backend no hace nada antes de eso.
- **Guarda de reentrabilidad (`s_in_write`).** `ESP3DSocketServer::process()` llama a `esp3d_log_e()` cuando su cola de envío está llena. Sin la guarda, ese log de error reentraría en `telnet_log_write()` a través de `esp3d_log_output()`, recursando indefinidamente si la cola permanece llena.

### Restricción de compilación

`SOCKET_SERVER_SERVICE` y `SOCKET_CLIENT_SERVICE` (TCP CNC-over-WiFi) son mutuamente excluyentes. El backend Telnet no se puede usar con las variantes CNC-over-WiFi. Consulte [`feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) para ver la tabla de compatibilidad.

## Backend 4 — WebSocket

**Archivo:** `main/modules/log/websocket/esp3d_log_websocket_backend.cpp`  
**Requiere:** `WIFI_SERVICE=ON`, `WEB_SERVICES=ON` y `WS_SERVER_SERVICE=ON` juntos (impuesto por `cmake/sanity_check.cmake`)  
**Dependencia:** `ESP3DWsDataService` mediante `websocket_server/esp3d_ws_data_service.h`, `ESP3DClient` mediante `esp3d_client.h`

### Comportamiento

- **Reutiliza `esp3dWsServerDataService`** del mismo modo que el backend Telnet reutiliza `esp3dSocketServer`. Una línea de registro se convierte en un `ESP3DMessage` enrutado mediante `ESP3DClientType::websocket_server`.
- **Ruta de llamada: `process()` → `BroadcastTxt()` → `pushMsgTxt()` → `httpd_ws_send_frame_async()`.** La última llamada es la API `httpd` de ESP-IDF, diseñada para invocarse de forma segura desde cualquier tarea: encola la trama en el worker propio del servidor httpd. `write()` es seguro desde cualquier tarea, incluida LVGL.
- **Sin dependencia del arranque temprano.** La guarda `isConnected()` devuelve false hasta que se conecta un cliente WS.
- **Id de difusión (corrección a14).** Igual que en Telnet, `msg->request_id.id = 0`: un id distinto de cero hacía que `process()` enviara el mensaje a ese socket (inexistente). Con autenticación, los datos de difusión solo van a los sockets `/wsdata` autorizados (consulte [websocket_server.md](websocket_server.md)); `process()` nunca llama al servicio de autenticación, por lo que la tarea de registro no puede entrar en interbloqueo por él.
- **Guardia de reentrada (`s_in_write`), más estricta que la de Telnet.** `process()` llama a `esp3d_log()` sin condiciones en *cada* invocación (no solo en caso de fallo). Sin la guarda, la primera llamada al backend reentraría de inmediato en `ws_log_write()` a través de `esp3d_log_output()` y recursaría sin fin.

### Restricción de compilación

Ninguna variante de PiBot incluye `WS_SERVER_SERVICE=ON` de forma predeterminada: todas las variantes WiFi usan `SOCKET_CLIENT_SERVICE`, que es mutuamente excluyente con `WS_SERVER_SERVICE`. Para probar este backend se necesita una variante personalizada temporal. Al compilar una, active también `WEBUI_SERVER=ON` para evitar un hueco de compilación ajeno en `esp3d_http_service.cpp` que se produce con `WS_SERVER_SERVICE=ON` + `WEBUI_SERVER=OFF`.

---

## Backend 5 — USB CDC #1 (a14)

**Archivo:** `main/modules/log/usb_cdc/esp3d_log_usb_cdc_backend.cpp`
**Requiere:** `USB_CDC_DEVICE_SERVICE=ON` (impuesto por `cmake/sanity_check.cmake`; placa ESP32-S2 / S3 con USB nativo)
**Dependencia:** el controlador `usb_cdc_device` (`usb_cdc_device_connected()`, `USB_CDC_DEVICE_PORT_LOG`), un búfer de flujo estático de FreeRTOS y una tarea

El dispositivo USB nativo expone dos puertos CDC: el CDC #0 transporta los comandos (el cliente de comandos USB CDC) y el CDC #1 transporta los registros. Sus sesiones son independientes. El mismo diseño que el backend de SD:

- **`write()` nunca bloquea y nunca toca USB.** Copia la línea en un búfer de flujo estático de 4 KB, o la descarta y la cuenta cuando el búfer está lleno.
- **Una tarea de escritura de baja prioridad** (`usb_log`, pila estática de 3 KB, `tskIDLE_PRIORITY + 1`, núcleo 0) vacía el búfer hacia el CDC #1 en fragmentos de 256 bytes, despertando cada 50 ms, **solo mientras un terminal mantenga ese puerto abierto (DTR)**. A un host que no lee se le espera como máximo 100 ms por escritura.
- **Las líneas de arranque se conservan.** Las líneas registradas antes de que se abra el puerto (arranque, TinyUSB aún no instalado) permanecen en el búfer hasta su tamaño; las líneas más nuevas se descartan y se cuentan hasta que un terminal las lea. Cuando un terminal abre el puerto recibe un marcador `===== log (reset reason: <reason>) =====`; las líneas descartadas se informan como `[log] N line(s) dropped (log buffer full)`.
- **Este backend nunca instala TinyUSB.** El controlador global lo instala el cliente de comandos USB CDC, y por eso se requiere `USB_CDC_DEVICE_SERVICE`. La salida de la ROM / del bootloader y los mensajes de pánico quedan fuera de alcance.
- **Sin recursión:** ni `write()` ni la ruta de escritura USB llaman a `esp3d_log`, por lo que no hay guarda de reentrada.

Consulte [Hardware_Peripheral_Drivers.md](Hardware_Peripheral_Drivers.md), "Native USB Device".

---

## Comparación de las guardias de reentrada

| Backend | ¿Tiene guarda? | Motivo de la reentrada |
|---|---|---|
| Serie (0) | No | `esp_log_write()` no vuelve a llamar a `esp3d_log` |
| Tarjeta SD (1) | No | Las operaciones del sistema de archivos SD no vuelven a llamar a `esp3d_log` |
| UART secundaria (2) | No | `uart_write_bytes()` no vuelve a llamar a `esp3d_log` |
| Telnet (3) | Sí (`s_in_write`) | `esp3dSocketServer::process()` llama a `esp3d_log_e()` cuando la cola está llena |
| WebSocket (4) | Sí (`s_in_write`) | `esp3dWsServerDataService::process()` llama a `esp3d_log()` en cada invocación |
| USB CDC (5) | No | Ni `write()` ni la ruta de escritura USB llaman a `esp3d_log` |

---

## La bandera de enlazador `-u esp3d_log_get_backend`

`components/esp3d_log/CMakeLists.txt` añade:

```cmake
target_link_libraries(${COMPONENT_LIB} INTERFACE "-u esp3d_log_get_backend")
```

siempre que `ESP3D_LOG_BACKEND != 0`. **No la elimine.** Sin ella, los backends 1-5 fallan al enlazar con un error "undefined reference" aunque el `.cpp` del backend compile sin problemas. Causa raíz: ESP-IDF escanea `libmain.a` (donde residen estos backends) antes de la biblioteca de este componente, de modo que, cuando se ve la referencia en `esp3d_log.c.obj`, el enlazador ya ha pasado `libmain.a` y no la volverá a revisar. La bandera `-u` fuerza a que el símbolo se trate como "deseado" desde el inicio del enlace, extrayendo el objeto del backend de `libmain.a` sin importar el orden de escaneo: la misma práctica utilizada por los propios componentes de ESP-IDF.

> **Utilice siempre un directorio de compilación nuevo al cambiar `ESP3D_LOG_BACKEND`.** Una compilación incremental puede conservar de forma silenciosa el backend compilado anteriormente e informar de éxito sin ningún error.

---

## Añadir un backend nuevo

1. **Cree un subdirectorio** en `main/modules/log/` (p. ej., `main/modules/log/mybackend/`).

2. **Implemente las cuatro funciones** y la factoría, siguiendo el patrón de un backend existente:

```cpp
#include "esp3d_log_backend.h"

#if ESP3D_LOG || ESP3D_X_BENCHMARK

namespace {

void mybackend_init(void)   { /* open resources — or no-op */ }
void mybackend_flush(void)  { /* flush if buffered — or no-op */ }
void mybackend_deinit(void) { /* close/release — or no-op */ }

void mybackend_write(const char *data, int len) {
    if (!data || len <= 0) { return; }
    // Must never block. Drop on any busy condition.
    // Add a reentrancy guard (volatile bool s_in_write) if the
    // destination service internally calls any esp3d_log_* macro.
}

const esp3d_log_backend_t my_backend = {
    .init   = mybackend_init,
    .write  = mybackend_write,
    .flush  = mybackend_flush,
    .deinit = mybackend_deinit,
};

}  // namespace

extern "C" const esp3d_log_backend_t *esp3d_log_get_backend(void) {
    return &my_backend;
}

#endif
```

3. **Asigne un valor numérico** (p. ej., `6`) y añada una comprobación de requisitos previos a `cmake/sanity_check.cmake` para los indicadores de servicios de CMake que sean necesarios.

4. **Regístrelo en `main/CMakeLists.txt`** dentro del bloque condicional `ESP3D_LOG_BACKEND`, de modo que se añada exactamente un subdirectorio de backend a la compilación.

5. **Documentelo** en `cmake/dev_tools.cmake` (el comentario que lista los backends) y en [esp3d_log.md](esp3d_log.md) (la tabla de backends del §4).

---

## Puntos de integración

| Módulo | Relación |
|---|---|
| [esp3d_log.md](esp3d_log.md) | Sistema principal: macros, canal de formato, mutex y mecanismo de hooks que llaman a estos backends |
| `components/esp3d_log/esp3d_log_backend.h` | Define `esp3d_log_backend_t`: la interfaz que implementan todos los backends |
| `components/esp3d_log/esp3d_log.c` | Llama a `esp3d_log_get_backend()` en la inicialización; llama a `write()` y `flush()` en cada evento de registro |
| `main/modules/filesystem/esp3d_sd.h` | El backend de SD (1) usa `ESP3DSd::accessFS()` / `releaseFS()`; consulte [`shared_sd_mechanism_V2.md`](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md) |
| [socket_server.md](socket_server.md) | El backend de Telnet (3) depende de `esp3dSocketServer` |
| [websocket_server.md](websocket_server.md) | El backend de WebSocket (4) depende de `esp3dWsServerDataService` |
| `cmake/dev_tools.cmake` | Establece `ESP3D_LOG_BACKEND` (valor predeterminado: `0`); el comentario enumera todos los valores válidos |
| `cmake/sanity_check.cmake` | Impone los requisitos previos de servicios para los backends 1, 3, 4 y 5 |
| Controlador `usb_cdc_device` | El backend de USB CDC (5) escribe en el CDC #1; consulte [Hardware_Peripheral_Drivers.md](Hardware_Peripheral_Drivers.md) |
| `main/CMakeLists.txt` | Añade exactamente un subdirectorio de backend en función de `ESP3D_LOG_BACKEND` |
