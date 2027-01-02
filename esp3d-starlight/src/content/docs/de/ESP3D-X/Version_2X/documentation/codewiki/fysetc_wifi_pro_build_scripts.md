---
title: "FYSETC WiFi Pro — Build-Skripte"
---

# FYSETC WiFi Pro — Build-Skripte

## Einführung

Das Modul `fysetc_wifi_pro_build_scripts` enthält die Python-basierte Build-Automatisierung für das Board **FYSETC WiFi Pro**. Es folgt dem gleichen Drei-Datei-Muster, das alle anderen Boards des Projekts verwenden (`build_one.py` / `common.py` / `variants.py`), spiegelt aber die besondere Identität des Boards wider: eine **headless WiFi- und SD-Brücke** ohne Bildschirm, ohne Touch, ohne Bluetooth und ohne direkte CNC-Firmware-Verbindung.

Anders als Boards im Handbediengerät-Stil wie `pibot_pendant_v1_0` oder das Großbild-Board `esp32s3_8048s070c` hat der FYSETC WiFi Pro **keine Factory-Anwendung** und **keine UI-Schicht**. Seine einzige Firmware-Variante stellt die eingebettete WebUI über WiFi bereit, damit der Browser eines Host-Rechners den CNC-Controller über die serielle Verbindung des Handbediengeräts erreichen kann.

---

## Board-Identität

| Eigenschaft | Wert |
|---|---|
| SoC | ESP32 (Xtensa LX6, Dual-Core) |
| Flash | 4 MB |
| PSRAM | Nicht vorhanden |
| Bildschirm / Touch | Nicht vorhanden (headless) |
| IDF-Ziel | `esp32` |
| CNC-Transport | Seriell (UART) → CNC-Controller |
| WiFi-Rolle | Remote (WebUI + WebDAV + mDNS + SSDP) |
| Bluetooth | Nicht verwendet (WiFi und BT schließen sich auf diesem Board gegenseitig aus) |
| Factory-App | Nicht vorhanden |

> **Kontext zur Architektur:** Zum Modell WiFi-Rolle vs. CNC-Transport und zu den Speicherbeschränkungen finden Sie die projektweiten Hinweise in `CLAUDE.md` und `docs/guides/esp32_memory_constraints.md`.

---

## Modulstruktur

```
boards/fysetc_wifi_pro/build_scripts/
├── build_one.py   ← CLI entry point: build or check a single named variant
├── common.py      ← Shared helpers: idf.py orchestration, paths, flash-map generation
└── variants.py    ← Variant matrix: CMake flag sets and build directories
```

```mermaid
graph TD
    CLI["build_one.py\n(CLI-Einstiegspunkt)"]
    CMN["common.py\n(Build-Orchestrierung)"]
    VAR["variants.py\n(Variantendefinitionen)"]
    IDF["idf.py\n(ESP-IDF-Buildtool)"]
    FM["tools/flash_scripts/flash_mgr.py\n(Generator der Flash-Map)"]
    OUT["build/fysetc_4mb_wifi_generic/\n(Build-Artefakte)"]
    INST["installer/FYSETC_WIFI_PRO_4MB_wifi_generic/\n(flashbare Binärdateien + JSON-Map)"]

    CLI -->|"importiert VARIANTS, FACTORY_VARIANTS"| VAR
    CLI -->|"ruft build_variant / check_variant auf"| CMN
    CMN -->|"subprocess: idf.py build / reconfigure / size"| IDF
    CMN -->|"subprocess: --generate"| FM
    IDF --> OUT
    FM --> INST
```

---

## Komponentenreferenz

### `build_one.py` — CLI-Einstiegspunkt

**Exportiertes Symbol:** `main()`

`main()` ist der Einstiegspunkt des Skripts. Es:

1. Führt `FACTORY_VARIANTS` und `VARIANTS` zu einem einzigen Lookup-Dictionary zusammen.
2. Liest das erste positionale Argument ohne Flag als Variantenname.
3. Beendet mit einer Hilfeangabe (Auflistung aller Variantennamen), wenn kein Name angegeben wird.
4. Ruft `check_variant` auf, wenn `--check` übergeben wurde, andernfalls `build_variant`.

Das Flag `--clean` wird hier nicht geparst — es wird transparent über `sys.argv` an `build_variant` weitergeleitet, wo `common.py` es direkt prüft.

```
python build_one.py <variant_name> [--clean] [--check]
```

| Flag | Wirkung |
|---|---|
| *(keine)* | Vollständiger inkrementeller Build |
| `--clean` | Build-Verzeichnis und Installer-Verzeichnis löschen, dann beenden |
| `--check` | Nur CMake-Rekonfiguration (überprüft die Konfiguration, keine Kompilierung) |

---

### `common.py` — Build-Orchestrierung

**Exportierte Symbole:** `build_variant(config)`, `check_variant(config)`

Diese Datei enthält die gesamte Logik, die unabhängig davon ist, welche konkrete Variante gebaut wird. Ihr interner Aufrufgraph ist:

```mermaid
graph TD
    BV["build_variant(config)"]
    CV["check_variant(config)"]
    RCB["run_cmake_build(cmake_args, cwd, build_dir)"]
    RCC["run_cmake_check(cmake_args, cwd, build_dir)"]
    ECD["_ensure_clean_build_dir(build_dir)"]
    EI["ensure_idf_py()"]
    SR["_show_size_report(build_dir, cwd)"]
    GFM["generate_flash_map(config)"]
    CBD["clean_build_dir(build_dir)"]

    BV -->|"--clean"| CBD
    BV --> RCB
    BV --> SR
    BV --> GFM
    CV --> RCC
    RCB --> EI
    RCB --> ECD
    RCC --> EI
    RCC --> ECD
```

#### `build_variant(config)`

Vollständige Build-Pipeline für eine Variante:

1. **Clean** (`--clean`-Flag): entfernt das Build-Verzeichnis und das Installer-Verzeichnis und kehrt danach sofort zurück.
2. **CMake-Build** (`run_cmake_build`): ruft `idf.py -B <build_dir> <cmake_args> -D PROD_BUILD=ON build` auf.
3. **Größenbericht**: führt `idf.py size` aus, um eine Zusammenfassung der Speichernutzung auszugeben.
4. **Flash-Map**: ruft `generate_flash_map` auf, um `installer/<config>/<config>.json` mittels `flash_mgr.py` zu (re)schreiben.

#### `check_variant(config)`

Leichte Konfigurationsprüfung — führt `idf.py reconfigure` aus (nur CMake, keine C-Kompilierung). Nützlich für CI-Vorprüfungen oder um zu prüfen, ob eine Kombination von CMake-Flags konsistent ist, ohne auf einen vollständigen Build zu warten.

#### IDF-Ziel-Sicherung

Jedes Build-Verzeichnis enthält eine Marker-Datei `.idf_target`. Vor jedem Build oder jeder Prüfung liest `_ensure_clean_build_dir` den Marker. Weicht das zwischengespeicherte Ziel von `EXPECTED_IDF_TARGET` (`"esp32"`) ab, wird das gesamte Build-Verzeichnis gelöscht, um eine Vermischung zwischen verschiedenen Zielen zu vermeiden.

#### `PROD_BUILD`-Flag

Sofern `--dev` nicht in `sys.argv` enthalten ist, wird `-D PROD_BUILD=ON` automatisch an jeden Build- oder Prüfauftrag angehängt. Dies aktiviert CMake-Pfade, die nur für die Produktion bestimmt sind (z. B. Entfernen von Debug-Symbolen, Einfrieren der Log-Level).

#### Parallele Builds

`common.py` erkennt ein `--jobs=N`-Argument, das von [`tools_build_scripts`](tools_build_scripts.md) (`build_mgr.py`) weitergeleitet wird. Da `idf.py` keinen CLI-Flag `-j` hat, wird die Parallelität über `CMAKE_BUILD_PARALLEL_LEVEL` in der Umgebung des Subprozesses angewendet.

#### `build_config_name(cmake_args)`

Leitet den kanonischen Konfigurations-String aus den CMake-Flags ab, in Entsprechung zu der `BUILD_CONFIG_NAME`-Variable, die von `cmake/postbuild.cmake` erzeugt wird. Für dieses Board ist das Ergebnis immer:

```
FYSETC_WIFI_PRO_4MB_wifi_generic
```

Dieser String wird als Name des Unterverzeichnisses für den Installer verwendet.

#### `generate_flash_map(config)`

Nach einem erfolgreichen Build ruft diese Funktion `tools/flash_scripts/flash_mgr.py --variant-dir <installer_dir> --generate` auf (optional mit `--flash-params boards/fysetc_wifi_pro/flash_params.json`, falls diese Datei existiert), um ein JSON-Flash-Layout zu erzeugen, das vom webbasierten Flash-Tool verwendet wird.

---

### `variants.py` — Variantendefinitionen

**Exportierte Symbole:** `make_variant_args(*on_flags)`, `VARIANTS`, `FACTORY_VARIANTS`

#### `make_variant_args(*on_flags)`

Implementiert das *all-OFF-Baseline*-Muster, das in diesem Projekt von jedem Board geteilt wird:

1. Alle bekannten CMake-Optionen in `ROOT_CMAKE_OPTIONS` werden als `-D OPTION=OFF` übergeben.
2. Jedes Flag in `*on_flags` wird anschließend als `-D FLAG` angehängt (der Aufrufer liefert das Suffix `=ON`).

Dadurch wird sichergestellt, dass ein Boardwechsel niemals veraltete `ON`-Werte aus einer vorherigen Konfiguration im CMake-Cache zurücklässt, da jede Option explizit zurückgesetzt wird.

```mermaid
flowchart LR
    RC["ROOT_CMAKE_OPTIONS\n(vollständige Liste der Optionen)"]
    DEF["DEFAULT_OFF_CMAKE_ARGS\n[-D OPT=OFF, ...]"]
    MVA["make_variant_args(\n  'FYSETC_WIFI_PRO=ON',\n  'MEMORY_4_MB=ON', ...)"]
    OUT["Finale CMake-Argumentliste\n[-D ALL=OFF ... -D FYSETC_WIFI_PRO=ON ...]"]

    RC --> DEF
    DEF -->|"Basis"| MVA
    MVA --> OUT
```

#### `VARIANTS`

Das Board stellt **eine Firmware-Variante** bereit:

| Schlüssel | `4mb_wifi_generic` |
|---|---|
| Board | `FYSETC_WIFI_PRO=ON` |
| Speicher | `MEMORY_4_MB=ON` |
| CNC-Ziel | `TARGET_FW_NONE=ON` |
| CNC-Transport | `SERIAL_SERVICE=ON` |
| Netzwerk | `WIFI_SERVICE=ON` |
| Discovery | `MDNS_SERVICE=ON`, `SSDP_SERVICE=ON` |
| Zeit | `TIME_SERVICE=ON` |
| Web | `WEB_SERVICES=ON`, `WEBUI_SERVER=ON`, `WEBDAV_SERVICES=ON` |
| Datenspeicher | `SD_CARD_SERVICE=ON`, `SD_SHARED_SERVICE=ON` |
| Wartung | `UPDATE_SERVICE=ON` |
| Build-Verzeichnis | `<REPO_ROOT>/build/fysetc_4mb_wifi_generic/` |
| Arbeitsverzeichnis | `REPO_ROOT` (Haupt-Firmware-Projekt) |

**Bemerkenswerte Auslassungen** (alle explizit `OFF`):

| Kategorie | Deaktivierte Optionen |
|---|---|
| Benutzeroberfläche | `TFT_UI_SERVICE`, `TFT_TOUCH_SERVICE` |
| Bluetooth | `BT_SERVICE` |
| Erweiterte serielle Schnittstelle | `UART_EXT_SERVICE`, `USB_SERIAL_SERVICE` |
| Socket | `SOCKET_CLIENT_SERVICE`, `SOCKET_SERVER_SERVICE` |
| WebSocket | `WS_SERVER_SERVICE`, `WS_CLIENT_SERVICE` |
| Skripting | `LUA_INTERPRETER_SERVICE` |
| Benachrichtigungen | `NOTIFICATIONS_SERVICE` |
| Authentifizierung | `ESP3D_AUTHENTICATION` |
| Kamera | `CAMERA_SERVICE` |
| HTTPS | `HTTPS_SERVICE` |

#### `FACTORY_VARIANTS`

Leeres Dict `{}`. Das FYSETC WiFi Pro hat **keine Factory-Anwendung** — es gibt keine Bootloader-Anpassung, kein Recovery-Menü und keine Vorserien-Testfirmware für dieses Board. Zum Vergleich: [`pibot_pendant_v1_0_build_scripts`](pibot_pendant_v1_0_build_scripts.md) oder [`esp32s3_8048s070c_build_scripts`](esp32s3_8048s070c_build_scripts.md), die beide eine vollständige Factory-App neben ihrer Haupt-Firmware mitbringen.

---

## Kompletter Build-Ablauf

```mermaid
sequenceDiagram
    participant Dev as Entwickler
    participant B1 as build_one.py
    participant CM as common.py
    participant VR as variants.py
    participant IDF as idf.py (ESP-IDF)
    participant FM as flash_mgr.py

    Dev->>B1: python build_one.py 4mb_wifi_generic [--clean|--check]
    B1->>VR: VARIANTS["4mb_wifi_generic"] nachschlagen
    VR-->>B1: config {name, cmake, cwd, build_dir}

    alt --check
        B1->>CM: check_variant(config)
        CM->>IDF: idf.py reconfigure (nur CMake)
        IDF-->>CM: Exit-Code
        CM-->>Dev: OK / FAILED
    else --clean
        B1->>CM: build_variant(config) mit --clean
        CM->>CM: clean_build_dir(build_dir)
        CM-->>Dev: fertig
    else normaler Build
        B1->>CM: build_variant(config)
        CM->>CM: _ensure_clean_build_dir (IDF_TARGET-Prüfung)
        CM->>IDF: idf.py -B build_dir <cmake_args> -D PROD_BUILD=ON build
        IDF-->>CM: Exit-Code
        CM->>IDF: idf.py size (Speicherbericht)
        CM->>FM: flash_mgr.py --variant-dir installer/... --generate
        FM-->>CM: JSON-Flash-Map geschrieben
        CM-->>Dev: OK / FAILED
    end
```

---

## Pfade und Umgebung

| Symbol | Wert |
|---|---|
| `SCRIPT_DIR` | `boards/fysetc_wifi_pro/build_scripts/` |
| `BOARD_ROOT` | `boards/fysetc_wifi_pro/` |
| `REPO_ROOT` | Projektstammverzeichnis (zwei Ebenen oberhalb von `build_scripts/`) |
| `BUILD_BASE` | `<REPO_ROOT>/build/` |
| Build-Verzeichnis | `<REPO_ROOT>/build/fysetc_4mb_wifi_generic/` |
| Installer-Verzeichnis | `<REPO_ROOT>/installer/FYSETC_WIFI_PRO_4MB_wifi_generic/` |
| `IDF_PATH` | Umgebungsvariable `$IDF_PATH` (greift im Fehlerfall auf `C:\Users\luc\esp\v5.4.3\esp-idf` zurück) |
| `IDF_TARGET` | `esp32` (fest codiert; erzwungen über die `.idf_target`-Markierung) |

---

## Aktivierter Funktionsumfang

Das folgende Diagramm zeigt, welche Firmware-Subsysteme in der Variante `4mb_wifi_generic` aktiv sind und wie sie mit den Modulen der breiteren Architektur zusammenhängen:

```mermaid
graph TB
    subgraph "FYSETC WiFi Pro Firmware (4mb_wifi_generic)"
        SER["Serieller Client\n(SERIAL_SERVICE)"]
        WIFI["WiFi-Stack\n(WIFI_SERVICE)"]
        SD["SD-Karte\n(SD_CARD_SERVICE\nSD_SHARED_SERVICE)"]
        WEB["Webdienste\n(WEB_SERVICES)"]
        WUI["WebUI-Server\n(WEBUI_SERVER)"]
        WDA["WebDAV\n(WEBDAV_SERVICES)"]
        MDNS["mDNS\n(MDNS_SERVICE)"]
        SSDP["SSDP\n(SSDP_SERVICE)"]
        TIME["Zeitdienst\n(TIME_SERVICE)"]
        UPD["Update-Dienst\n(UPDATE_SERVICE)"]
        TARGET["TARGET_FW_NONE\n(generischer CNC-Host)"]
    end

    subgraph "Deaktiviert - Board ohne Benutzeroberfläche"
        direction LR
        D1["TFT_UI / Touch"]
        D2["BT / BLE"]
        D3["Socket-Client/Server"]
        D4["WebSocket-Server/Client"]
        D5["Lua / Kamera / HTTPS"]
        D6["Benachrichtigungen / Authentifizierung"]
    end

    SER -->|"UART ↔ CNC-Controller"| TARGET
    WIFI --> WEB
    WEB --> WUI
    WEB --> WDA
    WEB --> MDNS
    WEB --> SSDP
    WIFI --> TIME
    SD --> WDA
    SD --> UPD
```

---

## Build-Änderungen von a14

- Der Name des Installer-Verzeichnisses stammt aus CMake (`cmake/build_config_name.cmake`, das die Logstufe `_LOG_<LEVEL>` anhängt): `installer_config_name(cmake_args, build_dir)` liest `<build_dir>/build_config_name.txt` und greift vor jeder Konfiguration auf `build_config_name()` zurück.
- Dieses Board hat keinen Bildschirm: kein `ui_resources`, kein `--build-name`.

---

## Wie sich dieses Modul in das umfassendere Build-System einfügt

Die board-spezifischen `build_scripts/`-Module sind die **Blattknoten** der Build-System-Hierarchie. Der Orchestrator auf oberster Ebene ist [`tools_build_scripts`](tools_build_scripts.md) (`build_mgr.py`), der alle Board-Build-Skripte erkennt und parallele Multi-Board-Builds steuert. Die `build_one.py` jedes Boards kann auch unabhängig davon für Entwicklungs-Builds einzelner Varianten aufgerufen werden.

```mermaid
graph TD
    BM["tools/build_scripts/build_mgr.py\n(Orchestrator auf oberster Ebene)"]
    BO["boards/fysetc_wifi_pro/build_scripts/build_one.py\n(dieses Modul)"]
    CM["common.py"]
    VR["variants.py"]
    BSP["fysetc_wifi_pro_bsp\n(board_init.c)"]
    MAIN["Haupt-Firmware\n(main/main.cpp → ESP3DX::begin())"]

    BM -->|"subprocess / import"| BO
    BO --> CM
    BO --> VR
    CM -->|"idf.py build"| MAIN
    MAIN -->|"#include board BSP"| BSP
```

### Verwandte Module

| Modul | Beziehung |
|---|---|
| [`fysetc_wifi_pro_bsp`](fysetc_wifi_pro_bsp.md) | Begleitendes BSP (`board_init.c`); in die Firmware kompiliert, die durch diese Skripte ausgelöst wird |
| [`tools_build_scripts`](tools_build_scripts.md) | Stellt `build_mgr.py` (Multi-Board-Orchestrierung) und `flash_mgr.py` (von `generate_flash_map` aufgerufen) bereit |
| [`Network_&_Web_Services`](Network_and_Web_Services.md) | WiFi-, HTTP-, WebDAV-, mDNS-, SSDP- und Time-Module, die den Großteil der kompilierten Firmware ausmachen |
| [`Communication_Transports`](Communication_Transports.md) | `serial_client`-Transport (`SERIAL_SERVICE`), der WiFi mit der UART des CNC-Controllers verbindet |
| [`Core_Platform_&_Infrastructure`](Core_Platform_and_Infrastructure.md) | `ESP3DX`, `ESP3DSettings` und `ESP3DValues` — der Firmware-Kern, den `idf.py build` kompiliert |

---

## Entwicklerhandbuch

### Voraussetzungen

- ESP-IDF v5.4.3 installiert und die Umgebungsvariable `IDF_PATH` gesetzt.
- Python 3 in `PATH`.

### Bauen der Variante

```bash
cd boards/fysetc_wifi_pro/build_scripts

# Full incremental build
python build_one.py 4mb_wifi_generic

# Clean then rebuild
python build_one.py 4mb_wifi_generic --clean
python build_one.py 4mb_wifi_generic

# CMake config validation only (no compilation)
python build_one.py 4mb_wifi_generic --check

# List all available variants
python build_one.py
```

### Flashen

Nach einem erfolgreichen Build werden die flashfertigen Binärdateien und die JSON-Flash-Map in folgendem Verzeichnis geschrieben:

```
installer/FYSETC_WIFI_PRO_4MB_wifi_generic/
```

Verwenden Sie `tools/flash_scripts/flash_mgr.py` oder das webbasierte Flash-Tool, um das Gerät zu programmieren.

### Hinzufügen einer neuen Variante

1. `variants.py` öffnen.
2. Die neue Konfiguration durch Aufruf von `make_variant_args(...)` mit den gewünschten `ON`-Flags definieren.
3. Einen Eintrag in `VARIANTS` hinzufügen (oder in `FACTORY_VARIANTS`, wenn es sich um einen Build im Factory-Modus handelt — für dieses Board existiert derzeit keiner).
4. Einen eindeutigen `build_dir`-Pfad unter `BUILD_BASE` wählen.

```python
VARIANTS = {
    "4mb_wifi_generic": { ... },          # existing
    "4mb_wifi_grbl": {                     # new example
        "name": "4mb_wifi_grbl",
        "cmake": make_variant_args(
            "FYSETC_WIFI_PRO=ON",
            "MEMORY_4_MB=ON",
            "TARGET_FW_GRBL=ON",
            "SERIAL_SERVICE=ON",
            "WIFI_SERVICE=ON",
            "MDNS_SERVICE=ON",
            "WEB_SERVICES=ON",
            "WEBUI_SERVER=ON",
            "SD_CARD_SERVICE=ON",
            "UPDATE_SERVICE=ON",
        ),
        "cwd": REPO_ROOT,
        "build_dir": os.path.join(BUILD_BASE, "fysetc_4mb_wifi_grbl"),
    },
}
```

> **Erinnerung an die Einschränkung:** Aktivieren Sie auf diesem Board nicht gleichzeitig `BT_SERVICE` und `WIFI_SERVICE` — der ESP32 hat keinen PSRAM und kann beide Funkschichten nicht gleichzeitig betreiben. Die erzwungenen gegenseitigen Ausschlüsse finden Sie in `cmake/sanity_check.cmake`.

### Ausführung über den Build-Manager auf oberster Ebene

```bash
# From the project root — builds all boards in parallel
python tools/build_scripts/build_mgr.py --jobs=4
```

`build_mgr.py` findet `build_one.py` im `build_scripts/`-Verzeichnis jedes Boards und ruft es als Subprozess auf, sodass dieses Board automatisch einbezogen wird.
