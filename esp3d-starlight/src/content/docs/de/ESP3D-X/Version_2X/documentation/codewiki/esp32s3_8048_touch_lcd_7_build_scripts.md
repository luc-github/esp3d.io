---
title: "esp32s3_8048_touch_lcd_7_build_scripts"
---

# esp32s3_8048_touch_lcd_7_build_scripts

Build-Automatisierungsskripte für das Board **ESP32-S3 8048 Touch LCD 7**. Dieses Modul ist der einzige Einstiegspunkt, um flashbare Firmware-Artefakte für dieses Board zu erstellen: Es konfiguriert die CMake-Feature-Flags, generiert die Partition für UI-Ressourcen, ruft ESP-IDF auf, kopiert die Bootloader-Artefakte für die Werksversion und erstellt das endgültige Installationsverzeichnis — alles mit einem einzigen Python-Befehl.

---

## Modulübersicht

```
boards/esp32s3_8048_touch_lcd_7/build_scripts/
├── variants.py     # Variant definitions: cmake flags, build/output paths
├── common.py       # Build orchestration, helper functions
└── build_one.py    # CLI entry point — build or check a single variant by name
```

Dieses Modul ist eines von vielen Board-Build-Skript-Modulen mit identischem Muster im Repository. Seine Geschwistermodule (`esp32s3_8048s043c_build_scripts`, `esp32s3_8048s050c_build_scripts` usw.) folgen exakt demselben Drei-Datei-Layout. Das übergeordnete Modul [`tools_build_scripts`](Build_and_Development_Tools.md) (`tools/build_scripts/build_mgr.py`) steuert alle Boards gemeinsam, wenn die gesamte Firmware-Matrix gebaut wird.

---

## Architektur

### Komponentendiagramm

```mermaid
graph TD
    subgraph esp32s3_8048_touch_lcd_7_build_scripts
        V[variants.py\nmake_variant_args\nVARIANTS / FACTORY_VARIANTS]
        C[common.py\nbuild_variant\ncheck_variant\n+ helpers]
        BO[build_one.py\nmain]
    end

    BO -->|imports| V
    BO -->|imports| C
    C  -->|imports| V

    subgraph External_Tools
        BMgr[tools/build_scripts/build_mgr.py]
        GR[tools/build_scripts/generate_resources.py]
        PK[tools/build_scripts/package_user_resources_kit.py]
        FM[tools/flash_scripts/flash_mgr.py]
        IDF[idf.py - ESP-IDF v5.x]
    end

    BMgr -->|subprocess: build_one.py| BO
    C    -->|subprocess| GR
    C    -->|subprocess| PK
    C    -->|subprocess| FM
    C    -->|subprocess| IDF

    subgraph Inputs
        BCMAKE[board_config.cmake\npartitions_8mb.csv]
        FINSTALLER[Factory/installer/\nESP3D-FACTORY_8MB/]
        BRESOURCES[boards/esp32s3_8048_touch_lcd_7/\nresources/ - optional]
    end

    V -->|Pfade| BCMAKE
    C -->|liest| FINSTALLER
    C -->|liest| BRESOURCES

    subgraph Outputs
        BUILDDIR[build/esp32s3_8048_touch_lcd_7_variant/\nfirmware.bin + .elf]
        INSTALLER[installer/CONFIG_NAME/\n  bootloader_8MB.bin\n  partitions_8MB.bin\n  firmware.bin\n  ui_resources_8MB_x.bin\n  flash_map.json\n  installer_history.log\n  ui_resources_kit/]
    end

    C --> BUILDDIR
    C --> INSTALLER
```

### Build-Pipeline (`build_variant`)

```mermaid
flowchart TD
    START([build_variant aufgerufen]) --> CLEAN{--clean-Flag?}
    CLEAN -->|ja| WIPE[rm build_dir\nrm installer_dir]
    WIPE --> EXIT0([return 0])

    CLEAN -->|nein| PREP[prepare_build_dir\nerstellen + schreiben der .idf_target-Markierung]
    PREP --> GENRES[generate_resources\nui_resources_8MB_x.bin\nesp3d_ui_offsets.h\nesp3d_theme_palettes.h]
    GENRES -->|Fehler| FAILRES([FEHLGESCHLAGEN])
    GENRES -->|Erfolg| BUILD[run_cmake_build\nidf.py -B build_dir build]
    BUILD -->|Fehler| FAILBUILD([FEHLGESCHLAGEN])
    BUILD -->|Erfolg| SIZE[_show_size_report\nidf.py size]

    SIZE --> FACTCHECK{cwd == REPO_ROOT?\nfirmware variant?}
    FACTCHECK -->|nein - Factory-Build| DONE([OK])

    FACTCHECK -->|ja - Firmware-Build| COPYF[copy_factory_artifacts\nbootloader + partitions\nfrom Factory/installer/]
    COPYF -->|fehlt - automatischer Neuaufbau| AUTOBUILD[_build_missing_factory\nbuild factory_8mb first]
    AUTOBUILD --> COPYF
    COPYF -->|Fehler| FAILFACT([FEHLGESCHLAGEN])
    COPYF -->|Erfolg| COPYUI[_copy_ui_resources_bin\nui_resources_8MB_x.bin in den Installer/]
    COPYUI --> KITPKG[_package_user_resources_kit\nStandalone-SD-Update-Kit zusammenstellen]
    KITPKG --> LOG[_log_firmware_artifacts\ninstaller_history.log]
    LOG --> FMAP[generate_flash_map\nflash_map.json über flash_mgr.py]
    FMAP --> DONE2([OK])
```

---

## Dateien

### `variants.py` — Variantendefinitionen

Deklaration aller buildbaren Konfigurationen für dieses Board. Zwei Wörterbücher werden exportiert:

- **`VARIANTS`** — reguläre Firmware-Varianten (werden in die Hauptanwendungspartition geflasht)
- **`FACTORY_VARIANTS`** — Firmware-Varianten für den Fabriktest (eigenes ESP-IDF-Projekt unter `Factory/`)

#### `make_variant_args(*on_flags)`

Die zentrale Hilfsfunktion, die eine CMake-Argumentliste erstellt. Zuerst wird **jede** bekannte CMake-Option auf `OFF` gesetzt (mit `ROOT_CMAKE_OPTIONS`), danach werden nur die als Argumente übergebenen Flags aktiviert. Dieses "deny-all, allow-list"-Muster stellt sicher, dass veraltete CMake-Cache-Werte aus einem vorherigen Build nicht in die neue Konfiguration durchschlagen.

```python
# Internally builds DEFAULT_OFF_CMAKE_ARGS = ["-D", "OPT1=OFF", "-D", "OPT2=OFF", ...]
# Then for each on_flag: extends with ["-D", "FLAG=ON"]
def make_variant_args(*on_flags):
    args = DEFAULT_OFF_CMAKE_ARGS.copy()
    for flag in on_flags:
        args.extend(["-D", flag])
    return args
```

#### Pfadkonstanten

| Konstante | Aufgelöster Wert |
|---|---|
| `SCRIPT_DIR` | `boards/esp32s3_8048_touch_lcd_7/build_scripts/` |
| `BOARD_ROOT` | `boards/esp32s3_8048_touch_lcd_7/` |
| `REPO_ROOT` | Repository-Wurzelverzeichnis |
| `FACTORY_DIR` | `boards/esp32s3_8048_touch_lcd_7/Factory/` |
| `BUILD_BASE` | `<REPO_ROOT>/build/` |
| `FACTORY_BUILD_BASE` | `<FACTORY_DIR>/build/` |

#### Definierte Varianten

##### Firmware-Varianten (`VARIANTS`)

| Schlüssel | Flash | CNC-Transport | Firmware-Ziel | Zusätzliche Funktionen |
|---|---|---|---|---|
| `8mb_wifi_fluidnc` | 8 MB | WiFi (Socket-Client TCP) | FluidNC | MDNS, Lua-Interpreter |
| `8mb_serial_fluidnc` | 8 MB | UART seriell | FluidNC | — |
| `8mb_serial_grbl` | 8 MB | UART seriell | GRBL | — |
| `8mb_wifi_grblhal` | 8 MB | WiFi (Socket-Client TCP) | grblHAL | MDNS |

Alle Firmware-Varianten enthalten: `SERIAL_SERVICE`, `TFT_UI_SERVICE`, `TFT_TOUCH_SERVICE`, `UPDATE_SERVICE`.

> **Einschränkung für WiFi + Socket-Client:** Wenn `SOCKET_CLIENT_SERVICE=ON`, verbietet `cmake/sanity_check.cmake`, dass `WEBUI_SERVER`, `SSDP_SERVICE`, `WS_SERVER_SERVICE` und `WS_CLIENT_SERVICE` gleichzeitig aktiviert sind. Siehe [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) für die vollständige Kompatibilitätsmatrix.

##### Factory-Varianten (`FACTORY_VARIANTS`)

| Schlüssel | Flash | Zweck |
|---|---|---|
| `factory_8mb` | 8 MB | Werks-Test + Firmware zur OTA-Wiederherstellung |

Die Factory-Variante verwendet `FACTORY_DIR` als ihr Arbeitsverzeichnis (ein separates ESP-IDF-Projekt). Ihre Ausgaben landen in `Factory/installer/ESP3D-FACTORY_8MB/` und werden während `build_variant` automatisch in jedes reguläre Firmware-Installer-Verzeichnis kopiert. Siehe [`esp32s3_8048_touch_lcd_7_factory`](esp32s3_8048_touch_lcd_7_factory.md) für Details zur Factory-Anwendung selbst.

#### CMake-Optionkategorien (`ROOT_CMAKE_OPTIONS`)

Alle hier aufgeführten Optionen werden auf `OFF` erzwungen, sofern sie nicht ausdrücklich in einer Variantendefinition aktiviert werden:

| Kategorie | Optionen |
|---|---|
| Boardauswahl | `ESP32S3_8048_TOUCH_LCD_7`, `ESP32_PIBOT_CNC_PENDANT_V1` und alle anderen 14 Board-Ziele |
| Flash-Speicher | `MEMORY_4_MB`, `MEMORY_8_MB`, `MEMORY_16_MB` |
| PSRAM | `PSRAM_NONE`, `PSRAM_2_MB`, `PSRAM_4_MB`, `PSRAM_8_MB` |
| Firmware-Ziel | `TARGET_FW_FLUIDNC`, `TARGET_FW_GRBLHAL`, `TARGET_FW_GRBL`, `TARGET_FW_SMOOTHIEWARE`, `TARGET_FW_REPETIER`, `TARGET_FW_MARLIN`, `TARGET_FW_NONE` |
| Transportwege | `SERIAL_SERVICE`, `UART_EXT_SERVICE`, `USB_SERIAL_SERVICE`, `WIFI_SERVICE`, `BT_SERVICE`, `BT_SERIAL_SERVICE`, `BT_BLE_SERVICE` |
| UI / Hardware | `TFT_UI_SERVICE`, `TFT_TOUCH_SERVICE`, `SD_CARD_SERVICE`, `BUZZER_SERVICE`, `CAMERA_SERVICE` |
| Netzwerkdienste | `MDNS_SERVICE`, `SSDP_SERVICE`, `WEBUI_SERVER`, `WEB_SERVICES`, `HTTPS_SERVICE`, `WEBDAV_SERVICES`, `WS_SERVER_SERVICE`, `WS_CLIENT_SERVICE`, `SOCKET_SERVER_SERVICE`, `SOCKET_CLIENT_SERVICE` |
| Verschiedenes | `ESP3D_AUTHENTICATION`, `DISABLE_SERIAL_AUTHENTICATION`, `LUA_INTERPRETER_SERVICE`, `TIME_SERVICE`, `NOTIFICATIONS_SERVICE`, `UPDATE_SERVICE`, `USE_FAT_INSTEAD_OF_LITTLEFS` |

---

### `common.py` — Build-Orchestrierung

Enthält die gesamte wiederverwendbare Build-Logik. Die beiden wichtigsten öffentlichen Funktionen sind `build_variant` und `check_variant`; alles andere ist ein interner Helfer.

#### `build_variant(config)`

Vollständige Build-Pipeline für ein einzelnes Variant-Konfigurationsdict.

**Struktur des Konfigurationsdicts:**

| Schlüssel | Typ | Beschreibung |
|---|---|---|
| `name` | `str` | Für Menschen lesbarer Variantename, der in der Log-Ausgabe verwendet wird |
| `cmake` | `list[str]` | CMake-Argumente, die von `make_variant_args()` erzeugt werden |
| `cwd` | `str` | Arbeitsverzeichnis für `idf.py`: `REPO_ROOT` für Firmware, `FACTORY_DIR` für Factory |
| `build_dir` | `str` | Eigenes Ausgabeverzeichnis für kompilierte Artefakte |

**In dieser Reihenfolge ausgeführte Schritte:**

1. **Modus `--clean`** — Löscht `build_dir`, alle veralteten cmake-Artefakte im übergeordneten Verzeichnis (`CMakeCache.txt`) und `installer_dir`. Kehrt sofort mit dem Exit-Code 0 zurück.

2. **`prepare_build_dir`** — Erstellt `build_dir` und schreibt eine Marker-Datei `.idf_target` (`esp32s3`). Wenn das Verzeichnis zuvor einen Build für ein anderes IDF-Ziel enthielt, wird das gesamte Verzeichnis zuerst geleert, um eine Kontamination zwischen den Zielen zu verhindern.

3. **`generate_resources`** — Ruft `tools/build_scripts/generate_resources.py` auf, um das Partition-Binary `ui_resources_*.bin`, `esp3d_ui_offsets.h`, `esp3d_theme_palettes.h` und `esp3d_lang_packs.h` zu erzeugen. Der Variant-String (z. B. `8mb_wifi_fluidnc`) und die Partition-CSV (`partitions_8mb.csv`) werden automatisch aus den cmake-Flags abgeleitet. Boardspezifische UI-Überschreibungen aus `boards/esp32s3_8048_touch_lcd_7/resources/` werden übergeben, wenn dieses Verzeichnis existiert.

4. **`run_cmake_build`** — Führt `idf.py -B <build_dir> <cmake_args> [-D PROD_BUILD=ON] build` mit `IDF_TARGET=esp32s3` aus. Im Produktionsmodus (ohne `--dev`-Flag) werden alle Entwicklungswerkzeuge über `PROD_BUILD=ON` deaktiviert. Optional wird `CMAKE_BUILD_PARALLEL_LEVEL` aus einem `--jobs=N`-Argument gesetzt, das von `build_mgr.py` weitergereicht wird.

5. **`_show_size_report`** — Führt `idf.py size` aus, um nach einem erfolgreichen Kompilieren eine für Menschen lesbare Speicherübersicht zu erstellen.

6. **Factory-Artefakte** (nur Firmware-Varianten, bei denen `cwd == REPO_ROOT` gilt):
   - `copy_factory_artifacts` kopiert `bootloader_8MB.bin`, die Partitionstabelle und die Factory-App-Binaries aus `Factory/installer/ESP3D-FACTORY_8MB/` in das Installer-Verzeichnis.
   - `_factory_artifacts_complete` prüft, ob das Quellverzeichnis existiert **und** eine Datei `bootloader_*.bin` enthält — ein leeres Verzeichnis (das beim cmake-Configure-Lauf von `file(MAKE_DIRECTORY)` erstellt wurde) wird als unvollständig behandelt.
   - Sind die Artefakte nicht vorhanden, baut `_build_missing_factory` automatisch die Variante `factory_8mb`, bevor der Kopiervorgang erneut versucht wird.

7. **`_copy_ui_resources_bin`** — Kopiert die in Schritt 3 erzeugte Datei `ui_resources_*.bin` aus `build_dir` in das Installer-Verzeichnis.

8. **`_package_user_resources_kit`** — Ruft `tools/build_scripts/package_user_resources_kit.py` auf, um ein eigenständiges Kit unter `installer/<config>/ui_resources_kit/` zusammenzustellen. Dieses in sich geschlossene Kit erlaubt es Endbenutzern, Bilder, Schriftarten und Designfarben über die SD-Karte anzupassen, ohne das gesamte Repository klonen zu müssen. Siehe [`docs/ui_resources/development.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md).

9. **`_log_firmware_artifacts`** — Hängt einen mit Zeitstempel versehenen Eintrag an `installer_history.log` an und kennzeichnet jede Datei als `FACTORY` (aus dem Factory-Build) oder `FIRMWARE` (aus diesem Build).

10. **`generate_flash_map`** — Ruft `tools/flash_scripts/flash_mgr.py --generate` auf, um aus `flash_params.json` die Datei `flash_map.json` zu erzeugen, die dem Flash-Tool eine vollständige Adresskarte für das Installer-Verzeichnis bereitstellt.

#### `check_variant(config)`

Validiert eine Konfiguration ohne Kompilierung. Führt nur `idf.py reconfigure` aus (cmake-Configure-Phase + `cmake/sanity_check.cmake`). Wird von den Befehlen `build_mgr.py --check_*` verwendet, um die gesamte Variantmatrix schnell zu validieren, ohne auf einen Kompilierungslauf zu warten.

#### Wichtige interne Helfer

| Funktion | Zweck |
|---|---|
| `parse_cmake_flags(cmake_args)` | Parst `["-D", "KEY=VAL", ...]` zu einem `{KEY: VAL}`-Dict für die programmatische Auswertung |
| `build_config_name(cmake_args)` | Leitet den Namen des Installer-Unterverzeichnisses aus den Flags ab, z. B. `ESP32S3_8048_TOUCH_LCD_7_8MB_wifi_fluidnc` |
| `resource_variant_string(cmake_args)` | Leitet den `generate_resources.py --variant`-String ab, z. B. `8mb_wifi_fluidnc`; gibt `None` für nicht erkannte Kombinationen zurück |
| `installer_dir_for(config)` | Gibt den absoluten Pfad `installer/<subdir>` zurück (die Formel unterscheidet sich zwischen Factory- und Firmware-Varianten) |
| `_factory_artifacts_complete(source_dir)` | Gibt `True` nur zurück, wenn `source_dir` existiert und eine Datei `bootloader_*.bin` enthält |
| `_build_missing_factory(source_dir)` | Ordnet `source_dir` über den Installer-Pfad einer Factory-Variante zu und ruft `build_variant` dafür auf |
| `prepare_build_dir(build_dir)` | Erstellt das Verzeichnis + schreibt den `.idf_target`-Marker; leert das Verzeichnis bei abweichendem Ziel |
| `run_cmake_build(cmake_args, cwd, build_dir)` | Führt `idf.py build` mit `IDF_TARGET=esp32s3` und optional `CMAKE_BUILD_PARALLEL_LEVEL` aus |
| `run_cmake_check(cmake_args, cwd, build_dir)` | Führt `idf.py reconfigure` mit `IDF_TARGET=esp32s3` aus |
| `generate_resources(cmake_args, build_dir)` | Erstellt den `generate_resources.py`-Subprozess und führt ihn aus |
| `_package_user_resources_kit(...)` | Erstellt den `package_user_resources_kit.py`-Subprozess und führt ihn aus |
| `generate_flash_map(config)` | Erstellt den Subprozess `flash_mgr.py --generate` und führt ihn aus |
| `clean_build_dir(build_dir)` | `shutil.rmtree` mit einer Log-Meldung |
| `_show_size_report(build_dir, cwd)` | Führt `idf.py size` aus |
| `_log_firmware_artifacts(...)` | Hängt die mit `FACTORY`/`FIRMWARE` gekennzeichnete Dateiliste an `installer_history.log` an |
| `_copy_ui_resources_bin(...)` | Kopiert `ui_resources_*.bin` aus dem Build- in das Installer-Verzeichnis |
| `_get_jobs_env_value()` | Parst `--jobs=N` aus `sys.argv` für `CMAKE_BUILD_PARALLEL_LEVEL` |

**Board-spezifische Konstanten:**

```python
RESOLUTION = "res_800_480"       # Must match RESOLUTION_SCREEN in board_config.cmake
EXPECTED_IDF_TARGET = "esp32s3"  # Used for .idf_target marker and IDF_TARGET env var
```

---

### `build_one.py` — CLI-Einstiegspunkt

Ein minimaler CLI-Wrapper für die direkte Verwendung durch Entwickler, der aus `variants.py` und `common.py` importiert.

#### `main()`

```
Usage: python build_one.py <variant_name> [--clean] [--check] [--dev] [--jobs=N]

Arguments:
  variant_name    Key from VARIANTS or FACTORY_VARIANTS in variants.py
  --clean         Wipe build + installer directories, do not rebuild
  --check         Run cmake reconfigure only, no compilation
  --dev           Keep dev tools enabled (no PROD_BUILD=ON)
  --jobs=N        Parallel compile jobs forwarded to cmake/ninja

No positional argument: prints all available variant names and exits.
```

`build_one.py` vereinigt sowohl `FACTORY_VARIANTS` als auch `VARIANTS` in einem Namespace, damit jeder Variantenschlüssel unabhängig vom Typ per Name angesprochen werden kann.

---

## Änderungen am a14-Build

- Der Name des Installationsverzeichnisses stammt aus CMake (`cmake/build_config_name.cmake`, das die Log-Stufe `_LOG_<LEVEL>` anhängt): `installer_config_name(cmake_args, build_dir)` liest `<build_dir>/build_config_name.txt` und greift vor jedem Configure auf `build_config_name()` zurück; `copy_factory_artifacts(cmake_args, build_dir)` verwendet es ebenfalls.
- `build_config_name()` (ohne Log-Suffix) wird an `generate_resources.py` als `--build-name` übergeben, damit ein Ressourcen-Binärprogramm zur Variante passt, mit oder ohne Logs (Build-Trailer, siehe [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)).
- Neue Variante `8mb_serial_marlin` (Marlin-Grundlage, `TARGET_FW_MARLIN=ON`).
- `components/bsp/lv_conf.h` wird für LVGL 9.6 neu erzeugt (siehe [Board_Support_Packages.md](Board_Support_Packages.md)).

---

## Datenfluss

### Auflösung der Variant-Konfiguration

```mermaid
flowchart LR
    A["Liste der CMake-Flags\nmake_variant_args(\n  ESP32S3_8048_TOUCH_LCD_7=ON\n  MEMORY_8_MB=ON\n  TARGET_FW_FLUIDNC=ON\n  WIFI_SERVICE=ON\n  SOCKET_CLIENT_SERVICE=ON\n  ...)"] --> B[parse_cmake_flags\ndict: Schlüssel zu Wert]
    B --> C1[build_config_name\nName des Installerverzeichnisses]
    B --> C2[resource_variant_string\n8mb_wifi_fluidnc]
    B --> C3[copy_factory_artifacts\nESP3D-FACTORY_8MB]
    C1 --> D[installer/\nESP32S3_8048_TOUCH_LCD_7_8MB_wifi_fluidnc/]
    C2 --> E[generate_resources.py\n--variant 8mb_wifi_fluidnc\n--resolution res_800_480\n--partition-csv partitions_8mb.csv]
    C3 --> F[Factory/installer/\nESP3D-FACTORY_8MB/]
```

### Inhalt des Installationsverzeichnisses

Nach einem erfolgreichen Firmware-Build enthält das Installationsverzeichnis:

```
installer/ESP32S3_8048_TOUCH_LCD_7_8MB_wifi_fluidnc/
├── bootloader_8MB.bin                   ← FACTORY: custom bootloader binary
├── partitions_8MB.bin                   ← FACTORY: partition table
├── factory_8MB.bin                      ← FACTORY: factory test/restore firmware
├── firmware.bin                         ← FIRMWARE: main application image
├── ui_resources_8MB_wifi_fluidnc.bin    ← FIRMWARE: UI partition (images + fonts + palettes + lang)
├── flash_map.json                       ← FIRMWARE: flash address map for flash_mgr.py
├── installer_history.log                ← audit log with FACTORY/FIRMWARE tags per file
└── ui_resources_kit/                    ← FIRMWARE: standalone SD-card customization kit
    ├── ui_resources_manifest_8MB_wifi_fluidnc.json
    ├── build_ui_resources_from_manifest.py
    ├── defaults/                        ← default PNG, font .c, theme .ini source files
    └── README.md
```

### Abhängigkeit vom Factory-Artefakt

```mermaid
sequenceDiagram
    participant BV as build_variant (Firmware)
    participant CA as copy_factory_artifacts
    participant FA as _factory_artifacts_complete
    participant FB as _build_missing_factory
    participant FAC as build_variant (factory_8mb)
    participant FDIR as Factory/installer/ESP3D-FACTORY_8MB/

    BV->>CA: copy_factory_artifacts(cmake_args)
    CA->>FA: _factory_artifacts_complete(source_dir)?
    alt bootloader_*.bin vorhanden
        FA-->>CA: True
        CA->>BV: Dateien nach installer/ kopieren
    else Verzeichnis fehlt oder ist leer
        FA-->>CA: False
        CA->>FB: _build_missing_factory(source_dir)
        FB->>FAC: build_variant(factory_8mb config)
        FAC->>FDIR: erzeugt bootloader_8MB.bin usw.
        FB-->>CA: Rückgabecode 0
        CA->>FA: _factory_artifacts_complete(source_dir)?
        FA-->>CA: True
        CA->>BV: Dateien nach installer/ kopieren
    end
```

---

## Verwendung

### Eine einzelne Variante erstellen (direkt)

```bash
cd boards/esp32s3_8048_touch_lcd_7/build_scripts

# Build the WiFi + FluidNC variant
python build_one.py 8mb_wifi_fluidnc

# Build with parallel compilation jobs
python build_one.py 8mb_serial_grbl --jobs=8

# Build in dev mode (logging and snapshot enabled)
python build_one.py 8mb_wifi_grblhal --dev

# Validate cmake configuration only — fast, no compilation
python build_one.py 8mb_wifi_fluidnc --check

# Wipe build and installer directories
python build_one.py 8mb_wifi_fluidnc --clean

# Build the factory variant
python build_one.py factory_8mb

# List all available variant names
python build_one.py
```

### Build über `build_mgr.py` (empfohlen für CI / vollständige Matrix)

```bash
cd <repo_root>

# Build all variants for this board
python tools/build_scripts/build_mgr.py --build_board esp32s3_8048_touch_lcd_7

# Build a single variant by board/name
python tools/build_scripts/build_mgr.py --build_variant esp32s3_8048_touch_lcd_7/8mb_wifi_fluidnc

# Check all board variants without compiling
python tools/build_scripts/build_mgr.py --check_board esp32s3_8048_touch_lcd_7

# Clean all build + installer directories for this board
python tools/build_scripts/build_mgr.py --clean_board esp32s3_8048_touch_lcd_7

# List all available boards and variants
python tools/build_scripts/build_mgr.py --list
```

### Voraussetzungen

| Anforderung | Details |
|---|---|
| Python 3.9+ | Für alle Skripte erforderlich |
| ESP-IDF v5.4.3 | Muss installiert sein; die Umgebungsvariable `IDF_PATH` muss darauf zeigen |
| `idf.py` verfügbar | `ensure_idf_py()` beendet sich mit einer klaren Fehlermeldung, wenn `idf.py` nicht unter `$IDF_PATH/tools/idf.py` gefunden wird |

---

## Varianten hinzufügen oder ändern

Um eine neue Firmware-Variante hinzuzufügen:

1. **`variants.py` öffnen** und einen neuen Eintrag im `VARIANTS`-Dictionary hinzufügen:

```python
"8mb_serial_grblhal": {
    "name": "8mb_serial_grblhal",
    "cmake": make_variant_args(
        "ESP32S3_8048_TOUCH_LCD_7=ON",
        "MEMORY_8_MB=ON",
        "TARGET_FW_GRBLHAL=ON",
        "SERIAL_SERVICE=ON",
        "TFT_UI_SERVICE=ON",
        "TFT_TOUCH_SERVICE=ON",
        "UPDATE_SERVICE=ON",
    ),
    "cwd": REPO_ROOT,
    "build_dir": os.path.join(BUILD_BASE, "esp32s3_8048_touch_lcd_7_8mb_serial_grblhal"),
},
```

2. **Plausibilitätsregeln prüfen** — überprüfen, ob die Flag-Kombination nicht gegen `cmake/sanity_check.cmake` verstößt (z. B. können `SOCKET_CLIENT_SERVICE` und `WEBUI_SERVER` nicht gleichzeitig vorhanden sein).

3. **Vor dem Build validieren**, um cmake-Fehler schnell zu erfassen:

```bash
python build_one.py 8mb_serial_grblhal --check
```

> **Hinweis:** `build_config_name()` und `resource_variant_string()` ermitteln die Namen automatisch aus den cmake-Flags. Änderungen an `common.py` sind nur nötig, wenn eine völlig neue Speichergröße oder Transportsorte eingeführt wird, die die vorhandene Parsing-Logik nicht verarbeitet.

---

## Beziehung zu anderen Modulen

| Modul | Beziehung |
|---|---|
| [`esp32s3_8048_touch_lcd_7_bsp`](esp32s3_8048_touch_lcd_7_bsp.md) | BSP-Komponente, die von diesen Skripten kompiliert wird; stellt `board_init`, `init_lvgl`, `lvgl_flush_cb`, `disp_on_vsync_event` sowie `bsp_accessFs`/`bsp_releaseFs` bereit |
| [`esp32s3_8048_touch_lcd_7_factory`](esp32s3_8048_touch_lcd_7_factory.md) | Factory-Firmware, die von der Variante `factory_8mb` gebaut wird; ihre Bootloader- und Partitions-Artefakte werden automatisch in jedes reguläre Firmware-Installationsverzeichnis kopiert |
| [`Build, Resource & Development Toolchain`](Build_and_Development_Tools.md) | `build_mgr.py` steuert dieses Board zusammen mit allen anderen; `generate_resources.py` und `package_user_resources_kit.py` werden während `build_variant` als Subprozesse aufgerufen |
| [`esp32s3_8048s043c`](esp32s3_8048s043c.md) | Schwester-Board mit identischer Skriptstruktur aus drei Dateien; gleiche Architektur mit RGB-Paralleldisplay und `bsp_accessFs`/`bsp_releaseFs`-Muster |
| [`esp32s3_8048s050c`](esp32s3_8048s050c.md) | Schwester-Board; gleiches Build-Muster, 5-Zoll-Display |
| [`esp32s3_8048s070c`](esp32s3_8048s070c.md) | Schwester-Board; gleiches Build-Muster, 7-Zoll-Display |
