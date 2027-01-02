---
title: "ESP32-S3 BZM TFT35 GT911 — Flash-Tools der Factory-App"
---

# ESP32-S3 BZM TFT35 GT911 — Flash-Tools der Factory-App

Flash-Tools-Submodul der **esp32s3_bzm_tft35_gt911** Factory-Anwendung.  
Zwei Python-Skripte decken sämtliche Flash-Workflows für Produktion und Entwicklung für dieses Board ab: einen vollwertigen Multi-Mode-Orchestrator (`flash_all.py`) und ein fokussiertes Einzel-Partition-Tool (`flash_factory.py`).

---

## Inhaltsverzeichnis

1. [Zweck und Umfang](#1-zweck-und-umfang)
2. [Modularchitektur](#2-modularchitektur)
3. [Skriptreferenz](#3-skriptreferenz)
   - 3.1 [`flash_all.py` — Multi-Mode-Orchestrator](#31-flash_allpy--orchestrator-für-mehrere-modi)
   - 3.2 [`flash_factory.py` — Factory-Partition-Tool](#32-flash_factorypy--dienstprogramm-für-die-factory-partition)
4. [Flash-Modus-Referenz](#4-referenz-zum-flash-modus)
5. [Flash-Speicher-Layout des ESP32-S3](#5-flash-speicher-layout-des-esp32-s3)
6. [Automatische Erkennung von Port und Offset](#6-automatische-erkennung-von-port-und-offset)
7. [Datenfluss](#7-datenfluss)
8. [Abhängigkeiten](#8-abhängigkeiten)
9. [Verwendungsbeispiele](#9-verwendungsbeispiele)
10. [Boardübergreifende Konsistenz](#10-boardübergreifende-konsistenz)
11. [Verwandte Module](#11-verwandte-module)

---

## 1. Zweck und Umfang

Das Flash-Tools-Submodul stellt Python-Skripte auf der Host-Seite bereit, die bei der Produktion und während der Firmware-Entwicklung zum Programmieren des **ESP32-S3 BZM TFT35 GT911**-Boards über USB-UART verwendet werden.

Die beiden Skripte decken drei unterschiedliche Lebenszyklusphasen ab:

| Phase | Skript | Was in den Flash-Speicher geschrieben wird |
|---|---|---|
| **Erstprovisionierung** | `flash_all.py --recovery` | Benutzerdefinierter Bootloader + Partitionstabelle + Factory-Recovery-App |
| **Komplett erneutes Flashen** | `flash_all.py --full --fw <bin>` | Bootloader + Partitionstabelle + Factory-Recovery-App + Haupt-Firmware |
| **Firmware-Update (Entwicklung)** | `flash_all.py --fw <bin>` | Nur Haupt-Firmware-Binary (app0-Slot) |
| **Erneutes Flashen nur der Factory-Partition** | `flash_factory.py` | Nur Factory-Recovery-Partition |

Beide Skripte basieren auf **esptool** (aufgerufen als `python -m esptool`) und erkennen die serielle Schnittstelle sowie den Offset der Factory-Partition, wo immer möglich, automatisch, sodass im Normalfall keine manuell zusammengestellten Befehle erforderlich sind.

---

## 2. Modularchitektur

### 2.1 Position im Modulbaum der Factory-App

```mermaid
graph TD
    FAP["esp32s3_bzm_tft35_gt911_factory_app<br/>(Elternmodul)"]

    FAP --> DISP["esp32s3_bzm_tft35_gt911_factory_app_display<br/>ST7796-Treiber · GFX-Renderer"]
    FAP --> INPUT["esp32s3_bzm_tft35_gt911_factory_app_input<br/>Schaltflächen · Encoder · GT911-Touch"]
    FAP --> REC["esp32s3_bzm_tft35_gt911_factory_app_recovery<br/>Wiederherstellungs-Benutzeroberfläche · OTA-Wiederherstellung · SD-Update"]
    FAP --> TOOLS["esp32s3_bzm_tft35_gt911_factory_app_flash_tools<br/>flash_all.py · flash_factory.py"]

    BUILD["esp32s3_bzm_tft35_gt911_build<br/>build_one.py · common.py · variants.py"]
    BSP["esp32s3_bzm_tft35_gt911_bsp<br/>board_init · LVGL-Flush · Touch-Callbacks"]

    BUILD --> FAP
    BSP --> FAP

    style TOOLS fill:#f0f4ff,stroke:#4a6cf7,stroke-width:2px
```

### 2.2 Beziehungen zwischen den Komponenten

```mermaid
graph LR
    subgraph HOST ["Host-Rechner (Python 3)"]
        FA["flash_all.py"]
        FF["flash_factory.py"]
        CSV["partitions*.csv"]
        BOOT["installer/bootloader.bin"]
        PART["installer/partitions.bin"]
        FACT["installer/factory.bin"]
        FW["firmware.bin"]
    end

    subgraph TOOLS_LIB ["Python-Bibliotheken"]
        ESPTOOL["esptool (pip)"]
        SERIAL["pyserial"]
    end

    subgraph TARGET ["ESP32-S3-Flash (8 MB)"]
        F_BOOT["0x001000 - Bootloader"]
        F_PART["0x00C000 - Partitionstabelle"]
        F_APP0["0x020000 - app0 (Hauptfirmware)"]
        F_FACTORY["0x7A0000 - factory (Wiederherstellung)"]
    end

    FA -- liest --> CSV
    FA -- liest --> BOOT
    FA -- liest --> PART
    FA -- liest --> FACT
    FA -- liest --> FW
    FF -- liest --> CSV
    FF -- liest --> FACT
    FA -- ruft auf --> ESPTOOL
    FF -- ruft auf --> ESPTOOL
    FA -- verwendet --> SERIAL
    FF -- verwendet --> SERIAL

    BOOT --> F_BOOT
    PART --> F_PART
    FACT --> F_FACTORY
    FW  --> F_APP0

    ESPTOOL -- "USB-UART 460800 Baud" --> TARGET
```

---

## 3. Skriptreferenz

### 3.1 `flash_all.py` — Orchestrator für mehrere Modi

**Speicherort:** `boards/esp32s3_bzm_tft35_gt911/Factory/tools/flash_all.py`

Das wichtigste Flash-Tool, das alle Bereitstellungsszenarien über sich gegenseitig ausschließende Modi abdeckt.

#### CLI-Schnittstelle

```
flash_all.py [--port PORT] [--baud BAUD] <MODE> [--fw-file FILE]

Modes (mutually exclusive, one required):
  --recovery                           Bootloader + partitions + factory
  --full                               Bootloader + partitions + factory + firmware
  --fw FILE / --firmware FILE          Firmware only (app0)
```

| Argument | Standard | Beschreibung |
|---|---|---|
| `--port` / `-p` | automatische Erkennung | Serielle Schnittstelle (z. B. `/dev/ttyUSB0`, `COM3`) |
| `--baud` | `460800` | UART-Baudrate, die an esptool übergeben wird |
| `--recovery` | — | Modus für die Ersteinrichtung in der Produktion |
| `--full` | — | Modus für das vollständige erneute Flashen; erfordert `--fw-file` oder `--fw` |
| `--fw FILE` / `--firmware FILE` | — | Modus nur für die Dev-Firmware |
| `--fw-file FILE` | — | Pfad zur Firmware-Binary (alternative Form für `--full`) |

#### Wichtige interne Funktionen

| Funktion | Zweck |
|---|---|
| `main()` | Argument-Parsing, Modusverteilung, Orchestrierung |
| `find_factory_offset()` | Parst `partitions*.csv` nach dem Offset des `factory`-Eintrags |
| `find_esp32_port()` | Durchsucht serielle Schnittstellen; passt zu CP210x-, CH340-, CH910- und FTDI-Deskriptoren |
| `check_file(path, name)` | Prüft das Vorhandensein einer erforderlichen Binary und gibt ihre Größe aus |
| `flash(port, baud, files)` | Erstellt und führt den Befehl `esptool write_flash` aus |

#### Hartcodierte Flash-Konstanten

```python
BAUD_RATE         = "460800"
BOOTLOADER_BIN    = "installer/bootloader.bin"
PARTITIONS_BIN    = "installer/partitions.bin"
FACTORY_BIN       = "installer/factory.bin"
BOOTLOADER_OFFSET = "0x1000"
PARTITIONS_OFFSET = "0xC000"
APP0_OFFSET       = "0x20000"
```

Der Offset der Factory-Partition ist **nicht** fest codiert für den Flash-Befehl; er wird zur Laufzeit immer von `find_factory_offset()` ermittelt, mit einem Fallback auf `0x7A0000` für 8-MB-Flash-Layouts.

---

### 3.2 `flash_factory.py` — Dienstprogramm für die Factory-Partition

**Speicherort:** `boards/esp32s3_bzm_tft35_gt911/Factory/tools/flash_factory.py`

Ein fokussiertes Skript mit genau einem Zweck, das nur die Factory-Partition (Recovery-Partition) flasht. Gedacht für:
- Das erneute Programmieren der Recovery-Partition, ohne die Haupt-Firmware zu beeinträchtigen.
- Workflows in der Fertigung, bei denen nur das Recovery-Image aktualisiert wurde.

#### CLI-Schnittstelle

```
flash_factory.py [--port PORT] [--bin FILE] [--baud BAUD] [--offset OFFSET]
```

| Argument | Standard | Beschreibung |
|---|---|---|
| `--port` / `-p` | automatische Erkennung | Serielle Schnittstelle |
| `--bin` / `-b` | `installer/factory.bin` | Zu flashende Binärdatei |
| `--baud` | `460800` | UART-Baudrate |
| `--offset` / `-o` | automatische Erkennung aus CSV | Offset der Factory-Partition |

#### Wichtige interne Funktionen

| Funktion | Zweck |
|---|---|
| `main()` | Argument-Parsing, Dateivalidierung, Aufruf von esptool |
| `find_factory_offset()` | Sucht in `partitions*.csv` und `boards/*/partitions*.csv` nach dem Sub-Typ `factory` |
| `find_esp32_port()` | Gleiche Heuristik zur Port-Erkennung wie `flash_all.py` |

> **Unterschied zu `flash_all.py`:** Wenn `find_factory_offset()` keinen Treffer in einer CSV-Datei findet, gibt `flash_factory.py` `None` zurück und beendet sich mit einem handlungsleitenden Fehler, der den Benutzer zwingt, `--offset` manuell anzugeben. `flash_all.py` fällt still auf `0x7A0000` zurück.

---

## 4. Referenz zum Flash-Modus

```mermaid
flowchart TD
    START([python flash_all.py]) --> PARSE[Argumente analysieren]
    PARSE --> PORT{Port angegeben?}
    PORT -- Nein --> AUTOPORT[USB-UART-Port automatisch erkennen]
    PORT -- Ja --> MODE
    AUTOPORT --> MODE

    MODE{Modus?}

    MODE -- "--recovery" --> REC_OFFSET[find_factory_offset]
    REC_OFFSET --> REC_CHECK["Prüfen:\nbootloader.bin\npartitions.bin\nfactory.bin"]
    REC_CHECK -- OK --> REC_FLASH["Flashen:\n0x1000  bootloader\n0xC000  partitions\nauto    factory"]

    MODE -- "--full" --> FULL_OFFSET[find_factory_offset]
    FULL_OFFSET --> FULL_CHECK["Überprüfen:\nbootloader.bin\npartitions.bin\nfactory.bin\nfirmware.bin"]
    FULL_CHECK -- OK --> FULL_FLASH["Flashen:\n0x1000  bootloader\n0xC000  partitions\nauto    factory\n0x20000 firmware"]

    MODE -- "--fw FILE" --> FW_CHECK["Überprüfen:\nfirmware.bin"]
    FW_CHECK -- OK --> FW_FLASH["Flashen:\n0x20000 firmware"]

    REC_CHECK -- Fehler --> ERR([Exit 1])
    FULL_CHECK -- Fehler --> ERR
    FW_CHECK -- Fehlgeschlagen --> ERR

    REC_FLASH --> DONE([Fertig / Exit 0])
    FULL_FLASH --> DONE
    FW_FLASH --> DONE
```

---

## 5. Flash-Speicher-Layout des ESP32-S3

Die von diesen Skripten verwendeten Adresskonstanten entsprechen dem festen Partitions-Layout, das zwischen dem Bootloader und der Partitions-CSV vereinbart ist.

```
┌──────────────────────────────────────────────────────────────┐
│  Address     Region                       Script constant     │
├──────────────────────────────────────────────────────────────┤
│  0x000000    (unused by these scripts)                        │
│  0x001000    Bootloader               ← BOOTLOADER_OFFSET     │
│  0x00C000    Partition table          ← PARTITIONS_OFFSET     │
│  0x010000    OTA data (otadata)                               │
│  0x020000    app0 / main firmware     ← APP0_OFFSET           │
│  ...         Filesystem partitions                            │
│  0x7A0000    factory / recovery       ← find_factory_offset() │
│              (8 MB layout default)                            │
└──────────────────────────────────────────────────────────────┘
```

> **Hinweis:** Der Offset der Factory-Partition wird zur Laufzeit dynamisch aus `partitions*.csv` gelesen. Der Wert `0x7A0000` ist der Fallback für ein 8-MB-Flash-Layout. Überprüfen Sie den richtigen Offset immer anhand der mit dem Build gelieferten CSV, bevor Sie Überschreibungen mit `--offset` verwenden, insbesondere wenn das Board einen 4-MB-Flash verwendet (typischer Fallback: `0x320000`).

---

## 6. Automatische Erkennung von Port und Offset

### 6.1 Erkennung der seriellen Schnittstelle

Beide Skripte verwenden dieselbe Heuristik: `serial.tools.list_ports.comports()` durchlaufen und mit den Desktriptoren bekannter ESP32-USB-UART-Chips abgleichen.

**Erkannte Schlüsselwörter:** `CP210`, `CH340`, `CH910`, `FTDI`, `USB Serial`, `USB-SERIAL`

```mermaid
flowchart LR
    LP[list_ports.comports] --> MATCH{Description matches\nknown ESP32 chip?}
    MATCH -- Ja --> RETURN[port.device zurückgeben]
    MATCH -- Nein --> NEXT[Nächster Port]
    NEXT --> MATCH
    NEXT -- "Keine weiteren Ports" --> FALLBACK{Irgendein Port aufgeführt?}
    FALLBACK -- Ja --> FIRST["Return ports[0].device\n(first available fallback)"]
    FALLBACK -- Nein --> ERR["Exit 1:\nno port detected\nUse --port to specify"]
```

### 6.2 Erkennung des Factory-Partition-Offsets

`find_factory_offset()` durchsucht CSV-Dateien, die mit Glob-Mustern übereinstimmen, parst jede Nicht-Kommentarzeile als kommagetrennten Partitionsdeskriptor und gibt das Offset-Feld des ersten Eintrags zurück, dessen Spalte **sub-type** gleich `factory` ist (Groß-/Kleinschreibung wird ignoriert).

**Suchmuster (in dieser Reihenfolge):**
1. `partitions*.csv`
2. `boards/*/partitions*.csv`
3. `boards/*/*/partitions*.csv` *(nur flash_factory.py)*

```mermaid
flowchart TD
    GLOBS["Glob-Muster:\npartitions*.csv\nboards/*/partitions*.csv"] --> ITER[Passende Dateien durchlaufen]
    ITER --> OPEN[CSV-Datei öffnen]
    OPEN --> LINE[Zeile lesen]
    LINE --> SKIP{Kommentar oder leer?}
    SKIP -- Ja --> LINE
    SKIP -- Nein --> SPLIT["Nach Komma trennen → parts[]"]
    SPLIT --> CHECK{"parts[2].lower()\n== 'factory'?"}
    CHECK -- Ja --> RETURN["parts[3] zurückgeben\n(Offset-Zeichenkette)"]
    CHECK -- Nein --> LINE
    ITER -- "Keine Übereinstimmung in einer Datei" --> DEFAULT["flash_all.py → '0x7A0000' (Fallback)\nflash_factory.py → None → Exit 1"]
```

---

## 7. Datenfluss

### 7.1 End-to-End-Flash-Sequenz (`--full`-Modus)

```mermaid
sequenceDiagram
    participant Dev as Entwickler / CI
    participant FA as flash_all.py
    participant FS as Verzeichnis installer/
    participant CSV as partitions*.csv
    participant EST as esptool
    participant HW as ESP32-S3-Board

    Dev->>FA: python flash_all.py --full --fw firmware.bin

    FA->>FA: Argumente analysieren & Modus prüfen
    FA->>FA: Serielle Schnittstelle automatisch erkennen
    FA->>CSV: find_factory_offset()
    CSV-->>FA: Offset (z. B. "0x7A0000")

    FA->>FS: check_file(bootloader.bin)
    FA->>FS: check_file(partitions.bin)
    FA->>FS: check_file(factory.bin)
    FA->>FS: check_file(firmware.bin)
    FS-->>FA: Alle Dateien überprüft

    FA->>EST: esptool --chip esp32 --port <port> --baud 460800<br/>write_flash 0x1000 bootloader.bin<br/>0xC000 partitions.bin<br/>0x7A0000 factory.bin  0x20000 firmware.bin

    EST->>HW: USB-UART @ 460800 Baud
    HW-->>EST: Flash-ACK
    EST-->>FA: Subprozess-Exit 0
    FA-->>Dev: "Flashen erfolgreich!"
```

### 7.2 Nur-Factory-Sequenz (`flash_factory.py`)

```mermaid
sequenceDiagram
    participant Op as Bediener
    participant FF as flash_factory.py
    participant CSV as partitions*.csv
    participant EST as esptool
    participant HW as ESP32-S3-Board

    Op->>FF: python flash_factory.py

    FF->>FF: Serielle Schnittstelle automatisch erkennen
    FF->>CSV: find_factory_offset()
    CSV-->>FF: Offset

    FF->>FF: Überprüfen, ob factory.bin existiert, und Größe ausgeben
    FF->>EST: esptool --port <port> --baud 460800<br/>write_flash <offset> factory.bin

    EST->>HW: USB-UART @ 460800 Baud
    HW-->>EST: Flash-ACK
    EST-->>FF: subprocess exit 0
    FF-->>Op: "Fabrikpartition erfolgreich geflasht!"
```

---

## 8. Abhängigkeiten

### 8.1 Laufzeit (Host)

| Abhängigkeit | Version | Zweck |
|---|---|---|
| Python 3 | ≥ 3.7 | Skript-Interpreter |
| `esptool` | ≥ 4.x | Schreiben des Flash-Speichers über `python -m esptool` |
| `pyserial` | ≥ 3.x | Enumeration serieller Schnittstellen (`serial.tools.list_ports`) |

Installation mit:

```bash
pip install esptool pyserial
```

### 8.2 Eingabedateien

Alle Binäreingaben werden im Verzeichnis `installer/` relativ zum Speicherort des Skripts erwartet, sofern nicht über die CLI überschrieben.

| Datei | Erzeugt durch | Beschreibung |
|---|---|---|
| `installer/bootloader.bin` | ESP-IDF-Factory-App-Build | Benutzerdefinierter Bootloader mit OTA-Daten-Backup-Hooks |
| `installer/partitions.bin` | ESP-IDF-Factory-App-Build | Kompilierte Binäre-Partitionstabelle |
| `installer/factory.bin` | ESP-IDF-Factory-App-Build | Binärdatei der Recovery-/Factory-Anwendung |
| `<firmware>.bin` | Build der Firmware des Haupt-Handbediengeräts | Hauptanwendung des Handbediengeräts; Pfad wird vom Aufrufer angegeben |

> Das Verzeichnis `installer/` und seine Binärdateien werden von der Build-Pipeline erzeugt, die in [esp32s3_bzm_tft35_gt911_build.md](esp32s3_bzm_tft35_gt911_build_scripts.md) beschrieben ist.

### 8.3 CSV-Datei der Partitionstabelle

Beide Skripte suchen nach `partitions*.csv`, um den Offset der Factory-Partition dynamisch zu ermitteln. Diese CSV-Datei ist Teil des ESP-IDF-Projekts des Boards und wird ebenfalls vom Build-System verwendet. Beim Flashen ist keine CSV erforderlich, wenn `--offset` manuell angegeben wird.

---

## 9. Verwendungsbeispiele

### 9.1 Erstmalige Bereitstellung des Boards (Recovery-Modus)

Programmiert den Bootloader, die Partitionstabelle und die Factory-Recovery-App. Der Slot der Haupt-Firmware bleibt unprogrammiert; das Board startet beim ersten Einschalten in die Recovery-Benutzeroberfläche.

```bash
cd boards/esp32s3_bzm_tft35_gt911/Factory/tools

# Auto-detect port
python flash_all.py --recovery

# Specify port explicitly (Linux / macOS)
python flash_all.py --recovery --port /dev/ttyUSB0

# Specify port explicitly (Windows)
python flash_all.py --recovery --port COM3
```

### 9.2 Vollständiger Factory-Flash (Full-Modus)

Programmiert alle Partitionen einschließlich der Haupt-Firmware. Wird verwendet, um in der Produktion final zu programmieren oder ein Board vollständig wiederherzustellen.

```bash
# Using --fw-file
python flash_all.py --full --fw-file ../../build/esp32s3_bzm_tft35_gt911.bin

# Using short alias --fw with explicit port
python flash_all.py --full --fw ../../build/esp32s3_bzm_tft35_gt911.bin --port COM4
```

### 9.3 Firmware-Update für die Entwicklung

Flashet nur die Haupt-Firmware-Binärdatei in den `app0`-Slot bei `0x20000`. Schnellster Iterationsweg während der Entwicklung; lässt die Factory-Partition, die Partitionstabelle und den Bootloader unverändert.

```bash
python flash_all.py --fw build/output/firmware.bin
```

### 9.4 Nur die Factory-Partition aktualisieren

Programmiert nur die Recovery-/Factory-Partition neu — zum Beispiel nach einem Update der Recovery-Benutzeroberfläche oder des Verhaltens der Factory-App.

```bash
cd boards/esp32s3_bzm_tft35_gt911/Factory/tools

# Auto-detect everything
python flash_factory.py

# Override offset for a non-standard layout
python flash_factory.py --offset 0x320000

# Specify a custom binary and port
python flash_factory.py --bin /path/to/new_factory.bin --port COM5
```

### 9.5 Baudraten-Override

Wenn USB-Adapter oder Kabel bei 460800 Baud unzuverlässig sind:

```bash
python flash_all.py --recovery --baud 115200
python flash_factory.py --baud 230400
```

---

## 10. Boardübergreifende Konsistenz

Das Flash-Tool-Muster (`flash_all.py` + `flash_factory.py`) ist in allen Board-Varianten dieses Repositorys identisch nachgebildet. Alle Varianten teilen dieselben Funktionssignaturen, dieselben Heuristiken zur Chip-Erkennung und dieselben Konventionen für das Verzeichnis `installer/`.

```mermaid
graph TD
    TMPL["Shared Flash Tool Pattern\nflash_all.py + flash_factory.py"]

    TMPL --> B1["esp32_2432s028r/Factory/tools/"]
    TMPL --> B2["esp32_3248s035c/Factory/tools/"]
    TMPL --> B3["esp32_3248s035r/Factory/tools/"]
    TMPL --> B4["esp32s3_4827s043c/Factory/tools/"]
    TMPL --> B5["esp32s3_8048s043c/Factory/tools/"]
    TMPL --> B6["esp32s3_8048s050c/Factory/tools/"]
    TMPL --> B7["esp32s3_8048s070c/Factory/tools/"]
    TMPL --> B8["esp32s3_8048_touch_lcd_7/Factory/tools/"]
    TMPL --> B9["esp32s3_hmi43v3/Factory/tools/"]
    TMPL --> B10["esp32s3_zx3d50ce02s_usrc_4832/Factory/tools/"]
    TMPL --> B11["pibot_pendant_v1_0/Factory/tools/"]
    TMPL --> CURRENT["esp32s3_bzm_tft35_gt911/Factory/tools/\n← dieses Modul"]

    style CURRENT fill:#f0f4ff,stroke:#4a6cf7,stroke-width:2px
```

Board-spezifische Unterschiede beschränken sich auf:
- **Offset der Factory-Partition** — wird aus der jeweiligen `partitions*.csv` des Boards ermittelt.
- **Chip-Ziel-String** — `flash_all.py` übergibt `--chip esp32`; die automatische Erkennung von esptool behandelt ESP32-S3 transparent, ohne eine board-spezifische Überschreibung.

---

## 11. Verwandte Module

| Modul | Dokumentation | Beziehung |
|---|---|---|
| Factory-Wiederherstellungsanwendung | [esp32s3_bzm_tft35_gt911_factory_app_recovery.md](esp32s3_bzm_tft35_gt911_factory_app_recovery.md) | Erzeugt `installer/factory.bin`, das diese Skripte flashen; implementiert die OTA-Wiederherstellung und die SD-Update-Benutzeroberfläche |
| Factory-Anzeigesubsystem | [esp32s3_bzm_tft35_gt911_factory_app_display.md](esp32s3_bzm_tft35_gt911_factory_app_display.md) | ST7796-SPI-Anzeigetreiber und GFX-Renderer, die in `factory.bin` eingebunden sind |
| Factory-Eingabesubsystem | [esp32s3_bzm_tft35_gt911_factory_app_input.md](esp32s3_bzm_tft35_gt911_factory_app_input.md) | Tasten, Drehgeber und GT911-Touch, die in `factory.bin` eingebunden sind |
| Board-Buildsystem | [esp32s3_bzm_tft35_gt911_build.md](esp32s3_bzm_tft35_gt911_build_scripts.md) | Erzeugt alle `installer/`-Binärdateien, die von diesen Skripten verwendet werden |
| Board Support Package | [esp32s3_bzm_tft35_gt911_bsp.md](esp32s3_bzm_tft35_gt911_bsp.md) | BSP, das von der Haupt-Firmware-Binärdatei verwendet wird, die die Modi `--fw` / `--full` nach `app0` schreiben |
| Factory-Bootloader | [factory_bootloader.md](factory_bootloader.md) | Benutzerdefinierter Bootloader, der bei `0x1000` geschrieben wird; implementiert das OTA-Daten-Backup, das durch Tastendruck beim Booten ausgelöst wird |
| Allgemeine Tools-Anleitung | [tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md) | Projektweite Tool-Referenz mit Flash-Helfern, WebSocket-Test und Bridge-Skripten |
| Factory-Dokumentation | [docs/Factory/](docs/Factory/) | Dokumentation des Factory-Prozesses auf hoher Ebene und des Provisionierungs-Workflows |
