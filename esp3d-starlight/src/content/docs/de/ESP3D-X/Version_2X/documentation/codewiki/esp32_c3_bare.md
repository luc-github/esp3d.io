---
title: "ESP32_C3_BARE Board-Modul"
---

# ESP32_C3_BARE Board-Modul

Das Board-Support-Modul **ESP32_C3_BARE** stellt Build-Skripte, BSP-Definitionen und die Hardwarekonfiguration für eine minimale ESP32-C3-basierte Brücke von WiFi zur seriellen Schnittstelle bereit. Anders als die Boards mit Display in diesem Repository (siehe [pibot_pendant_v1_0_bsp.md](pibot_pendant_v1_0_bsp.md) oder [esp32_3248s035r.md](esp32_3248s035r.md)) ist dieses Board **headless**: Es hat kein TFT, keinen Touch-Controller und keine LVGL-Benutzeroberfläche. Sein einziger Zweck besteht darin, einen CNC-Controller (Grbl / grblHAL / FluidNC) über UART mit einem entfernten Web-UI-Client über WiFi zu verbinden.

---

## Inhaltsverzeichnis

1. [Zweck und Umfang](#1-zweck-und-umfang)
2. [Hardwareprofil](#2-hardware-profil)
3. [Modularchitektur](#3-modularchitektur)
4. [BSP-Komponente](#4-bsp-komponente)
5. [Buildsystem](#5-bausystem)
6. [Build-Varianten](#6-build-varianten)
7. [Flash-Layout](#7-flash-layout)
8. [FreeRTOS-Task-Übersicht](#8-freertos-task-übersicht)
9. [Funktionsbeschränkungen](#9-einschränkungen-der-funktionen)
10. [Build-Workflow](#10-build-workflow)
11. [Funktionsvergleich mit anderen Boards](#11-funktionsvergleich-mit-anderen-boards)
12. [Verwandte Dokumentation](#12-verwandte-dokumentation)

---

## 1. Zweck und Umfang

Der ESP32-C3-BARE dient als **headless WiFi-Brücke** zwischen einem Host-PC, auf dem die Web UI läuft, und einer CNC-Maschine, die über eine serielle UART-Schnittstelle angeschlossen ist. Die Architektur ist bewusst minimal:

- **WiFi** → stellt die eingebettete Web UI bereit und verarbeitet HTTP + WebSocket, mDNS, SSDP und OTA-Updates.
- **Seriell (UART0)** → leitet GCode-Befehle an den CNC-Controller weiter und gibt die Antworten zurück.

Es gibt überhaupt keine lokale Benutzeroberfläche. Die gesamte Benutzerinteraktion erfolgt remote über einen Browser.

```mermaid
graph LR
    PC["PC / Browser\n(Weboberfläche)"]
    C3["ESP32-C3-BARE\n(WiFi-Brücke)"]
    CNC["CNC-Controller\n(Grbl / grblHAL / FluidNC)"]

    PC <-->|"HTTP / WebSocket\n(WiFi 802.11)"| C3
    C3 <-->|"UART0 (seriell)\nTX=GPIO21 RX=GPIO20\n115200 Baud"| CNC
```

---

## 2. Hardware-Profil

| Eigenschaft | Wert |
|---|---|
| SoC | ESP32-C3 (einkerniger RISC-V, 160 MHz) |
| Flash | 4 MB (DIO, 80 MHz) |
| PSRAM | Keine |
| Anzeige | Keine (headless) |
| Touch | Keiner |
| Bluetooth | Nicht verwendet (nur-WiFi-Varianten) |
| USB | Nur USB-JTAG/CDC (kein USB OTG) |
| UART (CNC) | UART0 — TX: GPIO21, RX: GPIO20 |
| UART-Baudrate | 115200, 8N1, keine Flusskontrolle |
| SD-Karte | SPI über Multiplexer — **Pins noch offen, Umsetzung zurückgestellt** |
| Board-Hostname | `ESP32-C3-BARE` |
| WiFi-Fallback | Modus 1 (bei Verbindungsfehler in STA bleiben) |
| Board-Name-String | `"ESP32-C3-BARE"` |
| Board-Version | `"v1.0"` |

---

## 3. Modularchitektur

### 3.1 Verzeichnisstruktur des Repository

```
boards/ESP32_C3_BARE/
├── board_config.cmake          # IDF_TARGET, sdkconfig selection, feature overrides
├── flash_params.json           # esptool flash parameters (chip, mode, freq, reset)
├── partitions_4mb.csv          # Single-OTA partition table for 4MB flash
├── sdkconfig.4mb.wifi          # Default sdkconfig for 4MB WiFi build
├── build_scripts/
│   ├── build_one.py            # CLI entry-point: build or check a single variant
│   ├── common.py               # Shared build helpers: build_variant, check_variant
│   └── variants.py             # Variant definitions and make_variant_args()
└── components/
    └── bsp/
        ├── CMakeLists.txt      # BSP IDF component registration
        ├── board_config.h      # Pin assignments and hardware constants
        ├── board_init.h / .c   # board_init(), board_get_name(), board_get_version()
        ├── serial_def.h        # Extern declaration of esp3dSerialConfig
        ├── sd_def.h            # SD card config (SPI via multiplexer, pins NC)
        └── tasks_def.h         # FreeRTOS task sizes, priorities, and buffer sizes
```

### 3.2 Zusammenhänge zwischen den Komponenten

```mermaid
graph TD
    subgraph Build_Scripts["Build-Skripte"]
        B1["build_one.py\nmain()"]
        B2["common.py\nbuild_variant()\ncheck_variant()"]
        B3["variants.py\nmake_variant_args()\nVARIANTS{}"]
        B1 --> B2
        B1 --> B3
        B2 --> B3
    end

    subgraph BSP["BSP-Komponente (components/bsp/)"]
        H1["board_config.h\nPin-Definitionen, UART-Parameter"]
        H2["tasks_def.h\nStackgrößen, Prioritäten"]
        H3["board_init.c\nboard_init()"]
        H4["serial_def.h\nesp3dSerialConfig"]
        H5["sd_def.h\nesp3dSdConfig"]
        H3 --> H1
        H4 --> H1
        H4 --> H2
        H5 --> H1
    end

    subgraph Config["Board-Konfiguration"]
        C1["board_config.cmake\nIDF_TARGET, sdkconfig,\nerzwungen ausgeschaltete Funktionen"]
        C2["sdkconfig.4mb.wifi\nCPU, WiFi, HTTP, RTOS\nStandardeinstellungen"]
        C3["partitions_4mb.csv\nFlash-Layout"]
        C4["flash_params.json\nDIO 80MHz esp32c3"]
        C1 --> C2
        C1 --> C3
    end

    Build_Scripts -->|"ruft idf.py mit\nCMake -D-Flags auf"| Config
    Config -->|"lädt BSP-Include-Pfade"| BSP
    BSP -->|"wird verwendet von"| CORE["Core-Plattform\n(esp3d_core, serial_client,\nnetwork, http_service)"]
```

---

## 4. BSP-Komponente

Das BSP für dieses Board ist bewusst minimal — es gibt kein Display, keinen Touch-Controller, keinen Encoder und keine Wiederherstellungsanwendung ab Werk.

### 4.1 `board_init.c`

```c
esp_err_t board_init(void)       // logs board name and returns ESP_OK
const char* board_get_name()     // returns "ESP32-C3-BARE"
const char* board_get_version()  // returns "v1.0"
```

Im Vergleich zu Boards mit Display (die `init_lvgl()`, `init_touch_controller()`, `lvgl_flush_cb()` usw. aufrufen) führt dieses BSP beim Start keine Peripherie-Initialisierung durch. Alle Hardware, die die Firmware benötigt (UART, WiFi, HTTP-Stack), wird von den jeweiligen Modulen in der Kernplattform initialisiert.

### 4.2 `board_config.h` — Pin-Belegungen

| Konstante | Wert | Beschreibung |
|---|---|---|
| `UART_TX_PIN` | `GPIO_NUM_21` | UART0 TX → CNC RX |
| `UART_RX_PIN` | `GPIO_NUM_20` | UART0 RX ← CNC TX |
| `UART_BAUD_RATE_BPS` | `115200` | Standard-Baudrate für CNC |
| `UART_PORT_IDX` | `UART_NUM_0` | Hardware-UART-Port |
| `UART_RX_BUFFER_SIZE` | `512` | UART-RX-Ringpuffer |
| `UART_RX_FLUSH_TIMEOUT` | `1500` ms | Flush-Timeout bei Inaktivität |
| `SD_MISO/MOSI/CLK/CS` | `GPIO_NUM_NC` | **Nicht angeschlossen — SD zurückgestellt** |
| `SD_SPI_FREQ_KHZ` | `4000` | SPI-Frequenz, wenn SD implementiert ist |

### 4.3 `tasks_def.h` — FreeRTOS-Dimensionierung

Da der ESP32-C3 **single-core** ist, verwenden alle Tasks Core 0. Es gibt keine Trennung zwischen Core 1 / Core 0, wie sie auf den Dual-Core-Boards (Xtensa / ESP32-S3) besteht.

Die vollständige Tabelle finden Sie in [§8 FreeRTOS-Task-Übersicht](#8-freertos-task-übersicht).

### 4.4 `sd_def.h` — SD-Karte (zurückgestellt)

Die SD-Karte verwendet SPI über einen Multiplexer. Alle vier SPI-Pins sind derzeit `GPIO_NUM_NC`. Die Konfigurationsstruktur `esp3dSdConfig` ist vorhanden und korrekt typisiert, aber die Hardware ist noch nicht verdrahtet. Aktivieren Sie `SD_CARD_SERVICE` erst, wenn das Multiplexer-Design finalisiert ist und die Pins zugewiesen wurden.

### 4.5 CMake-Abhängigkeiten

Die BSP-Komponente deklariert die folgenden IDF-Komponentenanforderungen:

```
esp_timer  |  esp3d_log  |  nvs_flash  |  driver  |  esp3d_activity_manager
```

Es gibt keine Abhängigkeiten von LVGL, von einem Display-Treiber oder von einem Touch-Treiber.

---

## 5. Bausystem

### 5.1 Aufgaben der Skripte

| Skript | Aufgabe |
|---|---|
| `build_one.py` | CLI-Einstiegspunkt: parst den Variantsnamen und die Flags, leitet an `build_variant()` oder `check_variant()` weiter |
| `common.py` | Build-Engine auf niedriger Ebene: ruft `idf.py` auf, erzwingt `IDF_TARGET=esp32c3`, verwaltet die Build-Verzeichnisse, erzeugt die Flash-Map |
| `variants.py` | Datenschicht: definiert das `VARIANTS`-Dictionary und die Factory `make_variant_args()` |

### 5.2 Muster von `make_variant_args()`

Alle in `ROOT_CMAKE_OPTIONS` aufgeführten CMake-Optionen werden zuerst auf `OFF` gesetzt, danach werden die für die jeweilige Variante spezifischen Flags auf `ON` geschaltet. Dieses explizite Muster aus Whitelist und anschließender Aktivierung verhindert, dass veraltete oder geerbte CMake-Cache-Werte unbeabsichtigte Funktionen aktivieren.

```python
DEFAULT_OFF_CMAKE_ARGS = ["-D", "OPTION_A=OFF", "-D", "OPTION_B=OFF", ...]

def make_variant_args(*on_flags):
    args = DEFAULT_OFF_CMAKE_ARGS.copy()
    for flag in on_flags:          # e.g. "WIFI_SERVICE=ON"
        args.extend(["-D", flag])
    return args
```

### 5.3 Build-Ablauf

```mermaid
flowchart TD
    CLI["python build_one.py\n<variant> [--clean] [--check]"]
    PARSE["Variantsnamen parsen\naus VARIANTS + FACTORY_VARIANTS"]
    CHECK{"--check-Flag?"}
    CLEAN{"--clean-Flag?"}
    RM["Build-Verzeichnis\nund Installer-Verzeichnis entfernen"]
    RECONF["idf.py reconfigure\n(nur CMake-Konfiguration)"]
    BUILD["idf.py build\n(IDF_TARGET=esp32c3 erzwungen)"]
    SIZE["idf.py size\n(Größenbericht ausgeben)"]
    MAP["generate_flash_map()\n→ installer/<config>/<config>.json"]
    OK["Exit 0 - OK"]
    FAIL["Exit ungleich 0 - FEHLGESCHLAGEN"]

    CLI --> PARSE --> CHECK
    CHECK -->|Ja| RECONF
    CHECK -->|Nein| CLEAN
    CLEAN -->|Ja| RM --> OK
    CLEAN -->|Nein| BUILD
    RECONF -->|"rc == 0"| OK
    RECONF -->|"rc != 0"| FAIL
    BUILD -->|"rc != 0"| FAIL
    BUILD -->|"rc == 0"| SIZE --> MAP --> OK
```

### 5.4 Durchsetzung des IDF-Ziels

`common.py` schreibt eine Marker-Datei `.idf_target` im Build-Verzeichnis. Beim nächsten Aufruf wird das gesamte Build-Verzeichnis **gelöscht**, bevor neu konfiguriert wird, falls das zwischengespeicherte Ziel von `"esp32c3"` abweicht. Auf diese Weise werden subtile Cache-Korruptionen des CMake zwischen verschiedenen Zielen verhindert.

```python
EXPECTED_IDF_TARGET = "esp32c3"

def _ensure_clean_build_dir(build_dir):
    marker = os.path.join(build_dir, ".idf_target")
    if os.path.isdir(build_dir):
        cached = open(marker).read().strip() if os.path.isfile(marker) else None
        if cached != EXPECTED_IDF_TARGET:
            shutil.rmtree(build_dir)   # wipe stale build
```

### 5.5 Produktions- und EntwicklungsbUILds

| Flag | Wirkung |
|---|---|
| *(Standard)* | `PROD_BUILD=ON` wird automatisch eingefügt |
| `--dev` an das Skript übergeben | `PROD_BUILD` wird nicht hinzugefügt — Debug-Logging und Asserts sind aktiv |

### 5.6 Unterstützung für parallele Builds

Das Argument `--jobs=N` wird über `CMAKE_BUILD_PARALLEL_LEVEL` weitergeleitet (nicht über `idf.py -j`, dies wird nicht unterstützt). `build_mgr.py` gibt diesen Wert weiter, wenn parallele Builds für mehrere Boards orchestriert werden (siehe [tools_build_scripts.md](tools_build_scripts.md)).

### 5.7 Ausgabeverzeichnisse

```
<repo_root>/
├── build/
│   ├── c3_4mb_wifi_grblhal/     ← idf.py build output
│   ├── c3_4mb_wifi_grbl/
│   └── c3_4mb_wifi_fluidnc/
└── installer/
    └── ESP32_C3_BARE_4MB_wifi_<firmware>/
        └── ESP32_C3_BARE_4MB_wifi_<firmware>.json   ← flash map
```

---

## 6. Build-Varianten

Dieses Board hat **keine Werksversionen** (`FACTORY_VARIANTS = {}`). Es gibt keinen eigenen Bootloader, keine Wiederherstellungsanwendung ab Werk und keinen Mechanismus zum Sichern und Wiederherstellen von OTA-Daten beim Booten — all das existiert auf Boards mit vollständigem Handbediengerät wie `pibot_pendant_v1_0`.

### 6.1 Referenz der Varianten

| Variantenname | CNC-Firmware | WiFi | Seriell | mDNS | SSDP | WebUI | Zeit | Update | Build-Verzeichnis |
|---|---|---|---|---|---|---|---|---|---|
| `4mb_wifi_grblhal` | grblHAL | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | `build/c3_4mb_wifi_grblhal` |
| `4mb_wifi_grbl` | Grbl | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | `build/c3_4mb_wifi_grbl` |
| `4mb_wifi_fluidnc` | FluidNC | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | `build/c3_4mb_wifi_fluidnc` |
| `4mb_wifi_marlin` | Marlin (a14 als Grundlage) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | `build/c3_4mb_wifi_marlin` |

Alle vier Varianten teilen denselben Funktionsumfang — der einzige Unterschied ist das Flag `TARGET_FW_*`, das bestimmt, welcher CNC-Antwort-Parser und welche GCode-Flusssteuerungslogik einkompiliert wird. Siehe [cnc_grbl.md](cnc_grbl.md), [cnc_grblhal.md](cnc_grblhal.md) und [cnc_fluidnc.md](cnc_fluidnc.md) für die Unterschiede auf Parser-Ebene.

### 6.2 Aktivierter Funktionsumfang (alle Varianten)

```mermaid
graph LR
    subgraph ON["Immer EIN"]
        WIFI["WIFI_SERVICE"]
        SER["SERIAL_SERVICE"]
        WEB["WEB_SERVICES\n+ WEBUI_SERVER"]
        MDNS["MDNS_SERVICE"]
        SSDP["SSDP_SERVICE"]
        TIME["TIME_SERVICE"]
        UPD["UPDATE_SERVICE"]
    end

    subgraph OFF["Immer AUS (Boardbeschränkungen)"]
        HTTPS["HTTPS_SERVICE\n(ohne PSRAM)"]
        USB["USB_SERIAL_SERVICE\n(ohne OTG)"]
        TFT["TFT_UI_SERVICE\n(ohne Display)"]
        BT["BT_SERVICE"]
        SD["SD_CARD_SERVICE\n(Pins noch zu bestimmen)"]
    end
```

---

**a14:** Der Name des Installationsverzeichnisses stammt aus CMake (`installer_config_name(cmake_args, build_dir)` liest `<build_dir>/build_config_name.txt`, das das Suffix `_LOG_<LEVEL>` trägt; im Fehlerfall wird `build_config_name()` verwendet). Dieses Board hat keinen Bildschirm, daher gibt es weder `ui_resources` noch `--build-name`.

## 7. Flash-Layout

Das Partitionsschema verwendet einen **einzigen OTA-Slot** ohne `ota_1`-Partition; die Sicherheit redundanter Updates wird gegen einen größeren Anwendungsbereich und ein großes SPIFFS-Volumen für WebUI-Ressourcen und Benutzerdateien eingetauscht.

```
4MB Flash (0x000000 – 0x3FFFFF)
┌─────────────────────────────────────────────────────────────────┐
│ 0x0000  – 0x8FFF  │  Bootloader + Partition Table  (36 KB)      │
├─────────────────────────────────────────────────────────────────┤
│ 0x9000  – 0xBFFF  │  nvs          (12 KB)                       │
├─────────────────────────────────────────────────────────────────┤
│ 0xC000  – 0xDFFF  │  otadata      ( 8 KB)                       │
├─────────────────────────────────────────────────────────────────┤
│ 0x10000 – 0x1CFFF │  app0 / ota_0  (1.75 MB)  ← firmware image │
├─────────────────────────────────────────────────────────────────┤
│ 0x1D0000– 0x3FFFFF│  flashfs (SPIFFS)  (2.1875 MB) ← WebUI     │
└─────────────────────────────────────────────────────────────────┘
```

> **Hinweis:** Es gibt keine `ota_1`-Partition. OTA-Updates überschreiben `ota_0` direkt. Wenn ein Update unterbrochen wird, bootet das Gerät möglicherweise nicht, bis es über USB erneut geflasht wird.

### Flash-Parameter (`flash_params.json`)

| Parameter | Wert |
|---|---|
| chip | `esp32c3` |
| flash_mode | `dio` |
| flash_freq | `80m` |
| before | `default_reset` |
| after | `hard_reset` |

---

## 8. FreeRTOS-Task-Übersicht

Der ESP32-C3 ist **einkernig** — alle Tasks sind auf Core 0 gepinnt. Es gibt keinen LVGL-Task (Core 1), keinen UI-Rendering-Task und keinen Display-Flush-Interrupt. Das Scheduling-Modell ist einfacher als bei Dual-Core-Boards.

```mermaid
graph TD
    subgraph Core0["Core 0 - Alle Tasks"]
        T1["Netzwerk-Task (tftNetwork)\nStack: 4096 B | Priorität: 0"]
        T2["Stream-Task (tftStream)\nStack: 8192 B | Priorität: 0"]
        T3["UART RX (esp3d_serial_rx_task)\nStack: 4096 B | Priorität: 10"]
        T4["GCode-Host (esp3d_gcode_host_task)\nStack: 4096 B | Priorität: 14"]
        T5["Socket RX (esp3d_socket_rx_task)\nStack: 4096 B | Priorität: 5"]
        T6["WS RX / WS-Client\nStack: 4096-8192 B | Priorität: 5"]
        T7["Rendering RX\nStack: 4096 B | Priorität: 5"]
        T8["HTTP-Dienst (httpd)\nStack: 6144 B"]
        T9["Flüchtig: wifi_scan, server_scan\nStack: 4096 B | Priorität: 1"]
    end
```

### Referenz zu Task-Größen

| Task | Stack | Priorität | Kern |
|---|---|---|---|
| Network (`tftNetwork`) | 4096 B | 0 | 0 |
| Stream (`tftStream`) | 8192 B | 0 | 0 |
| UART RX | 4096 B | 10 | 0 |
| GCode host | 4096 B | 14 | 0 |
| Socket RX | 4096 B | 5 | 0 |
| WS RX | 4096 B | 5 | 0 |
| WS client | 8192 B | 5 | 0 |
| Rendering RX | 4096 B | 5 | 0 |
| HTTP daemon | 6144 B | — | 0 |
| wifi_scan / server_scan | 4096 B | 1 | 0 |

**Chunk-Größe:** `STREAM_CHUNK_SIZE = 1024 B` (ohne PSRAM; wird auf Boards mit PSRAM vergrößert).

**HTTP-Grenzen (ohne PSRAM):**

| Konstante | Wert |
|---|---|
| `ESP3D_HTTP_MAX_OPEN_SOCKETS` | 4 |
| `ESP3D_HTTP_BACKLOG` | 4 |
| `ESP3D_HTTP_STACK_SIZE` | 6144 B |
| `ESP3D_HTTP_UPLOAD_READ_SIZE` | 256 B |
| `ESP3D_HTTP_UPLOAD_WRITE_SIZE` | 256 B |
| `ESP3D_HTTP_HEADER_MAX_LEN` | 300 B |

---

## 9. Einschränkungen der Funktionen

Die folgenden Funktionen werden von `board_config.cmake` **dauerhaft deaktiviert**, unabhängig von den CMake-Flags, die der Aufrufer übergibt:

| Feature-Flag | Grund für erzwungen OFF |
|---|---|
| `HTTPS_SERVICE` | TLS-Puffer (~50 KB/Verbindung) erfordern PSRAM — der C3 hat keines |
| `USB_SERIAL_SERVICE` | Der ESP32-C3 hat nur USB-JTAG/CDC; kein USB-OTG-Peripheral |
| `TFT_UI_SERVICE` | Keine Anzeigehardware auf diesem Board |

Die folgenden Funktionen sind **in allen Variantendefinitionen nicht enthalten** (OFF durch Weglassen):

| Feature | Hinweis |
|---|---|
| `BT_SERVICE` | Nicht verwendet; WiFi und BT schließen sich auf dem C3 unter RAM-Beschränkungen gegenseitig aus |
| `SD_CARD_SERVICE` | SD-Hardware noch nicht verdrahtet (siehe [§4.4](#44-sd_defh--sd-karte-zurückgestellt)) |
| `LUA_INTERPRETER_SERVICE` | Für eine Bridge ohne Benutzeroberfläche nicht erforderlich |
| `SOCKET_CLIENT_SERVICE` | Nicht anwendbar — WiFi ist die *Remote*-Verbindung, nicht die *CNC*-Verbindung |
| `WS_CLIENT_SERVICE` | Nicht erforderlich |
| `NOTIFICATIONS_SERVICE` | Nicht erforderlich |
| `CAMERA_SERVICE` | Keine Kamera-Hardware |

Auf die systemweite Tabelle der Einschränkungen (WiFi vs. BT, SOCKET_CLIENT vs. WEB_SERVICES usw.) siehe [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md).

---

## 10. Build-Workflow

### 10.1 Voraussetzungen

- ESP-IDF v5.4.3 installiert und gesourct (oder die Umgebungsvariable `IDF_PATH` gesetzt).
- Python 3.x im Systempfad verfügbar.

### 10.2 Eine einzelne Variante bauen

```bash
# From the board's build_scripts directory:
python build_one.py 4mb_wifi_grblhal
python build_one.py 4mb_wifi_grbl
python build_one.py 4mb_wifi_fluidnc

# Clean build (remove build dir, then exit — no compilation):
python build_one.py 4mb_wifi_fluidnc --clean

# Config check only (CMake reconfigure, no compilation):
python build_one.py 4mb_wifi_grblhal --check

# Development build (PROD_BUILD=OFF, debug logging active):
python build_one.py 4mb_wifi_grbl --dev

# With parallel jobs (passed as CMAKE_BUILD_PARALLEL_LEVEL):
python build_one.py 4mb_wifi_grblhal --jobs=8
```

### 10.3 Build über den Build Manager

```bash
# From repo root — build all variants across all boards:
python tools/build_scripts/build_mgr.py

# Target this board specifically:
python tools/build_scripts/build_mgr.py --board ESP32_C3_BARE
```

Siehe [tools_build_scripts.md](tools_build_scripts.md) für die Dokumentation von `build_mgr.py`.

### 10.4 Flashen

```bash
# Using idf.py directly:
idf.py -B build/c3_4mb_wifi_grblhal flash monitor

# Using flash_mgr (after build — uses generated flash map JSON):
python tools/flash_scripts/flash_mgr.py \
    --variant-dir installer/ESP32_C3_BARE_4MB_wifi_grblhal \
    --port /dev/ttyUSB0
```

### 10.5 sdkconfig-Verwaltung

Die Datei `sdkconfig.4mb.wifi` enthält die Standard-`CONFIG_*`-Werte für dieses Board. Sie wird **nur einmal** angewendet — wenn die Datei `build/<variant>/sdkconfig` noch nicht existiert. Nach dem ersten Build bleiben die Änderungen von `menuconfig` bei erneuten `cmake`-Aufrufen erhalten.

Um auf die Board-Standardwerte zurückzusetzen:

```bash
rm build/c3_4mb_wifi_<firmware>/sdkconfig
python build_one.py <variant>
```

> **Nicht direkt bearbeiten**: `build/<variant>/sdkconfig` für dauerhafte Änderungen — bearbeiten Sie stattdessen `sdkconfig.4mb.wifi`.

---

## 11. Funktionsvergleich mit anderen Boards

| Funktion | ESP32_C3_BARE | pibot_pendant_v1_0 | esp32_2432s028r | esp32s3_8048s043c |
|---|---|---|---|---|
| SoC | ESP32-C3 (RISC-V) | ESP32-S3 | ESP32 (Xtensa) | ESP32-S3 |
| Kerne | 1 | 2 | 2 | 2 |
| Flash | 4 MB | 16 MB | 4 MB | 8 MB |
| PSRAM | Kein | 8 MB | Kein | 8 MB |
| Anzeige | Keine (headless) | ILI9341 SPI | ILI9341 SPI | RGB parallel |
| Touch | Kein | XPT2046 | XPT2046 | GT911 |
| LVGL / UI | Nein | Ja | Ja | Ja |
| WiFi | Ja | Ja | Ja | Ja |
| Bluetooth | Nicht verwendet | BT SPP / BLE | — | — |
| HTTPS | Nein (kein PSRAM) | Ja | Nein (kein PSRAM) | Ja |
| USB-seriell | Nein (kein OTG) | Nein | Nein | Ja |
| Werks-App | Nein | Ja | Ja | Ja |
| Benutzerdefinierter Bootloader | Nein | Ja | Nein | Nein |
| Encoder | Nein | Ja | Nein | Nein |
| Buzzer | Nein | Ja | Nein | Ja |

---

## 12. Verwandte Dokumentation

| Dokument | Relevanz |
|---|---|
| [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) | Funktionskompatibilität, WiFi/CNC-Nutzungsmodell, Ressourcen-"Tickets" |
| [features.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/features.md) | Vollständige Hardware-×-SKU-Funktionsmatrix |
| [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Heap, Fragmentierung, RAM-Budget WiFi vs. BT |
| [board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md) | Allgemeine Konventionen für Board-Builds |
| [tools_build_scripts.md](tools_build_scripts.md) | `build_mgr.py`, `generate_resources.py`, `flash_mgr.py` |
| [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | Architektur des GCode-Host-Dienstes |
| [gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) | Zustandsmaschine und Flusssteuerung des GCode-Streamings |
| [cnc_grbl.md](cnc_grbl.md) | Grbl-Ziel: Parser, Antwortbehandlung |
| [cnc_grblhal.md](cnc_grblhal.md) | grblHAL-Ziel: Parser, Flusssteuerung |
| [cnc_fluidnc.md](cnc_fluidnc.md) | FluidNC-Ziel: Parser, Datei-Streaming |
| [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | Transportlebenszyklus und Statusmodell |
| [mdns.md](mdns.md) | Referenz zu über mDNS registrierten Diensten |
| [pibot_pendant_v1_0_bsp.md](pibot_pendant_v1_0_bsp.md) | BSP für das vollständige Handbediengerät (Gegenreferenz) |
| [tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md) | Entwicklungswerkzeuge (serielle Brücke, WebSocket-Test, Simulatoren) |
