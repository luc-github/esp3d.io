---
title: "esp32s3_hmi43v3_factory_app_display"
---

# esp32s3_hmi43v3_factory_app_display

Sottosistema di display dell'applicazione di test di fabbrica per la scheda **ESP32-S3 HMI43V3**. Fornisce un'API grafica leggera, senza framebuffer (`gfx.c`) e un wrapper sottile specifico della scheda sopra il driver LCD RM68120 i80-parallel condiviso (`rm68120.c`).

Questo modulo è uno dei cinque sottosistemi che compongono [esp32s3_hmi43v3_factory_app](esp32s3_hmi43v3_factory_app.md):

| Modulo correlato | Ruolo |
|---|---|
| [esp32s3_hmi43v3_factory_app_main](esp32s3_hmi43v3_factory_app_main.md) | Logica del menu, azioni OTA, chiamanti di ogni funzione `gfx_*` |
| [esp32s3_hmi43v3_factory_app_input](esp32s3_hmi43v3_factory_app_input.md) | Pulsanti, encoder, touch, buzzer |
| [esp32s3_hmi43v3_factory_app_storage](esp32s3_hmi43v3_factory_app_storage.md) | Montaggio/smontaggio della scheda SD (qui finiscono i file degli snapshot) |
| [esp32s3_hmi43v3_factory_app_tools](esp32s3_hmi43v3_factory_app_tools.md) | Strumenti lato host, incluso `snap2png.py` per la conversione degli snapshot |

---

## Architettura

### Posizione del modulo nella Factory App

```mermaid
graph TD
    MAIN["factory_app_main\ngfx_clear / gfx_draw_string\ngfx_fill_rect / gfx_rect\nsnapshot_take"]:::external

    subgraph DISPLAY["esp32s3_hmi43v3_factory_app_display"]
        GFX["gfx.c\nLivello di astrazione grafica"]
        RM["rm68120.c\nWrapper del driver"]
    end

    HW["hardware/drivers_video_i80/disp_rm68120\nComponente RM68120 condiviso"]:::external
    PANEL["Pannello LCD RM68120\n(480×272 - i80 16-bit)"]:::hw

    MAIN --> GFX
    GFX --> RM
    RM --> HW
    HW --> PANEL

    SD["Scheda SD\n/sdcard/snapXXX.raw"]:::external
    GFX -- "ENABLE_SNAPSHOT\nsnap_write()" --> SD

    classDef external fill:#e8f4fd,stroke:#4a9eca
    classDef hw fill:#fff3cd,stroke:#f0a500
```

### Architettura interna dei componenti

```mermaid
graph LR
    subgraph GFX_LAYER["gfx.c - API pubblica della grafica"]
        direction TB
        INIT["gfx_init()"]
        CLEAR["gfx_clear()"]
        PRIMITIVES["Primitive\ngfx_hline / gfx_vline\ngfx_rect / gfx_fill_rect"]
        TEXT["Rendering del testo\ngfx_draw_char\ngfx_draw_string\nfont12x24 bitmap"]
        SNAP["Sottosistema snapshot\ngfx_snapshot_begin\ngfx_snapshot_end\ngfx_snapshot_is_capturing\n(#ifdef ENABLE_SNAPSHOT)"]
        FLUSH_GFX["static gfx_flush()\nProxy verso RM68120 + file snapshot"]
    end

    subgraph RM_LAYER["rm68120.c - Wrapper del driver del display"]
        direction TB
        RM_INIT["rm68120_init()\nConfigura bus i80, semaforo"]
        RM_FLUSH["rm68120_flush()\nByte-swap + draw_bitmap"]
        RM_CB["rm68120_flush_ready_cb()\nISR - rilascia il semaforo"]
        SEM["Semaforo binario\ns_flush_done_sem"]
    end

    CLEAR --> FLUSH_GFX
    PRIMITIVES --> FLUSH_GFX
    TEXT --> FLUSH_GFX
    FLUSH_GFX --> RM_FLUSH
    RM_FLUSH --> RM_CB
    RM_CB --> SEM
    SEM --> RM_FLUSH
```

---

## Interfaccia hardware — bus parallelo i80 (Intel 8080)

La scheda HMI43V3 gestisce il suo LCD attraverso un **bus parallelo Intel 8080 (i80) a 16 bit**, architettonicamente diverso dai display SPI usati su altre schede (ad es. ILI9341 sulla pulsantiera pibot) e dai pannelli RGB-paralleli usati nella famiglia 8048s/8048_touch.

| Proprietà | Valore |
|---|---|
| Controller | Raydium RM68120 |
| Tipo di bus | Intel 8080 (i80) — a 16 bit |
| Modalità di trasferimento | Asincrona / in coda DMA |
| Formato pixel | RGB565 (16 bpp) |
| Orientamento | Orizzontale (`DISP_RM68120_ORIENTATION_LANDSCAPE`) |
| Risoluzione | `SCREEN_WIDTH` × `SCREEN_HEIGHT` (da `hw_config.h`) |
| Clock | `TFT_PCLK_FREQ_HZ` (da `hw_config.h`) |
| Pin CS | `TFT_CS_PIN` |
| Pin DC | `TFT_DC_PIN` |
| Pin WR | `TFT_WR_PIN` |
| Pin RST | `TFT_RST_PIN` |
| Pin dati | `TFT_DATA_PIN_0` … `TFT_DATA_PIN_15` (16 linee) |

### Perché i trasferimenti asincroni richiedono un semaforo

A differenza di SPI (che blocca fino al completamento del trasferimento), i trasferimenti DMA i80 sono **fire-and-forget**: la CPU ritorna immediatamente e un interrupt di completamento viene generato in seguito. Se viene emesso un secondo flush prima che il primo sia completato, il DMA potrebbe leggere ancora il buffer temporaneo quando questo viene sovrascritto.

Il driver risolve il problema con un **semaforo binario** (`s_flush_done_sem`):

```mermaid
sequenceDiagram
    participant APP as factory_app_main
    participant GFX as gfx.c
    participant RM as rm68120.c
    participant HW as esp_lcd (DMA)
    participant ISR as i80 ISR

    Note over RM: Inizializzazione: semaforo già rilasciato (disponibile)

    APP->>GFX: gfx_fill_rect(...)
    GFX->>RM: rm68120_flush(row N)
    RM->>RM: xSemaphoreTake() - la prima chiamata passa immediatamente
    RM->>HW: esp_lcd_panel_draw_bitmap()
    HW-->>RM: rientra (DMA in coda)

    APP->>GFX: gfx_fill_rect(...)
    GFX->>RM: rm68120_flush(row N+1)
    RM->>RM: xSemaphoreTake() - BLOCCA fino al completamento del DMA

    ISR->>RM: rm68120_flush_ready_cb()
    RM->>RM: xSemaphoreGiveFromISR()
    RM->>RM: Sbloccato, scrive il buffer temporaneo
    RM->>HW: esp_lcd_panel_draw_bitmap()
```

### Convenzione sull'ordine dei byte

Tutte le schede condividono la stessa struttura di `gfx.c` e, per convenzione, `gfx.c` scrive sempre in **RGB565 big-endian** (ordine di rete/SPI). Il bus i80 del RM68120 si aspetta **RGB565 nativo (little-endian)**. `rm68120_flush()` esegue lo scambio dei byte per singolo pixel in un buffer locale di appoggio prima di chiamare `esp_lcd_panel_draw_bitmap()`:

```c
// Inside rm68120_flush():
uint16_t v = data[i];
scratch[i] = (uint16_t)((v >> 8) | (v << 8));  // big-endian → native
```

Questo mantiene `gfx.c` portabile tra le diverse famiglie di schede, isolando la correzione specifica dell'hardware nel wrapper del driver.

---

## Riferimento dei componenti

### `gfx.c` — Livello di astrazione grafica

`gfx.c` possiede il buffer di riga statico (`line_buf[SCREEN_WIDTH]`) e fornisce l'intera superficie di disegno pubblica. Non effettua allocazioni nell'heap; tutto il rendering avviene riga per riga.

#### API pubblica

| Funzione | Firma | Descrizione |
|---|---|---|
| `gfx_init` | `void gfx_init(void)` | Segnaposto senza operazione (no-op). Lo snapshot è su richiesta; l'inizializzazione del display è eseguita da `rm68120_init()`. |
| `gfx_clear` | `void gfx_clear(uint16_t color)` | Riempie l'intero schermo con `color`. Invia una riga alla volta tramite `line_buf`. |
| `gfx_draw_char` | `void gfx_draw_char(int x, int y, char c, uint16_t fg, uint16_t bg)` | Renderizza un singolo carattere usando la bitmap `font12x24` incorporata di 12×24 pixel. I caratteri fuori dall'intervallo `0x20–0x7E` vengono sostituiti con `'?'`. |
| `gfx_draw_string` | `void gfx_draw_string(int x, int y, const char *str, uint16_t fg, uint16_t bg)` | Renderizza una stringa terminata da null da sinistra a destra. Si ferma al bordo destro dello schermo. |
| `gfx_hline` | `void gfx_hline(int x, int y, int w, uint16_t color)` | Linea orizzontale. Ritaglia ai limiti dello schermo. |
| `gfx_vline` | `void gfx_vline(int x, int y, int h, uint16_t color)` | Linea verticale. Ritaglia ai limiti dello schermo. Invia un pixel per ogni chiamata di flush. |
| `gfx_rect` | `void gfx_rect(int x, int y, int w, int h, uint16_t color)` | Rettangolo cavo (quattro linee). |
| `gfx_fill_rect` | `void gfx_fill_rect(int x, int y, int w, int h, uint16_t color)` | Rettangolo pieno. Ritaglia ai limiti dello schermo. Invia una riga alla volta tramite `line_buf`. |
| `gfx_snapshot_begin` | `bool gfx_snapshot_begin(const char *filepath)` | Apre un file raw e scrive l'header di 8 byte. Restituisce `false` se una cattura è già attiva o se il file non può essere creato. Compilato solo quando `ENABLE_SNAPSHOT` è definito. |
| `gfx_snapshot_end` | `bool gfx_snapshot_end(void)` | Chiude il file dello snapshot. Restituisce `false` se nessuna cattura era attiva. |
| `gfx_snapshot_is_capturing` | `bool gfx_snapshot_is_capturing(void)` | Restituisce `true` finché un file di snapshot è aperto. |

#### Funzioni interne

| Funzione | Descrizione |
|---|---|
| `static gfx_flush()` | Proxy leggero: chiama `rm68120_flush()`, poi chiama `snap_write()` solo se `ENABLE_SNAPSHOT` è definito e una cattura è attiva. |
| `static snap_write()` | Si posiziona sull'offset corretto nel file dello snapshot per il rettangolo delimitante e scrive i pixel. Esegue lo scambio di byte inverso (big-endian → nativo) per il file. |

#### Flusso di codifica dei colori

Tutte le funzioni dell'API pubblica accettano i colori come **RGB565 nativo** (endian dell'host). `gfx.c` applica lo scambio in big-endian prima di scrivere in `line_buf` o nel buffer della bitmap dei caratteri, immediatamente prima di chiamare `gfx_flush()`.

```
Native RGB565 (caller)
    → (color >> 8) | (color << 8)   in gfx.c
    → big-endian in line_buf / char_buf
    → passed to rm68120_flush()
    → (v >> 8) | (v << 8)           in rm68120.c
    → native RGB565 sent to panel DMA
```

---

### `rm68120.c` — Wrapper del driver del display

Un wrapper sottile sul componente condiviso `hardware/drivers_video_i80/disp_rm68120` (vedi [display_i80_drivers](display_i80_drivers.md)). Non riimplementa il protocollo del pannello; fornisce solo il collante di inizializzazione, il semaforo e lo scambio di byte del buffer temporaneo.

#### Funzioni

| Funzione | Firma | Descrizione |
|---|---|---|
| `rm68120_init` | `esp_err_t rm68120_init(void)` | Crea il semaforo di flush (già consegnato), configura il bus i80 con `disp_rm68120_configure()` e memorizza l'handle del pannello. |
| `rm68120_flush` | `void rm68120_flush(uint16_t x0, uint16_t y0, uint16_t x1, uint16_t y1, const uint16_t *data, size_t len)` | Prende il semaforo (si blocca se il DMA precedente è ancora in corso), scambia i byte in un buffer statico `scratch[SCREEN_WIDTH]` e chiama `esp_lcd_panel_draw_bitmap()`. `len` è un **numero di pixel**, non un numero di byte. |
| `static rm68120_flush_ready_cb` | `void IRAM_ATTR rm68120_flush_ready_cb(void)` | Callback nel contesto ISR invocata dal driver del bus i80 al termine di un trasferimento. Rilascia il semaforo e cede il controllo se è stata sbloccata un'attività con priorità superiore. |

#### Configurazione dell'inizializzazione

```c
disp_rm68120_config_t {
    .bus_config.bus_width          = 16,             // 16-bit data bus
    .bus_config.max_transfer_bytes = SCREEN_WIDTH*2, // one row at a time
    .io_config.pclk_hz             = TFT_PCLK_FREQ_HZ,
    .io_config.trans_queue_depth   = 10,
    .panel_config.bits_per_pixel   = 16,
    .orientation = DISP_RM68120_ORIENTATION_LANDSCAPE,
}
```

La callback `rm68120_flush_ready_cb` viene passata come `user_ctx` a `disp_rm68120_configure()`, che la registra sull'evento `on_color_trans_done` dell'IO del pannello i80 tramite `disp_rm68120_notify_flush_ready()` del driver condiviso.

---

## Sistema di snapshot

La funzione snapshot acquisisce un'immagine raw a schermo intero su scheda SD durante un test di fabbrica. È **facoltativa e va abilitata in fase di compilazione** tramite `ENABLE_SNAPSHOT`.

### Flusso di acquisizione

```mermaid
flowchart TD
    BOOT0["GPIO_NUM_0 premuto\nsnapshot_check() rileva il fronte"]
    MOUNT["sdcard_mount()"]
    FIND["snap_find_next_number()\ntrova il primo snapXXX.raw non usato"]
    BEGIN["gfx_snapshot_begin(filepath)\nApre il file, scrive l'intestazione di 8 byte\nRiempe preventivamente di nero (chunk da 512 byte)"]
    REDRAW["Ridispegnatura a schermo intero\ndraw_menu() o draw_flashing_screen()\nTutte le chiamate gfx_* ora scrivono su due output"]
    END["gfx_snapshot_end()\nfclose(s_snap_file)"]
    CONVERT["[Host] snap2png.py snapXXX.raw\nConverte in PNG per la verifica visiva"]

    BOOT0 --> MOUNT --> FIND --> BEGIN --> REDRAW --> END --> CONVERT
```

### Formato del file raw

```
Offset  Size    Content
------  ------  ------------------------------------------
0       4       uint32_t width  (little-endian)
4       4       uint32_t height (little-endian)
8       W×H×2   Raw RGB565 pixels, native endian, row-major
```

Dimensione totale del file: `8 + SCREEN_WIDTH × SCREEN_HEIGHT × 2` byte.

### Mappatura dei pixel di snap_write()

Per ogni chiamata di flush intercettata durante l'acquisizione, `snap_write()` calcola l'offset di destinazione nel file per ogni riga del rettangolo delimitante:

```
offset = SNAP_HEADER_SIZE + (row * SCREEN_WIDTH + x0) * 2
```

Poiché `gfx.c` memorizza i pixel in big-endian nei buffer di disegno, `snap_write()` esegue lo scambio per tornare al formato nativo prima di `fwrite()`:

```c
uint16_t native = (sw >> 8) | (sw << 8);
fwrite(&native, sizeof(uint16_t), 1, s_snap_file);
```

### Confronto tra snapshot BSP e Factory App

Il BSP del firmware principale (`board_init.c`) implementa il proprio meccanismo di snapshot all'interno di `lvgl_flush_cb()`. I due sistemi sono indipendenti:

| Proprietà | Snapshot Factory App | Snapshot BSP / LVGL |
|---|---|---|
| Posizione | `gfx.c` — `ENABLE_SNAPSHOT` | `board_init.c` — `ESP3D_SNAPSHOT_FEATURE` |
| Punto di aggancio | Proxy statico `gfx_flush()` | `lvgl_flush_cb()` prima di `draw_bitmap` |
| Attivazione | Pressione di `GPIO_NUM_0` | Livello UI / API `esp3d_snapshot_*` |
| Sincronizzazione | Non necessaria (single-task) | Mutex (`g_snapshot.mutex`) |
| Formato file | `width(4) + height(4) + raw RGB565` | Flusso di pixel grezzi (nessuna intestazione) |

---

## Diagramma del flusso di dati

```mermaid
flowchart LR
    subgraph CALLER["factory_app_main"]
        C1["gfx_clear(BLACK)"]
        C2["gfx_draw_string(x,y,label)"]
        C3["gfx_fill_rect(x,y,w,h,color)"]
    end

    subgraph GFX["gfx.c"]
        LINEBUF["static line_buf\nSCREEN_WIDTH x uint16_t"]
        BYTESWAP_GFX["scambio di byte\ndal formato native a big-endian"]
        FLUSH_PROXY["gfx_flush()\nFunzione proxy"]
        SNAP_WRITE["snap_write()\n(se in acquisizione)"]
    end

    subgraph RM["rm68120.c"]
        SEM_TAKE["xSemaphoreTake()\n(blocca se DMA occupato)"]
        SCRATCH["static scratch\nSCREEN_WIDTH x uint16_t"]
        BYTESWAP_RM["scambio di byte\nda big-endian a native"]
        DRAW_BMP["esp_lcd_panel_draw_bitmap()"]
        SEM_GIVE["rm68120_flush_ready_cb()\nxSemaphoreGiveFromISR()"]
    end

    SD["SD Card\n/sdcard/snapXXX.raw"]

    C1 & C2 & C3 --> BYTESWAP_GFX
    BYTESWAP_GFX --> LINEBUF
    LINEBUF --> FLUSH_PROXY
    FLUSH_PROXY --> SEM_TAKE
    FLUSH_PROXY -- "se ENABLE_SNAPSHOT\ne in acquisizione" --> SNAP_WRITE
    SNAP_WRITE --> SD
    SEM_TAKE --> BYTESWAP_RM
    BYTESWAP_RM --> SCRATCH
    SCRATCH --> DRAW_BMP
    DRAW_BMP -- "interruzione DMA completato" --> SEM_GIVE
```

---

## Dipendenze

### Dipendenze di compilazione

| Dipendenza | Percorso | Scopo |
|---|---|---|
| `gfx.h` | `Factory/main/gfx.h` | Header dell'API GFX pubblica |
| `rm68120.h` | `Factory/main/rm68120.h` | Header dell'API wrapper RM68120 |
| `font12x24.h` | `Factory/main/font12x24.h` | Font bitmap 12×24 pixel incorporato |
| `hw_config.h` | `Factory/main/hw_config.h` | Definizioni dei pin, `SCREEN_WIDTH`, `SCREEN_HEIGHT`, `TFT_PCLK_FREQ_HZ` |
| `disp_rm68120.h` | `hardware/drivers_video_i80/disp_rm68120/` | Componente driver i80 condiviso (vedi [display_i80_drivers](display_i80_drivers.md)) |
| `factory_log.h` | `Factory/main/factory_log.h` | Macro `FACTORY_LOGD` (silenzia il rumore dello stack SD) |
| FreeRTOS | ESP-IDF | `SemaphoreHandle_t`, `xSemaphoreTake`, `xSemaphoreGiveFromISR` |
| `esp_lcd` | ESP-IDF | `esp_lcd_panel_handle_t`, `esp_lcd_panel_draw_bitmap` |

### Grafo delle dipendenze di runtime

```mermaid
graph TD
    GFX["gfx.c"]
    RM_WRAP["rm68120.c"]
    SHARED_DRV["disp_rm68120\n(componente hardware condiviso)"]
    FREERTOS["FreeRTOS\nSemaforo binario"]
    ESP_LCD["esp_lcd\ndisegno bitmap del pannello"]
    SD_CARD["SD Card\n(facoltativa, solo snapshot)"]

    GFX --> RM_WRAP
    RM_WRAP --> SHARED_DRV
    RM_WRAP --> FREERTOS
    SHARED_DRV --> ESP_LCD
    GFX -.->|ENABLE_SNAPSHOT| SD_CARD
```

---

## Relazione con il BSP

Il BSP ([esp32s3_hmi43v3_bsp](esp32s3_hmi43v3_bsp.md)) e il display dell'app di fabbrica condividono lo stesso componente hardware sottostante `disp_rm68120`. **Non sono mai attivi contemporaneamente** — l'app di fabbrica viene eseguita in modo indipendente dal firmware principale. I loro pattern `i80_flush_ready_cb` / `rm68120_flush_ready_cb` seguono la stessa disciplina del semaforo per lo stesso motivo sottostante (ordinamento del DMA asincrono).

```mermaid
graph TB
    subgraph FACTORY["Factory App (questo modulo)"]
        FA_GFX["gfx.c\nAPI pixel semplice"]
        FA_RM["rm68120.c\nWrapper + semaforo"]
    end

    subgraph BSP["BSP della scheda (firmware principale)"]
        BSP_LVGL["lvgl_flush_cb()\nRendering parziale LVGL"]
        BSP_CB["i80_flush_ready_cb()\nlv_display_flush_ready()"]
    end

    SHARED["hardware/drivers_video_i80/disp_rm68120\nComponente condiviso"]

    FA_RM --> SHARED
    BSP_LVGL --> SHARED
    BSP_CB -.->|"segnala il completamento del flush LVGL"| BSP_LVGL

    PANEL["Pannello LCD RM68120"]
    SHARED --> PANEL
```

---

## Confronto con altri moduli display delle schede

Il sottosistema display dell'app di fabbrica esiste in una struttura parallela su ogni scheda supportata. Questa scheda è una delle due della famiglia che usano un bus parallelo i80:

| Scheda | Modulo | Controller | Tipo di bus | File del driver |
|---|---|---|---|---|
| **esp32s3_hmi43v3** | **esp32s3_hmi43v3_factory_app_display** | **RM68120** | **i80 16-bit** | **`rm68120.c`** |
| esp32s3_zx3d50ce02s_usrc_4832 | esp32s3_zx3d50ce02s_usrc_4832_factory_app (display) | ST7796 | i80 | `st7796_i80.c` |
| pibot_pendant_v1_0 | [pibot_pendant_v1_0_factory_app_display](pibot_pendant_v1_0_factory_app_display.md) | ILI9341 | SPI | `ili9341.c` |
| esp32s3_bzm_tft35_gt911 | [esp32s3_bzm_tft35_gt911_factory_app_display](esp32s3_bzm_tft35_gt911_factory_app_display.md) | ST7796 | SPI | `st7796.c` |
| esp32s3_8048s043c / 8048s050c | esp32s3_8048s043c_factory_app (display) | ST7262 | RGB parallelo | `st7262.c` |
| esp32s3_8048s070c | [esp32s3_8048s070c_factory_app_display](esp32s3_8048s070c_factory_app_display.md) | ST7262 | RGB parallelo | — |

Tutte le schede condividono la stessa superficie API di `gfx.c` e lo stesso formato di file `snap_write()` / snapshot. Solo il file del driver del display e l'interfaccia del bus differiscono.

---

## Scelte di progettazione chiave

1. **Nessun framebuffer**: il rendering è immediato e riga per riga tramite `line_buf[SCREEN_WIDTH]`. Questo riduce al minimo l'uso della RAM su un ESP32-S3 in cui la DRAM è limitata, a costo di non conservare lo stato della scena.

2. **Convenzione big-endian in gfx.c**: scrivendo sempre in big-endian in `gfx.c`, il file è portabile tra schede SPI e i80. Ogni wrapper del driver è responsabile dello scambio di byte appropriato al proprio bus.

3. **Semaforo già concesso all'inizializzazione**: la prima chiamata a `rm68120_flush()` è garantita che proceda senza blocco. Le chiamate successive attendono il DMA in corso invece di aggiungere un secondo frame di latenza.

4. **`IRAM_ATTR` sulla callback dell'ISR**: `rm68120_flush_ready_cb()` viene eseguita dall'ISR del bus i80 e deve risiedere in IRAM per evitare stalli da cache-miss durante le letture dalla flash.

5. **`snap_write()` esegue un seek invece di accodare**: il file snapshot viene precompilato di nero in `gfx_snapshot_begin()` in modo che le catture parziali (ad es. se l'app va in crash a metà disegno) producano un file valido con regioni nere anziché un file troncato.

---

## Documentazione correlata

- [esp32s3_hmi43v3_factory_app](esp32s3_hmi43v3_factory_app.md) — Applicazione di fabbrica principale
- [esp32s3_hmi43v3_factory_app_main](esp32s3_hmi43v3_factory_app_main.md) — Logica del menu e tutti i chiamanti di `gfx_*`
- [esp32s3_hmi43v3_bsp](esp32s3_hmi43v3_bsp.md) — Board Support Package (LVGL + stesso driver RM68120)
- [display_i80_drivers](display_i80_drivers.md) — Componenti hardware condivisi RM68120 e ST7796-i80
- [esp32s3_hmi43v3_factory_app_storage](esp32s3_hmi43v3_factory_app_storage.md) — Scheda SD (destinazione del file snapshot)
- [esp32s3_hmi43v3_factory_app_tools](esp32s3_hmi43v3_factory_app_tools.md) — Tool host `snap2png.py` per la conversione degli snapshot
- `docs/architecture/display_drivers.md` — Panoramica dell'architettura dei driver del display (SPI vs RGB-parallelo vs i80)
- `docs/Factory/` — Panoramica dell'app di fabbrica e procedure di flash del firmware
