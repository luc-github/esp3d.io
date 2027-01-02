---
title: "esp32_3248s035c_build_scripts"
---

# esp32\_3248s035c\_build\_scripts

Build-Automatisierungsskripte für das **ESP32-3248S035C**-Board (ESP32, 4 MB Flash, 480 × 320 ST7796 SPI-Display mit kapazitivem GT911 Touch). Diese drei Python-Skripte definieren jede benannte Firmware-*Variante* für dieses Board und steuern die komplette Build-Pipeline: Generierung der UI-Ressourcen, ESP-IDF-Kompilierung, Einspielen der Factory-Artefakte, Zusammenstellung des Installers und Erzeugung der Flash-Map.

---

## Inhaltsverzeichnis

1. [Modulposition](#1-modulposition)
2. [Dateiübersicht](#2-dateübersicht)
3. [Variantensystem](#3-variantensystem)
4. [Build-Pipeline](#4-build-pipeline)
5. [Konventionen für Verzeichnisse & Pfade](#5-verzeichnis--und-pfadkonventionen)
6. [Komponentenreferenz](#6-komponentenreferenz)
   - 6.1 [variants.py](#61-variantspy)
   - 6.2 [common.py](#62-commonpy)
   - 6.3 [build\_one.py](#63-build_onepy)
7. [Umgebung & Voraussetzungen](#7-umgebung-und-voraussetzungen)
8. [Verwendung](#8-verwendung)
9. [Abhängigkeiten zwischen den Modulen](#9-abhängigkeiten-zwischen-modulen)

---

## 1. Modulposition

Dieses Modul ist eines von drei gleichrangigen Untermodulen, die zusammen das komplette Board-Paket `esp32_3248s035c` bilden. Die beiden anderen werden separat dokumentiert:

- **[esp32\_3248s035c\_factory](esp32_3248s035c_factory.md)** — die Quellen der Factory-App, deren Build-Ergebnis dieses Modul in das Installer-Verzeichnis jeder regulären Variante kopiert.
- **[esp32\_3248s035c\_bsp](esp32_3248s035c_bsp.md)** — das Board Support Package, das in jede Firmware-Variante kompiliert wird.

Die Build-Skripte rufen zusätzlich Dienstprogramme aus **[tools\_build\_scripts](tools_build_scripts.md)** auf, um UI-Ressourcen zu generieren und das Installer-Kit zusammenzustellen.

```mermaid
graph TD
    BSP["esp32_3248s035c_bsp<br/>(board_init, LVGL, Touch)"]
    FACTORY["esp32_3248s035c_factory<br/>(Factory-App, Bootloader)"]
    BUILD["esp32_3248s035c_build_scripts<br/>build_one.py · common.py · variants.py"]
    TOOLS["tools_build_scripts<br/>generate_resources.py<br/>package_user_resources_kit.py"]
    IDF["ESP-IDF v5.4.3<br/>(idf.py)"]
    INSTALLER["installer/<br/>ESP32_3248S035C_4MB_…/"]

    BUILD -->|"cmake -D-Flags"| IDF
    BUILD -->|"ruft auf"| TOOLS
    FACTORY -->|"Bootloader + Partitionen<br/>+ factory.bin"| INSTALLER
    BSP -->|"in die Firmware kompiliert"| IDF
    IDF -->|"firmware.bin + OTA-Daten"| INSTALLER
    TOOLS -->|"ui_resources_*.bin"| INSTALLER
    BUILD -->|"flash_mgr.py --generate"| INSTALLER
```

---

## 2. Dateübersicht

| Datei | Rolle |
|------|------|
| `variants.py` | Deklariert jede benannte Build-Variante als Python-dict mit cmake-Flags, Arbeitsverzeichnis und Build-Verzeichnis. Einzige Quelle der Wahrheit dafür, *was* gebaut werden kann. |
| `common.py` | Implementiert die gesamte Build-Pipeline — Bereinigung, cmake-Aufruf, Generierung der Ressourcen, Injizieren der Factory-Artefakte, Zusammenstellung des Installers und Erzeugung der Flash-Map. |
| `build_one.py` | Schlanker CLI-Einstiegspunkt. Liest den Variantennamen aus `sys.argv` und delegiert dann an `check_variant()` oder `build_variant()` in `common.py`. |

```mermaid
graph LR
    CLI["build_one.py<br/>(CLI-Einstiegspunkt)"]
    COMMON["common.py<br/>(Pipeline-Logik)"]
    VARIANTS["variants.py<br/>(Varianten-Registry)"]

    CLI -->|"importiert VARIANTS, FACTORY_VARIANTS"| VARIANTS
    CLI -->|"ruft build_variant() / check_variant() auf"| COMMON
    COMMON -->|"liest cmake / cwd / build_dir"| VARIANTS
```

---

## 3. Variantensystem

### 3.1 Designprinzip

Jede Variante ist ein einfaches Python-`dict` mit vier Schlüsseln:

| Schlüssel | Typ | Beschreibung |
|-----|------|-------------|
| `name` | `str` | Menschenlesbarer Bezeichner, wird auch als Suffix des Build-Verzeichnisses verwendet |
| `cmake` | `list[str]` | Geordnete Liste von `-D KEY=VALUE`-Argumenten, die unverändert an `idf.py` übergeben werden |
| `cwd` | `str` | Arbeitsverzeichnis für `idf.py` (`REPO_ROOT` für reguläre Varianten, `FACTORY_DIR` für die Factory-Variante) |
| `build_dir` | `str` | Absoluter Pfad zum Verzeichnis der Build-Artefakte |

### 3.2 Variantenregister (`VARIANTS` + `FACTORY_VARIANTS`)

```mermaid
graph TD
    subgraph FACTORY_VARIANTS
        FV1["factory_4mb<br/>cwd: Factory/<br/>MEMORY_4_MB=ON"]
    end
    subgraph VARIANTS ["VARIANTEN (reguläre Firmware)"]
        V1["4mb_wifi_fluidnc<br/>WIFI · SOCKET_CLIENT · FluidNC"]
        V2["4mb_serial_fluidnc<br/>SERIAL · FluidNC"]
        V3["4mb_serial_grbl<br/>SERIAL · GRBL"]
        V4["4mb_wifi_grblhal<br/>WIFI · SOCKET_CLIENT · grblHAL"]
    end
    FV1 -->|"benötigte Artefakte von"| V1
    FV1 -->|"benötigte Artefakte von"| V2
    FV1 -->|"benötigte Artefakte von"| V3
    FV1 -->|"benötigte Artefakte von"| V4
```

#### Funktionsmatrix

| Variante | Speicher | Transport | Firmware | MDNS | Socket-Client | WebUI |
|---------|--------|-----------|----------|------|---------------|-------|
| `4mb_wifi_fluidnc` | 4 MB | WiFi + seriell | FluidNC | ✓ | ✓ | — |
| `4mb_serial_fluidnc` | 4 MB | Seriell | FluidNC | — | — | — |
| `4mb_serial_grbl` | 4 MB | Seriell | GRBL | — | — | — |
| `4mb_wifi_grblhal` | 4 MB | WiFi + seriell | grblHAL | ✓ | ✓ | — |
| `4mb_serial_marlin` | 4 MB | Seriell | Marlin (a14 Grundlagenarbeit) | — | — | — |
| `factory_4mb` *(speziell)* | 4 MB | — | Factory App | — | — | — |

> **Hinweis:** `SOCKET_CLIENT_SERVICE=ON` wird für die WiFi-CNC-Steuerung verwendet (TCP-Socket zur Maschine). `WEBUI_SERVER` und `WS_SERVER_SERVICE` sind absichtlich auf OFF — die WiFi-Funktion ist ausschließlich der CNC-Verbindung gewidmet. Die Begründung finden Sie in der [feature resource matrix](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md).

### 3.3 `make_variant_args()` — Flag-Generierung

`make_variant_args()` beginnt damit, **jede** bekannte cmake-Option auf `OFF` zu setzen (`DEFAULT_OFF_CMAKE_ARGS`), und hebt anschließend gezielt bestimmte Flags auf `ON` an. Auf diese Weise können veraltete cmake-Cache-Werte aus einem vorherigen Build mit einem anderen Profil nicht in den aktuellen Build übergreifen.

```python
# Example output fragment:
make_variant_args("ESP32_3248S035C=ON", "MEMORY_4_MB=ON", "WIFI_SERVICE=ON")
# → [ '-D', 'ESP32_PIBOT_CNC_PENDANT_V1=OFF', …, '-D', 'ESP32_3248S035C=OFF', …,
#      '-D', 'ESP32_3248S035C=ON', '-D', 'MEMORY_4_MB=ON', '-D', 'WIFI_SERVICE=ON' ]
```

```mermaid
flowchart LR
    ALL["Liste ROOT_CMAKE_OPTIONS<br/>(alle Board- / Speicher- / Transport- /<br/>Firmware- / Funktions-Flags)"]
    DEFAULT["DEFAULT_OFF_CMAKE_ARGS<br/>[ '-D', 'FLAG=OFF', … ]"]
    CALL["make_variant_args('ESP32_3248S035C=ON', 'MEMORY_4_MB=ON', …)"]
    RESULT["Liste der cmake-Argumente<br/>[ '-D', 'FLAG=OFF', …, '-D', 'ESP32_3248S035C=ON', … ]"]

    ALL --> DEFAULT
    DEFAULT --> CALL
    CALL --> RESULT
```

Die finale Liste wird der `idf.py`-Befehlszeile angehängt, damit spätere `-D`-Einträge frühere für die zu aktivierenden Flags überschreiben.

---

## 4. Build-Pipeline

**Änderungen am a14-Build:**

- Der Name des Installationsverzeichnisses stammt aus CMake (`cmake/build_config_name.cmake`, das den Log-Level `_LOG_<LEVEL>` anhängt): `installer_config_name(cmake_args, build_dir)` liest `<build_dir>/build_config_name.txt` und greift vor jedem Configure auf `build_config_name()` zurück. `copy_factory_artifacts(cmake_args, build_dir)` verwendet es ebenfalls.
- `build_config_name()` (ohne Log-Suffix) wird an `generate_resources.py` als `--build-name` übergeben, damit ein Ressourcen-Binary zur Variante mit oder ohne Logs passt (Build-Trailer, siehe [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)).
- Neue Variante `4mb_serial_marlin` (Marlin-Vorbereitung, `TARGET_FW_MARLIN=ON`).


### 4.1 `build_variant()` — Kompletter Build

```mermaid
flowchart TD
    START(["build_variant(config)"])
    CLEAN{"--clean-Flag?"}
    WIPE["clean_build_dir(build_dir)\nclean installer_dir"]
    RETURN_CLEAN(["return 0"])
    PREPARE["prepare_build_dir(build_dir)\n• _ensure_clean_build_dir → wipe if IDF_TARGET mismatch\n• write .idf_target marker = 'esp32'"]
    GEN_RES["generate_resources(cmake_args, build_dir)\n• derive variant string (e.g. '4mb_wifi_fluidnc')\n• call generate_resources.py --variant … --resolution res_480_320\n• output: ui_resources_*.bin + esp3d_ui_offsets.h"]
    GEN_FAIL{"rc != 0?"}
    FAIL_RES(["FEHLGESCHLAGEN: Generierung von ui_resources"])
    CMAKE["run_cmake_build(cmake_args, cwd, build_dir)\n• idf.py -B build_dir flags -D PROD_BUILD=ON build\n• IDF_TARGET=esp32 forced in env\n• CMAKE_BUILD_PARALLEL_LEVEL from --jobs=N"]
    CMAKE_FAIL{"rc != 0?"}
    FAIL_BUILD(["FEHLGESCHLAGEN: cmake-Build"])
    SIZE["_show_size_report(build_dir, cwd)\n• idf.py size"]
    FACTORY_CHECK{"cwd == REPO_ROOT?\n(regular variant)"}
    COPY_FACTORY["copy_factory_artifacts(cmake_args)\n• Quelle: Factory/installer/ESP3D-FACTORY_4MB/\n• Factory automatisch bauen, falls Artefakte fehlen\n• bootloader_4MB.bin, partitions_4mb.bin, factory_4MB.bin kopieren\n• in installer_history.log protokollieren"]
    FACTORY_FAIL{"rc != 0?"}
    FAIL_FACTORY(["FEHLGESCHLAGEN: Factory-Artefakte"])
    COPY_UI["_copy_ui_resources_bin(build_dir, installer_dir)\n• ui_resources_*.bin nach installer/<config>/ kopieren"]
    PKG_KIT["_package_user_resources_kit(cmake_args, build_dir, installer_dir)\n• package_user_resources_kit.py aufrufen\n• Ausgabe: installer/<config>/ui_resources_kit/"]
    LOG["_log_firmware_artifacts(name, build_dir, installer_dir, cmake_args)\n• FIRMWARE-Abschnitt an installer_history.log anhängen"]
    FLASHMAP["generate_flash_map(config)\n• flash_mgr.py --variant-dir … --generate aufrufen\n• Ausgabe: installer/<config>/<config>.json"]
    OK(["return 0 - OK"])

    START --> CLEAN
    CLEAN -- ja --> WIPE --> RETURN_CLEAN
    CLEAN -- nein --> PREPARE --> GEN_RES
    GEN_RES --> GEN_FAIL
    GEN_FAIL -- ja --> FAIL_RES
    GEN_FAIL -- nein --> CMAKE
    CMAKE --> CMAKE_FAIL
    CMAKE_FAIL -- ja --> FAIL_BUILD
    CMAKE_FAIL -- nein --> SIZE --> FACTORY_CHECK
    FACTORY_CHECK -- ja --> COPY_FACTORY --> FACTORY_FAIL
    FACTORY_FAIL -- ja --> FAIL_FACTORY
    FACTORY_FAIL -- nein --> COPY_UI --> PKG_KIT --> LOG --> FLASHMAP --> OK
    FACTORY_CHECK -- nein --> OK
```

### 4.2 `check_variant()` — Nur Konfigurationsprüfung

Ein leichtgewichtiger Pfad, der `idf.py reconfigure` ausführt (nur cmake-Konfigurationsdurchlauf, keine Kompilierung), um die cmake-Flags zu überprüfen, ohne Binärdateien zu erzeugen.

```mermaid
flowchart TD
    START(["check_variant(config)"])
    PREPARE["prepare_build_dir(build_dir)"]
    CMAKE["run_cmake_check(cmake_args, cwd, build_dir)\n• idf.py -B build_dir, Flags neu konfigurieren"]
    FAIL{"rc != 0?"}
    FAIL_OUT(["FAILED: Fehler ausgeben, rc zurückgeben"])
    OK(["OK: 0 zurückgeben"])

    START --> PREPARE --> CMAKE --> FAIL
    FAIL -- ja --> FAIL_OUT
    FAIL -- nein --> OK
```

### 4.3 Automatischer Bootstrap der Factory-Artefakte

Reguläre Varianten sind auf Bootloader- und Partitionstabelle-Binärdateien angewiesen, die von der Factory-Variante kompiliert werden. `copy_factory_artifacts()` implementiert eine selbstheilende Abhängigkeit:

```mermaid
flowchart TD
    CHECK["_factory_artifacts_complete(Factory/installer/ESP3D-FACTORY_4MB/)"]
    PRESENT{"bootloader_*.bin\nfound?"}
    BUILD_FACTORY["_build_missing_factory(source_dir)\n→ build_variant(factory_4mb config)"]
    VERIFY{"artifacts\ncomplete now?"}
    ERROR(["FEHLER: kann keine Factory-Artefakte erstellen"])
    COPY["copy all files except size_report.txt\n→ installer/<config_name>/\nappend to installer_history.log"]
    DONE(["0 zurückgeben"])

    CHECK --> PRESENT
    PRESENT -- ja --> COPY --> DONE
    PRESENT -- nein --> BUILD_FACTORY --> VERIFY
    VERIFY -- ja --> COPY
    VERIFY -- nein --> ERROR
```

### 4.4 IDF_TARGET-Absicherung

Um zu verhindern, dass veraltete Build-Verzeichnisse eines anderen Chip-Ziels (z. B. ein ESP32-S3-Build) eine unbemerkte Fehlkompilierung verursachen, schreibt `prepare_build_dir()` eine Markerdatei `.idf_target` und löscht das Verzeichnis, wenn das zwischengespeicherte Ziel nicht mit `"esp32"` übereinstimmt.

```mermaid
flowchart LR
    DIR_EXISTS{"build_dir vorhanden?"}
    READ_MARKER[".idf_target lesen"]
    MATCH{"cached == 'esp32'?"}
    WIPE["shutil.rmtree(build_dir)\n(Abweichung: löschen)"]
    MKDIR["os.makedirs(build_dir)"]
    WRITE[".idf_target = 'esp32' schreiben"]

    DIR_EXISTS -- Ja --> READ_MARKER --> MATCH
    MATCH -- Nein --> WIPE --> MKDIR --> WRITE
    MATCH -- Ja --> WRITE
    DIR_EXISTS -- Nein --> MKDIR --> WRITE
```

---

## 5. Verzeichnis- und Pfadkonventionen

```
<REPO_ROOT>/
├── build/
│   └── esp32_3248s035c_<variant>/          ← idf.py build artifacts (.elf, .bin, .map, …)
│       ├── .idf_target                     ← IDF_TARGET guard marker ("esp32")
│       ├── ui_resources_<variant>.bin      ← generated by generate_resources.py
│       ├── ui_resources_manifest_<v>.json  ← manifest used by kit packager
│       └── esp3d_ui_offsets.h              ← generated offsets header
│
├── installer/
│   └── ESP32_3248S035C_4MB_<radio>_<fw>/  ← assembled installer directory
│       ├── bootloader_4MB.bin             ← from Factory (factory_4mb variant)
│       ├── partitions_4mb.bin             ← from Factory
│       ├── factory_4MB.bin                ← from Factory
│       ├── firmware.bin                   ← main pendant firmware
│       ├── ota_data_initial.bin           ← OTA partition initial state
│       ├── ui_resources_<variant>.bin     ← UI resources partition
│       ├── ui_resources_kit/              ← standalone customization kit
│       │   └── …                          ← see tools_build_scripts
│       ├── ESP32_3248S035C_4MB_….json     ← flash map (flash_mgr output)
│       └── installer_history.log          ← append-only audit log
│
└── boards/esp32_3248s035c/
    ├── build_scripts/
    │   ├── build_one.py
    │   ├── common.py
    │   └── variants.py
    ├── Factory/
    │   ├── build/factory_4mb/             ← factory app build artifacts
    │   └── installer/
    │       └── ESP3D-FACTORY_4MB/         ← factory installer output (source for copy)
    ├── resources/                         ← (optional) board-specific UI overrides
    ├── partitions_4mb.csv
    └── flash_params.json                  ← (optional) board flash parameters for flash_mgr
```

### Benennung des Installationsverzeichnisses

`build_config_name()` leitet den Namen des Installations-Unterverzeichnisses aus den cmake-Flags ab:

```
ESP32_3248S035C_<memory>_<radio>_<firmware>

Examples:
  ESP32_3248S035C_4MB_wifi_fluidnc
  ESP32_3248S035C_4MB_serial_grbl
  ESP32_3248S035C_4MB_wifi_grblhal
```

Für die Factory-Variante (`cwd == FACTORY_DIR`) wird stattdessen der feste Name `ESP3D-FACTORY_4MB` verwendet.

---

## 6. Komponentenreferenz

### 6.1 `variants.py`

#### `make_variant_args(*on_flags) → list[str]`

Erzeugt die cmake-Argumentliste für eine Variante. Ausgangspunkt ist `DEFAULT_OFF_CMAKE_ARGS` (alle Flags in `ROOT_CMAKE_OPTIONS` auf `OFF` gesetzt), und jedes Element in `on_flags` wird als `-D <flag>` angehängt, um es auf `ON` zu überschreiben.

#### `ROOT_CMAKE_OPTIONS`

Zentrale Liste aller umschaltbaren cmake-Optionen im gesamten Projekt, gruppiert nach Kategorie:

| Kategorie | Beispiele |
|----------|---------|
| Board-Auswahl | `ESP32_3248S035C`, `ESP32_3248S035R`, `ESP32S3_4827S043C`, … |
| Speicher | `MEMORY_4_MB`, `MEMORY_8_MB`, `MEMORY_16_MB` |
| PSRAM | `PSRAM_NONE`, `PSRAM_2_MB`, `PSRAM_4_MB`, `PSRAM_8_MB` |
| Firmware-Ziel | `TARGET_FW_FLUIDNC`, `TARGET_FW_GRBLHAL`, `TARGET_FW_GRBL`, … |
| Transportwege | `SERIAL_SERVICE`, `WIFI_SERVICE`, `BT_SERVICE`, `BT_SERIAL_SERVICE`, … |
| Funktionen | `TFT_UI_SERVICE`, `SD_CARD_SERVICE`, `MDNS_SERVICE`, `SOCKET_CLIENT_SERVICE`, … |

#### `VARIANTS`

| Schlüssel | `cwd` | `build_dir` |
|-----|-------|-------------|
| `4mb_wifi_fluidnc` | `REPO_ROOT` | `build/esp32_3248s035c_4mb_wifi_fluidnc` |
| `4mb_serial_fluidnc` | `REPO_ROOT` | `build/esp32_3248s035c_4mb_serial_fluidnc` |
| `4mb_serial_grbl` | `REPO_ROOT` | `build/esp32_3248s035c_4mb_serial_grbl` |
| `4mb_wifi_grblhal` | `REPO_ROOT` | `build/esp32_3248s035c_4mb_wifi_grblhal` |
| `4mb_serial_marlin` | `REPO_ROOT` | `build/esp32_3248s035c_4mb_serial_marlin` |

#### `FACTORY_VARIANTS`

| Schlüssel | `cwd` | `build_dir` |
|-----|-------|-------------|
| `factory_4mb` | `boards/esp32_3248s035c/Factory` | `Factory/build/factory_4mb` |

---

### 6.2 `common.py`

#### Konstanten

| Name | Wert / Quelle |
|------|---------------|
| `BOARD_ROOT` | `boards/esp32_3248s035c/` |
| `REPO_ROOT` | Zwei Ebenen über `build_scripts/` |
| `IDF_PATH` | `$IDF_PATH`-Umgebungsvariable, Standard `C:\Users\luc\esp\v5.4.3\esp-idf` |
| `IDF_PY` | `$IDF_PATH/tools/idf.py` |
| `RESOLUTION` | `"res_480_320"` (fest codiert für dieses Board) |
| `EXPECTED_IDF_TARGET` | `"esp32"` |
| `GENERATE_RESOURCES` | `tools/build_scripts/generate_resources.py` |
| `PACKAGE_USER_KIT` | `tools/build_scripts/package_user_resources_kit.py` |

#### Öffentliche Funktionen

| Funktion | Signatur | Zweck |
|----------|-----------|---------|
| `build_variant` | `(config: dict) → int` | Führt die komplette Build-Pipeline für eine Variante aus |
| `check_variant` | `(config: dict) → int` | Führt nur cmake reconfigure aus (keine Kompilierung) |
| `installer_dir_for` | `(config: dict) → str \| None` | Berechnet den Pfad des Installations-Ausgabeverzeichnisses |
| `generate_flash_map` | `(config: dict)` | Ruft `flash_mgr.py --generate` nach einem erfolgreichen Build auf |

#### Interne Funktionen

| Funktion | Zweck |
|----------|---------|
| `parse_cmake_flags(cmake_args)` | Parst die Paare `-D KEY=VALUE` aus der cmake-Argumentliste zu einem `dict` |
| `build_config_name(cmake_args)` | Leitet den menschenlesbaren Konfigurationsnamen ab (wird als Name des Installationsverzeichnisses verwendet) |
| `resource_variant_string(cmake_args)` | Leitet die `--variant`-Zeichenkette für `generate_resources.py` ab (z. B. `"4mb_wifi_fluidnc"`); gibt `None` für Factory-Varianten zurück |
| `generate_resources(cmake_args, build_dir)` | Ruft `generate_resources.py` auf; wird still übersprungen, wenn keine Ressourcen-Variante vorhanden ist |
| `copy_factory_artifacts(cmake_args)` | Kopiert die Factory-Binärdateien in das Installationsverzeichnis; baut die Factory automatisch, wenn sie fehlt |
| `_factory_artifacts_complete(source_dir)` | Gibt `True` zurück, nur wenn `source_dir` mindestens eine `bootloader_*.bin` enthält |
| `_build_missing_factory(source_dir)` | Identifiziert und baut die passende Factory-Variante durch Vergleich der Installationsverzeichnisse |
| `prepare_build_dir(build_dir)` | Erstellt das Build-Verzeichnis und schreibt `.idf_target`; löscht es zuerst bei abweichendem Ziel |
| `_ensure_clean_build_dir(build_dir)` | Löscht das Build-Verzeichnis, wenn der Marker `.idf_target` nicht mit `EXPECTED_IDF_TARGET` übereinstimmt |
| `run_cmake_build(cmake_args, cwd, build_dir)` | Führt `idf.py … build` mit erzwungenem `IDF_TARGET=esp32` in der Umgebung aus |
| `run_cmake_check(cmake_args, cwd, build_dir)` | Führt `idf.py … reconfigure` aus |
| `clean_build_dir(build_dir)` | `shutil.rmtree` mit Prüfung auf Existenz |
| `_show_size_report(build_dir, cwd)` | Führt `idf.py size` aus (nur Informationszwecke, nicht kritisch) |
| `_copy_ui_resources_bin(build_dir, installer_dir)` | Kopiert `ui_resources_*.bin` vom Build-Verzeichnis in das Installationsverzeichnis |
| `_package_user_resources_kit(cmake_args, build_dir, installer_dir)` | Ruft `package_user_resources_kit.py` auf; Fehler sind nicht kritisch (WARN) |
| `_log_firmware_artifacts(variant_name, build_dir, installer_dir, cmake_args)` | Hängt einen Abschnitt `FIRMWARE` an `installer_history.log` an |
| `ensure_idf_py()` | Bricht mit einer klaren Fehlermeldung ab, wenn der Pfad `IDF_PY` nicht existiert |
| `_get_jobs_env_value()` | Extrahiert `--jobs=N` aus `sys.argv` zur Verwendung als `CMAKE_BUILD_PARALLEL_LEVEL` |

---

### 6.3 `build_one.py`

#### `main()`

```
Usage:  python build_one.py <variant_name> [--clean] [--check]

Flags:
  --clean   Wipe build_dir and installer_dir, then exit (no compilation)
  --check   Run cmake reconfigure only (no compilation)
  (none)    Full build pipeline

Exit codes:
  0   Success (or --clean completed)
  1   Unknown variant or missing argument
  N   Propagated subprocess exit code from idf.py / cmake
```

Die zusammengeführte Registry (`{**FACTORY_VARIANTS, **VARIANTS}`) bedeutet, dass `factory_4mb` und alle regulären Varianten über dieselbe CLI erreichbar sind, ohne zwischen den beiden Dictionaries zu unterscheiden.

---

## 7. Umgebung und Voraussetzungen

| Anforderung | Details |
|------------|---------|
| ESP-IDF | v5.4.3, aktiviert in der aktuellen Shell (`idf.py` im PATH oder `IDF_PATH` gesetzt) |
| Python | 3.x (die Skripte rufen sich selbst über `sys.executable` erneut auf) |
| `IDF_PATH` | Muss auf das ESP-IDF-Wurzelverzeichnis zeigen; Standard-Fallback ist `C:\Users\luc\esp\v5.4.3\esp-idf` |
| Board-IDF-Ziel | `esp32` (erzwingen über die Umgebungsvariable `IDF_TARGET` und die Markierungsdatei `.idf_target`) |
| `tools/build_scripts/generate_resources.py` | Erforderlich für die Generierung der UI-Ressourcen-Partition |
| `tools/build_scripts/package_user_resources_kit.py` | Erforderlich für das Kit-Packaging (nicht kritisch, wenn es fehlschlägt) |
| `tools/flash_scripts/flash_mgr.py` | Erforderlich für die Generierung der Flash-Map-JSON (wird nach dem Build aufgerufen) |

> **Parallele Builds:** Übergeben Sie `--jobs=N` über `build_mgr.py`. Der Wert wird in der Umgebung als `CMAKE_BUILD_PARALLEL_LEVEL` weitergereicht; `idf.py` akzeptiert `-j` nicht direkt.

> **Produktions- vs. Entwicklungs-Builds:** Standardmäßig (wenn `--dev` fehlt) wird der cmake-Flag `-D PROD_BUILD=ON` automatisch eingefügt. Übergeben Sie `--dev` auf der Befehlszeile, um ihn zu unterdrücken.

---

## 8. Verwendung

### Eine einzelne Variante bauen

```bash
# From the repo root, with ESP-IDF activated:
python boards/esp32_3248s035c/build_scripts/build_one.py 4mb_wifi_fluidnc
python boards/esp32_3248s035c/build_scripts/build_one.py 4mb_serial_grbl
python boards/esp32_3248s035c/build_scripts/build_one.py factory_4mb
```

### Build- und Installer-Verzeichnisse einer Variante bereinigen

```bash
python boards/esp32_3248s035c/build_scripts/build_one.py 4mb_wifi_fluidnc --clean
```

### cmake-Konfiguration ohne Kompilierung überprüfen

```bash
python boards/esp32_3248s035c/build_scripts/build_one.py 4mb_serial_grbl --check
```

### Alle verfügbaren Varianten auflisten

```bash
python boards/esp32_3248s035c/build_scripts/build_one.py
# Prints: Available variants: factory_4mb, 4mb_wifi_fluidnc, …
```

### Alle Varianten über build\_mgr erstellen

Das übergeordnete `tools/build_scripts/build_mgr.py` steuert Multi-Board-, Multi-Varianten-Builds und gibt `--jobs=N` für die Parallelisierung weiter. Details siehe [tools\_build\_scripts](tools_build_scripts.md).

---

## 9. Abhängigkeiten zwischen Modulen

```mermaid
graph TD
    BS["esp32_3248s035c_build_scripts<br/>(build_one.py · common.py · variants.py)"]

    subgraph Externe Tools
        GENRES["tools/build_scripts/generate_resources.py<br/>Binärdatei der UI-Ressourcen-Partition"]
        PKGKIT["tools/build_scripts/package_user_resources_kit.py<br/>eigenständiges ui_resources_kit/"]
        FLASHMGR["tools/flash_scripts/flash_mgr.py<br/>Flash-Map-JSON"]
        IDFY["idf.py (ESP-IDF v5.4.3)<br/>cmake + ninja Build"]
    end

    subgraph Benachbarte Module
        BSP["esp32_3248s035c_bsp<br/>in die Firmware kompiliert"]
        FACTORYMOD["esp32_3248s035c_factory<br/>(Quelle der Factory-Artefakte)"]
    end

    subgraph Installer-Ausgabe
        INSTALLER["installer/<br/>ESP32_3248S035C_4MB_…/"]
    end

    BS -->|"subprocess"| GENRES
    BS -->|"subprocess"| PKGKIT
    BS -->|"subprocess"| FLASHMGR
    BS -->|"subprocess"| IDFY
    IDFY -->|"firmware.bin"| INSTALLER
    GENRES -->|"ui_resources_*.bin"| INSTALLER
    PKGKIT -->|"ui_resources_kit/"| INSTALLER
    FLASHMGR -->|"*.json Flash-Map"| INSTALLER
    FACTORYMOD -->|"shutil.copy2<br/>Bootloader · Partitionen · factory.bin"| INSTALLER
    BSP -.->|"cmake-Komponente"| IDFY

    classDef ext fill:#e8f4f8,stroke:#2980b9
    classDef sib fill:#fef9e7,stroke:#f39c12
    classDef art fill:#eafaf1,stroke:#27ae60
    class GENRES,PKGKIT,FLASHMGR,IDFY ext
    class BSP,FACTORYMOD sib
    class INSTALLER art
```

### Übersicht der Abhängigkeiten

| Abhängigkeit | Richtung | Art |
|-----------|-----------|--------|
| [esp32\_3248s035c\_factory](esp32_3248s035c_factory.md) | Verwendet Build-Ergebnisse | `shutil.copy2` von `bootloader_4MB.bin`, `partitions_4mb.bin`, `factory_4MB.bin` aus `Factory/installer/ESP3D-FACTORY_4MB/` |
| [esp32\_3248s035c\_bsp](esp32_3248s035c_bsp.md) | In die Firmware kompiliert | ESP-IDF-cmake-Komponente — keine direkte Python-Abhängigkeit |
| [tools\_build\_scripts](tools_build_scripts.md) — `generate_resources.py` | Subprocess-Aufruf | Erzeugt `ui_resources_*.bin` und `esp3d_ui_offsets.h` für die Display-Partition |
| [tools\_build\_scripts](tools_build_scripts.md) — `package_user_resources_kit.py` | Subprocess-Aufruf (nicht kritisch) | Stellt das eigenständige Anpassungs-Kit für Benutzer zusammen |
| `tools/flash_scripts/flash_mgr.py` | Subprocess-Aufruf | Erzeugt die Flash-Map-JSON pro Variante, die vom Web-Installer verwendet wird |
| [pibot\_pendant\_v1\_0\_build\_scripts](pibot_pendant_v1_0_build_scripts.md) | Struktureller Gegenpart | Identisches Muster mit drei Dateien; nützliche Referenz für den Vergleich auf einem anderen Board |
