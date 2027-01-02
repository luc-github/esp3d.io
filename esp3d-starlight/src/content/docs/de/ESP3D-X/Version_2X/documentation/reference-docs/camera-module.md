---
title: "Kameramodul — Referenz"
---

Guard: `ESP3D_CAMERA_FEATURE` (CMake-Option `CAMERA_SERVICE`)

---

## Übersicht

Das Kameramodul kapselt einen von `esp32-camera` angesteuerten Sensor (z. B. OV2640) in einer kleinen `Camera`-Klasse (`main/modules/camera/camera.h`, `main/modules/camera/camera.cpp`) und stellt ihn auf zwei Arten bereit:

- **HTTP `/snap`** — Live-JPEG-Snapshot über den Webserver (`ESP3D_HTTP_FEATURE`).
- **`[ESP171]`** — einen Snapshot auf der SD-Karte speichern, Pfad/Dateiname optional.
- **`[ESP170]`** — Abstimmparameter des Sensors lesen/setzen (framesize, quality, AWB/AEC/AGC, mirror/flip usw.).

Es handelt sich um einen dünnen Wrapper: `Camera` hält keinen Frame-Puffer und keinen Zustand außer einem `_started`-Flag — jeder Aufruf geht direkt an die `esp_camera_*` / `esp32_camera_*`-API.

---

## Hardware-Abhängigkeit

Die Unterstützung der Kamera erfordert:
1. Ein Board mit angeschlossener Kamera (die Pins sind in einer boardspezifischen `camera_def.h` deklariert).
2. `CAMERA_SERVICE`, das in der CMake-Konfiguration auf `ON` gesetzt ist (`OPTION(CAMERA_SERVICE "Camera service (requires camera hardware)" OFF)`, `cmake/features.cmake:87`, Standard `OFF`).

### Boards, die es aktivieren

Nur **`boards/ESP32_S3_WROOM_CAM`** setzt `CAMERA_SERVICE=ON` tatsächlich, und zwar in seinen Varianten `16mb_wifi_fluidnc` und `16mb_wifi_grblhal` (`boards/ESP32_S3_WROOM_CAM/build_scripts/variants.py:79-111`). Die `camera_def.h` dieses Boards (`boards/ESP32_S3_WROOM_CAM/components/bsp/camera_def.h`) deklariert einen **OV2640** auf Pins aus `board_config.h`, JPEG @ VGA, Frame-Puffer im PSRAM (`CAMERA_FB_IN_PSRAM`).

`CAMERA_SERVICE` taucht auch in den Variantenlisten von `boards/pibot_pendant_v1_0`, `boards/dlc32_max_lcd`, `boards/fysetc_wifi_pro` und `boards/ESP32_C3_BARE` auf (nicht gesetzt, d. h. `OFF`) — diese Boards führen die Option nur der Vollständigkeit halber auf, setzen sie aber nie auf `ON`. **Das PiBot CNC Pendant (`pibot_pendant_v1_0`) wird ohne Kamera ausgeliefert** — dieses Modul ist nicht Teil der Standardkonfiguration des Handbediengeräts.

Wenn `CAMERA_SERVICE` auf `OFF` steht, schließt `cmake/features.cmake:242-256` die Hardware-Komponente `camera` vollständig vom IDF-Build aus (`idf_build_set_property(EXCLUDE_COMPONENTS camera APPEND)`), und `main/CMakeLists.txt:238-241` verzichtet darauf, die verwaltete Komponente `esp32-camera` einzubinden (`camera` `REQUIRES`).

---

## Einbindung in den Build

| Aspekt | Ort |
|---|---|
| CMake-Option | `cmake/features.cmake:87` |
| Compile-Define | `cmake/features.cmake:152-153` → `-DESP3D_CAMERA_FEATURE=1` |
| Eingebundene Quellverzeichnisse | `main/CMakeLists.txt:94-97` — `modules/camera`, `modules/http/handlers/camera` |
| Komponenten-Abhängigkeit | `main/CMakeLists.txt:238-241` — verwaltete Komponente `esp32-camera` |
| Hardware-Treiber | `hardware/common/drivers/camera/esp32_camera.c/.h` |

---

## Aufnahme- / Stream-Ablauf

### `/snap` HTTP-Endpunkt

Registriert in `main/modules/http/esp3d_http_service.cpp:543-556` (`GET /snap` → `ESP3DHttpService::snap_handler`).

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

Es gibt **kein MJPEG-/Multipart-Streaming** — jede `/snap`-Anfrage erfasst und gibt genau einen JPEG-Frame zurück. Ein kontinuierliches "Video" bleibt dem Client überlassen, der `/snap` wiederholt abfragt.

### `[ESP171]` — Speichern auf SD

`main/core/commands/esp171.cpp:34` — erzeugt einen Standard-`path` (das heutige Datum, `YYYY-MM-DD`) und einen Standard-`filename` (`<unix-timestamp>.jpg`), falls nicht angegeben, und ruft dann `esp3d_camera.handle_snap(nullptr, path, filename)` auf. In diesem Modus schreibt `handle_snap()` (camera.cpp:120-186) den erfassten Frame über den SD-Dateisystem-Wrapper (`sd.accessFS()` / `sd.open()` / `sd.close()` / `sd.releaseFS()`), wobei das Zielverzeichnis bei Bedarf erstellt wird. Erfordert `ESP3D_SD_CARD_FEATURE`.

### `[ESP170]` — Sensoreinstellungen

`main/core/commands/esp170.cpp:34` — die Form ohne Argumente gibt alle aktuellen Statusfelder von `sensor_t` (framesize, quality, brightness, contrast, saturation, sharpness, AWB/AEC/AGC, mirror/flip usw.) als JSON oder als Klartext aus. Mit Argumenten der Form `label=value` leitet jedes davon an `Camera::command()` weiter (camera.cpp:196-265), das per String-Vergleich an die passende `esp_camera`-Funktion `sensor_t::set_*` weiterleitet.

### Lebenszyklus

- `Camera::begin()` (camera.cpp:268) wird einmal beim Booten aus `main/core/esp3d_x.cpp:167-173` aufgerufen, sofern `esp_camera_sensor_get() != nullptr` gilt.
- `Camera::end()` löscht nur `_started`; `~Camera()` ruft `end()` auf.
- `Camera::handle()` (camera.cpp:285) ist ein leerer No-op — das Modul hat nichts abzufragen (anders als bei `esp3d_sensor` gibt es keinen periodischen Task-Hook für die Kamera).

---

## Bekannte TODOs

`camera.cpp:165` — beim Speichern eines Snapshots auf SD (Pfad von `[ESP171]`) wird nicht geprüft, ob vor `fwrite()` freier Speicher verfügbar ist:

```cpp
if (!has_error) {
  // TODO: Need to check space availability ?
  FILE *fd = sd.open(fullpath.c_str(), "w");
```

Eine volle SD-Karte lässt den Schreibversuch mit `fwrite() != 1` fehlschlagen und meldet `has_error = true`, aber eine explizite Speicherplatzprüfung findet vorher nicht statt.

---

## Wichtige Dateien

| Datei | Rolle |
|---|---|
| `main/modules/camera/camera.h` / `.cpp` | `Camera`-Klasse — `begin()`/`end()`/`handle_snap()`/`command()` |
| `main/modules/http/handlers/camera/esp3d_snap.cpp` | HTTP-Handler für `/snap` (Authentifizierung + Delegation an `Camera::handle_snap`) |
| `main/modules/http/esp3d_http_service.cpp:543-556` | URI-Registrierung für `/snap` |
| `main/core/commands/esp170.cpp` | `[ESP170]` — Sensorparameter lesen/setzen |
| `main/core/commands/esp171.cpp` | `[ESP171]` — Snapshot auf SD speichern |
| `hardware/common/drivers/camera/esp32_camera.c/.h` | Niedrigschwellige `esp32_camera_init()` / `esp32_camera_power_led()` / `esp32_camera_get_name()`, die `esp_camera.h` verkapseln |
| `boards/ESP32_S3_WROOM_CAM/components/bsp/camera_def.h` | Pin-/Formatkonfiguration des OV2640 für das einzige Board, das diese Funktion aktiviert |
| `boards/ESP32_S3_WROOM_CAM/components/bsp/board_init.c:19-24` | Ruft `esp32_camera_init()` bei der Board-Initialisierung auf |
| `cmake/features.cmake:87,152-153,231-233` | Option `CAMERA_SERVICE`, Compile-Define, Komponenten-Ausschluss |

## Verwandte Dokumentation

- [mdns.md](mdns-services.md) — `_device-info._tcp`-`camera`-TXT-Eintrag, abgeleitet aus `esp3d_camera.GetModelString()`.
