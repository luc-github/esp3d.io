---
title: "esp32s3_8048s070c_factory_app_display"
---

# esp32s3_8048s070c_factory_app_display

Sottosistema display per l'applicazione Factory della scheda ESP32-S3 8048S070C. Fornisce un'API grafica software leggera (`gfx.c`) supportata da un driver sottile per il pannello EK9716 RGB-parallelo (`ek9716.c`), che gestisce un display touch capacitivo da 7 pollici 800×480 durante i test di factory, il flash del firmware e le operazioni di aggiornamento da scheda SD.

---

## Indice

1. [Panoramica del modulo](#panoramica-del-modulo)
2. [Architettura](#architettura)
3. [Descrizione dei componenti](#descrizione-dei-componenti)
   - [gfx — API grafica](#gfx--api-grafiche)
   - [ek9716 — Wrapper del driver del pannello RGB](#ek9716--wrapper-del-driver-del-pannello-rgb)
   - [font12x24 — Font bitmap](#font12x24--font-bitmap)
   - [hw_config — Costanti hardware](#hw_config--costanti-hardware)
4. [Flusso dei dati](#flusso-dei-dati)
5. [Pipeline dei colori e convenzione di byte-swap](#pipeline-dei-colori-e-convenzione-del-byte-swap)
6. [Funzione snapshot](#funzione-snapshot)
7. [Riferimento dell'API](#riferimento-dellapi)
8. [Decisioni di progettazione principali](#decisioni-di-design-principali)
9. [Dipendenze e moduli correlati](#dipendenze-e-moduli-correlati)

---

## Panoramica del modulo

Questo modulo copre due file sorgente e i loro header:

| File | Ruolo |
|------|------|
| `Factory/main/gfx.c` + `gfx.h` | API di disegno pubblica: clear, testo, linee, rettangoli, snapshot |
| `Factory/main/ek9716.c` + `ek9716.h` | Driver del pannello RGB-parallelo: init, retroilluminazione, flush dei pixel |
| `Factory/main/font12x24.c` + `font12x24.h` | Font bitmap 12×24 generato automaticamente (ASCII 0x20–0x7E) |
| `Factory/main/hw_config.h` | Definizioni dei pin specifiche della scheda e dimensioni dello schermo |

**Target hardware:** ESP32-S3, pannello EK9716 RGB 800×480 (orizzontale nativo, parallelo a 16 bit), touch capacitivo GT911 (I²C), scheda SD (SPI).

**Contesto:** L'app Factory è un'applicazione ESP-IDF autonoma flashata in una partizione factory dedicata. Eseguita prima del firmware principale della pulsantiera, fornisce un menu di recupero/aggiornamento. Questo modulo display renderizza tale menu interamente in C, senza dipendenza da LVGL: vedi [esp32s3_8048s070c_factory_app_main](esp32s3_8048s070c_factory_app_main.md) per la logica del menu che chiama queste funzioni.

---

## Architettura

```mermaid
graph TD
    A["esp32s3_8048s070c_factory_app_main\n(main.c - menu, azioni)"]
    B["gfx.c\n(API di disegno)"]
    C["ek9716.c\n(Wrapper del driver del pannello RGB)"]
    D["disp_ek9716\n(Componente driver HW condivisa)"]
    E["esp_lcd_rgb_panel\n(ESP-IDF, framebuffer PSRAM)"]
    F["font12x24.c\n(Font bitmap)"]
    G["hw_config.h\n(Pin, SCREEN_WIDTH/HEIGHT)"]
    H["Scheda SD\n(File .raw di snapshot)"]

    A -->|"gfx_clear / gfx_draw_string\ngfx_fill_rect / gfx_rect\ngfx_snapshot_begin/end"| B
    B -->|"gfx_flush()\n(wrapper interno)"| C
    B -->|"font12x24_get_glyph()"| F
    B -->|"SCREEN_WIDTH / SCREEN_HEIGHT"| G
    C -->|"disp_ek9716_configure()\nesp_lcd_panel_draw_bitmap()"| D
    D --> E
    C -->|"gpio_set_level(TFT_LED)"| G
    B -.->|"ENABLE_SNAPSHOT\nsnap_write()"| H

    style H stroke-dasharray: 5 5
```

---

## Descrizione dei componenti

### gfx — API grafiche

**File:** `boards/esp32s3_8048s070c/Factory/main/gfx.c`

La superficie di disegno pubblica per l'applicazione Factory. Tutte le chiamate di disegno seguono lo stesso schema:

1. Applica il clipping dello schermo.
2. Costruisce una riga di pixel RGB565 big-endian in un buffer di riga statico da 800 pixel.
3. Chiama il wrapper interno `gfx_flush()`, che inoltra a `ek9716_flush()` e, quando la cattura dello snapshot è attiva, chiama anche `snap_write()`.

**Risorse statiche:**

```c
static uint16_t line_buf[SCREEN_WIDTH];   /* 800 × 2 = 1 600 bytes, reused per row */
static FILE    *s_snap_file = NULL;       /* NULL when not capturing (ENABLE_SNAPSHOT only) */
```

`gfx_init()` è volutamente vuoto: l'inizializzazione è gestita dal driver del pannello (`ek9716_init()`), che viene chiamato da `main.c` prima di `gfx_init()`.

---

### ek9716 — Wrapper del driver del pannello RGB

**File:** `boards/esp32s3_8048s070c/Factory/main/ek9716.c`

Un wrapper sottile sul componente condiviso `hardware/drivers_video_rgb/disp_ek9716` (lo stesso driver usato dal firmware principale della pulsantiera). Responsabilità principali:

- Configura `esp_lcd_rgb_panel` con i parametri di timing esatti della scheda (HSYNC, VSYNC, DE, PCLK, 16 pin dati).
- Controlla il GPIO della retroilluminazione (solo acceso/spento: nessuna regolazione PWM necessaria per un menu di ripristino).
- Riceve i dati dei pixel RGB565 big-endian da `gfx.c`, ne inverte i byte nell'ordine nativo e li scrive nel framebuffer nella PSRAM tramite `esp_lcd_panel_draw_bitmap()`.

**Risorse statiche:**

```c
static esp_lcd_panel_handle_t s_panel = NULL;
static uint16_t scratch[SCREEN_WIDTH];    /* byte-swap scratch buffer, prevents in-place aliasing */
```

**Parametri di timing principali per il pannello EK9716 da 7":**

| Parametro | Valore |
|-----------|-------|
| Clock dei pixel | 12 MHz |
| Risoluzione | 800 × 480 |
| Impulso HSYNC / back porch / front porch | 30 / 16 / 210 |
| Impulso VSYNC / back porch / front porch | 13 / 10 / 22 |
| Bordo attivo di PCLK | Negativo |
| Posizione del framebuffer | PSRAM (`fb_in_psram = true`) |

> **Nota sul clock dei pixel:** il commento in `hw_config.h` indica 12 MHz come valore iniziale. Se dopo il flash iniziale compare il sintomo di "spostamento orizzontale pulito dello schermo", abbassa il clock (ad es. a 11 MHz o 10 MHz): si tratta dello stesso schema di diagnosi osservato su `esp32s3_8048s050c`. Vedi [`docs/architecture/display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) per la metodologia generale di diagnosi di orientamento/timing.

---

### font12x24 — Font bitmap

**File:** `boards/esp32s3_8048s070c/Factory/main/font12x24.c` (generato automaticamente)

| Proprietà | Valore |
|----------|-------|
| Dimensione dei glifi | 12 × 24 pixel |
| Byte per glifo | 48 (24 righe × 2 byte/riga) |
| Intervallo di caratteri | ASCII 0x20 (spazio) – 0x7E (`~`) |
| Ordine dei bit | MSB per primo all'interno di ogni byte |

I caratteri fuori dall'intervallo stampabile vengono sostituiti con `?` da `gfx_draw_char()`. I dati del font sono compilati nella flash del firmware, non caricati dalla scheda SD. Rigenerare con `Factory/tools/generate_font/generate_font.py` (vedi [esp32s3_8048s070c_factory_app_tools](esp32s3_8048s070c_factory_app_tools.md)).

---

### hw_config — Costanti hardware

**File:** `boards/esp32s3_8048s070c/Factory/main/hw_config.h`

Definisce tutta la configurazione hardware specifica della scheda, utilizzata da `gfx.c`, `ek9716.c`, `touch.c`, `sdcard.c`, `buttons.c` e `buzzer.c`.

**Costanti dello schermo (usate da gfx.c):**

```c
#define SCREEN_WIDTH   800
#define SCREEN_HEIGHT  480
```

A differenza della scheda 4827s043c (che ha un montaggio a pannello ruotato di 90° e richiede costanti separate per le dimensioni fisiche/logiche), questo pannello è nativamente in orizzontale. Le dimensioni fisiche e logiche sono identiche — `DISP_EK9716_ORIENTATION_LANDSCAPE` è un puro passthrough senza trasformazioni `swap_xy` o a specchio.

**Riepilogo dei pin periferici:**

| Periferica | Note |
|------------|------|
| Pannello RGB | 16 pin dati (GPIO 1–48), HSYNC(39)/VSYNC(40)/DE(41)/PCLK(42), retroilluminazione GPIO 2 |
| Touch (GT911) | I²C0, SDA=19, SCL=20, RST=38, INT=NC (pin di interrupt non collegato per impostazione predefinita) |
| Scheda SD | SPI2, MISO=13, MOSI=11, CLK=12, CS=10, 20 MHz |
| Pulsanti | Non montati (GPIO_NUM_NC) |
| Buzzer | Non montato (GPIO_NUM_NC) |
| Encoder | Non montato (GPIO_NUM_NC) |

---

## Flusso dei dati

```mermaid
sequenceDiagram
    participant M as main.c
    participant G as gfx.c
    participant E as ek9716.c
    participant P as esp_lcd_rgb_panel<br/>(PSRAM FB)
    participant S as Scheda SD<br/>(istantanea)

    M->>G: gfx_clear(COLOR_BLACK)
    loop per ogni riga y = 0..479
        G->>G: riempi line_buf[800] con il colore con byte scambiati in big-endian
        G->>E: gfx_flush(0, y, 799, y, line_buf, 800)
        E->>E: inverti i byte di line_buf → scratch[800]
        E->>P: esp_lcd_panel_draw_bitmap(x0,y0, x1+1,y1+1, scratch)
    end

    M->>G: gfx_draw_string(x, y, "Update?", WHITE, BLACK)
    loop per ogni carattere c
        G->>G: font12x24_get_glyph(c) → bitmap di 48 byte
        G->>G: espandi il glifo in char_buf[288 pixel]
        G->>E: gfx_flush(x, y, x+11, y+23, char_buf, 288)
        E->>E: inverti i byte in scratch, draw_bitmap
        E->>P: esp_lcd_panel_draw_bitmap(...)
    end

    Note over M,S: Cattura dell'istantanea (ENABLE_SNAPSHOT)
    M->>G: gfx_snapshot_begin("/sdcard/snap000.raw")
    G->>S: fopen → scrivi l'intestazione di 8 byte → precompila con 768000 byte a zero
    M->>G: gfx_fill_rect(...) [ridisegno completo]
    G->>E: gfx_flush(...)
    G->>S: snap_write() - scambio di byte per tornare al formato nativo, fseek+fwrite per riga
    M->>G: gfx_snapshot_end()
    G->>S: fclose
```

---

## Pipeline dei colori e convenzione del byte-swap

Due operazioni di byte-swap attraversano l'intero stack. Si annullano a vicenda per il percorso del display, ma ciascuna ha uno scopo architettonico distinto:

```mermaid
graph LR
    A["gfx.c - chiamante\nRGB565 nativo\nes. COLOR_WHITE = 0xFFFF"]
    B["gfx.c - line_buf\nScambio big-endian applicato\n(convenzione SPI, condivisa\ntra tutte le schede)"]
    C["ek9716.c - scratch\nEndian nativo ripristinato\n(il pannello RGB richiede nativo)"]
    D["PSRAM framebuffer\nRGB565 nativo"]
    E["Pannello EK9716 fisico\nbus parallelo a 16 bit"]

    A -->|"swapped = (color>>8)|(color<<8)"| B
    B -->|"native = (sw>>8)|(sw<<8)\nin ek9716_flush()"| C
    C --> D
    D --> E
```

**Perché big-endian in `gfx.c`?** Il file `gfx.c` è una convenzione condivisa, usata su tutte le schede di questo repository. I pannelli SPI (ILI9341, ST7796, ecc.) trasmettono i byte MSB-first e i controller del pannello si aspettano RGB565 big-endian: `gfx.c` applica quindi lo swap una sola volta e tutti i driver delle schede SPI ricevono l'ordine dei byte corretto in modo trasparente. Per questa scheda RGB parallela, `ek9716.c` inverte lo swap prima di chiamare `esp_lcd_panel_draw_bitmap()`.

**Perché un buffer scratch separato in `ek9716.c`?** `gfx_hline()`, `gfx_fill_rect()` e `gfx_clear()` riempiono `line_buf` una volta e chiamano `gfx_flush()` una volta per riga con lo *stesso puntatore al buffer*. Se `ek9716_flush()` scambiasse i byte sul posto, la seconda chiamata di riga riceverebbe dati già scambiati e li scambierebbe di nuovo, producendo righe con colori alternati errati. La `scratch[SCREEN_WIDTH]` statica in `ek9716.c` scrive in un buffer separato, lasciando `line_buf` invariato tra le righe. Questo è stato individuato per la prima volta nell'implementazione `ili9485.c` della scheda `esp32s3_4827s043c`.

**Byte-swap dello snapshot:** `snap_write()` in `gfx.c` riceve dati big-endian dal buffer di riga interno di `gfx.c` e inverte lo swap prima di scrivere su file:

```c
uint16_t native = (sw >> 8) | (sw << 8);
fwrite(&native, sizeof(uint16_t), 1, s_snap_file);
```

In questo modo si garantisce che il file snapshot `.raw` contenga RGB565 in endianness nativa, come previsto da `snap2png.py`.

---

## Funzione snapshot

Il sistema di snapshot acquisce uno screenshot binario sulla scheda SD durante un ciclo di ridisegno a schermo intero. È compilato condizionalmente tramite il flag preprocessor `ENABLE_SNAPSHOT`.

### Formato del file

```
Offset    Size    Content
------    ----    -------
0         4       Width  (uint32_t, little-endian) — always 800
4         4       Height (uint32_t, little-endian) — always 480
8         N×2     Raw RGB565 pixels (native/little-endian, row-major)
                  N = 800 × 480 = 384 000 pixels → 768 000 bytes
Total             768 008 bytes per snapshot
```

### Ciclo di vita dell'acquisizione

```mermaid
stateDiagram-v2
    [*] --> Idle : s_snap_file == NULL
    Idle --> Capturing : gfx_snapshot_begin(filepath)\nfopen → scrive header di 8 byte\n→ pre-impiena 768 000 byte a zero
    Capturing --> Capturing : Ogni chiamata a gfx_flush() invoca snap_write()\n(i pixel vengono scritti all'offset di file calcolato per riga)
    Capturing --> Idle : gfx_snapshot_end() → fclose
    Idle --> [*]
```

**Pattern di utilizzo previsto** (orchestrato da `main.c`):
1. Monta la scheda SD (tramite `sdcard_mount()`).
2. Trova il nome del file snapshot successivo disponibile (`snap_find_next_number()` in `main.c`).
3. Chiama `gfx_snapshot_begin("/sdcard/snap000.raw")`.
4. Esegui un **ridisegno completo** dello stato dello schermo desiderato — gli zeri precompilati fanno sì che qualsiasi regione non ridisegnata durante questa finestra appaia nera.
5. Chiama `gfx_snapshot_end()`.
6. Il file è immediatamente leggibile sulla scheda SD.

`gfx_snapshot_is_capturing()` consente a chi la chiama di verificare lo stato dell'acquisizione senza accedere al puntatore interno `s_snap_file` — usata in `main.c` per proteggere le funzioni `snapshot_check()` / `snapshot_take()`.

### Conversione in PNG

Strumento: `boards/esp32s3_8048s070c/Factory/tools/raw2png/snap2png.py`

```bash
# Single file
python snap2png.py snap000.raw

# Batch — all .raw files in current directory
python snap2png.py snap*.raw

# Custom output path
python snap2png.py snap000.raw -o screenshot.png
```

Requisiti: `pip install Pillow`

Lo strumento decodifica RGB565 → RGB888 in endianness nativa (con espansione dei canali a 5 e 6 bit) per ogni pixel e salva un PNG standard. Consulta [esp32s3_8048s070c_factory_app_tools](esp32s3_8048s070c_factory_app_tools.md) per l'elenco completo degli strumenti.

---

## Riferimento dell'API

### gfx.h — API di disegno pubblica

Tutte le coordinate sono espresse in pixel. L'origine (0, 0) è l'angolo in alto a sinistra. Tutte le funzioni limitano silenziosamente i valori ai confini dello schermo (0–799 × 0–479). I colori sono valori RGB565 espressi nell'ordine nativo naturale del chiamante.

**Funzioni di supporto per i colori:**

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
| `gfx_init` | `void gfx_init(void)` | Segnaposto senza operazioni. Deve essere chiamata dopo `ek9716_init()`. |
| `gfx_clear` | `void gfx_clear(uint16_t color)` | Riempe l'intero schermo 800×480. Invia 480 chiamate di flush (una per riga). |
| `gfx_draw_char` | `void gfx_draw_char(int x, int y, char c, uint16_t fg, uint16_t bg)` | Rende un carattere ASCII 12×24 px. Un `c` fuori intervallo viene renderizzato come `?`. |
| `gfx_draw_string` | `void gfx_draw_string(int x, int y, const char *str, uint16_t fg, uint16_t bg)` | Rende una stringa terminata da null da sinistra a destra; si ferma al bordo destro dello schermo. |
| `gfx_hline` | `void gfx_hline(int x, int y, int w, uint16_t color)` | Linea orizzontale di `w` pixel che inizia in (`x`, `y`). |
| `gfx_vline` | `void gfx_vline(int x, int y, int h, uint16_t color)` | Linea verticale di `h` pixel. **Una `gfx_flush()` per riga di pixel** — evita linee molto alte nei percorsi critici per le prestazioni. |
| `gfx_rect` | `void gfx_rect(int x, int y, int w, int h, uint16_t color)` | Contorno di rettangolo vuoto; composto da 2 hline + 2 vline. |
| `gfx_fill_rect` | `void gfx_fill_rect(int x, int y, int w, int h, uint16_t color)` | Rettangolo pieno; invia `h` chiamate di flush larghe quanto una riga. |
| `gfx_snapshot_begin` | `bool gfx_snapshot_begin(const char *filepath)` | *(ENABLE_SNAPSHOT)* Apre il file dello snapshot, scrive l'intestazione e lo precompila di nero. Restituisce `false` se il file non può essere creato o se la cattura è già attiva. |
| `gfx_snapshot_end` | `bool gfx_snapshot_end(void)` | *(ENABLE_SNAPSHOT)* Chiude il file dello snapshot. Restituisce `false` se non è in corso alcuna cattura. |
| `gfx_snapshot_is_capturing` | `bool gfx_snapshot_is_capturing(void)` | *(ENABLE_SNAPSHOT)* Restituisce `true` finché il file dello snapshot è aperto. |

### ek9716.h — API del driver del pannello

```c
esp_err_t ek9716_init(void);
void      ek9716_backlight(bool on);
void      ek9716_flush(uint16_t x0, uint16_t y0, uint16_t x1, uint16_t y1,
                        const uint16_t *data, size_t len);
```

`ek9716_init()` deve essere chiamato da `app_main()` prima di qualsiasi chiamata `gfx_*`. `ek9716_flush()` è un dettaglio implementativo interno chiamato solo da `gfx.c`; non è destinato a essere chiamato direttamente da `main.c`. Il parametro `len` è un **numero di pixel**, non un numero di byte.

---

## Decisioni di design principali

### Landscape nativa — nessuna divisione fisica/logica

Il pannello EK9716 è montato nel suo orientamento landscape naturale. `SCREEN_WIDTH` = `TFT_PANEL_PHYSICAL_WIDTH` = 800 e `SCREEN_HEIGHT` = `TFT_PANEL_PHYSICAL_HEIGHT` = 480. `DISP_EK9716_ORIENTATION_LANDSCAPE` non applica `swap_xy` né mirror — è un puro passthrough. Questo è in contrasto con `esp32s3_4827s043c`, dove il pannello da 4.3" è ruotato di 90° sul PCB e richiede una divisione delle dimensioni fisiche/logiche. Vedi [`docs/architecture/display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) per il modello matematico completo di orientamento e rotazione.

### Framebuffer PSRAM (interfaccia parallela RGB)

`esp_lcd_rgb_panel` richiede un framebuffer persistente in PSRAM (`fb_in_psram = true`). Il motore DMA scansiona continuamente questo buffer per pilotare il bus parallelo RGB — non esiste un comando "send region" come nei pannelli SPI. `esp_lcd_panel_draw_bitmap()` copia i nuovi pixel nel buffer PSRAM e il display rileva le modifiche alla scansione del frame successivo. Ciò significa anche che si utilizza un singolo framebuffer (senza double buffering) per mantenere il consumo di PSRAM entro limiti.

### Convenzione `gfx.c` condivisa tra tutte le schede

L'API `gfx.c` e la sua convenzione interna big-endian sono identiche byte per byte in ogni scheda di questo repository che ha un modulo display per l'app di fabbrica (pibot_pendant_v1_0, esp32s3_4827s043c, esp32s3_8048s043c, esp32s3_8048s050c, ecc.). L'unico elemento specifico della scheda è il backend `*_flush()` (`ek9716_flush()` qui rispetto a `st7262_flush()`, `ili9341_flush()`, ecc. altrove). Questa portabilità è intenzionale e dovrebbe essere preservata durante il porting su nuove schede.

### Nessuna dipendenza da LVGL

L'app Factory renderizza l'intero menu usando solo questa API `gfx` grezza. Questo elimina il sovraccarico dell'inizializzazione di LVGL, mantiene la dimensione del binario minima per la partizione di fabbrica ed evita i vincoli dei task FreeRTOS (LVGL è single-thread sul Core 1 nel firmware principale). Il componente BSP (`esp32s3_8048s070c_bsp`) che configura LVGL per il firmware principale è un componente completamente separato, non collegato nel binario dell'app Factory.

---

## Dipendenze e moduli correlati

```mermaid
graph LR
    THIS["esp32s3_8048s070c_factory_app_display\ngfx.c + ek9716.c"]

    MAIN["esp32s3_8048s070c_factory_app_main\nmain.c - logica del menu e delle azioni"]
    STOR["esp32s3_8048s070c_factory_app_storage\nsdcard.c - montaggio/smontaggio SD"]
    INPUT["esp32s3_8048s070c_factory_app_input\ntouch, pulsanti, encoder, buzzer"]
    TOOLS["esp32s3_8048s070c_factory_app_tools\nsnap2png.py, script di flash"]
    RGBDRV["display_rgb_drivers\ndisp_ek9716 componente condiviso"]
    BSP["esp32s3_8048s070c_bsp\nboard_init + LVGL (solo firmware principale)"]
    PIBOT["pibot_pendant_v1_0_factory_app_display\nModulo analogo, pannello SPI ILI9341"]

    MAIN -->|chiama tutte le funzioni gfx_*| THIS
    THIS -->|ek9716_flush → disp_ek9716_configure\n+ esp_lcd_panel_draw_bitmap| RGBDRV
    THIS -.->|ENABLE_SNAPSHOT:\nsnap_write su /sdcard| STOR
    TOOLS -.->|snap2png.py converte .raw → .png\ngenerate_font.py rigenera il font| THIS
    BSP -.-|"condivide il driver HW EK9716 ma\ncontesto app e LVGL indipendente"| THIS
    INPUT -->|"gli eventi touch innescano il ridisegno\norchestrato tramite main.c"| MAIN
    PIBOT -.-|"stesso contratto API di gfx.c\nbackend LCD diverso"| THIS

    style STOR stroke-dasharray: 5 5
    style TOOLS stroke-dasharray: 5 5
    style BSP stroke-dasharray: 5 5
    style PIBOT stroke-dasharray: 5 5
```

| Modulo | Relazione |
|--------|-------------|
| [esp32s3_8048s070c_factory_app_main](esp32s3_8048s070c_factory_app_main.md) | **Consumatore.** Chiama tutte le funzioni `gfx_*` per renderizzare il menu di recupero di fabbrica, le barre di avanzamento e i messaggi di stato. |
| [esp32s3_8048s070c_factory_app_storage](esp32s3_8048s070c_factory_app_storage.md) | **Dipendenza di runtime (condizionale).** Quando `ENABLE_SNAPSHOT` è attivo, la scheda SD deve essere montata prima che venga chiamata `gfx_snapshot_begin()`. |
| [esp32s3_8048s070c_factory_app_input](esp32s3_8048s070c_factory_app_input.md) | **Paritario.** Gli eventi touch guidano la selezione del menu e le richieste di ridisegno in `main.c`, non direttamente in questo modulo. |
| [esp32s3_8048s070c_factory_app_tools](esp32s3_8048s070c_factory_app_tools.md) | **Strumenti di sviluppo.** `snap2png.py` converte i file snapshot `.raw` in PNG; `generate_font.py` rigenera `font12x24.c`. |
| [display_rgb_drivers](display_rgb_drivers.md) | **Driver hardware.** Fornisce il componente condiviso `disp_ek9716` (configurazione del pannello RGB + init di `esp_lcd_rgb_panel`) utilizzato da `ek9716.c`. |
| [esp32s3_8048s070c_bsp](esp32s3_8048s070c_bsp.md) | **Condivide hardware, contesto diverso.** Il BSP configura lo stesso pannello EK9716 per l'uso con LVGL nel firmware principale; la factory app non utilizza il BSP. |
| [pibot_pendant_v1_0_factory_app_display](pibot_pendant_v1_0_factory_app_display.md) | **Modulo analogo.** Display di fabbrica di PiBot Pendant v1.0 (ILI9341 SPI, 240×320). Stesso contratto API di `gfx.c`; backend `ili9341.c` e dimensioni dello schermo diversi. |
