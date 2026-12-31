---
title: "ESP32-S3 BZM TFT35 GT911 — Strumenti flash dell'app di fabbrica"
---

# ESP32-S3 BZM TFT35 GT911 — Strumenti flash dell'app di fabbrica

Sotto-modulo flash-tools dell'applicazione di fabbrica **esp32s3_bzm_tft35_gt911**.  
Due script Python gestiscono ogni flusso di flash, di produzione e di sviluppo, per questa scheda: un orchestratore multi-modalità completo (`flash_all.py`) e un'utilità dedicata a una singola partizione (`flash_factory.py`).

---

## Indice

1. [Scopo e ambito](#1-scopo-e-ambito)
2. [Architettura del modulo](#2-architettura-del-modulo)
3. [Riferimento degli script](#3-riferimento-dello-script)
   - 3.1 [`flash_all.py` — Orchestratore multi-modalità](#31-flash_allpy--orchestratore-multi-modalità)
   - 3.2 [`flash_factory.py` — Utility della partizione di fabbrica](#32-flash_factorypy--utility-per-la-partizione-factory)
4. [Riferimento delle modalità di flash](#4-riferimento-sulla-modalità-di-flash)
5. [Layout della memoria flash di ESP32-S3](#5-layout-della-memoria-flash-di-esp32-s3)
6. [Rilevamento automatico di porta e offset](#6-rilevamento-automatico-di-porta-e-offset)
7. [Flusso dei dati](#7-flusso-dei-dati)
8. [Dipendenze](#8-dipendenze)
9. [Esempi di utilizzo](#9-esempi-di-utilizzo)
10. [Coerenza tra schede](#10-coerenza-tra-le-schede)
11. [Moduli correlati](#11-moduli-correlati)

---

## 1. Scopo e ambito

Il sotto-modulo flash-tools fornisce script Python lato host, utilizzati in fase di produzione e durante lo sviluppo del firmware per programmare la scheda **ESP32-S3 BZM TFT35 GT911** tramite USB-UART.

I due script coprono tre distinte fasi del ciclo di vita:

| Fase | Script | Cosa viene scritto nella flash |
|---|---|---|
| **Approvvigionamento iniziale** | `flash_all.py --recovery` | Bootloader personalizzato + tabella delle partizioni + app di recovery di fabbrica |
| **Flash completa** | `flash_all.py --full --fw <bin>` | Bootloader + tabella delle partizioni + app di recovery di fabbrica + firmware principale |
| **Aggiornamento del firmware (sviluppo)** | `flash_all.py --fw <bin>` | Solo il binario del firmware principale (slot app0) |
| **Flash solo di fabbrica** | `flash_factory.py` | Solo la partizione di recovery di fabbrica |

Entrambi gli script si basano su **esptool** (invocato come `python -m esptool`) e rilevano automaticamente la porta seriale e l'offset della partizione di fabbrica dove possibile, senza richiedere comandi creati a mano nel caso comune.

---

## 2. Architettura del modulo

### 2.1 Posizione nell'albero dei moduli dell'app di fabbrica

```mermaid
graph TD
    FAP["esp32s3_bzm_tft35_gt911_factory_app<br/>(modulo genitore)"]

    FAP --> DISP["esp32s3_bzm_tft35_gt911_factory_app_display<br/>driver ST7796 · renderer GFX"]
    FAP --> INPUT["esp32s3_bzm_tft35_gt911_factory_app_input<br/>Pulsanti · Encoder · touch GT911"]
    FAP --> REC["esp32s3_bzm_tft35_gt911_factory_app_recovery<br/>Interfaccia di recupero · ripristino OTA · aggiornamento SD"]
    FAP --> TOOLS["esp32s3_bzm_tft35_gt911_factory_app_flash_tools<br/>flash_all.py · flash_factory.py"]

    BUILD["esp32s3_bzm_tft35_gt911_build<br/>build_one.py · common.py · variants.py"]
    BSP["esp32s3_bzm_tft35_gt911_bsp<br/>board_init · flush LVGL · callback touch"]

    BUILD --> FAP
    BSP --> FAP

    style TOOLS fill:#f0f4ff,stroke:#4a6cf7,stroke-width:2px
```

### 2.2 Relazioni tra i componenti

```mermaid
graph LR
    subgraph HOST ["Macchina host (Python 3)"]
        FA["flash_all.py"]
        FF["flash_factory.py"]
        CSV["partitions*.csv"]
        BOOT["installer/bootloader.bin"]
        PART["installer/partitions.bin"]
        FACT["installer/factory.bin"]
        FW["firmware.bin"]
    end

    subgraph TOOLS_LIB ["Librerie Python"]
        ESPTOOL["esptool (pip)"]
        SERIAL["pyserial"]
    end

    subgraph TARGET ["ESP32-S3 Flash (8 MB)"]
        F_BOOT["0x001000 - Bootloader"]
        F_PART["0x00C000 - Tabella partizioni"]
        F_APP0["0x020000 - app0 (firmware principale)"]
        F_FACTORY["0x7A0000 - factory (ripristino)"]
    end

    FA -- legge --> CSV
    FA -- legge --> BOOT
    FA -- legge --> PART
    FA -- legge --> FACT
    FA -- legge --> FW
    FF -- legge --> CSV
    FF -- legge --> FACT
    FA -- chiama --> ESPTOOL
    FF -- chiama --> ESPTOOL
    FA -- usa --> SERIAL
    FF -- usa --> SERIAL

    BOOT --> F_BOOT
    PART --> F_PART
    FACT --> F_FACTORY
    FW  --> F_APP0

    ESPTOOL -- "USB-UART 460800 baud" --> TARGET
```

---

## 3. Riferimento dello script

### 3.1 `flash_all.py` — Orchestratore multi-modalità

**Posizione:** `boards/esp32s3_bzm_tft35_gt911/Factory/tools/flash_all.py`

Lo strumento di flash principale, che copre tutti gli scenari di distribuzione tramite modalità mutuamente esclusive.

#### Interfaccia CLI

```
flash_all.py [--port PORT] [--baud BAUD] <MODE> [--fw-file FILE]

Modes (mutually exclusive, one required):
  --recovery                           Bootloader + partitions + factory
  --full                               Bootloader + partitions + factory + firmware
  --fw FILE / --firmware FILE          Firmware only (app0)
```

| Argomento | Predefinito | Descrizione |
|---|---|---|
| `--port` / `-p` | rilevamento automatico | Porta seriale (ad es. `/dev/ttyUSB0`, `COM3`) |
| `--baud` | `460800` | Velocità UART (baud) passata a esptool |
| `--recovery` | — | Modalità di configurazione iniziale per la produzione |
| `--full` | — | Modalità di re-flash completa; richiede `--fw-file` o `--fw` |
| `--fw FILE` / `--firmware FILE` | — | Modalità solo firmware di sviluppo |
| `--fw-file FILE` | — | Percorso del binario del firmware (forma alternativa di `--full`) |

#### Funzioni interne principali

| Funzione | Scopo |
|---|---|
| `main()` | Analisi degli argomenti, smistamento delle modalità, orchestrazione |
| `find_factory_offset()` | Analizza `partitions*.csv` per l'offset della voce `factory` |
| `find_esp32_port()` | Scansiona le porte seriali; confronta i descrittori CP210x, CH340, CH910, FTDI |
| `check_file(path, name)` | Verifica l'esistenza di un binario richiesto e ne stampa le dimensioni |
| `flash(port, baud, files)` | Costruisce ed esegue il comando `esptool write_flash` |

#### Costanti di flash incorporate nel codice

```python
BAUD_RATE         = "460800"
BOOTLOADER_BIN    = "installer/bootloader.bin"
PARTITIONS_BIN    = "installer/partitions.bin"
FACTORY_BIN       = "installer/factory.bin"
BOOTLOADER_OFFSET = "0x1000"
PARTITIONS_OFFSET = "0xC000"
APP0_OFFSET       = "0x20000"
```

L'offset della partizione factory **non** è cablato nel comando di flash; viene sempre risolto da `find_factory_offset()` a runtime, con un fallback di `0x7A0000` per i layout flash da 8 MB.

---

### 3.2 `flash_factory.py` — Utility per la partizione factory

**Posizione:** `boards/esp32s3_bzm_tft35_gt911/Factory/tools/flash_factory.py`

Uno script specifico a scopo singolo che flasha solo la partizione factory (recovery). Destinato a:
- Riprogrammare la partizione di recovery senza disturbare il firmware principale.
- Flussi di lavoro in linea di produzione in cui è stata aggiornata solo l'immagine di recovery.

#### Interfaccia CLI

```
flash_factory.py [--port PORT] [--bin FILE] [--baud BAUD] [--offset OFFSET]
```

| Argomento | Predefinito | Descrizione |
|---|---|---|
| `--port` / `-p` | rilevamento automatico | Porta seriale |
| `--bin` / `-b` | `installer/factory.bin` | Binario da flashare |
| `--baud` | `460800` | Velocità baud UART |
| `--offset` / `-o` | rilevamento automatico da CSV | Offset della partizione factory |

#### Funzioni interne principali

| Funzione | Scopo |
|---|---|
| `main()` | Analisi degli argomenti, convalida dei file, invocazione di esptool |
| `find_factory_offset()` | Cerca il sottotipo `factory` in `partitions*.csv` e in `boards/*/partitions*.csv` |
| `find_esp32_port()` | Stessa euristica di rilevamento della porta di `flash_all.py` |

> **Differenza rispetto a `flash_all.py`:** quando `find_factory_offset()` non trova alcuna corrispondenza nel CSV, `flash_factory.py` restituisce `None` e termina con un errore che indica come procedere, richiedendo all'utente di passare `--offset` manualmente. `flash_all.py` ricorre silenziosamente al valore `0x7A0000`.

---

## 4. Riferimento sulla modalità di flash

```mermaid
flowchart TD
    START([python flash_all.py]) --> PARSE[Analizza argomenti]
    PARSE --> PORT{Porta specificata?}
    PORT -- No --> AUTOPORT[Rilevamento automatico della porta USB-UART]
    PORT -- Sì --> MODE
    AUTOPORT --> MODE

    MODE{Modalità?}

    MODE -- "--recovery" --> REC_OFFSET[find_factory_offset]
    REC_OFFSET --> REC_CHECK["Verify:\nbootloader.bin\npartitions.bin\nfactory.bin"]
    REC_CHECK -- OK --> REC_FLASH["Flash:\n0x1000  bootloader\n0xC000  partitions\nauto    factory"]

    MODE -- "--full" --> FULL_OFFSET[find_factory_offset]
    FULL_OFFSET --> FULL_CHECK["Verifica:\nbootloader.bin\npartitions.bin\nfactory.bin\nfirmware.bin"]
    FULL_CHECK -- OK --> FULL_FLASH["Flash:\n0x1000  bootloader\n0xC000  partitions\nauto    factory\n0x20000 firmware"]

    MODE -- "--fw FILE" --> FW_CHECK["Verifica:\nfirmware.bin"]
    FW_CHECK -- OK --> FW_FLASH["Flash:\n0x20000 firmware"]

    REC_CHECK -- Fail --> ERR([Exit 1])
    FULL_CHECK -- Fail --> ERR
    FW_CHECK -- Fallito --> ERR

    REC_FLASH --> DONE([Completato / Exit 0])
    FULL_FLASH --> DONE
    FW_FLASH --> DONE
```

---

## 5. Layout della memoria flash di ESP32-S3

Le costanti di indirizzo usate da questi script corrispondono al layout di partizione fisso concordato tra il bootloader e il CSV delle partizioni.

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

> **Nota:** L'offset della partizione factory viene letto dinamicamente da `partitions*.csv` durante l'esecuzione. Il valore `0x7A0000` è il fallback per un layout flash da 8 MB. Verifica sempre l'offset corretto confrontandolo con il CSV distribuito con la build prima di usare override `--offset`, soprattutto se la scheda usa una flash da 4 MB (fallback tipico: `0x320000`).

---

## 6. Rilevamento automatico di porta e offset

### 6.1 Rilevamento della porta seriale

Entrambi gli script condividono la stessa euristica: iterano su `serial.tools.list_ports.comports()` e confrontano con i descrittori noti dei chip USB-UART ESP32.

**Parole chiave corrispondenti:** `CP210`, `CH340`, `CH910`, `FTDI`, `USB Serial`, `USB-SERIAL`

```mermaid
flowchart LR
    LP[list_ports.comports] --> MATCH{Description matches\nknown ESP32 chip?}
    MATCH -- Sì --> RETURN[Restituisci port.device]
    MATCH -- No --> NEXT[Porta successiva]
    NEXT --> MATCH
    NEXT -- "Nessun'altra porta" --> FALLBACK{C'è qualche porta elencata?}
    FALLBACK -- Sì --> FIRST["Return ports[0].device\n(first available fallback)"]
    FALLBACK -- No --> ERR["Exit 1:\nno port detected\nUse --port to specify"]
```

### 6.2 Rilevamento dell'offset della partizione factory

`find_factory_offset()` scorre i file CSV corrispondenti ai pattern glob, analizza ogni riga non commentata come descrittore di partizione separato da virgole e restituisce il campo dell'offset della prima voce la cui colonna **sub-type** è uguale a `factory` (senza distinzione tra maiuscole e minuscole).

**Pattern di ricerca (in ordine):**
1. `partitions*.csv`
2. `boards/*/partitions*.csv`
3. `boards/*/*/partitions*.csv` *(solo flash_factory.py)*

```mermaid
flowchart TD
    GLOBS["Glob patterns:\npartitions*.csv\nboards/*/partitions*.csv"] --> ITER[Itera sui file corrispondenti]
    ITER --> OPEN[Apri il file CSV]
    OPEN --> LINE[Leggi la riga]
    LINE --> SKIP{Commento o riga vuota?}
    SKIP -- Sì --> LINE
    SKIP -- No --> SPLIT["Dividi per virgola → parts[]"]
    SPLIT --> CHECK{"parts[2].lower()\n== 'factory'?"}
    CHECK -- Sì --> RETURN["Return parts[3]\n(offset string)"]
    CHECK -- No --> LINE
    ITER -- "Nessuna corrispondenza in alcun file" --> DEFAULT["flash_all.py → '0x7A0000' (fallback)\nflash_factory.py → None → Exit 1"]
```

---

## 7. Flusso dei dati

### 7.1 Sequenza di flash end-to-end (modalità `--full`)

```mermaid
sequenceDiagram
    participant Dev as Sviluppatore / CI
    participant FA as flash_all.py
    participant FS as cartella installer/
    participant CSV as partitions*.csv
    participant EST as esptool
    participant HW as Scheda ESP32-S3

    Dev->>FA: python flash_all.py --full --fw firmware.bin

    FA->>FA: Analizza gli argomenti e convalida la modalità
    FA->>FA: Rilevamento automatico della porta seriale
    FA->>CSV: find_factory_offset()
    CSV-->>FA: offset (ad es. "0x7A0000")

    FA->>FS: check_file(bootloader.bin)
    FA->>FS: check_file(partitions.bin)
    FA->>FS: check_file(factory.bin)
    FA->>FS: check_file(firmware.bin)
    FS-->>FA: Tutti i file verificati

    FA->>EST: esptool --chip esp32 --port <port> --baud 460800<br/>write_flash 0x1000 bootloader.bin<br/>0xC000 partitions.bin<br/>0x7A0000 factory.bin  0x20000 firmware.bin

    EST->>HW: USB-UART a 460800 baud
    HW-->>EST: ACK del flash
    EST-->>FA: sottoprocesso terminato con codice 0
    FA-->>Dev: "Flash riuscito!"
```

### 7.2 Sequenza solo factory (`flash_factory.py`)

```mermaid
sequenceDiagram
    participant Op as Operatore
    participant FF as flash_factory.py
    participant CSV as partitions*.csv
    participant EST as esptool
    participant HW as Scheda ESP32-S3

    Op->>FF: python flash_factory.py

    FF->>FF: Rilevamento automatico della porta seriale
    FF->>CSV: find_factory_offset()
    CSV-->>FF: offset

    FF->>FF: Verifica che factory.bin esista e stampa la dimensione
    FF->>EST: esptool --port <port> --baud 460800<br/>write_flash <offset> factory.bin

    EST->>HW: USB-UART a 460800 baud
    HW-->>EST: ACK del flash
    EST-->>FF: subprocess exit 0
    FF-->>Op: "Partizione di fabbrica flashata con successo!"
```

---

## 8. Dipendenze

### 8.1 Runtime (host)

| Dipendenza | Versione | Scopo |
|---|---|---|
| Python 3 | ≥ 3.7 | Interprete dello script |
| `esptool` | ≥ 4.x | Scrittura del flash tramite `python -m esptool` |
| `pyserial` | ≥ 3.x | Enumerazione delle porte seriali (`serial.tools.list_ports`) |

Installa con:

```bash
pip install esptool pyserial
```

### 8.2 File di input

Tutti i file binari in ingresso sono attesi nella directory `installer/` relativa alla posizione dello script, salvo indicazione contraria tramite CLI.

| File | Prodotto da | Descrizione |
|---|---|---|
| `installer/bootloader.bin` | Build factory app ESP-IDF | Bootloader personalizzato con hook di backup dei dati OTA |
| `installer/partitions.bin` | Build factory app ESP-IDF | Tabella delle partizioni binaria compilata |
| `installer/factory.bin` | Build factory app ESP-IDF | Binario dell'applicazione di recovery / factory |
| `<firmware>.bin` | Build del firmware principale della pulsantiera | Applicazione principale della pulsantiera; percorso fornito dal chiamante |

> La directory `installer/` e i suoi binari sono generati dalla pipeline di build descritta in [esp32s3_bzm_tft35_gt911_build.md](esp32s3_bzm_tft35_gt911_build_scripts.md).

### 8.3 CSV della tabella delle partizioni

Entrambi gli script cercano `partitions*.csv` per determinare dinamicamente l'offset della partizione factory. Questo CSV fa parte del progetto ESP-IDF della scheda ed è utilizzato anche dal sistema di build. Non è necessario alcun CSV al momento del flash se `--offset` viene fornito manualmente.

---

## 9. Esempi di utilizzo

### 9.1 Provisioning iniziale della scheda (modalità di recovery)

Programma il bootloader, la tabella delle partizioni e l'app di recovery factory. Lo slot del firmware principale resta non programmato; la scheda si avvierà nell'interfaccia di recovery alla prima accensione.

```bash
cd boards/esp32s3_bzm_tft35_gt911/Factory/tools

# Auto-detect port
python flash_all.py --recovery

# Specify port explicitly (Linux / macOS)
python flash_all.py --recovery --port /dev/ttyUSB0

# Specify port explicitly (Windows)
python flash_all.py --recovery --port COM3
```

### 9.2 Flash di fabbrica completo (modalità completa)

Programma tutte le partizioni, incluso il firmware principale. Da usare per la programmazione finale in produzione o per il ripristino completo della scheda.

```bash
# Using --fw-file
python flash_all.py --full --fw-file ../../build/esp32s3_bzm_tft35_gt911.bin

# Using short alias --fw with explicit port
python flash_all.py --full --fw ../../build/esp32s3_bzm_tft35_gt911.bin --port COM4
```

### 9.3 Aggiornamento del firmware di sviluppo

Flasha solo il binario del firmware principale nello slot `app0` all'indirizzo `0x20000`. È il percorso di iterazione più rapido durante lo sviluppo; lascia intatti la partizione di fabbrica, la tabella delle partizioni e il bootloader.

```bash
python flash_all.py --fw build/output/firmware.bin
```

### 9.4 Aggiornamento della sola partizione di fabbrica

Riprogramma esclusivamente la partizione di recovery/fabbrica, ad esempio dopo un aggiornamento dell'interfaccia di recovery o del comportamento dell'app di fabbrica.

```bash
cd boards/esp32s3_bzm_tft35_gt911/Factory/tools

# Auto-detect everything
python flash_factory.py

# Override offset for a non-standard layout
python flash_factory.py --offset 0x320000

# Specify a custom binary and port
python flash_factory.py --bin /path/to/new_factory.bin --port COM5
```

### 9.5 Forzatura del baud rate

Quando gli adattatori o i cavi USB non sono affidabili a 460800 baud:

```bash
python flash_all.py --recovery --baud 115200
python flash_factory.py --baud 230400
```

---

## 10. Coerenza tra le schede

Il pattern dello strumento di flash (`flash_all.py` + `flash_factory.py`) è replicato in modo identico in tutte le varianti di scheda di questo repository. Tutte le varianti condividono le stesse firme delle funzioni, le stesse euristiche di rilevamento del chip e le stesse convenzioni della directory `installer/`.

```mermaid
graph TD
    TMPL["Pattern condiviso dello strumento di flash\nflash_all.py + flash_factory.py"]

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
    TMPL --> CURRENT["esp32s3_bzm_tft35_gt911/Factory/tools/\n← questo modulo"]

    style CURRENT fill:#f0f4ff,stroke:#4a6cf7,stroke-width:2px
```

Le differenze specifiche della scheda sono limitate a:
- **Offset della partizione factory** — ricavato dal file `partitions*.csv` proprio di ciascuna scheda.
- **Stringa del chip di destinazione** — `flash_all.py` passa `--chip esp32`; il rilevamento automatico di esptool gestisce ESP32-S3 in modo trasparente, senza una sostituzione specifica della scheda.

---

## 11. Moduli correlati

| Modulo | Documentazione | Relazione |
|---|---|---|
| Applicazione di recupero di factory | [esp32s3_bzm_tft35_gt911_factory_app_recovery.md](esp32s3_bzm_tft35_gt911_factory_app_recovery.md) | Genera `installer/factory.bin` che questi script flashano; implementa il ripristino OTA e l'interfaccia di aggiornamento SD |
| Sottosistema display di factory | [esp32s3_bzm_tft35_gt911_factory_app_display.md](esp32s3_bzm_tft35_gt911_factory_app_display.md) | Driver del display ST7796 SPI e renderer GFX collegati in `factory.bin` |
| Sottosistema di input di factory | [esp32s3_bzm_tft35_gt911_factory_app_input.md](esp32s3_bzm_tft35_gt911_factory_app_input.md) | Pulsanti, encoder rotativo e touch GT911 collegati in `factory.bin` |
| Sistema di build della scheda | [esp32s3_bzm_tft35_gt911_build.md](esp32s3_bzm_tft35_gt911_build_scripts.md) | Genera tutti i binari di `installer/` utilizzati da questi script |
| Pacchetto di supporto della scheda | [esp32s3_bzm_tft35_gt911_bsp.md](esp32s3_bzm_tft35_gt911_bsp.md) | BSP usato dal binario principale del firmware che le modalità `--fw` / `--full` scrivono in `app0` |
| Bootloader di factory | [factory_bootloader.md](factory_bootloader.md) | Bootloader personalizzato scritto a `0x1000`; implementa il backup dei dati OTA attivato dalla pressione del pulsante all'avvio |
| Guida generale agli strumenti | [tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md) | Riferimento degli strumenti dell'intero progetto, inclusi gli helper di flash, il test WebSocket e gli script bridge |
| Documentazione di factory | [docs/Factory/](docs/Factory/) | Documentazione di alto livello sul processo di factory e sul flusso di provisioning |
