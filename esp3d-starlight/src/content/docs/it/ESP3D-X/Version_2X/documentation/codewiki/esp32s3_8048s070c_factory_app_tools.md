---
title: "esp32s3_8048s070c_factory_app_tools"
---

# esp32s3_8048s070c_factory_app_tools

Utilità Python lato host per la produzione, lo sviluppo e il lavoro sulla pipeline delle risorse della **scheda ESP32-S3 8048S070C** (800×480, touchscreen capacitivo da 7 pollici). Questi script vengono eseguiti sul PC dello sviluppatore, mai sul dispositivo integrato, e coprono tre ambiti:

1. **Flash del firmware** — invia il firmware e le immagini delle partizioni a un dispositivo tramite seriale.
2. **Generazione dei font** — compila i font TTF in array C bitmap utilizzati dal livello di visualizzazione dell'applicazione di fabbrica.
3. **Conversione degli snapshot** — decodifica le catture raw RGB565 prodotte dall'applicazione di fabbrica in esecuzione in file PNG visualizzabili.

> **Modulo principale:** [esp32s3_8048s070c_factory_app](esp32s3_8048s070c_factory_app.md)  
> **Strumenti equivalenti per altre schede:** [pibot_pendant_v1_0_factory_app_tools](pibot_pendant_v1_0_factory_app_tools.md)

---

## Struttura delle directory

```
boards/esp32s3_8048s070c/Factory/tools/
├── flash_all.py                  # Multi-mode full-device flash utility
├── flash_factory.py              # Single-partition factory flash utility
├── generate_font/
│   └── generate_font.py          # Bitmap font C-source generator
└── raw2png/
    └── snap2png.py               # RGB565 raw → PNG converter
```

---

## Panoramica dell'architettura

```mermaid
graph TD
    subgraph Host["PC host (Python)"]
        FA[flash_all.py]
        FF[flash_factory.py]
        GF[generate_font.py]
        S2P[snap2png.py]
    end

    subgraph Artifacts["Build / Artefatti binari"]
        BOOT[installer/bootloader.bin]
        PART[installer/partitions.bin]
        FACT[installer/factory.bin]
        FW[firmware.bin]
        CSV[partitions*.csv]
        TTF[Font TrueType .ttf]
        RAW[file .raw di snapshot]
    end

    subgraph Device["Dispositivo ESP32-S3"]
        FLASH[(SPI Flash)]
        UART[UART / bridge USB-UART]
    end

    subgraph Outputs["Output generati"]
        CSRC[fontWxH.c / .h]
        PNG[snapshot .png]
    end

    FA -- letture --> BOOT
    FA -- legge --> PART
    FA -- legge --> FACT
    FA -- legge --> FW
    FA -- legge l'offset da --> CSV
    FA -- esptool --> UART --> FLASH

    FF -- legge --> FACT
    FF -- legge l'offset da --> CSV
    FF -- esptool --> UART --> FLASH

    GF -- legge --> TTF
    GF -- scrive --> CSRC

    S2P -- legge --> RAW
    S2P -- scrive --> PNG
```

---

## Riferimento degli strumenti

### 1. `flash_all.py` — Utility di flash multi-modalità

#### Scopo

Orchestra tutti gli scenari di flash, dal primo avvio della scheda allo sviluppo iterativo del firmware. Tre modalità mutuamente esclusive coprono ogni caso d'uso.

#### Modalità di flash

| Flag | Caso d'uso | Cosa viene scritto |
|---|---|---|
| `--recovery` | Configurazione iniziale, ripristino dopo brick | bootloader + tabella delle partizioni + factory app |
| `--full --fw <bin>` | Installazione completa pulita | bootloader + tabella delle partizioni + factory app + firmware principale |
| `--fw <bin>` | Iterazione di sviluppo | solo firmware principale → `app0` a `0x20000` |

#### Mappa degli indirizzi di flash

```
SPI Flash (8 MB layout)
─────────────────────────────────────────────────────────────────
0x001000   bootloader.bin          (44 KB reserved space)
0x00C000   partitions.bin
0x010000   otadata
0x020000   app0   ← --fw / --full target
  ...
0x660000   filesystem partition
0x7A0000   factory.bin  ← offset auto-detected from partitions*.csv
```

> **Nota:** L'offset della partizione factory viene letto dinamicamente dal primo `partitions*.csv` corrispondente trovato nell'albero delle directory di lavoro. Il fallback fisso nel codice è `0x7A0000` (layout da 8 MB).

#### Logica di rilevamento automatico della porta

```mermaid
flowchart LR
    Start([inizio]) --> Check{--port indicata?}
    Check -- sì --> Use[usa la porta specificata]
    Check -- no --> Scan[list_ports.comports]
    Scan --> Keyword{CP210x / CH340 /\nCH910 / FTDI keyword\nin description?}
    Keyword -- sì --> First[prima porta corrispondente]
    Keyword -- no --> Fallback[prima porta dell'elenco]
    First --> Use
    Fallback --> Use
    Use --> Flash[esptool write_flash]
```

#### Parametri principali

| Parametro | Predefinito | Descrizione |
|---|---|---|
| `--port / -p` | rilevato automaticamente | Porta seriale (ad es. `/dev/ttyUSB0`, `COM3`) |
| `--baud` | `460800` | Velocità baud per il flash |
| `--fw / --firmware` | — | Percorso del binario del firmware principale (obbligatorio con `--full`) |
| `--fw-file` | — | Alias di `--fw` quando usato insieme a `--full` |

#### Esempi di utilizzo

```bash
# Restore a bricked device (no firmware needed)
python flash_all.py --recovery

# Complete clean install
python flash_all.py --full --fw build/pibot_pendant.bin

# Dev iteration: firmware only
python flash_all.py --fw build/pibot_pendant.bin

# Specify port explicitly
python flash_all.py --recovery --port /dev/ttyUSB0
python flash_all.py --full --fw build/pibot_pendant.bin --port COM3
```

---

### 2. `flash_factory.py` — Utility per il flash della partizione factory

#### Scopo

Utility dedicata per riflashare **solo** la partizione di recupero factory. Utile quando l'app factory è stata aggiornata in modo indipendente dal firmware principale, oppure quando è necessario un rapido aggiornamento dell'immagine di recupero senza interferire con il firmware in esecuzione in `app0`.

#### Individuazione dell'offset

Cerca tre pattern glob CSV in ordine:

```
partitions*.csv
boards/*/partitions*.csv
boards/*/*/partitions*.csv
```

Analizza ogni riga CSV cercando la colonna in cui il campo subtype è uguale a `factory` (senza distinzione tra maiuscole e minuscole) e restituisce il valore di offset corrispondente.

#### Parametri principali

| Parametro | Predefinito | Descrizione |
|---|---|---|
| `--port / -p` | rilevata automaticamente | Porta seriale |
| `--bin / -b` | `installer/factory.bin` | Binario da flashare |
| `--baud` | `460800` | Velocità baud per il flash |
| `--offset / -o` | automatico da CSV | Override manuale per l'offset della partizione |

#### Esempi di utilizzo

```bash
# Auto-detect everything
python flash_factory.py

# Specify port only
python flash_factory.py --port /dev/ttyUSB0

# Custom binary and offset
python flash_factory.py --bin my_factory.bin --offset 0x7A0000

# Override offset without a custom binary
python flash_factory.py --port COM4 --offset 0x7A0000
```

---

### 3. `generate_font/generate_font.py` — Generatore di font bitmap

#### Scopo

Converte un font TrueType in file sorgente C (`fontWxH.c` / `fontWxH.h`) che il livello di visualizzazione dell'app di fabbrica (`gfx.c`) utilizza per il rendering del testo. Vedi [esp32s3_8048s070c_factory_app_display](esp32s3_8048s070c_factory_app_display.md) per sapere come questi array vengono utilizzati da `gfx_draw_char` e `gfx_draw_string`.

#### Copertura dei caratteri

Intervallo ASCII stampabile **0x20 (spazio) – 0x7E (tilde)** — 95 caratteri in totale. I caratteri non stampabili ricorrono al glifo dello spazio a runtime.

#### Pipeline di generazione

```mermaid
flowchart TD
    A([inizio: WxH + font.ttf]) --> B[find_best_font_size\niterate pt size 6 to H+10\nfit glyph within W x H cell]
    B --> C[render_font\nPillow ImageDraw per char]
    C --> D[measure global ascent and descent\nacross all 95 chars]
    D --> E[y-center full glyph set\nwithin target cell height]
    E --> F[x-center each individual glyph\nwithin target cell width]
    F --> G[threshold: pixel greater than 127\nyields 1-bit per pixel]
    G --> H[pack bits MSB-first\nbytes_per_row = ceil of W divided by 8]
    H --> I[generate_c_files\nfontWxH.h + fontWxH.c]
    I --> J([fine])
```

#### Struttura dei file di output

**Intestazione (`fontWxH.h`)**
```c
#define FONT_WIDTH          W
#define FONT_HEIGHT         H
#define FONT_BYTES_PER_ROW  /* ceil(W / 8) */

const uint8_t *fontWxH_get_glyph(char c);
```

**Sorgente (`fontWxH.c`)**
```c
static const uint8_t font_data[][bytes_per_glyph] = {
    { 0x00, 0x00, ... },  /* 0x20 ' ' */
    { 0x00, 0x18, ... },  /* 0x21 '!' */
    ...                   /* 0x7E '~' */
};

const uint8_t *fontWxH_get_glyph(char c) {
    if (c < 0x20 || c > 0x7E) return font_data[0];  /* fallback: space */
    return font_data[c - 0x20];
}
```

#### Occupazione di memoria dei glifi

| Dimensione cella | Byte/riga | Byte/glifo | Totale (95 caratteri) |
|---|---|---|---|
| 6×12 | 1 | 12 | 1.140 byte |
| 8×16 | 1 | 16 | 1.520 byte |
| 10×20 | 2 | 40 | 3.800 byte |
| 16×32 | 2 | 64 | 6.080 byte |

Queste dimensioni rientrano comodamente nella flash dell'ESP32 e possono essere collocate in DRAM per un accesso veloce.

#### Rilevamento del font (senza il flag `--font`)

Cerca percorsi specifici del sistema operativo per un TTF monospazio (DejaVu Sans Mono, Liberation Mono, Menlo, Consolas, Courier New, Lucida Console). Esce con un messaggio di errore che indica come procedere se non ne trova nessuno.

#### Font consigliato

**Perfect DOS VGA 437** di Zeh Fernando (gratuito) offre la somiglianza più vicina all'aspetto CP437/DOS usato nell'interfaccia di fabbrica. Meglio usarlo con multipli di 8: `8x16`, `16x32`, `24x48`.  
Download: https://www.dafont.com/perfect-dos-vga-437.font

#### Parametri principali

| Posizionale / Flag | Descrizione |
|---|---|
| `<WxH>` | Dimensioni della cella, ad es. `8x16`, `10x20` (intervallo: 4–32 in larghezza, 6–64 in altezza) |
| `[output_dir]` | Directory per i file di output `.h` / `.c` (predefinito: `.`) |
| `--font <path.ttf>` | Sostituisce il file del font; rileva automaticamente il monospazio di sistema se omesso |

#### Esempi di utilizzo

```bash
# 8×16 with auto-detected font, output to current directory
python generate_font.py 8x16 .

# 8×16 with CP437 DOS font, output into ./main
python generate_font.py 8x16 ./main --font "Perfect DOS VGA 437.ttf"

# Smaller 6×12 font into ./main
python generate_font.py 6x12 ./main

# Large font with an explicit system path
python generate_font.py 10x20 ./main --font /usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf
```

---

### 4. `raw2png/snap2png.py` — Convertitore di snapshot RGB565

#### Scopo

Decodifica i file snapshot binari catturati dall'app di fabbrica in esecuzione (`gfx_snapshot_begin` / `gfx_snapshot_end` / `snap_write` in [esp32s3_8048s070c_factory_app_display](esp32s3_8048s070c_factory_app_display.md)) e scrive immagini PNG standard. Supporta la conversione di file singoli e in batch, consentendo il controllo qualità visivo, le catture per la documentazione e la debug del layout dell'interfaccia durante i test di fabbrica.

#### Formato del file grezzo

```
Offset    Size       Field
───────   ────────   ────────────────────────────────────────────
0         4 bytes    Width  (uint32, little-endian)
4         4 bytes    Height (uint32, little-endian)
8         W×H×2 B    Pixel data (RGB565, row-major, little-endian)
```

#### Conversione RGB565 → RGB888

```mermaid
flowchart LR
    IN["pixel RGB565 a 16 bit"] --> R["R5 = bit 15:11\nR8 = R5 shl 3 OR R5 shr 2"]
    IN --> G["G6 = bit 10:5\nG8 = G6 shl 2 OR G6 shr 4"]
    IN --> B["B5 = bit 4:0\nB8 = B5 shl 3 OR B5 shr 2"]
    R --> OUT["Tupla RGB PIL\n(R8, G8, B8)"]
    G --> OUT
    B --> OUT
```

La formula `(channel << upshift) | (channel >> downshift)` replica i bit più significativi nei bit meno significativi liberati, producendo l'approssimazione a 8 bit più vicina senza una tabella di ricerca.

#### Parametri principali

| Parametro | Descrizione |
|---|---|
| `files` (posizionale) | Uno o più file `.raw`; espansione glob della shell supportata |
| `-o / --output` | Nome del file di output personalizzato (solo modalità a file singolo) |

#### Nome del file di output

Senza `-o`, il nome del file di output rispecchia quello in ingresso con l'estensione sostituita da `.png` (ad esempio, `snap000.raw` → `snap000.png`).

#### Esempi di utilizzo

```bash
# Single file
python snap2png.py snap000.raw

# Batch convert all snapshots in current directory
python snap2png.py snap*.raw

# Custom output name (single file only)
python snap2png.py snap000.raw -o screenshot.png
```

---

## Mappa delle interazioni tra i componenti

```mermaid
flowchart TD
    subgraph Factory_App["Factory App - sul dispositivo"]
        GFX["gfx.c\ngfx_snapshot_begin / end\nsnap_write"]
        SD["sdcard.c\nsdcard_mount / unmount"]
    end

    subgraph Tools["esp32s3_8048s070c_factory_app_tools - host"]
        FA[flash_all.py]
        FF[flash_factory.py]
        GF[generate_font.py]
        S2P[snap2png.py]
    end

    subgraph BuildOutput["Artefatti di build"]
        BINS["installer/bootloader.bin\ninstaller/partitions.bin\ninstaller/factory.bin"]
        CSV["partitions*.csv"]
        FNT["fontWxH.c / fontWxH.h"]
    end

    subgraph SnapshotFlow["Flusso di lavoro snapshot"]
        RAW["snap*.raw su scheda SD"]
        PNG["snap*.png su host"]
    end

    BINS --> FA
    BINS --> FF
    CSV --> FA
    CSV --> FF

    FA -- "esptool tramite UART" --> Device[(ESP32-S3\nFlash SPI)]
    FF -- "esptool tramite UART" --> Device

    GF -- genera --> FNT
    FNT -- "compilato in app factory" --> Factory_App

    GFX -- "scrive pixel grezzi" --> SD --> RAW
    RAW -- "copia su host" --> S2P
    S2P -- converte --> PNG
```

---

## Dipendenze Python

| Strumento | Pacchetto | Installazione |
|---|---|---|
| `flash_all.py` | `esptool`, `pyserial` | `pip install esptool pyserial` |
| `flash_factory.py` | `esptool`, `pyserial` | `pip install esptool pyserial` |
| `generate_font.py` | `Pillow` | `pip install pillow` |
| `snap2png.py` | `Pillow` | `pip install pillow` |

Tutti gli strumenti richiedono **Python 3.6+** e vengono eseguiti solo sull'host: per la generazione dei font e la conversione degli snapshot non sono necessari ESP-IDF né una connessione al dispositivo.

---

## Flusso di lavoro end-to-end

```mermaid
sequenceDiagram
    participant Dev as Sviluppatore
    participant GF as generate_font.py
    participant Build as idf.py build
    participant FA as flash_all.py
    participant FF as flash_factory.py
    participant S2P as snap2png.py

    Note over Dev,S2P: Avvio iniziale della scheda
    Dev->>GF: python generate_font.py 8x16 ./main
    GF-->>Build: font8x16.c / font8x16.h
    Dev->>Build: idf.py build (factory + firmware)
    Build-->>FA: installer/*.bin + partitions.csv
    Dev->>FA: python flash_all.py --full --fw firmware.bin
    FA-->>Dev: dispositivo con app factory + firmware in esecuzione

    Note over Dev,S2P: Solo aggiornamento della partizione factory
    Dev->>Build: Solo ricompilazione dell'app factory
    Dev->>FF: python flash_factory.py
    FF-->>Dev: partizione di fabbrica aggiornata, firmware intatto

    Note over Dev,S2P: QA visivo degli snapshot
    Dev->>Dev: genera uno snapshot dall'interfaccia touch del dispositivo
    Dev->>S2P: python snap2png.py snap*.raw
    S2P-->>Dev: snap*.png pronti per l'ispezione
```

---

## Moduli correlati

| Modulo | Relazione |
|---|---|
| [esp32s3_8048s070c_factory_app](esp32s3_8048s070c_factory_app.md) | Principale — app factory completa per questa scheda |
| [esp32s3_8048s070c_factory_app_main](esp32s3_8048s070c_factory_app_main.md) | Loop principale — gestisce il menu, attiva le azioni di snapshot |
| [esp32s3_8048s070c_factory_app_display](esp32s3_8048s070c_factory_app_display.md) | Livello GFX — produce i file snapshot `.raw`; consuma gli array dei font da `generate_font.py` |
| [esp32s3_8048s070c_factory_app_storage](esp32s3_8048s070c_factory_app_storage.md) | Scheda SD — supporto di archiviazione fisico per i file snapshot `.raw` |
| [esp32s3_8048s070c_bsp](esp32s3_8048s070c_bsp.md) | BSP — inizializzazione hardware a livello di scheda usata dal firmware principale |
| [pibot_pendant_v1_0_factory_app_tools](pibot_pendant_v1_0_factory_app_tools.md) | Set di strumenti identico per la scheda PiBot Pendant v1.0 |
| [tools_build_scripts](tools_build_scripts.md) | Risorse a livello di progetto e toolchain di build (ambito distinto) |
