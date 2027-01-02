---
title: "Tools: Ressourcenerzeugung"
---

# Tools: Ressourcenerzeugung

Offline-Werkzeuge für Entwickler zur Erzeugung, Konvertierung und Prüfung der
drei Kategorien von UI-Assets, die die Firmware zur Laufzeit verwendet:
**Schriften**, **Bilder** und **Sprachpakete**.

Diese Skripte laufen auf einem Host-PC, nicht auf dem ESP32. Sie erzeugen
Binärdateien, die entweder in die Partition `ui_resources` geflasht oder über
den auf SD-Karten-Updates bezogenen Aktualisierungsablauf bereitgestellt werden,
der in
[`docs/ui_resources/development.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md)
dokumentiert ist.

---

## Modulübersicht

```
tools/
├── fonts/                        # Font conversion tools
│   ├── font_c_to_fnt.py          # LVGL .c  → .fnt blob (cross-check path)
│   └── ttf_to_fnt.py             # TTF/OTF  → .fnt blob (primary authoring path)
├── images/                       # Image conversion tools
│   └── image_c_to_bin.py         # LVGL image .c → .bin (cross-check path)
├── images_converter/             # Snapshot diagnostic tools
│   ├── raw2png.py                # Single ESP32 .raw snapshot → PNG
│   └── raws2pngs.py              # Batch wrapper around raw2png.py
└── language_packs/               # Localisation tooling
    ├── audit_translations.py     # Detect unused / undefined translation IDs
    └── build_template.py         # Generate template.lng from *_defs.inc
```

Drei Werkzeugfamilien, drei Asset-Arten:

| Familie | Asset-Art | Laufzeit-Konsument |
|--------|-----------|-----------------|
| `fonts/` | `.fnt`-Binär-Blob | `esp3d_resources.cpp` → LVGL-Font-Loader |
| `images/` + `images_converter/` | `.bin`-Bild / PNG-Snapshot | UI-Symbole; Debug des Bildschirm-Snapshots |
| `language_packs/` | `.lng` / `template.lng` | `ESP3DTranslationService` |

---

## Architektur

```mermaid
graph TD
    subgraph Host["Host-PC-Tools (tools_resource_generation)"]
        subgraph FT["fonts/"]
            ttf_to_fnt["ttf_to_fnt.py\n(FreeType + fontTools)"]
            font_c_to_fnt["font_c_to_fnt.py\n(lv_font_conv-Gegenprüfung)"]
        end
        subgraph IMG["images/"]
            img_c_to_bin["image_c_to_bin.py\n(LVGL .c → .bin)"]
        end
        subgraph IC["images_converter/"]
            raw2png["raw2png.py\n(ESP32-Snapshot → PNG)"]
            raws2pngs["raws2pngs.py\n(Batch-Wrapper)"]
        end
        subgraph LP["language_packs/"]
            build_template["build_template.py\n(→ template.lng)"]
            audit_translations["audit_translations.py\n(Codebasis-Prüfung)"]
        end
    end

    subgraph BS["tools/build_scripts (benachbartes Modul)"]
        lv_font_c_parser["lv_font_c_parser.py"]
        font_blob["font_blob.py"]
        generate_resources["generate_resources.py\n(Haupt-Pipeline)"]
        pkg_kit["package_user_resources_kit.py"]
    end

    subgraph SRC["Quellressourcen"]
        TTF["TTF / OTF / WOFF\nSchriftartdateien"]
        LV_C_FONT["lv_font_conv .c\nSchriftartdateien"]
        LV_C_IMG["LVGL-Bilder als .c\nDateien"]
        RAW_FILES["ESP32 .raw\nSnapshot-Dateien"]
        DEFS_INC["*_defs.inc\nÜbersetzungsmakros"]
        SRC_CODE["C++-Quelldateien\n(Verwendungen von ESP3DLabel::)"]
    end

    subgraph FW["Firmware / Partition"]
        FNT_BLOB[".fnt-Blob\n(Partition ui_resources)"]
        BIN_BLOB[".bin-Image-Blob"]
        LNG_TEMPLATE["template.lng\n(im Kit enthalten)"]
        LNG_PACK[".lng-Sprachpaket\n(SD-Karte / Flashen)"]
        PNG_OUT["PNG-Bild\n(Debug-Ansicht)"]
    end

    TTF --> ttf_to_fnt
    LV_C_FONT --> font_c_to_fnt
    LV_C_FONT --> lv_font_c_parser

    lv_font_c_parser --> font_c_to_fnt
    lv_font_c_parser --> ttf_to_fnt
    font_blob --> font_c_to_fnt
    font_blob --> ttf_to_fnt

    font_c_to_fnt --> FNT_BLOB
    ttf_to_fnt --> FNT_BLOB
    FNT_BLOB --> generate_resources

    LV_C_IMG --> img_c_to_bin
    img_c_to_bin --> BIN_BLOB

    RAW_FILES --> raw2png
    raw2png --> PNG_OUT
    raws2pngs --> raw2png

    DEFS_INC --> build_template
    DEFS_INC --> audit_translations
    SRC_CODE --> audit_translations
    build_template --> LNG_TEMPLATE
    LNG_TEMPLATE --> LNG_PACK

    pkg_kit --> LNG_TEMPLATE
```

---

## Komponenten-Gruppen

### 1. Font-Werkzeuge (`tools/fonts/`)

Erzeugen `.fnt`-Binär-Blobs, die in der Partition `ui_resources` registriert
und zur Laufzeit von `esp3d_resources.cpp` geladen werden.
Siehe [development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) für die Spezifikation des Blob-Formats und
[ui_resources_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md) für den End-to-End-Workflow.

Beide Werkzeuge teilen sich dasselbe Ausgabeformat über das gemeinsame
Bibliothekspaar aus [tools_build_scripts.md](tools_build_scripts.md):

| Gemeinsame Bibliothek | Rolle |
|------------|------|
| `lv_font_c_parser.py` | Parst `lv_font_conv`-generierte `.c`-Dateien in eine `ParsedFont`-Struktur |
| `font_blob.py` | Serialisiert ein `ParsedFont` in den Binär-Blob `.fnt` |

Die Werkzeuge finden diese Dateien automatisch: Zuerst wird in
`tools/build_scripts/` gesucht, dann wird auf dasselbe Verzeichnis
zurückgegriffen (flaches `ui_resources_kit`-Layout, erzeugt von
`package_user_resources_kit.py`).

#### `font_c_to_fnt.py` — LVGL C → .fnt

Konvertiert eine vorhandene `lv_font_conv`-generierte `.c`-Datei **direkt** in
einen `.fnt`-Blob ohne Manifest-Eintrag oder Node.js-Toolchain. Ihre
Hauptverwendung ist als **Vergleichsreferenz** gegenüber `ttf_to_fnt.py`.

```bash
python font_c_to_fnt.py --c orbitron_10.c --out orbitron_10.fnt
```

**Ablauf:**

```mermaid
flowchart LR
    A[".c-Datei\n(Ausgabe von lv_font_conv)"] --> B["parse_font_c_file()\nlv_font_c_parser.py"]
    B --> C["ParsedFont\nStruktur"]
    C --> D["build_font_blob()\nfont_blob.py"]
    D --> E[".fnt-Binär-Blob"]
```

#### `ttf_to_fnt.py` — TTF/OTF → .fnt

TTF/OTF/WOFF → `.fnt`-Konverter in reinem Python mit **FreeType** für die
Rasterisierung und **fontTools** für das GPOS-Kerning. Kein Node.js und kein
`lv_font_conv` erforderlich. Unterstützt das Zusammenführen mehrerer
Quell-Schriften zu einer einzigen Ausgabe (z. B. Orbitron für Text-Glyphen +
FontAwesome für Icon-Glyphen).

```bash
# Single font
python ttf_to_fnt.py --font Orbitron-Bold.ttf --range "32-126,176,192-253" \
    --size 10 --bpp 4 --out orbitron_10.fnt

# Merged: icon subset from a second font in the same .fnt
python ttf_to_fnt.py --size 14 --bpp 4 \
    --font Orbitron-Bold.ttf   --range "32-126,176,192-253" \
    --font FontAwesome.woff    --range "61451,61452,61787" \
    --out orbitron_14.fnt
```

Wichtige Implementierungsdetails, byte-genau verifiziert gegen `lv_font_conv`:

| Detail | Implementierung |
|--------|---------------|
| FreeType-Ladeflags | `FT_LOAD_FORCE_AUTOHINT \| FT_LOAD_TARGET_LIGHT` |
| Vorschubbreite | `linearHoriAdvance / 65536 * 16` (ohne Hinting, 1/16 px Festkommawert) |
| `line_height` / `base_line` | Aus den gerenderten Ink-Extents abgeleitet, nicht aus den Metriken der Schriftart |
| `underline_position/thickness` | Metriken in Design-Einheiten, abgeschnitten in Richtung Null |
| Cmap-Aufteilung | DP-Algorithmus aus `cmap_build_subtables.js` von `lv_font_conv` portiert |
| Kerning-Quelle | GPOS PairPos Format 1 & 2 über fontTools (nicht die veraltete `kern`-Tabelle) |
| Glyphen-Packung | Enge Zeilen, am Byte ausgerichteter Glyphenstart (`stride=1`, `align=1`) |
| Zusammenführen mehrerer Schriften | Frühere `--font`-Argumente gewinnen bei doppelten Codepoints; Glyphen-IDs sind global und nach Codepoint sortiert |

**Ablauf:**

```mermaid
flowchart TD
    A["Quellenschriften\n(TTF/OTF/WOFF)\n+ Codepoint-Bereiche"] --> B["FreeType\nrasterize_glyph()"]
    B --> C["glyph_bitmap\n(gepackte Abtastwerte)"]
    B --> D["GlyphDsc-Liste"]
    A --> E["fontTools\ngpos_kern_pairs()"]
    E --> F["kern_pairs-Dict\n(auf px skaliert)"]
    D --> G["_split_cmap_blocks()\nDP: byte-minimale Partition\nformat0_tiny / format0 / sparse_tiny"]
    G --> H["CmapEntry-Liste"]
    C & D & H & F --> I["ParsedFont\nstruct"]
    I --> J["build_font_blob()\nfont_blob.py"]
    J --> K[".fnt-Binary-Blob"]
```

---

### 2. Bild-Tools (`tools/images/`)

#### `image_c_to_bin.py` — LVGL-Bild .c → .bin

Wandelt eine LVGL-`.c`-Datei mit `lv_image_dsc_t` in den 12 Byte langen Header
plus die rohen Pixeldaten als `.bin` um, wie sie `LVGLImage.py --ofmt BIN`
erzeugen würde. Anwendungsfall: **Diff-Prüfung** eines eingecheckten `.c`-Icons
gegen das zugehörige Quell-PNG, ohne die gesamte Icon-Pipeline neu
auszuführen.

```bash
python image_c_to_bin.py --c back_b.c --out back_b.bin
```

**Aufbau des Binär-Headers (12 Byte, little-endian):**

```
Offset  Size  Field
  0       1   magic  = 0x19
  1       1   cf     (color format code, see table below)
  2       2   flags  (u16)
  4       2   w      (u16, pixels)
  6       2   h      (u16, pixels)
  8       2   stride (u16, bytes per row)
 10       2   reserved
 12       ?   raw pixel data (palette + pixels for indexed; pixels only otherwise)
```

Unterstützte `LV_COLOR_FORMAT_<NAME>`-Werte:
`UNKNOWN`, `RAW`, `RAW_ALPHA`, `L8`, `I1`–`I8`, `A1`–`A8`, `ARGB8888`,
`XRGB8888`, `RGB565`, `ARGB8565`, `RGB565A8`, `RGB888`.

---

### 3. Bild-Converter-Tools (`tools/images_converter/`)

Diese Tools befassen sich mit **Bildschirm-Snapshots**, die von der Firmware
zur Laufzeit aufgenommen werden (ausgelöst über die Factory-App oder
Debug-Hooks) und auf der SD-Karte als `.raw`-Dateien gespeichert werden. Die
Aufnahmeseite finden Sie in den board-spezifischen Factory-`gfx.c`-Dateien bei
`gfx_snapshot_begin` / `gfx_snapshot_end`.

#### `raw2png.py` — Einzel-Snapshot-Converter

`ESP32RawConverter` kapselt die gesamte Konvertierungs-Pipeline; `main()`
stellt die CLI bereit.

```bash
python raw2png.py screen.raw                   # → screen.png
python raw2png.py screen.raw -o debug.png      # explicit output name
python raw2png.py -d ./screenshots/            # built-in batch mode
```

**ESP32 RAW-Dateiformat:**

```
Offset  Size  Field
  0       4   Signature: b'E3D\x00'
  4       4   Width   (uint32 LE)
  8       4   Height  (uint32 LE)
 12       4   Format  (uint32 LE): 0 = RGB565, 1 = RGB888
 16       4   Reserved
 20       ?   Pixel data
              RGB565: 2 bytes/pixel  → total = w × h × 2
              RGB888: 4 bytes/pixel  → total = w × h × 4
```

**RGB565 → RGB888-Konvertierung:**

```mermaid
flowchart LR
    A["RGB565\nuint16 numpy-Array"] --> B["Bit extrahieren\nR5 = px >> 11\nG6 = px >> 5 & 0x3F\nB5 = px & 0x1F"]
    B --> C["Bit erweitern\nR8 = R5<<3 | R5>>2\nG8 = G6<<2 | G6>>4\nB8 = B5<<3 | B5>>2"]
    C --> D["numpy stack\nHxWx3 uint8"]
    D --> E["PIL Image\n→ PNG"]
```

#### `raws2pngs.py` — Stapelverarbeitung

`BatchRawProcessor` ruft `raw2png.py` als Unterprozess für jede `.raw`-Datei auf,
die im konfigurierten Eingabeverzeichnis gefunden wird.

```bash
python raws2pngs.py                            # convert raw/ → png/
python raws2pngs.py --script ../raw2png.py     # custom script path
python raws2pngs.py --list                     # list files, no conversion
python raws2pngs.py --clean                    # remove all PNG output
```

**Erwartete Verzeichnisstruktur:**

```
working_dir/
├── raw/         ← input .raw files (copied from SD card)
│   ├── snap_001.raw
│   └── snap_002.raw
├── png/         ← output PNGs (auto-created)
│   ├── snap_001.png
│   └── snap_002.png
├── raw2png.py
└── raws2pngs.py
```

---

### 4. Sprachpaket-Tools (`tools/language_packs/`)

Das Übersetzungssystem der Firmware stützt sich auf zwei Artefakte:

- **`*_defs.inc`-Dateien** — definieren jeden `ESP3DLabel`-Enum-Wert zusammen mit
  seinem englischen Standardtext über die `ESP3D_TR_DEF(label, id, "text")`-Makros.
- **`.lng`-Sprachpaketdateien** — Schlüssel-Wert-Dateien (`l_<id>=<translated text>`),
  die zur Laufzeit von `ESP3DTranslationService` geladen werden.

Für die Laufzeitarchitektur siehe `ESP3DTranslationService` in
[Core_Platform_&_Infrastructure.md](Core_Platform_and_Infrastructure.md).

#### Bereiche der Übersetzungs-IDs

| Bereich | Kategorie | Quelldatei |
|-------|----------|-------------|
| `0 – 499` | Übersetzungen der Core-Weboberfläche | `esp3d_translations_defs.inc` |
| `500 – 999` | Übersetzungen des CNC-Systems | `esp3d_system_translations_defs.inc` |
| `1000+` | Übersetzungen der Ziel-Firmware | `esp3d_target_translations_defs.inc` (eine pro Ziel) |

> **Hinweis zum Zielbereich:** Mehrere Ziel-`.inc`-Dateien können dieselben
> IDs aus dem `1000`-Bereich mit identischem Label/Text wiederverwenden, da
> jeweils nur ein CNC-Ziel kompiliert wird. `build_template.py` führt alle
> Ziele in der Vorlage zusammen (identische Einträge werden dedupliziert, bei
> Konflikten wird ein Fehler gemeldet), damit eine einzelne `.lng`-Datei für
> jeden Firmware-Build verwendet werden kann.

**a14-Beschriftungen:** `template.lng` und `migration_map.txt` wurden mit den neuen Beschriftungen neu erzeugt, zum Beispiel `factory_reboot` / `confirm_factory_reboot` (l_109–110), die Beschriftungen für die Radempfindlichkeit (`jog_wheel_sensitivity`, `wheel_sens_off/low/medium/high`, l_111–115), die Hinweise zu Eingabeüberlauf und verlorenen Zeilen (`input_overflow_title`, `input_overflow_msg`, `low_memory_cmd_dropped`, `controller_restarted`, `buffer_full_lines_lost`, `cnc_responses_lost`, `cnc_lines_not_sent`, l_116–122), die Beschriftungen der Einheiten (`unit_per_min`, `unit`, l_561–562), `probe_tool_change_hint`, `show_all_axes`, `jog_position_unit` (l_563–565) und die Nachrichten des FluidNC-Werkzeugwechslers (`tool_change_no_atc`, `tool_change_no_atc_m6_off`, `tool_change_reading_config`, l_1007–1009).

#### `build_template.py` — `template.lng` generieren

```bash
cd tools/language_packs
python build_template.py
# → template.lng        (for distribution to translators)
# → migration_map.txt   (label → numeric ID lookup aid)
```

**Ablauf:**

```mermaid
flowchart TD
    A["*_defs.inc-Dateien\n(Kern + System + alle Targets)"] --> B["parse_defs_file()\nESP3D_TR_DEF-Regex\nüberspringt // Kommentare"]
    B --> C["Alle Einträge (label, id, text)\nüber alle Dateien zusammengeführt"]
    C --> D["validate_entries()\nwarnt bei Lücken im ID-Bereich"]
    D --> E["generate_template()\nnach ID sortieren\nidentische Target-Einträge entfernen\nFehler bei widersprüchlichen IDs"]
    E --> F["template.lng\nAbschnitte [translations] + [info]"]
    E --> G["migration_map.txt\nlabel = l_ID"]
```

**Struktur der Ausgabe `template.lng`:**

```ini
[translations]
# Core translations (0-499)
l_0=English
l_1=Settings
...
# System translations (500-999)
l_500=Position
...
# Target translations (1000+)
l_1000=FluidNC
...

[info]
code=<code>
name=<name>
target_slot=<1|2|3>
creator=<creator>
creation_date=<creation_date>
maintainer=<maintainer>
last_update=<last_update>
target_language=<target_language>
target_version=3.0
```

#### `audit_translations.py` — Übersetzungsprüfung der Codebasis

Erkennt vier Klassen von Problemen durch Abgleich der Definitionsdateien mit
allen C++/C/H-Quelldateien unter `main/`:

| Problemklasse | Beschreibung | Exit-Code |
|------------|-------------|------|
| **Ungenutzt** | `ESP3D_TR_DEF`-Eintrag ohne `ESP3DLabel::xxx` im Quellcode | 0 (Warnung) |
| **Nicht definiert** | `ESP3DLabel::xxx` im Quellcode, aber nicht in `.inc` vorhanden | 1 (Fehler) |
| **Doppelte IDs** | Gleiche numerische ID in zwei verschiedenen `ESP3D_TR_DEF`-Einträgen | 1 (Fehler) |
| **Doppelte Texte** | Gleicher englischer Standardtext in mehreren Einträgen (kann beabsichtigt sein) | 0 (Info) |

```bash
cd tools/language_packs
python audit_translations.py                        # default paths
python audit_translations.py \
    --main-dir ../../main --defs-dir ../../main/display
python audit_translations.py -o report.txt          # save report
python audit_translations.py -e unused.csv          # export unused IDs to CSV
```

Der Scanner überspringt absichtlich:
- Zeilen, die mit `//`, `/*` oder `*` beginnen (Kommentare)
- Zeilen, die mit `#define` beginnen (Makro-Definitionsstellen)
- Labels `unknown_index` und `label` (Enum-Sentinels)
- Zeilen, die `ESP3D_TR_DEF` enthalten (Definitionsstellen, keine Verwendungsstellen)

**Datenfluss prüfen:**

```mermaid
flowchart TD
    A["*_defs.inc-Dateien"] --> B["parse_all_definitions()\nfind_defs_files() Durchlauf"]
    B --> C["Definitions-Dictionary\nlabel → TranslationDef"]

    D["main/-Quellbaum\n.cpp .c .h .inc"] --> E["scan_directory_for_usage()\nESP3DLabel::\\w+ Regex\nKommentare & Defines überspringen"]
    E --> F["Verwendungs-Dictionary\nlabel → list[TranslationUsage]"]

    C & F --> G["find_unused_translations()\ndefined_labels − used_labels"]
    C & F --> H["find_undefined_usages()\nused_labels − defined_labels"]
    C --> I["find_duplicate_ids()\nnach numerischer ID gruppieren"]
    C --> J["find_duplicate_texts()\nnach normalisiertem Text gruppieren"]

    G & H & I & J --> K["generate_report()"]
    K --> L["Konsole / .txt-Datei\nexit 0 oder 1"]
```

---

## Abhängigkeitsübersicht

```mermaid
graph LR
    subgraph This["tools_resource_generation"]
        ttf["ttf_to_fnt.py"]
        fc2fnt["font_c_to_fnt.py"]
        ic2bin["image_c_to_bin.py"]
        r2p["raw2png.py"]
        r2ps["raws2pngs.py"]
        bt["build_template.py"]
        at["audit_translations.py"]
    end

    subgraph BS["tools_build_scripts"]
        parser["lv_font_c_parser.py"]
        blob["font_blob.py"]
    end

    subgraph Ext["Externe Python-Bibliotheken"]
        FT["freetype-py"]
        FTL["fontTools"]
        PIL["Pillow"]
        NP["numpy"]
    end

    subgraph FWSrc["Firmware-Quellcode"]
        DEFS["*_defs.inc\n(Übersetzungsmakros)"]
        SRC["main/ C++-Quellcode\n(ESP3DLabel:: Verwendungen)"]
    end

    fc2fnt --> parser & blob
    ttf --> parser & blob & FT & FTL
    r2p --> PIL & NP
    r2ps --> r2p
    bt --> DEFS
    at --> DEFS & SRC
```

---

## Integration in die Haupt-Ressourcen-Pipeline

Diese Tools sind **Hilfsmittel zum Erstellen und Debuggen**, nicht Teil der
automatisierten Build-Pipeline. Die Beziehung zur Haupt-Pipeline in
[tools_build_scripts.md](tools_build_scripts.md):

```mermaid
sequenceDiagram
    participant Dev as Entwickler
    participant ttf as ttf_to_fnt.py
    participant fc2f as font_c_to_fnt.py
    participant gen as generate_resources.py<br/>(build_scripts)
    participant fw as Firmware<br/>(Partition ui_resources)

    Note over Dev,fw: Arbeitsablauf zur Erstellung und Überprüfung von Schriftarten
    Dev->>ttf: python ttf_to_fnt.py --font F.ttf ...
    ttf-->>Dev: orbitron_10.fnt (Kandidat)
    Dev->>fc2f: python font_c_to_fnt.py --c orbitron_10.c
    fc2f-->>Dev: orbitron_10.fnt (Referenz aus .c)
    Note over Dev: Beide .fnt-Dateien mit diff vergleichen, um die byte-genaue Übereinstimmung zu überprüfen

    Note over Dev,fw: Produktions-Build (automatisiert, CI)
    Dev->>gen: python generate_resources.py --variant ...
    Note over gen: liest resources_config.py<br/>verwendet lv_font_c_parser + font_blob<br/>für alle konfigurierten Schriftarten/Bilder
    gen-->>fw: ui_resources.bin (auf das Gerät geflasht)
```

Für Sprachpakete:

```mermaid
sequenceDiagram
    participant Dev as Entwickler
    participant at as audit_translations.py
    participant bt as build_template.py
    participant Tr as Übersetzer
    participant SD as SD-Karte / Flashen

    Dev->>at: python audit_translations.py
    at-->>Dev: Bericht: unbenutzte / nicht definierte IDs
    Note over Dev: Fehler in *_defs.inc oder im Quellcode beheben, committen

    Dev->>bt: python build_template.py
    bt-->>Dev: template.lng + migration_map.txt
    Dev->>Tr: template.lng verteilen
    Tr->>Tr: Übersetzungen eintragen → fr.lng
    Tr->>SD: Über den Update-Workflow mit SD-Karte bereitstellen
```

---

## Schnellreferenz

### Font-Tools

```bash
# TTF → .fnt  (primary authoring path; no Node.js required)
python tools/fonts/ttf_to_fnt.py \
    --font Orbitron-Bold.ttf --range "32-126,176,192-253" \
    --size 10 --bpp 4 --out orbitron_10.fnt

# LVGL .c → .fnt  (cross-check / reference, no Node.js required)
python tools/fonts/font_c_to_fnt.py \
    --c resources/fonts/res_320_240/orbitron_10.c \
    --out orbitron_10_ref.fnt
```

### Bildwerkzeuge

```bash
# LVGL image .c → .bin  (cross-check against source PNG)
python tools/images/image_c_to_bin.py --c resources/icons/back_b.c
```

### Snapshot-Konverter

```bash
# Single file
python tools/images_converter/raw2png.py snap_001.raw

# Batch (run from images_converter/; expects a raw/ sub-directory)
python tools/images_converter/raws2pngs.py
```

### Werkzeuge für Sprachpakete

```bash
cd tools/language_packs
python build_template.py                           # generate template.lng
python audit_translations.py                       # audit the whole codebase
python audit_translations.py -o audit_report.txt   # save report to file
python audit_translations.py -e unused.csv         # export unused IDs to CSV
```

---

## Verwandte Dokumentation

| Dokument | Thema |
|----------|-------|
| [development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) | Binäres Blob-Format `.fnt` / `.bin`, Layout der Partition `ui_resources`, vollständige Build-Pipeline |
| [ui_resources_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md) | End-to-End-Anleitung: Icons und Schriftarten hinzufügen/ändern, die Partition neu generieren und flashen |
| [tools_build_scripts.md](tools_build_scripts.md) | `generate_resources.py`, `resources_config.py`, `package_user_resources_kit.py` |
| [theme_palette.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) | System der Farb-Tokens (eigener Ressourcentyp in derselben Partition) |
| [ui_style_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) | LVGL-Stil-System; wo generierte Icons und Schriftarten angewendet werden |
| [Core_Platform_&_Infrastructure.md](Core_Platform_and_Infrastructure.md) | Laufzeit von `ESP3DTranslationService` (Konsument von Sprachpaketen) |
