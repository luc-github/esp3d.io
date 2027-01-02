---
title: "ESP32S3-8048S050C Build-Skripte"
---

# ESP32S3-8048S050C Build-Skripte

## Einführung

Das Modul `esp32s3_8048s050c_build_scripts` stellt die Python-basierte Build-Automatisierung für das Board **ESP32S3-8048S050C** bereit — ein 5-Zoll-Display-Panel mit 800×480 und kapazitivem Touch, angesteuert über eine parallele RGB-Schnittstelle (ST7262-Controller). Es gehört zu den Boards mit dem größten Display in der Familie der Handbediengeräte und verwendet dasselbe Drei-Skript-Muster, das jedes Board in `boards/` nutzt:

| Datei | Zweck |
|---|---|
| `variants.py` | Deklariert alle baubaren Konfigurationen als benannte Dictionaries |
| `common.py` | Implementiert die komplette Build-Pipeline, durch die jede Variante läuft |
| `build_one.py` | CLI-Einstiegspunkt: wählt eine einzelne Variante aus und übergibt die Steuerung an `common.py` |

Dieses Modul arbeitet auf der **Repository-Wurzel** (für die Produktions-Firmware) und auf `boards/esp32s3_8048s050c/Factory/` (für das Wiederherstellungs-Image ab Werk). Es erzeugt selbstständige Installationsverzeichnisse, die von der Flash-Toolchain verwendet werden.

---

## Modularchitektur

```mermaid
graph TD
    CLI["build_one.py\n(CLI-Einstiegspunkt)"]
    VAR["variants.py\nVARIANTS / FACTORY_VARIANTS\nmake_variant_args()"]
    COM["common.py\nbuild_variant()\ncheck_variant()"]

    CLI -->|"importiert"| VAR
    CLI -->|"importiert"| COM
    COM -->|"liest Konfigurations-Dictionary"| VAR

    subgraph "Internes von common.py"
        BV["build_variant()"]
        CV["check_variant()"]
        GR["generate_resources()"]
        RCB["run_cmake_build()"]
        CFA["copy_factory_artifacts()"]
        CUI["_copy_ui_resources_bin()"]
        PUK["_package_user_resources_kit()"]
        LFA["_log_firmware_artifacts()"]
        GFM["generate_flash_map()"]
        SSR["_show_size_report()"]
    end

    BV --> GR
    BV --> RCB
    BV --> SSR
    BV --> CFA
    BV --> CUI
    BV --> PUK
    BV --> LFA
    BV --> GFM
    CV --> RCB
```

---

## Verzeichnisstruktur

```
boards/esp32s3_8048s050c/
├── build_scripts/              ← this module
│   ├── build_one.py
│   ├── common.py
│   └── variants.py
│
├── Factory/                    ← see esp32s3_8048s050c_factory.md
│   ├── build/                  (factory build artefacts, git-ignored)
│   └── installer/
│       └── ESP3D-FACTORY_16MB/ (bootloader, partition table, factory .bin)
│
├── components/bsp/             ← see esp32s3_8048s050c_bsp.md
├── partitions_16mb.csv         (partition table referenced during resource gen)
└── resources/                  (optional board-specific UI overrides)

build/                          ← repo-root build tree (git-ignored)
└── esp32s3_8048s050c_<variant>/

installer/                      ← release artefacts (git-ignored)
└── ESP32S3_8048S050C_16MB_<radio>_<fw>/
    ├── bootloader_16MB.bin     (from factory)
    ├── partitions_16MB.bin     (from factory)
    ├── factory_16MB.bin        (from factory)
    ├── <firmware>.bin          (from main build)
    ├── ui_resources_<v>.bin    (from generate_resources)
    ├── ui_resources_kit/       (standalone user-customisation kit)
    ├── flash_map.json          (from flash_mgr)
    └── installer_history.log
```

---

## Komponentenreferenz

### `variants.py` — Definitionen der Build-Varianten

#### `make_variant_args(*on_flags) → list[str]`

Die Factory-Funktion für CMake-Argumentlisten. Sie beginnt damit, **jede** bekannte CMake-Option auf `OFF` zu setzen (über `DEFAULT_OFF_CMAKE_ARGS`, erstellt aus `ROOT_CMAKE_OPTIONS`), und aktiviert dann gezielt nur die als Argumente übergebenen Flags wieder.

```python
DEFAULT_OFF_CMAKE_ARGS = []
for option in ROOT_CMAKE_OPTIONS:
    DEFAULT_OFF_CMAKE_ARGS.extend(["-D", f"{option}=OFF"])

def make_variant_args(*on_flags):
    args = DEFAULT_OFF_CMAKE_ARGS.copy()
    for flag in on_flags:
        args.extend(["-D", flag])
    return args
```

Dieser "Whitelist"-Ansatz stellt sicher, dass veraltete Cache-Werte aus einem früheren Build eines anderen Boards oder einer anderen Konfiguration niemals in den aktuellen Build übergreifen.

#### `ROOT_CMAKE_OPTIONS`

Die vollständige Liste der sich gegenseitig ausschließenden und additiven CMake-Booleschen Optionen, die `make_variant_args` zurücksetzt. Sie entsprechen direkt den `OPTION()`-Deklarationen in der `CMakeLists.txt` auf oberster Ebene des Projekts.

| Kategorie | Optionen |
|---|---|
| **Board-Auswahl** | `ESP32S3_8048S050C`, `ESP32S3_8048S043C`, `ESP32S3_8048S070C`, `ESP32S3_4827S043C`, `ESP32S3_8048_TOUCH_LCD_7`, `ESP32_PIBOT_CNC_PENDANT_V1`, … (alle Boards) |
| **Flash-Speicher** | `MEMORY_4_MB`, `MEMORY_8_MB`, `MEMORY_16_MB` |
| **PSRAM** | `PSRAM_NONE`, `PSRAM_2_MB`, `PSRAM_4_MB`, `PSRAM_8_MB` |
| **Firmware-Ziel** | `TARGET_FW_FLUIDNC`, `TARGET_FW_GRBLHAL`, `TARGET_FW_GRBL`, `TARGET_FW_MARLIN`, `TARGET_FW_REPETIER`, `TARGET_FW_SMOOTHIEWARE`, `TARGET_FW_NONE` |
| **Transport** | `SERIAL_SERVICE`, `UART_EXT_SERVICE`, `USB_SERIAL_SERVICE`, `WIFI_SERVICE`, `BT_SERVICE`, `BT_SERIAL_SERVICE`, `BT_BLE_SERVICE`, `SOCKET_CLIENT_SERVICE`, `SOCKET_SERVER_SERVICE` |
| **Dienste** | `TFT_UI_SERVICE`, `TFT_TOUCH_SERVICE`, `SD_CARD_SERVICE`, `BUZZER_SERVICE`, `LUA_INTERPRETER_SERVICE`, `MDNS_SERVICE`, `SSDP_SERVICE`, `TIME_SERVICE`, `UPDATE_SERVICE`, `NOTIFICATIONS_SERVICE`, `CAMERA_SERVICE` |
| **Web / Auth** | `WEB_SERVICES`, `HTTPS_SERVICE`, `WEBUI_SERVER`, `WEBDAV_SERVICES`, `WS_SERVER_SERVICE`, `WS_CLIENT_SERVICE`, `ESP3D_AUTHENTICATION`, `DISABLE_SERIAL_AUTHENTICATION` |

#### `VARIANTS` — Produktions-Firmware

| Schlüssel | Board | Speicher | Funk | CNC-Firmware | Hinweise |
|---|---|---|---|---|---|
| `16mb_wifi_fluidnc` | ESP32S3_8048S050C | 16 MB | WiFi | FluidNC | Socket-Client, mDNS, Lua |
| `16mb_serial_fluidnc` | ESP32S3_8048S050C | 16 MB | Seriell | FluidNC | Minimal, ohne Netzwerk |
| `16mb_serial_grbl` | ESP32S3_8048S050C | 16 MB | Seriell | GRBL | Minimal, ohne Netzwerk |
| `16mb_wifi_grblhal` | ESP32S3_8048S050C | 16 MB | WiFi | grblHAL | Socket-Client, mDNS, Lua |

Alle Produktionsvarianten teilen:
- `cwd` = `REPO_ROOT` (Haupt-CMakeLists.txt der Firmware)
- `build_dir` = `<repo_root>/build/esp32s3_8048s050c_<variant_key>/`

#### `FACTORY_VARIANTS` — Recovery-Firmware

| Schlüssel | Speicher | `cwd` | Build-Verzeichnis |
|---|---|---|---|
| `factory_16mb` | 16 MB | `boards/esp32s3_8048s050c/Factory/` | `Factory/build/factory_16mb/` |

Die CMake-Flags der Factory-Variante sind minimal — es wird nur die Speichergröße gesetzt, ohne Board-Auswahl- oder Service-Flags. Die eigene `CMakeLists.txt` der Factory-Anwendung kümmert sich um alles andere. Siehe [esp32s3_8048s050c_factory.md](esp32s3_8048s050c_factory.md).

---

### `common.py` — Build-Pipeline

#### Board-Konstanten

```python
SCRIPT_DIR  = <build_scripts/ dir>
BOARD_ROOT  = boards/esp32s3_8048s050c/
REPO_ROOT   = <repository root>
IDF_PATH    = os.environ.get("IDF_PATH", r"C:\Users\luc\esp\v5.4.3\esp-idf")
RESOLUTION  = "res_800_480"          # must match board_config.cmake
EXPECTED_IDF_TARGET = "esp32s3"
```

`RESOLUTION` ist auf `"res_800_480"` (800 × 480 Pixel) festgelegt und wird an `generate_resources.py` übergeben, um die richtigen Symbol- und Schriftgrößen für dieses Display auszuwählen. Sollte sich `RESOLUTION_SCREEN` in `board_config.cmake` ändern, muss diese Konstante entsprechend angepasst werden.

#### `build_variant(config) → int`

Der zentrale Einstiegspunkt des Builds. Gibt bei Erfolg `0` zurück, bei einem Fehler einen Wert ungleich Null.

```mermaid
flowchart TD
    A([build_variant aufgerufen]) --> B{--clean-Flag?}
    B -->|Ja| C[clean_build_dir\nbuild_dir + installer_dir]
    C --> Z([return 0])
    B -->|Nein| D[prepare_build_dir\ntag .idf_target marker]
    D --> E[generate_resources\nui_resources .bin + offsets header]
    E --> F{Ressourcen OK?}
    F -->|Nein| FAIL1([return ungleich null])
    F -->|Ja| G[run_cmake_build\nidf.py build]
    G --> H{Build erfolgreich?}
    H -->|Nein| FAIL2([nicht null zurückgeben])
    H -->|Ja| I[_show_size_report]
    I --> J{cwd == REPO_ROOT?}
    J -->|Kein Factory-Schritt| OK([0 zurückgeben])
    J -->|Ja| K[copy_factory_artifacts\nbootloader + partitions + factory.bin]
    K --> L{Artefakte OK?}
    L -->|Nein| FAIL3([return 1])
    L -->|Ja| M[Bootloader im Installer überprüfen]
    M --> N[_copy_ui_resources_bin]
    N --> O[_package_user_resources_kit]
    O --> P[_log_firmware_artifacts]
    P --> Q[generate_flash_map]
    Q --> OK2([return 0])
```

#### `check_variant(config) → int`

Führt `idf.py reconfigure` ohne Kompilierung aus. Wird zum schnellen Überprüfen der CMake-Konfiguration verwendet (Flag-Konflikte, fehlende Abhängigkeiten). Das Flag `--check` in `build_one.py` leitet hierhin weiter.

#### `build_config_name(cmake_args) → str`

Leitet den Namen des Installationsunterverzeichnisses aus den CMake-Flags ab. Format:

```
ESP32S3_8048S050C_<MEMORY><_radio>_<firmware>
```

Beispiele:
- `ESP32S3_8048S050C_16MB_wifi_fluidnc`
- `ESP32S3_8048S050C_16MB_serial_grbl`

#### `resource_variant_string(cmake_args) → str | None`

Leitet den `--variant`-String für `generate_resources.py` ab. Format:

```
<mem>mb_<transport>_<fw>
```

Beispiele: `16mb_wifi_fluidnc`, `16mb_serial_grbl`. Gibt `None` für nicht erkannte Kombinationen zurück, wodurch die Ressourcenerzeugung und das Kit-Packaging stillschweigend übersprungen werden.

#### `generate_resources(cmake_args, build_dir) → int`

Ruft `tools/build_scripts/generate_resources.py` auf (siehe [tools_build_scripts.md](tools_build_scripts.md)), um zu erzeugen:
- `ui_resources_<variant>.bin` — das Partition-Abbild
- `esp3d_ui_offsets.h` — Symbol-Offsets-Header, der von der Firmware eingebunden wird

Wenn ein Verzeichnis `boards/esp32s3_8048s050c/resources/` existiert, wird es als `--board-resources` übergeben, um board-spezifische Icon-/Font-Überschreibungen vor den gemeinsamen Standardwerten einzufügen. Siehe die [Entwicklungsdokumentation zu ui_resources](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md).

#### `copy_factory_artifacts(cmake_args) → int`

Kopiert die drei Factory-Artefakte aus `Factory/installer/ESP3D-FACTORY_16MB/` in das Ausgabeverzeichnis des Installers:

| Datei | Beschreibung |
|---|---|
| `bootloader_16MB.bin` | Benutzerdefinierter Bootloader (kann Factory-Hooks enthalten) |
| `partitions_16MB.bin` | Binärdatei der Partitionstabelle |
| `factory_16MB.bin` | Factory-Test- und OTA-Recovery-Anwendung |

Wenn die Factory-Artefakte fehlen oder unvollständig sind (leeres Verzeichnis durch einen fehlgeschlagenen vorherigen Build), wird `_build_missing_factory()` aufgerufen, um vor dem Fortfahren automatisch einen Factory-Build auszulösen.

`_factory_artifacts_complete()` schützt vor dem Sonderfall, dass `file(MAKE_DIRECTORY)` von cmake während der Konfiguration ein leeres Verzeichnis erstellt, das sonst zwar vorhanden zu sein scheint, aber ein defektes Flash-Abbild ergäbe.

#### `prepare_build_dir(build_dir)` / `_ensure_clean_build_dir(build_dir)`

Schreibt eine Markerdatei `.idf_target` mit dem Inhalt `"esp32s3"` in das Build-Verzeichnis. Bei späteren Aufrufen wird der Marker wieder gelesen und verglichen; wenn sich das Ziel geändert hat (z. B. wenn derselbe Pfad `build/` für einen ESP32-C3-Build wiederverwendet wurde), wird das Verzeichnis automatisch geleert, bevor fortgefahren wird.

#### `_package_user_resources_kit(cmake_args, build_dir, installer_dir) → int`

Ruft `tools/build_scripts/package_user_resources_kit.py` auf (siehe [tools_build_scripts.md](tools_build_scripts.md)), um einen eigenständigen Ordner `ui_resources_kit/` im Installationsverzeichnis zusammenzustellen. Endbenutzer können dieses Kit verwenden, um Icons und Fonts anzupassen, ohne das Repository zu klonen.

#### `_get_jobs_env_value() → str | None`

Parst ein optionales Argument `--jobs=N`, das von `build_mgr.py` weitergeleitet wird. Da `idf.py` keine CLI-Option `-j` hat, wird der Wert über die Umgebungsvariable `CMAKE_BUILD_PARALLEL_LEVEL` injiziert, die der zugrunde liegende Schritt `cmake --build` unabhängig vom CMake-Generator beachtet.

---

### `build_one.py` — CLI-Einstiegspunkt

#### `main()`

```
Usage:  python build_one.py <variant_name> [--clean] [--check]

Options:
  --clean   Wipe build_dir and installer_dir, then exit (no build)
  --check   Run CMake reconfigure only (no compile)

Available variants (FACTORY_VARIANTS + VARIANTS):
  factory_16mb
  16mb_wifi_fluidnc
  16mb_serial_fluidnc
  16mb_serial_grbl
  16mb_wifi_grblhal
```

`build_one.py` vereinigt `FACTORY_VARIANTS` und `VARIANTS` in einem einzigen Nachschlage-Wörterbuch, damit beide Kategorien über denselben Befehl erreichbar sind.

---

## Build-Pipeline — Datenfluss

```mermaid
sequenceDiagram
    participant Dev as Entwickler
    participant BO as build_one.py
    participant CM as common.py
    participant GR as generate_resources.py
    participant IDF as idf.py (ESP-IDF)
    participant FS as Dateisystem

    Dev->>BO: python build_one.py 16mb_wifi_fluidnc
    BO->>CM: build_variant(config)
    CM->>FS: prepare_build_dir() - .idf_target-Marker schreiben
    CM->>GR: generate_resources(cmake_args, build_dir)
    GR-->>FS: ui_resources_16mb_wifi_fluidnc.bin schreiben
    GR-->>FS: esp3d_ui_offsets.h schreiben
    CM->>IDF: idf.py -B build_dir [CMake-Flags] build
    IDF-->>FS: Firmware-Dateien .bin, .elf, .map schreiben
    CM->>IDF: idf.py size  (Größenbericht)
    CM->>FS: Factory/installer/ESP3D-FACTORY_16MB/ → installer/ kopieren
    CM->>FS: ui_resources_*.bin → installer/ kopieren
    CM->>CM: _package_user_resources_kit()
    CM-->>FS: schreiben installer/ui_resources_kit/
    CM->>CM: _log_firmware_artifacts()
    CM-->>FS: installer_history.log anhängen
    CM->>CM: generate_flash_map()
    CM-->>FS: schreiben installer/flash_map.json
    CM-->>BO: 0 zurückgeben
    BO-->>Dev: mit 0 beenden
```

## a14 Build-Änderungen

- Der Name des Installationsverzeichnisses stammt aus CMake (`cmake/build_config_name.cmake`, das die Log-Stufe `_LOG_<LEVEL>` anhängt): `installer_config_name(cmake_args, build_dir)` liest `<build_dir>/build_config_name.txt` und greift vor jedem Configure-Aufruf auf `build_config_name()` zurück; `copy_factory_artifacts(cmake_args, build_dir)` verwendet es ebenfalls.
- `build_config_name()` (ohne Log-Suffix) wird an `generate_resources.py` als `--build-name` übergeben, damit ein Ressourcen-Binary zur Variante mit oder ohne Logs passt (Build-Trailer, siehe [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)).
- Neue Variante `16mb_serial_marlin` (Marlin-Vorbereitung, `TARGET_FW_MARLIN=ON`).
- `components/bsp/lv_conf.h` wird für LVGL 9.6 neu erzeugt (siehe [Board_Support_Packages.md](Board_Support_Packages.md)).

---

## Details zur Variantenkonfiguration

### WiFi-Varianten (`16mb_wifi_fluidnc`, `16mb_wifi_grblhal`)

```mermaid
graph LR
    subgraph "Aktivierte Flags"
        B[ESP32S3_8048S050C]
        C[MEMORY_16_MB]
        D[TARGET_FW_FLUIDNC\noder GRBLHAL]
        E[SERIAL_SERVICE]
        F[WIFI_SERVICE]
        G[TFT_UI_SERVICE]
        H[TFT_TOUCH_SERVICE]
        I[MDNS_SERVICE]
        J[SOCKET_CLIENT_SERVICE]
        K[UPDATE_SERVICE]
        L[LUA_INTERPRETER_SERVICE]
    end
```

WiFi-Varianten verwenden `SOCKET_CLIENT_SERVICE` (TCP-Socket zum CNC-Controller) anstelle von `WEBUI_SERVER`. Dies ist das in der Projektarchitektur beschriebene Produktmodell "WiFi CNC" — WiFi ist für die CNC-Übertragungsstrecke reserviert. `SSDP_SERVICE` und `WEBUI_SERVER` sind **nicht** aktiviert (sie stehen laut `cmake/sanity_check.cmake` in Konflikt mit `SOCKET_CLIENT_SERVICE`). Siehe [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md).

### Serielle Varianten (`16mb_serial_fluidnc`, `16mb_serial_grbl`)

Minimaler Ressourcenbedarf: Nur `SERIAL_SERVICE`, `TFT_UI_SERVICE`, `TFT_TOUCH_SERVICE` und `UPDATE_SERVICE` sind aktiviert. Es wird kein Netzwerk-Stack initialisiert, wodurch maximal DRAM für die Benutzeroberfläche und den GCode-Host verfügbar ist. Auch keine Lua-Engine.

---

## Umgebungsanforderungen

| Anforderung | Hinweise |
|---|---|
| **Python ≥ 3.8** | `subprocess`, f-strings, `os.path` |
| **ESP-IDF v5.4.3** | Pfad aus der Umgebungsvariable `IDF_PATH`; Fallback-Standard ist ein Windows-Pfad |
| **`IDF_TARGET`** | Wird von den Skripten automatisch auf `esp32s3` gesetzt; nicht überschreiben |
| **`CMAKE_BUILD_PARALLEL_LEVEL`** | Optional; wird aus `--jobs=N` weitergereicht |

---

## Ausgabeverzeichnis des Installers

Nach einem erfolgreichen Build einer Produktionsvariante enthält das Installationsverzeichnis alles, was benötigt wird, um ein Gerät von Grund auf zu flashen:

```
installer/ESP32S3_8048S050C_16MB_wifi_fluidnc/
├── bootloader_16MB.bin          ← factory bootloader (custom hooks)
├── partitions_16MB.bin          ← partition table
├── factory_16MB.bin             ← factory recovery / test app
├── ESP32S3_8048S050C_16MB_wifi_fluidnc.bin   ← main firmware
├── ui_resources_16mb_wifi_fluidnc.bin         ← UI assets partition
├── ui_resources_kit/            ← standalone customisation kit
│   ├── README.md
│   ├── build_ui_resources_from_manifest.py
│   ├── ui_resources_manifest_*.json
│   └── sources/                 (PNG images, font files)
├── flash_map.json               ← address map for flash_mgr
└── installer_history.log        ← timestamped build audit trail
```

### Format von `installer_history.log`

```
[2026-08-19 14:23:05] factory artifacts from .../Factory/installer/ESP3D-FACTORY_16MB
  FACTORY  bootloader_16MB.bin
  FACTORY  partitions_16MB.bin
  FACTORY  factory_16MB.bin

[2026-08-19 14:25:41] firmware build: 16mb_wifi_fluidnc
  FIRMWARE ESP32S3_8048S050C_16MB_wifi_fluidnc.bin
  FIRMWARE ui_resources_16mb_wifi_fluidnc.bin
```

---

## Beziehung zu anderen Board-Build-Skripten

Alle Board-Build-Skript-Module folgen dem identischen Drei-Datei-Muster. Die ESP32S3-8048S050C-Skripte ähneln am stärksten denen der verwandten RGB-Panel-Boards:

| Modul | Display | Auflösung | Wichtigster Unterschied |
|---|---|---|---|
| [esp32s3_8048s043c_build_scripts.md](esp32s3_8048s043c_build_scripts.md) | 4.3" RGB | 800×480 | Kleineres Display, ansonsten identische Pipeline |
| [esp32s3_8048s070c_build_scripts.md](esp32s3_8048s070c_build_scripts.md) | 7" RGB | 800×480 | Größeres Display, identische Pipeline |
| [esp32s3_8048_touch_lcd_7_build_scripts.md](esp32s3_8048_touch_lcd_7_build_scripts.md) | 7" RGB | 800×480 | Alternativer Hersteller des 7"-Panels |
| [pibot_pendant_v1_0_build_scripts.md](pibot_pendant_v1_0_build_scripts.md) | 2.8" SPI | 320×240 | SPI-Display, ILI9341, zusätzliche Factory-Tools |

Alle diese Module rufen dieselbe gemeinsame Tooling in [tools_build_scripts.md](tools_build_scripts.md) (`generate_resources.py`, `package_user_resources_kit.py`) und dasselbe `flash_mgr.py` auf.

---

## Verwendung

### Eine einzelne Variante erstellen

```bash
# From the board's build_scripts directory
cd boards/esp32s3_8048s050c/build_scripts

# Production variants
python build_one.py 16mb_wifi_fluidnc
python build_one.py 16mb_serial_fluidnc
python build_one.py 16mb_serial_grbl
python build_one.py 16mb_wifi_grblhal

# Factory recovery image
python build_one.py factory_16mb

# Clean artefacts for a variant (does not rebuild)
python build_one.py 16mb_wifi_fluidnc --clean

# Validate CMake configuration only (no compile)
python build_one.py 16mb_wifi_fluidnc --check

# Force full rebuild from scratch
python build_one.py 16mb_wifi_fluidnc --clean && python build_one.py 16mb_wifi_fluidnc
```

### Alle Varianten bauen (über den Build-Manager)

Das Skript `tools/build_scripts/build_mgr.py` (siehe [tools_build_scripts.md](tools_build_scripts.md)) steuert Builds für mehrere Boards und mehrere Varianten und ruft `build_one.py` für jeden Eintrag auf. Es gibt `--jobs=N` für die parallele Kompilierung weiter.

### IDF-Pfad überschreiben

```bash
# Linux / macOS
export IDF_PATH=/home/user/esp/v5.4.3/esp-idf
python build_one.py 16mb_wifi_fluidnc

# Windows (PowerShell)
$env:IDF_PATH = "C:\Users\user\esp\v5.4.3\esp-idf"
python build_one.py 16mb_wifi_fluidnc
```

---

## Eine neue Variante hinzufügen

1. `variants.py` öffnen.
2. `make_variant_args(...)` mit den erforderlichen Flags aufrufen und einen Eintrag in `VARIANTS` hinzufügen:

```python
"16mb_bt_ble_grblhal": {
    "name": "16mb_bt_ble_grblhal",
    "cmake": make_variant_args(
        "ESP32S3_8048S050C=ON",
        "MEMORY_16_MB=ON",
        "TARGET_FW_GRBLHAL=ON",
        "SERIAL_SERVICE=ON",
        "BT_SERVICE=ON",
        "BT_BLE_SERVICE=ON",
        "TFT_UI_SERVICE=ON",
        "TFT_TOUCH_SERVICE=ON",
        "UPDATE_SERVICE=ON",
    ),
    "cwd": REPO_ROOT,
    "build_dir": os.path.join(BUILD_BASE, "esp32s3_8048s050c_16mb_bt_ble_grblhal"),
},
```

3. Prüfen, ob der neue Variantenschlüssel von `resource_variant_string()` in `common.py` erkannt wird — ggf. dort eine Transport-Zuordnung ergänzen.
4. Vor dem Aktivieren von Service-Kombinationen die Kompatibilität der Build-Einschränkungen mit `cmake/sanity_check.cmake` prüfen (z. B. können BT und WiFi nicht koexistieren; `SOCKET_CLIENT_SERVICE` schließt `WEBUI_SERVER` aus). Siehe [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md).

---

## Verwandte Dokumentation

- **BSP-Ebene**: [esp32s3_8048s050c_bsp.md](esp32s3_8048s050c_bsp.md) — `board_init()`, LVGL-Flush, Touch-Treiber, Vsync, SD-Zugriffsschutz
- **Factory-App**: [esp32s3_8048s050c_factory.md](esp32s3_8048s050c_factory.md) — Bootloader-Hooks, OTA-Wiederherstellung, SD-Update-Menü
- **Gemeinsame Werkzeuge**: [tools_build_scripts.md](tools_build_scripts.md) — `generate_resources.py`, `build_mgr.py`, `package_user_resources_kit.py`
- **UI-Ressourcen**: [ui_resources_development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) — Partitionsformat, boardspezifische Überschreibungen, SD-Karten-Update
- **Funktionsmatrix**: [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) — WiFi/CNC-Nutzungsmodell, Service-Ausschlüsse
- **Speichereinschränkungen**: [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) — Heap-Budgets pro Transportkonfiguration
- **Anzeige-Architektur**: [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) — RGB-Parallelpanel, Besonderheiten des ST7262
