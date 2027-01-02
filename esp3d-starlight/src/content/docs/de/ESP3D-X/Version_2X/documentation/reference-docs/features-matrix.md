---
title: "Funktions×SKU-Matrix (Hardware & Dienste)"
---

> Zuletzt aktualisiert: 2026-03-22  
> Firmware: ESP3D-X / ESP-IDF 5.4.x  

Dieses Dokument listet **Nicht-UI**-Funktionen — Silizium, Peripherie, Transportschichten, Netzwerk, Speicher, CNC-Zielwahl und **G-code / Maschinensteuerung** — im Vergleich zu den **Produkts-SKUs** (Spalten) auf. **TFT-/LVGL-Bildschirme und UX** befinden sich in **[features_ui.md](ui-features-matrix.md)**.

Sie ist gleichzeitig die **Master-Liste für künftige Arbeiten**: Punkte, die in den obigen Matrizen noch **nicht** enthalten sind (oder nur als **—**), werden in **§9 Implementierungs-Backlog** verfolgt (HTTPS, WSS, Zeiterweiterungen usw.). Wenn eine Funktion ausgeliefert wird, **eine Matrixzeile hinzufügen** und die Backlog-Zeile **kürzen oder schließen**.

Bedeutung der Zellen: **✓** / **opt** / **N/A** / **—** / **🚧** — siehe [Matrix-Legende](#matrix-legende-zellwerte) unten. Die Spalte **Erforderlich / hängt ab** erklärt Einschränkungen (Hardware, CMake, Richtlinie).

**Maßgebliche Build-Flags:** Wurzel **`CMakeLists.txt`**, **`cmake/sanity_check.cmake`**.  
**Konflikte & Ausschlüsse:** [feature_resource_matrix.md](feature-resource-matrix.md).  
**Protokolle:** [websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md), [websocket_client.md](../codewiki/websocket_client.md) (ausgehender WebSocket zur CNC).  
**Reihenfolge der Modul-Reviews & Folgearbeiten:** [roadmap_modules.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/roadmap/roadmap_modules.md) (Inventar von `main/modules/`, Phase 1–2).  
**Repo-Tools:** [tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md) (`tools/` — WebSocket-CLI, `wsterm.html`, Flash-Skripte, …).

**UI (Bildschirme, Navigation, CNC- vs. 3D-Layouts):** [features_ui.md](ui-features-matrix.md).

---

## Produktmodell — drei Achsen (zuerst lesen)

Die Firmware trennt die Verantwortlichkeiten, sodass **dasselbe Board der ESP32- + TFT-Klasse** in verschiedenen Rollen ausgeliefert werden kann:

| Achse | Was es ist | Typischer CMake-/Verzeichnisbaum |
|------|------------|----------------------|
| **1. Konnektivität** | Wie das CNC-Handbediengerät mit der **Maschine** spricht: UART, Bluetooth oder IP (TCP / WebSocket). | `SERIAL_SERVICE`, `BT_SERVICE`, `WIFI_SERVICE`, Socket-/WS-Client usw. |
| **2. Board / Eingaben** | **Physische** Peripheriegeräte: TFT, Touch, Drehgeber, Tasten, Summer, SD usw. | Board-Datei `board_config.cmake`, `HARDWARE_*` → `ESP3D_HARDWARE_*_FEATURE`, optional `ESP3D_EMULATE_HARDWARE` |
| **3. Maschinenpersona (CNC vs. 3D)** | Für welche **Controller-Firmware** die UI abgestimmt ist — meist **unterschiedliche LVGL-Bäume**, nicht unterschiedliches Silizium. | `TARGET_FW_FLUIDNC` vs `TARGET_FW_MARLIN` (usw.) → `main/display/cnc/…` vs `main/display/3dprinter/…` |

**Folgerungen**

- **Serielle / BT-/WiFi-Stacks** sind über die verschiedenen Handbediengeräte-Designs hinweg weitgehend **wiederverwendbar**: Ein **minimales** Build (nur TFT + Touch) und ein **vollständiges** PiBot-Style-Build (Encoder + Tasten + Summer) können die **gleichen** Ausgabemodi bereitstellen, *wenn* Funk und Speicher es erlauben (z. B. bleibt WiFi auf ESP32 ohne PSRAM mit BT weiterhin **BUILD⊥**).
- Die **UI** ist das, was sich an fehlende Hardware **anpasst**: weniger physische Eingaben ⇒ mehr Bedienelemente auf dem Bildschirm, Emulation oder vereinfachte Abläufe — siehe **Eingabehardware und UI-Navigation** in [features_ui.md](ui-features-matrix.md).
- **CNC vs. 3D-Drucker** ist für Handbediengeräte der ESP32-Klasse **keine** Hardware-Unterteilung: **Dasselbe Board** kann durch Änderung von **`TARGET_FW_*`** Marlin oder FluidNC als Ziel haben; der **sichtbare Unterschied liegt an der UI** (und an der Befehlssyntax) — siehe **CNC vs. 3D: gleiche Hardware, andere UI** in [features_ui.md](ui-features-matrix.md).

```text
  Connectivity (serial / BT / WiFi IP)
           │
           ▼
  Shared core (G-code host, settings, commands)
           │
     ┌─────┴─────┐
     ▼           ▼
 Board BSP    Target FW persona
 (inputs)     (CNC vs 3D UI)
     │           │
     └─────┬─────┘
           ▼
      LVGL UI  ← features_ui.md
```

---

## Hardware-Eingabeprofile (Beispiele)

Dies sind **beispielhafte Spalten**, keine separaten Firmware-SKUs: Ein Profil wird über CMake + BSP mit einer **Konnektivitäts**-Spalte der Tabelle unten kombiniert.

| Peripherie | PiBot V1 (Referenz-Board) | Minimales Touch-Handbediengerät (Beispiel) | Erforderlich / hängt ab |
|------------|:----------------------------:|:-------------------------------:|-----------------|
| TFT + LVGL | ✓ | ✓ | `TFT_UI_SERVICE`, `TFT_TARGET` / BSP |
| Touch | ✓ | ✓ | BSP |
| Drehgeber | ✓ | — | `HARDWARE_ENCODER` in der Board-Datei `board_config.cmake` |
| Physische Tasten | ✓ | — | `HARDWARE_BUTTONS` |
| Schalter mit mehreren Zuständen | ✓ | — | `HARDWARE_SWITCH` |
| Potentiometer | ✓ | — | `HARDWARE_POTENTIOMETER` |
| Summer | ✓ | opt | `BUZZER_SERVICE` + BSP-Pin |
| SD-Karte | ✓ | opt | `SD_CARD_SERVICE` |
| Umgebungssensor (DHT11/22, BMP280/BME280, Analog) | — | opt | `SENSOR_SERVICE` + einer von `SENSOR_DHT` / `SENSOR_BMP280` / `SENSOR_ANALOG` — siehe [board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md); nicht auf PiBot V1 |
| Virtuelle / emulierte Eingaben | — | ✓ | Wenn ein `HARDWARE_*` deaktiviert ist → `ESP3D_EMULATE_HARDWARE` (siehe `cmake/features.cmake`) |

Die Werte für **PiBot V1** sind in `boards/pibot_pendant_v1_0/board_config.cmake` festgelegt. Eine andere Board-Datei kann ein **reines Touch-Profil** definieren, dabei aber denselben WiFi-/BT-/seriellen Funktionsumfang wiederverwenden.

---

## SKU-Spalten (horizontal) — Konnektivität & Siliziumklasse

| Spalte | Bedeutung |
|--------|---------|
| **PiBot-WiFi** | PiBot CNC Pendant **V1**, **ESP32** (ohne PSRAM), **standardmäßige** Wurzel-`CMakeLists.txt`: `WIFI_SERVICE=ON`, `BT_SERVICE=OFF`. Verwendet das **vollständige Eingabeprofil** aus `board_config.cmake` + standardmäßiges **`TARGET_FW_FLUIDNC`** (UI weiterhin in [features_ui.md](ui-features-matrix.md)). |
| **PiBot-BT** | **Gleiches PCB**, Image mit **`WIFI_SERVICE=OFF`**, **`BT_SERVICE=ON`**. Kein IP → die meisten HTTP-/Cloud-Funktionen **N/A**. Eingabeprofil unverändert, sofern die Board-Datei nicht geändert wird. |
| **S3-PSRAM** | **Platzhalter** für künftiges Silizium (**ESP32-S3 + PSRAM**). Ermöglicht Optionen (z. B. WiFi+BT-Richtlinie, USB, Kamera), unabhängig vom **TFT-Eingabeprofil**. |

---

## Matrix-Legende (Zellwerte)

| Zelle | Bedeutung |
|:----:|---------|
| **✓** | Implementiert **und** für diese SKU anwendbar (Referenz-Image oder immer aktives Subsystem). |
| **opt** | Im Code implementiert; **optionales** CMake / im Standard-Produktimage für **PiBot-WiFi** **deaktiviert** — nur aktivieren, wenn Richtlinie und Speicher es erlauben. |
| **N/A** | **Nicht möglich** auf dieser SKU (fehlende Hardware oder kein IP / kein Funk, wie für diese Spalte definiert). |
| **—** | **Nicht implementiert** in der Firmware (oder für diese Spalte nicht geplant); leere Zelle = wie **—**. |
| **🚧** | Teilweises / in Arbeit befindliches Verhalten. |

Die letzte Spalte **Erforderlich / hängt ab** erklärt **warum** (ersetzt ein vages „hors scope“): *benötigt PSRAM*, *hängt von einer MCU mit USB ab*, *schließt … aus* usw.

---

## 1. Silizium & Board-Hardware

| Funktion | PiBot-WiFi | PiBot-BT | S3-PSRAM | Erforderlich / hängt ab |
|------------|:----------:|:--------:|:--------:|-----------------|
| ESP32 (klassisch) SoC | ✓ | ✓ | N/A | Ausgeliefertes PiBot-Ziel |
| ESP32-S3 SoC | N/A | N/A | ✓ | Künftige SKU; anderes BSP |
| PSRAM | N/A | N/A | opt | S3-Klasse; **PiBot V1 hat kein PSRAM** → WiFi+BT gleichzeitig **N/A** auf PiBot |
| Flash 8 MB (Standard-Image) | ✓ | ✓ | opt | `MEMORY_8_MB` |
| Flash 4 MB | opt | opt | opt | `MEMORY_4_MB` |
| TFT + Touch (ST7789-Klasse) | ✓ | ✓ | opt | Hängt von der Board-Datei ab |
| Tasten / Encoder / Schalter / Potentiometer | ✓ | ✓ | opt | PiBot-BSP |
| Summer | ✓ | ✓ | opt | BSP |
| Helligkeit PWM | ✓ | ✓ | opt | BSP |
| SD-Karte (SPI) | ✓ | ✓ | opt | BSP |
| SDIO SD | N/A | N/A | N/A | **Benötigt** SDIO-fähiges Routing; nicht auf PiBot V1 |
| USB **Device** CDC (`USB_SERIAL_SERVICE`) | N/A | N/A | opt | **Hängt ab von** einer MCU mit nativem USB-Device + BSP (ESP32 klassisch verwendet ein **externes USB–UART** zum RJ11; kein TinyUSB-CNC-Link auf PiBot). **Erneut prüfen**, wenn ein USB-fähiges Handbediengerät-Board existiert. |
| USB OTG **Host** (Handbediengerät als Host) | N/A | N/A | opt | **Benötigt** host-fähiges USB + Stromversorgung; nicht PiBot V1 |
| Umgebungssensor (DHT11/22, BMP280/BME280, Analog) | — | — | opt | `SENSOR_SERVICE` + `SENSOR_DHT` / `SENSOR_BMP280` / `SENSOR_ANALOG`; ein Typ pro Build; nicht auf PiBot V1; Treiber in `hardware/common/drivers/sensor_*/`; siehe [board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md) |
| Kamera | N/A | N/A | opt | **Benötigt** PSRAM + BSP; nicht auf PiBot |
| OLED (zweiter Bildschirm) | — | — | — | Nicht implementiert |
| Recovery-Brücke / Pin | — | — | — | Nicht implementiert |

---

## 2. Kommunikation — CNC & lokale Verbindungen

| Funktion | PiBot-WiFi | PiBot-BT | S3-PSRAM | Erforderlich / hängt ab |
|------------|:----------:|:--------:|:--------:|-----------------|
| UART seriell (RJ11 / CNC) | ✓ | ✓ | ✓ | `SERIAL_SERVICE` |
| Bluetooth Classic SPP (CNC) | N/A | ✓ | opt | **PiBot-WiFi:** **N/A** — **BUILD⊥** WiFi vs. BT (ohne PSRAM). **PiBot-BT:** primärer CNC-Pfad, wenn WiFi deaktiviert ist |
| Bluetooth LE GATT (CNC) | N/A | ✓ | opt | Wie Spalte SPP |
| WiFi STA / AP | ✓ | N/A | ✓ | **PiBot-BT:** **N/A** — WiFi-Stack in dieser SKU deaktiviert |
| TCP-Socket **Client** → CNC | opt | N/A | opt | **Benötigt** WiFi; `SOCKET_CLIENT_SERVICE`; **BUILD⊥** mit WS-Client, WebUI, SSDP, WS-Server |
| TCP-Socket **Server** ← CNC | opt | N/A | opt | **Benötigt** WiFi; **BUILD⊥** mit Socket-Client |
| WebSocket **Client** → CNC (`ws://`) | ✓ | N/A | opt | **Benötigt** WiFi + `WEB_SERVICES`; im Template standardmäßig ON; **BUILD⊥** mit `SOCKET_CLIENT_SERVICE` |
| MKS / druckerspezifisch seriell | — | — | — | Nicht vorgesehen |
| RX/TX-Pin-Vertauschung (Einstellung) | ✓ | ✓ | ✓ | |

---

## 3. Netzwerk & Dienste (benötigen IP)

| Funktion | PiBot-WiFi | PiBot-BT | S3-PSRAM | Erforderlich / hängt ab |
|------------|:----------:|:--------:|:--------:|-----------------|
| mDNS | ✓ | N/A | opt | **Benötigt** `WIFI_SERVICE` |
| SSDP | ✓ | N/A | opt | **Benötigt** WiFi; verboten mit `SOCKET_CLIENT_SERVICE` (Sanity-Check) |
| HTTP-Server (`WEB_SERVICES`) | ✓ | N/A | opt | **Innerhalb** von `if(WIFI_SERVICE)` in CMake — **N/A** im reinen BT-Image |
| WebUI-Bundle + `/ws` (webui-v3) | ✓ | N/A | opt | **Benötigt** WiFi + `WEBUI_SERVER` |
| WebSocket-**Daten** `/wsdata` (esp3d-v1, V1-Binär) | opt | N/A | opt | `WS_SERVER_SERVICE`; im PiBot-Template standardmäßig **OFF** (Speicher / SKU); siehe [websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md) |
| WebDAV | opt | N/A | opt | `WEBDAV_SERVICES` |
| FTP-Server | — | — | — | **Nicht geplant** — WebDAV + `/wsdata` verwenden (**esp3d-v1**); siehe [roadmap_modules.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/roadmap/roadmap_modules.md) |
| NTP / Zeitdienst | opt | N/A | opt | `TIME_SERVICE` |
| HTTP-Authentifizierung (zur Compile-Zeit) | opt | N/A | opt | `ESP3D_AUTHENTICATION` |

---

## 4. Benachrichtigungen (überwiegend HTTP)

| Funktion | PiBot-WiFi | PiBot-BT | S3-PSRAM | Erforderlich / hängt ab |
|------------|:----------:|:--------:|:--------:|-----------------|
| Framework + TFT-Toast | ✓ | ✓ | opt | Lokale UI |
| WebUI `NOTIFICATION:` | ✓ | N/A | opt | **Benötigt** WiFi + WebUI |
| E-Mail / Pushover / IFTTT / Telegram / HA / WhatsApp | ✓ | N/A | opt | **Benötigt** `NOTIFICATIONS_SERVICE` + **ausgehende IP** (WiFi) |

---

## 5. Speicher & Update

| Funktion | PiBot-WiFi | PiBot-BT | S3-PSRAM | Erforderlich / hängt ab |
|------------|:----------:|:--------:|:--------:|-----------------|
| LittleFS auf Flash | ✓ | ✓ | ✓ | |
| FAT auf Flash | opt | opt | opt | `USE_FAT_INSTEAD_OF_LITTLEFS` |
| SD-Dateisystem | ✓ | ✓ | opt | `SD_CARD_SERVICE` |
| GlobalFS (WebDAV-Vereinigung) | opt | N/A | opt | **Benötigt** WebDAV + IP |
| Firmware-Update von SD | ✓ | ✓ | ✓ | `UPDATE_SERVICE` |
| OTA über WebUI | ✓ | N/A | opt | **Benötigt** WiFi |
| Bootloader-/Partitions-Update von SD | — | — | — | So konzipiert: nur App-Partition |

---

## 6. CNC-Firmware-**Ziele** (Wahl zur Compile-Zeit)

Ein Ziel pro Image; alle sind im Baum **implementiert** — **✓** bedeutet = in CMake wählbar für **PiBot-WiFi** / **PiBot-BT**; **S3** ebenso.

| Ziel | PiBot-WiFi | PiBot-BT | S3-PSRAM | Erforderlich / hängt ab |
|--------|:----------:|:--------:|:--------:|-----------------|
| FluidNC | ✓ (Standard) | ✓ | ✓ | `TARGET_FW_FLUIDNC` |
| grblHAL / GRBL | opt | opt | opt | Andere `TARGET_FW_*` |
| Marlin / Repetier / Smoothieware | opt | opt | opt | 3D-UI-Pfade — [features_ui.md](ui-features-matrix.md) |

Ansichten, Navigation, CNC vs. 3D-Benutzeroberfläche: **[features_ui.md](ui-features-matrix.md)**.

---

## 7. G-code / Maschinensteuerung

| Funktion | PiBot-WiFi | PiBot-BT | S3-PSRAM | Benötigt / hängt ab |
|------------|:----------:|:--------:|:--------:|-----------------|
| Priority-Pipeline, Jog, Overrides, Arbeitsbereich, Homing, SD-Job, FluidNC-orientierte Steuerung | ✓ | ✓ | opt | **Hängt ab** von der gewählten `TARGET_FW_*` |
| Host-G-code-Stream (grbl / ohne SD / lokale Makros) | 🚧 | 🚧 | 🚧 | Nur seriell/USB/BT; FluidNC/grblHAL SD-Jobs verwenden `$SD/Run` / `$F=` — siehe [gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) |
| Automatisches Skript beim Start | opt | opt | opt | `ESP3D_LUA_AUTOSTART_SCRIPT` in `customizations/lua/customizations.h` |
| Lua-5.4-Skripting / GPIO | opt | opt | opt | `LUA_INTERPRETER_SERVICE=ON` — siehe [lua_interpreter.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/lua_interpreter.md) |

---

## 8. Wie dies für die **Produktplanung** zu lesen ist

- **✓** auf **PiBot-WiFi** = was die **standardmäßig eingecheckte CMake-Konfiguration** für das WiFi-Handbediengerät ausliefern soll.  
- **opt** = die Entwicklung kann es aktivieren, muss aber den **Speicher** ([esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)) und die **Policy** ([feature_resource_matrix.md](feature-resource-matrix.md)) prüfen.  
- **N/A** = diese Funktion in dieser SKU-Spalte **nicht** planen, ohne **Hardware oder Funkauswahl zu ändern**.  
- **—** = Backlog / nicht implementiert; **Benötigt / hängt ab** nennt, was erforderlich wäre (Silizium, PSRAM, USB, zweites Produkt).

---

## 9. Umsetzungs-Backlog

**Workflow:** Eintrag auswählen → Design (Speicher, CMake, Dokumentation) → umsetzen → als **Matrixzeile** (§1–§7) mit **✓** / **opt** aufnehmen → Zeile hier aktualisieren oder entfernen.

| Thema | Status | Hinweise / Abhängigkeiten |
|-------|--------|------------------------|
| **HTTPS** (TLS für eingebetteten HTTP-Server) + **Brotli**-Komprimierung | 🚧 Implementiert (`HTTPS_SERVICE`-Option) | **PSRAM-SKU erforderlich** — siehe [https_tls_setup.md](https-tls-setup.md) für Zertifikatserstellung und Upload |
| **WSS** (`wss://`) — WebUI `/ws`, `/wsdata` serverseitig | 🚧 Implementiert | Kostenlos, wenn `HTTPS_SERVICE=ON`: Die WebSocket-Handler werden über `esp_https_server` automatisch zu `wss://`. Der WS-**CNC-Client** (`wss://` ausgehend) ist getrennt — implementiert ohne Zertifikatsprüfung (`skip_cert_common_name_check`, LAN + selbstsigniertes CNC); **CA-Verifizierung** noch offen — siehe [websocket_client.md](../codewiki/websocket_client.md#tls--wss-support) |
| **Zeitdienst** — über den aktuellen `TIME_SERVICE` / NTP opt hinaus erweitern | Teilweise | Heute: optionales NTP über CMake. Backlog: UI-Feinschliff, Zeitzonen-Sonderfälle, **RTC-Hardware**, falls ein Board eine erhält |
| **Lua-5.4-Skripting** / GPIO / CNC bidirektional | ✅ Implementiert | `LUA_INTERPRETER_SERVICE=ON`; ~32 KB Heap; im BT-Modus mit Vorsicht verwenden (wenig Heap); siehe [lua_interpreter.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/lua_interpreter.md) und [lua_scripting.md](lua-scripting-guide.md) |
| **FTP**-Server | Nicht geplant | Ersetzt durch WebDAV + WebSocket-Datenkanal; Policy in [roadmap_modules.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/roadmap/roadmap_modules.md) |
| **WebSocket-Authentifizierung** (Session / Token beim Upgrade) | Erledigt (V1) / V2-Entwurf | V1-Stream-Authentifizierung an ESP3D angelehnt — [websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md), [authentication_lifecycle.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md). Explizites Auth-Signal vor dem Login (`IH` `auth`-Byte) im `esp3d-v2`-Entwurf — [websockets_protocol_V2_0_draft.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/websockets_protocol_V2_0_draft.md) |
| **API-Key-Authentifizierung** (Admin-/Benutzer-Keys = HMAC des Passworts + gerätespezifisches Geheimnis; HTTPS `Bearer` / `X-Api-Key`, `pwd=<key>` über seriell, BT, `wss`; `[ESP560]`) | Geplant (a15), nur Design | Mit ESP3D geteilt. Master-Kopie: `esp3d.io/esp3d-starlight/docs/roadmap/`; byte-identische lokale Kopie [ESP3D API Key Authentication — Design Spec.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/roadmap/ESP3D%20API%20Key%20Authentication%20%E2%80%94%20Design%20Spec.md). Benötigt `HTTPS_SERVICE` — siehe [release_plan.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/roadmap/release_plan.md) |
| **SD-Bootloader / vollständige Partition** Update | Geplant | Policy + Tooling; heute nur App-OTA/SD |
| **Kamera** Aufnahme + HTTP/WebUI | Geplant | **Benötigt** S3 + PSRAM + BSP (§1) |
| **Host-G-code-Stream** (reines GRBL ohne SD — nächste SKU) | In Arbeit | Phase 1 Host-Scheduler fertig; Handler + UI noch zu definieren — [grbl_no_sd_preparation.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/roadmap/grbl_no_sd_preparation.md) |
| **Automatisches Skript beim Start** | Geplant | G-code-Host-Hook; UI-Schalter optional |
| **Ethernet** (Kernunterstützung, ESP3D-3.x-Parität) | Geplant (hinzugefügt 2026-10-30) | ESP3D 3.x hat Ethernet-Funkmodi (`[ESP110]` `ETH-STA` / `ETH-AP`), einen Ethernet-STA-Fallback und Ethernet-Statik-IP-Einstellungen. ESP3D-X hat **noch keinen Ethernet-Code**: keinen `ESP3DRadioMode`-Wert, keine CMake-Option / `sanity_check.cmake`-Regel, keine Einstellungen, keine `esp_eth`-Verwendung in `main/`. PHY-/SPI-Ethernet-Treiber: ESP-IDF `esp_eth` (heute kein Ethernet-Treiber in `hardware/`). **Kein Board in `boards/`, um es zu validieren**, und es gibt heute kein Ethernet-Board mit Display, daher wäre das erste Board headless. Benennung: beim Hinzufügen `[ESP110]` an ESP3D 3.x angleichen (`ETH-STA` / `ETH-AP`) |
| **Benennung der Funkmodi** (Modi über Befehle / INI / WebUI hinweg klären) | Geplant (hinzugefügt 2026-10-30) | Dieselben Modi haben je nach Fundort unterschiedliche Namen. Setup-AP (`wifi_ap_config`): `WIFI-SETUP` in `[ESP104]` / `[ESP110]` / INI `sta_fallback` (seit 2026-10-30), `SETUP` in INI `radio_mode`, `CONFIG` in `[ESP800]` `RadioMode` (von der WebUI gelesen). Andere `[ESP110]`-Tokens (`STA`, `AP`, `BTSERIAL`, `BTBLE`, `OFF`) weichen von ESP3D 3.x ab (`WIFI-STA`, `WIFI-AP`, `BT`, `ETH-STA`, `ETH-AP`, `OFF`), und ESP3D hat ein einzelnes `BT`, wo ESP3D-X BT seriell und BLE hat. `wifi_ap_limited` wird von `[ESP104]` gemeldet (`LIMITED`), kann aber nicht gesetzt werden. Zu tun: eine Benennungstabelle für alle Einstiegspunkte, jeden Konsumenten prüfen (WebUI, TFT-Bildschirme, Skripte, INI-Dateien im Feld), bevor umbenannt wird, und die alten INI-Namen bei Bedarf als Aliasse behalten. Verknüpft mit der Ethernet-Zeile (`ETH-*`-Modi) |
| **Benennung des Output-Clients** (`[ESP950]` USB: OTG vs. CDC) | Teilweise erledigt (2026-10-30) | Namen festgelegt: `USB-OTG` (USB-Host-Client, `usb_serial`: das Handbediengerät spricht den USB-Port der Steuerung an) und `USB-CDC` (nativer USB-Device-Client). **Erledigt:** `[ESP950]` meldet und akzeptiert `USB-OTG` (war `USB`, was es nicht mehr akzeptiert); INI `system/output` akzeptiert `USB-OTG` und behält `USB` als Alias für INI-Dateien im Feld. ESP3D 3.x verwendet weiterhin `USB`. `USB-CDC` (CNC-Output-Rolle, Phase 6 von [usb_device_cdc_client_study.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/usb_device_cdc_client_study.md)) in `[ESP950]` und INI `system/output` seit 2026-10-31. **Verbleibend (a15):** Benutzerdoku und esp3d.io-Seiten für `USB-CDC`; Beschriftung des Output-Clients in `[ESP400]` `usb port`; Eintrag im TFT-Output-Auswähler, sobald ein Display-Board USB CDC erhält |

Hier Zeilen für neue Epics (z. B. Matter, Ethernet-PHY) hinzufügen, bevor sie im Code existieren.

---

### 9.1 HTTPS + Brotli — Speicheranalyse und Voraussetzungen

**Warum PSRAM erforderlich ist (nicht optional):**

Der Overhead des TLS-Protokolls (mbedTLS, `esp_https_server`) ist unabhängig vom Zertifikatstyp.
Ein selbstsigniertes Zertifikat kostet fast so viel RAM wie ein CA-signiertes — die Einsparung ist minimal (~2 KB für die Kette). Kosten verursacht der TLS-Protokoll selbst:

| Komponente | Typische Größe |
|---|---|
| SSL-Kontext (`mbedtls_ssl_context`) | ~20–30 KB |
| TLS-IN-Record-Puffer | 16 KB (Standard) |
| TLS-OUT-Record-Puffer | 16 KB (Standard) |
| Parsing von Zertifikat + privatem Schlüssel | ~4–6 KB |
| Crypto-Zwischenspeicher (RSA/ECDSA-Operationen) | ~4–8 KB |
| **Minimum pro Verbindung insgesamt** | **~50 KB** |

Verfügbares DRAM im WiFi-STA-Modus: **~75 KB frei**, aber der größte zusammenhängende Block sinkt
während der CNC-Initialisierung auf **~928 B** (gemessen). Eine 50-KB-Allokierung wird unter realer Last
scheitern — der Heap ist zu fragmentiert, auch wenn die Summe des freien Speichers ausreichend aussieht.

**mbedTLS-Tuning (möglich, aber ohne PSRAM nicht ausreichend):**

Die folgenden `sdkconfig`-Optionen reduzieren den TLS-Overhead. Sie helfen, beseitigen aber nicht
die PSRAM-Anforderung:

| Option | Standard | Reduziert | Risiko |
|---|---|---|---|
| `MBEDTLS_SSL_IN_CONTENT_LEN` | 16 384 B | 4 096 B | Lehnt große TLS-Records einiger Clients ab |
| `MBEDTLS_SSL_OUT_CONTENT_LEN` | 16 384 B | 4 096 B | Kann Chunked-Uploads beschädigen |
| ECDSA P-256 statt RSA 2048 verwenden | — | spart ~4 KB Crypto-Zwischenspeicher | Kleineres Zertifikat, schnellerer Handshake |
| Unbenutzte Cipher-Suiten deaktivieren | — | spart ~2–4 KB Code+Daten | AES-GCM muss für die Browserkompatibilität bleiben |

Mit allen Tuning-Maßnahmen: **~25–30 KB Minimum pro Verbindung**. Immer noch eine große einzelne
Allokierung auf einem fragmentierten Heap. Unter gleichzeitiger HTTP- + CNC- + LVGL-Last ist ein
OOM-Crash realistisch.

**Brotli-Komprimierung:**

Browser senden `Accept-Encoding: br` nur über HTTPS (Chrome, Firefox, Edge erzwingen das).
Die serverseitige Brotli-Kodierung benötigt ~8–16 KB zusätzlichen Arbeitspeicher pro Antwort.
Das erhöht den Druck zusätzlich über die TLS-Basislinie hinaus.

**Empfohlener Umsetzungsweg:**

1. **Hardware-Voraussetzung:** PSRAM-SKU (ESP32-S3 oder ESP32 mit 4 MB PSRAM).
   mbedTLS kann so konfiguriert werden, dass es seine Puffer aus dem PSRAM alloziert (`CONFIG_MBEDTLS_EXTERNAL_MEM_ALLOC`),
   wodurch DRAM für LVGL- und CNC-Aufgaben frei wird.
2. **HTTP durch HTTPS ersetzen** — nicht beide parallel betreiben (verdoppelt die Speicherkosten).
3. **Selbstsigniertes Zertifikat**, gespeichert in NVS oder Flash-Partition — für LAN-Nutzung akzeptabel;
   vermeidet Infrastruktur zur Zertifikatsverlängerung.
4. **mbedTLS-Tuning** aus der Tabelle oben anwenden, als sekundäre Optimierung, nachdem PSRAM
   als funktionierend bestätigt ist.
5. **Brotli** kann als Compile-Time-Option hinzugefügt werden, sobald HTTPS stabil ist —
   statische Assets (WebUI) zur Build-Zeit vorkomprimieren, statt zur Laufzeit zu komprimieren.

**Nicht auf Hardware ohne PSRAM versuchen.** Das Risiko eines OOM unter realer Last ist für ein
produktives CNC-Handbediengerät, bei dem ein Absturz während der Bearbeitung inakzeptabel ist, zu hoch.

---

## 10. Pflege des Dokuments

- [ ] Matrixzeile **USB-seriell** erneut prüfen, sobald eine **USB-Device**-Platine für das Handbediengerät existiert.  
- [ ] Eine **vierte SKU-Spalte** hinzufügen, falls ein weiteres ausgeliefertes Board vom PiBot-/S3-Platzhalter abweicht.  
- [ ] Zur Spezifikation **WebSocket-Authentifizierung**: Matrixzeilen in §3 ergänzen + Zeile in §9 kürzen.  
- [ ] [features_ui.md](ui-features-matrix.md) aktuell halten, wenn Backlog-Einträge **Ansichten** oder **Einstellungen** benötigen.  
- [ ] Nach der Auslieferung eines §9-Eintrags die **Matrizen aktualisieren** und die Backlog-Zeile **löschen oder kürzen**.
