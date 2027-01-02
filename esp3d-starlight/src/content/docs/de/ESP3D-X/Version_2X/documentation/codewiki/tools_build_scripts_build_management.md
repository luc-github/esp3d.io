---
title: "Build-Verwaltung — Build-Skripte"
---

# Build-Verwaltung — Build-Skripte

## Einführung

Das Modul `tools_build_scripts_build_management` ist die zentrale Orchestrierungsschicht für das Erstellen, Bereinigen, Validieren und die Berichterstellung aller board-spezifischen Firmware-Varianten im Projekt Pibot CNC Pendant. Es stellt sowohl eine Kommandozeilen- als auch eine interaktive Terminal-Schnittstelle bereit, um ESP-IDF-Firmware-Builds für mehrere Boards und Varianten zu verwalten, die Konsistenz der CMake-Optionen über alle Board-Build-Skripte hinweg durchzusetzen und nach dem Build Berichte zu Speicher- und Flash-Größen zu sammeln.

Dieses Modul ist Teil des umfangreicheren Toolkits [`tools_build_scripts`](tools_build_scripts.md). Zur Generierung von UI-Ressourcen siehe [`tools_build_scripts_ui_resources`](tools_build_scripts_ui_resources.md). Für andere Build-Dienstprogramme siehe [`tools_build_scripts_utilities`](tools_build_scripts_utilities.md).

---

## Architektur

Das Modul besteht aus vier Python-Skripten, die als Pipeline zusammenarbeiten:

```mermaid
graph TD
    A["build_mgr.py\nOrchestrator"] -->|"Überprüft vor jedem Build"| B["validate_build_scripts.py\nCMake-Optionsprüfung"]
    A -->|"Leitet je Variante weiter"| C["boards/&lt;board&gt;/build_scripts/build_one.py\nBuilder pro Board"]
    A -->|"Analyse nach dem Build"| D["size_report.py\nHilfsprogramm für Größenmetriken"]
    A -->|"Nachdem alle Builds abgeschlossen sind"| E["aggregate_size_summary.py\nAggregator für Zusammenfassungen"]
    D -->|"Schreibt"| F["installer/&lt;variant&gt;/size_report.txt"]
    E -->|"Liest und zusammenführt"| F
    E -->|"Schreiben"| G["installer/size_summary.txt"]
```

### Rollen der Komponenten

| Skript | Rolle |
|---|---|
| `build_mgr.py` | Orchestrator auf oberster Ebene: CLI- und interaktiver Modus, Erkennung der Varianten, Build-Weiterleitung, Erstellung der Zusammenfassung |
| `validate_build_scripts.py` | Prüfer vor dem Build: kontrolliert, ob `ROOT_CMAKE_OPTIONS` in der `variants.py` jedes Boards mit der `CMakeLists.txt` im Wurzelverzeichnis übereinstimmt |
| `size_report.py` | Helfer nach dem Build: führt `idf.py size` aus, parst die Ergebnisse (JSON mit Text-Fallback) und schreibt Berichte pro Variante |
| `aggregate_size_summary.py` | Eigenständiger Aggregator: liest alle `size_report.txt`-Dateien erneut von der Festplatte ein und schreibt eine einheitliche `size_summary.txt` |

---

## Varianten-Erkennung

Board-Varianten sind in `build_mgr.py` **nicht hartcodiert**. Der Manager erkennt sie dynamisch, indem er das Verzeichnis `boards/` nach der `build_scripts/variants.py` jedes Boards durchsucht. So bleibt der Orchestrator von board-spezifischen Details entkoppelt.

```mermaid
flowchart TD
    Start(["collect_variants()"])
    Start --> ListBoards["Verzeichnis boards/ auflisten"]
    ListBoards --> ForEachBoard["Für jedes Board-Verzeichnis"]
    ForEachBoard --> CheckFiles{"Gibt es variants.py und\nbuild_one.py?"}
    CheckFiles -->|Nein| Skip["Board überspringen"]
    Skip --> ForEachBoard
    CheckFiles -->|Ja| LoadMod["Modul variants.py laden"]
    LoadMod --> MergeVars["Dicts FACTORY_VARIANTS + VARIANTS zusammenführen\n(Einträge aus FACTORY_VARIANTS zuerst)"]
    MergeVars --> RegisterTargets["Schlüssel 'board/variant'\nin targets-Dict registrieren"]
    RegisterTargets --> AliasCheck{"Kurzalias bereits\nin aliases vorhanden?"}
    AliasCheck -->|Nein| AddAlias["Kurzalias → Eintrag hinzufügen"]
    AliasCheck -->|Ja| MarkAmbiguous["Mark alias → None\n(ambiguous)"]
    AddAlias --> ForEachBoard
    MarkAmbiguous --> ForEachBoard
    ForEachBoard --> Return(["Return (targets, aliases)"])
```

Jedes erkannte Ziel wird unter zwei Schlüsseln gespeichert:

- **Vollständiger Schlüssel**: `"board_name/variant_name"` — immer eindeutig, direkt über die CLI verwendbar.
- **Alias-Schlüssel**: `"variant_name"` — ein Alias in Kurzform. Auf `None` gesetzt (mehrdeutig), wenn derselbe Variationsname auf mehreren Boards vorkommt; der Benutzer muss in diesem Fall die vollständige Form `board/variant` verwenden.

Die `variants.py`-Dateien der Boards definieren zwei Dicts, die bei der Erkennung verwendet werden:

| Dict | Zweck |
|---|---|
| `FACTORY_VARIANTS` | Fabrik-Firmware-Varianten (Bootloader, Partitionen, OTA-Initial-Image) |
| `VARIANTS` | Normale Anwendungs-Firmware-Varianten |

Siehe die Dokumentation zu [Board Support Packages](Board_Support_Packages.md) für die Struktur der Board-spezifischen `variants.py`, `common.py` und `build_one.py`.

---

## Build-Pipeline

### Vollständiger Orchestrierungsablauf

```mermaid
sequenceDiagram
    participant User
    participant build_mgr as build_mgr.py
    participant validate as validate_build_scripts.py
    participant build_one as build_one.py (pro Board)
    participant idf as idf.py (ESP-IDF)
    participant size_report as size_report.py
    participant aggregate as aggregate_size_summary.py

    User->>build_mgr: --build_all / --build_board / --build_variant
    build_mgr->>validate: run_validation()
    validate->>validate: ROOT_CMAKE_OPTIONS aus allen variants.py-Dateien parsen
    validate->>validate: OPTION()-Deklarationen aus CMakeLists.txt parsen
    validate-->>build_mgr: OK (return 0) oder exit(1) bei Nichtübereinstimmung

    build_mgr->>build_mgr: collect_variants(), dann die ausgewählten Ziele auflösen
    build_mgr->>build_mgr: Sortierung: Zuerst FACTORY_VARIANTS, dann nach Board-/Variantenname

    loop Für jede ausgewählte Variante
        build_mgr->>build_one: subprocess python build_one.py variant [--dev] [--jobs=N]
        build_one->>idf: idf.py build (CMake-Konfiguration + Kompilierung + Linken)
        idf-->>build_one: ELF- und Binärartefakte
        build_one-->>build_mgr: returncode 0 = Erfolg

        alt Build erfolgreich
            build_mgr->>size_report: run_idf_size_json(build_dir, cwd)
            size_report->>idf: idf.py -B build_dir size --format json --output-file tmp.json
            idf-->>size_report: JSON-Metriken (oder Text-Fallback)
            size_report-->>build_mgr: Dict[str, Optional[int]] metrics
            build_mgr->>size_report: write_variant_report(installer_dir, label, metrics)
            size_report-->>size_report: installer/variant/size_report.txt geschrieben
            Note over build_mgr: Nur für normale Varianten: copy_factory_artifacts()<br/>erneut aufrufen, um Dateien wiederherzustellen, die durch den erneuten Lauf von idf.py size cmake überschrieben wurden
        else Build fehlgeschlagen
            build_mgr->>build_mgr: _write_failed_variant_report(installer_dir, label)
            Note over build_mgr: Schreibt FAILED-Marker, damit der Aggregator den Fehler erkennt
        end
    end

    build_mgr->>aggregate: aggregate_size_summary.main()
    aggregate->>aggregate: installer/ durchlaufen und alle size_report.txt-Dateien parsen
    aggregate->>size_report: write_summary(repo_root, reports)
    aggregate-->>build_mgr: Pfad zu installer/size_summary.txt

    build_mgr-->>User: Tabelle zur Build-Zusammenfassung und Prozess-Exit-Code
```

### Sortierreihenfolge der Varianten

`run_all()` sortiert die ausgewählten Ziele so, dass **Fabrikvarianten immer vor den normalen Varianten gebaut werden**. Dies stellt sicher, dass die Artefakte für Bootloader, Partitionstabelle und OTA-Initial-Image existieren, bevor ein normaler Installer versucht, sie zu bündeln.

```python
# Sort key in run_all(): factory variants → 0, others → 1; then board name, then variant name
selected = sorted(selected, key=lambda e: (0 if "factory" in e[2] else 1, e[1], e[2]))
```

---

## Validierung der CMake-Optionen

Vor jedem Build oder jeder Prüfung führt `build_mgr.py` bedingungslos `validate_build_scripts.py` aus (nur bei `--list` wird es übersprungen). Dies verhindert vergeudete Kompilierzeit, wenn ein Build-Skript auf eine CMake-Option verweist, die in `CMakeLists.txt` nicht existiert, was stillschweigend eine falsch konfigurierte Firmware erzeugen würde.

```mermaid
flowchart TD
    A(["validate_build_scripts.main()"])
    A --> B["collect_root_option_table()\nParse ROOT_CMAKE_OPTIONS = [...]\nfrom every boards/*/build_scripts/variants.py"]
    B --> C["collect_cmake_options()\nParse OPTION(NAME ...) lines\nfrom root CMakeLists.txt"]
    C --> D{"ROOT_CMAKE_OPTIONS\nmatches CMakeLists.txt?"}
    D -->|"Missing options\nin CMake but not in list"| E["Meldung: In ROOT_CMAKE_OPTIONS fehlend"]
    D -->|"Stale options\nin list but not in CMake"| F["Meldung: Veraltete Einträge"]
    E --> Z["return 1 → build_mgr beendet sich, bevor ein Build ausgeführt wird"]
    F --> Z
    D -->|Mengen stimmen überein| G["collect_build_script_paths()\nAll *.py in boards/*/build_scripts/\nexcluding common.py"]
    G --> H["extract_used_options(path)\nRegex: -DOPTION= patterns\nin each build script"]
    H --> I{"Alle -D-Optionen\nin ROOT_CMAKE_OPTIONS?"}
    I -->|"Ungültige Optionen gefunden"| J["Nicht unterstützte CMake-Optionen\npro Skriptdatei melden"]
    J --> Z
    I -->|"Alle gültig"| K["Ausgabe: OK - konsistent"]
    K --> Return(["return 0"])
```

**Ausschlüsse bei der Validierung**: `PROD_BUILD` ist von der Prüfung ausgenommen. Es wird direkt von `build_mgr.py` selbst verwaltet (zum Dispatch-Zeitpunkt injiziert, nicht über `ROOT_CMAKE_OPTIONS` des Boards).

### Was wird validiert

| Prüfung | Quelle A | Quelle B | Fehlerbedingung |
|---|---|---|---|
| Vollständigkeit der Optionen | Namen von `CMakeLists.txt` `OPTION(...)` | `ROOT_CMAKE_OPTIONS`-Listen in allen `variants.py` | Option in CMake, aber in keiner Board-Liste |
| Veraltete Optionen | `ROOT_CMAKE_OPTIONS` in `variants.py` | Namen von `CMakeLists.txt` `OPTION(...)` | Option in Board-Liste, aber aus CMake entfernt |
| Skriptkorrektheit | `-D<OPTION>=` in einem `*.py`-Build-Skript verwendet | Vereinigungsmenge von `ROOT_CMAKE_OPTIONS` | Skript verwendet eine Option, die in CMake nicht deklariert ist |

---

## Größenausgabe

Nach jedem erfolgreichen Build sammelt `build_mgr.py` Speicher- und Flash-Nutzungsmetriken über `size_report.py` und schreibt einen menschenlesbaren Bericht.

### Ablauf der Metrikerfassung

```mermaid
flowchart TD
    A["run_idf_size_json(build_dir, cwd)"]
    A --> B["IDF_TARGET aus\nCMakeCache.txt in build_dir lesen"]
    B --> C["IDF_TARGET in der Subprocess-Umgebung setzen\nÜberschreibt eine veraltete Shell-Variable"]
    C --> D["Ausführen: idf.py -B build_dir size\n--format json --output-file tmp.json"]
    D --> E{"JSON-Ausgabe\nerfolgreich geschrieben?"}
    E -->|Ja| F["_extract_from_json(data)\nFlaches JSON-Dict parsen"]
    E -->|"Nein / returncode != 0"| G["Fallback: idf.py -B build_dir size\nKlartextausgabe"]
    G --> H["_parse_text_size_output(stdout)\nRegex für ASCII- oder Unicode-Tabelle"]
    F --> I["Dict: dram_used, dram_total, dram_free\niram_used, iram_total, iram_free\nflash_code, flash_data"]
    H --> I
    I --> J["write_variant_report(installer_dir, label, metrics)\nSchreibt installer/variant/size_report.txt"]
```

### Behandlung der Chip-Architektur

Der Größen-Reporter verarbeitet zwei ESP32-RAM-Architekturen transparent:

| Architektur | Repräsentative Chips | JSON-Schlüssel | Zugeordnet zu |
|---|---|---|---|
| Getrenntes DRAM + IRAM | ESP32 | `dram_total`, `iram_total` | `dram_*` und `iram_*` getrennt |
| Kombiniertes DIRAM | ESP32-S3, ESP32-C3 | `diram_total` | Zugeordnet zu `dram_*` (das begrenzte Heap-Budget) |

### Isolierung von IDF_TARGET

`run_idf_size_json()` liest den Zielchip direkt aus `CMakeCache.txt` und übergibt ihn als `IDF_TARGET` an die Umgebung des Subprozesses. Dadurch wird eine gegenseitige Kontamination verhindert, wenn mehrere Boards (die unterschiedliche Chips zum Ziel haben können) in einer einzigen Sitzung gebaut werden, ohne die Shell-Variablen zwischen den Boards zu löschen.

### Berichtsformat pro Variante

Geschrieben nach `installer/<variant>/size_report.txt`:

```
Size report for pibot_pendant_v1_0/8mb_wifi_fluidnc
======================================================================
DRAM         used=      80,596  total=     180,736  free=     100,140 (44.59%)
IRAM         used=      65,400  total=     131,072  free=      65,672 (49.90%)
Flash Code         648,880
Flash Data          72,400
======================================================================
```

Wenn ein Build fehlschlägt, wird stattdessen ein `FAILED`-Marker geschrieben, damit der Aggregator ihn erkennen kann:

```
Size report for pibot_pendant_v1_0/8mb_wifi_fluidnc
======================================================================
FAILED
======================================================================
```

### Aggregierte Zusammenfassung

`aggregate_size_summary.py` arbeitet vollständig auf Basis der `size_report.txt`-Dateien auf dem Datenträger. Es kann nach einem teilweisen oder unterbrochenen Batch-Build eigenständig ausgeführt werden, um `installer/size_summary.txt` neu zu erzeugen, ohne neu zu bauen.

```mermaid
flowchart TD
    A(["aggregate_size_summary.main()"])
    A --> B["Walk installer/ directory\nfor all size_report.txt files"]
    B --> C["parse_size_report(path)\nExtract label + DRAM/IRAM/Flash metrics\nvia regex on report text"]
    C --> D{"Report contains\n'FAILED'?"}
    D -->|Ja| E["Store (label, None)\nFAILED row in table"]
    D -->|Nein| F["Store (label, metrics dict)\nData row in table"]
    E --> G["size_report.write_summary(repo_root, all_reports)"]
    F --> G
    G --> H["Sort: successful variants first,\nfailed last; both alphabetical"]
    H --> I["Format padded table:\nVariant | DRAM used | DRAM free | DRAM % | IRAM free | Flash code | Flash data"]
    I --> J["installer/size_summary.txt schreiben"]
    J --> K(["Zusammenfassungspfad zurückgeben"])
```

Beispiel für aggregierte Ausgabe:

```
Firmware size summary
================================================================
              Variant | DRAM used | DRAM free | DRAM % | IRAM free | Flash code | Flash data
----------------------------------------------------------------
pibot_pendant.../8mb_wifi_fluidnc |    80,596 |   100,140 |  44.6% |    65,672 |    648,880 |     72,400
esp32_3248s035c/4mb_wifi_grbl     |    75,200 |   105,536 |  41.6% |    70,144 |    601,200 |     68,800
================================================================
Generated: 2 ok, 0 failed
```

---

## Interaktiver Modus

Wird `build_mgr.py` ohne CLI-Argumente aufgerufen, zeigt es eine nummerierte interaktive Abfrage. Auswahlmöglichkeiten aus der vorherigen Sitzung werden als Standardwerte wiederhergestellt (angezeigt mit `<-- last` neben der Option und einem in Klammern stehenden Standard-Index in der Abfrage).

```mermaid
flowchart TD
    A(["No CLI args\ninteractive_select()"])
    A --> B["Load .build_mgr_prefs.json\nDefaults to empty dict if missing"]
    B --> C["Numbered prompt:\nSelect action\nBuild / Clean / Check\nLast choice highlighted"]
    C --> D["Numbered prompt:\nSelect board\nAll boards or specific board\nLast choice highlighted"]
    D --> E{"All boards\nselected?"}
    E -->|Ja| F["selected = alle gefundenen Targets"]
    E -->|Nein| G["Numbered prompt:\nSelect variant for that board\nAll variants or specific variant\nLast choice highlighted"]
    G --> H["selected = passende Teilmenge der Targets"]
    F --> I{"action == build?"}
    H --> I
    I -->|Ja| J["Yes/No prompt: Dev mode?\nKeep logging and snapshot enabled"]
    I -->|Nein| K["Ja/Nein-Abfrage: Beim ersten Fehler stoppen?"]
    J --> K
    K --> L["Save prefs to .build_mgr_prefs.json\nKeys: action, scope, variant, dev, stop_on_error"]
    L --> M(["run_all(selected, do_clean, do_check,\ndev_mode, stop_on_error)"])
```

Die Einstellungen werden in `tools/build_scripts/.build_mgr_prefs.json` gespeichert. Die Datei wird beim ersten interaktiven Lauf automatisch erstellt und von Git ignoriert.

**Wizard (a14):** Die Abfragen sind jetzt Schritte von `_run_wizard()`, wie in `flash_mgr.py`: Jeder Schritt nach dem ersten hat einen Eintrag `B) Back`, und eine Zusammenfassung wird immer zuletzt angezeigt (Enter startet, eine Zahl ändert nur diesen Schritt, `B` geht zum letzten Schritt zurück, `Q` beendet). Das Ändern eines Schritts stellt die späteren Schritte, die dadurch ungültig geworden sind, erneut ab (zum Beispiel die Variante nach einer Änderung des Boards). Für einen Build gibt es einen Schritt **Clean first** (ja / nein, gespeichert als `clean_first`), der vor dem Erstellen bereinigt, d. h. ohne Cache erstellt.

---

## CLI-Referenz

```bash
python tools/build_scripts/build_mgr.py [MODE FLAG] [MODIFIERS]
```

### Modus-Flags (schließen sich gegenseitig aus)

| Flag | Beschreibung |
|---|---|
| *(kein Flag)* | Interaktiven Modus starten |
| `--list` / `--list-all` | Alle gefundenen Boards und Varianten auflisten |
| `--build_all` | Alle Varianten über alle Boards hinweg bauen |
| `--build_board BOARD` | Alle Varianten für ein Board bauen |
| `--build_variant VARIANT` | Eine Variante bauen; `board/variant` verwenden, wenn es mehrdeutig ist |
| `--clean_all` | Build- und Installer-Verzeichnisse für alle Varianten entfernen (kein neuer Build) |
| `--clean_board BOARD` | Alle Varianten für ein Board bereinigen |
| `--clean_variant VARIANT` | Eine Variante bereinigen |
| `--check_all` | Skripte + `idf.py reconfigure` für alle Varianten validieren (keine Kompilierung) |
| `--check_board BOARD` | Alle Varianten für ein Board prüfen |
| `--check_variant VARIANT` | Eine Variante prüfen |

### Modifikator-Flags

| Flag | Beschreibung |
|---|---|
| `--dev` | Dev-Modus: hält die Dev-Tools aktiviert (Logging, Snapshot). Standard: `PROD_BUILD=ON` deaktiviert alle Dev-Tools |
| `--stop_on_error` | Beendet sofort nach dem ersten Build-Fehler |
| `--jobs N` | `-j N` an `idf.py`/ninja weitergeben. Verringern, wenn GCC-Abstürze mit interner Compiler-Fehlermeldung bei Speicherknappheit auftreten |
| `--clean_first` (a14) | Mit `--build_*`: alle ausgewählten Varianten bereinigen (Build- und Installer-Verzeichnisse) **vor** dem ersten Build und sie danach bauen (kein Cache). Es wird zuerst alles bereinigt: Eine Variante nach dem Factory-Build zu bereinigen, würde die Installer-Artefakte löschen, die der Factory-Build bereits kopiert hat |

### Verwendungsbeispiele

```bash
# List all available boards and variants
python tools/build_scripts/build_mgr.py --list

# Build all variants in production mode across all boards
python tools/build_scripts/build_mgr.py --build_all

# Build one board, stop immediately if any variant fails
python tools/build_scripts/build_mgr.py --build_board pibot_pendant_v1_0 --stop_on_error

# Build a variant by short name (only works if unique across all boards)
python tools/build_scripts/build_mgr.py --build_variant 8mb_wifi_fluidnc

# Build a variant on a specific board using the unambiguous full form
python tools/build_scripts/build_mgr.py --build_variant pibot_pendant_v1_0/8mb_wifi_fluidnc

# Build with dev tools enabled and 4 parallel compile jobs
python tools/build_scripts/build_mgr.py --build_all --dev --jobs 4

# Clean all boards (removes build + installer dirs; does NOT rebuild)
python tools/build_scripts/build_mgr.py --clean_all

# CMake-only check: validate scripts and reconfigure without compiling
python tools/build_scripts/build_mgr.py --check_all

# Re-aggregate size reports from disk without rebuilding
python tools/build_scripts/aggregate_size_summary.py
```

---

## Verzeichnungs- und Dateikonventionen

```
tools/build_scripts/
├── build_mgr.py                    # Orchestrator (this module)
├── validate_build_scripts.py       # CMake option guard (runs before every build)
├── size_report.py                  # Size reporting helpers (idf.py size wrapper)
├── aggregate_size_summary.py       # Standalone disk-based report aggregator
└── .build_mgr_prefs.json           # Interactive mode preferences (auto-created, gitignored)

boards/
└── <board_name>/
    └── build_scripts/
        ├── variants.py             # Defines FACTORY_VARIANTS, VARIANTS, ROOT_CMAKE_OPTIONS
        ├── common.py               # Board helpers: build_variant, check_variant, installer_dir_for
        └── build_one.py            # Entry point invoked by build_mgr per variant

installer/                          # Generated artifacts (gitignored)
├── <variant_name>/
│   ├── size_report.txt             # Per-variant memory/flash report (or FAILED marker)
│   └── *.bin, *.json, ...          # Flashable firmware files produced by CMake
└── size_summary.txt                # Aggregated table across all variants
```

---

## Wichtige Designentscheidungen

### Validierung vor jedem Build

`validate_build_scripts.py` wird bedingungslos aufgerufen, bevor ein Build- oder Prüfvorgang ausgelöst wird (nicht aber vor `--list`). So wird eine Abweichung von `ROOT_CMAKE_OPTIONS` früh erkannt — bevor eine Variante kompiliert wird — statt stillschweigend mit falschen Feature-Flags zu bauen, nachdem eine Option in `CMakeLists.txt` umbenannt wurde.

### Build-Reihenfolge: Factory zuerst

`run_all()` sortiert die ausgewählten Targets, damit alle Factory-Varianten abgeschlossen sind, bevor eine normale Firmware-Variante gebaut wird. Factory-Builds erzeugen das Bootloader-Binary, die Partitionstabelle und das initiale OTA-Image, die die Firmware-Installer bündeln. Ohne diese Reihenfolge könnte ein normaler Installer veraltete oder fehlende Factory-Komponenten einpacken.

### Wiederherstellung der Factory-Artefakte nach der Größenberichterstellung

`idf.py size` löst intern CMake erneut aus, wodurch die Post-Build-Hooks der Firmware erneut ausgeführt werden können und Factory-Artefakte überschreiben, die in das Installer-Verzeichnis der normalen Firmware kopiert wurden. Nur für **normale** Varianten (deren `cwd` das Repo-Root ist) ruft `build_mgr.py` `copy_factory_artifacts()` aus der `common.py` des Boards nach der Größenerfassung erneut auf, um sie wiederherzustellen. Factory-Varianten selbst dürfen dies niemals aufrufen — ihr eigenes Installer-Verzeichnis hat keine boardübergreifende Beziehung zu Factory-Artefakten.

### Isolierung von IDF_TARGET in der Größenberichterstellung

Sitzungen mit mehreren Boards bauen verschiedene Chips (ESP32, ESP32-S3, ESP32-C3) nacheinander. Wenn `IDF_TARGET` in der Shell von einem vorherigen Board gesetzt ist, würde `idf.py size` die Abweichung ablehnen und fehlschlagen. `size_report.py` liest das tatsächliche Target aus `CMakeCache.txt` und erzwingt es in der Umgebung des Subprozesses, wodurch die Größenerfassung unempfindlich gegenüber dem Shell-Zustand zwischen den Boards wird.

### Festplattenbasierte Aggregation

`aggregate_size_summary.py` liest die `size_report.txt`-Dateien von der Festplatte, anstatt Live-Metriken zu erfassen. Dadurch kann die Aggregation nach einem teilweisen oder unterbrochenen Batch-Build ohne erneutes Bauen erneut ausgeführt werden, und es sind Teil-Builds möglich, bei denen nur eine Teilmenge der Varianten aktualisiert wird, während die anderen ihren zuletzt geschriebenen Bericht behalten.

---

## Beziehungen zu anderen Modulen

| Modul | Beziehung |
|---|---|
| [Board-Unterstützungspakete](Board_Support_Packages.md) | Das `build_scripts/`-Verzeichnis jedes Boards ist die Fundquelle für `collect_variants()`. Die Dateien `variants.py`, `common.py` und `build_one.py` definieren die boardseitigen Anteile dieses Build-Systems. |
| [tools_build_scripts_ui_resources](tools_build_scripts_ui_resources.md) | Geschwistermodul zum Erzeugen von UI-Ressourcen-Partitionen (Bilder, Schriftarten, Designs). Wird unabhängig von Firmware-Builds ausgeführt, schreibt aber Artefakte nach derselben `installer/`-Konvention. |
| [tools_build_scripts_utilities](tools_build_scripts_utilities.md) | Geschwistermodul mit unterstützenden Dienstprogrammen: Erzeugung des initialen OTA-Images, Aufteilung von sdkconfig und PNG-zu-LVGL-Konvertierung. |
