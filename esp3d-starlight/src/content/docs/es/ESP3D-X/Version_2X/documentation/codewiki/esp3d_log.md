---
title: "esp3d_log — Módulo de registro"
---

# esp3d_log — Módulo de registro

`esp3d_log` (`components/esp3d_log/`) es el subsistema de registro del firmware. Ofrece cuatro macros con filtro de severidad (`esp3d_log`, `esp3d_log_d`, `esp3d_log_w`, `esp3d_log_e`), un backend de salida conectable en tiempo de compilación (serie, tarjeta SD, UART secundario, Telnet, WebSocket o USB CDC) y un mecanismo opcional de hooks en tiempo de ejecución que permite a otros módulos observar las llamadas de registro sin que `esp3d_log` sepa nada de ellos.

---

## Descripción general de la arquitectura

```mermaid
graph TD
    subgraph "Puntos de llamada (cualquier tarea)"
        M1["esp3d_log(...)"]
        M2["esp3d_log_d(...)"]
        M3["esp3d_log_w(...)"]
        M4["esp3d_log_e(...)"]
    end

    subgraph "components/esp3d_log/"
        GATE["Filtro de nivel\n(#if en tiempo de compilación)"]
        CORE["esp3d_log_output()\nesp3d_log.c"]
        MUTEX["Mutex de FreeRTOS\n(secuencializa los búferes estáticos)"]
        FORMAT["Formato:\nprefijo + marca de tiempo\nencabezado [archivo:línea] func()\ndivisión en varias líneas"]
        HOOKS["Despacho de hooks\n(hasta 2 hooks)"]
        BACKEND_IF["esp3d_log_backend_t\nesp3d_log_backend.h"]
    end

    subgraph "Destinos (selección en tiempo de compilación)"
        B0["Serial (0)\ncomponents/esp3d_log/backends/\nesp3d_log_serial.c"]
        B1["Tarjeta SD (1)\nmain/modules/log/sd/\nesp3d_log_sd_backend.cpp"]
        B2["UART secundaria (2)\nmain/modules/log/uart2/\nesp3d_log_uart2_backend.cpp"]
        B3["Telnet (3)\nmain/modules/log/telnet/\nesp3d_log_telnet_backend.cpp"]
        B4["WebSocket (4)\nmain/modules/log/websocket/\nesp3d_log_websocket_backend.cpp"]
    end

    subgraph "Consumidores de hooks"
        H1["esp3d_system_message_history\n(errores → pantalla de estado de la interfaz)"]
    end

    M1 & M2 & M3 & M4 --> GATE
    GATE -->|"ESP3D_LOG >= nivel"| CORE
    GATE -->|"nivel demasiado bajo"| NOOP["(excluido en la compilación - coste cero)"]
    CORE --> MUTEX
    MUTEX --> FORMAT
    FORMAT --> HOOKS
    FORMAT --> BACKEND_IF
    HOOKS --> H1
    BACKEND_IF --> B0 & B1 & B2 & B3 & B4
```

---

## Estructura de archivos del módulo

```
components/esp3d_log/
├── esp3d_log.h                         # Public API: macros, levels, hook interface
├── esp3d_log.c                         # Core: esp3d_log_output(), mutex, hook dispatch
├── esp3d_log_backend.h                 # Backend interface (esp3d_log_backend_t)
├── CMakeLists.txt                      # Backend selection; -u linker flag for backends 1–5
└── backends/
    └── esp3d_log_serial.c              # Serial backend (built inside this component)

main/modules/log/                       # App-dependent backends (added by main/CMakeLists.txt)
├── sd/
│   └── esp3d_log_sd_backend.cpp        # Backend 1: SD card (async, RAM buffer + writer task, 1 MB rotation)
├── uart2/
│   └── esp3d_log_uart2_backend.cpp     # Backend 2: secondary UART (board-config gated)
├── telnet/
│   └── esp3d_log_telnet_backend.cpp    # Backend 3: reuses esp3dSocketServer
├── websocket/
│   └── esp3d_log_websocket_backend.cpp # Backend 4: reuses esp3dWsServerDataService
└── usb_cdc/
    └── esp3d_log_usb_cdc_backend.cpp   # Backend 5: native USB CDC #1 (a14)
```

---

## Macros de registro

Cuatro macros constituyen la API pública completa para el registro:

```c
esp3d_log(format, ...)     // verbose  — level ALL     (4)
esp3d_log_d(format, ...)   // debug    — level DEBUG   (3)
esp3d_log_w(format, ...)   // warning  — level WARNING (2)
esp3d_log_e(format, ...)   // error    — level ERROR   (1)
```

Todas comparten la misma firma de `printf`, están declaradas en `esp3d_log.h` y pasan por `esp3d_log_output()`. Los alias antiguos `esp3d_log_error()` y `esp3d_log_warning()` existen como envoltorios ligeros de `esp3d_log_e` y `esp3d_log_w`, respectivamente.

> **`%llu` / `%llx` no son compatibles** con el printf de nanolib al enlazar con ESP-IDF de forma predeterminada. Utilice la macro auxiliar `U64_STR(x)` para formatear un `uint64_t` como cadena:
> ```c
> esp3d_log("Free heap: %s bytes", U64_STR(esp_get_free_heap_size()));
> ```

### Filtrado por nivel (en tiempo de compilación)

Cada macro se compila solo cuando la constante `ESP3D_LOG` de la compilación alcanza o supera su nivel requerido; de lo contrario, se expande a nada: la cadena de formato no se conserva y el coste en tiempo de ejecución es nulo.

| Valor de `ESP3D_LOG` | Macros activas |
|---|---|
| `0` (`NONE`) | ninguna: las cuatro se compilan a nada |
| `1` (`ERROR`) | solo `esp3d_log_e` |
| `2` (`WARNING`) | `esp3d_log_e`, `esp3d_log_w` |
| `3` (`DEBUG`) | `esp3d_log_e`, `esp3d_log_w`, `esp3d_log_d` |
| `4` (`ALL`) | las cuatro, incluida `esp3d_log` (detallada) |

```mermaid
graph LR
    L4["ESP3D_LOG=4 (ALL)"]    --> A["esp3d_log ✓"]    & B["esp3d_log_d ✓"]    & C["esp3d_log_w ✓"]    & D["esp3d_log_e ✓"]
    L3["ESP3D_LOG=3 (DEBUG)"]  --> A2["esp3d_log ✗"]   & B2["esp3d_log_d ✓"]   & C2["esp3d_log_w ✓"]   & D2["esp3d_log_e ✓"]
    L1["ESP3D_LOG=1 (ERROR)"]  --> A3["esp3d_log ✗"]   & B3["esp3d_log_d ✗"]   & C3["esp3d_log_w ✗"]   & D3["esp3d_log_e ✓"]
    L0["ESP3D_LOG=0 (NONE)"]   --> A4["esp3d_log ✗"]   & B4["esp3d_log_d ✗"]   & C4["esp3d_log_w ✗"]   & D4["esp3d_log_e ✗"]
```

### Convención del proyecto (ver también `CLAUDE.md`)

- **`esp3d_log(...)`** — se deja siempre en el código para trazabilidad a largo plazo, pero permanece inactivo salvo que `ESP3D_LOG=4`. No elimine estas llamadas.
- **`esp3d_log_d(...)`** — solo para depuración, temporal. Al investigar un área concreta, renombre las llamadas `esp3d_log(` relevantes a `esp3d_log_d(` (o añada nuevas llamadas `_d`) para que aparezcan en el nivel 3. Renómbrelas de nuevo a `esp3d_log(` al terminar.
- **`esp3d_log_w` / `esp3d_log_e`** — avisos/fallos reales, siempre compilados en ambos perfiles distribuidos.

### Regla de las llaves (crítica)

Dado que las macros pueden compilar a nada, usarlas sin llaves en una condicional crea un `if` colgante cuando el registro se elimina:

```c
// WRONG — becomes "if (cond) ;" in production
if (cond)
    esp3d_log("value=%d", x);

// CORRECT
if (cond) {
    esp3d_log("value=%d", x);
}
```

---

## Opciones de configuración

Todas las opciones son definiciones del preprocesador de C. Se establecen mediante `add_compile_options()` en `cmake/dev_tools.cmake` (consulte [Configuración de la compilación](#configuración-de-la-compilación)) y tienen valores predeterminados protegidos con `#ifndef` en `esp3d_log.h`.

| Definición | Predeterminado | Descripción |
|---|---|---|
| `ESP3D_LOG` | *(debe definirse)* | Nivel de registro activo: 0–4. |
| `ESP3D_LOG_BACKEND` | `0` (serie) | Destino de la salida. Consulte [Backends](#backends). |
| `ESP3D_LOG_PREFIX` | `";"` | Cadena que se antepone a cada línea de salida. El valor predeterminado `";"` hace que las líneas parezcan comentarios de G-code: si la misma UART se comparte con el controlador CNC, el firmware de destino las ignora. Establézcalo en `""` para desactivarlo. |
| `ESP3D_LOG_TIMESTAMP` | `0` | Cuando vale `1`, antepone `[+SSSSs.MMM]` (segundos.milisegundos desde el arranque) delante de cada línea. |
| `ESP3D_LOG_BUFFER_SIZE` | `512` | Máximo de bytes en una línea de registro formateada (búfer estático). Auméntelo si los mensajes se truncan; vigile el presupuesto de DRAM: consulte [`esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md). |
| `DISABLE_COLOR_LOG` | *(sin definir = colores activados)* | Cuando vale `1`, sustituye las secuencias de escape de color ANSI por etiquetas planas `[LOG]`/`[ERR]`/`[WNG]`/`[DBG]` para terminales que no gestionan el color ANSI. |

---

## Configuración de la compilación

`cmake/dev_tools.cmake` controla el perfil activo mediante la opción de CMake `PROD_BUILD`:

```bash
python tools/build_scripts/build_mgr.py <variant>        # PROD_BUILD=ON (default)
python tools/build_scripts/build_mgr.py <variant> --dev  # PROD_BUILD=OFF
```

| Ajuste | `PROD_BUILD=ON` (predeterminado) | `PROD_BUILD=OFF` (`--dev`) |
|---|---|---|
| `ESP3D_LOG` | **0** (desactivado) | **3** (debug + warning + error) |
| `DISABLE_COLOR_LOG` | 1 | 1 |
| `ESP3D_LOG_TIMESTAMP` | *(valor predeterminado de la cabecera: 0)* | **1** |
| `ESP3D_LOG_BACKEND` | *(valor predeterminado de la cabecera: 0/serie)* | 0 (serie) |
| `ESP3D_LOG_BUFFER_SIZE` | *(valor predeterminado de la cabecera: 512)* | 512 |

> **Las compilaciones de producción** (`PROD_BUILD=ON`) establecen `ESP3D_LOG=0`: las cuatro macros se compilan a nada, sin ninguna sobrecarga en tiempo de ejecución. Para habilitar la salida detallada de `esp3d_log()` durante el desarrollo, cambie `set(ESP3D_LOG_LEVEL 3)` por `set(ESP3D_LOG_LEVEL 4)` en la rama `else()` de `cmake/dev_tools.cmake` (afecta solo a las compilaciones `--dev`).

---

## Formato de salida

Cada llamada a `esp3d_log_output()` ensambla la línea en este orden:

```
<PREFIX><TIMESTAMP><COLOR>[filename:line] function(): <message><COLOR_RESET>\n
```

**Ejemplo** (con `ESP3D_LOG_PREFIX=";"`, `ESP3D_LOG_TIMESTAMP=1`, `DISABLE_COLOR_LOG=1`):

```
;[+0042.318] [esp3d_serial_client.cpp:127] begin(): Serial transport initialized
```

### Etiquetas de color

| Nivel | Color ANSI | Etiqueta sin color (`DISABLE_COLOR_LOG=1`) |
|---|---|---|
| ALL (verbose) | Cian `\e[0;36m` | `[LOG]` |
| ERROR | Rojo `\e[0;31m` | `[ERR]` |
| WARNING | Amarillo en negrita `\e[1;33m` | `[WNG]` |
| DEBUG | Magenta en negrita `\e[1;95m` | `[DBG]` |

### Mensajes multilínea

Si la cadena de formato contiene `\n` o `\r`, `esp3d_log_output()` divide la línea en esos caracteres. La primera sublínea recibe la cabecera completa `[file:line] func():`; las sublíneas siguientes se indentan al mismo ancho para alinearlas visualmente:

```
;[+0042.319] [esp3d_socket_client.cpp:88] connect(): Resolving host: 192.168.1.100
;                                                      port: 8080
;                                                      timeout: 5000 ms
```

### Seguridad entre hilos

`esp3d_log_output()` utiliza un mutex de FreeRTOS (`s_log_mutex`) creado por `esp3d_log_init()`. Todos los búferes de formateo estáticos (`msg_buf`, `header_buf`, `indent_buf`, `line_buf`) están protegidos bajo este mutex, por lo que las llamadas de registro concurrentes desde varias tareas (por ejemplo, la tarea de LVGL en el Core 1 y `esp3d_serial_rx_task` en el Core 0) se serializan de forma segura. Si el mutex no se puede adquirir en 200 ms, la línea se **descarta silenciosamente** en lugar de bloquear.

Las llamadas emitidas antes de `esp3d_log_init()` (arranque temprano, antes del planificador) se ejecutan sin contención: la comprobación del mutex se omite cuando `s_log_mutex` sigue siendo `NULL`.

---

## Backends

Solo hay un backend activo por compilación, seleccionado mediante `ESP3D_LOG_BACKEND` en tiempo de compilación. Cada backend implementa la misma interfaz de cuatro funciones definida en `esp3d_log_backend.h`:

```c
typedef struct {
    void (*init)(void);                       // called once from esp3d_log_init()
    void (*write)(const char *data, int len); // called per formatted line
    void (*flush)(void);                      // called after each write()
    void (*deinit)(void);                     // release resources
} esp3d_log_backend_t;

// Provided by exactly one backend source file (linked at compile time):
const esp3d_log_backend_t *esp3d_log_get_backend(void);
```

### Descripción general de la selección de backend

```mermaid
graph TD
    subgraph "components/esp3d_log/ (biblioteca de componentes)"
        CORE2["esp3d_log.c\nesp3d_log_init() llama a\nesp3d_log_get_backend()"]
    end

    subgraph "Selección en tiempo de compilación (Valor de ESP3D_LOG_BACKEND)"
        S0{"0 - Serie"}
        S1{"1 - Tarjeta SD"}
        S2{"2 - UART2"}
        S3{"3 - Telnet"}
        S4{"4 - WebSocket"}
        S5{"5 - USB CDC"}
    end

    subgraph "Archivos objeto del backend"
        F0["backends/esp3d_log_serial.c\nen este componente\n(sin dependencia de la app)"]
        F1["main/modules/log/sd/\nesp3d_log_sd_backend.cpp\n(en libmain.a)"]
        F2["main/modules/log/uart2/\nesp3d_log_uart2_backend.cpp\n(en libmain.a)"]
        F3["main/modules/log/telnet/\nesp3d_log_telnet_backend.cpp\n(en libmain.a)"]
        F4["main/modules/log/websocket/\nesp3d_log_websocket_backend.cpp\n(en libmain.a)"]
        F5["main/modules/log/usb_cdc/\nesp3d_log_usb_cdc_backend.cpp\n(en libmain.a)"]
    end

    CORE2 --> S0 & S1 & S2 & S3 & S4 & S5
    S0 --> F0
    S1 --> F1
    S2 --> F2
    S3 --> F3
    S4 --> F4
    S5 --> F5
```

### Por qué los backends 1–5 residen en `main/`

El componente `esp3d_log` debe carecer de dependencias para poder incluirse en cualquier compilación. Los backends 1–5 dependen de servicios de nivel de aplicación (`ESP3DSd`, servicios de red, etc.) de los que el componente no debe saber nada. Por eso residen en `main/modules/log/` y se añaden condicionalmente a la compilación mediante `main/CMakeLists.txt`, nunca más de uno a la vez, ya que cada uno proporciona su propio `esp3d_log_get_backend()` y dos entrarían en conflicto en el enlazado. En `components/esp3d_log/CMakeLists.txt`, una única rama (`ESP3D_LOG_BACKEND` de 1 a 5) no compila nada en el componente; cualquier otro valor recurre al backend serie con una advertencia. Añadir un backend = ampliar ese rango y `main/CMakeLists.txt`.

### La bandera del enlazador `-u esp3d_log_get_backend`

`components/esp3d_log/CMakeLists.txt` añade lo siguiente siempre que `ESP3D_LOG_BACKEND != 0`:

```cmake
target_link_libraries(${COMPONENT_LIB} INTERFACE "-u esp3d_log_get_backend")
```

**Esta bandera es obligatoria.** Sin ella, los backends 1–5 no se enlazan y producen un error "undefined reference to `esp3d_log_get_backend`" aunque el `.cpp` del backend compile sin problemas. Causa raíz: ESP-IDF enlaza `libmain.a` exactamente una vez y *antes* que la biblioteca de este componente. Cuando se detecta la referencia de `esp3d_log.c.obj`, el enlazador ya ha pasado de largo `libmain.a` y no la volverá a revisar. La bandera `-u` fuerza a que el símbolo se trate como "deseado" desde el inicio mismo del enlazado, extrayendo el objeto de `libmain.a` independientemente del orden de exploración; es el mismo recurso que utilizan los propios componentes de ESP-IDF (p. ej. `components/esp_timer/CMakeLists.txt`).

> **Utilice siempre un directorio de compilación nuevo al cambiar `ESP3D_LOG_BACKEND`.** Un directorio `build/` existente puede conservar el backend anterior de forma silenciosa, sin ningún error ni aviso.

---

### Detalles de los backends

#### Backend 0 — serie (predeterminado)

**Archivo:** `components/esp3d_log/backends/esp3d_log_serial.c`  
**Estado:** Implementado. Siempre disponible, sin dependencia a nivel de aplicación.

- Escribe mediante `esp_log_write(ESP_LOG_ERROR, "[ESP3D-X]", ...)` para que la salida sobreviva al filtrado de niveles de log del propio ESP-IDF.
- `init()` suprime todas las demás etiquetas de log de ESP-IDF (`wifi`, `sdmmc`, `vfs_fat_sdmmc`, etc.) mediante `esp_log_level_set("*", ESP_LOG_NONE)` para mantener limpia la consola, salvo que se defina `SHOW_ESP_LOG`.
- `flush()` llama a `fflush(stdout)`.

#### Backend 1 — tarjeta SD

**Archivo:** `main/modules/log/sd/esp3d_log_sd_backend.cpp`
**Estado:** Implementado. Requiere `SD_CARD_SERVICE=ON` (impuesto por `cmake/sanity_check.cmake`).
**Dependencia:** `ESP3DSd` (`main/modules/filesystem/esp3d_sd.h`)

Asíncrono desde a14 (un cliente de log es un observador; nunca debe alterar el sistema observado):

- `write()` nunca bloquea y nunca toca la SD: copia la línea entera en un búfer de flujo estático de 4 KB, o la descarta y la cuenta cuando el búfer está lleno.
- Una tarea de escritura de baja prioridad (núcleo 0) vacía el búfer cada 200 ms: una apertura / anexado / cierre por vaciado, acotado por vaciado para mantener corta la retención de la SD compartida; lo reintenta más tarde cuando `accessFS()` indica que la SD está ocupada.
- Las líneas registradas antes de que se monte la SD se conservan (hasta el tamaño del búfer); cada arranque comienza con un marcador `===== boot (reset reason: …) =====`; las líneas descartadas se indican en el archivo.
- Rotación a 1 MB: `/esp3dlog.txt` se renombra a `/esp3dlog.old.txt` (se sustituye el anterior).

Detalles y diagrama de secuencia: [logging_backends.md](logging_backends.md#backend-1--sd-card).

#### Backend 2 — UART secundario

**Archivo:** `main/modules/log/uart2/esp3d_log_uart2_backend.cpp`  
**Estado:** Implementado. **Ninguna placa de este repositorio define actualmente los pines requeridos.**

Este backend requiere que el `board_config.h` de la placa de destino defina una UART **realmente independiente** del enlace serie CNC principal (`UART_PORT_IDX`):

```c
#define ESP3D_LOG_UART_PORT_IDX  UART_NUM_1   // not UART_PORT_IDX
#define ESP3D_LOG_UART_TX_PIN    GPIO_NUM_xx
#define ESP3D_LOG_UART_RX_PIN    GPIO_NUM_xx
// optional — defaults to 115200 if omitted:
#define ESP3D_LOG_UART_BAUD_RATE_BPS 115200
```

Si falta alguna de las tres primeras definiciones, se produce un `#error` en tiempo de compilación — no hay alternativa a los pines de otro puerto.

- `init()` instala el controlador UART con un búfer circular de TX de 512 bytes (vaciado por la ISR, por lo que `write()` copia y devuelve de inmediato) y un búfer RX de 256 bytes (requerido por el controlador, nunca se lee de él: es un canal unidireccional solo de registro).
- `write()` llama a `uart_write_bytes()`. Es seguro llamarlo desde cualquier tarea, incluida LVGL.
- `flush()` no hace nada: bloquearse en `uart_wait_tx_done()` aquí detendría la tarea que llama.

#### Backend 3 — Telnet

**File:** `main/modules/log/telnet/esp3d_log_telnet_backend.cpp`  
**Estado:** Implementado. Requiere `SOCKET_SERVER_SERVICE=ON` (impuesto por `cmake/sanity_check.cmake`).  
**Dependencia:** `ESP3DSocketServer` (`main/modules/socket_server/esp3d_socket_server.h`)

Reutiliza el servidor de consola telnet/TCP-en-bruto ya existente en el proyecto en lugar de levantar un segundo:

- `write()` crea un `ESP3DMessage` (`ESP3DClient::newMsg(..., ESP3DClientType::socket_server, ...)`) y se lo pasa a `esp3dSocketServer.process()`: la misma ruta que sigue cualquier otro texto destinado a un socket. `process()` solo lo encola (protegido por mutex) y devuelve de inmediato, seguro desde cualquier tarea, incluida LVGL.
- No hace nada hasta que haya un cliente telnet realmente conectado (comprobación con `isConnected()`): sin dependencia de la red en el arranque temprano.
- **Guardia de reentrancia** (`s_in_write`): el propio `process()` llama a `esp3d_log_e()` cuando la cola está llena. Sin la guardia, eso volvería a entrar en `write()` a través de `esp3d_log_output()` y recursaría indefinidamente mientras la cola siga llena.

> `SOCKET_SERVER_SERVICE` y `SOCKET_CLIENT_SERVICE` (CNC sobre WiFi) son mutuamente excluyentes: el backend de Telnet no se puede usar con las variantes CNC-over-WiFi-TCP.

#### Backend 4 — WebSocket

**File:** `main/modules/log/websocket/esp3d_log_websocket_backend.cpp`  
**Estado:** Implementado. Requiere `WIFI_SERVICE=ON`, `WEB_SERVICES=ON` y `WS_SERVER_SERVICE=ON` a la vez (impuesto por `cmake/sanity_check.cmake`).  
**Dependencia:** `ESP3DWsDataService` (`main/modules/websocket_server/esp3d_ws_data_service.h`)

Reutiliza el servidor de datos WS existente del mismo modo que el backend de Telnet reutiliza `esp3dSocketServer`:

- `write()` crea un `ESP3DMessage` (`ESP3DClient::newMsg(..., ESP3DClientType::websocket_server, ...)`) y se lo pasa a `esp3dWsServerDataService.process()`, que termina en `httpd_ws_send_frame_async()`: la API `httpd` de ESP-IDF diseñada explícitamente para poder llamarse de forma segura desde cualquier tarea.
- No hace nada hasta que se conecte un cliente WS (comprobación con `isConnected()`).
- **Guardia de reentrancia** (`s_in_write`): aquí la necesidad es más estricta que en Telnet: `process()` llama a `esp3d_log()` sin condiciones en cada invocación (no solo en caso de error). Sin la guardia, la primera llamada volvería de inmediato a entrar en `write()` y recursaría sin fin.

- Identificador de difusión (corrección a14): el mensaje se envía con `request_id.id = 0`; la marca de tiempo que fija `newMsg()` hacía que `process()` enviara a un socket inexistente. El backend de Telnet recibió la misma corrección.

> Ninguna variante de PiBot incluye esta combinación de forma predeterminada: todas las variantes WiFi usan `SOCKET_CLIENT_SERVICE`, que es mutuamente excluyente con `WS_SERVER_SERVICE`. Para probar este backend hace falta una variante personalizada temporal con `WS_SERVER_SERVICE=ON` (y `WEBUI_SERVER=ON` para sortear un hueco de compilación ajeno en `esp3d_http_service.cpp`).

#### Backend 5 — USB CDC (a14)

**File:** `main/modules/log/usb_cdc/esp3d_log_usb_cdc_backend.cpp`
**Estado:** Implementado. Requiere `USB_CDC_DEVICE_SERVICE=ON` (impuesto por `cmake/sanity_check.cmake`). La constante `ESP3D_LOG_BACKEND_USB_CDC` = 5.
**Dependencia:** el controlador `usb_cdc_device` (CDC #1 = registros, CDC #0 = comandos)

El mismo diseño que el backend de SD: búfer de flujo estático de 4 KB y una tarea de escritura de baja prioridad que escribe en CDC #1 solo mientras un terminal mantiene el puerto abierto (DTR). Nunca instala TinyUSB (el cliente de comandos USB CDC sí lo hace). Detalles: [logging_backends.md](logging_backends.md#backend-5--usb-cdc-1-a14).

---

## Hooks en tiempo de ejecución

Desde 2026-07, `esp3d_log_output()` envía cada llamada de registro a los hooks registrados **además de** la escritura normal en el backend. `esp3d_log` sigue ignorando por completo lo que un hook haga con el mensaje.

```c
// esp3d_log.h
typedef void (*esp3d_log_hook_t)(int level, const char *message);

#define ESP3D_LOG_HOOKS_MAX 2   // fixed-size slots — no dynamic allocation

bool esp3d_log_register_hook(esp3d_log_hook_t hook);   // false if full or NULL
void esp3d_log_unregister_hook(esp3d_log_hook_t hook); // no-op if not found
```

- **`level`** — uno de `ESP3D_LOG_LEVEL_ERROR / WARNING / DEBUG / ALL`.
- **`message`** — mensaje simple con formato (sin decoración de archivo/línea/marca de tiempo), válido solo durante la duración de la llamada. Cópielo si lo necesita.
- **El filtrado por nivel es responsabilidad del hook** — `esp3d_log` pasa todas las llamadas sin importar el nivel.
- Cuando `ESP3D_LOG == 0` (producción), `register_hook` y `unregister_hook` se compilan como stubs inactivos — no es necesaria ninguna guarda `#if ESP3D_LOG` alrededor de las llamadas de registro.
- Una tercera llamada a `register_hook()` (más allá de `ESP3D_LOG_HOOKS_MAX = 2`) devuelve `false`.
- **Se despacha después de que se libera el mutex de registro (a14).** El mensaje se copia en un búfer local (`msg_buf` es un búfer estático compartido que otra tarea puede sobrescribir), se libera el mutex y después se ejecutan los hooks. Despachar con el mutex tomado (que no es recursivo) provocó una pausa de 200 ms y una línea perdida en cada registro con hook cuando un hook registraba algo a su vez.
- **Guarda de reentrancia (`s_hook_dispatch_active`, a14).** Mientras se está ejecutando un despacho, se omiten los despachos anidados, de modo que un hook que vuelve a registrar no puede recursar; la línea anidada se escribe igualmente en el backend.

```mermaid
sequenceDiagram
    participant Caller
    participant Core as esp3d_log_output()
    participant Backend as Backend activo
    participant Hook as onLogHook
    participant Hist as esp3d_system_message_history

    Caller->>Core: esp3d_log_e("message")
    Core->>Core: formato + división en varias líneas
    Core->>Backend: write(formatted_line)
    Core->>Core: copiar el mensaje, liberar el mutex del registro
    Core->>Hook: hook(ESP3D_LOG_LEVEL_ERROR, "message") (se omite si ya hay un envío en curso)
    Hook->>Hook: level == ERROR?
    Hook->>Hist: esp3d_system_message_add(error, "message")
    Hist->>Hist: añadir a la deque (máx. 20 entradas)
    Hist->>Values: esp3dXValues.set_value(local_message_history, ...)
```

### Consumidor de referencia: `esp3d_system_message_history`

`main/core/esp3d_system_message_history.cpp` registra un hook que captura los mensajes de nivel de error en un pequeño historial volátil (solo RAM, máx. 20 entradas, se borra al reiniciar) que se muestra en la lista de mensajes **Local** de la pantalla de estado del firmware:

```c
// main/core/esp3d_system_message_history.cpp
static void onLogHook(int level, const char *message) {
    if (level == ESP3D_LOG_LEVEL_ERROR) {
        esp3d_system_message_add(ESP3DSystemMessageType::error, message);
    }
}

void esp3d_system_message_hook_log_errors() {
    esp3d_log_register_hook(onLogHook);
}
```

Se registra una sola vez desde `UIManager::initialize()` en `main/display/esp3d_ui.cpp`, solo cuando ya existe una pantalla donde mostrar los errores. A partir de ahí, cada llamada existente a `esp3d_log_e(...)` en el firmware aparece automáticamente en esa pantalla sin necesidad de modificar ningún punto de llamada.

### Cuándo usar un hook frente a una llamada directa

| Situación | Enfoque recomendado |
|---|---|
| Que un `esp3d_log_e(...)` existente alimente también a un consumidor | **Registrar un hook** — no hace falta cambiar el punto de llamada |
| El evento no es naturalmente un error (p. ej., una advertencia de la interfaz) | **Llamar al consumidor directamente** — `esp3d_system_message_add(warning, ...)` omite el hook por completo |

---

## Secuencia de inicialización

`esp3d_log_init()` se llama una sola vez desde `ESP3DX::begin()` en `main/main.cpp`:

```mermaid
flowchart LR
    A["esp3d_log_init()"]
    B["Crear mutex de FreeRTOS\ns_log_mutex"]
    C["Suprimir las etiquetas\nruidosas de registro de ESP-IDF\n(wifi, sdmmc, …)\nsalvo SHOW_ESP_LOG"]
    D["esp3d_log_get_backend()\n→ descriptor del backend activo"]
    E["backend->init()"]

    A --> B --> C --> D --> E
```

---

## Flujo de datos

```mermaid
flowchart TD
    A["esp3d_log_e('Failed: %d', err)"]
    B{{"Filtro de nivel:\nESP3D_LOG >= 1?"}}
    C["esp3d_log_output(\n  ESP3D_LOG_LEVEL_ERROR, LOG_COLOR_ERROR,\n  __FILE__, __LINE__, __FUNCTION__,\n  'Failed: %d', err\n)"]
    D["Adquirir el mutex (200 ms o descartar)"]
    E["vsnprintf → msg_buf\np. ej. 'Failed: 5'"]
    F{{"s_hooks[i] != NULL?\n(hasta 2)"}}
    G["hook(ERROR, 'Failed: 5')"]
    H["Construir la cadena de cabecera:\n'[esp3d_serial_client.cpp:127] begin(): '"]
    I["Construir la sangría de continuación\n(misma anchura que la cabecera)"]
    J["Dividir en \n / \r"]
    K["write_line(color, header|indent, segment)"]
    L["Ensamblar la línea:\nprefijo + marca de tiempo + color\n+ cabecera + texto + reset + \n"]
    M["backend->write(line_buf, len)"]
    N["backend->flush()"]
    O["Liberar el mutex"]

    A --> B
    B -->|"Sí"| C
    B -->|"No"| Z["(nada - coste cero)"]
    P["Copiar msg_buf a un búfer local"]
    C --> D --> E --> H --> I --> J --> K --> L --> M --> N --> P --> O --> F
    F -->|"Sí, no hay ningún dispatch en ejecución"| G --> F
    F -->|"Hecho"| END["return"]
```

Los hooks se ejecutan al final, una vez liberado el mutex (a14).

---

## Puntos de integración

| Módulo | Relación |
|---|---|
| `main/main.cpp` → `ESP3DX::begin()` | Llama a `esp3d_log_init()` al iniciar |
| `main/display/esp3d_ui.cpp` → `UIManager::initialize()` | Llama a `esp3d_system_message_hook_log_errors()` para registrar el hook de errores de la interfaz |
| `main/core/esp3d_system_message_history.cpp` | Implementa `onLogHook`; reenvía los errores a `esp3dXValues` (`local_message_history`) y a la pantalla de estado del firmware |
| `main/modules/socket_server/` | El backend de Telnet (3) depende de `esp3dSocketServer` |
| `main/modules/websocket_server/` | El backend de WebSocket (4) depende de `esp3dWsServerDataService` |
| `main/modules/filesystem/esp3d_sd.h` | El backend de SD (1) depende del acceso compartido a SD — ver [`shared_sd_mechanism_V2.md`](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md) |
| `cmake/dev_tools.cmake` | Establece `ESP3D_LOG`, `ESP3D_LOG_BACKEND`, `ESP3D_LOG_TIMESTAMP`, `DISABLE_COLOR_LOG`, `ESP3D_LOG_BUFFER_SIZE` |
| `cmake/sanity_check.cmake` | Errores fatales si se seleccionan los backends de SD/Telnet/WebSocket sin sus servicios requeridos |

---

## Ejemplos de uso

**Traza rutinaria — se conserva a largo plazo, inactiva salvo que `ESP3D_LOG=4`:**
```c
esp3d_log("Connection state: %d -> %d", old_state, new_state);
```

**Sesión de depuración focalizada** — promover temporalmente a `_d` y revertir al terminar:
```c
esp3d_log_d("Parsed value=%d from '%s'", value, raw);
```

**Condición recuperable / degradada:**
```c
esp3d_log_w("MTU negotiation failed (status %d), using default: %d", status, mtu);
```

**Fallo que el usuario puede necesitar conocer** — también aparece en la pantalla de estado del firmware mediante el hook:
```c
esp3d_log_e("Failed to connect to %s:%d", host, port);
```

**Formateo de `uint64_t` (`%llu` no admitido por nanolib printf):**
```c
esp3d_log("Free heap: %s bytes", U64_STR(esp_get_free_heap_size()));
```

**Mensaje multilínea — se divide automáticamente y se sangra para alinear:**
```c
esp3d_log("Connecting:\n  host=%s\n  port=%d\n  timeout=%dms", host, port, timeout_ms);
```
