---
title: "Módulo de autenticación"
---

# Módulo de autenticación

Documentación de referencia de `main/modules/authentication/`. Cubre las estructuras
de datos, la API completa de `ESP3DAuthenticationService`, la mecánica de las
sesiones, los ajustes de NVS y los puntos de integración. Para el ciclo de vida del
servicio, la orquestación por `ESP3DNetworkServices` y la purga defensiva por
servicio, consulte
[authentication_lifecycle.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md).

---

## Indicador de funcionalidad en tiempo de compilación

```cmake
# CMakeLists.txt
option(ESP3D_AUTHENTICATION_FEATURE ...)
```

| `ESP3D_AUTHENTICATION_FEATURE` | Efecto |
|---|---|
| **ON** | La autenticación completa basada en sesiones está activa. Las contraseñas y el tiempo de espera se cargan desde NVS. Todas las API de gestión de sesiones se compilan. |
| **OFF** | Cada comprobación de autenticación devuelve sin condiciones `ESP3DAuthenticationLevel::admin`. Sin sesiones, sin mutex, sin lecturas de NVS. Cero sobrecarga en tiempo de ejecución. |

El indicador se comprueba con `#if ESP3D_AUTHENTICATION_FEATURE` en todo el módulo
y en cada manejador de comandos (`esp0.cpp`, `esp550.cpp`, `esp555.cpp`,
`esp510.cpp`, …).

---

## Niveles de autenticación

Definido en `main/modules/authentication/esp3d_authentication_types.h`:

```cpp
enum class ESP3DAuthenticationLevel : uint8_t {
  guest,            // unauthenticated / unknown
  user,             // logged in as the user account
  admin,            // logged in as the admin account
  not_authenticated,
};
```

El orden `guest < user < admin` se usa implícitamente en los manejadores de comandos:
un comando que requiere `admin` rechaza cualquier nivel inferior.

Cuando `ESP3D_AUTHENTICATION_FEATURE` está en **OFF**, `getAuthenticatedLevel()`
siempre devuelve `admin` independientemente del argumento de contraseña, por lo que
todos los comandos son accesibles sin credenciales.

---

## Estructuras de datos

### `ESP3DAuthenticationRecord`

Definido en `main/modules/authentication/esp3d_authentication_records.h`.
Activo solo cuando `ESP3D_AUTHENTICATION_FEATURE` está en ON.

```cpp
struct ESP3DAuthenticationRecord {
  ESP3DAuthenticationLevel level;   // granted level for this session
  int socket_id;                    // underlying socket fd (-1 = any)
  ESP3DClientType client_type;      // which service owns this session
  char session_id[25];              // 24-char hex string + NUL
  int64_t last_time;                // esp3d_hal::millis() at record creation
};
```

**`client_type`** discrimina las sesiones de distintos transportes que comparten
la misma lista. Valores actuales utilizados:

| `ESP3DClientType` | Servicio que crea el registro |
|---|---|
| `webui` | Manejador de inicio de sesión HTTP (`esp3d_login.cpp`), cookie `ESP3D_SESSIONID` |
| `webui_websocket` | Endpoint WebSocket `/ws` (`esp3dWsWebUiService`) |
| `websocket_server` | Endpoint WebSocket `/wsdata` (`esp3dWsServerDataService`) |
| `socket_server` | Servidor Telnet / socket sin procesar (`esp3d_socket_server.cpp`) |

**`last_time`** se establece a `esp3d_hal::millis()` al crear el registro y se
actualiza con la actividad, por lo que ambos tiempos de espera son tiempos de
espera de **inactividad**: el servicio HTTP lo actualiza en cada solicitud
autenticada (y el `PING` de la WebUI en `/ws`), y los clientes de stream en cada
línea o frame recibido mediante `touchRecord()`.

**Coste de memoria**: ~50 bytes por registro (estructura de tamaño fijo, sin
asignación en el heap por campo). Con `MAX_SESSION_RECORDS = 10`, la lista de
sesiones consume como máximo ~500 bytes del heap, incluido el overhead de los nodos
de `std::list`; aceptable incluso en la configuración de Bluetooth peor de los
casos (~10 KB de heap libre).

---

## `ESP3DAuthenticationService`

Singleton declarado `extern` en `esp3d_authentication.h`:

```cpp
extern ESP3DAuthenticationService esp3dAuthenthicationService;
```

La instancia se define en `esp3d_authentication.cpp`. No cree instancias
adicionales: el mutex, la lista de sesiones y las contraseñas son locales de la
instancia.

### API del ciclo de vida

| Método | Qué hace |
|---|---|
| `begin()` | Lee `_admin_pwd`, `_user_pwd`, `_session_timeout` y `_stream_session_timeout` (a14) desde NVS. **No** toca `_sessions`. |
| `handle()` | Llama a `purgeExpiredSessions()`. Se llama en cada ciclo del bucle desde `ESP3DNetworkServices::handle()`. |
| `end()` | Borra las contraseñas y llama a `clearAllSessions()`. |

Solo `ESP3DNetworkServices` las llama: HTTP, WebSocket y el servidor de socket no
las llaman directamente. Consulte
[authentication_lifecycle.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md) para ver la secuencia completa
de orquestación.

### Verificación de contraseñas

```cpp
ESP3DAuthenticationLevel getAuthenticatedLevel(const char *pwd = nullptr);
bool isAdmin(const char *pwd);
bool isUser(const char *pwd);
```

`getAuthenticatedLevel()` comprueba primero admin y después user, y devuelve
`guest` si ninguno coincide. Tanto `isAdmin()` como `isUser()` devuelven `false`
con un argumento `nullptr`. Con la función en OFF siempre devuelven `true` /
`admin`.

Las contraseñas se comparan con `std::string::operator==`: coincidencia exacta,
sensible a mayúsculas y binaria frente al valor almacenado en NVS.

### Generación del ID de sesión

```cpp
const char *create_session_id(struct sockaddr_storage source_addr,
                               int socketId);
```

Genera una cadena hexadecimal de 24 caracteres en mayúsculas a partir de **12 bytes
del generador aleatorio por hardware** (`esp_fill_random()`, 96 bits aleatorios).
Desde a14 no entra nada predecible: ni `millis()`, ni IP ni socket (el ID anterior
mezclaba 8 bytes aleatorios con 4 bytes de `millis()`). La longitud sigue siendo
24, como comprueban el analizador de cookies, `clearSession()` y el handshake de
`/ws`. `esp_random()` es un generador aleatorio real mientras WiFi o BT estén
activados, lo que siempre ocurre cuando se puede crear una sesión de red.

El resultado se escribe en un búfer `static char[25]`: **no es seguro para hilos ni
reentrante**. Quien llama debe copiar el puntero devuelto antes de cualquier otra
llamada. Los parámetros `source_addr` y `socketId` se aceptan por compatibilidad de
la API, pero no se usan.

### API de gestión de sesiones

Todos los métodos son operaciones nulas o devuelven valores predeterminados seguros
cuando `ESP3D_AUTHENTICATION_FEATURE` está en OFF.

#### Crear

```cpp
bool createRecord(const char *sessionId, int socketId,
                  ESP3DAuthenticationLevel level,
                  ESP3DClientType client_type);
```

Devuelve `false` si `sessionId` es nulo, vacío o más largo de 24 caracteres.
Adquiere `_sessions_mutex` y después:

1. Llama a `purgeExpiredSessions_nolock()` para reducir la lista antes de insertar.
2. Si `_sessions.size() >= MAX_SESSION_RECORDS` (10), expulsa el registro con el
   `last_time` más pequeño de todos los tipos de cliente.
3. Añade el nuevo registro al final de `_sessions`.

#### Leer

```cpp
ESP3DAuthenticationRecord *getRecord(const char *sessionId);
ESP3DAuthenticationRecord *getRecord(int socketId,
                                     ESP3DClientType client_type);
```

Ambos devuelven un puntero sin procesar a la lista, o `NULL` si no hay
coincidencia. El puntero solo es válido mientras no se ejecute un `clearSession()`
o `clearAllSessions()` concurrente. Úselo de inmediato dentro del ámbito del mismo
manejador de solicitudes.
`getRecord(-1, client_type)` coincide con cualquier socket cuando `socketId == -1`.

#### Actualizar

```cpp
bool updateRecord(int socketId, ESP3DClientType client_type,
                  ESP3DAuthenticationLevel newlevel);
```

Actualiza el campo `level` del primer registro que coincida. Devuelve `false` si no
se encuentra ninguna coincidencia.

#### Borrar — sesión única

```cpp
bool clearSession(const char *sessionId);
bool clearSession(int socketId, ESP3DClientType client_type);
```

`clearSession(sessionId)` requiere exactamente una cadena de 24 caracteres;
devuelve `false` en caso contrario. `clearSession(socketId, client_type)` elimina
**todos** los registros que coincidan con el par y devuelve `true` si se ha
eliminado al menos uno.

#### Borrar — masivo

```cpp
void clearSessions(ESP3DClientType client_type);
void clearAllSessions();
```

`clearSessions(type)` lo llama cada servicio desde su propio `end()` para purgar su
grupo. `clearAllSessions()` lo llama `ESP3DNetworkServices::end()`.

#### Comprobaciones seguras para streams (a14)

```cpp
bool touchRecord(const char *sessionId, ESP3DAuthenticationLevel &level,
                 int64_t *idle_ms = nullptr);
bool isValidSession(const char *sessionId, ESP3DClientType client_type);
uint64_t timeoutFor(ESP3DClientType client_type);
```

- `touchRecord()`: búsqueda, comprobación de caducidad y actualización **bajo un
  único bloqueo**, por lo que ningún puntero de registro sale del servicio.
  Devuelve `true` y el nivel cuando la sesión es válida (su temporizador de
  inactividad se reinicia; `idle_ms` da el tiempo de inactividad antes de esta
  actualización, que se usa para la respuesta al `PING` de la WebUI). Un registro
  caducado que `handle()` aún no haya purgado se borra y se devuelve `false`. Lo
  usan los servicios WebSocket y telnet en cada línea / frame.
- `isValidSession()`: comprobación de solo lectura de una sesión de este tipo de
  cliente; **no** reinicia el temporizador (la usan las comprobaciones periódicas
  de `/ws`: ni los datos salientes ni una comprobación pueden mantener viva una
  sesión).
- `timeoutFor()`: el tiempo de espera de stream para `socket_server` (telnet) y
  `websocket_server` (`/wsdata`), que no tienen keepalive como el `PING` de la
  WebUI; el tiempo de espera HTTP para los demás tipos de cliente.

Consulte [esp3d_x_stream_authentication.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_x_stream_authentication.md) para el modelo
por línea.

#### Contar

```cpp
uint8_t activeSessionsCount(ESP3DClientType type);
```

Devuelve el número de registros del tipo de cliente indicado. No distingue entre
los registros caducados pero aún no purgados y los activos.

### Caducidad y expulsión de sesiones

Dos políticas independientes limitan la lista de sesiones:

| Política | Disparador | Regla |
|---|---|---|
| **Caducidad basada en tiempo** | Periódica mediante `handle()` → `purgeExpiredSessions()` | Elimina todo registro donde `millis() − last_time ≥ timeoutFor(client_type)`. Un tiempo de espera de `0` desactiva la caducidad solo para ese tipo de sesión. |
| **Expulsión por capacidad** | En `createRecord()` cuando `size >= 10` | Expulsa el registro con el `last_time` más pequeño, independientemente del tipo de cliente. |

El getter del tiempo de espera convierte los minutos almacenados en milisegundos:

```cpp
uint64_t getSessionTimeout()       { return 60 * 1000 * _session_timeout; }        // HTTP / WebUI
uint64_t getStreamSessionTimeout() { return 60 * 1000 * _stream_session_timeout; } // telnet, /wsdata
```

Ambos se ajustan con `[ESP510]` (`HTTP=` / `STREAM=`, minutos, 0–255). Desde a14 la
purga ya no sale antes cuando el tiempo de espera HTTP es 0: cada registro se
comprueba contra su propio tiempo de espera.

### Seguridad entre hilos

`_sessions_mutex` (un `pthread_mutex_t` de POSIX) serializa cada lectura y escritura
sobre `_sessions`.

- Adquirir, operar, liberar: no se llama a ningún servicio externo mientras el
  mutex está retenido. Las llamadas a `esp3d_log` dentro del bloqueo son
  aceptables.
- `purgeExpiredSessions_nolock()` es la variante sin bloqueo, que se llama solo
  desde dentro de `createRecord()`, que ya retiene el mutex.
- `getRecord()` devuelve un puntero sin procesar después de liberar el mutex. Es un
  residuo TOCTOU conocido y aceptado: quien llama usa el puntero de inmediato dentro
  del mismo manejador de solicitudes, donde no se espera ninguna limpieza
  concurrente. Las rutas de stream usan en su lugar `touchRecord()` /
  `isValidSession()` (ningún puntero sale del servicio).

---

## Ajustes de NVS

Activos solo cuando `ESP3D_AUTHENTICATION_FEATURE` está en ON.
Definidos en `main/core/includes/esp3d_settings_defs.inc`:

| Índice del ajuste | Tipo | Predeterminado | Descripción |
|---|---|---|---|
| `esp3d_admin_password` | string | `"admin"` | Contraseña de nivel admin |
| `esp3d_user_password` | string | `"user"` | Contraseña de nivel user |
| `esp3d_session_timeout` | uint8 | `0` | Tiempo de espera de inactividad de la sesión HTTP en minutos; `0` = nunca caduca |
| `esp3d_stream_session_timeout` (a14) | uint8 | `0` | Tiempo de espera de inactividad de stream (telnet, `/wsdata`) en minutos, clave de NVS `auth_stream_to`, INI `[services] Stream_session_timeout`; `0` = nunca caduca |

**Comandos ESP que leen/escriben estos ajustes:**

| Comando | Ajuste afectado |
|---|---|
| `ESP550` | Contraseña de admin (lectura/escritura) |
| `ESP555` | Contraseña de user (lectura/escritura) |
| `ESP510` | Tiempo de espera de sesión (lectura/escritura) |
| `ESP400` / `ESP401` | Volcado / escritura masiva de ajustes (incluye los tres) |

`begin()` debe llamarse después de cualquier cambio de contraseña o de tiempo de
espera para recargar los valores en memoria desde NVS. Hoy, un reinicio completo de
la red (`ESP3DNetworkServices::end()` + `begin()`) es la única ruta de código que
lo provoca.

## Puntos de integración

### Servicio HTTP (`ESP3DHttpService`)

- Crea sesiones mediante `createRecord()` cuando el inicio de sesión se realiza
  correctamente; el ID de sesión se envía como cookie `ESP3D_SESSIONID`.
- Busca las sesiones mediante `getRecord(sessionId)` en cada solicitud autenticada.
- Llama a `clearSession(sessionId)` al cerrar la sesión de forma explícita.
- Llama a `clearSessions(ESP3DClientType::webui)` desde su propio `end()`.

Las sesiones HTTP se basan en cookies y sobreviven al socket TCP subyacente, por lo
que el borrado masivo en `ESP3DHttpService::end()` es necesario además de cualquier
limpieza por socket.

### Servicio WebSocket (`ESP3DWsService`)

Dos instancias comparten `ESP3DWsService`, diferenciadas por `authClientType()`:
`webui_websocket` para `/ws` y `websocket_server` para `/wsdata`.
`pushMsgToRxQueue()` llama a `createRecord()` y etiqueta el `origin` del mensaje
resultante con el mismo `ESP3DClientType`, lo que garantiza que las respuestas a los
comandos se enruten de vuelta al endpoint correcto en lugar de al grupo de difusión
equivocado. Cada instancia llama a `clearSessions(authClientType())` desde su propio
`end()`.

Consulte [authentication_lifecycle.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md)
§"Client types sharing the session list" y
[websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md)
para obtener la explicación completa del enrutamiento.

### Servidor de sockets / Telnet (`ESP3DSocketServer`)

- Crea sesiones mediante `createRecord()` al conectarse (`ESP3DClientType::socket_server`).
- Busca las sesiones mediante `getRecord(socketId, socket_server)`.
- Llama a `clearSession(socketId, socket_server)` al desconectarse.
- Llama a `clearSessions(ESP3DClientType::socket_server)` desde su propio `end()`.

### Interfaz de ajustes

`onNetworkAuthClick` en
`main/display/cnc/screens/settings_list_screen.cpp` abre la pantalla de entrada de
PIN para cambiar la contraseña de administrador. Tras guardar, el valor se escribe en
NVS mediante `ESP550`; un reinicio completo de la red lo aplica.

---

## Documentación relacionada

- [authentication_lifecycle.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md) — orquestación
  de los servicios, secuenciación de `begin()`/`end()`, purga defensiva por servicio
  y la corrección del enrutamiento por tipo de cliente.
- [websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md) — enrutamiento de los
  endpoints de WebSocket y cómo `authClientType()` conecta la autenticación con el
  envío de mensajes.
- [websockets_protocol_V2_0_draft.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/websockets_protocol_V2_0_draft.md) — mejoras
  planificadas en la autenticación de WebSocket (borrador `esp3d-v2`).
- [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) — ciclo de vida más
  amplio de los servicios de red que controla `ESP3DNetworkServices::begin()`/`end()`.
- [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) — orientación sobre el
  presupuesto de memoria heap y la fragmentación, relevante para el dimensionamiento
  de la lista de sesiones.
