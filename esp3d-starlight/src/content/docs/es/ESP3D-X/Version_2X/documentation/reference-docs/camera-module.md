---
title: "Módulo de cámara — Referencia"
---

Protección: `ESP3D_CAMERA_FEATURE` (opción de CMake `CAMERA_SERVICE`)

---

## Descripción general

El módulo de cámara envuelve un sensor controlado por `esp32-camera` (p. ej. OV2640) tras una pequeña clase `Camera` (`main/modules/camera/camera.h`, `main/modules/camera/camera.cpp`) y lo expone de dos formas:

- **HTTP `/snap`** — instantánea JPEG en directo a través del servidor web (`ESP3D_HTTP_FEATURE`).
- **`[ESP171]`** — guardar una instantánea en la tarjeta SD; la ruta y el nombre de archivo son opcionales.
- **`[ESP170]`** — obtener/establecer los parámetros de ajuste del sensor (framesize, quality, AWB/AEC/AGC, mirror/flip, etc.).

Es un envoltorio ligero: `Camera` no mantiene ningún búfer de fotogramas ni ningún estado más allá de una marca `_started`; cada llamada va directamente a la API `esp_camera_*` / `esp32_camera_*`.

---

## Dependencia de hardware

La compatibilidad con la cámara requiere:
1. Una placa con un sensor de cámara conectado (los pines se declaran en un `camera_def.h` específico de la placa).
2. `CAMERA_SERVICE` activado (`ON`) en la configuración de CMake (`OPTION(CAMERA_SERVICE "Camera service (requires camera hardware)" OFF)`, `cmake/features.cmake:87`, valor predeterminado `OFF`).

### Placas que lo activan

Solo **`boards/ESP32_S3_WROOM_CAM`** activa realmente `CAMERA_SERVICE=ON`, en sus variantes `16mb_wifi_fluidnc` y `16mb_wifi_grblhal` (`boards/ESP32_S3_WROOM_CAM/build_scripts/variants.py:79-111`). El `camera_def.h` de esa placa (`boards/ESP32_S3_WROOM_CAM/components/bsp/camera_def.h`) declara un **OV2640** en pines tomados de `board_config.h`, JPEG @ VGA, búfer de fotogramas en PSRAM (`CAMERA_FB_IN_PSRAM`).

`CAMERA_SERVICE` también aparece (sin definir, es decir, `OFF`) en las listas de variantes de `boards/pibot_pendant_v1_0`, `boards/dlc32_max_lcd`, `boards/fysetc_wifi_pro` y `boards/ESP32_C3_BARE`: esas placas incluyen la opción por completitud, pero nunca la establecen en `ON`. **El mando CNC PiBot (`pibot_pendant_v1_0`) no se entrega con cámara** — este módulo no forma parte de la configuración predeterminada del mando.

Cuando `CAMERA_SERVICE` está en `OFF`, `cmake/features.cmake:242-256` excluye por completo el componente de hardware `camera` de la compilación de IDF (`idf_build_set_property(EXCLUDE_COMPONENTS camera APPEND)`), y `main/CMakeLists.txt:238-241` evita incluir el componente gestionado `esp32-camera` (`camera` en `REQUIRES`).

---

## Integración en la compilación

| Aspecto | Ubicación |
|---|---|
| Opción de CMake | `cmake/features.cmake:87` |
| Definición de compilación | `cmake/features.cmake:152-153` → `-DESP3D_CAMERA_FEATURE=1` |
| Directorios de código fuente incluidos | `main/CMakeLists.txt:94-97` — `modules/camera`, `modules/http/handlers/camera` |
| Dependencia del componente | `main/CMakeLists.txt:238-241` — componente gestionado `esp32-camera` |
| Controlador de hardware | `hardware/common/drivers/camera/esp32_camera.c/.h` |

---

## Flujo de captura / transmisión

### Endpoint HTTP `/snap`

Registrado en `main/modules/http/esp3d_http_service.cpp:543-556` (`GET /snap` → `ESP3DHttpService::snap_handler`).

```
GET /snap
  → snap_handler()                          main/modules/http/handlers/camera/esp3d_snap.cpp:26
    → auth check (guest → 401)
    → esp3d_camera.handle_snap(req)          main/modules/camera/camera.cpp:37
      → parse query params: framesize, hmirror, vflip, wb_mode
        → esp3d_camera.command(param, value) for each present
      → esp_camera_fb_get()
      → httpd_resp_set_type("image/jpeg")
      → esp3dHttpService.sendBufferChunked(req, fb->buf, fb->len)
      → esp_camera_fb_return(fb)
```

No hay **transmisión MJPEG/multipart**: cada petición a `/snap` captura y devuelve exactamente un fotograma JPEG. El "vídeo" continuo se deja a que el cliente consulte `/snap` de forma repetida.

### `[ESP171]` — guardar en SD

`main/core/commands/esp171.cpp:34` — construye un `path` predeterminado (la fecha de hoy, `YYYY-MM-DD`) y un `filename` (`<unix-timestamp>.jpg`) si no se han proporcionado, y después llama a `esp3d_camera.handle_snap(nullptr, path, filename)`. En este modo, `handle_snap()` (camera.cpp:120-186) escribe el fotograma capturado mediante el envoltorio del sistema de archivos SD (`sd.accessFS()` / `sd.open()` / `sd.close()` / `sd.releaseFS()`), y crea el directorio de destino si falta. Requiere `ESP3D_SD_CARD_FEATURE`.

### `[ESP170]` — ajustes del sensor

`main/core/commands/esp170.cpp:34` — la forma sin argumentos vuelca todos los campos de estado actuales de `sensor_t` (framesize, quality, brightness, contrast, saturation, sharpness, AWB/AEC/AGC, mirror/flip, etc.) como JSON o como texto sin formato. Con argumentos `label=value`, reenvía cada uno a `Camera::command()` (camera.cpp:196-265), que los distribuye por coincidencia de cadena a la función `sensor_t::set_*` correspondiente de `esp_camera`.

### Ciclo de vida

- `Camera::begin()` (camera.cpp:268) se llama una sola vez al arrancar desde `main/core/esp3d_x.cpp:167-173`, condicionado a `esp_camera_sensor_get() != nullptr`.
- `Camera::end()` solo limpia `_started`; `~Camera()` llama a `end()`.
- `Camera::handle()` (camera.cpp:285) es una operación vacía (no-op): el módulo no tiene nada que sondear (a diferencia de `esp3d_sensor`, no hay ninguna tarea periódica asociada a la cámara).

---

## TODO conocido

`camera.cpp:165` — al guardar una instantánea en SD (ruta de `[ESP171]`), no se comprueba que haya espacio libre disponible antes de `fwrite()`:

```cpp
if (!has_error) {
  // TODO: Need to check space availability ?
  FILE *fd = sd.open(fullpath.c_str(), "w");
```

Una tarjeta SD llena hará que la escritura falle con `fwrite() != 1` y se informe `has_error = true`, pero no se realiza ninguna comprobación explícita de espacio antes.

---

## Archivos principales

| Archivo | Función |
|---|---|
| `main/modules/camera/camera.h` / `.cpp` | Clase `Camera` — `begin()`/`end()`/`handle_snap()`/`command()` |
| `main/modules/http/handlers/camera/esp3d_snap.cpp` | Manejador de HTTP `/snap` (autenticación + delegación en `Camera::handle_snap`) |
| `main/modules/http/esp3d_http_service.cpp:543-556` | Registro de la URI `/snap` |
| `main/core/commands/esp170.cpp` | `[ESP170]` — obtener/establecer parámetros del sensor |
| `main/core/commands/esp171.cpp` | `[ESP171]` — guardar instantánea en SD |
| `hardware/common/drivers/camera/esp32_camera.c/.h` | `esp32_camera_init()` / `esp32_camera_power_led()` / `esp32_camera_get_name()` de bajo nivel, que envuelven `esp_camera.h` |
| `boards/ESP32_S3_WROOM_CAM/components/bsp/camera_def.h` | Configuración de pines/formato del OV2640 para la única placa que activa esta función |
| `boards/ESP32_S3_WROOM_CAM/components/bsp/board_init.c:19-24` | Llama a `esp32_camera_init()` al inicializar la placa |
| `cmake/features.cmake:87,152-153,231-233` | Opción `CAMERA_SERVICE`, definición de compilación, exclusión del componente |

## Documentación relacionada

- [mdns.md](mdns-services.md) — registro TXT `camera` de `_device-info._tcp`, obtenido de `esp3d_camera.GetModelString()`.
