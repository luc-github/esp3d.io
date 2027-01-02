---
title: "pibot_pendant_v1_0_build"
---

# pibot_pendant_v1_0_build

Buildsystem-Skripte für das Board **PiBot CNC Pendant v1.0**. Dieses Modul ist der einzige maßgebliche Ort, an dem festgelegt wird, welche Firmware-Konfigurationen für dieses Board existieren, wie sie kompiliert werden und wie alle Ausgabeartefakte in ein installationsfertiges Verzeichnis zusammengefasst werden. Es umhüllt `idf.py` von ESP-IDF mit boardspezifischer Logik: Auflösung der Variant-Flags, Generierung der UI-Ressourcen, Einspeisen der Fabrik-Artefakte, Paketierung des Benutzer-Kits und Erzeugung der Flash-Map.

---

## Inhaltsverzeichnis

1. [Modulstandort und Dateiübersicht](#1-modulstandort-und-dateiübersicht)
2. [Architekturübersicht](#2-architekturübersicht)
3. [Variantensystem](#3-variantensystem)
4. [Build-Pipeline](#4-build-pipeline)
5. [Verwaltung der Fabrik-Artefakte](#5-verwaltung-der-factory-artefakte)
6. [Struktur der Installer-Ausgabe](#6-struktur-der-installer-ausgabe)
7. [Referenz zum Partitionslayout](#7-referenz-zum-partitionslayout)
8. [Board-Konfigurationskonstanten](#8-konstanten-der-board-konfiguration)
9. [Tool-Integration](#9-tool-integration)
10. [Verwendungsreferenz](#10-verwendungsreferenz)
11. [Komponentenbeziehungen](#11-beziehungen-zwischen-den-komponenten)

---

## 1. Modulstandort und Dateiübersicht

```
boards/pibot_pendant_v1_0/
├── build_scripts/
│   ├── build_one.py     ← CLI entry point for single-variant builds
│   ├── common.py        ← Build orchestration: pipeline, helpers, naming
│   └── variants.py      ← All variant definitions (flags + paths)
├── board_config.cmake   ← CMake board profile (IDF_TARGET, sdkconfig selection, hw flags)
├── flash_params.json    ← Chip/flash protocol parameters for flash_mgr
├── partitions_4mb.csv   ← Flash partition table for 4 MB builds
├── partitions_8mb.csv   ← Flash partition table for 8 MB builds
├── sdkconfig.<mem>.<radio>  ← Per-radio sdkconfig defaults (applied once at first configure)
├── resources/           ← Board-specific UI resource overrides (boot logo, etc.)
├── Factory/             ← Factory test app (see pibot_pendant_v1_0_factory_app)
└── components/bsp/      ← Board support package (see pibot_pendant_v1_0_bsp)
```

---

## 2. Architekturübersicht

Das Build-Modul ist eine reine Python-Schicht, die zwischen dem Entwickler und ESP-IDF liegt. Es kompiliert niemals Code direkt — stattdessen steuert es `idf.py` mit den richtigen Flags, koordiniert die Pre- und Post-Build-Schritte und stellt sicher, dass alle Ausgaben im richtigen Installationsverzeichnis landen.

```mermaid
graph TD
    Dev["Entwickler / build_mgr.py"]

    subgraph pibot_pendant_v1_0_build["pibot_pendant_v1_0_build-Modul"]
        BO["build_one.py\nmain()"]
        COM["common.py\nbuild_variant()"]
        VAR["variants.py\nVARIANTS / FACTORY_VARIANTS"]
    end

    subgraph ESP_IDF["ESP-IDF 5.4.3"]
        IDF["idf.py build"]
        IDF_RECONF["idf.py reconfigure"]
        IDF_SIZE["idf.py size"]
    end

    subgraph RepoTools["Repo-Tools"]
        GR["generate_resources.py\nUI-Ressourcen-Partition"]
        PKG["package_user_resources_kit.py\nEigenständiges Kit"]
        FM["flash_mgr.py\nFlash-Map-JSON"]
    end

    subgraph Outputs["installer/<config_name>/"]
        APP[".bin / .elf\nFirmware"]
        FACT["bootloader_*.bin\npartitions_*.bin\nArtefakte ab Werk"]
        UIRES["ui_resources_*.bin"]
        KIT["ui_resources_kit/"]
        MAP["config_name.json\nFlash-Map"]
        LOG["installer_history.log"]
    end

    Dev -->|"Variantenname\n--clean / --check"| BO
    BO -->|"Konfigurations-Dictionary"| COM
    VAR -->|"CMake-Flags + Pfade"| COM
    COM -->|"--variant --resolution\n--partition-csv --board-resources"| GR
    COM -->|"idf.py -B build_dir + cmake-Optionen"| IDF
    COM -->|"idf.py -B build_dir"| IDF_SIZE
    COM -->|"--variant --manifest"| PKG
    COM -->|"--variant-dir --generate"| FM
    IDF --> APP
    GR --> UIRES
    COM -->|"Werksartefakte kopieren"| FACT
    PKG --> KIT
    FM --> MAP
    COM --> LOG
```

---

## 3. Variantensystem

### 3.1 Variantenstruktur

Jede Variante ist ein Python-Dictionary mit vier Schlüsseln:

| Schlüssel | Typ | Beschreibung |
|-----|------|-------------|
| `name` | `str` | Eindeutiger Bezeichner der Variante (auch das CLI-Argument) |
| `cmake` | `list[str]` | Flache Liste der `-D flag=value`-Argumente, die an `idf.py` übergeben werden |
| `cwd` | `str` | Arbeitsverzeichnis für `idf.py` (`REPO_ROOT` für reguläre, `FACTORY_DIR` für Factory-Builds) |
| `build_dir` | `str` | Absoluter Pfad zum isolierten Build-Verzeichnis |

### 3.2 Zusammensetzung der Flags — `make_variant_args()`

`variants.py` definiert `ROOT_CMAKE_OPTIONS`: eine Hauptliste aller CMake-Optionen, die das Projekt kennt. `DEFAULT_OFF_CMAKE_ARGS` wird aus dieser Liste erzeugt, wobei jedes Flag auf `OFF` gesetzt ist. `make_variant_args(*on_flags)` kopiert diese Basis und aktiviert nur die aufgeführten Flags:

```python
# Result is a clean, deterministic cmake arg list with no stale options
make_variant_args("ESP32_PIBOT_CNC_PENDANT_V1=ON", "MEMORY_8_MB=ON", "WIFI_SERVICE=ON", ...)
# → [..., "-D", "ESP32_PIBOT_CNC_PENDANT_V1=ON", ..., "-D", "MEMORY_8_MB=ON",
#    ..., "-D", "WIFI_SERVICE=ON", ...]
```

Dieses Muster "alle verweigern, ausgewählte erlauben" verhindert, dass veraltete Flags aus einem vorherigen Build in die Konfiguration einer anderen Variante gelangen.

### 3.3 Vollständige Variantenmatrix

```mermaid
graph LR
    subgraph MEM4["4 MB Flash-Speicher"]
        F4W["4mb_wifi_fluidnc\nWiFi + MDNS + SocketClient"]
        F4S["4mb_serial_fluidnc\nNur seriell"]
        F4BS["4mb_bt_serial_fluidnc\nBluetooth SPP"]
        F4BB["4mb_bt_ble_fluidnc\nBluetooth BLE"]
    end

    subgraph MEM8F["8 MB Flash-Speicher - FluidNC"]
        F8W["8mb_wifi_fluidnc\nWiFi + MDNS + SocketClient"]
        F8S["8mb_serial_fluidnc\nNur seriell"]
        F8BS["8mb_bt_serial_fluidnc"]
        F8BB["8mb_bt_ble_fluidnc"]
    end

    subgraph MEM8G["8 MB Flash-Speicher - grbl"]
        G8S["8mb_serial_grbl"]
        G8BS["8mb_bt_serial_grbl"]
        G8BB["8mb_bt_ble_grbl"]
    end

    subgraph MEM8H["8 MB Flash - grblHAL"]
        H8W["8mb_wifi_grblhal\n+ MDNS + SocketClient"]
        H8S["8mb_serial_grblhal"]
        H8BS["8mb_bt_serial_grblhal"]
        H8BB["8mb_bt_ble_grblhal"]
    end

    subgraph FAC["Factory"]
        FAC4["factory_4mb"]
        FAC8["factory_8mb"]
    end
```

#### Funktionsflags pro Variantenkategorie

| Flag | 4MB WiFi | 4MB Serial | 4MB BT-SPP | 4MB BT-BLE | 8MB WiFi | 8MB Serial | 8MB BT |
|------|:---:|:---:|:---:|:---:|:---:|:---:|:---:|
| `SERIAL_SERVICE` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `UART_EXT_SERVICE` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `TFT_UI_SERVICE` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `TFT_TOUCH_SERVICE` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `SD_CARD_SERVICE` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `BUZZER_SERVICE` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `UPDATE_SERVICE` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `FACTORY_SERVICE` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `WIFI_SERVICE` | ✓ | — | — | — | ✓ | — | — |
| `MDNS_SERVICE` | ✓ | — | — | — | ✓¹ | — | — |
| `SOCKET_CLIENT_SERVICE` | ✓ | — | — | — | ✓¹ | — | — |
| `BT_SERVICE` | — | — | ✓ | ✓ | — | — | ✓ |
| `BT_SERIAL_SERVICE` | — | — | ✓ | — | — | — | ✓² |
| `BT_BLE_SERVICE` | — | — | — | ✓ | — | — | ✓² |

> ¹ WiFi-Varianten verwenden `SOCKET_CLIENT_SERVICE` (CNC über TCP) + `MDNS_SERVICE`. Dies entspricht dem WiFi-als-CNC-Transportmodell, das in [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) beschrieben ist.  
> ² `BT_SERIAL_SERVICE` und `BT_BLE_SERVICE` schließen sich gegenseitig aus — niemals beide `ON`.

### 3.4 Namenskonvention für Varianten

Der Name des Ausgabeverzeichnisses des Installers wird von `build_config_name()` abgeleitet:

```
ESP32_PIBOT_CNC_PENDANT_V1_{MEMORY}{radio}_{firmware}
```

| Komponente | Werte |
|-----------|--------|
| `{MEMORY}` | `4MB`, `8MB` |
| `{radio}` | `_wifi`, `_serial`, `_bt_serial`, `_bt_ble`, `_bt` |
| `{firmware}` | `fluidnc`, `grblhal`, `grbl` |

Beispiele:

```
ESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc
ESP32_PIBOT_CNC_PENDANT_V1_4MB_bt_serial_fluidnc
ESP32_PIBOT_CNC_PENDANT_V1_8MB_serial_grblhal
```

Die **Ressourcen-Variantenzeichenfolge** (die von `generate_resources.py` verwendet wird) nutzt eine kürzere Form:

```
{N}mb_{transport}_{firmware}          e.g.  8mb_wifi_fluidnc
```

Factory-Varianten erzeugen keine Ressourcen-Variantenzeichenfolge — sie enthalten keine `ui_resources`-Partition.

---

## 4. Build-Pipeline

### 4.1 Vollständiger Ablauf — `build_variant(config)`

```mermaid
flowchart TD
    START([build_variant aufgerufen]) --> CLEAN{--clean-Flag?}
    CLEAN -->|Ja| WIPE["clean_build_dir\nclean installer_dir\nclean parent build if factory"]
    WIPE --> EXIT0([return 0])

    CLEAN -->|Nein| PREP["prepare_build_dir\n_ensure_clean_build_dir: clear if IDF_TARGET changed\nos.makedirs\nwrite .idf_target marker"]

    PREP --> RESGEN["generate_resources\ngenerate_resources.py\n  --variant Nmb_transport_fw\n  --resolution res_320_240\n  --partition-csv partitions_Nmb.csv\n  --out build_dir\n  --board-resources if overrides exist"]

    RESGEN -->|Fehler| FAIL1([return non-zero])
    RESGEN -->|ok| BUILD["run_cmake_build\nidf.py -B build_dir\n  cmake flags\n  -D PROD_BUILD=ON\n  IDF_TARGET=esp32\n  CMAKE_BUILD_PARALLEL_LEVEL=N"]

    BUILD -->|Fehler| FAIL2([Ungleich null zurückgeben])
    BUILD -->|OK| SIZE["_show_size_report\nidf.py -B build_dir size"]

    SIZE --> FACTCHECK{cwd == REPO_ROOT?\nNormale Variante?}

    FACTCHECK -->|Nein - Factory-Variante| OK([0 zurückgeben])

    FACTCHECK -->|Ja| COPYF["copy_factory_artifacts\nESP3D-FACTORY_4MB oder _8MB suchen\nFactory-Variante automatisch bauen, falls nicht vorhanden\nBootloader- und Partitions-Bins kopieren\nFACTORY-Zeilen an installer_history.log anhängen"]

    COPYF -->|Fehler| FAIL3([1 zurückgeben])

    COPYF -->|OK| VERIFY["Verify bootloader_mem.bin present\nprint its size"]

    VERIFY --> UIRES["_copy_ui_resources_bin\nCopy ui_resources_*.bin\nbuild_dir to installer_dir"]

    UIRES --> KIT["_package_user_resources_kit\npackage_user_resources_kit.py\n  --variant --manifest --out\nnon-fatal on failure"]

    KIT --> LOGF["_log_firmware_artifacts\nAppend FIRMWARE section\nto installer_history.log"]

    LOGF --> FMAP["generate_flash_map\nflash_mgr.py\n  --variant-dir installer_dir\n  --generate\n  --flash-params flash_params.json"]

    FMAP --> DONE([return 0])
```

### 4.2 Nur-Prüfpfad — `check_variant(config)`

Wird von `build_one.py --check` und `build_mgr.py --check_*` verwendet. Führt nur den CMake-Configure-Schritt aus — ohne Kompilierung — und prüft daher schnell die Gültigkeit der Flags und die Regeln aus `sanity_check.cmake`:

```
idf.py -B build_dir [cmake flags] -D PROD_BUILD=ON reconfigure
```

### 4.3 IDF-Ziel-Schutz — `prepare_build_dir()`

Jedes Build-Verzeichnis speichert eine Marker-Datei `.idf_target`. Bei jedem Aufruf liest `_ensure_clean_build_dir()` diese Datei und löscht das Verzeichnis, wenn der gespeicherte Wert von `EXPECTED_IDF_TARGET` (`"esp32"`) abweicht. So wird eine Vermischung über Zielgrenzen hinweg verhindert, wenn dasselbe Repository sowohl Boards für `esp32` als auch für `esp32s3` baut.

### 4.4 Auswahl der sdkconfig (CMake-Seite)

`board_config.cmake` wählt beim Konfigurieren mit CMake die richtige Standarddatei für sdkconfig aus. Die Auswahl gilt **nur einmal**, wenn `build/<variant>/sdkconfig` noch nicht existiert, sodass spätere Änderungen über `menuconfig` erhalten bleiben:

```mermaid
graph LR
    MEM{Speicher?} -->|4MB| M4["_SDK_MEM = 4mb"]
    MEM -->|8MB| M8["_SDK_MEM = 8mb"]
    M4 --> RADIO
    M8 --> RADIO
    RADIO{Radio?} -->|nur BT_SERIAL| BS["sdkconfig.Nmb.bt_serial"]
    RADIO -->|nur BT_BLE| BB["sdkconfig.Nmb.bt_ble"]
    RADIO -->|beide BT-Flags| BT["sdkconfig.Nmb.bt"]
    RADIO -->|WiFi| WF["sdkconfig.Nmb.wifi"]
    RADIO -->|keine| SR["sdkconfig.Nmb.serial"]
```

### 4.5 Parallele Builds

Die parallele Kompilierung wird über die Umgebungsvariable `CMAKE_BUILD_PARALLEL_LEVEL` gesteuert (`idf.py` hat keine CLI-Option `-j`). Übergeben Sie `--jobs=N` an `build_mgr.py`:

```bash
python tools/build_scripts/build_mgr.py --build_board pibot_pendant_v1_0 --jobs=8
```

`common.py` extrahiert `--jobs=N` aus `sys.argv` und übergibt den Wert an die Umgebung des Subprozesses.

---

## 5. Verwaltung der Factory-Artefakte

Reguläre Firmware-Varianten sind auf Artefakte der Factory-App angewiesen (eigens erstellter Bootloader-Binary, Binaries der Partitionstabelle), die vom Factory-Build erzeugt werden. Diese werden von `copy_factory_artifacts()` verwaltet.

```mermaid
sequenceDiagram
    participant BV as build_variant()
    participant CAF as copy_factory_artifacts()
    participant FAD as Factory/installer/ESP3D-FACTORY_4or8MB/
    participant FBV as build_variant(factory_4/8mb)
    participant INST as installer/<config_name>/

    BV->>CAF: cmake_args
    CAF->>FAD: _factory_artifacts_complete()\nVerzeichnis vorhanden UND bootloader_*.bin vorhanden?
    alt Artefakte vorhanden
        CAF->>INST: bootloader_*.bin, partitions_*.bin, otadata_*.bin kopieren
        CAF->>INST: FACTORY-Einträge an installer_history.log anhängen
    else Fehlendes oder leeres Verzeichnis
        CAF->>FBV: _build_missing_factory()
        FBV-->>FAD: Artefakte erstellen
        CAF->>INST: Artefakte kopieren
    end
```

**Vollständigkeitsprüfung**: `_factory_artifacts_complete()` prüft, dass sich in dem Verzeichnis mindestens eine `bootloader_*.bin` befindet. Das CMake-`file(MAKE_DIRECTORY)` kann bei einem fehlgeschlagenen Factory-Build ein leeres Verzeichnis hinterlassen — die bloße Existenz des Verzeichnisses ist nicht ausreichend.

Die `size_report.txt` des Factory-Installers wird **nicht** kopiert, um den Größenbericht der regulären Variante nicht zu überschreiben.

> Details zur Factory-App selbst finden Sie in [pibot_pendant_v1_0_factory_app.md](pibot_pendant_v1_0_factory_app.md).  
> Die benutzerdefinierten Bootloader-Hooks sind in [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md) beschrieben.

---

## 6. Struktur der Installer-Ausgabe

Nach einem erfolgreichen Build der regulären Variante ist das Installer-Verzeichnis für das Flashen in sich geschlossen:

```
installer/
└── ESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc/
    ├── bootloader_8MB.bin                                ← FACTORY
    ├── partitions_8MB.bin                                ← FACTORY
    ├── otadata_initial_8MB.bin                           ← FACTORY
    ├── ESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc.bin  ← FIRMWARE — main app
    ├── ESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc.elf  ← FIRMWARE — debug symbols
    ├── ui_resources_8mb_wifi_fluidnc.bin                 ← FIRMWARE — UI partition image
    ├── ESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc.json ← flash map (addresses + files)
    ├── installer_history.log                             ← timestamped audit log
    ├── size_report.txt                                   ← ROM/RAM usage summary
    └── ui_resources_kit/
        ├── README.md                                     ← end-user customisation guide
        ├── build_ui_resources_from_manifest.py           ← standalone builder script
        ├── ui_resources_manifest_8mb_wifi_fluidnc.json   ← source file list + offsets
        └── res_320_240/                                  ← default PNG/font sources
```

`installer_history.log` markiert bei jedem Build-Lauf jede Datei als `FACTORY` oder `FIRMWARE` und erzeugt so ein mit Zeitstempeln versehenes Audit-Protokoll, das bei der Diagnose teilweiser oder abweichender Builds hilfreich ist.

```mermaid
graph LR
    FA["Factory/installer/\nESP3D-FACTORY_8MB/"]
    BD["build/8mb_wifi_fluidnc/\nidf.py-Ausgabe"]
    GR["generate_resources.py\nui_resources-Binärdatei"]
    PKG["package_user_resources_kit.py\nui_resources_kit/"]
    FM["flash_mgr.py\nFlash-Map-JSON"]

    FA -->|"copy_factory_artifacts"| INST
    BD -->|"cmake postbuild"| INST
    GR -->|"_copy_ui_resources_bin"| INST
    PKG -->|"_package_user_resources_kit"| INST
    FM -->|"generate_flash_map"| INST

    INST["installer/\nESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc/"]
```

---

## 7. Referenz zum Partitionslayout

Beide Layouts verwenden einen eigenen Bootloader, der `CONFIG_PARTITION_TABLE_OFFSET=0xC000` erfordert (44-KB-Bootloader, gegenüber dem ESP-IDF-Standard von 32 KB). Die Partition `ui_resources` (benutzerdefinierter Subtyp `0x42`) ist die Ablage für UI-Ressourcen — siehe [ui_resources/development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md).

### 4-MB-Layout — einzelner OTA-Slot

| Partition | Typ | Offset | Größe | Hinweise |
|-----------|-----|--------|-------|----------|
| `nvs` | data/nvs | `0xD000` | 12 KB | NVS-basierte Einstellungen (`ESP3DSettings`) |
| `otadata` | data/ota | `0x10000` | 8 KB | Auswahl des OTA-Slots |
| `app0` | app/ota_0 | `0x20000` | 2.560 KB | Einzelner App-Slot — OTA überschreibt an Ort und Stelle |
| `ui_resources` | data/`0x42` | `0x2A0000` | 256 KB | UI-Symbole, Schriftarten, Designfarben, Sprachpakete, Töne |
| `flashfs` | data/spiffs | `0x2E0000` | 768 KB | Benutzerdateispeicher für LittleFS |
| *(factory)* | app/factory | `0x3A0000` | 384 KB | In der CSV auskommentiert; das Factory-Image wird dort geflasht |

### 8-MB-Layout — duales OTA (A/B)

| Partition | Typ | Offset | Größe | Hinweise |
|-----------|-----|--------|-------|----------|
| `nvs` | data/nvs | `0xD000` | 12 KB | NVS-basierte Einstellungen |
| `otadata` | data/ota | `0x10000` | 8 KB | Auswahl des OTA-Slots |
| `app0` | app/ota_0 | `0x20000` | 3.072 KB | OTA-Slot A |
| `app1` | app/ota_1 | `0x320000` | 3.072 KB | OTA-Slot B |
| `ui_resources` | data/`0x42` | `0x620000` | 256 KB | UI-Symbole, Schriftarten, Designfarben, Sprachpakete, Töne |
| `flashfs` | data/spiffs | `0x660000` | 1.152 KB | Benutzerdateispeicher für LittleFS |
| *(factory)* | app/factory | `0x780000` | 512 KB | In der CSV auskommentiert; das Factory-Image wird dort geflasht |

> **4 MB vs 8 MB**: Das 4-MB-Layout hat einen einzelnen App-Slot — OTA überschreibt ihn an Ort und Stelle. Das 8-MB-Layout ergänzt einen vollständigen `app1`-Slot für echtes atomares A/B-OTA. Beide verwenden 256 KB für `ui_resources` (Layout am 2026-10-21 neu gestaltet; ein vollständiges `ui_resources` wird erwartet, da die Schrift-Slots den freien Raum aufnehmen). Die Zeile der Factory-Partition ist in beiden CSV-Dateien auskommentiert: die Factory-App liegt am Ende des Flash-Speichers, außerhalb der Tabelle.

## a14 Build-Änderungen

- Der Name des Installationsverzeichnisses stammt aus CMake (`cmake/build_config_name.cmake`, das die Log-Stufe `_LOG_<LEVEL>` anhängt): `installer_config_name(cmake_args, build_dir)` liest `<build_dir>/build_config_name.txt` und greift vor jedem Konfigurieren auf `build_config_name()` zurück.
- `build_config_name()` (ohne Log-Suffix) wird an `generate_resources.py` als `--build-name` übergeben (Build-Trailer, siehe [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)); `copy_factory_artifacts(cmake_args, build_dir)` verwendet den CMake-Installernamen.

---

## 8. Konstanten der Board-Konfiguration

Definiert in `common.py` und `board_config.cmake`:

| Konstante | Wert | Wo gesetzt |
|----------|------|-----------|
| `EXPECTED_IDF_TARGET` | `esp32` | `common.py` |
| `RESOLUTION` | `res_320_240` | `common.py` → `board_config.cmake` |
| `IDF_PATH` Standard | `C:\Users\luc\esp\v5.4.3\esp-idf` | `common.py` (Überschreibung über die Umgebungsvariable `IDF_PATH`) |
| `TFT_TARGET` | `ESP32_PIBOT_CNC_PENDANT_V1` | `board_config.cmake` |
| `DEFAULT_ORIENTATION` | `PORTRAIT` | `board_config.cmake` |
| `DYNAMIC_ROTATION_FEATURE` | `OFF` | `board_config.cmake` |
| `FIXED_UI` | `ON` | `board_config.cmake` |
| `HARDWARE_BUTTONS` | `ON` | `board_config.cmake` |
| `HARDWARE_ENCODER` | `ON` | `board_config.cmake` |
| `HARDWARE_SWITCH` | `ON` | `board_config.cmake` |
| `HARDWARE_POTENTIOMETER` | `ON` | `board_config.cmake` |
| `TFT_BRIGHTNESS_CONTROL` | `ON` | `board_config.cmake` |
| `SHOW_MENU_FACTORY` | `OFF` | `board_config.cmake` |
| `ESP3D_HOSTNAME` | `PIBOT-CNC-PENDANT` | `board_config.cmake` |
| `ESP3D_FALLBACK_MODE` | `1` (bei Fehler im WiFi STA bleiben) | `board_config.cmake` |
| Flash-Chip | `esp32`, `dio`, `80 MHz` | `flash_params.json` |

**Warum `FIXED_UI=ON`?**  
Die physischen Tasten, der Encoder, der Wahlschalter und der Potentiometer sind an feste Positionen im Gehäuse der Leiterplatte verdrahtet. Anders als bei reinen Touch-Boards, auf denen das UI-Layout frei gedreht werden kann, müssen die virtuellen Bedienelemente auf dem Bildschirm die Positionen der physischen Bedienelemente widerspiegeln; daher ist das Ändern der Ausrichtung zur Laufzeit deaktiviert.

**Warum `SHOW_MENU_FACTORY=OFF`?**  
Der Factory-Modus ist über den Befehl `[ESP400]FACTORY` und durch langes Halten der physischen Boot-Taste erreichbar. Der Eintrag im Menü Settings auf dem Bildschirm, auf den andere Boards angewiesen sind, ist hier überflüssig und wird ausgeblendet.

**Warum `ESP3D_FALLBACK_MODE=1`?**  
Wenn eine WiFi-STA-Verbindung fehlschlägt, bleibt das Board im Modus `wifi_sta`, anstatt in den AP-Modus zurückzufallen. Auf diese Weise kann der Benutzer die Verbindung manuell über die Ansicht für den Verbindungsstatus wiederherstellen — angemessen für ein Handbediengerät, das sich immer im Reichweitbereich des eigenen Netzwerks der Maschine befindet.

---

## 9. Tool-Integration

### 9.1 `generate_resources.py`

Wird **vor** `idf.py build` aufgerufen, damit die Binärdatei der Partition `ui_resources` und der Header `esp3d_ui_offsets.h` verfügbar sind, wenn die Firmware kompiliert wird. Dies stellt sicher, dass die Offset-Konstanten der kompilierten Firmware immer zur geflashten Partition passen.

```bash
generate_resources.py
  --variant       8mb_wifi_fluidnc
  --resolution    res_320_240
  --partition-csv boards/pibot_pendant_v1_0/partitions_8mb.csv
  --out           build/8mb_wifi_fluidnc/
  [--board-resources  boards/pibot_pendant_v1_0/resources/]  # only when dir exists
```

Das Flag `--board-resources` legt boardspezifische Überschreibungen (markenbezogenes PiBot-Bootlogo, eines pro Firmware-Ziel) über die gemeinsamen Standardwerte aus `resources/`. Siehe [ui_resources/development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) für den Überschreibungsmechanismus.

### 9.2 `package_user_resources_kit.py`

Erstellt ein eigenständiges Kit, mit dem Endbenutzer ohne das Klonen des vollständigen Repositorys Symbole, Schriftarten oder Designfarben anpassen und die `ui_resources`-Partition über die SD-Karte neu erstellen können.

```bash
package_user_resources_kit.py
  --variant   8mb_wifi_fluidnc
  --manifest  build/8mb_wifi_fluidnc/ui_resources_manifest_8mb_wifi_fluidnc.json
  --out       installer/ESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc/ui_resources_kit/
```

Ein Fehler ist **nicht kritisch** — der Build protokolliert `WARN` und fährt fort.

### 9.3 `flash_mgr.py`

Erzeugt `<config_name>.json`, das die vollständige Flash-Map (Adressen + Dateipfade der Binärdateien) beschreibt. Diese Datei wird vom Web-Installer und von `flash_mgr.py --flash` verwendet.

```bash
flash_mgr.py
  --variant-dir  installer/ESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc/
  --generate
  --flash-params boards/pibot_pendant_v1_0/flash_params.json
```

### 9.4 `build_mgr.py`

Der Build-Manager auf Repository-Ebene (`tools/build_scripts/build_mgr.py`) findet dieses Modul automatisch, indem er `boards/*/build_scripts/variants.py` durchsucht, und delegiert Builds einzelner Varianten an `build_one.py`. `build_mgr.py` für Stapelarbeiten mit mehreren Varianten oder mehreren Boards verwenden; `build_one.py` für die gezielte Bearbeitung einer einzelnen Variante.

---

## 10. Verwendungsreferenz

### Bauen einer einzelnen Variante

```bash
# Activate the ESP-IDF environment first
. $IDF_PATH/export.sh           # Linux/macOS
# $IDF_PATH/export.ps1          # Windows PowerShell

cd boards/pibot_pendant_v1_0/build_scripts

# Build one variant
python build_one.py 8mb_wifi_fluidnc

# Build with a fresh build directory
python build_one.py 8mb_wifi_fluidnc --clean

# Validate cmake flags only (no compilation)
python build_one.py 8mb_wifi_fluidnc --check

# List all available variants
python build_one.py
```

### Bauen über `build_mgr.py`

```bash
# Build all variants for this board
python tools/build_scripts/build_mgr.py --build_board pibot_pendant_v1_0

# Build a specific variant (board-qualified to avoid ambiguity)
python tools/build_scripts/build_mgr.py --build_variant pibot_pendant_v1_0/8mb_wifi_fluidnc

# Check all pibot variants — cmake configure only, fast
python tools/build_scripts/build_mgr.py --check_board pibot_pendant_v1_0

# Clean all pibot build + installer directories
python tools/build_scripts/build_mgr.py --clean_board pibot_pendant_v1_0

# Parallel build with 8 threads
python tools/build_scripts/build_mgr.py --build_board pibot_pendant_v1_0 --jobs=8
```

### Flashen

```bash
# Full flash via flash map (factory + firmware + ui_resources)
python tools/flash_scripts/flash_mgr.py \
  --variant-dir installer/ESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc/ \
  --port /dev/ttyUSB0

# Flash factory app only
python boards/pibot_pendant_v1_0/Factory/tools/flash_factory.py

# Flash complete image (factory + firmware) in one step
python boards/pibot_pendant_v1_0/Factory/tools/flash_all.py
```

### Entwicklungsbuild (ausführliche Protokollierung)

`--dev` hinzufügen, um das cmake-Flag `PROD_BUILD=ON` zu überspringen und die ausführliche Protokollierung in der Firmware aktiv zu lassen:

```bash
python build_one.py 8mb_serial_grblhal --dev
```

### Überschreiben des IDF-Pfads

```bash
export IDF_PATH=/opt/esp-idf-v5.4.3
python build_one.py 8mb_wifi_fluidnc
```

---

## 11. Beziehungen zwischen den Komponenten

Dieses Build-Modul liegt an der Schnittstelle mehrerer benachbarter Module. Es verwendet die Artefakte der Factory-Submodule und steuert das Kompilieren des BSP und der Haupt-Firmware.

```mermaid
graph TB
    subgraph BUILD["pibot_pendant_v1_0_build (dieses Modul)"]
        BS["build_scripts\nbuild_one.py · common.py · variants.py"]
    end

    subgraph BOARD["Board-Unterstützung"]
        BSP["pibot_pendant_v1_0_bsp\nboard_init.c · control_event.h\ncontrol_types.c · esp3d_snapshot.h\nEncoder / Tasten / Touch / Schalter / Potentiometer / LVGL-Init"]
    end

    subgraph FACTORY["Factory-Submodule"]
        FACT["pibot_pendant_v1_0_factory_app\nFactory/main\nili9341 · Touch · Tasten\nBuzzer · SD-Karte · gfx · Encoder"]
        BOOT["pibot_pendant_v1_0_bootloader\nFactory/custom_bootloader/hooks.c\nOTA-Backup · Buzzer-Töne\nErkennung physischer Tasten"]
    end

    subgraph TOOLS["Tools auf Repo-Ebene"]
        BMGR["tools/build_scripts/build_mgr.py\nOrchestrierung mehrerer Boards"]
        GENR["tools/build_scripts/generate_resources.py\nBinärdatei der UI-Partition"]
        PKGR["tools/build_scripts/package_user_resources_kit.py\nEigenständiges Benutzer-Kit"]
        FMGR["tools/flash_scripts/flash_mgr.py\nFlash-Map + Flashen"]
    end

    subgraph MAIN["Haupt-Firmware"]
        MAINF["main\nentry_point · core_application\nui_core · cnc_shared_screens\nfluidnc_screens · grbl_screens · grblhal_screens"]
    end

    BMGR -->|"--build_board / --build_variant"| BS
    BS -->|"idf.py kompiliert"| BSP
    BS -->|"idf.py kompiliert"| MAINF
    BS -->|"Variante factory_4/8mb erstellen"| FACT
    BS -->|"Variante factory_4/8mb erstellen"| BOOT
    BS -->|"ruft den Pre-Build auf"| GENR
    BS -->|"ruft den Post-Build auf"| PKGR
    BS -->|"ruft den Post-Build auf"| FMGR
    BOOT -.->|"Artefakt bootloader_*.bin"| BS
    FACT -.->|"Artefakt der Factory-App"| BS
```

### Querverweise

| Zugehöriges Modul | Dokumentation | Beziehung |
|---------------|---------------|--------------|
| `pibot_pendant_v1_0_bsp` | [pibot_pendant_v1_0_bsp.md](pibot_pendant_v1_0_bsp.md) | BSP-Komponente (Encoder, Tasten, Schalter, Potentiometer, LVGL-Init, Touch), die von diesem Build-Modul in die Firmware kompiliert wird |
| `pibot_pendant_v1_0_factory_app` | [pibot_pendant_v1_0_factory_app.md](pibot_pendant_v1_0_factory_app.md) | Factory-Test-App, die von den Varianten `factory_4mb`/`factory_8mb` erstellt wird; ihr Bootloader-Artefakt wird automatisch in die regulären Varianten eingefügt |
| `pibot_pendant_v1_0_bootloader` | [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md) | Benutzerdefinierte Bootloader-Hooks: `backup_and_erase_otadata`, Bestätigungstöne des Buzzer, Erkennung physischer Tasten beim Booten |
| `build_system` | [build_system.md](tools_build_scripts.md) | Dasselbe Drei-Datei-Muster (`build_one.py`, `common.py`, `variants.py`), das von allen Boards geteilt wird; pibot fügt eigene Schritte hinzu (Flags für physische Eingaben, Überschreibungen der Board-Ressourcen, Schutz vor automatischem Factory-Neubau) |
| `factory_tools` | [factory_tools.md](factory_tools.md) | `flash_all.py` und `flash_factory.py` in `Factory/tools/` — Flash-Skripte auf niedriger Ebene für die direkte Programmierung des Chips, ohne `flash_mgr` |
| UI-Ressourcen | [ui_resources/development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) | Partition `ui_resources` wird vor dem Build erzeugt; boardspezifische Überschreibungen in `boards/pibot_pendant_v1_0/resources/` (PiBot-Boot-Logo pro Firmware-Ziel) |
| Funktionsmatrix | [features/feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) | Dokumentiert WiFi als CNC-Transport im Vergleich zu WiFi als Fernbedienung; die WiFi-Varianten von pibot verwenden `SOCKET_CLIENT_SERVICE=ON` (CNC über TCP) |
| Speicherbeschränkungen | [guides/esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | ESP32 ohne PSRAM; daraus ergibt sich die Beschränkung auf 4 MB und nur FluidNC |
