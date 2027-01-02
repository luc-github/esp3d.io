---
title: "pibot_pendant_v1_0_factory_app_tools"
---

# pibot_pendant_v1_0_factory_app_tools

## Einführung

Das Modul `pibot_pendant_v1_0_factory_app_tools` ist eine Sammlung von **Python-Dienstprogrammen auf der Host-Seite**, die den Workflow für die Werkswerk-Programmierung, das Testen und die Entwicklung des **PiBot CNC Pendant v1.0** unterstützen. Diese Werkzeuge laufen auf einem Entwicklungs-PC, nicht auf dem ESP32-Ziel selbst.

Das Modul enthält vier unabhängige Skripte, die sich in `boards/pibot_pendant_v1_0/Factory/tools/` befinden:

| Skript | Zweck |
|---|---|
| `flash_all.py` | Flashen in mehreren Modi: Recovery, vollständig oder nur Firmware |
| `flash_factory.py` | Gezieltes Flashen der Factory-Partition |
| `generate_font/generate_font.py` | C/H-Dateien für Bitmap-Schriften für die Anzeige der Factory-App generieren |
| `raw2png/snap2png.py` | Rohe RGB565-Ansichtsaufnahmen in PNG-Bilder konvertieren |

Diese Werkzeuge sind das operative Gegenstück zu der eingebetteten Factory-Anwendung, die in [pibot_pendant_v1_0_factory_app_main.md](pibot_pendant_v1_0_factory_app_main.md) dokumentiert ist. Ähnliche Werkzeugsätze existieren für andere unterstützte Boards (siehe die Geschwistermodule `esp32s3_8048s070c_factory_app`, `esp32s3_bzm_tft35_gt911_factory_app` usw.).

---

## Position des Moduls in der Factory-App

```mermaid
graph TD
    subgraph pibot_pendant_v1_0_factory_app["pibot_pendant_v1_0_factory_app (übergeordnet)"]
        MAIN["pibot_pendant_v1_0_factory_app_main\n(main.c - Menü, OTA, SD-Update)"]
        DISPLAY["pibot_pendant_v1_0_factory_app_display\n(gfx.c, ili9341.c)"]
        INPUT["pibot_pendant_v1_0_factory_app_input\n(buttons.c, encoder.c, touch.c, buzzer.c)"]
        STORAGE["pibot_pendant_v1_0_factory_app_storage\n(sdcard.c)"]
        TOOLS["pibot_pendant_v1_0_factory_app_tools\n(hostseitige Python-Tools)"]
    end

    TOOLS -->|"flasht"| TARGET["ESP32-Ziel\n(PiBot Pendant v1.0)"]
    TOOLS -->|"generiert Schriftarten für"| DISPLAY
    TOOLS -->|"dekodiert Momentaufnahmen von"| DISPLAY

    style TOOLS fill:#e8f5e9,stroke:#388e3c
```

Das Tools-Modul ist **zur Laufzeit vom eingebetteten Code entkoppelt** — es wirkt nur zur Build-Zeit und während der Fabrikations- bzw. Entwicklungsabläufe auf der Host-Maschine.

---

## Architekturübersicht

```mermaid
graph LR
    subgraph Host["Host-PC (Python 3)"]
        FA["flash_all.py\n─────────────\nRecovery / vollständig / Firmware"]
        FF["flash_factory.py\n─────────────\nnur Factory-Partition"]
        GF["generate_font.py\n─────────────\nBitmap-Font-Generator"]
        S2P["snap2png.py\n─────────────\nRGB565 → PNG-Konverter"]
    end

    subgraph Deps["Python-Abhängigkeiten"]
        ESPTool["esptool\n(pip install esptool)"]
        Pillow["Pillow / PIL\n(pip install pillow)"]
        PySerial["pyserial\n(serial.tools.list_ports)"]
    end

    subgraph Artifacts["Build-Artefakte / Eingaben"]
        CSV["partitions*.csv"]
        BOOT["installer/bootloader.bin"]
        PART["installer/partitions.bin"]
        FACT["installer/factory.bin"]
        FW["firmware.bin (app0)"]
        TTF["*.ttf (System- oder benutzerdefinierte Schriftart)"]
        RAW[".raw Snapshot-Dateien (von der SD-Karte)"]
    end

    subgraph Outputs["Generierte Ausgaben"]
        PNG[".png Bilddateien"]
        FONT_H["fontWxH.h"]
        FONT_C["fontWxH.c"]
    end

    FA --> ESPTool
    FA --> PySerial
    FA --> CSV
    FA --> BOOT
    FA --> PART
    FA --> FACT
    FA --> FW

    FF --> ESPTool
    FF --> PySerial
    FF --> CSV
    FF --> FACT

    GF --> Pillow
    GF --> TTF
    GF --> FONT_H
    GF --> FONT_C

    S2P --> Pillow
    S2P --> RAW
    S2P --> PNG
```

---

## Tool 1: `flash_all.py` — Flash-Skript mit mehreren Modi

### Zweck

Bietet einen einzigen Einstiegspunkt für alle Flash-Szenarien während der Einrichtung in der Fabrik und der Firmware-Entwicklung. Es umhüllt `esptool` mit modusspezifischer Logik, automatischer Port-Erkennung und einer Offset-Auflösung, die die Partitionstabelle berücksichtigt.

### Betriebsmodi

```mermaid
flowchart TD
    Start([Start]) --> ParseArgs["Argumente parsen"]
    ParseArgs --> ModeCheck{Modus?}

    ModeCheck -->|"--recovery"| Recovery["Flash:\n• bootloader @ 0x1000\n• partitions @ 0xC000\n• factory @ auto-offset"]
    ModeCheck -->|"--full --fw-file fw.bin"| Full["Flash:\n• bootloader @ 0x1000\n• partitions @ 0xC000\n• factory @ auto-offset\n• firmware @ 0x20000"]
    ModeCheck -->|"--fw fw.bin"| FwOnly["Flash:\n• firmware @ 0x20000 only"]

    Recovery --> PortDetect["Automatische Erkennung oder --port verwenden"]
    Full --> PortDetect
    FwOnly --> PortDetect

    PortDetect --> FileCheck["Prüfen, ob alle Dateien existieren"]
    FileCheck --> FlashCmd["esptool write_flash"]
    FlashCmd --> Done([Fertig])

    style Recovery fill:#fff3e0
    style Full fill:#e3f2fd
    style FwOnly fill:#f3e5f5
```

### Flash-Adressübersicht

| Bereich | Offset | Datei |
|---|---|---|
| Bootloader | `0x1000` | `installer/bootloader.bin` |
| Partitionstabelle | `0xC000` | `installer/partitions.bin` |
| OTA-Daten | `0x10000` | _(_von diesem Tool wird nicht direkt geflasht_)_ |
| app0 (Hauptfirmware) | `0x20000` | vom Benutzer bereitgestelltes `fw.bin` |
| Factory-App | automatisch erkannt | `installer/factory.bin` (typischerweise `0x780000` für das 8-MB-Layout seit a14) |

> Der Offset der Factory-Partition ist **nicht hartcodiert**. `find_factory_offset()` liest die erste passende `partitions*.csv` im Projektbaum und extrahiert den Offset aus der Zeile, in der die Spalte für den Subtyp `factory` lautet. Der Standard-Fallback ist `0x780000` (8-MB-Layout; die Skripte sagten `0x7A0000` vor a14). Die Referenzkommentare in `flash_all.py` geben `FLASHFS_OFFSET` 0x660000 (8 MB) / 0x2E0000 (4 MB) und `FACTORY_OFFSET` 0x780000 (8 MB) an.

### Logik zur automatischen Port-Erkennung

`find_esp32_port()` durchläuft `serial.tools.list_ports.comports()` und gleicht die Beschreibungsstrings mit bekannten Schlüsselwörtern für USB-UART-Chips ab: `CP210`, `CH340`, `CH910`, `FTDI`, `USB Serial`, `USB-SERIAL`. Wenn kein Schlüsselwort passt, wird der erste verfügbare Port verwendet.

### Verwendungsbeispiele

```bash
# First-time factory setup (bootloader + partitions + factory only)
python flash_all.py --recovery

# Complete flash: all partitions + main firmware
python flash_all.py --full --fw-file build/pibot_pendant_v1_0.bin

# Development iteration: update firmware only
python flash_all.py --fw build/pibot_pendant_v1_0.bin

# Specify port explicitly
python flash_all.py --recovery --port COM3
python flash_all.py --recovery --port /dev/ttyUSB0

# Custom baud rate
python flash_all.py --fw build/app.bin --port /dev/ttyUSB0 --baud 115200
```

### Wichtige Funktionen

| Funktion | Beschreibung |
|---|---|
| `main()` | Argument-Parsing, Modus-Dispatch, Dateiüberprüfung, ruft `flash()` auf |
| `find_factory_offset()` | Parst `partitions*.csv`, um den Offset der Factory-Partition zu ermitteln |
| `find_esp32_port()` | Erkennt die serielle USB-Schnittstelle des ESP32 automatisch |
| `check_file(path, name)` | Überprüft, ob eine erforderliche Binärdatei existiert, und gibt ihre Größe aus |
| `flash(port, baud, files)` | Erstellt und führt den Befehl `esptool write_flash` über subprocess aus |

---

## Werkzeug 2: `flash_factory.py` — Flashen der Factory-Partition

### Zweck

Eine fokussierte Variante mit Einzelaufgabe von `flash_all.py`, die **nur die Factory-/Recovery-Partition** flasht. Nützlich, wenn Bootloader und Partitionstabelle bereits vorhanden sind und nur die Factory-Firmware aktualisiert werden muss (z. B. nach einem Update der Factory-App ohne Änderung des Partitionslayouts).

### Ablauf

```mermaid
flowchart TD
    Start([Start]) --> ParseArgs["--port, --bin, --offset, --baud auswerten"]
    ParseArgs --> BinCheck{"installer/factory.bin\nvorhanden?"}
    BinCheck -->|Nein| Err1(["Ende: Datei nicht gefunden"])
    BinCheck -->|Ja| OffsetCheck{"--offset\nangegeben?"}
    OffsetCheck -->|Ja| UseManual["Manuellen Offset verwenden"]
    OffsetCheck -->|Nein| FindCSV["find_factory_offset()\ndurchsucht partitions*.csv"]
    FindCSV --> Found{"Gefunden?"}
    Found -->|Nein| Err2(["Abbruch: Offset konnte nicht ermittelt werden\nHinweis: --offset verwenden"])
    Found -->|Ja| UseAuto["Offset aus CSV verwenden"]
    UseManual --> PortDetect["find_esp32_port(), wenn kein --port"]
    UseAuto --> PortDetect
    PortDetect --> Flash["esptool write_flash\n<offset> factory.bin"]
    Flash --> Done([Fertig])
```

### CSV-Suchmuster

`flash_factory.py` sucht die CSV-Datei der Partition in einer größeren Auswahl an Mustern als `flash_all.py`:

```python
PARTITION_CSV_PATTERNS = [
    "partitions*.csv",
    "boards/*/partitions*.csv",
    "boards/*/*/partitions*.csv",
]
```

### Verwendungsbeispiele

```bash
# Auto-detect everything (port and offset)
python flash_factory.py

# Specify port only
python flash_factory.py --port /dev/ttyUSB0

# Override offset (e.g., for a 4 MB flash layout)
python flash_factory.py --offset 0x3A0000

# Custom binary path and explicit port
python flash_factory.py --bin path/to/my_factory.bin --port COM4
```

### Hauptfunktionen

| Funktion | Beschreibung |
|---|---|
| `main()` | Einstiegspunkt: ermittelt Offset und Port, ruft den `esptool`-Subprozess auf |
| `find_factory_offset()` | Sucht in `PARTITION_CSV_PATTERNS` nach der Zeile mit dem Factory-Subtyp |
| `find_esp32_port()` | Automatische Erkennung des USB-UART-Chips (gleiche Logik wie `flash_all.py`) |

---

## Tool 3: `generate_font/generate_font.py` — Bitmap-Font-Generator

### Zweck

Erzeugt **C-Quelldateien und Header-Dateien** mit einer gerasterten Bitmap-Schriftart zur Verwendung im Software-Framebuffer-Renderer der Factory-App (`gfx.c` / `ili9341.c` — siehe [pibot_pendant_v1_0_factory_app_display.md](pibot_pendant_v1_0_factory_app_display.md)). Die Factory-App verwendet kein LVGL; sie steuert das ILI9341-Display direkt mit einem eigenen Pixel-Renderer, der diese Bitmap-Glyphen verarbeitet.

### Format der Fontdaten

Jedes Zeichen belegt eine feste Zelle von `W × H` Pixeln, gespeichert als **1 Bit pro Pixel, MSB = linkes Pixel**. Die Glyphendaten werden in Zeilenreihenfolge (row-major) gespeichert:

```
bytes_per_row   = ceil(W / 8)
bytes_per_glyph = bytes_per_row × H
```

Abdeckung: ASCII-Druckbereich `0x20` (Leerzeichen) bis `0x7E` (Tilde) — insgesamt 95 Zeichen.

### Generierungs-Pipeline

```mermaid
flowchart LR
    TTF["TTF-Schriftartdatei\n(System oder --font)"] --> FindSize["find_best_font_size()\ngrößte pt, die in W×H passt"]
    FindSize --> Render["render_font()\nPillow ImageDraw pro Glyph\nASCII 0x20-0x7E"]
    Render --> Align["Globale vertikale Ausrichtung:\nalle Glyphen in der Zelle zentrieren\nmittels Bounding-Box-Scan"]
    Align --> Threshold["Schwellenwert: Pixel > 127 → Bit 1"]
    Threshold --> Pack["Zeilen MSB-first packen\n1 Bit / Pixel → Bytes"]
    Pack --> GenC["generate_c_files()\nfontWxH.c schreiben\nfontWxH.h schreiben"]

    subgraph Output["Ausgabedateien"]
        HC["fontWxH.h\n──────────────\n#define FONT_WIDTH W\n#define FONT_HEIGHT H\n#define FONT_BYTES_PER_ROW\nconst uint8_t *fontWxH_get_glyph(char c)"]
        CC["fontWxH.c\n──────────────\nstatic const uint8_t font_data[][B]\nImplementierung von fontWxH_get_glyph()"]
    end

    GenC --> HC
    GenC --> CC
```

### Strategie für die vertikale Ausrichtung

Anstatt fest codierter Baseline-Konstanten zu verwenden, durchsucht das Tool alle 95 Glyphen, um die globale Bounding Box zu bestimmen, und zentriert anschließend den gesamten Glyphensatz vertikal innerhalb der Zielzelle:

```
max_top    = min(bbox.top)    across all glyphs   (most negative y)
max_bottom = max(bbox.bottom) across all glyphs
total_height = max_bottom - max_top
y_offset = max(0, (target_h - total_height) / 2) - max_top
```

Dies erzeugt konsistente Baselines über verschiedene TTF-Dateien und Punktgrößen hinweg.

### Generierte API

```c
// fontWxH.h
#define FONT_WIDTH         W
#define FONT_HEIGHT        H
#define FONT_BYTES_PER_ROW ceil(W/8)

// Returns pointer to (FONT_BYTES_PER_ROW × FONT_HEIGHT) bytes of glyph bitmap.
// Characters outside [0x20, 0x7E] map to the space glyph (font_data[0]).
const uint8_t *fontWxH_get_glyph(char c);
```

### Font-Suchpriorität

```mermaid
flowchart TD
    CLI{"--font path.ttf\nspecified?"}
    CLI -->|Ja| Validate["Prüfen, ob der Pfad existiert"]
    CLI -->|Nein| Search["find_monospace_font()\nSearch system paths"]
    Search --> Linux["Linux:\nDejaVuSansMono.ttf\nLiberationMono-Regular.ttf"]
    Search --> Mac["macOS:\nMenlo.ttc, Monaco.dfont\nCourier New.ttf"]
    Search --> Win["Windows:\nconsola.ttf, cour.ttf\nlucon.ttf"]
    Validate --> Use["Mit gewählter Schriftart rendern"]
    Linux --> Use
    Mac --> Use
    Win --> Use
    Search -->|"Nichts gefunden"| Error(["Exit with install hint\nand download URL"])
```

### Verwendungsbeispiele

```bash
# 8×16 cell, current directory, system monospace font
python generate_font.py 8x16

# Output to factory main source directory
python generate_font.py 8x16 boards/pibot_pendant_v1_0/Factory/main

# Use a specific DOS-style font (recommended for readability)
python generate_font.py 8x16 . --font "Perfect DOS VGA 437.ttf"

# Smaller font for dense info display
python generate_font.py 6x12 ./main

# Larger font with explicit path
python generate_font.py 10x20 ./main --font /path/to/MyFont.ttf
```

### Schätzungen zur Flash-Größe

| Zellgröße | Bytes pro Glyph | Gesamt (95 Zeichen) |
|---|---|---|
| 6×12 | 12 | ~1,1 KB |
| 8×16 | 16 | ~1,5 KB |
| 10×20 | 30 | ~2,8 KB |
| 16×32 | 64 | ~6,1 KB |

### Wichtige Funktionen

| Funktion | Beschreibung |
|---|---|
| `main()` | CLI-Parsing, steuert die Pipeline |
| `find_monospace_font()` | Betriebssystemsabhängige Suche nach einer geeigneten TTF-Schriftart |
| `find_best_font_size(font_path, w, h)` | Findet die größte Punktgröße, deren gerenderte Glyphen in `W×H` passen |
| `render_font(font_path, w, h)` | Rendert alle 95 Glyphen mit konsistenter vertikaler Ausrichtung mithilfe von Pillow |
| `generate_c_files(glyphs, w, h, output_dir)` | Schreibt die Ausgabedateien `.c` und `.h` mit den Bitmap-Daten |

---

## Tool 4: `raw2png/snap2png.py` — Snapshot-Konverter

### Zweck

Wandelt rohe Display-Snapshot-Dateien (`.raw`), die von der Factory-App aufgenommen wurden, in anzeigbare `.png`-Bilder um. Die Funktionen `gfx_snapshot_begin()` / `gfx_snapshot_end()` / `snap_write()` der Factory-App (siehe [pibot_pendant_v1_0_factory_app_display.md](pibot_pendant_v1_0_factory_app_display.md)) schreiben den Inhalt des Framebuffers in einem kompakten Binärformat auf die SD-Karte. Dieses Tool dekodiert diese Dateien auf dem Host-Rechner zur Inspektion und Fehlersuche.

### Format der Rohdateien

```
Offset    Size       Type        Field
────────────────────────────────────────────
0x00      4 bytes    uint32_le   Image width  (pixels)
0x04      4 bytes    uint32_le   Image height (pixels)
0x08      W×H×2      uint16_le[] RGB565 pixels, row-major order
```

Gesamte Dateigröße: `8 + width × height × 2` Bytes.

### RGB565 → RGB888-Konvertierung

Jeder 16-Bit-RGB565-Pixel wird mithilfe von **Bit-Replikation** (nicht Null-Auffüllung) auf 24-Bit-RGB888 erweitert, um die Helligkeitsgenauigkeit über den gesamten Wertebereich hinweg zu erhalten:

```python
r = (r5 << 3) | (r5 >> 2)   # 5-bit → 8-bit  (0x1F → 0xFF)
g = (g6 << 2) | (g6 >> 4)   # 6-bit → 8-bit  (0x3F → 0xFF)
b = (b5 << 3) | (b5 >> 2)   # 5-bit → 8-bit  (0x1F → 0xFF)
```

### Konvertierungsablauf

```mermaid
flowchart LR
    RAW[".raw-Datei\n(Ausgabe auf SD-Karte)"] --> Header["uint32_le Breite lesen\nuint32_le Höhe lesen"]
    Header --> ReadPixels["W × H × 2 Bytes lesen\n(RGB565-Pixeldaten)"]
    ReadPixels --> Loop["Für jedes Pixel:\nrgb565_to_rgb888()"]
    Loop --> PillowImg["PIL Image RGB erstellen\nW × H Pixel"]
    PillowImg --> SavePNG[".png-Ausgabe\n(gleicher Name ohne Endung oder mit -o überschrieben)"]
```

### Verwendungsbeispiele

```bash
# Single file — output: snap000.png
python snap2png.py snap000.raw

# Batch conversion of all snapshots from the SD card
python snap2png.py snap*.raw

# Custom output filename (single input only)
python snap2png.py snap000.raw -o before_update.png

# Convert from a mounted SD card path
python snap2png.py /media/sdcard/snap*.raw
```

### Wichtige Funktionen

| Funktion | Beschreibung |
|---|---|
| `main()` | Argument-Parsing, Durchlaufen der Dateien, Aufruf von `convert_raw_to_png()` |
| `convert_raw_to_png(raw_path, output_path)` | Liest den Header, dekodiert die Pixeldaten, speichert das PNG über Pillow |
| `rgb565_to_rgb888(pixel)` | Farbtiefenerweiterung durch Bit-Replikation für einen einzelnen RGB565-Pixel |

---

## Zusammenhänge zwischen den Werkzeugen und Einbindung in den Arbeitsablauf

```mermaid
sequenceDiagram
    participant Dev as Entwickler / Fertigungslinie
    participant FA as flash_all.py
    participant FF as flash_factory.py
    participant GF as generate_font.py
    participant S2P as snap2png.py
    participant ESP as ESP32-Zielplattform
    participant SD as SD-Karte

    Note over Dev,ESP: Ersteinrichtung des Boards (Fertigungslinie)
    Dev->>FA: python flash_all.py --recovery
    FA->>ESP: esptool: Bootloader (0x1000) + Partitionen (0xC000) + Factory (Auto-Offset)

    Note over Dev,ESP: Firmware-Entwicklungszyklus
    Dev->>FA: python flash_all.py --fw firmware.bin
    FA->>ESP: esptool: Firmware → app0 @ 0x20000

    Note over Dev,ESP: Nur Factory-App aktualisieren
    Dev->>FF: python flash_factory.py
    FF->>ESP: esptool: factory.bin → per CSV ermittelter Offset

    Note over Dev,GF: Vorbereitung der Anzeigeschrift (Build-Zeit)
    Dev->>GF: python generate_font.py 8x16 ./main
    GF-->>Dev: font8x16.c + font8x16.h
    Note over Dev: Factory-App mit neuer Schrift neu erstellen → factory.bin

    Note over Dev,S2P: Debug-/Screenshot-Workflow
    ESP->>SD: Die Factory-App schreibt snap000.raw, snap001.raw...
    Dev->>S2P: python snap2png.py snap*.raw
    S2P-->>Dev: snap000.png, snap001.png (Screenshots zum Anzeigen)
```

---

## Abhängigkeiten und Voraussetzungen

| Abhängigkeit | Benötigt von | Installation |
|---|---|---|
| Python ≥ 3.8 | Alle Tools | Python des Systems oder virtuelle Umgebung |
| `esptool` | `flash_all.py`, `flash_factory.py` | `pip install esptool` |
| `pyserial` | `flash_all.py`, `flash_factory.py` | `pip install pyserial` |
| `Pillow` | `generate_font.py`, `snap2png.py` | `pip install pillow` |
| Eine TTF-Monospace-Schriftart | `generate_font.py` | Vom System bereitgestellt oder manuell heruntergeladen |

> **Empfohlene Schriftart** für `generate_font.py`: *Perfect DOS VGA 437* von Zeh Fernando (kostenlos, vollständige CP437-Abdeckung).  
> Download: https://www.dafont.com/perfect-dos-vga-437.font  
> Beste Ergebnisse bei Vielfachen von 8 px Höhe: `8x16`, `16x32`.

---

## Verzeichnisstruktur des Installers

Die Flash-Skripte erwarten vorgebaute Binärdateien in einem Unterverzeichnis `installer/` relativ zum Speicherort des Skripts:

```
boards/pibot_pendant_v1_0/Factory/tools/
├── flash_all.py
├── flash_factory.py
├── installer/
│   ├── bootloader.bin     ← custom bootloader (see pibot_pendant_v1_0_bootloader.md)
│   ├── partitions.bin     ← compiled partition table binary
│   └── factory.bin        ← compiled factory app binary
├── generate_font/
│   └── generate_font.py
└── raw2png/
    └── snap2png.py
```

Die Binärdateien in `installer/` sind Build-Ergebnisse:
- `bootloader.bin` und `factory.bin` — erzeugt durch `idf.py build` in `boards/pibot_pendant_v1_0/Factory/`
- `partitions.bin` — erzeugt durch `gen_esp32part.py` aus den `partitions*.csv` des Projekts
- Haupt-Firmware-Binärdatei — separat aus dem Root-Projekt mittels `idf.py build` erstellt

---

## Verwandte Dokumentation

| Dokument | Beziehung |
|---|---|
| [pibot_pendant_v1_0_factory_app_main.md](pibot_pendant_v1_0_factory_app_main.md) | Eingebettete Factory-App, die auf dem Ziel läuft; diese Tools flashen sie und unterstützen sie |
| [pibot_pendant_v1_0_factory_app_display.md](pibot_pendant_v1_0_factory_app_display.md) | `gfx.c` / `ili9341.c` — verwendet Schriftarten aus `generate_font.py`; erzeugt `.raw`-Snapshots, die von `snap2png.py` dekodiert werden |
| [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md) | Benutzerdefinierter Bootloader, der mit `flash_all.py --recovery` geflasht wird |
| [Factory/factory_app_technical_doc.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/factory_app_technical_doc.md) | Ausführliche technische Referenz für das gesamte Factory-App-System |
| [guides/tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md) | Leitfaden für die Host-Tools des gesamten Projekts (WebSocket-Test, Bridge, Simulator, Build-Skripte) |
| [guides/board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md) | Kontext zum Build-System: Aufbau der Partitionstabelle, Binärpfade, Variantensystem |
