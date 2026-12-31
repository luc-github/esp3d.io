---
title: "esp32s3_hmi43v3_factory_app_tools"
---

# esp32s3_hmi43v3_factory_app_tools

Strumenti di sviluppo Python lato host per l'applicazione factory dell'**ESP32-S3 HMI 4.3" V3**. Questo modulo fornisce quattro script che coprono l'intero flusso di lavoro factory: il provisioning iniziale della scheda, gli aggiornamenti del firmware, la generazione dei font per il display e il debug degli screenshot. Tutti gli script vengono eseguiti sul PC dello sviluppatore: nessuno di essi è compilato nel firmware.

---

## Indice

1. [Contesto del modulo](#1-contesto-del-modulo)
2. [Panoramica degli strumenti](#2-panoramica-degli-strumenti)
3. [Architettura e relazioni tra i componenti](#3-architettura-e-relazioni-tra-i-componenti)
4. [Riferimento degli strumenti](#4-riferimento-degli-strumenti)
   - [flash_all.py — Orchestrazione completa del flash](#41-flash_allpy--orchestrazione-del-flash-completo)
   - [flash_factory.py — Flash della partizione factory](#42-flash_factorypy--flash-della-partizione-factory)
   - [generate_font.py — Generatore di font bitmap](#43-generate_fontpy--generatore-di-font-bitmap)
   - [snap2png.py — Convertitore di snapshot](#44-snap2pngpy--convertitore-di-snapshot)
5. [Flussi di dati e di processo](#5-dati-e-flussi-di-processo)
   - [Flusso di lavoro del flash](#51-flusso-di-flash)
   - [Pipeline di generazione dei font](#52-pipeline-di-generazione-dei-font)
   - [Flusso di lavoro per il debug degli snapshot](#53-flusso-di-debug-con-snapshot)
6. [Prerequisiti e installazione](#6-prerequisiti-e-installazione)
7. [Esempi di utilizzo](#7-esempi-di-utilizzo)
8. [Pattern comune tra schede](#8-pattern-tra-schede)

---

## 1. Contesto del modulo

Questo modulo si trova al livello foglia della gerarchia della scheda `esp32s3_hmi43v3`, all'interno del sotto-albero dell'applicazione factory:

```
Board_Support_Packages
└── esp32s3_hmi43v3
    ├── esp32s3_hmi43v3_bsp              ← LVGL BSP, RM68120 i80 display, GT911 touch
    ├── esp32s3_hmi43v3_build_scripts    ← build_one.py, variants, common
    └── esp32s3_hmi43v3_factory_app
        ├── esp32s3_hmi43v3_factory_app_main     ← app_main, menu, OTA restore
        ├── esp32s3_hmi43v3_factory_app_display  ← gfx.c, rm68120.c (raw renderer)
        ├── esp32s3_hmi43v3_factory_app_input    ← buttons, encoder, touch, buzzer
        ├── esp32s3_hmi43v3_factory_app_storage  ← sdcard mount/unmount
        └── esp32s3_hmi43v3_factory_app_tools    ← THIS MODULE (host-side tools)
```

**Relazioni principali con i moduli correlati:**

| Modulo correlato | Relazione con questo modulo |
|---|---|
| [esp32s3_hmi43v3_factory_app_display](esp32s3_hmi43v3_factory_app_display.md) | `snap2png.py` converte i file grezzi che `gfx_snapshot_begin`, `gfx_snapshot_end` e `snap_write` producono sulla scheda |
| [esp32s3_hmi43v3_factory_app_main](esp32s3_hmi43v3_factory_app_main.md) | `flash_all.py` prepara l'intera pila di firmware richiesta da `app_main`; `snap_find_next_number` nomina i file grezzi che `snap2png.py` utilizza |
| [esp32s3_hmi43v3_factory_app_storage](esp32s3_hmi43v3_factory_app_storage.md) | Gli snapshot vengono scritti sulla scheda SD gestita da `sdcard_mount/unmount`; gli script di flash fanno riferimento al CSV delle partizioni che si trova insieme al firmware |
| [esp32s3_hmi43v3_bsp](esp32s3_hmi43v3_bsp.md) | `generate_font.py` produce tabelle di caratteri C utilizzate da `gfx_draw_char/string` nel firmware di fabbrica compilato con questo BSP |

---

## 2. Panoramica degli strumenti

| Script | Posizione | Scopo | Dipendenza principale |
|---|---|---|---|
| `flash_all.py` | `Factory/tools/` | Provisioning completo della scheda — flash di recovery, completo o solo del firmware | `esptool`, `pyserial` |
| `flash_factory.py` | `Factory/tools/` | Flash della partizione di fabbrica a scopo singolo con offset rilevato automaticamente | `esptool`, `pyserial` |
| `generate_font.py` | `Factory/tools/generate_font/` | Converte un font TTF o di sistema in array bitmap C per l'app di fabbrica | `Pillow` |
| `snap2png.py` | `Factory/tools/raw2png/` | Converte in PNG i file snapshot grezzi RGB565 catturati sulla scheda | `Pillow` |

Tutti gli script sono eseguibili autonomi (`#!/usr/bin/env python3`) e accettano `--help`.

---

## 3. Architettura e relazioni tra i componenti

### 3.1 Grafo delle dipendenze del modulo

```mermaid
graph TD
    subgraph HOST["PC host dello sviluppatore"]
        FA[flash_all.py]
        FF[flash_factory.py]
        GF[generate_font.py]
        S2P[snap2png.py]

        FA -->|invoca| ET[esptool]
        FA -->|scansione porte| PS[pyserial]
        FF -->|invoca| ET
        FF -->|scansione porte| PS
        GF -->|rendering delle immagini| PIL[Pillow / PIL]
        S2P -->|output delle immagini| PIL

        FA -->|analizza| CSV[partitions*.csv]
        FF -->|analizza| CSV
    end

    subgraph BOARD["ESP32-S3 HMI 4.3 V3"]
        BL[bootloader.bin]
        PT[partitions.bin]
        FCT[factory.bin]
        FW[firmware.bin]
        SNAP[Scheda SD: snapXXX.raw]
    end

    subgraph FW_SRC["Sorgente firmware di fabbrica"]
        GFX[gfx.c - gfx_draw_char / gfx_draw_string]
        SNAP_SRC[gfx.c - gfx_snapshot_begin / snap_write]
    end

    FA -->|write_flash| BL
    FA -->|write_flash| PT
    FA -->|write_flash| FCT
    FA -->|write_flash| FW
    FF -->|write_flash| FCT

    GF -->|genera| FONT_C[fontWxH.c / fontWxH.h]
    FONT_C -->|compilato in| FCT
    FONT_C -.->|utilizzato da| GFX

    SNAP_SRC -.->|scrive pixel grezzi su SD| SNAP
    SNAP -->|l'host legge| S2P
    S2P -->|produce| PNG[screenshot.png]
```

### 3.2 Mappa degli indirizzi di flash

L'offset della partizione factory **non è hard-coded** negli script — viene individuato analizzando `partitions*.csv`. La costante `0x7A0000` è usata solo come soluzione ripiego ultima istanza.

```
ESP32-S3 Flash (8 MB layout)
────────────────────────────────────────────────────
0x0000_0000   Reserved
0x0000_1000   Bootloader          ← bootloader.bin
0x0000_C000   Partition Table     ← partitions.bin
0x0001_0000   OTA Data (otadata)
0x0002_0000   OTA app0 slot       ← firmware.bin
0x0066_0000   Flash FS (LittleFS / FAT)
0x007A_0000+  Factory Recovery    ← factory.bin  (auto-detected)
────────────────────────────────────────────────────
```

### 3.3 Panoramica dell'interazione tra i componenti

```mermaid
graph LR
    subgraph tools["esp32s3_hmi43v3_factory_app_tools  (solo lato host)"]
        direction TB
        FA[flash_all.py]
        FF[flash_factory.py]
        GF[generate_font.py]
        S2P[snap2png.py]
    end

    DEV((Sviluppatore)) --> FA
    DEV --> FF
    DEV --> GF
    DEV --> S2P

    FA -->|UART seriale| CHIP[Chip ESP32-S3]
    FF -->|UART seriale| CHIP

    GF -->|File sorgente C| BUILD[idf.py build]
    BUILD -->|integra la tabella dei caratteri| FCT[factory.bin]
    FA -->|flasha factory.bin| FCT

    CHIP -->|gfx_snapshot scrive .raw| SD[Scheda SD]
    SD -->|sviluppatore copia su PC| S2P
    S2P -->|PNG| DEV
```

---

## 4. Riferimento degli strumenti

### 4.1 `flash_all.py` — Orchestrazione del flash completo

**Percorso:** `boards/esp32s3_hmi43v3/Factory/tools/flash_all.py`

Lo script principale di provisioning. Gestisce tre modalità di flash mutualmente esclusive, selezionate tramite un gruppo di argomenti obbligatorio. Tutti i file binari vengono validati prima che inizi qualsiasi operazione di flash, per impedire scritture parziali.

#### Modalità

| Flag | Binari scritti | Caso d'uso |
|---|---|---|
| `--recovery` | bootloader + partitions + factory | Configurazione iniziale della scheda o recupero da uno stato OTA corrotto |
| `--full --fw FILE` | bootloader + partitions + factory + firmware | Installazione pulita completa con immagine factory e firmware di produzione |
| `--fw FILE` | solo firmware → `app0` a `0x20000` | Re-flash rapido solo del firmware durante le iterazioni di sviluppo |

#### Funzioni principali

| Funzione | Descrizione |
|---|---|
| `main()` | Analisi degli argomenti, smistamento della modalità, controlli preliminari sui file, risoluzione della porta, propagazione del codice di uscita |
| `flash(port, baud, files)` | Costruisce il comando `esptool write_flash` a partire da una lista di tuple `(offset, path)`; esegue tramite `subprocess.run(check=True)` |
| `find_factory_offset()` | Analizza i glob `partitions*.csv` per individuare la voce factory; restituisce `"0x7A0000"` se non viene trovato alcun CSV |
| `find_esp32_port()` | Scansiona `serial.tools.list_ports` per cercare adapter CP210x / CH340 / FTDI; ripiega sulla prima porta disponibile |
| `check_file(path, name)` | Valida l'esistenza del file e ne stampa le dimensioni; viene chiamata per tutti i binari prima che inizi qualsiasi flash |

#### Indirizzi di flash fissi

```python
BOOTLOADER_OFFSET = "0x1000"   # Custom bootloader (44 KB reserved)
PARTITIONS_OFFSET = "0xC000"   # Compiled partition table
APP0_OFFSET       = "0x20000"  # OTA app0 slot (firmware)
# Factory offset is read dynamically from partitions*.csv
```

#### Struttura delle directory dell'installer

```
Factory/tools/installer/
├── bootloader.bin     # Pre-built custom bootloader binary
├── partitions.bin     # Compiled partition table binary
└── factory.bin        # Factory recovery application binary
```

#### Riferimento CLI

```
flash_all.py [--port PORT] [--baud BAUD]
             { --recovery | --full | --fw FILE }
             [--fw-file FILE]

  --port, -p      Serial port (auto-detected if omitted)
  --baud          Baud rate (default: 460800)
  --recovery      Flash bootloader + partitions + factory
  --full          Flash all four binaries (requires --fw-file or --fw)
  --fw FILE       Flash firmware binary only (to app0)
  --fw-file FILE  Firmware path for use alongside --full
```

---

### 4.2 `flash_factory.py` — Flash della partizione factory

**Percorso:** `boards/esp32s3_hmi43v3/Factory/tools/flash_factory.py`

Uno script specifico per flashare di nuovo solo la partizione di recovery factory. Utile quando il bootloader e il firmware principale sono già installati e solo l'immagine di recovery deve essere aggiornata.

#### Funzioni principali

| Funzione | Descrizione |
|---|---|
| `main()` | Analisi degli argomenti, verifica dell'esistenza del binario, risoluzione dell'offset, invocazione di esptool |
| `find_factory_offset()` | Stessa logica di parsing CSV di `flash_all.py`; esamina l'elenco glob `PARTITION_CSV_PATTERNS` |
| `find_esp32_port()` | Rilevamento automatico identico a `flash_all.py` |

#### Confronto con `flash_all.py`

| Aspetto | `flash_all.py` | `flash_factory.py` |
|---|---|---|
| Ambito | Multi-binario, multi-modalità | Binario singolo (solo factory) |
| Selezione della modalità | Flag della modalità obbligatorio | Flasha sempre factory |
| Sostituzione dell'offset | Non supportata | Flag `--offset` disponibile |
| Sostituzione del percorso del binario | Non supportata | Flag `--bin` disponibile |

#### Riferimento CLI

```
flash_factory.py [--port PORT] [--baud BAUD] [--bin FILE] [--offset OFFSET]

  --port, -p      Serial port (auto-detected if omitted)
  --baud          Baud rate (default: 460800)
  --bin, -b       Factory binary path (default: installer/factory.bin)
  --offset, -o    Flash offset (auto-detected from CSV if omitted)
```

### 4.3 `generate_font.py` — Generatore di font bitmap

**Percorso:** `boards/esp32s3_hmi43v3/Factory/tools/generate_font/generate_font.py`

Genera due file sorgente C a partire da un font TrueType monospazio, con una dimensione di cella in pixel specificata. Il risultato viene compilato direttamente nel firmware di serie e fornisce i bitmap dei caratteri utilizzati da `gfx_draw_char()` e `gfx_draw_string()` in [esp32s3_hmi43v3_factory_app_display](esp32s3_hmi43v3_factory_app_display.md).

#### Caratteri coperti

- Intervallo ASCII stampabile: `0x20` (spazio) fino a `0x7E` (tilde) — 95 caratteri
- 1 bit per pixel, **MSB = pixel più a sinistra**
- Ordine per righe: `bytes_per_row = (width + 7) / 8`
- Utilizzo totale della memoria flash: `95 × bytes_per_row × height` byte

#### Funzioni principali

| Funzione | Descrizione |
|---|---|
| `main()` | Analizza la CLI `WxH [output_dir] [--font path]`; convalida i limiti di dimensione (larghezza 4–32, altezza 6–64); coordina la pipeline |
| `find_monospace_font()` | Individua i percorsi dei font di sistema noti su Linux, macOS e Windows |
| `find_best_font_size(font_path, w, h)` | Aumenta progressivamente la misura in punti e restituisce la più grande che rientra nella cella di destinazione senza ritagli |
| `render_font(font_path, w, h)` | Genera tutti i 95 glifi come immagini Pillow; allinea le baseline globalmente su tutto l'insieme di caratteri; applica una soglia ai pixel a 127; impacchetta i bit in ordine MSB-first in array di byte |
| `generate_c_files(glyphs, w, h, output_dir)` | Scrive `fontWxH.h` (costanti + dichiarazione di `get_glyph`) e `fontWxH.c` (array 2D statico + implementazione della funzione di accesso) |

#### API generata

```c
/* fontWxH.h --------------------------------------------------------- */
#pragma once
#include <stdint.h>

#define FONT_WIDTH          W           /* cell width in pixels            */
#define FONT_HEIGHT         H           /* cell height in pixels           */
#define FONT_BYTES_PER_ROW  ((W+7)/8)   /* bytes per pixel row             */

/**
 * Get glyph data for an ASCII character.
 * @param c  ASCII character in [0x20, 0x7E]
 * @return   Pointer to FONT_BYTES_PER_ROW * FONT_HEIGHT bytes (read-only).
 *           For c outside the range, returns the space glyph (index 0).
 */
const uint8_t *fontWxH_get_glyph(char c);
```

#### Font consigliato

Per un'estetica CP437/DOS in linea con lo stile visivo dell'app di fabbrica, usa **Perfect DOS VGA 437** (gratuito, licenza zero-width):
- Download: https://www.dafont.com/perfect-dos-vga-437.font
- Ottimali ai multipli di 8: `8x16`, `16x32`, `24x48`

#### Riferimento CLI

```
generate_font.py <WxH> [output_dir] [--font path/to/font.ttf]

  WxH          Cell size (e.g. 8x16); width 4–32, height 6–64
  output_dir   Destination for .c/.h output (default: current directory)
  --font       Path to TrueType font file (system font auto-detected if omitted)
```

---

### 4.4 `snap2png.py` — Convertitore di snapshot

**Percorso:** `boards/esp32s3_hmi43v3/Factory/tools/raw2png/snap2png.py`

Converte i file binari di snapshot RGB565 grezzi prodotti dall'app di fabbrica della scheda in file PNG standard per il debug visivo.

#### Formato del file grezzo

```
Offset   Size      Type       Description
─────────────────────────────────────────────────────────────
0        4 bytes   uint32_t   Image width  (little-endian)
4        4 bytes   uint32_t   Image height (little-endian)
8        W×H×2     uint16_t[] Pixel data, RGB565, row-major, little-endian
```

I file di snapshot vengono scritti sulla scheda SD da `gfx_snapshot_begin()`, `gfx_snapshot_is_capturing()` e `snap_write()` in [esp32s3_hmi43v3_factory_app_display](esp32s3_hmi43v3_factory_app_display.md). La denominazione dei file (`snap000.raw`, `snap001.raw`, …) è gestita da `snap_find_next_number()` in [esp32s3_hmi43v3_factory_app_main](esp32s3_hmi43v3_factory_app_main.md).

#### Conversione RGB565 → RGB888

```python
r = (pixel >> 11) & 0x1F        # extract 5-bit red
g = (pixel >>  5) & 0x3F        # extract 6-bit green
b =  pixel        & 0x1F        # extract 5-bit blue

r = (r << 3) | (r >> 2)         # scale 5-bit → 8-bit
g = (g << 2) | (g >> 4)         # scale 6-bit → 8-bit
b = (b << 3) | (b >> 2)         # scale 5-bit → 8-bit
```

#### Funzioni principali

| Funzione | Descrizione |
|---|---|
| `main()` | Analisi degli argomenti; applica il vincolo del file singolo quando si usa `-o`; scorre l'elenco dei file |
| `convert_raw_to_png(raw_path, output_path)` | Legge l'header di 8 byte, alloca un `PIL.Image`, chiama `rgb565_to_rgb888` per pixel, salva il PNG |
| `rgb565_to_rgb888(pixel)` | Estrazione dei canali con bit-shift e ridimensionamento 5/6→8 bit |

#### Riferimento CLI

```
snap2png.py FILE [FILE ...] [-o OUTPUT]

  FILE        One or more .raw snapshot files (glob-friendly)
  -o OUTPUT   Output PNG filename (only valid with a single input file)
```

---

## 5. Dati e flussi di processo

### 5.1 Flusso di flash

```mermaid
flowchart TD
    START([Lo sviluppatore esegue flash_all.py]) --> MODE{Modalità?}

    MODE -->|--recovery| R1[Check installer/\nbootloader + partitions + factory]
    MODE -->|--full| F1[Verifica tutti e 4 i binari]
    MODE -->|--fw FILE| FW1[Verifica solo il firmware FILE]

    R1 --> PORT[Resolve serial port\nauto-detect or --port]
    F1 --> PORT
    FW1 --> PORT

    PORT --> CSV{partitions*.csv\nfound?}
    CSV -->|sì| PARSE[Parse CSV for\nfactory partition offset]
    CSV -->|no| FALLBACK[Usa offset alternativo\n0x7A0000]

    PARSE --> BUILD_CMD[Costruzione del comando esptool\nwrite_flash]
    FALLBACK --> BUILD_CMD

    BUILD_CMD --> FLASH[subprocess: esptool write_flash]
    FLASH -->|exit 0| RESET[Reset hardware della scheda]
    FLASH -->|exit non-zero| ERR([Exit non-zero])

    RESET --> END([La scheda esegue il nuovo firmware])
```

### 5.2 Pipeline di generazione dei font

```mermaid
flowchart LR
    DEV([Sviluppatore]) -->|python generate_font.py 8x16 ./main| PARSE[Analizza WxH + argomenti]

    PARSE --> FONT_Q{--font\nprovided?}
    FONT_Q -->|sì| LOAD_TTF[Carica il TTF specificato]
    FONT_Q -->|no| SCAN[find_monospace_font\nSystem path scan]

    LOAD_TTF --> SIZE[find_best_font_size\nIterate pt sizes until cell overflows]
    SCAN --> SIZE

    SIZE --> RENDER["render_font\nPillow: render 95 glyphs\nGlobal baseline alignment\nThreshold at 127\nBit-pack MSB-first"]

    RENDER --> GEN_C[generate_c_files]
    GEN_C --> H[font8x16.h\nconstants + get_glyph decl]
    GEN_C --> C[font8x16.c\nstatic 2D uint8_t array\nget_glyph accessor]

    H --> BUILD[idf.py build firmware di fabbrica]
    C --> BUILD

    BUILD --> BIN[factory.bin]
    BIN --> FLASH[flash_all.py --recovery]
    FLASH --> BOARD([Board: gfx_draw_char\ncalls fontWxH_get_glyph])
```

### 5.3 Flusso di debug con snapshot

```mermaid
sequenceDiagram
    participant Developer
    participant FactoryApp as App di fabbrica (nella scheda)
    participant SD as Scheda SD
    participant PC as PC host
    participant snap2png as snap2png.py

    Developer->>FactoryApp: Vai alla voce di menu snapshot
    FactoryApp->>FactoryApp: snap_find_next_number() → "snap003"
    FactoryApp->>FactoryApp: gfx_snapshot_begin()
    Note over FactoryApp: gfx_snapshot_is_capturing() == true<br/>Ogni chiamata a gfx_flush() invoca snap_write()
    FactoryApp->>SD: Scrive snap003.raw<br/>[4B larghezza][4B altezza][pixel RGB565]
    FactoryApp->>FactoryApp: gfx_snapshot_end()

    Developer->>SD: Rimuovi la scheda SD / montala con un lettore di schede
    SD->>PC: Copia snap003.raw sul PC host

    Developer->>snap2png: python snap2png.py snap003.raw
    snap2png->>snap2png: Legge l'intestazione di 8 byte → larghezza, altezza
    snap2png->>snap2png: Legge i dati dei pixel: larghezza × altezza × 2 byte
    snap2png->>snap2png: rgb565_to_rgb888() per pixel
    snap2png->>PC: Salva snap003.png (PNG standard RGB888)
    PC->>Developer: Visualizza lo screenshot con un qualsiasi visualizzatore di immagini
```

---

## 6. Prerequisiti e installazione

Tutti gli strumenti richiedono **Python 3.7+**. Installa i pacchetti necessari:

```bash
pip install esptool pyserial Pillow
```

| Pacchetto | Versione minima | Usato da |
|---|---|---|
| `esptool` | ≥ 4.x | `flash_all.py`, `flash_factory.py` |
| `pyserial` | ≥ 3.x | `flash_all.py`, `flash_factory.py` (rilevamento automatico della porta) |
| `Pillow` | ≥ 9.x | `generate_font.py`, `snap2png.py` |

> **Ambiente virtuale ESP-IDF:** entrambi gli script di flash invocano esptool come `sys.executable -m esptool`, quindi funzionano all'interno del venv Python di ESP-IDF senza un'installazione separata quando `idf.py` è già configurato.

---

## 7. Esempi di utilizzo

### Provisioning iniziale della scheda

```bash
cd boards/esp32s3_hmi43v3/Factory/tools

# Auto-detect port — flash bootloader + partition table + factory recovery
python flash_all.py --recovery

# Specify port explicitly (Linux / Windows)
python flash_all.py --recovery --port /dev/ttyUSB0
python flash_all.py --recovery --port COM3
```

### Flash completo di produzione

```bash
# Flash all four binaries in one operation
python flash_all.py --full --fw ../../../../build/firmware.bin --port COM5
```

### Iterazione di sviluppo — solo firmware

```bash
# Re-flash only the application after idf.py build (fastest path)
python flash_all.py --fw ../../../../build/firmware.bin
```

### Aggiorna solo la partizione di recupero di fabbrica

```bash
# Update factory.bin without touching the bootloader or OTA firmware
python flash_factory.py --bin installer/factory.bin --port /dev/ttyACM0

# Manual offset override (bypasses CSV parsing)
python flash_factory.py --offset 0x7A0000
```

### Genera un font bitmap per il display dell'app di fabbrica

```bash
cd boards/esp32s3_hmi43v3/Factory/tools/generate_font

# Auto-detect a system monospace font, write C files to ../main/
python generate_font.py 8x16 ../main

# Use Perfect DOS VGA 437 for a CP437 DOS look
python generate_font.py 8x16 ../main --font "Perfect DOS VGA 437.ttf"

# Generate a larger cell for higher-resolution panels
python generate_font.py 12x24 ../main --font /path/to/MyMono.ttf
```

> I file generati `font8x16.c` e `font8x16.h` devono essere aggiunti all'elenco dei sorgenti del `CMakeLists.txt` dell'app di fabbrica prima della ricompilazione.

### Convertire gli screenshot della scheda in PNG

```bash
cd boards/esp32s3_hmi43v3/Factory/tools/raw2png

# Single file (produces snap000.png in the same directory)
python snap2png.py snap000.raw

# Batch convert all snapshots copied from the SD card
python snap2png.py snap*.raw

# Save to a custom filename
python snap2png.py snap001.raw -o before_update.png
```

---

## 8. Pattern tra schede

La struttura a quattro script degli strumenti è un **pattern standardizzato** replicato in tutte le schede con supporto per la modalità di fabbrica di questo repository. Gli script sono funzionalmente identici tra le schede; differiscono solo il CSV della tabella delle partizioni (che determina l'offset di fabbrica rilevato automaticamente) e il driver del display collegato.

| Board | Tools Module |
|---|---|
| `pibot_pendant_v1_0` | [pibot_pendant_v1_0_factory_app_tools](pibot_pendant_v1_0_factory_app_tools.md) |
| `esp32s3_8048s070c` | [esp32s3_8048s070c_factory_app_tools](esp32s3_8048s070c_factory_app_tools.md) |
| `esp32s3_bzm_tft35_gt911` | [esp32s3_bzm_tft35_gt911_factory_app_tools](esp32s3_bzm_tft35_gt911_factory_app_tools.md) |
| `esp32s3_zx3d50ce02s_usrc_4832` | [esp32s3_zx3d50ce02s_usrc_4832_factory_app](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md) |

**Le differenze specifiche della scheda sono limitate a:**
- Il driver del display che l'app di fabbrica collega (RM68120 i80 per questa scheda rispetto a ST7796 SPI, ST7262 RGB o ILI9341 SPI sulle altre)
- Il CSV della tabella delle partizioni, che determina l'offset della partizione di fabbrica rilevato automaticamente
- Il livello di supporto della scheda BSP usato durante l'esecuzione del firmware

---

*Vedi anche:*
- [esp32s3_hmi43v3_factory_app_display](esp32s3_hmi43v3_factory_app_display.md) — renderer diretto del display e cattura degli snapshot (controparte lato scheda di `snap2png.py`)
- [esp32s3_hmi43v3_factory_app_main](esp32s3_hmi43v3_factory_app_main.md) — loop principale dell'app di fabbrica, sistema di menu, ripristino OTA
- [esp32s3_hmi43v3_factory_app_input](esp32s3_hmi43v3_factory_app_input.md) — driver di pulsanti, encoder, touch e buzzer
- [esp32s3_hmi43v3_factory_app_storage](esp32s3_hmi43v3_factory_app_storage.md) — montaggio/smontaggio della scheda SD (archiviazione degli snapshot)
- [esp32s3_hmi43v3_bsp](esp32s3_hmi43v3_bsp.md) — supporto della scheda: driver RM68120 i80, integrazione LVGL
