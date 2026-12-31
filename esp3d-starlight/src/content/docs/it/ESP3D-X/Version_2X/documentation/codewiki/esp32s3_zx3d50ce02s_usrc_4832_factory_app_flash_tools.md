---
title: "esp32s3_zx3d50ce02s_usrc_4832_factory_app_flash_tools"
---

# esp32s3_zx3d50ce02s_usrc_4832_factory_app_flash_tools

## Introduzione

Questo modulo fornisce i **tool Python di flash lato host** per il flusso di provisioning e recupero di fabbrica della scheda ESP32-S3 ZX3D50CE02S USRC 4832. Contiene due script che vengono eseguiti su un PC di sviluppo o di produzione e comunicano con il dispositivo target tramite USB-UART per scrivere le immagini del firmware direttamente nella memoria flash dell'ESP32-S3 usando `esptool`.

I tool supportano tre scenari di distribuzione distinti:

| Scenario | Script | Descrizione |
|----------|--------|-------------|
| **Provisioning iniziale** | `flash_all.py --recovery` | Scrive bootloader + tabella delle partizioni + app di recupero di fabbrica |
| **Flash completa** | `flash_all.py --full` | Scrive tutte le partizioni + il firmware principale in un'unica operazione |
| **Aggiornamento del firmware (sviluppo)** | `flash_all.py --fw` | Scrive solo il binario del firmware principale in `app0` |
| **Nuovo flash di fabbrica** | `flash_factory.py` | Ripristina solo la partizione di recupero di fabbrica |

Questi tool sono il **punto di ingresso per la produzione**: sono i primi programmi eseguiti su una nuova scheda oppure ogni volta che è necessario il recupero. Funzionano in conjunto con l'app di recupero di fabbrica documentata in [esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery.md](esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery.md), che fornisce il flusso di aggiornamento tramite scheda SD sul dispositivo che questi script installano inizialmente.

---

## Posizione del modulo nella gerarchia dell'app di fabbrica

Questo modulo è un foglio discendente della famiglia completa dei moduli dell'app di fabbrica per questa scheda.

```mermaid
graph TD
    ROOT["esp32s3_zx3d50ce02s_usrc_4832_factory_app<br/>(genitore)"]
    DISPLAY["esp32s3_zx3d50ce02s_usrc_4832_factory_app_display<br/>Driver ST7796 i80 + livello GFX"]
    INPUT["esp32s3_zx3d50ce02s_usrc_4832_factory_app_input<br/>Pulsanti, Encoder, Touch"]
    RECOVERY["esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery<br/>Menu di recovery, aggiornamento SD, gestione OTA"]
    TOOLS["esp32s3_zx3d50ce02s_usrc_4832_factory_app_flash_tools<br/>Script di flash lato host - QUESTO MODULO"]

    ROOT --> DISPLAY
    ROOT --> INPUT
    ROOT --> RECOVERY
    ROOT --> TOOLS

    style TOOLS fill:#f0f4ff,stroke:#4a6cf7,stroke-width:2px
```

Gli strumenti di flash sono il **meccanismo di distribuzione** di tutto ciò che producono gli altri moduli collegati. I binari compilati dei sottomoduli display, input e recovery vengono raggruppati in `factory.bin` e scritti sul dispositivo da questi script.

---

## Struttura dei file

```
boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/tools/
├── flash_all.py        # Multi-mode flash: recovery / full / firmware-only
├── flash_factory.py    # Single-purpose: re-flash factory partition only
└── installer/          # Pre-built binaries (populated by build pipeline)
    ├── bootloader.bin
    ├── partitions.bin
    └── factory.bin
```

> **Directory `installer/`**: questa directory non è committata nel repository. Viene popolata dalla pipeline di build (vedi [esp32s3_zx3d50ce02s_usrc_4832_build.md](esp32s3_zx3d50ce02s_usrc_4832_build_scripts.md)) prima che vengano invocati gli strumenti di flash.

---

## Mappa della memoria flash

Gli script scrivono a indirizzi fissi che devono essere allineati con la tabella delle partizioni inclusa in `partitions.bin`. Il layout è pensato per una flash da 8 MB:

```mermaid
block-beta
  columns 1
  block:FLASH["ESP32-S3 Flash (8 MB totale)"]
    A["0x0000 - 0x0FFF  (4 KB)  ROM / Riservata"]
    B["0x1000 - 0xBFFF  (44 KB)  Bootloader secondario  ← bootloader.bin"]
    C["0xC000 - 0x1FFFF  (80 KB)  Tabella partizioni + Dati OTA  ← partitions.bin"]
    D["0x20000 - 0x65FFFF  (~6 MB)  app0 firmware principale  ← firmware.bin"]
    E["0x660000 - 0x76FFFF  (~1 MB)  File system Flash / LittleFS"]
    F["0x770000 - 0x7FFFFF  (~576 KB)  App di recupero di fabbrica  ← factory.bin  (offset rilevato automaticamente)"]
  end
```

### Costanti di indirizzo (`flash_all.py`)

| Costante | Valore | Destinazione |
|----------|-------|--------|
| `BOOTLOADER_OFFSET` | `0x1000` | Bootloader secondario |
| `PARTITIONS_OFFSET` | `0xC000` | Tabella delle partizioni (44 KB sopra il bootloader) |
| `APP0_OFFSET` | `0x20000` | Applicazione principale (slot OTA `app0`) |
| Offset di fabbrica | Rilevato automaticamente dal CSV | Partizione di ripristino di fabbrica (predefinita `0x7A0000` per 8 MB) |

L'offset della partizione di fabbrica **non è cablato** — entrambi gli script analizzano a runtime il file `partitions*.csv` del progetto per individuare l'indirizzo corretto, rendendo così gli strumenti robusti ai cambiamenti di layout tra le diverse varianti di scheda.

---

## Architettura degli script

### `flash_all.py` — Strumento di flash multi-modalità

#### Decomposizione delle funzioni

```mermaid
graph TD
    MAIN["main()"]

    MAIN -->|"analizza argomenti"| AP["argparse\n--recovery / --full / --fw\n--port / --baud / --fw-file"]
    MAIN -->|"nessun --port"| FP["find_esp32_port()\nAuto-rilevamento tramite\nserial.tools.list_ports"]
    MAIN -->|"--recovery o --full"| FFO["find_factory_offset()\nAnalizza partitions*.csv\nper il sottotipo di fabbrica"]
    MAIN -->|"valida ogni binario"| CF["check_file(path, name)\nVerifica esistenza + stampa dimensione"]
    MAIN -->|"componi elenco file"| FL["Crea l'elenco di\ncoppie (offset, path)\nin base alla modalità selezionata"]
    MAIN -->|"esegui"| FLASH["flash(port, baud, files)\nRichiama esptool tramite subprocess"]

    FLASH -->|"successo"| OK["Stampa esito positivo + exit 0"]
    FLASH -->|"CalledProcessError"| ERR["Stampa errore + exit 1"]
    FLASH -->|"FileNotFoundError"| NOESP["esptool non installato\nstampa suggerimento pip install + exit"]

    style MAIN fill:#e8f4fd,stroke:#2196F3
    style FLASH fill:#e8f4fd,stroke:#2196F3
```

#### Flusso decisionale della modalità di funzionamento

```mermaid
flowchart TD
    START([Avvia flash_all.py]) --> PARSE[Analizza gli argomenti CLI]
    PARSE --> PORT{--port\nspecificata?}
    PORT -->|No| AUTOPORT[find_esp32_port\nrilevamento automatico USB-UART]
    PORT -->|Sì| USEPORT[Usa la porta specificata]
    AUTOPORT --> PORTOK{Porta trovata?}
    PORTOK -->|No| EXIT1([exit 1 - Nessuna porta rilevata])
    PORTOK -->|Sì| USEPORT

    USEPORT --> MODE{Modalità?}

    MODE -->|--recovery| RECOV["Carica:\nbootloader.bin\npartitions.bin\nfactory.bin"]
    MODE -->|--full| FULL["Carica:\nbootloader.bin\npartitions.bin\nfactory.bin\nfirmware.bin"]
    MODE -->|--fw FILE| FW["Carica:\nsolo firmware.bin"]

    RECOV --> OFFSET[find_factory_offset\nanalizza partitions*.csv]
    FULL --> OFFSET

    OFFSET --> CHECK[check_file per ogni binario]
    FW --> CHECK

    CHECK --> VALID{Tutti i file\nesistono?}
    VALID -->|No| EXIT2([exit 1 - file mancante])
    VALID -->|Sì| FLASHCMD["flash()\nesptool write_flash\noffset binary ..."]

    FLASHCMD --> RESULT{esptool\nrisultato?}
    RESULT -->|successo| SUCCESS([Flash riuscito - exit 0])
    RESULT -->|errore| EXIT3([exit 1 - flash non riuscito])
```

#### `flash()` — invocazione di esptool

La funzione `flash()` costruisce ed esegue il seguente comando effettivo:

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

> **⚠️ Nota sull'argomento del chip**: `flash_all.py` passa `--chip esp32`. Per una destinazione ESP32-S3, `--chip esp32s3` è il valore strettamente corretto. Le versioni moderne di `esptool` rilevano automaticamente il chip indipendentemente da questo flag, ma passare esplicitamente `esp32s3` è preferibile per una rigorosa correttezza. `flash_factory.py` omette completamente `--chip` e si affida al rilevamento automatico di esptool.

---

### `flash_factory.py` — strumento di re-flash della partizione di fabbrica

Uno script più semplice, a scopo unico, per ripristinare solo la partizione di recupero di fabbrica. Utile quando l'app di recupero è danneggiata o deve essere aggiornata senza ri-provisionare l'intero dispositivo.

#### Scomposizione delle funzioni

```mermaid
graph TD
    MAIN2["main()"]

    MAIN2 -->|"analizza argomenti"| AP2["argparse\n--port / --bin / --baud / --offset"]
    MAIN2 -->|"valida binario"| CHECK2["os.path.isfile(args.bin)\ncontrolla installer/factory.bin"]
    MAIN2 -->|"nessun --offset"| FFO2["find_factory_offset()\ncerca più pattern CSV"]
    MAIN2 -->|"nessun --port"| FP2["find_esp32_port()\nrilevamento automatico della porta"]
    MAIN2 -->|"esegui"| CMD2["subprocess.run esptool\nwrite_flash offset factory.bin"]

    FFO2 --> PATTERNS["Pattern di ricerca:\npartitions*.csv\nboards/*/partitions*.csv\nboards/*/*/partitions*.csv"]
    PATTERNS --> PARSE2["Analizza le righe CSV\nTrova subtype == 'factory'\nRestituisce la stringa dell'offset"]

    style MAIN2 fill:#e8f4fd,stroke:#2196F3
```

#### Differenze principali rispetto a `flash_all.py`

| Funzionalità | `flash_all.py` | `flash_factory.py` |
|---------|----------------|-------------------|
| **Modalità** | `--recovery` / `--full` / `--fw` | Modalità singola (solo factory) |
| **Flag chip** | `--chip esp32` (fisso) | Nessuno (esptool lo rileva automaticamente) |
| **Sequenza di reset** | `--before default_reset --after hard_reset` | Non specificata (valori predefiniti di esptool) |
| **Offset manuale** | Non supportato | Supportato l'override con `--offset` |
| **Profondità di ricerca CSV** | glob a 2 livelli | glob a 3 livelli (ricerca più ampia) |
| **File multipli** | Supporta N coppie offset+binario | Solo un singolo file |
| **Offset di riserva** | Restituisce `0x7A0000` | Restituisce `None` → esce con un errore |

---

## Rilevamento automatico della porta

Entrambi gli script condividono la stessa logica di `find_esp32_port()` per individuare la porta seriale del dispositivo:

```mermaid
flowchart LR
    LIST["serial.tools.list_ports\n.comports()"] --> SCAN["Scansiona la descrizione\ne il produttore di ogni porta"]
    SCAN --> MATCH{"Corrisponde a\nuna parola chiave?"}

    MATCH -->|"CP210x"| RET[Restituisce port.device]
    MATCH -->|"CH340"| RET
    MATCH -->|"CH910x"| RET
    MATCH -->|"FTDI"| RET
    MATCH -->|"USB Serial"| RET
    MATCH -->|"USB-SERIAL"| RET
    MATCH -->|Nessuna corrispondenza di parola chiave| FALLBACK["Restituisce la prima\nporta disponibile"]
    FALLBACK --> NONE{È disponibile\nqualche porta?}
    NONE -->|No| NULL[Restituisci None - exit 1]
    NONE -->|Sì| RET
```

L'elenco delle parole chiave copre i chip bridge USB-to-UART più comuni presenti sulle schede di sviluppo ESP32. Il confronto non distingue tra maiuscole e minuscole e viene applicato alla concatenazione di `port.description` e `port.manufacturer`.

---

## Rilevamento dell'offset di fabbrica

Entrambi gli script analizzano le tabelle di partizioni CSV in fase di esecuzione per determinare l'indirizzo flash della partizione di fabbrica. Il formato CSV segue lo schema standard della tabella di partizioni di ESP-IDF:

```csv
# Name,   Type, SubType,  Offset,   Size,    Flags
factory,   app,  factory, 0x7A0000, 0x60000,
```

Il parser salta le righe di commento (`#`) e le righe vuote, suddivide sulle virgole e confronta con `SubType == "factory"` (senza distinzione tra maiuscole e minuscole). Se non viene trovato alcun CSV, `flash_all.py` usa come ripiego `0x7A0000` (il valore predefinito per il layout flash da 8 MB). `flash_factory.py` non ha alcun ripiego ed esce con un errore, richiedendo in quel caso di indicare `--offset` manualmente.

```mermaid
flowchart TD
    GLOB["glob(pattern)"] --> FILES["Itera sui file CSV\ncorrispondenti"]
    FILES --> READLINE["Legge ogni riga"]
    READLINE --> SKIP{"Commento '#'\no vuoto?"}
    SKIP -->|Sì| READLINE
    SKIP -->|No| SPLIT["Divide per virgola\nparts[0..n]"]
    SPLIT --> MATCH3{"parts[2] ==\n'factory'?"}
    MATCH3 -->|No| READLINE
    MATCH3 -->|Sì| RETURN["Restituisce parts[3]\n(stringa di offset)"]
    RETURN --> DONE([Offset trovato])
    FILES -->|Esaurito| DEFAULT["flash_all.py: return '0x7A0000'\nflash_factory.py: return None - exit"]
```

---

## Dipendenze esterne

```mermaid
graph LR
    SCRIPTS["flash_all.py\nflash_factory.py"]

    SCRIPTS -->|"pip install"| ESPTOOL["esptool\nstrumento di flash Espressif"]
    SCRIPTS -->|"pip install"| PYSERIAL["pyserial\nserial.tools.list_ports"]
    SCRIPTS -->|"libreria standard"| STDLIB["argparse · glob · os\nsys · subprocess · csv"]

    ESPTOOL -->|"USB-UART"| DEVICE["ESP32-S3\nDispositivo target"]
    SCRIPTS -->|"legge"| CSV["partitions*.csv\nlayout della tabella delle partizioni"]
    SCRIPTS -->|"legge"| INSTALLER["installer/\nbootloader.bin\npartitions.bin\nfactory.bin"]
```

**Installa i requisiti di runtime:**

```sh
pip install esptool pyserial
```

Entrambi i pacchetti devono essere disponibili nell'ambiente Python usato per eseguire gli script. `esptool` viene invocato come modulo Python (`python -m esptool`) anziché come semplice comando shell, in modo da usare sempre la versione dell'ambiente virtuale attivo.

---

## Riferimento per l'utilizzo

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

### Riferimento degli argomenti

**`flash_all.py`**

| Argomento | Predefinito | Descrizione |
|----------|---------|-------------|
| `--recovery` | — | Modalità: flasha bootloader + partizioni + factory |
| `--full` | — | Modalità: flasha tutto, incluso il firmware |
| `--fw FILE` / `--firmware FILE` | — | Modalità: flasha il firmware solo su `app0` |
| `--fw-file FILE` | — | Percorso del binario del firmware (complementare a `--full`) |
| `--port` / `-p` | rilevamento automatico | Porta seriale |
| `--baud` | `460800` | Velocità in baud |

**`flash_factory.py`**

| Argomento | Predefinito | Descrizione |
|----------|---------|-------------|
| `--port` / `-p` | rilevamento automatico | Porta seriale |
| `--bin` / `-b` | `installer/factory.bin` | Percorso del binario factory |
| `--baud` | `460800` | Velocità in baud |
| `--offset` / `-o` | rilevamento automatico da CSV | Offset di flash per la partizione factory |

---

## Flusso di provisioning completo

Il diagramma di sequenza seguente mostra come gli strumenti di flash si inseriscono nella sequenza di provisioning completa per una nuova scheda:

```mermaid
sequenceDiagram
    participant PC as PC di sviluppo
    participant TOOL as flash_all.py
    participant ESP as Dispositivo ESP32-S3
    participant FLASH as Memoria flash SPI

    Note over PC: La pipeline di build produce:<br/>bootloader.bin, partitions.bin,<br/>factory.bin → installer/

    PC->>TOOL: python flash_all.py --recovery

    TOOL->>TOOL: find_esp32_port() - rilevamento automatico
    TOOL->>TOOL: find_factory_offset() - analisi del CSV
    TOOL->>TOOL: check_file() × 3 - validazione dei binari

    TOOL->>ESP: esptool --before default_reset (immissione in modalità di download)
    TOOL->>FLASH: scrittura 0x1000 ← bootloader.bin
    TOOL->>FLASH: scrittura 0xC000 ← partitions.bin
    TOOL->>FLASH: scrittura 0x7A0000 ← factory.bin
    TOOL->>ESP: --after hard_reset (avvio nell'app di fabbrica)

    ESP->>ESP: Boot → si avvia l'app di recupero di fabbrica
    Note over ESP: Menu a schermo disponibile:<br/>aggiornamento SD, selezione del boot OTA

    Note over PC: Più avanti: distribuire il firmware principale
    PC->>TOOL: python flash_all.py --fw firmware.bin
    TOOL->>FLASH: scrittura 0x20000 ← firmware.bin
    TOOL->>ESP: hard_reset → avvia il firmware principale
```

## Pattern comune tra le schede

Questo modulo segue uno schema identico utilizzato su tutte le schede del progetto. La stessa struttura a due script (`flash_all.py` + `flash_factory.py`) compare in:

- [`factory_tools.md`](factory_tools.md) — copre `esp32_2432s028r`, `esp32_3248s035c/r`, `esp32s3_4827s043c`, `esp32s3_8048s043c/050c/070c`, `esp32s3_8048_touch_lcd_7`
- [`pibot_pendant_v1_0_factory_app.md`](pibot_pendant_v1_0_factory_app.md) — variante PiBot Pendant V1.0
- [`esp32s3_bzm_tft35_gt911_factory_app_flash_tools.md`](esp32s3_bzm_tft35_gt911_factory_app_flash_tools.md) — variante BZM TFT35 GT911

Le differenze specifiche della scheda sono limitate alla disposizione delle partizioni (CSV) e al conseguente offset della partizione factory; il logico degli script è altrimenti identico su tutte le schede. Eventuali correzioni o miglioramenti al pattern dello strumento di flash devono essere applicati in modo coerente su tutte le schede.

---

## Vedi anche

| Documento | Relazione |
|----------|-------------|
| [`esp32s3_zx3d50ce02s_usrc_4832_factory_app.md`](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md) | Modulo principale — panoramica completa dell'app factory |
| [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery.md`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery.md) | Il binario dell'app factory che questi script installano |
| [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md) | Driver del display ST7796 i80 utilizzato all'interno dell'app factory |
| [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_input.md`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_input.md) | Input di pulsanti, encoder e touch utilizzati all'interno dell'app factory |
| [`esp32s3_zx3d50ce02s_usrc_4832_bsp.md`](esp32s3_zx3d50ce02s_usrc_4832_bsp.md) | Pacchetto di supporto della scheda — definizioni dei pin hardware e integrazione LVGL |
| [`factory_tools.md`](factory_tools.md) | Stesso pattern dello strumento di flash applicato a tutte le altre schede del progetto |
