---
title: "esp32_3248s035r_build_scripts"
---

# esp32\_3248s035r\_build\_scripts

Build-Automatisierungsskripte für das Board **ESP32-3248S035R** (ESP32, 4 MB Flash, 480 × 320 ST7796-SPI-Display mit **resistivem XPT2046-Touch**). Diese drei Python-Skripte definieren jede benannte Firmware-*Variante* für dieses Board und steuern die gesamte Build-Pipeline: Erzeugung der UI-Ressourcen, ESP-IDF-Kompilierung, Injektion der Factory-Artefakte, Zusammenstellung des Installers und Erzeugung der Flash-Map.

Das Board `esp32_3248s035r` ist das Geschwistermodell mit resistivem Touch von `esp32_3248s035c`. Beide Boards teilen dasselbe ST7796-Display und das identische Build-Skript-Muster mit drei Dateien, unterscheiden sich aber in ihrem Touch-Subsystem (resistiv XPT2046 vs. kapazitiv GT911) und in dem Schritt `touch_calibrate()`, der für diese Variante einzigartig ist.

---

## Inhaltsverzeichnis

1. [Modulposition](#1-modulposition)
2. [Dateiübersicht](#2-dateiübersicht)
3. [Variantensystem](#3-variantensystem)
4. [Build-Pipeline](#4-build-pipeline)
5. [Verzeichnisse & Pfadkonventionen](#5-verzeichnis--und-pfad-konventionen)
6. [Komponentenreferenz](#6-referenz-der-komponenten)
   - 6.1 [variants.py](#61-variantspy)
   - 6.2 [common.py](#62-commonpy)
   - 6.3 [build\_one.py](#63-build_onepy)
7. [Umgebung & Voraussetzungen](#7-umgebung-und-voraussetzungen)
8. [Verwendung](#8-verwendung)
9. [Hinzufügen einer neuen Variante](#9-hinzufügen-einer-neuen-variante)
10. [Modulübergreifende Abhängigkeiten](#10-abhängigkeiten-zwischen-modulen)

---

## 1. Modulposition

Dieses Modul ist eines von drei Geschwister-Submodulen, die zusammen das vollständige Board-Paket `esp32_3248s035r` bilden. Die beiden anderen Geschwister werden separat dokumentiert:

- **[esp32\_3248s035r\_factory](esp32_3248s035r_factory.md)** — die Quellen der Factory-App, deren Build-Ausgabe (Bootloader, Partitionstabelle, Factory-Binary) dieses Modul in das Installer-Verzeichnis jeder regulären Variante kopiert.
- **[esp32\_3248s035r\_bsp](esp32_3248s035r_bsp.md)** — das Board Support Package (Board-Initialisierung, LVGL-Verdrahtung, XPT2046-Kalibrierung, Steuerungsereignisse), das in jede Firmware-Variante kompiliert wird.

Die Build-Skripte rufen außerdem Dienstprogramme aus **[Build-, Ressourcen- & Entwicklungstoolchain](Build_and_Development_Tools.md)** auf, um die UI-Ressourcen zu erzeugen und das Installer-Kit zusammenzustellen.

```mermaid
graph TD
    BSP["esp32_3248s035r_bsp<br/>(board_init, LVGL, XPT2046-Touch-Kalibrierung)"]
    FACTORY["esp32_3248s035r_factory<br/>(Factory-App, Bootloader)"]
    BUILD["esp32_3248s035r_build_scripts<br/>build_one.py · common.py · variants.py"]
    TOOLS["tools_build_scripts<br/>generate_resources.py<br/>package_user_resources_kit.py"]
    IDF["ESP-IDF v5.4.3<br/>(idf.py)"]
    INSTALLER["installer/<br/>ESP32_3248S035R_4MB_…/"]

    BUILD -->|"cmake -D-Flags"| IDF
    BUILD -->|"Aufrufe"| TOOLS
    FACTORY -->|"Bootloader + Partitionen<br/>+ factory.bin"| INSTALLER
    BSP -->|"in die Firmware kompiliert"| IDF
    IDF -->|"firmware.bin + OTA-Daten"| INSTALLER
    TOOLS -->|"ui_resources_*.bin"| INSTALLER
    BUILD -->|"flash_mgr.py --generate"| INSTALLER
```

Die Schwester-Variante `esp32_3248s035c` verwendet eine identische Struktur mit drei Dateien; einen Vergleich finden Sie unter **[esp32\_3248s035c\_build\_scripts](esp32_3248s035c_build_scripts.md)**.

---

## 2. Dateiübersicht

| Datei | Rolle |
|------|------|
| `variants.py` | Deklariert jede benannte Build-Variante als Python-Dictionary mit cmake-Flags, Arbeitsverzeichnis und Build-Verzeichnis. Einzige Quelle der Wahrheit für *was* gebaut werden kann. |
| `common.py` | Implementiert die gesamte Build-Pipeline — Aufräumen, cmake-Aufruf, Ressourcengenerierung, Einbetten der Factory-Artefakte, Zusammenstellen des Installers und Erzeugung der Flash-Map. |
| `build_one.py` | Dünner CLI-Einstiegspunkt. Liest den Variablennamen aus `sys.argv` aus und delegiert dann an `check_variant()` oder `build_variant()` in `common.py`. |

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
| `name` | `str` | Für Menschen lesbare Kennung, die auch als Suffix für das Build-Verzeichnis verwendet wird |
| `cmake` | `list[str]` | Geordnete Liste von `-D KEY=VALUE`-Argumenten, die unverändert an `idf.py` übergeben werden |
| `cwd` | `str` | Arbeitsverzeichnis für `idf.py` (`REPO_ROOT` für reguläre Varianten, `FACTORY_DIR` für die Factory-Variante) |
| `build_dir` | `str` | Absoluter Pfad zum Verzeichnis der Build-Artefakte |

### 3.2 Variant-Registry (`VARIANTS` + `FACTORY_VARIANTS`)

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
| `4mb_serial_marlin` | 4 MB | Seriell | Marlin (a14 Grundlagen, SD + Factory) | — | — | — |
| `factory_4mb` *(speziell)* | 4 MB | — | Factory App | — | — | — |

> **Hinweis:** `SOCKET_CLIENT_SERVICE=ON` reserviert den WiFi-Funk für die CNC-TCP-Verbindung. `WEBUI_SERVER` und `WS_SERVER_SERVICE` sind absichtlich OFF — `cmake/sanity_check.cmake` erzwingt dies, wenn `SOCKET_CLIENT_SERVICE` ON ist.

> **Hinweis zu Bluetooth:** Für dieses Board sind derzeit keine BT-Varianten definiert. `ROOT_CMAKE_OPTIONS` enthält `BT_SERVICE`, `BT_SERIAL_SERVICE` und `BT_BLE_SERVICE` für die Konsistenz der Flags über alle Boards hinweg, aber die gleichzeitige Aktivierung von BT und WiFi ist verboten (kein PSRAM auf diesem Board; `sanity_check.cmake` erzwingt die gegenseitige Ausschließung).

### 3.3 `make_variant_args()` — Flag-Generierung

`make_variant_args()` beginnt damit, **jede** bekannte cmake-Option auf `OFF` zu setzen (`DEFAULT_OFF_CMAKE_ARGS`), und überschreibt dann gezielt bestimmte Flags auf `ON`. Auf diese Weise wird verhindert, dass veraltete cmake-Cache-Werte aus einem vorherigen Build-Profil in das aktuelle durchsickern.

```python
# Example output fragment:
make_variant_args("ESP32_3248S035R=ON", "MEMORY_4_MB=ON", "WIFI_SERVICE=ON")
# → [ '-D', 'ESP32_PIBOT_CNC_PENDANT_V1=OFF', …, '-D', 'ESP32_3248S035R=OFF', …,
#      '-D', 'ESP32_3248S035R=ON', '-D', 'MEMORY_4_MB=ON', '-D', 'WIFI_SERVICE=ON' ]
```

```mermaid
flowchart LR
    ALL["Liste ROOT_CMAKE_OPTIONS<br/>(alle Board-/Speicher-/Transport-/<br/>Firmware-/Funktions-Flags)"]
    DEFAULT["DEFAULT_OFF_CMAKE_ARGS<br/>[ '-D', 'FLAG=OFF', … ]"]
    CALL["make_variant_args('ESP32_3248S035R=ON', 'MEMORY_4_MB=ON', …)"]
    RESULT["Liste der CMake-Argumente<br/>[ '-D', 'FLAG=OFF', …, '-D', 'ESP32_3248S035R=ON', … ]"]

    ALL --> DEFAULT
    DEFAULT --> CALL
    CALL --> RESULT
```

Die finale Liste wird an die `idf.py`-Befehlszeile angehängt, damit spätere `-D`-Einträge frühere für die zu aktivierenden Flags überschreiben.

`ROOT_CMAKE_OPTIONS` deckt sechs Kategorien ab:

| Kategorie | Beispiele |
|----------|---------|
| Board-Auswahl | `ESP32_3248S035R`, `ESP32_3248S035C`, `ESP32S3_4827S043C`, … |
| Speicher | `MEMORY_4_MB`, `MEMORY_8_MB`, `MEMORY_16_MB` |
| PSRAM | `PSRAM_NONE`, `PSRAM_2_MB`, `PSRAM_4_MB`, `PSRAM_8_MB` |
| Firmware-Ziel | `TARGET_FW_FLUIDNC`, `TARGET_FW_GRBLHAL`, `TARGET_FW_GRBL`, … |
| Transporte | `SERIAL_SERVICE`, `WIFI_SERVICE`, `BT_SERVICE`, `BT_SERIAL_SERVICE`, … |
| Funktionen | `TFT_UI_SERVICE`, `SD_CARD_SERVICE`, `MDNS_SERVICE`, `SOCKET_CLIENT_SERVICE`, … |

---

## 4. Build-Pipeline

**Build-Änderungen von a14:**

- Der Name des Installationsverzeichnisses stammt aus CMake (`cmake/build_config_name.cmake`, das die Log-Stufe `_LOG_<LEVEL>` anhängt): `installer_config_name(cmake_args, build_dir)` liest `<build_dir>/build_config_name.txt` und greift vor jedem Konfigurieren auf `build_config_name()` zurück. `copy_factory_artifacts(cmake_args, build_dir)` verwendet es ebenfalls.
- `build_config_name()` (ohne Log-Suffix) wird an `generate_resources.py` als `--build-name` übergeben, damit eine Ressourcen-Binärdatei zur Variante mit oder ohne Logs passt (Build-Trailer, siehe [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)).
- Neue Variante `4mb_serial_marlin` (Marlin-Vorbereitung, `TARGET_FW_MARLIN=ON`).


### 4.1 `build_variant()` — Vollständiger Build

```mermaid
flowchart TD
    START(["build_variant(config)"])
    CLEAN{"--clean-Flag?"}
    WIPE["clean_build_dir(build_dir)\ninstaller_dir bereinigen"]
    RETURN_CLEAN(["return 0"])
    PREPARE["prepare_build_dir(build_dir)\n• _ensure_clean_build_dir → löschen, wenn IDF_TARGET nicht übereinstimmt\n• .idf_target-Marker = 'esp32' schreiben"]
    GEN_RES["generate_resources(cmake_args, build_dir)\n• Variantenzeichenkette ableiten (z. B. '4mb_wifi_fluidnc')\n• generate_resources.py --variant … --resolution res_480_320 aufrufen\n• Ausgabe: ui_resources_*.bin + esp3d_ui_offsets.h"]
    GEN_FAIL{"rc != 0?"}
    FAIL_RES(["FEHLGESCHLAGEN: Generierung von ui_resources"])
    CMAKE["run_cmake_build(cmake_args, cwd, build_dir)\n• idf.py -B build_dir flags -D PROD_BUILD=ON build\n• IDF_TARGET=esp32 in der Umgebung erzwungen\n• CMAKE_BUILD_PARALLEL_LEVEL aus --jobs=N"]
    CMAKE_FAIL{"rc != 0?"}
    FAIL_BUILD(["FEHLGESCHLAGEN: cmake-Build"])
    SIZE["_show_size_report(build_dir, cwd)\n• idf.py size"]
    FACTORY_CHECK{"cwd == REPO_ROOT?\n(reguläre Variante)"}
    COPY_FACTORY["copy_factory_artifacts(cmake_args)\n• Quelle: Factory/installer/ESP3D-FACTORY_4MB/\n• Factory automatisch erstellen, wenn Artefakte fehlen\n• bootloader_4MB.bin, partitions_4mb.bin, factory_4MB.bin kopieren\n• in installer_history.log protokollieren"]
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

Ein leichtgewichtiger Pfad, der `idf.py reconfigure` ausführt (nur cmake-Konfigurationsdurchlauf, keine Kompilierung), um die cmake-Flags zu prüfen, ohne Binärdateien zu erzeugen. Nützlich, um Konfigurationsfehler schnell zu erkennen, bevor ein vollständiger Build gestartet wird.

```mermaid
flowchart TD
    START(["check_variant(config)"])
    PREPARE["prepare_build_dir(build_dir)"]
    CMAKE["run_cmake_check(cmake_args, cwd, build_dir)\n• idf.py -B build_dir-Flags rekonfigurieren"]
    FAIL{"rc != 0?"}
    FAIL_OUT(["FEHLER: Fehler ausgeben, rc zurückgeben"])
    OK(["OK: 0 zurückgeben"])

    START --> PREPARE --> CMAKE --> FAIL
    FAIL -- Ja --> FAIL_OUT
    FAIL -- Nein --> OK
```

### 4.3 Automatisches Bootstrap der Factory-Artefakte

Reguläre Varianten sind auf die Bootloader- und Partitionstabelle-Binärdateien angewiesen, die von der Factory-Variante kompiliert werden. `copy_factory_artifacts()` implementiert eine selbstheilende Abhängigkeit: Ist `Factory/installer/ESP3D-FACTORY_4MB/` nicht vorhanden oder unvollständig (keine `bootloader_*.bin` vorhanden), wird vor dem Fortfahren automatisch `build_variant(factory_4mb)` ausgelöst.

```mermaid
flowchart TD
    CHECK["_factory_artifacts_complete(Factory/installer/ESP3D-FACTORY_4MB/)"]
    PRESENT{"bootloader_*.bin\nfound?"}
    BUILD_FACTORY["_build_missing_factory(source_dir)\n→ build_variant(factory_4mb config)"]
    VERIFY{"artifacts\ncomplete now?"}
    ERROR(["FEHLER: Factory-Artefakte können nicht erstellt werden"])
    COPY["copy all files except size_report.txt\n→ installer/<config_name>/\nappend to installer_history.log"]
    DONE(["0 zurückgeben"])

    CHECK --> PRESENT
    PRESENT -- ja --> COPY --> DONE
    PRESENT -- nein --> BUILD_FACTORY --> VERIFY
    VERIFY -- ja --> COPY
    VERIFY -- nein --> ERROR
```

> **Warum `size_report.txt` ausgeschlossen ist:** Der Werksbuild schreibt seine eigene `size_report.txt`. Das Kopieren würde den Size-Report der regulären Variante überschreiben, den `build_mgr.py` separat schreibt.

### 4.4 IDF\_TARGET-Absicherung

`prepare_build_dir()` schreibt eine Markerdatei `.idf_target` und löscht das Build-Verzeichnis, wenn das im Cache gespeicherte Target nicht mit `"esp32"` übereinstimmt. So wird verhindert, dass ein veraltetes ESP32-S3-Build-Verzeichnis zu einer unentdeckten fehlerhaften Kompilierung führt.

```mermaid
flowchart LR
    DIR_EXISTS{"build_dir vorhanden?"}
    READ_MARKER[".idf_target lesen"]
    MATCH{"cached == 'esp32'?"}
    WIPE["shutil.rmtree(build_dir)\n(Abweichung: löschen)"]
    MKDIR["os.makedirs(build_dir)"]
    WRITE[".idf_target = 'esp32' schreiben"]

    DIR_EXISTS -- ja --> READ_MARKER --> MATCH
    MATCH -- nein --> WIPE --> MKDIR --> WRITE
    MATCH -- ja --> WRITE
    DIR_EXISTS -- nein --> MKDIR --> WRITE
```

---

## 5. Verzeichnis- und Pfad-Konventionen

```
<REPO_ROOT>/
├── build/
│   └── esp32_3248s035r_<variant>/          ← idf.py build artifacts (.elf, .bin, .map, …)
│       ├── .idf_target                     ← IDF_TARGET guard marker ("esp32")
│       ├── ui_resources_<variant>.bin      ← generated by generate_resources.py
│       ├── ui_resources_manifest_<v>.json  ← manifest consumed by kit packager
│       └── esp3d_ui_offsets.h              ← generated offsets header
│
├── installer/
│   └── ESP32_3248S035R_4MB_<radio>_<fw>/  ← assembled installer directory
│       ├── bootloader_4MB.bin             ← from Factory build
│       ├── partitions_4mb.bin             ← from Factory build
│       ├── factory_4MB.bin                ← from Factory build
│       ├── firmware.bin                   ← main pendant firmware
│       ├── ota_data_initial.bin           ← OTA partition initial state
│       ├── ui_resources_<variant>.bin     ← UI resources partition
│       ├── ui_resources_kit/              ← standalone user customization kit
│       ├── ESP32_3248S035R_4MB_….json     ← flash map (flash_mgr output)
│       └── installer_history.log          ← append-only audit log
│
└── boards/esp32_3248s035r/
    ├── build_scripts/                     ← this module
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

### Benennung des Installer-Verzeichnisses

`build_config_name()` leitet den Namen des Installer-Unterverzeichnisses aus den cmake-Flags ab:

```
ESP32_3248S035R_<memory>_<radio>_<firmware>

Examples:
  ESP32_3248S035R_4MB_wifi_fluidnc
  ESP32_3248S035R_4MB_serial_grbl
  ESP32_3248S035R_4MB_wifi_grblhal
```

Radio-Tokens: `wifi`, `serial`, `bt`, `bt_serial`, `bt_ble`.

Für die Werksvariante (`cwd == FACTORY_DIR`) wird stattdessen der feste Name `ESP3D-FACTORY_4MB` verwendet.

### Zeichenfolge für die Ressourcen-Variante

`resource_variant_string()` leitet das Argument `--variant` für `generate_resources.py` ab:

```
<N>mb_<transport>_<firmware>

Examples:
  4mb_wifi_fluidnc
  4mb_serial_grbl
  4mb_wifi_grblhal
```

Gibt `None` für die Factory-Variante zurück (für sie wird keine UI-Ressourcen-Partition erzeugt).

---

## 6. Referenz der Komponenten

### 6.1 `variants.py`

#### `make_variant_args(*on_flags) → list[str]`

Erzeugt die cmake-Argumentliste für eine Variante. Ausgangspunkt ist `DEFAULT_OFF_CMAKE_ARGS` (alle Flags in `ROOT_CMAKE_OPTIONS` auf `OFF` gesetzt), und jedes Element in `on_flags` wird als `-D <flag>` angehängt, um es auf `ON` zu überschreiben.

#### `VARIANTS`

| Schlüssel | `cwd` | `build_dir` |
|-----|-------|-------------|
| `4mb_wifi_fluidnc` | `REPO_ROOT` | `build/esp32_3248s035r_4mb_wifi_fluidnc` |
| `4mb_serial_fluidnc` | `REPO_ROOT` | `build/esp32_3248s035r_4mb_serial_fluidnc` |
| `4mb_serial_grbl` | `REPO_ROOT` | `build/esp32_3248s035r_4mb_serial_grbl` |
| `4mb_wifi_grblhal` | `REPO_ROOT` | `build/esp32_3248s035r_4mb_wifi_grblhal` |
| `4mb_serial_marlin` | `REPO_ROOT` | `build/esp32_3248s035r_4mb_serial_marlin` |

Alle regulären Varianten verwenden gemeinsam: `ESP32_3248S035R=ON`, `MEMORY_4_MB=ON`, `TFT_UI_SERVICE=ON`, `TFT_TOUCH_SERVICE=ON`, `SD_CARD_SERVICE=ON`, `UPDATE_SERVICE=ON`, `FACTORY_SERVICE=ON`.

#### `FACTORY_VARIANTS`

| Schlüssel | `cwd` | `build_dir` |
|-----|-------|-------------|
| `factory_4mb` | `boards/esp32_3248s035r/Factory` | `Factory/build/factory_4mb` |

Die Factory-Variante setzt nur `MEMORY_4_MB=ON` und `MEMORY_8_MB=OFF`; alle Feature-Flags werden von der Factory-CMakeLists gesteuert.

#### Pfadkonstanten

| Konstante | Wert |
|----------|-------|
| `BOARD_ROOT` | `boards/esp32_3248s035r/` |
| `REPO_ROOT` | Repository-Wurzel (zwei Ebenen über `build_scripts/`) |
| `BUILD_BASE` | `<REPO_ROOT>/build/` |
| `FACTORY_BUILD_BASE` | `<BOARD_ROOT>/Factory/build/` |

---

### 6.2 `common.py`

#### Konstanten

| Name | Wert / Quelle |
|------|---------------|
| `BOARD_ROOT` | `boards/esp32_3248s035r/` |
| `REPO_ROOT` | Zwei Ebenen über `build_scripts/` |
| `IDF_PATH` | Umgebungsvariable `$IDF_PATH`; Standard `C:\Users\luc\esp\v5.4.3\esp-idf` |
| `IDF_PY` | `$IDF_PATH/tools/idf.py` |
| `RESOLUTION` | `"res_480_320"` (fest codiert für das 480 × 320-Panel dieses Boards) |
| `EXPECTED_IDF_TARGET` | `"esp32"` |
| `GENERATE_RESOURCES` | `tools/build_scripts/generate_resources.py` |
| `PACKAGE_USER_KIT` | `tools/build_scripts/package_user_resources_kit.py` |

#### Öffentliche Funktionen

| Funktion | Signatur | Zweck |
|----------|-----------|---------| 
| `build_variant` | `(config: dict) → int` | Führt die komplette Build-Pipeline für eine Variante aus |
| `check_variant` | `(config: dict) → int` | Führt nur cmake reconfigure aus (keine Kompilierung) |
| `installer_dir_for` | `(config: dict) → str \| None` | Berechnet den Pfad des Installer-Ausgabeverzeichnisses |
| `generate_flash_map` | `(config: dict)` | Ruft `flash_mgr.py --generate` nach einem erfolgreichen Build auf |

#### Interne Funktionen

| Funktion | Zweck |
|----------|---------|
| `parse_cmake_flags(cmake_args)` | Parst `-D KEY=VALUE`-Paare aus der cmake-Argumentliste in ein `dict` |
| `build_config_name(cmake_args)` | Leitet den Namen des Installer-Unterverzeichnisses aus den cmake-Flags ab |
| `resource_variant_string(cmake_args)` | Leitet die `generate_resources.py --variant`-Zeichenkette ab; `None` für Factory |
| `generate_resources(cmake_args, build_dir)` | Ruft `generate_resources.py` auf, um die Binärdatei der UI-Ressourcen-Partition zu erzeugen |
| `copy_factory_artifacts(cmake_args)` | Kopiert Bootloader-/Partitions-Binärdateien aus dem Factory-Installer; löst automatisch den Factory-Build aus, falls sie fehlen |
| `_factory_artifacts_complete(source_dir)` | Gibt `True` nur zurück, wenn `source_dir` eine Datei `bootloader_*.bin` enthält |
| `_build_missing_factory(source_dir)` | Sucht die Factory-Variante, deren Ausgabe `source_dir` ist, und baut sie |
| `prepare_build_dir(build_dir)` | Stellt sicher, dass das Build-Verzeichnis existiert; schreibt die `.idf_target`-Markierung; löscht es bei abweichendem Target |
| `_ensure_clean_build_dir(build_dir)` | Liest die `.idf_target`-Markierung; ruft `shutil.rmtree` auf, wenn sie nicht `"esp32"` entspricht |
| `run_cmake_build(cmake_args, cwd, build_dir)` | Ruft `idf.py … build` mit erzwungenem `IDF_TARGET=esp32` in der Umgebung auf |
| `run_cmake_check(cmake_args, cwd, build_dir)` | Ruft `idf.py … reconfigure` mit erzwungenem `IDF_TARGET=esp32` in der Umgebung auf |
| `_show_size_report(build_dir, cwd)` | Gibt die Ausgabe von `idf.py size` nach einem erfolgreichen Build aus |
| `_copy_ui_resources_bin(build_dir, installer_dir)` | Kopiert `ui_resources_*.bin` vom Build-Verzeichnis in das Installer-Verzeichnis |
| `_package_user_resources_kit(cmake_args, build_dir, installer_dir)` | Ruft `package_user_resources_kit.py` auf, um das eigenständige Endbenutzer-Kit zusammenzustellen |
| `_log_firmware_artifacts(variant_name, build_dir, installer_dir, cmake_args)` | Hängt mit Zeitstempel versehene `FACTORY`-/`FIRMWARE`-Einträge an `installer_history.log` an |
| `clean_build_dir(build_dir)` | Entfernt das Build-Verzeichnis mit `shutil.rmtree` |
| `ensure_idf_py()` | Prüft, ob `IDF_PY` existiert; bricht andernfalls mit einer klaren Meldung ab |
| `_get_jobs_env_value()` | Parst `--jobs=N` aus `sys.argv`; wird über `CMAKE_BUILD_PARALLEL_LEVEL` weitergereicht |

#### Hinweis zur Parallelität — `_get_jobs_env_value()`

`idf.py` hat keine CLI-Option `-j` / `--jobs`. Die Anzahl der Jobs wird stattdessen über die Umgebungsvariable `CMAKE_BUILD_PARALLEL_LEVEL` gesetzt, die der zugrunde liegende Schritt `cmake --build` unabhängig vom Build-Generator (Ninja oder Make) beachtet.

---

### 6.3 `build_one.py`

#### `main()`

Die einzige Funktion in `build_one.py`. Sie führt `FACTORY_VARIANTS` und `VARIANTS` zusammen, sucht den angeforderten Variantennamen heraus und leitet an `check_variant()` oder `build_variant()` weiter.

```mermaid
flowchart TD
    ARGV["sys.argv[1:]"]
    NAMES["Nicht-Flag-Argumente filtern → Namen"]
    EMPTY{"Namen leer?"}
    LISTALL["print usage + all variant names\nsys.exit(1)"]
    LOOKUP{"name in\nall_variants?"}
    ERROR["print error + available names\nsys.exit(1)"]
    CHECKFLAG{"--check\nin args?"}
    CV["check_variant(all_variants[name])\nsys.exit(rc)"]
    BV["build_variant(all_variants[name])\nsys.exit(rc)"]

    ARGV --> NAMES --> EMPTY
    EMPTY -- ja --> LISTALL
    EMPTY -- nein --> LOOKUP
    LOOKUP -- nein --> ERROR
    LOOKUP -- ja --> CHECKFLAG
    CHECKFLAG -- ja --> CV
    CHECKFLAG -- nein --> BV
```

`--clean` wird in `build_one.py` nicht geparst — es wird direkt aus `sys.argv` innerhalb von `build_variant()` in `common.py` gelesen.

---

## 7. Umgebung und Voraussetzungen

| Anforderung | Details |
|-------------|---------|
| Python | 3.x (wird als `sys.executable` aufgerufen) |
| ESP-IDF | v5.4.3, in der Shell aktiviert (`IDF_PATH` muss gesetzt sein, oder der Standard-Pfad unter Windows muss existieren) |
| CMake | In ESP-IDF enthalten |
| Ninja / Make | In ESP-IDF enthalten |
| `--jobs=N` | Optional; wird über `CMAKE_BUILD_PARALLEL_LEVEL` an den zugrunde liegenden cmake-Build weitergegeben |

Setzen Sie `IDF_PATH`, um den Standard-Installationspfad zu überschreiben:

```bash
export IDF_PATH=/path/to/esp-idf
python build_one.py 4mb_wifi_fluidnc
```

---

## 8. Verwendung

```bash
# Navigate to the board's build_scripts directory
cd boards/esp32_3248s035r/build_scripts

# List all available variants
python build_one.py

# Build a specific variant
python build_one.py 4mb_wifi_fluidnc
python build_one.py 4mb_serial_grbl
python build_one.py 4mb_serial_fluidnc
python build_one.py 4mb_wifi_grblhal

# Build the factory variant
python build_one.py factory_4mb

# Validate cmake configuration only (no compilation)
python build_one.py 4mb_wifi_grblhal --check

# Clean build artifacts and installer output, then exit (no rebuild)
python build_one.py 4mb_wifi_fluidnc --clean

# Build with parallel jobs (forwarded to cmake via CMAKE_BUILD_PARALLEL_LEVEL)
python build_one.py 4mb_serial_fluidnc --jobs=8

# Development build (skips -D PROD_BUILD=ON)
python build_one.py 4mb_wifi_fluidnc --dev
```

Exit-Codes: `0` = Erfolg, ungleich null = Fehler (wird direkt von `build_variant` / `check_variant` weitergegeben).

---

## 9. Hinzufügen einer neuen Variante

1. Öffnen Sie `boards/esp32_3248s035r/build_scripts/variants.py`.
2. Rufen Sie `make_variant_args()` mit den gewünschten Flags auf und fügen Sie den Eintrag zu `VARIANTS` hinzu:

    ```python
    "4mb_bt_ble_grblhal": {
        "name": "4mb_bt_ble_grblhal",
        "cmake": make_variant_args(
            "ESP32_3248S035R=ON",
            "MEMORY_4_MB=ON",
            "TARGET_FW_GRBLHAL=ON",
            "SERIAL_SERVICE=ON",
            "BT_SERVICE=ON",
            "BT_BLE_SERVICE=ON",
            "TFT_UI_SERVICE=ON",
            "TFT_TOUCH_SERVICE=ON",
            "SD_CARD_SERVICE=ON",
            "UPDATE_SERVICE=ON",
            "FACTORY_SERVICE=ON",
        ),
        "cwd": REPO_ROOT,
        "build_dir": os.path.join(BUILD_BASE, "esp32_3248s035r_4mb_bt_ble_grblhal"),
    },
    ```

3. cmake-Konfiguration validieren: `python build_one.py 4mb_bt_ble_grblhal --check`
4. Build: `python build_one.py 4mb_bt_ble_grblhal`

> ⚠️ **Bluetooth + WiFi gegenseitiger Ausschluss:** Dieses Board hat keinen PSRAM. `cmake/sanity_check.cmake` lehnt Kombinationen von `BT_SERVICE` und `WIFI_SERVICE` ab.

---

## 10. Abhängigkeiten zwischen Modulen

```mermaid
graph TD
    THIS["esp32_3248s035r_build_scripts"]

    FACTORY["esp32_3248s035r_factory<br/>Factory-App - bootloader_4MB.bin,<br/>partitions_4mb.bin, factory_4MB.bin"]

    BSP["esp32_3248s035r_bsp<br/>board_init, LVGL, XPT2046-Kalibrierung,<br/>control_events - in die Firmware kompiliert"]

    TOOLS["tools_build_scripts<br/>generate_resources.py<br/>package_user_resources_kit.py<br/>build_mgr.py (ruft build_one.py auf)"]

    IDF["ESP-IDF v5.4.3<br/>idf.py"]

    FLASH["tools/flash_scripts/flash_mgr.py<br/>Erzeugung der Flash-Map"]

    SANITY["cmake/sanity_check.cmake<br/>erzwingt den Ausschluss von BT/WiFi,<br/>SOCKET_CLIENT vs WebUI"]

    THIS -->|"copy_factory_artifacts()\nwird automatisch ausgelöst, wenn Artefakte fehlen"| FACTORY
    THIS -->|"idf.py kompiliert das BSP als Komponente"| BSP
    THIS -->|"subprocess: generate_resources.py\nsubprocess: package_user_resources_kit.py"| TOOLS
    THIS -->|"subprocess: idf.py build / reconfigure"| IDF
    THIS -->|"subprocess: flash_mgr.py --generate"| FLASH
    IDF -->|"wird bei der Konfiguration ausgewertet"| SANITY
```

| Abhängigkeit | Richtung | Art |
|------------|-----------|--------|
| `esp32_3248s035r_factory` | Build-Zeit | `copy_factory_artifacts()` kopiert dessen Ausgabe; baut es automatisch, falls es fehlt |
| `esp32_3248s035r_bsp` | Build-Zeit | Von `idf.py` als ESP-IDF-Komponente der Haupt-Firmware kompiliert |
| `tools_build_scripts` (generate_resources) | Subprozess zur Laufzeit | Erzeugt `ui_resources_*.bin` und `esp3d_ui_offsets.h`, bevor `idf.py` ausgeführt wird |
| `tools_build_scripts` (package_user_resources_kit) | Subprozess zur Laufzeit | Stellt das eigenständige UI-Anpassungs-Kit für Endbenutzer zusammen |
| `tools_build_scripts` (build_mgr) | Aufrufer | Ruft `build_one.py` als Subprozess für Batch-Builds über mehrere Boards auf |
| `tools/flash_scripts/flash_mgr.py` | Subprozess zur Laufzeit | Erzeugt die Flash-Map-JSON der Variante für den Web-Installer |
| `cmake/sanity_check.cmake` | Build-Zeit | Erzwingt die Exklusivität der Transportschicht (BT vs. WiFi, SOCKET_CLIENT vs. WebUI/WS) |
