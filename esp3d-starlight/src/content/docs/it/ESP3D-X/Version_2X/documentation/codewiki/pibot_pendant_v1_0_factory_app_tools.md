---
title: "pibot_pendant_v1_0_factory_app_tools"
---

# pibot_pendant_v1_0_factory_app_tools

## Introduzione

Il modulo `pibot_pendant_v1_0_factory_app_tools` è una raccolta di **utilità Python lato host** che supportano la programmazione, il test e il flusso di lavoro di sviluppo in fabbrica della **PiBot CNC Pendant v1.0**. Questi strumenti vengono eseguiti su un PC di sviluppo, non sul target ESP32 stesso.

Il modulo contiene quattro script indipendenti situati in `boards/pibot_pendant_v1_0/Factory/tools/`:

| Script | Scopo |
|---|---|
| `flash_all.py` | Flash multi-modalità: recovery, completo o solo firmware |
| `flash_factory.py` | Flash mirato della partizione di fabbrica |
| `generate_font/generate_font.py` | Genera i file C/H del font bitmap per il display dell'app di fabbrica |
| `raw2png/snap2png.py` | Converte gli snapshot RGB565 grezzi del display in immagini PNG |

Questi strumenti sono il complemento operativo dell'applicazione di fabbrica incorporata documentata in [pibot_pendant_v1_0_factory_app_main.md](pibot_pendant_v1_0_factory_app_main.md). Set di strumenti simili esistono per altre schede supportate (vedi i moduli fratelli `esp32s3_8048s070c_factory_app`, `esp32s3_bzm_tft35_gt911_factory_app`, ecc.).

---

## Posizione del modulo nell'app di fabbrica

```mermaid
graph TD
    subgraph pibot_pendant_v1_0_factory_app["pibot_pendant_v1_0_factory_app (principale)"]
        MAIN["pibot_pendant_v1_0_factory_app_main\n(main.c - menu, OTA, aggiornamento SD)"]
        DISPLAY["pibot_pendant_v1_0_factory_app_display\n(gfx.c, ili9341.c)"]
        INPUT["pibot_pendant_v1_0_factory_app_input\n(buttons.c, encoder.c, touch.c, buzzer.c)"]
        STORAGE["pibot_pendant_v1_0_factory_app_storage\n(sdcard.c)"]
        TOOLS["pibot_pendant_v1_0_factory_app_tools\n(strumenti Python lato host)"]
    end

    TOOLS -->|"flasha"| TARGET["ESP32 Target\n(PiBot Pendant v1.0)"]
    TOOLS -->|"genera i font per"| DISPLAY
    TOOLS -->|"decodifica le istantanee da"| DISPLAY

    style TOOLS fill:#e8f5e9,stroke:#388e3c
```

Il modulo tools è **disaccoppiato dal codice embedded a runtime**: opera solo in fase di build e durante i flussi di lavoro di fabbrica/sviluppo sulla macchina host.

---

## Panoramica dell'architettura

```mermaid
graph LR
    subgraph Host["Host PC (Python 3)"]
        FA["flash_all.py\n─────────────\nrecovery / full / firmware"]
        FF["flash_factory.py\n─────────────\nsolo partizione factory"]
        GF["generate_font.py\n─────────────\ngeneratore di font bitmap"]
        S2P["snap2png.py\n─────────────\nconvertitore RGB565 → PNG"]
    end

    subgraph Deps["Dipendenze Python"]
        ESPTool["esptool\n(pip install esptool)"]
        Pillow["Pillow / PIL\n(pip install pillow)"]
        PySerial["pyserial\n(serial.tools.list_ports)"]
    end

    subgraph Artifacts["Artefatti / input della build"]
        CSV["partitions*.csv"]
        BOOT["installer/bootloader.bin"]
        PART["installer/partitions.bin"]
        FACT["installer/factory.bin"]
        FW["firmware.bin (app0)"]
        TTF["*.ttf (font di sistema o personalizzato)"]
        RAW["File istantanee .raw (dalla scheda SD)"]
    end

    subgraph Outputs["Output generati"]
        PNG["File di immagini .png"]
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

## Strumento 1: `flash_all.py` — Script di flash multi-modalità

### Scopo

Fornisce un unico punto di ingresso per tutti gli scenari di flash durante la configurazione di fabbrica e lo sviluppo del firmware. Incapsula `esptool` con una logica sensibile alla modalità, il rilevamento automatico della porta e la risoluzione degli offset in base alla tabella delle partizioni.

### Modalità operative

```mermaid
flowchart TD
    Start([Avvio]) --> ParseArgs["Analizza argomenti"]
    ParseArgs --> ModeCheck{Modalità?}

    ModeCheck -->|"--recovery"| Recovery["Flash:\n• bootloader @ 0x1000\n• partitions @ 0xC000\n• factory @ auto-offset"]
    ModeCheck -->|"--full --fw-file fw.bin"| Full["Flash:\n• bootloader @ 0x1000\n• partitions @ 0xC000\n• factory @ auto-offset\n• firmware @ 0x20000"]
    ModeCheck -->|"--fw fw.bin"| FwOnly["Flash:\n• firmware @ 0x20000 only"]

    Recovery --> PortDetect["Rileva automaticamente o usa --port"]
    Full --> PortDetect
    FwOnly --> PortDetect

    PortDetect --> FileCheck["Verifica che tutti i file esistano"]
    FileCheck --> FlashCmd["esptool write_flash"]
    FlashCmd --> Done([Fatto])

    style Recovery fill:#fff3e0
    style Full fill:#e3f2fd
    style FwOnly fill:#f3e5f5
```

### Mappa degli indirizzi di flash

| Regione | Offset | File |
|---|---|---|
| Bootloader | `0x1000` | `installer/bootloader.bin` |
| Tabella delle partizioni | `0xC000` | `installer/partitions.bin` |
| Dati OTA | `0x10000` | _(non flashato direttamente da questo strumento)_ |
| app0 (firmware principale) | `0x20000` | `fw.bin` fornito dall'utente |
| App di fabbrica | rilevata automaticamente | `installer/factory.bin` (tipicamente `0x780000` per il layout da 8 MB dalla a14) |

> L'offset della partizione di fabbrica **non è hardcoded**. `find_factory_offset()` legge il primo `partitions*.csv` corrispondente nell'albero del progetto ed estrae l'offset dalla riga in cui la colonna del sottotipo è uguale a `factory`. Il fallback predefinito è `0x780000` (layout da 8 MB; gli script usavano `0x7A0000` prima della a14). I commenti di riferimento in `flash_all.py` indicano `FLASHFS_OFFSET` 0x660000 (8 MB) / 0x2E0000 (4 MB) e `FACTORY_OFFSET` 0x780000 (8 MB).

### Logica di rilevamento automatico della porta

`find_esp32_port()` scorre `serial.tools.list_ports.comports()` e confronta le stringhe di descrizione con le parole chiave note dei chip USB-UART: `CP210`, `CH340`, `CH910`, `FTDI`, `USB Serial`, `USB-SERIAL`. Se nessuna parola chiave corrisponde, usa come fallback la prima porta disponibile.

### Esempi di utilizzo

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

### Funzioni principali

| Funzione | Descrizione |
|---|---|
| `main()` | Analisi degli argomenti, smistamento della modalità, convalida dei file, chiama `flash()` |
| `find_factory_offset()` | Analizza `partitions*.csv` per individuare l'offset della partizione factory |
| `find_esp32_port()` | Rileva automaticamente la porta seriale USB dell'ESP32 |
| `check_file(path, name)` | Verifica che un file binario richiesto esista e ne stampa le dimensioni |
| `flash(port, baud, files)` | Costruisce ed esegue il comando `esptool write_flash` tramite subprocess |

---

## Strumento 2: `flash_factory.py` — Flash della partizione factory

### Scopo

Una variante dedicata a un singolo compito di `flash_all.py` che flasha **solo la partizione factory/recovery**. Utile quando il bootloader e la tabella delle partizioni sono già presenti e solo il firmware factory deve essere aggiornato (ad esempio, dopo un aggiornamento dell'app factory senza modificare la disposizione delle partizioni).

### Flusso

```mermaid
flowchart TD
    Start([Inizio]) --> ParseArgs["Analizza --port, --bin, --offset, --baud"]
    ParseArgs --> BinCheck{"installer/factory.bin\nesiste?"}
    BinCheck -->|No| Err1(["Uscita: file non trovato"])
    BinCheck -->|Sì| OffsetCheck{"--offset\nspecificato?"}
    OffsetCheck -->|Sì| UseManual["Usa offset manuale"]
    OffsetCheck -->|No| FindCSV["find_factory_offset()\ncerca in partitions*.csv"]
    FindCSV --> Found{"Trovato?"}
    Found -->|No| Err2(["Uscita: impossibile determinare l'offset\nSuggerimento: usa --offset"])
    Found -->|Sì| UseAuto["Usa l'offset dal CSV"]
    UseManual --> PortDetect["find_esp32_port() se --port non è indicato"]
    UseAuto --> PortDetect
    PortDetect --> Flash["esptool write_flash\n<offset> factory.bin"]
    Flash --> Done([Completato])
```

### Pattern di ricerca CSV

`flash_factory.py` cerca il CSV delle partizioni in un insieme più ampio di pattern rispetto a `flash_all.py`:

```python
PARTITION_CSV_PATTERNS = [
    "partitions*.csv",
    "boards/*/partitions*.csv",
    "boards/*/*/partitions*.csv",
]
```

### Esempi di utilizzo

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

### Funzioni principali

| Funzione | Descrizione |
|---|---|
| `main()` | Punto di ingresso: risolve offset e porta, chiama il processo `esptool` |
| `find_factory_offset()` | Cerca in `PARTITION_CSV_PATTERNS` la riga del sottotipo factory |
| `find_esp32_port()` | Rilevamento automatico del chip USB-UART (stessa logica di `flash_all.py`) |

---

## Tool 3: `generate_font/generate_font.py` — Generatore di font bitmap

### Scopo

Genera **file sorgente e header C** contenenti un font bitmap rasterizzato da usare nel renderer software del framebuffer dell'app factory (`gfx.c` / `ili9341.c` — vedi [pibot_pendant_v1_0_factory_app_display.md](pibot_pendant_v1_0_factory_app_display.md)). L'app factory non usa LVGL: gestisce direttamente il display ILI9341 con un renderer di pixel personalizzato che consuma questi glifi bitmap.

### Formato dei dati del font

Ogni carattere occupa una cella fissa di `W × H` pixel, con **1 bit per pixel, MSB = pixel più a sinistra**. I dati dei glifi sono memorizzati in ordine row-major:

```
bytes_per_row   = ceil(W / 8)
bytes_per_glyph = bytes_per_row × H
```

Copertura: intervallo ASCII stampabile da `0x20` (spazio) a `0x7E` (tilde) — 95 caratteri in totale.

### Pipeline di generazione

```mermaid
flowchart LR
    TTF["File font TTF\n(di sistema o --font)"] --> FindSize["find_best_font_size()\npt più grande che rientra in W×H"]
    FindSize --> Render["render_font()\nPillow ImageDraw per glifo\nASCII 0x20-0x7E"]
    Render --> Align["Allineamento verticale globale:\ncentra tutti i glifi nella cella\nusando la scansione del bounding-box"]
    Align --> Threshold["Soglia: pixel > 127 → bit 1"]
    Threshold --> Pack["Impacchetta righe MSB-first\n1 bit / pixel → byte"]
    Pack --> GenC["generate_c_files()\nScrive fontWxH.c\nScrive fontWxH.h"]

    subgraph Output["File di output"]
        HC["fontWxH.h\n──────────────\n#define FONT_WIDTH W\n#define FONT_HEIGHT H\n#define FONT_BYTES_PER_ROW\nconst uint8_t *fontWxH_get_glyph(char c)"]
        CC["fontWxH.c\n──────────────\nstatic const uint8_t font_data[][B]\nimplementazione di fontWxH_get_glyph()"]
    end

    GenC --> HC
    GenC --> CC
```

### Strategia di allineamento verticale

Invece di usare costanti di baseline codificate direttamente, il tool analizza tutti i 95 glifi per determinare il bounding box globale, quindi centra l'intero insieme di glifi verticalmente all'interno della cella di destinazione:

```
max_top    = min(bbox.top)    across all glyphs   (most negative y)
max_bottom = max(bbox.bottom) across all glyphs
total_height = max_bottom - max_top
y_offset = max(0, (target_h - total_height) / 2) - max_top
```

Questo produce baseline coerenti tra file TTF e dimensioni di punto diversi.

### API generata

```c
// fontWxH.h
#define FONT_WIDTH         W
#define FONT_HEIGHT        H
#define FONT_BYTES_PER_ROW ceil(W/8)

// Returns pointer to (FONT_BYTES_PER_ROW × FONT_HEIGHT) bytes of glyph bitmap.
// Characters outside [0x20, 0x7E] map to the space glyph (font_data[0]).
const uint8_t *fontWxH_get_glyph(char c);
```

### Priorità di ricerca del font

```mermaid
flowchart TD
    CLI{"--font path.ttf\nspecificato?"}
    CLI -->|Sì| Validate["Verifica che il percorso esista"]
    CLI -->|No| Search["find_monospace_font()\nCerca nei percorsi di sistema"]
    Search --> Linux["Linux:\nDejaVuSansMono.ttf\nLiberationMono-Regular.ttf"]
    Search --> Mac["macOS:\nMenlo.ttc, Monaco.dfont\nCourier New.ttf"]
    Search --> Win["Windows:\nconsola.ttf, cour.ttf\nlucon.ttf"]
    Validate --> Use["Genera il rendering con il font scelto"]
    Linux --> Use
    Mac --> Use
    Win --> Use
    Search -->|"Nessuno trovato"| Error(["Esci con suggerimento di installazione\ne URL di download"])
```

### Esempi di utilizzo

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

### Stima della dimensione della flash

| Dimensione cella | Byte/glifo | Totale (95 caratteri) |
|---|---|---|
| 6×12 | 12 | ~1.1 KB |
| 8×16 | 16 | ~1.5 KB |
| 10×20 | 30 | ~2.8 KB |
| 16×32 | 64 | ~6.1 KB |

### Funzioni principali

| Funzione | Descrizione |
|---|---|
| `main()` | Analisi della CLI, orchestra la pipeline |
| `find_monospace_font()` | Ricerca di un font TTF adatto in base al sistema operativo |
| `find_best_font_size(font_path, w, h)` | Trova la dimensione in punti maggiore i cui glifo renderizzati rientrano in `W×H` |
| `render_font(font_path, w, h)` | Renderizza tutti i 95 glifi con un allineamento verticale coerente usando Pillow |
| `generate_c_files(glyphs, w, h, output_dir)` | Scrive... scrive i file di output `.c` e `.h` con i dati bitmap |

---

## Strumento 4: `raw2png/snap2png.py` — Convertitore di snapshot

### Scopo

Converte i file di snapshot dello schermo grezzi (`.raw`) catturati dall'app di fabbrica in immagini `.png` visualizzabili. Le funzioni `gfx_snapshot_begin()` / `gfx_snapshot_end()` / `snap_write()` dell'app di fabbrica (vedi [pibot_pendant_v1_0_factory_app_display.md](pibot_pendant_v1_0_factory_app_display.md)) scrivono il contenuto del framebuffer sulla scheda SD in un formato binario compatto. Questo strumento decodifica questi file sull'host per l'ispezione e il debug.

### Formato dei file raw

```
Offset    Size       Type        Field
────────────────────────────────────────────
0x00      4 bytes    uint32_le   Image width  (pixels)
0x04      4 bytes    uint32_le   Image height (pixels)
0x08      W×H×2      uint16_le[] RGB565 pixels, row-major order
```

### Conversione RGB565 → RGB888

Ogni pixel RGB565 a 16 bit viene espanso a RGB888 a 24 bit mediante **replicazione dei bit** (non riempimento a zero) per preservare l'accuratezza della luminanza su tutto l'intervallo di valori:

```python
r = (r5 << 3) | (r5 >> 2)   # 5-bit → 8-bit  (0x1F → 0xFF)
g = (g6 << 2) | (g6 >> 4)   # 6-bit → 8-bit  (0x3F → 0xFF)
b = (b5 << 3) | (b5 >> 2)   # 5-bit → 8-bit  (0x1F → 0xFF)
```

### Flusso di conversione

```mermaid
flowchart LR
    RAW[".raw file\n(output della scheda SD)"] --> Header["Leggi larghezza uint32_le\nLeggi altezza uint32_le"]
    Header --> ReadPixels["Leggi W × H × 2 byte\n(dati pixel RGB565)"]
    ReadPixels --> Loop["Per ogni pixel:\nrgb565_to_rgb888()"]
    Loop --> PillowImg["Crea immagine PIL RGB\nW × H pixel"]
    PillowImg --> SavePNG[".png in output\n(stesso nome base o override -o)"]
```

### Esempi di utilizzo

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

### Funzioni principali

| Funzione | Descrizione |
|---|---|
| `main()` | Analisi degli argomenti, scorre i file, delega a `convert_raw_to_png()` |
| `convert_raw_to_png(raw_path, output_path)` | Legge l'intestazione, decodifica i dati dei pixel, salva il PNG tramite Pillow |
| `rgb565_to_rgb888(pixel)` | Espansione della profondità di colore con replicazione dei bit per un singolo pixel RGB565 |

---

## Relazioni tra gli strumenti e integrazione del flusso di lavoro

```mermaid
sequenceDiagram
    participant Dev as Sviluppatore / Linea di fabbrica
    participant FA as flash_all.py
    participant FF as flash_factory.py
    participant GF as generate_font.py
    participant S2P as snap2png.py
    participant ESP as Destinazione ESP32
    participant SD as Scheda SD

    Note over Dev,ESP: Configurazione iniziale della scheda (linea di fabbrica)
    Dev->>FA: python flash_all.py --recovery
    FA->>ESP: esptool: bootloader (0x1000) + partizioni (0xC000) + factory (offset automatico)

    Note over Dev,ESP: Ciclo di sviluppo del firmware
    Dev->>FA: python flash_all.py --fw firmware.bin
    FA->>ESP: esptool: firmware → app0 @ 0x20000

    Note over Dev,ESP: Solo aggiornamento dell'app factory
    Dev->>FF: python flash_factory.py
    FF->>ESP: esptool: factory.bin → offset rilevato dal CSV

    Note over Dev,GF: Preparazione del font per il display (build-time)
    Dev->>GF: python generate_font.py 8x16 ./main
    GF-->>Dev: font8x16.c + font8x16.h
    Note over Dev: Ricompila l'app factory con il nuovo font → factory.bin

    Note over Dev,S2P: Flusso di lavoro per debug / screenshot
    ESP->>SD: L'app factory scrive snap000.raw, snap001.raw...
    Dev->>S2P: python snap2png.py snap*.raw
    S2P-->>Dev: snap000.png, snap001.png (screenshot visualizzabili)
```

---

## Dipendenze e prerequisiti

| Dipendenza | Richiesto da | Installazione |
|---|---|---|
| Python ≥ 3.8 | Tutti gli strumenti | Python di sistema o ambiente virtuale |
| `esptool` | `flash_all.py`, `flash_factory.py` | `pip install esptool` |
| `pyserial` | `flash_all.py`, `flash_factory.py` | `pip install pyserial` |
| `Pillow` | `generate_font.py`, `snap2png.py` | `pip install pillow` |
| Un font monospazio TTF | `generate_font.py` | Fornito dal sistema o download manuale |

> **Font consigliato** per `generate_font.py`: *Perfect DOS VGA 437* di Zeh Fernando (gratis, copertura completa CP437).  
> Download: https://www.dafont.com/perfect-dos-vga-437.font  
> Migliori risultati con altezze multiple di 8 px: `8x16`, `16x32`.

---

## Struttura della directory dell'installer

Gli script di flash si aspettano binari precompilati in una sottodirectory `installer/` relativa alla posizione dello script:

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

I binari di `installer/` sono output di build:
- `bootloader.bin` e `factory.bin` — prodotti da `idf.py build` all'interno di `boards/pibot_pendant_v1_0/Factory/`
- `partitions.bin` — prodotto da `gen_esp32part.py` dal file `partitions*.csv` del progetto
- Binario principale del firmware — compilato separatamente dal progetto root tramite `idf.py build`

---

## Documentazione correlata

| Documento | Relazione |
|---|---|
| [pibot_pendant_v1_0_factory_app_main.md](pibot_pendant_v1_0_factory_app_main.md) | Applicazione factory incorporata che viene eseguita sul target; questi strumenti flashano e supportano tale applicazione |
| [pibot_pendant_v1_0_factory_app_display.md](pibot_pendant_v1_0_factory_app_display.md) | `gfx.c` / `ili9341.c` — consuma i font da `generate_font.py`; produce snapshot `.raw` decodificati da `snap2png.py` |
| [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md) | Binario bootloader personalizzato flashato da `flash_all.py --recovery` |
| [Factory/factory_app_technical_doc.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/factory_app_technical_doc.md) | Riferimento tecnico approfondito per l'intero sistema dell'app factory |
| [guides/tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md) | Guida agli strumenti host per l'intero progetto (test WebSocket, bridge, simulatore, script di build) |
| [guides/board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md) | Contesto del sistema di build: layout della tabella delle partizioni, percorsi dei binari, sistema di varianti |
