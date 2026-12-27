---
title: "Camera Module — Reference"
---

Guard: `ESP3D_CAMERA_FEATURE` (CMake option `CAMERA_SERVICE`)

---

## Overview

The camera module wraps an `esp32-camera`-driven sensor (e.g. OV2640) behind a small `Camera` class (`main/modules/camera/camera.h`, `main/modules/camera/camera.cpp`) and exposes it two ways:

- **HTTP `/snap`** — live JPEG snapshot over the web server (`ESP3D_HTTP_FEATURE`).
- **`[ESP171]`** — save a snapshot to SD card, path/filename optional.
- **`[ESP170]`** — get/set sensor tuning parameters (framesize, quality, AWB/AEC/AGC, mirror/flip, etc.).

It is a thin wrapper: `Camera` holds no frame buffer or state beyond a `_started` flag — every call goes straight to the `esp_camera_*` / `esp32_camera_*` API.

---

## Hardware dependency

Camera support requires:
1. A board with a camera sensor wired up (pins declared in a board-specific `camera_def.h`).
2. `CAMERA_SERVICE` turned `ON` in the CMake configuration (`OPTION(CAMERA_SERVICE "Camera service (requires camera hardware)" OFF)`, `cmake/features.cmake:87`, default `OFF`).

### Boards that enable it

Only **`boards/ESP32_S3_WROOM_CAM`** actually turns `CAMERA_SERVICE=ON`, in its `16mb_wifi_fluidnc` and `16mb_wifi_grblhal` variants (`boards/ESP32_S3_WROOM_CAM/build_scripts/variants.py:79-111`). That board's `camera_def.h` (`boards/ESP32_S3_WROOM_CAM/components/bsp/camera_def.h`) declares an **OV2640** on pins from `board_config.h`, JPEG @ VGA, frame buffer in PSRAM (`CAMERA_FB_IN_PSRAM`).

`CAMERA_SERVICE` also appears (unset, i.e. `OFF`) in `boards/pibot_pendant_v1_0`, `boards/dlc32_max_lcd`, `boards/fysetc_wifi_pro`, and `boards/ESP32_C3_BARE` variant lists — those boards list the option for completeness but never set it `ON`. **The PiBot CNC pendant (`pibot_pendant_v1_0`) does not ship with a camera** — this module is not part of the pendant's default configuration.

When `CAMERA_SERVICE` is `OFF`, `cmake/features.cmake:242-256` excludes the `camera` hardware component from the IDF build entirely (`idf_build_set_property(EXCLUDE_COMPONENTS camera APPEND)`), and `main/CMakeLists.txt:238-241` skips pulling in the managed `esp32-camera` component (`camera` `REQUIRES`).

---

## Build wiring

| Concern | Location |
|---|---|
| CMake option | `cmake/features.cmake:87` |
| Compile define | `cmake/features.cmake:152-153` → `-DESP3D_CAMERA_FEATURE=1` |
| Source dirs included | `main/CMakeLists.txt:94-97` — `modules/camera`, `modules/http/handlers/camera` |
| Component dependency | `main/CMakeLists.txt:238-241` — `esp32-camera` managed component |
| Hardware driver | `hardware/common/drivers/camera/esp32_camera.c/.h` |

---

## Capture / stream flow

### `/snap` HTTP endpoint

Registered at `main/modules/http/esp3d_http_service.cpp:543-556` (`GET /snap` → `ESP3DHttpService::snap_handler`).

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

There is **no MJPEG/multipart streaming** — each `/snap` request captures and returns exactly one JPEG frame. Continuous "video" is left to the client polling `/snap` repeatedly.

### `[ESP171]` — save to SD

`main/core/commands/esp171.cpp:34` — builds a default `path` (today's date, `YYYY-MM-DD`) and `filename` (`<unix-timestamp>.jpg`) if not supplied, then calls `esp3d_camera.handle_snap(nullptr, path, filename)`. In this mode `handle_snap()` (camera.cpp:120-186) writes the captured frame via the SD filesystem wrapper (`sd.accessFS()` / `sd.open()` / `sd.close()` / `sd.releaseFS()`), creating the target directory if missing. Requires `ESP3D_SD_CARD_FEATURE`.

### `[ESP170]` — sensor settings

`main/core/commands/esp170.cpp:34` — no-argument form dumps all current `sensor_t` status fields (framesize, quality, brightness, contrast, saturation, sharpness, AWB/AEC/AGC, mirror/flip, etc.) as JSON or plain text. With `label=value` arguments it forwards each to `Camera::command()` (camera.cpp:196-265), which dispatches by string match to the matching `esp_camera` `sensor_t::set_*` function.

### Lifecycle

- `Camera::begin()` (camera.cpp:268) is called once at boot from `main/core/esp3d_x.cpp:167-173`, gated on `esp_camera_sensor_get() != nullptr`.
- `Camera::end()` just clears `_started`; `~Camera()` calls `end()`.
- `Camera::handle()` (camera.cpp:285) is an empty no-op — the module has nothing to poll (unlike `esp3d_sensor`, there is no periodic task hook for the camera).

---

## Known TODO

`camera.cpp:165` — when saving a snapshot to SD (`[ESP171]` path), there is no check that free space is available before `fwrite()`:

```cpp
if (!has_error) {
  // TODO: Need to check space availability ?
  FILE *fd = sd.open(fullpath.c_str(), "w");
```

A full SD card will fail the write with `fwrite() != 1` and report `has_error = true`, but no explicit space check happens beforehand.

---

## Key files

| File | Role |
|---|---|
| `main/modules/camera/camera.h` / `.cpp` | `Camera` class — `begin()`/`end()`/`handle_snap()`/`command()` |
| `main/modules/http/handlers/camera/esp3d_snap.cpp` | HTTP `/snap` handler (auth + delegates to `Camera::handle_snap`) |
| `main/modules/http/esp3d_http_service.cpp:543-556` | URI registration for `/snap` |
| `main/core/commands/esp170.cpp` | `[ESP170]` — get/set sensor parameters |
| `main/core/commands/esp171.cpp` | `[ESP171]` — save snapshot to SD |
| `hardware/common/drivers/camera/esp32_camera.c/.h` | Low-level `esp32_camera_init()` / `esp32_camera_power_led()` / `esp32_camera_get_name()` wrapping `esp_camera.h` |
| `boards/ESP32_S3_WROOM_CAM/components/bsp/camera_def.h` | OV2640 pin/format config for the only board that enables this feature |
| `boards/ESP32_S3_WROOM_CAM/components/bsp/board_init.c:19-24` | Calls `esp32_camera_init()` at board init |
| `cmake/features.cmake:87,152-153,231-233` | `CAMERA_SERVICE` option, compile define, component exclusion |

## Related documentation

- [mdns.md](mdns-services.md) — `_device-info._tcp` `camera` TXT record, sourced from `esp3d_camera.GetModelString()`.
