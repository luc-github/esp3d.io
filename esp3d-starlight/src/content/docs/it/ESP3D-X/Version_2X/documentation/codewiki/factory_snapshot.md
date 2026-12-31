---
title: "factory_snapshot"
---

# factory_snapshot

## Introduzione

Il modulo `factory_snapshot` fornisce un **tool di debug per sviluppatori** integrato nell'app di recupero di fabbrica. Quando il flag di compilazione `ENABLE_SNAPSHOT` è impostato, premendo il **pulsante BOOT (GPIO0)** in qualsiasi momento durante la sessione di recupero si acquisisce uno screenshot a risoluzione piena dello schermo corrente e lo si salva come file RGB565 grezzo sulla scheda SD.

Il meccanismo è trasparente per il resto dell'app di fabbrica: si aggancia al layer GFX esistente invece di leggere direttamente il frame-buffer. Quando viene avviata un'acquisizione, il modulo esegue un **ridisegno completo dello schermo**: tutte le chiamate di disegno `gfx_*` disegnano simultaneamente sullo schermo e scrivono i pixel nel file snapshot aperto. In questo modo si garantisce un'immagine perfetta al pixel, senza lacune, senza necessità di un secondo frame-buffer o di una capacità di readback DMA.

Il modulo è esclusivamente un tool di fabbrica / di sviluppo. Non esiste nel firmware principale ed è escluso dalla compilazione dei binari di fabbrica di produzione lasciando `ENABLE_SNAPSHOT` non definito.

---

## Panoramica dell'architettura

```mermaid
graph TD
    subgraph factory_app["App factory (main.c - per scheda)"]
        A[app_main] --> B[loop principale]
        B -->|"#ifdef ENABLE_SNAPSHOT"| SC[snapshot_check]
        B --> ACT[execute_selected_action]
        ACT -->|durante il flash| SC2[snapshot_check\nchiamata dopo ogni %]
    end

    subgraph snapshot_module["Modulo factory_snapshot"]
        SC --> SC_POLL{GPIO0 basso?}
        SC_POLL -->|No| SC_RET[ritorna immediatamente]
        SC_POLL -->|Sì - debounce 50 ms| ST[snapshot_take]
        ST --> SN[snap_find_next_number\nsolo alla prima chiamata]
        SN -->|probe snap000..999.raw| SD1[(scheda SD)]
        ST --> GB[gfx_snapshot_begin\napertura file + scrittura intestazione]
        GB --> RD{s_snap_in_flash?}
        RD -->|No| DM[draw_menu]
        RD -->|Sì| DF[draw_flashing_screen\n+ draw_progress]
        DM & DF --> GE[gfx_snapshot_end\rchiusura file]
        GE --> INC[s_snapshot_count++]
        ST -->|attesa del rilascio| SC_RET
    end

    subgraph gfx_layer["factory_graphics - gfx.c"]
        GB --> GFX_FILE[(snap_file\nFILE*)]
        GE --> GFX_FILE
        DRAW_PRIM[gfx_hline / gfx_fill_rect\ngfx_draw_string ...] --> SNAP_WRITE[snap_write\nseek + write RGB565\nper span]
        SNAP_WRITE --> GFX_FILE
    end

    DM & DF --> DRAW_PRIM
    GFX_FILE --> SD1
```

Il modulo risiede interamente nel task principale dell'app factory (nessun task FreeRTOS separato). `snapshot_check` è un **polling non bloccante** nel loop principale: se GPIO0 non è attivo, restituisce in poche istruzioni. Solo una pressione effettiva del pulsante esegue in serie l'intero percorso di acquisizione.

---

## Posizionamento del modulo nell'albero dell'app factory

Il modulo `factory_snapshot` è un sotto-modulo foglia di `factory_core` (schede ESP32) e `factory_app_core` (schede ESP32-S3). Entrambi i gruppi sono figli del modulo di primo livello [Factory Application & Bootloader](factory_app_entry.md).

```mermaid
graph TD
    FAB["Factory_Application_&_Bootloader"]
    FAB --> FA[factory_app\nESP32 boards]
    FAB --> FAC[factory_app_core\nESP32-S3 boards]

    FA --> FC[factory_core]
    FC --> FS["factory_snapshot - questo modulo"]
    FC --> FMS[factory_menu_system]
    FC --> FUA[factory_update_actions]
    FC --> FVF[factory_visual_feedback]
    FC --> FID[factory_input_dispatch]

    FAC --> FS2["factory_app_core_factory_snapshot - questo modulo"]
    FAC --> FUA2[factory_app_core_factory_update_actions]
    FAC --> FVF2[factory_app_core_factory_visual_feedback]

    FA --> FSD[factory_sdcard]
    FA --> FL[factory_logging]
```

> Il modulo è logicamente identico in entrambi gli alberi; l'unica differenza è il `main.c` della scheda che contiene l'implementazione.

---

## Componenti principali

Tutte e tre le funzioni sono definite `static` all'interno del `main.c` specifico della scheda e vengono **compilate solo quando `ENABLE_SNAPSHOT` è definito**.

### Variabili di stato statiche

| Variabile | Tipo | Valore iniziale | Scopo |
|---|---|---|---|
| `s_snapshot_count` | `int` | `0` | Contatore progressivo dei file; `0` avvia l'inizializzazione pigra tramite `snap_find_next_number` |
| `s_snap_in_flash` | `bool` | `false` | Impostato a `true` dalle azioni di flash mentre è in corso una scrittura del firmware |
| `s_flash_last_percent` | `int` | `0` | Ultimo percentuale di avanzamento passata a `draw_progress()` |

---

### `snap_find_next_number()`

```c
static int snap_find_next_number(void)
```

Scansiona `snap000.raw` fino a `snap999.raw` sulla scheda SD e restituisce il primo numero il cui file **non** esiste. Chiamata esattamente **una volta**, alla prima invocazione di `snapshot_take()` durante una sessione (`s_snapshot_count == 0`), così che snapshot ripetuti all'interno della stessa sessione di recupero siano numerati in modo consecutivo senza riscansionare la scheda a ogni pressione.

| Comportamento | Dettaglio |
|---|---|
| File massimi | 999 (`snap000.raw` … `snap998.raw`; si ferma a 999) |
| Stato SD | La scheda SD deve essere già montata dal chiamante |
| Costo | `fopen/fclose` sequenziali per slot finché non viene trovato un intervallo |

---

### `snapshot_take()`

```c
static void snapshot_take(void)
```

Orchestrazione di una singola cattura a schermo intero. La sequenza è:

1. Monta la scheda SD (`sdcard_mount`). Interrompi silenziosamente in caso di errore.
2. Alla prima chiamata, determina il numero del file iniziale tramite `snap_find_next_number()`.
3. Costruisci il percorso `"/sdcard/snap%03d.raw"` e chiama `gfx_snapshot_begin(path)`.
   - Il livello GFX apre il file, scrive un'intestazione di 8 byte (`width` + `height` come `uint32_t` in little-endian) e precompila il resto del file con zeri.
4. **Ridisegno contestuale** usando il flag `s_snap_in_flash`:
   - `false` → chiama `draw_menu()` (e riapplica eventuali messaggi di stato attivi).
   - `true`  → chiama `draw_flashing_screen()` + `draw_progress(s_flash_last_percent)`.

   Durante il ridisegno ogni primitiva `gfx_*` chiama anche `snap_write()` all'interno del livello GFX, che esegue un seek a livello di byte fino all'offset del pixel corretto e scrive i dati RGB565.
5. Chiama `gfx_snapshot_end()` per chiudere il file.
6. Incrementa `s_snapshot_count`.

---

### `snapshot_check()`

```c
static void snapshot_check(void)
```

Polling GPIO leggero e non bloccante. Chiamato da:
- Il **main loop** una volta per iterazione.
- All'interno di `action_sd_update()` e `action_sd_update_res()` dopo ogni aggiornamento di avanzamento dell'1 %.

```mermaid
flowchart TD
    A[snapshot_check] --> B{gpio_get_level\nGPIO_NUM_0 == 0?}
    B -- No --> Z[return]
    B -- Sì --> C[vTaskDelay 50 ms\ndebounce]
    C --> D{ancora basso?}
    D -- No --> Z
    D -- Sì --> E[snapshot_take]
    E --> F{attesa: gpio_level != 0}
    F -- polling 20 ms --> F
    F --> G[vTaskDelay 50 ms\ndebounce release]
    G --> Z
```

Il doppio controllo dopo il primo ritardo di 50 ms impedisce catture spurie dovute al rumore elettrico. L'attesa del rilascio garantisce che una singola pressione fisica non inneschi più catture.

---

## Integrazione GFX — Rendering a doppia scrittura

Il sistema di snapshot **non** rilegge il frame-buffer. Sfrutta invece il percorso di scrittura per span del layer GFX di fabbrica (`snap_write`) per intercettare ogni pixel mentre viene inviato al display. Vedi [factory_graphics](factory_graphics.md) per la documentazione completa del layer GFX.

```mermaid
sequenceDiagram
    participant MT as snapshot_take()
    participant GFX as gfx.c
    participant LCD as Driver LCD
    participant SD as Scheda SD

    MT->>GFX: gfx_snapshot_begin("/sdcard/snap002.raw")
    GFX->>SD: fopen, scrive header 8B, riempie di zeri il corpo
    Note over GFX: s_snap_file != NULL

    MT->>GFX: draw_menu() oppure draw_flashing_screen + draw_progress

    loop Ogni chiamata a gfx_hline / gfx_fill_rect / gfx_draw_string
        GFX->>LCD: SPI / RGB scrive i pixel sul display
        GFX->>GFX: snap_write(x0, y0, x1, y1, data)
        GFX->>SD: fseek all'offset del pixel, fwrite RGB565
    end

    MT->>GFX: gfx_snapshot_end()
    GFX->>SD: fclose
    Note over GFX: s_snap_file = NULL
```

### Dettagli di `snap_write()`

`snap_write` viene chiamata con un'area rettangolare `(x0, y0, x1, y1)` e un puntatore ai dati RGB565 con byte invertiti (lo stesso buffer inviato al controller SPI). Essa:

1. Itera su ogni riga dell'area.
2. Si posiziona su `SNAP_HEADER_SIZE + (row * SCREEN_WIDTH + x0) * 2` — una scrittura ad accesso casuale.
3. Annulla lo swap di ogni pixel (`native = (sw >> 8) | (sw << 8)`) prima della scrittura, producendo **RGB565 nativo little-endian** nel file.

L'approccio con seek ad accesso casuale fa sì che un disegno parziale o non ordinato (ad esempio un testo sovrapposto disegnato dopo lo sfondo) produca comunque un'immagine composta corretta nel file, corrispondente esattamente a ciò che è visibile a schermo al momento della cattura.

---

## Formato file grezzo

```
Offset   Size     Type          Description
-------  -------  ------------  -------------------------------------------
0x0000       4    uint32_t LE   Screen width  in pixels  (e.g. 320)
0x0004       4    uint32_t LE   Screen height in pixels  (e.g. 480)
0x0008   W*H*2    uint16_t[]    RGB565 pixels, row-major, left-to-right,
                                top-to-bottom, native little-endian
```

Dimensione totale del file = `8 + width × height × 2` byte.

I file si chiamano `snap000.raw`, `snap001.raw`, … `snap999.raw` nella directory radice della SD (`/sdcard/`).

### Esempio — schermo 320 × 240

| Campo | Byte | Valore (hex) |
|---|---|---|
| width  | 4 | `40 01 00 00` (320 LE) |
| height | 4 | `F0 00 00 00` (240 LE) |
| pixel[0,0] | 2 | RGB565, ad es. `00 F8` = rosso puro |
| … | … | … |
| pixel[319,239] | 2 | ultimo pixel |
| **Totale** | **153 608 B** | `8 + 320×240×2` |

---

## Conversione degli snapshot in PNG

Il file `Factory/tools/raw2png/snap2png.py` di ogni scheda converte uno o più file `.raw` in PNG:

```bash
# Convert one file (output: snap000.png in same directory)
python snap2png.py snap000.raw

# Convert multiple files at once
python snap2png.py snap000.raw snap001.raw

# Specify a custom output path
python snap2png.py snap000.raw -o my_capture.png
```

Lo script legge l'header di 8 byte, decodifica RGB565 → RGB888 per pixel e salva il risultato tramite Pillow:

```python
pixel = struct.unpack_from('<H', pixel_data, offset)[0]
r = ((pixel >> 11) & 0x1F) << 3
g = ((pixel >>  5) & 0x3F) << 2
b = ( pixel        & 0x1F) << 3
```

---

## Configurazione in fase di build

L'intero modulo — inclusa la configurazione GPIO — è racchiuso in `#ifdef ENABLE_SNAPSHOT`. Quando il flag **non** è impostato, il binario della factory è invariato: nessun GPIO viene configurato, non si verifica alcun accesso alla SD e il loop principale viene eseguito senza il polling dello snapshot.

```cmake
# Enable in the board's Factory/CMakeLists.txt:
target_compile_definitions(${COMPONENT_TARGET} PRIVATE ENABLE_SNAPSHOT)
```

**Configurazione di GPIO0** (applicata solo quando `ENABLE_SNAPSHOT` è attivo, all'interno di `app_main`):

```c
gpio_config_t snap_btn_cfg = {
    .pin_bit_mask  = (1ULL << GPIO_NUM_0),
    .mode          = GPIO_MODE_INPUT,
    .pull_up_en    = GPIO_PULLUP_ENABLE,
    .pull_down_en  = GPIO_PULLDOWN_DISABLE,
    .intr_type     = GPIO_INTR_DISABLE,
};
gpio_config(&snap_btn_cfg);
```

GPIO0 è il pulsante BOOT standard di ESP32 / ESP32-S3, disponibile su tutte le schede supportate. Il pulsante è active-low: premuto = livello 0.

---

## Flusso dei dati — sessione completa di snapshot

```mermaid
sequenceDiagram
    participant User as Sviluppatore
    participant GPIO as GPIO0
    participant ML as main-loop
    participant SC as snapshot_check
    participant ST as snapshot_take
    participant SN as snap_find_next_number
    participant GFX as livello gfx
    participant SD as scheda SD

    loop a ogni iterazione del main-loop
        ML->>SC: snapshot_check()
        SC->>GPIO: gpio_get_level(GPIO_NUM_0)
        GPIO-->>SC: 1 non premuto
        SC-->>ML: return
    end

    User->>GPIO: premi il pulsante BOOT

    ML->>SC: snapshot_check()
    SC->>GPIO: gpio_get_level restituisce 0
    SC->>SC: vTaskDelay 50 ms debounce
    SC->>GPIO: gpio_get_level ancora 0, confermato
    SC->>ST: snapshot_take()

    alt Prima cattura di questa sessione
        ST->>SD: sdcard_mount()
        ST->>SN: snap_find_next_number()
        SN->>SD: probe da snap000.raw a snapN.raw
        SD-->>SN: primo gap all'indice N
        SN-->>ST: N e.g. 3
    end

    ST->>GFX: gfx_snapshot_begin /sdcard/snap003.raw
    GFX->>SD: apre il file, scrive l'header di 8 byte, azzera il corpo

    ST->>GFX: draw_menu() oppure draw_flashing_screen + draw_progress
    Note over GFX,SD: ogni primitiva chiama snap_write su SD

    ST->>GFX: gfx_snapshot_end()
    GFX->>SD: fclose
    ST->>ST: s_snapshot_count++ ora 4

    SC->>GPIO: polling fino al rilascio ogni 20 ms
    SC->>SC: vTaskDelay 50 ms debounce del rilascio
    SC-->>ML: return
```

---

## Interazione con le operazioni di flash

Durante `action_sd_update()` e `action_sd_update_res()`, `snapshot_check()` viene chiamato dopo ogni aggiornamento del 1 % di avanzamento. Per garantire che lo snapshot catturi lo stato corretto visualizzato a schermo (la barra di avanzamento invece del menu), due flag statici coordinano il contesto di rendering:

```mermaid
stateDiagram-v2
    [*] --> MenuContext : avvio / menu visualizzato
    MenuContext --> FlashContext : action_sd_update inizia\ns_snap_in_flash = true
    FlashContext --> MenuContext : flash completato / non riuscito\ns_snap_in_flash = false
    MenuContext --> Capturing : GPIO0 premuto
    FlashContext --> Capturing : GPIO0 premuto
    Capturing --> MenuContext : cattura completata (era il menu)
    Capturing --> FlashContext : cattura completata (era in flash)

    state Capturing {
        [*] --> Redraw
        Redraw : draw_menu()\nor draw_flashing_screen()\n+ draw_progress(last_percent)
    }
```

`s_flash_last_percent` viene aggiornato ogni volta che `draw_progress()` viene chiamato durante un'operazione di flash, quindi uno snapshot catturato a metà del flash mostra la percentuale di avanzamento corretta in quel momento.

---

## Matrice di supporto delle schede

| Scheda | Snapshot supportato | Driver del display | Tasto BOOT fisico |
|---|:---:|---|:---:|
| `esp32_3248s035c` | ✓ | ST7796 SPI | ✓ GPIO0 |
| `esp32_3248s035r` | ✓ | ST7796 SPI | ✓ GPIO0 |
| `esp32s3_4827s043c` | ✓ | ILI9485 RGB | ✓ GPIO0 |
| `esp32s3_8048_touch_lcd_7` | ✓ | ST7262 RGB | ✓ GPIO0 |
| `esp32s3_8048s043c` | ✓ | ST7262 RGB | ✓ GPIO0 |
| `esp32s3_8048s050c` | ✓ | ST7262 RGB | ✓ GPIO0 |
| `esp32s3_8048s070c` | ✓ | ST7262 RGB | ✓ GPIO0 |
| `esp32s3_bzm_tft35_gt911` | ✓ | ST7796 SPI | ✓ GPIO0 |
| `esp32s3_hmi43v3` | ✓ | RM68120 i80 | ✓ GPIO0 |
| `esp32s3_zx3d50ce02s_usrc_4832` | ✓ | ST7796 i80 | ✓ GPIO0 |
| `pibot_pendant_v1_0` | ✓ | ILI9341 SPI | ✓ GPIO0 |
| `esp32_2432s028r` | ✗ (senza ENABLE_SNAPSHOT) | ILI9341 SPI | ✓ GPIO0 |
| `ESP32_S3_WROOM_CAM` | ✗ | — | — |
| `fysetc_wifi_pro` | ✗ | — | — |

> Tutte le schede con supporto per lo snapshot espongono GPIO0 come il tasto BOOT standard ESP con una resistenza di pull-up integrata nella scheda.

---

## Stato dello snapshot del BSP (`esp3d_snapshot.h`)

Il BSP `pibot_pendant_v1_0` definisce inoltre `snapshot_state_t` in
`boards/pibot_pendant_v1_0/components/bsp/esp3d_snapshot.h`. Questa struct appartiene al **firmware principale** (non all'app di fabbrica) ed è utilizzata dalla pipeline di visualizzazione LVGL su quella scheda:

```c
typedef struct {
    FILE*               file;
    volatile bool       error;
    uint32_t            expected_pixels;
    volatile uint32_t   captured_pixels;   // updated atomically
    SemaphoreHandle_t   mutex;
    volatile bool       initialized;
    volatile bool       ongoing;
} snapshot_state_t;
```

Questa struct **non è utilizzata** dal modulo snapshot factory. Il modulo factory utilizza l'approccio più semplice, a singolo thread, in `gfx.c` (`s_snap_file`).

---

## Dipendenze

| Dipendenza | Ruolo |
|---|---|
| [factory_graphics](factory_graphics.md) | `gfx_snapshot_begin`, `gfx_snapshot_end`, `snap_write` — il livello GFX a doppia scrittura |
| [factory_sdcard](factory_sdcard.md) | `sdcard_mount` — accesso SD per la creazione dei file |
| [factory_visual_feedback](factory_visual_feedback.md) | `draw_flashing_screen`, `draw_progress` — ridisegnati durante le catture del flash |
| [factory_menu_system](factory_menu_system.md) | `draw_menu` — ridisegnato durante le catture del menu |
| [factory_logging](factory_logging.md) | `FACTORY_LOGD` — output diagnostico |
| ESP-IDF `driver/gpio` | `gpio_config`, `gpio_get_level` — input del pulsante BOOT |
| ESP-IDF `freertos/task` | `vTaskDelay` — tempistica di debounce |

---

## Vincoli principali

- **Solo un singolo task.** `snapshot_check` viene sempre chiamato dal task principale dell'app factory. Non servono ISR, callback DMA né sincronizzazione FreeRTOS.
- **Condivisione della scheda SD.** La scheda SD è utilizzata sia dalle azioni di aggiornamento del flash sia dal modulo snapshot. Entrambi chiamano `sdcard_mount()` in modo indipendente; l'app factory non mantiene mai la SD aperta tra le operazioni.
- **Nessuna dipendenza da LVGL.** L'app factory non usa LVGL. Il livello GFX è una libreria di disegno appositamente realizzata, senza framebuffer, che scrive direttamente sul LCD tramite il driver SPI / i80 / RGB della scheda.
- **Uso dello stack.** `snapshot_take` usa un buffer di percorso di 40 byte sullo stack e nessuna allocazione dinamica. `snap_find_next_number` usa un buffer di nome file di 40 byte. Entrambi rientrano ampiamente nello stack di task di 4 KB dell'app factory.
- **Massimo 1000 snapshot** per popolamento della scheda SD (`snap000.raw` … `snap999.raw`). Quando `snap_find_next_number` raggiunge 999 interrompe la scansione e restituisce 999, che sovrascriverà `snap999.raw` nelle catture successive.


## Documenti di progetto (repository)

- [Sistema snapshot](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/Snapshot%20system.md)
