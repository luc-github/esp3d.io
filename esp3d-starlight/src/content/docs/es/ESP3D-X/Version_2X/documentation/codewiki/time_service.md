---
title: "Time Service — Referencia de ESP3D-X"
---

# Time Service — Referencia de ESP3D-X

Protección: `ESP3D_TIMESTAMP_FEATURE`

El servicio de tiempo gestiona la sincronización del reloj del sistema. Cuando está habilitado, puede sincronizarse mediante NTP (hora de Internet) o aceptar una marca de tiempo proporcionada manualmente. Pertenece al grupo **Network & Web Services** y requiere una conexión WiFi STA activa para funcionar con NTP.

---

## Archivos

| Archivo | Función |
|---|---|
| `main/modules/time/esp3d_time_service.h` | Declaración de la clase `TimeService` |
| `main/modules/time/esp3d_time_service.cpp` | Implementación completa |

---

## Instancia global

```cpp
extern TimeService esp3dTimeService;
```

Un único singleton definido en el archivo `.cpp`. Todas las llamadas usan esta instancia directamente.

---

## Declaración de la clase

```cpp
class TimeService final {
 public:
  TimeService();
  ~TimeService();
  bool begin();
  void end();
  void handle();
  const char* getCurrentTime();
  const char* getTimeZone();
  bool updateTimeZone(bool fromsettings = false);
  bool setTime(const char* stime);
  bool setTimeZone(const char* stime);
  bool started();
  bool isInternetTime(bool readfromsettings = false);
 private:
  int _get_time_zone_offset_min();
  bool _started;
  uint64_t _dispatch_time;
  bool _is_internet_time;
  std::string _time_zone;
  std::string _server_url[CONFIG_LWIP_SNTP_MAX_SERVERS];
  uint8_t _server_count;
};
```

---

## Ciclo de vida

### `begin()` → `bool`

1. Llama a `end()` sin condiciones para restablecer cualquier estado anterior.
2. Aplica la zona horaria actual mediante `updateTimeZone(true)` independientemente del ajuste de hora de Internet.
3. Si `esp3d_use_internet_time` **no** está establecido, devuelve `true` de inmediato (modo manual: zona horaria aplicada, SNTP no iniciado).
4. Comprueba el modo de red activo. NTP solo se inicia en el **modo WiFi STA** (`ESP3DNetworkMode::wifi_sta`). Todos los demás modos —off, AP, AP-config, AP-limited, BT-serial, BT-BLE— devuelven `false`.
5. Carga las URL de los servidores NTP desde las claves NVS `esp3d_time_server1`, `esp3d_time_server2`, `esp3d_time_server3` (hasta `CONFIG_LWIP_SNTP_MAX_SERVERS` servidores; se omiten las cadenas vacías).
6. Configura `SNTP_OPMODE_POLL` y `SNTP_SYNC_MODE_IMMED`, registra cada servidor y llama a `esp_sntp_init()`.
7. Registra el tick de inicio en `_dispatch_time` para comenzar la cuenta atrás del tiempo de espera.

### `handle()`

Se llama desde el bucle principal de la aplicación. Solo está activo cuando `_started` es `true` y `_dispatch_time != 0` (en espera de la sincronización NTP).

**Intervalo de sondeo:** cada `TIMEOUT_NTP_REFRESH` = **5 000 ms**.

En cada sondeo:
- Llama a `time(nullptr)` y comprueba si el resultado es posterior a 1970 (`> 0`).
- Con una hora válida: formatea la marca de tiempo y la envía a `ESP3DValuesIndex::status_bar_label` (cuando `ESP3D_HAS_STATUS_BAR` está definido) y después establece `_dispatch_time = 0` para detener el sondeo.
- Al producirse un tiempo de espera (`elapsed > TIMEOUT_NTP_REQUEST` = **180 000 ms**): registra el fallo, establece `_dispatch_time = 0` y se detiene sin volver a intentarlo.

### `end()`

Detiene SNTP (`esp_sntp_stop()`) si se había iniciado antes, restablece todos los miembros privados a sus valores predeterminados y establece `_started = false`.

---

## Constantes de tiempo

| Constante | Valor | Propósito |
|---|---|---|
| `TIMEOUT_NTP_REQUEST` | 180 000 ms (3 min) | Espera máxima para una sincronización NTP correcta después de `begin()` |
| `TIMEOUT_NTP_REFRESH` | 5 000 ms | Intervalo entre las comprobaciones de sondeo de `handle()` |

---

## Configuración de NTP

| Clave de ajuste NVS | Significado |
|---|---|
| `esp3d_use_internet_time` | `true` = sincronización NTP; `false` = solo manual |
| `esp3d_time_server1` | URL del servidor NTP primario |
| `esp3d_time_server2` | URL del servidor NTP secundario |
| `esp3d_time_server3` | URL del servidor NTP terciario |

SNTP se configura con:
- `SNTP_OPMODE_POLL` — sondeo periódico
- `SNTP_SYNC_MODE_IMMED` — aplica la hora recibida de inmediato (no mediante un ajuste gradual)

---

## Gestión de la zona horaria

### Formato de almacenamiento (clave NVS `esp3d_timezone`)

```
+HH:MM   east of UTC   (e.g. "+05:30" for IST)
-HH:MM   west of UTC   (e.g. "-05:00" for EST)
```

### Inversión del signo POSIX

La variable de entorno POSIX `TZ` utiliza el **signo opuesto** al de la convención de desplazamiento UTC. `updateTimeZone()` invierte el signo antes de llamar a `setenv("TZ", ...)` / `tzset()`:

| Valor NVS | Cadena `TZ` resultante |
|---|---|
| `+05:30` | `GMT-5:30` |
| `-05:00` | `GMT+5:00` |
| `+00:00` | `GMT-0:00` |

### `updateTimeZone(bool fromsettings = false)` → `bool`

- `fromsettings = true`: lee primero `esp3d_timezone` de NVS.
- `fromsettings = false` (predeterminado): usa el miembro `_time_zone` en caché.
- Valida que la cadena coincida con el formato `[+-]HH:MM`.
- Llama a `setenv("TZ", converted, 1)` y después a `tzset()`.
- Devuelve `false` si el formato no es válido o si `setenv` falla.

### `setTimeZone(const char* stime)` → `bool`

Almacena la cadena en `_time_zone` y llama a `updateTimeZone()`. **No** la guarda en NVS: quien la llame debe guardarla en los ajustes si se necesita persistencia.

### `getTimeZone()` → `const char*`

Devuelve `_time_zone.c_str()`. Es válido hasta la siguiente llamada a `setTimeZone()` o `end()`.

### `_get_time_zone_offset_min()` → `int` (privado)

Devuelve el desplazamiento de la zona horaria en **minutos**, con el signo negado para las zonas `+` (convención POSIX). Lo utiliza `setTime()` para calcular el `timeval` correcto al aplicar una marca de tiempo proporcionada manualmente.

---

## Hora manual

### `setTime(const char* stime)` → `bool`

Analiza una cadena de marca de tiempo ISO-8601 y establece el reloj del sistema mediante `settimeofday()`.

Formatos aceptados:
- `%Y-%m-%dT%H:%M:%S` (con segundos)
- `%Y-%m-%dT%H:%M` (sin segundos)

Se ignora cualquier sufijo de zona horaria presente en la cadena; en su lugar se aplica el desplazamiento almacenado en `_time_zone` mediante `_get_time_zone_offset_min()`.

Devuelve `false` si el análisis falla.

---

## Salida de la hora actual

### `getCurrentTime()` → `const char*`

Devuelve la hora local actual con el formato:

```
%Y-%m-%d %H:%M:%S
```

Ejemplo: `"2026-09-01 14:32:07"`

> **Advertencia:** el valor devuelto apunta a un **búfer estático** interno. Se sobrescribe en cada llamada y **no es seguro para hilos** entre varios llamadores concurrentes.

---

## Integración con la barra de estado

Cuando `ESP3D_HAS_STATUS_BAR` está definido, `handle()` envía la cadena de hora formateada al sistema observable tras una sincronización NTP correcta:

```cpp
esp3dValues.set(ESP3DValuesIndex::status_bar_label,
                getCurrentTime(),
                ESP3DValuesCbAction::Update);
```

Esta actualización se produce una sola vez, inmediatamente después de recibir la primera hora válida, no en cada tick de sondeo.

---

## Restricciones del modo de red

El inicio de NTP depende del modo de red en el momento en que se llama a `begin()`:

| Modo de red | NTP iniciado |
|---|---|
| `wifi_sta` | Sí |
| `wifi_ap` | No |
| `wifi_ap_config` | No |
| `wifi_ap_limited` | No |
| `off` | No |
| `bt_serial` | No |
| `bt_ble` | No |

En todos los modos distintos de STA, `begin()` devuelve `false`. La zona horaria se aplica igualmente y sin condiciones.

---

## Consulta de estado

| Método | Devuelve |
|---|---|
| `started()` | `true` si `begin()` se ha completado correctamente y aún no se ha llamado a `end()` |
| `isInternetTime(bool readfromsettings = false)` | `true` si el modo NTP está activo; lee de NVS cuando `readfromsettings = true` |

---

## Resumen de claves de ajuste

| Clave | Leída por |
|---|---|
| `esp3d_use_internet_time` | `begin()`, `isInternetTime()` |
| `esp3d_timezone` | `updateTimeZone()` |
| `esp3d_time_server1` | `begin()` |
| `esp3d_time_server2` | `begin()` |
| `esp3d_time_server3` | `begin()` |

Todas las lecturas se realizan a través de [ESP3DSettings](config_file.md) (con respaldo en NVS).

---

## Módulos relacionados

| Módulo | Relación |
|---|---|
| [Gestión de conexiones](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | Proporcina el modo de red activo que se consulta en `begin()` para condicionar el inicio de NTP |
| [ESP3DSettings](config_file.md) | Lecturas de NVS de las cinco claves de ajuste |
| [ESP3DValues](values.md) | Recibe el envío de `status_bar_label` tras una sincronización NTP correcta |
| [mDNS](mdns.md) | Anuncia `time = "ntp"` / `"manual"` en el registro TXT `_device-info._tcp` |
