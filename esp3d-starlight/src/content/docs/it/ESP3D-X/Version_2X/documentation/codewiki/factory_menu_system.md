---
title: "Factory Menu System"
---

# Factory Menu System

Il modulo `factory_menu_system` implementa il menu interattivo di recupero visualizzato dall'applicazione di factory quando una scheda entra in modalità di recupero. È un'**interfaccia leggera, senza LVGL** costruita direttamente sopra il livello di disegno con primitive `gfx` — volutamente minimale, così da funzionare nell'ambiente di memoria limitato della partizione di factory, che non ha LVGL, non ha il sovraccarico dello scheduler FreeRTOS del firmware principale e deve avviarsi in modo affidabile anche quando il firmware principale è corrotto.

Il modulo si occupa di visualizzare un elenco scorrevole di azioni di recupero, di accettare l'input di navigazione da pulsanti fisici, encoder rotativo o touchscreen e di inoltrare la selezione confermata al livello delle azioni di aggiornamento.

> **Contesto**: questo modulo si trova nel sotto-albero `factory_core` / `factory_app_core` dell'[Applicazione Factory e bootloader](factory_app_entry.md). Gli eventi di input sono unificati in [factory_input_dispatch](factory_input_dispatch.md), il feedback visivo di avanzamento durante il flash del firmware è gestito da [factory_visual_feedback](factory_visual_feedback.md) e le azioni avviate dalle selezioni del menu sono implementate in [factory_update_actions](factory_update_actions.md).

---

## Panoramica dell'architettura

```mermaid
graph TD
    APP["app_main()\nfactory_app_entry"] -->|inizializza l'hardware quindi chiama| MENU_INIT["Crea menu_items[]\nprobe_sd_files()"]
    MENU_INIT --> DRAW["draw_menu()"]
    DRAW --> HEADER["draw_header()"]
    DRAW --> ITEMS["draw_menu_item() × N"]
    DRAW --> FOOTER["draw_footer_zone()"]
    DRAW --> HINTS["draw_button_hints()"]

    LOOP["Ciclo eventi principale"] -->|delta dell'encoder| MOVE["menu_move(±1)"]
    LOOP -->|pressione del pulsante| DISPATCH["dispatch_button()\n[factory_input_dispatch]"]
    LOOP -->|tocco sullo schermo| HIT["touch_hint_hit_test()"] --> DISPATCH

    DISPATCH -->|BTN_1| MOVE
    DISPATCH -->|BTN_2| MOVE2["menu_move(+1)"]
    DISPATCH -->|BTN_3| EXEC["execute_selected_action()\n[factory_update_actions]"]

    MOVE --> SELECT["menu_select(index)"]
    SELECT -->|ridisegna voce vecchia + nuova| ITEMS

    style APP fill:#2d4a6b,color:#fff
    style LOOP fill:#2d4a6b,color:#fff
    style EXEC fill:#5a3a6b,color:#fff
```

---

## Riferimento dei componenti

### Struttura dei dati — `menu_item_t`

```c
typedef struct {
    const char    *label;   /* Display text (e.g. "Boot app0", "SD -> app0") */
    menu_action_t  action;  /* Enum: which operation to perform on confirm    */
    uint16_t       color;   /* RGB565 foreground color when NOT selected      */
} menu_item_t;
```

I cinque valori possibili di `menu_action_t` e gli elementi che generano a runtime:

| `menu_action_t`              | Etichetta (esempio)   | Colore predefinito | Condizione         |
|------------------------------|-----------------------|---------------|--------------------|
| `MENU_ACTION_BOOT_APP0`      | `"Boot app0"`         | WHITE         | sempre             |
| `MENU_ACTION_BOOT_APP1`      | `"Boot app1"`         | WHITE         | `has_app1 == true` |
| `MENU_ACTION_SD_UPDATE_APP0` | `"SD -> app0"`        | GREEN         | sempre             |
| `MENU_ACTION_SD_UPDATE_APP1` | `"SD -> app1"`        | GREEN         | `has_app1 == true` |
| `MENU_ACTION_SD_UPDATE_RES`  | `"SD -> resources"`   | CYAN          | sempre             |

Massimo 8 elementi (`MENU_MAX_ITEMS`). Gli elementi vengono creati una sola volta all'avvio in `app_main` in base al rilevamento delle partizioni e restano statici per l'intera sessione.

---

### Stato del menu

```c
static menu_item_t menu_items[MENU_MAX_ITEMS]; /* item array           */
static int menu_count    = 0;                  /* populated item count  */
static int menu_selected = 0;                  /* 0-based cursor index  */
```

Tutti e tre sono statiche a livello di modulo — nessuna allocazione nell'heap. Questo è intenzionale: l'app factory ha come obiettivo il caso peggiore di heap frammentato (vedi [esp32_memory_constraints](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)).

---

### Funzioni di navigazione

#### `menu_move(int direction)`

Sposta il cursore di `direction` passi (tipicamente ±1) con **wrap-around**:

```
new_index = (menu_selected + direction + menu_count) % menu_count
```

Quindi delega a `menu_select()`.

**Chiamata da**: eventi delta dell'encoder (`enc > 0` → `menu_move(-1)` per CW=su, `enc < 0` → `menu_move(+1)` per CCW=giù) e `dispatch_button(BTN_1 / BTN_2)`.

#### `menu_select(int index)`

Imposta `menu_selected = index`, quindi:

1. Chiama `clear_status()` se è attualmente visualizzato un messaggio di stato (evita che messaggi obsoleti confondano l'utente dopo la navigazione).
2. Ridisegna l'elemento **precedente** (rimuove l'evidenziazione).
3. Ridisegna l'elemento **nuovo** (con evidenziazione).

Questa strategia di ridisegno parziale evita un ridisegno a schermo intero a ogni pressione di un tasto, il che è importante poiché `gfx_flush()` è un trasferimento sincrono SPI / I80 / RGB.

---

### Funzioni di rendering

```mermaid
graph LR
    DM["draw_menu()"] --> DH["draw_header()\n- titolo, versione, bordo"]
    DM --> DI["Etichetta della partizione attiva\ndraw_sd_indicators()"]
    DM --> DItemLoop["draw_menu_item(i)\nfor i in 0..menu_count"]
    DM --> DFZ["draw_footer_zone()\n- stato o testo predefinito"]
    DM --> DBH["draw_button_hints()\n- separatore + 3 icone"]

    DBH --> DBA1["draw_button_hint_at(CX1, BTN_1)\n↑ freccia, blu"]
    DBH --> DBA2["draw_button_hint_at(CX2, BTN_2)\n↓ freccia, blu"]
    DBH --> DBA3["draw_button_hint_at(CX3, BTN_3)\n✓ spunta, verde"]

    DBA1 --> DC["draw_circle(cx, cy, r)\n- algoritmo del punto medio"]
    DBA1 --> DAU["draw_up_arrow(cx, cy)"]
    DBA2 --> DC
    DBA2 --> DAD["draw_down_arrow(cx, cy)"]
    DBA3 --> DC
    DBA3 --> DCK["draw_check_mark(cx, cy)"]
```

#### `draw_header()`

Pulisce lo schermo in nero, disegna un bordo bianco spesso due pixel attorno a tutta la tela, quindi centra il titolo `"Recovery <VERSION>"` in ciano, seguito da una linea separatrice orizzontale grigia.

#### `draw_menu_item(int index)`

Renderizza una singola riga di elenco a `y = MENU_START_Y + index * MENU_ITEM_H`. Per l'elemento selezionato, viene disegnato prima un **riquadro di evidenziazione con doppio bordo** (`MENU_HIGHLIGHT` = blu scuro), poi l'etichetta viene renderizzata in `MENU_HIGHLIGHT_TXT` (blu acceso). Gli elementi non selezionati usano `menu_items[index].color`.

#### `draw_footer_zone()`

Renderizza la fascia di stato/footer sopra la barra dei suggerimenti sui pulsanti. Mostra `last_status_msg` se impostato (in `last_status_color`), oppure il testo di riserva grigio scuro `"Power off to cancel"`.

#### `show_status(const char *msg, uint16_t color)` / `clear_status()`

Aggiornano `last_status_msg` e `last_status_color`, quindi chiamano direttamente `draw_footer_zone()`. `clear_status()` azzera il buffer del messaggio e ridisegna il footer con il testo predefinito.

---

### Barra dei suggerimenti sui pulsanti

La striscia inferiore del display mostra tre icone circolari toccabili che fungono da pulsanti virtuali per le schede prive di controlli fisici.

```
┌──────────────────────────────────────────────────┐
│  ── gray separator line ──────────────────────── │
│                                                  │
│      ○         ○         ○                       │
│      ↑         ↓         ✓                       │
│   (blue)    (blue)    (green)                    │
│   BTN_1    BTN_2     BTN_3                       │
└──────────────────────────────────────────────────┘
```

**Costanti di geometria** (specifiche della scheda, vedi [Adattamento del layout per scheda](#adattamento-del-layout-per-scheda)):

| Constant           | Ruolo                                              |
|--------------------|--------------------------------------------------|
| `BTN_CIRCLE_R`     | Raggio del cerchio in px                          |
| `BTN_HINT_H`       | Altezza totale della barra dei suggerimenti (2·R + 9 px di padding) |
| `BTN_HINT_BASE_Y`  | Coordinata Y in cui inizia la barra dei suggerimenti |
| `BTN_HINT_CY`      | Centro Y di tutti e tre i cerchi                   |
| `BTN_HINT_CX1/2/3` | Centri X dei tre cerchi                            |

#### `draw_button_hint_at(cx, cy, btn, color)`

Disegna due contorni di cerchi concentrici (raggio `R` e `R-1`, per un anello spesso 2 px) usando l'algoritmo del punto medio di Bresenham, poi sovrappone l'icona appropriata — `draw_up_arrow()`, `draw_down_arrow()` o `draw_check_mark()` — tramite chiamate di scanline orizzontali al layer `gfx`.

#### `draw_button_hint_pressed(btn)`

Ridisegna la singola icona del pulsante in `BTN_PRESSED_COLOR` (viola) per fornire un immediato riscontro visivo della pressione. Chiama la funzione ripristina i colori normali chiamando `draw_button_hints()` poco dopo.

---

### Verifica dell'intercettazione touch — `touch_hint_hit_test(x, y)`

Restituisce `BTN_NONE` se `y < BTN_HINT_BASE_Y` (la toccata si trova nell'area del menu, non nella barra dei pulsanti).

Per le toccate nella barra dei pulsanti, la funzione determina quale dei tre pulsanti virtuali è stato intercettato. **Si usano due strategie** a seconda del formato del display:

**Display in orientamento verticale** (tele strette, ad es. 240×320, 320×480):

Le tre icone sono distribuite uniformemente su tutta la larghezza, quindi lo schermo viene diviso in tre parti uguali:

```
x < SCREEN_WIDTH / 3             → BTN_1
SCREEN_WIDTH/3 ≤ x < 2W/3       → BTN_2
x ≥ 2W/3                          → BTN_3
```

**Display larghi / ruotati in orientamento orizzontale** (ad es. vetro 800×480 ruotato su tela logica 480×800):

Le icone si raggruppano attorno al centro orizzontale (`BTN_HINT_CX1/2/3` si trovano tutte vicino a `SCREEN_WIDTH/2`), quindi una suddivisione in terzi assegnerebbe i pulsanti esterni alla colonna centrale. Anziché questo, i confini delle colonne usano i punti intermedi tra i centri delle icone adiacenti:

```
boundary_1_2 = (BTN_HINT_CX1 + BTN_HINT_CX2) / 2
boundary_2_3 = (BTN_HINT_CX2 + BTN_HINT_CX3) / 2

x < boundary_1_2                  → BTN_1
boundary_1_2 ≤ x < boundary_2_3  → BTN_2
x ≥ boundary_2_3                  → BTN_3
```

Questo offre aree di hit generose e non sovrapposte, senza assegnare erroneamente le icone su tele larghe.

---

## Flusso dei dati e del controllo

```mermaid
sequenceDiagram
    participant EL as Loop principale
    participant Enc as Encoder
    participant Btn as Pulsanti
    participant Tch as Touch
    participant Menu as Sistema dei menu
    participant GFX as Livello GFX

    EL->>Enc: encoder_read()
    Enc-->>EL: delta
    alt delta != 0
        EL->>Menu: menu_move(dir)
        Menu->>Menu: menu_select(new_idx)
        Menu->>GFX: draw_menu_item(old)
        Menu->>GFX: draw_menu_item(new)
    end

    EL->>Btn: button_wait_press(100 ms)
    Btn-->>EL: button_id_t
    EL->>Menu: dispatch_button(btn)
    alt BTN_1 o BTN_2
        Menu->>Menu: menu_move(dir)
    else BTN_3
        Menu->>Menu: execute_selected_action()
    end

    EL->>Tch: touch_read()
    Tch-->>EL: touch_point_t
    alt touch.pressed e non was_pressed
        EL->>Menu: touch_hint_hit_test(x, y)
        Menu-->>EL: button_id_t virtuale
        EL->>GFX: draw_button_hint_pressed(vbtn)
        EL->>EL: buzzer_beep_short() e poi un ritardo di 80 ms
        EL->>GFX: draw_button_hints()
        EL->>Menu: dispatch_button(vbtn)
    end
```

---

## Adattamento del layout per scheda

Tutte le costanti del layout sono letterali `#define` locali al file `Factory/main/main.c` di ciascuna scheda. Sono dimensionate per adattarsi alla tela logica del display specifico. La tabella seguente mostra la scala di riferimento per ciascun gruppo di schede:

| Schede                                                                                                         | Tela logica | `FONT_W×H` | `MENU_ITEM_H` | `BTN_CIRCLE_R` | Strategia di hit-test |
|------------------------------------------------------------------------------------------------------------------|----------------|------------|---------------|----------------|-------------------|
| `esp32_2432s028r`                                                                                                | 240×320        | 8×16       | 30            | 20             | terzi             |
| `esp32_3248s035c`, `esp32_3248s035r`, `bzm_tft35_gt911`                                                         | 320×480        | 11×21      | 40            | 27             | terzi             |
| `esp32s3_4827s043c`                                                                                              | 272×480 ¹      | 8×16       | 34            | 22             | terzi             |
| `esp32s3_8048s043c`, `esp32s3_8048s050c`, `esp32s3_8048s070c`, `esp32s3_8048_touch_lcd_7`, `hmi43v3`, `zx3d50ce02s_usrc_4832`, `pibot_pendant_v1_0` | 480×800 ²      | 12×24      | 34            | 30             | punto intermedio  |

> ¹ Il vetro fisico è 480×272 in orizzontale; l'alloggiamento della pulsantiera lo monta ruotato di 90°, quindi il canvas logico è 272×480 in verticale.  
> ² La larghezza esatta varia in base al pannello (480 o 800), ma il dimensionamento del font e dei cerchi è condiviso in questo gruppo.

Le coordinate Y di `MENU_START_Y` (parte superiore del primo elemento), `STATUS_Y` (parte superiore della fascia del footer) e della linea di separazione seguono la stessa logica di ridimensionamento, così tutte le zone restano proporzionalmente identiche indipendentemente dalle dimensioni del display.

Per i dettagli sui driver del display e sulla semantica di orientamento/rotazione, consulta [display_drivers](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md).

---

## Layout della schermata (schema)

```
┌──────────────────────────────────────┐  ← double-pixel white border
│  Recovery v1.x.x                     │  ← draw_header() — title in CYAN
│ ────────────────────────────────── │  ← gray separator
│  Active: app0                        │  ← active OTA label in YELLOW
│  SD: FW RES                          │  ← draw_sd_indicators() in GREEN/CYAN
│ ────────────────────────────────── │  ← gray separator
│  ▌Boot app0                ▌         │  ← selected — highlight box + bright text
│   Boot app1                          │  ← unselected — COLOR_WHITE
│   SD -> app0                         │  ← COLOR_GREEN
│   SD -> app1                         │  ← COLOR_GREEN (if has_app1)
│   SD -> resources                    │  ← COLOR_CYAN
│                                      │
│ ────────────────────────────────── │  ← gray separator
│  Power off to cancel                 │  ← draw_footer_zone() — dim gray default
│ ────────────────────────────────── │  ← BTN_HINT_BASE_Y separator
│      ○         ○         ○           │
│      ↑         ↓         ✓           │
└──────────────────────────────────────┘
```

## Palette di colori

| Token                | RGB approssimativo           | Utilizzo                               |
|----------------------|------------------------------|----------------------------------------|
| `MENU_HIGHLIGHT`     | `GFX_RGB565(0,80,160)`       | Riquadro di sfondo dell'elemento selezionato |
| `MENU_HIGHLIGHT_TXT` | `GFX_RGB565(80,160,255)`     | Testo dell'elemento selezionato         |
| `BTN_NAV_COLOR`      | `GFX_RGB565(100,160,255)`    | Cerchi dei pulsanti Su/Giù (blu)       |
| `BTN_OK_COLOR`       | `GFX_RGB565(100,220,100)`    | Cerchio del pulsante OK (verde)        |
| `BTN_PRESSED_COLOR`  | `GFX_RGB565(180,80,220)`     | Qualsiasi pulsante durante la pressione (viola) |
| `COLOR_CYAN`         | system                       | Titolo, marcatore "SD:" di risorse disponibili |
| `COLOR_GREEN`        | system                       | Elementi di aggiornamento firmware SD, esito positivo |
| `COLOR_RED`          | system                       | Messaggi di stato di errore            |
| `COLOR_YELLOW`       | system                       | Etichetta informazioni partizione attiva |
| `COLOR_DARKGRAY`     | system                       | Etichetta prefisso SD, testo predefinito del piè di pagina |

---

## Dipendenze

```mermaid
graph LR
    FMS["factory_menu_system"] --> GFX["factory_graphics\n(gfx.c)"]
    FMS --> FID["factory_input_dispatch\n(dispatch_button,\ntouch_hint_hit_test)"]
    FMS --> FVF["factory_visual_feedback\n(draw_flashing_screen,\ndraw_progress, draw_result)"]
    FMS --> FUA["factory_update_actions\n(execute_selected_action)"]
    FMS --> FSD["factory_sdcard\n(probe_sd_files)"]

    FAE["factory_app_entry\n(app_main)"] --> FMS

    GFX --> LCD["factory_lcd_drivers\n(inizializzazione LCD della scheda)"]
    FID --> FBTN["factory_buttons"]
    FID --> FTCH["factory_touch"]
    FID --> FENC["factory_encoder"]
    FID --> FBUZ["factory_buzzer"]
```

| Dipendenza                                          | Cosa se ne utilizza                                                           |
|-----------------------------------------------------|--------------------------------------------------------------------------------|
| [factory_graphics](factory_graphics.md)             | Tutta l'output dei pixel: `gfx_clear`, `gfx_rect`, `gfx_fill_rect`, `gfx_hline`, `gfx_draw_string` |
| [factory_input_dispatch](factory_input_dispatch.md) | `dispatch_button()`, instradamento unificato da BTN fisici / encoder / touch       |
| [factory_visual_feedback](factory_visual_feedback.md)| `draw_flashing_screen()`, `draw_progress()`, `draw_result()` durante il flash OTA |
| [factory_update_actions](factory_update_actions.md) | `execute_selected_action()`, `probe_sd_files()`, `boot_partition()`            |
| [factory_sdcard](factory_sdcard.md)                 | `sdcard_mount()` / `sdcard_unmount()` chiamati da `probe_sd_files()`             |
| [factory_buttons](factory_buttons.md)               | `button_wait_press()` — polling del pulsante fisico                                |
| [factory_touch](factory_touch.md)                   | `touch_read()` — polling del punto touch grezzo                                       |
| [factory_encoder](factory_encoder.md)               | `encoder_read()` — delta dell'encoder rotativo                                        |
| [factory_buzzer](factory_buzzer.md)                 | `buzzer_beep_short()` — feedback tattile alla pressione di un pulsante virtuale                 |

---

## Integrazione nell'applicazione Factory

Il sistema del menu Factory viene inizializzato e controllato direttamente da `app_main()` in [factory_app_entry](factory_app_entry.md):

```mermaid
flowchart TD
    START["app_main()"] --> RESTORE["restore_otadata_from_backup()"]
    RESTORE --> DISP["Inizializzazione display + gfx_init()"]
    DISP --> PERIPH["buttons_init()\nencoder_init()\ntouch_init()\nbuzzer_init()"]
    PERIPH --> DETECT["Rilevamento di has_app1\n(scansione partizioni)"]
    DETECT --> BUILD["Costruzione di menu_items[]\n(3-5 elementi)"]
    BUILD --> PROBE["probe_sd_files()\nsd_has_fw / sd_has_res"]
    PROBE --> DRAW["draw_menu()  ← sistema menu"]
    DRAW --> LOOP["Ciclo eventi\n(encoder + pulsanti + touch)"]
    LOOP -->|navigazione| MENU["menu_move() / menu_select()\n← sistema menu"]
    LOOP -->|conferma| ACTION["execute_selected_action()"]
    ACTION -->|azione di avvio| REBOOT["esp_restart()"]
    ACTION -->|azione di flash| FLASH["Sequenza di flash OTA\n+ feedback visivo"]
    FLASH --> REBOOT
```

`probe_sd_files()` viene chiamato una volta all'avvio per popolare `sd_has_fw` / `sd_has_res`, che vengono poi mostrati in `draw_sd_indicators()`. Dopo un flash del firmware non riuscito viene chiamato di nuovo, così gli indicatori SD si aggiornano prima che il menu venga ridisegnato.

---

## Note specifiche per scheda

### `esp32_2432s028r`

Variante più semplice. Nessun pulsante fisico e nessun encoder rotativo (tutti `GPIO_NUM_NC`). Tutta la navigazione è solo touch. Il hit-test touch usa la strategia delle tre fasce in orientamento ritratto su un canvas 240×320.

### `esp32_3248s035r`

Layout identico a `esp32_3248s035c` (stesso pannello ST7796 SPI, 320×480). Aggiunge `touch_calibrate()` per il controller touch resistivo XPT2046 prima di entrare nel ciclo eventi.

### `esp32s3_8048_touch_lcd_7`

Display grande da 7" in orientamento orizzontale montato in orientamento ritratto. Inizializza in modo esclusivo l'**CH422G IO expander** all'avvio per attivare il pin `SD_CS` prima di qualsiasi accesso alla scheda SD. Usa il hit-test touch basato sul punto medio.

---

## Note per il porting

Quando si aggiunge una nuova variante di scheda:

1. **Copia** `Factory/main/main.c` della scheda esistente più vicina come punto di partenza.
2. **Ricalcola le costanti di layout** (`MENU_START_Y`, `MENU_ITEM_H`, `FONT_WIDTH`, `FONT_HEIGHT`, `BTN_CIRCLE_R`, `BTN_HINT_H`, `STATUS_Y`) in base alle dimensioni logiche del canvas di destinazione. Le schede in ritratto condividono i valori di riferimento 240×320 o 320×480; le schede larghe ruotate in orizzontale condividono il gruppo `r=30`.
3. **Verifica la strategia di hit-test**: usa l'algoritmo del punto medio se `BTN_HINT_CX1` non è vicino a `SCREEN_WIDTH/3`, cioè per canvas larghi in cui le icone si raggruppano attorno al centro.
4. **Ricalcola `OTADATA_BACKUP_OFFSET`** se il layout della tabella delle partizioni è diverso. Questo valore deve corrispondere esattamente a `esp444.cpp` nel firmware principale (vedi i commenti nel `main.c` di ogni scheda).
5. **Imposta `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`** nello `sdkconfig` del factory. È necessario per le scritture raw dirette sulla flash sotto la prima partizione.

Per la configurazione del driver del display e la mappatura dell'orientamento, vedi [display_drivers](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md).  
Per l'entry point completo dell'applicazione factory e la sequenza di boot, vedi [factory_app_entry](factory_app_entry.md).
