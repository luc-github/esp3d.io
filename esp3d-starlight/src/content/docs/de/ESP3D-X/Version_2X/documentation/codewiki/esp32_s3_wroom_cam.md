---
title: "ESP32-S3-WROOM-CAM Board Support Package"
---

# ESP32-S3-WROOM-CAM Board Support Package

Das Modul `esp32_s3_wroom_cam` ist das Board Support Package (BSP) für das Ziel **ESP32-S3-WROOM-CAM**. Es handelt sich um einen **headless** Knoten (kein Display, kein Summer) für ein CNC-Handbediengerät, der auf dem ESP32-S3 mit 16 MB Flash-Speicher, 8 MB PSRAM, einer integrierten Kamera und USB OTG aufgebaut ist. Anders als displayzentrierte Schwesterprodukte wie [pibot_pendant_v1_0](pibot_pendant_v1_0_bsp.md) stellt dieses Board alle Diagnose- und Statusausgaben ausschließlich über UART/USB-CDC bereit und ist als WiFi-angeschlossene CNC-Brücke mit optionaler Kameraübertragung gedacht.

---

## Inhaltsverzeichnis

1. [Hardwareprofil](#hardwareprofil)
2. [Modularchitektur](#modularchitektur)
3. [Sub-Module](#submodule)
   - [Benutzerdefinierter Bootloader](#benutzerdefinierter-bootloader)
   - [Factory-Wiederherstellungs-App](#factory-wiederherstellungs-app)
   - [Board Support Package (BSP)](#board-support-package-bsp)
   - [Build-Skripte & Varianten](#build-skripte-und-varianten)
4. [Layout des Flash-Speichers](#aufbau-des-flash-speichers)
5. [Boot- und Recovery-Flow](#boot--und-recovery-ablauf)
6. [Build-Varianten](#build-varianten)
7. [Build-Anleitung](#build-anleitung)
8. [Wichtigste Unterschiede zu Display-Boards](#wesentliche-unterschiede-zu-display-boards)
9. [Hardware-Beschränkungen](#hardware-einschränkungen)

---

## Hardwareprofil

| Eigenschaft | Wert |
|---|---|
| MCU | ESP32-S3 (Dual-Core Xtensa LX7) |
| Flash | 16 MB SPI |
| PSRAM | 8 MB (Octal-SPI) |
| Konnektivität | WiFi 802.11 b/g/n (Bluetooth **ausgeschlossen** — PSRAM-Konflikt auf S3) |
| Display | **Kein** |
| Touch | **Keine** |
| Buzzer | **Kein** |
| Kamera | Ja (`CAMERA_SERVICE` — OV2640 oder kompatibles Modell über `esp32_camera`) |
| USB | USB OTG (USB-Seriell über `USB_SERIAL_SERVICE`) |
| Recovery-Taste | GPIO0 — BOOT-Taste (active LOW, interner Pull-up, Strapping-Pin) |

> **PSRAM/BT-Ausschluss:** Der ESP32-S3 kann aufgrund der RF-Sharing nicht gleichzeitig 8 MB PSRAM und Bluetooth betreiben. Dieses Board ist konstruktionsbedingt **nur mit WiFi** ausgestattet; BT-Varianten sind im Build-System verboten. Siehe [`cmake/sanity_check.cmake`](Build_and_Development_Tools.md) für die Durchsetzungsregel.

---

## Modularchitektur

```mermaid
graph TD
    subgraph ESP32_S3_WROOM_CAM["ESP32-S3-WROOM-CAM-Board"]
        BTL["Benutzerdefinierter Bootloader\n(hooks.c)"]
        FAC["Wiederherstellungs-App ab Werk\n(main.c)"]
        BSP["BSP-Komponente\n(board_init.c)"]
        FW["Haupt-OTA-Firmware\n(ota_0 / ota_1)"]
    end

    subgraph Build["Bausystem"]
        V["variants.py\n(VARIANTS + FACTORY_VARIANTS)"]
        C["common.py\n(build_variant / check_variant)"]
        BO["build_one.py\n(CLI-Einstiegspunkt)"]
        BO --> C
        C --> V
    end

    subgraph Hardware["Hardware-Peripherie"]
        CAM["Kamera\n(esp32_camera)"]
        USB["USB-serielles OTG\n(usb_serial)"]
        SD["SD-Karte"]
        GPIO0["GPIO0\nBOOT-Taste"]
    end

    BTL -->|"GPIO0 gedrückt halten → Wiederherstellung"| FAC
    BTL -->|"Normaler Boot"| FW
    FAC -->|"esp3dfw.bin gefunden"| SD
    FAC -->|"OTA schreiben + set_boot"| FW
    BSP --> CAM
    BSP --> USB
    FW --> BSP

    Build -->|"idf.py build"| FW
    Build -->|"idf.py build (Factory-Verzeichnis)"| FAC
```

## Submodule

### Benutzerdefinierter Bootloader

**Pfade:**
- `boards/ESP32_S3_WROOM_CAM/Factory/bootloader_components/custom_bootloader/hooks.c` — ESP-IDF-Bootloader-Komponente (wird beim Build des Factory-Projekts verwendet)
- `boards/ESP32_S3_WROOM_CAM/Factory/custom_bootloader/hooks.c` — Quellenkopie mit vollständigem Funktionsumfang

Der benutzerdefinierte Bootloader implementiert den **Hardware-Recovery-Trigger** mithilfe der Bootloader-Hooks-API von ESP-IDF. Es gibt keine Rückmeldung über Anzeige oder Audio; alle Log-Ausgaben erfolgen über die ROM-Debug-UART.

#### Wichtige Funktionen

| Funktion | Sichtbarkeit | Zweck |
|---|---|---|
| `bootloader_hooks_include()` | Öffentlich (Linker-Anker) | Erzwingt das Hook-Objekt im Bootloader-Link |
| `bootloader_before_init()` | Öffentlich | Reserviert; derzeit leer |
| `bootloader_after_init()` | Öffentlich | GPIO0-Erkennung und Recovery-Weiterleitung (Hauptlogik) |
| `is_button_pressed(pin)` | Statisch | Entprellter GPIO-Lesewert — 5 Samples über 25 ms, gibt true zurück, wenn ≥ 3 Lesungen LOW sind |
| `backup_and_erase_otadata()` | Statisch | Kopiert beide otadata-Sektoren in den Backup-Flash-Sektor und löscht anschließend otadata |

#### Ablauf des Recovery-Triggers

```mermaid
sequenceDiagram
    participant ROM as ROM-Bootloader
    participant HOOK as hooks.c (bootloader_after_init)
    participant FLASH as SPI-Flash

    ROM->>HOOK: bootloader_after_init()
    HOOK->>HOOK: GPIO0 konfigurieren (Eingang + Pull-up), 100 ms warten
    HOOK->>HOOK: is_button_pressed(0)?

    alt GPIO0 nicht gedrückt - normaler Boot
        HOOK-->>ROM: sofort zurückkehren
    else GPIO0 gedrückt - auf Loslassen abfragen
        HOOK->>HOOK: Alle 10 ms abfragen, bis die Taste losgelassen ist oder ein Timeout von 5 s eintritt
        alt Taste länger als 5 s gedrückt
            HOOK-->>ROM: zurückkehren (Wiederherstellung abbrechen, normaler Boot)
        else Taste innerhalb von 5 s losgelassen
            HOOK->>FLASH: otadata-Sektor 1 lesen (0x10000, 32 B)
            HOOK->>FLASH: otadata-Sektor 2 lesen (0x11000, 32 B)
            HOOK->>FLASH: Backup-Sektor löschen (0xF000)
            HOOK->>FLASH: Eintrag1 bei 0xF000 schreiben, Eintrag2 bei 0xF020, Magic 0xAA55AA55 bei 0xF040
            HOOK->>FLASH: otadata-Sektor 1 löschen (0x10000)
            HOOK->>FLASH: otadata-Sektor 2 löschen (0x11000)
            HOOK->>ROM: esp_rom_software_reset_system()
            Note over ROM: Zweiter Boot mit leerem otadata - Factory-Partition ausgewählt
        end
    end
```

#### Flash-Konstanten (Bootloader-Bereich)

```
BOOT_BUTTON_PIN       = GPIO0
OTADATA_OFFSET        = 0x10000   (size 0x2000 — 2 × 4 KB sectors)
OTADATA_BACKUP_OFFSET = 0xF000    (last sector of the NVS region)
BACKUP_MAGIC          = 0xAA55AA55
RELEASE_TIMEOUT_US    = 5,000,000 (5 s)
POLL_INTERVAL_US      = 10,000    (10 ms)
```

> **Warum kein Display/Buzzer?** Das Board ESP32-S3-WROOM-CAM hat kein Panel und keine Audio-Hardware. Vergleichen Sie [pibot_pendant_v1_0_bootloader](pibot_pendant_v1_0_bootloader.md), das die Aufrufe `beep_confirm()` / `beep_short()` zum selben Wiederherstellungsablauf hinzufügt.

---

### Factory-Wiederherstellungs-App

**Pfad:** `boards/ESP32_S3_WROOM_CAM/Factory/main/main.c`

Eine minimale C-Anwendung, die die Partition `factory` belegt. Sie läuft nur, wenn der Bootloader Factory auswählt (d. h. nach einer durch die Wiederherstellung ausgelösten Löschung der otadata). Die Ausgabe erfolgt **nur über UART/USB-CDC** — kein LVGL, kein Display-Treiber.

#### Einstiegspunkt: `app_main()`

```mermaid
flowchart TD
    A([app_main]) --> B[restore_otadata_from_backup]
    B --> C{Backup-Magic\n0xAA55AA55\ngefunden?}
    C -- Ja --> D[otadata-Partition löschen\nEintrag1 bei Offset 0 schreiben\nEintrag2 bei Offset 0x1000 schreiben\nMagic auf 0 setzen]
    C -- Nein --> E[Wiederherstellung überspringen]
    D --> F
    E --> F[sdcard_mount]
    F --> G{SD eingebunden?}
    G -- Nein --> H[Warnung protokollieren]
    H --> R
    G -- Ja --> I{/sdcard/esp3dfw.bin\nvorhanden?}
    I -- Nein --> J[ESP_ERR_NOT_FOUND]
    J --> S[sdcard_unmount]
    S --> R
    I -- Ja --> K[esp_ota_begin auf next_update_partition]
    K --> L[fread zu esp_ota_write streamen\n4-KB-Blöcke]
    L --> M[esp_ota_end]
    M --> N[esp_ota_set_boot_partition]
    N --> O[umbenennen in /sdcard/esp3dfw.ok]
    O --> P[Verzögerung von 3 s]
    P --> Q([esp_restart - startet die neue Firmware])
    N -- Fehler --> ERR[rename to /sdcard/esp3dfw.bad\nLog error]
    ERR --> R
    R[Verzögerung 10 s] --> T([esp_restart - kehrt zum letzten gültigen OTA-Slot zurück])
```

#### Wichtigste Verhaltensweisen

| Verhalten | Detail |
|---|---|
| Wiederherstellung von otadata | Wird zuerst aufgerufen, vor der NVS-Initialisierung, damit der Sicherungsbereich nicht überschrieben wird |
| Dateiname der Firmware | `/sdcard/esp3dfw.bin` |
| Erfolgsmarker | Wird in `/sdcard/esp3dfw.ok` umbenannt |
| Fehlermarker | Wird in `/sdcard/esp3dfw.bad` umbenannt (nur im Flash-Fehlerpfad) |
| Chunk-Größe | 4 096 Bytes (auf dem Stack allokiert: `static uint8_t buf[4096]`) |
| Fortschrittsprotokollierung | Alle 64 KB über `ESP_LOGI` |
| Neustart ohne Update | 10 s Verzögerung, dann `esp_restart()` (Rückkehr zum letzten gültigen OTA-Slot) |

#### Abhängigkeiten (Factory-App)

```mermaid
graph LR
    MAIN["main.c"] --> SDCARD["sdcard.h / sdcard.c\n(sdcard_mount / sdcard_unmount)"]
    MAIN --> HW["hw_config.h\n(Konstanten für die Board-Pins)"]
    MAIN --> VER["version.h\n(Zeichenkette VERSION_BOOTLOADER)"]
    MAIN --> OTA["esp_ota_ops\n(IDF - OTA schreiben/beenden/set_boot)"]
    MAIN --> FLASH["esp_flash\n(IDF - rohes Lesen/Schreiben des Flash-Speichers)"]
    MAIN --> PART["esp_partition\n(IDF - Partition finden/löschen/schreiben)"]
```

---

### Board Support Package (BSP)

**Pfad:** `boards/ESP32_S3_WROOM_CAM/components/bsp/board_init.c`

Das BSP ist bewusst minimal gehalten, da dieses Board kein Display, keinen Touch und keinen Encoder besitzt. Es stellt eine standardisierte `board_init.h`-API bereit, die die Plattformebene der Firmware beim Start aufruft.

#### API-Oberfläche

| Symbol | Rückgabetyp | Beschreibung |
|---|---|---|
| `board_init()` | `esp_err_t` | Hardware-Initialisierung auf oberster Ebene — Kamera (optional), kein Display |
| `board_get_name()` | `const char *` | Gibt `BOARD_NAME_STR` aus `board_config.h` zurück |
| `board_get_version()` | `const char *` | Gibt `BOARD_VERSION_STR` aus `board_config.h` zurück |
| `board_init_usb()` | `esp_err_t` | Startet die serielle USB-Task (`usb_serial_create_task`) — geschützt durch `ESP3D_USB_SERIAL_FEATURE` |
| `board_deinit_usb()` | `esp_err_t` | Beendet die serielle USB-Task — geschützt durch `ESP3D_USB_SERIAL_FEATURE` |

#### Logik von `board_init()`

```mermaid
flowchart LR
    A([board_init]) --> B[esp3d_log Boardname]
    B --> C{ESP3D_CAMERA_FEATURE\naktiviert?}
    C -- Ja --> D[esp32_camera_init\nmit esp3dCameraConfig]
    D --> E{Init OK?}
    E -- Nein --> F[esp3d_log_e\nnicht blockierend, fortfahren]
    E -- Ja --> G
    F --> G
    C -- Nein --> G([return ESP_OK])
```

> **Die Kamera ist nicht-blockierend:** Ein fehlgeschlagener Kamera-Init beendet den Firmware-Start nicht. Dadurch kann die Firmware in einem eingeschränkten Modus weiterlaufen, wenn der Sensor fehlt oder defekt ist.

#### Funktionsschutz zur Compile-Zeit

```c
#if ESP3D_USB_SERIAL_FEATURE   // USB serial task management
#if ESP3D_CAMERA_FEATURE       // Camera sensor init
```

Diese werden über `cmake/features.cmake` den CMake-`OPTION()`-Flags (`USB_SERIAL_SERVICE`, `CAMERA_SERVICE`) zugeordnet. Details zur Funktions-Pipeline finden Sie in [Build_Development_Tools](Build_and_Development_Tools.md).

#### BSP-Vergleich mit Display-Boards

Das BSP dieses Boards ist deutlich einfacher als das der Boards mit Display:

| BSP-Funktion | ESP32-S3-WROOM-CAM | pibot_pendant_v1_0 | esp32_3248s035c |
|---|---|---|---|
| `board_init` | Nur Kamera | Display + Touch + Encoder + Buzzer + Potentiometer | Display + Touch |
| `increase_lvgl_tick` | **Nicht vorhanden** | ✓ | ✓ |
| `lvgl_flush_cb` | **Nicht vorhanden** | ✓ | ✓ |
| `touch_read_cb` | **Nicht vorhanden** | ✓ | ✓ |
| `encoder_read_cb` | **Nicht vorhanden** | ✓ | ✗ |
| `board_init_usb` | ✓ | **Nicht vorhanden** | **Nicht vorhanden** |
| Kamera-Init | ✓ | **Nicht vorhanden** | **Nicht vorhanden** |

---

### Build-Skripte und Varianten

**Pfad:** `boards/ESP32_S3_WROOM_CAM/build_scripts/`

Drei Python-Dateien folgen dem Muster, das für alle Boards in diesem Repository verwendet wird.

#### `build_one.py`

CLI-Einstiegspunkt. Nimmt einen einzelnen Variantennamen sowie optionale Flags entgegen.

```
python build_one.py <variant_name> [--clean] [--check]
```

- `--clean` — entfernt das Build-Verzeichnis und die Installer-Ausgabe und beendet sich danach
- `--check` — führt `idf.py reconfigure` aus (nur CMake), ohne einen vollständigen Build

#### `common.py`

Gemeinsame Hilfsfunktionen. Wichtige Aufgaben:

| Funktion | Zweck |
|---|---|
| `build_variant(config)` | Steuert den Ablauf clean → cmake build → Größenbericht → Kopieren der Factory-Artefakte → Erzeugen der Flash-Map |
| `check_variant(config)` | Führt nur den CMake-Reconfigure aus (schneller Plausibilitätscheck) |
| `copy_factory_artifacts(cmake_args)` | Kopiert Bootloader-/Partitions-Binärdateien aus `Factory/installer/ESP3D-FACTORY_16MB/` in das Installer-Verzeichnis der Variante |
| `build_config_name(cmake_args)` | Leitet `ESP32_S3_WROOM_CAM_16MB_<radio>_<firmware>` aus den CMake-Flags ab |
| `generate_flash_map(config)` | Ruft `tools/flash_scripts/flash_mgr.py --generate` für das Installer-Verzeichnis auf |
| `_ensure_clean_build_dir(build_dir)` | Leert das Build-Verzeichnis, wenn zuvor für ein anderes `IDF_TARGET` gebaut wurde |
| `_build_missing_factory(source_dir)` | Löst automatisch den Factory-Build aus, wenn dessen Artefakte fehlen |

**Durchsetzung von IDF_TARGET:** Alle Build- und Check-Befehle setzen `env["IDF_TARGET"] = "esp32s3"` fest. So wird verhindert, dass der falsche Chip ausgewählt wird, selbst wenn die Umgebungsvariablen der Shell abweichen.

**Unterstützung für parallele Builds:** `CMAKE_BUILD_PARALLEL_LEVEL` wird von einem `--jobs=N`-Argument weitergeleitet, das von `build_mgr.py` übergeben wird (idf.py hat keine `-j`-CLI-Option).

#### `variants.py`

Definiert die Wörterbücher `VARIANTS` (Haupt-Firmware) und `FACTORY_VARIANTS` (Wiederherstellung ab Werk), die von `build_one.py` und dem übergeordneten `build_mgr.py` verwendet werden.

```mermaid
graph LR
    subgraph FACTORY_VARIANTS
        FV["factory_16mb\ncwd=Factory/\nbuild_dir=Factory/build/factory_16mb"]
    end
    subgraph VARIANTS
        V1["16mb_wifi_grbl\ncwd=REPO_ROOT\nbuild_dir=build/16mb_wifi_grbl_cam"]
        V2["16mb_wifi_fluidnc\ncwd=REPO_ROOT\nbuild_dir=build/16mb_wifi_fluidnc_cam"]
        V3["16mb_wifi_grblhal\ncwd=REPO_ROOT\nbuild_dir=build/16mb_wifi_grblhal_cam"]
    end
    FV -->|"Bootloader- und Partitions-Artefakte\nnach variant installer/ kopiert"| V1
    FV --> V2
    FV --> V3
```

##### `make_variant_args(*on_flags)`

Erzeugt die CMake-Argumentliste für eine Variante. Sie beginnt damit, **alle** bekannten Board-/Feature-Optionen auf OFF zu setzen (um das Durchschlagen veralteter CMake-Cache-Werte bei inkrementellen Builds zu verhindern), und schaltet dann nur die explizit aufgeführten Flags ein:

```python
DEFAULT_OFF_CMAKE_ARGS = []
for option in ROOT_CMAKE_OPTIONS:
    DEFAULT_OFF_CMAKE_ARGS.extend(["-D", f"{option}=OFF"])

def make_variant_args(*on_flags):
    args = DEFAULT_OFF_CMAKE_ARGS.copy()
    for flag in on_flags:
        args.extend(["-D", flag])
    return args
```

Dies stellt deterministische, reproduzierbare Builds unabhängig vom Zustand des lokalen CMake-Cache sicher.

---

## Aufbau des Flash-Speichers

Der folgende Aufbau ist abgeleitet aus `Factory/partitions/partitions_16mb.csv` und den in `hooks.c` / `main.c` eingebetteten Konstanten.

```
Address        Size     Label / Purpose
─────────────────────────────────────────────────────────────
0x0000_0000    varies   Bootloader (custom hooks compiled in)
0x000D_000     12 KB    NVS region (0xD000–0xFFFF)
  └─ 0x000F_000  4 KB  ← Bootloader backup sector for otadata
0x0001_0000    8 KB     otadata (2 × 4 KB sectors)
  ├─ 0x0001_0000  4 KB  otadata sector 1
  └─ 0x0001_1000  4 KB  otadata sector 2
  ...
  factory partition      Factory recovery app (this module)
  ota_0 partition        Main firmware slot A
  ota_1 partition        Main firmware slot B (OTA target)
```

### Layout des Backup-Sektors (bei 0xF000)

```
Offset   Size     Content
──────────────────────────────────────
0x000    32 B     otadata entry 1 (copy of sector 1)
0x020    32 B     otadata entry 2 (copy of sector 2)
0x040     4 B     Magic: 0xAA55AA55 (valid backup marker)
0x044    rest     0xFF (erased flash)
```

Das Magic Word bei `0xF040` ist der Handshake zwischen dem Bootloader und der Factory-App:
- **Bootloader** schreibt das Magic Word, nachdem das Backup abgeschlossen ist → signalisiert der Factory-App die Wiederherstellung
- **Factory app** liest das Magic Word, stellt die Einträge wieder her und schreibt anschließend `0x00000000`, um es ungültig zu machen

---

## Boot- und Recovery-Ablauf

```mermaid
stateDiagram-v2
    [*] --> PowerOn

    PowerOn --> BootloaderInit : ROM lädt benutzerdefinierten Bootloader

    BootloaderInit --> CheckButton : bootloader_after_init()\nGPIO0 konfiguriert, 100 ms Stabilisierungszeit

    CheckButton --> NormalBoot : GPIO0 HIGH (nicht gedrückt)
    CheckButton --> WaitRelease : GPIO0 LOW (gedrückt)

    WaitRelease --> AbortRecovery : Länger als 5 s gedrückt
    WaitRelease --> BackupOtadata : Innerhalb von 5 s losgelassen

    AbortRecovery --> NormalBoot : Normaler Bootvorgang wird fortgesetzt

    BackupOtadata --> EraseOtadata : Backup nach 0xF000 geschrieben
    EraseOtadata --> SoftwareReset : otadata-Sektoren gelöscht

    SoftwareReset --> BootloaderInit : Zweiter Boot - leere otadata

    NormalBoot --> SelectPartition : Bootloader liest otadata
    SelectPartition --> FactoryApp : otadata leer → Werksversion ausgewählt
    SelectPartition --> MainFirmware : otadata gültig → OTA-Slot ausgewählt

    FactoryApp --> RestoreOtadata : Liest Magic-Wert bei 0xF040
    RestoreOtadata --> MountSD : otadata wiederhergestellt, Magic-Wert ungültig gemacht
    MountSD --> FlashFirmware : esp3dfw.bin auf SD gefunden
    MountSD --> Reboot10s : SD nicht verfügbar oder keine Datei
    FlashFirmware --> RebootApp : OTA schreiben + set_boot_partition
    Reboot10s --> MainFirmware : Kehrt zum letzten gültigen OTA-Slot zurück
    RebootApp --> MainFirmware : Bootet die neu geflashte Firmware

    MainFirmware --> Running : board_init() → Kamera + serielle USB-Schnittstelle
    Running --> [*]
```

---

## Build-Varianten

Alle Varianten teilen die folgende Basis-Konfiguration:

| CMake-Flag | Wert |
|---|---|
| `ESP32_S3_WROOM_CAM` | ON |
| `MEMORY_16_MB` | ON |
| `PSRAM_8_MB` | ON |
| `USB_SERIAL_SERVICE` | ON |
| `WIFI_SERVICE` | ON |
| `ESP3D_AUTHENTICATION` | ON |
| `SD_CARD_SERVICE` | ON |
| `CAMERA_SERVICE` | ON |
| `MDNS_SERVICE` | ON |
| `WEB_SERVICES` | ON |
| `WEBUI_SERVER` | ON |
| `TIME_SERVICE` | ON |
| `UPDATE_SERVICE` | ON |

### Varianten-Matrix

| Variantenname | `TARGET_FW_*` | Build-Verzeichnis | Installer-Verzeichnis |
|---|---|---|---|
| `16mb_wifi_grbl` | `GRBL` | `build/16mb_wifi_grbl_cam` | `installer/ESP32_S3_WROOM_CAM_16MB_wifi_grbl/` |
| `16mb_wifi_fluidnc` | `FLUIDNC` | `build/16mb_wifi_fluidnc_cam` | `installer/ESP32_S3_WROOM_CAM_16MB_wifi_fluidnc/` |
| `16mb_wifi_grblhal` | `GRBLHAL` | `build/16mb_wifi_grblhal_cam` | `installer/ESP32_S3_WROOM_CAM_16MB_wifi_grblhal/` |
| `factory_16mb` | N/A | `Factory/build/factory_16mb` | `Factory/installer/ESP3D-FACTORY_16MB/` |

> **Abhängigkeit von den Factory-Artefakten:** Alle drei Hauptvarianten erfordern, dass die Factory-Variante zuerst gebaut wird. `common.py::copy_factory_artifacts()` löst `factory_16mb` automatisch aus, wenn deren Ausgabeverzeichnis fehlt.

### Hinweise zum Zusammenspiel der Funktionen

- **Kamera + WiFi:** Beide laufen gleichzeitig. Die Frame-Puffer der Kamera werden aus dem PSRAM allokiert (`MALLOC_CAP_SPIRAM`), um den DRAM nicht zu erschöpfen.
- **Kein Bluetooth:** BT wird durch `cmake/sanity_check.cmake` bedingungslos ausgeschlossen.
- **WebUI verfügbar:** `WEBUI_SERVER=ON` aktiviert die eingebettete Weboberfläche über WiFi. SSDP ist für dieses Board AUS.
- **CNC-Verbindung ist USB-seriell:** `USB_SERIAL_SERVICE=ON`. Socket-Client/Server sind beide AUS. Siehe das WiFi-Modell für Rolle/CNC-Transport in der [Architekturübersicht](Core_Platform_and_Infrastructure.md).

---

## Build-Änderungen von a14

- Der Name des Installer-Verzeichnisses kommt von CMake (`cmake/build_config_name.cmake`, das die Log-Stufe `_LOG_<LEVEL>` anhängt): `installer_config_name(cmake_args, build_dir)` liest `<build_dir>/build_config_name.txt` und greift vor jedem Konfigurieren auf `build_config_name()` zurück; `copy_factory_artifacts(cmake_args, build_dir)` verwendet es ebenfalls.
- Neue Variante `16mb_wifi_marlin` (Marlin-Grundlage, `TARGET_FW_MARLIN=ON`, USB-serielle CNC-Verbindung, WiFi + WebUI, Kamera, SD).

---

## Build-Anleitung

### Voraussetzungen

- ESP-IDF v5.4.3 installiert und gesourct
- `IDF_PATH`-Umgebungsvariable gesetzt (oder Anpassung in `common.py`)
- Python 3.x

### Eine einzelne Variante bauen

```bash
cd boards/ESP32_S3_WROOM_CAM/build_scripts

# Build FluidNC variant
python build_one.py 16mb_wifi_fluidnc

# Build GRBL variant with a clean first
python build_one.py 16mb_wifi_grbl --clean

# CMake-only sanity check (no compile)
python build_one.py 16mb_wifi_grblhal --check

# Build factory recovery app
python build_one.py factory_16mb
```

### Flashen

```bash
idf.py -B build/16mb_wifi_fluidnc_cam flash monitor
```

### Wiederherstellung der Werksoftware über SD-Karte

1. Kopieren Sie die Haupt-Firmware-Binärdatei in das Wurzelverzeichnis der SD-Karte als `esp3dfw.bin`
2. Halten Sie GPIO0 (BOOT-Taste) beim Einschalten gedrückt
3. Lassen Sie sie los, wenn das Board neu startet (innerhalb von 5 s nach dem Drücken)
4. Die Werksoftware flasht `esp3dfw.bin` nach `ota_0` und startet neu
5. Bei Erfolg wird `esp3dfw.bin` auf der SD-Karte in `esp3dfw.ok` umbenannt
6. Bei einem Fehler wird `esp3dfw.bin` zur Diagnose in `esp3dfw.bad` umbenannt

---

## Wesentliche Unterschiede zu Display-Boards

Dieses Board verzichtet bewusst auf Subsysteme, die auf allen Display-basierten Boards vorhanden sind:

| Subsystem | Display-Boards | ESP32-S3-WROOM-CAM |
|---|---|---|
| Display-Treiber (SPI/RGB/I80) | Erforderlich | **Nicht vorhanden** |
| LVGL-Init + Tick-Timer | Erforderlich | **Nicht vorhanden** |
| Touch-Controller | Erforderlich | **Nicht vorhanden** |
| Buzzer-Feedback im Bootloader | pibot_pendant_v1_0 hat es | **Nicht vorhanden** |
| Grafische Benutzeroberfläche der Werksoftware | Volle Menüs + GFX | **Nur UART/USB-CDC** |
| Encoder / Potentiometer | pibot_pendant_v1_0 | **Nicht vorhanden** |
| Kamera | Auf allen Display-Boards nicht vorhanden | **Vorhanden** |
| USB-Seriell als primäre CNC-Verbindung | Selten | **Standard** |
| PSRAM | 0–4 MB bei anderen | **8 MB** |

Durch das Fehlen von LVGL wird kein Teil des Subsystems [UI-Framework & Ansichten](UI_Framework_and_Screens.md) für dieses Ziel kompiliert. `board_init.c` ruft weder `init_lvgl()`, `increase_lvgl_tick()` noch einen Display-Flush-Callback auf.

---

## Hardware-Einschränkungen

### Speicher

| Modus | Ungefähr verfügbare DRAM |
|---|---|
| WiFi aktiv | ~75 KB (vor PSRAM-Zuweisungen) |
| Bluetooth | **Nicht unterstützt** |

Kamera-Frame-Puffer werden im PSRAM alloziert (`MALLOC_CAP_SPIRAM`). Die Reserve von 8 MB PSRAM macht dieses Board für Kamera- und Web-Workloads deutlich weniger eingeschränkt als Targets, die nur über DRAM verfügen.

### Vorsicht bei GPIO0 als Strapping-Pin

GPIO0 ist ein Strapping-Pin des ESP32-S3. Der interne Pull-up wird durch den Bootloader-Hook (`gpio_ll_pullup_en`) aktiviert. Externe Schaltungen, die an GPIO0 angeschlossen sind, dürfen diesen beim Einschalten nicht auf LOW ziehen, sofern keine Wiederherstellung der Werksoftware beabsichtigt ist.

### Reihenfolge der USB-OTG-Initialisierung

`board_init_usb()` wird separat von `board_init()` aufgerufen. Die Plattform-Schicht muss beide in der richtigen Reihenfolge aufrufen:

```c
board_init();       // Camera init (non-blocking on failure)
board_init_usb();   // USB serial task start
```

USB OTG und die standardmäßige UART können gleichzeitig protokollieren.

### Durchsetzung im Build-System

- `IDF_TARGET` ist in jedem `subprocess.run()`-Aufruf fest auf `esp32s3` gesetzt — externe Überschreibungen der Umgebung werden ignoriert.
- Der Helper `_ensure_clean_build_dir()` schreibt eine Marker-Datei `.idf_target` und leert das Build-Verzeichnis bei abweichendem Ziel, sodass keine stillschweigende Kontamination über Zielgrenzen hinweg entsteht.

---

## Verwandte Dokumentation

- [pibot_pendant_v1_0_bsp.md](pibot_pendant_v1_0_bsp.md) — Referenz-BSP mit Display-Unterstützung und vollständigem LVGL-Stack
- [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md) — Bootloader mit Buzzer-Rückmeldung bei Wiederherstellung (Vergleich)
- [Build_Development_Tools.md](Build_and_Development_Tools.md) — `build_mgr.py`, Varianten-Konventionen, `sanity_check.cmake`
- [Communication_Transports.md](Communication_Transports.md) — USB-serielle, WiFi-Socket- und WebSocket-Übertragungen
- [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md) — GCode-Host, FluidNC / GRBL / grblHAL-Ziele
- [docs/guides/esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) — Hinweise zum Heap und zur Fragmentierung
- [docs/features/feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) — Kompatibilitätsmatrix der Funktionen


## Design-Dokumente (Repository)

- [camera](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/camera.md)
