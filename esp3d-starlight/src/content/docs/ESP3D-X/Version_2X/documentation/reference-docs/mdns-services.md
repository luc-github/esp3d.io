---
title: "mDNS Services — ESP3D-X Reference"
---

Guard: `ESP3D_MDNS_FEATURE`

---

## Registered services

| Service type | Proto | Port | Purpose |
|---|---|---|---|
| `_esp3d._tcp` | TCP | `ESP3D_MDNS_ESP3D_TCP_PORT` (default 8080) | Discovery — primary ESP3D endpoint |
| `_device-info._tcp` | TCP | same | Device capability advertisement |
| `_http._tcp` / `_https._tcp` | TCP | HTTP port | Web server (if `ESP3D_HTTP_FEATURE` + HTTP on) |
| `_ws._tcp` | TCP | HTTP port | WebSocket data endpoint (if `ESP3D_WS_SERVER_SERVICE_FEATURE` + WS on) |
| `_webdav._tcp` | TCP | HTTP port | WebDAV (if `ESP3D_WEBDAV_SERVICES_FEATURE` + WebDAV on) |
| `_telnet._tcp` | TCP | telnet port | Socket server (if `ESP3D_SOCKET_SERVER_FEATURE` + socket on) |

---

## `_esp3d._tcp` TXT records

| Key | Value |
|---|---|
| `firmware` | `ESP3D_CODE_BASE` (`"ESP3D-X"`) |
| `version` | `ESP3D_X_VERSION` |

---

## `_device-info._tcp` TXT records

### Fixed records (always present)

| Key | Value | Source |
|---|---|---|
| `name` | Device hostname | `esp3dWifiClient.getHostName()` |
| `board` | Chip architecture | `CONFIG_IDF_TARGET` (e.g. `"esp32"`, `"esp32s3"`) |
| `fw` | Firmware base | `ESP3D_CODE_BASE` (`"ESP3D-X"`) |
| `ver` | Firmware version | `ESP3D_X_VERSION` (e.g. `"2.0.0.a14"`) |
| `target` | CNC target | `ESP3D_TARGET_NAME` (e.g. `"FluidNC"`, `"grblHAL"`) |
| `sdk` | IDF version | `IDF_VER` (e.g. `"v5.4.3"`) |
| `flash` | Flash chip size | `esp_flash_get_size()` (e.g. `"16.00 MB"`) |
| `auth` | Auth feature state | `"enabled"` / `"disabled"` — compile-time `ESP3D_AUTHENTICATION_FEATURE` |
| `log` | Log backend/level | compile-time `ESP3D_LOG_BACKEND` + `ESP3D_LOG` (e.g. `"serial/debug"`, `"none"`) |
| `fs` | Flash FS + total size | `flashFs.getFileSystemName()` + `getSpaceInfo()` (e.g. `"LittleFS/1.44 MB"`) |

#### `log` value format

`"<backend>/<level>"` or `"none"` when logging is disabled (`ESP3D_LOG == 0`).

| Backend value | Condition |
|---|---|
| `serial` | `ESP3D_LOG_BACKEND_SERIAL` (default) |
| `sd` | `ESP3D_LOG_BACKEND_SD` |
| `uart2` | `ESP3D_LOG_BACKEND_UART2` |
| `telnet` | `ESP3D_LOG_BACKEND_TELNET` |
| `websocket` | `ESP3D_LOG_BACKEND_WEBSOCKET` |

| Level value | Condition |
|---|---|
| `all` | `ESP3D_LOG >= ESP3D_LOG_LEVEL_ALL` (4) |
| `debug` | `ESP3D_LOG >= ESP3D_LOG_LEVEL_DEBUG` (3) |
| `warning` | `ESP3D_LOG >= ESP3D_LOG_LEVEL_WARNING` (2) |
| `error` | `ESP3D_LOG >= ESP3D_LOG_LEVEL_ERROR` (1) |
| `none` | `ESP3D_LOG == 0` |

---

### Conditional records (absent = feature not compiled or not configured)

| Key | Example value | Condition | Source |
|---|---|---|---|
| `psram` | `"8.00 MB"` | `CONFIG_SPIRAM` | `esp_psram_get_size()` |
| `notification` | `"telegram"`, `"email"`, `"pushover"`, `"ifttt"`, `"whatsapp"`, `"homeassistant"` | `ESP3D_NOTIFICATIONS_FEATURE` **and** type ≠ none — runtime NVS | `esp3d_notification_type` setting |
| `camera` | `"ESP32 Cam"` | `ESP3D_CAMERA_FEATURE` | `esp3d_camera.GetModelString()` |
| `bt` | `"pendant/AA:BB:CC:DD:EE:FF"` | `ESP3D_BT_FEATURE` — runtime | `esp3dWifiClient.getHostName()` + `esp3dNetwork.getBTMac()` |
| `sensor` | `"DHT22"`, `"BMP280"`, `"BME280"`, `"ANALOG"` | `ESP3D_SENSOR_FEATURE` | `ESP3DSensor::getModelString()` |
| `sd-update` | `"ON"` / `"OFF"` | `ESP3D_UPDATE_FEATURE` + `ESP3D_SD_CARD_FEATURE` — runtime NVS | `esp3d_check_update_on_sd` setting |
| `web-update` | `"enabled"` | `ESP3D_UPDATE_FEATURE` + `ESP3D_HTTP_FEATURE` — compile-time | — |
| `time` | `"ntp"` / `"manual"` | `ESP3D_TIMESTAMP_FEATURE` — runtime NVS | `esp3d_use_internet_time` setting |
| `sd` | `"SPI"` / `"SDIO"` | `ESP3D_SD_CARD_FEATURE` — compile-time via board config | `esp3dSdConfig.interface_type` |
| `usb` | `"enabled"` | `ESP3D_USB_SERIAL_FEATURE` — compile-time | — |
| `usb-cdc` | `"enabled"` | `ESP3D_USB_CDC_DEVICE_FEATURE` — compile-time | Native USB CDC command client; exclusive with `usb`, so it reuses the same TXT slot |
| `ssdp` | `"enabled"` | `ESP3D_SSDP_FEATURE` — compile-time | — |

> **`notification`** is absent when type is `none` — a missing record means no notification configured, not that the feature is absent.

> **`bt`** is mutually exclusive with WiFi on boards without PSRAM. When BT is active, WiFi is off and mDNS does not run; this record is reserved for future PSRAM-capable boards.

---

## Implementation notes

- All records are **frozen at `begin()` time** (boot). They reflect NVS state at startup, not live runtime changes.
- `refreshAnnouncements()` re-registers all services from scratch and re-reads NVS — records are updated after a settings change that triggers a network restart.
- Value buffers are stack-allocated in `registerDeviceInfoService()` and consumed by `mdns_service_add()` before the function returns. No heap allocation.
- Max TXT array size: **21 entries** (`mdns_txt_item_t txt[21]`). Update when adding records. `usb` and `usb-cdc` count as one slot: their features are mutually exclusive (`sanity_check.cmake`).

---

## Files

| File | Role |
|---|---|
| `main/modules/mdns/esp3d_mdns.h` | Class declaration |
| `main/modules/mdns/esp3d_mdns.cpp` | `registerAnnouncedServices()`, `registerDeviceInfoService()` |
| `main/core/commands/esp420.cpp` | `[ESP420]` command — mirrors `log` record and other fields |
