---
title: "ESP32-S3 ZX3D50CE02S USRC 4832 — Build-Skripte"
---

# ESP32-S3 ZX3D50CE02S USRC 4832 — Build-Skripte

## Einführung

Das Modul `esp32s3_zx3d50ce02s_usrc_4832_build_scripts` stellt die auf Python basierende Schicht für die Build-Automatisierung für das **ESP32-S3 ZX3D50CE02S USRC 4832** bereit — ein 480×320-Anzeigepanel, das über den Intel-8080-Parallelbus (i80) mit einem ST7796-Controller angesteuert wird. Es befindet sich unter `boards/esp32s3_zx3d50ce02s_usrc_4832/build_scripts/`; die drei Skripte kapseln `idf.py` von ESP-IDF ein, um die komplette mehrstufige Pipeline für die Firmware-Varianten zu automatisieren: CMake-Konfiguration, Erzeugung der UI-Ressourcen-Partition, Einbetten der Factory-Artefakte, Verpacken des Installers und Erzeugung der Flash-Map.

Die Aufteilung auf drei Dateien entspricht den Build-Skripten aller anderen Boards im Repository (z. B. `esp32s3_hmi43v3`, `pibot_pendant_v1_0`, `esp32s3_8048s070c`). Die gemeinsam genutzten globalen Werkzeuge befinden sich in [`tools_build_scripts`](tools_build_scripts.md). Die begleitenden Laufzeitmodule für dieses Board sind in [`esp32s3_zx3d50ce02s_usrc_4832_bsp`](esp32s3_zx3d50ce02s_usrc_4832_bsp.md) und [`esp32s3_zx3d50ce02s_usrc_4832_factory_app`](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md) dokumentiert.

---

## Modularchitektur

```mermaid
graph TD
    A["build_one.py\nEinstiegspunkt / CLI"]
    B["common.py\nHelfer für die Build-Pipeline"]
    C["variants.py\nVariantenkatalog"]

    A -->|"importiert VARIANTS,\nFACTORY_VARIANTS"| C
    A -->|"ruft build_variant(),\ncheck_variant() auf"| B
    C -->|"make_variant_args()\nerzeugt cmake-Flag-Listen"| C
    B -->|"liest cmake_args aus der Konfiguration"| C

    B --> D["idf.py\nESP-IDF v5.4.3"]
    B --> E["generate_resources.py\nUI-Partition-Builder"]
    B --> F["package_user_resources_kit.py\nUI-Kit-Assembler"]
    B --> G["flash_mgr.py\nFlash-Map-Generator"]

    style A fill:#4a6da7,color:#fff
    style B fill:#4a6da7,color:#fff
    style C fill:#4a6da7,color:#fff
    style D fill:#5a5a5a,color:#fff
    style E fill:#5a5a5a,color:#fff
    style F fill:#5a5a5a,color:#fff
    style G fill:#5a5a5a,color:#fff
```

### Dateiverantwortlichkeiten

| Datei | Rolle | Schlüssel-Symbole |
|---|---|---|
| `build_one.py` | CLI-Einstiegspunkt — löst einen Variantennamen auf, delegiert an Hilfsfunktionen | `main()` |
| `common.py` | Zustandslose Hilfsfunktionen, die die gesamte Build-Pipeline implementieren | `build_variant()`, `check_variant()` |
| `variants.py` | Deklarativer Katalog aller gültigen Firmware-Konfigurationen für dieses Board | `VARIANTS`, `FACTORY_VARIANTS`, `make_variant_args()` |

---

## Komponentenreferenz

### `variants.py` — Variantenkatalog

#### `make_variant_args(*on_flags)`

Erzeugt eine deterministische, reproduzierbare Liste von CMake `-D`-Argumenten für eine einzelne Variante. Die Funktion beginnt bei `DEFAULT_OFF_CMAKE_ARGS` — jeder erkannte CMake-Option auf `OFF` gesetzt, abgeleitet aus der vollständigen Liste `ROOT_CMAKE_OPTIONS` — und hängt dann `-D <flag>` für jeden explizit angeforderten Eintrag in `on_flags` an.

Dieser **alle-auf-OFF-dann-selektiv-auf-ON**-Ansatz verhindert, dass veraltete Cache-Werte zwischen Varianten durchschlagen, die ein gemeinsames Build-Verzeichnis verwenden, und macht die Konfiguration jeder Variante vollständig selbstbeschreibend.

```python
# Conceptual output of make_variant_args for the wifi/FluidNC variant:
# ["-D", "ESP32_PIBOT_CNC_PENDANT_V1=OFF", "-D", "DLC32_MAX_LCD=OFF", ...,
#  "-D", "ESP32S3_ZX3D50CE02S_USRC_4832=ON", "-D", "MEMORY_8_MB=ON",
#  "-D", "TARGET_FW_FLUIDNC=ON", "-D", "WIFI_SERVICE=ON", ...]
```

`ROOT_CMAKE_OPTIONS` umfasst jeden Schalter, dem das Firmware-Buildsystem bekannt ist: Board-Auswahl, Flash-Speichergröße, PSRAM-Größe, Firmware-Ziel, Transportdienste und Feature-Flags. Jede Option, die nicht ausdrücklich auf ON gesetzt ist, wird auf OFF erzwungen.

#### `VARIANTS` — Produktions-Firmware-Katalog

| Schlüssel | Flash | Transport | Firmware | Bemerkenswerte zusätzliche Flags |
|---|---|---|---|---|
| `8mb_wifi_fluidnc` | 8 MB | WiFi (Socket Client) | FluidNC | `MDNS_SERVICE`, `LUA_INTERPRETER_SERVICE` |
| `8mb_serial_fluidnc` | 8 MB | Seriell | FluidNC | _(minimaler Funktionsumfang)_ |
| `8mb_serial_grbl` | 8 MB | Seriell | GRBL | _(minimaler Funktionsumfang)_ |
| `8mb_wifi_grblhal` | 8 MB | WiFi (Socket Client) | GrblHAL | `MDNS_SERVICE` |

Alle Produktionsvarianten aktivieren `SERIAL_SERVICE`, `TFT_UI_SERVICE`, `TFT_TOUCH_SERVICE` und `UPDATE_SERVICE`.

> **WiFi-Varianten** verwenden `SOCKET_CLIENT_SERVICE=ON` (TCP-Socket zum CNC-Controller) ohne WebUI-Stack — konsistent mit dem Modell WiFi als CNC-Transport. Die Datei `cmake/sanity_check.cmake` erzwingt die gegenseitige Ausschließlichkeit zwischen `SOCKET_CLIENT_SERVICE` und den WebUI-Diensten (`SSDP_SERVICE`, `WEBUI_SERVER`, `WS_SERVER_SERVICE`).

#### `FACTORY_VARIANTS` — Fabrik-Firmware-Katalog

| Schlüssel | Flash | Arbeitsverzeichnis |
|---|---|---|
| `factory_8mb` | 8 MB | `boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/` |

Die Fabrik-Variante verwendet ein eigenes Arbeitsverzeichnis (`Factory/`) und eine eigene Build-Basis (`Factory/build/`). Ihre Ausgabe wird unter `Factory/installer/ESP3D-FACTORY_8MB/` gesammelt und bei jedem Produktions-Build von `copy_factory_artifacts()` in die Installerverzeichnisse der Produktion eingefügt.

---

### `build_one.py` — CLI-Einstiegspunkt

#### `main()`

Bereitstellt eine minimale Kommandozeilenschnittstelle, um den Build einer einzelnen benannten Variante auszulösen. Sie führt `FACTORY_VARIANTS` und `VARIANTS` in einem Lookup-Dictionary zusammen, löst den angeforderten Namen auf und delegiert anschließend vollständig an `build_variant()` oder `check_variant()` aus `common.py`.

**Verwendung:**
```bash
python build_one.py <variant_name> [--clean] [--check]

# Examples
python build_one.py 8mb_wifi_fluidnc
python build_one.py 8mb_serial_grbl --clean
python build_one.py 8mb_wifi_grblhal --check

# List all available variants
python build_one.py
```

**Unterstützte Modi:**

| Flag | Verhalten |
|---|---|
| _(none)_ | Vollständige Pipeline — konfigurieren, Ressourcen generieren, kompilieren, paketieren |
| `--clean` | Löscht das Build-Verzeichnis und das Installer-Verzeichnis und beendet das Skript, ohne einen neuen Build zu erstellen |
| `--check` | Nur CMake `reconfigure` — validiert alle Flags, ohne zu kompilieren |

Der Exit-Code des Prozents ist der Rückgabewert der delegierten Funktion (0 = Erfolg).

---

### `common.py` — Helfer für die Build-Pipeline

#### `check_variant(config)`

Führt `idf.py reconfigure` aus (nur der CMake-Konfigurationsschritt), um zu prüfen, ob die CMake-Flags einer Variante konsistent sind und ob alle ESP-IDF-Sanity-Checks bestehen — ohne dabei Binärdateien zu erzeugen. Gibt 0 bei Erfolg zurück.

#### `build_variant(config)`

Steuert die vollständige Build-Pipeline für eine einzelne Variante. Gibt 0 bei Erfolg und einen Wert ungleich 0 bei jedem Fehler zurück.

```mermaid
flowchart TD
    START([build_variant aufgerufen])
    CLEAN{--clean-Flag?}
    CLEAN_OP["clean_build_dir()\nbuild_dir + installer_dir entfernen"]
    PREP["prepare_build_dir()\n.idf_target-Markierung schreiben\nVerzeichnis löschen, wenn falsches Ziel"]
    GENRES["generate_resources()\nui_resources_*.bin erzeugen\n+ esp3d_ui_offsets.h"]
    BUILD["run_cmake_build()\nidf.py build\nIDF_TARGET=esp32s3"]
    SIZE["_show_size_report()\nidf.py size"]
    PROD{"Produktionsvariante?\n(cwd == REPO_ROOT)"}
    FACTORY_COPY["copy_factory_artifacts()\nBootloader + Partitionen\naus Factory/installer/"]
    UI_COPY["_copy_ui_resources_bin()\n*.bin nach installer/ kopieren"]
    KIT["_package_user_resources_kit()\nui_resources_kit/ zusammenstellen"]
    LOG["_log_firmware_artifacts()\ninstaller_history.log anhängen"]
    FLASHMAP["generate_flash_map()\nflash_mgr.py --generate"]
    END([Gibt 0 zurück])
    FAIL([Gibt ungleich 0 zurück])

    START --> CLEAN
    CLEAN -->|ja| CLEAN_OP --> END
    CLEAN -->|nein| PREP --> GENRES
    GENRES -->|Fehler| FAIL
    GENRES -->|OK| BUILD
    BUILD -->|Fehler| FAIL
    BUILD -->|OK| SIZE --> PROD
    PROD -->|Fabriksvariante| END
    PROD -->|Produktionsvariante| FACTORY_COPY
    FACTORY_COPY -->|Fehler| FAIL
    FACTORY_COPY -->|ok| UI_COPY --> KIT --> LOG --> FLASHMAP --> END

    style FAIL fill:#b03030,color:#fff
    style END fill:#27863a,color:#fff
```

---

#### Details der Pipeline-Schritte

##### `prepare_build_dir(build_dir)` / `_ensure_clean_build_dir(build_dir)`

Schreibt eine Marker-Datei `.idf_target` (`esp32s3`) in das Build-Verzeichnis. Bei jedem Aufruf wird das zwischengespeicherte Ziel mit `EXPECTED_IDF_TARGET = "esp32s3"` verglichen; wurde das Verzeichnis zuvor für ein anderes Ziel verwendet, wird es automatisch geleert, bevor der Marker aktualisiert wird. Dies verhindert subtile Beschädigungen des CMake-Caches, wenn derselbe Pfad `build/` im Monorepo für mehrere Board-Ziele gemeinsam genutzt wird.

##### `generate_resources(cmake_args, build_dir)`

Ruft `tools/build_scripts/generate_resources.py` mit den folgenden Angaben auf:
- `--variant` wird auf die von `resource_variant_string()` ermittelte Ressourcen-Variantenzeichenkette gesetzt (z. B. `8mb_wifi_fluidnc`)
- `--resolution res_480_320` — feste Board-Konstante, die mit `RESOLUTION_SCREEN` in der CMake-Konfiguration des Boards übereinstimmt
- `--partition-csv partitions_8mb.csv`
- `--out <build_dir>`
- `--board-resources boards/esp32s3_zx3d50ce02s_usrc_4832/resources/` (wird nur hinzugefügt, wenn dieses Verzeichnis existiert)

Dieser Schritt wird **vor** dem Kompilieren der Firmware ausgeführt, damit `esp3d_ui_offsets.h` für den C++-Compiler verfügbar ist. Siehe [display_i80_drivers](display_i80_drivers.md) für die zugrunde liegende Display-Hardware und [factory_update_actions_sd_flash](factory_update_actions_sd_flash.md) für den Ablauf der Aktualisierung der SD-Karten-Ressourcen.

##### `run_cmake_build(cmake_args, cwd, build_dir)`

Ruft auf:
```
python idf.py -B <build_dir> <cmake_args> -D PROD_BUILD=ON build
```
wobei `IDF_TARGET=esp32s3` in die Umgebung injiziert wird. `PROD_BUILD=ON` wird hinzugefügt, sofern nicht `--dev` auf der Befehlszeile übergeben wird. Der Parallelisierungsgrad wird über `CMAKE_BUILD_PARALLEL_LEVEL` gesteuert, wenn `--jobs=N` von `build_mgr.py` weitergereicht wird (idf.py hat kein natives `-j`-Flag).

##### `copy_factory_artifacts(cmake_args)`

Kopiert bei 8-MB-Produktionsvarianten die in der Factory erstellten Binärdateien (Bootloader, Partitionstabelle, Factory-App) aus `Factory/installer/ESP3D-FACTORY_8MB/` in das Installer-Verzeichnis der Variante.

**Vollständigkeitsprüfung**: Ein leeres Installer-Verzeichnis (das CMake während seiner Konfigurationsphase mit `file(MAKE_DIRECTORY)` anlegen kann) wird wie ein fehlendes behandelt — nur ein Verzeichnis, das mindestens eine `bootloader_*.bin` enthält, gilt als vollständig. Sind die Artefakte nicht vorhanden oder unvollständig, veranlasst `_build_missing_factory()` vor dem Fortfahren einen automatischen Neuaufbau der Factory-Variante im selben Prozess.

> `size_report.txt` ist ausdrücklich vom Kopieren ausgeschlossen: Der Größenbericht der Factory-App darf den eigenen Bericht der Produktionsvariante nicht überschreiben, den `build_mgr.py` separat schreibt.

##### `_copy_ui_resources_bin(build_dir, installer_dir)`

Kopiert jede von `generate_resources()` erzeugte `ui_resources_*.bin` aus dem Build-Verzeichnis in das Installer-Verzeichnis, sodass sie beim Flashen zusammen mit der Firmware zur Verfügung steht.

##### `_package_user_resources_kit(cmake_args, build_dir, installer_dir)`

Ruft `tools/build_scripts/package_user_resources_kit.py` auf, um im Installer ein eigenständiges Verzeichnis `ui_resources_kit/` zusammenzustellen. Dieses in sich geschlossene Kit erlaubt es Endbenutzern, Symbole, Schriftarten und Designfarben anzupassen, ohne das gesamte Repository zu benötigen.

##### `generate_flash_map(config)`

Ruft `tools/flash_scripts/flash_mgr.py --generate` für das Installer-Verzeichnis auf und gibt optional `flash_params.json` aus dem Board-Stammverzeichnis an. Das resultierende JSON mit dem Flash-Layout wird von den Flash-Werkzeugen verwendet.

---

#### Unterstützende Hilfsfunktionen

| Funktion | Zweck |
|---|---|
| `build_config_name(cmake_args)` | Leitet aus den CMake-Flags den Namen des Installer-Unterverzeichnisses ab (z. B. `ESP32S3_ZX3D50CE02S_USRC_4832_8MB_wifi_fluidnc`) |
| `resource_variant_string(cmake_args)` | Leitet den `--variant`-String für `generate_resources.py` ab (z. B. `8mb_wifi_fluidnc`) |
| `installer_dir_for(config)` | Gibt den absoluten Ausgabepfad des Installers für ein Konfigurations-Dictionary zurück |
| `parse_cmake_flags(cmake_args)` | Parst `-D KEY=VAL`-Paare aus einer Liste von cmake-Argumenten in ein Dictionary `{KEY: VAL}` |
| `clean_build_dir(build_dir)` | Entfernt ein Build-Verzeichnis rekursiv und gibt aus, was entfernt wurde |
| `ensure_idf_py()` | Bricht mit einer klaren Meldung ab, wenn `idf.py` unter `IDF_PATH` nicht gefunden wird |
| `_show_size_report(build_dir, cwd)` | Führt nach einem erfolgreichen Build `idf.py size` aus, um menschenlesbare Größen der ELF-Abschnitte anzuzeigen |
| `_log_firmware_artifacts(...)` | Hängt einen mit Zeitstempel versehenen `FACTORY`-/`FIRMWARE`-Eintrag an `installer_history.log` an |
| `_build_missing_factory(source_dir)` | Baut automatisch die Factory-Variante neu auf, deren Ausgabe in `source_dir` einfließt |
| `_factory_artifacts_complete(source_dir)` | Gibt `True` nur zurück, wenn `source_dir` mindestens eine `bootloader_*.bin` enthält |

## a14 Build-Änderungen

- Der Name des Installationsverzeichnisses stammt aus CMake (`cmake/build_config_name.cmake`, das die Log-Stufe `_LOG_<LEVEL>` anhängt): `installer_config_name(cmake_args, build_dir)` liest `<build_dir>/build_config_name.txt` und greift vor jedem Konfigurieren auf `build_config_name()` zurück; `copy_factory_artifacts(cmake_args, build_dir)` verwendet es ebenfalls.
- `build_config_name()` (ohne Log-Suffix) wird an `generate_resources.py` als `--build-name` übergeben, damit ein Ressourcen-Binary zur Variante mit oder ohne Logs passt (Build-Trailer, siehe [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)).
- Neue Variante `8mb_serial_marlin` (Marlin-Vorbereitungsarbeiten, `TARGET_FW_MARLIN=ON`).
- `components/bsp/lv_conf.h` wird für LVGL 9.6 neu erzeugt (siehe [Board_Support_Packages.md](Board_Support_Packages.md)).

---

## Namenskonvention für Varianten

Alle Bezeichner — der Variantenschlüssel in `VARIANTS`, der Name des Installations-Unterverzeichnisses, die Zeichenkette der Ressourcen-Variante und der Name des Build-Verzeichnisses — folgen demselben strukturierten Muster:

```
8mb_wifi_fluidnc
│   │    └── CNC firmware:  fluidnc | grblhal | grbl
│   └──────── Transport:    wifi | serial | bt_serial | bt_ble | bt
└──────────── Flash size:   8mb
```

`build_config_name()` und `resource_variant_string()` leiten ihre Ausgabe aus denselben CMake-Flags ab und halten dadurch alle vier Bezeichner automatisch synchron.

---

## Datenfluss: Flags → Installer-Artefakte

```mermaid
flowchart LR
    subgraph variants.py
        V["VARIANTS / FACTORY_VARIANTS\n(cmake arg lists)"]
    end

    subgraph common.py
        PC["parse_cmake_flags()"]
        RVS["resource_variant_string()\n→ 8mb_wifi_fluidnc"]
        BCN["build_config_name()\n→ ESP32S3_ZX3D50CE02S_..._8MB_wifi_fluidnc"]
        GR["generate_resources.py\n(subprocess)"]
        IDF["idf.py build\n(subprocess)"]
    end

    subgraph "installer/<config_name>/"
        BOOT["bootloader_8MB.bin\n← from Factory"]
        PART["partitions_8MB.bin\n← from Factory"]
        FAC["factory_8MB.bin\n← from Factory"]
        FW["firmware.bin\n← from idf.py"]
        UI["ui_resources_*.bin\n← from generate_resources"]
        KIT["ui_resources_kit/\n← from package_user_kit"]
        MAP["flash_map.json\n← from flash_mgr"]
        LOG["installer_history.log\n← kumulative Prüfung"]
    end

    V --> PC
    PC --> RVS --> GR --> UI
    PC --> BCN
    PC --> IDF --> FW
    GR --> KIT
    BCN -.->|"names"| BOOT & PART & FAC & FW & UI & KIT & MAP & LOG
```

---

## Verzeichnisstruktur

```
boards/esp32s3_zx3d50ce02s_usrc_4832/
├── build_scripts/
│   ├── build_one.py              ← CLI entry point
│   ├── common.py                 ← Build pipeline helpers
│   └── variants.py               ← Variant catalog
├── Factory/
│   ├── build/
│   │   └── factory_8mb/          ← Factory build artifacts (idf.py output)
│   └── installer/
│       └── ESP3D-FACTORY_8MB/    ← bootloader_8MB.bin, partitions_8MB.bin,
│                                    factory_8MB.bin  (consumed by production builds)
└── resources/                    ← (optional) Board-specific UI icon/font overrides

build/                            ← Repo-root build tree (gitignored)
└── esp32s3_zx3d50ce02s_usrc_4832_8mb_wifi_fluidnc/
    ├── .idf_target               ← "esp32s3" target marker
    ├── ui_resources_*.bin
    └── ui_resources_manifest_*.json

installer/                        ← Repo-root installer packages (gitignored)
└── ESP32S3_ZX3D50CE02S_USRC_4832_8MB_wifi_fluidnc/
    ├── bootloader_8MB.bin
    ├── partitions_8MB.bin
    ├── factory_8MB.bin
    ├── firmware.bin
    ├── ui_resources_*.bin
    ├── ui_resources_kit/
    ├── flash_map.json
    └── installer_history.log
```

---

## Verwendung

### Voraussetzungen

- ESP-IDF v5.4.3 installiert; die Umgebungsvariable `IDF_PATH` zeigt darauf (Standard `C:\Users\luc\esp\v5.4.3\esp-idf`).
- Python 3.x als `python` oder `python3` verfügbar.
- Die Factory-Variante muss mindestens einmal gebaut worden sein, bevor eine Produktionsvariante gebaut wird, sonst löst `build_variant()` sie automatisch aus.

### Eine einzelne Variante bauen

```bash
cd boards/esp32s3_zx3d50ce02s_usrc_4832/build_scripts

# Full build
python build_one.py 8mb_wifi_fluidnc

# Wipe build and installer dirs, then exit (no rebuild)
python build_one.py 8mb_wifi_fluidnc --clean

# CMake configure check only — no binary output
python build_one.py 8mb_wifi_fluidnc --check

# List all available variants
python build_one.py
```

### Alle Varianten über den globalen Manager erstellen

```bash
# From repo root
python tools/build_scripts/build_mgr.py --board esp32s3_zx3d50ce02s_usrc_4832
```

### Parallele Kompilierung

Übergeben Sie `--jobs=N` (wird von `build_mgr.py` weitergeleitet), um `CMAKE_BUILD_PARALLEL_LEVEL` zu steuern:

```bash
python build_one.py 8mb_wifi_fluidnc --jobs=8
```

### EntwicklungsbUILDs (PROD_BUILD überspringen)

```bash
python build_one.py 8mb_serial_fluidnc --dev
```

---

## Beziehung zu anderen Modulen

```mermaid
graph TD
    BS["esp32s3_zx3d50ce02s_usrc_4832\nbuild_scripts\n(dieses Modul)"]

    BSP["esp32s3_zx3d50ce02s_usrc_4832_bsp\nboard_init · LVGL · i80 flush · Touch"]
    FAC["esp32s3_zx3d50ce02s_usrc_4832\nfactory_app\nFactory-Firmware"]
    TBS["tools_build_scripts\ngenerate_resources · build_mgr\npackage_user_resources_kit"]
    HIDI80["display_i80_drivers\nST7796-i80-Treiber\ndisp_st7796_i80"]

    BS -->|"löst den Firmware-Build von aus"| BSP
    BS -->|"löst den Factory-Build von aus"| FAC
    BS -->|"verwendet Skripte aus"| TBS
    BSP -->|"verwendet die Hardware-Schicht"| HIDI80

    style BS fill:#4a6da7,color:#fff
    style BSP fill:#2c7a4b,color:#fff
    style FAC fill:#2c7a4b,color:#fff
    style TBS fill:#7a5c2c,color:#fff
    style HIDI80 fill:#7a2c2c,color:#fff
```

- **[`esp32s3_zx3d50ce02s_usrc_4832_bsp`](esp32s3_zx3d50ce02s_usrc_4832_bsp.md)**: Das Board Support Package, das von den Produktionsvarianten kompiliert wird. Es stellt `board_init()`, die LVGL-Integration, den Callback für den i80-Flush-bereit-Zustand (`i80_flush_ready_cb`) und die Initialisierung des Touch-Controllers (`init_touch_controller`) bereit.

- **[`esp32s3_zx3d50ce02s_usrc_4832_factory_app`](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md)**: Die Factory-Firmware, die von `FACTORY_VARIANTS` kompiliert wird. Ihre Installer-Ausgabe (`ESP3D-FACTORY_8MB/`) wird bei jedem Produktionsbuild von `copy_factory_artifacts()` verwendet.

- **[`tools_build_scripts`](tools_build_scripts.md)** *(Geschwistermodul)*: Beherbergt `generate_resources.py`, `package_user_resources_kit.py`, `build_mgr.py` und die Flash-Tools, die `common.py` als Subprozesse aufruft. Andere Board-Build-Skripte (z. B. [`esp32s3_hmi43v3_build_scripts`](esp32s3_hmi43v3_build_scripts.md), [`esp32s3_8048s070c_build_scripts`](esp32s3_8048s070c_build_scripts.md)) folgen dem gleichen Muster.

- **[`display_i80_drivers`](display_i80_drivers.md)**: Stellt den Hardware-Treiber `disp_st7796_i80` bereit — das entscheidende Unterscheidungsmerkmal dieses Boards gegenüber SPI-Bus-Panels (z. B. [`esp32_3248s035r`](esp32_3248s035r_build_scripts.md), das SPI ST7796 verwendet) oder RGB-Parallel-Panels (z. B. [`esp32s3_8048s043c`](esp32s3_8048s043c_build_scripts.md), das ST7262 verwendet).

---

## Wichtige Design-Entscheidungen

### Baseline mit All-OFF-Flags

`make_variant_args()` setzt jede bekannte CMake-Option auf `OFF`, bevor die angeforderte Teilmenge aktiviert wird. Jedes Varianten-Dictionary ist daher vollständig selbstbeschreibend: Das Hinzufügen oder Entfernen einer globalen Option ändert niemals stillschweigend das Verhalten einer vorhandenen Variante, und die resultierende Liste `cmake_args` ist die einzige Quelle der Wahrheit dafür, was in die Binärdatei kompiliert wird.

### Automatischer Factory-Neuaufbau

`copy_factory_artifacts()` prüft die Vollständigkeit der Artefakte vor dem Kopieren. Ein leeres Installationsverzeichnis (das CMake während seiner Konfigurationsphase mit `file(MAKE_DIRECTORY)` erstellen kann) wird als nicht vorhanden behandelt — ein Verzeichnis ohne `bootloader_*.bin` gilt als unvollständig. Fehlt der Factory-Build oder ist er nur teilweise vorhanden, wird er im laufenden Prozess neu aufgebaut, bevor der Produktionsbuild weiterläuft; dadurch sind Builds aus einem frischen Checkout und nach einem Clean vollständig selbstreparierend, ohne manuelle Schritte.

### Isolierung von `IDF_TARGET` über die Markierungsdatei `.idf_target`

Die Datei `.idf_target` in jedem Build-Verzeichnis schützt davor, einen Build für das falsche `IDF_TARGET` auszuführen. Weicht der zwischengespeicherte Wert von `esp32s3` ab, wird das Verzeichnis automatisch geleert. Das ist wichtig in einem Monorepo, das Boards für `esp32`, `esp32s3` und `esp32c3` enthält — eine Abweichung würde sonst stillschweigend eine falsche Binärdatei erzeugen.

### UI-Ressourcen werden vor dem Kompilieren der Firmware erzeugt

`generate_resources()` läuft vor `run_cmake_build()`. Dadurch existiert `esp3d_ui_offsets.h` (mit den Offsets der Flash-Partition für die UI-Ressourcendaten), bevor der C++-Compiler eine Quelldatei verarbeitet, die sie einbindet; so werden Fehler wegen nicht gefundener Header bei neuen Builds vermieden.

### Ausschluss von `size_report.txt` beim Kopieren der Factory-Artefakte

Wenn `copy_factory_artifacts()` aus dem Factory-Installationsverzeichnis kopiert, überspringt es ausdrücklich `size_report.txt`. Der Größenbericht der Factory-App darf den Bericht der Produktionsvariante nicht überschreiben, den `build_mgr.py` separat nach Abschluss des Hauptbuilds schreibt.

### Eigenständiges Build-Verzeichnis pro Variante

Jede Variante erhält ihr eigenes Build-Verzeichnis (z. B. `build/esp32s3_zx3d50ce02s_usrc_4832_8mb_wifi_fluidnc/`). Dadurch können alle Varianten koexistieren und unabhängig voneinander neu gebaut werden, ohne CMake-Cache-Konflikte — auf Kosten eines zusätzlichen Speicherplatzes im Vergleich zu einem gemeinsamen Build-Verzeichnis.
