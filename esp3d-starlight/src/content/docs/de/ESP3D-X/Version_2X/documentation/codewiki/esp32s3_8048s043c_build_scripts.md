---
title: "ESP32S3_8048S043C Build-Skripte"
---

# ESP32S3_8048S043C Build-Skripte

Das Modul `esp32s3_8048s043c_build_scripts` ist die board-spezifische Automatisierungsschicht für den Build des Hardware-Ziels **ESP32S3-8048S043C** — ein ESP32-S3-Board mit einem 800×480 RGB-Paralleldisplay und 16 MB Flash-Speicher. Seine drei Python-Skripte kapseln `idf.py` von ESP-IDF ein, um vollständig konsistente Firmware-Installationspakete zu erzeugen: UI-Ressourcen-Partition, Firmware-Binary, Factory-Bootloader und -Partitionstabelle, Flash-Map-JSON und ein eigenständiges Anpassungs-Kit für Benutzer — alles in einer reproduzierbaren Pipeline.

---

## Inhaltsverzeichnis

1. [Modulübersicht](#1-modulübersicht)
2. [Architektur](#2-architektur)
3. [Dateistruktur](#3-dateistruktur)
4. [Zentrale Konzepte](#4-schlüsselkonzepte)
5. [Komponentenreferenz](#5-komponentenreferenz)
   - [variants.py](#51-variantspy)
   - [build\_one.py](#52-build_onepy)
   - [common.py](#53-commonpy)
6. [Variantenkatalog](#6-variantenkatalog)
7. [Ablauf des Build-Prozesses](#7-ablauf-des-build-prozesses)
8. [Datenfluss: Zusammenstellung der Artefakte](#8-datenfluss-zusammenstellung-der-artefakte)
9. [Modulübergreifende Abhängigkeiten](#9-abhängigkeiten-zwischen-modulen)
10. [Verwendung](#10-verwendung)
11. [Board-Konstanten und Umgebung](#11-board-konstanten-und-umgebung)

---

## 1. Modulübersicht

| Eigenschaft | Wert |
|---|---|
| **Speicherort** | `boards/esp32s3_8048s043c/build_scripts/` |
| **Sprache** | Python 3 |
| **ESP-IDF-Version** | 5.4.3 |
| **IDF-Ziel** | `esp32s3` |
| **Boardauflösung** | 800 × 480 (`res_800_480`) |
| **Unterstützte Flash-Größen** | nur 16 MB |
| **Verwandte Module** | Siehe [esp32s3_8048s043c_bsp.md](esp32s3_8048s043c_bsp.md), [esp32s3_8048s043c_factory.md](esp32s3_8048s043c_factory.md) |

Dieses Modul folgt dem gleichen Drei-Datei-Muster, das jedes andere Board unter `boards/` verwendet:

| Datei | Aufgabe |
|---|---|
| `variants.py` | Deklariniert jede baubare Variante als einfaches Python-Dictionary |
| `build_one.py` | CLI-Einstiegspunkt — benennt eine Variante und leitet an `common.py` weiter |
| `common.py` | Build-Engine — steuert ESP-IDF, Ressourcengenerierung und Artefakt-Packaging |

Für die gemeinsame, boardunabhängige Build-Toolchain (Ressourcengenerator, Kit-Packager, Größenreporter, Build-Manager) siehe [Build,_Resource_&_Development_Toolchain.md](Build_and_Development_Tools.md).

---

## 2. Architektur

### 2.1 Komponentenbeziehungen auf hoher Ebene

```mermaid
graph TD
    subgraph "esp32s3_8048s043c_build_scripts"
        BO["build_one.py\n(CLI-Einstiegspunkt)"]
        CM["common.py\n(Build-Engine)"]
        VA["variants.py\n(Varianten-Registry)"]
    end

    subgraph "Shared tools (tools/build_scripts/)"
        GR["generate_resources.py"]
        PK["package_user_resources_kit.py"]
        FM["flash_mgr.py"]
    end

    subgraph "ESP-IDF"
        IDF["idf.py"]
    end

    subgraph Module für verwandte Boards
        FAC["esp32s3_8048s043c_factory\n(Build der Werksvariante)"]
    end

    subgraph "Output (installer/)"
        INS["installer/ESP32S3_8048S043C_16MB_*/\n  firmware.bin\n  bootloader_16MB.bin\n  partitions_16MB.bin\n  ui_resources_*.bin\n  flash_map.json\n  ui_resources_kit/\n  installer_history.log"]
    end

    BO -->|Varianten-Dictionary nachschlagen| VA
    BO -->|build_variant / check_variant| CM
    CM -->|idf.py build / reconfigure| IDF
    CM -->|generate_resources.py --variant| GR
    CM -->|"package_user_resources_kit.py"| PK
    CM -->|"flash_mgr.py --generate"| FM
    CM -->|"Automatischer Build, wenn Artefakte fehlen"| FAC
    IDF -->|"Firmware-Binary"| INS
    GR -->|"ui_resources_*.bin"| INS
    FAC -->|"Bootloader + Partitionstabelle"| INS
    FM -->|"*.json-Flash-Map"| INS
    PK -->|"ui_resources_kit/"| INS
```

### 2.2 Abhängigkeiten auf Skriptebene

```mermaid
graph LR
    BO["build_one.py"] -->|"from common import build_variant, check_variant"| CM["common.py"]
    BO -->|"from variants import VARIANTS, FACTORY_VARIANTS"| VA["variants.py"]
    CM -->|"from variants import FACTORY_VARIANTS\n(Factory-Pfad automatisch neu erstellen)"| VA
```

---

## 3. Dateistruktur

```
boards/esp32s3_8048s043c/
└── build_scripts/
    ├── build_one.py   # CLI: build or validate one named variant
    ├── common.py      # Build engine: ESP-IDF wrapper + artefact pipeline
    └── variants.py    # Variant registry: cmake flag sets + build directories
```

Alle Pfade in `common.py` und `variants.py` sind bezogen auf:

| Anker | Wert | Abgeleitet von |
|---|---|---|
| `SCRIPT_DIR` | `boards/esp32s3_8048s043c/build_scripts` | `__file__` |
| `BOARD_ROOT` | `boards/esp32s3_8048s043c` | `SCRIPT_DIR/..` |
| `REPO_ROOT` | Repository-Wurzel | `SCRIPT_DIR/../../..` |
| `IDF_PATH` | ESP-IDF-Installation | `$IDF_PATH`-Umgebungsvariable (Standard: `C:\Users\luc\esp\v5.4.3\esp-idf`) |

---

## 4. Schlüsselkonzepte

### 4.1 Variant-Dictionary

Jede baubare Konfiguration wird als einfaches Python-Dict mit vier Schlüsseln dargestellt:

```python
{
    "name":      str,        # Human-readable identifier used in logging and directory names
    "cmake":     list[str],  # Flat list of -D KEY=VALUE arguments forwarded to idf.py
    "cwd":       str,        # Working directory for idf.py (REPO_ROOT or FACTORY_DIR)
    "build_dir": str,        # Absolute path to the per-variant build output directory
}
```

Es existieren zwei Registries:
- **`VARIANTS`** — reguläre Firmware-Varianten; `cwd` ist `REPO_ROOT`.
- **`FACTORY_VARIANTS`** — Factory-App-Varianten; `cwd` ist `boards/esp32s3_8048s043c/Factory/`.

`build_one.py` führt beide mit `{**FACTORY_VARIANTS, **VARIANTS}` zusammen, sodass jeder Name über einen einzigen CLI-Aufruf erreichbar ist.

### 4.2 Deterministische Standardwerte (Basislinie „alles AUS")

`variants.py` definiert `ROOT_CMAKE_OPTIONS` — eine vollständige Liste aller umschaltbaren CMake-Optionen im gesamten Projekt (Board-Auswahl, Speichergröße, PSRAM, Firmware-Ziel, Transports, Funktionen). `make_variant_args()` erzeugt im Voraus `DEFAULT_OFF_CMAKE_ARGS`, das jede Option auf `OFF` setzt und anschließend nur die Flags überschreibt, die zur angeforderten Variante gehören:

```python
def make_variant_args(*on_flags):
    args = DEFAULT_OFF_CMAKE_ARGS.copy()   # Every option = OFF
    for flag in on_flags:
        args.extend(["-D", flag])          # Override specific options to ON
    return args
```

Dies stellt sicher, dass veraltete CMake-Cache-Werte aus einem früheren Build einer anderen Variante nicht in den aktuellen gelangen können.

### 4.3 IDF_TARGET-Absicherung

`prepare_build_dir()` in `common.py` schreibt eine Markerdatei `.idf_target` im Build-Verzeichnis. Vor jedem Build liest `_ensure_clean_build_dir()` den Marker und löscht das gesamte Build-Verzeichnis, wenn es für einen anderen Ziel-Chip erzeugt wurde. Auf diese Weise wird eine stillschweigende Kreuzkontamination der MCUs verhindert, wenn derselbe Host-Rechner kürzlich für eine andere ESP32-Variante gebaut hat.

### 4.4 Automatischer Neuaufbau von Factory-Artefakten

Reguläre Firmware-Varianten sind von Factory-Artefakten (benutzerdefinierte Bootloader-Binary, Partitionstabelle) abhängig, die von der Variante `factory_16mb` erzeugt werden. `copy_factory_artifacts()` prüft, ob `boards/esp32s3_8048s043c/Factory/installer/ESP3D-FACTORY_16MB/` eine Datei `bootloader_*.bin` enthält. Falls nicht — oder falls das Verzeichnis leer ist, weil `cmake/targets.cmake` es neu erzeugt hat, ohne den Build abzuschließen —, wird automatisch `build_variant(factory_16mb_config)` ausgeführt, bevor der reguläre Build fortgesetzt wird.

### 4.5 Zeichenfolge der Ressourcen-Variante

`resource_variant_string(cmake_args)` dekodiert die CMake-Flags zurück in das Zeichenformat, das von `generate_resources.py` verwendet wird (z. B. `16mb_wifi_grblhal`). Für die Factory-Variante (die keine Ressourcen-Partition für die UI besitzt) gibt sie `None` zurück, wodurch `generate_resources()` die Ressourcenerzeugung für diese Variante stillschweigend überspringt.

---

## 5. Komponentenreferenz

### 5.1 `variants.py`

#### `make_variant_args(*on_flags) → list[str]`

Erstellt die vollständige cmake-Argumentliste für eine Variante.

| Aspekt | Detail |
|---|---|
| **Eingabe** | Ein oder mehrere `"KEY=VALUE"`-Zeichenfolgen (die zu aktivierenden Flags) |
| **Ausgabe** | Flache `list[str]` aus `-D KEY=VALUE`-Paaren: zuerst alle Optionen OFF, dann die angeforderten Überschreibungen angehängt |
| **Nebeneffekte** | Keine — rein funktional |

```python
make_variant_args("ESP32S3_8048S043C=ON", "MEMORY_16_MB=ON", "WIFI_SERVICE=ON")
# → ["-D", "ESP32_PIBOT_CNC_PENDANT_V1=OFF", ..., "-D", "ESP32S3_8048S043C=ON",
#    "-D", "MEMORY_16_MB=ON", "-D", "WIFI_SERVICE=ON"]
```

#### `ROOT_CMAKE_OPTIONS`

Gesamtliste aller projektweiten CMake-Optionen. Nach Kategorien gruppiert:

| Kategorie | Optionen |
|---|---|
| Board-Auswahl | `ESP32S3_8048S043C`, `ESP32S3_4827S043C`, `ESP32S3_8048S050C`, … (15 Boards insgesamt) |
| Speichergröße | `MEMORY_4_MB`, `MEMORY_8_MB`, `MEMORY_16_MB` |
| PSRAM | `PSRAM_NONE`, `PSRAM_2_MB`, `PSRAM_4_MB`, `PSRAM_8_MB` |
| Firmware-Ziel | `TARGET_FW_FLUIDNC`, `TARGET_FW_GRBLHAL`, `TARGET_FW_GRBL`, `TARGET_FW_MARLIN`, `TARGET_FW_SMOOTHIEWARE`, `TARGET_FW_REPETIER`, `TARGET_FW_NONE` |
| Transportwege | `SERIAL_SERVICE`, `UART_EXT_SERVICE`, `USB_SERIAL_SERVICE`, `WIFI_SERVICE`, `BT_SERVICE`, `BT_SERIAL_SERVICE`, `BT_BLE_SERVICE` |
| Funktionen | `TFT_UI_SERVICE`, `SD_CARD_SERVICE`, `BUZZER_SERVICE`, `LUA_INTERPRETER_SERVICE`, `MDNS_SERVICE`, `SSDP_SERVICE`, `WEBUI_SERVER`, `SOCKET_CLIENT_SERVICE`, `UPDATE_SERVICE`, … |

#### `VARIANTS` und `FACTORY_VARIANTS`

Siehe [Abschnitt 6](#6-variantenkatalog) für die vollständige Tabelle.

---

### 5.2 `build_one.py`

#### `main()`

CLI-Einstiegspunkt. Nimmt einen positionalen Variantennamen sowie optionale Modus-Flags entgegen.

```
python build_one.py <variant_name> [--clean] [--check] [--dev] [--jobs=N]
```

| Flag | Verhalten |
|---|---|
| *(keine)* | Vollständiger Build der genannten Variante über `build_variant()` |
| `--clean` | Löscht die Build- und Installer-Verzeichnisse und beendet das Programm |
| `--check` | Überprüft die cmake-Konfiguration über `check_variant()`, ohne zu kompilieren |
| `--dev` | Unterdrückt `PROD_BUILD=ON` (Entwicklungs-Build) |
| `--jobs=N` | Setzt `CMAKE_BUILD_PARALLEL_LEVEL=N` für die parallele ninja-Kompilierung |

**Fehlerbehandlung**:
- Kein Variantenname → gibt die Verwendung und die verfügbaren Namen aus und beendet sich mit Code 1.
- Unbekannter Name → gibt den Fehler und die Liste der gültigen Namen aus und beendet sich mit Code 1.
- Build-/Check-Fehler → gibt den von `common.py` gelieferten Exit-Code ungleich null weiter.

---

### 5.3 `common.py`

#### `build_variant(config) → int`

Haupt-Build-Orchestrator. Gibt 0 bei Erfolg und einen Wert ungleich null bei jedem Fehler zurück.

**Pipeline** (in dieser Reihenfolge):

```
1. If --clean: wipe build dir + installer dir → return 0
2. prepare_build_dir()           — IDF_TARGET guard, create dir, write marker
3. generate_resources()          — produce ui_resources_*.bin + esp3d_ui_offsets.h
4. run_cmake_build()             — idf.py build
5. _show_size_report()           — idf.py size (informational, non-gating)
6. copy_factory_artifacts()      — auto-build factory_16mb if missing, copy to installer/
7. _copy_ui_resources_bin()      — copy ui_resources_*.bin to installer/
8. _package_user_resources_kit() — assemble standalone end-user kit
9. _log_firmware_artifacts()     — append timestamped record to installer_history.log
10. generate_flash_map()         — run flash_mgr.py --generate → *.json flash map
```

Wenn `cwd != REPO_ROOT` (also bei der Factory-Variante selbst), werden die Schritte 6–10 übersprungen, da der Factory-Build sein Installationsverzeichnis unabhängig davon erzeugt.

---

#### `check_variant(config) → int`

Validierung im Trockenlauf. Führt `idf.py reconfigure` aus (nur die CMake-Konfigurationsphase), um CMake-Fehler zu erkennen, ohne etwas zu kompilieren. Nützlich für CI-Vorabprüfungen oder zur schnellen Überprüfung neuer Variationsdefinitionen.

---

#### `prepare_build_dir(build_dir)`

Stellt sicher, dass `build_dir` existieren kann und zum erwarteten IDF-Ziel (`esp32s3`) gehört. Delegiert an `_ensure_clean_build_dir()`, das `.idf_target` liest und das Verzeichnis löscht, wenn das gespeicherte Ziel nicht mit `EXPECTED_IDF_TARGET` übereinstimmt. Muss **vor** `generate_resources()` aufgerufen werden, bevor Dateien nach `build_dir` geschrieben werden, damit die Markerdatei vorhanden ist, wenn cmake startet.

---

#### `generate_resources(cmake_args, build_dir) → int`

Dekodiert `cmake_args` über `resource_variant_string()` in eine Ressourcen-Variations-Zeichenkette und ruft dann auf:

```bash
python tools/build_scripts/generate_resources.py \
    --variant <variant>          \
    --resolution res_800_480     \
    --partition-csv boards/esp32s3_8048s043c/partitions_16mb.csv \
    --out <build_dir>            \
    [--board-resources boards/esp32s3_8048s043c/resources/]
```

Das Argument `--board-resources` wird nur angehängt, wenn `boards/esp32s3_8048s043c/resources/` existiert, sodass zusätzlich zu den gemeinsamen Standardressourcen optionale, board-spezifische Überschreibungen für Icons/Schriften/Designs möglich sind. Gibt 0 zurück (wird still übersprungen) für Varianten ohne erkannte Ressourcen-Variante (z. B. Factory).

---

#### `copy_factory_artifacts(cmake_args) → int`

1. Prüft `boards/esp32s3_8048s043c/Factory/installer/ESP3D-FACTORY_16MB/` auf eine `bootloader_*.bin` (`_factory_artifacts_complete()`).
2. Wenn sie fehlt oder das Verzeichnis leer ist: ruft `_build_missing_factory()` auf, welche die passende Factory-Konfiguration aus `FACTORY_VARIANTS` sucht und dafür einen vollständigen `build_variant()` ausführt.
3. Kopiert alle Artefakte (ohne `size_report.txt`) nach `installer/<config_name>/`.
4. Hängt einen `FACTORY`-Logabschnitt an `installer_history.log` an.

---

#### `build_config_name(cmake_args) → str`

Leitet den Namen des Installer-Unterverzeichnisses aus den cmake-Flags ab. Format:
```
ESP32S3_8048S043C_<memory>_<radio>_<firmware>
```

- `ESP32S3_8048S043C_16MB_wifi_fluidnc`
- `ESP32S3_8048S043C_16MB_serial_grbl`
- `ESP32S3_8048S043C_16MB_bt_serial_grblhal`

---

#### `resource_variant_string(cmake_args) → str | None`

Ordnet die cmake-Flags der Variantenzeichenkette aus `generate_resources.py` zu. Format: `<mem>mb_<transport>_<firmware>`.

| cmake-Flags auf ON gesetzt | Variantenzeichenkette der Ressourcen |
|---|---|
| `MEMORY_16_MB`, `WIFI_SERVICE`, `TARGET_FW_FLUIDNC` | `16mb_wifi_fluidnc` |
| `MEMORY_16_MB`, `TARGET_FW_GRBL` (kein explizites Funkmodul) | `16mb_serial_grbl` |
| `MEMORY_16_MB`, `BT_SERIAL_SERVICE`, `TARGET_FW_GRBLHAL` | `16mb_bt_serial_grblhal` |
| `MEMORY_16_MB`, `BT_BLE_SERVICE`, `TARGET_FW_FLUIDNC` | `16mb_bt_ble_fluidnc` |
| Factory-Variante (keine erkannte mem/fw-Kombination) | `None` — Ressourcenerzeugung übersprungen |

---

#### `run_cmake_build(cmake_args, cwd, build_dir) → int`

Stellt zusammen und führt aus:
```bash
python $IDF_PATH/tools/idf.py -B <build_dir> <cmake_args> [-D PROD_BUILD=ON] build
```

Umgebungs-Overrides, die auf den Subprozess angewendet werden:
- `IDF_TARGET=esp32s3` — erzwingt das korrekte Ziel, unabhängig von einer beliebigen VS Code / Shell-Einstellung.
- `CMAKE_BUILD_PARALLEL_LEVEL=N` — wird gesetzt, wenn `--jobs=N` in `sys.argv` vorhanden ist (wird von `build_mgr.py` weitergereicht).

`PROD_BUILD=ON` wird angehängt, sofern `--dev` nicht in `sys.argv` enthalten ist.

---

#### `generate_flash_map(config)`

Ruft `tools/flash_scripts/flash_mgr.py --variant-dir <installer_dir> --generate` auf (mit optionalem `--flash-params boards/esp32s3_8048s043c/flash_params.json`). Erzeugt die JSON-Flash-Map der Variante, die vom Web-Installer und von `flash_mgr` verwendet wird.

---

#### `_package_user_resources_kit(cmake_args, build_dir, installer_dir) → int`

Sucht die von `generate_resources.py` geschriebene Datei `ui_resources_manifest_*.json` und ruft auf:
```bash
python tools/build_scripts/package_user_resources_kit.py \
    --variant <variant>         \
    --manifest <manifest_path>  \
    --out installer/<config>/ui_resources_kit/
```

Erzeugt ein eigenständiges Verzeichnis (kein Klonen des Repositorys erforderlich), mit dem Endbenutzer Icons, Schriftarten und Designfarben über die SD-Karte anpassen können. Siehe [Build,_Resource_&_Development_Toolchain.md](Build_and_Development_Tools.md).

---

#### Unterstützende Hilfsfunktionen

| Funktion | Zweck |
|---|---|
| `ensure_idf_py()` | Validiert, dass `idf.py` unter `IDF_PATH` existiert; endet mit einem Fehler, falls es fehlt |
| `clean_build_dir(build_dir)` | `shutil.rmtree` auf `build_dir` |
| `parse_cmake_flags(cmake_args)` | Parst eine flache `-D KEY=VALUE`-Liste in ein `{KEY: VALUE}`-Dict |
| `run_cmake_check(cmake_args, cwd, build_dir)` | Führt `idf.py reconfigure` für `check_variant()` aus |
| `_show_size_report(build_dir, cwd)` | Führt `idf.py size` aus — rein informativ, ohne Auswirkung auf den Build |
| `installer_dir_for(config)` | Gibt den Pfad zum Installer-Ausgabeverzeichnis für ein Config-Dict zurück |
| `_factory_artifacts_complete(source_dir)` | Gibt `True` zurück, nur wenn das Verzeichnis existiert **und** eine `bootloader_*.bin` enthält |
| `_build_missing_factory(source_dir)` | Ermittelt und baut die Factory-Variante, deren Installer-Verzeichnis zu `source_dir` passt |
| `_copy_ui_resources_bin(build_dir, installer_dir)` | Kopiert `ui_resources_*.bin` vom Build-Verzeichnis zum Installer-Verzeichnis |
| `_log_firmware_artifacts(...)` | Hängt einen mit Zeitstempel versehenen `FIRMWARE`-Abschnitt an `installer_history.log` an |
| `_get_jobs_env_value()` | Parst `--jobs=N` aus `sys.argv` für `CMAKE_BUILD_PARALLEL_LEVEL` |

---

## 6. Variantenkatalog

### Reguläre Firmware-Varianten (`VARIANTS`)

| Name | Speicher | Funk | CNC-Firmware | Zusätzliche Dienste | Build-Verzeichnis |
|---|---|---|---|---|---|
| `16mb_wifi_fluidnc` | 16 MB | WiFi | FluidNC | Serial, mDNS, Socket Client, Lua, Update | `build/esp32s3_8048s043c_16mb_wifi_fluidnc/` |
| `16mb_serial_fluidnc` | 16 MB | seriell | FluidNC | Update | `build/esp32s3_8048s043c_16mb_serial_fluidnc/` |
| `16mb_serial_grbl` | 16 MB | seriell | GRBL | Update | `build/esp32s3_8048s043c_16mb_serial_grbl/` |
| `16mb_wifi_grblhal` | 16 MB | WiFi | grblHAL | Serial, mDNS, Socket Client, Lua, Update | `build/esp32s3_8048s043c_16mb_wifi_grblhal/` |

Alle regulären Varianten aktivieren `TFT_UI_SERVICE=ON` und `TFT_TOUCH_SERVICE=ON`.

### Factory-Varianten (`FACTORY_VARIANTS`)

| Name | Speicher | CWD | Build-Verzeichnis |
|---|---|---|---|
| `factory_16mb` | 16 MB | `boards/esp32s3_8048s043c/Factory/` | `boards/esp32s3_8048s043c/Factory/build/factory_16mb/` |

Die Factory-Variante erzeugt die benutzerdefinierten Artefakte für Bootloader und Partitionstabelle, von denen alle regulären Varianten abhängen. Sie läuft aus dem Unterverzeichnis `Factory/` und erzeugt ihre eigene Installer-Ausgabe unter `Factory/installer/ESP3D-FACTORY_16MB/`. Details zur Factory-Anwendung finden Sie in [esp32s3_8048s043c_factory.md](esp32s3_8048s043c_factory.md).

---

## a14 Build-Änderungen

- Der Name des Installer-Verzeichnisses kommt von CMake (`cmake/build_config_name.cmake`, das die Log-Stufe `_LOG_<LEVEL>` anhängt): `installer_config_name(cmake_args, build_dir)` liest `<build_dir>/build_config_name.txt` und greift vor jedem Configure auf `build_config_name()` zurück; `copy_factory_artifacts(cmake_args, build_dir)` verwendet es ebenfalls.
- `build_config_name()` (ohne Log-Suffix) wird als `--build-name` an `generate_resources.py` übergeben, damit ein Ressourcen-Binary zur Variante passt, mit oder ohne Logs (Build-Trailer, siehe [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)).
- Neue Variante `16mb_serial_marlin` (Marlin-Grundlage, `TARGET_FW_MARLIN=ON`).
- `components/bsp/lv_conf.h` wird für LVGL 9.6 neu erzeugt (siehe [Board_Support_Packages.md](Board_Support_Packages.md)).

---

## 7. Ablauf des Build-Prozesses

```mermaid
flowchart TD
    CLI(["python build_one.py variant_name [flags]"])
    CLI --> LOOKUP["Varianten-Dict aus VARIANTS + FACTORY_VARIANTS nachschlagen"]
    LOOKUP --> MODE{Flag?}

    MODE -- "--check" --> CHECK["check_variant()\nidf.py reconfigure\nvalidate cmake only"]
    CHECK --> CHKRES{Ergebnis}
    CHKRES -- 0 --> CHKOK(["OK"])
    CHKRES -- "nicht 0" --> CHKFAIL(["FAILED"])

    MODE -- "--clean" --> CLEAN["Clean build_dir\nClean installer_dir\nIf factory cwd: also clean parent build dir"]
    CLEAN --> CLEANOK(["Fertig - keine Artefakte erstellt"])

    MODE -- "Build" --> PREP["prepare_build_dir()\nIDF_TARGET-Prüfung\nVerzeichnis erstellen + .idf_target-Marker schreiben"]
    PREP --> GENRES["generate_resources()\nresource_variant_string() dekodieren\ngenerate_resources.py ausführen\n--variant --resolution --partition-csv --out"]
    GENRES --> RESOK{rc == 0?}
    RESOK -- nein --> FAILRES(["FEHLGESCHLAGEN\nGenerierung der UI-Ressourcen"])
    RESOK -- ja --> BUILD["run_cmake_build()\nidf.py -B build_dir ... build\nUmgebung: IDF_TARGET=esp32s3, PROD_BUILD=ON"]
    BUILD --> BUILDOK{rc == 0?}
    BUILDOK -- nein --> FAILBUILD(["FEHLGESCHLAGEN\ncmake/ninja-Build"])
    BUILDOK -- ja --> SIZE["_show_size_report()\nidf.py size  (nur Information)"]

    SIZE --> FACTCHECK{cwd == REPO_ROOT?}
    FACTCHECK -- "factory variant\ncwd = Factory/" --> DONE

    FACTCHECK -- "reguläre Variante" --> COPYFACT["copy_factory_artifacts()\nCheck Factory/installer/ESP3D-FACTORY_16MB/\n_factory_artifacts_complete()"]
    COPYFACT --> FACTPRES{bootloader_*.bin\npresent?}
    FACTPRES -- nein --> AUTOBUILD["_build_missing_factory()\nLookup factory config\nRun build_variant(factory_16mb)"]
    AUTOBUILD --> COPYFACT2["Copy bootloader, partitions, ota_data\nto installer/config_name/ dir"]
    FACTPRES -- ja --> COPYFACT2
    COPYFACT2 --> VERIFYBL["Verify bootloader in installer/\nPrint file size to console"]
    VERIFYBL --> COPYUI["_copy_ui_resources_bin()\nCopy ui_resources_*.bin\nfrom build_dir to installer/"]
    COPYUI --> KITPACK["_package_user_resources_kit()\nui_resources_manifest_*.json finden\npackage_user_resources_kit.py ausführen\n--out installer/config/ui_resources_kit/"]
    KITPACK --> LOGARTS["_log_firmware_artifacts()\nFIRMWARE-Abschnitt anhängen\nan installer_history.log"]
    LOGARTS --> FLASHMAP["generate_flash_map()\nflash_mgr.py --generate\n*.json-Flash-Map erstellen"]
    FLASHMAP --> DONE(["OK"])
```

---

## 8. Datenfluss: Zusammenstellung der Artefakte

```mermaid
flowchart LR
    subgraph "cmake-Flag-Quelle"
        FLAGS["VARIANTS / FACTORY_VARIANTS\ndicts in variants.py"]
    end

    subgraph "generate_resources.py"
        RESGEN["ui_resources_*.bin\nesp3d_ui_offsets.h\nui_resources_manifest_*.json"]
    end

    subgraph "idf.py build"
        IDFBUILD["firmware.bin\nfirmware.elf\n*.map"]
    end

    subgraph "Factory build (factory_16mb)"
        FACTBUILD["bootloader_16MB.bin\npartitions_16MB.bin\nota_data_initial.bin"]
    end

    subgraph "package_user_resources_kit.py"
        KITBUILD["ui_resources_kit/\n  build_ui_resources_from_manifest.py\n  resources_config.py\n  *.png  *.ttf  *.fnt"]
    end

    subgraph "flash_mgr.py --generate"
        FLASHMAP["ESP32S3_8048S043C_16MB_*.json\nflash address map"]
    end

    subgraph "installer/ESP32S3_8048S043C_16MB_radio_fw/"
        INSTALLER["bootloader_16MB.bin\npartitions_16MB.bin\nota_data_initial.bin\nfirmware.bin\nui_resources_*.bin\n*.json flash map\nui_resources_kit/\ninstaller_history.log"]
    end

    FLAGS -->|"cmake-Argumente"| RESGEN
    FLAGS -->|"cmake-Argumente"| IDFBUILD
    FLAGS -->|"make_variant_args"| FACTBUILD
    RESGEN --> INSTALLER
    IDFBUILD --> INSTALLER
    FACTBUILD --> INSTALLER
    KITBUILD --> INSTALLER
    FLASHMAP --> INSTALLER
    RESGEN -->|"Manifest-JSON"| KITBUILD
    INSTALLER -->|"Pfad des Variantenverzeichnisses"| FLASHMAP
```

---

## 9. Abhängigkeiten zwischen Modulen

```mermaid
graph TD
    subgraph "esp32s3_8048s043c_build_scripts (dieses Modul)"
        BO["build_one.py"]
        CM["common.py"]
        VA["variants.py"]
    end

    subgraph "Board-Geschwister"
        FAC["esp32s3_8048s043c_factory\nFactory app + custom bootloader"]
        BSP["esp32s3_8048s043c_bsp\nBoard Support Package"]
    end

    subgraph "Gemeinsame Build-Tools"
        GENRES["generate_resources.py\n(tools/build_scripts)"]
        KITPKG["package_user_resources_kit.py\n(tools/build_scripts)"]
        BLDMGR["build_mgr.py\n(tools/build_scripts)"]
    end

    subgraph "Runtime-Tools"
        ESPIDF["idf.py  (ESP-IDF v5.4.3)"]
        FLASHMGR["flash_mgr.py\n(tools/flash_scripts)"]
    end

    BO --> CM
    BO --> VA
    CM --> VA
    CM --> GENRES
    CM --> KITPKG
    CM --> FLASHMGR
    CM --> ESPIDF
    CM -->|"Automatisches Auslösen, wenn Artefakte fehlen"| FAC
    BLDMGR -->|"subprocess: python build_one.py"| BO
    FAC -->|"Bootloader + Binärdateien der Partitionstabelle"| CM
    BSP -->|"von idf.py in die Firmware kompiliert"| ESPIDF
```

**Beziehung zu `build_mgr.py`**: Das übergeordnete Skript `build_mgr.py` aus [Build,_Resource_&_Development_Toolchain.md](Build_and_Development_Tools.md) koordiniert Stapel-Builds über mehrere Boards und Varianten, indem es das `build_one.py` jedes Boards als Subprozess aufruft und `--jobs=N` für die parallele Kompilierung übergibt. Dieses Modul ist dafür ausgelegt, entweder direkt von einem Entwickler oder als Subprozess von `build_mgr.py` aufgerufen zu werden.

---

## 10. Verwendung

### Eine einzelne Variante bauen

```bash
cd boards/esp32s3_8048s043c/build_scripts

python build_one.py 16mb_wifi_fluidnc
python build_one.py 16mb_serial_grbl
python build_one.py factory_16mb
```

### Alle verfügbaren Varianten auflisten

```bash
python build_one.py
```

Ausgabe:
```
Usage: build_one.py <variant_name> [--clean] [--check]
Available variants:
  factory_16mb
  16mb_wifi_fluidnc
  16mb_serial_fluidnc
  16mb_serial_grbl
  16mb_wifi_grblhal
```

### Vor dem/neuen Erstellen bereinigen

```bash
python build_one.py 16mb_wifi_fluidnc --clean   # wipe artifacts only
python build_one.py 16mb_wifi_fluidnc            # then build fresh
```

### cmake-Konfiguration ohne Kompilieren prüfen

```bash
python build_one.py 16mb_wifi_grblhal --check
```

### Entwickler-Build (`PROD_BUILD=ON` überspringen)

```bash
python build_one.py 16mb_serial_fluidnc --dev
```

### Parallele Kompilierung

```bash
python build_one.py 16mb_wifi_fluidnc --jobs=8
```

### Erforderliche Umgebung

```bash
# ESP-IDF must be activated before running any build
. $IDF_PATH/export.sh          # Linux / macOS
%IDF_PATH%\export.bat          # Windows

# IDF_PATH must point to ESP-IDF v5.4.3
export IDF_PATH=/path/to/esp-idf
```

Wenn `IDF_PATH` nicht gesetzt ist, greift `common.py` auf `C:\Users\luc\esp\v5.4.3\esp-idf` zurück und endet mit einer deutlichen Fehlermeldung, falls `idf.py` dort nicht gefunden wird.

---

## 11. Board-Konstanten und Umgebung

| Konstante | Wert | Zweck |
|---|---|---|
| `RESOLUTION` | `res_800_480` | Wird an `generate_resources.py` übergeben — wählt Bild-/Schriftskalierung für das 800×480-Panel |
| `EXPECTED_IDF_TARGET` | `esp32s3` | Wird in die Markerdatei `.idf_target` geschrieben; Abweichungen lösen eine vollständige Bereinigung des Build-Verzeichnisses aus |
| `_TARGET_MARKER` | `.idf_target` | Dateiname der IDF-Target-Schutzdatei pro Build-Verzeichnis |
| `PROD_BUILD=ON` | CMake-Definition | Wird angewendet, sofern das Flag `--dev` nicht gesetzt ist; aktiviert die Produktionsoptimierungen in `cmake/` |
| Unterverzeichnis des Factory-Installers | `ESP3D-FACTORY_16MB` | Fest kodierter Name, der zum Ausgabepfad in `cmake/targets.cmake` für den Factory-Build passt |

### Aufbau des Build-Verzeichnisses

```
<REPO_ROOT>/
├── build/
│   ├── esp32s3_8048s043c_16mb_wifi_fluidnc/       ← idf.py -B target
│   │   ├── .idf_target                             ← "esp32s3"
│   │   ├── esp3d_ui_offsets.h                      ← generate_resources output
│   │   ├── ui_resources_16mb_wifi_fluidnc.bin
│   │   ├── ui_resources_manifest_16mb_wifi_fluidnc.json
│   │   └── ... (cmake / ninja artifacts)
│   └── esp32s3_8048s043c_16mb_serial_grbl/
│       └── ...
│
├── installer/
│   └── ESP32S3_8048S043C_16MB_wifi_fluidnc/
│       ├── firmware.bin                             ← from idf.py build
│       ├── bootloader_16MB.bin                      ← from factory_16mb build
│       ├── partitions_16MB.bin                      ← from factory_16mb build
│       ├── ota_data_initial.bin                     ← from factory_16mb build
│       ├── ui_resources_16mb_wifi_fluidnc.bin       ← from generate_resources
│       ├── ESP32S3_8048S043C_16MB_wifi_fluidnc.json ← from flash_mgr
│       ├── ui_resources_kit/                        ← from package_user_resources_kit
│       └── installer_history.log
│
└── boards/esp32s3_8048s043c/
    └── Factory/
        └── installer/
            └── ESP3D-FACTORY_16MB/                  ← factory build output (source)
                ├── bootloader_16MB.bin
                ├── partitions_16MB.bin
                └── ota_data_initial.bin
```

## Siehe auch

- **[esp32s3_8048s043c_bsp.md](esp32s3_8048s043c_bsp.md)** — Board Support Package: ST7262 RGB-Display-Treiber, GT911 Touch, LVGL-Initialisierung, vsync-basierter Flush-Callback, SD-Arbitrierung mit `bsp_accessFs`/`bsp_releaseFs`
- **[esp32s3_8048s043c_factory.md](esp32s3_8048s043c_factory.md)** — Factory-Anwendung: Touch-Kalibrierungs-UI, SD-Update-Ablauf, OTA-Partitionverwaltung, benutzerdefinierte Bootloader-Hooks
- **[Build,_Resource_&_Development_Toolchain.md](Build_and_Development_Tools.md)** — Gemeinsame Build-Tools: `build_mgr.py` (Batch-Builds), `generate_resources.py` (UI-Ressourcen-Partition), `package_user_resources_kit.py`, Skripte zur Größenberichterstattung
- **[esp32s3_4827s043c_build_scripts.md](esp32s3_4827s043c_build_scripts.md)** — Build-Skripte des Schwester-Boards (gleiche Drei-Datei-Struktur, andere Displayauflösung und Varianten)
- **[esp32s3_8048_touch_lcd_7_build_scripts.md](esp32s3_8048_touch_lcd_7_build_scripts.md)** — Schwester-Board mit 800×480, gleichem RGB-Panel-Typ, aber anderem BSP
- **[docs/guides/board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md)** — Build-Leitfaden auf Projektebene: IDF-Setup, Feature-Flags, Partitionsstrategie
- **[docs/ui_resources/development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md)** — Format der UI-Ressourcen-Partition, API von `generate_resources.py`, SD-Karten-Update-Workflow
