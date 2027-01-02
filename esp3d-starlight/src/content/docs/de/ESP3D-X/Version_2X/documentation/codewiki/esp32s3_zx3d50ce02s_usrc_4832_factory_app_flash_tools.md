---
title: "esp32s3_zx3d50ce02s_usrc_4832_factory_app_flash_tools"
---

# esp32s3_zx3d50ce02s_usrc_4832_factory_app_flash_tools

## Einführung

Dieses Modul stellt die **Python-Flash-Tools auf der Host-Seite** für den Ablauf der werkseitigen Bereitstellung und Wiederherstellung des Boards ESP32-S3 ZX3D50CE02S USRC 4832 bereit. Es enthält zwei Skripte, die auf einem Entwicklungs- oder Produktions-PC laufen und mit dem Zielgerät über USB-UART kommunizieren, um Firmware-Images direkt in den Flash-Speicher des ESP32-S3 mit `esptool` zu schreiben.

Die Tools unterstützen drei unterschiedliche Einsatzszenarien:

| Szenario | Skript | Beschreibung |
|----------|--------|-------------|
| **Erstmalige Bereitstellung** | `flash_all.py --recovery` | Schreibt Bootloader + Partitionstabelle + Wiederherstellungs-App ab Werk |
| **Vollständiges Flashen** | `flash_all.py --full` | Schreibt alle Partitionen + Hauptfirmware in einem Vorgang |
| **Firmware-Aktualisierung (Entwicklung)** | `flash_all.py --fw` | Schreibt nur die Hauptfirmware-Binary in `app0` |
| **Erneutes Flashen ab Werk** | `flash_factory.py` | Stellt nur die Wiederherstellungspartition ab Werk wieder her |

Diese Tools sind der **Einstiegspunkt für die Produktion** — sie sind die ersten Programme, die auf einem neuen Board ausgeführt werden oder immer dann, wenn eine Wiederherstellung nötig ist. Sie arbeiten mit der in [esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery.md](esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery.md) dokumentierten Wiederherstellungs-App ab Werk zusammen, die den SD-Karten-Aktualisierungsablauf auf dem Gerät bereitstellt, den diese Skripte zunächst installieren.

---

## Position des Moduls in der Hierarchie der Factory-App

Dieses Modul ist ein Endknoten der vollständigen Factory-App-Modulfamilie für dieses Board.

```mermaid
graph TD
    ROOT["esp32s3_zx3d50ce02s_usrc_4832_factory_app<br/>(übergeordnet)"]
    DISPLAY["esp32s3_zx3d50ce02s_usrc_4832_factory_app_display<br/>ST7796 i80-Treiber + GFX-Ebene"]
    INPUT["esp32s3_zx3d50ce02s_usrc_4832_factory_app_input<br/>Tasten, Encoder, Touch"]
    RECOVERY["esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery<br/>Wiederherstellungsmenü, SD-Update, OTA-Verwaltung"]
    TOOLS["esp32s3_zx3d50ce02s_usrc_4832_factory_app_flash_tools<br/>Flash-Skripte auf der Host-Seite - DIESES MODUL"]

    ROOT --> DISPLAY
    ROOT --> INPUT
    ROOT --> RECOVERY
    ROOT --> TOOLS

    style TOOLS fill:#f0f4ff,stroke:#4a6cf7,stroke-width:2px
```

Die Flash-Tools sind der **Bereitstellungsmechanismus** für alles, was die anderen Schwestermodule erzeugen. Die kompilierten Binärdateien aus den Submodulen für Anzeige, Eingabe und Wiederherstellung werden in `factory.bin` gebündelt und mit diesen Skripten auf das Gerät geschrieben.

---

## Dateistruktur

```
boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/tools/
├── flash_all.py        # Multi-mode flash: recovery / full / firmware-only
├── flash_factory.py    # Single-purpose: re-flash factory partition only
└── installer/          # Pre-built binaries (populated by build pipeline)
    ├── bootloader.bin
    ├── partitions.bin
    └── factory.bin
```

> **Verzeichnis `installer/`**: Dieses Verzeichnis wird nicht im Repository eingecheckt. Es wird von der Build-Pipeline gefüllt (siehe [esp32s3_zx3d50ce02s_usrc_4832_build.md](esp32s3_zx3d50ce02s_usrc_4832_build_scripts.md)), bevor die Flash-Tools aufgerufen werden.

---

## Flash-Speicher-Belegung

Die Skripte schreiben auf feste Adressen, die mit der in `partitions.bin` eingebauten Partitionstabelle übereinstimmen müssen. Das Layout ist für 8 MB Flash ausgelegt:

```mermaid
block-beta
  columns 1
  block:FLASH["ESP32-S3-Flash (8 MB gesamt)"]
    A["0x0000 - 0x0FFF  (4 KB)  ROM / Reserviert"]
    B["0x1000 - 0xBFFF  (44 KB)  Sekundärer Bootloader  ← bootloader.bin"]
    C["0xC000 - 0x1FFFF  (80 KB)  Partionstabelle + OTA-Daten  ← partitions.bin"]
    D["0x20000 - 0x65FFFF  (~6 MB)  app0 Hauptfirmware  ← firmware.bin"]
    E["0x660000 - 0x76FFFF  (~1 MB)  Flash-FS / LittleFS"]
    F["0x770000 - 0x7FFFFF  (~576 KB)  Wiederherstellungs-App ab Werk  ← factory.bin  (Offset automatisch erkannt)"]
  end
```

### Adresskonstanten (`flash_all.py`)

| Konstante | Wert | Ziel |
|----------|-------|--------|
| `BOOTLOADER_OFFSET` | `0x1000` | Sekundärer Bootloader |
| `PARTITIONS_OFFSET` | `0xC000` | Partitionstabelle (44 KB über dem Bootloader) |
| `APP0_OFFSET` | `0x20000` | Hauptanwendung (`app0` OTA-Slot) |
| Factory-Offset | Automatisch aus CSV erkannt | Factory-Wiederherstellungspartition (Standard `0x7A0000` für 8 MB) |

Der Offset der Factory-Partition ist **nicht fest hinterlegt** — beide Skripte lesen die `partitions*.csv`-Datei des Projekts zur Laufzeit ein, um die richtige Adresse zu ermitteln; dadurch sind die Tools robust gegenüber Layoutänderungen bei den verschiedenen Board-Varianten.

---

## Skriptarchitektur

### `flash_all.py` — Flash-Tool für mehrere Modi

#### Funktionszerlegung

```mermaid
graph TD
    MAIN["main()"]

    MAIN -->|"Argumente parsen"| AP["argparse\n--recovery / --full / --fw\n--port / --baud / --fw-file"]
    MAIN -->|"kein --port"| FP["find_esp32_port()\nAutomatische Erkennung\nüber serial.tools.list_ports"]
    MAIN -->|"--recovery oder --full"| FFO["find_factory_offset()\npartitions*.csv parsen\nauf Factory-Subtyp"]
    MAIN -->|"Jede Binärdatei prüfen"| CF["check_file(path, name)\nPrüfen, ob vorhanden, + Größe ausgeben"]
    MAIN -->|"Dateiliste zusammenstellen"| FL["Liste aus\n(offset, path)-Paaren\nauf Basis des gewählten Modus erstellen"]
    MAIN -->|"ausführen"| FLASH["flash(port, baud, files)\nesptool über subprocess aufrufen"]

    FLASH -->|"Erfolg"| OK["Erfolg ausgeben + Exit 0"]
    FLASH -->|"CalledProcessError"| ERR["Fehler ausgeben + Exit 1"]
    FLASH -->|"FileNotFoundError"| NOESP["esptool nicht installiert\nHinweis zu pip install ausgeben + beenden"]

    style MAIN fill:#e8f4fd,stroke:#2196F3
    style FLASH fill:#e8f4fd,stroke:#2196F3
```

#### Entscheidungsablauf für den Betriebsmodus

```mermaid
flowchart TD
    START([flash_all.py starten]) --> PARSE[CLI-Argumente auswerten]
    PARSE --> PORT{--port\nangegeben?}
    PORT -->|Nein| AUTOPORT[find_esp32_port\nUSB-UART automatisch erkennen]
    PORT -->|Ja| USEPORT[Angegebenen Port verwenden]
    AUTOPORT --> PORTOK{Port gefunden?}
    PORTOK -->|Nein| EXIT1([exit 1 - Kein Port erkannt])
    PORTOK -->|Ja| USEPORT

    USEPORT --> MODE{Modus?}

    MODE -->|--recovery| RECOV["Load:\nbootloader.bin\npartitions.bin\nfactory.bin"]
    MODE -->|--full| FULL["Load:\nbootloader.bin\npartitions.bin\nfactory.bin\nfirmware.bin"]
    MODE -->|--fw FILE| FW["Load:\nnur firmware.bin"]

    RECOV --> OFFSET[find_factory_offset\npartitions*.csv auswerten]
    FULL --> OFFSET

    OFFSET --> CHECK[check_file jede Binärdatei]
    FW --> CHECK

    CHECK --> VALID{Alle Dateien\nvorhanden?}
    VALID -->|Nein| EXIT2([exit 1 - Datei fehlt])
    VALID -->|Ja| FLASHCMD["flash()\nesptool write_flash\noffset binary ..."]

    FLASHCMD --> RESULT{esptool\nErgebnis?}
    RESULT -->|Erfolg| SUCCESS([Flashen erfolgreich - Exit 0])
    RESULT -->|Fehler| EXIT3([Exit 1 - Flashen fehlgeschlagen])
```

#### `flash()` — Aufruf von esptool

Die Funktion `flash()` baut den folgenden effektiven Befehl auf und führt ihn aus:

```sh
python -m esptool \
    --chip esp32 \
    --port <port> \
    --baud 460800 \
    --before default_reset \
    --after hard_reset \
    write_flash \
    <offset1> <binary1> [<offset2> <binary2> ...]
```

> **⚠️ Hinweis zum Chip-Argument**: `flash_all.py` übergibt `--chip esp32`. Für ein ESP32-S3-Ziel ist `--chip esp32s3` der streng korrekte Wert. Neuere Versionen von `esptool` erkennen den Chip unabhängig von diesem Flag automatisch, aber es ist vorzuziehen, `esp32s3` explizit anzugeben, um strenge Korrektheit zu gewährleisten. `flash_factory.py` lässt `--chip` vollständig weg und verlässt sich auf die automatische Erkennung von esptool.

---

### `flash_factory.py` — Werkzeug zum erneuten Flashen der Factory-Partition

Ein einfacheres Skript mit einem einzigen Zweck, um nur die Factory-Recovery-Partition wiederherzustellen. Nützlich, wenn die Recovery-App beschädigt ist oder aktualisiert werden muss, ohne das gesamte Gerät neu zu provisionieren.

#### Zerlegung der Funktionen

```mermaid
graph TD
    MAIN2["main()"]

    MAIN2 -->|"Argumente parsen"| AP2["argparse\n--port / --bin / --baud / --offset"]
    MAIN2 -->|"Binärdatei prüfen"| CHECK2["os.path.isfile(args.bin)\ninstaller/factory.bin prüfen"]
    MAIN2 -->|"kein --offset"| FFO2["find_factory_offset()\nMehrere CSV-Muster durchsuchen"]
    MAIN2 -->|"kein --port"| FP2["find_esp32_port()\nPort automatisch erkennen"]
    MAIN2 -->|"ausführen"| CMD2["subprocess.run esptool\nwrite_flash offset factory.bin"]

    FFO2 --> PATTERNS["Suchmuster:\npartitions*.csv\nboards/*/partitions*.csv\nboards/*/*/partitions*.csv"]
    PATTERNS --> PARSE2["CSV-Zeilen parsen\nSubtype == 'factory' finden\nOffset-String zurückgeben"]

    style MAIN2 fill:#e8f4fd,stroke:#2196F3
```

#### Wichtige Unterschiede zu `flash_all.py`

| Funktion | `flash_all.py` | `flash_factory.py` |
|---------|----------------|-------------------|
| **Modi** | `--recovery` / `--full` / `--fw` | Einzelner Modus (nur Factory) |
| **Chip-Flag** | `--chip esp32` (fest codiert) | Keines (esptool erkennt automatisch) |
| **Reset-Sequenz** | `--before default_reset --after hard_reset` | Nicht angegeben (esptool-Standardwerte) |
| **Manueller Offset** | Nicht unterstützt | Überschreibung mit `--offset` wird unterstützt |
| **Suchtiefe bei CSV** | Glob mit 2 Ebenen | Glob mit 3 Ebenen (breitere Suche) |
| **Mehrere Dateien** | Unterstützt N Offset+Binärdatei-Paare | Nur eine Datei |
| **Offset im Notfall** | Gibt `0x7A0000` zurück | Gibt `None` zurück → beendet sich mit Fehler |

---

## Automatische Port-Erkennung

Beide Skripte verwenden dieselbe Logik in `find_esp32_port()`, um die serielle Schnittstelle des Geräts zu finden:

```mermaid
flowchart LR
    LIST["serial.tools.list_ports\n.comports()"] --> SCAN["Jeden Port\nBeschreibung + Hersteller prüfen"]
    SCAN --> MATCH{"Trifft auf ein\nSchlüsselwort zu?"}

    MATCH -->|"CP210x"| RET[port.device zurückgeben]
    MATCH -->|"CH340"| RET
    MATCH -->|"CH910x"| RET
    MATCH -->|"FTDI"| RET
    MATCH -->|"USB Serial"| RET
    MATCH -->|"USB-SERIAL"| RET
    MATCH -->|Kein Schlüsselwort-Treffer| FALLBACK["Ersten verfügbaren\nPort zurückgeben"]
    FALLBACK --> NONE{Ist ein Port\nverfügbar?}
    NONE -->|Nein| NULL[None zurückgeben - exit 1]
    NONE -->|Ja| RET
```

Die Schlüsselwortliste umfasst die gängigsten USB-zu-UART-Bridge-Chips, die auf ESP32-Entwicklungsboards zu finden sind. Der Abgleich erfolgt ohne Beachtung der Groß-/Kleinschreibung und wird gegen die Verkettung von `port.description` und `port.manufacturer` durchgeführt.

---

## Ermittlung des Factory-Offsets

Beide Skripte parsen zur Laufzeit CSV-Partitionstabellen, um die Flash-Adresse der Factory-Partition zu ermitteln. Das CSV-Format folgt dem Standardschema der Partitionstabelle von ESP-IDF:

```csv
# Name,   Type, SubType,  Offset,   Size,    Flags
factory,   app,  factory, 0x7A0000, 0x60000,
```

Der Parser überspringt Kommentarzeilen (`#`) und leere Zeilen, teilt an Kommas und gleicht mit `SubType == "factory"` ab (ohne Beachtung der Groß-/Kleinschreibung). Wird keine CSV-Datei gefunden, greift `flash_all.py` auf `0x7A0000` zurück (der Standard für das 8-MB-Flash-Layout). `flash_factory.py` hat keinen Fallback und beendet sich mit einem Fehler; in diesem Fall muss `--offset` manuell angegeben werden.

```mermaid
flowchart TD
    GLOB["glob(pattern)"] --> FILES["Passende CSV-Dateien durchlaufen"]
    FILES --> READLINE["Jede Zeile lesen"]
    READLINE --> SKIP{"Kommentar '#'\noder leer?"}
    SKIP -->|Ja| READLINE
    SKIP -->|Nein| SPLIT["Nach Komma aufteilen\nparts[0..n]"]
    SPLIT --> MATCH3{"parts[2] ==\n'factory'?"}
    MATCH3 -->|Nein| READLINE
    MATCH3 -->|Ja| RETURN["parts[3] zurückgeben\n(Offset-String)"]
    RETURN --> DONE([Offset gefunden])
    FILES -->|Keine weiteren Einträge| DEFAULT["flash_all.py: return '0x7A0000'\nflash_factory.py: return None - exit"]
```

---

## Externe Abhängigkeiten

```mermaid
graph LR
    SCRIPTS["flash_all.py\nflash_factory.py"]

    SCRIPTS -->|"pip install"| ESPTOOL["esptool\nEspressif-Flash-Dienstprogramm"]
    SCRIPTS -->|"pip install"| PYSERIAL["pyserial\nserial.tools.list_ports"]
    SCRIPTS -->|"Standardbibliothek"| STDLIB["argparse · glob · os\nsys · subprocess · csv"]

    ESPTOOL -->|"USB-UART"| DEVICE["ESP32-S3\nZielgerät"]
    SCRIPTS -->|"liest"| CSV["partitions*.csv\nLayout der Partitionstabelle"]
    SCRIPTS -->|"liest"| INSTALLER["installer/\nbootloader.bin\npartitions.bin\nfactory.bin"]
```

**Laufzeit-Abhängigkeiten installieren:**

```sh
pip install esptool pyserial
```

Beide Pakete müssen in der Python-Umgebung verfügbar sein, in der die Skripte ausgeführt werden. `esptool` wird als Python-Modul (`python -m esptool`) und nicht als bloßer Shell-Befehl aufgerufen, sodass stets die Version aus der aktiven virtuellen Umgebung verwendet wird.

---

## Verwendungsreferenz

### `flash_all.py`

```sh
# First-time board provisioning (recovery mode)
python flash_all.py --recovery

# Provisioning with an explicit port
python flash_all.py --recovery --port COM3           # Windows
python flash_all.py --recovery --port /dev/ttyUSB0   # Linux/macOS

# Full flash: recovery partitions + main firmware in one pass
python flash_all.py --full --fw path/to/firmware.bin
python flash_all.py --full --fw-file path/to/firmware.bin   # alternate flag

# Development: update main firmware only (leaves factory app intact)
python flash_all.py --fw path/to/firmware.bin

# Custom baud rate
python flash_all.py --recovery --port /dev/ttyUSB0 --baud 115200
```

### `flash_factory.py`

```sh
# Auto-detect port and offset from CSV
python flash_factory.py

# Specify port only
python flash_factory.py --port COM3

# Custom binary path
python flash_factory.py --port /dev/ttyUSB0 --bin my_factory.bin

# Manual offset override (skip CSV parsing)
python flash_factory.py --offset 0x7A0000

# Custom baud rate
python flash_factory.py --port COM3 --baud 115200
```

### Referenz der Argumente

**`flash_all.py`**

| Argument | Standard | Beschreibung |
|----------|---------|-------------|
| `--recovery` | — | Modus: Bootloader + Partitionen + Factory flashen |
| `--full` | — | Modus: alles flashen, einschließlich der Firmware |
| `--fw FILE` / `--firmware FILE` | — | Modus: Firmware nur nach `app0` flashen |
| `--fw-file FILE` | — | Pfad zur Firmware-Binary (Ergänzung zu `--full`) |
| `--port` / `-p` | automatische Erkennung | Serielle Schnittstelle |
| `--baud` | `460800` | Baudrate |

**`flash_factory.py`**

| Argument | Standard | Beschreibung |
|----------|---------|-------------|
| `--port` / `-p` | automatische Erkennung | Serielle Schnittstelle |
| `--bin` / `-b` | `installer/factory.bin` | Pfad zur Factory-Binary |
| `--baud` | `460800` | Baudrate |
| `--offset` / `-o` | automatische Erkennung aus CSV | Flash-Offset für die Factory-Partition |

---

## Vollständiger Provisionierungs-Workflow

Das folgende Sequenzdiagramm zeigt, wie sich die Flash-Tools in die durchgängige Provisionierungsabfolge für ein neues Board einfügen:

```mermaid
sequenceDiagram
    participant PC as Entwicklungs-PC
    participant TOOL as flash_all.py
    participant ESP as ESP32-S3-Gerät
    participant FLASH as SPI-Flash

    Note over PC: Die Build-Pipeline erzeugt:<br/>bootloader.bin, partitions.bin,<br/>factory.bin → installer/

    PC->>TOOL: python flash_all.py --recovery

    TOOL->>TOOL: find_esp32_port() - automatische Erkennung
    TOOL->>TOOL: find_factory_offset() - CSV parsen
    TOOL->>TOOL: check_file() × 3 - Binärdateien prüfen

    TOOL->>ESP: esptool --before default_reset (Downloadmodus aktivieren)
    TOOL->>FLASH: schreiben 0x1000 ← bootloader.bin
    TOOL->>FLASH: schreiben 0xC000 ← partitions.bin
    TOOL->>FLASH: schreiben 0x7A0000 ← factory.bin
    TOOL->>ESP: --after hard_reset (Boot in die Factory-App)

    ESP->>ESP: Boot → Factory-Wiederherstellungs-App startet
    Note over ESP: Bildschirmmenü verfügbar:<br/>SD-Update, OTA-Boot-Auswahl

    Note over PC: Später: Hauptfirmware aufspielen
    PC->>TOOL: python flash_all.py --fw firmware.bin
    TOOL->>FLASH: schreiben 0x20000 ← firmware.bin
    TOOL->>ESP: hard_reset → bootet die Hauptfirmware
```

## Boardübergreifendes Muster

Dieses Modul folgt dem gleichen Muster, das auf allen Boards des Projekts verwendet wird. Die gleiche Struktur mit zwei Skripten (`flash_all.py` + `flash_factory.py`) findet sich in:

- [`factory_tools.md`](factory_tools.md) — behandelt `esp32_2432s028r`, `esp32_3248s035c/r`, `esp32s3_4827s043c`, `esp32s3_8048s043c/050c/070c`, `esp32s3_8048_touch_lcd_7`
- [`pibot_pendant_v1_0_factory_app.md`](pibot_pendant_v1_0_factory_app.md) — PiBot Pendant V1.0-Variante
- [`esp32s3_bzm_tft35_gt911_factory_app_flash_tools.md`](esp32s3_bzm_tft35_gt911_factory_app_flash_tools.md) — BZM TFT35 GT911-Variante

Board-spezifische Unterschiede beschränken sich auf das Partitionslayout (CSV) und den daraus folgenden Offset der Factory-Partition — die Skriptlogik ist sonst auf allen Boards identisch. Korrekturen oder Erweiterungen des Flash-Tool-Musters sollten konsistent auf alle Boards angewendet werden.

---

## Siehe auch

| Dokument | Beziehung |
|----------|-------------|
| [`esp32s3_zx3d50ce02s_usrc_4832_factory_app.md`](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md) | Übergeordnetes Modul — vollständige Übersicht der Factory-App |
| [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery.md`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery.md) | Die Factory-App-Binärdatei, die diese Skripte installieren |
| [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md) | ST7796-i80-Anzeigetreiber, der in der Factory-App verwendet wird |
| [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_input.md`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_input.md) | Tasten-, Encoder- und Touch-Eingabe, die in der Factory-App verwendet wird |
| [`esp32s3_zx3d50ce02s_usrc_4832_bsp.md`](esp32s3_zx3d50ce02s_usrc_4832_bsp.md) | Board Support Package — Pin-Definitionen der Hardware und LVGL-Integration |
| [`factory_tools.md`](factory_tools.md) | Dasselbe Flash-Tool-Muster, angewendet auf alle anderen Boards des Projekts |
