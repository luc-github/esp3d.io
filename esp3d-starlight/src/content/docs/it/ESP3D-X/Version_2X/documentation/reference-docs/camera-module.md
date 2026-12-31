---
title: "Modulo fotocamera — Riferimento"
---

Nota: `ESP3D_CAMERA_FEATURE` (opzione CMake `CAMERA_SERVICE`)

---

## Panoramica

Il modulo fotocamera racchiude un sensore gestito da `esp32-camera` (ad es. OV2640) in una piccola classe `Camera` (`main/modules/camera/camera.h`, `main/modules/camera/camera.cpp`) e lo espone in due modi:

- **HTTP `/snap`** — snapshot JPEG in tempo reale tramite il web server (`ESP3D_HTTP_FEATURE`).
- **`[ESP171]`** — salva uno snapshot su scheda SD, con percorso/nome file facoltativi.
- **`[ESP170]`** — ottiene/imposta i parametri di taratura del sensore (framesize, quality, AWB/AEC/AGC, mirror/flip, ecc.).

È un wrapper leggero: `Camera` non mantiene frame buffer né stato oltre a un flag `_started`; ogni chiamata va direttamente all'API `esp_camera_*` / `esp32_camera_*`.

---

## Dipendenza hardware

Il supporto per la fotocamera richiede:
1. Una scheda con un sensore fotocamera collegato (pin dichiarati in un `camera_def.h` specifico della scheda).
2. `CAMERA_SERVICE` impostato su `ON` nella configurazione CMake (`OPTION(CAMERA_SERVICE "Camera service (requires camera hardware)" OFF)`, `cmake/features.cmake:87`, predefinito `OFF`).

### Schede che lo abilitano

Solo **`boards/ESP32_S3_WROOM_CAM`** effettivamente imposta `CAMERA_SERVICE=ON`, nelle sue varianti `16mb_wifi_fluidnc` e `16mb_wifi_grblhal` (`boards/ESP32_S3_WROOM_CAM/build_scripts/variants.py:79-111`). Il `camera_def.h` di quella scheda (`boards/ESP32_S3_WROOM_CAM/components/bsp/camera_def.h`) dichiara un **OV2640** su pin presi da `board_config.h`, JPEG @ VGA, frame buffer in PSRAM (`CAMERA_FB_IN_PSRAM`).

`CAMERA_SERVICE` compare anche (non impostato, cioè `OFF`) negli elenchi delle varianti di `boards/pibot_pendant_v1_0`, `boards/dlc32_max_lcd`, `boards/fysetc_wifi_pro` e `boards/ESP32_C3_BARE`: quelle schede elencano l'opzione per completezza ma non la impostano mai su `ON`. **La pulsantiera CNC PiBot (`pibot_pendant_v1_0`) non viene fornita con una fotocamera**: questo modulo non fa parte della configurazione predefinita della pulsantiera.

Quando `CAMERA_SERVICE` è `OFF`, `cmake/features.cmake:242-256` esclude completamente il componente hardware `camera` dalla build IDF (`idf_build_set_property(EXCLUDE_COMPONENTS camera APPEND)`), e `main/CMakeLists.txt:238-241` evita di includere il componente gestito `esp32-camera` (`camera` `REQUIRES`).

---

## Integrazione nella build

| Aspetto | Posizione |
|---|---|
| Opzione CMake | `cmake/features.cmake:87` |
| Define di compilazione | `cmake/features.cmake:152-153` → `-DESP3D_CAMERA_FEATURE=1` |
| Directory sorgenti incluse | `main/CMakeLists.txt:94-97` — `modules/camera`, `modules/http/handlers/camera` |
| Dipendenza dal componente | `main/CMakeLists.txt:238-241` — componente gestito `esp32-camera` |
| Driver hardware | `hardware/common/drivers/camera/esp32_camera.c/.h` |

---

## Flusso di cattura / streaming

### Endpoint HTTP `/snap`

Registrato in `main/modules/http/esp3d_http_service.cpp:543-556` (`GET /snap` → `ESP3DHttpService::snap_handler`).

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

Non c'è **streaming MJPEG/multipart**: ogni richiesta `/snap` cattura e restituisce esattamente un frame JPEG. Il "video" continuo è lasciato al client, che interroga `/snap` ripetutamente.

### `[ESP171]` — salvataggio su SD

`main/core/commands/esp171.cpp:34` — costruisce un `path` predefinito (data odierna, `YYYY-MM-DD`) e un `filename` (`<unix-timestamp>.jpg`) se non vengono forniti, poi chiama `esp3d_camera.handle_snap(nullptr, path, filename)`. In questa modalità `handle_snap()` (camera.cpp:120-186) scrive il frame catturato tramite il wrapper del filesystem SD (`sd.accessFS()` / `sd.open()` / `sd.close()` / `sd.releaseFS()`), creando la directory di destinazione se non esiste. Richiede `ESP3D_SD_CARD_FEATURE`.

### `[ESP170]` — impostazioni del sensore

`main/core/commands/esp170.cpp:34` — la forma senza argomenti stampa tutti i campi di stato attuali di `sensor_t` (framesize, quality, brightness, contrast, saturation, sharpness, AWB/AEC/AGC, mirror/flip, ecc.) in JSON o in testo semplice. Con argomenti `label=value` li inoltra ciascuno a `Camera::command()` (camera.cpp:196-265), che smista in base alla corrispondenza di stringa alla funzione `esp_camera` `sensor_t::set_*` corrispondente.

### Ciclo di vita

- `Camera::begin()` (camera.cpp:268) viene chiamato una volta all'avvio da `main/core/esp3d_x.cpp:167-173`, solo se `esp_camera_sensor_get() != nullptr`.
- `Camera::end()` si limita a cancellare `_started`; `~Camera()` chiama `end()`.
- `Camera::handle()` (camera.cpp:285) è un no-op vuoto: il modulo non ha nulla da interrogare (a differenza di `esp3d_sensor`, non esiste un hook di task periodico per la fotocamera).

---

## TODO noti

`camera.cpp:165` — quando si salva uno snapshot su SD (percorso `[ESP171]`), non c'è alcun controllo che ci sia spazio libero disponibile prima di `fwrite()`:

```cpp
if (!has_error) {
  // TODO: Need to check space availability ?
  FILE *fd = sd.open(fullpath.c_str(), "w");
```

Una scheda SD piena farà fallire la scrittura con `fwrite() != 1` e riporterà `has_error = true`, ma non viene eseguito alcun controllo esplicito dello spazio in anticipo.

---

## File principali

| File | Ruolo |
|---|---|
| `main/modules/camera/camera.h` / `.cpp` | Classe `Camera` — `begin()`/`end()`/`handle_snap()`/`command()` |
| `main/modules/http/handlers/camera/esp3d_snap.cpp` | Handler HTTP `/snap` (autenticazione + delega a `Camera::handle_snap`) |
| `main/modules/http/esp3d_http_service.cpp:543-556` | Registrazione dell'URI per `/snap` |
| `main/core/commands/esp170.cpp` | `[ESP170]` — ottiene/imposta i parametri del sensore |
| `main/core/commands/esp171.cpp` | `[ESP171]` — salva lo snapshot su SD |
| `hardware/common/drivers/camera/esp32_camera.c/.h` | `esp32_camera_init()` / `esp32_camera_power_led()` / `esp32_camera_get_name()` di basso livello che incapsula `esp_camera.h` |
| `boards/ESP32_S3_WROOM_CAM/components/bsp/camera_def.h` | Configurazione pin/formato OV2640 per l'unica scheda che abilita questa funzionalità |
| `boards/ESP32_S3_WROOM_CAM/components/bsp/board_init.c:19-24` | Chiama `esp32_camera_init()` all'inizializzazione della scheda |
| `cmake/features.cmake:87,152-153,231-233` | Opzione `CAMERA_SERVICE`, define di compilazione, esclusione del componente |

## Documentazione correlata

- [mdns.md](mdns-services.md) — record TXT `camera` di `_device-info._tcp`, ottenuto da `esp3d_camera.GetModelString()`.
