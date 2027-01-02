---
title: "esp32s3_bzm_tft35_gt911_factory_app_tools"
---

# esp32s3_bzm_tft35_gt911_factory_app_tools

Python-Dienstprogramme auf der Host-Seite für die Werksanwendung des **ESP32-S3 BZM TFT 3.5″ GT911**. Diese vier Skripte decken den vollständigen Werksablauf ab: das Flashen der Firmware auf das Gerät, das Erzeugen von Bitmap-Schriften für das Werksdisplay und das Zurückkonvertieren von Bildschirm-Snapshots vom Gerät in Standardbilder auf einem PC.

Alle Skripte laufen auf einem Entwickler-Arbeitsplatz (Linux, macOS oder Windows) und erfordern **Python 3** mit den in den einzelnen Abschnitten aufgeführten Paketen.

---

## Übersicht

| Skript | Zweck | Wichtigste Abhängigkeit |
|---|---|---|
| `flash_all.py` | Flash-Controller für mehrere Modi (Recovery / vollständig / nur Firmware) | `esptool`, `pyserial` |
| `flash_factory.py` | Nur die Werkspartition flashen | `esptool`, `pyserial` |
| `generate_font/generate_font.py` | C-Quellcode für Bitmap-Schriften aus einer TTF-Datei erzeugen | `Pillow` |
| `raw2png/snap2png.py` | RGB565-Snapshot-Dateien vom Gerät in PNG konvertieren | `Pillow` |

Diese Skripte sind boardspezifische Anpassungen des gemeinsamen Werkswerkzeug-Musters, das von allen Boards in diesem Repository verwendet wird. Die entsprechenden Tools auf anderen Boards finden Sie in [`pibot_pendant_v1_0_factory_app_tools.md`](pibot_pendant_v1_0_factory_app_tools.md) und [`esp32s3_8048s070c_factory_app_tools.md`](esp32s3_8048s070c_factory_app_tools.md).

---

## Speicherort des Moduls

```
boards/esp32s3_bzm_tft35_gt911/Factory/tools/
├── flash_all.py
├── flash_factory.py
├── generate_font/
│   └── generate_font.py
└── raw2png/
    └── snap2png.py
```

---

## Architektur

### Position im Factory-Ökosystem

```mermaid
graph TD
    subgraph "Host (Arbeitsplatz des Entwicklers)"
        FA[flash_all.py]
        FF[flash_factory.py]
        GF[generate_font.py]
        S2P[snap2png.py]
    end

    subgraph "esp32s3_bzm_tft35_gt911_factory_app"
        MAIN[factory_app_main]
        DISP[factory_app_display\ngfx.c / st7796.c]
        INPUT[factory_app_input]
        STORE[factory_app_storage\nsdcard.c]
    end

    subgraph "ESP32-S3 flash (8 MB)"
        BL[bootloader\n0x1000]
        PT[Partitionstabelle\n0xC000]
        OTA[otadata\n0x10000]
        APP0[app0-Firmware\n0x20000]
        FAPP[Factory-Partition\n0x7A0000]
        FS[Flash-Dateisystem\n0x660000]
    end

    FA -- "esptool write_flash" --> BL
    FA -- "esptool write_flash" --> PT
    FA -- "esptool write_flash" --> FAPP
    FA -- "esptool write_flash" --> APP0

    FF -- "esptool write_flash" --> FAPP

    GF -- "erzeugt C-Quellcode\nfontWxH.c / fontWxH.h" --> DISP

    DISP -- "speichert snap*.raw\nauf SD-Karte" --> STORE
    STORE -- "snap*.raw-Dateien\nauf PC kopiert" --> S2P
    S2P -- "gibt PNG aus" --> HOST_PNG[(PNG-Bilder)]
```

### Komponentenbeziehungen

```mermaid
graph LR
    subgraph "Tools module (dieses Modul)"
        FA[flash_all.py]
        FF[flash_factory.py]
        GF[generate_font.py]
        S2P[snap2png.py]
    end

    subgraph "Geschwistermodule"
        DISP[esp32s3_bzm_tft35_gt911\nfactory_app_display]
        STORE[esp32s3_bzm_tft35_gt911\nfactory_app_storage]
    end

    subgraph "Parent"
        PARENT[esp32s3_bzm_tft35_gt911\nfactory_app]
    end

    PARENT --> FA
    PARENT --> FF
    PARENT --> GF
    PARENT --> S2P

    GF -- "generiert Quellen für" --> DISP
    S2P -- "dekodiert die Ausgabe von" --> DISP
    S2P -- "liest Dateien aus" --> STORE
```

---

## Referenz zur Flash-Map

Alle Flash-Offset sind fest vorgegeben und müssen mit der mit dem Board gelieferten CSV-Datei der Partitionstabelle übereinstimmen. Die Skripte lesen die CSV automatisch ein, um den Offset der Factory-Partition zu ermitteln.

```
0x00001000  bootloader.bin          (44 KB reserved)
0x0000C000  partitions.bin          (partition table)
0x00010000  otadata                 (OTA state, 8 KB)
0x00020000  app0  ← main firmware
0x00660000  flashfs / LittleFS
0x007A0000  factory  ← recovery app  (default, CSV-derived)
```

> Der Factory-Offset ist in den Skripten **nicht hartcodiert**. `find_factory_offset()` durchsucht alle `partitions*.csv`-Dateien, die vom Arbeitsverzeichnis aus erreichbar sind, und extrahiert den Offset aus der Zeile `factory`. Die Konstante `0x7A0000` ist nur ein Fallback für 8-MB-Layouts.

---

## Skripte

### `flash_all.py` — Flash-Controller für mehrere Modi

Kapselt `esptool`, um von einem einzigen Einstiegspunkt aus drei sich gegenseitig ausschließende Flash-Modi zu unterstützen.

#### Flash-Modi

```mermaid
flowchart TD
    START([python flash_all.py]) --> PARSE[Argumente parsen]
    PARSE --> PORT{Port\nspecified?}
    PORT -- Nein --> DETECT[find_esp32_port\nauto-detect via pyserial]
    PORT -- Ja --> OFFSET
    DETECT --> OFFSET[find_factory_offset\nparse partitions*.csv]
    OFFSET --> MODE{Modus?}

    MODE -- "--recovery" --> REC["Files:\n bootloader @ 0x1000\n partitions @ 0xC000\n factory @ CSV offset"]
    MODE -- "--full" --> FULL["Files:\n bootloader @ 0x1000\n partitions @ 0xC000\n factory @ CSV offset\n firmware @ 0x20000"]
    MODE -- "--fw FILE" --> FW["Dateien:\n firmware @ 0x20000"]

    REC --> CHECK[check_file: prüfen, ob alle\nBinärdateien vorhanden sind]
    FULL --> CHECK
    FW --> CHECK

    CHECK -- OK --> FLASH["flash(port, baud, files)\nesptool write_flash"]
    CHECK -- FEHLGESCHLAGEN --> EXIT1([sys.exit 1])
    FLASH -- Erfolg --> EXIT0([sys.exit 0])
    FLASH -- Fehler --> EXIT2([sys.exit 1])
```

#### Wichtigste Funktionen

| Funktion | Signatur | Beschreibung |
|---|---|---|
| `main` | `() → None` | Argumente parsen und Orchestrierung auf oberster Ebene |
| `find_esp32_port` | `() → str\|None` | Durchläuft `serial.tools.list_ports`; erkennt Schlüsselwortmuster von CP210x, CH340 und FTDI |
| `find_factory_offset` | `() → str` | Parst `partitions*.csv` nach dem Sub-Typ `factory`; gibt den Hex-Offset als String oder `"0x7A0000"` zurück |
| `check_file` | `(path, name) → bool` | Prüft, ob eine Binärdatei existiert, und gibt ihre Größe aus |
| `flash` | `(port, baud, files) → bool` | Stellt den `esptool`-Subprozess zusammen und führt ihn aus |

#### Verwendung

```bash
# First-time board setup — flashes bootloader + partition table + factory app
python flash_all.py --recovery

# Full production flash — all partitions plus the main firmware
python flash_all.py --full --fw-file build/firmware.bin

# Development iteration — firmware only (fastest)
python flash_all.py --fw build/firmware.bin

# Explicit port
python flash_all.py --recovery --port /dev/ttyUSB0
python flash_all.py --recovery --port COM3
```

#### Argumente

| Argument | Standard | Beschreibung |
|---|---|---|
| `--port / -p` | automatische Erkennung | Serielle Schnittstelle |
| `--baud` | `460800` | Baudrate für das Flashen |
| `--recovery` | — | Modus: Bootloader + Partitionen + Factory |
| `--full` | — | Modus: alles (erfordert `--fw-file`) |
| `--fw FILE` | — | Modus: nur Firmware bei `APP0_OFFSET` |
| `--fw-file FILE` | — | Pfad zur Firmware-Binärdatei (wird mit `--full` verwendet) |

---

### `flash_factory.py` — Flashen der Factory-Partition

Auf einen einzigen Zweck konzentriertes Skript: flashet eine Binärdatei in die Factory-Partition. Nützlich, wenn die Factory-Anwendung schrittweise weiterentwickelt wird, ohne die Haupt-Firmware oder den Bootloader zu stören.

#### Datenfluss

```mermaid
flowchart TD
    START([python flash_factory.py]) --> PORT{--port\nspecified?}
    PORT -- Nein --> DETECT[find_esp32_port]
    PORT -- Ja --> OFFSET
    DETECT --> OFFSET{--offset\nspecified?}
    OFFSET -- Nein --> CSV[find_factory_offset\nparse partitions*.csv]
    OFFSET -- Ja --> FLASH
    CSV -- gefunden --> FLASH["subprocess: esptool\nwrite_flash offset binary"]
    CSV -- nicht gefunden --> ERR([sys.exit 1\nhint: use --offset])
    FLASH -- Erfolg --> DONE([Fertig])
    FLASH -- Fehler --> SYSEXIT([sys.exit returncode])
```

#### Wichtige Funktionen

| Funktion | Signatur | Beschreibung |
|---|---|---|
| `main` | `() → None` | Einstiegspunkt des kompletten Skripts |
| `find_factory_offset` | `() → str\|None` | Sucht in `PARTITION_CSV_PATTERNS` nach der Zeile `factory`; gibt bei einem Fehler `None` zurück (anders als `flash_all.py`, das einen Standardwert zurückgibt) |
| `find_esp32_port` | `() → str\|None` | Dieselbe USB-UART-Schlüsselworterkennung wie `flash_all.py` |

#### Verwendung

```bash
# Auto-detect everything
python flash_factory.py

# Specify port
python flash_factory.py --port /dev/ttyUSB0

# Custom binary and offset
python flash_factory.py --bin custom_factory.bin --offset 0x7A0000

# Full explicit invocation
python flash_factory.py --port COM4 --baud 921600 --bin installer/factory.bin --offset 0x7A0000
```

#### Argumente

| Argument | Standard | Beschreibung |
|---|---|---|
| `--port / -p` | automatische Erkennung | Serielle Schnittstelle |
| `--bin / -b` | `installer/factory.bin` | Pfad zur Factory-Binärdatei |
| `--baud` | `460800` | Baudrate für das Flashen |
| `--offset / -o` | aus der CSV abgeleitet | Überschreiben der Flash-Adresse |

---

### `generate_font/generate_font.py` — Bitmap-Font-Generator

Wandelt eine TrueType-Font in ein Paar C-Quelldateien (`fontWxH.c` + `fontWxH.h`) um, die direkt in die Factory-Firmware kompiliert werden können. Das Factory-Anzeigesubsystem (siehe [`esp32s3_bzm_tft35_gt911_factory_app_display.md`](esp32s3_bzm_tft35_gt911_factory_app_display.md)) verwendet diese C-Arrays über `gfx_draw_char` / `gfx_draw_string`.

#### Zeichensatz

| Parameter | Wert |
|---|---|
| Erstes Zeichen | `0x20` (Leerzeichen) |
| Letztes Zeichen | `0x7E` (`~`) |
| Zeichen insgesamt | 95 druckbare ASCII-Zeichen |
| Pixelformat | 1 Bit pro Pixel, MSB = linkstes Bit |

#### Rendering-Pipeline

```mermaid
flowchart TD
    INPUT["Input: WxH target cell size\nOptional: path to TTF font"] --> FINDFT

    FINDFT{Font\nspecified?} -- Nein --> SEARCH[find_monospace_font\nsystem font search]
    FINDFT -- Ja --> VALIDATE[Schriftartenpfad überprüfen]
    SEARCH -- gefunden --> SIZE
    VALIDATE --> SIZE[find_best_font_size\nbinary search pt size\nto fit WxH cell]

    SIZE --> METRICS[Compute global\nascent/descent range\nacross all 95 chars]

    METRICS --> RENDER["render_font loop\nFor each char 0x20-0x7E:\n  - New L-mode image WxH\n  - Center horizontally\n  - Align vertically by baseline\n  - Threshold pixel > 127\n  - Pack to bytes MSB-first"]

    RENDER --> GLYPH["glyphs[]\nbytes_per_row = ceil(W/8)\nbytes_per_glyph = bytes_per_row x H"]

    GLYPH --> GEN[generate_c_files]

    GEN --> HDR["fontWxH.h\n- FONT_WIDTH / FONT_HEIGHT\n- FONT_BYTES_PER_ROW\n- Deklaration von get_glyph(char)"]

    GEN --> SRC["fontWxH.c\n- static font_data[95][bytes_per_glyph]\n- Implementierung von get_glyph(char)"]
```

#### Struktur der Ausgabedateien

**Header (`fontWxH.h`)**

```c
#pragma once
#include <stdint.h>

#define FONT_WIDTH          8
#define FONT_HEIGHT        16
#define FONT_BYTES_PER_ROW  1

const uint8_t *font8x16_get_glyph(char c);
```

**Quelldatei (`fontWxH.c`)**

```c
static const uint8_t font_data[][16] = {
    { 0x00, ... },  /* 0x20 ' ' */
    { 0x00, ... },  /* 0x21 '!' */
    /* ... 95 entries total ... */
};

const uint8_t *font8x16_get_glyph(char c) {
    if (c < 0x20 || c > 0x7E) return font_data[0];
    return font_data[c - 0x20];
}
```

#### Wichtige Funktionen

| Funktion | Signatur | Beschreibung |
|---|---|---|
| `main` | `() → None` | CLI-Parsing, Validierung, Orchestrierung |
| `find_monospace_font` | `() → str\|None` | Sucht bekannte System-Schriftartenpfade (Linux / macOS / Windows) |
| `find_best_font_size` | `(font_path, w, h) → int` | Durchläuft die Schriftgrößen 6–(h+10) und gibt die größte zurück, deren `M`-Glyph in die Zielzelle passt |
| `render_font` | `(font_path, w, h) → list[list[int]]` | Rendert alle 95 Zeichen; gibt eine Liste von Byte-Arrays zurück |
| `generate_c_files` | `(glyphs, w, h, output_dir) → None` | Schreibt die `.h`- und `.c`-Dateien nach `output_dir` |

#### Verwendung

```bash
# Minimum: 8x16 font, output to current directory, auto-detect system font
python generate_font.py 8x16

# Specify output directory
python generate_font.py 8x16 ./main

# Use a specific TTF (recommended for CP437/DOS aesthetic)
python generate_font.py 8x16 ./main --font "Perfect DOS VGA 437.ttf"

# Smaller font for compact UI areas
python generate_font.py 6x12 ./main

# Larger font
python generate_font.py 10x20 ./main --font /path/to/CustomMono.ttf
```

#### Einschränkungen der Zellgröße

| Dimension | Min | Max |
|---|---|---|
| Breite | 4 px | 32 px |
| Höhe | 6 px | 64 px |

#### Abschätzung des Flash-Speichers

Für die übliche Zelle `8x16`:
- `bytes_per_row` = ⌈8/8⌉ = 1
- `bytes_per_glyph` = 1 × 16 = 16 Bytes
- Gesamt für 95 Zeichen = **1 520 Bytes** (~1,5 KB)

---

### `raw2png/snap2png.py` — RGB565-Snapshot-Converter

Dekodiert Snapshot-Dateien, die vom `gfx_snapshot_begin` / `gfx_snapshot_end` / `snap_write`-Subsystem der Factory-Anwendung gespeichert wurden (siehe [`esp32s3_bzm_tft35_gt911_factory_app_display.md`](esp32s3_bzm_tft35_gt911_factory_app_display.md)), und wandelt sie auf dem Host in Standard-PNG-Bilder um.

#### Dateiformat

```
Offset  Size   Content
------  ----   -----------------------------------------------
0       4 B    Image width  (uint32_t, little-endian)
4       4 B    Image height (uint32_t, little-endian)
8       W×H×2  Raw RGB565 pixels, row-major, no padding
```

#### RGB565 → RGB888-Konvertierung

Jedes 16-Bit-Wort wird aufgeteilt als:

```
Bit 15..11  → Red   (5 bits) → scale to 8 bits: (r << 3) | (r >> 2)
Bit 10..5   → Green (6 bits) → scale to 8 bits: (g << 2) | (g >> 4)
Bit 4..0    → Blue  (5 bits) → scale to 8 bits: (b << 3) | (b >> 2)
```

#### Konvertierungs-Pipeline

```mermaid
flowchart TD
    RAW["snap*.raw\n(auf SD-Karte / auf PC kopiert)"] --> OPEN[Datei öffnen]
    OPEN --> HDR["Header lesen:\nBreite  = uint32 LE\nHöhe    = uint32 LE"]
    HDR --> DATA["Breite x Höhe x 2 Bytes lesen\nRohe RGB565-Pixeldaten"]
    DATA --> WARN{Tatsächliche Größe\n== erwartet?}
    WARN -- Nein --> WARNMSG[Warnung ausgeben\nfortfahren]
    WARN -- Ja --> CONV
    WARNMSG --> CONV

    CONV["Pixelschleife x,y:\noffset = y x W + x x 2\npixel  = uint16 LE\nrgb565_to_rgb888 pixel"]
    CONV --> IMG[Pillow Image RGB\nW x H]
    IMG --> SAVE["img.save output_path\n.png-Format"]
    SAVE --> DONE([Fertig])
```

#### Wichtige Funktionen

| Funktion | Signatur | Beschreibung |
|---|---|---|
| `main` | `() → None` | Parsen der CLI-Argumente; durchläuft die Eingabedateien |
| `convert_raw_to_png` | `(raw_path, output_path=None) → None` | Liest den Header, dekodiert die Pixel, speichert PNG |
| `rgb565_to_rgb888` | `(pixel: int) → tuple[int,int,int]` | Wandelt einen 16-Bit-RGB565-Wert in ein 8-Bit-R/G/B-Tuple um |

#### Verwendung

```bash
# Single file (output name derived automatically: snap000.raw → snap000.png)
python snap2png.py snap000.raw

# Wildcard batch conversion
python snap2png.py snap*.raw

# Custom output filename (single file only)
python snap2png.py snap000.raw -o screenshot.png
```

---

## Abhängigkeitsmatrix

| Skript | Python-Stdlib | Drittanbieter |
|---|---|---|
| `flash_all.py` | `argparse`, `glob`, `os`, `sys`, `subprocess` | `pyserial` (`serial.tools.list_ports`), `esptool` (subprocess) |
| `flash_factory.py` | `argparse`, `csv`, `glob`, `os`, `sys`, `subprocess` | `pyserial`, `esptool` |
| `generate_font.py` | `sys`, `os`, `pathlib` | `Pillow` (`PIL.Image`, `PIL.ImageDraw`, `PIL.ImageFont`) |
| `snap2png.py` | `argparse`, `struct`, `sys`, `pathlib` | `Pillow` (`PIL.Image`) |

Alle auf einmal installieren:

```bash
pip install esptool pyserial Pillow
```

---

## Typischer Factory-Workflow

```mermaid
sequenceDiagram
    participant DEV as Entwickler (Host)
    participant TOOL as tools/
    participant BOARD as ESP32-S3-Board

    Note over DEV, BOARD: Schritt 1 - Board beim ersten Mal einrichten
    DEV->>TOOL: python flash_all.py --recovery
    TOOL->>BOARD: esptool: Bootloader + Partitionen + factory.bin
    BOARD-->>DEV: Flashen OK

    Note over DEV, BOARD: Schritt 2 - Haupt-Firmware erstellen und flashen
    DEV->>TOOL: python flash_all.py --fw build/firmware.bin
    TOOL->>BOARD: esptool: Firmware @ 0x20000
    BOARD-->>DEV: Flashen OK

    Note over DEV, BOARD: Schritt 3 - Nur die Factory-App erneut erstellen
    DEV->>TOOL: python flash_factory.py
    TOOL->>BOARD: esptool: factory.bin @ CSV-Offset
    BOARD-->>DEV: Flashen OK

    Note over DEV, BOARD: Schritt 4 - Display-Snapshot aufnehmen und prüfen
    BOARD->>BOARD: gfx_snapshot_begin / snap_write speichert snap000.raw auf der SD-Karte
    DEV->>TOOL: python snap2png.py snap000.raw
    TOOL-->>DEV: snap000.png (PNG-Bild)

    Note over DEV, BOARD: Schritt 5 - Display-Schriftart neu erzeugen
    DEV->>TOOL: python generate_font.py 8x16 ./main
    TOOL-->>DEV: font8x16.c / font8x16.h
    DEV->>DEV: Firmware neu erstellen
```

---

## Logik zur automatischen Port-Erkennung

Beide Flash-Skripte verwenden dieselbe Erkennungsheuristik:

```mermaid
flowchart TD
    LIST[List all serial ports\nserial.tools.list_ports.comports] --> ITER
    ITER[Schnittstellen durchlaufen] --> KW{description or manufacturer\ncontains CP210x / CH340 / CH910 /\nFTDI / USB Serial?}
    KW -- Ja --> RETURN[Diese Schnittstelle zurückgeben]
    KW -- Nein --> NEXT{Weitere Schnittstellen?}
    NEXT -- Ja --> ITER
    NEXT -- Nein --> FALLBACK[Return first port\nin list if any]
    FALLBACK --> NONE{Schnittstelle vorhanden?}
    NONE -- Nein --> NULL[Return None\nerror: use --port]
```

---

## Verwandte Module

| Modul | Beziehung |
|---|---|
| [`esp32s3_bzm_tft35_gt911_factory_app.md`](esp32s3_bzm_tft35_gt911_factory_app.md) | Übergeordnete Factory-Anwendung |
| [`esp32s3_bzm_tft35_gt911_factory_app_display.md`](esp32s3_bzm_tft35_gt911_factory_app_display.md) | Verwendet die C-Quelltexte der Schriftarten; erzeugt `.raw` Snapshot-Dateien |
| [`esp32s3_bzm_tft35_gt911_factory_app_storage.md`](esp32s3_bzm_tft35_gt911_factory_app_storage.md) | Ein-/Aushängen der SD-Karte, verwendet von der Snapshot-Aufnahme |
| [`esp32s3_bzm_tft35_gt911_bsp.md`](esp32s3_bzm_tft35_gt911_bsp.md) | BSP-Board-Unterstützungspaket für die Produktions-Firmware |
| [`esp32s3_bzm_tft35_gt911_build_scripts.md`](esp32s3_bzm_tft35_gt911_build_scripts.md) | Skripte für Build-Varianten (getrennt von den Flash-Tools) |
| [`pibot_pendant_v1_0_factory_app_tools.md`](pibot_pendant_v1_0_factory_app_tools.md) | Entsprechende Tools für das Board PiBot Pendant v1.0 |
| [`esp32s3_8048s070c_factory_app_tools.md`](esp32s3_8048s070c_factory_app_tools.md) | Entsprechende Tools für das 800×480 7″-Board |
