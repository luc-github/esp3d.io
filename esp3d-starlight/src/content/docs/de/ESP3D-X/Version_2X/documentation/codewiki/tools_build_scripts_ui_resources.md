---
title: "tools_build_scripts_ui_resources"
---

# tools_build_scripts_ui_resources

Das Modul **UI Resources Build Scripts** ist die vollständige Toolchain, die rohe Quell-Assets (PNG-Icons, `.c`-Dateien von lv_font_conv, INI-Dateien mit den Farbpaletten der Designs, Sprachpakete als `.lng`-Dateien, die INI-Datei mit den UI-Sounddefinitionen) in die binäre Flash-Partition `ui_resources` umwandelt, die die Firmware zur Laufzeit verwendet. Sie erzeugt außerdem alle abgeleiteten Artefakte, von denen die Firmware und die Endbenutzer abhängen: C-Header mit stabilen IDs, JSON-Manifeste für nachgelagerte Werkzeuge, SD-Karten-Update-Binärdateien und eigenständige Distributions-Kits — alles ohne manuelle Offset-Verwaltung.

---

## Inhaltsverzeichnis

1. [Übersicht](#1-übersicht)
2. [Architektur](#2-architektur)
3. [Komponentenreferenz](#3-komponentenreferenz)
   - 3.1 [resources_config.py — Asset-Registry](#31-resources_configpy--asset-register)
   - 3.2 [generate_resources.py — Partition-Generator zur Build-Zeit](#32-generate_resourcespy--partitionsgenerator-zur-build-zeit)
   - 3.3 [generate_user_resources.py — Ersteller des vollständigen SD-Karten-Updates](#33-generate_user_resourcespy--builder-für-das-vollständige-sd-karten-update)
   - 3.4 [generate_single_resource.py — Patcher für einzelne Slots](#34-generate_single_resourcepy--patcher-für-einzelne-slots)
   - 3.5 [build_ui_resources_from_manifest.py — Eigenständiger Manifest-Generator](#35-build_ui_resources_from_manifestpy--eigenständiger-manifest-builder)
   - 3.6 [package_user_resources_kit.py — Kit-Packwerkzeug](#36-package_user_resources_kitpy--kit-packager)
4. [Binärformat der Partition](#4-binärformat-der-partition)
5. [System der Ressourcengruppen](#5-ressourcengruppensystem)
6. [Ressourcen-ID-System](#6-ressourcen-id-system)
7. [Board-Override-System](#7-board-override-system)
8. [Datenfluss: Build-Pipeline](#8-datenfluss-build-pipeline)
9. [Datenfluss: SD-Update-Mechanismen](#9-datenfluss-sd-update-mechanismen)
10. [Algorithmus für das Partitions-Layout](#10-algorithmus-für-das-partitions-layout)
11. [Generierte C-Header](#11-generierte-c-header)
12. [Verwendungsreferenz](#12-verwendungsreferenz)
13. [Abhängigkeiten und Beziehungen](#13-abhängigkeiten-und-beziehungen)

---

## 1. Übersicht

Die Firmware rendert ihre gesamte Benutzeroberfläche aus Assets, die in einer eigenen Flash-Partition `ui_resources` gespeichert sind — Icons, Schriftarten, Farbpaletten der Designs, Sprachpakete und die UI-Sounddefinitionen. Dieses Modul enthält alle Python-Werkzeuge, die:

- **definieren**, welche Assets existieren und welche Firmware-/Transport-Kombinationen sie einbeziehen (`resources_config.py`).
- die binäre Partition beim Kompilieren der Firmware **erbauen** (`generate_resources.py`).
- die Partition aus vom Benutzer bereitgestellten PNG-/Font-Overrides **erneuern**, ohne das Repository zu verändern (`generate_user_resources.py`, `build_ui_resources_from_manifest.py`).
- einen einzelnen Icon- oder Font-Slot **patchen**, ohne die gesamte Partition neu zu flashen (`generate_single_resource.py`).
- ein eigenständiges Endbenutzer-Kit aus den Build-Ergebnissen **packen** (`package_user_resources_kit.py`).

Die Firmware löst jede Ressource über eine stabile 16-Bit-djb2-ID auf, die im eigenen binären Verzeichnis der Partition nachgeschlagen wird — keine fest einkompilierten Offsets — daher können sich die Partitions-Layouts zwischen Builds ändern, ohne dass die Firmware neu kompiliert werden muss.

> **Siehe auch:**
> - [Entwicklungsreferenz zu UI-Resources](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) — Details zum Binärformat, `esp3d_resources.h/.cpp` API, Partitionstabellen.
> - [Leitfaden für UI-Resources](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md) — Schritt-für-Schritt-Workflows zum Ändern von Icons/Schriftarten, Neugenerieren und Flashen.
> - [Referenz zu den Farbpaletten der Designs](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) — die 26 semantischen Farb-Tokens und ihre Rollen.
> - [Build-Management-Skripte](tools_build_scripts_build_management.md) — `build_mgr.py`, das dieses Modul steuert.

---

## 2. Architektur

```mermaid
graph TD
    RC["resources_config.py\n(Ressourcen-Verzeichnis)"]
    GR["generate_resources.py\n(Generator zur Build-Zeit)"]
    GUR["generate_user_resources.py\n(Erzeuger für das vollständige SD-Update)"]
    GSR["generate_single_resource.py\n(Patcher für einen einzelnen Slot)"]
    MAN["build_ui_resources_from_manifest.py\n(Eigenständiger Manifest-Erzeuger)"]
    PKG["package_user_resources_kit.py\n(Kit-Packwerkzeug)"]

    RC -->|"IMAGES / FONTS / active_groups()"| GR
    RC -->|"IMAGES / FONTS / active_groups()"| GUR

    GR -->|"ui_resources_manifest_*.json"| MAN
    GR -->|"ui_resources_manifest_*.json"| GSR
    GR -->|"ui_resources_manifest_*.json"| PKG
    GR -->|"esp3d_ui_offsets.h\nesp3d_theme_palettes.h\nesp3d_lang_packs.h\nesp3d_sound_defaults.h"| FW["Firmware\n(main/display/)"]
    GR -->|"ui_resources_*.bin"| FLASH["Flash partition\n(ui_resources)"]

    GUR -->|"ui_resources.bin"| SD["SD card root\n(full update)"]
    GSR -->|"*.bin / *.fnt"| SDRES["SD card /esp3dres/\n(slot patch)"]
    MAN -->|"ui_resources.bin"| SD

    PKG -->|"defaults/ + scripts"| KIT["Weitergabe-Kit-Ordner"]

    subgraph Deps["Gemeinsame Hilfsmodule (gleiches Verzeichnis)"]
        LFP["lv_font_c_parser.py"]
        FB["font_blob.py"]
        TP["theme_palettes.py"]
        LP["lang_packs.py"]
        SDF["sound_defs.py"]
        LVGL["LVGLImage.py\n(LVGL component)"]
    end

    GR --> Deps
    GUR --> Deps
    MAN --> Deps
    GSR --> LFP
    GSR --> FB
```

---

## 3. Komponentenreferenz

### 3.1 `resources_config.py` — Asset-Register

**Datei:** `tools/build_scripts/resources_config.py`

**Zweck:** Einzige Quelle der Wahrheit für jedes Bild- und Schrift-Asset in der Partition `ui_resources`. Legt fest, welche Assets existieren, wo ihre Quellen liegen, welches LVGL-Format sie verwenden und welche Firmware-/Transportgruppe ihre Aufnahme steuert.

#### Datenstrukturen

**`ImageConfig`**

```python
@dataclass
class ImageConfig:
    resource_subdir: str          # subfolder under resources/<resolution>/
    source_file:     str          # PNG filename
    format_type:     str          # LVGL color format ('I4', 'RGB565', ...)
    group:           str          # inclusion group (see §5)
    output_name:     Optional[str] = None  # override output symbol name
```

**`FontConfig`**

```python
@dataclass
class FontConfig:
    source_file:     str          # .c filename (lv_font_conv output)
    group:           str          # inclusion group
    output_name:     Optional[str] = None  # override output symbol name
```

Die `.c`-Datei wird von `lv_font_c_parser.py` geparst (nicht kompiliert) und von `font_blob.py` in ein positionsunabhängiges Blob-Format re-serialisiert — keine Abhängigkeit von einer Compiler-Toolchain zur Build-Zeit.

#### Asset-Inventar

| Liste | Anzahl | Abgedeckte Gruppen |
|------|-------|----------------|
| `FONTS` | 3 | `shared` |
| `IMAGES` | ~80 | `shared`, `cnc`, `fluidnc`, `grblhal`, `grbl`, `wifi`, `bt`, `sound`, `light`, `emulation` |

**Definierte Schriftarten:**

```python
FONTS = [
    FontConfig("orbitron_10.c", "shared", output_name="small_font"),
    FontConfig("orbitron_14.c", "shared", output_name="medium_font"),
    FontConfig("orbitron_22.c", "shared", output_name="large_font"),
]
```

**Bildgruppen (Beispiel):**

| Gruppe | Beispielbilder |
|-------|---------------|
| `grblhal` | `logo_grblhal/logo.png`, `read_only_s.png` |
| `fluidnc` | `logo_fluidnc/logo.png` |
| `grbl` | `logo_grbl/logo.png` |
| `cnc` | `M3_b`, `M4_b`, `Alarm_s`, `Home_s`, `Jog_s`, `Hold_feed_b`, `Soft_reset_b`, `Status_query_b`, … |
| `shared` | `Settings_m`, `Files_m`, `back_b`, `Ok_b`, `Lock_b`, `Edit_b`, `Play_b`, `Stop_b`, … |
| `wifi` | `Wifi_s`, `No_wifi_s`, `Connect_telnet_b`, `scan_wifi_b`, `scan_server_b` |
| `bt` | `bluetooth_m`, `bluetooth_ble_m`, `Connect_bt_b`, `Disconnect_bt_b`, `scan_m` (in a14 von `shared` verschoben: Nur die BT-Fälle des Bildschirms für die Einstellungen verwenden es) |
| `sound` | `sound_m`, `no_sound_m` |
| `light` | `light_m` |
| `emulation` | `Arrow_up_b`, `Arrow_down_b`, `Snowflake_mini_b`, `Code_mini_b`, … |

#### Gruppenauswahlfunktion

```python
GROUPS_ALWAYS = {"shared", "sound", "light", "emulation"}

GROUPS_BY_FW = {
    "fluidnc": {"fluidnc", "cnc"},
    "grblhal": {"grblhal", "cnc"},
    "grbl":    {"grbl", "cnc"},
}

GROUPS_BY_TRANSPORT = {
    "wifi":      {"wifi"},
    "bt":        {"bt"},
    "bt_serial": {"bt"},
    "bt_ble":    {"bt"},
    "serial":    set(),
}

def active_groups(fw: str, transport: str) -> set:
    groups = set(GROUPS_ALWAYS)
    groups |= GROUPS_BY_FW.get(fw, set())
    groups |= GROUPS_BY_TRANSPORT.get(transport, set())
    return groups
```

### 3.2 `generate_resources.py` — Partitionsgenerator zur Build-Zeit

**Datei:** `tools/build_scripts/generate_resources.py`

**Zweck:** Wandelt Quell-Assets zur Kompilierzeit der Firmware in die vollständige Binärpartition `ui_resources` und alle abgeleiteten C-Header um. Wird von der `build_scripts/common.py` jedes Boards während `idf.py build` aufgerufen.

#### Wichtige Funktionen

| Funktion | Beschreibung |
|----------|-------------|
| `main()` | CLI-Einstiegspunkt; steuert alle Phasen |
| `parse_variant(variant)` | Parst `"8mb_wifi_grblhal"` → `{mem, transport, fw}` |
| `convert_png_to_bin(png, fmt, out_dir)` | Ruft `LVGLImage.py --ofmt BIN` auf, gibt Rohbytes zurück |
| `parse_lvgl_bin_header(data)` | Liest den 12 Byte langen Binär-Header eines LVGL-9.x-Bildes |
| `resolve_board_source(board_root, rel_path, default)` | Pfadauflösung mit Vorrang für Board-Überschreibungen |
| `read_ui_resources_partition_size(csv_path)` | Liest das Partitionsbudget aus `partitions_*.csv` |
| `djb2_id(name)` | Stabile `uint16_t`-ID aus kleingeschriebenem djb2-Hash |
| `make_variant_key(transport, fw)` | Kollisionsfreier 12-Byte-ASCII-Partitionsschlüssel-Header |
| `check_id_collisions(names, kind)` | Bricht den Build ab, wenn zwei Namen dieselbe 16-Bit-djb2-ID teilen |
| `align4(offset)` | Rundet auf eine 4-Byte-Grenze auf |
| `symbol_name(name)` | `"ok_b"` → `"OK_B"` für die C-Symbolgenerierung |

#### Verarbeitungsphasen

```mermaid
flowchart TD
    A["CLI parsen: --variant, --resolution\nresources_config.py laden\nPartitionsgröße aus CSV lesen"]
    B["IMAGES und FONTS filtern\nnach active_groups(fw, transport)"]
    C["Phase 1: PNGs konvertieren\nLVGLImage.py pro Bild in .bin umwandeln\n12-Byte-LVGL-Header entfernen und pixel_data extrahieren"]
    D["Phase 2a: Schriften serialisieren\nlv_font_c_parser.py parst .c\nfont_blob.py erzeugt FNT1-Blob"]
    E["Phase 2b: Design-Paletten erstellen\nload_default_palettes(themes_default.ini)\nBoard-Overlay anwenden, falls vorhanden\nbuild_palette_blob() x 4 Designs"]
    F["Phase 2c: Sprachpakete laden\nload_lang_packs(resources/lang/)\nImmer 3 feste Slots reservieren"]
    F2["Phase 2b': Sound-Blob erstellen\nload_default_sounds(sounds_default.ini)\nBoard-Datei sounds/esp3dsound.ini anwenden, falls vorhanden\nbuild_sound_blob()"]
    G["Phase 3: Layout berechnen\nBilder: packen ohne Lücken\nSchriften: gleich große, aufgefüllte Slots\nSprache, Palette, Sounds: feste reservierte Slots\n96-Byte-Build-Trailer am Ende"]
    H["Phase 4: Binärdatei zusammenstellen\nESP3-Header + Verzeichnis + Datenbereich\nauffüllen auf Partitionsgröße + Build-Trailer"]
    I["Ausgaben schreiben:\nui_resources_*.bin\nesp3d_ui_offsets.h nach main/display/\nesp3d_theme_palettes.h nach main/display/\nesp3d_lang_packs.h nach main/display/\nesp3d_sound_defaults.h nach main/modules/buzzer/\nui_resources_manifest_*.json"]

    A --> B --> C --> D --> E --> F --> F2 --> G --> H --> I
```

#### Ausgaben

| Ausgabedatei | Ziel | Verwender |
|-------------|-------------|----------|
| `ui_resources_{mem}MB_{transport}_{fw}.bin` | `build/<variant>/` | Flash-Programmierer |
| `esp3d_ui_offsets.h` | `build/<variant>/` + `main/display/` | Firmware-C++ (Bild-/Font-IDs, X-Makros) |
| `esp3d_theme_palettes.h` | `build/<variant>/` + `main/display/` | Firmware-C++ (Ersatz-Palettenwerte) |
| `esp3d_lang_packs.h` | `build/<variant>/` + `main/display/` | Firmware-C++ (Sprach-Slot-IDs) |
| `esp3d_sound_defaults.h` | `build/<variant>/` + `main/modules/buzzer/` | Firmware-C++ (Sound-Blob-ID, eingebaute Ersatz-Sounds) |
| `ui_resources_manifest_*.json` | `build/<variant>/` | `generate_single_resource.py`, `package_user_resources_kit.py` |

#### Betriebsmodi

| Modus | Bedingung | Verhalten |
|------|-----------|----------|
| **Normaler Build** | `--partition-csv` angegeben (`--build-name` ist dann erforderlich) | Erzwingt die Größenbegrenzung der Partition; Fonts erhalten gleich große aufgefüllte Slots, die den gesamten restlichen Platz aufnehmen; die Binärdatei wird auf die volle Partitionsgröße aufgefüllt und endet mit dem Build-Trailer |
| **Größenschätzung** | `--partition-csv` weggelassen | Keine Größenbegrenzung; Fonts werden kompakt gepackt; die Trailer-Größe wird mitgezählt; gibt die Größe für engen Sitz und die empfohlene Größe aus (+10 %/8 KB, auf 4 KB gerundet) |

#### Build-Trailer (a14)

Die letzten 96 Bytes der Binärdatei der Partition identifizieren den genauen Build, zu dem sie gehört: die `'ESPB'`-Kennung (4 Bytes), der Build-Name (60 Bytes, mit Nullen aufgefüllt), die Firmware-Version (32 Bytes, mit Nullen aufgefüllt). Der Build-Name ist der mit `--build-name` übergebene Name der Installer-Variante (bei jedem Board gibt `build_scripts/common.py` `build_config_name()` weiter, zum Beispiel `ESP32_PIBOT_CNC_PENDANT_V1_8MB_serial_grbl`). Die Version ist `ESP3D_X_VERSION`, gelesen aus `main/core/includes/esp3d_version.h` (`read_fw_version()`). Der Platz wird aus dem Spielraum des Font-Slots genommen, sodass sich im Layout sonst nichts verschiebt. In `esp3d_ui_offsets.h` steht `#define RESOURCES_BUILD_NAME "<build name>"`.

Der Varianten-Schlüssel in der Header-Datei unterscheidet nicht nach Boards, Auflösungen oder Releases; das tut der Trailer. Bei einem Update über die SD-Karte verlangt die Firmware, dass die Datei genau die Größe der Partition hat und einen Trailer enthält, dessen Name und Version mit `RESOURCES_BUILD_NAME` und `ESP3D_X_VERSION` übereinstimmen; andernfalls verweigert sie das Update und benennt die Datei in `ui_resources.bad` um (`executeResourcesUpdate()` in `main/modules/update/esp3d_update_service.cpp`). Das Layout ist in `build_ui_resources_from_manifest.py` (unabhängiges Kit-Skript) dupliziert: beide synchron halten.

#### CLI-Verwendung

```bash
# Normal build with partition size enforcement
python tools/build_scripts/generate_resources.py \
    --variant 8mb_wifi_grblhal \
    --resolution res_480_320 \
    --partition-csv boards/dlc32_max_lcd/partitions_8mb.csv \
    --build-name DLC32_MAX_LCD_8MB_wifi_grblhal

# With board-level asset overrides
python tools/build_scripts/generate_resources.py \
    --variant 4mb_bt_fluidnc \
    --resolution res_320_240 \
    --partition-csv boards/pibot_pendant_v1_0/partitions_4mb.csv \
    --build-name <installer variant name> \
    --board-resources boards/pibot_pendant_v1_0/resources \
    --out build/4mb_bt_fluidnc/

# Estimate partition size for a new board (no CSV required)
python tools/build_scripts/generate_resources.py \
    --variant 8mb_serial_fluidnc \
    --resolution res_800_480

# List known variants
python tools/build_scripts/generate_resources.py --list-variants

# Dry run: show which images would be included without converting
python tools/build_scripts/generate_resources.py \
    --variant 8mb_wifi_grblhal --resolution res_480_320 --dry-run
```

### 3.3 `generate_user_resources.py` — Builder für das vollständige SD-Karten-Update

**Datei:** `tools/build_scripts/generate_user_resources.py`

**Zweck:** Erzeugt eine `ui_resources.bin` für die Bereitstellung über die SD-Karte, wobei vom Benutzer bereitgestellte PNG-/Font-/Design-Überschreibungen auf die Standardwerte des Repository angewendet werden. Der Dateiname der Ausgabe ist genau der Name, nach dem die Firmware im Wurzelverzeichnis der SD-Karte sucht.

#### Auflösung der Überschreibungen

Für jedes Asset sucht das Skript zuerst nach einer Übereinstimmung anhand des Dateinamens in `--overrides`; wird nichts gefunden, greift es auf den `resources/`-Baum des Repository zurück. Font-Überschreibungen akzeptieren entweder eine ersetzende `.c`-Datei (Ausgabe von lv_font_conv) oder einen bereits serialisierten `.fnt`-Blob — der Vergleich des Grundnamens wird zuerst versucht (`orbitron_14.fnt` vor `orbitron_14.c`).

```mermaid
flowchart LR
    OVR["--overrides/\n(Benutzerdateien)"]
    DEF["resources/\n(Standardwerte des Repository)"]

    OVR -->|"Dateiname stimmt überein"| PICK["Überschreibung verwenden"]
    OVR -->|"stimmt nicht überein"| DEF
    DEF --> PICK2["Standardwert des Repository verwenden"]
```

#### Überschreibungstypen

| Asset-Typ | Überschreibungsformat | Suchschlüssel |
|------------|----------------|------------|
| Bild | `.png` | `source_file` aus `ImageConfig` |
| Schriftart | `.fnt` (vorab serialisierter Blob) | `<stem>.fnt` — wird zuerst versucht |
| Schriftart | `.c` (lv_font_conv) | `source_file` aus `FontConfig` |
| Design | `esp3dtheme.ini` | Fester Dateiname; teilweises Overlay wird mit den Standardwerten zusammengeführt |
| Sprache | `*.lng` | Wird anhand der Ziel-Slot-Nummer zugeordnet |
| Sounds | `esp3dsound.ini` | Fester Dateiname; teilweises Overlay wird mit `resources/sounds/sounds_default.ini` zusammengeführt |

#### Wichtige Unterschiede zu `generate_resources.py`

| Aspekt | `generate_resources.py` | `generate_user_resources.py` |
|--------|------------------------|------------------------------|
| Quellenauflösung | Nur der `resources/`-Baum | Zuerst `--overrides/`, dann `resources/` |
| Partitionsgröße | Aus `--partition-csv` (erforderlich) | Aus `--partition-csv` (erforderlich) |
| Build-Name | `--build-name` (erforderlich mit `--partition-csv`) | `--build-name` (erforderlich): die auf dem Gerät gefashte Variante |
| Ausgabename | `ui_resources_{mem}MB_{transport}_{fw}.bin` | Immer `ui_resources.bin` |
| C-Header | Werden geschrieben und nach `main/display/` kopiert | Nicht geschrieben |
| JSON-Manifest | Wird geschrieben | Nicht geschrieben |
| Board-Überschreibungen | `--board-resources`-Flag | N/A (das `--overrides` des Benutzers erfüllt diese Rolle) |

#### Helper `symbol_name(name)`

```python
def symbol_name(name: str) -> str:
    return name.upper()
```

Wandelt einen Asset-Namen wie `"ok_b"` in `"OK_B"` um. Derselbe Helper existiert in `generate_resources.py`; die Kopie hier wird für die ausführlichen Ausgabe-Labels bei Benutzer-Builds verwendet.

#### CLI-Verwendung

```bash
# Rebuild stock binary for a variant (no overrides)
python tools/build_scripts/generate_user_resources.py \
    --variant 8mb_wifi_grblhal \
    --resolution res_480_320 \
    --partition-csv boards/dlc32_max_lcd/partitions_8mb.csv \
    --build-name DLC32_MAX_LCD_8MB_wifi_grblhal \
    --out ui_resources.bin

# With custom icons and a custom font
python tools/build_scripts/generate_user_resources.py \
    --variant 8mb_wifi_grblhal \
    --resolution res_480_320 \
    --partition-csv boards/dlc32_max_lcd/partitions_8mb.csv \
    --overrides ~/my_icons/ \
    --build-name DLC32_MAX_LCD_8MB_wifi_grblhal \
    --out ui_resources.bin

# Dry run: show which files are overridden before converting
python tools/build_scripts/generate_user_resources.py \
    --variant 8mb_wifi_grblhal --resolution res_480_320 \
    --partition-csv boards/dlc32_max_lcd/partitions_8mb.csv \
    --build-name DLC32_MAX_LCD_8MB_wifi_grblhal \
    --overrides ~/my_icons/ --dry-run
```

---

### 3.4 `generate_single_resource.py` — Patcher für einzelne Slots

**Datei:** `tools/build_scripts/generate_single_resource.py`

**Zweck:** Erzeugt eine Patch-Datei für eine einzelne Ressource für den `/esp3dres/`-Mechanismus der SD-Karte. Es ist kein vollständigeserneutes Flashen der Partition erforderlich — die Firmware prüft den Patch gegen das Partition-Verzeichnis und schreibt nur den geänderten Slot direkt an Ort und Stelle.

#### Subbefehle

| Befehl | Ausgabe | Pfad auf der SD-Karte | Firmware-Aktion |
|---------|--------|--------------|-----------------|
| `list` | Konsolenliste | — | — |
| `image` | `<name>.bin` mit `ESPI`-Header | `/esp3dres/<name>.bin` | ID + Größe prüfen, Pixeldaten schreiben, `.ok`/`.bad` umbenennen |
| `font` | `<name>.fnt` mit `ESPF`-Header | `/esp3dres/<name>.fnt` | ID + Blob-Größe gegen slot_size prüfen, Blob schreiben, `.ok`/`.bad` umbenennen |

#### Header der Patch-Dateien

**Header des Bild-Patches (`ESPI`, 20 Bytes, little-endian):**

| Feld | Typ | Beschreibung |
|-------|------|-------------|
| magic | `4s` | `b'ESPI'` |
| id | `u16` | djb2-Hash des Bildnamens |
| cf | `u8` | LVGL-Farbformat-Byte |
| reserved | `u8` | 0 |
| w | `u16` | Breite in Pixel |
| h | `u16` | Höhe in Pixel |
| stride | `u16` | Zeilenabstand in Bytes |
| reserved2 | `u16` | 0 |
| data_size | `u32` | Anzahl der Bytes der Pixeldaten |

**Header des Font-Patches (`ESPF`, 12 Bytes, little-endian):**

| Feld | Typ | Beschreibung |
|-------|------|-------------|
| magic | `4s` | `b'ESPF'` |
| id | `u16` | djb2-Hash des Font-Namens |
| reserved | `u16` | 0 |
| data_size | `u32` | Anzahl der Bytes des Font-Blobs |

#### Validierung der Slot-Größe

Das `slot_size` des Manifests ist der maximale Blob, den die Firmware für ein Schreiben an Ort und Stelle akzeptiert:

- **Manifest mit `slot_size`**: `len(blob) <= slot_size` — erlaubt benutzerdefinierte Fonts beliebiger Größe bis zum reservierten Spielraum.
- **Altes Manifest ohne `slot_size`**: `len(blob) == data_size` exakt — in diesem Partition-Build wurde kein Spielraum reserviert.

#### CLI-Verwendung

```bash
# List available resources in a manifest
python tools/build_scripts/generate_single_resource.py list \
    --manifest build/8mb_wifi_grblhal/ui_resources_manifest_8MB_wifi_grblhal.json

# Generate an image patch
python tools/build_scripts/generate_single_resource.py image \
    --name wifi_client \
    --png ~/my_wifi.png \
    --manifest build/8mb_wifi_grblhal/ui_resources_manifest_8MB_wifi_grblhal.json \
    --out wifi_client.bin

# Generate a font patch from a lv_font_conv .c file
python tools/build_scripts/generate_single_resource.py font \
    --name medium_font \
    --font ~/orbitron_14_custom.c \
    --manifest build/8mb_wifi_grblhal/ui_resources_manifest_8MB_wifi_grblhal.json

# Generate a font patch from a pre-serialized .fnt blob
python tools/build_scripts/generate_single_resource.py font \
    --name medium_font \
    --font ~/orbitron_14.fnt \
    --manifest build/8mb_wifi_grblhal/ui_resources_manifest_8MB_wifi_grblhal.json
```

---

### 3.5 `build_ui_resources_from_manifest.py` — Eigenständiger Manifest-Builder

**Datei:** `tools/build_scripts/build_ui_resources_from_manifest.py`

**Zweck:** Repo-unabhängiger Partition-Builder, der vollständig von einem JSON-Manifest gesteuert wird, das beim Firmware-Build erzeugt wird. Importiert **nicht** `resources_config.py`. Sollte als Teil von `ui_resources_kit/` vertrieben werden — die Benutzer benötigen keinen Repository-Clone.

#### Designprinzipien

- **Keine Gruppenlogik**: Das Manifest enthält bereits die vollständig aufgelöste Asset-Liste für einen bestimmten Build.
- **Plausibilitätsprüfungen vor dem Schreiben**: Die PNG-Abmessungen werden mit den Erwartungen im Manifest abgeglichen (erfordert Pillow); die bpp-Werte der Schriftarten werden vor der Serialisierung überprüft. Bei einer Abweichung bricht das Skript mit einer klaren Fehlermeldung ab.
- **Layout aus den tatsächlichen Blobs neu berechnet**: derselbe Algorithmus wie in `generate_resources.py` (enges Bildpacken, gleich große gepaddete Schrift-Slots), sodass ein Lauf ohne Overrides eine Partition erzeugt, die Byte für Byte identisch ist.
- **Teilweises Überschreiben**: Geben Sie nur die Dateien an, die Sie ändern möchten; alles andere wird von `--overrides` zu `--defaults` durchgereicht.

#### Reihenfolge der Quellenauflösung

```mermaid
flowchart LR
    A["Manifest entry\n(source_file)"]
    OV1["--overrides/stem.fnt\n(pre-serialized font blob)"]
    OV2["--overrides/source_file\n(replacement .c or .png)"]
    DEF["--defaults/source_file\n(kit defaults)"]

    A -->|"Font: zuerst den .fnt-Stamm versuchen"| OV1
    OV1 -->|"nicht gefunden"| OV2
    OV2 -->|"nicht gefunden"| DEF
    A -->|"Bild: Dateiname direkt"| OV2
```

#### CLI-Verwendung

```bash
# Full rebuild with custom overrides
python build_ui_resources_from_manifest.py \
    --manifest ui_resources_manifest_8MB_wifi_grblhal.json \
    --defaults defaults/ \
    --overrides my_custom_files/ \
    --out ui_resources.bin

# Validate sources and print plan without writing
python build_ui_resources_from_manifest.py \
    --manifest ui_resources_manifest_8MB_wifi_grblhal.json \
    --defaults defaults/ \
    --dry-run

# Point at an external LVGLImage.py when running outside the repo
python build_ui_resources_from_manifest.py \
    --manifest ui_resources_manifest_8MB_wifi_grblhal.json \
    --defaults defaults/ \
    --lvgl-image-script /path/to/LVGLImage.py \
    --out ui_resources.bin
```

---

### 3.6 `package_user_resources_kit.py` — Kit-Packager

**Datei:** `tools/build_scripts/package_user_resources_kit.py`

**Zweck:** Erstellt aus einem abgeschlossenen Build einen eigenständigen Distributionsordner. Wird automatisch von `build_mgr.py` aufgerufen, nachdem `generate_resources.py` erfolgreich war.

#### Inhalt des Kits

```
ui_resources_kit/
├── ui_resources_manifest_*.json          <- from generate_resources.py
├── build_ui_resources_from_manifest.py   <- standalone builder
├── generate_single_resource.py           <- slot patcher
├── lv_font_c_parser.py                   <- font .c parser
├── font_blob.py                          <- font blob serializer
├── theme_palettes.py                     <- palette helpers
├── lang_packs.py                         <- language pack helpers
├── sound_defs.py                         <- sound definitions helpers
├── LVGLImage.py                          <- LVGL image converter
├── ttf_to_fnt.py                         <- TTF to .fnt converter
├── font_c_to_fnt.py                      <- .c to .fnt converter
├── image_c_to_bin.py                     <- .c to .bin converter
├── requirements_font_tools.txt           <- deps for font converters
├── README.md                             <- built from docs/user documentation/ui_resources_customization.md
├── LICENSES/                             <- GPL-3.0.txt, MIT-Feather.txt, OFL-1.1-Orbitron.txt, MIT-LVGL.txt
└── defaults/
    ├── ok_b.png, back_b.png, ...         <- all default PNGs for this variant
    ├── orbitron_10.c, ...                <- all default font .c files
    ├── themes_default.ini                <- default (or board-baked) theme palettes
    ├── sounds_default.ini                <- default (or board-baked) sounds
    ├── en.lng, ...                       <- default language packs (if any)
    └── Orbitron-*.ttf, FontAwesome*.ttf  <- source TTFs (discovered from .c Opts: comments)
```

Das Kit wird nach `installer/<variant>/ui_resources_kit/` geschrieben. Seit a14:

- `defaults/` wird zuerst geleert, damit eine Datei, die von einem früheren Packaging übrig geblieben ist (ein aus der Variante entferntes Bild, eine verschobene Lizenz) nicht mit ausgeliefert werden kann.
- Die Lizenztexte von allem, was das Kit weiterverteilt, befinden sich in `LICENSES/` (der Orbitron-OFL-Text wurde von dort aus `defaults/` dorthin verschoben).
- Das Manifest muss `build_name` und `fw_version` enthalten (geschrieben von `generate_resources.py --build-name`); sonst stoppt das Packaging. Auch `build_ui_resources_from_manifest.py` lehnt ein solches altes Manifest ab, da dessen Ausgabe von der Firmware abgelehnt würde.
- Der Packager liest die CMake-OPTIONs des Builds aus den von `cmake/postbuild.cmake` geschriebenen Dateien `installer/<variant>/features/<OPTION>.tag`. Ohne `TFT_UI_SERVICE` wird kein Kit gepackt (keine Bildschirmressourcen).

#### Kit-README

`build_readme()` erstellt aus der Benutzerdokumentation `ui_resources_customization.md` ein README, das spezifisch für die Variante des Kits ist:

- Eine Kopfzeile mit der Firmware-Variante und -Version, der Ziel-CNC-Firmware, der CNC-Verbindung, der Flash-Größe, der Bildschirmauflösung, den Sprachpaketen und, wenn die Feature-Tags vorhanden sind, SD-Kartensteckplatz / Touchscreen / Summer (ja / nein).
- Eine Warnung, dass das Kit nur für diese Variante und diese Firmware-Version funktioniert (sonst wird die Datei in `ui_resources.bad` umbenannt) und, ohne `SD_CARD_SERVICE`, dass das CNC-Handbediengerät die Datei nicht selbst anwenden kann.
- Marker in der Benutzerdokumentation: Blöcke `<!-- kit:remove -->` werden entfernt; der Block `<!-- kit:images -->` wird durch die Bild- und Schrifttentabellen dieser Variante ersetzt (die Bildbeschreibungen werden aus der eigenen Tabelle der Dokumentation übernommen; Board-Overrides werden gekennzeichnet); Blöcke `<!-- kit:requires OPTION -->` werden nur beibehalten, wenn diese CMake-OPTION ON ist (alle werden beibehalten, wenn die Features unbekannt sind).
- Ein Abschnitt für Danksagungen und Lizenzen (Font Awesome, Feather, Orbitron, LVGL, ESP3D-X unter GPL-3.0).

#### Einbacken von Board-Overrides

Wenn der Build `--board-resources` verwendet hat, wird das Design-Overlay des Boards **in** `defaults/themes_default.ini` **eingearbeitet** statt als separate Overlay-Schicht ausgeliefert, damit Benutzer die mitgelieferte Optik des Boards als ihre Ausgangsbasis sehen. Das `sounds/esp3dsound.ini` des Boards wird auf die gleiche Weise in `defaults/sounds_default.ini` eingearbeitet; der eigene `esp3dsound.ini`-Schacht des Kits (in `overrides/`) bleibt dem Endbenutzer vorbehalten.

```mermaid
flowchart TD
    A["generate_resources.py ran\nwith --board-resources"]
    B{Board themes/esp3dtheme.ini\npresent?}
    C["load_default_palettes + apply_overrides\nformat_theme_ini() writes baked\ndefaults/themes_default.ini"]
    D["shutil.copy2 repo themes_default.ini\nto defaults/themes_default.ini"]
    E["End user's esp3dtheme.ini\n= their customizations only"]

    A --> B
    B -->|"Ja"| C --> E
    B -->|"Nein"| D --> E
```

#### TTF-Erkennung

Der Packager prüft den `Opts:`-Kommentar jeder `.c`-Datei einer Standardschriftart (über `font_opts.py`), um herauszufinden, welche TTF/WOFF-Quelldateien verwendet wurden, und kopiert diese Dateien aus `resources/fonts/ttf/` oder aus dem in LVGL eingebauten Schriftartenverzeichnis nach `defaults/`. Dadurch können Kit-Benutzer jede Schriftart in einer anderen Größe neu erzeugen oder eine Icon-Schriftart einbinden, ohne Dateien erneut bereitstellen zu müssen, die das Kit bereits enthält.

#### CLI-Verwendung

```bash
python tools/build_scripts/package_user_resources_kit.py \
    --variant 8mb_wifi_grblhal \
    --manifest build/8mb_wifi_grblhal/ui_resources_manifest_8MB_wifi_grblhal.json \
    --out installer/8mb_wifi_grblhal/ui_resources_kit
```

---

## 4. Binärformat der Partition

Die Partition `ui_resources` verwendet ein eigenes Binärformat, das von `esp3d_resources_init()` beim Start der Firmware gelesen wird. Alle Ganzzahlen sind **Little-Endian**.

### Übersicht des Layouts

```
Offset 0:
  [0..3]   'ESP3' magic (4 bytes)
  [4..15]  variant_key (12 bytes, ASCII null-padded)

Offset 16 — Directory Header (8 bytes):
  [16..17] num_images (u16)
  [18..19] num_fonts  (u16)  — includes fonts + lang slots + palettes + sounds
  [20..23] data_section_offset (u32)

Offset 24 — Image Directory (N x 20 bytes each)
After images — Font Directory (M x 16 bytes each)
  (covers font blobs, language slots, palette slots, and the sounds slot)

Padding to 4-byte boundary.

Offset data_section_offset — Data Section:
  · Image pixel blobs   (tightly packed, each 4-byte aligned)
  · Font FNT1 blobs     (equal padded slots)
  · Language pack blobs (fixed LANG_SLOT_SIZE slots x 3)
  · Theme palette blobs (fixed slots x 4 themes)
  · Sounds blob        (one fixed SOUNDS_SLOT_SIZE slot)
  · zero padding up to partition_size - 96

Last 96 bytes — Build trailer (normal build):
  'ESPB' magic (4) + build_name (60) + fw_version (32), null-padded
```

### Eintrag im Bildverzeichnis (20 Bytes)

| Offset | Feld | Typ | Beschreibung |
|--------|------|-----|--------------|
| 0 | `id` | `u16` | djb2-Hash des Bildnamens |
| 2 | `cf` | `u8` | Farbformat-Byte von LVGL |
| 3 | `reserved` | `u8` | — |
| 4 | `w` | `u16` | Breite in Pixel |
| 6 | `h` | `u16` | Höhe in Pixel |
| 8 | `stride` | `u16` | Zeilen-Schrittweite in Bytes |
| 10 | `reserved2` | `u16` | — |
| 12 | `data_offset` | `u32` | Versatz ab `data_section_offset` |
| 16 | `data_size` | `u32` | Größe der Pixeldaten in Bytes |

Strukturformat: `<HBBHHHHII`

### Eintrag im Schrift-/Palette/Sprachverzeichnis (16 Bytes)

| Offset | Feld | Typ | Beschreibung |
|--------|------|-----|--------------|
| 0 | `id` | `u16` | djb2-Hash des Slot-Namens |
| 2 | `reserved` | `u16` | — |
| 4 | `data_offset` | `u32` | Versatz ab `data_section_offset` |
| 8 | `data_size` | `u32` | Tatsächliche Blob-Größe (muss <= `slot_size` sein) |
| 12 | `slot_size` | `u32` | Insgesamt für diesen Slot reservierte Bytes |

Strukturformat: `<HHIII`

### Slot-Typen im Schriftverzeichnis

| Name | Inhalt | Größenrichtlinie |
|------|--------|------------------|
| `small_font`, `medium_font`, `large_font` | FNT1-Schrift-Blob | Gleich große, aufgefüllte Slots, die den nach Bildern, Sprache und Paletten verbleibenden Speicher absorbieren |
| `lang1`, `lang2`, `lang3` | Sprachpaket-Blob oder leer | Jeweils fest `LANG_SLOT_SIZE` — immer reserviert, auch wenn keine `.lng`-Quelle existiert |
| `theme1`, `theme2`, `theme3`, `theme4` | Design-Paletten-Blob | Jeweils fest `align4(PALETTE_BLOB_SIZE + THEME_NAME_SIZE)` |
| `sounds` | Sound-Definitionen jedes UI-Sound-Ereignisses (`sound_defs.build_sound_blob()`) | Ein fester Slot `SOUNDS_SLOT_SIZE` (1640 Bytes), dimensioniert für `SLOT_EVENTS_MAX` = 24 Ereignisse mit bis zu `MAX_NOTES` = 16 Noten, damit Ereignisse, die eine spätere Firmware hinzufügt, ohne neues Packen passen |

---

## 5. Ressourcengruppensystem

Gruppen legen fest, welche Ressourcen in eine bestimmte Firmware-Build-Variante gebündelt werden. Der Varianten-String (`<mem>mb_<transport>_<fw>`) bestimmt den aktiven Gruppensatz vollständig.

```mermaid
graph TD
    GS["Immer enthalten:\nshared, sound, light, emulation"]

    FW{"Firmware-Ziel"}
    FW -->|"fluidnc"| GF["+ fluidnc + cnc"]
    FW -->|"grblhal"| GG["+ grblhal + cnc"]
    FW -->|"grbl"| GR["+ grbl + cnc"]

    TR{"Transport"}
    TR -->|"wifi"| TW["+ wifi"]
    TR -->|"bt / bt_serial / bt_ble"| TB["+ bt"]
    TR -->|"serial"| TS["(keine Transportgruppe hinzugefügt)"]

    GS --> MERGE["active_groups(fw, transport)"]
    GF --> MERGE
    TW --> MERGE
    MERGE --> RESULT["Finaler Gruppensatz\n→ gefilterte IMAGES + FONTS"]
```

### Gruppendefinitionen

| Gruppe | Wann enthalten | Hinweise |
|-------|--------------|-------|
| `shared` | Immer | Allgemeine UI-Elemente (Schaltflächen, Symbole, Navigation) |
| `cnc` | Beliebige CNC-Firmware | CNC-spezifische Statussymbole, Jog, Alarm, Sonde |
| `fluidnc` | `fw == "fluidnc"` | FluidNC-Logo; FluidNC-spezifische Symbole |
| `grblhal` | `fw == "grblhal"` | grblHAL-Logo; schreibgeschütztes Statussymbol |
| `grbl` | `fw == "grbl"` | Veraltetes GRBL-Logo |
| `wifi` | Transport ist `wifi` | WiFi-Status-, Scan- und Telnet-Verbindungssymbole |
| `bt` | Transport ist ein beliebiger BT-Typ | Bluetooth-Classic- und BLE-Symbole |
| `sound` | Immer | Wird bedingungslos gebaut; die Firmware schaltet über `#ifdef BUZZER_SERVICE` |
| `light` | Immer | Wird bedingungslos gebaut; die Firmware schaltet über `#ifdef TFT_BRIGHTNESS_CONTROL` |
| `emulation` | Immer | Wird bedingungslos gebaut; die Firmware schaltet über `#ifdef EMULATE_INPUT_HARDWARE` |

---

## 6. Ressourcen-ID-System

Jedes Bild und jede Schriftart wird zur Laufzeit über eine stabile 16-Bit-ID identifiziert, die aus seinem Namen mithilfe des djb2-Hashs abgeleitet wird. Die Firmware löst Ressourcen über die ID auf — Partitionspositionen und -größen werden beim Booten aus dem Verzeichnis gelesen und nicht kompiliert.

```python
def djb2_id(name: str) -> int:
    """Stable uint16_t ID from lowercase djb2 hash of the asset name."""
    h = 5381
    for c in name.lower():
        h = ((h << 5) + h) + ord(c)
    return h & 0xFFFF
```

### Vermeidung von ID-Kollisionen

`check_id_collisions()` läuft in `generate_resources.py` getrennt für Bilder und für Schriftarten/Paletten/Sprachen. Jede Kollision bricht den Build mit einem expliziten Fehler ab, der beide kollidierenden Zeichenketten nennt. Die Kollision wird vermieden, indem eine Ressource umbenannt wird.

### Format des Variantenschlüssels

Der 12 Byte lange Variantenschlüssel ist im Binärheader der Partition eingebettet und wird als `RESOURCES_VARIANT` in `esp3d_ui_offsets.h` ausgegeben. Die Firmware prüft dies beim Booten, um eine Partition zu erkennen, die für eine andere Firmware-Variante erstellt wurde.

| Bedingung | Schlüsselformat | Beispiel |
|-----------|-----------|---------|
| `transport_fw` passt in 12 Bytes | Wörtlich verwendet | `wifi_grblhal` |
| `transport_fw` länger als 12 Bytes | Erste 8 Zeichen + 4 Hex-Ziffern von djb2(full) | `bt_seria3f2a` |

Der Hash-Suffix verhindert, dass zwei vollständige Zeichenketten mit demselben 8-stelligen Präfix identische Schlüssel erhalten.

---

## 7. Board-Override-System

Einzelne Boards können eigene Ressourcendateien bereitstellen (eigenes Logo, boardspezifische Symbole, andere Schriftart), ohne den gemeinsamen `resources/`-Baum zu ändern. Der Override-Pfad ist implizit auf den Auflösungsbereich beschränkt, daher wirkt ein `logo.png`-Override im FluidNC-Unterordner nicht auf den grblHAL-Unterordner.

### Pfadauflösung

```mermaid
flowchart LR
    BR["boards/board/resources/"]
    RES["resources/resolution/"]
    FONTSDEF["resources/fonts/resolution/"]

    BR -->|"resolution/subdir/file.png\n(gleicher relativer Pfad wie im Repo)"| PICK
    RES -->|"Fallback, wenn nicht in board_root"| PICK
    PICK["resolve_board_source():\nBoard-Pfad gewinnt, wenn er existiert"]

    BR -->|"fonts/resolution/font.c"| PICKF
    FONTSDEF -->|"Fallback"| PICKF
    PICKF["Auflösung des Font-Pfads"]

    BR -->|"themes/esp3dtheme.ini\n(teilweises Overlay)"| PICKT
    THEMES["resources/themes/themes_default.ini\n(Basis-Palette)"]
    THEMES --> PICKT
    PICKT["apply_overrides():\npartielles ini mit den Standardwerten zusammenführen"]
```

### Geltungsbereich der Override-Pfade

Das an `resolve_board_source()` übergebene `rel_path` enthält die Auflösung und die Subdir-Komponente:

```
<resolution>/<resource_subdir>/<source_file>
e.g.  res_320_240/logo_fluidnc/logo.png
```

So überschreibt `boards/pibot_pendant_v1_0/resources/res_320_240/logo_fluidnc/logo.png` das FluidNC-Logo nur bei der Auflösung 320×240 und nur im FluidNC-Subdir. Keine andere Variante und keine andere Auflösung ist betroffen.

### CLI-Flag

```bash
--board-resources boards/<board>/resources
```

Wenn das Verzeichnis nicht existiert, wird das Flag stillschweigend ignoriert und der Build mit den Standardwerten des Repository fortgesetzt (eine Warnung wird ausgegeben). Die `build_scripts/common.py` des Boards gibt das Flag nur weiter, wenn bestätigt ist, dass das Verzeichnis existiert.

---

## 8. Datenfluss: Build-Pipeline

```mermaid
sequenceDiagram
    participant BM as build_mgr.py
    participant GR as generate_resources.py
    participant RC as resources_config.py
    participant LVGL as LVGLImage.py
    participant Font as lv_font_c_parser + font_blob
    participant Theme as theme_palettes.py
    participant Lang as lang_packs.py
    participant PKG as package_user_resources_kit.py
    participant FW as main/display/

    BM->>GR: --variant 8mb_wifi_grblhal --resolution res_480_320 ...
    GR->>RC: active_groups("grblhal", "wifi")
    RC-->>GR: {shared, cnc, grblhal, wifi, sound, light, emulation}
    GR->>GR: IMAGES + FONTS nach Gruppen filtern
    loop Jede PNG-Datei
        GR->>LVGL: convert_png_to_bin(png, "I4", tmp/)
        LVGL-->>GR: Rohe BIN-Bytes mit 12-Byte-Header
        GR->>GR: Header entfernen, um pixel_data zu erhalten
    end
    loop Jede Font-.c-Datei
        GR->>Font: parse_font_c_file(text)
        Font-->>GR: Geparstes Font-Objekt
        GR->>Font: build_font_blob(parsed)
        Font-->>GR: FNT1-Bytes
    end
    GR->>Theme: load_default_palettes(themes_default.ini)
    Theme-->>GR: 4 Paletten-Token-Dicts
    GR->>Lang: load_lang_packs(resources/lang/)
    Lang-->>GR: 3 Sprach-Slot-Blobs oder leer
    GR->>GR: check_id_collisions (Bilder, dann Schriften+Sprache+Paletten)
    GR->>GR: Phase 3: Layout berechnen
    GR->>GR: Phase 4: Binärdatei zusammenstellen
    GR-->>BM: ui_resources_*.bin geschrieben
    GR->>FW: esp3d_ui_offsets.h (kopieren)
    GR->>FW: esp3d_theme_palettes.h (kopieren)
    GR->>FW: esp3d_lang_packs.h (kopieren)
    GR-->>BM: ui_resources_manifest_*.json geschrieben
    BM->>PKG: --manifest ... --out installer/.../ui_resources_kit
    PKG->>PKG: Standard-Assets nach kit/defaults/ kopieren
    PKG->>PKG: Build-Skripte nach kit/ kopieren
    PKG-->>BM: ui_resources_kit/ zusammengestellt
```

---

## 9. Datenfluss: SD-Update-Mechanismen

Drei unabhängige Update-Pfade decken unterschiedliche Abwägungen zwischen Umfang und Tiefe ab. Alle werden von der Firmware beim Booten automatisch angewendet — keine Benutzerinteraktion außer dem Platzieren der Datei auf der SD-Karte.

```mermaid
flowchart TD
    subgraph U1["Vollständiges Update der Partition über generate_user_resources.py"]
        A1["generate_user_resources.py\nmit --overrides-Ordner"]
        A2["ui_resources.bin"]
        A3["SD-Karten-Stammverzeichnis /"]
        A4["Firmware: ESP3DUpdateService\nBuild-Trailer prüfen\nkomplette Partition flashen und dann neu starten"]
        A1 --> A2 --> A3 --> A4
    end

    subgraph U2["Vollständiges Update der Partition über das Kit (kein Repository erforderlich)"]
        B1["build_ui_resources_from_manifest.py\n--defaults kit/defaults/ --overrides ..."]
        B2["ui_resources.bin"]
        B3["SD-Karten-Stammverzeichnis /"]
        B4["Gleicher Pfad zur Firmware-Erkennung"]
        B1 --> B2 --> B3 --> B4
    end

    subgraph U3["Patch eines einzelnen Slots"]
        C1["generate_single_resource.py\nUnterbefehl image oder font"]
        C2["*.bin- oder *.fnt-Datei für Patches"]
        C3["SD-Karte /esp3dres/"]
        C4["Firmware: validate ID and size\nwrite slot in-place\nrename .ok or .bad"]
        C1 --> C2 --> C3 --> C4
    end

    subgraph U4["Nur Design-Update"]
        D1["esp3dtheme.ini\n(partial token overrides)"]
        D2["SD-Karten-Stammverzeichnis /"]
        D3["Firmware: merge tokens\ninto palette slots in partition"]
        D1 --> D2 --> D3
    end
```

### Vergleich der Update-Pfade

| Pfad | Umfang | Repo erforderlich | Binärformat | Validierung |
|------|-------|---------------|---------------|------------|
| `generate_user_resources.py` | Gesamte Partition | Ja | Vollständiges Partitions-Binary | Größenprüfung der Partition; die Firmware prüft den Build-Trailer |
| `build_ui_resources_from_manifest.py` | Gesamte Partition | Nein (nur Kit) | Vollständiges Partitions-Binary | Prüfungen für Dimension + bpp + Größe; die Firmware prüft den Build-Trailer |
| `generate_single_resource.py` | Einzelner Slot | Nur Manifest | `ESPI`/`ESPF`-Patchdatei | ID- und slot_size-Prüfung |
| `esp3dtheme.ini` auf SD | Nur Palette-Slots | Nein | INI-Textdatei | Validierung des Token-Schlüssels |
| `esp3dsound.ini` auf SD | Nur Sound-Slot | Nein | INI-Textdatei | Prüfungen für Eventname und Grenzwerte |

Das Sound-Update (`/esp3dsound.ini`) wird in [sound_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/sound_system.md) und [buzzer.md](buzzer.md) beschrieben.

---

## 10. Algorithmus für das Partitions-Layout

Der Layout-Algorithmus ist in `generate_resources.py`, `generate_user_resources.py` und `build_ui_resources_from_manifest.py` **identisch**. Dies garantiert, dass ein Benutzer-Build ohne Overrides eine Partition erzeugt, die byte-genau der Ausgabe des Firmware-Builds entspricht.

```mermaid
flowchart TD
    A["data_pos = 0"]
    B["Images: assign data_offset = data_pos\nadvance data_pos = align4(data_pos + pixel_data_size)"]
    C["palette_total = N_palettes x align4(PALETTE_BLOB_SIZE + THEME_NAME_SIZE)"]
    D["lang_total = LANG_SLOT_COUNT x LANG_SLOT_SIZE"]
    E{"Fonts vorhanden?"}
    F["avail_for_fonts =\n  partition_size - data_section_offset\n  - data_pos - palette_total - lang_total\nslot_size = (avail / n_fonts) rounded down to 4 bytes\nClamp: slot_size >= max(align4(each font blob size))"]
    G["Fonts: assign data_offset = data_pos\nadvance data_pos += slot_size per font"]
    H["Lang slots: assign data_offset = data_pos\nadvance data_pos += LANG_SLOT_SIZE per slot"]
    I["Palette slots: assign data_offset = data_pos\nadvance data_pos += palette_slot_size per theme"]

    A --> B --> C --> D --> E
    E -->|"Ja"| F --> G --> H --> I
    E -->|"Nein"| H --> I
```

### Design-Begründung

| Element | Size-Strategie | Begründung |
|---------|----------------|--------|
| Bilder | Kompakte Packung | Die Größe ist deterministisch aus Pixeldimensionen + Format ableitbar; die Überschreibung passt immer |
| Fonts | Gleich große, mit Padding gefüllte Slots, die den gesamten restlichen Raum aufnehmen | Ein benutzerdefinierter Font-Blob passt selten exakt zur ursprünglichen Byte-Größe; der Spielraum erlaubt ein SD-Update direkt vor Ort ohne Neupacken |
| Sprach-Slots | Feste `LANG_SLOT_SIZE`, reserviert vor dem Aufteilen der Fonts | Verhindert, dass das Aufteilen des Font-Slots den Raum für Sprachupdates auffrisst |
| Palette-Slots | Feste `PALETTE_BLOB_SIZE + THEME_NAME_SIZE` | Zusätzliche Bytes erlauben ein späteres SD-Update von `esp3dtheme.ini`, um einen Anzeigenamen direkt vor Ort ohne Neupacken hinzuzufügen |

**Degradierter Fall:** Wenn die Partition so knapp ist, dass `slot_size < max(font_blob_sizes)`, wird der Slot auf das minimal Notwendige begrenzt und eine Warnung `TIGHT (no headroom)` ausgegeben. Ein SD-Font-Update, das auch nur 1 Byte größer wird, würde dann ein vollständiges Neupacken der Partition über `generate_user_resources.py` oder `build_ui_resources_from_manifest.py` erfordern.

---

## 11. Generierte C-Header

### `esp3d_ui_offsets.h`

Enthält stabile Bild-/Font-IDs und X-Makros. **Keine rohen Offsets oder Größen** — diese liegen im Partition-Verzeichnis und werden beim Booten von `esp3d_resources_init()` gelesen. Wird automatisch aus `build/<variant>/` nach `main/display/` kopiert.

```c
// Variant key — firmware checks this against the partition header at boot.
#define RESOURCES_VARIANT "wifi_grblhal"

// Canonical icon size for this resolution (from generic_img dimensions).
#define RESOURCES_ICON_SIZE 48U

// Image IDs (stable djb2 hash — independent of partition layout).
#define IMG_ID_OK_B    0x3A2FU  // ok_b  48x48  LV_COLOR_FORMAT_I4
#define IMG_ID_BACK_B  0x1C10U  // back_b  48x48  LV_COLOR_FORMAT_I4
// ...

// X-macro — iterate all images:
// #define X(name, SYM, id)  ...
// ESP3D_IMAGES_LIST
// #undef X
#define ESP3D_IMAGES_LIST         \
    X(ok_b, OK_B, IMG_ID_OK_B)   \
    X(back_b, BACK_B, IMG_ID_BACK_B) \
    // ...

// Font IDs.
#define FONT_ID_SMALL_FONT  0x1B7EU
// ...

// X-macro — iterate all fonts:
#define ESP3D_FONTS_LIST                                      \
    XFONT(small_font, SMALL_FONT, FONT_ID_SMALL_FONT) \
    // ...
```

### `esp3d_theme_palettes.h`

Fest einkompilierte Ersatzwerte für die Farbpaletten, die verwendet werden, wenn die Partition fehlt oder beschädigt ist. Aus derselben `themes_default.ini` generiert, die zum Erstellen der Paletten-Blobs verwendet wird — die beiden können niemals voneinander abweichen.

```c
#define ESP3D_THEME_PALETTE_COUNT  4U
#define ESP3D_THEME_TOKEN_COUNT   26U

#define ESP3D_THEME_PALETTE_ID_THEME1  0x...U
// ...

// Brace initializer for ThemeTokens[4] — field order matches TOKEN_ORDER.
#define ESP3D_THEME_PALETTES_FALLBACK_INIT { \
    { 0xRRGGBBAA, /* ... 26 tokens */ },  /* theme1 */ \
    /* theme2, theme3, theme4 ... */       \
}
```

### `esp3d_sound_defaults.h`

Wird nach `build/<variant>/` geschrieben und nach `main/modules/buzzer/` kopiert. Aus derselben `resources/sounds/sounds_default.ini` wie der Partitions-Blob generiert, damit die fest einkompilierten Ersatzklänge und der Blob nicht voneinander abweichen können. Die Slots werden in der Reihenfolge von `sound_defs.EVENT_ORDER` ausgegeben, die mit der Enum-Reihenfolge von `ESP3DSoundEvent` übereinstimmen muss.

```c
#define ESP3D_SOUND_BLOB_ID 0x...U
#define ESP3D_SOUND_EVENT_COUNT <N>U
#define ESP3D_SOUND_SLOT_EVENTS_MAX 24U

// ESP3DSoundSlot[ESP3D_SOUND_EVENT_COUNT], in ESP3DSoundEvent order:
// { note_count, reserved, { {freq_hz, duration_ms}, ... } }
#define ESP3D_SOUND_DEFAULTS_INIT { ... }
```

### `esp3d_lang_packs.h`

djb2-IDs für die drei Sprach-Slot-Positionen im Schriftartenverzeichnis der Partition.

```c
#define ESP3D_LANG_SLOT_COUNT  3U
#define ESP3D_LANG_SLOT_SIZE   <N>U

#define ESP3D_LANG_SLOT_ID_LANG1  0x...U
#define ESP3D_LANG_SLOT_ID_LANG2  0x...U
#define ESP3D_LANG_SLOT_ID_LANG3  0x...U

#define ESP3D_LANG_SLOT_IDS_INIT { \
    ESP3D_LANG_SLOT_ID_LANG1,      \
    ESP3D_LANG_SLOT_ID_LANG2,      \
    ESP3D_LANG_SLOT_ID_LANG3       \
}
```

---

## 12. Verwendungsreferenz

### Normaler Firmware-Build (automatisch über `build_mgr.py`)

```
idf.py build
  └─ board's build_scripts/common.py
       ├─ generate_resources.py   -> partition binary + C headers + manifest
       └─ package_user_resources_kit.py  -> distributable kit folder
```

### Icons/Schriften über SD-Karte anpassen (Repo erforderlich)

```bash
# Place replacement PNGs (same filename) in ~/my_icons/
python tools/build_scripts/generate_user_resources.py \
    --variant 8mb_wifi_grblhal \
    --resolution res_480_320 \
    --partition-csv boards/dlc32_max_lcd/partitions_8mb.csv \
    --overrides ~/my_icons/ \
    --build-name DLC32_MAX_LCD_8MB_wifi_grblhal \
    --out ui_resources.bin
# Copy ui_resources.bin to SD card root, insert, power on.
```

### Anpassen über das distributierbare Kit (kein Repo erforderlich)

```bash
# Unzip the ui_resources_kit for your board variant.
# Place replacement files in overrides/
python build_ui_resources_from_manifest.py \
    --manifest ui_resources_manifest_8MB_wifi_grblhal.json \
    --defaults defaults/ \
    --overrides overrides/ \
    --out ui_resources.bin
# Copy ui_resources.bin to SD card root, insert, power on.
```

### Ein einzelnes Icon patchen (ohne vollständigen Neuaufbau)

```bash
python tools/build_scripts/generate_single_resource.py image \
    --name wifi_client \
    --png ~/my_wifi.png \
    --manifest build/8mb_wifi_grblhal/ui_resources_manifest_8MB_wifi_grblhal.json
# Copy wifi_client.bin to SD card /esp3dres/ — firmware patches slot on next boot.
```

### Partitionsgröße für ein neues Board abschätzen

```bash
python tools/build_scripts/generate_resources.py \
    --variant 8mb_wifi_grblhal \
    --resolution res_800_480
# Output: "Recommended size: NNNN bytes (0xNNNN) — use in partitions_*.csv"
```

---

## 13. Abhängigkeiten und Beziehungen

### Interne Abhängigkeiten (im selben Verzeichnis `tools/build_scripts/`)

| Modul | Verwendet von | Zweck |
|--------|---------|---------|
| `lv_font_c_parser.py` | `generate_resources.py`, `generate_user_resources.py`, `build_ui_resources_from_manifest.py`, `generate_single_resource.py` | Parst die `.c`-Ausgabe von lv_font_conv in ein strukturiertes Schriftobjekt |
| `font_blob.py` | Wie oben | Serialisiert die geparste Schrift in einen positionunabhängigen `FNT1`-Binär-Blob |
| `theme_palettes.py` | `generate_resources.py`, `generate_user_resources.py`, `build_ui_resources_from_manifest.py`, `package_user_resources_kit.py` | Lädt, überlagert, serialisiert und formatiert Farbpaletten von Designs |
| `lang_packs.py` | `generate_resources.py`, `generate_user_resources.py`, `build_ui_resources_from_manifest.py` | Lädt und serialisiert `.lng`-Dateien von Sprachpaketen; definiert `LANG_SLOT_COUNT` / `LANG_SLOT_SIZE` |
| `sound_defs.py` | `generate_resources.py`, `generate_user_resources.py`, `build_ui_resources_from_manifest.py`, `package_user_resources_kit.py` | Lädt `sounds_default.ini`, wendet eine partielle `esp3dsound.ini` an, prüft die Grenzen und erstellt den Sounds-Blob; definiert `EVENT_ORDER`, `MAX_NOTES`, `SLOT_EVENTS_MAX`, `SOUNDS_SLOT_SIZE` |
| `font_opts.py` | `package_user_resources_kit.py` | Parst `Opts:`-Kommentare in `.c`-Dateien, um die Namen der TTF-Quelldateien für die Zusammenstellung des Kits zu ermitteln |
| `build_mgr.py` | — | Ruft `generate_resources.py` und `package_user_resources_kit.py` als Bauschritte auf |

### Externe Abhängigkeiten

| Werkzeug | Quelle | Erforderlich für |
|------|--------|-------------|
| `LVGLImage.py` | `components/lvgl/scripts/` | PNG-zu-LVGL-BIN-Konvertierung (alle Generatoren) |
| Pillow (Python) | `pip install Pillow` | Validierung der PNG-Abmessungen in `build_ui_resources_from_manifest.py` und `generate_single_resource.py` |
| `partitions_*.csv` | `boards/<board>/` | Partitionsgrößen-Budget, das von allen Partitions-Generatoren gelesen wird |

### Beziehung zur Firmware-Laufzeit

Die von diesem Modul erzeugten C-Header werden vom UI-Ressourcen-Loader per `#include` eingebunden. Das Partitions-Binary wird beim Booten mithilfe des ID-basierten Verzeichnisses von `esp3d_resources_init()` gemappt.

```mermaid
graph LR
    GR["generate_resources.py"]
    H1["esp3d_ui_offsets.h"]
    H2["esp3d_theme_palettes.h"]
    H3["esp3d_lang_packs.h"]
    BIN["ui_resources Flash-Partition"]
    RES["esp3d_resources.cpp\n(main/display/)"]
    UI["UIManager und Ansichten\n(main/display/)"]

    GR -->|"sendet"| H1
    GR -->|"sendet"| H2
    GR -->|"sendet"| H3
    GR -->|"schreibt"| BIN

    H1 -->|"#include"| RES
    H2 -->|"#include"| RES
    H3 -->|"#include"| RES
    BIN -->|"SPI-Flash wird beim Booten gelesen\nVerzeichnisssuche anhand der ID"| RES
    RES -->|"lv_img_dsc_t, lv_font_t,\nDesign-Tokens, Sprachtexte"| UI
```

> **Verwandte Module:**
> - [Build Management Scripts](tools_build_scripts_build_management.md) — `build_mgr.py` und `validate_build_scripts.py`, die dieses Modul umhüllen.
> - [Tools Resource Generation](tools_resource_generation.md) — Schrift- und Bildkonverter (`ttf_to_fnt.py`, `font_c_to_fnt.py`, `image_c_to_bin.py`), die in das Kit eingebunden sind.
> - [UI Framework and Screens](UI_Framework_and_Screens.md) — `esp3d_resources.cpp`, das die Partition zur Laufzeit liest.
> - [Board Support Packages](Board_Support_Packages.md) — das board-spezifische `build_scripts/common.py`, das dieses Modul aufruft und `--board-resources` übergibt.
