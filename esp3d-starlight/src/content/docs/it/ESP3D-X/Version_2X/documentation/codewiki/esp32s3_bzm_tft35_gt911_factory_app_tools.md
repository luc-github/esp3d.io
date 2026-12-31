---
title: "esp32s3_bzm_tft35_gt911_factory_app_tools"
---

# esp32s3_bzm_tft35_gt911_factory_app_tools

Utilità Python lato host per l'applicazione factory di **ESP32-S3 BZM TFT 3.5″ GT911**. Questi quattro script coprono l'intero flusso di lavoro factory: flashare il firmware sul dispositivo, generare i font bitmap per il display factory e convertire in immagini standard, su un PC, gli snapshot dello schermo presi dal dispositivo.

Tutti gli script vengono eseguiti su una workstation di sviluppo (Linux, macOS o Windows) e richiedono **Python 3** con i pacchetti elencati in ciascuna sezione seguente.

---

## Panoramica

| Script | Scopo | Dipendenza principale |
|---|---|---|
| `flash_all.py` | Controller di flash multi-modalità (recovery / completa / solo firmware) | `esptool`, `pyserial` |
| `flash_factory.py` | Flasha solo la partizione factory | `esptool`, `pyserial` |
| `generate_font/generate_font.py` | Genera sorgenti C di font bitmap da un file TTF | `Pillow` |
| `raw2png/snap2png.py` | Converte i file snapshot RGB565 del dispositivo in PNG | `Pillow` |

Questi script sono adattamenti specifici della scheda del pattern comune degli strumenti factory condiviso da tutte le schede in questo repository. Per gli strumenti corrispondenti sulle altre schede, consulta [`pibot_pendant_v1_0_factory_app_tools.md`](pibot_pendant_v1_0_factory_app_tools.md) e [`esp32s3_8048s070c_factory_app_tools.md`](esp32s3_8048s070c_factory_app_tools.md).

---

## Posizione del modulo

```
boards/esp32s3_bzm_tft35_gt911/Factory/tools/
├── flash_all.py
├── flash_factory.py
├── generate_font/
│   └── generate_font.py
└── raw2png/
    └── snap2png.py
```

---

## Architettura

### Posizione nell'ecosistema factory

```mermaid
graph TD
    subgraph "Host (postazione di sviluppo)"
        FA[flash_all.py]
        FF[flash_factory.py]
        GF[generate_font.py]
        S2P[snap2png.py]
    end

    subgraph "esp32s3_bzm_tft35_gt911_factory_app"
        MAIN[factory_app_main]
        DISP[factory_app_display\ngfx.c / st7796.c]
        INPUT[factory_app_input]
        STORE[factory_app_storage\nsdcard.c]
    end

    subgraph "ESP32-S3 flash (8 MB)"
        BL[bootloader\n0x1000]
        PT[tabella partizioni\n0xC000]
        OTA[otadata\n0x10000]
        APP0[firmware app0\n0x20000]
        FAPP[partizione factory\n0x7A0000]
        FS[filesystem flash\n0x660000]
    end

    FA -- "esptool write_flash" --> BL
    FA -- "esptool write_flash" --> PT
    FA -- "esptool write_flash" --> FAPP
    FA -- "esptool write_flash" --> APP0

    FF -- "esptool write_flash" --> FAPP

    GF -- "generates C source\nfontWxH.c / fontWxH.h" --> DISP

    DISP -- "saves snap*.raw\nto SD card" --> STORE
    STORE -- "snap*.raw files\ncopied to PC" --> S2P
    S2P -- "esporta PNG" --> HOST_PNG[(Immagini PNG)]
```

### Relazioni tra i componenti

```mermaid
graph LR
    subgraph "Tools module (questo modulo)"
        FA[flash_all.py]
        FF[flash_factory.py]
        GF[generate_font.py]
        S2P[snap2png.py]
    end

    subgraph "Moduli correlati"
        DISP[esp32s3_bzm_tft35_gt911\nfactory_app_display]
        STORE[esp32s3_bzm_tft35_gt911\nfactory_app_storage]
    end

    subgraph "Parent"
        PARENT[esp32s3_bzm_tft35_gt911\nfactory_app]
    end

    PARENT --> FA
    PARENT --> FF
    PARENT --> GF
    PARENT --> S2P

    GF -- "genera i sorgenti per" --> DISP
    S2P -- "decodifica l'output di" --> DISP
    S2P -- "legge i file da" --> STORE
```

---

## Riferimento della mappa del flash

Tutti gli offset del flash sono fissi e devono corrispondere al CSV della tabella delle partizioni fornito con la scheda. Gli script analizzano il CSV automaticamente per determinare l'offset della partizione factory.

```
0x00001000  bootloader.bin          (44 KB reserved)
0x0000C000  partitions.bin          (partition table)
0x00010000  otadata                 (OTA state, 8 KB)
0x00020000  app0  ← main firmware
0x00660000  flashfs / LittleFS
0x007A0000  factory  ← recovery app  (default, CSV-derived)
```

> L'offset factory **non è codificato direttamente** negli script. `find_factory_offset()` esamina qualsiasi file `partitions*.csv` raggiungibile dalla directory di lavoro ed estrae l'offset dalla riga `factory`. La costante `0x7A0000` è un ripiego valido solo per layout da 8 MB.

---

## Script

### `flash_all.py` — controller di flash multi-modalità

Avvolge `esptool` per supportare tre modalità di flash mutuamente esclusive da un unico punto di ingresso.

#### Modalità di flash

```mermaid
flowchart TD
    START([python flash_all.py]) --> PARSE[Analizza argomenti]
    PARSE --> PORT{Port\nspecified?}
    PORT -- No --> DETECT[find_esp32_port\nauto-detect via pyserial]
    PORT -- Sì --> OFFSET
    DETECT --> OFFSET[find_factory_offset\nparse partitions*.csv]
    OFFSET --> MODE{Modalità?}

    MODE -- "--recovery" --> REC["Files:\n bootloader @ 0x1000\n partitions @ 0xC000\n factory @ CSV offset"]
    MODE -- "--full" --> FULL["Files:\n bootloader @ 0x1000\n partitions @ 0xC000\n factory @ CSV offset\n firmware @ 0x20000"]
    MODE -- "--fw FILE" --> FW["Files:\n firmware @ 0x20000"]

    REC --> CHECK[check_file: verify all\nbinaries exist]
    FULL --> CHECK
    FW --> CHECK

    CHECK -- OK --> FLASH["flash(port, baud, files)\nesptool write_flash"]
    CHECK -- FAIL --> EXIT1([sys.exit 1])
    FLASH -- success --> EXIT0([sys.exit 0])
    FLASH -- fail --> EXIT2([sys.exit 1])
```

#### Funzioni principali

| Funzione | Firma | Descrizione |
|---|---|---|
| `main` | `() → None` | Analisi degli argomenti e orchestrazione di primo livello |
| `find_esp32_port` | `() → str\|None` | Scorre `serial.tools.list_ports`; confronta i pattern di parola chiave CP210x, CH340, FTDI |
| `find_factory_offset` | `() → str` | Analizza `partitions*.csv` per il sottotipo `factory`; restituisce la stringa dell'offset esadecimale o `"0x7A0000"` |
| `check_file` | `(path, name) → bool` | Verifica che un binario esista e ne stampa le dimensioni |
| `flash` | `(port, baud, files) → bool` | Assembla ed esegue il processo `esptool` |

#### Utilizzo

```bash
# First-time board setup — flashes bootloader + partition table + factory app
python flash_all.py --recovery

# Full production flash — all partitions plus the main firmware
python flash_all.py --full --fw-file build/firmware.bin

# Development iteration — firmware only (fastest)
python flash_all.py --fw build/firmware.bin

# Explicit port
python flash_all.py --recovery --port /dev/ttyUSB0
python flash_all.py --recovery --port COM3
```

#### Argomenti

| Argomento | Predefinito | Descrizione |
|---|---|---|
| `--port / -p` | rilevamento automatico | Porta seriale |
| `--baud` | `460800` | Velocità baud per il flash |
| `--recovery` | — | Modalità: bootloader + partizioni + factory |
| `--full` | — | Modalità: tutto (richiede `--fw-file`) |
| `--fw FILE` | — | Modalità: solo firmware in `APP0_OFFSET` |
| `--fw-file FILE` | — | Percorso del binario del firmware (usato con `--full`) |

---

### `flash_factory.py` — flash della partizione factory

Script mirato a uno scopo unico: flasha un binario nella partizione factory. Utile quando si itera sull'applicazione factory senza disturbare il firmware principale o il bootloader.

#### Flusso dei dati

```mermaid
flowchart TD
    START([python flash_factory.py]) --> PORT{--port\nspecificato?}
    PORT -- No --> DETECT[find_esp32_port]
    PORT -- Sì --> OFFSET
    DETECT --> OFFSET{--offset\nspecificato?}
    OFFSET -- No --> CSV[find_factory_offset\nanalizza partitions*.csv]
    OFFSET -- Sì --> FLASH
    CSV -- trovato --> FLASH["subprocess: esptool\nwrite_flash offset binario"]
    CSV -- non trovato --> ERR([sys.exit 1\nsuggerimento: usa --offset])
    FLASH -- successo --> DONE([Completato])
    FLASH -- errore --> SYSEXIT([sys.exit returncode])
```

#### Funzioni principali

| Funzione | Firma | Descrizione |
|---|---|---|
| `main` | `() → None` | Punto di ingresso completo dello script |
| `find_factory_offset` | `() → str\|None` | Cerca la riga `factory` in `PARTITION_CSV_PATTERNS`; restituisce `None` in caso di errore (a differenza di `flash_all.py` che restituisce un valore predefinito) |
| `find_esp32_port` | `() → str\|None` | Stesso rilevamento di parole chiave USB-UART di `flash_all.py` |

#### Utilizzo

```bash
# Auto-detect everything
python flash_factory.py

# Specify port
python flash_factory.py --port /dev/ttyUSB0

# Custom binary and offset
python flash_factory.py --bin custom_factory.bin --offset 0x7A0000

# Full explicit invocation
python flash_factory.py --port COM4 --baud 921600 --bin installer/factory.bin --offset 0x7A0000
```

#### Argomenti

| Argomento | Predefinito | Descrizione |
|---|---|---|
| `--port / -p` | rilevamento automatico | Porta seriale |
| `--bin / -b` | `installer/factory.bin` | Percorso del binario factory |
| `--baud` | `460800` | Velocità baud per il flash |
| `--offset / -o` | derivato dal CSV | Sostituzione dell'indirizzo di flash |

---

### `generate_font/generate_font.py` — generatore di font bitmap

Converte un font TrueType in una coppia di file sorgente C (`fontWxH.c` + `fontWxH.h`) che possono essere compilati direttamente nel firmware factory. Il sottosistema di visualizzazione factory (vedi [`esp32s3_bzm_tft35_gt911_factory_app_display.md`](esp32s3_bzm_tft35_gt911_factory_app_display.md)) usa questi array C tramite `gfx_draw_char` / `gfx_draw_string`.

#### Set di caratteri

| Parametro | Valore |
|---|---|
| Primo carattere | `0x20` (spazio) |
| Ultimo carattere | `0x7E` (`~`) |
| Caratteri totali | 95 caratteri ASCII stampabili |
| Formato pixel | 1 bit per pixel, MSB = più a sinistra |

#### Pipeline di rendering

```mermaid
flowchart TD
    INPUT["Input: dimensione cella di destinazione WxH\nOpzionale: percorso del font TTF"] --> FINDFT

    FINDFT{Font\nspecificato?} -- No --> SEARCH[find_monospace_font\nricerca del font di sistema]
    FINDFT -- Sì --> VALIDATE[Convalida percorso font]
    SEARCH -- trovato --> SIZE
    VALIDATE --> SIZE[find_best_font_size\nricerca binaria della dimensione in pt\nper adattare la cella WxH]

    SIZE --> METRICS[Calcola l'intervallo\nglobale ascendente/discendente\nsu tutti i 95 caratteri]

    METRICS --> RENDER["Ciclo render_font\nPer ogni carattere 0x20-0x7E:\n  - Nuova immagine in modalità L WxH\n  - Centra orizzontalmente\n  - Allinea verticalmente per baseline\n  - Soglia pixel > 127\n  - Impacchetta in byte MSB-first"]

    RENDER --> GLYPH["glyphs[]\nbytes_per_row = ceil(W/8)\nbytes_per_glyph = bytes_per_row x H"]

    GLYPH --> GEN[generate_c_files]

    GEN --> HDR["fontWxH.h\n- FONT_WIDTH / FONT_HEIGHT\n- FONT_BYTES_PER_ROW\n- get_glyph(char) declaration"]

    GEN --> SRC["fontWxH.c\n- static font_data[95][bytes_per_glyph]\n- get_glyph(char) implementation"]
```

#### Struttura del file di output

**Intestazione (`fontWxH.h`)**

```c
#pragma once
#include <stdint.h>

#define FONT_WIDTH          8
#define FONT_HEIGHT        16
#define FONT_BYTES_PER_ROW  1

const uint8_t *font8x16_get_glyph(char c);
```

**Sorgente (`fontWxH.c`)**

```c
static const uint8_t font_data[][16] = {
    { 0x00, ... },  /* 0x20 ' ' */
    { 0x00, ... },  /* 0x21 '!' */
    /* ... 95 entries total ... */
};

const uint8_t *font8x16_get_glyph(char c) {
    if (c < 0x20 || c > 0x7E) return font_data[0];
    return font_data[c - 0x20];
}
```

#### Funzioni principali

| Funzione | Firma | Descrizione |
|---|---|---|
| `main` | `() → None` | Analisi della CLI, convalida, orchestrazione |
| `find_monospace_font` | `() → str\|None` | Cerca nei percorsi di font di sistema noti (Linux / macOS / Windows) |
| `find_best_font_size` | `(font_path, w, h) → int` | Itera le misure in punti 6–(h+10), restituisce la più grande che contiene il glifo `M` all'interno della cella di destinazione |
| `render_font` | `(font_path, w, h) → list[list[int]]` | Genera tutti i 95 caratteri; restituisce una lista di array di byte |
| `generate_c_files` | `(glyphs, w, h, output_dir) → None` | Scrive i file `.h` e `.c` in `output_dir` |

#### Utilizzo

```bash
# Minimum: 8x16 font, output to current directory, auto-detect system font
python generate_font.py 8x16

# Specify output directory
python generate_font.py 8x16 ./main

# Use a specific TTF (recommended for CP437/DOS aesthetic)
python generate_font.py 8x16 ./main --font "Perfect DOS VGA 437.ttf"

# Smaller font for compact UI areas
python generate_font.py 6x12 ./main

# Larger font
python generate_font.py 10x20 ./main --font /path/to/CustomMono.ttf
```

#### Vincoli delle dimensioni della cella

| Dimensione | Min | Max |
|---|---|---|
| Larghezza | 4 px | 32 px |
| Altezza | 6 px | 64 px |

#### Stima della memoria flash

Per la cella comune `8x16`:
- `bytes_per_row` = ⌈8/8⌉ = 1
- `bytes_per_glyph` = 1 × 16 = 16 byte
- Totale per 95 caratteri = **1 520 byte** (~1,5 KB)

---

### `raw2png/snap2png.py` — convertitore di snapshot RGB565

Decodifica i file snapshot salvati dal sottosistema `gfx_snapshot_begin` / `gfx_snapshot_end` / `snap_write` dell'applicazione di fabbrica (vedi [`esp32s3_bzm_tft35_gt911_factory_app_display.md`](esp32s3_bzm_tft35_gt911_factory_app_display.md)) e li converte in immagini PNG standard sull'host.

#### Formato del file

```
Offset  Size   Content
------  ----   -----------------------------------------------
0       4 B    Image width  (uint32_t, little-endian)
4       4 B    Image height (uint32_t, little-endian)
8       W×H×2  Raw RGB565 pixels, row-major, no padding
```

#### Conversione RGB565 → RGB888

Ogni parola a 16 bit è suddivisa come segue:

```
Bit 15..11  → Red   (5 bits) → scale to 8 bits: (r << 3) | (r >> 2)
Bit 10..5   → Green (6 bits) → scale to 8 bits: (g << 2) | (g >> 4)
Bit 4..0    → Blue  (5 bits) → scale to 8 bits: (b << 3) | (b >> 2)
```

#### Pipeline di conversione

```mermaid
flowchart TD
    RAW["snap*.raw\n(on SD card / copied to PC)"] --> OPEN[Apri file]
    OPEN --> HDR["Read header:\nwidth  = uint32 LE\nheight = uint32 LE"]
    HDR --> DATA["Read width x height x 2 bytes\nRaw RGB565 pixel data"]
    DATA --> WARN{Actual size\n== expected?}
    WARN -- No --> WARNMSG[Print warning\ncontinue]
    WARN -- Sì --> CONV
    WARNMSG --> CONV

    CONV["Pixel loop x,y:\noffset = y x W + x x 2\npixel  = uint16 LE\nrgb565_to_rgb888 pixel"]
    CONV --> IMG[Pillow Image RGB\nW x H]
    IMG --> SAVE["img.save output_path\n.png format"]
    SAVE --> DONE([Fine])
```

#### Funzioni principali

| Funzione | Firma | Descrizione |
|---|---|---|
| `main` | `() → None` | Analisi degli argomenti CLI; scorre i file di input |
| `convert_raw_to_png` | `(raw_path, output_path=None) → None` | Legge l'header, decodifica i pixel, salva il PNG |
| `rgb565_to_rgb888` | `(pixel: int) → tuple[int,int,int]` | Converte un valore RGB565 a 16 bit in una terna R/G/B a 8 bit |

#### Utilizzo

```bash
# Single file (output name derived automatically: snap000.raw → snap000.png)
python snap2png.py snap000.raw

# Wildcard batch conversion
python snap2png.py snap*.raw

# Custom output filename (single file only)
python snap2png.py snap000.raw -o screenshot.png
```

---

## Matrice delle dipendenze

| Script | stdlib Python | Terze parti |
|---|---|---|
| `flash_all.py` | `argparse`, `glob`, `os`, `sys`, `subprocess` | `pyserial` (`serial.tools.list_ports`), `esptool` (subprocess) |
| `flash_factory.py` | `argparse`, `csv`, `glob`, `os`, `sys`, `subprocess` | `pyserial`, `esptool` |
| `generate_font.py` | `sys`, `os`, `pathlib` | `Pillow` (`PIL.Image`, `PIL.ImageDraw`, `PIL.ImageFont`) |
| `snap2png.py` | `argparse`, `struct`, `sys`, `pathlib` | `Pillow` (`PIL.Image`) |

Installa tutto in una volta:

```bash
pip install esptool pyserial Pillow
```

---

## Flusso di lavoro tipico di fabbrica

```mermaid
sequenceDiagram
    participant DEV as Sviluppatore (host)
    participant TOOL as tools/
    participant BOARD as Scheda ESP32-S3

    Note over DEV, BOARD: Passo 1 - Configurazione iniziale della scheda
    DEV->>TOOL: python flash_all.py --recovery
    TOOL->>BOARD: esptool: bootloader + partizioni + factory.bin
    BOARD-->>DEV: Flash OK

    Note over DEV, BOARD: Passo 2 - Compilazione e flash del firmware principale
    DEV->>TOOL: python flash_all.py --fw build/firmware.bin
    TOOL->>BOARD: esptool: firmware @ 0x20000
    BOARD-->>DEV: Flash OK

    Note over DEV, BOARD: Passo 3 - Itera solo l'app factory
    DEV->>TOOL: python flash_factory.py
    TOOL->>BOARD: esptool: factory.bin @ offset CSV
    BOARD-->>DEV: Flash OK

    Note over DEV, BOARD: Passo 4 - Cattura e ispezione dell'istantanea del display
    BOARD->>BOARD: gfx_snapshot_begin / snap_write salva snap000.raw sulla scheda SD
    DEV->>TOOL: python snap2png.py snap000.raw
    TOOL-->>DEV: snap000.png (immagine PNG)

    Note over DEV, BOARD: Passo 5 - Rigenera il font del display
    DEV->>TOOL: python generate_font.py 8x16 ./main
    TOOL-->>DEV: font8x16.c / font8x16.h
    DEV->>DEV: Ricompila il firmware
```

---

## Logica di rilevamento automatico della porta

Entrambi gli script di flash utilizzano la stessa euristica di rilevamento:

```mermaid
flowchart TD
    LIST[List all serial ports\nserial.tools.list_ports.comports] --> ITER
    ITER[Itera le porte] --> KW{description or manufacturer\ncontains CP210x / CH340 / CH910 /\nFTDI / USB Serial?}
    KW -- Sì --> RETURN[Restituisci questa porta]
    KW -- No --> NEXT{Altre porte?}
    NEXT -- Sì --> ITER
    NEXT -- No --> FALLBACK[Return first port\nin list if any]
    FALLBACK --> NONE{C'è qualche porta?}
    NONE -- No --> NULL[Return None\nerror: use --port]
```

---

## Moduli correlati

| Modulo | Relazione |
|---|---|
| [`esp32s3_bzm_tft35_gt911_factory_app.md`](esp32s3_bzm_tft35_gt911_factory_app.md) | Applicazione factory principale |
| [`esp32s3_bzm_tft35_gt911_factory_app_display.md`](esp32s3_bzm_tft35_gt911_factory_app_display.md) | Utilizza i sorgenti C dei font; produce i file snapshot `.raw` |
| [`esp32s3_bzm_tft35_gt911_factory_app_storage.md`](esp32s3_bzm_tft35_gt911_factory_app_storage.md) | Montaggio/smontaggio della scheda SD usato dalla cattura degli snapshot |
| [`esp32s3_bzm_tft35_gt911_bsp.md`](esp32s3_bzm_tft35_gt911_bsp.md) | Pacchetto di supporto della scheda BSP per il firmware di produzione |
| [`esp32s3_bzm_tft35_gt911_build_scripts.md`](esp32s3_bzm_tft35_gt911_build_scripts.md) | Script delle varianti di build (separati dagli strumenti di flash) |
| [`pibot_pendant_v1_0_factory_app_tools.md`](pibot_pendant_v1_0_factory_app_tools.md) | Strumenti equivalenti per la scheda PiBot Pendant v1.0 |
| [`esp32s3_8048s070c_factory_app_tools.md`](esp32s3_8048s070c_factory_app_tools.md) | Strumenti equivalenti per la scheda 7″ 800×480 |
