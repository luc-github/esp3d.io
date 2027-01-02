---
title: "esp32s3_8048s070c_factory_app_tools"
---

# esp32s3_8048s070c_factory_app_tools

Python-Dienstprogramme auf der Host-Seite für Fertigung, Entwicklung und Arbeiten an der Asset-Pipeline auf dem Board **ESP32-S3 8048S070C** (800×480, 7-Zoll kapazitiver Touchscreen). Diese Skripte laufen auf dem PC eines Entwicklers — niemals auf dem eingebetteten Gerät — und decken drei Bereiche ab:

1. **Flashen** — Firmware und Partitions-Images über eine serielle Schnittstelle auf ein Gerät schreiben.
2. **Schriftartgenerierung** — TTF-Schriftarten in Bitmap-C-Arrays kompilieren, die von der Anzeigeschicht der Factory-App verwendet werden.
3. **Snapshot-Konvertierung** — RGB565-Rohaufnahmen, die von der laufenden Factory-App erzeugt werden, in anzeigbare PNG-Dateien dekodieren.

> **Elternmodul:** [esp32s3_8048s070c_factory_app](esp32s3_8048s070c_factory_app.md)  
> **Entsprechende Werkzeuge für andere Boards:** [pibot_pendant_v1_0_factory_app_tools](pibot_pendant_v1_0_factory_app_tools.md)

---

## Verzeichnisstruktur

```
boards/esp32s3_8048s070c/Factory/tools/
├── flash_all.py                  # Multi-mode full-device flash utility
├── flash_factory.py              # Single-partition factory flash utility
├── generate_font/
│   └── generate_font.py          # Bitmap font C-source generator
└── raw2png/
    └── snap2png.py               # RGB565 raw → PNG converter
```

---

## Architekturübersicht

```mermaid
graph TD
    subgraph Host["Host-PC (Python)"]
        FA[flash_all.py]
        FF[flash_factory.py]
        GF[generate_font.py]
        S2P[snap2png.py]
    end

    subgraph Artifacts["Build / Binärartefakte"]
        BOOT[installer/bootloader.bin]
        PART[installer/partitions.bin]
        FACT[installer/factory.bin]
        FW[firmware.bin]
        CSV[partitions*.csv]
        TTF[TrueType-Schriftart .ttf]
        RAW[Snapshot-.raw-Dateien]
    end

    subgraph Device["ESP32-S3-Gerät"]
        FLASH[(SPI-Flash)]
        UART[UART / USB-UART-Brücke]
    end

    subgraph Outputs["Generierte Ausgaben"]
        CSRC[fontWxH.c / .h]
        PNG[Snapshot-.png]
    end

    FA -- liest --> BOOT
    FA -- liest --> PART
    FA -- liest --> FACT
    FA -- liest --> FW
    FA -- liest Offset von --> CSV
    FA -- esptool --> UART --> FLASH

    FF -- liest --> FACT
    FF -- liest Offset von --> CSV
    FF -- esptool --> UART --> FLASH

    GF -- liest --> TTF
    GF -- schreibt --> CSRC

    S2P -- liest --> RAW
    S2P -- schreibt --> PNG
```

---

## Tool-Referenz

### 1. `flash_all.py` — Flash-Dienstprogramm mit mehreren Modi

#### Zweck

Steuert alle Flash-Szenarien – von der Erstinbetriebnahme des Boards bis zur iterativen Firmware-Entwicklung. Drei sich gegenseitig ausschließende Modi decken jeden Anwendungsfall ab.

#### Flash-Modi

| Flag | Anwendungsfall | Was geschrieben wird |
|---|---|---|
| `--recovery` | Ersteinrichtung, Wiederherstellung nach einem Brick | Bootloader + Partitionstabelle + Factory-App |
| `--full --fw <bin>` | Saubere vollständige Installation | Bootloader + Partitionstabelle + Factory-App + Hauptfirmware |
| `--fw <bin>` | Dev-Iteration | nur Hauptfirmware → `app0` bei `0x20000` |

#### Flash-Adressübersicht

```
SPI Flash (8 MB layout)
─────────────────────────────────────────────────────────────────
0x001000   bootloader.bin          (44 KB reserved space)
0x00C000   partitions.bin
0x010000   otadata
0x020000   app0   ← --fw / --full target
  ...
0x660000   filesystem partition
0x7A0000   factory.bin  ← offset auto-detected from partitions*.csv
```

> **Hinweis:** Der Offset der Factory-Partition wird dynamisch aus der ersten passenden `partitions*.csv` im Arbeitsverzeichnisbaum gelesen. Der fest codierte Fallback ist `0x7A0000` (8-MB-Layout).

#### Logik zur automatischen Port-Erkennung

```mermaid
flowchart LR
    Start([start]) --> Check{--port angegeben?}
    Check -- ja --> Use[angegebenen Port verwenden]
    Check -- nein --> Scan[list_ports.comports]
    Scan --> Keyword{CP210x / CH340 /\nCH910 / FTDI-Schlüsselwort\nin der Beschreibung?}
    Keyword -- ja --> First[erster passender Port]
    Keyword -- nein --> Fallback[erster Port in der Liste]
    First --> Use
    Fallback --> Use
    Use --> Flash[esptool write_flash]
```

#### Wichtige Parameter

| Parameter | Standard | Beschreibung |
|---|---|---|
| `--port / -p` | automatisch erkannt | Serielle Schnittstelle (z. B. `/dev/ttyUSB0`, `COM3`) |
| `--baud` | `460800` | Baudrate beim Flashen |
| `--fw / --firmware` | — | Pfad zur Haupt-Firmware-Binärdatei (erforderlich mit `--full`) |
| `--fw-file` | — | Alias für `--fw`, wenn zusammen mit `--full` verwendet |

#### Verwendungsbeispiele

```bash
# Restore a bricked device (no firmware needed)
python flash_all.py --recovery

# Complete clean install
python flash_all.py --full --fw build/pibot_pendant.bin

# Dev iteration: firmware only
python flash_all.py --fw build/pibot_pendant.bin

# Specify port explicitly
python flash_all.py --recovery --port /dev/ttyUSB0
python flash_all.py --full --fw build/pibot_pendant.bin --port COM3
```

---

### 2. `flash_factory.py` — Flash-Dienstprogramm für die Factory-Partition

#### Zweck

Spezialisiertes Dienstprogramm, um **nur** die Factory-Recovery-Partition neu zu flashen. Nützlich, wenn die Factory-App unabhängig von der Haupt-Firmware aktualisiert wurde oder wenn das Recovery-Image schnell aktualisiert werden soll, ohne die in `app0` laufende Firmware zu stören.

#### Ermittlung des Offsets

Durchsucht drei CSV-Glob-Muster in der Reihenfolge:

```
partitions*.csv
boards/*/partitions*.csv
boards/*/*/partitions*.csv
```

Parst jede CSV-Zeile, um die Spalte zu finden, in der das Subtyp-Feld `factory` entspricht (Groß-/Kleinschreibung wird ignoriert), und gibt den zugehörigen Offset-Wert zurück.

#### Wichtige Parameter

| Parameter | Standard | Beschreibung |
|---|---|---|
| `--port / -p` | automatisch erkannt | Serielle Schnittstelle |
| `--bin / -b` | `installer/factory.bin` | Zu flashende Binärdatei |
| `--baud` | `460800` | Baudrate für das Flashen |
| `--offset / -o` | automatisch aus CSV | Manuelle Überschreibung des Partitions-Offsets |

#### Verwendungsbeispiele

```bash
# Auto-detect everything
python flash_factory.py

# Specify port only
python flash_factory.py --port /dev/ttyUSB0

# Custom binary and offset
python flash_factory.py --bin my_factory.bin --offset 0x7A0000

# Override offset without a custom binary
python flash_factory.py --port COM4 --offset 0x7A0000
```

---

### 3. `generate_font/generate_font.py` — Bitmap-Font-Generator

#### Zweck

Wandelt eine TrueType-Schriftart in C-Quelldateien (`fontWxH.c` / `fontWxH.h`) um, die die Anzeigeschicht der Factory-App (`gfx.c`) für das Rendern von Text verwendet. Siehe [esp32s3_8048s070c_factory_app_display](esp32s3_8048s070c_factory_app_display.md), wie diese Arrays von `gfx_draw_char` und `gfx_draw_string` verwendet werden.

#### Zeichenumfang

Druckbarer ASCII-Bereich **0x20 (Leerzeichen) bis 0x7E (Tilde)** — insgesamt 95 Zeichen. Nicht druckbare Zeichen werden zur Laufzeit durch das Leerzeichen-Glyphen ersetzt.

#### Generierungs-Pipeline

```mermaid
flowchart TD
    A([Start: WxH + font.ttf]) --> B[find_best_font_size\nPunktgröße von 6 bis H+10 durchlaufen\nGlyph in W x H Zelle einpassen]
    B --> C[render_font\nPillow ImageDraw pro Zeichen]
    C --> D[Aszendent und Deszendent global messen\nüber alle 95 Zeichen]
    D --> E[Gesamtes Glyphenset in y zentrieren\ninnerhalb der Zielzellhöhe]
    E --> F[jedes einzelne Glyph in x zentrieren\ninnerhalb der Zielzellbreite]
    F --> G[Schwellwert: Pixel größer als 127\nergibt 1 Bit pro Pixel]
    G --> H[Bits MSB zuerst packen\nbytes_per_row = W geteilt durch 8 aufgerundet]
    H --> I[generate_c_files\nfontWxH.h + fontWxH.c]
    I --> J([fertig])
```

#### Struktur der Ausgabedateien

**Header (`fontWxH.h`)**
```c
#define FONT_WIDTH          W
#define FONT_HEIGHT         H
#define FONT_BYTES_PER_ROW  /* ceil(W / 8) */

const uint8_t *fontWxH_get_glyph(char c);
```

**Quelldatei (`fontWxH.c`)**
```c
static const uint8_t font_data[][bytes_per_glyph] = {
    { 0x00, 0x00, ... },  /* 0x20 ' ' */
    { 0x00, 0x18, ... },  /* 0x21 '!' */
    ...                   /* 0x7E '~' */
};

const uint8_t *fontWxH_get_glyph(char c) {
    if (c < 0x20 || c > 0x7E) return font_data[0];  /* fallback: space */
    return font_data[c - 0x20];
}
```

#### Speicherbedarf für die Glyphen

| Zellgröße | Bytes/Zeile | Bytes/Glyphe | Gesamt (95 Zeichen) |
|---|---|---|---|
| 6×12 | 1 | 12 | 1.140 Bytes |
| 8×16 | 1 | 16 | 1.520 Bytes |
| 10×20 | 2 | 40 | 3.800 Bytes |
| 16×32 | 2 | 64 | 6.080 Bytes |

Diese Größen passen problemlos in den Flash-Speicher des ESP32 und können für schnellen Zugriff im DRAM abgelegt werden.

#### Schrifterkennung (ohne `--font`-Flag)

Durchsucht systemspezifische Pfade nach einer Monospace-TTF-Schriftart (DejaVu Sans Mono, Liberation Mono, Menlo, Consolas, Courier New, Lucida Console). Beendet das Programm mit einer Fehlermeldung, die Hinweise zur Behebung enthält, wenn keine gefunden wird.

#### Empfohlene Schriftart

**Perfect DOS VGA 437** von Zeh Fernando (kostenlos) liefert die größte Ähnlichkeit mit dem CP437/DOS-Look, der in der Werks-Benutzeroberfläche verwendet wird. Am besten in Vielfachen von 8: `8x16`, `16x32`, `24x48`.  
Download: https://www.dafont.com/perfect-dos-vga-437.font

#### Wichtige Parameter

| Positionales Argument / Flag | Beschreibung |
|---|---|
| `<WxH>` | Zellabmessungen, z. B. `8x16`, `10x20` (Bereich: 4–32 breit, 6–64 hoch) |
| `[output_dir]` | Verzeichnis für die Ausgabedateien `.h` / `.c` (Standard: `.`) |
| `--font <path.ttf>` | Schriftdatei überschreiben; bei Weglassen automatische Erkennung der systemweiten Monospace-Schrift |

#### Verwendungsbeispiele

```bash
# 8×16 with auto-detected font, output to current directory
python generate_font.py 8x16 .

# 8×16 with CP437 DOS font, output into ./main
python generate_font.py 8x16 ./main --font "Perfect DOS VGA 437.ttf"

# Smaller 6×12 font into ./main
python generate_font.py 6x12 ./main

# Large font with an explicit system path
python generate_font.py 10x20 ./main --font /usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf
```

---

### 4. `raw2png/snap2png.py` — RGB565-Snapshot-Konverter

#### Zweck

Decodiert binäre Snapshot-Dateien, die von der laufenden Factory-App erfasst wurden (`gfx_snapshot_begin` / `gfx_snapshot_end` / `snap_write` in [esp32s3_8048s070c_factory_app_display](esp32s3_8048s070c_factory_app_display.md)), und schreibt Standard-PNG-Bilder. Unterstützt die Konvertierung einzelner Dateien und von Stapeln, was die visuelle Qualitätsprüfung, Dokumentationsaufnahmen und das Debuggen des Layouts der Benutzeroberfläche während des Factory-Tests ermöglicht.

#### Format der Rohdatei

```
Offset    Size       Field
───────   ────────   ────────────────────────────────────────────
0         4 bytes    Width  (uint32, little-endian)
4         4 bytes    Height (uint32, little-endian)
8         W×H×2 B    Pixel data (RGB565, row-major, little-endian)
```

#### RGB565 → RGB888-Konvertierung

```mermaid
flowchart LR
    IN["16-Bit-RGB565-Pixel"] --> R["R5 = Bits 15:11\nR8 = R5 shl 3 OR R5 shr 2"]
    IN --> G["G6 = Bits 10:5\nG8 = G6 shl 2 OR G6 shr 4"]
    IN --> B["B5 = Bits 4:0\nB8 = B5 shl 3 OR B5 shr 2"]
    R --> OUT["PIL-RGB-Tuple\n(R8, G8, B8)"]
    G --> OUT
    B --> OUT
```

Die Formel `(channel << upshift) | (channel >> downshift)` repliziert die oberen Bits in die frei gewordenen unteren Bits und erzeugt so die nächstliegende 8-Bit-Annäherung ohne Lookup-Tabelle.

#### Wichtige Parameter

| Parameter | Beschreibung |
|---|---|
| `files` (positional) | Eine oder mehrere `.raw`-Dateien; Shell-Glob-Expansion wird unterstützt |
| `-o / --output` | Benutzerdefinierter Ausgabedateiname (nur im Modus mit einer einzelnen Datei) |

#### Benennung der Ausgabedatei

Ohne `-o` entspricht der Ausgabedateiname der Eingabedatei, wobei die Dateiendung durch `.png` ersetzt wird (z. B. `snap000.raw` → `snap000.png`).

#### Verwendungsbeispiele

```bash
# Single file
python snap2png.py snap000.raw

# Batch convert all snapshots in current directory
python snap2png.py snap*.raw

# Custom output name (single file only)
python snap2png.py snap000.raw -o screenshot.png
```

---

## Übersicht der Komponenteninteraktion

```mermaid
flowchart TD
    subgraph Factory_App["Factory-App - auf dem Gerät"]
        GFX["gfx.c\ngfx_snapshot_begin / end\nsnap_write"]
        SD["sdcard.c\nsdcard_mount / unmount"]
    end

    subgraph Tools["esp32s3_8048s070c_factory_app_tools - host"]
        FA[flash_all.py]
        FF[flash_factory.py]
        GF[generate_font.py]
        S2P[snap2png.py]
    end

    subgraph BuildOutput["Build-Artefakte"]
        BINS["installer/bootloader.bin\ninstaller/partitions.bin\ninstaller/factory.bin"]
        CSV["partitions*.csv"]
        FNT["fontWxH.c / fontWxH.h"]
    end

    subgraph SnapshotFlow["Snapshot-Workflow"]
        RAW["snap*.raw auf der SD-Karte"]
        PNG["snap*.png auf dem Host"]
    end

    BINS --> FA
    BINS --> FF
    CSV --> FA
    CSV --> FF

    FA -- "esptool über UART" --> Device[(ESP32-S3\nSPI Flash)]
    FF -- "esptool über UART" --> Device

    GF -- erzeugt --> FNT
    FNT -- "in die Factory-App kompiliert" --> Factory_App

    GFX -- "schreibt Rohpixel" --> SD --> RAW
    RAW -- "auf den Host kopieren" --> S2P
    S2P -- konvertiert --> PNG
```

---

## Python-Abhängigkeiten

| Werkzeug | Paket | Installation |
|---|---|---|
| `flash_all.py` | `esptool`, `pyserial` | `pip install esptool pyserial` |
| `flash_factory.py` | `esptool`, `pyserial` | `pip install esptool pyserial` |
| `generate_font.py` | `Pillow` | `pip install pillow` |
| `snap2png.py` | `Pillow` | `pip install pillow` |

Alle Werkzeuge erfordern **Python 3.6+** und laufen nur auf dem Host — für die Schriftgenerierung und die Snapshot-Konvertierung sind weder ESP-IDF noch eine Geräteverbindung erforderlich.

---

## End-to-End-Workflow

```mermaid
sequenceDiagram
    participant Dev as Entwickler
    participant GF as generate_font.py
    participant Build as idf.py build
    participant FA as flash_all.py
    participant FF as flash_factory.py
    participant S2P as snap2png.py

    Note over Dev,S2P: Erste Inbetriebnahme des Boards
    Dev->>GF: python generate_font.py 8x16 ./main
    GF-->>Build: font8x16.c / font8x16.h
    Dev->>Build: idf.py build (Factory + Firmware)
    Build-->>FA: installer/*.bin + partitions.csv
    Dev->>FA: python flash_all.py --full --fw firmware.bin
    FA-->>Dev: Gerät mit laufender Factory-App + Firmware

    Note over Dev,S2P: Nur Aktualisierung der Factory-Partition
    Dev->>Build: Nur die Factory-App neu erstellen
    Dev->>FF: python flash_factory.py
    FF-->>Dev: Werksparkition aktualisiert, Firmware unverändert

    Note over Dev,S2P: Visuelle Qualitätsprüfung des Snapshots
    Dev->>Dev: Snapshot über die Touch-Oberfläche des Geräts auslösen
    Dev->>S2P: python snap2png.py snap*.raw
    S2P-->>Dev: snap*.png bereit zur Prüfung
```

---

## Verwandte Module

| Modul | Beziehung |
|---|---|
| [esp32s3_8048s070c_factory_app](esp32s3_8048s070c_factory_app.md) | Elternmodul — vollständige Factory-App für dieses Board |
| [esp32s3_8048s070c_factory_app_main](esp32s3_8048s070c_factory_app_main.md) | Hauptschleife — steuert das Menü, löst Snapshot-Aktionen aus |
| [esp32s3_8048s070c_factory_app_display](esp32s3_8048s070c_factory_app_display.md) | GFX-Schicht — erzeugt `.raw`-Snapshot-Dateien; verwendet die Schrift-Arrays aus `generate_font.py` |
| [esp32s3_8048s070c_factory_app_storage](esp32s3_8048s070c_factory_app_storage.md) | SD-Karte — physisches Speichermedium für `.raw`-Snapshot-Dateien |
| [esp32s3_8048s070c_bsp](esp32s3_8048s070c_bsp.md) | BSP — Board-Initialisierung der Hardware, die von der Haupt-Firmware verwendet wird |
| [pibot_pendant_v1_0_factory_app_tools](pibot_pendant_v1_0_factory_app_tools.md) | Identische Werkzeugmenge für das Board PiBot Pendant v1.0 |
| [tools_build_scripts](tools_build_scripts.md) | Ressourcen und Build-Toolchain auf Projektebene (anderer Geltungsbereich) |
