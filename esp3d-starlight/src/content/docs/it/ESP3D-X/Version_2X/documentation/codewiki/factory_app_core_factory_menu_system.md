---
title: "Factory App Core — Factory Menu System"
---

# Factory App Core — Factory Menu System

## Introduzione

Il **Factory Menu System** è il motore dell'interfaccia interattivo al centro della partizione
di recupero. Renderizza un menu scorrevole e navigabile al touch sullo schermo bare-metal
(senza LVGL, senza livello UI RTOS), accetta input da pulsanti fisici, da un encoder rotativo
e da pulsanti virtuali del touchscreen e fornisce un feedback visivo mentre un'azione viene
eseguita.

Il modulo viene eseguito all'interno della partizione dell'applicazione di fabbrica e vi si
accede sia tramite il hook del bootloader personalizzato (PiBot pendant) sia tramite il trigger
software `[ESP444]FACTORY` del firmware principale (tutte le altre schede). È completamente
autonomo: nessuna sincronizzazione di task FreeRTOS, nessun event loop — solo un `while(1)` a
polling che gestisce schermo, input e azioni da un singolo thread.

---

## Posizione del modulo nell'applicazione di fabbrica

```mermaid
graph TD
    FAB["Factory_Application_&_Bootloader"]
    FAB --> FA["factory_app"]
    FAB --> FAC["factory_app_core ◀ questo cluster"]
    FAB --> FHW["factory_hardware_drivers"]
    FAB --> FGR["factory_graphics (gfx.c)"]
    FAB --> FSD["factory_sdcard"]

    FAC --> ENTRY["factory_app_core_factory_app_entry\n(app_main)"]
    FAC --> MENU["factory_app_core_factory_menu_system\n★ THIS MODULE"]
    FAC --> UPD["factory_app_core_factory_update_actions"]
    FAC --> VFB["factory_app_core_factory_visual_feedback"]
    FAC --> SNAP["factory_app_core_factory_snapshot"]
    FAC --> INP["factory_app_core_factory_input_dispatch"]
```

> **Vedi anche:**
> - [`factory_app_core_factory_app_entry.md`](factory_app_core_factory_app_entry.md) — sequenza di inizializzazione hardware prima dell'avvio del menu
> - [`factory_app_core_factory_factory_update_actions.md`](factory_update_actions_dispatch.md) — logica di flash OTA e cambio di partizione chiamata dal menu
> - [`factory_app_core_factory_visual_feedback.md`](factory_graphics.md) — barra di avanzamento e overlay di risultato mostrati durante il flash
> - [`factory_app_core_factory_input_dispatch.md`](factory_menu_system.md) — instradamento unificato degli input con `dispatch_button()` e `touch_hint_hit_test()`
> - [`Factory_Application_&_Bootloader_factory_graphics.md`](factory_graphics.md) — livello di primitive `gfx_*` usato da tutte le funzioni di disegno

---

## Schede che implementano questo modulo

La logica del sistema del menu è **identica su tutte le schede**; cambiano solo le costanti
del layout per adattarsi alla risoluzione e alla dimensione del font di ciascun pannello.

| Scheda | Canvas logico | Font (W×H) | R cerchio | Colonne touch |
|---|---|---|---|---|
| `pibot_pendant_v1_0` | 240×320 verticale | 8×16 | 20 px | schermo ÷ 3 |
| `esp32s3_bzm_tft35_gt911` | 320×480 verticale | 11×21 | 27 px | schermo ÷ 3 |
| `esp32s3_8048s070c` | 800×480 → 272×480¹ | 12×24 | 30 px | punto medio² |
| `esp32s3_hmi43v3` | 800×480 → 272×480¹ | 12×24 | 30 px | punto medio² |
| `esp32s3_zx3d50ce02s_usrc_4832` | 480×320 orizzontale | 8×16 | 22 px | punto medio² |

¹ Il vetro fisico è 480×272 in orizzontale; l'alloggiamento della pulsantiera lo monta ruotato di 90°, quindi
  il canvas logico LVGL/gfx è 272×480 in verticale — stessa topologia della scheda bzm.

² Su canvas orizzontali larghi, i tre cerchi dei suggerimenti dei pulsanti sono raggruppati attorno al
  centro orizzontale. Dividere `SCREEN_WIDTH / 3` collocherebbe BTN_1 e BTN_3 nella colonna sbagliata
  (quella centrale). Queste schede usano invece il punto medio tra i centri dei cerchi adiacenti
  come confine delle colonne.

---

## Panoramica dell'architettura

```mermaid
graph LR
    subgraph "Modello dati del menu"
        MIT["menu_item_t\nlabel · action · color"]
        ITEMS["menu_items[MENU_MAX_ITEMS]"]
        IDX["menu_selected\nmenu_count"]
        MIT --> ITEMS
        IDX --> ITEMS
    end

    subgraph "Navigation"
        MV["menu_move(direction)\n±1, wraps"]
        MS["menu_select(index)\nclears status\nredraws old+new"]
        MV --> MS
    end

    subgraph "Ridisegnamento completo"
        DM["draw_menu()"]
        DH["draw_header()"]
        DMI["draw_menu_item(i)"]
        DSD["draw_sd_indicators()"]
        DFZ["draw_footer_zone()"]
        DBH["draw_button_hints()"]
        DM --> DH
        DM --> DMI
        DM --> DSD
        DM --> DFZ
        DM --> DBH
    end

    subgraph "Status"
        SS["show_status(msg, color)"]
        CS["clear_status()"]
        SS --> DFZ
        CS --> DFZ
    end

    subgraph "Suggerimenti pulsanti"
        DBA["draw_button_hint_at(cx,cy,btn,color)"]
        DBP["draw_button_hint_pressed(btn)"]
        DC["draw_circle()"]
        DUA["draw_up_arrow()"]
        DDA["draw_down_arrow()"]
        DCK["draw_check_mark()"]
        DBH --> DBA
        DBP --> DBA
        DBA --> DC
        DBA --> DUA
        DBA --> DDA
        DBA --> DCK
    end

    subgraph "Input (from factory_input_dispatch)"
        DB["dispatch_button(btn)"]
        DB --> MV
    end

    MS --> DMI
    ITEMS --> DM
    IDX --> MS
```

---

## Anatomia della schermata

Ogni scheda visualizza la stessa struttura logica della schermata. I valori in pixel
riportati di seguito usano la pulsantiera PiBot (240×320) come riferimento; le altre
schede si scalano proporzionalmente.

```
┌──────────────────────────────────────┐  y=0
│  ╔══════════════════════════════════╗│  double-border outline
│  ║  Recovery v1.x.y (cyan)         ║│  y≈10–13  draw_header()
│  ╚══════════════════════════════════╝│
│  ─────────────────────────── (gray) │  y≈30–40  separator
│  Active: app0 (yellow)              │  y≈40–53  OTA label
│  SD: FW RES (green/cyan)            │  y≈61–81  SD indicators
│  ─────────────────────────── (gray) │  y≈78–104 separator
│                                     │
│ ┌ menu item 0 (highlight box) ──── ┐│  MENU_START_Y
│ │  Boot app0 ◀ selected (bright)  ││  MENU_ITEM_H per row
│ └────────────────────────────────── ┘│
│   SD -> app0 (green)                │  draw_menu_item()
│   SD -> app1 (green)                │
│   SD -> resources (cyan)            │
│                                     │
│  ─────────────────────────── (gray) │  STATUS_Y - 5
│  Power off to cancel (dark gray)    │  STATUS_Y  draw_footer_zone()
│  ─────────────────────────── (gray) │  BTN_HINT_BASE_Y - 1
│                                     │
│   ╭───╮      ╭───╮      ╭───╮      │  draw_button_hints()
│   │ ↑ │(blu) │ ↓ │(blu) │ ✓ │(grn) │  BTN_HINT_CY
│   ╰───╯      ╰───╯      ╰───╯      │
└──────────────────────────────────────┘  y=SCREEN_HEIGHT
```

---

## Strutture dati

### `menu_item_t`

Definita in modo identico nel `main.c` di ogni scheda:

```c
typedef struct {
    const char *label;    /* Display string (e.g. "Boot app0", "SD -> app0") */
    menu_action_t action; /* Which action execute_selected_action() will run  */
    uint16_t color;       /* RGB565 text color when the item is NOT selected  */
} menu_item_t;
```

### `menu_action_t` (enum)

```c
typedef enum {
    MENU_ACTION_BOOT_APP0,        /* esp_ota_set_boot_partition("app0") + restart  */
    MENU_ACTION_BOOT_APP1,        /* same for "app1" (only on 8 MB boards)          */
    MENU_ACTION_SD_UPDATE_APP0,   /* OTA flash esp3dfw.bin → app0                  */
    MENU_ACTION_SD_UPDATE_APP1,   /* OTA flash esp3dfw.bin → app1                  */
    MENU_ACTION_SD_UPDATE_RES,    /* Raw-write ui_resources.bin → ui_resources part */
} menu_action_t;
```

### Stato globale del menu (statico del file)

| Variabile | Tipo | Scopo |
|---|---|---|
| `menu_items[]` | `menu_item_t[MENU_MAX_ITEMS]` | Popolata all'avvio da `app_main` |
| `menu_count` | `int` | Numero di voci valide (2–5 a seconda delle partizioni / SD) |
| `menu_selected` | `int` | Indice dell'elemento attualmente evidenziato |
| `last_status_msg[]` | `char[40]` | Stringa di stato persistita per `draw_footer_zone` |
| `last_status_color` | `uint16_t` | Colore RGB565 associato a `last_status_msg` |

---

## Costanti di layout (specifiche della scheda)

Il `main.c` di ogni scheda definisce il proprio blocco di costanti di layout. Queste sono
le uniche differenze tra le implementazioni delle schede.

| Costante | Scopo | pibot (240 px) | bzm (320 px) | hmi/070c (272 px) | zx3d (480 px) |
|---|---|---|---|---|---|
| `MENU_START_Y` | Y del primo elemento del menu | 83 | 111 | 94 | 94 |
| `MENU_ITEM_H` | Altezza della riga (px) | 30 | 40 | 34 | 34 |
| `MENU_PAD_X` | Padding sinistro/destro | 15 | 20 | 20 | 20 |
| `FONT_WIDTH` | px per carattere | 8 | 11 | 12 | 8 |
| `FONT_HEIGHT` | px per riga | 16 | 21 | 24 | 16 |
| `BTN_CIRCLE_R` | Raggio dell'icona circolare | 20 | 27 | 30 | 22 |
| `BTN_HINT_H` | Altezza totale della barra dei suggerimenti | 49 | 63 | 69 | 53 |
| `BTN_HINT_CX1/2/3` | Centri X delle icone | ±75 dal centro | ±100 | ±100 | ±100 |

> `STATUS_Y = SCREEN_HEIGHT - <margin> - BTN_HINT_H`  
> `BTN_HINT_H = 2 * BTN_CIRCLE_R + 9` (separatore + padding + diametro + padding + bordo)

### Palette di colori (identica su tutte le schede)

| Costante | Valore RGB565 | Utilizzo |
|---|---|---|
| `MENU_HIGHLIGHT` | `RGB(0, 80, 160)` blu scuro | Riquadro di sfondo dell'elemento selezionato |
| `MENU_HIGHLIGHT_TXT` | `RGB(80, 160, 255)` blu brillante | Testo dell'etichetta dell'elemento selezionato |
| `BTN_NAV_COLOR` | `RGB(100, 160, 255)` blu | Cerchi dei suggerimenti dei tasti Su / Giù |
| `BTN_OK_COLOR` | `RGB(100, 220, 100)` verde | Cerchio del suggerimento del tasto OK / Select |
| `BTN_PRESSED_COLOR` | `RGB(180, 80, 220)` viola | Feedback visivo della pressione touch |

---

## Riferimento delle funzioni

### Navigazione

#### `menu_select(int index)`

Imposta `menu_selected` su `index`, elimina qualsiasi messaggio di stato in sospeso ed
esegue un **ridisegno parziale** — solo le righe precedentemente selezionata e quella
appena selezionata vengono ridisegnate. Questo evita un aggiornamento a schermo intero
a ogni pressione di un tasto.

```
menu_select(index)
  ├── clear_status()        if a status message is pending
  ├── draw_menu_item(old)   repaint the deselected row
  └── draw_menu_item(new)   repaint the newly selected row
```

#### `menu_move(int direction)`

Sposta la selezione di `+1` (giù) o `-1` (su) con ritorno ciclico ai limiti della lista.

```c
target = menu_selected + direction;
if (target < 0)             target = menu_count - 1;   /* wrap to bottom */
if (target >= menu_count)   target = 0;                /* wrap to top    */
menu_select(target);
```

---

### Rendering

#### `draw_menu()`

Ridipintura a schermo intero. Chiamata all'avvio, dopo un'operazione di flash non riuscita e
nel sistema snapshot durante la cattura di uno screenshot grezzo.

```
draw_menu()
  ├── draw_header()              clear + title + top separator
  ├── gfx_draw_string(…)        "Active: <ota_label>" in yellow
  ├── draw_sd_indicators()      "SD: FW RES" availability badges
  ├── gfx_hline(…)              section separator
  ├── draw_menu_item(0..N-1)    all visible items
  ├── gfx_hline(…)              footer separator
  ├── draw_footer_zone()        status message or "Power off to cancel"
  └── draw_button_hints()       virtual button icon bar
```

#### `draw_header()`

1. `gfx_clear(COLOR_BLACK)` — cancellazione completa dello schermo
2. Due chiamate a `gfx_rect()` — contorno decorativo a doppio bordo bianco
3. `gfx_draw_string()` — "Recovery `VERSION_BOOTLOADER`" centrato in ciano
4. `gfx_hline()` — separatore orizzontale grigio sotto il titolo

#### `draw_menu_item(int index)`

Ridipinge una singola riga. L'elemento selezionato riceve un riquadro di evidenziazione a doppio
bordo (`MENU_HIGHLIGHT`) e un testo luminoso (`MENU_HIGHLIGHT_TXT`); gli elementi non selezionati
usano il campo `.color` dell'elemento stesso.

```
draw_menu_item(index)
  ├── gfx_fill_rect(…)     clear the row background
  ├── if selected:
  │   ├── gfx_rect(…)      outer highlight border (MENU_HIGHLIGHT)
  │   └── gfx_rect(…)      inner highlight border, 1 px inset
  └── gfx_draw_string(…)   label text (MENU_HIGHLIGHT_TXT or item.color)
```

#### `draw_sd_indicators()`

Legge i flag `sd_has_fw` e `sd_has_res` statici del file (impostati da `probe_sd_files()`
in [`factory_app_core_factory_update_actions.md`](factory_update_actions_dispatch.md))
e disegna i tag "FW" (verde) e/o "RES" (ciano) allineati a destra all'interno della zona dell'intestazione.

#### `draw_footer_zone()`

Disegna una delle due:
- L'attuale `last_status_msg` con `last_status_color` quando è impostato uno stato, oppure
- Il suggerimento predefinito attenuato "Power off to cancel" quando nessuno stato è attivo.

Questa funzione è chiamata sia da `show_status()` / `clear_status()` per gli aggiornamenti immediati **sia** da `draw_menu()` durante i ridisegni completi, così la riga di stato è sempre coerente.

### Gestione dello stato

#### `show_status(const char *msg, uint16_t color)`

Memorizza `msg` e `color` nei buffer statici di file, quindi chiama immediatamente
`draw_footer_zone()`. Viene usato dalle azioni di aggiornamento per segnalare l'avanzamento
o gli errori senza provocare un ridisegno completo dello schermo.

#### `clear_status()`

Azzera `last_status_msg[0]` e ridisegna la zona del footer. Chiamata automaticamente da
`menu_select()` ogni volta che l'utente sposta il cursore dopo la comparsa di un messaggio
di errore.

---

### Disegno dei suggerimenti dei pulsanti

La barra dei suggerimenti dei pulsanti è la striscia inferiore dello schermo. Mostra sempre
tre icone circolari: **↑** (BTN_1, blu), **↓** (BTN_2, blu), **✓** (BTN_3, verde).

#### `draw_button_hints()`

Disegna la linea di separazione a `BTN_HINT_BASE_Y`, quindi chiama `draw_button_hint_at()`
per ciascuna delle tre posizioni fisse (`BTN_HINT_CX1`, `BTN_HINT_CX2`, `BTN_HINT_CX3`).

#### `draw_button_hint_at(int cx, int cy, button_id_t btn, uint16_t color)`

Disegna un'icona completa:
1. Due cerchi concentrici con raggio R e R-1 — contorno a doppio tratto
2. Reindirizza a `draw_up_arrow`, `draw_down_arrow` o `draw_check_mark`

Tutte le primitive delle icone usano chiamate a `gfx_hline()` con coordinate esatte al pixel,
scalate in base a `BTN_CIRCLE_R` della scheda. Le tabelle di coordinate sono calibrate a mano
per ogni variante di scheda (fattori di scala diversi rispetto al riferimento pibot r=20).

#### `draw_button_hint_pressed(button_id_t btn)`

Ricolora un singolo suggerimento con `BTN_PRESSED_COLOR` (viola) immediatamente al tocco.
Chi chiamante ripristina i colori normali con `draw_button_hints()` dopo un breve ritardo:

```
touch press detected
  ├── draw_button_hint_pressed(vbtn)   violet flash (instant)
  ├── buzzer_beep_short()              audible click
  ├── vTaskDelay(80 ms)               hold feedback visible
  ├── draw_button_hints()             restore blue/green colors
  └── dispatch_button(vbtn)           execute the action
```

---

### Primitive delle icone

Tutte e tre le funzioni per le icone accettano `(cx, cy)` come **centro** del cerchio che le contiene.

#### `draw_up_arrow(int cx, int cy, uint16_t color)`

Freccia verso l'alto disegnata a pixel: una testa di freccia di 7 righe (che si allarga dalla punta) sopra un gambo di 10
righe. Le coordinate sono scalate rispetto al riferimento pibot con r=20 per ×4/3 (bzm) oppure ×1.5 (hmi / 070c).

#### `draw_down_arrow(int cx, int cy, uint16_t color)`

Il riflesso della freccia verso l'alto: gambo di 10 righe sopra + testa di freccia di 7 righe che si stringe fino a una punta.

#### `draw_check_mark(int cx, int cy, uint16_t color)`

Un segno di spunta a due bracci (✓): un braccio sinistro breve che scende verso destra fino a un vertice, più un braccio
destro lungo che sale verso destra. Renderizzato con scanline orizzontali spesse 3–4 px più una riga di giunzione nel vertice per la continuità visiva.

#### `draw_circle(int cx, int cy, int r, uint16_t color)`

Algoritmo standard del cerchio per punti medi — disegna scanline di un pixel sfruttando la simmetria a ottanti a 8 vie. Chiamato due volte per ogni suggerimento del pulsante (raggio R e R-1) per produrre un contorno largo due pixel.

---

## Hit-test del touch

`touch_hint_hit_test(int x, int y)` (definita in
[`factory_app_core_factory_input_dispatch.md`](factory_menu_system.md))
converte una coordinata touch grezza in un `button_id_t`. Restituisce `BTN_NONE` per qualsiasi touch sopra `BTN_HINT_BASE_Y`.

Vengono utilizzate due strategie di delimitazione delle colonne a seconda della geometria del canvas:

### Strategia dei terzi dello schermo (schede in verticale: pibot, bzm)

```c
int col_w = SCREEN_WIDTH / 3;
if (x < col_w)       return BTN_1;
if (x < 2 * col_w)   return BTN_2;
return BTN_3;
```

Funziona correttamente quando le icone sono distribuite uniformemente sull'intera larghezza dello schermo.

### Strategia del punto medio (schede landscape larghe: hmi, 070c, zx3d)

```c
int b12 = (BTN_HINT_CX1 + BTN_HINT_CX2) / 2;
int b23 = (BTN_HINT_CX2 + BTN_HINT_CX3) / 2;
if (x < b12)   return BTN_1;
if (x < b23)   return BTN_2;
return BTN_3;
```

Necessario perché su tele larghe 480–800 px le tre icone sono raggruppate vicino
al centro orizzontale (±100 px). Una suddivisione in terzi dello schermo assegnerebbe BTN_1 e BTN_3
alla stretta fascia centrale.

---

## Flusso di dati: ciclo principale degli eventi

```mermaid
sequenceDiagram
    participant Main as loop app_main
    participant ENC as encoder_read()
    participant BTN as button_wait_press()
    participant TCH as touch_read()
    participant MENU as Sistema menu
    participant ACT as factory_update_actions

    Main->>ENC: poll (non bloccante)
    alt Rotazione in senso orario
        ENC-->>Main: +1
        Main->>MENU: menu_move(-1)  [su]
    else Rotazione in senso antiorario
        ENC-->>Main: -1
        Main->>MENU: menu_move(+1)  [giù]
    end

    Main->>BTN: button_wait_press(100 ms timeout)
    alt Pulsante fisico premuto
        BTN-->>Main: BTN_1 / BTN_2 / BTN_3
        Main->>MENU: dispatch_button(btn)
    end

    Main->>TCH: touch_read() (non bloccante)
    alt Nuovo evento di tocco
        TCH-->>Main: touch_point_t {x, y, pressed=true}
        Main->>MENU: touch_hint_hit_test(x, y)
        alt tocco all'interno della barra dei pulsanti
            MENU-->>Main: BTN_1 / BTN_2 / BTN_3
            Main->>MENU: draw_button_hint_pressed()
            Main->>Main: vTaskDelay(80 ms)
            Main->>MENU: draw_button_hints()
            Main->>MENU: dispatch_button(vbtn)
        end
    end

    MENU->>ACT: execute_selected_action()
    ACT-->>MENU: show_status() o draw_menu()
```

---

## Diagramma di interazione tra i componenti

```mermaid
graph LR
    subgraph "factory_menu_system"
        MENU["draw_menu()\ndraw_menu_item()\nmenu_move()\nmenu_select()\nshow_status()\nclear_status()"]
        BTNH["draw_button_hints()\ndraw_button_hint_at()\ndraw_button_hint_pressed()"]
        ICONS["draw_up_arrow()\ndraw_down_arrow()\ndraw_check_mark()\ndraw_circle()"]
        BTNH --> ICONS
    end

    subgraph "factory_graphics"
        GFX["gfx_clear()\ngfx_draw_string()\ngfx_fill_rect()\ngfx_rect()\ngfx_hline()"]
    end

    subgraph "factory_input_dispatch"
        DISP["dispatch_button()\ntouch_hint_hit_test()"]
    end

    subgraph "factory_update_actions"
        UPD["execute_selected_action()\naction_boot_partition()\naction_sd_update()\naction_sd_update_res()\nprobe_sd_files()"]
    end

    subgraph "factory_visual_feedback"
        VFB["draw_flashing_screen()\ndraw_progress()\ndraw_result()"]
    end

    subgraph "factory_snapshot"
        SNAP["snapshot_take()\nsnapshot_check()"]
    end

    MENU -- primitive gfx_* --> GFX
    BTNH -- gfx_hline --> GFX
    ICONS -- gfx_hline --> GFX
    DISP -- "menu_move()\nexecute_selected_action()" --> MENU
    UPD -- "show_status()\ndraw_menu() on failure" --> MENU
    UPD -- "flag sd_has_fw / sd_has_res" --> MENU
    SNAP -- "draw_menu() all'interno di snapshot_take()" --> MENU
    UPD --> VFB
```

---

## Sequenza di avvio: costruzione del menu

`app_main()` (vedi [`factory_app_core_factory_app_entry.md`](factory_app_core_factory_app_entry.md))
inizializza l'hardware e poi costruisce il menu dinamicamente in base alle partizioni disponibili:

```mermaid
flowchart TD
    A["restore_otadata_from_backup()"]
    B["hardware init\n(display · buttons · encoder · touch · buzzer)"]
    C{"app1 partition\npresent?"}
    D["menu_items:\n+ Boot app0 (white)"]
    E["+ Avvio app1 (bianco)"]
    F["+ SD → app1 (verde)"]
    G["+ SD → app0 (verde)"]
    H["+ SD → risorse (ciano)\nsempre per ultimo"]
    I["probe_sd_files()\nimposta sd_has_fw / sd_has_res"]
    J["draw_menu()  ← rendering completo iniziale"]
    K["entra nel ciclo di polling principale"]

    A --> B --> C
    C -- sì --> D --> E --> G --> F --> H --> I --> J --> K
    C -- no  --> D --> G --> H --> I --> J --> K
```

I colori delle voci di menu comunicano a colpo d'occhio il livello di rischio di ogni azione:

| Colore | Significato |
|---|---|
| **Bianco** | Partizione di boot — sicura, nessuna scrittura su flash |
| **Verde** | Flash del firmware da SD — sostituisce la partizione dell'app |
| **Ciano** | Flash delle risorse da SD — sostituisce la partizione `ui_resources` |

---

## Integrazione con Snapshot

Quando `ENABLE_SNAPSHOT` è compilato, `snapshot_take()` (vedi
[`factory_app_core_factory_snapshot.md`](factory_sdcard.md))
attiva un ridisegno a schermo intero tramite `draw_menu()` o la coppia di schermate di flash.
Poiché tutto il disegno usa le stesse primitive `gfx_*`, il file dello snapshot cattura
esattamente ciò che è sullo schermo, inclusa l'evidenziazione della selezione corrente e il messaggio di stato.

```mermaid
sequenceDiagram
    participant GPIO as GPIO0 (pulsante BOOT)
    participant SNAP as factory_snapshot
    participant MENU as Sistema menu
    participant GFX as factory_graphics
    participant LCD as pannello LCD
    participant FILE as sdcard snap.raw

    GPIO->>SNAP: logico basso (debounce 50 ms)
    SNAP->>GFX: gfx_snapshot_begin(filepath)
    Note over GFX: Apre FILE e intercetta tutte le chiamate gfx_*
    SNAP->>MENU: draw_menu()
    MENU->>GFX: gfx_clear / gfx_draw_string / gfx_hline
    GFX->>FILE: scrive pixel RGB565 grezzi
    GFX->>LCD: invia al pannello (percorso di visualizzazione normale)
    SNAP->>GFX: gfx_snapshot_end()
    Note over GFX: Chiude FILE e ripristina la modalità normale
```

Lo strumento `snap2png.py` in `Factory/tools/raw2png/` di ogni scheda converte i file `.raw`
in PNG visualizzabili.

---

## Gestione degli errori e recupero

| Scenario | Risposta del sistema di menu |
|---|---|
| L'azione di aggiornamento chiama `show_status("…", COLOR_RED)` | Il piè di pagina si ridisegna in rosso; il successivo spostamento del cursore lo azzera automaticamente tramite `clear_status()` |
| L'azione di flash fallisce | Ridisegno completo con `draw_menu()` + `show_status("FAILED! …", COLOR_RED)` |
| L'inizializzazione del display fallisce in `app_main` | `abort()` — il menu non parte mai |
| SD assente all'avvio | `probe_sd_files()` lascia `sd_has_fw/res = false`; la riga SD non mostra nulla |
| SD rimossa dopo l'avvio | L'azione di aggiornamento segnala `"No SD card!"` tramite `show_status()` |
| Partizione di destinazione non trovata | L'azione di aggiornamento segnala `"Partition not found!"` tramite `show_status()` |

La riga di stato del piè di pagina è l'unico canale di feedback tra le azioni di aggiornamento
e il menu. Ogni percorso di errore finisce per chiamare `draw_menu()` per ripristinare uno stato
pulito e interattivo, pronto per l'azione successiva dell'utente.

---

## Scelte di progettazione principali

1. **Nessun LVGL / nessun task RTOS** — L'app factory è uno strumento di recupero privilegiato
   che deve funzionare anche quando il firmware principale è corrotto. Usa direttamente il
   livello base `gfx_*` ed esegue tutto in un singolo task FreeRTOS.

2. **Ridisegni parziali durante la navigazione** — `menu_select()` ridisegna solo le due righe
   interessate. Il `draw_menu()` completo è riservato all'inizializzazione, al recupero dopo
   un'azione e all'acquisizione dello snapshot, mantenendo l'interfaccia reattiva su pannelli
   SPI lenti.

3. **Percorso di input unificato** — `dispatch_button()` accetta sia gli ID dei pulsanti fisici
   sia gli ID dei pulsanti virtuali risolti da `touch_hint_hit_test()`. La risposta è identica
   indipendentemente dalla sorgente di input (tasto fisico, encoder o touch).

4. **Portabilità tra schede tramite costanti, non `#ifdef`** — L'intera logica del menu è
   duplicata per ogni scheda, differendo solo per il blocco di costanti del layout. Questo rende
   i problemi di layout specifici della scheda facilmente localizzabili ed evita compilazioni
   condizionali complesse all'interno delle funzioni di disegno.

5. **Zone di tocco più ampie dei cerchi disegnati** — `touch_hint_hit_test()` copre l'intera
   altezza della barra dei suggerimenti e una fascia orizzontale generosa attorno a ogni icona,
   rendendole facili da toccare su touchscreen piccoli senza una mira precisa.

6. **Persistenza dello stato tra i ridisegni parziali** — `last_status_msg[]` e
   `last_status_color` sono statici a livello di file. `draw_footer_zone()` legge sempre da
   essi, quindi la riga di stato sopravvive ai ridisegni parziali di `draw_menu_item()` e viene
   riprodotta correttamente all'interno di `snapshot_take()`.
