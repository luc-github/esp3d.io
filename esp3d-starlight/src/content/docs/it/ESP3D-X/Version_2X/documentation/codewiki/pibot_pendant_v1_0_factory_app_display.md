---
title: "pibot_pendant_v1_0_factory_app_display"
---

# pibot_pendant_v1_0_factory_app_display

Sottosistema display per l'applicazione di fabbrica PiBot Pendant V1.0. Fornisce uno stack a due livelli — un'API di disegno (`gfx.c`) che si appoggia a un driver SPI ILI9341 minimale (`ili9341.c`) — che l'applicazione di fabbrica usa per renderizzare la sua interfaccia menu interattiva, gli indicatori di avanzamento e le schermate di diagnostica. Un sottossistema di snapshot facoltativo (compilato quando `ENABLE_SNAPSHOT` è definito) invia ogni frame renderizzato a un file grezzo sulla scheda SD, così che lo strumento `snap2png.py` possa produrre una traccia di audit in PNG dei risultati dei test di fabbrica.

---

## Indice

1. [Panoramica dell'architettura](#panoramica-dellarchitettura)
2. [Descrizione dei componenti](#descrizione-dei-componenti)
   - [gfx.c — Livello di astrazione grafica](#gfxc--livello-di-astrazione-grafica)
   - [ili9341.c — Driver display SPI ILI9341](#ili9341c--driver-spi-del-display-ili9341)
3. [Riferimento dell'API](#riferimento-api)
   - [API di disegno (gfx.h)](#api-di-disegno-gfxh)
   - [API del driver (ili9341.h)](#api-del-driver-ili9341h)
4. [Flusso dei dati](#flusso-dei-dati)
   - [Percorso di rendering normale](#percorso-di-rendering-normale)
   - [Percorso di acquisizione snapshot](#percorso-di-cattura-dello-snapshot)
5. [Formato del file snapshot](#formato-del-file-snapshot)
6. [Sequenza di inizializzazione ILI9341](#sequenza-di-inizializzazione-ili9341)
7. [Progettazione della memoria](#progettazione-della-memoria)
8. [Configurazione hardware](#configurazione-hardware)
9. [Codifica dei colori e ordine dei byte](#codifica-dei-colori-e-ordine-dei-byte)
10. [Relazioni tra i moduli](#relazioni-tra-i-moduli)

---

## Panoramica dell'architettura

Il modulo è uno stack display autonomo, isolato dal sistema UI basato su LVGL del firmware principale. Funziona interamente nel contesto del singolo task dell'applicazione di fabbrica: niente LVGL, niente callback DMA, niente code FreeRTOS. Tutte le trasmissioni SPI usano polling sincrono (`spi_device_polling_transmit`).

```mermaid
graph TD
    subgraph Factory_App["Applicazione di fabbrica (pibot_pendant_v1_0_factory_app)"]
        MAIN["main.c\n(draw_header, draw_menu,\ndraw_progress, …)"]
    end

    subgraph Display_Module["pibot_pendant_v1_0_factory_app_display"]
        GFX["gfx.c\nLivello di astrazione grafica\n───────────────────────\ngfx_clear / gfx_draw_char\ngfx_draw_string / gfx_hline\ngfx_vline / gfx_rect\ngfx_fill_rect"]
        SNAP["Sottosistema snapshot\n(ENABLE_SNAPSHOT)\n───────────────────────\ngfx_snapshot_begin/end\nsnap_write"]
        ILI["ili9341.c\nDriver SPI ILI9341\n───────────────────────\nili9341_init / ili9341_flush\nili9341_backlight\nlcd_cmd / lcd_data"]
    end

    subgraph HW["Hardware"]
        SPI["ESP-IDF SPI Master\n(modalità polling)"]
        TFT["ILI9341 TFT\n240×320 RGB565"]
        SD["Scheda SD\n(file snapshot)"]
    end

    MAIN -->|"chiamate gfx_*"| GFX
    GFX -->|"wrapper gfx_flush()"| ILI
    GFX -.->|"snap_write()\n[se acquisizione in corso]"| SNAP
    SNAP -.->|"fwrite()"| SD
    ILI -->|"spi_device_polling_transmit"| SPI
    SPI -->|"MOSI/CLK/CS/DC"| TFT
```

### Responsabilità dei livelli

| Livello | File | Ruolo |
|-------|------|------|
| **API di disegno** | `gfx.c` | Primitive a livello di pixel; gestione del byte-swap; tee dello snapshot |
| **Driver hardware** | `ili9341.c` | Configurazione del bus SPI; sequenze di registri ILI9341; trasferimento a chunk |
| **Dati del font** | `font8x16.h` | Font bitmap 8×16 incorporato, accessibile tramite `font8x16_get_glyph()` |
| **Configurazione dei pin** | `hw_config.h` | Macro `TFT_*` GPIO/SPI; `SCREEN_WIDTH/HEIGHT/ROTATION` |

---

## Descrizione dei componenti

### gfx.c — Livello di astrazione grafica

`gfx.c` fornisce il vocabolario completo di disegno usato dal renderer dell'interfaccia dell'applicazione di fabbrica. Le priorità di progettazione sono:

- **Nessuna allocazione dinamica** nel percorso di disegno critico: un `static uint16_t line_buf[SCREEN_WIDTH]` viene riutilizzato in tutte le operazioni di disegno, riempimento e cancellazione di righe.
- **Byte-swap uniforme**: ogni valore di colore viene convertito con byte-swap dall'endianness host all'endianness big SPI (il formato sul filo dell'ILI9341) una sola volta, prima di essere scritto in `line_buf` o `char_buf`.
- **Tee dello snapshot trasparente**: il singolo wrapper interno `gfx_flush()` chiama sia `ili9341_flush()` sia (in caso di acquisizione) `snap_write()`, quindi nessun punto di chiamata di disegno deve essere a conoscenza dell'acquisizione snapshot.

`gfx_init()` è volutamente vuoto. Il driver ILI9341 deve essere inizializzato separatamente tramite `ili9341_init()` prima di qualsiasi chiamata di disegno.

#### Sottosistema snapshot (`ENABLE_SNAPSHOT`)

Quando `ENABLE_SNAPSHOT` è definito in fase di compilazione, `gfx.c` acquisisce un tee del framebuffer su file:

- `gfx_snapshot_begin(filepath)` apre un file, scrive un header di 8 byte e precompila la regione dei pixel con zeri (nero). Il chiamante deve poi eseguire un **ridisegno completo dello schermo** per popolare il file.
- Ogni chiamata successiva a `gfx_flush()` scrive i propri dati pixel nel file aperto tramite `snap_write()`, invertendo di nuovo i byte dall'endianness big SPI al RGB565 nativo.
- `gfx_snapshot_end()` chiude il file.
- `snap_write()` usa `fseek` per posizionare ogni riga all'offset corretto nel file (`SNAP_HEADER_SIZE + (row * SCREEN_WIDTH + x0) * 2`), consentendo agli aggiornamenti di regioni parziali di finire nella riga corretta senza richiedere un buffer di lavoro completo.

Il file snapshot grezzo viene consumato offline dallo script `snap2png.py` di [`pibot_pendant_v1_0_factory_app_tools`](pibot_pendant_v1_0_factory_app_tools.md), che legge le dimensioni dall'header e converte il flusso di pixel RGB565 in un PNG standard.

---

### ili9341.c — Driver SPI del display ILI9341

`ili9341.c` è un driver SPI minimale, destinato solo alla fabbrica, per il controller TFT ILI9341. Non usa il driver hardware condiviso di [`display_spi_drivers`](display_drivers_spi.md); fornisce invece un'implementazione essenziale e autonoma, adatta all'ambiente di fabbrica (niente LVGL, nessuna astrazione dell'API dei pannelli LCD ESP).

**Scelte di progettazione principali:**

- Usa `spi_device_polling_transmit`: sincrono, senza dipendenze da callback DMA, con latenza prevedibile in un contesto a singolo task non sensibile al RTOS.
- Esegue `spi_bus_free()` prima di `spi_bus_initialize()` per gestire il caso in cui la periferica SPI2 mantenga dello stato dopo il reset software del firmware precedente.
- I dati dei pixel vengono inviati in **chunk di 4096 byte** per restare entro i limiti di dimensione dei trasferimenti DMA SPI.
- La retroilluminazione viene mantenuta spenta (`gpio_set_level(TFT_LED, 0)`) durante `ili9341_init()` per evitare che l'utente veda frame di inizializzazione parziali; il chiamante la abilita successivamente con `ili9341_backlight(true)`.
- L'inversione del display (`0x21`) è abilitata per impostazione predefinita perché la maggior parte dei pannelli ILI9341 la richiede per una resa dei colori corretta. Un commento nel sorgente guida chi esegue il porting hardware e incontra colori invertiti.
- Il GPIO DC (Data/Command) è controllato direttamente da `lcd_cmd()` (DC=0) e `lcd_data()` (DC=1) prima di ogni transazione SPI.

---

## Riferimento API

### API di disegno (gfx.h)

Tutte le coordinate sono in pixel relative all'angolo in alto a sinistra `(0, 0)`. Tutte le funzioni applicano un clipping silenzioso ai limiti dello schermo: nessuna chiamata produce un trasferimento SPI fuori dai limiti.

| Funzione | Firma | Descrizione |
|----------|-----------|-------------|
| `gfx_init` | `void gfx_init(void)` | Segnaposto; attualmente un'operazione nulla. Chiamare `ili9341_init()` separatamente prima di disegnare. |
| `gfx_clear` | `void gfx_clear(uint16_t color)` | Riempie l'intero schermo con un colore RGB565 uniforme. Esegue il rendering riga per riga usando `line_buf`. |
| `gfx_draw_char` | `void gfx_draw_char(int x, int y, char c, uint16_t fg, uint16_t bg)` | Disegna un singolo carattere 8×16 in `(x, y)` con i colori di primo piano e di sfondo. I caratteri non stampabili vengono sostituiti con `?`. |
| `gfx_draw_string` | `void gfx_draw_string(int x, int y, const char *str, uint16_t fg, uint16_t bg)` | Disegna una stringa terminata da nullo da sinistra a destra. Si ferma quando il carattere successivo supererebbe `SCREEN_WIDTH`. |
| `gfx_hline` | `void gfx_hline(int x, int y, int w, uint16_t color)` | Disegna una linea orizzontale di larghezza `w` a partire da `(x, y)`. |
| `gfx_vline` | `void gfx_vline(int x, int y, int h, uint16_t color)` | Disegna una linea verticale di altezza `h` a partire da `(x, y)`. Invia un pixel per ogni chiamata di flush. |
| `gfx_rect` | `void gfx_rect(int x, int y, int w, int h, uint16_t color)` | Disegna il contorno di un rettangolo vuoto usando quattro chiamate di disegno di linee. |
| `gfx_fill_rect` | `void gfx_fill_rect(int x, int y, int w, int h, uint16_t color)` | Disegna un rettangolo pieno, riga per riga usando `line_buf`. |
| `gfx_snapshot_begin` | `bool gfx_snapshot_begin(const char *filepath)` | *(Richiede `ENABLE_SNAPSHOT`)* Apre un file di acquisizione grezza. Restituisce `false` se l'acquisizione è già in corso o il file non può essere creato. |
| `gfx_snapshot_end` | `bool gfx_snapshot_end(void)` | *(Richiede `ENABLE_SNAPSHOT`)* Chiude il file di acquisizione. Restituisce `false` se l'acquisizione non è in corso. |
| `gfx_snapshot_is_capturing` | `bool gfx_snapshot_is_capturing(void)` | *(Richiede `ENABLE_SNAPSHOT`)* Restituisce `true` se un file snapshot è attualmente aperto. |

### API del driver (ili9341.h)

| Funzione | Firma | Descrizione |
|----------|-----------|-------------|
| `ili9341_init` | `esp_err_t ili9341_init(void)` | Configura i pin GPIO, inizializza il bus e il dispositivo SPI, esegue la sequenza di avvio dell'ILI9341. Restituisce `ESP_OK` in caso di successo. |
| `ili9341_backlight` | `void ili9341_backlight(bool on)` | Abilita (`true`) o disabilita (`false`) il GPIO della retroilluminazione del TFT. |
| `ili9341_flush` | `void ili9341_flush(uint16_t x0, uint16_t y0, uint16_t x1, uint16_t y1, const uint16_t *data, size_t len)` | Imposta la finestra di indirizzi di colonna/riga e trasmette `len` pixel RGB565 in chunk di 4096 byte. I dati devono già essere in ordine di byte big-endian SPI. |

Le funzioni statiche `lcd_cmd()`, `lcd_data()` e `lcd_data_byte()` sono interne a `ili9341.c` e non fanno parte dell'interfaccia pubblica.

---

## Flusso dei dati

### Percorso di rendering normale

```mermaid
sequenceDiagram
    participant M as main.c
    participant G as gfx.c
    participant I as ili9341.c
    participant S as ESP-IDF SPI
    participant D as ILI9341 TFT

    M->>G: gfx_fill_rect(x, y, w, h, color)
    loop per ogni riga
        G->>G: byte-swap del colore in line_buf[w]
        G->>G: gfx_flush(x, y+row, x+w-1, y+row, line_buf, w)
        G->>I: ili9341_flush(x0, y0, x1, y1, data, len)
        I->>S: lcd_cmd(0x2A) - indirizzo colonna
        I->>S: lcd_data(col_data, 4)
        I->>S: lcd_cmd(0x2B) - indirizzo riga
        I->>S: lcd_data(row_data, 4)
        I->>S: lcd_cmd(0x2C) - scrittura in memoria
        loop blocchi di 4096 byte
            I->>S: spi_device_polling_transmit(chunk)
            S->>D: MOSI/CLK/CS/DC
        end
    end
```

### Percorso di cattura dello snapshot

```mermaid
sequenceDiagram
    participant M as main.c
    participant G as gfx.c
    participant I as ili9341.c
    participant SD as File della scheda SD

    M->>G: gfx_snapshot_begin("/sdcard/snap_001.raw")
    G->>SD: fopen() → scrive header di 8 byte → pre-imposta a zero (nero)
    G-->>M: true

    note over M: Inizia il ridisegno a schermo intero

    loop a ogni draw call
        M->>G: gfx_*(…)
        G->>G: gfx_flush(x0, y0, x1, y1, data, n)
        G->>I: ili9341_flush(…) - display aggiornato
        G->>G: snap_write(x0, y0, x1, y1, data_swapped, n)
        G->>SD: fseek all'offset della riga → annulla lo swap dei byte → fwrite dei pixel
    end

    M->>G: gfx_snapshot_end()
    G->>SD: fclose()
    G-->>M: true

    note over SD: File raw pronto per snap2png.py
```

---

## Formato del file snapshot

Il file snapshot grezzo prodotto da `gfx_snapshot_begin` / `gfx_snapshot_end` ha il seguente layout binario:

```
Offset   Size     Type          Description
──────   ────     ────          ───────────
0        4        uint32 LE     Screen width  (e.g. 240)
4        4        uint32 LE     Screen height (e.g. 320)
8        w×h×2   uint16[]      RGB565 pixels, native endian, row-major
                               Row 0 (top) → Row h-1 (bottom)
                               Each row: pixel[0] (left) → pixel[w-1] (right)
```

**Dimensione totale del file** (display 240×320): `8 + 240 × 320 × 2 = 153,608 bytes`

La funzione `snap_write()` inverte lo scambio di byte SPI big-endian applicato dalle funzioni di disegno di `gfx.c` prima di scrivere nel file, quindi i valori memorizzati sono RGB565 in endianness nativa, come atteso dagli strumenti di immagine standard.

Lo script `snap2png.py` di [`pibot_pendant_v1_0_factory_app_tools`](pibot_pendant_v1_0_factory_app_tools.md) legge questo formato e produce un file PNG standard.

---

## Sequenza di inizializzazione ILI9341

`ili9341_init()` configura GPIO e SPI prima di eseguire la sequenza di registri di avvio dell'ILI9341:

```mermaid
flowchart TD
    A["Configurazione GPIO\nPin DC + pin LED come OUTPUT\nRetroilluminazione OFF durante l'inizializzazione"] --> B
    B["spi_bus_free(TFT_HOST)\nAzzera lo stato SPI residuo del firmware precedente"] --> C
    C["spi_bus_initialize(TFT_HOST)\nmax_transfer_sz = SCREEN_WIDTH × SCREEN_HEIGHT × 2"] --> D
    D["spi_bus_add_device()\nspeed = TFT_SPI_FREQ_HZ, CS = TFT_CS"] --> E
    E["CMD 0x01 - Reset software\n⏱ attesa 150 ms"] --> F
    F["CMD 0x11 - Uscita dal sleep\n⏱ attesa 120 ms"] --> G
    G["CMD 0x3A + 0x55\nFormato pixel = 16-bit RGB565"] --> H
    H["CMD 0x21 - Inversione display ON\nNecessaria per colori corretti sulla maggior parte dei pannelli ILI9341\nCambia in 0x20 se i colori sembrano invertiti"] --> I
    I["CMD 0x36 + rotation_map[SCREEN_ROTATION]\nMemory Access Control - imposta l'orientamento"] --> J
    J["CMD 0x29 - Display ON\n⏱ attesa 50 ms"] --> K
    K["Inizializzazione completata\nIl chiamante invoca ili9341_backlight(true)"]
```

**Mappa di rotazione (byte MADCTL tramite `SCREEN_ROTATION`):**

| `SCREEN_ROTATION` | MADCTL | Orientamento |
|:-----------------:|--------|-------------|
| 0 | `0x28` | Orizzontale |
| 1 | `0x48` | Verticale |
| 2 | `0xE8` | Orizzontale invertito |
| 3 | `0x88` | Verticale invertito |

---

## Progettazione della memoria

Questo modulo è progettato per funzionare entro il budget DRAM limitato dell'applicazione di serie (nessuno stack WiFi, nessun Bluetooth, ma pur sempre un ESP32 con risorse limitate).

```mermaid
graph LR
    subgraph Static_BSS["Static / BSS - costo zero dell'heap"]
        LB["line_buf[SCREEN_WIDTH]\n240 × 2 = 480 byte\nRiutilizzato in tutte le chiamate di disegno"]
        SF["s_snap_file  FILE*\nSolo ENABLE_SNAPSHOT"]
        SH["spi_dev  spi_device_handle_t"]
    end

    subgraph Stack["Stack - allocato per chiamata, liberato al ritorno"]
        CB["char_buf[FONT_WIDTH × FONT_HEIGHT]\n8 × 16 × 2 = 256 byte\nSolo gfx_draw_char"]
        TX["spi_transaction_t  ~32 byte\nloop interno di ili9341_flush"]
    end
```

**Vincoli principali rispettati:**

- Nessun `malloc()` / `new` in alcun percorso di disegno.
- `char_buf` (256 byte) è la più grande allocazione sullo stack per chiamata; rientra nel limite sicuro di 512 byte definito nelle linee guida sulla memoria del progetto.
- `line_buf` è una variabile statica di livello modulo — lo stesso buffer viene riutilizzato per ogni riga di ogni operazione di riempimento o cancellazione, eliminando sia il sovraccarico di allocazione sia il rischio di frammentazione.
- `snap_write()` usa `fseek`/`fwrite` in un ciclo stretto per pixel senza buffer intermedio nell'heap; il buffering interno della scheda SD gestisce l'efficienza delle operazioni di I/O.

---

## Configurazione hardware

Tutte le assegnazioni dei pin e la geometria del display vengono risolte a tempo di compilazione da `hw_config.h`. L'applicazione di serie non supporta la riconfigurazione a runtime.

| Macro | Scopo |
|-------|---------|
| `TFT_HOST` | Host SPI dell'ESP32 (`SPI2_HOST` / `SPI3_HOST`) |
| `TFT_MOSI` | GPIO: SPI Master-Out (dati verso il display) |
| `TFT_MISO` | GPIO: SPI Master-In (tipicamente `-1`; il display è in sola scrittura) |
| `TFT_CLK` | GPIO: Clock SPI |
| `TFT_CS` | GPIO: Chip Select (attivo basso) |
| `TFT_DC` | GPIO: selezione Dati/Comando (basso = comando, alto = dati) |
| `TFT_LED` | GPIO: abilitazione della retroilluminazione |
| `TFT_SPI_FREQ_HZ` | Frequenza del clock SPI in Hz |
| `SCREEN_WIDTH` | Larghezza del display in pixel (ad es. 240) |
| `SCREEN_HEIGHT` | Altezza del display in pixel (ad es. 320) |
| `SCREEN_ROTATION` | Indice di rotazione 0–3 (vedi la mappa di rotazione sopra) |
| `FONT_WIDTH` | Larghezza della cella di carattere in pixel (8) |
| `FONT_HEIGHT` | Altezza della cella di carattere in pixel (16) |
| `FONT_BYTES_PER_ROW` | Byte per riga di glyph nella bitmap `font8x16` |

Per lo schema elettrico completo e la mappatura dei pin, consulta la [Documentazione hardware del PiBot CNC Pendant](https://github.com/luc-github/ESP3D-X/blob/main/docs/hardware/pibot-cnc-pendant-hardware-documentation.md).

---

## Codifica dei colori e ordine dei byte

Comprendere la pipeline di byte-swap è importante quando si legge o si modifica il codice di rendering:

```mermaid
flowchart LR
    APP["Colore dell'applicazione\nRGB565 endianness host\nes. 0xF800 = rosso"]
    -->|"(c >> 8) | (c << 8)\nbyte-swap in gfx.c"| BUF
    BUF["Buffer SPI / line_buf\nRGB565 big-endian\nes. 0x00F8 = rosso sul bus"]
    -->|"ili9341_flush()\nLinea MOSI"| PANEL
    PANEL["Pannello ILI9341\ndecodifica correttamente RGB565\nmostra il pixel rosso"]

    BUF -->|"snap_write()\n(sw >> 8) | (sw << 8)\nun-swap"| FILE
    FILE["File snapshot grezzo\nRGB565 endianness nativa\npronto per snap2png.py"]
```

- **Ogni colore viene scambiato a byte esattamente una volta** all'interno di `gfx.c` prima di entrare in `line_buf` o `char_buf`.
- `ili9341_flush()` riceve dati già scambiati e li trasmette verbatim via SPI.
- `snap_write()` riceve i dati scambiati da `gfx_flush()` e **li ri-inverte** prima di scriverli nel file, ripristinando il RGB565 in endian nativo adatto agli strumenti di elaborazione offline.

---

## Relazioni tra i moduli

```mermaid
graph TB
    subgraph Parent["pibot_pendant_v1_0_factory_app"]
        DISP["pibot_pendant_v1_0_factory_app_display\n(questo modulo)"]
        MAIN_MOD["pibot_pendant_v1_0_factory_app_main"]
        INPUT["pibot_pendant_v1_0_factory_app_input"]
        STORAGE["pibot_pendant_v1_0_factory_app_storage"]
        TOOLS["pibot_pendant_v1_0_factory_app_tools"]
    end

    MAIN_MOD -->|"chiamate di disegno gfx_*"| DISP
    DISP -.->|"file .raw di snapshot\n(ENABLE_SNAPSHOT)"| STORAGE
    TOOLS -.->|"snap2png.py legge\ni file snapshot raw"| STORAGE
    INPUT -->|"eventi di pulsante/touch\ninnescano il ridisegno dell'interfaccia"| MAIN_MOD

    subgraph Bootloader["pibot_pendant_v1_0_bootloader"]
        BL["custom_bootloader/hooks.c\nAvvia l'app di fabbrica"]
    end
    BL --> MAIN_MOD

    subgraph HWDrivers["Hardware_Peripheral_Drivers"]
        SHARED_ILI["display_spi_drivers\nDriver ILI9341 condiviso\nper il firmware principale"]
    end

    DISP -.->|"implementazione parallela\nsolo per la versione di fabbrica, senza LVGL"| SHARED_ILI
```

**Riepilogo delle relazioni:**

| Modulo correlato | Relazione |
|---------------|-------------|
| [`pibot_pendant_v1_0_factory_app_main`](pibot_pendant_v1_0_factory_app_main.md) | Consumatore principale — tutte le funzioni `draw_*` in `main.c` chiamano l'API `gfx_*` di questo modulo |
| [`pibot_pendant_v1_0_factory_app_input`](pibot_pendant_v1_0_factory_app_input.md) | Modulo gemello — gli eventi di pulsanti/touch/encoder innescano il ridisegno del display tramite `main.c` |
| [`pibot_pendant_v1_0_factory_app_storage`](pibot_pendant_v1_0_factory_app_storage.md) | Destinazione di output degli snapshot — la scheda SD deve essere montata tramite `sdcard_mount()` prima di chiamare `gfx_snapshot_begin()` |
| [`pibot_pendant_v1_0_factory_app_tools`](pibot_pendant_v1_0_factory_app_tools.md) | Consumatore offline — `snap2png.py` converte i file `.raw` grezzi prodotti da questo modulo in immagini PNG |
| [`pibot_pendant_v1_0_bootloader`](pibot_pendant_v1_0_bootloader.md) | Avvia l'app factory che inizializza questo sottosistema del display |
| [`display_spi_drivers`](display_drivers_spi.md) | Implementazione parallela — il firmware principale usa il driver ILI9341 condiviso dell'API pannello ESP LCD; l'app factory usa la propria versione leggera, senza dipendenza da LVGL |
| [`pibot_pendant_v1_0_bsp`](pibot_pendant_v1_0_bsp.md) | Livello BSP che gestisce lo stesso display fisico con LVGL nel firmware principale — percorso di codice diverso, stesso hardware |

> **Importante:** questo modulo fa parte **solo del firmware factory**. **Non è collegato** al firmware principale della pulsantiera. Lo stack del display del firmware principale usa LVGL con il driver del pannello [`display_spi_drivers`](display_drivers_spi.md) tramite il BSP [`pibot_pendant_v1_0_bsp`](pibot_pendant_v1_0_bsp.md). Consulta [`docs/architecture/display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) per il confronto completo dell'architettura dei driver del display tra il firmware factory e quello principale.
