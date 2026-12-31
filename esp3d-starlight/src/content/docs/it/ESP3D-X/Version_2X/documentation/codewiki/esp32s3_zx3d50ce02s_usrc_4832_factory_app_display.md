---
title: "esp32s3_zx3d50ce02s_usrc_4832_factory_app_display"
---

# esp32s3_zx3d50ce02s_usrc_4832_factory_app_display

Sottosistema display per l'applicazione factory ESP32-S3 ZX3D50CE02S USRC 4832. Questo modulo gestisce l'intera pila di rendering utilizzata durante il test di fabbrica e il recupero del firmware: un controller ST7796 pilotato su un bus parallelo Intel 8080 (i80) a 8 bit, anticipato da una leggera libreria grafica software. È uno dei quattro moduli fratelli che insieme formano l'intera applicazione factory per questa scheda — vedi [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery.md) per la logica di recupero/menu che chiama questo livello.

---

## Indice

1. [Panoramica del modulo](#1-panoramica-del-modulo)
2. [Architettura](#2-architettura)
3. [Componente: driver ST7796 I80 (`st7796_i80.c`)](#3-componente-driver-st7796-i80-st7796_i80c)
4. [Componente: libreria grafica GFX (`gfx.c`)](#4-componente-libreria-grafica-gfx-gfxc)
5. [Flusso dei dati](#5-flusso-dei-dati)
6. [Sottosistema snapshot](#6-sottosistema-snapshot)
7. [Riferimento della configurazione](#7-riferimento-della-configurazione)
8. [Dipendenze tra moduli](#8-dipendenze-tra-moduli)
9. [Confronto con i moduli display analoghi](#9-confronto-con-i-moduli-display-equivalenti)

---

## 1. Panoramica del modulo

| Proprietà | Valore |
|---|---|
| **Scheda** | ESP32-S3 · ZX3D50CE02S USRC 4832 |
| **Controller del display** | ST7796 |
| **Interfaccia del bus** | parallelo Intel 8080 (i80) a 8 bit |
| **Risoluzione** | 480 × 320 px (orizzontale) |
| **Formato colori** | RGB565, ordine degli elementi BGR |
| **Endianness sul bus** | big-endian (byte invertiti prima del trasferimento) |
| **File sorgente** | `boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/main/st7796_i80.c` |
| | `boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/main/gfx.c` |
| **Driver HW condiviso** | `hardware/drivers_video_i80/disp_st7796_i80/` |

### Filosofia di progettazione

L'applicazione factory non usa LVGL. Usa invece una pila grafica minimale e autonoma, con allocazione dinamica nulla e un'impronta in RAM molto ridotta:

- Un **buffer di riga statico** (`line_buf[SCREEN_WIDTH]`) in `gfx.c` viene riutilizzato per ogni scrittura di riga.
- Un **buffer di appoggio statico** (`scratch[SCREEN_WIDTH]`) all'interno di `st7796_i80_flush()` contiene la riga con i byte invertiti prima del passaggio al DMA.
- Un **semaforo binario** serializza i trasferimenti asincroni consecutivi, così che nessuno dei due buffer venga sovrascritto mentre una transazione DMA è in corso.

---

## 2. Architettura

### 2.1 Posizione del modulo nell'applicazione factory

```mermaid
graph TD
    subgraph esp32s3_zx3d50ce02s_usrc_4832_factory_app["Applicazione di fabbrica"]
        RECOVERY["esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery\n(main.c - menu, OTA, update logic)"]
        DISPLAY["esp32s3_zx3d50ce02s_usrc_4832_factory_app_display\n◀ THIS MODULE ▶\n(gfx.c + st7796_i80.c)"]
        INPUT["esp32s3_zx3d50ce02s_usrc_4832_factory_app_input\n(buttons.c, encoder.c, touch.c)"]
        FLASH["esp32s3_zx3d50ce02s_usrc_4832_factory_app_flash_tools\n(flash_all.py, flash_factory.py)"]
    end

    RECOVERY -->|"chiamate gfx_* di disegno"| DISPLAY
    RECOVERY -->|"legge eventi"| INPUT
    FLASH -.->|"script di flash"| RECOVERY
```

### 2.2 Stack dei componenti interni

```mermaid
graph TD
    GFX["gfx.c\nLibreria grafica software\n─────────────────\ngfx_clear / gfx_fill_rect\ngfx_draw_char / gfx_draw_string\ngfx_hline / gfx_vline / gfx_rect\ngfx_snapshot_begin/end"]

    I80["st7796_i80.c\nWrapper del driver del bus I80\n─────────────────\nst7796_i80_init()\nst7796_i80_flush()\nst7796_i80_flush_ready_cb() ← ISR"]

    HW["disp_st7796_i80 (componente hardware condiviso)\nhardware/drivers_video_i80/disp_st7796_i80/\n─────────────────\ndisp_st7796_i80_configure()\ndisp_st7796_i80_get_panel_handle()"]

    ESPIDF["Bus i80 esp_lcd di ESP-IDF\nesp_lcd_panel_draw_bitmap()"]

    PANEL["Pannello ST7796 (hardware)\n480 × 320 · BGR · i80 a 8 bit"]

    GFX -->|"st7796_i80_flush(x0,y0,x1,y1,data,len)"| I80
    I80 -->|"disp_st7796_i80_configure()\ndisp_st7796_i80_get_panel_handle()"| HW
    HW -->|"esp_lcd_new_i80_bus()\nnew_panel_st7796()"| ESPIDF
    ESPIDF -->|"DMA / scrittura parallela"| PANEL
    PANEL -.->|"ISR di fine trasferimento"| I80
```

---

## 3. Componente: driver ST7796 I80 (`st7796_i80.c`)

### 3.1 Responsabilità

| Aspetto | Soluzione |
|---|---|
| Inizializzazione del bus | Incapsula `disp_st7796_i80_configure()` con le costanti di pin e di timing specifiche della scheda da `hw_config.h` |
| Sincronizzazione dei trasferimenti asincroni | Semafono binario — rilasciato all'inizializzazione, acquisito a ogni ingresso in flush, ridato dall'ISR |
| Ordine dei byte | `gfx.c` produce RGB565 big-endian; questo driver inverte lo swap verso l'endian nativo prima del passaggio al DMA |
| Handle del pannello | Ottenuto una volta dopo `disp_st7796_i80_configure()` e messo nella cache in `s_panel` |

### 3.2 Variabili di stato

```c
static esp_lcd_panel_handle_t s_panel = NULL;
static SemaphoreHandle_t      s_flush_done_sem = NULL;
```

`s_panel` è valido dopo un `st7796_i80_init()` riuscito. `s_flush_done_sem` è un semaforo binario inizializzato nello stato *già concesso*, così che il primo flush non blocchi mai.

### 3.3 API pubblica

#### `st7796_i80_init()`

```c
esp_err_t st7796_i80_init(void);
```

Esegue la configurazione una tantum:

1. Crea il semaforo binario e lo concede in anticipo.
2. Riempie un `disp_st7796_i80_config_t` con le costanti hardware della scheda:
   - **Bus dati a 8 bit** — pin `TFT_DATA_PIN_0 … TFT_DATA_PIN_7`; gli 8 slot superiori di `data_gpio_nums` sono riempiti con `-1`.
   - **Pin di controllo** — `TFT_DC_PIN`, `TFT_WR_PIN`, `TFT_CS_PIN`, `TFT_RST_PIN`.
   - **Clock** — `TFT_PCLK_FREQ_HZ`; `trans_queue_depth = 10`.
   - **Pannello** — ordine degli elementi BGR, 16 bpp, reset attivo-basso, orientamento orizzontale.
   - `max_transfer_bytes = SCREEN_WIDTH * 2` (una riga alla volta).
3. Chiama `disp_st7796_i80_configure()` passando `st7796_i80_flush_ready_cb` come ISR di completamento.
4. Recupera l'handle del pannello tramite `disp_st7796_i80_get_panel_handle()`.

Restituisce `ESP_OK` in caso di successo; `ESP_ERR_NO_MEM` se la creazione del semaforo fallisce; `ESP_FAIL` se l'handle del pannello è nullo.

#### `st7796_i80_flush()`

```c
void st7796_i80_flush(uint16_t x0, uint16_t y0,
                       uint16_t x1, uint16_t y1,
                       const uint16_t *data, size_t len);
```

Trasferisce una regione rettangolare (in pratica sempre una sola riga) al pannello:

1. **Acquisisce** `s_flush_done_sem` — blocca fino al completamento del DMA precedente.
2. **Scambia i byte** di fino a `SCREEN_WIDTH` pixel da `data` nel buffer statico `scratch[]`:
   `scratch[i] = (v >> 8) | (v << 8)` — converte RGB565 big-endian nell'endian nativo.
3. Chiama `esp_lcd_panel_draw_bitmap()` con `scratch` come origine.

`len` è un **numero di pixel**, non un numero di byte. Limitato a `SCREEN_WIDTH` come protezione di sicurezza.

### 3.4 Callback ISR

```c
static void IRAM_ATTR st7796_i80_flush_ready_cb(void);
```

Avviata dal driver del bus i80 quando un trasferimento DMA si completa. Chiama `xSemaphoreGiveFromISR()` ed emette `portYIELD_FROM_ISR()` se è stata svegliata un'attività con priorità superiore. Collocata in IRAM (`IRAM_ATTR`) per soddisfare i requisiti di posizionamento delle ISR di ESP-IDF.

### 3.5 Ciclo di vita del semaforo

```mermaid
sequenceDiagram
    participant INIT  as st7796_i80_init()
    participant FLUSH as st7796_i80_flush()
    participant ISR   as flush_ready_cb (ISR)
    participant SEM   as Semaforo binario

    INIT->>SEM: xSemaphoreCreateBinary()
    INIT->>SEM: xSemaphoreGive()  [già concesso]

    Note over FLUSH,SEM: Primo flush - procede immediatamente
    FLUSH->>SEM: xSemaphoreTake()  [disponibile → acquisito]
    FLUSH->>FLUSH: scambio di byte in scratch[]
    FLUSH->>FLUSH: esp_lcd_panel_draw_bitmap()
    ISR-->>SEM: xSemaphoreGiveFromISR()

    Note over FLUSH,SEM: Secondo flush - attende il DMA
    FLUSH->>SEM: xSemaphoreTake()  [blocca fino all'attivazione dell'ISR]
    FLUSH->>FLUSH: scambio di byte in scratch[]
    FLUSH->>FLUSH: esp_lcd_panel_draw_bitmap()
    ISR-->>SEM: xSemaphoreGiveFromISR()
```

---

## 4. Componente: libreria grafica GFX (`gfx.c`)

### 4.1 Responsabilità

`gfx.c` è l'unica superficie di disegno esposta al resto dell'applicazione factory. Gestisce il buffer di riga condiviso, esegue tutte le operazioni di clipping, gestisce lo byte-swapping a livello di riempimento dei colori e, opzionalmente, replica ogni scrittura in un file snapshot sulla scheda SD.

### 4.2 Stato interno

```c
static uint16_t line_buf[SCREEN_WIDTH];   /* reused across every draw call */
```

Tutti i valori di colore memorizzati in `line_buf` e in `char_buf` per chiamata sono già scambiati in big-endian prima di essere passati a `gfx_flush()`.

### 4.3 Wrapper di flush interno

```c
static void gfx_flush(int x0, int y0, int x1, int y1,
                       const uint16_t *data, int count);
```

Questo è l'**unico percorso** attraverso il quale i pixel raggiungono l'hardware:

- Chiama sempre `st7796_i80_flush()`.
- Quando `ENABLE_SNAPSHOT` è definito, chiama anche `snap_write()`.

### 4.4 API pubblica

Tutti i parametri di colore sono valori **RGB565 nativi** (le funzioni chiamanti non eseguono lo byte-swapping). La libreria gestisce internamente l'endianness.

#### `gfx_init()`

```c
void gfx_init(void);
```

Attualmente è un no-op. Lo stato dello snapshot viene gestito su richiesta. Fornito per la simmetria dell'API con le implementazioni delle schede equivalenti.

#### `gfx_clear()`

```c
void gfx_clear(uint16_t color);
```

Riempie l'intero display con `color`. Esegue lo byte-swap del colore una volta, riempie `line_buf` con quel valore, quindi invia la stessa riga `SCREEN_HEIGHT` volte.

#### `gfx_draw_char()`

```c
void gfx_draw_char(int x, int y, char c, uint16_t fg, uint16_t bg);
```

Renderizza un singolo carattere dal font bitmap 8 × 16 integrato (`font8x16`):

1. Limita `c` all'intervallo stampabile `[0x20, 0x7E]`; in caso contrario sostituisce con `'?'`.
2. Cerca il glifo tramite `font8x16_get_glyph(c)`.
3. Espande ogni bit in un buffer di pixel locale `FONT_WIDTH × FONT_HEIGHT` usando i valori `fg_swap`/`bg_swap` già byte-swapped.
4. Ritaglia `x1`/`y1` ai limiti dello schermo e invia l'intero glifo in una singola chiamata.

#### `gfx_draw_string()`

```c
void gfx_draw_string(int x, int y, const char *str, uint16_t fg, uint16_t bg);
```

Chiama `gfx_draw_char()` per ogni carattere, avanzando `x` di `FONT_WIDTH`. Si ferma quando `x + FONT_WIDTH > SCREEN_WIDTH`.

#### `gfx_hline()`

```c
void gfx_hline(int x, int y, int w, uint16_t color);
```

Disegna una linea orizzontale. La ritaglia ai limiti dello schermo, riempie `line_buf[0..w-1]` con il colore scambiato ed esegue il flush come singolo intervallo di riga.

#### `gfx_vline()`

```c
void gfx_vline(int x, int y, int h, uint16_t color);
```

Disegna una linea verticale. Ogni pixel è una chiamata `gfx_flush()` separata a singolo pixel (una riga per iterazione).

#### `gfx_rect()`

```c
void gfx_rect(int x, int y, int w, int h, uint16_t color);
```

Disegna un rettangolo cavo usando quattro chiamate di linea:

```c
gfx_hline(x,     y,     w, color);   // top
gfx_hline(x,     y+h-1, w, color);   // bottom
gfx_vline(x,     y,     h, color);   // left
gfx_vline(x+w-1, y,     h, color);   // right
```

#### `gfx_fill_rect()`

```c
void gfx_fill_rect(int x, int y, int w, int h, uint16_t color);
```

Riempe un rettangolo pieno. Dopo il ritaglio, riempie `line_buf[0..w-1]` una volta ed esegue il flush `h` volte (una chiamata per riga).

### 4.5 Flusso delle chiamate di disegno

```mermaid
flowchart TD
    CALLER["Recupero / main.c\n(draw_header, draw_menu, draw_progress …)"]

    subgraph gfx["gfx.c"]
        PRIM["Funzioni primitive\ngfx_clear / gfx_fill_rect\ngfx_hline / gfx_vline / gfx_rect\ngfx_draw_char / gfx_draw_string"]
        SWAP["Scambio di byte del colore\nswapped = (color >> 8) | (color << 8)"]
        FILL["Riempire line_buf o char_buf"]
        GFLUSH["gfx_flush(x0,y0,x1,y1,data,count)"]
    end

    subgraph driver["st7796_i80.c"]
        TAKE["xSemaphoreTake(s_flush_done_sem)"]
        BSWAP["Scambio di byte dei pixel in scratch[]"]
        DMA["esp_lcd_panel_draw_bitmap()"]
        ISR["ISR di flush_ready_cb()\nxSemaphoreGiveFromISR()"]
    end

    SNAP["snap_write()\n(solo se ENABLE_SNAPSHOT)"]

    CALLER --> PRIM
    PRIM --> SWAP --> FILL --> GFLUSH
    GFLUSH -->|"st7796_i80_flush()"| TAKE
    GFLUSH -->|"#ifdef ENABLE_SNAPSHOT"| SNAP
    TAKE --> BSWAP --> DMA
    DMA -.->|"trasferimento completato"| ISR
```

---

## 5. Flusso dei dati

### 5.1 Il colore del pixel attraverso lo stack

Ogni livello aggiunge o rimuove uno scambio di byte. L'effetto netto è che lo ST7796 riceve sempre RGB565 in endianness nativo con ordine degli elementi BGR.

```mermaid
flowchart LR
    A["Caller\nRGB565 native\ne.g. 0xF800 = red"]
    B["gfx.c\nByte-swap → big-endian\n0x00F8"]
    C["line_buf / char_buf\nbig-endian RGB565\nin SRAM"]
    D["st7796_i80_flush()\nByte-swap → native\n0xF800 in scratch[]"]
    E["esp_lcd_panel_draw_bitmap()\nDMA → 8-bit i80 bus\nnative endian"]
    F["ST7796 panel\nBGR element order\nDisplayed correctly"]

    A -->|"(c>>8)|(c<<8)"| B
    B --> C
    C -->|"passato come data[]"| D
    D -->|"(v>>8)|(v<<8)"| E
    E --> F
```

> **Perché lo scambio doppio?** `gfx.c` segue la convenzione big-endian condivisa dal `gfx.c` di tutte le altre schede in questo progetto (originariamente scritto per pannelli SPI). Il driver i80 inverte lo scambio prima del passaggio al DMA. Questo mantiene uniforme il livello grafico su tutte le schede, adattandosi al livello di trasporto.

### 5.2 Layout della memoria del buffer statico

```
SRAM: line_buf[SCREEN_WIDTH]       480 × uint16_t = 960 bytes  (static in gfx.c)
SRAM: scratch[SCREEN_WIDTH]        480 × uint16_t = 960 bytes  (static local in st7796_i80_flush)

Total static RAM for render buffers: 1 920 bytes
No dynamic allocation anywhere in the render path.
```

---

## 6. Sottosistema snapshot

Quando compilato con `-DENABLE_SNAPSHOT`, ogni pixel inviato al display viene anche scritto in un file binario grezzo. Questo viene utilizzato durante i test di fabbrica per catturare lo stato dello schermo senza una fotocamera fisica.

### 6.1 Formato del file

```
Offset       Size      Type          Description
──────       ────      ──────────    ──────────────────────────────────────────
0            4 bytes   uint32_t LE   Width in pixels  (= SCREEN_WIDTH)
4            4 bytes   uint32_t LE   Height in pixels (= SCREEN_HEIGHT)
8            W×H×2     uint16_t[]    Raw RGB565, native endian, row-major,
                                     top-left origin
```

Dimensione totale del file: `8 + 480 × 320 × 2 = 307 208 bytes` (≈ 300 KB).

### 6.2 API pubblica dello snapshot

```c
bool gfx_snapshot_begin(const char *filepath);  // open file, write header, zero-fill pixel area
bool gfx_snapshot_end(void);                    // flush and close file
bool gfx_snapshot_is_capturing(void);           // true while file is open
```

`gfx_snapshot_begin()` precompila l'intera area di pixel con zeri, così qualsiasi regione non disegnata appare nera anziché contenere dati non inizializzati.

### 6.3 `snap_write()` interno

```c
static void snap_write(int x0, int y0, int x1, int y1,
                        const uint16_t *data_swapped, int count);
```

Chiamata da `gfx_flush()` per ogni riga quando una cattura è attiva. Si posiziona sull'offset di file corretto per ogni riga e converte i pixel big-endian in ingresso dal formato swapped a quello nativo prima di scrivere:

```
file_offset = SNAP_HEADER_SIZE + (row × SCREEN_WIDTH + x0) × sizeof(uint16_t)
```

### 6.4 Sequenza di cattura dello snapshot

```mermaid
sequenceDiagram
    participant MAIN as main.c (modulo di recupero)
    participant GFX  as gfx.c
    participant FILE as File snapshot (scheda SD)
    participant HW   as Display ST7796

    MAIN->>GFX: gfx_snapshot_begin("/sdcard/snap_001.raw")
    GFX->>FILE: fopen(), scrive intestazione di 8 byte
    GFX->>FILE: riempie con zeri 307 200 byte
    Note over GFX: s_snap_file != NULL

    loop Ridisegno completo dello schermo
        MAIN->>GFX: gfx_clear() / gfx_fill_rect() / draw_header() …
        GFX->>HW: st7796_i80_flush(row pixels)
        GFX->>FILE: snap_write(row pixels, un-swapped to native)
    end

    MAIN->>GFX: gfx_snapshot_end()
    GFX->>FILE: fclose()
    Note over GFX: s_snap_file = NULL
```

---

## 7. Riferimento della configurazione

Tutte le costanti dei pin hardware e la geometria del display sono definite in `hw_config.h` (specifiche della scheda, non fanno parte di questo modulo). I simboli consumati da questo modulo sono:

| Simbolo | Usato in | Significato |
|---|---|---|
| `SCREEN_WIDTH` | `gfx.c`, `st7796_i80.c` | Risoluzione orizzontale (480) |
| `SCREEN_HEIGHT` | `gfx.c` | Risoluzione verticale (320) |
| `TFT_DC_PIN` | `st7796_i80_init()` | GPIO di selezione Dati/Comando |
| `TFT_WR_PIN` | `st7796_i80_init()` | GPIO di strobo di scrittura |
| `TFT_CS_PIN` | `st7796_i80_init()` | GPIO di abilitazione del chip |
| `TFT_RST_PIN` | `st7796_i80_init()` | GPIO di reset |
| `TFT_DATA_PIN_0..7` | `st7796_i80_init()` | GPIO del bus dati parallelo a 8 bit |
| `TFT_PCLK_FREQ_HZ` | `st7796_i80_init()` | Frequenza del clock dei pixel i80 |
| `FONT_WIDTH` | `gfx.c` | Larghezza del glifo in pixel (8) |
| `FONT_HEIGHT` | `gfx.c` | Altezza del glifo in pixel (16) |
| `FONT_BYTES_PER_ROW` | `gfx.c` | Byte per riga di glifo (1 per un font largo 8) |
| `ENABLE_SNAPSHOT` | `gfx.c` (opzionale) | Flag di compilazione per abilitare la cattura snapshot su SD |

---

## 8. Dipendenze tra moduli

### 8.1 Diagramma delle dipendenze

```mermaid
graph TD
    subgraph THIS["esp32s3_zx3d50ce02s_usrc_4832_factory_app_display"]
        GFX["gfx.c"]
        I80["st7796_i80.c"]
    end

    subgraph SHARED_HW["display_drivers_i80 (componente hardware condiviso)"]
        DRV["disp_st7796_i80/\ndisp_st7796_i80_configure()\ndisp_st7796_i80_get_panel_handle()"]
    end

    subgraph FONTS["risorse font"]
        FONT["font8x16.h\nfont8x16_get_glyph()"]
    end

    subgraph BOARD_CFG["configurazione della scheda"]
        HWCFG["hw_config.h\nassegnazione dei pin, risoluzione"]
    end

    subgraph RECOVERY["esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery"]
        MAIN["main.c\ndraw_header(), draw_menu()\ndraw_progress(), …"]
    end

    subgraph LOG["log di fabbrica"]
        FLOG["factory_log.h\nFACTORY_LOGD()"]
    end

    MAIN -->|"chiama le API gfx_*"| GFX
    GFX -->|"chiama st7796_i80_flush()"| I80
    GFX --> FONT
    GFX --> HWCFG
    I80 -->|"disp_st7796_i80_configure()"| DRV
    I80 --> HWCFG
    I80 --> FLOG
    DRV -->|"bus i80 esp_lcd di ESP-IDF"| ESPIDF["ESP-IDF esp_lcd"]
```

### 8.2 Riepilogo dell'interfaccia di runtime

| Chiamante | Funzione | Scopo |
|---|---|---|
| `main.c` (modulo di recupero) | `gfx_init()` | Configurazione una tantum all'avvio |
| `main.c` | `gfx_clear()` | Schermo vuoto tra gli stati |
| `main.c` | `gfx_fill_rect()` | Regioni di sfondo, barre di avanzamento |
| `main.c` | `gfx_draw_string()` | Etichette, testo di stato |
| `main.c` | `gfx_rect()` | Bordi delle voci di menu |
| `main.c` | `gfx_hline()` / `gfx_vline()` | Divisori, indicatori |
| `main.c` | `gfx_snapshot_begin()` / `gfx_snapshot_end()` / `gfx_snapshot_is_capturing()` | Cattura dello snapshot di fabbrica |
| `gfx.c` | `st7796_i80_init()` | Chiamata una volta durante l'inizializzazione della scheda |
| `gfx.c` | `st7796_i80_flush()` | Trasferimento di pixel per riga |

---

## 9. Confronto con i moduli display equivalenti

Il livello display dell'applicazione di fabbrica segue lo stesso pattern a due file (`gfx.c` + un wrapper del driver del pannello) in tutte le schede di questo progetto. L'implementazione di questa scheda si distingue per il **bus parallelo i80 a 8 bit** e per la **progettazione del semaforo asincrono**, che condivide come pattern con la scheda HMI43v3 (pannello RM68120 i80 a 16 bit).

| Modulo | Controller | Bus | Byte-swap nel driver | Semaforo asincrono | Note |
|---|---|---|---|---|---|
| **Questo modulo** (zx3d50ce02s) | ST7796 | 8-bit i80 | ✅ | ✅ semaforo binario | 8 pin di dati + 8 padding `-1`; pin CS utilizzato; ordine BGR |
| [`esp32s3_hmi43v3_factory_app`](esp32s3_hmi43v3_factory_app.md) | RM68120 | 16-bit i80 | ✅ | ✅ (stesso pattern ISR) | Bus a 16 bit; nessun pin CS; ordine RGB |
| [`esp32s3_bzm_tft35_gt911_factory_app_display`](esp32s3_bzm_tft35_gt911_factory_app_display.md) | ST7796 | SPI | N/A | N/A | I trasferimenti SPI sono sincroni |
| `esp32_3248s035r` / `esp32_3248s035c` | ST7796 | SPI | N/A | N/A | Stesso controller, percorso SPI |
| `esp32s3_8048s043c` / `esp32s3_8048s050c` | ST7262 | Parallelo RGB | N/A | ✅ evento di vsync | I pannelli RGB usano la callback di vsync, non l'ISR di fine trasferimento |
| `esp32s3_4827s043c` | ILI9485 | Parallelo RGB | N/A | ✅ evento di vsync | Stesso pattern di vsync delle schede ST7262 |

### Confronto dei tipi di bus

```mermaid
flowchart LR
    subgraph SPI["SPI boards\n(synchronous)"]
        direction TB
        S1["gfx.c"] -->|"blocking SPI write\n(returns when done)"| S2["LCD"]
    end
    subgraph I80["i80 boards - this module\n(async DMA)"]
        direction TB
        I1["gfx.c"] -->|"scrittura DMA in coda"| I2["i80 ISR\n(semaphore give)"] -->|"la flush successiva sblocca"| I3["LCD"]
    end
    subgraph RGB["RGB-parallel boards\n(async vsync)"]
        direction TB
        R1["gfx.c"] -->|"scrittura nel framebuffer"| R2["vsync DMA\n(event callback)"] --> R3["LCD"]
    end
```

Per il driver hardware condiviso che supporta questo modulo, consulta la documentazione del modulo [`display_drivers_i80`](display_drivers_i80.md).

---

*Questo modulo fa parte del gruppo `esp32s3_zx3d50ce02s_usrc_4832_factory_app`. Per i sottosistemi correlati, consulta:*
- *[`esp32s3_zx3d50ce02s_usrc_4832_factory_app_input`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_input.md) — input di pulsanti, encoder e touch*
- *[`esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery.md) — logica di recupero OTA e sistema di menu*
- *[`esp32s3_zx3d50ce02s_usrc_4832_factory_app_flash_tools`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_flash_tools.md) — script di flash di fabbrica*
- *[`display_drivers_i80`](display_drivers_i80.md) — driver hardware condivisi ST7796 i80 e RM68120*
