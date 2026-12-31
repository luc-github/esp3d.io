---
title: "factory_input_dispatch"
---

# factory_input_dispatch

## Introduzione

Il modulo `factory_input_dispatch` è il **gateway di input unificato** per l'applicazione di recupero factory. Fornisce un sottile livello di astrazione che normalizza tutti gli eventi di input fisici e virtuali — pulsanti hardware, encoder rotativo e tocchi del touchscreen — in un unico flusso di azioni basato su `button_id_t`, consumato dal sistema di menu.

Due funzioni costituiscono l'intero modulo:

| Funzione | Ruolo |
|---|---|
| `dispatch_button(button_id_t)` | Mappa un ID logico di pulsante su un'operazione di menu |
| `touch_hint_hit_test(int x, int y)` | Mappa le coordinate grezze del touch su un ID logico di pulsante |

Il modulo è senza stato; non contiene dati propri ed è implementato direttamente all'interno di `Factory/main/main.c` di ogni scheda. È presente in tutte le 11 schede supportate nell'applicazione factory.

---

## Posizione nell'applicazione Factory

L'applicazione di recupero factory è un'app ESP-IDF autonoma che risiede nella partizione `factory`. Non ha dipendenze da LVGL, dai task FreeRTOS o dallo stack del firmware principale. Tutta l'interfaccia web è disegnata direttamente tramite il modulo `gfx` usando operazioni sui pixel grezzi.

```mermaid
graph TD
    subgraph Applicazione di fabbrica
        APP[app_main]
        DISP[factory_input_dispatch<br/>dispatch_button · touch_hint_hit_test]
        MENU[factory_menu_system<br/>menu_move · menu_select]
        ACTIONS[factory_update_actions<br/>execute_selected_action]
        GFX[factory_graphics<br/>gfx_* · draw_*]
        VFB[factory_visual_feedback<br/>draw_button_hint_pressed<br/>draw_button_hints]
    end

    subgraph Driver hardware
        BTN[factory_buttons<br/>button_wait_press]
        ENC[factory_encoder<br/>encoder_read]
        TCH[factory_touch<br/>touch_read]
        BUZ[factory_buzzer<br/>buzzer_beep_short]
    end

    APP -->|delta dell'encoder| MENU
    APP -->|button_id_t| DISP
    APP -->|coordinate touch| DISP
    DISP -->|menu_move| MENU
    DISP -->|esegui| ACTIONS
    ACTIONS --> GFX
    MENU --> GFX
    APP --> VFB
    BTN --> APP
    ENC --> APP
    TCH --> APP
    VFB --> BUZ

    style DISP fill:#2a4a7f,color:#fff,stroke:#4a7abf
```

Per il contesto più ampio dell'applicazione factory — incluse le azioni di aggiornamento OTA, il rilevamento dei file SD e la pipeline di disegno del menu — vedi [factory_app_entry.md](factory_app_entry.md).

---

## Architettura

### Multiplexing degli input

Il loop principale della factory interroga tre sorgenti di input a ogni iterazione. Convergono tutte in `dispatch_button()`:

```mermaid
graph LR
    ENC["Encoder rotativo<br/>encoder_read()"]
    BTN["Pulsanti fisici<br/>button_wait_press(100ms)"]
    TCH["Touchscreen<br/>touch_read()"]

    subgraph factory_input_dispatch
        HIT["touch_hint_hit_test(x,y)"]
        DISP["dispatch_button(btn)"]
    end

    MENU["menu_move(±1)"]
    ACT["execute_selected_action()"]

    ENC -- "CW → -1<br/>CCW → +1" --> MENU
    BTN -- "button_id_t" --> DISP
    TCH -- "x, y" --> HIT
    HIT -- "button_id_t o BTN_NONE" --> DISP
    DISP -- "BTN_1 / BTN_2" --> MENU
    DISP -- "BTN_3" --> ACT
```

> **Perché l'encoder bypassa `dispatch_button()`?**
> L'encoder restituisce un delta con segno (positivo = CW, negativo = CCW) che codifica già la direzione. Convertirlo tramite un `button_id_t` richiederebbe una traduzione in due passaggi, senza alcun vantaggio. `menu_move()` viene chiamato direttamente, raggiungendo lo stesso punto di chiamata che raggiungerebbe `dispatch_button()`.

---

## Funzioni

### `dispatch_button`

```c
static void dispatch_button(button_id_t btn);
```

Mappa un identificatore logico di pulsante a un'operazione di menu. Questo è l'unico punto di chiamata che raggiunge `menu_move()` e `execute_selected_action()` dai percorsi dei pulsanti fisici e virtuali.

**Parametri**

| Parametro | Tipo | Descrizione |
|---|---|---|
| `btn` | `button_id_t` | Identificatore logico del pulsante. Valori: `BTN_1`, `BTN_2`, `BTN_3`, `BTN_NONE` |

**Tabella di dispatch**

| Valore di `btn` | Operazione | Effetto |
|---|---|---|
| `BTN_1` | `menu_move(-1)` | Sposta la selezione verso l'alto (passa all'ultimo elemento) |
| `BTN_2` | `menu_move(+1)` | Sposta la selezione verso il basso (passa al primo elemento) |
| `BTN_3` | `execute_selected_action()` | Conferma la selezione corrente |
| `BTN_NONE` | *(no-op)* | Ignorato silenziosamente |

**Implementazione (identica su tutte le schede)**

```c
static void dispatch_button(button_id_t btn)
{
    switch (btn) {
        case BTN_1:
            menu_move(-1);  /* Up */
            break;
        case BTN_2:
            menu_move(+1);  /* Down */
            break;
        case BTN_3:
            execute_selected_action();
            break;
        default:
            break;
    }
}
```

**Punti di chiamata**

1. **Percorso del pulsante fisico** — chiamato una volta per ogni iterazione del ciclo principale con un timeout di 100 ms:
   ```c
   dispatch_button(button_wait_press(100));
   ```
2. **Percorso touch** — chiamato dopo l'hit-test e il feedback visivo/audio:
   ```c
   button_id_t vbtn = touch_hint_hit_test(touch.x, touch.y);
   if (vbtn != BTN_NONE) {
       draw_button_hint_pressed(vbtn);
       buzzer_beep_short();
       vTaskDelay(pdMS_TO_TICKS(80));
       draw_button_hints();
       dispatch_button(vbtn);
   }
   ```

---

### `touch_hint_hit_test`

```c
static button_id_t touch_hint_hit_test(int x, int y);
```

Converte una coppia di coordinate grezze del touchscreen in un `button_id_t` logico verificando se il tap rientra in una delle tre zone dei pulsanti virtuali nella parte inferiore dello schermo.

**Parametri**

| Parametro | Tipo | Descrizione |
|---|---|---|
| `x` | `int` | Coordinata touch orizzontale in pixel logici della tela |
| `y` | `int` | Coordinata touch verticale in pixel logici della tela |

**Valori restituiti**

| Valore restituito | Condizione |
|---|---|
| `BTN_NONE` | `y < BTN_HINT_BASE_Y` — il tap si trova sopra la barra dei suggerimenti dei pulsanti |
| `BTN_1` | Il tap rientra nella zona del pulsante sinistro |
| `BTN_2` | Il tap rientra nella zona del pulsante centrale |
| `BTN_3` | Il tap rientra nella zona del pulsante destro |

Le zone di hit-test coprono intenzionalmente **l'intera altezza della barra dei suggerimenti** anziché solo il cerchio disegnato, per offrire bersagli touch affidabili su display piccoli.

---

## Algoritmo di hit-test: due varianti

La funzione `touch_hint_hit_test` ha due strategie distinte di calcolo dei confini, selezionate in fase di compilazione in base alla geometria dello schermo di ciascuna scheda. Entrambe condividono lo stesso gate sull'asse Y `BTN_HINT_BASE_Y`.

### Variante A — Divisione in terzi uguali (schermi verticali / stretti)

Usata sulle schede in cui la tela del display è **larga ≤ 320 px** (orientamento verticale).

```c
static button_id_t touch_hint_hit_test(int x, int y)
{
    if (y < BTN_HINT_BASE_Y) {
        return BTN_NONE;
    }

    int col_w = SCREEN_WIDTH / 3;
    if (x < col_w)          { return BTN_1; }
    else if (x < 2 * col_w) { return BTN_2; }
    else                    { return BTN_3; }
}
```

Su un canvas largo 320 px, i centri delle tre icone (`BTN_HINT_CX1/2/3`) cadono a x = 60, 160, 260 px. Le colonne a terzi uguali (0–106, 107–213, 214–320) racchiudono ciascuna icona molto da vicino: la divisione semplice è sufficientemente precisa.

### Variante B — Divisione con punto medio tra i centri (schermi larghi/orientati)

Usata su schede il cui canvas del display è **largo più di 400 px** (vetro orizzontale o pannello ruotato largo).

```c
static button_id_t touch_hint_hit_test(int x, int y)
{
    if (y < BTN_HINT_BASE_Y) {
        return BTN_NONE;
    }

    /* Column boundaries are the midpoints between the actual button centres.
     * On wide landscape canvases the icons cluster around screen centre
     * (BTN_HINT_CX1/2/3), so splitting the full screen width into thirds
     * maps BTN_1 and BTN_3 into the wrong (middle) column. */
    int boundary_1_2 = (BTN_HINT_CX1 + BTN_HINT_CX2) / 2;
    int boundary_2_3 = (BTN_HINT_CX2 + BTN_HINT_CX3) / 2;
    if (x < boundary_1_2)       { return BTN_1; }
    else if (x < boundary_2_3)  { return BTN_2; }
    else                        { return BTN_3; }
}
```

Su un canvas largo 800 px i centri delle icone cadono a x = 300, 400, 500 px: tutti nel 25 % centrale dello schermo. Una divisione ingenua in 1/3 (confini a 267 e 533 px) farebbe collassare BTN_1 e BTN_3 nella colonna centrale. I confini nei punti medi (350 e 450 px) mantengono ogni zona centrata sulla propria icona.

### Perché l'offset fisso di ±100 px determina la scelta dell'algoritmo

Tutte le schede definiscono i centri delle icone con la stessa formula:

```c
#define BTN_HINT_CX1  (SCREEN_WIDTH / 2 - 100)
#define BTN_HINT_CX2  (SCREEN_WIDTH / 2)
#define BTN_HINT_CX3  (SCREEN_WIDTH / 2 + 100)
```

La distanza totale di 200 px è fissa indipendentemente dalla larghezza dello schermo. Su una tela verticale da 272 px (schede Variante A) le icone occupano quasi tutta la larghezza; su una tela orizzontale da 800 px (schede Variante B) occupano solo il 25 % centrale, rendendo errata la suddivisione in 1/3 dal punto di vista geometrico.

### Selezione della variante in base alla scheda

```mermaid
graph TD
    W{Larghezza dello schermo}
    W -->|"≤ 320 px (verticale)"| VA["Variante A<br/>SCREEN_WIDTH / 3"]
    W -->|"> 400 px (largo/orizzontale)"| VB["Variante B<br/>Punto medio tra i centri delle icone"]

    VA --> BA[esp32_3248s035c<br/>320 × 480]
    VA --> BB[esp32_3248s035r<br/>320 × 480]
    VA --> BC[esp32s3_4827s043c<br/>272 × 480]

    VB --> BD[esp32s3_8048s043c]
    VB --> BE[esp32s3_8048s050c]
    VB --> BF[esp32s3_8048_touch_lcd_7]
    VB --> BG[esp32s3_8048s070c]
    VB --> BH[esp32s3_bzm_tft35_gt911]
    VB --> BI[esp32s3_hmi43v3]
    VB --> BJ[esp32s3_zx3d50ce02s_usrc_4832]
    VB --> BK[pibot_pendant_v1_0]
```

---

## Geometria della barra dei suggerimenti dei pulsanti

Le tre zone dei pulsanti virtuali condividono un layout comune. Le costanti sono scalate in base alla scheda (il raggio del cerchio e la dimensione del font differiscono) ma le relazioni topologiche sono identiche su tutte le schede.

```
┌─────────────────────────────────────────────┐  ← y = 0 (screen top)
│                                             │
│               Menu items                   │
│                                             │
├─────────────────────────────────────────────┤  ← STATUS_Y - 7 (separator)
│              Status message                 │
├─────────────────────────────────────────────┤  ← BTN_HINT_BASE_Y (separator)
│                                             │
│   [↑ BTN_1]       [↓ BTN_2]       [✓ BTN_3]│
│                                             │
└─────────────────────────────────────────────┘  ← y = SCREEN_HEIGHT
      CX1               CX2              CX3
 (WIDTH/2 - 100)    (WIDTH/2)     (WIDTH/2 + 100)
```

| Costante | Formula | Descrizione |
|---|---|---|
| `BTN_HINT_BASE_Y` | `SCREEN_HEIGHT - BTN_HINT_H` | Coordinata Y della linea di separazione |
| `BTN_HINT_H` | `2 * BTN_CIRCLE_R + 9` | Altezza totale della barra dei suggerimenti |
| `BTN_HINT_CY` | `BTN_HINT_BASE_Y + 5 + BTN_CIRCLE_R` | Centro verticale di tutti e tre i cerchi delle icone |
| `BTN_HINT_CX1` | `SCREEN_WIDTH / 2 - 100` | Centro X di BTN_1 (freccia verso l'alto) |
| `BTN_HINT_CX2` | `SCREEN_WIDTH / 2` | Centro X di BTN_2 (freccia verso il basso) |
| `BTN_HINT_CX3` | `SCREEN_WIDTH / 2 + 100` | Centro X di BTN_3 (spunta) |

**Raggio del cerchio specifico della scheda (`BTN_CIRCLE_R`)**

| Gruppo di schede | `BTN_CIRCLE_R` | `FONT_WIDTH` × `FONT_HEIGHT` |
|---|---|---|
| esp32_3248s035c / esp32_3248s035r | 27 px | 11 × 21 |
| esp32s3_4827s043c | 22 px | 8 × 16 |
| esp32s3_8048* / pibot_pendant_v1_0 | 30 px | 12 × 24 |

---

## Flusso dei dati

### Pipeline di input completa

```mermaid
sequenceDiagram
    participant HW as Hardware (encoder/pulsanti/touch)
    participant MAIN as ciclo di polling di app_main
    participant HIT as touch_hint_hit_test
    participant DISP as dispatch_button
    participant NAV as menu_move
    participant ACT as execute_selected_action
    participant VFB as Feedback visivo + audio

    Note over MAIN: Ogni iterazione di polling

    HW->>MAIN: encoder_read() restituisce un delta con segno
    alt delta != 0
        MAIN->>NAV: menu_move(±1) - diretto, bypassa dispatch_button
    end

    HW->>MAIN: button_wait_press(100ms) restituisce btn
    MAIN->>DISP: dispatch_button(btn)
    alt BTN_1 o BTN_2
        DISP->>NAV: menu_move(±1)
    else BTN_3
        DISP->>ACT: execute_selected_action()
    end

    HW->>MAIN: touch_read() restituisce (x, y, pressed)
    alt pressed and not touch_was_pressed
        MAIN->>HIT: touch_hint_hit_test(x, y)
        HIT-->>MAIN: button_id_t
        alt vbtn != BTN_NONE
            MAIN->>VFB: draw_button_hint_pressed(vbtn)
            MAIN->>VFB: buzzer_beep_short()
            MAIN->>MAIN: vTaskDelay(80ms)
            MAIN->>VFB: draw_button_hints()
            MAIN->>DISP: dispatch_button(vbtn)
        end
    end
    MAIN->>MAIN: touch_was_pressed = touch.pressed
```

### Sequenza di feedback alla pressione del touch

Quando un evento touch produce un `button_id_t` valido, il loop principale inserisce un feedback visivo e audio prima dell'invio. In questo modo l'utente vede e sente la conferma anche quando l'azione successiva (ad esempio il flash del firmware) richiede diversi secondi.

```mermaid
sequenceDiagram
    participant APP as ciclo principale
    participant VFB as Visual + Buzzer
    participant DISP as dispatch_button

    APP->>VFB: draw_button_hint_pressed(vbtn)
    Note right of VFB: ricolorare il cerchio in BTN_PRESSED_COLOR
    APP->>VFB: buzzer_beep_short()
    Note right of VFB: breve clic udibile
    APP->>APP: vTaskDelay(80ms)
    Note right of APP: mantenere visibile il colore premuto
    APP->>VFB: draw_button_hints()
    Note right of VFB: ripristinare i colori normali
    APP->>DISP: dispatch_button(vbtn)
    Note right of DISP: eseguire l'azione
```

---

## Matrice delle funzionalità delle schede

Non tutte le schede hanno tutti i periferici di ingresso presenti. Il codice di invio degli ingressi è identico ovunque; ai periferici non presenti viene assegnato `GPIO_NUM_NC` in `hw_config.h` e diventano no-op silenziosi a livello di driver.

| Scheda | Pulsanti fisici | Encoder | Buzzer | Touch | Variante di hit-test |
|---|---|---|---|---|---|
| `esp32_3248s035c` | — | — | — | ✓ XPT2046 | A |
| `esp32_3248s035r` | — | — | — | ✓ XPT2046 | A |
| `esp32s3_4827s043c` | — | — | — | ✓ | A |
| `esp32s3_8048s043c` | — | — | — | ✓ | B |
| `esp32s3_8048s050c` | — | — | — | ✓ | B |
| `esp32s3_8048_touch_lcd_7` | — | — | — | ✓ | B |
| `esp32s3_8048s070c` | — | — | — | ✓ | B |
| `esp32s3_bzm_tft35_gt911` | — | — | — | ✓ GT911 | B |
| `esp32s3_hmi43v3` | — | — | — | ✓ | B |
| `esp32s3_zx3d50ce02s_usrc_4832` | — | — | — | ✓ | B |
| `pibot_pendant_v1_0` | ✓ GPIO | ✓ GPIO | ✓ GPIO | ✓ | B |

`pibot_pendant_v1_0` è l'unica scheda in dotazione con tutti i periferici di ingresso presenti. Su tutte le altre schede, i pulsanti touch virtuali sono l'unico metodo di navigazione.

---

## Debouncing del touch

Il loop principale mantiene un'unica variabile di stato `bool touch_was_pressed`. `dispatch_button()` viene attivato solo sul **fronte di salita** del segnale touch, ovvero la transizione da non premuto a premuto, impedendo invii ripetuti durante una pressione prolungata o un touch persistente.

```c
bool touch_was_pressed = false;

while (1) {
    /* ... encoder and button polling ... */

    touch_point_t touch = touch_read();
    if (touch.pressed && !touch_was_pressed) {
        button_id_t vbtn = touch_hint_hit_test(touch.x, touch.y);
        if (vbtn != BTN_NONE) {
            /* feedback + dispatch */
        }
    }
    touch_was_pressed = touch.pressed;  /* update edge-detect state */
}
```

---

## Integrazione con i moduli di pari livello

`factory_input_dispatch` è un puro **ponte**. Non introduce logica di business oltre alla tabella di dispatch e alla geometria dell'hit-test. Tutto il lavoro viene delegato ai moduli sottostanti.

| Funzione chiamata | Modulo | Scopo |
|---|---|---|
| `menu_move(direction)` | [factory_menu_system.md](factory_menu_system.md) | Anticipa o arretra il cursore di selezione e ridisegna |
| `execute_selected_action()` | [factory_update_actions_dispatch.md](factory_update_actions_dispatch.md) | Esegue l'azione per la voce di menu attualmente selezionata |
| `draw_button_hint_pressed(btn)` | [factory_visual_feedback.md](factory_visual_feedback.md) | Ricolora un cerchio di pulsante virtuale per indicare una pressione |
| `draw_button_hints()` | [factory_visual_feedback.md](factory_visual_feedback.md) | Ridisegna tutti e tre i cerchi dei pulsanti virtuali con i colori normali |
| `buzzer_beep_short()` | [factory_snapshot.md](factory_snapshot.md) | Emette un breve tono di conferma |
| `button_wait_press(ms)` | [physical_inputs.md](physical_inputs.md) | Blocca brevemente e restituisce `button_id_t` dai pulsanti GPIO fisici |
| `encoder_read()` | [physical_inputs.md](physical_inputs.md) | Lettura non bloccante del delta di posizione dell'encoder rotativo |
| `touch_read()` | [bsp_touch_controllers.md](bsp_touch_controllers.md) | Lettura non bloccante del punto touch corrente |

---

## Vincoli di progettazione

- **Single-threaded**: l'intera applicazione factory esegue in `app_main` in un singolo task FreeRTOS. Non ci sono ISR o task in background che eseguano il dispatch degli input; tutto viene letto tramite polling nel loop principale.
- **Finestra di polling dei pulsanti di 100 ms**: `button_wait_press(100)` blocca fino a 100 ms per ogni iterazione. Questo esegue il debounce dei pulsanti fisici senza rendere lento il polling dell'encoder e del touch.
- **Rilevamento del fronte di salita del touch**: `dispatch_button()` viene chiamato solo all'inizio della pressione, non mentre il touch resta premuto, tramite la variabile di rilevamento del fronte `touch_was_pressed`.
- **Nessuna dipendenza da LVGL**: l'app factory disegna direttamente tramite le primitive `gfx_*`. Non ci sono callback di eventi LVGL, requisiti di sincronizzazione dei task o vincoli di timer.
- **Modulo senza stato**: né `dispatch_button` né `touch_hint_hit_test` mantengono variabili statiche. Tutto lo stato del menu appartiene a `factory_menu_system`.
- **Feedback prima dell'azione**: il feedback visivo e audio viene emesso e il ritardo di 80 ms trascorre prima che venga chiamato `dispatch_button()`. In questo modo l'utente riceve comunque la conferma, anche se l'azione successiva blocca per un periodo prolungato.
