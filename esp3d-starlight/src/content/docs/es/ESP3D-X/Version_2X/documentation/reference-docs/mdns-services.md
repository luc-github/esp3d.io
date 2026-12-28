---
title: "Servicios mDNS — Referencia de ESP3D-X"
---

Protección: `ESP3D_MDNS_FEATURE`

---

## Servicios registrados

| Tipo de servicio | Proto | Puerto | Propósito |
|---|---|---|---|
| `_esp3d._tcp` | TCP | `ESP3D_MDNS_ESP3D_TCP_PORT` (predeterminado 8080) | Descubrimiento — endpoint principal de ESP3D |
| `_device-info._tcp` | TCP | igual | Anuncio de capacidades del dispositivo |
| `_http._tcp` / `_https._tcp` | TCP | puerto HTTP | Servidor web (si `ESP3D_HTTP_FEATURE` + HTTP activado) |
| `_ws._tcp` | TCP | puerto HTTP | Endpoint de datos WebSocket (si `ESP3D_WS_SERVER_SERVICE_FEATURE` + WS activado) |
| `_webdav._tcp` | TCP | puerto HTTP | WebDAV (si `ESP3D_WEBDAV_SERVICES_FEATURE` + WebDAV activado) |
| `_telnet._tcp` | TCP | puerto telnet | Servidor de socket (si `ESP3D_SOCKET_SERVER_FEATURE` + socket activado) |

---

## Registros TXT de `_esp3d._tcp`

| Clave | Valor |
|---|---|
| `firmware` | `ESP3D_CODE_BASE` (`"ESP3D-X"`) |
| `version` | `ESP3D_X_VERSION` |

---

## Registros TXT de `_device-info._tcp`

### Registros fijos (siempre presentes)

| Clave | Valor | Fuente |
|---|---|---|
| `name` | Nombre de host del dispositivo | `esp3dWifiClient.getHostName()` |
| `board` | Arquitectura del chip | `CONFIG_IDF_TARGET` (p. ej. `"esp32"`, `"esp32s3"`) |
| `fw` | Base del firmware | `ESP3D_CODE_BASE` (`"ESP3D-X"`) |
| `ver` | Versión del firmware | `ESP3D_X_VERSION` (p. ej. `"2.0.0.a14"`) |
| `target` | Destino CNC | `ESP3D_TARGET_NAME` (p. ej. `"FluidNC"`, `"grblHAL"`) |
| `sdk` | Versión de IDF | `IDF_VER` (p. ej. `"v5.4.3"`) |
| `flash` | Tamaño del chip flash | `esp_flash_get_size()` (p. ej. `"16.00 MB"`) |
| `auth` | Estado de la función de autenticación | `"enabled"` / `"disabled"` — `ESP3D_AUTHENTICATION_FEATURE` en tiempo de compilación |
| `log` | Backend/nivel de registro | `ESP3D_LOG_BACKEND` + `ESP3D_LOG` en tiempo de compilación (p. ej. `"serial/debug"`, `"none"`) |
| `fs` | Sistema de archivos flash + tamaño total | `flashFs.getFileSystemName()` + `getSpaceInfo()` (p. ej. `"LittleFS/1.44 MB"`) |

#### Formato del valor de `log`

`"<backend>/<level>"` o `"none"` cuando el registro está deshabilitado (`ESP3D_LOG == 0`).

| Valor de backend | Condición |
|---|---|
| `serial` | `ESP3D_LOG_BACKEND_SERIAL` (predeterminado) |
| `sd` | `ESP3D_LOG_BACKEND_SD` |
| `uart2` | `ESP3D_LOG_BACKEND_UART2` |
| `telnet` | `ESP3D_LOG_BACKEND_TELNET` |
| `websocket` | `ESP3D_LOG_BACKEND_WEBSOCKET` |

| Valor de nivel | Condición |
|---|---|
| `all` | `ESP3D_LOG >= ESP3D_LOG_LEVEL_ALL` (4) |
| `debug` | `ESP3D_LOG >= ESP3D_LOG_LEVEL_DEBUG` (3) |
| `warning` | `ESP3D_LOG >= ESP3D_LOG_LEVEL_WARNING` (2) |
| `error` | `ESP3D_LOG >= ESP3D_LOG_LEVEL_ERROR` (1) |
| `none` | `ESP3D_LOG == 0` |

---

### Registros condicionales (ausente = función no compilada o no configurada)

| Clave | Valor de ejemplo | Condición | Fuente |
|---|---|---|---|
| `psram` | `"8.00 MB"` | `CONFIG_SPIRAM` | `esp_psram_get_size()` |
| `notification` | `"telegram"`, `"email"`, `"pushover"`, `"ifttt"`, `"whatsapp"`, `"homeassistant"` | `ESP3D_NOTIFICATIONS_FEATURE` **y** tipo ≠ none — NVS en tiempo de ejecución | ajuste `esp3d_notification_type` |
| `camera` | `"ESP32 Cam"` | `ESP3D_CAMERA_FEATURE` | `esp3d_camera.GetModelString()` |
| `bt` | `"pendant/AA:BB:CC:DD:EE:FF"` | `ESP3D_BT_FEATURE` — en tiempo de ejecución | `esp3dWifiClient.getHostName()` + `esp3dNetwork.getBTMac()` |
| `sensor` | `"DHT22"`, `"BMP280"`, `"BME280"`, `"ANALOG"` | `ESP3D_SENSOR_FEATURE` | `ESP3DSensor::getModelString()` |
| `sd-update` | `"ON"` / `"OFF"` | `ESP3D_UPDATE_FEATURE` + `ESP3D_SD_CARD_FEATURE` — NVS en tiempo de ejecución | ajuste `esp3d_check_update_on_sd` |
| `web-update` | `"enabled"` | `ESP3D_UPDATE_FEATURE` + `ESP3D_HTTP_FEATURE` — en tiempo de compilación | — |
| `time` | `"ntp"` / `"manual"` | `ESP3D_TIMESTAMP_FEATURE` — NVS en tiempo de ejecución | ajuste `esp3d_use_internet_time` |
| `sd` | `"SPI"` / `"SDIO"` | `ESP3D_SD_CARD_FEATURE` — en tiempo de compilación mediante la configuración de la placa | `esp3dSdConfig.interface_type` |
| `usb` | `"enabled"` | `ESP3D_USB_SERIAL_FEATURE` — en tiempo de compilación | — |
| `usb-cdc` | `"enabled"` | `ESP3D_USB_CDC_DEVICE_FEATURE` — en tiempo de compilación | Cliente de comandos USB CDC nativo; es exclusivo de `usb`, por lo que reutiliza la misma ranura TXT |
| `ssdp` | `"enabled"` | `ESP3D_SSDP_FEATURE` — en tiempo de compilación | — |

> **`notification`** está ausente cuando el tipo es `none`: un registro ausente significa que no hay ninguna notificación configurada, no que la función no exista.

> **`bt`** es mutuamente excluyente con WiFi en placas sin PSRAM. Cuando BT está activo, WiFi está desactivado y mDNS no se ejecuta; este registro está reservado para futuras placas con PSRAM.

---

## Notas de implementación

- Todos los registros se **congelan en el momento de `begin()`** (arranque). Reflejan el estado de NVS en el inicio, no los cambios en tiempo de ejecución.
- `refreshAnnouncements()` vuelve a registrar todos los servicios desde cero y vuelve a leer NVS: los registros se actualizan después de un cambio de ajustes que provoca un reinicio de la red.
- Los búferes de valores se asignan en la pila en `registerDeviceInfoService()` y los consume `mdns_service_add()` antes de que la función devuelva el control. No hay asignación en el montículo.
- Tamaño máximo de la matriz TXT: **21 entradas** (`mdns_txt_item_t txt[21]`). Actualícelo al añadir registros. `usb` y `usb-cdc` cuentan como una sola ranura: sus funciones son mutuamente excluyentes (`sanity_check.cmake`).

---

## Archivos

| Archivo | Función |
|---|---|
| `main/modules/mdns/esp3d_mdns.h` | Declaración de la clase |
| `main/modules/mdns/esp3d_mdns.cpp` | `registerAnnouncedServices()`, `registerDeviceInfoService()` |
| `main/core/commands/esp420.cpp` | Comando `[ESP420]` — refleja el registro `log` y otros campos |
