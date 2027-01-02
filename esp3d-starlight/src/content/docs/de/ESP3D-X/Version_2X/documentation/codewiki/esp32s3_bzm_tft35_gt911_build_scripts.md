---
title: "esp32s3_bzm_tft35_gt911_build_scripts"
---

# esp32s3_bzm_tft35_gt911_build_scripts

## Einführung

Das Modul `esp32s3_bzm_tft35_gt911_build_scripts` enthält die board-spezifische Python-Build-Automatisierung für das Hardware-Ziel **ESP32-S3 BZM TFT35 GT911** — ein ESP32-S3-Board mit einem ST7796-SPI-Display mit 480×320 und einem GT911-Kapazitäts-Touchcontroller.

Diese Skripte befinden sich in `boards/esp32s3_bzm_tft35_gt911/build_scripts/` und dienen als einziger maßgeblicher Einstiegspunkt zum Kompilieren, Packen und Installieren einer beliebigen Firmware-Variante für dieses Board. Sie steuern die gesamte Pipeline: Erzeugung der UI-Ressourcen, ESP-IDF-cmake-Builds über `idf.py`, Verwaltung der Fabrik-Artefakte, Verpackung des Installers und Erzeugung der Flash-Map.

Das Modul ist eine Instanz eines board-spezifischen Build-Musters, das sich über die BSP-Schicht wiederholt; seine geschwisterlichen Gegenstücke folgen einer identischen Struktur mit drei Dateien. Wo diese Boards in der Hardware abweichen (Display-Treiber, Touchcontroller, Auflösung, Speicher), sind die Unterschiede vollständig in `variants.py` und in den Dateien `CMakeLists.txt` / `sdkconfig` des Boards gekapselt — die Pipeline-Logik in `common.py` ist per Konvention gemeinsam genutzt.

---

## Architektur

### Modulstruktur

```
boards/esp32s3_bzm_tft35_gt911/
└── build_scripts/
    ├── build_one.py      # CLI entry point — builds or checks a single named variant
    ├── common.py         # Build pipeline engine and helper utilities
    └── variants.py       # Variant matrix (cmake flags + paths for every build config)
```

### Komponentenbeziehungen

```mermaid
graph TD
    A[build_one.py\n::main] -->|sucht Variant-Konfiguration| B[variants.py\n::make_variant_args]
    A -->|delegiert an| C[common.py\n::build_variant]
    A -->|delegiert an| D[common.py\n::check_variant]

    B --> E[VARIANTS dict\n8mb_wifi_fluidnc\n8mb_serial_fluidnc\n8mb_serial_grbl\n8mb_wifi_grblhal]
    B --> F[FACTORY_VARIANTS dict\nfactory_8mb]

    C --> G[generate_resources.py\ntools/build_scripts/]
    C --> H[idf.py build\nESP-IDF v5.4.3]
    C --> I[Factory-Artefakte\nBootloader + Partitionen]
    C --> J[package_user_resources_kit.py\ntools/build_scripts/]
    C --> K[flash_mgr.py\ntools/flash_scripts/]

    D --> H
```

### Position im übergeordneten System

```mermaid
graph LR
    subgraph Board_BSP["boards/esp32s3_bzm_tft35_gt911/"]
        BS[build_scripts/\nbuild_one.py\ncommon.py\nvariants.py]
        BSP[components/bsp/\nboard_init.c]
        FAC[Factory/\nFactory-App + Bootloader]
    end

    subgraph Tools["tools/build_scripts/"]
        GR[generate_resources.py]
        PK[package_user_resources_kit.py]
        FM[flash_mgr.py]
    end

    subgraph Output["installer/<variant>/"]
        BIN[Firmware .bin]
        BOOT[bootloader_8MB.bin]
        PART[partitions_8MB.bin]
        UI[ui_resources_*.bin]
        KIT[ui_resources_kit/]
        MAP[variant.json]
    end

    BS -->|Aufrufe| GR
    BS -->|ruft idf.py auf| BSP
    BS -->|Kopien von| FAC
    BS -->|Aufrufe| PK
    BS -->|Aufrufe| FM
    BS -->|erzeugt| Output
```

> Siehe [esp32s3_bzm_tft35_gt911_bsp.md](esp32s3_bzm_tft35_gt911_bsp.md) für die BSP-Laufzeitschicht, auf die dieser Build abzielt.  
> Siehe [esp32s3_bzm_tft35_gt911_factory_app.md](esp32s3_bzm_tft35_gt911_factory_app.md) für die Factory-App, deren Artefakte hier verwendet werden.  
> Siehe [tools_build_scripts.md](tools_build_scripts.md) für die gemeinsame Toolchain zur Ressourcengenerierung, die von diesen Skripten aufgerufen wird.

---

## Komponentenreferenz

### `variants.py` — Variantenmatrix

#### `make_variant_args(*on_flags)`

Die Grundlage des Variantensystems. Sie erzeugt eine vollständige Liste von cmake-`-D`-Argumenten durch:

1. Ausgangspunkt ist `DEFAULT_OFF_CMAKE_ARGS` — jede bekannte cmake-Option (Board-Auswahlen, Speicher, PSRAM, Transportwege, Firmware-Ziele, Funktionen) wird explizit auf `OFF` gesetzt.
2. Erweitern dieser Liste um jedes `on_flags`-Argument im Format `-D <flag>` (enthält bereits `=ON`).

**Warum zuerst all-OFF?**  
ESP-IDF cmake cacht Werte zwischen den Builds. Ohne alle Optionen explizit zu nullen, könnte ein veralteter Cache einer vorherigen Variante in einem neuen Build unbemerkt Funktionen aktivieren. Die all-OFF-Basis verhindert eine Kreuzkontamination zwischen Varianten.

```python
# Example: produce cmake args for the 8mb_wifi_fluidnc variant
make_variant_args(
    "ESP32S3_BZM_TFT35_GT911=ON",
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
# → [..., "-D", "ESP32S3_BZM_TFT35_GT911=OFF", ..., "-D", "ESP32S3_BZM_TFT35_GT911=ON", ...]
```

#### Varianten-Registry

Alle Varianten sind als Python-Dicts in `VARIANTS` und `FACTORY_VARIANTS` definiert. Jeder Eintrag enthält:

| Schlüssel | Beschreibung |
|-----|-------------|
| `name` | Kanonische Bezeichner-Zeichenkette |
| `cmake` | Liste der von `make_variant_args` erzeugten `-D`-Argumente |
| `cwd` | Arbeitsverzeichnis für `idf.py` (`REPO_ROOT` für die Firmware, `FACTORY_DIR` für die Factory) |
| `build_dir` | Absoluter Pfad zum cmake-Build-Verzeichnis |

**Firmware-Varianten (`VARIANTS`)**

| Variantenname | Speicher | Übertragung | Firmware | Bemerkenswerte Funktionen |
|---|---|---|---|---|
| `8mb_wifi_fluidnc` | 8 MB | WiFi (Socket-Client) | FluidNC | mDNS, LUA, TFT-Benutzeroberfläche, Touch |
| `8mb_serial_fluidnc` | 8 MB | UART seriell | FluidNC | TFT-Benutzeroberfläche, Touch |
| `8mb_serial_grbl` | 8 MB | UART seriell | GRBL | TFT-Benutzeroberfläche, Touch |
| `8mb_wifi_grblhal` | 8 MB | WiFi (Socket-Client) | grblHAL | mDNS, TFT-Benutzeroberfläche, Touch |

**Factory-Variante (`FACTORY_VARIANTS`)**

| Variantenname | Speicher | Zweck |
|---|---|---|
| `factory_8mb` | 8 MB | Erstes Flashen: benutzerdefinierter Bootloader + Partitionstabelle + Factory-App |

> **Hinweis**: Factory-Varianten setzen `cwd = FACTORY_DIR` (das Unterverzeichnis `Factory/`) und werden getrennt von der Haupt-Firmware gebaut. Sie erzeugen die Bootloader- und Partitions-Binärdateien, von denen alle regulären Varianten abhängen.

#### Board-spezifische Konstanten

| Konstante | Wert | Zweck |
|---|---|---|
| `RESOLUTION` | `"res_480_320"` | Wird an `generate_resources.py` übergeben, um die richtigen Symbol-/Schriftgrößen für das 480×320 ST7796-Display auszuwählen |
| `EXPECTED_IDF_TARGET` | `"esp32s3"` | Wird in die Build-Umgebung erzwungen, um eine abweichende IDF-Zielplattform durch VSCode- oder Shell-Einstellungen zu verhindern |

---

### `common.py` — Build-Pipeline-Engine

#### `build_variant(config)`

Die primäre Build-Funktion. Führt die komplette Pipeline für ein gegebenes Varianten-Konfig-Dictionary aus.

```mermaid
flowchart TD
    Start([build_variant aufgerufen]) --> Clean{--clean-Flag?}
    Clean -->|Ja| Wipe[wipe build_dir\nwipe installer_dir\nreturn 0]
    Clean -->|Nein| Prep[prepare_build_dir\ntag dir with .idf_target]

    Prep --> GenRes[generate_resources\nui_resources partition .bin\nesp3d_ui_offsets.h]
    GenRes --> ResFail{Fehlgeschlagen?}
    ResFail -->|Ja| Fail([FEHLGESCHLAGEN])
    ResFail -->|Nein| CMake[run_cmake_build\nidf.py -B build_dir build]

    CMake --> CMakeFail{Fehlgeschlagen?}
    CMakeFail -->|Ja| Fail
    CMakeFail -->|Nein| Size[_show_size_report\nidf.py size]

    Size --> IsMain{cwd == REPO_ROOT?\nFirmware-Variante}
    IsMain -->|Nein - Werksvariante| Done([OK])
    IsMain -->|Ja| CopyFac[copy_factory_artifacts\nBootloader + Partitionen]
    CopyFac --> FacFail{Fehlgeschlagen?}
    FacFail -->|Ja| Fail
    FacFail -->|Nein| CopyUI[_copy_ui_resources_bin\nui_resources_*.bin]
    CopyUI --> Kit[_package_user_resources_kit\nui_resources_kit/]
    Kit --> Log[_log_firmware_artifacts\ninstaller_history.log]
    Log --> Map[generate_flash_map\nvariant.json]
    Map --> Done
```

**Wichtigste Verhaltensweisen**:

- `--clean` überspringt den gesamten Build und entfernt nur Artefakte — es gibt unmittelbar nach dem Aufräumen `0` zurück.
- Bei Factory-Varianten (`cwd != REPO_ROOT`) laufen nur die Schritte bis `_show_size_report`. Die Schritte zum Packen der Artefakte werden übersprungen.
- Wenn `copy_factory_artifacts` fehlende Factory-Binärdateien findet, **stößt es automatisch einen Factory-Build an**, bevor es fortfährt. Dadurch sind der Bootloader und die Partitionstabelle immer verfügbar.

#### `check_variant(config)`

Ein leichter Prüfmodus, der `idf.py reconfigure` (nur cmake-Konfiguration) ohne Kompilieren ausführt. Wird mit dem Flag `--check` in `build_one.py` verwendet. Nützlich, um cmake-Flags und sdkconfig zu prüfen, ohne die Kosten des vollständigen Builds zu tragen.

#### Hilfsfunktionen zur Ressourcenerzeugung

| Funktion | Zweck |
|---|---|
| `resource_variant_string(cmake_args)` | Wandelt cmake-Flags in die Variantenzeichenkette von `generate_resources.py` um (z. B. `8mb_wifi_fluidnc`). Gibt `None` für Factory-Varianten zurück, die keine UI-Ressourcen-Partition haben. |
| `generate_resources(cmake_args, build_dir)` | Ruft `tools/build_scripts/generate_resources.py` mit den korrekten Argumenten `--variant`, `--resolution`, `--partition-csv` und `--out` auf. Übergibt optional `--board-resources`, wenn unter dem Board-Stammverzeichnis ein Verzeichnis `resources/` existiert. |

#### Verwaltung des Build-Verzeichnisses

| Funktion | Zweck |
|---|---|
| `prepare_build_dir(build_dir)` | Stellt sicher, dass `build_dir` existiert, und schreibt eine Markerdatei `.idf_target`. Ruft zuerst `_ensure_clean_build_dir` auf, um das Verzeichnis zu leeren, wenn das zwischengespeicherte Target nicht mit `esp32s3` übereinstimmt. |
| `_ensure_clean_build_dir(build_dir)` | Liest `.idf_target` aus einem vorhandenen Build-Verzeichnis. Wenn der Wert nicht mit `EXPECTED_IDF_TARGET` übereinstimmt, wird das Verzeichnis mit `shutil.rmtree` entfernt, um eine Beschädigung durch ein anderes Target zu verhindern. |

#### Verwaltung der Factory-Artefakte

| Funktion | Zweck |
|---|---|
| `copy_factory_artifacts(cmake_args)` | Kopiert Bootloader- und Partitions-Binärdateien aus `Factory/installer/ESP3D-FACTORY_8MB/` nach `installer/<variant>/`. Überspringt `size_report.txt`, um den eigenen Bericht der Firmware-Variante nicht zu überschreiben. |
| `_factory_artifacts_complete(source_dir)` | Gibt `True` nur zurück, wenn `source_dir` existiert und mindestens eine Datei `bootloader_*.bin` enthält. Ein leeres Verzeichnis (mit cmake konfiguriert, aber nie gebaut) wird wie ein fehlendes Verzeichnis behandelt. |
| `_build_missing_factory(source_dir)` | Sucht die Factory-Variante, deren Installer-Ausgabe mit `source_dir` übereinstimmt, und ruft dafür `build_variant` auf. Wird für automatische Factory-Neubauten verwendet. |

#### Packen des Installers

| Funktion | Zweck |
|---|---|
| `_copy_ui_resources_bin(build_dir, installer_dir)` | Kopiert alle Dateien `ui_resources_*.bin` aus dem Build-Verzeichnis in das Installer-Verzeichnis. |
| `_package_user_resources_kit(cmake_args, build_dir, installer_dir)` | Ruft `tools/build_scripts/package_user_resources_kit.py` auf, um das eigenständige Verzeichnis `ui_resources_kit/` zusammenzustellen — ein in sich geschlossenes Paket, mit dem Endbenutzer Symbole, Schriftarten und Designfarben anpassen können, ohne das gesamte Repository auszuchecken. Erfordert ein Manifest-JSON, das von `generate_resources.py` erzeugt wird. |
| `generate_flash_map(config)` | Ruft `tools/flash_scripts/flash_mgr.py --generate` auf, um das Flash-Map-JSON der Variante zu erzeugen, mit dem der Web-Installer und die Flash-Werkzeuge genau wissen, was an welcher Adresse geflasht werden muss. |
| `_log_firmware_artifacts(...)` | Hängt einen Abschnitt mit Zeitstempel an `installer_history.log` an, der jede Datei zu Zwecken der Nachvollziehbarkeit als `FACTORY` oder `FIRMWARE` einordnet. |

#### Hilfsfunktionen für die cmake-Benennung

| Funktion | Zweck |
|---|---|
| `build_config_name(cmake_args)` | Leitet aus den cmake-Flags den für Menschen lesbaren Namen des Variantenausgabeverzeichnisses ab (z. B. `ESP32S3_BZM_TFT35_GT911_8MB_wifi_fluidnc`). Wird sowohl für `installer/<subdir>` als auch für Logeinträge verwendet. |
| `installer_dir_for(config)` | Gibt den absoluten Installer-Ausgabepfad für jede Variantenkonfiguration zurück. Reguläre Varianten werden `REPO_ROOT/installer/<build_config_name>` zugeordnet, Factory-Varianten `Factory/installer/ESP3D-FACTORY_8MB`. |
| `parse_cmake_flags(cmake_args)` | Parst eine cmake-`-D`-Argumentliste in ein `{name: value}`-Dictionary. Behandelt sowohl die Form `-D NAME=VALUE` (zwei Tokens) als auch `-DNAME=VALUE` (ein Token). |

#### Verwaltung von Umgebung und IDF

| Funktion | Zweck |
|---|---|
| `ensure_idf_py()` | Prüft, ob `idf.py` unter `IDF_PATH/tools/idf.py` existiert. Gibt eine deutliche Fehlermeldung aus und beendet sich, wenn es nicht gefunden wird. `IDF_PATH` wird aus der Umgebung gelesen (Standard `C:\Users\luc\esp\v5.4.3\esp-idf`). |
| `run_cmake_build(cmake_args, cwd, build_dir)` | Stellt `python idf.py -B <build_dir> <cmake_args> [-D PROD_BUILD=ON] build` zusammen und führt es aus. Erzwingt `IDF_TARGET=esp32s3` in der Umgebung des Subprozesses. Übergibt `CMAKE_BUILD_PARALLEL_LEVEL`, wenn `--jobs=N` angegeben wurde. |
| `run_cmake_check(cmake_args, cwd, build_dir)` | Wie `run_cmake_build`, führt aber `reconfigure` anstelle von `build` aus. |
| `_get_jobs_env_value()` | Durchsucht `sys.argv` nach einem `--jobs=N`-Argument, das von `build_mgr.py` weitergereicht wurde. Der Wert wird über `CMAKE_BUILD_PARALLEL_LEVEL` übergeben, da `idf.py` kein CLI-Flag `-j` akzeptiert. |

---

### `build_one.py` — CLI-Einstiegspunkt

#### `main()`

Die eigenständige Kommandozeilenschnittstelle zum Ansprechen einer einzelnen benannten Variante.

**Verwendung**:
```bash
python build_one.py <variant_name> [--clean] [--check]
```

**Verhalten**:
1. Parst `sys.argv`, um den Variablennamen und die Optionsflags zu extrahieren.
2. Führt `FACTORY_VARIANTS` und `VARIANTS` zu einem einzigen Nachschlage-Dictionary zusammen.
3. Wenn kein Name angegeben ist, gibt die Liste der verfügbaren Varianten aus und beendet sich mit dem Code 1.
4. Wenn der Name unbekannt ist, gibt eine Fehlermeldung aus und beendet sich mit dem Code 1.
5. `--check`: ruft `check_variant()` auf (nur cmake-Rekonfiguration).
6. Standard: ruft `build_variant()` auf (vollständige Build-Pipeline).

**Beispiele**:
```bash
# Full build
python build_one.py 8mb_wifi_fluidnc

# Build with clean
python build_one.py 8mb_serial_grbl --clean

# CMake check only (no compilation)
python build_one.py 8mb_wifi_grblhal --check

# Build factory app
python build_one.py factory_8mb
```

> `build_one.py` wird typischerweise von `build_mgr.py` aufgerufen (siehe [tools_build_scripts.md](tools_build_scripts.md)), wenn die gesamte Variantmatrix erstellt wird, kann aber auch manuell für Entwicklungsschleifen mit einer einzelnen Variante ausgeführt werden.

---

## Datenfluss

### Vollständige Firmware-Build-Pipeline

```mermaid
sequenceDiagram
    participant Dev as Entwickler
    participant B1 as build_one.py
    participant CM as common.py
    participant GR as generate_resources.py
    participant IDF as idf.py (ESP-IDF)
    participant FS as Dateisystem

    Dev->>B1: python build_one.py 8mb_wifi_fluidnc
    B1->>CM: build_variant(config)

    CM->>FS: prepare_build_dir()\n.idf_target-Marker schreiben

    CM->>GR: generate_resources(cmake_args, build_dir)\n--variant 8mb_wifi_fluidnc\n--resolution res_480_320\n--partition-csv partitions_8mb.csv
    GR-->>FS: ui_resources_8mb_wifi_fluidnc.bin\nesp3d_ui_offsets.h\nui_resources_manifest_*.json

    CM->>IDF: idf.py -B build_dir cmake_args build\nenv: IDF_TARGET=esp32s3
    IDF-->>FS: firmware.bin, firmware.elf, map

    CM->>IDF: idf.py -B build_dir size
    IDF-->>Dev: Größenbericht (stdout)

    CM->>FS: copy_factory_artifacts()\nFactory/installer/ESP3D-FACTORY_8MB/ nach installer/<variant>/
    CM->>FS: _copy_ui_resources_bin()\nbuild_dir/*.bin nach installer/<variant>/
    CM->>FS: _package_user_resources_kit()\ninstaller/<variant>/ui_resources_kit/
    CM->>FS: _log_firmware_artifacts()\ninstaller/<variant>/installer_history.log
    CM->>FS: generate_flash_map()\ninstaller/<variant>/<variant>.json

    CM-->>B1: return 0
    B1-->>Dev: OK
```

### Abhängigkeit des Factory-Auto-Builds

```mermaid
flowchart TD
    FW[Build firmware variant\ne.g. 8mb_wifi_fluidnc] --> Check{Factory artifacts\npresent in\nFactory/installer/ESP3D-FACTORY_8MB/?}
    Check -->|Ja - bootloader_8MB.bin gefunden| Copy[Nach installer/<variant> kopieren/]
    Check -->|Nein oder leeres Verzeichnis| AutoBuild[_build_missing_factory\nBuilds factory_8mb first]
    AutoBuild --> Check2{Build erfolgreich?}
    Check2 -->|Ja| Copy
    Check2 -->|Nein| Fail[FEHLGESCHLAGEN: Factory-Artefakte nicht verfügbar]
    Copy --> Continue[Firmware-Pipeline fortsetzen]
```

### Zuordnung der Strings der Ressourcen-Varianten

```mermaid
flowchart LR
    CMake["CMake-Flags\nMEMORY_8_MB=ON\nWIFI_SERVICE=ON\nTARGET_FW_FLUIDNC=ON"] --> RVS["resource_variant_string()\n'8mb_wifi_fluidnc'"]
    RVS --> GR["generate_resources.py\n--variant 8mb_wifi_fluidnc\n--resolution res_480_320"]
    GR --> BIN["ui_resources_8mb_wifi_fluidnc.bin"]

    CMake2["CMake-Flags\nMEMORY_8_MB=ON\nWIFI_SERVICE=OFF\nTARGET_FW_GRBL=ON"] --> RVS2["resource_variant_string()\n'8mb_serial_grbl'"]
    RVS2 --> GR2["generate_resources.py\n--variant 8mb_serial_grbl"]
    GR2 --> BIN2["ui_resources_8mb_serial_grbl.bin"]

    CMake3["Werksversion\nkeine WIFI/BT/FW-Flags"] --> RVS3["resource_variant_string()\nNone"]
    RVS3 --> Skip["generate_resources() übersprungen\nkeine UI-Partition für die Werksversion"]
```

---

## Änderungen am a14-Build

- Der Name des Installationsverzeichnisses stammt aus CMake (`cmake/build_config_name.cmake`, das die Log-Stufe `_LOG_<LEVEL>` anhängt): `installer_config_name(cmake_args, build_dir)` liest `<build_dir>/build_config_name.txt` und greift vor jedem Konfigurieren auf `build_config_name()` zurück; `copy_factory_artifacts(cmake_args, build_dir)` verwendet es ebenfalls.
- `build_config_name()` (ohne Log-Suffix) wird an `generate_resources.py` als `--build-name` übergeben, damit ein Ressourcen-Binary zur Variante mit oder ohne Logs passt (Build-Trailer, siehe [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)).
- Neue Variante `8mb_serial_marlin` (Marlin-Grundlage, `TARGET_FW_MARLIN=ON`).
- `components/bsp/lv_conf.h` wird für LVGL 9.6 neu erzeugt (siehe [Board_Support_Packages.md](Board_Support_Packages.md)).

---

## Aufbau der Installer-Ausgabe

Nach einem erfolgreichen Build von `8mb_wifi_fluidnc` enthält das Verzeichnis `installer/`:

```
installer/
└── ESP32S3_BZM_TFT35_GT911_8MB_wifi_fluidnc/
    ├── bootloader_8MB.bin                     ← from Factory/installer/ESP3D-FACTORY_8MB/
    ├── partitions_8MB.bin                     ← from Factory/installer/ESP3D-FACTORY_8MB/
    ├── ota_data_initial_8MB.bin               ← from Factory/installer/ESP3D-FACTORY_8MB/
    ├── firmware.bin                           ← main application image
    ├── ui_resources_8mb_wifi_fluidnc.bin      ← UI partition
    ├── ESP32S3_BZM_TFT35_GT911_8MB_wifi_fluidnc.json  ← flash map
    ├── installer_history.log                  ← timestamped audit log
    └── ui_resources_kit/                      ← standalone customization bundle
        ├── build_ui_resources_from_manifest.py
        ├── ui_resources_manifest_*.json
        └── resources/                         ← default PNG/font sources
```

Die Factory-App wird separat gebaut und unter folgendem Pfad gespeichert:

```
boards/esp32s3_bzm_tft35_gt911/Factory/installer/
└── ESP3D-FACTORY_8MB/
    ├── bootloader_8MB.bin
    ├── partitions_8MB.bin
    ├── ota_data_initial_8MB.bin
    └── factory.bin
```

---

## Varianten-Funktionsmatrix

| Variante | Flash | CNC-Transport | Firmware | WiFi | mDNS | LUA | Update |
|---|---|---|---|---|---|---|---|
| `8mb_wifi_fluidnc` | 8 MB | Socket-Client (TCP) | FluidNC | ✓ | ✓ | ✓ | ✓ |
| `8mb_serial_fluidnc` | 8 MB | UART seriell | FluidNC | ✗ | ✗ | ✗ | ✓ |
| `8mb_serial_grbl` | 8 MB | UART seriell | GRBL | ✗ | ✗ | ✗ | ✓ |
| `8mb_wifi_grblhal` | 8 MB | Socket-Client (TCP) | grblHAL | ✓ | ✓ | ✗ | ✓ |
| `factory_8mb` | 8 MB | — | — | ✗ | ✗ | ✗ | ✗ |

Alle Firmware-Varianten enthalten: `TFT_UI_SERVICE`, `TFT_TOUCH_SERVICE` und `SERIAL_SERVICE` (selbst die WiFi-Varianten behalten die serielle Schnittstelle für Debugging/Fallback bei).

> ⚠️ WiFi und Bluetooth schließen sich auf diesem Board gegenseitig aus (kein PSRAM). Für das BZM TFT35 GT911 sind keine BT-Varianten definiert — nur WiFi oder seriell. Siehe [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) und `cmake/sanity_check.cmake` für die zugrunde liegenden Einschränkungen.

---

## Entwicklerhandbuch

### Voraussetzungen

- ESP-IDF v5.4.3 installiert und `IDF_PATH` in der Umgebung gesetzt (oder der Standard-Windows-Pfad `C:\Users\luc\esp\v5.4.3\esp-idf` muss gültig sein).
- Python 3.x nur mit der Standardbibliothek (keine Drittanbieter-Abhängigkeiten in diesen Skripten).
- Boardspezifische sdkconfig und CMakeLists.txt vorhanden in `boards/esp32s3_bzm_tft35_gt911/`.

### Eine einzelne Variante bauen

```bash
cd boards/esp32s3_bzm_tft35_gt911/build_scripts

# Standard build
python build_one.py 8mb_wifi_fluidnc

# Clean then build
python build_one.py 8mb_wifi_fluidnc --clean

# Validate cmake flags only (no compilation)
python build_one.py 8mb_wifi_fluidnc --check

# Build factory app first (required before any firmware variant)
python build_one.py factory_8mb
```

### Erstellen über build_mgr

Das gemeinsame `tools/build_scripts/build_mgr.py` kann alle Board-Varianten steuern. Es ruft pro Variante `build_one.py` auf und gibt `--jobs=N` für paralleles cmake weiter:

```bash
python tools/build_scripts/build_mgr.py --board esp32s3_bzm_tft35_gt911 --jobs=8
```

Siehe [tools_build_scripts.md](tools_build_scripts.md) für die vollständige `build_mgr.py`-Dokumentation.

### Hinzufügen einer neuen Variante

1. Öffnen Sie `boards/esp32s3_bzm_tft35_gt911/build_scripts/variants.py`.
2. Fügen Sie `VARIANTS` einen neuen Eintrag hinzu, indem Sie `make_variant_args()` verwenden:

```python
VARIANTS["8mb_bt_serial_fluidnc"] = {
    "name": "8mb_bt_serial_fluidnc",
    "cmake": make_variant_args(
        "ESP32S3_BZM_TFT35_GT911=ON",
        "MEMORY_8_MB=ON",
        "TARGET_FW_FLUIDNC=ON",
        "SERIAL_SERVICE=ON",
        "BT_SERVICE=ON",
        "BT_SERIAL_SERVICE=ON",
        "TFT_UI_SERVICE=ON",
        "TFT_TOUCH_SERVICE=ON",
        "UPDATE_SERVICE=ON",
    ),
    "cwd": REPO_ROOT,
    "build_dir": os.path.join(BUILD_BASE, "esp32s3_bzm_tft35_gt911_8mb_bt_serial_fluidnc"),
}
```

3. Überprüfen Sie, dass die Variante zu einer erkannten Ressourcen-Zeichenkette aufgelöst wird, indem Sie `resource_variant_string()` prüfen — der Transport muss einer von `wifi`, `bt`, `bt_serial`, `bt_ble` oder `serial` sein.
4. Bestätigen Sie die Einschränkungen: BT und WiFi können auf diesem Board nicht kombiniert werden (kein PSRAM). Siehe `cmake/sanity_check.cmake`.

### Anzahl paralleler Jobs

Übergeben Sie `--jobs=N` als CLI-Argument; `common.py` fängt es ab und setzt `CMAKE_BUILD_PARALLEL_LEVEL`:

```bash
python build_one.py 8mb_wifi_fluidnc --jobs=8
```

### Entwicklungs- vs. Produktions-Builds

Standardmäßig wird `PROD_BUILD=ON` an cmake übergeben (Entfernen der Debug-Symbole usw.). Übergeben Sie `--dev`, um dies zu deaktivieren:

```bash
python build_one.py 8mb_serial_grbl --dev
```

### Boardspezifische UI-Überschreibungen

Platzieren Sie benutzerdefinierte Icon-PNGs, Schriftarten oder Design-Farbdateien in `boards/esp32s3_bzm_tft35_gt911/resources/`. Die Build-Skripte erkennen dieses Verzeichnis automatisch und übergeben `--board-resources` an `generate_resources.py`, wodurch die gemeinsamen Standardwerte nur für dieses Board überschrieben werden.

Siehe [development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) (ui_resources) und [ui_resources_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md) für den vollständigen Arbeitsablauf.

---

## Beziehung zu Schwester-Boards

Alle Boards in der BSP-Ebene folgen dem gleichen Build-Skript-Muster mit drei Dateien. Die Skripte von `esp32s3_bzm_tft35_gt911` sind strukturell identisch mit den Schwester-Boards — die boardspezifischen Unterschiede sind:

| Aspekt | esp32s3_bzm_tft35_gt911 | Beispiel: esp32s3_8048s070c |
|---|---|---|
| Konstante `RESOLUTION` | `res_480_320` | `res_800_480` |
| Board-cmake-Flag | `ESP32S3_BZM_TFT35_GT911=ON` | `ESP32S3_8048S070C=ON` |
| Display-Treiber | ST7796 SPI | ST7262 RGB parallel |
| Touch-Controller | GT911 (I2C kapazitiv) | GT911 (I2C kapazitiv) |
| Definierte Varianten | 4 Firmwaren + 1 Factory | anderer Variantensatz |

Zur Dokumentation der Schwester-Boards siehe deren jeweilige `*_build_scripts.md`-Dateien (z. B. [esp32s3_8048s070c_build_scripts.md](esp32s3_8048s070c_build_scripts.md)).
