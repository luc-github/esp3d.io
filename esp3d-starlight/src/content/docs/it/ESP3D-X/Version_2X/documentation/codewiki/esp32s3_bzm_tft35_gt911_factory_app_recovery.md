---
title: "esp32s3_bzm_tft35_gt911_factory_app_recovery"
---

# esp32s3_bzm_tft35_gt911_factory_app_recovery

Applicazione della partizione di recovery per la scheda **ESP32-S3 BZM TFT35 GT911** — un pannello 320×480 in formato verticale con touchscreen capacitivo GT911. Questo modulo contiene la logica principale di recovery (`main.c`) e il gate di logging di debug a tempo di compilazione (`factory_log.h`). È uno dei quattro moduli figli di [`esp32s3_bzm_tft35_gt911_factory_app`](esp32s3_bzm_tft35_gt911_factory_app.md).

L'app di recovery presenta un menu navigabile al touch che consente a un operatore di:
- Avviare direttamente in **app0** o **app1**
- Flashare una nuova immagine del firmware (`esp3dfw.bin`) dalla scheda SD in **app0** o **app1**
- Flashare nuove risorse dell'interfaccia (`ui_resources.bin`) dalla scheda SD nella partizione **ui_resources**

Poiché questa scheda non ha pulsanti fisici né encoder, la navigazione avviene esclusivamente tramite tre ampie **zone touch virtuali** renderizzate nella barra inferiore dello schermo (↑ / ↓ / ✓).

---

## Indice

1. [Architettura del modulo](#1-architettura-del-modulo)
2. [Contesto hardware](#2-contesto-hardware)
3. [Punto di ingresso e sequenza di avvio](#3-punto-di-ingresso-e-sequenza-di-avvio)
4. [Meccanismo di backup e ripristino OTA](#4-meccanismo-di-backup-e-ripristino-ota)
5. [Sistema di menu](#5-sistema-del-menu)
6. [Layout dell'interfaccia e rendering](#6-layout-dellinterfaccia-e-rendering)
7. [Gestione degli input](#7-gestione-dellinput)
8. [Flusso di aggiornamento da scheda SD](#8-flusso-di-aggiornamento-da-scheda-sd)
9. [Funzione Snapshot (debug)](#9-funzione-di-snapshot-debug)
10. [Sistema di logging](#10-sistema-di-logging)
11. [Costanti principali e configurazione](#11-costanti-principali-e-configurazione)
12. [Mappa delle dipendenze tra componenti](#12-mappa-delle-dipendenze-dei-componenti)

---

## 1. Architettura del modulo

Questo modulo di recovery è l'orchestratore a livello di applicazione. Dipende da tre moduli fratelli alla pari, oltre alle API condivise di ESP-IDF:

```mermaid
graph TD
    subgraph esp32s3_bzm_tft35_gt911_factory_app["esp32s3_bzm_tft35_gt911_factory_app (genitore)"]
        RECOVERY["esp32s3_bzm_tft35_gt911_factory_app_recovery\n(main.c + factory_log.h)\n← QUESTO MODULO"]
        DISPLAY["esp32s3_bzm_tft35_gt911_factory_app_display\n(st7796.c + gfx.c)"]
        INPUT["esp32s3_bzm_tft35_gt911_factory_app_input\n(buttons.c + encoder.c\n + touch.c / touch.h)"]
        TOOLS["esp32s3_bzm_tft35_gt911_factory_app_flash_tools\n(flash_all.py + flash_factory.py)"]
    end

    RECOVERY -->|"st7796_init/backlight/flush\ngfx_init/draw_*/gfx_snapshot_*"| DISPLAY
    RECOVERY -->|"buttons_init / button_wait_press\nencoder_init / encoder_read\ntouch_init / touch_read"| INPUT
    RECOVERY -->|"sdcard_mount / sdcard_unmount\nesp_ota_* / esp_flash_*\nesp_partition_*"| ESPIDF["API OTA e flash di ESP-IDF"]
    TOOLS -->|"Flasha l'immagine factory\nvia USB/UART"| RECOVERY
```

### Responsabilità dei moduli figli

| Modulo | File | Responsabilità |
|---|---|---|
| **recovery** (questo modulo) | `main.c`, `factory_log.h` | Punto di ingresso dell'app, logica del menu, backup/ripristino OTA, flash su SD, pulsanti virtuali touch |
| **display** | `st7796.c`, `gfx.c` | Inizializzazione SPI ST7796, rendering dei pixel, cattura dello snapshot |
| **input** | `buttons.c`, `encoder.c`, `touch.c`, `touch.h` | Pulsanti fisici (no-op), encoder quadraturale (no-op), touch capacitivo GT911 |
| **flash_tools** | `flash_all.py`, `flash_factory.py` | Script lato PC per flashare la partizione factory via USB |

> Vedi [esp32s3_bzm_tft35_gt911_factory_app_display.md](esp32s3_bzm_tft35_gt911_factory_app_display.md) e [esp32s3_bzm_tft35_gt911_factory_app_input.md](esp32s3_bzm_tft35_gt911_factory_app_input.md) per i dettagli sui moduli collegati.

---

## 2. Contesto hardware

| Caratteristica | Dettaglio |
|---|---|
| SoC | ESP32-S3 |
| Display | TFT 3.5″, 320×480 px, verticale |
| Controller del display | ST7796 via SPI |
| Controller touch | Multi-touch capacitivo GT911 (I2C) |
| Pulsanti fisici | **Nessuno** — tutti `BUTTON_n_PIN = GPIO_NUM_NC` |
| Encoder rotativo | **Nessuno** — `ENCODER_A/B_PIN = GPIO_NUM_NC` |
| Buzzer | Presente nell'inizializzazione; il pin può essere NC |
| Scheda SD | microSD collegata via SPI tramite `sdcard.c` |
| Coordinate dello schermo | Origine in alto a sinistra; rotazione tramite il byte MADCTL `SCREEN_ROTATION` |

**Implicazione principale:** l'intero percorso di interazione con l'utente della scheda passa dal livello touch GT911. `buttons_init()` e `encoder_init()` vengono chiamate per la compatibilità del codice tra schede, ma entrambe omettono silenziosamente la configurazione dei GPIO quando i pin sono `GPIO_NUM_NC`.

**Ridimensionamento del layout:** il layout dell'app factory è ridimensionato **×4/3** rispetto alla scheda di riferimento 240×320 (pibot_pendant_v1_0 / esp32_2432s028r). Ad esempio:
- Dimensione del font: 8×16 → 11×21 px
- Raggio del cerchio del pulsante: 20 → 27 px
- Altezza della voce di menu: 30 → 40 px

---

## 3. Punto di ingresso e sequenza di avvio

L'app di recovery è memorizzata nella partizione OTA **factory** e viene avviata dal firmware principale tramite il comando `[ESP444]FACTORY` (`esp444.cpp`). A differenza di altre schede, questa scheda **non ha un hook di bootloader personalizzato** (nessun pulsante fisico da tenere premuto all'accensione). Il flag `ENABLE_CUSTOM_BOOT_LOADER` non è impostato nel suo `CMakeLists.txt`.

```mermaid
sequenceDiagram
    participant MainFW as Firmware principale
    participant ESP444 as esp444.cpp
    participant Boot as Bootloader ESP-IDF
    participant Recovery as app_main()

    MainFW->>ESP444: Comando [ESP444]FACTORY
    ESP444->>ESP444: Scrittura del backup otadata in 0xB000
    ESP444->>Boot: esp_ota_set_boot_partition("factory")
    ESP444->>Boot: esp_restart()
    Boot->>Recovery: Avvio della partizione factory
    Recovery->>Recovery: factory_log_silence_sd_stack()
    Recovery->>Recovery: restore_otadata_from_backup()
    Recovery->>Recovery: st7796_init() + st7796_backlight(true)
    Recovery->>Recovery: gfx_init()
    Recovery->>Recovery: buttons_init() [senza effetto su questa scheda]
    Recovery->>Recovery: encoder_init() [senza effetto su questa scheda]
    Recovery->>Recovery: touch_init() [GT911 tramite I2C]
    Recovery->>Recovery: buzzer_init()
    Recovery->>Recovery: Rilevamento delle partizioni app0 / app1
    Recovery->>Recovery: probe_sd_files()
    Recovery->>Recovery: draw_menu()
    Recovery->>Recovery: Ingresso nel loop principale degli eventi
```

### `app_main()` passo dopo passo

1. **Silenzia il log SD** — chiama `factory_log_silence_sd_stack()` prima di qualsiasi operazione di mount SD.
2. **Ripristina otadata** — chiama `restore_otadata_from_backup()` per reintegrare i metadati della partizione di boot originale. In questo modo un ciclo di alimentazione eseguito dall'interno dell'app di recovery rientra nello slot OTA corretto, non nella partizione factory.
3. **Inizializzazione del display** — `st7796_init()` configura il bus SPI, invia al controller ST7796 la sequenza di inizializzazione MADCTL / formato pixel / gamma, poi `st7796_backlight(true)` abilita la retroilluminazione. Interrompe l'esecuzione in caso di errore (200 ms di ritardo prima di `abort()` per svuotare la UART).
4. **Inizializzazione GFX** — `gfx_init()` (leggera; lo snapshot dello stato dei file è su richiesta).
5. **Inizializzazione periferiche** — pulsanti, encoder, touch, buzzer — tutte operazioni nulle sicure se i pin sono `GPIO_NUM_NC`.
6. **Individuazione delle partizioni** — `esp_partition_find_first()` verifica la presenza di `app1`; imposta `has_app1`.
7. **Costruzione del menu** — costruisce l'array `menu_items[]`: sempre `Boot app0`, `SD→app0`, `SD→resources`; aggiunge le varianti `app1` quando sono presenti.
8. **Rilevamento SD** — `probe_sd_files()` monta/smonta SD per verificare la presenza di `esp3dfw.bin` e `ui_resources.bin`.
9. **Disegno del menu** — `draw_menu()` disegna l'intero schermo.
10. **Loop principale** — legge periodicamente encoder, pulsanti (tramite `button_wait_press(100 ms)`) e touch; inoltra a `dispatch_button()`.

---

## 4. Meccanismo di backup e ripristino OTA

### Contesto

Quando il firmware principale esegue `[ESP444]FACTORY`, questa:
1. Scrive le due voci dati OTA attive (ciascuna di 32 byte) in un **settore di backup all'offset di flash `0xB000`**.
2. Scrive una parola magica `0xAA55AA55` in `backup_offset + 0x40`.
3. Chiama `esp_ota_set_boot_partition("factory")` e riavvia.

L'app di recovery ripristina questo backup **all'avvio**, prima di qualsiasi interazione dell'utente, così che:
- Un **ciclo di alimentazione** durante o dopo il recovery riavvi nella partizione OTA originale.
- L'avvio esplicito di app0/app1 dal menu di recovery chiama di nuovo `esp_ota_set_boot_partition()` prima del riavvio: si tratta di un'operazione separata e intenzionale.

### Vincoli del layout della memoria flash

```
0x0000  Bootloader
  ...
0xB000  ← OTADATA_BACKUP_OFFSET (must sit in this gap, 4 KB-aligned)
  ...
0xC000  Partition table (CONFIG_PARTITION_TABLE_OFFSET)
0xD000  NVS partition (first app partition)
  ...
0x10000 OTA data (OTADATA_OFFSET) — two consecutive 4 KB sectors
```

> **Avviso:** `esp_flash_erase_region(NULL, OTADATA_BACKUP_OFFSET, ...)` prende di mira un indirizzo inferiore alla prima partizione. ESP-IDF lo interrompe per impostazione predefinita (`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ABORTS`). Il file `sdkconfig` della factory **deve** impostare `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`. Questo è intenzionale: l'app factory è uno strumento di recupero privilegiato che gestisce la flash direttamente.

> **Nota sul porting:** quando si adatta il codice a un'altra scheda, ricalcolare `OTADATA_BACKUP_OFFSET` in base alla sua disposizione delle partizioni e aggiornare **sia** questo file **sia** `esp444.cpp` del firmware principale con lo stesso valore.

### Flusso di `restore_otadata_from_backup()`

```mermaid
flowchart TD
    A([Avvia restore_otadata_from_backup]) --> B{Read magic word\nat 0xB000 + 0x40}
    B -- "≠ 0xAA55AA55\nor read error" --> C[Return false\nno backup present]
    B -- "== 0xAA55AA55" --> D[Read 2 × 32-byte OTA\nentries from 0xB000]
    D --> E{Both entries\nall 0xFF?}
    E -- Sì --> F[Skip restore\ngoto clear_backup]
    E -- No --> G[Erase two otadata sectors\n0x10000 and 0x11000]
    G --> H[Riscrivi le voci non vuote]
    H --> F
    F --> I[Cancella il settore di backup 0xB000]
    I --> J([Restituisce true])
```

---

## 5. Sistema del menu

### Struttura dati

```c
typedef struct {
    const char *label;      // Display string
    menu_action_t action;   // One of MENU_ACTION_*
    uint16_t color;         // Foreground text color when not selected
} menu_item_t;
```

Valori di `menu_action_t`:

| Costante | Azione attivata |
|---|---|
| `MENU_ACTION_BOOT_APP0` | `action_boot_partition("app0")` |
| `MENU_ACTION_BOOT_APP1` | `action_boot_partition("app1")` |
| `MENU_ACTION_SD_UPDATE_APP0` | `action_sd_update("app0")` |
| `MENU_ACTION_SD_UPDATE_APP1` | `action_sd_update("app1")` |
| `MENU_ACTION_SD_UPDATE_RES` | `action_sd_update_res()` |

### Stato e navigazione

```mermaid
stateDiagram-v2
    [*] --> MenuIdle : draw_menu()

    MenuIdle --> MenuIdle : BTN_1 / encoder CW\nmenu_move(-1)
    MenuIdle --> MenuIdle : BTN_2 / encoder CCW\nmenu_move(+1)
    MenuIdle --> ActionRunning : BTN_3 / touch OK\nexecute_selected_action()

    ActionRunning --> BootAction : BOOT_APP0 / BOOT_APP1
    ActionRunning --> SDUpdate : SD_UPDATE_APP0 / SD_UPDATE_APP1
    ActionRunning --> ResUpdate : SD_UPDATE_RES

    BootAction --> [*] : esp_restart()
    BootAction --> MenuIdle : partition not found\ndraw_menu() + show_status()

    SDUpdate --> [*] : Flash riuscita → esp_restart()
    SDUpdate --> MenuIdle : Flash non riuscita → draw_menu()

    ResUpdate --> [*] : Flash riuscita → esp_restart()
    ResUpdate --> MenuIdle : Flash non riuscita → draw_menu()
```

### Funzioni di navigazione

| Funzione | Comportamento |
|---|---|
| `menu_move(direction)` | Regola `menu_selected` con wrap-around; azzera eventuali messaggi di stato; ridisegna gli elementi vecchi e nuovi |
| `menu_select(index)` | Imposta `menu_selected`; azzera lo stato se impostato; ridisegna solo gli elementi vecchi e nuovi (aggiornamento parziale) |
| `execute_selected_action()` | Smista verso la funzione di azione appropriata tramite `switch` su `menu_items[menu_selected].action` |
| `dispatch_button(btn)` | Mappa BTN_1→su, BTN_2→giù, BTN_3→esegui; punto di ingresso unificato per gli eventi fisici e touch |

---

## 6. Layout dell'interfaccia e rendering

### Mappa delle regioni dello schermo (320×480)

```
┌────────────────────────────────┐  y=0
│        Double border (2 px)    │
│   "Recovery <version>"         │  y=13
│────────────────────────────────│  y=40  (separator)
│   "Active: <ota_label>"        │  y=53
│   "SD: FW RES"  (indicators)   │  y=81
│────────────────────────────────│  y=104 (separator)
│                                │
│   Menu item 0  (highlighted)   │  y=111
│   Menu item 1                  │  y=151
│   Menu item 2                  │  y=191
│   Menu item 3                  │  y=231
│   Menu item 4                  │  y=271
│                                │
│────────────────────────────────│  STATUS_Y - 7
│   Status / "Power off..."      │  STATUS_Y
│────────────────────────────────│  BTN_HINT_BASE_Y
│  [↑ BTN_1]  [↓ BTN_2]  [✓ BTN_3]│  circle cy = BTN_HINT_CY
└────────────────────────────────┘  y=480
```

`STATUS_Y = SCREEN_HEIGHT - 33 - BTN_HINT_H`

`BTN_HINT_H = 2×27 + 9 = 63 px`

### Funzioni di rendering

| Funzione | Disegna |
|---|---|
| `draw_header()` | Cancella lo schermo, doppio bordo, stringa del titolo, separatore a y=40 |
| `draw_menu()` | Schermo intero: header + etichetta OTA attiva + indicatori SD + tutte le voci del menu + footer + suggerimenti dei pulsanti |
| `draw_menu_item(index)` | Singola voce: riempie lo sfondo, eventuale riquadro di evidenziazione, testo dell'etichetta |
| `draw_sd_indicators()` | "SD: FW RES" con colori per token (FW=verde, RES=ciano) |
| `draw_footer_zone()` | Messaggio di stato attivo, oppure "Power off to cancel" in grigio quando non è impostato alcuno stato |
| `draw_button_hints()` | Linea separatrice grigia + tre pulsanti virtuali con cerchio e icona |
| `draw_button_hint_at(cx, cy, btn, color)` | Cerchio con doppio contorno + freccia direzionale o icona di spunta |
| `draw_button_hint_pressed(btn)` | Ridisegna quel suggerimento del pulsante in viola per il feedback visivo della pressione |
| `draw_flashing_screen()` | Header + titolo "Flashing…" + avviso "Do NOT power off!" |
| `draw_progress(percent)` | Barra di avanzamento con contorno riempita in verde + testo della percentuale |
| `draw_result(success, msg)` | "Success! Rebooting…" (verde) oppure "FAILED! Power cycle." (rosso) |
| `show_status(msg, color)` | Aggiorna `last_status_msg` / `last_status_color` e ridisegna il footer |
| `clear_status()` | Cancella `last_status_msg` e ridisegna il footer |

### Disegno delle icone

Le icone vengono disegnate con chiamate dirette a `gfx_hline()` — non si usano risorse di font o immagini, il che rende l'app di fabbrica completamente autonoma, senza dipendenze dalla partizione `ui_resources`:

| Pulsante | Icona | Costruzione |
|---|---|---|
| BTN_1 (↑) | Freccia verso l'alto | Testa triangolare allargata di 7 righe + stelo di 10 righe largo 7 px |
| BTN_2 (↓) | Freccia verso il basso | Stelo di 10 righe + testa triangolare ristretta di 7 righe |
| BTN_3 (✓) | Spunta | Braccio sinistro breve fino al vertice + braccio destro lungo, spesso 4 px |

Il contorno del cerchio usa l'algoritmo intero del punto medio (Bresenham) tramite `draw_circle()`. Ogni pulsante disegna un doppio contorno (raggio `r` e `r-1`) per dare peso visivo.

### Colori

| Simbolo | Valore RGB565 | Utilizzo |
|---|---|---|
| `MENU_HIGHLIGHT` | `RGB(0, 80, 160)` | Riquadro di sfondo della voce selezionata |
| `MENU_HIGHLIGHT_TXT` | `RGB(80, 160, 255)` | Testo della voce selezionata |
| `BTN_NAV_COLOR` | `RGB(100, 160, 255)` | Contorni dei cerchi dei pulsanti Su/Giù |
| `BTN_OK_COLOR` | `RGB(100, 220, 100)` | Contorno del cerchio del pulsante di conferma |
| `BTN_PRESSED_COLOR` | `RGB(180, 80, 220)` | Feedback visivo della pressione (viola) |

---

## 7. Gestione dell'input

### Convergenza delle sorgenti di input

Tutte e tre le sorgenti di input convergono su `dispatch_button()`:

```mermaid
graph LR
    ENC["Encoder rotativo\nencoder_read()\n[restituisce 0 su questa scheda]"]
    BTN["Pulsanti fisici\nbutton_wait_press(100ms)\n[restituisce BTN_NONE]"]
    TCH["Touch GT911\ntouch_read()"]

    ENC -- "CW → BTN_1\nCCW → BTN_2" --> DISP["dispatch_button(btn)"]
    BTN -- "BTN_1/2/3\n(o BTN_NONE dopo il timeout))" --> DISP
    TCH -- "touch_hint_hit_test(x,y)\n→ BTN_1 / BTN_2 / BTN_3" --> VISUAL["Feedback visivo + buzzer\n(80 ms)"]
    VISUAL --> DISP

    DISP -- "BTN_1" --> UP["menu_move(-1) ↑"]
    DISP -- "BTN_2" --> DOWN["menu_move(+1) ↓"]
    DISP -- "BTN_3" --> EXEC["execute_selected_action()"]
```

### Layout delle zone touch

`touch_hint_hit_test(x, y)` suddivide la barra di suggerimento a tutta larghezza in tre zone di tocco uguali. L'area di tocco è volutamente più larga dei cerchi disegnati, per un touch più facile sul piccolo pannello:

```
┌──────────────┬──────────────┬──────────────┐
│   x < 107    │  107 ≤ x < 213│   x ≥ 213   │
│    BTN_1     │    BTN_2     │    BTN_3     │
│      ↑       │      ↓       │      ✓       │
└──────────────┴──────────────┴──────────────┘
    y ≥ BTN_HINT_BASE_Y  (entire hint-bar height)
```

Qualsiasi touch con `y < BTN_HINT_BASE_Y` restituisce `BTN_NONE`.

### Rilevamento del fronte di salita

Il press-and-hold del touch viene prevenuto tenendo traccia di `touch_was_pressed` tra le iterazioni del loop. Solo la **transizione da non premuto a premuto** invia un'azione, impedendo attivazioni ripetute mentre un dito resta appoggiato sullo schermo.

### Comportamento del pulsante fisico e dell'encoder su questa scheda

`buttons_init()` rileva che tutti i `BUTTON_n_PIN = GPIO_NUM_NC` (maschera dei pin == 0) e salta completamente la configurazione GPIO. `button_wait_press(100 ms)` quindi restituisce sempre `BTN_NONE` dopo il timeout, funzionando solo come un ritardo di polling di 100 ms che mantiene reattivo il controllo dell'encoder.

`encoder_init()` rileva in modo analogo i pin non validi (`!GPIO_IS_VALID_GPIO`) e lascia `s_initialized = false`; `encoder_read()` restituisce 0 incondizionatamente. Il ramo dell'encoder nel loop ha overhead hardware nullo su questa scheda.

---

## 8. Flusso di aggiornamento da scheda SD

### Convenzioni sui file

| Percorso SD | Scopo | Rinominato dopo il flash |
|---|---|---|
| `/sdcard/esp3dfw.bin` | Immagine del firmware da flashare | → `esp3dfw.ok` (successo) o `esp3dfw.bad` (errore) |
| `/sdcard/esp3dfw.ok` | Marcatore dell'ultimo flash del firmware riuscito | — |
| `/sdcard/ui_resources.bin` | Immagine delle risorse dell'interfaccia da flashare | → `ui_resources.ok` o `ui_resources.bad` |

### `action_sd_update(target_label)` — Flash del firmware

Utilizza l'API OTA di ESP-IDF (`esp_ota_begin` / `esp_ota_write` / `esp_ota_end`). Chiama `esp_ota_abort` se qualche passaggio fallisce.

```mermaid
flowchart TD
    A([action_sd_update]) --> B{Trova partizione APP\ntramite etichetta}
    B -- non trovato --> ERR1[show_status: Partizione non trovata]
    B -- trovato --> C{sdcard_mount}
    C -- errore --> ERR2[show_status: Nessuna scheda SD!]
    C -- ok --> D{fopen esp3dfw.bin}
    D -- errore --> ERR3[show_status: Nessun esp3dfw.bin!]
    D -- ok --> E[Get file size\nvalidate ≤ partition size]
    E -- non valido --> ERR4[show_status: Dimensione firmware non valida!]
    E -- valido --> F[draw_flashing_screen]
    F --> G[esp_ota_begin]
    G -- errore --> ERR5[show_status: avvio OTA non riuscito!]
    G -- ok --> H[Read + write loop\n1 KB chunks\ndraw_progress per %]
    H --> I{Tutto scritto correttamente?}
    I -- no --> J[esp_ota_abort\ndraw_result false]
    I -- sì --> K[esp_ota_end]
    K -- errore --> J
    K -- ok --> L[esp_ota_set_boot_partition]
    L -- errore --> J
    L -- ok --> M[draw_result true\nrinomina .bin → .ok\nsdcard_unmount]
    M --> N([esp_restart])
    J --> O[rinomina .bin → .bad\nsdcard_unmount\nattesa 3 s\nprobe_sd_files\ndraw_menu]
```

### `action_sd_update_res()` — Flash delle risorse

Utilizza direttamente `esp_partition_erase_range()` + `esp_partition_write()` invece dell'API OTA, perché la partizione `ui_resources` è una partizione **di dati**, non una partizione di app. Si applicano lo stesso controllo delle dimensioni del file, lo stesso ciclo a chunk da 1 KB, la stessa barra di avanzamento e lo stesso schema di ridenominazione in caso di successo o di fallimento.

**Controllo della variante di build:** i primi 16 byte di `ui_resources.bin` vengono letti prima del flash. Se i primi 4 byte sono `"ESP3"`, i byte 4–15 contengono la stringa della variante di build (scritta da `generate_resources.py`). Questo viene registrato tramite `FACTORY_LOGD` per consentire un rilevamento anticipato degli archivi delle risorse non corrispondenti: una variante errata verrà flashata senza errori ma potrebbe essere renderizzata in modo scorretto nel firmware principale.

### Report dell'avanzamento

`draw_progress(percent)` viene chiamata solo quando cambia la percentuale intera (`percent != last_percent`), per ridurre al minimo il traffico sul bus SPI durante il ciclo di scrittura. La funzione ridisegna sempre il contorno della barra di avanzamento per supportare i ridisegni a schermo intero innescati dalla funzione di snapshot opzionale.

---

## 9. Funzione di snapshot (debug)

Controllata in fase di compilazione tramite `ENABLE_SNAPSHOT` in `Factory/CMakeLists.txt`. Se abilitata, GPIO0 (il pulsante BOOT sul modulo ESP32-S3) funge da innesco per lo snapshot.

### Meccanismo

```mermaid
sequenceDiagram
    participant GPIO as GPIO0 (pulsante BOOT)
    participant SC as snapshot_check()
    participant ST as snapshot_take()
    participant GFX as gfx.c
    participant SD as Scheda SD

    GPIO->>SC: Livello = 0 (premuto)
    SC->>SC: Debounce di 50 ms + nuovo controllo
    SC->>ST: snapshot_take()
    ST->>SD: sdcard_mount()
    ST->>ST: snap_find_next_number() → N
    ST->>GFX: gfx_snapshot_begin("/sdcard/snapNNN.raw")
    GFX->>SD: Scrittura dell'intestazione di 8 byte (larghezza, altezza)
    GFX->>SD: Riempiimento con zeri (frame completo)
    ST->>GFX: Ridisegno completo (draw_menu o draw_flashing_screen + draw_progress)
    Note over GFX,SD: Ogni chiamata a gfx_hline/fill_rect/draw_string\nscrive i pixel sia sul display sia nel file aperto
    ST->>GFX: gfx_snapshot_end()
    GFX->>SD: fclose()
    SC->>SC: Attesa del rilascio di GPIO0 + debounce di 50 ms
```

### Formato del file

Binario grezzo, senza compressione:

| Offset | Dimensione | Contenuto |
|---|---|---|
| 0 | 4 byte | Larghezza dello schermo (uint32 little-endian) |
| 4 | 4 byte | Altezza dello schermo (uint32 little-endian) |
| 8 | `width × height × 2` byte | Pixel RGB565, ordine row-major |

I file si chiamano `snap000.raw`, `snap001.raw`, … `snap_find_next_number()` cerca il primo indice mancante all'inizio del primo snapshot per evitare di sovrascrivere le catture precedenti.

### Ridisegno consapevole del contesto

| Stato di `s_snap_in_flash` | Che cosa viene ridisegnato |
|---|---|
| `false` (il menu è visibile) | `draw_menu()` + messaggio di stato attivo (se presente) |
| `true` (flash da SD in corso) | `draw_flashing_screen()` + `draw_progress(s_flash_last_percent)` |

`snapshot_check()` è non bloccante quando GPIO0 è alto, quindi può essere chiamata liberamente nel loop principale e all'interno del loop di scrittura del flash senza incidere sul throughput quando il pulsante non è premuto.

---

## 10. Sistema di logging

### `factory_log.h` — Gate a tempo di compilazione

Gate di log a due livelli, indipendente dal livello di log di sdkconfig:

| `FACTORY_LOG_LEVEL` | `FACTORY_LOGD(tag, ...)` si espande in |
|---|---|
| `0` (produzione, predefinito) | `do {} while (0)` — overhead nullo a runtime |
| `≠ 0` (debug) | `ESP_LOGI(tag, ...)` |

`FACTORY_LOG_LEVEL` viene iniettato tramite `-DFACTORY_LOG_LEVEL=1` in `Factory/CMakeLists.txt` quando l'opzione `ENABLE_FACTORY_DEBUG_LOG` è `ON`.

Le chiamate `ESP_LOGW` / `ESP_LOGE` in tutto `main.c` sono **sempre** attive e non sono mai soggette al gate, così gli errori imprevisti restano sempre visibili indipendentemente dalla modalità di build.

### `factory_log_silence_sd_stack()`

Chiamata per prima in `app_main()`, prima di qualsiasi operazione SD. Silenzia a runtime i seguenti tag di log di ESP-IDF tramite `esp_log_level_set(..., ESP_LOG_NONE)`:

`sdmmc`, `vfs_fat_sdmmc`, `sdmmc_periph`, `sdmmc_req`, `sdmmc_common`, `fatfs`, `sdspi`, `sd_diskio`

**Perché serve nelle build di debug:** impostare `FACTORY_LOG_LEVEL=1` porta il tetto di log a tempo di compilazione di sdkconfig a `INFO` per tutti i tag. Senza questa soppressione a runtime, ogni mount/unmount SD inonda la UART con messaggi interni dello stack SD che oscurano la logica della stessa app di recovery.

**Meccanismo complementare:** i log interni di ESP-IDF emessi *prima* di `app_main()` (scansione della flash SPI, tabella delle partizioni, banner di avvio) non possono essere silenziati a runtime. Nelle build di produzione vengono gestiti separatamente da `sdkconfig.prod_log`, applicato tramite `cmake/targets.cmake`.

---

## 11. Costanti principali e configurazione

### Costanti del layout della flash

| Costante | Valore | Descrizione |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | Indirizzo base dei due settori di dati OTA da 4 KB |
| `OTADATA_SECTOR_SIZE` | `0x1000` | Dimensione di un settore di dati OTA (4 KB) |
| `OTADATA_ENTRY_SIZE` | `32` | Dimensione di una voce di dati OTA in byte |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | Settore usato come backup (deve corrispondere a `esp444.cpp`) |
| `BACKUP_MAGIC_OFFSET` | `0x40` | Offset in byte della parola magica all'interno del settore di backup |
| `BACKUP_MAGIC` | `0xAA55AA55` | Valore sentinella che conferma l'esistenza di un backup valido |

> **Critico:** `OTADATA_BACKUP_OFFSET` deve essere mantenuto **in sincronia** con `esp444.cpp` del firmware principale. Entrambi i file devono usare valori identici.

### Costanti del layout dell'interfaccia

| Costante | Valore | Descrizione |
|---|---|---|
| `MENU_START_Y` | `111` | Coordinata Y del bordo superiore della prima voce di menu |
| `MENU_ITEM_H` | `40` | Altezza di ogni slot di voce di menu in pixel |
| `MENU_PAD_X` | `20` | Padding sinistro/destro per le voci di menu |
| `FONT_WIDTH` | `11` | Pixel per colonna di carattere (font 8×16 scalato ×4/3) |
| `FONT_HEIGHT` | `21` | Pixel per riga di carattere |
| `BTN_CIRCLE_R` | `27` | Raggio del cerchio del pulsante virtuale in pixel |
| `BTN_HINT_H` | `63` | Altezza totale della barra dei pulsanti virtuali (2×27+9) |
| `BTN_HINT_BASE_Y` | `SCREEN_HEIGHT - 63` | Y superiore della barra dei pulsanti virtuali |
| `BTN_HINT_CX1` | `SCREEN_WIDTH/2 - 100` | Centro X del cerchio di BTN_1 |
| `BTN_HINT_CX2` | `SCREEN_WIDTH/2` | Centro X del cerchio di BTN_2 |
| `BTN_HINT_CX3` | `SCREEN_WIDTH/2 + 100` | Centro X del cerchio di BTN_3 |
| `STATUS_Y` | `SCREEN_HEIGHT - 33 - BTN_HINT_H` | Y del testo di stato / piè di pagina |

### Costanti dei percorsi dei file SD

| Costante | Valore |
|---|---|
| `FW_FILENAME` | `/sdcard/esp3dfw.bin` |
| `FW_OK_FILENAME` | `/sdcard/esp3dfw.ok` |
| `FW_BAD_FILENAME` | `/sdcard/esp3dfw.bad` |
| `RES_FILENAME` | `/sdcard/ui_resources.bin` |
| `RES_OK_FILENAME` | `/sdcard/ui_resources.ok` |
| `RES_BAD_FILENAME` | `/sdcard/ui_resources.bad` |

---

## 12. Mappa delle dipendenze dei componenti

```mermaid
graph TD
    subgraph recovery_module["esp32s3_bzm_tft35_gt911_factory_app_recovery"]
        MAIN["main.c\napp_main\nrestore_otadata_from_backup\naction_boot_partition\naction_sd_update\naction_sd_update_res\nmenu_move / menu_select\ndraw_menu / draw_*\ndispatch_button\ntouch_hint_hit_test\nprobe_sd_files\nsnapshot_* / snap_find_next_number"]
        LOG["factory_log.h\nFACTORY_LOGD macro\nfactory_log_silence_sd_stack()"]
        MAIN --> LOG
    end

    subgraph display_module["esp32s3_bzm_tft35_gt911_factory_app_display"]
        ST7796["st7796.c\nst7796_init\nst7796_backlight\nst7796_flush\nlcd_cmd / lcd_data / lcd_data_byte"]
        GFX["gfx.c\ngfx_init / gfx_clear\ngfx_draw_string / gfx_fill_rect\ngfx_hline / gfx_rect / gfx_flush\ngfx_snapshot_begin / end / is_capturing"]
    end

    subgraph input_module["esp32s3_bzm_tft35_gt911_factory_app_input"]
        BUTTONS["buttons.c\nbuttons_init\nbutton_wait_press\nbutton_is_pressed"]
        ENCODER["encoder.c\nencoder_init\nencoder_read"]
        TOUCH["touch.c + touch.h\ntouch_init\ntouch_read\ntouch_point_t"]
    end

    subgraph espidf["API ESP-IDF"]
        OTA["esp_ota_ops.h\nesp_ota_begin / write / end\nesp_ota_abort\nesp_ota_set_boot_partition\nesp_ota_get_boot_partition"]
        FLASH["esp_flash.h\nesp_flash_read / write\nesp_flash_erase_region"]
        PART["esp_partition.h\nesp_partition_find_first\nesp_partition_erase_range\nesp_partition_write"]
        SD["sdcard.c\nsdcard_mount\nsdcard_unmount"]
        BUZZER["buzzer.c\nbuzzer_init\nbuzzer_beep_short"]
    end

    MAIN -->|"chiamate a draw_*"| GFX
    MAIN -->|"inizializzazione hw + retroilluminazione"| ST7796
    GFX -->|"dati pixel tramite SPI"| ST7796
    MAIN --> BUTTONS
    MAIN --> ENCODER
    MAIN --> TOUCH
    MAIN --> OTA
    MAIN --> FLASH
    MAIN --> PART
    MAIN --> SD
    MAIN --> BUZZER
```

### Flusso dei dati: evento touch → azione di recupero

```mermaid
sequenceDiagram
    participant HW as GT911 hardware
    participant T as touch.c
    participant M as main.c (loop)
    participant D as dispatch_button()
    participant A as Azione (avvio / flash)
    participant G as gfx.c / st7796.c

    HW->>T: Dati touch I2C pronti
    T-->>M: touch_read() → {pressed=true, x, y}
    M->>M: Controllo del fronte di salita (touch_was_pressed == false)
    M->>M: touch_hint_hit_test(x, y) → BTN_3
    M->>G: draw_button_hint_pressed(BTN_3) [viola]
    M->>M: buzzer_beep_short() + vTaskDelay(80 ms)
    M->>G: draw_button_hints() [ripristina colori]
    M->>D: dispatch_button(BTN_3)
    D->>A: execute_selected_action()
    A->>G: draw_flashing_screen()
    A->>G: draw_progress(%) [per KB scritti]
    A-->>M: esp_restart() in caso di successo\noppure draw_menu() in caso di errore
```

---

## Documentazione correlata

| Documento | Descrizione |
|---|---|
| [esp32s3_bzm_tft35_gt911_factory_app.md](esp32s3_bzm_tft35_gt911_factory_app.md) | Modulo principale — panoramica completa dell'app factory |
| [esp32s3_bzm_tft35_gt911_factory_app_display.md](esp32s3_bzm_tft35_gt911_factory_app_display.md) | Driver ST7796 + livello di rendering GFX |
| [esp32s3_bzm_tft35_gt911_factory_app_input.md](esp32s3_bzm_tft35_gt911_factory_app_input.md) | Driver touch GT911, pulsanti ed encoder |
| [esp32s3_bzm_tft35_gt911_factory_app_flash_tools.md](esp32s3_bzm_tft35_gt911_factory_app_flash_tools.md) | Script di flash lato PC |
| [esp32s3_bzm_tft35_gt911_bsp.md](esp32s3_bzm_tft35_gt911_bsp.md) | Board Support Package (contesto del firmware principale) |
| [factory_bootloader.md](factory_bootloader.md) | Hook del bootloader personalizzato (altre schede — non applicabili qui) |
