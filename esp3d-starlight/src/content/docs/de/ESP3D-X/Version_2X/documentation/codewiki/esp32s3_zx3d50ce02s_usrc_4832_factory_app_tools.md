---
title: "ESP32-S3 ZX3D50CE02S USRC 4832 — Factory-App-Tools"
---

# ESP32-S3 ZX3D50CE02S USRC 4832 — Factory-App-Tools

## Einführung

Dieses Modul stellt die **hostseitigen Python-Tools** bereit, die mit der Factory-Anwendung für das Board ESP32-S3 ZX3D50CE02S USRC 4832 gebündelt werden. Alle Skripte laufen auf einem Entwicklungs-PC (nicht auf dem Gerät) und decken den gesamten Produktions- und Entwicklungsablauf ab: das Flashen der Firmware, das Erzeugen eingebetteter Bitmap-Schriften und das Konvertieren von Display-Aufnahmen des Geräts in ansehbare PNG-Bilder.

Die vier Tools befinden sich unter:

```
boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/tools/
├── flash_all.py               # Multi-mode flash orchestrator
├── flash_factory.py           # Single-partition factory flash
├── generate_font/
│   └── generate_font.py       # Bitmap font C-source generator
└── raw2png/
    └── snap2png.py            # RGB565 snapshot → PNG converter
```

Sie ergänzen die Factory-Firmware, die in [esp32s3_zx3d50ce02s_usrc_4832_factory_app](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md) beschrieben ist, und sind strukturell identisch mit den Tools, die mit jedem anderen Board im Repository ausgeliefert werden (z. B. `pibot_pendant_v1_0`, `esp32s3_8048s070c`, `esp32s3_hmi43v3`).

---

## Architekturübersicht

```mermaid
graph TD
    subgraph "Host-PC"
        FA["flash_all.py\n(Flashen mit mehreren Modi)"]
        FF["flash_factory.py\n(nur Factory-Partition)"]
        GF["generate_font.py\n(Bitmap-Font-Generator)"]
        S2P["snap2png.py\n(RGB565 → PNG)"]
    end

    subgraph "Dependencies"
        ESP["esptool\n(pip install esptool)"]
        PIL["Pillow / PIL\n(pip install Pillow)"]
        SER["pyserial\n(serial.tools.list_ports)"]
        CSV["partitions*.csv\n(Partitionstabelle)"]
    end

    subgraph "Target Device (ESP32-S3)"
        BL["Bootloader\n0x1000"]
        PT["Partitionstabelle\n0xC000"]
        APP0["app0 / firmware\n0x20000"]
        FACT["Factory-Partition\n(automatisch erkannter Offset)"]
    end

    subgraph "Ausgabeartefakte"
        CNH["fontWxH.c / .h\n(in der Firmware eingebettet)"]
        PNG["snap000.png …\n(visuelle Prüfung)"]
    end

    FA --> ESP
    FA --> SER
    FA --> CSV
    FF --> ESP
    FF --> SER
    FF --> CSV
    GF --> PIL
    S2P --> PIL

    FA -->|"write_flash"| BL
    FA -->|"write_flash"| PT
    FA -->|"write_flash"| FACT
    FA -->|"write_flash"| APP0
    FF -->|"write_flash"| FACT
    GF --> CNH
    S2P --> PNG
```

---

## Details der Komponenten

### 1. `flash_all.py` — Flash-Orchestrierung für mehrere Modi

Der primäre Einstiegspunkt zum Flashen. Er deckt drei sich gegenseitig ausschließende Modi ab und unterstützt alles von der Ersteinrichtung in der Produktion bis zur täglichen Firmware-Iteration.

#### Modi

| Flag | Schreibt auf das Gerät |
|------|-----------------|
| `--recovery` | Bootloader + Partitionstabelle + Factory-App |
| `--full --fw <bin>` | Bootloader + Partitionstabelle + Factory-App + Firmware |
| `--fw <bin>` | nur Firmware → `app0` bei `0x20000` |

#### Flash-Adressübersicht

```
0x00000  ┌─────────────────────┐
0x01000  │   Bootloader        │  ← BOOTLOADER_OFFSET
         │                     │
0x0C000  ├─────────────────────┤
         │   Partition Table   │  ← PARTITIONS_OFFSET
0x20000  ├─────────────────────┤
         │   app0 (firmware)   │  ← APP0_OFFSET
         │                     │
         │       …             │
  auto   ├─────────────────────┤
         │   Factory App       │  ← from partitions*.csv
         └─────────────────────┘
```

Der Offset der Factory-Partition ist **nicht hartcodiert**: `find_factory_offset()` durchsucht die `partitions*.csv`-Dateien relativ zum Arbeitsverzeichnis und extrahiert die Zeile mit dem Subtyp `factory`; wird keine CSV-Datei gefunden, wird `0x7A0000` (Standard für das 8-MB-Layout) verwendet.

#### Automatische Port-Erkennung

`find_esp32_port()` fragt alle verfügbaren COM-/seriellen Schnittstellen über `serial.tools.list_ports` ab und gleicht sie mit bekannten Schlüsselwörtern für ESP32-USB-UART-Chipsätze ab (`CP210x`, `CH340`, `CH910x`, `FTDI`). Der erste passende Port wird ausgewählt; wenn kein Treffer gibt es, wird der lexikografisch erste verfügbare Port als letzte Möglichkeit verwendet.

#### Ablauf der Ausführung

```mermaid
flowchart TD
    A([Start]) --> B{Argumente parsen}
    B -->|--recovery| C[Collect:\nbootloader\npartitions\nfactory]
    B -->|--full + --fw| D[Collect:\nbootloader\npartitions\nfactory\nfirmware]
    B -->|--fw FILE| E[Collect:\nfirmware only]

    C --> F[find_factory_offset aus CSV]
    D --> F
    F --> G[find_esp32_port automatische Erkennung]
    E --> G

    G --> H{check_file\nfor each binary}
    H -->|fehlt| X([Exit 1])
    H -->|alles OK| I[Flashen über esptool-Subprozess]
    I -->|Erfolg| Z([Fertig])
    I -->|CalledProcessError| X
    I -->|FileNotFoundError esptool| X
```

#### Verwendungsbeispiele

```bash
# First-time production setup
python flash_all.py --recovery

# Specify port explicitly
python flash_all.py --recovery --port COM3

# Complete flash (production + firmware)
python flash_all.py --full --fw build/pibot_pendant.bin

# Development iteration: firmware only
python flash_all.py --fw build/pibot_pendant.bin
```

---

### 2. `flash_factory.py` — Flashen der Factory-Partition

Ein spezialisiertes Skript zum Aktualisieren **nur** der Factory-Wiederherstellungspartition auf einem bereits konfigurierten Gerät. Nützlich, wenn die Produktions-Firmware aktualisiert wurde und ein neues Factory-Image benötigt wird, ohne den restlichen Flash-Speicher zu beeinträchtigen.

Verwendet dieselbe Logik wie `flash_all.py` (`find_factory_offset()` und `find_esp32_port()`) und ruft `esptool` direkt über `subprocess` auf.

#### Ablauf der Ausführung

```mermaid
flowchart TD
    A([Start]) --> B{Prüfen, ob Binärdatei\nvorhanden ist}
    B -->|nicht vorhanden| X([Ende 1])
    B -->|gefunden| C{Offset angegeben\noder automatisch erkennen?}
    C -->|--offset angegeben| D[Manuellen Offset verwenden]
    C -->|automatisch erkennen| E[find_factory_offset\nCSV-Dateien durchsuchen]
    E -->|gefunden| D
    E -->|nicht gefunden| X
    D --> F{Port angegeben\nor auto-detect?}
    F -->|--port angegeben| G[Angegebenen Port verwenden]
    F -->|automatische Erkennung| H[find_esp32_port]
    H -->|gefunden| G
    H -->|nicht gefunden| X
    G --> I[esptool write_flash\noffset + binary]
    I -->|Erfolg| Z([Fertig])
    I -->|Fehler| X
```

#### Verwendungsbeispiele

```bash
# Auto-detect everything
python flash_factory.py

# Specify port
python flash_factory.py --port /dev/ttyUSB0

# Custom binary and manual offset
python flash_factory.py --bin my_factory.bin --offset 0x7A0000

# Custom baud rate
python flash_factory.py --port COM3 --baud 115200
```

---

### 3. `generate_font/generate_font.py` — Bitmap-Font-Generator

Erzeugt eine **Bitmap-Font mit 1 Bit pro Pixel** als kompilierfertige C-Quelldateien (`.c` + `.h`) zum Einbetten in die Factory-Firmware. Dies ist die Schriftart, die von der Roh-Anzeigeschicht der Factory-App verwendet wird (siehe [esp32s3_zx3d50ce02s_usrc_4832_factory_app_display](esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md)).

#### Font-Format

- **Abdeckung**: Druckbarer ASCII-Bereich `0x20` (Leerzeichen) bis `0x7E` (Tilde) — 95 Zeichen
- **Kodierung**: 1 Bit pro Pixel, MSB = linkes Pixel, gepackt in `(width + 7) / 8` Bytes pro Zeile
- **Speicher**: `bytes_per_row × height × 95` Bytes insgesamt im Flash-Speicher

```
Glyph layout for 8×16 font:
  byte 0: row 0, pixels 7-0
  byte 1: row 1, pixels 7-0
  …
  byte 15: row 15, pixels 7-0

Access: font8x16_get_glyph('A')  → const uint8_t* (16 bytes)
```

#### Render-Pipeline

```mermaid
flowchart LR
    A[TTF-Schriftart\noder System-Schriftart] --> B[Pillow\nImageFont.truetype]
    B --> C[Beste\nSchriftgröße\nfür WxH finden]
    C --> D[Alle\nGlyphenmaße messen]
    D --> E[Globales\ny_offset für\neinheitliche Basislinie berechnen]
    E --> F[Jedes\nASCII-Zeichen\nin Graustufenbild rendern]
    F --> G[Schwellwert bei 127\n→ 1-Bit-Bitmap]
    G --> H[Bits packen\nMSB zuerst\nBytes pro Zeile]
    H --> I[fontWxH.c\nfontWxH.h]
```

#### Algorithmus zur vertikalen Ausrichtung

Anstatt jedes Zeichen einzeln auszurichten (was zu visueller Inkonsistenz führt), geht der Generator so vor:
1. Er durchsucht alle Zeichen, um das globale `max_top` (höchster Aufstrich) und `max_bottom` (tiefster Unterstrich) zu ermitteln.
2. Er berechnet einen einzigen `y_offset`, der den gesamten Zeichensatz vertikal innerhalb der Zielzellenhöhe zentriert.
3. Er verwendet denselben Versatz für alle 95 Zeichen und stellt so eine konsistente Grundlinie über die gesamte gerenderte Schriftart hinweg sicher.

#### Suchpriorität für Schriftarten

1. `--font path/to/font.ttf` (explizit)
2. Systemweite Monospace-Schriftarten, in dieser Reihenfolge gesucht:
   - Linux: DejaVu Sans Mono, Liberation Mono
   - macOS: Menlo, Monaco, Courier New
   - Windows: Consolas, Courier New, Lucida Console

#### Generierte API

```c
/* fontWxH.h */
#define FONT_WIDTH           W
#define FONT_HEIGHT          H
#define FONT_BYTES_PER_ROW   ((W + 7) / 8)

const uint8_t *fontWxH_get_glyph(char c);
/* Returns FONT_BYTES_PER_ROW * FONT_HEIGHT bytes.
   Characters outside 0x20-0x7E return the space glyph. */
```

#### Verwendungsbeispiele

```bash
# 8×16 font, output to current directory
python generate_font.py 8x16 .

# 8×16 with DOS-style CP437 font
python generate_font.py 8x16 ./main --font "Perfect DOS VGA 437.ttf"

# 6×12 compact font
python generate_font.py 6x12 ./main

# 10×20 larger font with custom TTF
python generate_font.py 10x20 ./main --font /path/to/MyFont.ttf
```

#### Referenz zum Flash-Speicherbedarf

| Größe | Bytes/Glyphe | Gesamt (95 Zeichen) |
|------|-------------|------------------|
| 6×12 | 12 | 1.140 Bytes |
| 8×16 | 16 | 1.520 Bytes |
| 10×20 | 30 | 2.850 Bytes |
| 12×24 | 36 | 3.420 Bytes |

---

### 4. `raw2png/snap2png.py` — RGB565-Snapshot-Konverter

Konvertiert rohe Display-Snapshots, die von der Factory-App aufgenommen wurden (siehe `gfx_snapshot_begin` / `gfx_snapshot_end` in [esp32s3_zx3d50ce02s_usrc_4832_factory_app_display](esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md)), in standardisierte PNG-Bilder zur visuellen Prüfung und Fehlersuche.

#### Format der Rohdatei

```
Offset  Size  Description
──────  ────  ─────────────────────────────────────
0x00    4     Width  (uint32_t, little-endian)
0x04    4     Height (uint32_t, little-endian)
0x08    W×H×2 Raw RGB565 pixels, row-major order
```

#### RGB565 → RGB888-Konvertierung

```
RGB565 bit layout:  RRRRR GGGGGG BBBBB

R8 = (R5 << 3) | (R5 >> 2)   — scale 0-31 → 0-255
G8 = (G6 << 2) | (G6 >> 4)   — scale 0-63 → 0-255
B8 = (B5 << 3) | (B5 >> 2)   — scale 0-31 → 0-255
```

Die Bit-Expansion repliziert die am höchsten stehenden Bits in die frei gewordenen niederwertigen Bits, wodurch eine präzise Helligkeitsskalierung über den gesamten 8-Bit-Bereich hinweg erreicht wird.

#### Konvertierungsablauf

```mermaid
flowchart LR
    A[snap000.raw\n…snapNNN.raw] --> B[8-Byte-Header lesen\nBreite × Höhe]
    B --> C[W×H×2 Bytes lesen\nPixeldaten]
    C --> D[Für jedes Pixel:\nRGB565 → RGB888]
    D --> E[PIL Image.new RGB\nPixel für Pixel setzen]
    E --> F[img.save .png]
    F --> G[snap000.png\n…snapNNN.png]
```

#### Verwendungsbeispiele

```bash
# Convert single file (output: snap000.png)
python snap2png.py snap000.raw

# Convert all raw files in directory
python snap2png.py snap*.raw

# Convert single file with custom output name
python snap2png.py snap000.raw -o screenshot.png

# Process specific range
python snap2png.py snap00?.raw
```

---

## Modulabhängigkeiten

```mermaid
graph LR
    subgraph "Dieses Modul - Fertigungswerkzeuge"
        FA["flash_all.py"]
        FF["flash_factory.py"]
        GF["generate_font.py"]
        S2P["snap2png.py"]
    end

    subgraph "Python Packages (pip)"
        ESP["esptool"]
        PIL["Pillow"]
        PSer["pyserial"]
    end

    subgraph "Dateieingaben"
        CSV["partitions*.csv"]
        INST["installer/\nbootloader.bin\npartitions.bin\nfactory.bin"]
        RAW["*.raw-Snapshots\n(vom Gerät)"]
        TTF["*.ttf-Schriftartdatei\n(optional)"]
    end

    subgraph "Verwandte Module"
        DISP["[Anzeigemodul]\nesp32s3_zx3d50ce02s_usrc_4832\n_factory_app_display"]
        STOR["[Speichermodul]\nesp32s3_zx3d50ce02s_usrc_4832\n_factory_app_storage"]
        MAIN["[Hauptmodul]\nesp32s3_zx3d50ce02s_usrc_4832\n_factory_app_main"]
    end

    FA --> ESP
    FA --> PSer
    FA --> CSV
    FA --> INST
    FF --> ESP
    FF --> PSer
    FF --> CSV
    GF --> PIL
    GF --> TTF
    S2P --> PIL
    S2P --> RAW

    DISP -.->|"gfx_snapshot_begin/end\nerzeugt .raw-Dateien"| S2P
    DISP -.->|"verwendet Fontdaten,\nerzeugt von"| GF
    STOR -.->|"SD-Karte speichert\n.raw-Snapshots"| S2P
    MAIN -.->|"Factory-Binary\ngeflasht von"| FA
```

---

## Workflow-Integration

### Produktion / Erstes Flashen

```mermaid
sequenceDiagram
    participant Dev as Entwickler
    participant Script as flash_all.py
    participant Tool as esptool
    participant Board as ESP32-S3 Board

    Dev->>Script: python flash_all.py --recovery
    Script->>Script: find_factory_offset() → CSV durchsuchen
    Script->>Script: find_esp32_port() → USB-Ports durchsuchen
    Script->>Script: check_file() × 3 (bootloader, partitions, factory)
    Script->>Tool: esptool write_flash\n0x1000 bootloader.bin\n0xC000 partitions.bin\n<offset> factory.bin
    Tool->>Board: Flash-Sektoren löschen + beschreiben
    Board-->>Tool: ACK
    Tool-->>Script: exit 0
    Script-->>Dev: Flashen erfolgreich!
```

### Firmware-Entwicklungszyklus

```mermaid
sequenceDiagram
    participant Dev as Entwickler
    participant Build as idf.py build
    participant Script as flash_all.py
    participant Board as ESP32-S3-Board

    Dev->>Build: idf.py build
    Build-->>Dev: build/app.bin
    Dev->>Script: python flash_all.py --fw build/app.bin
    Script->>Script: find_esp32_port()
    Script->>Script: check_file(app.bin)
    Script->>Board: esptool write_flash 0x20000 app.bin
    Board-->>Script: fertig
    Script-->>Dev: Flashen erfolgreich!
```

### Snapshot-Debug-Workflow

```mermaid
sequenceDiagram
    participant Dev as Entwickler
    participant Board as ESP32-S3-Board
    participant SD as SD-Karte
    participant Script as snap2png.py

    note over Board: Factory-App läuft\nSnapshot über das Menü ausgelöst
    Board->>SD: snap000.raw schreiben\n(4B Breite + 4B Höhe + RGB565-Pixel)
    Dev->>SD: snap*.raw auf den PC kopieren
    Dev->>Script: python snap2png.py snap*.raw
    Script->>Script: Header parsen → W×H
    Script->>Script: RGB565 → RGB888 pro Pixel
    Script-->>Dev: snap000.png … (Bilder zum Ansehen)
```

### Schriftgenerierungs-Workflow

```mermaid
sequenceDiagram
    participant Dev as Entwickler
    participant Script as generate_font.py
    participant Firmware as Firmware ab Werk (gfx.c)

    Dev->>Script: python generate_font.py 8x16 ./main
    Script->>Script: System-Monospace-Schriftart finden
    Script->>Script: find_best_font_size() → Punktgröße
    Script->>Script: Globales y_offset berechnen (Baseline-Ausrichtung)
    Script->>Script: 95 ASCII-Glyphen in\n1-Bit-Bitmaps rendern
    Script-->>Dev: font8x16.c + font8x16.h
    Dev->>Firmware: font8x16.h in gfx.c einbinden\nfont8x16_get_glyph(c) aufrufen
    Firmware->>Firmware: Text mit Bitmap-Daten rendern
```

---

## Boardübergreifende Anwendbarkeit

Dieses Tools-Modul ist in der Praxis **boardunabhängig**. Identische Skripte (gleiche Funktionen, gleiche Logik) befinden sich im Factory-Tools-Verzeichnis jedes Boards:

| Board | Tools-Modul |
|-------|-------------|
| pibot_pendant_v1_0 | `pibot_pendant_v1_0_factory_app_tools` |
| esp32s3_8048s070c | `esp32s3_8048s070c_factory_app_tools` |
| esp32s3_bzm_tft35_gt911 | `esp32s3_bzm_tft35_gt911_factory_app_tools` |
| esp32s3_hmi43v3 | `esp32s3_hmi43v3_factory_app_tools` |
| esp32s3_zx3d50ce02s_usrc_4832 | **dieses Modul** |

Das einzige boardspezifische Element ist der **Factory-Partition-Offset**, der zur Laufzeit immer aus der `partitions*.csv` des Boards abgeleitet wird — kein Hardcoding erforderlich.

---

## Voraussetzungen

Installieren Sie alle erforderlichen Python-Pakete, bevor Sie ein Tool ausführen:

```bash
pip install esptool pillow pyserial
```

| Paket | Verwendet von | Zweck |
|---------|---------|---------|
| `esptool` | `flash_all.py`, `flash_factory.py` | Flash-Programmierung des ESP32 |
| `Pillow` | `generate_font.py`, `snap2png.py` | Bild- und Schriftarten-Rendering |
| `pyserial` | `flash_all.py`, `flash_factory.py` | Ermittlung der seriellen Schnittstellen |

---

## Verwandte Dokumentation

- [Factory App (übergeordnetes Modul)](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md) — Gesamtstruktur der Factory-Anwendung
- [Anzeigesubsystem](esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md) — Snapshot-Aufnahme und Schriftarten-Rendering mit `gfx.c` (Konsument der Ausgabe von `generate_font.py` und Erzeuger von `.raw`-Dateien)
- [Speichersubsystem](esp32s3_zx3d50ce02s_usrc_4832_factory_app_storage.md) — Ein- und Aushängen der SD-Karte zum Abrufen von `.raw`-Snapshots
- [Hauptanwendung](esp32s3_zx3d50ce02s_usrc_4832_factory_app_main.md) — Menü, SD-Aktualisierungsaktionen und Steuerung der Snapshots
- [Build- und Entwicklungstools](Build_and_Development_Tools.md) — Tools zur Ressourcenerzeugung auf der Host-Seite (`generate_resources.py`, `png_to_lvgl_c.py` usw.) für die Haupt-Firmware
