---
title: "ESP32-S3 ZX3D50CE02S USRC 4832 — Strumenti dell'app di fabbrica"
---

# ESP32-S3 ZX3D50CE02S USRC 4832 — Strumenti dell'app di fabbrica

## Introduzione

Questo modulo fornisce la **strumentazione Python lato host** inclusa con l'applicazione di fabbrica per la scheda ESP32-S3 ZX3D50CE02S USRC 4832. Tutti gli script vengono eseguiti su un PC di sviluppo (non sul dispositivo) e coprono l'intero flusso di lavoro di produzione e sviluppo: flash del firmware, generazione di font bitmap incorporati e conversione delle istantanze dello schermo del dispositivo in immagini PNG visualizzabili.

I quattro strumenti si trovano in:

```
boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/tools/
├── flash_all.py               # Multi-mode flash orchestrator
├── flash_factory.py           # Single-partition factory flash
├── generate_font/
│   └── generate_font.py       # Bitmap font C-source generator
└── raw2png/
    └── snap2png.py            # RGB565 snapshot → PNG converter
```

Completano il firmware di fabbrica descritto in [esp32s3_zx3d50ce02s_usrc_4832_factory_app](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md) e sono strutturalmente identici agli strumenti inclusi con tutte le altre schede del repository (ad es. `pibot_pendant_v1_0`, `esp32s3_8048s070c`, `esp32s3_hmi43v3`).

---

## Panoramica dell'architettura

```mermaid
graph TD
    subgraph "Host PC"
        FA["flash_all.py\n(flash multi-modalità)"]
        FF["flash_factory.py\n(solo partizione di fabbrica)"]
        GF["generate_font.py\n(generatore di font bitmap)"]
        S2P["snap2png.py\n(RGB565 → PNG)"]
    end

    subgraph "Dipendenze"
        ESP["esptool\n(pip install esptool)"]
        PIL["Pillow / PIL\n(pip install Pillow)"]
        SER["pyserial\n(serial.tools.list_ports)"]
        CSV["partitions*.csv\n(tabella delle partizioni)"]
    end

    subgraph "Dispositivo target (ESP32-S3)"
        BL["Bootloader\n0x1000"]
        PT["Tabella delle partizioni\n0xC000"]
        APP0["app0 / firmware\n0x20000"]
        FACT["Partizione di fabbrica\n(offset rilevato automaticamente)"]
    end

    subgraph "Artefatti di output"
        CNH["fontWxH.c / .h\n(integrato nel firmware)"]
        PNG["snap000.png …\n(anteprima visiva)"]
    end

    FA --> ESP
    FA --> SER
    FA --> CSV
    FF --> ESP
    FF --> SER
    FF --> CSV
    GF --> PIL
    S2P --> PIL

    FA -->|"write_flash"| BL
    FA -->|"write_flash"| PT
    FA -->|"write_flash"| FACT
    FA -->|"write_flash"| APP0
    FF -->|"write_flash"| FACT
    GF --> CNH
    S2P --> PNG
```

---

## Dettagli dei componenti

### 1. `flash_all.py` — Orchestratore flash multi-modalità

Il punto di ingresso principale per il flash. Copre tre modalità mutualmente esclusive e supporta tutto, dalla configurazione iniziale della produzione alle iterazioni quotidiane del firmware.

#### Modalità

| Flag | Scrive sul dispositivo |
|------|-----------------|
| `--recovery` | bootloader + tabella delle partizioni + factory app |
| `--full --fw <bin>` | bootloader + tabella delle partizioni + factory app + firmware |
| `--fw <bin>` | solo firmware → `app0` a `0x20000` |

#### Mappa degli indirizzi di flash

```
0x00000  ┌─────────────────────┐
0x01000  │   Bootloader        │  ← BOOTLOADER_OFFSET
         │                     │
0x0C000  ├─────────────────────┤
         │   Partition Table   │  ← PARTITIONS_OFFSET
0x20000  ├─────────────────────┤
         │   app0 (firmware)   │  ← APP0_OFFSET
         │                     │
         │       …             │
  auto   ├─────────────────────┤
         │   Factory App       │  ← from partitions*.csv
         └─────────────────────┘
```

L'offset della partizione factory **non è hardcoded**: `find_factory_offset()` scansiona i file `partitions*.csv` relativi alla directory di lavoro ed estrae la riga del sottotipo `factory`, ricorrendo a `0x7A0000` (valore predefinito del layout da 8 MB) se non trova alcun CSV.

#### Rilevamento automatico della porta

`find_esp32_port()` interroga tutte le porte COM/seriali disponibili tramite `serial.tools.list_ports` e le confronta con le parole chiave note dei chipset USB-UART ESP32 (`CP210x`, `CH340`, `CH910x`, `FTDI`). Viene selezionata la prima porta corrispondente; se nessuna corrisponde, come ultima risorsa si usa la prima porta disponibile in ordine lessicografico.

#### Flusso di esecuzione

```mermaid
flowchart TD
    A([Inizio]) --> B{Analisi argomenti}
    B -->|--recovery| C[Raccolta:\nbootloader\npartizioni\nfactory]
    B -->|--full + --fw| D[Raccolta:\nbootloader\npartizioni\nfactory\nfirmware]
    B -->|--fw FILE| E[Raccolta:\nsolo firmware]

    C --> F[find_factory_offset da CSV]
    D --> F
    F --> G[rilevamento automatico di find_esp32_port]
    E --> G

    G --> H{check_file\nper ogni binario}
    H -->|mancante| X([Uscita 1])
    H -->|tutto OK| I[flash del firmware tramite subprocess esptool]
    I -->|successo| Z([Fatto])
    I -->|CalledProcessError| X
    I -->|FileNotFoundError esptool| X
```

#### Esempi di utilizzo

```bash
# First-time production setup
python flash_all.py --recovery

# Specify port explicitly
python flash_all.py --recovery --port COM3

# Complete flash (production + firmware)
python flash_all.py --full --fw build/pibot_pendant.bin

# Development iteration: firmware only
python flash_all.py --fw build/pibot_pendant.bin
```

---

### 2. `flash_factory.py` — Flash della partizione factory

Uno script dedicato per aggiornare **solo** la partizione di recovery factory su un dispositivo già configurato. Utile quando il firmware di produzione è stato aggiornato e necessita di una nuova immagine factory senza disturbare il resto della memoria flash.

Condivide la stessa logica di `find_factory_offset()` e `find_esp32_port()` di `flash_all.py` e chiama `esptool` direttamente tramite `subprocess`.

#### Flusso di esecuzione

```mermaid
flowchart TD
    A([Avvio]) --> B{Verifica che il binario\nesista}
    B -->|mancante| X([Esci con 1])
    B -->|trovato| C{Offset fornito\no rilevamento automatico?}
    C -->|--offset specificato| D[Usa offset manuale]
    C -->|rilevamento automatico| E[find_factory_offset\nscansione dei file CSV]
    E -->|trovato| D
    E -->|non trovato| X
    D --> F{Porta fornita\no rilevamento automatico?}
    F -->|--port specificato| G[Usa la porta fornita]
    F -->|rilevamento automatico| H[find_esp32_port]
    H -->|trovata| G
    H -->|non trovata| X
    G --> I[esptool write_flash\noffset + binario]
    I -->|Riuscito| Z([Completato])
    I -->|errore| X
```

#### Esempi di utilizzo

```bash
# Auto-detect everything
python flash_factory.py

# Specify port
python flash_factory.py --port /dev/ttyUSB0

# Custom binary and manual offset
python flash_factory.py --bin my_factory.bin --offset 0x7A0000

# Custom baud rate
python flash_factory.py --port COM3 --baud 115200
```

---

### 3. `generate_font/generate_font.py` — Generatore di font bitmap

Genera un **font bitmap a 1 bit per pixel** come file sorgente C pronti per la compilazione (`.c` + `.h`) da incorporare nel firmware factory. È il font utilizzato dal livello di visualizzazione raw dell'app factory (vedi [esp32s3_zx3d50ce02s_usrc_4832_factory_app_display](esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md)).

#### Formato del font

- **Copertura**: intervallo ASCII stampabile `0x20` (spazio) fino a `0x7E` (tilde) — 95 caratteri
- **Codifica**: 1 bit per pixel, MSB = pixel più a sinistra, impacchettato in `(width + 7) / 8` byte per riga
- **Archiviazione**: `bytes_per_row × height × 95` byte totali nella memoria flash

```
Glyph layout for 8×16 font:
  byte 0: row 0, pixels 7-0
  byte 1: row 1, pixels 7-0
  …
  byte 15: row 15, pixels 7-0

Access: font8x16_get_glyph('A')  → const uint8_t* (16 bytes)
```

#### Pipeline di rendering

```mermaid
flowchart LR
    A[Font TTF\no font di sistema] --> B[Pillow\nImageFont.truetype]
    B --> C[Trova la dimensione\ndi carattere\nottimale entro WxH]
    C --> D[Misura tutte\nle metriche dei glifi]
    D --> E[Calcola y_offset\nglobale per una\nbaseline coerente]
    E --> F[Converti ogni\ncarattere ASCII\nin scala di grigi]
    F --> G[Soglia a 127\n→ bitmap a 1 bit]
    G --> H[Impacchetta i bit\nMSB per primo\nper ogni riga]
    H --> I[fontWxH.c\nfontWxH.h]
```

#### Algoritmo di allineamento verticale

Invece di allineare ogni glifo in modo indipendente (il che causa un'incoerenza visiva), il generatore:
1. Scansiona tutti i caratteri per trovare il `max_top` globale (ascendere più alto) e il `max_bottom` (discendere più basso).
2. Calcola un singolo `y_offset` che centra verticalmente l'intero insieme di glifi all'interno dell'altezza della cella di destinazione.
3. Usa questo stesso offset per tutti i 95 caratteri, garantendo una baseline coerente nel font renderizzato.

#### Priorità di ricerca dei font

1. `--font path/to/font.ttf` (esplicito)
2. Font monospazio di sistema cercati in ordine:
   - Linux: DejaVu Sans Mono, Liberation Mono
   - macOS: Menlo, Monaco, Courier New
   - Windows: Consolas, Courier New, Lucida Console

#### API generate

```c
/* fontWxH.h */
#define FONT_WIDTH           W
#define FONT_HEIGHT          H
#define FONT_BYTES_PER_ROW   ((W + 7) / 8)

const uint8_t *fontWxH_get_glyph(char c);
/* Returns FONT_BYTES_PER_ROW * FONT_HEIGHT bytes.
   Characters outside 0x20-0x7E return the space glyph. */
```

#### Esempi di utilizzo

```bash
# 8×16 font, output to current directory
python generate_font.py 8x16 .

# 8×16 with DOS-style CP437 font
python generate_font.py 8x16 ./main --font "Perfect DOS VGA 437.ttf"

# 6×12 compact font
python generate_font.py 6x12 ./main

# 10×20 larger font with custom TTF
python generate_font.py 10x20 ./main --font /path/to/MyFont.ttf
```

#### Riferimento di utilizzo del flash

| Dimensione | Byte/glyph | Totale (95 caratteri) |
|------|-------------|------------------|
| 6×12 | 12 | 1.140 byte |
| 8×16 | 16 | 1.520 byte |
| 10×20 | 30 | 2.850 byte |
| 12×24 | 36 | 3.420 byte |

---

### 4. `raw2png/snap2png.py` — Convertitore di snapshot RGB565

Converte gli snapshot grezzi dello schermo catturati dall'app di fabbrica (vedi `gfx_snapshot_begin` / `gfx_snapshot_end` in [esp32s3_zx3d50ce02s_usrc_4832_factory_app_display](esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md)) in immagini PNG standard per l'ispezione visiva e il debug.

#### Formato del file grezzo

```
Offset  Size  Description
──────  ────  ─────────────────────────────────────
0x00    4     Width  (uint32_t, little-endian)
0x04    4     Height (uint32_t, little-endian)
0x08    W×H×2 Raw RGB565 pixels, row-major order
```

#### Conversione RGB565 → RGB888

```
RGB565 bit layout:  RRRRR GGGGGG BBBBB

R8 = (R5 << 3) | (R5 >> 2)   — scale 0-31 → 0-255
G8 = (G6 << 2) | (G6 >> 4)   — scale 0-63 → 0-255
B8 = (B5 << 3) | (B5 >> 2)   — scale 0-31 → 0-255
```

L'espansione dei bit replica i bit più significativi nei bit meno significativi liberati, ottenendo una scalatura accurata della luminosità su tutto l'intervallo a 8 bit.

#### Flusso di conversione

```mermaid
flowchart LR
    A[snap000.raw\n…snapNNN.raw] --> B[Legge l'intestazione di 8 byte\nlarghezza × altezza]
    B --> C[Legge W×H×2 byte\ndati dei pixel]
    C --> D[Per ogni pixel:\nRGB565 → RGB888]
    D --> E[PIL Image.new RGB\nassegna i pixel uno alla volta]
    E --> F[img.save .png]
    F --> G[snap000.png\n…snapNNN.png]
```

#### Esempi di utilizzo

```bash
# Convert single file (output: snap000.png)
python snap2png.py snap000.raw

# Convert all raw files in directory
python snap2png.py snap*.raw

# Convert single file with custom output name
python snap2png.py snap000.raw -o screenshot.png

# Process specific range
python snap2png.py snap00?.raw
```

---

## Dipendenze del modulo

```mermaid
graph LR
    subgraph "Questo modulo - strumenti di fabbrica"
        FA["flash_all.py"]
        FF["flash_factory.py"]
        GF["generate_font.py"]
        S2P["snap2png.py"]
    end

    subgraph "Pacchetti Python (pip)"
        ESP["esptool"]
        PIL["Pillow"]
        PSer["pyserial"]
    end

    subgraph "File di input"
        CSV["partitions*.csv"]
        INST["installer/\nbootloader.bin\npartitions.bin\nfactory.bin"]
        RAW["Istantanee *.raw\n(dal dispositivo)"]
        TTF["File font *.ttf\n(facoltativo)"]
    end

    subgraph "Moduli fratelli"
        DISP["[Modulo display]\nesp32s3_zx3d50ce02s_usrc_4832\n_factory_app_display"]
        STOR["[Modulo di storage]\nesp32s3_zx3d50ce02s_usrc_4832\n_factory_app_storage"]
        MAIN["[Modulo principale]\nesp32s3_zx3d50ce02s_usrc_4832\n_factory_app_main"]
    end

    FA --> ESP
    FA --> PSer
    FA --> CSV
    FA --> INST
    FF --> ESP
    FF --> PSer
    FF --> CSV
    GF --> PIL
    GF --> TTF
    S2P --> PIL
    S2P --> RAW

    DISP -.->|"gfx_snapshot_begin/end\nproduce file .raw"| S2P
    DISP -.->|"usa i dati del font\ngenerati da"| GF
    STOR -.->|"La scheda SD memorizza\ngli snapshot .raw"| S2P
    MAIN -.->|"binario di fabbrica\nflashato da"| FA
```

---

## Integrazione del workflow

### Produzione / Flash iniziale

```mermaid
sequenceDiagram
    participant Dev as Sviluppatore
    participant Script as flash_all.py
    participant Tool as esptool
    participant Board as Scheda ESP32-S3

    Dev->>Script: python flash_all.py --recovery
    Script->>Script: find_factory_offset() → scansione CSV
    Script->>Script: find_esp32_port() → scansione porte USB
    Script->>Script: check_file() × 3 (bootloader, partitions, factory)
    Script->>Tool: esptool write_flash\n0x1000 bootloader.bin\n0xC000 partitions.bin\n<offset> factory.bin
    Tool->>Board: cancellazione + programmazione dei settori flash
    Board-->>Tool: ACK
    Tool-->>Script: exit 0
    Script-->>Dev: Flash riuscita!
```

### Ciclo di sviluppo del firmware

```mermaid
sequenceDiagram
    participant Dev as Sviluppatore
    participant Build as idf.py build
    participant Script as flash_all.py
    participant Board as Scheda ESP32-S3

    Dev->>Build: idf.py build
    Build-->>Dev: build/app.bin
    Dev->>Script: python flash_all.py --fw build/app.bin
    Script->>Script: find_esp32_port()
    Script->>Script: check_file(app.bin)
    Script->>Board: esptool write_flash 0x20000 app.bin
    Board-->>Script: completato
    Script-->>Dev: Flash riuscita!
```

### Workflow di debug con snapshot

```mermaid
sequenceDiagram
    participant Dev as Sviluppatore
    participant Board as Scheda ESP32-S3
    participant SD as Scheda SD
    participant Script as snap2png.py

    note over Board: App di fabbrica in esecuzione\nSnapshot avviato dal menu
    Board->>SD: Scrive snap000.raw\n(4B larghezza + 4B altezza + pixel RGB565)
    Dev->>SD: Copia snap*.raw sul PC
    Dev->>Script: python snap2png.py snap*.raw
    Script->>Script: Analizza header → W×H
    Script->>Script: RGB565 → RGB888 per pixel
    Script-->>Dev: snap000.png … (immagini visualizzabili)
```

### Workflow di generazione dei font

```mermaid
sequenceDiagram
    participant Dev as Sviluppatore
    participant Script as generate_font.py
    participant Firmware as Firmware di fabbrica (gfx.c)

    Dev->>Script: python generate_font.py 8x16 ./main
    Script->>Script: Trova il font monospazio di sistema
    Script->>Script: find_best_font_size() → dimensione in punti
    Script->>Script: Calcola y_offset globale (allineamento della baseline)
    Script->>Script: Renderizza 95 glifi ASCII\nin bitmap a 1 bit
    Script-->>Dev: font8x16.c + font8x16.h
    Dev->>Firmware: Includi font8x16.h in gfx.c\nChiama font8x16_get_glyph(c)
    Firmware->>Firmware: Renderizza il testo usando i dati bitmap
```

---

## Applicabilità tra le schede

Questo modulo di strumenti è in pratica **indipendente dalla scheda**. Script identici (stesse funzioni, stessa logica) sono presenti nella directory degli strumenti Factory di ogni scheda:

| Scheda | Modulo di strumenti |
|-------|-------------|
| pibot_pendant_v1_0 | `pibot_pendant_v1_0_factory_app_tools` |
| esp32s3_8048s070c | `esp32s3_8048s070c_factory_app_tools` |
| esp32s3_bzm_tft35_gt911 | `esp32s3_bzm_tft35_gt911_factory_app_tools` |
| esp32s3_hmi43v3 | `esp32s3_hmi43v3_factory_app_tools` |
| esp32s3_zx3d50ce02s_usrc_4832 | **questo modulo** |

L'unico elemento specifico della scheda è l'**offset della partizione factory**, che viene sempre derivato a runtime dal file `partitions*.csv` della scheda: nessun hardcoding richiesto.

---

## Prerequisiti

Installa tutti i pacchetti Python necessari prima di eseguire qualsiasi strumento:

```bash
pip install esptool pillow pyserial
```

| Pacchetto | Utilizzato da | Scopo |
|---------|---------|---------|
| `esptool` | `flash_all.py`, `flash_factory.py` | Programmazione flash di ESP32 |
| `Pillow` | `generate_font.py`, `snap2png.py` | Rendering di immagini/font |
| `pyserial` | `flash_all.py`, `flash_factory.py` | Enumerazione delle porte seriali |

---

## Documentazione correlata

- [Factory App (modulo principale)](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md) — struttura complessiva dell'applicazione factory
- [Sottosistema display](esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md) — cattura degli snapshot e rendering dei font in `gfx.c` (consumatore dell'output di `generate_font.py` e produttore dei file `.raw`)
- [Sottosistema di archiviazione](esp32s3_zx3d50ce02s_usrc_4832_factory_app_storage.md) — montaggio e smontaggio della scheda SD usati per recuperare gli snapshot `.raw`
- [Applicazione principale](esp32s3_zx3d50ce02s_usrc_4832_factory_app_main.md) — menu, azioni di aggiornamento SD e orchestrazione degli snapshot
- [Strumenti di build e sviluppo](Build_and_Development_Tools.md) — strumenti di generazione delle risorse lato host (`generate_resources.py`, `png_to_lvgl_c.py`, ecc.) per il firmware principale
