---
title: "esp32s3_bzm_tft35_gt911_factory_app_display"
---

# esp32s3_bzm_tft35_gt911_factory_app_display

Sottosistema display per l'applicazione di recupero Factory sulla scheda **ESP32-S3 BZM TFT 3.5"** (variante con touch capacitivo GT911). Fornisce uno stack a due livelli — un'API di disegno (`gfx.c`) che si appoggia a un driver SPI standalone minimale ST7796 (`st7796.c`) — che l'applicazione factory utilizza per renderizzare la sua interfaccia a menu interattivo, gli indicatori di avanzamento e le schermate diagnostiche. Un sottosistema di snapshot opzionale (compilato quando `ENABLE_SNAPSHOT` è definito) invia una copia di ogni frame renderizzato a un file grezzo sulla scheda SD, così che lo strumento `snap2png.py` possa produrre una traccia di verifica in PNG.

---

## Indice

1. [Panoramica dell'architettura](#panoramica-dellarchitettura)
2. [Descrizione dei componenti](#descrizione-dei-componenti)
   - [gfx.c — Livello di astrazione grafica](#gfxc--livello-di-astrazione-grafica)
   - [st7796.c — Driver display SPI ST7796](#st7796c--driver-spi-del-display-st7796)
3. [Riferimento API](#riferimento-dellapi)
   - [API di disegno (gfx.h)](#drawing-api-gfxh)
   - [API del driver (st7796.h)](#api-del-driver-st7796h)
4. [Flusso dei dati](#flusso-dei-dati)
   - [Percorso di rendering normale](#percorso-di-rendering-normale)
   - [Percorso di acquisizione snapshot](#percorso-di-acquisizione-snapshot)
5. [Formato del file snapshot](#formato-del-file-di-snapshot)
6. [Sequenza di inizializzazione ST7796](#sequenza-di-inizializzazione-st7796)
7. [Progettazione della memoria](#progettazione-della-memoria)
8. [Configurazione hardware](#configurazione-hardware)
9. [Codifica dei colori e ordine dei byte](#codifica-dei-colori-e-ordine-dei-byte)
10. [Relazioni tra i moduli](#relazioni-tra-i-moduli)

---

## Panoramica dell'architettura

Il modulo è uno stack display autonomo, isolato dal sistema UI basato su LVGL del firmware principale. Funziona interamente nel contesto del singolo task dell'applicazione factory: nessun LVGL, nessuna callback DMA, nessuna coda FreeRTOS. Tutte le trasmissioni SPI usano polling sincrono (`spi_device_polling_transmit`).

```mermaid
graph TD
    subgraph Factory_App["Applicazione di fabbrica (esp32s3_bzm_tft35_gt911_factory_app)"]
        MAIN["main.c\n(draw_header, draw_menu,\ndraw_progress, …)"]
    end

    subgraph Display_Module["esp32s3_bzm_tft35_gt911_factory_app_display"]
        GFX["gfx.c\nLivello di astrazione grafica\n───────────────────────\ngfx_clear / gfx_draw_char\ngfx_draw_string / gfx_hline\ngfx_vline / gfx_rect\ngfx_fill_rect"]
        SNAP["Sottosistema snapshot\n(ENABLE_SNAPSHOT)\n───────────────────────\ngfx_snapshot_begin/end\nsnap_write"]
        ST77["st7796.c\nDriver SPI ST7796\n───────────────────────\nst7796_init / st7796_flush\nst7796_backlight\nlcd_cmd / lcd_data"]
    end

    subgraph HW["Hardware"]
        SPI["ESP-IDF SPI Master\n(modalità polling, SPI3_HOST)"]
        TFT["ST7796 TFT\n320×480 RGB565\n(modalità verticale)"]
        SD["Scheda SD\n(file snapshot)"]
        FONT["font11x21\nfont bitmap 11×21"]
    end

    MAIN -->|"chiamate gfx_*"| GFX
    GFX -->|"gfx_flush() wrapper"| ST77
    GFX -.->|"snap_write()\n[se cattura]"| SNAP
    SNAP -.->|"fwrite()"| SD
    GFX --> FONT
    ST77 -->|"spi_device_polling_transmit"| SPI
    SPI -->|"MOSI/CLK/CS/DC"| TFT
```

### Responsabilità dei livelli

| Livello | File | Ruolo |
|-------|------|------|
| **Drawing API** | `gfx.c` | Primitive a livello di pixel; gestione del byte-swap; tee dello snapshot |
| **Driver hardware** | `st7796.c` | Configurazione del bus SPI; sequenze di registri ST7796; trasferimento DMA a chunk |
| **Dati del font** | `font11x21.h` | Font bitmap 11×21 incorporato, accessibile tramite `font11x21_get_glyph()` |
| **Configurazione dei pin** | `hw_config.h` | Macro GPIO/SPI `TFT_*`; `SCREEN_WIDTH/HEIGHT/ROTATION` |

---

## Descrizione dei componenti

### gfx.c — Livello di astrazione grafica

`gfx.c` fornisce il vocabolario di disegno completo utilizzato dal renderer dell'interfaccia dell'applicazione factory. Le sue priorità di progetto sono:

- **Nessuna allocazione dinamica** nel percorso di disegno critico — un `static uint16_t line_buf[SCREEN_WIDTH]` (640 byte in modalità verticale) viene riutilizzato in tutte le operazioni di disegno delle linee, di riempimento e di cancellazione.
- **Byte-swap uniforme** — ogni valore di colore viene convertito con byte-swap dall'endianness host al big-endian SPI (il formato sul filo dello ST7796) esattamente una volta, prima di essere scritto in `line_buf` o `char_buf`.
- **Tee dello snapshot trasparente** — il singolo wrapper interno `gfx_flush()` chiama sia `st7796_flush()` sia (durante la cattura) `snap_write()`, quindi nessun punto di chiamata di disegno deve essere a conoscenza dello snapshot.

`gfx_init()` è volutamente vuota. Il driver ST7796 deve essere inizializzato separatamente tramite `st7796_init()` prima di qualsiasi chiamata di disegno.

#### Sottosistema snapshot (`ENABLE_SNAPSHOT`)

Quando `ENABLE_SNAPSHOT` è definito a tempo di compilazione, `gfx.c` acquisisce un tee di framebuffer su file:

- `gfx_snapshot_begin(filepath)` apre un file, scrive un'intestazione di 8 byte (larghezza + altezza come `uint32_t` LE) e precompila la regione dei pixel con zeri (nero). Il chiamante deve quindi eseguire un **ridisegno completo dello schermo** per popolare il file.
- Ogni chiamata successiva a `gfx_flush()` scrive i propri dati dei pixel nel file aperto tramite `snap_write()`, invertendo il byte-swap dal big-endian SPI al RGB565 nativo.
- `gfx_snapshot_end()` chiude il file.
- `snap_write()` usa `fseek` per posizionare ogni riga all'offset di file corretto (`SNAP_HEADER_SIZE + (row * SCREEN_WIDTH + x0) * 2`), consentendo agli aggiornamenti di regioni parziali di finire nella riga corretta senza richiedere un buffer di lavoro completo.

Il file snapshot grezzo è consumato offline dallo script `snap2png.py` di [`esp32s3_bzm_tft35_gt911_factory_app_tools`](esp32s3_bzm_tft35_gt911_factory_app_tools.md), che legge le dimensioni dall'intestazione e converte il flusso di pixel RGB565 in un PNG standard.

---

### st7796.c — Driver SPI del display ST7796

`st7796.c` è un driver SPI minimale, destinato esclusivamente alla factory, per il controller TFT ST7796. **Non** utilizza il driver hardware condiviso di [`display_spi_drivers`](display_spi_drivers.md) (`hardware/common/drivers/disp_st7796/`); offre invece un'implementazione essenziale e autonoma, adatta all'ambiente factory (niente LVGL, nessuna astrazione dell'API del pannello `esp_lcd`, nessuna dipendenza dal log di ESP3D-X).

**Scelte di progetto principali:**

- Utilizza `spi_device_polling_transmit` — sincrono, senza dipendenze dalle callback DMA, latenza prevedibile in un contesto a singolo task non sensibile a RTOS.
- Esegue `spi_bus_free()` prima di `spi_bus_initialize()` per gestire il caso in cui la periferica SPI3 mantenga lo stato dopo il reset software del firmware principale nella partizione factory.
- I dati dei pixel vengono inviati in **chunk di 4096 byte** per restare entro i limiti di dimensione dei trasferimenti DMA SPI.
- La retroilluminazione viene mantenuta spenta (`gpio_set_level(TFT_LED, 0)`) durante `st7796_init()` per evitare che l'utente veda frame parziali di inizializzazione; il chiamante la abilita successivamente con `st7796_backlight(true)`.
- I byte di taratura del gamma (comandi `0xE0`/`0xE1`) riprendono i valori usati dal driver ST7796 di produzione in `hardware/common/drivers/disp_st7796/st7796.c`, garantendo la coerenza visiva tra l'app factory e il firmware principale.
- Il GPIO DC (Data/Command) è controllato direttamente da `lcd_cmd()` (DC=0) e `lcd_data()` (DC=1) prima di ogni transazione SPI.

---

## Riferimento dell'API

### Drawing API (gfx.h)

Tutte le coordinate sono in pixel relative all'angolo in alto a sinistra `(0, 0)`. Tutte le funzioni applicano un clipping silenzioso ai limiti dello schermo — nessuna chiamata produce un trasferimento SPI fuori dai limiti. I colori sono espressi in RGB565 nell'endianness nativa dell'host; il wrapper interno `gfx_flush()` gestisce in modo trasparente il byte-swap SPI.

**Helper per i colori:**

```c
/* Compose an RGB565 value from 8-bit R, G, B components */
#define GFX_RGB565(r, g, b)  ((uint16_t)(((r & 0xF8) << 8) | ((g & 0xFC) << 3) | (b >> 3)))

/* Predefined constants */
#define COLOR_BLACK     0x0000
#define COLOR_WHITE     0xFFFF
#define COLOR_RED       GFX_RGB565(255,   0,   0)
#define COLOR_GREEN     GFX_RGB565(  0, 255,   0)
#define COLOR_BLUE      GFX_RGB565(  0,   0, 255)
#define COLOR_YELLOW    GFX_RGB565(255, 255,   0)
#define COLOR_CYAN      GFX_RGB565(  0, 255, 255)
#define COLOR_GRAY      GFX_RGB565(128, 128, 128)
#define COLOR_DARKGRAY  GFX_RGB565( 64,  64,  64)
```

**Riferimento delle funzioni:**

| Funzione | Firma | Descrizione |
|----------|-----------|-------------|
| `gfx_init` | `void gfx_init(void)` | Segnaposto; attualmente è un no-op. Chiama `st7796_init()` separatamente prima di disegnare. |
| `gfx_clear` | `void gfx_clear(uint16_t color)` | Riempe l'intero schermo con un colore RGB565 uniforme. Invia un flush largo quanto una riga per ogni riga (480 chiamate in modalità verticale). |
| `gfx_draw_char` | `void gfx_draw_char(int x, int y, char c, uint16_t fg, uint16_t bg)` | Disegna un singolo carattere 11×21 in `(x, y)` con i colori di primo piano e di sfondo. I caratteri non stampabili vengono sostituiti con `?`. |
| `gfx_draw_string` | `void gfx_draw_string(int x, int y, const char *str, uint16_t fg, uint16_t bg)` | Disegna una stringa terminata da null da sinistra a destra. Si ferma quando il carattere successivo supererebbe `SCREEN_WIDTH`. |
| `gfx_hline` | `void gfx_hline(int x, int y, int w, uint16_t color)` | Disegna una linea orizzontale di larghezza `w` a partire da `(x, y)`. Un'unica chiamata a `gfx_flush()`. |
| `gfx_vline` | `void gfx_vline(int x, int y, int h, uint16_t color)` | Disegna una linea verticale di altezza `h` a partire da `(x, y)`. Invia **un pixel per chiamata di flush** — evita linee molto alte nei percorsi critici per le prestazioni. |
| `gfx_rect` | `void gfx_rect(int x, int y, int w, int h, uint16_t color)` | Disegna il contorno di un rettangolo vuoto usando 2 linee orizzontali + 2 linee verticali. |
| `gfx_fill_rect` | `void gfx_fill_rect(int x, int y, int w, int h, uint16_t color)` | Disegna un rettangolo pieno, un flush largo quanto una riga per ogni riga. |
| `gfx_snapshot_begin` | `bool gfx_snapshot_begin(const char *filepath)` | *(Richiede `ENABLE_SNAPSHOT`)* Apre un file di acquisizione raw. Restituisce `false` se l'acquisizione è già in corso o il file non può essere creato. |
| `gfx_snapshot_end` | `bool gfx_snapshot_end(void)` | *(Richiede `ENABLE_SNAPSHOT`)* Chiude il file di acquisizione. Restituisce `false` se non c'è un'acquisizione in corso. |
| `gfx_snapshot_is_capturing` | `bool gfx_snapshot_is_capturing(void)` | *(Richiede `ENABLE_SNAPSHOT`)* Restituisce `true` se un file di snapshot è attualmente aperto. |

### API del driver (st7796.h)

| Funzione | Firma | Descrizione |
|----------|-----------|-------------|
| `st7796_init` | `esp_err_t st7796_init(void)` | Configura i pin GPIO, inizializza il bus SPI e il dispositivo su SPI3_HOST, esegue la sequenza di avvio ST7796. Restituisce `ESP_OK` in caso di successo. |
| `st7796_backlight` | `void st7796_backlight(bool on)` | Abilita (`true`) o disabilita (`false`) il GPIO della retroilluminazione TFT (GPIO 48). |
| `st7796_flush` | `void st7796_flush(uint16_t x0, uint16_t y0, uint16_t x1, uint16_t y1, const uint16_t *data, size_t len)` | Imposta la finestra di indirizzi CASET/RASET e trasmette `len` pixel RGB565 in blocchi DMA da 4096 byte. I dati devono già essere nell'ordine dei byte SPI big-endian. |

Le funzioni statiche `lcd_cmd()`, `lcd_data()` e `lcd_data_byte()` sono interne a `st7796.c` e non fanno parte dell'interfaccia pubblica.

---

## Flusso dei dati

### Percorso di rendering normale

```mermaid
sequenceDiagram
    participant M as main.c
    participant G as gfx.c
    participant ST as st7796.c
    participant S as ESP-IDF SPI
    participant D as ST7796 TFT

    M->>G: gfx_fill_rect(x, y, w, h, color)
    loop per ogni riga
        G->>G: byte-swap del colore in line_buf[w]
        G->>G: gfx_flush(x, y+row, x+w-1, y+row, line_buf, w)
        G->>ST: st7796_flush(x0, y0, x1, y1, data, len)
        ST->>S: lcd_cmd(0x2A) - CASET (indirizzo colonna)
        ST->>S: lcd_data(col_data, 4)
        ST->>S: lcd_cmd(0x2B) - RASET (indirizzo riga)
        ST->>S: lcd_data(row_data, 4)
        ST->>S: lcd_cmd(0x2C) - RAMWR (scrittura in memoria)
        loop blocchi di 4096 byte
            ST->>S: spi_device_polling_transmit(chunk)
            S->>D: MOSI/CLK/CS/DC
        end
    end
```

### Percorso di acquisizione snapshot

```mermaid
sequenceDiagram
    participant M as main.c
    participant G as gfx.c
    participant ST as st7796.c
    participant SD as File della scheda SD

    M->>G: gfx_snapshot_begin("/sdcard/snap000.raw")
    G->>SD: fopen() → scrive l'header di 8 byte (width=320, height=480 LE) → precompila con 307,200 byte zero
    G-->>M: true

    note over M: Inizia il ridisegno completo dello schermo

    loop a ogni draw call
        M->>G: gfx_*(…)
        G->>G: gfx_flush(x0, y0, x1, y1, data, n)
        G->>ST: st7796_flush(…) - display aggiornato
        G->>G: snap_write(x0, y0, x1, y1, data_swapped, n)
        G->>SD: fseek all'offset della riga → annulla lo swap dei byte → fwrite dei pixel
    end

    M->>G: gfx_snapshot_end()
    G->>SD: fclose()
    G-->>M: true

    note over SD: File grezzo pronto per snap2png.py
```

---

## Formato del file di snapshot

Il file di snapshot grezzo prodotto da `gfx_snapshot_begin` / `gfx_snapshot_end` ha il seguente layout binario:

```
Offset   Size     Type          Description
──────   ────     ────          ───────────
0        4        uint32 LE     Screen width  (320 in default portrait mode)
4        4        uint32 LE     Screen height (480 in default portrait mode)
8        w×h×2   uint16[]      RGB565 pixels, native endian, row-major
                               Row 0 (top) → Row h-1 (bottom)
                               Each row: pixel[0] (left) → pixel[w-1] (right)
```

**Dimensione totale del file** (320×480 in verticale): `8 + 320 × 480 × 2 = 307,208 bytes`

La funzione `snap_write()` inverte lo scambio di byte SPI big-endian applicato dalle funzioni di disegno di `gfx.c` prima di scrivere nel file, quindi i valori memorizzati sono RGB565 in endianness nativo, come usato dagli strumenti di immagine standard:

```c
uint16_t native = (sw >> 8) | (sw << 8);
fwrite(&native, sizeof(uint16_t), 1, s_snap_file);
```

Lo script `snap2png.py` di [`esp32s3_bzm_tft35_gt911_factory_app_tools`](esp32s3_bzm_tft35_gt911_factory_app_tools.md) legge questo formato e produce un file PNG standard.

---

## Sequenza di inizializzazione ST7796

`st7796_init()` configura GPIO e SPI prima di eseguire la sequenza di registri di avvio ST7796:

```mermaid
flowchart TD
    A["Configurazione GPIO\nDC(40) + LED(48) + RST(45) come OUTPUT\nRetroilluminazione OFF durante l'inizializzazione"] --> B
    B["spi_bus_free(SPI3_HOST)\nAzzera lo stato SPI residuo del firmware precedente"] --> C
    C["spi_bus_initialize(SPI3_HOST, DMA_AUTO)\nmax_transfer_sz = SCREEN_WIDTH × SCREEN_HEIGHT × 2"] --> D
    D["spi_bus_add_device()\nspeed = 20 MHz, CS = GPIO 41"] --> E
    E["RST basso 10 ms → RST alto\n⏱ ritardo 120 ms"] --> F
    F["CMD 0x11 - Sleep Out\n⏱ ritardo 120 ms"] --> G
    G["CMD 0x36 + rotation_map[SCREEN_ROTATION]\nMADCTL - imposta l'orientamento (predefinito: 0x48 verticale)"] --> H
    H["CMD 0x3A + 0x55\nPixel Format = 16-bit RGB565"] --> I
    I["CMD 0xF0 + 0xC3\nSblocca il set di comandi estesi 2"] --> J
    J["CMD 0xE0 - Gamma positiva (14 byte)"] --> K
    K["CMD 0xE1 - Gamma negativa (14 byte)"] --> L
    L["CMD 0xF0 + 0x3C\nBlocca il set di comandi estesi 2"] --> M
    M["CMD 0x29 - Display acceso\n⏱ ritardo 50 ms"] --> N
    N["Inizializzazione completata\nIl chiamante invoca st7796_backlight(true)"]
```

**Mappa di rotazione (`SCREEN_ROTATION` → byte MADCTL):**

| `SCREEN_ROTATION` | MADCTL | Dimensioni logiche | Orientamento |
|:-----------------:|--------|:------------:|-------------|
| `0` | `0x28` | 480 × 320 | Orizzontale |
| `1` (**predefinito**) | `0x48` | **320 × 480** | **Verticale** |
| `2` | `0xE8` | 480 × 320 | Orizzontale invertito |
| `3` | `0x88` | 320 × 480 | Verticale invertito |

> ⚠️ Il predefinito verticale (`SCREEN_ROTATION = 1`) corrisponde all'orientamento del set di risorse UI `res_480_320` utilizzato dal firmware principale. È stato ricavato dai valori confermati hardware per la stessa combinazione GT911+ST7796 su `esp32_3248s035c` e **non è ancora stato confermato in modo indipendente sull'hardware specifico di questa scheda**.

---

## Progettazione della memoria

Questo modulo è progettato per funzionare entro il budget di DRAM limitato dell'applicazione di fabbrica (nessuno stack WiFi, nessun Bluetooth).

```mermaid
graph LR
    subgraph Static_BSS["Static / BSS - costo zero dell'heap"]
        LB["line_buf[SCREEN_WIDTH]\n320 × 2 = 640 byte\nRiutilizzato in TUTTE le chiamate di disegno"]
        SF["s_snap_file  FILE*\nSolo con ENABLE_SNAPSHOT"]
        SH["spi_dev  spi_device_handle_t"]
    end

    subgraph Stack["Stack - allocato per chiamata, liberato al ritorno"]
        CB["char_buf[FONT_WIDTH × FONT_HEIGHT]\n11 × 21 × 2 = 462 byte\nSolo gfx_draw_char"]
        TX["spi_transaction_t  ~32 byte\nloop interno di st7796_flush"]
    end
```

**Vincoli chiave rispettati:**

- Nessun `malloc()` / `new` in alcun percorso di disegno.
- `char_buf` (462 byte) è la più grande allocazione sullo stack per chiamata; rientra nel limite sicuro di 512 byte definito nella [guida ai vincoli di memoria](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) del progetto.
- `line_buf` è una variabile statica a livello di modulo: lo stesso buffer viene riutilizzato per ogni riga di ogni operazione di riempimento o cancellazione, eliminando sia il sovraccarico di allocazione sia il rischio di frammentazione.
- `snap_write()` usa `fseek`/`fwrite` in un ciclo stretto per pixel, senza buffer intermedio nell'heap; il buffering interno della scheda SD gestisce l'efficienza dell'I/O.

---

## Configurazione hardware

Tutte le assegnazioni dei pin e la geometria del display sono risolte a tempo di compilazione da `hw_config.h`. L'applicazione di fabbrica non supporte la riconfigurazione a runtime.

### Display SPI ST7796 (SPI3_HOST)

| Macro | GPIO | Scopo |
|-------|------|---------|
| `TFT_HOST` | `SPI3_HOST` | Periferica SPI |
| `TFT_CS` | 41 | Chip select (attivo basso) |
| `TFT_DC` | 40 | Selezione dati/comando (low = comando, high = dati) |
| `TFT_MOSI` | 38 | Uscita dati SPI verso il display |
| `TFT_CLK` | 39 | Clock SPI |
| `TFT_MISO` | NC | Non collegato — il pannello è in sola scrittura |
| `TFT_RST` | 45 | Reset hardware (condiviso anche con il RST del touch GT911) |
| `TFT_LED` | 48 | Abilitazione retroilluminazione (attiva alta) |
| `TFT_SPI_FREQ_HZ` | — | 20 MHz (conservativo; 40 MHz è l'obiettivo del firmware principale) |

### Dimensioni dello schermo

| Macro | Verticale (predefinito) | Orizzontale |
|-------|--------------------|-----------|
| `SCREEN_WIDTH` | 320 | 480 |
| `SCREEN_HEIGHT` | 480 | 320 |
| `SCREEN_ROTATION` | 1 | 0 o 2 |

### Controller touch (GT911, I2C) — per contesto

Il controller touch GT911 condivide la linea `TFT_RST` (GPIO 45). Poiché `st7796_init()` commuta già RST da low a high per resettare il pannello ST7796, non è necessario un reset hardware separato del GT911. Il touch è gestito da [`esp32s3_bzm_tft35_gt911_factory_app_input`](esp32s3_bzm_tft35_gt911_factory_app_input.md) e non fa parte di questo modulo display.

### Periferiche non montate

I pulsanti (`BUTTON_1/2/3_PIN`), il buzzer (`BUZZER_PIN`) e l'encoder (`ENCODER_A/B_PIN`) sono tutti `GPIO_NUM_NC`: questa scheda è solo touch.

---

## Codifica dei colori e ordine dei byte

Comprendere la pipeline di byte-swap è importante quando si legge o si modifica il codice di rendering:

```mermaid
flowchart LR
    APP["Colore dell'applicazione\nRGB565 endianness host\nad es. COLOR_RED = 0xF800"]
    -->|"swapped = (color >> 8) | (color << 8)\napplicato una volta per colore, prima del riempimento di line_buf"| LBUF
    LBUF["line_buf[]\nRGB565 big-endian\n(formato wire ST7796)"]
    -->|"st7796_flush():\nspi_device_polling_transmit"| PANEL
    PANEL["TFT ST7796\nriceve RGB565 big-endian\nda SPI MOSI"]

    LBUF -->|"snap_write():\nnative = (sw >> 8) | (sw << 8)\nfwrite(&native, …)"| FILE
    FILE["File della scheda SD\nRGB565 endianness nativo\n(leggibile direttamente dagli strumenti di immagine)"]
```

Lo byte-swap in `gfx.c` viene applicato una sola volta prima di riempire `line_buf` o `char_buf`. Poiché `line_buf` viene riutilizzato in più chiamate di riga (ad es. `gfx_fill_rect` chiama `gfx_flush` H volte con lo stesso buffer), lo swap avviene solo durante l'inizializzazione del buffer, non a ogni flush: questo evita il bug del doppio swap che si verificerebbe se il driver eseguisse di nuovo lo swap in place. A differenza di alcuni driver di schede RGB parallele (ad es. `esp32s3_8048s043c`), `st7796_flush()` trasmette i dati dei pixel direttamente a SPI senza alcuna manipolazione aggiuntiva dei byte.

---

## Relazioni tra i moduli

```mermaid
graph LR
    Main["esp32s3_bzm_tft35_gt911_factory_app_main\n(main.c - menu, azioni, attivazione dello snapshot)"]
    Display["esp32s3_bzm_tft35_gt911_factory_app_display\ngfx.c + st7796.c"]
    Storage["esp32s3_bzm_tft35_gt911_factory_app_storage\nsdcard.c"]
    Input["esp32s3_bzm_tft35_gt911_factory_app_input\ntouch.c · buttons.c · encoder.c · buzzer.c"]
    Tools["esp32s3_bzm_tft35_gt911_factory_app_tools\nsnap2png.py · flash_all.py · …"]
    BSP["esp32s3_bzm_tft35_gt911_bsp\nboard_init.c (LVGL + runtime esp_lcd)"]
    SPIDrivers["display_spi_drivers\nhardware/common/drivers/disp_st7796/"]

    Main -->|"gfx_* API"| Display
    Main -->|"sdcard_mount() prima che\nil percorso del file snap sia valido"| Storage
    Main --> Input
    Tools -.->|"snap2png.py usa\ni file .raw dalla SD"| Storage

    Display -.->|"Stesso pannello fisico,\nstack di driver diverso"| BSP
    BSP -.->|"Il runtime di produzione\nusa esp_lcd + LVGL"| SPIDrivers

    style Display fill:#f0f4ff,stroke:#3366cc,stroke-width:2px
```

| Modulo | Relazione |
|---|---|
| [`esp32s3_bzm_tft35_gt911_factory_app_main`](esp32s3_bzm_tft35_gt911_factory_app_main.md) | **Consumatore** — chiama tutte le funzioni `gfx_*` per renderizzare l'interfaccia della factory; orchestra il ciclo di vita dello snapshot (`gfx_snapshot_begin` → ridisegno completo → `gfx_snapshot_end`) |
| [`esp32s3_bzm_tft35_gt911_factory_app_storage`](esp32s3_bzm_tft35_gt911_factory_app_storage.md) | **Paritario** — monta la scheda SD (`/sdcard`) in modo che i percorsi dei file degli snapshot (ad es. `/sdcard/snap000.raw`) siano validi prima che venga chiamata `gfx_snapshot_begin()` |
| [`esp32s3_bzm_tft35_gt911_factory_app_input`](esp32s3_bzm_tft35_gt911_factory_app_input.md) | **Paritario** — gestisce il touch capacitivo GT911, i pulsanti, l'encoder e il buzzer; condivide il GPIO `TFT_RST` (GPIO 45) con il reset del display ST7796 |
| [`esp32s3_bzm_tft35_gt911_factory_app_tools`](esp32s3_bzm_tft35_gt911_factory_app_tools.md) | **Strumenti** — `snap2png.py` converte gli snapshot `.raw` scritti da questo modulo in file PNG |
| [`esp32s3_bzm_tft35_gt911_bsp`](esp32s3_bzm_tft35_gt911_bsp.md) | **Parallelo** — il BSP controlla lo stesso pannello fisico ST7796 nel firmware principale della pulsantiera CNC usando il framework `esp_lcd` + LVGL; questo modulo di factory fornisce un driver completamente indipendente e più semplice |
| [`display_spi_drivers`](display_spi_drivers.md) | **Controparte di produzione** — `hardware/common/drivers/disp_st7796/st7796.c` è il driver ST7796 di produzione usato dal BSP; `st7796.c` in questo modulo reimplementa la stessa sequenza di inizializzazione senza la catena di dipendenze `esp_lcd`/ESP3D-X |

### Confronto con gli altri moduli di display factory

L'API di `gfx.c` è identica (stessi nomi di funzione, stessa macro `GFX_RGB565`, stesse costanti `COLOR_*`, stesso protocollo snapshot) in tutti i moduli di display factory basati su SPI di questo repository. Differisce solo il file del driver hardware sottostante:

| Modulo scheda | IC display | Interfaccia | File driver |
|---|---|---|---|
| **esp32s3_bzm_tft35_gt911** *(questo)* | ST7796 | SPI3, 20 MHz | `st7796.c` |
| [`pibot_pendant_v1_0`](pibot_pendant_v1_0_factory_app_display.md) | ILI9341 | SPI | `ili9341.c` |
| [`esp32_3248s035r`](esp32_3248s035r_factory.md) | ST7796 | SPI | `st7796.c` |
| [`esp32_3248s035c`](esp32_3248s035c_factory.md) | ST7796 | SPI | `st7796.c` (sola scrittura) |
| [`esp32s3_8048s043c`](esp32s3_8048s043c_factory.md) | ST7262 | RGB parallelo | `st7262.c` |
| [`esp32s3_8048s050c`](esp32s3_8048s050c_factory.md) | ST7262 | RGB parallelo | `st7262.c` |
| [`esp32s3_8048s070c`](esp32s3_8048s070c_factory_app_display.md) | EK9716 | RGB parallelo | `ek9716.c` |

La dimensione dei glifi del font varia effettivamente da scheda a scheda: questa scheda usa un font **11×21** (più largo dell'8×16 usato da `pibot_pendant_v1_0` e del 12×24 usato da `esp32s3_8048s070c`), tarato sulla larghezza di 320 pixel in orientamento verticale.

---

## Scelte di progettazione principali

### Nessuna dipendenza da `esp_lcd`

La factory app deve restare minimale e libera dall'albero dei componenti del firmware principale. `st7796.c` usa solo il normale driver master SPI di ESP-IDF (`driver/spi_master.h`) e l'API GPIO standard: niente `esp_lcd`, niente `esp3d_log`, niente LVGL.

### Il buffer di riga statico evita la frammentazione dell'heap

`line_buf[SCREEN_WIDTH]` viene allocato staticamente all'ambito del modulo. Tutte le operazioni di riempimento (`gfx_clear`, `gfx_fill_rect`, `gfx_hline`) pre-riempiono il buffer una volta e lo riutilizzano in più chiamate di flush di riga. Questo impedisce la frammentazione dell'heap in un ambiente con risorse limitate ed evita calcoli ripetuti dei colori/dello swap.

### Trasmissione in polling invece di SPI a interrupt

`spi_device_polling_transmit()` viene usato ovunque. La factory app è single-thread e non trae vantaggio da SPI in coda/asincrono: il polling evita l'overhead dei task FreeRTOS per i trasferimenti brevi e rende la sequenza di trasferimento completamente prevedibile.

### Protezione per il re-init del bus SPI

`spi_bus_free(SPI3_HOST)` viene chiamato incondizionatamente prima di `spi_bus_initialize()`. Questo gestisce il caso comune in cui SPI3 conserva lo stato del driver `disp_st7796` del firmware principale dopo un reset software nella partizione di factory.

### Chunk DMA da 4096 byte

`st7796_flush()` suddivide i payload di pixel di grandi dimensioni in chunk da 4096 byte. In questo modo si resta entro i limiti hardware della dimensione delle trasmissioni SPI DMA, indipendentemente dall'area di pixel su cui si sta scrivendo.

### Strategia di riempimento preventivo dello snapshot

Il file dello snapshot viene riempito in anticipo con 307.200 byte zero (nero) al momento di `gfx_snapshot_begin()`. Questo garantisce che qualsiasi area dello schermo non ridisegnata esplicitamente durante la finestra di acquisizione appaia nera invece di contenere dati obsoleti o non inizializzati, cosa critica perché non esiste un framebuffer RAM da cui copiare.

### Pin RST condiviso con il controller touch

GPIO 45 è la linea di reset hardware sia del pannello ST7796 sia del controller touch GT911. Il toggle di `st7796_init()` (RST basso → alto) esegue il reset di entrambi gli IC simultaneamente. Non viene emesso alcun reset separato del touch, il che semplifica l'inizializzazione e corrisponde allo schema usato nelle schede `esp32_3248s035c`/`esp32_3248s035r`.
