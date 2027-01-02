---
title: "esp32s3_4827s043c_build_scripts"
---

# esp32s3_4827s043c_build_scripts

Build-Automatisierungsskripte für das **ESP32-S3 4827S043C**-Board — ein LCD-Panel mit 480×272 Pixeln und kapazitivem Touch. Dieses Modul verarbeitet die gesamte Firmware-Build-Pipeline: Zusammensetzung der CMake-Flags, Aufruf von ESP-IDF, Generierung der UI-Ressourcen, Vorbereitung der Factory-Artefakte und die Installer-Verpackung für jede unterstützte Firmware-Variante.

---

## Inhaltsverzeichnis

1. [Modulübersicht](#1-modulübersicht)
2. [Dateistruktur](#2-dateistruktur)
3. [Architekturdiagramm](#3-architekturdiagramm)
4. [Komponentenreferenz](#4-komponentenreferenz)
   - [variants.py](#41-variantspy)
   - [common.py](#42-commonpy)
   - [build_one.py](#43-build_onepy)
5. [Variantenkatalog](#5-variantenkatalog)
6. [Build-Pipeline](#6-build-pipeline)
7. [CMake-Flag-System](#7-cmake-flag-system)
8. [Layout der Installer-Ausgabe](#8-aufbau-der-installer-ausgabe)
9. [Abhängigkeitsübersicht](#9-abhängigkeitsübersicht)
10. [Verwendung](#10-verwendung)
11. [Verwandte Module](#11-verwandte-module)

---

## 1. Modulübersicht

| Eigenschaft | Wert |
|---|---|
| **Board** | ESP32-S3 4827S043C |
| **Display** | 480 × 272 px, RGB parallel, kapazitive Berührung (GT911) |
| **Auflösungskonstante** | `res_480_272` |
| **IDF-Ziel** | `esp32s3` |
| **Flash-Varianten** | nur 16 MB |
| **Unterstützte CNC-Firmwares** | FluidNC, grblHAL, GRBL |
| **Transporte** | Seriell, WiFi (Socket-Client) |
| **Factory-App** | `boards/esp32s3_4827s043c/Factory/` |

Die Skripte befinden sich in `boards/esp32s3_4827s043c/build_scripts/` und folgen dem gleichen Drei-Datei-Muster, das für alle Board-Ziele in diesem Repository verwendet wird. Sie sind der primäre Build-Einstiegspunkt für Entwickler, die auf dieses Board zielen, und werden zusätzlich programmatisch vom repositoryweiten Build-Manager (`tools/build_scripts/build_mgr.py`) aufgerufen.

> **Siehe auch:** [`esp32s3_4827s043c_bsp.md`](esp32s3_4827s043c_bsp.md) für das Board Support Package (BSP), das diese Skripte kompilieren, und [`esp32s3_4827s043c_factory.md`](esp32s3_4827s043c_factory.md) für die Factory-Anwendung, deren Artefakte hier vorbereitet werden.

---

## 2. Dateistruktur

```
boards/esp32s3_4827s043c/build_scripts/
├── variants.py      # Variant definitions and CMake flag composition
├── common.py        # Build orchestration, IDF invocation, artifact management
└── build_one.py     # CLI entry point — build or check a single named variant
```

---

## 3. Architekturdiagramm

```mermaid
graph TD
    subgraph build_scripts["boards/esp32s3_4827s043c/build_scripts/"]
        V["variants.py\n─────────────\nROOT_CMAKE_OPTIONS\nmake_variant_args()\nVARIANTS{}\nFACTORY_VARIANTS{}"]
        C["common.py\n─────────────\nbuild_variant()\ncheck_variant()\ngenerate_resources()\ncopy_factory_artifacts()\ngenerate_flash_map()\nrun_cmake_build()\nprepare_build_dir()"]
        B["build_one.py\n─────────────\nmain()"]
    end

    B -->|importiert| V
    B -->|importiert| C
    C -->|liest cmake-Argumente aus| V

    C -->|"subprocess: idf.py build"| IDF["ESP-IDF 5.x\n(idf.py)"]
    C -->|"subprocess: generate_resources.py"| GR["tools/build_scripts/\ngenerate_resources.py"]
    C -->|"subprocess: package_user_resources_kit.py"| PK["tools/build_scripts/\npackage_user_resources_kit.py"]
    C -->|"subprocess: flash_mgr.py --generate"| FM["tools/flash_scripts/\nflash_mgr.py"]

    IDF -->|erzeugt| BIN["build/variant/\n*.elf, *.bin, *.map"]
    GR -->|erzeugt| UIBIN["build/variant/\nui_resources_*.bin\nui_resources_manifest_*.json"]
    BIN -->|Post-Build-Kopien| INST["installer/config_name/\n*.bin, *.elf, size_report.txt"]
    UIBIN -->|von build_variant abgelegt| INST
    PK -->|erzeugt| KIT["installer/config_name/\nui_resources_kit/"]
    FM -->|erzeugt| FMAP["installer/config_name/\nconfig_name.json"]

    subgraph factory["Factory (wird automatisch erstellt, falls nicht vorhanden)"]
        FA["boards/esp32s3_4827s043c/Factory/\ninstaller/ESP3D-FACTORY_16MB/\n  bootloader_16MB.bin\n  partitions_16MB.bin\n  ..."]
    end
    C -->|copy_factory_artifacts| FA
    FA -->|zusammengeführt in| INST

    BMgr["tools/build_scripts/\nbuild_mgr.py\n(Orchestrator für mehrere Varianten)"] -->|"python build_one.py name"| B
```

---

## 4. Komponentenreferenz

### 4.1 `variants.py`

Definiert, **was** gebaut werden soll. Keine Build-Logik befindet sich hier — es sind reine Daten.

#### `ROOT_CMAKE_OPTIONS`

Eine Hauptliste aller CMake-`OPTION()`-Aufrufe, die die `CMakeLists.txt` im Hauptverzeichnis bereitstellt, mit den folgenden Bereichen:

| Kategorie | Optionen |
|---|---|
| Board-Auswahl | `ESP32S3_4827S043C`, `ESP32S3_8048S043C`, `ESP32_PIBOT_CNC_PENDANT_V1`, … (16 Boards insgesamt) |
| Speicher | `MEMORY_4_MB`, `MEMORY_8_MB`, `MEMORY_16_MB` |
| PSRAM | `PSRAM_NONE`, `PSRAM_2_MB`, `PSRAM_4_MB`, `PSRAM_8_MB` |
| Firmware-Ziel | `TARGET_FW_FLUIDNC`, `TARGET_FW_GRBLHAL`, `TARGET_FW_GRBL`, `TARGET_FW_MARLIN`, … |
| Transports | `SERIAL_SERVICE`, `WIFI_SERVICE`, `BT_SERVICE`, `BT_SERIAL_SERVICE`, `BT_BLE_SERVICE`, `SOCKET_CLIENT_SERVICE`, … |
| Funktionen | `TFT_UI_SERVICE`, `MDNS_SERVICE`, `UPDATE_SERVICE`, `LUA_INTERPRETER_SERVICE`, `SD_CARD_SERVICE`, … |

#### `DEFAULT_OFF_CMAKE_ARGS`

Automatisch aus `ROOT_CMAKE_OPTIONS` generiert: eine flache Liste von `-D OPTION=OFF`-Paaren, die **jede** Option abdeckt. Dadurch wird sichergestellt, dass kein veralteter CMake-Cache-Wert aus einem früheren Build im selben Verzeichnis versehentlich eine Funktion aktiviert, die für die aktuelle Variante nicht vorgesehen ist.

#### `make_variant_args(*on_flags)`

```python
def make_variant_args(*on_flags):
    args = DEFAULT_OFF_CMAKE_ARGS.copy()   # all options → OFF
    for flag in on_flags:
        args.extend(["-D", flag])           # selectively enable
    return args
```

Gibt die vollständige `-D KEY=VALUE`-Liste für eine Variante zurück. Jedes `on_flag` ist eine Zeichenkette wie `"ESP32S3_4827S043C=ON"`, die nach den Standardwerten, die alles abschalten, angehängt wird und diese überschreibt. CMake verarbeitet die `-D`-Flags von links nach rechts, daher gewinnen die späteren Werte.

#### Wörterbuch `VARIANTS`

| Schlüssel | Transport | CNC-Firmware | Wichtige Zusatzfunktionen |
|---|---|---|---|
| `16mb_wifi_fluidnc` | WiFi + seriell | FluidNC | MDNS, SOCKET_CLIENT, LUA |
| `16mb_serial_fluidnc` | Nur seriell | FluidNC | UPDATE |
| `16mb_serial_grbl` | Nur seriell | GRBL | UPDATE |
| `16mb_wifi_grblhal` | WiFi + seriell | grblHAL | MDNS, SOCKET_CLIENT, LUA |

Jeder Eintrag ist ein Dict mit vier Schlüsseln:

```python
{
    "name":      "16mb_wifi_fluidnc",         # human label and log identifier
    "cmake":     make_variant_args(...),       # full CMake arg list
    "cwd":       REPO_ROOT,                   # idf.py working directory
    "build_dir": os.path.join(BUILD_BASE, "esp32s3_4827s043c_16mb_wifi_fluidnc"),
}
```

#### `FACTORY_VARIANTS`-Dictionary

| Schlüssel | Speicher | CWD | Zweck |
|---|---|---|---|
| `factory_16mb` | 16 MB | `boards/esp32s3_4827s043c/Factory/` | Factory-Anwendung — stellt Bootloader und Partitionstabelle für alle regulären Varianten bereit |

Factory-Varianten verwenden einen minimalen Satz an CMake-Flags (nur Speicher), da die Factory-App ihre eigene `CMakeLists.txt` hat und das Feature-Flag-System der Wurzel nicht teilt.

---

### 4.2 `common.py`

Implementiert, **wie** gebaut wird. Alle Subprocess-Aufrufe und die Dateiverwaltung sind hier zentralisiert.

#### Pfadkonstanten

| Konstante | Wert |
|---|---|
| `SCRIPT_DIR` | Absoluter Pfad zu `build_scripts/` |
| `BOARD_ROOT` | `boards/esp32s3_4827s043c/` |
| `REPO_ROOT` | Repository-Wurzel |
| `IDF_PATH` | Aus der Umgebungsvariable `IDF_PATH`, Standard ist ein lokaler Windows-Pfad |
| `IDF_PY` | `$IDF_PATH/tools/idf.py` |
| `GENERATE_RESOURCES` | `tools/build_scripts/generate_resources.py` |
| `PACKAGE_USER_KIT` | `tools/build_scripts/package_user_resources_kit.py` |
| `RESOLUTION` | `"res_480_272"` — muss mit `board_config.cmake` übereinstimmen |
| `EXPECTED_IDF_TARGET` | `"esp32s3"` |

#### Funktionsübersicht

| Funktion | Zweck |
|---|---|
| `ensure_idf_py()` | Prüft, ob `idf.py` erreichbar ist; beendet das Programm mit einer informativen Meldung, wenn nicht |
| `prepare_build_dir(build_dir)` | Verzeichnis anlegen; `.idf_target`-Marker schreiben; Verzeichnis leeren, wenn der Marker nicht mit `EXPECTED_IDF_TARGET` übereinstimmt |
| `clean_build_dir(build_dir)` | `shutil.rmtree` für ein Build- oder Installer-Verzeichnis |
| `parse_cmake_flags(cmake_args)` | Parst eine Liste mit `-D KEY=VALUE` zu einem `dict` |
| `build_config_name(cmake_args)` | Leitet den Namen des Installer-Unterverzeichnisses ab, z. B. `ESP32S3_4827S043C_16MB_wifi_fluidnc` |
| `resource_variant_string(cmake_args)` | Leitet die `generate_resources.py --variant`-Zeichenkette ab, z. B. `16mb_wifi_fluidnc`; gibt `None` für Factory zurück |
| `generate_resources(cmake_args, build_dir)` | Ruft `generate_resources.py` auf, um `ui_resources_*.bin` + Manifest zu erzeugen |
| `run_cmake_build(cmake_args, cwd, build_dir)` | `idf.py -B <build_dir> <cmake_args> build` |
| `run_cmake_check(cmake_args, cwd, build_dir)` | `idf.py -B <build_dir> <cmake_args> reconfigure` |
| `check_variant(config)` | Führt `run_cmake_check` aus und meldet bestanden/nicht bestanden |
| `build_variant(config)` | Vollständige Build-Pipeline (siehe §6) |
| `copy_factory_artifacts(cmake_args)` | Factory-Installer-Verzeichnis in das Varianten-Installer-Verzeichnis zusammenführen; baut Factory automatisch, falls nicht vorhanden |
| `installer_dir_for(config)` | Ausgabe-Installer-Pfad für eine gegebene Varianten-Konfiguration ermitteln |
| `generate_flash_map(config)` | `flash_mgr.py --generate` ausführen, um `<config>.json` zu erzeugen |
| `_get_jobs_env_value()` | `--jobs=N` aus `sys.argv` für `CMAKE_BUILD_PARALLEL_LEVEL` extrahieren |
| `_show_size_report(build_dir, cwd)` | `idf.py size` — nur auf stdout ausgegeben, blockiert nicht |
| `_copy_ui_resources_bin(build_dir, installer_dir)` | `ui_resources_*.bin` in das Installer-Verzeichnis legen |
| `_package_user_resources_kit(...)` | `package_user_resources_kit.py` ausführen, um `ui_resources_kit/` zu erstellen |
| `_log_firmware_artifacts(...)` | Build-Herkunft an `installer_history.log` anhängen |
| `_factory_artifacts_complete(source_dir)` | Prüft, ob `bootloader_*.bin` im Factory-Installer-Verzeichnis vorhanden ist |
| `_build_missing_factory(source_dir)` | Ruft `build_variant` rekursiv für die passende Factory-Variante auf |
| `_ensure_clean_build_dir(build_dir)` | Intern: Build-Verzeichnis bei abweichendem IDF_TARGET leeren |

#### IDF_TARGET-Schutz

`prepare_build_dir` schreibt in jedes Build-Verzeichnis eine `.idf_target`-Markerdatei mit der Zeichenkette `esp32s3`. Wenn der Marker vorhanden ist, aber eine andere Target-Zeichenkette enthält (z. B. `esp32`, übrig geblieben von einem anderen Board), wird das Verzeichnis automatisch **geleert**, bevor neue Dateien geschrieben werden. Dies verhindert eine stillschweigende Kontamination über Targets hinweg, wenn ein Build-Verzeichnis für verschiedene Boards wiederverwendet wird.

#### Produktions- vs. Entwicklungs-Builds

Solange `--dev` nicht in `sys.argv` enthalten ist, wird automatisch der Flag `-D PROD_BUILD=ON` an jeden CMake-Aufruf angehängt. So bleiben Debug-/Logging-Symbole aus den Release-Images heraus, ohne dass der Aufrufer sich an den Flag erinnern muss.

#### Unterstützung für parallele Builds

`_get_jobs_env_value()` durchsucht `sys.argv` nach `--jobs=N` (von `build_mgr.py` injiziert) und setzt `CMAKE_BUILD_PARALLEL_LEVEL` in der Subprocess-Umgebung. Die `idf.py`-CLI akzeptiert `-j`/`--jobs` nicht direkt, daher ist die Umgebungsvariable der richtige Mechanismus.

---

### 4.3 `build_one.py`

Dünner CLI-Wrapper um `common.build_variant` und `common.check_variant`.

```
Usage: python build_one.py <variant_name> [--clean] [--check]

Flags:
  --clean   Wipe build dir + installer dir before building.
  --check   Run cmake reconfigure only (no compilation — fast).
```

Steuerfluss von `main()`:

```mermaid
flowchart TD
    A([Start]) --> B{positionale Argumente vorhanden?}
    B -- Nein --> C["Usage + verfügbare Variantennamen ausgeben\nexit 1"]
    B -- Ja --> D["FACTORY_VARIANTS + VARIANTS\nin all_variants-Dict zusammenführen"]
    D --> E{Name in all_variants?}
    E -- Nein --> F["Fehler + verfügbare Namen ausgeben\nexit 1"]
    E -- Ja --> G{--check in args?}
    G -- Ja --> H["check_variant(all_variants[name])\nmit Returncode beenden"]
    G -- Nein --> I["build_variant(all_variants[name])\nmit Rückgabecode beenden"]
```

Die zusammengeführte Suche (`{**FACTORY_VARIANTS, **VARIANTS}`) stellt sicher, dass Factory- und reguläre Varianten denselben CLI-Namensraum teilen — `python build_one.py factory_16mb` funktioniert genauso wie `python build_one.py 16mb_wifi_fluidnc`.

---

## 5. Variantenkatalog

### Reguläre Firmware-Varianten

```mermaid
graph LR
    subgraph ESP32S3_4827S043C["ESP32S3-4827S043C - 16 MB Flash"]
        V1["16mb_wifi_fluidnc\nFluidNC · WiFi + seriell\nMDNS · SocketClient · Lua"]
        V2["16mb_serial_fluidnc\nFluidNC · seriell\nUpdate"]
        V3["16mb_serial_grbl\nGRBL · seriell\nUpdate"]
        V4["16mb_wifi_grblhal\ngrblHAL · WiFi + seriell\nMDNS · SocketClient · Lua"]
    end
```

| Variantenschlüssel | Speicher | Transport | CNC-Ziel | Bemerkenswerte zusätzliche Funktionen |
|---|---|---|---|---|
| `16mb_wifi_fluidnc` | 16 MB | WiFi + seriell | FluidNC | MDNS, SocketClient, Lua |
| `16mb_serial_fluidnc` | 16 MB | Seriell | FluidNC | Update |
| `16mb_serial_grbl` | 16 MB | Seriell | GRBL | Update |
| `16mb_wifi_grblhal` | 16 MB | WiFi + seriell | grblHAL | MDNS, SocketClient, Lua |

Alle vier Varianten haben gemeinsam: `ESP32S3_4827S043C=ON`, `MEMORY_16_MB=ON`, `TFT_UI_SERVICE=ON`, `TFT_TOUCH_SERVICE=ON`, `SERIAL_SERVICE=ON`.

### Factory-Variante

| Variantenschlüssel | Speicher | CWD | Erzeugte Artefakte |
|---|---|---|---|
| `factory_16mb` | 16 MB | `boards/esp32s3_4827s043c/Factory/` | `bootloader_16MB.bin`, `partitions_16MB.bin`, Factory-App-Binary |

Builds der regulären Variante rufen automatisch den Factory-Build auf, wenn dessen Artefakte fehlen oder unvollständig sind (keine `bootloader_*.bin`).

---

## 6. Build-Pipeline

Die vollständige Reihenfolge, die von `build_variant(config)` ausgeführt wird:

```mermaid
flowchart TD
    Start([build_variant aufgerufen]) --> Clean{--clean-Flag?}

    Clean -- Ja --> WipeBuild["clean_build_dir(build_dir)\nclean_build_dir(installer_dir)\nif factory cwd: wipe parent build dir too"]
    WipeBuild --> Exit0([0 zurückgeben])

    Clean -- Nein --> PrepDir["prepare_build_dir(build_dir)\n• check .idf_target marker\n• wipe if IDF_TARGET mismatch\n• create dir\n• write marker"]
    PrepDir --> GenRes["generate_resources(cmake_args, build_dir)\n• resolve resource_variant_string()\n• run generate_resources.py\n  --variant --resolution --partition-csv --out\n  [--board-resources if boards/.../resources/ exists]"]
    GenRes --> ResOK{returncode == 0?}
    ResOK -- Nein --> FailRes([FAILED: ui_resources generation\nreturn non-zero])
    ResOK -- Ja --> CMake["run_cmake_build(cmake_args, cwd, build_dir)\n• idf.py -B build_dir cmake_args [-D PROD_BUILD=ON] build\n• env IDF_TARGET=esp32s3\n• env CMAKE_BUILD_PARALLEL_LEVEL=N (if --jobs=N)"]
    CMake --> CMakeOK{returncode == 0?}
    CMakeOK -- Nein --> FailCMake([FEHLGESCHLAGEN: Firmware-Build\nnicht null zurückgeben])
    CMakeOK -- Ja --> Size["_show_size_report()\nidf.py size  (nur zur Information)"]

    Size --> IsRoot{cwd == REPO_ROOT?\nd. h. keine Factory-Variante}
    IsRoot -- Nein --> PrintOK_Factory([OK: Factory-Variante fertig\n0 zurückgeben])

    IsRoot -- Ja --> CopyFactory["copy_factory_artifacts(cmake_args)\n• Factory/installer/ESP3D-FACTORY_16MB/ finden\n• falls fehlend oder unvollständig: _build_missing_factory()\n• Bootloader, Partitionen und Factory-BIN-Datei\n  nach installer/config_name/ kopieren"]
    CopyFactory --> FactoryOK{returncode == 0?}
    FactoryOK -- Nein --> FailFactory([FEHLGESCHLAGEN: Factory-Artefakte nicht verfügbar\nreturn 1])
    FactoryOK -- Ja --> VerifyBL["bootloader_16MB.bin im Installationsverzeichnis prüfen\n(Dateigröße zur Bestätigung ausgeben)"]

    VerifyBL --> CopyUI["_copy_ui_resources_bin(build_dir, installer_dir)\nui_resources_*.bin nach installer/config_name/ kopieren"]
    CopyUI --> PkgKit["_package_user_resources_kit()\n• ui_resources_manifest_*.json in build_dir suchen\n• package_user_resources_kit.py ausführen\n  nach installer/config_name/ui_resources_kit/\nbei Fehler nicht kritisch"]
    PkgKit --> Log["_log_firmware_artifacts()\nFIRMWARE- und FACTORY-Einträge an installer_history.log anhängen"]
    Log --> FlashMap["generate_flash_map(config)\nflash_mgr.py --variant-dir ... --generate\nnach installer/config_name/config_name.json"]
    FlashMap --> PrintOK([OK: return 0])
```

### Schrittübersicht

| Schritt | Aufgerufenes Tool | Primäre Ausgabe |
|---|---|---|
| Generierung der UI-Ressourcen | `tools/build_scripts/generate_resources.py` | `ui_resources_<variant>.bin`, `ui_resources_manifest_<variant>.json`, `esp3d_ui_offsets.h` |
| Firmware-Kompilierung | `idf.py build` | `<variant>.elf`, `<variant>.bin`, `bootloader.bin`, `partitions.bin` |
| Größenbericht | `idf.py size` | Nur Stdout |
| Factory-Staging | intern `shutil.copy2` | `bootloader_16MB.bin`, `partitions_16MB.bin`, Factory-Bin → `installer/<config>/` |
| UI-Ressourcen-Staging | intern `shutil.copy2` | `ui_resources_<variant>.bin` → `installer/<config>/` |
| Packaging des Benutzer-Kits | `tools/build_scripts/package_user_resources_kit.py` | `installer/<config>/ui_resources_kit/` |
| Provenienz-Protokollierung | intern | `installer/<config>/installer_history.log` (anhängen) |
| Generierung der Flash-Map | `tools/flash_scripts/flash_mgr.py --generate` | `installer/<config>/<config>.json` |

---

## a14 Build-Änderungen

- Der Name des Installerverzeichnisses stammt aus CMake (`cmake/build_config_name.cmake`, welches die Log-Stufe `_LOG_<LEVEL>` anhängt): `installer_config_name(cmake_args, build_dir)` liest `<build_dir>/build_config_name.txt` und greift vor jeder Konfiguration auf `build_config_name()` zurück; `copy_factory_artifacts(cmake_args, build_dir)` verwendet es ebenfalls.
- `build_config_name()` (ohne Log-Suffix) wird an `generate_resources.py` als `--build-name` übergeben, damit ein Ressourcen-Binärprogramm zur Variante mit oder ohne Logs passt (Build-Trailer, siehe [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)).
- Neue Variante `16mb_serial_marlin` (Marlin-Vorbereitung, `TARGET_FW_MARLIN=ON`).
- `components/bsp/lv_conf.h` wird für LVGL 9.6 neu generiert (siehe [Board_Support_Packages.md](Board_Support_Packages.md)).

---

## 7. CMake-Flag-System

### Zusammensetzung der Flags

```mermaid
flowchart LR
    A["ROOT_CMAKE_OPTIONS\n40+ Optionsnamen"] --> B["DEFAULT_OFF_CMAKE_ARGS\n-D BOARD_A=OFF\n-D BOARD_B=OFF\n-D MEMORY_4_MB=OFF\n... alle Optionen OFF"]
    B --> C["make_variant_args\n'ESP32S3_4827S043C=ON'\n'MEMORY_16_MB=ON'\n'TARGET_FW_FLUIDNC=ON'\n..."]
    C --> D["Finale Liste der cmake-Argumente, die an idf.py übergeben wird\n...-D ESP32S3_4827S043C=ON\n...-D MEMORY_16_MB=ON\n...-D TARGET_FW_FLUIDNC=ON\n + -D PROD_BUILD=ON (von common.py hinzugefügt)"]
```

Die Strategie "alles aus, dann gezielt aktivieren" stellt eine reproduzierbare Konfiguration sicher, unabhängig davon, was im Build-Verzeichnis gecacht ist.

### Ableitung des Konfigurationsnamens

`build_config_name()` ordnet CMake-Flags einen kanonischen Verzeichnisnamen für den Installer zu:

```
Pattern:  ESP32S3_4827S043C_{MEMORY}{_radio}_{firmware}

Examples:
  ESP32S3_4827S043C_16MB_wifi_fluidnc
  ESP32S3_4827S043C_16MB_serial_grbl
  ESP32S3_4827S043C_16MB_wifi_grblhal
```

`resource_variant_string()` ordnet dieselben Flags der kürzeren Ressourcen-Varianten-Kennung zu, die von `generate_resources.py` verwendet wird:

```
Pattern:  {mem}mb_{transport}_{firmware}

Examples:
  16mb_wifi_fluidnc
  16mb_serial_grbl
  16mb_wifi_grblhal
```

Gibt `None` für Factory-Varianten zurück — sie haben keine UI-Ressourcen-Partition.

### Flag-Kategorien und gegenseitiger Ausschluss

| Kategorie | Regel |
|---|---|
| Board-Auswahl | Genau ein Board-Flag `=ON` |
| Speicher | Genau ein Speicher-Flag `=ON` |
| Firmware-Ziel | Genau ein `TARGET_FW_*=ON` |
| WiFi vs. Bluetooth | Gegenseitig ausgeschlossen — kein PSRAM auf diesem Board. `cmake/sanity_check.cmake` erzwingt dies zur Konfigurationszeit. |
| `SOCKET_CLIENT_SERVICE` | Nur gültig, wenn `WIFI_SERVICE=ON`. Wenn ON, sind `WEBUI_SERVER`, `SSDP_SERVICE` und `WS_SERVER_SERVICE` unzulässig. |

---

## 8. Aufbau der Installer-Ausgabe

Nach einem erfolgreichen `build_variant` für eine reguläre Variante:

```
installer/ESP32S3_4827S043C_16MB_wifi_fluidnc/
├── bootloader_16MB.bin                              ← factory artifact
├── partitions_16MB.bin                              ← factory artifact
├── ESP3D-FACTORY_16MB.bin                           ← factory artifact
├── ESP32S3_4827S043C_16MB_wifi_fluidnc.bin          ← main firmware
├── ESP32S3_4827S043C_16MB_wifi_fluidnc.elf          ← debug symbols
├── ui_resources_16mb_wifi_fluidnc.bin               ← UI partition
├── ESP32S3_4827S043C_16MB_wifi_fluidnc.json         ← flash map
├── size_report.txt                                  ← memory usage summary
├── installer_history.log                            ← provenance audit trail
└── ui_resources_kit/                                ← standalone customization kit
    ├── README.md
    ├── ui_resources_manifest_16mb_wifi_fluidnc.json
    ├── build_ui_resources_from_manifest.py
    └── resources/
        └── (default PNG + font sources)
```

Ausgabe der Werksvariante:

```
boards/esp32s3_4827s043c/Factory/installer/ESP3D-FACTORY_16MB/
├── bootloader_16MB.bin
├── partitions_16MB.bin
└── ESP3D-FACTORY_16MB.bin
```

Die `installer_history.log` trennt die Einträge nach Typ, um nachzuvollziehen, welche Dateien aus dem Werks-Build und welche aus dem Firmware-Build stammen:

```
[2026-08-18 10:30:00] factory artifacts from .../Factory/installer/ESP3D-FACTORY_16MB
  FACTORY  bootloader_16MB.bin
  FACTORY  partitions_16MB.bin
  FACTORY  ESP3D-FACTORY_16MB.bin

[2026-08-18 10:35:42] firmware build: 16mb_wifi_fluidnc
  FIRMWARE ESP32S3_4827S043C_16MB_wifi_fluidnc.bin
  FIRMWARE ESP32S3_4827S043C_16MB_wifi_fluidnc.elf
  FIRMWARE ui_resources_16mb_wifi_fluidnc.bin
```

---

## 9. Abhängigkeitsübersicht

```mermaid
graph TD
    subgraph this_module["esp32s3_4827s043c_build_scripts"]
        BO["build_one.py"]
        CM["common.py"]
        VR["variants.py"]
        BO --> CM
        BO --> VR
        CM --> VR
    end

    subgraph tools_external["tools/ (externe Skripte)"]
        GR["build_scripts/generate_resources.py"]
        PK["build_scripts/package_user_resources_kit.py"]
        FM["flash_scripts/flash_mgr.py"]
        BM["build_scripts/build_mgr.py\nruft build_one.py pro Variante auf"]
    end

    subgraph firmware_src["Firmware-Quelle"]
        RL["CMakeLists.txt\ncmake/features.cmake\ncmake/sanity_check.cmake"]
        BSP["boards/esp32s3_4827s043c/\ncomponents/bsp/\nboard_config.cmake"]
    end

    subgraph factory_src["Factory-Quelle"]
        FA["boards/esp32s3_4827s043c/Factory/\nCMakeLists.txt und main/*.c"]
    end

    subgraph idf["ESP-IDF 5.4.3"]
        IDF["idf.py"]
    end

    CM -->|subprocess| GR
    CM -->|subprocess| PK
    CM -->|subprocess| FM
    CM -->|subprocess| IDF
    BM -->|subprocess| BO

    IDF -->|liest| RL
    IDF -->|liest| BSP
    IDF -->|liest| FA

    GR -->|liest Board-Konfiguration von| BSP
    GR -->|verwendet RESOLUTION-Konstante von| CM
```

---

## 10. Verwendung

### Eine einzelne Variante bauen

```bash
# Navigate to the build scripts directory
cd boards/esp32s3_4827s043c/build_scripts

# Standard firmware build
python build_one.py 16mb_wifi_fluidnc

# Factory application build
python build_one.py factory_16mb

# Clean build — wipes build dir + installer dir first
python build_one.py 16mb_serial_grbl --clean

# CMake reconfigure only — fast config check, no compilation
python build_one.py 16mb_wifi_grblhal --check

# List all available variant names
python build_one.py
```

### Alle Varianten über build_mgr bauen

```bash
# From repository root
python tools/build_scripts/build_mgr.py --board esp32s3_4827s043c

# Parallel build with 8 jobs
python tools/build_scripts/build_mgr.py --board esp32s3_4827s043c --jobs=8
```

### Voraussetzungen der Umgebung

| Anforderung | Hinweise |
|---|---|
| Umgebungsvariable `IDF_PATH` | Muss auf die ESP-IDF-5.4.3-Installation zeigen |
| Aktiviertes ESP-IDF-Shell | Vor dem Bauen `. $IDF_PATH/export.sh` (Linux/Mac) oder `export.bat` (Windows) ausführen |
| Python 3.8+ | Wird über `sys.executable` für alle Subprocess-Aufrufe verwendet, was die Versionskonsistenz sicherstellt |
| Flag `--dev` | `PROD_BUILD=ON` weglassen, um die Debug-/Verbose-Logging-Makros in der Firmware zu behalten |

### Eine neue Variante hinzufügen

1. `boards/esp32s3_4827s043c/build_scripts/variants.py` öffnen.
2. Einen Eintrag in `VARIANTS` mit `make_variant_args()` hinzufügen:

```python
"16mb_serial_grblhal": {
    "name": "16mb_serial_grblhal",
    "cmake": make_variant_args(
        "ESP32S3_4827S043C=ON",
        "MEMORY_16_MB=ON",
        "TARGET_FW_GRBLHAL=ON",
        "SERIAL_SERVICE=ON",
        "TFT_UI_SERVICE=ON",
        "TFT_TOUCH_SERVICE=ON",
        "UPDATE_SERVICE=ON",
    ),
    "cwd": REPO_ROOT,
    "build_dir": os.path.join(BUILD_BASE, "esp32s3_4827s043c_16mb_serial_grblhal"),
},
```

3. Die CMake-Konfiguration prüfen: `python build_one.py 16mb_serial_grblhal --check`.
4. Einen vollständigen Build ausführen: `python build_one.py 16mb_serial_grblhal`.

> **Hinweis zur Einschränkung:** WiFi (`WIFI_SERVICE`) und Bluetooth (`BT_SERVICE`) schließen sich auf diesem Board gegenseitig aus (kein PSRAM). `cmake/sanity_check.cmake` erzwingt dies beim Konfigurieren. Siehe [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md), bevor neue Service-Kombinationen hinzugefügt werden, und [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) für die Auswirkungen auf das RAM-Budget.

## 11. Verwandte Module

| Modul | Beziehung |
|---|---|
| [`esp32s3_4827s043c_bsp.md`](esp32s3_4827s043c_bsp.md) | BSP, das von diesen Skripten kompiliert wird — `board_init`, LVGL-Setup, RGB-Display-Treiber, GT911-Touch |
| [`esp32s3_4827s043c_factory.md`](esp32s3_4827s043c_factory.md) | Factory-Anwendung, deren Installer-Artefakte bei den regulären Variantenerstellungen abgelegt werden |
| [`tools_build_scripts.md`](tools_build_scripts.md) | Build-Werkzeuge für das gesamte Repository: `build_mgr.py`, `generate_resources.py`, `package_user_resources_kit.py` |
| [`esp32_3248s035c_build_scripts.md`](esp32_3248s035c_build_scripts.md) | Build-Skripte des Schwesterboards — identisches Drei-Datei-Muster, SPI-Display |
| [`esp32_3248s035r_build_scripts.md`](esp32_3248s035r_build_scripts.md) | Build-Skripte des Schwesterboards — SPI-Display, resistiver Touch |
| [`esp32s3_8048s043c.md`](esp32s3_8048s043c.md) | Schwesterboard ESP32-S3 — 800×480 RGB-Display, gleiches Build-Skript-Muster |
| [`esp32s3_8048s070c_build_scripts.md`](esp32s3_8048s070c_build_scripts.md) | Schwesterboard ESP32-S3 — 800×480 7-Zoll-Display |
| [`docs/guides/board_build_guidelines.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md) | Boardübergreifende Build-Konventionen und Richtlinien |
| [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) | Kompatibilitätsmatrix der Funktionen — nachschlagen, bevor Transport- oder Service-Flags geändert werden |
| [`docs/ui_resources/development.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) | Format der UI-Ressourcen-Partition; erklärt Ein- und Ausgaben von `generate_resources.py` |
| [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Heap-Beschränkungen des ESP32-S3, die für die Auswahl der Variante relevant sind |
