---
title: "Modulo Factory Visual Feedback"
---

# Modulo Factory Visual Feedback

Il modulo **factory_visual_feedback** è il livello di rendering della visualizzazione per l'applicazione
di recupero di fabbrica. Possiede ogni pixel che comunica lo stato di funzionamento all'operatore: la
schermata di avviso "Flashing…", la barra di avanzamento in tempo reale, il banner del risultato
di successo/errore, gli indicatori dei file della scheda SD nell'intestazione del menu e le primitive
cerchio/spunta utilizzate dalla barra dei suggerimenti dei pulsanti.

È volutamente leggero — non contiene alcuno stato proprio. Tutte le decisioni su *quando* disegnare
sono prese dai moduli fratelli ([factory_menu_system](factory_menu_system.md),
[factory_update_actions](factory_update_actions.md)); questo modulo decide solo *come* dipingere.

---

## Indice

1. [Posizione del modulo nell'app di fabbrica](#1-posizione-del-modulo-nellapp-di-fabbrica)
2. [Architettura dei componenti](#2-architettura-dei-componenti)
3. [Layout delle zone dello schermo](#3-layout-delle-zone-dello-schermo)
4. [Riferimento delle funzioni](#4-riferimento-delle-funzioni)
5. [Scala specifica della scheda](#5-ridimensionamento-specifico-della-scheda)
6. [Flusso dei dati dell'operazione di flash](#6-flusso-dei-dati-delloperazione-di-flash)
7. [Dipendenza dal livello grafico](#7-dipendenza-dal-livello-grafico)
8. [Integrazione con Snapshot](#8-integrazione-dello-snapshot)
9. [Checklist per il porting](#9-checklist-di-porting)

---

## 1. Posizione del modulo nell'app di fabbrica

L'applicazione di recupero di fabbrica (`boards/<board>/Factory/main/main.c`) viene compilata come
app ESP-IDF autonoma che occupa la partizione OTA `factory`. Si accede ad essa quando il firmware
principale esegue `[ESP444]FACTORY` oppure (sul PiBot Pendant) quando il pulsante BOOT viene tenuto
premuto durante l'accensione tramite il bootloader personalizzato.

`factory_visual_feedback` è uno dei sei moduli logici che risiedono all'interno di `main.c`:

```mermaid
graph TD
    subgraph factory_core["Applicazione Factory (main.c)"]
        FAE["factory_app_entry\n(app_main)"]
        FMS["factory_menu_system\n(draw_menu, menu_move …)"]
        FUA["factory_update_actions\n(action_sd_update …)"]
        FVF["factory_visual_feedback\n← questo modulo →"]
        FSN["factory_snapshot\n(snapshot_take …)"]
        FID["factory_input_dispatch\n(dispatch_button …)"]
    end

    FAE --> FMS
    FAE --> FID
    FID --> FMS
    FID --> FUA
    FUA --> FVF
    FMS --> FVF

    subgraph deps["Moduli di supporto"]
        GFX["factory_graphics\n(gfx.c)"]
        LCD["Driver LCD della scheda\n(st7796 / st7262 / ili9341 …)"]
        SD["factory_sdcard\n(sdcard.c)"]
    end

    FVF --> GFX
    GFX --> LCD
    FUA --> SD
    FSN --> GFX
```

`factory_visual_feedback` si trova tra la logica di business (azioni di aggiornamento, sistema di menu)
e il livello di scrittura diretta dei pixel (factory_graphics / `gfx.c`). Non ha dipendenze verso
l'alto dalle attività FreeRTOS o dalle API OTA.

---

## 2. Architettura dei componenti

```mermaid
classDiagram
    class factory_visual_feedback {
        +draw_flashing_screen()
        +draw_progress(int percent)
        +draw_result(bool success, const char* msg)
        +draw_sd_indicators()
        +draw_circle(int cx, int cy, int r, uint16_t color)
        +draw_check_mark(int cx, int cy, uint16_t color)
    }

    class factory_menu_system {
        +draw_menu()
        +draw_header()
        +draw_menu_item(int index)
        +draw_footer_zone()
        +draw_button_hints()
        +draw_button_hint_at(int cx, int cy, btn, color)
        +draw_button_hint_pressed(button_id_t btn)
        +draw_up_arrow(int cx, int cy, uint16_t color)
        +draw_down_arrow(int cx, int cy, uint16_t color)
    }

    class factory_graphics {
        +gfx_hline(x, y, w, color)
        +gfx_vline(x, y, h, color)
        +gfx_fill_rect(x, y, w, h, color)
        +gfx_rect(x, y, w, h, color)
        +gfx_draw_string(x, y, str, fg, bg)
        +gfx_clear(color)
        +gfx_flush(x0, y0, x1, y1, buf, n)
        +gfx_snapshot_begin(filepath)
        +gfx_snapshot_end()
    }

    class factory_update_actions {
        +action_sd_update(target_label)
        +action_sd_update_res()
        +action_boot_partition(label)
    }

    factory_visual_feedback --> factory_graphics : chiama le primitive gfx_*
    factory_menu_system --> factory_visual_feedback : chiama draw_circle\ndraw_check_mark\ndraw_sd_indicators
    factory_update_actions --> factory_visual_feedback : chiama draw_flashing_screen\ndraw_progress\ndraw_result
    factory_menu_system --> factory_graphics : chiama direttamente le primitive gfx_*
```

> **Principio di progettazione chiave:** `draw_circle` e `draw_check_mark` si trovano in
> `factory_visual_feedback` anche se vengono utilizzati da `draw_button_hint_at` di
> `factory_menu_system`. Questo riflette la proprietà: l'icona del segno di conferma è concettualmente
> un simbolo di "risultato". Le frecce di navigazione (`draw_up_arrow`, `draw_down_arrow`) appartengono
> alla navigazione del menu e quindi si trovano in `factory_menu_system`.

---

## 3. Layout delle zone dello schermo

L'interfaccia di recupero usa una mappa delle zone coerente su tutte le schede. Le coordinate
assolute in pixel variano da scheda a scheda (vedi [Ridimensionamento specifico per scheda](#5-ridimensionamento-specifico-della-scheda)), ma la gerarchia
delle zone è sempre:

```
┌──────────────────────────────────────────────┐
│  ┌────────────────────────────────────────┐  │  ← double-border  (gfx_rect × 2)
│  │  Recovery VERSION            (CYAN)    │  │  y = 13
│  │  ─────────────────────────────────────  │  │  y = 40  (separator)
│  │  Active OTA partition label (YELLOW)   │  │  y = 53
│  │  SD: FW RES  ← draw_sd_indicators()   │  │  y = 81
│  │  ─────────────────────────────────────  │  │  y = 104 (separator)
│  │                                         │  │
│  │  ▶ Menu item 0              (WHITE)     │  │  MENU_START_Y
│  │    Menu item 1              (GRAY)      │  │  + MENU_ITEM_H
│  │    Menu item 2              (GRAY)      │  │  + MENU_ITEM_H × 2
│  │                                         │  │
│  │  ─────────────────────────────────────  │  │  STATUS_Y − 7
│  │  Status text                (YELLOW)   │  │  STATUS_Y
│  │  ─────────────────────────────────────  │  │  BTN_HINT_BASE_Y
│  │  ↑     ↓     ✓                          │  │  BTN_HINT_CY
│  └────────────────────────────────────────┘  │
└──────────────────────────────────────────────┘
```

### Overlay della zona della schermata lampeggiante

Quando viene chiamata `draw_flashing_screen()` l'intestazione viene preservata ma tutto ciò che
si trova sotto viene sostituito:

```
┌──────────────────────────────────────────────┐
│  Recovery VERSION              (CYAN)         │  ← draw_header() preserved
│  ───────────────────────────────────────────  │
│                                               │
│      Flashing firmware...     (YELLOW)        │  ← SCREEN_HEIGHT/2 − 13
│      Do NOT power off!        (RED)           │  ← SCREEN_HEIGHT/2 + 7
│                                               │
│  ┌─────────────────────────────────────────┐  │  ← draw_progress()
│  │  ███████████░░░░░░░░░░░░░░░░░░░░░░░░░  │  │    y = SCREEN_HEIGHT/2 + 27
│  └─────────────────────────────────────────┘  │    height = 27 px
│                   42%                         │
│                                               │
│      Success! Rebooting...    (GREEN)         │  ← draw_result()
│      — OR —                                   │    y = SCREEN_HEIGHT/2 + 93
│      FAILED! Power cycle.     (RED)           │
└──────────────────────────────────────────────┘
```

### Convenzione per la codifica dei colori

| Colore  | Uso semantico |
|---------|-------------|
| CYAN    | Titolo / etichetta della versione |
| YELLOW  | Etichetta della partizione attiva, titolo dell'operazione |
| GREEN   | Indicatore SD `"FW"`, riempimento della barra di avanzamento, esito di successo |
| CYAN    | Indicatore SD `"RES"` |
| WHITE   | Voci di menu (non selezionate), contorno della barra di avanzamento |
| GRAY    | Voci di menu (deselezionate) |
| BLUE    | Suggerimenti dei pulsanti di navigazione (↑ ↓) |
| GREEN   | Suggerimento del pulsante di conferma (✓) |
| VIOLET  | Feedback visivo del pulsante premuto |
| RED     | Avviso `"Do NOT power off!"`, esito di fallimento |

---

## 4. Riferimento delle funzioni

### `draw_circle`

```c
static void draw_circle(int cx, int cy, int r, uint16_t color);
```

Disegna un contorno di cerchio largo 1 pixel centrato in `(cx, cy)` con raggio `r`
utilizzando l'**algoritmo midpoint di Bresenham**. Ogni iterazione emette otto chiamate
`gfx_hline()` simmetriche di larghezza 1, producendo un cerchio specchiato su un ottante
senza aritmetica in virgola mobile e senza il costo aggiuntivo di flush LCD per singolo
pixel, oltre a quanto già fornito dal batching del buffer di linea di `gfx_hline`.

Usata da `draw_button_hint_at()` (in `factory_menu_system`) per disegnare il contorno di
un **doppio cerchio** (`BTN_CIRCLE_R` e `BTN_CIRCLE_R − 1`), creando un anello spesso
2 pixel attorno a ogni icona di pulsante virtuale.

| Parametro | Descrizione |
|-----------|-------------|
| `cx`, `cy` | Centro del cerchio nelle coordinate logiche dello schermo |
| `r` | Raggio in pixel |
| `color` | Colore di primo piano RGB565 |

---

### `draw_check_mark`

```c
static void draw_check_mark(int cx, int cy, uint16_t color);
```

Disegna una ✓ spunta centrata in `(cx, cy)` usando una serie di chiamate `gfx_hline()`. Il
segno ha uno spessore di 4 pixel ed è disegnato in due bracci:

- **Braccio sinistro** — breve, scende dall'alto a sinistra fino al vertice
- **Braccio destro** — lungo, sale dal vertice verso l'alto a destra
- **Riga di giunzione** — chiude con precisione il vertice tra i due bracci

Usata esclusivamente da `draw_button_hint_at()` per l'icona BTN_3 (OK / conferma). Le
coordinate in pixel sono scalate proporzionalmente a `BTN_CIRCLE_R` tra le varianti di scheda.

---

### `draw_flashing_screen`

```c
static void draw_flashing_screen(void);
```

Disegna il **layout di avviso a schermo intero** mostrato ogni volta che l'app di factory
scrive nella flash:

1. Chiama `draw_header()` (di proprietà di `factory_menu_system`): pulisce il canvas,
   dipinge la riga del titolo e i separatori.
2. Renderizza la stringa del titolo dell'operazione (`s_flash_title`, impostata dal
   chiamante) in **GIALLO** a `SCREEN_HEIGHT/2 − 13`.
3. Renderizza `"Do NOT power off!"` in **ROSSO** a `SCREEN_HEIGHT/2 + 7`.

Il chiamante imposta il titolo prima della chiamata:

```c
s_flash_title = "Flashing firmware...";
draw_flashing_screen();
```

> ⚠️ Pulisce l'intero schermo. Deve essere chiamata solo all'inizio di un'operazione di
> flash distruttiva.

---

### `draw_progress`

```c
static void draw_progress(int percent);
```

Disegna o aggiorna una barra di avanzamento verde con un bordo bianco e un'etichetta
percentuale. Il bordo della barra **viene sempre ridisegnato per intero**: questo garantisce
che le catture snapshot riproducano un frame completo e coerente, indipendentemente dal
momento in cui vengono eseguite.

| Elemento | Posizione |
|---------|----------|
| Bordo della barra (BIANCO) | `y = SCREEN_HEIGHT/2 + 27`, `h = 27 px`, `w = SCREEN_WIDTH − 53` |
| Riempimento verde | 3 px di margine interno rispetto al bordo; larghezza proporzionale a `percent` |
| Etichetta percentuale (BIANCO) | `y = bar_y + bar_h + 11`, centrata; area del testo pulita prima del ridisegno |

Chiamata all'interno del ciclo di lettura/scrittura SD a ogni variazione di percentuale:

```c
int percent = (int)((written * 100) / total_size);
if (percent != last_percent) {
    draw_progress(percent);
    last_percent = percent;
}
```

> **Nota sulle prestazioni:** al massimo 100 chiamate per ogni operazione di flash. Ogni chiamata esegue 2–3
> operazioni di riempimento di un rettangolo tramite il batching del buffer di linee di `gfx.c` — accettabile per
> l'app di fabbrica, che viene eseguita senza LVGL o qualsiasi task UI concorrente.

---

### `draw_result`

```c
static void draw_result(bool success, const char *success_msg);
```

Disegna il risultato finale di un'operazione di flash a `y = SCREEN_HEIGHT/2 + 93`, dopo aver
pulito prima quella zona.

| `success` | Testo renderizzato | Colore |
|-----------|---------------|--------|
| `true` | `success_msg` (ad es. `"Success! Rebooting..."`) | GREEN |
| `false` | `"FAILED! Power cycle."` (codificato) | RED |

Chiamata una volta per ogni tentativo di flash, dopo il completamento del ciclo di scrittura OTA o della partizione.

---

### `draw_sd_indicators`

```c
static void draw_sd_indicators(void);
```

Disegna gli indicatori di disponibilità dei file sulla scheda SD nella zona dell'intestazione. Le variabili di stato
`sd_has_fw` e `sd_has_res` vengono impostate da `probe_sd_files()` in
[factory_update_actions](factory_update_actions.md); questa funzione le legge soltanto.

Layout (allineato a destra nell'intestazione):

```
SD:                      FW     RES
(DARK GRAY label)    (GREEN)  (CYAN)
```

- `"FW"` mostrato in GREEN quando `/sdcard/esp3dfw.bin` esiste.
- `"RES"` mostrato in CYAN quando `/sdcard/ui_resources.bin` esiste.
- I tag vengono omessi singolarmente quando il file corrispondente è assente.

Chiamata da `draw_menu()` (in `factory_menu_system`) ogni volta che il menu viene ridisegnato.

---

## 5. Ridimensionamento specifico della scheda

Tutte e sei le implementazioni della scheda condividono la stessa logica di disegno ma adattano le coordinate in pixel
tramite costanti di compilazione. Esistono tre famiglie di ridimensionamento rispetto a un riferimento verticale
240×320:

```mermaid
graph LR
    subgraph REF["Riferimento - 240 × 320 verticale"]
        R["pibot_pendant_v1_0\nesp32_2432s028r\nFont 8×16 | BTN_CIRCLE_R = 20"]
    end
    subgraph MED["Medio - 320 × 480 verticale"]
        M["esp32_3248s035c\nesp32_3248s035r\nFont 11×21 | BTN_CIRCLE_R = 27\n(scala × 4/3)"]
    end
    subgraph SML["Compatto - 272 × 480 verticale logico"]
        S["esp32s3_4827s043c\n(vetro 480×272, ruotato)\nFont 8×16 | BTN_CIRCLE_R = 22\n(scala × 0.85)"]
    end
    subgraph LRG["Grande - 800 × 480 / 480 × 272 logico"]
        L["esp32s3_8048_touch_lcd_7\nesp32s3_8048s043c\nesp32s3_8048s050c\nFont 12×24 | BTN_CIRCLE_R = 30\n(scala × 1.5)"]
    end
    REF -->|"× 4/3"| MED
    REF -->|"× 0.85"| SML
    REF -->|"× 1.5"| LRG
```

| Costante | Rif. 240×320 | 320×480 (3248s035) | 272×480 (4827s043) | 800×480 (famiglia 8048) |
|----------|:-----------:|:------------------:|:------------------:|:---------------------:|
| `FONT_WIDTH` | 8 | 11 | 8 | 12 |
| `FONT_HEIGHT` | 16 | 21 | 16 | 24 |
| `BTN_CIRCLE_R` | 20 | 27 | 22 | 30 |
| `MENU_START_Y` | 83 | 111 | 94 | 94 |
| `MENU_ITEM_H` | 30 | 40 | 34 | 34 |

### Strategia di hit-test touch

La funzione `touch_hint_hit_test()` associa una coordinata di tocco a una delle tre zone del pulsante.
Le schede nativamente verticali e quelle ruotate in orizzontale usano strategie diverse:

```mermaid
flowchart TD
    T["touch_hint_hit_test(x, y)"]
    T --> C1{"y < BTN_HINT_BASE_Y?"}
    C1 -->|"sì"| NONE["return BTN_NONE"]
    C1 -->|"no"| C2{"Famiglia di orientamento dello schermo"}
    C2 -->|"Verticale nativo\n(3248s035c/r, 4827s043c)"| P["Dividi la larghezza logica per 3\nColonna 0 → BTN_1  (↑)\nColonna 1 → BTN_2  (↓)\nColonna 2 → BTN_3  (✓)"]
    C2 -->|"Orizzontale ruotato\n(8048s043c, 050c, lcd7)"| L["Usa i punti medi dei centri delle icone\nboundary_1_2 = (CX1 + CX2) / 2\nboundary_2_3 = (CX2 + CX3) / 2\nEvita la mappatura nella colonna sbagliata\nsu tele logici larghi"]
```

> **Perché la differenza?** Sulle schede della famiglia 8048 la tela logica può essere larga 800 px,
> ma le tre icone dei pulsanti sono raggruppate entro ±100 px dal centro dello schermo. Dividere
> l'intera larghezza in terzi collocherebbe BTN_1 e BTN_3 nella colonna sbagliata. Usare il
> punto medio tra i centri effettivi delle icone fornisce zone di attivazione corrette
> indipendentemente dalla larghezza della tela.

---

## 6. Flusso dei dati dell'operazione di flash

```mermaid
sequenceDiagram
    participant UA as factory_update_actions
    participant VF as factory_visual_feedback
    participant GFX as factory_graphics (gfx.c)
    participant LCD as Driver LCD

    UA->>UA: Imposta la stringa s_flash_title
    UA->>VF: draw_flashing_screen()
    VF->>GFX: gfx_clear(BLACK) tramite draw_header()
    VF->>GFX: gfx_draw_string("Scrittura…", YELLOW)
    VF->>GFX: gfx_draw_string("NON spegnere!", RED)
    GFX->>LCD: Flush SPI / I80 / RGB

    loop Lettura di chunk da 1 024 byte da SD
        UA->>UA: esp_ota_write() o esp_partition_write()
        alt percentuale modificata
            UA->>VF: draw_progress(percent)
            VF->>GFX: gfx_rect(contorno barra, WHITE)
            VF->>GFX: gfx_fill_rect(riempimento, GREEN)
            VF->>GFX: gfx_draw_string("42%", WHITE)
            GFX->>LCD: flush
        end
    end

    UA->>VF: draw_result(ok, "Riuscito! Riavvio...")
    VF->>GFX: gfx_fill_rect(area di pulizia, BLACK)
    VF->>GFX: gfx_draw_string(msg, GREEN o RED)
    GFX->>LCD: flush

    UA->>UA: esp_restart()  o  draw_menu()
```

### Flusso di aggiornamento degli indicatori SD

```mermaid
sequenceDiagram
    participant UA as azioni di aggiornamento
    participant MS as sistema del menu
    participant VF as feedback visivo

    UA->>UA: probe_sd_files()
    Note over UA: imposta sd_has_fw e sd_has_res

    UA->>MS: draw_menu()
    MS->>MS: draw_header()
    MS->>VF: draw_sd_indicators()
    Note over VF: legge sd_has_fw / sd_has_res\nmostra i tag FW / RES nell'intestazione
    MS->>MS: draw_menu_items()
    MS->>MS: draw_button_hints()
    Note over MS: chiama draw_circle() + draw_check_mark()\ndi questo modulo
```

---

## 7. Dipendenza dal livello grafico

Tutta la disegno in questo modulo alla fine passa attraverso `gfx.c`. Il livello grafico
fornisce cinque primitive utilizzate qui:

| Primitiva | Usata da |
|-----------|---------|
| `gfx_hline(x, y, w, color)` | `draw_circle`, `draw_check_mark`, rendering interno degli helper rect/string |
| `gfx_fill_rect(x, y, w, h, color)` | `draw_progress` (riempimento della barra + cancellazione del testo), `draw_result` (cancellazione dell'area) |
| `gfx_rect(x, y, w, h, color)` | `draw_progress` (contorno della barra) |
| `gfx_draw_string(x, y, str, fg, bg)` | `draw_flashing_screen`, `draw_progress`, `draw_result`, `draw_sd_indicators` |
| `gfx_clear(color)` | tramite `draw_header()` in `factory_menu_system` |

```mermaid
graph LR
    VF["factory_visual_feedback"]
    GFX["gfx.c\n(factory_graphics)"]
    SPI["ST7796 / ILI9341\n(driver SPI)"]
    I80["RM68120 / ST7796-I80\n(parallelo I80)"]
    RGB["ST7262 / EK9716\n(parallelo RGB)"]

    VF -->|"gfx_hline\ngfx_fill_rect\ngfx_rect\ngfx_draw_string"| GFX
    GFX -->|"Schede SPI"| SPI
    GFX -->|"Schede I80"| I80
    GFX -->|"Schede RGB"| RGB
```

> L'app di fabbrica **non** usa LVGL. Tutto il rendering avviene tramite chiamate dirette
> ai pixel attraverso `gfx.c`. Questo evita l'heap e le dipendenze dai task di LVGL,
> mantenendo l'app di recupero leggera (meno di 100 KB di codice) e deterministica. Vedi
> [`display_drivers_spi.md`](display_drivers_spi.md),
> [`display_drivers_i80.md`](display_drivers_i80.md) e
> [`display_drivers_rgb.md`](display_drivers_rgb.md) per i dettagli a livello di driver.

### Formato colore RGB565

`gfx.c` accetta tutti i colori come RGB565 a 16 bit (`uint16_t`). `gfx_hline()` esegue
internamente lo scambio di byte prima di scrivere nella buffer di riga SPI/I80, quindi
chi la chiama passa sempre valori RGB565 nativi. Usa la macro `GFX_RGB565(r, g, b)`
definita in `gfx.h`:

```c
#define GFX_RGB565(r, g, b) \
    (uint16_t)(((r & 0xF8) << 8) | ((g & 0xFC) << 3) | (b >> 3))
```

---

## 8. Integrazione dello snapshot

Quando `ENABLE_SNAPSHOT` è definito, il modulo factory_snapshot (attivato dal pulsante
BOOT) può catturare un dump di pixel `.raw` sulla scheda SD in qualsiasi momento. Poiché
`gfx_snapshot_begin()` si aggancia allo stesso percorso `gfx_flush()` utilizzato da tutte
le chiamate di disegno di `gfx.c`, uno snapshot scattato a metà del flash del firmware
cattura una copia accurata dell'attuale stato del display senza alcun codice di rendering
aggiuntivo.

```mermaid
sequenceDiagram
    participant BTN as ISR del pulsante BOOT
    participant FSN as factory_snapshot
    participant GFX as factory_graphics (gfx.c)
    participant SD as Scheda SD
    participant VF as factory_visual_feedback

    BTN->>FSN: snapshot_take()
    FSN->>GFX: gfx_snapshot_begin("/sdcard/snap.raw")
    Note over GFX: scrive l'intestazione con larghezza + altezza\ndisabilita... no: pre-riempie il file con pixel neri\nabilita la modalità a doppia uscita

    FSN->>VF: draw_flashing_screen() + draw_progress(last_percent)
    Note over VF: ridisegna completamente il frame corrente
    VF->>GFX: gfx_hline / gfx_fill_rect / …
    GFX->>SD: copia ogni chiamata di flush nel file .raw
    GFX-->>LCD: (inviato anche al display come al solito)

    FSN->>GFX: gfx_snapshot_end()
    Note over GFX: chiude il file .raw\ndisabilita la modalità a doppia uscita
```

### Requisito di rendering sicuro per lo snapshot

`draw_progress` è progettato per **ridisegnare sempre il contorno della barra** (non solo
il riempimento), così che un ridisegno completo attivato da `snapshot_take()` riproduca
la barra di avanzamento completa senza rettangoli di riempimento orfani:

```c
/* Always draw outline — required for consistent snapshot full-redraw */
gfx_rect(bar_x, bar_y, bar_w, bar_h, COLOR_WHITE);
/* Then draw proportional fill */
gfx_fill_rect(bar_x + 3, bar_y + 3, fill_w, bar_h - 6, COLOR_GREEN);
```

---

## 9. Checklist di porting

Quando si aggiunge una nuova scheda all'applicazione di fabbrica:

```mermaid
flowchart TD
    A["Determina le dimensioni logiche dello schermo\n(verticale nativo o orizzontale ruotato?)"] --> B
    B["Imposta SCREEN_WIDTH / SCREEN_HEIGHT in main.c\n(orientamento logico dopo la rotazione)"] --> C
    C["Scegli la famiglia di scalatura\n(vedi tabella §5)"] --> D
    D["Imposta FONT_WIDTH / FONT_HEIGHT\nBTN_CIRCLE_R\nMENU_START_Y / MENU_ITEM_H\nformula di STATUS_Y"] --> E
    E{"Larghezza logica > ~500 px?"}
    E -->|"sì - tela larga"| F["Usa il hit-test basato sui punti medi\nboundary_1_2 = (CX1 + CX2) / 2\nboundary_2_3 = (CX2 + CX3) / 2"]
    E -->|"no - tela stretta"| G["Usa il hit-test SCREEN_WIDTH / 3"]
    F --> H["Verifica che draw_check_mark\nentri in BTN_CIRCLE_R\n(maggior estensione in pixel ≤ 2 × r)"]
    G --> H
    H --> I["Crea l'app di fabbrica\nFlasha e verifica visivamente tutte le zone"]
```

**Offset critici da verificare per ogni scheda:**

| Controllo | Cosa verificare |
|-------|-----------------|
| barra `draw_progress` | Completamente visibile; non tagliata da `STATUS_Y` o dalla barra dei pulsanti |
| testo `draw_result` | Visibile a `SCREEN_HEIGHT/2 + 93`; non in sovrapposizione con la barra dei pulsanti |
| bordo destro di `draw_sd_indicators` | I tag allineati a destra non superano la larghezza dello schermo |
| vertice di `draw_check_mark` | La riga di giunzione si allinea al centro visivo di BTN_CIRCLE_R |
| doppio anello di `draw_circle` | Gli anelli a `BTN_CIRCLE_R` e `BTN_CIRCLE_R − 1` sono entrambi completamente sullo schermo |
