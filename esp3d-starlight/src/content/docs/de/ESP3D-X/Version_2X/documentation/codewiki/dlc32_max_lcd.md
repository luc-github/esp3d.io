---
title: "DLC32 MAX LCD — Board Support Package"
---

# DLC32 MAX LCD — Board Support Package

Das BSP für den **DLC32 MAX LCD** zielt auf ein kompaktes ESP32-basiertes CNC-Handbediengerät, das einen ESP32-WROOM-32U-N8 mit 8 MB mit einem kapazitiven SPI-Display mit 3.5″ und 320 × 480 (Hochformat) (ST7796-Controller) kombiniert. Bei dem Board handelt es sich um das MKS ESP-TFT35 V4.1 mit einem TS35-Panel; die Anzeigeeinstellungen wurden am 2026-09-30 an der Hardware bestätigt. Es ist ein Board nur für Anzeige und Touch: Es gibt keine SD-Karte, keinen Drehgeber, kein Potentiometer und keinen standardmäßig aktivierten Buzzer. Alle Benutzereingaben erfolgen über den Touchscreen.

Das BSP befindet sich unter `boards/dlc32_max_lcd/` und ist ein Geschwistermodell in der Familie der Boards, die neben dem [pibot\_pendant\_v1\_0 BSP](pibot_pendant_v1_0.md) und den [esp32s3-Display-Boards](esp32s3_8048s043c.md) dokumentiert sind. Es integriert sich in die gemeinsamen [Hardware-Peripherie-Treiber](Hardware_Peripheral_Drivers.md), die [Core-Plattform](Core_Platform_and_Infrastructure.md) und das [UI-Framework](UI_Framework_and_Screens.md).

---

## Inhaltsverzeichnis

1. [Architekturübersicht](#1-architekturübersicht)
2. [Hardware-Spezifikation](#2-hardware-spezifikation)
3. [BSP-Komponentenstruktur](#3-struktur-der-bsp-komponenten)
4. [Initialisierungssequenz des Boards](#4-sequenz-der-board-initialisierung)
5. [Anzeigesubsystem](#5-anzeigesubsystem)
6. [Touch-Subsystem](#6-touch-subsystem)
7. [Steuerungsereignisse](#7-steuerungsereignisse)
8. [FreeRTOS-Task-Struktur](#8-freertos-task-layout)
9. [Aufteilung der Flash-Partitionen](#9-layout-der-flash-partition)
10. [Build-System](#10-build-system)
11. [Firmware-Varianten](#11-firmware-varianten)
12. [sdkconfig-Varianten](#12-sdkconfig-varianten)
13. [Wesentliche Unterschiede zu anderen Boards](#13-wichtige-unterschiede-zu-anderen-boards)

---

## 1. Architekturübersicht

```mermaid
graph TD
    subgraph BSP["BSP - boards/dlc32_max_lcd/"]
        BC[board_config.h\nPin- und Timing-Konstanten]
        BI[board_init.c\nHardware-Initialisierung]
        CT[control_types.h/.c\nbenutzerdefinierte LVGL-Ereignisse]
        CE[control_event.h\ncontrol_event_t]
        LVGL_CONF[lv_conf.h\nLVGL-Kompilierungskonfiguration]
        TASKS[tasks_def.h\nTask-Größen und Prioritäten]
        DEFS[disp_st7796_spi_def.h\ntouch_ft6336u_def.h\nserial_def.h ...\nTreiberinstanzen]
    end

    subgraph HW_DRIVERS["Hardware-Peripherie-Treiber"]
        ST7796[disp_st7796_spi\nSPI-Anzeigetreiber]
        FT6336[touch_ft6336u\nI2C-Touch-Treiber]
        BL[disp_backlight\nGPIO-Hintergrundbeleuchtung]
        I2C[bus_i2c\nGemeinsamer I2C-Bus]
    end

    subgraph CORE["Kernplattform"]
        ACT[activity_manager\nWake-/Idle-Verwaltung]
        SNAP[esp3d_snapshot\nBildschirmaufnahme]
        LOG[esp3d_log]
    end

    subgraph UI["UI-Framework (Core 1)"]
        LVGL[LVGL]
        UIMan[UIManager / ESP3DXUi]
        SCREENS[Ansichten]
    end

    BI --> BC
    BI --> ST7796
    BI --> FT6336
    BI --> BL
    BI --> I2C
    BI --> ACT
    BI --> LVGL
    BI --> CT
    FT6336 --> I2C
    LVGL --> UIMan --> SCREENS
    BI --> SNAP
    BI --> LOG
```

Das BSP ist die einzige Schicht, die board-spezifisch ist. Alles darüber liegende (UIManager, Ansichten, GCode-Host, Kommunikationstransporte) ist für alle Boards gemeinsam. `board_init()` ist der einzige Einstiegspunkt, der von `ESP3DX::begin()` aufgerufen wird, bevor der UI-Task startet.

---

## 2. Hardware-Spezifikation

| Komponente | Detail |
|---|---|
| **SoC** | ESP32-WROOM-32U-N8 (Xtensa LX6 Dual-Core, 240 MHz) |
| **Flash** | 8 MB (kein PSRAM) |
| **Display** | 3,5″ 320 × 480 SPI-TFT, fest im Hochformat verwendet — ST7796 |
| **Touch** | FT6336U kapazitiver Controller, I2C |
| **Hintergrundbeleuchtung** | GPIO 5, active-low (invertiert), PWM-Dimmung |
| **CNC-seriell** | UART2 (Hardware) |
| **Physische Eingaben** | 1 physischer Taster (GPIO 35); 3 virtuelle Tasten über die Touch-Benutzeroberfläche |
| **SD-Karte** | Keine (in der Board-Konfiguration deaktiviert) |
| **Buzzer** | Footprint für GPIO 22 — standardmäßig deaktiviert |
| **Encoder** | Nicht bestückt |
| **Potentiometer** | Nicht bestückt |

### GPIO-Pinbelegung

| Funktion | GPIO | Hinweise |
|---|---|---|
| LCD MOSI (SDA) | 23 | SPI3_HOST |
| LCD MISO (SDO) | 19 | SPI3_HOST |
| LCD SCLK | 18 | SPI3_HOST |
| LCD CS | 25 | |
| LCD DC/RS | 33 | |
| LCD RST | 27 | |
| Hintergrundbeleuchtung | 5 | Active-low (invertiert), LEDC-PWM 5 kHz |
| Touch SDA | 0 | I2C0 |
| Touch SCL | 4 | I2C0 |
| Touch INT | 21 | |
| Touch RST | 14 | |
| UART2 RX | 16 | CNC-serieller Eingang |
| UART2 TX | 17 | CNC-serieller Ausgang |
| Physischer Taster | 35 | Nur Eingang, kein Pull-up |
| Buzzer | 22 | GPIO-Platzhalter, nicht aktiviert |

---

## 3. Struktur der BSP-Komponenten

```
boards/dlc32_max_lcd/
├── board_config.cmake          # CMake board selection & capabilities
├── partitions_8mb.csv          # Custom partition table (dual OTA, no factory)
├── flash_params.json           # Flash parameters for esptool
├── README.md                   # Quick-start reference
├── sdkconfig.8mb.wifi          # SDK defaults — WiFi transport
├── sdkconfig.8mb.bt            # SDK defaults — BT Serial + BLE
├── sdkconfig.8mb.bt_serial     # SDK defaults — BT Serial only
├── sdkconfig.8mb.bt_ble        # SDK defaults — BLE only
├── sdkconfig.8mb.serial        # SDK defaults — Serial only
├── build_scripts/
│   ├── build_one.py            # Build a single named variant
│   ├── common.py               # Build helpers (build_variant, check_variant, ...)
│   └── variants.py             # All 12 variant definitions (VARIANTS dict)
└── components/
    └── bsp/
        ├── board_config.h          # All pin/timing constants
        ├── board_init.h/.c         # board_init() and LVGL callbacks
        ├── control_event.h         # control_event_t struct
        ├── control_types.h/.c      # control_family_t + custom LVGL events
        ├── tasks_def.h             # FreeRTOS task sizes and priorities
        ├── lv_conf.h               # Board-level LVGL configuration
        ├── disp_st7796_spi_def.h   # ST7796 driver instance config
        ├── disp_backlight_def.h    # Backlight config instance
        ├── touch_ft6336u_def.h     # FT6336U driver instance config
        ├── serial_def.h            # UART2 config instance
        ├── bt_serial_def.h         # BT Serial config instance
        └── bt_ble_def.h            # BLE config instance
```

Die Dateien `*_def.h` enthalten `const`-Strukturen zur Treiberkonfiguration, die direkt aus den Konstanten in `board_config.h` instanziiert werden. Dieses Muster vermeidet eine dynamische Konfiguration und hält alle Hardwarekonstanten an einem Ort.

---

## 4. Sequenz der Board-Initialisierung

`board_init()` wird einmal auf Core 0 ausgeführt, bevor die LVGL-Aufgabe erstellt wird. Es initialisiert die Hardware in strikter Abhängigkeitsreihenfolge.

```mermaid
sequenceDiagram
    participant App as ESP3DX::begin()
    participant BI  as board_init()
    participant ACT as activity_manager
    participant BL  as disp_backlight
    participant ST  as st7796_spi
    participant FT  as touch_ft6336u (I2C)
    participant LV  as LVGL
    participant CT  as control_events

    App->>BI: board_init()
    BI->>ACT: activity_manager_init()
    Note over ACT: Idle/Wake-Verfolgung startet

    alt ESP3D_DISPLAY_FEATURE
        alt ESP3D_BRIGHTNESS_CONTROL_FEATURE
            BI->>BL: backlight_configure() dann backlight_set(0)
            Note over BL: Hintergrundbeleuchtung während der Initialisierung aus
        end

        BI->>ST: st7796_spi_configure()
        Note over ST: SPI3 @ 20 MHz, 320x480 Hochformat
        BI->>ST: esp_lcd_panel_mirror(panel, true, false)
        Note over ST: nur mirror-X (boardspezifisch)

        alt ESP3D_TOUCH_FEATURE
            BI->>FT: bus_i2c_init() und dann touch_ft6336u_configure()
            Note over FT: I2C0 @ 400 kHz, Adresse 0x38
        end

        BI->>LV: lv_init() und dann lv_display_create(320,480)
        LV-->>BI: lvgl_display
        BI->>LV: DMA-Zeichenpuffer zuweisen (einfach, 8 Zeilen)
        BI->>LV: lv_display_set_flush_cb(lvgl_flush_cb)
        BI->>LV: esp_timer_start_periodic (LVGL-Tick, 20 ms)
        BI->>ST: on_color_trans_done registrieren, um notify_lvgl_flush_ready zu benachrichtigen
        alt ESP3D_TOUCH_FEATURE
            BI->>LV: lv_indev_create(POINTER) mit touch_read_cb
            Note over LV: Touch-Abfrageintervall: 10 ms
        end
        BI->>CT: control_events_init()
        Note over CT: Registriert benutzerdefinierte LVGL-Ereigniscodes
    end

    BI-->>App: ESP_OK
```

### Fehlerverhalten

Jeder Schritt gibt `ESP_OK` zurück oder protokolliert einen Fehler und kehrt sofort zurück. Schlägt ein Schritt fehl, erreicht die Anwendung die UI-Aufgabe nicht; der Fehler ist im seriellen Log sichtbar, bevor der Bildschirm aktiv ist.

---

## 5. Anzeigesubsystem

### Treiberkonfiguration

| Parameter | Wert |
|---|---|
| Controller | ST7796 (SPI-Modus) |
| SPI-Host | SPI3_HOST |
| Taktfrequenz | 20 MHz (40 MHz ergibt einen gleichmäßig schwarzen Bildschirm bei eingeschaltetem Hintergrundlicht und ohne Fehler in den Logs; 10 MHz funktioniert ebenfalls) |
| Auflösung | 320 × 480 px (Hochformat) |
| Farbtiefe | 16-Bit RGB565 |
| Byte-Swap | Aktiviert (`DISPLAY_SWAP_COLOR_FLAG = 1`) |
| Ausrichtung | Hochformat (`DISPLAY_ORIENTATION = 0`), fest: `DYNAMIC_ROTATION_FEATURE` OFF, `DEFAULT_ORIENTATION` `PORTRAIT`, `FIXED_UI` OFF |
| Spiegelung | Nur Mirror-X, angewendet in `board_init()` mit `esp_lcd_panel_mirror(st7796_spi_get_panel_handle(), true, false)` |
| Farbinversion | Ein (`DISPLAY_INVERT_FLAG = 1`) |
| Hintergrundlichtsteuerung | GPIO 5, active-low, PWM (`BACKLIGHT_PWM_ENABLED_FLAG = 1`, 5 kHz, 8 Bit, LEDC-Timer 0 / Kanal 0) |

Die Ausrichtungs-Enum des gemeinsamen ST7796-Treibers hat vier Kombinationen und kann Mirror-X allein nicht ausdrücken, daher bleibt `DISPLAY_ORIENTATION` bei einfachem Hochformat, und das Board wendet die Spiegelung selbst an, wie `esp32_3248s035c`. Die UI verwendet den Ressourcensatz `res_480_320`, dessen Layout für das Hochformat gezeichnet ist (siehe [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)).

> **Schwarzer Bildschirm auf einem neuen SPI-Board:** Versuchen Sie bei eingeschaltetem Hintergrundlicht und ohne Fehler zuerst eine niedrige SPI-Taktfrequenz (10 MHz); bei diesem Board sah das Symptom nach einem falschen Controller oder einer falschen Verdrahtung aus, tatsächlich lag es an der SPI-Frequenz.

### Pufferstrategie für LVGL

```mermaid
graph LR
    LVGL["LVGL\n(Core 1)"] -->|"Teilrendering\n(8 Zeilen x 320 px = 5120 B)"| BUF["DMA-Puffer\n(MALLOC_CAP_DMA)"]
    BUF -->|SPI DMA| ST7796["ST7796\nPanel"]
    ST7796 -->|"on_color_trans_done\nISR"| READY["notify_lvgl_flush_ready()\n→ lv_display_flush_ready()"]
    READY --> LVGL
```

Das Board verwendet einen **einzigen** Partial-Render-Puffer (8 Scanlines zu 320 px, 5 120 Bytes). Double Buffering ist ausdrücklich deaktiviert (`DISPLAY_USE_DOUBLE_BUFFER_FLAG = 0`), um den Heap auf dem ESP32 ohne PSRAM zu schonen. Der Callback `notify_lvgl_flush_ready` wird vom ISR für den Abschluss der SPI-DMA-Übertragung ausgelöst und gibt LVGL frei, den nächsten Render-Zyklus zu starten.

### Snapshot-Integration

Wenn `ESP3D_SNAPSHOT_FEATURE` aktiviert ist, fängt `lvgl_flush_cb` jeden DMA-Transfer ab und schreibt die Roh-Pixeldaten in eine Datei, bevor sie an das Panel weitergeleitet werden. So sind Vollbild-Aufnahmen ohne einen separaten Frame-Buffer möglich.

---

## 6. Touch-Subsystem

### Treiberkonfiguration

| Parameter | Wert |
|---|---|
| Controller | FT6336U |
| Schnittstelle | I2C0 |
| I2C-Adresse | `0x38` |
| I2C-Geschwindigkeit | 400 kHz |
| SDA / SCL | GPIO 0 / GPIO 4 |
| INT | GPIO 21 |
| RST | GPIO 14 |
| XY tauschen | Nein |
| X/Y spiegeln | Nein |
| Abtastperiode | 10 ms |

### Touch beim Aufwachen verbrauchen

Der `touch_read_cb` implementiert ein Muster, bei dem ein **Touch beim Aufwachen verbraucht** wird, damit der erste Druck nach Bildschirminaktivität nicht versehentlich eine UI-Aktion auslöst:

```mermaid
stateDiagram-v2
    [*] --> IDLE: Bildschirm im Ruhezustand / Touch losgelassen
    IDLE --> FIRST_PRESS: Touch gedrückt
    FIRST_PRESS --> WAKEUP_CONSUMED: activity_process_event() gibt false zurück\n(Bildschirm war im Ruhezustand)
    FIRST_PRESS --> NORMAL_PRESS: activity_process_event() gibt true zurück\n(Bildschirm bereits aktiv)
    WAKEUP_CONSUMED --> IDLE: Touch losgelassen (ignoriert)
    NORMAL_PRESS --> IDLE: Touch losgelassen\n(activity_process_event benachrichtigt)
    NORMAL_PRESS --> NORMAL_PRESS: Touch gehalten
    WAKEUP_CONSUMED --> WAKEUP_CONSUMED: Touch gehalten (state=RELEASED an LVGL gesendet)
```

`activity_process_event()` wird von der Komponente [Activity Manager](Core_Platform_and_Infrastructure.md) aufgerufen, die den Bildschirm-Timeout und den Dimm-/Wake-Up-Lebenszyklus steuert.

---

## 7. Steuerungsereignisse

### `control_event_t`

Alle Hardware-Eingabeeignisse auf diesem Board laufen über eine einheitliche Struct:

```c
typedef struct {
    lv_indev_t      *indev;          // LVGL input device handle
    uint32_t         btn_id;         // Button / control index
    lv_indev_type_t  type;           // LV_INDEV_TYPE_POINTER, etc.
    control_family_t family_id;      // CONTROL_FAMILY_BUTTONS / TOUCH / ...
    int32_t          steps;          // Encoder steps (unused on this board)
    uint32_t         press_duration; // Press duration in milliseconds
} control_event_t;
```

### Enum `control_family_t`

| Wert | Bedeutung | Auf diesem Board verwendet |
|---|---|---|
| `CONTROL_FAMILY_BUTTONS` | Physische Tasten | ✓ (GPIO 35 + 2 virtuelle) |
| `CONTROL_FAMILY_SWITCH` | 4-Stufen-Schalter | ✗ |
| `CONTROL_FAMILY_TOUCH` | Touchscreen | ✓ (primäre Eingabe) |
| `CONTROL_FAMILY_ENCODER` | Drehgeber | ✗ |
| `CONTROL_FAMILY_POTENTIOMETER` | Analoges Potentiometer | ✗ |

### Benutzerdefinierte LVGL-Ereignisse

`control_events_init()` registriert drei benutzerdefinierte Ereigniscodes nach `lv_init()`:

| Ereigniscode | Auslöser |
|---|---|
| `LV_EVENT_SWITCH_PRESSED` | Stufen-Schalter gedrückt (nicht bestückt) |
| `LV_EVENT_SWITCH_RELEASED` | Stufen-Schalter losgelassen (nicht bestückt) |
| `LV_EVENT_POTENTIOMETER_CHANGED` | Analoger Wert geändert (nicht bestückt) |

Diese Slots werden zur Kompatibilität mit der BSP-Schnittstelle deklariert. Sie lösen auf diesem Board keine Hardware-Ereignisse aus, sind aber erforderlich, damit gemeinsamer UI-Code ohne `#ifdef`-Abfragen kompiliert wird. See [Architektur des Eingabesystems](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) für die Frage, wie Ansichten Steuerungseignisse verarbeiten.

---

## 8. FreeRTOS-Task-Layout

```mermaid
graph LR
    subgraph CORE0["Kern 0"]
        NET["tftNetwork\nPrio 0 / 4 KB"]
        UART["esp3d_serial_rx_task\nPrio 10 / 4 KB"]
        SOCK["esp3d_socket_*\nPrio 5 / 4-8 KB"]
    end
    subgraph CORE1["Kern 1"]
        UI["tftUI (LVGL)\nPrio 15 / 12 KB"]
        STREAM["tftStream\nPrio 0 / 8 KB"]
        GCODE["esp3d_gcode_host_task\nPrio 14 / 4 KB"]
        RENDER["esp3d_rendering_rx_task\nPrio 5 / 4 KB"]
    end
    subgraph TIMERS["esp_timer (beliebiger Kern)"]
        TICK["lvgl_tick\n20 ms Periode"]
    end
```

| Task | Core | Priorität | Stack |
|---|---|---|---|
| Netzwerk (`tftNetwork`) | 0 | 0 | 4 096 B |
| Seriell RX | 0 | 10 | 4 096 B |
| Socket-Client RX | 0 | 5 | 8 192 B |
| Socket-Server RX | 0 | 5 | 4 096 B |
| LVGL-Benutzeroberfläche (`tftUI`) | 1 | 15 | 12 288 B |
| GCode-Host | 1 | 14 | 4 096 B |
| Rendering RX | 1 | 5 | 4 096 B |
| Stream (`tftStream`) | 1 | 0 | 8 192 B |

> **Wichtig:** LVGL läuft ausschließlich auf Core 1 mit der höchsten Priorität. Alle `lv_obj_*`-Aufrufe müssen vom UI-Task (oder unter `lvgl_api_lock`) stammen. Siehe die Dokumentation [Screens Architecture](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) für sichere Muster.

Es ist kein PSRAM bestückt; `STREAM_CHUNK_SIZE` sinkt dadurch auf 1 024 B (der Zweig `< 2 MB` in `tasks_def.h`).

---

## 9. Layout der Flash-Partition

Die Partitionstabelle ist benutzerdefiniert, wobei die Tabelle selbst an `0xC000` verschoben wurde (von der Standardadresse `0x8000`), um einen größeren Bootloader-Bereich zu ermöglichen (~44 KB gegenüber 32 KB im Standard).

```
Address    Name          Type   SubType   Size        Notes
─────────────────────────────────────────────────────────────
0x01000    [bootloader]  —      —         ~44 KB      Standard ESP32 bootloader
0x0C000    [pt table]   —      —         —           Partition table (custom offset)
0x0D000    nvs           data   nvs       12 KB       NVS key-value store
0x10000    otadata       data   ota        8 KB       OTA selection metadata
0x20000    app0          app    ota_0      3.1 MB     Active firmware slot
0x340000   app1          app    ota_1      3.1 MB     OTA update slot
0x660000   ui_resources  data   0x42       212 KB     LVGL icon/font/theme assets
0x695000   flashfs       data   spiffs     1.42 MB    LittleFS user filesystem
```

> **Keine Factory-Partition** — Es gibt keine SD-Karte und damit keinen Wiederherstellungsmechanismus für eine unbrauchbar gewordene Firmware. Dual OTA (`app0` / `app1`) ist der einzige Wiederherstellungsweg. Die initiale Firmware mit dem vollständigen esptool-Befehl flashen; weitere Updates erfolgen über den OTA-Mechanismus.

Die Partition `ui_resources` wird von der [Build-Pipeline für UI-Ressourcen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) verwaltet. Die Partition `flashfs` speichert Benutzerkonfiguration, Makros und Sprachpakete.

---

## 10. Build-System

```mermaid
flowchart TD
    BOM["build_one.py\nmain()"] -->|"validiert den Variantennamen\naus dem VARIANTS-Dictionary"| BV["common.py\nbuild_variant()"]
    BV -->|"--clean-Flag"| CLEAN["clean_build_dir()\nclean installer_dir()"]
    BV -->|normaler Build| PREP["prepare_build_dir()\n(IDF_TARGET-Markerprüfung)"]
    PREP --> GEN["generate_resources()\ngenerate_resources.py\n--variant  --resolution res_480_320\n--partition-csv partitions_8mb.csv\n--build-name"]
    GEN -->|"Varianten-Binary + Offsets-Header"| BUILD["run_cmake_build()\nidf.py -B build_dir ...cmake_args... build"]
    BUILD --> SIZE["_show_size_report()\nidf.py size"]
    SIZE --> COPY["_copy_ui_resources_bin()\ninstaller/<variant>/"]
    COPY --> KIT["_package_user_resources_kit()\ninstaller/<variant>/ui_resources_kit/"]
    KIT --> MAP["generate_flash_map()\nflash_mgr.py --generate"]
```

### Wichtige `common.py`-Funktionen

| Funktion | Zweck |
|---|---|
| `build_variant(config)` | Vollständige Build-Pipeline: Clean → Ressourcen → cmake → Größenbericht → Installer-Kopie |
| `check_variant(config)` | Nur CMake `reconfigure` — validiert die Flags ohne zu kompilieren |
| `generate_resources(cmake_args, build_dir)` | Leitet den `--variant`-String aus den cmake-Flags ab und ruft `generate_resources.py` auf |
| `resource_variant_string(cmake_args)` | Bildet die cmake-Flags auf den String `{mem}mb_{transport}_{fw}` ab (z. B. `8mb_wifi_fluidnc`) |
| `build_config_name(cmake_args)` | Leitet den Konfigurationsnamen ab (ohne Log-Suffix); wird ebenfalls an `generate_resources.py` als `--build-name` übergeben, damit ein Ressourcen-Binärprogramm zum Variant passt, mit oder ohne Logs |
| `installer_config_name(cmake_args, build_dir)` | Verzeichnisname des Installers, wie von CMake berechnet (`cmake/build_config_name.cmake`, das die Log-Stufe `_LOG_<LEVEL>` anhängt), gelesen aus `<build_dir>/build_config_name.txt`; Fallback auf `build_config_name()` vor jedem Configure |
| `prepare_build_dir(build_dir)` | Schreibt die Markierung `.idf_target`; leert das Build-Verzeichnis, wenn sich das Target geändert hat |
| `installer_dir_for(config)` | Gibt den Pfad `installer/<installer_config_name>/` zurück, wenn `cwd == REPO_ROOT` |

### Aufruf

```bash
# From the board build-scripts directory:
cd boards/dlc32_max_lcd/build_scripts

# Build a single variant
python build_one.py 8mb_wifi_fluidnc

# Build and clean first
python build_one.py 8mb_bt_grblhal --clean

# Validate cmake flags only (no compile)
python build_one.py 8mb_serial_grbl --check

# List available variants (no args)
python build_one.py
```

Um alle Varianten auf einmal zu erstellen, verwenden Sie das repo-weite `tools/build_scripts/build_mgr.py`, das über die Boards iteriert und pro Variante `build_one.py` aufruft.

---

## 11. Firmware-Varianten

Alle Varianten erfordern `MEMORY_8_MB=ON`. Das Board erzwingt dies in `board_config.cmake` — jede andere Speichereinstellung ist ein `FATAL_ERROR`.

WiFi und Bluetooth schließen sich gegenseitig aus (kein PSRAM; beide Stacks können nicht koexistieren). `cmake/sanity_check.cmake` erzwingt dies zur Konfigurationszeit.

```mermaid
graph TD
    ROOT["DLC32_MAX_LCD\nMEMORY_8_MB"] --> FLUIDNC["FluidNC"]
    ROOT --> GRBLHAL["grblHAL"]
    ROOT --> GRBL["grbl"]
    ROOT --> MARLIN["Marlin (Grundlage)"]

    FLUIDNC --> FW["8mb_wifi_fluidnc\nWiFi + Socket client + MDNS + Lua"]
    FLUIDNC --> FB["8mb_bt_fluidnc\nBT Serial + BLE"]
    FLUIDNC --> FBS["8mb_bt_serial_fluidnc\nBT Serial only"]
    FLUIDNC --> FBLE["8mb_bt_ble_fluidnc\nBLE only"]
    FLUIDNC --> FS["8mb_serial_fluidnc\nUART2 only"]

    GRBLHAL --> GW["8mb_wifi_grblhal\nWiFi + Socket client + MDNS"]
    GRBLHAL --> GB["8mb_bt_grblhal\nBT Serial + BLE"]
    GRBLHAL --> GBS["8mb_bt_serial_grblhal\nNur BT seriell"]
    GRBLHAL --> GBLE["8mb_bt_ble_grblhal\nNur BLE"]
    GRBLHAL --> GS["8mb_serial_grblhal\nNur UART2"]

    GRBL --> GRBLSERIAL["8mb_serial_grbl\nNur UART2"]
    MARLIN --> MS["8mb_serial_marlin\nNur UART2"]
```

### Merkmalsmatrix der Varianten

| Variante | FW | Funk | UART2 | Socket-Client | MDNS | Lua |
|---|---|---|---|---|---|---|
| `8mb_wifi_fluidnc` | FluidNC | WiFi | ✓ | ✓ | ✓ | ✓ |
| `8mb_bt_fluidnc` | FluidNC | BT+BLE | ✓ | ✗ | ✗ | ✗ |
| `8mb_bt_serial_fluidnc` | FluidNC | BT SPP | ✓ | ✗ | ✗ | ✗ |
| `8mb_bt_ble_fluidnc` | FluidNC | BLE | ✓ | ✗ | ✗ | ✗ |
| `8mb_serial_fluidnc` | FluidNC | Keine | ✓ | ✗ | ✗ | ✗ |
| `8mb_wifi_grblhal` | grblHAL | WiFi | ✓ | ✓ | ✓ | ✗ |
| `8mb_bt_grblhal` | grblHAL | BT+BLE | ✓ | ✗ | ✗ | ✗ |
| `8mb_bt_serial_grblhal` | grblHAL | BT SPP | ✓ | ✗ | ✗ | ✗ |
| `8mb_bt_ble_grblhal` | grblHAL | BLE | ✓ | ✗ | ✗ | ✗ |
| `8mb_serial_grblhal` | grblHAL | Keine | ✓ | ✗ | ✗ | ✗ |
| `8mb_serial_grbl` | grbl | Keine | ✓ | ✗ | ✗ | ✗ |
| `8mb_serial_marlin` | Marlin | Keine | ✓ | ✗ | ✗ | ✗ |

`8mb_serial_marlin` (`TARGET_FW_MARLIN=ON`, `SERIAL_SERVICE`, `TFT_UI_SERVICE`, `TFT_TOUCH_SERVICE`, `UPDATE_SERVICE`) ist das Build-Ziel der in a14 hinzugefügten Grundlagenarbeit für 3D-Drucker / Marlin (siehe [UI_Framework_&_Screens.md](UI_Framework_and_Screens.md) und [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md)).

> **Keine Factory-Varianten.** `FACTORY_VARIANTS = {}` in `variants.py`. Das Board hat keine SD-Karte, daher ist die Wiederherstellung der Factory-App nicht implementiert.

---

## 12. sdkconfig-Varianten

Fünf sdkconfig-Standarddateien decken die fünf Funkkombinationen ab. Das Build-System wählt in `board_config.cmake` die passende Datei anhand der aktiven `BT_SERVICE` / `WIFI_SERVICE`-Flags aus. Die Datei wird nur beim **ersten** Konfigurieren angewendet (wenn keine `sdkconfig`-Datei im Build-Verzeichnis existiert); spätere Konfigurationen bewahren alle `menuconfig`-Änderungen.

| Datei | Angewendet, wenn |
|---|---|
| `sdkconfig.8mb.wifi` | `WIFI_SERVICE=ON` |
| `sdkconfig.8mb.bt` | `BT_SERVICE=ON` mit beiden `BT_SERIAL_SERVICE` und `BT_BLE_SERVICE` ON |
| `sdkconfig.8mb.bt_serial` | `BT_SERVICE=ON`, `BT_SERIAL_SERVICE=ON`, `BT_BLE_SERVICE=OFF` |
| `sdkconfig.8mb.bt_ble` | `BT_SERVICE=ON`, `BT_BLE_SERVICE=ON`, `BT_SERIAL_SERVICE=OFF` |
| `sdkconfig.8mb.serial` | Weder WiFi noch BT aktiv |

Alle sdkconfig-Dateien teilen diese wichtigsten Einstellungen:

| Einstellung | Wert |
|---|---|
| `IDF_TARGET` | `esp32` |
| `CONFIG_ESPTOOLPY_FLASHSIZE` | `8MB` |
| `CONFIG_ESPTOOLPY_FLASHFREQ` | `80m` |
| `CONFIG_ESPTOOLPY_FLASHMODE` | `dio` |
| `CONFIG_PARTITION_TABLE_CUSTOM_FILENAME` | `boards/dlc32_max_lcd/partitions_8mb.csv` |
| `CONFIG_PARTITION_TABLE_OFFSET` | `0xC000` |
| `CONFIG_COMPILER_OPTIMIZATION_SIZE` | `y` |

---

## 13. Wichtige Unterschiede zu anderen Boards

| Merkmal | DLC32 MAX LCD | PiBot Pendant v1.0 | ESP32-3248S035C |
|---|---|---|---|
| SoC | ESP32 (Xtensa) | ESP32 (Xtensa) | ESP32 |
| Flash | 8 MB (kein PSRAM) | 4 MB oder 8 MB (kein PSRAM) | 4 MB |
| Display | 320×480 SPI ST7796, Hochformat | 240×320 SPI ILI9341 | 320×480 SPI ST7796, Hochformat |
| Touch | FT6336U (kapazitiv) | FT6336U (kapazitiv) | GT911 (kapazitiv) |
| Physische Tasten | 1 | 3 | ✗ (nur Touch) |
| Encoder | ✗ | ✓ | ✗ |
| Potentiometer | ✗ | ✓ | ✗ |
| SD-Karte | ✗ | ✓ | ✓ |
| Factory-App | ✗ | ✓ | ✓ |
| Buzzer | ✗ (nur Footprint) | ✓ | ✗ |
| BT + WiFi koexistieren | ✗ | ✗ (kein PSRAM) | ✗ |
| WiFi-Fallback-Modus | nur STA (kein AP) | STA mit AP-Fallback | STA mit AP-Fallback |
| Hostname | `DLC32-MAX-LCD` | `ESP3D-TFT` | boardspezifisch |
| LVGL-Puffer | Einzeln / 8 Zeilen | Einzeln / konfigurierbar | Einzeln / konfigurierbar |

### Verhalten des WiFi-Fallbacks

Dieses Board setzt `ESP3D_FALLBACK_MODE="1"` (bei Verbindungsfehler in `wifi_sta` bleiben) anstelle des Standard-AP-Fallbacks. Das bedeutet: Bei einer fehlgeschlagenen WiFi-Verbindung bleibt das Handbediengerät im STA-Modus, und der Benutzer verbindet sich manuell über die [Connection Status Screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) erneut.

---

## Verwandte Dokumentation

- [Hardware — PiBot CNC Pendant](https://github.com/luc-github/ESP3D-X/blob/main/docs/hardware/pibot-cnc-pendant-hardware-documentation.md)
- [Architektur der Anzeigetreiber](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)
- [Architektur der Ansichten](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)
- [Ablauf der Ansichtswechsel](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md)
- [Eingabesystem](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md)
- [Verbindungsverwaltung](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md)
- [Entwicklung der UI-Ressourcen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md)
- [Leitfaden für UI-Ressourcen](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md)
- [Speicherbeschränkungen](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)
- [Ressourcenmatrix der Funktionen](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md)
- [Leitfaden für esp3d\_log](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md)
