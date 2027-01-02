---
title: "ESP32-S3 HMI43V3 Build-Skripte"
---

# ESP32-S3 HMI43V3 Build-Skripte

Das Modul `esp32s3_hmi43v3_build_scripts` stellt die board-spezifische Python-Build-Orchestrierung für das **ESP32-S3 HMI43V3**-Panel bereit — ein Displayboard mit 4,3 Zoll und 800×480, das den RM68120-Controller über eine parallele Intel-8080-Schnittstelle (i80) anspricht. Diese Skripte definieren jede unterstützte Firmware-Variante, steuern die ESP-IDF-Toolchain, erzeugen die UI-Ressourcen-Partition neu, stellen die Fertigungsartefakte zusammen und erzeugen ein flashbereites Installationsverzeichnis — alles mit einem einzigen Befehl.

---

## Modulübersicht

Das Modul befindet sich unter `boards/esp32s3_hmi43v3/build_scripts/` und besteht aus genau drei Dateien. Diese Struktur ist das **gleiche Muster**, das jedes Board im Projekt verwendet (siehe [esp32s3_bzm_tft35_gt911_build_scripts.md](esp32s3_bzm_tft35_gt911_build_scripts.md), [pibot_pendant_v1_0_build_scripts.md](pibot_pendant_v1_0_build_scripts.md) usw.).

| Datei | Rolle |
|---|---|
| `build_one.py` | CLI-Einstiegspunkt — parst die Argumente, ermittelt die Variante, delegiert an `common.py` |
| `common.py` | Build-Orchestrierungs-Engine — die gesamte Pipeline-Logik, Pfad-Helfer, IDF-Aufruf |
| `variants.py` | Varianten-Registry — CMake-Flag-Matrizen für jede unterstützte Firmware-Konfiguration |

### Board-Identität

| Eigenschaft | Wert |
|---|---|
| MCU | ESP32-S3 |
| Flash | 8 MB |
| Bildschirm | 4.3″ 800×480 RM68120 über Intel 8080 (i80) |
| Touch | Kapazitiv (I²C) |
| `IDF_TARGET` | `esp32s3` |
| Auflösungs-Token | `res_800_480` |
| Partition-CSV | `partitions_8mb.csv` |

Die BSP-Schicht, die diese Hardware zur Laufzeit initialisiert, ist in [esp32s3_hmi43v3_bsp.md](esp32s3_hmi43v3_bsp.md) dokumentiert. Die Recovery-Anwendung für die Fertigung ist in [esp32s3_hmi43v3_factory_app.md](esp32s3_hmi43v3_factory_app.md) dokumentiert.

---

## Architektur

```mermaid
graph TD
    subgraph Developer["Entwickler / CI"]
        A["build_one.py &lt;variant&gt;"]
        B["build_mgr.py"]
    end

    subgraph BuildScripts["boards/esp32s3_hmi43v3/build_scripts/"]
        C["build_one.py\n(CLI-Einstiegspunkt)"]
        D["common.py\n(Pipeline-Engine)"]
        E["variants.py\n(Varianten-Registry)"]
    end

    subgraph ExternalTools["Externe Tools"]
        F["tools/build_scripts/generate_resources.py"]
        G["tools/build_scripts/package_user_resources_kit.py"]
        H["tools/flash_scripts/flash_mgr.py"]
        I["ESP-IDF idf.py"]
    end

    subgraph Outputs["Build-Ausgaben"]
        J["build/esp32s3_hmi43v3_&lt;variant&gt;/\n(CMake / ELF / .bin)"]
        K["installer/ESP32S3_HMI43V3_&lt;variant&gt;/\n(flashbare Artefakte)"]
        L["Factory/installer/ESP3D-FACTORY_8MB/\n(Bootloader + Partitionen)"]
    end

    A --> C
    B --> C
    C --> E
    C --> D
    E --> D
    D --> F
    D --> I
    D --> G
    D --> H
    D --> L
    I --> J
    F --> J
    D --> K
    L --> K
    J --> K
```

---

## Dateibeschreibungen

### `build_one.py` — CLI-Einstiegspunkt

Bietet einen direkten Build-Befehl für eine einzelne Variante. Er ist die für den Menschen bestimmte Schnittstelle; automatisierte Builds mehrerer Varianten verwenden `build_mgr.py` (siehe [tools_build_scripts.md](tools_build_scripts.md)).

**Funktion: `main()`**

```
Usage: python build_one.py <variant_name> [--clean] [--check]
```

| Flag | Wirkung |
|---|---|
| _(keine)_ | Vollständiger Build: Ressourcen + Firmware + Postbuild-Schritte |
| `--clean` | Build- und Installationsverzeichnisse löschen und danach beenden |
| `--check` | Nur CMake-Konfiguration (`idf.py reconfigure`) — keine Kompilierung |

**Auflösungslogik:**

```mermaid
flowchart TD
    Start([build_one.py aufgerufen]) --> ParseArgs[sys.argv analysieren]
    ParseArgs --> MergeVariants["all_variants = FACTORY_VARIANTS ∪ VARIANTS"]
    MergeVariants --> HasName{Name\nangegeben?}
    HasName -- Nein --> PrintUsage[Nutzung + Variantliste ausgeben\nexit 1]
    HasName -- Ja --> KnownVariant{Name in\nall_variants?}
    KnownVariant -- Nein --> PrintError[Fehler ausgeben\nexit 1]
    KnownVariant -- Ja --> CheckFlag{--check\nin den Argumenten?}
    CheckFlag -- Ja --> CheckVariant["check_variant(config)"]
    CheckFlag -- Nein --> BuildVariant["build_variant(config)"]
    CheckVariant --> Exit([mit Rückgabecode beenden])
    BuildVariant --> Exit
```

---

### `variants.py` — Variantenregister

Definiert alle unterstützten Firmware-Konfigurationen als Python-Dictionaries. Jeder Eintrag ist eine **Varianten-Konfiguration**, die von `build_variant()` verwendet wird.

#### `make_variant_args(*on_flags)`

Der zentrale Helfer zum Erstellen sauberer, reproduzierbarer CMake-Argumentlisten. Er arbeitet nach dem Prinzip **erst alles OFF, dann ON**:

1. `ROOT_CMAKE_OPTIONS` listet jede bekannte CMake-Option für das gesamte Projekt auf (Boards, Speichergrößen, Transports, Firmware-Ziele, Dienste).
2. `DEFAULT_OFF_CMAKE_ARGS` erweitert jede davon zu `-D <OPTION>=OFF` und setzt alle Optionen auf eine bekannte Basis zurück.
3. `make_variant_args(*on_flags)` kopiert `DEFAULT_OFF_CMAKE_ARGS` und hängt jedes angeforderte Flag als `-D <FLAG>` an (das seine eigene Endung `=ON` tragen muss).

```python
# Example internal expansion for 8mb_wifi_fluidnc:
make_variant_args(
    "ESP32S3_HMI43V3=ON",
    "MEMORY_8_MB=ON",
    "TARGET_FW_FLUIDNC=ON",
    "SERIAL_SERVICE=ON",
    "WIFI_SERVICE=ON",
    "TFT_UI_SERVICE=ON",
    "TFT_TOUCH_SERVICE=ON",
    "MDNS_SERVICE=ON",
    "SOCKET_CLIENT_SERVICE=ON",
    "UPDATE_SERVICE=ON",
    "LUA_INTERPRETER_SERVICE=ON",
)
# Result: [..., -D ESP32S3_HMI43V3=OFF, ..., -D ESP32S3_HMI43V3=ON, ...]
#   All 60+ options forced OFF first, then only the 11 above set ON.
```

Dies stellt sicher, dass kein veralteter CMakeCache-Wert aus einem früheren Build in eine neue Konfiguration übergreifen kann.

#### Schema der Varianten-Konfiguration

Jeder Eintrag in `VARIANTS` und `FACTORY_VARIANTS` ist ein Dict mit vier Schlüsseln:

| Schlüssel | Typ | Beschreibung |
|---|---|---|
| `name` | `str` | Für Menschen lesbarer Bezeichner, wird auch als Suffix für das Build-Verzeichnis verwendet |
| `cmake` | `list[str]]` | Vollständige cmake-Argumentliste, erzeugt von `make_variant_args()` |
| `cwd` | `str` | Arbeitsverzeichnis für `idf.py` — `REPO_ROOT` für reguläre Varianten, `FACTORY_DIR` für die Factory-Variante |
| `build_dir` | `str` | Absoluter Pfad zum separaten CMake-Build-Verzeichnis |

#### Definierte Varianten

##### Firmware-Varianten (`VARIANTS`)

| Variantenname | Speicher | Transport | CNC-Firmware | Zusätzliche Dienste |
|---|---|---|---|---|
| `8mb_wifi_fluidnc` | 8 MB | Seriell + WiFi | FluidNC | mDNS, Socket Client, Lua |
| `8mb_serial_fluidnc` | 8 MB | Seriell | FluidNC | — |
| `8mb_serial_grbl` | 8 MB | Seriell | GRBL | — |
| `8mb_wifi_grblhal` | 8 MB | Seriell + WiFi | grblHAL | mDNS, Socket Client |

Alle Firmware-Varianten verwenden gemeinsam: `ESP32S3_HMI43V3=ON`, `TFT_UI_SERVICE=ON`, `TFT_TOUCH_SERVICE=ON`, `UPDATE_SERVICE=ON`.

##### Factory-Variante (`FACTORY_VARIANTS`)

| Variantenname | Zweck | `cwd` |
|---|---|---|
| `factory_8mb` | Wiederherstellungs-/Test-App, die auf die Factory-Partition geflasht wird | `boards/esp32s3_hmi43v3/Factory/` |

Der Factory-Build erzeugt `bootloader_8MB.bin` und die Binärdateien der Partionstabelle, die **zwingend erforderliche Voraussetzungen** für alle regulären Firmware-Varianten sind (siehe [esp32s3_hmi43v3_factory_app.md](esp32s3_hmi43v3_factory_app.md)).

#### Namenskonvention für Varianten

```
{memory_mb}mb_{transport}_{firmware}

Examples:
  8mb_wifi_fluidnc
  8mb_serial_grbl
  8mb_wifi_grblhal
```

Dieselbe Konvention steuert `build_config_name()` in `common.py`, um den Namen des Ausgabeverzeichnisses des Installers (`ESP32S3_HMI43V3_8MB_wifi_fluidnc` usw.) abzuleiten, und `resource_variant_string()`, um die richtige Konfiguration der UI-Partition auszuwählen.

---

### `common.py` — Build-Orchestrierungs-Engine

Enthält die gesamte Pipeline-Logik. Sie wird sowohl von `build_one.py` als auch vom projektweiten `build_mgr.py` importiert.

#### Pfadkonstanten

| Konstante | Wert | Zweck |
|---|---|---|
| `SCRIPT_DIR` | `boards/esp32s3_hmi43v3/build_scripts/` | Speicherort dieser Skripte |
| `BOARD_ROOT` | `boards/esp32s3_hmi43v3/` | Stammpfad des Baums dieses Boards |
| `REPO_ROOT` | Repository-Stammverzeichnis | `cwd` für reguläre Firmware-Varianten |
| `IDF_PATH` | `$IDF_PATH`-Umgebungsvariable oder Windows-Standard | ESP-IDF-Installation |
| `IDF_PY` | `$IDF_PATH/tools/idf.py` | Einstiegspunkt für den ESP-IDF-Build |
| `GENERATE_RESOURCES` | `tools/build_scripts/generate_resources.py` | Generator für die UI-Partition |
| `PACKAGE_USER_KIT` | `tools/build_scripts/package_user_resources_kit.py` | Werkzeug zum Packen des Kits |
| `RESOLUTION` | `"res_800_480"` | Token für die Board-Bildschirmauflösung |
| `EXPECTED_IDF_TARGET` | `"esp32s3"` | Erzwungenes IDF-Ziel für dieses Board |

#### `build_variant(config)` — Vollständige Build-Pipeline

Die wichtigste öffentliche Funktion. Sie führt die vollständige Sequenz aus, um ein flashbares Installer-Verzeichnis zu erzeugen:

```mermaid
flowchart TD
    Start([build_variant aufgerufen]) --> CleanCheck{--clean\nin argv?}
    CleanCheck -- Ja --> CleanBuildDir[clean_build_dir\nbuild_dir]
    CleanBuildDir --> CleanFactory{cwd !=\nREPO_ROOT?}
    CleanFactory -- Ja --> CleanParent[Also übergeordnetes\nBuild-Verzeichnis löschen, wenn CMakeCache vorhanden]
    CleanFactory -- Nein --> CleanInstaller[installer_dir löschen]
    CleanParent --> CleanInstaller
    CleanInstaller --> ReturnZero([return 0])

    CleanCheck -- Nein --> PrepareDir["prepare_build_dir(build_dir)\n→ Verzeichnis anlegen + .idf_target-Marker schreiben"]
    PrepareDir --> GenResources["generate_resources(cmake_args, build_dir)\n→ ui_resources_*.bin + esp3d_ui_offsets.h"]
    GenResources --> ResourceOK{result == 0?}
    ResourceOK -- Nein --> FailResources([FEHLGESCHLAGEN: resources\nreturn rc])
    ResourceOK -- Ja --> CMakeBuild["run_cmake_build(cmake_args, cwd, build_dir)\n→ idf.py -B build_dir &lt;cmake_args&gt; build"]
    CMakeBuild --> BuildOK{result == 0?}
    BuildOK -- Nein --> FailBuild([FEHLGESCHLAGEN: cmake\nreturn rc])
    BuildOK -- Ja --> SizeReport["_show_size_report()\n→ idf.py size"]
    SizeReport --> IsRegular{cwd ==\nREPO_ROOT?}
    IsRegular -- Nein --> SuccessFactory([OK: Werksvariante])
    IsRegular -- Ja --> CopyFactory["copy_factory_artifacts(cmake_args)\n→ Bootloader + Partitionen"]
    CopyFactory --> FactoryOK{result == 0?}
    FactoryOK -- Nein --> FailFactory([FEHLGESCHLAGEN: Werksartefakte\nreturn 1])
    FactoryOK -- Ja --> CopyUI["_copy_ui_resources_bin()\n→ ui_resources_*.bin → installer_dir"]
    CopyUI --> PackageKit["_package_user_resources_kit()\n→ installer_dir/ui_resources_kit/"]
    PackageKit --> LogArtifacts["_log_firmware_artifacts()\n→ installer_history.log"]
    LogArtifacts --> FlashMap["generate_flash_map()\n→ flash_map.json"]
    FlashMap --> SuccessRegular([OK: reguläre Variante])
```

#### `check_variant(config)` — Validierung der Konfiguration

Führt `idf.py reconfigure` aus (nur der CMake-Configure-Schritt, keine Kompilierung). Wird für eine schnelle Validierung der CMake-Flags ohne vollständige Kompilierung verwendet.

```mermaid
sequenceDiagram
    participant CLI as build_one.py --check
    participant CV as check_variant()
    participant IDF as idf.py reconfigure

    CLI->>CV: Konfigurations-Dictionary
    CV->>CV: prepare_build_dir()
    CV->>IDF: subprocess(idf.py -B build_dir cmake_args reconfigure)
    IDF-->>CV: Exit-Code
    CV-->>CLI: Exit-Code (0 = OK)
```

#### Referenz der Hilfsfunktionen

| Funktion | Rückgabe | Zweck |
|---|---|---|
| `parse_cmake_flags(cmake_args)` | `dict` | Extrahiert `-D KEY=VALUE`-Paare aus einer Liste von cmake-Argumenten |
| `build_config_name(cmake_args)` | `str` | Leitet einen Installer-Verzeichnisnamen im Stil von `ESP32S3_HMI43V3_8MB_wifi_fluidnc` ab |
| `resource_variant_string(cmake_args)` | `str or None` | Leitet eine Zeichenkette im Stil von `8mb_wifi_fluidnc` für `generate_resources.py --variant` ab |
| `installer_dir_for(config)` | `str or None` | Gibt das absolute Installer-Ausgabeverzeichnis für eine Konfiguration zurück |
| `prepare_build_dir(build_dir)` | — | Erstellt das Build-Verzeichnis und schreibt `.idf_target`; leert es, wenn sich das Target geändert hat |
| `_ensure_clean_build_dir(build_dir)` | — | Leert build_dir, wenn `.idf_target` nicht mit `EXPECTED_IDF_TARGET` übereinstimmt |
| `clean_build_dir(build_dir)` | — | `shutil.rmtree`-Wrapper mit Protokollierung |
| `ensure_idf_py()` | — | Prüft, ob `IDF_PY` existiert; beendet sich mit 1 und Hinweisen, falls nicht |
| `run_cmake_build(cmake_args, cwd, build_dir)` | `int` | Ruft `idf.py -B build_dir … build` mit korrekter Umgebung auf |
| `run_cmake_check(cmake_args, cwd, build_dir)` | `int` | Ruft `idf.py -B build_dir … reconfigure` auf |
| `generate_resources(cmake_args, build_dir)` | `int` | Ruft `generate_resources.py` auf, um die Binärdatei der UI-Partition zu erzeugen |
| `copy_factory_artifacts(cmake_args)` | `int` | Kopiert Bootloader-/Partitions-Binärdateien aus dem Factory-Installer-Verzeichnis; baut die Factory automatisch, falls sie fehlt |
| `_factory_artifacts_complete(source_dir)` | `bool` | Gibt True zurück, nur wenn sich eine `bootloader_*.bin` im Factory-Installer-Verzeichnis befindet |
| `_build_missing_factory(source_dir)` | `int` | Findet die Factory-Variante zum angegebenen Installer-Verzeichnis und baut sie neu |
| `_copy_ui_resources_bin(build_dir, installer_dir)` | — | Kopiert `ui_resources_*.bin` von build_dir nach installer_dir |
| `_package_user_resources_kit(cmake_args, build_dir, installer_dir)` | `int` | Führt `package_user_resources_kit.py` aus, um das eigenständige Anpassungs-Kit zusammenzustellen |
| `_log_firmware_artifacts(variant_name, build_dir, installer_dir, cmake_args)` | — | Hängt einen mit Zeitstempel versehenen FIRMWARE-Abschnitt an `installer_history.log` an |
| `_show_size_report(build_dir, cwd)` | — | Führt `idf.py size` nach einem erfolgreichen Build aus |
| `generate_flash_map(config)` | — | Ruft `flash_mgr.py --generate` auf, um `flash_map.json` zu erzeugen |
| `_get_jobs_env_value()` | `str or None` | Liest `--jobs=N` aus argv für `CMAKE_BUILD_PARALLEL_LEVEL` |

## Datenfluss

```mermaid
flowchart LR
    subgraph Inputs
        V["variants.py\n(CMake-Flags)"]
        ENV["Umgebung\nIDF_PATH, --jobs=N"]
        CSV["partitions_8mb.csv"]
        BR["boards/esp32s3_hmi43v3/\nresources/ (optional)"]
    end

    subgraph Pipeline["common.py-Pipeline"]
        GR["generate_resources.py\n--variant --resolution\n--partition-csv"]
        IDF["idf.py build\n(CMake + ninja)"]
        FA["copy_factory_artifacts\nbootloader_8MB.bin\npartitions_8MB.bin"]
        KIT["package_user_resources_kit.py"]
        FM["flash_mgr.py --generate"]
    end

    subgraph BuildDir["build/esp32s3_hmi43v3_&lt;variant&gt;/"]
        UB["ui_resources_8mb_*.bin"]
        OH["esp3d_ui_offsets.h"]
        ELF[".elf"]
        BIN["firmware.bin"]
        UM["ui_resources_manifest_*.json"]
    end

    subgraph InstallerDir["installer/ESP32S3_HMI43V3_8MB_&lt;transport&gt;_&lt;fw&gt;/"]
        BL["bootloader_8MB.bin"]
        PT["partitions_8MB.bin"]
        FW["firmware_8MB.bin"]
        UIB["ui_resources_8mb_*.bin"]
        KD["ui_resources_kit/"]
        FM2["flash_map.json"]
        LOG["installer_history.log"]
    end

    V --> GR
    CSV --> GR
    BR --> GR
    GR --> UB
    GR --> OH
    GR --> UM
    V --> IDF
    OH --> IDF
    ENV --> IDF
    IDF --> ELF
    IDF --> BIN
    FA --> BL
    FA --> PT
    UB --> UIB
    UM --> KIT
    KIT --> KD
    BIN --> FW
    FM --> FM2
```

---

## Änderungen am Build

- Der Name des Installationsverzeichnisses stammt aus CMake (`cmake/build_config_name.cmake`, das die Log-Stufe `_LOG_<LEVEL>` anhängt): `installer_config_name(cmake_args, build_dir)` liest `<build_dir>/build_config_name.txt` und greift vor jedem Konfigurieren auf `build_config_name()` zurück; `copy_factory_artifacts(cmake_args, build_dir)` verwendet es ebenfalls.
- `build_config_name()` (ohne Log-Suffix) wird an `generate_resources.py` als `--build-name` übergeben, damit eine Resources-Binärdatei zur Variante mit oder ohne Logs passt (Build-Trailer, siehe [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)).
- Neue Variante `8mb_serial_marlin` (Marlin-Grundlage, `TARGET_FW_MARLIN=ON`).
- `components/bsp/lv_conf.h` wird für LVGL 9.6 neu erzeugt (siehe [Board_Support_Packages.md](Board_Support_Packages.md)).

---

## Zusammenwirken der Komponenten

```mermaid
graph TD
    subgraph build_one["build_one.py"]
        BO_main["main()"]
    end

    subgraph variants["variants.py"]
        MV["make_variant_args()"]
        VDICT["VARIANTS dict"]
        FDICT["FACTORY_VARIANTS dict"]
        MV --> VDICT
        MV --> FDICT
    end

    subgraph common["common.py"]
        BV["build_variant()"]
        CV["check_variant()"]
        GR["generate_resources()"]
        RCB["run_cmake_build()"]
        RCC["run_cmake_check()"]
        PBD["prepare_build_dir()"]
        CFA["copy_factory_artifacts()"]
        BMF["_build_missing_factory()"]
        FAC["_factory_artifacts_complete()"]
        CUB["_copy_ui_resources_bin()"]
        PUK["_package_user_resources_kit()"]
        GFM["generate_flash_map()"]
        LFA["_log_firmware_artifacts()"]
        BCN["build_config_name()"]
        RVS["resource_variant_string()"]
        PCF["parse_cmake_flags()"]

        BV --> PBD
        BV --> GR
        BV --> RCB
        BV --> CFA
        BV --> CUB
        BV --> PUK
        BV --> LFA
        BV --> GFM
        CV --> PBD
        CV --> RCC
        CFA --> FAC
        CFA --> BMF
        BMF --> BV
        GR --> RVS
        RVS --> PCF
        BCN --> PCF
    end

    BO_main --> VDICT
    BO_main --> FDICT
    BO_main --> BV
    BO_main --> CV
```

---

## Abhängigkeit von den Factory-Artefakten

 Reguläre Firmware-Varianten benötigen die Bootloader- und Partitions-Binärdateien, die von der Factory-Variante erzeugt werden. `common.py` erzwingt diese Abhängigkeit automatisch:

```mermaid
sequenceDiagram
    participant BV as build_variant(regular)
    participant CFA as copy_factory_artifacts()
    participant FAC as _factory_artifacts_complete()
    participant BMF as _build_missing_factory()
    participant BVF as build_variant(factory_8mb)
    participant FS as Factory/installer/ESP3D-FACTORY_8MB/

    BV->>CFA: cmake_args (MEMORY_8_MB=ON)
    CFA->>FAC: source_dir prüfen
    FAC-->>CFA: False (fehlt oder ist leer)
    CFA->>BMF: source_dir
    BMF->>BVF: Factory-Variante erstellen
    BVF->>FS: schreibt bootloader_8MB.bin + partitions_8MB.bin
    BMF-->>CFA: 0 (Erfolg)
    CFA->>FAC: source_dir erneut prüfen
    FAC-->>CFA: True
    CFA->>CFA: Dateien nach installer_dir kopieren
    CFA-->>BV: 0 (Erfolg)
```

`_factory_artifacts_complete()` prüft, ob eine Datei `bootloader_*.bin` vorhanden ist (nicht nur, ob das Verzeichnis existiert), denn CMake erstellt das Zielverzeichnis während des Configure-Schritts, füllt es aber erst nach einem erfolgreichen Factory-Build.

---

## Absicherung des IDF-Targets

Um beschädigte Builds zu vermeiden, wenn zwischen verschiedenen Werten von `IDF_TARGET` gewechselt wird, schreibt `prepare_build_dir()` eine Markerdatei `.idf_target` und prüft sie bei jedem Aufruf:

```mermaid
flowchart TD
    A["prepare_build_dir(build_dir)"] --> B{build_dir\nvorhanden?}
    B -- Nein --> Create[mkdir + .idf_target = 'esp32s3' schreiben]
    B -- Ja --> C{.idf_target\nDatei vorhanden?}
    C -- Nein --> D[cached = None]
    C -- Ja --> E[gespeicherten Ziel-String lesen]
    D --> F{cached ==\n'esp32s3'?}
    E --> F
    F -- Nein --> G["shutil.rmtree(build_dir)\ndann mkdir + Marker schreiben"]
    F -- Ja --> H[build_dir OK unverändert]
```

---

## Aufbau der Build-Ausgaben

Nach einem vollständigen regulären Varianten-Build wird die folgende Verzeichnisstruktur erzeugt:

```
build/
└── esp32s3_hmi43v3_8mb_wifi_fluidnc/        # CMake build artifacts
    ├── .idf_target                            # Target marker ('esp32s3')
    ├── esp3d_ui_offsets.h                     # Generated UI offset header
    ├── ui_resources_8mb_wifi_fluidnc.bin      # UI resources partition binary
    ├── ui_resources_manifest_8mb_wifi_fluidnc.json
    ├── firmware.elf
    └── ...

installer/
└── ESP32S3_HMI43V3_8MB_wifi_fluidnc/         # Flashable artifacts
    ├── bootloader_8MB.bin                     # From factory build
    ├── partitions_8MB.bin                     # From factory build
    ├── firmware_8MB.bin                       # Main application binary
    ├── ui_resources_8mb_wifi_fluidnc.bin      # UI partition binary
    ├── flash_map.json                         # Flash addresses + offsets
    ├── installer_history.log                  # Timestamped build provenance
    └── ui_resources_kit/                      # Standalone customization kit
        ├── build_ui_resources_from_manifest.py
        ├── ui_resources_manifest_*.json
        └── ...

boards/esp32s3_hmi43v3/Factory/installer/
└── ESP3D-FACTORY_8MB/                         # Factory variant outputs
    ├── bootloader_8MB.bin
    └── partitions_8MB.bin
```

---

## Kategorien der CMake-Flags

`ROOT_CMAKE_OPTIONS` in `variants.py` listet alle Optionen auf Projektebene auf. Die für dieses Board relevanten Kategorien sind:

| Kategorie | Für dieses Board verwendete Optionen |
|---|---|
| **Board-Auswahl** | `ESP32S3_HMI43V3` |
| **Flash-Speicher** | `MEMORY_8_MB` |
| **PSRAM** | _(in aktuellen Varianten nicht verwendet)_ |
| **CNC-Firmware-Ziel** | `TARGET_FW_FLUIDNC`, `TARGET_FW_GRBLHAL`, `TARGET_FW_GRBL` |
| **Kommunikation** | `SERIAL_SERVICE`, `WIFI_SERVICE`, `SOCKET_CLIENT_SERVICE` |
| **Anzeige / Touch** | `TFT_UI_SERVICE`, `TFT_TOUCH_SERVICE` |
| **Discovery** | `MDNS_SERVICE` |
| **Scripting** | `LUA_INTERPRETER_SERVICE` |
| **OTA** | `UPDATE_SERVICE` |

Alle anderen Optionen in `ROOT_CMAKE_OPTIONS` werden durch `make_variant_args()` auf `OFF` gesetzt, damit kein restlicher CMakeCache-Zustand das Ergebnis beeinflusst.

Die vollständige Liste der Optionen und ihrer Wechselwirkungen (Plausibilitätsprüfungen, gegenseitiger Ausschluss) finden Sie in [board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md).

---

## Unterstützung für parallele Builds

`idf.py` hat keine native Option `-j` / `--jobs`. Die Parallelität wird über die Umgebungsvariable `CMAKE_BUILD_PARALLEL_LEVEL` gesteuert, die der zugrunde liegende Schritt `cmake --build` unabhängig vom Generator (Ninja oder Make) beachtet:

```python
# _get_jobs_env_value() reads --jobs=N injected by build_mgr.py,
# then sets env["CMAKE_BUILD_PARALLEL_LEVEL"] = N before subprocess.run().
```

`build_mgr.py` (siehe [tools_build_scripts.md](tools_build_scripts.md)) fügt `--jobs=N` hinzu, wenn die Board-spezifischen Build-Skripte parallel aufgerufen werden.

---

## Integration der UI-Ressourcen

Vor jeder Firmware-Kompilierung ruft `generate_resources()` `generate_resources.py` mit den exakten Variant-Flags auf, um sicherzustellen, dass:

1. Das Binärdatei der `ui_resources`-Partition dem in `partitions_8mb.csv` definierten Flash-Layout entspricht.
2. Der generierte Header `esp3d_ui_offsets.h` im Build-Verzeichnis vorhanden ist, bevor der C++-Compiler ihn liest.
3. Board-spezifische UI-Überschreibungen (Symbole, Schriftarten, Design-Farben) in `boards/esp32s3_hmi43v3/resources/` angewendet werden, wenn das Verzeichnis existiert.

Die Funktion `resource_variant_string()` überträgt die CMake-Flag-Domäne in die Benennungskonvention, die von `generate_resources.py` verwendet wird:

```
cmake flags                    →    resource variant string
MEMORY_8_MB=ON                 →    "8"  → "8mb"
WIFI_SERVICE=ON                →    "wifi"
TARGET_FW_FLUIDNC=ON           →    "fluidnc"
──────────────────────────────      ──────────────────────────
combined                       →    "8mb_wifi_fluidnc"
```

Vollständige Details zum System der UI-Ressourcen, zum Binärformat der Partitionen und zum `ui_resources_kit/` finden Sie in [development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md).

---

## Build der vollständigen regulären Variante: Sequenzdiagramm

```mermaid
sequenceDiagram
    participant User
    participant BO as build_one.py
    participant VR as variants.py
    participant CM as common.py
    participant GR as generate_resources.py
    participant IDF as idf.py (ESP-IDF)
    participant FK as Factory-Build (falls erforderlich)
    participant KT as package_user_resources_kit.py
    participant FM as flash_mgr.py

    User->>BO: python build_one.py 8mb_wifi_fluidnc
    BO->>VR: Variantenkonfiguration nachschlagen
    VR-->>BO: Konfigurations-Dictionary (CMake-Argumente, build_dir, cwd=REPO_ROOT)
    BO->>CM: build_variant(config)

    CM->>CM: prepare_build_dir() - mkdir + .idf_target schreiben
    CM->>GR: generate_resources --variant 8mb_wifi_fluidnc --resolution res_800_480
    GR-->>CM: ui_resources_8mb_wifi_fluidnc.bin + esp3d_ui_offsets.h

    CM->>IDF: idf.py -B build_dir -D ESP32S3_HMI43V3=ON ... build
    IDF-->>CM: Firmware-ELF + BIN

    CM->>CM: _show_size_report() - idf.py size

    CM->>CM: copy_factory_artifacts()
    Note over CM,FK: Prüft Factory/installer/ESP3D-FACTORY_8MB/bootloader_8MB.bin
    alt Artefakte fehlen oder sind unvollständig
        CM->>FK: build_variant(factory_8mb)
        FK-->>CM: bootloader_8MB.bin + partitions_8MB.bin
    end
    CM->>CM: Bootloader + Partitionen → installer_dir kopieren

    CM->>CM: _copy_ui_resources_bin() - .bin nach installer_dir kopieren
    CM->>KT: package_user_resources_kit --variant 8mb_wifi_fluidnc
    KT-->>CM: installer_dir/ui_resources_kit/
    CM->>CM: _log_firmware_artifacts() - an installer_history.log anhängen
    CM->>FM: flash_mgr.py --generate --variant-dir installer_dir
    FM-->>CM: flash_map.json

    CM-->>BO: return 0
    BO-->>User: exit 0 (OK)
```

---

## Kurze Referenz zur Verwendung

```bash
# Activate ESP-IDF environment first
. $IDF_PATH/export.sh          # Linux / macOS
# or: %IDF_PATH%\export.bat   (Windows)

cd boards/esp32s3_hmi43v3/build_scripts/

# List all available variants
python build_one.py

# Build specific firmware variants
python build_one.py 8mb_wifi_fluidnc
python build_one.py 8mb_serial_fluidnc
python build_one.py 8mb_serial_grbl
python build_one.py 8mb_wifi_grblhal

# Build the factory recovery app
python build_one.py factory_8mb

# Validate CMake configuration without compiling
python build_one.py 8mb_wifi_fluidnc --check

# Full clean then rebuild
python build_one.py 8mb_wifi_fluidnc --clean
python build_one.py 8mb_wifi_fluidnc

# Development build (skips -DPROD_BUILD=ON)
python build_one.py 8mb_wifi_fluidnc --dev

# Build all variants via build manager (parallel)
python tools/build_scripts/build_mgr.py --board esp32s3_hmi43v3 --jobs=4
```

## Verwandte Module

| Modul | Beziehung |
|---|---|
| [esp32s3_hmi43v3_bsp.md](esp32s3_hmi43v3_bsp.md) | Laufzeit-BSP: `board_init()`, LVGL-Setup, i80-Flush-Callback — wird von den hier definierten Firmware-Varianten erstellt |
| [esp32s3_hmi43v3_factory_app.md](esp32s3_hmi43v3_factory_app.md) | Factory-Wiederherstellungs-App, erstellt von `factory_8mb`; stellt die Bootloader- und Partitions-Binärdateien bereit, die alle regulären Varianten benötigen |
| [tools_build_scripts.md](tools_build_scripts.md) | Gemeinsame Build-Werkzeuge: `build_mgr.py` (Multi-Board-Orchestrator), `generate_resources.py` (Generator für die UI-Partition), `package_user_resources_kit.py` (Kit-Assembler), `flash_mgr.py` (Generator der Flash-Map) |
| [development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) | UI-Ressourcen-Partition: Binärformat, API von `esp3d_ui_offsets.h`, Benennung der Ressourcen-Varianten, board-spezifische Überschreibungen |
| [board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md) | Build-Konventionen auf Board-Ebene, CMake-Option-Interaktionen und Plausibilitätsprüfungen, die für alle BSPs gelten |
| [esp32s3_bzm_tft35_gt911_build_scripts.md](esp32s3_bzm_tft35_gt911_build_scripts.md) | Build-Skripte des Schwester-Boards — gleiches Drei-Datei-Muster, anderes Display (SPI ST7796 + GT911 Touch) |
| [pibot_pendant_v1_0_build_scripts.md](pibot_pendant_v1_0_build_scripts.md) | Build-Skripte des Schwester-Boards — gleiches Drei-Datei-Muster, Handbediengerät-Hardware mit ILI9341 |
| [esp32s3_8048s070c_build_scripts.md](esp32s3_8048s070c_build_scripts.md) | Build-Skripte des Schwester-Boards — RGB-Panel (ST7262), größeres 7″-Display |
