---
title: "Servizi mDNS — Riferimento ESP3D-X"
---

Protezione: `ESP3D_MDNS_FEATURE`

---

## Servizi registrati

| Tipo di servizio | Proto | Porta | Scopo |
|---|---|---|---|
| `_esp3d._tcp` | TCP | `ESP3D_MDNS_ESP3D_TCP_PORT` (predefinito 8080) | Discovery — endpoint principale di ESP3D |
| `_device-info._tcp` | TCP | uguale | Annuncio delle capacità del dispositivo |
| `_http._tcp` / `_https._tcp` | TCP | porta HTTP | Web server (se `ESP3D_HTTP_FEATURE` + HTTP attivo) |
| `_ws._tcp` | TCP | porta HTTP | Endpoint dati WebSocket (se `ESP3D_WS_SERVER_SERVICE_FEATURE` + WS attivo) |
| `_webdav._tcp` | TCP | porta HTTP | WebDAV (se `ESP3D_WEBDAV_SERVICES_FEATURE` + WebDAV attivo) |
| `_telnet._tcp` | TCP | porta telnet | Socket server (se `ESP3D_SOCKET_SERVER_FEATURE` + socket attivo) |

---

## Record TXT di `_esp3d._tcp`

| Chiave | Valore |
|---|---|
| `firmware` | `ESP3D_CODE_BASE` (`"ESP3D-X"`) |
| `version` | `ESP3D_X_VERSION` |

---

## Record TXT di `_device-info._tcp`

### Record fissi (sempre presenti)

| Chiave | Valore | Origine |
|---|---|---|
| `name` | Nome host del dispositivo | `esp3dWifiClient.getHostName()` |
| `board` | Architettura del chip | `CONFIG_IDF_TARGET` (ad es. `"esp32"`, `"esp32s3"`) |
| `fw` | Base del firmware | `ESP3D_CODE_BASE` (`"ESP3D-X"`) |
| `ver` | Versione del firmware | `ESP3D_X_VERSION` (ad es. `"2.0.0.a14"`) |
| `target` | Target CNC | `ESP3D_TARGET_NAME` (ad es. `"FluidNC"`, `"grblHAL"`) |
| `sdk` | Versione IDF | `IDF_VER` (ad es. `"v5.4.3"`) |
| `flash` | Dimensione del chip flash | `esp_flash_get_size()` (ad es. `"16.00 MB"`) |
| `auth` | Stato della funzione di autenticazione | `"enabled"` / `"disabled"` — `ESP3D_AUTHENTICATION_FEATURE` a tempo di compilazione |
| `log` | Backend/livello del log | `ESP3D_LOG_BACKEND` + `ESP3D_LOG` a tempo di compilazione (ad es. `"serial/debug"`, `"none"`) |
| `fs` | File system flash + dimensione totale | `flashFs.getFileSystemName()` + `getSpaceInfo()` (ad es. `"LittleFS/1.44 MB"`) |

#### Formato del valore `log`

`"<backend>/<level>"` oppure `"none"` quando il logging è disabilitato (`ESP3D_LOG == 0`).

| Valore del backend | Condizione |
|---|---|
| `serial` | `ESP3D_LOG_BACKEND_SERIAL` (predefinito) |
| `sd` | `ESP3D_LOG_BACKEND_SD` |
| `uart2` | `ESP3D_LOG_BACKEND_UART2` |
| `telnet` | `ESP3D_LOG_BACKEND_TELNET` |
| `websocket` | `ESP3D_LOG_BACKEND_WEBSOCKET` |

| Valore del livello | Condizione |
|---|---|
| `all` | `ESP3D_LOG >= ESP3D_LOG_LEVEL_ALL` (4) |
| `debug` | `ESP3D_LOG >= ESP3D_LOG_LEVEL_DEBUG` (3) |
| `warning` | `ESP3D_LOG >= ESP3D_LOG_LEVEL_WARNING` (2) |
| `error` | `ESP3D_LOG >= ESP3D_LOG_LEVEL_ERROR` (1) |
| `none` | `ESP3D_LOG == 0` |

---

### Record condizionali (assente = funzione non compilata o non configurata)

| Chiave | Valore di esempio | Condizione | Origine |
|---|---|---|---|
| `psram` | `"8.00 MB"` | `CONFIG_SPIRAM` | `esp_psram_get_size()` |
| `notification` | `"telegram"`, `"email"`, `"pushover"`, `"ifttt"`, `"whatsapp"`, `"homeassistant"` | `ESP3D_NOTIFICATIONS_FEATURE` **e** tipo ≠ none — NVS a runtime | impostazione `esp3d_notification_type` |
| `camera` | `"ESP32 Cam"` | `ESP3D_CAMERA_FEATURE` | `esp3d_camera.GetModelString()` |
| `bt` | `"pendant/AA:BB:CC:DD:EE:FF"` | `ESP3D_BT_FEATURE` — runtime | `esp3dWifiClient.getHostName()` + `esp3dNetwork.getBTMac()` |
| `sensor` | `"DHT22"`, `"BMP280"`, `"BME280"`, `"ANALOG"` | `ESP3D_SENSOR_FEATURE` | `ESP3DSensor::getModelString()` |
| `sd-update` | `"ON"` / `"OFF"` | `ESP3D_UPDATE_FEATURE` + `ESP3D_SD_CARD_FEATURE` — NVS a runtime | impostazione `esp3d_check_update_on_sd` |
| `web-update` | `"enabled"` | `ESP3D_UPDATE_FEATURE` + `ESP3D_HTTP_FEATURE` — a tempo di compilazione | — |
| `time` | `"ntp"` / `"manual"` | `ESP3D_TIMESTAMP_FEATURE` — NVS a runtime | impostazione `esp3d_use_internet_time` |
| `sd` | `"SPI"` / `"SDIO"` | `ESP3D_SD_CARD_FEATURE` — a tempo di compilazione tramite la configurazione della scheda | `esp3dSdConfig.interface_type` |
| `usb` | `"enabled"` | `ESP3D_USB_SERIAL_FEATURE` — a tempo di compilazione | — |
| `usb-cdc` | `"enabled"` | `ESP3D_USB_CDC_DEVICE_FEATURE` — a tempo di compilazione | Client di comandi USB CDC nativo; in esclusiva con `usb`, quindi riutilizza lo stesso slot TXT |
| `ssdp` | `"enabled"` | `ESP3D_SSDP_FEATURE` — a tempo di compilazione | — |

> **`notification`** è assente quando il tipo è `none`: un record mancante significa che nessuna notifica è configurata, non che la funzione sia assente.

> **`bt`** è in esclusiva con WiFi sulle schede senza PSRAM. Quando il BT è attivo, il WiFi è disattivato e mDNS non viene eseguito; questo record è riservato alle future schede con PSRAM.

---

## Note sull'implementazione

- Tutti i record sono **congelati al momento di `begin()`** (boot). Riflettono lo stato NVS all'avvio, non le modifiche in tempo reale a runtime.
- `refreshAnnouncements()` registra di nuovo tutti i servizi da zero e rilegge NVS: i record vengono aggiornati dopo una modifica delle impostazioni che provoca il riavvio della rete.
- I buffer dei valori sono allocati nello stack in `registerDeviceInfoService()` e consumati da `mdns_service_add()` prima che la funzione restituisca il controllo. Nessuna allocazione nell'heap.
- Dimensione massima dell'array TXT: **21 voci** (`mdns_txt_item_t txt[21]`). Aggiornarla quando si aggiungono record. `usb` e `usb-cdc` contano come un solo slot: le loro funzioni sono in esclusiva reciproca (`sanity_check.cmake`).

---

## File

| File | Ruolo |
|---|---|
| `main/modules/mdns/esp3d_mdns.h` | Dichiarazione della classe |
| `main/modules/mdns/esp3d_mdns.cpp` | `registerAnnouncedServices()`, `registerDeviceInfoService()` |
| `main/core/commands/esp420.cpp` | Comando `[ESP420]` — replica il record `log` e gli altri campi |
