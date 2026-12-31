---
title: "Modulo Factory Graphics"
---

# Modulo Factory Graphics

Il modulo `factory_graphics` è una libreria grafica 2D minimale e autonoma usata esclusivamente dalla **Factory Application**. Fornisce primitive di disegno a livello di pixel che scrivono direttamente sul controller LCD — bypassando completamente LVGL e lo stack dell'interfaccia del firmware principale — rendendola adatta ai test di fabbrica pre-boot, alle interfacce per il flash del firmware e alla cattura di snapshot durante la verifica di produzione.

Ogni scheda supportata ha una propria copia di `gfx.c` che adatta l'API pubblica unificata al driver LCD specifico della scheda e alla dimensione del font. Il contratto dell'API è identico in tutte le varianti.

> **Moduli correlati:**
> - [factory_app.md](factory_app.md) — voce principale della Factory Application e orchestrazione
> - [factory_lcd_drivers.md](factory_lcd_drivers.md) — funzioni di flush del driver LCD specifico della scheda che `gfx.c` incapsula
> - [factory_core.md](factory_core.md) — livello dell'interfaccia che chiama le funzioni helper `draw_*` che delegano a questo modulo
> - [factory_tools.md](factory_app.md) — strumento `snap2png.py` che converte i file snapshot grezzi in immagini PNG

---

## Panoramica dell'architettura

```mermaid
graph TD
    subgraph "Applicazione di fabbrica"
        MAIN["factory_core<br/>(main.c)<br/>draw_header / draw_menu<br/>draw_progress / ..."]
    end

    subgraph "factory_graphics (gfx.c)"
        API["API pubblica<br/>gfx_init · gfx_clear<br/>gfx_draw_char · gfx_draw_string<br/>gfx_hline · gfx_vline<br/>gfx_rect · gfx_fill_rect"]
        FLUSH["Wrapper di gfx_flush()<br/>(interno)"]
        SNAP["Sottosistema snapshot<br/>gfx_snapshot_begin/end<br/>gfx_snapshot_is_capturing<br/>snap_write() (interno)"]
        LINEBUF["line_buf[SCREEN_WIDTH] statico<br/>uint16_t - nessuna allocazione sull'heap"]
    end

    subgraph "factory_lcd_drivers"
        ST7796["st7796_flush()<br/>(SPI)"]
        ILI9341["ili9341_flush()<br/>(SPI)"]
        ILI9485["ili9485_flush()<br/>(RGB)"]
        ST7262["st7262_flush()<br/>(RGB parallelo)"]
        RM68120["rm68120_flush()<br/>(I80)"]
        ST7796I80["st7796_i80_flush()<br/>(I80)"]
    end

    subgraph "Fonts (a tempo di compilazione, per scheda)"
        F8["font8x16<br/>(schede 480x272)"]
        F11["font11x21<br/>(schede 320x480)"]
        F12["font12x24<br/>(schede 800x480)"]
    end

    subgraph "Snapshot Output"
        RAWFILE["File .snap grezzo<br/>nella scheda SD<br/>(RGB565, row-major)"]
        SNAP2PNG["snap2png.py<br/>(factory_tools)"]
        PNG["Immagine di anteprima PNG"]
    end

    MAIN -->|chiamate| API
    API --> FLUSH
    API --> LINEBUF
    FLUSH -->|specifico della scheda| ST7796
    FLUSH -->|specifico della scheda| ILI9341
    FLUSH -->|specifico della scheda| ILI9485
    FLUSH -->|specifico della scheda| ST7262
    FLUSH -->|specifico della scheda| RM68120
    FLUSH -->|specifico della scheda| ST7796I80
    FLUSH -->|"#ifdef ENABLE_SNAPSHOT"| SNAP
    SNAP --> RAWFILE
    RAWFILE --> SNAP2PNG --> PNG
    API -->|ricerca dei glifi| F8
    API -->|ricerca dei glifi| F11
    API -->|ricerca dei glifi| F12
```

---

## Matrice delle varianti di scheda

Ogni scheda ha il proprio `gfx.c` in `boards/<board>/Factory/main/`. L'implementazione è identica nella struttura; differiscono solo l'header del driver LCD incluso e l'header del font.

| Scheda | LCD Driver (fn di flush) | Bus | Font | Dimensioni dello schermo |
|---|---|---|---|---|
| `esp32_3248s035c` | `st7796_flush()` | SPI | `font11x21` | 320 x 480 |
| `esp32_3248s035r` | `st7796_flush()` | SPI | `font11x21` | 320 x 480 |
| `esp32s3_4827s043c` | `ili9485_flush()` | RGB | `font8x16` | 480 x 272 |
| `esp32s3_8048_touch_lcd_7` | `st7262_flush()` | RGB parallelo | `font12x24` | 800 x 480 |
| `esp32s3_8048s043c` | `st7262_flush()` | RGB parallelo | `font12x24` | 800 x 480 |
| `esp32s3_8048s050c` | `st7262_flush()` | RGB parallelo | `font12x24` | 800 x 480 |
| `esp32s3_8048s070c` | `st7262_flush()` | RGB parallelo | `font12x24` | 800 x 480 |
| `esp32s3_bzm_tft35_gt911` | `st7796_flush()` | SPI | `font11x21` | 320 x 480 |
| `esp32s3_hmi43v3` | `rm68120_flush()` | I80 | specifico della scheda | specifico della scheda |
| `esp32s3_zx3d50ce02s_usrc_4832` | `st7796_i80_flush()` | I80 | specifico della scheda | specifico della scheda |
| `pibot_pendant_v1_0` | `ili9341_flush()` | SPI | specifico della scheda | 240 x 320 |

> **Nota:** `SCREEN_WIDTH` e `SCREEN_HEIGHT` sono definiti nell'`hw_config.h` locale della scheda. `gfx.c` non hard-coda mai le dimensioni del display — tutti i riferimenti alle dimensioni passano da queste macro.

---

## Relazioni tra i componenti

```mermaid
graph LR
    subgraph "Per scheda  boards/board/Factory/main/"
        GFX["gfx.c / gfx.h"]
        LCD["Driver LCD .c/.h<br/>(st7796 / ili9341 / st7262 / ...)"]
        FONT["Bitmap font .c/.h<br/>(font11x21 / font8x16 / font12x24)"]
        HW["hw_config.h<br/>SCREEN_WIDTH / SCREEN_HEIGHT<br/>FONT_WIDTH / FONT_HEIGHT<br/>FONT_BYTES_PER_ROW"]
        MAIN_C["main.c<br/>(factory_core)"]
    end

    GFX -->|include| LCD
    GFX -->|include| FONT
    GFX -->|include| HW
    MAIN_C -->|"chiama gfx_*()"| GFX
    LCD -->|"Trasferimento SPI / RGB / I80"| DISPLAY["LCD fisico"]
```

## Riferimento dell'API pubblica

Tutte le funzioni seguenti sono dichiarate in `gfx.h` e hanno firme identiche in ogni variante di scheda.

### Inizializzazione

#### `void gfx_init(void)`

Inizializza il sottoprogramma grafico. Attualmente è un segnaposto senza operazioni — la cattura degli snapshot viene aperta su richiesta tramite `gfx_snapshot_begin()`. Deve essere chiamata una volta prima di qualsiasi altra funzione `gfx_*`.

---

### Disegno di primitive

Tutti i colori sono **RGB565** a 16 bit nell'ordine dei byte dell'host (nativo). Il modulo gestisce internamente lo scambio dei byte per i display SPI prima dell'invio all'hardware.

#### `void gfx_clear(uint16_t color)`

Riempie l'intero schermo con un colore uniforme. Usa il `line_buf` statico e esegue il flush di una riga alla volta per evitare grandi allocazioni sullo stack.

| Parametro | Descrizione |
|---|---|
| `color` | Colore di riempimento RGB565 (ordine dei byte dell'host) |

---

#### `void gfx_draw_char(int x, int y, char c, uint16_t fg, uint16_t bg)`

Renderizza un singolo carattere ASCII (0x20-0x7E) nella posizione di pixel `(x, y)`. I caratteri non stampabili vengono sostituiti con `?`. Il glifo viene renderizzato in un buffer temporaneo sullo stack (`FONT_WIDTH x FONT_HEIGHT` pixel) e poi inviato con una singola chiamata di scrittura LCD.

| Parametro | Descrizione |
|---|---|
| `x`, `y` | Angolo in alto a sinistra della cella del carattere, in pixel |
| `c` | Carattere ASCII da renderizzare |
| `fg` | Colore di primo piano (inchiostro), RGB565 |
| `bg` | Colore di sfondo, RGB565 |

**Ritaglio:** i caratteri che si estenderebbero oltre il bordo destro o inferiore vengono ritagliati al confine dello schermo. Se `x < 0` o `y < 0` il character viene saltato completamente.

---

#### `void gfx_draw_string(int x, int y, const char *str, uint16_t fg, uint16_t bg)`

Renderizza una stringa terminata da null chiamando `gfx_draw_char()` per ogni carattere, avanzando `x` di `FONT_WIDTH` per carattere. Si arreste al bordo destro dello schermo senza andare a capo.

| Parametro | Descrizione |
|---|---|
| `x`, `y` | Posizione della linea base del primo carattere, in pixel |
| `str` | Stringa ASCII terminata da null |
| `fg`, `bg` | Colori di primo piano e di sfondo, RGB565 |

---

#### `void gfx_hline(int x, int y, int w, uint16_t color)`

Disegna una linea orizzontale di larghezza `w` a partire da `(x, y)`. Riempe `line_buf` con il colore ed esegue un singolo flush LCD. Ritagliata ai limiti dello schermo.

| Parametro | Descrizione |
|---|---|
| `x`, `y` | Posizione iniziale |
| `w` | Larghezza in pixel |
| `color` | Colore della linea in RGB565 |

---

#### `void gfx_vline(int x, int y, int h, uint16_t color)`

Disegna una linea verticale di altezza `h` a partire da `(x, y)`. Esegue un flush di un singolo pixel per ogni riga. Ritagliata ai limiti dello schermo.

| Parametro | Descrizione |
|---|---|
| `x`, `y` | Posizione iniziale |
| `h` | Altezza in pixel |
| `color` | Colore della linea in RGB565 |

---

#### `void gfx_rect(int x, int y, int w, int h, uint16_t color)`

Disegna il contorno di un rettangolo vuoto. Composto internamente da quattro chiamate a `gfx_hline()` e `gfx_vline()`: bordo superiore, bordo inferiore, bordo sinistro, bordo destro.

| Parametro | Descrizione |
|---|---|
| `x`, `y` | Angolo in alto a sinistra |
| `w`, `h` | Larghezza e altezza in pixel |
| `color` | Colore del contorno in RGB565 |

---

#### `void gfx_fill_rect(int x, int y, int w, int h, uint16_t color)`

Disegna un rettangolo pieno. Riempe `line_buf` con il colore una volta sola, poi esegue il flush riga per riga. Ritagliato ai limiti dello schermo.

| Parametro | Descrizione |
|---|---|
| `x`, `y` | Angolo in alto a sinistra |
| `w`, `h` | Larghezza e altezza in pixel |
| `color` | Colore di riempimento in RGB565 |

---

### API snapshot

Il sottoprogramma snapshot viene compilato solo quando `ENABLE_SNAPSHOT` è definito in fase di build. Quando la macro è assente, `gfx_snapshot_begin()` e `gfx_snapshot_end()` restituiscono `false` e `gfx_snapshot_is_capturing()` restituisce `false`: tutte le altre funzioni di disegno si comportano normalmente.

#### `bool gfx_snapshot_begin(const char *filepath)`

Apre un file binario grezzo in `filepath` (deve essere un percorso su un filesystem montato, tipicamente la scheda SD) e inizia a intercettare tutte le chiamate a `gfx_flush()` per copiare i dati dei pixel nel file simultaneamente all'output sul display.

Il file viene immediatamente preallocato e azzerato all'apertura, così che ogni regione non ridisegnata esplicitamente resti nera invece di contenere dati spazzatura.

| Parametro | Descrizione |
|---|---|
| `filepath` | Percorso completo del file di output, ad esempio `/sdcard/snap0001.snap` |

**Restituisce:** `true` in caso di successo; `false` se una cattura è già in corso o se il file non può essere creato (errore registrato tramite `ESP_LOGE`).

**Formato del file scritto:**
```
Offset  0 : uint32_t  width   (little-endian)
Offset  4 : uint32_t  height  (little-endian)
Offset  8 : uint16_t  pixels[height][width]   native RGB565, row-major
```
Dimensioni totali del file: `8 + SCREEN_WIDTH x SCREEN_HEIGHT x 2` byte.

> **Responsabilità del chiamante:** dopo aver chiamato `gfx_snapshot_begin()`, il chiamante deve attivare un ridisegno completo dello schermo prima di chiamare `gfx_snapshot_end()`. Vengono catturate solo le operazioni di disegno eseguite in quella finestra.

---

#### `bool gfx_snapshot_end(void)`

Chiude il file dello snapshot e interrompe l'intercettazione dei pixel.

**Restituisce:** `true` in caso di successo; `false` se nessuna cattura era in corso.

---

#### `bool gfx_snapshot_is_capturing(void)`

Restituisce `true` se un file di snapshot è attualmente aperto e i dati dei pixel vengono catturati.

---

## Flusso dei dati

### Percorso di disegno normale

```mermaid
sequenceDiagram
    participant APP as factory_core (main.c)
    participant GFX as gfx.c
    participant LCD as Driver LCD (st7796 / st7262 / ...)
    participant HW as Display fisico

    APP->>GFX: gfx_draw_string(x, y, "Hello", fg, bg)
    loop per carattere
        GFX->>GFX: gfx_draw_char() - costruisce char_buf sullo stack
        GFX->>GFX: gfx_flush(x, y, x1, y1, char_buf, count)
        GFX->>LCD: st7796_flush() / st7262_flush() / ...
        LCD->>HW: Trasferimento pixel SPI / RGB / I80
    end
```

### Percorso di cattura dello snapshot

```mermaid
sequenceDiagram
    participant APP as factory_core (main.c)
    participant GFX as gfx.c
    participant LCD as Driver LCD
    participant FILE as File .snap sulla scheda SD

    APP->>GFX: gfx_snapshot_begin("/sdcard/snap0001.snap")
    GFX->>FILE: fopen() - scrive l'intestazione di 8 byte, precompila con zeri

    note over APP,FILE: Il chiamante innesca il ridisegno completo dello schermo

    APP->>GFX: gfx_clear(BLACK)
    GFX->>GFX: gfx_flush() chiamata per riga
    GFX->>LCD: st7262_flush(...)
    GFX->>FILE: snap_write() - fseek all'offset della riga, fwrite RGB565 nativo

    APP->>GFX: gfx_draw_string(...)
    GFX->>GFX: gfx_flush() chiamata per carattere
    GFX->>LCD: st7262_flush(...)
    GFX->>FILE: snap_write() - fseek alla regione del carattere, fwrite

    APP->>GFX: gfx_snapshot_end()
    GFX->>FILE: fclose()

    note over FILE: File .snap completo sulla scheda SD
    note over FILE: factory_tools snap2png.py converte in PNG
```

### Flusso di codifica dei colori

```mermaid
flowchart LR
    A["Chiamata API<br/>color = native RGB565<br/>(ordine dei byte dell'host)"]
    B["Scambio di byte per il bus SPI<br/>swapped = (color >> 8) | (color << 8)"]
    C["Memorizzato in line_buf / char_buf"]
    D["gfx_flush() verso il driver LCD<br/>(big-endian sul bus SPI)"]
    E["snap_write()<br/>ripristino dell'ordine nativo<br/>native = (sw >> 8) | (sw << 8)"]
    F["Scritto nel file .snap<br/>(RGB565 nativo LE)"]

    A --> B --> C --> D
    C --> E --> F
```

> **Perché due byte-swap?** I controller LCD SPI si aspettano RGB565 big-endian sulla linea. I buffer di rendering contengono dati già scambiati, pronti per il driver LCD. Lo scrittore di snapshot riceve questi stessi buffer già scambiati e annulla lo scambio prima di salvarli su disco, producendo RGB565 little-endian nativo che `snap2png.py` può leggere direttamente senza alcuna trasformazione aggiuntiva.

---

## Note interne sul design

### Buffer di riga statico

Un unico `static uint16_t line_buf[SCREEN_WIDTH]` è condiviso tra `gfx_clear()`, `gfx_hline()` e `gfx_fill_rect()`. Questo elimina ogni allocazione sull'heap dai percorsi di rendering critici e garantisce un uso prevedibile della memoria nell'ambiente vincolato dell'app di fabbrica.

Il percorso di disegno dei caratteri usa un buffer **nello stack** locale di `FONT_WIDTH x FONT_HEIGHT` pixel (massimo 288 byte per font12x24). Tutti i buffer restano entro i limiti di allocazione sicuri per l'ambiente di fabbrica di ESP32.

### Nessuna dipendenza da LVGL

`gfx.c` non ha alcuna dipendenza da LVGL. Questo è intenzionale: l'app di fabbrica viene avviata prima dell'applicazione principale, non inizializza lo scheduler né il task di LVGL e richiede un output di pixel semplice e deterministico con un overhead di inizializzazione minimo. Per il sistema UI del firmware principale, vedi [display_core.md](ui_core.md).

### Clipping

Ogni primitiva di disegno convalida e ritaglia le coordinate prima di chiamare `gfx_flush()`. Le coordinate che cadono completamente fuori da `[0, SCREEN_WIDTH) x [0, SCREEN_HEIGHT)` non producono output senza causare crash.

### Calcolo dell'offset dei byte dello snapshot

```c
long offset = SNAP_HEADER_SIZE + (long)(row * SCREEN_WIDTH + x0) * 2;
fseek(s_snap_file, offset, SEEK_SET);
```

`fseek()` viene chiamata una volta per ogni riga aggiornata all'interno della regione disegnata. Questo modello di scrittura ad accesso casuale consente alle singole chiamate di disegno (caratteri, rettangoli) di aggiornare solo la propria regione del file senza necessità di un framebuffer completo in RAM.

### Pre-allocazione dello snapshot

`gfx_snapshot_begin()` scrive l'intera area di pixel `SCREEN_WIDTH x SCREEN_HEIGHT x 2` come zeri, usando scritture a blocchi di 512 byte. Questo garantisce un'immagine completa e valida anche se il chiamante non ridisegna ogni pixel, ed evita dati indefiniti nelle regioni dello schermo non utilizzate.

---

## Posizioni dei file

```
boards/
├── esp32_3248s035c/Factory/main/gfx.c           ST7796 / font11x21
├── esp32_3248s035r/Factory/main/gfx.c           ST7796 / font11x21
├── esp32s3_4827s043c/Factory/main/gfx.c         ILI9485 / font8x16
├── esp32s3_8048_touch_lcd_7/Factory/main/gfx.c  ST7262  / font12x24
├── esp32s3_8048s043c/Factory/main/gfx.c         ST7262  / font12x24
├── esp32s3_8048s050c/Factory/main/gfx.c         ST7262  / font12x24
├── esp32s3_8048s070c/Factory/main/gfx.c         ST7262  / font12x24
├── esp32s3_bzm_tft35_gt911/Factory/main/gfx.c   ST7796  / font11x21
├── esp32s3_hmi43v3/Factory/main/gfx.c           RM68120 / board-specific font
├── esp32s3_zx3d50ce02s_usrc_4832/Factory/main/gfx.c  ST7796 I80 / board-specific font
└── pibot_pendant_v1_0/Factory/main/gfx.c        ILI9341 / board-specific font
```

---

## Riepilogo delle dipendenze

```mermaid
graph TD
    GFX["gfx.c"]

    GFX --> GFX_H["gfx.h<br/>dichiarazioni dell'API pubblica"]
    GFX --> HW_CFG["hw_config.h<br/>SCREEN_WIDTH, SCREEN_HEIGHT<br/>FONT_WIDTH, FONT_HEIGHT<br/>FONT_BYTES_PER_ROW"]
    GFX --> LCD_DRV["Header del driver LCD della scheda<br/>st7796.h / ili9341.h / st7262.h / ili9485.h / ..."]
    GFX --> FONT_H["Header dei font<br/>font11x21.h / font8x16.h / font12x24.h<br/>fornisce font_get_glyph()"]
    GFX -->|"solo ENABLE_SNAPSHOT"| STDIO["stdio.h  errno.h  esp_log.h"]
    GFX --> STRING["string.h - memset per il riempimento iniziale dello snapshot"]
```

| Header / Libreria | Ruolo |
|---|---|
| `gfx.h` | Dichiarazioni dell'API pubblica (inclusa da `main.c` e da altri chiamanti) |
| `hw_config.h` | Macro delle dimensioni dello schermo e dei font (valori specifici della scheda) |
| `st7796.h` / `ili9341.h` / `st7262.h` / `ili9485.h` | Dichiarazione della funzione di flush del driver LCD |
| `font11x21.h` / `font8x16.h` / `font12x24.h` | Tabelle bitmap dei glifi e ricerca `font*_get_glyph()` |
| `<string.h>` | `memset()` per il pre-popolamento del file snapshot |
| `<stdio.h>`, `<errno.h>` | I/O del file snapshot (`fopen`, `fwrite`, `fseek`, `fclose`) |
| `esp_log.h` | Messaggi di stato dello snapshot `ESP_LOGI` / `ESP_LOGE` / `ESP_LOGW` |
