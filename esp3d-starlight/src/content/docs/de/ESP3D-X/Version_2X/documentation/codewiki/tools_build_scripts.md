---
title: "Tools — Build Scripts"
---

# Tools — Build Scripts

## Einführung

Das Modul `tools/build_scripts/` ist die zentrale Python-Toolchain zum Erstellen, Validieren, Bestimmen der Größen und Packen der Firmware für das Pibot-CNC-Handbediengerät. Es koordiniert ESP-IDF-Builds für mehrere Boards und Varianten, stellt die Konsistenz der CMake-Konfiguration sicher, misst und meldet Binärgrößen und steuert die gesamte Pipeline zur Generierung von UI-Ressourcen, die die Flash-Partition `ui_resources` erzeugt, die von LVGL zur Laufzeit verwendet wird.

Das Modul ist dafür ausgelegt, von Entwicklern auf dem Host-Rechner ausgeführt zu werden — niemals auf dem Ziel-ESP32. Alle Skripte sind in Python 3 geschrieben und arbeiten über Subprocess-Aufrufe von `idf.py` (ESP-IDF 5.x) und der LVGL-Toolchain.

---

## Architekturübersicht

Das Modul gliedert sich in drei funktionale Schichten, die über wohldefinierte Datei- und Datenchnittstellen zusammenwirken:

```mermaid
graph TD
    subgraph Build_Management["Build-Verwaltungsebene"]
        BM[build_mgr.py\nBuild-Orchestrierung]
        VBS[validate_build_scripts.py\nAbsicherung der CMake-Optionen]
        SR[size_report.py\nMetriken pro Variante]
        ASS[aggregate_size_summary.py\nVariantenübergreifende Zusammenfassung]
    end

    subgraph UI_Resources["Pipeline für UI-Ressourcen"]
        RC[resources_config.py\nRegistry für Bilder und Schriftarten]
        GR[generate_resources.py\nRessourcengenerator für den Firmware-Build]
        GUR[generate_user_resources.py\nGenerator für SD-Karten-Überschreibungen]
        GSR[generate_single_resource.py\nPatchdatei für eine einzelne Ressource]
        BUM[build_ui_resources_from_manifest.py\nEigenständiger, manifestgesteuerter Builder]
        PUK[package_user_resources_kit.py\nErstellung des weitergebaren Kits]
    end

    subgraph Utilities["Hilfsskripte"]
        GDS[gen_dlc32_split_sdkconfig.py\nsdkconfig-Splitter]
        GOI[gen_ota_initial.py\nOTA-Daten-Generator]
        PLV[png_to_lvgl_c.py\nPNG-zu-LVGL-.c-Konverter]
    end

    BM -->|Vorprüfung| VBS
    BM -->|build_one.py pro Board| BoardScripts[Board build_scripts/]
    BM -->|nach dem Build| SR
    SR -->|Metriken| ASS
    BM -->|Trigger| GR
    GR -->|liest| RC
    GR -->|erzeugt| Manifest[ui_resources_manifest_*.json]
    GR -->|erzeugt| BIN[ui_resources_*.bin]
    GR -->|erzeugt| Headers[esp3d_ui_offsets.h\nesp3d_theme_palettes.h\nesp3d_lang_packs.h]
    Manifest -->|verwendet von| BUM
    Manifest -->|verwendet von| GSR
    Manifest -->|verwendet von| PUK
    GUR -->|liest| RC
    GUR -->|liest| UserOverrides[Benutzer-Override-Dateien]
    GUR -->|erzeugt| SDBin[ui_resources.bin\nSD-Karten-Stammverzeichnis]
    PUK -->|Bundles| Kit[ui_resources_kit/\ndefaults/ + Skripte + README]
    PLV -->|verpackt ein| LVGL[LVGLImage.py]
    GR -->|verpackt ein| LVGL
```

### Wichtige Datenflüsse

```mermaid
flowchart LR
    VPY[variants.py\npro Board] -->|erkennen| BM[build_mgr.py]
    BM -->|build_one.py-Variante| ESP[idf.py build\nESP-IDF]
    ESP -->|ELF + Map| SR[size_report.py]
    SR -->|size_report.txt| INST[installer/variant/]
    INST -->|aggregiert| SUM[installer/size_summary.txt]

    RC[resources_config.py] --> GR[generate_resources.py]
    PNG[resources/res/*.png] --> GR
    FC[resources/fonts/res/*.c] --> GR
    GR --> BIN[ui_resources_*.bin\nflashen]
    GR --> MAN[Manifest-JSON]
    GR --> HDR[C-Header\nFirmware-Quellcode]
    MAN --> PUK[package_user_resources_kit.py]
    PUK --> KIT[ui_resources_kit/\nZIP für Endbenutzer]
```

---

## Untermodule

### 1. Build-Verwaltung

Skripte zur Orchestrierung der Builds und zur Durchsetzung der Qualitätsregeln.

| Skript | Aufgabe |
|---|---|
| `build_mgr.py` | Einstiegspunkt auf oberster Ebene. Findet alle Board/Variante-Paare in `boards/*/build_scripts/variants.py`, bietet einen interaktiven und einen CLI-Modus, delegiert die Builds an das `build_one.py` des jeweiligen Boards und sammelt Größenmetriken. |
| `validate_build_scripts.py` | Wird automatisch vor jedem Build ausgeführt. Prüft per Quervergleich, dass alle in den Board-Build-Skripten verwendeten CMake-Optionen in `CMakeLists.txt` existieren und dass `ROOT_CMAKE_OPTIONS` jede dort deklarierte Option enthält. |
| `size_report.py` | Ruft nach jedem erfolgreichen Build `idf.py size --format json` auf, parst das JSON (mit Fallback auf Klartext) und schreibt pro Variante eine für Menschen lesbare `size_report.txt` unter `installer/`. |
| `aggregate_size_summary.py` | Durchläuft nach einem vollständigen Lauf alle `installer/<variant>/size_report.txt`-Dateien und erzeugt eine ausgerichtete Tabelle `installer/size_summary.txt`, die DRAM/IRAM/Flash über alle Varianten vergleicht. |

→ Vollständige Details siehe **[tools_build_scripts_build_management.md](tools_build_scripts_build_management.md)**.

---

### 2. Pipeline für UI-Ressourcen

Skripte, die die Flash-Partition `ui_resources` erstellen, anpassen und verteilen. Diese Partition speichert Bilder im LVGL-Format, serialisierte Schriftarten-Blobs, Design-Paletten-Daten und Sprachpakete — sie werden zur Laufzeit direkt vom Flash geladen, ohne dass LVGL sie als C-Arrays einbinden muss.

| Skript | Aufgabe |
|---|---|
| `resources_config.py` | Einzige Quelle der Wahrheit: deklariert jeden `ImageConfig`- und `FontConfig`-Eintrag mit seiner Quelldatei, seinem LVGL-Farbformat und seinem Varianten-Gruppenfilter (`shared`, `cnc`, `fluidnc`, `wifi`, `bt`, …). |
| `generate_resources.py` | Der Generator für die Firmware-Erstellung. Wandelt PNG-Dateien mit `LVGLImage.py` um, serialisiert Schriftarten-`.c`-Dateien zu Blobs, baut die Binärpartition mit ESP3-Header + Verzeichnis + Daten zusammen und erzeugt drei C-Header. Erstellt außerdem ein JSON-Manifest für nachgelagerte Werkzeuge. |
| `generate_user_resources.py` | Auf den Benutzer ausgerichteter Generator für SD-Karten-Updates. Erstellt eine vollständige `ui_resources.bin` mit benutzerdefinierten PNG-Dateien/Schriftarten aus einem `--overrides`-Ordner, der über die Standardwerte des Repositorys gelegt wird. Die Ausgabe heißt immer `ui_resources.bin`, damit der Firmware-Update-Dienst sie erkennt. |
| `generate_single_resource.py` | Erzeugt eine Patch-Datei für eine einzelne Ressource auf der SD-Karte (`.bin` für Bilder, `.fnt` für Schriftarten). Der Update-Pfad `/esp3dres/` der Firmware prüft die Datei, schreibt sie direkt und benennt sie in `.ok` oder `.bad` um. |
| `build_ui_resources_from_manifest.py` | Vom Repository unabhängiger, eigenständiger Erzeuger. Benötigt nur ein Manifest-JSON + einen Ordner mit Standardwerten (+ optionalen Overrides-Ordner) — keine `resources_config.py` nötig. Gedacht für Endbenutzer, die ein Kit erhalten haben. |
| `package_user_resources_kit.py` | Stellt ein eigenständiges, weitergebbares Kit zusammen: das Manifest, flache Kopien aller Standard-Ressourcen, eigenständige Erzeuger-Skripte, Konverter und eine README aus `docs/user documentation/`. |

→ Vollständige Details siehe **[tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)**.

---

### 3. Hilfs-Skripte

Eigenständige Hilfsprogramme für bestimmte einmalige Build-Aufgaben.

| Skript | Aufgabe |
|---|---|
| `gen_dlc32_split_sdkconfig.py` | Wandelt die gemeinsamen Basis-Konfigurationen `sdkconfig.8mb.bt` / `.wifi` des DLC32 MAX LCD in drei transportspezifische Varianten um (`bt_serial`, `bt_ble`, `serial`), indem Bluetooth-Substacks und Wi-Fi per regex-basierter Schlüssel-Manipulation aktiviert bzw. deaktiviert werden. |
| `gen_ota_initial.py` | Erzeugt die 8-KB-Datei `ota_data_initial.bin`, die dem ESP-IDF-Bootloader mitteilt, beim ersten Einschalten die Partition `ota_0` (app0) zu starten, mit gültigem CRC32 in `esp_ota_select_entry_t`. |
| `png_to_lvgl_c.py` | Wandelt eine oder mehrere PNG-Dateien in LVGL-v9-`.c`-Bildquellen um (nicht den Pfad der `ui_resources`-Partition — den statisch kompilierten Icon-Satz unter `main/display/cnc/<fw>/<resolution>/images/`). Unterstützt die stapelweise Neugenerierung für eine neue Bildschirmauflösung mit optionaler Skalierung. |

→ Vollständige Details siehe **[tools_build_scripts_utilities.md](tools_build_scripts_utilities.md)**.

---

## Binärformat der Partition

Alle Ressourcengeneratoren (`generate_resources.py`, `generate_user_resources.py`, `build_ui_resources_from_manifest.py`) erzeugen eine Binärdatei mit identischem Layout, damit die `esp3d_resources_init()` der Firmware jede von ihnen akzeptiert:

```
Offset  Size   Content
------  -----  -------
0       4      Magic: 'ESP3'
4       12     Variant key (ASCII, NUL-padded): e.g. 'wifi_grblhal\0'
16      2      num_images  (uint16_t LE)
18      2      num_fonts   (uint16_t LE, includes palettes + lang slots)
20      4      data_section_offset (uint32_t LE)
24      N×20   Image directory entries (id, cf, flags, w, h, stride, reserved, offset, size)
...     M×16   Font directory entries (id, reserved, offset, size, slot_size)
...     pad    Alignment to 4 bytes
[dso]   ...    Image pixel blobs (4-byte aligned, tightly packed)
...     ...    Font blobs (equal padded slots)
...     ...    Language pack slots (LANG_SLOT_SIZE each, 3 total)
...     ...    Theme palette slots (PALETTE_BLOB_SIZE + THEME_NAME_SIZE each)
```

Ressourcen werden zur Laufzeit **über eine 16-Bit-djb2-ID** (aus dem Ressourcen-Namen gehasht) aufgelöst und nicht über einen Byte-Offset — dadurch bleibt das Layout auch dann upgrade-sicher, wenn sich die Größe der Assets ändert.

---

## Build-Workflow

```mermaid
sequenceDiagram
    participant Dev as Entwickler
    participant BM as build_mgr.py
    participant VBS as validate_build_scripts.py
    participant BO as build_one.py (pro Board)
    participant IDF as idf.py (ESP-IDF)
    participant SR as size_report.py
    participant GR as generate_resources.py
    participant ASS as aggregate_size_summary.py

    Dev->>BM: python build_mgr.py --build_all
    BM->>VBS: Validierung ausführen
    VBS-->>BM: Erfolg / Fehlschlag
    loop Für jedes Board/jede Variante
        BM->>BO: python build_one.py variant
        BO->>IDF: idf.py build (cmake + ninja)
        IDF-->>BO: Firmware-Artefakte
        BO->>GR: generate_resources.py (über postbuild)
        GR-->>BO: ui_resources_*.bin + Headerdateien
        BO-->>BM: Rückgabecode
        BM->>SR: idf.py size --format json
        SR-->>BM: Metrik-Dictionary
        BM->>BM: installer/variant/size_report.txt schreiben
    end
    BM->>ASS: alle Berichte aggregieren
    ASS-->>BM: installer/size_summary.txt
    BM-->>Dev: Zusammenfassungstabelle + Exit-Code
```

---

## Beziehung zu anderen Modulen

- **Board Support Packages**: Jedes Board unter `boards/*/build_scripts/` stellt `variants.py`, `common.py` und `build_one.py` bereit — sie werden von `build_mgr.py` verwendet und von dort orchestriert. Siehe die boardspezifische Dokumentation für die Variantendefinitionen des jeweiligen Boards.
- **UI-Framework & Ansichten**: Die von `generate_resources.py` erzeugten C-Header (`esp3d_ui_offsets.h`, `esp3d_theme_palettes.h`, `esp3d_lang_packs.h`) werden direkt in die Firmware kompiliert und von `main/display/esp3d_resources.cpp` verwendet. Siehe das Modul [UI-Framework & Ansichten](UI_Framework_and_Screens.md), um zu erfahren, wie diese Ressourcen zur Laufzeit geladen werden.
- **Speicher & Konfiguration**: Das Binärdatei der Partition `ui_resources` wird von `ESP3DUpdateService` in den Flash-Speicher geschrieben (siehe `main/modules/update/esp3d_update_service.cpp`), wenn ein Update über eine SD-Karte ausgelöst wird. Siehe das Modul [Speicher & Konfiguration](Storage_and_Configuration.md) für den Update-Service.
- **[Tools — UI Studio](tools_ui_studio.md)**: UI Studio verwendet dieselbe `resources_config.py` und dieselbe Ressourcen-Pipeline für Live-Vorschau und Export.

---

## Typische Aufrufe

```bash
# Interactive build (prompts for board, variant, action)
python tools/build_scripts/build_mgr.py

# Build all variants across all boards
python tools/build_scripts/build_mgr.py --build_all

# Build one board
python tools/build_scripts/build_mgr.py --build_board pibot_pendant_v1_0

# Build one specific variant (disambiguate with board/variant if needed)
python tools/build_scripts/build_mgr.py --build_variant 4mb_bt_fluidnc

# List all available targets
python tools/build_scripts/build_mgr.py --list

# Validate CMake options without building
python tools/build_scripts/validate_build_scripts.py

# Generate UI resources for a specific variant + board
python tools/build_scripts/generate_resources.py \
    --variant 4mb_bt_fluidnc \
    --resolution res_320_240 \
    --partition-csv boards/pibot_pendant_v1_0/partitions_4mb.csv

# Build a customized ui_resources.bin for SD-card flashing
python tools/build_scripts/generate_user_resources.py \
    --variant 4mb_bt_fluidnc \
    --resolution res_320_240 \
    --partition-csv boards/pibot_pendant_v1_0/partitions_4mb.csv \
    --overrides my_custom_icons/ \
    --out ui_resources.bin

# Generate a single-asset SD patch file
python tools/build_scripts/generate_single_resource.py image \
    --name wifi_client \
    --png my_wifi_client.png \
    --manifest build/4mb_bt_fluidnc/ui_resources_manifest_4MB_bt_fluidnc.json

# Generate OTA data initial binary
python tools/build_scripts/gen_ota_initial.py --output ota_data_initial_4MB.bin
```


## Entwurfsdokumente (Repository)

- [tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md)
- [board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md)
