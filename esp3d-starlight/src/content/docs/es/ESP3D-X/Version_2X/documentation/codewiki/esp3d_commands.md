---
title: "Módulo de comandos ESP3D"
---

# Módulo de comandos ESP3D

## Introducción

El módulo `esp3d_commands` es el motor central de despacho de comandos del firmware ESP3D. Implementa la clase `ESP3DCommands`, que detecta, analiza, autentica, enruta y responde a todos los comandos de control `[ESPxxx]` recibidos desde cualquier canal de transporte.

Todas las vías de comunicación — UART serie, Bluetooth SPP/BLE, serie USB, socket TCP, WebSocket — dirigen el texto entrante a través de este módulo. Cuando se detecta un token de comando `[ESPxxx]` dentro de un mensaje, el módulo asume el control: extrae los parámetros, aplica el nivel de autenticación del solicitante, ejecuta el método del controlador correspondiente y después envía la respuesta de vuelta al cliente de origen, bien en texto sin formato o en formato JSON.

El módulo también se encarga de reenviar los mensajes que no son comandos al firmware CNC mediante el transporte activo y de gestionar la transmisión de respuestas en varias partes (tipos de mensaje cabecera / núcleo / cola).

---

## Descripción general de la arquitectura

```
                    ┌─────────────────────────────────┐
                    │     Communication Transports     │
                    │  Serial │ BT │ USB │ Socket │ WS │
                    └──────────────┬──────────────────┘
                                   │ ESP3DMessage
                                   ▼
                    ┌──────────────────────────────────┐
                    │         ESP3DCommands            │
                    │  process() → is_esp_command()    │
                    │  → execute_internal_command()    │
                    └───┬──────────────────────────────┘
                        │
            ┌───────────┼──────────────────────────────┐
            ▼           ▼                              ▼
  ESP3DAuthentication  ESP3DSettings            ESP3DValues
  (auth gate)          (NVS read/write)         (runtime events)
            │
            ▼
    ┌──────────────────────────────────────────────────┐
    │               Command Handlers                   │
    │  System │ Network │ Files │ Display │ Auth │ …   │
    └──────────────────────────────────────────────────┘
            │
            ▼  dispatch() / dispatchAnswer()
                    ┌───────────────────┐
                    │  Target Transport │
                    └───────────────────┘
```

---

## Ubicación del módulo

| Elemento | Ruta |
|---|---|
| Declaración de la clase | `main/core/includes/esp3d_commands.h` |
| Implementaciones de comandos | `main/core/commands/esp*.cpp` |
| Grupo del árbol de módulos | `Core_Platform_&_Infrastructure` → `esp3d_commands` |

---

## Tipos de datos clave

### `ESP3DMessage`

El contenedor universal de mensajes que fluye a través de todos los transportes y de este módulo.

```cpp
struct ESP3DMessage {
    uint8_t              *data;                    // Raw payload bytes
    size_t                size;                    // Payload size
    ESP3DClientType       origin;                  // Sending client type
    ESP3DClientType       target;                  // Receiving client type
    ESP3DAuthenticationLevel authentication_level; // guest / user / admin
    ESP3DRequest          request_id;              // Response routing key
    ESP3DMessageType      type;                    // head | core | tail
    ESP3DMessagePriority  priority;                // normal (back) | high (front)
};
```

`ESP3DMessageType` controla la transmisión multielemento: una única respuesta lógica se divide en una `head` (segmento de apertura), cero o más segmentos `core` (entradas del cuerpo) y una `tail` (segmento de cierre con el resumen). Esto evita grandes asignaciones en el heap para listados de directorios o volcados de ajustes.

### `ESP3DCommands` (resumen de la API pública)

```cpp
class ESP3DCommands {
public:
    // Command detection and dispatch
    bool is_esp_command(uint8_t *sbuf, size_t len);
    void process(ESP3DMessage *msg);
    void execute_internal_command(int cmd, int cmd_params_pos, ESP3DMessage *msg);

    // Structured response helpers
    bool dispatchAnswer(ESP3DMessage *msg, uint cmdid, bool json,
                        bool hasError, const char *answerMsg);
    bool dispatchIdValue(bool json, const char *Id, const char *value,
                         ESP3DClientType target, ESP3DRequest requestId,
                         bool isFirst = false);
    bool dispatchKeyValue(bool json, const char *key, const char *value,
                          ESP3DClientType target, ESP3DRequest requestId,
                          bool nested = false, bool isFirst = false);
    bool dispatchSetting(bool json, const char *filter,
                         ESP3DSettingIndex index, const char *help,
                         const char **optionValues, const char **optionLabels,
                         uint32_t maxsize, uint32_t minsize, uint32_t minsize2,
                         uint8_t precision, const char *unit, bool needRestart,
                         ESP3DClientType target, ESP3DRequest requestId,
                         bool isFirst = false);
    bool dispatchAuthenticationError(ESP3DMessage *msg, uint cmdid, bool json);

    // Command channels without a session record (UART0 console, USB CDC
    // device): pwd= handling and guest refusal per line (AUTHENTICATION builds)
    bool checkCommandChannelLine(ESP3DAuthenticationLevel &level,
                                 const uint8_t *msg, size_t size);

    // FACTORY builds: point the next boot to the factory partition
    bool rebootToFactory();

    // Low-level dispatch overloads
    bool dispatch(ESP3DMessage *msg);
    bool dispatch(ESP3DMessage *msg, const char *sbuf);
    bool dispatch(ESP3DMessage *msg, uint8_t *sbuf, size_t len);
    bool dispatch(const char *sbuf, ESP3DClientType target,
                  ESP3DRequest requestId,
                  ESP3DMessageType type = ESP3DMessageType::head,
                  ESP3DClientType origin = ESP3DClientType::command,
                  ESP3DAuthenticationLevel authentication_level =
                      ESP3DAuthenticationLevel::guest);

    // Parameter extraction
    const char *get_param(ESP3DMessage *msg, uint start,
                          const char *label, bool *found = nullptr);
    const char *get_clean_param(ESP3DMessage *msg, uint start);
    bool        hasTag(ESP3DMessage *msg, uint start, const char *label);
    bool        has_param(ESP3DMessage *msg, uint start);

    // Output client management
    ESP3DClientType getOutputClient(bool fromSettings = false);
    void            setOutputClient(ESP3DClientType output_client);
    bool            canSendData();
    void            flush();
};
```

---

## Flujo de procesamiento de comandos

```
Transport RX task
      │
      │  ESP3DMessage (raw bytes from wire)
      ▼
ESP3DCommands::process(msg)
      │
      ├── is_esp_command() ─── No ──► forward to CNC transport (GCode path)
      │
      └── Yes: extract cmd number + params_pos
                │
                ▼
      execute_internal_command(cmd, params_pos, msg)
                │
                ├── [ESP3D_AUTHENTICATION_FEATURE]
                │   check msg->authentication_level
                │   insufficient? ──► dispatchAuthenticationError()
                │
                └── route to ESPxxx(cmd_params_pos, msg)
                            │
                            ├── get_param() / hasTag() / get_clean_param()
                            ├── business logic (FS, settings, network…)
                            │
                            ├── dispatch(msg, head_payload)       [type=head]
                            ├── dispatch(newMsg, entry_payload)   [type=core] ×N
                            └── dispatch(newMsg, tail_payload)    [type=tail]
                                        │
                                        ▼
                               Target client TX queue
```

---

## Formato de respuesta

Cada handler respeta una etiqueta `json` opcional en los parámetros del comando. Sin ella, la salida es texto legible por humanos; con `json` es un JSON estructurado compatible con la WebUI.

**Ejemplo de texto sin formato (listado de directorio de ESP720):**
```
Directory on Flash : /
[config]
boot.txt            2024-01-15 10:23:01   512 B
Files: 1, Dirs: 1
Total: 1.00 MB, Used: 24.00 KB, Available: 1.00 MB
```

**Ejemplo JSON (listado de directorio de ESP720):**
```json
{
  "cmd": "720",
  "status": "ok",
  "data": {
    "path": "/",
    "files": [
      {"name": "config", "size": "-1"},
      {"name": "boot.txt", "size": "512 B", "time": "2024-01-15 10:23:01"}
    ],
    "total": "1.00 MB",
    "used": "24.00 KB",
    "occupation": "2"
  }
}
```

---

## Modelo de autenticación

Todos los comandos comprueban `msg->authentication_level` antes de ejecutarse. El modelo tiene tres niveles:

| Nivel | Símbolo | Acceso |
|---|---|---|
| Sin autenticación | `guest` | Solo comandos públicos de solo lectura |
| Usuario normal | `user` | La mayoría de comandos de lectura + comandos de escritura limitados |
| Administrador | `admin` | Todos los comandos, incluida la escritura de ajustes |

Cuando se deniega el acceso, `dispatchAuthenticationError()` envía un error estructurado sin revelar el estado del sistema. El patrón de guarda estándar utilizado en cada handler:

```cpp
#if ESP3D_AUTHENTICATION_FEATURE
if (msg->authentication_level == ESP3DAuthenticationLevel::guest) {
    dispatchAuthenticationError(msg, COMMAND_ID, json);
    return;
}
#endif
```

Cómo se asigna el nivel por transporte: [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md), [authentication_lifecycle.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md). En los canales de comandos (telnet, `/wsdata`, dispositivo USB CDC, consola UART0) el nivel se comprueba en **cada línea**: una línea de invitado se rechaza salvo que sea un comando ESP, y una contraseña incorrecta degrada a invitado. Las sesiones de telnet y `/wsdata` expiran tras el tiempo de espera de inactividad `STREAM=` de `[ESP510]` (0 = ninguno, el valor predeterminado); el dispositivo USB CDC y la consola UART0 no tienen registro de sesión y mantienen su propio nivel mediante `checkCommandChannelLine()`. `DISABLE_SERIAL_AUTHENTICATION` (ON de forma predeterminada) concede `admin` a toda línea de clase serie y desactiva también la autenticación en el canal del dispositivo USB CDC (acceso físico de confianza). `[ESP500]LOGOUT` cierra la sesión. Consulte [esp3d_x_stream_authentication.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_x_stream_authentication.md).

---

## Referencia de comandos

Los comandos se agrupan por área funcional. Cada grupo se compila o se excluye mediante banderas de función de CMake definidas en `CMakeLists.txt` y convertidas en definiciones del preprocesador C por `cmake/features.cmake`. Las exclusiones mutuas se aplican en `cmake/sanity_check.cmake`.

Las descripciones y las guardas siguientes proceden del comentario de cabecera de cada manejador (`main/core/commands/espNNN.cpp`) y de los bloques `#if` que rodean su `case` en `ESP3DCommands::execute_internal_command()`. Los nombres de función eliminan el prefijo `ESP3D_` y el sufijo `_FEATURE`.

### Comandos del sistema

| Comando | Guarda | Descripción |
|---|---|---|
| `[ESP0]` | — | Ayuda: lista los comandos, o `[ESP0]<command>` para uno |
| `[ESP290]` | `DISPLAY` | Retardo / pausa (ms) |
| `[ESP400]` | — | Obtiene todos los ajustes de ESP3D (JSON, admin) |
| `[ESP401]` | — | Establece un ajuste: `P=<position> T=<type> V=<value>` |
| `[ESP402]` | `SD_CARD` + `UPDATE` | Obtiene / establece "check update at boot" (ON / OFF) |
| `[ESP420]` | — | Estado actual, incl. "NVS usage" (`used / total entries (free, namespaces)`, partición NVS predeterminada; completa cuando el espacio libre llega a aproximadamente una página, 126 entradas); `debug` añade diagnósticos (heap, `dbg:reset_reason`, variante de compilación…) |
| `[ESP421]` | `DISPLAY` | Estadísticas del grupo de memoria interna de LVGL (total / usado / pico / libre) |
| `[ESP444]` | — | `RESET` (ajustes), `RESTART`, `FACTORY` (arranque de la aplicación de fábrica, compilaciones `FACTORY`; copia de seguridad de otadata compartida con el cargador de arranque personalizado de PiBot) |
| `[ESP800]` | — | Información de firmware / destino; también recibe `time=`, `version=`, `setup=` desde la WebUI |

### Radio y red

| Comando | Guarda | Descripción |
|---|---|---|
| `[ESP100]` | `WIFI` o BT | Obtiene / establece el SSID de STA, o el nombre del dispositivo BT (`WIFI=` / `BTSERIAL=` / `BTBLE=`) |
| `[ESP101]` | `WIFI` o BT | Establece la contraseña de STA, o la contraseña de BT (`WIFI=` / `BTSERIAL=` / `BTBLE=`) |
| `[ESP102]` | `WIFI` | Modo de IP de STA (DHCP / STATIC) |
| `[ESP103]` | `WIFI` | IP estática de STA / máscara / puerta de enlace / DNS |
| `[ESP104]` | `WIFI` | Modo alternativo de STA al arrancar: `BT`, `WIFI-SETUP` (antes `CONFIG`), `OFF`, `STA` |
| `[ESP105]` / `[ESP106]` | `WIFI` | SSID del AP / contraseña del AP |
| `[ESP107]` / `[ESP108]` | `WIFI` | IP del AP / canal del AP |
| `[ESP109]` | `WIFI` | Reconexión de STA desde el modo alternativo de configuración (ON / OFF): la tarea de red busca el SSID de STA cada 2 minutos mientras ninguna estación use el AP de configuración |
| `[ESP110]` | — | Modo de radio al arrancar: `BT`, `WIFI-SETUP` (antes `CONFIG`), `STA`, `AP`, `OFF`. Se guarda en NVS y la tarea de red lo aplica de forma asíncrona: `ok` significa aceptado; compruébelo con `[ESP111]` o en la pantalla de estado de la conexión |
| `[ESP111]` | `WIFI` | IP actual (`ALL` para obtener detalles) |
| `[ESP112]` | — | Nombre de host |
| `[ESP114]` | — | Estado de la radio al arrancar (ON / OFF) |
| `[ESP115]` | — | Estado de red inmediato (ON / OFF), aplicado de forma asíncrona como `[ESP110]` |
| `[ESP410]` | `WIFI` o BT | Búsqueda: APs de WiFi o dispositivos BT (`WIFI` / `BTSERIAL` / `BTBLE`) |

### Servicios web

| Comando | Guard | Descripción |
|---|---|---|
| `[ESP120]` / `[ESP121]` | `HTTP` | Estado HTTP / puerto (puertos `HTTP=` / `HTTPS=`) |
| `[ESP160]` | `HTTP` + `WS_SERVER_SERVICE` | Estado del servidor WebSocket: ON / OFF / CLOSE |
| `[ESP190]` | `HTTP` + `WEBDAV_SERVICES` | Estado de WebDAV |

### Transportes CNC-over-IP

| Comando | Guard | Descripción |
|---|---|---|
| `[ESP130]` / `[ESP131]` | `SOCKET_SERVER` | Estado / puerto del servidor de socket (telnet) |
| `[ESP132]` / `[ESP133]` | `SOCKET_CLIENT` o `WS_CLIENT_SERVICE` | Dirección de destino del cliente (IP o nombre de host) / puerto |
| `[ESP134]` | `SOCKET_CLIENT` o `WS_CLIENT_SERVICE` | Estado del cliente CNC-over-IP (ON / OFF), simétrico a `[ESP130]` |
| `[ESP135]` | `WS_CLIENT_SERVICE` | Subprotocolo del cliente WebSocket (0 ninguno, 1 webui-v3, 2 esp3d-v1, 3 arduino) |
| `[ESP455]` | `IP_CNC_CLIENT` + `MDNS` | Descubrir servicios CNC-over-IP mediante mDNS (`_telnet._tcp`, `_ws._tcp`) |

Consulte [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) para conocer el modelo de ciclo de vida del transporte.

### Hora `[TIMESTAMP]`

| Comando | Descripción |
|---|---|
| `[ESP140]` | Sincronizar / ajustar / obtener la hora: servidores NTP `srv1..3`, zona horaria, `sync` |

### Cámara `[HTTP + CAMERA]`

| Comando | Descripción |
|---|---|
| `[ESP170]` | Ajustar un parámetro de la cámara / listar todos los valores |
| `[ESP171]` | Guardar una imagen en una ruta / nombre de archivo |

#### ESP171 — Instantánea de la cámara

```
[ESP171] path=<target_path> filename=<target_filename> pwd=<password>
```

- Ambos parámetros son opcionales. Valores predeterminados: path = fecha de hoy (`YYYY-MM-DD`), filename = marca de tiempo Unix + `.jpg`.
- Las fechas se derivan con `localtime_r()` — requiere `ESP3D_TIMESTAMP_FEATURE` o un reloj de sistema válido.
- Falla con `"No camera initialized"` si `esp3d_camera.started()` devuelve false.
- Delega la captura real en `esp3d_camera.handle_snap()`.
- Autenticación mínima: `user`.

### Tarjeta SD `[SD_CARD]`

| Comando | Guardián | Descripción |
|---|---|---|
| `[ESP200]` | — | Estado de la tarjeta SD; `RELEASE`, `REFRESH` |
| `[ESP202]` | `SD_INTERFACE_TYPE == 0` (SPI) | Factor de velocidad de la SD (1 2 4 6 8 16 32) |

### Sensor `[SENSOR]`

| Comando | Descripción |
|---|---|
| `[ESP210]` | Tipo de sensor, intervalo y valor actual |

### Pantalla / UI `[DISPLAY]`

| Comando | Guardián | Descripción |
|---|---|---|
| `[ESP214]` | `HAS_STATUS_BAR` | Escribe un texto en la barra de estado de la pantalla |
| `[ESP216]` | `SNAPSHOT` | Captura de pantalla: `SNAP [name=<file>]` (`/screenshots/<file>.raw`, si no, `/snapshot<millis>.raw`) |
| `[ESP250]` | `BUZZER` | Reproduce un sonido: `F=<frequency> D=<duration>` |
| `[ESP270]` | `BRIGHTNESS_CONTROL` | Brillo (0–100) |
| `[ESP280]` | — | Orientación (0 / 90 / 180 / 270) |
| `[ESP281]` | — | Tema (1..THEME_COUNT) |
| `[ESP460]` | — | Idioma de la UI; `DUMP` genera una plantilla de paquete de traducción (todas las etiquetas) |

### Lua `[LUA_INTERPRETER]`

| Comando | Descripción |
|---|---|
| `[ESP300]` | Ejecuta un script de Lua de forma asíncrona (admin) |
| `[ESP301]` | Estado del script; `action=PAUSE` / `RESUME` / `ABORT` |

### Descubrimiento `[MDNS]`

| Comando | Descripción |
|---|---|
| `[ESP450]` | Lista los dispositivos ESP3D encontrados en la red |

### Autenticación `[AUTHENTICATION]`

| Comando | Descripción |
|---|---|
| `[ESP500]` | Estado de la autenticación / inicio de sesión (`pwd=`); `[ESP500]LOGOUT` cierra la sesión |
| `[ESP510]` | Tiempos de espera por inactividad de la sesión en minutos (0–255, 0 = sin caducidad): `HTTP=` (sesión web) y `STREAM=` (telnet, `/wsdata`) |
| `[ESP550]` | Cambiar la contraseña de admin |
| `[ESP555]` | Cambiar la contraseña de usuario |

### Notificaciones `[NOTIFICATIONS]`

| Comando | Descripción |
|---|---|
| `[ESP600]` | Enviar una notificación |
| `[ESP610]` | Ajustes de notificaciones: `type=` NONE / PUSHOVER / EMAIL / IFTTT / WHATSAPP / HOMEASSISTANT, tokens, ajustes |

### Archivos y transmisión

| Comando | Guardián | Descripción |
|---|---|---|
| `[ESP700]` | — | Leer / transmitir / procesar un archivo (transmisión de gcode host) |
| `[ESP701]` | — | Consultar y controlar la transmisión de `[ESP700]`: `action=PAUSE` / `RESUME` / `ABORT` / `ABORT_ALL` |
| `[ESP702]` | — | Scripts que se ejecutan cuando la transmisión se pausa / detiene / reanuda |
| `[ESP710]` | — | Formatear el sistema de archivos de la memoria flash (`FORMATFS`) |
| `[ESP720]` | — | **Listar el sistema de archivos de la memoria flash** |
| `[ESP730]` | — | Acción sobre el sistema de archivos de la memoria flash (`<Action>=<path>`) |
| `[ESP740]` | `SD_CARD` | **Listar el sistema de archivos de la SD** |
| `[ESP750]` | `SD_CARD` | Acción sobre el sistema de archivos de la SD |
| `[ESP780]` | — | **Listar el sistema de archivos global** |
| `[ESP790]` | — | Acción sobre el sistema de archivos global |

#### ESP720 — Listado del sistema de archivos de la memoria flash

```
[ESP720] <path> json=<no> pwd=<password>
```

- Ruta predeterminada: `/` (raíz de la partición flash).
- Requiere `flashFs.accessFS()` — se bloquea si otra tarea mantiene el mutex.
- Bucle `readdir` de dos pasadas: primero se emiten los directorios y después los archivos.
- Informa de: número de archivos, número de directorios, espacio total / usado / libre.
- Marcas de tiempo opcionales por archivo cuando `ESP3D_TIMESTAMP_FEATURE` está activado.
- La respuesta se transmite como `head` → N × `core` → `tail` para evitar asignaciones grandes individuales.
- Los valores de espacio se formatean con `esp3d_string::formatBytes()`.

#### ESP740 — Listado del sistema de archivos SD

```
[ESP740] <path> json=<no> pwd=<password>
```

- El mismo patrón de transmisión en dos pasadas que ESP720, usando `sd.accessFS()` / `sd.readdir()`.
- El espacio se informa como `uint64_t` (las tarjetas SD pueden superar los 4 GB).
- Cadenas de error distintas: `"SD busy"` cuando `sd.getState() == ESP3DSdState::busy`, `"No SD"` en caso contrario.

#### ESP780 — Listado global del sistema de archivos

```
[ESP780] <path> json=<no> pwd=<password>
```

- Funciona con `ESP3DGlobalFileSystem` — el VFS unificado que enruta las rutas a Flash o SD según el prefijo de montaje.
- Utiliza un bloqueo consciente de la ruta: `globalFs.accessFS(path)` / `globalFs.releaseFS(path)`.
- Mismo formato de salida que ESP720/ESP740; la consulta de espacio pasa la ruta para su resolución por punto de montaje.
- Cadena de error en caso de fallo: `"Filesystem not available"`.

### Serie, USB y cliente de salida

| Comando | Guard | Descripción |
|---|---|---|
| `[ESP900]` | `SERIAL` | Estado de la comunicación serie: ENABLE / DISABLE |
| `[ESP901]` | — | Velocidad de baudios serie (UART0; `UART0=` explícito) |
| `[ESP902]` | `USB_SERIAL` | Velocidad de baudios serie USB (OTG host) |
| `[ESP935]` | `USB_CDC_DEVICE` | Cliente nativo de dispositivo USB CDC: ENABLE / DISABLE (se aplica en el próximo arranque) / CLOSE (se detiene hasta el arranque o ENABLE) |
| `[ESP950]` | BT, serie USB, socket… | Cliente de salida predeterminado: `SERIAL`, `USB-OTG` (antes `USB`, sigue aceptándose), `USB-CDC`, `BTSERIAL`, `BTBLE`, `SOCKET`, `WSOCK`, `UARTEXT` |

### Sonido `[BUZZER]`

| Comando | Descripción |
|---|---|
| `[ESP910]` | Estado del sonido: ENABLE / DISABLE |

---

## Listado de directorios — Flujo de datos en streaming

ESP720, ESP740 y ESP780 comparten un patrón interno idéntico. Este es el flujo canónico tomando ESP720 como ejemplo:

```
ESP720 called
      │
      ▼
flashFs.accessFS() ─── fail ──► dispatchAnswer(error)
      │
      ▼
flashFs.opendir(path) ── fail ──► dispatchAnswer("Cannot open")
      │
      ▼
dispatch(msg, head)
    "Directory on Flash : /\n"  or  JSON header with path
      │
      ▼
flashFs.getSpaceInfo()
      │
      ▼
readdir pass 1 — directories only
  for each DT_DIR entry:
      dispatch(newMsg, core)
          "[dirname]\n"  or  JSON dir object  {"name":"…","size":"-1"}
      │
      ▼
flashFs.rewinddir()
      │
      ▼
readdir pass 2 — files only
  for each non-DT_DIR entry:
      flashFs.stat()   ← size + mtime
      dispatch(newMsg, core)
          "name  date  size\n"  or  JSON file object
      │
      ▼
dispatch(newMsg, tail)
    totals + space summary  or  JSON closing with total/used/occupation
      │
      ▼
flashFs.closedir()
flashFs.releaseFS()
```

---

## Estado de comandos por transporte

El módulo mantiene `_lastESP3DCmdOrigin` (un `ESP3DClientType`) para rastrear qué transporte envió el comando `[ESPxxx]` más reciente. Esto evita que un salto de línea final que llega por un transporte (por ejemplo, serie) se descarte porque otro transporte (por ejemplo, BT) acaba de completar un comando.

El manejador RX de cada transporte se ejecuta en una única tarea dedicada, por lo que el estado indexado por origen elimina el entrelazado entre transportes. El enum ocupa un byte, de modo que las lecturas y escrituras no se corrompen sin un bloqueo explícito.

---

## Prioridad de mensajes

Los comandos inyectados por la interfaz del mando (tarea LVGL) usan `ESP3DMessagePriority::high` y se colocan al frente de la cola TX mediante `addFrontTxData()`. Los comandos que llegan desde un terminal remoto usan prioridad normal y se añaden al final con `addTxData()`.

Consulte [esp3d_message_priority_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_message_priority_system.md) para conocer el modelo completo de prioridades.

---

## Dependencias de componentes

| Dependencia | Se usa para |
|---|---|
| `ESP3DClient` / `ESP3DMessage` (`esp3d_core.md`) | Gestión de la cola base de mensajes, `copyMsgInfos()`, `newMsg()` |
| `ESP3DAuthentication` | Aplicación de niveles, tokens de sesión |
| `ESP3DSettings` (`esp3d_core.md`) | Lectura/escritura de ajustes respaldados por NVS para ESP400/ESP401 y ajustes por comando |
| `ESP3DValues` (`values.md`) | Publicación de actualizaciones de valores en tiempo de ejecución observables por la interfaz |
| `ESP3DFlash` | Operaciones del sistema de archivos flash interno (ESP700–ESP730) |
| `ESP3DSD` | Operaciones del sistema de archivos de la tarjeta SD (ESP740, ESP750) |
| `ESP3DGlobalFileSystem` | VFS unificada (ESP780, ESP790) |
| `esp3d_camera` | Instantánea de la cámara (ESP171) |
| `ESP3DSound` (`esp3d_sound`, [buzzer.md](buzzer.md)) | Reproducción de sonido y estado de activación (ESP250, ESP910) |
| `UIManager` / LVGL | Barra de estado, tema, idioma (ESP214, ESP280, ESP281) |
| `ESP3DmDNS` | Descubrimiento de servicios (ESP450, ESP455) |
| `ESP3DNotificationsService` | Notificaciones push (ESP600, ESP610) |
| `TimeService` | Sincronización NTP, marcas de tiempo (ESP140, listados de archivos) |
| `EspLuaEngine` (`lua_engine.md`) | Ejecución de scripts Lua (ESP300, ESP301) |
| `esp3d_log` | `esp3d_log()` / `esp3d_log_e()` en todos los manejadores |

---

## Referencia de indicadores de función

| Define del preprocesador C | Comandos habilitados |
|---|---|
| `ESP3D_WIFI_FEATURE` | ESP100–109, ESP111, ESP410 (ESP110, ESP112, ESP114, ESP115 se compilan siempre) |
| `ESP3D_BT_SERIAL_FEATURE` o `ESP3D_BT_BLE_FEATURE` | ESP100, ESP101, ESP410, ESP950 |
| `ESP3D_HTTP_FEATURE` | ESP120, ESP121, ESP160, ESP170, ESP171, ESP190 |
| `ESP3D_SOCKET_SERVER_FEATURE` | ESP130, ESP131 |
| `ESP3D_SOCKET_CLIENT_FEATURE` o `ESP3D_WS_CLIENT_SERVICE_FEATURE` | ESP132–134 |
| `ESP3D_WS_CLIENT_SERVICE_FEATURE` | ESP135 |
| `ESP3D_TIMESTAMP_FEATURE` | ESP140; marcas de tiempo de archivos en ESP720/ESP740/ESP780 |
| `ESP3D_CAMERA_FEATURE` | ESP170, ESP171 |
| `ESP3D_WEBDAV_SERVICES_FEATURE` | ESP190 |
| `ESP3D_SD_CARD_FEATURE` | ESP200, ESP202, ESP402, ESP740, ESP750 |
| `ESP3D_SENSOR_FEATURE` | ESP210 |
| `ESP3D_DISPLAY_FEATURE` | ESP214, ESP216, ESP250, ESP270, ESP280, ESP281, ESP290, ESP421, ESP460 |
| `ESP3D_HAS_STATUS_BAR` | ESP214 |
| `ESP3D_SNAPSHOT_FEATURE` | ESP216 |
| `ESP3D_BUZZER_FEATURE` | ESP250, ESP910 |
| `ESP3D_BRIGHTNESS_CONTROL_FEATURE` | ESP270 |
| `ESP3D_AUTHENTICATION_FEATURE` | ESP500, ESP510, ESP550, ESP555; protección de autenticación en todos los manejadores |
| `ESP3D_NOTIFICATIONS_FEATURE` | ESP600, ESP610 |
| `ESP3D_USB_SERIAL_FEATURE` | ESP902, ESP950 |
| `ESP3D_USB_CDC_DEVICE_FEATURE` | ESP935; valor `USB-CDC` de ESP950 |
| `ESP3D_SERIAL_FEATURE` | ESP900 |
| `ESP3D_UPDATE_FEATURE` + `ESP3D_SD_CARD_FEATURE` | ESP402 |
| `ESP3D_MDNS_FEATURE` | ESP450 |
| `ESP3D_IP_CNC_CLIENT_FEATURE` + `ESP3D_MDNS_FEATURE` | ESP455 |
| `ESP3D_LUA_INTERPRETER_FEATURE` | ESP300, ESP301 |
| `ESP3D_FACTORY_FEATURE` | valor `FACTORY` de ESP444 (`rebootToFactory()`) |
| `SD_INTERFACE_TYPE == 0` | ESP202 |
| `ESP3D_UART_EXT_FEATURE` | ESP950 |

Las reglas de restricciones de compilación se aplican en `cmake/sanity_check.cmake`; por ejemplo, `SOCKET_CLIENT_SERVICE` y `WEBUI_SERVER` son mutuamente excluyentes. Consulte `docs/features/feature_resource_matrix.md` y `docs/features/features.md` para ver la matriz completa de SKU × función.

---

## Documentación relacionada

| Documento | Contenido |
|---|---|
| [esp3d_core.md](esp3d_core.md) | `ESP3DClient`, `ESP3DMessage`, `ESP3DSettings`, `ESP3DX` — los tipos básicos de la plataforma sobre los que se construye este módulo |
| [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | Ciclo de vida del transporte, códigos de estado, asignación del nivel de autenticación por transporte |
| [esp3d_message_priority_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_message_priority_system.md) | Detalles de la cola de comandos de alta prioridad frente a la normal |
| [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | Cómo el procesador de comandos reenvía los mensajes no ESP (GCode) |
| [gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) | Máquina de estados del flujo GCode que se ejecuta junto al despacho de comandos |
| [shared_sd_mechanism_V2.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md) | Bloqueo del acceso a SD que usan ESP740/ESP750 |
| [websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md) | Estructura de los comandos WebSocket y el protocolo JSON que emite este módulo |
| [authentication_lifecycle.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md) | Ciclo de vida completo del servicio de autenticación |
