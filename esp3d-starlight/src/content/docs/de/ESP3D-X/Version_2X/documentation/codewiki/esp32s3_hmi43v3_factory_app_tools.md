---
title: "esp32s3_hmi43v3_factory_app_tools"
---

# esp32s3_hmi43v3_factory_app_tools

Python-Entwicklertools auf der Host-Seite für die Factory-Anwendung des **ESP32-S3 HMI 4.3" V3**. Dieses Modul stellt vier Skripte bereit, die den vollständigen Factory-Workflow abdecken: initiale Board-Provisionierung, Firmware-Updates, Generierung der Display-Fonts und Debugging mit Screenshots. Alle Skripte laufen auf dem PC des Entwicklers — keines davon wird in die Firmware kompiliert.

---

## Inhaltsverzeichnis

1. [Modulkontext](#1-modulkontext)
2. [Tool-Übersicht](#2-toolübersicht)
3. [Architektur & Komponentenbeziehungen](#3-architektur-und-komponentenbeziehungen)
4. [Tool-Referenz](#4-tool-referenz)
   - [flash_all.py — Vollständige Flash-Orchestrierung](#41-flash_allpy--vollständige-flash-orchestrierung)
   - [flash_factory.py — Flashen der Factory-Partition](#42-flash_factorypy--flashen-der-factory-partition)
   - [generate_font.py — Bitmap-Font-Generator](#43-generate_fontpy--bitmap-font-generator)
   - [snap2png.py — Snapshot-Konverter](#44-snap2pngpy--snapshot-konverter)
5. [Daten- und Prozessabläufe](#5-daten--und-prozessabläufe)
   - [Flash-Workflow](#51-flash-workflow)
   - [Pipeline zur Font-Generierung](#52-pipeline-zur-schriftgenerierung)
   - [Snapshot-Debug-Workflow](#53-snapshot-debug-workflow)
6. [Voraussetzungen & Installation](#6-voraussetzungen--installation)
7. [Verwendungsbeispiele](#7-verwendungsbeispiele)
8. [Boardübergreifendes Muster](#8-boardübergreifendes-muster)

---

## 1. Modulkontext

Dieses Modul befindet sich auf der Blattebene der Board-Hierarchie von `esp32s3_hmi43v3`, innerhalb des Teilbaums der Factory-Anwendung:

```
Board_Support_Packages
└── esp32s3_hmi43v3
    ├── esp32s3_hmi43v3_bsp              ← LVGL BSP, RM68120 i80 display, GT911 touch
    ├── esp32s3_hmi43v3_build_scripts    ← build_one.py, variants, common
    └── esp32s3_hmi43v3_factory_app
        ├── esp32s3_hmi43v3_factory_app_main     ← app_main, menu, OTA restore
        ├── esp32s3_hmi43v3_factory_app_display  ← gfx.c, rm68120.c (raw renderer)
        ├── esp32s3_hmi43v3_factory_app_input    ← buttons, encoder, touch, buzzer
        ├── esp32s3_hmi43v3_factory_app_storage  ← sdcard mount/unmount
        └── esp32s3_hmi43v3_factory_app_tools    ← THIS MODULE (host-side tools)
```

**Wichtige Beziehungen zu Geschwistermodulen:**

| Geschwistermodul | Beziehung zu diesem Modul |
|---|---|
| [esp32s3_hmi43v3_factory_app_display](esp32s3_hmi43v3_factory_app_display.md) | `snap2png.py` wandelt die Rohdateien um, die `gfx_snapshot_begin`, `gfx_snapshot_end` und `snap_write` auf dem Board erzeugen |
| [esp32s3_hmi43v3_factory_app_main](esp32s3_hmi43v3_factory_app_main.md) | `flash_all.py` stellt den vollständigen Firmware-Stack bereit, den `app_main` benötigt; `snap_find_next_number` benennt die Rohdateien, die `snap2png.py` verarbeitet |
| [esp32s3_hmi43v3_factory_app_storage](esp32s3_hmi43v3_factory_app_storage.md) | Snapshots werden auf die SD-Karte geschrieben, die `sdcard_mount/unmount` verwaltet; die Flash-Skripte referenzieren die Partition-CSV, die neben der Firmware liegt |
| [esp32s3_hmi43v3_bsp](esp32s3_hmi43v3_bsp.md) | `generate_font.py` erzeugt C-Schrifttabellen, die von `gfx_draw_char/string` in der Factory-Firmware verwendet werden, die gegen dieses BSP gebaut wird |

---

## 2. Toolübersicht

| Skript | Speicherort | Zweck | Wichtigste Abhängigkeit |
|---|---|---|---|
| `flash_all.py` | `Factory/tools/` | Vollständige Board-Inbetriebnahme — Recovery, vollständiges oder nur Firmware-Flashen | `esptool`, `pyserial` |
| `flash_factory.py` | `Factory/tools/` | Zweckgebundenes Flashen der Factory-Partition mit automatisch erkanntem Offset | `esptool`, `pyserial` |
| `generate_font.py` | `Factory/tools/generate_font/` | Rendert eine TTF- oder Systemschriftart in C-Bitmap-Arrays für die Factory-App | `Pillow` |
| `snap2png.py` | `Factory/tools/raw2png/` | Wandelt RGB565-Roh-Snapshot-Dateien, die auf dem Board aufgenommen wurden, in PNG um | `Pillow` |

Alle Skripte sind eigenständige ausführbare Programme (`#!/usr/bin/env python3`) und akzeptieren `--help`.

---

## 3. Architektur und Komponentenbeziehungen

### 3.1 Abhängigkeitsgraph der Module

```mermaid
graph TD
    subgraph HOST["Entwickler-Host-PC"]
        FA[flash_all.py]
        FF[flash_factory.py]
        GF[generate_font.py]
        S2P[snap2png.py]

        FA -->|ruft auf| ET[esptool]
        FA -->|Port-Scan| PS[pyserial]
        FF -->|ruft auf| ET
        FF -->|Port-Scan| PS
        GF -->|Bildrendering| PIL[Pillow / PIL]
        S2P -->|Bildausgabe| PIL

        FA -->|parst| CSV[partitions*.csv]
        FF -->|parst| CSV
    end

    subgraph BOARD["ESP32-S3 HMI 4.3 V3"]
        BL[bootloader.bin]
        PT[partitions.bin]
        FCT[factory.bin]
        FW[firmware.bin]
        SNAP[SD-Karte: snapXXX.raw]
    end

    subgraph FW_SRC["Quelle der Werks-Firmware"]
        GFX[gfx.c - gfx_draw_char / gfx_draw_string]
        SNAP_SRC[gfx.c - gfx_snapshot_begin / snap_write]
    end

    FA -->|write_flash| BL
    FA -->|write_flash| PT
    FA -->|write_flash| FCT
    FA -->|write_flash| FW
    FF -->|write_flash| FCT

    GF -->|erzeugt| FONT_C[fontWxH.c / fontWxH.h]
    FONT_C -->|kompiliert in| FCT
    FONT_C -.->|verwendet von| GFX

    SNAP_SRC -.->|schreibt Rohpixel auf SD-Karte| SNAP
    SNAP -->|Host liest| S2P
    S2P -->|erzeugt| PNG[screenshot.png]
```

### 3.2 Flash-Adresszuordnung

Der Offset der Factory-Partition ist **nicht hart codiert** in den Skripten — er wird durch das Parsen von `partitions*.csv` ermittelt. Die Konstante `0x7A0000` wird nur als letzte Rückfalloption verwendet.

```
ESP32-S3 Flash (8 MB layout)
────────────────────────────────────────────────────
0x0000_0000   Reserved
0x0000_1000   Bootloader          ← bootloader.bin
0x0000_C000   Partition Table     ← partitions.bin
0x0001_0000   OTA Data (otadata)
0x0002_0000   OTA app0 slot       ← firmware.bin
0x0066_0000   Flash FS (LittleFS / FAT)
0x007A_0000+  Factory Recovery    ← factory.bin  (auto-detected)
────────────────────────────────────────────────────
```

### 3.3 Übersicht der Komponenteninteraktion

```mermaid
graph LR
    subgraph tools["esp32s3_hmi43v3_factory_app_tools  (nur auf der Host-Seite)"]
        direction TB
        FA[flash_all.py]
        FF[flash_factory.py]
        GF[generate_font.py]
        S2P[snap2png.py]
    end

    DEV((Entwickler)) --> FA
    DEV --> FF
    DEV --> GF
    DEV --> S2P

    FA -->|Serielle UART| CHIP[ESP32-S3-Chip]
    FF -->|Serielle UART| CHIP

    GF -->|C-Quelldateien| BUILD[idf.py build]
    BUILD -->|bettet die Schrifttabelle ein| FCT[factory.bin]
    FA -->|flasht factory.bin| FCT

    CHIP -->|gfx_snapshot schreibt .raw| SD[SD-Karte]
    SD -->|Der Entwickler kopiert auf den PC| S2P
    S2P -->|PNG| DEV
```

---

## 4. Tool-Referenz

### 4.1 `flash_all.py` — Vollständige Flash-Orchestrierung

**Pfad:** `boards/esp32s3_hmi43v3/Factory/tools/flash_all.py`

Das primäre Provisionierungs-Skript. Es behandelt drei sich gegenseitig ausschließende Flash-Modi, die über eine erforderliche Argumentgruppe ausgewählt werden. Alle Binärdateien werden überprüft, bevor ein Flash-Vorgang beginnt, um unvollständige Schreibvorgänge zu verhindern.

#### Modi

| Flag | Geschriebene Binärdateien | Anwendungsfall |
|---|---|---|
| `--recovery` | bootloader + partitions + factory | Ersteinrichtung des Boards oder Wiederherstellung aus einem beschädigten OTA-Zustand |
| `--full --fw FILE` | bootloader + partitions + factory + firmware | Vollständige saubere Installation mit Factory-Image und Produktions-Firmware |
| `--fw FILE` | nur Firmware → `app0` bei `0x20000` | Schnelles erneutes Flashen nur der Firmware während der Entwicklungsiteration |

#### Wichtige Funktionen

| Funktion | Beschreibung |
|---|---|
| `main()` | Argument-Parsing, Modus-Dispatch, Dateiüberprüfung vorab, Portermittlung, Weitergabe des Exit-Codes |
| `flash(port, baud, files)` | Erstellt den Befehl `esptool write_flash` aus einer Liste von `(offset, path)`-Tupeln; wird über `subprocess.run(check=True)` ausgeführt |
| `find_factory_offset()` | Parst `partitions*.csv`-Globs, um den Factory-Eintrag zu finden; gibt `"0x7A0000"` zurück, wenn keine CSV-Datei gefunden wird |
| `find_esp32_port()` | Durchsucht `serial.tools.list_ports` nach CP210x-/CH340-/FTDI-Adaptern; greift auf den ersten verfügbaren Port zurück |
| `check_file(path, name)` | Überprüft das Vorhandensein der Datei und gibt die Größe aus; wird für alle Binärdateien aufgerufen, bevor ein Flashen beginnt |

#### Feste Flash-Adressen

```python
BOOTLOADER_OFFSET = "0x1000"   # Custom bootloader (44 KB reserved)
PARTITIONS_OFFSET = "0xC000"   # Compiled partition table
APP0_OFFSET       = "0x20000"  # OTA app0 slot (firmware)
# Factory offset is read dynamically from partitions*.csv
```

#### Verzeichnisstruktur des Installers

```
Factory/tools/installer/
├── bootloader.bin     # Pre-built custom bootloader binary
├── partitions.bin     # Compiled partition table binary
└── factory.bin        # Factory recovery application binary
```

#### CLI-Referenz

```
flash_all.py [--port PORT] [--baud BAUD]
             { --recovery | --full | --fw FILE }
             [--fw-file FILE]

  --port, -p      Serial port (auto-detected if omitted)
  --baud          Baud rate (default: 460800)
  --recovery      Flash bootloader + partitions + factory
  --full          Flash all four binaries (requires --fw-file or --fw)
  --fw FILE       Flash firmware binary only (to app0)
  --fw-file FILE  Firmware path for use alongside --full
```

---

### 4.2 `flash_factory.py` — Flashen der Factory-Partition

**Pfad:** `boards/esp32s3_hmi43v3/Factory/tools/flash_factory.py`

Ein spezialisiertes Skript, um nur die Factory-Recovery-Partition neu zu flashen. Nützlich, wenn Bootloader und Hauptfirmware bereits installiert sind und nur das Recovery-Image aktualisiert werden muss.

#### Wichtige Funktionen

| Funktion | Beschreibung |
|---|---|
| `main()` | Argument-Parsing, Prüfung der Binärdatei, Auflösung des Offsets, Aufruf von esptool |
| `find_factory_offset()` | Gleiche CSV-Parsing-Logik wie `flash_all.py`; durchsucht die Glob-Liste `PARTITION_CSV_PATTERNS` |
| `find_esp32_port()` | Identische automatische Erkennung wie `flash_all.py` |

#### Vergleich mit `flash_all.py`

| Aspekt | `flash_all.py` | `flash_factory.py` |
|---|---|---|
| Umfang | Mehrere Binärdateien, mehrere Modi | Einzelne Binärdatei (nur Factory) |
| Modusauswahl | Modus-Flag erforderlich | Flasht immer Factory |
| Offset-Überschreibung | Nicht unterstützt | `--offset`-Flag verfügbar |
| Überschreibung des Binärdatei-Pfads | Nicht unterstützt | `--bin`-Flag verfügbar |

#### CLI-Referenz

```
flash_factory.py [--port PORT] [--baud BAUD] [--bin FILE] [--offset OFFSET]

  --port, -p      Serial port (auto-detected if omitted)
  --baud          Baud rate (default: 460800)
  --bin, -b       Factory binary path (default: installer/factory.bin)
  --offset, -o    Flash offset (auto-detected from CSV if omitted)
```

### 4.3 `generate_font.py` — Bitmap-Font-Generator

**Pfad:** `boards/esp32s3_hmi43v3/Factory/tools/generate_font/generate_font.py`

Rendert eine Monospace-TrueType-Font mit einer Ziel-Zellgröße in Pixel in zwei C-Quelldateien. Die Ausgabe wird direkt in die Factory-Firmware kompiliert und stellt Zeichen-Bitmaps bereit, die von `gfx_draw_char()` und `gfx_draw_string()` in [esp32s3_hmi43v3_factory_app_display](esp32s3_hmi43v3_factory_app_display.md) verwendet werden.

#### Zeichenabdeckung

- Druckbarer ASCII-Bereich: `0x20` (Leerzeichen) bis `0x7E` (Tilde) — 95 Zeichen
- 1 Bit pro Pixel, **MSB = linkes Pixel**
- Zeilenweise Anordnung: `bytes_per_row = (width + 7) / 8`
- Gesamter Flash-Speicherbedarf: `95 × bytes_per_row × height` Bytes

#### Wichtige Funktionen

| Funktion | Beschreibung |
|---|---|
| `main()` | Parst die CLI `WxH [output_dir] [--font path]`; prüft die Grenzen der Größe (Breite 4–32, Höhe 6–64); steuert die Pipeline |
| `find_monospace_font()` | Durchsucht bekannte System-Font-Pfade unter Linux, macOS und Windows |
| `find_best_font_size(font_path, w, h)` | Iteriert aufwärts durch die Punktgrößen und gibt die größte zurück, die ohne Abschneiden in die Zielzelle passt |
| `render_font(font_path, w, h)` | Rendert alle 95 Glyphen als Pillow-Bilder; richtet die Baselines über den gesamten Zeichensatz hinweg global aus; wendet einen Schwellwert von 127 auf die Pixel an; packt die Bits MSB-first in Byte-Arrays |
| `generate_c_files(glyphs, w, h, output_dir)` | Schreibt `fontWxH.h` (Konstanten + Deklaration von `get_glyph`) und `fontWxH.c` (statisches 2D-Array + Implementierung des Accessors) |

#### Generierte API

```c
/* fontWxH.h --------------------------------------------------------- */
#pragma once
#include <stdint.h>

#define FONT_WIDTH          W           /* cell width in pixels            */
#define FONT_HEIGHT         H           /* cell height in pixels           */
#define FONT_BYTES_PER_ROW  ((W+7)/8)   /* bytes per pixel row             */

/**
 * Get glyph data for an ASCII character.
 * @param c  ASCII character in [0x20, 0x7E]
 * @return   Pointer to FONT_BYTES_PER_ROW * FONT_HEIGHT bytes (read-only).
 *           For c outside the range, returns the space glyph (index 0).
 */
const uint8_t *fontWxH_get_glyph(char c);
```

#### Empfohlene Schriftart

Für eine CP437/DOS-Ästhetik, die zum visuellen Stil der Factory-App passt, verwenden Sie **Perfect DOS VGA 437** (kostenlos, Zero-Width-Lizenz):
- Download: https://www.dafont.com/perfect-dos-vga-437.font
- Am besten in Vielfachen von 8: `8x16`, `16x32`, `24x48`

#### CLI-Referenz

```
generate_font.py <WxH> [output_dir] [--font path/to/font.ttf]

  WxH          Cell size (e.g. 8x16); width 4–32, height 6–64
  output_dir   Destination for .c/.h output (default: current directory)
  --font       Path to TrueType font file (system font auto-detected if omitted)
```

---

### 4.4 `snap2png.py` — Snapshot-Konverter

**Pfad:** `boards/esp32s3_hmi43v3/Factory/tools/raw2png/snap2png.py`

Wandelt rohe binäre RGB565-Snapshot-Dateien, die von der Factory-App des Boards erzeugt werden, in Standard-PNG-Dateien für die visuelle Fehlersuche um.

#### Format der Rohdatei

```
Offset   Size      Type       Description
─────────────────────────────────────────────────────────────
0        4 bytes   uint32_t   Image width  (little-endian)
4        4 bytes   uint32_t   Image height (little-endian)
8        W×H×2     uint16_t[] Pixel data, RGB565, row-major, little-endian
```

Snapshot-Dateien werden von `gfx_snapshot_begin()`, `gfx_snapshot_is_capturing()` und `snap_write()` auf der SD-Karte geschrieben, siehe [esp32s3_hmi43v3_factory_app_display](esp32s3_hmi43v3_factory_app_display.md). Die Dateibenennung (`snap000.raw`, `snap001.raw`, …) wird von `snap_find_next_number()` in [esp32s3_hmi43v3_factory_app_main](esp32s3_hmi43v3_factory_app_main.md) verwaltet.

#### RGB565 → RGB888-Konvertierung

```python
r = (pixel >> 11) & 0x1F        # extract 5-bit red
g = (pixel >>  5) & 0x3F        # extract 6-bit green
b =  pixel        & 0x1F        # extract 5-bit blue

r = (r << 3) | (r >> 2)         # scale 5-bit → 8-bit
g = (g << 2) | (g >> 4)         # scale 6-bit → 8-bit
b = (b << 3) | (b >> 2)         # scale 5-bit → 8-bit
```

#### Wichtigste Funktionen

| Funktion | Beschreibung |
|---|---|
| `main()` | Argument-Parsing; erzwingt die Einzeldatei-Bedingung, wenn `-o` verwendet wird; iteriert über die Dateiliste |
| `convert_raw_to_png(raw_path, output_path)` | Liest den 8-Byte-Header, allokiert ein `PIL.Image`, ruft `rgb565_to_rgb888` pro Pixel auf, speichert PNG |
| `rgb565_to_rgb888(pixel)` | Kanalextraktion per Bitverschiebung und Skalierung von 5/6 auf 8 Bit |

#### CLI-Referenz

```
snap2png.py FILE [FILE ...] [-o OUTPUT]

  FILE        One or more .raw snapshot files (glob-friendly)
  -o OUTPUT   Output PNG filename (only valid with a single input file)
```

---

## 5. Daten- und Prozessabläufe

### 5.1 Flash-Workflow

```mermaid
flowchart TD
    START([Der Entwickler führt flash_all.py aus]) --> MODE{Modus?}

    MODE -->|--recovery| R1[Installer/\nBootloader + Partitionen + Factory prüfen]
    MODE -->|--full| F1[Alle 4 Binärdateien prüfen]
    MODE -->|--fw FILE| FW1[Nur Firmware FILE prüfen]

    R1 --> PORT[Serielle Schnittstelle ermitteln\nautomatisch erkennen oder --port]
    F1 --> PORT
    FW1 --> PORT

    PORT --> CSV{partitions*.csv\ngefunden?}
    CSV -->|ja| PARSE[CSV auswerten für\nOffset der Factory-Partition]
    CSV -->|nein| FALLBACK[Use fallback offset\n0x7A0000]

    PARSE --> BUILD_CMD[Build esptool\nwrite_flash command]
    FALLBACK --> BUILD_CMD

    BUILD_CMD --> FLASH[subprocess: esptool write_flash]
    FLASH -->|exit 0| RESET[Board hart zurücksetzen]
    FLASH -->|Beenden mit Wert ungleich 0| ERR([Beenden mit Wert ungleich 0])

    RESET --> END([Board mit neuer Firmware läuft])
```

### 5.2 Pipeline zur Schriftgenerierung

```mermaid
flowchart LR
    DEV([Entwickler]) -->|python generate_font.py 8x16 ./main| PARSE[WxH + Argumente parsen]

    PARSE --> FONT_Q{--font\nprovided?}
    FONT_Q -->|ja| LOAD_TTF[Angegebene TTF laden]
    FONT_Q -->|nein| SCAN[find_monospace_font\nSystem path scan]

    LOAD_TTF --> SIZE[find_best_font_size\nIterate pt sizes until cell overflows]
    SCAN --> SIZE

    SIZE --> RENDER["render_font\nPillow: render 95 glyphs\nGlobal baseline alignment\nThreshold at 127\nBit-pack MSB-first"]

    RENDER --> GEN_C[generate_c_files]
    GEN_C --> H[font8x16.h\nconstants + get_glyph decl]
    GEN_C --> C[font8x16.c\nstatisches 2D-uint8_t-Array\nget_glyph-Accessor]

    H --> BUILD[idf.py build factory firmware]
    C --> BUILD

    BUILD --> BIN[factory.bin]
    BIN --> FLASH[flash_all.py --recovery]
    FLASH --> BOARD([Board: gfx_draw_char\nruft fontWxH_get_glyph auf])
```

### 5.3 Snapshot-Debug-Workflow

```mermaid
sequenceDiagram
    participant Developer
    participant FactoryApp as Factory App (auf dem Board)
    participant SD as SD-Karte
    participant PC as Host-PC
    participant snap2png as snap2png.py

    Developer->>FactoryApp: Zum Menüpunkt Snapshot navigieren
    FactoryApp->>FactoryApp: snap_find_next_number() → "snap003"
    FactoryApp->>FactoryApp: gfx_snapshot_begin()
    Note over FactoryApp: gfx_snapshot_is_capturing() == true<br/>Jeder Aufruf von gfx_flush() ruft snap_write() auf
    FactoryApp->>SD: snap003.raw schreiben<br/>[4B Breite][4B Höhe][RGB565-Pixel]
    FactoryApp->>FactoryApp: gfx_snapshot_end()

    Developer->>SD: SD-Karte entfernen / über Karteneser einbinden
    SD->>PC: snap003.raw auf den Host kopieren

    Developer->>snap2png: python snap2png.py snap003.raw
    snap2png->>snap2png: 8-Byte-Header lesen → Breite, Höhe
    snap2png->>snap2png: Breite × Höhe × 2 Byte Pixeldaten lesen
    snap2png->>snap2png: rgb565_to_rgb888() pro Pixel
    snap2png->>PC: snap003.png speichern (standard RGB888 PNG)
    PC->>Developer: Screenshot in einem beliebigen Bildbetrachter anzeigen
```

---

## 6. Voraussetzungen & Installation

Alle Tools erfordern **Python 3.7+**. Installieren Sie die erforderlichen Pakete:

```bash
pip install esptool pyserial Pillow
```

| Paket | Mindestversion | Verwendet von |
|---|---|---|
| `esptool` | ≥ 4.x | `flash_all.py`, `flash_factory.py` |
| `pyserial` | ≥ 3.x | `flash_all.py`, `flash_factory.py` (automatische Port-Erkennung) |
| `Pillow` | ≥ 9.x | `generate_font.py`, `snap2png.py` |

> **Virtuelle ESP-IDF-Umgebung:** Beide Flash-Skripte rufen esptool als `sys.executable -m esptool` auf, sodass sie innerhalb des ESP-IDF-Python-venv ohne eine separate Installation funktionieren, wenn `idf.py` bereits konfiguriert ist.

---

## 7. Verwendungsbeispiele

### Erstmalige Bereitstellung des Boards

```bash
cd boards/esp32s3_hmi43v3/Factory/tools

# Auto-detect port — flash bootloader + partition table + factory recovery
python flash_all.py --recovery

# Specify port explicitly (Linux / Windows)
python flash_all.py --recovery --port /dev/ttyUSB0
python flash_all.py --recovery --port COM3
```

### Vollständiges Flashen für die Produktion

```bash
# Flash all four binaries in one operation
python flash_all.py --full --fw ../../../../build/firmware.bin --port COM5
```

### Entwicklungsschleife — nur Firmware

```bash
# Re-flash only the application after idf.py build (fastest path)
python flash_all.py --fw ../../../../build/firmware.bin
```

### Nur die Recovery-Partition ab Werk aktualisieren

```bash
# Update factory.bin without touching the bootloader or OTA firmware
python flash_factory.py --bin installer/factory.bin --port /dev/ttyACM0

# Manual offset override (bypasses CSV parsing)
python flash_factory.py --offset 0x7A0000
```

### Bitmap-Font für die Anzeige der Factory-App generieren

```bash
cd boards/esp32s3_hmi43v3/Factory/tools/generate_font

# Auto-detect a system monospace font, write C files to ../main/
python generate_font.py 8x16 ../main

# Use Perfect DOS VGA 437 for a CP437 DOS look
python generate_font.py 8x16 ../main --font "Perfect DOS VGA 437.ttf"

# Generate a larger cell for higher-resolution panels
python generate_font.py 12x24 ../main --font /path/to/MyMono.ttf
```

> Die generierten Dateien `font8x16.c` und `font8x16.h` müssen vor dem erneuten Erstellen in die Quelllist der `CMakeLists.txt` der Factory-App eingetragen werden.

### Board-Screenshots in PNG konvertieren

```bash
cd boards/esp32s3_hmi43v3/Factory/tools/raw2png

# Single file (produces snap000.png in the same directory)
python snap2png.py snap000.raw

# Batch convert all snapshots copied from the SD card
python snap2png.py snap*.raw

# Save to a custom filename
python snap2png.py snap001.raw -o before_update.png
```

---

## 8. Boardübergreifendes Muster

Das Tools-Layout mit den vier Skripten ist ein **standardisiertes Muster**, das in allen Factory-fähigen Boards dieses Repository repliziert wird. Die Skripte sind über die Boards hinweg funktional identisch; nur die Partitionstabelle-CSV (die den automatisch erkannten Factory-Offset bestimmt) und der eingebundene Display-Treiber unterscheiden sich.

| Board | Tools-Modul |
|---|---|
| `pibot_pendant_v1_0` | [pibot_pendant_v1_0_factory_app_tools](pibot_pendant_v1_0_factory_app_tools.md) |
| `esp32s3_8048s070c` | [esp32s3_8048s070c_factory_app_tools](esp32s3_8048s070c_factory_app_tools.md) |
| `esp32s3_bzm_tft35_gt911` | [esp32s3_bzm_tft35_gt911_factory_app_tools](esp32s3_bzm_tft35_gt911_factory_app_tools.md) |
| `esp32s3_zx3d50ce02s_usrc_4832` | [esp32s3_zx3d50ce02s_usrc_4832_factory_app](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md) |

**Board-spezifische Unterschiede beschränken sich auf:**
- Der Display-Treiber, den die Factory-App einbindet (RM68120 i80 für dieses Board im Vergleich zu ST7796 SPI, ST7262 RGB oder ILI9341 SPI bei anderen)
- Die Partitionstabelle-CSV, die den automatisch erkannten Offset der Factory-Partition bestimmt
- Die BSP-Board-Support-Schicht, die zur Laufzeit der Firmware verwendet wird

---

*Siehe auch:*
- [esp32s3_hmi43v3_factory_app_display](esp32s3_hmi43v3_factory_app_display.md) — roher Display-Renderer und Snapshot-Aufnahme (Board-seitiges Gegenstück zu `snap2png.py`)
- [esp32s3_hmi43v3_factory_app_main](esp32s3_hmi43v3_factory_app_main.md) — Hauptschleife der Factory-App, Menüsystem, OTA-Wiederherstellung
- [esp32s3_hmi43v3_factory_app_input](esp32s3_hmi43v3_factory_app_input.md) — Treiber für Tasten, Encoder, Touch und Summer
- [esp32s3_hmi43v3_factory_app_storage](esp32s3_hmi43v3_factory_app_storage.md) — Einhängen/Aushängen der SD-Karte (Snapshot-Speicher)
- [esp32s3_hmi43v3_bsp](esp32s3_hmi43v3_bsp.md) — Board-Support: RM68120 i80-Treiber, LVGL-Integration
