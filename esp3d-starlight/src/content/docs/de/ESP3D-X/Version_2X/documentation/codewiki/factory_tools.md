---
title: "Factory-Tools"
---

# Factory-Tools

Das Modul **factory_tools** ist eine Sammlung von Python-Skripten auf der Host-Seite, die im Verzeichnis `Factory/tools/` jedes Boards liegen. Diese Skripte sind der letzte Schritt im Herstellungs- und Entwicklungsablauf: Sie nehmen die vom Build-System erzeugten Binärartefakte und schreiben sie über USB-seriell mit **esptool** auf die physische Hardware.

Das Modul enthält zwei kanonische Skripte, die jedes Board gemeinsam nutzt, sowie einen board-spezifischen Generator:

| Skript | Zweck |
|---|---|
| `flash_all.py` | Flash-Dienstprogramm mit mehreren Modi — Recovery, vollständig oder nur Firmware |
| `flash_factory.py` | Gezieltes Flashen nur der Factory-Partition (Recovery) |
| `gen_ota_initial.py` | Erzeugt eine gültige `ota_data_initial.bin.bkp` (nur ESP32-S3-WROOM-CAM) |

---

## Modul-Ökosystem

Die factory_tools-Skripte arbeiten in einem dreischichtigen Factory-Ökosystem. Dieses Context zu verstehen, ist unerlässlich, bevor die Tools verwendet werden.

```mermaid
graph TD
    subgraph "Host (PC)"
        BS[build_system<br/>build_one.py / build_mgr.py]
        FT[factory_tools<br/>flash_all.py / flash_factory.py]
        GEN[factory_tools<br/>gen_ota_initial.py]
    end

    subgraph "Flash-Speicher-Layout"
        BL["0x1000 - Bootloader<br/>(custom_bootloader)"]
        PT["0xC000 - Partitionstabelle"]
        OD["0x10000 - OTA-Daten<br/>(otadata)"]
        A0["0x20000 - App0<br/>(Hauptfirmware)"]
        FF["0x660000+ - Flash FS<br/>(LittleFS / FAT)"]
        FA["0x7A0000+ - Factory-App<br/>(Wiederherstellung)"]
    end

    BS -->|erzeugt Binärdateien| FT
    GEN -->|erzeugt ota_data_initial.bin.bkp| FT
    FT -->|esptool write_flash| BL
    FT -->|esptool write_flash| PT
    FT -->|esptool write_flash| OD
    FT -->|esptool write_flash| A0
    FT -->|esptool write_flash| FA

    style FT fill:#f0f4ff,stroke:#4a6cf7
    style GEN fill:#f0f4ff,stroke:#4a6cf7
```

- **[factory_bootloader](factory_bootloader.md)** — Die benutzerdefinierte Bootloader-Binärdatei (`bootloader.bin`), die `flash_all.py --recovery` bei `0x1000` flasht. Sie enthält die Logik zum Sichern und Wiederherstellen der OTA-Daten sowie den Mechanismus zum Wiederherstellen durch langes Drücken der Taste.
- **factory_app** — Die Binärdatei der Factory-Anwendung (`factory.bin`), die in die Factory-Partition geflasht wird. Sie stellt das Menü auf dem Gerät für Updates über die SD-Karte, die Auswahl der Partition und den Hardware-Selbsttest bereit.
- **build_system** — Erzeugt alle `.bin`-Artefakte, die im `Factory/installer/`-Verzeichnis jedes Boards landen, bevor `flash_all.py` aufgerufen wird.

---

## Board-Abdeckung

Jedes unterstützte Board hat eine eigene Kopie des Tools-Verzeichnisses. Die Skripte sind über alle Boards hinweg funktional identisch; boardspezifische Unterschiede (Flash-Chip, Aufbau der Partitionstabelle) werden automatisch über den CSV-Parser der Partitionstabelle und das an esptool übergebene Flag `--chip` behandelt.

| Board-Verzeichnis | flash_all | flash_factory | gen_ota_initial |
|---|:---:|:---:|:---:|
| `boards/ESP32_S3_WROOM_CAM/Factory/tools/` | — | — | ✓ |
| `boards/esp32_2432s028r/Factory/tools/` | ✓ | ✓ | — |
| `boards/esp32_3248s035c/Factory/tools/` | ✓ | ✓ | — |
| `boards/esp32_3248s035r/Factory/tools/` | ✓ | ✓ | — |
| `boards/esp32s3_4827s043c/Factory/tools/` | ✓ | ✓ | — |
| `boards/esp32s3_8048_touch_lcd_7/Factory/tools/` | ✓ | ✓ | — |
| `boards/esp32s3_8048s043c/Factory/tools/` | ✓ | ✓ | — |
| `boards/esp32s3_8048s050c/Factory/tools/` | ✓ | ✓ | — |
| `boards/esp32s3_8048s070c/Factory/tools/` | ✓ | ✓ | — |
| `boards/esp32s3_bzm_tft35_gt911/Factory/tools/` | ✓ | ✓ | — |
| `boards/esp32s3_hmi43v3/Factory/tools/` | ✓ | ✓ | — |
| `boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/tools/` | ✓ | ✓ | — |
| `boards/pibot_pendant_v1_0/Factory/tools/` | ✓ | ✓ | — |

> **Hinweis:** `ESP32_S3_WROOM_CAM` stellt nur `gen_ota_initial.py` bereit; die Flash-Vorgänge werden über das globale `tools/flash_scripts/flash_mgr.py` abgewickelt.

---

## Layout der Flash-Adressen

Alle Skripte müssen mit der Partitionstabelle übereinstimmen. Die festen Adressen sind als Konstanten am Anfang jeder `flash_all.py` definiert:

| Symbol | Adresse | Binärdatei |
|---|---|---|
| `BOOTLOADER_OFFSET` | `0x1000` | `bootloader.bin` |
| `PARTITIONS_OFFSET` | `0xC000` | `partitions.bin` |
| OTA-Daten | `0x10000` | `ota_data_initial.bin` |
| `APP0_OFFSET` | `0x20000` | Hauptfirmware |
| Factory-Offset | automatisch erkannt | `factory.bin` — aus CSV gelesen, Standard `0x7A0000` |

```mermaid
block-beta
    columns 1
    block:flash["SPI-Flash - typisches Layout mit 8 MB"]
        b1["0x1000   Bootloader (bootloader.bin)"]
        b2["0xC000   Partitionstabelle (partitions.bin)"]
        b3["0x10000  OTA-Daten (ota_data_initial.bin)"]
        b4["0x20000  App0 / Hauptfirmware"]
        b5["0x660000 Flash-Dateisystem (LittleFS / FAT)"]
        b6["0x7A0000 Factory-App (factory.bin)"]
    end
```

---

## `flash_all.py` — Flash-Dienstprogramm für mehrere Modi

### Übersicht

`flash_all.py` ist das primäre Flash-Werkzeug für Produktion und Entwicklung. Es unterstützt drei sich gegenseitig ausschließende Modi, die über ein Pflichtargument der Kommandozeile ausgewählt werden.

### Modi

| Modus | Was geflasht wird | Typische Verwendung |
|---|---|---|
| `--recovery` | bootloader + partitions + factory | Ersteinrichtung des Boards; Wiederherstellung der Recovery-Infrastruktur |
| `--full --fw <bin>` | bootloader + partitions + factory + firmware | Vollständige Programmierung ab Werk eines neuen Geräts |
| `--fw <bin>` | nur Firmware bei app0 | Entwicklung: schnelle Iteration ohne Eingriff in die Recovery |

```mermaid
flowchart LR
    CLI["flash_all.py CLI"] --> MG{Modus?}

    MG -->|"--recovery"| REC["bootloader.bin @ 0x1000\npartitions.bin @ 0xC000\nfactory.bin @ factory_offset"]
    MG -->|"--full --fw bin"| FULL["bootloader.bin @ 0x1000\npartitions.bin @ 0xC000\nfactory.bin @ factory_offset\nfirmware.bin @ 0x20000"]
    MG -->|"--fw bin"| FW["firmware.bin @ 0x20000"]

    REC --> ESP["esptool write_flash"]
    FULL --> ESP
    FW --> ESP
```

### Referenz zur Kommandozeile

```
flash_all.py --recovery [--port PORT] [--baud RATE]
flash_all.py --full --fw FIRMWARE.bin [--port PORT] [--baud RATE]
flash_all.py --fw FIRMWARE.bin [--port PORT] [--baud RATE]
```

| Argument | Standard | Beschreibung |
|---|---|---|
| `--recovery` | — | Bootloader + Partitionen + Factory flashen |
| `--full` | — | Alles flashen (erfordert `--fw`) |
| `--fw FILE` / `--firmware FILE` | — | Nur Firmware auf app0 flashen |
| `--fw-file FILE` | — | Alternativer Firmware-Pfad zur Verwendung mit `--full` |
| `--port`, `-p` | automatische Erkennung | Serielle Schnittstelle (z. B. `/dev/ttyUSB0`, `COM3`) |
| `--baud` | `460800` | Baudrate für esptool |

### Ablauf der Ausführung

```mermaid
flowchart TD
    Start([Start]) --> Parse[CLI-Argumente parsen]
    Parse --> ValidateMode{Modus gültig?}
    ValidateMode -->|Nein| Err1[Fehler ausgeben, beenden mit 1]
    ValidateMode -->|Ja| DetectPort{Port angegeben?}

    DetectPort -->|Nein| AutoPort["Automatische Erkennung über pyserial\nSchlüsselwörter: CP210x / CH340\nCH9102 / FTDI / USB Serial"]
    DetectPort -->|Ja| UsePort[Angegebenen Port verwenden]
    AutoPort --> PortFound{Gefunden?}
    PortFound -->|Nein| Err2[Fehler ausgeben, beenden mit 1]
    PortFound -->|Ja| UsePort

    UsePort --> BuildList[Dateiliste erstellen]

    BuildList --> RecFull{Recovery oder full?}
    RecFull -->|Ja| FindOffset[find_factory_offset\nparse partitions CSV]
    FindOffset --> CheckBins[check_file for\nbootloader / partitions / factory]
    CheckBins --> CheckOK{Alle vorhanden?}
    CheckOK -->|Nein| Err3[Fehler ausgeben, beenden mit 1]
    CheckOK -->|Ja| AppendBase[Grunddateien an Liste anhängen]
    RecFull -->|Nein| NeedFW

    AppendBase --> NeedFW{Voll- oder FW-Modus?}
    NeedFW -->|Ja| CheckFW[check_file Firmware]
    CheckFW --> FWok{Vorhanden?}
    FWok -->|Nein| Err4[Fehler ausgeben, beenden mit 1]
    FWok -->|Ja| AppendFW[Firmware an Liste anhängen]
    NeedFW -->|Nein| Flash

    AppendFW --> Flash[flash: esptool-Subprozess aufrufen]
    Flash --> FlashOK{Erfolg?}
    FlashOK -->|Ja| Done([Exit 0])
    FlashOK -->|Nein| Err5[Exit 1]
```

### Automatische Port-Erkennung

Das Skript verwendet `serial.tools.list_ports` (pyserial) und gleicht die Beschreibungen der USB-seriellen Adapter mit bekannten Bezeichnerzeichenfolgen von ESP32-Chips ab:

```
CP210x  •  CH340  •  CH9102  •  FTDI  •  USB Serial  •  USB-SERIAL
```

Wenn keine Übereinstimmung mit einem Schlüsselwort gefunden wird, wird der erste verfügbare COM-Port als Fallback verwendet. Sind überhaupt keine Ports vorhanden, beendet das Skript und fordert den Benutzer auf, `--port` explizit anzugeben.

### Automatische Erkennung des Factory-Offsets

`find_factory_offset()` sucht mit diesen Glob-Mustern nach `partitions*.csv`-Dateien:

```
partitions*.csv
boards/*/partitions*.csv
```

Dazu liest es jede CSV-Datei Zeile für Zeile ein und sucht eine Zeile, deren dritte Spalte (Subtyp) `factory` entspricht (ohne Beachtung der Groß-/Kleinschreibung); anschließend gibt es die vierte Spalte (Offset-Zeichenkette) zurück. Wird in keiner CSV-Datei eine Übereinstimmung gefunden, wird der hartcodierte Standardwert `0x7A0000` zurückgegeben — der Standard-Factory-Offset für ein 8-MB-Flash-Layout.

### Verzeichnisstruktur des Installers

Die Skripte erwarten diese Verzeichnisstruktur relativ zum `Factory/`-Verzeichnis des Boards:

```
boards/<board>/Factory/
├── installer/
│   ├── bootloader.bin       ← Custom bootloader binary
│   ├── partitions.bin       ← Compiled partition table
│   └── factory.bin          ← Factory recovery app binary
└── tools/
    ├── flash_all.py
    └── flash_factory.py
```

---

## `flash_factory.py` — Flash-Tool für die Factory-Partition

### Übersicht

`flash_factory.py` ist ein fokussiertes Tool mit einem einzigen Zweck, um nur die Factory-Partition (Recovery-Partition) zu flashen. Es ist nützlich, wenn:

- Die Factory-App aktualisiert werden muss, ohne den Bootloader oder den Haupt-Firmware-Slot zu beeinträchtigen.
- Während der QA in der Fertigung ein defektes Recovery-Image isoliert ersetzt werden muss.

### Referenz zur Kommandozeile

```
flash_factory.py [--port PORT] [--bin FILE] [--baud RATE] [--offset HEX]
```

| Argument | Standard | Beschreibung |
|---|---|---|
| `--port`, `-p` | auto-detect | Serielle Schnittstelle |
| `--bin`, `-b` | `installer/factory.bin` | Pfad zur Factory-Binary |
| `--baud` | `460800` | Baudrate |
| `--offset`, `-o` | auto-detect | Manueller Offset der Factory-Partition; überschreibt die CSV-Abfrage |

### Ablauf der Ausführung

```mermaid
flowchart TD
    Start([Start]) --> CheckBin{factory.bin vorhanden?}
    CheckBin -->|Nein| Err1[Ende 1]
    CheckBin -->|Ja| CheckOffset{--offset angegeben?}

    CheckOffset -->|Ja| UseOffset[Manuellen Offset verwenden]
    CheckOffset -->|Nein| FindCSV["find_factory_offset\nMuster:\n  partitions*.csv\n  boards/*/partitions*.csv\n  boards/*/*/partitions*.csv"]
    FindCSV --> OffsetFound{Gefunden?}
    OffsetFound -->|Nein| Err2["Fehler ausgeben, --offset vorschlagen\nEnde 1"]
    OffsetFound -->|Ja| UseOffset

    UseOffset --> DetectPort{Port angegeben?}
    DetectPort -->|Nein| AutoPort[Automatisch erkennen über pyserial]
    DetectPort -->|Ja| UsePort[Angegebenen Port verwenden]
    AutoPort --> UsePort

    UsePort --> Print[Flash-Zusammenfassung ausgeben\nBinary / Offset / Port / Baudrate]
    Print --> Run["esptool write_flash offset factory.bin"]
    Run --> OK{Erfolgreich?}
    OK -->|Ja| Done([Ende 0])
    OK -->|Nein| Err3[Beenden mit dem Rückgabecode von esptool]
```

> `flash_factory.py` verwendet ein breiteres CSV-Suchmuster als `flash_all.py` — es ergänzt eine dritte Tiefenebene (`boards/*/*/partitions*.csv`), um Boards zu berücksichtigen, die ihre Partitionstabelle verschachtelt in einem Unterverzeichnis ablegen.

---

## `gen_ota_initial.py` — OTA-Daten-Generator

> **Board-spezifisch:** Dieses Skript ist nur für `boards/ESP32_S3_WROOM_CAM/` vorhanden. Alle anderen Boards verlassen sich auf den [factory_bootloader](factory_bootloader.md), um die OTA-Daten beim Booten zu verwalten (Sichern, Löschen und Wiederherstellen).

### Zweck

Das OTA-System von ESP-IDF verwendet eine spezielle `otadata`-Partition (8 KB = zwei 4-KB-Sektoren bei `0x10000`), um zu verfolgen, welcher Anwendungsslot (`ota_0` / `ota_1`) booten soll. Eine frisch gelöschte Partition besteht vollständig aus `0xFF`, was ESP-IDF als "kein gültiger OTA-Eintrag — Rückfall auf die Factory" auslegt. Damit das Gerät nach dem initialen Programmieren `ota_0` (den Haupt-Firmware-Slot) bootet, muss zuvor ein gültiger Eintrag geschrieben werden.

`gen_ota_initial.py` erzeugt `ota_data_initial.bin.bkp`, das genau einen gültigen OTA-Eintrag mit Verweis auf `ota_0` enthält. Das Skript `postbuild.cmake` kopiert diese Datei als `ota_data_initial_16MB.bin` in das Installationspaket, das bei `0x10000` geflasht wird.

### Binärformat des OTA-Eintrags (`esp_ota_select_entry_t`, 32 Bytes)

| Bytes | Feld | Wert | Bedeutung |
|---|---|---|---|
| 0–3 | `ota_seq` | `1` (uint32 LE) | Ungerade Sequenz → Slot 0 = `ota_0` |
| 4–23 | `seq_label[20]` | `0xFF × 20` | Unbenutzt |
| 24–27 | `ota_state` | `0xFFFFFFFF` | `OTA_IMG_VALID` |
| 28–31 | `crc32` | berechnet | CRC32 (Ethernet-Polynom `0xEDB88320`) über die Bytes 0–27 |

> **Hinweis zum Layout:** ESP-IDF 5.x platziert `ota_state` bei Offset 24, womit es sich mit dem Feld `unused[4]` aus der älteren SDK-Dokumentation überschneidet. Die Kommentare im Skript weisen explizit auf diese Abweichung hin.

### Regel zur Auswahl des OTA-Slots

| Wert von `ota_seq` | Ausgewählter Slot |
|---|---|
| `1` (ungerade) | `ota_0` — app0 bei `0x20000` |
| `2` (gerade) | `ota_1` |
| `0xFFFFFFFF` (gelöscht) | Fallthrough zur Factory-Partition |

### Struktur der Ausgabedatei

```
ota_data_initial.bin.bkp  (8192 bytes total)
├── Sector 1  (4096 bytes)
│   ├── Bytes  0–31    valid esp_ota_select_entry_t  (seq=1 → ota_0)
│   └── Bytes 32–4095  0xFF padding
└── Sector 2  (4096 bytes)
    └── Bytes 0–4095   0xFF  (no second entry required)
```

### Generierungsablauf

```mermaid
flowchart TD
    Start(["python tools/gen_ota_initial.py"]) --> Dirs["Pfade auflösen:\nscript_dir / factory_dir\noutput = factory_dir/ota_data_initial.bin.bkp"]
    Dirs --> Entry["make_ota_entry(seq=1)"]
    Entry --> Pack["struct.pack_into:\n  ota_seq=1 bei Offset 0\n  ota_state=0xFFFFFFFF bei Offset 24\n  CRC32(bytes[0:28]) bei Offset 28"]
    Pack --> Sectors["Sektoren erstellen:\n  sector1[0:32] = entry\n  sector1[32:] = 0xFF\n  sector2 = 0xFF x 4096"]
    Sectors --> Write["8192 Bytes schreiben in\nota_data_initial.bin.bkp"]
    Write --> Print["Pfad, Größe, Slot und CRC ausgeben"]
    Print --> Done([Ende])
```

### CRC32-Implementierung

Das Skript implementiert das Standard-Ethernet-CRC32 (Polynom `0xEDB88320`) inline, ohne externe Abhängigkeiten über die Python-Standardbibliothek hinaus:

```python
def crc32(data: bytes) -> int:
    crc = 0xFFFFFFFF
    for byte in data:
        crc ^= byte
        for _ in range(8):
            if crc & 1:
                crc = (crc >> 1) ^ 0xEDB88320
            else:
                crc >>= 1
    return crc ^ 0xFFFFFFFF
```

### Verwendung

```bash
cd boards/ESP32_S3_WROOM_CAM/Factory
python tools/gen_ota_initial.py
# Generated: .../ota_data_initial.bin.bkp  (8192 bytes)
# Entry: seq=1 -> ota_0 (app0)
# CRC32: 0xXXXXXXXX
```

> Diese Datei muss **vor** dem Ausführen von `idf.py build` vorhanden sein. Der `postbuild.cmake`-Hook bricht ab, wenn die Datei fehlt.

---

## Abhängigkeiten

| Paket | Aufgabe |
|---|---|
| `esptool` | Wird als `python -m esptool` über `subprocess` aufgerufen. Muss in der aktiven Python-Umgebung installiert sein. |
| `pyserial` | `serial.tools.list_ports` zur automatischen Erkennung des COM-Ports. |
| `argparse` | Standardbibliothek — Parsen der CLI-Argumente. |
| `struct` | Standardbibliothek — Packen von Binärdaten (nur `gen_ota_initial.py`). |
| `glob`, `csv`, `os`, `sys`, `subprocess` | Standardbibliothek — Datei-Erkennung, Prozessaufruf. |

### Installation

```bash
pip install esptool pyserial
```

---

## Typische Arbeitsabläufe

### 1. Erstprogrammierung eines Boards (Produktion)

```bash
cd boards/esp32s3_8048s043c/Factory
# Binaries must be in installer/ first (see build_system docs)
python tools/flash_all.py --full --fw ../../build/firmware.bin
```

### 2. Nur Recovery-Infrastruktur

Verwenden, wenn der Haupt-Firmware-Slot separat programmiert wird (z. B. per OTA vor Ort):

```bash
python tools/flash_all.py --recovery
```

### 3. Iteration der Entwicklungs-Firmware

Nur den Applikations-Slot aktualisieren; die Recovery-Infrastruktur unverändert lassen:

```bash
python tools/flash_all.py --fw build/firmware.bin --port /dev/ttyUSB0
```

### 4. Nur die Factory-App neu flashen

```bash
python tools/flash_factory.py --bin installer/factory.bin --port COM5
```

### 5. Manuelle Überschreibung des Offsets

Wenn mit einem nicht standardmäßigen Partitionslayout gearbeitet wird:

```bash
python tools/flash_factory.py --offset 0x780000 --port /dev/ttyUSB0
```

### 6. OTA-Daten generieren (nur ESP32-S3-WROOM-CAM)

```bash
cd boards/ESP32_S3_WROOM_CAM/Factory
python tools/gen_ota_initial.py   # must run before idf.py build
```

---

## Referenz zur Fehlerbehandlung

| Bedingung | Skriptverhalten |
|---|---|
| Binärdatei nicht gefunden | Gibt `Error: <name> not found at <path>` aus und beendet sich mit 1 |
| Keine serielle Schnittstelle erkannt | Gibt Erkennungsfehler aus, weist den Benutzer auf `--port` hin; beendet sich mit 1 |
| Factory-Offset nicht in einer CSV-Datei | `flash_factory.py` beendet sich mit 1 und einem `--offset`-Hinweis; `flash_all.py` greift auf den Standardwert `0x7A0000` zurück |
| `--full` ohne `--fw` | Der Argument-Parser erkennt dies sofort und beendet sich mit 2 |
| `esptool` nicht installiert | `FileNotFoundError` wird abgefangen; gibt den Hinweis `pip install esptool` aus; beendet sich mit 1 |
| Schreibfehler von esptool | `CalledProcessError` wird abgefangen; beendet sich mit dem Rückgabecode von esptool |

---

## Beziehung zu anderen Factory-Modulen

```mermaid
flowchart LR
    BS["build_system\nbuild_one.py / variants.py"] -->|"erstellt installer/*.bin"| FT

    subgraph FT["factory_tools (dieses Modul)"]
        FA2["flash_all.py\nrecovery / full / fw"]
        FF["flash_factory.py\nnur Factory-Partition"]
        GEN["gen_ota_initial.py\nOTA-Daten-Generator"]
    end

    FT -->|"Bootloader @ 0x1000\nPartitionen @ 0xC000\nfactory @ 0x7A0000+\nFirmware @ 0x20000"| HW["ESP32-Hardware\nSPI-Flash"]

    GEN -->|"ota_data_initial.bin.bkp\nvia postbuild.cmake"| FT

    subgraph DEVICE["On-Device-Factory-Ökosystem"]
        FB["factory_bootloader\nOTA-Sicherung / Wiederherstellung\nWiederherstellung durch langes Halten der Taste"]
        APP["factory_app\nSD-Update-Menü\nHardware-Selbsttest\nSnapshot"]
    end

    HW --> DEVICE
```

| Verwandtes Modul | Dokumentation |
|---|---|
| Benutzerdefinierter Bootloader (OTA-Backup, Wiederherstellung durch langes Drücken der Taste) | [factory_bootloader.md](factory_bootloader.md) |
| Factory-Anwendung (Menü auf dem Gerät, GFX, SD-Update) | factory_app.md |


## Design-Dokumente (Repository)

- [factory_app_technical_doc.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/factory_app_technical_doc.md)
