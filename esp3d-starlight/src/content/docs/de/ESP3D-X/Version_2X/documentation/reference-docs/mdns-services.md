---
title: "mDNS-Dienste — ESP3D-X-Referenz"
---

Guard: `ESP3D_MDNS_FEATURE`

---

## Registrierte Dienste

| Diensttyp | Protokoll | Port | Zweck |
|---|---|---|---|
| `_esp3d._tcp` | TCP | `ESP3D_MDNS_ESP3D_TCP_PORT` (Standard 8080) | Discovery — primärer ESP3D-Endpunkt |
| `_device-info._tcp` | TCP | derselbe | Ankündigung der Gerätefunktionen |
| `_http._tcp` / `_https._tcp` | TCP | HTTP-Port | Webserver (wenn `ESP3D_HTTP_FEATURE` + HTTP aktiviert) |
| `_ws._tcp` | TCP | HTTP-Port | WebSocket-Datenendpunkt (wenn `ESP3D_WS_SERVER_SERVICE_FEATURE` + WS aktiviert) |
| `_webdav._tcp` | TCP | HTTP-Port | WebDAV (wenn `ESP3D_WEBDAV_SERVICES_FEATURE` + WebDAV aktiviert) |
| `_telnet._tcp` | TCP | Telnet-Port | Socket-Server (wenn `ESP3D_SOCKET_SERVER_FEATURE` + Socket aktiviert) |

---

## TXT-Datensätze von `_esp3d._tcp`

| Schlüssel | Wert |
|---|---|
| `firmware` | `ESP3D_CODE_BASE` (`"ESP3D-X"`) |
| `version` | `ESP3D_X_VERSION` |

---

## TXT-Datensätze von `_device-info._tcp`

### Feste Datensätze (immer vorhanden)

| Schlüssel | Wert | Quelle |
|---|---|---|
| `name` | Geräte-Hostname | `esp3dWifiClient.getHostName()` |
| `board` | Chiparchitektur | `CONFIG_IDF_TARGET` (z. B. `"esp32"`, `"esp32s3"`) |
| `fw` | Firmware-Basis | `ESP3D_CODE_BASE` (`"ESP3D-X"`) |
| `ver` | Firmware-Version | `ESP3D_X_VERSION` (z. B. `"2.0.0.a14"`) |
| `target` | CNC-Ziel | `ESP3D_TARGET_NAME` (z. B. `"FluidNC"`, `"grblHAL"`) |
| `sdk` | IDF-Version | `IDF_VER` (z. B. `"v5.4.3"`) |
| `flash` | Größe des Flash-Chips | `esp_flash_get_size()` (z. B. `"16.00 MB"`) |
| `auth` | Status der Auth-Funktion | `"enabled"` / `"disabled"` — zur Compile-Zeit: `ESP3D_AUTHENTICATION_FEATURE` |
| `log` | Log-Backend/-Level | zur Compile-Zeit: `ESP3D_LOG_BACKEND` + `ESP3D_LOG` (z. B. `"serial/debug"`, `"none"`) |
| `fs` | Flash-FS + Gesamtgröße | `flashFs.getFileSystemName()` + `getSpaceInfo()` (z. B. `"LittleFS/1.44 MB"`) |

#### Format des `log`-Werts

`"<backend>/<level>"` oder `"none"`, wenn das Logging deaktiviert ist (`ESP3D_LOG == 0`).

| Backend-Wert | Bedingung |
|---|---|
| `serial` | `ESP3D_LOG_BACKEND_SERIAL` (Standard) |
| `sd` | `ESP3D_LOG_BACKEND_SD` |
| `uart2` | `ESP3D_LOG_BACKEND_UART2` |
| `telnet` | `ESP3D_LOG_BACKEND_TELNET` |
| `websocket` | `ESP3D_LOG_BACKEND_WEBSOCKET` |

| Level-Wert | Bedingung |
|---|---|
| `all` | `ESP3D_LOG >= ESP3D_LOG_LEVEL_ALL` (4) |
| `debug` | `ESP3D_LOG >= ESP3D_LOG_LEVEL_DEBUG` (3) |
| `warning` | `ESP3D_LOG >= ESP3D_LOG_LEVEL_WARNING` (2) |
| `error` | `ESP3D_LOG >= ESP3D_LOG_LEVEL_ERROR` (1) |
| `none` | `ESP3D_LOG == 0` |

---

### Bedingte Datensätze (fehlend = Funktion nicht kompiliert oder nicht konfiguriert)

| Schlüssel | Beispielwert | Bedingung | Quelle |
|---|---|---|---|
| `psram` | `"8.00 MB"` | `CONFIG_SPIRAM` | `esp_psram_get_size()` |
| `notification` | `"telegram"`, `"email"`, `"pushover"`, `"ifttt"`, `"whatsapp"`, `"homeassistant"` | `ESP3D_NOTIFICATIONS_FEATURE` **und** Typ ≠ none — NVS zur Laufzeit | Einstellung `esp3d_notification_type` |
| `camera` | `"ESP32 Cam"` | `ESP3D_CAMERA_FEATURE` | `esp3d_camera.GetModelString()` |
| `bt` | `"pendant/AA:BB:CC:DD:EE:FF"` | `ESP3D_BT_FEATURE` — zur Laufzeit | `esp3dWifiClient.getHostName()` + `esp3dNetwork.getBTMac()` |
| `sensor` | `"DHT22"`, `"BMP280"`, `"BME280"`, `"ANALOG"` | `ESP3D_SENSOR_FEATURE` | `ESP3DSensor::getModelString()` |
| `sd-update` | `"ON"` / `"OFF"` | `ESP3D_UPDATE_FEATURE` + `ESP3D_SD_CARD_FEATURE` — NVS zur Laufzeit | Einstellung `esp3d_check_update_on_sd` |
| `web-update` | `"enabled"` | `ESP3D_UPDATE_FEATURE` + `ESP3D_HTTP_FEATURE` — zur Compile-Zeit | — |
| `time` | `"ntp"` / `"manual"` | `ESP3D_TIMESTAMP_FEATURE` — NVS zur Laufzeit | Einstellung `esp3d_use_internet_time` |
| `sd` | `"SPI"` / `"SDIO"` | `ESP3D_SD_CARD_FEATURE` — zur Compile-Zeit über die Board-Konfiguration | `esp3dSdConfig.interface_type` |
| `usb` | `"enabled"` | `ESP3D_USB_SERIAL_FEATURE` — zur Compile-Zeit | — |
| `usb-cdc` | `"enabled"` | `ESP3D_USB_CDC_DEVICE_FEATURE` — zur Compile-Zeit | Nativer USB-CDC-Befehlsclient; exklusiv zu `usb`, daher wird derselbe TXT-Slot wiederverwendet |
| `ssdp` | `"enabled"` | `ESP3D_SSDP_FEATURE` — zur Compile-Zeit | — |

> **`notification`** fehlt, wenn der Typ `none` ist — ein fehlender Datensatz bedeutet, dass keine Benachrichtigung konfiguriert ist, nicht dass die Funktion fehlt.

> **`bt`** ist auf Boards ohne PSRAM exklusiv zu WiFi. Wenn BT aktiv ist, ist WiFi deaktiviert und mDNS läuft nicht; dieser Datensatz ist für zukünftige Boards mit PSRAM reserviert.

---

## Hinweise zur Implementierung

- Alle Datensätze werden **zum Zeitpunkt von `begin()` eingefroren** (Boot). Sie spiegeln den NVS-Zustand beim Start wider, nicht Änderungen zur Laufzeit.
- `refreshAnnouncements()` registriert alle Dienste neu von Grund auf und liest NVS erneut ein — die Datensätze werden nach einer Änderung der Einstellungen aktualisiert, die einen Netzwerkneustart auslöst.
- Die Wertepuffer werden in `registerDeviceInfoService()` auf dem Stack alloziert und von `mdns_service_add()` verbraucht, bevor die Funktion zurückkehrt. Keine Heap-Allokation.
- Maximale Größe des TXT-Arrays: **21 Einträge** (`mdns_txt_item_t txt[21]`). Beim Hinzufügen von Datensätzen anpassen. `usb` und `usb-cdc` zählen als ein Slot: ihre Funktionen sind exklusiv (`sanity_check.cmake`).

---

## Dateien

| Datei | Rolle |
|---|---|
| `main/modules/mdns/esp3d_mdns.h` | Klassendeklaration |
| `main/modules/mdns/esp3d_mdns.cpp` | `registerAnnouncedServices()`, `registerDeviceInfoService()` |
| `main/core/commands/esp420.cpp` | `[ESP420]`-Befehl — spiegelt den `log`-Datensatz und andere Felder |
