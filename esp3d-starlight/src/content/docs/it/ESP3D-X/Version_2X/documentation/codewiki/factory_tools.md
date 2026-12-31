---
title: "Strumenti di fabbrica"
---

# Strumenti di fabbrica

Il modulo **factory_tools** è una raccolta di script Python per host che si trovano nella directory `Factory/tools/` di ogni scheda. Questi script rappresentano il passaggio finale del flusso di lavoro di produzione e sviluppo: prendono gli artefatti binari prodotti dal sistema di build e li inviano all'hardware fisico tramite USB-seriale usando **esptool**.

Il modulo contiene due script canonici condivisi da tutte le schede, più un generatore specifico per una scheda:

| Script | Scopo |
|---|---|
| `flash_all.py` | Utility di flash multi-modalità — recovery, completa o solo firmware |
| `flash_factory.py` | Flash mirato solo della partizione factory (recovery) |
| `gen_ota_initial.py` | Genera un file `ota_data_initial.bin.bkp` valido (solo ESP32-S3-WROOM-CAM) |

---

## Ecosistema del modulo

Gli script factory_tools operano all'interno di un ecosistema di fabbrica a tre livelli. Comprendere questo contesto è essenziale prima di utilizzare gli strumenti.

```mermaid
graph TD
    subgraph "Host (PC)"
        BS[build_system<br/>build_one.py / build_mgr.py]
        FT[factory_tools<br/>flash_all.py / flash_factory.py]
        GEN[factory_tools<br/>gen_ota_initial.py]
    end

    subgraph "Mappa della memoria flash"
        BL["0x1000 - Bootloader<br/>(custom_bootloader)"]
        PT["0xC000 - Tabella delle partizioni"]
        OD["0x10000 - Dati OTA<br/>(otadata)"]
        A0["0x20000 - App0<br/>(firmware principale)"]
        FF["0x660000+ - File system flash<br/>(LittleFS / FAT)"]
        FA["0x7A0000+ - App di fabbrica<br/>(ripristino)"]
    end

    BS -->|genera binari| FT
    GEN -->|produce ota_data_initial.bin.bkp| FT
    FT -->|esptool write_flash| BL
    FT -->|esptool write_flash| PT
    FT -->|esptool write_flash| OD
    FT -->|esptool write_flash| A0
    FT -->|esptool write_flash| FA

    style FT fill:#f0f4ff,stroke:#4a6cf7
    style GEN fill:#f0f4ff,stroke:#4a6cf7
```

- **[factory_bootloader](factory_bootloader.md)** — Il bootloader personalizzato binario (`bootloader.bin`) che `flash_all.py --recovery` flasha a `0x1000`. Contiene la logica di backup/ripristino dei dati OTA e il meccanismo di recupero con pulsante tenuto premuto.
- **factory_app** — Il binario dell'applicazione factory (`factory.bin`) flashato nella partizione factory. Fornisce il menu sul dispositivo per gli aggiornamenti da scheda SD, la selezione della partizione e il test automatico dell'hardware.
- **build_system** — Genera tutti gli artefatti `.bin` che finiscono nella directory `Factory/installer/` di ciascuna scheda prima che venga invocato `flash_all.py`.

---

## Copertura delle schede

Ogni scheda supportata ha una propria copia della directory degli strumenti. Gli script sono funzionalmente identici tra le schede; le differenze specifiche della scheda (chip di flash, layout delle partizioni) vengono gestite automaticamente tramite il parser CSV della tabella delle partizioni e il flag `--chip` passato a esptool.

| Directory della scheda | flash_all | flash_factory | gen_ota_initial |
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

> **Nota:** `ESP32_S3_WROOM_CAM` distribuisce solo `gen_ota_initial.py`; le sue operazioni di flash sono gestite tramite il file globale `tools/flash_scripts/flash_mgr.py`.

---

## Layout degli indirizzi di flash

Tutti gli script devono essere coerenti con la tabella delle partizioni. Gli indirizzi fissi sono definiti come costanti all'inizio di ciascun `flash_all.py`:

| Simbolo | Indirizzo | Binario |
|---|---|---|
| `BOOTLOADER_OFFSET` | `0x1000` | `bootloader.bin` |
| `PARTITIONS_OFFSET` | `0xC000` | `partitions.bin` |
| Dati OTA | `0x10000` | `ota_data_initial.bin` |
| `APP0_OFFSET` | `0x20000` | firmware principale |
| Offset factory | rilevato automaticamente | `factory.bin` — analizzato dal CSV, predefinito `0x7A0000` |

```mermaid
block-beta
    columns 1
    block:flash["SPI Flash - layout tipico da 8 MB"]
        b1["0x1000   Bootloader (bootloader.bin)"]
        b2["0xC000   Tabella partizioni (partitions.bin)"]
        b3["0x10000  Dati OTA (ota_data_initial.bin)"]
        b4["0x20000  App0 / firmware principale"]
        b5["0x660000 Filesystem di flash (LittleFS / FAT)"]
        b6["0x7A0000 App di fabbrica (factory.bin)"]
    end
```

## `flash_all.py` — Utility di flash multi-modalità

### Panoramica

`flash_all.py` è il principale strumento di flash per la produzione e lo sviluppo. Supporta tre modalità mutuamente esclusive, selezionate tramite un argomento obbligatorio della riga di comando.

### Modalità

| Modalità | Cosa viene flashato | Uso tipico |
|---|---|---|
| `--recovery` | bootloader + partizioni + factory | Configurazione iniziale della scheda; ripristino dell'infrastruttura di recovery |
| `--full --fw <bin>` | bootloader + partizioni + factory + firmware | Programmazione completa in fabbrica di una nuova unità |
| `--fw <bin>` | solo il firmware in app0 | Sviluppo: iterazione rapida senza toccare la recovery |

```mermaid
flowchart LR
    CLI["flash_all.py CLI"] --> MG{Modalità?}

    MG -->|"--recovery"| REC["bootloader.bin @ 0x1000\npartitions.bin @ 0xC000\nfactory.bin @ factory_offset"]
    MG -->|"--full --fw bin"| FULL["bootloader.bin @ 0x1000\npartitions.bin @ 0xC000\nfactory.bin @ factory_offset\nfirmware.bin @ 0x20000"]
    MG -->|"--fw bin"| FW["firmware.bin @ 0x20000"]

    REC --> ESP["esptool write_flash"]
    FULL --> ESP
    FW --> ESP
```

### Riferimento da riga di comando

```
flash_all.py --recovery [--port PORT] [--baud RATE]
flash_all.py --full --fw FIRMWARE.bin [--port PORT] [--baud RATE]
flash_all.py --fw FIRMWARE.bin [--port PORT] [--baud RATE]
```

| Argomento | Predefinito | Descrizione |
|---|---|---|
| `--recovery` | — | Flasha bootloader + partizioni + factory |
| `--full` | — | Flasha tutto (richiede `--fw`) |
| `--fw FILE` / `--firmware FILE` | — | Flasha il firmware solo su app0 |
| `--fw-file FILE` | — | Percorso del firmware alternativo da usare con `--full` |
| `--port`, `-p` | rilevamento automatico | Porta seriale (ad es. `/dev/ttyUSB0`, `COM3`) |
| `--baud` | `460800` | Baud rate per esptool |

### Flusso di esecuzione

```mermaid
flowchart TD
    Start([Avvio]) --> Parse[Analizza gli argomenti CLI]
    Parse --> ValidateMode{Modalità valida?}
    ValidateMode -->|No| Err1[Stampa l'errore, esce con codice 1]
    ValidateMode -->|Sì| DetectPort{Porta specificata?}

    DetectPort -->|No| AutoPort["Rilevamento automatico via pyserial\nParole chiave: CP210x / CH340\nCH9102 / FTDI / USB Serial"]
    DetectPort -->|Sì| UsePort[Usa la porta specificata]
    AutoPort --> PortFound{Trovata?}
    PortFound -->|No| Err2[Stampa errore, exit 1]
    PortFound -->|Sì| UsePort

    UsePort --> BuildList[Crea elenco file]

    BuildList --> RecFull{recovery o full?}
    RecFull -->|Sì| FindOffset[find_factory_offset\nanalizza il CSV delle partizioni]
    FindOffset --> CheckBins[check_file per\nbootloader / partizioni / factory]
    CheckBins --> CheckOK{Esistono tutti?}
    CheckOK -->|No| Err3[Stampa errore, exit 1]
    CheckOK -->|Sì| AppendBase[Aggiunge i file di base alla lista]
    RecFull -->|No| NeedFW

    AppendBase --> NeedFW{Modalità full o fw?}
    NeedFW -->|Sì| CheckFW[check_file firmware]
    CheckFW --> FWok{Esiste?}
    FWok -->|No| Err4[Stampa l'errore, esce con 1]
    FWok -->|Sì| AppendFW[Aggiunge il firmware alla lista]
    NeedFW -->|No| Flash

    AppendFW --> Flash[flash: invoca il sottoprocesso esptool]
    Flash --> FlashOK{Successo?}
    FlashOK -->|Sì| Done([Exit 0])
    FlashOK -->|No| Err5[Exit 1]
```

### Rilevamento automatico della porta

Lo script usa `serial.tools.list_ports` (pyserial) e confronta le descrizioni degli adattatori USB-seriale con le stringhe di identificazione note dei chip ESP32:

```
CP210x  •  CH340  •  CH9102  •  FTDI  •  USB Serial  •  USB-SERIAL
```

Se non viene trovata alcuna corrispondenza con una parola chiave, come soluzione alternativa viene utilizzata la prima porta COM disponibile. Se non esiste nessuna porta, lo script termina e indica all'utente di passare `--port` in modo esplicito.

### Rilevamento automatico dell'offset di fabbrica

`find_factory_offset()` cerca i file `partitions*.csv` usando questi pattern glob:

```
partitions*.csv
boards/*/partitions*.csv
```

Legge ogni CSV riga per riga, cercando una riga la cui terza colonna (subtype) sia uguale a `factory` (senza distinzione tra maiuscole e minuscole), quindi restituisce la quarta colonna (stringa dell'offset). Se non viene trovata alcuna corrispondenza in nessun CSV, viene restituito il valore predefinito impostato nel codice `0x7A0000`: l'offset di fabbrica standard per un layout flash da 8 MB.

### Struttura delle directory dell'installer

Gli script si aspettano questa struttura di directory relativa alla directory `Factory/` della scheda:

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

## `flash_factory.py` — Strumento per il flash della partizione factory

### Panoramica

`flash_factory.py` è uno strumento mirato e a scopo unico, per flashare solo la partizione factory (di recovery). È utile quando:

- L'app factory deve essere aggiornata senza interferire con il bootloader o con lo slot del firmware principale.
- Durante il collaudo in produzione, un'immagine di recovery difettosa deve essere sostituita in modo isolato.

### Riferimento della riga di comando

```
flash_factory.py [--port PORT] [--bin FILE] [--baud RATE] [--offset HEX]
```

| Argomento | Predefinito | Descrizione |
|---|---|---|
| `--port`, `-p` | rilevamento automatico | Porta seriale |
| `--bin`, `-b` | `installer/factory.bin` | Percorso del binario factory |
| `--baud` | `460800` | Velocità in baud |
| `--offset`, `-o` | rilevamento automatico | Offset manuale della partizione factory; sovrascrive la ricerca nel CSV |

### Flusso di esecuzione

```mermaid
flowchart TD
    Start([Inizio]) --> CheckBin{factory.bin esiste?}
    CheckBin -->|No| Err1[Esci con 1]
    CheckBin -->|Sì| CheckOffset{--offset specificato?}

    CheckOffset -->|Sì| UseOffset[Usa offset manuale]
    CheckOffset -->|No| FindCSV["find_factory_offset\nModelli:\n  partitions*.csv\n  boards/*/partitions*.csv\n  boards/*/*/partitions*.csv"]
    FindCSV --> OffsetFound{Trovato?}
    OffsetFound -->|No| Err2["Stampa errore, suggerisce --offset\nEsci con 1"]
    OffsetFound -->|Sì| UseOffset

    UseOffset --> DetectPort{Porta specificata?}
    DetectPort -->|No| AutoPort[Rilevamento automatico tramite pyserial]
    DetectPort -->|Sì| UsePort[Usa la porta specificata]
    AutoPort --> UsePort

    UsePort --> Print[Stampa riepilogo flash\nbinario / offset / porta / baud]
    Print --> Run["esptool write_flash offset factory.bin"]
    Run --> OK{Operazione riuscita?}
    OK -->|Sì| Done([Esci con 0])
    OK -->|No| Err3[Esci con il codice di ritorno di esptool]
```

> `flash_factory.py` usa un criterio di ricerca CSV più ampio rispetto a `flash_all.py` — aggiunge un terzo livello di profondità (`boards/*/*/partitions*.csv`) per gestire le schede che mantengono la tabella delle partizioni annidata in una sottodirectory.

---

## `gen_ota_initial.py` — Generatore di dati OTA

> **Specifico della scheda:** questo script è presente solo per `boards/ESP32_S3_WROOM_CAM/`. Tutte le altre schede si affidano a [factory_bootloader](factory_bootloader.md) per gestire i dati OTA all'avvio (backup, cancellazione e ripristino).

### Scopo

Il sistema OTA di ESP-IDF usa una partizione `otadata` speciale (8 KB = due settori da 4 KB a `0x10000`) per tracciare quale slot dell'applicazione (`ota_0` / `ota_1`) deve avviarsi. Una partizione appena cancellata è composta solo da `0xFF`, che ESP-IDF interpreta come "nessuna voce OTA valida: ripiega su factory". Per indirizzare il dispositivo ad avviare `ota_0` (lo slot del firmware principale) dopo la programmazione iniziale, è necessario pre-scivere una voce valida.

`gen_ota_initial.py` genera `ota_data_initial.bin.bkp` contenente esattamente una voce OTA valida che punta a `ota_0`. Lo script `postbuild.cmake` copia questo file nel pacchetto d'installazione come `ota_data_initial_16MB.bin`, che viene flashato a `0x10000`.

### Formato binario della voce OTA (`esp_ota_select_entry_t`, 32 byte)

| Byte | Campo | Valore | Significato |
|---|---|---|---|
| 0–3 | `ota_seq` | `1` (uint32 LE) | Sequenza dispari → slot 0 = `ota_0` |
| 4–23 | `seq_label[20]` | `0xFF × 20` | Non usato |
| 24–27 | `ota_state` | `0xFFFFFFFF` | `OTA_IMG_VALID` |
| 28–31 | `crc32` | calcolato | CRC32 (polinomio Ethernet `0xEDB88320`) sui byte 0–27 |

> **Nota sul layout:** ESP-IDF 5.x colloca `ota_state` all'offset 24, in sovrapposizione al campo etichettato `unused[4]` nella documentazione SDK precedente. I commenti dello script riflettono esplicitamente questa discrepanza.

### Regola di selezione dello slot OTA

| Valore di `ota_seq` | Slot selezionato |
|---|---|
| `1` (dispari) | `ota_0` — app0 a `0x20000` |
| `2` (pari) | `ota_1` |
| `0xFFFFFFFF` (cancellato) | Passa alla partizione factory |

### Struttura del file di output

```
ota_data_initial.bin.bkp  (8192 bytes total)
├── Sector 1  (4096 bytes)
│   ├── Bytes  0–31    valid esp_ota_select_entry_t  (seq=1 → ota_0)
│   └── Bytes 32–4095  0xFF padding
└── Sector 2  (4096 bytes)
    └── Bytes 0–4095   0xFF  (no second entry required)
```

### Flusso di generazione

```mermaid
flowchart TD
    Start(["python tools/gen_ota_initial.py"]) --> Dirs["Risolvere i percorsi:\nscript_dir / factory_dir\noutput = factory_dir/ota_data_initial.bin.bkp"]
    Dirs --> Entry["make_ota_entry(seq=1)"]
    Entry --> Pack["struct.pack_into:\n  ota_seq=1 all'offset 0\n  ota_state=0xFFFFFFFF all'offset 24\n  CRC32(bytes[0:28]) all'offset 28"]
    Pack --> Sectors["Creare i settori:\n  sector1[0:32] = entry\n  sector1[32:] = 0xFF\n  sector2 = 0xFF x 4096"]
    Sectors --> Write["Scrivere 8192 byte in\nota_data_initial.bin.bkp"]
    Write --> Print["Stampare percorso, dimensione, slot, CRC"]
    Print --> Done([Esci])
```

### Implementazione del CRC32

Lo script implementa inline il CRC32 Ethernet standard (polinomio `0xEDB88320`), senza dipendenze esterne oltre alla libreria standard di Python:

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

### Utilizzo

```bash
cd boards/ESP32_S3_WROOM_CAM/Factory
python tools/gen_ota_initial.py
# Generated: .../ota_data_initial.bin.bkp  (8192 bytes)
# Entry: seq=1 -> ota_0 (app0)
# CRC32: 0xXXXXXXXX
```

> Questo file deve esistere **prima** di eseguire `idf.py build`. L'hook `postbuild.cmake` fallisce se il file è assente.

---

## Dipendenze

| Pacchetto | Ruolo |
|---|---|
| `esptool` | Richiamato come `python -m esptool` tramite `subprocess`. Deve essere installato nell'ambiente Python attivo. |
| `pyserial` | `serial.tools.list_ports` per il rilevamento automatico delle porte COM. |
| `argparse` | Libreria standard — analisi degli argomenti della CLI. |
| `struct` | Libreria standard — packing binario (solo `gen_ota_initial.py`). |
| `glob`, `csv`, `os`, `sys`, `subprocess` | Libreria standard — individuazione dei file, invocazione dei processi. |

### Installazione

```bash
pip install esptool pyserial
```

---

## Flussi di lavoro tipici

### 1. Programmazione iniziale della scheda (produzione)

```bash
cd boards/esp32s3_8048s043c/Factory
# Binaries must be in installer/ first (see build_system docs)
python tools/flash_all.py --full --fw ../../build/firmware.bin
```

### 2. Solo infrastruttura di ripristino

Usa questa opzione quando lo slot principale del firmware verrà programmato separatamente (ad es. via OTA sul campo):

```bash
python tools/flash_all.py --recovery
```

### 3. Iterazione del firmware di sviluppo

Aggiorna solo lo slot dell'applicazione; lascia intatta l'infrastruttura di ripristino:

```bash
python tools/flash_all.py --fw build/firmware.bin --port /dev/ttyUSB0
```

### 4. Re-flash solo dell'applicazione di fabbrica

```bash
python tools/flash_factory.py --bin installer/factory.bin --port COM5
```

### 5. Sostituzione manuale dell'offset

Quando si lavora con una disposizione di partizioni non standard:

```bash
python tools/flash_factory.py --offset 0x780000 --port /dev/ttyUSB0
```

### 6. Generazione dei dati OTA (solo ESP32-S3-WROOM-CAM)

```bash
cd boards/ESP32_S3_WROOM_CAM/Factory
python tools/gen_ota_initial.py   # must run before idf.py build
```

---

## Riferimento per la gestione degli errori

| Condizione | Comportamento dello script |
|---|---|
| File binario non trovato | Stampa `Error: <name> not found at <path>` ed esce con codice 1 |
| Nessuna porta seriale rilevata | Stampa l'errore di rilevamento e indirizza l'utente a `--port`; esce con codice 1 |
| Offset di fabbrica non presente in alcun CSV | `flash_factory.py` esce con codice 1 e un suggerimento su `--offset`; `flash_all.py` usa come ripiego il valore predefinito `0x7A0000` |
| `--full` senza `--fw` | Il parser degli argomenti lo rileva immediatamente ed esce con codice 2 |
| `esptool` non installato | `FileNotFoundError` intercettato; stampa il suggerimento `pip install esptool`; esce con codice 1 |
| Scrittura con esptool non riuscita | `CalledProcessError` intercettata; esce con il codice di ritorno di esptool |

---

## Relazione con gli altri moduli di fabbrica

```mermaid
flowchart LR
    BS["build_system\nbuild_one.py / variants.py"] -->|"genera installer/*.bin"| FT

    subgraph FT["factory_tools (questo modulo)"]
        FA2["flash_all.py\nrecovery / full / fw"]
        FF["flash_factory.py\nsolo partizione factory"]
        GEN["gen_ota_initial.py\ngeneratore dati OTA"]
    end

    FT -->|"bootloader @ 0x1000\npartizioni @ 0xC000\nfactory @ 0x7A0000+\nfirmware @ 0x20000"| HW["ESP32 Hardware\nSPI Flash"]

    GEN -->|"ota_data_initial.bin.bkp\nvia postbuild.cmake"| FT

    subgraph DEVICE["Ecosistema factory sul dispositivo"]
        FB["factory_bootloader\nBackup / ripristino OTA\nRipristino con pulsante premuto"]
        APP["factory_app\nMenu aggiornamento SD\nAutoverifica hardware\nSnapshot"]
    end

    HW --> DEVICE
```

| Modulo correlato | Documentazione |
|---|---|
| Bootloader personalizzato (backup OTA, ripristino con pulsante tenuto premuto) | [factory_bootloader.md](factory_bootloader.md) |
| Applicazione di fabbrica (menu sul dispositivo, GFX, aggiornamento SD) | factory_app.md |


## Documenti di progettazione (repository)

- [factory_app_technical_doc.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/factory_app_technical_doc.md)
