---
title: "FYSETC WiFi Pro — Board Support Package (BSP)"
---

# FYSETC WiFi Pro — Board Support Package (BSP)

## Einführung

Das Modul `fysetc_wifi_pro_bsp` ist das Board Support Package für das Board **FYSETC WiFi Pro**. Anders als jedes andere unterstützte Board in diesem Projekt ist das FYSETC WiFi Pro eine **headless WiFi- + SD-Brücke**: Es hat kein Display, keinen Touchscreen und keine physischen Bedienelemente. Sein einziger Zweck besteht darin, einer CNC-Maschine drahtlose Konnektivität zu geben, indem es den SD-Kartenschacht der Maschine über WiFi teilt (WebUI, WebDAV, mDNS, SSDP).

Da es keine Display-Hardware gibt, ist dieses BSP das kleinste in der Codebasis — `board_init()` protokolliert lediglich die Board-Identität und gibt `ESP_OK` zurück. Die gesamte Komplexität liegt im Hardware-Pin-Layout, im SD-Multiplexing-Schema und in der auf WiFi ausgerichteten sdkconfig-Tuning.

---

## Board-Übersicht

| Eigenschaft           | Wert                                         |
|-----------------------|----------------------------------------------|
| **MCU**               | ESP32 (Xtensa LX6 Dual-Core, 240 MHz)        |
| **Flash-Speicher**    | 4 MB (DIO, 80 MHz)                           |
| **PSRAM**             | Nicht vorhanden                              |
| **Display**           | Nicht vorhanden                              |
| **Touch**             | Nicht vorhanden                              |
| **Hardware-Eingabe**  | Nicht vorhanden (keine Tasten, Encoder, Potentiometer) |
| **Konnektivität**     | WiFi (STA + Fallback), UART (Konsole/seriell) |
| **Speicher**          | SD-Karte über SPI (geteilt mit CNC-MCU)      |
| **Standard-Hostname** | `FYSETC-WIFI-PRO`                            |
| **Board-Kennung**     | `FYSETC_WIFI_PRO`                            |
| **Version**           | v1.0                                         |

---

## Architektur

### Systemkontext

Das FYSETC WiFi Pro sitzt zwischen einer CNC-Maschine und dem WiFi-Netzwerk des Benutzers. Es wird physisch in den SD-Kartensteckplatz der CNC-Maschine eingesteckt und multiplexed den SPI-SD-Bus zwischen sich selbst und dem CNC-MCU.

```mermaid
graph TD
    subgraph WiFi["WiFi-Netzwerk"]
        Browser["Browser / WebUI"]
        WebDAVClient["WebDAV-Client"]
        Discovery["mDNS / SSDP-Erkennung"]
    end

    subgraph FYSETC["FYSETC WiFi Pro (ESP32)"]
        direction TB
        WiFiStack["WiFi-Stack (STA)"]
        WebServer["HTTP / WebUI-Server"]
        WebDAVSvc["WebDAV-Dienst"]
        mDNSSvc["mDNS + SSDP"]
        SDShared["SD-Freigabe-Service\n(SPI MUX)"]
        Serial["Serielle UART-Schnittstelle"]
        BSP["BSP: board_init()"]
    end

    subgraph CNC["CNC-Maschine"]
        CNCMCU["CNC-MCU\n(Marlin / grbl / FluidNC ...)"]
        SDCard["SD-Karte"]
    end

    Browser -->|HTTP| WebServer
    WebDAVClient -->|WebDAV| WebDAVSvc
    Discovery -.->|Discovery| mDNSSvc
    WebServer --> WiFiStack
    WebDAVSvc --> SDShared
    SDShared -->|SPI-MUX über GPIO26| SDCard
    CNCMCU -->|SPI-CS| SDCard
    CNCMCU -->|UART| Serial
    BSP --> SDShared
    BSP --> Serial
```

### Modularchitektur

```mermaid
graph TD
    subgraph BSP["fysetc_wifi_pro_bsp"]
        board_init["board_init()\nboard_config.h: Pins\ntasks_def.h: Tasks\nsd_def.h: SD-Konfiguration\nserial_def.h: UART-Konfiguration"]
    end

    subgraph Platform["Kernplattform"]
        esp3d_log["esp3d_log"]
        ESP3DX["ESP3DX::begin()"]
    end

    subgraph Services["Anwendungsdienste"]
        Network["ESP3DNetwork\n(WiFi STA)"]
        HTTP["ESP3DHttpService\n(WebUI + WebDAV)"]
        SD["ESP3DSD\n(SPI gemeinsam genutzt)"]
        SerialClient["ESP3DSerialClient\n(UART0)"]
        Discovery2["ESP3DmDNS + ESP3Dssdp"]
        Update["ESP3DUpdateService"]
    end

    board_init -->|Protokolliert Identität| esp3d_log
    board_init -->|gibt ESP_OK zurück| ESP3DX
    ESP3DX --> Network
    ESP3DX --> HTTP
    ESP3DX --> SD
    ESP3DX --> SerialClient
    ESP3DX --> Discovery2
    ESP3DX --> Update
    SD -->|sd_def.h-Konfiguration| board_init
    SerialClient -->|serial_def.h-Konfiguration| board_init
```

---

## BSP-Dateistruktur

```
boards/fysetc_wifi_pro/
├── board_config.cmake          # CMake board selection & capability flags
├── flash_params.json           # esptool flash parameters
├── partitions_4mb.csv          # Custom partition table
├── sdkconfig.4mb.wifi          # IDF sdkconfig defaults
├── build_scripts/
│   ├── build_one.py            # Single-variant build entry point
│   ├── common.py               # Shared build/check helpers
│   └── variants.py             # Variant definitions (VARIANTS dict)
└── components/
    └── bsp/
        ├── CMakeLists.txt      # IDF component registration
        ├── board_init.h        # Public API: board_init, board_get_name/version
        ├── board_init.c        # Implementation (minimal: logs and returns)
        ├── board_config.h      # GPIO assignments, UART, SD pin config
        ├── sd_def.h            # esp3dSdConfig struct (SPI mode)
        ├── serial_def.h        # esp3dSerialConfig extern declaration
        └── tasks_def.h         # FreeRTOS task sizes, priorities, cores
```

---

## Öffentliche BSP-API

### `board_init.h`

```c
esp_err_t   board_init(void);        // Initialize board hardware
const char *board_get_name(void);    // Returns "FYSETC WiFi Pro"
const char *board_get_version(void); // Returns "v1.0"
```

`board_init()` ist der einzige obligatorische Einstiegspunkt, der von `ESP3DX::begin()` aufgerufen wird. Auf diesem Board ist er bewusst minimal: Er protokolliert den Board-Namen und die Version und gibt unmittelbar `ESP_OK` zurück. Es gibt kein Anzeigesystem, kein LVGL und kein Touch- oder Hardwaresteuerungs-Subsystem, das initialisiert werden müsste.

> **Warum so minimal?**
> Jedes andere Board in diesem Projekt initialisiert LVGL, dessen Anzeigetreiber und einen Touch-Controller innerhalb von `board_init()`. Der FYSETC WiFi Pro hat keines dieser Peripheriegeräte, daher ist die Funktion bis auf die Identifikationsprotokollierung ein No-op. Die gesamte eigentliche Initialisierung übernimmt die Anwendungsschicht (`ESP3DX::begin()`).

### Display-Stubs (`#if ESP3D_DISPLAY_FEATURE`)

`board_init.h` schützt die Stubs `get_lvgl_display()` und `get_lvgl_lock()` hinter dem Compiler-Flag `ESP3D_DISPLAY_FEATURE`. Dieses Flag ist für dieses Board immer `OFF` (erzwungen in `board_config.cmake`), daher werden diese Stubs in der Produktion nie kompiliert.

---

## Hardware-Konfiguration (`board_config.h`)

### UART (Konsole / serielle CNC-Verbindung)

| Symbol                  | Wert             | Beschreibung                        |
|-------------------------|------------------|-------------------------------------|
| `UART_TX_PIN`           | GPIO_NUM_1        | Senden                              |
| `UART_RX_PIN`           | GPIO_NUM_3        | Empfangen                           |
| `UART_PORT_IDX`         | UART_NUM_0        | Hardware-UART-Port                  |
| `UART_BAUD_RATE_BPS`    | 115200            | Standard-Baudrate                   |
| `UART_RX_BUFFER_SIZE`   | 512 Bytes         | Hardware-RX-Ringpuffer              |
| `UART_TX_BUFFER_SIZE`   | 0 (ungepuffert)   | Schreibvorgänge sind synchron       |
| `UART_RX_FLUSH_TIMEOUT` | 1500 ms           | RX-Idle-Flush-Timeout               |

### SD-Karten-SPI

| Symbol                  | Wert             | Beschreibung                              |
|-------------------------|------------------|-------------------------------------------|
| `SD_MISO_PIN`           | GPIO_NUM_2       | SPI MISO (D0)                             |
| `SD_MOSI_PIN`           | GPIO_NUM_15      | SPI MOSI (CMD)                            |
| `SD_CLK_PIN`            | GPIO_NUM_14      | SPI-Takt (CLK)                            |
| `SD_CS_PIN`             | GPIO_NUM_26      | SPI-Chip-Select / **MUX-Auswahllinie**    |
| `SD_SPI_HOST_IDX`       | SPI2_HOST        | ESP-IDF-SPI-Host                          |
| `SD_SPI_FREQ_HZ`        | 20 MHz           | SPI-Taktfrequenz                          |
| `SD_MAX_TRANSFER_SIZE`  | 4096 Bytes       | DMA-Übertragungslimit                     |
| `SD_ALLOCATION_SIZE`    | 4096 Bytes       | FatFS-Cluster-Zuordnungseinheit           |

### Gemeinsamer SD-Bus (MUX)

Der FYSETC WiFi Pro verwendet ein **Software-Multiplexing**-Verfahren, um die SD-Karte zwischen dem ESP32 und der CNC-MCU zu teilen. Es gibt keinen diskreten MUX-Baustein — die CS-Leitung selbst fungiert als Bus-Arbiter.

| Symbol                       | Wert         | Beschreibung                                                  |
|------------------------------|--------------|---------------------------------------------------------------|
| `SD_SHARED_MUX_PIN`          | GPIO_NUM_26  | Wie CS — steuert die MUX-Auswahl                              |
| `SD_SHARED_MUX_ESP_VALUE`    | LOW (0)      | Der ESP32 besitzt den SD-Bus                                  |
| `SD_SHARED_MUX_IDLE_VALUE`   | HIGH (1)     | Die CNC-MCU besitzt den SD-Bus (ESP32 im Leerlauf)            |
| `SD_SHARED_SWITCH_DELAY_MS`  | 10 ms        | Einschwingverzögerung nach dem MUX-Wechsel                    |
| `SD_WATCHDOG_MS`             | 300 000 ms   | Maximale Haltezeit vor erzwungener Freigabe                   |
| `SD_CS_SENSE_PIN`            | GPIO_NUM_32  | Erkennt die CS-Aktivität der CNC-MCU — LOW bedeutet: MCU beschäftigt |
| `SD_CS_SENSE_ACTIVE_VALUE`   | LOW (0)      | Zeigt an, dass die MCU die SD-CS-Leitung aktiv steuert        |
| `SD_POWER_PIN`               | GPIO_NUM_27  | Stromversorgung der SD-Karte                                  |
| `SD_POWER_ACTIVE_VALUE`      | LOW (0)      | LOW = SD-Karte eingeschaltet                                  |
| `SD_SHARED_D1_PIN`           | GPIO_NUM_4   | SDIO-D1-Isolation (INPUT_PULLUP, wenn die MCU den Bus besitzt) |
| `SD_SHARED_D2_PIN`           | GPIO_NUM_12  | SDIO-D2-Isolation (INPUT_PULLUP, wenn die MCU den Bus besitzt) |

> Die vollständige Zustandsmaschine für die SD-Arbitration und das Besitzprotokoll finden Sie in [shared_sd_mechanism_V2.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md).

---

## Gemeinsamer SD-Bus — Datenfluss

```mermaid
sequenceDiagram
    participant ESP as ESP32 (WiFi Pro)
    participant MUX as GPIO26 (CS / MUX)
    participant SENSE as GPIO32 (CS-Erfassung)
    participant SD as SD-Karte
    participant MCU as CNC-MCU

    Note over ESP,MCU: Ruhezustand: MCU hält den Bus (GPIO26 HIGH)

    MCU->>MUX: CS auf LOW setzen (startet SPI-Transaktion)
    SENSE-->>ESP: GPIO32 geht auf LOW, ESP erkennt, dass die MCU beschäftigt ist
    MCU->>SD: SPI-Transaktion (lesen / schreiben)
    MCU->>MUX: CS auf HIGH freigeben (Transaktion beendet)
    SENSE-->>ESP: GPIO32 geht auf HIGH, der Bus ist frei

    ESP->>MUX: GPIO26 auf LOW setzen (ESP fordert den Bus an)
    ESP->>SD: SPI-Transaktion (WebDAV lesen / schreiben)
    ESP->>MUX: GPIO26 auf HIGH setzen (Bus freigeben)

    Note over MCU: MCU kann den Bus jederzeit zurückholen
```

---

## Vergleich mit Display-Boards

Dieses BSP ist gegenüber allen anderen Boards im Projekt bewusst reduziert. Die folgende Tabelle stellt es einem typischen Display-Board (z. B. `pibot_pendant_v1_0_bsp`) gegenüber:

| BSP-Fähigkeit                    | FYSETC WiFi Pro | Display-Boards (typisch) |
|----------------------------------|:---------------:|:------------------------:|
| `board_init()`                   | ✓               | ✓                        |
| `init_lvgl()`                    | —               | ✓                        |
| `lvgl_flush_cb()`                | —               | ✓                        |
| `notify_lvgl_flush_ready()`      | —               | ✓ (SPI-Display-Boards)   |
| `disp_on_vsync_event()`          | —               | ✓ (RGB-Display-Boards)   |
| `increase_lvgl_tick()`           | —               | ✓                        |
| `init_touch_controller()`        | —               | ✓                        |
| `touch_read_cb()`                | —               | ✓                        |
| `button_read_cb()`               | —               | ✓ (nur pibot)            |
| `encoder_read_cb()`              | —               | ✓ (nur pibot)            |
| `potentiometer_read_cb()`        | —               | ✓ (nur pibot)            |
| `control_event_t`                | —               | ✓                        |
| `control_events_init()`          | —               | ✓                        |
| SD-Karte (SPI, geteilter MUX)    | ✓               | Optional (einige Boards) |
| Factory-App                      | —               | ✓ (die meisten Boards)   |
| Benutzerdefinierter Bootloader   | —               | ✓ (pibot, CAM-Boards)    |
| `TFT_UI_SERVICE`                 | OFF (erzwungen) | ON                       |
| `TFT_TOUCH_SERVICE`              | OFF (erzwungen) | ON                       |
| `BUZZER_SERVICE`                 | OFF (erzwungen) | Optional                 |
| `WIFI_SERVICE`                   | ON              | Optional                 |

Das UI-System, die LVGL-Aufgabe und die Dokumentation der Anzeigetreiber sind für dieses Board **nicht anwendbar**. Siehe [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) und [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) für diese Systeme.

---

## Bausystem

### Board-Auswahl mit CMake (`board_config.cmake`)

Wenn `FYSETC_WIFI_PRO=ON` an CMake übergeben wird:

- Das Ziel ist auf `esp32` fixiert.
- `MEMORY_4_MB=ON` ist **erforderlich** — jede andere Speichergröße führt zu einem fatalen CMake-Fehler.
- `TFT_UI_SERVICE`, `TFT_TOUCH_SERVICE` und `BUZZER_SERVICE` werden **erzwungen auf OFF gesetzt**.
- `SD_CARD_SERVICE` und `SD_SHARED_SERVICE` werden **erzwungen auf ON gesetzt**.
- Alle Hardware-Eingabeflags (`HARDWARE_BUTTONS`, `HARDWARE_ENCODER`, `HARDWARE_SWITCH`, `HARDWARE_POTENTIOMETER`) werden auf OFF gesetzt.
- Compile-Time-Defines: `-DESP3D_HOSTNAME="FYSETC-WIFI-PRO"`, `-DESP3D_FALLBACK_MODE="1"`.

### IDF-Komponente (`components/bsp/CMakeLists.txt`)

Die BSP-Komponente hat minimale Abhängigkeiten — keine Anzeigetreiber, kein LVGL, keine Touch-Bibliotheken:

```
Requires: esp_timer, esp3d_log, nvs_flash, driver
Sources:  board_init.c
```

### Build-Varianten (`build_scripts/variants.py`)

Für dieses Board gibt es **eine Produktionsvariante** und **keine Werksvariante**:

| Variantenname        | Beschreibung                                                               |
|----------------------|----------------------------------------------------------------------------|
| `4mb_wifi_generic`   | Vollständige WiFi-Brücke: Serial + WiFi + mDNS + SSDP + WebUI + WebDAV + SD + OTA |

```
Build output: build/fysetc_4mb_wifi_generic/
```

**In `4mb_wifi_generic` aktivierte Funktionen:**

```
FYSETC_WIFI_PRO=ON    MEMORY_4_MB=ON       TARGET_FW_NONE=ON
SERIAL_SERVICE=ON     WIFI_SERVICE=ON
MDNS_SERVICE=ON       SSDP_SERVICE=ON      TIME_SERVICE=ON
WEB_SERVICES=ON       WEBUI_SERVER=ON      WEBDAV_SERVICES=ON
SD_CARD_SERVICE=ON    SD_SHARED_SERVICE=ON
UPDATE_SERVICE=ON
```

> **`TARGET_FW_NONE`** bedeutet, dass die Firmware keine CNC-spezifischen Antworten parst (keine Positionsverfolgung, keine Zustandsmaschine für den GCode-Host). Das Board agiert rein als transparente WiFi-SD-Brücke mit einer WebUI. See [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) für Informationen dazu, wann ein CNC-Firmware-Ziel aktiv ist.

### Erstellen

```bash
# Using the board build script (from repo root):
python boards/fysetc_wifi_pro/build_scripts/build_one.py 4mb_wifi_generic

# With options:
python boards/fysetc_wifi_pro/build_scripts/build_one.py 4mb_wifi_generic --clean
python boards/fysetc_wifi_pro/build_scripts/build_one.py 4mb_wifi_generic --check

# Or directly via idf.py from repo root:
idf.py -DFYSETC_WIFI_PRO=ON -DMEMORY_4_MB=ON \
       -DTARGET_FW_NONE=ON -DWIFI_SERVICE=ON \
       -DWEBUI_SERVER=ON -DWEBDAV_SERVICES=ON \
       -DSD_CARD_SERVICE=ON -DSD_SHARED_SERVICE=ON \
       build

idf.py flash monitor
```

## Partitionsaufbau

Der 4-MB-Flash verwendet eine benutzerdefinierte Partitionstabelle. Der Bootloader ist auf 48 KB erweitert (die Partitionstabelle beginnt beim Offset `0xC000`), um der Größe des IDF-5.x-Bootloaders gerecht zu werden:

| Name      | Typ  | SubType | Offset    | Größe   | Zweck                             |
|-----------|------|---------|-----------|---------|----------------------------------|
| nvs       | data | nvs     | 0x00D000  | 12 KB   | ESP3D-Einstellungen (NVS)        |
| otadata   | data | ota     | 0x010000  | 8 KB    | Auswahl des OTA-Slots            |
| app0      | app  | ota_0   | 0x020000  | 3 MB    | Hauptanwendung                  |
| flashfs   | data | spiffs  | 0x320000  | 576 KB  | WebUI + Konfigurationsdateien (SPIFFS) |

```
0x00000  ┌──────────────────────────────┐
         │  Bootloader  (48 KB)         │
0x0C000  ├──────────────────────────────┤
         │  Partition Table             │
0x0D000  ├──────────────────────────────┤
         │  nvs  (12 KB)                │
0x10000  ├──────────────────────────────┤
         │  otadata  (8 KB)             │
0x20000  ├──────────────────────────────┤
         │                              │
         │  app0 / ota_0  (3 MB)        │
         │                              │
0x320000 ├──────────────────────────────┤
         │  flashfs / SPIFFS  (576 KB)  │
0x400000 └──────────────────────────────┘
```

> **Wichtig:** `CONFIG_PARTITION_TABLE_OFFSET=0xC000` muss in sdkconfig gesetzt werden. Es ist in `sdkconfig.4mb.wifi` vorkonfiguriert und wird bei einem neuen Build automatisch übernommen.

---

## FreeRTOS-Task-Layout

> **Kein LVGL-Task.** Dieses Board hat keinen UI-Task. Beide Kerne stehen vollständig für Netzwerk und Datenverarbeitung zur Verfügung.

| Task                          | Stack    | Kern | Priorität | Gruppe der Konfigurationssymbole |
|-------------------------------|----------|------|----------|---------------------------|
| `networkTask`                 | 4 096 B  | 0    | 0        | `NETWORK_*`               |
| `esp3d_serial_rx_task`        | 4 096 B  | 0    | 10       | `UART_*`                  |
| `esp3d_socket_rx_task`        | 4 096 B  | 0    | 5        | `ESP3D_SOCKET_*`          |
| `esp3d_socket_client_rx`      | 8 192 B  | 0    | 5        | `ESP3D_SOCKET_CLIENT_*`   |
| `esp3d_rendering_rx_task`     | 4 096 B  | 1    | 5        | `ESP3D_RENDERING_*`       |
| `esp3d_gcode_host_task`       | 4 096 B  | 1    | 14       | `ESP3D_GCODE_HOST_*`      |
| `streamTask`                  | 8 192 B  | 1    | 0        | `STREAM_*`                |
| httpd (intern im IDF)         | 8 192 B  | beliebig | —     | `ESP3D_HTTP_STACK_SIZE`   |
| wifi_scan / server_scan       | 4 096 B  | beliebig | idle+1 | flüchtig, nicht an einen Kern gebunden |

```mermaid
graph LR
    subgraph Core0["Kern 0: Netzwerk"]
        N["networkTask\npri=0, 4 KB"]
        U["serial_rx_task\npri=10, 4 KB"]
        S["socket_rx_task\npri=5, 4 KB"]
        SC["socket_client_rx\npri=5, 8 KB"]
    end
    subgraph Core1["Kern 1: Datenverarbeitung"]
        R["rendering_rx_task\npri=5, 4 KB"]
        G["gcode_host_task\npri=14, 4 KB"]
        ST["streamTask\npri=0, 8 KB"]
    end
    subgraph Unpinned["Nicht zugeordnet (flüchtig)"]
        W["wifi_scan\n4 KB, idle+1"]
        SS["server_scan\n4 KB, idle+1"]
    end
```

Die Größe der Stream-Chunks skaliert mit dem PSRAM. Da dieses Board über kein PSRAM verfügt, ist `STREAM_CHUNK_SIZE` 1024 Bytes (siehe `tasks_def.h`).

---

## Wichtige sdkconfig-Einstellungen (`sdkconfig.4mb.wifi`)

| Einstellung                              | Wert    | Begründung                                     |
|------------------------------------------|---------|------------------------------------------------|
| `CONFIG_ESPTOOLPY_FLASHSIZE`             | 4MB     | Durch das Board vorgegeben                     |
| `CONFIG_ESP_DEFAULT_CPU_FREQ_MHZ_240`    | y       | Maximale CPU-Frequenz für den Durchsatz        |
| `CONFIG_PARTITION_TABLE_OFFSET`          | 0xC000  | Lässt Platz für 48 KB Bootloader               |
| `CONFIG_SPIRAM` (nicht gesetzt)          | —       | Kein PSRAM auf diesem Board                    |
| `CONFIG_FATFS_LFN_STACK`                 | y       | Lange Dateinamen ohne Heap-Allokierung         |
| `CONFIG_FATFS_SECTOR_4096`               | y       | Moderne Sektorengröße der SD-Karte             |
| `CONFIG_HTTPD_MAX_REQ_HDR_LEN`           | 1024    | Die WebUI benötigt große Request-Header        |
| `CONFIG_HTTPD_WS_SUPPORT`                | y       | WebSocket-Unterstützung in httpd               |
| `CONFIG_ESP_WIFI_STATIC_RX_BUFFER_NUM`   | 5       | Statische WiFi-Puffer — verringert die Heap-Fragmentierung |
| `CONFIG_ESP_WIFI_STATIC_TX_BUFFER`       | y       | Statische TX-Puffer                            |
| `CONFIG_SPI_MASTER_ISR_IN_IRAM`          | y       | Die SD-SPI-ISR übersteht den Cache-Druck durch WiFi |
| `CONFIG_UART_ISR_IN_IRAM`                | y       | Die UART-ISR übersteht Cache-Misses des Flash-Speichers |
| `CONFIG_COMPILER_CXX_EXCEPTIONS`         | y       | Erforderlich für das Abfangen von `std::bad_alloc` |
| `CONFIG_ESP_GDBSTUB_ENABLED`             | y       | Unterstützung für das Remote-Debugging mit GDB |

Zu den Auswirkungen statischer WiFi-Puffer auf die Heap-Fragmentierung siehe [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md).

---

## Konfiguration des SD-Shared-Service (`sd_def.h`)

Der Header `sd_def.h` definiert die Struct `esp3dSdConfig`, die von `ESP3DSD::begin()` verwendet wird:

```c
esp3d_sd_config_t esp3dSdConfig = {
    .interface_type = ESP3D_SD_INTERFACE_SPI,
    .detect_pin     = GPIO_NUM_NC,   // no hardware card-detect pin
    .detect_value   = 0,
    .freq           = 20000000,      // 20 MHz SPI clock
    .spi = {
        .mosi_pin        = GPIO_NUM_15,
        .miso_pin        = GPIO_NUM_2,
        .clk_pin         = GPIO_NUM_14,
        .cs_pin          = GPIO_NUM_26,
        .host            = SPI2_HOST,
        .speed_divider   = 1,
        .max_transfer_sz = 4096,
        .allocation_size = 4096,
    }
};
```

Die gemeinsame SD-Arbitrierungslogik (CS-Erkennung auf `GPIO32`, Stromsteuerung auf `GPIO27`, D1/D2-Isolation auf `GPIO4`/`GPIO12`) wird von der SD Shared Service-Schicht über dem BSP behandelt. Das BSP ruft keine Arbitrierungsfunktionen direkt auf. Siehe [shared_sd_mechanism_V2.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md) für das vollständige Eigentümerprotokoll.

---

## Flash-Parameter (`flash_params.json`)

```json
{
  "chip":       "esp32",
  "flash_mode": "dio",
  "flash_freq": "80m",
  "before":     "default_reset",
  "after":      "hard_reset"
}
```

Wird von `build_one.py` verwendet, wenn `esptool.py` aufgerufen wird. Für diesen klassischen ESP32 ist der DIO-Modus erforderlich (nicht ESP32-S3, der QIO verwendet).

---

## Initialisierungsablauf

```mermaid
flowchart TD
    A["app_main()\nmain/main.cpp"] --> B["ESP3DX::begin()"]
    B --> C["board_init()\nboards/fysetc_wifi_pro/components/bsp/board_init.c"]
    C --> D["esp3d_log: FYSETC WiFi Pro v1.0\nWiFi+SD-Board ohne Benutzeroberfläche"]
    D --> E["return ESP_OK"]
    E --> F["ESP3DSettings::begin()\nNVS-Initialisierung"]
    F --> G["ESP3DValues::begin()\nInitialisierung des beobachtbaren Systems"]
    G --> H["ESP3DNetwork::begin()\nStart von WiFi STA"]
    H --> I["Start der Netzwerkdienste\nmDNS / SSDP / HTTP+WebUI / WebDAV / SD / OTA"]
    I --> J["ESP3DSerialClient::begin()\nUART0 für die serielle CNC-Verbindung"]
```

Die Verantwortung des BSP endet bei Schritt E. Alles danach wird vom Kern der Anwendung (`ESP3DX`) gesteuert. Das ist so beabsichtigt: Ein Board ohne Display hat keine Anzeigehardware, die eingerichtet werden müsste, und alle anderen Dienste (SD, UART, WiFi) initialisieren sich selbst aus den in den BSP-Headerdateien definierten Konfigurationsstrukturen.

---

## Verwandte Dokumentation

| Dokument | Thema |
|---|---|
| [shared_sd_mechanism_V2.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md) | SD-Bus-Arbitrierungsprotokoll zwischen ESP32 und CNC-MCU |
| [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) | Funktionskompatibilität, Nutzungsmodell des WiFi/CNC-Transports |
| [features.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/features.md) | Vollständige Matrix Hardware/Konnektivität/Dienste x SKU |
| [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Heap-Fragmentierung, RAM-Budget für WiFi, Strategie für statische Puffer |
| [board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md) | So werden Board-BSPs hinzugefügt oder geändert |
| [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | Lebenszyklus des Transports und System des Verbindungsstatus |
| [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | GCode-Host (nicht aktiv im Modus TARGET_FW_NONE) |
| [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | Architektur der Display-Treiber (für dieses Board nicht anwendbar) |
| [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | UI-Ansichtssystem (für dieses Board nicht anwendbar) |
