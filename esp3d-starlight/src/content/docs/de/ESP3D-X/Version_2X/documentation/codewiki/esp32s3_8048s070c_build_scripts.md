---
title: "esp32s3_8048s070c Build-Skripte"
---

# esp32s3_8048s070c Build-Skripte

Build-Automatisierung für das **ESP32S3-8048S070C**-Board — ein ESP32-S3-Modul mit einem 800 × 480 RGB-Parallel-Display mit kapazitiver Touch-Bedienung. Die drei Skripte in `boards/esp32s3_8048s070c/build_scripts/` bilden ein eigenständiges Mini-Build-System, das die ESP-IDF-Kompilierung, die Generierung der UI-Ressourcen-Partition, die Bereitstellung der Fabrik-Artefakte und die Installer-Verpackung für jede Firmware-Variante steuert, die für dieses Board ausgeliefert wird.

---

## Modulstruktur

```
boards/esp32s3_8048s070c/
├── build_scripts/
│   ├── build_one.py    ← CLI entry point: build or check a single named variant
│   ├── common.py       ← Build orchestration helpers (variant-agnostic logic)
│   └── variants.py     ← Variant registry: CMake flag sets + directory layout
├── board_config.cmake  ← Board-level CMake config (RESOLUTION_SCREEN, …)
├── partitions_16mb.csv ← Flash partition table (used by generate_resources.py)
├── flash_params.json   ← Flash parameters for flash_mgr.py
├── components/bsp/     ← Board Support Package (see esp32s3_8048s070c_bsp.md)
└── Factory/            ← Factory application project (see esp32s3_8048s070c_factory_app.md)
```

---

## Architektur

```mermaid
graph TD
    subgraph "esp32s3_8048s070c_build_scripts"
        B1["build_one.py<br/><i>CLI-Einstiegspunkt</i>"]
        CM["common.py<br/><i>build_variant / check_variant</i>"]
        VR["variants.py<br/><i>VARIANTS + FACTORY_VARIANTS</i>"]
    end

    subgraph "Gemeinsame Werkzeuge (tools/build_scripts/)"
        GR["generate_resources.py<br/><i>UI-Partition-Binary + Header</i>"]
        PK["package_user_resources_kit.py<br/><i>Eigenständiges SD-Karten-Update-Kit</i>"]
        FM["flash_mgr.py<br/><i>Flash-Map-JSON</i>"]
        BM["build_mgr.py<br/><i>Batch-Runner für mehrere Boards</i>"]
    end

    subgraph "ESP-IDF"
        IDF["idf.py build / reconfigure"]
    end

    subgraph "Ausgabedateien (installer/<variant>/)"
        OUT1["*.bin-Firmware-Artefakte"]
        OUT2["bootloader_16MB.bin<br/>partitions_16MB.bin<br/>(aus dem Factory-Build)"]
        OUT3["ui_resources_16MB_*.bin"]
        OUT4["ui_resources_kit/"]
        OUT5["flash_map.json"]
        OUT6["installer_history.log"]
    end

    B1 -->|importiert| VR
    B1 -->|ruft auf| CM
    BM -->|delegiert an| B1
    CM -->|liest| VR
    CM -->|ruft auf| GR
    CM -->|ruft auf| IDF
    CM -->|kopiert| OUT2
    CM -->|ruft auf| PK
    CM -->|ruft auf| FM
    GR --> OUT3
    PK --> OUT4
    FM --> OUT5
    IDF --> OUT1
    CM --> OUT6
```

---

## Verantwortlichkeiten der Komponenten

### `build_one.py` — CLI-Einstiegspunkt

Einstiegspunkt für eine einzelne Variante, der sowohl direkt von Entwicklern verwendet wird als auch von [`build_mgr.py`](tools_build_scripts.md), wenn dieses bestimmte Board das Ziel ist.

```
python build_one.py <variant_name> [--clean] [--check]
```

| Flag | Verhalten |
|---|---|
| *(keine)* | Die benannte Variante durchgängig bauen |
| `--clean` | Build-Verzeichnis + Installer-Verzeichnis löschen; **nicht** neu bauen |
| `--check` | Nur CMake `reconfigure` ausführen — keine Kompilierung |

Das Skript führt `FACTORY_VARIANTS` und `VARIANTS` aus `variants.py` in einer einzigen Nachschlagetabelle zusammen, damit Werks- und Firmware-Varianten dieselbe CLI-Schnittstelle nutzen.

**Exit-Codes:** `0` = Erfolg, `1` = Fehler — geeignet für CI-Pipelines und die Fehleraggregation von `build_mgr.py`.

---

### `variants.py` — Varianten-Registry

Definiert jede Build-Konfiguration für das Board. Zwei Wörterbücher werden exportiert:

| Wörterbuch | Zweck |
|---|---|
| `VARIANTS` | Releasefähige Firmware-Images |
| `FACTORY_VARIANTS` | Recovery-/Werksreset-Images (anderes `cwd`) |

#### `make_variant_args(*on_flags)` — Flag-Disziplin

Jede CMake-Option, die das Buildsystem kennt, ist in `ROOT_CMAKE_OPTIONS` aufgeführt und wird zuerst **auf `OFF` gezwungen**. Nur die explizit an `make_variant_args` übergebenen Flags werden auf `ON` gesetzt. So wird verhindert, dass veraltete Werte aus einem früheren CMakeCache in das Build-Verzeichnis einer anderen Variante gelangen.

```python
DEFAULT_OFF_CMAKE_ARGS = ["-D", "OPTION_A=OFF", "-D", "OPTION_B=OFF", ...]

def make_variant_args(*on_flags):
    args = DEFAULT_OFF_CMAKE_ARGS.copy()
    for flag in on_flags:
        args.extend(["-D", flag])   # e.g. "WIFI_SERVICE=ON"
    return args
```

#### Definierte Varianten

| Variantenschlüssel | Speicher | Transport | Firmware | Zusätzliche Dienste |
|---|---|---|---|---|
| `16mb_wifi_fluidnc` | 16 MB | WiFi + seriell | FluidNC | mDNS, Socket Client, Update, Lua |
| `16mb_serial_fluidnc` | 16 MB | Nur seriell | FluidNC | Update |
| `16mb_serial_grbl` | 16 MB | Nur seriell | GRBL | Update |
| `16mb_wifi_grblhal` | 16 MB | WiFi + seriell | GrblHAL | mDNS, Socket Client, Update, Lua |
| `factory_16mb` *(Factory)* | 16 MB | — | Factory-App | — |

> **Einschränkung bei WiFi + Socket Client:** `SOCKET_CLIENT_SERVICE=ON` ist der richtige WiFi-CNC-Transport für dieses Board.  
> Das Build-System (`cmake/sanity_check.cmake`) verbietet `WEBUI_SERVER`, `SSDP_SERVICE`, `WS_SERVER_SERVICE` und `WS_CLIENT_SERVICE`, wenn `SOCKET_CLIENT_SERVICE` ON ist.  
> Details finden Sie in [`connection_management.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) und in der Feature-Ressourcen-Matrix.

#### Verzeichnisstruktur

```
build/
└── esp32s3_8048s070c_<variant>/          ← build_dir (idf.py -B target)

installer/
└── ESP32S3_8048S070C_16MB_<radio>_<fw>/  ← firmware installer dir
    └── (under Factory/ for factory variants)
        ESP3D-FACTORY_16MB/
```

Der Helper `build_config_name(cmake_args)` ermittelt den Verzeichnisnamen des Installers deterministisch aus den CMake-Flags, damit er zwischen den Builds immer konsistent ist.

---

### `common.py` — Build-Orchestrator

Die gesamte Build-Logik, die nicht variantenspezifisch ist, befindet sich hier. Die beiden öffentlichen Funktionen, die von `build_one.py` aufgerufen werden, sind:

#### `build_variant(config)` — Vollständige Build-Pipeline

```mermaid
flowchart TD
    A([build_variant aufgerufen]) --> B{--clean-Flag?}
    B -- Ja --> C[clean_build_dir<br/>build_dir + installer_dir]
    C --> Z([return 0])
    B -- Nein --> D[prepare_build_dir<br/>erstellen + Tag für esp32s3]
    D --> E[generate_resources<br/>ui_resources-Binärdatei + Header]
    E --> F{Ressourcen OK?}
    F -- Nein --> FAIL1([FEHLGESCHLAGEN: ui_resources])
    F -- Ja --> G["idf.py build<br/>-B build_dir -D flags"]
    G --> H{Build erfolgreich?}
    H -- Nein --> FAIL2([FEHLGESCHLAGEN: cmake/ninja])
    H -- Ja --> I[idf.py size report]
    I --> J{cwd == REPO_ROOT?<br/>d. h. Firmware-Variante}
    J -- Nein --> OK([OK: Factory-Build abgeschlossen])
    J -- Ja --> K[copy_factory_artifacts<br/>Bootloader + Partitionen aus Factory/installer/]
    K --> L{Artefakte vollständig?}
    L -- Nein --> FAIL3([FEHLGESCHLAGEN: Factory-Artefakte])
    L -- Ja --> M[_copy_ui_resources_bin<br/>ui_resources_*.bin in den Installer/]
    M --> N[_package_user_resources_kit<br/>manifest in installer/ui_resources_kit/]
    N --> O[_log_firmware_artifacts<br/>installer_history.log]
    O --> P[generate_flash_map<br/>flash_map.json]
    P --> OK2([OK: Firmware-Bau abgeschlossen])
```

#### `check_variant(config)` — Nur CMake-Validierung

Führt `idf.py reconfigure` aus (der CMake-Configure-Schritt, ohne Kompilierung). Wird von den Befehlen `build_mgr.py --check_*` und `build_one.py --check` verwendet, um CMake-Fehler in der CI zu erkennen, ohne einen vollständigen Kompilierungslauf zu durchführen.

---

## Wichtige Helper-Funktionen

| Funktion | Datei | Zweck |
|---|---|---|
| `make_variant_args(*on_flags)` | variants.py | Erstellt die CMake-Flag-Liste mit sicherer ALL-OFF-Basis |
| `build_config_name(cmake_args)` | common.py | Ermittelt deterministisch den Verzeichnisnamen des Installers aus den Flags |
| `resource_variant_string(cmake_args)` | common.py | Bildet die CMake-Flags auf die `generate_resources.py --variant`-Zeichenkette ab (z. B. `16mb_wifi_fluidnc`) |
| `installer_dir_for(config)` | common.py | Berechnet den Ausgabepfad des Installers für eine beliebige Variante |
| `generate_resources(cmake_args, build_dir)` | common.py | Ruft `generate_resources.py` für die Binärdatei der UI-Partition auf |
| `copy_factory_artifacts(cmake_args)` | common.py | Stellt Bootloader/Partitionen aus `Factory/installer/` im Firmware-Installer-Verzeichnis bereit; löst einen automatischen Build der Factory-Variante aus, wenn die Artefakte fehlen oder unvollständig sind |
| `prepare_build_dir(build_dir)` | common.py | Erstellt das Build-Verzeichnis und schreibt die `.idf_target`-Markierung; löscht das Verzeichnis, wenn die Markierung ein anderes Target anzeigt (verhindert eine Beschädigung des CMakeCache zwischen Targets) |
| `run_cmake_build(cmake_args, cwd, build_dir)` | common.py | Führt `idf.py build` aus; beachtet `--jobs=N` über `CMAKE_BUILD_PARALLEL_LEVEL` |
| `run_cmake_check(cmake_args, cwd, build_dir)` | common.py | Führt nur `idf.py reconfigure` aus (kein Build) |
| `_package_user_resources_kit(...)` | common.py | Stellt ein eigenständiges UI-Ressourcen-Kit für die SD-Karte unter `installer/<variant>/ui_resources_kit/` zusammen |
| `generate_flash_map(config)` | common.py | Ruft `flash_mgr.py --generate` auf, um `flash_map.json` zu schreiben |
| `_log_firmware_artifacts(...)` | common.py | Hängt einen mit Zeitstempel versehenen Eintrag an `installer_history.log` an |
| `_factory_artifacts_complete(source_dir)` | common.py | Prüft, ob `Factory/installer/` mindestens eine `bootloader_*.bin` enthält (leeres Verzeichnis = unvollständig) |

---

## Build-Pipeline — Datenfluss

```mermaid
flowchart LR
    subgraph Inputs
        CSV["partitions_16mb.csv"]
        RES["resources/res_800_480/"]
        SRC["main/ + components/"]
        FC["Factory/installer/\nESP3D-FACTORY_16MB/"]
    end

    subgraph "common.py Pipeline"
        GR2["generate_resources.py"]
        IDF2["idf.py build"]
        CP["Artefakte kopieren"]
        PKT["Kit paketieren"]
        FLM["flash_mgr.py"]
    end

    subgraph "installer/<variant>/"
        BL["bootloader_16MB.bin"]
        PT["partitions_16MB.bin"]
        FW["firmware.bin"]
        UI["ui_resources_16MB_*.bin"]
        KIT["ui_resources_kit/"]
        FM2["flash_map.json"]
        LOG["installer_history.log"]
        HDR["esp3d_ui_offsets.h\nesp3d_theme_palettes.h"]
    end

    CSV --> GR2
    RES --> GR2
    GR2 --> UI
    GR2 --> HDR
    HDR --> IDF2
    SRC --> IDF2
    IDF2 --> FW
    FC --> CP
    CP --> BL
    CP --> PT
    UI --> PKT
    PKT --> KIT
    FW --> FLM
    FLM --> FM2
    CP --> LOG
    IDF2 --> LOG
```

---

## a14 Build-Änderungen

- Der Name des Installationsverzeichnisses stammt aus CMake (`cmake/build_config_name.cmake`, das die Log-Stufe `_LOG_<LEVEL>` anhängt): `installer_config_name(cmake_args, build_dir)` liest `<build_dir>/build_config_name.txt` und greift vor jedem Configure auf `build_config_name()` zurück; `copy_factory_artifacts(cmake_args, build_dir)` verwendet es ebenfalls.
- `build_config_name()` (ohne Log-Suffix) wird an `generate_resources.py` als `--build-name` übergeben, damit eine Ressourcen-Binärdatei zur Variante mit oder ohne Logs passt (Build-Trailer, siehe [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)).
- Neue Variante `16mb_serial_marlin` (Marlin-Vorbereitung, `TARGET_FW_MARLIN=ON`).
- `components/bsp/lv_conf.h` wird für LVGL 9.6 neu erzeugt (siehe [Board_Support_Packages.md](Board_Support_Packages.md)).

---

## CMake-Flag-Kategorien

`ROOT_CMAKE_OPTIONS` setzt alle bekannten Flags zurück, bevor jede Variante ihre eigenen Auswahlen trifft. Die Flags sind nach Themenbereichen gruppiert:

```mermaid
mindmap
  root((CMake-Flags))
    Boardauswahl
      ESP32S3_8048S070C
      ESP32S3_8048S043C
      ESP32S3_8048S050C
      "... alle aufgeführten Boards"
    Speicher
      MEMORY_4_MB
      MEMORY_8_MB
      MEMORY_16_MB
    PSRAM
      PSRAM_NONE
      PSRAM_2_MB
      PSRAM_4_MB
      PSRAM_8_MB
    Zielfirmware
      TARGET_FW_FLUIDNC
      TARGET_FW_GRBLHAL
      TARGET_FW_GRBL
      TARGET_FW_SMOOTHIEWARE
      TARGET_FW_NONE
    Transportdienste
      SERIAL_SERVICE
      WIFI_SERVICE
      BT_SERVICE
      BT_SERIAL_SERVICE
      BT_BLE_SERVICE
      USB_SERIAL_SERVICE
    UI / Peripherie
      TFT_UI_SERVICE
      TFT_TOUCH_SERVICE
      SD_CARD_SERVICE
      BUZZER_SERVICE
    Netzwerkdienste
      MDNS_SERVICE
      SSDP_SERVICE
      WEBUI_SERVER
      WS_SERVER_SERVICE
      WS_CLIENT_SERVICE
      SOCKET_CLIENT_SERVICE
      SOCKET_SERVER_SERVICE
    Optionale Funktionen
      LUA_INTERPRETER_SERVICE
      ESP3D_AUTHENTICATION
      TIME_SERVICE
      UPDATE_SERVICE
      NOTIFICATIONS_SERVICE
```

---

## Beziehung zur Werksversion

Die Werksversion (`factory_16mb`) verwendet eine **separate `CMakeLists.txt`** mit dem Wurzelverzeichnis `boards/esp32s3_8048s070c/Factory/` anstelle des Repository-Stamms. Ihr Build erzeugt die Recovery-Anwendung (siehe [esp32s3_8048s070c_factory_app.md](esp32s3_8048s070c_factory_app.md)) und legt die Binärdateien unter `Factory/installer/ESP3D-FACTORY_16MB/` ab.

Firmware-Varianten sind auf diese Werk artifacts angewiesen:

```mermaid
sequenceDiagram
    participant Dev as Entwickler
    participant B1 as build_one.py
    participant CM as common.py
    participant FA as Factory-Build
    participant INS as installer/<variant>/

    Dev->>B1: python build_one.py 16mb_wifi_fluidnc
    B1->>CM: build_variant(config)
    CM->>CM: generate_resources()
    CM->>CM: idf.py build (Firmware)
    CM->>CM: copy_factory_artifacts()
    CM->>CM: Factory/installer/ESP3D-FACTORY_16MB/ prüfen
    alt Artefakte fehlen oder sind unvollständig
        CM->>FA: build_variant(factory_16mb)
        FA-->>CM: Factory/installer/ ist gefüllt
    end
    CM->>INS: bootloader_16MB.bin kopieren
    CM->>INS: partitions_16MB.bin kopieren
    CM->>INS: ota_data_initial.bin kopieren
    CM->>INS: ui_resources_16MB_*.bin kopieren
    CM->>INS: installer_history.log schreiben
    CM->>CM: generate_flash_map()
    CM-->>Dev: OK
```

> **Vollständigkeitsprüfung:** `_factory_artifacts_complete` prüft, ob das Werk-Installer-Verzeichnis mindestens eine Datei `bootloader_*.bin` enthält. Ein Verzeichnis, das zwar existiert, aber leer ist (von CMake's `file(MAKE_DIRECTORY)` bei der Konfiguration erstellt, aber nie erfolgreich gebaut), wird wie ein fehlendes Verzeichnis behandelt und löst einen automatischen Werk-Neubau aus.

> **Tiefe von `--clean`:** Wird `--clean` auf die Werksversion angewendet, löscht `build_variant` auch eine veraltete `CMakeCache.txt`, die im *übergeordneten* Verzeichnis von `build_dir` gefunden wird (z. B. `Factory/build/`); das erfasst alte Builds, die `idf.py` ohne den Parameter `-B <subdir>` ausgeführt haben und Artefakte am falschen Ort abgelegt haben.

---

## Isolation des IDF-Ziels

`prepare_build_dir` schreibt in jedes Build-Verzeichnis eine Markerdatei `.idf_target`, um festzuhalten, dass sie für `esp32s3` konfiguriert wurde. Erkennt ein anschließender Build eine Abweichung — etwa weil das Verzeichnis zuvor für einen anderen Chip verwendet wurde —, leert er das Verzeichnis vollständig, bevor er fortfährt, und verhindert so eine Kreuzkontamination des CMakeCache.

```
build/esp32s3_8048s070c_16mb_wifi_fluidnc/
└── .idf_target   ← contents: "esp32s3"
```

---

## Board-spezifischer Kontext

| Eigenschaft | Wert |
|---|---|
| MCU | ESP32-S3 |
| Display | 800 × 480, RGB parallel |
| Touch | Kapazitiv (`c`-Suffix im Board-Namen) |
| Flash | 16 MB (alle Varianten) |
| IDF-Ziel | `esp32s3` (wird über den `.idf_target`-Marker erzwungen) |
| Partionstabelle | `boards/esp32s3_8048s070c/partitions_16mb.csv` |
| Zeichenfolge der UI-Auflösung | `res_800_480` (muss mit `RESOLUTION_SCREEN` in `board_config.cmake` übereinstimmen) |
| sdkconfig-Overlays | `sdkconfig.16mb.wifi`, `sdkconfig.16mb.serial` |
| BSP-Komponente | `boards/esp32s3_8048s070c/components/bsp/` |

Die Konstante `RESOLUTION` (`res_800_480`) wird von `generate_resources.py` verwendet, um die richtigen Bild- und Schrift-Assets aus dem gemeinsamen `resources/`-Verzeichnisbaum auszuwählen.

---

## Integration in `build_mgr.py`

[`build_mgr.py`](tools_build_scripts.md) erkennt die Varianten dieses Boards, indem es alle `boards/*/build_scripts/variants.py`-Dateien im gesamten Repository durchsucht. Es delegiert die Ausführung einzelner Varianten an `build_one.py` über einen Subprozess und gibt die Flags `--clean`, `--check`, `--dev` und `--jobs=N` weiter.

```bash
# Build all variants for this board
python tools/build_scripts/build_mgr.py --build_board esp32s3_8048s070c

# Build a single named variant
python tools/build_scripts/build_mgr.py --build_variant 16mb_wifi_fluidnc

# Validate CMake configuration without compiling
python tools/build_scripts/build_mgr.py --check_board esp32s3_8048s070c

# Clean all build and installer artifacts for this board
python tools/build_scripts/build_mgr.py --clean_board esp32s3_8048s070c
```

Alternativ können Sie `build_one.py` direkt aufrufen, um einen schnelleren Workflow für eine einzelne Variante zu verwenden:

```bash
cd boards/esp32s3_8048s070c/build_scripts
python build_one.py 16mb_wifi_fluidnc
python build_one.py 16mb_wifi_fluidnc --clean
python build_one.py factory_16mb
```

---

## Integration der UI-Ressourcen

Jede Firmware-Variante benötigt eine passende Binärdatei der `ui_resources`-Flash-Partition. `common.py` erzeugt sie automatisch *vor* dem Kompilieren der Firmware, indem `generate_resources.py` mit variantenspezifischen Parametern aufgerufen wird, die aus den CMake-Flags abgeleitet werden:

```
resource_variant_string(cmake_args)  →  "16mb_wifi_fluidnc"
                                              ↓
generate_resources.py
    --variant      16mb_wifi_fluidnc
    --resolution   res_800_480
    --partition-csv boards/esp32s3_8048s070c/partitions_16mb.csv
    --out          build/esp32s3_8048s070c_16mb_wifi_fluidnc/
```

**In den Build injizierte Ausgabedateien:**

| Datei | Ziel | Zweck |
|---|---|---|
| `ui_resources_16MB_wifi_fluidnc.bin` | `installer/<variant>/` | Partitionsbinärdatei, die zusammen mit der Firmware geflasht wird |
| `esp3d_ui_offsets.h` | `main/display/` | Bild-/Schriftarten-IDs, die in die Firmware kompiliert werden |
| `esp3d_theme_palettes.h` | `main/display/` | Ersatzfarben des Designs, die in die Firmware kompiliert werden |
| `esp3d_lang_packs.h` | `main/display/` | Sprach-Slot-IDs, die in die Firmware kompiliert werden |
| `ui_resources_manifest_*.json` | `build/<variant>/` | Eingabe für `package_user_resources_kit.py` |

Zum Binärformat der UI-Partition siehe [development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md).  
Zum Anpassen von Symbolen und Schriftarten über das SD-Karten-Kit siehe [ui_resources_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md).

---

## Parallele Schwester-Boards

Dieses Modul folgt dem gleichen Drei-Datei-Muster wie die anderen ESP32-S3-Boards. Unterschiede zwischen den Boards liegen im BSP, nicht in den Build-Skripten:

| Modul für Board-Build-Skripte | Auflösung | Anzeigeschnittstelle |
|---|---|---|
| [`esp32s3_8048s043c_build_scripts`](esp32s3_8048s043c_build_scripts.md) | 800 × 480 | RGB parallel (ST7262) |
| [`esp32s3_8048s050c_build_scripts`](esp32s3_8048s050c_build_scripts.md) | 800 × 480 | RGB parallel (ST7262) |
| **`esp32s3_8048s070c_build_scripts`** (dieses Dokument) | **800 × 480** | **RGB parallel** |
| [`esp32s3_8048_touch_lcd_7_build_scripts`](esp32s3_8048_touch_lcd_7_build_scripts.md) | 800 × 480 | RGB parallel |
| [`esp32s3_4827s043c_build_scripts`](esp32s3_4827s043c_build_scripts.md) | 480 × 272 | RGB parallel |

---

## Verwandte Dokumentation

| Dokument | Thema |
|---|---|
| [esp32s3_8048s070c_bsp.md](esp32s3_8048s070c_bsp.md) | BSP: Display-Initialisierung, Touch, LVGL-Integration für dieses Board |
| [esp32s3_8048s070c_factory_app.md](esp32s3_8048s070c_factory_app.md) | Wiederherstellungsanwendung ab Werk, erstellt von `factory_16mb` |
| [tools_build_scripts.md](tools_build_scripts.md) | `build_mgr.py`, `generate_resources.py`, `package_user_resources_kit.py` |
| [development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) | Format der `ui_resources`-Partition, Binärlayout, Mechanik des SD-Karten-Updates |
| [ui_resources_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md) | So fügen Sie Symbole und Schriftarten hinzu oder ersetzen sie; Workflow des SD-Karten-Kits |
| [board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md) | Boardübergreifende Build-Konventionen und Einführen eines neuen Boards |
| [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | Architektur des RGB-parallel-Treibers, Rotations-/Ausrichtungs-Mathematik |
| [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) | Funktionskompatibilität; Transportrichtlinie für WiFi + Socket Client |
| [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Hinweise zur Heap-Fragmentierung für serielle + WiFi-Konfigurationen |
